package frontdoor

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"persea-terminal/internal/broker"
	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
)

func stagedTextServer(t *testing.T, socket string) *Server {
	t.Helper()
	cfg := oracleFrontConfig(socket, 1<<20)
	for i := range cfg.Realms {
		cfg.Realms[i].FileBrowser = true
	}
	return newServer(cfg, t.TempDir(), "localhost")
}

func putStagedText(t *testing.T, server *Server, realm, path string, body []byte, headers map[string]string) (int, http.Header, map[string]any) {
	t.Helper()
	url := "http://localhost/api/session-files?realm=" + realm + "&path=" + path
	resp := oracleImageRequest(t, server, http.MethodPut, url, "application/octet-stream", bytes.NewReader(body), func(r *http.Request) {
		for name, value := range headers {
			r.Header.Set(name, value)
		}
	})
	var decoded map[string]any
	_ = json.Unmarshal(resp.Body.Bytes(), &decoded)
	return resp.Code, resp.Header(), decoded
}

func TestStagedTextPutRelaysOneFencedEdit(t *testing.T) {
	reply := oracleFileStagedControl(".txt")
	socket, observed := startOracleFileBroker(t, reply)
	etag := strings.Repeat("a", 64)
	code, header, body := putStagedText(t, stagedTextServer(t, socket), oracleImageRealm, reply.Path, []byte("edited\n"), map[string]string{"If-Match": `"` + etag + `"`})
	if code != http.StatusOK || header.Get("Cache-Control") != "no-store" || body["path"] != reply.Path || body["id"] != reply.ID || body["bytes"] != float64(7) || body["expires_at"] != reply.ExpiresAt || len(body) != 5 {
		t.Fatalf("status=%d body=%v", code, body)
	}
	seen := <-observed
	want := proto.Control{Type: proto.ControlStagedTextPut, FilePath: reply.Path, ExpectedSHA: etag, Bytes: 7}
	if seen.err != nil || seen.control.Type != want.Type || seen.control.FilePath != want.FilePath || seen.control.ExpectedSHA != want.ExpectedSHA || seen.control.Bytes != want.Bytes || string(seen.payload) != "edited\n" {
		t.Fatalf("broker saw %+v %q %v", seen.control, seen.payload, seen.err)
	}
}

// None of these reaches the broker: its socket does not exist, so a request
// that got that far would answer 502.
func TestStagedTextPutRefusesBeforeTheBroker(t *testing.T) {
	server := stagedTextServer(t, filepath.Join(t.TempDir(), "unused.sock"))
	dir := filepath.Join(config.DefaultImageStagingRoot, oracleImageRealm)
	id := strings.Repeat("c", 32)
	good := filepath.Join(dir, "file-"+id+".txt")
	match := `"` + strings.Repeat("a", 64) + `"`
	for name, tc := range map[string]struct {
		realm, path string
		headers     map[string]string
		body        []byte
		status      int
		code        string
	}{
		"repository file": {oracleImageRealm, "/srv/repo/main.go", nil, nil, 403, "outside_roots"},
		"image":           {oracleImageRealm, filepath.Join(dir, "img-"+id+".png"), nil, nil, 403, "outside_roots"},
		"other realm":     {oracleImageRealm, filepath.Join(config.DefaultImageStagingRoot, "other", "file-"+id+".txt"), nil, nil, 403, "outside_roots"},
		"traversal":       {oracleImageRealm, dir + "/../" + oracleImageRealm + "/file-" + id + ".txt", nil, nil, 403, "outside_roots"},
		"temporary name":  {oracleImageRealm, filepath.Join(dir, ".file-"+id+".tmp"), nil, nil, 403, "outside_roots"},
		"short name":      {oracleImageRealm, filepath.Join(dir, "file-"), nil, nil, 403, "outside_roots"},
		"bad extension":   {oracleImageRealm, filepath.Join(dir, "file-"+id+".TXT"), nil, nil, 403, "outside_roots"},
		"unknown realm":   {"other", good, nil, nil, 404, "disabled"},
		"no revision":     {oracleImageRealm, good, map[string]string{"If-Match": ""}, nil, 428, ""},
		"any revision":    {oracleImageRealm, good, map[string]string{"If-Match": "*"}, nil, 428, ""},
		"media type":      {oracleImageRealm, good, map[string]string{"Content-Type": "text/plain"}, nil, 415, "not_text"},
		"too large":       {oracleImageRealm, good, nil, bytes.Repeat([]byte("x"), proto.StagedTextMaxBytes+1), 413, "too_large"},
		"extra parameter": {oracleImageRealm, good + "&force=1", nil, nil, 400, "invalid_path"},
	} {
		headers := map[string]string{"If-Match": match}
		for k, v := range tc.headers {
			headers[k] = v
		}
		status, _, body := putStagedText(t, server, tc.realm, tc.path, tc.body, headers)
		if got, _ := body["code"].(string); status != tc.status || got != tc.code {
			t.Errorf("%s: status=%d code=%q, want %d %q", name, status, got, tc.status, tc.code)
		}
	}

	// A realm without the file browser has no preview to edit from.
	cfg := oracleFrontConfig(filepath.Join(t.TempDir(), "unused.sock"), 1<<20)
	if status, _, body := putStagedText(t, newServer(cfg, t.TempDir(), "localhost"), oracleImageRealm, good, nil, map[string]string{"If-Match": match}); status != 404 || body["code"] != "disabled" {
		t.Fatalf("file browser off: %d %v", status, body)
	}
	if status, _, _ := putStagedText(t, server, oracleImageRealm, good, nil, map[string]string{"If-Match": match, "X-Persea-CSRF": "wrong"}); status != http.StatusForbidden {
		t.Fatalf("a wrong CSRF token: %d", status)
	}
}

func TestStagedTextPutMapsBrokerReplies(t *testing.T) {
	good := oracleFileStagedControl(".txt")
	other := good
	other.ID = strings.Repeat("d", 32)
	other.Path = strings.Replace(good.Path, good.ID, other.ID, 1)
	refusal := func(code string) proto.Control {
		return proto.Control{Type: proto.ControlFileError, Code: code, Msg: "private detail"}
	}
	for name, tc := range map[string]struct {
		reply  proto.Control
		status int
		code   string
	}{
		"conflict":     {refusal(proto.FileErrorConflict), 412, "conflict"},
		"expired":      {refusal(proto.FileErrorNotFound), 404, "not_found"},
		"not text":     {refusal(proto.FileErrorNotText), 415, "not_text"},
		"full":         {refusal(proto.FileErrorCapacity), 507, "capacity"},
		"old broker":   {proto.Control{Type: "error", Code: "bad_control"}, 502, "io"},
		"another file": {other, 502, "io"},
		"bad expiry":   {proto.Control{Type: good.Type, ID: good.ID, Path: good.Path, ExpiresAt: time.Now().String()}, 502, "io"},
	} {
		socket, observed := startOracleFileBroker(t, tc.reply)
		status, _, body := putStagedText(t, stagedTextServer(t, socket), oracleImageRealm, good.Path, []byte("x"), map[string]string{"If-Match": `"` + strings.Repeat("a", 64) + `"`})
		if status != tc.status || body["code"] != tc.code || strings.Contains(body["error"].(string), "private") {
			t.Errorf("%s: status=%d body=%v, want %d %q", name, status, body, tc.status, tc.code)
		}
		<-observed
	}
}

// The whole path with a real broker: stage, inspect, read, edit, and refuse.
// Everything else here and in the UI fixture assumes these replies.
func TestStagedTextEndToEnd(t *testing.T) {
	sockDir, stagingRoot, repoDir := shortTestDir(t), t.TempDir(), t.TempDir()
	stagingDir := filepath.Join(stagingRoot, "r", "img")
	if err := os.MkdirAll(stagingDir, 0700); err != nil {
		t.Fatal(err)
	}
	repoFile := filepath.Join(repoDir, "file-0123456789abcdef0123456789abcdef.txt")
	if err := os.WriteFile(repoFile, []byte("repository\n"), 0600); err != nil {
		t.Fatal(err)
	}
	socket := filepath.Join(sockDir, "b.sock")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	uid := uint32(os.Getuid())
	go func() {
		_ = broker.Serve(listener, config.Broker{
			Realm: "r", FrontUID: uid, FrontUIDConfigured: true,
			Servers:         []config.TmuxServer{{Label: "s", SocketName: "s"}},
			ImageStagingDir: stagingDir,
			FileBrowser: &config.FileBrowser{
				Enabled: true, Roots: []config.FileBrowserRoot{{Label: "repo", Path: repoDir}},
				MaxPreviewBytes: 2 << 20, MaxDownloadBytes: 8 << 20, MaxEntries: 100,
			},
		})
	}()
	cfg := ergoFrontConfig(t)
	cfg.Realms = []config.Realm{{Name: "r", Socket: socket, BrokerUID: uid, BrokerUIDConfigured: true, FileBrowser: true}}
	cfg.ImageUploadMaxBytes = 1 << 20
	cfg.ImageStagingRoot = stagingRoot
	server := newServer(cfg, t.TempDir(), cfg.Ingress.CanonicalHost)

	call := func(method, target, body, base string) (int, http.Header, string) {
		t.Helper()
		media := ""
		if method != http.MethodGet {
			media = "application/octet-stream"
		}
		resp := ergoRequest(t, server, method, "http://localhost"+target, media, strings.NewReader(body), func(r *http.Request) {
			if base != "" {
				sum := sha256.Sum256([]byte(base))
				r.Header.Set("If-Match", `"`+hex.EncodeToString(sum[:])+`"`)
			}
		})
		return resp.Code, resp.Header(), resp.Body.String()
	}
	at := func(api, path string) string { return api + "?realm=r&path=" + url.QueryEscape(path) }

	code, _, body := call(http.MethodPost, "/api/session-files?realm=r&ext=.txt", "first\n", "")
	var staged struct {
		Path      string `json:"path"`
		ExpiresAt string `json:"expires_at"`
	}
	if err := json.Unmarshal([]byte(body), &staged); err != nil || code != http.StatusCreated || filepath.Dir(staged.Path) != stagingDir {
		t.Fatalf("stage=%d %s %v", code, body, err)
	}

	code, _, body = call(http.MethodGet, at("/api/files/stat", staged.Path), "", "")
	var stat struct {
		RootPath string `json:"root_path"`
		Staged   *struct {
			ExpiresAt    string `json:"expires_at"`
			EditMaxBytes int    `json:"edit_max_bytes"`
		} `json:"staged"`
	}
	if err := json.Unmarshal([]byte(body), &stat); err != nil || code != http.StatusOK || stat.RootPath != staged.Path || stat.Staged == nil || stat.Staged.EditMaxBytes != 2<<20 {
		t.Fatalf("stat=%d %s %v", code, body, err)
	}
	read := func(want string) {
		t.Helper()
		code, header, body := call(http.MethodGet, at("/api/files/raw", staged.Path)+"&inline_text=1", "", "")
		if code != http.StatusOK || body != want || !strings.HasPrefix(header.Get("Content-Type"), "text/plain") {
			t.Fatalf("raw=%d %q, want %q", code, body, want)
		}
	}
	read("first\n")

	if code, _, body = call(http.MethodPut, at("/api/session-files", staged.Path), "second\n", "first\n"); code != http.StatusOK || !strings.Contains(body, staged.Path) {
		t.Fatalf("put=%d %s", code, body)
	}
	read("second\n")
	if code, _, body = call(http.MethodPut, at("/api/session-files", staged.Path), "third\n", "first\n"); code != http.StatusPreconditionFailed || !strings.Contains(body, `"conflict"`) {
		t.Fatalf("stale put=%d %s", code, body)
	}
	read("second\n")

	// A repository file stays read-only even under a name staging would mint,
	// and staging stays out of listings.
	if code, _, body = call(http.MethodPut, at("/api/session-files", repoFile), "overwritten\n", "repository\n"); code != http.StatusForbidden {
		t.Fatalf("repository put=%d %s", code, body)
	}
	if got, err := os.ReadFile(repoFile); err != nil || string(got) != "repository\n" {
		t.Fatalf("repository file=%q %v", got, err)
	}
	if code, _, body = call(http.MethodGet, at("/api/files/list", stagingDir), "", ""); code != http.StatusForbidden {
		t.Fatalf("staging list=%d %s", code, body)
	}
	if code, _, body = call(http.MethodGet, "/api/files/roots?realm=r", "", ""); code != http.StatusOK || strings.Contains(body, stagingDir) {
		t.Fatalf("roots=%d %s", code, body)
	}
}
