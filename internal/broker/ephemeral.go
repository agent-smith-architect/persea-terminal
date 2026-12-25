package broker

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

const (
	ephemeralSessionPrefix   = "persea-ephem-"
	ephemeralNonceHexLength  = 16
	ephemeralMarkerOption    = "@persea_ephemeral"
	ephemeralCreatedAtOption = "@persea_ephemeral_created_at"
	ephemeralWorkspaceOption = "@persea_ephemeral_workspace"
	ephemeralReapInterval    = 30 * time.Second
)

// idleShellCommands lists standard interactive shells whose presence as tmux's
// foreground pane_current_command (with no running child process) indicates
// the shell is sitting idle at a prompt and safe for one-click scrap.
var idleShellCommands = map[string]bool{
	"sh":     true,
	"bash":   true,
	"zsh":    true,
	"fish":   true,
	"dash":   true,
	"ash":    true,
	"ksh":    true,
	"mksh":   true,
	"tcsh":   true,
	"csh":    true,
	"nu":     true,
	"elvish": true,
}

func isEphemeralSessionName(name string) bool {
	nonce := strings.TrimPrefix(name, ephemeralSessionPrefix)
	if nonce == name || len(nonce) != ephemeralNonceHexLength {
		return false
	}
	for i := 0; i < len(nonce); i++ {
		c := nonce[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

func newEphemeralSessionName() (string, error) {
	var b [ephemeralNonceHexLength / 2]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	return ephemeralSessionPrefix + hex.EncodeToString(b[:]), nil
}

// ephemeralFormatGuard returns a pure tmux C format predicate evaluated by
// `if-shell -F` (never passing session names or option values through /bin/sh)
// proving that session ID, exact persea-ephem-<16hex> name, creation timestamp,
// and @persea_ephemeral=1 all still match at the instant of mutation.
func ephemeralFormatGuard(want proto.Authority, ephemeralName string) string {
	return "#{&&:#{==:#{session_id}," + want.SessionID + "}," +
		"#{&&:#{==:#{session_name}," + ephemeralName + "}," +
		"#{&&:#{==:#{session_created}," + strconv.FormatInt(want.SessionCreated, 10) + "}," +
		"#{==:#{" + ephemeralMarkerOption + "},1}}}}"
}

func runGuardedEphemeralCommand(server config.TmuxServer, want proto.Authority, ephemeralName, action, staleSentinel string) (string, error) {
	guard := ephemeralFormatGuard(want, ephemeralName)
	staleCmd := "display-message -p " + staleSentinel
	inner := "if-shell -F -t " + shellQuote("="+want.SessionID+":") + " " + shellQuote(guard) + " " + shellQuote(action) + " " + shellQuote(staleCmd)
	return tmuxOutput(server, "if-shell", "-t", "="+want.SessionID+":", incarnationCondition(want), inner, staleCmd)
}

// destroyEphemeralSession is the sole audited teardown path for broker-owned
// ephemeral tmux sessions. Every call requires a valid authority, an exact
// persea-ephem-<16hex> name, and an atomic tmux if-shell check of both server
// incarnation and @persea_ephemeral=1 so an ordinary or promoted user session
// can never be removed.
func destroyEphemeralSession(server config.TmuxServer, want proto.Authority, ephemeralName string) (bool, error) {
	if !want.Valid() || !validSessionID(want.SessionID) || !isEphemeralSessionName(ephemeralName) {
		return false, errStaleTarget
	}
	staleSentinel, err := invocationSentinel("EPHEM_STALE")
	if err != nil {
		return false, err
	}
	success := "kill-session -t " + shellQuote("="+want.SessionID)
	out, err := runGuardedEphemeralCommand(server, want, ephemeralName, success, staleSentinel)
	if strings.TrimSpace(out) == staleSentinel {
		return false, errStaleTarget
	}
	if err != nil {
		if errors.Is(err, errNoServer) || strings.Contains(err.Error(), "can't find session") {
			return true, nil
		}
		return false, err
	}
	return true, nil
}

type ephemeralInspection struct {
	sessionID      string
	name           string
	created        int64
	marker         string
	createdAt      int64
	workspaceScope string
	width          int
	height         int
	panePID        int
	paneCommand    string
	panePath       string
	pathLossy      bool
	facts          unifiedSessionFacts
}

var errEphemeralSessionNotFound = errors.New("ephemeral session not found")

func inspectEphemeralSession(server config.TmuxServer, sessionID string) (ephemeralInspection, error) {
	if !validSessionID(sessionID) {
		return ephemeralInspection{}, errStaleTarget
	}
	sent, err := invocationSentinel("EPHEM_INSPECT")
	if err != nil {
		return ephemeralInspection{}, err
	}
	colSent := sent + "C"
	endSent := sent + "E"
	format := sent + "#{session_id}\t#{session_name}\t#{session_created}\t#{" + ephemeralMarkerOption + "}\t#{" + ephemeralCreatedAtOption + "}\t#{pane_pid}\t#{alternate_on}\t#{window_panes}\t#{session_windows}\t#{window_width}\t#{window_height}" +
		colSent + "#{pane_current_command}" + colSent + "#{pane_current_path}" + colSent + "#{" + ephemeralWorkspaceOption + "}" + endSent
	filter := "#{==:#{session_id}," + sessionID + "}"
	out, err := tmuxOutput(server, "list-sessions", "-F", format, "-f", filter)
	if err != nil {
		return ephemeralInspection{}, err
	}
	if strings.TrimSpace(out) == "" {
		return ephemeralInspection{}, errEphemeralSessionNotFound
	}
	return parseEphemeralRow(out, sent, colSent, endSent)
}

func parseEphemeralRow(chunk, rowSent, colSent, endSent string) (ephemeralInspection, error) {
	idx := strings.Index(chunk, rowSent)
	if idx < 0 {
		return ephemeralInspection{}, errStaleTarget
	}
	body := chunk[idx+len(rowSent):]
	endIdx := strings.Index(body, endSent)
	if endIdx < 0 {
		return ephemeralInspection{}, errStaleTarget
	}
	parts := strings.SplitN(body[:endIdx], colSent, 4)
	if len(parts) != 4 {
		return ephemeralInspection{}, errStaleTarget
	}
	fixed := strings.Split(parts[0], "\t")
	if len(fixed) != 11 || !validSessionID(fixed[0]) {
		return ephemeralInspection{}, errStaleTarget
	}
	created, err := strconv.ParseInt(fixed[2], 10, 64)
	if err != nil || created <= 0 {
		return ephemeralInspection{}, errStaleTarget
	}
	createdAt, _ := strconv.ParseInt(strings.TrimSpace(fixed[4]), 10, 64)
	panePID, _ := strconv.Atoi(strings.TrimSpace(fixed[5]))
	alt, e1 := strconv.Atoi(strings.TrimSpace(fixed[6]))
	panes, e2 := strconv.Atoi(strings.TrimSpace(fixed[7]))
	windows, e3 := strconv.Atoi(strings.TrimSpace(fixed[8]))
	width, _ := strconv.Atoi(strings.TrimSpace(fixed[9]))
	height, _ := strconv.Atoi(strings.TrimSpace(fixed[10]))
	workspaceScope := strings.TrimSpace(parts[3])
	if !proto.ValidEphemeralWorkspaceScope(workspaceScope) {
		workspaceScope = ""
	}
	facts := unifiedSessionFacts{
		Alternate: alt,
		Panes:     panes,
		Windows:   windows,
		Valid:     e1 == nil && e2 == nil && e3 == nil,
	}
	sanitizedPath := sanitizePaneFact(parts[2], 256)
	return ephemeralInspection{
		sessionID:      fixed[0],
		name:           fixed[1],
		created:        created,
		marker:         strings.TrimSpace(fixed[3]),
		createdAt:      createdAt,
		workspaceScope: workspaceScope,
		width:          width,
		height:         height,
		panePID:        panePID,
		paneCommand:    sanitizePaneFact(parts[1], 64),
		panePath:       sanitizedPath,
		pathLossy:      sanitizedPath != parts[2],
		facts:          facts,
	}, nil
}

func listServerEphemeralSessions(server config.TmuxServer) (proto.Authority, []ephemeralInspection, error) {
	inc, err := incarnation(server)
	if err != nil {
		return proto.Authority{}, nil, err
	}
	sent, err := invocationSentinel("EPHEM_LIST")
	if err != nil {
		return proto.Authority{}, nil, err
	}
	rowSent := sent + "R"
	colSent := sent + "C"
	endSent := sent + "E"
	ephemFilter := "#{&&:#{m:" + ephemeralSessionPrefix + strings.Repeat("[0-9a-f]", ephemeralNonceHexLength) + ",#{session_name}},#{==:#{" + ephemeralMarkerOption + "},1}}"
	format := rowSent + "#{session_id}\t#{session_name}\t#{session_created}\t#{" + ephemeralMarkerOption + "}\t#{" + ephemeralCreatedAtOption + "}\t#{pane_pid}\t#{alternate_on}\t#{window_panes}\t#{session_windows}\t#{window_width}\t#{window_height}" +
		colSent + "#{pane_current_command}" + colSent + "#{pane_current_path}" + colSent + "#{" + ephemeralWorkspaceOption + "}" + endSent
	out, err := tmuxOutput(server, "list-sessions", "-F", format, "-f", ephemFilter)
	if err != nil {
		return proto.Authority{}, nil, err
	}
	after, err := incarnation(server)
	if err != nil || !sameIncarnation(inc, after) {
		return proto.Authority{}, nil, errStaleTarget
	}
	var rows []ephemeralInspection
	for _, chunk := range strings.Split(out, rowSent) {
		if chunk == "" {
			continue
		}
		row, err := parseEphemeralRow(rowSent+chunk, rowSent, colSent, endSent)
		if err != nil {
			continue
		}
		if !isEphemeralSessionName(row.name) || row.marker != "1" {
			continue
		}
		rows = append(rows, row)
	}
	return inc, rows, nil
}

func isIdleShellName(command string) bool {
	base := strings.TrimPrefix(strings.TrimSpace(command), "-")
	base = filepath.Base(base)
	return base == "" || idleShellCommands[base]
}

// inspectPaneBusy reports whether a single pane has an active foreground or
// child command running, plus the best display name for it. When /proc refuses
// permission (e.g. a setuid/elevated child), it fails safe as busy so Scrap
// asks the operator to confirm instead of silently discarding work.
func inspectPaneBusy(paneCommand string, panePID int) (bool, string) {
	cmd := strings.TrimPrefix(strings.TrimSpace(paneCommand), "-")
	if cmd != "" && !isIdleShellName(cmd) {
		return true, cmd
	}
	if panePID > 0 {
		childCmd, hasChild, permDenied := firstLiveChildCommand(panePID)
		if hasChild || permDenied {
			if childCmd != "" {
				return true, childCmd
			}
			if cmd != "" {
				return true, cmd
			}
			return true, "command"
		}
	}
	return false, cmd
}

// inspectSessionBusy checks every pane in sessionID (not only the active pane)
// so a running command in a split pane still triggers Scrap's confirmation guard.
func inspectSessionBusy(server config.TmuxServer, sessionID string) (bool, string, error) {
	if !validSessionID(sessionID) {
		return false, "", errStaleTarget
	}
	sent, err := invocationSentinel("EPHEM_PANES")
	if err != nil {
		return false, "", err
	}
	rowSent := sent + "R"
	colSent := sent + "C"
	endSent := sent + "E"
	format := rowSent + "#{pane_pid}" + colSent + "#{pane_current_command}" + endSent
	out, err := tmuxOutput(server, "list-panes", "-s", "-t", "="+sessionID, "-F", format)
	if err != nil {
		return false, "", err
	}
	for _, chunk := range strings.Split(out, rowSent) {
		if chunk == "" {
			continue
		}
		endIdx := strings.Index(chunk, endSent)
		if endIdx < 0 {
			continue
		}
		parts := strings.SplitN(chunk[:endIdx], colSent, 2)
		if len(parts) != 2 {
			continue
		}
		pid, _ := strconv.Atoi(strings.TrimSpace(parts[0]))
		cmd := sanitizePaneFact(parts[1], 64)
		if busy, busyCmd := inspectPaneBusy(cmd, pid); busy {
			return true, busyCmd, nil
		}
	}
	return false, "", nil
}

func firstLiveChildCommand(pid int) (string, bool, bool) {
	taskDir := fmt.Sprintf("/proc/%d/task", pid)
	entries, err := os.ReadDir(taskDir)
	if err != nil {
		if errors.Is(err, os.ErrPermission) {
			return "", false, true
		}
		return "", false, false
	}
	permDenied := false
	for _, entry := range entries {
		data, err := os.ReadFile(filepath.Join(taskDir, entry.Name(), "children"))
		if err != nil {
			if errors.Is(err, os.ErrPermission) {
				permDenied = true
			}
			continue
		}
		for _, field := range strings.Fields(string(data)) {
			childPID, err := strconv.Atoi(field)
			if err != nil || childPID <= 0 {
				continue
			}
			commBytes, err := os.ReadFile(fmt.Sprintf("/proc/%d/comm", childPID))
			if err != nil {
				if errors.Is(err, os.ErrPermission) {
					return "command", true, true
				}
				// Child may have just exited; check next.
				continue
			}
			comm := sanitizePaneFact(strings.TrimSpace(string(commBytes)), 64)
			return comm, true, false
		}
	}
	return "", false, permDenied
}

// hasExternalTmuxClient reports whether any tmux client OTHER than Persea's
// own control-mode observer PIDs is currently attached to sessionID (covering
// both interactive SSH `tmux attach` and external `tmux -CC` clients).
func hasExternalTmuxClient(server config.TmuxServer, sessionID string, observerPIDs map[int]bool) (bool, error) {
	if !validSessionID(sessionID) {
		return false, errStaleTarget
	}
	out, err := tmuxOutput(server, "list-clients", "-t", "="+sessionID, "-F", "#{client_pid}")
	if err != nil {
		if errors.Is(err, errNoServer) || strings.Contains(err.Error(), "can't find session") {
			return false, nil
		}
		return false, err
	}
	for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
		raw := strings.TrimSpace(line)
		if raw == "" {
			continue
		}
		pid, err := strconv.Atoi(raw)
		if err != nil || pid <= 0 {
			// Unparseable client PID fails safe so we never reap an observed client.
			return true, nil
		}
		if !observerPIDs[pid] {
			return true, nil
		}
	}
	return false, nil
}

type ephemeralTrackKey struct {
	selector       string
	serverPID      int
	serverStart    uint64
	sessionID      string
	sessionCreated int64
}

func makeEphemeralTrackKey(server config.TmuxServer, auth proto.Authority) ephemeralTrackKey {
	sel := inventorySelectorKey(server)
	if sel == "" {
		sel = server.Label
	}
	return ephemeralTrackKey{
		selector:       sel,
		serverPID:      auth.ServerPID,
		serverStart:    auth.ServerStart,
		sessionID:      auth.SessionID,
		sessionCreated: auth.SessionCreated,
	}
}

type ephemeralTrackState struct {
	name              string
	activeAttachments int
	detachedSince     time.Time
	reaping           bool
}

// ephemeralManager tracks active Persea attachment leases for broker-owned
// ephemeral shells keyed by full server+session incarnation, and coordinates
// with the closed-tab reaper so an incoming attachment can never race with
// teardown. While at least one browser attachment is connected (open OR
// minimized), no auto-close ever occurs.
type ephemeralManager struct {
	mu      sync.Mutex
	cond    *sync.Cond
	entries map[ephemeralTrackKey]*ephemeralTrackState
	now     func() time.Time
	grace   time.Duration
}

func newEphemeralManager(grace time.Duration) *ephemeralManager {
	if grace <= 0 {
		return nil
	}
	m := &ephemeralManager{
		entries: map[ephemeralTrackKey]*ephemeralTrackState{},
		now:     time.Now,
		grace:   grace,
	}
	m.cond = sync.NewCond(&m.mu)
	return m
}

func (m *ephemeralManager) trackCreated(server config.TmuxServer, auth proto.Authority, name string) {
	key := makeEphemeralTrackKey(server, auth)
	m.mu.Lock()
	defer m.mu.Unlock()
	if cur, ok := m.entries[key]; ok {
		cur.name = name
		if cur.activeAttachments == 0 {
			cur.detachedSince = m.now()
		}
		return
	}
	m.entries[key] = &ephemeralTrackState{
		name:          name,
		detachedSince: m.now(),
	}
}

func (m *ephemeralManager) trackAttachment(server config.TmuxServer, auth proto.Authority) func() {
	key := makeEphemeralTrackKey(server, auth)
	m.mu.Lock()
	for {
		state, ok := m.entries[key]
		if ok && state.reaping {
			m.cond.Wait()
			continue
		}
		if !ok {
			state = &ephemeralTrackState{}
			m.entries[key] = state
		}
		state.activeAttachments++
		state.detachedSince = time.Time{}
		break
	}
	m.mu.Unlock()

	var once sync.Once
	return func() {
		once.Do(func() {
			m.mu.Lock()
			defer m.mu.Unlock()
			cur, ok := m.entries[key]
			if !ok {
				return
			}
			if cur.activeAttachments > 0 {
				cur.activeAttachments--
			}
			if cur.activeAttachments == 0 {
				cur.detachedSince = m.now()
			}
		})
	}
}

// untrackIfIdle removes a tracked entry only when it has zero active
// attachments and is not currently mid-reap, so a stale or failed RPC can
// never erase an active attachment count.
func (m *ephemeralManager) untrackIfIdle(server config.TmuxServer, auth proto.Authority) {
	key := makeEphemeralTrackKey(server, auth)
	m.mu.Lock()
	defer m.mu.Unlock()
	if cur, ok := m.entries[key]; ok && cur.activeAttachments == 0 && !cur.reaping {
		delete(m.entries, key)
	}
}

func (s *Server) ephemeralEnabledForServer(label string) bool {
	return s.config.SessionCreate.AllowsEphemeralServer(label) && s.unified != nil && s.unified.forServer(label)
}

// ephemeralEnabledForSelector reports whether any configured server sharing the
// same tmux socket selector as server has ephemeral shells enabled. Shared-socket
// inventory grouping and regular session counting use this so hiding ephemeral
// sessions never depends on label ordering.
func (s *Server) ephemeralEnabledForSelector(server config.TmuxServer) bool {
	if s.ephemeralEnabledForServer(server.Label) {
		return true
	}
	selKey := inventorySelectorKey(server)
	if selKey == "" {
		return false
	}
	for _, candidate := range s.config.Servers {
		if inventorySelectorKey(candidate) == selKey && s.ephemeralEnabledForServer(candidate.Label) {
			return true
		}
	}
	return false
}

func (s *Server) findServer(label string) (config.TmuxServer, bool) {
	for _, candidate := range s.config.Servers {
		if candidate.Label == label {
			return candidate, true
		}
	}
	return config.TmuxServer{}, false
}

// resolveSourceStartDirectory looks up the live working directory of an
// operator-accessible source session on the same realm and server. It never
// accepts a raw client-supplied path; any lookup failure, control character,
// invalid UTF-8, or non-directory path falls back cleanly to the realm's
// configured StartDirectory.
func (s *Server) resolveSourceStartDirectory(server config.TmuxServer, source *proto.Authority, fallback string) (string, bool) {
	if source == nil || source.Realm != s.config.Realm || source.Server != server.Label {
		return fallback, false
	}
	d, err := revalidate(s.config.Realm, server, *source)
	if err != nil {
		return fallback, false
	}
	var rawPath string
	if pidStr, ok := sessionField(server, d.ID, "#{pane_pid}"); ok {
		if panePID, err := strconv.Atoi(strings.TrimSpace(pidStr)); err == nil && panePID > 0 {
			if target, err := os.Readlink(fmt.Sprintf("/proc/%d/cwd", panePID)); err == nil && target != "" {
				rawPath = target
			}
		}
	}
	if rawPath == "" {
		fieldPath, ok := sessionField(server, d.ID, "#{pane_current_path}")
		if !ok {
			return fallback, false
		}
		rawPath = fieldPath
	}
	if !utf8.ValidString(rawPath) {
		return fallback, false
	}
	trimmed := strings.TrimSpace(rawPath)
	for _, r := range trimmed {
		if r < 0x20 || r == 0x7f {
			return fallback, false
		}
	}
	dir := filepath.Clean(trimmed)
	if dir == "" || !filepath.IsAbs(dir) {
		return fallback, false
	}
	info, err := os.Stat(dir)
	if err != nil || !info.IsDir() {
		return fallback, false
	}
	return dir, true
}

func (s *Server) ephemeralCreate(writer *lockedWriter, ctrl proto.Control) {
	refuse := func(code, msg string) {
		log.Printf("component=broker event=ephemeral_create_refused realm=%q server=%q reason=%q", s.config.Realm, ctrl.ServerLabel, code)
		_ = writer.control(proto.Control{Type: proto.ControlEphemeralCreateRefused, Code: code, Msg: msg})
	}
	createMu.Lock()
	defer createMu.Unlock()
	if !s.ephemeralEnabledForServer(ctrl.ServerLabel) {
		refuse("not_permitted", "ephemeral shells are not enabled for this server")
		return
	}
	server, found := s.findServer(ctrl.ServerLabel)
	if !found {
		refuse("not_permitted", "unknown server")
		return
	}
	_, existingEphemerals, err := listServerEphemeralSessions(server)
	if err != nil {
		if errors.Is(err, errNoServer) {
			refuse("no_server", "no tmux server is running for this account")
		} else {
			refuse("server_unavailable", "the tmux server could not be inspected")
		}
		return
	}
	maxEphemeral := s.config.SessionCreate.EffectiveEphemeralMaxSessions()
	if len(existingEphemerals) >= maxEphemeral {
		refuse("at_capacity", fmt.Sprintf("this server already holds its maximum of %d ephemeral shells", maxEphemeral))
		return
	}
	if s.unified == nil || s.unified.availableSlots() < 1 {
		refuse("slots_exhausted", "this realm has no available unified terminal slots")
		return
	}
	name, err := newEphemeralSessionName()
	if err != nil {
		refuse("create_failed", "could not generate ephemeral session name")
		return
	}
	startDir, sourceApplied := s.resolveSourceStartDirectory(server, ctrl.SourceAuthority, s.config.SessionCreate.StartDirectory)
	cfgCols := s.config.SessionCreate.Columns
	cfgRows := s.config.SessionCreate.Rows
	cols, rows := cfgCols, cfgRows
	if ctrl.Cols >= proto.EphemeralMinCols && ctrl.Cols <= proto.EphemeralMaxCols &&
		ctrl.Rows >= proto.EphemeralMinRows && ctrl.Rows <= proto.EphemeralMaxRows {
		cols, rows = ctrl.Cols, ctrl.Rows
		// Operator-configured dimensions act as an explicit ceiling when set.
		if cfgCols > 0 && cols > cfgCols {
			cols = cfgCols
		}
		if cfgRows > 0 && rows > cfgRows {
			rows = cfgRows
		}
	} else if cols <= 0 || rows <= 0 {
		cols, rows = proto.EphemeralDefaultCols, proto.EphemeralDefaultRows
	}
	workspaceScope := ""
	if proto.ValidEphemeralWorkspaceScope(ctrl.WorkspaceScope) {
		workspaceScope = ctrl.WorkspaceScope
	}
	sessionID, code, msg := s.createSessionLocked(server, name, startDir, cols, rows, true, workspaceScope)
	if code != "" {
		refuse(code, msg)
		return
	}
	rollbackPostBirth := func(inc proto.Authority, created int64) {
		auth := inc
		auth.Realm = s.config.Realm
		auth.Server = server.Label
		auth.SessionID = sessionID
		auth.SessionCreated = created
		_, _ = destroyEphemeralSession(server, auth, name)
	}
	inc, err := incarnation(server)
	if err != nil {
		refuse("create_failed", "tmux incarnation unavailable after ephemeral create")
		return
	}
	insp, err := inspectEphemeralSession(server, sessionID)
	if err != nil || !isEphemeralSessionName(insp.name) || insp.marker != "1" {
		if d, dErr := details(server, sessionID); dErr == nil && d.Name == name {
			rollbackPostBirth(inc, d.Created)
		}
		refuse("create_failed", "ephemeral session inspection failed after create")
		return
	}
	auth := inc
	auth.Realm = s.config.Realm
	auth.Server = server.Label
	auth.SessionID = insp.sessionID
	auth.SessionCreated = insp.created
	if s.ephemeral != nil {
		s.ephemeral.trackCreated(server, auth, insp.name)
	}
	busy, cmd := inspectPaneBusy(insp.paneCommand, insp.panePID)
	unifiedState := s.unified.projectSession(server.Label, insp.sessionID, insp.facts)
	if unifiedState == nil {
		unifiedState = &proto.UnifiedSessionState{State: proto.UnifiedSessionOpen, Origin: proto.UnifiedOriginBirth}
	}
	info := &proto.EphemeralSessionInfo{
		Authority:      auth,
		Name:           insp.name,
		Width:          insp.width,
		Height:         insp.height,
		WorkspaceScope: insp.workspaceScope,
		PanePath:       insp.panePath,
		PanePathLossy:  insp.pathLossy,
		PaneCommand:    cmd,
		Busy:           busy,
		CreatedAt:      insp.createdAt,
		CanStageImages: s.images != nil,
		SourceApplied:  sourceApplied,
		Unified:        unifiedState,
	}
	log.Printf("component=broker event=ephemeral_create_ok realm=%q server=%q session=%q", s.config.Realm, server.Label, sessionID)
	_ = writer.control(proto.Control{Type: proto.ControlEphemeralCreateOk, Ephemeral: info})
}

func (s *Server) ephemeralList(writer *lockedWriter) {
	sessions := []proto.EphemeralSessionInfo{}
	serverStatuses := []proto.EphemeralServerStatus{}
	type cachedSelector struct {
		status string
		inc    proto.Authority
		rows   []ephemeralInspection
	}
	maxSessions := s.config.SessionCreate.EffectiveEphemeralMaxSessions()
	detachedTTLSeconds := int(s.config.SessionCreate.EffectiveEphemeralDetachedTTL() / time.Second)
	seenSelectors := map[string]cachedSelector{}
	for _, server := range s.config.Servers {
		if !s.ephemeralEnabledForServer(server.Label) {
			continue
		}
		selKey := inventorySelectorKey(server)
		if selKey != "" {
			if cached, ok := seenSelectors[selKey]; ok {
				serverStatuses = append(serverStatuses, proto.EphemeralServerStatus{
					Server:             server.Label,
					Status:             cached.status,
					MaxSessions:        maxSessions,
					DetachedTTLSeconds: detachedTTLSeconds,
				})
				continue
			}
		}
		inc, rows, err := listServerEphemeralSessions(server)
		status := "ok"
		if err != nil {
			if errors.Is(err, errNoServer) {
				status = "no_server"
			} else {
				status = "error"
			}
		}
		if selKey != "" {
			seenSelectors[selKey] = cachedSelector{status: status, inc: inc, rows: rows}
		}
		serverStatuses = append(serverStatuses, proto.EphemeralServerStatus{
			Server:             server.Label,
			Status:             status,
			MaxSessions:        maxSessions,
			DetachedTTLSeconds: detachedTTLSeconds,
		})
		if err != nil {
			continue
		}
		for _, row := range rows {
			auth := inc
			auth.Realm = s.config.Realm
			auth.Server = server.Label
			auth.SessionID = row.sessionID
			auth.SessionCreated = row.created
			busy, cmd := inspectPaneBusy(row.paneCommand, row.panePID)
			unifiedState := s.unified.projectSession(server.Label, row.sessionID, row.facts)
			sessions = append(sessions, proto.EphemeralSessionInfo{
				Authority:      auth,
				Name:           row.name,
				Width:          row.width,
				Height:         row.height,
				WorkspaceScope: row.workspaceScope,
				PanePath:       row.panePath,
				PanePathLossy:  row.pathLossy,
				PaneCommand:    cmd,
				Busy:           busy,
				CreatedAt:      row.createdAt,
				CanStageImages: s.images != nil,
				Unified:        unifiedState,
			})
		}
	}
	_ = writer.control(proto.Control{
		Type:              proto.ControlEphemeralListOk,
		EphemeralSessions: sessions,
		EphemeralServers:  serverStatuses,
	})
}

// resolveLiveEphemeral verifies an authority against tmux while distinguishing
// confirmed absence (server absent, server restarted, session missing, or
// session creation timestamp replaced) from transient tmux errors so a failed
// probe is never misreported as session_gone.
func (s *Server) resolveLiveEphemeral(server config.TmuxServer, want proto.Authority) (ephemeralInspection, string, string) {
	if want.Realm != s.config.Realm || want.Server != server.Label || !want.Valid() {
		return ephemeralInspection{}, "not_permitted", "invalid authority"
	}
	inc, err := incarnation(server)
	if err != nil {
		if errors.Is(err, errNoServer) {
			return ephemeralInspection{}, "session_gone", "ephemeral shell has already ended"
		}
		return ephemeralInspection{}, "server_unavailable", "the tmux server could not be inspected"
	}
	if !sameIncarnation(inc, want) {
		return ephemeralInspection{}, "session_gone", "ephemeral shell has already ended"
	}
	insp, err := inspectEphemeralSession(server, want.SessionID)
	if err != nil {
		if errors.Is(err, errNoServer) || errors.Is(err, errEphemeralSessionNotFound) || strings.Contains(err.Error(), "can't find session") {
			return ephemeralInspection{}, "session_gone", "ephemeral shell has already ended"
		}
		return ephemeralInspection{}, "server_unavailable", "could not inspect ephemeral shell"
	}
	if insp.created != want.SessionCreated {
		return ephemeralInspection{}, "session_gone", "ephemeral shell has already ended"
	}
	if !isEphemeralSessionName(insp.name) || insp.marker != "1" {
		return ephemeralInspection{}, "not_ephemeral", "target session is not an ephemeral shell"
	}
	return insp, "", ""
}

func (s *Server) ephemeralScrap(writer *lockedWriter, ctrl proto.Control) {
	refuse := func(code, cmd, msg string) {
		log.Printf("component=broker event=ephemeral_scrap_refused realm=%q session=%q reason=%q command=%q", s.config.Realm, ctrl.Authority.SessionID, code, cmd)
		_ = writer.control(proto.Control{Type: proto.ControlEphemeralScrapRefused, Code: code, PaneCommand: cmd, Msg: msg})
	}
	server, err := s.configured(ctrl.Authority)
	if err != nil {
		refuse("not_permitted", "", "unknown server")
		return
	}
	if !s.ephemeralEnabledForServer(server.Label) {
		refuse("not_permitted", "", "ephemeral shells are not enabled for this server")
		return
	}
	insp, code, msg := s.resolveLiveEphemeral(server, *ctrl.Authority)
	if code != "" {
		if code == "session_gone" && s.ephemeral != nil {
			s.ephemeral.untrackIfIdle(server, *ctrl.Authority)
		}
		if code == "server_unavailable" {
			code = "scrap_failed"
		}
		refuse(code, "", msg)
		return
	}
	if !ctrl.Force {
		busy, cmd, err := inspectSessionBusy(server, insp.sessionID)
		if err != nil {
			if errors.Is(err, errNoServer) || strings.Contains(err.Error(), "can't find session") || strings.Contains(err.Error(), "can't find window") {
				if s.ephemeral != nil {
					s.ephemeral.untrackIfIdle(server, *ctrl.Authority)
				}
				refuse("session_gone", "", "ephemeral shell has already ended")
				return
			}
			refuse("scrap_failed", "", "could not inspect ephemeral shell panes")
			return
		}
		if busy {
			refuse("command_running", cmd, "a command is currently running in this ephemeral shell")
			return
		}
	}
	if _, err := destroyEphemeralSession(server, *ctrl.Authority, insp.name); err != nil {
		if errors.Is(err, errStaleTarget) {
			refuse("not_ephemeral", "", "target session is no longer an ephemeral shell")
			return
		}
		refuse("scrap_failed", "", "could not scrap ephemeral shell")
		return
	}
	if s.ephemeral != nil {
		s.ephemeral.untrackIfIdle(server, *ctrl.Authority)
	}
	log.Printf("component=broker event=ephemeral_scrap_ok realm=%q server=%q session=%q force=%t", s.config.Realm, server.Label, insp.sessionID, ctrl.Force)
	_ = writer.control(proto.Control{Type: proto.ControlEphemeralScrapOk, SessionID: insp.sessionID})
}

func (s *Server) ephemeralPromote(writer *lockedWriter, ctrl proto.Control) {
	refuse := func(code, msg string) {
		log.Printf("component=broker event=ephemeral_promote_refused realm=%q session=%q reason=%q", s.config.Realm, ctrl.Authority.SessionID, code)
		_ = writer.control(proto.Control{Type: proto.ControlEphemeralPromoteRefused, Code: code, Msg: msg})
	}
	createMu.Lock()
	defer createMu.Unlock()
	server, err := s.configured(ctrl.Authority)
	if err != nil {
		refuse("not_permitted", "unknown server")
		return
	}
	policy := s.config.SessionCreate
	if !s.ephemeralEnabledForServer(server.Label) {
		refuse("not_permitted", "ephemeral shells are not enabled for this server")
		return
	}
	if !policy.AllowsName(ctrl.Name) || attachmentShadowName(ctrl.Name) || isEphemeralSessionName(ctrl.Name) {
		refuse("invalid_name", "the name does not match the permitted pattern for this realm")
		return
	}
	if existing, err := sessionCount(server, s.ephemeralEnabledForSelector(server)); err != nil {
		if errors.Is(err, errNoServer) {
			refuse("no_server", "no tmux server is running for this account")
		} else {
			refuse("server_unavailable", "the tmux server could not be inspected")
		}
		return
	} else if existing >= policy.MaxSessions {
		refuse("at_capacity", fmt.Sprintf("this realm already holds its maximum of %d sessions", policy.MaxSessions))
		return
	}
	insp, code, msg := s.resolveLiveEphemeral(server, *ctrl.Authority)
	if code != "" {
		if code == "session_gone" && s.ephemeral != nil {
			s.ephemeral.untrackIfIdle(server, *ctrl.Authority)
		}
		refuse(code, msg)
		return
	}
	staleSentinel, err := invocationSentinel("PROMOTE_STALE")
	if err != nil {
		refuse("promote_failed", "internal error")
		return
	}
	okSentinel, err := invocationSentinel("PROMOTE_OK")
	if err != nil {
		refuse("promote_failed", "internal error")
		return
	}
	// Rename and unset ephemeral options in one guarded tmux command chain:
	// if rename-session fails (e.g. duplicate name), tmux aborts the chain
	// before set-option -u runs; if it succeeds, the markers clear in the same tick.
	target := "=" + insp.sessionID + ":"
	success := "rename-session -t " + shellQuote("="+insp.sessionID) + " " + shellQuote(ctrl.Name) +
		" ; set-option -u -t " + shellQuote(target) + " " + ephemeralMarkerOption +
		" ; set-option -u -t " + shellQuote(target) + " " + ephemeralCreatedAtOption +
		" ; set-option -u -t " + shellQuote(target) + " " + ephemeralWorkspaceOption +
		" ; display-message -p " + okSentinel
	out, err := runGuardedEphemeralCommand(server, *ctrl.Authority, insp.name, success, staleSentinel)
	if strings.TrimSpace(out) == staleSentinel {
		refuse("not_ephemeral", "target session is no longer an ephemeral shell")
		return
	}
	if err != nil {
		if strings.Contains(err.Error(), "duplicate session") {
			refuse("name_taken", "a session with that name already exists")
			return
		}
		if errors.Is(err, errNoServer) || strings.Contains(err.Error(), "can't find session") {
			refuse("session_gone", "ephemeral shell has already ended")
			return
		}
		refuse("promote_failed", "tmux refused to rename the session")
		return
	}
	if strings.TrimSpace(out) != okSentinel {
		// Re-check whether a name collision occurred or the rename succeeded.
		if after, afterErr := details(server, insp.sessionID); afterErr == nil && after.Name == ctrl.Name {
			// Ensure markers are cleared if rename succeeded without emitting okSentinel.
			_, _ = tmuxOutput(server,
				"set-option", "-u", "-t", target, ephemeralMarkerOption, ";",
				"set-option", "-u", "-t", target, ephemeralCreatedAtOption, ";",
				"set-option", "-u", "-t", target, ephemeralWorkspaceOption,
			)
		} else {
			if outList, listErr := tmuxOutput(server, "list-sessions", "-F", "#{session_name}"); listErr == nil {
				for _, existingName := range strings.Split(strings.TrimSpace(outList), "\n") {
					if existingName == ctrl.Name {
						refuse("name_taken", "a session with that name already exists")
						return
					}
				}
			}
			refuse("promote_failed", "tmux did not confirm promotion")
			return
		}
	}
	if s.ephemeral != nil {
		s.ephemeral.untrackIfIdle(server, *ctrl.Authority)
	}
	log.Printf("component=broker event=ephemeral_promote_ok realm=%q server=%q session=%q name=%q", s.config.Realm, server.Label, insp.sessionID, ctrl.Name)
	_ = writer.control(proto.Control{
		Type:        proto.ControlEphemeralPromoteOk,
		ServerLabel: server.Label,
		Name:        ctrl.Name,
		SessionID:   insp.sessionID,
		Authority:   ctrl.Authority,
	})
}

func (s *Server) ephemeralSetScope(writer *lockedWriter, ctrl proto.Control) {
	refuse := func(code, msg string) {
		log.Printf("component=broker event=ephemeral_set_scope_refused realm=%q session=%q reason=%q", s.config.Realm, ctrl.Authority.SessionID, code)
		_ = writer.control(proto.Control{Type: proto.ControlEphemeralSetScopeRefused, Code: code, Msg: msg})
	}
	server, err := s.configured(ctrl.Authority)
	if err != nil {
		refuse("not_permitted", "unknown server")
		return
	}
	if !s.ephemeralEnabledForServer(server.Label) {
		refuse("not_permitted", "ephemeral shells are not enabled for this server")
		return
	}
	if ctrl.WorkspaceScope == "" || !proto.ValidEphemeralWorkspaceScope(ctrl.WorkspaceScope) {
		refuse("invalid_scope", "invalid workspace scope")
		return
	}
	insp, code, msg := s.resolveLiveEphemeral(server, *ctrl.Authority)
	if code != "" {
		if code == "session_gone" && s.ephemeral != nil {
			s.ephemeral.untrackIfIdle(server, *ctrl.Authority)
		}
		refuse(code, msg)
		return
	}
	staleSentinel, err := invocationSentinel("SCOPE_STALE")
	if err != nil {
		refuse("scope_failed", "internal error")
		return
	}
	okSentinel, err := invocationSentinel("SCOPE_OK")
	if err != nil {
		refuse("scope_failed", "internal error")
		return
	}
	target := "=" + insp.sessionID + ":"
	success := "set-option -t " + shellQuote(target) + " " + ephemeralWorkspaceOption + " " + shellQuote(ctrl.WorkspaceScope) +
		" ; display-message -p " + okSentinel
	out, err := runGuardedEphemeralCommand(server, *ctrl.Authority, insp.name, success, staleSentinel)
	if strings.TrimSpace(out) == staleSentinel {
		refuse("not_ephemeral", "target session is no longer an ephemeral shell")
		return
	}
	if err != nil {
		if errors.Is(err, errNoServer) || strings.Contains(err.Error(), "can't find session") {
			refuse("session_gone", "ephemeral shell has already ended")
			return
		}
		refuse("scope_failed", "tmux refused to update workspace scope")
		return
	}
	if strings.TrimSpace(out) != okSentinel {
		refuse("scope_failed", "tmux did not confirm workspace scope update")
		return
	}
	log.Printf("component=broker event=ephemeral_set_scope_ok realm=%q server=%q session=%q scope=%q", s.config.Realm, server.Label, insp.sessionID, ctrl.WorkspaceScope)
	_ = writer.control(proto.Control{
		Type:           proto.ControlEphemeralSetScopeOk,
		ServerLabel:    server.Label,
		SessionID:      insp.sessionID,
		WorkspaceScope: ctrl.WorkspaceScope,
	})
}

// reapDetachedEphemerals sweeps ONLY ephemeral sessions that have zero active
// Persea WS attachments AND zero external tmux clients for at least the
// configured detached grace period.
func (s *Server) reapDetachedEphemerals() int {
	if s.ephemeral == nil || s.ephemeral.grace <= 0 {
		return 0
	}
	now := s.ephemeral.now()
	reaped := 0
	liveKeys := map[ephemeralTrackKey]bool{}
	checkedSelectors := map[string]bool{}
	seenSelectors := map[string]bool{}
	observerPIDs := s.unified.observerPIDs()
	for _, server := range s.config.Servers {
		if !s.ephemeralEnabledForServer(server.Label) {
			continue
		}
		selKey := inventorySelectorKey(server)
		if selKey == "" {
			selKey = server.Label
		}
		if seenSelectors[selKey] {
			continue
		}
		seenSelectors[selKey] = true
		inc, rows, err := listServerEphemeralSessions(server)
		if err != nil {
			continue
		}
		checkedSelectors[selKey] = true
		for _, row := range rows {
			auth := inc
			auth.Realm = s.config.Realm
			auth.Server = server.Label
			auth.SessionID = row.sessionID
			auth.SessionCreated = row.created
			key := makeEphemeralTrackKey(server, auth)
			liveKeys[key] = true

			s.ephemeral.mu.Lock()
			state, exists := s.ephemeral.entries[key]
			if !exists {
				// Discovered post-restart orphan: start full detached grace
				// from discovery so active tabs survive service restarts.
				s.ephemeral.entries[key] = &ephemeralTrackState{
					name:          row.name,
					detachedSince: now,
				}
				s.ephemeral.mu.Unlock()
				continue
			}
			state.name = row.name
			shouldCheckExternal := state.activeAttachments == 0 && !state.reaping && !state.detachedSince.IsZero() && now.Sub(state.detachedSince) >= s.ephemeral.grace
			s.ephemeral.mu.Unlock()
			if !shouldCheckExternal {
				continue
			}

			extClient, err := hasExternalTmuxClient(server, row.sessionID, observerPIDs)
			if err != nil || extClient {
				if extClient {
					s.ephemeral.mu.Lock()
					if cur, ok := s.ephemeral.entries[key]; ok && cur.activeAttachments == 0 {
						cur.detachedSince = now
					}
					s.ephemeral.mu.Unlock()
				}
				continue
			}

			// Never reap an ephemeral shell while a foreground command or agent
			// is running (or when busy state cannot be inspected — fail closed).
			busy, _, busyErr := inspectSessionBusy(server, row.sessionID)
			if busyErr != nil || busy {
				if busy {
					s.ephemeral.mu.Lock()
					if cur, ok := s.ephemeral.entries[key]; ok && cur.activeAttachments == 0 {
						cur.detachedSince = now
					}
					s.ephemeral.mu.Unlock()
				}
				continue
			}

			// Re-verify under lock and block new attachments while executing the
			// guarded teardown so an incoming attach cannot race with reap.
			s.ephemeral.mu.Lock()
			cur, ok := s.ephemeral.entries[key]
			if !ok || cur.activeAttachments > 0 || cur.reaping || cur.detachedSince.IsZero() || now.Sub(cur.detachedSince) < s.ephemeral.grace {
				s.ephemeral.mu.Unlock()
				continue
			}
			cur.reaping = true
			s.ephemeral.mu.Unlock()

			destroyed, destroyErr := destroyEphemeralSession(server, auth, row.name)

			s.ephemeral.mu.Lock()
			if cur2, stillPresent := s.ephemeral.entries[key]; stillPresent {
				cur2.reaping = false
				if destroyErr == nil && destroyed && cur2.activeAttachments == 0 {
					delete(s.ephemeral.entries, key)
				}
			}
			s.ephemeral.cond.Broadcast()
			s.ephemeral.mu.Unlock()

			if destroyErr == nil && destroyed {
				delete(liveKeys, key)
				reaped++
				log.Printf("component=broker event=ephemeral_reaped realm=%q server=%q session=%q", s.config.Realm, server.Label, row.sessionID)
			}
		}
	}
	// Garbage-collect tracked entries for sessions that already exited naturally
	// ONLY on selectors we successfully inspected in this sweep.
	s.ephemeral.mu.Lock()
	for key, state := range s.ephemeral.entries {
		if checkedSelectors[key.selector] && !liveKeys[key] && state.activeAttachments == 0 && !state.reaping {
			delete(s.ephemeral.entries, key)
		}
	}
	s.ephemeral.mu.Unlock()
	return reaped
}
