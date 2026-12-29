package frontdoor

import (
	"bytes"
	"cmp"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"persea-terminal/internal/config"
)

// The Composer store keeps drafts and recent prompts for every device of the
// operator. It is one bounded document, plain text in an owner-only file, and
// each committed change advances one revision. A page reads the whole document
// and sends operations; composerFile.apply decides what each one does.
//
// The limits are there for a runaway page, not for an operator: a month of
// prompts from many sessions fits. A small file costs what it did before. One
// text can be as long as JSON makes the longest Insert, 256 KiB of quotes.
const (
	composerFileMaxBytes = 8 << 20
	composerTextMaxBytes = 512 << 10 // one text, as composerTextLen counts
	composerMaxHistory   = 1000
	composerMaxRecords   = 256
	composerMaxDeleted   = 4096
	composerMaxApplied   = 2048
	// Revisions are JSON numbers that a page reads.
	composerMaxRevision = 1<<53 - 1
)

const (
	composerSent      = "sent"
	composerNotSent   = "not_sent"
	composerUncertain = "uncertain"
)

// For one Insert, what is known replaces what is not, never the reverse.
var composerCertainty = map[string]int{composerUncertain: 0, composerNotSent: 1, composerSent: 2}

var errComposerUnavailable = errors.New("composer state unavailable")
var errComposerGeneration = errors.New("composer state generation changed")

var composerIDRE = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// composerFile is the stored document. Times are Unix milliseconds.
type composerFile struct {
	Version int `json:"version"`
	// Owner is the SHA-256 of the operator login. Another operator's file is
	// never served; it still expires.
	Owner string `json:"owner"`
	// StoreGen is random and set when the file is created, so a page that knew a
	// removed file cannot fill its successor.
	StoreGen string `json:"store_gen"`
	Rev      uint64 `json:"rev"`
	// FloorRev: an operation whose page had seen less may bring back something
	// this file no longer remembers removing, so it is refused.
	FloorRev uint64           `json:"floor_rev"`
	Records  []composerRecord `json:"records"`
	History  []composerEntry  `json:"history"`
	// Deleted has the entries that were deleted, Applied the operations that were
	// applied or superseded, each with the revision of that change. Whatever the
	// file forgets of them raises the floor to that revision: a page that sent
	// one had seen less.
	Deleted []composerMark `json:"deleted"`
	Applied []composerMark `json:"applied"`
}

// composerRecord is one session's draft. RecordID stays the same when the
// session returns after a restart; Scope then changes to the new incarnation.
type composerRecord struct {
	RecordID string `json:"record_id"`
	Scope    string `json:"scope"`
	// Name is the tmux name that an inventory reported. A record without one
	// never moves to another session.
	Name  string `json:"name"`
	Draft string `json:"draft"`
	// DraftRev also advances when the draft is cleared, even if it was empty.
	DraftRev  uint64 `json:"draft_rev"`
	DraftOp   string `json:"draft_op"`
	TouchedAt int64  `json:"touched_at"`
	measured  composerMeasured
}

type composerEntry struct {
	HistoryID string `json:"history_id"`
	RecordID  string `json:"record_id"` // "" when the session is unknown
	Text      string `json:"text"`
	State     string `json:"state"`
	At        int64  `json:"at"`
	Rev       uint64 `json:"rev"`
	measured  composerMeasured
}

type composerMark struct {
	ID  string `json:"id"`
	Rev uint64 `json:"rev"`
}

// clone copies the lists, not the texts, so an operation that does not fit is
// undone by dropping its copy.
func (f composerFile) clone() composerFile {
	f.Records = slices.Clone(f.Records)
	f.History = slices.Clone(f.History)
	f.Deleted = slices.Clone(f.Deleted)
	f.Applied = slices.Clone(f.Applied)
	return f
}

// encodeComposerJSON writes <, > and & as they are: prompts are full of them,
// and an escape takes six bytes.
func encodeComposerJSON(value any) ([]byte, error) {
	var b bytes.Buffer
	encoder := json.NewEncoder(&b)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(value); err != nil {
		return nil, err
	}
	return bytes.TrimSuffix(b.Bytes(), []byte("\n")), nil
}

func composerEncodedLen(value any) int {
	b, err := encodeComposerJSON(value)
	if err != nil {
		return composerFileMaxBytes + 1
	}
	return len(b)
}

// composerTextLen is the length of a text as JSON, without its quotes.
func composerTextLen(text string) int { return composerEncodedLen(text) - len(`""`) }

// composerMeasured remembers the length of the text that it was asked for last.
// A copy of a state shares its texts, so to compare them costs nothing.
type composerMeasured struct {
	text   string
	length int
}

func (m *composerMeasured) of(text string) int {
	if text == "" {
		*m = composerMeasured{}
		return 0
	}
	if m.length == 0 || m.text != text {
		*m = composerMeasured{text, composerTextLen(text)}
	}
	return m.length
}

func (r *composerRecord) size() int {
	frame := *r
	frame.Draft = ""
	return composerEncodedLen(frame) + r.measured.of(r.Draft)
}

// The parts of an entry and of a mark that are the same for all, with one digit
// for each number. Their IDs and states have nothing to escape.
var (
	composerEntryFrame = composerEncodedLen(composerEntry{})
	composerMarkFrame  = composerEncodedLen(composerMark{})
)

func composerMoreDigits(n int64) int { return len(strconv.FormatInt(n, 10)) - 1 }

func (e *composerEntry) size() int {
	return composerEntryFrame + len(e.HistoryID) + len(e.RecordID) + e.measured.of(e.Text) + len(e.State) + composerMoreDigits(e.At) + composerMoreDigits(int64(e.Rev))
}

func (m composerMark) size() int {
	return composerMarkFrame + len(m.ID) + composerMoreDigits(int64(m.Rev))
}

// size is the length of the file as JSON, or up to four bytes more: it counts a
// comma after every element. Each operation asks for it, and to encode a full
// file for the answer would take longer than all the rest.
func (f *composerFile) size() int {
	frame := *f
	frame.Records, frame.History, frame.Deleted, frame.Applied = []composerRecord{}, []composerEntry{}, []composerMark{}, []composerMark{}
	total := composerEncodedLen(frame)
	for i := range f.Records {
		total += f.Records[i].size() + 1
	}
	for i := range f.History {
		total += f.History[i].size() + 1
	}
	for _, marks := range [][]composerMark{f.Deleted, f.Applied} {
		for _, m := range marks {
			total += m.size() + 1
		}
	}
	return total
}

func newComposerID(prefix string) (string, error) {
	var nonce [16]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return "", err
	}
	return prefix + hex.EncodeToString(nonce[:]), nil
}

func composerOwner(operator string) string {
	sum := sha256.Sum256([]byte(operator))
	return hex.EncodeToString(sum[:])
}

func (f *composerFile) entry(id string) int {
	return slices.IndexFunc(f.History, func(e composerEntry) bool { return e.HistoryID == id })
}

func (f *composerFile) deleted(id string) bool {
	return slices.ContainsFunc(f.Deleted, func(m composerMark) bool { return m.ID == id })
}

func (f *composerFile) applied(id string) bool {
	return slices.ContainsFunc(f.Applied, func(m composerMark) bool { return m.ID == id })
}

func (f *composerFile) removeRecord(index int) {
	f.FloorRev = max(f.FloorRev, f.Records[index].DraftRev)
	f.Records = slices.Delete(f.Records, index, index+1)
}

func (f *composerFile) hasHistory(recordID string) bool {
	return slices.ContainsFunc(f.History, func(e composerEntry) bool { return e.RecordID == recordID })
}

// evictSent drops the oldest confirmed prompts, as many as it takes to make
// room for count entries and bytes: their text is in the terminal. Drafts and
// text the terminal may not have only ever expire.
func (f *composerFile) evictSent(keep string, count, bytes int) (evicted bool) {
	if count <= 0 && bytes <= 0 {
		return false
	}
	sent := []composerEntry{}
	for _, e := range f.History {
		if e.State == composerSent && e.HistoryID != keep {
			sent = append(sent, e)
		}
	}
	slices.SortStableFunc(sent, func(a, b composerEntry) int { return cmp.Compare(a.At, b.At) })
	gone := map[string]bool{}
	for _, e := range sent {
		if count <= 0 && bytes <= 0 {
			break
		}
		gone[e.HistoryID] = true
		count--
		bytes -= e.size() + 1
	}
	f.History = slices.DeleteFunc(f.History, func(e composerEntry) bool { return gone[e.HistoryID] })
	return len(gone) > 0
}

// forget drops the oldest marks of Deleted or Applied. The floor then refuses
// what they would have.
func (f *composerFile) forget(marks *[]composerMark, count int) {
	for _, mark := range (*marks)[:count] {
		f.FloorRev = max(f.FloorRev, mark.Rev)
	}
	*marks = slices.Delete(*marks, 0, count)
}

// fit applies the limits after one change. It never evicts the entry or the
// record of that change. False means that the change has no room, which cannot
// happen to a deletion.
func (f *composerFile) fit(entryID, recordID string, deletion bool) (fits, evicted bool) {
	if extra := len(f.Deleted) - composerMaxDeleted; extra > 0 {
		f.forget(&f.Deleted, extra)
	}
	if extra := len(f.Applied) - composerMaxApplied; extra > 0 {
		f.forget(&f.Applied, extra)
	}
	evicted = f.evictSent(entryID, len(f.History)-composerMaxHistory, 0)
	if len(f.History) > composerMaxHistory {
		return false, evicted
	}
	for len(f.Records) > composerMaxRecords {
		oldest := -1
		for i, r := range f.Records {
			if r.Draft == "" && r.RecordID != recordID && !f.hasHistory(r.RecordID) && (oldest < 0 || r.TouchedAt < f.Records[oldest].TouchedAt) {
				oldest = i
			}
		}
		if oldest < 0 {
			return false, evicted
		}
		f.removeRecord(oldest)
		evicted = true
	}
	for {
		over := f.size() - composerFileMaxBytes
		if over <= 0 {
			return true, evicted
		}
		if f.evictSent(entryID, 0, over) {
			evicted = true
			continue
		}
		// Nothing with text can go. Marks can, but no more than have to: each one
		// raises the floor for pages that are still behind.
		if len(f.Applied) > 0 {
			count := 0
			for ; over > 0 && count < len(f.Applied); count++ {
				over -= f.Applied[count].size() + 1
			}
			f.forget(&f.Applied, count)
		} else if deletion && len(f.Deleted) > 0 {
			f.forget(&f.Deleted, (len(f.Deleted)+1)/2)
		} else {
			return false, evicted
		}
	}
}

// expire drops text that was last touched before cutoff, and records that then
// hold nothing. Rev must already be the revision of this change.
func (f *composerFile) expire(cutoff int64) bool {
	before := len(f.History)
	f.History = slices.DeleteFunc(f.History, func(e composerEntry) bool { return e.At < cutoff })
	changed := len(f.History) != before
	for i := len(f.Records) - 1; i >= 0; i-- {
		r := &f.Records[i]
		if r.TouchedAt >= cutoff {
			continue
		}
		if !f.hasHistory(r.RecordID) {
			f.removeRecord(i)
			changed = true
		} else if r.Draft != "" {
			r.Draft, r.DraftRev, r.DraftOp, r.measured = "", f.Rev, "", composerMeasured{}
			changed = true
		}
	}
	return changed
}

func (f *composerFile) valid() bool {
	if f.Version != 1 || len(f.Owner) != 64 || !composerIDRE.MatchString(f.StoreGen) ||
		f.Rev >= composerMaxRevision || f.FloorRev > f.Rev ||
		f.Records == nil || f.History == nil || f.Deleted == nil || f.Applied == nil ||
		len(f.Records) > composerMaxRecords || len(f.History) > composerMaxHistory || len(f.Deleted) > composerMaxDeleted || len(f.Applied) > composerMaxApplied {
		return false
	}
	seen := map[string]bool{}
	once := func(kind, id string) bool {
		key := kind + "\x00" + id
		duplicate := seen[key]
		seen[key] = true
		return !duplicate && id != ""
	}
	for _, r := range f.Records {
		if !once("record", r.RecordID) || !once("scope", r.Scope) || !composerIDRE.MatchString(r.RecordID) || !validDashboardScope(r.Scope) || len(r.Name) > 1024 || r.DraftRev > f.Rev {
			return false
		}
	}
	for _, e := range f.History {
		_, state := composerCertainty[e.State]
		if !once("entry", e.HistoryID) || !composerIDRE.MatchString(e.HistoryID) || !state || e.Rev > f.Rev || e.RecordID != "" && !seen["record\x00"+e.RecordID] {
			return false
		}
	}
	for _, m := range f.Deleted {
		if !once("deleted", m.ID) || seen["entry\x00"+m.ID] || !composerIDRE.MatchString(m.ID) || m.Rev > f.Rev {
			return false
		}
	}
	for _, m := range f.Applied {
		if !once("applied", m.ID) || !composerIDRE.MatchString(m.ID) || m.Rev > f.Rev {
			return false
		}
	}
	return true
}

type composerStore struct {
	mu        sync.Mutex
	file      *durableFile
	state     composerFile
	foreign   bool
	retention time.Duration
	now       func() time.Time
}

// openComposerStore opens the store that the configuration asks for. Off (zero
// days), it returns neither a store nor an error, and removes what an earlier
// setting left on disk.
func openComposerStore(cfg config.Front, now func() time.Time) (*composerStore, error) {
	path := cfg.ComposerStatePath()
	if path == "" {
		return nil, nil
	}
	file, err := openDurableFile(path, "composer state", composerFileMaxBytes, errComposerUnavailable)
	if cfg.ComposerRetentionDays == 0 {
		if err != nil {
			// The other stores of this directory report it.
			return nil, nil
		}
		defer file.close()
		if err := file.remove(); err != nil {
			frontLogf("component=frontdoor event=composer_state_removal_failed error=%q", err.Error())
		}
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if cfg.Ingress.OperatorLogin == "" {
		file.close()
		return nil, fmt.Errorf("%w: no operator is configured", errComposerUnavailable)
	}
	if err := file.removeLeftovers(); err != nil {
		frontLogf("component=frontdoor event=composer_state_leftover error=%q", err.Error())
	}
	s := &composerStore{file: file, retention: time.Duration(cfg.ComposerRetentionDays) * 24 * time.Hour, now: now}
	if err := s.load(composerOwner(cfg.Ingress.OperatorLogin)); err != nil {
		file.close()
		return nil, err
	}
	return s, nil
}

func (s *composerStore) load(owner string) error {
	body, exists, err := s.file.read()
	if err != nil {
		return err
	}
	if !exists {
		generation, err := newComposerID("g")
		if err != nil {
			return err
		}
		// Written at once: a page keeps the generation it was given.
		return s.commit(composerFile{Version: 1, Owner: owner, StoreGen: generation, Records: []composerRecord{}, History: []composerEntry{}, Deleted: []composerMark{}, Applied: []composerMark{}})
	}
	var state composerFile
	if rejectNonCanonicalKeys(body) != nil || decodeStrict(body, &state) != nil || !state.valid() {
		return fmt.Errorf("%w: invalid composer state", errComposerUnavailable)
	}
	state.size() // once, so that no operation has to measure every text
	s.state, s.foreign = state, state.Owner != owner
	if err := s.expireLocked(); err != nil {
		return err
	}
	if s.foreign {
		frontLogf("component=frontdoor event=store_unavailable store=%q reason=%q", "composer_state", "the file belongs to another operator")
	}
	return nil
}

// commit publishes next. After an error the store still has what it had, and
// after a fault it answers nothing more until a restart: the file may already
// hold next.
func (s *composerStore) commit(next composerFile) error {
	body, err := encodeComposerJSON(next)
	if err == nil {
		err = s.file.write(body)
	}
	if err != nil {
		return fmt.Errorf("%w: %v", errComposerUnavailable, err)
	}
	s.state = next
	return nil
}

func (s *composerStore) availableLocked() error {
	if s.file.fault != nil || s.foreign {
		return errComposerUnavailable
	}
	return nil
}

// usable is false for a store that is off, broken, or another operator's.
func (s *composerStore) usable() bool {
	if s == nil {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.availableLocked() == nil
}

func (s *composerStore) cutoff() int64 { return s.now().Add(-s.retention).UnixMilli() }

// next is a copy of the state that a change can work on.
func (s *composerStore) next() composerFile {
	next := s.state.clone()
	next.Rev++
	return next
}

func (s *composerStore) expireLocked() error {
	if s.file.fault != nil {
		return errComposerUnavailable
	}
	next := s.next()
	if !next.expire(s.cutoff()) {
		return nil
	}
	return s.commit(next)
}

// reap removes expired text without a request. It writes only when something
// expired.
func (s *composerStore) reap() error {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.expireLocked()
}

// current returns the state without expired text. A store that cannot record
// the expiry is unavailable rather than wrong.
func (s *composerStore) current() (composerFile, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.availableLocked(); err != nil {
		return composerFile{}, err
	}
	if err := s.expireLocked(); err != nil {
		return composerFile{}, err
	}
	return s.state.clone(), nil
}

func (f composerFile) etag() string {
	return fmt.Sprintf(`"%s.%d"`, f.StoreGen, f.Rev)
}

// etag is the current revision for an inventory reply, "" without a store.
func (s *composerStore) etag() string {
	if s == nil {
		return ""
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.availableLocked() != nil {
		return ""
	}
	return strings.Trim(s.state.etag(), `"`)
}

type composerRequest struct {
	StoreGen string       `json:"store_gen"`
	KnownRev uint64       `json:"known_rev"`
	Ops      []composerOp `json:"ops"`
}

type composerResult struct {
	OpID     string `json:"op_id"`
	Status   string `json:"status"`
	RecordID string `json:"record_id,omitempty"`
	// DraftRev is present only when the stored draft is the one this operation
	// left: the page may then use it as its base.
	DraftRev uint64 `json:"draft_rev,omitempty"`
}

type composerResponse struct {
	StoreGen string           `json:"store_gen"`
	Rev      uint64           `json:"rev"`
	Refresh  bool             `json:"refresh"`
	Results  []composerResult `json:"results"`
}

// apply runs one request's operations in order and commits them together.
func (s *composerStore) apply(request composerRequest, session composerSessionLookup) (composerResponse, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.availableLocked(); err != nil {
		return composerResponse{}, err
	}
	// A page that has seen a later revision knows a state that is gone: this one
	// was put back from a backup.
	ahead := func(op composerOp) bool { return op.SeenRev > s.state.Rev }
	if request.StoreGen != s.state.StoreGen || request.KnownRev > s.state.Rev || slices.ContainsFunc(request.Ops, ahead) {
		return composerResponse{}, errComposerGeneration
	}
	if err := s.expireLocked(); err != nil {
		return composerResponse{}, err
	}
	response := composerResponse{StoreGen: s.state.StoreGen, Refresh: request.KnownRev != s.state.Rev, Results: make([]composerResult, 0, len(request.Ops))}
	next := s.next()
	changed := false
	for _, op := range request.Ops {
		outcome, err := next.clone().apply(op, s.now().UnixMilli(), s.cutoff(), session)
		if err != nil {
			return composerResponse{}, fmt.Errorf("%w: %v", errComposerUnavailable, err)
		}
		response.Results = append(response.Results, outcome.result)
		response.Refresh = response.Refresh || outcome.refresh
		if outcome.next != nil {
			next, changed = *outcome.next, true
		}
	}
	if changed {
		if err := s.commit(next); err != nil {
			return composerResponse{}, err
		}
	}
	response.Rev = s.state.Rev
	return response, nil
}
