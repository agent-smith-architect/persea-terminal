package frontdoor

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"persea-terminal/internal/broker"
	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

func TestFilesAPIEndToEndSecurityAndStreaming(t *testing.T) {
	staticDir := t.TempDir()
	docHTML := `<!doctype html><html><head><meta name="persea-style-nonce" content="__PERSEA_STYLE_NONCE__"></head><body></body></html>`
	if err := os.WriteFile(filepath.Join(staticDir, "index.html"), []byte(docHTML), 0o600); err != nil {
		t.Fatal(err)
	}

	rootDir := t.TempDir()
	outsideDir := t.TempDir()
	subDir := filepath.Join(rootDir, "docs")
	if err := os.Mkdir(subDir, 0o700); err != nil {
		t.Fatal(err)
	}
	notePath := filepath.Join(subDir, "note.md")
	if err := os.WriteFile(notePath, []byte("# Title\nHello world\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	pngPath := filepath.Join(rootDir, "logo.png")
	pngBytes := append([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}, []byte("pngbody")...)
	if err := os.WriteFile(pngPath, pngBytes, 0o600); err != nil {
		t.Fatal(err)
	}
	svgPath := filepath.Join(rootDir, "evil.svg")
	if err := os.WriteFile(svgPath, []byte(`<svg><script>alert(1)</script></svg>`), 0o600); err != nil {
		t.Fatal(err)
	}
	htmlPath := filepath.Join(rootDir, "evil.html")
	if err := os.WriteFile(htmlPath, []byte(`<html><script>alert(1)</script></html>`), 0o600); err != nil {
		t.Fatal(err)
	}
	secretPath := filepath.Join(outsideDir, "secret.txt")
	if err := os.WriteFile(secretPath, []byte("SECRET"), 0o600); err != nil {
		t.Fatal(err)
	}
	escapeLink := filepath.Join(rootDir, "escape.txt")
	if err := os.Symlink(secretPath, escapeLink); err != nil {
		t.Fatal(err)
	}
	fifoPath := filepath.Join(rootDir, "named.fifo")
	if err := syscall.Mkfifo(fifoPath, 0o600); err != nil {
		t.Fatal(err)
	}

	sockDir, err := os.MkdirTemp("", "pfb")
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
			FileBrowser: &config.FileBrowser{
				Enabled:          true,
				Roots:            []config.FileBrowserRoot{{Label: "work", Path: rootDir}},
				MaxPreviewBytes:  2048,
				MaxDownloadBytes: 8192,
				MaxEntries:       100,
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
	}}
	s := newServer(cfg, staticDir, cfg.Ingress.CanonicalHost)

	// 1. Capabilities + /file document strict CSP + meta tag.
	capResp := ergoRequest(t, s, http.MethodGet, "http://localhost/api/capabilities", "", nil, nil)
	if capResp.Code != http.StatusOK || !strings.Contains(capResp.Body.String(), `"file_browser_realms":["r"]`) {
		t.Fatalf("capabilities=%d body=%s", capResp.Code, capResp.Body.String())
	}
	fileDoc := ergoRequest(t, s, http.MethodGet, "http://localhost/file", "", nil, nil)
	if fileDoc.Code != http.StatusOK || !strings.Contains(fileDoc.Body.String(), `<meta name="persea-file-browser-realms" content="r">`) {
		t.Fatalf("/file=%d body=%s", fileDoc.Code, fileDoc.Body.String())
	}
	if strings.Contains(fileDoc.Header().Get("Content-Security-Policy"), "unsafe-inline") {
		t.Fatalf("/file must not carry unsafe-inline CSP: %s", fileDoc.Header().Get("Content-Security-Policy"))
	}

	// 2. Roots, stat, list.
	rootsResp := ergoRequest(t, s, http.MethodGet, "http://localhost/api/files/roots?realm=r", "", nil, func(r *http.Request) {
		r.Header.Set("Sec-Fetch-Site", "same-origin")
	})
	if rootsResp.Code != http.StatusOK || !strings.Contains(rootsResp.Body.String(), `"label":"work"`) {
		t.Fatalf("roots=%d body=%s", rootsResp.Code, rootsResp.Body.String())
	}
	statResp := ergoRequest(t, s, http.MethodGet, "http://localhost/api/files/stat?realm=r&path="+url.QueryEscape(notePath), "", nil, func(r *http.Request) {
		r.Header.Set("Sec-Fetch-Site", "same-origin")
	})
	if statResp.Code != http.StatusOK || !strings.Contains(statResp.Body.String(), `"kind":"file"`) {
		t.Fatalf("stat=%d body=%s", statResp.Code, statResp.Body.String())
	}
	listResp := ergoRequest(t, s, http.MethodGet, "http://localhost/api/files/list?realm=r&path="+url.QueryEscape(rootDir), "", nil, func(r *http.Request) {
		r.Header.Set("Sec-Fetch-Site", "same-origin")
	})
	if listResp.Code != http.StatusOK {
		t.Fatalf("list=%d body=%s", listResp.Code, listResp.Body.String())
	}
	var listJSON map[string]any
	if err := json.Unmarshal(listResp.Body.Bytes(), &listJSON); err != nil {
		t.Fatalf("decode list: %v", err)
	}

	// 3. Raw inline text preview, inline PNG, forced-attachment SVG/HTML, and download.
	textResp := ergoRequest(t, s, http.MethodGet, "http://localhost/api/files/raw?realm=r&inline_text=1&path="+url.QueryEscape(notePath), "", nil, func(r *http.Request) {
		r.Header.Set("Sec-Fetch-Site", "same-origin")
	})
	if textResp.Code != http.StatusOK ||
		!strings.HasPrefix(textResp.Header().Get("Content-Type"), "text/plain") ||
		textResp.Header().Get("X-Content-Type-Options") != "nosniff" ||
		textResp.Header().Get("Content-Security-Policy") != "default-src 'none'; sandbox" ||
		textResp.Body.String() != "# Title\nHello world\n" {
		t.Fatalf("text raw=%d headers=%v body=%q", textResp.Code, textResp.Header(), textResp.Body.String())
	}

	pngResp := ergoRequest(t, s, http.MethodGet, "http://localhost/api/files/raw?realm=r&path="+url.QueryEscape(pngPath), "", nil, func(r *http.Request) {
		r.Header.Set("Sec-Fetch-Site", "same-origin")
	})
	if pngResp.Code != http.StatusOK || pngResp.Header().Get("Content-Type") != "image/png" || !bytes.Equal(pngResp.Body.Bytes(), pngBytes) {
		t.Fatalf("png raw=%d ct=%s", pngResp.Code, pngResp.Header().Get("Content-Type"))
	}

	// Verified %PDF- supports inline_pdf=1 with strict frame-ancestors 'self';
	// non-PDF (e.g. HTML) requesting inline_pdf=1 MUST still force attachment!
	pdfPath := filepath.Join(rootDir, "spec.pdf")
	pdfBytes := []byte("%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n")
	if err := os.WriteFile(pdfPath, pdfBytes, 0o600); err != nil {
		t.Fatal(err)
	}
	pdfStatResp := ergoRequest(t, s, http.MethodGet, "http://localhost/api/files/stat?realm=r&path="+url.QueryEscape(pdfPath), "", nil, func(r *http.Request) {
		r.Header.Set("Sec-Fetch-Site", "same-origin")
	})
	if pdfStatResp.Code != http.StatusOK || !strings.Contains(pdfStatResp.Body.String(), `"sniffed_mime":"application/pdf"`) {
		t.Fatalf("pdf stat=%d body=%s", pdfStatResp.Code, pdfStatResp.Body.String())
	}
	pdfResp := ergoRequest(t, s, http.MethodGet, "http://localhost/api/files/raw?realm=r&inline_pdf=1&path="+url.QueryEscape(pdfPath), "", nil, func(r *http.Request) {
		r.Header.Set("Sec-Fetch-Site", "same-origin")
	})
	if pdfResp.Code != http.StatusOK ||
		pdfResp.Header().Get("Content-Type") != "application/pdf" ||
		!strings.HasPrefix(pdfResp.Header().Get("Content-Disposition"), "inline;") ||
		pdfResp.Header().Get("Content-Security-Policy") != "default-src 'none'; frame-ancestors 'self'; object-src 'self'" ||
		!bytes.Equal(pdfResp.Body.Bytes(), pdfBytes) {
		t.Fatalf("pdf inline=%d headers=%v", pdfResp.Code, pdfResp.Header())
	}
	pdfReloadResp := ergoRequest(t, s, http.MethodGet, "http://localhost/api/files/raw?realm=r&inline_pdf=1&path="+url.QueryEscape(pdfPath), "", nil, func(r *http.Request) {
		r.Header.Set("Sec-Fetch-Site", "none")
		r.Header.Set("Sec-Fetch-Mode", "navigate")
		r.Header.Set("Sec-Fetch-Dest", "document")
	})
	if pdfReloadResp.Code != http.StatusOK || pdfReloadResp.Header().Get("Content-Type") != "application/pdf" {
		t.Fatalf("direct document navigate reload on inline_pdf=1 should succeed: code=%d", pdfReloadResp.Code)
	}
	iframeNone := ergoRequest(t, s, http.MethodGet, "http://localhost/api/files/raw?realm=r&inline_pdf=1&path="+url.QueryEscape(pdfPath), "", nil, func(r *http.Request) {
		r.Header.Set("Sec-Fetch-Site", "none")
		r.Header.Set("Sec-Fetch-Mode", "navigate")
		r.Header.Set("Sec-Fetch-Dest", "iframe")
	})
	if iframeNone.Code != http.StatusForbidden {
		t.Fatalf("iframe Sec-Fetch-Site=none must be rejected: code=%d", iframeNone.Code)
	}
	nonNavigateNone := ergoRequest(t, s, http.MethodGet, "http://localhost/api/files/raw?realm=r&inline_pdf=1&path="+url.QueryEscape(pdfPath), "", nil, func(r *http.Request) {
		r.Header.Set("Sec-Fetch-Site", "none")
		r.Header.Set("Sec-Fetch-Mode", "cors")
	})
	if nonNavigateNone.Code != http.StatusForbidden {
		t.Fatalf("non-navigate Sec-Fetch-Site=none must be rejected: code=%d", nonNavigateNone.Code)
	}
	// Metadata JSON endpoints MUST still reject Sec-Fetch-Site: none even on navigate!
	for _, metaURL := range []string{
		"http://localhost/api/files/roots?realm=r",
		"http://localhost/api/files/stat?realm=r&path=" + url.QueryEscape(notePath),
		"http://localhost/api/files/list?realm=r&path=" + url.QueryEscape(rootDir),
	} {
		mr := ergoRequest(t, s, http.MethodGet, metaURL, "", nil, func(r *http.Request) {
			r.Header.Set("Sec-Fetch-Site", "none")
			r.Header.Set("Sec-Fetch-Mode", "navigate")
			r.Header.Set("Sec-Fetch-Dest", "document")
		})
		if mr.Code != http.StatusForbidden {
			t.Fatalf("metadata route %s must reject Sec-Fetch-Site=none: code=%d", metaURL, mr.Code)
		}
	}
	htmlSpoofPDF := ergoRequest(t, s, http.MethodGet, "http://localhost/api/files/raw?realm=r&inline_pdf=1&path="+url.QueryEscape(htmlPath), "", nil, func(r *http.Request) {
		r.Header.Set("Sec-Fetch-Site", "same-origin")
	})
	if htmlSpoofPDF.Code != http.StatusOK ||
		htmlSpoofPDF.Header().Get("Content-Type") != "application/octet-stream" ||
		!strings.HasPrefix(htmlSpoofPDF.Header().Get("Content-Disposition"), "attachment;") ||
		htmlSpoofPDF.Header().Get("Content-Security-Policy") != "default-src 'none'; sandbox" {
		t.Fatalf("html with inline_pdf=1 must stay sandboxed attachment: code=%d headers=%v", htmlSpoofPDF.Code, htmlSpoofPDF.Header())
	}

	for _, activePath := range []string{svgPath, htmlPath} {
		// Direct /raw visit without inline_text=1 MUST force octet-stream + attachment + sandbox CSP!
		res := ergoRequest(t, s, http.MethodGet, "http://localhost/api/files/raw?realm=r&path="+url.QueryEscape(activePath), "", nil, func(r *http.Request) {
			r.Header.Set("Sec-Fetch-Site", "same-origin")
		})
		if res.Code != http.StatusOK ||
			res.Header().Get("Content-Type") != "application/octet-stream" ||
			!strings.HasPrefix(res.Header().Get("Content-Disposition"), "attachment;") ||
			res.Header().Get("X-Content-Type-Options") != "nosniff" ||
			res.Header().Get("Content-Security-Policy") != "default-src 'none'; sandbox" {
			t.Fatalf("unsafe direct render for %s: code=%d headers=%v", activePath, res.Code, res.Header())
		}
	}

	dlResp := ergoRequest(t, s, http.MethodGet, "http://localhost/api/files/raw?realm=r&download=1&path="+url.QueryEscape(notePath), "", nil, func(r *http.Request) {
		r.Header.Set("Sec-Fetch-Site", "same-origin")
	})
	if dlResp.Code != http.StatusOK || dlResp.Header().Get("Content-Type") != "application/octet-stream" || !strings.Contains(dlResp.Header().Get("Content-Disposition"), `filename="note.md"`) {
		t.Fatalf("download=%d headers=%v", dlResp.Code, dlResp.Header())
	}

	// 4. Security refusals: cross-site GET, wrong operator, traversal, symlink escape, FIFO, outside root.
	cross := ergoRequest(t, s, http.MethodGet, "http://localhost/api/files/raw?realm=r&path="+url.QueryEscape(notePath), "", nil, func(r *http.Request) {
		r.Header.Set("Sec-Fetch-Site", "cross-site")
	})
	if cross.Code != http.StatusForbidden {
		t.Fatalf("cross-site raw status=%d want 403", cross.Code)
	}
	wrongUser := ergoRequest(t, s, http.MethodGet, "http://localhost/api/files/roots?realm=r", "", nil, func(r *http.Request) {
		r.Header.Set("Tailscale-User-Login", "other@example.invalid")
	})
	if wrongUser.Code != http.StatusForbidden {
		t.Fatalf("wrong user status=%d want 403", wrongUser.Code)
	}
	for _, bad := range []struct {
		name string
		path string
		want int
	}{
		{"dotdot", rootDir + "/../etc/passwd", http.StatusBadRequest},
		{"outside", secretPath, http.StatusForbidden},
		{"symlink_escape", escapeLink, http.StatusForbidden},
		{"fifo", fifoPath, http.StatusBadRequest},
	} {
		res := ergoRequest(t, s, http.MethodGet, "http://localhost/api/files/raw?realm=r&path="+url.QueryEscape(bad.path), "", nil, func(r *http.Request) {
			r.Header.Set("Sec-Fetch-Site", "same-origin")
		})
		if res.Code != bad.want || strings.Contains(res.Body.String(), "SECRET") {
			t.Fatalf("%s: status=%d want=%d body=%q", bad.name, res.Code, bad.want, res.Body.String())
		}
	}
}

func TestFilesAPISlowThrottledDownloadSurvivesPastSetupTimeout(t *testing.T) {
	staticDir := t.TempDir()
	rootDir := t.TempDir()
	// Create a 4 MiB payload that exceeds socket buffer size so a throttled client
	// exercises broker write backpressure past broker.SetupTimeout (2s).
	payload := make([]byte, 4<<20)
	for i := range payload {
		payload[i] = byte(i % 251)
	}
	bigPath := filepath.Join(rootDir, "large.bin")
	if err := os.WriteFile(bigPath, payload, 0o600); err != nil {
		t.Fatal(err)
	}

	sockDir, err := os.MkdirTemp("", "pfb-slow")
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
			FileBrowser: &config.FileBrowser{
				Enabled:          true,
				Roots:            []config.FileBrowserRoot{{Label: "work", Path: rootDir}},
				MaxPreviewBytes:  2 << 20,
				MaxDownloadBytes: 10 << 20,
				MaxEntries:       50,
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
	}}
	s := newServer(cfg, staticDir, cfg.Ingress.CanonicalHost)
	httpLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{
		Handler: s.handler(),
		ConnContext: func(ctx context.Context, _ net.Conn) context.Context {
			return context.WithValue(ctx, ingressKey{}, ingressIdentity{uid: cfg.Ingress.PeerUID})
		},
		ReadHeaderTimeout: 500 * time.Millisecond,
		ReadTimeout:       500 * time.Millisecond,
		WriteTimeout:      500 * time.Millisecond,
	}
	go func() { _ = srv.Serve(httpLn) }()
	t.Cleanup(func() { _ = srv.Close() })

	req, err := http.NewRequest(http.MethodGet, "http://"+httpLn.Addr().String()+"/api/files/raw?realm=r&download=1&path="+url.QueryEscape(bigPath), nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Host = "localhost"
	req.Header.Set("X-Forwarded-Host", cfg.Ingress.CanonicalHost)
	req.Header.Set("X-Forwarded-Proto", "http")
	req.Header.Set("Tailscale-User-Login", cfg.Ingress.OperatorLogin)
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	resp, err := (&http.Client{}).Do(req)
	if err != nil {
		t.Fatalf("do slow download: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK || resp.ContentLength != int64(len(payload)) {
		t.Fatalf("status=%d content-length=%d want %d", resp.StatusCode, resp.ContentLength, len(payload))
	}

	// Read slowly across >2.3s (exceeding broker.SetupTimeout = 2s).
	var got bytes.Buffer
	chunk := make([]byte, 256*1024)
	for {
		n, rerr := resp.Body.Read(chunk)
		if n > 0 {
			got.Write(chunk[:n])
			time.Sleep(160 * time.Millisecond)
		}
		if rerr == io.EOF {
			break
		}
		if rerr != nil {
			t.Fatalf("throttled download read failed after %d bytes: %v", got.Len(), rerr)
		}
	}
	if !bytes.Equal(got.Bytes(), payload) {
		t.Fatalf("throttled download mismatch: got %d bytes, want %d", got.Len(), len(payload))
	}
}

func TestFilesAPIRootsHomeDirNegotiationAndValidation(t *testing.T) {
	staticDir := t.TempDir()
	base := t.TempDir()
	rootDir := filepath.Join(base, "home-user")
	if err := os.MkdirAll(rootDir, 0o700); err != nil {
		t.Fatal(err)
	}

	runMockBroker := func(t *testing.T, caps []string, replyHome string, wantMode string) *Server {
		t.Helper()
		sockDir, err := os.MkdirTemp("", "fdhome-*")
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
			for {
				conn, err := ln.Accept()
				if err != nil {
					return
				}
				go func(c net.Conn) {
					defer c.Close()
					f, err := proto.ReadFrame(c)
					if err != nil || f.Type != proto.FrameControl {
						return
					}
					if _, err := proto.DecodeClientControl(f.Payload); err != nil {
						return
					}
					if err := writeControl(c, proto.Control{Type: "hello_ok", V: 1, Capabilities: caps}); err != nil {
						return
					}
					f2, err := proto.ReadFrame(c)
					if err != nil || f2.Type != proto.FrameControl {
						return
					}
					req, err := proto.DecodeClientControl(f2.Payload)
					if err != nil || req.Type != proto.ControlFileRoots || req.Mode != wantMode {
						_ = writeControl(c, proto.Control{Type: proto.ControlFileError, Code: proto.FileErrorInvalidPath, Msg: "unexpected mode"})
						return
					}
					_ = writeControl(c, proto.Control{
						Type:      proto.ControlFileRootsResult,
						FileRoots: []proto.FileRootInfo{{Label: "home", Path: rootDir}},
						HomeDir:   replyHome,
					})
				}(conn)
			}
		}()
		cfg := ergoFrontConfig(t)
		cfg.Realms = []config.Realm{{
			Name:                "r",
			Socket:              sockPath,
			BrokerUID:           uint32(os.Getuid()),
			BrokerUIDConfigured: true,
			FileBrowser:         true,
		}}
		return newServer(cfg, staticDir, cfg.Ingress.CanonicalHost)
	}

	t.Run("legacy_broker_without_file_home_cap", func(t *testing.T) {
		s := runMockBroker(t, nil, "", "")
		resp := ergoRequest(t, s, http.MethodGet, "http://localhost/api/files/roots?realm=r", "", nil, func(r *http.Request) {
			r.Header.Set("Sec-Fetch-Site", "same-origin")
		})
		if resp.Code != http.StatusOK {
			t.Fatalf("status=%d body=%s", resp.Code, resp.Body.String())
		}
		var out map[string]any
		if err := json.Unmarshal(resp.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		if _, has := out["home_dir"]; has {
			t.Fatalf("expected no home_dir from legacy broker, got %+v", out)
		}
	})

	t.Run("capable_broker_returns_validated_home_dir", func(t *testing.T) {
		s := runMockBroker(t, []string{proto.BrokerCapabilityFileHome}, rootDir, proto.BrokerCapabilityFileHome)
		resp := ergoRequest(t, s, http.MethodGet, "http://localhost/api/files/roots?realm=r", "", nil, func(r *http.Request) {
			r.Header.Set("Sec-Fetch-Site", "same-origin")
		})
		if resp.Code != http.StatusOK {
			t.Fatalf("status=%d body=%s", resp.Code, resp.Body.String())
		}
		var out map[string]any
		if err := json.Unmarshal(resp.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		if out["home_dir"] != rootDir {
			t.Fatalf("home_dir=%v, want %q", out["home_dir"], rootDir)
		}
	})

	t.Run("unmatched_home_dir_stripped_by_frontdoor", func(t *testing.T) {
		s := runMockBroker(t, []string{proto.BrokerCapabilityFileHome}, "/etc/secret", proto.BrokerCapabilityFileHome)
		resp := ergoRequest(t, s, http.MethodGet, "http://localhost/api/files/roots?realm=r", "", nil, func(r *http.Request) {
			r.Header.Set("Sec-Fetch-Site", "same-origin")
		})
		if resp.Code != http.StatusOK {
			t.Fatalf("status=%d body=%s", resp.Code, resp.Body.String())
		}
		var out map[string]any
		if err := json.Unmarshal(resp.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		if _, has := out["home_dir"]; has {
			t.Fatalf("unmatched home_dir should be stripped, got %+v", out)
		}
	})
}
