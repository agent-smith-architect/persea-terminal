package frontdoor

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

const (
	agentAPIVersion         = 1
	agentDefaultSnapLines   = 200
	agentMaxSnapLines       = SnapshotLineLimit
	agentDefaultWaitTimeout = 10 * time.Second
	agentMaxWaitTimeout     = 60 * time.Second
	agentMaxWaitIdle        = 30 * time.Second
	agentWaitPollInterval   = 200 * time.Millisecond
	agentMaxWaitRegexBytes  = 256
	agentOverviewPreviewCap = 24
	agentInputBrokerTimeout = 5 * time.Second
	// agentInputEnterSettle pauses between delivering text/key bytes and a
	// trailing Enter (CR) so interactive TUIs with paste-burst detection
	// (such as Codex, Claude, or Antigravity) flush the text before CR arrives
	// as a real submit keystroke rather than an embedded pasted newline.
	agentInputEnterSettle = 200 * time.Millisecond
)

func (s *Server) withAgentLimit(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !s.agentLimiter.allow() {
			writeAgentJSON(w, http.StatusTooManyRequests, map[string]any{"error": "rate_limited"})
			return
		}
		next(w, r)
	}
}

func (s *Server) registerAgentRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/agent/v1/overview", s.withAgentLimit(s.agentOverview))
	mux.HandleFunc("GET /api/agent/v1/describe", s.withAgentLimit(s.agentDescribe))
	mux.HandleFunc("GET /api/agent/v1/snapshot", s.withAgentLimit(s.agentRefSnapshot))
	mux.HandleFunc("GET /api/agent/v1/agent-sessions", s.withAgentLimit(s.listAgentSessions))
	mux.HandleFunc("GET /api/agent/v1/agent-sessions/{handle}", s.withAgentLimit(s.getAgentSessionDetail))
	mux.HandleFunc("PATCH /api/agent/v1/agent-sessions/{handle}", s.withAgentLimit(s.patchAgentSession))
	mux.HandleFunc("GET /api/agent/v1/workflows", s.withAgentLimit(s.agentListWorkflows))
	mux.HandleFunc("POST /api/agent/v1/workflows", s.withAgentLimit(s.agentCreateWorkflow))
	mux.HandleFunc("PUT /api/agent/v1/workflows/{id}", s.withAgentLimit(s.agentUpdateWorkflow))
	mux.HandleFunc("DELETE /api/agent/v1/workflows/{id}", s.withAgentLimit(s.agentDeleteWorkflow))
	mux.HandleFunc("GET /api/agent/v1/sessions/{realm}/{server}/{name}/snapshot", s.withAgentLimit(s.agentSnapshot))
	mux.HandleFunc("POST /api/agent/v1/sessions/{realm}/{server}/{name}/wait", s.withAgentLimit(s.agentWait))
	mux.HandleFunc("POST /api/agent/v1/sessions/{realm}/{server}/{name}/input", s.withAgentLimit(s.agentInput))
	mux.HandleFunc("PUT /api/agent/v1/sessions/{realm}/{server}/{name}/metadata", s.withAgentLimit(s.agentUpdateSessionMetadata))
	mux.HandleFunc("POST /api/agent/v1/sessions", s.withAgentLimit(s.agentCreateSession))
	mux.HandleFunc("GET /api/agent/v1/clipboard", s.withAgentLimit(s.agentListClipboard))
	mux.HandleFunc("POST /api/agent/v1/clipboard", s.withAgentLimit(s.agentCreateClipboard))
	mux.HandleFunc("GET /api/agent/v1/clipboard/{id}/text", s.withAgentLimit(s.agentGetClipboardText))
	mux.HandleFunc("GET /api/agent/v1/reviews", s.withAgentLimit(s.agentListReviews))
	mux.HandleFunc("GET /api/agent/v1/reviews/doc", s.withAgentLimit(s.agentGetReviewDoc))
	mux.HandleFunc("POST /api/agent/v1/reviews/reply", s.withAgentLimit(s.handleAgentReviewAction("reply")))
	mux.HandleFunc("POST /api/agent/v1/reviews/resolve", s.withAgentLimit(s.handleAgentReviewAction("resolve")))
	mux.HandleFunc("POST /api/agent/v1/reviews/reopen", s.withAgentLimit(s.handleAgentReviewAction("reopen")))
}

// agentSocketHandler serves ONLY /api/agent/v1/... over the optional local
// AF_UNIX socket. Peer authentication is enforced by agentListener's
// SO_PEERCRED UID allowlist before HTTP parsing runs.
func (s *Server) agentSocketHandler() http.Handler {
	mux := http.NewServeMux()
	s.registerAgentRoutes(mux)
	// Socket-only best-effort lifecycle notification from `persea-terminal agent mark`.
	mux.HandleFunc("POST /api/agent/v1/occupancy-notify", s.withAgentLimit(s.agentOccupancyNotify))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, ok := agentPeerFromContext(r.Context()); !ok {
			w.Header().Set("Cache-Control", "no-store")
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		mux.ServeHTTP(w, r)
	})
}

func agentCallerLabel(r *http.Request) string {
	if peer, ok := agentPeerFromContext(r.Context()); ok {
		return fmt.Sprintf("uid:%d", peer.uid)
	}
	if id, ok := identity(r); ok && id.operator != "" {
		return "tailscale:" + id.operator
	}
	return "local"
}

func writeAgentJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeAgentError(w http.ResponseWriter, status int, code, detail string) {
	body := map[string]any{"error": code}
	if detail != "" {
		body["detail"] = detail
	}
	writeAgentJSON(w, status, body)
}

type agentSessionOverview struct {
	Realm            string               `json:"realm"`
	Server           string               `json:"server"`
	ServerStatus     string               `json:"server_status"`
	SessionID        string               `json:"session_id"`
	Name             string               `json:"name"`
	Alias            string               `json:"alias,omitempty"`
	Width            int                  `json:"width"`
	Height           int                  `json:"height"`
	Attached         int                  `json:"attached"`
	Activity         int64                `json:"activity"`
	OutputActivity   int64                `json:"output_activity,omitempty"`
	PaneCommand      string               `json:"pane_command,omitempty"`
	PanePath         string               `json:"pane_path,omitempty"`
	AlternateScreen  bool                 `json:"alternate_screen,omitempty"`
	Unified          *unifiedSessionView  `json:"unified,omitempty"`
	Role             string               `json:"role,omitempty"`
	Note             string               `json:"note,omitempty"`
	Protected        bool                 `json:"protected,omitempty"`
	MetadataRevision uint64               `json:"metadata_revision,omitempty"`
	AgentActive      *AgentActivityView   `json:"agent_active,omitempty"`
	HumanActive      bool                 `json:"human_active,omitempty"`
	HumanPaused      bool                 `json:"human_paused,omitempty"`
	Agent            *proto.AgentOccupant `json:"agent,omitempty"`
	Workspaces       []string             `json:"workspaces,omitempty"`
	Reference        string               `json:"reference,omitempty"`
	PreviewLines     []string             `json:"preview_lines,omitempty"`
}

type agentServerOverview struct {
	Label     string                 `json:"label"`
	Status    string                 `json:"status"`
	Error     string                 `json:"error,omitempty"`
	CanCreate bool                   `json:"can_create"`
	Sessions  []agentSessionOverview `json:"sessions"`
}

type agentRealmOverview struct {
	Name        string                `json:"name"`
	DisplayName string                `json:"display_name"`
	Error       string                `json:"error,omitempty"`
	Servers     []agentServerOverview `json:"servers"`
}

type agentWorkflowMember struct {
	Realm       string `json:"realm"`
	Server      string `json:"server"`
	Name        string `json:"name"`
	Role        string `json:"role,omitempty"`
	AliasHint   string `json:"alias_hint,omitempty"`
	Alias       string `json:"alias,omitempty"`
	Live        bool   `json:"live"`
	PaneCommand string `json:"pane_command,omitempty"`
	PanePath    string `json:"pane_path,omitempty"`
	Protected   bool   `json:"protected,omitempty"`
}

type agentWorkflowOverview struct {
	WorkspaceRecord
	Members []agentWorkflowMember `json:"members"`
}

func collectWorkspaceLeaves(node WorkspaceNode, out *[]WorkspaceNode) {
	if node.Kind == "leaf" {
		*out = append(*out, node)
		return
	}
	for _, child := range node.Children {
		collectWorkspaceLeaves(child, out)
	}
}

func (s *Server) agentRealmAllowed(ctx context.Context, realm config.Realm) bool {
	if peer, ok := agentPeerFromContext(ctx); ok {
		return realm.BrokerUID == peer.uid
	}
	return true
}

func (s *Server) fetchAllowedRealmInventories(ctx context.Context) ([]config.Realm, []realmInventoryResult) {
	allowed := make([]config.Realm, 0, len(s.cfg.Realms))
	for _, realm := range s.cfg.Realms {
		if s.agentRealmAllowed(ctx, realm) {
			allowed = append(allowed, realm)
		}
	}
	results := make([]realmInventoryResult, len(allowed))
	var wg sync.WaitGroup
	wg.Add(len(allowed))
	for i, realm := range allowed {
		go func() {
			defer wg.Done()
			started := s.inventoryClock.Add(1)
			res := fetchRealmInventoryCtx(ctx, realm)
			res.fetch = realmFetch{started: started, ended: s.inventoryClock.Add(1)}
			results[i] = res
		}()
	}
	wg.Wait()
	return allowed, results
}

func (s *Server) agentOverview(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	for k, vals := range query {
		if (k != "preview" && k != "q" && k != "agent" && k != "role" && k != "workspace") || len(vals) != 1 {
			writeAgentError(w, http.StatusBadRequest, "invalid_request", "supported query parameters are preview, q, agent, role, and workspace")
			return
		}
	}
	wantPreview := query.Get("preview") == "1" || query.Get("preview") == "true"
	filter := strings.ToLower(strings.TrimSpace(query.Get("q")))
	agentFilter := strings.ToLower(strings.TrimSpace(query.Get("agent")))
	roleFilter := strings.ToLower(strings.TrimSpace(query.Get("role")))
	workspaceFilter := strings.ToLower(strings.TrimSpace(query.Get("workspace")))

	allowedRealms, results := s.fetchAllowedRealmInventories(r.Context())
	wsBySession := s.workspaceNamesBySession()
	wsRefsBySession := s.workspaceRefsBySession()
	aliasByAuth := s.activeAliasMap()

	var liveForReconcile []aliasSession
	liveByKey := map[string]agentSessionOverview{}
	realms := make([]agentRealmOverview, 0, len(allowedRealms))
	previewBudget := agentOverviewPreviewCap

	for i, realm := range allowedRealms {
		rv := agentRealmOverview{Name: realm.Name, DisplayName: realm.DisplayLabel(), Servers: []agentServerOverview{}}
		res := results[i]
		if res.err != nil {
			rv.Error = res.err.Error()
			realms = append(realms, rv)
			continue
		}
		agentSummaries, _, _ := s.observeRealmAgentInventory(realm, res, res.fetch, aliasByAuth, wsRefsBySession, nil)
		for _, bs := range res.servers {
			sv := agentServerOverview{
				Label:     bs.Label,
				Status:    bs.Status,
				Error:     bs.Error,
				CanCreate: bs.CanCreate,
				Sessions:  []agentSessionOverview{},
			}
			for _, ss := range bs.Sessions {
				if !ss.Authority.Valid() || ss.Authority.Realm != realm.Name || ss.Authority.Server != bs.Label || ss.Authority.UID != realm.BrokerUID {
					continue
				}
				liveForReconcile = append(liveForReconcile, aliasSession{Authority: ss.Authority, Name: ss.Name})
				alias := aliasByAuth[authorityKey(ss.Authority)]
				meta, _, _ := s.sessionMetadata.lookup(realm.Name, bs.Label, ss.Name, &ss.Authority)
				auth := ss.Authority
				act := s.sessionActivityForSession(realm.Name, bs.Label, ss.Name, &auth)
				occ := bindAgentOccupant(ss.Agent)
				applyLiveSummaryToOccupant(occ, ss.Authority, agentSummaries)
				wsNames := wsBySession[sessionMetadataKey(realm.Name, bs.Label, ss.Name)]
				refStr := encodeSessionReference(ss.Authority, ss.Name, occ)
				if occ != nil && occ.Handle != "" {
					refStr = occ.Handle
				}
				item := agentSessionOverview{
					Realm:            realm.Name,
					Server:           bs.Label,
					ServerStatus:     bs.Status,
					SessionID:        ss.Authority.SessionID,
					Name:             ss.Name,
					Alias:            alias,
					Width:            ss.Width,
					Height:           ss.Height,
					Attached:         ss.Attached,
					Activity:         ss.Activity,
					OutputActivity:   ss.OutputActivity,
					PaneCommand:      ss.PaneCommand,
					PanePath:         ss.PanePath,
					AlternateScreen:  ss.AlternateScreen,
					Unified:          bindUnifiedSession(ss.Unified),
					Role:             meta.Role,
					Note:             meta.Note,
					Protected:        meta.Protected,
					MetadataRevision: meta.Revision,
					AgentActive:      act.AgentActive,
					HumanActive:      act.HumanActive,
					HumanPaused:      act.HumanPaused,
					Agent:            occ,
					Workspaces:       wsNames,
					Reference:        refStr,
				}
				liveByKey[sessionMetadataKey(item.Realm, item.Server, item.Name)] = item
				if !sessionMatchesOverviewFilters(item, filter, agentFilter, roleFilter, workspaceFilter) {
					continue
				}
				if wantPreview && previewBudget > 0 {
					previewBudget--
					if outcome, err := requestRealmPreview(realm, bs.Label, ss.Authority.SessionID); err == nil && outcome.code == "" {
						item.PreviewLines = trimTrailingEmptyLines(outcome.rows)
					}
				}
				sv.Sessions = append(sv.Sessions, item)
			}
			rv.Servers = append(rv.Servers, sv)
		}
		realms = append(realms, rv)
	}
	if s.sessionMetadata != nil && s.sessionMetadataErr == nil {
		s.sessionMetadata.reconcile(liveForReconcile)
	}

	workflows := s.buildAgentWorkflows(r.Context(), liveByKey, filter)
	writeAgentJSON(w, http.StatusOK, map[string]any{
		"version":      agentAPIVersion,
		"generated_at": time.Now().UTC().Format(time.RFC3339),
		"realms":       realms,
		"workflows":    workflows,
	})
}

func sessionMatchesOverviewFilters(s agentSessionOverview, q, agentFilter, roleFilter, workspaceFilter string) bool {
	if agentFilter != "" {
		if s.Agent == nil {
			return false
		}
		if agentFilter != "any" && agentFilter != "*" && canonicalAgentFilterKind(s.Agent.Kind) != canonicalAgentFilterKind(agentFilter) {
			return false
		}
	}
	if roleFilter != "" {
		if s.Agent == nil {
			return false
		}
		effRole := s.Agent.Role
		if effRole == "" {
			effRole = proto.AgentRolePrimary
		}
		if effRole != roleFilter {
			return false
		}
	}
	if workspaceFilter != "" {
		matched := false
		for _, ws := range s.Workspaces {
			if strings.ToLower(ws) == workspaceFilter || strings.Contains(strings.ToLower(ws), workspaceFilter) {
				matched = true
				break
			}
		}
		if !matched {
			return false
		}
	}
	if q != "" && !sessionMatchesAgentQuery(s, q) {
		return false
	}
	return true
}

func sessionMatchesAgentQuery(s agentSessionOverview, q string) bool {
	parts := []string{
		s.Realm, s.Server, s.Name, s.Alias, s.Role, s.Note, s.PaneCommand, s.PanePath,
	}
	if s.Agent != nil {
		parts = append(parts, s.Agent.Kind, s.Agent.ID, s.Agent.Role, s.Agent.State, s.Agent.LaunchCWD, s.Agent.Title)
	}
	parts = append(parts, s.Workspaces...)
	return strings.Contains(strings.ToLower(strings.Join(parts, "\n")), q)
}

func workflowMatchesAgentQuery(wf agentWorkflowOverview, q string) bool {
	parts := []string{wf.Name, wf.Description}
	parts = append(parts, wf.Tags...)
	for _, m := range wf.Members {
		parts = append(parts, m.Realm, m.Server, m.Name, m.Role, m.Alias, m.AliasHint, m.PaneCommand, m.PanePath)
	}
	return strings.Contains(strings.ToLower(strings.Join(parts, "\n")), q)
}

func (s *Server) agentWorkspaceAllowed(ctx context.Context, tree WorkspaceNode) bool {
	if _, isSocket := agentPeerFromContext(ctx); !isSocket {
		return true
	}
	var leaves []WorkspaceNode
	collectWorkspaceLeaves(tree, &leaves)
	for _, leaf := range leaves {
		if leaf.Session == nil {
			continue
		}
		realm, ok := s.findRealmConfig(leaf.Session.Realm)
		if !ok || !s.agentRealmAllowed(ctx, realm) {
			return false
		}
	}
	return true
}

func (s *Server) buildAgentWorkflows(ctx context.Context, liveByKey map[string]agentSessionOverview, filter string) []agentWorkflowOverview {
	if s.workspaces == nil || s.workspaceErr != nil {
		return []agentWorkflowOverview{}
	}
	records, err := s.workspaces.list()
	if err != nil {
		return []agentWorkflowOverview{}
	}
	out := make([]agentWorkflowOverview, 0, len(records))
	for _, rec := range records {
		if !s.agentWorkspaceAllowed(ctx, rec.Tree) {
			continue
		}
		var leaves []WorkspaceNode
		collectWorkspaceLeaves(rec.Tree, &leaves)
		members := make([]agentWorkflowMember, 0, len(leaves))
		for _, leaf := range leaves {
			if leaf.Session == nil {
				continue
			}
			key := sessionMetadataKey(leaf.Session.Realm, leaf.Session.Server, leaf.Session.Name)
			live, ok := liveByKey[key]
			role := leaf.Role
			if role == "" && ok {
				role = live.Role
			}
			member := agentWorkflowMember{
				Realm:       leaf.Session.Realm,
				Server:      leaf.Session.Server,
				Name:        leaf.Session.Name,
				Role:        role,
				AliasHint:   leaf.AliasHint,
				Alias:       live.Alias,
				Live:        ok,
				PaneCommand: live.PaneCommand,
				PanePath:    live.PanePath,
				Protected:   live.Protected,
			}
			if !ok {
				if meta, found, err := s.sessionMetadata.lookup(leaf.Session.Realm, leaf.Session.Server, leaf.Session.Name, nil); err == nil && found {
					if member.Role == "" {
						member.Role = meta.Role
					}
					member.Protected = meta.Protected
				}
			}
			members = append(members, member)
		}
		wf := agentWorkflowOverview{WorkspaceRecord: rec, Members: members}
		if filter == "" || workflowMatchesAgentQuery(wf, filter) {
			out = append(out, wf)
		}
	}
	return out
}

func (s *Server) agentListWorkflows(w http.ResponseWriter, r *http.Request) {
	if s.workspaceErr != nil || s.workspaces == nil {
		writeAgentError(w, http.StatusServiceUnavailable, "workspace_store_unavailable", "")
		return
	}
	records, err := s.workspaces.list()
	if err != nil {
		writeAgentError(w, http.StatusServiceUnavailable, "workspace_store_unavailable", "")
		return
	}
	allowed := make([]WorkspaceRecord, 0, len(records))
	for _, rec := range records {
		if s.agentWorkspaceAllowed(r.Context(), rec.Tree) {
			allowed = append(allowed, rec)
		}
	}
	writeAgentJSON(w, http.StatusOK, map[string]any{"version": workspaceStoreVersion, "items": allowed})
}

func (s *Server) writeAgentWorkspaceError(w http.ResponseWriter, r *http.Request, err error, record WorkspaceRecord) {
	if errors.Is(err, errWorkspaceConflict) && !s.agentWorkspaceAllowed(r.Context(), record.Tree) {
		writeAgentError(w, http.StatusConflict, "workspace_conflict", "workspace name or revision conflicts with an existing workspace")
		return
	}
	writeWorkspaceError(w, err, record)
}

func (s *Server) agentCreateWorkflow(w http.ResponseWriter, r *http.Request) {
	if !jsonContentType(r) {
		writeAgentError(w, http.StatusBadRequest, "invalid_request", "content-type must be application/json")
		return
	}
	if !s.workspaceStoreReady(w) {
		return
	}
	mut, ok := decodeWorkspaceMutation(w, r)
	if !ok {
		return
	}
	if !s.agentWorkspaceAllowed(r.Context(), mut.tree) {
		writeAgentError(w, http.StatusForbidden, "realm_forbidden", "workflow contains a session in an unauthorized realm")
		return
	}
	desc := ""
	if mut.description != nil {
		desc = *mut.description
	}
	var tags []string
	if mut.tags != nil {
		tags = *mut.tags
	}
	record, err := s.workspaces.createWithMeta(mut.name, desc, tags, mut.tree)
	if err != nil {
		s.writeAgentWorkspaceError(w, r, err, record)
		return
	}
	writeWorkspace(w, http.StatusCreated, record)
}

func (s *Server) agentUpdateWorkflow(w http.ResponseWriter, r *http.Request) {
	if !jsonContentType(r) {
		writeAgentError(w, http.StatusBadRequest, "invalid_request", "content-type must be application/json")
		return
	}
	revision, ok := parsePreferencesIfMatch(r)
	if !ok {
		writeAgentError(w, http.StatusPreconditionRequired, "precondition_required", "If-Match revision header required")
		return
	}
	if !s.workspaceStoreReady(w) {
		return
	}
	mut, ok := decodeWorkspaceMutation(w, r)
	if !ok {
		return
	}
	if !s.agentWorkspaceAllowed(r.Context(), mut.tree) {
		writeAgentError(w, http.StatusForbidden, "realm_forbidden", "workflow contains a session in an unauthorized realm")
		return
	}
	allow := func(existing WorkspaceRecord) bool {
		return s.agentWorkspaceAllowed(r.Context(), existing.Tree)
	}
	record, err := s.workspaces.updateWithMetaAuthorized(r.PathValue("id"), mut.name, mut.description, mut.tags, mut.tree, revision, allow)
	if err != nil {
		s.writeAgentWorkspaceError(w, r, err, record)
		return
	}
	writeWorkspace(w, http.StatusOK, record)
}

func (s *Server) agentDeleteWorkflow(w http.ResponseWriter, r *http.Request) {
	revision, ok := parsePreferencesIfMatch(r)
	if !ok {
		writeAgentError(w, http.StatusPreconditionRequired, "precondition_required", "If-Match revision header required")
		return
	}
	if !s.workspaceStoreReady(w) {
		return
	}
	allow := func(existing WorkspaceRecord) bool {
		return s.agentWorkspaceAllowed(r.Context(), existing.Tree)
	}
	record, err := s.workspaces.deleteAuthorized(r.PathValue("id"), revision, allow)
	if err != nil {
		s.writeAgentWorkspaceError(w, r, err, record)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNoContent)
}

type resolvedAgentSession struct {
	realm   config.Realm
	session proto.Session
}

func (s *Server) resolveAgentSession(ctx context.Context, realmName, serverLabel, sessionName string) (resolvedAgentSession, int, string) {
	return s.resolveAgentSessionByIDOrName(ctx, realmName, serverLabel, sessionName, "")
}

func (s *Server) resolveAgentSessionByIDOrName(ctx context.Context, realmName, serverLabel, sessionName, expectedSessionID string) (resolvedAgentSession, int, string) {
	var realm config.Realm
	found := false
	for _, candidate := range s.cfg.Realms {
		if candidate.Name == realmName {
			realm, found = candidate, true
			break
		}
	}
	if !found || !s.agentRealmAllowed(ctx, realm) {
		return resolvedAgentSession{}, http.StatusNotFound, "realm_not_found"
	}
	if serverLabel == "" || sessionName == "" {
		return resolvedAgentSession{}, http.StatusBadRequest, "invalid_target"
	}
	res := fetchRealmInventoryCtx(ctx, realm)
	if res.err != nil {
		return resolvedAgentSession{}, http.StatusServiceUnavailable, "broker_unavailable"
	}
	serverSeen := false
	for _, bs := range res.servers {
		if bs.Label != serverLabel {
			continue
		}
		serverSeen = true
		if bs.Status != "ok" {
			return resolvedAgentSession{}, http.StatusServiceUnavailable, "server_unavailable"
		}
		if expectedSessionID != "" {
			for _, ss := range bs.Sessions {
				if ss.Authority.Valid() && ss.Authority.Realm == realm.Name && ss.Authority.Server == bs.Label && ss.Authority.UID == realm.BrokerUID && ss.Authority.SessionID == expectedSessionID {
					if ss.Name != sessionName {
						return resolvedAgentSession{}, http.StatusConflict, "session_changed"
					}
					return resolvedAgentSession{realm: realm, session: ss}, http.StatusOK, ""
				}
			}
			for _, ss := range bs.Sessions {
				if ss.Name == sessionName {
					return resolvedAgentSession{}, http.StatusConflict, "session_changed"
				}
			}
			return resolvedAgentSession{}, http.StatusNotFound, "session_not_found"
		}
		for _, ss := range bs.Sessions {
			if ss.Name == sessionName && ss.Authority.Valid() && ss.Authority.Realm == realm.Name && ss.Authority.Server == bs.Label && ss.Authority.UID == realm.BrokerUID {
				return resolvedAgentSession{realm: realm, session: ss}, http.StatusOK, ""
			}
		}
	}
	if !serverSeen {
		return resolvedAgentSession{}, http.StatusNotFound, "server_not_found"
	}
	return resolvedAgentSession{}, http.StatusNotFound, "session_not_found"
}

func (s *Server) resolvePinnedAgentSession(ctx context.Context, realm config.Realm, pinned proto.Authority) (proto.Session, int, string) {
	ss, _, status, code := s.resolvePinnedAgentSessionWithMeta(ctx, realm, pinned)
	return ss, status, code
}

func (s *Server) resolvePinnedAgentSessionWithMeta(ctx context.Context, realm config.Realm, pinned proto.Authority) (proto.Session, bool, int, string) {
	res := fetchRealmInventoryCtx(ctx, realm)
	if res.err != nil {
		return proto.Session{}, false, http.StatusServiceUnavailable, "broker_unavailable"
	}
	for _, bs := range res.servers {
		if bs.Label != pinned.Server {
			continue
		}
		if bs.Status != "ok" {
			return proto.Session{}, false, http.StatusServiceUnavailable, "server_unavailable"
		}
		for _, ss := range bs.Sessions {
			if ss.Authority == pinned {
				return ss, bs.AgentTruncated, http.StatusOK, ""
			}
		}
		for _, ss := range bs.EphemeralSessions {
			if ss.Authority == pinned {
				return ss, bs.AgentTruncated, http.StatusOK, ""
			}
		}
		if bs.Error != "" {
			// Server inventory was truncated (e.g. session limit reached); absence
			// does not establish that the pinned session ended.
			return proto.Session{}, bs.AgentTruncated, http.StatusServiceUnavailable, "inventory_incomplete"
		}
		return proto.Session{}, bs.AgentTruncated, http.StatusGone, "stale_target"
	}
	return proto.Session{}, false, http.StatusGone, "stale_target"
}

func (s *Server) fetchSessionSnapshotCtx(ctx context.Context, a proto.Authority, depth int) (proto.Control, []byte, bool, error) {
	meta, data, bounded, _, err := s.fetchSessionSnapshotWithFactsCtx(ctx, a, depth)
	return meta, data, bounded, err
}

func (s *Server) fetchSessionSnapshotWithFactsCtx(ctx context.Context, a proto.Authority, depth int) (proto.Control, []byte, bool, bool, error) {
	r, err := s.realmFor(a)
	if err != nil {
		return proto.Control{}, nil, false, false, err
	}
	c, err := dialContext(ctx, r.Socket, r.BrokerUID)
	if err != nil {
		return proto.Control{}, nil, false, false, err
	}
	defer c.Close()
	caps, err := helloCaps(c)
	if err != nil {
		return proto.Control{}, nil, false, false, err
	}
	req := proto.Control{Type: "snapshot", Authority: &a, Depth: depth}
	hasFacts := caps.HasCapability(proto.BrokerCapabilitySnapshotFacts)
	if hasFacts {
		req.Mode = proto.BrokerCapabilitySnapshotFacts
	}
	if err := writeControl(c, req); err != nil {
		return proto.Control{}, nil, false, hasFacts, err
	}
	meta, data, bounded, err := readSnapshot(c)
	return meta, data, bounded, hasFacts, err
}

func (s *Server) agentSnapshot(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	for k, vals := range query {
		if (k != "lines" && k != "format") || len(vals) != 1 {
			writeAgentError(w, http.StatusBadRequest, "invalid_request", "supported query parameters are lines and format")
			return
		}
	}
	lines := agentDefaultSnapLines
	if raw := query.Get("lines"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 || n > agentMaxSnapLines {
			writeAgentError(w, http.StatusBadRequest, "invalid_lines", fmt.Sprintf("lines must be between 1 and %d", agentMaxSnapLines))
			return
		}
		lines = n
	}
	format := query.Get("format")
	if format == "" {
		format = "plain"
	}
	if format != "plain" && format != "ansi" {
		writeAgentError(w, http.StatusBadRequest, "invalid_format", "format must be plain or ansi")
		return
	}

	realmName, serverLabel, sessionName := r.PathValue("realm"), r.PathValue("server"), r.PathValue("name")
	target, status, code := s.resolveAgentSession(r.Context(), realmName, serverLabel, sessionName)
	if code != "" {
		writeAgentError(w, status, code, "")
		return
	}
	meta, data, bounded, hasFacts, err := s.fetchSessionSnapshotWithFactsCtx(r.Context(), target.session.Authority, lines)
	if err != nil {
		if meta.Code == "stale_target" {
			writeAgentError(w, http.StatusGone, "stale_target", "")
			return
		}
		writeAgentError(w, http.StatusBadGateway, "snapshot_failed", "")
		return
	}
	text := string(data)
	if format == "plain" {
		text = stripANSIText(text)
	}
	historyRows := 0
	if meta.HistoryRows != nil {
		historyRows = *meta.HistoryRows
	}
	paneCommand := target.session.PaneCommand
	panePath := target.session.PanePath
	if hasFacts {
		paneCommand = meta.PaneCommand
		panePath = meta.PanePath
	} else if meta.PaneCommand != "" {
		paneCommand = meta.PaneCommand
	}
	writeAgentJSON(w, http.StatusOK, map[string]any{
		"realm":        realmName,
		"server":       serverLabel,
		"name":         sessionName,
		"session_id":   target.session.Authority.SessionID,
		"pane":         meta.Pane,
		"width":        meta.Width,
		"height":       meta.Height,
		"alternate_on": meta.Alternate,
		"pane_command": paneCommand,
		"pane_path":    panePath,
		"frozen_at":    meta.FrozenAt,
		"lines":        lines,
		"history_rows": historyRows,
		"truncated":    meta.Truncated || bounded,
		"format":       format,
		"text":         text,
	})
}

func (s *Server) agentWait(w http.ResponseWriter, r *http.Request) {
	if !jsonContentType(r) {
		writeAgentError(w, http.StatusBadRequest, "invalid_request", "content-type must be application/json")
		return
	}
	var req struct {
		Match              string `json:"match,omitempty"`
		Regex              string `json:"regex,omitempty"`
		ExpectCommand      string `json:"expect_command,omitempty"`
		CommandChangedFrom string `json:"command_changed_from,omitempty"`
		ExpectedSessionID  string `json:"expected_session_id,omitempty"`
		IdleMS             int    `json:"idle_ms,omitempty"`
		TimeoutMS          int    `json:"timeout_ms,omitempty"`
		Lines              int    `json:"lines,omitempty"`
	}
	if err := decodeBoundedJSON(w, r, 8<<10, &req); err != nil {
		writeAgentError(w, http.StatusBadRequest, "invalid_request", "malformed JSON body")
		return
	}
	if req.Match == "" && req.Regex == "" && req.ExpectCommand == "" && req.CommandChangedFrom == "" && req.IdleMS <= 0 {
		writeAgentError(w, http.StatusBadRequest, "invalid_request", "specify at least one wait condition (match, regex, expect_command, command_changed_from, or idle_ms)")
		return
	}
	var compiled *regexp.Regexp
	if req.Regex != "" {
		if len(req.Regex) > agentMaxWaitRegexBytes {
			writeAgentError(w, http.StatusBadRequest, "invalid_regex", "regex exceeds max length")
			return
		}
		var err error
		compiled, err = regexp.Compile(req.Regex)
		if err != nil {
			writeAgentError(w, http.StatusBadRequest, "invalid_regex", err.Error())
			return
		}
	}
	timeout := agentDefaultWaitTimeout
	if req.TimeoutMS > 0 {
		timeout = time.Duration(req.TimeoutMS) * time.Millisecond
		if timeout > agentMaxWaitTimeout {
			timeout = agentMaxWaitTimeout
		}
	}
	var idleDur time.Duration
	if req.IdleMS > 0 {
		idleDur = time.Duration(req.IdleMS) * time.Millisecond
		if idleDur > agentMaxWaitIdle {
			writeAgentError(w, http.StatusBadRequest, "invalid_idle_ms", "idle_ms exceeds 30000")
			return
		}
	}
	lines := agentDefaultSnapLines
	if req.Lines > 0 {
		if req.Lines > 2000 {
			writeAgentError(w, http.StatusBadRequest, "invalid_lines", "lines must be between 1 and 2000")
			return
		}
		lines = req.Lines
	}

	// Extend per-request HTTP write deadline so 60s waits succeed cleanly on the
	// main Tailscale HTTP server (whose default WriteTimeout is 15s).
	rc := http.NewResponseController(w)
	_ = rc.SetWriteDeadline(time.Now().Add(timeout + 5*time.Second))

	realmName, serverLabel, sessionName := r.PathValue("realm"), r.PathValue("server"), r.PathValue("name")
	started := time.Now()
	deadline := started.Add(timeout)
	ctx, cancel := context.WithDeadline(r.Context(), deadline)
	defer cancel()

	// Pin the initial session incarnation once so wait never silently switches
	// to a replacement session created under the same name mid-wait.
	initialTarget, status, code := s.resolveAgentSessionByIDOrName(ctx, realmName, serverLabel, sessionName, req.ExpectedSessionID)
	if code != "" {
		if ctx.Err() != nil && r.Context().Err() == nil {
			writeAgentJSON(w, http.StatusOK, map[string]any{
				"matched":    false,
				"reason":     "timeout",
				"elapsed_ms": time.Since(started).Milliseconds(),
				"text":       "",
			})
			return
		}
		writeAgentError(w, status, code, "")
		return
	}
	pinnedAuth := initialTarget.session.Authority
	pinnedRealm := initialTarget.realm

	var lastText string
	var lastChangeAt time.Time
	lastPaneCommand := initialTarget.session.PaneCommand
	lastPanePath := initialTarget.session.PanePath
	var lastMeta proto.Control
	var lastTruncated bool
	haveSample := false
	firstPoll := true

	pollOnce := func() (done bool, matched bool, reason string, errStatus int, errCode string) {
		if ctx.Err() != nil {
			return false, false, "", 0, ""
		}
		isFirst := firstPoll
		firstPoll = false
		meta, data, bounded, hasFacts, err := s.fetchSessionSnapshotWithFactsCtx(ctx, pinnedAuth, lines)
		if ctx.Err() != nil {
			return false, false, "", 0, ""
		}
		if err != nil {
			if meta.Code == "stale_target" {
				return true, false, "", http.StatusGone, "stale_target"
			}
			return true, false, "", http.StatusBadGateway, "snapshot_failed"
		}
		paneCommand := lastPaneCommand
		panePath := lastPanePath
		if hasFacts {
			paneCommand = meta.PaneCommand
			panePath = meta.PanePath
		} else if !isFirst {
			// Backwards compatibility with older brokers that do not advertise
			// BrokerCapabilitySnapshotFacts: refresh pane_command and pane_path
			// from the pinned session inventory across all wait modes.
			sess, st, c := s.resolvePinnedAgentSession(ctx, pinnedRealm, pinnedAuth)
			if c != "" {
				if ctx.Err() != nil {
					return false, false, "", 0, ""
				}
				return true, false, "", st, c
			}
			paneCommand = sess.PaneCommand
			panePath = sess.PanePath
		}
		plain := stripANSIText(string(data))
		now := time.Now()
		if !haveSample || plain != lastText {
			lastChangeAt = now
		}
		lastText = plain
		lastPaneCommand = paneCommand
		lastPanePath = panePath
		lastMeta = meta
		lastTruncated = meta.Truncated || bounded
		haveSample = true

		if req.Match != "" && strings.Contains(plain, req.Match) {
			return true, true, "match", 0, ""
		}
		if compiled != nil && compiled.MatchString(plain) {
			return true, true, "match", 0, ""
		}
		if req.ExpectCommand != "" && paneCommand == req.ExpectCommand {
			return true, true, "command", 0, ""
		}
		if req.CommandChangedFrom != "" && paneCommand != req.CommandChangedFrom {
			return true, true, "command", 0, ""
		}
		if idleDur > 0 && now.Sub(lastChangeAt) >= idleDur {
			return true, true, "idle", 0, ""
		}
		return false, false, "", 0, ""
	}

	ticker := time.NewTicker(agentWaitPollInterval)
	defer ticker.Stop()

	for {
		done, matched, reason, errStatus, errCode := pollOnce()
		if ctx.Err() != nil {
			if r.Context().Err() != nil {
				return
			}
			writeAgentJSON(w, http.StatusOK, map[string]any{
				"matched":      false,
				"reason":       "timeout",
				"elapsed_ms":   time.Since(started).Milliseconds(),
				"pane_command": lastPaneCommand,
				"pane_path":    lastPanePath,
				"alternate_on": lastMeta.Alternate,
				"truncated":    lastTruncated,
				"text":         lastText,
			})
			return
		}
		if errCode != "" {
			writeAgentError(w, errStatus, errCode, "")
			return
		}
		if done {
			writeAgentJSON(w, http.StatusOK, map[string]any{
				"matched":      matched,
				"reason":       reason,
				"elapsed_ms":   time.Since(started).Milliseconds(),
				"pane_command": lastPaneCommand,
				"pane_path":    lastPanePath,
				"alternate_on": lastMeta.Alternate,
				"truncated":    lastTruncated,
				"text":         lastText,
			})
			return
		}
		select {
		case <-ctx.Done():
			if r.Context().Err() != nil {
				return
			}
			writeAgentJSON(w, http.StatusOK, map[string]any{
				"matched":      false,
				"reason":       "timeout",
				"elapsed_ms":   time.Since(started).Milliseconds(),
				"pane_command": lastPaneCommand,
				"pane_path":    lastPanePath,
				"alternate_on": lastMeta.Alternate,
				"truncated":    lastTruncated,
				"text":         lastText,
			})
			return
		case <-ticker.C:
		}
	}
}

func (s *Server) agentInput(w http.ResponseWriter, r *http.Request) {
	if !jsonContentType(r) {
		writeAgentError(w, http.StatusBadRequest, "invalid_request", "content-type must be application/json")
		return
	}
	var req struct {
		Text               string   `json:"text,omitempty"`
		Keys               []string `json:"keys,omitempty"`
		Enter              bool     `json:"enter,omitempty"`
		ExpectCommand      string   `json:"expect_command,omitempty"`
		ExpectNormalScreen bool     `json:"expect_normal_screen,omitempty"`
		ExpectedSessionID  string   `json:"expected_session_id,omitempty"`
		AgentID            string   `json:"agent_id,omitempty"`
	}
	if err := decodeBoundedJSON(w, r, 16<<10, &req); err != nil {
		if errors.Is(err, errRequestTooLarge) {
			writeAgentError(w, http.StatusRequestEntityTooLarge, "request_too_large", "")
		} else {
			writeAgentError(w, http.StatusBadRequest, "invalid_request", "malformed JSON body")
		}
		return
	}
	payload, err := encodeAgentInputBytes(req.Text, req.Keys, req.Enter)
	if err != nil {
		writeAgentError(w, http.StatusBadRequest, "invalid_input", err.Error())
		return
	}
	// Split a trailing CR ('\r') from preceding text/keys — whether appended via
	// enter=true, keys=[..., "Enter"/"Return"], or a trailing CR in text — so
	// interactive TUI paste-burst detectors flush the text before CR arrives as
	// a submit keystroke. Single-byte CR payloads are sent immediately in one step.
	// Split-Enter is only enabled when the broker advertises
	// BrokerCapabilityAgentInputPanePin so legacy brokers without pane-ID pinning
	// fall back to a single atomic send rather than an unpinned 2-step split.
	wantSplitEnter := len(payload) > 1 && payload[len(payload)-1] == '\r'
	var bodyPayload []byte
	if wantSplitEnter {
		bodyPayload = payload[:len(payload)-1]
	}
	realmName, serverLabel, sessionName := r.PathValue("realm"), r.PathValue("server"), r.PathValue("name")
	caller := agentCallerLabel(r)
	agentID := req.AgentID
	if agentID == "" {
		agentID = caller
	}
	cleanAgentID := sanitizeAgentID(agentID)

	// Fail closed whenever the session protection store is unavailable or faulted.
	if s.sessionMetadataErr != nil || s.sessionMetadata == nil {
		frontLogf("component=frontdoor event=agent_input peer=%q realm=%q server=%q session=%q outcome=metadata_unavailable", caller, realmName, serverLabel, sessionName)
		writeAgentError(w, http.StatusServiceUnavailable, "session_metadata_unavailable", "session protection store is unavailable")
		return
	}

	target, status, code := s.resolveAgentSessionByIDOrName(r.Context(), realmName, serverLabel, sessionName, req.ExpectedSessionID)
	if code != "" {
		writeAgentError(w, status, code, "")
		return
	}
	a := target.session.Authority

	// Serialize admission + broker delivery per session incarnation so Take over
	// and Protect wait for any earlier in-flight write to settle and never race.
	releaseWrite, epoch := s.agentActivity.acquireSessionWrite("inc:" + authorityKey(a))
	defer releaseWrite()

	// Extend per-request HTTP write deadline after acquiring the write gate so
	// queued split-Enter sends never lose their reply to the default 15s
	// WriteTimeout on the main Tailscale HTTP server.
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(2*agentInputBrokerTimeout + 5*time.Second))

	// Re-check protection by full incarnation under the write gate (survives
	// tmux renames; fails closed if the store faulted).
	meta, ok, lookupErr := s.sessionMetadata.lookup(realmName, serverLabel, sessionName, &a)
	if lookupErr != nil {
		frontLogf("component=frontdoor event=agent_input peer=%q realm=%q server=%q session=%q outcome=metadata_unavailable", caller, realmName, serverLabel, sessionName)
		writeAgentError(w, http.StatusServiceUnavailable, "session_metadata_unavailable", "session protection store is unavailable")
		return
	}
	if ok && meta.Protected {
		frontLogf("component=frontdoor event=agent_input peer=%q realm=%q server=%q session=%q outcome=session_protected", caller, realmName, serverLabel, sessionName)
		writeAgentError(w, http.StatusForbidden, "session_protected", "session is protected (read-only for agents); unlock it from the dashboard UI")
		return
	}

	// Human-wins gate: check incarnation, live session_id, and name keys so
	// recent browser typing or an explicit Take over always wins.
	actKeys := s.activityKeysForSession(realmName, serverLabel, sessionName, &a)
	if allowed, retryMs := s.checkAgentWriteAllowedKeys(actKeys...); !allowed {
		frontLogf("component=frontdoor event=agent_input peer=%q realm=%q server=%q session=%q outcome=human_active", caller, realmName, serverLabel, sessionName)
		writeAgentJSON(w, http.StatusConflict, map[string]any{
			"error":          "human_active",
			"detail":         "operator recently typed or paused agents on this session",
			"retry_after_ms": retryMs,
		})
		return
	}

	writeStepError := func(status int, code, detail string, extra map[string]any, deliveredBytes int) {
		body := map[string]any{"error": code}
		if detail != "" {
			body["detail"] = detail
		}
		if deliveredBytes > 0 {
			body["partial_delivery"] = true
			body["bytes_sent"] = deliveredBytes
		}
		for k, v := range extra {
			body[k] = v
		}
		writeAgentJSON(w, status, body)
	}
	logStepOutcome := func(outcome string, deliveredBytes int) {
		if deliveredBytes > 0 {
			frontLogf("component=frontdoor event=agent_input peer=%q agent=%q realm=%q server=%q session=%q bytes=%d partial_delivery=true outcome=%q", caller, cleanAgentID, realmName, serverLabel, sessionName, deliveredBytes, outcome)
			return
		}
		frontLogf("component=frontdoor event=agent_input peer=%q agent=%q realm=%q server=%q session=%q outcome=%q", caller, cleanAgentID, realmName, serverLabel, sessionName, outcome)
	}

	sendStep := func(stepBytes []byte, deliveredBytes int, expectedPaneID string, negotiateSplit bool) (proto.Control, bool, bool) {
		partial := deliveredBytes > 0
		// Use a broker deadline strictly greater than the broker's 3s tmux timeout
		// so normal broker refusals never look like transport timeouts.
		brokerCtx, cancel := context.WithTimeout(r.Context(), agentInputBrokerTimeout)
		defer cancel()
		expectCommand, expectNormalScreen := req.ExpectCommand, req.ExpectNormalScreen
		if partial && bytes.ContainsAny(bodyPayload, "\r\n\x03\x04\x1a") {
			// Step 1's body contained submit/interrupt bytes that may legitimately
			// transition pane_current_command or alternate screen before the final
			// CR arrives; incarnation, pane, pane_in_mode, and sync guards still run.
			expectCommand, expectNormalScreen = "", false
		}
		realmCfg, realmErr := s.realmFor(a)
		if realmErr != nil {
			logStepOutcome("broker_unavailable", deliveredBytes)
			detail := ""
			if partial {
				detail = "input text was delivered, but the broker was unavailable before Enter was sent; inspect session output before retrying"
			}
			writeStepError(http.StatusServiceUnavailable, "broker_unavailable", detail, nil, deliveredBytes)
			return proto.Control{}, false, false
		}
		c, err := dialContext(brokerCtx, realmCfg.Socket, realmCfg.BrokerUID)
		if err != nil {
			logStepOutcome("broker_unavailable", deliveredBytes)
			detail := ""
			if partial {
				detail = "input text was delivered, but the broker was unavailable before Enter was sent; inspect session output before retrying"
			}
			writeStepError(http.StatusServiceUnavailable, "broker_unavailable", detail, nil, deliveredBytes)
			return proto.Control{}, false, false
		}
		defer c.Close()
		caps, err := helloCaps(c)
		if err != nil {
			logStepOutcome("broker_unavailable", deliveredBytes)
			detail := ""
			if partial {
				detail = "input text was delivered, but the broker was unavailable before Enter was sent; inspect session output before retrying"
			}
			writeStepError(http.StatusServiceUnavailable, "broker_unavailable", detail, nil, deliveredBytes)
			return proto.Control{}, false, false
		}
		actualSplit := false
		actualBytes := stepBytes
		if negotiateSplit {
			if caps.HasCapability(proto.BrokerCapabilityAgentInputPanePin) {
				actualSplit = true
				actualBytes = bodyPayload
			} else {
				actualSplit = false
				actualBytes = payload
			}
		}
		if err := writeControl(c, proto.Control{
			Type:               "agent_input",
			Authority:          &a,
			InputBytes:         actualBytes,
			ExpectCommand:      expectCommand,
			ExpectNormalScreen: expectNormalScreen,
			ExpectedPaneID:     expectedPaneID,
		}); err != nil {
			logStepOutcome("delivery_unknown", deliveredBytes)
			detail := "input was dispatched to the broker but confirmation timed out; inspect session output before retrying"
			if partial {
				detail = "input text was delivered, but Enter confirmation timed out; inspect session output before retrying"
			}
			writeStepError(http.StatusGatewayTimeout, "delivery_unknown", detail, nil, deliveredBytes)
			return proto.Control{}, false, false
		}

		frame, err := readControlFrame(c)
		if err != nil || frame.Type != proto.FrameControl {
			logStepOutcome("delivery_unknown", deliveredBytes)
			detail := "input was dispatched to the broker but acknowledgement was lost; inspect session output before retrying"
			if partial {
				detail = "input text was delivered, but Enter acknowledgement was lost; inspect session output before retrying"
			}
			writeStepError(http.StatusGatewayTimeout, "delivery_unknown", detail, nil, deliveredBytes)
			return proto.Control{}, false, false
		}
		resp, err := proto.DecodeControl(frame.Payload)
		if err != nil {
			logStepOutcome("delivery_unknown", deliveredBytes)
			detail := "broker confirmation could not be decoded; inspect session output before retrying"
			if partial {
				detail = "input text was delivered, but Enter confirmation could not be decoded; inspect session output before retrying"
			}
			writeStepError(http.StatusGatewayTimeout, "delivery_unknown", detail, nil, deliveredBytes)
			return proto.Control{}, false, false
		}
		switch resp.Type {
		case "agent_input_ok":
			return resp, actualSplit, true
		case "agent_input_refused":
			outcome := canonicalFailureCode(resp.Code)
			logStepOutcome(outcome, deliveredBytes)
			switch resp.Code {
			case "precondition_failed":
				detail := ""
				if partial {
					detail = "input text was delivered, but Enter was refused because the session precondition changed; inspect session output before retrying"
				}
				writeStepError(http.StatusConflict, "precondition_failed", detail, map[string]any{
					"pane_command": resp.PaneCommand,
					"alternate_on": resp.Alternate,
				}, deliveredBytes)
			case "stale_target":
				detail := ""
				if partial {
					detail = "input text was delivered, but the session target became stale before Enter was sent; inspect session output before retrying"
				}
				writeStepError(http.StatusGone, "stale_target", detail, nil, deliveredBytes)
			case "bad_request":
				detail := ""
				if partial {
					detail = "input text was delivered, but Enter was rejected as a bad request; inspect session output before retrying"
				}
				writeStepError(http.StatusBadRequest, "bad_request", detail, nil, deliveredBytes)
			case "delivery_unknown":
				detail := "input was dispatched to tmux but confirmation was not received; inspect session output before retrying"
				if partial {
					detail = "input text was delivered, but Enter delivery could not be confirmed; inspect session output before retrying"
				}
				writeStepError(http.StatusGatewayTimeout, "delivery_unknown", detail, nil, deliveredBytes)
			default:
				detail := ""
				if partial {
					detail = "input text was delivered, but sending Enter failed; inspect session output before retrying"
				}
				writeStepError(http.StatusBadGateway, "input_failed", detail, nil, deliveredBytes)
			}
			return proto.Control{}, false, false
		default:
			logStepOutcome("delivery_unknown", deliveredBytes)
			detail := "unexpected broker reply; inspect session output before retrying"
			if partial {
				detail = "input text was delivered, but Enter returned an unexpected broker reply; inspect session output before retrying"
			}
			writeStepError(http.StatusGatewayTimeout, "delivery_unknown", detail, nil, deliveredBytes)
			return proto.Control{}, false, false
		}
	}

	resp, splitEnter, okStep := sendStep(payload, 0, "", wantSplitEnter)
	if !okStep {
		return
	}
	totalBytes := resp.Bytes
	deliveredPaneID := resp.Pane
	// Record the live agent write as soon as bytes reach the PTY so partial
	// deliveries (text delivered, Enter later aborted/failed) still surface on
	// the UI badge unless a human keystroke or takeover bumped humanEpoch.
	s.agentActivity.recordAgentWriteIfUnchanged(actKeys, agentID, epoch)

	if splitEnter {
		if !proto.ValidAgentPaneID(deliveredPaneID) {
			logStepOutcome("input_failed", totalBytes)
			writeStepError(http.StatusBadGateway, "input_failed", "input text was delivered, but broker omitted a valid pane ID for pinned Enter; inspect session output before retrying", nil, totalBytes)
			return
		}
		if s.agentInputAfterBodyHook != nil {
			s.agentInputAfterBodyHook()
		}
		delay := s.agentInputEnterDelay
		if delay <= 0 {
			delay = agentInputEnterSettle
		}
		timer := time.NewTimer(delay)
		select {
		case <-timer.C:
		case <-r.Context().Done():
			timer.Stop()
			logStepOutcome("enter_canceled", totalBytes)
			writeStepError(http.StatusGatewayTimeout, "enter_canceled", "input text was delivered, but Enter was canceled before dispatch; inspect session output before retrying", nil, totalBytes)
			return
		}
		// Re-check protection and human-wins gate before submitting Enter so an
		// operator who typed, took over, or protected the session during the
		// settle window never has their draft submitted.
		meta2, ok2, lookupErr2 := s.sessionMetadata.lookup(realmName, serverLabel, sessionName, &a)
		if lookupErr2 != nil {
			logStepOutcome("metadata_unavailable", totalBytes)
			writeStepError(http.StatusServiceUnavailable, "session_metadata_unavailable", "input text was delivered, but session protection store became unavailable before Enter; inspect session output before retrying", nil, totalBytes)
			return
		}
		if ok2 && meta2.Protected {
			logStepOutcome("session_protected", totalBytes)
			writeStepError(http.StatusForbidden, "session_protected", "input text was delivered, but session was protected before Enter was sent; inspect session output before retrying", nil, totalBytes)
			return
		}
		if allowed, retryMs := s.checkAgentWriteAllowedKeys(actKeys...); !allowed {
			logStepOutcome("human_active", totalBytes)
			writeStepError(http.StatusConflict, "human_active", "input text was delivered, but operator became active before Enter was sent; inspect session output before retrying", map[string]any{
				"retry_after_ms": retryMs,
			}, totalBytes)
			return
		}
		enterResp, _, okEnter := sendStep([]byte{'\r'}, totalBytes, deliveredPaneID, false)
		if !okEnter {
			return
		}
		resp = enterResp
		totalBytes += enterResp.Bytes
		// Refresh lease timestamp after Enter completes (still guarded by epoch).
		s.agentActivity.recordAgentWriteIfUnchanged(actKeys, agentID, epoch)
	}

	frontLogf("component=frontdoor event=agent_input peer=%q agent=%q realm=%q server=%q session=%q bytes=%d outcome=ok", caller, cleanAgentID, realmName, serverLabel, sessionName, totalBytes)
	writeAgentJSON(w, http.StatusOK, map[string]any{
		"ok":           true,
		"bytes_sent":   totalBytes,
		"pane_command": resp.PaneCommand,
		"alternate_on": resp.Alternate,
	})
}

func (s *Server) agentUpdateSessionMetadata(w http.ResponseWriter, r *http.Request) {
	if !jsonContentType(r) {
		writeAgentError(w, http.StatusBadRequest, "invalid_request", "content-type must be application/json")
		return
	}
	if s.sessionMetadataErr != nil || s.sessionMetadata == nil {
		writeAgentError(w, http.StatusServiceUnavailable, "session_metadata_unavailable", "")
		return
	}
	realmName, serverLabel, sessionName := r.PathValue("realm"), r.PathValue("server"), r.PathValue("name")
	realmCfg, ok := s.findRealmConfig(realmName)
	if !ok || !s.agentRealmAllowed(r.Context(), realmCfg) {
		writeAgentError(w, http.StatusNotFound, "realm_not_found", "")
		return
	}
	var req struct {
		ExpectedSessionID string  `json:"expected_session_id,omitempty"`
		ExpectedRevision  *uint64 `json:"expected_revision,omitempty"`
		Role              *string `json:"role,omitempty"`
		Note              *string `json:"note,omitempty"`
		Protected         *bool   `json:"protected,omitempty"`
	}
	if err := decodeBoundedJSON(w, r, 8<<10, &req); err != nil {
		writeAgentError(w, http.StatusBadRequest, "invalid_request", "malformed JSON body")
		return
	}
	var auth *proto.Authority
	if target, status, code := s.resolveAgentSessionByIDOrName(r.Context(), realmName, serverLabel, sessionName, req.ExpectedSessionID); code == "" {
		a := target.session.Authority
		auth = &a
		sessionName = target.session.Name
	} else if req.ExpectedSessionID != "" {
		writeAgentError(w, status, code, "")
		return
	}
	// Agent API passes allowUnlock=false: agents may lock a session but may
	// never turn protected off.
	rec, err := s.sessionMetadata.put(realmName, serverLabel, sessionName, auth, req.ExpectedRevision, req.Role, req.Note, req.Protected, false)
	if err != nil {
		switch {
		case errors.Is(err, errSessionProtectedUnlockDenied):
			writeAgentError(w, http.StatusForbidden, "session_protected", "only the browser UI can unlock a protected session")
		case errors.Is(err, errSessionMetadataConflict):
			writeAgentJSON(w, http.StatusConflict, map[string]any{"error": "revision_conflict", "current": rec})
		case errors.Is(err, errSessionMetadataValidation):
			writeAgentError(w, http.StatusBadRequest, "invalid_request", "")
		case errors.Is(err, errSessionMetadataFull):
			writeAgentError(w, http.StatusInsufficientStorage, "store_full", "")
		default:
			writeAgentError(w, http.StatusServiceUnavailable, "session_metadata_unavailable", "")
		}
		return
	}
	if req.Protected != nil && *req.Protected {
		keys := s.activityKeysForSession(realmName, serverLabel, sessionName, auth)
		s.agentActivity.invalidateAgentBadges(keys...)
		s.agentActivity.waitSessionWritesSettled(keys...)
	}
	writeAgentJSON(w, http.StatusOK, rec)
}

func (s *Server) agentCreateSession(w http.ResponseWriter, r *http.Request) {
	if !jsonContentType(r) {
		writeAgentError(w, http.StatusBadRequest, "invalid_request", "content-type must be application/json")
		return
	}
	var req struct {
		Realm  string `json:"realm"`
		Server string `json:"server"`
		Name   string `json:"name"`
	}
	if err := decodeBoundedJSON(w, r, 4<<10, &req); err != nil {
		writeAgentError(w, http.StatusBadRequest, "invalid_request", "malformed JSON body")
		return
	}
	var realm config.Realm
	found := false
	for _, candidate := range s.cfg.Realms {
		if candidate.Name == req.Realm {
			realm, found = candidate, true
			break
		}
	}
	if !found || !s.agentRealmAllowed(r.Context(), realm) {
		writeAgentError(w, http.StatusNotFound, "realm_not_found", "")
		return
	}
	if req.Server == "" || req.Name == "" {
		writeAgentError(w, http.StatusBadRequest, "invalid_request", "realm, server, and name are required")
		return
	}
	code, createdID, _, _, err := requestRealmSession(realm, req.Server, req.Name, 0, 0)
	if err != nil {
		writeAgentError(w, http.StatusServiceUnavailable, "broker_unavailable", "")
		return
	}
	if code != "" {
		writeAgentError(w, createSessionStatus(code), code, "")
		return
	}
	frontLogf("component=frontdoor event=agent_create_session peer=%q realm=%q server=%q session=%q", agentCallerLabel(r), realm.Name, req.Server, req.Name)
	writeAgentJSON(w, http.StatusCreated, map[string]string{
		"realm":      realm.Name,
		"server":     req.Server,
		"name":       req.Name,
		"session_id": createdID,
	})
}

func (s *Server) agentListClipboard(w http.ResponseWriter, r *http.Request) {
	if s.snippetErr != nil || s.snippets == nil {
		writeAgentError(w, http.StatusServiceUnavailable, "clipboard_unavailable", "")
		return
	}
	writeAgentJSON(w, http.StatusOK, map[string]any{
		"version": snippetStoreVersion,
		"items":   s.snippets.list(),
	})
}

// agentGetClipboardText returns one item's exact text. The list omits text
// above 16 KiB, so this is how an agent reads a large item.
func (s *Server) agentGetClipboardText(w http.ResponseWriter, r *http.Request) {
	if s.snippetErr != nil || s.snippets == nil {
		writeAgentError(w, http.StatusServiceUnavailable, "clipboard_unavailable", "")
		return
	}
	switch err := s.serveSnippetText(w, r.PathValue("id")); {
	case err == nil:
	case errors.Is(err, errSnippetNotFound):
		writeAgentError(w, http.StatusNotFound, "clipboard_item_not_found", "")
	default:
		writeAgentError(w, http.StatusServiceUnavailable, "clipboard_unavailable", "")
	}
}

func (s *Server) agentCreateClipboard(w http.ResponseWriter, r *http.Request) {
	if !jsonContentType(r) {
		writeAgentError(w, http.StatusBadRequest, "invalid_request", "content-type must be application/json")
		return
	}
	if s.snippetErr != nil || s.snippets == nil {
		writeAgentError(w, http.StatusServiceUnavailable, "clipboard_unavailable", "")
		return
	}
	var req struct {
		Kind   string `json:"kind,omitempty"`
		Label  string `json:"label,omitempty"`
		Body   string `json:"body"`
		Pinned bool   `json:"pinned,omitempty"`
		Origin string `json:"origin,omitempty"`
	}
	if r.ContentLength > snippetSmallRequestBytes {
		s.extendImageTransferDeadlines(w, true, true)
	}
	if err := decodeBoundedJSON(w, r, snippetRequestMaxBytes, &req); err != nil {
		if errors.Is(err, errRequestTooLarge) {
			writeAgentError(w, http.StatusRequestEntityTooLarge, "request_too_large", "")
		} else {
			writeAgentError(w, http.StatusBadRequest, "invalid_request", "malformed JSON body")
		}
		return
	}
	kind := req.Kind
	if kind == "" {
		if req.Label != "" {
			kind = snippetKindSnippet
		} else {
			kind = snippetKindClip
		}
	}
	origin := strings.TrimSpace(req.Origin)
	if origin == "" {
		origin = "agent"
	}
	rec, err := s.snippets.create(kind, req.Label, req.Body, req.Pinned, origin)
	if err != nil {
		switch {
		case errors.Is(err, errSnippetTooLarge):
			writeAgentError(w, http.StatusRequestEntityTooLarge, "body_too_large", "")
		case errors.Is(err, errSnippetStoreFull):
			writeAgentError(w, http.StatusInsufficientStorage, "store_full", "")
		case errors.Is(err, errSnippetValidation):
			writeAgentError(w, http.StatusBadRequest, "invalid_request", "")
		default:
			writeAgentError(w, http.StatusServiceUnavailable, "clipboard_unavailable", "")
		}
		return
	}
	writeAgentJSON(w, http.StatusCreated, rec)
}

func (s *Server) activityKeysForSession(realm, server, name string, auth *proto.Authority) []string {
	keys := make([]string, 0, 3)
	if auth != nil && auth.Valid() {
		keys = append(keys, "inc:"+authorityKey(*auth))
		if auth.SessionID != "" {
			keys = append(keys, sessionMetadataKey(realm, server, auth.SessionID))
		}
	}
	if name != "" {
		keys = append(keys, sessionMetadataKey(realm, server, name))
	}
	return keys
}

func (s *Server) sessionActivityForSession(realm, server, name string, auth *proto.Authority) sessionActivityStatus {
	return s.sessionActivityForKeys(s.activityKeysForSession(realm, server, name, auth)...)
}

func (s *Server) sessionActivityForKeys(keys ...string) sessionActivityStatus {
	var merged sessionActivityStatus
	for _, key := range keys {
		st := s.agentActivity.statusKey(key)
		if merged.AgentActive == nil {
			merged.AgentActive = st.AgentActive
		}
		merged.HumanActive = merged.HumanActive || st.HumanActive
		merged.HumanPaused = merged.HumanPaused || st.HumanPaused
		if st.PausedUntil > merged.PausedUntil {
			merged.PausedUntil = st.PausedUntil
		}
	}
	return merged
}

func (s *Server) checkAgentWriteAllowedKeys(keys ...string) (bool, int64) {
	allowed := true
	var maxRetry int64
	for _, key := range keys {
		ok, retry := s.agentActivity.checkAgentWriteAllowedKey(key)
		if !ok {
			allowed = false
			if retry > maxRetry {
				maxRetry = retry
			}
		}
	}
	return allowed, maxRetry
}

var namedAgentKeys = map[string][]byte{
	"enter":     {'\r'},
	"return":    {'\r'},
	"tab":       {'\t'},
	"escape":    {0x1b},
	"esc":       {0x1b},
	"backspace": {0x7f},
	"space":     {' '},
	"up":        []byte("\x1b[A"),
	"down":      []byte("\x1b[B"),
	"right":     []byte("\x1b[C"),
	"left":      []byte("\x1b[D"),
	"home":      []byte("\x1b[H"),
	"end":       []byte("\x1b[F"),
	"pageup":    []byte("\x1b[5~"),
	"pagedown":  []byte("\x1b[6~"),
	"delete":    []byte("\x1b[3~"),
	"ctrl-a":    {0x01},
	"ctrl-b":    {0x02},
	"ctrl-c":    {0x03},
	"ctrl-d":    {0x04},
	"ctrl-e":    {0x05},
	"ctrl-k":    {0x0b},
	"ctrl-l":    {0x0c},
	"ctrl-r":    {0x12},
	"ctrl-u":    {0x15},
	"ctrl-w":    {0x17},
	"ctrl-z":    {0x1a},
}

func encodeAgentInputBytes(text string, keys []string, enter bool) ([]byte, error) {
	if !utf8.ValidString(text) {
		return nil, errors.New("text must be valid UTF-8")
	}
	if len(keys) > 64 {
		return nil, errors.New("too many keys")
	}
	var buf bytes.Buffer
	if text != "" {
		buf.WriteString(text)
	}
	for _, key := range keys {
		norm := strings.ToLower(strings.TrimSpace(key))
		seq, ok := namedAgentKeys[norm]
		if !ok {
			return nil, fmt.Errorf("unsupported key %q", key)
		}
		buf.Write(seq)
	}
	if enter {
		buf.WriteByte('\r')
	}
	if buf.Len() == 0 {
		return nil, errors.New("input must contain text, keys, or enter=true")
	}
	if buf.Len() > proto.MaxAgentInputBytes {
		return nil, fmt.Errorf("encoded input exceeds %d bytes", proto.MaxAgentInputBytes)
	}
	return buf.Bytes(), nil
}

func trimTrailingEmptyLines(lines []string) []string {
	end := len(lines)
	for end > 0 && strings.TrimSpace(lines[end-1]) == "" {
		end--
	}
	if end == 0 {
		return []string{}
	}
	out := make([]string, end)
	copy(out, lines[:end])
	return out
}

// stripANSIText strips CSI, OSC, DCS/APC/PM/SOS, and two-byte ESC sequences
// along with non-whitespace C0/C1 control characters, leaving clean plain text
// suitable for LLM consumption and wait matching.
func stripANSIText(in string) string {
	var out strings.Builder
	out.Grow(len(in))
	for i := 0; i < len(in); {
		if in[i] != 0x1b {
			c := in[i]
			if c >= 0x20 && c != 0x7f || c == '\n' || c == '\t' {
				out.WriteByte(c)
			}
			i++
			continue
		}
		i++
		if i >= len(in) {
			break
		}
		switch in[i] {
		case '[':
			i++
			for i < len(in) && (in[i] < 0x40 || in[i] > 0x7e) {
				i++
			}
			if i < len(in) {
				i++
			}
		case ']', 'P', 'X', '^', '_':
			i++
			for i < len(in) {
				if in[i] == 0x07 {
					i++
					break
				}
				if in[i] == 0x1b && i+1 < len(in) && in[i+1] == '\\' {
					i += 2
					break
				}
				i++
			}
		default:
			for i < len(in) && in[i] >= 0x20 && in[i] <= 0x2f {
				i++
			}
			if i < len(in) {
				i++
			}
		}
	}
	return strings.Map(func(r rune) rune {
		if r >= 0x80 && r <= 0x9f {
			return -1
		}
		return r
	}, strings.ToValidUTF8(out.String(), ""))
}
