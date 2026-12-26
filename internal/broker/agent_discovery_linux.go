//go:build linux

package broker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/gorilla/websocket"

	"persea-terminal/internal/proto"
)

const (
	maxProcScanEntries       = 65536
	maxFDScanEntries         = 4096
	maxProcLocksBytes        = 2 << 20
	maxPresenceEntries       = 16384
	maxClaudeSessionBytes    = 16 << 10
	codexDaemonBudget        = 450 * time.Millisecond
	codexDaemonMaxFrameBytes = 256 << 10
	codexMaxLoadedListIDs    = 96
	codexMaxLoadedPages      = 4
)

type discoveryOutcome uint8

const (
	discoveryNotPresent discoveryOutcome = iota
	discoveryMatched
	discoveryUnavailable
)

var agyPresenceUUIDRE = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

type fullProcInfo struct {
	PID       int
	PPID      int
	PGRP      int
	TTYNr     uint64
	TPGID     int
	Comm      string
	State     string
	StartTime uint64
	UID       uint32
}

type discoveredAgent struct {
	Kind          string
	ID            string
	State         string
	LaunchCWD     string
	Title         string
	ParentAgentID string
	LineageKind   string
	ReportedAt    int64
	Source        string // proto.AgentWitnessSourceProcess or proto.AgentWitnessSourceInferred
	PID           int
	Start         uint64
}

type codexLoadedThread struct {
	ID            string
	CWD           string
	NormCWD       string
	Name          string
	State         string
	ParentAgentID string
	LineageKind   string
	UpdatedAt     int64
	Ephemeral     bool
	ThreadSource  string
}

type discoveryCandidate struct {
	Key         string // physical pane dedupe key: selectorKey + "\x00" + paneID
	PaneID      string
	PanePID     int
	Kind        string
	PaneRawPath string
	PaneTitle   string
	TitleLossy  bool
	// Live hook marker info when reconciling an existing live marker for in-process changes.
	LiveMarker *proto.AgentMarker
}

type stickyCodexBinding struct {
	PID      int
	Start    uint64
	ThreadID string
}

type batchDiscoveryResult struct {
	Matched     map[string]discoveredAgent
	Unavailable map[string]bool
}

type agentDiscoveryEnv struct {
	procRoot         string
	homeDir          string
	claudeConfigDir  string
	codexHomeDir     string
	expectedUID      uint32
	queryCodexDaemon func(ctx context.Context, codexHomeDir string, expectedUID uint32) ([]codexLoadedThread, bool)
	onProcScan       func()
	onProcLocksRead  func()
}

func candidatesNeedProcScan(candidates []discoveryCandidate) bool {
	for _, cand := range candidates {
		if !(cand.Kind == "codex" && cand.LiveMarker != nil) {
			return true
		}
	}
	return false
}

func resolveEnvAbsDir(envKey string, expectedUID uint32) string {
	if uint32(os.Geteuid()) != expectedUID {
		return ""
	}
	raw := strings.TrimSpace(os.Getenv(envKey))
	if raw == "" || !filepath.IsAbs(raw) {
		return ""
	}
	return filepath.Clean(raw)
}

func defaultAgentDiscoveryEnv(expectedUID uint32) agentDiscoveryEnv {
	home := homeDirForUID(expectedUID)
	claudeDir := resolveEnvAbsDir("CLAUDE_CONFIG_DIR", expectedUID)
	if claudeDir == "" && home != "" {
		claudeDir = filepath.Join(home, ".claude")
	}
	codexDir := resolveEnvAbsDir("CODEX_HOME", expectedUID)
	if codexDir == "" && home != "" {
		codexDir = filepath.Join(home, ".codex")
	}
	return agentDiscoveryEnv{
		procRoot:         "/proc",
		homeDir:          home,
		claudeConfigDir:  claudeDir,
		codexHomeDir:     codexDir,
		expectedUID:      expectedUID,
		queryCodexDaemon: queryCodexDaemonThreads,
	}
}

func (e agentDiscoveryEnv) effectiveClaudeDir() string {
	if e.claudeConfigDir != "" {
		return e.claudeConfigDir
	}
	if e.homeDir != "" {
		return filepath.Join(e.homeDir, ".claude")
	}
	return ""
}

func (e agentDiscoveryEnv) effectiveCodexDir() string {
	if e.codexHomeDir != "" {
		return e.codexHomeDir
	}
	if e.homeDir != "" {
		return filepath.Join(e.homeDir, ".codex")
	}
	return ""
}

type procRootAgentInspector struct {
	procRoot string
}

func (p procRootAgentInspector) Inspect(ctx context.Context, pid int) (agentProcInfo, error) {
	if ctx != nil {
		select {
		case <-ctx.Done():
			return agentProcInfo{}, ctx.Err()
		default:
		}
	}
	full, err := readFullProcStat(p.procRoot, pid)
	if err != nil {
		return agentProcInfo{}, err
	}
	return agentProcInfo{
		PID:       full.PID,
		PPID:      full.PPID,
		State:     full.State,
		StartTime: full.StartTime,
		UID:       full.UID,
	}, nil
}

func procInspectorForEnv(env agentDiscoveryEnv) agentProcInspector {
	if env.procRoot == "" || env.procRoot == "/proc" {
		return nil
	}
	return procRootAgentInspector{procRoot: env.procRoot}
}

func readFullProcStat(procRoot string, pid int) (fullProcInfo, error) {
	if pid <= 0 {
		return fullProcInfo{}, errors.New("invalid pid")
	}
	procDir := filepath.Join(procRoot, strconv.Itoa(pid))
	fi, err := os.Stat(procDir)
	if err != nil {
		return fullProcInfo{}, err
	}
	st, ok := fi.Sys().(*syscall.Stat_t)
	if !ok {
		return fullProcInfo{}, errors.New("missing process uid")
	}
	raw, err := os.ReadFile(filepath.Join(procDir, "stat"))
	if err != nil {
		return fullProcInfo{}, err
	}
	s := string(raw)
	openIdx := strings.IndexByte(s, '(')
	closeIdx := strings.LastIndexByte(s, ')')
	if openIdx < 0 || closeIdx <= openIdx {
		return fullProcInfo{}, errors.New("malformed /proc stat")
	}
	comm := s[openIdx+1 : closeIdx]
	fields := strings.Fields(s[closeIdx+1:])
	if len(fields) <= 19 {
		return fullProcInfo{}, errors.New("short /proc stat")
	}
	// After ")": fields[0]=state(3), [1]=ppid(4), [2]=pgrp(5), [4]=tty_nr(7), [5]=tpgid(8), [19]=starttime(22).
	state := fields[0]
	ppid, err := strconv.Atoi(fields[1])
	if err != nil || ppid < 0 {
		return fullProcInfo{}, errors.New("invalid ppid")
	}
	pgrp, err := strconv.Atoi(fields[2])
	if err != nil {
		return fullProcInfo{}, errors.New("invalid pgrp")
	}
	ttyNrSigned, err := strconv.ParseInt(fields[4], 10, 64)
	if err != nil {
		return fullProcInfo{}, errors.New("invalid tty_nr")
	}
	tpgid, err := strconv.Atoi(fields[5])
	if err != nil {
		return fullProcInfo{}, errors.New("invalid tpgid")
	}
	start, err := strconv.ParseUint(fields[19], 10, 64)
	if err != nil || start == 0 {
		return fullProcInfo{}, errors.New("invalid start time")
	}
	var ttyNr uint64
	if ttyNrSigned > 0 {
		ttyNr = uint64(ttyNrSigned)
	}
	return fullProcInfo{
		PID:       pid,
		PPID:      ppid,
		PGRP:      pgrp,
		TTYNr:     ttyNr,
		TPGID:     tpgid,
		Comm:      comm,
		State:     state,
		StartTime: start,
		UID:       st.Uid,
	}, nil
}

// resolvePaneForegroundCWD returns the kernel working directory of the pane's
// foreground process group (TPGID) when readable and different from panePID,
// falling back to panePID's own /proc/<pid>/cwd. This matches tmux's foreground
// pane_current_path without trusting terminal escape sequences (OSC 7).
func resolvePaneForegroundCWD(panePID int) string {
	if panePID <= 0 {
		return ""
	}
	if stat, err := readFullProcStat("/proc", panePID); err == nil && stat.TPGID > 0 && stat.TPGID != panePID {
		if target, err := os.Readlink(fmt.Sprintf("/proc/%d/cwd", stat.TPGID)); err == nil && target != "" {
			if info, err := os.Stat(target); err == nil && info.IsDir() {
				return target
			}
		}
	}
	if target, err := os.Readlink(fmt.Sprintf("/proc/%d/cwd", panePID)); err == nil && target != "" {
		return target
	}
	return ""
}

func scanUIDProcesses(ctx context.Context, procRoot string, expectedUID uint32) (map[int]fullProcInfo, bool) {
	if ctx != nil && ctx.Err() != nil {
		return nil, false
	}
	dir, err := os.Open(procRoot)
	if err != nil {
		return nil, false
	}
	defer dir.Close()
	table := make(map[int]fullProcInfo, 128)
	scanned := 0
	for {
		if ctx != nil && ctx.Err() != nil {
			return nil, false
		}
		entries, readErr := dir.ReadDir(256)
		for _, entry := range entries {
			if !entry.IsDir() {
				continue
			}
			name := entry.Name()
			if len(name) == 0 || name[0] < '1' || name[0] > '9' {
				continue
			}
			pid, err := strconv.Atoi(name)
			if err != nil || pid <= 0 {
				continue
			}
			scanned++
			if scanned > maxProcScanEntries {
				return nil, false
			}
			// Pre-filter by directory UID before opening /proc/<pid>/stat so we
			// skip unrelated users cheaply and cleanly.
			fi, err := os.Stat(filepath.Join(procRoot, name))
			if err != nil {
				continue
			}
			st, ok := fi.Sys().(*syscall.Stat_t)
			if !ok || st.Uid != expectedUID {
				continue
			}
			info, err := readFullProcStat(procRoot, pid)
			if err != nil || info.UID != expectedUID {
				continue
			}
			table[pid] = info
		}
		if errors.Is(readErr, io.EOF) {
			break
		}
		if readErr != nil {
			return nil, false
		}
	}
	return table, true
}

// findUniqueForegroundAgentProc finds the single live foreground process of
// expectedKind descending from panePID on panePID's controlling TTY. Reading
// tty_nr directly from /proc/<panePID>/stat avoids any dependency on host
// /dev/pts visibility under PrivateDevices=yes systemd sandboxes.
// It distinguishes definitive absence (discoveryNotPresent) from ambiguous
// multi-process ownership or unreadable pane state (discoveryUnavailable).
func findUniqueForegroundAgentProc(
	table map[int]fullProcInfo,
	panePID int,
	expectedKind string,
	expectedUID uint32,
) (fullProcInfo, discoveryOutcome) {
	paneInfo, ok := table[panePID]
	if !ok {
		return fullProcInfo{}, discoveryUnavailable
	}
	if isDeadProcState(paneInfo.State) || paneInfo.UID != expectedUID || paneInfo.TTYNr == 0 || paneInfo.TPGID <= 0 {
		return fullProcInfo{}, discoveryNotPresent
	}
	var matched fullProcInfo
	matchCount := 0
	for _, p := range table {
		if isDeadProcState(p.State) || p.UID != expectedUID {
			continue
		}
		if p.TTYNr != paneInfo.TTYNr || p.TPGID != paneInfo.TPGID || p.PGRP != paneInfo.TPGID {
			continue
		}
		if detectAgentKindFromCommand(p.Comm) != expectedKind {
			continue
		}
		if !descendsFromPane(table, p.PID, panePID, expectedUID) {
			continue
		}
		matched = p
		matchCount++
		if matchCount > 1 {
			return fullProcInfo{}, discoveryUnavailable
		}
	}
	if matchCount != 1 {
		return fullProcInfo{}, discoveryNotPresent
	}
	return matched, discoveryMatched
}

func descendsFromPane(table map[int]fullProcInfo, pid, panePID int, expectedUID uint32) bool {
	if pid == panePID {
		return true
	}
	cur := pid
	seen := map[int]bool{pid: true}
	for depth := 0; depth < maxAgentAncestryDepth && cur > 1; depth++ {
		info, ok := table[cur]
		if !ok || isDeadProcState(info.State) || info.UID != expectedUID {
			return false
		}
		if info.PPID == panePID {
			pinfo, pok := table[panePID]
			return pok && !isDeadProcState(pinfo.State) && pinfo.UID == expectedUID
		}
		if seen[info.PPID] {
			return false
		}
		seen[info.PPID] = true
		cur = info.PPID
	}
	return false
}

func confirmPaneAndProcAlive(procRoot string, panePID int, expectedUID uint32, want fullProcInfo) bool {
	return confirmPaneProc(procRoot, panePID, expectedUID, want, true)
}

func confirmPaneProc(procRoot string, panePID int, expectedUID uint32, want fullProcInfo, requireForeground bool) bool {
	paneCur, err := readFullProcStat(procRoot, panePID)
	if err != nil || isDeadProcState(paneCur.State) || paneCur.UID != expectedUID || paneCur.TTYNr == 0 {
		return false
	}
	if requireForeground && paneCur.TPGID <= 0 {
		return false
	}
	cur, err := readFullProcStat(procRoot, want.PID)
	if err != nil {
		return false
	}
	if isDeadProcState(cur.State) || cur.UID != expectedUID || cur.StartTime != want.StartTime || cur.TTYNr != paneCur.TTYNr {
		return false
	}
	if requireForeground {
		return cur.TPGID == paneCur.TPGID && cur.PGRP == paneCur.TPGID
	}
	return true
}

func validFullAbsPath(raw string) (string, bool) {
	if raw == "" || !filepath.IsAbs(raw) {
		return "", false
	}
	for i := 0; i < len(raw); i++ {
		if raw[i] < 0x20 || raw[i] == 0x7f {
			return "", false
		}
	}
	return filepath.Clean(raw), true
}

func readRawProcCWD(procRoot string, pid int) string {
	target, err := os.Readlink(filepath.Join(procRoot, strconv.Itoa(pid), "cwd"))
	if err != nil {
		return ""
	}
	clean, ok := validFullAbsPath(target)
	if !ok {
		return ""
	}
	return clean
}

func readProcCWD(procRoot string, pid int) string {
	target, err := os.Readlink(filepath.Join(procRoot, strconv.Itoa(pid), "cwd"))
	if err != nil {
		return ""
	}
	clean, ok := proto.SanitizeAgentPath(target)
	if !ok {
		return ""
	}
	return clean
}

func evalCleanPath(p string) string {
	if p == "" {
		return ""
	}
	clean := filepath.Clean(p)
	if resolved, err := filepath.EvalSymlinks(clean); err == nil && resolved != "" {
		return filepath.Clean(resolved)
	}
	return clean
}

type procLockKey struct {
	major uint32
	minor uint32
	ino   uint64
}

func linuxDevMajor(dev uint64) uint32 {
	return uint32((dev>>8)&0xfff) | uint32((dev>>32)&^uint64(0xfff))
}

func linuxDevMinor(dev uint64) uint32 {
	return uint32(dev&0xff) | uint32((dev>>12)&^uint64(0xff))
}

type procLocksCache struct {
	loaded bool
	ok     bool
	byPID  map[int]map[procLockKey]bool
}

func parseProcLocksFLOCKByPID(raw []byte) map[int]map[procLockKey]bool {
	byPID := map[int]map[procLockKey]bool{}
	for _, line := range strings.Split(string(raw), "\n") {
		if line == "" {
			continue
		}
		fields := strings.Fields(line)
		// Active lock line: "<n>: FLOCK ADVISORY WRITE <pid> <hexMaj>:<hexMin>:<ino> <start> <end>"
		// Blocked waiters have fields[1] == "->" and do not hold the lock yet.
		if len(fields) < 6 || fields[1] != "FLOCK" {
			continue
		}
		pid, err := strconv.Atoi(fields[4])
		if err != nil || pid <= 0 {
			continue
		}
		devParts := strings.Split(fields[5], ":")
		if len(devParts) != 3 {
			continue
		}
		maj, err1 := strconv.ParseUint(devParts[0], 16, 32)
		minVal, err2 := strconv.ParseUint(devParts[1], 16, 32)
		ino, err3 := strconv.ParseUint(devParts[2], 10, 64)
		if err1 != nil || err2 != nil || err3 != nil || ino == 0 {
			continue
		}
		set := byPID[pid]
		if set == nil {
			set = map[procLockKey]bool{}
			byPID[pid] = set
		}
		set[procLockKey{major: uint32(maj), minor: uint32(minVal), ino: ino}] = true
	}
	return byPID
}

func (c *procLocksCache) locksForPID(env agentDiscoveryEnv, wantPID int) (map[procLockKey]bool, bool) {
	if !c.loaded {
		c.loaded = true
		if env.onProcLocksRead != nil {
			env.onProcLocksRead()
		}
		locksFile, err := os.Open(filepath.Join(env.procRoot, "locks"))
		if err != nil {
			c.ok = false
			return nil, false
		}
		raw, err := io.ReadAll(io.LimitReader(locksFile, maxProcLocksBytes+1))
		_ = locksFile.Close()
		if err != nil || len(raw) > maxProcLocksBytes {
			c.ok = false
			return nil, false
		}
		c.byPID = parseProcLocksFLOCKByPID(raw)
		c.ok = true
	}
	if !c.ok {
		return nil, false
	}
	return c.byPID[wantPID], true
}

func parseProcLocksFLOCKForPID(raw []byte, wantPID int) map[procLockKey]bool {
	locked := parseProcLocksFLOCKByPID(raw)[wantPID]
	if locked == nil {
		return map[procLockKey]bool{}
	}
	return locked
}

// resolveAntigravityViaProcLocks identifies the active presence lock held by
// fgPID without requiring ptrace_may_access(PTRACE_MODE_READ_FSCREDS) on
// /proc/<pid>/fd (which returns EACCES when the broker runs under a shared
// service Group= that differs from the user's primary login GID).
func resolveAntigravityViaProcLocks(
	ctx context.Context,
	env agentDiscoveryEnv,
	presenceDir string,
	fgPID int,
	locksCache *procLocksCache,
) (string, discoveryOutcome) {
	if ctx != nil && ctx.Err() != nil {
		return "", discoveryUnavailable
	}
	if locksCache == nil {
		locksCache = &procLocksCache{}
	}
	locked, ok := locksCache.locksForPID(env, fgPID)
	if !ok {
		return "", discoveryUnavailable
	}
	if len(locked) == 0 {
		return "", discoveryNotPresent
	}

	dir, err := os.OpenFile(presenceDir, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_DIRECTORY, 0)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return "", discoveryNotPresent
		}
		return "", discoveryUnavailable
	}
	defer dir.Close()
	dfi, err := dir.Stat()
	if err != nil || !dfi.IsDir() {
		return "", discoveryUnavailable
	}
	dst, ok := dfi.Sys().(*syscall.Stat_t)
	if !ok || dst.Uid != env.expectedUID {
		return "", discoveryUnavailable
	}
	presenceRoot, err := os.OpenRoot(presenceDir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return "", discoveryNotPresent
		}
		return "", discoveryUnavailable
	}
	defer presenceRoot.Close()
	rfi, err := presenceRoot.Stat(".")
	if err != nil || !rfi.IsDir() {
		return "", discoveryUnavailable
	}
	rst, ok := rfi.Sys().(*syscall.Stat_t)
	if !ok || rst.Uid != env.expectedUID || rst.Dev != dst.Dev || rst.Ino != dst.Ino {
		return "", discoveryUnavailable
	}

	foundUUID := ""
	scanned := 0
	for {
		if ctx != nil && ctx.Err() != nil {
			return "", discoveryUnavailable
		}
		entries, readErr := dir.ReadDir(256)
		for _, entry := range entries {
			scanned++
			if scanned > maxPresenceEntries {
				return "", discoveryUnavailable
			}
			name := entry.Name()
			if !strings.HasSuffix(name, ".lock") {
				continue
			}
			stem := strings.TrimSuffix(name, ".lock")
			if !agyPresenceUUIDRE.MatchString(stem) {
				continue
			}
			// Descriptor-relative fstatat(..., AT_SYMLINK_NOFOLLOW) pinned to
			// the validated presence directory FD; fail closed on any non-ENOENT
			// stat error so unreadable candidates cannot mask multi-lock ambiguity.
			lfi, err := presenceRoot.Lstat(name)
			if err != nil {
				if errors.Is(err, os.ErrNotExist) {
					continue
				}
				return "", discoveryUnavailable
			}
			if !lfi.Mode().IsRegular() || lfi.Mode()&os.ModeSymlink != 0 {
				continue
			}
			lst, ok := lfi.Sys().(*syscall.Stat_t)
			if !ok {
				return "", discoveryUnavailable
			}
			if lst.Uid != env.expectedUID {
				continue
			}
			key := procLockKey{
				major: linuxDevMajor(uint64(lst.Dev)),
				minor: linuxDevMinor(uint64(lst.Dev)),
				ino:   lst.Ino,
			}
			if !locked[key] {
				continue
			}
			norm := strings.ToLower(stem)
			if foundUUID == "" {
				foundUUID = norm
			} else if foundUUID != norm {
				return "", discoveryUnavailable
			}
		}
		if errors.Is(readErr, io.EOF) {
			break
		}
		if readErr != nil {
			return "", discoveryUnavailable
		}
	}
	// Verify presenceDir was not replaced during the scan before accepting.
	postFI, err := os.Lstat(presenceDir)
	if err != nil || !postFI.IsDir() || postFI.Mode()&os.ModeSymlink != 0 {
		return "", discoveryUnavailable
	}
	postSt, ok := postFI.Sys().(*syscall.Stat_t)
	if !ok || postSt.Uid != env.expectedUID || postSt.Dev != dst.Dev || postSt.Ino != dst.Ino {
		return "", discoveryUnavailable
	}
	if foundUUID == "" {
		return "", discoveryNotPresent
	}
	return foundUUID, discoveryMatched
}

// resolveAntigravityProcess checks open FDs of an `agy` process (falling back
// to /proc/locks when /proc/<pid>/fd returns EACCES under cross-GID broker
// sandboxing) for a single valid UUID lock under `<home>/.gemini/antigravity-cli/presence/`.
func resolveAntigravityProcess(ctx context.Context, env agentDiscoveryEnv, panePID int, fg fullProcInfo, paneRawPath string, requireForeground bool, locksCache *procLocksCache) (discoveredAgent, discoveryOutcome) {
	if env.homeDir == "" {
		return discoveredAgent{}, discoveryUnavailable
	}
	if ctx != nil && ctx.Err() != nil {
		return discoveredAgent{}, discoveryUnavailable
	}
	presenceDir := filepath.Join(env.homeDir, ".gemini", "antigravity-cli", "presence")
	pfi, err := os.Lstat(presenceDir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return discoveredAgent{}, discoveryNotPresent
		}
		return discoveredAgent{}, discoveryUnavailable
	}
	if !pfi.IsDir() || pfi.Mode()&os.ModeSymlink != 0 {
		return discoveredAgent{}, discoveryUnavailable
	}
	if pst, ok := pfi.Sys().(*syscall.Stat_t); !ok || pst.Uid != env.expectedUID {
		return discoveredAgent{}, discoveryUnavailable
	}

	foundUUID := ""
	useProcLocks := false
	fdDir := filepath.Join(env.procRoot, strconv.Itoa(fg.PID), "fd")
	f, err := os.Open(fdDir)
	if err != nil {
		if isDefinitiveProcAbsence(err) {
			return discoveredAgent{}, discoveryNotPresent
		}
		if errors.Is(err, os.ErrPermission) {
			useProcLocks = true
		} else {
			return discoveredAgent{}, discoveryUnavailable
		}
	} else {
		scanned := 0
	fdLoop:
		for {
			if ctx != nil && ctx.Err() != nil {
				_ = f.Close()
				return discoveredAgent{}, discoveryUnavailable
			}
			entries, readErr := f.ReadDir(256)
			for _, entry := range entries {
				scanned++
				if scanned > maxFDScanEntries {
					_ = f.Close()
					return discoveredAgent{}, discoveryUnavailable
				}
				target, err := os.Readlink(filepath.Join(fdDir, entry.Name()))
				if err != nil {
					if errors.Is(err, os.ErrNotExist) {
						continue
					}
					if errors.Is(err, os.ErrPermission) {
						foundUUID = ""
						useProcLocks = true
						break fdLoop
					}
					_ = f.Close()
					return discoveredAgent{}, discoveryUnavailable
				}
				if strings.HasSuffix(target, " (deleted)") {
					continue
				}
				if filepath.Dir(target) != presenceDir || !strings.HasSuffix(target, ".lock") {
					continue
				}
				stem := strings.TrimSuffix(filepath.Base(target), ".lock")
				if !agyPresenceUUIDRE.MatchString(stem) {
					continue
				}
				lfi, err := os.Lstat(target)
				if err != nil {
					if errors.Is(err, os.ErrNotExist) {
						continue
					}
					_ = f.Close()
					return discoveredAgent{}, discoveryUnavailable
				}
				if !lfi.Mode().IsRegular() || lfi.Mode()&os.ModeSymlink != 0 {
					continue
				}
				if lst, ok := lfi.Sys().(*syscall.Stat_t); !ok || lst.Uid != env.expectedUID {
					continue
				}
				norm := strings.ToLower(stem)
				if foundUUID == "" {
					foundUUID = norm
				} else if foundUUID != norm {
					// Multiple distinct presence locks on one process: ambiguous.
					_ = f.Close()
					return discoveredAgent{}, discoveryUnavailable
				}
			}
			if errors.Is(readErr, io.EOF) {
				break
			}
			if readErr != nil {
				if errors.Is(readErr, os.ErrPermission) {
					foundUUID = ""
					useProcLocks = true
					break
				}
				_ = f.Close()
				return discoveredAgent{}, discoveryUnavailable
			}
		}
		_ = f.Close()
	}

	if useProcLocks {
		var lockOutcome discoveryOutcome
		foundUUID, lockOutcome = resolveAntigravityViaProcLocks(ctx, env, presenceDir, fg.PID, locksCache)
		if lockOutcome == discoveryUnavailable {
			return discoveredAgent{}, discoveryUnavailable
		}
	}
	if foundUUID == "" {
		if !confirmPaneProc(env.procRoot, panePID, env.expectedUID, fg, requireForeground) {
			return discoveredAgent{}, discoveryNotPresent
		}
		// presenceDir exists and is UID-owned while agy is still alive with no
		// open lock (e.g., mid-switch between conversations): treat as
		// inconclusive so guarded snapshots fail closed rather than trusting a
		// stale hook marker.
		return discoveredAgent{}, discoveryUnavailable
	}
	if !confirmPaneProc(env.procRoot, panePID, env.expectedUID, fg, requireForeground) {
		return discoveredAgent{}, discoveryNotPresent
	}
	launchCWD := readProcCWD(env.procRoot, fg.PID)
	if launchCWD == "" && paneRawPath != "" {
		if clean, ok := proto.SanitizeAgentPath(paneRawPath); ok {
			launchCWD = clean
		}
	}
	return discoveredAgent{
		Kind:      "antigravity",
		ID:        foundUUID,
		State:     proto.AgentStateUnknown,
		LaunchCWD: launchCWD,
		Source:    proto.AgentWitnessSourceProcess,
		PID:       fg.PID,
		Start:     fg.StartTime,
	}, discoveryMatched
}

// resolveClaudeProcess reads `<home>/.claude/sessions/<pid>.json` with strict
// ownership, regular-file, PID, and /proc start-tick corroboration.
func resolveClaudeProcess(ctx context.Context, env agentDiscoveryEnv, panePID int, fg fullProcInfo, paneID string, requireForeground bool) (discoveredAgent, discoveryOutcome) {
	claudeDir := env.effectiveClaudeDir()
	if claudeDir == "" {
		return discoveredAgent{}, discoveryUnavailable
	}
	if ctx != nil && ctx.Err() != nil {
		return discoveredAgent{}, discoveryUnavailable
	}
	sessionsDir := filepath.Join(claudeDir, "sessions")
	dfi, err := os.Lstat(sessionsDir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return discoveredAgent{}, discoveryNotPresent
		}
		return discoveredAgent{}, discoveryUnavailable
	}
	if !dfi.IsDir() || dfi.Mode()&os.ModeSymlink != 0 {
		return discoveredAgent{}, discoveryUnavailable
	}
	if dst, ok := dfi.Sys().(*syscall.Stat_t); !ok || dst.Uid != env.expectedUID {
		return discoveredAgent{}, discoveryUnavailable
	}

	sessionFile := filepath.Join(sessionsDir, fmt.Sprintf("%d.json", fg.PID))
	lfi, err := os.Lstat(sessionFile)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			if !confirmPaneProc(env.procRoot, panePID, env.expectedUID, fg, requireForeground) {
				return discoveredAgent{}, discoveryNotPresent
			}
			// sessionsDir exists and is UID-owned while claude is still alive
			// without <pid>.json (e.g., mid-rewrite or vanished metadata): fail
			// closed for reconciliation instead of trusting a potentially stale
			// hook marker.
			return discoveredAgent{}, discoveryUnavailable
		}
		return discoveredAgent{}, discoveryUnavailable
	}
	if !lfi.Mode().IsRegular() || lfi.Mode()&os.ModeSymlink != 0 || lfi.Size() > maxClaudeSessionBytes {
		return discoveredAgent{}, discoveryUnavailable
	}
	if lst, ok := lfi.Sys().(*syscall.Stat_t); !ok || lst.Uid != env.expectedUID {
		return discoveredAgent{}, discoveryUnavailable
	}
	f, err := os.OpenFile(sessionFile, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			if !confirmPaneProc(env.procRoot, panePID, env.expectedUID, fg, requireForeground) {
				return discoveredAgent{}, discoveryNotPresent
			}
			return discoveredAgent{}, discoveryUnavailable
		}
		return discoveredAgent{}, discoveryUnavailable
	}
	defer f.Close()
	ffi, err := f.Stat()
	if err != nil || !ffi.Mode().IsRegular() || ffi.Size() > maxClaudeSessionBytes {
		return discoveredAgent{}, discoveryUnavailable
	}
	if fst, ok := ffi.Sys().(*syscall.Stat_t); !ok || fst.Uid != env.expectedUID {
		return discoveredAgent{}, discoveryUnavailable
	}
	raw, err := io.ReadAll(io.LimitReader(f, maxClaudeSessionBytes+1))
	if err != nil || len(raw) == 0 || len(raw) > maxClaudeSessionBytes {
		return discoveredAgent{}, discoveryUnavailable
	}

	var doc struct {
		PID       int             `json:"pid"`
		ProcStart json.RawMessage `json:"procStart"`
		SessionID string          `json:"sessionId"`
		CWD       string          `json:"cwd"`
		Kind      string          `json:"kind"`
		Tmux      string          `json:"tmux"`
		Name      string          `json:"name"`
		Status    string          `json:"status"`
		UpdatedAt int64           `json:"updatedAt"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		return discoveredAgent{}, discoveryUnavailable
	}
	procStartStr := strings.TrimSpace(string(doc.ProcStart))
	if len(procStartStr) >= 2 && procStartStr[0] == '"' && procStartStr[len(procStartStr)-1] == '"' {
		var unquoted string
		if err := json.Unmarshal(doc.ProcStart, &unquoted); err != nil {
			return discoveredAgent{}, discoveryUnavailable
		}
		procStartStr = strings.TrimSpace(unquoted)
	}
	if doc.PID != fg.PID || procStartStr != strconv.FormatUint(fg.StartTime, 10) {
		return discoveredAgent{}, discoveryUnavailable
	}
	if doc.Kind != "interactive" {
		return discoveredAgent{}, discoveryNotPresent
	}
	if !proto.ValidAgentID(doc.SessionID) {
		return discoveredAgent{}, discoveryUnavailable
	}
	// If tmux metadata is present, verify its pane ID suffix is well-formed and matches paneID.
	if doc.Tmux != "" && paneID != "" {
		pct := strings.LastIndexByte(doc.Tmux, '%')
		if pct < 0 {
			return discoveredAgent{}, discoveryUnavailable
		}
		suffix := doc.Tmux[pct:]
		if !proto.ValidAgentPaneID(suffix) {
			return discoveredAgent{}, discoveryUnavailable
		}
		if suffix != paneID {
			return discoveredAgent{}, discoveryNotPresent
		}
	}
	if !confirmPaneProc(env.procRoot, panePID, env.expectedUID, fg, requireForeground) {
		return discoveredAgent{}, discoveryNotPresent
	}

	state := proto.AgentStateUnknown
	switch strings.ToLower(strings.TrimSpace(doc.Status)) {
	case "busy", "working", "running":
		state = proto.AgentStateWorking
	case "idle":
		state = proto.AgentStateIdle
	case "waiting", "attention", "permission":
		state = proto.AgentStateAttention
	}
	var cleanCWD string
	if doc.CWD != "" {
		if p, ok := proto.SanitizeAgentPath(doc.CWD); ok {
			cleanCWD = p
		}
	}
	if cleanCWD == "" {
		cleanCWD = readProcCWD(env.procRoot, fg.PID)
	}
	var cleanTitle string
	if doc.Name != "" {
		if t, ok := proto.SanitizeAgentText(doc.Name, 96); ok {
			cleanTitle = t
		}
	}
	repAt := doc.UpdatedAt
	if repAt > 1_000_000_000_000 {
		repAt /= 1000
	}
	if repAt <= 0 {
		if mt := ffi.ModTime().Unix(); mt > 0 {
			repAt = mt
		}
	}
	if repAt < 0 {
		repAt = 0
	}
	return discoveredAgent{
		Kind:       "claude",
		ID:         doc.SessionID,
		State:      state,
		LaunchCWD:  cleanCWD,
		Title:      cleanTitle,
		ReportedAt: repAt,
		Source:     proto.AgentWitnessSourceProcess,
		PID:        fg.PID,
		Start:      fg.StartTime,
	}, discoveryMatched
}

func verifyUnixPeerUID(conn *net.UnixConn, expectedUID uint32) error {
	raw, err := conn.SyscallConn()
	if err != nil {
		return err
	}
	var peerUID uint32
	var sockErr error
	ctrlErr := raw.Control(func(fd uintptr) {
		ucred, err := syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
		if err != nil {
			sockErr = err
			return
		}
		peerUID = ucred.Uid
	})
	if ctrlErr != nil {
		return ctrlErr
	}
	if sockErr != nil {
		return sockErr
	}
	if peerUID != expectedUID {
		return fmt.Errorf("peer uid %d does not match expected %d", peerUID, expectedUID)
	}
	return nil
}

// queryCodexDaemonThreads queries the local same-UID Codex app-server control
// socket over AF_UNIX WebSocket JSON-RPC to list currently loaded threads and
// their lightweight metadata (never requesting turns or transcript content).
// codexHomeDir may be either the Codex home directory (`~/.codex` or custom
// `CODEX_HOME`) or a legacy homeDir containing `.codex/`.
func queryCodexDaemonThreads(ctx context.Context, codexHomeDir string, expectedUID uint32) ([]codexLoadedThread, bool) {
	if codexHomeDir == "" {
		return nil, false
	}
	sockPath := filepath.Join(codexHomeDir, "app-server-control", "app-server-control.sock")
	fi, err := os.Stat(sockPath)
	if err != nil {
		// Backward-compatible fallback when callers pass user home dir directly.
		altPath := filepath.Join(codexHomeDir, ".codex", "app-server-control", "app-server-control.sock")
		if altFI, altErr := os.Stat(altPath); altErr == nil {
			sockPath = altPath
			fi = altFI
			err = nil
		}
	}
	if err != nil || fi.Mode()&os.ModeSocket == 0 {
		return nil, false
	}
	if st, ok := fi.Sys().(*syscall.Stat_t); !ok || st.Uid != expectedUID {
		return nil, false
	}

	deadline := time.Now().Add(codexDaemonBudget)
	if ctx != nil {
		if d, ok := ctx.Deadline(); ok && d.Before(deadline) {
			deadline = d
		}
	}
	remaining := time.Until(deadline)
	if remaining <= 10*time.Millisecond {
		return nil, false
	}

	d := net.Dialer{Timeout: min(120*time.Millisecond, remaining)}
	rawConn, err := d.Dial("unix", sockPath)
	if err != nil {
		return nil, false
	}
	defer rawConn.Close()
	unixConn, ok := rawConn.(*net.UnixConn)
	if !ok {
		return nil, false
	}
	if err := verifyUnixPeerUID(unixConn, expectedUID); err != nil {
		return nil, false
	}
	if err := rawConn.SetDeadline(deadline); err != nil {
		return nil, false
	}

	wsURL := &url.URL{Scheme: "ws", Host: "localhost", Path: "/"}
	wsConn, _, err := websocket.NewClient(rawConn, wsURL, nil, 4096, 4096)
	if err != nil {
		return nil, false
	}
	defer wsConn.Close()
	// Gorilla WebSocket clears netConn's deadline right after handshake; re-apply
	// both deadlines and wire context cancellation so a hung daemon never stalls
	// broker inventory or probes.
	if err := wsConn.SetReadDeadline(deadline); err != nil {
		return nil, false
	}
	if err := wsConn.SetWriteDeadline(deadline); err != nil {
		return nil, false
	}
	if ctx != nil {
		done := make(chan struct{})
		defer close(done)
		go func() {
			select {
			case <-ctx.Done():
				_ = wsConn.Close()
			case <-done:
			}
		}()
	}
	wsConn.SetReadLimit(codexDaemonMaxFrameBytes)

	type rpcMsg struct {
		JSONRPC string          `json:"jsonrpc,omitempty"`
		ID      *int            `json:"id,omitempty"`
		Method  string          `json:"method,omitempty"`
		Params  any             `json:"params,omitempty"`
		Result  json.RawMessage `json:"result,omitempty"`
		Error   json.RawMessage `json:"error,omitempty"`
	}
	sendRPC := func(id *int, method string, params any) error {
		return wsConn.WriteJSON(rpcMsg{
			JSONRPC: "2.0",
			ID:      id,
			Method:  method,
			Params:  params,
		})
	}
	readRPC := func(wantID int) (json.RawMessage, error) {
		for reads := 0; reads < 32; reads++ {
			msgType, payload, err := wsConn.ReadMessage()
			if err != nil {
				return nil, err
			}
			if msgType != websocket.TextMessage {
				continue
			}
			var m rpcMsg
			if err := json.Unmarshal(payload, &m); err != nil {
				continue
			}
			if m.ID != nil && *m.ID == wantID {
				if len(m.Error) > 0 && string(m.Error) != "null" {
					return nil, errors.New("rpc error")
				}
				return m.Result, nil
			}
		}
		return nil, errors.New("rpc response not found")
	}

	id1 := 1
	if err := sendRPC(&id1, "initialize", map[string]any{
		"clientInfo":   map[string]any{"name": "persea-terminal", "version": "1"},
		"capabilities": map[string]any{},
	}); err != nil {
		return nil, false
	}
	if _, err := readRPC(1); err != nil {
		return nil, false
	}
	if err := sendRPC(nil, "initialized", map[string]any{}); err != nil {
		return nil, false
	}

	loadedIDs := make([]string, 0, 32)
	seenLoaded := map[string]bool{}
	var cursor string
	for page := 0; page < codexMaxLoadedPages; page++ {
		listReqID := 2 + page
		params := map[string]any{}
		if cursor != "" {
			params["cursor"] = cursor
		}
		if err := sendRPC(&listReqID, "thread/loaded/list", params); err != nil {
			return nil, false
		}
		listRaw, err := readRPC(listReqID)
		if err != nil {
			return nil, false
		}
		var listResp struct {
			Data       []string `json:"data"`
			NextCursor *string  `json:"nextCursor"`
		}
		if err := json.Unmarshal(listRaw, &listResp); err != nil {
			return nil, false
		}
		for _, tid := range listResp.Data {
			if !seenLoaded[tid] {
				seenLoaded[tid] = true
				loadedIDs = append(loadedIDs, tid)
				if len(loadedIDs) > codexMaxLoadedListIDs {
					return nil, false
				}
			}
		}
		if listResp.NextCursor == nil || *listResp.NextCursor == "" {
			cursor = ""
			break
		}
		cursor = *listResp.NextCursor
	}
	if cursor != "" {
		// Incomplete pagination cannot guarantee uniqueness.
		return nil, false
	}

	threads := make([]codexLoadedThread, 0, len(loadedIDs))
	for i, tid := range loadedIDs {
		if !proto.ValidAgentID(tid) {
			continue
		}
		reqID := 100 + i
		if err := sendRPC(&reqID, "thread/read", map[string]any{
			"threadId":     tid,
			"includeTurns": false,
		}); err != nil {
			return nil, false
		}
		rawThread, err := readRPC(reqID)
		if err != nil {
			return nil, false
		}
		var readResp struct {
			Thread struct {
				ID                 string `json:"id"`
				CWD                string `json:"cwd"`
				Name               string `json:"name"`
				Ephemeral          bool   `json:"ephemeral"`
				ThreadSource       string `json:"threadSource"`
				ForkedFromID       string `json:"forkedFromId"`
				ParentThreadID     string `json:"parentThreadId"`
				AttachedToThreadID string `json:"attachedToThreadId"`
				UpdatedAt          int64  `json:"updatedAt"`
				Status             struct {
					Type        string   `json:"type"`
					ActiveFlags []string `json:"activeFlags"`
				} `json:"status"`
			} `json:"thread"`
		}
		if err := json.Unmarshal(rawThread, &readResp); err != nil {
			return nil, false
		}
		t := readResp.Thread
		if !proto.ValidAgentID(t.ID) {
			continue
		}
		if t.Ephemeral {
			continue
		}
		srcLower := strings.ToLower(strings.TrimSpace(t.ThreadSource))
		if srcLower != "" && srcLower != "user" {
			continue
		}
		fullCWD := ""
		if t.CWD != "" {
			if p, ok := validFullAbsPath(t.CWD); ok {
				fullCWD = p
			}
		}
		cleanCWD := ""
		if t.CWD != "" {
			if p, ok := proto.SanitizeAgentPath(t.CWD); ok {
				cleanCWD = p
			}
		}
		cleanName := ""
		if t.Name != "" {
			if s, ok := proto.SanitizeAgentText(t.Name, 96); ok {
				cleanName = s
			}
		}
		state := mapCodexThreadStatus(t.Status.Type, t.Status.ActiveFlags)
		parentID := ""
		linKind := ""
		if t.ForkedFromID != "" && proto.ValidAgentID(t.ForkedFromID) && t.ForkedFromID != t.ID {
			parentID = t.ForkedFromID
			linKind = proto.AgentLineageFork
		} else if t.ParentThreadID != "" && proto.ValidAgentID(t.ParentThreadID) && t.ParentThreadID != t.ID {
			parentID = t.ParentThreadID
			linKind = proto.AgentLineageSpawn
		}
		updatedAt := t.UpdatedAt
		if updatedAt > 1_000_000_000_000 {
			updatedAt /= 1000
		}
		if updatedAt < 0 {
			updatedAt = 0
		}
		threads = append(threads, codexLoadedThread{
			ID:            t.ID,
			CWD:           cleanCWD,
			NormCWD:       evalCleanPath(fullCWD),
			Name:          cleanName,
			State:         state,
			ParentAgentID: parentID,
			LineageKind:   linKind,
			UpdatedAt:     updatedAt,
			Ephemeral:     t.Ephemeral,
			ThreadSource:  srcLower,
		})
	}
	return threads, true
}

func mapCodexThreadStatus(statusType string, activeFlags []string) string {
	for _, flag := range activeFlags {
		fl := strings.ToLower(strings.TrimSpace(flag))
		if strings.Contains(fl, "wait") || strings.Contains(fl, "approv") || strings.Contains(fl, "permiss") || strings.Contains(fl, "input") || strings.Contains(fl, "elicit") {
			return proto.AgentStateAttention
		}
	}
	switch strings.ToLower(strings.TrimSpace(statusType)) {
	case "active", "running", "in_progress", "working":
		return proto.AgentStateWorking
	case "idle", "notloaded", "completed":
		return proto.AgentStateIdle
	case "waiting", "attention", "needs_input":
		return proto.AgentStateAttention
	default:
		return proto.AgentStateUnknown
	}
}

func isCodexSpinnerRune(r rune) bool {
	if r >= 0x2800 && r <= 0x28ff { // Braille spinner glyphs (⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏ etc.)
		return true
	}
	switch r {
	case '◐', '◓', '◑', '◒', '◴', '◷', '◶', '◵',
		'●', '◆', '◉', '•', '◦', '◌', '◎',
		'⏳', '⌛', '⚡', '✓', '✔', '✗', '✕', '⚠', '🔔', '✳', '✽', '✶', '✢', '·':
		return true
	}
	return false
}

// stripCodexTitleStatusPrefix removes transient Codex TUI status indicators
// (Braille spinners, action-required banners, alert prefixes) from pane titles
// or title segments without touching genuine thread names.
func stripCodexTitleStatusPrefix(raw string) string {
	s := strings.TrimSpace(raw)
	for s != "" {
		prev := s
		// Strip leading spinner runes + variation selectors + whitespace.
		runes := []rune(s)
		i := 0
		for i < len(runes) && (isCodexSpinnerRune(runes[i]) || runes[i] == 0xfe0f || runes[i] == ' ') {
			i++
		}
		if i > 0 {
			s = strings.TrimSpace(string(runes[i:]))
		}
		lower := strings.ToLower(s)
		for _, prefix := range []string{
			"[ ! ] action required",
			"[!] action required",
			"[ ! ]",
			"[!]",
			"action required",
		} {
			if strings.HasPrefix(lower, prefix) {
				rest := strings.TrimSpace(s[len(prefix):])
				// Only strip text prefix if it stands alone or is followed by a delimiter.
				if rest == "" {
					s = ""
					break
				}
				for _, sep := range []string{"|", "-", ":", "·", "•", "—"} {
					if strings.HasPrefix(rest, sep) {
						rest = strings.TrimSpace(rest[len(sep):])
						break
					}
				}
				s = rest
				break
			}
		}
		if s == prev {
			break
		}
	}
	return strings.TrimSpace(s)
}

func isCodexGenericStatusTitle(paneTitle string) bool {
	stripped := stripCodexTitleStatusPrefix(paneTitle)
	if stripped == "" {
		return true
	}
	lower := strings.ToLower(stripped)
	if lower == "codex" || strings.HasPrefix(lower, "codex ") || strings.HasPrefix(lower, "codex |") {
		return true
	}
	for _, seg := range strings.Split(paneTitle, "|") {
		if stripCodexTitleStatusPrefix(seg) != "" {
			return false
		}
	}
	return true
}

func codexTitleMatches(paneTitle, threadName string) bool {
	pt := strings.TrimSpace(paneTitle)
	tn := strings.TrimSpace(threadName)
	if tn == "" || pt == "" {
		return false
	}
	// Compare raw titles first so thread names that legitimately start with
	// symbols or status-like words (e.g. "⚡ Speed up build", "✓ Done checklist",
	// "Action required docs") keep exact matching.
	if pt == tn || strings.HasPrefix(pt, tn+" | ") {
		return true
	}
	for _, seg := range strings.Split(pt, " | ") {
		if strings.TrimSpace(seg) == tn {
			return true
		}
	}
	// Fall back to prefix-stripped comparison on both sides for live Codex
	// spinner / "[ ! ] Action Required" prefixes.
	strippedFull := stripCodexTitleStatusPrefix(pt)
	strippedTN := stripCodexTitleStatusPrefix(tn)
	if strippedFull == tn || strings.HasPrefix(strippedFull, tn+" | ") {
		return true
	}
	if strippedTN != "" && (strippedFull == strippedTN || strings.HasPrefix(strippedFull, strippedTN+" | ")) {
		return true
	}
	for _, seg := range strings.Split(pt, " | ") {
		strippedSeg := stripCodexTitleStatusPrefix(seg)
		if strippedSeg == tn || (strippedTN != "" && strippedSeg == strippedTN) {
			return true
		}
	}
	return false
}

func codexTitleCompatible(paneTitle string, titleLossy bool, threadName, threadCWD string) bool {
	pt := strings.TrimSpace(paneTitle)
	if pt == "" || isCodexGenericStatusTitle(pt) {
		return true
	}
	stripped := stripCodexTitleStatusPrefix(pt)
	if threadCWD != "" && (pt == filepath.Base(threadCWD) || stripped == filepath.Base(threadCWD)) {
		return true
	}
	if threadName != "" {
		if codexTitleMatches(pt, threadName) {
			return true
		}
		if titleLossy && (strings.HasPrefix(threadName, pt) || (stripped != "" && strings.HasPrefix(threadName, stripped))) {
			return true
		}
		// Pane title explicitly names a different thread: refuse to bind.
		return false
	}
	return true
}

type codexPaneCandidate struct {
	cand    discoveryCandidate
	fg      fullProcInfo
	cwd     string
	normCWD string
}

func matchCodexPanes(
	env agentDiscoveryEnv,
	panes []codexPaneCandidate,
	threads []codexLoadedThread,
	reservedThreadIDs map[string]bool,
	sticky map[string]stickyCodexBinding,
) map[string]discoveredAgent {
	out := map[string]discoveredAgent{}
	if len(panes) == 0 || len(threads) == 0 {
		return out
	}

	usedPane := map[string]bool{}
	usedThread := map[string]bool{}
	for tid := range reservedThreadIDs {
		usedThread[tid] = true
	}
	threadByID := make(map[string]codexLoadedThread, len(threads))
	for _, th := range threads {
		threadByID[th.ID] = th
	}

	// Pass 0: retain a confirmed sticky (PID, Start) -> ThreadID binding while
	// the exact same Codex process is still foreground and its thread remains
	// loaded in the daemon, preventing transient status titles from severing it.
	if len(sticky) > 0 {
		for _, p := range panes {
			prev, ok := sticky[p.cand.Key]
			if !ok || prev.PID != p.fg.PID || prev.Start != p.fg.StartTime || prev.ThreadID == "" {
				continue
			}
			if usedThread[prev.ThreadID] {
				continue
			}
			th, ok := threadByID[prev.ThreadID]
			if !ok {
				continue
			}
			if p.normCWD != "" && th.NormCWD != "" && p.normCWD != th.NormCWD {
				continue
			}
			if !codexTitleCompatible(p.cand.PaneTitle, p.cand.TitleLossy, th.Name, th.CWD) {
				continue
			}
			if !confirmPaneAndProcAlive(env.procRoot, p.cand.PanePID, env.expectedUID, p.fg) {
				continue
			}
			out[p.cand.Key] = discoveredAgent{
				Kind:          "codex",
				ID:            th.ID,
				State:         th.State,
				LaunchCWD:     th.CWD,
				Title:         th.Name,
				ParentAgentID: th.ParentAgentID,
				LineageKind:   th.LineageKind,
				ReportedAt:    th.UpdatedAt,
				Source:        proto.AgentWitnessSourceInferred,
				PID:           p.fg.PID,
				Start:         p.fg.StartTime,
			}
			usedPane[p.cand.Key] = true
			usedThread[th.ID] = true
		}
	}

	// Pass 1: exact (normalized full CWD, non-lossy pane title matching thread.Name) 1-to-1 bijection.
	paneMatches := make(map[string][]int, len(panes))
	threadMatches := make(map[int][]string, len(threads))
	for _, p := range panes {
		if usedPane[p.cand.Key] || p.normCWD == "" || p.cand.TitleLossy || strings.TrimSpace(p.cand.PaneTitle) == "" {
			continue
		}
		for ti, th := range threads {
			if usedThread[th.ID] || th.NormCWD == "" || th.Name == "" {
				continue
			}
			if p.normCWD == th.NormCWD && codexTitleMatches(p.cand.PaneTitle, th.Name) {
				paneMatches[p.cand.Key] = append(paneMatches[p.cand.Key], ti)
				threadMatches[ti] = append(threadMatches[ti], p.cand.Key)
			}
		}
	}
	for _, p := range panes {
		if usedPane[p.cand.Key] {
			continue
		}
		tIdxs := paneMatches[p.cand.Key]
		if len(tIdxs) != 1 {
			continue
		}
		ti := tIdxs[0]
		if len(threadMatches[ti]) != 1 {
			continue
		}
		if !confirmPaneAndProcAlive(env.procRoot, p.cand.PanePID, env.expectedUID, p.fg) {
			continue
		}
		th := threads[ti]
		out[p.cand.Key] = discoveredAgent{
			Kind:          "codex",
			ID:            th.ID,
			State:         th.State,
			LaunchCWD:     th.CWD,
			Title:         th.Name,
			ParentAgentID: th.ParentAgentID,
			LineageKind:   th.LineageKind,
			ReportedAt:    th.UpdatedAt,
			Source:        proto.AgentWitnessSourceInferred,
			PID:           p.fg.PID,
			Start:         p.fg.StartTime,
		}
		usedPane[p.cand.Key] = true
		usedThread[th.ID] = true
	}

	// Pass 2: unique remaining 1-to-1 normalized full CWD bijection with non-conflicting title.
	panesByCWD := map[string][]codexPaneCandidate{}
	for _, p := range panes {
		if usedPane[p.cand.Key] || p.normCWD == "" {
			continue
		}
		panesByCWD[p.normCWD] = append(panesByCWD[p.normCWD], p)
	}
	threadsByCWD := map[string][]codexLoadedThread{}
	for _, th := range threads {
		if usedThread[th.ID] || th.NormCWD == "" {
			continue
		}
		threadsByCWD[th.NormCWD] = append(threadsByCWD[th.NormCWD], th)
	}
	for normCWD, pList := range panesByCWD {
		tList := threadsByCWD[normCWD]
		if len(pList) != 1 || len(tList) != 1 {
			continue
		}
		p := pList[0]
		th := tList[0]
		if !codexTitleCompatible(p.cand.PaneTitle, p.cand.TitleLossy, th.Name, th.CWD) {
			continue
		}
		if !confirmPaneAndProcAlive(env.procRoot, p.cand.PanePID, env.expectedUID, p.fg) {
			continue
		}
		out[p.cand.Key] = discoveredAgent{
			Kind:          "codex",
			ID:            th.ID,
			State:         th.State,
			LaunchCWD:     th.CWD,
			Title:         th.Name,
			ParentAgentID: th.ParentAgentID,
			LineageKind:   th.LineageKind,
			ReportedAt:    th.UpdatedAt,
			Source:        proto.AgentWitnessSourceInferred,
			PID:           p.fg.PID,
			Start:         p.fg.StartTime,
		}
	}
	return out
}

// discoverBatchAgents lazily resolves foreground local witnesses across a
// deduplicated set of physical panes in one broker inventory request, tracking
// both matched witnesses and panes whose local evidence was inconclusive/unavailable.
func discoverBatchAgents(
	ctx context.Context,
	env agentDiscoveryEnv,
	candidates []discoveryCandidate,
	sticky map[string]stickyCodexBinding,
) batchDiscoveryResult {
	res := batchDiscoveryResult{
		Matched:     map[string]discoveredAgent{},
		Unavailable: map[string]bool{},
	}
	if len(candidates) == 0 || (env.homeDir == "" && env.claudeConfigDir == "" && env.codexHomeDir == "") {
		return res
	}
	if !candidatesNeedProcScan(candidates) {
		return res
	}
	if env.onProcScan != nil {
		env.onProcScan()
	}
	table, ok := scanUIDProcesses(ctx, env.procRoot, env.expectedUID)
	if !ok {
		for _, cand := range candidates {
			res.Unavailable[cand.Key] = true
		}
		return res
	}

	var codexPanes []codexPaneCandidate
	reservedCodexThreads := map[string]bool{}
	locksCache := &procLocksCache{}
	for _, cand := range candidates {
		if cand.Kind == "codex" && cand.LiveMarker != nil {
			if cand.LiveMarker.ID != "" {
				reservedCodexThreads[cand.LiveMarker.ID] = true
			}
			continue
		}
		fg, fgOutcome := findUniqueForegroundAgentProc(table, cand.PanePID, cand.Kind, env.expectedUID)
		if fgOutcome == discoveryUnavailable {
			res.Unavailable[cand.Key] = true
			continue
		}
		if fgOutcome != discoveryMatched {
			continue
		}
		switch cand.Kind {
		case "antigravity":
			disc, outcome := resolveAntigravityProcess(ctx, env, cand.PanePID, fg, cand.PaneRawPath, true, locksCache)
			if outcome == discoveryMatched {
				res.Matched[cand.Key] = disc
			} else if outcome == discoveryUnavailable {
				res.Unavailable[cand.Key] = true
			}
		case "claude":
			disc, outcome := resolveClaudeProcess(ctx, env, cand.PanePID, fg, cand.PaneID, true)
			if outcome == discoveryMatched {
				res.Matched[cand.Key] = disc
			} else if outcome == discoveryUnavailable {
				res.Unavailable[cand.Key] = true
			}
		case "codex":
			rawCWD := readRawProcCWD(env.procRoot, fg.PID)
			if rawCWD == "" && cand.PaneRawPath != "" {
				if p, ok := validFullAbsPath(cand.PaneRawPath); ok {
					rawCWD = p
				}
			}
			cleanCWD := readProcCWD(env.procRoot, fg.PID)
			if cleanCWD == "" && rawCWD != "" {
				if p, ok := proto.SanitizeAgentPath(rawCWD); ok {
					cleanCWD = p
				}
			}
			codexPanes = append(codexPanes, codexPaneCandidate{
				cand:    cand,
				fg:      fg,
				cwd:     cleanCWD,
				normCWD: evalCleanPath(rawCWD),
			})
		}
	}

	if len(codexPanes) > 0 && env.queryCodexDaemon != nil {
		if threads, ok := env.queryCodexDaemon(ctx, env.effectiveCodexDir(), env.expectedUID); ok && len(threads) > 0 {
			matchedCodex := matchCodexPanes(env, codexPanes, threads, reservedCodexThreads, sticky)
			for k, disc := range matchedCodex {
				res.Matched[k] = disc
			}
		}
		// Any live foreground Codex pane that could not be matched cleanly
		// (daemon timeout/pagination/title/ambiguity) must report unavailable
		// rather than absent so an existing open visit does not falsely close
		// as "disappeared".
		for _, p := range codexPanes {
			if _, ok := res.Matched[p.cand.Key]; !ok {
				res.Unavailable[p.cand.Key] = true
			}
		}
	}
	return res
}

// discoverSinglePaneAgent resolves one pane for targeted agent_probe or guarded
// snapshot reconciliation, returning a structured outcome distinguishing match,
// definite absence, and inconclusive/unavailable evidence. Inferred multi-pane
// Codex daemon heuristics are never executed without the full pane universe.
func discoverSinglePaneAgent(ctx context.Context, env agentDiscoveryEnv, paneID string, panePID int, targetKind, paneTitle string, titleLossy bool) (discoveredAgent, discoveryOutcome) {
	_ = paneTitle
	_ = titleLossy
	canon := proto.CanonicalAgentKind(targetKind)
	switch canon {
	case "antigravity", "claude":
	case "codex":
		// Bijection matching requires the complete multi-pane universe; refuse
		// single-pane inference and treat evidence as unavailable instead.
		return discoveredAgent{}, discoveryUnavailable
	default:
		return discoveredAgent{}, discoveryNotPresent
	}
	table, ok := scanUIDProcesses(ctx, env.procRoot, env.expectedUID)
	if !ok {
		return discoveredAgent{}, discoveryUnavailable
	}
	fg, fgOutcome := findUniqueForegroundAgentProc(table, panePID, canon, env.expectedUID)
	if fgOutcome != discoveryMatched {
		return discoveredAgent{}, fgOutcome
	}
	if canon == "antigravity" {
		return resolveAntigravityProcess(ctx, env, panePID, fg, "", true, nil)
	}
	return resolveClaudeProcess(ctx, env, panePID, fg, paneID, true)
}

// parseSyntheticProcGen extracts (PID, Start) from a synthetic process/inferred
// witness generation ("proc-<pid>-<start>") minted by applyDiscoveredAgent.
func parseSyntheticProcGen(gen string) (int, uint64, bool) {
	if !strings.HasPrefix(gen, "proc-") {
		return 0, 0, false
	}
	rest := strings.TrimPrefix(gen, "proc-")
	pidStr, startStr, ok := strings.Cut(rest, "-")
	if !ok || pidStr == "" || startStr == "" || strings.Contains(startStr, "-") {
		return 0, 0, false
	}
	if pidStr[0] < '1' || pidStr[0] > '9' || startStr[0] < '1' || startStr[0] > '9' {
		return 0, 0, false
	}
	pid, err := strconv.Atoi(pidStr)
	if err != nil || pid <= 0 {
		return 0, 0, false
	}
	start, err := strconv.ParseUint(startStr, 10, 64)
	if err != nil || start == 0 {
		return 0, 0, false
	}
	return pid, start, true
}

// probeInferredCodexProcess checks whether an inferred Codex process witness
// ("proc-<pid>-<start>") has definitively exited during a targeted probe on an
// inactive pane. It NEVER performs single-pane Codex thread inference and never
// returns discoveryMatched:
//   - discoveryNotPresent: exact (PID, StartTime, expectedUID) is definitively dead/reused.
//   - discoveryUnavailable: non-synthetic generation, unreadable /proc, or the
//     matching process is still alive (thread identity remains uncorroborated).
func probeInferredCodexProcess(ctx context.Context, env agentDiscoveryEnv, expectGen string) discoveryOutcome {
	if ctx != nil && ctx.Err() != nil {
		return discoveryUnavailable
	}
	pid, start, ok := parseSyntheticProcGen(expectGen)
	if !ok {
		return discoveryUnavailable
	}
	info, err := readFullProcStat(env.procRoot, pid)
	if err != nil {
		if isDefinitiveProcAbsence(err) {
			return discoveryNotPresent
		}
		return discoveryUnavailable
	}
	if isDeadProcState(info.State) || info.UID != env.expectedUID || info.StartTime != start {
		return discoveryNotPresent
	}
	return discoveryUnavailable
}

// reconcileHookedAgentPane verifies a corroborated live Claude or Antigravity
// hook process against the pane's current process tree in a single /proc scan:
//   - Ambiguous foreground same-provider processes (matchCount > 1) -> discoveryUnavailable.
//   - A different foreground same-provider process (fg != hookPID/hookStart) -> discoveryUnavailable
//     (regardless of whether the nested process has metadata), so a stale background
//     hook can never expose a nested foreground session's output.
//   - The hooked process itself in foreground -> resolve its live metadata.
//   - Zero foreground same-provider processes (e.g., agent yielded foreground to a
//     child shell tool) -> reconcile the hooked process directly if it is a real
//     matching provider binary.
func reconcileHookedAgentPane(
	ctx context.Context,
	env agentDiscoveryEnv,
	paneID string,
	panePID int,
	targetKind string,
	hookPID int,
	hookStart uint64,
) (discoveredAgent, discoveryOutcome) {
	if hookPID <= 0 || hookStart == 0 {
		return discoveredAgent{}, discoveryUnavailable
	}
	canon := proto.CanonicalAgentKind(targetKind)
	if canon != "antigravity" && canon != "claude" && canon != "codex" {
		return discoveredAgent{}, discoveryNotPresent
	}
	table, ok := scanUIDProcesses(ctx, env.procRoot, env.expectedUID)
	if !ok {
		return discoveredAgent{}, discoveryUnavailable
	}
	fg, fgOutcome := findUniqueForegroundAgentProc(table, panePID, canon, env.expectedUID)
	switch fgOutcome {
	case discoveryUnavailable:
		return discoveredAgent{}, discoveryUnavailable
	case discoveryMatched:
		if fg.PID != hookPID || fg.StartTime != hookStart {
			return discoveredAgent{}, discoveryUnavailable
		}
		if canon == "codex" {
			// Hooked Codex process itself owns foreground; preserve hook fence
			// without running single-pane Codex daemon inference.
			return discoveredAgent{}, discoveryNotPresent
		}
		if canon == "antigravity" {
			return resolveAntigravityProcess(ctx, env, panePID, fg, "", true, nil)
		}
		return resolveClaudeProcess(ctx, env, panePID, fg, paneID, true)
	}
	if canon == "codex" {
		// Hooked Codex is not in the foreground (e.g. suspended behind a tool
		// or shell); fail closed for guarded reads if another process owns foreground.
		hp, ok := table[hookPID]
		if ok && !isDeadProcState(hp.State) && hp.UID == env.expectedUID && hp.StartTime == hookStart && detectAgentKindFromCommand(hp.Comm) == "codex" {
			return discoveredAgent{}, discoveryUnavailable
		}
		return discoveredAgent{}, discoveryNotPresent
	}
	// No foreground process of canon found; reconcile the hooked process directly
	// if it is still alive and is actually a matching provider process.
	hp, ok := table[hookPID]
	if !ok || isDeadProcState(hp.State) || hp.UID != env.expectedUID || hp.StartTime != hookStart {
		return discoveredAgent{}, discoveryNotPresent
	}
	if detectAgentKindFromCommand(hp.Comm) != canon {
		return discoveredAgent{}, discoveryNotPresent
	}
	if canon == "antigravity" {
		return resolveAntigravityProcess(ctx, env, panePID, hp, "", false, nil)
	}
	return resolveClaudeProcess(ctx, env, panePID, hp, paneID, false)
}
