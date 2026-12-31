// The per-pane unified attachment controller.
//
// This is the one-pane closure that used to live inline in app.ts's unified
// boot branch, extracted so the single terminal and a workspace share ONE
// implementation: the single-terminal page is one consumer, a workspace is N.
// Everything that is per pane and shared with no sibling lives here — the
// takeover offer state (`lastControlHandle`, `committedOnce`), endpoint
// construction, the source-binding re-mint, the identity re-mint through a
// PINNED incarnation key, the transport, the page, and the bind/connect/detach
// lifecycle. Everything page-level (URL parsing, the single-terminal reload
// key, history/location, the workspace's single-flight inventory, designated
// focus policy) stays with the consumer and is supplied as callbacks.
//
// Construction has no network side effect: nothing is fetched or opened until
// `connect()` runs. A controller never name-resolves: its identity path
// resolves the pinned key it was constructed with (`resolveDraftScope`), and a
// pinned key that no longer resolves is `session_gone`, never a same-name
// substitute (B2).
import { csrfToken, csrfTokenOrRefresh, refreshCSRFToken } from "./csrf_refresh";
import { boundedFetch } from "./bounded_fetch";
import { ADOPTION_HISTORY_ROWS, readTerminalScrollbackRowsWithFallback } from "./scrollback_preferences";
import { stableSessionPreferenceKey } from "./terminal_font_preferences";
import type { SessionRenameSuccess } from "./session_rename_client";
import { adoptFailureMessage, authorityFromDraftScope, readInventory, resolvablePanePath, resolveDraftScope, unifiedBlockedMessage, type AttachmentMode, type DashboardInventory, type DashboardSession, type HistoryChoice } from "./dashboard";
import type { ComposerStagedImage } from "./composer_attachments";
import type { InputResultCode, InputResumeOutcome } from "./input_results";
import type { SnippetServicePort } from "./snippet_client";
import { switcherInventory, type SessionSwitcherInventory } from "./session_switcher";
import { sessionScopeIdentity } from "./session_memory";
import type { OperatorPreferencePort } from "./operator_preferences";
import type { CommitFocusPolicy } from "./unified_focus_claim";
import type { UnifiedInventoryDetail } from "./unified_close_policy";
import type { SleepSnapshotFrame } from "./sleep_snapshot";
import type { AgentGroupOrderSource } from "./agent_groups";
import type { PaneAgentBadge } from "./agent_catalog";
import type { TerminalIdentityAgentOpenTarget } from "./terminal_identity_agents";
import type { WorkspaceRecord } from "./workspace_api";
import { UnifiedTerminalPage, type TakeoverUIState, type UnifiedQuickShellUIState, type UnifiedTerminalPageOptions, type WidthRefitAttempt, type WidthRefitResult } from "./unified_terminal_page";
import type { ReviewComposerStageResult } from "./file_review_notes";
import { nextInventoryReadOrder } from "./inventory_read_order";
import { browserReconnectRuntime, ReconnectRefusal, WebSocketAttachmentTransport, type AttachmentEndpoint, type AttachmentTransportSink, type ReconnectRuntime, type ReconnectStatus } from "./websocket_attachment_transport";

export type UnifiedEngine = "unified-dev";

// Endpoint helpers for the current terminal; they hold no workspace state.

export function attachmentURL(handle: string, mode: "observe" | "control"): string {
  void handle;
  void mode;
  const url = new URL("/ws", window.location.href);
  url.protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

// resume is the page's resume subprotocol (UnifiedTerminalPage.resumeProtocol)
// when it reconnects with a terminal that already holds part of the stream.
export function attachmentProtocols(handle: string, mode: AttachmentMode, historyRows: number, engine: UnifiedEngine, resume?: string, csrf = csrfToken()): string[] {
  return ["persea-terminal.v3", `persea-handle.${handle}`, `persea-mode.${mode}`, `persea-csrf.${csrf}`, `persea-history.${historyRows}`, `persea-engine.${engine}`, ...(resume ? [resume] : [])];
}

function takeoverProtocols(handle: string, historyRows: number, engine: UnifiedEngine, resume?: string, csrf = csrfToken()): string[] {
  return [...attachmentProtocols(handle, "control", historyRows, engine, resume, csrf), "persea-takeover.v1"];
}

function randomRequestID(): string {
  const bytes = new Uint8Array(32);
  window.crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return window.btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function parseFreshHandle(value: unknown): string {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("fresh attachment handle is malformed");
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== 1 || typeof record.handle !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(record.handle)) {
    throw new Error("fresh attachment handle is malformed");
  }
  return record.handle;
}

export async function freshHandle(source: string, purpose: AttachmentMode, signal: AbortSignal): Promise<string> {
  const csrf = await refreshCSRFToken(signal);
  const response = await boundedFetch("/api/attachment-handles", {
    method: "POST", cache: "no-store", credentials: "same-origin", signal,
    headers: { "Content-Type": "application/json", "X-Persea-CSRF": csrf },
    body: JSON.stringify({ source, purpose }),
  });
  if (!response.ok) throw new Error("attachment source is unavailable");
  return parseFreshHandle(await response.json());
}

export async function freshEndpoint(mode: AttachmentMode, historyRows: HistoryChoice, signal: AbortSignal, source: string, engine: UnifiedEngine): Promise<AttachmentEndpoint> {
  const handle = await freshHandle(source, mode, signal);
  const csrf = await refreshCSRFToken(signal);
  return Object.freeze({ url: attachmentURL(handle, mode), protocols: Object.freeze(attachmentProtocols(handle, mode, historyRows, engine, undefined, csrf)) });
}

class TakeoverRequestError extends Error {
  constructor(public readonly code: string, public readonly status: number) {
    super(code);
    this.name = "TakeoverRequestError";
  }
}

// resume is read once the claim is granted, as the endpoint is built: a page
// claims control when its own connection has ended (most often a drop the
// server has not noticed yet, so its lease is still held), and the socket swap
// that follows runs in the same task, so the page can resume across it.
export async function takeoverEndpoint(
  claim: Readonly<{ offer: string } | { source: string }>,
  historyRows: HistoryChoice,
  signal: AbortSignal,
  engine: UnifiedEngine,
  resume?: () => string | undefined | Promise<string | undefined>,
  reclaimHandle?: string,
): Promise<AttachmentEndpoint & Readonly<{ handle: string }>> {
  const requestID = randomRequestID();
  const csrf = await refreshCSRFToken(signal);
  const response = await boundedFetch("/api/control-takeovers", {
    method: "POST", cache: "no-store", credentials: "same-origin", signal,
    headers: { "Content-Type": "application/json", "X-Persea-CSRF": csrf },
    body: JSON.stringify({
      request_id: requestID,
      ...claim,
      ...(reclaimHandle ? { reclaim_handle: reclaimHandle } : {}),
    }),
  });
  if (!response.ok) {
    let code = "takeover_unavailable";
    try {
      const value: unknown = await response.json();
      if (value && typeof value === "object" && !Array.isArray(value)) {
        const fields = value as Record<string, unknown>;
        if (Object.keys(fields).length === 1 && typeof fields.code === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(fields.code)) code = fields.code;
      }
    } catch { /* the UI exposes only its closed fallback code */ }
    throw new TakeoverRequestError(code, response.status);
  }
  const handle = parseFreshHandle(await response.json());
  const resumeProtocol = await resume?.();
  const wsCsrf = await refreshCSRFToken(signal);
  return Object.freeze({ handle, url: attachmentURL(handle, "control"), protocols: Object.freeze(takeoverProtocols(handle, historyRows, engine, resumeProtocol, wsCsrf)) });
}

// Fetches one inventory snapshot directly. The single terminal's resolver:
// every identity re-mint reads the current inventory, exactly as before the
// extraction. A workspace supplies its own single-flight resolver instead.
export async function fetchInventory(signal: AbortSignal): Promise<DashboardInventory> {
  return readInventory(boundedFetch, { signal, refused: "inventory unavailable" });
}

// --- Pinned identity.

export type SessionSelector = Readonly<{ realm: string; server: string; name: string }>;

// The runtime identity of one pane, resolved once at an explicit load and
// pinned for the controller's lifetime. Never persisted.
export type ResolvedPaneIdentity = Readonly<{
  selector: SessionSelector;
  // session.draftScope === authority.key at resolve time.
  incarnationKey: string;
  // For /api/session-adoptions.
  sessionId: string;
}>;

// A snapshot of the inventory tagged with a monotone generation, so a
// controller that already consumed a handle from generation g can ask for one
// strictly newer than g and a workspace can answer six such requests with ONE
// fetch.
// readOrder numbers the physical read that produced the snapshot (see
// inventory_read_order.ts). With readAfter, a resolver returns only a snapshot
// whose read started after that number, so it cannot predate an alias save.
export type InventorySnapshot = Readonly<{ generation: number; readOrder: number; inventory: DashboardInventory }>;
export type InventorySnapshotTarget = Readonly<{ incarnationKey: string; mode: AttachmentMode }>;
export type InventoryResolver = (signal: AbortSignal, newerThan: number, readAfter?: number, target?: InventorySnapshotTarget) => Promise<InventorySnapshot>;

// Per-pane observability for a consumer that renders pane state outside the
// page (the workspace cell). Every hook is optional and purely observational:
// the page remains the sole renderer and input/geometry owner.
export type UnifiedPaneObserver = Readonly<{
  openTransport?(generation: number): void;
  // Every decoded server frame the transport handed to the page, with the
  // page's verdict.
  frame?(generation: number, frame: Readonly<{ type: string; kind?: string; columns?: number; rows?: number; mode?: string; reason?: string }>, verdict: "ENQUEUED" | "STALE" | "CLOSED"): void;
  // Fired once MODE(CONTROL/OBSERVE) has actually taken effect on the page
  // after queued backlog writes and flow acknowledgements have drained.
  modeApplied?(generation: number, mode: "control" | "observe"): void;
  transportClosed?(generation: number, reason: string): void;
  reconnectStatus?(status: ReconnectStatus): void;
  operationalRefusal?(generation: number, code: string): void;
  projectionDetail?(detail: UnifiedInventoryDetail | undefined): void;
  // A takeover claim this pane made (automatic or manual), before the request.
  takeoverClaim?(claim: "offer" | "source"): void;
  // Manual takeover progress and refusal state for host recovery cards.
  takeoverState?(state: TakeoverUIState): void;
  // The identity re-mint path ran: it read an inventory snapshot and either
  // minted from it or refused.
  identityResolve?(outcome: "minted" | "session_gone" | "identity_ambiguous" | "identity_invalid" | "unified_unavailable"): void;
  authorityResult?(event: Readonly<{
    kind: "source_remint" | "identity_remint" | "takeover";
    stage: "resolved" | "discarded" | "recorded";
    operation: number;
    currentOperation: number;
    identity: string | null;
    currentIdentity: string | null;
  }>): void;
  // Mechanism-level switch probe. A regression test may queue a microtask from any
  // phase and call `sample`; because the commit primitive is non-async, every
  // queued sample must observe the completely settled B state.
  sessionSwitchPhase?(phase: SessionSwitchCommitPhase, sample: () => SessionSwitchBoundState): void;
}>;

export type SessionSwitchCommitPhase =
  | "precomputed"
  | "operation_invalidated"
  | "identity_replaced"
  | "presentation_replaced"
  | "location_replaced"
  | "endpoint_replaced"
  | "terminal_failure";

export type SessionSwitchBoundState = Readonly<{
  operationToken: number;
  identity: string | null;
  urlIdentity: string | null;
  transcriptOwner: string | null;
  retryToken: number;
  socketGeneration: number;
  socketState: "none" | "connecting" | "open" | "closing" | "closed";
  draftScope: string | null;
  imageRealm: string | null;
  controlOfferIdentity: string | null;
  admission: Readonly<{ prepared: boolean; committed: boolean; controlGranted: boolean }>;
}>;

export type UnifiedPaneHostPolicy = Readonly<{
  resolveInventory: InventoryResolver;
  onScrollbackChanged?(rows: HistoryChoice): void;
  mintReloadHandle?(source: string, signal: AbortSignal): Promise<string>;
  rememberReloadHandle?(handle: string, meta?: Readonly<{ incarnationKey: string | null; verified: boolean }>): void;
  forgetReloadHandle?(): void;
  prepareLocation?(session: DashboardSession): () => void;
  onIdentityReplaced?(identity: ResolvedPaneIdentity, session: DashboardSession): void;
  onSessionCommitted?(session: DashboardSession): void;
  onSessionRenamed?(result: SessionRenameSuccess): void;
  claimFocusOnCommit?: CommitFocusPolicy;
  isDesignatedPane?: () => boolean;
  designatePane?: () => void;
  watchReadOnly?: UnifiedTerminalPageOptions["watchReadOnly"];
  siblingLiveScopes?: () => ReadonlySet<string>;
  focusSibling?: (session: DashboardSession) => void;
  canSplitSession?: (session: DashboardSession, direction: "row" | "column") => boolean;
  splitSession?: (session: DashboardSession, direction: "row" | "column") => void;
  canOpenSessionAsTab?: (session: DashboardSession) => boolean;
  openSessionAsTab?: (session: DashboardSession) => void;
  beforeSessionSwitch?: (session: DashboardSession) => void;
  onHandleConsumed?: (handle: string, snapshotGeneration: number) => void;
  loadWorkspaces?: (signal: AbortSignal) => Promise<readonly WorkspaceRecord[]>;
  workspaceNamesForSession?: (session: DashboardSession) => readonly string[];
  activeWorkspaceLabel?: () => string | undefined;
  agentGroupOrder?: () => AgentGroupOrderSource | undefined;
  onOpenAllAgents?: (query?: string) => void;
  onOpenAgent?: (target: TerminalIdentityAgentOpenTarget) => void;
  getFinishedKeys?: () => ReadonlySet<string>;
  onJumpNextAttention?: () => void;
  beginFileActivation?: UnifiedTerminalPageOptions["beginFileActivation"];
  onOpenFile?: UnifiedTerminalPageOptions["onOpenFile"];
  onBrowseFiles?: UnifiedTerminalPageOptions["onBrowseFiles"];
  onOpenNotes?: UnifiedTerminalPageOptions["onOpenNotes"];
  onQuickShell?: UnifiedTerminalPageOptions["onQuickShell"];
  onSleepPane?: UnifiedTerminalPageOptions["onSleepPane"];
  observer?: UnifiedPaneObserver;
}>;

export type UnifiedPanePromotionLock = Readonly<{
  operationToken: number;
  incarnationKey: string;
  release(): void;
}>;

export type UnifiedPaneLiveSnapshot = Readonly<{
  connected: boolean;
  disposed: boolean;
  live: boolean;
  busy: boolean;
  identityVerified: boolean;
  operationToken: number;
  incarnationKey: string | null;
  identity?: ResolvedPaneIdentity;
  columns: number;
  rows: number;
  transportGeneration: number;
}>;

export type UnifiedPaneControllerOptions = Readonly<{
  root: HTMLElement;
  styleNonce: string;
  capabilityMode: AttachmentMode;
  engine: UnifiedEngine;
  historyRows: HistoryChoice;
  onScrollbackChanged?(rows: HistoryChoice): void;
  // The one-time handle this pane opens with.
  initialHandle: string;
  // Pre-validated CSRF token when the caller already ensured the cookie is live.
  initialCSRF?: string;
  // The pinned incarnation key the identity re-mint resolves — the single
  // terminal's fragment `draft_scope`, or a workspace leaf's
  // ResolvedPaneIdentity.incarnationKey. Null: the pane has no identity and an
  // identity re-mint refuses with `identity_invalid`.
  incarnationKey: string | null;
  initialIdentity?: ResolvedPaneIdentity;
  // True when the initial handle and incarnationKey came from the same live
  // inventory resolution (adopt arrival, Dashboard open, or verified reload).
  identityVerified?: boolean;
  // Inventory access for the identity re-mint. See InventoryResolver.
  resolveInventory: InventoryResolver;
  // The snapshot generation the initial handle came from; the first identity
  // re-mint asks for a strictly newer one. 0 when it did not come from a
  // tagged snapshot.
  initialSnapshotGeneration?: number;
  sessionName?: string;
  aliasLabel?: string;
  imageRealm?: string;
  composerStorageScope?: string;
  preferenceScope?: string;
  fontScopeContext?: string;
  canRenameSession?: boolean;
  onSessionRenamed?(result: SessionRenameSuccess): void;
  stageImage?(file: File, signal: AbortSignal): Promise<ComposerStagedImage>;
  stageImageForRealm?(realm: string, file: File, signal: AbortSignal): Promise<ComposerStagedImage>;
  mintReloadHandle?(source: string, signal: AbortSignal): Promise<string>;
  rememberReloadHandle?(handle: string, meta?: Readonly<{ incarnationKey: string | null; verified: boolean }>): void;
  forgetReloadHandle?(): void;
  // Construct all fallible URL data before the switch point of no return.
  // The returned closure performs only the already-prepared history write.
  prepareLocation?(session: DashboardSession): () => void;
  onIdentityReplaced?(identity: ResolvedPaneIdentity, session: DashboardSession): void;
  onSessionCommitted?(session: DashboardSession): void;
  onSessionRenamed?(result: SessionRenameSuccess): void;
  claimFocusOnCommit?: CommitFocusPolicy;
  isDesignatedPane?: () => boolean;
  designatePane?: () => void;
  // The ONE document-global snippets/clips service (clipboard). The controller
  // owns the pane, so it is the only thing that hands the service to a page:
  // a snippet action taken in this pane's sheet reaches THIS pane's terminal
  // and no sibling's, and six controllers still share one poll loop. Passing
  // it is inert — the service fetches nothing until a list is on screen.
  snippets?: SnippetServicePort;
  preferences?: OperatorPreferencePort;
  workspaceCell?: boolean;
  speechToText?: import("./capabilities").SpeechCapability;
  filePreviewUrl?: string;
  fileBrowserRealms?: readonly string[];
  noteRealms?: readonly string[];
  notesRoot?: string;
  paneRealm?: string;
  panePath?: string;
  panePathKnown?: boolean;
  initialClaimIntent?: boolean;
  watchReadOnly?: UnifiedTerminalPageOptions["watchReadOnly"];
  switchToControl?: UnifiedTerminalPageOptions["switchToControl"];
  siblingLiveScopes?: () => ReadonlySet<string>;
  focusSibling?: (session: DashboardSession) => void;
  canSplitSession?: (session: DashboardSession, direction: "row" | "column") => boolean;
  splitSession?: (session: DashboardSession, direction: "row" | "column") => void;
  canOpenSessionAsTab?: (session: DashboardSession) => boolean;
  openSessionAsTab?: (session: DashboardSession) => void;
  beforeSessionSwitch?: (session: DashboardSession) => void;
  onHandleConsumed?: (handle: string, snapshotGeneration: number) => void;
  loadWorkspaces?: (signal: AbortSignal) => Promise<readonly WorkspaceRecord[]>;
  workspaceNamesForSession?: (session: DashboardSession) => readonly string[];
  activeWorkspaceLabel?: () => string | undefined;
  agentGroupOrder?: () => AgentGroupOrderSource | undefined;
  onOpenAllAgents?: (query?: string) => void;
  onOpenAgent?: (target: TerminalIdentityAgentOpenTarget) => void;
  getFinishedKeys?: () => ReadonlySet<string>;
  onJumpNextAttention?: () => void;
  beginFileActivation?: UnifiedTerminalPageOptions["beginFileActivation"];
  onOpenFile?: UnifiedTerminalPageOptions["onOpenFile"];
  onBrowseFiles?: UnifiedTerminalPageOptions["onBrowseFiles"];
  onOpenNotes?: UnifiedTerminalPageOptions["onOpenNotes"];
  insertEditors?: UnifiedTerminalPageOptions["insertEditors"];
  onQuickShell?: UnifiedTerminalPageOptions["onQuickShell"];
  onSleepPane?: UnifiedTerminalPageOptions["onSleepPane"];
  observer?: UnifiedPaneObserver;
}>;

export type UnifiedPaneControllerState = Readonly<{
  connected: boolean;
  disposed: boolean;
  incarnationKey: string | null;
  snapshotGeneration: number;
  projectionDetail?: UnifiedInventoryDetail;
  counters: Readonly<{ sourceRemints: number; identityRemints: number; takeovers: number; adoptions: number; switches: number }>;
}>;

type PreparedSessionSwitch = Readonly<{
  abort: AbortController;
  session: DashboardSession;
  identity: RuntimePaneIdentity;
  endpoint: AttachmentEndpoint;
  presentation: Readonly<{
    sessionName: string;
    aliasLabel?: string;
    composerStorageScope: string;
    preferenceScope?: string;
    stageImage?: (file: File, signal: AbortSignal) => Promise<ComposerStagedImage>;
  }>;
  replaceLocation?: () => void;
}>;

type RuntimePaneIdentity = Readonly<{
  resolved?: ResolvedPaneIdentity;
  incarnationKey: string | null;
  sessionName?: string;
  aliasLabel?: string;
  imageRealm?: string;
  session?: DashboardSession;
}>;

export class UnifiedPaneController {
  private readonly transport: WebSocketAttachmentTransport;
  private readonly page: UnifiedTerminalPage;
  // Same one-shot takeover offer discipline as the legacy branch: the latest
  // minted control handle backs an offer-based claim until the first commit,
  // after which claims are source-based. It is refreshed on every mint so a
  // handle re-minted from identity (a reopened tab) is the one the front door
  // records as the offer when a lease is held by another device.
  private lastControlHandle: string | undefined;
  private lastControlHandleIdentity: string | null;
  private committedOnce = false;
  private connected = false;
  private disposed = false;
  private resumeOnRestore = false;
  private snapshotGeneration: number;
  private minIdentityReadOrder = 0;
  private projectionDetail?: UnifiedInventoryDetail;
  private readonly counters = { sourceRemints: 0, identityRemints: 0, takeovers: 0, adoptions: 0, switches: 0 };
  private currentIdentity: RuntimePaneIdentity;
  // Exact source from the latest validated PREPARE. The draft-scope
  // incarnation remains the stable session owner; this value is the
  // generation authority an out-of-band refit must present to the broker.
  private currentSource: string | null = null;
  private operationToken = 0;
  private switchPending = false;
  private switchAbort?: AbortController;
  private reloadMintAbort?: AbortController;
  private refitAbort?: AbortController;
  private reconnecting = false;
  private refitPending = false;
  private promotionPending = false;
  private identityVerified: boolean;
  private lastOwnedControlHandle?: string;
  private lastOwnedControlHandleIdentity: string | null = null;
  private panePathHostEpoch = 0;
  private panePathReadOrder = 0;
  private lastPanePath?: string;
  private lastPanePathLossy = false;
  private panePathRefreshAbort?: AbortController;
	private refitResult?: Promise<WidthRefitResult>;
	private refitResultSource: string | null = null;
  private host: UnifiedPaneHostPolicy;

  constructor(private readonly options: UnifiedPaneControllerOptions) {
    const { capabilityMode: mode, engine, root, styleNonce } = options;
    this.identityVerified = Boolean(options.identityVerified);
    if (this.identityVerified && options.panePath) {
      this.lastPanePath = options.panePath;
    }
    this.host = Object.freeze({
      resolveInventory: options.resolveInventory,
      ...(options.onScrollbackChanged ? { onScrollbackChanged: options.onScrollbackChanged } : {}),
      ...(options.mintReloadHandle ? { mintReloadHandle: options.mintReloadHandle } : {}),
      ...(options.rememberReloadHandle ? { rememberReloadHandle: options.rememberReloadHandle } : {}),
      ...(options.forgetReloadHandle ? { forgetReloadHandle: options.forgetReloadHandle } : {}),
      ...(options.prepareLocation ? { prepareLocation: options.prepareLocation } : {}),
      ...(options.onIdentityReplaced ? { onIdentityReplaced: options.onIdentityReplaced } : {}),
      ...(options.onSessionCommitted ? { onSessionCommitted: options.onSessionCommitted } : {}),
      ...(options.onSessionRenamed ? { onSessionRenamed: options.onSessionRenamed } : {}),
      ...(options.claimFocusOnCommit ? { claimFocusOnCommit: options.claimFocusOnCommit } : {}),
      ...(options.designatePane ? { designatePane: options.designatePane } : {}),
      ...(options.isDesignatedPane ? { isDesignatedPane: options.isDesignatedPane } : {}),
      ...(options.watchReadOnly ? { watchReadOnly: options.watchReadOnly } : {}),
      ...(options.siblingLiveScopes ? { siblingLiveScopes: options.siblingLiveScopes } : {}),
      ...(options.focusSibling ? { focusSibling: options.focusSibling } : {}),
      ...(options.canSplitSession ? { canSplitSession: options.canSplitSession } : {}),
      ...(options.splitSession ? { splitSession: options.splitSession } : {}),
      ...(options.canOpenSessionAsTab ? { canOpenSessionAsTab: options.canOpenSessionAsTab } : {}),
      ...(options.openSessionAsTab ? { openSessionAsTab: options.openSessionAsTab } : {}),
      ...(options.beforeSessionSwitch ? { beforeSessionSwitch: options.beforeSessionSwitch } : {}),
      ...(options.onHandleConsumed ? { onHandleConsumed: options.onHandleConsumed } : {}),
      ...(options.loadWorkspaces ? { loadWorkspaces: options.loadWorkspaces } : {}),
      ...(options.observer ? { observer: options.observer } : {}),
    });
    const initialPreferenceScope = options.preferenceScope
      ?? (options.canRenameSession !== false
        && options.initialIdentity
        && options.initialIdentity.selector.name !== options.initialIdentity.sessionId
        ? stableSessionPreferenceKey(
          options.initialIdentity.selector.realm,
          options.initialIdentity.selector.server,
          options.initialIdentity.selector.name,
        )
        : undefined);
    const historyRows = readTerminalScrollbackRowsWithFallback(initialPreferenceScope, options.incarnationKey, options.historyRows);
    this.lastControlHandle = mode === "control" ? options.initialHandle : undefined;
    this.lastControlHandleIdentity = mode === "control" ? options.incarnationKey : null;
    this.snapshotGeneration = options.initialSnapshotGeneration ?? 0;
    this.currentIdentity = Object.freeze({
      ...(options.initialIdentity ? { resolved: options.initialIdentity } : {}),
      incarnationKey: options.incarnationKey,
      ...(options.sessionName ? { sessionName: options.sessionName } : {}),
      ...(options.aliasLabel ? { aliasLabel: options.aliasLabel } : {}),
      ...(options.imageRealm ? { imageRealm: options.imageRealm } : {}),
    });
    const reconnectRuntime: ReconnectRuntime = Object.freeze({
      ...browserReconnectRuntime,
      isPriorityPane: () => this.host.isDesignatedPane?.() ?? true,
    });
    this.transport = new WebSocketAttachmentTransport(
      attachmentURL(options.initialHandle, mode), undefined, attachmentProtocols(options.initialHandle, mode, historyRows, engine, undefined, options.initialCSRF),
      (signal, source) => this.mintFromSource(signal, source), undefined, reconnectRuntime, undefined, undefined, (signal) => this.identityEndpoint(signal),
    );
    this.page = new UnifiedTerminalPage({
      root, port: this.transport, capabilityMode: mode, styleNonce, historyRows,
      ...(options.incarnationKey ? { scrollbackScope: options.incarnationKey } : {}),
      ...(initialPreferenceScope ? { preferenceScope: initialPreferenceScope } : {}),
      ...(options.fontScopeContext ? { fontScopeContext: options.fontScopeContext } : {}),
      ...(options.canRenameSession !== undefined ? { canRenameSession: options.canRenameSession } : {}),
      onSessionRenamed: (result) => this.handleSessionRenamed(result),
      ...(options.onScrollbackChanged ? { onScrollbackChanged: options.onScrollbackChanged } : {}),
      reloadRecordedHistory: () => {
        if (this.disposed || this.currentSource === null || this.refitPending || this.switchPending || this.reconnecting || this.transport.endpointReplacementBusy()) return false;
        this.page.forgetResumePoint();
        this.transport.disconnect("history_reload");
        this.transport.attachAgain();
        return true;
      },
      ...(this.currentIdentity.sessionName ? { sessionName: this.currentIdentity.sessionName } : {}),
      ...(this.currentIdentity.aliasLabel ? { aliasLabel: this.currentIdentity.aliasLabel } : {}),
      ...(options.composerStorageScope ? { composerStorageScope: options.composerStorageScope } : {}),
      ...(options.stageImage ? { stageImage: options.stageImage } : {}),
      rememberSource: (source) => this.rememberSource(source),
      refitWidth: (columns: number, rows?: number) => this.refitWidth(columns, rows),
      aliasSession: Object.freeze({
        currentDraftScope: () => this.currentIdentity.incarnationKey,
        inventory: (refresh: boolean, signal: AbortSignal, readAfter?: number) => this.sessionInventory(refresh, signal, readAfter),
      }),
      ...(mode === "control" ? { sessionSwitch: Object.freeze({
        currentDraftScope: () => this.currentIdentity.incarnationKey,
        inventory: (refresh: boolean, signal: AbortSignal, readAfter?: number) => this.sessionInventory(refresh, signal, readAfter),
        blockedMessage: (session: DashboardSession) => this.blockedSessionMessage(session),
        select: (session: DashboardSession, approvedVolatileToken?: string) => this.switchSession(session, approvedVolatileToken),
        ...(options.siblingLiveScopes ? { siblingLiveScopes: options.siblingLiveScopes } : {}),
        ...(options.focusSibling ? { focusSibling: options.focusSibling } : {}),
        ...(options.canSplitSession ? { canSplitSession: options.canSplitSession } : {}),
        ...(options.splitSession ? { splitSession: options.splitSession } : {}),
        ...(options.canOpenSessionAsTab ? { canOpenSessionAsTab: options.canOpenSessionAsTab } : {}),
        ...(options.openSessionAsTab ? { openSessionAsTab: options.openSessionAsTab } : {}),
        ...(options.loadWorkspaces ? { loadWorkspaces: options.loadWorkspaces } : {}),
        ...(options.workspaceNamesForSession ? { workspaceNamesForSession: options.workspaceNamesForSession } : {}),
        ...(options.activeWorkspaceLabel ? { activeWorkspaceLabel: options.activeWorkspaceLabel } : {}),
        ...(options.agentGroupOrder ? { agentGroupOrder: options.agentGroupOrder } : {}),
        ...(options.onOpenAllAgents ? { onOpenAllAgents: options.onOpenAllAgents } : {}),
        ...(options.getFinishedKeys ? { getFinishedKeys: options.getFinishedKeys } : {}),
        ...(options.onJumpNextAttention ? { onJumpNextAttention: options.onJumpNextAttention } : {}),
      }) } : {}),
      ...(options.initialClaimIntent !== undefined ? { initialClaimIntent: options.initialClaimIntent } : {}),
      ...(options.watchReadOnly ? { watchReadOnly: options.watchReadOnly } : {}),
      ...(options.switchToControl ? { switchToControl: options.switchToControl } : {}),
      ...(mode === "control" ? {
        onTakeoverState: (state: TakeoverUIState) => {
          try { this.host.observer?.takeoverState?.(state); } catch { /* observation has no product authority */ }
        },
        takeControl: async (source: string | undefined, signal: AbortSignal, claimOptions?: Readonly<{ reclaimOnly?: boolean }>) => {
          if (this.refitPending) throw new Error("refit_in_progress");
          const operation = this.operationToken;
          const identity = this.currentIdentity.incarnationKey;
          const reclaimOnly = claimOptions?.reclaimOnly === true;
          const reclaimHandle = reclaimOnly
            ? (this.lastOwnedControlHandle !== undefined && this.lastOwnedControlHandleIdentity === identity
              ? this.lastOwnedControlHandle
              : undefined)
            : undefined;
          if (reclaimOnly && !reclaimHandle) {
            throw new TakeoverRequestError("lease_owner_changed", 409);
          }
          // A pre-PREPARE lease_held refusal on the current admission records its
          // losing control handle as a fresh server takeover offer (even after a
          // prior commit whose earlier source binding may have expired while
          // parked). Prefer that fresh offer while it is still pending; once
          // PREPARE/COMMIT clears lastControlHandle, post-commit displacements
          // use the live source binding.
          const offerHandle = this.lastControlHandle !== undefined && this.lastControlHandleIdentity === identity
            ? this.lastControlHandle
            : undefined;
          const resumeProvider = async () => {
            await this.page.waitForWritesToDrain(250, signal);
            return this.page.resumeProtocol();
          };
          const attemptClaim = async (claim: Readonly<{ offer: string } | { source: string }>, kind: "offer" | "source"): Promise<AttachmentEndpoint> => {
            this.counters.takeovers += 1;
            this.host.observer?.takeoverClaim?.(kind);
            const endpoint = await takeoverEndpoint(claim, this.page.currentScrollbackRows(), signal, engine, resumeProvider, reclaimHandle);
            this.observeAuthorityResult("takeover", "resolved", operation, identity);
            if (operation !== this.operationToken || this.disposed || signal.aborted || identity !== this.currentIdentity.incarnationKey) {
              this.observeAuthorityResult("takeover", "discarded", operation, identity);
              throw new DOMException("takeover superseded", "AbortError");
            }
            this.recordControlHandle(endpoint.handle, identity);
            return endpoint;
          };
          if (offerHandle !== undefined) {
            try {
              const endpoint = await attemptClaim(Object.freeze({ offer: offerHandle }), "offer");
              this.observeAuthorityResult("takeover", "recorded", operation, identity);
              return endpoint;
            } catch (error) {
              const offerGone = error instanceof TakeoverRequestError && error.status === 410 && error.code === "takeover_unavailable";
              if (!offerGone) throw error;
              // The one-shot offer expired (LeaseTTL) or was already retired on
              // the front door. Drop it so it cannot mask a still-valid
              // same-incarnation source binding, and fall back to source once
              // under the exact same cancellation and identity checks.
              if (this.lastControlHandle === offerHandle && this.lastControlHandleIdentity === identity) {
                this.lastControlHandle = undefined;
                this.lastControlHandleIdentity = null;
              }
              if (operation !== this.operationToken || this.disposed || signal.aborted || identity !== this.currentIdentity.incarnationKey) {
                throw new DOMException("takeover superseded", "AbortError");
              }
              if (!source) throw error;
              const endpoint = await attemptClaim(Object.freeze({ source }), "source");
              this.observeAuthorityResult("takeover", "recorded", operation, identity);
              return endpoint;
            }
          }
          if (!source) throw new Error("takeover_unavailable");
          const endpoint = await attemptClaim(Object.freeze({ source }), "source");
          this.observeAuthorityResult("takeover", "recorded", operation, identity);
          return endpoint;
        },
      } : {}),
      onFirstCommit: () => {
        this.committedOnce = true;
        if (this.options.capabilityMode === "control" && this.lastControlHandle && this.lastControlHandleIdentity === this.currentIdentity.incarnationKey) {
          this.lastOwnedControlHandle = this.lastControlHandle;
          this.lastOwnedControlHandleIdentity = this.lastControlHandleIdentity;
        }
        this.lastControlHandle = undefined;
        this.lastControlHandleIdentity = null;
      },
      onCommit: () => {
        this.committedOnce = true;
        this.minIdentityReadOrder = 0;
        if (this.options.capabilityMode === "control" && this.lastControlHandle && this.lastControlHandleIdentity === this.currentIdentity.incarnationKey) {
          this.lastOwnedControlHandle = this.lastControlHandle;
          this.lastOwnedControlHandleIdentity = this.lastControlHandleIdentity;
        }
        this.lastControlHandle = undefined;
        this.lastControlHandleIdentity = null;
        if (this.currentIdentity.session) this.host.onSessionCommitted?.(this.currentIdentity.session);
      },
      onModeApplied: (mode, generation) => {
        try { this.host.observer?.modeApplied?.(generation, mode); } catch { /* observation has no product authority */ }
      },
      ...(options.claimFocusOnCommit ? { claimFocusOnCommit: options.claimFocusOnCommit } : {}),
      ...(options.snippets ? { snippets: options.snippets } : {}),
      ...(options.preferences ? { preferences: options.preferences } : {}),
      ...(options.workspaceCell ? { workspaceCell: true } : {}),
      speechToText: options.speechToText,
      canDictate: () => !this.disposed && !this.switchPending,
      isDesignatedPane: () => this.host.isDesignatedPane?.() ?? true,
      designatePane: () => this.host.designatePane?.(),
      ...(options.filePreviewUrl ? { filePreviewUrl: options.filePreviewUrl } : {}),
      ...(options.fileBrowserRealms && options.fileBrowserRealms.length > 0 ? { fileBrowserRealms: options.fileBrowserRealms } : {}),
      ...(options.noteRealms && options.noteRealms.length > 0 ? { noteRealms: options.noteRealms } : {}),
      ...(options.notesRoot ? { notesRoot: options.notesRoot } : {}),
      ...(options.paneRealm ? { paneRealm: options.paneRealm } : {}),
      ...(this.identityVerified && options.panePath ? { panePath: options.panePath } : {}),
      ...(this.identityVerified && options.panePathKnown ? { panePathKnown: true } : {}),
      refreshPanePath: (signal: AbortSignal) => this.refreshPanePath(signal),
      ...(options.beginFileActivation ? { beginFileActivation: options.beginFileActivation } : {}),
      ...(options.onOpenFile ? { onOpenFile: options.onOpenFile } : {}),
      ...(options.onBrowseFiles ? { onBrowseFiles: options.onBrowseFiles } : {}),
      ...(options.onOpenNotes ? { onOpenNotes: options.onOpenNotes } : {}),
      ...(options.insertEditors ? { insertEditors: options.insertEditors } : {}),
      ...(options.onQuickShell ? { onQuickShell: options.onQuickShell } : {}),
      ...(options.onSleepPane ? { onSleepPane: options.onSleepPane } : {}),
      ...(options.onOpenAgent ? { onOpenAgent: options.onOpenAgent } : {}),
    });
    this.transport.bind(this.observingSink());
  }

  // Non-async commit primitive: the exact operation/source identity and the
  // controller pending bit exist synchronously in the trusted tap task. All
  // fallible CSRF/network work is carried by result, never by a later mutable
  // lookup that could bind to another session.
  private refitWidth(columns: number, rows?: number): WidthRefitAttempt {
    const source = this.currentSource;
    const identity = this.currentIdentity.incarnationKey;
    const operation = randomRequestID();
    if (source === null || this.disposed || this.options.capabilityMode !== "control" || this.refitPending || this.switchPending || this.promotionPending || this.reconnecting) {
      return Object.freeze({
        operation,
        predecessorSource: source ?? "",
        predecessorIncarnation: identity ?? "",
        result: Promise.resolve(Object.freeze({ ok: false, message: "Width refit is unavailable while this pane is changing", disposition: "refused" as const, successorSource: "" })),
      });
    }
    const predecessorSource: string = source;
    this.refitPending = true;
    const operationToken = ++this.operationToken;
    const abort = new AbortController();
    this.refitAbort = abort;
    const result = this.executeRefitWidth(columns, rows, predecessorSource, identity, operation, operationToken, abort);
	this.refitResult = result;
	this.refitResultSource = predecessorSource;
    return Object.freeze({ operation, predecessorSource, predecessorIncarnation: identity ?? "", result });
  }

  private async executeRefitWidth(columns: number, rows: number | undefined, source: string, identity: string | null, operation: string, operationToken: number, abort: AbortController): Promise<WidthRefitResult> {
    try {
      const csrf = await refreshCSRFToken(abort.signal);
      if (this.disposed || operationToken !== this.operationToken || identity !== this.currentIdentity.incarnationKey || source !== this.currentSource) {
        return Object.freeze({ ok: false, message: "Width refit was superseded", disposition: "refused", successorSource: "" });
      }
      const response = await boundedFetch("/api/session-refits", {
        method: "POST", cache: "no-store", credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-Persea-CSRF": csrf },
        body: JSON.stringify({ source, columns, operation, ...(rows === undefined ? {} : { rows }) }), signal: abort.signal,
      });
      // A successful refit can already have delivered the successor PREPARE,
      // which legitimately changes currentSource. Stable incarnation plus the
      // operation token are the post-request settlement owner.
      if (this.disposed || operationToken !== this.operationToken || identity !== this.currentIdentity.incarnationKey) {
        return Object.freeze({ ok: false, message: "Width refit was superseded", disposition: "refused", successorSource: "" });
      }
      if (!response.ok) {
        const code = (await response.text()).trim();
        const message = code === "blocked_alt_screen" ? "Leave the alternate screen before refitting width"
          : code === "refit_in_progress" ? "Another pane operation is still finishing"
            : code === "slots_exhausted" ? "Width refit needs a free journal generation slot"
              : code === "stale_target" ? "This session changed before width refit began"
                : code === "refit_faulted" ? "Width changed but the new generation could not be made authoritative"
                  : "Width refit was refused";
        return Object.freeze({ ok: false, message, disposition: code === "refit_faulted" ? "terminal" : "refused", successorSource: "" });
      }
      const body: unknown = await response.json();
      if (body === null || typeof body !== "object" || Array.isArray(body)) throw new Error("malformed refit response");
      const fields = body as Record<string, unknown>;
      // The record echoes the rows the successor was built with: the typed rows
      // when they were sent, else the predecessor's — never a third number.
      if (Object.keys(fields).length !== 4 || fields.operation !== operation || fields.columns !== columns
        || !Number.isSafeInteger(fields.rows) || (fields.rows as number) <= 0 || (rows !== undefined && fields.rows !== rows)
		|| typeof fields.successor_source !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(fields.successor_source)) throw new Error("malformed refit response");
      return Object.freeze({ ok: true, message: "", disposition: "success", successorSource: fields.successor_source });
    } catch {
      if (this.disposed || operationToken !== this.operationToken || abort.signal.aborted) {
        return Object.freeze({ ok: false, message: "Width refit was superseded", disposition: "refused", successorSource: "" });
      }
      return Object.freeze({ ok: false, message: "Width refit could not be completed", disposition: "uncertain", successorSource: "" });
    } finally {
      if (this.refitAbort === abort) {
        this.refitAbort = undefined;
        this.refitPending = false;
      }
    }
  }

  // Opens the initial attachment. The only network side effect of this
  // object's construction happens here, on the consumer's explicit call.
  connect(): void {
    if (this.disposed || this.connected) return;
    this.connected = true;
    this.transport.connect();
  }

  detach(reason: string): void {
    this.transport.detach(reason);
  }

  // Invalidates any in-flight authority work (takeover claim, reload-mint,
  // pending session switch, or width refit) without closing an admitted live
  // socket. Used by Warm parking, Cool suspension, and workspace switches so
  // hidden or relocated panes never settle stale authority mutations behind
  // the operator's back and never leave pending gates stuck on return.
  cancelPendingAuthority(): void {
    if (this.disposed) return;
    this.cancelDictation();
    this.operationToken = (this.operationToken ?? 0) + 1;
    this.reloadMintAbort?.abort();
    this.reloadMintAbort = undefined;
    this.switchAbort?.abort();
    this.switchAbort = undefined;
    this.switchPending = false;
    this.refitAbort?.abort();
    this.refitAbort = undefined;
    this.refitPending = false;
    this.page?.cancelPendingTakeover?.();
  }

  // A page entering the back/forward cache detaches. Only a pane that was live
  // or still recovering on its own reattaches when the page is restored: one
  // stopped with a notice (a control refusal, a typed stop, the burst limit)
  // keeps it, since reattaching would replay the refusal or take control back
  // from wherever the operator moved it.
  suspend(): void {
    if (this.disposed) return;
    this.cancelPendingAuthority();
    this.lastOwnedControlHandle = undefined;
    this.lastOwnedControlHandleIdentity = null;
    if (this.resumeOnRestore) return;
    this.resumeOnRestore = this.transport.recoveryActive();
    this.transport.detach("page_hidden");
  }

  canResumeDirectly(): boolean {
    return !this.disposed && this.connected && this.resumeOnRestore && this.page.flushAndHasIdleWrites();
  }

  // Reattach with fresh authority, exactly as the notice's Reconnect does.
  // When the workspace already holds a fresh, unconsumed control handle for
  // this incarnation, passing it enters attempt 1 at t=0 with persea-resume.
  // delta streaming and zero extra HTTP round trips when the CSRF cookie is
  // fresh (or routes through the single-flight /api/csrf refresh if expired).
  resume(options?: Readonly<{
    quiet?: boolean;
    handle?: string;
    snapshotGeneration?: number;
    consumeHandle?: () => boolean;
    minInventoryGeneration?: number;
    minInventoryReadOrder?: number;
    skipSourceRemint?: boolean;
  }>): void {
    if (this.disposed || !this.connected || !this.resumeOnRestore) return;
    this.resumeOnRestore = false;
    if (options?.minInventoryGeneration !== undefined) {
      this.snapshotGeneration = Math.max(this.snapshotGeneration, options.minInventoryGeneration);
    }
    if (options?.minInventoryReadOrder !== undefined) {
      this.minIdentityReadOrder = Math.max(this.minIdentityReadOrder, options.minInventoryReadOrder);
    }
    if (options?.quiet) this.page.beginQuietResume();
    if (options?.handle && options.snapshotGeneration !== undefined) {
      const handle = options.handle;
      const operation = this.operationToken;
      const identity = this.currentIdentity.incarnationKey;
      const consumeHandle = options.consumeHandle;
      this.snapshotGeneration = Math.max(this.snapshotGeneration, options.snapshotGeneration);
      this.transport.attachAgain({
        directEndpoint: async (signal) => {
          if (!this.page.flushAndHasIdleWrites()) {
            await this.page.waitForWritesToDrain(250, signal);
          }
          if (operation !== this.operationToken || this.disposed || signal.aborted) {
            throw new DOMException("endpoint superseded", "AbortError");
          }
          const csrf = await refreshCSRFToken(signal);
          if (operation !== this.operationToken || this.disposed || signal.aborted) {
            throw new DOMException("endpoint superseded", "AbortError");
          }
          if (consumeHandle && !consumeHandle()) {
            throw new Error("cached_handle_consumed");
          }
          this.recordControlHandle(handle, identity);
          return this.buildEndpoint(handle, this.page.currentScrollbackRows(), true, csrf);
        },
        ...(options.skipSourceRemint ? { skipSourceRemint: true } : {}),
      });
      return;
    }
    this.transport.attachAgain(options?.skipSourceRemint ? { skipSourceRemint: true } : undefined);
  }

  setFilePreviewUrl(rawUrl: string | undefined): void {
    if (this.disposed) return;
    this.page.setFilePreviewUrl(rawUrl);
  }

  isSuspended(): boolean {
    return this.resumeOnRestore;
  }

  cancelDictation(): void {
    this.page?.cancelDictation?.();
  }

  /** Whether keys must stay in the Composer. Running dictation takes the focus then. */
  composerKeepsFocus(): boolean {
    return this.page?.composerKeepsFocus?.() === true;
  }

  setPresented(presented: boolean): void {
    if (this.disposed) return;
    this.page.setPresented(presented);
  }

  isPresented(): boolean {
    return !this.disposed && this.page.isPresented();
  }

  saveScrollAnchor(): void {
    if (this.disposed) return;
    this.page.saveScrollAnchor();
  }

  restoreScrollAnchor(): void {
    if (this.disposed) return;
    this.page.restoreScrollAnchor();
  }

  // A manual control-takeover claim from the pane's host (the workspace
  // cell's own affordance): the page's one manual claim path, nothing new.
  requestControlTakeover(): void {
    if (this.disposed) return;
    this.page.requestControlTakeover();
  }

  // True while the pane is gating human input (awaiting admission/CONTROL, or
  // sealing input across an active resize or width refit).
  isInputGated(): boolean {
    return !this.disposed && this.page.isInputGated();
  }

  // Records that the operator typed into a pending host surface (such as a
  // connecting, waking, or reconnecting cell header, or <body> during a refit)
  // before input can safely be delivered, latching the typing-paused safety gate
  // so later tail keystrokes cannot run truncated.
  notePendingHumanInputDropped(): void {
    if (this.disposed) return;
    this.page.notePendingHumanInputDropped();
  }

  // Ends the pane: detaches its transport and disposes its page (xterm).
  dispose(reason = "destroyed"): void {
    if (this.disposed) return;
    this.disposed = true;
    this.operationToken += 1;
    this.switchAbort?.abort();
    this.switchAbort = undefined;
    this.reloadMintAbort?.abort();
    this.reloadMintAbort = undefined;
    this.refitAbort?.abort();
    this.refitAbort = undefined;
    this.panePathRefreshAbort?.abort();
    this.panePathRefreshAbort = undefined;
    this.transport.detach(reason);
    this.page.destroy();
  }

  capabilityMode(): AttachmentMode {
    return this.options.capabilityMode;
  }

  activeSource(): string | undefined {
    return this.currentSource ?? undefined;
  }

  toggleReaderSplit(): boolean {
    if (this.disposed) return false;
    return this.page.toggleReaderSplit();
  }

  isReaderSplitOpen(): boolean {
    if (this.disposed) return false;
    return this.page.isReaderSplitOpen();
  }

  stageComposerText(
    text: string,
    opts?: Readonly<{ focus?: boolean; beforeFocus?: () => void; placement?: "block" | "inline" }>,
  ): ReviewComposerStageResult {
    if (this.disposed || this.options.capabilityMode !== "control") return "unavailable";
    return this.page.stageComposerText(text, opts);
  }

  submitLaunchCommandWord(commandWord: string): boolean {
    if (this.disposed || this.options.capabilityMode !== "control") return false;
    return this.page.submitLaunchCommandWord(commandWord);
  }

  // Swaps host-owned callbacks when a live single-terminal controller is
  // promoted into a workspace cell without closing its WebSocket or xterm.
  setHostPolicy(next: UnifiedPaneHostPolicy, snapshotGeneration?: number): void {
    if (this.disposed) return;
    this.cancelDictation();
    this.reloadMintAbort?.abort();
    this.reloadMintAbort = undefined;
    this.panePathHostEpoch += 1;
    this.panePathReadOrder = 0;
    this.page.abortPanePathRefresh?.();
    this.forgetReloadHandle();
    this.host = Object.freeze({ ...next });
    if (snapshotGeneration !== undefined) {
      this.snapshotGeneration = snapshotGeneration;
    }
    this.page.updateHostPolicy(Object.freeze({
      ...(next.claimFocusOnCommit ? { claimFocusOnCommit: next.claimFocusOnCommit } : {}),
      ...(next.onScrollbackChanged ? { onScrollbackChanged: next.onScrollbackChanged } : {}),
      ...(next.watchReadOnly ? { watchReadOnly: next.watchReadOnly } : {}),
      ...(next.siblingLiveScopes ? { siblingLiveScopes: next.siblingLiveScopes } : {}),
      ...(next.focusSibling ? { focusSibling: next.focusSibling } : {}),
      ...(next.canSplitSession ? { canSplitSession: next.canSplitSession } : {}),
      ...(next.splitSession ? { splitSession: next.splitSession } : {}),
      ...(next.canOpenSessionAsTab ? { canOpenSessionAsTab: next.canOpenSessionAsTab } : {}),
      ...(next.openSessionAsTab ? { openSessionAsTab: next.openSessionAsTab } : {}),
      ...(next.loadWorkspaces ? { loadWorkspaces: next.loadWorkspaces } : {}),
      ...(next.workspaceNamesForSession ? { workspaceNamesForSession: next.workspaceNamesForSession } : {}),
      ...(next.activeWorkspaceLabel ? { activeWorkspaceLabel: next.activeWorkspaceLabel } : {}),
      ...(next.agentGroupOrder ? { agentGroupOrder: next.agentGroupOrder } : {}),
      ...(next.onOpenAllAgents ? { onOpenAllAgents: next.onOpenAllAgents } : {}),
      ...(next.getFinishedKeys ? { getFinishedKeys: next.getFinishedKeys } : {}),
      ...(next.onJumpNextAttention ? { onJumpNextAttention: next.onJumpNextAttention } : {}),
      ...(next.beginFileActivation ? { beginFileActivation: next.beginFileActivation } : {}),
      ...(next.onOpenFile ? { onOpenFile: next.onOpenFile } : {}),
      ...(next.onBrowseFiles ? { onBrowseFiles: next.onBrowseFiles } : {}),
      ...(next.onOpenNotes ? { onOpenNotes: next.onOpenNotes } : {}),
      ...(next.onQuickShell ? { onQuickShell: next.onQuickShell } : {}),
      ...(next.onSleepPane ? { onSleepPane: next.onSleepPane } : {}),
      ...(next.onOpenAgent ? { onOpenAgent: next.onOpenAgent } : {}),
    }));
  }

  setAgentBadge(badge: PaneAgentBadge | undefined, session: DashboardSession | undefined): void {
    if (this.disposed) return;
    this.page.setAgentBadge(badge, session);
  }

  hasVolatileComposerContent(): boolean {
    if (this.disposed) return false;
    return this.page.hasVolatileComposerContent();
  }

  confirmDiscardVolatileComposer(action: "switch" | "leave", targetLabel?: string): Promise<boolean> {
    if (this.disposed) return Promise.resolve(true);
    return this.page.confirmDiscardVolatileComposer(action, targetLabel);
  }

  captureSleepFrame(): SleepSnapshotFrame | undefined {
    if (this.disposed) return undefined;
    return this.page.captureSleepFrame();
  }

  reparentTo(nextRoot: HTMLElement, workspaceCell: boolean): void {
    if (this.disposed) return;
    this.page.reparentTo(nextRoot, workspaceCell);
  }

  setFontScopeContext(context: string | undefined, options?: Readonly<{ carry?: boolean }>): void {
    if (this.disposed) return;
    this.page.setFontScopeContext(context, options);
  }

  currentSourceBinding(): string | undefined {
    return this.disposed ? undefined : (this.currentSource ?? undefined);
  }

  showNoticeToast(message: string, long = false): void {
    if (this.disposed) return;
    this.page.showNoticeToast(message, long);
  }

  closeHeaderMenus(): void {
    if (this.disposed) return;
    this.page.closeHeaderMenus();
  }

  openAgentSettings(): void {
    if (this.disposed) return;
    this.page.openAgentSettings();
  }

  openAgentSwitcher(): boolean {
    if (this.disposed) return false;
    return this.page.openAgentSwitcher();
  }

  setQuickShellState(state: UnifiedQuickShellUIState): void {
    if (this.disposed) return;
    this.page.setQuickShellState(state);
  }

  syncAgentLists(): void {
    if (!this.disposed) this.page.syncAgentLists();
  }

  quickShellsChanged(): void {
    if (!this.disposed) this.page.quickShellsChanged();
  }

  // Acquires an exclusive arbitration lock for desktop /terminal → scratch
  // promotion. Refuses if the attachment is not live, committed, verified, or
  // if a session switch / width refit / reconnect is already in flight.
  tryLockForPromotion(): UnifiedPanePromotionLock | undefined {
    const snap = this.liveAttachmentSnapshot();
    if (!snap.live || snap.busy || !snap.identityVerified || snap.incarnationKey === null || this.promotionPending) {
      return undefined;
    }
    this.promotionPending = true;
    let released = false;
    return Object.freeze({
      operationToken: snap.operationToken,
      incarnationKey: snap.incarnationKey,
      release: () => {
        if (released) return;
        released = true;
        this.promotionPending = false;
      },
    });
  }

  liveAttachmentSnapshot(): UnifiedPaneLiveSnapshot {
    const geometry = this.page.committedGeometry();
    const transport = this.transport.sessionSwitchState();
    const busy = this.switchPending || this.refitPending || this.reconnecting || this.transport.endpointReplacementBusy();
    return Object.freeze({
      connected: this.connected,
      disposed: this.disposed,
      live: this.connected && !this.disposed && !this.reconnecting && geometry.committed && transport.socketState === "open",
      busy,
      identityVerified: this.identityVerified,
      operationToken: this.operationToken,
      incarnationKey: this.currentIdentity.incarnationKey,
      ...(this.currentIdentity.resolved ? { identity: this.currentIdentity.resolved } : {}),
      columns: geometry.columns,
      rows: geometry.rows,
      transportGeneration: transport.generation,
    });
  }

  state(): UnifiedPaneControllerState {
    return Object.freeze({
      connected: this.connected, disposed: this.disposed, incarnationKey: this.currentIdentity.incarnationKey, snapshotGeneration: this.snapshotGeneration,
      ...(this.projectionDetail ? { projectionDetail: this.projectionDetail } : {}),
      counters: Object.freeze({ ...this.counters }),
    });
  }

  // Inventory detail is presentation-only and must name this controller's
  // exact resolved incarnation. Because an in-place session switch replaces
  // that incarnation, the guard reads the CURRENT identity: a caller holding a
  // stale key is refused and the detail it carried never reaches the new
  // session. It never reaches transport, capability, input, resize, takeover,
  // or terminal mutation paths.
  updateProjectionDetail(incarnationKey: string, detail: UnifiedInventoryDetail | undefined): boolean {
    if (this.disposed || incarnationKey !== this.currentIdentity.incarnationKey) return false;
    if (this.projectionDetail === detail) return true;
    this.projectionDetail = detail;
    this.notifyProjectionDetail(detail);
    return true;
  }

  currentPanePath(): Readonly<{ panePath?: string; panePathLossy?: boolean }> {
    return Object.freeze({
      ...(this.lastPanePath ? { panePath: this.lastPanePath } : {}),
      ...(this.lastPanePathLossy ? { panePathLossy: true } : {}),
    });
  }

  syncFreshPanePath(): void {
    if (this.disposed || !this.identityVerified) return;
    this.panePathRefreshAbort?.abort();
    const abort = new AbortController();
    this.panePathRefreshAbort = abort;
    void this.refreshPanePath(abort.signal).finally(() => {
      if (this.panePathRefreshAbort === abort) this.panePathRefreshAbort = undefined;
    });
  }

  updatePanePath(incarnationKey: string, panePath: string | undefined, readOrder?: number, panePathLossy = false): boolean {
    if (this.disposed || !this.identityVerified || incarnationKey !== this.currentIdentity.incarnationKey) return false;
    if (readOrder !== undefined) {
      if (readOrder < this.panePathReadOrder) return false;
      this.panePathReadOrder = readOrder;
    }
    this.lastPanePath = panePath;
    this.lastPanePathLossy = Boolean(panePath && panePathLossy);
    this.page.setPanePath(panePathLossy ? undefined : panePath);
    return true;
  }

  private async refreshPanePath(
    signal: AbortSignal,
  ): Promise<Readonly<{ status: "ok"; panePath: string | undefined } | { status: "missing" } | { status: "error" }>> {
    const key = this.currentIdentity.incarnationKey;
    if (this.disposed || !this.identityVerified || key === null) {
      return Object.freeze({ status: "missing" as const });
    }
    const hostEpoch = this.panePathHostEpoch;
    try {
      const snapshot = await this.host.resolveInventory(signal, this.snapshotGeneration);
      if (
        signal.aborted
        || this.disposed
        || !this.identityVerified
        || hostEpoch !== this.panePathHostEpoch
        || key !== this.currentIdentity.incarnationKey
      ) {
        return Object.freeze({ status: "error" as const });
      }
      this.snapshotGeneration = Math.max(this.snapshotGeneration, snapshot.generation);
      if (snapshot.readOrder < this.panePathReadOrder) {
        return Object.freeze({ status: "error" as const });
      }
      this.panePathReadOrder = snapshot.readOrder;
      const resolution = resolveDraftScope(snapshot.inventory, key);
      if (resolution.kind !== "found") {
        if (resolution.kind === "missing") {
          const identity = sessionScopeIdentity(key);
          const realm = snapshot.inventory.realms.find((candidate) => candidate.name === identity?.realm);
          const server = realm?.servers.find((candidate) => candidate.label === identity?.server);
          if (!realm || realm.error || server?.status !== "ok" || server.error) {
            return Object.freeze({ status: "error" as const });
          }
          this.lastPanePath = undefined;
          this.lastPanePathLossy = false;
          this.page.setPanePath(undefined);
          return Object.freeze({ status: "missing" as const });
        }
        return Object.freeze({ status: "error" as const });
      }
      const resolvedPath = resolvablePanePath(resolution.session);
      this.lastPanePath = resolution.session.panePath;
      this.lastPanePathLossy = Boolean(resolution.session.panePathLossy);
      this.page.setPanePath(resolvedPath);
      return Object.freeze({ status: "ok" as const, panePath: resolvedPath });
    } catch {
      return Object.freeze({ status: "error" as const });
    }
  }

  // The projection observer renders a badge and nothing else. Like every
  // other observation on this controller it carries no product authority, so
  // its exception must never be read as a failure of the work that ran it:
  // inside the switch commit that would convert an already committed B into
  // a terminal `attachment_failed` verdict over a healthy session, and inside
  // the shared presentation refresh it would strand every later pane.
  private notifyProjectionDetail(detail: UnifiedInventoryDetail | undefined): void {
    try { this.host.observer?.projectionDetail?.(detail); } catch { /* observation has no product authority */ }
  }

  private async sessionInventory(_refresh: boolean, signal: AbortSignal, readAfter?: number): Promise<SessionSwitcherInventory> {
    const snapshot = await this.host.resolveInventory(signal, this.snapshotGeneration, readAfter);
    if (signal.aborted || this.disposed) throw new DOMException("session inventory superseded", "AbortError");
    // Reads can resume out of order; the consumed generation never moves back.
    this.snapshotGeneration = Math.max(this.snapshotGeneration, snapshot.generation);
    return switcherInventory(snapshot.inventory, snapshot.readOrder);
  }

  private blockedSessionMessage(session: DashboardSession): string {
    const state = session.unified?.state;
    if (state === undefined) return "Unified terminal unavailable";
    if (state === "open" || state === "adoptable") return "";
    return unifiedBlockedMessage(state);
  }

  private runtimeIdentity(session: DashboardSession): RuntimePaneIdentity {
    const aliasLabel = session.aliases[0]?.displayAlias;
    const imageRealm = session.canStageImages ? session.realm : undefined;
    return Object.freeze({
      resolved: Object.freeze({
        selector: Object.freeze({ realm: session.realm, server: session.server, name: session.name }),
        incarnationKey: session.draftScope,
        sessionId: session.sessionId,
      }),
      incarnationKey: session.draftScope,
      sessionName: session.name,
      ...(aliasLabel ? { aliasLabel } : {}),
      ...(imageRealm ? { imageRealm } : {}),
      session,
    });
  }

  private prepareSessionSwitch(session: DashboardSession, abort: AbortController, csrf = csrfToken()): PreparedSessionSwitch {
    const identity = this.runtimeIdentity(session);
    const preferenceScope = this.options.canRenameSession === false
      ? undefined
      : stableSessionPreferenceKey(session.realm, session.server, session.name);
    const historyRows = readTerminalScrollbackRowsWithFallback(preferenceScope, session.draftScope);
    // Another session's stream: nothing to resume.
    const endpoint = this.buildEndpoint(session.handles.control, historyRows, false, csrf);
    const presentation = Object.freeze({
      sessionName: session.name,
      // The tag names the session B is now bound to, alias included, so an
      // in-place switch never leaves A's alias standing over B's transcript.
      ...(identity.aliasLabel ? { aliasLabel: identity.aliasLabel } : {}),
      composerStorageScope: session.draftScope,
      ...(preferenceScope ? { preferenceScope } : {}),
      historyRows,
      panePath: resolvablePanePath(session),
      panePathKnown: true,
      ...(identity.imageRealm && this.options.stageImageForRealm ? {
        stageImage: (file: File, signal: AbortSignal) => this.options.stageImageForRealm!(identity.imageRealm!, file, signal),
      } : {}),
    });
    const replaceLocation = this.host.prepareLocation?.(session);
    return Object.freeze({ abort, session, identity, endpoint, presentation, ...(replaceLocation ? { replaceLocation } : {}) });
  }

  private handleSessionRenamed(result: SessionRenameSuccess): void {
    if (this.disposed) return;
    const prev = this.currentIdentity;
    const nextSelector = Object.freeze({ realm: result.realm, server: result.server, name: result.name });
    const nextResolved = prev.resolved
      ? Object.freeze({ ...prev.resolved, selector: nextSelector, sessionId: result.sessionId })
      : (prev.incarnationKey
        ? Object.freeze({ selector: nextSelector, incarnationKey: prev.incarnationKey, sessionId: result.sessionId })
        : undefined);
    this.currentIdentity = Object.freeze({
      ...prev,
      ...(nextResolved ? { resolved: nextResolved } : {}),
      sessionName: result.name,
      ...(prev.session ? { session: Object.freeze({ ...prev.session, name: result.name }) } : {}),
    });
    this.host.onSessionRenamed?.(result);
  }

  private sessionSwitchState(): SessionSwitchBoundState {
    let urlIdentity: string | null = null;
    try { urlIdentity = new URLSearchParams(window.location.hash.replace(/^#/, "")).get("draft_scope"); } catch { /* diagnostic only */ }
    const page = this.page.sessionSwitchState();
    const transport = this.transport.sessionSwitchState();
    return Object.freeze({
      operationToken: this.operationToken,
      identity: this.currentIdentity.incarnationKey,
      urlIdentity,
      transcriptOwner: page.transcriptOwner,
      retryToken: transport.retryToken,
      socketGeneration: transport.generation,
      socketState: transport.socketState,
      draftScope: page.draftScope,
      imageRealm: this.currentIdentity.imageRealm ?? null,
      controlOfferIdentity: this.lastControlHandleIdentity,
      admission: page.admission,
    });
  }

  private observeSessionSwitch(phase: SessionSwitchCommitPhase): void {
    const observer = this.host.observer?.sessionSwitchPhase;
    if (!observer) return;
    try { observer(phase, () => this.sessionSwitchState()); } catch { /* observation has no product authority */ }
  }

  private observeAuthorityResult(kind: "source_remint" | "identity_remint" | "takeover", stage: "resolved" | "discarded" | "recorded", operation: number, identity: string | null): void {
    try {
      this.host.observer?.authorityResult?.(Object.freeze({
        kind, stage, operation, currentOperation: this.operationToken,
        identity, currentIdentity: this.currentIdentity.incarnationKey,
      }));
    } catch { /* observation has no product authority */ }
  }

  // Deliberately a void-typed, non-async method: an `await` cannot be inserted
  // into this authoritative transition without making the build fail. Every
  // fallible B value is already in `prepared`; any unexpected settlement
  // exception after identity replacement becomes a visible terminal B fault.
  private commitSessionSwitch(prepared: PreparedSessionSwitch): void {
    let crossedPointOfNoReturn = false;
    try {
      this.operationToken += 1;
      this.reloadMintAbort?.abort();
      this.reloadMintAbort = undefined;
      this.forgetReloadHandle();
      prepared.abort.abort();
      this.transport.invalidateEndpointWork();
      this.observeSessionSwitch("operation_invalidated");

      this.currentIdentity = prepared.identity;
      this.identityVerified = true;
      this.panePathRefreshAbort?.abort();
      this.panePathRefreshAbort = undefined;
      this.lastPanePath = prepared.session.panePath;
      this.lastPanePathLossy = Boolean(prepared.session.panePathLossy);
      this.currentSource = null;
      crossedPointOfNoReturn = true;
      this.observeSessionSwitch("identity_replaced");
      this.host.onIdentityReplaced?.(prepared.identity.resolved!, prepared.session);
      // A's inventory detail is presentation-only and named A's incarnation, so
      // it does not describe B. Clear it inside the same commit: otherwise a
      // pane that switched away from a rotation-deferred session would keep
      // rendering that detail until the next shared presentation refresh.
      if (this.projectionDetail !== undefined) {
        this.projectionDetail = undefined;
        this.notifyProjectionDetail(undefined);
      }
      this.committedOnce = false;
      this.minIdentityReadOrder = 0;
      this.lastControlHandle = prepared.session.handles.control;
      this.lastControlHandleIdentity = prepared.identity.incarnationKey;
      this.host.onHandleConsumed?.(prepared.session.handles.control, this.snapshotGeneration);
      this.counters.switches += 1;
      this.page.replaceSessionPresentation(prepared.presentation);
      this.observeSessionSwitch("presentation_replaced");
      prepared.replaceLocation?.();
      this.observeSessionSwitch("location_replaced");
      this.transport.replaceEndpoint(prepared.endpoint, "session_switch");
      this.observeSessionSwitch("endpoint_replaced");
    } catch {
      if (!crossedPointOfNoReturn) throw new Error("session switch commit failed before identity replacement");
      // B is authoritative. Never let this escape to the async pre-commit
      // refusal catch, and never resurrect A.
      try { this.page.failSessionSwitch("attachment_failed"); } catch { /* B remains terminal even if rendering failed */ }
      this.observeSessionSwitch("terminal_failure");
    }
  }

  private async switchSession(
    session: DashboardSession,
    approvedVolatileToken = "",
  ): Promise<Readonly<{ ok: boolean; message: string }>> {
    if (this.disposed || this.options.capabilityMode !== "control") return Object.freeze({ ok: false, message: "Switch unavailable" });
    if (this.promotionPending) return Object.freeze({ ok: false, message: "Opening workspace…" });
    if (this.refitPending) return Object.freeze({ ok: false, message: "Width refit is still finishing" });
    if (this.switchPending) return Object.freeze({ ok: false, message: "Switching…" });
    if (this.reconnecting || this.transport.endpointReplacementBusy()) return Object.freeze({ ok: false, message: "Reconnecting — try again" });
    if (session.draftScope === this.currentIdentity.incarnationKey) return Object.freeze({ ok: false, message: "Already open" });
    if (session.unified?.state !== "open" && session.unified?.state !== "adoptable") {
      return Object.freeze({ ok: false, message: this.blockedSessionMessage(session) });
    }

    this.cancelDictation();
    this.switchPending = true;
    // The pending phase does not revoke A: its reconnect/remint work remains
    // valid until the one synchronous commit below makes B current.
    const operation = this.operationToken;
    const switchAbort = new AbortController();
    this.switchAbort = switchAbort;
    try {
      if (session.unified.state === "adoptable") {
        this.counters.adoptions += 1;
        const authority = authorityFromDraftScope(session.draftScope);
        const csrf = await refreshCSRFToken(switchAbort.signal);
        if (operation !== this.operationToken || this.disposed) return Object.freeze({ ok: false, message: "Switch superseded" });
        const response = await boundedFetch("/api/session-adoptions", {
          method: "POST", cache: "no-store", credentials: "same-origin",
          headers: { "Content-Type": "application/json", "X-Persea-CSRF": csrf },
          body: JSON.stringify({
            realm: session.realm,
            server: session.server,
            session_id: session.sessionId,
            history_rows: ADOPTION_HISTORY_ROWS,
            ...(authority ? { authority } : {}),
          }),
          signal: switchAbort.signal,
        });
        if (operation !== this.operationToken || this.disposed) return Object.freeze({ ok: false, message: "Switch superseded" });
        if (!response.ok) {
          const raw = (await response.text().catch(() => "")).trim();
          const code = /^[a-z][a-z0-9_]{0,63}$/.test(raw) ? raw : "adoption_unavailable";
          return Object.freeze({ ok: false, message: adoptFailureMessage(code, response.status) });
        }
      }
      if (operation !== this.operationToken || this.disposed) return Object.freeze({ ok: false, message: "Switch superseded" });
      let switchCsrf = await refreshCSRFToken(switchAbort.signal);
      if (operation !== this.operationToken || this.disposed || switchAbort.signal.aborted) return Object.freeze({ ok: false, message: "Switch superseded" });

      // Revalidate volatile Composer content immediately before committing so
      // attachments or non-durable text added while adoption was pending are
      // never silently discarded.
      let confirmedToken = approvedVolatileToken;
      let promptedPreCommit = false;
      for (;;) {
        const liveToken = this.page.volatileComposerContentToken();
        if (!liveToken || liveToken === confirmedToken) break;
        promptedPreCommit = true;
        const confirmed = await this.page.confirmDiscardVolatileComposer("switch", session.name);
        if (operation !== this.operationToken || this.disposed || switchAbort.signal.aborted) {
          return Object.freeze({ ok: false, message: "Switch superseded" });
        }
        if (!confirmed) {
          return Object.freeze({ ok: false, message: "Switch cancelled — Composer draft kept." });
        }
        confirmedToken = liveToken;
        switchCsrf = await refreshCSRFToken(switchAbort.signal);
        if (operation !== this.operationToken || this.disposed || switchAbort.signal.aborted) {
          return Object.freeze({ ok: false, message: "Switch superseded" });
        }
      }
      if (promptedPreCommit && this.page.volatileComposerContentToken() !== "" && this.page.volatileComposerContentToken() !== confirmedToken) {
        return Object.freeze({ ok: false, message: "Switch cancelled — Composer draft kept." });
      }

      const prepared = this.prepareSessionSwitch(session, switchAbort, switchCsrf);
      this.host.beforeSessionSwitch?.(session);
      this.observeSessionSwitch("precomputed");
      this.commitSessionSwitch(prepared);
      return Object.freeze({ ok: true, message: "" });
    } catch {
      return Object.freeze({ ok: false, message: switchAbort.signal.aborted ? "Switch superseded" : "Adoption unavailable" });
    } finally {
      if (this.switchAbort === switchAbort) {
        this.switchAbort = undefined;
        this.switchPending = false;
      }
    }
  }

  private recordControlHandle(minted: string, identity: string | null): void {
    if (this.options.capabilityMode === "control") {
      this.lastControlHandle = minted;
      this.lastControlHandleIdentity = identity;
    }
  }

  private rememberSource(source: string): void {
    this.currentSource = source;
    // PREPARE proves this attachment acquired the lease and received a fresh
    // live source binding; promote its winning control handle into our
    // lastOwnedControlHandle before clearing the pre-PREPARE offer handle.
    if (this.options.capabilityMode === "control" && this.lastControlHandle && this.lastControlHandleIdentity === this.currentIdentity.incarnationKey) {
      this.lastOwnedControlHandle = this.lastControlHandle;
      this.lastOwnedControlHandleIdentity = this.lastControlHandleIdentity;
    }
    this.lastControlHandle = undefined;
    this.lastControlHandleIdentity = null;
    const mintReloadHandle = this.host.mintReloadHandle;
    const rememberReloadHandle = this.host.rememberReloadHandle;
    if (!mintReloadHandle || !rememberReloadHandle) return;
    const operation = this.operationToken;
    const identity = this.currentIdentity.incarnationKey;
    this.reloadMintAbort?.abort();
    const abort = new AbortController();
    this.reloadMintAbort = abort;
    void mintReloadHandle(source, abort.signal).then((handle) => {
      if (abort.signal.aborted || operation !== this.operationToken || this.disposed || identity !== this.currentIdentity.incarnationKey) return;
      this.host.rememberReloadHandle?.(handle, Object.freeze({ incarnationKey: identity, verified: this.identityVerified }));
    }).catch(() => {
      if (operation === this.operationToken && identity === this.currentIdentity.incarnationKey) this.forgetReloadHandle();
    }).finally(() => {
      if (this.reloadMintAbort === abort) this.reloadMintAbort = undefined;
    });
  }

  private forgetReloadHandle(): void {
    try { this.host.forgetReloadHandle?.(); } catch { /* reload recovery is best-effort */ }
  }

  private buildEndpoint(minted: string, historyRows = this.page.currentScrollbackRows(), resume = true, csrf = csrfToken()): AttachmentEndpoint {
    const { capabilityMode: mode, engine } = this.options;
    return Object.freeze({ url: attachmentURL(minted, mode), protocols: Object.freeze(attachmentProtocols(minted, mode, historyRows, engine, resume ? this.page.resumeProtocol() : undefined, csrf)) });
  }

  // Source-binding re-mint (the fast reconnect path), capturing the handle so
  // the takeover offer stays current.
  private async mintFromSource(signal: AbortSignal, source: string): Promise<AttachmentEndpoint> {
    const operation = this.operationToken;
    const identity = this.currentIdentity.incarnationKey;
	if (this.refitResult && source === this.refitResultSource) {
		const result = await this.refitResult;
		if (!result.ok || result.successorSource === "") throw new ReconnectRefusal("refit_faulted");
	}
    this.counters.sourceRemints += 1;
    const minted = await freshHandle(source, this.options.capabilityMode, signal);
    this.observeAuthorityResult("source_remint", "resolved", operation, identity);
    await this.page.waitForWritesToDrain(250, signal);
    if (operation !== this.operationToken || this.disposed || signal.aborted) {
      this.observeAuthorityResult("source_remint", "discarded", operation, identity);
      throw new DOMException("endpoint superseded", "AbortError");
    }
    this.recordControlHandle(minted, identity);
    this.observeAuthorityResult("source_remint", "recorded", operation, identity);
    const csrf = await refreshCSRFToken(signal);
    if (operation !== this.operationToken || this.disposed || signal.aborted) {
      throw new DOMException("endpoint superseded", "AbortError");
    }
    return this.buildEndpoint(minted, undefined, true, csrf);
  }

  // Identity re-mint: used when no source binding is available (a reopened
  // tab whose one-time handle was consumed) or the binding expired. It
  // resolves this pane's session by its PINNED incarnation key, adopts it when
  // it is idle, and mints a fresh handle from the inventory — so reopening the
  // page re-establishes the SAME session with no operator action. Genuinely
  // unresolvable identities reject terminally. It never resolves by name.
  private async identityEndpoint(signal: AbortSignal): Promise<AttachmentEndpoint> {
    const operation = this.operationToken;
    this.counters.identityRemints += 1;
    const key = this.currentIdentity.incarnationKey;
    if (key === null) {
      this.host.observer?.identityResolve?.("identity_invalid");
      throw new ReconnectRefusal("identity_invalid");
    }
    const readAfter = this.minIdentityReadOrder > 0 ? this.minIdentityReadOrder : undefined;
    const snapshot = await this.host.resolveInventory(
      signal,
      this.snapshotGeneration,
      readAfter,
      Object.freeze({ incarnationKey: key, mode: this.options.capabilityMode }),
    );
    this.observeAuthorityResult("identity_remint", "resolved", operation, key);
    if (operation !== this.operationToken || this.disposed) {
      this.observeAuthorityResult("identity_remint", "discarded", operation, key);
      throw new DOMException("identity superseded", "AbortError");
    }
    // Reads can resume out of order; the consumed generation never moves back.
    this.snapshotGeneration = Math.max(this.snapshotGeneration, snapshot.generation);
    const resolution = resolveDraftScope(snapshot.inventory, key);
    if (resolution.kind === "missing") {
      const identity = sessionScopeIdentity(key);
      const realm = snapshot.inventory.realms.find((realm) => realm.name === identity?.realm);
      const server = realm?.servers.find((server) => server.label === identity?.server);
      // Only a complete inventory from a healthy server establishes absence.
      if (!realm || realm.error || server?.status !== "ok" || server.error) throw new Error("session inventory unavailable");
      this.host.observer?.identityResolve?.("session_gone");
      throw new ReconnectRefusal("session_gone");
    }
    if (resolution.kind === "ambiguous") {
      this.host.observer?.identityResolve?.("identity_ambiguous");
      throw new ReconnectRefusal("identity_ambiguous");
    }
    const session = resolution.session;
    const unifiedState = session.unified?.state;
    if (unifiedState === "recovering") {
      // Broker-side capture-authoritative observer recovery is actively
      // rebuilding this session's journal generation: retry via bounded backoff.
      throw new Error("session generation recovering");
    }
    if (unifiedState !== "open" && unifiedState !== "adoptable") {
      this.host.observer?.identityResolve?.("unified_unavailable");
      throw new ReconnectRefusal("unified_unavailable");
    }
    if (unifiedState === "adoptable") {
      const authority = authorityFromDraftScope(key);
      if (!authority) {
        this.host.observer?.identityResolve?.("identity_invalid");
        throw new ReconnectRefusal("identity_invalid");
      }
      this.counters.adoptions += 1;
      const csrf = await refreshCSRFToken(signal);
      if (operation !== this.operationToken || this.disposed) {
        this.observeAuthorityResult("identity_remint", "discarded", operation, key);
        throw new DOMException("identity superseded", "AbortError");
      }
      const adopt = await boundedFetch("/api/session-adoptions", {
        method: "POST", cache: "no-store", credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-Persea-CSRF": csrf },
        body: JSON.stringify({ realm: session.realm, server: session.server, session_id: session.sessionId, history_rows: ADOPTION_HISTORY_ROWS, authority }), signal,
      });
      this.observeAuthorityResult("identity_remint", "resolved", operation, key);
      if (operation !== this.operationToken || this.disposed) {
        this.observeAuthorityResult("identity_remint", "discarded", operation, key);
        throw new DOMException("identity superseded", "AbortError");
      }
      if (!adopt.ok) {
        const code = (await adopt.text().catch(() => "")).trim();
        if (code === "session_gone") {
          this.host.observer?.identityResolve?.("session_gone");
          throw new ReconnectRefusal("session_gone");
        }
        if (
          code === "not_permitted"
          || code === "blocked_alt_screen"
          || code === "blocked_multi_pane"
          || code === "blocked_multi_window"
        ) {
          this.host.observer?.identityResolve?.("unified_unavailable");
          throw new ReconnectRefusal("unified_unavailable");
        }
        throw new Error("adoption unavailable");
      }
    }
    const minted = session.handles[this.options.capabilityMode];
    await this.page.waitForWritesToDrain(250, signal);
    if (operation !== this.operationToken || this.disposed || signal.aborted) {
      this.observeAuthorityResult("identity_remint", "discarded", operation, key);
      throw new DOMException("identity superseded", "AbortError");
    }
    this.identityVerified = true;
    this.panePathReadOrder = Math.max(this.panePathReadOrder, snapshot.readOrder);
    this.lastPanePath = session.panePath;
    this.lastPanePathLossy = Boolean(session.panePathLossy);
    this.page.setPanePath(resolvablePanePath(session));
    this.recordControlHandle(minted, key);
    this.host.onHandleConsumed?.(minted, snapshot.generation);
    this.observeAuthorityResult("identity_remint", "recorded", operation, key);
    this.host.observer?.identityResolve?.("minted");
    const csrf = await refreshCSRFToken(signal);
    if (operation !== this.operationToken || this.disposed || signal.aborted) {
      throw new DOMException("identity superseded", "AbortError");
    }
    return this.buildEndpoint(minted, undefined, true, csrf);
  }

  // A forwarding sink: every transport callback reaches the page unchanged
  // and its verdict is returned unchanged; the observer is read dynamically
  // from this.host so promoting a pane into a workspace swaps observation cleanly.
  private observingSink(): AttachmentTransportSink {
    const page = this.page;
    return Object.freeze({
      openTransport: (generation: number) => {
        page.openTransport(generation);
        this.host.observer?.openTransport?.(generation);
      },
      receiveDecoded: (generation: number, value: unknown) => {
        const verdict = page.receiveDecoded(generation, value);
        const frameObserver = this.host.observer?.frame;
        if (frameObserver && value !== null && typeof value === "object") {
          const record = value as Record<string, unknown>;
          frameObserver(generation, Object.freeze({
            type: String(record.type),
            ...(typeof record.kind === "string" ? { kind: record.kind } : {}),
            ...(typeof record.columns === "number" ? { columns: record.columns } : {}),
            ...(typeof record.rows === "number" ? { rows: record.rows } : {}),
            ...(typeof record.mode === "string" ? { mode: record.mode } : {}),
            ...(typeof record.reason === "string" ? { reason: record.reason } : {}),
          }), verdict);
        }
        return verdict;
      },
      transportClosed: (generation: number, reason: string) => {
        if (reason === "unified_reattach") {
          // Broker restart / unified_unavailable recovery must inspect an
          // inventory read started AFTER this close, never a cached pre-restart
          // snapshot or an in-flight read started before the restart.
          this.minIdentityReadOrder = Math.max(this.minIdentityReadOrder, nextInventoryReadOrder());
        }
        // The observer hears the close first: the page may react to it at
        // once (a burst stop detaches, a lease_held claim reopens), and those
        // reactions must reach the observer after the close that caused them,
        // not be overwritten by it. If the host intentionally suspended/cooled
        // a Warm-parked pane in response to this close, transition the page
        // cleanly as an internal page_hidden suspension so hidden cells never
        // accumulate stale connection banners, burst counters, or notices.
        const wasSuspended = this.resumeOnRestore;
        this.host.observer?.transportClosed?.(generation, reason);
        const pageReason = !wasSuspended && this.resumeOnRestore ? "page_hidden" : reason;
        page.transportClosed(generation, pageReason);
      },
      reconnectStatus: (status: ReconnectStatus) => {
        this.reconnecting = status.state === "WAITING" || status.state === "ATTEMPTING";
        page.reconnectStatus(status);
        this.host.observer?.reconnectStatus?.(status);
      },
      operationalRefusal: (generation: number, code: string) => {
        page.operationalRefusal(generation, code);
        this.host.observer?.operationalRefusal?.(generation, code);
      },
      inputResult: (generation: number, through: number, code: InputResultCode) => page.inputResult(generation, through, code),
      inputResumeResult: (generation: number, outcome: InputResumeOutcome) => page.inputResumeResult(generation, outcome),
      afterConsumed: (generation: number, done: () => void) => page.afterConsumed(generation, done),
    });
  }
}
