// In-generation compacted snapshot checkpoints for fast cold opens and
// per-client scrollback trimming.
//
// Long-running coding-agent and TUI sessions accumulate megabytes of redundant
// redraws inside an 8 MiB journal generation while the visible screen plus
// scrollback fits in tens of kilobytes. A checkpoint runs a two-phase atomic
// capture:
//
//  1. On the session's control-mode observer, one synchronous in-memory
//     command-queue composite (PRE probe -> buffer-only captures into private
//     named tmux buffers -> modes probe -> POST probe) captures the exact
//     screen, scrollback, saved alternate screen, and pending parser prefix
//     with ZERO disk I/O (no CMD_RETURN_WAIT yield) and ZERO scrollback bytes
//     written to the control-mode PTY (so arbitrary screen text like "%begin "
//     can never break control-mode framing). Right at the final %end — strictly
//     before routing post-boundary %output — it enqueues a FIFO boundary fence
//     on the retention manager to bind the exact committed (sequence, offset)
//     and tracked DEC private modes.
//  2. Off both the observer loop and retention managerLoop, the checkpoint
//     goroutine drains the immutable tmux buffers to broker-private 0700 temp
//     files via save-buffer/delete-buffer, validates and accounts memory under
//     the copy budget, and installs the checkpoint under journalMu only if the
//     generation is still UnifiedEligible.
package broker

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"persea-terminal/internal/controlmode"
	"persea-terminal/internal/unifiedjournal"
)

const (
	// defaultCheckpointTriggerBytes is how much uncompacted raw output a
	// generation accumulates past its previous checkpoint (or byte zero)
	// before triggering a proactive background checkpoint.
	defaultCheckpointTriggerBytes int64 = 512 << 10
	// defaultCheckpointMinInterval throttles proactive checkpoint captures so a
	// continuous output flood cannot saturate tmux control mode.
	defaultCheckpointMinInterval = 5 * time.Second
	// defaultCheckpointDebounce waits briefly after crossing triggerBytes so a
	// multi-megabyte burst finishes before the checkpoint captures its end.
	defaultCheckpointDebounce = 250 * time.Millisecond
	// defaultCheckpointMaxDelay caps debounce deferral during steady output so
	// a checkpoint still fires promptly after a large burst.
	defaultCheckpointMaxDelay = 600 * time.Millisecond
	// defaultCheckpointRetryInterval is the shorter backoff after a transient
	// capture failure (e.g. drift during a burst) before trying again.
	defaultCheckpointRetryInterval = 2 * time.Second
	// defaultCheckpointMinBytes keeps small journals on untouched raw byte-zero
	// replay while engaging compacted checkpoints once raw replay grows large.
	defaultCheckpointMinBytes int64 = 512 << 10
	// checkpointCompositeBlocks is the exact sub-command count of
	// checkpointCompositeLine (10 synchronous in-memory tmux sub-commands).
	checkpointCompositeBlocks = 10
)

var (
	errCheckpointSkipped = errors.New("checkpoint capture skipped")
)

type checkpointBoundaryResult struct {
	cursor             unifiedjournal.CommittedCursor
	modes              decModeSnapshot
	clientList         string
	normalizeOut       string
	preProbe           string
	modesProbe         string
	postProbe          string
	observerPID        int
	excludedPreHistory bool
	err                error
}

type unifiedDevCheckpoint struct {
	key       unifiedjournal.PaneKey
	activeBuf string
	savedBuf  string
	pendBuf   string
	sentinel  string
	settled   chan checkpointBoundaryResult
}

type unifiedCheckpoint struct {
	key                unifiedjournal.PaneKey
	sequence           int64
	offset             int64
	geometry           unifiedjournal.Geometry
	activeRows         []string
	savedRows          []string
	pending            string
	probe              adoptionProbe
	modes              adoptionModes
	bracketedPaste     bool
	sendFocus          bool
	excludedPreHistory bool
	chargeBytes        int64
	capturedAt         time.Time
}

func (effects *UnifiedDevPaneEffects) effectiveCheckpointTriggerBytes() int64 {
	if effects.checkpointTriggerBytes > 0 {
		return effects.checkpointTriggerBytes
	}
	return defaultCheckpointTriggerBytes
}

func (effects *UnifiedDevPaneEffects) effectiveCheckpointMinInterval() time.Duration {
	if effects.checkpointMinInterval > 0 {
		return effects.checkpointMinInterval
	}
	if effects.checkpointMinInterval < 0 {
		return 0
	}
	return defaultCheckpointMinInterval
}

func (effects *UnifiedDevPaneEffects) effectiveCheckpointMinBytes() int64 {
	if effects.checkpointMinBytes > 0 {
		return effects.checkpointMinBytes
	}
	if effects.checkpointMinBytes < 0 {
		return 0
	}
	return defaultCheckpointMinBytes
}

func checkpointNonce() (string, error) {
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(raw[:]), nil
}

// checkpointCompositeLine runs 10 strictly synchronous, in-memory tmux
// sub-commands in one command-queue run on the control-mode observer:
// client flag check, subscription normalization, PRE probe, three buffer-only
// capture sub-commands (active, saved alternate, pending prefix), modes
// probe, and POST probe. No scrollback bytes touch the control PTY and no file
// I/O yields the tmux event loop between PRE and POST.
func checkpointCompositeLine(pane, activeBuf, savedBuf, pendBuf, sentinel string, historyRows int) string {
	const probe = "#{history_size} #{history_limit} #{cursor_x} #{cursor_y} #{alternate_on} #{window_panes} #{session_windows} #{?alternate_on,#{alternate_saved_x},0} #{?alternate_on,#{alternate_saved_y},0}"
	const modes = "#{cursor_flag} #{insert_flag} #{keypad_cursor_flag} #{keypad_flag} #{origin_flag} #{wrap_flag} #{mouse_standard_flag} #{mouse_button_flag} #{mouse_all_flag} #{mouse_utf8_flag} #{mouse_sgr_flag} #{scroll_region_upper} #{scroll_region_lower} #{pane_width} #{pane_height} #{pane_tabs}"
	target := shellQuote(pane)
	qActiveBuf, qSavedBuf, qPendBuf := shellQuote(activeBuf), shellQuote(savedBuf), shellQuote(pendBuf)
	qSentinel := shellQuote(sentinel)
	return strings.Join([]string{
		"list-clients -F " + shellQuote("#{client_pid}|#{client_flags}"),
		"refresh-client -A " + shellQuote(pane+":on"),
		"display-message -p -t " + target + " " + shellQuote(probe),
		"capture-pane -e -N -S -" + strconv.Itoa(historyRows) + " -E - -t " + target + " -b " + qActiveBuf,
		"set-buffer -b " + qSavedBuf + " " + qSentinel,
		"capture-pane -a -q -e -N -t " + target + " -b " + qSavedBuf,
		"set-buffer -b " + qPendBuf + " " + qSentinel,
		"capture-pane -P -t " + target + " -b " + qPendBuf,
		"display-message -p -t " + target + " " + shellQuote(modes),
		"display-message -p -t " + target + " " + shellQuote(probe),
	}, " ; ") + "\n"
}

func readBoundedCheckpointFile(path string, maxBytes int) (string, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, int64(maxBytes)+1))
	if err != nil {
		return "", err
	}
	if len(data) > maxBytes {
		return "", errRecordingTransients
	}
	return string(data), nil
}

func checkpointStoredBytes(activeRows, savedRows []string, pending string) int64 {
	var total int64 = 512 + int64(len(pending))
	for _, row := range activeRows {
		total += int64(len(row)) + 16
	}
	for _, row := range savedRows {
		total += int64(len(row)) + 16
	}
	return unifiedjournal.AllocationCharge(total)
}

// parseCheckpointCapture validates the 8 logical capture parts (client list,
// normalize output, PRE probe, active capture, saved capture, pending bytes,
// modes probe, POST probe) and builds a structured checkpoint without mutating
// any journal.
func parseCheckpointCapture(responses []string, observerPID int, tamper func(string) string) (*unifiedCheckpoint, error) {
	if len(responses) != adoptionCompositeBlocks {
		return nil, errRecordingInitial
	}
	if err := rejectObserverClientInventory(responses[0], observerPID); err != nil {
		return nil, err
	}
	if strings.TrimSpace(responses[1]) != "" {
		return nil, errRecordingInitial
	}
	pre, post := strings.TrimSpace(responses[2]), strings.TrimSpace(responses[7])
	if tamper != nil {
		post = tamper(post)
	}
	probe, err := parseAdoptionProbe(pre)
	if err != nil {
		return nil, err
	}
	switch {
	case probe.windows != 1:
		return nil, ErrUnifiedAdoptMultiWindow
	case probe.panes != 1:
		return nil, ErrUnifiedAdoptMultiPane
	}
	if pre != post {
		return nil, errUnifiedAdoptDrift
	}
	modes, err := parseAdoptionModes(strings.TrimSpace(responses[6]))
	if err != nil {
		return nil, err
	}
	pending := strings.Clone(strings.TrimSuffix(responses[5], "\n"))
	rawActive := parseAdoptionCapture(responses[3])
	activeRows := make([]string, len(rawActive))
	for i, row := range rawActive {
		activeRows[i] = strings.Clone(row)
	}
	var savedRows []string
	switch probe.alternate {
	case 0:
		if strings.TrimSuffix(responses[4], "\n") != "" {
			return nil, errRecordingInitial
		}
	case 1:
		if uint64(probe.savedX) == 1<<32-1 && uint64(probe.savedY) == 1<<32-1 {
			probe.savedX, probe.savedY = 0, 0
		}
		rawSaved := parseAdoptionCapture(responses[4])
		savedRows = make([]string, len(rawSaved))
		for i, row := range rawSaved {
			savedRows[i] = strings.Clone(row)
		}
	default:
		return nil, errRecordingInitial
	}
	cp := &unifiedCheckpoint{
		geometry:    unifiedjournal.Geometry{Columns: modes.columns, Rows: modes.rows},
		activeRows:  activeRows,
		savedRows:   savedRows,
		pending:     pending,
		probe:       probe,
		modes:       modes,
		chargeBytes: checkpointStoredBytes(activeRows, savedRows, pending),
		capturedAt:  time.Now(),
	}
	if cp.chargeBytes > int64(adoptionBootstrapCapBytes) {
		return nil, errRecordingTransients
	}
	return cp, nil
}

// trimsHistory reports whether rendering this checkpoint with historyLimit
// drops captured scrollback rows above the visible screen.
func (cp *unifiedCheckpoint) trimsHistory(historyLimit int) bool {
	if cp == nil || historyLimit < 0 {
		return false
	}
	return len(cp.activeRows) > historyLimit+cp.modes.rows
}

// coversHistory reports whether this checkpoint faithfully covers historyLimit
// without resurrecting pre-adoption excluded rows or silently discarding
// scrollback that the journal still holds past tmux's history-limit or the
// capture row cap.
func (cp *unifiedCheckpoint) coversHistory(historyLimit int) bool {
	if cp == nil {
		return false
	}
	if cp.excludedPreHistory && historyLimit != 0 {
		return false
	}
	capturedHistory := len(cp.activeRows) - cp.modes.rows
	if capturedHistory < 0 {
		capturedHistory = 0
	}
	// If the client requested an explicit depth that fits inside the scrollback
	// rows this checkpoint actually holds, the checkpoint covers 100% of what
	// the client asked for regardless of older tmux evictions.
	if historyLimit >= 0 && historyLimit <= capturedHistory {
		return true
	}
	// Otherwise the client wants more rows than capturedHistory (or unbounded).
	// Decline if the capture row cap truncated tmux history, or if tmux's
	// history_size is near history_limit (tmux's grid_collect_history evicts in
	// ~10% batches plus screen height, leaving history_size slightly below
	// history_limit — e.g. 1977 of 2000 — even after evicting thousands of rows).
	if cp.probe.historySize >= adoptionHistoryCapRows {
		return false
	}
	if cp.probe.historyLimit > 0 {
		evictMargin := cp.probe.historyLimit/10 + cp.modes.rows + 16
		if cp.probe.historySize+evictMargin >= cp.probe.historyLimit {
			return false
		}
	}
	return true
}

// estimatedSynthesizedBytes returns a conservative upper bound on the byte
// length of cp.synthesize(historyLimit) so reader budget reservation runs
// before allocating the synthesized slice.
func (cp *unifiedCheckpoint) estimatedSynthesizedBytes(historyLimit int) int64 {
	if cp == nil {
		return 0
	}
	rows := cp.activeRows
	if historyLimit >= 0 {
		keep := historyLimit + cp.modes.rows
		if len(rows) > keep {
			rows = rows[len(rows)-keep:]
		}
	}
	var total int64 = 4096 + int64(len(cp.pending))
	for _, row := range rows {
		total += int64(len(row)) + 4
	}
	for _, row := range cp.savedRows {
		total += int64(len(row)) + 4
	}
	if total > int64(adoptionBootstrapCapBytes) {
		return int64(adoptionBootstrapCapBytes)
	}
	return total
}

// synthesize renders this checkpoint trimmed to historyLimit rows above the
// visible screen, preserving DEC private input modes (bracketed paste, focus
// reporting) tracked up through the checkpoint boundary.
func (cp *unifiedCheckpoint) synthesize(historyLimit int) ([]byte, bool, error) {
	if cp == nil {
		return nil, false, errRecordingInitial
	}
	rows := cp.activeRows
	var out []byte
	var trimmed bool
	var err error
	switch cp.probe.alternate {
	case 0:
		if historyLimit >= 0 {
			keep := historyLimit + cp.modes.rows
			if len(rows) > keep {
				rows = rows[len(rows)-keep:]
			}
		}
		out, trimmed, err = synthesizeAdoptionBootstrap(rows, cp.pending, cp.probe.cursorX, cp.probe.cursorY, cp.modes)
	case 1:
		if len(rows) < cp.modes.rows {
			return nil, false, errRecordingInitial
		}
		if historyLimit >= 0 {
			histCount := len(rows) - cp.modes.rows
			if histCount > historyLimit {
				trimmedRows := make([]string, 0, historyLimit+cp.modes.rows)
				trimmedRows = append(trimmedRows, rows[histCount-historyLimit:histCount]...)
				trimmedRows = append(trimmedRows, rows[histCount:]...)
				rows = trimmedRows
			}
		}
		out, trimmed, err = synthesizeAdoptionBootstrap(rows, cp.pending, cp.probe.cursorX, cp.probe.cursorY, cp.modes, adoptionAlternate{
			rows: cp.savedRows, cursorX: cp.probe.savedX, cursorY: cp.probe.savedY,
		})
	default:
		return nil, false, errRecordingInitial
	}
	if err != nil {
		return nil, false, err
	}
	if cp.bracketedPaste || cp.sendFocus {
		var suffix []byte
		if cp.bracketedPaste {
			suffix = append(suffix, "\x1b[?2004h"...)
		}
		if cp.sendFocus {
			suffix = append(suffix, "\x1b[?1004h"...)
		}
		if len(out)+len(suffix) > adoptionBootstrapCapBytes {
			return nil, true, errRecordingTransients
		}
		out = append(out, suffix...)
	}
	return out, trimmed, nil
}

// captureCheckpoint executes Phase 1 on the session's control-mode observer:
// one synchronous in-memory tmux capture composite into private named buffers,
// followed immediately at the final %end (before routing post-boundary %output)
// by a non-blocking FIFO retention boundary that records the exact committed
// cursor and DEC mode snapshot.
func (unit *unifiedDevUnit) captureCheckpoint(ctx context.Context, decoder *controlmode.Decoder, read <-chan []byte, readResult *observerReadResult, request unifiedDevCommand) (error, bool) {
	var batch controlmode.EventBatch
	defer batch.Release()
	effects := unit.owner
	cpReq := request.checkpoint
	finishSettled := func(res checkpointBoundaryResult) {
		if cpReq.settled != nil {
			select {
			case cpReq.settled <- res:
			default:
			}
		}
	}
	if unit.holder == nil {
		finishSettled(checkpointBoundaryResult{err: errCheckpointSkipped})
		return errCheckpointSkipped, false
	}
	unit.holder.mu.Lock()
	live := unit.holder.committed && !unit.holder.aborted && unit.holder.rotation == nil
	witness := unit.holder.witness
	excludedPreHistory := unit.holder.excludedPreHistory
	unit.holder.mu.Unlock()
	if !live || journalKey(witness) != cpReq.key {
		finishSettled(checkpointBoundaryResult{err: errCheckpointSkipped})
		return errCheckpointSkipped, false
	}
	line := checkpointCompositeLine(witness.Pane, cpReq.activeBuf, cpReq.savedBuf, cpReq.pendBuf, cpReq.sentinel, adoptionHistoryCapRows)
	if _, err := io.WriteString(unit.ptmx, line); err != nil {
		finishSettled(checkpointBoundaryResult{err: err})
		return err, true
	}
	remaining := checkpointCompositeBlocks
	responses := make([]string, 0, checkpointCompositeBlocks)
	response := recordingResponse{owner: unit.memory}
	defer response.release()
	var captureErr error
	for {
		select {
		case <-ctx.Done():
			finishSettled(checkpointBoundaryResult{err: ctx.Err()})
			return ctx.Err(), true
		case <-readResult.done():
			err := readResult.err
			finishSettled(checkpointBoundaryResult{err: err})
			return err, true
		case chunk := <-read:
			// Refresh the observer's stage timestamp on every arriving chunk so
			// an actively draining capture is not misclassified as stalled.
			unit.progress.setStage(observerStageCommand)
			events, err := batch.Feed(decoder, chunk)
			if err != nil {
				finishSettled(checkpointBoundaryResult{err: err})
				return err, true
			}
			for _, event := range events {
				if err := observerFlowControlFault(event); err != nil {
					finishSettled(checkpointBoundaryResult{err: err})
					return err, true
				}
			}
			for index, event := range events {
				switch event.Kind {
				case controlmode.EventCommandResponse:
					if captureErr == nil {
						if err := response.Write(event.Data); err != nil {
							captureErr = err
							response.Reset()
						}
					}
				case controlmode.EventCommandError:
					for _, rest := range events[index+1:] {
						if consumeErr := effects.consumeObserverEvent(rest); consumeErr != nil {
							finishSettled(checkpointBoundaryResult{err: consumeErr})
							return consumeErr, true
						}
					}
					finishSettled(checkpointBoundaryResult{err: errCheckpointSkipped})
					return errCheckpointSkipped, false
				case controlmode.EventCommandEnd:
					if captureErr == nil {
						responses = append(responses, response.String())
					}
					response.Reset()
					remaining--
					if remaining != 0 {
						continue
					}
					var boundaryErr error
					switch {
					case captureErr != nil:
						boundaryErr = captureErr
					case len(responses) != checkpointCompositeBlocks:
						boundaryErr = errRecordingInitial
					default:
						// Validate flow-control flags and PRE==POST immediately
						// before enqueuing the retention boundary.
						if err := rejectObserverClientInventory(responses[0], unit.process.Process.Pid); err != nil {
							boundaryErr = err
						} else if strings.TrimSpace(responses[2]) != strings.TrimSpace(responses[9]) {
							boundaryErr = errUnifiedAdoptDrift
						} else {
							meta := checkpointBoundaryResult{
								clientList:         strings.Clone(responses[0]),
								normalizeOut:       strings.Clone(responses[1]),
								preProbe:           strings.Clone(responses[2]),
								modesProbe:         strings.Clone(responses[8]),
								postProbe:          strings.Clone(responses[9]),
								observerPID:        unit.process.Process.Pid,
								excludedPreHistory: excludedPreHistory,
							}
							boundaryErr = effects.enqueueCheckpointBoundary(cpReq.key, meta, cpReq.settled)
						}
					}
					if boundaryErr != nil {
						finishSettled(checkpointBoundaryResult{err: boundaryErr})
					}
					for _, rest := range events[index+1:] {
						if consumeErr := effects.consumeObserverEvent(rest); consumeErr != nil {
							return consumeErr, true
						}
					}
					return boundaryErr, errors.Is(boundaryErr, ErrUnifiedObserverFlowControl)
				case controlmode.EventCommandBegin:
				default:
					if err := effects.consumeObserverEvent(event); err != nil {
						finishSettled(checkpointBoundaryResult{err: err})
						return err, true
					}
				}
			}
		}
	}
}

func (effects *UnifiedDevPaneEffects) enqueueCheckpointBoundary(key unifiedjournal.PaneKey, meta checkpointBoundaryResult, settled chan checkpointBoundaryResult) error {
	observer := effects.initialObserver()
	if observer == nil {
		return errCheckpointSkipped
	}
	registry := observer.recordingRegistry()
	if registry == nil || registry.retention == nil {
		return errCheckpointSkipped
	}
	_, err := registry.retention.startBoundaryWithCallback(key, "checkpoint", func(boundKey unifiedjournal.PaneKey, modes decModeSnapshot, flushErr error) {
		res := meta
		res.modes = modes
		if flushErr != nil {
			res.err = flushErr
		} else if modes.unsupportedInputMode {
			res.err = errCheckpointSkipped
		} else {
			effects.journalMu.Lock()
			if !effects.realm.UnifiedEligible(boundKey) {
				res.err = unifiedjournal.ErrInvalidated
			} else {
				res.cursor = effects.realm.CommittedCursor(boundKey)
				if res.cursor.Sequence <= 0 {
					res.err = errCheckpointSkipped
				}
			}
			effects.journalMu.Unlock()
		}
		if settled != nil {
			select {
			case settled <- res:
			default:
			}
		}
	})
	return err
}

func (effects *UnifiedDevPaneEffects) reserveCheckpointCopy(bytes int64) bool {
	if bytes <= 0 {
		return true
	}
	effects.copies.mu.Lock()
	defer effects.copies.mu.Unlock()
	if !effects.copies.available(bytes) {
		return false
	}
	effects.copies.charge(bytes)
	return true
}

func (effects *UnifiedDevPaneEffects) releaseCheckpointCopy(bytes int64) {
	if bytes <= 0 {
		return
	}
	effects.copies.mu.Lock()
	effects.copies.charge(-bytes)
	effects.copies.mu.Unlock()
}

// maybeScheduleCheckpointLocked schedules one non-blocking background
// checkpoint when a generation has accumulated enough uncompacted output since
// its last checkpoint. Caller holds subscriberMu.
func (effects *UnifiedDevPaneEffects) maybeScheduleCheckpointLocked(key unifiedjournal.PaneKey, event unifiedjournal.Event) {
	if event.Kind != unifiedjournal.RecordOutput || event.End <= 0 {
		return
	}
	if effects.checkpointInFlight[key] {
		return
	}
	lastOffset := effects.checkpointLastOffset[key]
	if event.End-lastOffset < effects.effectiveCheckpointTriggerBytes() {
		return
	}
	now := effects.freshnessClock()
	if minInterval := effects.effectiveCheckpointMinInterval(); minInterval > 0 {
		if last := effects.checkpointLastAttempt[key]; !last.IsZero() && now.Sub(last) < minInterval {
			return
		}
	}
	if effects.checkpointInFlight == nil {
		effects.checkpointInFlight = make(map[unifiedjournal.PaneKey]bool)
	}
	if effects.checkpointLastAttempt == nil {
		effects.checkpointLastAttempt = make(map[unifiedjournal.PaneKey]time.Time)
	}
	effects.checkpointInFlight[key] = true
	effects.checkpointLastAttempt[key] = now
	debounce := defaultCheckpointDebounce
	maxDelay := defaultCheckpointMaxDelay
	if effects.checkpointMinInterval < 0 {
		debounce = 0
		maxDelay = 0
	}
	go effects.runBackgroundCheckpoint(key, debounce, maxDelay)
}

func (effects *UnifiedDevPaneEffects) runBackgroundCheckpoint(key unifiedjournal.PaneKey, debounce, maxDelay time.Duration) {
	var err error
	defer func() {
		effects.subscriberMu.Lock()
		delete(effects.checkpointInFlight, key)
		// On a transient failure (such as drift mid-burst), allow an earlier
		// retry instead of waiting the full success cooldown.
		if err != nil && effects.checkpointLastAttempt != nil {
			if minInterval := effects.effectiveCheckpointMinInterval(); minInterval > defaultCheckpointRetryInterval {
				effects.checkpointLastAttempt[key] = effects.freshnessClock().Add(-(minInterval - defaultCheckpointRetryInterval))
			}
		}
		effects.subscriberMu.Unlock()
	}()
	// Wait briefly for an active output burst to subside (bounded by maxDelay)
	// so one checkpoint captures the end of the burst rather than its midpoint.
	if debounce > 0 {
		deadline := time.Now().Add(maxDelay)
		effects.subscriberMu.Lock()
		lastSeq := effects.publishedSequence[key]
		effects.subscriberMu.Unlock()
		for {
			wait := debounce
			if rem := time.Until(deadline); rem < wait {
				wait = rem
			}
			if wait <= 0 {
				break
			}
			time.Sleep(wait)
			effects.subscriberMu.Lock()
			curSeq := effects.publishedSequence[key]
			effects.subscriberMu.Unlock()
			if curSeq == lastSeq || !time.Now().Before(deadline) {
				break
			}
			lastSeq = curSeq
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for attempt := 0; attempt < 3; attempt++ {
		if attempt > 0 {
			select {
			case <-time.After(time.Duration(attempt) * 75 * time.Millisecond):
			case <-ctx.Done():
				err = ctx.Err()
				return
			}
		}
		err = effects.captureCheckpointForKey(ctx, key)
		if !errors.Is(err, errUnifiedAdoptDrift) {
			return
		}
	}
}

// CaptureCheckpointNow captures and installs a compacted checkpoint for the
// active generation of sessionID and waits for its FIFO retention boundary and
// installation to settle. Intended for tests and explicit compaction requests.
func (effects *UnifiedDevPaneEffects) CaptureCheckpointNow(ctx context.Context, sessionID string) error {
	effects.mu.Lock()
	key, ok := effects.active[sessionID]
	effects.mu.Unlock()
	if !ok {
		return errors.New("unified target is not journal-ready")
	}
	return effects.captureCheckpointForKey(ctx, key)
}

func (effects *UnifiedDevPaneEffects) captureCheckpointForKey(ctx context.Context, key unifiedjournal.PaneKey) error {
	effects.mu.Lock()
	if effects.observerStopped || effects.rotation != nil || effects.active[key.Session] != key {
		effects.mu.Unlock()
		return errCheckpointSkipped
	}
	unit := effects.units[key.Session]
	effects.mu.Unlock()
	if unit == nil {
		return errCheckpointSkipped
	}
	nonce, err := checkpointNonce()
	if err != nil {
		return err
	}
	activeBuf := "persea_cp_a_" + nonce[:16]
	savedBuf := "persea_cp_s_" + nonce[:16]
	pendBuf := "persea_cp_p_" + nonce[:16]
	sentinel := "PERSEA_CP_EMPTY_" + nonce
	buffersSaved := false
	defer func() {
		if !buffersSaved {
			_, _ = tmuxOutput(effects.server,
				"delete-buffer", "-b", activeBuf, ";",
				"delete-buffer", "-b", savedBuf, ";",
				"delete-buffer", "-b", pendBuf,
			)
		}
	}()

	settled := make(chan checkpointBoundaryResult, 1)
	done := make(chan unifiedDevCommandResult, 1)
	cmd := unifiedDevCommand{
		server: effects.server,
		checkpoint: &unifiedDevCheckpoint{
			key:       key,
			activeBuf: activeBuf,
			savedBuf:  savedBuf,
			pendBuf:   pendBuf,
			sentinel:  sentinel,
			settled:   settled,
		},
		context: ctx,
		done:    done,
	}
	select {
	case unit.commands <- cmd:
	case <-unit.done:
		return errCheckpointSkipped
	case <-ctx.Done():
		return ctx.Err()
	}
	select {
	case res := <-done:
		if res.err != nil {
			return res.err
		}
	case <-unit.done:
		return errCheckpointSkipped
	case <-ctx.Done():
		return ctx.Err()
	}
	var bound checkpointBoundaryResult
	select {
	case bound = <-settled:
	case <-ctx.Done():
		return ctx.Err()
	}
	if bound.err != nil {
		return bound.err
	}

	// Phase 2: off both the observer loop and managerLoop, save and delete the
	// immutable tmux buffers into a private 0700 temp directory.
	tmpBase := effects.dev.RuntimeDir
	if tmpBase == "" {
		tmpBase = os.TempDir()
	}
	tmpDir, err := os.MkdirTemp(tmpBase, ".cp-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmpDir)
	_ = os.Chmod(tmpDir, 0o700)
	activePath := filepath.Join(tmpDir, "active.bin")
	savedPath := filepath.Join(tmpDir, "saved.bin")
	pendPath := filepath.Join(tmpDir, "pending.bin")
	if _, err := tmuxOutput(effects.server,
		"save-buffer", "-b", activeBuf, activePath, ";",
		"delete-buffer", "-b", activeBuf, ";",
		"save-buffer", "-b", savedBuf, savedPath, ";",
		"delete-buffer", "-b", savedBuf, ";",
		"save-buffer", "-b", pendBuf, pendPath, ";",
		"delete-buffer", "-b", pendBuf,
	); err != nil {
		return err
	}
	buffersSaved = true

	activeText, err := readBoundedCheckpointFile(activePath, adoptionBootstrapCapBytes)
	if err != nil {
		return err
	}
	savedText, err := readBoundedCheckpointFile(savedPath, adoptionBootstrapCapBytes)
	if err != nil {
		return err
	}
	pendText, err := readBoundedCheckpointFile(pendPath, 64<<10)
	if err != nil {
		return err
	}
	if savedText == sentinel {
		savedText = ""
	}
	if pendText == sentinel {
		pendText = ""
	}
	logical := []string{
		bound.clientList,
		bound.normalizeOut,
		bound.preProbe,
		activeText,
		savedText,
		pendText,
		bound.modesProbe,
		bound.postProbe,
	}
	cp, err := parseCheckpointCapture(logical, bound.observerPID, nil)
	if err != nil {
		return err
	}
	cp.key = key
	cp.sequence = bound.cursor.Sequence
	cp.offset = bound.cursor.Offset
	cp.bracketedPaste = bound.modes.bracketedPaste
	cp.sendFocus = bound.modes.sendFocus
	cp.excludedPreHistory = bound.excludedPreHistory
	if !effects.reserveCheckpointCopy(cp.chargeBytes) {
		return errRecordingTransients
	}
	installed := false
	effects.journalMu.Lock()
	var installErr error
	if !effects.realm.UnifiedEligible(key) {
		installErr = unifiedjournal.ErrInvalidated
	} else if geomAt, gErr := effects.realm.GeometryAt(key, cp.sequence); gErr != nil || geomAt != cp.geometry {
		installErr = errUnifiedAdoptDrift
	} else {
		if effects.checkpoints == nil {
			effects.checkpoints = make(map[unifiedjournal.PaneKey]*unifiedCheckpoint)
		}
		if prev := effects.checkpoints[key]; prev != nil {
			if prev.sequence >= cp.sequence {
				// An equal-or-newer checkpoint is already installed; keep it
				// and release the redundant copy without reporting an error.
				installErr = nil
			} else {
				effects.releaseCheckpointCopy(prev.chargeBytes)
				effects.checkpoints[key] = cp
				installed = true
			}
		} else {
			effects.checkpoints[key] = cp
			installed = true
		}
	}
	effects.journalMu.Unlock()
	if !installed {
		effects.releaseCheckpointCopy(cp.chargeBytes)
		return installErr
	}
	effects.subscriberMu.Lock()
	if effects.checkpointLastOffset == nil {
		effects.checkpointLastOffset = make(map[unifiedjournal.PaneKey]int64)
	}
	if cp.offset > effects.checkpointLastOffset[key] {
		effects.checkpointLastOffset[key] = cp.offset
	}
	effects.subscriberMu.Unlock()
	if hook := effects.checkpointInstalled; hook != nil {
		hook(key, cp.sequence, cp.offset)
	}
	return nil
}

// forgetCheckpoint removes any stored checkpoint for key and releases its copy
// budget charge. Safe to call without holding journalMu.
func (effects *UnifiedDevPaneEffects) forgetCheckpoint(key unifiedjournal.PaneKey) {
	effects.journalMu.Lock()
	effects.forgetCheckpointLocked(key)
	effects.journalMu.Unlock()
}

// forgetCheckpointLocked removes any stored checkpoint for key and releases its
// copy budget charge. Caller holds journalMu.
func (effects *UnifiedDevPaneEffects) forgetCheckpointLocked(key unifiedjournal.PaneKey) {
	if prev := effects.checkpoints[key]; prev != nil {
		delete(effects.checkpoints, key)
		effects.releaseCheckpointCopy(prev.chargeBytes)
	}
}
