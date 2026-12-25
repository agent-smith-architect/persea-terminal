package broker

import (
	"errors"
	"strings"
	"testing"
	"time"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

func TestFirstLineAndTailBufferPreservesPreMarkerUnderHugeScrollback(t *testing.T) {
	t.Parallel()
	var buf firstLineAndTailBuffer
	buf.firstMax = 8192
	buf.tail.max = 256

	preLine := `PREM_TEST|{"v":1,"kind":"claude","id":"c1","gen":"gen-1"}` + "\n"
	if _, err := buf.Write([]byte(preLine)); err != nil {
		t.Fatal(err)
	}
	// Overflow the tail buffer by 40x to prove the pre-capture marker line is
	// never evicted by tailLimitedBuffer.
	payload := strings.Repeat("scrollback line content 0123456789\n", 300)
	if _, err := buf.Write([]byte(payload)); err != nil {
		t.Fatal(err)
	}
	metaLine := `META_TEST|%1|80|24|0|300|$1|{"v":1,"kind":"claude","id":"c1","gen":"gen-1"}` + "\n"
	if _, err := buf.Write([]byte(metaLine)); err != nil {
		t.Fatal(err)
	}

	if got := buf.firstLineString(); got != preLine {
		t.Fatalf("pre-capture marker line was lost under overflow: got %q want %q", got, preLine)
	}
	if !buf.tail.truncated {
		t.Fatalf("expected tail buffer to report truncation")
	}
	want := proto.Authority{SessionID: "$1"}
	cap, postMarker, err := parseAgentSnapshotCapture(buf.tail.String(), buf.tail.truncated, want, "META_TEST")
	if err != nil {
		t.Fatalf("parseAgentSnapshotCapture failed: %v", err)
	}
	if cap.PaneID != "%1" || cap.Width != 80 || cap.Height != 24 {
		t.Fatalf("unexpected capture metadata: %+v", cap)
	}
	wantMarker := `{"v":1,"kind":"claude","id":"c1","gen":"gen-1"}`
	if postMarker != wantMarker {
		t.Fatalf("postMarker mismatch: got %q want %q", postMarker, wantMarker)
	}
}

func TestGuardedSnapshotsSucceedWithLinkedShadowSessionAndRejectOtherSessionPane(t *testing.T) {
	t.Parallel()
	d := newDisposable(t)
	d.tmux.Label = "main"
	d.run("new-session", "-d", "-s", "work", "sh")
	d.run("new-session", "-d", "-s", "other", "sh")

	// Create a split pane AND a background window in `work` to verify both
	// active and non-active panes belonging to `work`.
	activePane := d.run("display-message", "-p", "-t", "=work:", "#{pane_id}")
	winID := d.run("display-message", "-p", "-t", "=work:", "#{window_id}")
	splitPane := d.run("split-window", "-d", "-P", "-F", "#{pane_id}", "-t", "=work:", "sh")
	bgPane := d.run("new-window", "-d", "-P", "-F", "#{pane_id}", "-t", "=work:", "sh")
	otherPane := d.run("display-message", "-p", "-t", "=other:", "#{pane_id}")

	srv := &Server{config: config.Broker{Realm: "test", Servers: []config.TmuxServer{d.tmux}}}
	inv := srv.inventoryServer(d.tmux, 32)
	var workAuth proto.Authority
	for _, s := range inv.Sessions {
		if s.Name == "work" {
			workAuth = s.Authority
		}
	}
	if workAuth.SessionID == "" {
		t.Fatalf("work session missing from inventory: %+v", inv.Sessions)
	}

	// Wait until the next whole second so the linked shadow session receives a
	// strictly later `#{session_created}` — mirroring live Persea attachments.
	for time.Now().Unix() <= workAuth.SessionCreated {
		time.Sleep(50 * time.Millisecond)
	}
	shadowName := "persea-attach-0123456789abcdef"
	d.run("new-session", "-d", "-s", shadowName, "sh")
	d.run("link-window", "-s", winID, "-t", shadowName+":1")
	d.run("kill-window", "-t", shadowName+":0")
	d.run("move-window", "-s", shadowName+":1", "-t", shadowName+":0")

	// Sanity check: confirm tmux resolves bare `-t activePane` to the newer
	// shadow session (reproducing the exact production failure mode).
	if gotBare := d.run("display-message", "-p", "-t", activePane, "#{session_id}"); gotBare == workAuth.SessionID {
		t.Fatalf("test setup failed to reproduce linked shadow session resolution: bare -t %s resolved to original session %s", activePane, gotBare)
	}

	marker := `{"v":1,"kind":"codex","id":"11111111-2222-3333-4444-555555555555","gen":"100-200-abcd"}`
	for _, pane := range []string{activePane, splitPane, bgPane} {
		d.run("set-option", "-p", "-t", pane, "@persea_agent", marker)
		cap1, err := guardedSnapshot(d.tmux, workAuth, pane, 20)
		if err != nil {
			t.Fatalf("guardedSnapshot(%s) with linked shadow session failed: %v", pane, err)
		}
		if cap1.PaneID != pane {
			t.Fatalf("guardedSnapshot pane mismatch: got %q want %q", cap1.PaneID, pane)
		}
		cap2, err := guardedAgentSnapshot(d.tmux, workAuth, pane, marker, 20)
		if err != nil {
			t.Fatalf("guardedAgentSnapshot(%s) with linked shadow session failed: %v", pane, err)
		}
		if cap2.PaneID != pane {
			t.Fatalf("guardedAgentSnapshot pane mismatch: got %q want %q", cap2.PaneID, pane)
		}
	}

	// A pane owned by another session MUST fail closed as errStaleTarget even
	// though `workAuth` itself is alive.
	d.run("set-option", "-p", "-t", otherPane, "@persea_agent", marker)
	if _, err := guardedSnapshot(d.tmux, workAuth, otherPane, 20); !errors.Is(err, errStaleTarget) {
		t.Fatalf("guardedSnapshot accepted pane from another session: err=%v", err)
	}
	if _, err := guardedAgentSnapshot(d.tmux, workAuth, otherPane, marker, 20); !errors.Is(err, errStaleTarget) {
		t.Fatalf("guardedAgentSnapshot accepted pane from another session: err=%v", err)
	}
}
