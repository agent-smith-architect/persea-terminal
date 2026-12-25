package frontdoor

import (
	"encoding/json"
	"errors"
	"net/http"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"persea-terminal/internal/proto"
)

const (
	sessionMetadataStoreVersion = 1
	sessionMetadataMaxBytes     = 256 << 10
	sessionMetadataMaxRecords   = 512
	sessionMetadataRoleMaxRunes = 64
	sessionMetadataNoteMaxRunes = 512
)

var (
	errSessionMetadataUnavailable   = errors.New("session metadata store unavailable")
	errSessionMetadataValidation    = errors.New("invalid session metadata")
	errSessionMetadataFull          = errors.New("session metadata store full")
	errSessionMetadataConflict      = errors.New("session metadata revision conflict")
	errSessionProtectedUnlockDenied = errors.New("protected session can only be unlocked from the browser UI")
)

// SessionMetadataRecord holds lightweight operator/agent annotations and
// read-only protection for one tmux session. When bound to a live session,
// Incarnation pins the exact session identity so tmux renames retain the lock
// and a later unrelated session reusing the old name does not inherit it.
// Stored in a sibling file beside aliases inside the front's 0700 state dir.
type SessionMetadataRecord struct {
	Realm       string           `json:"realm"`
	Server      string           `json:"server"`
	Name        string           `json:"name"`
	Incarnation *proto.Authority `json:"session_incarnation,omitempty"`
	Role        string           `json:"role,omitempty"`
	Note        string           `json:"note,omitempty"`
	Protected   bool             `json:"protected,omitempty"`
	Revision    uint64           `json:"revision"`
	UpdatedAt   time.Time        `json:"updated_at"`
}

type sessionMetadataFile struct {
	Version int                     `json:"version"`
	Items   []SessionMetadataRecord `json:"items"`
}

type sessionMetadataStore struct {
	mu      sync.Mutex
	file    *durableFile
	now     func() time.Time
	records map[string]SessionMetadataRecord
}

func sessionMetadataKey(realm, server, name string) string {
	return realm + "\x00" + server + "\x00" + name
}

func sessionMetadataStorageKey(realm, server, name string, inc *proto.Authority) string {
	if inc != nil && inc.Valid() {
		return "inc:" + authorityKey(*inc)
	}
	return "name:" + sessionMetadataKey(realm, server, name)
}

func validSessionMetadataText(value string, maxRunes int) bool {
	if value == "" {
		return true
	}
	if !utf8.ValidString(value) || strings.TrimSpace(value) != value || utf8.RuneCountInString(value) > maxRunes {
		return false
	}
	for _, r := range value {
		if unicode.IsControl(r) || unicode.In(r, unicode.Cf) {
			return false
		}
	}
	return true
}

func validSessionMetadataTarget(realm, server, name string) bool {
	for _, v := range []string{realm, server, name} {
		if _, ok := workspaceLabel(v); !ok {
			return false
		}
	}
	return true
}

func cloneSessionMetadataRecord(rec SessionMetadataRecord) SessionMetadataRecord {
	if rec.Incarnation != nil {
		cp := *rec.Incarnation
		rec.Incarnation = &cp
	}
	return rec
}

func openSessionMetadataStore(aliasPath string) (*sessionMetadataStore, error) {
	if aliasPath == "" {
		return nil, errSessionMetadataUnavailable
	}
	path := filepath.Join(filepath.Dir(aliasPath), "session-metadata.json")
	file, err := openDurableFile(path, "session metadata", sessionMetadataMaxBytes, errSessionMetadataUnavailable)
	if err != nil {
		return nil, err
	}
	store := &sessionMetadataStore{
		file:    file,
		now:     time.Now,
		records: map[string]SessionMetadataRecord{},
	}
	data, exists, err := file.read()
	if err == nil && exists {
		var wire sessionMetadataFile
		if err = decodeStrict(data, &wire); err != nil || wire.Version != sessionMetadataStoreVersion || len(wire.Items) > sessionMetadataMaxRecords {
			err = errSessionMetadataUnavailable
		} else {
			for _, item := range wire.Items {
				if !validSessionMetadataTarget(item.Realm, item.Server, item.Name) ||
					!validSessionMetadataText(item.Role, sessionMetadataRoleMaxRunes) ||
					!validSessionMetadataText(item.Note, sessionMetadataNoteMaxRunes) ||
					item.UpdatedAt.IsZero() {
					err = errSessionMetadataUnavailable
					break
				}
				if item.Incarnation != nil {
					if !item.Incarnation.Valid() || item.Incarnation.Realm != item.Realm || item.Incarnation.Server != item.Server {
						err = errSessionMetadataUnavailable
						break
					}
				}
				if item.Revision == 0 {
					item.Revision = 1
				}
				key := sessionMetadataStorageKey(item.Realm, item.Server, item.Name, item.Incarnation)
				if _, dup := store.records[key]; dup {
					err = errSessionMetadataUnavailable
					break
				}
				store.records[key] = cloneSessionMetadataRecord(item)
			}
		}
	}
	if err != nil {
		_ = file.fs.(rootAliasFS).root.Close()
		return nil, err
	}
	return store, nil
}

// lookup returns the metadata record for a session and fails closed with
// errSessionMetadataUnavailable whenever the store failed to load or latched a
// persistence fault. When auth is provided and valid, lookup matches the exact
// session incarnation first (surviving tmux renames) and only falls back to an
// unbound name-only record (never to a record bound to another incarnation).
func (s *sessionMetadataStore) lookup(realm, server, name string, auth *proto.Authority) (SessionMetadataRecord, bool, error) {
	if s == nil {
		return SessionMetadataRecord{}, false, errSessionMetadataUnavailable
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.file.fault != nil {
		return SessionMetadataRecord{}, false, errSessionMetadataUnavailable
	}
	if auth != nil && auth.Valid() {
		if rec, ok := s.records["inc:"+authorityKey(*auth)]; ok {
			return cloneSessionMetadataRecord(rec), true, nil
		}
	}
	if rec, ok := s.records["name:"+sessionMetadataKey(realm, server, name)]; ok {
		return cloneSessionMetadataRecord(rec), true, nil
	}
	return SessionMetadataRecord{}, false, nil
}

// reconcile follows tmux renames for incarnation-bound metadata records and
// binds unbound name-only records when that session comes online.
func (s *sessionMetadataStore) reconcile(live []aliasSession) {
	if s == nil || len(live) == 0 {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.file.fault != nil {
		return
	}
	dirty := false
	for _, sess := range live {
		if !sess.Authority.Valid() {
			continue
		}
		incKey := "inc:" + authorityKey(sess.Authority)
		if rec, ok := s.records[incKey]; ok {
			if rec.Name != sess.Name && validSessionMetadataTarget(rec.Realm, rec.Server, sess.Name) {
				rec.Name = sess.Name
				s.records[incKey] = rec
				dirty = true
			}
			continue
		}
		nameKey := "name:" + sessionMetadataKey(sess.Authority.Realm, sess.Authority.Server, sess.Name)
		if rec, ok := s.records[nameKey]; ok {
			authCopy := sess.Authority
			rec.Incarnation = &authCopy
			delete(s.records, nameKey)
			s.records[incKey] = rec
			dirty = true
		}
	}
	if dirty {
		_ = s.persistLocked()
	}
}

func (s *sessionMetadataStore) list() ([]SessionMetadataRecord, error) {
	if s == nil {
		return nil, errSessionMetadataUnavailable
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.file.fault != nil {
		return nil, s.file.fault
	}
	out := make([]SessionMetadataRecord, 0, len(s.records))
	for _, rec := range s.records {
		out = append(out, cloneSessionMetadataRecord(rec))
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Realm != out[j].Realm {
			return out[i].Realm < out[j].Realm
		}
		if out[i].Server != out[j].Server {
			return out[i].Server < out[j].Server
		}
		if out[i].Name != out[j].Name {
			return out[i].Name < out[j].Name
		}
		return sessionMetadataStorageKey(out[i].Realm, out[i].Server, out[i].Name, out[i].Incarnation) <
			sessionMetadataStorageKey(out[j].Realm, out[j].Server, out[j].Name, out[j].Incarnation)
	})
	return out, nil
}

// put updates a session's optional role, note, and read-only protected flag.
// Nil pointer fields preserve the stored value. When expectedRevision is non-nil
// and does not match the current revision, put fails closed with
// errSessionMetadataConflict. When allowUnlock is false (the Agent API path),
// turning protected from true to false is refused with
// errSessionProtectedUnlockDenied.
func (s *sessionMetadataStore) put(
	realm, server, name string,
	auth *proto.Authority,
	expectedRevision *uint64,
	role *string,
	note *string,
	protected *bool,
	allowUnlock bool,
) (SessionMetadataRecord, error) {
	if s == nil {
		return SessionMetadataRecord{}, errSessionMetadataUnavailable
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.file.fault != nil {
		return SessionMetadataRecord{}, s.file.fault
	}
	if !validSessionMetadataTarget(realm, server, name) {
		return SessionMetadataRecord{}, errSessionMetadataValidation
	}
	var targetKey string
	var prev SessionMetadataRecord
	var existed bool
	var migratedNameKey string
	if auth != nil && auth.Valid() {
		if auth.Realm != realm || auth.Server != server {
			return SessionMetadataRecord{}, errSessionMetadataValidation
		}
		targetKey = "inc:" + authorityKey(*auth)
		if rec, ok := s.records[targetKey]; ok {
			prev, existed = rec, true
		} else {
			nameKey := "name:" + sessionMetadataKey(realm, server, name)
			if rec, ok := s.records[nameKey]; ok {
				prev, existed, migratedNameKey = rec, true, nameKey
			}
		}
	} else {
		targetKey = "name:" + sessionMetadataKey(realm, server, name)
		prev, existed = s.records[targetKey]
	}
	if expectedRevision != nil && prev.Revision != *expectedRevision {
		return cloneSessionMetadataRecord(prev), errSessionMetadataConflict
	}

	next := cloneSessionMetadataRecord(prev)
	next.Realm, next.Server, next.Name = realm, server, name
	if auth != nil && auth.Valid() {
		authCopy := *auth
		next.Incarnation = &authCopy
	}
	if role != nil {
		trimmed := strings.TrimSpace(*role)
		if !validSessionMetadataText(trimmed, sessionMetadataRoleMaxRunes) {
			return SessionMetadataRecord{}, errSessionMetadataValidation
		}
		next.Role = trimmed
	}
	if note != nil {
		trimmed := strings.TrimSpace(*note)
		if !validSessionMetadataText(trimmed, sessionMetadataNoteMaxRunes) {
			return SessionMetadataRecord{}, errSessionMetadataValidation
		}
		next.Note = trimmed
	}
	if protected != nil {
		if prev.Protected && !*protected && !allowUnlock {
			return cloneSessionMetadataRecord(prev), errSessionProtectedUnlockDenied
		}
		next.Protected = *protected
	}
	next.Revision = prev.Revision + 1
	next.UpdatedAt = s.now().UTC()
	empty := next.Role == "" && next.Note == "" && !next.Protected
	if migratedNameKey != "" {
		delete(s.records, migratedNameKey)
	}
	if empty {
		delete(s.records, targetKey)
	} else {
		if !existed && len(s.records) >= sessionMetadataMaxRecords {
			if migratedNameKey != "" {
				s.records[migratedNameKey] = prev
			}
			return SessionMetadataRecord{}, errSessionMetadataFull
		}
		s.records[targetKey] = cloneSessionMetadataRecord(next)
	}
	if err := s.persistLocked(); err != nil {
		if s.file.fault == nil {
			if existed {
				if migratedNameKey != "" {
					delete(s.records, targetKey)
					s.records[migratedNameKey] = prev
				} else {
					s.records[targetKey] = prev
				}
			} else {
				delete(s.records, targetKey)
			}
		}
		return SessionMetadataRecord{}, err
	}
	return cloneSessionMetadataRecord(next), nil
}

func (s *sessionMetadataStore) persistLocked() error {
	items := make([]SessionMetadataRecord, 0, len(s.records))
	for _, rec := range s.records {
		items = append(items, cloneSessionMetadataRecord(rec))
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].Realm != items[j].Realm {
			return items[i].Realm < items[j].Realm
		}
		if items[i].Server != items[j].Server {
			return items[i].Server < items[j].Server
		}
		if items[i].Name != items[j].Name {
			return items[i].Name < items[j].Name
		}
		return sessionMetadataStorageKey(items[i].Realm, items[i].Server, items[i].Name, items[i].Incarnation) <
			sessionMetadataStorageKey(items[j].Realm, items[j].Server, items[j].Name, items[j].Incarnation)
	})
	body, err := json.Marshal(sessionMetadataFile{Version: sessionMetadataStoreVersion, Items: items})
	if err != nil {
		return err
	}
	if err := s.file.write(body); err != nil {
		if errors.Is(err, errStoreOversized) {
			return errSessionMetadataFull
		}
		return err
	}
	return nil
}

// Browser UI route: GET /api/session-metadata
func (s *Server) getSessionMetadata(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if s.cfg.Ingress.PeerUIDConfigured && !s.workspaceIdentity(w, r) {
		return
	}
	if r.URL.RawQuery != "" {
		http.Error(w, "invalid session metadata request", http.StatusBadRequest)
		return
	}
	if s.sessionMetadataErr != nil || s.sessionMetadata == nil {
		http.Error(w, "session metadata unavailable", http.StatusServiceUnavailable)
		return
	}
	items, err := s.sessionMetadata.list()
	if err != nil {
		http.Error(w, "session metadata unavailable", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"version": sessionMetadataStoreVersion, "items": items})
}

// Browser UI route: PUT /api/session-metadata (human browser only; may unlock protected sessions)
func (s *Server) putSessionMetadata(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if s.cfg.Ingress.PeerUIDConfigured && !s.workspaceIdentity(w, r) {
		return
	}
	if r.URL.RawQuery != "" || !jsonContentType(r) {
		http.Error(w, "invalid session metadata request", http.StatusBadRequest)
		return
	}
	if s.sessionMetadataErr != nil || s.sessionMetadata == nil {
		http.Error(w, "session metadata unavailable", http.StatusServiceUnavailable)
		return
	}
	var req struct {
		Realm            string  `json:"realm"`
		Server           string  `json:"server"`
		Name             string  `json:"name"`
		SessionID        string  `json:"session_id,omitempty"`
		ExpectedRevision *uint64 `json:"expected_revision,omitempty"`
		Role             *string `json:"role,omitempty"`
		Note             *string `json:"note,omitempty"`
		Protected        *bool   `json:"protected,omitempty"`
	}
	if err := decodeBoundedJSON(w, r, 8<<10, &req); err != nil {
		if errors.Is(err, errRequestTooLarge) {
			http.Error(w, "session metadata request too large", http.StatusRequestEntityTooLarge)
		} else {
			http.Error(w, "invalid session metadata request", http.StatusBadRequest)
		}
		return
	}
	if !s.hasRealm(req.Realm) {
		http.Error(w, "unknown realm", http.StatusBadRequest)
		return
	}
	var auth *proto.Authority
	if target, status, code := s.resolveAgentSessionByIDOrName(r.Context(), req.Realm, req.Server, req.Name, req.SessionID); code == "" {
		a := target.session.Authority
		auth = &a
		req.Name = target.session.Name
	} else if req.SessionID != "" {
		if code == "session_changed" || status == http.StatusConflict {
			http.Error(w, "session identity changed", http.StatusConflict)
		} else if status == http.StatusServiceUnavailable {
			http.Error(w, "realm unavailable", http.StatusServiceUnavailable)
		} else {
			http.Error(w, "session not found", http.StatusConflict)
		}
		return
	}
	rec, err := s.sessionMetadata.put(req.Realm, req.Server, req.Name, auth, req.ExpectedRevision, req.Role, req.Note, req.Protected, true)
	if err != nil {
		switch {
		case errors.Is(err, errSessionMetadataConflict):
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusConflict)
			_ = json.NewEncoder(w).Encode(rec)
		case errors.Is(err, errSessionMetadataValidation):
			http.Error(w, "invalid session metadata request", http.StatusBadRequest)
		case errors.Is(err, errSessionMetadataFull):
			http.Error(w, "session metadata store full", http.StatusInsufficientStorage)
		default:
			http.Error(w, "session metadata unavailable", http.StatusServiceUnavailable)
		}
		return
	}
	// If the operator just protected the session, immediately invalidate any
	// active agent badge and wait for any earlier in-flight agent write on this
	// session to settle before returning 200 OK.
	if req.Protected != nil && *req.Protected {
		keys := s.activityKeysForSession(req.Realm, req.Server, req.Name, auth)
		s.agentActivity.invalidateAgentBadges(keys...)
		s.agentActivity.waitSessionWritesSettled(keys...)
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(rec)
}

// Browser UI route: POST /api/agent-takeover
// Lets the operator immediately take over a session from an active agent (or
// resume agent access after an explicit pause).
func (s *Server) agentTakeover(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if s.cfg.Ingress.PeerUIDConfigured && !s.workspaceIdentity(w, r) {
		return
	}
	if r.URL.RawQuery != "" || !jsonContentType(r) {
		http.Error(w, "invalid agent takeover request", http.StatusBadRequest)
		return
	}
	var req struct {
		Realm     string `json:"realm"`
		Server    string `json:"server"`
		Name      string `json:"name"`
		SessionID string `json:"session_id,omitempty"`
		Resume    bool   `json:"resume,omitempty"`
	}
	if err := decodeBoundedJSON(w, r, 4<<10, &req); err != nil || !validSessionMetadataTarget(req.Realm, req.Server, req.Name) || !s.hasRealm(req.Realm) {
		http.Error(w, "invalid agent takeover request", http.StatusBadRequest)
		return
	}
	var auth *proto.Authority
	if target, status, code := s.resolveAgentSessionByIDOrName(r.Context(), req.Realm, req.Server, req.Name, req.SessionID); code == "" {
		a := target.session.Authority
		auth = &a
		req.Name = target.session.Name
	} else if req.SessionID != "" {
		if status == http.StatusServiceUnavailable {
			http.Error(w, "realm unavailable", http.StatusServiceUnavailable)
		} else {
			http.Error(w, "session identity changed", http.StatusConflict)
		}
		return
	}
	keys := s.activityKeysForSession(req.Realm, req.Server, req.Name, auth)
	for _, sid := range s.sessionIDsForName(req.Realm, req.Server, req.Name) {
		keys = append(keys, sessionMetadataKey(req.Realm, req.Server, sid))
	}
	if req.Resume {
		for _, key := range keys {
			s.agentActivity.clearHumanPauseKey(key)
		}
	} else {
		for _, key := range keys {
			s.agentActivity.humanTakeoverKey(key, agentHumanTakeoverPause)
		}
		// Only acknowledge Take over after any earlier in-flight broker write
		// on this session has settled.
		s.agentActivity.waitSessionWritesSettled(keys...)
	}
	snap := s.sessionActivityForKeys(keys...)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"realm":        req.Realm,
		"server":       req.Server,
		"name":         req.Name,
		"human_paused": snap.HumanPaused,
		"paused_until": snap.PausedUntil,
	})
}

func (s *Server) hasRealm(name string) bool {
	for _, r := range s.cfg.Realms {
		if r.Name == name {
			return true
		}
	}
	return false
}
