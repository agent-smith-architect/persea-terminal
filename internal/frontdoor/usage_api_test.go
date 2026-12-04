package frontdoor

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestUsageAPIContract(t *testing.T) {
	staticDir := t.TempDir()
	docHTML := `<!doctype html><html><head><meta name="persea-style-nonce" content="__PERSEA_STYLE_NONCE__"></head><body></body></html>`
	if err := os.WriteFile(filepath.Join(staticDir, "index.html"), []byte(docHTML), 0o600); err != nil {
		t.Fatal(err)
	}

	// Unconfigured: /api/usage returns enabled=false, document omits meta tag.
	cfgOff := ergoFrontConfig(t)
	sOff := newServer(cfgOff, staticDir, cfgOff.Ingress.CanonicalHost)
	offResp := ergoRequest(t, sOff, http.MethodGet, "http://localhost/api/usage", "", nil, nil)
	if offResp.Code != http.StatusOK || offResp.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("off=%d headers=%v body=%s", offResp.Code, offResp.Header(), offResp.Body.String())
	}
	var gotOff usageAPIResponse
	if err := json.Unmarshal(offResp.Body.Bytes(), &gotOff); err != nil {
		t.Fatalf("decode off: %v", err)
	}
	if gotOff.Enabled || len(gotOff.Providers) != 0 {
		t.Fatalf("expected disabled empty response, got %+v", gotOff)
	}
	docOff := ergoRequest(t, sOff, http.MethodGet, "http://localhost/", "", nil, nil)
	if strings.Contains(docOff.Body.String(), "persea-usage-gauge") {
		t.Fatalf("unconfigured doc unexpectedly carried usage gauge meta")
	}

	// Configured directory with flat legacy, extensible multi-window, unauthenticated,
	// stale error (raw internal error must NOT echo), symlink (refused), and junk file.
	usageDir := t.TempDir()
	freshTS := time.Now().UTC().Add(-2 * time.Minute).Format(time.RFC3339)
	staleTS := time.Now().UTC().Add(-2 * time.Hour).Format(time.RFC3339)
	resetTS := time.Now().UTC().Add(3 * time.Hour).Format(time.RFC3339)

	files := map[string]string{
		"codex_current.json": `{
			"ts": "` + freshTS + `",
			"provider": "codex",
			"status": "ok",
			"plan": "pro",
			"session": {"available": false, "used_pct": null},
			"weekly": {"available": true, "used_pct": 45, "resets_at": "` + resetTS + `", "resets_in": "3h00m"}
		}`,
		"antigravity_current.json": `{
			"ts": "` + freshTS + `",
			"provider": "antigravity",
			"label": "Antigravity",
			"status": "ok",
			"windows": [
				{"id": "gemini-5h", "label": "Gemini 5h", "used_pct": 17.6, "window_seconds": 18000.0, "resets_at": "` + resetTS + `"},
				{"id": "gemini-weekly", "label": "Gemini Weekly", "used_pct": 65.9, "resets_at": "` + resetTS + `"},
				{"id": "custom-15h", "label": "Burst 15h", "used_pct": 20.0, "resets_at": "` + resetTS + `"}
			]
		}`,
		"cursor_current.json": `{
			"ts": "` + freshTS + `",
			"provider": "cursor",
			"label": "Cursor",
			"status": "unauthenticated",
			"reason": "not_signed_in",
			"error": "secret-internal-path /home/x/cookie"
		}`,
		"claude_current.json": `{
			"ts": "` + freshTS + `",
			"_usage_updated_at": "` + staleTS + `",
			"provider": "claude",
			"status": "ok",
			"stale": true,
			"reason": "awaiting_refresh",
			"plan": "team",
			"session": {"used_pct": 12.0, "resets_at": "` + resetTS + `"},
			"error": "Access token expired; awaiting CLI refresh (internal detail)"
		}`,
		"claude-work_current.json": `{
			"ts": "` + freshTS + `",
			"provider": "claude",
			"label": "Claude Work",
			"status": "error",
			"error": "Token expired 5m ago (deferring to running CLI)"
		}`,
		"ignored.json": `{"provider":"ignored","status":"ok"}`,
	}
	for name, body := range files {
		if err := os.WriteFile(filepath.Join(usageDir, name), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	outsideFile := filepath.Join(t.TempDir(), "escape.json")
	if err := os.WriteFile(outsideFile, []byte(`{"ts":"`+freshTS+`","provider":"escape","status":"ok","weekly":{"available":true,"used_pct":10}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outsideFile, filepath.Join(usageDir, "escape_current.json")); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Mkfifo(filepath.Join(usageDir, "pipe_current.json"), 0o600); err != nil {
		t.Fatal(err)
	}

	cfgOn := ergoFrontConfig(t)
	cfgOn.UsageGaugeDir = usageDir
	sOn := newServer(cfgOn, staticDir, cfgOn.Ingress.CanonicalHost)

	docOn := ergoRequest(t, sOn, http.MethodGet, "http://localhost/", "", nil, nil)
	if !strings.Contains(docOn.Body.String(), `<meta name="persea-usage-gauge" content="1">`) {
		t.Fatalf("configured doc missing usage gauge meta: %s", docOn.Body.String())
	}
	capResp := ergoRequest(t, sOn, http.MethodGet, "http://localhost/api/capabilities", "", nil, nil)
	if !strings.Contains(capResp.Body.String(), `"usage_gauge":true`) {
		t.Fatalf("capabilities missing usage_gauge: %s", capResp.Body.String())
	}

	onResp := ergoRequest(t, sOn, http.MethodGet, "http://localhost/api/usage", "", nil, nil)
	if onResp.Code != http.StatusOK || onResp.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("on=%d headers=%v body=%s", onResp.Code, onResp.Header(), onResp.Body.String())
	}
	if strings.Contains(onResp.Body.String(), "secret-internal-path") || strings.Contains(onResp.Body.String(), "internal detail") {
		t.Fatalf("usage API leaked raw internal error text: %s", onResp.Body.String())
	}

	var got usageAPIResponse
	if err := json.Unmarshal(onResp.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode on: %v", err)
	}
	if !got.Enabled || len(got.Providers) != 5 {
		t.Fatalf("expected 5 regular providers (multi-account preserved, symlink excluded), got %+v", got)
	}
	byID := map[string]usageProviderResponse{}
	for _, p := range got.Providers {
		byID[p.ID] = p
	}
	if _, leaked := byID["escape"]; leaked {
		t.Fatal("symlink provider was read")
	}
	if codex := byID["codex"]; codex.Status != "ok" || codex.Stale || codex.Plan != "pro" || len(codex.Windows) != 1 || codex.Windows[0].UsedPct != 45 || codex.Windows[0].RemainingPct != 55 || codex.Windows[0].WindowSeconds != 7*24*3600 {
		t.Fatalf("unexpected codex: %+v", codex)
	}
	if agy := byID["antigravity"]; agy.Status != "ok" || agy.Stale || len(agy.Windows) != 3 || agy.Windows[0].WindowSeconds != 5*3600 || agy.Windows[1].UsedPct != 65.9 || agy.Windows[1].RemainingPct != 34.1 || agy.Windows[1].WindowSeconds != 7*24*3600 || agy.Windows[2].WindowSeconds != 0 {
		t.Fatalf("unexpected antigravity (18000.0 float-int should parse; 15h must not match 5h): %+v", agy)
	}
	if cur := byID["cursor"]; cur.Status != "unauthenticated" || cur.Reason != "not_signed_in" {
		t.Fatalf("unexpected cursor: %+v", cur)
	}
	if claude := byID["claude"]; claude.Status != "ok" || !claude.Stale || claude.Reason != "awaiting_refresh" || claude.UpdatedAt != staleTS || len(claude.Windows) != 1 || claude.Windows[0].UsedPct != 12 {
		t.Fatalf("unexpected claude last-known-good stale snapshot: %+v", claude)
	}
	if cw := byID["claude-work"]; cw.Label != "Claude Work" || cw.Status != "error" || cw.Reason != "error" {
		t.Fatalf("unexpected claude-work (must not coerce substring 'expired' into session_expired): %+v", cw)
	}

	// Reject query params and unauthorized users.
	if q := ergoRequest(t, sOn, http.MethodGet, "http://localhost/api/usage?x=1", "", nil, nil); q.Code != http.StatusBadRequest {
		t.Fatalf("query status=%d want 400", q.Code)
	}
	if forbid := ergoRequest(t, sOn, http.MethodGet, "http://localhost/api/usage", "", nil, func(r *http.Request) {
		r.Header.Set("Tailscale-User-Login", "intruder@example.invalid")
	}); forbid.Code != http.StatusForbidden {
		t.Fatalf("wrong user status=%d want 403", forbid.Code)
	}
}
