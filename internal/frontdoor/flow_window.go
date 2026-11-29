package frontdoor

import "time"

// FlowWindowBytes is the baseline (and slow-link floor) attachment bytes the
// front door keeps in flight to one browser before the browser acknowledges
// them.
//
// A WebSocket write completes once its bytes reach kernel and proxy buffers,
// so without a bound a slow link queues everything the broker has sent ahead
// of the next liveness PONG and WebSocket ping, and a browser that is merely
// slow is declared dead. With the baseline window, a control frame waits
// behind at most 128 KiB plus one 16 KiB attachment frame: at 32 KiB/s that is
// about 4.5 s, inside the browser's 10 s liveness challenge and the front
// door's 20 s WebSocket ping cycle.
//
// On fast links where ACKs drain quickly (<= flowWindowFastAck), the window
// adapts upward in flowWindowGrowStep increments up to FlowWindowMaxBytes
// (192 KiB), increasing pipelined catch-up throughput while keeping even an
// abrupt link drop to 32 KiB/s well inside the 10 s browser liveness challenge
// (192 KiB + 16 KiB = 208 KiB -> 6.5 s at 32 KiB/s, leaving 3.5 s headroom for
// BrokerWriteTimeout plus RTT/jitter) and the 15 s close grace. Any ACK older
// than flowWindowSlowAck immediately clamps the window back to FlowWindowBytes.
const (
	FlowWindowBytes    = 128 << 10
	FlowWindowMaxBytes = 192 << 10
	flowWindowGrowStep = 32 << 10
	flowWindowFastAck  = 150 * time.Millisecond
	flowWindowSlowAck  = 350 * time.Millisecond
)

// flowWindow tracks the attachment frames written to one WebSocket that the
// browser has not acknowledged yet. It is owned by the relay loop and needs
// no lock. While the window is open at most one frame is admitted past it,
// so the queue holds at most the current limit plus one frame.
type flowWindow struct {
	sizes          []int
	sentAt         []time.Time
	head           int
	sent           uint64
	acked          uint64
	inflight       int
	limit          int
	ackedSinceGrow int
	now            func() time.Time
}

func (w *flowWindow) clock() time.Time {
	if w.now != nil {
		return w.now()
	}
	return time.Now()
}

func (w *flowWindow) currentLimit() int {
	if w.limit < FlowWindowBytes {
		return FlowWindowBytes
	}
	return w.limit
}

// open reports whether the relay may take another broker frame.
func (w *flowWindow) open() bool {
	return w.inflight < w.currentLimit()
}

// record counts one attachment frame the relay has written.
func (w *flowWindow) record(size int) {
	if w.limit == 0 {
		w.limit = FlowWindowBytes
	}
	w.sizes = append(w.sizes, size)
	w.sentAt = append(w.sentAt, w.clock())
	w.sent++
	w.inflight += size
}

// ack applies a cumulative acknowledgement. It must acknowledge at least one
// frame not acknowledged before and no frame that was never sent: a count
// that repeats, goes back or runs ahead is a protocol violation.
func (w *flowWindow) ack(count uint64) bool {
	if count <= w.acked || count > w.sent {
		return false
	}
	limit := w.currentLimit()
	wasBusy := w.inflight >= limit/2
	oldestAt := w.sentAt[w.head]
	ackedBytes := 0
	for ; w.acked < count; w.acked++ {
		sz := w.sizes[w.head]
		w.inflight -= sz
		ackedBytes += sz
		w.head++
	}
	if w.head == len(w.sizes) {
		w.sizes, w.sentAt, w.head = w.sizes[:0], w.sentAt[:0], 0
	} else if w.head > len(w.sizes)/2 {
		w.sizes = append(w.sizes[:0], w.sizes[w.head:]...)
		w.sentAt = append(w.sentAt[:0], w.sentAt[w.head:]...)
		w.head = 0
	}
	age := w.clock().Sub(oldestAt)
	if age >= flowWindowSlowAck {
		w.limit = FlowWindowBytes
		w.ackedSinceGrow = 0
	} else if wasBusy && age <= flowWindowFastAck {
		w.ackedSinceGrow += ackedBytes
		if w.ackedSinceGrow >= limit {
			if limit+flowWindowGrowStep <= FlowWindowMaxBytes {
				w.limit = limit + flowWindowGrowStep
			} else {
				w.limit = FlowWindowMaxBytes
			}
			w.ackedSinceGrow = 0
		}
	}
	return true
}
