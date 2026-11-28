package frontdoor

import (
	"bytes"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"persea-terminal/internal/attachmentwire"
	"persea-terminal/internal/proto"
	"persea-terminal/internal/terminal"
)

// relayWSWriter decouples the relay select loop from a parked wsWritePump:
// priority control frames (PONG, input results, refusals) preempt queued
// attachment frames, and teardown does not hang behind a stalled write.
func TestRelayWSWriterNonBlockingPriorityAndBoundedClose(t *testing.T) {
	writes := make(chan wsWrite, 4)
	writerDone := make(chan struct{})
	dispatched := 0
	relay := newRelayWSWriter(writes, writerDone, func(int) { dispatched++ })

	// Dispatch first attachment frame; wsWritePump has not finished writing it.
	if !relay.enqueueAttachment(websocket.BinaryMessage, []byte("frame-1")) {
		t.Fatal("enqueueAttachment 1 failed")
	}
	if dispatched != 1 {
		t.Fatalf("dispatched after frame-1 = %d, want 1", dispatched)
	}
	first := <-writes
	if string(first.payload) != "frame-1" {
		t.Fatalf("first write = %q, want frame-1", first.payload)
	}
	// While first write is in flight, queue one more attachment frame plus a
	// priority PONG; neither call blocks, and flow accounting must NOT advance
	// for frame-2 until frame-2 is actually handed to wsWritePump.
	if !relay.enqueueAttachment(websocket.BinaryMessage, []byte("frame-2")) {
		t.Fatal("enqueueAttachment 2 failed")
	}
	if dispatched != 1 {
		t.Fatalf("dispatched while frame-2 queued = %d, want 1", dispatched)
	}
	if relay.canAcceptAttachment() {
		t.Fatal("canAcceptAttachment must be false while one attachment frame is queued")
	}
	if !relay.enqueuePriority(websocket.TextMessage, []byte("PERSEA-LIVENESS/1 PONG abc")) {
		t.Fatal("enqueuePriority failed")
	}
	// Completing frame-1 must dispatch the priority PONG before frame-2.
	if !relay.onResult(nil) {
		t.Fatal("onResult 1 failed")
	}
	second := <-writes
	if string(second.payload) != "PERSEA-LIVENESS/1 PONG abc" {
		t.Fatalf("second write = %q, want priority PONG ahead of frame-2", second.payload)
	}
	if dispatched != 1 {
		t.Fatalf("dispatched after PONG = %d, want 1", dispatched)
	}
	if !relay.onResult(nil) {
		t.Fatal("onResult 2 failed")
	}
	third := <-writes
	if string(third.payload) != "frame-2" {
		t.Fatalf("third write = %q, want frame-2", third.payload)
	}
	if dispatched != 2 {
		t.Fatalf("dispatched after frame-2 sent = %d, want 2", dispatched)
	}
	if !relay.canAcceptAttachment() {
		t.Fatal("canAcceptAttachment must reopen once pendingFrames drains")
	}
	// Close while third write never completes (simulating a wedged TCP peer):
	// closeWithFrame must return within wsCloseFlushTimeout + small margin.
	started := time.Now()
	relay.closeWithFrame(websocket.CloseNormalClosure, "control_displaced")
	elapsed := time.Since(started)
	if elapsed > wsCloseFlushTimeout+500*time.Millisecond {
		t.Fatalf("closeWithFrame stalled for %s (> %s)", elapsed, wsCloseFlushTimeout)
	}
	// Unblocking the stalled writer after closeWithFrame timed out must not block.
	third.result <- nil
	close(writerDone)
}

// closeWithFrame flushes queued priority results (such as PERSEA-INPUT/1) before
// sending the WebSocket Close frame so known input outcomes are not lost.
func TestRelayWSWriterCloseFlushesQueuedPriorityBeforeClose(t *testing.T) {
	writes := make(chan wsWrite, 4)
	writerDone := make(chan struct{})
	relay := newRelayWSWriter(writes, writerDone, nil)

	if !relay.enqueueAttachment(websocket.BinaryMessage, []byte("frame-1")) {
		t.Fatal("enqueueAttachment failed")
	}
	if !relay.enqueuePriority(websocket.TextMessage, []byte("PERSEA-INPUT/1 1")) {
		t.Fatal("enqueuePriority failed")
	}
	var order []string
	done := make(chan struct{})
	go func() {
		defer close(done)
		for i := 0; i < 3; i++ {
			req := <-writes
			if req.kind == websocket.CloseMessage {
				order = append(order, "CLOSE")
			} else {
				order = append(order, string(req.payload))
			}
			req.result <- nil
		}
	}()
	relay.closeWithFrame(websocket.CloseInternalServerErr, "broker_read")
	<-done
	if len(order) != 3 || order[0] != "frame-1" || order[1] != "PERSEA-INPUT/1 1" || order[2] != "CLOSE" {
		t.Fatalf("flush order = %v, want [frame-1 PERSEA-INPUT/1 1 CLOSE]", order)
	}
	close(writerDone)
}

// A broker that stops answering pings closes the attachment with
// broker_deadline while the flow window is open, and does NOT false-close
// while the relay has paused broker reads because the flow window is full.
func TestBrokerPongTimeoutClosesWhenOpenAndPausesWhenWindowFull(t *testing.T) {
	t.Run("closes_when_flow_open", func(t *testing.T) {
		broker := startFakeAttachBroker(t, false)
		broker.dropPings.Store(true)
		front, addr := startFrontHTTP(t, broker.listener.Addr().String())
		front.brokerPingInterval = 40 * time.Millisecond
		front.brokerPongTimeout = 120 * time.Millisecond
		authority := flowAuthority("broker-pong-open")
		handle, err := front.handles.mint(authority)
		if err != nil {
			t.Fatal(err)
		}
		client := &flowClient{t: t, ws: dialTerminalWS(t, front, addr, handle, "control")}
		defer client.ws.Close()
		for !bytes.Equal(client.data, []byte("ready")) {
			client.next()
		}
		if reason := readWSCloseReason(t, client.ws); reason != "broker_deadline" {
			t.Fatalf("close reason = %q, want broker_deadline", reason)
		}
		waitForNoLease(t, front.leases, authority)
	})

	t.Run("pauses_while_flow_window_full", func(t *testing.T) {
		broker := startFakeAttachBroker(t, false)
		broker.dropPings.Store(true)
		front, addr := startFrontHTTP(t, broker.listener.Addr().String())
		front.brokerPingInterval = 30 * time.Millisecond
		front.brokerPongTimeout = 100 * time.Millisecond
		authority := flowAuthority("broker-pong-paused")
		handle, err := front.handles.mint(authority)
		if err != nil {
			t.Fatal(err)
		}
		client := &flowClient{t: t, ws: dialTerminalWS(t, front, addr, handle, "control")}
		defer client.ws.Close()
		for !bytes.Equal(client.data, []byte("ready")) {
			client.next()
		}
		// Fill the flow window (8 × 16 KiB + 1 extra frame) without acknowledging
		// so broker reads pause; ACKing the first window leaves flow open afterwards.
		for i := 0; i < 9; i++ {
			flowOutput(t, broker, i, 16<<10)
		}
		for client.bytes < FlowWindowBytes {
			client.next()
		}
		// Wait past 3x brokerPongTimeout: liveness PING must still get PONG
		// because broker pong timeout is paused while !flow.open().
		time.Sleep(350 * time.Millisecond)
		requireFlowPaused(t, client, "0123456789abcdef0123456789abcdef")

		// Acknowledge to reopen flow window; drain any remaining queued output
		// while the resumed broker pong timer expires and closes with broker_deadline.
		client.ack(client.frames)
		_ = client.ws.SetReadDeadline(time.Now().Add(3 * time.Second))
		for {
			_, _, err := client.ws.ReadMessage()
			if err == nil {
				continue
			}
			closeErr, ok := err.(*websocket.CloseError)
			if !ok || closeErr.Text != "broker_deadline" {
				t.Fatalf("close err after flow reopened = %v, want close broker_deadline", err)
			}
			break
		}
		waitForNoLease(t, front.leases, authority)
	})
}

// Control-only Resume typing requests flush any held-back consumption receipt
// before forwarding resume_input, relay RESUMED/STILL_PAUSED back to the
// browser, and are refused with observe_mode on observe handles.
func TestInputResumeRelayFlushesReceiptAndRelaysVerdict(t *testing.T) {
	broker := startFakeAttachBroker(t, false)
	front, addr := startFrontHTTP(t, broker.listener.Addr().String())
	front.receiptInterval = 10 * time.Second
	authority := flowAuthority("input-resume-relay")
	handle, err := front.handles.mint(authority)
	if err != nil {
		t.Fatal(err)
	}
	client := &flowClient{t: t, ws: dialTerminalWS(t, front, addr, handle, "control")}
	defer client.ws.Close()
	for !bytes.Equal(client.data, []byte("ready")) {
		client.next()
	}
	// Send 2 extra frames and ACK only 1 of them so flow.inflight > 0 and
	// receiptInterval holds back the receipt.
	flowOutput(t, broker, 0, 64)
	flowOutput(t, broker, 1, 64)
	client.next()
	client.next()
	// First ACK is sent immediately (receiptSent is zero), second is held back.
	client.ack(1)
	select {
	case got := <-broker.receipts:
		if got != 1 {
			t.Fatalf("first receipt = %d, want 1", got)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("first receipt did not reach broker")
	}
	client.ack(2)
	// Send control-only Resume typing request: front door must flush receipt 2
	// before resume_input reaches the broker.
	req, err := attachmentwire.EncodeTransportInputResume(attachmentwire.TransportInputResumeRequest, attachmentwire.BrowserToServer)
	if err != nil {
		t.Fatal(err)
	}
	if err := client.ws.WriteMessage(websocket.TextMessage, req); err != nil {
		t.Fatal(err)
	}
	select {
	case got := <-broker.receipts:
		if got != 2 {
			t.Fatalf("flushed receipt = %d, want 2", got)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("held-back receipt was not flushed before resume_input")
	}
	select {
	case <-broker.resumes:
	case <-time.After(3 * time.Second):
		t.Fatal("resume_input did not reach broker")
	}
	broker.controls <- proto.Control{Type: "input_still_paused"}
	if got := readWSText(t, client.ws); got != "PERSEA-INPUT-RESUME/1 STILL_PAUSED" {
		t.Fatalf("still_paused relayed as %q", got)
	}
	broker.controls <- proto.Control{Type: "input_resumed"}
	if got := readWSText(t, client.ws); got != "PERSEA-INPUT-RESUME/1 RESUMED" {
		t.Fatalf("resumed relayed as %q", got)
	}

	// Observe handle must reject PERSEA-INPUT-RESUME/1 REQUEST with observe_mode.
	obsBroker := startFakeAttachBroker(t, false)
	obsFront, obsAddr := startFrontHTTP(t, obsBroker.listener.Addr().String())
	obsHandle, err := obsFront.handles.mint(flowAuthority("input-resume-observe"))
	if err != nil {
		t.Fatal(err)
	}
	obsWS := dialTerminalWS(t, obsFront, obsAddr, obsHandle, "observe")
	defer obsWS.Close()
	if got := readWSAttachment(t, obsWS); got.Type != terminal.FrameLive {
		t.Fatalf("observe initial frame = %+v", got)
	}
	if err := obsWS.WriteMessage(websocket.TextMessage, req); err != nil {
		t.Fatal(err)
	}
	if reason := readWSCloseReason(t, obsWS); reason != "observe_mode" {
		t.Fatalf("observe close reason = %q, want observe_mode", reason)
	}
}
