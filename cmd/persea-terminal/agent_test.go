package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRunAgentCommandCSRFAndTargetResolution(t *testing.T) {
	var csrfMinted string
	var gotInputPath string
	var gotInputBody map[string]any

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/api/csrf":
			csrfMinted = "test-csrf-token-value"
			http.SetCookie(w, &http.Cookie{Name: agentCSRFCookieName, Value: csrfMinted, Path: "/"})
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodGet && r.URL.Path == "/api/agent/v1/overview":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"version": 1,
				"realms": []any{
					map[string]any{
						"name":         "main",
						"display_name": "Main",
						"servers": []any{
							map[string]any{
								"label":  "default",
								"status": "ok",
								"sessions": []any{
									map[string]any{
										"realm":        "main",
										"server":       "default",
										"session_id":   "$1",
										"name":         "api",
										"alias":        "Backend API",
										"pane_command": "go",
										"pane_path":    "/srv/api",
									},
								},
							},
						},
					},
				},
				"workflows": []any{
					map[string]any{
						"workspace_id": "0123456789abcdef0123456789abcdef",
						"name":         "Dev",
						"description":  "Core workflow",
						"tags":         []string{"go"},
						"revision":     1,
						"members": []any{
							map[string]any{
								"realm":        "main",
								"server":       "default",
								"name":         "api",
								"role":         "server",
								"live":         true,
								"pane_command": "go",
							},
						},
					},
				},
			})
		case r.Method == http.MethodPost && strings.HasPrefix(r.URL.Path, "/api/agent/v1/sessions/") && strings.HasSuffix(r.URL.Path, "/input"):
			if r.Header.Get("X-Persea-CSRF") != csrfMinted {
				http.Error(w, "missing csrf", http.StatusForbidden)
				return
			}
			if r.Header.Get("Sec-Fetch-Site") != "same-origin" || r.Header.Get("Origin") == "" {
				http.Error(w, "missing origin", http.StatusForbidden)
				return
			}
			gotInputPath = r.URL.Path
			_ = json.NewDecoder(r.Body).Decode(&gotInputBody)
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "bytes_sent": 4})
		case r.Method == http.MethodGet && r.URL.Path == "/api/agent/v1/sessions/main/default/api/snapshot":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"text": "ready>\n"})
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()

	var stdout, stderr bytes.Buffer
	if err := runAgentCommand([]string{"--url", ts.URL, "overview"}, &stdout, &stderr); err != nil {
		t.Fatalf("overview failed: %v (%s)", err, stderr.String())
	}
	if !strings.Contains(stdout.String(), "Backend API") || !strings.Contains(stdout.String(), "Dev") {
		t.Fatalf("unexpected overview output: %s", stdout.String())
	}

	// Resolve target by workflow:role and verify automatic CSRF handshake on POST send.
	stdout.Reset()
	stderr.Reset()
	if err := runAgentCommand([]string{"--url", ts.URL, "send", "Dev:server", "--text", "pwd", "--enter", "--expect-command", "go"}, &stdout, &stderr); err != nil {
		t.Fatalf("send failed: %v (%s)", err, stderr.String())
	}
	if gotInputPath != "/api/agent/v1/sessions/main/default/api/input" {
		t.Fatalf("wrong resolved path: %q", gotInputPath)
	}
	if gotInputBody["text"] != "pwd" || gotInputBody["enter"] != true || gotInputBody["expect_command"] != "go" || gotInputBody["expected_session_id"] != "$1" {
		t.Fatalf("unexpected input payload: %+v", gotInputBody)
	}

	// Resolve target by alias on read.
	stdout.Reset()
	if err := runAgentCommand([]string{"--url", ts.URL, "read", "Backend API"}, &stdout, &stderr); err != nil {
		t.Fatalf("read by alias failed: %v", err)
	}
	if strings.TrimSpace(stdout.String()) != "ready>" {
		t.Fatalf("unexpected read output: %q", stdout.String())
	}
}

func TestAgentClientSecurityAndFailClosedResolution(t *testing.T) {
	// #13: Refuse plaintext http:// for non-loopback endpoints.
	if _, err := newAgentClient("", "http://terminal.example.invalid", ""); err == nil {
		t.Fatalf("expected plaintext non-loopback http:// to be refused")
	}
	if _, err := newAgentClient("", "https://terminal.example.invalid", ""); err != nil {
		t.Fatalf("expected https:// to be accepted: %v", err)
	}

	// #9: Name-vs-role collision fails closed as ambiguous, and incomplete overview refuses shorthand.
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/csrf":
			http.SetCookie(w, &http.Cookie{Name: agentCSRFCookieName, Value: "tok", Path: "/"})
			w.WriteHeader(http.StatusNoContent)
		case "/api/agent/v1/overview":
			w.Header().Set("Content-Type", "application/json")
			if r.Header.Get("X-Test-Mode") == "incomplete" {
				_ = json.NewEncoder(w).Encode(map[string]any{
					"version": 1,
					"realms": []any{
						map[string]any{"name": "down", "error": "broker down", "servers": []any{}},
						map[string]any{"name": "main", "servers": []any{
							map[string]any{"label": "default", "status": "ok", "sessions": []any{
								map[string]any{"realm": "main", "server": "default", "session_id": "$1", "name": "api"},
							}},
						}},
					},
				})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"version": 1,
				"realms": []any{
					map[string]any{"name": "main", "servers": []any{
						map[string]any{"label": "default", "status": "ok", "sessions": []any{
							map[string]any{"realm": "main", "server": "default", "session_id": "$1", "name": "api"},
							map[string]any{"realm": "main", "server": "default", "session_id": "$2", "name": "worker", "role": "api"},
						}},
					}},
				},
			})
		case "/api/agent/v1/sessions/main/default/api/input":
			// #10: 504 delivery_unknown must report unknown outcome, never "refused".
			w.WriteHeader(http.StatusGatewayTimeout)
			_, _ = w.Write([]byte(`{"error":"delivery_unknown"}`))
		case "/api/agent/v1/sessions/main/default/worker/input":
			// Partial delivery (step 1 written, step 2 aborted) must never say "send refused".
			w.WriteHeader(http.StatusConflict)
			_, _ = w.Write([]byte(`{"error":"human_active","partial_delivery":true,"bytes_sent":2,"detail":"input text was delivered, but operator became active before Enter was sent; inspect session output before retrying","retry_after_ms":5000}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()

	var stdout, stderr bytes.Buffer
	err := runAgentCommand([]string{"--url", ts.URL, "read", "api"}, &stdout, &stderr)
	if err == nil || !strings.Contains(err.Error(), "ambiguous") {
		t.Fatalf("expected name-vs-role ambiguity error, got: %v", err)
	}

	err = runAgentCommand([]string{"--url", ts.URL, "send", "main/default/api", "--text", "hi", "--enter"}, &stdout, &stderr)
	if err == nil || !strings.Contains(err.Error(), "outcome unknown") || strings.Contains(err.Error(), "send refused") {
		t.Fatalf("expected delivery_unknown wording on HTTP 504, got: %v", err)
	}

	err = runAgentCommand([]string{"--url", ts.URL, "send", "main/default/worker", "--text", "hi", "--enter"}, &stdout, &stderr)
	if err == nil || !strings.Contains(err.Error(), "partially delivered") || !strings.Contains(err.Error(), "text delivered, Enter not confirmed") || strings.Contains(err.Error(), "send refused") {
		t.Fatalf("expected partial-delivery wording on partial HTTP 409, got: %v", err)
	}

	// Verify delivery_unknown JSON error (even on non-504 or 504 with partial_delivery) never says "send refused".
	tsUnknown := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/csrf":
			http.SetCookie(w, &http.Cookie{Name: agentCSRFCookieName, Value: "tok-test", Path: "/"})
			w.WriteHeader(http.StatusNoContent)
		case "/api/agent/v1/sessions/main/default/step1/input":
			// Use non-504 HTTP status so the JSON error=="delivery_unknown" check
			// (not only status==504) is directly exercised.
			w.WriteHeader(http.StatusBadGateway)
			_, _ = w.Write([]byte(`{"error":"delivery_unknown","detail":"input was dispatched to tmux"}`))
		case "/api/agent/v1/sessions/main/default/step2/input":
			w.WriteHeader(http.StatusGatewayTimeout)
			_, _ = w.Write([]byte(`{"error":"delivery_unknown","partial_delivery":true,"bytes_sent":5}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer tsUnknown.Close()
	err = runAgentCommand([]string{"--url", tsUnknown.URL, "send", "main/default/step1", "--text", "hello", "--enter"}, &stdout, &stderr)
	if err == nil || !strings.Contains(err.Error(), "outcome unknown") || strings.Contains(err.Error(), "send refused") {
		t.Fatalf("step-1 delivery_unknown wording mismatch: %v", err)
	}
	err = runAgentCommand([]string{"--url", tsUnknown.URL, "send", "main/default/step2", "--text", "hello", "--enter"}, &stdout, &stderr)
	if err == nil || !strings.Contains(err.Error(), "partially delivered") || strings.Contains(err.Error(), "send refused") {
		t.Fatalf("step-2 partial delivery_unknown wording mismatch: %v", err)
	}
}

func TestRunAgentCommandClipboardLargeText(t *testing.T) {
	const id = "0123456789abcdef0123456789abcdef"
	text := strings.Repeat("large line\n", 1<<19) // 5.5 MiB, above the JSON reply bound
	oversized := false
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/agent/v1/clipboard/" + id + "/text":
			_, _ = w.Write([]byte(text))
		case "/api/agent/v1/clipboard":
			if oversized {
				_, _ = w.Write(bytes.Repeat([]byte(" "), agentResponseMaxBytes+1))
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"items": []any{map[string]any{"id": id, "kind": "clip", "body": "", "body_bytes": len(text), "body_preview": "large\nline", "preview": "large line"}}})
		default:
			http.Error(w, `{"error":"clipboard_item_not_found"}`, http.StatusNotFound)
		}
	}))
	defer ts.Close()
	run := func(args ...string) (string, error) {
		var stdout, stderr bytes.Buffer
		err := runAgentCommand(append([]string{"--url", ts.URL, "clipboard"}, args...), &stdout, &stderr)
		return stdout.String(), err
	}
	if out, err := run("list"); err != nil || !strings.Contains(out, "large line (5632 KiB; read it with clipboard get)") {
		t.Fatalf("list=%q %v", out, err)
	}
	if out, err := run("get", id); err != nil || out != text {
		t.Fatalf("get returned %d bytes: %v", len(out), err)
	}
	if _, err := run("get", "missing"); err == nil || !strings.Contains(err.Error(), "404") {
		t.Fatalf("missing item: %v", err)
	}
	if _, err := run("get"); err == nil || !strings.Contains(err.Error(), "usage") {
		t.Fatalf("no id: %v", err)
	}
	oversized = true
	if out, err := run("list", "--json"); err == nil || out != "" || !strings.Contains(err.Error(), "larger than 4 MiB") {
		t.Fatalf("a cut reply was accepted: %d bytes %v", len(out), err)
	}
}
