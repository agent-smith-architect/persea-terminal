package frontdoor

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCapabilitiesAPIContract(t *testing.T) {
	staticDir := t.TempDir()
	docHTML := `<!doctype html><html><head><meta name="persea-style-nonce" content="__PERSEA_STYLE_NONCE__"></head><body></body></html>`
	if err := os.WriteFile(filepath.Join(staticDir, "index.html"), []byte(docHTML), 0o600); err != nil {
		t.Fatal(err)
	}

	cfg := ergoFrontConfig(t)
	s := newServer(cfg, staticDir, cfg.Ingress.CanonicalHost)

	unconfigured := ergoRequest(t, s, http.MethodGet, "http://localhost/api/capabilities", "", nil, nil)
	if unconfigured.Code != http.StatusOK || unconfigured.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("unconfigured=%d headers=%v body=%s", unconfigured.Code, unconfigured.Header(), unconfigured.Body.String())
	}
	var got capabilitiesResponse
	if err := json.Unmarshal(unconfigured.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if got.FilePreviewURL != "" {
		t.Fatalf("expected empty file_preview_url, got %q", got.FilePreviewURL)
	}
	docUnconfigured := ergoRequest(t, s, http.MethodGet, "http://localhost/terminal?engine=unified-dev", "", nil, nil)
	if docUnconfigured.Code != http.StatusOK || strings.Contains(docUnconfigured.Body.String(), "persea-file-preview-url") {
		t.Fatalf("unconfigured doc unexpectedly carried file preview meta: %d %s", docUnconfigured.Code, docUnconfigured.Body.String())
	}

	cfg.FilePreviewURL = "https://files.example.ts.net:8384/browse/open"
	s2 := newServer(cfg, staticDir, cfg.Ingress.CanonicalHost)
	configured := ergoRequest(t, s2, http.MethodGet, "http://localhost/api/capabilities", "", nil, nil)
	if configured.Code != http.StatusOK || configured.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("configured=%d headers=%v body=%s", configured.Code, configured.Header(), configured.Body.String())
	}
	got = capabilitiesResponse{}
	if err := json.Unmarshal(configured.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode configured: %v", err)
	}
	if got.FilePreviewURL != cfg.FilePreviewURL {
		t.Fatalf("got %q want %q", got.FilePreviewURL, cfg.FilePreviewURL)
	}
	docConfigured := ergoRequest(t, s2, http.MethodGet, "http://localhost/terminal?engine=unified-dev", "", nil, nil)
	wantMeta := `<meta name="persea-file-preview-url" content="https://files.example.ts.net:8384/browse/open">`
	if docConfigured.Code != http.StatusOK || !strings.Contains(docConfigured.Body.String(), wantMeta) {
		t.Fatalf("configured doc missing meta tag: %d %s", docConfigured.Code, docConfigured.Body.String())
	}

	badQuery := ergoRequest(t, s2, http.MethodGet, "http://localhost/api/capabilities?x=1", "", nil, nil)
	if badQuery.Code != http.StatusBadRequest {
		t.Fatalf("query status=%d want 400", badQuery.Code)
	}

	wrongUser := ergoRequest(t, s2, http.MethodGet, "http://localhost/api/capabilities", "", nil, func(r *http.Request) {
		r.Header.Set("Tailscale-User-Login", "intruder@example.invalid")
	})
	if wrongUser.Code != http.StatusForbidden {
		t.Fatalf("wrong user status=%d want 403", wrongUser.Code)
	}
}
