package frontdoor

import (
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"persea-terminal/internal/proto"
)

// Operator preferences: one closed record per ingress
// operator login, persisted with the alias store's durability contract.

const preferencesStoreVersion = 1
const preferencesStoreMaxBytes = 1 << 20
const preferencesStoreMaxRecords = 256
const preferenceFontSizeMin = 9
const preferenceFontSizeMax = 24

// The composer's face, in px. It shares the terminal font's range because the
// same operator eyes read both, and its default is one step below the face the
// composer used to hardcode. Unlike FontSize it is NOT a tri-state: the
// composer has no auto-fit to hand the decision back to, so every record holds
// a number and a record written before this field existed reads as this
// default.
const preferenceDefaultComposerFontSize = 11
const preferenceDefaultTheme = "default"
const preferenceOperatorMaxBytes = 254
const preferenceSessionNameMaxBytes = 128

// preferenceThemes is the curated palette list; the browser ships exactly
// these ids, so an unknown id is a validation failure, never a fallback.
var preferenceThemes = map[string]bool{
	"default":          true,
	"persea-midnight":  true,
	"rose-pine":        true,
	"rose-pine-dawn":   true,
	"solarized-dark":   true,
	"gruvbox-dark":     true,
	"one-dark":         true,
	"dracula":          true,
	"catppuccin-mocha": true,
}

// Terminal font family preference. Absent in older stored records or older PUT
// payloads preserves the existing choice (or defaults to the bundled monospace face).
const preferenceDefaultTerminalFont = "persea-mono"

var preferenceTerminalFonts = map[string]bool{
	"persea-mono": true,
	"system":      true,
}

// Where a terminal grid smaller than its space sits. Like the theme ids, the
// browser ships exactly these values (ui/src/terminal_position.ts), so an
// unknown value is a validation failure, never a fallback.
const preferenceDefaultTerminalPosition = "top-center"

var preferenceTerminalPositions = map[string]bool{
	"top-center": true,
	"top-left":   true,
	"center":     true,
}

var errPreferencesConflict = errors.New("preferences revision conflict")
var errPreferencesValidation = errors.New("invalid preferences")
var errPreferencesStoreUnavailable = errors.New("preferences store unavailable")

// DefaultSession names the session card a landing shows first; the
// front validates its shape only, existence is a landing-time question.
type DefaultSession struct {
	Realm  string `json:"realm"`
	Server string `json:"server"`
	Name   string `json:"name"`
}

// NewSessionSize controls the birth dimensions of ordinary newly created tmux
// sessions. Mode is "server", "fit-window", or "fixed" (carrying bounded
// Columns and Rows). Never triggers post-birth resizes on existing sessions.
type NewSessionSize struct {
	Mode    string `json:"mode"`
	Columns int    `json:"columns,omitempty"`
	Rows    int    `json:"rows,omitempty"`
}

func defaultNewSessionSize() NewSessionSize {
	return NewSessionSize{Mode: "server"}
}

// Preferences is the closed operator-visible schema (version 1).
//
// FontSize is a tri-state: a nil pointer is "auto" — the page
// fits the font to the viewport — and a non-nil pointer is the operator's
// explicit size in the 9…24 range, which overrides the fit on every load and
// reattach. The distinction is carried by the pointer, never by a sentinel:
// every value in the range is a legitimate explicit choice, so no number is
// free to mean "auto", and 0/absent is not a value the schema admits.
type Preferences struct {
	Version          int             `json:"version"`
	Theme            string          `json:"theme"`
	FontSize         *int            `json:"font_size"`
	ComposerFontSize int             `json:"composer_font_size"`
	TerminalPosition string          `json:"terminal_position"`
	TerminalFont     string          `json:"terminal_font"`
	DefaultSession   *DefaultSession `json:"default_session"`
	NewSessionSize   NewSessionSize  `json:"new_session_size"`
	StartWorkspaceID *string         `json:"start_workspace_id"`
	// AgentCommands is nil until the operator first saves a command. A saved
	// record without entries means "use the defaults" and is not nil: a device
	// that still holds older commands uploads them only while this is nil.
	AgentCommands *AgentCommands `json:"agent_commands"`
}

// PreferenceRecord is what GET/PUT return: the record (or the defaults when
// nothing is stored, revision 0) plus whether it came from the store.
type PreferenceRecord struct {
	Preferences
	Revision uint64 `json:"revision"`
	Stored   bool   `json:"stored"`
}

// preferenceEntry is the persisted shape. FontSize keeps the wire's tri-state:
// an older record holds a JSON number and decodes into a non-nil
// pointer — an explicit size, exactly what its operator chose — while "auto" is
// written and read as JSON null. The file's shape is unchanged for every record
// that already exists, so there is no migration.
type preferenceEntry struct {
	Operator string `json:"operator"`
	Theme    string `json:"theme"`
	FontSize *int   `json:"font_size"`
	// A pointer for ONE reason: to tell "this record predates the field" from
	// "this operator chose a number". Absent reads as the default; every
	// record this release writes carries a number, so the pointer is nil only
	// for records written before the field existed. It is omitted when nil so
	// a store this release rewrites is byte-identical in shape to what it was
	// for records it did not touch.
	ComposerFontSize *int `json:"composer_font_size,omitempty"`
	// Raw so that absence and null stay distinct: absent only for a record
	// written before the field existed, which reads as the default. Present,
	// it must be one of the closed values, or the store does not load; null
	// is not one of them.
	TerminalPosition json.RawMessage `json:"terminal_position,omitempty"`
	TerminalFont     json.RawMessage `json:"terminal_font,omitempty"`
	DefaultSession   *DefaultSession `json:"default_session"`
	NewSessionSize   json.RawMessage `json:"new_session_size,omitempty"`
	StartWorkspaceID json.RawMessage `json:"start_workspace_id,omitempty"`
	// Written only once a command is saved, so that a store without one stays
	// readable by earlier releases, which refuse unknown fields.
	AgentCommands *AgentCommands `json:"agent_commands,omitempty"`
	Revision      uint64         `json:"revision"`
	CreatedAt     time.Time      `json:"created_at"`
	UpdatedAt     time.Time      `json:"updated_at"`
}

type preferencesStoreFile struct {
	Version   int               `json:"version"`
	Operators []preferenceEntry `json:"operators"`
}

type preferencesStore struct {
	mu      sync.Mutex
	file    *durableFile
	now     func() time.Time
	records map[string]preferenceEntry
}

// defaultPreferences is what an operator with nothing stored reads: the default
// theme and "auto" font. A default font *number* would be indistinguishable
// from the same number chosen deliberately. The nullable field preserves that
// distinction.
func defaultPreferences() PreferenceRecord {
	return PreferenceRecord{Preferences: Preferences{
		Version:          preferencesStoreVersion,
		Theme:            preferenceDefaultTheme,
		ComposerFontSize: preferenceDefaultComposerFontSize,
		TerminalPosition: preferenceDefaultTerminalPosition,
		TerminalFont:     preferenceDefaultTerminalFont,
		NewSessionSize:   defaultNewSessionSize(),
	}}
}

// composerFontSizeOf resolves the stored pointer: a record written before the
// field existed carries no key and reads as the default.
func composerFontSizeOf(v *int) int {
	if v == nil {
		return preferenceDefaultComposerFontSize
	}
	return *v
}

// terminalPositionOf resolves the stored field: a record written before the
// field existed reads as the default. Anything present but not a JSON string,
// null included, yields "", which validation refuses.
func terminalPositionOf(raw json.RawMessage) string {
	if raw == nil {
		return preferenceDefaultTerminalPosition
	}
	var v *string
	if err := json.Unmarshal(raw, &v); err != nil || v == nil {
		return ""
	}
	return *v
}

func terminalFontOf(raw json.RawMessage) string {
	if raw == nil {
		return preferenceDefaultTerminalFont
	}
	var v *string
	if err := json.Unmarshal(raw, &v); err != nil || v == nil {
		return ""
	}
	return *v
}

type newSessionSizeWire struct {
	Mode    *string `json:"mode"`
	Columns *int    `json:"columns"`
	Rows    *int    `json:"rows"`
}

func parseNewSessionSizeRaw(raw json.RawMessage) (NewSessionSize, bool) {
	if len(raw) == 0 || string(raw) == "null" {
		return NewSessionSize{}, false
	}
	var w newSessionSizeWire
	if err := decodeStrict(raw, &w); err != nil || w.Mode == nil {
		return NewSessionSize{}, false
	}
	switch *w.Mode {
	case "server", "fit-window":
		if w.Columns != nil || w.Rows != nil {
			return NewSessionSize{}, false
		}
		return NewSessionSize{Mode: *w.Mode}, true
	case "fixed":
		if w.Columns == nil || w.Rows == nil || !proto.ValidSessionCreateSize(*w.Columns, *w.Rows) {
			return NewSessionSize{}, false
		}
		return NewSessionSize{Mode: "fixed", Columns: *w.Columns, Rows: *w.Rows}, true
	default:
		return NewSessionSize{}, false
	}
}

func newSessionSizeOf(raw json.RawMessage) (NewSessionSize, bool) {
	if raw == nil {
		return defaultNewSessionSize(), true
	}
	return parseNewSessionSizeRaw(raw)
}

func validStartWorkspaceID(id *string) bool {
	if id == nil {
		return true
	}
	if len(*id) != 32 {
		return false
	}
	for i := 0; i < 32; i++ {
		c := (*id)[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

func parseStartWorkspaceIDRaw(raw json.RawMessage) (*string, bool) {
	if len(raw) == 0 {
		return nil, false
	}
	if string(raw) == "null" {
		return nil, true
	}
	var id string
	if err := decodeStrict(raw, &id); err != nil {
		return nil, false
	}
	if !validStartWorkspaceID(&id) {
		return nil, false
	}
	return &id, true
}

func startWorkspaceIDOf(raw json.RawMessage) (*string, bool) {
	if raw == nil {
		return nil, true
	}
	return parseStartWorkspaceIDRaw(raw)
}

func validNewSessionSize(s NewSessionSize) bool {
	switch s.Mode {
	case "server", "fit-window":
		return s.Columns == 0 && s.Rows == 0
	case "fixed":
		return proto.ValidSessionCreateSize(s.Columns, s.Rows)
	default:
		return false
	}
}

func validOperatorLogin(v string) bool {
	if v == "" || len(v) > preferenceOperatorMaxBytes || !utf8.ValidString(v) {
		return false
	}
	for _, r := range v {
		if unicode.IsControl(r) || unicode.IsSpace(r) {
			return false
		}
	}
	return true
}

func validDefaultSession(d *DefaultSession) bool {
	if d == nil {
		return true
	}
	if !storeLabelRE.MatchString(d.Realm) || !storeLabelRE.MatchString(d.Server) {
		return false
	}
	if d.Name == "" || len(d.Name) > preferenceSessionNameMaxBytes || !utf8.ValidString(d.Name) {
		return false
	}
	for _, r := range d.Name {
		if unicode.IsControl(r) {
			return false
		}
	}
	return true
}

func validFontSize(v *int) bool {
	return v == nil || (*v >= preferenceFontSizeMin && *v <= preferenceFontSizeMax)
}

func validComposerFontSize(v int) bool {
	return v >= preferenceFontSizeMin && v <= preferenceFontSizeMax
}

func validatePreferences(p Preferences) error {
	if p.Version != preferencesStoreVersion || !preferenceThemes[p.Theme] || !validFontSize(p.FontSize) ||
		!validComposerFontSize(p.ComposerFontSize) || !preferenceTerminalPositions[p.TerminalPosition] ||
		!preferenceTerminalFonts[p.TerminalFont] || !validDefaultSession(p.DefaultSession) ||
		!validNewSessionSize(p.NewSessionSize) || !validStartWorkspaceID(p.StartWorkspaceID) || !validAgentCommands(p.AgentCommands) {
		return errPreferencesValidation
	}
	return nil
}

func newPreferencesStore(path string) (*preferencesStore, error) {
	file, err := openDurableFile(path, "preferences store", preferencesStoreMaxBytes, errPreferencesStoreUnavailable)
	if err != nil {
		return nil, err
	}
	s := &preferencesStore{file: file, now: time.Now, records: map[string]preferenceEntry{}}
	if err := s.load(); err != nil {
		_ = file.fs.(rootAliasFS).root.Close()
		return nil, err
	}
	return s, nil
}

func (s *preferencesStore) load() error {
	b, exists, err := s.file.read()
	if err != nil {
		return err
	}
	if !exists {
		return s.persistLocked()
	}
	var f preferencesStoreFile
	if err := decodeStrict(b, &f); err != nil {
		return fmt.Errorf("invalid preferences store: %w", err)
	}
	if f.Version != preferencesStoreVersion || len(f.Operators) > preferencesStoreMaxRecords {
		return errors.New("unsupported or oversized preferences store")
	}
	for _, e := range f.Operators {
		if !validOperatorLogin(e.Operator) || e.Revision == 0 || e.CreatedAt.IsZero() || e.UpdatedAt.Before(e.CreatedAt) {
			return errors.New("invalid preferences record")
		}
		if _, dup := s.records[e.Operator]; dup {
			return errors.New("duplicate preferences operator")
		}
		newSize, okSize := newSessionSizeOf(e.NewSessionSize)
		startWS, okWS := startWorkspaceIDOf(e.StartWorkspaceID)
		if !okSize || !okWS {
			return errors.New("invalid preferences record")
		}
		if err := validatePreferences(Preferences{Version: preferencesStoreVersion, Theme: e.Theme, FontSize: e.FontSize, ComposerFontSize: composerFontSizeOf(e.ComposerFontSize), TerminalPosition: terminalPositionOf(e.TerminalPosition), TerminalFont: terminalFontOf(e.TerminalFont), DefaultSession: e.DefaultSession, NewSessionSize: newSize, StartWorkspaceID: startWS, AgentCommands: e.AgentCommands}); err != nil {
			return errors.New("invalid preferences record")
		}
		s.records[e.Operator] = e
	}
	return nil
}

func (s *preferencesStore) persistLocked() error {
	list := make([]preferenceEntry, 0, len(s.records))
	for _, e := range s.records {
		list = append(list, e)
	}
	sort.Slice(list, func(i, j int) bool { return list[i].Operator < list[j].Operator })
	b, err := json.Marshal(preferencesStoreFile{Version: preferencesStoreVersion, Operators: list})
	if err != nil {
		return err
	}
	if err := s.file.write(b); err != nil {
		if errors.Is(err, errStoreOversized) {
			return fmt.Errorf("%w: %v", errPreferencesStoreUnavailable, err)
		}
		return err
	}
	return nil
}

func (s *preferencesStore) availableLocked() error {
	return s.file.fault
}

func recordOf(e preferenceEntry) PreferenceRecord {
	newSize, _ := newSessionSizeOf(e.NewSessionSize)
	startWS, _ := startWorkspaceIDOf(e.StartWorkspaceID)
	return PreferenceRecord{Preferences: Preferences{
		Version:          preferencesStoreVersion,
		Theme:            e.Theme,
		FontSize:         copyFontSize(e.FontSize),
		ComposerFontSize: composerFontSizeOf(e.ComposerFontSize),
		TerminalPosition: terminalPositionOf(e.TerminalPosition),
		TerminalFont:     terminalFontOf(e.TerminalFont),
		DefaultSession:   copySession(e.DefaultSession),
		NewSessionSize:   newSize,
		StartWorkspaceID: copyStringPtr(startWS),
		AgentCommands:    copyAgentCommands(e.AgentCommands),
	}, Revision: e.Revision, Stored: true}
}

// get returns the operator's record, or the defaults with Stored=false and
// revision 0 when nothing is stored.
func (s *preferencesStore) get(operator string) PreferenceRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	if e, ok := s.records[operator]; ok {
		return recordOf(e)
	}
	return defaultPreferences()
}

// put replaces the operator's record when revision matches the stored one (0
// when nothing is stored). On errPreferencesConflict the returned record is
// the current one so the caller can re-read and re-apply.
func (s *preferencesStore) put(operator string, p Preferences, revision uint64) (PreferenceRecord, error) {
	return s.putWithOptions(operator, p, revision, preferencesPutOptions{})
}

type preferencesPutOptions struct {
	preserveTerminalFont     bool
	preserveNewSessionSize   bool
	preserveStartWorkspaceID bool
	preserveAgentCommands    bool
}

func (s *preferencesStore) putWithOptions(operator string, p Preferences, revision uint64, opts preferencesPutOptions) (PreferenceRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.availableLocked(); err != nil {
		return PreferenceRecord{}, err
	}
	if !validOperatorLogin(operator) {
		return PreferenceRecord{}, errPreferencesValidation
	}
	now := s.now().UTC()
	old, exists := s.records[operator]
	current := defaultPreferences()
	if exists {
		current = recordOf(old)
	}
	if opts.preserveTerminalFont {
		p.TerminalFont = current.TerminalFont
	}
	if opts.preserveNewSessionSize {
		p.NewSessionSize = current.NewSessionSize
	}
	if opts.preserveStartWorkspaceID {
		p.StartWorkspaceID = copyStringPtr(current.StartWorkspaceID)
	}
	if opts.preserveAgentCommands {
		p.AgentCommands = current.AgentCommands
	}
	if err := validatePreferences(p); err != nil {
		return PreferenceRecord{}, err
	}
	if current.Revision != revision {
		return current, errPreferencesConflict
	}
	if !exists && len(s.records) >= preferencesStoreMaxRecords {
		return PreferenceRecord{}, fmt.Errorf("%w: capacity reached", errPreferencesStoreUnavailable)
	}
	composerFont := p.ComposerFontSize
	position, err := json.Marshal(p.TerminalPosition)
	if err != nil {
		return PreferenceRecord{}, err
	}
	terminalFont, err := json.Marshal(p.TerminalFont)
	if err != nil {
		return PreferenceRecord{}, err
	}
	newSessionSize, err := json.Marshal(p.NewSessionSize)
	if err != nil {
		return PreferenceRecord{}, err
	}
	startWorkspaceID, err := json.Marshal(p.StartWorkspaceID)
	if err != nil {
		return PreferenceRecord{}, err
	}
	next := preferenceEntry{Operator: operator, Theme: p.Theme, FontSize: copyFontSize(p.FontSize), ComposerFontSize: &composerFont, TerminalPosition: position, TerminalFont: terminalFont, DefaultSession: copySession(p.DefaultSession), NewSessionSize: newSessionSize, StartWorkspaceID: startWorkspaceID, AgentCommands: copyAgentCommands(p.AgentCommands), Revision: revision + 1, CreatedAt: now, UpdatedAt: now}
	if exists {
		next.CreatedAt = old.CreatedAt
	}
	s.records[operator] = next
	if err := s.persistLocked(); err != nil {
		if s.file.fault == nil {
			if exists {
				s.records[operator] = old
			} else {
				delete(s.records, operator)
			}
		}
		return PreferenceRecord{}, err
	}
	return recordOf(next), nil
}

func copyFontSize(v *int) *int {
	if v == nil {
		return nil
	}
	c := *v
	return &c
}

func copySession(d *DefaultSession) *DefaultSession {
	if d == nil {
		return nil
	}
	c := *d
	return &c
}

func copyStringPtr(v *string) *string {
	if v == nil {
		return nil
	}
	c := *v
	return &c
}
