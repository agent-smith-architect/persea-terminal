package frontdoor

import (
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"strconv"
	"strings"
)

// /api/snippets routes  under the shared route contract:
// ingress identity on every method, CSRF on every mutation (secure wrapper),
// Cache-Control: no-store on every response, strict method and content type,
// http.MaxBytesReader before any decode, DisallowUnknownFields, exactly one
// JSON value then EOF, and fixed bounded error text that never echoes a body,
// a label or a preview.

// snippetRequestMaxBytes bounds a JSON request. It leaves room for 1 MiB of
// text (an OSC 52 copy, or an edit) whose every byte needs a two-byte escape,
// plus label, origin and framing. Decoding JSON costs several times its size
// in memory, so larger text uses POST /api/snippets/text, which is raw.
const snippetRequestMaxBytes = 2<<20 + 64<<10

// Requests above this size get the transfer deadlines of an image upload; the
// server's 15-second default would cut off a slow link.
const snippetSmallRequestBytes = 128 << 10

func (s *Server) snippetIdentity(w http.ResponseWriter, r *http.Request) bool {
	id, ok := identity(r)
	if !ok || id.uid != s.cfg.Ingress.PeerUID || id.operator == "" || id.operator != s.cfg.Ingress.OperatorLogin {
		http.Error(w, "forbidden", http.StatusForbidden)
		return false
	}
	return true
}

// snippetGate is the shared prologue: no-store, identity, exact method,
// no query string, and the exact media type on mutations. It reports
// whether the handler may continue.
func (s *Server) snippetGate(w http.ResponseWriter, r *http.Request, method, allow string) bool {
	w.Header().Set("Cache-Control", "no-store")
	if !s.snippetIdentity(w, r) {
		return false
	}
	if r.Method != method {
		w.Header().Set("Allow", allow)
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return false
	}
	if r.URL.RawQuery != "" || (method != http.MethodGet && !jsonContentType(r)) {
		http.Error(w, "invalid snippet request", http.StatusBadRequest)
		return false
	}
	return true
}

func writeSnippet(w http.ResponseWriter, status int, r SnippetRecord) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(r)
}

// writeSnippetError maps store errors to the fixed status/text table. A
// conflict carries the current record so the page can re-read.
func writeSnippetError(w http.ResponseWriter, err error, current SnippetRecord) {
	switch {
	case errors.Is(err, errSnippetConflict):
		writeSnippet(w, http.StatusConflict, current)
	case errors.Is(err, errSnippetNotFound):
		http.Error(w, "snippet not found", http.StatusNotFound)
	case errors.Is(err, errSnippetTooLarge):
		http.Error(w, "snippet too large", http.StatusRequestEntityTooLarge)
	case errors.Is(err, errSnippetStoreFull):
		http.Error(w, "snippet store full", http.StatusInsufficientStorage)
	case errors.Is(err, errSnippetValidation):
		http.Error(w, "invalid snippet request", http.StatusBadRequest)
	default:
		http.Error(w, "snippet store unavailable", http.StatusServiceUnavailable)
	}
}

func (s *Server) snippetStoreReady(w http.ResponseWriter) bool {
	if s.snippetErr != nil || s.snippets == nil {
		http.Error(w, "snippet store unavailable", http.StatusServiceUnavailable)
		return false
	}
	return true
}

func (s *Server) decodeSnippetRequest(w http.ResponseWriter, r *http.Request, dst any) bool {
	if r.ContentLength > snippetSmallRequestBytes {
		s.extendImageTransferDeadlines(w, true, true)
	}
	if err := decodeBoundedJSON(w, r, snippetRequestMaxBytes, dst); err != nil {
		if errors.Is(err, errRequestTooLarge) {
			http.Error(w, "snippet too large", http.StatusRequestEntityTooLarge)
		} else {
			http.Error(w, "invalid snippet request", http.StatusBadRequest)
		}
		return false
	}
	return true
}

func (s *Server) listSnippets(w http.ResponseWriter, r *http.Request) {
	if !s.snippetGate(w, r, http.MethodGet, "GET, POST") || !s.snippetStoreReady(w) {
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"items": s.snippets.list()})
}

type snippetCreateWire struct {
	Kind      *string                 `json:"kind"`
	Label     *string                 `json:"label"`
	Body      *string                 `json:"body"`
	Pinned    *bool                   `json:"pinned"`
	Origin    *string                 `json:"origin"`
	Retention clipboardRetentionInput `json:"retention_seconds"`
}

func (s *Server) createSnippet(w http.ResponseWriter, r *http.Request) {
	if !s.snippetGate(w, r, http.MethodPost, "GET, POST") {
		return
	}
	var wire snippetCreateWire
	if !s.decodeSnippetRequest(w, r, &wire) {
		return
	}
	if wire.Kind == nil || wire.Body == nil {
		http.Error(w, "invalid snippet request", http.StatusBadRequest)
		return
	}
	// The closed grammar lives in the store; the route only refuses fields a
	// kind cannot carry so a clip never smuggles a label or a pin.
	if *wire.Kind == snippetKindClip && (wire.Label != nil || wire.Pinned != nil) {
		http.Error(w, "invalid snippet request", http.StatusBadRequest)
		return
	}
	label, pinned, origin := "", false, ""
	if wire.Label != nil {
		label = *wire.Label
	}
	if wire.Pinned != nil {
		pinned = *wire.Pinned
	}
	if wire.Origin != nil {
		origin = *wire.Origin
	}
	// The OSC 52 record is reached only through PUT /api/snippets/osc52; a
	// POST that names the reserved token is refused before the store sees it.
	if strings.TrimSpace(origin) == snippetOSCID {
		http.Error(w, "invalid snippet request", http.StatusBadRequest)
		return
	}
	if !s.snippetStoreReady(w) {
		return
	}
	retention := 0
	if wire.Retention.Present {
		retention = wire.Retention.Value
	} else if *wire.Kind == snippetKindClip {
		var ok bool
		retention, ok = s.clipboardDefault(w)
		if !ok {
			return
		}
	}
	record, err := s.snippets.create(*wire.Kind, label, *wire.Body, pinned, origin, retention)
	if err != nil {
		writeSnippetError(w, err, SnippetRecord{})
		return
	}
	writeSnippet(w, http.StatusCreated, record)
}

// createSnippetText serves POST /api/snippets/text: one clip as a raw
// text/plain body, with its origin and retention in headers. It is the route
// for text of any size up to snippetBodyMaxBytes.
func (s *Server) createSnippetText(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !s.snippetIdentity(w, r) {
		return
	}
	if r.URL.RawQuery != "" || r.URL.ForceQuery || !plainTextContentType(r) {
		http.Error(w, "invalid snippet request", http.StatusBadRequest)
		return
	}
	if !s.snippetStoreReady(w) {
		return
	}
	origin, retention, ok := s.clipboardUploadMetadata(w, r)
	if !ok {
		return
	}
	release, admitted := s.admitUpload(r, snippetBodyMaxBytes)
	if !admitted {
		http.Error(w, "too many concurrent uploads", http.StatusTooManyRequests)
		return
	}
	defer release()
	s.extendImageTransferDeadlines(w, true, true)
	var body strings.Builder
	if r.ContentLength > 0 {
		body.Grow(int(min(r.ContentLength, snippetBodyMaxBytes)))
	}
	if _, err := io.Copy(&body, http.MaxBytesReader(w, r.Body, snippetBodyMaxBytes)); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			http.Error(w, "snippet too large", http.StatusRequestEntityTooLarge)
		} else {
			http.Error(w, "invalid snippet request", http.StatusBadRequest)
		}
		return
	}
	record, err := s.snippets.create(snippetKindClip, "", body.String(), false, origin, retention)
	if err != nil {
		writeSnippetError(w, err, SnippetRecord{})
		return
	}
	writeSnippet(w, http.StatusCreated, record)
}

func plainTextContentType(r *http.Request) bool {
	values := r.Header.Values("Content-Type")
	if len(values) != 1 {
		return false
	}
	media, params, err := mime.ParseMediaType(values[0])
	charset, present := params["charset"]
	return err == nil && media == "text/plain" && (!present || strings.EqualFold(charset, "utf-8"))
}

// getSnippetText serves GET /api/snippets/{id}/text: an item's exact text.
func (s *Server) getSnippetText(w http.ResponseWriter, r *http.Request) {
	if !s.snippetGate(w, r, http.MethodGet, "GET") || !s.snippetStoreReady(w) {
		return
	}
	if err := s.serveSnippetText(w, r.PathValue("id")); err != nil {
		writeSnippetError(w, err, SnippetRecord{})
	}
}

// serveSnippetText streams an item from its file. A non-nil error means that
// nothing was written yet. The text is untrusted terminal output, so it is
// never rendered as a page.
func (s *Server) serveSnippetText(w http.ResponseWriter, id string) error {
	size, text, err := s.snippets.text(id)
	if err != nil {
		return err
	}
	defer text.Close()
	s.extendImageTransferDeadlines(w, false, true)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="clipboard.txt"`)
	w.Header().Set("Content-Length", strconv.Itoa(size))
	_, _ = io.Copy(w, text)
	return nil
}

type snippetOSCWire struct {
	Body   *string `json:"body"`
	Origin *string `json:"origin"`
}

// parseOptionalIfMatch reads an optional quoted decimal revision. The three
// results are: absent (nil, true), valid (n, true), malformed (nil, false).
func parseOptionalIfMatch(r *http.Request) (*uint64, bool) {
	if _, present := r.Header[http.CanonicalHeaderKey("If-Match")]; !present {
		return nil, true
	}
	n, ok := parsePreferencesIfMatch(r)
	if !ok {
		return nil, false
	}
	return &n, true
}

// upsertOSCSnippet serves PUT /api/snippets/osc52: the
// idempotent upsert of the one global, server-owned OSC 52 record under the
// same mutation contract as every other mutation. Body {body, origin?}; origin is
// sanitized presentation metadata for the latest writer. An optional
// If-Match lets a device retry against a stale revision; absent means the
// last committed write wins.
func (s *Server) upsertOSCSnippet(w http.ResponseWriter, r *http.Request) {
	if !s.snippetGate(w, r, http.MethodPut, "PUT") {
		return
	}
	var wire snippetOSCWire
	if !s.decodeSnippetRequest(w, r, &wire) {
		return
	}
	expect, ok := parseOptionalIfMatch(r)
	if wire.Body == nil || !ok {
		http.Error(w, "invalid snippet request", http.StatusBadRequest)
		return
	}
	origin := ""
	if wire.Origin != nil {
		origin = *wire.Origin
	}
	if !s.snippetStoreReady(w) {
		return
	}
	retention, ready := s.clipboardDefault(w)
	if !ready {
		return
	}
	record, err := s.snippets.upsertOSC(*wire.Body, origin, expect, retention)
	if errors.Is(err, errSnippetConflict) {
		// CAS needs only a revision. Private publication content is never a
		// conflict-response read path, including after deletion or expiry.
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusPreconditionFailed)
		_ = json.NewEncoder(w).Encode(map[string]any{"id": snippetOSCID, "revision": record.Revision})
		return
	}
	if err != nil {
		writeSnippetError(w, err, SnippetRecord{})
		return
	}
	writeSnippet(w, http.StatusOK, record)
}

type snippetUpdateWire struct {
	Label     *string                 `json:"label"`
	Body      *string                 `json:"body"`
	Pinned    *bool                   `json:"pinned"`
	Revision  *uint64                 `json:"revision"`
	Retention clipboardRetentionInput `json:"retention_seconds"`
}

func (s *Server) updateSnippet(w http.ResponseWriter, r *http.Request) {
	if !s.snippetGate(w, r, http.MethodPatch, "PATCH, DELETE") {
		return
	}
	id := r.PathValue("id")
	var wire snippetUpdateWire
	if !s.decodeSnippetRequest(w, r, &wire) {
		return
	}
	if wire.Revision == nil || *wire.Revision == 0 {
		http.Error(w, "invalid snippet request", http.StatusBadRequest)
		return
	}
	if !snippetIDRE.MatchString(id) {
		http.Error(w, "snippet not found", http.StatusNotFound)
		return
	}
	if !s.snippetStoreReady(w) {
		return
	}
	record, err := s.snippets.update(id, snippetUpdate{Label: wire.Label, Body: wire.Body, Pinned: wire.Pinned, RetentionSeconds: wire.Retention.pointer()}, *wire.Revision)
	if err != nil {
		writeSnippetError(w, err, record)
		return
	}
	writeSnippet(w, http.StatusOK, record)
}

type snippetDeleteWire struct {
	Revision *uint64 `json:"revision"`
}

func (s *Server) deleteSnippet(w http.ResponseWriter, r *http.Request) {
	if !s.snippetGate(w, r, http.MethodDelete, "PATCH, DELETE") {
		return
	}
	id := r.PathValue("id")
	var wire snippetDeleteWire
	if !s.decodeSnippetRequest(w, r, &wire) {
		return
	}
	if wire.Revision == nil || *wire.Revision == 0 {
		http.Error(w, "invalid snippet request", http.StatusBadRequest)
		return
	}
	if !snippetIDRE.MatchString(id) && !isOSCSnippetID(id) {
		http.Error(w, "snippet not found", http.StatusNotFound)
		return
	}
	if !s.snippetStoreReady(w) {
		return
	}
	record, err := s.snippets.delete(id, *wire.Revision)
	if err != nil {
		writeSnippetError(w, err, record)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
