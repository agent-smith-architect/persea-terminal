package frontdoor

import (
	"testing"
	"time"
)

func TestFlowWindowAccountsCumulativeAcknowledgements(t *testing.T) {
	var w flowWindow
	if !w.open() {
		t.Fatal("an empty window is closed")
	}
	// Frames are admitted while the window is open; the one that crosses it
	// is the last until an acknowledgement arrives.
	frame := 48 << 10
	for w.open() {
		w.record(frame)
	}
	if w.sent != 3 || w.inflight != 3*frame {
		t.Fatalf("sent=%d inflight=%d, want 3 frames of %d", w.sent, w.inflight, frame)
	}
	for _, bad := range []uint64{0, 4, 1 << 63} {
		if w.ack(bad) {
			t.Fatalf("accepted acknowledgement %d with 3 sent and none acknowledged", bad)
		}
	}
	if !w.ack(1) || w.inflight != 2*frame || !w.open() {
		t.Fatalf("after ACK 1: inflight=%d open=%t", w.inflight, w.open())
	}
	if w.ack(1) {
		t.Fatal("accepted a repeated acknowledgement")
	}
	w.record(100)
	if !w.ack(4) || w.inflight != 0 || w.acked != 4 || w.head != 0 || len(w.sizes) != 0 {
		t.Fatalf("after ACK 4: inflight=%d acked=%d head=%d queued=%d", w.inflight, w.acked, w.head, len(w.sizes))
	}
	if w.ack(3) {
		t.Fatal("accepted an acknowledgement that goes back")
	}
}

// A long session never grows the queue beyond the frames in flight.
func TestFlowWindowQueueStaysBounded(t *testing.T) {
	var w flowWindow
	for i := 0; i < 100_000; i++ {
		w.record(64)
		w.record(64)
		if !w.ack(w.sent - 1) {
			t.Fatalf("round %d: acknowledgement refused", i)
		}
		if len(w.sizes)-w.head != 1 || cap(w.sizes) > 64 {
			t.Fatalf("round %d: %d queued of %d capacity", i, len(w.sizes)-w.head, cap(w.sizes))
		}
	}
}

func TestFlowWindowAdaptsOnFastAcksAndSnapsBackOnSlowAcks(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	w := flowWindow{now: func() time.Time { return now }}
	if w.currentLimit() != FlowWindowBytes {
		t.Fatalf("initial limit=%d want %d", w.currentLimit(), FlowWindowBytes)
	}

	// Fast full-window ACKs grow the window step-by-step up to FlowWindowMaxBytes.
	for step := 0; step < 6; step++ {
		for w.open() {
			w.record(16 << 10)
		}
		now = now.Add(40 * time.Millisecond)
		if !w.ack(w.sent) {
			t.Fatalf("step %d: ack rejected", step)
		}
	}
	if w.currentLimit() != FlowWindowMaxBytes {
		t.Fatalf("grown limit=%d want %d", w.currentLimit(), FlowWindowMaxBytes)
	}

	// A single slow ACK immediately clamps the window back to FlowWindowBytes.
	w.record(16 << 10)
	now = now.Add(flowWindowSlowAck + 10*time.Millisecond)
	if !w.ack(w.sent) {
		t.Fatal("slow ack rejected")
	}
	if w.currentLimit() != FlowWindowBytes {
		t.Fatalf("backed-off limit=%d want %d", w.currentLimit(), FlowWindowBytes)
	}

	// Lightly-loaded frames (< limit/2) must not grow the window.
	for i := 0; i < 32; i++ {
		w.record(8 << 10)
		now = now.Add(10 * time.Millisecond)
		if !w.ack(w.sent) {
			t.Fatalf("light round %d: ack rejected", i)
		}
	}
	if w.currentLimit() != FlowWindowBytes {
		t.Fatalf("light-load limit=%d want %d", w.currentLimit(), FlowWindowBytes)
	}
}
