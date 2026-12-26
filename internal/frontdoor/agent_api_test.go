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
	"sync/atomic"
	"testing"
	"time"

	"persea-terminal/internal/broker"
	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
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
	//    Format the marker dynamically so /wait can only match executed output,
	//    not the echoed command line itself.
	cmdText := "printf 'SPLIT_%s\\n' ENTER_VERIFIED"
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
		t.Fatalf("split-enter wait failed: %d %s", waitRec.Code, waitRec.Body.String())
	}
	var waitResp struct {
		Matched bool   `json:"matched"`
		Reason  string `json:"reason"`
	}
	if err := json.Unmarshal(waitRec.Body.Bytes(), &waitResp); err != nil {
		t.Fatal(err)
	}
	if !waitResp.Matched || waitResp.Reason != "match" {
		t.Fatalf("split-enter command did not execute: %+v (%s)", waitResp, waitRec.Body.String())
	}

	// 1b. Text + keys=["Enter"] (without enter=true) must also split the trailing
	//     CR with the settle delay and execute the command.
	keyCmd := "printf 'KEY_ENTER_%s\\n' VERIFIED"
	startKey := time.Now()
	keySendRec := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/work/input", map[string]any{
		"text":           keyCmd,
		"keys":           []string{"Enter"},
		"expect_command": "sh",
		"agent_id":       "split-tester",
	}, csrfCookieObj, csrf, nil)
	if keySendRec.Code != http.StatusOK {
		t.Fatalf("key-enter split send failed: %d %s", keySendRec.Code, keySendRec.Body.String())
	}
	if d := time.Since(startKey); d < 200*time.Millisecond {
		t.Fatalf("expected >=200ms settle delay for text + keys:[Enter], got %v", d)
	}
	keyWaitRec := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/work/wait", map[string]any{
		"match":      "KEY_ENTER_VERIFIED",
		"timeout_ms": 3000,
	}, csrfCookieObj, csrf, nil)
	waitResp = struct {
		Matched bool   `json:"matched"`
		Reason  string `json:"reason"`
	}{}
	if err := json.Unmarshal(keyWaitRec.Body.Bytes(), &waitResp); err != nil || !waitResp.Matched {
		t.Fatalf("key-enter command did not execute: code=%d resp=%+v body=%s", keyWaitRec.Code, waitResp, keyWaitRec.Body.String())
	}

	// 1c. Multi-line body whose first line temporarily changes pane_current_command
	//     (e.g. sleep 0.5) must still allow step 2 CR to succeed under expect_command=sh.
	multiCmd := "sleep 0.5\nprintf 'MULTI_LINE_%s\\n' VERIFIED"
	s.agentInputEnterDelay = 120 * time.Millisecond
	multiSendRec := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/work/input", map[string]any{
		"text":           multiCmd,
		"enter":          true,
		"expect_command": "sh",
		"agent_id":       "split-tester",
	}, csrfCookieObj, csrf, nil)
	if multiSendRec.Code != http.StatusOK {
		t.Fatalf("multi-line expect_command split send failed: %d %s", multiSendRec.Code, multiSendRec.Body.String())
	}
	multiWaitRec := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/work/wait", map[string]any{
		"match":      "MULTI_LINE_VERIFIED",
		"timeout_ms": 4000,
	}, csrfCookieObj, csrf, nil)
	waitResp = struct {
		Matched bool   `json:"matched"`
		Reason  string `json:"reason"`
	}{}
	if err := json.Unmarshal(multiWaitRec.Body.Bytes(), &waitResp); err != nil || !waitResp.Matched {
		t.Fatalf("multi-line command did not execute: code=%d resp=%+v body=%s", multiWaitRec.Code, waitResp, multiWaitRec.Body.String())
	}

	// 2. Single-step inputs (enter=true alone, or text without enter) must NOT
	//    incur the split-Enter settle delay.
	s.agentInputEnterDelay = 2 * time.Second
	startEnterOnly := time.Now()
	enterOnlyRec := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/work/input", map[string]any{
		"enter":          true,
		"expect_command": "sh",
		"agent_id":       "split-tester",
	}, csrfCookieObj, csrf, nil)
	if enterOnlyRec.Code != http.StatusOK {
		t.Fatalf("enter-only send failed: %d %s", enterOnlyRec.Code, enterOnlyRec.Body.String())
	}
	if d := time.Since(startEnterOnly); d >= time.Second {
		t.Fatalf("enter-only send unexpectedly slept for settle delay: %v", d)
	}

	startTextOnly := time.Now()
	textOnlyRec := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/work/input", map[string]any{
		"text":           "# draft",
		"enter":          false,
		"expect_command": "sh",
		"agent_id":       "split-tester",
	}, csrfCookieObj, csrf, nil)
	if textOnlyRec.Code != http.StatusOK {
		t.Fatalf("text-only send failed: %d %s", textOnlyRec.Code, textOnlyRec.Body.String())
	}
	if d := time.Since(startTextOnly); d >= time.Second {
		t.Fatalf("text-only send unexpectedly slept for settle delay: %v", d)
	}
	// Clear the unsubmitted draft line before the abort subtests.
	if clearRec := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/work/input", map[string]any{
		"keys":           []string{"Ctrl-C"},
		"expect_command": "sh",
	}, csrfCookieObj, csrf, nil); clearRec.Code != http.StatusOK {
		t.Fatalf("clear line failed: %d %s", clearRec.Code, clearRec.Body.String())
	}

	// 3. If the operator takes over during the settle delay before CR is sent,
	//    the front door must abort Enter with 409 human_active + partial_delivery,
	//    clear the agent badge, and never execute the command.
	markerFile := filepath.Join(dir, "must_not_exist_takeover")
	takeoverCmd := "touch " + markerFile
	s.agentInputEnterDelay = 25 * time.Millisecond
	s.agentInputAfterBodyHook = func() {
		s.agentActivity.humanTakeover("main", "default", "work", 5*time.Minute)
	}
	abortRec := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/work/input", map[string]any{
		"text":           takeoverCmd,
		"enter":          true,
		"expect_command": "sh",
		"agent_id":       "split-tester",
	}, csrfCookieObj, csrf, nil)
	s.agentInputAfterBodyHook = nil
	if abortRec.Code != http.StatusConflict {
		t.Fatalf("expected 409 human_active aborting Enter during settle delay, got %d %s", abortRec.Code, abortRec.Body.String())
	}
	var partialErr struct {
		Error           string `json:"error"`
		Detail          string `json:"detail"`
		PartialDelivery bool   `json:"partial_delivery"`
		BytesSent       int    `json:"bytes_sent"`
		RetryAfterMs    int64  `json:"retry_after_ms"`
	}
	if err := json.Unmarshal(abortRec.Body.Bytes(), &partialErr); err != nil {
		t.Fatal(err)
	}
	if partialErr.Error != "human_active" || !partialErr.PartialDelivery || partialErr.BytesSent != len(takeoverCmd) || partialErr.RetryAfterMs <= 0 || !strings.Contains(partialErr.Detail, "input text was delivered") {
		t.Fatalf("unexpected takeover partial-delivery error: %+v", partialErr)
	}
	if st := s.agentActivity.status("main", "default", "work"); st.AgentActive != nil {
		t.Fatalf("expected agent badge cleared after human takeover, got %+v", st.AgentActive)
	}
	time.Sleep(100 * time.Millisecond)
	if _, err := os.Stat(markerFile); !os.IsNotExist(err) {
		out, _ := exec.Command("tmux", "-S", tmuxSrv.SocketPath, "capture-pane", "-p", "-t", "work").CombinedOutput()
		t.Fatalf("command executed despite human takeover before Enter (pane=%q)", string(out))
	}

	// Resume agent access and clear the draft line before testing Protect.
	if resumeRec := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent-takeover", map[string]any{
		"realm": "main", "server": "default", "name": "work", "resume": true,
	}, csrfCookieObj, csrf, nil); resumeRec.Code != http.StatusOK {
		t.Fatalf("resume failed: %d %s", resumeRec.Code, resumeRec.Body.String())
	}
	if clearRec := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/work/input", map[string]any{
		"keys":           []string{"Ctrl-C"},
		"expect_command": "sh",
	}, csrfCookieObj, csrf, nil); clearRec.Code != http.StatusOK {
		t.Fatalf("clear line failed: %d %s", clearRec.Code, clearRec.Body.String())
	}

	// 4. If the operator protects the session during the settle delay via the
	//    real browser Protect route, Protect waits cleanly without deadlock and
	//    Enter is aborted with 403 session_protected + partial_delivery.
	protectMarker := filepath.Join(dir, "must_not_exist_protect")
	protectCmd := "touch " + protectMarker
	protectDone := make(chan int, 1)
	s.agentInputEnterDelay = 25 * time.Millisecond
	s.agentInputAfterBodyHook = func() {
		go func() {
			rec := doSecuredFrontRequest(h, uid, http.MethodPut, "/api/session-metadata", map[string]any{
				"realm": "main", "server": "default", "name": "work", "protected": true,
			}, csrfCookieObj, csrf, nil)
			protectDone <- rec.Code
		}()
		waitUntil := time.Now().Add(2 * time.Second)
		for time.Now().Before(waitUntil) {
			if meta, ok, err := s.sessionMetadata.lookup("main", "default", "work", nil); err == nil && ok && meta.Protected {
				return
			}
			time.Sleep(5 * time.Millisecond)
		}
	}
	protectAbortRec := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/work/input", map[string]any{
		"text":           protectCmd,
		"enter":          true,
		"expect_command": "sh",
		"agent_id":       "split-tester",
	}, csrfCookieObj, csrf, nil)
	s.agentInputAfterBodyHook = nil
	if code := <-protectDone; code != http.StatusOK {
		t.Fatalf("browser Protect route failed during split-Enter settle: %d", code)
	}
	if protectAbortRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 session_protected aborting Enter during settle delay, got %d %s", protectAbortRec.Code, protectAbortRec.Body.String())
	}
	partialErr = struct {
		Error           string `json:"error"`
		Detail          string `json:"detail"`
		PartialDelivery bool   `json:"partial_delivery"`
		BytesSent       int    `json:"bytes_sent"`
		RetryAfterMs    int64  `json:"retry_after_ms"`
	}{}
	if err := json.Unmarshal(protectAbortRec.Body.Bytes(), &partialErr); err != nil {
		t.Fatal(err)
	}
	if partialErr.Error != "session_protected" || !partialErr.PartialDelivery || partialErr.BytesSent != len(protectCmd) || !strings.Contains(partialErr.Detail, "input text was delivered") {
		t.Fatalf("unexpected protect partial-delivery error: %+v", partialErr)
	}
	if st := s.agentActivity.status("main", "default", "work"); st.AgentActive != nil {
		t.Fatalf("expected agent badge cleared when session is protected, got %+v", st.AgentActive)
	}
	time.Sleep(100 * time.Millisecond)
	if _, err := os.Stat(protectMarker); !os.IsNotExist(err) {
		out, _ := exec.Command("tmux", "-S", tmuxSrv.SocketPath, "capture-pane", "-p", "-t", "work").CombinedOutput()
		t.Fatalf("command executed despite session Protect before Enter (pane=%q)", string(out))
	}

	// Unlock before testing step-2 broker refusal partial delivery + badge tracking.
	if unlockRec := doSecuredFrontRequest(h, uid, http.MethodPut, "/api/session-metadata", map[string]any{
		"realm": "main", "server": "default", "name": "work", "protected": false,
	}, csrfCookieObj, csrf, nil); unlockRec.Code != http.StatusOK {
		t.Fatalf("unlock failed: %d %s", unlockRec.Code, unlockRec.Body.String())
	}

	// 5. If the session disappears between step 1 and step 2, the broker refuses
	//    Enter with stale_target, the front door reports partial_delivery=true
	//    with explicit detail and bytes_sent, and the step-1 agent badge remains
	//    recorded so operators see that bytes were written.
	staleCmd := "# partial-stale"
	s.agentInputEnterDelay = 20 * time.Millisecond
	s.agentInputAfterBodyHook = func() {
		_ = exec.Command("tmux", "-S", tmuxSrv.SocketPath, "kill-session", "-t", "work").Run()
	}
	staleRec := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/work/input", map[string]any{
		"text":           staleCmd,
		"enter":          true,
		"expect_command": "sh",
		"agent_id":       "partial-badge-agent",
	}, csrfCookieObj, csrf, nil)
	s.agentInputAfterBodyHook = nil
	if staleRec.Code != http.StatusGone {
		t.Fatalf("expected 410 stale_target when session dies before Enter, got %d %s", staleRec.Code, staleRec.Body.String())
	}
	partialErr = struct {
		Error           string `json:"error"`
		Detail          string `json:"detail"`
		PartialDelivery bool   `json:"partial_delivery"`
		BytesSent       int    `json:"bytes_sent"`
		RetryAfterMs    int64  `json:"retry_after_ms"`
	}{}
	if err := json.Unmarshal(staleRec.Body.Bytes(), &partialErr); err != nil {
		t.Fatal(err)
	}
	if partialErr.Error != "stale_target" || !partialErr.PartialDelivery || partialErr.BytesSent != len(staleCmd) || !strings.Contains(partialErr.Detail, "input text was delivered") {
		t.Fatalf("unexpected stale_target partial-delivery error: %+v", partialErr)
	}
	if st := s.agentActivity.status("main", "default", "work"); st.AgentActive == nil || st.AgentActive.AgentID != "partial-badge-agent" {
		t.Fatalf("expected step-1 agent write badge to be recorded on partial delivery, got %+v", st.AgentActive)
	}
}

func TestAgentInputSplitEnterPinsPaneIDAndRefusesPaneSwitch(t *testing.T) {
	dir, brokerSock, tmuxSrv := startRealBrokerForAgentTest(t)
	s, _ := newAgentTestFrontServer(t, dir, brokerSock)
	h := s.handler()
	uid := uint32(os.Geteuid())

	// Create a second pane (paneB) in `work` running the SAME command ("sh") and
	// pre-stage an unsubmitted command in paneB that MUST NEVER be executed.
	paneAOut, err := exec.Command("tmux", "-S", tmuxSrv.SocketPath, "display-message", "-p", "-t", "=work:", "#{pane_id}").Output()
	if err != nil {
		t.Fatalf("get paneA: %v", err)
	}
	paneA := strings.TrimSpace(string(paneAOut))
	paneBOut, err := exec.Command("tmux", "-S", tmuxSrv.SocketPath, "split-window", "-d", "-P", "-F", "#{pane_id}", "-t", "=work:", "sh").Output()
	if err != nil {
		t.Fatalf("split paneB: %v", err)
	}
	paneB := strings.TrimSpace(string(paneBOut))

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
	csrf := csrfCookieObj.Value

	// Wait for both panes to settle on sh.
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		cmdA, _ := exec.Command("tmux", "-S", tmuxSrv.SocketPath, "display-message", "-p", "-t", paneA, "#{pane_current_command}").Output()
		cmdB, _ := exec.Command("tmux", "-S", tmuxSrv.SocketPath, "display-message", "-p", "-t", paneB, "#{pane_current_command}").Output()
		if strings.TrimSpace(string(cmdA)) == "sh" && strings.TrimSpace(string(cmdB)) == "sh" {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}

	// Pre-stage an unsubmitted draft in paneB (without Enter).
	markerFileB := filepath.Join(dir, "pane_b_must_not_submit")
	draftB := "touch " + markerFileB
	if out, err := exec.Command("tmux", "-S", tmuxSrv.SocketPath, "send-keys", "-l", "-t", paneB, draftB).CombinedOutput(); err != nil {
		t.Fatalf("stage draft in paneB: %v (%s)", err, string(out))
	}

	// Ensure paneA is active before step 1, then switch active pane to paneB
	// during the settle window between step 1 (body) and step 2 (Enter).
	if out, err := exec.Command("tmux", "-S", tmuxSrv.SocketPath, "select-pane", "-t", paneA).CombinedOutput(); err != nil {
		t.Fatalf("select paneA: %v (%s)", err, string(out))
	}
	bodyText := "printf 'PANE_A_ONLY_DRAFT'"
	s.agentInputEnterDelay = 25 * time.Millisecond
	s.agentInputAfterBodyHook = func() {
		_ = exec.Command("tmux", "-S", tmuxSrv.SocketPath, "select-pane", "-t", paneB).Run()
	}
	rec := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/work/input", map[string]any{
		"text":           bodyText,
		"enter":          true,
		"expect_command": "sh",
		"agent_id":       "pane-pin-tester",
	}, csrfCookieObj, csrf, nil)
	s.agentInputAfterBodyHook = nil

	if rec.Code != http.StatusConflict {
		t.Fatalf("expected 409 precondition_failed on active pane switch before Enter, got %d %s", rec.Code, rec.Body.String())
	}
	var errResp struct {
		Error           string `json:"error"`
		Detail          string `json:"detail"`
		PartialDelivery bool   `json:"partial_delivery"`
		BytesSent       int    `json:"bytes_sent"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &errResp); err != nil {
		t.Fatal(err)
	}
	if errResp.Error != "precondition_failed" || !errResp.PartialDelivery || errResp.BytesSent != len(bodyText) {
		t.Fatalf("unexpected pane-switch partial delivery response: %+v (want precondition_failed, partial=true, bytes=%d)", errResp, len(bodyText))
	}

	// Pane B must NEVER have received Enter (its pre-staged draft must NOT execute).
	time.Sleep(150 * time.Millisecond)
	if _, err := os.Stat(markerFileB); !os.IsNotExist(err) {
		outB, _ := exec.Command("tmux", "-S", tmuxSrv.SocketPath, "capture-pane", "-p", "-t", paneB).CombinedOutput()
		t.Fatalf("pane B draft was submitted by split-Enter after active pane switch! paneB=%q", string(outB))
	}
}

func TestAgentInputDeliveryUnknownAndLegacyBrokerPaneCompat(t *testing.T) {
	dir, err := os.MkdirTemp("/tmp", "pt-ag-du-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })

	uid := uint32(os.Getuid())
	auth := proto.Authority{
		Realm:          "main",
		Server:         "default",
		UID:            uid,
		SelectorKind:   "socket_name",
		SelectorValue:  "default",
		BootID:         "11111111-2222-3333-4444-555555555555",
		ServerPID:      1234,
		ServerStart:    5678,
		SessionID:      "$1",
		SessionCreated: 1700000000,
	}

	var mode atomic.Int32 // 1=step1 delivery_unknown, 2=step2 delivery_unknown, 3=legacy broker (no cap), 4=capable broker omitting Pane
	var step2SawExpectedPane atomic.Bool
	var inputCallCount atomic.Int32
	var sawAtomicPayload atomic.Bool
	var enterStepCount atomic.Int32
	brokerSock := filepath.Join(dir, "broker.sock")
	ln, err := net.Listen("unix", brokerSock)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				for {
					frame, err := proto.ReadFrame(c)
					if err != nil || frame.Type != proto.FrameControl {
						return
					}
					ctrl, err := proto.DecodeControl(frame.Payload)
					if err != nil {
						return
					}
					switch ctrl.Type {
					case "hello":
						var caps []string
						if mode.Load() != 3 {
							caps = []string{proto.BrokerCapabilityAgentInputPanePin}
						}
						_ = writeControl(c, proto.Control{Type: "hello_ok", V: 1, Capabilities: caps})
					case "inventory":
						_ = writeControl(c, proto.Control{
							Type: "inventory_ok",
							Servers: []proto.ServerInventory{{
								Label:  "default",
								Status: "ok",
								Sessions: []proto.Session{{
									Authority:   auth,
									Name:        "work",
									Width:       80,
									Height:      24,
									PaneCommand: "sh",
									PanePath:    "/tmp",
								}},
							}},
						})
					case "agent_input":
						inputCallCount.Add(1)
						m := mode.Load()
						isEnter := len(ctrl.InputBytes) == 1 && ctrl.InputBytes[0] == '\r'
						if isEnter {
							enterStepCount.Add(1)
						}
						switch m {
						case 1:
							_ = writeControl(c, proto.Control{Type: "agent_input_refused", Code: "delivery_unknown"})
						case 2:
							if !isEnter {
								_ = writeControl(c, proto.Control{Type: "agent_input_ok", Bytes: len(ctrl.InputBytes), Pane: "%1", PaneCommand: "sh"})
							} else {
								if ctrl.ExpectedPaneID == "%1" {
									step2SawExpectedPane.Store(true)
								}
								_ = writeControl(c, proto.Control{Type: "agent_input_refused", Code: "delivery_unknown"})
							}
						case 3:
							// Legacy broker without agent_input_pane_pin: must receive one atomic
							// payload (text + CR) with empty ExpectedPaneID, never an unpinned split.
							if ctrl.ExpectedPaneID != "" {
								_ = writeControl(c, proto.Control{Type: "agent_input_refused", Code: "bad_request"})
								continue
							}
							if string(ctrl.InputBytes) == "hello\r" {
								sawAtomicPayload.Store(true)
							}
							_ = writeControl(c, proto.Control{Type: "agent_input_ok", Bytes: len(ctrl.InputBytes), PaneCommand: "sh"})
						case 4:
							// Capable broker that unexpectedly omits Pane on step 1: frontdoor
							// must abort step 2 rather than sending an unpinned CR.
							_ = writeControl(c, proto.Control{Type: "agent_input_ok", Bytes: len(ctrl.InputBytes), PaneCommand: "sh"})
						}
					default:
						return
					}
				}
			}(conn)
		}
	}()

	s, _ := newAgentTestFrontServer(t, dir, brokerSock)
	s.agentInputEnterDelay = 10 * time.Millisecond
	h := s.handler()
	csrfRec := doSecuredFrontRequest(h, uid, http.MethodGet, "/api/csrf", nil, nil, "", nil)
	var csrfCookieObj *http.Cookie
	for _, c := range csrfRec.Result().Cookies() {
		if c.Name == csrfCookie {
			csrfCookieObj = c
		}
	}
	csrf := csrfCookieObj.Value

	// Case 1: broker delivery_unknown on step 1 -> HTTP 504 delivery_unknown, partial_delivery=false.
	mode.Store(1)
	rec1 := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/work/input", map[string]any{
		"text": "hello", "enter": true,
	}, csrfCookieObj, csrf, nil)
	if rec1.Code != http.StatusGatewayTimeout {
		t.Fatalf("step-1 delivery_unknown status=%d want=504 body=%s", rec1.Code, rec1.Body.String())
	}
	var resp1 struct {
		Error           string `json:"error"`
		PartialDelivery bool   `json:"partial_delivery"`
	}
	if err := json.Unmarshal(rec1.Body.Bytes(), &resp1); err != nil || resp1.Error != "delivery_unknown" || resp1.PartialDelivery {
		t.Fatalf("unexpected step-1 delivery_unknown body: %+v (%s)", resp1, rec1.Body.String())
	}

	// Case 2: broker delivery_unknown on step 2 -> HTTP 504 delivery_unknown, partial_delivery=true, bytes_sent=5.
	mode.Store(2)
	rec2 := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/work/input", map[string]any{
		"text": "hello", "enter": true,
	}, csrfCookieObj, csrf, nil)
	if rec2.Code != http.StatusGatewayTimeout {
		t.Fatalf("step-2 delivery_unknown status=%d want=504 body=%s", rec2.Code, rec2.Body.String())
	}
	var resp2 struct {
		Error           string `json:"error"`
		PartialDelivery bool   `json:"partial_delivery"`
		BytesSent       int    `json:"bytes_sent"`
	}
	if err := json.Unmarshal(rec2.Body.Bytes(), &resp2); err != nil || resp2.Error != "delivery_unknown" || !resp2.PartialDelivery || resp2.BytesSent != 5 {
		t.Fatalf("unexpected step-2 delivery_unknown body: %+v (%s)", resp2, rec2.Body.String())
	}
	if !step2SawExpectedPane.Load() {
		t.Fatalf("step 2 did not pass ExpectedPaneID=%%1 from step 1")
	}

	// Case 3: legacy broker without agent_input_pane_pin receives a single atomic send (no unpinned split).
	mode.Store(3)
	inputCallCount.Store(0)
	enterStepCount.Store(0)
	sawAtomicPayload.Store(false)
	s.agentInputEnterDelay = 2 * time.Second
	startLegacy := time.Now()
	rec3 := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/work/input", map[string]any{
		"text": "hello", "enter": true,
	}, csrfCookieObj, csrf, nil)
	if rec3.Code != http.StatusOK {
		t.Fatalf("legacy broker atomic send failed: status=%d body=%s", rec3.Code, rec3.Body.String())
	}
	if inputCallCount.Load() != 1 || enterStepCount.Load() != 0 || !sawAtomicPayload.Load() || time.Since(startLegacy) >= time.Second {
		t.Fatalf("legacy broker did not fall back to single atomic send: calls=%d enters=%d atomic=%v elapsed=%v",
			inputCallCount.Load(), enterStepCount.Load(), sawAtomicPayload.Load(), time.Since(startLegacy))
	}

	// Case 4: broker advertising agent_input_pane_pin but omitting Pane on step 1
	// MUST abort step 2 with partial_delivery=true rather than sending an unpinned CR.
	mode.Store(4)
	inputCallCount.Store(0)
	enterStepCount.Store(0)
	s.agentInputEnterDelay = 10 * time.Millisecond
	rec4 := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/work/input", map[string]any{
		"text": "hello", "enter": true,
	}, csrfCookieObj, csrf, nil)
	if rec4.Code != http.StatusBadGateway {
		t.Fatalf("missing Pane from capable broker status=%d want=502 body=%s", rec4.Code, rec4.Body.String())
	}
	var resp4 struct {
		Error           string `json:"error"`
		PartialDelivery bool   `json:"partial_delivery"`
		BytesSent       int    `json:"bytes_sent"`
	}
	if err := json.Unmarshal(rec4.Body.Bytes(), &resp4); err != nil || resp4.Error != "input_failed" || !resp4.PartialDelivery || resp4.BytesSent != 5 {
		t.Fatalf("unexpected missing-pane partial delivery response: %+v (%s)", resp4, rec4.Body.String())
	}
	if inputCallCount.Load() != 1 || enterStepCount.Load() != 0 {
		t.Fatalf("frontdoor sent unpinned step-2 Enter despite missing Pane: calls=%d enters=%d", inputCallCount.Load(), enterStepCount.Load())
	}
}

func TestAgentWaitPollsPinnedSnapshotWithoutRepeatedInventory(t *testing.T) {
	dir, err := os.MkdirTemp("/tmp", "pt-ag-wait-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })

	uid := uint32(os.Getuid())
	auth := proto.Authority{
		Realm:          "main",
		Server:         "default",
		UID:            uid,
		SelectorKind:   "socket_name",
		SelectorValue:  "default",
		BootID:         "11111111-2222-3333-4444-555555555555",
		ServerPID:      1234,
		ServerStart:    5678,
		SessionID:      "$1",
		SessionCreated: 1700000000,
	}

	var invCalls atomic.Int32
	var snapCalls atomic.Int32
	var advertiseFacts atomic.Bool
	advertiseFacts.Store(true)

	brokerSock := filepath.Join(dir, "broker.sock")
	ln, err := net.Listen("unix", brokerSock)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				for {
					frame, err := proto.ReadFrame(c)
					if err != nil || frame.Type != proto.FrameControl {
						return
					}
					ctrl, err := proto.DecodeControl(frame.Payload)
					if err != nil {
						return
					}
					switch ctrl.Type {
					case "hello":
						var caps []string
						if advertiseFacts.Load() {
							caps = []string{proto.BrokerCapabilitySnapshotFacts}
						}
						_ = writeControl(c, proto.Control{Type: "hello_ok", V: 1, Capabilities: caps})
					case "inventory":
						n := invCalls.Add(1)
						cmd := "sleep"
						panePath := "/srv/initial"
						if !advertiseFacts.Load() && n >= 3 {
							cmd = "sh"
							panePath = "/srv/legacy-refreshed"
						}
						_ = writeControl(c, proto.Control{
							Type: "inventory_ok",
							Servers: []proto.ServerInventory{{
								Label:  "default",
								Status: "ok",
								Sessions: []proto.Session{{
									Authority:   auth,
									Name:        "work",
									Width:       80,
									Height:      24,
									PaneCommand: cmd,
									PanePath:    panePath,
								}},
							}},
						})
					case "snapshot":
						n := snapCalls.Add(1)
						rows := 1
						meta := proto.Control{
							Type:        "snapshot_ok",
							Width:       80,
							Height:      24,
							Pane:        "%1",
							FrozenAt:    time.Now().UnixMilli(),
							Depth:       ctrl.Depth,
							HistoryRows: &rows,
						}
						if advertiseFacts.Load() {
							if ctrl.Mode != proto.BrokerCapabilitySnapshotFacts {
								_ = writeControl(c, proto.Control{Type: "error", Code: "bad_mode"})
								continue
							}
							if n < 3 {
								meta.PaneCommand = "sleep"
								meta.PanePath = "/srv/running"
							} else {
								meta.PaneCommand = "sh"
								meta.PanePath = "/srv/done"
							}
						}
						_ = writeControl(c, meta)
						outText := "prompt$\n"
						if n >= 3 {
							outText = "READY_LEGACY_MATCH\n"
						}
						_ = proto.WriteFrame(c, proto.FrameData, []byte(outText))
						_ = writeControl(c, proto.Control{Type: "snapshot_end"})
					default:
						return
					}
				}
			}(conn)
		}
	}()

	s, _ := newAgentTestFrontServer(t, dir, brokerSock)
	h := s.handler()
	csrfRec := doSecuredFrontRequest(h, uid, http.MethodGet, "/api/csrf", nil, nil, "", nil)
	var csrfCookieObj *http.Cookie
	for _, c := range csrfRec.Result().Cookies() {
		if c.Name == csrfCookie {
			csrfCookieObj = c
		}
	}
	csrf := csrfCookieObj.Value

	// 1. expect_command waits across 3 snapshot polls and matches WITHOUT repeating inventory!
	invCalls.Store(0)
	snapCalls.Store(0)
	rec1 := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/work/wait", map[string]any{
		"expect_command": "sh",
		"timeout_ms":     3000,
	}, csrfCookieObj, csrf, nil)
	if rec1.Code != http.StatusOK {
		t.Fatalf("wait expect_command failed: %d %s", rec1.Code, rec1.Body.String())
	}
	var w1 struct {
		Matched     bool   `json:"matched"`
		Reason      string `json:"reason"`
		PaneCommand string `json:"pane_command"`
		PanePath    string `json:"pane_path"`
	}
	if err := json.Unmarshal(rec1.Body.Bytes(), &w1); err != nil {
		t.Fatal(err)
	}
	if !w1.Matched || w1.Reason != "command" || w1.PaneCommand != "sh" || w1.PanePath != "/srv/done" {
		t.Fatalf("unexpected wait expect_command result: %+v", w1)
	}
	if gotInv, gotSnap := invCalls.Load(), snapCalls.Load(); gotInv != 1 || gotSnap < 3 {
		t.Fatalf("expect_command polled inventory=%d snapshot=%d, want inventory=1 snapshot>=3", gotInv, gotSnap)
	}

	// 2. command_changed_from also resolves from pinned snapshot facts with strictly 1 inventory!
	invCalls.Store(0)
	snapCalls.Store(0)
	rec2 := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/work/wait", map[string]any{
		"command_changed_from": "sleep",
		"timeout_ms":           3000,
	}, csrfCookieObj, csrf, nil)
	if rec2.Code != http.StatusOK {
		t.Fatalf("wait command_changed_from failed: %d %s", rec2.Code, rec2.Body.String())
	}
	var w2 struct {
		Matched     bool   `json:"matched"`
		Reason      string `json:"reason"`
		PaneCommand string `json:"pane_command"`
		PanePath    string `json:"pane_path"`
	}
	if err := json.Unmarshal(rec2.Body.Bytes(), &w2); err != nil {
		t.Fatal(err)
	}
	if !w2.Matched || w2.Reason != "command" || w2.PaneCommand != "sh" || w2.PanePath != "/srv/done" {
		t.Fatalf("unexpected wait command_changed_from result: %+v", w2)
	}
	if gotInv, gotSnap := invCalls.Load(), snapCalls.Load(); gotInv != 1 || gotSnap < 3 {
		t.Fatalf("command_changed_from polled inventory=%d snapshot=%d, want inventory=1 snapshot>=3", gotInv, gotSnap)
	}

	// 3. Backwards compatibility: older broker without snapshot_facts still succeeds via fallback.
	advertiseFacts.Store(false)
	invCalls.Store(0)
	snapCalls.Store(0)
	rec3 := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/work/wait", map[string]any{
		"expect_command": "sh",
		"timeout_ms":     3000,
	}, csrfCookieObj, csrf, nil)
	if rec3.Code != http.StatusOK {
		t.Fatalf("legacy wait fallback failed: %d %s", rec3.Code, rec3.Body.String())
	}
	var w3 struct {
		Matched     bool   `json:"matched"`
		PaneCommand string `json:"pane_command"`
		PanePath    string `json:"pane_path"`
	}
	if err := json.Unmarshal(rec3.Body.Bytes(), &w3); err != nil || !w3.Matched || w3.PaneCommand != "sh" || w3.PanePath != "/srv/legacy-refreshed" {
		t.Fatalf("unexpected legacy wait result: %+v body=%s", w3, rec3.Body.String())
	}

	// 4. Legacy broker text/match wait without snapshot_facts also refreshes pane_command and pane_path.
	invCalls.Store(0)
	snapCalls.Store(0)
	rec4 := doSecuredFrontRequest(h, uid, http.MethodPost, "/api/agent/v1/sessions/main/default/work/wait", map[string]any{
		"match":      "READY_LEGACY_MATCH",
		"timeout_ms": 3000,
	}, csrfCookieObj, csrf, nil)
	if rec4.Code != http.StatusOK {
		t.Fatalf("legacy match wait failed: %d %s", rec4.Code, rec4.Body.String())
	}
	var w4 struct {
		Matched     bool   `json:"matched"`
		Reason      string `json:"reason"`
		PaneCommand string `json:"pane_command"`
		PanePath    string `json:"pane_path"`
	}
	if err := json.Unmarshal(rec4.Body.Bytes(), &w4); err != nil || !w4.Matched || w4.Reason != "match" || w4.PaneCommand != "sh" || w4.PanePath != "/srv/legacy-refreshed" {
		t.Fatalf("legacy text wait returned stale pane metadata: %+v body=%s", w4, rec4.Body.String())
	}
}
