package frontdoor

import (
	"bytes"
	"compress/flate"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/gorilla/websocket"
	"persea-terminal/internal/attachmentwire"
	"persea-terminal/internal/config"
	"persea-terminal/internal/proto"
	"persea-terminal/internal/terminal"
	"persea-terminal/internal/unixcred"
)

const BrokerSetupTimeout = 2 * time.Second
const SnapshotLineLimit = 5000
const SnapshotByteLimit = 2 * 1024 * 1024
const LeaseTTL = 60 * time.Second
const BrowserProofTimeout = 20 * time.Second
const browserProofArmReservation = 10 * time.Millisecond
const WSPingInterval = 20 * time.Second
const WSWriteTimeout = 10 * time.Second
const WSReadTimeout = 40 * time.Second
const BrokerPingInterval = 30 * time.Second
const BrokerPongTimeout = 60 * time.Second
const wsCloseFlushTimeout = 2 * time.Second
const maxPendingWSControl = 128

var errControlLeaseRevoked = errors.New("control lease revoked")

// websocketBufferBytes sizes each browser WebSocket's read and write I/O
// buffers. These are per-connection allocations, separate from the message
// size limit (SetReadLimit), which stays proto.MaxAttachment: a larger message
// is read through the buffer, and written as one WebSocket frame whose first
// buffer-full is copied and whose rest is written straight from the message.
// The flow window keeps at most FlowWindowBytes plus one attachment frame in
// flight, so a buffer the size of the largest message would only hold memory.
const websocketBufferBytes = 32 << 10

// AttachmentProtocol names the browser attachment protocol. Version 3 uses
// binary server attachment frames with raw terminal bytes. Older pages are
// refused at the upgrade and recover when reloaded.
const AttachmentProtocol = "persea-terminal.v3"

// BrokerWriteTimeout bounds each write the relay loop makes to the broker.
// The broker reads input without blocking, but it answers some requests,
// such as a ping, through the same writer as output. While the flow window is
// closed the relay stops reading, that writer can park on a full socket, and
// the reply parks behind it; enough input then fills the socket towards the
// broker too. An unbounded write would wedge the loop that must still read
// the acknowledgement that reopens the window, and with it liveness, the
// control lease and the attachment's teardown. Two seconds keeps a stalled
// write plus a full window inside the browser's 10 s liveness challenge.
const BrokerWriteTimeout = 2 * time.Second

// The static bundle a release must contain. session memory added the installable
// shell: a manifest and three icons, all REGULAR files in the release, all
// hash-covered by the release MANIFEST. A release is judged by its own
// binary, so an older release keeps its own (shorter) list.
var requiredBundleFiles = []string{"index.html", "app.js", "liveness-worker.js", "syntax-worker.js", "mermaid-worker.js", "math-worker.js", "app.css", "xterm.css", "manifest.webmanifest", "icon-192.png", "icon-512.png", "apple-touch-icon.png"}

// Go has no built-in media type for .webmanifest, and an unmapped extension is
// content-sniffed — a JSON manifest would be served as text/plain. Registering
// it at package init keeps the production server and every test that serves the
// bundle in agreement. The argument is a constant, so a failure here is a
// programming error rather than a runtime condition.
func init() {
	if err := mime.AddExtensionType(".webmanifest", "application/manifest+json"); err != nil {
		panic("static manifest media type: " + err.Error())
	}
	if err := mime.AddExtensionType(".woff2", "font/woff2"); err != nil {
		panic("static font media type: " + err.Error())
	}
}

const styleNoncePlaceholder = "__PERSEA_STYLE_NONCE__"
const baseContentSecurityPolicy = "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"

type Server struct {
	cfg                     config.Front
	listen                  string
	staticDir               string
	handles                 *handleStore
	bindings                *sourceBindingStore
	leases                  *leaseStore
	takeovers               *controlTakeoverStore
	aliases                 *aliasStore
	aliasErr                error
	aliasDegraded           atomic.Bool
	preferences             *preferencesStore
	preferencesErr          error
	keyboardPreferences     *keyboardPreferencesStore
	keyboardPreferencesErr  error
	dashboardPreferences    *dashboardPreferencesStore
	dashboardPreferencesErr error
	favoritesDegraded       atomic.Bool
	composer                *composerStore
	composerErr             error
	composerDegraded        atomic.Bool
	// inventoryTurn numbers inventory requests as they start. Their side
	// effects (alias and favorite reconciliation, sessionNames) run under
	// inventoryEffectsMu, and only for a request newer than the last one that
	// ran them: an inventory that read its sessions before a newer one
	// finished must not undo what the newer observation recorded.
	inventoryTurn        atomic.Uint64
	inventoryEffectsMu   sync.Mutex
	inventoryEffectsTurn uint64
	// inventoryClock orders realm fetches: each takes a tick as it starts and
	// one as it ends. realmListsApplied holds, per realm, the end of the last
	// fetch whose view was applied, or the tick of a later Keep (under
	// inventoryEffectsMu).
	inventoryClock    atomic.Uint64
	realmListsApplied map[string]uint64
	// sessionNames maps each session of the inventories (authorityKey) to its
	// tmux name, so a new favorite records the name of its session. A server
	// whose latest list is incomplete keeps its earlier names. sessionNamesMu
	// is taken last and held for nothing else: a favorite PUT looks a name up
	// while it holds the favorites store, which inventory effects take after
	// inventoryEffectsMu.
	sessionNamesMu          sync.Mutex
	sessionNames            map[string]inventorySessionName
	snippets                *snippetStore
	snippetErr              error
	clipboardImages         *clipboardImageStore
	clipboardImageErr       error
	clipboardPreferences    *clipboardPreferencesStore
	clipboardPreferencesErr error
	workspaces              *workspaceStore
	workspaceErr            error
	sessionMetadata         *sessionMetadataStore
	sessionMetadataErr      error
	agentRegistry           *agentRegistryStore
	agentRegistryErr        error
	agentActivity           *agentActivityTracker
	agentLimiter            operatorLimiter
	diagnostic              *diagnosticTraceStore
	diagnosticErr           error
	browserProofTimeout     time.Duration
	browserProofNow         func() time.Time
	flowStallTimeout        time.Duration
	receiptInterval         time.Duration
	brokerPingInterval      time.Duration
	brokerPongTimeout       time.Duration
	agentInputEnterDelay    time.Duration
	agentInputAfterBodyHook func()
	imageTransferTimeout    time.Duration
	brokerImageStageTimeout time.Duration
	uploadMu                sync.Mutex
	transcriber             Transcriber
	transcriberErr          error
	transcriptionSlots      chan struct{}
	transcriptionLimiter    operatorLimiter
	transcriptionShutdown   context.Context
	uploadInFlightBytes     int64
	uploadInFlightCount     int
	maxUploadInFlightBytes  int64
	maxUploadConcurrent     int
	upgrader                websocket.Upgrader
	limiter                 operatorLimiter
	noteAssetLimiter        operatorLimiter
	previews                *previewStore
	assets                  assetVersions
}

var frontLogf = log.Printf
var boundedFailureCode = regexp.MustCompile(`^[a-z][a-z0-9_]{0,63}$`)
var sourceBindingRE = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)
var listenIngressForRun = listenIngress

func canonicalFailureCode(code string) string {
	if boundedFailureCode.MatchString(code) {
		return code
	}
	return "attachment_failed"
}

func (s *Server) logTerminalFailure(code string, authority *proto.Authority) string {
	code = canonicalFailureCode(code)
	realm, server, session := "", "", ""
	if authority != nil {
		realm, server, session = authority.Realm, authority.Server, authority.SessionID
	}
	frontLogf("component=frontdoor event=terminal_failure code=%q realm=%q server=%q session=%q", code, realm, server, session)
	return code
}

func (s *Server) logBrowserLivenessFailure(authority *proto.Authority, cause string, connAge, proofAge time.Duration) string {
	code := canonicalFailureCode("browser_liveness")
	realm, server, session := "", "", ""
	if authority != nil {
		realm, server, session = authority.Realm, authority.Server, authority.SessionID
	}
	if connAge < 0 {
		connAge = 0
	}
	if proofAge < 0 {
		proofAge = 0
	}
	frontLogf("component=frontdoor event=terminal_failure code=%q realm=%q server=%q session=%q liveness_cause=%q conn_age_ms=%d proof_age_ms=%d",
		code, realm, server, session, cause, connAge.Milliseconds(), proofAge.Milliseconds())
	return code
}

// logOperationalRefusal records a broker refusal that did NOT end the
// attachment. It is deliberately a different event from terminal_failure so a
// journal grep for closes never counts a Fit that merely did not apply.
func (s *Server) logOperationalRefusal(code string, authority *proto.Authority) {
	realm, server, session := "", "", ""
	if authority != nil {
		realm, server, session = authority.Realm, authority.Server, authority.SessionID
	}
	frontLogf("component=frontdoor event=operational_refusal code=%q realm=%q server=%q session=%q", canonicalFailureCode(code), realm, server, session)
}

func writeWSCloseReason(writes chan<- wsWrite, writerDone <-chan struct{}, code string) error {
	return writeWS(writes, writerDone, websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseInternalServerErr, canonicalFailureCode(code)))
}

type sessionView struct {
	Handles          capabilityHandles    `json:"handles"`
	Handle           string               `json:"handle,omitempty"`
	Realm            string               `json:"realm"`
	Server           string               `json:"server"`
	ServerStatus     string               `json:"server_status"`
	SessionID        string               `json:"session_id"`
	Name             string               `json:"name"`
	Width            int                  `json:"width"`
	Height           int                  `json:"height"`
	Attached         int                  `json:"attached"`
	Activity         int64                `json:"activity"`
	OutputActivity   int64                `json:"output_activity,omitempty"`
	PaneCommand      string               `json:"pane_command,omitempty"`
	PanePath         string               `json:"pane_path,omitempty"`
	PanePathLossy    bool                 `json:"pane_path_lossy,omitempty"`
	AlternateScreen  bool                 `json:"alternate_screen,omitempty"`
	Authority        proto.Authority      `json:"authority"`
	Alias            string               `json:"alias,omitempty"`
	AliasState       string               `json:"alias_state,omitempty"`
	Role             string               `json:"role,omitempty"`
	Note             string               `json:"note,omitempty"`
	Protected        bool                 `json:"protected,omitempty"`
	MetadataRevision uint64               `json:"metadata_revision,omitempty"`
	AgentActive      *AgentActivityView   `json:"agent_active,omitempty"`
	HumanPaused      bool                 `json:"human_paused,omitempty"`
	ExpiresAt        int64                `json:"expires_at"`
	Unified          *unifiedSessionView  `json:"unified,omitempty"`
	Agent            *proto.AgentOccupant `json:"agent,omitempty"`
	authority        proto.Authority
}
type unifiedSessionView struct {
	State  string `json:"state"`
	Origin string `json:"origin,omitempty"`
	Detail string `json:"detail,omitempty"`
}
type capabilityHandles struct {
	Alias   string `json:"alias"`
	Observe string `json:"observe"`
	Control string `json:"control"`
}
type serverView struct {
	Label     string `json:"label"`
	Status    string `json:"status"`
	Error     string `json:"error,omitempty"`
	CanCreate bool   `json:"can_create"`
	// CanStageImages is the broker's own advertisement, relayed verbatim.
	// The UI must also see the top-level image_upload gate before offering
	// the affordance: both processes consent independently, and the broker
	// re-decides on every image_stage exchange regardless.
	CanStageImages     bool                  `json:"can_stage_images,omitempty"`
	CanCreateEphemeral bool                  `json:"can_create_ephemeral,omitempty"`
	Sessions           []*sessionView        `json:"sessions"`
	EphemeralAgents    []ephemeralAgentView  `json:"ephemeral_agents,omitempty"`
	UnifiedDev         *unifiedDevLaunchView `json:"unified_dev,omitempty"`
	// complete is true when the list holds every session on the server, so a
	// session that is not in it is gone.
	complete bool
}

// ephemeralAgentView is an ephemeral session in which an agent runs. It stays
// out of sessionView lists, counts, aliases and metadata, and it carries no
// handle: a page opens it through the list of ephemeral shells.
type ephemeralAgentView struct {
	Realm     string          `json:"realm"`
	Server    string          `json:"server"`
	SessionID string          `json:"session_id"`
	Name      string          `json:"name"`
	Authority proto.Authority `json:"authority"`
	// WorkspaceScope is empty for a shell that belongs to no workspace, which is
	// certain only with WorkspaceScopeKnown: an earlier broker sends no scopes.
	WorkspaceScope      string               `json:"workspace_scope,omitempty"`
	WorkspaceScopeKnown bool                 `json:"workspace_scope_known"`
	OutputActivity      int64                `json:"output_activity,omitempty"`
	PaneCommand         string               `json:"pane_command,omitempty"`
	PanePath            string               `json:"pane_path,omitempty"`
	PanePathLossy       bool                 `json:"pane_path_lossy,omitempty"`
	Agent               *proto.AgentOccupant `json:"agent"`
}

func bindEphemeralAgents(realm config.Realm, bs proto.ServerInventory, scopesSent bool, summaries map[string]agentLiveSummary) []ephemeralAgentView {
	var views []ephemeralAgentView
	for _, ss := range bs.EphemeralSessions {
		if !ss.Authority.Valid() || ss.Authority.Realm != realm.Name || ss.Authority.Server != bs.Label || ss.Authority.UID != realm.BrokerUID {
			continue
		}
		occ := bindAgentOccupant(ss.Agent)
		if occ == nil {
			continue
		}
		applyLiveSummaryToOccupant(occ, ss.Authority, summaries)
		scope := ss.WorkspaceScope
		if !proto.ValidEphemeralWorkspaceScope(scope) {
			scope = ""
		}
		views = append(views, ephemeralAgentView{
			Realm: realm.Name, Server: bs.Label, SessionID: ss.Authority.SessionID, Name: ss.Name, Authority: ss.Authority,
			WorkspaceScope: scope, WorkspaceScopeKnown: scopesSent && scope == ss.WorkspaceScope, OutputActivity: ss.OutputActivity,
			PaneCommand: ss.PaneCommand, PanePath: ss.PanePath, PanePathLossy: ss.PanePathLossy, Agent: occ,
		})
	}
	return views
}

type unifiedDevLaunchView struct {
	State     string `json:"state"`
	Name      string `json:"name"`
	SessionID string `json:"session_id,omitempty"`
	Control   string `json:"control,omitempty"`
}

// bindUnifiedDevLaunch carries only the configured target's CREATE affordance:
// an existing target is served per session (bindUnifiedSession), where the
// browser navigates with the row's own minted control handle instead of a
// projection-matched one.
func bindUnifiedDevLaunch(launch *proto.UnifiedDevLaunch, _ []*sessionView) *unifiedDevLaunchView {
	if launch == nil || launch.Name == "" {
		return nil
	}
	if launch.State == proto.UnifiedDevLaunchCreate && launch.SessionID == "" {
		return &unifiedDevLaunchView{State: launch.State, Name: launch.Name}
	}
	return nil
}

// bindUnifiedSession passes one broker per-session unified state through the
// front door, failing closed on anything outside the closed vocabulary: an
// unknown state or misplaced origin/detail hides the affordance rather than
// letting a broker put an unreviewed shape in front of the strict parser.
func bindUnifiedSession(state *proto.UnifiedSessionState) *unifiedSessionView {
	if state == nil {
		return nil
	}
	switch state.State {
	case proto.UnifiedSessionOpen:
		originOK := state.Origin == proto.UnifiedOriginBirth || state.Origin == proto.UnifiedOriginReconstructed
		detailOK := state.Detail == "" || state.Detail == proto.UnifiedSessionDetailRotationDeferredAltScreen
		if originOK && detailOK {
			return &unifiedSessionView{State: state.State, Origin: state.Origin, Detail: state.Detail}
		}
	case proto.UnifiedSessionAdoptable,
		proto.UnifiedSessionBlockedAltScreen,
		proto.UnifiedSessionBlockedMultiPane,
		proto.UnifiedSessionBlockedMultiWindow,
		proto.UnifiedSessionBlockedForeignServer,
		proto.UnifiedSessionSlotsExhausted,
		proto.UnifiedSessionUnavailable:
		if state.Origin == "" && state.Detail == "" {
			return &unifiedSessionView{State: state.State}
		}
	}
	return nil
}

type realmView struct {
	Name        string       `json:"name"`
	DisplayName string       `json:"display_name"`
	Error       string       `json:"error,omitempty"`
	Servers     []serverView `json:"servers"`
}

func Run(cfg config.Front, staticDir string) error {
	if err := validateStaticDir(staticDir); err != nil {
		return err
	}
	s := newServer(cfg, staticDir, cfg.Ingress.CanonicalHost)
	if s.aliasErr != nil {
		return fmt.Errorf("alias store: %w", s.aliasErr)
	}
	if s.diagnosticErr != nil {
		return fmt.Errorf("diagnostic trace store: %w", s.diagnosticErr)
	}
	defer s.diagnostic.close()
	defer s.clipboardImages.close()
	defer s.agentRegistry.close()
	if s.transcriberErr != nil {
		return s.transcriberErr
	}
	s.logUnavailableStores()
	ln, cleanup, err := listenIngressForRun(cfg.Ingress)
	if err != nil {
		logIngressReason("socket_state")
		return err
	}
	var agentLn net.Listener
	var agentCleanup func() error
	var agentServer *http.Server
	var agentServeDone chan error
	if cfg.AgentAPI != nil && cfg.AgentAPI.Enabled {
		agentLn, agentCleanup, err = listenAgentAPI(*cfg.AgentAPI)
		if err != nil {
			_ = cleanup()
			frontLogf("component=frontdoor event=agent_api_socket_state error=%q", err.Error())
			return fmt.Errorf("agent api listener: %w", err)
		}
		agentServer = &http.Server{
			Handler:           s.agentSocketHandler(),
			ConnContext:       agentTrustedContext,
			ReadHeaderTimeout: 5 * time.Second,
			ReadTimeout:       15 * time.Second,
			WriteTimeout:      70 * time.Second,
			IdleTimeout:       30 * time.Second,
			MaxHeaderBytes:    32768,
		}
		agentServeDone = make(chan error, 1)
		go func() {
			serveErr := agentServer.Serve(agentLn)
			if errors.Is(serveErr, http.ErrServerClosed) {
				serveErr = nil
			}
			agentServeDone <- serveErr
		}()
	}
	httpServer := &http.Server{Handler: s.handler(), ConnContext: trustedContext, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, WriteTimeout: 15 * time.Second, IdleTimeout: 30 * time.Second, MaxHeaderBytes: 32768}
	shutdownContext, stopSignals := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	s.transcriptionShutdown = shutdownContext
	defer stopSignals()
	clipboardTicks := time.NewTicker(clipboardReapInterval)
	defer clipboardTicks.Stop()
	clipboardDone := make(chan struct{})
	go func() {
		defer close(clipboardDone)
		s.maintainClipboard(shutdownContext, clipboardTicks.C)
	}()
	agentRegistryDone := make(chan struct{})
	go func() {
		defer close(agentRegistryDone)
		s.maintainAgentRegistry(shutdownContext)
	}()
	shutdownDone := make(chan struct{})
	go func() {
		defer close(shutdownDone)
		<-shutdownContext.Done()
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = httpServer.Shutdown(ctx)
		if agentServer != nil {
			_ = agentServer.Shutdown(ctx)
		}
	}()
	err = httpServer.Serve(ln)
	if errors.Is(err, http.ErrServerClosed) {
		err = nil
	}
	stopSignals()
	<-clipboardDone
	<-agentRegistryDone
	<-shutdownDone
	var agentErr, agentCleanupErr error
	if agentServeDone != nil {
		agentErr = <-agentServeDone
	}
	if agentCleanup != nil {
		agentCleanupErr = agentCleanup()
	}
	cleanupErr := cleanup()
	if cleanupErr != nil {
		logIngressReason("socket_state")
	}
	return errors.Join(err, cleanupErr, agentErr, agentCleanupErr)
}

// openPreferencesStore keeps an unconfigured or unopenable preferences store
// as a held error rather than a boot failure: the routes then answer with the
// defaults (GET) or 503 (PUT); the reason is logged once at start.
func openPreferencesStore(path string) (*preferencesStore, error) {
	if path == "" {
		return nil, fmt.Errorf("%w: preferences_store_path is not configured", errPreferencesStoreUnavailable)
	}
	return newPreferencesStore(path)
}

func openKeyboardPreferencesStore(path string) (*keyboardPreferencesStore, error) {
	if path == "" {
		return nil, fmt.Errorf("%w: keyboard_preferences_store_path is not configured", errKeyboardPreferencesStoreUnavailable)
	}
	return newKeyboardPreferencesStore(path)
}

// openSnippetStore mirrors openPreferencesStore: an unconfigured or
// unopenable snippet store is held, logged once, and answered with 503 on
// every route rather than a partial list or a boot failure.
func openSnippetStore(path string) (*snippetStore, error) {
	if path == "" {
		return nil, fmt.Errorf("%w: snippet_store_path is not configured", errSnippetStoreUnavailable)
	}
	return newSnippetStore(path)
}

func openWorkspaceStore(path string) (*workspaceStore, error) {
	if path == "" {
		return nil, fmt.Errorf("%w: workspace_store_path is not configured", errWorkspaceStoreUnavailable)
	}
	return newWorkspaceStore(path)
}

func (s *Server) logUnavailableStores() {
	if s.cfg.ImageUploadMaxBytes > 0 && s.clipboardImageErr != nil {
		frontLogf("component=frontdoor event=store_unavailable store=clipboard_images")
	}
	if s.keyboardPreferencesErr != nil {
		frontLogf("component=frontdoor event=store_unavailable store=%q reason=%q", "keyboard_preferences", s.keyboardPreferencesErr.Error())
	}
	if s.preferencesErr != nil {
		frontLogf("component=frontdoor event=store_unavailable store=%q reason=%q", "preferences", s.preferencesErr.Error())
	}
	if s.dashboardPreferencesErr != nil {
		frontLogf("component=frontdoor event=store_unavailable store=%q reason=%q", "dashboard_preferences", s.dashboardPreferencesErr.Error())
	}
	if s.composerErr != nil {
		frontLogf("component=frontdoor event=store_unavailable store=%q reason=%q", "composer_state", s.composerErr.Error())
	}
	if s.snippetErr != nil {
		frontLogf("component=frontdoor event=store_unavailable store=%q reason=%q", "snippets", s.snippetErr.Error())
	}
	if s.workspaceErr != nil {
		frontLogf("component=frontdoor event=store_unavailable store=%q reason=%q", "workspaces", s.workspaceErr.Error())
	}
	if s.sessionMetadataErr != nil {
		frontLogf("component=frontdoor event=store_unavailable store=%q reason=%q", "session_metadata", s.sessionMetadataErr.Error())
	}
	if s.agentRegistryErr != nil {
		frontLogf("component=frontdoor event=store_unavailable store=%q reason=%q", "agent_registry", s.agentRegistryErr.Error())
	}
}

func validateStaticDir(staticDir string) error {
	if staticDir == "" || filepath.IsAbs(staticDir) || filepath.Clean(staticDir) != staticDir {
		return fmt.Errorf("static directory must be a clean relative path")
	}
	info, err := os.Lstat(staticDir)
	if err != nil {
		return fmt.Errorf("static directory: %w", err)
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("static directory must be a real directory")
	}
	for _, name := range requiredBundleFiles {
		path := filepath.Join(staticDir, name)
		info, err := os.Lstat(path)
		if err != nil {
			return fmt.Errorf("static bundle file %s: %w", name, err)
		}
		if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("static bundle file %s must be a regular file", name)
		}
	}
	if err := validateCSSAssetRefs(staticDir); err != nil {
		return err
	}
	return nil
}

var cssFontRefRE = regexp.MustCompile(`url\(["']?(/fonts/[A-Za-z0-9._-]+\.woff2)["']?\)`)

// validateCSSAssetRefs verifies that every self-hosted font URL referenced by
// app.css exists as a regular non-symlink file inside staticDir, so a broken
// or incomplete release bundle fails startup rather than serving 404 fonts.
func validateCSSAssetRefs(staticDir string) error {
	cssBytes, err := os.ReadFile(filepath.Join(staticDir, "app.css"))
	if err != nil {
		return fmt.Errorf("read static app.css: %w", err)
	}
	matches := cssFontRefRE.FindAllSubmatch(cssBytes, -1)
	seen := make(map[string]struct{}, len(matches))
	for _, match := range matches {
		ref := string(match[1])
		if _, ok := seen[ref]; ok {
			continue
		}
		seen[ref] = struct{}{}
		rel := strings.TrimPrefix(ref, "/")
		if strings.Contains(rel, "..") {
			return fmt.Errorf("static bundle font reference %s is unsafe", ref)
		}
		full := filepath.Join(staticDir, filepath.FromSlash(rel))
		info, err := os.Lstat(full)
		if err != nil {
			return fmt.Errorf("static bundle font %s: %w", rel, err)
		}
		if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("static bundle font %s must be a regular file", rel)
		}
	}
	return nil
}
func newServer(cfg config.Front, staticDir, listen string) *Server {
	for i := range cfg.Realms {
		if !cfg.Realms[i].HasBrokerUID() && cfg.Realms[i].BrokerUID == 0 {
			cfg.Realms[i].BrokerUID = uint32(os.Getuid())
			cfg.Realms[i].BrokerUIDConfigured = true
		}
	}
	aliases, aliasErr := newAliasStore(cfg.AliasStorePath)
	preferences, preferencesErr := openPreferencesStore(cfg.PreferencesStorePath)
	keyboardPreferences, keyboardPreferencesErr := openKeyboardPreferencesStore(cfg.KeyboardPreferencesStorePath)
	snippets, snippetErr := openSnippetStore(cfg.SnippetStorePath)
	workspaces, workspaceErr := openWorkspaceStore(cfg.WorkspaceStorePath)
	var diagnostic *diagnosticTraceStore
	var diagnosticErr error
	if cfg.DiagnosticTraceDir != "" && cfg.Ingress.PeerUIDConfigured {
		diagnostic, diagnosticErr = newDiagnosticTraceStore(cfg.DiagnosticTraceDir)
	}
	bindingTTL := time.Duration(cfg.HandleTTLSeconds) * time.Second
	s := &Server{cfg: cfg, listen: listen, staticDir: staticDir, handles: newHandleStore(bindingTTL, cfg.HandleCapacity), bindings: newSourceBindingStore(bindingTTL, cfg.HandleCapacity), leases: newLeaseStore(LeaseTTL), takeovers: newControlTakeoverStore(LeaseTTL, cfg.HandleCapacity), aliases: aliases, aliasErr: aliasErr, preferences: preferences, preferencesErr: preferencesErr, snippets: snippets, snippetErr: snippetErr, workspaces: workspaces, workspaceErr: workspaceErr, diagnostic: diagnostic, diagnosticErr: diagnosticErr, browserProofTimeout: BrowserProofTimeout, browserProofNow: time.Now, flowStallTimeout: FlowStallTimeout, receiptInterval: ConsumptionReceiptInterval, previews: newPreviewStore(time.Now)}
	s.upgrader = websocket.Upgrader{ReadBufferSize: websocketBufferBytes, WriteBufferSize: websocketBufferBytes, Subprotocols: []string{AttachmentProtocol}, EnableCompression: true, CheckOrigin: func(*http.Request) bool { return true }}
	s.keyboardPreferences, s.keyboardPreferencesErr = keyboardPreferences, keyboardPreferencesErr
	s.dashboardPreferences, s.dashboardPreferencesErr = openDashboardPreferencesStore(cfg.PreferencesStorePath)
	s.composer, s.composerErr = openComposerStore(cfg, time.Now)
	s.clipboardImages, s.clipboardImageErr = openClipboardImageStore(cfg.SnippetStorePath, cfg.ImageUploadMaxBytes)
	s.clipboardPreferences, s.clipboardPreferencesErr = openClipboardPreferencesStore(cfg.SnippetStorePath)
	s.sessionMetadata, s.sessionMetadataErr = openSessionMetadataStore(cfg.AliasStorePath)
	s.agentRegistry, s.agentRegistryErr = openAgentRegistryStore(cfg.AliasStorePath)
	s.agentActivity = newAgentActivityTracker(time.Now)
	s.assets = loadAssetVersions(staticDir)
	if cfg.SpeechToText != nil {
		s.transcriber, s.transcriberErr = newTranscriber(cfg)
		s.transcriptionSlots = make(chan struct{}, 2)
	}
	return s
}
func (s *Server) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/inventory", s.inventory)
	// The ingress middleware mints the CSRF cookie on any read that lacks a
	// valid one; this read exists so a page can get one without the inventory.
	mux.HandleFunc("GET /api/csrf", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
	mux.HandleFunc("POST /api/attachment-handles", s.attachmentHandle)
	mux.HandleFunc("POST /api/control-takeovers", s.controlTakeover)
	mux.HandleFunc("POST /api/sessions", s.createSession)
	mux.HandleFunc("POST /api/sessions/rename", s.renameSession)
	mux.HandleFunc("GET /api/ephemeral-shells", s.listEphemeralShells)
	mux.HandleFunc("POST /api/ephemeral-shells", s.createEphemeralShell)
	mux.HandleFunc("DELETE /api/ephemeral-shells", s.scrapEphemeralShell)
	mux.HandleFunc("POST /api/ephemeral-shells/promote", s.promoteEphemeralShell)
	mux.HandleFunc("POST /api/ephemeral-shells/scope", s.setEphemeralShellScope)
	mux.HandleFunc("POST /api/session-adoptions", s.adoptSession)
	mux.HandleFunc("POST /api/session-refits", s.refitSession)
	mux.HandleFunc("GET /api/session-previews", s.previewSession)
	mux.HandleFunc("POST /api/aliases", s.createAlias)
	mux.HandleFunc("PATCH /api/aliases/{id}", s.updateAlias)
	mux.HandleFunc("DELETE /api/aliases/{id}", s.deleteAlias)
	mux.HandleFunc("GET /api/preferences", s.getPreferences)
	mux.HandleFunc("PUT /api/preferences", s.putPreferences)
	mux.HandleFunc("GET /api/capabilities", s.getCapabilities)
	if s.transcriber != nil && s.cfg.Ingress.PeerUIDConfigured {
		mux.HandleFunc("POST /api/transcriptions", s.transcribeAudio)
	}
	mux.HandleFunc("GET /api/usage", s.getUsage)
	mux.HandleFunc("GET /api/files/roots", s.getFileRoots)
	mux.HandleFunc("GET /api/files/stat", s.getFileStat)
	mux.HandleFunc("GET /api/files/list", s.getFileList)
	mux.HandleFunc("GET /api/files/raw", s.getFileRaw)
	mux.HandleFunc("GET /api/files/detect", s.getFileDetect)
	mux.HandleFunc("GET /api/files/reviews", s.getFileReviews)
	mux.HandleFunc("GET /api/files/reviews/list", s.listFileReviews)
	mux.HandleFunc("POST /api/files/reviews/mutate", s.mutateFileReviews)
	mux.HandleFunc("GET /api/notes", s.listNotes)
	mux.HandleFunc("GET /api/notes/doc", s.getNoteDoc)
	mux.HandleFunc("PUT /api/notes/doc", s.putNoteDoc)
	mux.HandleFunc("POST /api/notes/mutate", s.mutateNote)
	mux.HandleFunc("POST /api/notes/assets", s.putNoteAsset)
	mux.HandleFunc("GET /api/notes/asset", s.getNoteAsset)
	mux.HandleFunc("GET /api/keyboard-preferences", s.getKeyboardPreferences)
	mux.HandleFunc("PUT /api/keyboard-preferences", s.putKeyboardPreferences)
	mux.HandleFunc("GET /api/dashboard-preferences", s.dashboardPreferencesAPI)
	mux.HandleFunc("PUT /api/dashboard-preferences", s.dashboardPreferencesAPI)
	mux.HandleFunc("GET /api/composer-state", s.getComposerState)
	mux.HandleFunc("POST /api/composer-state", s.postComposerState)
	mux.HandleFunc("GET /api/snippets", s.listSnippets)
	mux.HandleFunc("POST /api/snippets", s.createSnippet)
	mux.HandleFunc("POST /api/snippets/text", s.createSnippetText)
	mux.HandleFunc("GET /api/snippets/{id}/text", s.getSnippetText)
	mux.HandleFunc("PUT /api/snippets/osc52", s.upsertOSCSnippet)
	mux.HandleFunc("PATCH /api/snippets/{id}", s.updateSnippet)
	mux.HandleFunc("DELETE /api/snippets/{id}", s.deleteSnippet)
	mux.HandleFunc("GET /api/clipboard/images", s.listClipboardImages)
	mux.HandleFunc("POST /api/clipboard/images", s.createClipboardImage)
	mux.HandleFunc("GET /api/clipboard/images/{id}", s.getClipboardImage)
	mux.HandleFunc("DELETE /api/clipboard/images/{id}", s.deleteClipboardImage)
	mux.HandleFunc("PATCH /api/clipboard/images/{id}", s.updateClipboardImage)
	mux.HandleFunc("GET /api/clipboard/preferences", s.getClipboardPreferences)
	mux.HandleFunc("PUT /api/clipboard/preferences", s.putClipboardPreferences)
	mux.HandleFunc("GET /api/workspaces", s.listWorkspaces)
	mux.HandleFunc("POST /api/workspaces", s.createWorkspace)
	mux.HandleFunc("PUT /api/workspaces/{id}", s.updateWorkspace)
	mux.HandleFunc("DELETE /api/workspaces/{id}", s.deleteWorkspace)
	mux.HandleFunc("GET /api/session-metadata", s.getSessionMetadata)
	mux.HandleFunc("PUT /api/session-metadata", s.putSessionMetadata)
	mux.HandleFunc("GET /api/agent-sessions", s.listAgentSessions)
	mux.HandleFunc("GET /api/agent-sessions/{handle}", s.getAgentSessionDetail)
	mux.HandleFunc("PATCH /api/agent-sessions/{handle}", s.patchAgentSession)
	mux.HandleFunc("DELETE /api/agent-sessions/{handle}", s.deleteAgentSession)
	mux.HandleFunc("POST /api/agent-sessions/{handle}/ref", s.materializeAgentSessionRef)
	mux.HandleFunc("POST /api/agent-takeover", s.agentTakeover)
	s.registerAgentRoutes(mux)
	if s.cfg.DiagnosticTraceDir != "" && s.cfg.Ingress.PeerUIDConfigured && s.diagnostic != nil {
		mux.HandleFunc("POST /api/diagnostic-traces", s.diagnosticTrace)
	}
	if s.cfg.ImageUploadMaxBytes > 0 {
		mux.HandleFunc("POST /api/session-images", s.stageSessionImage)
		mux.HandleFunc("POST /api/session-files", s.stageSessionFile)
		mux.HandleFunc("PUT /api/session-files", s.replaceSessionFileText)
	}
	mux.HandleFunc("GET /api/snapshot", s.snapshot)
	mux.HandleFunc("GET /ws", s.terminal)
	mux.HandleFunc("GET /terminal", s.index)
	mux.HandleFunc("GET /workspace", s.index)
	mux.HandleFunc("GET /file", s.index)
	mux.HandleFunc("GET /{$}", s.index)
	mux.HandleFunc("GET /index.html", s.index)
	mux.HandleFunc("GET /favicon.ico", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})
	mux.Handle("GET /", staticAssets(s.staticDir, s.assets))
	if s.cfg.Ingress.PeerUIDConfigured {
		return s.secure(mux)
	}
	return securityHeaders(requireCanonicalHost(s.listen, mux))
}
func (s *Server) index(w http.ResponseWriter, r *http.Request) {
	template, err := os.ReadFile(filepath.Join(s.staticDir, "index.html"))
	if err != nil || bytes.Count(template, []byte(styleNoncePlaceholder)) != 1 {
		http.Error(w, "terminal document unavailable", http.StatusInternalServerError)
		return
	}
	nonceBytes := make([]byte, 16)
	if _, err := rand.Read(nonceBytes); err != nil {
		http.Error(w, "terminal document unavailable", http.StatusInternalServerError)
		return
	}
	nonce := base64.RawStdEncoding.EncodeToString(nonceBytes)
	body := s.assets.versionedDocument(bytes.Replace(template, []byte(styleNoncePlaceholder), []byte(nonce), 1))
	if capability := s.speechCapability(); capability != nil && (r.URL.Path == "/" || r.URL.Path == "/terminal" || r.URL.Path == "/workspace") {
		data, _ := json.Marshal(capability)
		meta := `<meta name="persea-speech-to-text" content="` + html.EscapeString(string(data)) + `">`
		body = bytes.Replace(body, []byte("</head>"), []byte(meta+"</head>"), 1)
		w.Header().Set("Permissions-Policy", permissionsPolicyPrefix+"(self)")
	}
	// Without this tag the page keeps drafts in the browser and sends nothing.
	if s.composer.usable() && (r.URL.Path == "/" || r.URL.Path == "/terminal" || r.URL.Path == "/workspace") {
		// The state is what text written from here on follows, before the page
		// has read it.
		metaTag := []byte(`<meta name="persea-composer-retention-days" content="` + strconv.Itoa(s.cfg.ComposerRetentionDays) + `">` +
			`<meta name="persea-composer-etag" content="` + html.EscapeString(s.composer.etag()) + `">`)
		body = bytes.Replace(body, []byte("</head>"), append(metaTag, []byte("</head>")...), 1)
	}
	if s.cfg.FilePreviewURL != "" {
		metaTag := []byte(`<meta name="persea-file-preview-url" content="` + html.EscapeString(s.cfg.FilePreviewURL) + `">`)
		body = bytes.Replace(body, []byte("</head>"), append(metaTag, []byte("</head>")...), 1)
	}
	if s.cfg.UsageGaugeDir != "" {
		metaTag := []byte(`<meta name="persea-usage-gauge" content="1">`)
		body = bytes.Replace(body, []byte("</head>"), append(metaTag, []byte("</head>")...), 1)
	}
	if fbRealms := s.fileBrowserRealms(); len(fbRealms) > 0 {
		metaTag := []byte(`<meta name="persea-file-browser-realms" content="` + html.EscapeString(strings.Join(fbRealms, ",")) + `">`)
		body = bytes.Replace(body, []byte("</head>"), append(metaTag, []byte("</head>")...), 1)
	}
	if revRealms := s.reviewRealms(); len(revRealms) > 0 {
		metaTag := []byte(`<meta name="persea-review-realms" content="` + html.EscapeString(strings.Join(revRealms, ",")) + `">`)
		body = bytes.Replace(body, []byte("</head>"), append(metaTag, []byte("</head>")...), 1)
	}
	if noteRealms := s.noteRealms(); len(noteRealms) > 0 {
		metaTag := []byte(`<meta name="persea-note-realms" content="` + html.EscapeString(strings.Join(noteRealms, ",")) + `">`)
		body = bytes.Replace(body, []byte("</head>"), append(metaTag, []byte("</head>")...), 1)
		if notesRoot := filepath.Clean(s.effectiveNotesRoot()); notesRoot != "" && filepath.IsAbs(notesRoot) && notesRoot != "/" {
			rootTag := []byte(`<meta name="persea-notes-root" content="` + html.EscapeString(notesRoot) + `">`)
			body = bytes.Replace(body, []byte("</head>"), append(rootTag, []byte("</head>")...), 1)
		}
		if s.cfg.ImageUploadMaxBytes > 0 {
			maxTag := []byte(`<meta name="persea-note-image-max-bytes" content="` + strconv.Itoa(s.cfg.ImageUploadMaxBytes) + `">`)
			body = bytes.Replace(body, []byte("</head>"), append(maxTag, []byte("</head>")...), 1)
		}
	}
	if len(s.cfg.Realms) > 0 {
		metaTag := []byte(`<meta name="persea-ephemeral-api" content="1">`)
		body = bytes.Replace(body, []byte("</head>"), append(metaTag, []byte("</head>")...), 1)
	}
	csp := strings.Replace(baseContentSecurityPolicy, "style-src 'self'", "style-src 'self' 'nonce-"+nonce+"'", 1)
	// The query string is the CSP capability key and must stay byte-exact. A
	// workspace document hosts N unified xterm instances and needs exactly
	// what one needs: the same relaxation on the same key.
	if (r.URL.Path == "/terminal" || r.URL.Path == "/workspace") && r.URL.RawQuery == "engine=unified-dev" {
		csp += "; style-src-attr 'unsafe-inline'"
	}
	w.Header().Set("Content-Security-Policy", csp)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	if r.Method == http.MethodHead {
		w.WriteHeader(http.StatusOK)
		return
	}
	_, _ = w.Write(body)
}
func checkOriginForListen(listen string) func(*http.Request) bool {
	return func(r *http.Request) bool {
		if r.Host != listen {
			return false
		}
		o := r.Header.Get("Origin")
		return o == "" || o == "http://"+listen || o == "https://"+listen
	}
}
func requireCanonicalHost(listen string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != listen {
			http.Error(w, "invalid host", http.StatusBadRequest)
			return
		}
		next.ServeHTTP(w, r)
	})
}
func validateListenAddress(address string) error {
	host, p, err := net.SplitHostPort(address)
	if err != nil {
		return fmt.Errorf("invalid front-door listen address: %w", err)
	}
	ip := net.ParseIP(host)
	if ip == nil || !ip.IsLoopback() {
		return fmt.Errorf("front-door listen host must be loopback")
	}
	port, err := strconv.Atoi(p)
	if err != nil || port < 1 || port > 65535 {
		return fmt.Errorf("invalid port")
	}
	if address != net.JoinHostPort(ip.String(), strconv.Itoa(port)) {
		return fmt.Errorf("listen address must be canonical")
	}
	return nil
}
const permissionsPolicyPrefix = "accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone="

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Security-Policy", baseContentSecurityPolicy)
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Permissions-Policy", permissionsPolicyPrefix+"()")
		w.Header().Set("Strict-Transport-Security", "max-age=31536000")
		w.Header().Set("Cache-Control", "no-store")
		next.ServeHTTP(w, r)
	})
}
func writeControl(w io.Writer, c proto.Control) error {
	p, e := proto.MarshalControl(c)
	if e != nil {
		return e
	}
	return proto.WriteFrame(w, proto.FrameControl, p)
}
func readControlFrame(r io.Reader) (proto.Frame, error) {
	return proto.ReadFrameWithAdmission(r, func(t proto.FrameType, n uint32) error {
		if t != proto.FrameControl || n > proto.MaxControl {
			return fmt.Errorf("%w: unexpected frame 0x%02x (%d bytes)", proto.ErrInvalidFrame, byte(t), n)
		}
		return nil
	})
}

func readAllowedFrames(r io.Reader, allowed ...proto.FrameType) (proto.Frame, error) {
	return proto.ReadFrameWithAdmission(r, func(t proto.FrameType, _ uint32) error {
		for _, want := range allowed {
			if t == want {
				return nil
			}
		}
		return fmt.Errorf("%w: unexpected frame 0x%02x", proto.ErrInvalidFrame, byte(t))
	})
}

func helloCaps(c net.Conn) (proto.Control, error) {
	if e := writeControl(c, proto.Control{Type: "hello", V: 1}); e != nil {
		return proto.Control{}, e
	}
	f, e := readControlFrame(c)
	if e != nil || f.Type != proto.FrameControl {
		return proto.Control{}, fmt.Errorf("invalid broker hello")
	}
	m, e := proto.DecodeControl(f.Payload)
	if e != nil || m.Type != "hello_ok" || m.V != 1 {
		return proto.Control{}, fmt.Errorf("invalid broker hello")
	}
	return m, nil
}

func hello(c net.Conn) error {
	_, err := helloCaps(c)
	return err
}

type ctxBoundConn struct {
	net.Conn
	stop func() bool
}

func (c *ctxBoundConn) Close() error {
	if c.stop != nil {
		c.stop()
	}
	return c.Conn.Close()
}

func dial(path string, brokerUID uint32) (net.Conn, error) {
	return dialContext(context.Background(), path, brokerUID)
}

func dialContext(ctx context.Context, path string, brokerUID uint32) (net.Conn, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	deadline, hasDeadline := ctx.Deadline()
	if !hasDeadline {
		deadline = time.Now().Add(BrokerSetupTimeout)
	}
	dialCtx, cancel := context.WithDeadline(ctx, deadline)
	defer cancel()
	c, err := (&net.Dialer{}).DialContext(dialCtx, "unix", path)
	if err != nil {
		return nil, err
	}
	if err := c.SetDeadline(deadline); err != nil {
		c.Close()
		return nil, err
	}
	if err := unixcred.Verify(c, brokerUID); err != nil {
		c.Close()
		return nil, err
	}
	if ctx.Done() != nil {
		stop := context.AfterFunc(ctx, func() {
			_ = c.SetDeadline(time.Now())
		})
		return &ctxBoundConn{Conn: c, stop: stop}, nil
	}
	return c, nil
}

type realmInventoryResult struct {
	servers []proto.ServerInventory
	// scopes is true when the broker names the workspace of each quick shell.
	scopes bool
	err    error
	fetch  realmFetch
}

// realmFetch is when an inventory read fetched one realm, on inventoryClock.
// A fetch that started after another ended saw the realm later; two that
// overlap may have seen it in either order.
type realmFetch struct{ started, ended uint64 }

func fetchRealmInventory(realm config.Realm) realmInventoryResult {
	return fetchRealmInventoryCtx(context.Background(), realm)
}

func fetchRealmInventoryCtx(ctx context.Context, realm config.Realm) realmInventoryResult {
	c, err := dialContext(ctx, realm.Socket, realm.BrokerUID)
	if err != nil {
		return realmInventoryResult{err: err}
	}
	defer c.Close()
	caps, err := helloCaps(c)
	if err == nil {
		invReq := proto.Control{Type: "inventory"}
		if caps.HasCapability(proto.BrokerCapabilityAgentWitnessV3) {
			invReq.Mode = proto.BrokerCapabilityAgentWitnessV3
		} else if caps.HasCapability(proto.BrokerCapabilityAgentWitnessV2) {
			invReq.Mode = proto.BrokerCapabilityAgentWitnessV2
		} else if caps.HasCapability(proto.BrokerCapabilityAgentWitness) {
			invReq.Mode = proto.BrokerCapabilityAgentWitness
		}
		err = writeControl(c, invReq)
	}
	if err != nil {
		return realmInventoryResult{err: err}
	}
	f, err := readControlFrame(c)
	if err != nil || f.Type != proto.FrameControl {
		if err == nil {
			err = fmt.Errorf("invalid inventory response")
		}
		return realmInventoryResult{err: err}
	}
	m, err := proto.DecodeControl(f.Payload)
	if err != nil || m.Type != "inventory_ok" {
		if err == nil {
			err = fmt.Errorf("invalid inventory response")
		}
		return realmInventoryResult{err: err}
	}
	return realmInventoryResult{servers: m.Servers, scopes: caps.HasCapability(proto.BrokerCapabilityAgentWitnessV3)}
}

func (s *Server) inventory(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	turn := s.inventoryTurn.Add(1)
	results := make([]realmInventoryResult, len(s.cfg.Realms))
	var wg sync.WaitGroup
	wg.Add(len(s.cfg.Realms))
	for i, realm := range s.cfg.Realms {
		go func() {
			defer wg.Done()
			started := s.inventoryClock.Add(1)
			results[i] = fetchRealmInventory(realm)
			results[i].fetch = realmFetch{started, s.inventoryClock.Add(1)}
		}()
	}
	wg.Wait()

	views := make([]realmView, 0, len(s.cfg.Realms))
	all := []*sessionView{}
	frontTruncated := map[string]bool{}
	remaining := s.cfg.HandleCapacity / 3
	operator := ""
	if id, ok := identity(r); ok {
		operator = id.operator
	}
	expires := time.Now().Add(time.Duration(s.cfg.HandleTTLSeconds) * time.Second).UnixMilli()
	aliasByAuth := s.activeAliasMap()
	wsBySession := s.workspaceRefsBySession()
	for i, realm := range s.cfg.Realms {
		rv := realmView{Name: realm.Name, DisplayName: realm.DisplayLabel(), Servers: []serverView{}}
		result := results[i]
		if result.err != nil {
			rv.Error = result.err.Error()
			views = append(views, rv)
			continue
		}
		// Observe into the durable agent registry BEFORE handle-capacity
		// truncation so every valid session is recorded accurately.
		agentSummaries, _, _ := s.observeRealmAgentInventory(realm, result, result.fetch, aliasByAuth, wsBySession, nil)
		valid := true
		for _, bs := range result.servers {
			sv := serverView{Label: bs.Label, Status: bs.Status, Error: bs.Error, CanCreate: bs.CanCreate, CanStageImages: bs.CanStageImages, CanCreateEphemeral: bs.CanCreateEphemeral, Sessions: []*sessionView{}, EphemeralAgents: bindEphemeralAgents(realm, bs, result.scopes, agentSummaries)}
			for _, ss := range bs.Sessions {
				if remaining <= 0 {
					frontTruncated[realm.Name+"\x00"+bs.Label] = true
					break
				}
				if !ss.Authority.Valid() || ss.Authority.Realm != realm.Name || ss.Authority.Server != bs.Label || ss.Authority.UID != realm.BrokerUID {
					frontTruncated[realm.Name+"\x00"+bs.Label] = true
					continue
				}
				ha, x := s.handles.mint(ss.Authority, operator, "alias")
				if x != nil {
					rv.Error = x.Error()
					valid = false
					break
				}
				ho, x := s.handles.mint(ss.Authority, operator, "observe")
				if x != nil {
					rv.Error = x.Error()
					valid = false
					break
				}
				hc, x := s.handles.mint(ss.Authority, operator, "control")
				if x != nil {
					rv.Error = x.Error()
					valid = false
					break
				}
				meta, _, _ := s.sessionMetadata.lookup(realm.Name, bs.Label, ss.Name, &ss.Authority)
				authCopy := ss.Authority
				act := s.sessionActivityForSession(realm.Name, bs.Label, ss.Name, &authCopy)
				occ := bindAgentOccupant(ss.Agent)
				applyLiveSummaryToOccupant(occ, ss.Authority, agentSummaries)
				v := &sessionView{
					Handles:          capabilityHandles{Alias: ha, Observe: ho, Control: hc},
					Realm:            realm.Name,
					Server:           bs.Label,
					ServerStatus:     bs.Status,
					SessionID:        ss.Authority.SessionID,
					Name:             ss.Name,
					Width:            ss.Width,
					Height:           ss.Height,
					Attached:         ss.Attached,
					Activity:         ss.Activity,
					OutputActivity:   ss.OutputActivity,
					PaneCommand:      ss.PaneCommand,
					PanePath:         ss.PanePath,
					PanePathLossy:    ss.PanePathLossy,
					AlternateScreen:  ss.AlternateScreen,
					Authority:        ss.Authority,
					Role:             meta.Role,
					Note:             meta.Note,
					Protected:        meta.Protected,
					MetadataRevision: meta.Revision,
					AgentActive:      act.AgentActive,
					HumanPaused:      act.HumanPaused,
					ExpiresAt:        expires,
					Unified:          bindUnifiedSession(ss.Unified),
					Agent:            occ,
					authority:        ss.Authority,
				}
				if !s.cfg.Ingress.PeerUIDConfigured {
					v.Handle = ha
				}
				sv.Sessions = append(sv.Sessions, v)
				all = append(all, v)
				remaining--
			}
			sv.UnifiedDev = bindUnifiedDevLaunch(bs.UnifiedDev, sv.Sessions)
			if !valid {
				break
			}
			sv.complete = bs.Status == "ok" && bs.Error == "" && !frontTruncated[realm.Name+"\x00"+bs.Label]
			rv.Servers = append(rv.Servers, sv)
		}
		if !valid {
			rv.Servers = []serverView{}
		}
		views = append(views, rv)
	}
	if s.aliasErr != nil {
		http.Error(w, "alias_unavailable", http.StatusServiceUnavailable)
		return
	}
	live := make([]aliasSession, 0, len(all))
	complete := map[string]bool{}
	fetched := map[string]realmFetch{}
	for i, realm := range s.cfg.Realms {
		if results[i].err == nil {
			fetched[realm.Name] = results[i].fetch
		}
	}
	for _, rv := range views {
		for _, sv := range rv.Servers {
			if sv.complete {
				complete[rv.Name+"\x00"+sv.Label] = true
			}
		}
	}
	for _, v := range all {
		live = append(live, aliasSession{Authority: v.authority, Name: v.Name})
	}
	if s.sessionMetadata != nil && s.sessionMetadataErr == nil {
		s.sessionMetadata.reconcile(live)
	}
	response := map[string]any{"realms": views, "snapshot_expires_at": expires, "handle_ttl_seconds": s.cfg.HandleTTLSeconds, "image_upload": s.cfg.ImageUploadMaxBytes > 0}
	if revision, ok := s.inventoryEffects(turn, operator, live, complete, fetched); ok {
		response["favorites_revision"] = revision
	}
	if etag := s.composer.etag(); etag != "" {
		response["composer_etag"] = etag
	}
	records := s.aliases.list()
	for _, record := range records {
		for _, v := range all {
			if record.State == "active" && sameAuthority(record.Incarnation, v.authority) {
				v.Alias = record.DisplayAlias
				v.AliasState = record.State
			}
		}
	}
	response["aliases"] = records
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(response)
}

// inventoryEffects records what an inventory observed — alias and favorite
// reconciliation, Composer state and the session names — unless a newer inventory already
// did, and returns the operator's favorites revision.
func (s *Server) inventoryEffects(turn uint64, operator string, live []aliasSession, complete map[string]bool, fetched map[string]realmFetch) (uint64, bool) {
	s.inventoryEffectsMu.Lock()
	defer s.inventoryEffectsMu.Unlock()
	if turn <= s.inventoryEffectsTurn {
		record, available := s.currentDashboardPreferences(operator)
		return record.Revision, available && operator != ""
	}
	s.inventoryEffectsTurn = turn
	// Request order is not fetch order. A realm's view is applied only when
	// it was fetched after the last applied view of that realm ended; an
	// older or overlapping view is left out entirely, so it can neither
	// record names nor move or drop anything.
	if s.realmListsApplied == nil {
		s.realmListsApplied = map[string]uint64{}
	}
	stale := map[string]bool{}
	for realm, fetch := range fetched {
		if fetch.started < s.realmListsApplied[realm] {
			stale[realm] = true
		} else {
			s.realmListsApplied[realm] = fetch.ended
		}
	}
	if len(stale) > 0 {
		live = slices.DeleteFunc(slices.Clone(live), func(session aliasSession) bool { return stale[session.Authority.Realm] })
		for key := range complete {
			if realm, _, _ := strings.Cut(key, "\x00"); stale[realm] {
				delete(complete, key)
			}
		}
	}
	// Aliases are display names: a store that cannot record a change must not
	// hide the sessions. The list keeps the aliases as last saved.
	if err := s.aliases.reconcile(live, complete); err != nil {
		if !s.aliasDegraded.Swap(true) {
			frontLogf("component=frontdoor event=alias_store_degraded error=%q", err.Error())
		}
	} else if s.aliasDegraded.Swap(false) {
		frontLogf("component=frontdoor event=alias_store_recovered")
	}
	s.rememberSessionNames(live, complete)
	s.reconcileComposer(live, complete)
	return s.reconcileFavorites(operator, live, complete)
}

type inventorySessionName struct {
	name, server string
}

// rememberSessionNames records the names of an inventory's sessions. Runs
// under inventoryEffectsMu.
func (s *Server) rememberSessionNames(live []aliasSession, complete map[string]bool) {
	s.sessionNamesMu.Lock()
	defer s.sessionNamesMu.Unlock()
	names := make(map[string]inventorySessionName, len(live))
	for key, entry := range s.sessionNames {
		if !complete[entry.server] {
			names[key] = entry
		}
	}
	for _, session := range live {
		names[authorityKey(session.Authority)] = inventorySessionName{session.Name, session.Authority.Realm + "\x00" + session.Authority.Server}
	}
	s.sessionNames = names
}

func (s *Server) inventorySessionName(scope string) string {
	a, ok := dashboardScopeAuthority(scope)
	if !ok {
		return ""
	}
	return s.sessionNameForAuthority(a)
}

func (s *Server) sessionNameForAuthority(a proto.Authority) string {
	s.sessionNamesMu.Lock()
	defer s.sessionNamesMu.Unlock()
	return s.sessionNames[authorityKey(a)].name
}

func (s *Server) sessionIDsForName(realm, server, name string) []string {
	serverKey := realm + "\x00" + server
	s.sessionNamesMu.Lock()
	defer s.sessionNamesMu.Unlock()
	var ids []string
	for key, entry := range s.sessionNames {
		if entry.server != serverKey || entry.name != name {
			continue
		}
		// authorityKey format: realm\x00server\x00uid\x00kind\x00val\x00boot\x00pid\x00start\x00sessionID\x00created
		parts := strings.Split(key, "\x00")
		if len(parts) >= 9 && parts[8] != "" {
			ids = append(ids, parts[8])
		}
	}
	return ids
}

// reconcileFavorites moves the operator's favorites with their sessions and
// returns the favorites revision for the page. Like aliases, a store that
// cannot record a change never hides the sessions.
func (s *Server) reconcileFavorites(operator string, live []aliasSession, complete map[string]bool) (uint64, bool) {
	if operator == "" || s.dashboardPreferences == nil || s.dashboardPreferencesErr != nil {
		return 0, false
	}
	revision, err := s.dashboardPreferences.reconcile(operator, live, complete)
	if err != nil {
		if !s.favoritesDegraded.Swap(true) {
			frontLogf("component=frontdoor event=favorites_store_degraded error=%q", err.Error())
		}
		return revision, true
	}
	if s.favoritesDegraded.Swap(false) {
		frontLogf("component=frontdoor event=favorites_store_recovered")
	}
	return revision, true
}

const aliasRequestMaxBytes = 4096

func decodeAliasRequest(r *http.Request, dst any) error {
	b, err := io.ReadAll(io.LimitReader(r.Body, aliasRequestMaxBytes+1))
	if err != nil {
		return err
	}
	if len(b) > aliasRequestMaxBytes {
		return errors.New("request too large")
	}
	if !utf8.Valid(b) {
		return errors.New("invalid UTF-8")
	}
	if err := rejectAliasDuplicateKeys(b); err != nil {
		return err
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		return err
	}
	if err := dec.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		return errors.New("trailing request data")
	}
	return nil
}

func (s *Server) attachmentHandle(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.URL.RawQuery != "" {
		http.Error(w, "invalid attachment-handle request", http.StatusBadRequest)
		return
	}
	var req struct {
		Source  string `json:"source"`
		Purpose string `json:"purpose"`
	}
	if decodeAliasRequest(r, &req) != nil || !sourceBindingRE.MatchString(req.Source) || (req.Purpose != "observe" && req.Purpose != "control") {
		http.Error(w, "invalid attachment-handle request", http.StatusBadRequest)
		return
	}
	operator := ""
	if id, ok := identity(r); ok {
		operator = id.operator
	}
	authority, err := s.bindings.resolve(operator, req.Source)
	if err != nil {
		http.Error(w, "attachment source is unavailable", http.StatusGone)
		return
	}
	handle, err := s.handles.mint(authority, operator, req.Purpose)
	if err != nil {
		http.Error(w, "attachment handle is unavailable", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]string{"handle": handle})
}

func parseIfMatch(r *http.Request) (uint64, error) {
	v := r.Header.Get("If-Match")
	if len(v) < 3 || v[0] != '"' || v[len(v)-1] != '"' {
		return 0, errors.New("If-Match required")
	}
	n, err := strconv.ParseUint(v[1:len(v)-1], 10, 64)
	if err != nil || n == 0 {
		return 0, errors.New("invalid If-Match")
	}
	return n, nil
}

func writeAliasRecord(w http.ResponseWriter, status int, r AliasRecord) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("ETag", fmt.Sprintf("\"%d\"", r.Revision))
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(r)
}

func (s *Server) resolveAliasSession(r *http.Request, handle string) (aliasSession, error) {
	operator := ""
	if id, ok := identity(r); ok {
		operator = id.operator
	}
	var a proto.Authority
	var err error
	if s.cfg.Ingress.PeerUIDConfigured {
		a, err = s.handles.resolve(handle, operator, "alias")
	} else {
		a, err = s.handles.resolve(handle)
	}
	if err != nil {
		logRequestIngress(r, "capability")
		return aliasSession{}, err
	}
	realm, err := s.realmFor(a)
	if err != nil {
		return aliasSession{}, err
	}
	result := fetchRealmInventory(realm)
	if result.err != nil {
		return aliasSession{}, errAliasStoreUnavailable
	}
	live := []aliasSession{}
	complete := map[string]bool{}
	var target aliasSession
	for _, server := range result.servers {
		if server.Status != "ok" || server.Error != "" {
			continue
		}
		complete[realm.Name+"\x00"+server.Label] = true
		for _, session := range server.Sessions {
			if !session.Authority.Valid() || session.Authority.Realm != realm.Name || session.Authority.Server != server.Label || session.Authority.UID != realm.BrokerUID || session.Name == "" {
				complete[realm.Name+"\x00"+server.Label] = false
				continue
			}
			item := aliasSession{Authority: session.Authority, Name: session.Name}
			live = append(live, item)
			if sameAuthority(session.Authority, a) {
				target = item
			}
		}
	}
	if err := s.aliases.reconcile(live, complete); err != nil {
		return aliasSession{}, errAliasStoreUnavailable
	}
	// A target missing from a complete inventory has ended. When the inventory
	// is incomplete nobody can tell, so the request is unavailable, not gone.
	if !complete[a.Realm+"\x00"+a.Server] {
		return aliasSession{}, errAliasStoreUnavailable
	}
	if target.Name == "" {
		return aliasSession{}, errInvalidHandle
	}
	return target, nil
}

// createSessionStatus maps a broker refusal to a status code. Refusals are the
// broker's decision, never the front door's: the front door forwards a realm, a
// server label, and a name, and reports back what the realm's policy said. It
// deliberately does not pre-validate the name, so there is exactly one place
// where the grammar lives.
func createSessionStatus(code string) int {
	switch code {
	case "invalid_name", "invalid_size":
		return http.StatusBadRequest
	case "not_permitted":
		return http.StatusForbidden
	case "name_taken", "at_capacity", "slots_exhausted":
		return http.StatusConflict
	case "no_server", "server_unavailable":
		return http.StatusServiceUnavailable
	default:
		return http.StatusBadGateway
	}
}

// createSession asks one realm's broker to create a tmux session.
//
// The request carries a realm, a server label, a name, and optional bounded
// birth dimensions — never a command or working directory. Those live in broker
// configuration precisely so that no browser can choose what a new shell runs.
// Operator identity, CSRF, and rate limiting are already enforced by the
// secure() chain before this runs.
func (s *Server) createSession(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Realm   string `json:"realm"`
		Server  string `json:"server"`
		Name    string `json:"name"`
		Columns *int   `json:"columns,omitempty"`
		Rows    *int   `json:"rows,omitempty"`
	}
	if decodeAliasRequest(r, &req) != nil {
		http.Error(w, "invalid session request", http.StatusBadRequest)
		return
	}
	var realm config.Realm
	found := false
	for _, candidate := range s.cfg.Realms {
		if candidate.Name == req.Realm {
			realm, found = candidate, true
			break
		}
	}
	if !found || req.Server == "" || req.Name == "" {
		http.Error(w, "invalid session request", http.StatusBadRequest)
		return
	}
	if (req.Columns == nil) != (req.Rows == nil) {
		http.Error(w, "invalid session request", http.StatusBadRequest)
		return
	}
	reqCols, reqRows := 0, 0
	if req.Columns != nil && req.Rows != nil {
		reqCols, reqRows = *req.Columns, *req.Rows
		if !proto.ValidSessionCreateSize(reqCols, reqRows) {
			http.Error(w, "invalid session request", http.StatusBadRequest)
			return
		}
	}
	code, createdID, effCols, effRows, err := requestRealmSession(realm, req.Server, req.Name, reqCols, reqRows)
	if err != nil {
		logRequestIngress(r, "create_unreachable")
		http.Error(w, "the realm broker is unreachable", http.StatusServiceUnavailable)
		return
	}
	if code != "" {
		// The broker's message is written for the operator, but it is not echoed:
		// the code is a closed set the UI maps to its own copy, so a broker cannot
		// place arbitrary text on the page.
		http.Error(w, code, createSessionStatus(code))
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	resp := map[string]any{"realm": realm.Name, "server": req.Server, "name": req.Name, "session_id": createdID}
	if effCols > 0 && effRows > 0 {
		resp["columns"] = effCols
		resp["rows"] = effRows
	}
	_ = json.NewEncoder(w).Encode(resp)
}

// requestRealmSession returns an empty code on success, or the broker's refusal
// code. A transport or protocol failure is an error, never a silent refusal.
// Optional cols/rows are forwarded only when the broker advertised create_size
// in hello_ok so rolling upgrades with older brokers remain seamless.
func requestRealmSession(realm config.Realm, server, name string, cols, rows int) (string, string, int, int, error) {
	c, err := dial(realm.Socket, realm.BrokerUID)
	if err != nil {
		return "", "", 0, 0, err
	}
	defer c.Close()
	helloResp, err := helloCaps(c)
	if err != nil {
		return "", "", 0, 0, err
	}
	createMsg := proto.Control{Type: "create", ServerLabel: server, Name: name}
	if cols > 0 && rows > 0 && helloResp.HasCapability(proto.BrokerCapabilityCreateSize) {
		createMsg.Cols = cols
		createMsg.Rows = rows
	}
	if err = writeControl(c, createMsg); err != nil {
		return "", "", 0, 0, err
	}
	f, err := readControlFrame(c)
	if err != nil {
		return "", "", 0, 0, err
	}
	if f.Type != proto.FrameControl {
		return "", "", 0, 0, fmt.Errorf("invalid create response")
	}
	m, err := proto.DecodeControl(f.Payload)
	if err != nil {
		return "", "", 0, 0, err
	}
	switch m.Type {
	case "create_ok":
		return "", m.SessionID, m.Cols, m.Rows, nil
	case "create_refused":
		if m.Code == "" {
			return "", "", 0, 0, fmt.Errorf("refusal without a code")
		}
		return m.Code, "", 0, 0, nil
	default:
		return "", "", 0, 0, fmt.Errorf("unexpected create response %q", m.Type)
	}
}

// adoptSessionStatus maps a broker adoption refusal to a status code. Like
// creation, the judgement is the broker's; the front door only reports it.
func adoptSessionStatus(code string) int {
	switch code {
	case "not_permitted":
		return http.StatusForbidden
	case "blocked_alt_screen", "blocked_multi_pane", "blocked_multi_window", "adoption_in_progress":
		return http.StatusConflict
	case "session_gone":
		return http.StatusGone
	case "slots_exhausted", "unified_unavailable", "adoption_contended":
		return http.StatusServiceUnavailable
	default:
		return http.StatusBadGateway
	}
}

// adoptSession asks one realm's broker to adopt an existing tmux session into
// the unified journal. The request carries identity and an optional bounded
// history row count, never a command, directory, or geometry. It is
// idempotent: adopting an already-open session succeeds without recapturing.
// Operator identity, CSRF, and rate limiting are already enforced by the
// secure() chain before this runs.
func (s *Server) adoptSession(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Realm       string           `json:"realm"`
		Server      string           `json:"server"`
		SessionID   string           `json:"session_id"`
		HistoryRows *int             `json:"history_rows"`
		Authority   *proto.Authority `json:"authority"`
	}
	if decodeAliasRequest(r, &req) != nil {
		http.Error(w, "invalid adoption request", http.StatusBadRequest)
		return
	}
	var realm config.Realm
	found := false
	for _, candidate := range s.cfg.Realms {
		if candidate.Name == req.Realm {
			realm, found = candidate, true
			break
		}
	}
	if !found || req.Server == "" || req.SessionID == "" || req.HistoryRows != nil && (*req.HistoryRows < 0 || *req.HistoryRows > proto.AdoptionHistoryMaxRows) {
		http.Error(w, "invalid adoption request", http.StatusBadRequest)
		return
	}
	if req.Authority != nil && (!req.Authority.Valid() || req.Authority.Realm != req.Realm || req.Authority.Server != req.Server || req.Authority.SessionID != req.SessionID) {
		http.Error(w, "invalid adoption request", http.StatusBadRequest)
		return
	}
	code, err := requestRealmAdoption(realm, req.Server, req.SessionID, req.HistoryRows, req.Authority)
	if err != nil {
		logRequestIngress(r, "adopt_unreachable")
		http.Error(w, "the realm broker is unreachable", http.StatusServiceUnavailable)
		return
	}
	if code != "" {
		// The code is a closed set the UI maps to its own copy; broker text is
		// never echoed (same rule as creation).
		http.Error(w, code, adoptSessionStatus(code))
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(map[string]string{"realm": realm.Name, "server": req.Server, "session_id": req.SessionID})
}

// requestRealmAdoption returns an empty code on success, or the broker's
// refusal code. A transport or protocol failure is an error, never a silent
// refusal.
func requestRealmAdoption(realm config.Realm, server, sessionID string, historyRows *int, authority *proto.Authority) (string, error) {
	c, err := dial(realm.Socket, realm.BrokerUID)
	if err != nil {
		return "", err
	}
	defer c.Close()
	if err = hello(c); err != nil {
		return "", err
	}
	if err = writeControl(c, proto.Control{Type: "adopt", ServerLabel: server, SessionID: sessionID, HistoryRows: historyRows, Authority: authority}); err != nil {
		return "", err
	}
	f, err := readControlFrame(c)
	if err != nil {
		return "", err
	}
	if f.Type != proto.FrameControl {
		return "", fmt.Errorf("invalid adopt response")
	}
	m, err := proto.DecodeControl(f.Payload)
	if err != nil {
		return "", err
	}
	switch m.Type {
	case "adopt_ok":
		return "", nil
	case "adopt_refused":
		if m.Code == "" {
			return "", fmt.Errorf("refusal without a code")
		}
		return m.Code, nil
	default:
		return "", fmt.Errorf("unexpected adopt response %q", m.Type)
	}
}

func refitSessionStatus(code string) int {
	switch code {
	case "not_permitted":
		return http.StatusForbidden
	case "bad_refit":
		return http.StatusBadRequest
	case "stale_target", "session_gone":
		return http.StatusGone
	case "blocked_alt_screen", "refit_in_progress":
		return http.StatusConflict
	case "slots_exhausted", "unified_unavailable":
		return http.StatusServiceUnavailable
	default:
		return http.StatusBadGateway
	}
}

// refitSession submits one explicit out-of-band generation refit. Source is a
// short-lived exact binding, not a name; columns, an optional row count and
// the controller operation token are the only browser inputs. No attachment
// frame carries width. Rows 0 (or absent) keeps the predecessor's rows; a
// given row count obeys the closed row policy and is rejected, never clamped.
func (s *Server) refitSession(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.URL.RawQuery != "" {
		http.Error(w, "invalid refit request", http.StatusBadRequest)
		return
	}
	var req struct {
		Source    string `json:"source"`
		Columns   int    `json:"columns"`
		Rows      int    `json:"rows"`
		Operation string `json:"operation"`
	}
	if decodeAliasRequest(r, &req) != nil || !sourceBindingRE.MatchString(req.Source) || req.Columns < 20 || req.Columns > 300 ||
		(req.Rows != 0 && !terminal.ValidVerticalFit(req.Columns, req.Rows)) || !sourceBindingRE.MatchString(req.Operation) {
		http.Error(w, "invalid refit request", http.StatusBadRequest)
		return
	}
	operator := ""
	if id, ok := identity(r); ok {
		operator = id.operator
	}
	authority, err := s.bindings.resolve(operator, req.Source)
	if err != nil {
		http.Error(w, "stale_target", http.StatusGone)
		return
	}
	var realm config.Realm
	found := false
	for _, candidate := range s.cfg.Realms {
		if candidate.Name == authority.Realm {
			realm, found = candidate, true
			break
		}
	}
	if !found {
		http.Error(w, "not_permitted", http.StatusForbidden)
		return
	}
	successor, rows, code, stage, class, err := requestRealmRefit(realm, authority, req.Columns, req.Rows, req.Operation)
	if err != nil {
		logRequestIngress(r, "refit_unreachable")
		http.Error(w, "the realm broker is unreachable", http.StatusServiceUnavailable)
		return
	}
	if code != "" {
		if code == "refit_faulted" && stage != "" {
			frontLogf("component=frontdoor event=refit_failure code=%q stage=%q class=%q realm=%q server=%q session=%q", code, stage, class, authority.Realm, authority.Server, authority.SessionID)
		}
		http.Error(w, code, refitSessionStatus(code))
		return
	}
	w.Header().Set("Content-Type", "application/json")
	// rows is always present: the row count the successor was actually built
	// with (the request's, or the predecessor's echoed by the broker).
	_ = json.NewEncoder(w).Encode(map[string]any{"operation": req.Operation, "columns": req.Columns, "rows": rows, "successor_source": successor})
}

// requestRealmRefit forwards one refit to the realm broker. rows 0 means "keep
// the predecessor's rows"; the broker echoes the rows it applied, which must be
// the requested count when one was given and a positive count otherwise.
func requestRealmRefit(realm config.Realm, authority proto.Authority, columns, rows int, operation string) (string, int, string, proto.RefitFailureStage, proto.RefitFailureClass, error) {
	c, err := dial(realm.Socket, realm.BrokerUID)
	if err != nil {
		return "", 0, "", "", "", err
	}
	defer c.Close()
	if err = hello(c); err != nil {
		return "", 0, "", "", "", err
	}
	if err = writeControl(c, proto.Control{Type: "refit", Authority: &authority, Cols: columns, Rows: rows, ID: operation}); err != nil {
		return "", 0, "", "", "", err
	}
	f, err := readControlFrame(c)
	if err != nil {
		return "", 0, "", "", "", err
	}
	if f.Type != proto.FrameControl {
		return "", 0, "", "", "", fmt.Errorf("invalid refit response")
	}
	m, err := proto.DecodeControl(f.Payload)
	if err != nil {
		return "", 0, "", "", "", err
	}
	switch m.Type {
	case "refit_ok":
		rowsMatch := m.Rows == rows
		if rows == 0 {
			rowsMatch = m.Rows > 0 && m.Rows <= 1000
		}
		if m.ID != operation || m.Cols != columns || !rowsMatch || !sourceBindingRE.MatchString(m.Successor) || m.RefitStage != "" || m.RefitClass != "" {
			return "", 0, "", "", "", fmt.Errorf("mismatched refit response")
		}
		return m.Successor, m.Rows, "", "", "", nil
	case "refit_refused":
		if m.Code == "" || m.ID != operation {
			return "", 0, "", "", "", fmt.Errorf("invalid refit refusal")
		}
		hasStage, hasClass := m.RefitStage != "", m.RefitClass != ""
		validFatalMetadata := hasStage && hasClass && proto.IsRefitFailureStage(m.RefitStage) && proto.IsRefitFailureClass(m.RefitClass)
		if (m.Code == "refit_faulted" && !validFatalMetadata) || (m.Code != "refit_faulted" && (hasStage || hasClass)) {
			return "", 0, "", "", "", fmt.Errorf("invalid refit failure metadata")
		}
		return "", 0, m.Code, m.RefitStage, m.RefitClass, nil
	default:
		return "", 0, "", "", "", fmt.Errorf("unexpected refit response %q", m.Type)
	}
}

func writeAliasError(w http.ResponseWriter, code string, status int, current AliasRecord) {
	w.Header().Set("Cache-Control", "no-store")
	if current.AliasID != "" {
		w.Header().Set("ETag", fmt.Sprintf("\"%d\"", current.Revision))
		// Refusals have a plain code body. This bounded JSON header lets the
		// editor show the winning record without mixing server text into copy.
		if b, err := json.Marshal(current); err == nil {
			// Fetch reads header bytes as Latin-1. JSON escapes preserve alias
			// characters, including supplementary characters, on every device.
			var header strings.Builder
			for _, char := range string(b) {
				if char < utf8.RuneSelf {
					header.WriteByte(byte(char))
				} else {
					for _, unit := range utf16.Encode([]rune{char}) {
						fmt.Fprintf(&header, "\\u%04x", unit)
					}
				}
			}
			w.Header().Set("X-Persea-Alias-Record", header.String())
		}
	}
	http.Error(w, code, status)
}

func aliasMutationError(w http.ResponseWriter, err error, current AliasRecord) bool {
	if err == nil {
		return false
	}
	code, status := "alias_unavailable", http.StatusServiceUnavailable
	switch {
	case errors.Is(err, errAliasValidation):
		code, status = "alias_invalid", http.StatusBadRequest
	case errors.Is(err, errAliasInUse):
		code, status = "alias_in_use", http.StatusConflict
	case errors.Is(err, errAliasExists):
		code, status = "alias_exists", http.StatusConflict
	case errors.Is(err, errAliasConflict):
		code, status = "alias_changed", http.StatusConflict
	case errors.Is(err, errAliasNotFound):
		code, status = "alias_not_found", http.StatusNotFound
	}
	writeAliasError(w, code, status, current)
	return true
}

func (s *Server) createAlias(w http.ResponseWriter, r *http.Request) {
	if s.aliasErr != nil {
		writeAliasError(w, "alias_unavailable", http.StatusServiceUnavailable, AliasRecord{})
		return
	}
	var req struct {
		DisplayAlias string `json:"display_alias"`
		Handle       string `json:"handle"`
	}
	if decodeAliasRequest(r, &req) != nil {
		writeAliasError(w, "alias_invalid", http.StatusBadRequest, AliasRecord{})
		return
	}
	if _, err := normalizeAlias(req.DisplayAlias); err != nil {
		aliasMutationError(w, err, AliasRecord{})
		return
	}
	target, err := s.resolveAliasSession(r, req.Handle)
	if err != nil {
		if errors.Is(err, errAliasStoreUnavailable) {
			aliasMutationError(w, err, AliasRecord{})
		} else {
			writeAliasError(w, "session_gone", http.StatusGone, AliasRecord{})
		}
		return
	}
	record, err := s.aliases.create(req.DisplayAlias, target)
	if !aliasMutationError(w, err, record) {
		writeAliasRecord(w, http.StatusCreated, record)
	}
}

func (s *Server) updateAlias(w http.ResponseWriter, r *http.Request) {
	if s.aliasErr != nil {
		writeAliasError(w, "alias_unavailable", http.StatusServiceUnavailable, AliasRecord{})
		return
	}
	revision, err := parseIfMatch(r)
	if err != nil {
		writeAliasError(w, "alias_changed", http.StatusPreconditionFailed, AliasRecord{})
		return
	}
	var req struct {
		DisplayAlias string `json:"display_alias"`
	}
	if decodeAliasRequest(r, &req) != nil {
		writeAliasError(w, "alias_invalid", http.StatusBadRequest, AliasRecord{})
		return
	}
	record, err := s.aliases.update(r.PathValue("id"), req.DisplayAlias, revision)
	if !aliasMutationError(w, err, record) {
		writeAliasRecord(w, http.StatusOK, record)
	}
}

func (s *Server) deleteAlias(w http.ResponseWriter, r *http.Request) {
	if s.aliasErr != nil {
		writeAliasError(w, "alias_unavailable", http.StatusServiceUnavailable, AliasRecord{})
		return
	}
	revision, err := parseIfMatch(r)
	if err != nil {
		writeAliasError(w, "alias_changed", http.StatusPreconditionFailed, AliasRecord{})
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, 1))
	if err != nil || len(body) != 0 {
		writeAliasError(w, "alias_invalid", http.StatusBadRequest, AliasRecord{})
		return
	}
	record, err := s.aliases.delete(r.PathValue("id"), revision)
	if !aliasMutationError(w, err, record) {
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusNoContent)
	}
}

func (s *Server) realmFor(a proto.Authority) (config.Realm, error) {
	for _, r := range s.cfg.Realms {
		if r.Name == a.Realm {
			return r, nil
		}
	}
	return config.Realm{}, errInvalidHandle
}
func (s *Server) brokerRequest(a proto.Authority, request proto.Control) (net.Conn, error) {
	c, _, err := s.brokerRequestCtx(context.Background(), a, request)
	return c, err
}

// brokerRequestCtx opens a broker connection bounded by ctx, runs hello, and
// writes request. The returned bool reports whether request bytes were written
// (or attempted) on the socket, so callers handling non-idempotent input know
// whether delivery may have occurred before a transport error.
func (s *Server) brokerRequestCtx(ctx context.Context, a proto.Authority, request proto.Control) (net.Conn, bool, error) {
	r, e := s.realmFor(a)
	if e != nil {
		return nil, false, e
	}
	c, e := dialContext(ctx, r.Socket, r.BrokerUID)
	if e != nil {
		return nil, false, e
	}
	if e = hello(c); e != nil {
		c.Close()
		return nil, false, e
	}
	if e = writeControl(c, request); e != nil {
		c.Close()
		return nil, true, e
	}
	return c, true, nil
}
func parseSnapshotDepth(r *http.Request) (int, error) {
	values, present := r.URL.Query()["depth"]
	if !present {
		return 0, nil
	}
	if len(values) != 1 || values[0] == "" {
		return 0, fmt.Errorf("invalid depth")
	}
	depth, err := strconv.Atoi(values[0])
	if err != nil || depth <= 0 {
		return 0, fmt.Errorf("invalid depth")
	}
	return depth, nil
}

func (s *Server) snapshot(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	depth, err := parseSnapshotDepth(r)
	if err != nil {
		http.Error(w, "invalid depth", http.StatusBadRequest)
		return
	}
	operator := ""
	if id, ok := identity(r); ok {
		operator = id.operator
	}
	var a proto.Authority
	if s.cfg.Ingress.PeerUIDConfigured {
		if r.URL.RawQuery != "" {
			deny(w, "capability", 0)
			return
		}
		handle, ok := one(r.Header, "X-Persea-Handle")
		if !ok {
			logRequestIngress(r, "capability")
			http.Error(w, "stale snapshot", http.StatusGone)
			return
		}
		a, err = s.handles.resolve(handle, operator, "observe")
	} else {
		a, err = s.handles.resolve(r.URL.Query().Get("handle"))
	}
	if err != nil {
		logRequestIngress(r, "capability")
		http.Error(w, "stale snapshot", http.StatusGone)
		return
	}
	c, err := s.brokerRequest(a, proto.Control{Type: "snapshot", Authority: &a, Depth: depth})
	if err != nil {
		http.Error(w, "broker unavailable", http.StatusBadGateway)
		return
	}
	defer c.Close()
	meta, data, bounded, err := readSnapshot(c)
	if err != nil {
		if meta.Code == "stale_target" {
			http.Error(w, meta.Code, http.StatusGone)
			return
		}
		http.Error(w, "invalid snapshot", http.StatusBadGateway)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"text": string(data), "truncated": meta.Truncated || bounded,
		"alternate_on": meta.Alternate, "width": meta.Width, "height": meta.Height,
		"pane": meta.Pane, "frozen_at": meta.FrozenAt, "depth": meta.Depth, "history_rows": *meta.HistoryRows,
	})
}

func readSnapshot(r io.Reader) (proto.Control, []byte, bool, error) {
	first, err := readControlFrame(r)
	if err != nil || first.Type != proto.FrameControl {
		return proto.Control{}, nil, false, fmt.Errorf("invalid snapshot metadata")
	}
	meta, err := proto.DecodeControl(first.Payload)
	if err != nil {
		return proto.Control{}, nil, false, err
	}
	if meta.Type == "error" {
		return meta, nil, false, fmt.Errorf("snapshot error: %s", meta.Code)
	}
	if meta.Type != "snapshot_ok" || meta.Width < 1 || meta.Height < 1 || meta.Pane == "" || meta.FrozenAt <= 0 || meta.Depth < 1 || meta.Depth > SnapshotLineLimit || meta.HistoryRows == nil || *meta.HistoryRows < 0 || *meta.HistoryRows > meta.Depth {
		return meta, nil, false, fmt.Errorf("invalid snapshot metadata")
	}
	data := []byte{}
	bounded := false
	for {
		frame, err := readAllowedFrames(r, proto.FrameData, proto.FrameControl)
		if err != nil {
			return meta, nil, bounded, err
		}
		switch frame.Type {
		case proto.FrameData:
			data = append(data, frame.Payload...)
			data, bounded = boundFrontSnapshot(data, bounded, meta.Depth+meta.Height)
		case proto.FrameControl:
			end, err := proto.DecodeControl(frame.Payload)
			if err != nil || end.Type != "snapshot_end" {
				return meta, nil, bounded, fmt.Errorf("invalid snapshot terminator")
			}
			historyRows := returnedSnapshotHistoryRows(data, meta.Height, meta.Depth)
			meta.HistoryRows = &historyRows
			return meta, data, bounded, nil
		default:
			return meta, nil, bounded, fmt.Errorf("invalid snapshot frame")
		}
	}
}

func boundFrontSnapshot(p []byte, already bool, lineCap int) ([]byte, bool) {
	truncated := already
	if len(p) > SnapshotByteLimit {
		p = p[len(p)-SnapshotByteLimit:]
		if i := bytes.IndexByte(p, '\n'); i >= 0 {
			p = p[i+1:]
		}
		truncated = true
	}
	lines := bytes.Split(p, []byte{'\n'})
	if len(lines) > lineCap+1 {
		lines = lines[len(lines)-(lineCap+1):]
		p = bytes.Join(lines, []byte{'\n'})
		truncated = true
	}
	return p, truncated
}

func returnedSnapshotHistoryRows(data []byte, height, depth int) int {
	rows := bytes.Count(data, []byte{'\n'})
	if len(data) > 0 && data[len(data)-1] != '\n' {
		rows++
	}
	rows -= height
	if rows < 0 {
		return 0
	}
	if rows > depth {
		return depth
	}
	return rows
}

// The browser link uses permessage-deflate, negotiated when the browser
// offers it, with no context takeover: each message is compressed on its own.
// Only binary attachment messages of at least compressMinBytes are compressed
// (full-history replays and large output); liveness, flow, refusal and input
// results, and small output stay plain. Level 1 keeps the cost near 10 ms of
// one core per MB of terminal output, which shrinks 3–4×. The flow window
// still counts decoded bytes, so a window means the same parse and render
// work in the browser; compression only shortens the wire bytes ahead of a
// PONG.
const compressMinBytes = 1 << 10

// readWSMessage reads one browser message. The connection's read limit
// counts wire bytes; a compressed message is also bounded by its decoded
// size, so a small message cannot inflate past proto.MaxAttachment. Either
// overflow closes with 1009 (message too big), as gorilla does for the wire
// limit.
func readWSMessage(ws *websocket.Conn) (int, []byte, error) {
	kind, reader, err := ws.NextReader()
	if err != nil {
		return kind, nil, err
	}
	payload, err := io.ReadAll(io.LimitReader(reader, proto.MaxAttachment+1))
	if err == nil && len(payload) > proto.MaxAttachment {
		_ = ws.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseMessageTooBig, ""), time.Now().Add(time.Second))
		err = websocket.ErrReadLimit
	}
	return kind, payload, err
}

type wsWrite struct {
	kind    int
	payload []byte
	result  chan error
}

func wsWritePump(ws *websocket.Conn, writes <-chan wsWrite, stop <-chan struct{}, done chan<- struct{}) {
	defer close(done)
	ticker := time.NewTicker(WSPingInterval)
	defer ticker.Stop()
	for {
		select {
		case <-stop:
			return
		case request := <-writes:
			_ = ws.SetWriteDeadline(time.Now().Add(WSWriteTimeout))
			ws.EnableWriteCompression(request.kind == websocket.BinaryMessage && len(request.payload) >= compressMinBytes)
			err := ws.WriteMessage(request.kind, request.payload)
			request.result <- err
			if err != nil {
				return
			}
		case <-ticker.C:
			if err := ws.WriteControl(websocket.PingMessage, nil, time.Now().Add(WSWriteTimeout)); err != nil {
				return
			}
		}
	}
}

func writeWS(writes chan<- wsWrite, writerDone <-chan struct{}, kind int, payload []byte) error {
	request := wsWrite{kind: kind, payload: append([]byte(nil), payload...), result: make(chan error, 1)}
	select {
	case writes <- request:
	case <-writerDone:
		return errors.New("websocket writer closed")
	}
	select {
	case err := <-request.result:
		return err
	case <-writerDone:
		return errors.New("websocket writer closed")
	}
}

type wsOutbound struct {
	kind     int
	payload  []byte
	flowSize int
}

// relayWSWriter decouples the handleWS relay select loop from slow WebSocket
// writes so inbound flow ACKs, liveness PINGs, INPUT, control displacement,
// and deadline timers stay responsive while wsWritePump is writing to a slow
// or stalled peer. Owned solely by the relay loop goroutine.
type relayWSWriter struct {
	writes                 chan<- wsWrite
	writerDone             <-chan struct{}
	results                chan error
	onAttachmentDispatched func(size int)
	inFlight               bool
	pendingPriority        []wsOutbound
	pendingFrames          []wsOutbound
}

func newRelayWSWriter(writes chan<- wsWrite, writerDone <-chan struct{}, onAttachmentDispatched func(size int)) *relayWSWriter {
	return &relayWSWriter{
		writes:                 writes,
		writerDone:             writerDone,
		results:                make(chan error, 1),
		onAttachmentDispatched: onAttachmentDispatched,
	}
}

func (r *relayWSWriter) canAcceptAttachment() bool {
	return len(r.pendingFrames) == 0
}

func (r *relayWSWriter) enqueuePriority(kind int, payload []byte) bool {
	if len(r.pendingPriority) >= maxPendingWSControl {
		return false
	}
	r.pendingPriority = append(r.pendingPriority, wsOutbound{kind: kind, payload: append([]byte(nil), payload...)})
	return r.pump()
}

func (r *relayWSWriter) enqueueAttachment(kind int, payload []byte) bool {
	r.pendingFrames = append(r.pendingFrames, wsOutbound{kind: kind, payload: append([]byte(nil), payload...), flowSize: len(payload)})
	return r.pump()
}

func (r *relayWSWriter) onResult(err error) bool {
	r.inFlight = false
	if err != nil {
		return false
	}
	return r.pump()
}

func (r *relayWSWriter) pump() bool {
	if r.inFlight {
		return true
	}
	var next wsOutbound
	if len(r.pendingPriority) > 0 {
		next = r.pendingPriority[0]
		copy(r.pendingPriority, r.pendingPriority[1:])
		r.pendingPriority[len(r.pendingPriority)-1] = wsOutbound{}
		r.pendingPriority = r.pendingPriority[:len(r.pendingPriority)-1]
	} else if len(r.pendingFrames) > 0 {
		next = r.pendingFrames[0]
		copy(r.pendingFrames, r.pendingFrames[1:])
		r.pendingFrames[len(r.pendingFrames)-1] = wsOutbound{}
		r.pendingFrames = r.pendingFrames[:len(r.pendingFrames)-1]
	} else {
		return true
	}
	select {
	case <-r.writerDone:
		return false
	default:
	}
	// Record attachment flow accounting and arm stall detection only when the
	// frame is actually handed to wsWritePump, never while queued behind an
	// earlier write, so a browser cannot ACK output before it has been sent.
	if next.flowSize > 0 && r.onAttachmentDispatched != nil {
		r.onAttachmentDispatched(next.flowSize)
	}
	r.inFlight = true
	select {
	case r.writes <- wsWrite{kind: next.kind, payload: next.payload, result: r.results}:
		return true
	case <-r.writerDone:
		r.inFlight = false
		return false
	}
}

func (r *relayWSWriter) closeWithFrame(code int, reason string) {
	deadline := time.NewTimer(wsCloseFlushTimeout)
	defer stopTimer(deadline)
	waitWrite := func() bool {
		select {
		case err := <-r.results:
			r.inFlight = false
			return err == nil
		case <-r.writerDone:
			r.inFlight = false
			return false
		case <-deadline.C:
			return false
		}
	}
	if r.inFlight && !waitWrite() {
		return
	}
	// Flush any already-queued priority transport frames (such as settled
	// PERSEA-INPUT/1 results) within the close deadline before sending CLOSE
	// so known input outcomes are not turned into uncertain deliveries.
	for len(r.pendingPriority) > 0 {
		next := r.pendingPriority[0]
		copy(r.pendingPriority, r.pendingPriority[1:])
		r.pendingPriority[len(r.pendingPriority)-1] = wsOutbound{}
		r.pendingPriority = r.pendingPriority[:len(r.pendingPriority)-1]
		select {
		case <-r.writerDone:
			return
		default:
		}
		select {
		case r.writes <- wsWrite{kind: next.kind, payload: next.payload, result: r.results}:
			r.inFlight = true
		case <-r.writerDone:
			return
		case <-deadline.C:
			return
		}
		if !waitWrite() {
			return
		}
	}
	select {
	case <-r.writerDone:
		return
	default:
	}
	payload := websocket.FormatCloseMessage(code, reason)
	select {
	case r.writes <- wsWrite{kind: websocket.CloseMessage, payload: payload, result: r.results}:
	case <-r.writerDone:
		return
	case <-deadline.C:
		return
	}
	select {
	case <-r.results:
	case <-r.writerDone:
	case <-deadline.C:
	}
}

func (r *relayWSWriter) closeWithReason(reason string) {
	r.closeWithFrame(websocket.CloseInternalServerErr, reason)
}

func writeWSJSON(writes chan<- wsWrite, writerDone <-chan struct{}, value any) error {
	payload, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return writeWS(writes, writerDone, websocket.TextMessage, payload)
}

type wsRead struct {
	kind    int
	payload []byte
	err     error
}

func orderlyWebSocketClose(err error) bool {
	var closeErr *websocket.CloseError
	return errors.As(err, &closeErr) && (closeErr.Code == websocket.CloseNormalClosure || closeErr.Code == websocket.CloseGoingAway)
}

func wsReadPump(ws *websocket.Conn, reads chan<- wsRead, done <-chan struct{}) {
	for {
		kind, payload, err := readWSMessage(ws)
		select {
		case reads <- wsRead{kind: kind, payload: payload, err: err}:
		case <-done:
			return
		}
		if err != nil {
			return
		}
	}
}

func brokerReadPump(c io.Reader, frames chan<- readBrokerFrame, done <-chan struct{}) {
	for {
		frame, err := readAllowedFrames(c, proto.FrameControl, proto.FrameData, proto.FrameAttachment)
		select {
		case frames <- readBrokerFrame{frame: frame, err: err}:
		case <-done:
			return
		}
		if err != nil {
			return
		}
	}
}

type readBrokerFrame struct {
	frame proto.Frame
	err   error
}

func stopTimer(timer *time.Timer) {
	if !timer.Stop() {
		select {
		case <-timer.C:
		default:
		}
	}
}

// If the actual arm occurs A after the before sample B, the after sample proves
// A-B <= reservation. Arming for expiry-B-reservation therefore establishes
// actual deadline <= A+expiry-B-reservation <= expiry.
func browserProofArmDuration(expiry, before time.Time) (time.Duration, bool) {
	remaining := expiry.Sub(before)
	if remaining <= browserProofArmReservation {
		return 0, false
	}
	return remaining - browserProofArmReservation, true
}

func browserProofArmProven(before, after, expiry time.Time) bool {
	if after.Before(before) || !after.Before(expiry) {
		return false
	}
	return after.Sub(before) <= browserProofArmReservation
}

func newBrowserProofTimer(expiry time.Time, now func() time.Time) (*time.Timer, bool) {
	before := now()
	duration, ok := browserProofArmDuration(expiry, before)
	if !ok {
		return nil, false
	}
	timer := time.NewTimer(duration)
	if !browserProofArmProven(before, now(), expiry) {
		stopTimer(timer)
		return timer, false
	}
	return timer, true
}

func advanceBrowserProof(timer *time.Timer, expiry *time.Time, receipt time.Time, timeout time.Duration, now func() time.Time) bool {
	if timeout <= 0 || !receipt.Before(*expiry) {
		return false
	}
	newExpiry := receipt.Add(timeout)
	stopTimer(timer)
	*expiry = newExpiry
	before := now()
	duration, ok := browserProofArmDuration(newExpiry, before)
	if !ok {
		return false
	}
	timer.Reset(duration)
	if !browserProofArmProven(before, now(), newExpiry) {
		stopTimer(timer)
		return false
	}
	return true
}

func (s *Server) terminal(w http.ResponseWriter, r *http.Request) {
	protocolRequest, takeover, validTakeoverProtocol := takeoverProtocolRequest(r)
	if !validTakeoverProtocol {
		http.Error(w, "invalid mode", http.StatusBadRequest)
		return
	}
	r = protocolRequest
	var mode string
	engine := ""
	historyRows := terminal.DefaultHistoryRows
	var resume *proto.Resume
	var a proto.Authority
	var err error
	operator := ""
	offeredHandle := ""
	reclaimHandle := ""
	if !s.cfg.Ingress.PeerUIDConfigured {
		deny(w, "capability", 0)
		return
	} else {
		if r.URL.RawQuery != "" {
			deny(w, "capability", 0)
			return
		}
		wa, valid := parseWSAuthorityPolicy(r, !isHermetic(s.cfg.Ingress))
		mode = wa.mode
		engine = wa.engine
		historyRows = wa.history
		resume = wa.resume
		if !valid {
			logRequestIngress(r, "capability")
			http.Error(w, "invalid mode", 400)
			return
		}
		csrf, ok := csrfFromRequest(r)
		if !ok || subtle.ConstantTimeCompare([]byte(csrf), []byte(wa.csrf)) != 1 {
			deny(w, "csrf", 0)
			return
		}
		id, ok := identity(r)
		if !ok || r.Header.Get("Origin") != id.origin {
			deny(w, "origin", 0)
			return
		}
		operator = id.operator
		offeredHandle = wa.handle
		if takeover {
			if mode != "control" {
				http.Error(w, "invalid mode", http.StatusBadRequest)
				return
			}
			a, reclaimHandle, err = s.consumeTakeoverHandle(wa.handle, operator)
		} else {
			a, err = s.handles.consume(wa.handle, operator, mode)
		}
	}
	if err != nil {
		if s.cfg.Ingress.PeerUIDConfigured {
			logRequestIngress(r, "capability_replay")
		}
		s.logTerminalFailure("stale_snapshot", nil)
		http.Error(w, "stale snapshot", http.StatusGone)
		return
	}
	var boundSource string
	var retireSourceBinding func()
	defer func() {
		if retireSourceBinding != nil {
			retireSourceBinding()
		}
	}()
	ws, err := s.upgrader.Upgrade(w, r, nil)
	if err != nil {
		s.logTerminalFailure("upgrade_failed", &a)
		return
	}
	_ = ws.SetCompressionLevel(flate.BestSpeed)
	writes := make(chan wsWrite, 64)
	writerStop := make(chan struct{})
	writerDone := make(chan struct{})
	go wsWritePump(ws, writes, writerStop, writerDone)
	defer func() {
		close(writerStop)
		_ = ws.Close()
		<-writerDone
	}()

	holder := ""
	var owner *controlLeaseOwner
	leaseInstalled := false
	if mode == "control" {
		holder, err = randomToken()
		if err != nil {
			code := s.logTerminalFailure("lease_unavailable", &a)
			_ = writeWSCloseReason(writes, writerDone, code)
			return
		}
		owner = s.leases.newOwner(a, holder, takeover)
		owner.handle = offeredHandle
		if !takeover {
			since, acquired := s.leases.acquireOwner(owner)
			if !acquired {
				_ = since
				if s.cfg.Ingress.PeerUIDConfigured {
					_ = s.takeovers.recordOffer(offeredHandle, operator, a)
				} else if _, consumeErr := s.handles.consumeLegacy(offeredHandle); consumeErr == nil {
					// A legacy takeover offer derives only from the consumed losing Control handle.
					_ = s.takeovers.recordOffer(offeredHandle, operator, a)
				}
				code := s.logTerminalFailure("lease_held", &a)
				_ = writeWSCloseReason(writes, writerDone, code)
				return
			}
			leaseInstalled = true
		}
		defer func() {
			if leaseInstalled {
				s.leases.releaseOwnerObserved(owner)
			}
		}()
	}

	c, err := s.brokerRequest(a, proto.Control{Type: "attach", Authority: &a, Mode: mode, Engine: engine, HistoryLimit: &historyRows, Resume: resume})
	if err != nil {
		code := s.logTerminalFailure("broker_unavailable", &a)
		_ = writeWSCloseReason(writes, writerDone, code)
		return
	}
	defer c.Close()
	first, err := readControlFrame(c)
	if err != nil || first.Type != proto.FrameControl {
		code := s.logTerminalFailure("broker_unavailable", &a)
		_ = writeWSCloseReason(writes, writerDone, code)
		return
	}
	attached, err := proto.DecodeControl(first.Payload)
	if err != nil || (attached.Type != "attach_ok" && attached.Type != "error") {
		code := s.logTerminalFailure("broker_protocol", &a)
		_ = writeWSCloseReason(writes, writerDone, code)
		return
	}
	if attached.Type == "attach_ok" && (attached.InputMax < 1 || attached.InputMax > terminal.MaxInputBytes) {
		code := s.logTerminalFailure("broker_protocol", &a)
		_ = writeWSCloseReason(writes, writerDone, code)
		return
	}
	if attached.Type == "error" {
		code := s.logTerminalFailure(attached.Code, &a)
		_ = writeWSCloseReason(writes, writerDone, code)
		return
	}
	if err = c.SetDeadline(time.Time{}); err != nil {
		code := s.logTerminalFailure("broker_deadline", &a)
		_ = writeWSCloseReason(writes, writerDone, code)
		return
	}
	if takeover {
		s.logControlTakeover("control_takeover_prepared", "takeover_prepared", &a, "")
		if reclaimHandle != "" {
			if _, ok := s.leases.transferIfMatchingHandle(owner, reclaimHandle); !ok {
				_ = s.takeovers.recordOffer(offeredHandle, operator, a)
				code := s.logTerminalFailure("lease_held", &a)
				_ = writeWSCloseReason(writes, writerDone, code)
				return
			}
		} else {
			_ = s.leases.transfer(owner)
		}
		leaseInstalled = true
		s.logControlTakeover("control_takeover_committed", "takeover_committed", &a, "")
	}

	ws.SetReadLimit(proto.MaxAttachment)
	if err = ws.SetReadDeadline(time.Now().Add(WSReadTimeout)); err != nil {
		s.logTerminalFailure("websocket_deadline", &a)
		return
	}
	if s.browserProofTimeout <= 0 || s.browserProofNow == nil {
		code := s.logBrowserLivenessFailure(&a, "config_invalid", 0, 0)
		_ = writeWSCloseReason(writes, writerDone, code)
		return
	}
	connectedAt := s.browserProofNow()
	lastProofAt := connectedAt
	browserProofExpiry := connectedAt.Add(s.browserProofTimeout)
	browserProofTimer, armed := newBrowserProofTimer(browserProofExpiry, s.browserProofNow)
	if !armed {
		code := s.logBrowserLivenessFailure(&a, "initial_timer_arm_failed", 0, 0)
		_ = writeWSCloseReason(writes, writerDone, code)
		return
	}
	defer stopTimer(browserProofTimer)
	requireBrowserProof := func() (time.Time, bool) {
		now := s.browserProofNow()
		return now, now.Before(browserProofExpiry)
	}
	ws.SetPongHandler(func(string) error {
		if mode == "control" && !s.leases.renewOwnerGated(owner) {
			return errControlLeaseRevoked
		}
		return ws.SetReadDeadline(time.Now().Add(WSReadTimeout))
	})
	reads := make(chan wsRead, 1)
	done := make(chan struct{})
	defer close(done)
	go wsReadPump(ws, reads, done)
	frames := make(chan readBrokerFrame, 1)
	go brokerReadPump(c, frames, done)
	pingInterval := s.brokerPingInterval
	if pingInterval <= 0 {
		pingInterval = BrokerPingInterval
	}
	pongTimeout := s.brokerPongTimeout
	if pongTimeout <= 0 {
		pongTimeout = BrokerPongTimeout
	}
	brokerPing := time.NewTicker(pingInterval)
	defer brokerPing.Stop()
	brokerPongTimer := time.NewTimer(pongTimeout)
	stopTimer(brokerPongTimer)
	defer stopTimer(brokerPongTimer)
	brokerPongPending := false
	brokerPongPaused := false
	var brokerPongRemaining time.Duration
	var brokerPongArmedAt time.Time
	var flow flowWindow
	stallTimeout := s.flowStallTimeout
	if stallTimeout <= 0 {
		stallTimeout = FlowStallTimeout
	}
	stall := newFlowStallClock(stallTimeout, s.browserProofNow)
	defer stall.stop()
	relay := newRelayWSWriter(writes, writerDone, func(size int) {
		flow.record(size)
		stall.outstanding()
	})
	closeRelayBrowserLiveness := func(cause string) {
		now := s.browserProofNow()
		code := s.logBrowserLivenessFailure(&a, cause, now.Sub(connectedAt), now.Sub(lastProofAt))
		relay.closeWithReason(code)
	}
	// Pause the broker pong deadline ONLY while browser backpressure has
	// closed the flow window (and stopped broker reads). Preserve remaining
	// budget across pauses so repeated backpressure cycles cannot extend an
	// unanswered ping indefinitely.
	syncBrokerPong := func() bool {
		if !brokerPongPending {
			stopTimer(brokerPongTimer)
			brokerPongPaused = false
			return true
		}
		if !flow.open() {
			if !brokerPongPaused {
				stopTimer(brokerPongTimer)
				if !brokerPongArmedAt.IsZero() {
					brokerPongRemaining -= time.Since(brokerPongArmedAt)
					if brokerPongRemaining < 0 {
						brokerPongRemaining = 0
					}
					brokerPongArmedAt = time.Time{}
				}
				brokerPongPaused = true
			}
			return true
		}
		if brokerPongPaused {
			brokerPongPaused = false
			if brokerPongRemaining <= 0 {
				return false
			}
			brokerPongArmedAt = time.Now()
			brokerPongTimer.Reset(brokerPongRemaining)
		}
		return true
	}
	// Every relay write to the broker is bounded; see BrokerWriteTimeout.
	boundBrokerWrite := func() bool {
		return c.SetWriteDeadline(time.Now().Add(BrokerWriteTimeout)) == nil
	}
	receiptInterval := s.receiptInterval
	if receiptInterval <= 0 {
		receiptInterval = ConsumptionReceiptInterval
	}
	// acknowledged is the page's latest valid flow acknowledgement, receipted
	// the latest forwarded to the broker as a consumption receipt.
	var acknowledged, receipted uint64
	var receiptSent time.Time
	// INPUT frames relayed to the broker, and the last input result relayed
	// back: a result must advance and may not pass what was relayed.
	var inputsRelayed, inputsSettled uint64
	sendReceipt := func() bool {
		if !boundBrokerWrite() || writeControl(c, proto.Control{Type: "consumed", Frames: acknowledged}) != nil {
			return false
		}
		receipted, receiptSent = acknowledged, time.Now()
		return true
	}

	for {
		if owner != nil {
			if reason, displaced := controlDisplacement(owner); displaced {
				s.logControlDisplacement(reason, &a)
				relay.closeWithFrame(websocket.CloseNormalClosure, reason)
				return
			}
		}
		select {
		case reason := <-func() <-chan string {
			if owner == nil {
				return nil
			}
			return owner.displaced
		}():
			s.logControlDisplacement(reason, &a)
			relay.closeWithFrame(websocket.CloseNormalClosure, reason)
			return
		case <-browserProofTimer.C:
			closeRelayBrowserLiveness("proof_timer_expired")
			return
		case <-stall.timer.C:
			code := s.logTerminalFailure("flow_stalled", &a)
			relay.closeWithReason(code)
			return
		case <-brokerPongTimer.C:
			if brokerPongPending && !brokerPongPaused {
				code := s.logTerminalFailure("broker_deadline", &a)
				relay.closeWithReason(code)
				return
			}
		case writeErr := <-relay.results:
			if !relay.onResult(writeErr) {
				s.logTerminalFailure("websocket_write", &a)
				return
			}
			if !syncBrokerPong() {
				code := s.logTerminalFailure("broker_deadline", &a)
				relay.closeWithReason(code)
				return
			}
		case read := <-reads:
			if read.err != nil {
				if errors.Is(read.err, errControlLeaseRevoked) {
					if reason, displaced := controlDisplacement(owner); displaced {
						s.logControlDisplacement(reason, &a)
						relay.closeWithFrame(websocket.CloseNormalClosure, reason)
						return
					}
					code := s.logTerminalFailure("lease_lost", &a)
					relay.closeWithReason(code)
					return
				}
				if orderlyWebSocketClose(read.err) {
					if boundBrokerWrite() {
						_ = writeControl(c, proto.Control{Type: "detach"})
					}
					return
				}
				s.logTerminalFailure("websocket_read", &a)
				return
			}
			eventNow, validProof := requireBrowserProof()
			if !validProof {
				closeRelayBrowserLiveness("proof_expired_on_read")
				return
			}
			if stall.expired(eventNow) {
				code := s.logTerminalFailure("flow_stalled", &a)
				relay.closeWithReason(code)
				return
			}
			switch read.kind {
			case websocket.TextMessage:
				count, flowFrame, flowErr := attachmentwire.DecodeTransportFlowAck(read.payload, attachmentwire.BrowserToServer)
				if flowFrame {
					if flowErr != nil || !flow.ack(count) {
						code := s.logTerminalFailure("bad_flow", &a)
						relay.closeWithReason(code)
						return
					}
					stall.progressed(flow.inflight > 0)
					if !syncBrokerPong() {
						code := s.logTerminalFailure("broker_deadline", &a)
						relay.closeWithReason(code)
						return
					}
					acknowledged = count
					if mode == "control" && (flow.inflight == 0 || time.Since(receiptSent) >= receiptInterval) && !sendReceipt() {
						code := s.logTerminalFailure("broker_write", &a)
						relay.closeWithReason(code)
						return
					}
					continue
				}
				liveness, recognized, livenessErr := attachmentwire.DecodeTransportLiveness(read.payload, attachmentwire.BrowserToServer)
				if recognized {
					if livenessErr != nil {
						code := s.logTerminalFailure("bad_liveness", &a)
						relay.closeWithReason(code)
						return
					}
					if !advanceBrowserProof(browserProofTimer, &browserProofExpiry, eventNow, s.browserProofTimeout, s.browserProofNow) {
						closeRelayBrowserLiveness("proof_timer_rearm_failed")
						return
					}
					lastProofAt = eventNow
					pong, encodeErr := attachmentwire.EncodeTransportLiveness(attachmentwire.TransportLivenessFrame{Kind: attachmentwire.TransportLivenessPong, Nonce: liveness.Nonce}, attachmentwire.ServerToBrowser)
					if encodeErr != nil {
						s.logTerminalFailure("websocket_write", &a)
						return
					}
					if _, validProof = requireBrowserProof(); !validProof {
						closeRelayBrowserLiveness("proof_expired_before_pong")
						return
					}
					if !relay.enqueuePriority(websocket.TextMessage, pong) {
						s.logTerminalFailure("websocket_write", &a)
						return
					}
					continue
				}
				resumeKind, resumeRecognized, resumeErr := attachmentwire.DecodeTransportInputResume(read.payload, attachmentwire.BrowserToServer)
				if resumeRecognized {
					if resumeErr != nil || resumeKind != attachmentwire.TransportInputResumeRequest {
						code := s.logTerminalFailure("bad_attachment", &a)
						relay.closeWithReason(code)
						return
					}
					if mode == "observe" {
						code := s.logTerminalFailure("observe_mode", &a)
						relay.closeWithReason(code)
						return
					}
					if acknowledged > receipted && !sendReceipt() {
						code := s.logTerminalFailure("broker_write", &a)
						relay.closeWithReason(code)
						return
					}
					current, wrote := s.leases.useOwnerInput(owner, func() bool {
						return boundBrokerWrite() && writeControl(c, proto.Control{Type: "resume_input"}) == nil
					})
					if !current {
						if reason, displaced := controlDisplacement(owner); displaced {
							s.logControlDisplacement(reason, &a)
							relay.closeWithFrame(websocket.CloseNormalClosure, reason)
							return
						}
						code := s.logTerminalFailure("lease_lost", &a)
						relay.closeWithReason(code)
						return
					}
					if !wrote {
						code := s.logTerminalFailure("broker_write", &a)
						relay.closeWithReason(code)
						return
					}
					continue
				}
				typed, err := attachmentwire.Decode(read.payload, attachmentwire.BrowserToServer)
				if err != nil {
					code := s.logTerminalFailure("bad_attachment", &a)
					relay.closeWithReason(code)
					return
				}
				if mode == "observe" && (typed.Type == terminal.FrameInput || typed.Type == terminal.FrameResize || (typed.Type == terminal.FrameModeRequest && typed.Mode == terminal.ModeControl)) {
					code := s.logTerminalFailure("observe_mode", &a)
					relay.closeWithReason(code)
					return
				}
				// Close agent write admission IMMEDIATELY when a human browser
				// keystroke arrives (before forwarding to the broker), so no
				// concurrent agent write can slip in after the human typed.
				if typed.Type == terminal.FrameInput {
					s.agentActivity.recordHumanInputKey("inc:" + authorityKey(a))
					s.agentActivity.recordHumanInput(a.Realm, a.Server, a.SessionID)
					if name := s.sessionNameForAuthority(a); name != "" {
						s.agentActivity.recordHumanInput(a.Realm, a.Server, name)
					}
				}
				// Input is judged on what the page had consumed when it typed: an
				// acknowledgement held back by the receipt interval, which the
				// page sent before this input, goes to the broker first.
				if mode == "control" && typed.Type == terminal.FrameInput && acknowledged > receipted && !sendReceipt() {
					code := s.logTerminalFailure("broker_write", &a)
					relay.closeWithReason(code)
					return
				}
				current, wrote := true, true
				if mode == "control" {
					current, wrote = s.leases.useOwnerInput(owner, func() bool {
						return boundBrokerWrite() && proto.WriteFrame(c, proto.FrameAttachment, read.payload) == nil
					})
				} else {
					wrote = boundBrokerWrite() && proto.WriteFrame(c, proto.FrameAttachment, read.payload) == nil
				}
				if !current {
					if reason, displaced := controlDisplacement(owner); displaced {
						s.logControlDisplacement(reason, &a)
						relay.closeWithFrame(websocket.CloseNormalClosure, reason)
						return
					}
					code := s.logTerminalFailure("lease_lost", &a)
					relay.closeWithReason(code)
					return
				}
				if !wrote {
					code := s.logTerminalFailure("broker_write", &a)
					relay.closeWithReason(code)
					return
				}
				if typed.Type == terminal.FrameInput {
					inputsRelayed++
				}
			default:
				code := s.logTerminalFailure("websocket_message_type", &a)
				relay.closeWithReason(code)
				return
			}
		case result := <-func() <-chan readBrokerFrame {
			// A full flow window or a queued outbound attachment frame pauses
			// reading the broker; browser frames, liveness, displacement, and
			// teardown remain responsive meanwhile.
			if !flow.open() || !relay.canAcceptAttachment() {
				return nil
			}
			return frames
		}():
			if owner != nil && s.leases.ownerFenced(owner) {
				if reason, displaced := controlDisplacement(owner); displaced {
					s.logControlDisplacement(reason, &a)
					relay.closeWithFrame(websocket.CloseNormalClosure, reason)
				}
				return
			}
			if result.err != nil {
				code := s.logTerminalFailure("broker_read", &a)
				relay.closeWithReason(code)
				return
			}
			if _, validProof := requireBrowserProof(); !validProof {
				closeRelayBrowserLiveness("proof_expired_on_broker_frame")
				return
			}
			switch result.frame.Type {
			case proto.FrameControl:
				control, err := proto.DecodeControl(result.frame.Payload)
				if err != nil {
					code := s.logTerminalFailure("broker_protocol", &a)
					relay.closeWithReason(code)
					return
				}
				if control.Type == "input" {
					encoded, encodeErr := attachmentwire.EncodeTransportInput(control.Frames, control.Code, attachmentwire.ServerToBrowser)
					if encodeErr != nil || control.Frames <= inputsSettled || control.Frames > inputsRelayed {
						code := s.logTerminalFailure("broker_protocol", &a)
						relay.closeWithReason(code)
						return
					}
					inputsSettled = control.Frames
					if !relay.enqueuePriority(websocket.TextMessage, encoded) {
						s.logTerminalFailure("websocket_write", &a)
						return
					}
					continue
				}
				if control.Type == "input_resumed" || control.Type == "input_still_paused" {
					kind := attachmentwire.TransportInputResumeStillPaused
					if control.Type == "input_resumed" {
						kind = attachmentwire.TransportInputResumeResumed
					}
					encoded, encodeErr := attachmentwire.EncodeTransportInputResume(kind, attachmentwire.ServerToBrowser)
					if encodeErr != nil {
						code := s.logTerminalFailure("broker_protocol", &a)
						relay.closeWithReason(code)
						return
					}
					if !relay.enqueuePriority(websocket.TextMessage, encoded) {
						s.logTerminalFailure("websocket_write", &a)
						return
					}
					continue
				}
				if control.Type == "error" && proto.ClassifyAttachmentError(control.Code) == proto.AttachmentErrorOperational {
					// One request's outcome, not a verdict on the attachment:
					// the broker kept the epoch, so the front keeps the socket
					// and relays the code in-band for the page to render. Only
					// the closed operational set takes this path; anything else
					// the broker writes on the attachment is the attachment's
					// verdict and closes below, exactly as before.
					refusal, encodeErr := attachmentwire.EncodeTransportRefusal(control.Code, attachmentwire.ServerToBrowser)
					if encodeErr != nil {
						code := s.logTerminalFailure("broker_protocol", &a)
						relay.closeWithReason(code)
						return
					}
					s.logOperationalRefusal(control.Code, &a)
					if !relay.enqueuePriority(websocket.TextMessage, refusal) {
						s.logTerminalFailure("websocket_write", &a)
						return
					}
					continue
				}
				if control.Type == "pong" {
					brokerPongPending = false
					brokerPongPaused = false
					brokerPongRemaining = 0
					brokerPongArmedAt = time.Time{}
					stopTimer(brokerPongTimer)
					continue
				}
				code := s.logTerminalFailure(control.Code, &a)
				relay.closeWithReason(code)
				return
			case proto.FrameAttachment:
				if len(result.frame.Payload) > proto.MaxAttachment {
					s.logTerminalFailure("websocket_write", &a)
					return
				}
				typed, decodeErr := attachmentwire.Decode(result.frame.Payload, attachmentwire.ServerToBrowser)
				if decodeErr != nil {
					code := s.logTerminalFailure("broker_protocol", &a)
					relay.closeWithReason(code)
					return
				}
				if retireSourceBinding == nil {
					if typed.Type != terminal.FramePrepare || !sourceBindingRE.MatchString(typed.Source) {
						code := s.logTerminalFailure("broker_protocol", &a)
						relay.closeWithReason(code)
						return
					}
					retireSourceBinding, err = s.bindings.bind(operator, typed.Source, a)
					if err != nil {
						code := s.logTerminalFailure("source_binding", &a)
						relay.closeWithReason(code)
						return
					}
					boundSource = typed.Source
				} else if typed.Source != boundSource {
					code := s.logTerminalFailure("broker_protocol", &a)
					relay.closeWithReason(code)
					return
				}
				// Flow accounting and stall arming run inside relay's dispatch
				// hook at the exact moment this frame is handed to wsWritePump.
				if !relay.enqueueAttachment(websocket.BinaryMessage, result.frame.Payload) {
					s.logTerminalFailure("websocket_write", &a)
					return
				}
				if !syncBrokerPong() {
					code := s.logTerminalFailure("broker_deadline", &a)
					relay.closeWithReason(code)
					return
				}
			default:
				code := s.logTerminalFailure("broker_protocol", &a)
				relay.closeWithReason(code)
				return
			}
		case <-brokerPing.C:
			if _, validProof := requireBrowserProof(); !validProof {
				closeRelayBrowserLiveness("proof_expired_on_broker_ping")
				return
			}
			if !boundBrokerWrite() || writeControl(c, proto.Control{Type: "ping"}) != nil {
				code := s.logTerminalFailure("broker_write", &a)
				relay.closeWithReason(code)
				return
			}
			if !brokerPongPending {
				brokerPongPending = true
				brokerPongRemaining = pongTimeout
				if flow.open() {
					brokerPongPaused = false
					brokerPongArmedAt = time.Now()
					brokerPongTimer.Reset(brokerPongRemaining)
				} else {
					brokerPongPaused = true
					brokerPongArmedAt = time.Time{}
				}
			}
		case <-writerDone:
			s.logTerminalFailure("websocket_write", &a)
			return
		}
	}
}
