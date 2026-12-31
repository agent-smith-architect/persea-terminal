package frontdoor

import (
	"bytes"
	"encoding/json"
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

func TestNotesAPIEndToEndDecoupledAndConfined(t *testing.T) {
	staticDir := writeTestStaticBundle(t, `<!doctype html><html><head><meta name="persea-style-nonce" content="__PERSEA_STYLE_NONCE__"></head><body></body></html>`)

	notesParent, err := os.MkdirTemp("", "persea-notes-api-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(notesParent) })
	notesDir := filepath.Join(notesParent, "r")
	if err := os.MkdirAll(notesDir, 0o700); err != nil {
		t.Fatal(err)
	}

	sockDir, err := os.MkdirTemp("", "pna")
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
	cfg.Realms = []config.Realm{{
		Name:                "r",
		Socket:              sockPath,
		BrokerUID:           uint32(os.Getuid()),
		BrokerUIDConfigured: true,
		FileBrowser:         false, // Explicitly decoupled from FileBrowser!
		Notes:               true,
	}}
	s := newServer(cfg, staticDir, cfg.Ingress.CanonicalHost)

	// 1. HTML document advertises persea-note-realms and persea-notes-root even with FileBrowser=false.
	for _, route := range []string{"/", "/terminal", "/workspace", "/file"} {
		docResp := ergoRequest(t, s, http.MethodGet, "http://localhost"+route, "", nil, nil)
		if docResp.Code != http.StatusOK || !strings.Contains(docResp.Body.String(), `<meta name="persea-note-realms" content="r">`) {
			t.Fatalf("missing persea-note-realms meta tag on %s: status=%d body=%s", route, docResp.Code, docResp.Body.String())
		}
		wantRootTag := `<meta name="persea-notes-root" content="` + notesParent + `">`
		if !strings.Contains(docResp.Body.String(), wantRootTag) {
			t.Fatalf("missing %s on %s: status=%d body=%s", wantRootTag, route, docResp.Code, docResp.Body.String())
		}
	}

	// 2. Empty list returns notes_dir under notesParent/r.
	list0 := ergoRequest(t, s, http.MethodGet, "http://localhost/api/notes?realm=r", "", nil, nil)
	if list0.Code != http.StatusOK {
		t.Fatalf("list0 failed: status=%d body=%s", list0.Code, list0.Body.String())
	}
	var listRes proto.NoteListResponse
	if err := json.Unmarshal(list0.Body.Bytes(), &listRes); err != nil {
		t.Fatalf("decode list0: %v", err)
	}
	if listRes.NotesDir != notesDir || len(listRes.Items) != 0 {
		t.Fatalf("unexpected initial list: %+v", listRes)
	}

	// 3. Unconditional PUT (missing If-None-Match / If-Match) is rejected 400.
	uncond := ergoRequest(t, s, http.MethodPut, "http://localhost/api/notes/doc?realm=r&name=plan.md", "text/markdown", strings.NewReader("hi"), nil)
	if uncond.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for unconditional PUT, got %d body=%s", uncond.Code, uncond.Body.String())
	}

	// 4. PUT without CSRF is rejected 403 by ingress middleware.
	noCSRF := ergoRequest(t, s, http.MethodPut, "http://localhost/api/notes/doc?realm=r&name=plan.md", "text/markdown", strings.NewReader("hi"), func(r *http.Request) {
		r.Header.Del("X-Persea-CSRF")
		r.Header.Set("If-None-Match", "*")
	})
	if noCSRF.Code != http.StatusForbidden {
		t.Fatalf("expected 403 without CSRF, got %d", noCSRF.Code)
	}

	// 5. Create note via If-None-Match: * returns 201 + ETag + absolute path.
	createResp := ergoRequest(t, s, http.MethodPut, "http://localhost/api/notes/doc?realm=r&name=plan.md", "text/markdown; charset=utf-8", strings.NewReader("# Sprint Notes\n\nShip v0.1.90.\n"), func(r *http.Request) {
		r.Header.Set("If-None-Match", "*")
	})
	if createResp.Code != http.StatusCreated {
		t.Fatalf("create failed: status=%d body=%s", createResp.Code, createResp.Body.String())
	}
	etag1 := createResp.Header().Get("ETag")
	var created proto.NoteDocument
	if err := json.Unmarshal(createResp.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode created: %v", err)
	}
	if etag1 != `"`+created.SHA256+`"` || created.Path != filepath.Join(notesDir, "plan.md") {
		t.Fatalf("unexpected created doc/etag: etag=%q doc=%+v", etag1, created)
	}

	// 6. GET with matching If-None-Match returns 304 Not Modified.
	get304 := ergoRequest(t, s, http.MethodGet, "http://localhost/api/notes/doc?realm=r&name=plan.md", "", nil, func(r *http.Request) {
		r.Header.Set("If-None-Match", etag1)
	})
	if get304.Code != http.StatusNotModified || get304.Header().Get("ETag") != etag1 {
		t.Fatalf("expected 304 with matching ETag, got status=%d etag=%q", get304.Code, get304.Header().Get("ETag"))
	}

	// 7. Replace with stale ETag returns 412 with current document.
	staleSHA := strings.Repeat("0", 64)
	conflictResp := ergoRequest(t, s, http.MethodPut, "http://localhost/api/notes/doc?realm=r&name=plan.md", "text/markdown", strings.NewReader("stale edit"), func(r *http.Request) {
		r.Header.Set("If-Match", `"`+staleSHA+`"`)
	})
	if conflictResp.Code != http.StatusPreconditionFailed {
		t.Fatalf("expected 412 conflict, got %d body=%s", conflictResp.Code, conflictResp.Body.String())
	}
	var putConflict proto.NotePutResponse
	if err := json.Unmarshal(conflictResp.Body.Bytes(), &putConflict); err != nil || !putConflict.Conflict || putConflict.Current == nil || putConflict.Current.SHA256 != created.SHA256 {
		t.Fatalf("unexpected 412 payload: %+v err=%v", putConflict, err)
	}

	// 8. Replace with matching If-Match returns 200 and updates ETag.
	updateResp := ergoRequest(t, s, http.MethodPut, "http://localhost/api/notes/doc?realm=r&name=plan.md", "text/markdown", strings.NewReader("# Sprint Notes\n\nShipped.\n"), func(r *http.Request) {
		r.Header.Set("If-Match", etag1)
	})
	if updateResp.Code != http.StatusOK || updateResp.Header().Get("ETag") == etag1 {
		t.Fatalf("update failed: status=%d etag=%q body=%s", updateResp.Code, updateResp.Header().Get("ETag"), updateResp.Body.String())
	}

	var updated proto.NoteDocument
	if err := json.Unmarshal(updateResp.Body.Bytes(), &updated); err != nil {
		t.Fatalf("decode updated: %v", err)
	}

	// 9. Mutate set_title, delete, and restore via POST /api/notes/mutate.
	titleBody := []byte(`{"action":"set_title","name":"plan.md","title":"Release Plan","expected_title":""}`)
	titleResp := ergoRequest(t, s, http.MethodPost, "http://localhost/api/notes/mutate?realm=r", "application/json", bytes.NewReader(titleBody), nil)
	if titleResp.Code != http.StatusOK || !strings.Contains(titleResp.Body.String(), `"title":"Release Plan"`) {
		t.Fatalf("set_title failed: status=%d body=%s", titleResp.Code, titleResp.Body.String())
	}

	// Unconditional delete without expected_sha/If-Match must be rejected 400.
	uncondDel := ergoRequest(t, s, http.MethodPost, "http://localhost/api/notes/mutate?realm=r", "application/json", strings.NewReader(`{"action":"delete","name":"plan.md"}`), nil)
	if uncondDel.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for unconditional delete, got %d body=%s", uncondDel.Code, uncondDel.Body.String())
	}

	delBody, _ := json.Marshal(map[string]any{"action": "delete", "name": "plan.md", "expected_sha": updated.SHA256})
	delResp := ergoRequest(t, s, http.MethodPost, "http://localhost/api/notes/mutate?realm=r", "application/json", bytes.NewReader(delBody), nil)
	if delResp.Code != http.StatusOK {
		t.Fatalf("delete failed: status=%d body=%s", delResp.Code, delResp.Body.String())
	}
	var delOut proto.NoteMutateResponse
	if err := json.Unmarshal(delResp.Body.Bytes(), &delOut); err != nil || delOut.TrashID == "" {
		t.Fatalf("unexpected delete response: %+v err=%v", delOut, err)
	}

	restoreBody, _ := json.Marshal(map[string]any{"action": "restore", "trash_id": delOut.TrashID})
	restoreResp := ergoRequest(t, s, http.MethodPost, "http://localhost/api/notes/mutate?realm=r", "application/json", bytes.NewReader(restoreBody), nil)
	if restoreResp.Code != http.StatusOK || !strings.Contains(restoreResp.Body.String(), `"title":"Release Plan"`) {
		t.Fatalf("restore failed: status=%d body=%s", restoreResp.Code, restoreResp.Body.String())
	}

	// 10. Verify disabled realm returns 404.
	disabledResp := ergoRequest(t, s, http.MethodGet, "http://localhost/api/notes?realm=other", "", nil, nil)
	if disabledResp.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for unknown/disabled realm, got %d", disabledResp.Code)
	}

	// 11. P3-1: Title-only mutation changes GET ETag so If-None-Match returns 200
	// with updated title, subsequent GET returns 304, and PUT If-Match accepts
	// both the representation ETag and raw body SHA-256.
	getBefore := ergoRequest(t, s, http.MethodGet, "http://localhost/api/notes/doc?realm=r&name=plan.md", "", nil, nil)
	if getBefore.Code != http.StatusOK {
		t.Fatalf("getBefore failed: %d", getBefore.Code)
	}
	etagBefore := getBefore.Header().Get("ETag")
	renamePayload, _ := json.Marshal(map[string]any{
		"action":         "set_title",
		"name":           "plan.md",
		"title":          "Renamed On Device B",
		"expected_title": "Release Plan",
	})
	renameResp := ergoRequest(t, s, http.MethodPost, "http://localhost/api/notes/mutate?realm=r", "application/json", bytes.NewReader(renamePayload), nil)
	if renameResp.Code != http.StatusOK {
		t.Fatalf("rename failed: %d %s", renameResp.Code, renameResp.Body.String())
	}
	getAfterRename := ergoRequest(t, s, http.MethodGet, "http://localhost/api/notes/doc?realm=r&name=plan.md", "", nil, func(r *http.Request) {
		r.Header.Set("If-None-Match", etagBefore)
	})
	if getAfterRename.Code != http.StatusOK || !strings.Contains(getAfterRename.Body.String(), `"title":"Renamed On Device B"`) {
		t.Fatalf("expected 200 with updated title after rename, got %d %s", getAfterRename.Code, getAfterRename.Body.String())
	}
	etagAfter := getAfterRename.Header().Get("ETag")
	if etagAfter == etagBefore {
		t.Fatalf("expected ETag to change on title-only rename: %q", etagAfter)
	}
	getAfter304 := ergoRequest(t, s, http.MethodGet, "http://localhost/api/notes/doc?realm=r&name=plan.md", "", nil, func(r *http.Request) {
		r.Header.Set("If-None-Match", etagAfter)
	})
	if getAfter304.Code != http.StatusNotModified {
		t.Fatalf("expected 304 with updated representation ETag, got %d", getAfter304.Code)
	}
	putWithRepETag := ergoRequest(t, s, http.MethodPut, "http://localhost/api/notes/doc?realm=r&name=plan.md", "text/markdown", strings.NewReader("Updated body via rep ETag\n"), func(r *http.Request) {
		r.Header.Set("If-Match", etagAfter)
	})
	if putWithRepETag.Code != http.StatusOK {
		t.Fatalf("PUT If-Match with representation ETag failed: %d %s", putWithRepETag.Code, putWithRepETag.Body.String())
	}

	// 12. P2-6: Valid <=1 MiB note whose Go JSON escaping exceeds 4 MiB (e.g., 750 KiB
	// of '&' -> ~4.5 MiB escaped JSON) succeeds cleanly on PUT and GET.
	ampBody := strings.Repeat("&", 750*1024)
	putAmp := ergoRequest(t, s, http.MethodPut, "http://localhost/api/notes/doc?realm=r&name=amps.md", "text/markdown", strings.NewReader(ampBody), func(r *http.Request) {
		r.Header.Set("If-None-Match", "*")
	})
	if putAmp.Code != http.StatusCreated {
		t.Fatalf("750 KiB '&' note PUT failed: status=%d body=%s", putAmp.Code, putAmp.Body.String())
	}
	getAmp := ergoRequest(t, s, http.MethodGet, "http://localhost/api/notes/doc?realm=r&name=amps.md", "", nil, nil)
	if getAmp.Code != http.StatusOK {
		t.Fatalf("750 KiB '&' note GET failed: status=%d", getAmp.Code)
	}
	var ampDoc proto.NoteDocument
	if err := json.Unmarshal(getAmp.Body.Bytes(), &ampDoc); err != nil || ampDoc.Content != ampBody {
		t.Fatalf("750 KiB '&' note roundtrip mismatch: err=%v len=%d", err, len(ampDoc.Content))
	}
}

func TestNotesAPIRejectsSpoofedBrokerPath(t *testing.T) {
	staticDir := writeTestStaticBundle(t, `<!doctype html><html><head><meta name="persea-style-nonce" content="__PERSEA_STYLE_NONCE__"></head><body></body></html>`)

	sockDir, err := os.MkdirTemp("", "pns")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(sockDir) })
	sockPath := filepath.Join(sockDir, "spoof.sock")
	ln, err := net.Listen("unix", sockPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })

	// Fake broker that returns a path outside /var/lib/persea-terminal-notes/r.
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				_, _ = proto.ReadFrame(c)
				spoof, _ := json.Marshal(proto.NoteListResponse{
					Realm:    "r",
					NotesDir: "/etc/shadow",
					Items:    []proto.NoteSummary{{Name: "a.md", Path: "/etc/passwd"}},
				})
				_ = proto.WriteFrame(c, proto.FrameData, spoof)
				done, _ := json.Marshal(proto.Control{Type: proto.ControlNoteDone})
				_ = proto.WriteFrame(c, proto.FrameControl, done)
			}(conn)
		}
	}()

	cfg := ergoFrontConfig(t)
	cfg.Realms = []config.Realm{{
		Name:                "r",
		Socket:              sockPath,
		BrokerUID:           uint32(os.Getuid()),
		BrokerUIDConfigured: true,
		Notes:               true,
	}}
	s := newServer(cfg, staticDir, cfg.Ingress.CanonicalHost)

	resp := ergoRequest(t, s, http.MethodGet, "http://localhost/api/notes?realm=r", "", nil, nil)
	if resp.Code != http.StatusBadGateway || bytes.Contains(resp.Body.Bytes(), []byte("/etc/")) {
		t.Fatalf("expected 502 rejecting spoofed broker path, got status=%d body=%s", resp.Code, resp.Body.String())
	}
}

func TestNotesRootMetaDefaultAndOmittedWhenDisabled(t *testing.T) {
	staticDir := writeTestStaticBundle(t, `<!doctype html><html><head><meta name="persea-style-nonce" content="__PERSEA_STYLE_NONCE__"></head><body></body></html>`)

	// Default NotesRoot is advertised when Notes is enabled and cfg.NotesRoot is empty.
	enabledCfg := ergoFrontConfig(t)
	enabledCfg.NotesRoot = ""
	enabledCfg.Realms = []config.Realm{{
		Name:                "r",
		Socket:              "/tmp/unused.sock",
		BrokerUID:           uint32(os.Getuid()),
		BrokerUIDConfigured: true,
		Notes:               true,
	}}
	enabledServer := newServer(enabledCfg, staticDir, enabledCfg.Ingress.CanonicalHost)
	enabledDoc := ergoRequest(t, enabledServer, http.MethodGet, "http://localhost/file", "", nil, nil)
	wantDefault := `<meta name="persea-notes-root" content="` + config.DefaultNotesRoot + `">`
	if enabledDoc.Code != http.StatusOK || !strings.Contains(enabledDoc.Body.String(), wantDefault) {
		t.Fatalf("expected default %s, got status=%d body=%s", wantDefault, enabledDoc.Code, enabledDoc.Body.String())
	}

	// Omitted entirely when no realm has Notes enabled.
	disabledCfg := ergoFrontConfig(t)
	disabledCfg.NotesRoot = "/srv/custom-notes"
	disabledCfg.Realms = []config.Realm{{
		Name:                "r",
		Socket:              "/tmp/unused.sock",
		BrokerUID:           uint32(os.Getuid()),
		BrokerUIDConfigured: true,
		FileBrowser:         true,
		Notes:               false,
	}}
	disabledServer := newServer(disabledCfg, staticDir, disabledCfg.Ingress.CanonicalHost)
	disabledDoc := ergoRequest(t, disabledServer, http.MethodGet, "http://localhost/workspace", "", nil, nil)
	if disabledDoc.Code != http.StatusOK || strings.Contains(disabledDoc.Body.String(), "persea-notes-root") {
		t.Fatalf("expected persea-notes-root omitted when Notes disabled, got status=%d body=%s", disabledDoc.Code, disabledDoc.Body.String())
	}
}
