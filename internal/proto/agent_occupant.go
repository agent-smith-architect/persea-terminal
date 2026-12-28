package proto

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"path/filepath"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	// AgentMarkerOption is the pane-scoped tmux user option written by the
	// opt-in local metadata publisher (`persea-terminal agent mark`).
	AgentMarkerOption = "@persea_agent"

	// MaxAgentMarkerBytes bounds the raw JSON value read from @persea_agent
	// during tmux list-sessions format expansion and broker parsing.
	MaxAgentMarkerBytes = 512

	// MaxAgentRefBytes bounds an encoded persea:v1:... handoff reference.
	MaxAgentRefBytes = 1024

	// AgentRefPrefix identifies version-1 incarnation-pinned session references.
	AgentRefPrefix = "persea:v1:"

	// AgentHandlePrefix identifies compact opaque registry handles (`ag_<8 base32>`).
	AgentHandlePrefix = "ag_"

	// AgentHandleLen is the exact byte length of a valid handle (`ag_` + 8 chars).
	AgentHandleLen = 11

	// AgentWitnessEvidence values distinguish corroborated occupancy from
	// confirmed absence vs inconclusive inspection (e.g. /proc error or busy pane).
	AgentWitnessCorroborated = "corroborated"
	AgentWitnessAbsent       = "absent"
	AgentWitnessUnavailable  = "unavailable"

	// Broker capabilities negotiated via hello_ok for mixed-version safety.
	BrokerCapabilityAgentWitness   = "agent_witness"
	BrokerCapabilityAgentWitnessV2 = "agent_witness_v2"
	// V3 is V2 with the workspace scope of each ephemeral session.
	BrokerCapabilityAgentWitnessV3    = "agent_witness_v3"
	BrokerCapabilityAgentSnapshot     = "agent_snapshot"
	BrokerCapabilitySnapshotFacts     = "snapshot_facts"
	BrokerCapabilityAgentInputPanePin = "agent_input_pane_pin"
	BrokerCapabilityFileHome          = "file_home"

	// AgentWitnessSource values distinguish hook-published markers from local
	// foreground process witnesses and daemon-inferred identities.
	AgentWitnessSourceHook     = "hook"
	AgentWitnessSourceProcess  = "process"
	AgentWitnessSourceInferred = "inferred"

	// AgentLineageKind values classify parent-child agent relationships.
	AgentLineageFork         = "fork"
	AgentLineageSpawn        = "spawn"
	AgentLineageContinuation = "continuation"

	// ControlAgentSnapshot is a capability-negotiated broker RPC that validates
	// authority, pane, generation, and conversation identity around capture.
	ControlAgentSnapshot = "agent_snapshot"

	// ControlAgentProbe is a capability-negotiated broker RPC (gated under
	// BrokerCapabilityAgentSnapshot) that checks whether a specific pane still
	// carries a corroborated conversation marker even when it is not the
	// session's active pane.
	ControlAgentProbe   = "agent_probe"
	ControlAgentProbeOK = "agent_probe_ok"

	AgentPresenceReported = "reported"
	AgentPresenceDetected = "detected"

	AgentRolePrimary   = "primary"
	AgentRoleSubagent  = "subagent"
	AgentRoleWorker    = "worker"
	AgentRoleEphemeral = "ephemeral"

	AgentStateWorking   = "working"
	AgentStateIdle      = "idle"
	AgentStateAttention = "attention"
	AgentStateUnknown   = "unknown"
)

// AgentMarker is the untrusted internal JSON payload stored in the pane-scoped
// tmux option @persea_agent. The broker validates pane match, process witness,
// and bounded ancestry before projecting an AgentOccupant.
type AgentMarker struct {
	Version    int    `json:"v"`
	Kind       string `json:"kind"`
	ID         string `json:"id,omitempty"`
	Role       string `json:"role,omitempty"`
	State      string `json:"state,omitempty"`
	Pane       string `json:"pane"`
	PID        int    `json:"pid"`
	Start      uint64 `json:"start"`
	Gen        string `json:"gen,omitempty"`
	LaunchCWD  string `json:"launch_cwd,omitempty"`
	Title      string `json:"title,omitempty"`
	ParentID   string `json:"parent_id,omitempty"`
	Relation   string `json:"rel,omitempty"`
	ReportedAt int64  `json:"reported_at,omitempty"`
}

// AgentOccupantLineage carries compact resolved parent lineage metadata
// enriched by the front door for live dropdown and switcher projections.
type AgentOccupantLineage struct {
	ParentHandle  string `json:"parent_handle,omitempty"`
	ParentLabel   string `json:"parent_label,omitempty"`
	ParentAgentID string `json:"parent_agent_id,omitempty"`
	Kind          string `json:"kind,omitempty"`
	Source        string `json:"source,omitempty"`
}

// AgentOccupant is the validated, public browser/API projection of an observed
// interactive or scoped coding agent occupying a session's active pane. It
// never carries raw markers, process witnesses, transcript paths, URLs, or
// executable commands. Optional registry summary fields (Handle, Alias,
// FirstSeenAt, LastActiveAt, Revision, Lineage) are enriched solely by the
// front door.
type AgentOccupant struct {
	Kind          string                `json:"kind"`
	ID            string                `json:"id,omitempty"`
	Role          string                `json:"role,omitempty"`
	State         string                `json:"state,omitempty"`
	Presence      string                `json:"presence"`
	LaunchCWD     string                `json:"launch_cwd,omitempty"`
	Title         string                `json:"title,omitempty"`
	ParentAgentID string                `json:"parent_agent_id,omitempty"`
	LineageKind   string                `json:"lineage_kind,omitempty"`
	ReportedAt    int64                 `json:"reported_at,omitempty"`
	Handle        string                `json:"handle,omitempty"`
	Alias         string                `json:"alias,omitempty"`
	FirstSeenAt   int64                 `json:"first_seen_at,omitempty"`
	LastActiveAt  int64                 `json:"last_active_at,omitempty"`
	Revision      uint64                `json:"revision,omitempty"`
	Lineage       *AgentOccupantLineage `json:"lineage,omitempty"`
}

// AgentWitness is the private broker-to-front-door occupancy witness attached
// to inventory rows only when negotiated via BrokerCapabilityAgentWitness or
// one of its later versions. It is never forwarded verbatim to browser or
// external API responses.
type AgentWitness struct {
	PaneID       string `json:"pane_id,omitempty"`
	MarkerGen    string `json:"marker_gen,omitempty"`
	Evidence     string `json:"evidence,omitempty"`
	Source       string `json:"source,omitempty"`
	ProcessPID   int    `json:"process_pid,omitempty"`
	ProcessStart uint64 `json:"process_start,omitempty"`
	ReadEligible bool   `json:"read_eligible,omitempty"`
	DeadPID      int    `json:"dead_pid,omitempty"`
	DeadStart    uint64 `json:"dead_start,omitempty"`
}

// Valid reports whether an AgentWitness obeys closed wire bounds.
func (w *AgentWitness) Valid() bool {
	if w == nil {
		return true
	}
	if w.PaneID != "" && !ValidAgentPaneID(w.PaneID) {
		return false
	}
	if w.MarkerGen != "" && !ValidAgentGen(w.MarkerGen) {
		return false
	}
	if w.ProcessPID < 0 || w.DeadPID < 0 {
		return false
	}
	if (w.ProcessPID == 0) != (w.ProcessStart == 0) {
		return false
	}
	if (w.DeadPID == 0) != (w.DeadStart == 0) {
		return false
	}
	switch w.Source {
	case "", AgentWitnessSourceHook, AgentWitnessSourceProcess, AgentWitnessSourceInferred:
	default:
		return false
	}
	if w.ReadEligible {
		if w.Evidence != AgentWitnessCorroborated || w.MarkerGen == "" {
			return false
		}
		if w.Source != AgentWitnessSourceHook {
			return false
		}
	}
	switch w.Source {
	case AgentWitnessSourceProcess, AgentWitnessSourceInferred:
		if w.Evidence != AgentWitnessCorroborated || w.ProcessPID <= 0 || w.ProcessStart == 0 || w.ReadEligible {
			return false
		}
	case AgentWitnessSourceHook:
		if w.Evidence != AgentWitnessCorroborated || w.MarkerGen == "" {
			return false
		}
	}
	switch w.Evidence {
	case "":
		return w.MarkerGen == "" && w.Source == "" && w.ProcessPID == 0 && w.DeadPID == 0 && !w.ReadEligible
	case AgentWitnessCorroborated:
		return w.PaneID != "" && w.DeadPID == 0
	case AgentWitnessAbsent:
		return w.MarkerGen == "" && w.Source == "" && w.ProcessPID == 0 && !w.ReadEligible
	case AgentWitnessUnavailable:
		return w.Source == "" && w.ProcessPID == 0 && !w.ReadEligible
	default:
		return false
	}
}

// Clone returns a shallow copy of the witness (nil-safe).
func (w *AgentWitness) Clone() *AgentWitness {
	if w == nil {
		return nil
	}
	cp := *w
	return &cp
}

// AgentSessionRef is a non-secret, incarnation-pinned handoff reference encoded
// as `persea:v1:<base64url-json>`. It confers zero access rights and carries no
// browser capability handles or credentials.
type AgentSessionRef struct {
	Version   int       `json:"v"`
	Authority Authority `json:"authority"`
	Name      string    `json:"name,omitempty"`
	AgentKind string    `json:"agent_kind,omitempty"`
	AgentID   string    `json:"agent_id,omitempty"`
}

// ValidAgentKind checks the evergreen, extensible provider slug format:
// lowercase ASCII alphanumeric leading char, up to 32 chars of [a-z0-9_-].
func ValidAgentKind(kind string) bool {
	if len(kind) < 1 || len(kind) > 32 {
		return false
	}
	for i := 0; i < len(kind); i++ {
		c := kind[i]
		isAlphaNum := (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')
		if i == 0 && !isAlphaNum {
			return false
		}
		if !isAlphaNum && c != '-' && c != '_' {
			return false
		}
	}
	return true
}

// NormalizeAgentKind trims and lowercases a provider slug, returning "" if invalid.
func NormalizeAgentKind(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	if !ValidAgentKind(s) {
		return ""
	}
	return s
}

// CanonicalAgentKind normalizes known provider aliases to their single
// canonical registry slug while preserving arbitrary valid custom slugs.
func CanonicalAgentKind(raw string) string {
	s := NormalizeAgentKind(raw)
	switch s {
	case "agy":
		return "antigravity"
	case "claude-code", "claudecode":
		return "claude"
	case "openai-codex":
		return "codex"
	case "cursor-agent":
		return "cursor"
	case "grokbuild":
		return "grok-build"
	default:
		return s
	}
}

// ValidAgentHandle checks the strict opaque handle grammar `^ag_[a-z2-7]{8}$`.
func ValidAgentHandle(handle string) bool {
	if len(handle) != AgentHandleLen || !strings.HasPrefix(handle, AgentHandlePrefix) {
		return false
	}
	for i := len(AgentHandlePrefix); i < len(handle); i++ {
		c := handle[i]
		if !((c >= 'a' && c <= 'z') || (c >= '2' && c <= '7')) {
			return false
		}
	}
	return true
}

// HasReservedAgentHandlePrefix reports whether raw uses the reserved `ag_`
// namespace so callers never fall back to tmux session names or aliases.
func HasReservedAgentHandlePrefix(raw string) bool {
	return strings.HasPrefix(strings.TrimSpace(raw), AgentHandlePrefix)
}

// ValidAgentID validates an opaque conversation/session identifier:
// 1..128 printable non-whitespace ASCII bytes.
func ValidAgentID(id string) bool {
	if len(id) < 1 || len(id) > 128 {
		return false
	}
	for i := 0; i < len(id); i++ {
		c := id[i]
		if c < 0x21 || c > 0x7e {
			return false
		}
	}
	return true
}

// ValidAgentRole validates the closed semantic role vocabulary.
// Empty string means primary (omitted on wire when default).
func ValidAgentRole(role string) bool {
	switch role {
	case "", AgentRolePrimary, AgentRoleSubagent, AgentRoleWorker, AgentRoleEphemeral:
		return true
	default:
		return false
	}
}

// NormalizeAgentRole trims/lowercases role and collapses "primary" to "".
func NormalizeAgentRole(raw string) (string, bool) {
	s := strings.ToLower(strings.TrimSpace(raw))
	if !ValidAgentRole(s) {
		return "", false
	}
	if s == AgentRolePrimary {
		return "", true
	}
	return s, true
}

// ValidAgentState validates the closed activity state vocabulary.
func ValidAgentState(state string) bool {
	switch state {
	case "", AgentStateWorking, AgentStateIdle, AgentStateAttention, AgentStateUnknown:
		return true
	default:
		return false
	}
}

// ValidAgentPresence validates the closed evidence confidence vocabulary.
func ValidAgentPresence(presence string) bool {
	return presence == AgentPresenceReported || presence == AgentPresenceDetected
}

// ValidAgentLineageKind validates the closed lineage relation vocabulary.
func ValidAgentLineageKind(kind string) bool {
	switch kind {
	case "", AgentLineageFork, AgentLineageSpawn, AgentLineageContinuation:
		return true
	default:
		return false
	}
}

// NormalizeAgentLineageKind trims/lowercases a lineage relation kind.
func NormalizeAgentLineageKind(raw string) (string, bool) {
	s := strings.ToLower(strings.TrimSpace(raw))
	if !ValidAgentLineageKind(s) {
		return "", false
	}
	return s, true
}

// ValidAgentPaneID checks a tmux pane ID of the form "%<digits>".
func ValidAgentPaneID(pane string) bool {
	if len(pane) < 2 || len(pane) > 13 || pane[0] != '%' {
		return false
	}
	for i := 1; i < len(pane); i++ {
		if pane[i] < '0' || pane[i] > '9' {
			return false
		}
	}
	return true
}

// ValidAgentGen validates a launch-generation fencing token.
func ValidAgentGen(gen string) bool {
	if len(gen) < 1 || len(gen) > 64 {
		return false
	}
	for i := 0; i < len(gen); i++ {
		c := gen[i]
		if !((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_') {
			return false
		}
	}
	return true
}

func isHostileFormatRune(r rune) bool {
	if r < 0x20 || r == 0x7f || (r >= 0x80 && r <= 0x9f) {
		return true
	}
	switch {
	case r == 0x061c, r == 0x200e, r == 0x200f,
		r >= 0x202a && r <= 0x202e,
		r >= 0x2066 && r <= 0x2069,
		r == 0xfeff:
		return true
	}
	return false
}

// SanitizeAgentText rejects invalid UTF-8 and strips control / BiDi-override
// runes, returning a bounded single-line plain-text string.
func SanitizeAgentText(raw string, maxRunes int) (string, bool) {
	if !utf8.ValidString(raw) || maxRunes <= 0 {
		return "", false
	}
	var b strings.Builder
	count := 0
	for _, r := range raw {
		if isHostileFormatRune(r) {
			if r == '\t' || r == '\n' || r == '\r' {
				r = ' '
			} else {
				continue
			}
		} else if unicode.IsControl(r) {
			continue
		}
		if count >= maxRunes {
			break
		}
		b.WriteRune(r)
		count++
	}
	return strings.TrimSpace(b.String()), true
}

// SanitizeAgentPath validates a descriptive launch directory path. It remains
// descriptive metadata only and must never be trusted as an execution path.
func SanitizeAgentPath(raw string) (string, bool) {
	if raw == "" {
		return "", true
	}
	if !utf8.ValidString(raw) || len(raw) > 1024 {
		return "", false
	}
	for _, r := range raw {
		if isHostileFormatRune(r) || unicode.IsControl(r) {
			return "", false
		}
	}
	clean := filepath.Clean(raw)
	if !filepath.IsAbs(clean) {
		return "", false
	}
	// Bound rune count consistently with PanePath (256 runes).
	if utf8.RuneCountInString(clean) > 256 {
		var b strings.Builder
		n := 0
		for _, r := range clean {
			if n >= 256 {
				break
			}
			b.WriteRune(r)
			n++
		}
		clean = b.String()
	}
	return clean, true
}

// DecodeAgentMarker strictly parses and validates a raw @persea_agent payload.
func DecodeAgentMarker(raw []byte) (AgentMarker, bool) {
	if len(raw) == 0 || len(raw) > MaxAgentMarkerBytes || !utf8.Valid(raw) {
		return AgentMarker{}, false
	}
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return AgentMarker{}, false
	}
	var m AgentMarker
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&m); err != nil {
		return AgentMarker{}, false
	}
	var trailing any
	if !errors.Is(dec.Decode(&trailing), io.EOF) {
		return AgentMarker{}, false
	}
	if m.Version != 1 {
		return AgentMarker{}, false
	}
	m.Kind = NormalizeAgentKind(m.Kind)
	if m.Kind == "" {
		return AgentMarker{}, false
	}
	if m.ID != "" && !ValidAgentID(m.ID) {
		return AgentMarker{}, false
	}
	role, ok := NormalizeAgentRole(m.Role)
	if !ok {
		return AgentMarker{}, false
	}
	m.Role = role
	if !ValidAgentState(m.State) {
		return AgentMarker{}, false
	}
	if !ValidAgentPaneID(m.Pane) || m.PID <= 0 || m.Start == 0 {
		return AgentMarker{}, false
	}
	if m.Gen != "" && !ValidAgentGen(m.Gen) {
		return AgentMarker{}, false
	}
	if m.LaunchCWD != "" {
		cleanPath, ok := SanitizeAgentPath(m.LaunchCWD)
		if !ok {
			return AgentMarker{}, false
		}
		m.LaunchCWD = cleanPath
	}
	if m.Title != "" {
		cleanTitle, ok := SanitizeAgentText(m.Title, 96)
		if !ok {
			return AgentMarker{}, false
		}
		m.Title = cleanTitle
	}
	if m.ParentID != "" {
		if !ValidAgentID(m.ParentID) || (m.ID != "" && m.ParentID == m.ID) {
			return AgentMarker{}, false
		}
	}
	rel, ok := NormalizeAgentLineageKind(m.Relation)
	if !ok {
		return AgentMarker{}, false
	}
	if m.ParentID == "" && rel != "" {
		return AgentMarker{}, false
	}
	m.Relation = rel
	if m.ReportedAt < 0 {
		return AgentMarker{}, false
	}
	return m, true
}

// Valid reports whether an AgentOccupant satisfies all protocol invariants.
func (a *AgentOccupant) Valid() bool {
	if a == nil {
		return true
	}
	if !ValidAgentKind(a.Kind) || !ValidAgentPresence(a.Presence) || !ValidAgentRole(a.Role) || !ValidAgentState(a.State) {
		return false
	}
	if a.ID != "" && !ValidAgentID(a.ID) {
		return false
	}
	if a.LaunchCWD != "" {
		clean, ok := SanitizeAgentPath(a.LaunchCWD)
		if !ok || clean != a.LaunchCWD {
			return false
		}
	}
	if a.Title != "" {
		clean, ok := SanitizeAgentText(a.Title, 96)
		if !ok || clean != a.Title {
			return false
		}
	}
	if a.ParentAgentID != "" {
		if !ValidAgentID(a.ParentAgentID) || (a.ID != "" && a.ParentAgentID == a.ID) {
			return false
		}
	}
	if !ValidAgentLineageKind(a.LineageKind) {
		return false
	}
	if a.ParentAgentID == "" && a.LineageKind != "" {
		return false
	}
	if a.ReportedAt < 0 {
		return false
	}
	if a.Handle != "" && !ValidAgentHandle(a.Handle) {
		return false
	}
	if a.Alias != "" {
		clean, ok := SanitizeAgentText(a.Alias, 80)
		if !ok || clean != a.Alias {
			return false
		}
	}
	if a.FirstSeenAt < 0 || a.LastActiveAt < 0 {
		return false
	}
	if a.Lineage != nil {
		if a.Lineage.ParentHandle != "" && !ValidAgentHandle(a.Lineage.ParentHandle) {
			return false
		}
		if a.Lineage.ParentAgentID != "" && !ValidAgentID(a.Lineage.ParentAgentID) {
			return false
		}
		if a.Lineage.ParentLabel != "" {
			clean, ok := SanitizeAgentText(a.Lineage.ParentLabel, 96)
			if !ok || clean != a.Lineage.ParentLabel {
				return false
			}
		}
		if !ValidAgentLineageKind(a.Lineage.Kind) {
			return false
		}
		if a.Lineage.Source != "" && a.Lineage.Source != "auto" && a.Lineage.Source != "manual" {
			return false
		}
	}
	return true
}

// Clone returns a deep copy of the occupant (nil-safe).
func (a *AgentOccupant) Clone() *AgentOccupant {
	if a == nil {
		return nil
	}
	cp := *a
	if a.Lineage != nil {
		ln := *a.Lineage
		cp.Lineage = &ln
	}
	return &cp
}

// EncodeAgentSessionRef serializes a validated incarnation-pinned reference
// into the compact `persea:v1:<base64url>` form.
func EncodeAgentSessionRef(ref AgentSessionRef) (string, error) {
	if ref.Version == 0 {
		ref.Version = 1
	}
	if ref.Version != 1 || !ref.Authority.Valid() {
		return "", errors.New("invalid agent session reference")
	}
	if ref.AgentKind != "" && !ValidAgentKind(ref.AgentKind) {
		return "", errors.New("invalid agent kind in reference")
	}
	if ref.AgentID != "" && !ValidAgentID(ref.AgentID) {
		return "", errors.New("invalid agent id in reference")
	}
	if ref.Name != "" {
		clean, ok := SanitizeAgentText(ref.Name, 128)
		if !ok {
			return "", errors.New("invalid session name in reference")
		}
		ref.Name = clean
	}
	raw, err := json.Marshal(ref)
	if err != nil {
		return "", err
	}
	encoded := AgentRefPrefix + base64.RawURLEncoding.EncodeToString(raw)
	if len(encoded) > MaxAgentRefBytes {
		return "", fmt.Errorf("encoded reference exceeds %d bytes", MaxAgentRefBytes)
	}
	return encoded, nil
}

// DecodeAgentSessionRef parses and strictly validates a `persea:v1:...` ref.
func DecodeAgentSessionRef(raw string) (AgentSessionRef, error) {
	s := strings.TrimSpace(raw)
	if !strings.HasPrefix(s, AgentRefPrefix) || len(s) > MaxAgentRefBytes {
		return AgentSessionRef{}, errors.New("malformed reference prefix or length")
	}
	payload, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(s, AgentRefPrefix))
	if err != nil {
		return AgentSessionRef{}, errors.New("invalid reference encoding")
	}
	var ref AgentSessionRef
	dec := json.NewDecoder(bytes.NewReader(payload))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&ref); err != nil {
		return AgentSessionRef{}, errors.New("invalid reference payload")
	}
	var trailing any
	if !errors.Is(dec.Decode(&trailing), io.EOF) {
		return AgentSessionRef{}, errors.New("trailing data in reference")
	}
	if ref.Version != 1 || !ref.Authority.Valid() {
		return AgentSessionRef{}, errors.New("invalid reference version or authority")
	}
	if ref.AgentKind != "" && !ValidAgentKind(ref.AgentKind) {
		return AgentSessionRef{}, errors.New("invalid reference agent kind")
	}
	if ref.AgentID != "" && !ValidAgentID(ref.AgentID) {
		return AgentSessionRef{}, errors.New("invalid reference agent id")
	}
	if ref.Name != "" {
		clean, ok := SanitizeAgentText(ref.Name, 128)
		if !ok || clean != ref.Name {
			return AgentSessionRef{}, errors.New("invalid reference session name")
		}
	}
	return ref, nil
}
