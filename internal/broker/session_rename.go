package broker

import (
	"errors"
	"log"
	"strconv"
	"strings"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

func (s *Server) allowsRenameName(name string) bool {
	if !config.SessionNameRE.MatchString(name) || attachmentShadowName(name) || isEphemeralSessionName(name) {
		return false
	}
	if s.config.SessionCreate != nil && s.config.SessionCreate.Enabled {
		return s.config.SessionCreate.AllowsName(name)
	}
	return true
}

// sessionRenameFormatGuard verifies session ID, creation timestamp, and that
// the target is NOT a broker-owned ephemeral session using a pure tmux C format
// predicate (never interpolating arbitrary session names into a shell or format).
func sessionRenameFormatGuard(want proto.Authority) string {
	return "#{&&:#{==:#{session_id}," + want.SessionID + "}," +
		"#{&&:#{==:#{session_created}," + strconv.FormatInt(want.SessionCreated, 10) + "}," +
		"#{!=:#{" + ephemeralMarkerOption + "},1}}}"
}

func runGuardedOrdinarySessionCommand(server config.TmuxServer, want proto.Authority, action, staleSentinel string) (string, error) {
	guard := sessionRenameFormatGuard(want)
	staleCmd := "display-message -p " + staleSentinel
	inner := "if-shell -F -t " + shellQuote("="+want.SessionID+":") + " " + shellQuote(guard) + " " + shellQuote(action) + " " + shellQuote(staleCmd)
	return tmuxOutput(server, "if-shell", "-t", "="+want.SessionID+":", incarnationCondition(want), inner, staleCmd)
}

func (s *Server) resolveLiveOrdinarySession(server config.TmuxServer, want proto.Authority) (ephemeralInspection, string, string) {
	if want.Realm != s.config.Realm || want.Server != server.Label || !want.Valid() {
		return ephemeralInspection{}, "not_permitted", "invalid authority"
	}
	inc, err := incarnation(server)
	if err != nil {
		if errors.Is(err, errNoServer) {
			return ephemeralInspection{}, "session_gone", "session has already ended"
		}
		return ephemeralInspection{}, "server_unavailable", "the tmux server could not be inspected"
	}
	if !sameIncarnation(inc, want) {
		return ephemeralInspection{}, "session_gone", "session has already ended"
	}
	insp, err := inspectEphemeralSession(server, want.SessionID)
	if err != nil {
		if errors.Is(err, errNoServer) || errors.Is(err, errEphemeralSessionNotFound) || strings.Contains(err.Error(), "can't find session") {
			return ephemeralInspection{}, "session_gone", "session has already ended"
		}
		return ephemeralInspection{}, "server_unavailable", "could not inspect session"
	}
	if insp.created != want.SessionCreated {
		return ephemeralInspection{}, "session_gone", "session has already ended"
	}
	if attachmentShadowName(insp.name) {
		return ephemeralInspection{}, "not_permitted", "cannot rename an attachment shadow session"
	}
	if isEphemeralSessionName(insp.name) || insp.marker == "1" {
		return ephemeralInspection{}, "is_ephemeral", "use Keep to name a quick shell"
	}
	return insp, "", ""
}

// sessionRename renames one ordinary (non-ephemeral, non-shadow) tmux session
// in place while keeping its session ID and active Persea attachments intact.
func (s *Server) sessionRename(writer *lockedWriter, ctrl proto.Control) {
	refuse := func(code, msg string) {
		log.Printf("component=broker event=session_rename_refused realm=%q session=%q reason=%q", s.config.Realm, ctrl.Authority.SessionID, code)
		_ = writer.control(proto.Control{Type: proto.ControlSessionRenameRefused, Code: code, Msg: msg})
	}
	createMu.Lock()
	defer createMu.Unlock()
	server, err := s.configured(ctrl.Authority)
	if err != nil {
		refuse("not_permitted", "unknown server")
		return
	}
	if !s.allowsRenameName(ctrl.Name) {
		refuse("invalid_name", "the name does not match the permitted pattern for this realm")
		return
	}
	insp, code, msg := s.resolveLiveOrdinarySession(server, *ctrl.Authority)
	if code != "" {
		refuse(code, msg)
		return
	}
	oldName := insp.name
	if oldName == ctrl.Name {
		log.Printf("component=broker event=session_rename_ok realm=%q server=%q session=%q old_name=%q name=%q noop=true", s.config.Realm, server.Label, insp.sessionID, oldName, ctrl.Name)
		_ = writer.control(proto.Control{
			Type:        proto.ControlSessionRenameOk,
			ServerLabel: server.Label,
			OldName:     oldName,
			Name:        ctrl.Name,
			SessionID:   insp.sessionID,
			Authority:   ctrl.Authority,
		})
		return
	}
	staleSentinel, err := invocationSentinel("RENAME_STALE")
	if err != nil {
		refuse("rename_failed", "internal error")
		return
	}
	okSentinel, err := invocationSentinel("RENAME_OK")
	if err != nil {
		refuse("rename_failed", "internal error")
		return
	}
	action := "rename-session -t " + shellQuote("="+insp.sessionID) + " " + shellQuote(ctrl.Name) +
		" ; display-message -p " + okSentinel
	out, err := runGuardedOrdinarySessionCommand(server, *ctrl.Authority, action, staleSentinel)
	if strings.TrimSpace(out) == staleSentinel {
		refuse("session_gone", "session changed or ended before rename")
		return
	}
	if err != nil {
		if strings.Contains(err.Error(), "duplicate session") {
			refuse("name_taken", "a session with that name already exists")
			return
		}
		if errors.Is(err, errNoServer) || strings.Contains(err.Error(), "can't find session") {
			refuse("session_gone", "session has already ended")
			return
		}
		refuse("rename_failed", "tmux refused to rename the session")
		return
	}
	if strings.TrimSpace(out) != okSentinel {
		// Re-check whether the rename actually succeeded or hit a duplicate name.
		if after, afterErr := details(server, insp.sessionID); afterErr == nil && after.Name == ctrl.Name {
			// Confirmed renamed.
		} else {
			if outList, listErr := tmuxOutput(server, "list-sessions", "-F", "#{session_name}"); listErr == nil {
				for _, existingName := range strings.Split(strings.TrimSpace(outList), "\n") {
					if existingName == ctrl.Name {
						refuse("name_taken", "a session with that name already exists")
						return
					}
				}
			}
			refuse("rename_failed", "tmux did not confirm rename")
			return
		}
	}
	log.Printf("component=broker event=session_rename_ok realm=%q server=%q session=%q old_name=%q name=%q", s.config.Realm, server.Label, insp.sessionID, oldName, ctrl.Name)
	_ = writer.control(proto.Control{
		Type:        proto.ControlSessionRenameOk,
		ServerLabel: server.Label,
		OldName:     oldName,
		Name:        ctrl.Name,
		SessionID:   insp.sessionID,
		Authority:   ctrl.Authority,
	})
}
