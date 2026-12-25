package frontdoor

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"persea-terminal/internal/broker"
	"persea-terminal/internal/config"
)

func startRealBrokerForAgentTest(t *testing.T) (string, string, config.TmuxServer) {
	t.Helper()
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux not installed")
	}
	dir, err := os.MkdirTemp("/tmp", "pt-ag-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })

	tmuxSock := filepath.Join(dir, "tmux.sock")
	tmuxServer := config.TmuxServer{Label: "default", SocketPath: tmuxSock}
	cmd := exec.Command("tmux", "-u", "-f", "/dev/null", "-S", tmuxSock, "new-session", "-d", "-s", "work", "-x", "80", "-y", "24", "sh")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("start tmux: %v (%s)", err, string(out))
	}
	t.Cleanup(func() {
		_ = exec.Command("tmux", "-S", tmuxSock, "kill-server").Run()
	})

	brokerSock := filepath.Join(dir, "broker.sock")
	bcfg := config.Broker{
		Realm:              "main",
		FrontUID:           uint32(os.Getuid()),
		FrontUIDConfigured: true,
		Servers:            []config.TmuxServer{tmuxServer},
		SessionCreate: &config.SessionCreate{
			Enabled: true,
		},
	}
	// Reload via config.LoadBroker so SessionCreate regex/map initializes cleanly.
	bcfgPath := filepath.Join(dir, "broker.json")
	braw, err := json.Marshal(bcfg)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(bcfgPath, braw, 0600); err != nil {
		t.Fatal(err)
	}
	loaded, err := config.LoadBroker(bcfgPath)
	if err != nil {
		t.Fatalf("LoadBroker: %v", err)
	}
	ln, err := net.Listen("unix", brokerSock)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		_ = broker.Serve(ln, loaded)
	}()
	t.Cleanup(func() {
		_ = ln.Close()
		<-done
	})
	return dir, brokerSock, tmuxServer
}

func newAgentTestFrontServer(t *testing.T, dir, brokerSock string) (*Server, config.Front) {
	t.Helper()
	stateDir := filepath.Join(dir, "state")
	if err := os.Mkdir(stateDir, 0700); err != nil {
		t.Fatal(err)
	}
	staticDir := filepath.Join(dir, "static")
	if err := os.Mkdir(staticDir, 0700); err != nil {
		t.Fatal(err)
	}
	cfg := config.Front{
		Ingress: config.Ingress{
			SocketPath:        filepath.Join(dir, "front.sock"),
			PeerUID:           uint32(os.Geteuid()),
			PeerUIDConfigured: true,
			CanonicalHost:     "127.0.0.1:8443",
			OperatorLogin:     "operator@example.com",
			MaxConnections:    16,
		},
		Realms: []config.Realm{{
			Name:                "main",
			DisplayName:         "Main",
			Socket:              brokerSock,
			BrokerUID:           uint32(os.Getuid()),
			BrokerUIDConfigured: true,
		}},
		AliasStorePath:     filepath.Join(stateDir, "aliases.json"),
		SnippetStorePath:   filepath.Join(stateDir, "snippets.json"),
		WorkspaceStorePath: filepath.Join(stateDir, "workspaces.json"),
		HandleTTLSeconds:   120,
		HandleCapacity:     1024,
	}
	s := newServer(cfg, staticDir, cfg.Ingress.CanonicalHost)
	if s.aliasErr != nil || s.workspaceErr != nil || s.snippetErr != nil || s.sessionMetadataErr != nil {
		t.Fatalf("store init errors: alias=%v ws=%v snip=%v meta=%v", s.aliasErr, s.workspaceErr, s.snippetErr, s.sessionMetadataErr)
	}
	return s, cfg
}

func doSecuredFrontRequest(h http.Handler, uid uint32, method, path string, body any, cookie *http.Cookie, csrf string, extraHeaders map[string]string) *httptest.ResponseRecorder {
	var reader io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		reader = bytes.NewReader(b)
	}
	req := httptest.NewRequest(method, "http://localhost"+path, reader)
	req.Host = "localhost"
	req.Header.Set("X-Forwarded-Host", "127.0.0.1:8443")
	req.Header.Set("X-Forwarded-Proto", "http")
	req.Header.Set("Tailscale-User-Login", "operator@example.com")
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if method != http.MethodGet && method != http.MethodHead {
		req.Header.Set("Origin", "http://127.0.0.1:8443")
		if csrf != "" {
			req.Header.Set("X-Persea-CSRF", csrf)
		}
		if cookie != nil {
			req.AddCookie(cookie)
		}
	}
	for k, v := range extraHeaders {
		req.Header.Set(k, v)
	}
	ctx := context.WithValue(req.Context(), ingressKey{}, ingressIdentity{uid: uid})
	req = req.WithContext(ctx)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestAgentAPIEndToEndOverTailscaleAndLocalUnixSocket(t *testing.T) {
	dir, brokerSock, tmuxSrv := startRealBrokerForAgentTest(t)
	s, cfg := newAgentTestFrontServer(t, dir, brokerSock)
	h := s.handler()
	uid := uint32(os.Geteuid())

	// 1. Tailscale CSRF boundary: POST without CSRF is rejected 403.
	noCSRF := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/work/input", map[string]any{
		"text": "echo NOPE", "enter": true,
	}, nil, "", nil)
	if noCSRF.Code != http.StatusForbidden {
		t.Fatalf("expected 403 without CSRF, got %d", noCSRF.Code)
	}

	// Mint CSRF via GET /api/csrf.
	csrfRec := doSecuredFrontRequest(h, uid, http.MethodGet, "/api/csrf", nil, nil, "", nil)
	if csrfRec.Code != http.StatusNoContent {
		t.Fatalf("csrf GET failed: %d", csrfRec.Code)
	}
	var csrfCookieObj *http.Cookie
	for _, c := range csrfRec.Result().Cookies() {
		if c.Name == csrfCookie {
			csrfCookieObj = c
		}
	}
	if csrfCookieObj == nil {
		t.Fatalf("missing CSRF cookie")
	}
	csrf := csrfCookieObj.Value

	// 2. Create workflow with description, tags, and leaf role via Agent API.
	wfRec := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/workflows", map[string]any{
		"version":     1,
		"name":        "Backend Dev",
		"description": "Primary build and test loop",
		"tags":        []string{"backend", "go"},
		"tree": map[string]any{
			"kind":       "leaf",
			"session":    map[string]string{"realm": "main", "server": "default", "name": "work"},
			"on_missing": "offer",
			"role":       "builder",
		},
	}, csrfCookieObj, csrf, nil)
	if wfRec.Code != http.StatusCreated {
		t.Fatalf("create workflow failed: %d %s", wfRec.Code, wfRec.Body.String())
	}

	// 3. Overview includes live pane facts, workflow members, and optional preview.
	// Poll briefly so tmux's freshly forked pane finishes execve("sh") on slower runners.
	var ov struct {
		Realms []struct {
			Servers []struct {
				Sessions []agentSessionOverview `json:"sessions"`
			} `json:"servers"`
		} `json:"realms"`
		Workflows []agentWorkflowOverview `json:"workflows"`
	}
	var sess agentSessionOverview
	settleDeadline := time.Now().Add(2 * time.Second)
	for {
		ovRec := doSecuredFrontRequest(h, uid, http.MethodGet, "/api/agent/v1/overview?preview=1", nil, csrfCookieObj, csrf, nil)
		if ovRec.Code != http.StatusOK {
			t.Fatalf("overview failed: %d %s", ovRec.Code, ovRec.Body.String())
		}
		ov.Realms = nil
		ov.Workflows = nil
		if err := json.Unmarshal(ovRec.Body.Bytes(), &ov); err != nil {
			t.Fatal(err)
		}
		if len(ov.Realms) != 1 || len(ov.Realms[0].Servers) != 1 || len(ov.Realms[0].Servers[0].Sessions) != 1 {
			t.Fatalf("unexpected overview shape: %+v", ov)
		}
		sess = ov.Realms[0].Servers[0].Sessions[0]
		if sess.PaneCommand == "sh" || time.Now().After(settleDeadline) {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if sess.Name != "work" || sess.PaneCommand != "sh" || sess.PanePath == "" {
		t.Fatalf("expected live pane facts on overview session, got %+v", sess)
	}
	if len(ov.Workflows) != 1 || ov.Workflows[0].Description != "Primary build and test loop" || len(ov.Workflows[0].Members) != 1 || !ov.Workflows[0].Members[0].Live || ov.Workflows[0].Members[0].Role != "builder" {
		t.Fatalf("unexpected workflow overview: %+v", ov.Workflows)
	}

	// 4. Send guarded input + wait for output match.
	badGuard := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/work/input", map[string]any{
		"text":           "echo BAD",
		"enter":          true,
		"expect_command": "vim",
	}, csrfCookieObj, csrf, nil)
	if badGuard.Code != http.StatusConflict {
		t.Fatalf("expected 409 precondition_failed, got %d %s", badGuard.Code, badGuard.Body.String())
	}

	marker := "AGENT_API_ROUNDTRIP_9412"
	sendRec := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/work/input", map[string]any{
		"text":                 "printf '" + marker + "\\n'",
		"enter":                true,
		"expect_command":       "sh",
		"expect_normal_screen": true,
		"agent_id":             "meta-agent",
	}, csrfCookieObj, csrf, nil)
	if sendRec.Code != http.StatusOK {
		t.Fatalf("send input failed: %d %s", sendRec.Code, sendRec.Body.String())
	}

	waitRec := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/work/wait", map[string]any{
		"match":      marker,
		"timeout_ms": 4000,
	}, csrfCookieObj, csrf, nil)
	if waitRec.Code != http.StatusOK {
		t.Fatalf("wait failed: %d %s", waitRec.Code, waitRec.Body.String())
	}
	var waitResp struct {
		Matched bool   `json:"matched"`
		Reason  string `json:"reason"`
		Text    string `json:"text"`
	}
	if err := json.Unmarshal(waitRec.Body.Bytes(), &waitResp); err != nil {
		t.Fatal(err)
	}
	if !waitResp.Matched || waitResp.Reason != "match" || !strings.Contains(waitResp.Text, marker) {
		t.Fatalf("unexpected wait response: %+v", waitResp)
	}

	// 5. Protected session invariant: Agent API can lock, cannot unlock, and input is refused 403.
	lockRec := doSecuredFrontRequest(h, uid, http.MethodPut, "/api/agent/v1/sessions/main/default/work/metadata", map[string]any{
		"role":      "prod-shell",
		"note":      "Handle carefully",
		"protected": true,
	}, csrfCookieObj, csrf, nil)
	if lockRec.Code != http.StatusOK {
		t.Fatalf("lock failed: %d %s", lockRec.Code, lockRec.Body.String())
	}
	unlockAgent := doSecuredFrontRequest(h, uid, http.MethodPut, "/api/agent/v1/sessions/main/default/work/metadata", map[string]any{
		"protected": false,
	}, csrfCookieObj, csrf, nil)
	if unlockAgent.Code != http.StatusForbidden {
		t.Fatalf("expected 403 when agent attempts unlock, got %d %s", unlockAgent.Code, unlockAgent.Body.String())
	}
	blockedInput := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/work/input", map[string]any{
		"text": "echo LOCKED", "enter": true,
	}, csrfCookieObj, csrf, nil)
	if blockedInput.Code != http.StatusForbidden {
		t.Fatalf("expected 403 on protected session input, got %d %s", blockedInput.Code, blockedInput.Body.String())
	}

	// Browser UI route (/api/session-metadata) CAN unlock protected.
	unlockUI := doSecuredFrontRequest(h, uid, http.MethodPut, "/api/session-metadata", map[string]any{
		"realm": "main", "server": "default", "name": "work", "protected": false,
	}, csrfCookieObj, csrf, nil)
	if unlockUI.Code != http.StatusOK {
		t.Fatalf("browser UI unlock failed: %d %s", unlockUI.Code, unlockUI.Body.String())
	}

	// 6. Human-wins Take over pauses agent writes (409 human_active), and resume restores them.
	takeover := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent-takeover", map[string]any{
		"realm": "main", "server": "default", "name": "work",
	}, csrfCookieObj, csrf, nil)
	if takeover.Code != http.StatusOK {
		t.Fatalf("takeover failed: %d %s", takeover.Code, takeover.Body.String())
	}
	pausedInput := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/work/input", map[string]any{
		"text": "echo PAUSED", "enter": true,
	}, csrfCookieObj, csrf, nil)
	if pausedInput.Code != http.StatusConflict {
		t.Fatalf("expected 409 human_active after takeover, got %d %s", pausedInput.Code, pausedInput.Body.String())
	}
	resumeRec := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent-takeover", map[string]any{
		"realm": "main", "server": "default", "name": "work", "resume": true,
	}, csrfCookieObj, csrf, nil)
	if resumeRec.Code != http.StatusOK {
		t.Fatalf("resume failed: %d", resumeRec.Code)
	}

	// 7. Local AF_UNIX Agent Socket with SO_PEERCRED:
	// Allowed UID succeeds on /api/agent/v1/overview and CANNOT reach /api/session-metadata.
	agentDir := filepath.Join(dir, "agent")
	if err := os.Mkdir(agentDir, 0700); err != nil {
		t.Fatal(err)
	}
	agentSock := filepath.Join(agentDir, "agent.sock")
	cfg.AgentAPI = &config.AgentAPI{
		Enabled:        true,
		SocketPath:     agentSock,
		AllowedUIDs:    []uint32{uid},
		MaxConnections: 8,
	}
	ln, cleanup, err := listenAgentAPI(*cfg.AgentAPI)
	if err != nil {
		t.Fatalf("listenAgentAPI: %v", err)
	}
	agentHTTP := &http.Server{
		Handler:     s.agentSocketHandler(),
		ConnContext: agentTrustedContext,
	}
	go func() { _ = agentHTTP.Serve(ln) }()
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		_ = agentHTTP.Shutdown(ctx)
		_ = cleanup()
	})

	unixClient := &http.Client{
		Transport: &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				return (&net.Dialer{}).DialContext(ctx, "unix", agentSock)
			},
		},
		Timeout: 5 * time.Second,
	}
	resp, err := unixClient.Get("http://localhost/api/agent/v1/overview")
	if err != nil {
		t.Fatalf("unix socket GET overview: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("unix socket overview expected 200, got %d", resp.StatusCode)
	}
	// Browser-only unlock endpoint is NOT mounted on the agent socket.
	reqUnlock, _ := http.NewRequest(http.MethodPut, "http://localhost/api/session-metadata", strings.NewReader(`{}`))
	reqUnlock.Header.Set("Content-Type", "application/json")
	resp2, err := unixClient.Do(reqUnlock)
	if err != nil {
		t.Fatalf("unix socket PUT session-metadata: %v", err)
	}
	_ = resp2.Body.Close()
	if resp2.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404 for browser-only route on agent socket, got %d", resp2.StatusCode)
	}

	// Clipboard create + list via agent socket.
	cbReq, _ := http.NewRequest(http.MethodPost, "http://localhost/api/agent/v1/clipboard", strings.NewReader(`{"label":"deploy","body":"echo hi","pinned":true}`))
	cbReq.Header.Set("Content-Type", "application/json")
	cbResp, err := unixClient.Do(cbReq)
	if err != nil {
		t.Fatalf("clipboard create: %v", err)
	}
	_ = cbResp.Body.Close()
	if cbResp.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 clipboard create, got %d", cbResp.StatusCode)
	}

	// Session create via agent socket.
	createReq, _ := http.NewRequest(http.MethodPost, "http://localhost/api/agent/v1/sessions", strings.NewReader(`{"realm":"main","server":"default","name":"agent-born"}`))
	createReq.Header.Set("Content-Type", "application/json")
	createResp, err := unixClient.Do(createReq)
	if err != nil {
		t.Fatalf("session create: %v", err)
	}
	_ = createResp.Body.Close()
	if createResp.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 session create, got %d", createResp.StatusCode)
	}

	// #3: Protecting a live session follows tmux rename via incarnation binding,
	// and a later unrelated session taking the old name does not inherit the lock.
	protectRes := doSecuredFrontRequest(h, uid, http.MethodPut, "/api/session-metadata", map[string]any{
		"realm": "main", "server": "default", "name": "agent-born", "protected": true,
	}, csrfCookieObj, csrf, nil)
	if protectRes.Code != http.StatusOK {
		t.Fatalf("protect agent-born failed: %d %s", protectRes.Code, protectRes.Body.String())
	}
	var protectedRec SessionMetadataRecord
	if err := json.Unmarshal(protectRes.Body.Bytes(), &protectedRec); err != nil || protectedRec.Revision == 0 {
		t.Fatalf("expected nonzero revision on protected record: %v %+v", err, protectedRec)
	}
	// #6: Stale expected_revision is refused with 409 Conflict (cannot silently unlock).
	staleUnlock := doSecuredFrontRequest(h, uid, http.MethodPut, "/api/session-metadata", map[string]any{
		"realm": "main", "server": "default", "name": "agent-born", "expected_revision": uint64(0), "protected": false,
	}, csrfCookieObj, csrf, nil)
	if staleUnlock.Code != http.StatusConflict {
		t.Fatalf("expected 409 for stale expected_revision, got %d %s", staleUnlock.Code, staleUnlock.Body.String())
	}
	// Rename the protected session in tmux and start a new unrelated session with the old name.
	if out, err := exec.Command("tmux", "-S", tmuxSrv.SocketPath, "rename-session", "-t", "agent-born", "agent-renamed").CombinedOutput(); err != nil {
		t.Fatalf("tmux rename-session failed: %v (%s)", err, string(out))
	}
	if out, err := exec.Command("tmux", "-S", tmuxSrv.SocketPath, "new-session", "-d", "-s", "agent-born", "sh").CombinedOutput(); err != nil {
		t.Fatalf("tmux new-session replacement failed: %v (%s)", err, string(out))
	}
	// Renamed session MUST remain protected (403 session_protected).
	renamedInput := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/agent-renamed/input", map[string]any{
		"text": "echo NO_RENAME_BYPASS", "enter": true,
	}, csrfCookieObj, csrf, nil)
	if renamedInput.Code != http.StatusForbidden {
		t.Fatalf("expected renamed protected session to return 403, got %d %s", renamedInput.Code, renamedInput.Body.String())
	}
	// Replacement session under the old name has a distinct incarnation and is NOT locked.
	replacementInput := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/agent-born/input", map[string]any{
		"text": "true", "enter": true,
	}, csrfCookieObj, csrf, nil)
	if replacementInput.Code != http.StatusOK {
		t.Fatalf("expected new unrelated session under old name to succeed (200), got %d %s", replacementInput.Code, replacementInput.Body.String())
	}

	// #1: Agent input fails closed (503) when session metadata store is unavailable.
	savedStore := s.sessionMetadata
	s.sessionMetadata = nil
	failClosedInput := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/agent-born/input", map[string]any{
		"text": "echo MUST_FAIL_CLOSED", "enter": true,
	}, csrfCookieObj, csrf, nil)
	s.sessionMetadata = savedStore
	if failClosedInput.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 when session metadata store unavailable, got %d %s", failClosedInput.Code, failClosedInput.Body.String())
	}
}

func TestWorkspaceMetadataSidecarKeepsWorkspacesJSONRollbackSafe(t *testing.T) {
	dir := t.TempDir()
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	wsPath := filepath.Join(dir, "workspaces.json")
	store, err := newWorkspaceStore(wsPath)
	if err != nil {
		t.Fatalf("newWorkspaceStore: %v", err)
	}
	tree := WorkspaceNode{
		Kind:      "leaf",
		Session:   &WorkspaceSession{Realm: "main", Server: "default", Name: "api"},
		OnMissing: "offer",
		Role:      "api-server",
	}
	created, err := store.createWithMeta("Backend", "API workflow", []string{"go", "api"}, tree)
	if err != nil {
		t.Fatalf("createWithMeta: %v", err)
	}
	rawWS, err := os.ReadFile(wsPath)
	if err != nil {
		t.Fatalf("read workspaces.json: %v", err)
	}
	// workspaces.json must stay strictly v1 rollback-compatible (zero description/tags/role).
	for _, forbidden := range []string{`"description"`, `"tags"`, `"role"`} {
		if strings.Contains(string(rawWS), forbidden) {
			t.Fatalf("workspaces.json contains non-rollback-safe key %s: %s", forbidden, string(rawWS))
		}
	}
	reloaded, err := newWorkspaceStore(wsPath)
	if err != nil {
		t.Fatalf("reload newWorkspaceStore: %v", err)
	}
	items, err := reloaded.list()
	if err != nil || len(items) != 1 {
		t.Fatalf("reloaded list: %v %+v", err, items)
	}
	got := items[0]
	if got.WorkspaceID != created.WorkspaceID || got.Description != "API workflow" || len(got.Tags) != 2 || got.Tree.Role != "api-server" {
		t.Fatalf("metadata sidecar did not round-trip cleanly: %+v", got)
	}
}

func TestAgentActivityPreservesHumanPauseUnderBadgeChurnAndOverflow(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	tr := newAgentActivityTracker(func() time.Time { return now })
	tr.humanTakeover("main", "default", "protected-by-human", 10*time.Minute)

	// Churn far past agentBadgeMaxEntries must never evict a human pause.
	for i := 0; i < agentBadgeMaxEntries+50; i++ {
		tr.recordAgentWrite("main", "default", fmt.Sprintf("agent-%d", i), "bot")
	}
	if ok, _ := tr.checkAgentWriteAllowed("main", "default", "protected-by-human"); ok {
		t.Fatalf("human takeover pause was evicted by agent badge churn")
	}

	// Filling humanExclusions past capacity fails closed globally rather than evicting live pauses.
	for i := 0; i < agentHumanMaxEntries+5; i++ {
		tr.humanTakeover("main", "default", fmt.Sprintf("human-%d", i), 10*time.Minute)
	}
	if ok, _ := tr.checkAgentWriteAllowed("main", "default", "unlisted-session"); ok {
		t.Fatalf("expected fail-closed global block when humanExclusions overflows")
	}
}

func TestStripANSITextAndEncodeAgentKeys(t *testing.T) {
	got := stripANSIText("\x1b[32mhello\x1b[0m \x1b]0;title\x07world\x07\nline2")
	if got != "hello world\nline2" {
		t.Fatalf("unexpected stripANSIText: %q", got)
	}
	b, err := encodeAgentInputBytes("ls", []string{"Space", "Ctrl-C"}, true)
	if err != nil || string(b) != "ls \x03\r" {
		t.Fatalf("unexpected encodeAgentInputBytes: %q %v", string(b), err)
	}
	if _, err := encodeAgentInputBytes("", []string{"UnknownKey"}, false); err == nil {
		t.Fatalf("expected unsupported key error")
	}
}

func TestAgentInputSplitsEnterAndAbortsEnterOnHumanTakeover(t *testing.T) {
	dir, brokerSock, tmuxSrv := startRealBrokerForAgentTest(t)
	s, _ := newAgentTestFrontServer(t, dir, brokerSock)
	s.agentInputEnterDelay = 250 * time.Millisecond
	h := s.handler()
	uid := uint32(os.Geteuid())

	csrfRec := doSecuredFrontRequest(h, uid, http.MethodGet, "/api/csrf", nil, nil, "", nil)
	if csrfRec.Code != http.StatusNoContent {
		t.Fatalf("csrf GET failed: %d", csrfRec.Code)
	}
	var csrfCookieObj *http.Cookie
	for _, c := range csrfRec.Result().Cookies() {
		if c.Name == csrfCookie {
			csrfCookieObj = c
		}
	}
	if csrfCookieObj == nil {
		t.Fatalf("missing CSRF cookie")
	}
	csrf := csrfCookieObj.Value

	// Wait briefly for tmux's sh pane to become visible.
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		ov := doSecuredFrontRequest(h, uid, http.MethodGet, "/api/agent/v1/overview", nil, csrfCookieObj, csrf, nil)
		if ov.Code == http.StatusOK && strings.Contains(ov.Body.String(), `"pane_command":"sh"`) {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}

	// 1. Text + enter=true must pause for agentInputEnterDelay before submitting CR
	//    so TUI paste-burst detectors do not swallow CR as a pasted newline.
	cmdText := "printf 'SPLIT_ENTER_VERIFIED\\n'"
	start := time.Now()
	sendRec := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/work/input", map[string]any{
		"text":           cmdText,
		"enter":          true,
		"expect_command": "sh",
		"agent_id":       "split-tester",
	}, csrfCookieObj, csrf, nil)
	elapsed := time.Since(start)
	if sendRec.Code != http.StatusOK {
		t.Fatalf("split enter send failed: %d %s", sendRec.Code, sendRec.Body.String())
	}
	if elapsed < 200*time.Millisecond {
		t.Fatalf("expected >=200ms settle delay between text and Enter, got %v", elapsed)
	}
	var sendResp struct {
		OK        bool `json:"ok"`
		BytesSent int  `json:"bytes_sent"`
	}
	if err := json.Unmarshal(sendRec.Body.Bytes(), &sendResp); err != nil {
		t.Fatal(err)
	}
	if !sendResp.OK || sendResp.BytesSent != len(cmdText)+1 {
		t.Fatalf("unexpected split-enter response: %+v (want bytes_sent=%d)", sendResp, len(cmdText)+1)
	}
	waitRec := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/work/wait", map[string]any{
		"match":      "SPLIT_ENTER_VERIFIED",
		"timeout_ms": 3000,
	}, csrfCookieObj, csrf, nil)
	if waitRec.Code != http.StatusOK {
		t.Fatalf("split-enter output never appeared: %d %s", waitRec.Code, waitRec.Body.String())
	}

	// 2. If the operator takes over during the settle delay before CR is sent,
	//    the front door must abort Enter with 409 human_active and never execute.
	markerFile := filepath.Join(dir, "must_not_exist")
	s.agentInputEnterDelay = 350 * time.Millisecond
	go func() {
		time.Sleep(100 * time.Millisecond)
		s.agentActivity.humanTakeover("main", "default", "work", 5*time.Minute)
	}()
	abortRec := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/work/input", map[string]any{
		"text":           "touch " + markerFile,
		"enter":          true,
		"expect_command": "sh",
		"agent_id":       "split-tester",
	}, csrfCookieObj, csrf, nil)
	if abortRec.Code != http.StatusConflict || !strings.Contains(abortRec.Body.String(), `"human_active"`) {
		t.Fatalf("expected 409 human_active aborting Enter during settle delay, got %d %s", abortRec.Code, abortRec.Body.String())
	}
	time.Sleep(150 * time.Millisecond)
	if _, err := os.Stat(markerFile); !os.IsNotExist(err) {
		out, _ := exec.Command("tmux", "-S", tmuxSrv.SocketPath, "capture-pane", "-p", "-t", "work").CombinedOutput()
		t.Fatalf("command executed despite human takeover before Enter (pane=%q)", string(out))
	}
}
