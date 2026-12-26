package broker

import (
	"bytes"
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"persea-terminal/internal/config"
	"persea-terminal/internal/controlmode"
	"persea-terminal/internal/terminal"
	"persea-terminal/internal/unifiedjournal"
)

// unifiedDevObservationRecorder is a PaneObservationEffects double that records
// admissions and typed owner-gone observations so the unit-death protocol is
// observable without the full registry.
type unifiedDevObservationRecorder struct {
	inner       *paneRegistry
	mu          sync.Mutex
	admitted    []controlmode.PaneWitness
	disconnects []controlmode.PaneWitness
}

func (recorder *unifiedDevObservationRecorder) AdmitPane(witness controlmode.PaneWitness) error {
	recorder.mu.Lock()
	recorder.admitted = append(recorder.admitted, witness)
	recorder.mu.Unlock()
	return recorder.inner.AdmitPane(witness)
}

func (recorder *unifiedDevObservationRecorder) recordingRegistry() *paneRegistry {
	return recorder.inner
}
func (recorder *unifiedDevObservationRecorder) publishInitial(op *recordingInitialOperation) error {
	return recorder.inner.publishInitial(op)
}
func (recorder *unifiedDevObservationRecorder) beginInitial(kind recordingInitialKind, witness controlmode.PaneWitness, source terminal.SourceWitness, geometry unifiedjournal.Geometry, payload []byte) (*recordingInitialOperation, error) {
	return recorder.inner.beginInitial(kind, witness, source, geometry, payload)
}

func (recorder *unifiedDevObservationRecorder) ObservePane(observation controlmode.Observation) error {
	if observation.Kind != controlmode.ObservationOwnerGone {
		return recorder.inner.ObservePane(observation)
	}
	recorder.mu.Lock()
	recorder.disconnects = append(recorder.disconnects, observation.Witness)
	recorder.mu.Unlock()
	return recorder.inner.ObservePane(observation)
}

func (recorder *unifiedDevObservationRecorder) disconnectedSessions() []string {
	recorder.mu.Lock()
	defer recorder.mu.Unlock()
	sessions := make([]string, 0, len(recorder.disconnects))
	for _, witness := range recorder.disconnects {
		sessions = append(sessions, witness.Session.Session)
	}
	return sessions
}

func unifiedDevTestBirth(t *testing.T, effects *UnifiedDevPaneEffects, server config.TmuxServer, name string) string {
	t.Helper()
	birthEffects, err := effects.BeginSessionBirth(server.Label, name)
	if err != nil || birthEffects == nil {
		t.Fatalf("begin unified birth: effects=%v err=%v", birthEffects, err)
	}
	creator, ok := birthEffects.(sessionBirthCreator)
	if !ok {
		t.Fatal("unified birth is not a session creator")
	}
	sessionID, err := creator.CreateSession(server, []string{"new-session", "-P", "-F", "#{session_id}", "-s", name, "-x", "80", "-y", "24"})
	if err != nil {
		t.Fatalf("unified unit birth: %v", err)
	}
	if err := birthEffects.CommitSessionBirth(sessionID); err != nil {
		t.Fatalf("unified birth commit for %q: %v", sessionID, err)
	}
	return sessionID
}

// TestUnifiedDevUnitDeathRunsDisconnectProtocol pins the unit-death protocol:
// when an observed session dies, its unit's exit synthesizes an
// ObservationOwnerGone for every pane the unit registered, removes the
// session from the active projection, cleans the pane routing map — and the
// supervisor keeps running, proven by a successful rebirth on the same name.
func TestUnifiedDevUnitDeathRunsDisconnectProtocol(t *testing.T) {
	t.Parallel()
	if testing.Short() {
		t.Skip("real tmux unit lifecycle")
	}
	disposable := newDisposable(t)
	tmuxServer := config.TmuxServer{Label: "main", SocketPath: disposable.path}
	cfg := unifiedE2E1DevConfig(t, tmuxServer, t.TempDir())
	effects, err := NewUnifiedDevPaneEffects(cfg)
	if err != nil {
		t.Fatal(err)
	}
	registry := newPaneRegistry(effects)
	defer registry.Close()
	recorder := &unifiedDevObservationRecorder{inner: registry}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	supervisorDone := make(chan error, 1)
	go func() { supervisorDone <- effects.RunObserver(ctx, recorder) }()

	sessionID := unifiedDevTestBirth(t, effects, tmuxServer, "unified_target")
	if _, ok := effects.paneKey(sessionID); !ok {
		t.Fatalf("born session %q is not journal-active", sessionID)
	}

	if out, err := tmuxCombinedOutput(disposable.path, "kill-session", "-t", sessionID); err != nil {
		t.Fatalf("session teardown: %v %s", err, out)
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		_, active := effects.paneKey(sessionID)
		effects.mu.Lock()
		_, unitPresent := effects.units[sessionID]
		remainingPanes := len(effects.panes)
		effects.mu.Unlock()
		disconnected := false
		for _, session := range recorder.disconnectedSessions() {
			if session == sessionID {
				disconnected = true
			}
		}
		if !active && !unitPresent && remainingPanes == 0 && disconnected {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("unit death protocol incomplete: active=%t unit=%t panes=%d disconnects=%v",
				active, unitPresent, remainingPanes, recorder.disconnectedSessions())
		}
		time.Sleep(20 * time.Millisecond)
	}
	recorder.mu.Lock()
	admitted := append([]controlmode.PaneWitness(nil), recorder.admitted...)
	disconnects := append([]controlmode.PaneWitness(nil), recorder.disconnects...)
	recorder.mu.Unlock()
	if len(admitted) != 1 || len(disconnects) != 1 || admitted[0] != disconnects[0] {
		t.Fatalf("disconnect witness mismatch: admitted=%+v disconnects=%+v", admitted, disconnects)
	}

	// The supervisor must survive the unit's death: the same configured name
	// must be born again through a fresh unit.
	select {
	case err := <-supervisorDone:
		t.Fatalf("supervisor exited on unit death: %v", err)
	default:
	}
	rebornID := unifiedDevTestBirth(t, effects, tmuxServer, "unified_target")
	if rebornID == sessionID {
		t.Fatalf("rebirth reused session identity %q", sessionID)
	}
	if _, ok := effects.paneKey(rebornID); !ok {
		t.Fatalf("reborn session %q is not journal-active", rebornID)
	}
}

// TestUnifiedDevCommandErrorConsumesDecodedRemainder pins the %error remainder
// discipline: a rejected command must route the rest of its already-decoded
// chunk onward before returning the error, because that remainder carries the
// same connection's live pane bytes.
func TestUnifiedDevCommandErrorConsumesDecodedRemainder(t *testing.T) {
	t.Parallel()
	chunk := []byte("%begin 100 1 0\n%error 100 1 0\n%output %7 live-after-error\n")
	newFixture := func() (*UnifiedDevPaneEffects, *unifiedDevBirth) {
		effects := &UnifiedDevPaneEffects{panes: map[string]*unifiedDevBirth{}}
		holder := &unifiedDevBirth{
			owner: effects, server: "main", name: "unified_target", ready: make(chan struct{}),
			witness: controlmode.PaneWitness{
				Session: controlmode.SessionWitness{Server: "main", Session: "$7", ControlGeneration: 1},
				Window:  "@7", Pane: "%7", Incarnation: "incarnation-7",
			},
		}
		effects.panes["%7"] = holder
		return effects, holder
	}
	assertRemainderKept := func(t *testing.T, holder *unifiedDevBirth) {
		t.Helper()
		holder.mu.Lock()
		defer holder.mu.Unlock()
		if len(holder.pending) != 1 || string(holder.pending[0].Data) != "live-after-error" {
			t.Fatalf("decoded remainder was dropped after %%error: pending=%+v", holder.pending)
		}
	}

	t.Run("command", func(t *testing.T) {
		effects, holder := newFixture()
		unit := &unifiedDevUnit{owner: effects, done: make(chan struct{})}
		read := make(chan []byte, 1)
		read <- chunk
		done := make(chan unifiedDevCommandResult, 1)
		err, fatal := unit.finishCommand(context.Background(), controlmode.NewDecoder(), read, newObserverReadResult(),
			unifiedDevCommand{blocks: 1, done: done})
		if err == nil || fatal {
			t.Fatalf("rejected command must return non-fatal error: err=%v fatal=%v", err, fatal)
		}
		if len(done) != 0 {
			t.Fatalf("finishCommand must not send on request.done directly; got %d replies", len(done))
		}
		assertRemainderKept(t, holder)
	})

	t.Run("birth", func(t *testing.T) {
		effects, holder := newFixture()
		born := &unifiedDevBirth{owner: effects, server: "main", name: "unified_target", ready: make(chan struct{})}
		unit := &unifiedDevUnit{
			owner: effects, done: make(chan struct{}),
			birth: unifiedDevCommand{birth: born, done: make(chan unifiedDevCommandResult, 1)},
		}
		read := make(chan []byte, 1)
		read <- chunk
		err := unit.finishBirth(context.Background(), controlmode.NewDecoder(), read, newObserverReadResult())
		if err == nil {
			t.Fatal("rejected birth was accepted")
		}
		assertRemainderKept(t, holder)
	})
}

// TestUnifiedDevPublishEventEvictsWedgedSubscriber pins delivery-plane
// isolation: publication holds the realm-wide subscriber lock, so a reader
// that never drains must be evicted on a full buffer — never blocked on —
// and every other pane's tail keeps flowing. The evicted reader recovers by
// reconnecting through snapshot+tail, the same contract as lagging-cursor
// eviction.
// A subscriber whose tail owns its byte bound is behind, not broken: publication
// neither waits for it nor evicts it. It stops copying to it, leaves what it
// already owns queued, and leaves its consumer to catch up from the journal.
func TestUnifiedDevPublishEventMovesWedgedSubscriberToCatchUp(t *testing.T) {
	t.Parallel()
	keyA := unifiedjournal.PaneKey{Server: "main", Session: "$1", ControlGeneration: 1, Window: "@1", Pane: "%1", Incarnation: "one"}
	keyB := unifiedjournal.PaneKey{Server: "main", Session: "$2", ControlGeneration: 1, Window: "@2", Pane: "%2", Incarnation: "two"}
	effects := &UnifiedDevPaneEffects{subscribers: map[unifiedjournal.PaneKey]map[*unifiedDevSubscriber]struct{}{}}
	var budget recordingReaderBudget
	lease, err := budget.acquire(0)
	if err != nil {
		t.Fatal(err)
	}
	lease.releaseSnapshot()
	defer lease.detach()
	wedged := &unifiedDevSubscriber{lease: lease, data: newRecordingTailQueue(), done: make(chan struct{})}
	healthy := &unifiedDevSubscriber{data: newRecordingTailQueue(), done: make(chan struct{})}
	effects.subscribers[keyA] = map[*unifiedDevSubscriber]struct{}{wedged: {}}
	effects.subscribers[keyB] = map[*unifiedDevSubscriber]struct{}{healthy: {}}
	output := func(sequence int64) unifiedjournal.Event {
		return unifiedjournal.Event{Kind: unifiedjournal.RecordOutput, Sequence: sequence, Start: sequence - 1, End: sequence, Payload: bytes.Repeat([]byte("x"), recordingTailBytes/2)}
	}

	if err := effects.publishEvent(keyA, output(1)); err != nil {
		t.Fatal(err)
	}
	published := make(chan struct{})
	go func() {
		_ = effects.publishEvent(keyA, output(2))
		close(published)
	}()
	select {
	case <-published:
	case <-time.After(2 * time.Second):
		t.Fatal("a wedged subscriber stalled publication")
	}

	if err := effects.publishEvent(keyB, output(1)); err != nil {
		t.Fatal(err)
	}
	select {
	case <-healthy.events():
		event, _ := healthy.receive()
		if event.Sequence != 1 {
			t.Fatalf("healthy subscriber sequence=%d", event.Sequence)
		}
	default:
		t.Fatal("the healthy subscriber's tail did not advance")
	}

	effects.subscriberMu.Lock()
	_, present := effects.subscribers[keyA][wedged]
	effects.subscriberMu.Unlock()
	if !present || wedged.closeReason() != "" {
		t.Fatalf("the wedged subscriber was evicted: present=%v reason=%q", present, wedged.closeReason())
	}
	if !wedged.data.isCatchingUp() {
		t.Fatal("the wedged subscriber was not moved to catch-up")
	}
	if wedged.data.len() != 1 {
		t.Fatalf("wedged queue=%d events, want only the one it owned before its bound", wedged.data.len())
	}
	if err := effects.publishEvent(keyA, output(3)); err != nil || wedged.data.len() != 1 {
		t.Fatalf("publication copied to a catching-up subscriber: queue=%d err=%v", wedged.data.len(), err)
	}
	event, state := wedged.data.next()
	if state != recordingTailEvent || event.Sequence != 1 {
		t.Fatalf("owned event state=%v sequence=%d", state, event.Sequence)
	}
	wedged.releaseEvent(event)
	if _, state := wedged.data.next(); state != recordingTailCatchUp {
		t.Fatalf("drained catching-up queue state=%v, want a catch-up turn", state)
	}
	if healthy.closeReason() != "" {
		t.Fatalf("healthy subscriber carries a close reason %q", healthy.closeReason())
	}
}

// TestUnifiedDevObserverPostEndStreamErrorSingleReplyAndTeardown verifies
// Finding #2: fatal stream errors (%pause, %extended-output, ingestion errors)
// arriving after the final %end in the same decoded chunk have a single reply
// owner (never double-sending on the one-slot done channel even if abandoned),
// propagate to observer failure teardown, preserve ordinary %error rejections,
// and respect the multi-block final-block boundary.
func TestUnifiedDevObserverPostEndStreamErrorSingleReplyAndTeardown(t *testing.T) {
	t.Parallel()

	t.Run("finishCommand_post_end_stream_faults_and_final_block_boundary", func(t *testing.T) {
		newUnit := func(aborted bool) (*unifiedDevUnit, *unifiedDevBirth) {
			effects := &UnifiedDevPaneEffects{panes: map[string]*unifiedDevBirth{}}
			holder := &unifiedDevBirth{
				owner: effects, server: "main", name: "target", ready: make(chan struct{}), aborted: aborted,
				witness: controlmode.PaneWitness{
					Session: controlmode.SessionWitness{Server: "main", Session: "$7", ControlGeneration: 1},
					Window:  "@7", Pane: "%7", Incarnation: "incarnation-7",
				},
			}
			effects.panes["%7"] = holder
			return &unifiedDevUnit{owner: effects, done: make(chan struct{})}, holder
		}

		cases := []struct {
			name    string
			blocks  int
			chunk   []byte
			aborted bool
			wantErr error
		}{
			{
				name:    "pause_after_end_same_chunk",
				blocks:  1,
				chunk:   []byte("%begin 100 1 0\n%end 100 1 0\n%pause %7\n"),
				wantErr: ErrUnifiedObserverFlowControl,
			},
			{
				name:    "extended_output_after_end_same_chunk",
				blocks:  1,
				chunk:   []byte("%begin 100 1 0\n%end 100 1 0\n%extended-output %7 0 : hello\n"),
				wantErr: ErrUnifiedObserverFlowControl,
			},
			{
				name:    "ingestion_error_after_end_same_chunk",
				blocks:  1,
				chunk:   []byte("%begin 100 1 0\n%end 100 1 0\n%output %7 after-end\n"),
				aborted: true,
				wantErr: unifiedjournal.ErrInvalidated,
			},
			{
				name:    "pause_after_second_block_boundary",
				blocks:  2,
				chunk:   []byte("%begin 100 1 0\n%end 100 1 0\n%output %7 between\n%begin 100 2 0\n%end 100 2 0\n%pause %7\n"),
				wantErr: ErrUnifiedObserverFlowControl,
			},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				unit, _ := newUnit(tc.aborted)
				read := make(chan []byte, 1)
				read <- tc.chunk
				done := make(chan unifiedDevCommandResult, 1)
				err, fatal := unit.finishCommand(context.Background(), controlmode.NewDecoder(), read, newObserverReadResult(),
					unifiedDevCommand{blocks: tc.blocks, done: done})
				if !fatal || !errors.Is(err, tc.wantErr) {
					t.Fatalf("finishCommand(%s) = (err=%v, fatal=%t), want (errors.Is %v, fatal=true)", tc.name, err, fatal, tc.wantErr)
				}
				if len(done) != 0 {
					t.Fatalf("finishCommand wrote directly to request.done (%d items); caller must be single reply owner", len(done))
				}
			})
		}

		// Two-block command must wait for block 2 before completing, and keep post-block-2 output.
		unit, holder := newUnit(false)
		read := make(chan []byte, 2)
		read <- []byte("%begin 100 1 0\n%end 100 1 0\n%output %7 mid\n")
		read <- []byte("%begin 100 2 0\n%end 100 2 0\n%output %7 post\n")
		done := make(chan unifiedDevCommandResult, 1)
		err, fatal := unit.finishCommand(context.Background(), controlmode.NewDecoder(), read, newObserverReadResult(),
			unifiedDevCommand{blocks: 2, done: done})
		if err != nil || fatal {
			t.Fatalf("valid 2-block command failed: err=%v fatal=%t", err, fatal)
		}
		if len(done) != 0 {
			t.Fatalf("finishCommand wrote directly to request.done on success")
		}
		holder.mu.Lock()
		defer holder.mu.Unlock()
		var gotBytes bytes.Buffer
		for _, obs := range holder.pending {
			gotBytes.Write(obs.Data)
		}
		if gotBytes.String() != "midpost" {
			t.Fatalf("2-block boundary lost output: got=%q pending=%+v", gotBytes.String(), holder.pending)
		}
	})

	t.Run("serve_tears_down_on_post_end_pause_without_double_send_deadlock", func(t *testing.T) {
		fixture := newAdoptionFixture(t, 4)
		// Once adopted, switch the observer read stream to synthetic injection
		// so the injected %begin/%end + %pause chunk is delivered deterministically
		// without racing tmux's real display-message output.
		switchToInject := make(chan struct{})
		injectChunk := make(chan []byte, 1)
		var hooked atomic.Bool
		fixture.effects.observerReadLoop = func(unit *unifiedDevUnit, read chan []byte, result *observerReadResult) {
			if hooked.Swap(true) {
				unifiedDevReadLoop(unit.ptmx, read, result, unit.done, &unit.readFailed)
				return
			}
			source := make(chan []byte, 16)
			sourceResult := newObserverReadResult()
			unit.memory.hold()
			go func() {
				defer unit.memory.done()
				unifiedDevReadLoop(unit.ptmx, source, sourceResult, unit.done, &unit.readFailed)
			}()
			for {
				select {
				case <-switchToInject:
					for {
						select {
						case chunk := <-injectChunk:
							select {
							case read <- chunk:
							case <-unit.done:
								return
							}
						case <-unit.done:
							return
						}
					}
				case chunk := <-source:
					select {
					case read <- chunk:
					case <-switchToInject:
						continue
					case <-unit.done:
						return
					}
				case <-sourceResult.done():
					result.finish(sourceResult.err)
					return
				case <-unit.done:
					return
				}
			}
		}

		reaped := make(chan *unifiedDevUnit, 1)
		fixture.effects.unitReapEdge = func(unit *unifiedDevUnit, _ []controlmode.PaneWitness) {
			select {
			case reaped <- unit:
			default:
			}
		}

		session := fixture.startPaneCommand(t, "post-end-pause", "exec cat")
		if _, err := fixture.effects.AdoptSession(context.Background(), session); err != nil {
			t.Fatal(err)
		}
		close(switchToInject)
		fixture.effects.mu.Lock()
		unit := fixture.effects.units[session]
		fixture.effects.mu.Unlock()
		if unit == nil {
			t.Fatal("missing observer unit")
		}

		// Submit a command with an UNCONSUMED 1-slot done channel (simulating a
		// caller that timed out/abandoned result) AND inject a chunk carrying
		// %begin/%end + %pause together. With a single reply owner, serve()
		// delivers exactly one error reply and immediately tears down the unit.
		abandoned := make(chan unifiedDevCommandResult, 1)
		unit.commands <- unifiedDevCommand{
			server: fixture.effects.server,
			args:   []string{"display-message", "-p", "ok"},
			blocks: 1,
			done:   abandoned,
		}
		injectChunk <- []byte("%begin 999 1 0\n%end 999 1 0\n%pause %1\n")

		select {
		case deadUnit := <-reaped:
			if deadUnit != unit || !errors.Is(deadUnit.exitErr, ErrUnifiedObserverFlowControl) {
				t.Fatalf("observer did not tear down with flow-control error: same=%t err=%v", deadUnit == unit, deadUnit.exitErr)
			}
		case <-time.After(3 * time.Second):
			t.Fatal("observer deadlocked or bypassed teardown after post-end pause")
		}
		if len(abandoned) != 1 {
			t.Fatalf("expected exactly 1 reply on abandoned channel, got %d", len(abandoned))
		}
		if got := <-abandoned; !errors.Is(got.err, ErrUnifiedObserverFlowControl) {
			t.Fatalf("reply on abandoned channel = %v, want ErrUnifiedObserverFlowControl", got.err)
		}
	})
}
