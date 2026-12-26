package broker

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

var errNoServer = errors.New("tmux server is not running")
var errStaleTarget = errors.New("stale target")
var errTmuxOutputLimit = errors.New("tmux output exceeds limit")

func selector(s config.TmuxServer) []string {
	if s.SocketName != "" {
		return []string{"-L", s.SocketName}
	}
	return []string{"-S", s.SocketPath}
}

func selectorIdentity(s config.TmuxServer) (string, string, error) {
	if s.SocketName != "" && s.SocketPath == "" {
		return "socket_name", s.SocketName, nil
	}
	if s.SocketPath != "" && s.SocketName == "" && filepath.IsAbs(s.SocketPath) && filepath.Clean(s.SocketPath) == s.SocketPath {
		return "socket_path", s.SocketPath, nil
	}
	return "", "", errStaleTarget
}

func tmuxArgv(s config.TmuxServer, args ...string) []string {
	// Structured responses use tabs and UTF-8 text regardless of the service
	// locale. Without -u, tmux replaces tab delimiters with underscores in C.
	// A server started here would inherit the broker's sandbox and lifetime.
	return append([]string{"tmux", "-u", "-N"}, append(selector(s), args...)...)
}

func shellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "'\"'\"'") + "'"
}

func incarnationCondition(want proto.Authority) string {
	return "pid=" + shellQuote("#{pid}") +
		"; case $pid in ''|*[!0-9]*) exit 1;; esac" +
		"; [ \"$pid\" = " + shellQuote(strconv.Itoa(want.ServerPID)) + " ] || exit 1" +
		"; [ \"$(cat /proc/sys/kernel/random/boot_id)\" = " + shellQuote(want.BootID) + " ] || exit 1" +
		"; stat=$(cat \"/proc/$pid/stat\") || exit 1" +
		"; suffix=${stat##*) }; set -- $suffix" +
		"; [ \"$#\" -ge 20 ] && [ \"${20}\" = " + shellQuote(strconv.FormatUint(want.ServerStart, 10)) + " ] || exit 1" +
		"; uid=$(awk '/^Uid:/{print $2}' \"/proc/$pid/status\") || exit 1" +
		"; [ \"$uid\" = " + shellQuote(strconv.FormatUint(uint64(want.UID), 10)) + " ] || exit 1" +
		"; [ " + shellQuote("#{session_created}") + " = " + shellQuote(strconv.FormatInt(want.SessionCreated, 10)) + " ] || exit 1"
}

func invocationSentinel(label string) (string, error) {
	var nonce [16]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return "", err
	}
	return "PERSEA_" + hex.EncodeToString(nonce[:]) + "_" + label, nil
}

var errConversationChanged = errors.New("conversation changed")

func sessionContainsPaneCondition(want proto.Authority, paneID string) string {
	return "#{&&:#{==:#{session_id}," + want.SessionID + "}," +
		"#{&&:#{==:#{session_created}," + strconv.FormatInt(want.SessionCreated, 10) + "}," +
		"#{m:*1*,#{W:#{P:#{==:#{pane_id}," + paneID + "}}}}}}"
}

func buildGuardedSnapshotArgv(s config.TmuxServer, want proto.Authority, paneID string, depth int, preLine, metadata, staleSentinel string) ([]string, error) {
	if !validSessionID(want.SessionID) || !validPaneID(paneID) {
		return nil, errStaleTarget
	}
	if depth < 1 || depth > SnapshotLineLimit {
		return nil, fmt.Errorf("invalid snapshot depth")
	}
	sessionTarget := "=" + want.SessionID + ":"
	captureSeq := fmt.Sprintf("capture-pane -p -e -S -%d -t %s ; display-message -p -t %s -F %s", depth, paneID, paneID, shellQuote(metadata))
	if preLine != "" {
		captureSeq = fmt.Sprintf("display-message -p -t %s -F %s ; %s", paneID, shellQuote(preLine), captureSeq)
	}
	staleCommand := "display-message -p " + staleSentinel
	// Target the exact user session incarnation rather than a bare pane ID:
	// when a unified Persea attachment links the window into a persea-attach-*
	// shadow session, tmux resolves bare `-t %pane` format variables
	// (`#{session_id}`, `#{session_created}`) against the newer shadow session.
	// The nested C-level `if-shell -F` atomically verifies exact session_id,
	// session_created, and pane membership in that session before capturing.
	innerGuard := fmt.Sprintf(
		"if-shell -F -t %s %s { %s } { %s }",
		shellQuote(sessionTarget),
		shellQuote(sessionContainsPaneCondition(want, paneID)),
		captureSeq,
		staleCommand,
	)
	return tmuxArgv(s, "if-shell", "-t", sessionTarget, incarnationCondition(want), innerGuard, staleCommand), nil
}

func guardedSnapshotArgv(s config.TmuxServer, want proto.Authority, paneID string, depth int, metadataSentinel, staleSentinel string) ([]string, error) {
	colSent := metadataSentinel + "C"
	endSent := metadataSentinel + "E"
	metadata := metadataSentinel + "|#{pane_id}|#{pane_width}|#{pane_height}|#{alternate_on}|#{history_size}|" + want.SessionID + colSent + "#{=128:pane_current_command}" + colSent + "#{=512:pane_current_path}" + endSent
	return buildGuardedSnapshotArgv(s, want, paneID, depth, "", metadata, staleSentinel)
}

func guardedAgentSnapshotArgv(s config.TmuxServer, want proto.Authority, paneID string, depth int, preSentinel, metadataSentinel, staleSentinel string) ([]string, error) {
	preLine := preSentinel + "|" + boundedAgentMarkerFormat
	metadata := metadataSentinel + "|#{pane_id}|#{pane_width}|#{pane_height}|#{alternate_on}|#{history_size}|" + want.SessionID + "|" + boundedAgentMarkerFormat
	return buildGuardedSnapshotArgv(s, want, paneID, depth, preLine, metadata, staleSentinel)
}

func guardedAttachArgv(s config.TmuxServer, want proto.Authority, mode, staleSentinel string) ([]string, error) {
	if !validSessionID(want.SessionID) {
		return nil, errStaleTarget
	}
	if mode != "observe" && mode != "control" {
		return nil, fmt.Errorf("invalid attach mode")
	}
	readonly := ""
	if mode == "observe" {
		readonly = " -r"
	}
	success := "attach-session" + readonly + " -f ignore-size -t =" + want.SessionID
	staleCommand := "display-message -p " + staleSentinel
	return tmuxArgv(s, "if-shell", "-t", "="+want.SessionID+":", incarnationCondition(want), success, staleCommand), nil
}

func validSessionID(id string) bool {
	if len(id) < 2 || len(id) > 32 || id[0] != '$' {
		return false
	}
	_, err := strconv.ParseUint(id[1:], 10, 31)
	return err == nil
}

func validPaneID(id string) bool {
	if len(id) < 2 || len(id) > 32 || id[0] != '%' {
		return false
	}
	_, err := strconv.ParseUint(id[1:], 10, 31)
	return err == nil
}

type tmuxCommandError struct {
	command string
	message string
}

func (e *tmuxCommandError) Error() string {
	return fmt.Sprintf("tmux %s failed: %s", e.command, e.message)
}

func tmuxOutput(s config.TmuxServer, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	return tmuxOutputBounded(ctx, s, 1024*1024, args...)
}

func tmuxOutputBounded(ctx context.Context, s config.TmuxServer, maxBytes int, args ...string) (string, error) {
	argv := tmuxArgv(s, args...)
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	var out, stderr limitedBuffer
	out.max = maxBytes
	stderr.max = 64 * 1024
	cmd.Stdout = &out
	cmd.Stderr = &stderr
	err := cmd.Run()
	if err != nil {
		msg := strings.TrimSpace(stderr.String())
		if tmuxNoServer(msg) {
			return "", fmt.Errorf("%w: %s", errNoServer, msg)
		}
		return "", &tmuxCommandError{command: args[0], message: msg}
	}
	if out.overflow {
		return "", errTmuxOutputLimit
	}
	return out.String(), nil
}

func tmuxNoServer(msg string) bool {
	// Failure to create the socket directory means no server can be reached.
	// Reading or validating an existing directory must still fail closed.
	return strings.HasPrefix(msg, "couldn't create directory ") ||
		strings.HasPrefix(msg, "no server running on ") ||
		strings.HasPrefix(msg, "failed to connect to server: ") ||
		(strings.HasPrefix(msg, "error connecting to ") &&
			(strings.HasSuffix(msg, " (No such file or directory)") || strings.HasSuffix(msg, " (Connection refused)")))
}

type snapshotCapture struct {
	Output      string
	Truncated   bool
	PaneID      string
	Width       int
	Height      int
	Alternate   bool
	HistorySize int
	PaneCommand string
	PanePath    string
}

func guardedSnapshot(s config.TmuxServer, want proto.Authority, paneID string, depth int) (snapshotCapture, error) {
	staleSentinel, err := invocationSentinel("STALE")
	if err != nil {
		return snapshotCapture{}, err
	}
	metadataSentinel, err := invocationSentinel("META")
	if err != nil {
		return snapshotCapture{}, err
	}
	argv, err := guardedSnapshotArgv(s, want, paneID, depth, metadataSentinel, staleSentinel)
	if err != nil {
		return snapshotCapture{}, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	var out tailLimitedBuffer
	out.max = SnapshotByteLimit + proto.MaxData + 4096
	var stderr limitedBuffer
	stderr.max = 64 * 1024
	cmd.Stdout = &out
	cmd.Stderr = &stderr
	runErr := cmd.Run()
	if strings.TrimSpace(out.String()) == staleSentinel {
		return snapshotCapture{}, errStaleTarget
	}
	if runErr != nil {
		return snapshotCapture{}, classifySnapshotFailure(s, want, paneID, runErr)
	}
	capture, err := parseSnapshotCapture(out.String(), out.truncated, want, metadataSentinel)
	if err != nil {
		return snapshotCapture{}, classifySnapshotFailure(s, want, paneID, err)
	}
	if capture.PaneID != paneID {
		return snapshotCapture{}, errStaleTarget
	}
	return capture, nil
}

func classifySnapshotFailure(s config.TmuxServer, want proto.Authority, paneID string, cause error) error {
	if err := revalidateSnapshotTarget(s, want, paneID); err != nil {
		if errors.Is(err, errStaleTarget) {
			return errStaleTarget
		}
		return fmt.Errorf("guarded snapshot failed: %w (target revalidation failed: %v)", cause, err)
	}
	return fmt.Errorf("guarded snapshot failed: %w", cause)
}

func revalidateSnapshotTarget(s config.TmuxServer, want proto.Authority, paneID string) error {
	if want.Server != s.Label || !validSessionID(want.SessionID) || !validPaneID(paneID) {
		return errStaleTarget
	}
	got, err := incarnation(s)
	if err != nil {
		if errors.Is(err, errNoServer) {
			return errStaleTarget
		}
		return fmt.Errorf("revalidate snapshot incarnation: %w", err)
	}
	if !sameIncarnation(got, want) {
		return errStaleTarget
	}
	out, err := tmuxOutput(s, "list-panes", "-a", "-F", "#{session_id}\t#{pane_id}")
	if err != nil {
		if errors.Is(err, errNoServer) {
			return errStaleTarget
		}
		after, incarnationErr := incarnation(s)
		if errors.Is(incarnationErr, errNoServer) || (incarnationErr == nil && !sameIncarnation(after, want)) {
			return errStaleTarget
		}
		return fmt.Errorf("revalidate snapshot panes: %w", err)
	}
	found := false
	for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
		if line == "" {
			continue
		}
		fields := strings.Split(line, "\t")
		if len(fields) != 2 || !validSessionID(fields[0]) || !validPaneID(fields[1]) {
			return fmt.Errorf("invalid snapshot pane revalidation row")
		}
		if fields[0] == want.SessionID && fields[1] == paneID {
			found = true
		}
	}
	if !found {
		return errStaleTarget
	}
	return nil
}

func guardedAgentSnapshot(s config.TmuxServer, want proto.Authority, paneID string, expectedRawMarker string, depth int) (snapshotCapture, error) {
	if expectedRawMarker == "" {
		return snapshotCapture{}, errConversationChanged
	}
	staleSentinel, err := invocationSentinel("STALE")
	if err != nil {
		return snapshotCapture{}, err
	}
	preSentinel, err := invocationSentinel("PREM")
	if err != nil {
		return snapshotCapture{}, err
	}
	metadataSentinel, err := invocationSentinel("META")
	if err != nil {
		return snapshotCapture{}, err
	}
	argv, err := guardedAgentSnapshotArgv(s, want, paneID, depth, preSentinel, metadataSentinel, staleSentinel)
	if err != nil {
		return snapshotCapture{}, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	var out firstLineAndTailBuffer
	out.firstMax = 8192
	out.tail.max = SnapshotByteLimit + proto.MaxData + 8192
	var stderr limitedBuffer
	stderr.max = 64 * 1024
	cmd.Stdout = &out
	cmd.Stderr = &stderr
	runErr := cmd.Run()
	firstLine := strings.TrimSuffix(out.firstLineString(), "\n")
	if strings.TrimSpace(firstLine) == staleSentinel {
		return snapshotCapture{}, errStaleTarget
	}
	if runErr != nil {
		return snapshotCapture{}, classifySnapshotFailure(s, want, paneID, runErr)
	}
	prePrefix := preSentinel + "|"
	if !strings.HasPrefix(firstLine, prePrefix) {
		return snapshotCapture{}, classifySnapshotFailure(s, want, paneID, errStaleTarget)
	}
	preMarker := firstLine[len(prePrefix):]
	if preMarker != expectedRawMarker {
		return snapshotCapture{}, errConversationChanged
	}
	capture, postMarker, err := parseAgentSnapshotCapture(out.tail.String(), out.tail.truncated, want, metadataSentinel)
	if err != nil {
		return snapshotCapture{}, classifySnapshotFailure(s, want, paneID, err)
	}
	if capture.PaneID != paneID {
		return snapshotCapture{}, errStaleTarget
	}
	if postMarker != expectedRawMarker {
		return snapshotCapture{}, errConversationChanged
	}
	return capture, nil
}

func parseAgentSnapshotCapture(out string, truncated bool, want proto.Authority, sentinel string) (snapshotCapture, string, error) {
	marker := sentinel + "|"
	index := strings.LastIndex(out, "\n"+marker)
	dataEnd := index + 1
	if index < 0 && strings.HasPrefix(out, marker) {
		dataEnd = 0
		index = 0
	}
	if index < 0 {
		return snapshotCapture{}, "", errStaleTarget
	}
	line := strings.TrimSuffix(out[dataEnd:], "\n")
	if strings.Contains(line, "\n") {
		return snapshotCapture{}, "", errStaleTarget
	}
	fields := strings.SplitN(line, "|", 8)
	if len(fields) != 8 || fields[0] != sentinel || !validPaneID(fields[1]) || fields[1] == "" || fields[6] != want.SessionID {
		return snapshotCapture{}, "", errStaleTarget
	}
	width, widthErr := strconv.Atoi(fields[2])
	height, heightErr := strconv.Atoi(fields[3])
	historySize, historyErr := strconv.Atoi(fields[5])
	if widthErr != nil || heightErr != nil || historyErr != nil || width < 1 || width > 1000 || height < 1 || height > 1000 || historySize < 0 || (fields[4] != "0" && fields[4] != "1") {
		return snapshotCapture{}, "", errStaleTarget
	}
	return snapshotCapture{
		Output:      out[:dataEnd],
		Truncated:   truncated,
		PaneID:      fields[1],
		Width:       width,
		Height:      height,
		Alternate:   fields[4] == "1",
		HistorySize: historySize,
	}, fields[7], nil
}

// firstLineAndTailBuffer captures the first line (up to firstMax bytes) before
// forwarding all subsequent bytes into tail, so an atomic pre-capture marker
// line is never evicted even when pane scrollback exceeds the tail byte cap.
type firstLineAndTailBuffer struct {
	first    bytes.Buffer
	firstMax int
	gotFirst bool
	tail     tailLimitedBuffer
}

func (b *firstLineAndTailBuffer) Write(p []byte) (int, error) {
	if b.gotFirst {
		return b.tail.Write(p)
	}
	if idx := bytes.IndexByte(p, '\n'); idx >= 0 {
		chunk := p[:idx+1]
		if remain := b.firstMax - b.first.Len(); remain > 0 {
			if len(chunk) > remain {
				chunk = chunk[:remain]
			}
			_, _ = b.first.Write(chunk)
		}
		b.gotFirst = true
		if idx+1 < len(p) {
			_, _ = b.tail.Write(p[idx+1:])
		}
		return len(p), nil
	}
	if remain := b.firstMax - b.first.Len(); remain > 0 {
		chunk := p
		if len(chunk) > remain {
			chunk = chunk[:remain]
		}
		_, _ = b.first.Write(chunk)
	}
	return len(p), nil
}

func (b *firstLineAndTailBuffer) firstLineString() string { return b.first.String() }

func parseSnapshotCapture(out string, truncated bool, want proto.Authority, sentinel string) (snapshotCapture, error) {
	marker := sentinel + "|"
	index := strings.LastIndex(out, "\n"+marker)
	dataEnd := index + 1
	if index < 0 && strings.HasPrefix(out, marker) {
		dataEnd = 0
		index = 0
	}
	if index < 0 {
		return snapshotCapture{}, errStaleTarget
	}
	metaRaw := strings.TrimSuffix(out[dataEnd:], "\n")
	colSent := sentinel + "C"
	endSent := sentinel + "E"
	fixed := metaRaw
	var paneCommand, panePath string
	if strings.HasSuffix(metaRaw, endSent) {
		trimmed := strings.TrimSuffix(metaRaw, endSent)
		parts := strings.Split(trimmed, colSent)
		if len(parts) != 3 {
			return snapshotCapture{}, errStaleTarget
		}
		fixed = parts[0]
		paneCommand = sanitizePaneFact(parts[1], 64)
		panePath = sanitizePaneFact(parts[2], 256)
	}
	if strings.Contains(fixed, "\n") {
		return snapshotCapture{}, errStaleTarget
	}
	fields := strings.Split(fixed, "|")
	if len(fields) != 7 || fields[0] != sentinel || !validPaneID(fields[1]) || fields[1] == "" || fields[6] != want.SessionID {
		return snapshotCapture{}, errStaleTarget
	}
	width, widthErr := strconv.Atoi(fields[2])
	height, heightErr := strconv.Atoi(fields[3])
	historySize, historyErr := strconv.Atoi(fields[5])
	if widthErr != nil || heightErr != nil || historyErr != nil || width < 1 || width > 1000 || height < 1 || height > 1000 || historySize < 0 || (fields[4] != "0" && fields[4] != "1") {
		return snapshotCapture{}, errStaleTarget
	}
	return snapshotCapture{
		Output:      out[:dataEnd],
		Truncated:   truncated,
		PaneID:      fields[1],
		Width:       width,
		Height:      height,
		Alternate:   fields[4] == "1",
		HistorySize: historySize,
		PaneCommand: paneCommand,
		PanePath:    panePath,
	}, nil
}

// The buffers below are io.Writers only. Embedding bytes.Buffer would also
// promote its ReadFrom, which io.Copy (used by exec for a non-file Stdout)
// prefers over Write, so a cap enforced in Write would never apply.
type tailLimitedBuffer struct {
	buf       bytes.Buffer
	max       int
	truncated bool
}

func (b *tailLimitedBuffer) Write(p []byte) (int, error) {
	n := len(p)
	if n > b.max {
		b.buf.Reset()
		_, _ = b.buf.Write(p[n-b.max:])
		b.truncated = true
		return n, nil
	}
	if b.buf.Len()+n > b.max {
		// Keep the newest bytes, moved to the front in place: no write copies
		// the retained tail into a new allocation.
		drop := b.buf.Len() + n - b.max
		kept := b.buf.Bytes()
		copy(kept, kept[drop:])
		b.buf.Truncate(len(kept) - drop)
		b.truncated = true
	}
	_, _ = b.buf.Write(p)
	return n, nil
}

func (b *tailLimitedBuffer) String() string { return b.buf.String() }

type limitedBuffer struct {
	buf      bytes.Buffer
	max      int
	overflow bool
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	n := len(p)
	remaining := b.max - b.buf.Len()
	if remaining > 0 {
		if remaining > n {
			remaining = n
		}
		_, _ = b.buf.Write(p[:remaining])
	}
	if n > remaining {
		b.overflow = true
	}
	return n, nil
}

func (b *limitedBuffer) String() string { return b.buf.String() }

func readIncarnation(s config.TmuxServer) (proto.Authority, error) {
	out, err := tmuxOutput(s, "display-message", "-p", "#{pid}")
	if err != nil {
		return proto.Authority{}, err
	}
	pid, err := strconv.Atoi(strings.TrimSpace(out))
	if err != nil || pid < 1 {
		return proto.Authority{}, fmt.Errorf("invalid tmux pid")
	}
	boot, err := os.ReadFile("/proc/sys/kernel/random/boot_id")
	if err != nil {
		return proto.Authority{}, err
	}
	stat, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
	if err != nil {
		return proto.Authority{}, err
	}
	closeParen := strings.LastIndexByte(string(stat), ')')
	if closeParen < 0 {
		return proto.Authority{}, fmt.Errorf("invalid proc stat")
	}
	fields := strings.Fields(string(stat)[closeParen+1:])
	if len(fields) <= 19 {
		return proto.Authority{}, fmt.Errorf("short proc stat")
	}
	start, err := strconv.ParseUint(fields[19], 10, 64)
	if err != nil {
		return proto.Authority{}, err
	}
	status, err := os.ReadFile(fmt.Sprintf("/proc/%d/status", pid))
	if err != nil {
		return proto.Authority{}, err
	}
	var uid uint64
	foundUID := false
	for _, line := range strings.Split(string(status), "\n") {
		if strings.HasPrefix(line, "Uid:") {
			parts := strings.Fields(line)
			if len(parts) < 2 {
				return proto.Authority{}, fmt.Errorf("invalid proc uid")
			}
			uid, err = strconv.ParseUint(parts[1], 10, 32)
			foundUID = err == nil
			break
		}
	}
	if !foundUID || uint32(uid) != uint32(os.Getuid()) {
		return proto.Authority{}, fmt.Errorf("tmux uid does not match broker uid")
	}
	kind, value, err := selectorIdentity(s)
	if err != nil {
		return proto.Authority{}, err
	}
	return proto.Authority{UID: uint32(uid), SelectorKind: kind, SelectorValue: value, BootID: strings.TrimSpace(string(boot)), ServerPID: pid, ServerStart: start}, nil
}

func sameIncarnation(a, b proto.Authority) bool {
	return a.UID == b.UID && a.SelectorKind == b.SelectorKind && a.SelectorValue == b.SelectorValue && a.BootID == b.BootID && a.ServerPID == b.ServerPID && a.ServerStart == b.ServerStart
}

func revalidate(realm string, server config.TmuxServer, want proto.Authority) (sessionDetails, error) {
	kind, value, selectorErr := selectorIdentity(server)
	if selectorErr != nil || !want.Valid() || want.Realm != realm || want.Server != server.Label || want.UID != uint32(os.Getuid()) || want.SelectorKind != kind || want.SelectorValue != value || !validSessionID(want.SessionID) {
		return sessionDetails{}, errStaleTarget
	}
	got, err := incarnation(server)
	if err != nil || !sameIncarnation(got, want) {
		return sessionDetails{}, errStaleTarget
	}
	d, err := details(server, want.SessionID)
	if err != nil || d.ID != want.SessionID || d.Created != want.SessionCreated {
		return sessionDetails{}, errStaleTarget
	}
	return d, nil
}

type sessionDetails struct {
	ID, Name                string
	Width, Height, Attached int
	Activity                int64
	Created                 int64
	Status                  string
	Alternate               bool
	PaneID                  string
	PaneWidth, PaneHeight   int
	HistorySize             int
}

func details(s config.TmuxServer, id string) (sessionDetails, error) {
	if !validSessionID(id) {
		return sessionDetails{}, errStaleTarget
	}
	format := "#{session_id}\t#{session_name}\t#{window_width}\t#{window_height}\t#{session_attached}\t#{session_activity}\t#{session_created}\t#{status}\t#{alternate_on}\t#{pane_id}\t#{pane_width}\t#{pane_height}\t#{history_size}"
	out, err := tmuxOutput(s, "display-message", "-p", "-t", "="+id+":", "-F", format)
	if err != nil {
		return sessionDetails{}, err
	}
	return parseSession(strings.TrimSpace(out))
}

func parseSession(line string) (sessionDetails, error) {
	p := strings.Split(line, "\t")
	if len(p) != 13 || !validSessionID(p[0]) || len(p[1]) > 128 {
		return sessionDetails{}, fmt.Errorf("invalid session row")
	}
	ints := make([]int64, 5)
	for i, v := range p[2:7] {
		n, e := strconv.ParseInt(v, 10, 64)
		if e != nil {
			return sessionDetails{}, e
		}
		ints[i] = n
	}
	if ints[0] < 1 || ints[0] > 1000 || ints[1] < 1 || ints[1] > 1000 || ints[2] < 0 || ints[4] <= 0 {
		return sessionDetails{}, fmt.Errorf("session values out of bounds")
	}
	if !validPaneID(p[9]) {
		return sessionDetails{}, fmt.Errorf("invalid pane id")
	}
	paneWidth, err := strconv.Atoi(p[10])
	if err != nil || paneWidth < 1 || paneWidth > 1000 {
		return sessionDetails{}, fmt.Errorf("invalid pane width")
	}
	paneHeight, err := strconv.Atoi(p[11])
	if err != nil || paneHeight < 1 || paneHeight > 1000 {
		return sessionDetails{}, fmt.Errorf("invalid pane height")
	}
	historySize, err := strconv.Atoi(p[12])
	if err != nil || historySize < 0 {
		return sessionDetails{}, fmt.Errorf("invalid history size")
	}
	return sessionDetails{ID: p[0], Name: p[1], Width: int(ints[0]), Height: int(ints[1]), Attached: int(ints[2]), Activity: ints[3], Created: ints[4], Status: p[7], Alternate: p[8] == "1", PaneID: p[9], PaneWidth: paneWidth, PaneHeight: paneHeight, HistorySize: historySize}, nil
}
