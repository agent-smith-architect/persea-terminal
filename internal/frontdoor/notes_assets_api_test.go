package frontdoor

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"persea-terminal/internal/broker"
	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

func makeFrontdoorTestPNG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetRGBA(x, y, color.RGBA{R: 30, G: 120, B: 200, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("png.Encode: %v", err)
	}
	return buf.Bytes()
}

func TestNotesAssetsAPIEndToEnd(t *testing.T) {
	staticDir := writeTestStaticBundle(t, `<!doctype html><html><head><meta name="persea-style-nonce" content="__PERSEA_STYLE_NONCE__"></head><body></body></html>`)

	notesParent, err := os.MkdirTemp("", "persea-notes-assets-api-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(notesParent) })
	notesDir := filepath.Join(notesParent, "r")
	if err := os.MkdirAll(notesDir, 0o700); err != nil {
		t.Fatal(err)
	}

	sockDir, err := os.MkdirTemp("", "pnaa")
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
			NotesRoot:          notesParent,
			NotesDir:           notesDir,
		})
	}()

	cfg := ergoFrontConfig(t)
	cfg.NotesRoot = notesParent
	cfg.ImageUploadMaxBytes = proto.MaxImage
	cfg.Realms = []config.Realm{{
		Name:                "r",
		Socket:              sockPath,
		BrokerUID:           uint32(os.Getuid()),
		BrokerUIDConfigured: true,
		Notes:               true,
	}}
	s := newServer(cfg, staticDir, cfg.Ingress.CanonicalHost)

	// 1. HTML document advertises persea-note-image-max-bytes when notes & image uploads are enabled.
	docResp := ergoRequest(t, s, http.MethodGet, "http://localhost/workspace", "", nil, nil)
	if !strings.Contains(docResp.Body.String(), `<meta name="persea-note-image-max-bytes" content="10485760">`) {
		t.Fatalf("missing persea-note-image-max-bytes meta tag: %s", docResp.Body.String())
	}

	// 2. Upload valid PNG -> 201 Created; second identical upload -> 200 OK deduplicated.
	pngBytes := makeFrontdoorTestPNG(t, 4, 4)
	up1 := ergoRequest(t, s, http.MethodPost, "http://localhost/api/notes/assets?realm=r", "image/png", bytes.NewReader(pngBytes), nil)
	if up1.Code != http.StatusCreated {
		t.Fatalf("upload 1 failed: status=%d body=%s", up1.Code, up1.Body.String())
	}
	var res1 proto.NoteAssetPutResponse
	if err := json.Unmarshal(up1.Body.Bytes(), &res1); err != nil {
		t.Fatalf("decode upload 1: %v", err)
	}
	if !proto.ValidNoteAssetName(res1.Name) || res1.RelPath != "assets/"+res1.Name || res1.Deduplicated {
		t.Fatalf("unexpected upload 1 response: %+v", res1)
	}
	up2 := ergoRequest(t, s, http.MethodPost, "http://localhost/api/notes/assets?realm=r", "image/png", bytes.NewReader(pngBytes), nil)
	if up2.Code != http.StatusOK {
		t.Fatalf("upload 2 dedupe expected 200, got %d body=%s", up2.Code, up2.Body.String())
	}
	var res2 proto.NoteAssetPutResponse
	if err := json.Unmarshal(up2.Body.Bytes(), &res2); err != nil || !res2.Deduplicated || res2.Name != res1.Name {
		t.Fatalf("unexpected upload 2 response: %+v err=%v", res2, err)
	}

	// 3. GET /api/notes/asset streams exact bytes with immutable cache, CORP, nosniff, sandbox CSP, and no Set-Cookie.
	getOK := ergoRequest(t, s, http.MethodGet, "http://localhost/api/notes/asset?realm=r&name="+res1.Name, "", nil, func(req *http.Request) {
		req.Header.Del("Cookie")
		req.Header.Set("Sec-Fetch-Site", "same-origin")
	})
	if getOK.Code != http.StatusOK {
		t.Fatalf("get asset failed: status=%d body=%s", getOK.Code, getOK.Body.String())
	}
	if !bytes.Equal(getOK.Body.Bytes(), pngBytes) {
		t.Fatalf("streamed bytes mismatch: got %d want %d", getOK.Body.Len(), len(pngBytes))
	}
	if got := getOK.Header().Get("Cache-Control"); got != noteAssetImmutableCacheControl {
		t.Fatalf("Cache-Control=%q want %q", got, noteAssetImmutableCacheControl)
	}
	if got := getOK.Header().Get("Cross-Origin-Resource-Policy"); got != "same-origin" {
		t.Fatalf("CORP=%q", got)
	}
	if got := getOK.Header().Get("X-Content-Type-Options"); got != "nosniff" {
		t.Fatalf("nosniff=%q", got)
	}
	if got := getOK.Header().Get("Content-Security-Policy"); got != "default-src 'none'; sandbox" {
		t.Fatalf("CSP=%q", got)
	}
	if len(getOK.Result().Cookies()) != 0 {
		t.Fatalf("cached asset response must not emit Set-Cookie: %v", getOK.Result().Cookies())
	}

	// 4. Missing asset returns 404 with Cache-Control: no-store (never negative-cached!).
	missing := ergoRequest(t, s, http.MethodGet, "http://localhost/api/notes/asset?realm=r&name="+strings.Repeat("a", 32)+".png", "", nil, nil)
	if missing.Code != http.StatusNotFound || missing.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("missing asset status=%d cache=%q", missing.Code, missing.Header().Get("Cache-Control"))
	}

	// 5. Reject SVG, MIME mismatch, 100 MP image bomb, and cross-site Fetch-Site.
	svgResp := ergoRequest(t, s, http.MethodPost, "http://localhost/api/notes/assets?realm=r", "image/svg+xml", strings.NewReader("<svg></svg>"), nil)
	if svgResp.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("expected 415 for SVG, got %d", svgResp.Code)
	}
	mismatch := ergoRequest(t, s, http.MethodPost, "http://localhost/api/notes/assets?realm=r", "image/jpeg", bytes.NewReader(pngBytes), nil)
	if mismatch.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("expected 415 for MIME mismatch, got %d", mismatch.Code)
	}
	bomb := append([]byte(nil), pngBytes...)
	binary.BigEndian.PutUint32(bomb[16:20], 10000)
	binary.BigEndian.PutUint32(bomb[20:24], 10000)
	bombResp := ergoRequest(t, s, http.MethodPost, "http://localhost/api/notes/assets?realm=r", "image/png", bytes.NewReader(bomb), nil)
	if bombResp.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("expected 415 for 100 MP bomb, got %d", bombResp.Code)
	}
	crossSite := ergoRequest(t, s, http.MethodGet, "http://localhost/api/notes/asset?realm=r&name="+res1.Name, "", nil, func(req *http.Request) {
		req.Header.Set("Sec-Fetch-Site", "cross-site")
	})
	if crossSite.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for cross-site asset read, got %d", crossSite.Code)
	}

	// 6. ImageUploadMaxBytes == 0 disables POST /api/notes/assets while keeping GET working for existing assets!
	cfgDisabled := cfg
	cfgDisabled.ImageUploadMaxBytes = 0
	sDisabled := newServer(cfgDisabled, staticDir, cfgDisabled.Ingress.CanonicalHost)
	disUp := ergoRequest(t, sDisabled, http.MethodPost, "http://localhost/api/notes/assets?realm=r", "image/png", bytes.NewReader(pngBytes), nil)
	if disUp.Code != http.StatusNotFound {
		t.Fatalf("expected 404 when ImageUploadMaxBytes=0, got %d", disUp.Code)
	}
	disGet := ergoRequest(t, sDisabled, http.MethodGet, "http://localhost/api/notes/asset?realm=r&name="+res1.Name, "", nil, nil)
	if disGet.Code != http.StatusOK {
		t.Fatalf("expected existing asset GET to stay readable when uploads disabled, got %d", disGet.Code)
	}

	// 7. Dedicated GET /api/notes/asset rate budget: 50 back-to-back image reads
	//    all return 200 OK AND do not starve the 40-burst operator limiter!
	for i := 0; i < 50; i++ {
		resp := ergoRequest(t, s, http.MethodGet, "http://localhost/api/notes/asset?realm=r&name="+res1.Name, "", nil, nil)
		if resp.Code != http.StatusOK {
			t.Fatalf("burst asset read #%d failed with status %d", i, resp.Code)
		}
	}
	listAfterBurst := ergoRequest(t, s, http.MethodGet, "http://localhost/api/notes?realm=r", "", nil, nil)
	if listAfterBurst.Code != http.StatusOK {
		t.Fatalf("operator limiter was starved by note asset burst: status=%d", listAfterBurst.Code)
	}
}
