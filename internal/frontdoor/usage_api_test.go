package frontdoor

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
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
				{"id": "gemini-5h", "label": "Gemini 5h", "used_pct": 17.6, "resets_at": "` + resetTS + `"},
				{"id": "gemini-weekly", "label": "Gemini Weekly", "used_pct": 65.9, "resets_at": "` + resetTS + `"}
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
			"ts": "` + staleTS + `",
			"provider": "claude",
			"status": "error",
			"plan": "team",
			"error": "HTTP 429: rate_limit_error internal detail"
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
	if !got.Enabled || len(got.Providers) != 4 {
		t.Fatalf("expected 4 regular providers (symlink excluded), got %+v", got)
	}
	byID := map[string]usageProviderResponse{}
	for _, p := range got.Providers {
		byID[p.ID] = p
	}
	if _, leaked := byID["escape"]; leaked {
		t.Fatal("symlink provider was read")
	}
	if codex := byID["codex"]; codex.Status != "ok" || codex.Stale || codex.Plan != "pro" || len(codex.Windows) != 1 || codex.Windows[0].UsedPct != 45 {
		t.Fatalf("unexpected codex: %+v", codex)
	}
	if agy := byID["antigravity"]; agy.Status != "ok" || agy.Stale || len(agy.Windows) != 2 || agy.Windows[1].UsedPct != 65.9 {
		t.Fatalf("unexpected antigravity: %+v", agy)
	}
	if cur := byID["cursor"]; cur.Status != "unauthenticated" || cur.Reason != "not_signed_in" {
		t.Fatalf("unexpected cursor: %+v", cur)
	}
	if claude := byID["claude"]; claude.Status != "error" || !claude.Stale || claude.Reason != "rate_limited" {
		t.Fatalf("unexpected claude: %+v", claude)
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
