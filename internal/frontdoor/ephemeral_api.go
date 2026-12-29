package frontdoor

import (
	"encoding/json"
	"fmt"
	"net/http"
	"sync"
	"time"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

type ephemeralShellView struct {
	Realm          string              `json:"realm"`
	Server         string              `json:"server"`
	Name           string              `json:"name"`
	SessionID      string              `json:"session_id"`
	Authority      proto.Authority     `json:"authority"`
	Width          int                 `json:"width,omitempty"`
	Height         int                 `json:"height,omitempty"`
	WorkspaceScope string              `json:"workspace_scope,omitempty"`
	Handle         string              `json:"handle,omitempty"`
	PanePath       string              `json:"pane_path,omitempty"`
	PanePathLossy  bool                `json:"pane_path_lossy,omitempty"`
	PaneCommand    string              `json:"pane_command,omitempty"`
	Busy           bool                `json:"busy,omitempty"`
	CreatedAt      int64                `json:"created_at,omitempty"`
	CanStageImages bool                 `json:"can_stage_images,omitempty"`
	SourceApplied  bool                 `json:"source_applied,omitempty"`
	Agent          *proto.AgentOccupant `json:"agent,omitempty"`
	Unified        *unifiedSessionView  `json:"unified,omitempty"`
	ExpiresAt      int64                `json:"expires_at,omitempty"`
}

func (s *Server) findRealm(name string) (config.Realm, bool) {
	for _, candidate := range s.cfg.Realms {
		if candidate.Name == name {
			return candidate, true
		}
	}
	return config.Realm{}, false
}

type ephemeralServerStatusView struct {
	Label              string `json:"label"`
	Status             string `json:"status"`
	MaxSessions        int    `json:"max_sessions,omitempty"`
	DetachedTTLSeconds int    `json:"detached_ttl_seconds,omitempty"`
}

type ephemeralRealmStatusView struct {
	Name        string                      `json:"name"`
	DisplayName string                      `json:"display_name,omitempty"`
	Status      string                      `json:"status"`
	Servers     []ephemeralServerStatusView `json:"servers"`
}

func (s *Server) listEphemeralShells(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.URL.RawQuery != "" {
		http.Error(w, "invalid ephemeral shell request", http.StatusBadRequest)
		return
	}
	operator := ""
	if id, ok := identity(r); ok {
		operator = id.operator
	}
	type realmResult struct {
		shells  []proto.EphemeralSessionInfo
		servers []proto.EphemeralServerStatus
		err     error
	}
	results := make([]realmResult, len(s.cfg.Realms))
	var wg sync.WaitGroup
	for i, realm := range s.cfg.Realms {
		wg.Add(1)
		go func(idx int, rl config.Realm) {
			defer wg.Done()
			shells, servers, err := requestRealmEphemeralList(rl)
			results[idx] = realmResult{shells: shells, servers: servers, err: err}
		}(i, realm)
	}
	wg.Wait()

	discoverOnly := r.Header.Get("X-Persea-Ephemeral-Discover") == "1"
	expires := int64(0)
	if !discoverOnly {
		expires = time.Now().Add(time.Duration(s.cfg.HandleTTLSeconds) * time.Second).UnixMilli()
	}
	imageUpload := s.cfg.ImageUploadMaxBytes > 0
	out := make([]ephemeralShellView, 0)
	realmViews := make([]ephemeralRealmStatusView, 0, len(s.cfg.Realms))
	for i, realm := range s.cfg.Realms {
		res := results[i]
		if res.err != nil {
			realmViews = append(realmViews, ephemeralRealmStatusView{
				Name:        realm.Name,
				DisplayName: realm.DisplayLabel(),
				Status:      "error",
				Servers:     []ephemeralServerStatusView{},
			})
			continue
		}
		serverViews := make([]ephemeralServerStatusView, 0, len(res.servers))
		for _, srv := range res.servers {
			if srv.Server == "" {
				continue
			}
			st := srv.Status
			if st == "" {
				st = "error"
			}
			serverViews = append(serverViews, ephemeralServerStatusView{
				Label:              srv.Server,
				Status:             st,
				MaxSessions:        srv.MaxSessions,
				DetachedTTLSeconds: srv.DetachedTTLSeconds,
			})
		}
		realmViews = append(realmViews, ephemeralRealmStatusView{
			Name:        realm.Name,
			DisplayName: realm.DisplayLabel(),
			Status:      "ok",
			Servers:     serverViews,
		})
		var liveAgents map[string]*proto.AgentOccupant
		if s.agentRegistry != nil && s.agentRegistryErr == nil && s.agentRealmAllowed(r.Context(), realm) {
			liveAgents = s.agentRegistry.liveOccupantsByAuthority(realm.Name, realm.BrokerUID)
		}
		for _, info := range res.shells {
			if !info.Authority.Valid() || info.Authority.Realm != realm.Name || info.Authority.UID != realm.BrokerUID {
				continue
			}
			hc := ""
			if !discoverOnly {
				var err error
				hc, err = s.handles.mint(info.Authority, operator, "control")
				if err != nil {
					continue
				}
			}
			out = append(out, ephemeralShellView{
				Realm:          realm.Name,
				Server:         info.Authority.Server,
				Name:           info.Name,
				SessionID:      info.Authority.SessionID,
				Authority:      info.Authority,
				Width:          info.Width,
				Height:         info.Height,
				WorkspaceScope: info.WorkspaceScope,
				Handle:         hc,
				PanePath:       info.PanePath,
				PanePathLossy:  info.PanePathLossy,
				PaneCommand:    info.PaneCommand,
				Busy:           info.Busy,
				CreatedAt:      info.CreatedAt,
				CanStageImages: imageUpload && info.CanStageImages,
				Agent:          liveAgents[authorityKey(info.Authority)],
				Unified:        bindUnifiedSession(info.Unified),
				ExpiresAt:      expires,
			})
		}
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"shells":       out,
		"realms":       realmViews,
		"image_upload": imageUpload,
	})
}

func (s *Server) createEphemeralShell(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var req struct {
		Realm             string `json:"realm"`
		Server            string `json:"server"`
		SourceBinding     string `json:"source_binding"`
		SourceAliasHandle string `json:"source_alias_handle"`
		SourceAgent       string `json:"source_agent"`
		Columns           int    `json:"columns"`
		Rows              int    `json:"rows"`
		WorkspaceScope    string `json:"workspace_scope"`
	}
	if decodeAliasRequest(r, &req) != nil {
		http.Error(w, "invalid ephemeral shell request", http.StatusBadRequest)
		return
	}
	realm, found := s.findRealm(req.Realm)
	if !found || req.Server == "" {
		http.Error(w, "invalid ephemeral shell request", http.StatusBadRequest)
		return
	}
	if (req.Columns != 0 || req.Rows != 0) &&
		(req.Columns < proto.EphemeralMinCols || req.Columns > proto.EphemeralMaxCols || req.Rows < proto.EphemeralMinRows || req.Rows > proto.EphemeralMaxRows) {
		http.Error(w, "invalid ephemeral shell geometry", http.StatusBadRequest)
		return
	}
	if !proto.ValidEphemeralWorkspaceScope(req.WorkspaceScope) {
		http.Error(w, "invalid ephemeral workspace scope", http.StatusBadRequest)
		return
	}
	operator := ""
	if id, ok := identity(r); ok {
		operator = id.operator
	}
	var sourceAuth *proto.Authority
	if req.SourceBinding != "" && sourceBindingRE.MatchString(req.SourceBinding) {
		if resolved, err := s.bindings.resolve(operator, req.SourceBinding); err == nil &&
			resolved.Realm == realm.Name && resolved.Server == req.Server && resolved.UID == realm.BrokerUID {
			authCopy := resolved
			sourceAuth = &authCopy
		}
	} else if req.SourceAliasHandle != "" {
		if resolved, err := s.handles.resolve(req.SourceAliasHandle, operator, "alias"); err == nil &&
			resolved.Realm == realm.Name && resolved.Server == req.Server && resolved.UID == realm.BrokerUID {
			authCopy := resolved
			sourceAuth = &authCopy
		}
	} else if req.SourceAgent != "" && proto.ValidAgentHandle(req.SourceAgent) &&
		s.agentRegistry != nil && s.agentRegistryErr == nil && s.agentRealmAllowed(r.Context(), realm) {
		if resolved, ok := s.agentRegistry.liveAuthorityForHandle(req.SourceAgent, realm.Name, req.Server, realm.BrokerUID); ok {
			authCopy := resolved
			sourceAuth = &authCopy
		}
	}
	info, code, err := requestRealmEphemeralCreate(realm, req.Server, sourceAuth, req.Columns, req.Rows, req.WorkspaceScope)
	if err != nil {
		logRequestIngress(r, "ephemeral_create_unreachable")
		writeEphemeralError(w, http.StatusServiceUnavailable, "broker_unavailable", "")
		return
	}
	if code != "" {
		writeEphemeralError(w, createSessionStatus(code), code, "")
		return
	}
	if info == nil || !info.Authority.Valid() || info.Authority.Realm != realm.Name || info.Authority.Server != req.Server || info.Authority.UID != realm.BrokerUID {
		writeEphemeralError(w, http.StatusBadGateway, "create_failed", "")
		return
	}
	hc, err := s.handles.mint(info.Authority, operator, "control")
	if err != nil {
		writeEphemeralError(w, http.StatusInternalServerError, "handle_failed", "")
		return
	}
	expires := time.Now().Add(time.Duration(s.cfg.HandleTTLSeconds) * time.Second).UnixMilli()
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	_ = json.NewEncoder(w).Encode(ephemeralShellView{
		Realm:          realm.Name,
		Server:         info.Authority.Server,
		Name:           info.Name,
		SessionID:      info.Authority.SessionID,
		Authority:      info.Authority,
		Width:          info.Width,
		Height:         info.Height,
		WorkspaceScope: info.WorkspaceScope,
		Handle:         hc,
		PanePath:       info.PanePath,
		PanePathLossy:  info.PanePathLossy,
		PaneCommand:    info.PaneCommand,
		Busy:           info.Busy,
		CreatedAt:      info.CreatedAt,
		CanStageImages: s.cfg.ImageUploadMaxBytes > 0 && info.CanStageImages,
		SourceApplied:  info.SourceApplied,
		Unified:        bindUnifiedSession(info.Unified),
		ExpiresAt:      expires,
	})
}

func (s *Server) scrapEphemeralShell(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var req struct {
		Realm     string          `json:"realm"`
		Server    string          `json:"server"`
		Authority proto.Authority `json:"authority"`
		Force     bool            `json:"force"`
	}
	if decodeAliasRequest(r, &req) != nil {
		http.Error(w, "invalid ephemeral scrap request", http.StatusBadRequest)
		return
	}
	realm, found := s.findRealm(req.Realm)
	if !found || req.Server == "" || !req.Authority.Valid() ||
		req.Authority.Realm != realm.Name || req.Authority.Server != req.Server || req.Authority.UID != realm.BrokerUID {
		http.Error(w, "invalid ephemeral scrap request", http.StatusBadRequest)
		return
	}
	code, cmd, err := requestRealmEphemeralScrap(realm, req.Authority, req.Force)
	if err != nil {
		logRequestIngress(r, "ephemeral_scrap_unreachable")
		writeEphemeralError(w, http.StatusServiceUnavailable, "broker_unavailable", "")
		return
	}
	if code == "" {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_ = json.NewEncoder(w).Encode(map[string]any{"scrapped": true})
		return
	}
	switch code {
	case "session_gone":
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_ = json.NewEncoder(w).Encode(map[string]any{"scrapped": true, "already_gone": true})
	case "command_running":
		writeEphemeralError(w, http.StatusConflict, "command_running", cmd)
	case "not_permitted", "not_ephemeral":
		writeEphemeralError(w, http.StatusForbidden, code, "")
	default:
		writeEphemeralError(w, http.StatusBadGateway, code, "")
	}
}

func (s *Server) promoteEphemeralShell(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var req struct {
		Realm     string          `json:"realm"`
		Server    string          `json:"server"`
		Authority proto.Authority `json:"authority"`
		Name      string          `json:"name"`
	}
	if decodeAliasRequest(r, &req) != nil {
		http.Error(w, "invalid ephemeral promote request", http.StatusBadRequest)
		return
	}
	realm, found := s.findRealm(req.Realm)
	if !found || req.Server == "" || req.Name == "" || !req.Authority.Valid() ||
		req.Authority.Realm != realm.Name || req.Authority.Server != req.Server || req.Authority.UID != realm.BrokerUID {
		http.Error(w, "invalid ephemeral promote request", http.StatusBadRequest)
		return
	}
	promotedName, sessionID, code, err := requestRealmEphemeralPromote(realm, req.Authority, req.Name)
	if err != nil {
		logRequestIngress(r, "ephemeral_promote_unreachable")
		writeEphemeralError(w, http.StatusServiceUnavailable, "broker_unavailable", "")
		return
	}
	if code != "" {
		status := createSessionStatus(code)
		switch code {
		case "not_ephemeral":
			status = http.StatusForbidden
		case "session_gone":
			status = http.StatusGone
		}
		writeEphemeralError(w, status, code, "")
		return
	}
	s.keepSessionName(req.Authority, promotedName)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"realm":      realm.Name,
		"server":     req.Server,
		"name":       promotedName,
		"session_id": sessionID,
		"authority":  req.Authority,
	})
}

func (s *Server) setEphemeralShellScope(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var req struct {
		Realm          string          `json:"realm"`
		Server         string          `json:"server"`
		Authority      proto.Authority `json:"authority"`
		WorkspaceScope string          `json:"workspace_scope"`
	}
	if decodeAliasRequest(r, &req) != nil {
		http.Error(w, "invalid ephemeral scope request", http.StatusBadRequest)
		return
	}
	realm, found := s.findRealm(req.Realm)
	if !found || req.Server == "" || req.WorkspaceScope == "" || !proto.ValidEphemeralWorkspaceScope(req.WorkspaceScope) ||
		!req.Authority.Valid() || req.Authority.Realm != realm.Name || req.Authority.Server != req.Server || req.Authority.UID != realm.BrokerUID {
		http.Error(w, "invalid ephemeral scope request", http.StatusBadRequest)
		return
	}
	sessionID, scope, code, err := requestRealmEphemeralSetScope(realm, req.Authority, req.WorkspaceScope)
	if err != nil {
		logRequestIngress(r, "ephemeral_set_scope_unreachable")
		writeEphemeralError(w, http.StatusServiceUnavailable, "broker_unavailable", "")
		return
	}
	if code != "" {
		status := http.StatusBadGateway
		switch code {
		case "not_permitted", "not_ephemeral":
			status = http.StatusForbidden
		case "session_gone":
			status = http.StatusGone
		case "invalid_scope":
			status = http.StatusBadRequest
		}
		writeEphemeralError(w, status, code, "")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"realm":           realm.Name,
		"server":          req.Server,
		"session_id":      sessionID,
		"workspace_scope": scope,
	})
}

func writeEphemeralError(w http.ResponseWriter, status int, code, command string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	body := map[string]string{"code": code}
	if command != "" {
		body["command"] = command
	}
	_ = json.NewEncoder(w).Encode(body)
}

func requestRealmEphemeralList(realm config.Realm) ([]proto.EphemeralSessionInfo, []proto.EphemeralServerStatus, error) {
	c, err := dial(realm.Socket, realm.BrokerUID)
	if err != nil {
		return nil, nil, err
	}
	defer c.Close()
	if err = hello(c); err != nil {
		return nil, nil, err
	}
	if err = writeControl(c, proto.Control{Type: proto.ControlEphemeralList}); err != nil {
		return nil, nil, err
	}
	f, err := readControlFrame(c)
	if err != nil {
		return nil, nil, err
	}
	if f.Type != proto.FrameControl {
		return nil, nil, fmt.Errorf("invalid ephemeral list response")
	}
	m, err := proto.DecodeControl(f.Payload)
	if err != nil {
		return nil, nil, err
	}
	if m.Type != proto.ControlEphemeralListOk {
		return nil, nil, fmt.Errorf("unexpected ephemeral list response %q", m.Type)
	}
	return m.EphemeralSessions, m.EphemeralServers, nil
}

func requestRealmEphemeralCreate(realm config.Realm, server string, sourceAuth *proto.Authority, cols, rows int, workspaceScope string) (*proto.EphemeralSessionInfo, string, error) {
	c, err := dial(realm.Socket, realm.BrokerUID)
	if err != nil {
		return nil, "", err
	}
	defer c.Close()
	if err = hello(c); err != nil {
		return nil, "", err
	}
	if err = writeControl(c, proto.Control{
		Type:            proto.ControlEphemeralCreate,
		ServerLabel:     server,
		SourceAuthority: sourceAuth,
		Cols:            cols,
		Rows:            rows,
		WorkspaceScope:  workspaceScope,
	}); err != nil {
		return nil, "", err
	}
	f, err := readControlFrame(c)
	if err != nil {
		return nil, "", err
	}
	if f.Type != proto.FrameControl {
		return nil, "", fmt.Errorf("invalid ephemeral create response")
	}
	m, err := proto.DecodeControl(f.Payload)
	if err != nil {
		return nil, "", err
	}
	switch m.Type {
	case proto.ControlEphemeralCreateOk:
		return m.Ephemeral, "", nil
	case proto.ControlEphemeralCreateRefused:
		if m.Code == "" {
			return nil, "", fmt.Errorf("refusal without a code")
		}
		return nil, m.Code, nil
	default:
		return nil, "", fmt.Errorf("unexpected ephemeral create response %q", m.Type)
	}
}

func requestRealmEphemeralScrap(realm config.Realm, authority proto.Authority, force bool) (string, string, error) {
	c, err := dial(realm.Socket, realm.BrokerUID)
	if err != nil {
		return "", "", err
	}
	defer c.Close()
	if err = hello(c); err != nil {
		return "", "", err
	}
	authCopy := authority
	if err = writeControl(c, proto.Control{
		Type:      proto.ControlEphemeralScrap,
		Authority: &authCopy,
		Force:     force,
	}); err != nil {
		return "", "", err
	}
	f, err := readControlFrame(c)
	if err != nil {
		return "", "", err
	}
	if f.Type != proto.FrameControl {
		return "", "", fmt.Errorf("invalid ephemeral scrap response")
	}
	m, err := proto.DecodeControl(f.Payload)
	if err != nil {
		return "", "", err
	}
	switch m.Type {
	case proto.ControlEphemeralScrapOk:
		return "", "", nil
	case proto.ControlEphemeralScrapRefused:
		if m.Code == "" {
			return "", "", fmt.Errorf("refusal without a code")
		}
		return m.Code, m.PaneCommand, nil
	default:
		return "", "", fmt.Errorf("unexpected ephemeral scrap response %q", m.Type)
	}
}

func requestRealmEphemeralPromote(realm config.Realm, authority proto.Authority, name string) (string, string, string, error) {
	c, err := dial(realm.Socket, realm.BrokerUID)
	if err != nil {
		return "", "", "", err
	}
	defer c.Close()
	if err = hello(c); err != nil {
		return "", "", "", err
	}
	authCopy := authority
	if err = writeControl(c, proto.Control{
		Type:      proto.ControlEphemeralPromote,
		Authority: &authCopy,
		Name:      name,
	}); err != nil {
		return "", "", "", err
	}
	f, err := readControlFrame(c)
	if err != nil {
		return "", "", "", err
	}
	if f.Type != proto.FrameControl {
		return "", "", "", fmt.Errorf("invalid ephemeral promote response")
	}
	m, err := proto.DecodeControl(f.Payload)
	if err != nil {
		return "", "", "", err
	}
	switch m.Type {
	case proto.ControlEphemeralPromoteOk:
		return m.Name, m.SessionID, "", nil
	case proto.ControlEphemeralPromoteRefused:
		if m.Code == "" {
			return "", "", "", fmt.Errorf("refusal without a code")
		}
		return "", "", m.Code, nil
	default:
		return "", "", "", fmt.Errorf("unexpected ephemeral promote response %q", m.Type)
	}
}

func requestRealmEphemeralSetScope(realm config.Realm, authority proto.Authority, workspaceScope string) (string, string, string, error) {
	c, err := dial(realm.Socket, realm.BrokerUID)
	if err != nil {
		return "", "", "", err
	}
	defer c.Close()
	if err = hello(c); err != nil {
		return "", "", "", err
	}
	authCopy := authority
	if err = writeControl(c, proto.Control{
		Type:           proto.ControlEphemeralSetScope,
		Authority:      &authCopy,
		WorkspaceScope: workspaceScope,
	}); err != nil {
		return "", "", "", err
	}
	f, err := readControlFrame(c)
	if err != nil {
		return "", "", "", err
	}
	if f.Type != proto.FrameControl {
		return "", "", "", fmt.Errorf("invalid ephemeral set_scope response")
	}
	m, err := proto.DecodeControl(f.Payload)
	if err != nil {
		return "", "", "", err
	}
	switch m.Type {
	case proto.ControlEphemeralSetScopeOk:
		return m.SessionID, m.WorkspaceScope, "", nil
	case proto.ControlEphemeralSetScopeRefused:
		if m.Code == "" {
			return "", "", "", fmt.Errorf("refusal without a code")
		}
		return "", "", m.Code, nil
	default:
		return "", "", "", fmt.Errorf("unexpected ephemeral set_scope response %q", m.Type)
	}
}
