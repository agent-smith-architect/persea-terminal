package frontdoor

import (
	"bytes"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

type observedFileStage struct {
	control proto.Control
	payload []byte
	err     error
}

func startOracleFileBroker(t *testing.T, reply proto.Control) (string, <-chan observedFileStage) {
	t.Helper()
	socket := filepath.Join(t.TempDir(), "file-broker.sock")
	ln, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatalf("listen unix: %v", err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	observed := make(chan observedFileStage, 1)
	go func() {
		defer close(observed)
		conn, err := ln.Accept()
		if err != nil {
			observed <- observedFileStage{err: err}
			return
		}
		defer conn.Close()
		frame, err := proto.ReadFrame(conn)
		if err != nil || frame.Type != proto.FrameControl {
			observed <- observedFileStage{err: err}
			return
		}
		if err := writeControl(conn, proto.Control{Type: "hello_ok", V: 1}); err != nil {
			observed <- observedFileStage{err: err}
			return
		}
		frame, err = proto.ReadFrame(conn)
		if err != nil || frame.Type != proto.FrameControl {
			observed <- observedFileStage{err: err}
			return
		}
		ctrl, err := proto.DecodeControl(frame.Payload)
		if err != nil {
			observed <- observedFileStage{err: err}
			return
		}
		dataFrame, err := proto.ReadFrame(conn)
		if err != nil || dataFrame.Type != proto.FrameFile {
			observed <- observedFileStage{control: ctrl, err: err}
			return
		}
		_ = writeControl(conn, reply)
		observed <- observedFileStage{control: ctrl, payload: dataFrame.Payload}
	}()
	return socket, observed
}

func oracleFileStagedControl(ext string) proto.Control {
	id := strings.Repeat("c", 32)
	return proto.Control{
		Type:      proto.ControlFileStaged,
		ID:        id,
		Path:      filepath.Join(config.DefaultImageStagingRoot, oracleImageRealm, "file-"+id+ext),
		ExpiresAt: time.Now().Add(6 * time.Hour).UTC().Format(time.RFC3339Nano),
	}
}

func TestFileUploadStagesDocumentsAndEmptyFiles(t *testing.T) {
	for _, tc := range []struct {
		name       string
		query      string
		ext        string
		payload    []byte
		wantPrefix string
	}{
		{"pdf", "?realm=" + oracleImageRealm + "&ext=.pdf", ".pdf", []byte("%PDF-1.7\nhello"), "application/pdf"},
		{"tar_gz", "?realm=" + oracleImageRealm + "&ext=.tar.gz", ".tar.gz", []byte{0x1f, 0x8b, 0x08, 0x00, 0x00}, "application/x-gzip"},
		{"extensionless", "?realm=" + oracleImageRealm, "", []byte("Makefile contents\n"), "text/plain"},
		{"empty_txt", "?realm=" + oracleImageRealm + "&ext=.txt", ".txt", []byte{}, "application/octet-stream"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			reply := oracleFileStagedControl(tc.ext)
			socket, observed := startOracleFileBroker(t, reply)
			cfg := oracleFrontConfig(socket, 1<<20)
			cfg.FileUploadMaxBytes = 2 << 20
			server := newServer(cfg, t.TempDir(), "localhost")
			resp := oracleImageRequest(t, server, http.MethodPost, "http://localhost/api/session-files"+tc.query, "application/octet-stream", bytes.NewReader(tc.payload), nil)
			assertOracleNoStoreJSON(t, resp, http.StatusCreated)
			var body stagedImageResponse
			if err := json.Unmarshal(resp.Body.Bytes(), &body); err != nil {
				t.Fatalf("decode response: %v", err)
			}
			if body.Path != reply.Path || body.ID != reply.ID || body.Bytes != len(tc.payload) {
				t.Fatalf("unexpected response %+v want path=%q bytes=%d", body, reply.Path, len(tc.payload))
			}
			if !strings.HasPrefix(body.MediaType, tc.wantPrefix) {
				t.Fatalf("media_type = %q, want prefix %q", body.MediaType, tc.wantPrefix)
			}
			seen := <-observed
			if seen.err != nil {
				t.Fatalf("broker witness error: %v", seen.err)
			}
			if seen.control.Type != proto.ControlFileStage || seen.control.FileExt != tc.ext || seen.control.Bytes != len(tc.payload) {
				t.Fatalf("unexpected broker control: %+v", seen.control)
			}
			if !bytes.Equal(seen.payload, tc.payload) {
				t.Fatalf("broker payload mismatch")
			}
		})
	}
}

func TestFileUploadValidationAndSizeCap(t *testing.T) {
	socket := filepath.Join(t.TempDir(), "unused.sock")
	cfg := oracleFrontConfig(socket, 1<<20)
	cfg.FileUploadMaxBytes = 2 << 20
	server := newServer(cfg, t.TempDir(), "localhost")

	for name, tc := range map[string]struct {
		url         string
		contentType string
		body        []byte
		want        int
	}{
		"missing_realm":       {"http://localhost/api/session-files", "application/octet-stream", []byte("a"), 400},
		"unknown_realm":       {"http://localhost/api/session-files?realm=other", "application/octet-stream", []byte("a"), 400},
		"unknown_query_param": {"http://localhost/api/session-files?realm=" + oracleImageRealm + "&filename=secret.pdf", "application/octet-stream", []byte("a"), 400},
		"traversal_ext":       {"http://localhost/api/session-files?realm=" + oracleImageRealm + "&ext=../pdf", "application/octet-stream", []byte("a"), 400},
		"uppercase_ext":       {"http://localhost/api/session-files?realm=" + oracleImageRealm + "&ext=.PDF", "application/octet-stream", []byte("a"), 400},
		"wrong_content_type":  {"http://localhost/api/session-files?realm=" + oracleImageRealm + "&ext=.pdf", "application/pdf", []byte("a"), 415},
		"multipart_rejected":  {"http://localhost/api/session-files?realm=" + oracleImageRealm + "&ext=.pdf", "multipart/form-data; boundary=x", []byte("a"), 415},
		"octet_with_params":   {"http://localhost/api/session-files?realm=" + oracleImageRealm + "&ext=.pdf", "application/octet-stream; name=secret.pdf", []byte("a"), 415},
	} {
		t.Run(name, func(t *testing.T) {
			resp := oracleImageRequest(t, server, http.MethodPost, tc.url, tc.contentType, bytes.NewReader(tc.body), nil)
			if resp.Code != tc.want {
				t.Fatalf("status=%d want %d body=%q", resp.Code, tc.want, resp.Body.String())
			}
		})
	}

	// Exceeding FileUploadMaxBytes returns 413 with X-Persea-Max-Upload-Bytes.
	oversize := bytes.Repeat([]byte{'a'}, cfg.FileUploadMaxBytes+1)
	resp := oracleImageRequest(t, server, http.MethodPost, "http://localhost/api/session-files?realm="+oracleImageRealm+"&ext=.bin", "application/octet-stream", bytes.NewReader(oversize), nil)
	if resp.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversize status=%d want 413", resp.Code)
	}
	if got := resp.Header().Get("X-Persea-Max-Upload-Bytes"); got != strconv.Itoa(cfg.FileUploadMaxBytes) {
		t.Fatalf("X-Persea-Max-Upload-Bytes = %q, want %d", got, cfg.FileUploadMaxBytes)
	}

	// Staged files are never served back over HTTP (even with valid operator ingress).
	getResp := oracleImageRequest(t, server, http.MethodGet, "http://localhost/api/session-files/file-"+strings.Repeat("a", 32)+".pdf", "", nil, nil)
	if getResp.Code != http.StatusNotFound && getResp.Code != http.StatusMethodNotAllowed {
		t.Fatalf("GET staged file unexpectedly returned %d", getResp.Code)
	}
}

func TestFileUploadRejectsTamperedBrokerPath(t *testing.T) {
	base := oracleFileStagedControl(".pdf")
	for name, mutate := range map[string]func(*proto.Control){
		"wrong_ext":   func(c *proto.Control) { c.Path = strings.TrimSuffix(c.Path, ".pdf") + ".sh" },
		"wrong_realm": func(c *proto.Control) { c.Path = filepath.Join(config.DefaultImageStagingRoot, "other", filepath.Base(c.Path)) },
		"img_prefix":  func(c *proto.Control) { c.Path = filepath.Join(config.DefaultImageStagingRoot, oracleImageRealm, "img-"+c.ID+".pdf") },
		"traversal":   func(c *proto.Control) { c.Path = filepath.Join(config.DefaultImageStagingRoot, oracleImageRealm, "..", "escape.pdf") },
		"meta_mid":    func(c *proto.Control) { c.Path = filepath.Join(config.DefaultImageStagingRoot, oracleImageRealm, "sub;id", "file-"+c.ID+".pdf") },
	} {
		t.Run(name, func(t *testing.T) {
			bad := base
			mutate(&bad)
			socket, observed := startOracleFileBroker(t, bad)
			server := newServer(oracleFrontConfig(socket, 1<<20), t.TempDir(), "localhost")
			resp := oracleImageRequest(t, server, http.MethodPost, "http://localhost/api/session-files?realm="+oracleImageRealm+"&ext=.pdf", "application/octet-stream", strings.NewReader("%PDF-1.7"), nil)
			if resp.Code != http.StatusServiceUnavailable {
				t.Fatalf("status=%d want 503 body=%q", resp.Code, resp.Body.String())
			}
			<-observed
		})
	}
}

func TestFileUploadMemoryAdmissionBoundsConcurrencyAndControlReads(t *testing.T) {
	socket := filepath.Join(t.TempDir(), "unused.sock")
	cfg := oracleFrontConfig(socket, 1<<20)
	cfg.FileUploadMaxBytes = 4 << 20
	server := newServer(cfg, t.TempDir(), "localhost")
	server.maxUploadInFlightBytes = 4 << 20
	server.maxUploadConcurrent = 2

	// Hold the full upload byte budget; the next upload must fail with 429
	// before reading its body or dialing a broker.
	holdReq := httptest.NewRequest(http.MethodPost, "http://localhost/api/session-files?realm="+oracleImageRealm, nil)
	holdReq.ContentLength = 4 << 20
	release, ok := server.admitUpload(holdReq, cfg.FileUploadMaxBytes)
	if !ok {
		t.Fatal("initial upload reservation unexpectedly refused")
	}
	resp := oracleImageRequest(t, server, http.MethodPost, "http://localhost/api/session-files?realm="+oracleImageRealm+"&ext=.pdf", "application/octet-stream", strings.NewReader("%PDF-1.7"), nil)
	if resp.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 when upload byte budget is exhausted, got %d", resp.Code)
	}
	release()

	// readControlFrame refuses a FrameFile header before allocating its payload.
	var badHeader [5]byte
	badHeader[0] = byte(proto.FrameFile)
	badHeader[1] = 0x02 // 32 MiB header with zero body bytes following
	if _, err := readControlFrame(bytes.NewReader(badHeader[:])); err == nil {
		t.Fatal("readControlFrame accepted FrameFile header")
	}
}
