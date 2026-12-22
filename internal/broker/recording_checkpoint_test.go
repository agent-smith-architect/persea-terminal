package broker

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"persea-terminal/internal/proto"
	"persea-terminal/internal/unifiedjournal"
)

func closeOpeningForTest(open unifiedOpening) {
	if open.tail != nil {
		open.tail.releaseSnapshot()
	}
	if open.cancel != nil {
		open.cancel()
	}
}

// TestUnifiedCheckpointCompactsChurnAndTrimsHistory proves against a real tmux
// session that an in-generation checkpoint:
//  1. captures the exact screen + scrollback without rotating or disconnecting
//     live subscribers,
//  2. compacts large carriage-return redraw churn down to a tiny snapshot,
//  3. preserves literal "%begin "/"%end "/"%error " lines in scrollback without
//     breaking control-mode framing,
//  4. trims scrollback rows per client HistoryLimit while anchoring the exact
//     journal cursor so subsequent resume requests continue seamlessly, and
//  5. returns reader and copy accounting cleanly to baseline on close.
func TestUnifiedCheckpointCompactsChurnAndTrimsHistory(t *testing.T) {
	t.Parallel()
	fixture := newAdoptionFixture(t, 4)
	fixture.effects.checkpointMinBytes = -1 // allow checkpoint on small test journals
	fixture.effects.checkpointTriggerBytes = 1 << 30
	gateFile := t.TempDir() + "/churn"
	cmd := fmt.Sprintf(`sh -c 'stty -echo; printf "READY-FOR-ADOPT\n"; while [ ! -f %q ]; do sleep 0.05; done; printf "%%s\n" "%%begin 1 2 3" "%%end 1 2 3" "%%error 9 9 9"; i=1; while [ $i -le 60 ]; do printf "SCROLL-ROW-%%03d\n" "$i"; i=$((i+1)); done; j=1; while [ $j -le 400 ]; do printf "\rCHURN-FRAME-%%04d-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" "$j"; j=$((j+1)); done; printf "\nVISIBLE-ANCHOR-LINE\n"; while :; do sleep 1; done'`, gateFile)
	sessionID := fixture.startPaneCommand(t, "cp-churn", cmd)
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	adoption, err := fixture.effects.AdoptSession(ctx, sessionID)
	if err != nil {
		t.Fatal(err)
	}
	if out, err := tmuxCombinedOutput(fixture.disposable.path, "run-shell", fmt.Sprintf("touch %q", gateFile)); err != nil {
		t.Fatalf("release churn gate: %v %s", err, out)
	}
	pollUntil(t, 10*time.Second, "visible anchor committed", func() bool {
		return bytes.Contains(fixture.journalBytes(t, adoption.Key), []byte("VISIBLE-ANCHOR-LINE"))
	})

	// Keep a live subscriber attached across the checkpoint to prove zero
	// disconnection or rotation occurs.
	_, _, liveSub, cancelLive, err := openSnapshotTailForTest(t, fixture.effects, sessionID)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		liveSub.releaseSnapshot()
		cancelLive()
	}()

	if err := fixture.effects.CaptureCheckpointNow(ctx, sessionID); err != nil {
		t.Fatalf("CaptureCheckpointNow: %v", err)
	}
	select {
	case <-liveSub.verdictSignal():
		t.Fatalf("checkpoint closed live subscriber: %q", liveSub.closeReason())
	default:
	}

	fullBytes := int64(len(fixture.journalBytes(t, adoption.Key)))
	openFull, err := fixture.effects.openStreamWithHistory(sessionID, nil, true, nil, -1)
	if err != nil {
		t.Fatalf("openStreamWithHistory(-1): %v", err)
	}
	if len(openFull.checkpoint) == 0 {
		closeOpeningForTest(openFull)
		t.Fatalf("expected compacted checkpoint on cold open (fullBytes=%d)", fullBytes)
	}
	if int64(len(openFull.checkpoint)) >= fullBytes {
		closeOpeningForTest(openFull)
		t.Fatalf("checkpoint did not compact redraw churn: checkpoint=%d fullBytes=%d", len(openFull.checkpoint), fullBytes)
	}
	if !bytes.Contains(openFull.checkpoint, []byte("VISIBLE-ANCHOR-LINE")) ||
		!bytes.Contains(openFull.checkpoint, []byte("SCROLL-ROW-001")) ||
		!bytes.Contains(openFull.checkpoint, []byte("%begin 1 2 3")) {
		closeOpeningForTest(openFull)
		t.Fatalf("full checkpoint missing expected history, screen, or %%begin rows")
	}
	fullAt := openFull.checkpointAt
	fullLen := len(openFull.checkpoint)
	closeOpeningForTest(openFull)

	// Trimmed mobile cold open: HistoryLimit = 0 keeps only visible screen rows
	// and drops old scrollback rows while preserving the exact same checkpointAt cursor.
	openZero, err := fixture.effects.openStreamWithHistory(sessionID, nil, true, nil, 0)
	if err != nil {
		t.Fatalf("openStreamWithHistory(0): %v", err)
	}
	if len(openZero.checkpoint) == 0 {
		closeOpeningForTest(openZero)
		t.Fatal("expected checkpoint for historyLimit=0")
	}
	if len(openZero.checkpoint) >= fullLen {
		closeOpeningForTest(openZero)
		t.Fatalf("historyLimit=0 did not shrink checkpoint: zero=%d full=%d", len(openZero.checkpoint), fullLen)
	}
	if !bytes.Contains(openZero.checkpoint, []byte("VISIBLE-ANCHOR-LINE")) {
		closeOpeningForTest(openZero)
		t.Fatal("historyLimit=0 checkpoint dropped visible anchor line")
	}
	if bytes.Contains(openZero.checkpoint, []byte("SCROLL-ROW-001")) {
		closeOpeningForTest(openZero)
		t.Fatal("historyLimit=0 checkpoint retained trimmed scrollback row SCROLL-ROW-001")
	}
	if openZero.checkpointAt != fullAt {
		closeOpeningForTest(openZero)
		t.Fatalf("checkpoint cursor diverged: zero=%+v full=%+v", openZero.checkpointAt, fullAt)
	}
	stream := openZero.stream
	closeOpeningForTest(openZero)

	// A resumed reconnect anchored at fullAt must succeed as a resumed suffix
	// (no checkpoint, zero delta events since nothing new arrived).
	resume := &proto.Resume{Stream: stream, Sequence: fullAt.Sequence, Offset: fullAt.Offset}
	openResumed, err := fixture.effects.openStreamWithHistory(sessionID, nil, true, resume, 0)
	if err != nil {
		t.Fatalf("resumed openStreamWithHistory: %v", err)
	}
	if !openResumed.resumed || len(openResumed.checkpoint) != 0 || len(openResumed.events) != 0 {
		closeOpeningForTest(openResumed)
		t.Fatalf("unexpected resumed opening: resumed=%t cp=%d events=%d", openResumed.resumed, len(openResumed.checkpoint), len(openResumed.events))
	}
	closeOpeningForTest(openResumed)

	// Closing liveSub too must return reader usage to zero.
	liveSub.releaseSnapshot()
	cancelLive()
	if usage := fixture.effects.readers.snapshot(); usage.Readers != 0 || usage.Snapshots != 0 || usage.Bytes != 0 {
		t.Fatalf("reader budget leaked after closing openings: %+v", usage)
	}
}

// TestUnifiedCheckpointDeltaAndResumeContinuity proves that output committed
// after a checkpoint boundary is delivered exactly once as delta events on cold
// open, and that DEC mode 2004 (bracketed paste) enabled before the checkpoint
// is preserved in the synthesized checkpoint.
func TestUnifiedCheckpointDeltaAndResumeContinuity(t *testing.T) {
	t.Parallel()
	fixture := newAdoptionFixture(t, 4)
	fixture.effects.checkpointMinBytes = -1
	fixture.effects.checkpointTriggerBytes = 1 << 30
	gateFile := t.TempDir() + "/go"
	cmd := fmt.Sprintf(`sh -c 'stty -echo; printf "PRE-ADOPT\n"; while [ ! -f %q.start ]; do sleep 0.05; done; printf "\033[?2004h"; j=1; while [ $j -le 300 ]; do printf "\rWARM-%%04d-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" "$j"; j=$((j+1)); done; printf "\nPRE-CP-DONE\n"; while [ ! -f %q ]; do sleep 0.05; done; printf "POST-CP-DELTA-1\nPOST-CP-DELTA-2\n"; while :; do sleep 1; done'`, gateFile, gateFile)
	sessionID := fixture.startPaneCommand(t, "cp-delta", cmd)
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	adoption, err := fixture.effects.AdoptSession(ctx, sessionID)
	if err != nil {
		t.Fatal(err)
	}
	if out, err := tmuxCombinedOutput(fixture.disposable.path, "run-shell", fmt.Sprintf("touch %q", gateFile+".start")); err != nil {
		t.Fatalf("release start gate: %v %s", err, out)
	}
	pollUntil(t, 10*time.Second, "pre-cp marker", func() bool {
		return bytes.Contains(fixture.journalBytes(t, adoption.Key), []byte("PRE-CP-DONE"))
	})
	if err := fixture.effects.CaptureCheckpointNow(ctx, sessionID); err != nil {
		t.Fatalf("CaptureCheckpointNow: %v", err)
	}
	if out, err := tmuxCombinedOutput(fixture.disposable.path, "run-shell", fmt.Sprintf("touch %q", gateFile)); err != nil {
		t.Fatalf("release gate: %v %s", err, out)
	}
	pollUntil(t, 10*time.Second, "post-cp delta committed", func() bool {
		return bytes.Contains(fixture.journalBytes(t, adoption.Key), []byte("POST-CP-DELTA-2"))
	})

	opening, err := fixture.effects.openStreamWithHistory(sessionID, nil, true, nil, 50)
	if err != nil {
		t.Fatalf("openStreamWithHistory: %v", err)
	}
	defer closeOpeningForTest(opening)
	if len(opening.checkpoint) == 0 {
		t.Fatal("expected checkpoint on cold open")
	}
	if !bytes.Contains(opening.checkpoint, []byte("PRE-CP-DONE")) {
		t.Fatal("checkpoint missing PRE-CP-DONE")
	}
	if !bytes.Contains(opening.checkpoint, []byte("\x1b[?2004h")) {
		t.Fatal("checkpoint did not preserve DECSET 2004 bracketed paste mode")
	}
	if bytes.Contains(opening.checkpoint, []byte("POST-CP-DELTA-1")) {
		t.Fatal("checkpoint unexpectedly included post-boundary output")
	}
	delta := rotationSnapshotBytes(opening.events)
	if !bytes.Contains(delta, []byte("POST-CP-DELTA-1")) || !bytes.Contains(delta, []byte("POST-CP-DELTA-2")) {
		t.Fatalf("delta missing post-checkpoint output: %q", delta)
	}
	if bytes.Contains(delta, []byte("PRE-CP-DONE")) {
		t.Fatalf("delta duplicated pre-checkpoint output: %q", delta)
	}
	if len(opening.events) == 0 || opening.events[0].Sequence != opening.checkpointAt.Sequence+1 {
		t.Fatalf("delta sequence does not immediately follow checkpoint: cpSeq=%d firstDelta=%+v", opening.checkpointAt.Sequence, opening.events)
	}
}

// TestUnifiedCheckpointProactiveTriggerRotationCleanupAndAltScreen verifies
// automatic background checkpointing, alternate-screen fidelity, and that
// generation rotation reclaims the predecessor checkpoint and its copy charge.
func TestUnifiedCheckpointProactiveTriggerRotationCleanupAndAltScreen(t *testing.T) {
	t.Parallel()
	fixture := newAdoptionFixture(t, 4)
	fixture.effects.checkpointMinBytes = -1
	fixture.effects.checkpointTriggerBytes = 8 << 10
	fixture.effects.checkpointMinInterval = -1

	var mu sync.Mutex
	installed := make(chan unifiedjournal.PaneKey, 4)
	fixture.effects.checkpointInstalled = func(key unifiedjournal.PaneKey, seq, offset int64) {
		mu.Lock()
		defer mu.Unlock()
		select {
		case installed <- key:
		default:
		}
	}

	gateFile := t.TempDir() + "/alt"
	cmd := fmt.Sprintf(`sh -c 'stty -echo; printf "READY-FOR-ALT\n"; while [ ! -f %q ]; do sleep 0.05; done; printf "NORMAL-SAVED-LINE\n"; printf "\033[?1049h"; j=1; while [ $j -le 300 ]; do printf "\033[1;1HALT-REDRAW-%%04d-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" "$j"; j=$((j+1)); done; printf "\033[2;1HALT-FINAL-SCREEN"; while :; do sleep 1; done'`, gateFile)
	sessionID := fixture.startPaneCommand(t, "cp-auto", cmd)
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	adoption, err := fixture.effects.AdoptSession(ctx, sessionID)
	if err != nil {
		t.Fatal(err)
	}
	if out, err := tmuxCombinedOutput(fixture.disposable.path, "run-shell", fmt.Sprintf("touch %q", gateFile)); err != nil {
		t.Fatalf("release alt gate: %v %s", err, out)
	}
	select {
	case key := <-installed:
		if key != adoption.Key {
			t.Fatalf("proactive checkpoint key=%+v want %+v", key, adoption.Key)
		}
	case <-time.After(15 * time.Second):
		t.Fatal("proactive background checkpoint did not install")
	}

	pollUntil(t, 10*time.Second, "alt final committed", func() bool {
		return bytes.Contains(fixture.journalBytes(t, adoption.Key), []byte("ALT-FINAL-SCREEN"))
	})
	if err := fixture.effects.CaptureCheckpointNow(ctx, sessionID); err != nil {
		t.Fatalf("CaptureCheckpointNow(alt): %v", err)
	}
	opening, err := fixture.effects.openStreamWithHistory(sessionID, nil, true, nil, 0)
	if err != nil {
		t.Fatalf("openStreamWithHistory(alt): %v", err)
	}
	if len(opening.checkpoint) == 0 {
		closeOpeningForTest(opening)
		t.Fatal("expected alternate-screen checkpoint")
	}
	if !bytes.Contains(opening.checkpoint, []byte("\x1b[?1049h")) {
		closeOpeningForTest(opening)
		t.Fatal("alternate-screen checkpoint did not enter alternate screen")
	}
	if !bytes.Contains(opening.checkpoint, []byte("ALT-FINAL-SCREEN")) || !bytes.Contains(opening.checkpoint, []byte("NORMAL-SAVED-LINE")) {
		closeOpeningForTest(opening)
		t.Fatalf("alternate-screen checkpoint missing saved or active screen text")
	}
	closeOpeningForTest(opening)

	// Rotating the generation must drop the predecessor checkpoint and refund
	// its copy budget charge.
	if err := fixture.effects.rotateSession(ctx, sessionID); err != nil {
		t.Fatalf("rotateSession: %v", err)
	}
	fixture.effects.journalMu.Lock()
	_, leakedAfterRotation := fixture.effects.checkpoints[adoption.Key]
	fixture.effects.journalMu.Unlock()
	if leakedAfterRotation {
		t.Fatal("rotateSession leaked predecessor checkpoint")
	}
}

// TestUnifiedCheckpointRespectsAdoptionExcludedHistoryBoundary proves that a
// session adopted with history_rows=0 never resurrects excluded pre-adoption
// rows through a checkpoint when a cold opener requests history.
func TestUnifiedCheckpointRespectsAdoptionExcludedHistoryBoundary(t *testing.T) {
	t.Parallel()
	fixture := newAdoptionFixture(t, 4)
	fixture.effects.checkpointMinBytes = -1
	fixture.effects.checkpointTriggerBytes = 1 << 30
	gateFile := t.TempDir() + "/adopt0"
	cmd := fmt.Sprintf(`sh -c 'stty -echo; i=1; while [ $i -le 40 ]; do printf "PRE-ADOPT-SECRET-%%03d\n" "$i"; i=$((i+1)); done; printf "PRE-ADOPT-READY\n"; while [ ! -f %q ]; do sleep 0.05; done; j=1; while [ $j -le 300 ]; do printf "\rCHURN-%%04d-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" "$j"; j=$((j+1)); done; printf "\nPOST-ADOPT-LINE\n"; while :; do sleep 1; done'`, gateFile)
	sessionID := fixture.startPaneCommand(t, "cp-adopt0", cmd)
	pollUntil(t, 10*time.Second, "pre-adopt history populated in tmux", func() bool {
		out, err := tmuxCombinedOutput(fixture.disposable.path, "capture-pane", "-p", "-S", "-100", "-t", fixture.paneID(t, "cp-adopt0"))
		return err == nil && bytes.Contains(out, []byte("PRE-ADOPT-READY"))
	})
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	adoption, err := fixture.effects.AdoptSession(ctx, sessionID, 0)
	if err != nil {
		t.Fatalf("AdoptSession(0): %v", err)
	}
	if out, err := tmuxCombinedOutput(fixture.disposable.path, "run-shell", fmt.Sprintf("touch %q", gateFile)); err != nil {
		t.Fatalf("release adopt0 gate: %v %s", err, out)
	}
	pollUntil(t, 10*time.Second, "post-adopt line committed", func() bool {
		return bytes.Contains(fixture.journalBytes(t, adoption.Key), []byte("POST-ADOPT-LINE"))
	})
	if err := fixture.effects.CaptureCheckpointNow(ctx, sessionID); err != nil {
		t.Fatalf("CaptureCheckpointNow: %v", err)
	}

	// Opening with historyLimit=500 must NOT use the checkpoint (which would
	// resurrect PRE-ADOPT-SECRET-001 from tmux scrollback) and must instead
	// serve raw journal replay containing zero pre-adoption rows.
	openHist, err := fixture.effects.openStreamWithHistory(sessionID, nil, true, nil, 500)
	if err != nil {
		t.Fatalf("openStreamWithHistory(500): %v", err)
	}
	defer closeOpeningForTest(openHist)
	if len(openHist.checkpoint) != 0 {
		t.Fatal("checkpoint unexpectedly served for historyLimit=500 on history_rows=0 adoption")
	}
	rawBytes := rotationSnapshotBytes(openHist.events)
	if bytes.Contains(rawBytes, []byte("PRE-ADOPT-SECRET-001")) {
		t.Fatal("excluded pre-adoption row leaked into raw replay")
	}

	// Opening with historyLimit=0 (visible screen only) CAN still safely use
	// the checkpoint because zero scrollback rows are emitted.
	openZero, err := fixture.effects.openStreamWithHistory(sessionID, nil, true, nil, 0)
	if err != nil {
		t.Fatalf("openStreamWithHistory(0): %v", err)
	}
	defer closeOpeningForTest(openZero)
	if len(openZero.checkpoint) == 0 {
		t.Fatal("expected checkpoint for historyLimit=0")
	}
	if bytes.Contains(openZero.checkpoint, []byte("PRE-ADOPT-SECRET-001")) {
		t.Fatal("historyLimit=0 checkpoint leaked excluded pre-adoption row")
	}
}

func TestCheckpointCoversHistoryRespectsTmuxHistoryLimit(t *testing.T) {
	t.Parallel()
	// tmux's grid_collect_history evicts in ~10% batches, so a saturated
	// 2000-line pane typically reports historySize=1977 (or 1800) < 2000.
	rows2000 := make([]string, 2000+24)
	saturated := &unifiedCheckpoint{
		activeRows: rows2000[:1977+24],
		modes:      adoptionModes{rows: 24},
		probe:      adoptionProbe{historySize: 1977, historyLimit: 2000},
	}
	if saturated.coversHistory(-1) {
		t.Fatal("saturated tmux history must not claim to cover unbounded history")
	}
	if saturated.coversHistory(5000) || saturated.coversHistory(2000) {
		t.Fatal("saturated tmux history (1977 rows) must not claim to cover 2000 or 5000 rows")
	}
	if !saturated.coversHistory(1000) || !saturated.coversHistory(200) || !saturated.coversHistory(0) {
		t.Fatal("saturated tmux history should cover requested depths <= captured rows")
	}
	unsaturated := &unifiedCheckpoint{
		activeRows: make([]string, 500+24),
		modes:      adoptionModes{rows: 24},
		probe:      adoptionProbe{historySize: 500, historyLimit: 2000},
	}
	if !unsaturated.coversHistory(-1) || !unsaturated.coversHistory(5000) {
		t.Fatal("unsaturated tmux history holds all rows and should cover any depth")
	}
}

func TestDecModeTrackerTracksSplitSequencesAndDeclinesUnsupportedModes(t *testing.T) {
	t.Parallel()
	var tr decModeTracker
	// Split \x1b[?2004h across chunk boundaries.
	tr.feed([]byte("hello\x1b[?"))
	tr.feed([]byte("2004hworld"))
	if s := tr.snapshot(); !s.bracketedPaste || s.sendFocus || s.unsupportedInputMode {
		t.Fatalf("after split 2004h: %+v", s)
	}
	// Compound enable 1004 + disable 2004 separately.
	tr.feed([]byte("\x1b[?1004h\x1b[?2004l"))
	if s := tr.snapshot(); s.bracketedPaste || !s.sendFocus || s.unsupportedInputMode {
		t.Fatalf("after 1004h + 2004l: %+v", s)
	}
	// xterm modifyOtherKeys (>4;2m) is tracked and reset by >4m, >4n, and RIS.
	tr.feed([]byte("\x1b[>4;2m"))
	if s := tr.snapshot(); s.modifyOtherKeys != 2 || s.unsupportedInputMode {
		t.Fatalf("after modifyOtherKeys 2: %+v", s)
	}
	tr.feed([]byte("\x1b[>4n"))
	if s := tr.snapshot(); s.modifyOtherKeys != 0 || s.unsupportedInputMode {
		t.Fatalf("after modifyOtherKeys >4n disable: %+v", s)
	}
	tr.feed([]byte("\x1b[>4;1m\x1b[>4m"))
	if s := tr.snapshot(); s.modifyOtherKeys != 0 || s.unsupportedInputMode {
		t.Fatalf("after modifyOtherKeys >4m reset: %+v", s)
	}
	// Kitty keyboard protocol push/set/OR/AND-NOT/pop + separate normal/alt stacks.
	tr.feed([]byte("\x1b[>1u\x1b[>5u\x1b[=2;2u"))    // normal stack: [1, 7]
	tr.feed([]byte("\x1b[?1049h\x1b[>3u\x1b[=1;3u")) // alt stack: [2]
	if s := tr.snapshot(); s.unsupportedInputMode || s.normalKittyLen != 2 || s.normalKittyStack[0] != 1 || s.normalKittyStack[1] != 7 || s.altKittyLen != 1 || s.altKittyStack[0] != 2 {
		t.Fatalf("after kitty normal+alt stack ops: %+v", s)
	}
	// Exiting alt screen preserves alt stack and switches back to normal stack;
	// popping on normal affects normal only, and re-entering alt restores alt stack.
	tr.feed([]byte("\x1b[?1049l\x1b[<1u"))
	if s := tr.snapshot(); s.unsupportedInputMode || s.altKittyLen != 1 || s.altKittyStack[0] != 2 || s.normalKittyLen != 1 || s.normalKittyStack[0] != 1 {
		t.Fatalf("after alt exit + normal pop: %+v", s)
	}
	tr.feed([]byte("\x1b[?1049h\x1b[>4u"))
	if s := tr.snapshot(); s.unsupportedInputMode || s.altKittyLen != 2 || s.altKittyStack[0] != 2 || s.altKittyStack[1] != 4 {
		t.Fatalf("after alt re-entry + push: %+v", s)
	}
	tr.feed([]byte("\x1b[?1049l"))
	// Read-only kitty query CSI ? u is ignored cleanly.
	tr.feed([]byte("\x1b[?u"))
	if tr.snapshot().unsupportedInputMode {
		t.Fatal("kitty query CSI ? u must not mark unsupportedInputMode")
	}
	// RIS resets all tracked modes.
	tr.feed([]byte("\x1bc"))
	if s := tr.snapshot(); s.bracketedPaste || s.sendFocus || s.modifyOtherKeys != 0 || s.normalKittyLen != 0 || s.altKittyLen != 0 || s.unsupportedInputMode {
		t.Fatalf("after RIS: %+v", s)
	}
	// Unknown xterm modify* resource (e.g. modifyCursorKeys >1;2m) stays fail-closed until DECSTR.
	tr.feed([]byte("\x1b[>1;2m"))
	if !tr.snapshot().unsupportedInputMode {
		t.Fatal("expected unknown modifyCursorKeys to set unsupportedInputMode")
	}
	tr.feed([]byte("\x1b[!p"))
	if tr.snapshot().unsupportedInputMode {
		t.Fatal("expected DECSTR to clear unsupportedInputMode")
	}
	// Out-of-range kitty flags (>31) stay fail-closed.
	tr.feed([]byte("\x1b[>64u"))
	if !tr.snapshot().unsupportedInputMode {
		t.Fatal("expected out-of-range kitty flags to set unsupportedInputMode")
	}
}

// TestUnifiedCheckpointPreservesModifyOtherKeysAndKittyKeyboard verifies against
// real tmux that coding-agent keyboard modes (\x1b[>4;2m and \x1b[>5u) no longer
// disable checkpoints and are faithfully re-emitted on cold open.
func TestUnifiedCheckpointPreservesModifyOtherKeysAndKittyKeyboard(t *testing.T) {
	t.Parallel()
	fixture := newAdoptionFixture(t, 4)
	fixture.effects.checkpointMinBytes = -1
	fixture.effects.checkpointTriggerBytes = 1 << 30
	gateFile := t.TempDir() + "/kbd"
	cmd := fmt.Sprintf(`sh -c 'stty -echo; printf "PRE-KBD\n"; while [ ! -f %q ]; do sleep 0.05; done; printf "\033[?2004h\033[>4;2m\033[>5u"; j=1; while [ $j -le 300 ]; do printf "\rKBD-CHURN-%%04d-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" "$j"; j=$((j+1)); done; printf "\nKBD-READY\n"; while :; do sleep 1; done'`, gateFile)
	sessionID := fixture.startPaneCommand(t, "cp-kbd", cmd)
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	adoption, err := fixture.effects.AdoptSession(ctx, sessionID)
	if err != nil {
		t.Fatal(err)
	}
	if out, err := tmuxCombinedOutput(fixture.disposable.path, "run-shell", fmt.Sprintf("touch %q", gateFile)); err != nil {
		t.Fatalf("release kbd gate: %v %s", err, out)
	}
	pollUntil(t, 10*time.Second, "kbd marker committed", func() bool {
		return bytes.Contains(fixture.journalBytes(t, adoption.Key), []byte("KBD-READY"))
	})
	if err := fixture.effects.CaptureCheckpointNow(ctx, sessionID); err != nil {
		t.Fatalf("CaptureCheckpointNow with modifyOtherKeys+kitty: %v", err)
	}
	opening, err := fixture.effects.openStreamWithHistory(sessionID, nil, true, nil, 100)
	if err != nil {
		t.Fatalf("openStreamWithHistory: %v", err)
	}
	defer closeOpeningForTest(opening)
	if len(opening.checkpoint) == 0 {
		t.Fatal("expected compacted checkpoint when modifyOtherKeys and kitty keyboard are active")
	}
	if !bytes.Contains(opening.checkpoint, []byte("\x1b[>4;2m")) {
		t.Fatalf("checkpoint dropped modifyOtherKeys \\x1b[>4;2m")
	}
	if !bytes.Contains(opening.checkpoint, []byte("\x1b[>5u")) {
		t.Fatalf("checkpoint dropped kitty keyboard \\x1b[>5u")
	}
	if !bytes.Contains(opening.checkpoint, []byte("\x1b[?2004h")) {
		t.Fatalf("checkpoint dropped bracketed paste \\x1b[?2004h")
	}
}

// TestUnifiedCheckpointCoversAdoptedHistorySubsetWithoutLeakingPreHistory proves
// that a session adopted with a capped history depth (e.g. 5000 on a 30000-line
// tmux pane, modeled here as 30 on an 80-line pane) STILL uses compacted
// checkpoints for every cold-open historyLimit <= adoptedHistoryRows without
// resurrecting excluded older pre-adoption lines, while declining deeper opens.
func TestUnifiedCheckpointCoversAdoptedHistorySubsetWithoutLeakingPreHistory(t *testing.T) {
	t.Parallel()
	fixture := newAdoptionFixture(t, 4)
	fixture.effects.checkpointMinBytes = -1
	fixture.effects.checkpointTriggerBytes = 1 << 30
	gateFile := t.TempDir() + "/subset"
	cmd := fmt.Sprintf(`sh -c 'stty -echo; i=1; while [ $i -le 80 ]; do printf "HIST-LINE-%%03d\n" "$i"; i=$((i+1)); done; printf "HIST-PRE-READY\n"; while [ ! -f %q ]; do sleep 0.05; done; j=1; while [ $j -le 300 ]; do printf "\rSUBSET-CHURN-%%04d-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" "$j"; j=$((j+1)); done; printf "\nPOST-SUBSET-LINE\n"; while :; do sleep 1; done'`, gateFile)
	sessionID := fixture.startPaneCommand(t, "cp-subset", cmd)
	pollUntil(t, 10*time.Second, "pre-adopt lines populated", func() bool {
		out, err := tmuxCombinedOutput(fixture.disposable.path, "capture-pane", "-p", "-S", "-120", "-t", fixture.paneID(t, "cp-subset"))
		return err == nil && bytes.Contains(out, []byte("HIST-PRE-READY"))
	})
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	adoption, err := fixture.effects.AdoptSession(ctx, sessionID, 30)
	if err != nil {
		t.Fatalf("AdoptSession(30): %v", err)
	}
	if out, err := tmuxCombinedOutput(fixture.disposable.path, "run-shell", fmt.Sprintf("touch %q", gateFile)); err != nil {
		t.Fatalf("release subset gate: %v %s", err, out)
	}
	pollUntil(t, 10*time.Second, "post-subset marker committed", func() bool {
		return bytes.Contains(fixture.journalBytes(t, adoption.Key), []byte("POST-SUBSET-LINE"))
	})
	if err := fixture.effects.CaptureCheckpointNow(ctx, sessionID); err != nil {
		t.Fatalf("CaptureCheckpointNow: %v", err)
	}

	// Opening with historyLimit=20 (<= adopted 30) MUST use the checkpoint and
	// must NOT resurrect excluded older rows (HIST-LINE-001).
	openWithin, err := fixture.effects.openStreamWithHistory(sessionID, nil, true, nil, 20)
	if err != nil {
		t.Fatalf("openStreamWithHistory(20): %v", err)
	}
	if len(openWithin.checkpoint) == 0 {
		closeOpeningForTest(openWithin)
		t.Fatal("expected checkpoint for historyLimit=20 <= adoptedHistoryRows=30")
	}
	if bytes.Contains(openWithin.checkpoint, []byte("HIST-LINE-001")) {
		closeOpeningForTest(openWithin)
		t.Fatal("checkpoint resurrected excluded pre-adoption line HIST-LINE-001")
	}
	if !bytes.Contains(openWithin.checkpoint, []byte("POST-SUBSET-LINE")) {
		closeOpeningForTest(openWithin)
		t.Fatal("checkpoint missing POST-SUBSET-LINE")
	}
	closeOpeningForTest(openWithin)

	// Opening with historyLimit=100 (> adopted 30) MUST decline checkpoint so
	// raw replay preserves exact adoption boundary semantics.
	openBeyond, err := fixture.effects.openStreamWithHistory(sessionID, nil, true, nil, 100)
	if err != nil {
		t.Fatalf("openStreamWithHistory(100): %v", err)
	}
	if len(openBeyond.checkpoint) != 0 {
		closeOpeningForTest(openBeyond)
		t.Fatal("checkpoint unexpectedly served for historyLimit=100 > adoptedHistoryRows=30")
	}
	closeOpeningForTest(openBeyond)

	// Growing pane height after a capped adoption pulls rows out of tmux's
	// scrollback onto the screen, shifting the pre-adoption boundary. Subsequent
	// checkpoint captures MUST fail closed rather than resurrecting excluded lines.
	if out, err := tmuxCombinedOutput(fixture.disposable.path, "resize-window", "-t", sessionID, "-y", "36"); err != nil {
		t.Fatalf("resize-window taller: %v %s", err, out)
	}
	if err := fixture.effects.CaptureCheckpointNow(ctx, sessionID); !errors.Is(err, errCheckpointSkipped) {
		t.Fatalf("expected post-resize checkpoint on excludedPreHistory session to fail closed with errCheckpointSkipped, got %v", err)
	}
}

func TestAdoptSessionWithAuthorityRejectsStaleIncarnation(t *testing.T) {
	t.Parallel()
	fixture := newAdoptionFixture(t, 4)
	sessionID := fixture.startPaneCommand(t, "stale-auth", "sh -c 'while :; do sleep 1; done'")
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	// Build a valid authority with the wrong SessionCreated timestamp to model
	// a tmux restart that reused the same session ID.
	kind, value, err := selectorIdentity(fixture.effects.server)
	if err != nil {
		t.Fatalf("selectorIdentity: %v", err)
	}
	inc, err := incarnation(fixture.effects.server)
	if err != nil {
		t.Fatalf("incarnation: %v", err)
	}
	d, err := details(fixture.effects.server, sessionID)
	if err != nil {
		t.Fatalf("details: %v", err)
	}
	staleAuth := &proto.Authority{
		Realm:          "test",
		Server:         fixture.effects.server.Label,
		UID:            inc.UID,
		SelectorKind:   kind,
		SelectorValue:  value,
		BootID:         inc.BootID,
		ServerPID:      inc.ServerPID,
		ServerStart:    inc.ServerStart,
		SessionID:      sessionID,
		SessionCreated: d.Created - 1,
	}
	if _, err := fixture.effects.AdoptSessionWithAuthority(ctx, sessionID, 100, staleAuth); !errors.Is(err, ErrUnifiedAdoptSessionMissing) {
		t.Fatalf("expected stale authority to fail closed with ErrUnifiedAdoptSessionMissing, got %v", err)
	}

	// Matching authority succeeds.
	validAuth := *staleAuth
	validAuth.SessionCreated = d.Created
	if _, err := fixture.effects.AdoptSessionWithAuthority(ctx, sessionID, 100, &validAuth); err != nil {
		t.Fatalf("AdoptSessionWithAuthority with matching authority failed: %v", err)
	}
}

func TestParseCheckpointCaptureRejectsDriftAndFlowControlViolation(t *testing.T) {
	t.Parallel()
	// historySize historyLimit cursorX cursorY alternate panes windows savedX savedY
	validProbe := "0 2000 0 0 0 1 1 0 0"
	// 11 mode flags + scrollTop scrollBottom columns rows + bracket_paste_flag token
	validModes := "1 0 0 0 0 1 0 0 0 0 0 0 23 80 24 b"
	base := []string{
		"4242|control-mode,utf8\n",
		"",
		validProbe + "\n",
		"hello\n" + strings.Repeat("\n", 23),
		"",
		"",
		validModes + "\n",
		validProbe + "\n",
	}
	cp, err := parseCheckpointCapture(base, 4242, nil)
	if err != nil {
		t.Fatalf("valid capture rejected: %v", err)
	}
	if cp.geometry != (unifiedjournal.Geometry{Columns: 80, Rows: 24}) {
		t.Fatalf("unexpected geometry: %+v", cp.geometry)
	}

	// Drift (PRE != POST) must fail closed.
	_, err = parseCheckpointCapture(base, 4242, func(post string) string { return post + " 1" })
	if !errors.Is(err, errUnifiedAdoptDrift) {
		t.Fatalf("expected drift rejection, got %v", err)
	}

	// Flow-control violation (pause-after flag) must fail closed with ErrUnifiedObserverFlowControl.
	flowViolated := append([]string(nil), base...)
	flowViolated[0] = "4242|control-mode,pause-after=5\n"
	if _, err := parseCheckpointCapture(flowViolated, 4242, nil); !errors.Is(err, ErrUnifiedObserverFlowControl) {
		t.Fatalf("expected flow-control rejection, got %v", err)
	}

	// Multi-window must fail closed.
	multiWin := append([]string(nil), base...)
	multiWin[2] = "0 2000 0 0 0 1 2 0 0\n"
	multiWin[7] = multiWin[2]
	if _, err := parseCheckpointCapture(multiWin, 4242, nil); !errors.Is(err, ErrUnifiedAdoptMultiWindow) {
		t.Fatalf("expected multi-window rejection, got %v", err)
	}
}

func TestParseAdoptionModesBracketPasteFlagAndBootstrap(t *testing.T) {
	t.Parallel()
	const prefix = "1 0 0 0 0 1 0 0 0 0 0 0 23 80 24"

	// 1. b = unknown (older tmux < 3.8): known=false, bootstrap emits neither 2004h nor 2004l.
	mUnknown, err := parseAdoptionModes(prefix + " b")
	if err != nil || mUnknown.bracketPasteKnown || mUnknown.bracketPaste {
		t.Fatalf("b (unknown): got modes=%+v err=%v", mUnknown, err)
	}
	bootUnk, _, err := synthesizeAdoptionBootstrap([]string{"hi"}, "", 2, 0, mUnknown)
	if err != nil || bytes.Contains(bootUnk, []byte("\x1b[?2004h")) || bytes.Contains(bootUnk, []byte("\x1b[?2004l")) {
		t.Fatalf("unknown bracket paste emitted explicit 2004 sequence: err=%v boot=%q", err, bootUnk)
	}

	// 2. b0 = off: known=true, bracketPaste=false, bootstrap emits \x1b[?2004l (and tab stops parse cleanly).
	mOff, err := parseAdoptionModes(prefix + " b0 8,16")
	if err != nil || !mOff.bracketPasteKnown || mOff.bracketPaste || len(mOff.tabs) != 2 {
		t.Fatalf("b0 (off): got modes=%+v err=%v", mOff, err)
	}
	bootOff, _, err := synthesizeAdoptionBootstrap([]string{"hi"}, "", 2, 0, mOff)
	if err != nil || !bytes.Contains(bootOff, []byte("\x1b[?2004l")) || bytes.Contains(bootOff, []byte("\x1b[?2004h")) {
		t.Fatalf("b0 bootstrap did not emit ?2004l: err=%v boot=%q", err, bootOff)
	}

	// 3. b1 = on: known=true, bracketPaste=true, bootstrap emits \x1b[?2004h which seeds decModeTracker!
	mOn, err := parseAdoptionModes(prefix + " b1")
	if err != nil || !mOn.bracketPasteKnown || !mOn.bracketPaste {
		t.Fatalf("b1 (on): got modes=%+v err=%v", mOn, err)
	}
	bootOn, _, err := synthesizeAdoptionBootstrap([]string{"hi"}, "", 2, 0, mOn)
	if err != nil || !bytes.Contains(bootOn, []byte("\x1b[?2004h")) {
		t.Fatalf("b1 bootstrap did not emit ?2004h: err=%v boot=%q", err, bootOn)
	}
	var tr decModeTracker
	tr.feed(bootOn)
	if !tr.snapshot().bracketedPaste {
		t.Fatal("decModeTracker did not seed bracketedPaste=true from b1 bootstrap")
	}

	// 4. Checkpoint synthesize respects authoritative tmux b0 over stale tracker true,
	// and falls back to tracker true when tmux returned b (unknown).
	cpKnownOff := &unifiedCheckpoint{
		activeRows: make([]string, 24),
		modes:      mOff,
		inputModes: decModeSnapshot{bracketedPaste: true},
	}
	cpOutOff, _, err := cpKnownOff.synthesize(0)
	if err != nil || bytes.Contains(cpOutOff, []byte("\x1b[?2004h")) || !bytes.Contains(cpOutOff, []byte("\x1b[?2004l")) {
		t.Fatalf("checkpoint with authoritative b0 emitted stale ?2004h: err=%v", err)
	}
	cpUnknown := &unifiedCheckpoint{
		activeRows: make([]string, 24),
		modes:      mUnknown,
		inputModes: decModeSnapshot{bracketedPaste: true},
	}
	cpOutUnk, _, err := cpUnknown.synthesize(0)
	if err != nil || !bytes.Contains(cpOutUnk, []byte("\x1b[?2004h")) {
		t.Fatalf("checkpoint with unknown b did not fall back to tracker ?2004h: err=%v", err)
	}

	// 5. Malformed bracket-paste tokens must be rejected.
	for _, bad := range []string{"", "x", "b2", "btrue", "1"} {
		if _, err := parseAdoptionModes(strings.TrimSpace(prefix + " " + bad)); err == nil {
			t.Fatalf("malformed bracket paste token %q was accepted", bad)
		}
	}
}

func TestAdoptionPreservesPreExistingBracketPasteMode(t *testing.T) {
	t.Parallel()
	fixture := newAdoptionFixture(t, 4)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	// Create a pane that turns on DECSET 2004 BEFORE adoption starts (simulating
	// a pre-existing agent/shell session adopted after a broker restart), then
	// produces compactable overwrite churn after adoption so a real checkpoint is
	// served on cold open without re-emitting ?2004h.
	gateFile := t.TempDir() + "/ready"
	churnGate := t.TempDir() + "/churn"
	cmd := fmt.Sprintf(`sh -c 'stty -echo; printf "\033[?2004hBP-READY\n"; touch %q; while [ ! -f %q ]; do sleep 0.05; done; j=1; while [ $j -le 300 ]; do printf "\rCHURN-%%04d-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" "$j"; j=$((j+1)); done; printf "\nBP-CHURN-DONE\n"; while :; do sleep 1; done'`, gateFile, churnGate)
	sessionID := fixture.startPaneCommand(t, "bp-pre", cmd)
	pollUntil(t, 5*time.Second, "pre-existing bracketed paste ready", func() bool {
		_, err := os.Stat(gateFile)
		return err == nil
	})
	// Check whether the installed tmux supports #{bracket_paste_flag} (3.8+ vs 3.4).
	flagOut, err := tmuxCombinedOutput(fixture.disposable.path, "display-message", "-p", "-t", sessionID, "b#{bracket_paste_flag}")
	if err != nil {
		t.Fatalf("probe bracket_paste_flag: %v %s", err, flagOut)
	}
	flagStr := strings.TrimSpace(string(flagOut))
	if flagStr == "b" {
		t.Skip("installed tmux does not expose #{bracket_paste_flag}; unknown fallback covered by unit test")
	}
	if flagStr != "b1" {
		t.Fatalf("expected tmux pane bracket_paste_flag=b1, got %q", flagStr)
	}

	fixture.effects.checkpointMinBytes = -1
	fixture.effects.checkpointTriggerBytes = 1 << 30
	adoption, err := fixture.effects.AdoptSession(ctx, sessionID)
	if err != nil {
		t.Fatalf("AdoptSession: %v", err)
	}
	if !bytes.Contains(fixture.journalBytes(t, adoption.Key), []byte("\x1b[?2004h")) {
		t.Fatalf("adopted bootstrap dropped pre-existing bracketed paste mode \\x1b[?2004h")
	}

	// Trigger overwrite churn so a real compacted checkpoint is served on cold open,
	// and verify the checkpoint preserves bracketed paste mode on tmux 3.8a!
	if out, err := tmuxCombinedOutput(fixture.disposable.path, "run-shell", fmt.Sprintf("touch %q", churnGate)); err != nil {
		t.Fatalf("release churn gate: %v %s", err, out)
	}
	pollUntil(t, 10*time.Second, "bp churn done", func() bool {
		return bytes.Contains(fixture.journalBytes(t, adoption.Key), []byte("BP-CHURN-DONE"))
	})
	if err := fixture.effects.CaptureCheckpointNow(ctx, sessionID); err != nil {
		t.Fatalf("CaptureCheckpointNow: %v", err)
	}
	opening, err := fixture.effects.openStreamWithHistory(sessionID, nil, true, nil, 50)
	if err != nil {
		t.Fatalf("openStreamWithHistory after checkpoint: %v", err)
	}
	defer closeOpeningForTest(opening)
	if len(opening.checkpoint) == 0 {
		t.Fatal("expected non-empty compacted checkpoint")
	}
	if !bytes.Contains(opening.checkpoint, []byte("\x1b[?2004h")) {
		t.Fatalf("checkpoint dropped pre-existing bracketed paste mode \\x1b[?2004h")
	}

	// Verify adoption with bracketed paste explicitly OFF emits \x1b[?2004l (not ?2004h).
	gateOff := t.TempDir() + "/ready-off"
	cmdOff := fmt.Sprintf(`sh -c 'stty -echo; printf "\033[?2004lBP-OFF\n"; touch %q; while :; do sleep 1; done'`, gateOff)
	sessionOff := fixture.startPaneCommand(t, "bp-off", cmdOff)
	pollUntil(t, 5*time.Second, "bracketed paste off ready", func() bool {
		_, err := os.Stat(gateOff)
		return err == nil
	})
	adoptOff, err := fixture.effects.AdoptSession(ctx, sessionOff)
	if err != nil {
		t.Fatalf("AdoptSession (off): %v", err)
	}
	bootOff := fixture.journalBytes(t, adoptOff.Key)
	if !bytes.Contains(bootOff, []byte("\x1b[?2004l")) || bytes.Contains(bootOff, []byte("\x1b[?2004h")) {
		t.Fatalf("adopted off bootstrap did not preserve ?2004l")
	}
}
