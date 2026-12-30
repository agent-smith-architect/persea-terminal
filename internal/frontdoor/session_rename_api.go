package frontdoor

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"strings"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

type skippedWorkspaceSummary struct {
	WorkspaceID string `json:"workspace_id"`
	Name        string `json:"name"`
}

// renameSession renames an ordinary tmux session in place via its broker and
// synchronizes Persea's own server-side state (composer drafts, aliases,
// session metadata, and saved workspaces) so workspace panes never break on
// reload or wake.
func (s *Server) renameSession(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var req struct {
		Handle string `json:"handle"`
		Name   string `json:"name"`
	}
	if decodeAliasRequest(r, &req) != nil {
		writeSessionRenameError(w, http.StatusBadRequest, "invalid_request")
		return
	}
	name := strings.TrimSpace(req.Name)
	if req.Handle == "" || name == "" {
		writeSessionRenameError(w, http.StatusBadRequest, "invalid_name")
		return
	}
	operator := ""
	if id, ok := identity(r); ok {
		operator = id.operator
	}
	var auth proto.Authority
	var err error
	if s.cfg.Ingress.PeerUIDConfigured {
		auth, err = s.handles.resolve(req.Handle, operator, "alias")
	} else {
		auth, err = s.handles.resolve(req.Handle)
	}
	if err != nil {
		logRequestIngress(r, "capability")
		writeSessionRenameError(w, http.StatusGone, "session_gone")
		return
	}
	realm, err := s.realmFor(auth)
	if err != nil {
		writeSessionRenameError(w, http.StatusGone, "session_gone")
		return
	}
	prevName := s.sessionNameForAuthority(auth)
	oldName, newName, sessionID, code, err := requestRealmSessionRename(realm, auth, name)
	if err != nil {
		// If the broker committed the rename right before the reply dropped or
		// timed out, verify live inventory so workspace/store sync still runs.
		if recoveredID, ok := confirmRenamedSessionInRealm(r, realm, auth, name); ok {
			oldName = prevName
			newName = name
			sessionID = recoveredID
			code = ""
			err = nil
		}
	}
	if err != nil {
		logRequestIngress(r, "session_rename_unreachable")
		writeSessionRenameError(w, http.StatusServiceUnavailable, "broker_unavailable")
		return
	}
	if code != "" {
		status := createSessionStatus(code)
		switch code {
		case "is_ephemeral":
			status = http.StatusForbidden
		case "session_gone":
			status = http.StatusGone
		}
		writeSessionRenameError(w, status, code)
		return
	}
	if (oldName == "" || oldName == newName) && prevName != "" && prevName != newName {
		oldName = prevName
	}
	s.keepSessionName(auth, newName)
	liveOne := []aliasSession{{Authority: auth, Name: newName}}
	if s.aliases != nil && s.aliasErr == nil {
		if aliasErr := s.aliases.renameLive(auth, newName); aliasErr != nil {
			log.Printf("persea-frontdoor: renameLive alias sync failed for %s/%s (%s): %v", realm.Name, auth.Server, newName, aliasErr)
		}
	}
	if s.sessionMetadata != nil && s.sessionMetadataErr == nil {
		s.sessionMetadata.reconcile(liveOne)
	}
	var updatedWorkspaces []WorkspaceRecord
	var skippedSummaries []skippedWorkspaceSummary
	workspaceSyncFailed := false
	if oldName != "" && oldName != newName {
		if s.workspaces != nil && s.workspaceErr == nil {
			updated, skipped, wsErr := s.workspaces.renameSession(realm.Name, auth.Server, oldName, newName)
			if wsErr != nil {
				workspaceSyncFailed = true
			} else {
				updatedWorkspaces = updated
				if len(skipped) > 0 {
					skippedSummaries = make([]skippedWorkspaceSummary, 0, len(skipped))
					for _, rec := range skipped {
						skippedSummaries = append(skippedSummaries, skippedWorkspaceSummary{
							WorkspaceID: rec.WorkspaceID,
							Name:        rec.Name,
						})
					}
				}
			}
		} else if s.cfg.WorkspaceStorePath != "" || s.workspaceErr != nil {
			workspaceSyncFailed = true
		}
	}
	if updatedWorkspaces == nil {
		updatedWorkspaces = []WorkspaceRecord{}
	}
	if skippedSummaries == nil {
		skippedSummaries = []skippedWorkspaceSummary{}
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"realm":                 realm.Name,
		"server":                auth.Server,
		"old_name":              oldName,
		"name":                  newName,
		"session_id":            sessionID,
		"authority":             auth,
		"updated_workspaces":    updatedWorkspaces,
		"skipped_workspaces":    skippedSummaries,
		"workspace_sync_failed": workspaceSyncFailed,
	})
}

func confirmRenamedSessionInRealm(r *http.Request, realm config.Realm, want proto.Authority, targetName string) (string, bool) {
	inv := fetchRealmInventoryCtx(r.Context(), realm)
	if inv.err != nil {
		return "", false
	}
	for _, srv := range inv.servers {
		if srv.Label != want.Server || srv.Status != "ok" {
			continue
		}
		for _, sess := range srv.Sessions {
			if sess.Authority == want && sess.Name == targetName {
				return sess.Authority.SessionID, true
			}
		}
	}
	return "", false
}

func writeSessionRenameError(w http.ResponseWriter, status int, code string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"code": code})
}

func requestRealmSessionRename(realm config.Realm, authority proto.Authority, name string) (string, string, string, string, error) {
	c, err := dial(realm.Socket, realm.BrokerUID)
	if err != nil {
		return "", "", "", "", err
	}
	defer c.Close()
	if err = hello(c); err != nil {
		return "", "", "", "", err
	}
	authCopy := authority
	if err = writeControl(c, proto.Control{
		Type:      proto.ControlSessionRename,
		Authority: &authCopy,
		Name:      name,
	}); err != nil {
		return "", "", "", "", err
	}
	f, err := readControlFrame(c)
	if err != nil {
		return "", "", "", "", err
	}
	if f.Type != proto.FrameControl {
		return "", "", "", "", fmt.Errorf("invalid session rename response")
	}
	m, err := proto.DecodeControl(f.Payload)
	if err != nil {
		return "", "", "", "", err
	}
	switch m.Type {
	case proto.ControlSessionRenameOk:
		return m.OldName, m.Name, m.SessionID, "", nil
	case proto.ControlSessionRenameRefused:
		if m.Code == "" {
			return "", "", "", "", fmt.Errorf("refusal without a code")
		}
		return "", "", "", m.Code, nil
	default:
		return "", "", "", "", fmt.Errorf("unexpected session rename response %q", m.Type)
	}
}
