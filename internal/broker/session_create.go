package broker

import (
	"errors"
	"fmt"
	"log"
	"strconv"
	"strings"
	"sync"
	"time"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

// createMu serialises the count-then-create sequence.
//
// Each connection is handled on its own goroutine, so without this two
// authenticated requests can both read a count one below the cap and both
// proceed, putting the realm over max_sessions. tmux gives us atomicity for
// *name* uniqueness but has no notion of our cap, so the cap has to be made
// atomic here. The critical section is one tmux list plus one tmux create, which
// is short and uncontended in normal use; creation is an operator action, not a
// hot path.
//
// Package-scoped rather than per-Server because a broker process serves exactly
// one realm, and the bound being defended is per realm.
var createMu sync.Mutex

// sessionBirthCreator is an optional extension used only by the development
// unified-terminal birth observer. The caller still constructs and validates
// the complete tmux argument vector; the observer only executes that structured
// request while it owns the byte-zero control stream.
type sessionBirthCreator interface {
	CreateSession(config.TmuxServer, []string) (string, error)
}

// Operator and ephemeral session creation.
//
// This file is the only place outside the shadow-attachment transaction that may
// create a tmux session, and it may not remove one directly: session teardown
// verbs are forbidden here by the callsite guard in broker_test.go, which scans
// for the literal tmux verbs. (That guard is a token scan, so do not spell a
// forbidden verb in these comments either.) Ordinary sessions created here are
// operator-visible sessions that Persea Terminal does not own and never removes.
// Broker-owned ephemeral sessions (`persea-ephem-<16hex>`, explicitly opted in
// via session_create.ephemeral_enabled) are stamped atomically during the same
// tmux invocation and may only be removed through the single audited fenced
// helper in ephemeral.go.

// create makes one new detached tmux session on a configured server.
//
// Deliberately absent: any client control over the command, the working
// directory, or the environment. tmux is asked to start the realm user's default
// shell in the configured directory and nothing else. A browser-supplied command
// would make this a remote execution service rather than a terminal attachment.
//
// Uniqueness is left to tmux. The creation command below omits -A, so tmux fails
// when the name is taken; there is deliberately no existence precheck, which
// would be a time-of-check to time-of-use race and strictly weaker than the
// atomic failure tmux already gives us.
func (s *Server) create(writer *lockedWriter, ctrl proto.Control) {
	refuse := func(code, msg string) {
		log.Printf("component=broker event=create_refused realm=%q server=%q reason=%q", s.config.Realm, ctrl.ServerLabel, code)
		_ = writer.control(proto.Control{Type: "create_refused", Code: code, Msg: msg})
	}
	createMu.Lock()
	defer createMu.Unlock()
	policy := s.config.SessionCreate
	if !policy.AllowsServer(ctrl.ServerLabel) {
		refuse("not_permitted", "session creation is not enabled for this server")
		return
	}
	if !policy.AllowsName(ctrl.Name) || attachmentShadowName(ctrl.Name) || isEphemeralSessionName(ctrl.Name) {
		refuse("invalid_name", "the name does not match the permitted pattern for this realm")
		return
	}
	var server config.TmuxServer
	found := false
	for _, candidate := range s.config.Servers {
		if candidate.Label == ctrl.ServerLabel {
			server, found = candidate, true
			break
		}
	}
	if !found {
		refuse("not_permitted", "unknown server")
		return
	}
	// The cap is enforced here rather than in the UI so a looping or hostile client
	// cannot fork an unbounded number of shells.
	if existing, err := sessionCount(server, s.ephemeralEnabledForSelector(server)); err != nil {
		if errors.Is(err, errNoServer) {
			refuse("no_server", "no tmux server is running for this account; start tmux on the host, then try again")
		} else {
			refuse("server_unavailable", "the tmux server could not be inspected")
		}
		return
	} else if existing >= policy.MaxSessions {
		refuse("at_capacity", fmt.Sprintf("this realm already holds its maximum of %d sessions", policy.MaxSessions))
		return
	}
	cols, rows := policy.Columns, policy.Rows
	if ctrl.Cols != 0 || ctrl.Rows != 0 {
		if !proto.ValidSessionCreateSize(ctrl.Cols, ctrl.Rows) {
			refuse("invalid_size", "requested session dimensions are outside the permitted bounds")
			return
		}
		cols, rows = ctrl.Cols, ctrl.Rows
	}
	sessionID, code, msg := s.createSessionLocked(server, ctrl.Name, policy.StartDirectory, cols, rows, false, "")
	if code != "" {
		refuse(code, msg)
		return
	}
	log.Printf("component=broker event=create_ok realm=%q server=%q session=%q cols=%d rows=%d", s.config.Realm, server.Label, sessionID, cols, rows)
	_ = writer.control(proto.Control{Type: "create_ok", ServerLabel: server.Label, Name: ctrl.Name, SessionID: sessionID, Cols: cols, Rows: rows})
}

// escapeTmuxFormat doubles '#' characters so tmux never expands format strings
// (such as '#(...)') in arguments like -c <start-directory>, and escapes a
// trailing ';' so tmux's argv command splitter does not strip it.
func escapeTmuxFormat(raw string) string {
	escaped := strings.ReplaceAll(raw, "#", "##")
	if strings.HasSuffix(escaped, ";") {
		escaped = escaped[:len(escaped)-1] + `\;`
	}
	return escaped
}

// createSessionLocked executes the sole audited non-shadow tmux session birth.
// Caller must hold createMu. When ephemeral is true, broker-owned ephemeral
// user options are stamped atomically in the same tmux invocation so an
// unmarked persea-ephem-* session can never be created, and any post-birth
// commit failure rolls the marked ephemeral session back immediately.
func (s *Server) createSessionLocked(server config.TmuxServer, name, startDirectory string, columns, rows int, ephemeral bool, workspaceScope string) (string, string, string) {
	args := []string{"new-session", "-d", "-P", "-F", "#{session_id}", "-s", name}
	if startDirectory != "" {
		args = append(args, "-c", escapeTmuxFormat(startDirectory))
	}
	if columns > 0 && rows > 0 {
		args = append(args, "-x", strconv.Itoa(columns), "-y", strconv.Itoa(rows))
	}
	if ephemeral {
		nowUnix := strconv.FormatInt(time.Now().Unix(), 10)
		target := "=" + name + ":"
		args = append(args,
			";", "set-option", "-t", target, ephemeralMarkerOption, "1",
			";", "set-option", "-t", target, ephemeralCreatedAtOption, nowUnix,
		)
		if workspaceScope != "" && proto.ValidEphemeralWorkspaceScope(workspaceScope) {
			args = append(args, ";", "set-option", "-t", target, ephemeralWorkspaceOption, workspaceScope)
		}
	}
	var birth SessionBirthEffects
	if s.birth != nil {
		var err error
		birth, err = s.birth.beginSessionBirth(server.Label, name)
		if err != nil {
			return "", "create_failed", "tmux refused to create the session"
		}
	}
	rollbackEphemeral := func(knownSessionID string) {
		if !ephemeral {
			return
		}
		inc, incErr := incarnation(server)
		if incErr != nil {
			return
		}
		targetID := knownSessionID
		if !validSessionID(targetID) {
			if _, rows, listErr := listServerEphemeralSessions(server); listErr == nil {
				for _, row := range rows {
					if row.name == name {
						targetID = row.sessionID
						break
					}
				}
			}
		}
		if !validSessionID(targetID) {
			return
		}
		if d, dErr := details(server, targetID); dErr == nil && d.Name == name {
			auth := inc
			auth.Realm = s.config.Realm
			auth.Server = server.Label
			auth.SessionID = d.ID
			auth.SessionCreated = d.Created
			_, _ = destroyEphemeralSession(server, auth, name)
		}
	}
	var out string
	var err error
	if creator, ok := birth.(sessionBirthCreator); ok {
		// A control client must follow the new session to observe its first byte.
		// The legacy path remains detached and byte-for-byte unchanged. The
		// observer client carries ignore-size so the observed session keeps its
		// configured geometry instead of shrinking to the observer's own PTY.
		observerArgs := append([]string(nil), args[:1]...)
		observerArgs = append(observerArgs, "-f", "ignore-size")
		observerArgs = append(observerArgs, args[2:]...)
		out, err = creator.CreateSession(server, observerArgs)
	} else {
		out, err = tmuxOutput(server, args...)
	}
	if err != nil {
		log.Printf("component=broker event=create_observer_failed realm=%q server=%q error=%q", s.config.Realm, server.Label, err)
		if birth != nil {
			if abortErr := birth.AbortSessionBirth(err); abortErr != nil {
				rollbackEphemeral("")
				return "", "create_failed", "tmux refused to create the session"
			}
		}
		rollbackEphemeral("")
		if strings.Contains(err.Error(), "duplicate session") {
			return "", "name_taken", "a session with that name already exists"
		}
		_, serverErr := incarnation(server)
		if errors.Is(err, errNoServer) || errors.Is(serverErr, errNoServer) {
			return "", "no_server", "no tmux server is running for this account; start tmux on the host, then try again"
		}
		return "", "create_failed", "tmux refused to create the session"
	}
	sessionID := strings.TrimSpace(out)
	if !validSessionID(sessionID) {
		if birth != nil {
			_ = birth.AbortSessionBirth(fmt.Errorf("tmux returned an unusable session id"))
		}
		rollbackEphemeral("")
		return "", "create_failed", "tmux returned an unusable session id"
	}
	if birth != nil {
		if err := birth.CommitSessionBirth(sessionID); err != nil {
			log.Printf("component=broker event=create_birth_commit_failed realm=%q server=%q error=%q", s.config.Realm, server.Label, err)
			_ = birth.AbortSessionBirth(err)
			rollbackEphemeral(sessionID)
			return "", "create_failed", "tmux refused to create the session"
		}
	}
	return sessionID, "", ""
}

func sessionCount(server config.TmuxServer, hideEphemeral bool) (int, error) {
	if _, err := incarnation(server); err != nil {
		return 0, err
	}
	out, err := tmuxOutput(server, "list-sessions", "-F", "#{session_name}\t#{"+ephemeralMarkerOption+"}")
	if err != nil {
		return 0, err
	}
	count := 0
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimRight(line, "\r")
		if line == "" {
			continue
		}
		parts := strings.SplitN(line, "\t", 2)
		name := parts[0]
		marker := ""
		if len(parts) == 2 {
			marker = strings.TrimSpace(parts[1])
		}
		if attachmentShadowName(name) || (hideEphemeral && isEphemeralSessionName(name) && marker == "1") {
			continue
		}
		count++
	}
	return count, nil
}
