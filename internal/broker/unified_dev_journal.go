// Unified journal publication, subscriptions, and snapshot tails.
package broker

import (
	"errors"
	"math"
	"persea-terminal/internal/proto"
	"persea-terminal/internal/terminal"
	"persea-terminal/internal/unifiedjournal"
	"sync"
	"time"
)

type unifiedDevSubscriber struct {
	lease *recordingReaderLease
	// key is the exact generation this subscriber was registered on; a
	// catch-up read addresses that generation's journal and no other.
	key unifiedjournal.PaneKey
	// cursor is a sequence, not a byte offset. Geometry events carry no payload,
	// so consecutive ones share a byte offset and a byte cursor cannot order them.
	// While data is catching up, publication leaves cursor alone and the
	// consumer, not the queue, owns the position.
	cursor int64
	data   *recordingTailQueue
	done   chan struct{}
	once   sync.Once
	// closedReason is the typed outcome of the provider removing this
	// subscriber. It is written under subscriberMu strictly before data is
	// closed, so a consumer that has observed the close reads it without a
	// lock. It stays empty when the subscriber's own cancel closed data: that
	// is the attachment ending on its own terms, not a verdict on it.
	closedReason proto.SubscriberCloseReason
	// closedLimit names the bound behind a subscriber_lagged verdict, for the
	// operator log only. It is written with closedReason, under the same
	// ordering, and is empty for every other verdict.
	closedLimit recordingTailLimit
	// verdict is closed, after closedReason is written and strictly before
	// data is closed, when the provider removes this subscriber with a typed
	// reason. It is the one signal of that removal a consumer can observe
	// WITHOUT receiving from data — which is what the attachment's bounded
	// close path needs, because the consumer of data is the goroutine that
	// may be parked inside a downstream write to a peer that has stopped
	// reading. Nil on a subscriber that was never given one; such a
	// subscriber has no bounded path and only the tail's own close.
	verdict chan struct{}
}

// events signals that receive can proceed, including after tail closure.
func (subscriber *unifiedDevSubscriber) events() <-chan struct{} { return subscriber.data.wake }

// receive transfers one copied event to its consumer, which must call
// releaseEvent only after its final write/use returns. Removal drains queued
// events; it cannot settle an event already received by that consumer.
func (subscriber *unifiedDevSubscriber) receive() (unifiedjournal.Event, bool) {
	return subscriber.data.pop()
}

// verdictSignal is closed once the provider has removed this subscriber with
// a typed reason; closeReason is valid after it is observed. Nil (never ready)
// on a subscriber without one.
func (subscriber *unifiedDevSubscriber) verdictSignal() <-chan struct{} { return subscriber.verdict }

// closeTyped records the provider's verdict and publishes it: reason first,
// then the verdict signal, then the tail. Caller holds subscriberMu and has
// already removed the subscriber from the registry, so this runs at most once.
func (subscriber *unifiedDevSubscriber) closeTyped(reason proto.SubscriberCloseReason) {
	subscriber.closedReason = reason
	if subscriber.verdict != nil {
		close(subscriber.verdict)
	}
	subscriber.data.close()
	subscriber.drainClosed()
}

// closeReason is valid after receive reports closure or verdictSignal fires. Empty
// means the subscriber cancelled itself; anything else is the provider's typed
// verdict, which the attachment must carry to the browser as its close reason.
func (subscriber *unifiedDevSubscriber) closeReason() proto.SubscriberCloseReason {
	return subscriber.closedReason
}

// closeLimit is valid under the same rule as closeReason.
func (subscriber *unifiedDevSubscriber) closeLimit() recordingTailLimit {
	return subscriber.closedLimit
}

func (effects *UnifiedDevPaneEffects) WritePane(key unifiedjournal.PaneKey, payload []byte) error {
	return errors.New("unified feed range metadata is required")
}

func (effects *UnifiedDevPaneEffects) WritePaneRange(key unifiedjournal.PaneKey, payload []byte, start, end, sequence int64) error {
	if start < 0 || end < start || end-start != int64(len(payload)) || sequence < 1 {
		return errors.New("invalid unified feed range")
	}
	return effects.publishEvent(key, unifiedjournal.Event{
		Kind: unifiedjournal.RecordOutput, Sequence: sequence, Start: start, End: end, Payload: payload,
	})
}

// WritePaneGeometry delivers a committed geometry event on the same ordered
// stream as output, which is the only way a subscriber can see it in the
// position the journal committed it at.
func (effects *UnifiedDevPaneEffects) WritePaneGeometry(key unifiedjournal.PaneKey, event unifiedjournal.Event) error {
	if event.Kind != unifiedjournal.RecordGeometry || event.Sequence < 1 {
		return errors.New("invalid unified geometry event")
	}
	return effects.publishEvent(key, event)
}

// publishEvent fans one committed event out to every live subscriber. A
// subscriber that has already advanced past this sequence is skipped; one that
// is behind it has missed an event and is closed rather than fed a gap. A
// subscriber whose tail already owns its byte bound, or whose event the
// aggregate reader budget refuses, is behind its consumer rather than broken:
// publication stops copying to it and its consumer catches up from the journal,
// which already holds every event it skips. Publication never waits for a
// reader either way — it holds the realm-wide subscriber lock, so a single
// stalled reader must never hold back every other pane's live tail. A gap and
// the remaining refusals are one typed outcome, subscriber_lagged, delivered
// through closeLaggedSubscriberLocked: the attachment that owns the subscriber
// ends with that reason, the browser classifies it reconnectable, and the
// client is rebuilt from snapshot+tail.
func (effects *UnifiedDevPaneEffects) publishEvent(key unifiedjournal.PaneKey, event unifiedjournal.Event) error {
	effects.subscriberMu.Lock()
	defer effects.subscriberMu.Unlock()
	// Only admitted runtime generations call publishEvent. Record their last
	// publication under subscriberMu; rotation and unit reap remove the old
	// generation's entry while holding the same lock, so this remains bounded
	// without consulting provider authority on the dispatch hot path.
	if effects.publishedSequence == nil {
		effects.publishedSequence = make(map[unifiedjournal.PaneKey]int64)
	}
	if event.Sequence > effects.publishedSequence[key] {
		effects.publishedSequence[key] = event.Sequence
		effects.observeFrontierLocked(key, event.Sequence)
		effects.maybeScheduleCheckpointLocked(key, event)
	}
	for subscriber := range effects.subscribers[key] {
		if subscriber.data.isCatchingUp() {
			continue
		}
		if subscriber.cursor >= event.Sequence {
			continue
		}
		if subscriber.cursor != event.Sequence-1 {
			effects.closeLaggedSubscriberLocked(key, subscriber, tailLimitSequenceGap)
			continue
		}
		select {
		case <-subscriber.done:
			if effects.removeSubscriberLocked(key, subscriber) {
				subscriber.data.close()
				subscriber.drainClosed()
			}
			continue
		default:
		}
		switch limit := subscriber.lease.reserveTailEvent(recordingEventBytes(event)); limit {
		case "":
		case tailLimitQueueBytes, tailLimitReaderBytes:
			subscriber.data.enterCatchUp()
			continue
		default:
			effects.closeLaggedSubscriberLocked(key, subscriber, limit)
			continue
		}
		delivered := event
		if len(event.Payload) != 0 {
			delivered.Payload = make([]byte, len(event.Payload))
			copy(delivered.Payload, event.Payload)
		}
		subscriber.data.push(delivered)
		subscriber.cursor = event.Sequence
	}
	return nil
}

// closeLaggedSubscriberLocked evicts one subscriber with subscriber_lagged and
// records which bound refused it. Caller holds subscriberMu. The limit is
// written only while the subscriber is still registered, which is exactly
// when closeSubscriberLocked goes on to publish the verdict it belongs to.
func (effects *UnifiedDevPaneEffects) closeLaggedSubscriberLocked(key unifiedjournal.PaneKey, subscriber *unifiedDevSubscriber, limit recordingTailLimit) {
	if _, present := effects.subscribers[key][subscriber]; present {
		subscriber.closedLimit = limit
	}
	effects.closeSubscriberLocked(key, subscriber, proto.SubscriberClosedLagged)
}

// removeSubscriberLocked removes one subscriber without publishing a provider
// verdict. It is used only when the subscriber has already cancelled itself.
// Caller holds subscriberMu.
func (effects *UnifiedDevPaneEffects) removeSubscriberLocked(key unifiedjournal.PaneKey, subscriber *unifiedDevSubscriber) bool {
	bucket := effects.subscribers[key]
	if _, present := bucket[subscriber]; !present {
		return false
	}
	delete(bucket, subscriber)
	if len(bucket) == 0 {
		delete(effects.subscribers, key)
	}
	return true
}

// closeSubscriberLocked is the one way the provider removes a subscriber it
// did not merely see cancel itself. It records the typed reason and only then
// closes the tail, so the consumer that observes the close can read the reason
// without a lock and carry it to the browser. Caller holds subscriberMu. A
// subscriber that is no longer registered has already been closed by its own
// cancel and is left alone: the channel is closed at most once.
func (effects *UnifiedDevPaneEffects) closeSubscriberLocked(key unifiedjournal.PaneKey, subscriber *unifiedDevSubscriber, reason proto.SubscriberCloseReason) {
	if edge := effects.subscriberCloseEdge; edge != nil {
		edge(key, subscriber, reason)
	}
	if !effects.removeSubscriberLocked(key, subscriber) {
		return
	}
	if !proto.IsSubscriberCloseReason(reason) {
		// A reason outside the closed set would reach the browser as an
		// unknown code and dead-end there; never invent one at a call site.
		reason = proto.SubscriberClosedLagged
	}
	subscriber.closeTyped(reason)
}

// closeSubscribersLocked closes every present subscriber and unconditionally
// removes its bucket. The unconditional delete is load-bearing: cancellation
// may have emptied a bucket immediately before a fatal settlement. Caller
// holds subscriberMu.
func (effects *UnifiedDevPaneEffects) closeSubscribersLocked(key unifiedjournal.PaneKey, reason proto.SubscriberCloseReason) int {
	closed := 0
	for subscriber := range effects.subscribers[key] {
		effects.closeSubscriberLocked(key, subscriber, reason)
		closed++
	}
	delete(effects.subscribers, key)
	return closed
}

// closeSubscribers removes every subscriber of one pane key with one typed
// reason. This is the shape a deliberate, provider-initiated close takes —
// journal rotation closes a predecessor generation's subscribers with
// generation_rotated through exactly this call — and returns how many
// subscribers it ended.
func (effects *UnifiedDevPaneEffects) closeSubscribers(key unifiedjournal.PaneKey, reason proto.SubscriberCloseReason) int {
	effects.subscriberMu.Lock()
	defer effects.subscriberMu.Unlock()
	return effects.closeSubscribersLocked(key, reason)
}

// openSnapshotTail returns the committed event projection and a live tail of the
// same representation. Snapshot and tail cannot drift, because they are the same
// events read at one instant under one lock.
//
// The returned tail is the subscriber itself: receive reports closure when
// either side removes it, and closeReason() then tells the consumer whether
// that was its own cancel (empty) or the provider's typed verdict, which the
// attachment must end with.
func (effects *UnifiedDevPaneEffects) openSnapshotTail(sessionID string) ([]unifiedjournal.Event, unifiedjournal.Geometry, *unifiedDevSubscriber, func(), error) {
	return effects.openSnapshotTailWithLease(sessionID, nil, false)
}

// openSnapshotTailWithLease is openSnapshotTail on an attachment's lease.
// catchUp registers the tail already catching up: publication copies nothing
// while the consumer writes the snapshot, and the consumer then reads what
// arrived meanwhile from the journal before it joins the live queue.
func (effects *UnifiedDevPaneEffects) openSnapshotTailWithLease(sessionID string, attachment *recordingReaderLease, catchUp bool) ([]unifiedjournal.Event, unifiedjournal.Geometry, *unifiedDevSubscriber, func(), error) {
	opening, err := effects.openStream(sessionID, attachment, catchUp, nil)
	return opening.events, opening.initial, opening.tail, opening.cancel, err
}

// unifiedOpening is where an attachment's output starts.
type unifiedOpening struct {
	// events is the committed stream after from, which the attachment
	// replays: the whole stream, or only what a resuming page missed.
	events []unifiedjournal.Event
	from   unifiedjournal.CommittedCursor
	// initial is the geometry in force at from: the generation's birth
	// geometry, or the geometry at the resume position.
	initial unifiedjournal.Geometry
	// stream names the generation's committed stream; empty when a page
	// cannot resume from it.
	stream string
	// resumed: from is the page's resume position, and the page keeps what it
	// shows.
	resumed bool
	// admissionTarget is non-zero when a large admission snapshot was capped
	// to an initial bounded prefix; FrameCommit streams up to this sequence in
	// bounded catch-up rounds before releasing MODE.
	admissionTarget int64
	// checkpoint is an optional in-generation compacted screen+scrollback
	// snapshot replacing all committed records up through checkpointAt. When
	// non-empty, initial is the geometry at checkpointAt, from equals
	// checkpointAt, and events holds only the delta committed after it.
	checkpoint   []byte
	checkpointAt unifiedjournal.CommittedCursor
	tail         *unifiedDevSubscriber
	cancel       func()
}

// openStream reads an attachment's snapshot and registers its tail. A resume
// that names the active generation's stream and a position in it reads only
// the committed suffix after that position; the attachment then admits it
// exactly as a whole snapshot, so its COMMIT still ends the catch-up. Anything
// else reads the whole snapshot.
func (effects *UnifiedDevPaneEffects) openStream(sessionID string, attachment *recordingReaderLease, catchUp bool, resume *proto.Resume) (unifiedOpening, error) {
	return effects.openStreamWithHistory(sessionID, attachment, catchUp, resume, -1)
}

func (effects *UnifiedDevPaneEffects) openStreamWithHistory(sessionID string, attachment *recordingReaderLease, catchUp bool, resume *proto.Resume, historyLimit int) (unifiedOpening, error) {
	releaseAttempt := func(lease *recordingReaderLease) {
		lease.releaseSnapshot()
		if attachment == nil {
			lease.detach()
		}
	}
	// Storage reads deliberately run without subscriberMu. journalMu remains
	// held through final registration, so every commit is either in the snapshot
	// or reaches the registered tail. The final section re-resolves active and
	// compares the publication head while every publisher and rotation swap is
	// excluded; a winner in either race retries instead of registering a gap.
	const registrationAttempts = 128
	for attempt := 0; attempt < registrationAttempts; attempt++ {
		effects.subscriberMu.Lock()
		effects.mu.Lock()
		key, ok := effects.active[sessionID]
		effects.mu.Unlock()
		effects.subscriberMu.Unlock()
		if !ok {
			return unifiedOpening{}, errors.New("unified target is not journal-ready")
		}
		if !effects.recordingReady(key) {
			// The active generation can swap between lookup and receipt check.
			// Retry against its successor instead of reporting a transient gap.
			effects.mu.Lock()
			current, present := effects.active[sessionID]
			effects.mu.Unlock()
			if present && current != key {
				continue
			}
			return unifiedOpening{}, errRecordingInitial
		}

		if edge := effects.snapshotReadEdge; edge != nil {
			edge()
		}
		effects.journalMu.Lock()
		var events []unifiedjournal.Event
		var lease *recordingReaderLease
		var initial unifiedjournal.Geometry
		var from unifiedjournal.CommittedCursor
		var stream string
		var err error
		var admissionTarget int64
		var checkpoint []byte
		var checkpointAt unifiedjournal.CommittedCursor
		resumed := false
		useCheckpoint := false
		if !effects.realm.UnifiedEligible(key) {
			err = unifiedjournal.ErrInvalidated
		} else if stream, err = effects.realm.Stream(key); err == nil {
			committedSeq := effects.realm.CommittedSequence(key)
			if resume != nil && stream != "" && resume.Stream == stream {
				position := unifiedjournal.CommittedCursor{Sequence: resume.Sequence, Offset: resume.Offset}
				if effects.realm.ValidCursor(key, position) == nil {
					from, resumed = position, true
				}
			}
			var bytes int64
			var streamedAdmission bool
			if resumed {
				bytes, _, err = effects.realm.SuffixAllocation(key, from, math.MaxInt64)
				streamedAdmission = err == nil && catchUp && bytes > recordingAdmissionReadBytes
				if streamedAdmission {
					bytes, _, err = effects.realm.SuffixAllocation(key, from, recordingAdmissionReadBytes)
				}
			} else {
				var fullBytes int64
				fullBytes, _, err = effects.realm.SnapshotAllocation(key)
				if err == nil {
					if cp := effects.checkpoints[key]; cp != nil && fullBytes >= effects.effectiveCheckpointMinBytes() && cp.sequence > 0 && cp.sequence <= committedSeq && cp.coversHistory(historyLimit) {
						cpCursor := unifiedjournal.CommittedCursor{Sequence: cp.sequence, Offset: cp.offset}
						if effects.realm.ValidCursor(key, cpCursor) == nil {
							if deltaFullBytes, _, deltaErr := effects.realm.SuffixAllocation(key, cpCursor, math.MaxInt64); deltaErr == nil {
								cpEst := unifiedjournal.AllocationCharge(cp.estimatedSynthesizedBytes(historyLimit))
								deltaCharge := deltaFullBytes
								cpStreamed := false
								var deltaChargeErr error
								if catchUp && deltaFullBytes > recordingAdmissionReadBytes {
									cpStreamed = true
									deltaCharge, _, deltaChargeErr = effects.realm.SuffixAllocation(key, cpCursor, recordingAdmissionReadBytes)
								}
								if deltaChargeErr == nil && (cpEst+deltaFullBytes < fullBytes || cp.trimsHistory(historyLimit)) {
									// Reserve synthesis + delta memory BEFORE allocating
									// synthesized checkpoint bytes; on budget refusal, fall
									// back cleanly to bounded raw replay.
									reserveBytes := cpEst + deltaCharge
									var cpLease *recordingReaderLease
									var reserveErr error
									if attachment == nil {
										cpLease, reserveErr = effects.readers.acquire(reserveBytes)
									} else {
										cpLease = attachment
										reserveErr = cpLease.reserveSnapshot(reserveBytes)
									}
									if reserveErr == nil {
										cpBytes, trimmed, synthErr := cp.synthesize(historyLimit)
										cpActual := unifiedjournal.AllocationCharge(int64(len(cpBytes)))
										if synthErr == nil && !trimmed && len(cpBytes) > 0 && (cpActual+deltaFullBytes < fullBytes || cp.trimsHistory(historyLimit)) {
											useCheckpoint = true
											checkpoint = cpBytes
											checkpointAt = cpCursor
											from = cpCursor
											initial = cp.geometry
											streamedAdmission = cpStreamed
											lease = cpLease
										} else {
											releaseAttempt(cpLease)
										}
									}
								}
							}
						}
					}
				}
				if err == nil && !useCheckpoint {
					bytes = fullBytes
					streamedAdmission = catchUp && bytes > recordingAdmissionReadBytes
					if streamedAdmission {
						bytes, _, err = effects.realm.SuffixAllocation(key, from, recordingAdmissionReadBytes)
					}
				}
			}
			if err == nil && !useCheckpoint {
				if attachment == nil {
					lease, err = effects.readers.acquire(bytes)
				} else {
					lease = attachment
					err = lease.reserveSnapshot(bytes)
				}
			}
			if err == nil {
				switch {
				case useCheckpoint:
					readLimit := int64(math.MaxInt64)
					if streamedAdmission {
						readLimit = recordingAdmissionReadBytes
					}
					events, err = effects.realm.ReadCommittedEventsAfter(key, from, readLimit)
					if err == nil && streamedAdmission {
						admissionTarget = committedSeq
					}
				case streamedAdmission:
					events, err = effects.realm.ReadCommittedEventsAfter(key, from, recordingAdmissionReadBytes)
					if err == nil {
						if resumed {
							initial, err = effects.realm.GeometryAt(key, from.Sequence)
						} else {
							initial, err = effects.realm.InitialGeometry(key)
						}
					}
					if err == nil {
						admissionTarget = committedSeq
					}
				case resumed:
					events, err = effects.realm.ReadCommittedEventsAfter(key, from, math.MaxInt64)
					if err == nil {
						initial, err = effects.realm.GeometryAt(key, from.Sequence)
					}
				default:
					events, err = effects.realm.ReadCommittedEvents(key)
					if err == nil {
						initial, err = effects.realm.InitialGeometry(key)
					}
				}
			}
		}
		cursor := from.Sequence
		if len(events) != 0 {
			cursor = events[len(events)-1].Sequence
		}
		frontier := cursor
		if admissionTarget > frontier {
			frontier = admissionTarget
		}
		if edge := effects.snapshotRegisterEdge; edge != nil {
			edge()
		}

		effects.subscriberMu.Lock()
		effects.mu.Lock()
		activeKey, active := effects.active[sessionID]
		rotatingOld := effects.rotation != nil && effects.rotation.session == sessionID && effects.rotation.oldKey == key
		effects.mu.Unlock()
		if err != nil {
			releaseAttempt(lease)
			effects.subscriberMu.Unlock()
			effects.journalMu.Unlock()
			if active && (activeKey != key || rotatingOld) {
				time.Sleep(time.Millisecond)
				continue
			}
			return unifiedOpening{}, err
		}
		if !active {
			releaseAttempt(lease)
			effects.subscriberMu.Unlock()
			effects.journalMu.Unlock()
			return unifiedOpening{}, errors.New("unified target is not journal-ready")
		}
		// A snapshot must hold every published event, or the tail would miss
		// the gap.
		if activeKey != key || effects.publishedSequence[key] > frontier {
			releaseAttempt(lease)
			effects.subscriberMu.Unlock()
			effects.journalMu.Unlock()
			time.Sleep(time.Millisecond)
			continue
		}
		if !effects.recordingReady(key) {
			releaseAttempt(lease)
			effects.subscriberMu.Unlock()
			effects.journalMu.Unlock()
			if rotatingOld {
				time.Sleep(time.Millisecond)
				continue
			}
			return unifiedOpening{}, errRecordingInitial
		}
		subscriber := &unifiedDevSubscriber{lease: lease, key: key, cursor: cursor, data: newRecordingTailQueue(), done: make(chan struct{}), verdict: make(chan struct{})}
		subscriber.data.catchingUp = catchUp
		effects.trackFrontierLocked(key)
		if effects.subscribers[key] == nil {
			effects.subscribers[key] = make(map[*unifiedDevSubscriber]struct{})
		}
		effects.subscribers[key][subscriber] = struct{}{}
		effects.subscriberMu.Unlock()
		effects.journalMu.Unlock()
		cancel := func() {
			subscriber.once.Do(func() { close(subscriber.done) })
			effects.subscriberMu.Lock()
			if effects.removeSubscriberLocked(key, subscriber) {
				subscriber.data.close()
				subscriber.drainClosed()
			}
			subscriber.lease.detach()
			effects.subscriberMu.Unlock()
		}
		return unifiedOpening{
			events: events, from: from, initial: initial, stream: stream, resumed: resumed,
			admissionTarget: admissionTarget, checkpoint: checkpoint, checkpointAt: checkpointAt,
			tail: subscriber, cancel: cancel,
		}, nil
	}
	return unifiedOpening{}, errors.New("unified snapshot registration did not stabilize")
}

// readCatchUp is one catch-up round for a subscriber whose consumer has
// written everything through after. At the committed frontier it rejoins the
// live queue: under journalMu no commit can land and under subscriberMu no
// publication can run, so every later event is copied to it in order and
// every earlier one — including a commit whose publication is still pending —
// has already been read. Otherwise it returns the next bounded run of committed
// events, copied out of the journal after its charge was reserved on the
// subscriber's lease; the caller releases charge after its last write.
//
// A refusal ends the subscriber with a typed verdict, which the caller reads
// from the subscriber like any other: the aggregate budget refusing the copy
// is reader_bytes, and a journal that no longer serves this generation or
// cursor is catch_up_read. A subscriber already removed — cancelled, or closed
// by rotation — gets ErrClosed and keeps whatever verdict it already has.
func (effects *UnifiedDevPaneEffects) readCatchUp(subscriber *unifiedDevSubscriber, after unifiedjournal.CommittedCursor) (events []unifiedjournal.Event, charge int64, rejoined bool, err error) {
	return effects.readCatchUpBounded(subscriber, after, recordingCatchUpReadBytes)
}

func (effects *UnifiedDevPaneEffects) readCatchUpBounded(subscriber *unifiedDevSubscriber, after unifiedjournal.CommittedCursor, maxBytes int64) (events []unifiedjournal.Event, charge int64, rejoined bool, err error) {
	effects.journalMu.Lock()
	defer effects.journalMu.Unlock()
	key := subscriber.key
	registered := func() bool {
		_, present := effects.subscribers[key][subscriber]
		return present
	}
	if effects.realm.CommittedSequence(key) == after.Sequence {
		effects.subscriberMu.Lock()
		defer effects.subscriberMu.Unlock()
		if !registered() {
			return nil, 0, false, terminal.ErrClosed
		}
		subscriber.cursor = after.Sequence
		subscriber.data.leaveCatchUp()
		return nil, 0, true, nil
	}
	limit := tailLimitCatchUpRead
	charge, _, err = effects.realm.SuffixAllocation(key, after, maxBytes)
	if err == nil {
		if !subscriber.lease.reserveCatchUp(charge) {
			limit, err = tailLimitReaderBytes, errRecordingReaders
		} else if events, err = effects.realm.ReadCommittedEventsAfter(key, after, maxBytes); err != nil {
			subscriber.lease.releaseCatchUp(charge)
		}
	}
	if err == nil && len(events) == 0 {
		// A frontier behind the cursor is a journal that is not this
		// subscriber's history any more.
		subscriber.lease.releaseCatchUp(charge)
		err = unifiedjournal.ErrCursorMismatch
	}
	if err != nil {
		effects.subscriberMu.Lock()
		defer effects.subscriberMu.Unlock()
		if registered() {
			effects.closeLaggedSubscriberLocked(key, subscriber, limit)
		}
		return nil, 0, false, terminal.ErrClosed
	}
	return events, charge, false, nil
}
