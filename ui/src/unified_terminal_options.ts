// Public terminal page options, viewport integration, and insertion results.
import type { AgentInsertTarget, AgentRefInsertResult } from "./agent_row";
import type { InsertEditors } from "./insert_editors";
import type { AttachmentPagePort } from "./attachment_port";
import type { ComposerStagedImage } from "./composer_attachments";
import type { SnippetServicePort } from "./snippet_client";
import type { ScrollbackRows } from "./scrollback_preferences";
import type { OperatorPreferencePort } from "./operator_preferences";
import type { CommitFocusContext } from "./unified_focus_claim";
import type { SessionSwitcherInventory } from "./session_switcher";
import type { DashboardSession } from "./dashboard";
import type { WorkspaceRecord } from "./workspace_api";
import type { WidthRefitAttempt } from "./unified_terminal_geometry_types";
import type { FileLinkTarget, FileOpenAnchor } from "./terminal_links";
import type { AgentGroupOrderSource } from "./agent_groups";
import type { TerminalIdentityAgentOpenTarget } from "./terminal_identity_agents";
import type { SessionRenameSuccess } from "./session_rename_client";

// The slice of VisualViewport the page consumes. Injected so a harness can
// drive keyboard open/close; production passes nothing and the page reads
// window.visualViewport.
export type UnifiedViewportInsetSource = Readonly<{
  readonly height: number;
  readonly scale: number;
  readonly offsetLeft: number;
  readonly offsetTop: number;
  addEventListener(type: "resize" | "scroll", listener: () => void): void;
  removeEventListener(type: "resize" | "scroll", listener: () => void): void;
}>;

// How an insert ended, in the operator's terms. The sheet renders one fixed
// sentence for each: nothing is ever dropped silently.
// ATTACHED: too long for one paste, so it became a file in the composer.
// TOO_LARGE: too long for one paste, and it could not be attached either.
export type InsertTextResult = "SENT" | "COMPOSER" | "ATTACHED" | "TOO_LARGE" | "REFUSED_NO_CONTROL" | "REFUSED_EMPTY" | "REFUSED_DESTROYED";

// A host can keep the live surface during automatic lease reclamation,
// and show progress or refusal on its own manual Take control button.
export type TakeoverUIState = Readonly<{ status: "idle" | "reclaiming" | "pending" | "failed"; code?: string }>;

/** Where Insert goes while the operator was last in the quick shell and not in this terminal. */
export type QuickShellInsertPort = Readonly<{
  engaged(): boolean;
  target(): AgentInsertTarget | undefined;
  insert(text: string, expectedScope: string, opts: Readonly<{ placement: "inline"; beforeFocus: () => void }>): AgentRefInsertResult;
}>;

export type UnifiedQuickShellUIState = Readonly<{
  available: boolean;
  open: boolean;
  live: boolean;
  liveCount: number;
  minimized: boolean;
  /** The quick shell on screen, by its draft scope. */
  shownScope?: string;
  /** Where a quick shell belongs, as the server last listed it. */
  listedShell?: (draftScope: string) => Readonly<{ workspaceScope?: string }> | undefined;
  detachedTtlSeconds?: number;
  insert?: QuickShellInsertPort;
  /** Marks a quick shell in the drawer. True when only the button of a closed drawer can show it. */
  preview?: (draftScope: string | undefined) => boolean;
}>;

export type UnifiedTerminalPageOptions = Readonly<{
  root: HTMLElement;
  port: AttachmentPagePort;
  capabilityMode: "observe" | "control";
  styleNonce: string;
  historyRows?: ScrollbackRows;
  scrollbackScope?: string;
  // Stable logical session key (`JSON.stringify([realm, server, name])`) used
  // for device-local font zoom, Composer height, and scrollback overrides so
  // ordinary sessions keep their visual preferences across host reboots and
  // tmux server restarts. Omitted for ephemeral Quick Shells.
  preferenceScope?: string;
  // Optional device-local font-override namespace (e.g. a workspace or scratch
  // workspace ID) so workspace panes persist their per-terminal zoom separately
  // from standalone views and other workspaces showing the same tmux session.
  fontScopeContext?: string;
  // Whether the session info drawer exposes the in-place tmux session rename
  // form. Defaults to true when aliasSession/sessionSwitch is present; false
  // for ephemeral Quick Shells (which use Keep to name themselves).
  canRenameSession?: boolean;
  onSessionRenamed?(result: SessionRenameSuccess): void;
  onScrollbackChanged?(rows: ScrollbackRows): void;
  reloadRecordedHistory?(): boolean;
  // Display-only session name from the URL fragment, shown in the reconnecting
  // strip ("Reconnecting to <name>…") so a reopen names what it is restoring.
  // No authority: the attached session is fixed by the handle.
  sessionName?: string;
  // Display-only alias from the URL fragment / the pane controller's resolved
  // identity, shown beside the name in the top bar's session tag. Like
  // sessionName it carries no authority: the attached session is fixed by the
  // handle. Absent when the session has no alias.
  aliasLabel?: string;
  viewportInset?: UnifiedViewportInsetSource;
  // Draft-persistence scope for the composer, carried by the terminal URL's
  // display-only draft_scope fragment field (same plumbing as the legacy
  // page). Absent, the composer runs storage-degraded: drafts live only in
  // this tab.
  composerStorageScope?: string;
  canDictate?(): boolean;
  isDesignatedPane?(): boolean;
  designatePane?: () => void;
  // Image staging for the composer, present exactly when the dashboard's
  // inventory advertised the capability for this session's realm (the
  // display/UX-only image_realm fragment field). The server re-authorizes
  // every upload regardless; absence means the composer has no image
  // affordance at all.
  stageImage?(file: File, signal: AbortSignal): Promise<ComposerStagedImage>;
  rememberSource(source: string): void;
  // `rows` rides the same generation refit when the operator typed both; an
  // absent rows keeps the predecessor's height (the engine's default).
  refitWidth?(columns: number, rows?: number): WidthRefitAttempt;
  // Control-takeover claim: resolves a fresh takeover endpoint for this
  // session (given the last prepared source when one exists) which the page
  // hands to its port. Present only in control mode. When reclaimOnly is true
  // (passive auto-reconnect after silent loss), the server only transfers if
  // the incumbent lease still matches this tab's own abandoned control handle.
  takeControl?(
    source: string | undefined,
    signal: AbortSignal,
    options?: Readonly<{ reclaimOnly?: boolean }>,
  ): Promise<Readonly<{ url: string; protocols: readonly string[] }>>;
  // Observes manual takeover pending/failed/idle transitions for hosts that
  // render their own Take control button above the terminal.
  onTakeoverState?(state: TakeoverUIState): void;
  // Whether initial attachment carries explicit operator intent to auto-claim
  // an active lease held elsewhere. Defaults to true for trusted in-document
  // opens; passive handle-free arrivals pass false so an active controller is
  // never displaced without an explicit confirmation.
  initialClaimIntent?: boolean;
  // Transition from a lease_held / control_displaced notice into a fresh
  // read-only observe attachment (minting a fresh observe handle from
  // inventory rather than reusing a consumed control handle).
  watchReadOnly?: Readonly<{
    href(): string;
    activate(): Promise<void> | void;
  }>;
  // Transition from a read-only observe page into an explicit control
  // attachment (minting a fresh control handle with claimIntent = true).
  switchToControl?: Readonly<{
    href(): string;
    activate(): Promise<void> | void;
  }>;
  // First COMMIT of this page's lifetime; the app clears its one-shot
  // takeover offer here, mirroring the legacy page.
  onFirstCommit?(): void;
  // Every successful admission commit. Unlike onFirstCommit, this runs again
  // after an explicit session switch so session memory memory can record the new exact
  // identity only after the new session is genuinely live.
  onCommit?(generation: number): void;
  // Fired inside applyMode() only after queued backlog writes and their flow
  // acknowledgements have drained and control/observe authority is genuinely
  // effective on screen.
  onModeApplied?(mode: "control" | "observe", generation: number): void;
  // inventory(…, readAfter) returns a list whose read started after that read
  // order (inventory_read_order.ts), so it cannot predate an alias save.
  aliasSession?: Readonly<{
    currentDraftScope(): string | null;
    inventory(refresh: boolean, signal: AbortSignal, readAfter?: number): Promise<SessionSwitcherInventory>;
  }>;
  sessionSwitch?: Readonly<{
    currentDraftScope(): string | null;
    inventory(refresh: boolean, signal: AbortSignal, readAfter?: number): Promise<SessionSwitcherInventory>;
    blockedMessage(session: DashboardSession): string;
    select(session: DashboardSession, approvedVolatileToken?: string): Promise<Readonly<{ ok: boolean; message: string }>>;
    siblingLiveScopes?(): ReadonlySet<string>;
    focusSibling?(session: DashboardSession): void;
    canSplitSession?(session: DashboardSession, direction: "row" | "column"): boolean;
    splitSession?(session: DashboardSession, direction: "row" | "column"): void;
    canOpenSessionAsTab?(session: DashboardSession): boolean;
    openSessionAsTab?(session: DashboardSession): void;
    loadWorkspaces?(signal: AbortSignal): Promise<readonly WorkspaceRecord[]>;
    workspaceNamesForSession?(session: DashboardSession): readonly string[];
    activeWorkspaceLabel?(): string | undefined;
    agentGroupOrder?(): AgentGroupOrderSource | undefined;
    onOpenAllAgents?(query?: string): void;
    getFinishedKeys?(): ReadonlySet<string>;
    onJumpNextAttention?(): void;
  }>;
  // Focus-claim policy consulted on every COMMIT, AFTER the MODE_REQUEST has
  // been sent (that order is load-bearing, abd2dce) and only for the one
  // terminal.focus() the admission path makes. Absent, the page applies its
  // pointer rule (context.pointerRuleClaims). Returning true focuses xterm's
  // helper textarea — on a phone, that raises the keyboard.
  claimFocusOnCommit?(context: CommitFocusContext): boolean;
  // The ONE document-global snippets/clips service, supplied by the consumer
  // that owns the document (app.ts for a single terminal, WorkspacePage for a
  // workspace). The page is a subscriber and a caller; it never constructs
  // one, so six panes still poll once. Without a service the Clipboard control
  // is unavailable and no shared-text request is made.
  snippets?: SnippetServicePort;
  // The ONE document-global operator preference service. It is loaded by the
  // document owner before page construction, so its current theme and font
  // baseline are available before xterm opens and performs its first fit.
  preferences?: OperatorPreferencePort;
  // Workspace owns document navigation; a pane-local sheet must not offer a
  // Dashboard action that would tear down its siblings.
  workspaceCell?: boolean;
  // Workspace-owned sleep action shown in the session identity popover.
  // Disconnecting/sleeping the pane is owned by WorkspacePage, never by the page itself.
  onSleepPane?(): void;
  // Opens Dashboard -> Agents filtered to a specific agent handle or terminal
  // (used by the terminal identity popover's active/earlier agent links).
  onOpenAgent?(target: TerminalIdentityAgentOpenTarget): void;
  // Optional operator-configured external file preview endpoint advertised by
  // GET /api/capabilities. Absent leaves external preview fallback disabled.
  speechToText?: import("./capabilities").SpeechCapability;
  filePreviewUrl?: string;
  // Realms advertising built-in `/api/files/*` file-browser support.
  fileBrowserRealms?: readonly string[];
  // Realms advertising durable `/api/notes*` Markdown notes support.
  noteRealms?: readonly string[];
  // Absolute host root directory containing per-realm Notes directories (`<notesRoot>/<realm>`).
  notesRoot?: string;
  // Fallback realm name when composerStorageScope is absent (tests/mock panes).
  paneRealm?: string;
  // Active pane working directory (from `/api/inventory` `pane_path`) used to
  // resolve relative file path candidates when built-in file browser is enabled.
  panePath?: string;
  // True when the mount already received an authoritative panePath reading (even
  // if absent), preventing redundant per-pane inventory probes on initial COMMIT.
  panePathKnown?: boolean;
  // Passive exact-incarnation working-directory lookup used on cold verified
  // single-pane arrival or explicit click fallback.
  refreshPanePath?(signal: AbortSignal): Promise<
    Readonly<{ status: "ok"; panePath: string | undefined } | { status: "missing" } | { status: "error" }>
  >;
  // Claims a shared monotonic activation slot on the host file preview drawer
  // before async relative-link verification so a late completion cannot clobber
  // a newer open/close from another pane or gesture.
  beginFileActivation?(): number;
  // Optional in-place file preview drawer opener supplied by the document host
  // (Single Terminal or Workspace). Returning true handles the click in-place.
  onOpenFile?(target: FileLinkTarget, anchor?: FileOpenAnchor): boolean;
  // Optional toggle for opening the document host's file browser drawer on the
  // active realm (used by the Single Terminal toolbar button).
  onBrowseFiles?(realm: string): void;
  // Optional toggle for opening the document host's Notes drawer on the active
  // realm (used by the Single Terminal toolbar button and mobile sheet).
  onOpenNotes?(realm: string): void;
  /** The editors beside this terminal. While the operator works in one, an agent reference goes there. */
  insertEditors?: InsertEditors;
  // Optional toggle for opening or resuming the document host's ephemeral Quick
  // Shell drawer on standalone /terminal. Never passed to workspace cells or
  // Quick Shell's own inner terminal, preventing nested Quick Shells. With a
  // target it opens that shell instead, moving it here if it belongs elsewhere.
  onQuickShell?(target?: Readonly<{ draftScope: string; keep: boolean; movesFrom?: string }>): void;
}>;
