package broker

import (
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
