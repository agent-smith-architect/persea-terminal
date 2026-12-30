package broker

import (
	"strings"
	"testing"
	"time"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

func TestSessionRenameOrdinaryCollisionInvalidEphemeralAndStale(t *testing.T) {
	if testing.Short() {
		t.Skip("real tmux session rename lifecycle")
	}
	h := newEphemeralTestHarness(t, 6, 4, 5*time.Minute)
	h.disposable.run("new-session", "-d", "-s", "work")
	h.disposable.run("new-session", "-d", "-s", "taken")

	inc, err := incarnation(h.tmuxServer)
	if err != nil {
		t.Fatalf("incarnation: %v", err)
	}
	workID := strings.TrimSpace(h.disposable.run("display-message", "-p", "-t", "=work:", "#{session_id}"))
	alphaDetails, err := details(h.tmuxServer, workID)
	if err != nil {
		t.Fatalf("details(work=%q): %v", workID, err)
	}
	alphaAuth := inc
	alphaAuth.Realm = h.server.config.Realm
	alphaAuth.Server = h.tmuxServer.Label
	alphaAuth.SessionID = alphaDetails.ID
	alphaAuth.SessionCreated = alphaDetails.Created

	// Reject bad names (separator, shadow prefix, ephemeral prefix).
	for _, bad := range []string{"bad:name", "bad.name", "persea-attach-0123456789abcdef0123456789abcdef", "persea-ephem-0123456789abcdef"} {
		resp := callBrokerControl(t, func(w *lockedWriter) {
			h.server.sessionRename(w, proto.Control{Type: proto.ControlSessionRename, Authority: &alphaAuth, Name: bad})
		})
		if resp.Type != proto.ControlSessionRenameRefused || resp.Code != "invalid_name" {
			t.Fatalf("expected invalid_name for %q, got %+v", bad, resp)
		}
	}

	// Reject duplicate name without mutating either session.
	dup := callBrokerControl(t, func(w *lockedWriter) {
		h.server.sessionRename(w, proto.Control{Type: proto.ControlSessionRename, Authority: &alphaAuth, Name: "taken"})
	})
	if dup.Type != proto.ControlSessionRenameRefused || dup.Code != "name_taken" {
		t.Fatalf("expected name_taken, got %+v", dup)
	}
	if d, err := details(h.tmuxServer, alphaAuth.SessionID); err != nil || d.Name != "work" {
		t.Fatalf("duplicate rename mutated work: d=%+v err=%v", d, err)
	}

	// Reject stale SessionCreated without touching alpha.
	staleAuth := alphaAuth
	staleAuth.SessionCreated++
	stale := callBrokerControl(t, func(w *lockedWriter) {
		h.server.sessionRename(w, proto.Control{Type: proto.ControlSessionRename, Authority: &staleAuth, Name: "never-applied"})
	})
	if stale.Type != proto.ControlSessionRenameRefused || stale.Code != "session_gone" {
		t.Fatalf("expected session_gone on stale authority, got %+v", stale)
	}

	// Reject ephemeral sessions (must use Keep/Promote instead).
	ephemCreated := callBrokerControl(t, func(w *lockedWriter) {
		h.server.ephemeralCreate(w, proto.Control{Type: proto.ControlEphemeralCreate, ServerLabel: "main"})
	})
	if ephemCreated.Type != proto.ControlEphemeralCreateOk || ephemCreated.Ephemeral == nil {
		t.Fatalf("ephemeral_create failed: %+v", ephemCreated)
	}
	ephemAuth := ephemCreated.Ephemeral.Authority
	ephemRefused := callBrokerControl(t, func(w *lockedWriter) {
		h.server.sessionRename(w, proto.Control{Type: proto.ControlSessionRename, Authority: &ephemAuth, Name: "not-promoted"})
	})
	if ephemRefused.Type != proto.ControlSessionRenameRefused || ephemRefused.Code != "is_ephemeral" {
		t.Fatalf("expected is_ephemeral, got %+v", ephemRefused)
	}
	if marker, _ := sessionField(h.tmuxServer, ephemAuth.SessionID, "#{"+ephemeralMarkerOption+"}"); strings.TrimSpace(marker) != "1" {
		t.Fatalf("refused rename disturbed ephemeral marker: %q", marker)
	}

	// Idempotent no-op rename to the same name succeeds.
	noop := callBrokerControl(t, func(w *lockedWriter) {
		h.server.sessionRename(w, proto.Control{Type: proto.ControlSessionRename, Authority: &alphaAuth, Name: "work"})
	})
	if noop.Type != proto.ControlSessionRenameOk || noop.OldName != "work" || noop.Name != "work" || noop.SessionID != alphaAuth.SessionID {
		t.Fatalf("noop rename mismatch: %+v", noop)
	}

	// Real in-place rename preserves session_id and reports exact old_name -> name.
	ok := callBrokerControl(t, func(w *lockedWriter) {
		h.server.sessionRename(w, proto.Control{Type: proto.ControlSessionRename, Authority: &alphaAuth, Name: "beta-renamed"})
	})
	if ok.Type != proto.ControlSessionRenameOk || ok.OldName != "work" || ok.Name != "beta-renamed" || ok.SessionID != alphaAuth.SessionID {
		t.Fatalf("session_rename failed: %+v", ok)
	}
	after, err := details(h.tmuxServer, alphaAuth.SessionID)
	if err != nil || after.Name != "beta-renamed" || after.Created != alphaAuth.SessionCreated {
		t.Fatalf("renamed session details mismatch: after=%+v err=%v", after, err)
	}

	// Works even when SessionCreate is disabled (baseline SessionNameRE still enforced).
	h.server.config.SessionCreate = &config.SessionCreate{Enabled: false}
	ok2 := callBrokerControl(t, func(w *lockedWriter) {
		h.server.sessionRename(w, proto.Control{Type: proto.ControlSessionRename, Authority: &alphaAuth, Name: "gamma_2"})
	})
	if ok2.Type != proto.ControlSessionRenameOk || ok2.OldName != "beta-renamed" || ok2.Name != "gamma_2" {
		t.Fatalf("rename with SessionCreate disabled failed: %+v", ok2)
	}
}
