import "./attachment_page.css";
import "./app.css";
import "./dashboard.css";
import "./scrollback_control.css";
import { ADOPTION_HISTORY_ROWS, readScrollbackRows, readTerminalScrollbackRowsWithFallback } from "./scrollback_preferences";
import { installTapFeedback } from "./tap_feedback";

export type { AttachmentPagePort, FinalizeCause, FinalizeIntent, PortSendResult } from "./attachment_port";
export type { BrowserFrame, DecodedAttachmentFrame, ServerFrame } from "./attachment_protocol";
export { decodeBrowserFrame, decodeServerFrame, encodeBrowserFrame, encodeServerFrame } from "./attachment_wire";
export { WebSocketAttachmentTransport } from "./websocket_attachment_transport";

import { validateComposerStorageScope } from "./composer_storage_scope";
import { pruneComposerHistory } from "./composer_history";
import { InsertEditors } from "./insert_editors";
import type { QuickShellInsertPort } from "./unified_terminal_options";
import { UnifiedPaneController, fetchInventory, freshHandle, type ResolvedPaneIdentity, type SessionSwitchBoundState, type SessionSwitchCommitPhase, type UnifiedEngine, type UnifiedPaneObserver } from "./unified_pane_controller";
import { Dashboard, adoptFailureMessage, authorityFromDraftScope, parseHistoryChoice, resolvablePanePath, resolveDraftScope, takeVerifiedTerminalHandle, unifiedAdoptURL, unifiedBlockedMessage, type AttachmentMode, type DashboardInventory, type DashboardSession, type HistoryChoice } from "./dashboard";
import { boundedFetch, RequestTimeoutError } from "./bounded_fetch";
import { refreshCSRFToken } from "./csrf_refresh";
import { stageSessionAttachment } from "./image_staging_client";
import { createCommittedSessionRecorder, dropPendingSession, pendingIdentityFromSession, sessionScopeIdentity, takePendingSession, writeLastSession, type PendingSessionIdentity } from "./session_memory";
import { SnippetService, deviceOrigin } from "./snippet_client";
import { OperatorPreferencesService } from "./operator_preferences";
import { ensureTerminalFontsLoaded } from "./terminal_typography";
import { workspaceIdOfScope } from "./ephemeral_agents";
import { WorkspaceAPI, type WorkspaceRecord } from "./workspace_api";
import { workspacePosture } from "./workspace_layout";
import { leaf, leafCount, sameSession, sessionKey, split, validateWorkspaceTree, type SessionSelector, type SplitDirection } from "./workspace_model";
import { migrateWorkspaceDeviceStateForSessionRename } from "./workspace_sleep_preferences";
import { migrateWorkspaceStacksForSessionRename } from "./workspace_stacks";
import { stablePostureEnvironment } from "./workspace_posture";
import { bootWorkspace, generateScratchId, safeSessionStorage, workspaceSaveBlock, writeScratchArrangement, type WorkspaceBootHandle } from "./workspace_page";
import { dispatchAgentPatched, patchAgentSession } from "./agent_registry_client";
import { saveAlias } from "./alias_client";
import { finishKeep, sessionNameTaken, type KeepContext } from "./quick_shell_keep";
import { migrateTerminalFontOverride, scratchFontContext, stableSessionPreferenceKey, terminalFontScope, workspaceFontContext } from "./terminal_font_preferences";
import { scratchWorkspaceURL } from "./workspace_url";
import { nextInventoryReadOrder } from "./inventory_read_order";
import { readDocumentCapabilities } from "./capabilities";
import { startComposerSync } from "./composer_sync";
import { composerSync } from "./composer_sync_port";
import { mountFilePage, type FilePageHandle } from "./file_page";
import { FilePreviewDrawer } from "./file_preview_drawer";
import type { ReviewComposerBridge } from "./file_review_notes";
import { NoteImageLightbox } from "./note_image_preview";
import { NotesDrawer } from "./notes_drawer";
import { classifyNotesPath, restrictedNotesMessage, type NoteTargetActivation, type NotesLinkContext } from "./notes_links";
import type { FileLinkTarget, FileOpenAnchor } from "./terminal_links";
import { syncAgentCommands } from "./agent_commands";
import { claimSide, estimatePanelWidthPx, placeOnOpen, type HorizontalSide, type SidePanelAdapter } from "./panel_placement";
import {
  discoverEphemeralShells,
  extractEphemeralTargetsFromInventory,
  extractEphemeralTargetsFromList,
  type EphemeralDiscoveryResult,
  type EphemeralTarget,
} from "./quick_shell_client";
import {
  QuickShellDrawer,
  type QuickShellPromotedEvent,
  type QuickShellStateChange,
} from "./quick_shell_drawer";

/**
 * Bounds a fragment-supplied label before it is displayed. Control characters are
 * refused rather than stripped: a value containing them is not a tmux session name
 * and silently rewriting it would show the operator something that does not exist.
 */
function labelFromFragment(value: string | null): string | undefined {
  if (value === null) return undefined;
  const trimmed = value.trim();
  if (trimmed === "" || trimmed.length > 128) return undefined;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return undefined;
  return trimmed;
}
/**
 * The realm whose staging endpoint the composer may POST images to, carried
 * by the dashboard exactly when the inventory advertised the capability. Like
 * name/alias it is display/UX-level trust with no authority: the server
 * validates the realm by exact name and re-authorizes every upload, so a
 * crafted value can only produce a 400. A value outside the realm-label shape
 * is dropped rather than rejected — the terminal still opens, without the
 * image affordance.
 */
function imageRealmFromFragment(value: string | null): string | undefined {
  if (value === null || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(value)) return undefined;
  return value;
}
function renderFatal(root: HTMLElement, error: unknown): void {
  const message = document.createElement("p");
  message.className = "persea-terminal-fatal";
  message.textContent = error instanceof Error ? error.message : "Persea Terminal failed to start";
  root.replaceChildren(message);
}

function documentStyleNonce(): string {
  const nodes = document.querySelectorAll<HTMLMetaElement>('meta[name="persea-style-nonce"]');
  if (nodes.length !== 1) throw new Error("terminal style authority is unavailable");
  const nonce = nodes[0]?.content ?? "";
  if (!/^[A-Za-z0-9+/]{22}$/.test(nonce)) throw new Error("terminal style authority is malformed");
  return nonce;
}

function wasDocumentReload(): boolean {
  const [entry] = window.performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  return entry?.type === "reload";
}

const UNIFIED_RELOAD_HANDLE_KEY = "persea-unified-terminal-reload-handle-v1";
const UNIFIED_RELOAD_SCOPE_KEY = "persea-unified-terminal-reload-scope-v1";
const UNIFIED_RELOAD_HANDLE_MAX_AGE_MS = 105_000;

function takeUnifiedReloadHandle(expectedDraftScope: string | null): Readonly<{ handle: string; verified: boolean }> | undefined {
  const storage = safeSessionStorage(window);
  if (!storage) return undefined;
  let handle = "";
  let scopeRaw: string | null = null;
  try {
    handle = storage.getItem(UNIFIED_RELOAD_HANDLE_KEY) ?? "";
    scopeRaw = storage.getItem(UNIFIED_RELOAD_SCOPE_KEY);
    storage.removeItem(UNIFIED_RELOAD_HANDLE_KEY);
    storage.removeItem(UNIFIED_RELOAD_SCOPE_KEY);
  } catch {
    return undefined;
  }
  if (!/^[A-Za-z0-9_-]{43}$/.test(handle)) return undefined;
  if (scopeRaw !== null) {
    try {
      const parsed = JSON.parse(scopeRaw) as Record<string, unknown>;
      const storedScope = typeof parsed.incarnationKey === "string" ? parsed.incarnationKey : null;
      if (expectedDraftScope !== null && storedScope !== expectedDraftScope) return undefined;
      if (typeof parsed.mintedAt === "number" && Number.isFinite(parsed.mintedAt)) {
        const age = Date.now() - parsed.mintedAt;
        if (age < 0 || age >= UNIFIED_RELOAD_HANDLE_MAX_AGE_MS) return undefined;
      }
      return Object.freeze({ handle, verified: parsed.verified === true });
    } catch {
      return undefined;
    }
  }
  return Object.freeze({ handle, verified: false });
}

type ActiveTerminalMount = Readonly<{
  generation: number;
  cleanup(): void;
  detachForPromotion(): void;
}>;

let activeTerminalMount: ActiveTerminalMount | undefined;
let activeWorkspaceRouter: WorkspaceBootHandle | undefined;
let activeFilePageRouter: FilePageHandle | undefined;
let activeRouteCleanup: (() => void) | undefined;
let terminalMountGeneration = 0;
let routeBootGeneration = 0;
let popStateInstalled = false;

function disposeAllRouteMounts(): void {
  terminalMountGeneration += 1;
  activeWorkspaceRouter?.dispose();
  activeWorkspaceRouter = undefined;
  activeFilePageRouter?.dispose();
  activeFilePageRouter = undefined;
  activeTerminalMount?.cleanup();
  activeTerminalMount = undefined;
  activeRouteCleanup?.();
  activeRouteCleanup = undefined;
}

// Keys typed while a Control terminal is on its way (session lookup, adoption,
// preferences and fonts) reach no terminal. Whoever makes the operator wait holds
// this guard and hands its verdict to the mount, which pauses typing: the rest of
// the command must not reach the shell without its beginning.
type EarlyTypingGuard = Readonly<{ dropped(): boolean; reset(): void; dispose(): void }>;

function guardEarlyTyping(): EarlyTypingGuard {
  let dropped = false;
  const onKeyDown = (event: KeyboardEvent): void => {
    // An auto-repeat is the press that opened this page still held down.
    if (!event.isTrusted || event.isComposing || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key.length !== 1 && event.key !== "Enter" && event.key !== "Backspace") return;
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    // A read-only terminal being replaced drops its keys too.
    if (!target.classList.contains("xterm-helper-textarea") && (target.matches("input, textarea, select") || target.isContentEditable)) return;
    if (target.closest("button, a") && (event.key === "Enter" || event.key === " ")) return;
    dropped = true;
  };
  window.addEventListener("keydown", onKeyDown, true);
  return Object.freeze({
    dropped: () => dropped,
    reset: () => { dropped = false; },
    dispose: () => window.removeEventListener("keydown", onKeyDown, true),
  });
}

// Single-use same-tab handoff so an early-typing drop survives a fallback
// navigation (for example read-only Take control -> adopt route when the first
// inventory lookup fails or returns recovering).
const PENDING_EARLY_TYPING_STORAGE_KEY = "persea-terminal.pending-early-typing.v1";
const PENDING_EARLY_TYPING_TTL_MS = 15_000;
let pendingEarlyTypingMemory: Readonly<{ scope: string; at: number }> | undefined;

function stashPendingEarlyTyping(scope: string): void {
  const entry = Object.freeze({ scope, at: Date.now() });
  pendingEarlyTypingMemory = entry;
  const storage = safeSessionStorage(window);
  if (!storage) return;
  try {
    storage.setItem(PENDING_EARLY_TYPING_STORAGE_KEY, JSON.stringify(entry));
  } catch {
    /* keep in-memory fallback */
  }
}

function takePendingEarlyTyping(scope: string | null): boolean {
  const now = Date.now();
  const mem = pendingEarlyTypingMemory;
  pendingEarlyTypingMemory = undefined;
  let stored: { scope?: unknown; at?: unknown } | undefined;
  const storage = safeSessionStorage(window);
  if (storage) {
    try {
      const raw = storage.getItem(PENDING_EARLY_TYPING_STORAGE_KEY);
      storage.removeItem(PENDING_EARLY_TYPING_STORAGE_KEY);
      if (raw) stored = JSON.parse(raw) as { scope?: unknown; at?: unknown };
    } catch {
      /* ignore corrupt or unavailable storage */
    }
  }
  if (!scope) return false;
  if (mem && mem.scope === scope && now - mem.at <= PENDING_EARLY_TYPING_TTL_MS) return true;
  return Boolean(
    stored
    && stored.scope === scope
    && typeof stored.at === "number"
    && Number.isFinite(stored.at)
    && now - stored.at <= PENDING_EARLY_TYPING_TTL_MS,
  );
}

type MountUnifiedTerminalOptions = Readonly<{
  root: HTMLElement;
  styleNonce: string;
  mode: AttachmentMode;
  engine: UnifiedEngine;
  handle: string;
  historyRows: HistoryChoice;
  draftScopeFragment: string | null;
  identityVerified: boolean;
  sourceLabel?: string;
  aliasLabel?: string;
  imageRealm?: string;
  panePath?: string;
  panePathKnown?: boolean;
  claimIntent: boolean;
  stagedCandidate?: PendingSessionIdentity;
  preferences?: OperatorPreferencesService;
  initialInventory?: DashboardInventory;
  earlyTypingDropped?: boolean;
}>;

async function mountUnifiedTerminal(params: MountUnifiedTerminalOptions): Promise<void> {
  const mountGen = ++terminalMountGeneration;
  activeTerminalMount?.cleanup();
  activeTerminalMount = undefined;

  const { root, styleNonce, mode, engine, handle, draftScopeFragment, claimIntent } = params;
  const carriedEarlyTyping = params.earlyTypingDropped === true || (mode === "control" && takePendingEarlyTyping(draftScopeFragment));
  // Until UnifiedPaneController installs its own guard.
  const earlyTyping = mode === "control" ? guardEarlyTyping() : undefined;
  const stopEarlyTyping = (): void => earlyTyping?.dispose();
  if (earlyTyping) {
    activeTerminalMount = Object.freeze({ generation: mountGen, cleanup: stopEarlyTyping, detachForPromotion: stopEarlyTyping });
  }
  let historyRows = params.historyRows;
  let currentScope = draftScopeFragment;
  let currentName = params.sourceLabel;
  let currentAlias = params.aliasLabel;
  let currentPanePath = params.identityVerified ? params.panePath : undefined;
  let currentPanePathLossy = false;

  const composerStorageScope = validateComposerStorageScope(draftScopeFragment);
  const committedSession = createCommittedSessionRecorder({
    mode: "navigation",
    storage: window.localStorage,
    identity: mode === "control" ? params.stagedCandidate : undefined,
    pageDraftScope: draftScopeFragment,
  });
  const snippets = new SnippetService({
    origin: deviceOrigin(window),
    ...(typeof navigator !== "undefined" && navigator.clipboard ? { clipboard: navigator.clipboard } : {}),
  });
  const decodedScope = draftScopeFragment ? sessionScopeIdentity(draftScopeFragment) : undefined;
  const boundImageRealm = params.imageRealm && (!decodedScope || decodedScope.realm === params.imageRealm) ? params.imageRealm : undefined;
  const initialIdentity: ResolvedPaneIdentity | undefined = decodedScope ? Object.freeze({
    selector: Object.freeze({ realm: decodedScope.realm, server: decodedScope.server, name: params.sourceLabel ?? decodedScope.sessionId }),
    incarnationKey: draftScopeFragment!,
    sessionId: decodedScope.sessionId,
  }) : undefined;
  const switchProbe = (window as unknown as Readonly<{
    __perseaSessionSwitchSwitchProbe?: (phase: SessionSwitchCommitPhase, sample: () => SessionSwitchBoundState) => void;
    __perseaSessionSwitchAuthorityProbe?: NonNullable<UnifiedPaneObserver["authorityResult"]>;
  }>).__perseaSessionSwitchSwitchProbe;
  const authorityProbe = (window as unknown as Readonly<{
    __perseaSessionSwitchAuthorityProbe?: NonNullable<UnifiedPaneObserver["authorityResult"]>;
  }>).__perseaSessionSwitchAuthorityProbe;

  // One server preference read per document, completed before xterm
  // construction so the authoritative font baseline precedes the first fit.
  // Failure resolves to bounded defaults; it never blocks attachment use.
  const preferences = params.preferences ?? new OperatorPreferencesService();
  syncAgentCommands(preferences);
  const capabilities = readDocumentCapabilities(document);
  try {
    await Promise.all([
      params.preferences ? Promise.resolve() : preferences.load(),
      ensureTerminalFontsLoaded(),
    ]);
  } catch (error) {
    stopEarlyTyping();
    snippets.dispose();
    committedSession.abandon();
    throw error;
  }
  if (mountGen !== terminalMountGeneration) {
    stopEarlyTyping();
    snippets.dispose();
    committedSession.abandon();
    return;
  }
  const stopWatchingPreferences = preferences.watchExternalChanges({ refetchOnForeground: true });
  const disposeTap = installTapFeedback(document);
  const workspaceAPI = new WorkspaceAPI();
  let savedWorkspaces: readonly WorkspaceRecord[] = [];
  let listedInventory = params.initialInventory;
  const posture = workspacePosture(stablePostureEnvironment(window));
  const desktopWorkspaceCapable = mode === "control" && posture === "desktop";
  const phoneQuickShellTakeover = mode === "control" && posture === "phone";
  let mountedController: UnifiedPaneController | undefined;
  let fileDrawer: FilePreviewDrawer | undefined;
  let notesDrawer: NotesDrawer | undefined;
  let quickShellDrawer: QuickShellDrawer | undefined;
  let quickShellTargets: readonly EphemeralTarget[] = Object.freeze([]);
  let quickShellProbed = false;
  let quickShellInitAbort: AbortController | undefined;
  let quickShellState: QuickShellStateChange = Object.freeze({
    open: false,
    live: false,
    liveCount: 0,
    minimized: false,
    busyAction: false,
  });

  // Where the operator worked last. Agents ▾ takes the focus before Insert asks.
  let quickShellEngaged = false;
  const quickShellInsert: QuickShellInsertPort = Object.freeze({
    engaged: () => quickShellEngaged,
    target: () => quickShellDrawer?.activeInsertTarget(),
    insert: (text, expectedScope, opts) => quickShellDrawer?.insertIntoActiveComposer(text, expectedScope, opts) ?? "target_changed",
  });
  const insertEditors = new InsertEditors(() => mountedController?.syncAgentLists());
  const engageComposer = (inQuickShell: boolean): void => {
    quickShellEngaged = inQuickShell;
    insertEditors.clear();
  };
  // The toolbar and its menus belong to neither side.
  const onTerminalFocusIn = (event: FocusEvent): void => {
    if (event.target instanceof Element && event.target.closest(".persea-unified-stage, .persea-unified-composer-dock")) engageComposer(false);
  };

  const pushQuickShellUIState = (): void => {
    mountedController?.setQuickShellState(Object.freeze({
      available: mode === "control" && (quickShellTargets.length > 0 || quickShellState.live),
      open: quickShellState.open,
      live: quickShellState.live,
      liveCount: quickShellState.liveCount,
      minimized: quickShellState.minimized,
      ...(quickShellDrawer?.shownScope ? { shownScope: quickShellDrawer.shownScope } : {}),
      listedShell: (draftScope: string) => quickShellDrawer?.listedShell(draftScope),
      insert: quickShellInsert,
      preview: (draftScope: string | undefined) => quickShellDrawer?.setPreviewTarget(draftScope) ?? false,
      ...(quickShellState.detachedTtlSeconds !== undefined ? { detachedTtlSeconds: quickShellState.detachedTtlSeconds } : {}),
    }));
  };

  const showStandaloneToast = (message: string, long = false): void => {
    if (quickShellDrawer?.showNoticeToast(message, long)) return;
    mountedController?.showNoticeToast(message, long);
  };

  const buildStandaloneComposerBridge = (
    getDrawer: () => Readonly<{ isCoveringViewport(): boolean; close(): void }> | undefined,
  ): ReviewComposerBridge => Object.freeze({
    listTargets: () => {
      const out: Array<Readonly<{ id: string; label: string; realm?: string }>> = [];
      if (mountedController && !mountedController.state().disposed && mountedController.capabilityMode() === "control") {
        const incarnationId = currentScope || `session:${currentName ?? "active"}`;
        const label = currentAlias || currentName || "Active terminal";
        const activeScope = currentScope ? sessionScopeIdentity(currentScope) : decodedScope;
        out.push(Object.freeze({ id: incarnationId, label, ...(activeScope?.realm ? { realm: activeScope.realm } : {}) }));
      }
      const qsSummary = quickShellDrawer?.activeShellSummary();
      if (qsSummary) {
        out.push(Object.freeze({ id: qsSummary.id, label: qsSummary.label, realm: qsSummary.realm }));
      }
      return Object.freeze(out);
    },
    getDefaultTargetId: () => {
      const qsSummary = quickShellDrawer?.isOpen ? quickShellDrawer.activeShellSummary() : undefined;
      if (qsSummary) return qsSummary.id;
      return currentScope || `session:${currentName ?? "active"}`;
    },
    insertIntoComposer: (
      text: string,
      targetId?: string,
      opts?: Readonly<{ beforeFocus?: () => void; placement?: "block" | "inline" }>,
    ) => {
      const drawer = getDrawer();
      const covering = drawer?.isCoveringViewport() ?? false;
      const qsSummary = quickShellDrawer?.activeShellSummary();
      const targetIsQuickShell = Boolean(
        qsSummary && (targetId === qsSummary.id || (!targetId && quickShellDrawer?.isOpen)),
      );
      if (targetIsQuickShell && quickShellDrawer) {
        return quickShellDrawer.stageComposerText(text, {
          focus: true,
          ...(opts?.placement ? { placement: opts.placement } : {}),
          ...((covering || opts?.beforeFocus) ? {
            beforeFocus: () => {
              opts?.beforeFocus?.();
              if (covering) drawer?.close();
            },
          } : {}),
        });
      }
      if (!mountedController || mountedController.state().disposed) return "unavailable";
      const incarnationId = currentScope || `session:${currentName ?? "active"}`;
      if (targetId && targetId !== incarnationId) return "unavailable";
      const mustMinimizeQuickShell = quickShellDrawer?.isOpen === true;
      return mountedController.stageComposerText(text, {
        focus: true,
        ...(opts?.placement ? { placement: opts.placement } : {}),
        ...((covering || mustMinimizeQuickShell || opts?.beforeFocus) ? {
          beforeFocus: () => {
            opts?.beforeFocus?.();
            if (covering) drawer?.close();
            if (mustMinimizeQuickShell) quickShellDrawer?.minimize();
          },
        } : {}),
      });
    },
  });

  const sidePanelAdapters = (): readonly SidePanelAdapter[] => [
    {
      id: "files",
      isOpen: () => Boolean(fileDrawer?.isOpen),
      side: () => fileDrawer?.isOpen ? fileDrawer.side : undefined,
      moveTo: (side) => fileDrawer?.setSide(side, false),
      dismiss: () => fileDrawer?.close(),
    },
    {
      id: "notes",
      isOpen: () => Boolean(notesDrawer?.isOpen),
      side: () => notesDrawer?.isOpen ? notesDrawer.side : undefined,
      moveTo: (side) => notesDrawer?.setSide(side, false),
      dismiss: () => notesDrawer?.close(),
    },
    {
      id: "quick-shell",
      isOpen: () => Boolean(quickShellDrawer?.isOpen),
      side: () => (
        quickShellDrawer?.isOpen
        && !quickShellDrawer.isPhone
        && (quickShellDrawer.dock === "left" || quickShellDrawer.dock === "right")
          ? quickShellDrawer.dock
          : undefined
      ),
      moveTo: (side) => quickShellDrawer?.setDock(side, { persist: false }),
      dismiss: () => {
        if (quickShellDrawer) quickShellDrawer.minimize(quickShellDrawer.containsFocus());
      },
    },
  ];

  const placeStandaloneSidePanel = (
    moverId: string,
    homeSide: HorizontalSide,
    estimatedWidthPx: number,
    anchorClientX?: number,
  ): HorizontalSide | undefined => {
    const vw = window.innerWidth || 0;
    const coarse = window.matchMedia?.("(pointer: coarse)").matches === true;
    if (!(vw > 0) || coarse || vw <= 719) return undefined;
    const occupiedSides = new Set<HorizontalSide>();
    for (const panel of sidePanelAdapters()) {
      if (panel.id === moverId || !panel.isOpen()) continue;
      const side = panel.side();
      if (side) occupiedSides.add(side);
    }
    return placeOnOpen({
      panelWidthPx: estimatedWidthPx,
      viewportWidth: vw,
      occupiedSides,
      ...(anchorClientX !== undefined ? { anchorClientX } : {}),
      homeSide,
    });
  };

  const notesLinkCtx: NotesLinkContext = Object.freeze({
    ...(capabilities.notesRoot ? { notesRoot: capabilities.notesRoot } : {}),
    noteRealms: capabilities.noteRealms,
  });
  const noteImageLightbox = capabilities.noteRealms.length > 0
    ? new NoteImageLightbox({ win: window, onToast: showStandaloneToast })
    : undefined;
  let localActivationSeq = 0;
  let lastLocalActivation: Readonly<{ seq: number; fileToken?: number; noteToken?: number }> | undefined;
  const invalidateLocalActivation = (): void => {
    localActivationSeq += 1;
    lastLocalActivation = undefined;
  };
  const beginLocalActivation = (): number => {
    const seq = ++localActivationSeq;
    lastLocalActivation = Object.freeze({
      seq,
      ...(fileDrawer ? { fileToken: fileDrawer.beginActivation() } : {}),
      ...(notesDrawer ? { noteToken: notesDrawer.beginActivation() } : {}),
    });
    return seq;
  };

  const openNoteTargetFromSurface = (
    target: NoteTargetActivation,
    opts?: Readonly<{ focus?: boolean }>,
  ): boolean => {
    if (target.kind === "noteAsset") {
      return noteImageLightbox?.open({ realm: target.realm, name: target.name, path: target.path }) ?? false;
    }
    if (!notesDrawer || !capabilities.noteRealms.includes(target.realm)) return false;
    const preferredSide = !notesDrawer.isOpen
      ? placeStandaloneSidePanel(
        "notes",
        notesDrawer.homeSide,
        estimatePanelWidthPx(notesDrawer.widthPct, 320, 0.85, window.innerWidth || 0),
      )
      : undefined;
    notesDrawer.openNote({
      realm: target.realm,
      name: target.name,
      ...(target.line !== undefined ? { line: target.line } : {}),
      ...(target.endLine !== undefined ? { endLine: target.endLine } : {}),
    }, {
      ...(preferredSide ? { preferredSide } : {}),
      focus: opts?.focus === true,
    });
    return true;
  };

  const openLocalTarget = (
    target: FileLinkTarget,
    anchor?: FileOpenAnchor,
    fromQuickShell = false,
  ): boolean => {
    let fileToken: number | undefined;
    let noteToken: number | undefined;
    if (anchor?.activationToken !== undefined) {
      if (!lastLocalActivation || lastLocalActivation.seq !== anchor.activationToken) {
        return true;
      }
      fileToken = lastLocalActivation.fileToken;
      noteToken = lastLocalActivation.noteToken;
    }
    const oppositeQuickShellSide = (): "left" | "right" | undefined => (
      fromQuickShell
      && quickShellDrawer?.isOpen
      && !quickShellDrawer.isPhone
      && (quickShellDrawer.dock === "left" || quickShellDrawer.dock === "right")
        ? (quickShellDrawer.dock === "left" ? "right" : "left")
        : undefined
    );
    if (capabilities.notesRoot) {
      const classified = classifyNotesPath(target.path, target.realm ?? "", notesLinkCtx);
      if (classified.kind === "restricted") {
        showStandaloneToast(restrictedNotesMessage(classified.reason));
        return true;
      }
      if (classified.kind === "noteAsset") {
        if (!noteImageLightbox) return false;
        noteImageLightbox.open({
          realm: classified.realm,
          name: classified.name,
          path: target.path,
        });
        return true;
      }
      if (classified.kind === "note") {
        if (!notesDrawer) return false;
        const preferredSide = !notesDrawer.isOpen
          ? (oppositeQuickShellSide() ?? placeStandaloneSidePanel(
            "notes",
            notesDrawer.homeSide,
            estimatePanelWidthPx(notesDrawer.widthPct, 320, 0.85, window.innerWidth || 0),
            anchor?.clientX,
          ))
          : undefined;
        notesDrawer.openNote({
          realm: classified.realm,
          name: classified.name,
          ...(target.line !== undefined ? { line: target.line } : {}),
          ...(target.endLine !== undefined ? { endLine: target.endLine } : {}),
        }, {
          ...(preferredSide ? { preferredSide } : {}),
          focus: anchor?.focus === true,
          ...(noteToken !== undefined ? { activationToken: noteToken } : {}),
        });
        return true;
      }
    }
    if (!fileDrawer || !target.realm || !capabilities.fileBrowserRealms.includes(target.realm)) return false;
    const preferredSide = !fileDrawer.isOpen
      ? (oppositeQuickShellSide() ?? placeStandaloneSidePanel(
        "files",
        fileDrawer.homeSide,
        estimatePanelWidthPx(fileDrawer.widthPct, 320, 0.85, window.innerWidth || 0),
        anchor?.clientX,
      ))
      : undefined;
    fileDrawer.open({
      realm: target.realm,
      path: target.path,
      ...(target.line !== undefined ? { line: target.line } : {}),
      ...(target.endLine !== undefined ? { endLine: target.endLine } : {}),
    }, {
      ...(fileToken !== undefined ? { activationToken: fileToken } : {}),
      ...(anchor?.focus ? { focus: true } : {}),
      ...(preferredSide ? { preferredSide } : {}),
    });
    return true;
  };

  fileDrawer = capabilities.fileBrowserRealms.length > 0
    ? new FilePreviewDrawer({
      realms: capabilities.fileBrowserRealms,
      reviewRealms: capabilities.reviewRealms,
      noteRealms: capabilities.noteRealms,
      ...(capabilities.notesRoot ? { notesRoot: capabilities.notesRoot } : {}),
      onOpenNoteTarget: (target) => openNoteTargetFromSurface(target, { focus: true }),
      win: window,
      topAnchor: () => root.querySelector<HTMLElement>(".persea-unified-toolbar"),
      onOpenChange: (open) => {
        invalidateLocalActivation();
        if (!open) return;
        mountedController?.closeHeaderMenus();
        if (fileDrawer) claimSide(sidePanelAdapters(), "files", fileDrawer.side, "open");
      },
      onSideChange: (side, explicitByUser) => {
        if (explicitByUser && fileDrawer?.isOpen) {
          claimSide(sidePanelAdapters(), "files", side, "move");
        }
      },
      ...(mode === "control" ? { composerBridge: buildStandaloneComposerBridge(() => fileDrawer) } : {}),
      insertEditors,
    })
    : undefined;

  notesDrawer = capabilities.noteRealms.length > 0
    ? new NotesDrawer({
      speechToText: capabilities.speechToText,
      realms: capabilities.noteRealms,
      ...(capabilities.notesRoot ? { notesRoot: capabilities.notesRoot } : {}),
      imageMaxBytes: capabilities.noteImageMaxBytes,
      win: window,
      topAnchor: () => root.querySelector<HTMLElement>(".persea-unified-toolbar"),
      onOpenChange: (open) => {
        invalidateLocalActivation();
        if (!open) return;
        mountedController?.closeHeaderMenus();
        if (notesDrawer) claimSide(sidePanelAdapters(), "notes", notesDrawer.side, "open");
      },
      onSideChange: (side, explicitByUser) => {
        if (explicitByUser && notesDrawer?.isOpen) {
          claimSide(sidePanelAdapters(), "notes", side, "move");
        }
      },
      onToast: showStandaloneToast,
      onOpenNoteAsset: (asset) => noteImageLightbox?.open(asset) ?? false,
      onOpenExternalFile: (target) => openLocalTarget(target, { focus: true }),
      ...(mode === "control" ? { composerBridge: buildStandaloneComposerBridge(() => notesDrawer) } : {}),
      insertEditors,
    })
    : undefined;
  const canOpenLocalLinks = Boolean(fileDrawer || (notesDrawer && capabilities.notesRoot));
  let modeSwitchAbort: AbortController | undefined;
  let promoteAbort: AbortController | undefined;
  let promoting = false;

  const canSplitTerminal = (): boolean => {
    if (!desktopWorkspaceCapable || promoting || currentScope === null || !mountedController) return false;
    const snap = mountedController.liveAttachmentSnapshot();
    return snap.live && !snap.busy && snap.identityVerified;
  };

  const keepContext = (): KeepContext => {
    const known = listedInventory;
    return Object.freeze({
      canSplitTerminal: canSplitTerminal(),
      workspaces: savedWorkspaces.map((record) => {
        const block = workspaceSaveBlock(window, record.workspaceId);
        return { workspaceId: record.workspaceId, name: record.name, panes: leafCount(record.tree), ...(block ? { block } : {}) };
      }),
      ...(known ? { isNameTaken: (realm: string, server: string, name: string) => sessionNameTaken(known, realm, server, name) } : {}),
    });
  };

  const handleQuickShellPromoted = async (event: QuickShellPromotedEvent): Promise<void> => {
    if (mountGen !== terminalMountGeneration) return;
    const terminal = mountedController;
    let opened = false;
    const report = await finishKeep({ session: event, destination: event.destination, alias: event.alias, agent: event.agent }, {
      inventory: async () => {
        const inventory = await fetchInventory(new AbortController().signal);
        if (mountGen === terminalMountGeneration) {
          listedInventory = inventory;
          syncQuickShellTargets(extractEphemeralTargetsFromInventory(inventory));
        }
        return inventory;
      },
      addHere: async (session) => {
        const refusal = await promoteToScratchWorkspace(session, "row", event);
        if (refusal !== undefined) return { note: refusal, failed: true };
        opened = true;
        return { done: "split with this terminal" };
      },
      workspaces: workspaceAPI,
      workspaceBlock: (workspaceId) => workspaceSaveBlock(window, workspaceId),
      onWorkspaceSaved: (record) => {
        savedWorkspaces = savedWorkspaces.map((item) => item.workspaceId === record.workspaceId ? record : item);
      },
      saveAlias,
      patchAgent: patchAgentSession,
      onAgentSaved: dispatchAgentPatched,
    });
    // The terminal lives on as a pane of the workspace that the split opened.
    if (opened) terminal?.showNoticeToast(report.message, report.long);
    else if (mountGen === terminalMountGeneration) showStandaloneToast(report.message, report.long);
  };

  const ensureQuickShellDrawer = (): QuickShellDrawer | undefined => {
    if (mode !== "control" || mountGen !== terminalMountGeneration) return undefined;
    if (quickShellTargets.length === 0 && !capabilities.ephemeralApi && !quickShellDrawer) {
      return undefined;
    }
    if (!quickShellDrawer) {
      const drawer = new QuickShellDrawer({
        styleNonce,
        win: window,
        preferences,
        snippets,
        workspaceScope: "standalone",
        resolveWorkspaceScopeLabel: (scope) => (
          scope === "standalone" ? "Standalone terminal"
            : scope.startsWith("scratch:") ? "Scratch workspace"
              : savedWorkspaces.find((record) => record.workspaceId === workspaceIdOfScope(scope))?.name
        ),
        phoneFullScreen: phoneQuickShellTakeover,
        speechToText: capabilities.speechToText,
        ...(capabilities.filePreviewUrl ? { filePreviewUrl: capabilities.filePreviewUrl } : {}),
        ...(capabilities.fileBrowserRealms.length > 0 ? { fileBrowserRealms: capabilities.fileBrowserRealms } : {}),
        ...(capabilities.noteRealms.length > 0 ? { noteRealms: capabilities.noteRealms } : {}),
        ...(capabilities.notesRoot ? { notesRoot: capabilities.notesRoot } : {}),
        topAnchor: () => root.querySelector<HTMLElement>(".persea-unified-toolbar"),
        getSourceContext: () => {
          const activeScope = currentScope ? sessionScopeIdentity(currentScope) : undefined;
          const realm = activeScope?.realm ?? boundImageRealm;
          const server = activeScope?.server;
          const sourceBinding = mountedController?.currentSourceBinding();
          const livePath = mountedController?.currentPanePath();
          const panePath = livePath?.panePath ?? currentPanePath;
          const panePathLossy = livePath?.panePath !== undefined ? Boolean(livePath.panePathLossy) : currentPanePathLossy;
          return Object.freeze({
            ...(realm ? { realm } : {}),
            ...(server ? { server } : {}),
            ...(sourceBinding ? { sourceBinding } : {}),
            ...(panePath ? { panePath } : {}),
            ...(panePathLossy ? { panePathLossy: true } : {}),
          });
        },
        getPromotionContext: () => {
          const targetIncarnation = mountedController?.liveAttachmentSnapshot().incarnationKey;
          return targetIncarnation ? Object.freeze({ targetIncarnation }) : undefined;
        },
        getKeepContext: keepContext,
        refreshKeepContext: async () => { savedWorkspaces = (await workspaceAPI.list()).items; },
        getPromotedFontContext: (destination) => (
          destination.kind === "workspace" ? workspaceFontContext(destination.workspaceId) : undefined
        ),
        onTargetsDiscovered: (discoveredTargets) => {
          if (mountGen !== terminalMountGeneration) return;
          if (quickShellTargets.length === 0 && discoveredTargets.length > 0) {
            quickShellTargets = discoveredTargets;
            pushQuickShellUIState();
          }
        },
        onEngaged: () => engageComposer(true),
        onPresentationChange: (open) => {
          if (!open) quickShellEngaged = false;
          if (open) {
            mountedController?.closeHeaderMenus();
            mountedController?.syncFreshPanePath();
          }
          if (open && quickShellDrawer && !quickShellDrawer.isPhone
            && (quickShellDrawer.dock === "left" || quickShellDrawer.dock === "right")) {
            claimSide(sidePanelAdapters(), "quick-shell", quickShellDrawer.dock, "open");
          }
          if (!phoneQuickShellTakeover) return;
          if (open) {
            if (fileDrawer?.isOpen) fileDrawer.close();
            if (notesDrawer?.isOpen) notesDrawer.close();
            mountedController?.setPresented(false);
            root.inert = true;
          } else {
            root.inert = false;
            if (mountedController && !mountedController.state().disposed) {
              mountedController.setPresented(true);
            }
          }
        },
        resolveOpenDock: (homeDock) => {
          if (homeDock !== "left" && homeDock !== "right") return homeDock;
          const est = estimatePanelWidthPx(quickShellDrawer?.rightPct ?? 52, 420, 0.85, window.innerWidth || 0);
          return placeStandaloneSidePanel("quick-shell", homeDock, est) ?? homeDock;
        },
        onDockChange: (dock, explicitByUser) => {
          if (explicitByUser && quickShellDrawer?.isOpen && !quickShellDrawer.isPhone
            && (dock === "left" || dock === "right")) {
            claimSide(sidePanelAdapters(), "quick-shell", dock, "move");
          }
        },
        onStateChange: (state) => {
          quickShellState = state;
          pushQuickShellUIState();
        },
        onShellsChanged: () => mountedController?.quickShellsChanged(),
        onRestoreWorkspaceFocus: () => {
          if (mountGen !== terminalMountGeneration || !mountedController || mountedController.state().disposed) return;
          const coarse = window.matchMedia?.("(pointer: coarse)").matches === true;
          if (coarse) return;
          const textarea = root.querySelector<HTMLElement>(".xterm-helper-textarea");
          if (textarea) { textarea.focus({ preventScroll: true }); return; }
          root.querySelector<HTMLElement>(".persea-unified-xterm")?.focus({ preventScroll: true });
        },
        onPromoted: (event) => { void handleQuickShellPromoted(event); },
        onToast: (message, long) => showStandaloneToast(message, long),
        onOpenAgentSettings: () => {
          // On a phone the drawer covers the page, and with it the question
          // about unsent Composer text.
          if (phoneQuickShellTakeover) quickShellDrawer?.minimize();
          mountedController?.openAgentSettings();
        },
        ...(canOpenLocalLinks ? {
          beginFileActivation: () => beginLocalActivation(),
          onOpenFile: (target, anchor) => openLocalTarget(target, anchor, true),
        } : {}),
        ...(fileDrawer ? {
          onBrowseFiles: (realm: string, startPath?: string) => {
            if (!capabilities.fileBrowserRealms.includes(realm)) return false;
            const preferredSide = !fileDrawer.isOpen
              ? (quickShellDrawer?.isOpen && !quickShellDrawer.isPhone
                && (quickShellDrawer.dock === "left" || quickShellDrawer.dock === "right")
                ? (quickShellDrawer.dock === "left" ? "right" : "left")
                : placeStandaloneSidePanel("files", fileDrawer.homeSide, estimatePanelWidthPx(fileDrawer.widthPct, 320, 0.85, window.innerWidth || 0)))
              : undefined;
            fileDrawer.open({ realm, ...(startPath ? { path: startPath } : {}) }, {
              focus: true,
              ...(preferredSide ? { preferredSide } : {}),
            });
            return true;
          },
        } : {}),
      });
      drawer.setTargets(quickShellTargets);
      quickShellDrawer = drawer;
    }
    return quickShellDrawer;
  };

  const syncQuickShellTargets = (
    targets: readonly EphemeralTarget[],
    prefetchedDiscovery?: EphemeralDiscoveryResult,
  ): void => {
    if (mode !== "control" || mountGen !== terminalMountGeneration) return;
    quickShellTargets = targets;
    quickShellDrawer?.setTargets(targets);
    pushQuickShellUIState();
    if (!quickShellProbed && (targets.length > 0 || capabilities.ephemeralApi)) {
      quickShellProbed = true;
      void ensureQuickShellDrawer()?.refreshDiscovery(prefetchedDiscovery);
    }
  };

  const linkForMode = (targetMode: AttachmentMode): string => {
    if (!currentScope) return "/";
    return unifiedAdoptURL(
      window.location.href,
      {
        name: currentName ?? sessionScopeIdentity(currentScope)?.sessionId ?? "session",
        draftScope: currentScope,
        aliases: currentAlias ? [{ displayAlias: currentAlias }] : [],
      },
      historyRows,
      targetMode,
    );
  };

  const transitionMode = async (targetMode: AttachmentMode): Promise<void> => {
    if (promoting || mountGen !== terminalMountGeneration || !currentScope) return;
    const scope = currentScope;
    modeSwitchAbort?.abort();
    const abort = new AbortController();
    modeSwitchAbort = abort;
    const early = targetMode === "control" ? guardEarlyTyping() : undefined;
    try {
      const inventory = await fetchInventory(abort.signal);
      if (promoting || abort.signal.aborted || mountGen !== terminalMountGeneration) return;
      const resolved = resolveDraftScope(inventory, scope);
      if (resolved.kind !== "found" || resolved.session.unified?.state !== "open") {
        if (targetMode === "control" && early?.dropped() === true) stashPendingEarlyTyping(scope);
        window.location.assign(linkForMode(targetMode));
        return;
      }
      const session = resolved.session;
      const nextPrefScope = stableSessionPreferenceKey(session.realm, session.server, session.name);
      const nextHistory = readTerminalScrollbackRowsWithFallback(nextPrefScope, session.draftScope, historyRows);
      const nextURL = unifiedAdoptURL(window.location.href, session, nextHistory, targetMode);
      window.history.replaceState(window.history.state, "", nextURL);
      await mountUnifiedTerminal({
        root,
        styleNonce,
        mode: targetMode,
        engine,
        handle: session.handles[targetMode],
        historyRows: nextHistory,
        draftScopeFragment: session.draftScope,
        identityVerified: true,
        sourceLabel: session.name,
        ...(session.aliases[0]?.displayAlias ? { aliasLabel: session.aliases[0].displayAlias } : {}),
        ...(session.canStageImages ? { imageRealm: session.realm } : {}),
        ...(resolvablePanePath(session) ? { panePath: resolvablePanePath(session) } : {}),
        panePathKnown: true,
        // Explicit "Take control" from read-only carries operator intent;
        // "Watch read-only" never claims control.
        claimIntent: targetMode === "control",
        ...(targetMode === "control" ? { stagedCandidate: pendingIdentityFromSession(session) } : {}),
        preferences,
        initialInventory: inventory,
        earlyTypingDropped: early?.dropped() === true,
      });
    } catch {
      if (promoting || abort.signal.aborted || mountGen !== terminalMountGeneration) return;
      if (targetMode === "control" && early?.dropped() === true) stashPendingEarlyTyping(scope);
      window.location.assign(linkForMode(targetMode));
    } finally {
      early?.dispose();
    }
  };

  const controller = new UnifiedPaneController({
    root, styleNonce, capabilityMode: mode, engine, historyRows, initialHandle: handle,
    initialClaimIntent: claimIntent,
    identityVerified: params.identityVerified,
    ...(mode === "control" && currentScope ? {
      watchReadOnly: Object.freeze({
        href: () => linkForMode("observe"),
        activate: () => transitionMode("observe"),
      }),
    } : {}),
    ...(mode === "observe" && currentScope ? {
      switchToControl: Object.freeze({
        href: () => linkForMode("control"),
        activate: () => transitionMode("control"),
      }),
    } : {}),
    onScrollbackChanged: rows => {
      historyRows = rows;
      const current = new URL(window.location.href);
      const fragment = new URLSearchParams(current.hash.slice(1));
      fragment.set("history", String(rows));
      current.hash = fragment.toString();
      window.history.replaceState(window.history.state, "", current);
    },
    incarnationKey: draftScopeFragment,
    ...(decodedScope && params.sourceLabel ? { preferenceScope: stableSessionPreferenceKey(decodedScope.realm, decodedScope.server, params.sourceLabel) } : {}),
    insertEditors,
    snippets,
    ...(initialIdentity ? { initialIdentity } : {}),
    preferences,
    speechToText: capabilities.speechToText,
    ...(capabilities.filePreviewUrl ? { filePreviewUrl: capabilities.filePreviewUrl } : {}),
    ...(capabilities.fileBrowserRealms.length > 0 ? { fileBrowserRealms: capabilities.fileBrowserRealms } : {}),
    ...(capabilities.noteRealms.length > 0 ? { noteRealms: capabilities.noteRealms } : {}),
    ...(capabilities.notesRoot ? { notesRoot: capabilities.notesRoot } : {}),
    ...(decodedScope?.realm || boundImageRealm ? { paneRealm: decodedScope?.realm ?? boundImageRealm } : {}),
    ...(params.identityVerified && params.panePath ? { panePath: params.panePath } : {}),
    ...(params.identityVerified && params.panePathKnown ? { panePathKnown: true } : {}),
    ...(canOpenLocalLinks ? {
      beginFileActivation: () => beginLocalActivation(),
      onOpenFile: (target, anchor) => openLocalTarget(target, anchor, false),
    } : {}),
    ...(fileDrawer ? {
      onBrowseFiles: (realm: string) => {
        const preferredSide = !fileDrawer.isOpen
          ? placeStandaloneSidePanel("files", fileDrawer.homeSide, estimatePanelWidthPx(fileDrawer.widthPct, 320, 0.85, window.innerWidth || 0))
          : undefined;
        fileDrawer.toggle(realm, preferredSide ? { preferredSide } : undefined);
      },
    } : {}),
    ...(notesDrawer ? {
      onOpenNotes: (realm: string) => {
        const preferredSide = !notesDrawer.isOpen
          ? placeStandaloneSidePanel("notes", notesDrawer.homeSide, estimatePanelWidthPx(notesDrawer.widthPct, 320, 0.85, window.innerWidth || 0))
          : undefined;
        notesDrawer.toggle(realm, preferredSide ? { preferredSide } : undefined);
      },
    } : {}),
    ...(mode === "control" ? {
      onQuickShell: (target) => {
        const drawer = ensureQuickShellDrawer();
        if (target) {
          void drawer?.focusShellByDraftScope(target.draftScope, {
            openKeep: target.keep,
            ...(target.movesFrom ? { movesFrom: target.movesFrom } : {}),
          });
        }
        else void drawer?.toggle();
      },
    } : {}),
    claimFocusOnCommit: (context) => {
      if (quickShellDrawer?.isOpen || fileDrawer?.containsFocus() || notesDrawer?.containsFocus()) return false;
      return context.pointerRuleClaims;
    },
    loadWorkspaces: async (signal: AbortSignal) => {
      savedWorkspaces = (await workspaceAPI.list(signal)).items;
      return savedWorkspaces;
    },
    ...(desktopWorkspaceCapable ? {
      canSplitSession: (target: DashboardSession, _direction: SplitDirection) => {
        if (promoting || currentScope === null || target.draftScope === currentScope) return false;
        if (target.unified?.state !== "open" && target.unified?.state !== "adoptable") return false;
        const snap = controller.liveAttachmentSnapshot();
        return snap.live && !snap.busy && snap.identityVerified;
      },
      splitSession: (target: DashboardSession, direction: SplitDirection) => {
        void promoteToScratchWorkspace(target, direction).then((refusal) => {
          if (refusal !== undefined) controller.showNoticeToast(refusal);
        });
      },
    } : {}),
    observer: Object.freeze({
      ...committedSession,
      openTransport: (generation: number): void => { committedSession.arm(generation); },
      ...(typeof switchProbe === "function" ? { sessionSwitchPhase: switchProbe } : {}),
      ...(typeof authorityProbe === "function" ? { authorityResult: authorityProbe } : {}),
    }),
    // Every call is a new read, so it always starts after any earlier save.
    resolveInventory: async (signal) => {
      const readOrder = nextInventoryReadOrder();
      const inventory = await fetchInventory(signal);
      if (mode === "control" && mountGen === terminalMountGeneration) {
        listedInventory = inventory;
        syncQuickShellTargets(extractEphemeralTargetsFromInventory(inventory));
        if (currentScope) {
          const found = resolveDraftScope(inventory, currentScope);
          if (found.kind === "found") {
            currentPanePath = found.session.panePath;
            currentPanePathLossy = Boolean(found.session.panePathLossy);
            mountedController?.updatePanePath(currentScope, found.session.panePath, readOrder, Boolean(found.session.panePathLossy));
          }
        }
      }
      return Object.freeze({ generation: 0, readOrder, inventory });
    },
    ...(params.sourceLabel ? { sessionName: params.sourceLabel } : {}),
    ...(params.aliasLabel ? { aliasLabel: params.aliasLabel } : {}),
    ...(boundImageRealm ? { imageRealm: boundImageRealm } : {}),
    ...(composerStorageScope ? { composerStorageScope } : {}),
    ...(boundImageRealm ? { stageImage: (file: File, signal: AbortSignal) => stageSessionAttachment(boundImageRealm, file, signal) } : {}),
    stageImageForRealm: (realm: string, file: File, signal: AbortSignal) => stageSessionAttachment(realm, file, signal),
    mintReloadHandle: (source: string, signal: AbortSignal) => freshHandle(source, mode, signal),
    rememberReloadHandle: (reloadHandle: string, meta?: Readonly<{ incarnationKey: string | null; verified: boolean }>) => {
      const storage = safeSessionStorage(window);
      if (!storage) return;
      try {
        storage.setItem(UNIFIED_RELOAD_HANDLE_KEY, reloadHandle);
        storage.setItem(UNIFIED_RELOAD_SCOPE_KEY, JSON.stringify({
          incarnationKey: meta?.incarnationKey ?? currentScope,
          verified: meta?.verified === true,
          mintedAt: Date.now(),
        }));
      } catch { /* reload recovery is best-effort */ }
    },
    forgetReloadHandle: () => {
      const storage = safeSessionStorage(window);
      if (!storage) return;
      try {
        storage.removeItem(UNIFIED_RELOAD_HANDLE_KEY);
        storage.removeItem(UNIFIED_RELOAD_SCOPE_KEY);
      } catch { /* reload recovery is best-effort */ }
    },
    prepareLocation: (session) => {
      const clean = new URL("/terminal", window.location.href);
      clean.searchParams.set("engine", "unified-dev");
      const prefScope = stableSessionPreferenceKey(session.realm, session.server, session.name);
      clean.hash = new URLSearchParams({
        mode: "control", history: String(readTerminalScrollbackRowsWithFallback(prefScope, session.draftScope)), engine: "unified-dev",
        name: session.name,
        ...(session.aliases[0]?.displayAlias ? { alias: session.aliases[0].displayAlias } : {}),
        draft_scope: session.draftScope,
        ...(session.canStageImages ? { image_realm: session.realm } : {}),
      }).toString();
      return () => window.history.replaceState(window.history.state, "", clean);
    },
    onIdentityReplaced: (next, session) => {
      currentScope = next.incarnationKey;
      currentName = session.name;
      currentAlias = session.aliases[0]?.displayAlias;
      currentPanePath = session.panePath;
      currentPanePathLossy = Boolean(session.panePathLossy);
    },
    onSessionRenamed: (result) => {
      currentName = result.name;
      if (result.oldName && result.oldName !== result.name) {
        const oldSelector = { realm: result.realm, server: result.server, name: result.oldName };
        const newSelector = { realm: result.realm, server: result.server, name: result.name };
        const oldKey = sessionKey(oldSelector);
        const newKey = sessionKey(newSelector);
        migrateWorkspaceDeviceStateForSessionRename(oldKey, newKey, window);
        migrateWorkspaceStacksForSessionRename(oldSelector, newSelector, window);
      }
      try {
        const current = new URL(window.location.href);
        const fragment = new URLSearchParams(current.hash.slice(1));
        fragment.set("name", result.name);
        current.hash = fragment.toString();
        window.history.replaceState(window.history.state, "", current);
      } catch { /* best-effort URL fragment refresh */ }
      if (mode === "control" && currentScope) {
        writeLastSession(window.localStorage, Object.freeze({
          realm: result.realm,
          server: result.server,
          name: result.name,
          sessionId: result.sessionId,
          draftScope: currentScope,
          at: Date.now(),
        }));
      }
    },
    onSessionCommitted: (session: DashboardSession) => {
      currentPanePath = session.panePath;
      currentPanePathLossy = Boolean(session.panePathLossy);
      if (mode !== "control") return;
      const identity = pendingIdentityFromSession(session);
      if (identity) writeLastSession(window.localStorage, Object.freeze({ ...identity, at: Date.now() }));
    },
  });
  mountedController = controller;
  stopEarlyTyping();
  if (carriedEarlyTyping || earlyTyping?.dropped() === true) controller.notePendingHumanInputDropped();

  const onPageHide = (event: PageTransitionEvent): void => {
    committedSession.abandon();
    if (event.persisted) controller.suspend();
    else controller.detach("page_hidden");
    quickShellDrawer?.suspend();
  };
  const onPageShow = (event: PageTransitionEvent): void => {
    if (event.persisted) {
      controller.resume();
      quickShellDrawer?.resume(false);
    }
  };
  root.addEventListener("focusin", onTerminalFocusIn);
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("pageshow", onPageShow);

  const detachHostLifecycle = (): void => {
    mountedController = undefined;
    modeSwitchAbort?.abort();
    modeSwitchAbort = undefined;
    quickShellInitAbort?.abort();
    quickShellInitAbort = undefined;
    committedSession.abandon();
    window.removeEventListener("pagehide", onPageHide);
    window.removeEventListener("pageshow", onPageShow);
    root.removeEventListener("focusin", onTerminalFocusIn);
    stopWatchingPreferences();
    disposeTap();
    quickShellDrawer?.dispose();
    quickShellDrawer = undefined;
    root.inert = false;
    fileDrawer?.dispose();
    notesDrawer?.dispose();
    noteImageLightbox?.dispose();
  };

  activeTerminalMount = Object.freeze({
    generation: mountGen,
    cleanup: () => {
      promoteAbort?.abort();
      promoteAbort = undefined;
      detachHostLifecycle();
      controller.dispose("destroyed");
      snippets.dispose();
    },
    detachForPromotion: () => {
      terminalMountGeneration += 1;
      promoteAbort = undefined;
      detachHostLifecycle();
      activeTerminalMount = undefined;
    },
  });

  // Resolves to what to tell the operator when the split did not happen.
  // `kept`: the session was a quick shell until now. Its font comes with it, and it
  // only goes beside the session that the terminal showed when Keep was pressed.
  async function promoteToScratchWorkspace(target: DashboardSession, direction: SplitDirection, kept?: QuickShellPromotedEvent): Promise<string | undefined> {
    if (mountGen !== terminalMountGeneration || mode !== "control") return undefined;
    if (promoting) return "Cannot split while this terminal is changing.";
    const lock = controller.tryLockForPromotion();
    if (!lock) {
      return "Cannot split while this terminal is busy or disconnected.";
    }
    promoting = true;
    const abort = new AbortController();
    promoteAbort = abort;
    let handedOff = false;
    try {
      if (kept && lock.incarnationKey !== kept.sourceTargetIncarnation) {
        return "Not split: this terminal shows another session now.";
      }
      const readOrder = nextInventoryReadOrder();
      const [inventory, listResult] = await Promise.all([
        fetchInventory(abort.signal),
        workspaceAPI.list(abort.signal).catch(() => undefined),
      ]);
      if (abort.signal.aborted || mountGen !== terminalMountGeneration) return undefined;
      // Re-verify the controller is STILL live, verified, uncommitted to any
      // intervening switch/refit, and matches the exact incarnation resolved
      // from fresh inventory before handing it off into a scratch workspace.
      const liveSnap = controller.liveAttachmentSnapshot();
      if (
        !liveSnap.live
        || liveSnap.disposed
        || liveSnap.busy
        || !liveSnap.identityVerified
        || liveSnap.operationToken !== lock.operationToken
        || liveSnap.incarnationKey !== lock.incarnationKey
      ) {
        return "Cannot split while this terminal is changing.";
      }
      const resolvedA = resolveDraftScope(inventory, liveSnap.incarnationKey);
      if (resolvedA.kind !== "found") {
        return "Could not verify this session before splitting.";
      }
      const sessionA = resolvedA.session;
      if (sessionA.unified?.state !== "open" && sessionA.unified?.state !== "adoptable") {
        return "This session cannot be split right now.";
      }
      const resolvedB = resolveDraftScope(inventory, target.draftScope);
      if (resolvedB.kind !== "found") {
        return "That session is no longer available to split.";
      }
      const sessionB = resolvedB.session;
      if (sessionB.unified?.state !== "open" && sessionB.unified?.state !== "adoptable") {
        return "That session cannot be opened in a split right now.";
      }
      const selectorA: SessionSelector = Object.freeze({ realm: sessionA.realm, server: sessionA.server, name: sessionA.name });
      const selectorB: SessionSelector = Object.freeze({ realm: sessionB.realm, server: sessionB.server, name: sessionB.name });
      if (sameSession(selectorA, selectorB)) {
        return "That session is already open in this pane.";
      }
      const tree = split(direction, [leaf(selectorA), leaf(selectorB)]);
      if (!validateWorkspaceTree(tree).ok) {
        return "Could not build that split layout.";
      }
      const identityA: ResolvedPaneIdentity = Object.freeze({
        selector: selectorA,
        incarnationKey: sessionA.draftScope,
        sessionId: sessionA.sessionId,
      });
      const scratchId = generateScratchId(window);
      const prefScopeA = stableSessionPreferenceKey(sessionA.realm, sessionA.server, sessionA.name);
      const passiveTerminalURL = unifiedAdoptURL(
        window.location.href,
        sessionA,
        readTerminalScrollbackRowsWithFallback(prefScopeA, sessionA.draftScope, historyRows),
        "control",
      );
      const scratchURL = scratchWorkspaceURL(window.location.href, scratchId);
      if (activeTerminalMount?.generation !== mountGen) return undefined;
      // Perform all fallible history updates BEFORE relinquishing single-terminal
      // lifecycle ownership: if pushState fails (e.g. SecurityError), the live
      // terminal retains its pagehide/pageshow and preferences handlers intact.
      // Replacing the outgoing /terminal entry with handle-free unifiedAdoptURL
      // guarantees browser Back arrives passively (claimIntent=false) and never
      // reclaims Control or falls through to Dashboard after an in-place switch.
      window.history.replaceState(window.history.state, "", passiveTerminalURL);
      window.history.pushState(window.history.state, "", scratchURL);

      // Relinquish single-terminal lifecycle ownership (pagehide/pageshow,
      // preferences watcher, tap feedback) WITHOUT disposing controller or
      // snippets, so WorkspacePage becomes the sole lifecycle owner.
      activeTerminalMount.detachForPromotion();
      lock.release();
      handedOff = true;
      if (kept) {
        const sessionBKey = stableSessionPreferenceKey(sessionB.realm, sessionB.server, sessionB.name) ?? sessionB.draftScope;
        const from = terminalFontScope(sessionBKey);
        const to = terminalFontScope(sessionBKey, scratchFontContext(scratchId));
        if (from && to && !migrateTerminalFontOverride(from, to)) {
          const legacyFrom = terminalFontScope(sessionB.draftScope);
          if (legacyFrom && legacyFrom !== from) migrateTerminalFontOverride(legacyFrom, to);
        }
      }
      const routeGen = ++routeBootGeneration;
      // Omit A's terminal-specific historyRows so sibling B resolves its own
      // scrollback override against the device default (A keeps its own).
      const wsHandle = await bootWorkspace({
        root,
        styleNonce,
        managePopState: false,
        promoted: Object.freeze({
          scratchId,
          tree,
          paneKey: sessionKey(selectorA),
          controller,
          identity: identityA,
          preferences,
          snippets,
          initialInventory: Object.freeze({ readOrder, inventory }),
          ...(listResult ? { initialWorkspaces: listResult.items } : {}),
          targetKey: sessionKey(selectorB),
        }),
      });
      if (routeGen !== routeBootGeneration) {
        wsHandle.dispose();
        return undefined;
      }
      activeWorkspaceRouter = wsHandle;
    } catch (error) {
      if (handedOff) {
        controller.dispose("destroyed");
        snippets.dispose();
        renderFatal(root, error);
      } else if (!abort.signal.aborted && mountGen === terminalMountGeneration) {
        return "Could not open split workspace right now.";
      }
    } finally {
      lock.release();
      if (!handedOff) {
        promoting = false;
        if (promoteAbort === abort) promoteAbort = undefined;
      }
    }
    return undefined;
  }

  controller.connect();

  if (mode === "control") {
    if (params.initialInventory) {
      syncQuickShellTargets(extractEphemeralTargetsFromInventory(params.initialInventory));
    } else if (capabilities.ephemeralApi) {
      const initAbort = new AbortController();
      quickShellInitAbort = initAbort;
      void discoverEphemeralShells(boundedFetch, initAbort.signal).then((discovered) => {
        if (initAbort.signal.aborted || mountGen !== terminalMountGeneration) return;
        syncQuickShellTargets(extractEphemeralTargetsFromList(discovered), discovered);
      }).catch(() => {
        if (initAbort.signal.aborted || mountGen !== terminalMountGeneration) return;
        if (!quickShellProbed) {
          quickShellProbed = true;
          void ensureQuickShellDrawer()?.refreshDiscovery();
        }
      }).finally(() => {
        if (quickShellInitAbort === initAbort) quickShellInitAbort = undefined;
      });
    }
  }
}

async function mountAdoptEntry(
  root: HTMLElement,
  styleNonce: string,
  draftScope: string,
  mode: AttachmentMode,
  requestedHistory: HistoryChoice,
  routeGen: number,
  sourceLabel?: string,
  aliasLabel?: string,
): Promise<void> {
  const abort = new AbortController();
  const preferences = new OperatorPreferencesService();
  let carriedEarlyTyping = mode === "control" && takePendingEarlyTyping(draftScope);
  const early = mode === "control" ? guardEarlyTyping() : undefined;
  activeRouteCleanup = () => early?.dispose();
  await Promise.all([
    preferences.load().catch(() => undefined),
    ensureTerminalFontsLoaded(),
  ]);
  if (abort.signal.aborted || routeGen !== routeBootGeneration) {
    early?.dispose();
    return;
  }
  document.body.dataset.perseaTheme = preferences.snapshot().preferences.theme;
  const disposeTap = installTapFeedback(document);
  activeRouteCleanup = () => {
    abort.abort();
    disposeTap();
    early?.dispose();
  };
  // Hand off directly to mountUnifiedTerminal without rewriting #handle=... or
  // recursing through boot(): a reload cannot clobber the freshly resolved
  // handle with a stale sessionStorage reload token, observe links keep
  // handles.observe, and passive arrivals start with claimIntent = false and
  // never overwrite last-session memory.
  const mountResolved = async (session: DashboardSession, explicitAction: boolean, resolvedInventory?: DashboardInventory): Promise<void> => {
    if (abort.signal.aborted || routeGen !== routeBootGeneration) return;
    activeRouteCleanup = undefined;
    disposeTap();
    early?.dispose();
    const prefScope = stableSessionPreferenceKey(session.realm, session.server, session.name);
    const resolvedHistory = readTerminalScrollbackRowsWithFallback(prefScope, session.draftScope, requestedHistory);
    window.history.replaceState(
      window.history.state,
      "",
      unifiedAdoptURL(window.location.href, session, resolvedHistory, mode),
    );
    await mountUnifiedTerminal({
      root,
      styleNonce,
      mode,
      engine: "unified-dev",
      handle: session.handles[mode],
      historyRows: resolvedHistory,
      draftScopeFragment: session.draftScope,
      identityVerified: true,
      sourceLabel: session.name,
      ...(session.aliases[0]?.displayAlias ? { aliasLabel: session.aliases[0].displayAlias } : {}),
      ...(session.canStageImages ? { imageRealm: session.realm } : {}),
      ...(resolvablePanePath(session) ? { panePath: resolvablePanePath(session) } : {}),
      panePathKnown: true,
      claimIntent: explicitAction && mode === "control",
      ...(explicitAction && mode === "control" ? { stagedCandidate: pendingIdentityFromSession(session) } : {}),
      preferences,
      ...(resolvedInventory ? { initialInventory: resolvedInventory } : {}),
      earlyTypingDropped: carriedEarlyTyping || early?.dropped() === true,
    });
  };

  const section = document.createElement("main");
  section.className = "adopt-launch";
  const eyebrow = document.createElement("p");
  eyebrow.className = "adopt-launch__eyebrow";
  eyebrow.textContent = "PERSEA TERMINAL";
  const heading = document.createElement("h1");
  heading.className = "adopt-launch__title";
  const label = aliasLabel && sourceLabel && aliasLabel !== sourceLabel
    ? `${aliasLabel} (${sourceLabel})`
    : aliasLabel ?? sourceLabel ?? "Terminal session";
  heading.textContent = label;
  const detail = document.createElement("p");
  detail.className = "adopt-launch__detail";
  detail.textContent = "Checking session status…";
  const status = document.createElement("p");
  status.className = "adopt-launch__status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  const actions = document.createElement("div");
  actions.className = "adopt-launch__actions";
  const back = document.createElement("a");
  back.className = "adopt-launch__back";
  back.href = "/";
  back.textContent = "Back to Dashboard";
  actions.append(back);
  section.append(eyebrow, heading, detail, actions, status);
  root.replaceChildren(section);

  let inventory;
  try {
    inventory = await fetchInventory(abort.signal);
    if (abort.signal.aborted || routeGen !== routeBootGeneration) {
      early?.dispose();
      return;
    }
  } catch {
    early?.dispose();
    if (abort.signal.aborted || routeGen !== routeBootGeneration) return;
    detail.textContent = "Could not load the live session list right now.";
    return;
  }
  const resolved = resolveDraftScope(inventory, draftScope);
  if (resolved.kind === "missing") {
    early?.dispose();
    detail.textContent = "This session is no longer running or has restarted.";
    return;
  }
  if (resolved.kind === "ambiguous") {
    early?.dispose();
    detail.textContent = "More than one live session matched this link. Open it from the Dashboard.";
    return;
  }
  const session = resolved.session;
  const resolvedAlias = session.aliases[0]?.displayAlias;
  heading.textContent = resolvedAlias && resolvedAlias !== session.name
    ? `${resolvedAlias} (${session.name})`
    : session.name;
  document.title = `${resolvedAlias || session.name} · Persea Terminal`;

  if (session.unified?.state === "open") {
    await mountResolved(session, false, inventory);
    return;
  }
  if (session.unified?.state !== "adoptable") {
    early?.dispose();
    detail.textContent = session.unified
      ? unifiedBlockedMessage(session.unified.state)
      : "Browser access is unavailable for this session.";
    return;
  }

  detail.textContent = mode === "observe"
    ? `${session.realm} · ${session.server} — Enable browser access to watch this session read-only.`
    : `${session.realm} · ${session.server} — Enable browser access to open this session in this window.`;
  const openBtn = document.createElement("button");
  openBtn.type = "button";
  openBtn.className = "adopt-launch__open";
  openBtn.textContent = mode === "observe" ? `Watch ${session.name} (read-only)` : `Open ${session.name}`;
  openBtn.addEventListener("click", async (event) => {
    if (!event.isTrusted || openBtn.disabled) return;
    openBtn.disabled = true;
    // The press starts a new command; what was typed at the card is behind it.
    carriedEarlyTyping = false;
    early?.reset();
    status.textContent = "Opening…";
    try {
      // Re-resolve the exact incarnation right before mutating so a stale
      // confirmation card can never adopt a replacement session after a restart.
      const freshInventory = await fetchInventory(abort.signal);
      if (abort.signal.aborted || routeGen !== routeBootGeneration) return;
      const freshResolved = resolveDraftScope(freshInventory, draftScope);
      if (freshResolved.kind === "missing") {
        status.textContent = "This session is no longer running or has restarted.";
        return;
      }
      if (freshResolved.kind === "ambiguous") {
        status.textContent = "More than one live session matched this link. Open it from the Dashboard.";
        return;
      }
      const freshSession = freshResolved.session;
      if (freshSession.unified?.state === "open") {
        await mountResolved(freshSession, true, freshInventory);
        return;
      }
      if (freshSession.unified?.state !== "adoptable") {
        status.textContent = freshSession.unified
          ? unifiedBlockedMessage(freshSession.unified.state)
          : "Browser access is unavailable for this session.";
        return;
      }
      const csrf = await refreshCSRFToken(undefined, boundedFetch);
      if (abort.signal.aborted || routeGen !== routeBootGeneration) return;
      const authority = authorityFromDraftScope(freshSession.draftScope);
      const response = await boundedFetch("/api/session-adoptions", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Persea-CSRF": csrf },
        body: JSON.stringify({
          realm: freshSession.realm,
          server: freshSession.server,
          session_id: freshSession.sessionId,
          history_rows: ADOPTION_HISTORY_ROWS,
          ...(authority ? { authority } : {}),
        }),
        cache: "no-store",
        credentials: "same-origin",
        signal: abort.signal,
      });
      if (abort.signal.aborted || routeGen !== routeBootGeneration) return;
      if (!response.ok) throw new Error(adoptFailureMessage(await response.text().catch(() => ""), response.status));
      await mountResolved(freshSession, true, freshInventory);
    } catch (error) {
      if (abort.signal.aborted || routeGen !== routeBootGeneration) return;
      status.textContent = error instanceof RequestTimeoutError
        ? "No reply from the server. Check your connection and try again."
        : error instanceof Error ? error.message : "The session could not be opened.";
      openBtn.disabled = false;
    }
  });
  actions.prepend(openBtn);
  openBtn.focus({ preventScroll: true });
}

async function bootCurrentRoute(): Promise<void> {
  const root = document.querySelector<HTMLElement>("#app");
  if (!root) return;
  const routeGen = ++routeBootGeneration;
  const initialLoad = routeGen === 1;
  disposeAllRouteMounts();
  // Standalone built-in file preview & mini-browser route: never opens a
  // terminal WebSocket, acquires a control lease, or needs terminal style nonces.
  if (window.location.pathname === "/file") {
    activeFilePageRouter = mountFilePage(root);
    return;
  }
  const styleNonce = documentStyleNonce();
  // The workspace document is decided BEFORE the terminal fragment
  // self-heal below: its fragment contract is {name} or {scratch} only,
  // `engine` in a workspace fragment is a typed refusal, and a workspace is
  // never redirected to /terminal.
  if (window.location.pathname === "/workspace") {
    const wsHandle = await bootWorkspace({ root, styleNonce, managePopState: false, initialLoad });
    if (routeGen !== routeBootGeneration) {
      wsHandle.dispose();
      return;
    }
    activeWorkspaceRouter = wsHandle;
    return;
  }
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  const fragmentEngine = fragment.get("engine");
  if (fragmentEngine === "unified-dev" && (window.location.pathname !== "/terminal" || window.location.search !== "?engine=unified-dev")) {
    const capabilityURL = new URL(window.location.href);
    capabilityURL.pathname = "/terminal";
    capabilityURL.search = "?engine=unified-dev";
    window.location.replace(capabilityURL);
    return;
  }
  const search = new URLSearchParams(window.location.search);
  const searchKeys: string[] = [];
  search.forEach((_value, key) => searchKeys.push(key));
  if (searchKeys.length > 1
    || (searchKeys.length === 1
      && !((searchKeys[0] === "engine" && search.get("engine") === "unified-dev")
        // the landing flag of the dashboard and the PWA `start_url`. It
        // carries no authority whatsoever — the dashboard reads it only to
        // decide which card to focus — but it must be an exact known value so
        // the "authority lives in the fragment" refusal keeps its meaning.
        || (searchKeys[0] === "resume" && search.get("resume") === "1")))) {
    throw new Error("terminal authority must be in URL fragment");
  }
  const query = fragment;
  const seen = new Set<string>();
  const isDashboardRoute = window.location.pathname !== "/terminal"
    && !query.has("handle")
    && !query.has("engine")
    && !query.has("adopt");
  if (isDashboardRoute && query.has("section")) {
    const allowedDashboard = new Set(["section", "agent", "terminal", "view", "query", "panel"]);
    const dashboardSections = new Set(["sessions", "agents", "workspaces", "settings"]);
    query.forEach((_value, key) => {
      if (!allowedDashboard.has(key) || seen.has(key)) {
        throw new Error("dashboard fragment fields must be unique and known");
      }
      seen.add(key);
    });
    const sectionValue = query.get("section");
    if (!sectionValue || !dashboardSections.has(sectionValue)) {
      throw new Error("dashboard section must be known");
    }
    const dashboard = new Dashboard(root);
    dashboard.mount();
    activeRouteCleanup = () => dashboard.destroy();
    return;
  }
  // `open_id` (session memory, operation-owned-candidate) names the one staged last-session candidate this
  // navigation may claim. It carries no authority: it selects a local storage
  // entry, and the page still needs a valid handle, an agreeing draft scope and
  // a real COMMIT before anything is recorded.
  const allowed = new Set(["handle", "mode", "history", "name", "alias", "draft_scope"]);
  allowed.add("engine");
  allowed.add("image_realm");
  allowed.add("open_id");
  allowed.add("adopt");
  query.forEach((_value, key) => {
    if (!allowed.has(key) || seen.has(key)) throw new Error("terminal fragment fields must be unique and known");
    seen.add(key);
  });
  const requestedMode = query.get("mode");
  if (requestedMode !== null && requestedMode !== "observe" && requestedMode !== "control") {
    throw new Error("mode must be observe or control");
  }
  const mode: AttachmentMode = requestedMode ?? "control";
  let handle = query.get("handle");
  const draftScopeFragment = query.get("draft_scope");
  const bootDecodedScope = draftScopeFragment ? sessionScopeIdentity(draftScopeFragment) : undefined;
  const bootSourceLabel = labelFromFragment(query.get("name"));
  const bootPrefScope = bootDecodedScope && bootSourceLabel
    ? stableSessionPreferenceKey(bootDecodedScope.realm, bootDecodedScope.server, bootSourceLabel)
    : undefined;
  if (handle === null && query.get("engine") === "unified-dev" && query.get("adopt") === "1" && draftScopeFragment) {
    const requestedHistory = readTerminalScrollbackRowsWithFallback(bootPrefScope, draftScopeFragment, query.has("history") ? parseHistoryChoice(query.get("history")) : readScrollbackRows());
    await mountAdoptEntry(root, styleNonce, draftScopeFragment, mode, requestedHistory, routeGen, bootSourceLabel, labelFromFragment(query.get("alias")));
    return;
  }
  let identityVerified = false;
  if (handle === null && query.get("engine") === "unified-dev" && initialLoad && wasDocumentReload()) {
    const reloaded = takeUnifiedReloadHandle(draftScopeFragment);
    if (reloaded) {
      handle = reloaded.handle;
      identityVerified = reloaded.verified;
    }
  }
  if (handle === null) {
    const dashboard = new Dashboard(root);
    dashboard.mount();
    activeRouteCleanup = () => dashboard.destroy();
    return;
  }
  if (handle.length === 0) throw new Error("handle must be nonempty");
  const engineValue = query.get("engine");
  if (engineValue !== "unified-dev") throw new Error("engine must be unified-dev");
  const engine = engineValue;
  if (initialLoad && wasDocumentReload()) {
    const reloaded = takeUnifiedReloadHandle(draftScopeFragment);
    if (reloaded) {
      handle = reloaded.handle;
      identityVerified = reloaded.verified;
    }
  } else {
    identityVerified = takeVerifiedTerminalHandle(safeSessionStorage(window), handle, draftScopeFragment);
  }
  const historyRows = readTerminalScrollbackRowsWithFallback(bootPrefScope, draftScopeFragment, query.has("history") ? parseHistoryChoice(query.get("history")) : readScrollbackRows());
  // Display-only labelling. These come from the fragment, so they are
  // client-supplied and carry no authority whatsoever: the session that is
  // actually attached is fixed by the handle. They are rendered as text so a
  // crafted value can misname a pane but never do anything.
  const sourceLabel = bootSourceLabel;
  const aliasLabel = labelFromFragment(query.get("alias"));
  const imageRealm = imageRealmFromFragment(query.get("image_realm"));
  const openId = query.get("open_id");
  let staged: PendingSessionIdentity | undefined;
  if (typeof draftScopeFragment === "string" && draftScopeFragment !== "") {
    staged = takePendingSession(window.localStorage, openId);
  } else {
    dropPendingSession(window.localStorage, openId);
  }
  await mountUnifiedTerminal({
    root,
    styleNonce,
    mode,
    engine,
    handle,
    historyRows,
    draftScopeFragment,
    identityVerified,
    ...(sourceLabel ? { sourceLabel } : {}),
    ...(aliasLabel ? { aliasLabel } : {}),
    ...(imageRealm ? { imageRealm } : {}),
    claimIntent: mode === "control",
    ...(staged ? { stagedCandidate: staged } : {}),
  });
}

async function boot(): Promise<void> {
  if (!composerSync()) {
    const { composerRetentionDays: days, composerEtag: etag } = readDocumentCapabilities(document);
    // First: what is written from here on is marked for the server's copy.
    if (days > 0) startComposerSync({ days, etag });
  }
  pruneComposerHistory();
  // One document-level popstate owner across /, /terminal, and /workspace so
  // browser Back and Forward always dispose the outgoing mount cleanly before
  // rendering the destination route.
  if (!popStateInstalled) {
    popStateInstalled = true;
    window.setInterval(() => pruneComposerHistory(), 15 * 60 * 1000);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") pruneComposerHistory();
    });
    window.addEventListener("popstate", () => {
      if (window.location.pathname === "/workspace" && activeWorkspaceRouter) {
        activeWorkspaceRouter.syncLocation();
        return;
      }
      if (window.location.pathname === "/file" && activeFilePageRouter) {
        activeFilePageRouter.syncLocation();
        return;
      }
      void bootCurrentRoute().catch((error: unknown) => {
        const root = document.querySelector<HTMLElement>("#app");
        if (root) renderFatal(root, error);
      });
    });
  }
  await bootCurrentRoute();
}

void boot().catch((error: unknown) => {
  const root = document.querySelector<HTMLElement>("#app");
  if (root) renderFatal(root, error);
});
