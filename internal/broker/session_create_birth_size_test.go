package broker

import (
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"persea-terminal/internal/proto"
)

func TestCreateSessionBirthSizeLiveTmuxAndCapabilities(t *testing.T) {
	if testing.Short() {
		t.Skip("real tmux birth-size check")
	}
	h := newEphemeralTestHarnessWithOptIn(t, 10, 0, 0, false)
	h.server.config.FrontUID = uint32(os.Getuid())

	sockPath := filepath.Join(t.TempDir(), "broker.sock")
	ln, err := net.Listen("unix", sockPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go h.server.handleConn(c)
		}
	}()

	roundTrip := func(ctrls ...proto.Control) []proto.Control {
		t.Helper()
		conn, err := net.Dial("unix", sockPath)
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Close()
		out := make([]proto.Control, 0, len(ctrls))
		for _, ctrl := range ctrls {
			b, err := proto.MarshalControl(ctrl)
			if err != nil {
				t.Fatal(err)
			}
			if err := proto.WriteFrame(conn, proto.FrameControl, b); err != nil {
				t.Fatal(err)
			}
			f, err := proto.ReadFrame(conn)
			if err != nil {
				t.Fatal(err)
			}
			if f.Type != proto.FrameControl {
				t.Fatalf("expected control frame, got %v", f.Type)
			}
			reply, err := proto.DecodeControl(f.Payload)
			if err != nil {
				t.Fatal(err)
			}
			out = append(out, reply)
		}
		return out
	}

	replies := roundTrip(
		proto.Control{Type: "hello", V: 1},
		proto.Control{Type: "create", ServerLabel: "main", Name: "sized_birth", Cols: 160, Rows: 48},
	)
	if replies[0].Type != "hello_ok" || !replies[0].HasCapability(proto.BrokerCapabilityCreateSize) {
		t.Fatalf("expected hello_ok with create_size capability, got %+v", replies[0])
	}
	created := replies[1]
	if created.Type != "create_ok" || created.Cols != 160 || created.Rows != 48 || created.SessionID == "" {
		t.Fatalf("unexpected create_ok reply: %+v", created)
	}
	gotDims := strings.TrimSpace(h.disposable.run("display-message", "-p", "-t", created.SessionID, "#{window_width}x#{window_height}"))
	if gotDims != "160x48" {
		t.Fatalf("tmux window born with %q, want 160x48", gotDims)
	}

	// Default birth size (no cols/rows) falls back to server policy cleanly.
	defReplies := roundTrip(
		proto.Control{Type: "hello", V: 1},
		proto.Control{Type: "create", ServerLabel: "main", Name: "default_birth"},
	)
	if defReplies[1].Type != "create_ok" || defReplies[1].SessionID == "" {
		t.Fatalf("unexpected default create_ok reply: %+v", defReplies[1])
	}

	// Out-of-bounds dimensions refused at broker create handler level too.
	refused := callBrokerControl(t, func(w *lockedWriter) {
		h.server.create(w, proto.Control{Type: "create", ServerLabel: "main", Name: "too_big", Cols: 400, Rows: 200})
	})
	if refused.Type != "create_refused" || refused.Code != "invalid_size" {
		t.Fatalf("expected invalid_size refusal, got %+v", refused)
	}
}
