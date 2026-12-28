package broker

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/creack/pty"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

type ephemeralTestHarness struct {
	disposable *disposable
	server     *Server
	tmuxServer config.TmuxServer
	now        time.Time
}

func newEphemeralTestHarnessWithOptIn(t *testing.T, maxSessions, maxEphemeral int, grace time.Duration, ephemeralEnabled bool) *ephemeralTestHarness {
	t.Helper()
	disp := newDisposable(t)
	disp.run("set-option", "-g", "default-shell", "/bin/sh")
	disp.run("set-option", "-g", "default-command", "")
	tmuxServer := config.TmuxServer{Label: "main", SocketPath: disp.path}
	cfg := unifiedE2E1DevConfig(t, tmuxServer, t.TempDir())
	cfg.Realm = "local"
	cfg.SessionCreate.MaxSessions = maxSessions
	cfg.SessionCreate.EphemeralEnabled = ephemeralEnabled
	if ephemeralEnabled {
		cfg.SessionCreate.EphemeralMaxSessions = maxEphemeral
		if grace > 0 {
			cfg.SessionCreate.EphemeralDetachedTTLSeconds = int(grace / time.Second)
			if cfg.SessionCreate.EphemeralDetachedTTLSeconds < config.MinEphemeralDetachedTTLSeconds {
				cfg.SessionCreate.EphemeralDetachedTTLSeconds = config.MinEphemeralDetachedTTLSeconds
			}
		}
	}
	effects, err := NewUnifiedDevPaneEffects(cfg)
	if err != nil {
		t.Fatal(err)
	}
	registry := newPaneRegistry(effects)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- effects.RunObserver(ctx, registry) }()
	t.Cleanup(func() {
		cancel()
		_ = registry.Close()
		<-done
	})

	h := &ephemeralTestHarness{
		disposable: disp,
		tmuxServer: tmuxServer,
		now:        time.Date(2026, 12, 9, 10, 0, 0, 0, time.UTC),
	}
	var mgr *ephemeralManager
	if ephemeralEnabled && grace > 0 {
		mgr = newEphemeralManager(grace)
		mgr.now = func() time.Time { return h.now }
	}
	h.server = &Server{
		config:    cfg,
		ephemeral: mgr,
		panes:     registry,
		birth:     registry,
		unified:   effects,
	}
	return h
}

func newEphemeralTestHarness(t *testing.T, maxSessions, maxEphemeral int, grace time.Duration) *ephemeralTestHarness {
	return newEphemeralTestHarnessWithOptIn(t, maxSessions, maxEphemeral, grace, true)
}

func callBrokerControl(t *testing.T, fn func(w *lockedWriter)) proto.Control {
	t.Helper()
	var buf bytes.Buffer
	fn(&lockedWriter{w: &buf})
	frame, err := proto.ReadFrame(&buf)
	if err != nil {
		t.Fatalf("read broker frame: %v", err)
	}
	ctrl, err := proto.DecodeControl(frame.Payload)
	if err != nil {
		t.Fatalf("decode broker control: %v", err)
	}
	return ctrl
}

func TestEphemeralDisabledByDefaultWhenOptInFalse(t *testing.T) {
	if testing.Short() {
		t.Skip("real tmux opt-in check")
	}
	h := newEphemeralTestHarnessWithOptIn(t, 4, 0, 5*time.Minute, false)

	inv := callBrokerControl(t, func(w *lockedWriter) { h.server.inventory(w) })
	if inv.Type != "inventory_ok" || len(inv.Servers) != 1 || inv.Servers[0].CanCreateEphemeral {
		t.Fatalf("disabled realm must not advertise can_create_ephemeral: %+v", inv)
	}
	createResp := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralCreate(w, proto.Control{Type: proto.ControlEphemeralCreate, ServerLabel: "main"})
	})
	if createResp.Type != proto.ControlEphemeralCreateRefused || createResp.Code != "not_permitted" {
		t.Fatalf("disabled realm must refuse ephemeral_create with not_permitted: %+v", createResp)
	}
	listResp := callBrokerControl(t, func(w *lockedWriter) { h.server.ephemeralList(w) })
	if listResp.Type != proto.ControlEphemeralListOk || len(listResp.EphemeralSessions) != 0 || len(listResp.EphemeralServers) != 0 {
		t.Fatalf("disabled realm must list no ephemeral shells or servers: %+v", listResp)
	}
	if reaped := h.server.reapDetachedEphemerals(); reaped != 0 {
		t.Fatalf("disabled realm must never reap, got %d", reaped)
	}
}

func TestEphemeralCreateListHiddenCapAndScrapIdle(t *testing.T) {
	if testing.Short() {
		t.Skip("real tmux ephemeral lifecycle")
	}
	h := newEphemeralTestHarness(t, 2, 2, 5*time.Minute)

	// Ordinary create must reject reserved persea-ephem-<16hex> names.
	reservedName, err := newEphemeralSessionName()
	if err != nil {
		t.Fatal(err)
	}
	badCreate := callBrokerControl(t, func(w *lockedWriter) {
		h.server.create(w, proto.Control{Type: "create", ServerLabel: "main", Name: reservedName})
	})
	if badCreate.Type != "create_refused" || badCreate.Code != "invalid_name" {
		t.Fatalf("ordinary create must reject ephemeral prefix: %+v", badCreate)
	}

	// Create 2 ephemeral shells (hitting EphemeralMaxSessions=2).
	resp1 := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralCreate(w, proto.Control{Type: proto.ControlEphemeralCreate, ServerLabel: "main"})
	})
	if resp1.Type != proto.ControlEphemeralCreateOk || resp1.Ephemeral == nil {
		t.Fatalf("ephemeral_create 1 failed: %+v", resp1)
	}
	e1 := resp1.Ephemeral
	if !isEphemeralSessionName(e1.Name) {
		t.Fatalf("unexpected ephemeral name %q", e1.Name)
	}
	if !h.server.unified.allows("main", e1.Authority.SessionID, e1.Name) {
		t.Fatalf("newly born ephemeral session %q is not unified-active", e1.Authority.SessionID)
	}

	resp2 := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralCreate(w, proto.Control{Type: proto.ControlEphemeralCreate, ServerLabel: "main"})
	})
	if resp2.Type != proto.ControlEphemeralCreateOk || resp2.Ephemeral == nil {
		t.Fatalf("ephemeral_create 2 failed: %+v", resp2)
	}

	// 3rd ephemeral shell hits EphemeralMaxSessions=2.
	resp3 := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralCreate(w, proto.Control{Type: proto.ControlEphemeralCreate, ServerLabel: "main"})
	})
	if resp3.Type != proto.ControlEphemeralCreateRefused || resp3.Code != "at_capacity" {
		t.Fatalf("expected at_capacity on 3rd ephemeral, got %+v", resp3)
	}

	// Regular inventory MUST hide verified ephemeral shells, advertise CanCreateEphemeral,
	// AND keep an unmarked persea-ephem-* session visible (single predicate everywhere!).
	unmarkedName, err := newEphemeralSessionName()
	if err != nil {
		t.Fatal(err)
	}
	h.disposable.run("new-session", "-d", "-s", unmarkedName)
	unmarkedID := h.disposable.run("display-message", "-p", "-t", "="+unmarkedName+":", "#{session_id}")

	inv := callBrokerControl(t, func(w *lockedWriter) {
		h.server.inventory(w)
	})
	if inv.Type != "inventory_ok" || len(inv.Servers) != 1 {
		t.Fatalf("unexpected inventory: %+v", inv)
	}
	if !inv.Servers[0].CanCreateEphemeral {
		t.Fatalf("inventory server must advertise can_create_ephemeral=true")
	}
	sawUnmarked := false
	for _, s := range inv.Servers[0].Sessions {
		if s.Name == e1.Name || s.Name == resp2.Ephemeral.Name {
			t.Fatalf("marked ephemeral session %q leaked into regular inventory", s.Name)
		}
		if s.Name == unmarkedName {
			sawUnmarked = true
		}
	}
	if !sawUnmarked {
		t.Fatalf("unmarked %q must remain visible in regular inventory under single predicate", unmarkedName)
	}
	// Remove unmarked helper so ordinary sessionCount has headroom below MaxSessions=2.
	h.disposable.run("kill-session", "-t", "="+unmarkedID)

	// Ordinary sessionCount excludes marked ephemeral shells so normal create still succeeds.
	ordCreate := callBrokerControl(t, func(w *lockedWriter) {
		h.server.create(w, proto.Control{Type: "create", ServerLabel: "main", Name: "normal1"})
	})
	if ordCreate.Type != "create_ok" {
		t.Fatalf("ephemerals must not exhaust ordinary session cap: %+v", ordCreate)
	}

	// ephemeral_list returns both active ephemeral shells AND server health status "ok".
	listed := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralList(w)
	})
	if listed.Type != proto.ControlEphemeralListOk || len(listed.EphemeralSessions) != 2 {
		t.Fatalf("expected 2 ephemeral shells, got %+v", listed)
	}
	if len(listed.EphemeralServers) != 1 || listed.EphemeralServers[0].Server != "main" || listed.EphemeralServers[0].Status != "ok" {
		t.Fatalf("expected EphemeralServers=[{main ok}], got %+v", listed.EphemeralServers)
	}

	// Wait for shell to settle at prompt, then verify idle scrap destroys e1 cleanly without force=true.
	auth1 := e1.Authority
	idleDeadline := time.Now().Add(5 * time.Second)
	for {
		busy, _, err := inspectSessionBusy(h.tmuxServer, auth1.SessionID)
		if err == nil && !busy {
			break
		}
		if time.Now().After(idleDeadline) {
			t.Fatalf("timed out waiting for fresh ephemeral shell to become idle: err=%v busy=%v", err, busy)
		}
		time.Sleep(50 * time.Millisecond)
	}
	scrap1 := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralScrap(w, proto.Control{Type: proto.ControlEphemeralScrap, Authority: &auth1, Force: false})
	})
	if scrap1.Type != proto.ControlEphemeralScrapOk {
		t.Fatalf("idle ephemeral scrap failed: %+v", scrap1)
	}

	// Second scrap on already-gone session returns session_gone.
	scrapAgain := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralScrap(w, proto.Control{Type: proto.ControlEphemeralScrap, Authority: &auth1, Force: false})
	})
	if scrapAgain.Type != proto.ControlEphemeralScrapRefused || scrapAgain.Code != "session_gone" {
		t.Fatalf("expected session_gone on repeat scrap, got %+v", scrapAgain)
	}
}

func TestEphemeralInheritsSourceDirectoryAndEscapesTmuxFormatInjection(t *testing.T) {
	if testing.Short() {
		t.Skip("real tmux ephemeral cwd inheritance and format-escape security")
	}
	h := newEphemeralTestHarness(t, 8, 4, 5*time.Minute)

	// P0-1 regression test: a source directory whose literal name contains a tmux
	// #(command) format expansion MUST NOT execute the command and MUST start in
	// the literal directory.
	baseDir := t.TempDir()
	sentinel := filepath.Join(baseDir, "pwned")
	h.disposable.run("set-environment", "-g", "EVIL_SENTINEL", sentinel)
	evilDir := filepath.Join(baseDir, "#(touch \"$EVIL_SENTINEL\")")
	if err := os.Mkdir(evilDir, 0o700); err != nil {
		t.Fatal(err)
	}
	h.disposable.run("new-session", "-d", "-s", "srcwork", "-c", escapeTmuxFormat(evilDir))

	inc, err := incarnation(h.tmuxServer)
	if err != nil {
		t.Fatal(err)
	}
	srcID := h.disposable.run("display-message", "-p", "-t", "=srcwork:", "#{session_id}")
	d, err := details(h.tmuxServer, srcID)
	if err != nil {
		t.Fatal(err)
	}
	srcAuth := inc
	srcAuth.Realm = "local"
	srcAuth.Server = "main"
	srcAuth.SessionID = d.ID
	srcAuth.SessionCreated = d.Created

	resp := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralCreate(w, proto.Control{
			Type:            proto.ControlEphemeralCreate,
			ServerLabel:     "main",
			SourceAuthority: &srcAuth,
		})
	})
	if resp.Type != proto.ControlEphemeralCreateOk || resp.Ephemeral == nil {
		t.Fatalf("ephemeral_create with #(...) directory failed: %+v", resp)
	}
	// Allow a short window in case tmux were going to run a background command.
	time.Sleep(250 * time.Millisecond)
	if _, err := os.Stat(sentinel); !os.IsNotExist(err) {
		t.Fatalf("SECURITY REGRESSION: tmux format expansion executed command and created %q", sentinel)
	}
	gotPath := ""
	if pidStr, ok := sessionField(h.tmuxServer, resp.Ephemeral.Authority.SessionID, "#{pane_pid}"); ok {
		if target, err := os.Readlink(filepath.Join("/proc", strings.TrimSpace(pidStr), "cwd")); err == nil && target != "" {
			gotPath = target
		}
	}
	if gotPath == "" {
		fieldPath, ok := sessionField(h.tmuxServer, resp.Ephemeral.Authority.SessionID, "#{pane_current_path}")
		if !ok {
			t.Fatal("could not inspect ephemeral cwd")
		}
		gotPath = fieldPath
	}
	wantReal, _ := filepath.EvalSymlinks(evilDir)
	gotReal, _ := filepath.EvalSymlinks(strings.TrimSpace(gotPath))
	if gotReal != wantReal {
		t.Fatalf("ephemeral shell started in %q, expected literal dir %q", gotReal, wantReal)
	}

	// Trailing ';' directory name must also survive tmux argv parsing intact.
	semiDir := filepath.Join(baseDir, "semi;")
	if err := os.Mkdir(semiDir, 0o700); err != nil {
		t.Fatal(err)
	}
	h.disposable.run("new-session", "-d", "-s", "srcsemi", "-c", escapeTmuxFormat(semiDir))
	semiID := h.disposable.run("display-message", "-p", "-t", "=srcsemi:", "#{session_id}")
	sd, err := details(h.tmuxServer, semiID)
	if err != nil {
		t.Fatal(err)
	}
	semiAuth := inc
	semiAuth.Realm = "local"
	semiAuth.Server = "main"
	semiAuth.SessionID = sd.ID
	semiAuth.SessionCreated = sd.Created
	semiResp := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralCreate(w, proto.Control{
			Type:            proto.ControlEphemeralCreate,
			ServerLabel:     "main",
			SourceAuthority: &semiAuth,
		})
	})
	if semiResp.Type != proto.ControlEphemeralCreateOk || semiResp.Ephemeral == nil {
		t.Fatalf("ephemeral_create with trailing ';' dir failed: %+v", semiResp)
	}
	semiGotPath, ok := sessionField(h.tmuxServer, semiResp.Ephemeral.Authority.SessionID, "#{pane_current_path}")
	if !ok {
		t.Fatal("could not inspect trailing ';' ephemeral pane_current_path")
	}
	semiWantReal, _ := filepath.EvalSymlinks(semiDir)
	semiGotReal, _ := filepath.EvalSymlinks(strings.TrimSpace(semiGotPath))
	if semiGotReal != semiWantReal {
		t.Fatalf("trailing ';' ephemeral started in %q, expected %q", semiGotReal, semiWantReal)
	}
}

func TestEphemeralBusyScrapAllPanesAndDirectTmuxGuardRefusal(t *testing.T) {
	if testing.Short() {
		t.Skip("real tmux multi-pane busy scrap and direct tmux guard refusal")
	}
	h := newEphemeralTestHarness(t, 8, 4, 5*time.Minute)

	resp := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralCreate(w, proto.Control{Type: proto.ControlEphemeralCreate, ServerLabel: "main"})
	})
	if resp.Type != proto.ControlEphemeralCreateOk || resp.Ephemeral == nil {
		t.Fatalf("ephemeral_create failed: %+v", resp)
	}
	auth := resp.Ephemeral.Authority

	// Split a second pane and run `sleep 30` in pane 0 while pane 1 is active & idle:
	// inspectSessionBusy MUST inspect ALL panes of the session, not only the active pane.
	h.disposable.run("send-keys", "-t", "="+auth.SessionID+":", "sleep 30", "Enter")
	h.disposable.run("split-window", "-t", "="+auth.SessionID+":")
	deadline := time.Now().Add(4 * time.Second)
	for {
		busy, cmd, err := inspectSessionBusy(h.tmuxServer, auth.SessionID)
		if err == nil && busy && cmd == "sleep" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("timed out waiting for sleep in non-active pane")
		}
		time.Sleep(50 * time.Millisecond)
	}

	refused := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralScrap(w, proto.Control{Type: proto.ControlEphemeralScrap, Authority: &auth, Force: false})
	})
	if refused.Type != proto.ControlEphemeralScrapRefused || refused.Code != "command_running" || refused.PaneCommand != "sleep" {
		t.Fatalf("expected command_running refusal for sleep in split pane, got %+v", refused)
	}

	forced := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralScrap(w, proto.Control{Type: proto.ControlEphemeralScrap, Authority: &auth, Force: true})
	})
	if forced.Type != proto.ControlEphemeralScrapOk {
		t.Fatalf("forced scrap failed: %+v", forced)
	}

	// Direct destroyEphemeralSession tmux if-shell guard proof:
	// 1. Unmarked session with an exact persea-ephem-<16hex> name MUST be refused by tmux itself!
	unmarkedName, err := newEphemeralSessionName()
	if err != nil {
		t.Fatal(err)
	}
	h.disposable.run("new-session", "-d", "-s", unmarkedName)
	unmarkedID := h.disposable.run("display-message", "-p", "-t", "="+unmarkedName+":", "#{session_id}")
	inc, err := incarnation(h.tmuxServer)
	if err != nil {
		t.Fatal(err)
	}
	ud, err := details(h.tmuxServer, unmarkedID)
	if err != nil {
		t.Fatal(err)
	}
	unmarkedAuth := inc
	unmarkedAuth.Realm = "local"
	unmarkedAuth.Server = "main"
	unmarkedAuth.SessionID = ud.ID
	unmarkedAuth.SessionCreated = ud.Created
	if destroyed, err := destroyEphemeralSession(h.tmuxServer, unmarkedAuth, unmarkedName); destroyed || !errors.Is(err, errStaleTarget) {
		t.Fatalf("tmux guard must refuse unmarked persea-ephem-* session: destroyed=%v err=%v", destroyed, err)
	}
	if _, err := details(h.tmuxServer, unmarkedID); err != nil {
		t.Fatalf("unmarked session was destroyed despite tmux guard: %v", err)
	}

	// 2. Ordinary session with @persea_ephemeral=1 manually set MUST be refused by both pre-check AND tmux guard!
	h.disposable.run("new-session", "-d", "-s", "precious")
	preciousID := h.disposable.run("display-message", "-p", "-t", "=precious:", "#{session_id}")
	h.disposable.run("set-option", "-t", "="+preciousID+":", ephemeralMarkerOption, "1")
	pd, err := details(h.tmuxServer, preciousID)
	if err != nil {
		t.Fatal(err)
	}
	preciousAuth := inc
	preciousAuth.Realm = "local"
	preciousAuth.Server = "main"
	preciousAuth.SessionID = pd.ID
	preciousAuth.SessionCreated = pd.Created
	// Even passing a forged valid ephemeral name to destroyEphemeralSession directly,
	// tmux's if-shell checks #{==:#{session_name},<ephemeralName>} and refuses!
	if destroyed, err := destroyEphemeralSession(h.tmuxServer, preciousAuth, unmarkedName); destroyed || !errors.Is(err, errStaleTarget) {
		t.Fatalf("tmux guard must refuse mismatched session name on marked ordinary session: destroyed=%v err=%v", destroyed, err)
	}
	guardRefused := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralScrap(w, proto.Control{Type: proto.ControlEphemeralScrap, Authority: &preciousAuth, Force: true})
	})
	if guardRefused.Type != proto.ControlEphemeralScrapRefused || guardRefused.Code != "not_ephemeral" {
		t.Fatalf("ordinary session scrap must refuse with not_ephemeral: %+v", guardRefused)
	}
	if _, err := details(h.tmuxServer, preciousID); err != nil {
		t.Fatalf("ordinary session was destroyed despite safety guard: %v", err)
	}
}

func TestEphemeralPromoteInPlaceCollisionCapacityAndInvalidName(t *testing.T) {
	if testing.Short() {
		t.Skip("real tmux promote lifecycle")
	}
	// MaxSessions=3: anchor (1) + taken (2) + promoted (3).
	h := newEphemeralTestHarness(t, 3, 4, 5*time.Minute)
	h.disposable.run("new-session", "-d", "-s", "taken")

	resp := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralCreate(w, proto.Control{Type: proto.ControlEphemeralCreate, ServerLabel: "main"})
	})
	if resp.Type != proto.ControlEphemeralCreateOk || resp.Ephemeral == nil {
		t.Fatalf("ephemeral_create failed: %+v", resp)
	}
	auth := resp.Ephemeral.Authority

	// Invalid name (tmux separator) refused cleanly.
	badName := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralPromote(w, proto.Control{Type: proto.ControlEphemeralPromote, Authority: &auth, Name: "bad:name"})
	})
	if badName.Type != proto.ControlEphemeralPromoteRefused || badName.Code != "invalid_name" {
		t.Fatalf("expected invalid_name on bad promote name, got %+v", badName)
	}

	// Collision must return name_taken and keep @persea_ephemeral=1 intact (atomic chain).
	dup := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralPromote(w, proto.Control{Type: proto.ControlEphemeralPromote, Authority: &auth, Name: "taken"})
	})
	if dup.Type != proto.ControlEphemeralPromoteRefused || dup.Code != "name_taken" {
		t.Fatalf("expected name_taken on duplicate promote, got %+v", dup)
	}
	if marker, _ := sessionField(h.tmuxServer, auth.SessionID, "#{"+ephemeralMarkerOption+"}"); strings.TrimSpace(marker) != "1" {
		t.Fatalf("failed duplicate promote must preserve @persea_ephemeral=1, got %q", marker)
	}

	// Promote to a free permanent name.
	okResp := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralPromote(w, proto.Control{Type: proto.ControlEphemeralPromote, Authority: &auth, Name: "kept-work"})
	})
	if okResp.Type != proto.ControlEphemeralPromoteOk || okResp.Name != "kept-work" || okResp.SessionID != auth.SessionID {
		t.Fatalf("ephemeral_promote failed: %+v", okResp)
	}
	d, err := details(h.tmuxServer, auth.SessionID)
	if err != nil || d.Name != "kept-work" {
		t.Fatalf("promoted session details mismatch: d=%+v err=%v", d, err)
	}
	if !h.server.unified.allows("main", auth.SessionID, "kept-work") {
		t.Fatal("promoted session lost unified journal activity")
	}
	if marker, _ := sessionField(h.tmuxServer, auth.SessionID, "#{"+ephemeralMarkerOption+"}"); strings.TrimSpace(marker) != "" {
		t.Fatalf("promoted session kept ephemeral marker %q", marker)
	}
	scrapAfter := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralScrap(w, proto.Control{Type: proto.ControlEphemeralScrap, Authority: &auth, Force: true})
	})
	if scrapAfter.Type != proto.ControlEphemeralScrapRefused || scrapAfter.Code != "not_ephemeral" {
		t.Fatalf("promoted session must refuse scrap: %+v", scrapAfter)
	}

	// Now ordinary sessions are at MaxSessions=3; promoting another ephemeral hits at_capacity.
	resp2 := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralCreate(w, proto.Control{Type: proto.ControlEphemeralCreate, ServerLabel: "main"})
	})
	if resp2.Type != proto.ControlEphemeralCreateOk || resp2.Ephemeral == nil {
		t.Fatalf("second ephemeral_create failed: %+v", resp2)
	}
	auth2 := resp2.Ephemeral.Authority
	capRefused := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralPromote(w, proto.Control{Type: proto.ControlEphemeralPromote, Authority: &auth2, Name: "over-cap"})
	})
	if capRefused.Type != proto.ControlEphemeralPromoteRefused || capRefused.Code != "at_capacity" {
		t.Fatalf("expected at_capacity when promoting past MaxSessions, got %+v", capRefused)
	}
}

func TestEphemeralRealAttachExternalClientStaleScrapAndPostRestartAdoption(t *testing.T) {
	if testing.Short() {
		t.Skip("real tmux attach wiring, external client, and post-restart adoption")
	}
	h := newEphemeralTestHarness(t, 8, 4, 5*time.Minute)

	resp := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralCreate(w, proto.Control{Type: proto.ControlEphemeralCreate, ServerLabel: "main"})
	})
	if resp.Type != proto.ControlEphemeralCreateOk || resp.Ephemeral == nil {
		t.Fatalf("ephemeral_create failed: %+v", resp)
	}
	auth := resp.Ephemeral.Authority
	sid := auth.SessionID

	// 1. Exercise the REAL Server.attach wiring over net.Pipe (server.go:2865),
	// not just trackAttachment directly!
	clientConn, serverConn := net.Pipe()
	attachDone := make(chan struct{})
	historyLimit := 500
	go func() {
		defer close(attachDone)
		h.server.attach(serverConn, &lockedWriter{w: serverConn}, proto.Control{
			Type:         "attach",
			Authority:    &auth,
			Mode:         "control",
			Engine:       "unified-dev",
			HistoryLimit: &historyLimit,
		})
	}()
	// Wait until the live attachment frame arrives on clientConn (proving attachValidated entered and registered).
	_ = clientConn.SetReadDeadline(time.Now().Add(5 * time.Second))
	if frame, err := proto.ReadFrame(clientConn); err != nil {
		t.Fatalf("read initial attach frame: %v", err)
	} else if frame.Type != proto.FrameControl {
		t.Fatalf("expected control frame on attach, got type=%d", frame.Type)
	}
	// Drain frames in background while attached so pipe writes don't block.
	stopDrain := make(chan struct{})
	go func() {
		_ = clientConn.SetReadDeadline(time.Time{})
		for {
			if _, err := proto.ReadFrame(clientConn); err != nil {
				close(stopDrain)
				return
			}
		}
	}()

	// P1-2 regression test: a stale scrap (wrong SessionCreated) MUST NOT erase
	// the live session's active attachment count!
	staleAuth := auth
	staleAuth.SessionCreated = auth.SessionCreated - 1
	staleScrap := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralScrap(w, proto.Control{Type: proto.ControlEphemeralScrap, Authority: &staleAuth, Force: true})
	})
	if staleScrap.Type != proto.ControlEphemeralScrapRefused || staleScrap.Code != "session_gone" {
		t.Fatalf("expected session_gone on stale scrap, got %+v", staleScrap)
	}

	// Advancing clock far beyond DetachedGrace while real attach is open MUST NOT reap!
	h.now = h.now.Add(2 * time.Hour)
	if reaped := h.server.reapDetachedEphemerals(); reaped != 0 {
		t.Fatalf("actively attached ephemeral shell must never be reaped, got %d", reaped)
	}

	// Close the browser attachment -> detached grace starts now.
	_ = clientConn.Close()
	<-attachDone
	<-stopDrain

	// 2. External tmux -CC client (e.g. iTerm2 / direct CLI control client) MUST
	// ALSO block reaping past DetachedGrace (observer PID comparison, not client_control_mode!).
	extCmd := exec.Command("tmux", "-C", "-S", h.disposable.path, "attach-session", "-t", "="+sid)
	extPTMX, err := pty.Start(extCmd)
	if err != nil {
		t.Fatalf("start external tmux -CC client: %v", err)
	}
	extStopped := false
	stopExt := func() {
		if extStopped {
			return
		}
		extStopped = true
		_ = extPTMX.Close()
		if extCmd.Process != nil {
			_ = extCmd.Process.Kill()
		}
		_ = extCmd.Wait()
	}
	t.Cleanup(stopExt)
	// Wait until tmux lists the external client PID.
	extDeadline := time.Now().Add(4 * time.Second)
	for {
		ext, err := hasExternalTmuxClient(h.tmuxServer, sid, h.server.unified.observerPIDs())
		if err == nil && ext {
			break
		}
		if time.Now().After(extDeadline) {
			t.Fatal("timed out waiting for external tmux -CC client to attach")
		}
		time.Sleep(50 * time.Millisecond)
	}
	h.now = h.now.Add(20 * time.Minute)
	if reaped := h.server.reapDetachedEphemerals(); reaped != 0 {
		t.Fatalf("external tmux -CC client must block reaping, got %d", reaped)
	}
	stopExt()
	// Wait until external client exits tmux.
	goneDeadline := time.Now().Add(4 * time.Second)
	for {
		ext, err := hasExternalTmuxClient(h.tmuxServer, sid, h.server.unified.observerPIDs())
		if err == nil && !ext {
			break
		}
		if time.Now().After(goneDeadline) {
			t.Fatal("timed out waiting for external tmux -CC client to detach")
		}
		time.Sleep(50 * time.Millisecond)
	}

	// Within grace after external client detached -> survives.
	h.now = h.now.Add(4 * time.Minute)
	if reaped := h.server.reapDetachedEphemerals(); reaped != 0 {
		t.Fatalf("detached shell within grace must survive, got %d", reaped)
	}

	// Past DetachedGrace with zero Persea attachments and zero external clients -> reaped!
	h.now = h.now.Add(2 * time.Minute)
	if reaped := h.server.reapDetachedEphemerals(); reaped != 1 {
		t.Fatalf("expected 1 expired detached shell reaped, got %d", reaped)
	}
	if _, err := details(h.tmuxServer, sid); err == nil {
		t.Fatal("expired detached ephemeral shell survived reap")
	}

	// 3. Post-broker-restart recovery (P1-1): a pre-existing @persea_ephemeral=1
	// tmux session NOT yet in unified.active must appear in ephemeral_list with
	// Unified.State == "adoptable" (NOT hidden!), and adopting it makes it "open".
	orphanName, err := newEphemeralSessionName()
	if err != nil {
		t.Fatal(err)
	}
	h.disposable.run("new-session", "-d", "-s", orphanName, ";", "set-option", "-t", "="+orphanName+":", ephemeralMarkerOption, "1")
	orphanID := h.disposable.run("display-message", "-p", "-t", "="+orphanName+":", "#{session_id}")
	listedBefore := callBrokerControl(t, func(w *lockedWriter) { h.server.ephemeralList(w) })
	var orphanInfo *proto.EphemeralSessionInfo
	for i := range listedBefore.EphemeralSessions {
		if listedBefore.EphemeralSessions[i].Authority.SessionID == orphanID {
			orphanInfo = &listedBefore.EphemeralSessions[i]
			break
		}
	}
	if orphanInfo == nil || orphanInfo.Unified == nil || orphanInfo.Unified.State != proto.UnifiedSessionAdoptable {
		t.Fatalf("expected post-restart orphan in ephemeral_list with state=adoptable, got %+v", listedBefore.EphemeralSessions)
	}
	orphanAuth := orphanInfo.Authority
	adoptResp := callBrokerControl(t, func(w *lockedWriter) {
		h.server.adopt(w, proto.Control{Type: "adopt", ServerLabel: "main", SessionID: orphanID, Authority: &orphanAuth})
	})
	if adoptResp.Type != "adopt_ok" {
		t.Fatalf("adopting surviving ephemeral shell failed: %+v", adoptResp)
	}
	listedAfter := callBrokerControl(t, func(w *lockedWriter) { h.server.ephemeralList(w) })
	foundOpen := false
	for _, s := range listedAfter.EphemeralSessions {
		if s.Authority.SessionID == orphanID && s.Unified != nil && s.Unified.State == proto.UnifiedSessionOpen {
			foundOpen = true
		}
	}
	if !foundOpen {
		t.Fatalf("adopted ephemeral shell must report state=open, got %+v", listedAfter.EphemeralSessions)
	}
}

func TestEphemeralDefaultPersistentNeverReapsAndDisablingSurfacesInventory(t *testing.T) {
	if testing.Short() {
		t.Skip("real tmux default persistence check")
	}
	if newEphemeralManager(0) != nil || newEphemeralManager(-5*time.Second) != nil {
		t.Fatal("newEphemeralManager must return nil when grace <= 0")
	}
	h := newEphemeralTestHarness(t, 8, 4, 0)
	if h.server.ephemeral != nil {
		t.Fatal("default persistent ephemeral config (TTL=0) must not construct detached reaper manager")
	}

	resp := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralCreate(w, proto.Control{Type: proto.ControlEphemeralCreate, ServerLabel: "main"})
	})
	if resp.Type != proto.ControlEphemeralCreateOk || resp.Ephemeral == nil {
		t.Fatalf("ephemeral_create failed: %+v", resp)
	}
	auth := resp.Ephemeral.Authority

	// Verify list exposes max_sessions and detached_ttl_seconds=0.
	listed := callBrokerControl(t, func(w *lockedWriter) { h.server.ephemeralList(w) })
	if listed.Type != proto.ControlEphemeralListOk || len(listed.EphemeralServers) != 1 ||
		listed.EphemeralServers[0].MaxSessions != 4 || listed.EphemeralServers[0].DetachedTTLSeconds != 0 {
		t.Fatalf("unexpected persistent ephemeral server metadata: %+v", listed.EphemeralServers)
	}

	// Real attach -> detach -> advance 30 days: MUST NOT reap!
	clientConn, serverConn := net.Pipe()
	attachDone := make(chan struct{})
	historyLimit := 200
	go func() {
		defer close(attachDone)
		h.server.attach(serverConn, &lockedWriter{w: serverConn}, proto.Control{
			Type:         "attach",
			Authority:    &auth,
			Mode:         "control",
			Engine:       "unified-dev",
			HistoryLimit: &historyLimit,
		})
	}()
	_ = clientConn.SetReadDeadline(time.Now().Add(5 * time.Second))
	if _, err := proto.ReadFrame(clientConn); err != nil {
		t.Fatalf("read initial attach frame: %v", err)
	}
	_ = clientConn.Close()
	<-attachDone

	h.now = h.now.Add(30 * 24 * time.Hour)
	if reaped := h.server.reapDetachedEphemerals(); reaped != 0 {
		t.Fatalf("persistent ephemeral shell must never reap, got %d", reaped)
	}
	listedAfter := callBrokerControl(t, func(w *lockedWriter) { h.server.ephemeralList(w) })
	if len(listedAfter.EphemeralSessions) != 1 || listedAfter.EphemeralSessions[0].Authority.SessionID != auth.SessionID {
		t.Fatalf("persistent ephemeral shell vanished after detach: %+v", listedAfter.EphemeralSessions)
	}

	// Turning ephemeral_enabled off later must surface surviving ephemeral sessions
	// on regular inventory so operators never have stranded invisible sessions.
	h.server.config.SessionCreate.EphemeralEnabled = false
	invDisabled := callBrokerControl(t, func(w *lockedWriter) { h.server.inventory(w) })
	foundSurfaced := false
	for _, s := range invDisabled.Servers[0].Sessions {
		if s.Authority.SessionID == auth.SessionID {
			foundSurfaced = true
		}
	}
	if !foundSurfaced {
		t.Fatalf("disabling ephemeral_enabled must surface surviving ephemeral session %s in regular inventory, got %+v", auth.SessionID, invDisabled.Servers[0].Sessions)
	}

	// Re-enable and confirm explicit promote & scrap still work cleanly with s.ephemeral == nil.
	h.server.config.SessionCreate.EphemeralEnabled = true
	resp2 := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralCreate(w, proto.Control{Type: proto.ControlEphemeralCreate, ServerLabel: "main"})
	})
	if resp2.Type != proto.ControlEphemeralCreateOk || resp2.Ephemeral == nil {
		t.Fatalf("second ephemeral_create failed: %+v", resp2)
	}
	auth2 := resp2.Ephemeral.Authority
	scrapResp := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralScrap(w, proto.Control{Type: proto.ControlEphemeralScrap, Authority: &auth2, Force: true})
	})
	if scrapResp.Type != proto.ControlEphemeralScrapOk {
		t.Fatalf("scrap with persistent config failed: %+v", scrapResp)
	}
	promResp := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralPromote(w, proto.Control{Type: proto.ControlEphemeralPromote, Authority: &auth, Name: "kept-forever"})
	})
	if promResp.Type != proto.ControlEphemeralPromoteOk {
		t.Fatalf("promote with persistent config failed: %+v", promResp)
	}
}

func TestEphemeralSharedSocketAliasOrderHidingAndCount(t *testing.T) {
	if testing.Short() {
		t.Skip("real tmux shared-socket alias check")
	}
	disp := newDisposable(t)
	disp.run("set-option", "-g", "default-shell", "/bin/sh")
	disp.run("set-option", "-g", "default-command", "")

	runtimeDir := t.TempDir()
	if err := os.Chmod(runtimeDir, 0o700); err != nil {
		t.Fatal(err)
	}
	cfgPath := filepath.Join(t.TempDir(), "broker.json")
	body, err := json.Marshal(map[string]any{
		"realm":     "local",
		"front_uid": os.Getuid(),
		// "alpha" is listed FIRST (so it becomes group.representative) while ONLY
		// "beta" is in session_create.servers and unified_terminal_dev.server.
		"servers": []any{
			map[string]any{"label": "alpha", "socket_path": disp.path},
			map[string]any{"label": "beta", "socket_path": disp.path},
		},
		"session_create": map[string]any{
			"enabled":           true,
			"servers":           []string{"beta"},
			"name_pattern":      "^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$",
			"max_sessions":      2,
			"columns":           80,
			"rows":              24,
			"ephemeral_enabled": true,
		},
		"unified_terminal_dev": map[string]any{
			"enabled":          true,
			"server":           "beta",
			"session":          "unified_target",
			"observer_session": "anchor",
			"runtime_dir":      runtimeDir,
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(cfgPath, body, 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := config.LoadBroker(cfgPath)
	if err != nil {
		t.Fatal(err)
	}
	effects, err := NewUnifiedDevPaneEffects(cfg)
	if err != nil {
		t.Fatal(err)
	}
	registry := newPaneRegistry(effects)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- effects.RunObserver(ctx, registry) }()
	t.Cleanup(func() {
		cancel()
		_ = registry.Close()
		<-done
	})

	srv := &Server{
		config:  cfg,
		panes:   registry,
		birth:   registry,
		unified: effects,
	}

	// Verify baseline regular session count (disposable creates 1 seed session).
	alphaSrv := cfg.Servers[0]
	betaSrv := cfg.Servers[1]
	baseCount, err := sessionCount(alphaSrv, srv.ephemeralEnabledForSelector(alphaSrv))
	if err != nil {
		t.Fatal(err)
	}

	// Create ephemeral shell on "beta" (the second alias on the shared socket).
	created := callBrokerControl(t, func(w *lockedWriter) {
		srv.ephemeralCreate(w, proto.Control{Type: proto.ControlEphemeralCreate, ServerLabel: "beta"})
	})
	if created.Type != proto.ControlEphemeralCreateOk || created.Ephemeral == nil {
		t.Fatalf("ephemeralCreate on beta failed: %+v", created)
	}
	ephemID := created.Ephemeral.Authority.SessionID

	// Regular inventory MUST hide the ephemeral session on BOTH shared-socket
	// aliases even though "alpha" (not ephemeral-enabled) is group.representative.
	inv := callBrokerControl(t, func(w *lockedWriter) { srv.inventory(w) })
	if inv.Type != "inventory_ok" || len(inv.Servers) != 2 {
		t.Fatalf("unexpected inventory: %+v", inv)
	}
	for _, sInv := range inv.Servers {
		for _, sess := range sInv.Sessions {
			if sess.Authority.SessionID == ephemID || isEphemeralSessionName(sess.Name) {
				t.Fatalf("ephemeral session leaked into regular inventory on alias %q: %+v", sInv.Label, sInv.Sessions)
			}
		}
	}

	// sessionCount MUST exclude the hidden ephemeral shell on the shared socket
	// while ephemeral_enabled is true, so creating 1 more ordinary session stays under max_sessions=2.
	countWithEphem, err := sessionCount(betaSrv, srv.ephemeralEnabledForSelector(betaSrv))
	if err != nil {
		t.Fatal(err)
	}
	if countWithEphem != baseCount {
		t.Fatalf("expected sessionCount=%d with hidden ephemeral shell, got %d", baseCount, countWithEphem)
	}

	// When ephemeral_enabled is turned off, BOTH inventory AND sessionCount
	// align: the surviving session surfaces and counts toward max_sessions.
	srv.config.SessionCreate.EphemeralEnabled = false
	invDisabled := callBrokerControl(t, func(w *lockedWriter) { srv.inventory(w) })
	foundAlpha, foundBeta := false, false
	for _, sInv := range invDisabled.Servers {
		for _, sess := range sInv.Sessions {
			if sess.Authority.SessionID == ephemID {
				if sInv.Label == "alpha" {
					foundAlpha = true
				}
				if sInv.Label == "beta" {
					foundBeta = true
				}
			}
		}
	}
	if !foundAlpha || !foundBeta {
		t.Fatalf("disabling ephemeral_enabled must surface surviving session on both aliases (alpha=%v, beta=%v)", foundAlpha, foundBeta)
	}
	countDisabled, err := sessionCount(betaSrv, srv.ephemeralEnabledForSelector(betaSrv))
	if err != nil {
		t.Fatal(err)
	}
	if countDisabled != baseCount+1 {
		t.Fatalf("expected surfaced ephemeral session to count toward sessionCount (%d), got %d", baseCount+1, countDisabled)
	}
}

func TestEphemeralBirthGeometryWorkspaceScopeMigrationAndPromoteCleanup(t *testing.T) {
	if testing.Short() {
		t.Skip("real tmux birth geometry and workspace scope test")
	}
	h := newEphemeralTestHarness(t, 8, 4, 0)
	h.server.config.SessionCreate.Columns = 0
	h.server.config.SessionCreate.Rows = 0

	// 1. Default birth geometry when neither client nor server specifies cols/rows: 120x36.
	defResp := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralCreate(w, proto.Control{Type: proto.ControlEphemeralCreate, ServerLabel: "main"})
	})
	if defResp.Type != proto.ControlEphemeralCreateOk || defResp.Ephemeral == nil {
		t.Fatalf("default ephemeral_create failed: %+v", defResp)
	}
	if defResp.Ephemeral.Width != proto.EphemeralDefaultCols || defResp.Ephemeral.Height != proto.EphemeralDefaultRows {
		t.Fatalf("expected default %dx%d birth geometry, got %dx%d",
			proto.EphemeralDefaultCols, proto.EphemeralDefaultRows, defResp.Ephemeral.Width, defResp.Ephemeral.Height)
	}
	if defResp.Ephemeral.WorkspaceScope != "" {
		t.Fatalf("expected empty workspace_scope by default, got %q", defResp.Ephemeral.WorkspaceScope)
	}

	// 2. Explicit bounded birth geometry + scratch workspace scope stamped atomically at birth.
	wsScratch := "scratch:temp-demo_1"
	wsSaved := "ws:0123456789abcdef0123456789abcdef"
	customResp := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralCreate(w, proto.Control{
			Type:           proto.ControlEphemeralCreate,
			ServerLabel:    "main",
			Cols:           148,
			Rows:           44,
			WorkspaceScope: wsScratch,
		})
	})
	if customResp.Type != proto.ControlEphemeralCreateOk || customResp.Ephemeral == nil {
		t.Fatalf("custom ephemeral_create failed: %+v", customResp)
	}
	if customResp.Ephemeral.Width != 148 || customResp.Ephemeral.Height != 44 {
		t.Fatalf("expected 148x44 birth geometry, got %dx%d", customResp.Ephemeral.Width, customResp.Ephemeral.Height)
	}
	if customResp.Ephemeral.WorkspaceScope != wsScratch {
		t.Fatalf("expected workspace_scope=%q, got %q", wsScratch, customResp.Ephemeral.WorkspaceScope)
	}
	auth := customResp.Ephemeral.Authority

	// 3. Scope migration updates @persea_ephemeral_workspace atomically and rejects invalid scopes.
	badScope := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralSetScope(w, proto.Control{
			Type:           proto.ControlEphemeralSetScope,
			Authority:      &auth,
			WorkspaceScope: "ws:bad;scope",
		})
	})
	if badScope.Type != proto.ControlEphemeralSetScopeRefused || badScope.Code != "invalid_scope" {
		t.Fatalf("expected invalid_scope refusal, got %+v", badScope)
	}
	setResp := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralSetScope(w, proto.Control{
			Type:           proto.ControlEphemeralSetScope,
			Authority:      &auth,
			WorkspaceScope: wsSaved,
		})
	})
	if setResp.Type != proto.ControlEphemeralSetScopeOk || setResp.WorkspaceScope != wsSaved {
		t.Fatalf("ephemeral_set_scope failed: %+v", setResp)
	}

	// Verify list reflects migrated scope and birth geometry.
	listResp := callBrokerControl(t, func(w *lockedWriter) { h.server.ephemeralList(w) })
	if listResp.Type != proto.ControlEphemeralListOk {
		t.Fatalf("ephemeral_list failed: %+v", listResp)
	}
	foundCustom := false
	for _, s := range listResp.EphemeralSessions {
		if s.Authority.SessionID == auth.SessionID {
			foundCustom = true
			if s.WorkspaceScope != wsSaved || s.Width != 148 || s.Height != 44 {
				t.Fatalf("unexpected listed shell metadata: %+v", s)
			}
		}
	}
	if !foundCustom {
		t.Fatalf("migrated shell %s missing from ephemeral_list", auth.SessionID)
	}

	// 4. Promoting clears @persea_ephemeral_workspace and prevents subsequent scope mutation.
	promResp := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralPromote(w, proto.Control{
			Type:      proto.ControlEphemeralPromote,
			Authority: &auth,
			Name:      "promoted-scoped",
		})
	})
	if promResp.Type != proto.ControlEphemeralPromoteOk {
		t.Fatalf("ephemeral_promote failed: %+v", promResp)
	}
	if optVal, err := tmuxOutput(h.server.config.Servers[0], "show-option", "-qv", "-t", "="+auth.SessionID+":", ephemeralWorkspaceOption); err == nil && strings.TrimSpace(optVal) != "" {
		t.Fatalf("promoted session kept %s=%q", ephemeralWorkspaceOption, optVal)
	}
	afterPromoteScope := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralSetScope(w, proto.Control{
			Type:           proto.ControlEphemeralSetScope,
			Authority:      &auth,
			WorkspaceScope: "standalone",
		})
	})
	if afterPromoteScope.Type != proto.ControlEphemeralSetScopeRefused || afterPromoteScope.Code != "not_ephemeral" {
		t.Fatalf("promoted session must refuse ephemeral_set_scope with not_ephemeral: %+v", afterPromoteScope)
	}
}

func TestEphemeralInventoryIsolationAndBusyReaperGuard(t *testing.T) {
	if testing.Short() {
		t.Skip("real tmux ephemeral inventory & busy reaper check")
	}
	h := newEphemeralTestHarness(t, 8, 4, 5*time.Minute)

	// Create one ephemeral shell and run a foreground command inside it so it is busy.
	resp := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralCreate(w, proto.Control{Type: proto.ControlEphemeralCreate, ServerLabel: "main"})
	})
	if resp.Type != proto.ControlEphemeralCreateOk || resp.Ephemeral == nil {
		t.Fatalf("ephemeral_create failed: %+v", resp)
	}
	auth := resp.Ephemeral.Authority
	ephemName := resp.Ephemeral.Name

	// 1. Broker inventory MUST keep ephemeral sessions out of r.Sessions while exposing them in r.EphemeralSessions.
	inv := callBrokerControl(t, func(w *lockedWriter) { h.server.inventory(w) })
	if inv.Type != "inventory_ok" || len(inv.Servers) != 1 {
		t.Fatalf("unexpected inventory: %+v", inv)
	}
	for _, s := range inv.Servers[0].Sessions {
		if s.Authority.SessionID == auth.SessionID || s.Name == ephemName {
			t.Fatalf("ephemeral session %s leaked into ordinary Sessions: %+v", ephemName, s)
		}
	}
	foundEphem := false
	for _, s := range inv.Servers[0].EphemeralSessions {
		if s.Authority.SessionID == auth.SessionID && s.Name == ephemName {
			foundEphem = true
		}
	}
	if !foundEphem {
		t.Fatalf("expected ephemeral session %s in EphemeralSessions, got %+v", ephemName, inv.Servers[0].EphemeralSessions)
	}

	// 2. Start a foreground sleep command so the pane is busy; reaping past grace MUST skip it!
	h.disposable.run("send-keys", "-t", "="+auth.SessionID+":", "sleep 60", "Enter")
	deadline := time.Now().Add(4 * time.Second)
	for {
		busy, _, err := inspectSessionBusy(h.tmuxServer, auth.SessionID)
		if err == nil && busy {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("timed out waiting for sleep 60 to mark ephemeral pane busy")
		}
		time.Sleep(50 * time.Millisecond)
	}
	h.now = h.now.Add(10 * time.Minute)
	if reaped := h.server.reapDetachedEphemerals(); reaped != 0 {
		t.Fatalf("busy ephemeral shell must not be reaped, got reaped=%d", reaped)
	}
	if _, err := details(h.tmuxServer, auth.SessionID); err != nil {
		t.Fatalf("busy ephemeral shell was destroyed during reap: %v", err)
	}
}

func TestInventorySendsEphemeralScopeOnlyWhenAsked(t *testing.T) {
	if testing.Short() {
		t.Skip("real tmux inventory check")
	}
	h := newEphemeralTestHarness(t, 8, 4, 5*time.Minute)
	const scope = "ws:0123456789abcdef0123456789abcdef"
	created := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralCreate(w, proto.Control{Type: proto.ControlEphemeralCreate, ServerLabel: "main", WorkspaceScope: scope})
	})
	if created.Type != proto.ControlEphemeralCreateOk || created.Ephemeral == nil {
		t.Fatalf("ephemeral_create failed: %+v", created)
	}
	sessionID := created.Ephemeral.Authority.SessionID
	// row returns the ephemeral session as a front door that asks for mode
	// receives it.
	row := func(mode string) proto.Session {
		t.Helper()
		inv := callBrokerControl(t, func(w *lockedWriter) { h.server.inventoryWithWitness(w, mode) })
		if inv.Type != "inventory_ok" || len(inv.Servers) != 1 || len(inv.Servers[0].EphemeralSessions) != 1 {
			t.Fatalf("mode %q: unexpected inventory %+v", mode, inv)
		}
		got := inv.Servers[0].EphemeralSessions[0]
		if got.Authority.SessionID != sessionID {
			t.Fatalf("mode %q: ephemeral session = %+v", mode, got)
		}
		return got
	}
	for mode, want := range map[string]string{
		"":                                   "",
		proto.BrokerCapabilityAgentWitness:   "",
		proto.BrokerCapabilityAgentWitnessV2: "",
		proto.BrokerCapabilityAgentWitnessV3: scope,
	} {
		if got := row(mode).WorkspaceScope; got != want {
			t.Errorf("mode %q: scope = %q, want %q", mode, got, want)
		}
	}

	// The option can be written from inside the shell. A value outside the
	// grammar must not leave the broker, and must not hide the session.
	for _, value := range []string{
		"", "ws:short", "standalone,1", "#{pid}", "standalone\nstandalone",
		scope + "0", "scratch:" + strings.Repeat("a", 65),
	} {
		h.disposable.run("set-option", "-t", "="+sessionID+":", ephemeralWorkspaceOption, value)
		if got := row(proto.BrokerCapabilityAgentWitnessV3).WorkspaceScope; got != "" {
			t.Errorf("option %q: scope = %q, want none", value, got)
		}
	}
	longest := "scratch:" + strings.Repeat("a", 64)
	h.disposable.run("set-option", "-t", "="+sessionID+":", ephemeralWorkspaceOption, longest)
	if got := row(proto.BrokerCapabilityAgentWitnessV3).WorkspaceScope; got != longest {
		t.Errorf("longest scope = %q, want %q", got, longest)
	}
}

func TestEphemeralCreateSourceUsesForegroundProcessCWD(t *testing.T) {
	if testing.Short() {
		t.Skip("real tmux foreground cwd check")
	}
	h := newEphemeralTestHarness(t, 8, 4, 5*time.Minute)
	baseDir := t.TempDir()
	shellDir := filepath.Join(baseDir, "shell")
	agentDir := filepath.Join(baseDir, "agent")
	if err := os.MkdirAll(shellDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(agentDir, 0o755); err != nil {
		t.Fatal(err)
	}
	// Resolve symlinks (e.g. /tmp -> /private/tmp or bind mounts) so exact path checks match /proc/*/cwd.
	if realShell, err := filepath.EvalSymlinks(shellDir); err == nil {
		shellDir = realShell
	}
	if realAgent, err := filepath.EvalSymlinks(agentDir); err == nil {
		agentDir = realAgent
	}

	// Start an interactive shell with job control in shellDir, then launch a foreground
	// child in agentDir so the shell's /proc/<pane_pid>/cwd remains shellDir while
	// the foreground process group (TPGID) has cwd == agentDir.
	h.disposable.run("new-session", "-d", "-s", "fgsrc", "-c", shellDir, "bash", "--norc", "--noprofile", "-i")
	h.disposable.run("send-keys", "-t", "=fgsrc:", "(cd '"+agentDir+"' && exec sleep 60)", "Enter")

	inv := callBrokerControl(t, func(w *lockedWriter) { h.server.inventory(w) })
	var srcAuth proto.Authority
	for _, s := range inv.Servers[0].Sessions {
		if s.Name == "fgsrc" {
			srcAuth = s.Authority
		}
	}
	if srcAuth.SessionID == "" {
		t.Fatalf("source session fgsrc missing from inventory: %+v", inv.Servers[0].Sessions)
	}
	pidStr, ok := sessionField(h.tmuxServer, srcAuth.SessionID, "#{pane_pid}")
	if !ok {
		t.Fatal("failed to query fgsrc pane_pid")
	}
	panePID := 0
	for _, r := range strings.TrimSpace(pidStr) {
		if r >= '0' && r <= '9' {
			panePID = panePID*10 + int(r-'0')
		}
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		if got := resolvePaneForegroundCWD(panePID); got == agentDir {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for foreground process cwd=%q (got %q)", agentDir, resolvePaneForegroundCWD(panePID))
		}
		time.Sleep(50 * time.Millisecond)
	}
	// Confirm login shell itself stayed in shellDir (proving foreground TPGID was actually used).
	if shellCWD, err := os.Readlink(filepath.Join("/proc", strings.TrimSpace(pidStr), "cwd")); err != nil || shellCWD != shellDir {
		t.Fatalf("test setup did not keep login shell in %q (got %q, err=%v)", shellDir, shellCWD, err)
	}

	resp := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralCreate(w, proto.Control{
			Type:            proto.ControlEphemeralCreate,
			ServerLabel:     "main",
			SourceAuthority: &srcAuth,
		})
	})
	if resp.Type != proto.ControlEphemeralCreateOk || resp.Ephemeral == nil {
		t.Fatalf("ephemeral_create with foreground source failed: %+v", resp)
	}
	if !resp.Ephemeral.SourceApplied {
		t.Fatalf("expected source_applied=true, got %+v", resp.Ephemeral)
	}
	if resp.Ephemeral.PanePath != agentDir {
		t.Fatalf("ephemeral shell opened in %q, want foreground cwd %q", resp.Ephemeral.PanePath, agentDir)
	}
}
