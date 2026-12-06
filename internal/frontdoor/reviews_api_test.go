package frontdoor

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"persea-terminal/internal/broker"
	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

func TestReviewsAndFileDetectEndToEnd(t *testing.T) {
	staticDir := writeTestStaticBundle(t, `<!doctype html><html><head><meta name="persea-style-nonce" content="__PERSEA_STYLE_NONCE__"></head><body></body></html>`)

	rootDir := t.TempDir()
	reviewParent, err := os.MkdirTemp("", "persea-rev-api-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(reviewParent) })
	reviewDir := filepath.Join(reviewParent, "r")
	if err := os.MkdirAll(reviewDir, 0o700); err != nil {
		t.Fatal(err)
	}
	scriptPath := filepath.Join(rootDir, "tool")
	scriptBody := "#!/usr/bin/env python3\ndef answer():\n    return 41\n"
	if err := os.WriteFile(scriptPath, []byte(scriptBody), 0o600); err != nil {
		t.Fatal(err)
	}
	specPath := filepath.Join(rootDir, "plan.md")
	specBody := "# Plan\n\nKeep latency below 50ms.\n"
	if err := os.WriteFile(specPath, []byte(specBody), 0o600); err != nil {
		t.Fatal(err)
	}

	sockDir, err := os.MkdirTemp("", "prv")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(sockDir) })
	sockPath := filepath.Join(sockDir, "b.sock")
	ln, err := net.Listen("unix", sockPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })

	go func() {
		_ = broker.Serve(ln, config.Broker{
			Realm:              "r",
			FrontUID:           uint32(os.Getuid()),
			FrontUIDConfigured: true,
			Servers:            []config.TmuxServer{{Label: "s", SocketName: "s"}},
			ReviewDir:          reviewDir,
			FileBrowser: &config.FileBrowser{
				Enabled: true,
				Reviews: true,
				Roots:   []config.FileBrowserRoot{{Label: "work", Path: rootDir}},
			},
		})
	}()

	cfg := ergoFrontConfig(t)
	cfg.Realms = []config.Realm{{
		Name:                "r",
		Socket:              sockPath,
		BrokerUID:           uint32(os.Getuid()),
		BrokerUIDConfigured: true,
		FileBrowser:         true,
		Reviews:             true,
	}}
	s := newServer(cfg, staticDir, cfg.Ingress.CanonicalHost)

	// 1. HTML document advertises persea-review-realms meta tag.
	docResp := ergoRequest(t, s, http.MethodGet, "http://localhost/file", "", nil, nil)
	if docResp.Code != http.StatusOK || !strings.Contains(docResp.Body.String(), `<meta name="persea-review-realms" content="r">`) {
		t.Fatalf("missing persea-review-realms meta tag: status=%d body=%s", docResp.Code, docResp.Body.String())
	}

	// 2. Raw preview header carries server-detected shebang language (python).
	rawResp := ergoRequest(t, s, http.MethodGet, "http://localhost/api/files/raw?realm=r&inline_text=1&path="+url.QueryEscape(scriptPath), "", nil, nil)
	if rawResp.Code != http.StatusOK || rawResp.Header().Get("X-Persea-File-Syntax-Lang") != "python" {
		t.Fatalf("expected X-Persea-File-Syntax-Lang=python, status=%d headers=%v", rawResp.Code, rawResp.Header())
	}

	// 3. /api/files/detect returns fast detection cleanly.
	detResp := ergoRequest(t, s, http.MethodGet, "http://localhost/api/files/detect?realm=r&path="+url.QueryEscape(scriptPath), "", nil, nil)
	if detResp.Code != http.StatusOK || !strings.Contains(detResp.Body.String(), `"syntax_language":"python"`) {
		t.Fatalf("unexpected /api/files/detect: status=%d body=%s", detResp.Code, detResp.Body.String())
	}

	// 4. Browser GET /api/files/reviews starts empty at rev 0.
	get0 := ergoRequest(t, s, http.MethodGet, "http://localhost/api/files/reviews?realm=r&path="+url.QueryEscape(specPath), "", nil, nil)
	if get0.Code != http.StatusOK || get0.Header().Get("ETag") != `"rev-0"` {
		t.Fatalf("initial get reviews: status=%d etag=%q body=%s", get0.Code, get0.Header().Get("ETag"), get0.Body.String())
	}

	// 5. Browser POST /api/files/reviews/mutate creates a source-bound suggestion.
	sum := sha256.Sum256([]byte(specBody))
	shaHex := hex.EncodeToString(sum[:])
	start := strings.Index(specBody, "50ms")
	mutBody, _ := json.Marshal(map[string]any{
		"realm":  "r",
		"path":   specPath,
		"action": "create",
		"op_id":  "op-browser-1",
		"anchor": map[string]any{
			"kind": "quote", "exact": "50ms", "prefix": "below ", "suffix": ".", "start_line": 3, "end_line": 3,
		},
		"source_span": map[string]any{
			"base_sha256": shaHex, "start_byte": start, "end_byte": start + 4, "original_text": "50ms", "line_start": 3, "line_end": 3,
		},
		"comment":    "Tighten SLO target",
		"suggestion": "25ms",
	})
	createResp := ergoRequest(t, s, http.MethodPost, "http://localhost/api/files/reviews/mutate", "application/json", bytes.NewReader(mutBody), func(req *http.Request) {
		req.Header.Set("If-Match", `"rev-0"`)
	})
	if createResp.Code != http.StatusOK {
		t.Fatalf("browser create failed: status=%d body=%s", createResp.Code, createResp.Body.String())
	}
	var created proto.ReviewMutateResponse
	if err := json.Unmarshal(createResp.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	if created.Document == nil || created.Document.Revision != 1 || created.ThreadID == "" {
		t.Fatalf("unexpected created doc: %+v", created)
	}

	// 6. Stale If-Match returns HTTP 412 Precondition Failed.
	staleBody, _ := json.Marshal(map[string]any{
		"realm": "r", "path": specPath, "action": "reply", "op_id": "op-browser-stale",
		"thread_id": created.ThreadID, "body": "stale",
	})
	staleResp := ergoRequest(t, s, http.MethodPost, "http://localhost/api/files/reviews/mutate", "application/json", bytes.NewReader(staleBody), func(req *http.Request) {
		req.Header.Set("If-Match", `"rev-0"`)
	})
	if staleResp.Code != http.StatusPreconditionFailed {
		t.Fatalf("expected 412 on stale If-Match, got %d body=%s", staleResp.Code, staleResp.Body.String())
	}

	// 6b. Destructive revise/delete without If-Match/expected_revision is refused with 412.
	noIfMatchRevise, _ := json.Marshal(map[string]any{
		"realm": "r", "path": specPath, "action": "revise", "op_id": "op-no-ifmatch",
		"thread_id": created.ThreadID, "comment": "overwrite blindly",
	})
	noIfMatchResp := ergoRequest(t, s, http.MethodPost, "http://localhost/api/files/reviews/mutate", "application/json", bytes.NewReader(noIfMatchRevise), nil)
	if noIfMatchResp.Code != http.StatusPreconditionFailed {
		t.Fatalf("expected 412 on revise without If-Match, got %d body=%s", noIfMatchResp.Code, noIfMatchResp.Body.String())
	}

	// 7. Agent API (authenticated via SO_PEERCRED context) lists, shows md+critic, replies, and resolves!
	agentHandler := s.agentSocketHandler()
	doAgent := func(method, target string, payload any) *httptest.ResponseRecorder {
		var rbody *bytes.Reader
		if payload != nil {
			b, _ := json.Marshal(payload)
			rbody = bytes.NewReader(b)
		} else {
			rbody = bytes.NewReader(nil)
		}
		req := httptest.NewRequest(method, "http://localhost"+target, rbody)
		req = req.WithContext(context.WithValue(req.Context(), agentPeerKey{}, agentPeerIdentity{uid: uint32(os.Getuid())}))
		if payload != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		rec := httptest.NewRecorder()
		agentHandler.ServeHTTP(rec, req)
		return rec
	}

	listRec := doAgent(http.MethodGet, "/api/agent/v1/reviews?open=1", nil)
	if listRec.Code != http.StatusOK || !strings.Contains(listRec.Body.String(), specPath) {
		t.Fatalf("agent list failed: status=%d body=%s", listRec.Code, listRec.Body.String())
	}

	showRec := doAgent(http.MethodGet, "/api/agent/v1/reviews/doc?format=critic&path="+url.QueryEscape(specPath), nil)
	var showOut proto.ReviewGetResponse
	if showRec.Code != http.StatusOK || json.Unmarshal(showRec.Body.Bytes(), &showOut) != nil || !strings.Contains(showOut.CriticMD, "{~~50ms~>25ms~~}") {
		t.Fatalf("agent show critic failed: status=%d critic=%q body=%s", showRec.Code, showOut.CriticMD, showRec.Body.String())
	}

	replyRec := doAgent(http.MethodPost, "/api/agent/v1/reviews/reply", map[string]any{
		"path": specPath, "thread_id": created.ThreadID, "body": "Updated to 25ms in plan.md", "display_name": "codex",
	})
	if replyRec.Code != http.StatusOK {
		t.Fatalf("agent reply failed: status=%d body=%s", replyRec.Code, replyRec.Body.String())
	}

	// Verify agent reply carries server-derived actor_type=agent and actor_id=uid:<uid>.
	var replyOut proto.ReviewMutateResponse
	if err := json.Unmarshal(replyRec.Body.Bytes(), &replyOut); err != nil {
		t.Fatal(err)
	}
	if len(replyOut.Document.Threads[0].Replies) != 1 || replyOut.Document.Threads[0].Replies[0].Author.ActorType != "agent" {
		t.Fatalf("expected server-derived agent actor, got %+v", replyOut.Document.Threads[0].Replies)
	}

	resolveRec := doAgent(http.MethodPost, "/api/agent/v1/reviews/resolve", map[string]any{
		"path": specPath, "thread_id": created.ThreadID, "body": "Done",
	})
	if resolveRec.Code != http.StatusOK {
		t.Fatalf("agent resolve failed: status=%d body=%s", resolveRec.Code, resolveRec.Body.String())
	}

	// 8. Different SO_PEERCRED UID cannot access another realm's reviews.
	otherReq := httptest.NewRequest(http.MethodGet, "http://localhost/api/agent/v1/reviews/doc?realm=r&path="+url.QueryEscape(specPath), nil)
	otherReq = otherReq.WithContext(context.WithValue(otherReq.Context(), agentPeerKey{}, agentPeerIdentity{uid: uint32(os.Getuid()) + 1}))
	otherRec := httptest.NewRecorder()
	agentHandler.ServeHTTP(otherRec, otherReq)
	if otherRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for cross-UID agent review access, got %d body=%s", otherRec.Code, otherRec.Body.String())
	}
}
