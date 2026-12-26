package broker

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

func TestInventoryReportsPaneFactsAndNewlineTabPath(t *testing.T) {
	t.Parallel()
	d := newDisposable(t)
	d.tmux.Label = "main"
	weirdDir := filepath.Join(t.TempDir(), "dir\nwith\tnewline\tand\ttab")
	if err := os.Mkdir(weirdDir, 0700); err != nil {
		t.Fatal(err)
	}
	d.run("new-session", "-d", "-s", "weird", "-c", weirdDir, "sh")
	d.run("new-session", "-d", "-s", "sibling", "sh")
	srv := &Server{config: config.Broker{Realm: "test", Servers: []config.TmuxServer{d.tmux}}}
	var inv proto.ServerInventory
	var found, sibling *proto.Session
	deadline := time.Now().Add(2 * time.Second)
	for {
		inv = srv.inventoryServer(d.tmux, 32)
		if inv.Status != "ok" {
			t.Fatalf("inventory failed with newline+tab directory: %+v", inv)
		}
		found, sibling = nil, nil
		for i := range inv.Sessions {
			switch inv.Sessions[i].Name {
			case "weird":
				found = &inv.Sessions[i]
			case "sibling":
				sibling = &inv.Sessions[i]
			}
		}
		if found == nil || sibling == nil {
			t.Fatalf("expected both weird and sibling sessions intact, got: %+v", inv.Sessions)
		}
		if found.PaneCommand == "sh" || time.Now().After(deadline) {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if found.PaneCommand != "sh" {
		t.Fatalf("expected pane_command sh, got %q", found.PaneCommand)
	}
	if !strings.Contains(found.PanePath, "dirwithnewlineandtab") || strings.ContainsAny(found.PanePath, "\t\n\r") {
		t.Fatalf("expected sanitized pane_path without tabs/newlines, got %q", found.PanePath)
	}
	if !found.PanePathLossy {
		t.Fatalf("expected pane_path_lossy=true when sanitization modified directory, got false")
	}
	if sibling.PanePathLossy {
		t.Fatalf("expected pane_path_lossy=false for ordinary directory %q", sibling.PanePath)
	}
	if found.AlternateScreen {
		t.Fatalf("expected normal screen, got alternate_screen=true")
	}
}

func TestGuardedAgentInputMatchesGuardsAndDeliversBytes(t *testing.T) {
	t.Parallel()
	d := newDisposable(t)
	d.tmux.Label = "main"
	d.run("new-session", "-d", "-s", "worker", "sh")
	d.run("new-session", "-d", "-s", "other", "sh")
	srv := &Server{config: config.Broker{Realm: "test", Servers: []config.TmuxServer{d.tmux}}}
	var target, other proto.Session
	startDeadline := time.Now().Add(2 * time.Second)
	for {
		inv := srv.inventoryServer(d.tmux, 32)
		target, other = proto.Session{}, proto.Session{}
		for _, s := range inv.Sessions {
			if s.Name == "worker" {
				target = s
			} else if s.Name == "other" {
				other = s
			}
		}
		if target.Name == "" || other.Name == "" {
			t.Fatalf("expected worker and other sessions, got %+v", inv.Sessions)
		}
		if target.PaneCommand == "sh" || time.Now().After(startDeadline) {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if target.PaneCommand != "sh" {
		t.Fatalf("worker pane never settled on sh, got %q", target.PaneCommand)
	}
	det, err := revalidate("test", d.tmux, target.Authority)
	if err != nil {
		t.Fatalf("revalidate: %v", err)
	}

	// Process arguments must never carry secret input bytes.
	argv, script, err := guardedAgentInputScript(d.tmux, target.Authority, det.PaneID, []byte("SECRET_PAYLOAD"), "sh", true, "OK", "FAIL", "STALE")
	if err != nil {
		t.Fatalf("guardedAgentInputScript: %v", err)
	}
	joinedArgv := strings.Join(argv, " ")
	if strings.Contains(joinedArgv, "53 45 43") || strings.Contains(joinedArgv, "SECRET") || !strings.Contains(joinedArgv, "source-file -") {
		t.Fatalf("argv must use source-file - without input bytes, got %v", argv)
	}
	if !strings.Contains(script, "53 45 43") {
		t.Fatalf("stdin script missing hex payload")
	}

	// Mismatched expect_command fails closed with precondition_failed and sends nothing.
	res, err := runGuardedAgentInput(d.tmux, target.Authority, det.PaneID, []byte("echo SHOULD_NOT_RUN\r"), "vim", true)
	if err != nil {
		t.Fatalf("mismatch error: %v", err)
	}
	if res.code != "precondition_failed" || res.paneCommand != "sh" || res.alternate {
		t.Fatalf("expected precondition_failed(sh, false), got %+v", res)
	}

	// Synchronized panes are refused before any bytes reach tmux.
	d.run("set-window-option", "-t", target.Authority.SessionID, "synchronize-panes", "on")
	res, err = runGuardedAgentInput(d.tmux, target.Authority, det.PaneID, []byte("echo NO_SYNC\r"), "sh", true)
	if err != nil || res.code != "precondition_failed" {
		t.Fatalf("expected synchronize-panes refusal, got outcome=%+v err=%v", res, err)
	}
	d.run("set-window-option", "-t", target.Authority.SessionID, "synchronize-panes", "off")

	// Input-disabled pane (`select-pane -d`) is refused.
	d.run("select-pane", "-t", det.PaneID, "-d")
	res, err = runGuardedAgentInput(d.tmux, target.Authority, det.PaneID, []byte("echo NO_INPUT_OFF\r"), "sh", true)
	if err != nil || res.code != "precondition_failed" {
		t.Fatalf("expected pane_input_off refusal, got outcome=%+v err=%v", res, err)
	}
	d.run("select-pane", "-t", det.PaneID, "-e")

	// Copy-mode pane (`pane_in_mode`) is refused.
	d.run("copy-mode", "-t", det.PaneID)
	res, err = runGuardedAgentInput(d.tmux, target.Authority, det.PaneID, []byte("q"), "sh", true)
	if err != nil || res.code != "precondition_failed" {
		t.Fatalf("expected pane_in_mode refusal, got outcome=%+v err=%v", res, err)
	}
	d.run("send-keys", "-t", det.PaneID, "-X", "cancel")

	// Pane belonging to another session (simulating pane moved out of original session) fails as stale_target.
	wrongSession := target.Authority
	wrongSession.SessionID = other.Authority.SessionID
	wrongSession.SessionCreated = other.Authority.SessionCreated
	res, err = runGuardedAgentInput(d.tmux, wrongSession, det.PaneID, []byte("echo NO_WRONG_SESSION\r"), "", false)
	if err != nil || res.code != "stale_target" {
		t.Fatalf("expected stale_target for mismatched session_id, got outcome=%+v err=%v", res, err)
	}

	// Matching guards deliver exact bytes.
	marker := "PERSEA_AGENT_DELIVERED_OK"
	res, err = runGuardedAgentInput(d.tmux, target.Authority, det.PaneID, []byte("printf '"+marker+"\\n'\r"), "sh", true)
	if err != nil || res.code != "" {
		t.Fatalf("expected delivery ok, got outcome=%+v err=%v", res, err)
	}
	deadline := time.Now().Add(3 * time.Second)
	for {
		cap, capErr := guardedSnapshot(d.tmux, target.Authority, det.PaneID, 50)
		if capErr == nil && strings.Contains(cap.Output, marker) {
			for _, forbidden := range []string{"SHOULD_NOT_RUN", "NO_SYNC", "NO_INPUT_OFF", "NO_WRONG_SESSION"} {
				if strings.Contains(cap.Output, forbidden) {
					t.Fatalf("refused command %q leaked into pane", forbidden)
				}
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("marker %q never appeared in pane output", marker)
		}
		time.Sleep(50 * time.Millisecond)
	}

	// Enter alternate screen and verify expect_normal_screen refuses.
	res, err = runGuardedAgentInput(d.tmux, target.Authority, det.PaneID, []byte("printf '\\033[?1049h'\r"), "sh", true)
	if err != nil || res.code != "" {
		t.Fatalf("enter alt screen failed: outcome=%+v err=%v", res, err)
	}
	deadline = time.Now().Add(3 * time.Second)
	for {
		inv2 := srv.inventoryServer(d.tmux, 32)
		alt := false
		for _, s := range inv2.Sessions {
			if s.Name == "worker" {
				alt = s.AlternateScreen
			}
		}
		if alt {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("pane never entered alternate screen")
		}
		time.Sleep(50 * time.Millisecond)
	}
	res, err = runGuardedAgentInput(d.tmux, target.Authority, det.PaneID, []byte("echo NO_ALT\r"), "", true)
	if err != nil {
		t.Fatalf("alt check error: %v", err)
	}
	if res.code != "precondition_failed" || !res.alternate {
		t.Fatalf("expected precondition_failed with alternate=true, got %+v", res)
	}

	// Invalid expect_command characters are refused before tmux runs.
	if _, _, err := guardedAgentInputScript(d.tmux, target.Authority, det.PaneID, []byte("a"), "sh';touch /tmp/x", false, "OK", "FAIL", "STALE"); err == nil {
		t.Fatalf("expected invalid expect_command to be rejected")
	}

	// Stale authority is refused with stale_target.
	staleAuth := target.Authority
	staleAuth.SessionCreated++
	res, err = runGuardedAgentInput(d.tmux, staleAuth, det.PaneID, []byte("a"), "", false)
	if err != nil || res.code != "stale_target" {
		t.Fatalf("expected stale_target, got outcome=%+v err=%v", res, err)
	}
}

func TestGuardedAgentInputSucceedsWithLinkedShadowSessionAndRejectsInactivePane(t *testing.T) {
	t.Parallel()
	d := newDisposable(t)
	d.tmux.Label = "main"
	d.run("new-session", "-d", "-s", "work", "sh")
	d.run("new-session", "-d", "-s", "other", "sh")

	activePane := d.run("display-message", "-p", "-t", "=work:", "#{pane_id}")
	winID := d.run("display-message", "-p", "-t", "=work:", "#{window_id}")
	inactivePane := d.run("split-window", "-d", "-P", "-F", "#{pane_id}", "-t", "=work:", "sh")
	otherPane := d.run("display-message", "-p", "-t", "=other:", "#{pane_id}")

	srv := &Server{config: config.Broker{Realm: "test", Servers: []config.TmuxServer{d.tmux}}}
	var work proto.Session
	deadline := time.Now().Add(2 * time.Second)
	for {
		inv := srv.inventoryServer(d.tmux, 32)
		for _, s := range inv.Sessions {
			if s.Name == "work" {
				work = s
			}
		}
		if work.PaneCommand == "sh" || time.Now().After(deadline) {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if work.Authority.SessionID == "" {
		t.Fatalf("work session missing")
	}

	// Create a linked persea-attach-* shadow session with a strictly later session_created.
	for time.Now().Unix() <= work.Authority.SessionCreated {
		time.Sleep(50 * time.Millisecond)
	}
	shadowName := "persea-attach-fedcba9876543210"
	d.run("new-session", "-d", "-s", shadowName, "sh")
	d.run("link-window", "-s", winID, "-t", shadowName+":1")
	d.run("kill-window", "-t", shadowName+":0")
	d.run("move-window", "-s", shadowName+":1", "-t", shadowName+":0")

	// Delivery to activePane MUST succeed even with the linked shadow session.
	marker := "LINKED_SHADOW_INPUT_OK"
	res, err := runGuardedAgentInput(d.tmux, work.Authority, activePane, []byte("printf '"+marker+"\\n'\r"), "sh", true)
	if err != nil || res.code != "" {
		t.Fatalf("expected delivery ok with linked shadow session, got outcome=%+v err=%v", res, err)
	}
	waitDeadline := time.Now().Add(3 * time.Second)
	for {
		cap, capErr := guardedSnapshot(d.tmux, work.Authority, activePane, 30)
		if capErr == nil && strings.Contains(cap.Output, marker) {
			break
		}
		if time.Now().After(waitDeadline) {
			t.Fatalf("marker %q never appeared in active pane output (last err=%v)", marker, capErr)
		}
		time.Sleep(50 * time.Millisecond)
	}

	// Inactive split pane and other-session pane MUST still fail closed as stale_target.
	if res, err := runGuardedAgentInput(d.tmux, work.Authority, inactivePane, []byte("echo NO\r"), "", false); err != nil || res.code != "stale_target" {
		t.Fatalf("expected stale_target for inactive split pane, got outcome=%+v err=%v", res, err)
	}
	if res, err := runGuardedAgentInput(d.tmux, work.Authority, otherPane, []byte("echo NO\r"), "", false); err != nil || res.code != "stale_target" {
		t.Fatalf("expected stale_target for other-session pane, got outcome=%+v err=%v", res, err)
	}
}

func TestGuardedAgentInputPinnedPaneRefusesActivePaneSwitch(t *testing.T) {
	t.Parallel()
	d := newDisposable(t)
	d.tmux.Label = "main"
	d.run("new-session", "-d", "-s", "work", "sh")
	paneA := d.run("display-message", "-p", "-t", "=work:", "#{pane_id}")
	paneB := d.run("split-window", "-d", "-P", "-F", "#{pane_id}", "-t", "=work:", "sh")

	srv := &Server{config: config.Broker{Realm: "test", Servers: []config.TmuxServer{d.tmux}}}
	var work proto.Session
	deadline := time.Now().Add(2 * time.Second)
	for {
		inv := srv.inventoryServer(d.tmux, 32)
		for _, s := range inv.Sessions {
			if s.Name == "work" {
				work = s
			}
		}
		if work.PaneCommand == "sh" || time.Now().After(deadline) {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if work.Authority.SessionID == "" {
		t.Fatalf("work session missing")
	}

	// Step 1 on active paneA returns Pane == paneA in agent_input_ok.
	var wire1 bytes.Buffer
	srv.agentInput(&lockedWriter{w: &wire1}, proto.Control{
		Type:       "agent_input",
		Authority:  &work.Authority,
		InputBytes: []byte("# draftA"),
	})
	frame1, err := proto.ReadFrame(&wire1)
	if err != nil {
		t.Fatalf("read step-1 reply: %v", err)
	}
	ctrl1, err := proto.DecodeControl(frame1.Payload)
	if err != nil || ctrl1.Type != "agent_input_ok" || ctrl1.Pane != paneA {
		t.Fatalf("expected agent_input_ok with Pane=%s, got %+v err=%v", paneA, ctrl1, err)
	}

	// Switch active pane to paneB, then send pinned step 2 with ExpectedPaneID=paneA.
	d.run("select-pane", "-t", paneB)
	var wire2 bytes.Buffer
	srv.agentInput(&lockedWriter{w: &wire2}, proto.Control{
		Type:           "agent_input",
		Authority:      &work.Authority,
		InputBytes:     []byte("printf 'LEAKED_TO_B\\n'\r"),
		ExpectedPaneID: paneA,
	})
	frame2, err := proto.ReadFrame(&wire2)
	if err != nil {
		t.Fatalf("read step-2 reply: %v", err)
	}
	ctrl2, err := proto.DecodeControl(frame2.Payload)
	if err != nil || ctrl2.Type != "agent_input_refused" || ctrl2.Code != "precondition_failed" {
		t.Fatalf("expected precondition_failed when active pane switched from %s to %s, got %+v err=%v", paneA, paneB, ctrl2, err)
	}
	capB, err := guardedSnapshot(d.tmux, work.Authority, paneB, 30)
	if err != nil {
		t.Fatalf("snapshot paneB: %v", err)
	}
	if strings.Contains(capB.Output, "LEAKED_TO_B") {
		t.Fatalf("pinned input leaked into paneB: %q", capB.Output)
	}

	// Pinned send targeting current active paneB succeeds and reports Pane == paneB.
	var wire3 bytes.Buffer
	srv.agentInput(&lockedWriter{w: &wire3}, proto.Control{
		Type:           "agent_input",
		Authority:      &work.Authority,
		InputBytes:     []byte("# pinnedB"),
		ExpectedPaneID: paneB,
	})
	frame3, err := proto.ReadFrame(&wire3)
	if err != nil {
		t.Fatalf("read step-3 reply: %v", err)
	}
	ctrl3, err := proto.DecodeControl(frame3.Payload)
	if err != nil || ctrl3.Type != "agent_input_ok" || ctrl3.Pane != paneB {
		t.Fatalf("expected agent_input_ok with Pane=%s, got %+v err=%v", paneB, ctrl3, err)
	}
}

func TestRunGuardedAgentInputDistinguishesPreStartFromDeliveryUnknown(t *testing.T) {
	// Not parallel: swaps package-level agentInputCommandRunner.
	origRunner := agentInputCommandRunner
	t.Cleanup(func() { agentInputCommandRunner = origRunner })

	server := config.TmuxServer{Label: "main", SocketPath: "/tmp/nonexistent-test.sock"}
	auth := proto.Authority{
		Realm:          "test",
		Server:         "main",
		UID:            uint32(os.Getuid()),
		SelectorKind:   "socket_path",
		SelectorValue:  server.SocketPath,
		BootID:         "11111111-2222-3333-4444-555555555555",
		ServerPID:      1234,
		ServerStart:    5678,
		SessionID:      "$1",
		SessionCreated: 1700000000,
	}

	// 1. Pre-start failure (cmd.Start failed) -> definitive error (maps to input_failed).
	agentInputCommandRunner = func(ctx context.Context, argv []string, stdin string) (bool, string, string, error) {
		return false, "", "", errors.New("fork/exec tmux: no such file or directory")
	}
	if _, err := runGuardedAgentInput(server, auth, "%1", []byte("hi\r"), "", false); err == nil {
		t.Fatalf("expected error on pre-start failure")
	}

	// 2. Post-start timeout / exit error with no sentinel -> delivery_unknown (never stale_target/input_failed).
	agentInputCommandRunner = func(ctx context.Context, argv []string, stdin string) (bool, string, string, error) {
		return true, "", "lost server", context.DeadlineExceeded
	}
	out, err := runGuardedAgentInput(server, auth, "%1", []byte("hi\r"), "", false)
	if err != nil || out.code != "delivery_unknown" {
		t.Fatalf("expected delivery_unknown after post-start timeout, got outcome=%+v err=%v", out, err)
	}

	// 3. Post-start zero exit with empty stdout (e.g., pane exited between send and display-message) -> delivery_unknown.
	agentInputCommandRunner = func(ctx context.Context, argv []string, stdin string) (bool, string, string, error) {
		return true, "", "", nil
	}
	out, err = runGuardedAgentInput(server, auth, "%1", []byte("exit\r"), "", false)
	if err != nil || out.code != "delivery_unknown" {
		t.Fatalf("expected delivery_unknown when no sentinel was emitted after start, got outcome=%+v err=%v", out, err)
	}

	// 4. Explicit rejection sentinels retain definitive precondition_failed / stale_target.
	extractSentinel := func(script, suffix string) string {
		for _, tok := range strings.FieldsFunc(script, func(r rune) bool {
			return r == '\'' || r == '\t' || r == '\n' || r == ' '
		}) {
			if strings.HasPrefix(tok, "PERSEA_") && strings.HasSuffix(tok, "_"+suffix) {
				return tok
			}
		}
		t.Fatalf("missing sentinel %s in script:\n%s", suffix, script)
		return ""
	}
	agentInputCommandRunner = func(ctx context.Context, argv []string, stdin string) (bool, string, string, error) {
		return true, extractSentinel(stdin, "AGENT_FAIL") + "\t1\tvim\n", "", nil
	}
	out, err = runGuardedAgentInput(server, auth, "%1", []byte("hi"), "sh", true)
	if err != nil || out.code != "precondition_failed" || out.paneCommand != "vim" || !out.alternate {
		t.Fatalf("expected definitive precondition_failed, got outcome=%+v err=%v", out, err)
	}

	agentInputCommandRunner = func(ctx context.Context, argv []string, stdin string) (bool, string, string, error) {
		return true, extractSentinel(stdin, "AGENT_STALE") + "\n", "", nil
	}
	out, err = runGuardedAgentInput(server, auth, "%1", []byte("hi"), "", false)
	if err != nil || out.code != "stale_target" {
		t.Fatalf("expected definitive stale_target, got outcome=%+v err=%v", out, err)
	}
}
