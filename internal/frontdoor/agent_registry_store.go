package frontdoor

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"persea-terminal/internal/proto"
)

const (
	agentRegistryStoreVersion          = 1
	agentRegistryMaxBytes              = 8 << 20
	agentRegistryMaxRecords            = 2048
	agentRegistryMaxVisits             = 32
	agentRegistryMaxWorkspacesPerVisit = 16
	agentRegistryAliasMaxRunes         = 80
	agentRegistryDescriptionMaxRunes   = 512
	agentRegistryDisappearGrace        = 5 * time.Second
	agentRegistryLifecycleFlushDelay   = 2 * time.Second
	agentRegistryActivityFlushInterval = 5 * time.Minute
	agentRegistryBase32Alphabet        = "abcdefghijklmnopqrstuvwxyz234567"
	agentRegistryMaxHandleSeq          = (1 << 25) - 1 // 5 base32 chars = 33,554,431
)

var (
	errAgentRegistryUnavailable = errors.New("agent registry unavailable")
	errAgentRegistryNotFound    = errors.New("agent not found")
	errAgentRegistryValidation  = errors.New("invalid agent registry mutation")
	errAgentRegistryConflict    = errors.New("agent revision conflict")
	errAgentRegistryLive        = errors.New("agent is currently live")
	errAgentRegistryFull        = errors.New("agent registry full")
	errAgentRegistryForbidden   = errors.New("agent access forbidden")
)

// AgentWorkspaceRef snapshots a workspace ID and display name so historical
// traceability survives workspace renames or deletions.
type AgentWorkspaceRef struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// AgentVisitRecord records one continuous occupancy of a terminal incarnation
// by a registered agent conversation. Private witness fields (Authority,
// PaneID, MarkerGen, ReportedAt) stay server-side and are never exported into
// public descriptors.
type AgentVisitRecord struct {
	Visit                     uint32              `json:"visit"`
	Server                    string              `json:"server"`
	Terminal                  string              `json:"terminal"`
	TerminalAlias             string              `json:"terminal_alias,omitempty"`
	StartedAt                 time.Time           `json:"started_at"`
	LastActiveAt              time.Time           `json:"last_active_at"`
	EndedAt                   *time.Time          `json:"ended_at,omitempty"`
	EndReason                 string              `json:"end_reason,omitempty"`
	LaunchCWD                 string              `json:"launch_cwd,omitempty"`
	Workspaces                []AgentWorkspaceRef `json:"workspaces,omitempty"`
	WorkspaceHistoryTruncated bool                `json:"workspace_history_truncated,omitempty"`
	Authority                 proto.Authority     `json:"authority"`
	PaneID                    string              `json:"pane_id,omitempty"`
	MarkerGen                 string              `json:"marker_gen,omitempty"`
	ReportedAt                int64               `json:"reported_at,omitempty"`
}

// AgentRegistryRecord is one durable conversation tracked across exits and
// terminal switches. Alias and Description belong to the conversation, not to
// any single tmux session.
type AgentRegistryRecord struct {
	Handle           string             `json:"handle"`
	Realm            string             `json:"realm"`
	BrokerUID        uint32             `json:"broker_uid"`
	Kind             string             `json:"kind"`
	AgentID          string             `json:"agent_id"`
	Role             string             `json:"role,omitempty"`
	Alias            string             `json:"alias,omitempty"`
	Description      string             `json:"description,omitempty"`
	Title            string             `json:"title,omitempty"`
	LaunchCWD        string             `json:"launch_cwd,omitempty"`
	Revision         uint64             `json:"revision"`
	FirstSeenAt      time.Time          `json:"first_seen_at"`
	LastActiveAt     time.Time          `json:"last_active_at"`
	EndedAt          *time.Time         `json:"ended_at,omitempty"`
	Status           string             `json:"status"`
	VisitCount       uint32             `json:"visit_count"`
	HistoryTruncated bool               `json:"history_truncated,omitempty"`
	Visits           []AgentVisitRecord `json:"visits"`

	// Volatile live-only presentation fields (never persisted to disk).
	LiveState    string `json:"-"`
	LivePresence string `json:"-"`
	Unverified   bool   `json:"-"`
}

type agentRegistryFile struct {
	Version    int                   `json:"version"`
	Namespace  string                `json:"namespace"`
	NextHandle uint64                `json:"next_handle"`
	Items      []AgentRegistryRecord `json:"items"`
}

type agentIdentityKey struct {
	realm string
	kind  string
	id    string
}

type agentLiveSummary struct {
	Handle       string
	Alias        string
	FirstSeenAt  int64
	LastActiveAt int64
	Revision     uint64
}

type agentObservedSession struct {
	Server        string
	Terminal      string
	TerminalAlias string
	Authority     proto.Authority
	Agent         *proto.AgentOccupant
	Witness       *proto.AgentWitness
	Workspaces    []AgentWorkspaceRef
}

type agentClearedHint struct {
	Server    string
	SessionID string
	PaneID    string
	MarkerGen string
}

type agentUnresolvedPane struct {
	Handle     string
	Visit      uint32
	Authority  proto.Authority
	PaneID     string
	MarkerGen  string
	Kind       string
	AgentID    string
	FetchClock uint64
}

type agentRealmObservation struct {
	Realm                  string
	BrokerUID              uint32
	Fetch                  realmFetch
	CompleteServers        map[string]bool
	CompleteSessionServers map[string]bool
	Sessions               []agentObservedSession
	ClearedHint            *agentClearedHint
}

type agentRegistryFilter struct {
	Realm       string
	BrokerUID   *uint32
	Status      string // "live" | "past" | "all"
	Kind        string
	Role        string
	Workspace   string // workspace ID or name substring/exact
	Terminal    string // "realm/server/name" or bare terminal name
	Query       string
	Since       time.Duration
	Limit       int
	Cursor      string
	ShowSubOnly bool
}

type agentRegistryCounts struct {
	Live      int `json:"live"`
	Past      int `json:"past"`
	Subagents int `json:"subagents"`
}

type agentRegistryStore struct {
	mu                sync.Mutex
	file              *durableFile
	now               func() time.Time
	namespace         string
	nextHandle        uint64
	maxBytes          int
	byHandle          map[string]*AgentRegistryRecord
	byIdentity        map[agentIdentityKey]string
	missingSince      map[string]map[uint32]time.Time // handle -> visit -> first missing time
	liveAuthsByServer map[string]map[string]string    // "realm\x00server" -> authorityKey -> current terminal name (volatile cache)
	realmLastEnded    map[string]uint64
	realmLastSeen     map[string]time.Time
	dirtyLifecycle    bool
	dirtyActivity     bool
	lastFlush         time.Time
	persistDegraded   bool
	notifyFlush       chan struct{}
	writeCountForTst  uint64
}

func validAgentRegistryNamespace(ns string) bool {
	if len(ns) != 3 {
		return false
	}
	for i := 0; i < len(ns); i++ {
		c := ns[i]
		if !((c >= 'a' && c <= 'z') || (c >= '2' && c <= '7')) {
			return false
		}
	}
	return true
}

func randomAgentRegistryNamespace() (string, error) {
	var raw [3]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	var out [3]byte
	for i := 0; i < 3; i++ {
		out[i] = agentRegistryBase32Alphabet[int(raw[i])&31]
	}
	return string(out[:]), nil
}

func formatAgentHandle(namespace string, seq uint64) (string, error) {
	if !validAgentRegistryNamespace(namespace) || seq == 0 || seq > agentRegistryMaxHandleSeq {
		return "", errAgentRegistryFull
	}
	var buf [5]byte
	v := seq
	for i := 4; i >= 0; i-- {
		buf[i] = agentRegistryBase32Alphabet[v&31]
		v >>= 5
	}
	h := proto.AgentHandlePrefix + namespace + string(buf[:])
	if !proto.ValidAgentHandle(h) {
		return "", errAgentRegistryFull
	}
	return h, nil
}

func parseAgentHandleSeq(handle, expectedNamespace string) (uint64, bool) {
	if !proto.ValidAgentHandle(handle) || !validAgentRegistryNamespace(expectedNamespace) {
		return 0, false
	}
	prefix := proto.AgentHandlePrefix + expectedNamespace
	if !strings.HasPrefix(handle, prefix) || len(handle) != len(prefix)+5 {
		return 0, false
	}
	var seq uint64
	for i := len(prefix); i < len(handle); i++ {
		idx := strings.IndexByte(agentRegistryBase32Alphabet, handle[i])
		if idx < 0 {
			return 0, false
		}
		seq = (seq << 5) | uint64(idx)
	}
	if seq == 0 || seq > agentRegistryMaxHandleSeq {
		return 0, false
	}
	return seq, true
}

func validAgentRegistryText(value string, maxRunes int) bool {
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

func sanitizeSingleParagraphText(raw string, maxRunes int) (string, bool) {
	if !utf8.ValidString(raw) {
		return "", false
	}
	var b strings.Builder
	b.Grow(len(raw))
	lastSpace := false
	runes := 0
	for _, r := range raw {
		if r == '\r' || r == '\n' || r == '\t' {
			if runes > 0 && !lastSpace {
				b.WriteByte(' ')
				lastSpace = true
				runes++
			}
			continue
		}
		if unicode.IsControl(r) || unicode.In(r, unicode.Cf) {
			return "", false
		}
		if r == ' ' {
			if runes == 0 || lastSpace {
				continue
			}
			lastSpace = true
		} else {
			lastSpace = false
		}
		runes++
		if runes > maxRunes {
			return "", false
		}
		b.WriteRune(r)
	}
	out := strings.TrimSpace(b.String())
	if utf8.RuneCountInString(out) > maxRunes {
		return "", false
	}
	return out, true
}

func cloneAgentVisit(v AgentVisitRecord) AgentVisitRecord {
	if v.EndedAt != nil {
		t := *v.EndedAt
		v.EndedAt = &t
	}
	if len(v.Workspaces) > 0 {
		ws := make([]AgentWorkspaceRef, len(v.Workspaces))
		copy(ws, v.Workspaces)
		v.Workspaces = ws
	}
	return v
}

func cloneAgentRecord(rec *AgentRegistryRecord) AgentRegistryRecord {
	cp := *rec
	if rec.EndedAt != nil {
		t := *rec.EndedAt
		cp.EndedAt = &t
	}
	if len(rec.Visits) > 0 {
		cp.Visits = make([]AgentVisitRecord, len(rec.Visits))
		for i, v := range rec.Visits {
			cp.Visits[i] = cloneAgentVisit(v)
		}
	}
	return cp
}

func openAgentRegistryStore(aliasPath string) (*agentRegistryStore, error) {
	if aliasPath == "" {
		return nil, errAgentRegistryUnavailable
	}
	path := filepath.Join(filepath.Dir(aliasPath), "agent-registry.json")
	file, err := openDurableFile(path, "agent registry", agentRegistryMaxBytes, errAgentRegistryUnavailable)
	if err != nil {
		return nil, err
	}
	ns, err := randomAgentRegistryNamespace()
	if err != nil {
		_ = file.fs.(rootAliasFS).root.Close()
		return nil, err
	}
	store := &agentRegistryStore{
		file:              file,
		now:               time.Now,
		namespace:         ns,
		nextHandle:        1,
		maxBytes:          agentRegistryMaxBytes,
		byHandle:          map[string]*AgentRegistryRecord{},
		byIdentity:        map[agentIdentityKey]string{},
		missingSince:      map[string]map[uint32]time.Time{},
		liveAuthsByServer: map[string]map[string]string{},
		realmLastEnded:    map[string]uint64{},
		realmLastSeen:     map[string]time.Time{},
		notifyFlush:       make(chan struct{}, 1),
	}
	data, exists, err := file.read()
	if err == nil && exists {
		var wire agentRegistryFile
		if decErr := decodeStrict(data, &wire); decErr != nil {
			err = fmt.Errorf("%w: %v", errAgentRegistryUnavailable, decErr)
		} else if wire.Version != agentRegistryStoreVersion || !validAgentRegistryNamespace(wire.Namespace) || wire.NextHandle == 0 || wire.NextHandle > agentRegistryMaxHandleSeq+1 || len(wire.Items) > agentRegistryMaxRecords {
			err = fmt.Errorf("%w: invalid registry header", errAgentRegistryUnavailable)
		} else {
			store.namespace = wire.Namespace
			store.nextHandle = wire.NextHandle
			var maxSeq uint64
			for _, item := range wire.Items {
				seq, seqOK := parseAgentHandleSeq(item.Handle, wire.Namespace)
				if !seqOK || seq >= wire.NextHandle {
					err = fmt.Errorf("%w: handle namespace or counter mismatch", errAgentRegistryUnavailable)
					break
				}
				if seq > maxSeq {
					maxSeq = seq
				}
				if verr := validateLoadedAgentRecord(&item); verr != nil {
					err = fmt.Errorf("%w: %v", errAgentRegistryUnavailable, verr)
					break
				}
				if _, dupH := store.byHandle[item.Handle]; dupH {
					err = fmt.Errorf("%w: duplicate handle", errAgentRegistryUnavailable)
					break
				}
				idKey := agentIdentityKey{realm: item.Realm, kind: item.Kind, id: item.AgentID}
				if _, dupI := store.byIdentity[idKey]; dupI {
					err = fmt.Errorf("%w: duplicate identity", errAgentRegistryUnavailable)
					break
				}
				rec := cloneAgentRecord(&item)
				// Records previously persisted as live start unverified across
				// front-door restarts until a complete realm observation confirms
				// or closes them.
				if rec.Status == "live" {
					rec.Unverified = true
				}
				store.byHandle[rec.Handle] = &rec
				store.byIdentity[idKey] = rec.Handle
			}
			if err == nil && maxSeq >= store.nextHandle {
				err = fmt.Errorf("%w: next_handle counter behind allocated handles", errAgentRegistryUnavailable)
			}
		}
	}
	if err != nil {
		_ = file.fs.(rootAliasFS).root.Close()
		return nil, err
	}
	return store, nil
}

func validateLoadedAgentRecord(rec *AgentRegistryRecord) error {
	if !proto.ValidAgentHandle(rec.Handle) {
		return errors.New("invalid handle")
	}
	if _, ok := workspaceLabel(rec.Realm); !ok {
		return errors.New("invalid realm")
	}
	canon := proto.CanonicalAgentKind(rec.Kind)
	if canon == "" || canon != rec.Kind {
		return errors.New("invalid canonical kind")
	}
	if !proto.ValidAgentID(rec.AgentID) {
		return errors.New("invalid agent id")
	}
	role, ok := proto.NormalizeAgentRole(rec.Role)
	if !ok {
		return errors.New("invalid role")
	}
	rec.Role = role
	if !validAgentRegistryText(rec.Alias, agentRegistryAliasMaxRunes) {
		return errors.New("invalid alias")
	}
	if !validAgentRegistryText(rec.Description, agentRegistryDescriptionMaxRunes) {
		return errors.New("invalid description")
	}
	if rec.Title != "" {
		clean, ok := proto.SanitizeAgentText(rec.Title, 96)
		if !ok || clean != rec.Title {
			return errors.New("invalid title")
		}
	}
	if rec.LaunchCWD != "" {
		clean, ok := proto.SanitizeAgentPath(rec.LaunchCWD)
		if !ok || clean != rec.LaunchCWD {
			return errors.New("invalid launch_cwd")
		}
	}
	if rec.Status != "live" && rec.Status != "ended" {
		return errors.New("invalid status")
	}
	if rec.FirstSeenAt.IsZero() || rec.LastActiveAt.IsZero() || rec.LastActiveAt.Before(rec.FirstSeenAt) {
		return errors.New("invalid timestamps")
	}
	if rec.Revision == 0 {
		return errors.New("zero revision")
	}
	if len(rec.Visits) == 0 || len(rec.Visits) > agentRegistryMaxVisits {
		return errors.New("invalid visits count")
	}
	if rec.VisitCount < uint32(len(rec.Visits)) {
		return errors.New("visit_count smaller than retained visits")
	}
	seenVisit := map[uint32]bool{}
	openVisits := 0
	for _, v := range rec.Visits {
		if v.Visit == 0 || v.Visit > rec.VisitCount || seenVisit[v.Visit] {
			return errors.New("duplicate or out-of-range visit number")
		}
		seenVisit[v.Visit] = true
		if _, ok := workspaceLabel(v.Server); !ok {
			return errors.New("invalid visit server")
		}
		if v.Terminal == "" || !validAgentRegistryText(v.Terminal, 128) {
			return errors.New("invalid visit terminal")
		}
		if !validAgentRegistryText(v.TerminalAlias, 128) {
			return errors.New("invalid visit terminal_alias")
		}
		if !v.Authority.Valid() || v.Authority.Realm != rec.Realm || v.Authority.Server != v.Server || v.Authority.UID != rec.BrokerUID {
			return errors.New("invalid visit authority")
		}
		if v.PaneID != "" && !proto.ValidAgentPaneID(v.PaneID) {
			return errors.New("invalid visit pane")
		}
		if v.MarkerGen != "" && !proto.ValidAgentGen(v.MarkerGen) {
			return errors.New("invalid visit gen")
		}
		if v.LaunchCWD != "" {
			clean, ok := proto.SanitizeAgentPath(v.LaunchCWD)
			if !ok || clean != v.LaunchCWD {
				return errors.New("invalid visit launch_cwd")
			}
		}
		if v.StartedAt.IsZero() || v.LastActiveAt.IsZero() || v.LastActiveAt.Before(v.StartedAt) {
			return errors.New("invalid visit timestamps")
		}
		if v.EndedAt == nil {
			openVisits++
		} else if v.EndedAt.Before(v.StartedAt) {
			return errors.New("visit ended before start")
		}
		if len(v.Workspaces) > agentRegistryMaxWorkspacesPerVisit {
			return errors.New("too many visit workspaces")
		}
		for _, ws := range v.Workspaces {
			if ws.ID == "" || !validAgentRegistryText(ws.ID, 64) || ws.Name == "" || !validAgentRegistryText(ws.Name, 128) {
				return errors.New("invalid visit workspace ref")
			}
		}
	}
	if rec.Status == "live" && (openVisits == 0 || rec.EndedAt != nil) {
		return errors.New("live status disagrees with visits")
	}
	if rec.Status == "ended" && (openVisits > 0 || rec.EndedAt == nil || rec.EndedAt.Before(rec.FirstSeenAt)) {
		return errors.New("ended status disagrees with visits")
	}
	return nil
}

func (s *agentRegistryStore) signalFlushLocked() {
	select {
	case s.notifyFlush <- struct{}{}:
	default:
	}
}

func sanitizeAgentWorkspaceRef(w AgentWorkspaceRef) (AgentWorkspaceRef, bool) {
	cleanID, idOK := sanitizeSingleParagraphText(w.ID, 64)
	cleanName, nameOK := sanitizeSingleParagraphText(w.Name, 128)
	if !idOK || !nameOK || cleanID == "" || cleanName == "" {
		return AgentWorkspaceRef{}, false
	}
	return AgentWorkspaceRef{ID: cleanID, Name: cleanName}, true
}

func mergeVisitWorkspaces(existing, incoming []AgentWorkspaceRef) ([]AgentWorkspaceRef, bool, bool) {
	if len(incoming) == 0 {
		return existing, false, false
	}
	byID := make(map[string]int, len(existing))
	out := make([]AgentWorkspaceRef, len(existing))
	copy(out, existing)
	for i, w := range out {
		byID[w.ID] = i
	}
	changed := false
	truncated := false
	for _, raw := range incoming {
		w, ok := sanitizeAgentWorkspaceRef(raw)
		if !ok {
			continue
		}
		if idx, ok := byID[w.ID]; ok {
			if out[idx].Name != w.Name {
				out[idx].Name = w.Name
				changed = true
			}
			continue
		}
		if len(out) >= agentRegistryMaxWorkspacesPerVisit {
			truncated = true
			continue
		}
		byID[w.ID] = len(out)
		out = append(out, w)
		changed = true
	}
	if changed {
		sort.Slice(out, func(i, j int) bool {
			if out[i].Name != out[j].Name {
				return out[i].Name < out[j].Name
			}
			return out[i].ID < out[j].ID
		})
	}
	return out, changed, truncated
}

func (s *agentRegistryStore) clearMissingVisitLocked(handle string, visit uint32) {
	if ms := s.missingSince[handle]; ms != nil {
		delete(ms, visit)
		if len(ms) == 0 {
			delete(s.missingSince, handle)
		}
	}
}

func effectiveObservedActivityTime(now time.Time, reportedAt int64) (time.Time, bool) {
	if reportedAt <= 0 {
		return time.Time{}, false
	}
	t := time.Unix(reportedAt, 0).UTC()
	// Reject wildly future or pre-2020 timestamps.
	if t.After(now.Add(60*time.Second)) || t.Before(time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)) {
		return time.Time{}, false
	}
	return t, true
}

func agentSummaryKey(auth proto.Authority, kind, id string) string {
	return authorityKey(auth) + "\x00" + proto.CanonicalAgentKind(kind) + "\x00" + id
}

// observeRealm reconciles one realm's broker inventory into the durable
// registry, returning compact live summaries for every corroborated reported
// conversation with an ID, plus any open visits whose pane is currently
// non-active in a still-live session so callers may probe them directly.
// Identical observations cause zero disk writes. Newly allocated handles are
// persisted synchronously before being published so crashes never recycle IDs.
func (s *agentRegistryStore) observeRealm(obs agentRealmObservation) (map[string]agentLiveSummary, []agentUnresolvedPane, bool, error) {
	if s == nil {
		return nil, nil, false, errAgentRegistryUnavailable
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.file.fault != nil {
		return nil, nil, false, errAgentRegistryUnavailable
	}
	// Dual-boundary fetch-order fence: reject observations that started before
	// the last accepted fetch finished for this realm. Return accepted=false so
	// callers (e.g. DELETE / describe) know this fetch was discarded.
	if obs.Fetch.started > 0 && obs.Fetch.started < s.realmLastEnded[obs.Realm] {
		return s.currentLiveSummariesLocked(obs), nil, false, nil
	}
	if obs.Fetch.ended > s.realmLastEnded[obs.Realm] {
		s.realmLastEnded[obs.Realm] = obs.Fetch.ended
	}
	now := s.now().UTC()
	s.realmLastSeen[obs.Realm] = now

	// Process observations in a deterministic canonical order so multi-visit
	// conversations never oscillate presentation metadata on identical polls.
	sessions := make([]agentObservedSession, len(obs.Sessions))
	copy(sessions, obs.Sessions)
	sort.Slice(sessions, func(i, j int) bool {
		if sessions[i].Server != sessions[j].Server {
			return sessions[i].Server < sessions[j].Server
		}
		if sessions[i].Authority.SessionID != sessions[j].Authority.SessionID {
			return sessions[i].Authority.SessionID < sessions[j].Authority.SessionID
		}
		pi, pj := "", ""
		if sessions[i].Witness != nil {
			pi = sessions[i].Witness.PaneID
		}
		if sessions[j].Witness != nil {
			pj = sessions[j].Witness.PaneID
		}
		return pi < pj
	})

	summaries := make(map[string]agentLiveSummary)
	seenOpenVisits := map[string]map[uint32]bool{} // handle -> visitNum -> seen
	// Track corroborated occupants by (authorityKey, paneID) to close replaced
	// conversations immediately without waiting for the disappearance grace.
	paneOccupant := map[string]agentIdentityKey{}
	// Track live session authorities, active panes, and witness states.
	liveAuths := map[string]bool{}
	liveAuthsBySrv := map[string]map[string]string{}
	activePaneByAuth := map[string]string{}
	sessionUnavailable := map[string]bool{}
	for _, sess := range sessions {
		if !sess.Authority.Valid() {
			continue
		}
		ak := authorityKey(sess.Authority)
		liveAuths[ak] = true
		if liveAuthsBySrv[sess.Server] == nil {
			liveAuthsBySrv[sess.Server] = map[string]string{}
		}
		liveAuthsBySrv[sess.Server][ak] = sess.Terminal
		if sess.Witness != nil && sess.Witness.Valid() {
			if sess.Witness.PaneID != "" {
				activePaneByAuth[ak] = sess.Witness.PaneID
			}
			if sess.Witness.Evidence == proto.AgentWitnessUnavailable {
				sessionUnavailable[ak] = true
			}
		}
	}
	// Refresh volatile live-authority cache so refresh=0 list queries preserve
	// incarnation-pinned terminal liveness and current renamed session names
	// without extra broker round-trips.
	completeSessServers := obs.CompleteSessionServers
	if len(completeSessServers) == 0 {
		completeSessServers = obs.CompleteServers
	}
	for srv := range completeSessServers {
		cacheKey := obs.Realm + "\x00" + srv
		if auths := liveAuthsBySrv[srv]; len(auths) > 0 {
			s.liveAuthsByServer[cacheKey] = auths
		} else {
			delete(s.liveAuthsByServer, cacheKey)
		}
	}
	for srv, auths := range liveAuthsBySrv {
		if completeSessServers[srv] {
			continue
		}
		cacheKey := obs.Realm + "\x00" + srv
		if s.liveAuthsByServer[cacheKey] == nil {
			s.liveAuthsByServer[cacheKey] = map[string]string{}
		}
		for ak, name := range auths {
			s.liveAuthsByServer[cacheKey][ak] = name
		}
	}

	type observedPresentation struct {
		visit uint32
		role  string
		title string
		cwd   string
	}
	canonicalPres := map[string]observedPresentation{}

	prevNextHandle := s.nextHandle
	prevDirtyLifecycle := s.dirtyLifecycle
	type allocatedEntry struct {
		handle     string
		idKey      agentIdentityKey
		summaryKey string
	}
	var newlyAllocated []allocatedEntry
	newHandleSet := map[string]bool{}

	lifecycleDirty := false
	existingDirty := false
	activityDirty := false
	existingActivityDirty := false

	// Phase 1: ingest all corroborated reported occupants with valid IDs.
	for _, sess := range sessions {
		occ := sess.Agent
		if occ == nil || !occ.Valid() || occ.Presence != proto.AgentPresenceReported || !proto.ValidAgentID(occ.ID) {
			continue
		}
		if !sess.Authority.Valid() || sess.Authority.Realm != obs.Realm || sess.Authority.UID != obs.BrokerUID {
			continue
		}
		if _, ok := workspaceLabel(sess.Server); !ok {
			continue
		}
		cleanTerminal, termOK := sanitizeSingleParagraphText(sess.Terminal, 128)
		if !termOK || cleanTerminal == "" {
			continue
		}
		cleanTerminalAlias, aliasOK := sanitizeSingleParagraphText(sess.TerminalAlias, 128)
		if !aliasOK {
			cleanTerminalAlias = ""
		}
		if sess.Witness != nil && !sess.Witness.Valid() {
			continue
		}
		canonKind := proto.CanonicalAgentKind(occ.Kind)
		if canonKind == "" {
			continue
		}
		idKey := agentIdentityKey{realm: obs.Realm, kind: canonKind, id: occ.ID}
		paneID := ""
		markerGen := ""
		if sess.Witness != nil {
			paneID = sess.Witness.PaneID
			markerGen = sess.Witness.MarkerGen
		}
		ak := authorityKey(sess.Authority)
		if paneID != "" {
			paneOccupant[ak+"\x00"+paneID] = idKey
		}

		handle, exists := s.byIdentity[idKey]
		var rec *AgentRegistryRecord
		if exists {
			rec = s.byHandle[handle]
			// Ownership UID fence: never merge across a realm UID reassignment.
			if rec.BrokerUID != obs.BrokerUID {
				continue
			}
		} else {
			newHandle, err := formatAgentHandle(s.namespace, s.nextHandle)
			if err != nil {
				continue
			}
			if _, dup := s.byHandle[newHandle]; dup {
				continue
			}
			s.nextHandle++
			firstAt := now
			if repTime, ok := effectiveObservedActivityTime(now, occ.ReportedAt); ok && repTime.Before(firstAt) {
				firstAt = repTime
			}
			rec = &AgentRegistryRecord{
				Handle:       newHandle,
				Realm:        obs.Realm,
				BrokerUID:    obs.BrokerUID,
				Kind:         canonKind,
				AgentID:      occ.ID,
				Role:         occ.Role,
				Title:        occ.Title,
				LaunchCWD:    occ.LaunchCWD,
				Revision:     1,
				FirstSeenAt:  firstAt,
				LastActiveAt: firstAt,
				Status:       "live",
			}
			s.byHandle[newHandle] = rec
			s.byIdentity[idKey] = newHandle
			newHandleSet[newHandle] = true
			newlyAllocated = append(newlyAllocated, allocatedEntry{
				handle:     newHandle,
				idKey:      idKey,
				summaryKey: agentSummaryKey(sess.Authority, occ.Kind, occ.ID),
			})
			lifecycleDirty = true
		}
		markLifecycleDirty := func() {
			lifecycleDirty = true
			if !newHandleSet[rec.Handle] {
				existingDirty = true
			}
		}

		// Update volatile live state.
		rec.LiveState = occ.State
		rec.LivePresence = occ.Presence
		rec.Unverified = false

		// Find matching open visit (same terminal incarnation + pane + generation).
		var matchedVisit *AgentVisitRecord
		for i := len(rec.Visits) - 1; i >= 0; i-- {
			v := &rec.Visits[i]
			if v.EndedAt != nil {
				continue
			}
			if authorityKey(v.Authority) != ak {
				continue
			}
			// If pane matches and generation matches (or neither had a gen), reuse visit.
			if v.PaneID == paneID && (v.MarkerGen == markerGen || v.MarkerGen == "" || markerGen == "") {
				matchedVisit = v
				break
			}
			// Same pane, different non-empty marker generation -> conversation restarted in same pane.
			if v.PaneID == paneID && v.MarkerGen != "" && markerGen != "" && v.MarkerGen != markerGen {
				endT := now
				v.EndedAt = &endT
				v.EndReason = "restarted"
				s.clearMissingVisitLocked(rec.Handle, v.Visit)
				markLifecycleDirty()
			}
		}

		if matchedVisit == nil {
			// Never evict an open visit to make room for a 33rd simultaneous
			// open visit; refuse opening beyond agentRegistryMaxVisits open.
			if len(rec.Visits) >= agentRegistryMaxVisits && !trimOneClosedVisitLocked(rec) {
				rec.HistoryTruncated = true
				summaries[agentSummaryKey(sess.Authority, occ.Kind, occ.ID)] = agentLiveSummary{
					Handle:       rec.Handle,
					Alias:        rec.Alias,
					FirstSeenAt:  rec.FirstSeenAt.Unix(),
					LastActiveAt: rec.LastActiveAt.Unix(),
					Revision:     rec.Revision,
				}
				continue
			}
			rec.VisitCount++
			startAt := now
			if repTime, ok := effectiveObservedActivityTime(now, occ.ReportedAt); ok && repTime.Before(startAt) && !repTime.Before(rec.FirstSeenAt) {
				startAt = repTime
			}
			wsCopy := make([]AgentWorkspaceRef, 0, min(len(sess.Workspaces), agentRegistryMaxWorkspacesPerVisit))
			wsTrunc := false
			for _, raw := range sess.Workspaces {
				cleanWS, wsOK := sanitizeAgentWorkspaceRef(raw)
				if !wsOK {
					continue
				}
				if len(wsCopy) >= agentRegistryMaxWorkspacesPerVisit {
					wsTrunc = true
					break
				}
				wsCopy = append(wsCopy, cleanWS)
			}
			sort.Slice(wsCopy, func(i, j int) bool {
				if wsCopy[i].Name != wsCopy[j].Name {
					return wsCopy[i].Name < wsCopy[j].Name
				}
				return wsCopy[i].ID < wsCopy[j].ID
			})
			visit := AgentVisitRecord{
				Visit:                     rec.VisitCount,
				Server:                    sess.Server,
				Terminal:                  cleanTerminal,
				TerminalAlias:             cleanTerminalAlias,
				StartedAt:                 startAt,
				LastActiveAt:              startAt,
				LaunchCWD:                 occ.LaunchCWD,
				Workspaces:                wsCopy,
				WorkspaceHistoryTruncated: wsTrunc,
				Authority:                 sess.Authority,
				PaneID:                    paneID,
				MarkerGen:                 markerGen,
				ReportedAt:                occ.ReportedAt,
			}
			rec.Visits = append(rec.Visits, visit)
			trimClosedVisitsLocked(rec)
			matchedVisit = &rec.Visits[len(rec.Visits)-1]
			if startAt.After(rec.LastActiveAt) {
				rec.LastActiveAt = startAt
			}
			rec.Status = "live"
			rec.EndedAt = nil
			markLifecycleDirty()
		} else {
			// Reconcile existing open visit with zero writes when identical.
			if matchedVisit.Terminal != cleanTerminal {
				matchedVisit.Terminal = cleanTerminal
				markLifecycleDirty()
			}
			if matchedVisit.TerminalAlias != cleanTerminalAlias {
				matchedVisit.TerminalAlias = cleanTerminalAlias
				markLifecycleDirty()
			}
			if matchedVisit.MarkerGen == "" && markerGen != "" {
				matchedVisit.MarkerGen = markerGen
				markLifecycleDirty()
			}
			if occ.LaunchCWD != "" && matchedVisit.LaunchCWD != occ.LaunchCWD {
				matchedVisit.LaunchCWD = occ.LaunchCWD
				markLifecycleDirty()
			}
			if merged, wsChanged, wsTrunc := mergeVisitWorkspaces(matchedVisit.Workspaces, sess.Workspaces); wsChanged || (wsTrunc && !matchedVisit.WorkspaceHistoryTruncated) {
				matchedVisit.Workspaces = merged
				if wsTrunc {
					matchedVisit.WorkspaceHistoryTruncated = true
				}
				markLifecycleDirty()
			}
			if occ.ReportedAt > matchedVisit.ReportedAt {
				if repTime, ok := effectiveObservedActivityTime(now, occ.ReportedAt); ok {
					matchedVisit.ReportedAt = occ.ReportedAt
					if repTime.After(matchedVisit.LastActiveAt) {
						matchedVisit.LastActiveAt = repTime
					}
					if repTime.After(rec.LastActiveAt) {
						rec.LastActiveAt = repTime
					}
					activityDirty = true
					if !newHandleSet[rec.Handle] {
						existingActivityDirty = true
					}
				}
			}
			if rec.Status != "live" || rec.EndedAt != nil {
				rec.Status = "live"
				rec.EndedAt = nil
				markLifecycleDirty()
			}
		}

		// Choose deterministic presentation winner (highest Visit number) across
		// simultaneous visits so identical multi-visit inventories never thrash.
		prevPres, hasPres := canonicalPres[rec.Handle]
		if !hasPres || matchedVisit.Visit > prevPres.visit {
			canonicalPres[rec.Handle] = observedPresentation{
				visit: matchedVisit.Visit,
				role:  occ.Role,
				title: occ.Title,
				cwd:   occ.LaunchCWD,
			}
		}

		if seenOpenVisits[rec.Handle] == nil {
			seenOpenVisits[rec.Handle] = map[uint32]bool{}
		}
		seenOpenVisits[rec.Handle][matchedVisit.Visit] = true
		if ms := s.missingSince[rec.Handle]; ms != nil {
			delete(ms, matchedVisit.Visit)
			if len(ms) == 0 {
				delete(s.missingSince, rec.Handle)
			}
		}

		summaries[agentSummaryKey(sess.Authority, occ.Kind, occ.ID)] = agentLiveSummary{
			Handle:       rec.Handle,
			Alias:        rec.Alias,
			FirstSeenAt:  rec.FirstSeenAt.Unix(),
			LastActiveAt: rec.LastActiveAt.Unix(),
			Revision:     rec.Revision,
		}
	}

	// Apply deterministic presentation fields once per observed record.
	for handle, pres := range canonicalPres {
		rec := s.byHandle[handle]
		if rec == nil {
			continue
		}
		changed := false
		if pres.role != "" && rec.Role != pres.role {
			rec.Role = pres.role
			changed = true
		}
		if pres.title != "" && rec.Title != pres.title {
			rec.Title = pres.title
			changed = true
		}
		if pres.cwd != "" && rec.LaunchCWD != pres.cwd {
			rec.LaunchCWD = pres.cwd
			changed = true
		}
		if changed {
			lifecycleDirty = true
			if !newHandleSet[handle] {
				existingDirty = true
			}
		}
	}

	// Phase 2: reconcile absences on servers that returned complete,
	// non-truncated inventories for this realm.
	// Pre-check unambiguous ClearedHint target: require non-empty session_id,
	// pane_id, and marker_gen matching exactly one open visit in this realm.
	unambiguousClearOK := false
	if obs.ClearedHint != nil && obs.ClearedHint.SessionID != "" && obs.ClearedHint.PaneID != "" && obs.ClearedHint.MarkerGen != "" {
		clearMatches := 0
		for _, rec := range s.byHandle {
			if rec.Realm != obs.Realm || rec.BrokerUID != obs.BrokerUID {
				continue
			}
			for i := range rec.Visits {
				v := &rec.Visits[i]
				if v.EndedAt != nil || seenOpenVisits[rec.Handle][v.Visit] {
					continue
				}
				if v.Authority.SessionID == obs.ClearedHint.SessionID &&
					v.PaneID == obs.ClearedHint.PaneID &&
					v.MarkerGen == obs.ClearedHint.MarkerGen &&
					(obs.ClearedHint.Server == "" || obs.ClearedHint.Server == v.Server) {
					clearMatches++
				}
			}
		}
		unambiguousClearOK = clearMatches == 1
	}

	var unresolvedPanes []agentUnresolvedPane
	for _, rec := range s.byHandle {
		if rec.Realm != obs.Realm || rec.BrokerUID != obs.BrokerUID {
			continue
		}
		idKey := agentIdentityKey{realm: rec.Realm, kind: rec.Kind, id: rec.AgentID}
		confirmedOpen := 0
		unresolvedOpen := 0
		pendingGraceOpen := 0
		var latestEnded time.Time
		for i := range rec.Visits {
			v := &rec.Visits[i]
			if v.EndedAt != nil {
				if v.EndedAt.After(latestEnded) {
					latestEnded = *v.EndedAt
				}
				continue
			}
			if seenOpenVisits[rec.Handle][v.Visit] {
				confirmedOpen++
				continue
			}
			// Only evaluate disappearance on servers with complete evidence.
			if !obs.CompleteServers[v.Server] {
				unresolvedOpen++
				continue
			}
			ak := authorityKey(v.Authority)
			// Never infer termination from inconclusive process inspection.
			if sessionUnavailable[ak] {
				unresolvedOpen++
				continue
			}
			// Immediate close #1: unambiguous session+pane+generation matched clear.
			if unambiguousClearOK &&
				v.Authority.SessionID == obs.ClearedHint.SessionID &&
				v.PaneID == obs.ClearedHint.PaneID &&
				v.MarkerGen == obs.ClearedHint.MarkerGen &&
				(obs.ClearedHint.Server == "" || obs.ClearedHint.Server == v.Server) {
				endT := now
				v.EndedAt = &endT
				v.EndReason = "cleared"
				if endT.After(latestEnded) {
					latestEnded = endT
				}
				s.clearMissingVisitLocked(rec.Handle, v.Visit)
				lifecycleDirty = true
				existingDirty = true
				continue
			}
			// Immediate close #2: corroborated replacement in the same pane.
			if v.PaneID != "" {
				if other, occupied := paneOccupant[ak+"\x00"+v.PaneID]; occupied && other != idKey {
					endT := now
					v.EndedAt = &endT
					v.EndReason = "replaced"
					if endT.After(latestEnded) {
						latestEnded = endT
					}
					s.clearMissingVisitLocked(rec.Handle, v.Visit)
					lifecycleDirty = true
					existingDirty = true
					continue
				}
			}
			// Active-pane switch protection: inventory observes only the
			// session's active pane. If the session authority is still alive
			// and focused on a different pane, treat this visit as unresolved
			// and request a targeted pane probe instead of falsely ending it.
			if liveAuths[ak] && v.PaneID != "" {
				if activePane := activePaneByAuth[ak]; activePane != "" && activePane != v.PaneID {
					unresolvedOpen++
					if v.MarkerGen != "" {
						unresolvedPanes = append(unresolvedPanes, agentUnresolvedPane{
							Handle:     rec.Handle,
							Visit:      v.Visit,
							Authority:  v.Authority,
							PaneID:     v.PaneID,
							MarkerGen:  v.MarkerGen,
							Kind:       rec.Kind,
							AgentID:    rec.AgentID,
							FetchClock: obs.Fetch.ended,
						})
					}
					continue
				}
			}
			// Unexplained disappearance: require two complete observations
			// separated by >= agentRegistryDisappearGrace (5s).
			if s.missingSince[rec.Handle] == nil {
				s.missingSince[rec.Handle] = map[uint32]time.Time{}
			}
			firstMissing, tracked := s.missingSince[rec.Handle][v.Visit]
			if !tracked {
				s.missingSince[rec.Handle][v.Visit] = now
				pendingGraceOpen++
				continue
			}
			if now.Sub(firstMissing) < agentRegistryDisappearGrace {
				pendingGraceOpen++
				continue
			}
			endT := firstMissing
			if v.LastActiveAt.After(endT) {
				endT = v.LastActiveAt
			}
			v.EndedAt = &endT
			if !liveAuths[ak] {
				v.EndReason = "session_ended"
			} else {
				v.EndReason = "disappeared"
			}
			if endT.After(latestEnded) {
				latestEnded = endT
			}
			s.clearMissingVisitLocked(rec.Handle, v.Visit)
			lifecycleDirty = true
			existingDirty = true
		}

		if confirmedOpen > 0 {
			rec.Unverified = false
			if rec.Status != "live" || rec.EndedAt != nil {
				rec.Status = "live"
				rec.EndedAt = nil
				lifecycleDirty = true
				if !newHandleSet[rec.Handle] {
					existingDirty = true
				}
			}
		} else if unresolvedOpen > 0 || pendingGraceOpen > 0 {
			// Inconclusive evidence OR disappearance-grace-only visits must
			// stay Unverified so describe/read suppress conversation_match and
			// snapshot_command until freshly corroborated (P1-1).
			rec.Unverified = true
			if rec.Status != "live" || rec.EndedAt != nil {
				rec.Status = "live"
				rec.EndedAt = nil
				lifecycleDirty = true
				if !newHandleSet[rec.Handle] {
					existingDirty = true
				}
			}
		} else {
			rec.Unverified = false
			rec.LiveState = ""
			rec.LivePresence = ""
			if rec.Status != "ended" || rec.EndedAt == nil {
				endT := latestEnded
				if endT.IsZero() {
					endT = rec.LastActiveAt
				}
				if endT.IsZero() {
					endT = now
				}
				rec.Status = "ended"
				rec.EndedAt = &endT
				lifecycleDirty = true
				if !newHandleSet[rec.Handle] {
					existingDirty = true
				}
			}
		}
	}

	// Crash-safe handle allocation: persist synchronously whenever any new
	// handle was minted before exposing it in summaries or API responses.
	if len(newlyAllocated) > 0 {
		s.dirtyLifecycle = true
		if err := s.persistLocked(); err != nil {
			failedHandles := make(map[string]bool, len(newlyAllocated))
			s.nextHandle = prevNextHandle
			for _, alloc := range newlyAllocated {
				failedHandles[alloc.handle] = true
				delete(s.byHandle, alloc.handle)
				delete(s.byIdentity, alloc.idKey)
				delete(s.missingSince, alloc.handle)
			}
			// Remove EVERY summary (including multi-terminal summaries) whose
			// handle belongs to a rolled-back allocation so no rejected handle
			// can ever leak.
			for sk, sum := range summaries {
				if failedHandles[sum.Handle] {
					delete(summaries, sk)
				}
			}
			// P1-3 / R4 P1-2: restore prior lifecycle dirty state while preserving
			// genuine lifecycle AND activity mutations on surviving records (with
			// the five-minute activity throttle), never looping flushes for pure
			// capacity rejections on a full, protected registry.
			s.dirtyLifecycle = prevDirtyLifecycle || existingDirty
			if existingActivityDirty {
				s.dirtyActivity = true
			}
			if s.dirtyLifecycle {
				s.signalFlushLocked()
			} else if existingActivityDirty && (s.lastFlush.IsZero() || now.Sub(s.lastFlush) >= agentRegistryActivityFlushInterval) {
				s.signalFlushLocked()
			}
			return summaries, unresolvedPanes, true, nil
		}
		return summaries, unresolvedPanes, true, nil
	}

	if lifecycleDirty {
		s.dirtyLifecycle = true
		s.signalFlushLocked()
	} else if activityDirty {
		s.dirtyActivity = true
		if s.lastFlush.IsZero() || now.Sub(s.lastFlush) >= agentRegistryActivityFlushInterval {
			s.signalFlushLocked()
		}
	}
	return summaries, unresolvedPanes, true, nil
}

// reconcilePaneProbe applies a targeted broker `agent_probe` result for an
// open visit whose pane was not the session's active pane during inventory.
// Rejects stale completions that belong to an older fetch clock or mismatched
// pane/generation witness.
func (s *agentRegistryStore) reconcilePaneProbe(pane agentUnresolvedPane, evidence string) {
	if s == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.file.fault != nil {
		return
	}
	rec, ok := s.byHandle[pane.Handle]
	if !ok {
		return
	}
	// Ordering fence: never let a delayed probe from an older inventory close a
	// visit that a newer inventory already observed or superseded.
	if pane.FetchClock > 0 && pane.FetchClock < s.realmLastEnded[rec.Realm] {
		return
	}
	now := s.now().UTC()
	var target *AgentVisitRecord
	for i := range rec.Visits {
		v := &rec.Visits[i]
		if v.Visit == pane.Visit && v.EndedAt == nil && v.PaneID == pane.PaneID && v.MarkerGen == pane.MarkerGen {
			target = v
			break
		}
	}
	if target == nil {
		return
	}
	switch evidence {
	case proto.AgentWitnessCorroborated:
		rec.Unverified = false
		if ms := s.missingSince[pane.Handle]; ms != nil {
			delete(ms, pane.Visit)
			if len(ms) == 0 {
				delete(s.missingSince, pane.Handle)
			}
		}
	case proto.AgentWitnessAbsent:
		endT := now
		target.EndedAt = &endT
		target.EndReason = "disappeared"
		if ms := s.missingSince[pane.Handle]; ms != nil {
			delete(ms, pane.Visit)
			if len(ms) == 0 {
				delete(s.missingSince, pane.Handle)
			}
		}
		anyOpen := false
		for i := range rec.Visits {
			if rec.Visits[i].EndedAt == nil {
				anyOpen = true
				break
			}
		}
		if !anyOpen {
			rec.Unverified = false
			rec.LiveState = ""
			rec.LivePresence = ""
			rec.Status = "ended"
			rec.EndedAt = &endT
		}
		s.dirtyLifecycle = true
		s.signalFlushLocked()
	}
}

func (s *agentRegistryStore) cachedLiveAuths(targetRealm string, allowedRealms map[string]bool) (map[string]bool, map[string]string) {
	alive := map[string]bool{}
	names := map[string]string{}
	if s == nil {
		return alive, names
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for cacheKey, auths := range s.liveAuthsByServer {
		sep := strings.IndexByte(cacheKey, 0)
		if sep <= 0 {
			continue
		}
		realm := cacheKey[:sep]
		if targetRealm != "" && realm != targetRealm {
			continue
		}
		if allowedRealms != nil && !allowedRealms[realm] {
			continue
		}
		for ak, termName := range auths {
			alive[ak] = true
			if termName != "" {
				names[ak] = termName
			}
		}
	}
	return alive, names
}

func (s *agentRegistryStore) currentLiveSummariesLocked(obs agentRealmObservation) map[string]agentLiveSummary {
	out := make(map[string]agentLiveSummary)
	for _, sess := range obs.Sessions {
		occ := sess.Agent
		if occ == nil || !occ.Valid() || occ.Presence != proto.AgentPresenceReported || !proto.ValidAgentID(occ.ID) {
			continue
		}
		canon := proto.CanonicalAgentKind(occ.Kind)
		if handle, ok := s.byIdentity[agentIdentityKey{realm: obs.Realm, kind: canon, id: occ.ID}]; ok {
			if rec := s.byHandle[handle]; rec != nil && rec.BrokerUID == obs.BrokerUID {
				out[agentSummaryKey(sess.Authority, occ.Kind, occ.ID)] = agentLiveSummary{
					Handle:       rec.Handle,
					Alias:        rec.Alias,
					FirstSeenAt:  rec.FirstSeenAt.Unix(),
					LastActiveAt: rec.LastActiveAt.Unix(),
					Revision:     rec.Revision,
				}
			}
		}
	}
	return out
}

func trimOneClosedVisitLocked(rec *AgentRegistryRecord) bool {
	if len(rec.Visits) <= 1 {
		return false
	}
	for i := range rec.Visits {
		if rec.Visits[i].EndedAt != nil {
			rec.Visits = append(rec.Visits[:i], rec.Visits[i+1:]...)
			rec.HistoryTruncated = true
			return true
		}
	}
	return false
}

func trimClosedVisitsLocked(rec *AgentRegistryRecord) {
	for len(rec.Visits) > agentRegistryMaxVisits {
		if !trimOneClosedVisitLocked(rec) {
			break
		}
	}
}

func evictOldestEndedUnannotatedFromCandidate(
	byHandle map[string]*AgentRegistryRecord,
	byIdentity map[agentIdentityKey]string,
) bool {
	var candidate *AgentRegistryRecord
	for _, rec := range byHandle {
		if rec.Status != "ended" || rec.Unverified || rec.Alias != "" || rec.Description != "" {
			continue
		}
		if candidate == nil || rec.LastActiveAt.Before(candidate.LastActiveAt) ||
			(rec.LastActiveAt.Equal(candidate.LastActiveAt) && rec.Handle < candidate.Handle) {
			candidate = rec
		}
	}
	if candidate == nil {
		return false
	}
	delete(byHandle, candidate.Handle)
	delete(byIdentity, agentIdentityKey{realm: candidate.Realm, kind: candidate.Kind, id: candidate.AgentID})
	return true
}

func (s *agentRegistryStore) byteLimitLocked() int {
	if s.maxBytes > 0 {
		return s.maxBytes
	}
	return agentRegistryMaxBytes
}

func serializeCandidate(namespace string, nextHandle uint64, byHandle map[string]*AgentRegistryRecord) ([]byte, error) {
	items := make([]AgentRegistryRecord, 0, len(byHandle))
	for _, rec := range byHandle {
		items = append(items, cloneAgentRecord(rec))
	}
	sort.Slice(items, func(i, j int) bool {
		return items[i].Handle < items[j].Handle
	})
	wire := agentRegistryFile{
		Version:    agentRegistryStoreVersion,
		Namespace:  namespace,
		NextHandle: nextHandle,
		Items:      items,
	}
	return json.Marshal(wire)
}

func (s *agentRegistryStore) cloneCandidateLocked() (map[string]*AgentRegistryRecord, map[agentIdentityKey]string) {
	candByHandle := make(map[string]*AgentRegistryRecord, len(s.byHandle))
	candByIdentity := make(map[agentIdentityKey]string, len(s.byIdentity))
	for h, rec := range s.byHandle {
		cp := cloneAgentRecord(rec)
		candByHandle[h] = &cp
	}
	for k, h := range s.byIdentity {
		candByIdentity[k] = h
	}
	return candByHandle, candByIdentity
}

// fitCandidateWithinBudgetsLocked trims closed visits and evicts oldest ended
// unannotated records ONLY on the candidate snapshot (never mutating live
// store maps until durable persistence succeeds).
func (s *agentRegistryStore) fitCandidateWithinBudgetsLocked(
	candByHandle map[string]*AgentRegistryRecord,
	candByIdentity map[agentIdentityKey]string,
) ([]byte, error) {
	for len(candByHandle) > agentRegistryMaxRecords {
		if !evictOldestEndedUnannotatedFromCandidate(candByHandle, candByIdentity) {
			return nil, errAgentRegistryFull
		}
	}
	limit := s.byteLimitLocked()
	for {
		b, err := serializeCandidate(s.namespace, s.nextHandle, candByHandle)
		if err != nil {
			return nil, err
		}
		if len(b) <= limit {
			return b, nil
		}
		// Step 1: deterministically trim the oldest closed visit from the
		// record carrying the most closed visits (always keeping >= 1 visit).
		var trimTarget *AgentRegistryRecord
		bestClosed := 0
		for _, rec := range candByHandle {
			if len(rec.Visits) <= 1 {
				continue
			}
			closed := 0
			for i := range rec.Visits {
				if rec.Visits[i].EndedAt != nil {
					closed++
				}
			}
			if closed == 0 {
				continue
			}
			if closed > bestClosed || (closed == bestClosed && trimTarget != nil && (rec.LastActiveAt.Before(trimTarget.LastActiveAt) || (rec.LastActiveAt.Equal(trimTarget.LastActiveAt) && rec.Handle < trimTarget.Handle))) {
				bestClosed = closed
				trimTarget = rec
			}
		}
		if trimTarget != nil && trimOneClosedVisitLocked(trimTarget) {
			continue
		}
		// Step 2: evict oldest ended, unannotated record.
		if evictOldestEndedUnannotatedFromCandidate(candByHandle, candByIdentity) {
			continue
		}
		return nil, errStoreOversized
	}
}

func (s *agentRegistryStore) persistLocked() error {
	candByHandle, candByIdentity := s.cloneCandidateLocked()
	b, err := s.fitCandidateWithinBudgetsLocked(candByHandle, candByIdentity)
	if err != nil {
		s.persistDegraded = true
		return err
	}
	if err := s.file.write(b); err != nil {
		s.persistDegraded = true
		return err
	}
	// Commit candidate maps ONLY after durable write succeeded so failed
	// writes or capacity overflows never lose previously committed records.
	s.byHandle = candByHandle
	s.byIdentity = candByIdentity
	for h := range s.missingSince {
		if _, ok := s.byHandle[h]; !ok {
			delete(s.missingSince, h)
		}
	}
	s.dirtyLifecycle = false
	s.dirtyActivity = false
	s.persistDegraded = false
	s.lastFlush = s.now().UTC()
	s.writeCountForTst++
	return nil
}

// flushIfDue writes pending dirty state according to the throttling discipline:
// lifecycle changes flush after coalescing; activity-only changes flush at
// most once per agentRegistryActivityFlushInterval; force=true flushes any
// dirty state immediately (used on graceful shutdown).
func (s *agentRegistryStore) flushIfDue(force bool) error {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.file.fault != nil {
		return s.file.fault
	}
	if !s.dirtyLifecycle && !s.dirtyActivity {
		return nil
	}
	now := s.now().UTC()
	if !force && !s.dirtyLifecycle && !s.lastFlush.IsZero() && now.Sub(s.lastFlush) < agentRegistryActivityFlushInterval {
		return nil
	}
	return s.persistLocked()
}

func (s *agentRegistryStore) get(handle string) (AgentRegistryRecord, bool, error) {
	if s == nil {
		return AgentRegistryRecord{}, false, errAgentRegistryUnavailable
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.file.fault != nil {
		return AgentRegistryRecord{}, false, errAgentRegistryUnavailable
	}
	rec, ok := s.byHandle[handle]
	if !ok {
		return AgentRegistryRecord{}, false, nil
	}
	return cloneAgentRecord(rec), true, nil
}

// annotate updates a registered agent's user-editable alias and/or description
// synchronously with optimistic revision concurrency. Identical edits succeed
// without writing to disk.
func (s *agentRegistryStore) annotate(
	handle string,
	expectedRev *uint64,
	brokerUIDFilter *uint32,
	alias *string,
	description *string,
) (AgentRegistryRecord, error) {
	if s == nil {
		return AgentRegistryRecord{}, errAgentRegistryUnavailable
	}
	if !proto.ValidAgentHandle(handle) {
		return AgentRegistryRecord{}, errAgentRegistryNotFound
	}
	var cleanAlias, cleanDesc string
	if alias != nil {
		var ok bool
		cleanAlias, ok = sanitizeSingleParagraphText(*alias, agentRegistryAliasMaxRunes)
		if !ok {
			return AgentRegistryRecord{}, fmt.Errorf("%w: invalid alias", errAgentRegistryValidation)
		}
	}
	if description != nil {
		var ok bool
		cleanDesc, ok = sanitizeSingleParagraphText(*description, agentRegistryDescriptionMaxRunes)
		if !ok {
			return AgentRegistryRecord{}, fmt.Errorf("%w: invalid description", errAgentRegistryValidation)
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.file.fault != nil {
		return AgentRegistryRecord{}, errAgentRegistryUnavailable
	}
	rec, ok := s.byHandle[handle]
	if !ok {
		return AgentRegistryRecord{}, errAgentRegistryNotFound
	}
	if brokerUIDFilter != nil && rec.BrokerUID != *brokerUIDFilter {
		return AgentRegistryRecord{}, errAgentRegistryForbidden
	}
	if expectedRev != nil && *expectedRev != rec.Revision {
		return cloneAgentRecord(rec), errAgentRegistryConflict
	}
	newAlias := rec.Alias
	if alias != nil {
		newAlias = cleanAlias
	}
	newDesc := rec.Description
	if description != nil {
		newDesc = cleanDesc
	}
	if newAlias == rec.Alias && newDesc == rec.Description {
		return cloneAgentRecord(rec), nil
	}
	// Copy-on-write candidate so persistence failure preserves prior state.
	prevAlias, prevDesc, prevRev := rec.Alias, rec.Description, rec.Revision
	rec.Alias = newAlias
	rec.Description = newDesc
	rec.Revision++
	if err := s.persistLocked(); err != nil {
		rec.Alias, rec.Description, rec.Revision = prevAlias, prevDesc, prevRev
		if errors.Is(err, errStoreOversized) {
			return AgentRegistryRecord{}, errAgentRegistryFull
		}
		return AgentRegistryRecord{}, errAgentRegistryUnavailable
	}
	return cloneAgentRecord(rec), nil
}

// deletePast forgets a confirmed ended record synchronously. Live or
// unverified records are refused with errAgentRegistryLive. Handles are never
// recycled.
func (s *agentRegistryStore) deletePast(handle string, expectedRev *uint64, brokerUIDFilter *uint32) error {
	if s == nil {
		return errAgentRegistryUnavailable
	}
	if !proto.ValidAgentHandle(handle) {
		return errAgentRegistryNotFound
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.file.fault != nil {
		return errAgentRegistryUnavailable
	}
	rec, ok := s.byHandle[handle]
	if !ok {
		return errAgentRegistryNotFound
	}
	if brokerUIDFilter != nil && rec.BrokerUID != *brokerUIDFilter {
		return errAgentRegistryForbidden
	}
	if rec.Status != "ended" || rec.Unverified {
		return errAgentRegistryLive
	}
	if expectedRev != nil && *expectedRev != rec.Revision {
		return errAgentRegistryConflict
	}
	idKey := agentIdentityKey{realm: rec.Realm, kind: rec.Kind, id: rec.AgentID}
	delete(s.byHandle, handle)
	delete(s.byIdentity, idKey)
	if err := s.persistLocked(); err != nil {
		s.byHandle[handle] = rec
		s.byIdentity[idKey] = handle
		return errAgentRegistryUnavailable
	}
	delete(s.missingSince, handle)
	return nil
}

func agentRecordSortTime(rec *AgentRegistryRecord, pastMode bool) time.Time {
	if pastMode && rec.EndedAt != nil && !rec.EndedAt.IsZero() {
		return *rec.EndedAt
	}
	return rec.LastActiveAt
}

func recordMatchesFilter(rec *AgentRegistryRecord, f agentRegistryFilter, now time.Time) bool {
	if f.Realm != "" && rec.Realm != f.Realm {
		return false
	}
	if f.BrokerUID != nil && rec.BrokerUID != *f.BrokerUID {
		return false
	}
	if f.Kind != "" && f.Kind != "any" && f.Kind != "*" {
		if proto.CanonicalAgentKind(f.Kind) != rec.Kind {
			return false
		}
	}
	if f.Role != "" {
		effRole := rec.Role
		if effRole == "" {
			effRole = proto.AgentRolePrimary
		}
		if effRole != f.Role {
			return false
		}
	}
	if f.ShowSubOnly && rec.Role != proto.AgentRoleSubagent && rec.Role != proto.AgentRoleWorker {
		return false
	}
	if f.Since > 0 {
		cutoff := now.Add(-f.Since)
		refT := rec.LastActiveAt
		if rec.Status == "ended" && rec.EndedAt != nil {
			refT = *rec.EndedAt
		}
		if refT.Before(cutoff) {
			return false
		}
	}
	if f.Workspace != "" {
		wsNeedle := strings.ToLower(strings.TrimSpace(f.Workspace))
		matched := false
		if wsNeedle == "__unassigned__" || wsNeedle == "none" {
			hasAny := false
			for _, v := range rec.Visits {
				if len(v.Workspaces) > 0 {
					hasAny = true
					break
				}
			}
			matched = !hasAny
		} else {
			for _, v := range rec.Visits {
				for _, w := range v.Workspaces {
					if strings.ToLower(w.ID) == wsNeedle || strings.ToLower(w.Name) == wsNeedle || strings.Contains(strings.ToLower(w.Name), wsNeedle) {
						matched = true
						break
					}
				}
				if matched {
					break
				}
			}
		}
		if !matched {
			return false
		}
	}
	if f.Terminal != "" {
		needle := strings.TrimSpace(f.Terminal)
		parts := strings.Split(needle, "/")
		matched := false
		for _, v := range rec.Visits {
			if len(parts) == 3 {
				if rec.Realm == parts[0] && v.Server == parts[1] && v.Terminal == parts[2] {
					matched = true
					break
				}
			} else if strings.EqualFold(v.Terminal, needle) || strings.EqualFold(v.TerminalAlias, needle) {
				matched = true
				break
			}
		}
		if !matched {
			return false
		}
	}
	if f.Query != "" {
		q := strings.ToLower(strings.TrimSpace(f.Query))
		parts := []string{rec.Handle, rec.Realm, rec.Kind, rec.AgentID, rec.Role, rec.Alias, rec.Description, rec.Title, rec.LaunchCWD}
		for _, v := range rec.Visits {
			parts = append(parts, v.Server, v.Terminal, v.TerminalAlias, v.LaunchCWD)
			for _, w := range v.Workspaces {
				parts = append(parts, w.Name)
			}
		}
		if !strings.Contains(strings.ToLower(strings.Join(parts, "\n")), q) {
			return false
		}
	}
	return true
}

func (s *agentRegistryStore) list(f agentRegistryFilter) ([]AgentRegistryRecord, string, agentRegistryCounts, error) {
	if s == nil {
		return nil, "", agentRegistryCounts{}, errAgentRegistryUnavailable
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.file.fault != nil {
		return nil, "", agentRegistryCounts{}, errAgentRegistryUnavailable
	}
	now := s.now().UTC()
	limit := f.Limit
	if limit <= 0 {
		limit = 50
	}
	if limit > 100 {
		limit = 100
	}
	statusMode := f.Status
	if statusMode == "" {
		statusMode = "all"
	}
	var counts agentRegistryCounts
	matched := make([]*AgentRegistryRecord, 0, len(s.byHandle))
	for _, rec := range s.byHandle {
		if f.BrokerUID != nil && rec.BrokerUID != *f.BrokerUID {
			continue
		}
		if f.Realm != "" && rec.Realm != f.Realm {
			continue
		}
		if rec.Role == proto.AgentRoleSubagent || rec.Role == proto.AgentRoleWorker {
			counts.Subagents++
		}
		if rec.Status == "live" {
			counts.Live++
		} else {
			counts.Past++
		}
		if !recordMatchesFilter(rec, f, now) {
			continue
		}
		switch statusMode {
		case "live":
			if rec.Status != "live" {
				continue
			}
		case "past", "ended":
			if rec.Status != "ended" {
				continue
			}
		}
		matched = append(matched, rec)
	}
	pastOnly := statusMode == "past" || statusMode == "ended"
	sort.Slice(matched, func(i, j int) bool {
		// In "all" mode, live records come before ended records.
		if !pastOnly && statusMode == "all" && matched[i].Status != matched[j].Status {
			return matched[i].Status == "live"
		}
		ti := agentRecordSortTime(matched[i], pastOnly)
		tj := agentRecordSortTime(matched[j], pastOnly)
		if !ti.Equal(tj) {
			return ti.After(tj)
		}
		return matched[i].Handle < matched[j].Handle
	})

	start := 0
	if f.Cursor != "" {
		if idx, err := strconv.Atoi(f.Cursor); err == nil && idx >= 0 {
			start = idx
		}
	}
	if start > len(matched) {
		start = len(matched)
	}
	end := min(start+limit, len(matched))
	out := make([]AgentRegistryRecord, 0, end-start)
	for _, rec := range matched[start:end] {
		out = append(out, cloneAgentRecord(rec))
	}
	nextCursor := ""
	if end < len(matched) {
		nextCursor = strconv.Itoa(end)
	}
	return out, nextCursor, counts, nil
}

func (s *agentRegistryStore) realmNeedsRecovery(realm string, maxAge time.Duration) bool {
	if s == nil {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.file.fault != nil {
		return false
	}
	last, ok := s.realmLastSeen[realm]
	if !ok {
		return true
	}
	return s.now().UTC().Sub(last) >= maxAge
}

func (s *agentRegistryStore) close() {
	if s == nil {
		return
	}
	_ = s.flushIfDue(true)
	s.mu.Lock()
	defer s.mu.Unlock()
	if rfs, ok := s.file.fs.(rootAliasFS); ok && rfs.root != nil {
		_ = rfs.root.Close()
	}
}
