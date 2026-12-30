package broker

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"persea-terminal/internal/attachmentwire"
	"persea-terminal/internal/config"
	"persea-terminal/internal/controlmode"
	"persea-terminal/internal/proto"
	"persea-terminal/internal/terminal"
	"persea-terminal/internal/unifiedjournal"
	"persea-terminal/internal/unixcred"
)

const HistoryLineLimit = 1000
const HistoryByteLimit = proto.MaxData
const (
	SnapshotDefaultDepth = 1000
	SnapshotLineLimit    = 5000
)
const SnapshotByteLimit = 2 * 1024 * 1024
const InventorySessionLimit = 128
const SetupTimeout = 2 * time.Second
const AttachSetupTimeout = SetupTimeout
const ImageStageTimeout = 15 * time.Second
const FileStageTimeout = 30 * time.Second
const AttachedReadTimeout = 100 * time.Second
const (
	defaultBrokerStageInFlightBytes = int64(64 << 20)
	defaultBrokerStageConcurrent    = 2
	stagingReapInterval             = 15 * time.Minute
	maxSupersededAgentGens          = 512
	maxStickyCodexBindings          = 256
)

var (
	errStageFrameMismatch   = errors.New("stage frame mismatch")
	errStageBudgetFull      = errors.New("stage budget full")
	errControlFrameRequired = errors.New("control frame required")
)

type Server struct {
	socketPath         string
	config             config.Broker
	images             *imageStager
	files              *fileBrowser
	reviews            *reviewStore
	notes              *noteStore
	ephemeral          *ephemeralManager
	panes              *paneRegistry
	birth              sessionBirthEffect
	unified            *UnifiedDevPaneEffects
	inventoryTurn      atomic.Uint64
	imageStageTimeout  time.Duration
	stageMu            sync.Mutex
	stageInFlightBytes int64
	stageInFlightCount int
	stageByteLimit     int64
	stageCountLimit    int
	supersededMu       sync.Mutex
	supersededGens     map[string]struct{}
	supersededOrder    []string
	stickyCodexMu      sync.Mutex
	stickyCodex        map[string]stickyCodexBinding
	stickyCodexOrder   []string
	discoveryEnv       func(uint32) agentDiscoveryEnv
}

func (s *Server) agentDiscoveryEnvFor(uid uint32) agentDiscoveryEnv {
	if s != nil && s.discoveryEnv != nil {
		return s.discoveryEnv(uid)
	}
	return defaultAgentDiscoveryEnv(uid)
}

func (s *Server) snapshotStickyCodex() map[string]stickyCodexBinding {
	if s == nil {
		return nil
	}
	s.stickyCodexMu.Lock()
	defer s.stickyCodexMu.Unlock()
	if len(s.stickyCodex) == 0 {
		return nil
	}
	out := make(map[string]stickyCodexBinding, len(s.stickyCodex))
	for k, v := range s.stickyCodex {
		out[k] = v
	}
	return out
}

func (s *Server) updateStickyCodex(matched map[string]discoveredAgent, seenCodexKeys map[string]bool) {
	if s == nil {
		return
	}
	s.stickyCodexMu.Lock()
	defer s.stickyCodexMu.Unlock()
	if s.stickyCodex == nil && len(matched) == 0 {
		return
	}
	if s.stickyCodex == nil {
		s.stickyCodex = make(map[string]stickyCodexBinding, 16)
	}
	// Evict panes that are no longer running Codex.
	if len(s.stickyCodex) > 0 {
		kept := s.stickyCodexOrder[:0]
		for _, k := range s.stickyCodexOrder {
			if _, ok := matched[k]; ok || seenCodexKeys[k] {
				kept = append(kept, k)
			} else {
				delete(s.stickyCodex, k)
			}
		}
		s.stickyCodexOrder = kept
	}
	for k, disc := range matched {
		if disc.Kind != "codex" || disc.ID == "" || disc.PID <= 0 || disc.Start == 0 {
			continue
		}
		if _, exists := s.stickyCodex[k]; !exists {
			if len(s.stickyCodexOrder) >= maxStickyCodexBindings {
				evict := s.stickyCodexOrder[0]
				s.stickyCodexOrder = s.stickyCodexOrder[1:]
				delete(s.stickyCodex, evict)
			}
			s.stickyCodexOrder = append(s.stickyCodexOrder, k)
		}
		s.stickyCodex[k] = stickyCodexBinding{PID: disc.PID, Start: disc.Start, ThreadID: disc.ID}
	}
}

func (s *Server) consumeDeadStickyCodex(physKey string, uid uint32) (int, uint64, bool) {
	if s == nil || physKey == "" {
		return 0, 0, false
	}
	s.stickyCodexMu.Lock()
	prev, ok := s.stickyCodex[physKey]
	if ok {
		delete(s.stickyCodex, physKey)
	}
	s.stickyCodexMu.Unlock()
	if !ok || prev.PID <= 0 || prev.Start == 0 {
		return 0, 0, false
	}
	info, err := (linuxAgentProcInspector{}).Inspect(context.Background(), prev.PID)
	if err != nil {
		if isDefinitiveProcAbsence(err) {
			return prev.PID, prev.Start, true
		}
		return 0, 0, false
	}
	if isDeadProcState(info.State) || info.UID != uid || info.StartTime != prev.Start {
		return prev.PID, prev.Start, true
	}
	return 0, 0, false
}

func (s *Server) recordSupersededMarkerGen(paneID, markerGen string) {
	if s == nil || paneID == "" || markerGen == "" {
		return
	}
	key := paneID + "\x00" + markerGen
	s.supersededMu.Lock()
	defer s.supersededMu.Unlock()
	if s.supersededGens == nil {
		s.supersededGens = make(map[string]struct{}, 32)
	}
	if _, exists := s.supersededGens[key]; exists {
		return
	}
	if len(s.supersededOrder) >= maxSupersededAgentGens {
		evict := s.supersededOrder[0]
		s.supersededOrder = s.supersededOrder[1:]
		delete(s.supersededGens, evict)
	}
	s.supersededGens[key] = struct{}{}
	s.supersededOrder = append(s.supersededOrder, key)
}

func (s *Server) isSupersededMarkerGen(paneID, markerGen string) bool {
	if s == nil || paneID == "" || markerGen == "" {
		return false
	}
	s.supersededMu.Lock()
	defer s.supersededMu.Unlock()
	_, ok := s.supersededGens[paneID+"\x00"+markerGen]
	return ok
}

func (s *Server) admitStagePayload(size int64) (func(), bool) {
	if size < 0 {
		return nil, false
	}
	s.stageMu.Lock()
	defer s.stageMu.Unlock()
	byteLimit := s.stageByteLimit
	if byteLimit <= 0 {
		byteLimit = defaultBrokerStageInFlightBytes
	}
	countLimit := s.stageCountLimit
	if countLimit <= 0 {
		countLimit = defaultBrokerStageConcurrent
	}
	if s.stageInFlightCount >= countLimit || s.stageInFlightBytes+size > byteLimit {
		return nil, false
	}
	s.stageInFlightCount++
	s.stageInFlightBytes += size
	released := false
	return func() {
		s.stageMu.Lock()
		defer s.stageMu.Unlock()
		if released {
			return
		}
		released = true
		s.stageInFlightCount--
		s.stageInFlightBytes -= size
	}, true
}

func (s *Server) imageStageDeadline() time.Duration {
	if s.imageStageTimeout > 0 {
		return s.imageStageTimeout
	}
	return ImageStageTimeout
}

func (s *Server) fileStageDeadline() time.Duration {
	if s.imageStageTimeout > 0 {
		return s.imageStageTimeout
	}
	return FileStageTimeout
}

var errUnifiedWriterClosed = fmt.Errorf("unified writer closed: %w", terminal.ErrClosed)

type unifiedAttachmentFrameWriter struct {
	mu               sync.Mutex
	downstream       *attachmentFrameWriter
	provider         *UnifiedDevPaneEffects
	session          string
	epoch            *terminal.Epoch
	prepared         bool
	wirePrepared     bool
	onInitialFailure func(string)
	live             bool
	closing          bool
	terminatedReason proto.SubscriberCloseReason
	source           string
	epochID          uint64
	cut              uint64
	backlog          []unifiedjournal.Event
	admissionTarget  int64
	tail             *unifiedDevSubscriber
	cancel           func()
	// delivered is the last committed event this writer has written, from the
	// snapshot, the live queue or a catch-up read. Set at PREPARE and owned by
	// streamTail afterwards; a catch-up read starts after it.
	delivered unifiedjournal.CommittedCursor
	// end unblocks the attachment loop after a typed subscriber close has
	// been written, so the broker ends the attachment itself rather than
	// waiting for the peer to hang up. Closing the connection is also what
	// aborts a downstream write parked on a peer that stopped reading, which
	// is why the bounded verdict path (watchVerdict) invokes it too. Nil when
	// no loop owns this writer.
	end func()
	// ended is closed exactly once, by finish, when this writer has triggered
	// the attachment's end — in-band through terminate, or by the bounded
	// verdict path. It is created with the tail at PREPARE; watchVerdict
	// waits on it.
	ended   chan struct{}
	endOnce sync.Once
	lease   *recordingReaderLease
	resize  *unifiedGeometryReadiness
	// handleReady is the narrow handler seam for deterministic lifecycle tests.
	// Production uses epoch.HandleFrame.
	handleReady     func(terminal.Frame) error
	geometryWaiting func()
	geometryReady   func()
	// fresh gates Control input on what the page has consumed; see
	// input_freshness.go.
	fresh inputFreshness
	// resume is the page's position from its previous connection, if it
	// offered one; admission honours it when it still names a position in
	// the session's current stream.
	resume *proto.Resume
	// historyLimit is the client's requested scrollback depth (-1 = unbounded),
	// used when synthesizing a compacted checkpoint on cold open.
	historyLimit      int
	historyLimitSet   bool
	checkpointBacklog []byte
	checkpointAt      unifiedjournal.CommittedCursor
}

// A committed journal geometry is not yet proof that this attachment's resize
// cut admits input. Its live tail waits for the exact server-side READY owner;
// the journal and the attachment input reader remain independent.
type unifiedGeometryReadiness struct {
	done    chan struct{}
	settled bool
	err     error
}

func (writer *unifiedAttachmentFrameWriter) beginResize() (*unifiedGeometryReadiness, error) {
	writer.mu.Lock()
	defer writer.mu.Unlock()
	if writer.closing {
		return nil, terminal.ErrClosed
	}
	if writer.resize != nil && !writer.resize.settled {
		return nil, terminal.ErrOutOfState
	}
	fence := &unifiedGeometryReadiness{done: make(chan struct{})}
	writer.resize = fence
	return fence, nil
}

func (writer *unifiedAttachmentFrameWriter) settleResizeLocked(fence *unifiedGeometryReadiness, err error) {
	if fence != nil && !fence.settled {
		fence.err, fence.settled = err, true
		close(fence.done)
	}
}

func (writer *unifiedAttachmentFrameWriter) settleResize(fence *unifiedGeometryReadiness, err error) {
	writer.mu.Lock()
	writer.settleResizeLocked(fence, err)
	writer.mu.Unlock()
}

func (writer *unifiedAttachmentFrameWriter) awaitGeometryReadiness(tail *unifiedDevSubscriber) error {
	for {
		writer.mu.Lock()
		fence, closing, waiting := writer.resize, writer.closing, writer.geometryWaiting
		writer.mu.Unlock()
		if closing {
			return terminal.ErrClosed
		}
		if fence == nil {
			return nil
		}
		if waiting != nil {
			waiting()
		}
		select {
		case <-fence.done:
		case <-tail.done:
			return terminal.ErrClosed
		case <-tail.verdictSignal():
			return terminal.ErrClosed
		}
		writer.mu.Lock()
		err, closing, current := fence.err, writer.closing, writer.resize == fence
		writer.mu.Unlock()
		if closing {
			return terminal.ErrClosed
		}
		if err != nil || current {
			return err
		}
	}
}

func (writer *unifiedAttachmentFrameWriter) writeTailEvent(tail *unifiedDevSubscriber, event unifiedjournal.Event) error {
	for {
		if event.Kind == unifiedjournal.RecordGeometry {
			if err := writer.awaitGeometryReadiness(tail); err != nil {
				return err
			}
			writer.mu.Lock()
			ready := writer.geometryReady
			writer.mu.Unlock()
			if ready != nil {
				ready()
			}
		}
		select {
		case <-tail.verdictSignal():
			return terminal.ErrClosed
		default:
		}
		writer.mu.Lock()
		if writer.closing {
			writer.mu.Unlock()
			return terminal.ErrClosed
		}
		// The input reader may have installed another resize after the wait
		// returned, even when it originally saw no fence. Admission and this
		// publication share the lock; retry without holding it if the new
		// owner is not ready yet.
		if event.Kind == unifiedjournal.RecordGeometry && writer.resize != nil {
			if !writer.resize.settled {
				writer.mu.Unlock()
				continue
			}
			if err := writer.resize.err; err != nil {
				writer.mu.Unlock()
				return err
			}
		}
		err := writer.writeEventLocked(event)
		writer.mu.Unlock()
		return err
	}
}

// writeTailLiveBatch writes two or more already-queued adjacent RecordOutput
// events (total payload <= unifiedLiveFrameBytes) as a single LIVE frame while
// advancing input freshness to the last coalesced sequence.
func (writer *unifiedAttachmentFrameWriter) writeTailLiveBatch(tail *unifiedDevSubscriber, batch []unifiedjournal.Event) error {
	select {
	case <-tail.verdictSignal():
		return terminal.ErrClosed
	default:
	}
	total := 0
	for _, ev := range batch {
		total += len(ev.Payload)
	}
	data := make([]byte, 0, total)
	for _, ev := range batch {
		data = append(data, ev.Payload...)
	}
	last := batch[len(batch)-1]
	at := *positionWithin(last, 0)
	mark := func(frames uint64) { writer.fresh.delivered(frames, last.Sequence) }
	writer.mu.Lock()
	if writer.closing {
		writer.mu.Unlock()
		return terminal.ErrClosed
	}
	err := writer.writeLiveMarkedLocked(data, at, mark)
	writer.mu.Unlock()
	return err
}

// The journal snapshot and tail are this attachment's only output source.
// Epoch retains all input/control and exact marker/geometry authority.
func (*unifiedAttachmentFrameWriter) OwnsTerminalOutput() {}

// unifiedSubscriberCloseGrace bounds how long a typed subscriber close may
// queue behind this attachment's own downstream write. A verdict is delivered
// in-band when it can be: the error control is the only way the front door
// learns the reconnectable reason. On a slow link the verdict usually finds
// the writer parked, because the front door stops reading while its flow
// window is full. It then waits behind the window, the socket buffer and the
// parked frame, a few hundred KiB that a 32 KiB/s link drains in about 10 s;
// the grace covers that with room to spare. A peer that has not drained
// within the grace is not going to be told anything: the connection is closed
// from outside the writer's lock, which aborts the parked write, ends the
// attachment through the same teardown every verdict takes, and reaches the
// front door as a broker close it already classifies as a transient
// reconnect. Without this bound the verdict — and the attachment's end — sat
// behind the wedged write until the peer chose to read again. A peer that
// never drains keeps its attachment for the whole grace; eviction has already
// released the queued tail events, so the wait holds only memory this reader
// was already charged for.
const unifiedSubscriberCloseGrace = 15 * time.Second

// unifiedAdmissionReplayBytes bounds the replay a unified PREPARE carries.
// PREPARE must reach the browser, be written into its terminal and be
// answered with READY inside the epoch's 5 s cut timer and the page's 5 s
// attempt deadline, and on a slow link every replay byte spends that
// deadline: 16 KiB of raw replay takes 0.5 s at 32 KiB/s, which
// leaves the rest for connection setup and the READY round trip. Everything
// past it streams after COMMIT as ordinary backlog, so the cost of admission
// no longer grows with the size of the history.
const unifiedAdmissionReplayBytes = 16 << 10

// unifiedLiveFrameBytes is the most output one LIVE frame carries. The front
// door admits one frame past its flow window, and the next liveness PONG
// waits behind that frame, so frames stay small: 16 KiB of raw output takes
// 0.5 s at 32 KiB/s, plus a small metadata header.
const unifiedLiveFrameBytes = 16 << 10

func (writer *unifiedAttachmentFrameWriter) WriteFrame(ctx context.Context, raw []byte) (resultErr error) {
	frame, err := terminal.DecodeFrame(raw)
	if err != nil {
		return err
	}
	writer.mu.Lock()
	verdictClosed := false
	initialFailCode := ""
	transportBroken := false
	defer func() {
		var cancel func()
		if initialFailCode != "" || transportBroken || (resultErr != nil && writer.tail != nil) {
			if initialFailCode != "" || transportBroken {
				writer.closing = true
				writer.settleResizeLocked(writer.resize, terminal.ErrClosed)
			}
			if writer.tail != nil {
				writer.releaseSnapshotLocked()
				cancel = writer.cancel
				writer.cancel = nil
			}
		}
		writer.mu.Unlock()
		if cancel != nil {
			cancel()
		}
		if verdictClosed {
			writer.finish()
		} else if initialFailCode != "" {
			if writer.onInitialFailure != nil {
				writer.onInitialFailure(initialFailCode)
			}
			if writer.downstream != nil && writer.downstream.wire != nil {
				_ = writer.downstream.wire.control(proto.Control{Type: "error", Code: initialFailCode})
			}
			writer.finish()
		} else if transportBroken {
			writer.finish()
		}
	}()
	checkVerdict := func() bool {
		if writer.tail != nil {
			select {
			case <-writer.tail.verdictSignal():
				writer.terminateLocked(writer.tail.closeReason(), writer.tail.closeLimit())
				verdictClosed = true
				return true
			default:
			}
		}
		return false
	}
	switch frame.Type {
	case terminal.FrameEnd:
		if writer.closing {
			return nil
		}
		writer.settleResizeLocked(writer.resize, terminal.ErrClosed)
		if !writer.wirePrepared {
			return nil
		}
		return writer.downstream.WriteFrame(ctx, raw)
	case terminal.FramePrepare:
		if writer.prepared {
			// The cut lifecycle is completed server-side. A mid-session CutResize
			// PREPARE must not reach the browser from here: the browser learns the
			// new geometry from the committed event on the ordered tail, which is
			// the only place its position relative to output is guaranteed.
			ready := terminal.Frame{Version: terminal.ProtocolVersion, Type: terminal.FrameReady, Source: frame.Source, Epoch: frame.Epoch, Cut: frame.Cut}
			var fence *unifiedGeometryReadiness
			if frame.Kind == terminal.CutResize {
				fence = writer.resize
			}
			handleReady := writer.handleReady
			if handleReady == nil {
				handleReady = writer.epoch.HandleFrame
			}
			go func() {
				err := handleReady(ready)
				writer.settleResize(fence, err)
				if err != nil && fence != nil {
					writer.finish()
				}
			}()
			return nil
		}
		if writer.closing {
			return errUnifiedWriterClosed
		}
		historyLimit := writer.historyLimit
		if !writer.historyLimitSet {
			historyLimit = -1
		}
		opening, err := writer.provider.openStreamWithHistory(writer.session, writer.lease, true, writer.resume, historyLimit)
		if err != nil {
			initialFailCode = "attach_failed"
			return err
		}
		events, tail := opening.events, opening.tail
		writer.delivered = opening.from
		if len(events) != 0 {
			last := events[len(events)-1]
			writer.delivered = unifiedjournal.CommittedCursor{Sequence: last.Sequence, Offset: last.End}
		}
		writer.admissionTarget = opening.admissionTarget
		writer.prepared, writer.tail, writer.cancel = true, tail, opening.cancel
		writer.ended = make(chan struct{})
		writer.source, writer.epochID, writer.cut = frame.Source, frame.Epoch, frame.Cut
		// Registration starts the verdict lifetime, including a blocked PREPARE.
		go writer.watchVerdict(tail, writer.ended)
		// Replay starts at the geometry in force where it starts, never at the
		// current one: the committed events that follow re-derive the current
		// geometry in the same order the live session produced it. A whole
		// stream starts at the generation's birth; a compacted checkpoint starts
		// at its exact journal cursor; a resumed page keeps what it shows and
		// receives only what follows its position.
		frame.Columns, frame.Rows = opening.initial.Columns, opening.initial.Rows
		frame.Stream, frame.Resumed = opening.stream, opening.resumed
		frame.History = []string{}
		frame.Truncated = false
		if len(opening.checkpoint) > 0 {
			frame.Compacted = true
			at := terminal.StreamPosition{Sequence: uint64(opening.checkpointAt.Sequence), Offset: uint64(opening.checkpointAt.Offset)}
			if len(opening.checkpoint) <= unifiedAdmissionReplayBytes && int64(len(opening.checkpoint)) <= opening.checkpointAt.Offset {
				frame.Replay = opening.checkpoint
				frame.Position = &at
				writer.checkpointBacklog = nil
			} else if len(opening.checkpoint) > unifiedAdmissionReplayBytes {
				frame.Replay = opening.checkpoint[:unifiedAdmissionReplayBytes]
				frame.Position = nil
				writer.checkpointBacklog = opening.checkpoint[unifiedAdmissionReplayBytes:]
				writer.checkpointAt = opening.checkpointAt
			} else {
				// Compacted history-trimmed checkpoint is slightly larger than
				// the raw byte offset (tiny session); anchor on the final LIVE
				// frame so the browser's resume-point verification stays strict.
				frame.Replay = nil
				frame.Position = nil
				writer.checkpointBacklog = opening.checkpoint
				writer.checkpointAt = opening.checkpointAt
			}
			writer.backlog = events
		} else {
			replay := make([]byte, 0, unifiedAdmissionReplayBytes)
			at := terminal.StreamPosition{Sequence: uint64(opening.from.Sequence), Offset: uint64(opening.from.Offset)}
			rest := events
			for index, event := range events {
				if event.Kind != unifiedjournal.RecordOutput {
					rest = events[index:]
					break
				}
				if len(replay)+len(event.Payload) > unifiedAdmissionReplayBytes {
					rest = events[index:]
					break
				}
				replay = append(replay, event.Payload...)
				at = *positionWithin(event, 0)
				rest = events[index+1:]
			}
			// The snapshot already owns its event index. Keeping its suffix avoids
			// another index allocation while preserving the copied payload lifetime.
			writer.backlog = rest
			frame.Replay = replay
			frame.Position = &at
		}
		encoded, err := attachmentwire.Encode(frame, attachmentwire.ServerToBrowser)
		if err != nil {
			if !checkVerdict() && !writer.closing {
				initialFailCode = "attach_failed"
			}
			return err
		}
		if err := writer.downstream.wire.frame(proto.FrameAttachment, encoded); err != nil {
			transportBroken = true
			return err
		}
		writer.wirePrepared = true
		return nil
	case terminal.FrameLive:
		return nil
	case terminal.FrameCommit:
		if writer.live {
			return nil
		}
		if checkVerdict() {
			return errUnifiedWriterClosed
		}
		encoded, err := attachmentwire.Encode(frame, attachmentwire.ServerToBrowser)
		if err != nil {
			return err
		}
		if err := writer.downstream.wire.frame(proto.FrameAttachment, encoded); err != nil {
			return err
		}
		writer.live = true
		writer.cut = frame.Cut
		if err := writer.writeCheckpointBacklogLocked(checkVerdict); err != nil {
			return err
		}
		if err := writer.writeBacklogLocked(checkVerdict); err != nil {
			return err
		}
		if writer.admissionTarget > 0 && writer.delivered.Sequence < writer.admissionTarget {
			writer.releaseSnapshotPayloadLocked()
			for writer.delivered.Sequence < writer.admissionTarget {
				if checkVerdict() {
					return errUnifiedWriterClosed
				}
				events, charge, rejoined, err := writer.provider.readCatchUpBounded(writer.tail, writer.delivered, recordingAdmissionReadBytes)
				if err != nil {
					checkVerdict()
					return err
				}
				if rejoined {
					break
				}
				writeErr := writer.writeBacklogEventsLocked(events, checkVerdict)
				if writeErr == nil && len(events) != 0 {
					last := events[len(events)-1]
					writer.delivered = unifiedjournal.CommittedCursor{Sequence: last.Sequence, Offset: last.End}
				}
				events = nil
				writer.tail.lease.releaseCatchUp(charge)
				if writeErr != nil {
					checkVerdict()
					return writeErr
				}
			}
		}
		writer.admissionTarget = 0
		writer.recordDelivered(writer.delivered.Sequence)
		writer.fresh.start(writer.tail.key)
		writer.releaseSnapshotLocked()
		go writer.streamTail()
		return nil
	default:
		if writer.closing || checkVerdict() {
			return errUnifiedWriterClosed
		}
		return writer.downstream.WriteFrame(ctx, raw)
	}
}

func (writer *unifiedAttachmentFrameWriter) streamTail() {
	defer writer.stopOutput()
	tail := writer.tail
	for {
		// A typed verdict outranks every event still buffered behind it. The
		// journal has moved on without this attachment; whatever the tail
		// still holds is replayed from the snapshot by the re-attach, and
		// writing it first would only queue the verdict behind bytes a peer
		// that has stopped reading will never drain. Checked before every
		// receive so the verdict is seen as soon as the in-flight write
		// returns, however many events the provider buffered before evicting.
		select {
		case <-tail.verdictSignal():
			writer.terminate(tail.closeReason(), tail.closeLimit())
			return
		default:
		}
		batch, state := tail.data.nextBatch(unifiedLiveFrameBytes)
		var err error
		switch state {
		case recordingTailClosed:
		case recordingTailCatchUp:
			err = writer.catchUp(tail)
		case recordingTailEvent:
			if len(batch) == 1 {
				err = writer.writeTailEvent(tail, batch[0])
			} else {
				err = writer.writeTailLiveBatch(tail, batch)
			}
			if err == nil {
				last := batch[len(batch)-1]
				writer.delivered = unifiedjournal.CommittedCursor{Sequence: last.Sequence, Offset: last.End}
				writer.recordDelivered(last.Sequence)
			}
			// Receiving transfers ownership to this writer. Cancellation and
			// eviction cannot refund an event while the actual write is parked;
			// drop every event and the batch slice reference before refunding
			// each event's lease charge so memory is unreachable first.
			var charges [maxCoalescedTailEvents]int64
			n := len(batch)
			for i, ev := range batch {
				charges[i] = recordingEventBytes(ev)
				batch[i] = unifiedjournal.Event{}
			}
			batch = nil
			for i := 0; i < n; i++ {
				tail.lease.releaseEvent(charges[i])
			}
		}
		if state == recordingTailClosed {
			break
		}
		if err != nil {
			select {
			case <-tail.verdictSignal():
				writer.terminate(tail.closeReason(), tail.closeLimit())
			default:
			}
			return
		}
	}
	// The tail is closed. Either this attachment cancelled it (Close or
	// stopOutput: nothing to say, the attachment is already ending) or the
	// provider removed the subscriber with a typed reason. A typed removal
	// is a verdict on THIS attachment: the journal has moved on without it,
	// so it must end now with that reason rather than stay open on a healthy
	// socket that will never carry another byte.
	if reason := tail.closeReason(); reason != "" {
		writer.terminate(reason, tail.closeLimit())
	}
}

// catchUp brings a subscriber that publication stopped copying to — behind
// since PREPARE, or since its queue reached its bound — up to the committed
// frontier by reading the journal in bounded rounds, and returns once it has
// rejoined the live queue there. A slow reader is therefore never cut off for
// being slow: it costs one bounded read at a time instead of a copy of every
// event it has not yet written, and the page keeps its terminal instead of
// reloading the whole history. How far behind it can fall is bounded by the
// generation: a rotation closes it with the typed handoff, as it does every
// reader of the predecessor.
func (writer *unifiedAttachmentFrameWriter) catchUp(tail *unifiedDevSubscriber) error {
	for {
		events, charge, rejoined, err := writer.provider.readCatchUp(tail, writer.delivered)
		if err != nil || rejoined {
			return err
		}
		err = writer.writeCatchUp(tail, events)
		if err == nil {
			last := events[len(events)-1]
			writer.delivered = unifiedjournal.CommittedCursor{Sequence: last.Sequence, Offset: last.End}
			writer.recordDelivered(last.Sequence)
		}
		events = nil
		tail.lease.releaseCatchUp(charge)
		if err != nil {
			return err
		}
	}
}

// writeCatchUp writes one catch-up read in journal order. Like the backlog,
// consecutive output shares LIVE frames up to unifiedLiveFrameBytes; a
// geometry record ends the run before it and is written through the same
// readiness fence as a live one. The lock is taken per frame, so MODE and
// other attachment frames interleave between frames exactly as with the live
// queue, and a typed verdict is checked before every frame.
func (writer *unifiedAttachmentFrameWriter) writeCatchUp(tail *unifiedDevSubscriber, events []unifiedjournal.Event) error {
	var run liveRun
	flush := func() error {
		if len(run.data) == 0 {
			return nil
		}
		select {
		case <-tail.verdictSignal():
			return terminal.ErrClosed
		default:
		}
		writer.mu.Lock()
		err := terminal.ErrClosed
		if !writer.closing {
			err = writer.writeLiveLocked(run.data, run.at)
		}
		writer.mu.Unlock()
		run.data = run.data[:0]
		return err
	}
	for _, event := range events {
		if event.Kind != unifiedjournal.RecordOutput {
			if err := flush(); err != nil {
				return err
			}
			if err := writer.writeTailEvent(tail, event); err != nil {
				return err
			}
			continue
		}
		if err := run.add(event, flush); err != nil {
			return err
		}
	}
	return flush()
}

// liveRun packs consecutive output events into LIVE frames of at most
// unifiedLiveFrameBytes, and knows the stream position after its last byte,
// which every frame carries so the page can resume from where it ended.
type liveRun struct {
	data []byte
	at   terminal.StreamPosition
}

// add appends event's output to the run, calling flush whenever it is full.
func (run *liveRun) add(event unifiedjournal.Event, flush func() error) error {
	for payload := event.Payload; len(payload) != 0; {
		if run.data == nil {
			run.data = make([]byte, 0, unifiedLiveFrameBytes)
		}
		take := min(unifiedLiveFrameBytes-len(run.data), len(payload))
		run.data = append(run.data, payload[:take]...)
		payload = payload[take:]
		run.at = *positionWithin(event, len(payload))
		if len(run.data) == unifiedLiveFrameBytes {
			if err := flush(); err != nil {
				return err
			}
		}
	}
	return nil
}

// positionWithin is the stream position after event's bytes except its last
// remaining ones. A frame that ends inside a record leaves the page at the
// end of the record before it, plus the bytes it has of this one.
func positionWithin(event unifiedjournal.Event, remaining int) *terminal.StreamPosition {
	sequence := event.Sequence
	if remaining > 0 {
		sequence--
	}
	return &terminal.StreamPosition{Sequence: uint64(sequence), Offset: uint64(event.End - int64(remaining))}
}

// watchVerdict is the bounded close path a typed subscriber verdict takes
// when the in-band one cannot run: it never takes writer.mu and never waits
// on the peer beyond unifiedSubscriberCloseGrace. streamTail is the only
// consumer of the tail and may be parked inside writeEventLocked, holding
// writer.mu, on a downstream write to a peer that has stopped reading; the
// provider's eviction closes the tail but cannot interrupt that write, so
// terminate — the typed control, then end — would wait for the peer. This
// goroutine observes the verdict through the subscriber's separate signal,
// gives the in-band path the grace to finish on a peer that is merely slow,
// and otherwise ends the attachment from outside the lock: end closes the
// connection, which aborts the parked write and returns the attachment loop
// into its ordinary teardown. It stands down when the attachment ends on its
// own terms (the tail's done, closed by Close/stopOutput) or when terminate
// has already ended it (ended).
func (writer *unifiedAttachmentFrameWriter) watchVerdict(tail *unifiedDevSubscriber, ended <-chan struct{}) {
	select {
	case <-tail.verdictSignal():
	case <-tail.done:
		return
	case <-ended:
		return
	}
	grace := time.NewTimer(unifiedSubscriberCloseGrace)
	defer grace.Stop()
	select {
	case <-ended:
		return
	case <-tail.done:
		return
	case <-grace.C:
	}
	brokerLogf("component=broker event=subscriber_close_cut reason=%q limit=%q session=%q epoch=%d grace=%s", string(tail.closeReason()), string(tail.closeLimit()), writer.session, writer.epochID, unifiedSubscriberCloseGrace)
	writer.finish()
}

// failBeforePrepare ends a unified attachment that failed before its initial
// PREPARE frame was written downstream, sending at most one fatal control error
// and unblocking the attachment loop instead of letting an early END violate
// the front door's PREPARE-first protocol.
func (writer *unifiedAttachmentFrameWriter) failBeforePrepare(code string) {
	writer.mu.Lock()
	if writer.closing || writer.wirePrepared {
		writer.mu.Unlock()
		return
	}
	writer.closing = true
	writer.settleResizeLocked(writer.resize, terminal.ErrClosed)
	writer.releaseSnapshotLocked()
	cancel := writer.cancel
	writer.cancel = nil
	writer.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	if writer.onInitialFailure != nil {
		writer.onInitialFailure(code)
	}
	if writer.downstream != nil && writer.downstream.wire != nil {
		_ = writer.downstream.wire.control(proto.Control{Type: "error", Code: code})
	}
	writer.finish()
}

// finish triggers the attachment's end exactly once, whichever path gets
// there first, and tells the other path so through ended.
func (writer *unifiedAttachmentFrameWriter) finish() {
	writer.endOnce.Do(func() {
		if writer.end != nil {
			writer.end()
		}
		if writer.ended != nil {
			close(writer.ended)
		}
	})
}

// terminate ends the attachment with a typed subscriber close reason: the
// reason is written as the FATAL error control the front door turns into the
// WebSocket close reason, then the attachment loop is unblocked so the
// broker's own teardown runs. The browser classifies every subscriber close
// reason reconnectable and re-attaches on the same session identity, which
// rebuilds it from snapshot+tail. Nothing is written on a writer that is
// already closing: its attachment ended first and owns its own reason. The
// control write here is itself bounded by watchVerdict: a peer that does not
// drain it within the grace is cut from outside this lock.
func (writer *unifiedAttachmentFrameWriter) terminate(reason proto.SubscriberCloseReason, limit recordingTailLimit) {
	writer.mu.Lock()
	writer.terminateLocked(reason, limit)
	writer.mu.Unlock()
	writer.finish()
}

func (writer *unifiedAttachmentFrameWriter) terminateLocked(reason proto.SubscriberCloseReason, limit recordingTailLimit) {
	if writer.closing {
		return
	}
	writer.closing = true
	writer.terminatedReason = reason
	detail := ""
	if limit != "" {
		detail = fmt.Sprintf(" limit=%q", string(limit))
	}
	brokerLogf("component=broker event=subscriber_closed reason=%q%s session=%q epoch=%d", string(reason), detail, writer.session, writer.epochID)
	_ = writer.downstream.wire.control(proto.Control{Type: "error", Code: string(reason), Msg: "unified subscriber closed"})
}

func (writer *unifiedAttachmentFrameWriter) terminatedReasonValue() proto.SubscriberCloseReason {
	if writer == nil {
		return ""
	}
	writer.mu.Lock()
	reason := writer.terminatedReason
	writer.mu.Unlock()
	return reason
}

// writeEventLocked projects one committed journal event onto the browser wire.
// Output becomes LIVE frames; a committed geometry becomes a typed CutResize
// PREPARE carrying only the new dimensions. Both travel the one stream, so the
// browser sees geometry exactly where the journal committed it: after every
// earlier byte and before every later one.
func (writer *unifiedAttachmentFrameWriter) writeEventLocked(event unifiedjournal.Event) error {
	mark := func(frames uint64) { writer.fresh.delivered(frames, event.Sequence) }
	if event.Kind == unifiedjournal.RecordGeometry {
		frame := terminal.Frame{
			Version: terminal.ProtocolVersion, Type: terminal.FramePrepare, Source: writer.source,
			Epoch: writer.epochID, Cut: writer.cut, Kind: terminal.CutResize,
			Columns: event.Geometry.Columns, Rows: event.Geometry.Rows, History: []string{},
			Position: positionWithin(event, 0),
		}
		encoded, err := attachmentwire.Encode(frame, attachmentwire.ServerToBrowser)
		if err != nil {
			return err
		}
		return writer.downstream.wire.frameMarked(proto.FrameAttachment, encoded, mark)
	}
	for payload := event.Payload; len(payload) != 0; {
		chunkBytes := min(len(payload), unifiedLiveFrameBytes)
		chunk := payload[:chunkBytes]
		payload = payload[chunkBytes:]
		var onCounted func(uint64)
		if len(payload) == 0 {
			onCounted = mark
		}
		if err := writer.writeLiveMarkedLocked(chunk, *positionWithin(event, len(payload)), onCounted); err != nil {
			return err
		}
	}
	return nil
}

func (writer *unifiedAttachmentFrameWriter) writeLiveLocked(data []byte, at terminal.StreamPosition) error {
	return writer.writeLiveMarkedLocked(data, at, nil)
}

func (writer *unifiedAttachmentFrameWriter) writeLiveMarkedLocked(data []byte, at terminal.StreamPosition, onCounted func(uint64)) error {
	return writer.writeLiveOptionalPositionLocked(data, &at, onCounted)
}

func (writer *unifiedAttachmentFrameWriter) writeLiveOptionalPositionLocked(data []byte, at *terminal.StreamPosition, onCounted func(uint64)) error {
	frame := terminal.Frame{Version: terminal.ProtocolVersion, Type: terminal.FrameLive, Source: writer.source, Epoch: writer.epochID, Cut: writer.cut, Data: data, Position: at}
	encoded, err := attachmentwire.Encode(frame, attachmentwire.ServerToBrowser)
	if err != nil {
		return err
	}
	return writer.downstream.wire.frameMarked(proto.FrameAttachment, encoded, onCounted)
}

// writeCheckpointBacklogLocked streams the suffix of a multi-chunk compacted
// checkpoint in unifiedLiveFrameBytes pieces. Intermediate chunks omit
// Position; the final chunk carries checkpointAt so the browser anchors its
// resume cursor at the exact journal boundary once the full checkpoint is
// parsed.
func (writer *unifiedAttachmentFrameWriter) writeCheckpointBacklogLocked(stopped func() bool) error {
	remaining := writer.checkpointBacklog
	writer.checkpointBacklog = nil
	if len(remaining) == 0 {
		return nil
	}
	at := terminal.StreamPosition{Sequence: uint64(writer.checkpointAt.Sequence), Offset: uint64(writer.checkpointAt.Offset)}
	for len(remaining) > 0 {
		if stopped() {
			return errUnifiedWriterClosed
		}
		take := min(len(remaining), unifiedLiveFrameBytes)
		chunk := remaining[:take]
		remaining = remaining[take:]
		var pos *terminal.StreamPosition
		if len(remaining) == 0 {
			pos = &at
		}
		if err := writer.writeLiveOptionalPositionLocked(chunk, pos, nil); err != nil {
			return err
		}
	}
	return nil
}

// writeBacklogLocked writes the part of the snapshot that PREPARE did not
// carry. It is history rather than live output, so consecutive output events
// share LIVE frames up to unifiedLiveFrameBytes: written one frame per event,
// a history of many small events would cost a frame envelope per event on
// the wire and a terminal write per event in the page, which on a slow link
// multiplies the time to catch up. A geometry event ends the run before it,
// so it keeps its exact position between output bytes. stopped reports a
// typed verdict and is checked before every frame, as before every event.
func (writer *unifiedAttachmentFrameWriter) writeBacklogLocked(stopped func() bool) error {
	return writer.writeBacklogEventsLocked(writer.backlog, stopped)
}

func (writer *unifiedAttachmentFrameWriter) writeBacklogEventsLocked(events []unifiedjournal.Event, stopped func() bool) error {
	var run liveRun
	flush := func() error {
		if len(run.data) == 0 {
			return nil
		}
		if stopped() {
			return errUnifiedWriterClosed
		}
		err := writer.writeLiveLocked(run.data, run.at)
		run.data = run.data[:0]
		return err
	}
	for _, event := range events {
		if event.Kind != unifiedjournal.RecordOutput {
			if err := flush(); err != nil {
				return err
			}
			if stopped() {
				return terminal.ErrClosed
			}
			if err := writer.writeEventLocked(event); err != nil {
				return err
			}
			continue
		}
		if err := run.add(event, flush); err != nil {
			return err
		}
	}
	return flush()
}

func (writer *unifiedAttachmentFrameWriter) Close(context.Context) error {
	writer.mu.Lock()
	writer.closing = true
	writer.settleResizeLocked(writer.resize, terminal.ErrClosed)
	writer.releaseSnapshotLocked()
	cancel := writer.cancel
	writer.cancel = nil
	writer.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	if writer.lease != nil {
		writer.lease.releaseSnapshot()
		writer.lease.detach()
	}
	return nil
}

func (writer *unifiedAttachmentFrameWriter) stopOutput() {
	writer.mu.Lock()
	writer.closing = true
	writer.settleResizeLocked(writer.resize, terminal.ErrClosed)
	writer.releaseSnapshotLocked()
	cancel := writer.cancel
	writer.cancel = nil
	writer.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func (writer *unifiedAttachmentFrameWriter) releaseSnapshotLocked() {
	writer.checkpointBacklog = nil
	writer.backlog = nil
	if writer.tail != nil {
		writer.tail.releaseSnapshot()
	}
}

func (writer *unifiedAttachmentFrameWriter) releaseSnapshotPayloadLocked() {
	writer.checkpointBacklog = nil
	writer.backlog = nil
	if writer.tail != nil {
		writer.tail.lease.releaseSnapshotPayload()
	}
}

// PaneObservationEffects accepts observer facts without returning routing or
// lifecycle truth.
type PaneObservationEffects interface {
	AdmitPane(controlmode.PaneWitness) error
	ObservePane(controlmode.Observation) error
}

// SessionBirthEffects surrounds the existing real session factory.
type SessionBirthEffects interface {
	CommitSessionBirth(string) error
	AbortSessionBirth(error) error
}

// PaneEffects supplies the explicit production observer, journal, and birth
// operations used by the broker-private pane coordinators.
type PaneEffects interface {
	RunObserver(context.Context, PaneObservationEffects) error
	WritePane(unifiedjournal.PaneKey, []byte) error
	BeginSessionBirth(string, string) (SessionBirthEffects, error)
}

type sessionBirthEffect interface {
	beginSessionBirth(string, string) (SessionBirthEffects, error)
}

type paneJournalEffect interface {
	WritePane(unifiedjournal.PaneKey, []byte) error
}

type paneCoordinateKey struct {
	server      string
	session     string
	window      string
	pane        string
	incarnation string
}

type paneRouteCoordinateKey struct {
	server            string
	session           string
	controlGeneration uint64
	window            string
	pane              string
}

type sessionCoordinateKey struct {
	server  string
	session string
}

type paneCoordinator struct {
	failure     error
	mu          sync.Mutex
	journal     paneJournalEffect
	attachments map[*terminal.Epoch]struct{}
}

type sessionCoordinator struct {
	witness controlmode.SessionWitness
	router  *controlmode.SessionRouter
}

type paneAdmissionState struct {
	witness           controlmode.PaneWitness
	failedIncarnation string
}

type paneRegistry struct {
	mu                  sync.Mutex
	effects             PaneEffects
	retention           *retentionTrialRuntime
	sessions            map[sessionCoordinateKey]*sessionCoordinator
	panes               map[paneCoordinateKey]*paneCoordinator
	admitted            map[paneRouteCoordinateKey]paneAdmissionState
	rotations           map[paneRouteCoordinateKey]*paneRotationTxn
	rotationGenerations map[unifiedjournal.PaneKey]*paneRotationTxn
	failed              int
	broken              bool
	closing             bool
	closed              bool
	closeDone           chan struct{}
	closeErr            error
}

type paneAttachmentEffects struct {
	registry *paneRegistry
	key      paneCoordinateKey
}

func newPaneRegistry(effects PaneEffects) *paneRegistry {
	registry := &paneRegistry{
		effects: effects, sessions: make(map[sessionCoordinateKey]*sessionCoordinator),
		panes: make(map[paneCoordinateKey]*paneCoordinator), closeDone: make(chan struct{}),
		rotations:           make(map[paneRouteCoordinateKey]*paneRotationTxn),
		rotationGenerations: make(map[unifiedjournal.PaneKey]*paneRotationTxn),
	}
	registry.retention = newRetentionTrialRuntime(effects)
	if registry.retention != nil {
		registry.admitted = make(map[paneRouteCoordinateKey]paneAdmissionState)
		registry.retention.commitFault = registry.commitRetentionFault
	}
	return registry
}

func routeCoordinateJournalKey(key unifiedjournal.PaneKey) paneRouteCoordinateKey {
	return paneRouteCoordinateKey{
		server: key.Server, session: key.Session, controlGeneration: key.ControlGeneration,
		window: key.Window, pane: key.Pane,
	}
}

// markFailed synchronously transfers sticky incarnation ineligibility from
// runtime fault authority into the existing coordinate record. It is called
// only after runtime authority releases runtime.mu and before any result or
// cleanup effect becomes visible.
// commitRetentionFault is the single authoritative fault linearization point.
// The registry lock precedes the runtime lock, matching retained admission and
// observation. Runtime failure and exact-marker/breaker publication therefore
// become visible together, before any result callback or cleanup can run.
func (registry *paneRegistry) commitRetentionFault(key unifiedjournal.PaneKey, origin string, cause error) (bool, *retentionCommand) {
	registry.mu.Lock()
	registry.retention.mu.Lock()
	winner, cleanup := registry.commitRetentionFaultLocked(key, origin, cause)
	registry.retention.mu.Unlock()
	registry.mu.Unlock()
	return winner, cleanup
}

// Both state locks are held in registry-before-runtime order. Supervision
// shares this exact authority after checking its sampled generation identity.
func (registry *paneRegistry) commitRetentionFaultLocked(key unifiedjournal.PaneKey, origin string, cause error) (bool, *retentionCommand) {
	winner, cleanup := registry.retention.commitFaultLocked(key, origin, cause)
	if winner {
		registry.publishRetentionFailureLocked(key)
	}
	return winner, cleanup
}

func (registry *paneRegistry) publishRetentionFailureLocked(key unifiedjournal.PaneKey) {
	if registry.broken {
		return
	}
	// A pre-commit rotation successor has no admitted coordinate by design.
	// Its owning transaction observes the failed runtime generation at Validate
	// and rolls it back; treating that expected provisional absence as a realm
	// authority gap would destroy the healthy predecessor admission.
	if txn := registry.rotationGenerations[key]; txn != nil && !txn.settled {
		return
	}
	// Abort may outlive an in-flight successor write. Its unadmitted generation
	// remains a bounded, successor-local fault authority until the last runtime
	// reference settles; it must never be mistaken for a missing realm route.
	if generation := registry.retention.generations[key]; generation != nil &&
		generation.abandoned && !generation.admitted {
		return
	}
	coordinate := routeCoordinateJournalKey(key)
	state, ok := registry.admitted[coordinate]
	if ok && state.witness.Incarnation == key.Incarnation && state.failedIncarnation == key.Incarnation {
		return
	}
	if ok && state.witness.Incarnation == key.Incarnation && registry.failed < registry.retention.options.maxPanes {
		state.failedIncarnation = key.Incarnation
		registry.admitted[coordinate] = state
		registry.failed++
		return
	}

	// F=P is exhausted, or exact admitted authority is already unavailable.
	// A single bounded breaker replaces all marker authority. Existing runtime
	// generations still drain and retire, but no retained path can reopen.
	registry.broken = true
	registry.failed = 0
	clear(registry.admitted)
	clear(registry.rotations)
	clear(registry.rotationGenerations)
}

func (registry *paneRegistry) failedIncarnationLocked(witness controlmode.PaneWitness) bool {
	state, ok := registry.admitted[routeCoordinateKey(witness)]
	return ok && state.failedIncarnation == witness.Incarnation
}

func (registry *paneRegistry) pendingRetentionFaultLocked(witness controlmode.PaneWitness) <-chan struct{} {
	state, ok := registry.admitted[routeCoordinateKey(witness)]
	if !ok {
		return nil
	}
	return registry.retention.pendingFault(journalKey(state.witness))
}

// admitReplacementLocked atomically rebuilds the session router without the
// failed coordinate, admits a different incarnation, and only then replaces
// the sticky marker. Other admitted coordinates are replayed unchanged.
func (registry *paneRegistry) admitReplacementLocked(session *sessionCoordinator, witness controlmode.PaneWitness) bool {
	coordinate := routeCoordinateKey(witness)
	state, ok := registry.admitted[coordinate]
	if !ok || state.failedIncarnation == "" || state.failedIncarnation == witness.Incarnation {
		return false
	}
	if !session.router.UnifiedEligible(state.witness) {
		return false
	}
	candidate := controlmode.NewSessionRouter(witness.Session)
	for candidateCoordinate, candidateState := range registry.admitted {
		if candidateCoordinate == coordinate || candidateState.witness.Session != witness.Session ||
			!session.router.UnifiedEligible(candidateState.witness) {
			continue
		}
		if err := candidate.Admit(candidateState.witness); err != nil {
			return false
		}
	}
	if err := candidate.Admit(witness); err != nil {
		return false
	}
	session.router = candidate
	registry.admitted[coordinate] = paneAdmissionState{witness: witness}
	registry.failed--
	return true
}

func sessionKey(witness controlmode.SessionWitness) sessionCoordinateKey {
	return sessionCoordinateKey{server: witness.Server, session: witness.Session}
}

func coordinateKey(witness controlmode.PaneWitness) paneCoordinateKey {
	return paneCoordinateKey{
		server: witness.Session.Server, session: witness.Session.Session,
		window: witness.Window, pane: witness.Pane, incarnation: witness.Incarnation,
	}
}

func routeCoordinateKey(witness controlmode.PaneWitness) paneRouteCoordinateKey {
	return paneRouteCoordinateKey{
		server: witness.Session.Server, session: witness.Session.Session,
		controlGeneration: witness.Session.ControlGeneration,
		window:            witness.Window, pane: witness.Pane,
	}
}

func attachmentCoordinateKey(server string, witness terminal.SourceWitness) paneCoordinateKey {
	return paneCoordinateKey{
		server: server, session: witness.SessionID, window: witness.WindowID,
		pane: witness.PaneID, incarnation: witness.Incarnation,
	}
}

func journalKey(witness controlmode.PaneWitness) unifiedjournal.PaneKey {
	return unifiedjournal.PaneKey{
		Server: witness.Session.Server, Session: witness.Session.Session,
		ControlGeneration: witness.Session.ControlGeneration, Window: witness.Window,
		Pane: witness.Pane, Incarnation: witness.Incarnation,
	}
}

func (registry *paneRegistry) coordinatorLocked(key paneCoordinateKey) *paneCoordinator {
	coordinator := registry.panes[key]
	if coordinator == nil {
		journal := paneJournalEffect(registry.effects)
		if registry.retention != nil {
			journal = registry.retention
		}
		coordinator = &paneCoordinator{journal: journal, attachments: make(map[*terminal.Epoch]struct{})}
		registry.panes[key] = coordinator
	}
	return coordinator
}

func (registry *paneRegistry) AdmitPane(witness controlmode.PaneWitness) error {
	if registry.retention == nil {
		registry.mu.Lock()
		defer registry.mu.Unlock()
		key := sessionKey(witness.Session)
		session := registry.sessions[key]
		if session == nil || session.witness != witness.Session {
			session = &sessionCoordinator{witness: witness.Session, router: controlmode.NewSessionRouter(witness.Session)}
			registry.sessions[key] = session
		}
		if err := session.router.Admit(witness); err != nil {
			return err
		}
		registry.coordinatorLocked(coordinateKey(witness))
		return nil
	}

	journal := journalKey(witness)
	for {
		_, created, err := registry.retention.ensureGeneration(journal, false)
		if err != nil {
			return err
		}
		registry.mu.Lock()
		if registry.closing || registry.closed || registry.broken {
			registry.mu.Unlock()
			registry.retention.releaseUnadmitted(journal, created)
			return unifiedjournal.ErrInvalidated
		}
		if pending := registry.pendingRetentionFaultLocked(witness); pending != nil {
			registry.mu.Unlock()
			registry.retention.releaseUnadmitted(journal, created)
			<-pending
			continue
		}
		if registry.failedIncarnationLocked(witness) || registry.retention.generationFailed(journal) {
			registry.mu.Unlock()
			registry.retention.releaseUnadmitted(journal, created)
			return unifiedjournal.ErrInvalidated
		}
		admissionChanged, admitErr := registry.retention.markAdmitted(journal)
		if admitErr != nil {
			registry.mu.Unlock()
			registry.retention.releaseUnadmitted(journal, created)
			return admitErr
		}
		key := sessionKey(witness.Session)
		session := registry.sessions[key]
		if session == nil || session.witness != witness.Session {
			session = &sessionCoordinator{witness: witness.Session, router: controlmode.NewSessionRouter(witness.Session)}
			registry.sessions[key] = session
		}
		if registry.admitReplacementLocked(session, witness) {
			registry.coordinatorLocked(coordinateKey(witness))
			registry.mu.Unlock()
			return nil
		}
		if err := session.router.Admit(witness); err != nil {
			var boundary <-chan error
			var boundaryStartErr error
			if errors.Is(err, controlmode.ErrMissedFirstByte) {
				coordinate := routeCoordinateKey(witness)
				previous, admitted := registry.admitted[coordinate]
				if admitted && previous.failedIncarnation == "" && previous.witness.Incarnation != witness.Incarnation {
					boundary, boundaryStartErr = registry.retention.startBoundary(journalKey(previous.witness), "incarnation_change", true)
					delete(registry.admitted, coordinate)
				}
			}
			registry.retention.restoreUnadmitted(journal, admissionChanged)
			registry.mu.Unlock()
			registry.retention.releaseUnadmitted(journal, created)
			if boundary != nil {
				return errors.Join(err, boundaryStartErr, <-boundary)
			}
			return errors.Join(err, boundaryStartErr)
		}
		registry.admitted[routeCoordinateKey(witness)] = paneAdmissionState{witness: witness}
		registry.coordinatorLocked(coordinateKey(witness))
		registry.mu.Unlock()
		return nil
	}
}

// disconnectAuthorityLocked reports whether witness is both the exact retained
// admission and current router authority. Dead-generation admission history is
// diagnostic only and must never reserve or submit another reconnect boundary.
// Caller holds registry.mu.
func (registry *paneRegistry) disconnectAuthorityLocked(witness controlmode.PaneWitness) bool {
	admission, admitted := registry.admitted[routeCoordinateKey(witness)]
	if !admitted || admission.witness != witness {
		return false
	}
	session := registry.sessions[sessionKey(witness.Session)]
	return session != nil && session.router.UnifiedEligible(witness)
}

// beginOwnerGone reserves the ordered terminal boundary and removes the exact
// registry/router authority. Its caller keeps provider authority frozen until
// this returns, then settles subscribers before finishOwnerGone publishes the
// retiring boundary.
func (registry *paneRegistry) beginOwnerGone(witness controlmode.PaneWitness) (*retentionReservation, error) {
	key := journalKey(witness)
	registry.mu.Lock()
	var cancelled *retentionReservation
	defer func() {
		registry.mu.Unlock()
		// A final reference can synchronously retire a file. Registry authority
		// must never be held across that storage operation.
		registry.retention.cancelReservation(cancelled)
	}()
	if registry.closing || registry.closed || registry.broken {
		return nil, unifiedjournal.ErrInvalidated
	}
	if !registry.disconnectAuthorityLocked(witness) {
		return nil, nil
	}
	reservation, err := registry.retention.reserveAdmitted(key, 0)
	if err != nil {
		return nil, err
	}
	if !registry.disconnectAuthorityLocked(witness) {
		cancelled = reservation
		return nil, nil
	}
	session := registry.sessions[sessionKey(witness.Session)]
	if session == nil {
		cancelled = reservation
		return nil, nil
	}
	session.router.Observe(controlmode.Observation{Kind: controlmode.ObservationOwnerGone, Witness: witness})
	delete(registry.admitted, routeCoordinateKey(witness))
	return reservation, nil
}

func (registry *paneRegistry) finishOwnerGone(witness controlmode.PaneWitness, reservation *retentionReservation) error {
	if reservation == nil {
		return nil
	}
	done, err := registry.retention.submitBoundary(reservation, journalKey(witness), "terminal_gone", true)
	if err != nil {
		return err
	}
	return <-done
}

func (registry *paneRegistry) ObservePane(observation controlmode.Observation) error {
	if registry.retention == nil {
		registry.mu.Lock()
		key := sessionKey(observation.Witness.Session)
		session := registry.sessions[key]
		if session == nil {
			session = &sessionCoordinator{
				witness: observation.Witness.Session,
				router:  controlmode.NewSessionRouter(observation.Witness.Session),
			}
			registry.sessions[key] = session
		}
		result := session.router.Observe(observation)
		if result.Delivery == nil {
			registry.mu.Unlock()
			return nil
		}
		delivery := *result.Delivery
		coordinator := registry.coordinatorLocked(coordinateKey(delivery.Witness))
		registry.mu.Unlock()

		coordinator.mu.Lock()
		defer coordinator.mu.Unlock()
		return coordinator.journal.WritePane(journalKey(delivery.Witness), delivery.Data)
	}

	key := journalKey(observation.Witness)
	bytes := 0
	if observation.Kind == controlmode.ObservationOutput {
		bytes = len(observation.Data)
	}
	ownerBoundary := observation.Kind == controlmode.ObservationDisconnect || observation.Kind == controlmode.ObservationOwnerGone
	if ownerBoundary {
		// This hook is deliberately before the authority transaction. Tests use
		// it to prove that a rotation completed before the transaction is a
		// stale no-op, rather than recreating the predecessor generation.
		registry.retention.callHook("before_disconnect_reserve", key)
	}

	var reservation *retentionReservation
	var err error
	registry.mu.Lock()
	if registry.closing || registry.closed || registry.broken {
		registry.mu.Unlock()
		return unifiedjournal.ErrInvalidated
	}
	if ownerBoundary {
		// Unit reap may retain immutable witness history across rotations. Only
		// the exact currently admitted route owns a Disconnect. A stale or
		// absent historical witness is an idempotent no-op before reserve, so it
		// cannot recreate a retired runtime generation or consume ledger.
		if !registry.disconnectAuthorityLocked(observation.Witness) {
			registry.mu.Unlock()
			return nil
		}
		// Hold registry authority continuously through the bounded retention
		// reservation. reserveAdmitted performs its admission check and reserve
		// under one retention lock, so a retired/absent generation can never be
		// recreated in a check-to-reserve gap.
		reservation, err = registry.retention.reserveAdmitted(key, 0)
		if err != nil {
			registry.mu.Unlock()
			return err
		}
		registry.mu.Unlock()
	} else {
		registry.mu.Unlock()
		reservation, err = registry.retention.reserve(key, bytes)
	}
	if err != nil {
		if observation.Kind == controlmode.ObservationOutput && (errors.Is(err, unifiedjournal.ErrInvalidated) || errors.Is(err, unifiedjournal.ErrSourceQuota)) {
			registry.mu.Lock()
			failed := registry.failedIncarnationLocked(observation.Witness)
			// The sealed predecessor has released its runtime source owner.
			// Unexpected later output cannot acquire unbound payload credit,
			// but must still invalidate the pending rotation's route evidence.
			// Its existing commit predicate then takes the local fatal path.
			if txn := registry.rotations[routeCoordinateKey(observation.Witness)]; txn != nil && txn.oldKey == key {
				registry.retention.mu.Lock()
				sealed := txn.predecessorGeneration != nil && txn.predecessorGeneration.retireRequested
				registry.retention.mu.Unlock()
				if sealed {
					txn.session.router.Observe(controlmode.Observation{Kind: controlmode.ObservationDecoderAmbiguity, Witness: observation.Witness})
					failed = true
				}
			}
			registry.mu.Unlock()
			if failed {
				// The byte is rejected before router/session mutation and before a
				// bounded reservation is acquired, but the required content-free
				// discard observation still travels through the sole dispatcher.
				registry.retention.publishRejectedOutput(bytes)
			}
		}
		return err
	}
	registry.retention.callHook("after_ingress_reserve", key)
	registry.mu.Lock()
	if registry.closing || registry.closed || registry.broken {
		registry.mu.Unlock()
		registry.retention.rejectReservation(reservation, key, 0)
		return unifiedjournal.ErrInvalidated
	}
	if ownerBoundary {
		if !registry.disconnectAuthorityLocked(observation.Witness) {
			// Authority changed after the valid reservation but before routing.
			// The rejected authority decision is final. Releasing its reservation
			// may perform durable retirement, so it follows the registry unlock.
			registry.mu.Unlock()
			registry.retention.cancelReservation(reservation)
			return nil
		}
	}
	if pending := registry.pendingRetentionFaultLocked(observation.Witness); pending != nil {
		registry.mu.Unlock()
		registry.retention.rejectReservation(reservation, key, 0)
		<-pending
		return registry.ObservePane(observation)
	}
	// Lane-visible cutoff recheck: the reservation snapshot may predate the
	// authoritative fault CAS. A post-fault observation must become discard
	// or cancel work before any session/router/admission mutation.
	if registry.failedIncarnationLocked(observation.Witness) || reservation.failed || registry.retention.generationFailed(key) {
		registry.mu.Unlock()
		registry.retention.rejectReservation(reservation, key, bytes)
		return unifiedjournal.ErrInvalidated
	}
	// A failed admitted coordinate remains owned by its exact incarnation
	// until a different incarnation is admitted atomically. Observing a
	// prospective replacement cannot mutate the router or create an
	// eligibility gap before that admission succeeds.
	if admission, admitted := registry.admitted[routeCoordinateKey(observation.Witness)]; admitted && admission.failedIncarnation != "" {
		registry.mu.Unlock()
		registry.retention.rejectReservation(reservation, key, bytes)
		return nil
	}
	if observation.Kind == controlmode.ObservationPause {
		reason := "pause_start"
		if observation.Label == "end" || observation.Label == "continue" {
			reason = "pause_end"
		}
		done, submitErr := registry.retention.submitBoundary(reservation, key, reason, false)
		registry.mu.Unlock()
		if submitErr != nil {
			return submitErr
		}
		return <-done
	}
	sessionID := sessionKey(observation.Witness.Session)
	session := registry.sessions[sessionID]
	if session == nil {
		session = &sessionCoordinator{
			witness: observation.Witness.Session,
			router:  controlmode.NewSessionRouter(observation.Witness.Session),
		}
		registry.sessions[sessionID] = session
	}
	result := session.router.Observe(observation)
	if result.Reason == controlmode.RoutePaneIncarnationChanged {
		coordinate := routeCoordinateKey(observation.Witness)
		previous, admitted := registry.admitted[coordinate]
		if admitted {
			if previous.failedIncarnation != "" {
				registry.mu.Unlock()
				registry.retention.rejectReservation(reservation, key, bytes)
				return nil
			}
			delete(registry.admitted, coordinate)
			done, submitErr := registry.retention.submitBoundary(reservation, journalKey(previous.witness), "incarnation_change", true)
			registry.mu.Unlock()
			if submitErr != nil {
				return submitErr
			}
			boundaryErr := <-done
			if observation.Kind == controlmode.ObservationOutput && len(observation.Data) != 0 {
				return errors.Join(boundaryErr, registry.retention.Discard(key, len(observation.Data), "discarded_after_fault"))
			}
			return boundaryErr
		}
	}
	boundaryReason := ""
	retire := false
	switch observation.Kind {
	case controlmode.ObservationDisconnect:
		boundaryReason = "reconnect"
	case controlmode.ObservationOwnerGone:
		// Only the typed, authoritative owner-gone event may revoke admission
		// and enter durable terminal retirement.
		delete(registry.admitted, routeCoordinateKey(observation.Witness))
		boundaryReason = "terminal_gone"
		retire = true
	case controlmode.ObservationDecoderAmbiguity:
		boundaryReason = "decode_fault"
	case controlmode.ObservationServerRestart, controlmode.ObservationReplacement:
		boundaryReason = "terminal_handoff"
		retire = true
	}
	if boundaryReason != "" {
		done, submitErr := registry.retention.submitBoundary(reservation, key, boundaryReason, retire)
		registry.mu.Unlock()
		if submitErr != nil {
			return submitErr
		}
		return <-done
	}
	if result.Delivery == nil {
		if observation.Kind == controlmode.ObservationOutput && len(observation.Data) != 0 {
			err := registry.retention.submitDiscard(reservation, key, len(observation.Data), "decode_fault")
			registry.mu.Unlock()
			return err
		}
		registry.mu.Unlock()
		registry.retention.cancelReservation(reservation)
		return nil
	}
	delivery := *result.Delivery
	registry.coordinatorLocked(coordinateKey(delivery.Witness))
	err = registry.retention.submitOutput(reservation, journalKey(delivery.Witness), delivery.Data)
	registry.mu.Unlock()
	return err
}

func (registry *paneRegistry) Close() error {
	if registry == nil {
		return nil
	}
	registry.mu.Lock()
	if registry.closed || registry.closing {
		done := registry.closeDone
		registry.mu.Unlock()
		<-done
		return registry.closeErr
	}
	registry.closing = true
	retention := registry.retention
	registry.mu.Unlock()
	var err error
	if retention != nil {
		err = retention.Close()
	}
	registry.mu.Lock()
	registry.closeErr = err
	registry.closed = true
	registry.closing = false
	clear(registry.admitted)
	registry.failed = 0
	registry.broken = false
	close(registry.closeDone)
	registry.mu.Unlock()
	return err
}

func (registry *paneRegistry) retentionBoundary(witness controlmode.PaneWitness, reason string) error {
	if registry.retention == nil {
		return nil
	}
	// Sticky failure authority outlives the ephemeral runtime generation. A
	// content-free boundary for that exact incarnation is therefore already
	// settled even after cleanup has retired the generation; recreating it just
	// to acknowledge the boundary would spend P/Q and violate the bounded-marker
	// contract. Check again after Boundary so cleanup racing the call cannot turn
	// the same idempotent control into a scheduling-dependent refusal.
	registry.mu.Lock()
	failed := registry.failedIncarnationLocked(witness)
	registry.mu.Unlock()
	if failed {
		return nil
	}
	err := registry.retention.Boundary(journalKey(witness), reason)
	if !errors.Is(err, unifiedjournal.ErrInvalidated) {
		return err
	}
	registry.mu.Lock()
	failed = registry.failedIncarnationLocked(witness)
	registry.mu.Unlock()
	if failed {
		return nil
	}
	return err
}

func (registry *paneRegistry) beginSessionBirth(server, name string) (SessionBirthEffects, error) {
	return registry.effects.BeginSessionBirth(server, name)
}

func (registry *paneRegistry) attachmentEffects(server string, witness terminal.SourceWitness) terminal.AttachmentEffects {
	return &paneAttachmentEffects{registry: registry, key: attachmentCoordinateKey(server, witness)}
}

func (effects *paneAttachmentEffects) BindAttachment(epoch *terminal.Epoch) error {
	effects.registry.mu.Lock()
	coordinator := effects.registry.coordinatorLocked(effects.key)
	effects.registry.mu.Unlock()
	coordinator.mu.Lock()
	if coordinator.failure != nil {
		err := coordinator.failure
		coordinator.mu.Unlock()
		return err
	}
	coordinator.attachments[epoch] = struct{}{}
	coordinator.mu.Unlock()
	return nil
}

func (effects *paneAttachmentEffects) ReleaseAttachment(epoch *terminal.Epoch) error {
	effects.registry.mu.Lock()
	coordinator := effects.registry.panes[effects.key]
	effects.registry.mu.Unlock()
	if coordinator == nil {
		return nil
	}
	coordinator.mu.Lock()
	delete(coordinator.attachments, epoch)
	coordinator.mu.Unlock()
	return nil
}

var brokerLogf = log.Printf

func logAttachment(code string, authority *proto.Authority, epoch uint64) {
	realm, server, session := "", "", ""
	if authority != nil {
		realm, server, session = authority.Realm, authority.Server, authority.SessionID
	}
	brokerLogf("component=broker event=attachment_failure code=%q realm=%q server=%q session=%q epoch=%d", code, realm, server, session, epoch)
}

func isExpectedPeerBrokenLeaf(err error) bool {
	return err == io.EOF ||
		err == io.ErrClosedPipe ||
		err == syscall.EPIPE ||
		err == syscall.ECONNRESET
}

func isExpectedClosedConnLeaf(err error) bool {
	return err == errUnifiedWriterClosed ||
		err == net.ErrClosed ||
		isExpectedPeerBrokenLeaf(err)
}

func isPeerDisconnectReadError(err error) bool {
	return errors.Is(err, io.EOF) ||
		errors.Is(err, io.ErrUnexpectedEOF) ||
		errors.Is(err, syscall.ECONNRESET) ||
		errors.Is(err, syscall.EPIPE)
}

type finalizePhase uint8

const (
	finalizePhaseNone finalizePhase = iota
	finalizePhaseEnd
	finalizePhaseEgress
)

// finalizeErrorsExpectedClose returns true iff err contains at least one
// ErrFinalizeEgress leaf, EVERY leaf under ErrFinalizeEgress is an expected
// closed-connection error (or strictly a kernel/peer-gone error when
// allowLocalWriterClose is false), EVERY leaf under ErrFinalizeEnd (when
// present) is strictly terminal.ErrClosed (i.e. END could not be enqueued only
// because egress was already closed), and NO untagged or unexpected error
// branches exist anywhere in the tree.
func finalizeErrorsExpectedClose(err error, expectEnd bool, allowLocalWriterClose bool) bool {
	if err == nil {
		return false
	}
	var walk func(e error, phase finalizePhase) (endLeaves, egressLeaves int, ok bool)
	walk = func(e error, phase finalizePhase) (int, int, bool) {
		if e == nil {
			return 0, 0, true
		}
		if e == terminal.ErrFinalizeEnd || e == terminal.ErrFinalizeEgress {
			return 0, 0, true
		}
		if phase == finalizePhaseEnd && e == terminal.ErrClosed {
			return 1, 0, true
		}
		if phase == finalizePhaseEgress {
			if allowLocalWriterClose && isExpectedClosedConnLeaf(e) {
				return 0, 1, true
			}
			if !allowLocalWriterClose && isExpectedPeerBrokenLeaf(e) {
				return 0, 1, true
			}
		}
		if multi, hasMulti := e.(interface{ Unwrap() []error }); hasMulti {
			children := multi.Unwrap()
			seenEnd, seenEgress := false, false
			for _, child := range children {
				if child == terminal.ErrFinalizeEnd {
					seenEnd = true
				} else if child == terminal.ErrFinalizeEgress {
					seenEgress = true
				}
			}
			if seenEnd && seenEgress {
				return 0, 0, false
			}
			nextPhase := phase
			if seenEnd {
				if phase != finalizePhaseNone && phase != finalizePhaseEnd {
					return 0, 0, false
				}
				nextPhase = finalizePhaseEnd
			} else if seenEgress {
				if phase != finalizePhaseNone && phase != finalizePhaseEgress {
					return 0, 0, false
				}
				nextPhase = finalizePhaseEgress
			}
			totalEnd, totalEgress := 0, 0
			for _, child := range children {
				nEnd, nEgress, childOK := walk(child, nextPhase)
				if !childOK {
					return 0, 0, false
				}
				totalEnd += nEnd
				totalEgress += nEgress
			}
			return totalEnd, totalEgress, true
		}
		if inner := errors.Unwrap(e); inner != nil {
			return walk(inner, phase)
		}
		return 0, 0, false
	}
	endLeaves, egressLeaves, ok := walk(err, finalizePhaseNone)
	if !ok || egressLeaves == 0 {
		return false
	}
	if expectEnd && endLeaves == 0 {
		return false
	}
	return true
}

// classifyFinalizeError assigns a bounded cause string to an Epoch.Finalize
// failure and decides whether it is strictly a benign closed-writer or
// peer-disconnected error with complete shadow cleanup and release.
func classifyFinalizeError(err error, termReason proto.SubscriberCloseReason, peerDisconnected bool) (cause string, benign bool) {
	hasCleanup := errors.Is(err, terminal.ErrFinalizeCleanup)
	hasRelease := errors.Is(err, terminal.ErrFinalizeRelease)
	hasInput := errors.Is(err, terminal.ErrFinalizeInput)
	hasEnd := errors.Is(err, terminal.ErrFinalizeEnd)
	hasEgress := errors.Is(err, terminal.ErrFinalizeEgress)
	hasTimeout := errors.Is(err, context.DeadlineExceeded)
	hasCanceled := errors.Is(err, context.Canceled)

	switch {
	case hasCleanup:
		return "cleanup_failed", false
	case hasRelease:
		return "release_failed", false
	case hasTimeout:
		return "timeout", false
	case hasCanceled:
		return "canceled", false
	case hasInput:
		return "input_failed", false
	case hasEgress:
		isHandoff := termReason == proto.SubscriberClosedGenerationRotated || termReason == proto.SubscriberClosedGenerationRefit
		if isHandoff && finalizeErrorsExpectedClose(err, hasEnd, true) {
			return "egress_writer_closed", true
		}
		if termReason == "" && ((peerDisconnected && finalizeErrorsExpectedClose(err, hasEnd, true)) || finalizeErrorsExpectedClose(err, hasEnd, false)) {
			return "peer_closed", true
		}
		if hasEnd {
			return "end_failed", false
		}
		return "egress_failed", false
	case hasEnd:
		return "end_failed", false
	default:
		return "unknown", false
	}
}

func logAttachmentFinalize(err error, unifiedWriter *unifiedAttachmentFrameWriter, authority *proto.Authority, epoch uint64, peerDisconnected bool) {
	realm, server, session := "", "", ""
	if authority != nil {
		realm, server, session = authority.Realm, authority.Server, authority.SessionID
	}
	termReason := unifiedWriter.terminatedReasonValue()
	cause, benign := classifyFinalizeError(err, termReason, peerDisconnected)
	if benign {
		if termReason != "" {
			brokerLogf("component=broker event=attachment_finalize_closed cause=%q reason=%q realm=%q server=%q session=%q epoch=%d",
				cause, string(termReason), realm, server, session, epoch)
			return
		}
		brokerLogf("component=broker event=attachment_finalize_closed cause=%q realm=%q server=%q session=%q epoch=%d",
			cause, realm, server, session, epoch)
		return
	}
	if termReason != "" {
		brokerLogf("component=broker event=attachment_failure code=%q cause=%q reason=%q realm=%q server=%q session=%q epoch=%d",
			"finalize_failed", cause, string(termReason), realm, server, session, epoch)
		return
	}
	brokerLogf("component=broker event=attachment_failure code=%q cause=%q realm=%q server=%q session=%q epoch=%d",
		"finalize_failed", cause, realm, server, session, epoch)
}

func Run(socketPath string, cfg config.Broker) error {
	return run(socketPath, cfg, nil)
}

// RunWithPaneEffects starts the broker on the explicit pane-effects path.
func RunWithPaneEffects(socketPath string, cfg config.Broker, effects PaneEffects) error {
	return run(socketPath, cfg, effects)
}

func run(socketPath string, cfg config.Broker, effects PaneEffects) error {
	if !cfg.HasFrontUID() && cfg.FrontUID == 0 {
		cfg.FrontUID = uint32(os.Getuid())
		cfg.FrontUIDConfigured = true
	}
	if len(socketPath) > 107 {
		return fmt.Errorf("broker socket path is %d bytes; maximum is 107", len(socketPath))
	}
	parent := filepath.Dir(socketPath)
	info, err := os.Stat(parent)
	if err != nil {
		return fmt.Errorf("socket directory: %w", err)
	}
	crossUID := cfg.FrontUID != uint32(os.Getuid())
	if err := validateSocketDirectory(info, uint32(os.Getuid()), crossUID); err != nil {
		return err
	}
	if err := cleanupOrphanedShadows(cfg); err != nil {
		return fmt.Errorf("cleanup orphaned attachment shadows: %w", err)
	}
	if err := os.Remove(socketPath); err != nil && !os.IsNotExist(err) {
		return err
	}
	listener, err := net.Listen("unix", socketPath)
	if err != nil {
		return err
	}
	defer listener.Close()
	defer os.Remove(socketPath)
	socketMode := os.FileMode(0600)
	if crossUID {
		socketMode = 0660
	}
	if err := os.Chmod(socketPath, socketMode); err != nil {
		return err
	}
	return serve(listener, cfg, effects)
}

func validateSocketDirectory(info os.FileInfo, brokerUID uint32, crossUID bool) error {
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || stat.Uid != brokerUID {
		return fmt.Errorf("socket directory must be broker-owned")
	}
	protectedMode := info.Mode() & (os.ModePerm | os.ModeSetuid | os.ModeSetgid | os.ModeSticky)
	expectedMode := os.FileMode(0700)
	if crossUID {
		expectedMode = 0710 | os.ModeSetgid
	}
	if !info.IsDir() || protectedMode != expectedMode {
		return fmt.Errorf("socket directory must have exact protected mode 0700 or 02710")
	}
	return nil
}

func Serve(listener net.Listener, cfg config.Broker) error {
	return serve(listener, cfg, nil)
}

// ServeWithPaneEffects serves connections while the explicit production
// observer drives the broker-private pane coordinators.
func ServeWithPaneEffects(listener net.Listener, cfg config.Broker, effects PaneEffects) error {
	return serve(listener, cfg, effects)
}

func serve(listener net.Listener, cfg config.Broker, effects PaneEffects) error {
	if !cfg.HasFrontUID() && cfg.FrontUID == 0 {
		cfg.FrontUID = uint32(os.Getuid())
		cfg.FrontUIDConfigured = true
	}
	var images *imageStager
	if cfg.ImageStagingDir != "" {
		var err error
		images, err = newImageStager(cfg.ImageStagingDir)
		if err != nil {
			return fmt.Errorf("image staging: %w", err)
		}
	}
	files := newFileBrowser(cfg.FileBrowser)
	if files != nil {
		files.staging = images
	}
	defer func() { _ = files.Close() }()
	var reviews *reviewStore
	if cfg.FileBrowser != nil && cfg.FileBrowser.Enabled && cfg.FileBrowser.Reviews && cfg.ReviewDir != "" {
		var err error
		reviews, err = newReviewStore(cfg.Realm, cfg.ReviewDir, files)
		if err != nil {
			return fmt.Errorf("review store: %w", err)
		}
	}
	var notes *noteStore
	if cfg.NotesDir != "" {
		var err error
		notes, err = newNoteStore(cfg.Realm, cfg.NotesDir, files)
		if err != nil {
			return fmt.Errorf("notes store: %w", err)
		}
	}
	var ephem *ephemeralManager
	if cfg.SessionCreate != nil && cfg.SessionCreate.Enabled && cfg.SessionCreate.EphemeralEnabled {
		if ttl := cfg.SessionCreate.EffectiveEphemeralDetachedTTL(); ttl > 0 {
			ephem = newEphemeralManager(ttl)
		}
	}
	s := &Server{config: cfg, images: images, files: files, reviews: reviews, notes: notes, ephemeral: ephem}
	if images != nil {
		reapStop := make(chan struct{})
		defer close(reapStop)
		go func() {
			ticker := time.NewTicker(stagingReapInterval)
			defer ticker.Stop()
			for {
				select {
				case <-reapStop:
					return
				case <-ticker.C:
					images.reapExpired()
				}
			}
		}()
	}
	if ephem != nil {
		ephemStop := make(chan struct{})
		defer close(ephemStop)
		go func() {
			ticker := time.NewTicker(ephemeralReapInterval)
			defer ticker.Stop()
			for {
				select {
				case <-ephemStop:
					return
				case <-ticker.C:
					s.reapDetachedEphemerals()
				}
			}
		}()
	}
	if effects != nil {
		s.panes = newPaneRegistry(effects)
		s.birth = s.panes
		if unified, ok := effects.(*UnifiedDevPaneEffects); ok {
			s.unified = unified
		}
	}
	if effects == nil {
		return s.accept(listener)
	}
	ctx, cancel := context.WithCancel(context.Background())
	observerDone := make(chan error, 1)
	go func() {
		defer func() { _ = listener.Close() }()
		observerErr := effects.RunObserver(ctx, s.panes)
		observerDone <- errors.Join(observerErr, s.panes.Close())
	}()
	acceptErr := s.accept(listener)
	select {
	case observerErr := <-observerDone:
		cancel()
		if observerErr != nil {
			return observerErr
		}
		return nil
	default:
		cancel()
		observerErr := <-observerDone
		if observerErr != nil && !errors.Is(observerErr, context.Canceled) {
			return errors.Join(acceptErr, observerErr)
		}
		return acceptErr
	}
}

func (s *Server) accept(listener net.Listener) error {
	for {
		conn, err := listener.Accept()
		if err != nil {
			return err
		}
		go s.handleConn(conn)
	}
}

type lockedWriter struct {
	mu sync.Mutex
	w  io.Writer
	// attachments counts the attachment frames written. The front door relays
	// each as one WebSocket message and the page's flow acknowledgement counts
	// the same frames, so a forwarded acknowledgement is a count on this scale.
	// It is read without mu, which a write parked on a slow peer can hold for a
	// long time; the count includes a frame whose write is still in progress.
	attachments atomic.Uint64
}

func (w *lockedWriter) frame(t proto.FrameType, payload []byte) error {
	return w.frameMarked(t, payload, nil)
}

func (w *lockedWriter) frameMarked(t proto.FrameType, payload []byte, onCounted func(uint64)) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if t == proto.FrameAttachment {
		frames := w.attachments.Add(1)
		if onCounted != nil {
			onCounted(frames)
		}
	}
	return proto.WriteFrame(w.w, t, payload)
}

func (w *lockedWriter) attachmentFrames() uint64 {
	return w.attachments.Load()
}
func (w *lockedWriter) control(c proto.Control) error {
	p, e := proto.MarshalControl(c)
	if e != nil {
		return e
	}
	return w.frame(proto.FrameControl, p)
}

func (s *Server) handleConn(conn net.Conn) {
	defer conn.Close()
	expectedUID := s.config.FrontUID
	if !s.config.HasFrontUID() && s.config.FrontUID == 0 {
		expectedUID = uint32(os.Getuid())
	}
	if err := unixcred.Verify(conn, expectedUID); err != nil {
		return
	}
	if err := conn.SetDeadline(time.Now().Add(SetupTimeout)); err != nil {
		return
	}
	writer := &lockedWriter{w: conn}
	helloSeen := false
	for {
		frame, err := proto.ReadFrameWithAdmission(conn, func(t proto.FrameType, _ uint32) error {
			if t != proto.FrameControl {
				return errControlFrameRequired
			}
			return nil
		})
		if err != nil {
			if errors.Is(err, errControlFrameRequired) {
				_ = writer.control(proto.Control{Type: "error", Code: "protocol", Msg: "control message required"})
			} else if errors.Is(err, proto.ErrInvalidFrame) {
				_ = writer.control(proto.Control{Type: "error", Code: "bad_frame", Msg: err.Error()})
			}
			return
		}
		ctrl, err := proto.DecodeControl(frame.Payload)
		if err != nil {
			_ = writer.control(proto.Control{Type: "error", Code: "bad_control", Msg: err.Error()})
			return
		}
		if ctrl.Type == proto.ControlImageStage {
			if err := validateImageStageControl(frame.Payload, ctrl); err != nil {
				_ = writer.control(proto.Control{Type: "error", Code: "bad_control", Msg: err.Error()})
				return
			}
		} else if ctrl.Type == proto.ControlFileStage {
			if err := validateFileStageControl(frame.Payload, ctrl); err != nil {
				_ = writer.control(proto.Control{Type: "error", Code: "bad_control", Msg: err.Error()})
				return
			}
		} else {
			ctrl, err = proto.DecodeClientControl(frame.Payload)
			if err != nil {
				_ = writer.control(proto.Control{Type: "error", Code: "bad_control", Msg: err.Error()})
				return
			}
		}
		if ctrl.Type == "hello" {
			if helloSeen {
				_ = writer.control(proto.Control{Type: "error", Code: "protocol", Msg: "duplicate hello"})
				return
			}
			helloSeen = true
			if writer.control(proto.Control{
				Type: "hello_ok",
				V:    1,
				Capabilities: []string{
					proto.BrokerCapabilityCreateSize,
					proto.BrokerCapabilityAgentWitness,
					proto.BrokerCapabilityAgentWitnessV2,
					proto.BrokerCapabilityAgentWitnessV3,
					proto.BrokerCapabilityAgentSnapshot,
					proto.BrokerCapabilitySnapshotFacts,
					proto.BrokerCapabilityAgentInputPanePin,
					proto.BrokerCapabilityFileHome,
				},
			}) != nil {
				return
			}
			continue
		}
		if !helloSeen {
			_ = writer.control(proto.Control{Type: "error", Code: "protocol", Msg: "hello required"})
			return
		}
		switch ctrl.Type {
		case proto.ControlImageStage:
			if ctrl.Bytes > proto.MaxImage {
				_ = writer.control(proto.Control{Type: proto.ControlImageRefused, Code: proto.ImageRefusalTooLarge})
				continue
			}
			// Widen the connection deadline for up to MaxImage transfer +
			// temp-write/fsync/rename/dir-fsync, then restore SetupTimeout
			// before reading any subsequent control command on this socket.
			if err := conn.SetDeadline(time.Now().Add(s.imageStageDeadline())); err != nil {
				return
			}
			var releaseStage func()
			image, err := proto.ReadFrameWithAdmission(conn, func(t proto.FrameType, n uint32) error {
				if t != proto.FrameImage || int(n) != ctrl.Bytes {
					return errStageFrameMismatch
				}
				rel, ok := s.admitStagePayload(int64(n))
				if !ok {
					return errStageBudgetFull
				}
				releaseStage = rel
				return nil
			})
			if err != nil {
				if releaseStage != nil {
					releaseStage()
				}
				switch {
				case errors.Is(err, errStageFrameMismatch):
					_ = writer.control(proto.Control{Type: "error", Code: "protocol", Msg: "image frame does not match declaration"})
				case errors.Is(err, errStageBudgetFull):
					_ = writer.control(proto.Control{Type: proto.ControlImageRefused, Code: proto.ImageRefusalCapacity})
				case errors.Is(err, proto.ErrInvalidFrame):
					_ = writer.control(proto.Control{Type: "error", Code: "bad_frame", Msg: err.Error()})
				}
				return
			}
			if s.images == nil {
				releaseStage()
				if writer.control(proto.Control{Type: proto.ControlImageRefused, Code: proto.ImageRefusalImagesDisabled}) != nil {
					return
				}
				if err := conn.SetDeadline(time.Now().Add(SetupTimeout)); err != nil {
					return
				}
				continue
			}
			stagedResp := s.images.stage(ctrl.MediaType, image.Payload)
			releaseStage()
			if writer.control(stagedResp) != nil {
				return
			}
			if err := conn.SetDeadline(time.Now().Add(SetupTimeout)); err != nil {
				return
			}
		case proto.ControlFileStage:
			if ctrl.Bytes > proto.MaxFile {
				_ = writer.control(proto.Control{Type: proto.ControlFileRefused, Code: proto.ImageRefusalTooLarge})
				continue
			}
			if err := conn.SetDeadline(time.Now().Add(s.fileStageDeadline())); err != nil {
				return
			}
			var releaseStage func()
			fileFrame, err := proto.ReadFrameWithAdmission(conn, func(t proto.FrameType, n uint32) error {
				if t != proto.FrameFile || int(n) != ctrl.Bytes {
					return errStageFrameMismatch
				}
				rel, ok := s.admitStagePayload(int64(n))
				if !ok {
					return errStageBudgetFull
				}
				releaseStage = rel
				return nil
			})
			if err != nil {
				if releaseStage != nil {
					releaseStage()
				}
				switch {
				case errors.Is(err, errStageFrameMismatch):
					_ = writer.control(proto.Control{Type: "error", Code: "protocol", Msg: "file frame does not match declaration"})
				case errors.Is(err, errStageBudgetFull):
					_ = writer.control(proto.Control{Type: proto.ControlFileRefused, Code: proto.ImageRefusalCapacity})
				case errors.Is(err, proto.ErrInvalidFrame):
					_ = writer.control(proto.Control{Type: "error", Code: "bad_frame", Msg: err.Error()})
				}
				return
			}
			if s.images == nil {
				releaseStage()
				if writer.control(proto.Control{Type: proto.ControlFileRefused, Code: proto.ImageRefusalImagesDisabled}) != nil {
					return
				}
				if err := conn.SetDeadline(time.Now().Add(SetupTimeout)); err != nil {
					return
				}
				continue
			}
			stagedResp := s.images.stageFile(ctrl.FileExt, fileFrame.Payload)
			releaseStage()
			if writer.control(stagedResp) != nil {
				return
			}
			if err := conn.SetDeadline(time.Now().Add(SetupTimeout)); err != nil {
				return
			}
		case "inventory":
			s.inventoryWithWitness(writer, ctrl.Mode)
		case "create":
			s.create(writer, ctrl)
		case proto.ControlEphemeralCreate:
			s.ephemeralCreate(writer, ctrl)
		case proto.ControlEphemeralList:
			s.ephemeralList(writer)
		case proto.ControlEphemeralScrap:
			s.ephemeralScrap(writer, ctrl)
		case proto.ControlEphemeralPromote:
			s.ephemeralPromote(writer, ctrl)
		case proto.ControlEphemeralSetScope:
			s.ephemeralSetScope(writer, ctrl)
		case proto.ControlSessionRename:
			s.sessionRename(writer, ctrl)
		case "adopt":
			s.adopt(writer, ctrl)
		case "refit":
			s.refit(writer, ctrl)
		case "preview":
			s.preview(writer, ctrl)
		case "agent_input":
			s.agentInput(writer, ctrl)
		case proto.ControlFileRoots:
			s.fileRoots(writer, ctrl)
			return
		case proto.ControlFileStat:
			s.fileStat(writer, ctrl)
			return
		case proto.ControlFileList:
			_ = conn.SetDeadline(time.Now().Add(fileListTransferTimeout))
			s.fileList(writer, ctrl)
			return
		case proto.ControlFileRead:
			_ = conn.SetDeadline(time.Now().Add(fileReadTransferTimeout))
			s.fileRead(writer, ctrl)
			return
		case proto.ControlFileDetect:
			_ = conn.SetDeadline(time.Now().Add(fileDetectTimeout + time.Second))
			s.fileDetect(writer, ctrl)
			return
		case proto.ControlStagedTextPut:
			s.stagedTextPut(conn, writer, ctrl)
			return
		case proto.ControlReviewList:
			_ = conn.SetDeadline(time.Now().Add(reviewTransferTimeout))
			s.reviewList(writer, ctrl)
			return
		case proto.ControlReviewGet:
			_ = conn.SetDeadline(time.Now().Add(reviewTransferTimeout))
			s.reviewGet(writer, ctrl)
			return
		case proto.ControlReviewMutate:
			_ = conn.SetDeadline(time.Now().Add(reviewTransferTimeout))
			s.reviewMutate(conn, writer, ctrl)
			return
		case proto.ControlNoteList:
			_ = conn.SetDeadline(time.Now().Add(noteTransferTimeout))
			s.noteList(writer)
			return
		case proto.ControlNoteGet:
			_ = conn.SetDeadline(time.Now().Add(noteTransferTimeout))
			s.noteGet(writer, ctrl)
			return
		case proto.ControlNotePut:
			_ = conn.SetDeadline(time.Now().Add(noteTransferTimeout))
			s.notePut(conn, writer, ctrl)
			return
		case proto.ControlNoteMutate:
			_ = conn.SetDeadline(time.Now().Add(noteTransferTimeout))
			s.noteMutate(conn, writer, ctrl)
			return
		case proto.ControlNoteAssetPut:
			s.noteAssetPut(conn, writer, ctrl)
			return
		case proto.ControlNoteAssetGet:
			_ = conn.SetDeadline(time.Now().Add(s.imageStageDeadline()))
			s.noteAssetGet(writer, ctrl)
			return
		case "history":
			s.history(writer, ctrl)
			return
		case "snapshot":
			s.snapshot(writer, ctrl)
			return
		case proto.ControlAgentSnapshot:
			s.agentSnapshot(writer, ctrl)
			return
		case proto.ControlAgentProbe:
			s.agentProbe(writer, ctrl)
			return
		case "attach":
			s.attach(conn, writer, ctrl)
			return
		case "detach":
			_ = writer.control(proto.Control{Type: "exit", Reason: "detached"})
			return
		}
	}
}

// inventorySelectorKey identifies duplicate configured labels that target the
// exact same tmux server selector so one inventory RPC reads each selector at
// most once while still projecting every configured label independently.
func inventorySelectorKey(server config.TmuxServer) string {
	if server.SocketPath != "" && server.SocketName == "" {
		return "path:" + filepath.Clean(server.SocketPath)
	}
	if server.SocketName != "" && server.SocketPath == "" {
		return "name:" + server.SocketName
	}
	return ""
}

func (s *Server) inventory(writer *lockedWriter) {
	s.inventoryWithWitness(writer, "")
}

func (s *Server) inventoryWithWitness(writer *lockedWriter, witnessMode string) {
	includeWitness := witnessMode != ""
	includeScope := witnessMode == proto.BrokerCapabilityAgentWitnessV3
	witnessV2 := includeScope || witnessMode == proto.BrokerCapabilityAgentWitnessV2
	result := make([]proto.ServerInventory, 0, len(s.config.Servers))
	remaining := InventorySessionLimit
	turn := 0
	if len(s.config.Servers) != 0 {
		turn = int((s.inventoryTurn.Add(1) - 1) % uint64(len(s.config.Servers)))
	}
	type serverReadGroup struct {
		representative config.TmuxServer
		indices        []int
		ownerTurn      bool
	}
	groups := make([]serverReadGroup, 0, len(s.config.Servers))
	groupByKey := make(map[string]int, len(s.config.Servers))
	for i, server := range s.config.Servers {
		key := inventorySelectorKey(server)
		if key != "" {
			if idx, ok := groupByKey[key]; ok {
				groups[idx].indices = append(groups[idx].indices, i)
				if i == turn {
					groups[idx].ownerTurn = true
				}
				continue
			}
			groupByKey[key] = len(groups)
		}
		groups = append(groups, serverReadGroup{
			representative: server,
			indices:        []int{i},
			ownerTurn:      i == turn,
		})
	}
	snapshots := make([]inventoryServerSnapshot, len(s.config.Servers))
	workers := min(inventoryServerReadConcurrency, len(groups))
	var reads sync.WaitGroup
	reads.Add(workers)
	for worker := range workers {
		go func() {
			defer reads.Done()
			for g := worker; g < len(groups); g += workers {
				group := groups[g]
				budget := 0
				if group.ownerTurn {
					budget = inventoryOwnerReadBudget
				}
				base := s.readInventoryServer(group.representative, budget)
				for _, idx := range group.indices {
					snap := base
					snap.result.Label = s.config.Servers[idx].Label
					if idx != turn {
						snap.ownerBudget = 0
					}
					snapshots[idx] = snap
				}
			}
		}()
	}
	reads.Wait()

	// Collect deduplicated physical pane candidates across all read groups and
	// run broker-local foreground witness discovery at most ONCE per inventory
	// request (lazy: skipped completely when no pane needs discovery).
	var discovered batchDiscoveryResult
	seenPhys := map[string]bool{}
	seenCodexKeys := map[string]bool{}
	var candidates []discoveryCandidate
	var discUID uint32
	hasUID := false
	for _, group := range groups {
		if len(group.indices) == 0 {
			continue
		}
		snap := snapshots[group.indices[0]]
		if snap.result.Status != "ok" {
			continue
		}
		if !hasUID {
			discUID = snap.inc.UID
			hasUID = true
		}
		selKey := inventorySelectorKey(group.representative)
		for _, fact := range snap.paneFacts {
			if !proto.ValidAgentPaneID(fact.paneID) || fact.panePID <= 0 {
				continue
			}
			physKey := selKey + "\x00" + fact.paneID
			if seenPhys[physKey] {
				continue
			}
			seenPhys[physKey] = true
			cmdKind := detectAgentKindFromCommand(fact.command)
			var liveMarker *proto.AgentMarker
			if fact.agentMarker != "" {
				if m, ok := proto.DecodeAgentMarker([]byte(fact.agentMarker)); ok && m.Pane == fact.paneID {
					if corroborateMarkerStatus(context.Background(), nil, snap.inc.UID, fact.panePID, m) == markerCorroborated {
						cp := m
						liveMarker = &cp
					}
				}
			}
			// Run provider discovery when:
			//  1. No live corroborated hook marker exists and foreground cmd is a supported provider, OR
			//  2. Live hook marker is Claude/Antigravity (for /clear or /fork reconciliation), OR
			//  3. Live hook marker is Codex (to reserve its thread ID from unmatched Codex panes).
			targetKind := cmdKind
			if liveMarker != nil {
				canon := proto.CanonicalAgentKind(liveMarker.Kind)
				if canon != "claude" && canon != "antigravity" && canon != "codex" {
					continue
				}
				targetKind = canon
			} else if targetKind != "antigravity" && targetKind != "claude" && targetKind != "codex" {
				continue
			}
			if targetKind == "codex" {
				seenCodexKeys[physKey] = true
			}
			if !hasUID {
				discUID = snap.inc.UID
				hasUID = true
			}
			candidates = append(candidates, discoveryCandidate{
				Key:         physKey,
				PaneID:      fact.paneID,
				PanePID:     fact.panePID,
				Kind:        targetKind,
				PaneRawPath: fact.rawPath,
				PaneTitle:   fact.title,
				TitleLossy:  fact.titleLossy,
				LiveMarker:  liveMarker,
			})
		}
	}
	if candidatesNeedProcScan(candidates) && hasUID {
		discCtx, cancel := context.WithTimeout(context.Background(), codexDaemonBudget+150*time.Millisecond)
		discovered = discoverBatchAgents(discCtx, s.agentDiscoveryEnvFor(discUID), candidates, s.snapshotStickyCodex())
		cancel()
	}
	// Collect confirmed-dead sticky Codex processes on panes that exited back to a shell.
	deadStickyCodex := map[string][2]uint64{}
	for physKey := range seenPhys {
		if seenCodexKeys[physKey] {
			continue
		}
		if dpid, dstart, dead := s.consumeDeadStickyCodex(physKey, discUID); dead {
			deadStickyCodex[physKey] = [2]uint64{uint64(dpid), dstart}
		}
	}
	s.updateStickyCodex(discovered.Matched, seenCodexKeys)

	for i, server := range s.config.Servers {
		r := s.projectInventoryServer(server, remaining, snapshots[i], includeWitness, witnessV2, includeScope, discovered, deadStickyCodex)
		remaining -= len(r.Sessions)
		result = append(result, r)
	}
	payload, err := inventoryPayload(result)
	if err == nil {
		err = writer.frame(proto.FrameControl, payload)
	}
	if err != nil && !errors.Is(err, syscall.EPIPE) && !errors.Is(err, syscall.ECONNRESET) && !errors.Is(err, net.ErrClosed) {
		brokerLogf("component=broker event=inventory_write_failed reason=%q", err)
	}
}

func inventoryPayload(servers []proto.ServerInventory) ([]byte, error) {
	for {
		payload, err := proto.MarshalControl(proto.Control{Type: "inventory_ok", Servers: servers})
		if err != nil || len(payload) <= proto.MaxControl {
			return payload, err
		}
		// Preserve ordinary terminal sessions before dropping any row: strip
		// optional agent occupancy metadata per server first when approaching
		// the control-frame cap, marking AgentTruncated so callers distinguish
		// omitted metadata from changed conversations.
		if stripServerAgentProjections(servers) {
			continue
		}
		trimmed := false
		for i := len(servers) - 1; i >= 0; i-- {
			if n := len(servers[i].Sessions); n > 0 {
				servers[i].Sessions = servers[i].Sessions[:n-1]
				servers[i].Error = "inventory session limit reached"
				trimmed = true
				break
			}
		}
		if !trimmed {
			// Configuration bounds labels and server count, but tmux diagnostics
			// and launch metadata can be arbitrarily long. Preserve availability
			// information even when those alone cannot fit.
			for i := range servers {
				message := "inventory metadata exceeds control frame"
				if servers[i].Error == "inventory session limit reached" {
					message = servers[i].Error
				}
				servers[i] = proto.ServerInventory{Label: servers[i].Label, Status: "error", Error: message}
			}
			return proto.MarshalControl(proto.Control{Type: "inventory_ok", Servers: servers})
		}
	}
}

func (s *Server) inventoryServer(server config.TmuxServer, limit int) proto.ServerInventory {
	return s.inventoryServerWithOwnerBudget(server, limit, inventoryOwnerReadBudget)
}

func (s *Server) inventoryServerWithOwnerBudget(server config.TmuxServer, limit, budget int) proto.ServerInventory {
	return s.projectInventoryServer(server, limit, s.readInventoryServer(server, budget), false, false, false, batchDiscoveryResult{}, nil)
}

func (s *Server) readInventoryServer(server config.TmuxServer, budget int) inventoryServerSnapshot {
	r := proto.ServerInventory{Label: server.Label, Status: "ok", CanStageImages: s.images != nil}
	snapshot := inventoryServerSnapshot{ownerBudget: budget}
	inc, err := incarnation(server)
	if err != nil {
		r.Error = err.Error()
		if errors.Is(err, errNoServer) {
			if server.SocketPath != "" {
				if _, statErr := os.Stat(server.SocketPath); statErr == nil {
					r.Status = "stale_socket"
				} else {
					r.Status = "no_server"
				}
			} else {
				r.Status = "no_server"
			}
		} else {
			r.Status = "error"
		}
		snapshot.result = r
		return snapshot
	}
	// Fields 7–9 are the per-session unified eligibility facts.
	// Measured on tmux 3.4: under `list-sessions -F` the window/pane formats
	// expand against each session's active window and pane, which is exactly
	// sufficient for the closed eligibility class (single window, single pane,
	// primary screen). Field 10 loops over every window instead: output in an
	// inactive window is still the session's latest output.
	//
	// Per-invocation random sentinels frame each row and separate free-text
	// pane_current_command and pane_current_path from the 14 fixed tab fields,
	// so literal newlines or tabs in directory or command names can never
	// corrupt inventory framing, while shadow rows skip free-text expansion.
	nonceSent, err := invocationSentinel("INV")
	if err != nil {
		r.Status = "error"
		r.Error = err.Error()
		snapshot.result = r
		return snapshot
	}
	rowSent := nonceSent + "R"
	colSent := nonceSent + "C"
	endSent := nonceSent + "E"
	nonShadowFilter := "#{==:#{m:" + attachmentShadowPrefix + strings.Repeat("[0-9a-fA-F]", attachmentNonceHexLength) + ",#{session_name}},0}"
	ephemeralFlag := "0"
	if s.ephemeralEnabledForSelector(server) {
		ephemeralFlag = "#{?#{&&:#{m:" + proto.EphemeralSessionPrefix + strings.Repeat("[0-9a-f]", proto.EphemeralNonceHexLength) + ",#{session_name}},#{==:#{" + ephemeralMarkerOption + "},1}},1#{=" + strconv.Itoa(proto.EphemeralWorkspaceScopeMaxLen+1) + ":" + ephemeralWorkspaceOption + "},0}"
	}
	fixedFormat := "#{session_id}\t#{session_name}\t#{window_width}\t#{window_height}\t#{session_attached}\t#{session_activity}\t#{session_created}\t#{alternate_on}\t#{window_panes}\t#{session_windows}\t#{W:#{window_activity} }\t" + shadowMarkerFlags
	visibleSuffix := colSent + "#{pane_current_command}" + colSent + "#{pane_current_path}" + colSent + "#{pane_id}" + colSent + "#{pane_pid}" + colSent + boundedAgentMarkerFormat + colSent + "#{=160:pane_title}" + colSent + ephemeralFlag
	baselineSuffix := colSent + "#{pane_current_command}" + colSent + "#{pane_current_path}" + colSent + ephemeralFlag
	buildListArgs := func(suffix string) []string {
		if budget <= 0 {
			// Only the selected server needs hidden-row metadata. Avoid expanding
			// it for every configured selector while retaining every visible row
			// and broker-owned ephemeral rows (projected separately).
			return []string{"list-sessions", "-F", rowSent + fixedFormat + suffix + endSent, "-f", nonShadowFilter}
		}
		// Conditional expansion skips free-text pane facts for shadow rows.
		return []string{"list-sessions", "-F", rowSent + fixedFormat + "#{?" + nonShadowFilter + "," + suffix + ",}" + endSent}
	}
	out, err := tmuxOutput(server, buildListArgs(visibleSuffix)...)
	if err != nil && errors.Is(err, errTmuxOutputLimit) {
		// Enriched agent metadata pushed tmux stdout over its 1 MiB cap: retry
		// with the baseline listing so ordinary sessions stay accessible.
		r.AgentTruncated = true
		out, err = tmuxOutput(server, buildListArgs(baselineSuffix)...)
	}
	if err != nil {
		r.Status = "error"
		r.Error = err.Error()
		snapshot.result = r
		return snapshot
	}
	after, err := incarnation(server)
	if err != nil || !sameIncarnation(inc, after) {
		r.Status = "error"
		r.Error = errStaleTarget.Error()
		if errors.Is(err, errNoServer) {
			r.Status = "no_server"
		}
		snapshot.result = r
		return snapshot
	}
	snapshot.result, snapshot.inc = r, inc
	snapshot.paneFacts = map[string]sessionPaneFact{}
	for _, chunk := range strings.Split(out, rowSent) {
		if chunk == "" {
			continue
		}
		endIdx := strings.Index(chunk, endSent)
		if endIdx < 0 {
			continue
		}
		parts := strings.SplitN(chunk[:endIdx], colSent, 8)
		fixed := parts[0]
		snapshot.lines = append(snapshot.lines, fixed)
		if len(parts) >= 3 {
			if tabIdx := strings.IndexByte(fixed, '\t'); tabIdx > 0 {
				sid := fixed[:tabIdx]
				if validSessionID(sid) {
					sanitizedPath := sanitizePaneFact(parts[2], 256)
					fact := sessionPaneFact{
						command:   sanitizePaneFact(parts[1], 64),
						path:      sanitizedPath,
						rawPath:   parts[2],
						pathLossy: sanitizedPath != parts[2],
					}
					// "0", or "1" and the scope tag of an ephemeral session.
					scope, isEphem := "", false
					if len(parts) >= 8 {
						if proto.ValidAgentPaneID(parts[3]) {
							fact.paneID = parts[3]
						}
						if pid, err := strconv.Atoi(parts[4]); err == nil && pid > 0 {
							fact.panePID = pid
						}
						fact.agentMarker = parts[5]
						sanitizedTitle := sanitizePaneFact(parts[6], 160)
						fact.title = sanitizedTitle
						fact.titleLossy = sanitizedTitle != parts[6] || len([]rune(parts[6])) >= 160
						scope, isEphem = strings.CutPrefix(parts[7], "1")
					} else if len(parts) == 4 {
						scope, isEphem = strings.CutPrefix(parts[3], "1")
					}
					snapshot.paneFacts[sid] = fact
					if isEphem {
						if snapshot.ephemeralScopes == nil {
							snapshot.ephemeralScopes = map[string]string{}
						}
						// Another program can write the option, so a value outside
						// the grammar counts as no scope.
						if !proto.ValidEphemeralWorkspaceScope(scope) {
							scope = ""
						}
						snapshot.ephemeralScopes[sid] = scope
					}
				}
			}
		} else if tabIdx := strings.IndexByte(fixed, '\t'); tabIdx > 0 {
			sid := fixed[:tabIdx]
			if validSessionID(sid) {
				if snapshot.hiddenIDs == nil {
					snapshot.hiddenIDs = map[string]bool{}
				}
				snapshot.hiddenIDs[sid] = true
			}
		}
	}
	return snapshot
}

func (s *Server) projectInventoryServer(
	server config.TmuxServer,
	limit int,
	snapshot inventoryServerSnapshot,
	includeWitness bool,
	witnessV2 bool,
	includeScope bool,
	discovered batchDiscoveryResult,
	deadStickyCodex map[string][2]uint64,
) proto.ServerInventory {
	r, inc, lines, paneFacts := snapshot.result, snapshot.inc, snapshot.lines, snapshot.paneFacts
	r.Label = server.Label
	if r.Status != "ok" {
		return r
	}
	if err := inspectInventoryShadows(server, inc, lines, snapshot.ownerBudget); err != nil {
		r.Status, r.Error = "error", err.Error()
		return r
	}
	selKey := inventorySelectorKey(server)
	visible := 0
	ephemeralCount := 0
	for _, line := range lines {
		if line == "" {
			continue
		}
		p := strings.Split(line, "\t")
		internal := len(p) >= 2 && (attachmentShadowName(p[1]) || snapshot.hiddenIDs[p[0]])
		if internal {
			continue
		}
		ephemeralScope, isEphemeral := snapshot.ephemeralScopes[p[0]]
		if isEphemeral {
			if ephemeralCount >= config.MaxEphemeralMaxSessions {
				continue
			}
		} else if visible >= limit {
			r.Error = "inventory session limit reached"
			continue
		}
		if len(p) != 14 {
			r.Status = "error"
			r.Error = "invalid inventory row"
			return r
		}
		d, e := parseSession(strings.Join(p[:7], "\t") + "\toff\t0\t%0\t1\t1\t0")
		if e != nil {
			r.Status = "error"
			r.Error = e.Error()
			return r
		}
		a := inc
		a.Realm = s.config.Realm
		a.Server = server.Label
		a.SessionID = d.ID
		a.SessionCreated = d.Created
		fact := paneFacts[d.ID]
		agentOcc, agentWitness := resolveAgentOccupantWithWitness(
			context.Background(),
			nil,
			inc.UID,
			fact.paneID,
			fact.panePID,
			fact.command,
			fact.agentMarker,
		)
		prevHookGen := ""
		if agentOcc != nil && agentOcc.Presence == proto.AgentPresenceReported &&
			agentWitness != nil && agentWitness.Evidence == proto.AgentWitnessCorroborated &&
			agentWitness.Source == proto.AgentWitnessSourceHook {
			prevHookGen = agentWitness.MarkerGen
		}
		physKey := selKey + "\x00" + fact.paneID
		if len(discovered.Matched) > 0 && fact.paneID != "" {
			if disc, ok := discovered.Matched[physKey]; ok {
				agentOcc, agentWitness = applyDiscoveredAgent(fact.paneID, agentOcc, agentWitness, disc)
				if prevHookGen != "" && (agentWitness == nil || agentWitness.MarkerGen != prevHookGen) {
					s.recordSupersededMarkerGen(fact.paneID, prevHookGen)
				}
			}
		}
		if fact.paneID != "" && discovered.Unavailable[physKey] && prevHookGen == "" {
			if agentWitness == nil {
				agentWitness = &proto.AgentWitness{PaneID: fact.paneID}
			}
			agentWitness.Evidence = proto.AgentWitnessUnavailable
		}
		if fact.paneID != "" && len(deadStickyCodex) > 0 && agentWitness != nil && agentWitness.Evidence == proto.AgentWitnessAbsent && agentWitness.DeadPID == 0 {
			if dead, ok := deadStickyCodex[physKey]; ok {
				agentWitness.DeadPID = int(dead[0])
				agentWitness.DeadStart = dead[1]
			}
		}
		if prevHookGen != "" && agentWitness != nil && agentWitness.Source == proto.AgentWitnessSourceHook &&
			agentWitness.MarkerGen == prevHookGen && s.isSupersededMarkerGen(fact.paneID, prevHookGen) {
			if kind := detectAgentKindFromCommand(fact.command); kind != "" {
				agentOcc = &proto.AgentOccupant{
					Kind:     kind,
					State:    proto.AgentStateUnknown,
					Presence: proto.AgentPresenceDetected,
				}
			} else {
				agentOcc = nil
			}
			agentWitness = &proto.AgentWitness{
				PaneID:   fact.paneID,
				Evidence: proto.AgentWitnessUnavailable,
			}
		}
		if !witnessV2 {
			agentOcc, agentWitness = stripAgentV2Fields(agentOcc, agentWitness, fact.command)
		}
		row := proto.Session{
			Authority:       a,
			Name:            d.Name,
			Width:           d.Width,
			Height:          d.Height,
			Attached:        d.Attached,
			Activity:        d.Activity,
			OutputActivity:  latestOutput(p[10]),
			PaneCommand:     fact.command,
			PanePath:        fact.path,
			PanePathLossy:   fact.pathLossy,
			AlternateScreen: p[7] == "1",
			Agent:           agentOcc,
		}
		if includeWitness {
			row.AgentWitness = agentWitness
		}
		if isEphemeral {
			if includeScope {
				row.WorkspaceScope = ephemeralScope
			}
			r.EphemeralSessions = append(r.EphemeralSessions, row)
			ephemeralCount++
			continue
		}
		if s.unified != nil {
			row.Unified = s.unified.projectSession(server.Label, d.ID, parseUnifiedSessionFacts(p[7], p[8], p[9]))
		}
		r.Sessions = append(r.Sessions, row)
		visible++
	}
	if s.unified != nil {
		r.UnifiedDev = s.unified.dashboardLaunch(server.Label, r.Sessions)
	}
	r.CanCreate = s.config.SessionCreate.AllowsServer(server.Label)
	r.CanCreateEphemeral = s.ephemeralEnabledForServer(server.Label)
	return r
}

// latestOutput returns the newest of a session's per-window output times. An
// absent or malformed time is unknown (0), never "active".
func latestOutput(windows string) int64 {
	var latest int64
	for _, field := range strings.Fields(windows) {
		activity, err := strconv.ParseInt(field, 10, 64)
		if err != nil {
			return 0
		}
		latest = max(latest, activity)
	}
	return latest
}

// parseUnifiedSessionFacts turns one inventory row's eligibility fields into
// facts for the unified projection. A malformed field marks the facts invalid
// so only that row's affordance fails closed, never the whole inventory.
func parseUnifiedSessionFacts(alternate, panes, windows string) unifiedSessionFacts {
	values := make([]int, 3)
	for i, field := range []string{alternate, panes, windows} {
		value, err := strconv.Atoi(field)
		if err != nil || value < 0 {
			return unifiedSessionFacts{}
		}
		values[i] = value
	}
	if values[0] > 1 || values[1] < 1 || values[2] < 1 {
		return unifiedSessionFacts{}
	}
	return unifiedSessionFacts{Alternate: values[0], Panes: values[1], Windows: values[2], Valid: true}
}

func (s *Server) configured(authority *proto.Authority) (config.TmuxServer, error) {
	if authority == nil || !authority.Valid() || authority.Realm != s.config.Realm || authority.UID != uint32(os.Getuid()) {
		return config.TmuxServer{}, errStaleTarget
	}
	for _, server := range s.config.Servers {
		if server.Label == authority.Server {
			kind, value, err := selectorIdentity(server)
			if err != nil || authority.SelectorKind != kind || authority.SelectorValue != value {
				return config.TmuxServer{}, errStaleTarget
			}
			return server, nil
		}
	}
	return config.TmuxServer{}, errStaleTarget
}

func (s *Server) history(writer *lockedWriter, ctrl proto.Control) {
	server, err := s.configured(ctrl.Authority)
	if err != nil {
		stale(writer)
		return
	}
	d, err := revalidate(s.config.Realm, server, *ctrl.Authority)
	if err != nil {
		stale(writer)
		return
	}
	s.historyValidated(writer, server, d, *ctrl.Authority)
}

func (s *Server) historyValidated(writer *lockedWriter, server config.TmuxServer, d sessionDetails, authority proto.Authority) {
	capture, err := guardedSnapshot(server, authority, d.PaneID, HistoryLineLimit)
	if err != nil {
		if errors.Is(err, errStaleTarget) {
			stale(writer)
			return
		}
		_ = writer.control(proto.Control{Type: "error", Code: "history_failed", Msg: err.Error()})
		return
	}
	text, truncated := boundHistory([]byte(capture.Output), HistoryLineLimit, HistoryByteLimit)
	truncated = truncated || capture.Truncated
	if writer.control(proto.Control{Type: "history_ok", Truncated: truncated, Alternate: capture.Alternate}) != nil {
		return
	}
	_ = writer.frame(proto.FrameData, text)
}

func effectiveSnapshotDepth(depth int) int {
	if depth <= 0 {
		return SnapshotDefaultDepth
	}
	if depth > SnapshotLineLimit {
		return SnapshotLineLimit
	}
	return depth
}

func (s *Server) snapshot(writer *lockedWriter, ctrl proto.Control) {
	server, err := s.configured(ctrl.Authority)
	if err != nil {
		stale(writer)
		return
	}
	d, err := revalidate(s.config.Realm, server, *ctrl.Authority)
	if err != nil {
		stale(writer)
		return
	}
	depth := effectiveSnapshotDepth(ctrl.Depth)
	capture, err := guardedSnapshot(server, *ctrl.Authority, d.PaneID, depth)
	if err != nil {
		if errors.Is(err, errStaleTarget) {
			stale(writer)
			return
		}
		_ = writer.control(proto.Control{Type: "error", Code: "snapshot_failed", Msg: err.Error()})
		return
	}
	data, bounded := boundHistory([]byte(capture.Output), depth+capture.Height, SnapshotByteLimit)
	historyRows := returnedHistoryRows(data, capture.Height, depth)
	truncated := bounded || capture.Truncated || capture.HistorySize > depth
	meta := proto.Control{
		Type:        "snapshot_ok",
		Truncated:   truncated,
		Alternate:   capture.Alternate,
		Width:       capture.Width,
		Height:      capture.Height,
		Pane:        capture.PaneID,
		FrozenAt:    time.Now().UnixMilli(),
		Depth:       depth,
		HistoryRows: &historyRows,
		PaneCommand: capture.PaneCommand,
	}
	if ctrl.Mode == proto.BrokerCapabilitySnapshotFacts {
		meta.PanePath = capture.PanePath
	}
	if writer.control(meta) != nil || writeDataChunks(writer, data) != nil {
		return
	}
	_ = writer.control(proto.Control{Type: "snapshot_end"})
}

func (s *Server) verifyAgentPaneOccupancy(
	server config.TmuxServer,
	want proto.Authority,
	paneID string,
	expectGen string,
	expectKind string,
	expectID string,
	allowProcessWitness bool,
) (string, string, error) {
	if !proto.ValidAgentPaneID(paneID) || !proto.ValidAgentGen(expectGen) || !proto.ValidAgentKind(expectKind) || !proto.ValidAgentID(expectID) {
		return "evidence_incomplete", "", errors.New("incomplete conversation expectations")
	}
	if s.isSupersededMarkerGen(paneID, expectGen) {
		return "conversation_changed", "", errors.New("agent marker generation was superseded")
	}
	nonce, err := invocationSentinel("AGSNAP")
	if err != nil {
		return "snapshot_failed", "", err
	}
	colSent := nonce + "C"
	format := "#{session_id}" + colSent + "#{pane_id}" + colSent + "#{pane_pid}" + colSent + "#{pane_current_command}" + colSent + boundedAgentMarkerFormat + colSent + "#{=160:pane_title}"
	out, err := tmuxOutput(server, "list-panes", "-s", "-t", "="+want.SessionID, "-F", format)
	if err != nil {
		if errors.Is(err, errNoServer) {
			return "stale_target", "", errStaleTarget
		}
		return "snapshot_failed", "", err
	}
	found := false
	var panePID int
	var paneCmd, rawMarker, paneTitle string
	var titleLossy bool
	for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
		if line == "" {
			continue
		}
		parts := strings.SplitN(line, colSent, 6)
		if len(parts) < 5 || parts[0] != want.SessionID || parts[1] != paneID {
			continue
		}
		pid, perr := strconv.Atoi(parts[2])
		if perr != nil || pid <= 0 {
			return "evidence_incomplete", "", errors.New("invalid pane pid")
		}
		found = true
		panePID = pid
		paneCmd = sanitizePaneFact(parts[3], 64)
		rawMarker = parts[4]
		if len(parts) == 6 {
			paneTitle = sanitizePaneFact(parts[5], 160)
			titleLossy = paneTitle != parts[5] || len([]rune(parts[5])) >= 160
		}
		break
	}
	if !found {
		return "stale_target", "", errStaleTarget
	}
	discEnv := s.agentDiscoveryEnvFor(want.UID)
	occ, witness := resolveAgentOccupantWithWitness(
		context.Background(),
		procInspectorForEnv(discEnv),
		want.UID,
		paneID,
		panePID,
		paneCmd,
		rawMarker,
	)
	// Always reconcile live local foreground evidence for Claude/Antigravity
	// using the same provider-selection rule as inventory (live marker kind
	// first, then foreground command). Refuse guarded reads when required
	// reconciliation is inconclusive, and preserve unavailable evidence on
	// single-pane probes that cannot reconstruct a multi-pane Codex universe.
	canonExpect := proto.CanonicalAgentKind(expectKind)
	fgCmdKind := detectAgentKindFromCommand(paneCmd)
	reconcileKind := fgCmdKind
	hasLiveHook := occ != nil && occ.Presence == proto.AgentPresenceReported && witness != nil && witness.Evidence == proto.AgentWitnessCorroborated && witness.Source == proto.AgentWitnessSourceHook
	if hasLiveHook {
		reconcileKind = proto.CanonicalAgentKind(occ.Kind)
		if fgCmdKind != "" && fgCmdKind != reconcileKind {
			return "evidence_incomplete", "", errors.New("different foreground agent provider occupies pane")
		}
	}
	// Targeted probe for an inactive inferred Codex visit: check whether the
	// exact witnessed (PID, Start) process has definitively exited without ever
	// attempting single-pane Codex thread inference.
	if allowProcessWitness && canonExpect == "codex" && (!hasLiveHook || proto.CanonicalAgentKind(occ.Kind) != "codex") {
		if _, _, synthetic := parseSyntheticProcGen(expectGen); synthetic {
			pCtx, cancel := context.WithTimeout(context.Background(), codexDaemonBudget+100*time.Millisecond)
			outcome := probeInferredCodexProcess(pCtx, s.agentDiscoveryEnvFor(want.UID), expectGen)
			cancel()
			if outcome == discoveryNotPresent {
				return "conversation_changed", "", errors.New("inferred codex process exited")
			}
			return "evidence_incomplete", "", errors.New("inferred codex occupancy reconciliation unavailable")
		}
	}
	needsHookReconcile := hasLiveHook && (reconcileKind == "claude" || reconcileKind == "antigravity" || reconcileKind == "codex")
	if needsHookReconcile {
		pCtx, cancel := context.WithTimeout(context.Background(), codexDaemonBudget+100*time.Millisecond)
		disc, outcome := reconcileHookedAgentPane(pCtx, s.agentDiscoveryEnvFor(want.UID), paneID, panePID, reconcileKind, witness.ProcessPID, witness.ProcessStart)
		cancel()
		switch outcome {
		case discoveryMatched:
			prevHookGen := witness.MarkerGen
			occ, witness = applyDiscoveredAgent(paneID, occ, witness, disc)
			if prevHookGen != "" && (witness == nil || witness.MarkerGen != prevHookGen) {
				s.recordSupersededMarkerGen(paneID, prevHookGen)
			}
		case discoveryUnavailable:
			return "evidence_incomplete", "", errors.New("agent occupancy reconciliation unavailable")
		}
	} else if !hasLiveHook && (allowProcessWitness || canonExpect == "claude" || canonExpect == "antigravity") {
		targetKind := reconcileKind
		if targetKind == "" {
			targetKind = canonExpect
		}
		pCtx, cancel := context.WithTimeout(context.Background(), codexDaemonBudget+100*time.Millisecond)
		disc, outcome := discoverSinglePaneAgent(pCtx, s.agentDiscoveryEnvFor(want.UID), paneID, panePID, targetKind, paneTitle, titleLossy)
		cancel()
		switch outcome {
		case discoveryMatched:
			occ, witness = applyDiscoveredAgent(paneID, occ, witness, disc)
		case discoveryUnavailable:
			if allowProcessWitness {
				return "evidence_incomplete", "", errors.New("agent occupancy reconciliation unavailable")
			}
		}
	}
	if hasLiveHook && witness != nil && witness.Source == proto.AgentWitnessSourceHook && s.isSupersededMarkerGen(paneID, witness.MarkerGen) {
		return "conversation_changed", "", errors.New("agent marker generation was superseded")
	}
	if witness != nil && witness.Evidence == proto.AgentWitnessUnavailable {
		return "evidence_incomplete", "", errors.New("agent occupancy evidence unavailable")
	}
	if occ == nil || occ.Presence != proto.AgentPresenceReported {
		return "conversation_changed", "", errors.New("agent no longer occupies pane")
	}
	if proto.CanonicalAgentKind(occ.Kind) != canonExpect {
		return "conversation_changed", "", errors.New("agent provider changed")
	}
	if occ.ID != expectID {
		return "conversation_changed", "", errors.New("agent conversation id changed")
	}
	if witness == nil || witness.MarkerGen == "" {
		return "conversation_changed", "", errors.New("agent marker generation changed")
	}
	if witness.MarkerGen != expectGen {
		// Preserve live same-process upgrade from a process/inferred witness
		// ("proc-<pid>-<start>") to a corroborated hook marker on the exact
		// same live (PID, ProcessStart) and conversation during targeted probes
		// on inactive panes (mirroring agent_registry_store's in-place upgrade).
		upgradedSameProc := false
		if allowProcessWitness && witness.Source == proto.AgentWitnessSourceHook {
			if expPID, expStart, synthetic := parseSyntheticProcGen(expectGen); synthetic &&
				witness.ProcessPID == expPID && witness.ProcessStart == expStart {
				upgradedSameProc = true
			}
		}
		if !upgradedSameProc {
			return "conversation_changed", "", errors.New("agent marker generation changed")
		}
	}
	if !allowProcessWitness && !witness.ReadEligible {
		return "evidence_incomplete", "", errors.New("guarded snapshot requires hook-fenced marker witness")
	}
	return "", rawMarker, nil
}

// agentProbe verifies whether a specific pane (active or background) still
// carries the corroborated agent conversation without capturing pane output.
func (s *Server) agentProbe(writer *lockedWriter, ctrl proto.Control) {
	server, err := s.configured(ctrl.Authority)
	if err != nil {
		stale(writer)
		return
	}
	if _, err := revalidate(s.config.Realm, server, *ctrl.Authority); err != nil {
		stale(writer)
		return
	}
	code, _, verr := s.verifyAgentPaneOccupancy(server, *ctrl.Authority, ctrl.Pane, ctrl.AgentGen, ctrl.AgentKind, ctrl.AgentID, true)
	switch code {
	case "":
		_ = writer.control(proto.Control{Type: proto.ControlAgentProbeOK, Mode: proto.AgentWitnessCorroborated})
	case "conversation_changed", "stale_target":
		_ = writer.control(proto.Control{Type: proto.ControlAgentProbeOK, Mode: proto.AgentWitnessAbsent})
	case "evidence_incomplete":
		_ = writer.control(proto.Control{Type: proto.ControlAgentProbeOK, Mode: proto.AgentWitnessUnavailable})
	default:
		_ = writer.control(proto.Control{Type: "error", Code: code, Msg: verr.Error()})
	}
}

// agentSnapshot performs a conversation-guarded read-only pane snapshot:
// validates terminal incarnation, corroborated live process occupancy, AND
// exact pre/post @persea_agent marker equality inside tmux's atomic command
// queue so mid-capture conversation swaps never leak successor output.
func (s *Server) agentSnapshot(writer *lockedWriter, ctrl proto.Control) {
	server, err := s.configured(ctrl.Authority)
	if err != nil {
		stale(writer)
		return
	}
	if _, err := revalidate(s.config.Realm, server, *ctrl.Authority); err != nil {
		stale(writer)
		return
	}
	code, rawMarker, verr := s.verifyAgentPaneOccupancy(server, *ctrl.Authority, ctrl.Pane, ctrl.AgentGen, ctrl.AgentKind, ctrl.AgentID, false)
	if code != "" {
		if code == "stale_target" {
			stale(writer)
			return
		}
		_ = writer.control(proto.Control{Type: "error", Code: code, Msg: verr.Error()})
		return
	}
	depth := effectiveSnapshotDepth(ctrl.Depth)
	capture, err := guardedAgentSnapshot(server, *ctrl.Authority, ctrl.Pane, rawMarker, depth)
	if err != nil {
		if errors.Is(err, errStaleTarget) {
			stale(writer)
			return
		}
		if errors.Is(err, errConversationChanged) {
			_ = writer.control(proto.Control{Type: "error", Code: "conversation_changed", Msg: err.Error()})
			return
		}
		_ = writer.control(proto.Control{Type: "error", Code: "snapshot_failed", Msg: err.Error()})
		return
	}
	if code, _, verr := s.verifyAgentPaneOccupancy(server, *ctrl.Authority, ctrl.Pane, ctrl.AgentGen, ctrl.AgentKind, ctrl.AgentID, false); code != "" {
		if code == "stale_target" {
			stale(writer)
			return
		}
		_ = writer.control(proto.Control{Type: "error", Code: code, Msg: verr.Error()})
		return
	}
	data, bounded := boundHistory([]byte(capture.Output), depth+capture.Height, SnapshotByteLimit)
	historyRows := returnedHistoryRows(data, capture.Height, depth)
	truncated := bounded || capture.Truncated || capture.HistorySize > depth
	meta := proto.Control{
		Type:        "snapshot_ok",
		Truncated:   truncated,
		Alternate:   capture.Alternate,
		Width:       capture.Width,
		Height:      capture.Height,
		Pane:        capture.PaneID,
		FrozenAt:    time.Now().UnixMilli(),
		Depth:       depth,
		HistoryRows: &historyRows,
		PaneCommand: capture.PaneCommand,
	}
	if ctrl.Mode == proto.BrokerCapabilitySnapshotFacts {
		meta.PanePath = capture.PanePath
	}
	if writer.control(meta) != nil || writeDataChunks(writer, data) != nil {
		return
	}
	_ = writer.control(proto.Control{Type: "snapshot_end"})
}

func returnedHistoryRows(data []byte, height, depth int) int {
	rows := bytes.Count(data, []byte{'\n'})
	if len(data) > 0 && data[len(data)-1] != '\n' {
		rows++
	}
	rows -= height
	if rows < 0 {
		return 0
	}
	if rows > depth {
		return depth
	}
	return rows
}

func writeDataChunks(writer *lockedWriter, data []byte) error {
	for len(data) > 0 {
		n := len(data)
		if n > proto.MaxData {
			n = proto.MaxData
			if i := bytes.LastIndexByte(data[:n], '\n'); i >= 0 {
				n = i + 1
			}
		}
		if err := writer.frame(proto.FrameData, data[:n]); err != nil {
			return err
		}
		data = data[n:]
	}
	return nil
}

func boundHistory(in []byte, lineCap, byteCap int) ([]byte, bool) {
	truncated := false
	lines := bytes.Split(in, []byte("\n"))
	if len(lines) > lineCap+1 {
		lines = lines[len(lines)-(lineCap+1):]
		in = bytes.Join(lines, []byte("\n"))
		truncated = true
	}
	if len(in) > byteCap {
		in = in[len(in)-byteCap:]
		if i := bytes.IndexByte(in, '\n'); i >= 0 {
			in = in[i+1:]
		}
		truncated = true
	}
	return in, truncated
}

func stale(w *lockedWriter) {
	_ = w.control(proto.Control{Type: "error", Code: "stale_target", Msg: "snapshot target is stale"})
}

func refitRefusalCode(err error) string {
	switch {
	case errors.Is(err, ErrUnifiedRefitMalformed):
		return "bad_refit"
	case errors.Is(err, ErrUnifiedRefitStale):
		return "stale_target"
	case errors.Is(err, ErrUnifiedRotateInProgress):
		return "refit_in_progress"
	case errors.Is(err, ErrUnifiedRotateSlotsExhausted):
		return "slots_exhausted"
	case errors.Is(err, ErrUnifiedRefitFatal):
		return "refit_faulted"
	default:
		return "refit_failed"
	}
}

func logRefitFailure(authority *proto.Authority, stage proto.RefitFailureStage, class proto.RefitFailureClass) {
	realm, server, session := "", "", ""
	if authority != nil {
		realm, server, session = authority.Realm, authority.Server, authority.SessionID
	}
	brokerLogf("component=broker event=refit_failure code=%q stage=%q class=%q realm=%q server=%q session=%q", "refit_faulted", stage, class, realm, server, session)
}

func logRefitFailureMetadataViolation(authority *proto.Authority) {
	realm, server, session := "", "", ""
	if authority != nil {
		realm, server, session = authority.Realm, authority.Server, authority.SessionID
	}
	brokerLogf("component=broker event=refit_failure_metadata_invalid realm=%q server=%q session=%q", realm, server, session)
}

// refit revalidates the exact broker authority immediately before handing the
// operation to the observer-unit owner. Width never travels on the attachment
// protocol and no session name is accepted as authority.
func (s *Server) refit(writer *lockedWriter, ctrl proto.Control) {
	refuse := func(code string, failures ...error) {
		response := proto.Control{Type: "refit_refused", Code: code, ID: ctrl.ID}
		if code == "refit_faulted" {
			if len(failures) == 1 {
				if stage, class, ok := refitFailureMetadata(failures[0]); ok {
					response.RefitStage, response.RefitClass = stage, class
					logRefitFailure(ctrl.Authority, stage, class)
					_ = writer.control(response)
					return
				}
			}
			// A post-PONR fatal without one closed pair is an internal protocol
			// violation. Never emit an untyped refit_faulted response: downgrade
			// only the wire code to the generic fail-closed refusal and log no
			// arbitrary error text.
			response.Code = "refit_failed"
			logRefitFailureMetadataViolation(ctrl.Authority)
		}
		_ = writer.control(response)
	}
	// Rows are optional (0 keeps the predecessor's); when given they obey the
	// same closed row policy as the live rows-only Fit.
	if s.unified == nil || ctrl.Authority == nil || !validRefitGeometry(ctrl.Cols, ctrl.Rows) || !validRefitOperation(ctrl.ID) {
		refuse("bad_refit")
		return
	}
	server, err := s.configured(ctrl.Authority)
	if err != nil || !s.unified.forServer(server.Label) {
		refuse("not_permitted")
		return
	}
	if result, found := s.unified.settledRefitOperationGeometry(*ctrl.Authority, ctrl.Cols, ctrl.Rows, ctrl.ID); found {
		if result.err != nil {
			refuse(refitRefusalCode(result.err), result.err)
			return
		}
		_ = writer.control(proto.Control{Type: "refit_ok", ID: ctrl.ID, Cols: ctrl.Cols, Rows: result.rows, SessionID: ctrl.Authority.SessionID, Successor: result.successorSource})
		return
	}
	details, err := revalidate(s.config.Realm, server, *ctrl.Authority)
	if err != nil || details.ID != ctrl.Authority.SessionID || !s.unified.allows(server.Label, details.ID, details.Name) {
		refuse("stale_target")
		return
	}
	source, err := buildSourceWitness(context.Background(), server, ctrl.Authority.BootID, details.ID)
	if err != nil || source.PaneID != details.PaneID || source.Server.PID != ctrl.Authority.ServerPID || source.Server.StartTime != ctrl.Authority.ServerStart {
		refuse("stale_target")
		return
	}
	successor, rows, err := s.unified.refitSessionResultGeometry(context.Background(), *ctrl.Authority, source, ctrl.Cols, ctrl.Rows, ctrl.ID)
	if err != nil {
		refuse(refitRefusalCode(err), err)
		return
	}
	_ = writer.control(proto.Control{Type: "refit_ok", ID: ctrl.ID, Cols: ctrl.Cols, Rows: rows, SessionID: details.ID, Successor: successor})
}

func (s *Server) attach(conn net.Conn, writer *lockedWriter, ctrl proto.Control) {
	if ctrl.Engine != "unified-dev" {
		_ = writer.control(proto.Control{Type: "error", Code: "protocol"})
		return
	}
	if ctrl.Mode != "observe" && ctrl.Mode != "control" {
		logAttachment("bad_mode", ctrl.Authority, 0)
		_ = writer.control(proto.Control{Type: "error", Code: "bad_mode", Msg: "invalid attach mode"})
		return
	}
	server, err := s.configured(ctrl.Authority)
	if err != nil {
		logAttachment("stale_target", ctrl.Authority, 0)
		stale(writer)
		return
	}
	d, err := revalidate(s.config.Realm, server, *ctrl.Authority)
	if err != nil {
		logAttachment("stale_target", ctrl.Authority, 0)
		stale(writer)
		return
	}
	if ctrl.Engine == "unified-dev" {
		if s.unified != nil && s.unified.isRecovering(server.Label, d.ID) {
			_ = writer.control(proto.Control{Type: "error", Code: string(proto.SubscriberClosedGenerationRecovering), Msg: "unified terminal generation is recovering"})
			return
		}
		if s.unified == nil || !s.unified.allows(server.Label, d.ID, d.Name) {
			_ = writer.control(proto.Control{Type: "error", Code: "unified_unavailable", Msg: "unified terminal is unavailable for this target"})
			return
		}
	}
	s.attachValidated(conn, writer, server, d, ctrl)
}

func (s *Server) attachValidated(conn net.Conn, writer *lockedWriter, server config.TmuxServer, d sessionDetails, ctrl proto.Control) {
	if ctrl.Engine != "unified-dev" {
		_ = writer.control(proto.Control{Type: "error", Code: "protocol"})
		return
	}
	if s.unified == nil {
		_ = writer.control(proto.Control{Type: "error", Code: "unified_unavailable"})
		return
	}
	if ctrl.HistoryLimit == nil || !terminal.ValidHistoryRows(*ctrl.HistoryLimit) {
		_ = writer.control(proto.Control{Type: "error", Code: "bad_history", Msg: "invalid history limit"})
		return
	}
	if s.ephemeral != nil && isEphemeralSessionName(d.Name) && ctrl.Authority != nil {
		releaseEphemeral := s.ephemeral.trackAttachment(server, *ctrl.Authority)
		defer releaseEphemeral()
	}
	var readerLease *recordingReaderLease
	epochOwnsReader := false
	if ctrl.Engine == "unified-dev" {
		var err error
		readerLease, err = s.unified.readers.acquireAttachment()
		if err != nil {
			_ = writer.control(proto.Control{Type: "error", Code: "unified_unavailable", Msg: err.Error()})
			return
		}
		defer func() {
			if !epochOwnsReader {
				readerLease.releaseSnapshot()
			}
			readerLease.detach()
			readerLease.done()
		}()
	}
	witness, err := buildSourceWitness(context.Background(), server, ctrl.Authority.BootID, d.ID)
	if err != nil || witness.PaneID != d.PaneID || witness.Server.PID != ctrl.Authority.ServerPID || witness.Server.StartTime != ctrl.Authority.ServerStart {
		logAttachment("stale_target", ctrl.Authority, 0)
		stale(writer)
		return
	}
	delayed := newDelayedPTY()
	delayed.lease = readerLease
	txn := &tmuxPinnedTransaction{server: server, bootID: ctrl.Authority.BootID, authority: *ctrl.Authority, pty: delayed, lease: readerLease, writerOwnsOutput: readerLease != nil}
	if ctrl.Engine == "unified-dev" && s.unified != nil && s.panes != nil {
		// The unified target issues its guarded resize on the observer's own
		// control connection. Nothing about the guard set moves with it.
		txn.issuer = &unifiedGeometryIssuer{provider: s.unified, registry: s.panes, session: d.ID}
		if hook := s.unified.resizeEdge; hook != nil {
			txn.resizeEdge = func(edge string) { hook(d.ID, edge) }
		}
	}
	source, err := terminal.NewPinnedSource(witness, txn, procProbe{})
	if err != nil {
		logAttachment("attach_failed", ctrl.Authority, 0)
		_ = writer.control(proto.Control{Type: "error", Code: "attach_failed"})
		return
	}
	epochID, err := randomEpoch()
	if err != nil {
		logAttachment("attach_failed", ctrl.Authority, 0)
		_ = writer.control(proto.Control{Type: "error", Code: "attach_failed"})
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var epoch *terminal.Epoch
	frameWriter := terminal.FrameWriter(&attachmentFrameWriter{wire: writer})
	var unifiedWriter *unifiedAttachmentFrameWriter
	if ctrl.Engine == "unified-dev" {
		unifiedWriter = &unifiedAttachmentFrameWriter{
			downstream: &attachmentFrameWriter{wire: writer}, provider: s.unified, session: d.ID, lease: readerLease, resume: ctrl.Resume,
			historyLimit: *ctrl.HistoryLimit, historyLimitSet: true,
			onInitialFailure: func(code string) { logAttachment(code, ctrl.Authority, epochID) },
			// A typed subscriber close ends the attachment from the tail
			// goroutine: the loop below is parked in ReadFrame, and closing the
			// connection is what returns it into the same teardown every
			// in-loop verdict takes (handleConn's own Close is then a no-op).
			end: func() { _ = conn.Close() },
		}
		frameWriter = unifiedWriter
	}
	var attachmentEffects terminal.AttachmentEffects
	if s.panes != nil {
		attachmentEffects = s.panes.attachmentEffects(server.Label, witness)
	}
	if readerLease != nil {
		attachmentEffects = &recordingAttachmentEffects{delegate: attachmentEffects, lease: readerLease}
	}
	inputs := newInputLedger()
	epochConfig := terminal.Config{
		QuietInterval: 500 * time.Millisecond, MaximumInterval: 2 * time.Second,
		CutTimeout: 10 * time.Second, Clock: terminal.RealClock{}, HistoryRows: *ctrl.HistoryLimit, HistoryRowsSet: true,
		InputSettled: func(id uint64, outcome terminal.InputOutcome) { inputs.settle(id, pumpInputResult(outcome)) },
	}
	if attachmentEffects == nil {
		epoch, err = terminal.NewEpoch(ctx, source, epochID, frameWriter, delayed, epochConfig)
	} else {
		epoch, err = terminal.NewEpochWithAttachmentEffects(ctx, source, epochID, frameWriter, delayed, epochConfig, attachmentEffects)
	}
	if err != nil {
		logAttachment("attach_failed", ctrl.Authority, epochID)
		_ = writer.control(proto.Control{Type: "error", Code: "attach_failed"})
		return
	}
	if unifiedWriter != nil {
		unifiedWriter.epoch = epoch
		epochOwnsReader = true
	}
	delayed.setConsumer(epoch.PTYBytes, func(e error) { _ = epoch.Fault(e) })
	peerDisconnected := false
	defer func() {
		if unifiedWriter != nil {
			unifiedWriter.stopOutput()
		}
		finalizeCtx, stop := context.WithTimeout(context.Background(), 3*time.Second)
		defer stop()
		if err := epoch.Finalize(finalizeCtx); err != nil {
			logAttachmentFinalize(err, unifiedWriter, ctrl.Authority, epochID, peerDisconnected)
		}
		cancel()
	}()
	if writer.control(proto.Control{Type: "attach_ok", Cols: witness.Columns, Rows: witness.Rows, InputMax: terminal.MaxInputBytes}) != nil {
		return
	}
	if err := conn.SetDeadline(time.Time{}); err != nil {
		return
	}
	go func() {
		if err := epoch.Start(ctx, terminal.CutInitial); err != nil {
			if unifiedWriter != nil {
				unifiedWriter.failBeforePrepare("attach_failed")
			} else {
				logAttachment("attach_failed", ctrl.Authority, epochID)
				_ = writer.control(proto.Control{Type: "error", Code: "attach_failed"})
			}
			_ = epoch.Fault(err)
			return
		}
	}()
	// Pongs and input results are written by their own goroutine. The output
	// writer can stay parked on a full socket for as long as the front door's
	// flow window is closed; a pong or result written from this loop would
	// wait behind it, and so would every input frame after it. One pending
	// pong answers every ping that arrives before it is written, and results
	// settled meanwhile are sent together, in frame order (see inputLedger).
	pongs := make(chan struct{}, 1)
	pongsDone := make(chan struct{})
	defer close(pongsDone)
	go inputs.report(pongs, pongsDone, writer.control, func() { _ = conn.Close() })
	var frame proto.Frame
	var typed terminal.Frame
	var ingressBytes int64
	releaseIngress := func() {
		frame, typed = proto.Frame{}, terminal.Frame{}
		readerLease.releaseTransport(ingressBytes)
		ingressBytes = 0
	}
	defer releaseIngress()
	var admitFrame func(proto.FrameType, uint32) error
	if readerLease != nil {
		admitFrame = func(_ proto.FrameType, bytes uint32) error {
			// Raw frame, decoder growth overlap, the bounded field index's raw
			// values, decoded strings/base64 and malformed-error formatting.
			cost := 8*unifiedjournal.AllocationCharge(int64(bytes)) + 64<<10
			if !readerLease.reserveTransport(cost) {
				return errRecordingReaders
			}
			ingressBytes = cost
			return nil
		}
	}
	for {
		releaseIngress()
		frame, err = proto.ReadFrameWithAdmission(conn, admitFrame)
		if err != nil {
			if isPeerDisconnectReadError(err) {
				peerDisconnected = true
			}
			return
		}
		if frame.Type == proto.FrameControl {
			m, e := proto.DecodeClientControl(frame.Payload)
			if e == nil && m.Type == "detach" {
				peerDisconnected = true
				_ = writer.control(proto.Control{Type: "exit", Reason: "detached"})
				return
			}
			if e == nil && m.Type == "ping" {
				select {
				case pongs <- struct{}{}:
				default:
				}
				continue
			}
			if e == nil && m.Type == "consumed" {
				if unifiedWriter != nil && !unifiedWriter.receipt(m.Frames) {
					logAttachment("protocol", ctrl.Authority, epochID)
					_ = writer.control(proto.Control{Type: "error", Code: "protocol", Msg: "consumption receipt out of range"})
					return
				}
				continue
			}
			if e == nil && m.Type == "resume_input" {
				if ctrl.Mode == "observe" {
					_ = writer.control(proto.Control{Type: "error", Code: "observe_mode", Msg: "control authority denied"})
					continue
				}
				resumed := unifiedWriter == nil || unifiedWriter.resumeInput()
				inputs.setResume(resumed)
				continue
			}
			_ = writer.control(proto.Control{Type: "error", Code: "protocol", Msg: "attachment frame required"})
			logAttachment("protocol", ctrl.Authority, epochID)
			return
		}
		if frame.Type != proto.FrameAttachment {
			logAttachment("protocol", ctrl.Authority, epochID)
			_ = writer.control(proto.Control{Type: "error", Code: "protocol", Msg: "attachment frame required"})
			return
		}
		typed, err = attachmentwire.Decode(frame.Payload, attachmentwire.BrowserToServer)
		if err != nil {
			logAttachment("bad_attachment", ctrl.Authority, epochID)
			_ = writer.control(proto.Control{Type: "error", Code: "bad_attachment"})
			return
		}
		if typed.Type == terminal.FrameInput {
			id, ok := inputs.receive()
			if !ok {
				// Results are not reaching the front door; a fatal control
				// would wait behind them. Closing is the verdict, and it
				// comes first: the output writer may be parked on this
				// connection, and teardown waits for it.
				logAttachment("input_backlog", ctrl.Authority, epochID)
				_ = conn.Close()
				return
			}
			typed.InputID = id
			if ctrl.Mode == "observe" {
				inputs.settle(id, inputRefused)
				continue
			}
		}
		if ctrl.Mode == "observe" && ((typed.Type == terminal.FrameModeRequest && typed.Mode == terminal.ModeControl) || typed.Type == terminal.FrameResize) {
			_ = writer.control(proto.Control{Type: "error", Code: "observe_mode", Msg: "control authority denied"})
			continue
		}
		if typed.Type == terminal.FrameResize {
			if ctrl.Engine == "unified-dev" {
				// The one deliberate post-birth geometry change this product allows:
				// an explicit vertical Fit, for the configured unified-dev target
				// only, from its current Control attachment. Rows come from the
				// browser; columns are derived from the exact pane witness and the
				// browser's value is only ever required to equal it, which is what
				// keeps the browser non-authoritative. Out-of-policy requests are
				// rejected, never clamped or rewritten.
				if unifiedWriter == nil || !terminal.ValidVerticalFit(typed.Columns, typed.Rows) {
					_ = writer.control(proto.Control{Type: "error", Code: "resize_rejected"})
					continue
				}
				// The exact pane witness is re-acquired for every request. Its
				// failure modes are verdicts on the attachment, never on the
				// request: a server that cannot be witnessed, a session or pane
				// that is no longer the one this attachment bound, a pane process
				// that was replaced, or a pane whose columns moved underneath us
				// (only rows ever change by this product's hand) all mean the
				// next cut's own exact-witness check would fail too. That is
				// fatal stale_target: the attachment closes and a reopen re-mints
				// against whatever tmux now holds. Reporting it as a refused Fit
				// would leave a dead attachment open behind a passing notice.
				current, witnessErr := buildSourceWitness(ctx, server, ctrl.Authority.BootID, d.ID)
				if witnessErr != nil || current.PaneID != witness.PaneID || current.SessionID != witness.SessionID ||
					current.Pane != witness.Pane || current.Columns != witness.Columns {
					logAttachment("stale_target", ctrl.Authority, epochID)
					brokerLogf("component=broker event=resize_stale_target realm=%q server=%q session=%q epoch=%d request=%dx%d witness_err=%v", ctrl.Authority.Realm, ctrl.Authority.Server, ctrl.Authority.SessionID, epochID, typed.Columns, typed.Rows, witnessErr)
					_ = writer.control(proto.Control{Type: "error", Code: "stale_target", Msg: "resize target is stale"})
					return
				}
				// Request policy: the browser's columns must equal the exact
				// pane's. A browser that disagrees with an unchanged pane is
				// asking for a geometry this product does not grant; that is one
				// request's outcome, and the attachment carries on.
				if current.Columns != typed.Columns {
					_ = writer.control(proto.Control{Type: "error", Code: "resize_rejected"})
					continue
				}
				if current.Rows == typed.Rows {
					continue
				}
			}
			var resizeFence *unifiedGeometryReadiness
			if unifiedWriter != nil {
				var fenceErr error
				resizeFence, fenceErr = unifiedWriter.beginResize()
				if fenceErr != nil {
					_ = writer.control(proto.Control{Type: "error", Code: "resize_failed"})
					continue
				}
			}
			resizeCtx, stop := context.WithTimeout(ctx, 30*time.Second)
			err := epoch.Resize(resizeCtx, typed)
			stop()
			if err != nil {
				if unifiedWriter != nil {
					// A live epoch proves a pre-issue refusal: no geometry was
					// published for this request. A fault must never release one.
					unifiedWriter.settleResize(resizeFence, epoch.Err())
				}
				if dead := epoch.Err(); dead != nil {
					// The epoch is gone. Either it was already gone and this
					// request is how we learned, or this request's transaction
					// failed AFTER its geometry command reached tmux — a witness
					// recheck, attachment PTY resize, or durable commit that did
					// not follow through — and the epoch faulted itself rather
					// than stay live under a geometry it can no longer vouch for.
					// Both end the attachment with the attachment's own verdict,
					// never with a code that names one request's outcome; the
					// reopen re-mints against whatever tmux actually holds.
					logAttachment("attachment_failed", ctrl.Authority, epochID)
					brokerLogf("component=broker event=resize_on_terminal_epoch realm=%q server=%q session=%q epoch=%d request=%dx%d err=%q", ctrl.Authority.Realm, ctrl.Authority.Server, ctrl.Authority.SessionID, epochID, typed.Columns, typed.Rows, dead.Error())
					_ = writer.control(proto.Control{Type: "error", Code: "attachment_failed"})
					return
				}
				// One request was refused before its geometry command was
				// issued — the source proved that with a typed refusal, and the
				// epoch stayed live on nothing less. tmux, the attachment and
				// the journal are exactly as they were: the outcome is reported
				// in-band and the operator may try again.
				brokerLogf("component=broker event=resize_failed realm=%q server=%q session=%q epoch=%d request=%dx%d err=%q", ctrl.Authority.Realm, ctrl.Authority.Server, ctrl.Authority.SessionID, epochID, typed.Columns, typed.Rows, err.Error())
				_ = writer.control(proto.Control{Type: "error", Code: "resize_failed"})
				continue
			}
			continue
		}
		if typed.Type == terminal.FrameHistory {
			err := epoch.RequestHistory(typed)
			if errors.Is(err, terminal.ErrStale) || errors.Is(err, terminal.ErrOutOfState) {
				continue
			}
			if err != nil {
				logAttachment("history_failed", ctrl.Authority, epochID)
				_ = writer.control(proto.Control{Type: "error", Code: "history_failed"})
				return
			}
			continue
		}
		if typed.Type == terminal.FrameInput && unifiedWriter != nil {
			accepted, paused := unifiedWriter.admitInput()
			if paused {
				brokerLogf("component=broker event=input_paused realm=%q server=%q session=%q epoch=%d", ctrl.Authority.Realm, ctrl.Authority.Server, ctrl.Authority.SessionID, epochID)
			}
			if !accepted {
				inputs.settle(typed.InputID, inputPaused)
				continue
			}
		}
		if err := epoch.HandleFrame(typed); err != nil {
			// ErrObserveOnly means "not right now", not "this attachment is
			// broken": an INPUT frame was refused because the protocol is
			// mid-cut or observe-only, and the epoch is not faulted by it. The
			// observe-mode branch above already treats exactly that condition as
			// a typed refusal, so treating it as fatal here was an inconsistency
			// — and a costly one, because a keystroke landing inside the
			// millisecond CutResize window took the whole attachment down with
			// it. The frame is refused and dropped; it is never queued,
			// replayed, or resent, and its result says so.
			if errors.Is(err, terminal.ErrObserveOnly) && typed.Type == terminal.FrameInput {
				inputs.settle(typed.InputID, inputRefused)
				continue
			}
			logAttachment("attachment_failed", ctrl.Authority, epochID)
			_ = writer.control(proto.Control{Type: "error", Code: "attachment_failed"})
			return
		}
	}
}

func attachHandshakeFailureCode(handshakeErr, revalidateErr error) string {
	if handshakeErr == nil {
		return ""
	}
	if revalidateErr != nil {
		return "stale_target"
	}
	return "attach_failed"
}

func readAttachHandshake(ptmx *os.File, staleSentinel string) ([]byte, bool, error) {
	if err := ptmx.SetReadDeadline(time.Now().Add(AttachSetupTimeout)); err != nil {
		return nil, false, err
	}
	defer ptmx.SetReadDeadline(time.Time{})
	buf := make([]byte, 0, 4096)
	tmp := make([]byte, 256)
	for len(buf) <= proto.MaxControl {
		n, err := ptmx.Read(tmp)
		if n > 0 {
			buf = append(buf, tmp[:n]...)
			if i := bytes.Index(buf, []byte(staleSentinel)); i >= 0 {
				end := i + len(staleSentinel)
				if end < len(buf) && buf[end] == '\r' {
					end++
				}
				if end < len(buf) && buf[end] == '\n' {
					end++
				}
				if len(bytes.TrimSpace(append(append([]byte(nil), buf[:i]...), buf[end:]...))) != 0 {
					return nil, false, fmt.Errorf("invalid stale attach handshake")
				}
				return nil, true, nil
			}
			if len(buf) > 0 && buf[0] != staleSentinel[0] {
				if buf[0] != 0x1b {
					return nil, false, fmt.Errorf("invalid tmux attach setup")
				}
				return append([]byte(nil), buf...), false, nil
			}
		}
		if err != nil {
			return nil, false, fmt.Errorf("tmux attach handshake: %w", err)
		}
	}
	return nil, false, fmt.Errorf("tmux attach handshake exceeds limit")
}

type readResult struct {
	frame proto.Frame
	err   error
}

func readClientFrames(r io.Reader, out chan<- readResult, stop <-chan struct{}) {
	for {
		f, e := proto.ReadFrame(r)
		select {
		case out <- readResult{f, e}:
		case <-stop:
			return
		}
		if e != nil {
			return
		}
	}
}

var errObserveMode = errors.New("input is disabled in observe mode")

func writeInput(mode string, w io.Writer, payload []byte) error {
	if mode == "observe" {
		return errObserveMode
	}
	if mode != "control" {
		return fmt.Errorf("invalid mode")
	}
	for len(payload) > 0 {
		n, err := w.Write(payload)
		if err != nil {
			return err
		}
		if n == 0 {
			return io.ErrShortWrite
		}
		payload = payload[n:]
	}
	return nil
}
