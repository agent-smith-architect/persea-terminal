package frontdoor

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

func ephemeralTestAuthority(realm, server, sessionID string) proto.Authority {
	return proto.Authority{
		Realm:          realm,
		Server:         server,
		UID:            uint32(os.Getuid()),
		SelectorKind:   "socket_name",
		SelectorValue:  "default",
		BootID:         "boot-ephem-test",
		ServerPID:      1234,
		ServerStart:    5678,
		SessionID:      sessionID,
		SessionCreated: 1700000000,
	}
}

func TestEphemeralShellAPICreateListScrapAndPromote(t *testing.T) {
	var seen []proto.Control
	ephemAuth := ephemeralTestAuthority("r", "s", "$9")
	sourceAuth := ephemeralTestAuthority("r", "s", "$1")

	socket, drain := stubCreateBroker(t, func(ctrl proto.Control) proto.Control {
		seen = append(seen, ctrl)
		switch ctrl.Type {
		case proto.ControlEphemeralCreate:
			return proto.Control{
				Type: proto.ControlEphemeralCreateOk,
				Ephemeral: &proto.EphemeralSessionInfo{
					Authority:      ephemAuth,
					Name:           "persea-ephem-0123456789abcdef",
					Width:          ctrl.Cols,
					Height:         ctrl.Rows,
					WorkspaceScope: ctrl.WorkspaceScope,
					PanePath:       "/srv/project",
					PaneCommand:    "bash",
					CanStageImages: true,
					Unified:        &proto.UnifiedSessionState{State: proto.UnifiedSessionOpen, Origin: proto.UnifiedOriginBirth},
				},
			}
		case proto.ControlEphemeralList:
			return proto.Control{
				Type: proto.ControlEphemeralListOk,
				EphemeralServers: []proto.EphemeralServerStatus{
					{Server: "s", Status: "ok", MaxSessions: 4, DetachedTTLSeconds: 0},
				},
				EphemeralSessions: []proto.EphemeralSessionInfo{{
					Authority:   ephemAuth,
					Name:        "persea-ephem-0123456789abcdef",
					PanePath:    "/srv/project",
					PaneCommand: "python3",
					Busy:        true,
					Unified:     &proto.UnifiedSessionState{State: proto.UnifiedSessionOpen, Origin: proto.UnifiedOriginBirth},
				}},
			}
		case proto.ControlEphemeralScrap:
			if !ctrl.Force {
				return proto.Control{Type: proto.ControlEphemeralScrapRefused, Code: "command_running", PaneCommand: "python3"}
			}
			return proto.Control{Type: proto.ControlEphemeralScrapOk, SessionID: ephemAuth.SessionID}
		case proto.ControlEphemeralPromote:
			if ctrl.Name == "taken" {
				return proto.Control{Type: proto.ControlEphemeralPromoteRefused, Code: "name_taken"}
			}
			return proto.Control{Type: proto.ControlEphemeralPromoteOk, ServerLabel: "s", Name: ctrl.Name, SessionID: ephemAuth.SessionID, Authority: ctrl.Authority}
		case proto.ControlEphemeralSetScope:
			return proto.Control{Type: proto.ControlEphemeralSetScopeOk, ServerLabel: "s", SessionID: ephemAuth.SessionID, WorkspaceScope: ctrl.WorkspaceScope}
		default:
			return proto.Control{Type: "error", Code: "unexpected"}
		}
	})

	brokenSocket := filepath.Join(t.TempDir(), "missing.sock")
	cfg := config.Front{
		Realms: []config.Realm{
			{Name: "r", DisplayName: "Primary realm", Socket: socket, BrokerUID: uint32(os.Getuid()), BrokerUIDConfigured: true},
			{Name: "down", Socket: brokenSocket, BrokerUID: uint32(os.Getuid()), BrokerUIDConfigured: true},
		},
		HandleTTLSeconds:    60,
		HandleCapacity:      16,
		ImageUploadMaxBytes: 1024,
	}
	srv := newServer(cfg, ".", "127.0.0.1:8080")
	// Bind an existing active pane source token to prove server-side SourceAuthority resolution.
	sourceToken := "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
	release, err := srv.bindings.bind("", sourceToken, sourceAuth)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	h := srv.handler()

	// 1. POST /api/ephemeral-shells resolves source_binding server-side, forwards geometry/scope, and returns minted handle.
	wsScope := "ws:0123456789abcdef0123456789abcdef"
	req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8080/api/ephemeral-shells", bytes.NewBufferString(`{"realm":"r","server":"s","source_binding":"`+sourceToken+`","columns":136,"rows":40,"workspace_scope":"`+wsScope+`"}`))
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != http.StatusCreated {
		t.Fatalf("create status=%d body=%q", w.Code, w.Body.String())
	}
	var created ephemeralShellView
	if err := json.Unmarshal(w.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	if created.Handle == "" || created.PanePath != "/srv/project" || !created.CanStageImages || created.Width != 136 || created.Height != 40 || created.WorkspaceScope != wsScope {
		t.Fatalf("unexpected created payload: %+v", created)
	}
	_ = drain()
	if len(seen) < 1 || seen[0].SourceAuthority == nil || seen[0].SourceAuthority.SessionID != "$1" || seen[0].Cols != 136 || seen[0].Rows != 40 || seen[0].WorkspaceScope != wsScope {
		t.Fatalf("expected server-resolved SourceAuthority $1 + 136x40 + scope, got %+v", seen)
	}

	// Out-of-range geometry or malformed workspace_scope must fail closed with 400.
	badGeomReq := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8080/api/ephemeral-shells", bytes.NewBufferString(`{"realm":"r","server":"s","columns":50,"rows":40}`))
	bgw := httptest.NewRecorder()
	h.ServeHTTP(bgw, badGeomReq)
	if bgw.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for out-of-range columns, got %d body=%q", bgw.Code, bgw.Body.String())
	}
	badScopeReq := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8080/api/ephemeral-shells", bytes.NewBufferString(`{"realm":"r","server":"s","workspace_scope":"ws:nothex"}`))
	bsw := httptest.NewRecorder()
	h.ServeHTTP(bsw, badScopeReq)
	if bsw.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid workspace_scope, got %d body=%q", bsw.Code, bsw.Body.String())
	}

	// Unknown field source_handle must be rejected cleanly by strict JSON decoding.
	badFieldReq := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8080/api/ephemeral-shells", bytes.NewBufferString(`{"realm":"r","server":"s","source_handle":"anything"}`))
	bw := httptest.NewRecorder()
	h.ServeHTTP(bw, badFieldReq)
	if bw.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for removed source_handle field, got %d body=%q", bw.Code, bw.Body.String())
	}

	// 2a. GET /api/ephemeral-shells with X-Persea-Ephemeral-Discover: 1 lists shells and
	// server bounds WITHOUT minting handles into the handle store.
	handlesBeforeDiscover := len(srv.handles.entries)
	discReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8080/api/ephemeral-shells", nil)
	discReq.Header.Set("X-Persea-Ephemeral-Discover", "1")
	dw := httptest.NewRecorder()
	h.ServeHTTP(dw, discReq)
	_ = drain()
	if dw.Code != http.StatusOK {
		t.Fatalf("discover status=%d body=%q", dw.Code, dw.Body.String())
	}
	if len(srv.handles.entries) != handlesBeforeDiscover {
		t.Fatalf("discovery mode must not mint handles (before=%d after=%d)", handlesBeforeDiscover, len(srv.handles.entries))
	}
	var discovered struct {
		Shells []ephemeralShellView       `json:"shells"`
		Realms []ephemeralRealmStatusView `json:"realms"`
	}
	if err := json.Unmarshal(dw.Body.Bytes(), &discovered); err != nil {
		t.Fatal(err)
	}
	if len(discovered.Shells) != 1 || discovered.Shells[0].Handle != "" || discovered.Shells[0].ExpiresAt != 0 {
		t.Fatalf("discovery response must omit handle and expires_at: %+v", discovered.Shells)
	}
	if len(discovered.Realms) != 2 || len(discovered.Realms[0].Servers) != 1 || discovered.Realms[0].Servers[0].MaxSessions != 4 {
		t.Fatalf("discovery response must carry server max_sessions: %+v", discovered.Realms)
	}

	// 2b. GET /api/ephemeral-shells lists shells, mints fresh handles, AND truthfully reports
	// per-realm health (including error for unreachable realm "down").
	listReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8080/api/ephemeral-shells", nil)
	lw := httptest.NewRecorder()
	h.ServeHTTP(lw, listReq)
	_ = drain()
	if lw.Code != http.StatusOK {
		t.Fatalf("list status=%d body=%q", lw.Code, lw.Body.String())
	}
	var listed struct {
		Shells []ephemeralShellView       `json:"shells"`
		Realms []ephemeralRealmStatusView `json:"realms"`
	}
	if err := json.Unmarshal(lw.Body.Bytes(), &listed); err != nil {
		t.Fatal(err)
	}
	if len(listed.Shells) != 1 || !listed.Shells[0].Busy || listed.Shells[0].PaneCommand != "python3" || listed.Shells[0].Handle == "" {
		t.Fatalf("unexpected listed payload: %+v", listed)
	}
	if len(listed.Realms) != 2 || listed.Realms[0].Name != "r" || listed.Realms[0].DisplayName != "Primary realm" || listed.Realms[0].Status != "ok" || len(listed.Realms[0].Servers) != 1 || listed.Realms[0].Servers[0].Status != "ok" {
		t.Fatalf("unexpected healthy realm status: %+v", listed.Realms)
	}
	if listed.Realms[1].Name != "down" || listed.Realms[1].DisplayName != "down" || listed.Realms[1].Status != "error" {
		t.Fatalf("expected down realm to report status=error, got %+v", listed.Realms[1])
	}

	// 3. DELETE without force returns 409 command_running with command name.
	scrapBody, _ := json.Marshal(map[string]any{"realm": "r", "server": "s", "authority": ephemAuth, "force": false})
	sw1 := httptest.NewRecorder()
	h.ServeHTTP(sw1, httptest.NewRequest(http.MethodDelete, "http://127.0.0.1:8080/api/ephemeral-shells", bytes.NewReader(scrapBody)))
	_ = drain()
	if sw1.Code != http.StatusConflict {
		t.Fatalf("busy scrap status=%d body=%q", sw1.Code, sw1.Body.String())
	}
	var busyErr map[string]string
	_ = json.Unmarshal(sw1.Body.Bytes(), &busyErr)
	if busyErr["code"] != "command_running" || busyErr["command"] != "python3" {
		t.Fatalf("unexpected busy scrap body: %+v", busyErr)
	}

	// 4. DELETE with force returns 200 scrapped.
	scrapForceBody, _ := json.Marshal(map[string]any{"realm": "r", "server": "s", "authority": ephemAuth, "force": true})
	sw2 := httptest.NewRecorder()
	h.ServeHTTP(sw2, httptest.NewRequest(http.MethodDelete, "http://127.0.0.1:8080/api/ephemeral-shells", bytes.NewReader(scrapForceBody)))
	_ = drain()
	if sw2.Code != http.StatusOK {
		t.Fatalf("force scrap status=%d body=%q", sw2.Code, sw2.Body.String())
	}

	// 5. Cross-realm and UID mismatch must fail closed with 400 before dialing any broker.
	crossRealmBody, _ := json.Marshal(map[string]any{"realm": "down", "server": "s", "authority": ephemAuth, "force": true})
	cw := httptest.NewRecorder()
	h.ServeHTTP(cw, httptest.NewRequest(http.MethodDelete, "http://127.0.0.1:8080/api/ephemeral-shells", bytes.NewReader(crossRealmBody)))
	if cw.Code != http.StatusBadRequest {
		t.Fatalf("cross-realm scrap must return 400, got %d body=%q", cw.Code, cw.Body.String())
	}
	wrongUIDAuth := ephemAuth
	wrongUIDAuth.UID = ephemAuth.UID + 1
	wrongUIDBody, _ := json.Marshal(map[string]any{"realm": "r", "server": "s", "authority": wrongUIDAuth, "name": "kept"})
	uw := httptest.NewRecorder()
	h.ServeHTTP(uw, httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8080/api/ephemeral-shells/promote", bytes.NewReader(wrongUIDBody)))
	if uw.Code != http.StatusBadRequest {
		t.Fatalf("UID mismatch promote must return 400, got %d body=%q", uw.Code, uw.Body.String())
	}

	// 6. POST /api/ephemeral-shells/promote handles collision (409) and success (200).
	dupBody, _ := json.Marshal(map[string]any{"realm": "r", "server": "s", "authority": ephemAuth, "name": "taken"})
	pw1 := httptest.NewRecorder()
	h.ServeHTTP(pw1, httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8080/api/ephemeral-shells/promote", bytes.NewReader(dupBody)))
	_ = drain()
	if pw1.Code != http.StatusConflict {
		t.Fatalf("duplicate promote status=%d body=%q", pw1.Code, pw1.Body.String())
	}
	okBody, _ := json.Marshal(map[string]any{"realm": "r", "server": "s", "authority": ephemAuth, "name": "kept-session"})
	pw2 := httptest.NewRecorder()
	h.ServeHTTP(pw2, httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8080/api/ephemeral-shells/promote", bytes.NewReader(okBody)))
	_ = drain()
	if pw2.Code != http.StatusOK {
		t.Fatalf("promote status=%d body=%q", pw2.Code, pw2.Body.String())
	}

	// 7. POST /api/ephemeral-shells/scope updates workspace scope and rejects invalid scopes with 400.
	badSetScopeBody, _ := json.Marshal(map[string]any{"realm": "r", "server": "s", "authority": ephemAuth, "workspace_scope": "bad scope"})
	bssw := httptest.NewRecorder()
	h.ServeHTTP(bssw, httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8080/api/ephemeral-shells/scope", bytes.NewReader(badSetScopeBody)))
	if bssw.Code != http.StatusBadRequest {
		t.Fatalf("invalid set-scope must return 400, got %d body=%q", bssw.Code, bssw.Body.String())
	}
	okSetScopeBody, _ := json.Marshal(map[string]any{"realm": "r", "server": "s", "authority": ephemAuth, "workspace_scope": "standalone"})
	ssw := httptest.NewRecorder()
	h.ServeHTTP(ssw, httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8080/api/ephemeral-shells/scope", bytes.NewReader(okSetScopeBody)))
	_ = drain()
	if ssw.Code != http.StatusOK {
		t.Fatalf("set-scope status=%d body=%q", ssw.Code, ssw.Body.String())
	}
}

func TestEphemeralShellAPIMutatingRoutesEnforceCSRFUnderIngress(t *testing.T) {
	cfg := config.Front{
		Ingress: config.Ingress{
			SocketPath:        filepath.Join(t.TempDir(), "ingress.sock"),
			PeerUID:           uint32(os.Getuid()),
			PeerUIDConfigured: true,
			CanonicalHost:     "terminal.example.ts.net",
			OperatorLogin:     "operator@example.com",
			MaxConnections:    16,
		},
		Realms: []config.Realm{
			{Name: "r", Socket: filepath.Join(t.TempDir(), "r.sock"), BrokerUID: uint32(os.Getuid()), BrokerUIDConfigured: true},
		},
		HandleTTLSeconds: 60,
		HandleCapacity:   16,
	}
	srv := newServer(cfg, ".", "terminal.example.ts.net")
	h := srv.handler()

	ephemAuth := ephemeralTestAuthority("r", "s", "$9")
	cases := []struct {
		method string
		path   string
		body   any
	}{
		{http.MethodPost, "/api/ephemeral-shells", map[string]any{"realm": "r", "server": "s"}},
		{http.MethodDelete, "/api/ephemeral-shells", map[string]any{"realm": "r", "server": "s", "authority": ephemAuth}},
		{http.MethodPost, "/api/ephemeral-shells/promote", map[string]any{"realm": "r", "server": "s", "authority": ephemAuth, "name": "kept"}},
		{http.MethodPost, "/api/ephemeral-shells/scope", map[string]any{"realm": "r", "server": "s", "authority": ephemAuth, "workspace_scope": "standalone"}},
	}
	for _, tc := range cases {
		raw, _ := json.Marshal(tc.body)
		req := httptest.NewRequest(tc.method, "https://terminal.example.ts.net"+tc.path, bytes.NewReader(raw))
		req.Header.Set("X-Forwarded-Proto", "https")
		req.Header.Set("X-Forwarded-Host", "terminal.example.ts.net")
		req.Header.Set("Tailscale-User-Login", "operator@example.com")
		req.Header.Set("Origin", "https://terminal.example.ts.net")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != http.StatusForbidden {
			t.Fatalf("%s %s without CSRF token must return 403, got %d body=%q", tc.method, tc.path, w.Code, w.Body.String())
		}
	}
}

func TestEphemeralDocumentMetaTag(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte(`<!doctype html><html><head><meta name="persea-style-nonce" content="__PERSEA_STYLE_NONCE__"></head><body></body></html>`), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg := config.Front{
		Realms: []config.Realm{
			{Name: "r", Socket: filepath.Join(t.TempDir(), "r.sock"), BrokerUID: uint32(os.Getuid()), BrokerUIDConfigured: true},
		},
		HandleTTLSeconds: 60,
		HandleCapacity:   16,
	}
	srv := newServer(cfg, dir, "127.0.0.1:8080")
	w := httptest.NewRecorder()
	srv.handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8080/terminal?engine=unified-dev", nil))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `<meta name="persea-ephemeral-api" content="1">`) {
		t.Fatalf("expected persea-ephemeral-api meta tag, status=%d body=%q", w.Code, w.Body.String())
	}
}

func TestEphemeralCreateSourceAliasHandleAndSourceAgentAndListAgent(t *testing.T) {
	uid := uint32(os.Getuid())
	ephemAuth := ephemeralTestAuthority("r", "s", "$9")
	srcSessAuth := ephemeralTestAuthority("r", "s", "$3")
	agentSessAuth := ephemeralTestAuthority("r", "s", "$5")
	var seen []proto.Control
	sock, drain := stubCreateBroker(t, func(ctrl proto.Control) proto.Control {
		seen = append(seen, ctrl)
		switch ctrl.Type {
		case proto.ControlEphemeralCreate:
			return proto.Control{
				Type: proto.ControlEphemeralCreateOk,
				Ephemeral: &proto.EphemeralSessionInfo{
					Authority:     ephemAuth,
					Name:          "persea-ephem-0123456789abcdef",
					PanePath:      "/srv/project",
					PaneCommand:   "bash",
					SourceApplied: ctrl.SourceAuthority != nil,
					Unified:       &proto.UnifiedSessionState{State: proto.UnifiedSessionOpen, Origin: proto.UnifiedOriginBirth},
				},
			}
		case proto.ControlEphemeralList:
			return proto.Control{
				Type: proto.ControlEphemeralListOk,
				EphemeralServers: []proto.EphemeralServerStatus{
					{Server: "s", Status: "ok", MaxSessions: 12, DetachedTTLSeconds: 0},
				},
				EphemeralSessions: []proto.EphemeralSessionInfo{{
					Authority:   ephemAuth,
					Name:        "persea-ephem-0123456789abcdef",
					PanePath:    "/srv/project",
					PaneCommand: "claude",
					Busy:        true,
					Unified:     &proto.UnifiedSessionState{State: proto.UnifiedSessionOpen, Origin: proto.UnifiedOriginBirth},
				}},
			}
		default:
			return proto.Control{Type: "error", Code: "unexpected"}
		}
	})

	stateDir := filepath.Join(t.TempDir(), "state")
	if err := os.Mkdir(stateDir, 0o700); err != nil {
		t.Fatal(err)
	}
	aliasPath := filepath.Join(stateDir, "aliases.json")
	cfg := config.Front{
		Realms: []config.Realm{
			{Name: "r", Socket: sock, BrokerUID: uid, BrokerUIDConfigured: true},
		},
		HandleTTLSeconds: 60,
		HandleCapacity:   32,
		AliasStorePath:   aliasPath,
	}
	srv := newServer(cfg, ".", "127.0.0.1:8080")
	t.Cleanup(func() { srv.agentRegistry.close() })
	h := srv.handler()

	// Seed a live agent on agentSessAuth and another on ephemAuth (ephemeral visit).
	sums, _, _, err := srv.agentRegistry.observeRealm(agentRealmObservation{
		Realm:           "r",
		BrokerUID:       uid,
		Fetch:           realmFetch{started: 1, ended: 2},
		CompleteServers: map[string]bool{"s": true},
		Sessions: []agentObservedSession{
			{
				Server:    "s",
				Terminal:  "work",
				Authority: agentSessAuth,
				Agent: &proto.AgentOccupant{
					Kind: "codex", ID: "01a2991c-0005-7000-8000-000000000005",
					State: proto.AgentStateWorking, Presence: proto.AgentPresenceReported, LaunchCWD: "/srv/agent-cwd",
				},
				Witness: &proto.AgentWitness{PaneID: "%5", MarkerGen: "gen-5", Source: proto.AgentWitnessSourceHook, Evidence: proto.AgentWitnessCorroborated, ReadEligible: true},
			},
			{
				Server:    "s",
				Terminal:  "persea-ephem-0123456789abcdef",
				Ephemeral: true,
				Authority: ephemAuth,
				Agent: &proto.AgentOccupant{
					Kind: "claude", ID: "claude-ephem-1",
					State: proto.AgentStateIdle, Presence: proto.AgentPresenceReported, LaunchCWD: "/srv/project", Title: "Quick Claude",
				},
				Witness: &proto.AgentWitness{PaneID: "%9", MarkerGen: "gen-9", Source: proto.AgentWitnessSourceHook, Evidence: proto.AgentWitnessCorroborated, ReadEligible: true},
			},
		},
	})
	if err != nil {
		t.Fatalf("seed registry: %v", err)
	}
	agentHandle := sums[agentSummaryKey(agentSessAuth, "codex", "01a2991c-0005-7000-8000-000000000005")].Handle

	// 1. source_alias_handle resolves an "alias" capability handle to srcSessAuth ($3).
	aliasH, err := srv.handles.mint(srcSessAuth, "", "alias")
	if err != nil {
		t.Fatal(err)
	}
	ctrlH, err := srv.handles.mint(srcSessAuth, "", "control")
	if err != nil {
		t.Fatal(err)
	}
	body1, _ := json.Marshal(map[string]any{"realm": "r", "server": "s", "source_alias_handle": aliasH})
	w1 := httptest.NewRecorder()
	h.ServeHTTP(w1, httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8080/api/ephemeral-shells", bytes.NewReader(body1)))
	if w1.Code != http.StatusCreated {
		t.Fatalf("create via source_alias_handle status=%d body=%q", w1.Code, w1.Body.String())
	}
	_ = drain()
	if len(seen) != 1 || seen[0].SourceAuthority == nil || seen[0].SourceAuthority.SessionID != "$3" {
		t.Fatalf("expected SourceAuthority $3 from alias handle, got %+v", seen)
	}
	var created1 ephemeralShellView
	if err := json.Unmarshal(w1.Body.Bytes(), &created1); err != nil || !created1.SourceApplied {
		t.Fatalf("expected source_applied=true on create response, err=%v body=%q", err, w1.Body.String())
	}
	seen = nil

	// 2. A "control" handle passed in source_alias_handle MUST NOT resolve (falls back to nil SourceAuthority).
	body2, _ := json.Marshal(map[string]any{"realm": "r", "server": "s", "source_alias_handle": ctrlH})
	w2 := httptest.NewRecorder()
	h.ServeHTTP(w2, httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8080/api/ephemeral-shells", bytes.NewReader(body2)))
	if w2.Code != http.StatusCreated {
		t.Fatalf("create with non-alias handle status=%d", w2.Code)
	}
	_ = drain()
	if len(seen) != 1 || seen[0].SourceAuthority != nil {
		t.Fatalf("control handle must not resolve in source_alias_handle, got %+v", seen)
	}
	seen = nil

	// 3. source_agent resolves a live agent handle to its live session authority ($5).
	body3, _ := json.Marshal(map[string]any{"realm": "r", "server": "s", "source_agent": agentHandle})
	w3 := httptest.NewRecorder()
	h.ServeHTTP(w3, httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8080/api/ephemeral-shells", bytes.NewReader(body3)))
	if w3.Code != http.StatusCreated {
		t.Fatalf("create via source_agent status=%d body=%q", w3.Code, w3.Body.String())
	}
	_ = drain()
	if len(seen) != 1 || seen[0].SourceAuthority == nil || seen[0].SourceAuthority.SessionID != "$5" {
		t.Fatalf("expected SourceAuthority $5 from source_agent, got %+v", seen)
	}

	// 4. GET /api/ephemeral-shells enriches shells with their live registered agent occupant.
	lw := httptest.NewRecorder()
	h.ServeHTTP(lw, httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8080/api/ephemeral-shells", nil))
	_ = drain()
	if lw.Code != http.StatusOK {
		t.Fatalf("list status=%d body=%q", lw.Code, lw.Body.String())
	}
	var listed struct {
		Shells []ephemeralShellView `json:"shells"`
	}
	if err := json.Unmarshal(lw.Body.Bytes(), &listed); err != nil {
		t.Fatal(err)
	}
	if len(listed.Shells) != 1 || listed.Shells[0].Agent == nil || listed.Shells[0].Agent.Kind != "claude" || listed.Shells[0].Agent.Title != "Quick Claude" {
		t.Fatalf("expected live agent on ephemeralShellView, got %+v", listed.Shells)
	}

	// 5. Discover-only GET /api/ephemeral-shells ALSO populates read-only agent metadata without minting a handle.
	discReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8080/api/ephemeral-shells", nil)
	discReq.Header.Set("X-Persea-Ephemeral-Discover", "1")
	dw := httptest.NewRecorder()
	h.ServeHTTP(dw, discReq)
	_ = drain()
	if dw.Code != http.StatusOK {
		t.Fatalf("discover status=%d body=%q", dw.Code, dw.Body.String())
	}
	var discovered struct {
		Shells []ephemeralShellView `json:"shells"`
	}
	if err := json.Unmarshal(dw.Body.Bytes(), &discovered); err != nil {
		t.Fatal(err)
	}
	if len(discovered.Shells) != 1 || discovered.Shells[0].Handle != "" || discovered.Shells[0].Agent == nil || discovered.Shells[0].Agent.Title != "Quick Claude" {
		t.Fatalf("expected handle-free discover view with live agent, got %+v", discovered.Shells)
	}
}
