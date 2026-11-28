package broker

import (
	"errors"
	"sync"

	"persea-terminal/internal/unifiedjournal"
)

const (
	recordingReaderBytes = 128 << 20
	recordingReaderLimit = 64
	// The pointer-bearing queue node includes its allocator header and size
	// class rounding. Payload allocation is charged separately before copying.
	recordingTailNodeBytes = 128
	// At most one LIVE encoding and fixed queue/reader state exist per writer.
	recordingWriterBytes = (512 + 16) << 10
	recordingReaderFloor = 64<<10 + recordingTailNodeBytes
	// PREPARE additionally owns replay assembly and its encoding (at most
	// 16 KiB of replay). Keep this reserve through backlog settlement,
	// including a blocked PREPARE.
	recordingPrepareBytes = 2 << 20
	// An actual Epoch additionally owns bounded marker/replay/held buffers,
	// input/transitional queues, its PTY reader and small control egress. Bulk
	// capture and legacy LIVE JSON are absent on this explicit writer pairing.
	recordingAttachmentBytes = 4 << 20
	// The same byte ceiling covers queued nodes and payloads plus any event
	// still in the writer. Output beyond it is not copied: the subscriber
	// catches up from the journal instead.
	recordingTailBytes = 4<<20 + 64<<10
	// A catch-up round copies at most this much committed output plus event
	// index (and always at least one record) out of the journal. It is charged
	// to the reader's lease before the copy and released after its last write
	// returns.
	recordingCatchUpReadBytes = 512 << 10
	// Large full or suffix admissions stream in bounded rounds of at most this
	// size rather than pinning a multi-MiB snapshot in RAM through admission.
	recordingAdmissionReadBytes = 256 << 10
)

// recordingTailLimit names the bound that refused a tail event. The browser
// always sees one typed reason, subscriber_lagged; the name is for the
// operator log, so a reconnect can be traced to the bound that caused it.
type recordingTailLimit string

const (
	tailLimitSequenceGap recordingTailLimit = "sequence_gap"
	tailLimitQueueBytes  recordingTailLimit = "queue_bytes"
	tailLimitReaderBytes recordingTailLimit = "reader_bytes"
	tailLimitDetached    recordingTailLimit = "detached"
	tailLimitInvalid     recordingTailLimit = "invalid_event"
	// tailLimitCatchUpRead names a catch-up read the journal refused: the
	// generation's projection is gone or the cursor no longer matches it.
	tailLimitCatchUpRead recordingTailLimit = "catch_up_read"
)

var errRecordingReaders = errors.New("recording reader capacity exhausted")

// The budget follows copies, not registry membership. A removed subscriber can
// still own a snapshot or the event inside a blocked socket write. The budget
// lock never calls provider, journal, writer, or transport code.
type recordingReaderBudget struct {
	copies    *recordingCopyBudget
	mu        sync.Mutex
	limit     int64 // zero selects the production limit; tests can narrow it
	bytes     int64
	readers   int
	events    int
	snapshots int
}

type recordingReaderLease struct {
	budget          *recordingReaderBudget
	snapshotBytes   int64
	eventBytes      int64
	events          int
	detached        bool
	released        bool
	owners          int
	attachmentBytes int64
	transportBytes  int64
	catchUpBytes    int64
}

type recordingReaderUsage struct {
	Bytes, Limit    int64
	Readers, Events int
	Snapshots       int
}

func (budget *recordingReaderBudget) capacity() int64 {
	if budget.limit > 0 {
		return budget.limit
	}
	return recordingReaderBytes
}

func (budget *recordingReaderBudget) snapshot() recordingReaderUsage {
	budget.mutex().Lock()
	defer budget.mutex().Unlock()
	return recordingReaderUsage{budget.bytes, budget.capacity(), budget.readers, budget.events, budget.snapshots}
}

func (budget *recordingReaderBudget) acquire(snapshotBytes int64) (*recordingReaderLease, error) {
	budget.mutex().Lock()
	defer budget.mutex().Unlock()
	snapshotBytes += recordingPrepareBytes
	cost := int64(recordingWriterBytes+recordingReaderFloor) + snapshotBytes
	if snapshotBytes < recordingPrepareBytes || budget.readers >= recordingReaderLimit || cost > budget.capacity()-budget.bytes || !budget.copies.available(cost) {
		return nil, errRecordingReaders
	}
	budget.charge(cost)
	budget.readers++
	budget.snapshots++
	return &recordingReaderLease{budget: budget, snapshotBytes: snapshotBytes}, nil
}

func (lease *recordingReaderLease) reserveEvent(bytes int64) bool {
	return lease.reserveTailEvent(bytes) == ""
}

// reserveTailEvent charges one tail event to this lease, or names the bound
// that refuses it. The empty name means the event is owned until releaseEvent.
func (lease *recordingReaderLease) reserveTailEvent(bytes int64) recordingTailLimit {
	if lease == nil {
		return "" // hand-built subscribers are used only by protocol fixtures
	}
	budget := lease.budget
	budget.mutex().Lock()
	defer budget.mutex().Unlock()
	before := max(lease.eventBytes, int64(recordingReaderFloor))
	after := max(lease.eventBytes+bytes, int64(recordingReaderFloor))
	switch {
	case lease.detached:
		return tailLimitDetached
	case bytes < 0:
		return tailLimitInvalid
	case lease.eventBytes+bytes > recordingTailBytes:
		return tailLimitQueueBytes
	case after-before > budget.capacity()-budget.bytes || !budget.copies.available(after-before):
		return tailLimitReaderBytes
	}
	budget.charge(after - before)
	budget.events++
	lease.eventBytes += bytes
	lease.events++
	return ""
}

func (lease *recordingReaderLease) releaseEvent(bytes int64) {
	if lease == nil {
		return
	}
	budget := lease.budget
	budget.mutex().Lock()
	defer budget.mutex().Unlock()
	if lease.events <= 0 || bytes > lease.eventBytes {
		panic("recording: reader event released without ownership")
	}
	before := max(lease.eventBytes, int64(recordingReaderFloor))
	lease.eventBytes -= bytes
	budget.charge(max(lease.eventBytes, int64(recordingReaderFloor)) - before)
	lease.events--
	budget.events--
	lease.releaseLocked()
}

func (lease *recordingReaderLease) releaseSnapshot() {
	if lease == nil {
		return
	}
	budget := lease.budget
	budget.mutex().Lock()
	defer budget.mutex().Unlock()
	if lease.snapshotBytes != 0 {
		budget.charge(-lease.snapshotBytes)
		lease.snapshotBytes = 0
		budget.snapshots--
	}
	lease.releaseLocked()
}

// releaseSnapshotPayload refunds the initial snapshot event copy while keeping
// the admission scratch reserve (recordingPrepareBytes) and snapshot ownership
// through bounded admission streaming.
func (lease *recordingReaderLease) releaseSnapshotPayload() {
	if lease == nil {
		return
	}
	budget := lease.budget
	budget.mutex().Lock()
	defer budget.mutex().Unlock()
	if lease.snapshotBytes > recordingPrepareBytes {
		refund := lease.snapshotBytes - recordingPrepareBytes
		budget.charge(-refund)
		lease.snapshotBytes = recordingPrepareBytes
	}
}

func (lease *recordingReaderLease) detach() {
	if lease == nil {
		return
	}
	lease.budget.mutex().Lock()
	defer lease.budget.mutex().Unlock()
	lease.detached = true
	lease.releaseLocked()
}

func (lease *recordingReaderLease) releaseLocked() {
	if lease.released || !lease.detached || lease.snapshotBytes != 0 || lease.events != 0 || lease.owners != 0 || lease.transportBytes != 0 || lease.catchUpBytes != 0 {
		return
	}
	lease.released = true
	lease.budget.charge(-(recordingWriterBytes + recordingReaderFloor + lease.attachmentBytes))
	lease.budget.readers--
}

// acquireAttachment funds construction before an Epoch, PTY or initial frame
// exists. PREPARE extends this same lease; it never creates a second reader.
func (budget *recordingReaderBudget) acquireAttachment() (*recordingReaderLease, error) {
	lease, err := budget.acquire(0)
	if err != nil {
		return nil, err
	}
	budget.mutex().Lock()
	if recordingAttachmentBytes > budget.capacity()-budget.bytes || !budget.copies.available(recordingAttachmentBytes) {
		budget.mutex().Unlock()
		lease.releaseSnapshot()
		lease.detach()
		return nil, errRecordingReaders
	}
	budget.charge(recordingAttachmentBytes)
	lease.attachmentBytes, lease.owners = recordingAttachmentBytes, 1
	budget.mutex().Unlock()
	return lease, nil
}

func (lease *recordingReaderLease) hold() {
	if lease == nil {
		return
	}
	lease.budget.mutex().Lock()
	defer lease.budget.mutex().Unlock()
	if lease.released || lease.owners == 0 {
		panic("recording: hold after attachment settlement")
	}
	lease.owners++
}

func (lease *recordingReaderLease) done() {
	if lease == nil {
		return
	}
	lease.budget.mutex().Lock()
	defer lease.budget.mutex().Unlock()
	if lease.owners <= 0 {
		panic("recording: attachment owner released twice")
	}
	lease.owners--
	lease.releaseLocked()
}

func (lease *recordingReaderLease) reserveSnapshot(bytes int64) error {
	budget := lease.budget
	budget.mutex().Lock()
	defer budget.mutex().Unlock()
	bytes += recordingPrepareBytes
	delta := bytes - lease.snapshotBytes
	if lease.detached || bytes < recordingPrepareBytes || delta > budget.capacity()-budget.bytes || !budget.copies.available(delta) {
		return errRecordingReaders
	}
	if lease.snapshotBytes == 0 {
		budget.snapshots++
	}
	budget.charge(delta)
	lease.snapshotBytes = bytes
	return nil
}

// reserveCatchUp charges one catch-up read before its copy exists. False
// names the aggregate bound: the read must not happen.
func (lease *recordingReaderLease) reserveCatchUp(bytes int64) bool {
	if lease == nil {
		return true
	}
	budget := lease.budget
	budget.mutex().Lock()
	defer budget.mutex().Unlock()
	if lease.detached || bytes < 0 || bytes > budget.capacity()-budget.bytes || !budget.copies.available(bytes) {
		return false
	}
	budget.charge(bytes)
	lease.catchUpBytes += bytes
	return true
}

// releaseCatchUp settles a catch-up read after the writer's last use of it.
func (lease *recordingReaderLease) releaseCatchUp(bytes int64) {
	if lease == nil {
		return
	}
	budget := lease.budget
	budget.mutex().Lock()
	defer budget.mutex().Unlock()
	if bytes < 0 || bytes > lease.catchUpBytes {
		panic("recording: catch-up read released without ownership")
	}
	budget.charge(-bytes)
	lease.catchUpBytes -= bytes
	lease.releaseLocked()
}

func (lease *recordingReaderLease) reserveTransport(bytes int64) bool {
	if lease == nil {
		return true
	}
	budget := lease.budget
	budget.mutex().Lock()
	defer budget.mutex().Unlock()
	if lease.detached || bytes < 0 || bytes > budget.capacity()-budget.bytes || !budget.copies.available(bytes) {
		return false
	}
	budget.charge(bytes)
	lease.transportBytes += bytes
	return true
}

func (lease *recordingReaderLease) releaseTransport(bytes int64) {
	if lease == nil {
		return
	}
	budget := lease.budget
	budget.mutex().Lock()
	defer budget.mutex().Unlock()
	if bytes < 0 || bytes > lease.transportBytes {
		panic("recording: transport released without ownership")
	}
	budget.charge(-bytes)
	lease.transportBytes -= bytes
	lease.releaseLocked()
}

// AllocationCharge is shared with the journal so admission accounts for the
// allocation made by make([]byte, len), including allocator rounding.
func recordingEventBytes(event unifiedjournal.Event) int64 {
	return recordingTailNodeBytes + unifiedjournal.AllocationCharge(int64(len(event.Payload)))
}

func (subscriber *unifiedDevSubscriber) releaseEvent(event unifiedjournal.Event) {
	subscriber.lease.releaseEvent(recordingEventBytes(event))
}

// releaseSnapshot is a consumer settlement, separate from cancel. The returned
// event array and all of its payloads must be unreachable by that consumer.
func (subscriber *unifiedDevSubscriber) releaseSnapshot() {
	subscriber.lease.releaseSnapshot()
}

// The producer has closed data under subscriberMu. A concurrent receive owns
// its event until releaseEvent; only events actually drained here are refunded.
func (subscriber *unifiedDevSubscriber) drainClosed() {
	for event, open := subscriber.receive(); open; event, open = subscriber.receive() {
		subscriber.releaseEvent(event)
	}
}
