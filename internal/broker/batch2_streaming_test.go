package broker

import (
	"bytes"
	"context"
	"sync"
	"testing"
	"time"

	"persea-terminal/internal/attachmentwire"
	"persea-terminal/internal/proto"
	"persea-terminal/internal/terminal"
	"persea-terminal/internal/unifiedjournal"
)

func TestRecordingTailQueueNextBatchCoalescesAdjacentOutputAndStopsAtGeometry(t *testing.T) {
	t.Parallel()
	q := newRecordingTailQueue()
	q.push(unifiedjournal.Event{Kind: unifiedjournal.RecordOutput, Sequence: 2, Start: 0, End: 5, Payload: []byte("hello")})
	q.push(unifiedjournal.Event{Kind: unifiedjournal.RecordOutput, Sequence: 3, Start: 5, End: 6, Payload: []byte(" ")})
	q.push(unifiedjournal.Event{Kind: unifiedjournal.RecordOutput, Sequence: 4, Start: 6, End: 11, Payload: []byte("world")})
	q.push(unifiedjournal.Event{Kind: unifiedjournal.RecordGeometry, Sequence: 5, Start: 11, End: 11, Geometry: unifiedjournal.Geometry{Columns: 90, Rows: 30}})
	q.push(unifiedjournal.Event{Kind: unifiedjournal.RecordOutput, Sequence: 6, Start: 11, End: 15, Payload: []byte("next")})
	q.push(unifiedjournal.Event{Kind: unifiedjournal.RecordOutput, Sequence: 7, Start: 15, End: 25, Payload: []byte("0123456789")})

	batch1, state := q.nextBatch(unifiedLiveFrameBytes)
	if state != recordingTailEvent || len(batch1) != 3 {
		t.Fatalf("batch1 state=%v len=%d, want 3 output events", state, len(batch1))
	}
	batch2, state := q.nextBatch(unifiedLiveFrameBytes)
	if state != recordingTailEvent || len(batch2) != 1 || batch2[0].Kind != unifiedjournal.RecordGeometry {
		t.Fatalf("batch2 state=%v batch=%+v, want single geometry event", state, batch2)
	}
	// Cap at 8 bytes so 4-byte + 10-byte outputs are NOT coalesced past maxBytes.
	batch3, state := q.nextBatch(8)
	if state != recordingTailEvent || len(batch3) != 1 || string(batch3[0].Payload) != "next" {
		t.Fatalf("batch3 state=%v batch=%+v, want single 4-byte output", state, batch3)
	}
	batch4, state := q.nextBatch(8)
	if state != recordingTailEvent || len(batch4) != 1 || string(batch4[0].Payload) != "0123456789" {
		t.Fatalf("batch4 state=%v batch=%+v, want single 10-byte output", state, batch4)
	}
	q.close()
	if _, state := q.nextBatch(unifiedLiveFrameBytes); state != recordingTailClosed {
		t.Fatalf("closed state=%v, want recordingTailClosed", state)
	}
}

type syncedTestWire struct {
	mu               sync.Mutex
	buf              bytes.Buffer
	park             terminal.FrameType
	entered, release chan struct{}
	once             sync.Once
}

func (w *syncedTestWire) Write(p []byte) (int, error) {
	if w.park != "" {
		if frame, err := attachmentwire.Decode(p, attachmentwire.ServerToBrowser); err == nil && frame.Type == w.park {
			w.once.Do(func() { close(w.entered); <-w.release })
		}
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.buf.Write(p)
}

func (w *syncedTestWire) bytesCopy() []byte {
	w.mu.Lock()
	defer w.mu.Unlock()
	return bytes.Clone(w.buf.Bytes())
}

// Queued live-tail RecordOutput events coalesce into a single LIVE frame up to
// unifiedLiveFrameBytes, stopping at geometry boundaries and releasing every
// event's reader lease charge cleanly.
func TestUnifiedStreamTailCoalescesQueuedLiveOutputAndReleasesLeases(t *testing.T) {
	t.Parallel()
	effects, key := recordingReaderFixture(t, 0)
	wire := &syncedTestWire{park: terminal.FrameLive, entered: make(chan struct{}), release: make(chan struct{})}
	writer := &unifiedAttachmentFrameWriter{provider: effects, session: key.Session, downstream: &attachmentFrameWriter{wire: &lockedWriter{w: wire}}}
	var releaseOnce sync.Once
	unblock := func() { releaseOnce.Do(func() { close(wire.release) }) }
	defer writer.Close(context.Background())
	defer unblock()

	if err := admissionFrame(t, writer, terminal.FramePrepare); err != nil {
		t.Fatal(err)
	}
	if err := admissionFrame(t, writer, terminal.FrameCommit); err != nil {
		t.Fatal(err)
	}
	// Let streamTail rejoin the live queue before publishing.
	pollUntil(t, 5*time.Second, "tail rejoined live queue", func() bool {
		return !writer.tail.data.isCatchingUp()
	})
	// First event parks streamTail inside writeLiveMarkedLocked.
	first := []byte("HEAD:")
	rec1 := catchUpCommit(t, effects, key, first)
	catchUpPublish(t, effects, key, rec1, first)
	select {
	case <-wire.entered:
	case <-time.After(5 * time.Second):
		t.Fatal("first live write did not park")
	}

	// Publish 10 small outputs while streamTail is parked so they queue together.
	var want []byte
	want = append(want, first...)
	for i := 0; i < 10; i++ {
		chunk := []byte{'a' + byte(i), '\n'}
		rec := catchUpCommit(t, effects, key, chunk)
		catchUpPublish(t, effects, key, rec, chunk)
		want = append(want, chunk...)
	}
	pollUntil(t, 5*time.Second, "10 outputs queued on tail", func() bool {
		return writer.tail.data.len() == 10
	})
	unblock()

	pollUntil(t, 5*time.Second, "all coalesced live bytes written", func() bool {
		raw := wire.bytesCopy()
		var got []byte
		r := bytes.NewReader(raw)
		for {
			f, err := proto.ReadFrame(r)
			if err != nil {
				break
			}
			if f.Type != proto.FrameAttachment {
				continue
			}
			tf, err := attachmentwire.Decode(f.Payload, attachmentwire.ServerToBrowser)
			if err == nil && tf.Type == terminal.FrameLive {
				got = append(got, tf.Data...)
			}
		}
		return bytes.Equal(got, want)
	})

	raw := wire.bytesCopy()
	liveFrames := 0
	var lastPos *terminal.StreamPosition
	r := bytes.NewReader(raw)
	for {
		f, err := proto.ReadFrame(r)
		if err != nil {
			break
		}
		if f.Type != proto.FrameAttachment {
			continue
		}
		tf, err := attachmentwire.Decode(f.Payload, attachmentwire.ServerToBrowser)
		if err != nil {
			t.Fatal(err)
		}
		if tf.Type == terminal.FrameLive {
			liveFrames++
			lastPos = tf.Position
		}
	}
	// First parked event (1 frame) + 10 queued outputs coalesced into 1 frame = 2 frames (far fewer than 11).
	if liveFrames != 2 {
		t.Fatalf("liveFrames = %d, want 2 (1 parked + 10 coalesced)", liveFrames)
	}
	if lastPos == nil || lastPos.Offset != uint64(len(want)) {
		t.Fatalf("last live position = %+v, want offset %d", lastPos, len(want))
	}
	pollUntil(t, 5*time.Second, "tail event leases released", func() bool {
		return effects.readers.snapshot().Events == 0
	})
	_ = writer.Close(context.Background())
	pollUntil(t, 5*time.Second, "reader budget fully released", func() bool {
		got := effects.readers.snapshot()
		return got.Bytes == 0 && got.Readers == 0 && got.Events == 0
	})
}

// Large admissions (> recordingAdmissionReadBytes) stream through bounded
// catch-up rounds during FrameCommit rather than pinning the whole multi-MiB
// snapshot in memory, while still delivering every byte and geometry record in
// order before FrameCommit returns (and before MODE).
func TestUnifiedLargeAdmissionStreamsInBoundedRoundsBeforeMode(t *testing.T) {
	t.Parallel()
	effects, key := recordingReaderFixture(t, 0)
	// Commit 64 × 24 KiB (= 1.5 MiB) with a mid-stream geometry change.
	var want []byte
	for i := 0; i < 64; i++ {
		if i == 32 {
			effects.journalMu.Lock()
			rec, err := effects.realm.AppendGeometry(key, unifiedjournal.Geometry{Columns: 100, Rows: 30})
			if err == nil {
				err = effects.realm.Sync(key)
			}
			if err == nil {
				err = effects.realm.AdvanceCommitted(key, rec)
			}
			effects.journalMu.Unlock()
			if err != nil {
				t.Fatal(err)
			}
			effects.subscriberMu.Lock()
			effects.publishedSequence[key] = rec.Sequence
			effects.subscriberMu.Unlock()
		}
		chunk := bytes.Repeat([]byte{byte('A' + i%26)}, 24<<10)
		rec := catchUpCommit(t, effects, key, chunk)
		catchUpPublish(t, effects, key, rec, chunk)
		want = append(want, chunk...)
	}

	// Set reader budget SMALLER than the 1.5 MiB full snapshot so an unbounded
	// snapshot copy would fail admission, while bounded 256 KiB rounds succeed.
	tightLimit := int64(recordingWriterBytes+recordingReaderFloor+recordingPrepareBytes) + 768<<10
	effects.readers.mutex().Lock()
	effects.readers.limit = tightLimit
	effects.readers.mutex().Unlock()

	wire := &syncedTestWire{}
	writer := &unifiedAttachmentFrameWriter{provider: effects, session: key.Session, downstream: &attachmentFrameWriter{wire: &lockedWriter{w: wire}}}
	defer writer.Close(context.Background())

	if err := admissionFrame(t, writer, terminal.FramePrepare); err != nil {
		t.Fatalf("bounded PREPARE failed under tight budget: %v", err)
	}
	if writer.admissionTarget == 0 {
		t.Fatal("expected large admission to record admissionTarget for bounded streaming")
	}
	if got := effects.readers.snapshot(); got.Bytes > tightLimit {
		t.Fatalf("PREPARE exceeded tight budget: %+v limit=%d", got, tightLimit)
	}
	if err := admissionFrame(t, writer, terminal.FrameCommit); err != nil {
		t.Fatalf("bounded COMMIT streaming failed: %v", err)
	}

	// Everything committed at open MUST already be on wire before FrameCommit returns (before MODE).
	raw := wire.bytesCopy()
	var got []byte
	sawGeometry100x30 := false
	r := bytes.NewReader(raw)
	for {
		f, err := proto.ReadFrame(r)
		if err != nil {
			break
		}
		if f.Type != proto.FrameAttachment {
			continue
		}
		tf, err := attachmentwire.Decode(f.Payload, attachmentwire.ServerToBrowser)
		if err != nil {
			t.Fatal(err)
		}
		switch tf.Type {
		case terminal.FramePrepare:
			got = append(got, tf.Replay...)
			if tf.Kind == terminal.CutResize && tf.Columns == 100 && tf.Rows == 30 {
				sawGeometry100x30 = true
			}
		case terminal.FrameLive:
			got = append(got, tf.Data...)
		}
	}
	if !bytes.Equal(got, want) {
		t.Fatalf("streamed admission bytes = %d, want %d", len(got), len(want))
	}
	if !sawGeometry100x30 {
		t.Fatal("mid-stream geometry record 100x30 missing from bounded admission stream")
	}
	_ = writer.Close(context.Background())
	pollUntil(t, 5*time.Second, "reader budget settled after bounded admission", func() bool {
		got := effects.readers.snapshot()
		return got.Bytes == 0 && got.Readers == 0 && got.Snapshots == 0
	})
}
