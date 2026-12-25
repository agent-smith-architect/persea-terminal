package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

const (
	agentMarkTmuxTimeout  = 2 * time.Second
	agentMarkMaxAncestry  = 16
	agentMarkMaxTmuxOut   = 4096
	agentMarkRoleEnvVar   = "PERSEA_AGENT_ROLE"
	agentMarkTmuxEnvVar   = "TMUX"
	agentMarkPaneEnvVar   = "TMUX_PANE"
	agentMarkEphemeralOpt = "@persea_ephemeral"
)

type procStatEntry struct {
	PID       int
	Comm      string
	State     string
	PPID      int
	PGRP      int
	TTYNr     uint64
	TPGID     int
	StartTime uint64
	UID       uint32
}

func isDeadState(state string) bool {
	return state == "Z" || state == "X" || state == "x"
}

func readProcStatEntry(pid int) (procStatEntry, error) {
	if pid <= 0 {
		return procStatEntry{}, errors.New("invalid pid")
	}
	procDir := fmt.Sprintf("/proc/%d", pid)
	fi, err := os.Stat(procDir)
	if err != nil {
		return procStatEntry{}, err
	}
	st, ok := fi.Sys().(*syscall.Stat_t)
	if !ok {
		return procStatEntry{}, errors.New("missing process uid")
	}
	raw, err := os.ReadFile(filepath.Join(procDir, "stat"))
	if err != nil {
		return procStatEntry{}, err
	}
	s := string(raw)
	openIdx := strings.IndexByte(s, '(')
	closeIdx := strings.LastIndexByte(s, ')')
	if openIdx < 0 || closeIdx <= openIdx {
		return procStatEntry{}, errors.New("malformed /proc stat")
	}
	comm := s[openIdx+1 : closeIdx]
	fields := strings.Fields(s[closeIdx+1:])
	if len(fields) <= 19 {
		return procStatEntry{}, errors.New("short /proc stat")
	}
	// After ")": fields[0]=state(3), [1]=ppid(4), [2]=pgrp(5), [4]=tty_nr(7), [5]=tpgid(8), [19]=starttime(22).
	state := fields[0]
	ppid, err := strconv.Atoi(fields[1])
	if err != nil {
		return procStatEntry{}, errors.New("invalid ppid")
	}
	pgrp, err := strconv.Atoi(fields[2])
	if err != nil {
		return procStatEntry{}, errors.New("invalid pgrp")
	}
	ttyNrSigned, err := strconv.ParseInt(fields[4], 10, 64)
	if err != nil {
		return procStatEntry{}, errors.New("invalid tty_nr")
	}
	tpgid, err := strconv.Atoi(fields[5])
	if err != nil {
		return procStatEntry{}, errors.New("invalid tpgid")
	}
	start, err := strconv.ParseUint(fields[19], 10, 64)
	if err != nil || start == 0 {
		return procStatEntry{}, errors.New("invalid start time")
	}
	var ttyNr uint64
	if ttyNrSigned > 0 {
		ttyNr = uint64(ttyNrSigned)
	}
	return procStatEntry{
		PID:       pid,
		Comm:      comm,
		State:     state,
		PPID:      ppid,
		PGRP:      pgrp,
		TTYNr:     ttyNr,
		TPGID:     tpgid,
		StartTime: start,
		UID:       st.Uid,
	}, nil
}

func ttyDeviceNumber(ttyPath string) (uint64, error) {
	if ttyPath == "" || !filepath.IsAbs(ttyPath) {
		return 0, errors.New("invalid pane tty")
	}
	fi, err := os.Stat(ttyPath)
	if err != nil {
		return 0, err
	}
	st, ok := fi.Sys().(*syscall.Stat_t)
	if !ok || st.Rdev == 0 {
		return 0, errors.New("missing tty device id")
	}
	return uint64(st.Rdev), nil
}

func isThinHookWrapper(comm string) bool {
	c := strings.ToLower(strings.TrimSpace(comm))
	switch c {
	case "sh", "bash", "dash", "zsh", "ash", "ksh", "fish", "env", "timeout":
		return true
	}
	if strings.HasPrefix(c, "persea-") && strings.Contains(c, "hook") {
		return true
	}
	return false
}

// collectAncestorsToPane walks from startPID upward via PPID until reaching
// panePID (inclusive). Returns the chain [startPID, ..., panePID] and true if
// startPID is panePID or a bounded same-UID live descendant of panePID.
func collectAncestorsToPane(
	startPID int,
	panePID int,
	expectedUID uint32,
	reader func(int) (procStatEntry, error),
) ([]procStatEntry, bool) {
	if startPID <= 0 || panePID <= 0 {
		return nil, false
	}
	var chain []procStatEntry
	seen := map[int]bool{}
	cur := startPID
	for depth := 0; depth <= agentMarkMaxAncestry && cur > 0; depth++ {
		if seen[cur] {
			return nil, false
		}
		seen[cur] = true
		entry, err := reader(cur)
		if err != nil || isDeadState(entry.State) || entry.UID != expectedUID {
			return nil, false
		}
		chain = append(chain, entry)
		if cur == panePID {
			return chain, true
		}
		cur = entry.PPID
	}
	return nil, false
}

// selectAgentCandidate chooses the owning agent process from an ancestry chain
// ending at panePID. When explicitPID is false, skips thin hook wrapper shells
// immediately below the invoking agent; if only shells exist up to panePID,
// selects panePID itself.
func selectAgentCandidate(chain []procStatEntry, explicitPID bool) procStatEntry {
	if explicitPID || len(chain) == 1 {
		return chain[0]
	}
	for i := 0; i < len(chain)-1; i++ {
		if !isThinHookWrapper(chain[i].Comm) {
			return chain[i]
		}
	}
	return chain[len(chain)-1]
}

// isForegroundOnPaneTTY checks that candidate owns the pane's controlling TTY
// AND is in the foreground process group (or, for direct interactive invocation
// from the pane shell itself, that the invoking command is in the foreground).
func isForegroundOnPaneTTY(candidate procStatEntry, panePID int, paneRdev uint64, selfEntry *procStatEntry) bool {
	if paneRdev == 0 || candidate.TTYNr == 0 || candidate.TTYNr != paneRdev {
		return false
	}
	if candidate.TPGID <= 0 {
		return false
	}
	if candidate.PGRP == candidate.TPGID {
		return true
	}
	if candidate.PID == panePID && selfEntry != nil && selfEntry.TTYNr == paneRdev && selfEntry.PGRP == candidate.TPGID {
		return true
	}
	return false
}

// hasLiveMarkedParent reports whether an existing pane marker belongs to a
// live non-zombie process strictly ABOVE candidate in the pane's ancestry
// chain. Prevents nested sub-agents from clobbering their interactive parent.
func hasLiveMarkedParent(
	chain []procStatEntry,
	candidate procStatEntry,
	existing *proto.AgentMarker,
	reader func(int) (procStatEntry, error),
) bool {
	if existing == nil || existing.PID <= 0 || existing.PID == candidate.PID {
		return false
	}
	candIdx := -1
	for i, e := range chain {
		if e.PID == candidate.PID {
			candIdx = i
			break
		}
	}
	if candIdx < 0 {
		return false
	}
	for i := candIdx + 1; i < len(chain); i++ {
		if chain[i].PID == existing.PID && chain[i].StartTime == existing.Start {
			if live, err := reader(existing.PID); err == nil && !isDeadState(live.State) && live.StartTime == existing.Start {
				return true
			}
		}
	}
	return false
}

// clearMarkerAllowed enforces strict AND fencing for `--clear` so a delayed
// exit hook from an earlier conversation or older process cannot erase a newer
// occupant even on the same PID.
func clearMarkerAllowed(existing proto.AgentMarker, candidate procStatEntry, explicitGen, explicitID string, force bool) bool {
	if force {
		return true
	}
	if existing.PID != candidate.PID || existing.Start != candidate.StartTime {
		return false
	}
	if explicitGen != "" && existing.Gen != explicitGen {
		return false
	}
	if explicitID != "" && existing.ID != "" && existing.ID != explicitID {
		return false
	}
	return true
}

// updateOnlyAllowed enforces strict fencing for `--update-only` (e.g. delayed
// Stop/Notification hooks): updates are allowed only when an existing live
// marker belongs to the SAME process AND does not belong to a different
// conversation ID or generation.
func updateOnlyAllowed(existing *proto.AgentMarker, candidate procStatEntry, kind, explicitGen, explicitID string) bool {
	if existing == nil {
		return false
	}
	if existing.PID != candidate.PID || existing.Start != candidate.StartTime {
		return false
	}
	if kind != "" && existing.Kind != kind {
		return false
	}
	if explicitGen != "" && existing.Gen != "" && existing.Gen != explicitGen {
		return false
	}
	if explicitID != "" && existing.ID != "" && existing.ID != explicitID {
		return false
	}
	return true
}

func parseTmuxSocketFromEnv(raw string) (string, error) {
	if raw == "" {
		return "", errors.New("TMUX environment variable is not set")
	}
	parts := strings.Split(raw, ",")
	if len(parts) < 1 || parts[0] == "" {
		return "", errors.New("malformed TMUX environment variable")
	}
	sock := filepath.Clean(parts[0])
	if !filepath.IsAbs(sock) {
		return "", errors.New("TMUX socket path must be absolute")
	}
	return sock, nil
}

func verifyTmuxSocketExists(sock string, expectedUID uint32) error {
	fi, err := os.Stat(sock)
	if err != nil {
		return fmt.Errorf("tmux socket unavailable: %w", err)
	}
	if fi.Mode()&os.ModeSocket == 0 {
		return errors.New("tmux socket path is not a Unix socket")
	}
	st, ok := fi.Sys().(*syscall.Stat_t)
	if !ok || st.Uid != expectedUID {
		return errors.New("tmux socket is not owned by the current user")
	}
	return nil
}

func runLocalTmux(sock string, expectedUID uint32, args ...string) (string, error) {
	if err := verifyTmuxSocketExists(sock, expectedUID); err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(context.Background(), agentMarkTmuxTimeout)
	defer cancel()
	// -N prevents tmux from implicitly starting a new server if the socket went stale.
	argv := append([]string{"-N", "-S", sock}, args...)
	cmd := exec.CommandContext(ctx, "tmux", argv...)
	stdoutPipe, err := cmd.StdoutPipe()
	if err != nil {
		return "", err
	}
	if err := cmd.Start(); err != nil {
		return "", err
	}
	out, readErr := io.ReadAll(io.LimitReader(stdoutPipe, agentMarkMaxTmuxOut+1))
	waitErr := cmd.Wait()
	if readErr != nil {
		return "", readErr
	}
	if waitErr != nil {
		return "", waitErr
	}
	if len(out) > agentMarkMaxTmuxOut {
		return "", errors.New("tmux output exceeded safety limit")
	}
	return string(out), nil
}

func randomMarkGen(pid int, start uint64) string {
	var b [4]byte
	_, _ = rand.Read(b[:])
	return fmt.Sprintf("%d-%d-%s", pid, start, hex.EncodeToString(b[:]))
}

type paneMarkContext struct {
	sessionID   string
	panePID     int
	paneTTY     string
	rawMarker   string
	isEphemeral bool
}

const attachmentShadowSessionPrefix = "persea-attach-"

func readPaneMarkContext(sock, paneID string, expectedUID uint32) (paneMarkContext, error) {
	if !proto.ValidAgentPaneID(paneID) {
		return paneMarkContext{}, fmt.Errorf("invalid tmux pane ID %q", paneID)
	}
	var nonce [6]byte
	_, _ = rand.Read(nonce[:])
	token := hex.EncodeToString(nonce[:])
	rowSep := "PMKR" + token
	colSep := "PMKC" + token
	boundedOpt := fmt.Sprintf("#{?#{e|<:#{n:%s},%d},#{%s},}", proto.AgentMarkerOption, proto.MaxAgentMarkerBytes+1, proto.AgentMarkerOption)
	// Query list-panes across all sessions and exclude Persea's linked
	// `persea-attach-*` shadow sessions so #{session_id} and #{@persea_ephemeral}
	// always resolve against the real owning user/ephemeral session even while
	// a browser terminal is attached.
	format := rowSep +
		"#{pane_id}" + colSep +
		"#{session_name}" + colSep +
		"#{session_id}" + colSep +
		"#{session_created}" + colSep +
		"#{pane_pid}" + colSep +
		"#{pane_tty}" + colSep +
		boundedOpt + colSep +
		"#{" + agentMarkEphemeralOpt + "}"
	filter := fmt.Sprintf("#{&&:#{==:#{pane_id},%s},#{==:#{m:%s*,#{session_name}},0}}", paneID, attachmentShadowSessionPrefix)
	out, err := runLocalTmux(sock, expectedUID, "list-panes", "-a", "-f", filter, "-F", format)
	if err != nil {
		return paneMarkContext{}, fmt.Errorf("query tmux pane %s: %w", paneID, err)
	}
	var best paneMarkContext
	var bestCreated int64
	found := false
	for _, chunk := range strings.Split(out, rowSep) {
		if chunk == "" {
			continue
		}
		line := strings.TrimRight(chunk, "\r\n")
		parts := strings.SplitN(line, colSep, 8)
		if len(parts) != 8 {
			continue
		}
		if parts[0] != paneID {
			continue
		}
		sessionName := parts[1]
		if strings.HasPrefix(sessionName, attachmentShadowSessionPrefix) {
			continue
		}
		sessionID := parts[2]
		if sessionID == "" {
			continue
		}
		created, _ := strconv.ParseInt(parts[3], 10, 64)
		pid, err := strconv.Atoi(parts[4])
		if err != nil || pid <= 0 {
			return paneMarkContext{}, errors.New("invalid tmux pane_pid")
		}
		cand := paneMarkContext{
			sessionID:   sessionID,
			panePID:     pid,
			paneTTY:     parts[5],
			rawMarker:   parts[6],
			isEphemeral: parts[7] == "1",
		}
		if !found || created < bestCreated || (created == bestCreated && cand.sessionID < best.sessionID) {
			best = cand
			bestCreated = created
			found = true
		}
	}
	if !found {
		return paneMarkContext{}, fmt.Errorf("query tmux pane %s: owning session not found", paneID)
	}
	return best, nil
}

// runFencedTmuxMutation performs an atomic compare-and-swap inside tmux's
// single-threaded server loop using `if-shell -F` so an overlapping publisher
// racing between readPaneMarkContext and set-option cannot be overwritten.
// Returns mutated=true only when the conditional branch actually executed.
func runFencedTmuxMutation(sock, paneID string, expectedUID uint32, expectedGen string, clear bool, encodedValue string) (bool, error) {
	var cond string
	if expectedGen == "" {
		cond = fmt.Sprintf("#{==:#{%s},}", proto.AgentMarkerOption)
	} else {
		// expectedGen is validated [A-Za-z0-9_-]{1,64}; matching `"gen":"<expectedGen>"`
		// inside the JSON option atomically fences against any newer generation.
		cond = fmt.Sprintf("#{m:*\"gen\":\"%s\"*,#{%s}}", expectedGen, proto.AgentMarkerOption)
	}
	var nonce [6]byte
	_, _ = rand.Read(nonce[:])
	sentinel := "PMK_OK_" + hex.EncodeToString(nonce[:])
	var cmdStr string
	if clear {
		cmdStr = fmt.Sprintf("set-option -p -u -t %s %s ; display-message -p %s", paneID, proto.AgentMarkerOption, sentinel)
	} else {
		// Quote JSON value safely for tmux command parser (single quotes; escape any literal single quote).
		escaped := strings.ReplaceAll(encodedValue, "'", "'\\''")
		cmdStr = fmt.Sprintf("set-option -p -t %s %s '%s' ; display-message -p %s", paneID, proto.AgentMarkerOption, escaped, sentinel)
	}
	out, err := runLocalTmux(sock, expectedUID, "if-shell", "-F", "-t", paneID, cond, cmdStr)
	if err != nil {
		return false, err
	}
	return strings.TrimSpace(out) == sentinel, nil
}

// runFencedLegacyClear removes or replaces a generation-less legacy marker
// atomically only if @persea_agent still belongs to expectedPID/expectedStart
// and has no "gen" field, so a newly started conversation arriving concurrently
// cannot be clobbered.
func runFencedLegacyMutation(sock, paneID string, expectedUID uint32, expectedPID int, expectedStart uint64, clear bool, encodedValue string) (bool, error) {
	if expectedPID <= 0 {
		return false, nil
	}
	opt := proto.AgentMarkerOption
	// Escape literal `,` (#,) and `}` (#}) inside tmux #{m:...} patterns so
	// tmux does not misparse the delimiter or closing brace.
	pidMatch := fmt.Sprintf("#{||:#{m:*\"pid\":%d#,*,#{%s}},#{m:*\"pid\":%d#}*,#{%s}}}", expectedPID, opt, expectedPID, opt)
	startMatch := fmt.Sprintf("#{||:#{m:*\"start\":%d#,*,#{%s}},#{m:*\"start\":%d#}*,#{%s}}}", expectedStart, opt, expectedStart, opt)
	noGen := fmt.Sprintf("#{==:#{m:*\"gen\":*,#{%s}},0}", opt)
	cond := fmt.Sprintf("#{&&:%s,#{&&:%s,%s}}", pidMatch, startMatch, noGen)
	var nonce [6]byte
	_, _ = rand.Read(nonce[:])
	sentinel := "PMK_OK_" + hex.EncodeToString(nonce[:])
	var cmdStr string
	if clear {
		cmdStr = fmt.Sprintf("set-option -p -u -t %s %s ; display-message -p %s", paneID, opt, sentinel)
	} else {
		escaped := strings.ReplaceAll(encodedValue, "'", "'\\''")
		cmdStr = fmt.Sprintf("set-option -p -t %s %s '%s' ; display-message -p %s", paneID, opt, escaped, sentinel)
	}
	out, err := runLocalTmux(sock, expectedUID, "if-shell", "-F", "-t", paneID, cond, cmdStr)
	if err != nil {
		return false, err
	}
	return strings.TrimSpace(out) == sentinel, nil
}

func runFencedLegacyClear(sock, paneID string, expectedUID uint32, expectedPID int, expectedStart uint64) (bool, error) {
	return runFencedLegacyMutation(sock, paneID, expectedUID, expectedPID, expectedStart, true, "")
}

// notifyFrontdoorOccupancy sends a bounded, best-effort local AF_UNIX hint to
// the front door so short-lived conversations and immediate exits reconcile
// promptly without waiting for a browser poll. It never fails `agent mark`.
func notifyFrontdoorOccupancy(event, sessionID, paneID, gen string) {
	sockPath := strings.TrimSpace(os.Getenv("PERSEA_AGENT_SOCKET"))
	if sockPath == "" {
		if info, err := os.Stat(config.DefaultAgentSocketPath); err == nil && info.Mode()&os.ModeSocket != 0 {
			sockPath = config.DefaultAgentSocketPath
		}
	}
	if sockPath == "" {
		return
	}
	payload := map[string]any{
		"version":    1,
		"event":      event,
		"pane_id":    paneID,
		"generation": gen,
	}
	if sessionID != "" {
		payload["session_id"] = sessionID
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 220*time.Millisecond)
	defer cancel()
	dialer := &net.Dialer{Timeout: 100 * time.Millisecond}
	client := &http.Client{
		Transport: &http.Transport{
			DialContext: func(dctx context.Context, _, _ string) (net.Conn, error) {
				return dialer.DialContext(dctx, "unix", sockPath)
			},
		},
		Timeout: 220 * time.Millisecond,
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "http://localhost/api/agent/v1/occupancy-notify", bytes.NewReader(body))
	if err != nil {
		return
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1024))
	_ = resp.Body.Close()
}

func runAgentMarkCommand(args []string, stdout, stderr io.Writer) error {
	fs := flag.NewFlagSet("mark", flag.ContinueOnError)
	fs.SetOutput(stderr)
	kind := fs.String("kind", "", "agent provider slug (e.g. antigravity, claude, codex, cursor, grok-build, opencode, persea)")
	convID := fs.String("id", "", "conversation or session ID")
	role := fs.String("role", "", "agent role: primary, subagent, worker, ephemeral (defaults to PERSEA_AGENT_ROLE or primary)")
	state := fs.String("state", "", "activity state: working, idle, attention, unknown")
	launchCWD := fs.String("cwd", "", "directory where the agent session launched")
	title := fs.String("title", "", "optional short plain-text session title")
	parentID := fs.String("parent-id", "", "optional parent conversation/session ID (for forks or spawns)")
	relation := fs.String("relation", "", "optional lineage relation: fork, spawn, continuation (requires --parent-id)")
	gen := fs.String("gen", "", "launch-generation fencing token")
	explicitPID := fs.Int("pid", 0, "explicit agent process PID (must belong to target pane)")
	tmuxSocket := fs.String("tmux-socket", "", "explicit tmux socket path (defaults to $TMUX)")
	paneFlag := fs.String("pane", "", "explicit tmux pane ID (defaults to $TMUX_PANE)")
	clearFlag := fs.Bool("clear", false, "clear @persea_agent strictly when PID, start time, generation, and ID match")
	updateOnly := fs.Bool("update-only", false, "only update an existing marker owned by the same process and conversation (for delayed Stop/Notification hooks)")
	onlyFromState := fs.String("only-from-state", "", "only apply update when the existing marker's state equals this value (e.g. attention)")
	quiet := fs.Bool("quiet", false, "exit 0 silently when not in a valid foreground tmux pane (for hooks)")
	check := fs.Bool("check", false, "inspect tmux pane context and print diagnostics without writing")
	force := fs.Bool("force", false, "allow explicit --pane/--pid reconciliation without foreground TTY check")
	if _, err := parseInterspersedFlags(fs, args); err != nil {
		return err
	}

	fail := func(err error) error {
		if *quiet && !*check {
			return nil
		}
		return err
	}

	sock := strings.TrimSpace(*tmuxSocket)
	if sock == "" {
		var err error
		sock, err = parseTmuxSocketFromEnv(os.Getenv(agentMarkTmuxEnvVar))
		if err != nil {
			return fail(err)
		}
	} else {
		sock = filepath.Clean(sock)
		if !filepath.IsAbs(sock) {
			return fail(errors.New("--tmux-socket must be absolute"))
		}
	}
	paneID := strings.TrimSpace(*paneFlag)
	if paneID == "" {
		paneID = strings.TrimSpace(os.Getenv(agentMarkPaneEnvVar))
	}
	if !proto.ValidAgentPaneID(paneID) {
		return fail(errors.New("valid tmux pane ID ($TMUX_PANE or --pane) is required"))
	}

	uid := uint32(os.Getuid())
	pctx, err := readPaneMarkContext(sock, paneID, uid)
	if err != nil {
		return fail(err)
	}
	paneRdev, ttyErr := ttyDeviceNumber(pctx.paneTTY)

	startPID := os.Getppid()
	usedExplicitPID := false
	if *explicitPID > 0 {
		startPID = *explicitPID
		usedExplicitPID = true
	}
	chain, inPane := collectAncestorsToPane(startPID, pctx.panePID, uid, readProcStatEntry)
	if !inPane {
		return fail(fmt.Errorf("process %d is not a live descendant of pane %s pid %d", startPID, paneID, pctx.panePID))
	}
	candidate := selectAgentCandidate(chain, usedExplicitPID)

	var existing *proto.AgentMarker
	if pctx.rawMarker != "" {
		if decoded, ok := proto.DecodeAgentMarker([]byte(pctx.rawMarker)); ok && decoded.Pane == paneID {
			existing = &decoded
		}
	}

	var selfStat *procStatEntry
	if s, err := readProcStatEntry(os.Getpid()); err == nil {
		selfStat = &s
	}
	fgMatched := ttyErr == nil && isForegroundOnPaneTTY(candidate, pctx.panePID, paneRdev, selfStat)
	nestedUnderParent := hasLiveMarkedParent(chain, candidate, existing, readProcStatEntry)

	if *check {
		diag := map[string]any{
			"socket":              sock,
			"pane":                paneID,
			"pane_pid":            pctx.panePID,
			"pane_tty":            pctx.paneTTY,
			"ephemeral_pane":      pctx.isEphemeral,
			"candidate_pid":       candidate.PID,
			"candidate_comm":      candidate.Comm,
			"candidate_start":     candidate.StartTime,
			"candidate_pgrp":      candidate.PGRP,
			"candidate_tpgid":     candidate.TPGID,
			"foreground_tty":      fgMatched,
			"nested_under_parent": nestedUnderParent,
			"eligible":            (*force || (fgMatched && !nestedUnderParent)),
			"existing_marker":     existing,
		}
		enc := json.NewEncoder(stdout)
		enc.SetIndent("", "  ")
		_ = enc.Encode(diag)
		if !*force && (!fgMatched || nestedUnderParent) {
			return errors.New("pane is not eligible for hook registration (background, headless, or nested sub-agent)")
		}
		return nil
	}

	// Never let a nested child clobber an already-marked live parent, even if
	// invoked by a reconciler.
	if nestedUnderParent {
		return fail(fmt.Errorf("refusing to overwrite parent agent pid %d on pane %s from nested child pid %d", existing.PID, paneID, candidate.PID))
	}
	if !*force && !fgMatched {
		return fail(fmt.Errorf("refusing to mark pane %s: candidate pid %d (%s) is not foreground on tty %s", paneID, candidate.PID, candidate.Comm, pctx.paneTTY))
	}

	explicitGen := strings.TrimSpace(*gen)
	if explicitGen != "" && !proto.ValidAgentGen(explicitGen) {
		return fail(errors.New("invalid --gen value"))
	}
	idVal := strings.TrimSpace(*convID)
	if idVal != "" && !proto.ValidAgentID(idVal) {
		return fail(errors.New("invalid --id value"))
	}

	if *clearFlag {
		if existing == nil {
			return nil
		}
		if !clearMarkerAllowed(*existing, candidate, explicitGen, idVal, *force) {
			return nil
		}
		// Give the front door one fast chance to observe the live marker before
		// removal so short-lived sessions between polls are still recorded.
		notifyFrontdoorOccupancy("published", pctx.sessionID, paneID, existing.Gen)
		if !*force {
			if existing.Gen != "" {
				mutated, err := runFencedTmuxMutation(sock, paneID, uid, existing.Gen, true, "")
				if err != nil {
					return fail(fmt.Errorf("clear %s: %w", proto.AgentMarkerOption, err))
				}
				if mutated {
					notifyFrontdoorOccupancy("cleared", pctx.sessionID, paneID, existing.Gen)
				}
				return nil
			}
			// Legacy generation-less marker: compare-and-swap on pid+start and
			// absence of "gen" so a newer marker written during the pre-clear
			// notify cannot be clobbered.
			mutated, err := runFencedLegacyClear(sock, paneID, uid, existing.PID, existing.Start)
			if err != nil {
				return fail(fmt.Errorf("clear %s: %w", proto.AgentMarkerOption, err))
			}
			if mutated {
				notifyFrontdoorOccupancy("cleared", pctx.sessionID, paneID, "")
			}
			return nil
		}
		if _, err := runLocalTmux(sock, uid, "set-option", "-p", "-u", "-t", paneID, proto.AgentMarkerOption); err != nil {
			return fail(fmt.Errorf("clear %s: %w", proto.AgentMarkerOption, err))
		}
		notifyFrontdoorOccupancy("cleared", pctx.sessionID, paneID, existing.Gen)
		return nil
	}

	normKind := proto.NormalizeAgentKind(*kind)
	if normKind == "" {
		return fail(errors.New("valid --kind slug is required"))
	}
	onlyFrom := strings.ToLower(strings.TrimSpace(*onlyFromState))
	if onlyFrom != "" && !proto.ValidAgentState(onlyFrom) {
		return fail(fmt.Errorf("invalid --only-from-state %q (allowed: working, idle, attention, unknown)", *onlyFromState))
	}
	if *updateOnly {
		if !updateOnlyAllowed(existing, candidate, normKind, explicitGen, idVal) {
			return nil
		}
	}
	if onlyFrom != "" {
		if existing == nil || existing.State != onlyFrom {
			return nil
		}
	}

	rawRole := strings.TrimSpace(*role)
	if rawRole == "" {
		rawRole = strings.TrimSpace(os.Getenv(agentMarkRoleEnvVar))
	}
	// Ephemeral shell membership is tracked on the terminal visit by the front
	// door rather than stamped as an agent role, so promoting a Quick Shell
	// never leaves a sticky "ephemeral" role on the conversation.
	normRole, ok := proto.NormalizeAgentRole(rawRole)
	if !ok {
		return fail(fmt.Errorf("invalid --role %q (allowed: primary, subagent, worker, ephemeral)", rawRole))
	}
	// Never let an in-process sub-agent or worker role overwrite or downgrade an
	// already-marked live primary conversation on the exact same process (even
	// if the incoming mark omitted or echoed --id).
	if existing != nil &&
		existing.PID == candidate.PID &&
		existing.Start == candidate.StartTime &&
		(existing.Role == "" || existing.Role == proto.AgentRolePrimary) &&
		(normRole == proto.AgentRoleSubagent || normRole == proto.AgentRoleWorker) {
		return fail(fmt.Errorf("refusing to overwrite primary occupant on pane %s with %s role from same pid %d", paneID, normRole, candidate.PID))
	}
	normState := strings.ToLower(strings.TrimSpace(*state))
	if normState == "" {
		normState = proto.AgentStateUnknown
	}
	if !proto.ValidAgentState(normState) {
		return fail(fmt.Errorf("invalid --state %q (allowed: working, idle, attention, unknown)", normState))
	}

	sameOwnerConv := existing != nil &&
		existing.PID == candidate.PID &&
		existing.Start == candidate.StartTime &&
		existing.Kind == normKind &&
		(idVal == "" || existing.ID == "" || existing.ID == idVal)

	var cwdVal string
	explicitCWD := strings.TrimSpace(*launchCWD)
	cwdForceOverridden := false
	if sameOwnerConv && existing.LaunchCWD != "" && (!*force || *updateOnly || explicitCWD == "") {
		// Preserve the conversation's original launch directory across later
		// lifecycle events (e.g. tool calls or shell cd) so resume/fork
		// commands always launch in the directory where the session began.
		// An explicit non-update `--force --cwd <path>` can still correct it.
		cwdVal = existing.LaunchCWD
	} else {
		cwdVal = explicitCWD
		if cwdVal == "" {
			if wd, err := os.Getwd(); err == nil {
				cwdVal = wd
			}
		}
	}
	if cwdVal != "" {
		cleanCWD, ok := proto.SanitizeAgentPath(cwdVal)
		if !ok {
			return fail(errors.New("invalid --cwd path"))
		}
		cwdVal = cleanCWD
	}
	if sameOwnerConv && *force && !*updateOnly && explicitCWD != "" && cwdVal != existing.LaunchCWD {
		cwdForceOverridden = true
	}

	titleVal := strings.TrimSpace(*title)
	if titleVal != "" {
		cleanTitle, ok := proto.SanitizeAgentText(titleVal, 96)
		if !ok {
			return fail(errors.New("invalid --title"))
		}
		titleVal = cleanTitle
	} else if sameOwnerConv {
		titleVal = existing.Title
	}

	if idVal == "" && sameOwnerConv {
		idVal = existing.ID
	}

	parentVal := strings.TrimSpace(*parentID)
	relVal, relOK := proto.NormalizeAgentLineageKind(*relation)
	if !relOK {
		return fail(fmt.Errorf("invalid --relation %q (allowed: fork, spawn, continuation)", *relation))
	}
	if parentVal != "" {
		if !proto.ValidAgentID(parentVal) || (idVal != "" && parentVal == idVal) {
			return fail(errors.New("invalid --parent-id value"))
		}
		if relVal == "" {
			relVal = proto.AgentLineageFork
		}
	} else if relVal != "" {
		return fail(errors.New("--relation requires --parent-id"))
	} else if sameOwnerConv && existing.ParentID != "" {
		parentVal = existing.ParentID
		relVal = existing.Relation
	}

	// Preserve existing generation when updating the exact same process +
	// conversation; mint a fresh generation on any new process, conversation
	// switch (e.g. `/new`), or explicit `--force --cwd` correction so delayed
	// hooks fence cleanly and the registry picks up the corrected launch_cwd.
	effGen := explicitGen
	if effGen == "" {
		if sameOwnerConv && existing.Gen != "" && !cwdForceOverridden {
			effGen = existing.Gen
		} else {
			effGen = randomMarkGen(candidate.PID, candidate.StartTime)
		}
	}

	marker := proto.AgentMarker{
		Version:    1,
		Kind:       normKind,
		ID:         idVal,
		Role:       normRole,
		State:      normState,
		Pane:       paneID,
		PID:        candidate.PID,
		Start:      candidate.StartTime,
		Gen:        effGen,
		LaunchCWD:  cwdVal,
		Title:      titleVal,
		ParentID:   parentVal,
		Relation:   relVal,
		ReportedAt: time.Now().Unix(),
	}
	encoded, err := json.Marshal(marker)
	if err != nil {
		return fail(err)
	}
	if len(encoded) > proto.MaxAgentMarkerBytes && marker.Title != "" {
		marker.Title = ""
		encoded, _ = json.Marshal(marker)
	}
	if len(encoded) > proto.MaxAgentMarkerBytes && marker.LaunchCWD != "" {
		marker.LaunchCWD = ""
		encoded, _ = json.Marshal(marker)
	}
	if len(encoded) > proto.MaxAgentMarkerBytes && marker.ParentID != "" {
		marker.ParentID = ""
		marker.Relation = ""
		encoded, _ = json.Marshal(marker)
	}
	if len(encoded) > proto.MaxAgentMarkerBytes {
		return fail(fmt.Errorf("marker exceeds %d bytes", proto.MaxAgentMarkerBytes))
	}
	if _, ok := proto.DecodeAgentMarker(encoded); !ok {
		return fail(errors.New("encoded marker failed self-validation"))
	}
	// Fence normal writes against concurrent replacement so a delayed hook
	// publication can never overwrite a newer occupant that won the pane.
	if !*force {
		// Revalidate candidate liveness right before fenced mutation so a
		// hook from an already-exited process cannot race ahead of a successor.
		if curStat, err := readProcStatEntry(candidate.PID); err != nil || curStat.StartTime != candidate.StartTime || curStat.UID != uid || curStat.State == "Z" || curStat.State == "X" {
			return fail(errors.New("candidate agent process exited before marker publication"))
		}
		if existing != nil && existing.Gen != "" {
			mutated, err := runFencedTmuxMutation(sock, paneID, uid, existing.Gen, false, string(encoded))
			if err != nil {
				return fail(fmt.Errorf("write %s: %w", proto.AgentMarkerOption, err))
			}
			if mutated {
				notifyFrontdoorOccupancy("published", pctx.sessionID, paneID, effGen)
			}
			return nil
		}
		if existing != nil && existing.Gen == "" {
			mutated, err := runFencedLegacyMutation(sock, paneID, uid, existing.PID, existing.Start, false, string(encoded))
			if err != nil {
				return fail(fmt.Errorf("write %s: %w", proto.AgentMarkerOption, err))
			}
			if mutated {
				notifyFrontdoorOccupancy("published", pctx.sessionID, paneID, effGen)
			}
			return nil
		}
		if pctx.rawMarker == "" {
			mutated, err := runFencedTmuxMutation(sock, paneID, uid, "", false, string(encoded))
			if err != nil {
				return fail(fmt.Errorf("write %s: %w", proto.AgentMarkerOption, err))
			}
			if mutated {
				notifyFrontdoorOccupancy("published", pctx.sessionID, paneID, effGen)
			}
			return nil
		}
		// Non-empty raw marker that failed local decoding (e.g. a newer
		// schema during rolling upgrade or corruption): refuse to clobber
		// unconditionally without --force.
		return fail(errors.New("refusing unfenced overwrite of unrecognized existing marker without --force"))
	}
	// Guarded direct pane-option write (used for --force; checked by
	// internal/broker/broker_test.go).
	var buf bytes.Buffer
	buf.Write(encoded)
	if _, err := runLocalTmux(sock, uid, "set-option", "-p", "-t", paneID, proto.AgentMarkerOption, buf.String()); err != nil {
		return fail(fmt.Errorf("write %s: %w", proto.AgentMarkerOption, err))
	}
	notifyFrontdoorOccupancy("published", pctx.sessionID, paneID, effGen)
	return nil
}
