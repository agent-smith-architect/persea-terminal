package frontdoor

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"persea-terminal/internal/config"
	"persea-terminal/internal/terminal"
)

const composerRoute = "http://localhost/api/composer-state"

func composerGet(t *testing.T, s *Server, etag string) *httptest.ResponseRecorder {
	t.Helper()
	return ergoRequest(t, s, "GET", composerRoute, "", nil, func(r *http.Request) {
		if etag != "" {
			r.Header.Set("If-None-Match", etag)
		}
	})
}

func TestComposerStateRoutes(t *testing.T) {
	s := composerServer(t, nil)
	first := composerGet(t, s, "")
	if first.Code != 200 || first.Header().Get("Cache-Control") != "no-store" || first.Header().Get("ETag") != `W/"`+s.composer.etag()+`"` {
		t.Fatalf("get=%d %v %s", first.Code, first.Header(), first.Body.String())
	}
	if want := `{"store_gen":"` + s.composer.state.StoreGen + `","rev":0,"records":[],"history":[]}`; first.Body.String() != want {
		t.Fatalf("body %s want %s", first.Body.String(), want)
	}
	same := composerGet(t, s, first.Header().Get("ETag"))
	if same.Code != http.StatusNotModified || same.Body.Len() != 0 || same.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("revalidation=%d %q", same.Code, same.Body.String())
	}
	composerPost(t, s, composerOp{OpID: "o1", Kind: composerOpDraft, Scope: composerScope(1), Text: "<b>"},
		composerOp{OpID: "o2", Kind: composerOpInsert, Scope: composerScope(1), HistoryID: "h1", Text: "prompt", State: composerUncertain, At: time.Now().UnixMilli()})
	changed := composerGet(t, s, first.Header().Get("ETag"))
	var view struct {
		Records []map[string]any `json:"records"`
		History []map[string]any `json:"history"`
	}
	if changed.Code != 200 || json.Unmarshal(changed.Body.Bytes(), &view) != nil || len(view.Records) != 1 || len(view.History) != 1 {
		t.Fatalf("get=%d %s", changed.Code, changed.Body.String())
	}
	if _, internal := view.Records[0]["draft_op"]; internal || len(view.Records[0]) != 6 || len(view.History[0]) != 5 || view.History[0]["state"] != composerUncertain {
		t.Fatalf("view %s", changed.Body.String())
	}
}

func TestComposerStateIsCompressed(t *testing.T) {
	s := composerServer(t, nil)
	get := func(encoding, etag string) *httptest.ResponseRecorder {
		t.Helper()
		w := ergoRequest(t, s, "GET", composerRoute, "", nil, func(r *http.Request) {
			if encoding != "" {
				r.Header.Set("Accept-Encoding", encoding)
			}
			if etag != "" {
				r.Header.Set("If-None-Match", etag)
			}
		})
		if w.Header().Get("Vary") != "Accept-Encoding" || w.Header().Get("ETag") != `W/"`+s.composer.etag()+`"` || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%q: headers %v", encoding, w.Header())
		}
		return w
	}
	if w := get("gzip", ""); w.Code != 200 || w.Header().Get("Content-Encoding") != "" || !json.Valid(w.Body.Bytes()) {
		t.Fatalf("a short state: %d %v", w.Code, w.Header())
	}
	// The longest Insert, of quotes only: twice as long as JSON.
	longest := strings.Repeat(`"`, terminal.MaxInputBytes)
	posted := composerPost(t, s, composerOp{OpID: "o1", Kind: composerOpInsert, Scope: composerScope(1), HistoryID: "h1", Text: longest, State: composerSent, At: time.Now().UnixMilli()})
	if posted.Results[0].Status != composerApplied {
		t.Fatalf("%+v", posted)
	}
	plain := get("", "")
	var view composerStateView
	if plain.Code != 200 || plain.Header().Get("Content-Encoding") != "" || json.Unmarshal(plain.Body.Bytes(), &view) != nil || len(view.History) != 1 || view.History[0].Text != longest {
		t.Fatalf("uncompressed: %d %v", plain.Code, plain.Header())
	}
	for encoding, compressed := range map[string]bool{
		"gzip": true, "br, gzip;q=0.5": true, "GZIP": true, "*": true, "gzip, deflate, br, zstd": true,
		"gzip;q=0": false, "*, gzip;q=0": false, "br": false, "identity": false, "gzip;q=x": false,
	} {
		w := get(encoding, `"other.1"`)
		body := w.Body.Bytes()
		if compressed {
			if w.Header().Get("Content-Encoding") != "gzip" || len(body) > plain.Body.Len()/2 || !gzipDecodesTo(body, plain.Body.Bytes()) {
				t.Fatalf("%q: %d bytes, %v", encoding, len(body), w.Header())
			}
		} else if w.Header().Get("Content-Encoding") != "" || !bytes.Equal(body, plain.Body.Bytes()) {
			t.Fatalf("%q: %d bytes, %v", encoding, len(body), w.Header())
		}
		if w.Code != 200 || w.Header().Get("Content-Type") != "application/json" {
			t.Fatalf("%q: %d %v", encoding, w.Code, w.Header())
		}
		for _, tag := range []string{w.Header().Get("ETag"), `"` + s.composer.etag() + `"`} {
			if same := get(encoding, tag); same.Code != http.StatusNotModified || same.Body.Len() != 0 || same.Header().Get("Content-Encoding") != "" {
				t.Fatalf("%q (%s): revalidation %d, %d bytes, %v", encoding, tag, same.Code, same.Body.Len(), same.Header())
			}
		}
	}
}

// A phone on a slow link takes longer for a full state, and for a long request,
// than the server allows for anything else.
func TestComposerStateOutlastsTheServerTimeouts(t *testing.T) {
	s := composerServer(t, nil)
	next := s.composer.next()
	text := strings.Repeat("t", composerTextMaxBytes)
	for i := 0; next.size() < composerFileMaxBytes-composerTextMaxBytes-1024; i++ {
		next.addEntry(fmt.Sprintf("h%d", i), "", text, composerSent, time.Now().UnixMilli())
	}
	if err := s.composer.commit(next); err != nil {
		t.Fatal(err)
	}
	const timeout = 100 * time.Millisecond
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	server := &http.Server{Handler: s.handler(), ReadHeaderTimeout: time.Second, ReadTimeout: timeout, WriteTimeout: timeout, ConnContext: func(ctx context.Context, conn net.Conn) context.Context {
		_ = conn.(*net.TCPConn).SetWriteBuffer(64 << 10)
		return context.WithValue(ctx, ingressKey{}, ingressIdentity{uid: s.cfg.Ingress.PeerUID})
	}}
	go func() { _ = server.Serve(listener) }()
	defer server.Close()
	client := &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{DisableCompression: true}}
	exchange := func(method string, body io.Reader) []byte {
		t.Helper()
		r, _ := http.NewRequest(method, "http://"+listener.Addr().String()+"/api/composer-state", body)
		r.Host = "localhost"
		for name, value := range map[string]string{
			"X-Forwarded-Host": s.cfg.Ingress.CanonicalHost, "X-Forwarded-Proto": "http", "Tailscale-User-Login": s.cfg.Ingress.OperatorLogin,
			"Origin": externalOrigin(s.cfg.Ingress), "Sec-Fetch-Site": "same-origin", "Cookie": csrfCookie + "=" + ergoCSRF, "X-Persea-CSRF": ergoCSRF, "Content-Type": "application/json",
		} {
			r.Header.Set(name, value)
		}
		w, err := client.Do(r)
		if err != nil {
			t.Fatalf("%s: %v", method, err)
		}
		defer w.Body.Close()
		time.Sleep(3 * timeout)
		read, err := io.ReadAll(w.Body)
		if err != nil || w.StatusCode != 200 {
			t.Fatalf("%s: %d after %d bytes: %v", method, w.StatusCode, len(read), err)
		}
		return read
	}
	var view composerStateView
	if err := json.Unmarshal(exchange("GET", nil), &view); err != nil || len(view.History) != len(next.History) {
		t.Fatalf("%d of %d prompts: %v", len(view.History), len(next.History), err)
	}
	body, _ := json.Marshal(composerRequest{StoreGen: view.StoreGen, KnownRev: view.Rev, Ops: []composerOp{{OpID: "o1", Kind: composerOpDraft, Scope: composerScope(1), Text: "slow"}}})
	exchange("POST", &slowChunkReader{data: body, chunk: len(body)/4 + 1, delay: timeout})
	if len(s.composer.state.Records) != 1 {
		t.Fatal("the slow request changed nothing")
	}
}

func TestComposerStateRouteRefusals(t *testing.T) {
	s := composerServer(t, nil)
	gen := s.composer.state.StoreGen
	op := `{"op_id":"o1","kind":"draft","scope":` + jsonString(composerScope(1)) + `,"text":"x"}`
	body := func(ops string) string { return `{"store_gen":"` + gen + `","known_rev":0,"ops":[` + ops + `]}` }
	post := func(payload string, mutate func(*http.Request)) *httptest.ResponseRecorder {
		return ergoRequest(t, s, "POST", composerRoute, "application/json", strings.NewReader(payload), mutate)
	}
	for _, method := range []string{"GET", "POST"} {
		for _, red := range ergoIdentityRedCases(s.cfg) {
			w := ergoRequest(t, s, method, composerRoute, "application/json", strings.NewReader(body(op)), red.mutate)
			if w.Code != red.status || w.Header().Get("Cache-Control") != "no-store" {
				t.Fatalf("%s %s: %d", method, red.name, w.Code)
			}
		}
	}
	if w := post(body(op), func(r *http.Request) { r.Header.Del("X-Persea-CSRF") }); w.Code != http.StatusForbidden {
		t.Fatalf("no CSRF token: %d", w.Code)
	}
	if w := ergoRequest(t, s, "GET", composerRoute+"?x=1", "", nil, nil); w.Code != 400 {
		t.Fatalf("query: %d", w.Code)
	}
	if w := ergoRequest(t, s, "POST", composerRoute, "text/plain", strings.NewReader(body(op)), nil); w.Code != 400 {
		t.Fatalf("media type: %d", w.Code)
	}
	if w := post(body(strings.Replace(op, `"x"`, jsonString(strings.Repeat("a", composerRequestMaxBytes)), 1)), nil); w.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized: %d", w.Code)
	}
	for name, payload := range map[string]string{
		"no operation":        body(""),
		"33 operations":       body(strings.TrimSuffix(strings.Repeat(op+",", 33), ",")),
		"unknown field":       body(strings.Replace(op, `"kind"`, `"extra":1,"kind"`, 1)),
		"unknown kind":        body(strings.Replace(op, `"draft"`, `"append"`, 1)),
		"no scope":            body(`{"op_id":"o1","kind":"draft","text":"x"}`),
		"malformed scope":     body(`{"op_id":"o1","kind":"draft","scope":"main","text":"x"}`),
		"malformed ID":        body(strings.Replace(op, `"o1"`, `"a b"`, 1)),
		"insert, no state":    body(`{"op_id":"o1","kind":"insert","scope":` + jsonString(composerScope(1)) + `,"text":"x","history_id":"h","at":1}`),
		"insert, blank text":  body(`{"op_id":"o1","kind":"insert","scope":` + jsonString(composerScope(1)) + `,"text":" ","history_id":"h","at":1,"state":"sent"}`),
		"delete, 1001 IDs":    body(`{"op_id":"o1","kind":"delete","history_ids":["` + strings.Repeat(`h","`, composerMaxHistory) + `h"]}`),
		"delete, no IDs":      body(`{"op_id":"o1","kind":"delete","history_ids":[]}`),
		"one bad, one good":   body(op + `,{"op_id":"o2","kind":"nope"}`),
		"no generation":       `{"known_rev":0,"ops":[` + op + `]}`,
		"negative revision":   body(strings.Replace(op, `"kind"`, `"seen_rev":-1,"kind"`, 1)),
		"duplicate key":       body(strings.Replace(op, `"kind"`, `"op_id":"o9","kind"`, 1)),
		"trailing data":       body(op) + "{}",
		"17 superseded saves": body(strings.Replace(op, `"kind"`, `"supersedes":["`+strings.Join(strings.Split(strings.Repeat("s", 17), ""), `","`)+`"],"kind"`, 1)),
	} {
		if w := post(payload, nil); w.Code != 400 || strings.Contains(w.Body.String(), "main") {
			t.Fatalf("%s: %d %s", name, w.Code, w.Body.String())
		}
	}
	if w := post(strings.Replace(body(op), gen, "gother", 1), nil); w.Code != http.StatusConflict {
		t.Fatalf("another generation: %d", w.Code)
	}
	if s.composer.state.Rev != 0 {
		t.Fatal("a refused request changed the store")
	}
	if w := post(body(op), nil); w.Code != 200 {
		t.Fatalf("the unmodified request: %d %s", w.Code, w.Body.String())
	}
	s.composer.file.dirSync = func(*os.File) error { return os.ErrInvalid }
	if w := post(body(op), nil); w.Code != 200 {
		t.Fatalf("a repeat needs no write: %d", w.Code)
	}
	if w := post(body(strings.Replace(strings.Replace(op, "o1", "o4", 1), `"x"`, `"y","base_rev":1`, 1)), nil); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("a write without a directory sync: %d", w.Code)
	}
	if w := composerGet(t, s, ""); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("read after the fault: %d", w.Code)
	}
}

func jsonString(text string) string {
	b, _ := json.Marshal(text)
	return string(b)
}

// The page asks nothing of a server without the store: no tag, no hint.
func TestComposerStateIsAnnouncedOnlyWhenUsable(t *testing.T) {
	static := writeTestStaticBundle(t, `<html><head><meta name="persea-style-nonce" content="`+styleNoncePlaceholder+`"></head><body></body></html>`)
	document := func(s *Server, path string) string {
		t.Helper()
		s.staticDir = static
		return ergoRequest(t, s, "GET", "http://localhost"+path, "", nil, nil).Body.String()
	}
	const days = `<meta name="persea-composer-retention-days" content="30">`
	hint := func(s *Server) bool {
		t.Helper()
		return strings.Contains(ergoRequest(t, s, "GET", "http://localhost/api/inventory", "", nil, nil).Body.String(), `"composer_etag"`)
	}
	on := composerServer(t, nil)
	tag := days + `<meta name="persea-composer-etag" content="` + on.composer.etag() + `">`
	for _, path := range []string{"/", "/terminal", "/workspace?engine=unified-dev"} {
		if strings.Count(document(on, path), tag) != 1 {
			t.Fatalf("%s has no tag", path)
		}
	}
	if strings.Contains(document(on, "/file"), "composer-retention") || !hint(on) {
		t.Fatal("announced on the wrong page, or not in the inventory")
	}
	on.composer.file.fault = os.ErrInvalid
	if strings.Contains(document(on, "/"), "composer-retention") || hint(on) {
		t.Fatal("a broken store is announced")
	}
	off := newServer(ergoFrontConfig(t), ".", "localhost:43210")
	if strings.Contains(document(off, "/"), "composer-retention") || hint(off) {
		t.Fatal("announced while off")
	}
	if w := composerGet(t, off, ""); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("get while off: %d", w.Code)
	}
	if w := ergoRequest(t, off, "POST", composerRoute, "application/json", strings.NewReader(`{"store_gen":"g","known_rev":0,"ops":[{"op_id":"o","kind":"delete","history_ids":["h"]}]}`), nil); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("post while off: %d", w.Code)
	}
}

func TestComposerStateHasNoAgentRoute(t *testing.T) {
	s := composerServer(t, func(cfg *config.Front) {
		cfg.AgentAPI = &config.AgentAPI{Enabled: true, AllowedUIDs: []uint32{uint32(os.Getuid())}}
	})
	r := httptest.NewRequest("GET", "http://localhost/api/composer-state", nil)
	r = r.WithContext(context.WithValue(r.Context(), agentPeerKey{}, agentPeerIdentity{uid: uint32(os.Getuid())}))
	w := httptest.NewRecorder()
	s.agentSocketHandler().ServeHTTP(w, r)
	if w.Code != http.StatusNotFound {
		t.Fatalf("agent socket: %d", w.Code)
	}
}

func TestComposerStoreFaultIsLoggedAtStart(t *testing.T) {
	cfg := ergoFrontConfig(t)
	cfg.ComposerRetentionDays = 30
	if err := os.WriteFile(filepath.Join(filepath.Dir(cfg.PreferencesStorePath), "composer-state.json"), []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	logged := []string{}
	previous := frontLogf
	frontLogf = func(format string, args ...any) { logged = append(logged, format) }
	defer func() { frontLogf = previous }()
	s := newServer(cfg, ".", cfg.Ingress.CanonicalHost)
	s.logUnavailableStores()
	if s.composerErr == nil || !strings.Contains(strings.Join(logged, "\n"), "store_unavailable") {
		t.Fatalf("%v %q", s.composerErr, logged)
	}
}
