package proto

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"path/filepath"
	"strings"

	"persea-terminal/internal/terminal"
)

const (
	ControlImageStage   = "image_stage"
	ControlImageStaged  = "image_staged"
	ControlImageRefused = "image_refused"
	ControlFileStage    = "file_stage"
	ControlFileStaged   = "file_staged"
	ControlFileRefused  = "file_refused"

	// Read-only realm-confined file browser RPCs.
	ControlFileRoots        = "file_roots"
	ControlFileRootsResult  = "file_roots_result"
	ControlFileStat         = "file_stat"
	ControlFileStatResult   = "file_stat_result"
	ControlFileList         = "file_list"
	ControlFileListDone     = "file_list_done"
	ControlFileRead         = "file_read"
	ControlFileReadMeta     = "file_read_meta"
	ControlFileReadDone     = "file_read_done"
	ControlFileDetect       = "file_detect"
	ControlFileDetectResult = "file_detect_result"
	ControlFileError        = "file_error"

	// ControlStagedTextPut replaces the text of one staged attachment. It is
	// followed by exactly one FrameFile and answered by file_staged or
	// file_error. It can name nothing outside the staging directory.
	ControlStagedTextPut = "staged_text_put"

	FileErrorDisabled         = "disabled"
	FileErrorOutsideRoots     = "outside_roots"
	FileErrorNotFound         = "not_found"
	FileErrorNotAFile         = "not_a_file"
	FileErrorNotADirectory    = "not_a_directory"
	FileErrorPermissionDenied = "permission_denied"
	FileErrorTooLarge         = "too_large"
	FileErrorInvalidPath      = "invalid_path"
	FileErrorIO               = "io"
	// Staged text edits only.
	FileErrorConflict = "conflict"
	FileErrorNotText  = "not_text"
	FileErrorCapacity = "capacity"

	ImageRefusalImagesDisabled  = "images_disabled"
	ImageRefusalTooLarge        = "too_large"
	ImageRefusalUnsupportedType = "unsupported_type"
	ImageRefusalCapacity        = "capacity"
	ImageRefusalIO              = "io"

	// Broker-owned ephemeral shell RPCs (scoped strictly to @persea_ephemeral=1).
	ControlEphemeralCreate          = "ephemeral_create"
	ControlEphemeralCreateOk        = "ephemeral_create_ok"
	ControlEphemeralCreateRefused   = "ephemeral_create_refused"
	ControlEphemeralList            = "ephemeral_list"
	ControlEphemeralListOk          = "ephemeral_list_ok"
	ControlEphemeralScrap           = "ephemeral_scrap"
	ControlEphemeralScrapOk         = "ephemeral_scrap_ok"
	ControlEphemeralScrapRefused    = "ephemeral_scrap_refused"
	ControlEphemeralPromote         = "ephemeral_promote"
	ControlEphemeralPromoteOk       = "ephemeral_promote_ok"
	ControlEphemeralPromoteRefused  = "ephemeral_promote_refused"
	ControlEphemeralSetScope        = "ephemeral_set_scope"
	ControlEphemeralSetScopeOk      = "ephemeral_set_scope_ok"
	ControlEphemeralSetScopeRefused = "ephemeral_set_scope_refused"

	// Ordinary (non-ephemeral) tmux session rename RPCs.
	ControlSessionRename        = "session_rename"
	ControlSessionRenameOk      = "session_rename_ok"
	ControlSessionRenameRefused = "session_rename_refused"
)

// Bounded birth-only geometry limits for broker-owned ephemeral shells.
// Applied solely when spawning the session; never triggers post-birth resizes.
const (
	EphemeralMinCols     = 80
	EphemeralMaxCols     = 240
	EphemeralMinRows     = 20
	EphemeralMaxRows     = 80
	EphemeralDefaultCols = 120
	EphemeralDefaultRows = 36
)

// StagedTextMaxBytes bounds one edit of a staged text attachment, before and
// after. It is a size a browser text field still handles comfortably.
const StagedTextMaxBytes = 2 << 20

// BrokerCapabilityCreateSize advertises that a broker accepts optional bounded
// birth-only cols/rows on ordinary "create" requests.
const BrokerCapabilityCreateSize = "create_size"

// Bounded birth-only geometry limits for ordinary operator session creation.
// Applied solely when spawning the session; never triggers post-birth resizes.
const (
	SessionCreateMinCols  = 20
	SessionCreateMaxCols  = 300
	SessionCreateMinRows  = 8
	SessionCreateMaxRows  = 120
	SessionCreateMaxCells = 36000
)

// ValidSessionCreateSize reports whether cols and rows fall within the allowed
// birth-size bounds for ordinary session creation.
func ValidSessionCreateSize(cols, rows int) bool {
	if cols < SessionCreateMinCols || cols > SessionCreateMaxCols {
		return false
	}
	if rows < SessionCreateMinRows || rows > SessionCreateMaxRows {
		return false
	}
	return cols*rows <= SessionCreateMaxCells
}

// EphemeralSessionPrefix starts the tmux name of every broker-created ephemeral
// session; a nonce of EphemeralNonceHexLength lowercase hex digits follows.
const (
	EphemeralSessionPrefix  = "persea-ephem-"
	EphemeralNonceHexLength = 16
)

// ReservedEphemeralSessionName reports whether a tmux session name has the shape
// reserved for ephemeral sessions. It looks at the name only: such a session can
// outlive the setting that created it, and is then listed like any other.
func ReservedEphemeralSessionName(name string) bool {
	nonce, found := strings.CutPrefix(name, EphemeralSessionPrefix)
	if !found || len(nonce) != EphemeralNonceHexLength {
		return false
	}
	for i := 0; i < len(nonce); i++ {
		c := nonce[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

// EphemeralWorkspaceScopeMaxLen is the length of the longest valid scope tag.
const EphemeralWorkspaceScopeMaxLen = len("scratch:") + 64

// ValidEphemeralWorkspaceScope validates the optional workspace/origin tag
// stored on an ephemeral shell (`@persea_ephemeral_workspace`). Accepted forms:
// empty (unscoped/legacy), "standalone", "ws:<32 lowercase hex>", or
// "scratch:<1..64 [A-Za-z0-9_-]>". Strictly excludes tmux format/quote syntax.
func ValidEphemeralWorkspaceScope(scope string) bool {
	if scope == "" || scope == "standalone" {
		return true
	}
	if strings.HasPrefix(scope, "ws:") {
		id := strings.TrimPrefix(scope, "ws:")
		if len(id) != 32 {
			return false
		}
		for i := 0; i < len(id); i++ {
			c := id[i]
			if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
				return false
			}
		}
		return true
	}
	if strings.HasPrefix(scope, "scratch:") {
		id := strings.TrimPrefix(scope, "scratch:")
		if len(id) < 1 || len(id) > 64 {
			return false
		}
		for i := 0; i < len(id); i++ {
			c := id[i]
			if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_' || c == '-') {
				return false
			}
		}
		return true
	}
	return false
}

const UnifiedSessionDetailRotationDeferredAltScreen = "rotation_deferred_alt_screen"

type Authority struct {
	Realm          string `json:"realm"`
	Server         string `json:"server"`
	UID            uint32 `json:"uid"`
	SelectorKind   string `json:"selector_kind"`
	SelectorValue  string `json:"selector_value"`
	BootID         string `json:"boot_id"`
	ServerPID      int    `json:"server_pid"`
	ServerStart    uint64 `json:"server_start"`
	SessionID      string `json:"session_id"`
	SessionCreated int64  `json:"session_created"`
}

func (a *Authority) UnmarshalJSON(data []byte) error {
	type wire struct {
		Realm          *string `json:"realm"`
		Server         *string `json:"server"`
		UID            *uint32 `json:"uid"`
		SelectorKind   *string `json:"selector_kind"`
		SelectorValue  *string `json:"selector_value"`
		BootID         *string `json:"boot_id"`
		ServerPID      *int    `json:"server_pid"`
		ServerStart    *uint64 `json:"server_start"`
		SessionID      *string `json:"session_id"`
		SessionCreated *int64  `json:"session_created"`
	}
	var v wire
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&v); err != nil {
		return err
	}
	if v.Realm == nil || v.Server == nil || v.UID == nil || v.SelectorKind == nil || v.SelectorValue == nil || v.BootID == nil || v.ServerPID == nil || v.ServerStart == nil || v.SessionID == nil || v.SessionCreated == nil {
		return fmt.Errorf("incomplete authority")
	}
	*a = Authority{Realm: *v.Realm, Server: *v.Server, UID: *v.UID, SelectorKind: *v.SelectorKind, SelectorValue: *v.SelectorValue, BootID: *v.BootID, ServerPID: *v.ServerPID, ServerStart: *v.ServerStart, SessionID: *v.SessionID, SessionCreated: *v.SessionCreated}
	if !a.Valid() {
		return fmt.Errorf("invalid authority")
	}
	return nil
}

func (a Authority) Valid() bool {
	selectorValid := a.SelectorKind == "socket_name" && a.SelectorValue != "" && !strings.Contains(a.SelectorValue, "/")
	selectorValid = selectorValid || a.SelectorKind == "socket_path" && filepath.IsAbs(a.SelectorValue) && filepath.Clean(a.SelectorValue) == a.SelectorValue
	return a.Realm != "" && a.Server != "" && a.BootID != "" && a.ServerPID > 0 && a.ServerStart > 0 && a.SessionID != "" && a.SessionCreated > 0 && selectorValid
}

type Session struct {
	Authority Authority `json:"authority"`
	Name      string    `json:"name"`
	Width     int       `json:"width"`
	Height    int       `json:"height"`
	Attached  int       `json:"attached"`
	Activity  int64     `json:"activity"`
	// Latest output in any window of the session. Activity measures client interaction.
	OutputActivity  int64                `json:"output_activity,omitempty"`
	PaneCommand     string               `json:"pane_command,omitempty"`
	PanePath        string               `json:"pane_path,omitempty"`
	PanePathLossy   bool                 `json:"pane_path_lossy,omitempty"`
	AlternateScreen bool                 `json:"alternate_screen,omitempty"`
	Unified         *UnifiedSessionState `json:"unified,omitempty"`
	Agent           *AgentOccupant       `json:"agent,omitempty"`
	AgentWitness    *AgentWitness        `json:"agent_witness,omitempty"`
	// WorkspaceScope is the validated scope tag of an ephemeral session. It is
	// sent only to a front door that asked for BrokerCapabilityAgentWitnessV3:
	// an earlier one refuses a frame with a field it does not know.
	WorkspaceScope string `json:"workspace_scope,omitempty"`
}

const (
	UnifiedDevLaunchCreate = "create"
)

// Per-session unified projection states. The set is closed: the dashboard's
// strict parser hides the affordance for anything it does not recognise, so a
// new state is a coordinated broker/frontdoor/UI change by design.
const (
	UnifiedSessionOpen                 = "open"
	UnifiedSessionAdoptable            = "adoptable"
	UnifiedSessionRecovering           = "recovering"
	UnifiedSessionBlockedAltScreen     = "blocked_alt_screen"
	UnifiedSessionBlockedMultiPane     = "blocked_multi_pane"
	UnifiedSessionBlockedMultiWindow   = "blocked_multi_window"
	UnifiedSessionBlockedForeignServer = "blocked_foreign_server"
	UnifiedSessionSlotsExhausted       = "slots_exhausted"
	UnifiedSessionUnavailable          = "unavailable"
)

// Origin values for an open unified session, mirroring the journal's
// generation origin without importing it: birth generations replay byte truth
// from byte zero, reconstructed ones begin with a capture-equivalent bootstrap.
const (
	UnifiedOriginBirth         = "birth"
	UnifiedOriginReconstructed = "reconstructed"
)

// UnifiedSessionState is the non-secret per-session unified projection. Origin
// is present exactly when State is open. Detail is an optional closed active
// condition; blocked states continue to carry their reason in State itself.
type UnifiedSessionState struct {
	State  string `json:"state"`
	Origin string `json:"origin,omitempty"`
	Detail string `json:"detail,omitempty"`
}

// UnifiedDevLaunch is a closed, non-secret projection of the one configured
// development target. SessionID is an identity witness, never an attachment
// capability; the front door binds it to a freshly minted handle.
type UnifiedDevLaunch struct {
	State     string `json:"state"`
	Name      string `json:"name"`
	SessionID string `json:"session_id,omitempty"`
}

type ServerInventory struct {
	Label  string `json:"label"`
	Status string `json:"status"`
	Error  string `json:"error,omitempty"`
	// CanCreate reports the realm's own creation policy for this server. The
	// broker owns that policy, so capability discovery flows outward from it
	// rather than being guessed by the front door or the browser. It is advice
	// for the UI only: the broker re-decides on every create request.
	CanCreate bool `json:"can_create,omitempty"`
	// CanStageImages reports whether this realm's broker stages operator
	// images. Same doctrine as CanCreate: the broker owns the policy, the
	// field is UI advice only, and the broker re-decides on every
	// image_stage exchange (a nil stager refuses images_disabled).
	CanStageImages bool `json:"can_stage_images,omitempty"`
	// CanCreateEphemeral reports whether this realm's broker allows creating
	// broker-owned ephemeral shells on this server. Same UI-advice-only rule:
	// the broker re-decides on every ephemeral_create request.
	CanCreateEphemeral bool `json:"can_create_ephemeral,omitempty"`
	// AgentTruncated indicates optional agent occupancy projections were
	// omitted to preserve ordinary session rows under tmux stdout or control
	// frame limits.
	AgentTruncated bool      `json:"agent_truncated,omitempty"`
	Sessions       []Session `json:"sessions,omitempty"`
	// EphemeralSessions carries live broker-owned @persea_ephemeral=1 sessions
	// for agent discovery, registry observation and the separate list of
	// ephemeral agents. Callers must never merge them into ordinary session
	// pickers, counts, or workspace lists.
	EphemeralSessions []Session         `json:"ephemeral_sessions,omitempty"`
	UnifiedDev        *UnifiedDevLaunch `json:"unified_dev,omitempty"`
}

// EphemeralServerStatus reports the per-server health and configured bounds of
// an ephemeral_list query so the UI never confuses a transient broker/tmux
// failure with an empty server and knows per-server capacity without guessing.
type EphemeralServerStatus struct {
	Server             string `json:"server"`
	Status             string `json:"status"`
	MaxSessions        int    `json:"max_sessions,omitempty"`
	DetachedTTLSeconds int    `json:"detached_ttl_seconds,omitempty"`
}

// EphemeralSessionInfo describes one live broker-owned ephemeral tmux session.
type EphemeralSessionInfo struct {
	Authority      Authority            `json:"authority"`
	Name           string               `json:"name"`
	Width          int                  `json:"width,omitempty"`
	Height         int                  `json:"height,omitempty"`
	WorkspaceScope string               `json:"workspace_scope,omitempty"`
	PanePath       string               `json:"pane_path,omitempty"`
	PanePathLossy  bool                 `json:"pane_path_lossy,omitempty"`
	PaneCommand    string               `json:"pane_command,omitempty"`
	Busy           bool                 `json:"busy,omitempty"`
	CreatedAt      int64                `json:"created_at,omitempty"`
	CanStageImages bool                 `json:"can_stage_images,omitempty"`
	SourceApplied  bool                 `json:"source_applied,omitempty"`
	Unified        *UnifiedSessionState `json:"unified,omitempty"`
}

type FileRootInfo struct {
	Label string `json:"label"`
	Path  string `json:"path"`
}

type FileStatInfo struct {
	RootLabel        string `json:"root_label"`
	RootPath         string `json:"root_path"`
	Path             string `json:"path"`
	RelPath          string `json:"rel_path"`
	Name             string `json:"name"`
	Kind             string `json:"kind"`
	Size             int64  `json:"size"`
	ModTime          string `json:"mod_time,omitempty"`
	SniffedMIME      string `json:"sniffed_mime,omitempty"`
	IsBinary         bool   `json:"is_binary,omitempty"`
	MaxInlineBytes   int64  `json:"max_inline_bytes,omitempty"`
	MaxDownloadBytes int64  `json:"max_download_bytes,omitempty"`
	// Staged is set only for an attachment in the realm's staging directory.
	Staged *StagedFileInfo `json:"staged,omitempty"`
}

// StagedFileInfo describes a temporary attachment. EditMaxBytes is zero for
// one that can never be edited, such as an image.
type StagedFileInfo struct {
	ExpiresAt    string `json:"expires_at"`
	EditMaxBytes int64  `json:"edit_max_bytes,omitempty"`
}

type FileListEntry struct {
	Name    string `json:"name"`
	Path    string `json:"path"`
	Kind    string `json:"kind"`
	Size    int64  `json:"size"`
	ModTime string `json:"mod_time,omitempty"`
}

type FileListPayload struct {
	RootLabel  string          `json:"root_label"`
	RootPath   string          `json:"root_path"`
	Path       string          `json:"path"`
	ParentPath string          `json:"parent_path,omitempty"`
	Truncated  bool            `json:"truncated"`
	Entries    []FileListEntry `json:"entries"`
}

type Control struct {
	Type         string            `json:"type"`
	MediaType    string            `json:"media_type,omitempty"`
	FileExt      string            `json:"file_ext,omitempty"`
	Bytes        int               `json:"bytes,omitempty"`
	Path         string            `json:"path,omitempty"`
	ID           string            `json:"id,omitempty"`
	ExpiresAt    string            `json:"expires_at,omitempty"`
	V            int               `json:"v,omitempty"`
	Capabilities []string          `json:"capabilities,omitempty"`
	Mode         string            `json:"mode,omitempty"`
	Engine       string            `json:"engine,omitempty"`
	Authority    *Authority        `json:"authority,omitempty"`
	Servers      []ServerInventory `json:"servers,omitempty"`
	Cols         int               `json:"cols,omitempty"`
	Rows         int               `json:"rows,omitempty"`
	InputMax     int               `json:"input_max,omitempty"`
	HistoryLimit *int              `json:"history_limit,omitempty"`
	// Resume asks an attach to continue the page's terminal from where its
	// last connection left it, instead of replaying the whole stream. The
	// broker honours it only when it names the attached session's current
	// stream and a position in it; otherwise the attach replays as usual.
	Resume      *Resume `json:"resume,omitempty"`
	Depth       int     `json:"depth,omitempty"`
	HistoryRows *int    `json:"history_rows,omitempty"`
	Width       int     `json:"width,omitempty"`
	Height      int     `json:"height,omitempty"`
	Pane        string  `json:"pane,omitempty"`
	FrozenAt    int64   `json:"frozen_at,omitempty"`
	Truncated   bool    `json:"truncated,omitempty"`
	Alternate   bool    `json:"alternate_on,omitempty"`
	Code        string  `json:"code,omitempty"`
	// Frames is a consumption receipt's cumulative count of the attachment
	// frames the page has written into its terminal.
	Frames     uint64            `json:"frames,omitempty"`
	Msg        string            `json:"msg,omitempty"`
	Reason     string            `json:"reason,omitempty"`
	RefitStage RefitFailureStage `json:"refit_stage,omitempty"`
	RefitClass RefitFailureClass `json:"refit_class,omitempty"`
	// Session creation. ServerLabel and Name are required; optional bounded Cols
	// and Rows apply only at birth (-x/-y). Command and working directory remain
	// strictly broker-configured so no browser can choose what a new shell runs.
	ServerLabel string `json:"server_label,omitempty"`
	Name        string `json:"name,omitempty"`
	OldName     string `json:"old_name,omitempty"`
	// Session adoption targets an EXISTING session by identity and optionally
	// bounds its read-only capture with HistoryRows. It never carries a name,
	// command, directory, or geometry.
	SessionID string `json:"session_id,omitempty"`
	// Successor is the broker-minted public incarnation of a completed width
	// refit. It binds the out-of-band result to the one attachment PREPARE that
	// may settle that operation; it is never accepted from a browser request.
	Successor string `json:"successor,omitempty"`
	// Lines carries the dashboard preview rows in preview_ok: plain text with
	// control bytes stripped broker-side, split on newlines. The row and byte
	// bounds keep the whole response inside one control frame.
	Lines []string `json:"lines,omitempty"`
	// ANSILines is the colored representation of those same preview
	// rows. Only SGR styling survives the broker's sanitizer.
	ANSILines []string `json:"ansi_lines,omitempty"`
	// Agent guarded input fields. InputBytes is bounded to MaxAgentInputBytes so
	// the entire request stays well inside MaxControl and tmux argv bounds.
	InputBytes         []byte `json:"input_bytes,omitempty"`
	ExpectCommand      string `json:"expect_command,omitempty"`
	ExpectNormalScreen bool   `json:"expect_normal_screen,omitempty"`
	ExpectedPaneID     string `json:"expected_pane_id,omitempty"`
	PaneCommand        string `json:"pane_command,omitempty"`
	PanePath           string `json:"pane_path,omitempty"`
	// Guarded agent snapshot expectations (only on ControlAgentSnapshot).
	AgentGen  string `json:"agent_gen,omitempty"`
	AgentKind string `json:"agent_kind,omitempty"`
	AgentID   string `json:"agent_id,omitempty"`
	// Read-only file browser RPC fields.
	FilePath        string         `json:"file_path,omitempty"`
	ExpectedSHA     string         `json:"expected_sha,omitempty"`
	Offset          int64          `json:"offset,omitempty"`
	Limit           int64          `json:"limit,omitempty"`
	Download        bool           `json:"download,omitempty"`
	FileRoots       []FileRootInfo `json:"file_roots,omitempty"`
	HomeDir         string         `json:"home_dir,omitempty"`
	FileStat        *FileStatInfo  `json:"file_stat,omitempty"`
	TotalBytes      int64          `json:"total_bytes,omitempty"`
	IsBinary        bool           `json:"is_binary,omitempty"`
	SniffedMIME     string         `json:"sniffed_mime,omitempty"`
	SyntaxLanguage  string         `json:"syntax_language,omitempty"`
	DetectAvailable bool           `json:"detect_available,omitempty"`
	DetectSource    string         `json:"detect_source,omitempty"`
	// Ephemeral shell RPC fields. SourceAuthority is resolved server-side from
	// a verified active pane handle/binding so the broker can inherit its live
	// directory without ever accepting a browser-supplied path or command.
	SourceAuthority   *Authority              `json:"source_authority,omitempty"`
	WorkspaceScope    string                  `json:"workspace_scope,omitempty"`
	Force             bool                    `json:"force,omitempty"`
	Ephemeral         *EphemeralSessionInfo   `json:"ephemeral,omitempty"`
	EphemeralSessions []EphemeralSessionInfo  `json:"ephemeral_sessions,omitempty"`
	EphemeralServers  []EphemeralServerStatus `json:"ephemeral_servers,omitempty"`
}

// MaxAgentInputBytes bounds one broker agent_input payload.
const MaxAgentInputBytes = 4096

// PreviewRowLimit bounds the dashboard preview to roughly one screenful of
// recent rows. It is shared wire shape, not presentation: the broker captures
// and returns at most this many rows, and the front door refuses to relay a
// response that claims more.
const PreviewRowLimit = 40

// AdoptionHistoryMaxRows bounds the shared read-only tmux history import.
// The browser retains its own selected number of rows from that recording.
const AdoptionHistoryMaxRows = 10000

func validHistoryLimit(rows int) bool {
	// This independent server-side allow-list is a trust boundary. Browser
	// choices are presentation metadata and cannot widen broker policy.
	switch rows {
	case 0, 500, 1_000, 2_000, 5_000, 7_500, 10_000:
		return true
	default:
		return false
	}
}

func MarshalControl(c Control) ([]byte, error) { return json.Marshal(c) }

// HasCapability reports whether a hello_ok control message advertised cap.
func (c Control) HasCapability(cap string) bool {
	for _, entry := range c.Capabilities {
		if entry == cap {
			return true
		}
	}
	return false
}

func DecodeControl(payload []byte) (Control, error) {
	var c Control
	dec := json.NewDecoder(bytes.NewReader(payload))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&c); err != nil {
		return Control{}, fmt.Errorf("invalid control message: %w", err)
	}
	if c.Type == "" {
		return Control{}, fmt.Errorf("control message has no type")
	}
	var trailing any
	if err := dec.Decode(&trailing); err != io.EOF {
		return Control{}, fmt.Errorf("trailing control JSON")
	}
	return c, nil
}

func DecodeClientControl(payload []byte) (Control, error) {
	c, err := DecodeControl(payload)
	if err != nil {
		return Control{}, err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(payload, &fields); err != nil {
		return Control{}, err
	}
	allowed := map[string]bool{"type": true}
	switch c.Type {
	case "hello":
		allowed["v"] = true
		if c.V != 1 {
			return Control{}, fmt.Errorf("invalid hello")
		}
	case "inventory":
		allowed["mode"] = true
		if c.Mode != "" && c.Mode != BrokerCapabilityAgentWitness && c.Mode != BrokerCapabilityAgentWitnessV2 && c.Mode != BrokerCapabilityAgentWitnessV3 {
			return Control{}, fmt.Errorf("invalid inventory mode")
		}
	case "detach", "ping", "resume_input":
	case "consumed":
		allowed["frames"] = true
		if c.Frames == 0 {
			return Control{}, fmt.Errorf("invalid consumption receipt")
		}
	case "attach":
		allowed["authority"], allowed["mode"], allowed["history_limit"], allowed["engine"], allowed["resume"] = true, true, true, true, true
		if c.Authority == nil || !c.Authority.Valid() || (c.Mode != "observe" && c.Mode != "control") || c.HistoryLimit == nil || !validHistoryLimit(*c.HistoryLimit) || (c.Engine != "" && c.Engine != "unified-dev") || c.Resume != nil && (c.Engine != "unified-dev" || !c.Resume.Valid()) {
			return Control{}, fmt.Errorf("invalid attach mode")
		}
	case "create":
		allowed["server_label"], allowed["name"], allowed["cols"], allowed["rows"] = true, true, true, true
		// Grammar is enforced by broker configuration; this only rejects shapes that
		// cannot be a request at all, so a bad name yields a clean refusal rather
		// than a protocol error.
		if c.ServerLabel == "" || c.Name == "" {
			return Control{}, fmt.Errorf("invalid create")
		}
		_, hasCols := fields["cols"]
		_, hasRows := fields["rows"]
		if hasCols != hasRows {
			return Control{}, fmt.Errorf("invalid create geometry")
		}
		if hasCols && !ValidSessionCreateSize(c.Cols, c.Rows) {
			return Control{}, fmt.Errorf("invalid create geometry")
		}
	case "adopt":
		allowed["server_label"], allowed["session_id"] = true, true
		allowed["history_rows"] = true
		allowed["authority"] = true
		// Whether the session exists, is eligible, or has slots is the broker's
		// judgement and arrives as a typed refusal.
		if c.ServerLabel == "" || c.SessionID == "" || c.HistoryRows != nil && (*c.HistoryRows < 0 || *c.HistoryRows > AdoptionHistoryMaxRows) {
			return Control{}, fmt.Errorf("invalid adopt")
		}
		if c.Authority != nil && (!c.Authority.Valid() || c.Authority.Server != c.ServerLabel || c.Authority.SessionID != c.SessionID) {
			return Control{}, fmt.Errorf("invalid adopt authority")
		}
	case "refit":
		allowed["authority"], allowed["cols"], allowed["rows"], allowed["id"] = true, true, true, true
		// Rows are optional. This decoder enforces only the bounded wire shape;
		// the broker independently applies the stricter terminal geometry law.
		if c.Authority == nil || !c.Authority.Valid() || c.Cols < 20 || c.Cols > 300 || c.Rows < 0 || c.Rows > 1000 || len(c.ID) != 43 {
			return Control{}, fmt.Errorf("invalid refit")
		}
		for _, r := range c.ID {
			if (r < 'a' || r > 'z') && (r < 'A' || r > 'Z') && (r < '0' || r > '9') && r != '_' && r != '-' {
				return Control{}, fmt.Errorf("invalid refit")
			}
		}
	case "preview":
		allowed["server_label"], allowed["session_id"] = true, true
		// Identity shape only, exactly like adopt: depth and geometry are
		// broker-owned, so a client cannot widen the read-only capture.
		if c.ServerLabel == "" || c.SessionID == "" {
			return Control{}, fmt.Errorf("invalid preview")
		}
	case "history":
		allowed["authority"] = true
		if c.Authority == nil || !c.Authority.Valid() {
			return Control{}, fmt.Errorf("invalid history")
		}
	case "snapshot":
		allowed["authority"], allowed["depth"], allowed["mode"] = true, true, true
		if c.Authority == nil || !c.Authority.Valid() {
			return Control{}, fmt.Errorf("invalid snapshot")
		}
		if _, present := fields["depth"]; present && c.Depth <= 0 {
			return Control{}, fmt.Errorf("invalid snapshot depth")
		}
		if c.Mode != "" && c.Mode != BrokerCapabilitySnapshotFacts {
			return Control{}, fmt.Errorf("invalid snapshot mode")
		}
	case ControlAgentSnapshot:
		allowed["authority"], allowed["depth"], allowed["pane"], allowed["agent_gen"], allowed["agent_kind"], allowed["agent_id"] = true, true, true, true, true, true
		if c.Authority == nil || !c.Authority.Valid() {
			return Control{}, fmt.Errorf("invalid agent_snapshot authority")
		}
		if _, present := fields["depth"]; present && c.Depth <= 0 {
			return Control{}, fmt.Errorf("invalid agent_snapshot depth")
		}
		if !ValidAgentPaneID(c.Pane) {
			return Control{}, fmt.Errorf("invalid agent_snapshot pane")
		}
		if !ValidAgentGen(c.AgentGen) {
			return Control{}, fmt.Errorf("invalid agent_snapshot agent_gen")
		}
		if !ValidAgentKind(c.AgentKind) {
			return Control{}, fmt.Errorf("invalid agent_snapshot agent_kind")
		}
		if !ValidAgentID(c.AgentID) {
			return Control{}, fmt.Errorf("invalid agent_snapshot agent_id")
		}
	case ControlAgentProbe:
		allowed["authority"], allowed["pane"], allowed["agent_gen"], allowed["agent_kind"], allowed["agent_id"] = true, true, true, true, true
		if c.Authority == nil || !c.Authority.Valid() {
			return Control{}, fmt.Errorf("invalid agent_probe authority")
		}
		if !ValidAgentPaneID(c.Pane) || !ValidAgentGen(c.AgentGen) || !ValidAgentKind(c.AgentKind) || !ValidAgentID(c.AgentID) {
			return Control{}, fmt.Errorf("invalid agent_probe expectations")
		}
	case ControlAgentProbeOK:
		allowed["mode"] = true
		switch c.Mode {
		case AgentWitnessCorroborated, AgentWitnessAbsent, AgentWitnessUnavailable:
		default:
			return Control{}, fmt.Errorf("invalid agent_probe_ok mode")
		}
	case "agent_input":
		allowed["authority"], allowed["input_bytes"], allowed["expect_command"], allowed["expect_normal_screen"], allowed["expected_pane_id"] = true, true, true, true, true
		if c.Authority == nil || !c.Authority.Valid() || len(c.InputBytes) == 0 || len(c.InputBytes) > MaxAgentInputBytes || len(c.ExpectCommand) > 128 || (c.ExpectedPaneID != "" && !ValidAgentPaneID(c.ExpectedPaneID)) {
			return Control{}, fmt.Errorf("invalid agent_input")
		}
	case ControlFileRoots:
		allowed["mode"] = true
		if c.Mode != "" && c.Mode != BrokerCapabilityFileHome {
			return Control{}, fmt.Errorf("invalid file_roots mode")
		}
	case ControlFileStat, ControlFileList, ControlFileDetect:
		allowed["file_path"] = true
		if c.FilePath == "" || len(c.FilePath) > 4096 {
			return Control{}, fmt.Errorf("invalid %s", c.Type)
		}
	case ControlFileRead:
		allowed["file_path"], allowed["offset"], allowed["limit"], allowed["download"] = true, true, true, true
		if c.FilePath == "" || len(c.FilePath) > 4096 || c.Offset < 0 || c.Limit < 0 {
			return Control{}, fmt.Errorf("invalid file_read")
		}
	case ControlStagedTextPut:
		allowed["file_path"], allowed["expected_sha"], allowed["bytes"] = true, true, true
		if c.FilePath == "" || len(c.FilePath) > 4096 || !ValidNoteSHA256(c.ExpectedSHA) || c.Bytes < 0 || c.Bytes > StagedTextMaxBytes {
			return Control{}, fmt.Errorf("invalid staged_text_put")
		}
	case ControlReviewList:
		allowed["file_path"], allowed["mode"] = true, true
		if len(c.FilePath) > 4096 || (c.Mode != "" && c.Mode != "open" && c.Mode != "all") {
			return Control{}, fmt.Errorf("invalid review_list")
		}
	case ControlReviewGet:
		allowed["file_path"], allowed["mode"] = true, true
		if c.FilePath == "" || len(c.FilePath) > 4096 || (c.Mode != "" && c.Mode != "critic") {
			return Control{}, fmt.Errorf("invalid review_get")
		}
	case ControlReviewMutate:
		allowed["bytes"] = true
		if c.Bytes <= 0 || c.Bytes > 512*1024 {
			return Control{}, fmt.Errorf("invalid review_mutate")
		}
	case ControlReviewMutateEnd:
	case ControlNoteList:
	case ControlNoteGet:
		allowed["name"], allowed["expected_sha"] = true, true
		if !ValidNoteName(c.Name) || (c.ExpectedSHA != "" && !ValidNoteETag(c.ExpectedSHA)) {
			return Control{}, fmt.Errorf("invalid note_get")
		}
	case ControlNotePut:
		allowed["name"], allowed["mode"], allowed["expected_sha"], allowed["bytes"] = true, true, true, true
		if !ValidNoteName(c.Name) || c.Bytes < 0 || c.Bytes > NoteMaxBytes {
			return Control{}, fmt.Errorf("invalid note_put")
		}
		if c.Mode == "create" {
			if c.ExpectedSHA != "" {
				return Control{}, fmt.Errorf("invalid note_put create")
			}
		} else if c.Mode == "replace" {
			if !ValidNoteSHA256(c.ExpectedSHA) {
				return Control{}, fmt.Errorf("invalid note_put replace")
			}
		} else {
			return Control{}, fmt.Errorf("invalid note_put mode")
		}
	case ControlNotePutEnd:
	case ControlNoteMutate:
		allowed["bytes"] = true
		if c.Bytes <= 0 || c.Bytes > NoteMaxMutateBytes {
			return Control{}, fmt.Errorf("invalid note_mutate")
		}
	case ControlNoteMutateEnd:
	case ControlNoteDone:
	case ControlNoteAssetPut:
		allowed["media_type"], allowed["bytes"] = true, true
		if c.MediaType == "" || c.Bytes <= 0 || c.Bytes > MaxImage {
			return Control{}, fmt.Errorf("invalid note_asset_put")
		}
	case ControlNoteAssetGet:
		allowed["name"] = true
		if !ValidNoteAssetName(c.Name) {
			return Control{}, fmt.Errorf("invalid note_asset_get")
		}
	case ControlNoteAssetMeta:
		allowed["media_type"], allowed["total_bytes"] = true, true
		if c.MediaType == "" || c.TotalBytes <= 0 || c.TotalBytes > MaxImage {
			return Control{}, fmt.Errorf("invalid note_asset_meta")
		}
	case ControlNoteAssetDone:
	case ControlEphemeralCreate:
		allowed["server_label"], allowed["source_authority"], allowed["cols"], allowed["rows"], allowed["workspace_scope"] = true, true, true, true, true
		if c.ServerLabel == "" {
			return Control{}, fmt.Errorf("invalid ephemeral_create")
		}
		if c.SourceAuthority != nil && !c.SourceAuthority.Valid() {
			return Control{}, fmt.Errorf("invalid ephemeral_create source_authority")
		}
		if (c.Cols != 0 || c.Rows != 0) && (c.Cols < EphemeralMinCols || c.Cols > EphemeralMaxCols || c.Rows < EphemeralMinRows || c.Rows > EphemeralMaxRows) {
			return Control{}, fmt.Errorf("invalid ephemeral_create geometry")
		}
		if !ValidEphemeralWorkspaceScope(c.WorkspaceScope) {
			return Control{}, fmt.Errorf("invalid ephemeral_create workspace_scope")
		}
	case ControlEphemeralList:
	case ControlEphemeralScrap:
		allowed["authority"], allowed["force"] = true, true
		if c.Authority == nil || !c.Authority.Valid() {
			return Control{}, fmt.Errorf("invalid ephemeral_scrap")
		}
	case ControlEphemeralPromote:
		allowed["authority"], allowed["name"] = true, true
		if c.Authority == nil || !c.Authority.Valid() || c.Name == "" {
			return Control{}, fmt.Errorf("invalid ephemeral_promote")
		}
	case ControlEphemeralSetScope:
		allowed["authority"], allowed["workspace_scope"] = true, true
		if c.Authority == nil || !c.Authority.Valid() || c.WorkspaceScope == "" || !ValidEphemeralWorkspaceScope(c.WorkspaceScope) {
			return Control{}, fmt.Errorf("invalid ephemeral_set_scope")
		}
	case ControlSessionRename:
		allowed["authority"], allowed["name"] = true, true
		if c.Authority == nil || !c.Authority.Valid() || c.Name == "" {
			return Control{}, fmt.Errorf("invalid session_rename")
		}
	default:
		return Control{}, fmt.Errorf("unknown control type %q", c.Type)
	}
	for field := range fields {
		if !allowed[field] {
			return Control{}, fmt.Errorf("field %q is not valid for %s", field, c.Type)
		}
	}
	return c, nil
}

// Resume is a page's position in a journal generation's committed stream; see
// terminal.StreamPosition.
type Resume struct {
	Stream   string `json:"stream"`
	Sequence int64  `json:"sequence"`
	Offset   int64  `json:"offset"`
}

func (r Resume) Valid() bool {
	return terminal.ValidStream(r.Stream) && r.Sequence >= 0 && r.Offset >= 0
}

// ValidStagedFileExtension validates an optional lowercase ASCII extension for
// a staged file ("" for extensionless files, ".ext" with 1..12 ASCII
// lowercase letters/digits, or a standard two-part tar archive suffix). This
// guarantees the resulting basename "file-<32hex><ext>" is strictly single-
// segment and safe to insert unquoted into a terminal prompt.
func ValidStagedFileExtension(ext string) bool {
	if ext == "" {
		return true
	}
	switch ext {
	case ".tar.gz", ".tar.bz2", ".tar.xz", ".tar.zst", ".tar.lz4":
		return true
	}
	if len(ext) < 2 || len(ext) > 13 || ext[0] != '.' {
		return false
	}
	for i := 1; i < len(ext); i++ {
		c := ext[i]
		if !((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) {
			return false
		}
	}
	return true
}
