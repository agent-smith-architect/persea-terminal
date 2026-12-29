package config

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"persea-terminal/internal/proto"
)

var labelRE = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$`)
var imageStagingPathRE = regexp.MustCompile(`^(?:/[A-Za-z0-9][A-Za-z0-9_.-]{0,63})+$`)

// MaxConfigBytes bounds front-door and broker configuration reads before decode.
const MaxConfigBytes = 1 << 20

type TmuxServer struct {
	Label      string `json:"label"`
	SocketName string `json:"socket_name,omitempty"`
	SocketPath string `json:"socket_path,omitempty"`
}

// SessionNameRE is the baseline session-name grammar. An operator's
// name_pattern may only narrow this, never widen it: the name reaches tmux as a
// command argument, and `.` and `:` are tmux target-syntax separators, so they
// are excluded here regardless of what a manifest asks for.
var SessionNameRE = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)

// DefaultSessionNamePattern is applied when a realm enables creation without
// stating its own grammar.
const DefaultSessionNamePattern = `^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$`

// SessionCreate opts a realm in to creating new tmux sessions. Absent means
// disabled, so an existing deployment keeps the attach-only invariant.
//
// The browser supplies a name and nothing else. StartDirectory and the geometry
// come from this file only: accepting a command or working directory over HTTP
// would turn the front door into a remote execution service.
const (
	DefaultEphemeralMaxSessions        = 12
	MaxEphemeralMaxSessions            = 32
	DefaultEphemeralDetachedTTLSeconds = 0
	MinEphemeralDetachedTTLSeconds     = 10
	MaxEphemeralDetachedTTLSeconds     = 86400
)

type SessionCreate struct {
	Enabled                     bool     `json:"enabled"`
	Servers                     []string `json:"servers,omitempty"`
	NamePattern                 string   `json:"name_pattern,omitempty"`
	MaxSessions                 int      `json:"max_sessions,omitempty"`
	StartDirectory              string   `json:"start_directory,omitempty"`
	Columns                     int      `json:"columns,omitempty"`
	Rows                        int      `json:"rows,omitempty"`
	// EphemeralEnabled explicitly opts this realm in to broker-owned ephemeral
	// quick shells (creation, server-side source directory inheritance, and
	// fenced teardown of @persea_ephemeral=1 sessions). Default false so upgrades
	// never widen policy automatically.
	EphemeralEnabled            bool     `json:"ephemeral_enabled,omitempty"`
	EphemeralMaxSessions        int      `json:"ephemeral_max_sessions,omitempty"`
	EphemeralDetachedTTLSeconds int      `json:"ephemeral_detached_ttl_seconds,omitempty"`

	pattern *regexp.Regexp
	// configured is the realm's full set of server labels, captured at load time.
	// Without it an empty Servers list ("every configured server") would make
	// AllowsServer answer true for a label that does not exist — a method that
	// does not mean what its name says is a trap for the next caller.
	configured map[string]bool
}

// UnifiedTerminalDev enables one exact, development-only journal-backed target.
// It is intentionally a closed single-target allowlist rather than a general
// engine policy.
type UnifiedTerminalDev struct {
	Enabled bool   `json:"enabled"`
	Server  string `json:"server"`
	Session string `json:"session"`
	// ObserverSession is deprecated: it was the anchor session the single
	// global control observer attached to. Per-session observer units observe
	// exactly the session they create, so nothing attaches to this anchor
	// anymore. The field stays accepted and validated so deployed configs keep
	// loading unchanged.
	ObserverSession string `json:"observer_session"`
	RuntimeDir      string `json:"runtime_dir"`
	// AdoptionSlots overrides the journal's complete-pane slot cap for this
	// realm. Zero keeps the nine-slot journal default: eight ordinary sources
	// and one transactional successor. Births, adoptions and retained journals
	// share the ledger; retirement releases a slot only after actual cleanup.
	AdoptionSlots int `json:"adoption_slots,omitempty"`
}

// AllowsServer reports whether this realm may create sessions on a server
// label. An empty Servers list means every configured server, never an
// unconfigured one.
func (s *SessionCreate) AllowsServer(label string) bool {
	if s == nil || !s.Enabled || !s.configured[label] {
		return false
	}
	if len(s.Servers) == 0 {
		return true
	}
	for _, allowed := range s.Servers {
		if allowed == label {
			return true
		}
	}
	return false
}

// AllowsName applies the baseline grammar first, then the realm's own pattern.
func (s *SessionCreate) AllowsName(name string) bool {
	if s == nil || !s.Enabled || !SessionNameRE.MatchString(name) {
		return false
	}
	return s.pattern != nil && s.pattern.MatchString(name)
}

// AllowsEphemeralServer reports whether this realm explicitly opted in to
// broker-owned ephemeral quick shells on a configured server label.
func (s *SessionCreate) AllowsEphemeralServer(label string) bool {
	return s != nil && s.EphemeralEnabled && s.AllowsServer(label)
}

// EffectiveEphemeralMaxSessions returns the per-server cap for broker-owned
// ephemeral shells (defaulting to DefaultEphemeralMaxSessions).
func (s *SessionCreate) EffectiveEphemeralMaxSessions() int {
	if s == nil || s.EphemeralMaxSessions <= 0 {
		return DefaultEphemeralMaxSessions
	}
	return s.EphemeralMaxSessions
}

// EffectiveEphemeralDetachedTTL returns how long a detached ephemeral shell
// survives with zero active attachments before the broker reaps it.
// Zero (the default) disables automatic detached reaping so ephemeral shells
// persist until explicitly scrapped, exited, or promoted.
func (s *SessionCreate) EffectiveEphemeralDetachedTTL() time.Duration {
	if s == nil || s.EphemeralDetachedTTLSeconds <= 0 {
		return time.Duration(DefaultEphemeralDetachedTTLSeconds) * time.Second
	}
	return time.Duration(s.EphemeralDetachedTTLSeconds) * time.Second
}

const (
	DefaultFileBrowserMaxPreviewBytes  int64 = 2 << 20
	MaxFileBrowserPreviewBytes         int64 = 16 << 20
	DefaultFileBrowserMaxDownloadBytes int64 = 100 << 20
	MaxFileBrowserDownloadBytes        int64 = 512 << 20
	DefaultFileBrowserMaxEntries       int   = 2000
	MaxFileBrowserEntries              int   = 10000
)

var forbiddenFileBrowserRoots = []string{"/proc", "/sys", "/dev"}

// FileBrowserRoot names one read-only filesystem root exposed by a realm broker.
type FileBrowserRoot struct {
	Label string `json:"label"`
	Path  string `json:"path"`
}

// FileBrowser opts a realm broker into read-only, root-confined file preview,
// directory listing, and download RPCs using its own Unix UID. Absent means
// disabled so existing realms keep zero filesystem browsing exposure.
type FileBrowser struct {
	Enabled          bool              `json:"enabled"`
	Roots            []FileBrowserRoot `json:"roots,omitempty"`
	MaxPreviewBytes  int64             `json:"max_preview_bytes,omitempty"`
	MaxDownloadBytes int64             `json:"max_download_bytes,omitempty"`
	MaxEntries       int               `json:"max_entries,omitempty"`
	// MagikaBin optionally points at a trusted, non-group/other-writable
	// Google Magika CLI executable used only as a bounded stdin fallback for
	// unknown extensionless text previews. Absent disables Magika completely.
	MagikaBin string `json:"magika_bin,omitempty"`
	// Reviews opts this realm into durable broker-owned out-of-tree review
	// storage (paired with Broker.ReviewDir outside all file_browser.roots).
	Reviews bool `json:"reviews,omitempty"`
}

type Broker struct {
	Realm              string              `json:"realm"`
	FrontUID           uint32              `json:"front_uid"`
	Servers            []TmuxServer        `json:"servers"`
	SessionCreate      *SessionCreate      `json:"session_create,omitempty"`
	UnifiedTerminalDev *UnifiedTerminalDev `json:"unified_terminal_dev,omitempty"`
	FileBrowser        *FileBrowser        `json:"file_browser,omitempty"`
	// ImageStagingRoot overrides DefaultImageStagingRoot for this host; empty
	// means the default. Loading normalizes it, so validated configs always
	// carry the effective root.
	ImageStagingRoot   string `json:"image_staging_root,omitempty"`
	ImageStagingDir    string `json:"image_staging_dir,omitempty"`
	// ReviewRoot overrides DefaultReviewRoot for this host; empty means default.
	// ReviewDir is the broker-owned 0700 directory for durable file reviews.
	ReviewRoot string `json:"review_root,omitempty"`
	ReviewDir  string `json:"review_dir,omitempty"`
	// NotesRoot overrides DefaultNotesRoot for this host; empty means default.
	// NotesDir is the broker-owned exact-0700 directory for durable Markdown notes,
	// decoupled from file_browser and reviews.
	NotesRoot          string `json:"notes_root,omitempty"`
	NotesDir           string `json:"notes_dir,omitempty"`
	FrontUIDConfigured bool   `json:"-"`
}
type Realm struct {
	Name                string `json:"name"`
	DisplayName         string `json:"display_name,omitempty"`
	Socket              string `json:"socket"`
	BrokerUID           uint32 `json:"broker_uid"`
	FileBrowser         bool   `json:"file_browser,omitempty"`
	Reviews             bool   `json:"reviews,omitempty"`
	Notes               bool   `json:"notes,omitempty"`
	BrokerUIDConfigured bool   `json:"-"`
}
type Ingress struct {
	SocketPath    string `json:"socket_path"`
	PeerUID       uint32 `json:"peer_uid"`
	CanonicalHost string `json:"canonical_host"`
	OperatorLogin string `json:"operator_login"`
	// HermeticTLS declares that the disposable loopback adapter in front of a
	// hermetic ingress terminates TLS, so the external origin is https and the
	// forwarded proto must be https. It exists because WebKit refuses Secure
	// cookies on any http origin, loopback included, and the CSRF cookie is
	// unconditionally Secure. Validation rejects it on anything that is not a
	// hermetic ingress, so production can never carry it.
	HermeticTLS       bool `json:"hermetic_tls,omitempty"`
	MaxConnections    int  `json:"max_connections"`
	PeerUIDConfigured bool `json:"-"`
}

func (i *Ingress) UnmarshalJSON(data []byte) error {
	type wire struct {
		SocketPath     string  `json:"socket_path"`
		PeerUID        *uint32 `json:"peer_uid"`
		CanonicalHost  string  `json:"canonical_host"`
		OperatorLogin  string  `json:"operator_login"`
		HermeticTLS    bool    `json:"hermetic_tls"`
		MaxConnections int     `json:"max_connections"`
	}
	var v wire
	if err := strictObject(data, &v); err != nil {
		return err
	}
	i.SocketPath, i.CanonicalHost, i.OperatorLogin, i.MaxConnections = v.SocketPath, v.CanonicalHost, v.OperatorLogin, v.MaxConnections
	i.HermeticTLS = v.HermeticTLS
	if v.PeerUID != nil {
		i.PeerUID, i.PeerUIDConfigured = *v.PeerUID, true
	}
	return nil
}

// AgentAPI opts a front door in to an additional local AF_UNIX HTTP listener
// serving /api/agent/v1/... to local processes whose kernel SO_PEERCRED UID is
// in AllowedUIDs. Absent or disabled leaves only the Tailscale ingress active.
type AgentAPI struct {
	Enabled        bool     `json:"enabled"`
	SocketPath     string   `json:"socket_path,omitempty"`
	AllowedUIDs    []uint32 `json:"allowed_uids,omitempty"`
	MaxConnections int      `json:"max_connections,omitempty"`
}

// DefaultAgentSocketPath is the default local AF_UNIX socket path for AgentAPI
// when rendered from a host manifest. It lives in its own directory outside the
// front's exact-0700 state and ingress runtime directories.
const DefaultAgentSocketPath = "/var/lib/persea-terminal-agent/agent.sock"

type Front struct {
	SpeechToText   *SpeechToText `json:"speech_to_text,omitempty"`
	Ingress        Ingress   `json:"ingress"`
	AgentAPI       *AgentAPI `json:"agent_api,omitempty"`
	Realms         []Realm   `json:"realms"`
	AliasStorePath string  `json:"alias_store_path"`
	// PreferencesStorePath holds per-operator preferences (theme, font size,
	// default session). Optional: an absent path leaves the store unconfigured
	// and the routes answer defaults / 503 honestly. When present it is
	// validated like alias_store_path; the deployment generator always emits
	// it beside the alias store inside the front's 0700 state directory.
	PreferencesStorePath string `json:"preferences_store_path,omitempty"`
	// SnippetStorePath holds the global snippets/clips store (secret-bearing
	// terminal text). Same optionality and validation as the preferences
	// store; same generated home beside the alias store.
	SnippetStorePath string `json:"snippet_store_path,omitempty"`
	// WorkspaceStorePath holds authority-free named workspace records. It is
	// optional for old/dev configs and, when configured, must be a distinct
	// clean absolute path beside the other front-owned stores.
	WorkspaceStorePath string `json:"workspace_store_path,omitempty"`
	// KeyboardPreferencesStorePath is separate so rollback leaves older closed
	// preference schemas readable. Optional for existing/dev configurations.
	KeyboardPreferencesStorePath string `json:"keyboard_preferences_store_path,omitempty"`
	// ComposerRetentionDays opts in to keeping Composer drafts and recent prompts
	// on the server, as plain text, for this many days (1..90) in
	// ComposerStatePath. Zero, the default, keeps them in the browser only, and
	// the front door removes a file that an earlier setting left.
	ComposerRetentionDays int `json:"composer_retention_days,omitempty"`

	DiagnosticTraceDir string `json:"diagnostic_trace_dir,omitempty"`
	// ImageStagingRoot overrides DefaultImageStagingRoot for this host; empty
	// means the default. Loading normalizes it. The front never opens the
	// root — it only confines broker-returned staged paths against it.
	ImageStagingRoot    string `json:"image_staging_root,omitempty"`
	// ReviewRoot overrides DefaultReviewRoot for this host; the front never
	// writes to it — brokers own per-realm review stores under it.
	ReviewRoot string `json:"review_root,omitempty"`
	// NotesRoot overrides DefaultNotesRoot for this host; the front never
	// writes to it — it confines broker-returned note paths against it.
	NotesRoot           string `json:"notes_root,omitempty"`
	ImageUploadMaxBytes int    `json:"image_upload_max_bytes,omitempty"`
	// FileUploadMaxBytes optionally raises or caps POST /api/session-files
	// independently of image_upload_max_bytes (up to proto.MaxFile). Zero
	// inherits image_upload_max_bytes when staging is enabled.
	FileUploadMaxBytes int `json:"file_upload_max_bytes,omitempty"`
	// FilePreviewURL optionally enables clickable terminal file links (file://
	// and absolute Unix paths) by pointing the browser at an external HTTPS
	// file preview endpoint (query parameters path, line, end_line, col).
	// Absent leaves file links disabled.
	FilePreviewURL string `json:"file_preview_url,omitempty"`
	// UsageGaugeDir optionally points at a read-only directory containing
	// per-provider `<id>_current.json` usage snapshots served by GET /api/usage.
	// Absent leaves the usage gauge completely disabled.
	UsageGaugeDir    string `json:"usage_gauge_dir,omitempty"`
	HandleTTLSeconds int    `json:"handle_ttl_seconds,omitempty"`
	HandleCapacity   int    `json:"handle_capacity,omitempty"`
}

func (c Broker) HasFrontUID() bool { return c.FrontUIDConfigured }
func (r Realm) HasBrokerUID() bool { return r.BrokerUIDConfigured }
func (r Realm) DisplayLabel() string {
	if r.DisplayName != "" {
		return r.DisplayName
	}
	return r.Name
}

func validDisplayName(value string) bool {
	if value == "" {
		return true
	}
	if len(value) > 128 || !utf8.ValidString(value) || strings.TrimSpace(value) != value {
		return false
	}
	for _, r := range value {
		if unicode.IsControl(r) || unicode.In(r, unicode.Cf) {
			return false
		}
	}
	return true
}

func rejectDuplicateKeys(data []byte) error {
	dec := json.NewDecoder(bytes.NewReader(data))
	var consume func() error
	consume = func() error {
		tok, err := dec.Token()
		if err != nil {
			return err
		}
		delim, ok := tok.(json.Delim)
		if !ok {
			return nil
		}
		switch delim {
		case '{':
			seen := make([]string, 0)
			for dec.More() {
				keyToken, err := dec.Token()
				if err != nil {
					return err
				}
				key, ok := keyToken.(string)
				if !ok {
					return fmt.Errorf("object key is not a string")
				}
				for _, prior := range seen {
					if strings.EqualFold(prior, key) {
						return fmt.Errorf("duplicate object key %q", key)
					}
				}
				seen = append(seen, key)
				if err := consume(); err != nil {
					return err
				}
			}
		case '[':
			for dec.More() {
				if err := consume(); err != nil {
					return err
				}
			}
		default:
			return fmt.Errorf("unexpected JSON delimiter %q", delim)
		}
		_, err = dec.Token()
		return err
	}
	if err := consume(); err != nil {
		return err
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		if err == nil {
			return fmt.Errorf("trailing object data")
		}
		return err
	}
	return nil
}

func strictObject(data []byte, dst any) error {
	if err := rejectDuplicateKeys(data); err != nil {
		return err
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		return err
	}
	if err := dec.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		return fmt.Errorf("trailing object data")
	}
	return nil
}

func (c *Broker) UnmarshalJSON(data []byte) error {
	type wire struct {
		Realm              string              `json:"realm"`
		FrontUID           *uint32             `json:"front_uid"`
		Servers            []TmuxServer        `json:"servers"`
		SessionCreate      *SessionCreate      `json:"session_create"`
		UnifiedTerminalDev *UnifiedTerminalDev `json:"unified_terminal_dev"`
		FileBrowser        *FileBrowser        `json:"file_browser"`
		ImageStagingRoot   string              `json:"image_staging_root"`
		ImageStagingDir    string              `json:"image_staging_dir"`
		ReviewRoot         string              `json:"review_root"`
		ReviewDir          string              `json:"review_dir"`
		NotesRoot          string              `json:"notes_root"`
		NotesDir           string              `json:"notes_dir"`
	}
	var v wire
	if err := strictObject(data, &v); err != nil {
		return err
	}
	c.Realm, c.Servers, c.SessionCreate, c.UnifiedTerminalDev, c.FileBrowser, c.ImageStagingRoot, c.ImageStagingDir, c.ReviewRoot, c.ReviewDir, c.NotesRoot, c.NotesDir = v.Realm, v.Servers, v.SessionCreate, v.UnifiedTerminalDev, v.FileBrowser, v.ImageStagingRoot, v.ImageStagingDir, v.ReviewRoot, v.ReviewDir, v.NotesRoot, v.NotesDir
	if v.FrontUID != nil {
		c.FrontUID, c.FrontUIDConfigured = *v.FrontUID, true
	}
	return nil
}

func (r *Realm) UnmarshalJSON(data []byte) error {
	type wire struct {
		Name        string  `json:"name"`
		DisplayName string  `json:"display_name,omitempty"`
		Socket      string  `json:"socket"`
		BrokerUID   *uint32 `json:"broker_uid"`
		FileBrowser bool    `json:"file_browser"`
		Reviews     bool    `json:"reviews"`
		Notes       bool    `json:"notes"`
	}
	var v wire
	if err := strictObject(data, &v); err != nil {
		return err
	}
	r.Name, r.DisplayName, r.Socket, r.FileBrowser, r.Reviews, r.Notes = v.Name, v.DisplayName, v.Socket, v.FileBrowser, v.Reviews, v.Notes
	if v.BrokerUID != nil {
		r.BrokerUID, r.BrokerUIDConfigured = *v.BrokerUID, true
	}
	return nil
}

func load(path string, dst any) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, MaxConfigBytes+1))
	if err != nil {
		return err
	}
	if len(b) > MaxConfigBytes {
		return fmt.Errorf("config exceeds %d bytes", MaxConfigBytes)
	}
	if err := rejectDuplicateKeys(b); err != nil {
		return fmt.Errorf("invalid config: %w", err)
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		return fmt.Errorf("invalid config: %w", err)
	}
	var trailing any
	if err := dec.Decode(&trailing); !errors.Is(err, io.EOF) {
		if err == nil {
			return fmt.Errorf("invalid trailing config data")
		}
		return fmt.Errorf("invalid trailing config data: %w", err)
	}
	return nil
}

func LoadBroker(path string) (Broker, error) {
	var c Broker
	if err := load(path, &c); err != nil {
		return c, err
	}
	if !labelRE.MatchString(c.Realm) || len(c.Servers) == 0 || len(c.Servers) > 64 {
		return c, fmt.Errorf("invalid realm or server count")
	}
	if !c.FrontUIDConfigured {
		return c, fmt.Errorf("front_uid is required")
	}
	if c.ImageStagingRoot == "" {
		c.ImageStagingRoot = DefaultImageStagingRoot
	} else if !validImageStagingRoot(c.ImageStagingRoot) {
		return c, fmt.Errorf("image_staging_root must be a clean absolute path outside %s", strings.Join(forbiddenImageStagingParents, ", "))
	}
	if c.ImageStagingDir != "" && !imageStagingPath(c.Realm, c.ImageStagingRoot, c.ImageStagingDir) {
		return c, fmt.Errorf("image_staging_dir must be a clean absolute path within the realm staging root")
	}
	if c.ReviewRoot == "" {
		c.ReviewRoot = DefaultReviewRoot
	} else if !validImageStagingRoot(c.ReviewRoot) {
		return c, fmt.Errorf("review_root must be a clean absolute path outside %s", strings.Join(forbiddenImageStagingParents, ", "))
	}
	if pathOverlaps(c.ReviewRoot, c.ImageStagingRoot) {
		return c, fmt.Errorf("review_root must not overlap image_staging_root")
	}
	if c.ReviewDir != "" {
		if !imageStagingPath(c.Realm, c.ReviewRoot, c.ReviewDir) {
			return c, fmt.Errorf("review_dir must be a clean absolute path within the realm review root")
		}
		if c.FileBrowser == nil || !c.FileBrowser.Enabled || !c.FileBrowser.Reviews {
			return c, fmt.Errorf("review_dir requires enabled file_browser with reviews=true")
		}
	}
	notesRootExplicit := c.NotesRoot != ""
	if c.NotesRoot == "" {
		c.NotesRoot = DefaultNotesRoot
	} else if !validImageStagingRoot(c.NotesRoot) {
		return c, fmt.Errorf("notes_root must be a clean absolute path outside %s", strings.Join(forbiddenImageStagingParents, ", "))
	}
	if notesRootExplicit && c.NotesDir == "" {
		return c, fmt.Errorf("notes_root requires notes_dir")
	}
	if pathOverlaps(c.NotesRoot, c.ImageStagingRoot) {
		return c, fmt.Errorf("notes_root must not overlap image_staging_root")
	}
	if pathOverlaps(c.NotesRoot, c.ReviewRoot) {
		return c, fmt.Errorf("notes_root must not overlap review_root")
	}
	if pathOverlaps(c.NotesRoot, DiagnosticTraceRoot) {
		return c, fmt.Errorf("notes_root must not overlap diagnostic trace root")
	}
	if c.NotesDir != "" && !exactRealmSubdir(c.Realm, c.NotesRoot, c.NotesDir) {
		return c, fmt.Errorf("notes_dir must equal <notes_root>/<realm>")
	}
	seen := map[string]bool{}
	for _, s := range c.Servers {
		if !labelRE.MatchString(s.Label) || seen[s.Label] || ((s.SocketName == "") == (s.SocketPath == "")) {
			return c, fmt.Errorf("invalid or duplicate server %q", s.Label)
		}
		if s.SocketName != "" && !labelRE.MatchString(s.SocketName) {
			return c, fmt.Errorf("invalid socket name")
		}
		if s.SocketPath != "" && (!filepath.IsAbs(s.SocketPath) || filepath.Clean(s.SocketPath) != s.SocketPath) {
			return c, fmt.Errorf("socket_path must be clean and absolute")
		}
		seen[s.Label] = true
	}
	if err := validateSessionCreate(c.SessionCreate, seen); err != nil {
		return c, err
	}
	if err := validateUnifiedTerminalDev(c.UnifiedTerminalDev, c.SessionCreate, seen); err != nil {
		return c, err
	}
	if err := validateFileBrowser(c.FileBrowser); err != nil {
		return c, err
	}
	if c.FileBrowser != nil && c.FileBrowser.Reviews {
		if c.ReviewDir == "" {
			return c, fmt.Errorf("file_browser.reviews requires review_dir")
		}
		if err := validateDirOutsideRoots("review_dir", c.ReviewDir, c.FileBrowser.Roots); err != nil {
			return c, err
		}
	}
	if c.NotesDir != "" && c.FileBrowser != nil && len(c.FileBrowser.Roots) > 0 {
		if err := validateDirOutsideRoots("notes_root", c.NotesRoot, c.FileBrowser.Roots); err != nil {
			return c, err
		}
		if err := validateDirOutsideRoots("notes_dir", c.NotesDir, c.FileBrowser.Roots); err != nil {
			return c, err
		}
	}
	if c.NotesDir != "" && c.UnifiedTerminalDev != nil && c.UnifiedTerminalDev.RuntimeDir != "" {
		if pathOverlaps(c.NotesDir, c.UnifiedTerminalDev.RuntimeDir) || pathOverlaps(c.NotesRoot, c.UnifiedTerminalDev.RuntimeDir) {
			return c, fmt.Errorf("notes_dir must not overlap unified_terminal_dev.runtime_dir")
		}
	}
	return c, nil
}

func validateDirOutsideRoots(label, dir string, roots []FileBrowserRoot) error {
	resolvedDir, _ := filepath.EvalSymlinks(dir)
	for _, root := range roots {
		if pathOverlaps(dir, root.Path) {
			return fmt.Errorf("%s %q must not overlap file_browser root %q", label, dir, root.Path)
		}
		resolvedRoot, _ := filepath.EvalSymlinks(root.Path)
		if resolvedRoot != "" && pathOverlaps(dir, resolvedRoot) {
			return fmt.Errorf("%s %q must not overlap resolved file_browser root %q", label, dir, resolvedRoot)
		}
		if resolvedDir != "" {
			if pathOverlaps(resolvedDir, root.Path) {
				return fmt.Errorf("resolved %s %q must not overlap file_browser root %q", label, resolvedDir, root.Path)
			}
			if resolvedRoot != "" && pathOverlaps(resolvedDir, resolvedRoot) {
				return fmt.Errorf("resolved %s %q must not overlap resolved file_browser root %q", label, resolvedDir, resolvedRoot)
			}
		}
	}
	return nil
}

func validFileBrowserRootPath(path string) bool {
	if path == "" || path == "/" || len(path) > 512 || !utf8.ValidString(path) {
		return false
	}
	for _, r := range path {
		if r < 0x20 || r == 0x7f {
			return false
		}
	}
	if !filepath.IsAbs(path) || filepath.Clean(path) != path {
		return false
	}
	for _, forbidden := range forbiddenFileBrowserRoots {
		if path == forbidden || strings.HasPrefix(path, forbidden+"/") {
			return false
		}
	}
	return true
}

func validateFileBrowser(fb *FileBrowser) error {
	if fb == nil {
		return nil
	}
	if !fb.Enabled {
		if len(fb.Roots) > 0 || fb.MaxPreviewBytes != 0 || fb.MaxDownloadBytes != 0 || fb.MaxEntries != 0 || fb.MagikaBin != "" || fb.Reviews {
			return fmt.Errorf("disabled file_browser must not carry roots or limits")
		}
		return nil
	}
	if len(fb.Roots) == 0 || len(fb.Roots) > 16 {
		return fmt.Errorf("file_browser.roots must contain 1 to 16 entries")
	}
	seenLabels := map[string]bool{}
	seenPaths := map[string]bool{}
	for _, root := range fb.Roots {
		if !labelRE.MatchString(root.Label) || seenLabels[root.Label] {
			return fmt.Errorf("invalid or duplicate file_browser root label %q", root.Label)
		}
		if !validFileBrowserRootPath(root.Path) || seenPaths[root.Path] {
			return fmt.Errorf("invalid or duplicate file_browser root path %q", root.Path)
		}
		seenLabels[root.Label] = true
		seenPaths[root.Path] = true
	}
	if fb.MaxPreviewBytes == 0 {
		fb.MaxPreviewBytes = DefaultFileBrowserMaxPreviewBytes
	}
	if fb.MaxPreviewBytes < 1024 || fb.MaxPreviewBytes > MaxFileBrowserPreviewBytes {
		return fmt.Errorf("file_browser.max_preview_bytes must be between 1024 and %d", MaxFileBrowserPreviewBytes)
	}
	if fb.MaxDownloadBytes == 0 {
		fb.MaxDownloadBytes = DefaultFileBrowserMaxDownloadBytes
	}
	if fb.MaxDownloadBytes < 1024 || fb.MaxDownloadBytes > MaxFileBrowserDownloadBytes {
		return fmt.Errorf("file_browser.max_download_bytes must be between 1024 and %d", MaxFileBrowserDownloadBytes)
	}
	if fb.MaxEntries == 0 {
		fb.MaxEntries = DefaultFileBrowserMaxEntries
	}
	if fb.MaxEntries < 1 || fb.MaxEntries > MaxFileBrowserEntries {
		return fmt.Errorf("file_browser.max_entries must be between 1 and %d", MaxFileBrowserEntries)
	}
	if fb.MagikaBin != "" {
		if !validTrustedExecutablePath(fb.MagikaBin) {
			return fmt.Errorf("file_browser.magika_bin must be a clean absolute path outside /tmp")
		}
	}
	return nil
}

func validTrustedExecutablePath(p string) bool {
	if p == "" || p == "/" || len(p) > 512 || !utf8.ValidString(p) {
		return false
	}
	for _, r := range p {
		if r < 0x20 || r == 0x7f {
			return false
		}
	}
	if !filepath.IsAbs(p) || filepath.Clean(p) != p {
		return false
	}
	if p == "/tmp" || strings.HasPrefix(p, "/tmp/") {
		return false
	}
	return true
}

func validateUnifiedTerminalDev(dev *UnifiedTerminalDev, create *SessionCreate, servers map[string]bool) error {
	if dev == nil {
		return nil
	}
	if !dev.Enabled {
		if dev.Server != "" || dev.Session != "" || dev.ObserverSession != "" || dev.RuntimeDir != "" || dev.AdoptionSlots != 0 {
			return fmt.Errorf("disabled unified_terminal_dev must not carry authority")
		}
		return nil
	}
	if dev.AdoptionSlots < 0 || dev.AdoptionSlots > 4096 {
		return fmt.Errorf("unified_terminal_dev.adoption_slots is out of bounds")
	}
	if !servers[dev.Server] || create == nil || !create.AllowsServer(dev.Server) || !create.AllowsName(dev.Session) {
		return fmt.Errorf("unified_terminal_dev target is outside session_create policy")
	}
	if !SessionNameRE.MatchString(dev.ObserverSession) || dev.ObserverSession == dev.Session {
		return fmt.Errorf("unified_terminal_dev observer_session is invalid")
	}
	if !filepath.IsAbs(dev.RuntimeDir) || filepath.Clean(dev.RuntimeDir) != dev.RuntimeDir {
		return fmt.Errorf("unified_terminal_dev.runtime_dir must be clean and absolute")
	}
	return nil
}

func validateSessionCreate(s *SessionCreate, servers map[string]bool) error {
	if s == nil {
		return nil
	}
	if !s.Enabled {
		// A disabled block must still be well formed, but nothing is derived from
		// it; leaving the compiled pattern nil keeps AllowsName closed.
		if s.EphemeralEnabled || s.EphemeralMaxSessions != 0 || s.EphemeralDetachedTTLSeconds != 0 {
			return fmt.Errorf("disabled session_create must not enable ephemeral shells or set ephemeral limits")
		}
		return nil
	}
	s.configured = servers
	labels := map[string]bool{}
	for _, label := range s.Servers {
		if !servers[label] || labels[label] {
			return fmt.Errorf("session_create.servers references unknown or duplicate server %q", label)
		}
		labels[label] = true
	}
	if s.NamePattern == "" {
		s.NamePattern = DefaultSessionNamePattern
	}
	if !strings.HasPrefix(s.NamePattern, "^") || !strings.HasSuffix(s.NamePattern, "$") {
		return fmt.Errorf("session_create.name_pattern must be anchored with ^ and $")
	}
	pattern, err := regexp.Compile(s.NamePattern)
	if err != nil {
		return fmt.Errorf("invalid session_create.name_pattern: %w", err)
	}
	s.pattern = pattern
	if s.MaxSessions == 0 {
		s.MaxSessions = 20
	}
	if s.MaxSessions < 1 || s.MaxSessions > 256 {
		return fmt.Errorf("invalid session_create.max_sessions")
	}
	if s.StartDirectory != "" {
		if !utf8.ValidString(s.StartDirectory) || !filepath.IsAbs(s.StartDirectory) || filepath.Clean(s.StartDirectory) != s.StartDirectory {
			return fmt.Errorf("session_create.start_directory must be a clean absolute path")
		}
		for _, r := range s.StartDirectory {
			if r < 0x20 || r == 0x7f {
				return fmt.Errorf("session_create.start_directory must not contain control characters")
			}
		}
	}
	if s.Columns < 0 || s.Columns > 1000 || s.Rows < 0 || s.Rows > 1000 {
		return fmt.Errorf("invalid session_create geometry")
	}
	if (s.Columns == 0) != (s.Rows == 0) {
		return fmt.Errorf("session_create columns and rows must be set together")
	}
	if !s.EphemeralEnabled {
		if s.EphemeralMaxSessions != 0 || s.EphemeralDetachedTTLSeconds != 0 {
			return fmt.Errorf("session_create ephemeral limits require ephemeral_enabled: true")
		}
	} else {
		if s.EphemeralMaxSessions < 0 || s.EphemeralMaxSessions > MaxEphemeralMaxSessions {
			return fmt.Errorf("invalid session_create.ephemeral_max_sessions")
		}
		if s.EphemeralDetachedTTLSeconds != 0 && (s.EphemeralDetachedTTLSeconds < MinEphemeralDetachedTTLSeconds || s.EphemeralDetachedTTLSeconds > MaxEphemeralDetachedTTLSeconds) {
			return fmt.Errorf("invalid session_create.ephemeral_detached_ttl_seconds")
		}
	}
	return nil
}

// validateOptionalStorePath accepts an absent store path and otherwise
// requires a clean absolute path distinct from every other store file, so two
// stores can never share (and clobber) one file.
func validateOptionalStorePath(field, value string, others ...string) error {
	if value == "" {
		return nil
	}
	if !filepath.IsAbs(value) || filepath.Clean(value) != value {
		return fmt.Errorf("%s must be a clean absolute path", field)
	}
	for _, other := range others {
		if other != "" && other == value {
			return fmt.Errorf("%s must not reuse another store path", field)
		}
	}
	return nil
}

// MaxComposerRetentionDays bounds composer_retention_days.
const MaxComposerRetentionDays = 90

// ComposerStatePath is where the front door keeps Composer drafts and recent
// prompts: beside the preferences store. Empty when that is not configured.
func (c Front) ComposerStatePath() string {
	if c.PreferencesStorePath == "" {
		return ""
	}
	return filepath.Join(filepath.Dir(c.PreferencesStorePath), "composer-state.json")
}

// validateComposerState refuses a store at the derived path even when the
// feature is off: the front door then removes that file at start.
func validateComposerState(c Front) error {
	if c.ComposerRetentionDays < 0 || c.ComposerRetentionDays > MaxComposerRetentionDays {
		return fmt.Errorf("composer_retention_days must be between 0 and %d", MaxComposerRetentionDays)
	}
	if c.ComposerRetentionDays > 0 && c.PreferencesStorePath == "" {
		return fmt.Errorf("composer_retention_days requires preferences_store_path")
	}
	derived := c.ComposerStatePath()
	for _, store := range [][2]string{
		{"alias_store_path", c.AliasStorePath},
		{"preferences_store_path", c.PreferencesStorePath},
		{"snippet_store_path", c.SnippetStorePath},
		{"workspace_store_path", c.WorkspaceStorePath},
		{"keyboard_preferences_store_path", c.KeyboardPreferencesStorePath},
	} {
		if derived != "" && store[1] == derived {
			return fmt.Errorf("%s must not be %s, which holds Composer state", store[0], derived)
		}
	}
	return nil
}

func LoadFront(path string) (Front, error) {
	var c Front
	if err := load(path, &c); err != nil {
		return c, err
	}
	if len(c.Realms) == 0 || len(c.Realms) > 64 {
		return c, fmt.Errorf("invalid realm count")
	}
	if err := validateIngress(c.Ingress); err != nil {
		return c, err
	}
	if err := validateAgentAPI(c.AgentAPI, c.Ingress, uint32(os.Geteuid())); err != nil {
		return c, err
	}
	if c.SpeechToText != nil {
		if err := c.SpeechToText.Validate(c); err != nil {
			return c, err
		}
	}
	if c.AliasStorePath == "" || !filepath.IsAbs(c.AliasStorePath) || filepath.Clean(c.AliasStorePath) != c.AliasStorePath {
		return c, fmt.Errorf("alias_store_path must be a clean absolute path")
	}
	if err := validateOptionalStorePath("preferences_store_path", c.PreferencesStorePath, c.AliasStorePath); err != nil {
		return c, err
	}
	if err := validateOptionalStorePath("snippet_store_path", c.SnippetStorePath, c.AliasStorePath, c.PreferencesStorePath); err != nil {
		return c, err
	}
	if err := validateOptionalStorePath("workspace_store_path", c.WorkspaceStorePath, c.AliasStorePath, c.PreferencesStorePath, c.SnippetStorePath); err != nil {
		return c, err
	}
	if err := validateOptionalStorePath("keyboard_preferences_store_path", c.KeyboardPreferencesStorePath, c.AliasStorePath, c.PreferencesStorePath, c.SnippetStorePath, c.WorkspaceStorePath); err != nil {
		return c, err
	}
	if c.KeyboardPreferencesStorePath != "" && filepath.Dir(c.KeyboardPreferencesStorePath) != filepath.Dir(c.AliasStorePath) {
		return c, fmt.Errorf("keyboard_preferences_store_path must be a sibling of alias_store_path")
	}
	if err := validateComposerState(c); err != nil {
		return c, err
	}
	if c.DiagnosticTraceDir != "" && !diagnosticTracePath(c.DiagnosticTraceDir) {
		return c, fmt.Errorf("diagnostic_trace_dir must be a clean absolute path below %s", DiagnosticTraceRoot)
	}
	if c.ImageStagingRoot == "" {
		c.ImageStagingRoot = DefaultImageStagingRoot
	} else if !validImageStagingRoot(c.ImageStagingRoot) {
		return c, fmt.Errorf("image_staging_root must be a clean absolute path outside %s", strings.Join(forbiddenImageStagingParents, ", "))
	}
	if c.ReviewRoot == "" {
		c.ReviewRoot = DefaultReviewRoot
	} else if !validImageStagingRoot(c.ReviewRoot) {
		return c, fmt.Errorf("review_root must be a clean absolute path outside %s", strings.Join(forbiddenImageStagingParents, ", "))
	}
	if pathOverlaps(c.ReviewRoot, c.ImageStagingRoot) {
		return c, fmt.Errorf("review_root must not overlap image_staging_root")
	}
	notesRootExplicit := c.NotesRoot != ""
	if c.NotesRoot == "" {
		c.NotesRoot = DefaultNotesRoot
	} else if !validImageStagingRoot(c.NotesRoot) {
		return c, fmt.Errorf("notes_root must be a clean absolute path outside %s", strings.Join(forbiddenImageStagingParents, ", "))
	}
	if pathOverlaps(c.NotesRoot, c.ImageStagingRoot) {
		return c, fmt.Errorf("notes_root must not overlap image_staging_root")
	}
	if pathOverlaps(c.NotesRoot, c.ReviewRoot) {
		return c, fmt.Errorf("notes_root must not overlap review_root")
	}
	if pathOverlaps(c.NotesRoot, DiagnosticTraceRoot) || (c.DiagnosticTraceDir != "" && pathOverlaps(c.NotesRoot, c.DiagnosticTraceDir)) {
		return c, fmt.Errorf("notes_root must not overlap diagnostic trace dir")
	}
	if pathOverlaps(c.NotesRoot, filepath.Dir(c.AliasStorePath)) {
		return c, fmt.Errorf("notes_root must not overlap front state directory")
	}
	if c.AgentAPI != nil && c.AgentAPI.Enabled && (pathOverlaps(filepath.Dir(c.AgentAPI.SocketPath), c.ImageStagingRoot) || pathOverlaps(filepath.Dir(c.AgentAPI.SocketPath), c.ReviewRoot) || pathOverlaps(filepath.Dir(c.AgentAPI.SocketPath), c.NotesRoot)) {
		return c, fmt.Errorf("agent_api.socket_path must not overlap staging, review, or notes root")
	}
	if c.ImageUploadMaxBytes != 0 && (c.ImageUploadMaxBytes < 1<<20 || c.ImageUploadMaxBytes > proto.MaxImage) {
		return c, fmt.Errorf("image_upload_max_bytes must be zero or between %d and %d", 1<<20, proto.MaxImage)
	}
	if c.FileUploadMaxBytes != 0 {
		if c.ImageUploadMaxBytes == 0 {
			return c, fmt.Errorf("file_upload_max_bytes requires image_upload_max_bytes to be enabled")
		}
		if c.FileUploadMaxBytes < 1<<20 || c.FileUploadMaxBytes > proto.MaxFile {
			return c, fmt.Errorf("file_upload_max_bytes must be zero or between %d and %d", 1<<20, proto.MaxFile)
		}
	}
	if err := validateFilePreviewURL(c.FilePreviewURL, c.Ingress, uint32(os.Geteuid())); err != nil {
		return c, err
	}
	if c.UsageGaugeDir != "" && !validImageStagingRoot(c.UsageGaugeDir) {
		return c, fmt.Errorf("usage_gauge_dir must be a clean absolute path outside %s", strings.Join(forbiddenImageStagingParents, ", "))
	}
	if c.UsageGaugeDir != "" && pathOverlaps(c.NotesRoot, c.UsageGaugeDir) {
		return c, fmt.Errorf("notes_root must not overlap usage_gauge_dir")
	}
	seen := map[string]bool{}
	anyNotes := false
	for _, r := range c.Realms {
		if !labelRE.MatchString(r.Name) || !validDisplayName(r.DisplayName) || seen[r.Name] || !filepath.IsAbs(r.Socket) || filepath.Clean(r.Socket) != r.Socket || !r.BrokerUIDConfigured {
			return c, fmt.Errorf("invalid or duplicate realm %q", r.Name)
		}
		if r.Reviews && !r.FileBrowser {
			return c, fmt.Errorf("realm %q reviews requires file_browser", r.Name)
		}
		if r.Notes {
			anyNotes = true
		}
		seen[r.Name] = true
	}
	if notesRootExplicit && !anyNotes {
		return c, fmt.Errorf("notes_root requires at least one realm with notes=true")
	}
	if c.HandleTTLSeconds == 0 {
		c.HandleTTLSeconds = 120
	}
	if c.HandleTTLSeconds < 1 || c.HandleTTLSeconds > 3600 {
		return c, fmt.Errorf("invalid handle TTL")
	}
	if c.HandleCapacity == 0 {
		c.HandleCapacity = 4096
	}
	if c.HandleCapacity < 1 || c.HandleCapacity > 65536 {
		return c, fmt.Errorf("invalid handle capacity")
	}
	return c, nil
}

// DefaultImageStagingRoot is the default global subtree from which a broker
// derives its realm-owned image staging directory. The root is host-level
// configuration (image_staging_root, rendered from the deployment manifest's
// front.staging_root); this constant is only the value an absent key means.
// The default lives outside the front door's state directory on purpose: the
// alias store requires /var/lib/persea-terminal to keep mode exactly 0700,
// while realm brokers need traversal into the staging root, and the two
// demands cannot meet in one directory.
const DefaultImageStagingRoot = "/var/lib/persea-terminal-staging"

// DefaultReviewRoot is the default global subtree from which a broker derives
// its realm-owned durable review store directory (<root>/<realm>). It lives
// outside both the front door's exact-0700 state directory and all read-only
// file_browser roots.
const DefaultReviewRoot = "/var/lib/persea-terminal-reviews"

// DefaultNotesRoot is the default global subtree from which a broker derives
// its realm-owned durable Markdown notes directory (<root>/<realm>). It is
// completely decoupled from both image staging and file_browser reviews.
const DefaultNotesRoot = "/var/lib/persea-terminal-notes"

// forbiddenImageStagingParents are subtrees an image staging root may never
// live under (or be): the front's exact-0700 state directory, the
// world-writable ephemeral tree, and the read-only install root.
var forbiddenImageStagingParents = []string{"/var/lib/persea-terminal", "/var/lib/persea-terminal-agent", "/tmp", "/opt/persea-terminal"}

func validImageStagingRoot(root string) bool {
	if root == "" || root == "/" || len(root) > 256 || !filepath.IsAbs(root) ||
		filepath.Clean(root) != root || !imageStagingPathRE.MatchString(root) {
		return false
	}
	for _, forbidden := range forbiddenImageStagingParents {
		relative, err := filepath.Rel(forbidden, root)
		if err == nil && relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
			return false
		}
	}
	return true
}

func imageStagingPath(realm, root, candidate string) bool {
	if !labelRE.MatchString(realm) || candidate == "" || !filepath.IsAbs(candidate) ||
		filepath.Clean(candidate) != candidate || !imageStagingPathRE.MatchString(candidate) {
		return false
	}
	realmRoot := filepath.Join(root, realm)
	relative, err := filepath.Rel(realmRoot, candidate)
	return err == nil && (relative == "." ||
		(relative != "" && relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator))))
}

func exactRealmSubdir(realm, root, candidate string) bool {
	if !labelRE.MatchString(realm) || root == "" || candidate == "" ||
		!filepath.IsAbs(candidate) || filepath.Clean(candidate) != candidate || !imageStagingPathRE.MatchString(candidate) {
		return false
	}
	return candidate == filepath.Join(root, realm)
}

// DiagnosticTraceRoot is the only filesystem subtree where the temporary
// metadata-only capture endpoint may persist evidence. Keeping the boundary in
// config makes a deployment outside the analyst-owned evidence tree
// unrepresentable before any HTTP route exists.
const DiagnosticTraceRoot = "/var/lib/persea-terminal-diagnostics"

func diagnosticTracePath(path string) bool {
	if path == "" || !filepath.IsAbs(path) || filepath.Clean(path) != path {
		return false
	}
	relative, err := filepath.Rel(DiagnosticTraceRoot, path)
	return err == nil && relative != "." && relative != "" &&
		relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator))
}

// ProductionSocketPath is the only socket path a production ingress may use.
const ProductionSocketPath = "/run/persea-terminal/front.sock"

// Hermetic reports whether an ingress is the loopback test shape for a given
// effective uid. This is the single definition of that predicate: the front door
// asks the same question when choosing an external origin and a forwarded-proto
// expectation, and two implementations of one rule drift.
func Hermetic(i Ingress, effectiveUID uint32) bool {
	return effectiveUID != 0 && i.PeerUID == effectiveUID &&
		i.SocketPath != ProductionSocketPath && isLoopbackAuthority(i.CanonicalHost)
}

func pathOverlaps(a, b string) bool {
	if a == "" || b == "" {
		return false
	}
	ca, cb := filepath.Clean(a), filepath.Clean(b)
	if ca == cb {
		return true
	}
	return strings.HasPrefix(ca, cb+string(filepath.Separator)) || strings.HasPrefix(cb, ca+string(filepath.Separator))
}

func validateAgentAPI(a *AgentAPI, ingress Ingress, effectiveUID uint32) error {
	if a == nil {
		return nil
	}
	if !a.Enabled {
		if a.SocketPath != "" || len(a.AllowedUIDs) != 0 || a.MaxConnections != 0 {
			return fmt.Errorf("disabled agent_api must not carry authority")
		}
		return nil
	}
	if a.SocketPath == "" || !filepath.IsAbs(a.SocketPath) || filepath.Clean(a.SocketPath) != a.SocketPath || len(a.SocketPath) > 107 {
		return fmt.Errorf("invalid agent_api.socket_path")
	}
	if a.SocketPath == ProductionSocketPath || a.SocketPath == ingress.SocketPath {
		return fmt.Errorf("agent_api.socket_path must not reuse ingress socket")
	}
	if strings.HasPrefix(a.SocketPath, "/var/lib/persea-terminal/") || strings.HasPrefix(a.SocketPath, "/run/persea-terminal/") {
		return fmt.Errorf("agent_api.socket_path must live outside front 0700 directories")
	}
	if ingress.PeerUIDConfigured && !Hermetic(ingress, effectiveUID) && a.SocketPath != DefaultAgentSocketPath {
		return fmt.Errorf("production agent_api.socket_path must be %s", DefaultAgentSocketPath)
	}
	if len(a.AllowedUIDs) == 0 || len(a.AllowedUIDs) > 32 {
		return fmt.Errorf("agent_api.allowed_uids must contain 1 to 32 entries")
	}
	seen := make(map[uint32]bool, len(a.AllowedUIDs))
	for _, uid := range a.AllowedUIDs {
		if uid == 0 || seen[uid] {
			return fmt.Errorf("agent_api.allowed_uids must contain unique non-root UIDs")
		}
		seen[uid] = true
	}
	if a.MaxConnections == 0 {
		a.MaxConnections = 16
	}
	if a.MaxConnections < 1 || a.MaxConnections > 64 {
		return fmt.Errorf("invalid agent_api.max_connections")
	}
	return nil
}

func validateFilePreviewURL(raw string, ingress Ingress, effectiveUID uint32) error {
	if raw == "" {
		return nil
	}
	if len(raw) > 512 || strings.TrimSpace(raw) != raw {
		return fmt.Errorf("file_preview_url must be a clean URL up to 512 bytes")
	}
	for _, r := range raw {
		if unicode.IsControl(r) || unicode.IsSpace(r) || r == '\\' {
			return fmt.Errorf("file_preview_url contains invalid characters")
		}
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || u.Hostname() == "" || u.User != nil || u.Fragment != "" {
		return fmt.Errorf("file_preview_url must be an absolute URL without userinfo or fragment")
	}
	if u.Scheme == "https" {
		return nil
	}
	if u.Scheme == "http" && ingress.PeerUIDConfigured && Hermetic(ingress, effectiveUID) && isLoopbackHost(u.Hostname()) {
		return nil
	}
	return fmt.Errorf("file_preview_url must use https")
}

func isLoopbackHost(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func validateIngress(i Ingress) error {
	return validateIngressForEUID(i, uint32(os.Geteuid()))
}

func validateIngressForEUID(i Ingress, effectiveUID uint32) error {
	if !i.PeerUIDConfigured {
		return fmt.Errorf("ingress.peer_uid is required")
	}
	if i.SocketPath == "" || !filepath.IsAbs(i.SocketPath) || filepath.Clean(i.SocketPath) != i.SocketPath || len(i.SocketPath) > 107 {
		return fmt.Errorf("invalid ingress.socket_path")
	}
	if i.OperatorLogin == "" || strings.TrimSpace(i.OperatorLogin) != i.OperatorLogin || strings.ContainsAny(i.OperatorLogin, "\r\n") {
		return fmt.Errorf("invalid ingress.operator_login")
	}
	if i.MaxConnections < 1 || i.MaxConnections > 256 {
		return fmt.Errorf("invalid ingress.max_connections")
	}
	if i.CanonicalHost == "" || i.CanonicalHost != strings.ToLower(i.CanonicalHost) || strings.ContainsAny(i.CanonicalHost, "/\\@ \t\r\n") {
		return fmt.Errorf("invalid ingress.canonical_host")
	}
	// Fail closed: hermetic_tls is only ever legal on an ingress that Hermetic()
	// already recognises. Asking Hermetic() itself — rather than re-deriving the
	// shape here — is what keeps a production ingress from ever carrying it, and
	// keeps this rule and the front door's origin choice on one definition.
	if i.HermeticTLS && !Hermetic(i, effectiveUID) {
		return fmt.Errorf("ingress.hermetic_tls requires a hermetic loopback ingress")
	}
	hermeticAuthority := isLoopbackAuthority(i.CanonicalHost)
	if effectiveUID != 0 && i.PeerUID == effectiveUID && hermeticAuthority {
		if i.SocketPath == ProductionSocketPath {
			return fmt.Errorf("hermetic ingress forbidden on production socket")
		}
		return nil
	}
	if hermeticAuthority || i.PeerUID != 0 || i.SocketPath != ProductionSocketPath || !validProductionHost(i.CanonicalHost) {
		return fmt.Errorf("invalid production ingress")
	}
	return nil
}

func validProductionHost(host string) bool {
	if host == "" || len(host) > 253 {
		return false
	}
	for _, label := range strings.Split(host, ".") {
		if len(label) < 1 || len(label) > 63 || !asciiAlphaNumeric(label[0]) || !asciiAlphaNumeric(label[len(label)-1]) {
			return false
		}
		for i := 1; i < len(label)-1; i++ {
			if !asciiAlphaNumeric(label[i]) && label[i] != '-' {
				return false
			}
		}
	}
	return true
}

func asciiAlphaNumeric(b byte) bool {
	return b >= 'a' && b <= 'z' || b >= '0' && b <= '9'
}

func isLoopbackAuthority(v string) bool {
	h, p, err := net.SplitHostPort(v)
	if err != nil || p == "" || (len(p) > 1 && p[0] == '0') {
		return false
	}
	port, err := strconv.Atoi(p)
	if err != nil || port < 1 || port > 65535 || strconv.Itoa(port) != p {
		return false
	}
	if h == "localhost" {
		return true
	}
	ip := net.ParseIP(h)
	if ip == nil || !ip.IsLoopback() {
		return false
	}
	if ip.To4() == nil {
		return h == "::1"
	}
	return h == ip.String()
}
