package frontdoor

import (
	"compress/gzip"
	"errors"
	"net/http"
	"strings"
	"time"

	"persea-terminal/internal/proto"
)

// GET and POST /api/composer-state share the preferences routes' rules: the
// ingress operator only, no-store, a bounded closed request and fixed error
// text. They exist only for the browser; the agent API has no route to them.

const (
	composerRequestMaxBytes = 1 << 20
	composerGzipMinBytes    = 1024
	// For a full state (even incompressible) or request over a slow phone link,
	// as long as the page itself waits (composer_sync.ts). The server's own 15 s
	// are for small ones.
	composerTransferTimeout = 180 * time.Second
)

type composerRecordView struct {
	RecordID  string `json:"record_id"`
	Scope     string `json:"scope"`
	Name      string `json:"name"`
	Draft     string `json:"draft"`
	DraftRev  uint64 `json:"draft_rev"`
	TouchedAt int64  `json:"touched_at"`
}

type composerEntryView struct {
	HistoryID string `json:"history_id"`
	RecordID  string `json:"record_id"`
	Text      string `json:"text"`
	State     string `json:"state"`
	At        int64  `json:"at"`
}

type composerStateView struct {
	StoreGen string               `json:"store_gen"`
	Rev      uint64               `json:"rev"`
	Records  []composerRecordView `json:"records"`
	History  []composerEntryView  `json:"history"`
}

func writeComposerJSON(w http.ResponseWriter, status int, value any) {
	body, err := encodeComposerJSON(value)
	if err != nil {
		http.Error(w, "composer state unavailable", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write(body)
}

// writeComposerState compresses the state for a phone: prompts shrink to about a
// third. It has only the operator's own text, and nobody else can add to it, so
// its compressed size tells an observer nothing about a secret.
func writeComposerState(w http.ResponseWriter, r *http.Request, view composerStateView) {
	body, err := encodeComposerJSON(view)
	if err != nil {
		http.Error(w, "composer state unavailable", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	if len(body) < composerGzipMinBytes || !acceptsGzip(r.Header.Values("Accept-Encoding")) {
		_, _ = w.Write(body)
		return
	}
	w.Header().Set("Content-Encoding", "gzip")
	// The level is valid, and a write fails only when the page is gone.
	compressed, _ := gzip.NewWriterLevel(w, gzip.BestSpeed)
	_, _ = compressed.Write(body)
	_ = compressed.Close()
}

func extendComposerDeadlines(w http.ResponseWriter) {
	rc := http.NewResponseController(w)
	deadline := time.Now().Add(composerTransferTimeout)
	_ = rc.SetReadDeadline(deadline)
	_ = rc.SetWriteDeadline(deadline)
}

// composerSession answers from the inventories' own observations, never from
// what the page says about the session.
func (s *Server) composerSession(scope string) (string, bool) {
	a, ok := dashboardScopeAuthority(scope)
	if !ok {
		return "", false
	}
	name := s.sessionNameForAuthority(a)
	return followableSessionName(name), name != ""
}

func (s *Server) getComposerState(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if _, ok := s.preferencesIdentity(w, r); !ok {
		return
	}
	if r.URL.RawQuery != "" {
		http.Error(w, "invalid composer state request", http.StatusBadRequest)
		return
	}
	if s.composer == nil {
		http.Error(w, "composer state unavailable", http.StatusServiceUnavailable)
		return
	}
	state, err := s.composer.current()
	if err != nil {
		http.Error(w, "composer state unavailable", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("ETag", "W/"+state.etag())
	w.Header().Add("Vary", "Accept-Encoding")
	if strings.TrimPrefix(strings.TrimSpace(r.Header.Get("If-None-Match")), "W/") == state.etag() {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	view := composerStateView{StoreGen: state.StoreGen, Rev: state.Rev, Records: make([]composerRecordView, len(state.Records)), History: make([]composerEntryView, len(state.History))}
	for i, record := range state.Records {
		view.Records[i] = composerRecordView{record.RecordID, record.Scope, record.Name, record.Draft, record.DraftRev, record.TouchedAt}
	}
	for i, entry := range state.History {
		view.History[i] = composerEntryView{entry.HistoryID, entry.RecordID, entry.Text, entry.State, entry.At}
	}
	extendComposerDeadlines(w)
	writeComposerState(w, r, view)
}

func (s *Server) postComposerState(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if _, ok := s.preferencesIdentity(w, r); !ok {
		return
	}
	if r.URL.RawQuery != "" || !jsonContentType(r) {
		http.Error(w, "invalid composer state request", http.StatusBadRequest)
		return
	}
	extendComposerDeadlines(w)
	var request composerRequest
	if err := decodeBoundedJSON(w, r, composerRequestMaxBytes, &request); err != nil {
		if errors.Is(err, errRequestTooLarge) {
			http.Error(w, "composer state request too large", http.StatusRequestEntityTooLarge)
			return
		}
		http.Error(w, "invalid composer state request", http.StatusBadRequest)
		return
	}
	valid := composerIDRE.MatchString(request.StoreGen) && len(request.Ops) > 0 && len(request.Ops) <= composerMaxOps
	for _, op := range request.Ops {
		valid = valid && op.valid()
	}
	if !valid {
		http.Error(w, "invalid composer state request", http.StatusBadRequest)
		return
	}
	if s.composer == nil {
		http.Error(w, "composer state unavailable", http.StatusServiceUnavailable)
		return
	}
	response, err := s.composer.apply(request, s.composerSession)
	if errors.Is(err, errComposerGeneration) {
		http.Error(w, "composer state was replaced", http.StatusConflict)
		return
	}
	if err != nil {
		frontLogf("component=frontdoor event=composer_state_write_failed error=%q", err.Error())
		http.Error(w, "composer state unavailable", http.StatusServiceUnavailable)
		return
	}
	writeComposerJSON(w, http.StatusOK, response)
}

// reconcileComposer moves drafts with their sessions, as aliases and favorites
// move. A store that cannot record it never hides the sessions.
func (s *Server) reconcileComposer(live []aliasSession, complete map[string]bool) {
	if !s.composer.usable() {
		return
	}
	blocked, err := s.composer.reconcile(live, complete)
	if err == nil && blocked == 0 {
		if s.composerDegraded.Swap(false) {
			frontLogf("component=frontdoor event=composer_state_recovered")
		}
		return
	}
	if s.composerDegraded.Swap(true) {
		return
	}
	if err != nil {
		frontLogf("component=frontdoor event=composer_state_degraded error=%q", err.Error())
	} else {
		frontLogf("component=frontdoor event=composer_state_degraded reason=no_room sessions=%d", blocked)
	}
}

// keepSessionName records the name that the broker confirmed for a kept
// ephemeral session, before an inventory lists it. A list of that realm that is
// still being read may have the name from before, so it is not applied.
func (s *Server) keepSessionName(a proto.Authority, name string) {
	s.inventoryEffectsMu.Lock()
	defer s.inventoryEffectsMu.Unlock()
	if s.realmListsApplied == nil {
		s.realmListsApplied = map[string]uint64{}
	}
	s.realmListsApplied[a.Realm] = s.inventoryClock.Add(1)
	s.sessionNamesMu.Lock()
	if s.sessionNames == nil {
		s.sessionNames = map[string]inventorySessionName{}
	}
	s.sessionNames[authorityKey(a)] = inventorySessionName{name, a.Realm + "\x00" + a.Server}
	s.sessionNamesMu.Unlock()
	if s.composer.usable() {
		if err := s.composer.rename(a, name); err != nil {
			frontLogf("component=frontdoor event=composer_state_write_failed error=%q", err.Error())
		}
	}
}
