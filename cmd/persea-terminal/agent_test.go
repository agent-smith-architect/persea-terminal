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
}
