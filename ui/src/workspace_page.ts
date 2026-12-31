// The /workspace document: the strict route branch, the landing card for bare
// or cold URLs (with direct open on verified same-tab reload or Dashboard
// click, never silently adopting unadopted sessions), the honest phone-class
// state, and the desktop runtime — one per-pane controller per leaf, one
// single-flight inventory per workspace, pinned identities, a designated-pane
// focus veto composed over terminal's hook, presentation-only maximize,
// contextual keyboard pane picker, stable workspace navigation strip, and the
// visual workspace layout editor.
//
// An ephemeral arrangement lives in this tab
// (sessionStorage, keyed by the workspace name) and is written exactly once,
// at the trusted "Open workspace" tap. Nothing here writes it on layout
// changes (the workspace editor owns store writes).
//
// Seam law: this module imports the shared projection/close-policy types
// through the workspace layout module and never re-declares them; it never emits
// RESIZE_REQUEST; it puts no capability, handle, socket, or incarnation key
// into the tree model; it consumes the page's focus hook as a veto only.
import { installTapFeedback } from "./tap_feedback";
import { boundedFetch, RequestTimeoutError } from "./bounded_fetch";
import "./chrome_controls.css";
import "./workspace_page.css";
import { csrfTokenOrRefresh, refreshCSRFToken } from "./csrf_refresh";
import { authorityFromDraftScope, filterSessionList, resolvablePanePath, resolveDraftScope, unifiedBlockedMessage, unifiedTerminalURL, type DashboardInventory, type DashboardSession, type HistoryChoice, type WorkspaceSwitchOutcome } from "./dashboard";
import { outputFreshness, type OutputFreshness } from "./session_switcher";
import { ADOPTION_HISTORY_ROWS, readScrollbackRows, readTerminalScrollbackRowsWithFallback } from "./scrollback_preferences";
import { clearTerminalFontContext, ephemeralFontContext, migrateTerminalFontContext, pruneWorkspaceFontContexts, readTerminalFontOverride, readTerminalFontOverrideWithFallback, resolveTerminalFontMode, scratchFontContext, stableSessionPreferenceKey, terminalFontScope, workspaceFontContext, type ResolvedTerminalFont } from "./terminal_font_preferences";
import type { SessionRenameSuccess } from "./session_rename_client";
import { stageSessionAttachment } from "./image_staging_client";
import { SnippetService, deviceOrigin } from "./snippet_client";
import { pendingIdentityFromSession, writeLastSession } from "./session_memory";
import { OperatorPreferencesService, resolveNewSessionBirthSize, type OperatorPreferenceSubscription } from "./operator_preferences";
import { ensureTerminalFontsLoaded, onTerminalFontsLateLoad } from "./terminal_typography";
import { sleepFrameFromPreview, type SleepSnapshotFrame } from "./sleep_snapshot";
import {
  SLEEP_PREVIEW_STALE_MS,
  fetchSessionPreview,
  getCachedSessionPreview,
  invalidateCachedSessionPreview,
  onSessionPreviewCached,
  previewCacheKey,
  type SessionPreview,
  type SessionPreviewTarget,
} from "./terminal_preview";
import {
  migrateSleepingPanePreferences,
  migrateSingleWorkspaceDeviceStateForLeafPromotion,
  migrateWorkspaceDeviceStateForSessionRename,
  pruneSleepingLeaves,
  pruneSleepingSavedWorkspaces,
  readSleepingPaneKeys,
  remapDeviceWeightsMap,
  setPaneSleepingPreference,
  type SleepScope,
} from "./workspace_sleep_preferences";
import type { UnifiedThemeID } from "./unified_themes";
import type { CommitFocusContext } from "./unified_focus_claim";
import { classifyUnifiedClose, type UnifiedInventoryDetail } from "./unified_close_policy";
import { UnifiedPaneController, fetchInventory, type InventoryResolver, type InventorySnapshot, type InventorySnapshotTarget, type ResolvedPaneIdentity, type UnifiedPaneControllerState, type UnifiedPaneHostPolicy } from "./unified_pane_controller";
import { LONG_TOAST_MS, TOAST_MS } from "./unified_terminal_page";
import {
  PANE_CAP, addLeaf, applySplitWeightsByMatch, applyStoredWeights, arrangeWithPreset, availablePresetsForCount, extractSplitWeights, leaf, leafCount, leafEntries, moveLeaf, parseWorkspace, presetLabel, removeLeaf, replaceLeafSession, sameSession, serializeWorkspace, sessionKey, setLeafAliasHint, split, splitLeaf, splitSeamKey, swapLeaves, unsplit, validateWorkspaceTree, workspaceRefusalMessage,
  type DockZone, type LeafEntry, type NodePath, type SessionSelector, type SplitDirection, type WorkspaceLeaf, type WorkspaceNode, type WorkspaceResult,
} from "./workspace_model";
import {
  WorkspaceLayoutView, paneStateFromClose, paneStateFromProjection, paneStateCopy, renderWorkspacePhoneState, renderWorkspaceUnavailable, workspacePosture, workspaceRefusalNotice,
  type PaneAffordance, type PaneIdentity, type PaneState, type PhoneLeafEntry, type PhoneStackedMember, type SlotKey, type WorkspaceCell, type WorkspaceCellTabItem, type WorkspaceCellTabMenuAction, type WorkspacePosture, type WorkspaceTreeChangePhase, type WorkspaceWeightChange,
} from "./workspace_layout";
import {
  WORKSPACE_STACK_MEMBER_CAP,
  activateTabInSlot,
  addTabToSlot,
  canAddTabToSlot,
  combineSlotIntoTarget,
  mergeSurvivingExtraTabs,
  migrateWorkspaceStacks,
  migrateWorkspaceStacksForSessionRename,
  moveTabBetweenSlots,
  pruneWorkspaceStacksSavedWorkspaces,
  readStoredWorkspaceStacks,
  reconcileWorkspaceStacks,
  removeMemberFromStoredStacks,
  removeTabFromSlot,
  renameSessionInStacksState,
  renameSessionInStoredStacks,
  reorderTabInSlot,
  replaceAnchorInStacksState,
  replaceMemberInSlot,
  replaceMemberInStoredStacks,
  serializeWorkspaceStacks,
  slotActiveSelector,
  slotMembers,
  slotOfSelector,
  splitTabOutOfSlot,
  storedWorkspaceTotalMembers,
  totalWorkspaceMemberCount,
  workspaceHasSelector,
  writeStoredWorkspaceStacks,
  type StoredWorkspaceStacksMap,
  type WorkspaceStacksScope,
  type WorkspaceStacksState,
} from "./workspace_stacks";
import { renderWorkspaceDiagram } from "./workspace_diagram";
import { agentsIcon, chevronDownIcon, dashboardIcon, filesTreeIcon, notesIcon, shellIcon, workspaceFolderIcon } from "./workspace_icons";
import { AgentsMenu, findLiveSessionForPastRecord, type AgentsMenuPreviewTarget } from "./agents_menu";
import { copyTextDeviceLocal } from "./terminal_links_ui";
import { NoteImageLightbox } from "./note_image_preview";
import { classifyNotesPath, restrictedNotesMessage, type NoteTargetActivation } from "./notes_links";
import { behindDialog, EDITOR_INSERT_DISABLED_TITLE, InsertEditors } from "./insert_editors";
import { QUICK_SHELL_INSERT_DISABLED_TITLE, type AgentInsertTarget, type AgentPaneState, type AgentRefInsertResult } from "./agent_row";
import type { AgentGroupCurrentWorkspace } from "./agent_groups";
import { presentAgentState } from "./agent_catalog";
import { syncAgentCommands } from "./agent_commands";
import { isAgentOccupantEnabled, readAgentPreferences } from "./agent_preferences";
import {
  AgentActivityTracker,
  buildPaneAgentBadge,
  formatAttentionDocumentTitle,
  isWindowFocusedForViewed,
  maybeDispatchAgentNotifications,
  orderedAttentionSessions,
  pickNextAttentionSession,
  type AttentionJump,
  shouldPollHiddenAgentNotifications,
} from "./agent_activity_tracker";
import { AGENT_PATCHED_EVENT, dispatchAgentPatched, patchAgentSession, type AgentRegistryRecord } from "./agent_registry_client";
import { saveAlias } from "./alias_client";
import { unifiedAdoptURL } from "./terminal_adopt_url";
import {
  WorkspaceAPI, WorkspaceAPIError, validateWorkspaceDescription, validateWorkspaceTags, workspaceAPIMessage,
  type WorkspaceMetadataInput, type WorkspaceRecord,
} from "./workspace_api";
import {
  WorkspaceSaveQueue, clearPendingWorkspaceRecovery, mergeForwardRevision, readPendingWorkspaceRecoveries, snapshotOfRecord, snapshotsEqual, writePendingWorkspaceRecoveries,
  type WorkspacePendingRecovery, type WorkspaceSaveQueueState, type WorkspaceSnapshot,
} from "./workspace_save_queue";
import { compareSessionNames, knownOutputTime } from "./session_metadata";
import { WORKSPACE_NAME_MAX_LENGTH, WORKSPACE_PATH, boundedWorkspaceName, parseWorkspaceLocation, scratchWorkspaceURL, workspaceRouteNotice, workspaceURL } from "./workspace_url";
import { compareWorkspaceRecords, consumeWorkspaceAutoOpen, readWorkspaceOrder, sortWorkspacesByOrder, writeWorkspaceOrder, writeWorkspaceReloadMarker } from "./workspace_navigation";
import { nextInventoryReadOrder } from "./inventory_read_order";
import { readDocumentCapabilities } from "./capabilities";
import { UsageGaugeWidget } from "./usage_gauge";
import { FilePreviewDrawer } from "./file_preview_drawer";
import { chooseAutoShift, claimSide, estimatePanelWidthPx, placeOnOpen, type HorizontalRect, type HorizontalSide, type SidePanelAdapter } from "./panel_placement";
import type { ReviewComposerBridge } from "./file_review_notes";
import { NotesDrawer } from "./notes_drawer";
import { inventoryEphemeralAgents, isEphemeralAgent, withAgentRecord, withListedScopes, workspaceIdOfScope, type AgentTerminal, type EphemeralAgent } from "./ephemeral_agents";
import { QuickShellDrawer, type QuickShellPromotedEvent, type QuickShellStateChange } from "./quick_shell_drawer";
import { finishKeep, keepHere, sessionNameTaken, type KeepBlock, type KeepContext, type KeepHere } from "./quick_shell_keep";
import { WorkspaceDashboardOverlay } from "./workspace_dashboard_overlay";
import { extractEphemeralTargetsFromInventory, type EphemeralTarget } from "./quick_shell_client";
import { hideHeaderMenu, raiseHeaderMenu, showHeaderMenu } from "./header_menu_layer";
import type { FileLinkTarget, FileOpenAnchor } from "./terminal_links";

// --- Posture. Authored in workspace_posture.ts, which
// the dashboard reads too so that its create affordance and this document's
// decision are the same function of the same inputs.
import { stablePostureEnvironment } from "./workspace_posture";
export { stablePostureEnvironment };

function applyWorkspaceTheme(theme: UnifiedThemeID): void {
  if (typeof document === "undefined" || !document.body) return;
  // The --persea-* colours follow perseaTheme. Terminal panes set it too, but a
  // drawer can open before the first pane does.
  document.body.dataset.wsTheme = theme;
  document.body.dataset.perseaTheme = theme;
}

// --- The ephemeral arrangement. Written once at the trusted open.
const EPHEMERAL_PREFIX = "persea-workspace-ephemeral-v1:";
// --- Tab-scoped scratch workspaces (created by desktop /terminal split
// promotion or "+ New scratch"). Lives in sessionStorage only — zero server
// persistence until the operator clicks "Save as workspace".
const SCRATCH_PREFIX = "persea-workspace-scratch-v1:";
const SCRATCH_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
// --- Per-device divider weights. Stored per workspaceId and seam signature so
// desktop divider drags never mutate the server record silently and never break
// when the workspace's pane structure changes.
const DEVICE_WEIGHTS_PREFIX = "persea-ws-weights-v1:";
const DEVICE_WEIGHTS_LIMIT = 32;
const UNDO_STACK_LIMIT = 20;

function safeLocalStorage(win: Window): Storage | undefined {
  try { return win.localStorage; } catch { return undefined; }
}

export function safeSessionStorage(win: Window): Storage | undefined {
  try { return win.sessionStorage; } catch { return undefined; }
}

export function generateScratchId(win: Window = window): string {
  const bytes = new Uint8Array(12);
  win.crypto.getRandomValues(bytes);
  let out = "";
  for (const byte of bytes) out += SCRATCH_ALPHABET[byte % SCRATCH_ALPHABET.length]!;
  return out;
}

export function readScratchArrangement(storage: Pick<Storage, "getItem"> | undefined, scratchId: string): WorkspaceNode | undefined {
  if (!storage) return undefined;
  let raw: string | null;
  try { raw = storage.getItem(SCRATCH_PREFIX + scratchId); } catch { return undefined; }
  if (raw === null) return undefined;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return undefined; }
  const parsed = parseWorkspace(value);
  return parsed.ok ? parsed.value : undefined;
}

export function writeScratchArrangement(storage: Pick<Storage, "setItem" | "removeItem"> | undefined, scratchId: string, tree: WorkspaceNode | undefined): boolean {
  if (!storage) return false;
  try {
    if (tree === undefined) storage.removeItem(SCRATCH_PREFIX + scratchId);
    else storage.setItem(SCRATCH_PREFIX + scratchId, JSON.stringify(serializeWorkspace(tree)));
    return true;
  } catch {
    // Never leave an obsolete older arrangement behind when an update fails
    // (e.g. QuotaExceededError), so reload cannot silently resurrect stale panes.
    if (tree !== undefined) {
      try { storage.removeItem(SCRATCH_PREFIX + scratchId); } catch { /* ignore */ }
    }
    return false;
  }
}

export function readDeviceWeights(storage: Pick<Storage, "getItem"> | undefined, workspaceId: string): Map<string, readonly number[]> {
  const out = new Map<string, readonly number[]>();
  if (!storage) return out;
  let raw: string | null;
  try { raw = storage.getItem(DEVICE_WEIGHTS_PREFIX + workspaceId); } catch { return out; }
  if (!raw) return out;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return out; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return out;
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!Array.isArray(value) || value.length < 2) continue;
    if (value.every((n) => typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 100)) {
      out.set(key, Object.freeze([...value]));
    }
  }
  return out;
}

export function writeDeviceWeight(
  storage: Pick<Storage, "getItem" | "setItem"> | undefined,
  workspaceId: string,
  seamKey: string,
  weights: readonly number[],
): void {
  if (!storage) return;
  try {
    const existing = readDeviceWeights(storage, workspaceId);
    existing.delete(seamKey);
    existing.set(seamKey, Object.freeze([...weights]));
    while (existing.size > DEVICE_WEIGHTS_LIMIT) {
      const oldest = existing.keys().next().value;
      if (oldest === undefined) break;
      existing.delete(oldest);
    }
    const obj: Record<string, readonly number[]> = {};
    for (const [k, v] of existing) obj[k] = v;
    storage.setItem(DEVICE_WEIGHTS_PREFIX + workspaceId, JSON.stringify(obj));
  } catch { /* localStorage privacy refusal degrades cleanly */ }
}

export function clearDeviceWeights(storage: Pick<Storage, "removeItem"> | undefined, workspaceId: string): void {
  if (!storage) return;
  try { storage.removeItem(DEVICE_WEIGHTS_PREFIX + workspaceId); } catch { /* ignore */ }
}

export function writeAllDeviceWeights(
  storage: Pick<Storage, "setItem" | "removeItem"> | undefined,
  workspaceId: string,
  weights: ReadonlyMap<string, readonly number[]>,
): void {
  if (!storage) return;
  if (weights.size === 0) {
    clearDeviceWeights(storage, workspaceId);
    return;
  }
  try {
    const obj: Record<string, readonly number[]> = {};
    for (const [k, v] of weights) obj[k] = v;
    storage.setItem(DEVICE_WEIGHTS_PREFIX + workspaceId, JSON.stringify(obj));
  } catch { /* ignore */ }
}

function treesEqualIgnoringWeights(a: WorkspaceNode, b: WorkspaceNode): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "leaf" && b.kind === "leaf") {
    return sameSession(a.session, b.session)
      && a.onMissing === b.onMissing
      && a.aliasHint === b.aliasHint
      && a.role === b.role;
  }
  if (a.kind === "split" && b.kind === "split") {
    if (a.direction !== b.direction || a.children.length !== b.children.length) return false;
    return a.children.every((child, idx) => treesEqualIgnoringWeights(child, b.children[idx]!));
  }
  return false;
}

export function readEphemeralArrangement(storage: Pick<Storage, "getItem">, name: string): WorkspaceNode | undefined {
  let raw: string | null;
  try { raw = storage.getItem(EPHEMERAL_PREFIX + name); } catch { return undefined; }
  if (raw === null) return undefined;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return undefined; }
  const parsed = parseWorkspace(value);
  return parsed.ok ? parsed.value : undefined;
}

export function writeEphemeralArrangement(storage: Pick<Storage, "setItem" | "removeItem">, name: string, tree: WorkspaceNode | undefined): void {
  try {
    if (tree === undefined) storage.removeItem(EPHEMERAL_PREFIX + name);
    else storage.setItem(EPHEMERAL_PREFIX + name, JSON.stringify(serializeWorkspace(tree)));
  } catch { /* the arrangement simply does not survive this tab */ }
}

// Arranges N selected sessions (1..PANE_CAP) into a split tree: up to three in
// one row, otherwise two rows. Weights equal.
export function autoArrange(selectors: readonly SessionSelector[]): WorkspaceNode {
  const leaves = selectors.map((selector) => leaf(selector));
  if (leaves.length === 0) throw new Error("a workspace needs at least one pane");
  if (leaves.length === 1) return leaves[0]!;
  if (leaves.length <= 3) return split("row", leaves);
  const top = Math.ceil(leaves.length / 2);
  return split("column", [split("row", leaves.slice(0, top)), split("row", leaves.slice(top))]);
}

// --- Single-flight inventory.
//
// At most one inventory request is in flight per workspace document. A
// caller that already consumed a handle from snapshot generation g asks for
// a snapshot strictly newer than g: six such callers behind the same stale
// generation share ONE fetch. A caller's abort detaches that caller only;
// the shared fetch completes for the others.
export class WorkspaceInventory {
  private generation = 0;
  private handleConsumedGeneration = 0;
  private readonly consumedHandles = new Set<string>();
  private current?: InventorySnapshot;
  private currentFetchedAtMs = 0;
  private agentMetadataDirty = false;
  private changedAt = 0;
  private inflight?: Readonly<{ readOrder: number; promise: Promise<InventorySnapshot> }>;
  private requests = 0;

  constructor(
    private readonly fetch: (signal: AbortSignal) => Promise<DashboardInventory> = fetchInventory,
    initial?: Readonly<{ readOrder: number; inventory: DashboardInventory; fetchedAtMs?: number }>,
  ) {
    if (initial) {
      this.generation = 1;
      this.current = Object.freeze({ generation: 1, readOrder: initial.readOrder, inventory: initial.inventory });
      this.currentFetchedAtMs = initial.fetchedAtMs ?? Date.now();
    }
  }

  requestCount(): number { return this.requests; }
  latest(): InventorySnapshot | undefined { return this.current; }
  latestAgeMs(): number { return this.current && this.currentFetchedAtMs > 0 ? Math.max(0, Date.now() - this.currentFetchedAtMs) : Number.POSITIVE_INFINITY; }
  agentInventoryAgeMs(): number { return this.agentMetadataDirty ? Number.POSITIVE_INFINITY : this.latestAgeMs(); }
  invalidateAgentMetadata(): void { this.agentMetadataDirty = true; }
  /**
   * This page changed a session: it kept, closed or moved a quick shell. A read
   * that started before now shows the old state, so it can no longer become the
   * current snapshot, and its callers wait for a read that starts after now.
   */
  invalidate(): void { this.changedAt = nextInventoryReadOrder(); }
  patchAgentRecord(record: AgentRegistryRecord): boolean {
    if (!this.current) return false;
    let changed = false;
    const realms = this.current.inventory.realms.map((realm) => {
      let realmChanged = false;
      const servers = realm.servers.map((server) => {
        const sessions = withAgentRecord(server.sessions, record);
        const ephemeralAgents = withAgentRecord(server.ephemeralAgents ?? [], record);
        if (sessions === server.sessions && ephemeralAgents === (server.ephemeralAgents ?? ephemeralAgents)) return server;
        realmChanged = true;
        return { ...server, sessions, ephemeralAgents };
      });
      if (!realmChanged) return realm;
      changed = true;
      return { ...realm, servers };
    });
    if (changed) {
      this.current = Object.freeze({
        ...this.current,
        inventory: { ...this.current.inventory, realms },
      });
    }
    return changed;
  }

  handleTtlMs(): number {
    const inv = this.current?.inventory;
    if (inv?.handleTtlSeconds !== undefined && inv.handleTtlSeconds >= 1) {
      return inv.handleTtlSeconds * 1_000;
    }
    if (inv?.snapshotExpiresAt !== undefined && this.currentFetchedAtMs > 0) {
      const derived = inv.snapshotExpiresAt - this.currentFetchedAtMs;
      if (derived < 1_000) return 0;
      return Math.min(3_600_000, derived);
    }
    return DEFAULT_HANDLE_TTL_MS;
  }

  cachedHandleMaxAgeMs(): number {
    const ttl = this.handleTtlMs();
    if (ttl <= 2_000) return 0;
    return Math.min(CACHED_HANDLE_REUSE_CAP_MS, Math.floor(ttl * 0.5));
  }

  isCurrentFreshForHandles(): boolean {
    if (!this.current) return false;
    const maxAge = this.cachedHandleMaxAgeMs();
    if (maxAge <= 0) return false;
    const now = Date.now();
    if (Math.max(0, now - this.currentFetchedAtMs) >= maxAge) return false;
    const inv = this.current.inventory;
    if (inv.handleTtlSeconds === undefined && inv.snapshotExpiresAt !== undefined && inv.snapshotExpiresAt - now < 1_000) {
      return false;
    }
    return true;
  }

  sourceBindingSkipAfterMs(): number {
    const ttl = this.handleTtlMs();
    return Math.max(1_000, ttl - Math.min(10_000, Math.floor(ttl * 0.15)));
  }

  // Records that a one-time attach handle from `generation` has been consumed
  // (by initial mount, session switch, or identity remint), so later callers
  // requesting a fresh snapshot never receive a cached snapshot whose handles
  // may already be spent, while sibling panes waking from the same shared
  // snapshot can still claim their own untouched handles with zero extra read.
  markHandleConsumed(handle: string, generation: number): void {
    if (this.current && generation === this.current.generation) {
      this.consumedHandles.add(handle);
    }
    if (generation > this.handleConsumedGeneration) this.handleConsumedGeneration = generation;
  }

  isHandleConsumed(handle: string): boolean {
    return this.consumedHandles.has(handle);
  }

  // Atomically checks that `generation` is still the current fresh snapshot and
  // that `handle` has not already been spent, marking it consumed on success.
  // Prevents delayed async resume paths from accepting handles whose snapshot
  // aged out or whose consumed-set was cleared by a newer inventory refresh.
  tryConsumeHandle(handle: string, generation: number): boolean {
    if (!this.current || this.current.generation !== generation) return false;
    if (!this.isCurrentFreshForHandles()) return false;
    if (this.consumedHandles.has(handle)) return false;
    this.consumedHandles.add(handle);
    if (generation > this.handleConsumedGeneration) this.handleConsumedGeneration = generation;
    return true;
  }

  // Panes share one read at a time. A caller that needs a read started after
  // readAfter (an alias save or broker-restart recovery) neither reuses an
  // older snapshot nor joins an older read; it starts a new one, and the older
  // read still serves its other callers.
  snapshot(
    signal: AbortSignal | undefined,
    newerThan: number,
    readAfter = 0,
    target?: InventorySnapshotTarget,
  ): Promise<InventorySnapshot> {
    readAfter = Math.max(readAfter, this.changedAt);
    if (this.current && this.current.generation > newerThan && this.current.readOrder > readAfter) {
      if (target) {
        if (this.isCurrentFreshForHandles()) {
          const resolved = resolveDraftScope(this.current.inventory, target.incarnationKey);
          const targetHandle = resolved.kind === "found" ? resolved.session.handles[target.mode] : undefined;
          const reusable = targetHandle !== undefined
            ? !this.consumedHandles.has(targetHandle)
            : this.current.generation > this.handleConsumedGeneration;
          if (reusable) return this.detachable(Promise.resolve(this.current), signal);
        }
      } else if (this.current.generation > this.handleConsumedGeneration) {
        return this.detachable(Promise.resolve(this.current), signal);
      }
    }
    if (!this.inflight || this.inflight.readOrder <= readAfter) {
      this.requests += 1;
      const readOrder = nextInventoryReadOrder();
      const startedAtMs = Date.now();
      const shared = new AbortController();
      const promise: Promise<InventorySnapshot> = this.fetch(shared.signal).then((inventory) => {
        if (readOrder < this.changedAt) return this.snapshot(undefined, -1);
        // A read that started earlier never replaces a later read's result;
        // its callers receive the later one.
        if (!this.current || readOrder > this.current.readOrder) {
          this.consumedHandles.clear();
          this.current = Object.freeze({ generation: ++this.generation, readOrder, inventory });
          this.currentFetchedAtMs = startedAtMs;
          this.agentMetadataDirty = false;
        }
        return this.current;
      }).finally(() => { if (this.inflight?.promise === promise) this.inflight = undefined; });
      promise.catch(() => undefined);
      this.inflight = Object.freeze({ readOrder, promise });
    }
    return this.detachable(this.inflight.promise, signal);
  }

  resolver(): InventoryResolver {
    return (signal, newerThan, readAfter, target) => this.snapshot(signal, newerThan, readAfter, target);
  }

  private detachable<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
    if (!signal) return promise;
    if (signal.aborted) return Promise.reject(new DOMException("aborted", "AbortError"));
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(new DOMException("aborted", "AbortError"));
      signal.addEventListener("abort", onAbort, { once: true });
      promise.then((value) => { signal.removeEventListener("abort", onAbort); resolve(value); }, (error: unknown) => { signal.removeEventListener("abort", onAbort); reject(error); });
    });
  }
}

// --- Resolution of a leaf against one snapshot.
export type LeafResolution =
  | Readonly<{ kind: "resolved"; identity: ResolvedPaneIdentity; session: DashboardSession; snapshotGeneration: number }>
  | Readonly<{ kind: "missing" }>
  | Readonly<{ kind: "ambiguous" }>
  | Readonly<{ kind: "realm_unavailable" }>;

export function resolveLeaf(snapshot: InventorySnapshot, selector: SessionSelector): LeafResolution {
  const realm = snapshot.inventory.realms.find((candidate) => candidate.name === selector.realm);
  if (!realm) return Object.freeze({ kind: "missing" });
  const server = realm.servers.find((candidate) => candidate.label === selector.server);
  if (!server) return realm.error ? Object.freeze({ kind: "realm_unavailable" }) : Object.freeze({ kind: "missing" });
  if (server.error) return Object.freeze({ kind: "realm_unavailable" });
  const matches = server.sessions.filter((session) => session.name === selector.name);
  if (matches.length === 0) return Object.freeze({ kind: "missing" });
  if (matches.length > 1) return Object.freeze({ kind: "ambiguous" });
  const session = matches[0]!;
  return Object.freeze({
    kind: "resolved",
    identity: Object.freeze({ selector: Object.freeze({ ...selector }), incarnationKey: session.draftScope, sessionId: session.sessionId }),
    session,
    snapshotGeneration: snapshot.generation,
  });
}

function resolutionPaneState(resolution: LeafResolution, leafNode: WorkspaceLeaf): PaneState {
  switch (resolution.kind) {
    case "resolved": return resolution.session.unified ? paneStateFromProjection(resolution.session.unified) : Object.freeze({ kind: "projection", state: "unavailable" });
    case "missing": return Object.freeze({ kind: "missing", onMissing: leafNode.onMissing });
    case "ambiguous": return Object.freeze({ kind: "ambiguous" });
    case "realm_unavailable": return Object.freeze({ kind: "realm_unavailable" });
  }
}

function globalAliasForSession(session: DashboardSession | undefined): string | undefined {
  return session?.aliases[0]?.displayAlias || undefined;
}

function globalAliasForSelector(snapshot: InventorySnapshot | undefined, selector: SessionSelector): string | undefined {
  if (!snapshot) return undefined;
  const resolved = resolveLeaf(snapshot, selector);
  return resolved.kind === "resolved" ? globalAliasForSession(resolved.session) : undefined;
}

function formatSelectorChoice(selector: SessionSelector, alias?: string): string {
  return alias ? `${alias} (${selector.name}) — ${selector.realm} · ${selector.server}` : `${selector.name} — ${selector.realm} · ${selector.server}`;
}

function splitGroupSummary(node: WorkspaceNode, snapshot: InventorySnapshot | undefined): string {
  const names = leafEntries(node).map((entry) => entry.leaf.aliasHint ?? globalAliasForSelector(snapshot, entry.leaf.session) ?? entry.leaf.session.name);
  return names.length <= 2 ? names.join(", ") : `${names.slice(0, 2).join(", ")} +${names.length - 2}`;
}

// --- DOM helpers (class-based only).
function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// --- Boot.

export type PromotedTerminalHandoff = Readonly<{
  scratchId: string;
  tree: WorkspaceNode;
  paneKey: string;
  controller: UnifiedPaneController;
  identity: ResolvedPaneIdentity;
  preferences: OperatorPreferencesService;
  snippets: SnippetService;
  initialInventory: Readonly<{ readOrder: number; inventory: DashboardInventory }>;
  initialWorkspaces?: readonly WorkspaceRecord[];
  targetKey: string;
}>;

export type WorkspaceBootOptions = Readonly<{
  root: HTMLElement;
  styleNonce: string;
  win?: Window;
  historyRows?: HistoryChoice;
  promoted?: PromotedTerminalHandoff;
  // False when app.ts owns the document-level popstate router across
  // /, /terminal, and /workspace; true (default) for standalone callers.
  managePopState?: boolean;
  // True only on the document's first route boot so a sticky navigation type
  // ("reload") can never trigger auto-open after in-document navigation.
  initialLoad?: boolean;
}>;

export type WorkspaceBootHandle = Readonly<{
  syncLocation(): void;
  dispose(): void;
}>;

const SHARED_SAVE_QUEUES = new WeakMap<Window, Map<string, WorkspaceSaveQueue>>();
function sharedSaveQueuesForWindow(win: Window): Map<string, WorkspaceSaveQueue> {
  let queues = SHARED_SAVE_QUEUES.get(win);
  if (!queues) {
    queues = new Map<string, WorkspaceSaveQueue>();
    SHARED_SAVE_QUEUES.set(win, queues);
  }
  return queues;
}

/** A save of this page that is under way, or that is stuck until the operator acts. */
export function workspaceSaveBlock(win: Window, workspaceId: string): KeepBlock | undefined {
  const queue = SHARED_SAVE_QUEUES.get(win)?.get(workspaceId);
  if (!queue || queue.isIdle()) return undefined;
  if (queue.isConflict()) return "conflict";
  return queue.state.kind === "failed" ? "failed" : "saving";
}

export async function bootWorkspace(options: WorkspaceBootOptions): Promise<WorkspaceBootHandle> {
  // Capture scalar boot settings separately and consume `promoted` outside
  // the long-lived route listeners so a retired promoted controller and its
  // detached DOM can never be retained by router closures.
  const win = options.win ?? window;
  const root = options.root;
  const styleNonce = options.styleNonce;
  const bootHistoryRows = options.historyRows;
  const managePopState = options.managePopState ?? true;
  let firstRouteBoot = options.initialLoad ?? true;
  let pendingPromoted: PromotedTerminalHandoff | undefined = options.promoted;
  document.body.classList.add("ws-document");

  const currentNavigationType = (): string | undefined => {
    try {
      const entries = win.performance?.getEntriesByType?.("navigation") as PerformanceNavigationTiming[] | undefined;
      return entries?.[0]?.type;
    } catch {
      return undefined;
    }
  };

  let hostGeneration = 0;
  let activePage: WorkspacePage | undefined;
  let bootPrefSub: OperatorPreferenceSubscription | undefined;
  let lastHandledHref = win.location.href;
  let disposed = false;

  const updateLocation = (url: string, mode: "push" | "replace"): void => {
    if (mode === "push") win.history.pushState(win.history.state, "", url);
    else win.history.replaceState(win.history.state, "", url);
    lastHandledHref = win.location.href;
  };

  const loadCurrentLocation = async (): Promise<void> => {
    if (disposed) return;
    const isInitialBoot = firstRouteBoot;
    firstRouteBoot = false;
    const gen = ++hostGeneration;
    bootPrefSub?.dispose();
    bootPrefSub = undefined;
    if (activePage) {
      activePage.teardown("destroyed");
      activePage = undefined;
    }
    root.classList.remove("ws-document__root");
    const verdict = parseWorkspaceLocation(win.location);
    if (!verdict.ok) {
      consumeWorkspaceAutoOpen({
        storage: safeSessionStorage(win),
        workspaceId: "",
        initialLoad: false,
        navigationType: currentNavigationType(),
        visible: false,
        timeOriginMs: 0,
        nowMs: Date.now(),
      });
      // A typed refusal, rendered in place. Never a redirect and never the
      // terminal self-heal (FW-R cases c/d). Zero preference or inventory reads.
      renderWorkspaceUnavailable(root, workspaceRouteNotice(verdict.refusal));
      return;
    }
    const posture = workspacePosture(stablePostureEnvironment(win));
    const inventory = new WorkspaceInventory();
    const workspaceAPI = new WorkspaceAPI();

    if (verdict.kind === "scratch") {
      consumeWorkspaceAutoOpen({
        storage: safeSessionStorage(win),
        workspaceId: "",
        initialLoad: false,
        navigationType: currentNavigationType(),
        visible: false,
        timeOriginMs: 0,
        nowMs: Date.now(),
      });
      const arrangement = readScratchArrangement(safeSessionStorage(win), verdict.scratchId);
      if (!arrangement) {
        renderWorkspaceUnavailable(root, Object.freeze({
          headline: "This temporary workspace is no longer available",
          detail: "Temporary scratch workspaces live only in the browser tab where they were created. Start from the dashboard or open a saved workspace.",
          code: "scratch_unavailable",
        }));
        return;
      }
      const listing = workspaceAPI.list().catch(() => Object.freeze({ version: 1 as const, items: Object.freeze([]) }));
      const reading = inventory.snapshot(undefined, -1);
      reading.catch(() => undefined);
      const preferences = new OperatorPreferencesService();
      applyWorkspaceTheme(preferences.snapshot().preferences.theme);
      if (posture !== "phone") {
        bootPrefSub = preferences.subscribe((snap) => applyWorkspaceTheme(snap.preferences.theme));
        void preferences.load();
      }
      let snapshot: InventorySnapshot;
      try {
        snapshot = await reading;
        if (disposed || gen !== hostGeneration) return;
      } catch {
        if (disposed || gen !== hostGeneration) return;
        bootPrefSub?.dispose();
        bootPrefSub = undefined;
        renderWorkspaceUnavailable(root, Object.freeze({ headline: "This workspace cannot be opened", detail: "The current sessions could not be read. Retry from the dashboard.", code: "inventory_unavailable" }));
        return;
      }
      const list = await listing;
      if (disposed || gen !== hostGeneration) return;
      if (posture === "phone") {
        renderPhone(root, "Scratch workspace", arrangement, snapshot, win, Object.freeze({ kind: "scratch", id: verdict.scratchId }));
        return;
      }
      bootPrefSub?.dispose();
      bootPrefSub = undefined;
      const page = new WorkspacePage({
        root,
        styleNonce,
        name: "Scratch workspace",
        scratchId: verdict.scratchId,
        win,
        inventory,
        preferences,
        historyRows: bootHistoryRows ?? readScrollbackRows(),
        workspaceAPI,
        initialWorkspaces: list.items,
        saveQueues: sharedSaveQueuesForWindow(win),
        onNavigateURL: updateLocation,
      });
      activePage = page;
      page.landingScratch(arrangement, snapshot);
      return;
    }

    const name = verdict.name;
    // The saved workspaces, the session list and the appearance preferences are
    // independent reads: start them together, so a slow link pays one round trip
    // instead of three. On phone posture, apply the cached theme synchronously
    // without issuing an extra network request.
    const listing = workspaceAPI.list();
    const reading = inventory.snapshot(undefined, -1);
    reading.catch(() => undefined);
    const preferences = new OperatorPreferencesService();
    applyWorkspaceTheme(preferences.snapshot().preferences.theme);
    if (posture !== "phone") {
      bootPrefSub = preferences.subscribe((snap) => applyWorkspaceTheme(snap.preferences.theme));
      void preferences.load();
    }
    let allWorkspaces: readonly WorkspaceRecord[];
    let record: WorkspaceRecord;
    const pendingRecoveries = readPendingWorkspaceRecoveries(safeSessionStorage(win));
    try {
      const list = await listing;
      if (disposed || gen !== hostGeneration) return;
      allWorkspaces = list.items;
      const match = list.items.filter((candidate) => candidate.name === name);
      if (match.length === 1) {
        record = match[0]!;
      } else if (match.length === 0) {
        // If an in-flight rename landed during reload before the URL hash updated,
        // follow the tab-local recovery record by workspaceId cleanly.
        const renamedRecovery = [...pendingRecoveries.values()].find((r) => r.baseName === name);
        const byId = renamedRecovery ? list.items.find((candidate) => candidate.workspaceId === renamedRecovery.workspaceId) : undefined;
        if (!byId) throw new WorkspaceAPIError("not_found", 404);
        record = byId;
        updateLocation(workspaceURL(win.location.href, record.name), "replace");
      } else {
        throw new WorkspaceAPIError("unavailable", 503);
      }
    } catch (error) {
      if (disposed || gen !== hostGeneration) return;
      bootPrefSub?.dispose();
      bootPrefSub = undefined;
      renderWorkspaceUnavailable(root, workspaceAPIMessage(error));
      return;
    }
    // Rehydrate any tab-local unload recovery snapshots that did not finish
    // before reload/navigation, using the existing queue conflict rules.
    const sharedQueues = sharedSaveQueuesForWindow(win);
    if (pendingRecoveries.size > 0) {
      const remaining = new Map<string, WorkspacePendingRecovery>();
      for (const [wsId, recovery] of pendingRecoveries) {
        if (sharedQueues.has(wsId)) {
          remaining.set(wsId, recovery);
          continue;
        }
        const serverRec = allWorkspaces.find((item) => item.workspaceId === wsId);
        if (!serverRec) continue;
        const restored = WorkspaceSaveQueue.restorePendingRecovery(serverRec, recovery, {
          update: (rec, nextName, tree, meta) => workspaceAPI.update(rec, nextName, tree, meta),
          isHidden: () => win.document.visibilityState === "hidden",
          onAck: (acked) => {
            allWorkspaces = allWorkspaces.map((item) => (item.workspaceId === acked.workspaceId ? acked : item));
            if (record.workspaceId === acked.workspaceId) {
              const renamed = acked.name !== record.name;
              record = acked;
              if (renamed && !disposed && gen === hostGeneration) {
                updateLocation(workspaceURL(win.location.href, acked.name), "replace");
              }
            }
          },
          onIdle: () => {
            clearPendingWorkspaceRecovery(safeSessionStorage(win), wsId);
            const current = sharedQueues.get(wsId);
            if (current && current.isIdle()) {
              current.dispose();
              sharedQueues.delete(wsId);
            }
          },
        });
        if (restored) {
          sharedQueues.set(wsId, restored);
          remaining.set(wsId, recovery);
        }
      }
      writePendingWorkspaceRecoveries(safeSessionStorage(win), remaining);
    }

    let snapshot: InventorySnapshot;
    try {
      snapshot = await reading;
      if (disposed || gen !== hostGeneration) return;
    } catch {
      if (disposed || gen !== hostGeneration) return;
      bootPrefSub?.dispose();
      bootPrefSub = undefined;
      renderWorkspaceUnavailable(root, Object.freeze({ headline: "This workspace cannot be opened", detail: "The current sessions could not be read. Retry from the dashboard.", code: "inventory_unavailable" }));
      return;
    }
    // Evaluate queue state AFTER awaiting inventory so a recovery PUT that
    // acknowledged during boot is reflected in `record` and `allWorkspaces`
    // rather than mounting a stale pre-recovery revision.
    const activeQueue = sharedQueues.get(record.workspaceId);
    const queueBusy = activeQueue !== undefined && !activeQueue.isIdle();
    const effectiveRecord = queueBusy ? activeQueue.acknowledged : record;
    const arrangement = queueBusy
      ? applyStoredWeights(activeQueue.desiredSnapshot.tree, readDeviceWeights(safeLocalStorage(win), effectiveRecord.workspaceId))
      : record.tree;
    if (posture === "phone") {
      renderPhone(root, effectiveRecord.name, arrangement, snapshot, win, Object.freeze({ kind: "saved", id: effectiveRecord.workspaceId }));
      return;
    }
    bootPrefSub?.dispose();
    bootPrefSub = undefined;
    const page = new WorkspacePage({
      root,
      styleNonce,
      name: effectiveRecord.name,
      win,
      inventory,
      preferences,
      historyRows: bootHistoryRows ?? readScrollbackRows(),
      record: effectiveRecord,
      workspaceAPI,
      initialWorkspaces: allWorkspaces,
      saveQueues: sharedQueues,
      onNavigateURL: updateLocation,
    });
    activePage = page;
    const autoOpen = consumeWorkspaceAutoOpen({
      storage: safeSessionStorage(win),
      workspaceId: record.workspaceId,
      initialLoad: isInitialBoot,
      navigationType: currentNavigationType(),
      visible: win.document.visibilityState === "visible",
      timeOriginMs: typeof win.performance?.timeOrigin === "number" ? win.performance.timeOrigin : 0,
      nowMs: Date.now(),
    });
    if (autoOpen !== undefined) {
      await page.open(arrangement, { allowAdopt: false });
      return;
    }
    page.landing(arrangement, snapshot);
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    hostGeneration += 1;
    bootPrefSub?.dispose();
    bootPrefSub = undefined;
    if (activePage) {
      activePage.teardown("destroyed");
      activePage = undefined;
    }
    win.removeEventListener("hashchange", onExternalLocation);
    if (managePopState) win.removeEventListener("popstate", onExternalLocation);
    document.body.classList.remove("ws-document");
    root.classList.remove("ws-document__root");
  };

  // Bare URL hash edits and browser Back/Forward always cancel any in-flight
  // workspace transition, tear down departed panes cleanly, and render the
  // destination workspace's honest landing card (initialLoad is already false,
  // so bare hash changes and Back/Forward never auto-attach).
  const onExternalLocation = (): void => {
    if (disposed || win.location.href === lastHandledHref) return;
    lastHandledHref = win.location.href;
    if (win.location.pathname !== WORKSPACE_PATH) {
      dispose();
      win.location.reload();
      return;
    }
    void loadCurrentLocation();
  };
  win.addEventListener("hashchange", onExternalLocation);
  if (managePopState) win.addEventListener("popstate", onExternalLocation);

  const handle: WorkspaceBootHandle = Object.freeze({
    syncLocation: onExternalLocation,
    dispose,
  });

  const promoted = pendingPromoted;
  pendingPromoted = undefined;
  if (promoted) {
    const verdict = parseWorkspaceLocation(win.location);
    if (verdict.ok && verdict.kind === "scratch" && verdict.scratchId === promoted.scratchId) {
      const inventory = new WorkspaceInventory(fetchInventory, promoted.initialInventory);
      const workspaceAPI = new WorkspaceAPI();
      applyWorkspaceTheme(promoted.preferences.snapshot().preferences.theme);
      const persisted = writeScratchArrangement(safeSessionStorage(win), promoted.scratchId, promoted.tree);
      const page = new WorkspacePage({
        root,
        styleNonce,
        name: "Scratch workspace",
        scratchId: promoted.scratchId,
        win,
        inventory,
        preferences: promoted.preferences,
        snippets: promoted.snippets,
        historyRows: bootHistoryRows ?? readScrollbackRows(),
        workspaceAPI,
        initialWorkspaces: promoted.initialWorkspaces ?? [],
        saveQueues: sharedSaveQueuesForWindow(win),
        onNavigateURL: updateLocation,
      });
      activePage = page;
      await page.openPromoted(promoted, persisted);
      return handle;
    }
  }

  await loadCurrentLocation();
  return handle;
}

// The honest phone-class state: the workspace name, the
// notice, one single-terminal link per resolved leaf (plus any device-local
// stacked tabs under that slot) with its resolution state beside it.
// Zero transports, zero xterms.
function renderPhone(
  root: HTMLElement,
  name: string,
  arrangement: WorkspaceNode | undefined,
  snapshot: InventorySnapshot,
  win: Window,
  stacksScope?: WorkspaceStacksScope,
): void {
  const stacks = arrangement !== undefined
    ? reconcileWorkspaceStacks(arrangement, readStoredWorkspaceStacks(stacksScope, win))
    : undefined;
  const resolveMember = (sel: SessionSelector, onMissing: WorkspaceLeaf["onMissing"]): Readonly<{ state: PaneState; href?: string }> => {
    const resolution = resolveLeaf(snapshot, sel);
    const linkable = resolution.kind === "resolved" && resolution.session.unified !== undefined
      && (resolution.session.unified.state === "open" || resolution.session.unified.state === "adoptable");
    const state: PaneState = linkable
      ? Object.freeze({ kind: "not_opened" })
      : resolutionPaneState(resolution, Object.freeze({ kind: "leaf", session: sel, onMissing }));
    return Object.freeze({
      state,
      ...(linkable ? { href: unifiedTerminalURL(win.location.href, resolution.session.handles.control, resolution.session) } : {}),
    });
  };
  const entries: PhoneLeafEntry[] = arrangement === undefined ? [] : leafEntries(arrangement).map((entry) => {
    const primary = resolveMember(entry.leaf.session, entry.leaf.onMissing);
    const extras: PhoneStackedMember[] = [];
    if (stacks) {
      for (const member of slotMembers(stacks, entry.key)) {
        if (sameSession(member, entry.leaf.session)) continue;
        const resolved = resolveMember(member, entry.leaf.onMissing);
        extras.push(Object.freeze({
          session: member,
          state: resolved.state,
          ...(resolved.href !== undefined ? { href: resolved.href } : {}),
        }));
      }
    }
    return Object.freeze({
      leaf: entry.leaf,
      state: primary.state,
      ...(primary.href !== undefined ? { href: primary.href } : {}),
      ...(extras.length > 0 ? { stackedMembers: Object.freeze(extras) } : {}),
    });
  });
  renderWorkspacePhoneState(root, name, entries);
}

// --- The desktop workspace page.

type PaneRuntime = {
  readonly cell: WorkspaceCell;
  leaf: WorkspaceLeaf;
  activeSession: SessionSelector;
  controller?: UnifiedPaneController;
  identity?: ResolvedPaneIdentity;
  committedIncarnation?: string;
  columns: number;
  rows: number;
  live: boolean;
  controlMode?: "control" | "observe";
  adoptAttempts: number;
  recoverAttempts?: number;
  lastClose?: string;
  transportGeneration: number;
  projectionDetail?: UnifiedInventoryDetail;
  initialClaimIntent?: boolean;
  pendingTypingDropped?: boolean;
  sleepTarget?: SessionPreviewTarget;
  wakeExpectedIncarnation?: string;
  wakeToken?: number;
  mountToken?: number;
};

type PooledPaneOrigin = "undo" | "workspace" | "tab";

type PooledPaneEntry = {
  readonly poolKey: string;
  readonly origin: PooledPaneOrigin;
  workspaceId?: string;
  readonly pane: PaneRuntime;
  readonly detachedHost?: HTMLDivElement;
  lastUsedAt: number;
  warm: boolean;
  warmTimer?: number;
};

type LayoutUndoEntry = Readonly<{
  liveTree: WorkspaceNode;
  durableTree: WorkspaceNode;
  stacks?: StoredWorkspaceStacksMap;
  promotion?: Readonly<{ oldSlotKey: string; newSlotKey: string }>;
}>;

type SavedWorkspaceViewState = {
  readonly revision: number;
  readonly workingTree: WorkspaceNode;
  readonly designated?: string;
  readonly undoStack: readonly LayoutUndoEntry[];
};

const WORKSPACE_POOL_MAX_WORKSPACES = 6;
const WORKSPACE_POOL_MAX_PANES = PANE_CAP * WORKSPACE_POOL_MAX_WORKSPACES;
const WORKSPACE_WARM_MAX_PANES = 12;
const WORKSPACE_WARM_IDLE_MS = 300_000;
const DEFAULT_HANDLE_TTL_MS = 120_000;
const CACHED_HANDLE_REUSE_CAP_MS = 60_000;
const SVG_NS = "http://www.w3.org/2000/svg";

function buildEditPencilSvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "ws-workspace-edit__icon");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "13");
  svg.setAttribute("height", "13");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", "M11.3 2.3a1.5 1.5 0 0 1 2.1 2.1L5.6 12.2 2.5 13l.8-3.1 8-7.6Z");
  svg.append(path);
  return svg;
}

const PRESENTATION_REFRESH_MS = 30_000;

export type WorkspacePageOptions = Readonly<{
  root: HTMLElement;
  styleNonce: string;
  name: string;
  scratchId?: string;
  win: Window;
  inventory: WorkspaceInventory;
  historyRows: HistoryChoice;
  record?: WorkspaceRecord;
  workspaceAPI?: WorkspaceAPI;
  preferences?: OperatorPreferencesService;
  snippets?: SnippetService;
  initialWorkspaces?: readonly WorkspaceRecord[];
  saveQueues?: Map<string, WorkspaceSaveQueue>;
  onNavigateURL?: (url: string, mode: "push" | "replace") => void;
  warmMaxPanes?: number;
  warmIdleMs?: number;
}>;

const ADOPT_MAX_ATTEMPTS = 6;
const ADOPT_BASE_DELAY_MS = 250;
const ADOPT_MAX_DELAY_MS = 4_000;
const RECOVER_MAX_ATTEMPTS = 4;
const RECOVER_BASE_DELAY_MS = 1_000;
const RECOVER_MAX_DELAY_MS = 4_000;
const MAX_CONCURRENT_ATTACHES = 3;
const RESUME_WAVE_SIZE = 2;
const RESUME_WAVE_BASE_MS = 70;
const RESUME_WAVE_JITTER_MS = 60;

export class WorkspacePage {
  private readonly root: HTMLElement;
  private readonly win: Window;
  private readonly inventory: WorkspaceInventory;
  private view?: WorkspaceLayoutView;
  private readonly panes = new Map<string, PaneRuntime>();
  /** Device-local stacked tabs per anchor SlotKey (never persisted to server workspaces.json). */
  private stacks: WorkspaceStacksState = new Map();
  // Unified session-identity pool for hidden detached panes:
  // - origin "undo": bounded Undo/Revert/Edit tombstones (active + undo <= PANE_CAP, sockets stay live)
  // - origin "workspace": two-tier Warm -> Cool pool for visited saved desktop workspaces:
  //   healthy live control panes stay Warm (detached DOM, setPresented(false), live WebSocket)
  //   up to warmMaxPanes / warmIdleMs for 0 ms instant switch + typing, then demote cleanly to
  //   Cool (suspended, releasing leases while keeping rendered xterm buffer + scroll anchor +
  //   resumePoint for 0 ms visual flip + persea-resume. delta catch-up).
  private readonly parkedPanes = new Map<string, PooledPaneEntry>();
  private readonly workspaceViewStates = new Map<string, SavedWorkspaceViewState>();
  private readonly warmMaxPanes: number;
  private readonly warmIdleMs: number;
  private poolSequence = 0;
  private paneMountSeq = 0;
  // Preserves leaf-level aliasHint/role across combine -> split-out within the
  // current page session so dragging a labelled pane into a stack and splitting
  // it back out keeps its label without leaking it onto promoted siblings.
  private readonly stackedLeafMeta = new Map<string, Readonly<{ aliasHint?: string; role?: string }>>();
  // One live working tree: direct docking, switcher splits, divider drags, and
  // editor controls all operate on this single tree instead of diverging from
  // a hidden draft copy.
  private workingTree?: WorkspaceNode;
  private editSession?: {
    readonly workspaceId: string;
    readonly entryDurable: WorkspaceSnapshot;
    readonly entryLive: WorkspaceNode;
    readonly entryDeviceWeights: ReadonlyMap<string, readonly number[]>;
    entryStacks?: StoredWorkspaceStacksMap;
    sessionMutated: boolean;
    revertedInSession: boolean;
    savedInSession: boolean;
    clearedDeviceWeights: boolean;
    committedName: string;
    committedDescription: string;
    committedTags: readonly string[];
    nameError?: string;
    descriptionError?: string;
    tagsError?: string;
    readonly aliasErrors: Map<string, string>;
    preAliasTree?: WorkspaceNode;
  };
  private readonly saveQueues: Map<string, WorkspaceSaveQueue>;
  /** Run on every change of a save queue, until they return true. */
  private readonly saveWaiters = new Set<() => boolean>();
  private inflightWorkspaceList?: ReturnType<WorkspaceAPI["list"]>;
  private panePickerFrame?: number;
  private readonly resumeTimers = new Set<number>();
  private readonly recoverTimers = new Set<number>();
  private readonly wakingKeys = new Set<string>();
  private nextWakeToken = 0;
  private readonly sleepPreviewAborts = new Map<string, AbortController>();
  private readonly sleepPreviewFetchedAt = new Map<string, number>();
  private readonly sleepPreviewQueue: Array<{ key: string; pane: PaneRuntime; force: boolean; navGen: number }> = [];
  private sleepPreviewTimer?: number;
  private sleepPreviewInFlight = 0;
  private unsubscribePreviewCache?: () => void;
  private unsubscribeLateFonts?: () => void;
  private readonly textCommitTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private headerSavedFadeTimer?: ReturnType<typeof setTimeout>;
  private headerSavedVisibleForId?: string;
  private headerNoticeFadeTimer?: ReturnType<typeof setTimeout>;
  private readonly undoStack: LayoutUndoEntry[] = [];
  // The designated pane: the only leaf whose COMMIT may claim focus (and only
  // when the page's own pointer rule would have claimed it). Initially the
  // first leaf in reading order; follows the operator's own focus moves.
  private designated?: string;
  private opened = false;
  private torndown = false;
  private suspendedAt?: number;
  private lastSuspendedAt?: number;
  // ONE snippets/clips service for the whole workspace document (clipboard): six
  // panes subscribe to it and share its single poll loop, and each pane's own
  // controller is what routes a snippet action to that pane's terminal.
  // Construction is inert — nothing is read until a pane opens a list.
  private readonly snippets: SnippetService;
  private record?: WorkspaceRecord;
  private scratchId?: string;
  private workspaceName: string;
  private workspacesList: readonly WorkspaceRecord[];
  // Committed layout generation (invalidates departed pane adoptions/attaches)
  // vs pending workspace-switch request generation (allows a failed or
  // superseded switch attempt to abort without stranding in-flight adoptions).
  private navigationGeneration = 0;
  private switchRequestGeneration = 0;
  private switcherOpen = false;
  private switcherKeyboardActiveId?: string;
  private switcherTrigger?: HTMLButtonElement;
  private switcherOverflowBadge?: HTMLElement;
  private switcherMenu?: HTMLElement;
  private switcherSearch?: HTMLInputElement;
  private switcherList?: HTMLElement;
  private switcherStatus?: HTMLElement;
  private switcherResetOrderBtn?: HTMLButtonElement;
  private headerEl?: HTMLElement;
  private layoutHostEl?: HTMLElement;
  private dashboardButton?: HTMLAnchorElement;
  private dashboardOverlay?: WorkspaceDashboardOverlay;
  private srHeading?: HTMLElement;
  private workspaceStrip?: HTMLElement;
  private readonly workspaceTabNodes = new Map<string, HTMLAnchorElement>();
  private scratchTabNode?: HTMLElement;
  private customWorkspaceOrder: readonly string[] = [];
  private headerResizeObserver?: ResizeObserver;
  private stripOverflowFrame?: number;
  private pickerOverlayOpen = false;
  private draft?: WorkspaceNode;
  private draftName?: string;
  private draftDescription?: string;
  private draftTags?: string;
  private selectedDraftKey?: string;
  private readonly pendingAliases = new Map<string, string>();
  private editing = false;
  private savingAs = false;
  private saveAsName?: string;
  private saving = false;
  private panePicker?: HTMLElement;
  private headerNotice?: HTMLElement;
  private headerSaveState?: HTMLElement;
  private saveAsButton?: HTMLButtonElement;
  private saveSwitchButton?: HTMLButtonElement;
  private undoLayoutButton?: HTMLButtonElement;
  private zoomButton?: HTMLButtonElement;
  private editButton?: HTMLButtonElement;
  private editor?: HTMLElement;
  private editorDiagramHost?: HTMLElement;
  private editorStatus?: HTMLElement;
  private editorSaveStateEl?: HTMLElement;
  private editorAlertHost?: HTMLElement;
  private editorAlertKey = "";
  private headerSaveStateKey = "";
  private editorDoneBtn?: HTMLButtonElement;
  private editorNameErrorEl?: HTMLElement;
  private editorDescErrorEl?: HTMLElement;
  private editorTagsErrorEl?: HTMLElement;
  private editorRevertBtn?: HTMLButtonElement;
  private presentationGeneration = 0;
  private presentationTimer?: number;
  private presentationHooksInstalled = false;
  private readonly preferences: OperatorPreferencesService;
  private speechToText?: import("./capabilities").SpeechCapability;
  private filePreviewUrl?: string;
  private fileBrowserRealms: readonly string[] = Object.freeze([]);
  private reviewRealms: readonly string[] = Object.freeze([]);
  private noteRealms: readonly string[] = Object.freeze([]);
  private notesRoot?: string;
  private noteImageMaxBytes = 0;
  private fileDrawer?: FilePreviewDrawer;
  private filesButton?: HTMLButtonElement;
  private notesDrawer?: NotesDrawer;
  private noteImageLightbox?: NoteImageLightbox;
  private localActivationSeq = 0;
  private lastLocalActivation?: Readonly<{ seq: number; fileToken?: number; noteToken?: number }>;
  private notesButton?: HTMLButtonElement;
  private quickShellDrawer?: QuickShellDrawer;
  /**
   * Where the operator worked last, and so where Insert puts an agent reference.
   * The header menu and the Dashboard take the focus before they ask.
   */
  private insertSurface: "workspace" | "quick_shell" = "workspace";
  /** The note or file the operator works in, which comes before the Composer of `insertSurface`. */
  private readonly insertEditors = new InsertEditors(() => this.syncOpenAgentLists());
  private quickShellButton?: HTMLButtonElement;
  private quickShellDot?: HTMLSpanElement;
  private quickShellCount?: HTMLSpanElement;
  private quickShellTargets: readonly EphemeralTarget[] = Object.freeze([]);
  private quickShellProbed = false;
  private quickShellFocusedBeforeChord = false;
  private usageGauge?: UsageGaugeWidget;
  private usagePopoverEl?: HTMLElement;
  private usagePopoverToggleHandler?: () => void;
  private agentsButton?: HTMLButtonElement;
  private nextAttentionButton?: HTMLButtonElement;
  private agentsMenu?: AgentsMenu;
  private agentPreviewTarget?: AgentsMenuPreviewTarget;
  private readonly agentTracker = new AgentActivityTracker();
  private lastAttentionJump?: AttentionJump;
  private workspaceBaseTitle = "Persea Terminal";
  private workspaceAttentionCount = 0;
  private preferenceSub?: OperatorPreferenceSubscription;
  private stopWatchingPreferences?: () => void;
  private disposeTap?: () => void;
  private shortcutActive = false;
  private readonly onWindowKeyDown = (event: KeyboardEvent): void => this.handleCaptureKeyDown(event);
  private readonly onWindowKeyUp = (event: KeyboardEvent): void => this.handleCaptureKeyUp(event);
  private readonly onDocumentPointerDown = (event: PointerEvent): void => this.handleOutsidePointerDown(event);
  private readonly onDocumentEscapeKeyDown = (event: KeyboardEvent): void => this.handleSwitcherEscapeKeyDown(event);
  private readonly onRootFocusIn = (event: FocusEvent): void => this.onFocusIn(event);
  private readonly onWindowPageHide = (event: PageTransitionEvent): void => {
    this.flushPendingWorkBeforeUnload();
    this.persistPendingRecoveriesToSession();
    this.cancelAllSleepPreviews();
    if (event.persisted) {
      this.suspend();
      return;
    }
    if (this.opened && !this.torndown && !this.isScratch() && this.record) {
      writeWorkspaceReloadMarker(safeSessionStorage(this.win), this.record.workspaceId);
    }
    this.teardown("page_hidden");
  };
  private readonly onWindowPageShow = (event: PageTransitionEvent): void => {
    if (event.persisted) this.resume();
  };
  private readonly onWindowOnline = (): void => {
    if (this.torndown) return;
    for (const queue of this.saveQueues.values()) queue.onOnline();
  };
  private readonly onWindowFocus = (): void => {
    if (this.torndown || !this.designated) return;
    const pane = this.panes.get(this.designated);
    if (pane && pane.cell.state().kind !== "sleeping") {
      this.markPaneViewedForAgents(pane);
    }
    this.syncAgentAttentionAndBadges();
  };
  private readonly onVisibilityChange = (): void => {
    if (this.torndown) return;
    const hidden = this.win.document.visibilityState === "hidden";
    if (hidden) {
      this.flushPendingWorkBeforeUnload();
      this.persistPendingRecoveriesToSession();
      for (const queue of this.saveQueues.values()) queue.setPageHidden(true);
      return;
    }
    clearPendingWorkspaceRecovery(safeSessionStorage(this.win));
    for (const queue of this.saveQueues.values()) queue.setPageHidden(false);
    this.pruneExpiredWarmPanes();
    void this.refreshPresentation();
    void this.refreshOpenWorkspaceFromServer();
  };

  constructor(private readonly options: WorkspacePageOptions) {
    this.root = options.root;
    this.win = options.win;
    this.inventory = options.inventory;
    this.saveQueues = options.saveQueues ?? new Map<string, WorkspaceSaveQueue>();
    this.warmMaxPanes = Math.max(0, options.warmMaxPanes ?? WORKSPACE_WARM_MAX_PANES);
    this.warmIdleMs = Math.max(0, options.warmIdleMs ?? WORKSPACE_WARM_IDLE_MS);
    this.scratchId = options.scratchId;
    this.workspaceName = options.name;
    this.workspacesList = [...(options.initialWorkspaces ?? (options.record ? [options.record] : []))].sort(compareWorkspaceRecords);
    this.customWorkspaceOrder = readWorkspaceOrder(safeLocalStorage(options.win));
    this.snippets = options.snippets ?? new SnippetService({
      origin: deviceOrigin(options.win),
      ...(typeof navigator !== "undefined" && navigator.clipboard ? { clipboard: navigator.clipboard } : {}),
    });
    this.record = options.record;
    // Reattach any save queues that survived a same-document route transition
    // (e.g. Browser Back/Forward) so in-flight and queued edits keep updating
    // live workspace metadata without duplicating or losing writes.
    for (const [workspaceId, queue] of Array.from(this.saveQueues.entries())) {
      if (queue.isIdle()) {
        queue.dispose();
        this.saveQueues.delete(workspaceId);
        continue;
      }
      this.bindSaveQueueCallbacks(workspaceId, queue);
      const ackRec = queue.acknowledged;
      this.upsertWorkspaceRecord(ackRec);
      if (this.record?.workspaceId === workspaceId) {
        this.record = ackRec;
        this.workspaceName = ackRec.name;
      }
    }
    // The service itself probes localStorage defensively. Accessing the getter
    // here would let a browser privacy refusal abort the whole workspace before
    // the server/default fallback can render.
    this.preferences = options.preferences ?? new OperatorPreferencesService();
    syncAgentCommands(this.preferences);
    this.preferenceSub = this.preferences.subscribe((snap) => {
      applyWorkspaceTheme(snap.preferences.theme);
      this.syncSleepPresentation();
      this.dashboardOverlay?.syncContext();
    });
    // Preferences saved in another tab (the dashboard's Appearance card)
    // reach every pane of this workspace without a reload.
    this.stopWatchingPreferences = this.preferences.watchExternalChanges({ refetchOnForeground: true });
    this.disposeTap = installTapFeedback(document);
    const caps = readDocumentCapabilities(options.win.document);
    this.speechToText = caps.speechToText;
    this.filePreviewUrl = caps.filePreviewUrl;
    this.fileBrowserRealms = caps.fileBrowserRealms;
    this.reviewRealms = caps.reviewRealms;
    this.noteRealms = caps.noteRealms;
    this.notesRoot = caps.notesRoot;
    this.noteImageMaxBytes = caps.noteImageMaxBytes;
  }

  private isScratch(): boolean {
    return this.scratchId !== undefined && this.record === undefined;
  }

  private currentFontScopeContext(): string {
    if (this.record) return workspaceFontContext(this.record.workspaceId);
    if (this.scratchId) return scratchFontContext(this.scratchId);
    return ephemeralFontContext(this.workspaceName);
  }

  private persistScratchIfActive(tree?: WorkspaceNode): boolean {
    if (!this.isScratch() || !this.scratchId) return true;
    const current = tree ?? this.workingTree ?? this.view?.tree();
    if (!current) return true;
    const ok = writeScratchArrangement(safeSessionStorage(this.win), this.scratchId, current);
    if (!ok) {
      this.setHeaderNotice("Temporary layout could not be saved in this tab; use Save as workspace to keep it.");
    }
    return ok;
  }

  private setSavingInteractionLock(locked: boolean): void {
    if (!this.view) return;
    if (locked) {
      this.view.setDividersInteractive(false);
      this.view.setDockingEnabled(false);
    } else {
      const coarse = this.win.matchMedia?.("(pointer: coarse)").matches === true;
      this.view.setDividersInteractive(this.editing || !coarse);
      this.view.setDockingEnabled(!coarse);
    }
  }

  private chromeOwnsFocus(): boolean {
    if (this.editing || this.savingAs || this.switcherOpen || this.agentsMenu?.isOpen()) return true;
    if (this.fileDrawer?.containsFocus()) return true;
    if (this.notesDrawer?.containsFocus()) return true;
    if (this.quickShellDrawer?.containsFocus()) return true;
    const active = this.win.document.activeElement;
    if (!(active instanceof HTMLElement)) return false;
    return Boolean(
      this.editor?.contains(active)
      || this.switcherMenu?.contains(active)
      || active.closest(".ws-workspace-header"),
    );
  }

  private suggestScratchWorkspaceName(tree: WorkspaceNode, snapshot = this.inventory.latest()): string {
    const entries = leafEntries(tree);
    const labels = entries.map((entry) => entry.leaf.aliasHint ?? globalAliasForSelector(snapshot, entry.leaf.session) ?? entry.leaf.session.name);
    const head = labels.slice(0, 2).join(" + ");
    const raw = labels.length > 2 ? `${head} (+${labels.length - 2})` : head;
    const cleaned = raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").replace(/\s+/g, " ").trim();
    const bounded = [...cleaned].slice(0, WORKSPACE_NAME_MAX_LENGTH).join("").trim();
    return boundedWorkspaceName(bounded) ?? "Workspace";
  }

  // The landing card (B3): the arrangement's leaves with their resolution
  // states and one primary action. Nothing attaches, adopts, mints, or
  // upgrades until a TRUSTED tap on that action.
  landing(arrangement: WorkspaceNode | undefined, snapshot: InventorySnapshot): void {
    const name = this.workspaceName;
    const durable = this.record !== undefined;
    const panel = element("section", "ws-landing");
    panel.setAttribute("aria-label", `Workspace ${name}`);
    panel.dataset.wsLanding = arrangement === undefined ? "pick" : "resume";

    const head = element("div", "ws-landing__head");
    const titles = element("div", "ws-landing__titles");
    titles.append(element("p", "ws-landing__eyebrow", "Workspace"), element("h1", "ws-landing__title", name));
    head.append(titles);

    const selected = new Map<string, SessionSelector>();
    if (arrangement !== undefined) {
      for (const entry of leafEntries(arrangement)) selected.set(entry.key, entry.leaf.session);
      const diagramHost = element("div", "ws-landing__diagram");
      diagramHost.append(renderWorkspaceDiagram(arrangement, {
        showLabels: false,
        availabilityFor: (leafNode) => {
          const res = resolveLeaf(snapshot, leafNode.session);
          if (res.kind !== "resolved") return "missing";
          const st = res.session.unified?.state;
          return st === "open" || st === "adoptable" ? "ready" : "blocked";
        },
      }));
      head.append(diagramHost);
    }
    panel.append(head);

    const list = element("ul", "ws-landing__sessions");
    const status = element("p", "ws-landing__status");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    const open = element("button", "ws-landing__open");
    open.type = "button";
    const renderOpen = () => {
      const count = selected.size;
      open.textContent = count === 0 ? "Open workspace" : `Open workspace (${count} ${count === 1 ? "pane" : "panes"})`;
      open.disabled = count === 0;
    };

    if (durable && arrangement !== undefined) {
      // Focused durable landing card: resolve each saved leaf once in durable
      // tree order. Never dump unrelated host sessions as disabled noise.
      const entries = leafEntries(arrangement);
      let readyCount = 0;
      let missingCount = 0;
      let blockedCount = 0;
      const items: HTMLElement[] = [];
      for (const entry of entries) {
        const resolution = resolveLeaf(snapshot, entry.leaf.session);
        if (resolution.kind === "resolved") {
          const session = resolution.session;
          const openable = session.unified !== undefined && (session.unified.state === "open" || session.unified.state === "adoptable");
          if (openable) readyCount += 1;
          else blockedCount += 1;
          const item = element("li", "ws-landing__session");
          item.dataset.wsSession = session.name;
          const label = element("label", "ws-landing__session-label");
          const box = element("input", "ws-landing__session-box");
          box.type = "checkbox";
          box.checked = true;
          box.disabled = true;
          const alias = entry.leaf.aliasHint ?? globalAliasForSession(session);
          label.append(box, element("span", "ws-landing__session-name", alias ?? session.name));
          if (alias && alias !== session.name) label.append(element("span", "ws-landing__session-tmux", session.name));
          label.append(element("span", "ws-landing__session-scope", `${session.realm} · ${session.server}`));
          const stateText = session.unified === undefined
            ? "unified terminal unavailable"
            : session.unified.state === "open"
              ? "ready to open"
              : session.unified.state === "adoptable"
                ? "can be enabled"
                : unifiedBlockedMessage(session.unified.state);
          const badge = element("span", "ws-landing__session-state", stateText);
          badge.dataset.wsTone = openable ? "ready" : "warn";
          label.append(badge);
          item.append(label);
          items.push(item);
        } else {
          if (resolution.kind === "missing") missingCount += 1;
          else blockedCount += 1;
          const item = element("li", "ws-landing__session ws-landing__session--unresolved");
          item.dataset.wsSession = entry.leaf.session.name;
          const copy = paneStateCopy(resolutionPaneState(resolution, entry.leaf));
          item.append(
            element("span", "ws-landing__session-name", entry.leaf.aliasHint ?? entry.leaf.session.name),
            element("span", "ws-landing__session-scope", `${entry.leaf.session.realm} · ${entry.leaf.session.server}`),
          );
          const badge = element("span", "ws-landing__session-state", copy.badge);
          badge.dataset.wsTone = "warn";
          item.append(badge);
          items.push(item);
        }
      }
      const parts = [`${entries.length} ${entries.length === 1 ? "pane" : "panes"}`, `${readyCount} ready to open`];
      if (missingCount > 0) parts.push(`${missingCount} missing`);
      if (blockedCount > 0) parts.push(`${blockedCount} unavailable`);
      panel.append(element("p", "ws-landing__notice", `${parts.join(" · ")}. Nothing attaches until you open the workspace.`));
      list.replaceChildren(...items);
      const dashboard = element("a", "ws-landing__dashboard", "Dashboard");
      dashboard.href = "/";
      const actions = element("div", "ws-landing__actions");
      actions.append(open, dashboard);
      panel.append(list, status, actions);
    } else {
      panel.append(element("p", "ws-landing__notice", arrangement === undefined
        ? `Pick up to ${PANE_CAP} sessions to open side by side. Nothing attaches until you open the workspace.`
        : "This workspace is not attached. Open it to attach its panes; nothing attaches until you do."));
      const sessions = snapshot.inventory.realms.flatMap((realm) => realm.servers.flatMap((server) => server.sessions));
      const filter = element("input", "ws-landing__filter");
      filter.type = "search";
      filter.placeholder = "Filter sessions";
      filter.setAttribute("aria-label", "Filter sessions");
      const renderList = () => {
        const query = filter.value;
        list.replaceChildren(...filterSessionList(sessions, query).map((session) => {
          const selector: SessionSelector = Object.freeze({ realm: session.realm, server: session.server, name: session.name });
          const key = sessionKey(selector);
          const item = element("li", "ws-landing__session");
          item.dataset.wsSession = session.name;
          const label = element("label", "ws-landing__session-label");
          const box = element("input", "ws-landing__session-box");
          box.type = "checkbox";
          box.checked = selected.has(key);
          const openable = session.unified !== undefined && (session.unified.state === "open" || session.unified.state === "adoptable");
          const duplicate = [...selected.values()].some((other) => sameSession(other, selector));
          box.disabled = !openable && !duplicate;
          box.addEventListener("change", () => {
            if (box.checked) {
              if (selected.size >= PANE_CAP) {
                box.checked = false;
                status.textContent = `A workspace opens at most ${PANE_CAP} panes.`;
                return;
              }
              selected.set(key, selector);
            } else {
              selected.delete(key);
            }
            status.textContent = "";
            renderOpen();
          });
          const alias = globalAliasForSession(session);
          label.append(box, element("span", "ws-landing__session-name", alias ?? session.name));
          if (alias && alias !== session.name) label.append(element("span", "ws-landing__session-tmux", session.name));
          label.append(element("span", "ws-landing__session-scope", `${session.realm} · ${session.server}`));
          const stateText = session.unified === undefined
            ? "unified terminal unavailable"
            : session.unified.state === "open"
              ? "ready to open"
              : session.unified.state === "adoptable"
                ? "can be enabled"
                : unifiedBlockedMessage(session.unified.state);
          const badge = element("span", "ws-landing__session-state", stateText);
          badge.dataset.wsTone = openable ? "ready" : "warn";
          label.append(badge);
          item.append(label);
          return item;
        }));
        if (arrangement !== undefined) {
          for (const entry of leafEntries(arrangement)) {
            const resolution = resolveLeaf(snapshot, entry.leaf.session);
            if (resolution.kind === "resolved") continue;
            const item = element("li", "ws-landing__session ws-landing__session--unresolved");
            item.dataset.wsSession = entry.leaf.session.name;
            const copy = paneStateCopy(resolutionPaneState(resolution, entry.leaf));
            item.append(element("span", "ws-landing__session-name", entry.leaf.session.name), element("span", "ws-landing__session-scope", `${entry.leaf.session.realm} · ${entry.leaf.session.server}`), element("span", "ws-landing__session-state", copy.badge));
            list.append(item);
          }
        }
      };
      filter.addEventListener("input", renderList);
      renderList();
      const dashboard = element("a", "ws-landing__dashboard", "Dashboard");
      dashboard.href = "/";
      const actions = element("div", "ws-landing__actions");
      actions.append(open, dashboard);
      panel.append(filter, list, status, actions);
    }

    open.addEventListener("click", (event) => {
      // Only a trusted in-page tap on the landing card grants full open +
      // adoption authority; cold or scripted documents never attach by themselves.
      if (!event.isTrusted || open.disabled) return;
      const selectors = [...selected.values()];
      if (selectors.length === 0) return;
      const tree = durable && arrangement !== undefined
        ? arrangement
        : arrangement !== undefined && sameLeafSet(arrangement, selectors) ? arrangement : autoArrange(selectors);
      const verdict = validateWorkspaceTree(tree);
      if (!verdict.ok) {
        renderWorkspaceUnavailable(this.root, workspaceRefusalNotice(verdict.refusal));
        return;
      }
      if (!durable) writeEphemeralArrangement(this.win.sessionStorage, name, tree);
      open.disabled = true;
      void this.open(tree);
    });
    renderOpen();
    this.root.replaceChildren(panel);
    if (durable && !open.disabled) open.focus({ preventScroll: true });
  }

  // Honest landing card for a reloaded or navigated #scratch=<id> workspace:
  // never auto-attaches. Offers explicit Reopen, Save as workspace, or Discard.
  landingScratch(arrangement: WorkspaceNode, snapshot: InventorySnapshot): void {
    const scratchId = this.scratchId;
    const panel = element("section", "ws-landing");
    panel.setAttribute("aria-label", "Scratch workspace");
    panel.dataset.wsLanding = "scratch";

    const head = element("div", "ws-landing__head");
    const titles = element("div", "ws-landing__titles");
    titles.append(element("p", "ws-landing__eyebrow", "Temporary workspace"), element("h1", "ws-landing__title", "Scratch workspace"));
    head.append(titles);

    const diagramHost = element("div", "ws-landing__diagram");
    diagramHost.append(renderWorkspaceDiagram(arrangement, {
      showLabels: false,
      availabilityFor: (leafNode) => {
        const res = resolveLeaf(snapshot, leafNode.session);
        if (res.kind !== "resolved") return "missing";
        const st = res.session.unified?.state;
        return st === "open" || st === "adoptable" ? "ready" : "blocked";
      },
    }));
    head.append(diagramHost);
    panel.append(head);

    const entries = leafEntries(arrangement);
    let readyCount = 0;
    let missingCount = 0;
    let blockedCount = 0;
    const list = element("ul", "ws-landing__sessions");
    for (const entry of entries) {
      const resolution = resolveLeaf(snapshot, entry.leaf.session);
      if (resolution.kind === "resolved") {
        const session = resolution.session;
        const openable = session.unified !== undefined && (session.unified.state === "open" || session.unified.state === "adoptable");
        if (openable) readyCount += 1;
        else blockedCount += 1;
        const item = element("li", "ws-landing__session");
        item.dataset.wsSession = session.name;
        const label = element("label", "ws-landing__session-label");
        const box = element("input", "ws-landing__session-box");
        box.type = "checkbox";
        box.checked = true;
        box.disabled = true;
        const alias = entry.leaf.aliasHint ?? globalAliasForSession(session);
        label.append(box, element("span", "ws-landing__session-name", alias ?? session.name));
        if (alias && alias !== session.name) label.append(element("span", "ws-landing__session-tmux", session.name));
        label.append(element("span", "ws-landing__session-scope", `${session.realm} · ${session.server}`));
        const stateText = session.unified === undefined
          ? "unified terminal unavailable"
          : session.unified.state === "open"
            ? "ready to open"
            : session.unified.state === "adoptable"
              ? "can be enabled"
              : unifiedBlockedMessage(session.unified.state);
        const badge = element("span", "ws-landing__session-state", stateText);
        badge.dataset.wsTone = openable ? "ready" : "warn";
        label.append(badge);
        item.append(label);
        list.append(item);
      } else {
        if (resolution.kind === "missing") missingCount += 1;
        else blockedCount += 1;
        const item = element("li", "ws-landing__session ws-landing__session--unresolved");
        item.dataset.wsSession = entry.leaf.session.name;
        const copy = paneStateCopy(resolutionPaneState(resolution, entry.leaf));
        item.append(
          element("span", "ws-landing__session-name", entry.leaf.aliasHint ?? entry.leaf.session.name),
          element("span", "ws-landing__session-scope", `${entry.leaf.session.realm} · ${entry.leaf.session.server}`),
        );
        const badge = element("span", "ws-landing__session-state", copy.badge);
        badge.dataset.wsTone = "warn";
        item.append(badge);
        list.append(item);
      }
    }

    const parts = [`${entries.length} ${entries.length === 1 ? "pane" : "panes"}`, `${readyCount} ready to open`];
    if (missingCount > 0) parts.push(`${missingCount} missing`);
    if (blockedCount > 0) parts.push(`${blockedCount} unavailable`);
    panel.append(element("p", "ws-landing__notice", `${parts.join(" · ")}. Lives only in this browser tab until saved. Nothing attaches until you reopen it.`));

    const status = element("p", "ws-landing__status");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");

    const actions = element("div", "ws-landing__actions");
    const reopen = element("button", "ws-landing__open", `Reopen (${entries.length} ${entries.length === 1 ? "pane" : "panes"})`);
    reopen.type = "button";
    reopen.addEventListener("click", (event) => {
      if (!event.isTrusted || reopen.disabled) return;
      const verdict = validateWorkspaceTree(arrangement);
      if (!verdict.ok) {
        renderWorkspaceUnavailable(this.root, workspaceRefusalNotice(verdict.refusal));
        return;
      }
      reopen.disabled = true;
      void this.open(arrangement);
    });
    actions.append(reopen);

    const saveForm = element("form", "ws-landing__save-form");
    saveForm.hidden = true;
    const saveInput = element("input", "ws-landing__save-input");
    saveInput.type = "text";
    saveInput.name = "workspace_name";
    saveInput.maxLength = WORKSPACE_NAME_MAX_LENGTH;
    saveInput.autocomplete = "off";
    saveInput.placeholder = "Workspace name";
    saveInput.setAttribute("aria-label", "Workspace name");
    saveInput.value = this.suggestScratchWorkspaceName(arrangement, snapshot);
    const saveSubmit = element("button", "ws-landing__save-submit", "Save");
    saveSubmit.type = "submit";
    const saveCancel = element("button", "ws-landing__save-cancel", "Cancel");
    saveCancel.type = "button";
    saveForm.append(saveInput, saveSubmit, saveCancel);

    if (this.options.workspaceAPI) {
      const api = this.options.workspaceAPI;
      const saveToggle = element("button", "ws-landing__save-as", "Save as workspace");
      saveToggle.type = "button";
      saveToggle.addEventListener("click", (event) => {
        if (!event.isTrusted || this.saving) return;
        saveForm.hidden = false;
        saveToggle.hidden = true;
        status.textContent = "";
        saveInput.focus({ preventScroll: true });
        saveInput.select();
      });
      saveCancel.addEventListener("click", () => {
        if (this.saving) return;
        saveForm.hidden = true;
        saveToggle.hidden = false;
        status.textContent = "";
        saveToggle.focus({ preventScroll: true });
      });
      saveForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (!event.isTrusted || this.saving || this.torndown) return;
        const trimmed = saveInput.value.trim();
        if (boundedWorkspaceName(trimmed) !== trimmed) {
          status.textContent = "Enter a valid workspace name.";
          saveInput.focus({ preventScroll: true });
          return;
        }
        this.saving = true;
        saveInput.disabled = true;
        saveSubmit.disabled = true;
        saveCancel.disabled = true;
        reopen.disabled = true;
        status.textContent = "Saving workspace…";
        try {
          const created = await api.create(trimmed, arrangement);
          if (scratchId) {
            migrateTerminalFontContext(scratchFontContext(scratchId), workspaceFontContext(created.workspaceId), {
              sourceStorage: safeSessionStorage(this.win) ?? null,
              targetStorage: safeLocalStorage(this.win) ?? null,
            });
            migrateSleepingPanePreferences({ kind: "scratch", id: scratchId }, { kind: "saved", id: created.workspaceId }, this.win);
      migrateWorkspaceStacks({ kind: "scratch", id: scratchId }, { kind: "saved", id: created.workspaceId }, this.win);
          }
          if (this.torndown) return;
          if (scratchId) writeScratchArrangement(safeSessionStorage(this.win), scratchId, undefined);
          this.scratchId = undefined;
          this.record = created;
          if (scratchId) {
            void this.quickShellDrawer?.migrateWorkspaceScope(`scratch:${scratchId}`, `ws:${created.workspaceId}`);
          } else {
            const nextScope = this.currentQuickShellScope();
            this.quickShellDrawer?.setWorkspaceScope(nextScope);
          }
          this.workspaceName = created.name;
          this.notesDrawer?.setWorkspaceContextLabel(created.name);
          this.upsertWorkspaceRecord(created);
          this.updateWorkspaceLocation(created.name, "replace");
          this.saving = false;
          this.landing(created.tree, snapshot);
          return;
        } catch (error) {
          if (this.torndown) return;
          if (error instanceof WorkspaceAPIError && error.code === "conflict") {
            status.textContent = "That workspace name is already in use. Choose another name.";
          } else {
            const copy = workspaceAPIMessage(error, "saved");
            status.textContent = `${copy.headline}. ${copy.detail} (${copy.code})`;
          }
          saveInput.disabled = false;
          saveSubmit.disabled = false;
          saveCancel.disabled = false;
          reopen.disabled = false;
          saveInput.focus({ preventScroll: true });
        } finally {
          this.saving = false;
        }
      });
      actions.append(saveToggle);
    }

    const discard = element("button", "ws-landing__discard", "Discard");
    discard.type = "button";
    discard.addEventListener("click", (event) => {
      if (!event.isTrusted || this.saving) return;
      if (scratchId) {
        writeScratchArrangement(safeSessionStorage(this.win), scratchId, undefined);
        clearTerminalFontContext(scratchFontContext(scratchId), safeSessionStorage(this.win) ?? null);
      }
      this.win.location.assign("/");
    });
    actions.append(discard);

    const dashboard = element("a", "ws-landing__dashboard", "Dashboard");
    dashboard.href = "/";
    actions.append(dashboard);

    panel.append(list, saveForm, status, actions);
    this.root.replaceChildren(panel);
    reopen.focus({ preventScroll: true });
  }

  private mountWorkspaceShell(initialTree: WorkspaceNode): WorkspaceLayoutView {
    this.workingTree = initialTree;
    this.undoStack.length = 0;
    this.root.replaceChildren();
    this.root.classList.add("ws-document__root");
    const layoutHost = element("main", "ws-layout-host");
    this.layoutHostEl = layoutHost;
    if ((this.record || this.scratchId) && this.options.workspaceAPI) {
      const displayTitle = this.record?.name ?? "Scratch workspace";
      this.setWorkspaceDocumentTitle(`${displayTitle} · Persea Terminal`);
      const header = element("header", "ws-workspace-header");
      this.headerEl = header;
      const srHeading = element("h1", "ws-workspace-sr-heading", displayTitle);
      this.srHeading = srHeading;

      const navCluster = element("div", "ws-workspace-nav");
      const workspaceStrip = element("nav", "ws-workspace-strip");
      workspaceStrip.setAttribute("aria-label", "Workspaces");
      this.workspaceStrip = workspaceStrip;

      const switcherTrigger = element("button", "ws-workspace-switcher__trigger");
      switcherTrigger.type = "button";
      switcherTrigger.setAttribute("aria-haspopup", "dialog");
      switcherTrigger.setAttribute("aria-expanded", "false");
      switcherTrigger.setAttribute("aria-label", "Switch or reorder workspaces");
      switcherTrigger.title = "All workspaces & order (Alt+Shift+F6, then W)";
      const overflowBadge = element("span", "ws-workspace-switcher__overflow");
      overflowBadge.hidden = true;
      this.switcherOverflowBadge = overflowBadge;
      const chevron = chevronDownIcon("ws-workspace-switcher__chevron", this.win.document);
      switcherTrigger.append(overflowBadge, chevron);
      switcherTrigger.addEventListener("click", (event) => {
        if (!event.isTrusted || this.torndown) return;
        this.closeDashboardOverlay(false);
        this.setWorkspaceSwitcherOpen(!this.switcherOpen, true);
      });
      this.switcherTrigger = switcherTrigger;

      const edit = element("button", "ws-workspace-edit");
      edit.type = "button";
      edit.hidden = this.isScratch();
      edit.setAttribute("aria-expanded", "false");
      edit.setAttribute("aria-label", "Edit workspace");
      edit.title = "Edit workspace (changes save automatically)";
      edit.append(buildEditPencilSvg(), element("span", "ws-workspace-edit__label", "Edit"));
      edit.addEventListener("click", () => {
        if (this.saving) return;
        this.closeDashboardOverlay(false);
        if (this.editing) this.finishEditing("implicit");
        else this.beginEditing();
      });
      this.editButton = edit;

      const saveAs = element("button", "ws-workspace-save-as", "Save as workspace");
      saveAs.type = "button";
      saveAs.hidden = !this.isScratch();
      saveAs.setAttribute("aria-expanded", "false");
      saveAs.addEventListener("click", () => {
        if (this.saving) return;
        this.closeDashboardOverlay(false);
        if (this.savingAs) this.cancelSavingAs();
        else this.beginSavingAs();
      });
      this.saveAsButton = saveAs;

      navCluster.append(workspaceStrip, switcherTrigger, edit, saveAs);

      const picker = element("div", "ws-pane-picker");
      picker.setAttribute("role", "toolbar");
      picker.setAttribute("aria-label", "Workspace panes");
      picker.hidden = true;
      picker.addEventListener("keydown", (event) => this.handlePickerKeyDown(event));
      picker.addEventListener("focusout", (event) => {
        if (!this.pickerOverlayOpen || this.torndown) return;
        const next = event.relatedTarget;
        if (next instanceof Node && picker.contains(next)) return;
        this.pickerOverlayOpen = false;
        this.syncPanePickerVisibility();
      });
      this.panePicker = picker;

      header.addEventListener("keydown", (event) => this.handleHeaderKeyDown(event));

      const notice = element("output", "ws-workspace-notice");
      notice.setAttribute("role", "status");
      notice.setAttribute("aria-live", "polite");
      notice.hidden = true;
      this.headerNotice = notice;

      const headerSaveState = element("span", "ws-workspace-save-state");
      headerSaveState.setAttribute("role", "status");
      headerSaveState.setAttribute("aria-live", "polite");
      headerSaveState.hidden = true;
      this.headerSaveState = headerSaveState;

      const spacer = element("div", "ws-workspace-header__spacer");
      const actions = element("div", "ws-workspace-header__actions");

      const undoLayout = element("button", "ws-workspace-undo-layout", "Undo");
      undoLayout.type = "button";
      undoLayout.hidden = true;
      undoLayout.title = "Undo last layout change";
      undoLayout.addEventListener("click", () => this.undoLiveLayout());
      this.undoLayoutButton = undoLayout;

      const saveSwitch = element("button", "ws-workspace-save-switch", "Save switch");
      saveSwitch.type = "button";
      saveSwitch.hidden = true;
      saveSwitch.addEventListener("click", () => { void this.saveSwitchedPane(); });
      this.saveSwitchButton = saveSwitch;

      const zoom = element("button", "ws-workspace-zoom", "Maximize");
      zoom.type = "button";
      zoom.setAttribute("aria-pressed", "false");
      zoom.title = "Maximize active pane (Alt+Shift+F6, then Z)";
      zoom.addEventListener("click", () => this.toggleZoom(zoom));
      this.zoomButton = zoom;

      const dashboard = element("a", "ws-workspace-dashboard");
      dashboard.href = "/";
      dashboard.append(dashboardIcon("ws-header-icon", this.win.document), element("span", "ws-workspace-dashboard__label", "Dashboard"));
      dashboard.setAttribute("aria-haspopup", "dialog");
      dashboard.setAttribute("aria-expanded", "false");
      dashboard.title = "Open Dashboard overlay (Alt+Shift+F6, then D · Cmd/Ctrl-click for full page)";
      dashboard.addEventListener("click", (event) => {
        if (!event.isTrusted || this.torndown) return;
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        this.toggleDashboardOverlay();
      });
      this.dashboardButton = dashboard;

      const layoutGroup = element("div", "ws-header-group");
      layoutGroup.dataset.group = "layout";
      layoutGroup.append(undoLayout, saveSwitch, zoom);

      const toolsGroup = element("div", "ws-header-group");
      toolsGroup.dataset.group = "tools";

      const quickShellBtn = element("button", "ws-workspace-quick-shell persea-tool");
      quickShellBtn.type = "button";
      quickShellBtn.dataset.tool = "shell";
      const quickShellDot = element("span", "ws-workspace-quick-shell__dot");
      quickShellDot.setAttribute("aria-hidden", "true");
      quickShellDot.hidden = true;
      const quickShellCount = element("span", "ws-workspace-quick-shell__count");
      quickShellCount.setAttribute("aria-hidden", "true");
      quickShellCount.hidden = true;
      quickShellBtn.append(
        shellIcon("persea-tool__icon", this.win.document),
        element("span", "persea-tool__label", "Shell"),
        quickShellDot,
        quickShellCount,
      );
      quickShellBtn.setAttribute("aria-pressed", String(this.quickShellDrawer?.isOpen === true));
      quickShellBtn.setAttribute("aria-label", "Open quick shell");
      quickShellBtn.title = "Open ephemeral quick shell (Alt+Shift+F6, then T)";
      quickShellBtn.hidden = this.quickShellTargets.length === 0;
      quickShellBtn.addEventListener("click", () => {
        this.closeDashboardOverlay(false);
        void this.toggleQuickShell();
      });
      this.quickShellButton = quickShellBtn;
      this.quickShellDot = quickShellDot;
      this.quickShellCount = quickShellCount;
      toolsGroup.append(quickShellBtn);

      if (this.noteRealms.length > 0) {
        const notesBtn = element("button", "ws-workspace-notes persea-tool");
        notesBtn.type = "button";
        notesBtn.dataset.tool = "notes";
        notesBtn.append(notesIcon("persea-tool__icon", this.win.document), element("span", "persea-tool__label", "Notes"));
        notesBtn.setAttribute("aria-pressed", String(this.notesDrawer?.isOpen === true));
        notesBtn.title = "Open Notes drawer (Alt+Shift+F6, then N)";
        notesBtn.addEventListener("click", () => {
          this.closeDashboardOverlay(false);
          this.toggleNotesDrawer();
        });
        this.notesButton = notesBtn;
        toolsGroup.append(notesBtn);
      }
      if (this.fileBrowserRealms.length > 0) {
        const filesBtn = element("button", "ws-workspace-files persea-tool");
        filesBtn.type = "button";
        filesBtn.dataset.tool = "files";
        filesBtn.append(filesTreeIcon("persea-tool__icon", this.win.document), element("span", "persea-tool__label", "Files"));
        filesBtn.setAttribute("aria-pressed", String(this.fileDrawer?.isOpen === true));
        filesBtn.title = "Open file browser drawer (Alt+Shift+F6, then F)";
        filesBtn.addEventListener("click", () => {
          this.closeDashboardOverlay(false);
          this.toggleFileDrawer();
        });
        this.filesButton = filesBtn;
        toolsGroup.append(filesBtn);
      }

      const agentsBtn = element("button", "ws-workspace-agents persea-tool");
      agentsBtn.type = "button";
      agentsBtn.dataset.tool = "agents";
      agentsBtn.hidden = true;
      const agentsDot = element("span", "persea-tool__dot");
      agentsDot.setAttribute("aria-hidden", "true");
      const agentsCount = element("span", "persea-tool__count");
      agentsCount.setAttribute("aria-hidden", "true");
      agentsCount.hidden = true;
      agentsBtn.append(
        agentsIcon("persea-tool__icon", this.win.document),
        element("span", "persea-tool__label", "Agents"),
        agentsCount,
        agentsDot,
        chevronDownIcon("persea-tool__caret", this.win.document),
      );
      agentsBtn.addEventListener("click", (event) => {
        if (!event.isTrusted || this.torndown) return;
        this.agentsMenu?.toggle();
      });
      this.agentsButton = agentsBtn;
      toolsGroup.append(agentsBtn);

      const nextAttnBtn = element("button", "ws-workspace-next-attn persea-tool persea-tool--next-attn");
      nextAttnBtn.type = "button";
      nextAttnBtn.dataset.tool = "next-attention";
      nextAttnBtn.hidden = true;
      nextAttnBtn.title = "Jump to next waiting agent (Alt+Shift+F6, then J)";
      nextAttnBtn.setAttribute("aria-label", "Jump to next waiting agent");
      nextAttnBtn.addEventListener("click", (event) => {
        if (!event.isTrusted || this.torndown) return;
        this.jumpToNextAttentionAgent();
      });
      this.nextAttentionButton = nextAttnBtn;
      toolsGroup.append(nextAttnBtn);

      if (this.onAgentPatchedListener) {
        this.win.removeEventListener(AGENT_PATCHED_EVENT, this.onAgentPatchedListener);
        this.onAgentPatchedListener = undefined;
      }
      this.agentsMenu?.dispose();
      const agentsMenu = new AgentsMenu({
        doc: this.win.document,
        win: this.win,
        host: "workspace",
        trigger: agentsBtn,
        getSessions: () => this.allInventorySessions(),
        quickShells: {
          agents: () => this.quickShellAgents(),
          scope: () => this.currentQuickShellScope(),
          shown: () => this.quickShellDrawer?.shownScope,
          open: (agent, keep) => { void this.openQuickShell(agent.draftScope, keep, undefined, true); },
        },
        getInventoryAgeMs: () => this.inventory.agentInventoryAgeMs(),
        getCurrentWorkspace: () => this.currentAgentGroupWorkspace(),
        getSavedWorkspaces: () => this.orderedWorkspaces(),
        getActiveDraftScope: () => {
          const pane = this.designated ? this.panes.get(this.designated) : undefined;
          return pane?.identity?.incarnationKey ?? null;
        },
        getPaneState: (scope: string) => this.paneStateForScope(scope),
        getFinishedKeys: () => this.agentTracker.finishedKeys(),
        onJumpNextAttention: () => this.jumpToNextAttentionAgent(),
        onAgentPatched: (record: AgentRegistryRecord) => {
          if (this.inventory.patchAgentRecord(record)) {
            this.syncAgentAttentionAndBadges();
            this.renderWorkspaceStrip();
            this.agentsMenu?.sync();
          }
        },
        onRefresh: () => this.refreshInventoryForAgentsMenu(),
        onOpenWorkspace: (rec, focusDraftScope) => {
          void this.switchToWorkspace(rec, { focusDraftScope });
        },
        onFocusCurrentPane: (session) => {
          this.focusSiblingByScope(session.draftScope);
        },
        onInsertRef: (text, _session, expectedScope) => (
          this.insertAgentRef(text, expectedScope, () => { this.agentsMenu?.close(false); })
        ),
        canInsertRef: () => Boolean(this.focusedInsertTarget()),
        insertDisabledTitle: () => this.insertDisabledTitle() ?? "Focus a live control pane to insert",
        getDestinationRealm: () => this.focusedPaneRealm(),
        getInsertTarget: () => this.focusedInsertTarget(),
        onActivatePastTerminal: (record: AgentRegistryRecord) => {
          this.activatePastAgentTerminal(record);
        },
        onPreviewTarget: (target) => {
          this.setAgentPreviewTarget(target);
        },
        onOpenAllAgents: (query) => {
          this.ensureDashboardOverlay()?.open({ section: "agents", ...(query ? { query } : {}) });
        },
        onOpenLineage: (handle) => {
          this.ensureDashboardOverlay()?.open({ section: "agents", view: "lineage", agent: handle });
        },
        onOpenAgentSettings: () => this.openAgentSettings(),
        onOpenChange: () => this.insertEditors.moveOn(),
        onBeforeOpen: () => {
          this.closeDashboardOverlay(false);
          this.closeUsagePopover();
          if (this.switcherOpen) this.setWorkspaceSwitcherOpen(false);
          if (this.editing) this.finishEditing("implicit");
          if (this.savingAs) this.cancelSavingAs();
          if (this.pickerOverlayOpen) {
            this.pickerOverlayOpen = false;
            this.syncPanePickerVisibility();
          }
        },
        onVisibilityChange: () => {
          this.updateWorkspaceStripOverflow();
        },
      });
      this.agentsMenu = agentsMenu;
      this.onAgentPatchedListener = (event: Event) => {
        if (this.torndown) return;
        const record = (event as CustomEvent<AgentRegistryRecord>).detail;
        if (record?.handle && this.inventory.patchAgentRecord(record)) {
          this.syncAgentAttentionAndBadges();
          this.renderWorkspaceStrip();
          this.agentsMenu?.sync();
        }
      };
      this.win.addEventListener(AGENT_PATCHED_EVENT, this.onAgentPatchedListener);

      const globalGroup = element("div", "ws-header-group");
      globalGroup.dataset.group = "global";
      if (readDocumentCapabilities(this.win.document).usageGauge) {
        if (this.usagePopoverEl && this.usagePopoverToggleHandler) {
          this.usagePopoverEl.removeEventListener("toggle", this.usagePopoverToggleHandler);
        }
        this.usageGauge?.dispose();
        const usageGauge = new UsageGaugeWidget({
          variant: "workspace",
          win: this.win,
          onLayoutChanged: () => this.updateWorkspaceStripOverflow(),
        });
        const onUsageToggle = () => {
          if (usageGauge.isOpen()) this.agentsMenu?.close(false);
        };
        usageGauge.popover.addEventListener("toggle", onUsageToggle);
        this.usagePopoverEl = usageGauge.popover;
        this.usagePopoverToggleHandler = onUsageToggle;
        this.usageGauge = usageGauge;
        globalGroup.append(usageGauge.element);
      }
      globalGroup.append(dashboard);
      actions.append(layoutGroup, toolsGroup, globalGroup);
      header.append(srHeading, navCluster, picker, notice, headerSaveState, spacer, actions, agentsMenu.element);

      if (typeof ResizeObserver !== "undefined") {
        this.headerResizeObserver = new ResizeObserver(() => {
          if (this.torndown || this.stripOverflowFrame !== undefined) return;
          this.stripOverflowFrame = this.win.requestAnimationFrame(() => {
            this.stripOverflowFrame = undefined;
            if (!this.torndown) this.updateWorkspaceStripOverflow();
          });
        });
        this.headerResizeObserver.observe(header);
      }

      const switcherMenu = element("section", "ws-workspace-switcher__menu");
      switcherMenu.setAttribute("role", "dialog");
      switcherMenu.setAttribute("aria-label", "Switch workspace");
      switcherMenu.hidden = true;
      const switcherBar = element("div", "ws-workspace-switcher__bar");
      const switcherSearch = element("input", "ws-workspace-switcher__search");
      switcherSearch.type = "search";
      switcherSearch.placeholder = "Filter workspaces";
      switcherSearch.autocomplete = "off";
      switcherSearch.setAttribute("aria-label", "Filter workspaces");
      switcherSearch.addEventListener("input", () => {
        this.switcherKeyboardActiveId = undefined;
        this.renderWorkspaceSwitcherList();
      });
      switcherSearch.addEventListener("blur", () => {
        this.switcherKeyboardActiveId = undefined;
        this.syncWorkspaceSwitcherKeyboardDom(false);
      });
      switcherSearch.addEventListener("keydown", (event) => {
        if (!event.isTrusted || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing || event.keyCode === 229) return;
        if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
          if ((event.key === "Home" || event.key === "End") && switcherSearch.value !== "" && this.switcherKeyboardActiveId === undefined) return;
          const items = this.filteredWorkspaces(switcherSearch.value);
          if (items.length === 0) return;
          event.preventDefault();
          const curIdx = this.switcherKeyboardActiveId !== undefined
            ? items.findIndex((item) => item.workspaceId === this.switcherKeyboardActiveId)
            : -1;
          let nextIdx: number;
          if (event.key === "Home") nextIdx = 0;
          else if (event.key === "End") nextIdx = items.length - 1;
          else if (event.key === "ArrowDown") nextIdx = curIdx < 0 ? 0 : (curIdx + 1) % items.length;
          else nextIdx = curIdx < 0 ? items.length - 1 : (curIdx - 1 + items.length) % items.length;
          this.switcherKeyboardActiveId = items[nextIdx]!.workspaceId;
          this.syncWorkspaceSwitcherKeyboardDom(true);
          return;
        }
        if (event.key !== "Enter" || event.repeat) return;
        const filtered = this.filteredWorkspaces(switcherSearch.value);
        if (this.switcherKeyboardActiveId !== undefined) {
          const active = filtered.find((item) => item.workspaceId === this.switcherKeyboardActiveId);
          if (active) {
            event.preventDefault();
            if (active.workspaceId === this.record?.workspaceId) this.setWorkspaceSwitcherOpen(false);
            else void this.switchToWorkspace(active);
            return;
          }
        }
        if (filtered.length !== 1) return;
        event.preventDefault();
        void this.switchToWorkspace(filtered[0]!);
      });
      const switcherRefresh = element("button", "ws-workspace-switcher__refresh", "↻");
      switcherRefresh.type = "button";
      switcherRefresh.title = "Refresh workspaces";
      switcherRefresh.setAttribute("aria-label", "Refresh workspaces");
      switcherRefresh.addEventListener("click", () => { void this.refreshWorkspaceList(); });
      switcherBar.append(switcherSearch, switcherRefresh);
      const switcherStatus = element("p", "ws-workspace-switcher__status");
      switcherStatus.setAttribute("role", "status");
      switcherStatus.setAttribute("aria-live", "polite");
      switcherStatus.hidden = true;
      this.switcherStatus = switcherStatus;
      const switcherList = element("div", "ws-workspace-switcher__list");
      const switcherFoot = element("div", "ws-workspace-switcher__foot");
      const newScratchBtn = element("button", "ws-workspace-switcher__new-scratch", "+ New scratch");
      newScratchBtn.type = "button";
      newScratchBtn.title = "Start a temporary scratch workspace from the active pane";
      newScratchBtn.addEventListener("click", (event) => {
        if (!event.isTrusted || this.torndown || this.saving) return;
        this.startNewScratch();
      });
      const resetOrderBtn = element("button", "ws-workspace-switcher__reset-order", "Reset order");
      resetOrderBtn.type = "button";
      resetOrderBtn.hidden = this.customWorkspaceOrder.length === 0;
      resetOrderBtn.title = "Restore alphabetical workspace order";
      resetOrderBtn.addEventListener("click", (event) => {
        if (!event.isTrusted || this.torndown) return;
        this.resetWorkspaceOrder();
      });
      this.switcherResetOrderBtn = resetOrderBtn;
      switcherFoot.append(newScratchBtn, resetOrderBtn);
      switcherMenu.append(switcherBar, switcherStatus, switcherList, switcherFoot);
      this.switcherMenu = switcherMenu;
      this.switcherSearch = switcherSearch;
      this.switcherList = switcherList;

      this.editor = element("section", "ws-editor");
      this.editor.hidden = true;
      this.editor.tabIndex = -1;
      this.editor.addEventListener("keydown", (event) => {
        if (this.saving || event.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape") {
          if (this.editing) {
            event.preventDefault();
            event.stopPropagation();
            this.finishEditing("escape");
            this.editButton?.focus({ preventScroll: true });
          } else if (this.savingAs) {
            event.preventDefault();
            event.stopPropagation();
            this.cancelSavingAs();
            this.saveAsButton?.focus({ preventScroll: true });
          }
          return;
        }
        if (this.editing && (event.ctrlKey || event.metaKey) && !event.altKey) {
          if (event.key === "Enter") {
            event.preventDefault();
            event.stopPropagation();
            if (this.finishEditing("done")) {
              this.editButton?.focus({ preventScroll: true });
            }
            return;
          }
          if (!event.shiftKey && (event.key === "z" || event.key === "Z")) {
            const target = event.target;
            const inTextEntry = target instanceof HTMLInputElement
              || target instanceof HTMLTextAreaElement
              || (target instanceof HTMLElement && target.isContentEditable);
            if (!inTextEntry && this.undoStack.length > 0) {
              event.preventDefault();
              event.stopPropagation();
              this.undoLiveLayout();
            }
          }
        }
      });
      this.root.append(header, switcherMenu, this.editor, layoutHost);
      this.win.document.addEventListener("pointerdown", this.onDocumentPointerDown, true);
      this.win.document.addEventListener("keydown", this.onDocumentEscapeKeyDown, true);
      this.win.addEventListener("online", this.onWindowOnline);
      this.win.addEventListener("focus", this.onWindowFocus);
    } else {
      this.root.append(layoutHost);
    }
    const view = new WorkspaceLayoutView(layoutHost, initialTree, {
      styleNonce: this.options.styleNonce,
      onAffordance: (cell, affordance) => { void this.affordance(cell, affordance); },
      onCellRetired: (cell) => this.retire(cell),
      onPaneDrop: (fromKey, toKey, zone) => this.dockPane(fromKey, toKey, zone),
      canCombineSlots: (fromKey, toKey) => this.canCombineSlots(fromKey, toKey),
      onTabSelect: (slotKey, memberKey) => this.selectSlotTab(slotKey, memberKey, true),
      onTabRemove: (slotKey, memberKey) => this.removeSlotTab(slotKey, memberKey),
      onTabReorder: (slotKey, memberKey, beforeKey) => this.reorderSlotTab(slotKey, memberKey, beforeKey),
      onTabDrop: (fromSlotKey, memberKey, toSlotKey, zone) => this.dropTabOnSlot(fromSlotKey, memberKey, toSlotKey, zone),
      canDropTab: (fromSlotKey, memberKey, toSlotKey, zone) => this.canDropTabOnSlot(fromSlotKey, memberKey, toSlotKey, zone),
      onPaneZoom: (key) => this.togglePaneZoom(key),
      onTreeChange: (next, _cause, weightChange, phase) => {
        this.handleLiveWeightChange(next, weightChange, phase);
      },
    });
    const coarse = this.win.matchMedia?.("(pointer: coarse)").matches === true;
    view.setEditing(false);
    // Unlock dividers and direct 5-zone docking on desktop fine pointers;
    // keep coarse-pointer tablets gated to Edit mode so touch scrolling stays safe.
    view.setDividersInteractive(!coarse);
    view.setDockingEnabled(!coarse);
    this.view = view;
    this.syncSleepPresentation();
    if (!this.unsubscribeLateFonts && !this.torndown) {
      this.unsubscribeLateFonts = onTerminalFontsLateLoad(() => {
        this.view?.refitSleepingCells();
      });
    }
    this.root.addEventListener("focusin", this.onRootFocusIn);
    this.win.addEventListener("keydown", this.onWindowKeyDown, { capture: true });
    this.win.addEventListener("keyup", this.onWindowKeyUp, { capture: true });
    // A page entering the back/forward cache only suspends its panes, so a
    // restored page can reattach them; a page that is really unloading tears
    // everything down.
    this.win.addEventListener("pagehide", this.onWindowPageHide);
    this.win.addEventListener("pageshow", this.onWindowPageShow);
    // Install foreground/periodic presentation refresh hooks once at shell
    // mount so an early switch or "+ New scratch" during adoption can never
    // leave the surviving workspace without inventory presentation updates.
    if (!this.presentationHooksInstalled && !this.torndown) {
      this.presentationHooksInstalled = true;
      this.win.document.addEventListener("visibilitychange", this.onVisibilityChange);
      this.presentationTimer = this.win.setInterval(() => {
        if (this.win.document.visibilityState !== "visible") {
          const prefs = readAgentPreferences(safeLocalStorage(this.win) ?? null);
          if (!shouldPollHiddenAgentNotifications(prefs, this.win)) return;
        }
        void this.refreshPresentation();
      }, PRESENTATION_REFRESH_MS);
    }
    this.ensurePreviewCacheSubscription();
    return view;
  }

  private ensurePreviewCacheSubscription(): void {
    if (this.unsubscribePreviewCache || this.torndown) return;
    this.unsubscribePreviewCache = onSessionPreviewCached((cacheKey, entry) => {
      this.applySharedPreviewCacheUpdate(cacheKey, entry.preview, entry.fetchedAt);
    });
  }

  // Opens the workspace: renders every cell in a visible resolving state at
  // once, then attaches every leaf independently and concurrently (no
  // staggering). Direct-open arrivals (reload / Dashboard click) pass
  // allowAdopt=false so unadopted sessions require an explicit per-pane click.
  // Explicitly sleeping panes skip attachment completely and hydrate from the
  // shared preview cache / bounded preview fetch instead.
  async open(tree: WorkspaceNode, options?: Readonly<{ allowAdopt?: boolean }>): Promise<void> {
    if (this.opened || this.torndown) return;
    this.opened = true;
    const allowAdopt = options?.allowAdopt ?? true;
    const initialTree = this.record
      ? applyStoredWeights(tree, readDeviceWeights(safeLocalStorage(this.win), this.record.workspaceId))
      : tree;
    const entries = leafEntries(initialTree);
    const view = this.mountWorkspaceShell(initialTree);
    this.stacks = reconcileWorkspaceStacks(initialTree, readStoredWorkspaceStacks(this.currentStacksScope(), this.win));
    const sleepingKeys = readSleepingPaneKeys(this.currentSleepScope(), this.win);
    this.designated = entries.find((entry) => !sleepingKeys.has(entry.key))?.key ?? entries[0]?.key;
    const initialTargets: Array<{ entry: LeafEntry; pane: PaneRuntime }> = [];
    const sleepingPanes: PaneRuntime[] = [];
    for (const entry of entries) {
      const cell = view.cell(entry.key);
      if (!cell) continue;
      const activeSel = slotActiveSelector(this.stacks, entry.key) ?? entry.leaf.session;
      cell.setActiveSession(activeSel);
      const pane: PaneRuntime = { cell, leaf: entry.leaf, activeSession: activeSel, columns: 0, rows: 0, live: false, adoptAttempts: 0, transportGeneration: 0 };
      this.panes.set(entry.key, pane);
      if (sleepingKeys.has(entry.key)) {
        cell.setState(Object.freeze({ kind: "sleeping", loading: true }));
        sleepingPanes.push(pane);
      } else {
        cell.setState(Object.freeze({ kind: "resolving" }));
        initialTargets.push({ entry, pane });
      }
    }
    this.persistScratchIfActive(initialTree);
    this.renderAllSlotTabs();
    this.applyFocusMarks();
    this.renderWorkspaceStrip();
    this.renderPanePicker();
    const initialCoarse = this.win.matchMedia?.("(pointer: coarse)").matches === true;
    if (!initialCoarse && this.designated && !this.chromeOwnsFocus()) {
      this.focusPane(this.designated, false);
    }
    await Promise.all([this.preferences.load(), ensureTerminalFontsLoaded()]);
    if (this.torndown) return;
    const navGen = this.navigationGeneration;
    const latest = this.inventory.latest();
    const snapshot = (latest && this.inventory.isCurrentFreshForHandles())
      ? latest
      : await this.inventory.snapshot(undefined, latest?.generation ?? -1);
    if (this.torndown || navGen !== this.navigationGeneration) return;
    this.syncQuickShellTargets(snapshot.inventory);
    this.syncAllPaneIdentities(snapshot);
    this.agentsMenu?.sync();
    this.presentationGeneration = snapshot.generation;
    const liveAttach = this.attachTargetsBounded(initialTargets, snapshot, navGen, allowAdopt);
    for (const sleeper of sleepingPanes) {
      if (this.paneIsActive(sleeper, navGen) && this.isKeySleeping(sleeper.cell.key)) {
        this.hydrateSleepingPane(sleeper, snapshot, navGen, false);
      }
    }
    await liveAttach;
    if (this.torndown || navGen !== this.navigationGeneration) return;
    this.renderWorkspaceStrip();
    this.renderPanePicker();
  }

  // Zero-reconnect promotion from a live desktop /terminal page into a
  // #scratch=<id> workspace: reparents the existing UnifiedPaneController into
  // cell A, swaps its host policy onto this workspace (so there is ONE
  // lifecycle/pagehide/inventory owner), and attaches cell B concurrently.
  async openPromoted(handoff: PromotedTerminalHandoff, persisted = true): Promise<void> {
    if (this.opened || this.torndown) return;
    this.opened = true;
    const entries = leafEntries(handoff.tree);
    const view = this.mountWorkspaceShell(handoff.tree);
    this.stacks = reconcileWorkspaceStacks(handoff.tree, readStoredWorkspaceStacks(this.currentStacksScope(), this.win));
    const snapshot = this.inventory.latest() ?? await this.inventory.snapshot(undefined, -1);
    if (this.torndown) return;
    const navGen = this.navigationGeneration;
    const newTargets: Array<{ entry: LeafEntry; pane: PaneRuntime }> = [];
    for (const entry of entries) {
      const cell = view.cell(entry.key);
      if (!cell) continue;
      if (entry.key === handoff.paneKey) {
        const liveSnap = handoff.controller.liveAttachmentSnapshot();
        const resolvedA = resolveLeaf(snapshot, entry.leaf.session);
        const detail = resolvedA.kind === "resolved" && resolvedA.session.unified?.state === "open"
          ? resolvedA.session.unified.detail
          : undefined;
        const pane: PaneRuntime = {
          cell,
          leaf: entry.leaf,
          activeSession: entry.leaf.session,
          controller: handoff.controller,
          identity: handoff.identity,
          columns: liveSnap.columns,
          rows: liveSnap.rows,
          live: liveSnap.live,
          controlMode: handoff.controller.capabilityMode() === "observe" ? "observe" : "control",
          adoptAttempts: 0,
          transportGeneration: liveSnap.transportGeneration,
          ...(detail ? { projectionDetail: detail } : {}),
        };
        this.panes.set(entry.key, pane);
        handoff.controller.reparentTo(cell.mount, true);
        handoff.controller.setHostPolicy(this.paneHostPolicy(pane), snapshot.generation);
        handoff.controller.setFontScopeContext(this.currentFontScopeContext(), { carry: true });
        handoff.controller.updateProjectionDetail(handoff.identity.incarnationKey, pane.projectionDetail);
        if (resolvedA.kind === "resolved") {
          handoff.controller.updatePanePath(handoff.identity.incarnationKey, resolvablePanePath(resolvedA.session), snapshot.readOrder);
        }
        if (pane.live) {
          pane.committedIncarnation = handoff.identity.incarnationKey;
          cell.setRetainedSurface(true);
          cell.setState(Object.freeze({
            kind: "live" as const,
            columns: pane.columns,
            rows: pane.rows,
            ...(pane.controlMode ? { mode: pane.controlMode } : {}),
            ...(pane.projectionDetail ? { detail: pane.projectionDetail } : {}),
          }));
        } else {
          cell.setState(Object.freeze({ kind: "connecting" as const, ...(pane.projectionDetail ? { detail: pane.projectionDetail } : {}) }));
        }
        continue;
      }
      const pane: PaneRuntime = { cell, leaf: entry.leaf, activeSession: entry.leaf.session, columns: 0, rows: 0, live: false, adoptAttempts: 0, transportGeneration: 0 };
      this.panes.set(entry.key, pane);
      cell.setState(Object.freeze({ kind: "resolving" }));
      newTargets.push({ entry, pane });
    }
    this.designated = this.panes.has(handoff.targetKey) ? handoff.targetKey : (this.panes.has(handoff.paneKey) ? handoff.paneKey : entries[0]?.key);
    if (!persisted) {
      this.setHeaderNotice("Temporary layout could not be saved in this tab; use Save as workspace to keep it.");
    }
    this.applyFocusMarks();
    this.renderWorkspaceStrip();
    this.renderPanePicker();
    this.syncQuickShellTargets(snapshot.inventory);
    this.syncAllPaneIdentities(snapshot);
    this.agentsMenu?.sync();
    this.presentationGeneration = snapshot.generation;
    await this.attachTargetsBounded(newTargets, snapshot, navGen, true);
    if (this.torndown || navGen !== this.navigationGeneration) return;
    this.renderWorkspaceStrip();
    this.renderPanePicker();
  }

  private handleCaptureKeyDown(event: KeyboardEvent): void {
    if (!event.isTrusted || this.torndown || event.isComposing || this.editing || this.savingAs) return;
    if (
      !event.repeat
      && !event.ctrlKey
      && !event.metaKey
      && !event.altKey
      && (event.key.length === 1 || event.key === "Enter" || event.key === "Backspace")
    ) {
      const target = event.target;
      if (
        target instanceof HTMLElement
        && !this.shortcutActive
        && !target.classList.contains("xterm-helper-textarea")
        && !target.closest(".persea-unified-select, .persea-unified-reader")
        && !(target.matches("input, textarea, select") || target.isContentEditable)
        && !(target.closest("button, a") && (event.key === "Enter" || event.key === " "))
      ) {
        // No widget has focus (Safari never focuses a pressed button, and a Wake
        // button that hides drops focus to <body>): the pending designated pane
        // will claim focus at its grant, so this key was typed for it.
        const cellEl = target.closest<HTMLElement>(".ws-cell")
          ?? ((target === this.win.document.body || target === this.win.document.documentElement) && this.designated !== undefined && !this.chromeOwnsFocus()
            ? this.panes.get(this.designated)?.cell.element : undefined);
        if (cellEl) {
          for (const pane of this.panes.values()) {
            if (pane.cell.element !== cellEl) continue;
            const stateKind = pane.cell.state().kind;
            const awaitingAutomaticRecovery = !pane.live && (
              stateKind === "resolving"
              || stateKind === "connecting"
              || stateKind === "catching_up"
              || stateKind === "reconnecting"
              || stateKind === "reattaching"
              || this.wakingKeys.has(pane.cell.key)
            );
            if (awaitingAutomaticRecovery || pane.controller?.isInputGated() === true) {
              if (pane.controller) pane.controller.notePendingHumanInputDropped();
              else pane.pendingTypingDropped = true;
            }
            break;
          }
        }
      }
    }
    if (event.code !== "F6" || !event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey) return;
    if (typeof event.getModifierState === "function" && event.getModifierState("AltGraph")) return;
    if (this.panes.size <= 1 && this.view?.zoomedKey() === undefined && !this.switcherTrigger) return;
    if (this.usageGauge?.isOpen()) return;
    if (this.agentsMenu?.isOpen()) return;
    if (this.dashboardOverlay?.isOpen) return;
    if (this.win.document.querySelector("dialog[open], .ws-dashboard-overlay:popover-open, .ws-dashboard-overlay[data-open=\"true\"], .persea-unified-view-popover:not([hidden]), .persea-unified-identity__details:not([hidden]), .persea-unified-sheet:not([hidden])")) return;
    const target = event.target;
    if (target instanceof HTMLElement) {
      const isXtermInput = target.classList.contains("xterm-helper-textarea");
      const isNotesEditor = target.classList.contains("persea-notes__editor");
      if (!isXtermInput && !isNotesEditor && (target.matches("input, textarea, select") || target.isContentEditable)) return;
      if (target.closest('[data-select-mode="true"]')) return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    this.shortcutActive = true;
    if (event.repeat) return;
    this.quickShellFocusedBeforeChord = this.quickShellDrawer?.containsFocus() === true;
    const picker = this.panePicker;
    const multiPane = this.panes.size > 1;
    if (picker && multiPane) {
      const coarse = this.win.matchMedia?.("(pointer: coarse)").matches === true;
      const zoomed = this.view?.zoomedKey() !== undefined;
      if (!coarse && !zoomed) {
        this.pickerOverlayOpen = true;
        this.syncPanePickerVisibility();
      }
      const activePill = picker.querySelector<HTMLButtonElement>('button[tabindex="0"]')
        ?? picker.querySelector<HTMLButtonElement>("button");
      if (activePill) {
        activePill.focus({ preventScroll: true });
        return;
      }
    }
    this.switcherTrigger?.focus({ preventScroll: true });
  }

  private handleHeaderKeyDown(event: KeyboardEvent): void {
    if (this.torndown || event.isComposing || event.keyCode === 229 || this.editing || this.savingAs) return;
    if (this.usageGauge?.isOpen()) return;
    const target = event.target;
    if (target instanceof HTMLElement && target.matches("input, textarea, select")) return;
    if (this.panePicker && target instanceof Node && this.panePicker.contains(target)) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if ((event.key === "w" || event.key === "W") && this.switcherTrigger) {
      event.preventDefault();
      this.setWorkspaceSwitcherOpen(true, true);
      return;
    }
    if ((event.key === "z" || event.key === "Z") && this.panes.size > 1) {
      event.preventDefault();
      this.toggleZoom();
      return;
    }
    if ((event.key === "u" || event.key === "U") && this.undoStack.length > 0) {
      event.preventDefault();
      this.undoLiveLayout();
      return;
    }
    if ((event.key === "t" || event.key === "T") && this.quickShellTargets.length > 0) {
      event.preventDefault();
      void this.toggleQuickShellFromShortcut();
      return;
    }
    if ((event.key === "f" || event.key === "F") && this.fileBrowserRealms.length > 0) {
      event.preventDefault();
      this.closeDashboardOverlay(false);
      this.toggleFileDrawer();
      return;
    }
    if ((event.key === "n" || event.key === "N") && this.noteRealms.length > 0) {
      event.preventDefault();
      this.closeDashboardOverlay(false);
      this.toggleNotesDrawer();
      return;
    }
    if ((event.key === "d" || event.key === "D") && this.dashboardButton) {
      event.preventDefault();
      this.toggleDashboardOverlay();
      return;
    }
    if (event.key === "a" || event.key === "A") {
      event.preventDefault();
      this.closeDashboardOverlay(false);
      this.toggleAgentsMenu();
      return;
    }
    if (event.key === "j" || event.key === "J") {
      event.preventDefault();
      this.jumpToNextAttentionAgent();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      const targetKey = this.designated;
      if (targetKey) this.focusPane(targetKey, true);
    }
  }

  private handleCaptureKeyUp(event: KeyboardEvent): void {
    if (!this.shortcutActive || event.code !== "F6") return;
    this.shortcutActive = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  private handlePickerKeyDown(event: KeyboardEvent): void {
    const picker = this.panePicker;
    if (!picker) return;
    const pills = Array.from(picker.querySelectorAll<HTMLButtonElement>(".ws-pane-pill"));
    if (pills.length === 0) return;
    const current = pills.findIndex((pill) => pill === this.win.document.activeElement);
    const activeIndex = current >= 0 ? current : 0;
    const moveTo = (index: number) => {
      const bounded = ((index % pills.length) + pills.length) % pills.length;
      pills.forEach((pill, i) => { pill.tabIndex = i === bounded ? 0 : -1; });
      pills[bounded]!.focus({ preventScroll: true });
    };
    if (event.shiftKey && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
      event.preventDefault();
      event.stopPropagation();
      const delta = event.key === "ArrowRight" ? 1 : -1;
      const neighborIndex = ((activeIndex + delta) % pills.length + pills.length) % pills.length;
      const fromKey = pills[activeIndex]?.dataset.wsPaneKey;
      const toKey = pills[neighborIndex]?.dataset.wsPaneKey;
      if (fromKey && toKey && fromKey !== toKey) this.swapPanes(fromKey, toKey);
      return;
    }
    if (event.key === "ArrowRight") { event.preventDefault(); event.stopPropagation(); moveTo(activeIndex + 1); return; }
    if (event.key === "ArrowLeft") { event.preventDefault(); event.stopPropagation(); moveTo(activeIndex - 1); return; }
    if (event.key === "Home") { event.preventDefault(); event.stopPropagation(); moveTo(0); return; }
    if (event.key === "End") { event.preventDefault(); event.stopPropagation(); moveTo(pills.length - 1); return; }
    if (event.key === "z" || event.key === "Z") {
      event.preventDefault();
      event.stopPropagation();
      const key = pills[activeIndex]?.dataset.wsPaneKey;
      this.pickerOverlayOpen = false;
      if (key) this.togglePaneZoom(key);
      else this.toggleZoom(pills[activeIndex]);
      return;
    }
    if (event.key === "r" || event.key === "R") {
      event.preventDefault();
      event.stopPropagation();
      const key = pills[activeIndex]?.dataset.wsPaneKey ?? this.designated;
      const pane = key ? this.panes.get(key) : undefined;
      this.closePickerOverlayAndRestoreFocus();
      pane?.controller?.toggleReaderSplit();
      return;
    }
    if ((event.key === "s" || event.key === "S") && pills.length > 1) {
      event.preventDefault();
      event.stopPropagation();
      const neighborIndex = (activeIndex + 1) % pills.length;
      const fromKey = pills[activeIndex]?.dataset.wsPaneKey;
      const toKey = pills[neighborIndex]?.dataset.wsPaneKey;
      if (fromKey && toKey && fromKey !== toKey) this.swapPanes(fromKey, toKey);
      return;
    }
    if ((event.key === "u" || event.key === "U") && this.undoStack.length > 0) {
      event.preventDefault();
      event.stopPropagation();
      this.undoLiveLayout();
      return;
    }
    if ((event.key === "w" || event.key === "W") && this.switcherTrigger) {
      event.preventDefault();
      event.stopPropagation();
      this.pickerOverlayOpen = false;
      this.syncPanePickerVisibility();
      this.setWorkspaceSwitcherOpen(true, true);
      return;
    }
    if ((event.key === "t" || event.key === "T") && this.quickShellTargets.length > 0) {
      event.preventDefault();
      event.stopPropagation();
      this.pickerOverlayOpen = false;
      this.syncPanePickerVisibility();
      void this.toggleQuickShellFromShortcut();
      return;
    }
    if ((event.key === "f" || event.key === "F") && this.fileBrowserRealms.length > 0) {
      event.preventDefault();
      event.stopPropagation();
      this.pickerOverlayOpen = false;
      this.syncPanePickerVisibility();
      this.closeDashboardOverlay(false);
      this.toggleFileDrawer();
      return;
    }
    if ((event.key === "n" || event.key === "N") && this.noteRealms.length > 0) {
      event.preventDefault();
      event.stopPropagation();
      this.pickerOverlayOpen = false;
      this.syncPanePickerVisibility();
      this.closeDashboardOverlay(false);
      this.toggleNotesDrawer();
      return;
    }
    if ((event.key === "d" || event.key === "D") && this.dashboardButton) {
      event.preventDefault();
      event.stopPropagation();
      this.leavePickerFor(() => this.toggleDashboardOverlay());
      return;
    }
    if (event.key === "a" || event.key === "A") {
      event.preventDefault();
      event.stopPropagation();
      this.leavePickerFor(() => {
        this.closeDashboardOverlay(false);
        this.toggleAgentsMenu();
      });
      return;
    }
    if (event.key === "j" || event.key === "J") {
      event.preventDefault();
      event.stopPropagation();
      this.pickerOverlayOpen = false;
      this.syncPanePickerVisibility();
      this.jumpToNextAttentionAgent();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.closePickerOverlayAndRestoreFocus();
      return;
    }
    if (/^[1-6]$/.test(event.key)) {
      const idx = Number(event.key) - 1;
      if (idx < pills.length) {
        event.preventDefault();
        event.stopPropagation();
        const key = pills[idx]!.dataset.wsPaneKey;
        if (key) this.activatePaneFromHeader(key);
      }
    }
  }

  /**
   * Opens something from the picker and closes the picker behind it. A pane that
   * got the focus in between would count as where the operator works, and Insert
   * would go there instead of to the quick shell that the keys came from.
   */
  private leavePickerFor(open: () => void): void {
    this.pickerOverlayOpen = false;
    open();
    this.syncPanePickerVisibility();
  }

  private closePickerOverlayAndRestoreFocus(): void {
    const targetKey = this.designated;
    this.pickerOverlayOpen = false;
    if (targetKey) this.focusPane(targetKey, true);
    this.syncPanePickerVisibility();
  }

  private paneTargetSelector(pane: PaneRuntime): SessionSelector {
    return pane.activeSession;
  }

  private paneLiveSelector(pane: PaneRuntime): SessionSelector {
    return pane.identity?.selector ?? pane.activeSession;
  }

  private paneTargetLeaf(pane: PaneRuntime): WorkspaceLeaf {
    if (sameSession(pane.activeSession, pane.leaf.session)) return pane.leaf;
    return Object.freeze({
      kind: "leaf" as const,
      session: pane.activeSession,
      onMissing: pane.leaf.onMissing,
    });
  }

  private syncPaneAnchorLeaf(pane: PaneRuntime, nextLeaf: WorkspaceLeaf): void {
    const activeMatchedPrevAnchor = sameSession(pane.activeSession, pane.leaf.session);
    pane.leaf = nextLeaf;
    if (activeMatchedPrevAnchor) {
      pane.activeSession = nextLeaf.session;
    }
  }

  private paneIdentityFor(leaf: WorkspaceLeaf, snapshot?: InventorySnapshot): PaneIdentity {
    const snap = snapshot ?? this.inventory.latest();
    const alias = leaf.aliasHint ?? globalAliasForSelector(snap, leaf.session);
    return Object.freeze({
      ...(alias ? { alias } : {}),
      name: leaf.session.name,
      scope: `${leaf.session.realm} · ${leaf.session.server}`,
    });
  }

  private syncPaneIdentity(pane: PaneRuntime, snapshot?: InventorySnapshot): void {
    pane.cell.setIdentity(this.paneIdentityFor(this.paneTargetLeaf(pane), snapshot));
  }

  private syncAllPaneIdentities(snapshot?: InventorySnapshot): void {
    const snap = snapshot ?? this.inventory.latest();
    for (const pane of this.panes.values()) {
      this.syncPaneIdentity(pane, snap);
    }
    this.syncAgentAttentionAndBadges(snap);
    this.renderAllSlotTabs(snap);
  }

  private resolveSleepFontMode = (cell: WorkspaceCell): ResolvedTerminalFont => {
    const prefs = this.preferences.snapshot().preferences;
    const snap = this.inventory.latest();
    const session = cell.activeSession;
    const resolved = snap ? resolveLeaf(snap, session) : undefined;
    const stableKey = stableSessionPreferenceKey(session.realm, session.server, session.name);
    const legacyKey = resolved && resolved.kind === "resolved" ? resolved.identity.incarnationKey : undefined;
    const context = this.currentFontScopeContext();
    const scope = stableKey ? terminalFontScope(stableKey, context) : undefined;
    const legacyScope = legacyKey ? terminalFontScope(legacyKey, context) : undefined;
    const storage = safeLocalStorage(this.win) ?? null;
    const override = scope
      ? readTerminalFontOverrideWithFallback(scope, legacyScope, storage)
      : (legacyScope ? readTerminalFontOverride(legacyScope, storage) : null);
    return resolveTerminalFontMode(override, prefs.fontSize);
  };

  private syncSleepPresentation(): void {
    if (!this.view || this.torndown) return;
    const prefs = this.preferences.snapshot().preferences;
    this.view.setSleepPresentation(Object.freeze({
      themeId: prefs.theme,
      fontChoice: prefs.terminalFont,
      defaultFontSize: prefs.fontSize,
      terminalPosition: prefs.terminalPosition,
      resolveFontMode: this.resolveSleepFontMode,
    }));
  }

  private paneDisplayLabel(pane: PaneRuntime): string {
    const identity = this.paneIdentityFor(this.paneTargetLeaf(pane));
    return identity.alias ?? identity.name;
  }

  private paneIsSwitched(pane: PaneRuntime): boolean {
    return pane.identity !== undefined && !sameSession(pane.identity.selector, pane.activeSession);
  }

  private switchedPaneToSave(): PaneRuntime | undefined {
    const active = this.designated ? this.panes.get(this.designated) : undefined;
    if (active && this.paneIsSwitched(active)) return active;
    const switched = [...this.panes.values()].filter((pane) => this.paneIsSwitched(pane));
    return switched.length === 1 ? switched[0] : undefined;
  }

  private schedulePanePickerRender(): void {
    if (this.torndown || this.panePickerFrame !== undefined) return;
    if (typeof this.win.requestAnimationFrame !== "function") {
      this.renderPanePicker();
      return;
    }
    this.panePickerFrame = this.win.requestAnimationFrame(() => {
      this.panePickerFrame = undefined;
      if (!this.torndown) this.renderPanePicker();
    });
  }

  private renderPanePicker(): void {
    if (this.panePickerFrame !== undefined) {
      this.win.cancelAnimationFrame?.(this.panePickerFrame);
      this.panePickerFrame = undefined;
    }
    const entries = this.view ? leafEntries(this.view.tree()) : [];
    const zoomedKey = this.view?.zoomedKey();
    const scratch = this.isScratch();
    const wasHeaderZoomed = this.headerEl?.dataset.wsZoomed === "true";
    const isHeaderZoomed = zoomedKey !== undefined;
    if (this.headerEl) {
      if (isHeaderZoomed) this.headerEl.dataset.wsZoomed = "true";
      else delete this.headerEl.dataset.wsZoomed;
    }
    for (const pane of this.panes.values()) {
      const switched = this.paneIsSwitched(pane);
      pane.cell.setSwitched(switched, switched ? pane.identity?.selector.name : undefined);
    }
    if (this.saveAsButton) {
      const canSaveAs = scratch && this.options.workspaceAPI !== undefined;
      this.saveAsButton.hidden = !canSaveAs;
      this.saveAsButton.disabled = this.saving || !canSaveAs;
      this.saveAsButton.setAttribute("aria-expanded", String(this.savingAs));
    }
    if (this.editButton) {
      this.editButton.hidden = scratch || this.record === undefined;
      this.editButton.disabled = this.saving || scratch || this.record === undefined;
    }
    if (this.undoLayoutButton) {
      const canUndo = !this.editing && !this.savingAs && this.undoStack.length > 0;
      this.undoLayoutButton.hidden = !canUndo;
      this.undoLayoutButton.disabled = this.saving || !canUndo;
    }
    this.renderHeaderSaveState();
    if (this.saveSwitchButton) {
      const activePane = this.switchedPaneToSave();
      const canOffer = !this.editing && this.record !== undefined && this.options.workspaceAPI !== undefined
        && activePane !== undefined;
      if (!canOffer || !activePane?.identity || !this.record) {
        this.saveSwitchButton.hidden = true;
        this.saveSwitchButton.disabled = true;
      } else {
        const target = activePane.identity.selector;
        const baseTree = this.effectiveWorkspaceSnapshot(this.record).tree;
        const entry = leafEntries(baseTree).find((candidate) => candidate.key === activePane.cell.key);
        const duplicate = entry !== undefined && !replaceLeafSession(baseTree, entry.path, target).ok;
        const label = duplicate
          ? `Cannot save ${target.name}: already another pane in this workspace`
          : `Save ${target.name} in this pane`;
        this.saveSwitchButton.hidden = false;
        this.saveSwitchButton.disabled = this.saving || duplicate || entry === undefined;
        this.saveSwitchButton.setAttribute("aria-label", label);
        this.saveSwitchButton.title = label;
      }
    }
    if (this.zoomButton) {
      const coarse = this.win.matchMedia?.("(pointer: coarse)").matches === true;
      // On desktop, each pane owns its own maximize icon button and the top bar
      // shows only a contextual "Restore grid" button while zoomed. Coarse touch
      // keeps the top-bar Maximize button so tablet pane headers stay uncluttered.
      this.zoomButton.hidden = entries.length <= 1 || (!coarse && zoomedKey === undefined);
      this.zoomButton.setAttribute("aria-pressed", String(zoomedKey !== undefined));
      this.zoomButton.textContent = zoomedKey !== undefined ? "Restore grid" : "Maximize";
    }
    const picker = this.panePicker;
    if (!picker) {
      if (wasHeaderZoomed !== isHeaderZoomed) this.updateWorkspaceStripOverflow();
      return;
    }
    if (entries.length <= 1) {
      this.pickerOverlayOpen = false;
      this.syncPanePickerVisibility(0);
      picker.replaceChildren();
      if (wasHeaderZoomed !== isHeaderZoomed) this.updateWorkspaceStripOverflow();
      return;
    }
    const focusedKey = this.win.document.activeElement instanceof HTMLElement
      ? this.win.document.activeElement.closest<HTMLElement>(".ws-pane-pill")?.dataset.wsPaneKey
      : undefined;
    const pills = entries.map((entry, index) => {
      const pane = this.panes.get(entry.key);
      const activeSession = pane ? this.paneTargetSelector(pane) : entry.leaf.session;
      const pill = element("button", "ws-pane-pill");
      pill.type = "button";
      pill.dataset.wsPaneKey = entry.key;
      pill.dataset.wsSession = activeSession.name;
      const isDesignated = entry.key === this.designated;
      if (isDesignated) pill.dataset.wsDesignated = "true";
      if (zoomedKey === entry.key) pill.dataset.wsZoomed = "true";
      pill.tabIndex = (focusedKey !== undefined ? entry.key === focusedKey : isDesignated || (this.designated === undefined && index === 0)) ? 0 : -1;
      const state = pane?.cell.state() ?? Object.freeze({ kind: "resolving" as const });
      const copy = paneStateCopy(state);
      pill.dataset.wsTone = copy.tone;
      if (state.kind === "live") {
        const freshness = this.paneActivityFreshness(pane);
        if (freshness !== "unknown") pill.dataset.wsActivity = freshness;
      }
      const keyNum = element("span", "ws-pane-pill__index", String(index + 1));
      keyNum.setAttribute("aria-hidden", "true");
      const dot = element("span", "ws-pane-pill__dot");
      dot.setAttribute("aria-hidden", "true");
      const label = pane ? this.paneDisplayLabel(pane) : (entry.leaf.aliasHint ?? entry.leaf.session.name);
      const text = element("span", "ws-pane-pill__label", label);
      pill.append(keyNum, dot, text);
      if (pane && this.paneIsSwitched(pane)) {
        pill.append(element("span", "ws-pane-pill__tag", "Switched"));
        pill.title = `${label} (viewing ${pane.identity!.selector.name}) — ${copy.headline}`;
        pill.setAttribute("aria-label", `${label}, viewing ${pane.identity!.selector.name}, ${copy.headline}`);
      } else if (state.kind === "sleeping") {
        pill.dataset.wsSleeping = "true";
        pill.append(element("span", "ws-pane-pill__tag", "\u263e"));
        pill.title = `${label} — Sleeping · ${activeSession.realm} · ${activeSession.server}`;
        pill.setAttribute("aria-label", `${label}, Sleeping`);
      } else {
        pill.title = `${label} — ${copy.headline} · ${activeSession.realm} · ${activeSession.server}`;
        pill.setAttribute("aria-label", `${label}, ${copy.headline}`);
      }
      pill.setAttribute("aria-pressed", String(isDesignated));
      pill.addEventListener("pointerdown", (event) => {
        const coarse = this.win.matchMedia?.("(pointer: coarse)").matches === true;
        if (!coarse && this.view && !this.saving) this.view.beginPaneDrag(entry.key, event);
      });
      pill.addEventListener("click", (event) => {
        if (this.view?.recentlyDraggedPane()) return;
        if (event.detail === 2 && entries.length > 1) {
          this.togglePaneZoom(entry.key);
          return;
        }
        this.activatePaneFromHeader(entry.key);
      });
      return pill;
    });
    picker.replaceChildren(...pills);
    this.syncPanePickerVisibility(entries.length);
    if (focusedKey !== undefined && !picker.hidden) {
      const restore = pills.find((pill) => pill.dataset.wsPaneKey === focusedKey);
      restore?.focus({ preventScroll: true });
    }
    this.renderWorkspaceStrip();
    if (this.switcherOpen) this.renderWorkspaceSwitcherList();
  }

  private syncPanePickerVisibility(paneCount = this.panes.size): void {
    const picker = this.panePicker;
    if (!picker) return;
    const coarse = this.win.matchMedia?.("(pointer: coarse)").matches === true;
    const zoomed = this.view?.zoomedKey() !== undefined;
    const multiPane = paneCount > 1;
    const panelPills = multiPane && !zoomed && !coarse && this.hasCoveringPanelOpen();
    if (this.headerEl) {
      if (panelPills) this.headerEl.dataset.wsPanelPills = "true";
      else delete this.headerEl.dataset.wsPanelPills;
    }
    let mode: "inline" | "overlay" | "hidden" = "hidden";
    if (multiPane) {
      if (zoomed || coarse || panelPills) {
        mode = "inline";
        this.pickerOverlayOpen = false;
      } else if (this.pickerOverlayOpen) {
        mode = "overlay";
      }
    } else {
      this.pickerOverlayOpen = false;
    }
    if (mode === "hidden") {
      // Never hide a focused pill without moving focus first, or focus drops to <body>.
      const active = this.win.document.activeElement;
      if (active instanceof Node && picker.contains(active) && this.designated) {
        this.focusPane(this.designated, !coarse);
      }
      hideHeaderMenu(picker);
      delete picker.dataset.wsPickerMode;
    } else {
      if (mode === "inline" && picker.dataset.wsPickerMode === "overlay") hideHeaderMenu(picker);
      picker.dataset.wsPickerMode = mode;
      if (mode === "overlay") showHeaderMenu(picker, { fitContent: true });
      else picker.hidden = false;
    }
  }

  // Updates presentation zoom while preserving scroll anchors and xterm
  // renderer state for siblings hidden by `.ws-zoom-hidden { display: none }`.
  private setWorkspaceZoom(nextKey: string | undefined): void {
    const view = this.view;
    if (!view) return;
    const effectiveTarget = nextKey !== undefined && this.panes.size > 1 && this.panes.has(nextKey)
      ? nextKey
      : undefined;
    if (effectiveTarget !== undefined) {
      for (const [key, pane] of this.panes) {
        if (key !== effectiveTarget) pane.controller?.setPresented(false);
      }
    }
    view.setZoomed(effectiveTarget);
    this.syncPresentedFromZoom();
  }

  private syncPresentedFromZoom(): void {
    const view = this.view;
    if (!view) return;
    const actualZoomed = view.zoomedKey();
    for (const [key, pane] of this.panes) {
      const visible = actualZoomed === undefined || key === actualZoomed;
      pane.controller?.setPresented(visible);
    }
  }

  private activatePaneFromHeader(key: string, beforeFocus?: () => void): void {
    if (!this.panes.has(key)) return;
    this.designated = key;
    this.engageComposer("workspace");
    this.pickerOverlayOpen = false;
    if (this.view?.zoomedKey() !== undefined) {
      this.setWorkspaceZoom(key);
    }
    this.applyFocusMarks();
    this.renderPanePicker();
    this.keepPaneVisible(key);
    beforeFocus?.();
    const coarse = this.win.matchMedia?.("(pointer: coarse)").matches === true;
    this.focusPane(key, !coarse);
  }

  private focusPane(key: string, focusTerminal: boolean): void {
    const pane = this.panes.get(key);
    if (!pane) return;
    if (pane.cell.state().kind !== "sleeping") {
      this.markPaneViewedForAgents(pane);
    }
    if (focusTerminal) {
      const textarea = pane.cell.mount.querySelector<HTMLElement>(".xterm-helper-textarea");
      if (textarea) { textarea.focus({ preventScroll: true }); return; }
      const host = pane.cell.mount.querySelector<HTMLElement>(".persea-unified-xterm");
      if (host) { host.focus({ preventScroll: true }); return; }
    }
    pane.cell.element.querySelector<HTMLElement>(".ws-cell__header")?.focus({ preventScroll: true });
  }

  private togglePaneZoom(key: string): void {
    if (!this.view || this.panes.size <= 1 || this.saving || !this.panes.has(key)) return;
    if (this.editing) this.finishEditing("implicit");
    if (this.savingAs) this.cancelSavingAs();
    const currentlyZoomed = this.view.zoomedKey();
    if (currentlyZoomed === key) {
      this.setWorkspaceZoom(undefined);
      this.applyFocusMarks();
      this.renderPanePicker();
      const coarse = this.win.matchMedia?.("(pointer: coarse)").matches === true;
      this.focusPane(key, !coarse);
      return;
    }
    this.designated = key;
    this.setWorkspaceZoom(key);
    this.applyFocusMarks();
    this.renderPanePicker();
    const coarse = this.win.matchMedia?.("(pointer: coarse)").matches === true;
    this.focusPane(key, !coarse);
  }

  private toggleZoom(invoker?: HTMLElement): void {
    if (!this.view || this.panes.size <= 1 || this.saving) return;
    if (this.editing) this.finishEditing("implicit");
    if (this.savingAs) this.cancelSavingAs();
    const currentlyZoomed = this.view.zoomedKey();
    if (currentlyZoomed !== undefined) {
      this.setWorkspaceZoom(undefined);
      this.renderPanePicker();
      if (invoker && invoker.isConnected && !invoker.hidden) invoker.focus({ preventScroll: true });
      else if (this.designated) this.focusPane(this.designated, true);
      return;
    }
    const target = this.designated && this.panes.has(this.designated)
      ? this.designated
      : this.panes.keys().next().value;
    if (!target) return;
    this.designated = target;
    this.setWorkspaceZoom(target);
    this.applyFocusMarks();
    this.renderPanePicker();
    const coarse = this.win.matchMedia?.("(pointer: coarse)").matches === true;
    this.focusPane(target, !coarse);
  }

  // One shared inventory refresh updates only presentation detail on the
  // already mounted exact-incarnation controllers. It cannot create, replace,
  // reconnect, mint, take over, send input, resize, or mutate a terminal.
  async refreshPresentation(snapshot?: InventorySnapshot, fromDrawer = false): Promise<void> {
    if (this.torndown) return;
    let current = snapshot;
    if (!current) {
      try {
        current = await this.inventory.snapshot(undefined, this.inventory.latest()?.generation ?? -1);
      } catch {
        return;
      }
    }
    if (this.win.document.visibilityState === "visible") {
      this.syncAllPaneIdentities(current);
      this.refreshStaleSleepingPanes(current);
      if (!fromDrawer && this.quickShellDrawer?.isOpen) {
        void this.quickShellDrawer.refreshDiscovery();
      }
    } else if (shouldPollHiddenAgentNotifications(readAgentPreferences(safeLocalStorage(this.win) ?? null), this.win)) {
      this.syncAgentAttentionAndBadges(current);
    }
    if (current.generation <= this.presentationGeneration) return;
    this.presentationGeneration = current.generation;
    for (const pane of this.panes.values()) {
      const controller = pane.controller;
      const identity = pane.identity;
      if (!controller || !identity) continue;
      // Resolve the pane's CURRENT identity, not its durable leaf. An
      // in-place session switch replaces the running incarnation while the
      // leaf keeps naming the arrangement's session, so resolving the leaf
      // makes the exact-incarnation test permanently false for a switched
      // pane and its rotation-deferred detail never arrives.
      const resolved = resolveLeaf(current, identity.selector);
      if (resolved.kind !== "resolved" || resolved.identity.incarnationKey !== identity.incarnationKey) continue;
      controller.updateProjectionDetail(identity.incarnationKey, resolved.session.unified?.state === "open" ? resolved.session.unified.detail : undefined);
      controller.updatePanePath(identity.incarnationKey, resolvablePanePath(resolved.session), current.readOrder);
    }
    this.renderPanePicker();
    this.renderWorkspaceStrip();
    this.agentsMenu?.sync();
    if (this.switcherOpen) this.renderWorkspaceSwitcherList();
  }

  private paneActivityFreshness(pane: PaneRuntime | undefined): OutputFreshness {
    const snapshot = this.inventory.latest();
    if (!pane || !snapshot) return "unknown";
    const selector = this.paneLiveSelector(pane);
    const resolved = resolveLeaf(snapshot, selector);
    if (resolved.kind !== "resolved") return "unknown";
    return outputFreshness(resolved.session.outputActivity);
  }

  private resolvedPaneScope(pane: PaneRuntime, snapshot?: InventorySnapshot): string | undefined {
    if (pane.identity?.incarnationKey) return pane.identity.incarnationKey;
    const snap = snapshot ?? this.inventory.latest();
    if (!snap) return undefined;
    const resolved = resolveLeaf(snap, pane.activeSession);
    if (resolved.kind !== "resolved") return undefined;
    if (pane.sleepTarget && resolved.identity.sessionId !== pane.sleepTarget.sessionId) {
      return undefined;
    }
    return resolved.identity.incarnationKey;
  }

  private siblingLiveScopesFor(self: PaneRuntime): ReadonlySet<string> {
    const scopes = new Set<string>();
    const snap = this.inventory.latest();
    const selfLiveScope = this.resolvedPaneScope(self, snap);
    for (const other of this.panes.values()) {
      if (other === self) continue;
      if (other.live && other.identity) {
        scopes.add(other.identity.incarnationKey);
        continue;
      }
      if (other.cell.state().kind === "sleeping") {
        const scope = this.resolvedPaneScope(other, snap);
        if (scope) scopes.add(scope);
      }
    }
    // Include hidden stacked members across ALL slots (and this slot's OTHER stacked tabs,
    // never its own switched-away active session) so Session Switcher activates them
    // instead of duplicating them while still letting a switched pane return home.
    if (snap) {
      for (const [slotKey, stack] of this.stacks) {
        for (const member of stack.members) {
          if (slotKey === self.cell.key && sameSession(member, self.activeSession)) continue;
          const resolved = resolveLeaf(snap, member);
          if (resolved.kind !== "resolved") continue;
          if (resolved.identity.incarnationKey === selfLiveScope) continue;
          scopes.add(resolved.identity.incarnationKey);
        }
      }
    }
    return scopes;
  }

  private focusSiblingByScope(incarnationKey: string, beforeFocus?: () => void): boolean {
    for (const pane of this.panes.values()) {
      if (pane.identity?.incarnationKey === incarnationKey) {
        this.activatePaneFromHeader(pane.cell.key, beforeFocus);
        return true;
      }
    }
    const snap = this.inventory.latest();
    for (const pane of this.panes.values()) {
      if (this.resolvedPaneScope(pane, snap) === incarnationKey) {
        this.activatePaneFromHeader(pane.cell.key, beforeFocus);
        if (pane.cell.state().kind === "sleeping") {
          void this.wakePane(pane, incarnationKey);
        }
        return true;
      }
    }
    // Check hidden stacked tabs across all slots: activate the hidden tab directly!
    if (snap) {
      for (const [slotKey, stack] of this.stacks.entries()) {
        for (const member of stack.members) {
          const resolved = resolveLeaf(snap, member);
          if (resolved.kind === "resolved" && resolved.identity.incarnationKey === incarnationKey) {
            const pane = this.panes.get(slotKey);
            if (!pane) continue;
            const memberKey = sessionKey(member);
            this.selectSlotTab(slotKey, memberKey, true);
            this.activatePaneFromHeader(slotKey, beforeFocus);
            if (pane.cell.state().kind === "sleeping") {
              void this.wakePane(pane, incarnationKey);
            }
            return true;
          }
        }
      }
    }
    return false;
  }

  private updateWorkspaceLocation(name: string, mode: "push" | "replace"): void {
    const url = workspaceURL(this.win.location.href, name);
    if (this.options.onNavigateURL) {
      this.options.onNavigateURL(url, mode);
    } else if (mode === "push") {
      this.win.history.pushState(this.win.history.state, "", url);
    } else {
      this.win.history.replaceState(this.win.history.state, "", url);
    }
  }

  private updateScratchLocation(scratchId: string, mode: "push" | "replace"): void {
    const url = scratchWorkspaceURL(this.win.location.href, scratchId);
    if (this.options.onNavigateURL) {
      this.options.onNavigateURL(url, mode);
    } else if (mode === "push") {
      this.win.history.pushState(this.win.history.state, "", url);
    } else {
      this.win.history.replaceState(this.win.history.state, "", url);
    }
  }

  private upsertWorkspaceRecord(record: WorkspaceRecord): void {
    const existingIdx = this.workspacesList.findIndex((item) => item.workspaceId === record.workspaceId);
    const merged = existingIdx >= 0
      ? mergeForwardRevision(this.workspacesList[existingIdx]!, record)
      : record;
    const next = existingIdx >= 0
      ? this.workspacesList.map((item, idx) => idx === existingIdx ? merged : item)
      : [...this.workspacesList, merged];
    next.sort(compareWorkspaceRecords);
    this.workspacesList = next;
  }

  private mergeForwardWorkspaceList(incoming: readonly WorkspaceRecord[]): readonly WorkspaceRecord[] {
    const byId = new Map<string, WorkspaceRecord>();
    for (const prev of this.workspacesList) byId.set(prev.workspaceId, prev);
    const out: WorkspaceRecord[] = [];
    for (const item of incoming) {
      const prev = byId.get(item.workspaceId);
      const q = this.saveQueues.get(item.workspaceId);
      let best = prev ? mergeForwardRevision(prev, item) : item;
      // Never advance q.ack from a passive list refresh — only merge q.acknowledged
      // forward for display so CAS If-Match stays anchored to the revision the
      // current view/draft was actually built on.
      if (q) {
        best = mergeForwardRevision(best, q.acknowledged);
      }
      out.push(best);
    }
    out.sort(compareWorkspaceRecords);
    return out;
  }

  private orderedWorkspaces(): readonly WorkspaceRecord[] {
    let base = this.workspacesList;
    if (this.record && !base.some((item) => item.workspaceId === this.record!.workspaceId)) {
      base = [...base, this.record];
    }
    return sortWorkspacesByOrder(base, this.customWorkspaceOrder);
  }

  private filteredWorkspaces(query: string): readonly WorkspaceRecord[] {
    const ordered = this.orderedWorkspaces();
    const normalized = query.trim().toLowerCase();
    if (normalized === "") return ordered;
    return ordered.filter((item) =>
      item.name.toLowerCase().includes(normalized)
      || (item.description?.toLowerCase().includes(normalized) ?? false)
      || (item.tags ?? []).some((tag) => tag.toLowerCase().includes(normalized)));
  }

  private announceSwitcherStatus(message: string): void {
    const status = this.switcherStatus;
    if (!status) return;
    status.textContent = "";
    status.hidden = message === "";
    if (message !== "") status.textContent = message;
  }

  private moveWorkspaceOrder(workspaceId: string, delta: -1 | 1): void {
    this.customWorkspaceOrder = readWorkspaceOrder(safeLocalStorage(this.win));
    const ordered = this.orderedWorkspaces();
    const ids = ordered.map((item) => item.workspaceId);
    const index = ids.indexOf(workspaceId);
    const targetIndex = index + delta;
    if (index < 0 || targetIndex < 0 || targetIndex >= ids.length) return;
    const swapped = [...ids];
    const [moved] = swapped.splice(index, 1);
    swapped.splice(targetIndex, 0, moved!);
    this.customWorkspaceOrder = Object.freeze(swapped);
    writeWorkspaceOrder(safeLocalStorage(this.win), this.customWorkspaceOrder);
    if (this.switcherResetOrderBtn) this.switcherResetOrderBtn.hidden = false;
    this.renderWorkspaceStrip();
    this.renderWorkspaceSwitcherList();
    const movedRecord = ordered[index];
    if (movedRecord) {
      this.announceSwitcherStatus(`Moved ${movedRecord.name} to position ${targetIndex + 1} of ${ids.length}.`);
    }
    // Keep keyboard focus on the moved workspace's control (or its opposite
    // direction button if the activated direction reached the boundary).
    const movedRow = this.switcherList?.querySelector<HTMLElement>(`.ws-workspace-switcher__row[data-ws-workspace-id="${workspaceId}"]`);
    const preferredDir = delta < 0 ? "up" : "down";
    const fallbackDir = delta < 0 ? "down" : "up";
    const preferredBtn = movedRow?.querySelector<HTMLButtonElement>(`button[data-ws-move="${preferredDir}"]:not(:disabled)`);
    const fallbackBtn = movedRow?.querySelector<HTMLButtonElement>(`button[data-ws-move="${fallbackDir}"]:not(:disabled)`);
    (preferredBtn ?? fallbackBtn)?.focus({ preventScroll: true });
  }

  private resetWorkspaceOrder(): void {
    this.customWorkspaceOrder = Object.freeze([]);
    writeWorkspaceOrder(safeLocalStorage(this.win), []);
    if (this.switcherResetOrderBtn) this.switcherResetOrderBtn.hidden = true;
    this.renderWorkspaceStrip();
    this.renderWorkspaceSwitcherList();
    this.announceSwitcherStatus("Workspace order reset to alphabetical.");
    this.switcherSearch?.focus({ preventScroll: true });
  }

  private handleOutsidePointerDown(event: PointerEvent): void {
    if (this.torndown) return;
    const target = event.target;
    if (!(target instanceof Node)) return;
    if (this.pickerOverlayOpen && this.panePicker && !this.panePicker.contains(target)) {
      this.pickerOverlayOpen = false;
      this.syncPanePickerVisibility();
    }
    if (this.agentsMenu?.isOpen() && !this.agentsMenu.containsTarget(target) && !this.agentsButton?.contains(target)) {
      this.agentsMenu.close(false);
    }
    if (!this.switcherOpen) return;
    if (this.switcherMenu?.contains(target) || this.switcherTrigger?.contains(target)) return;
    this.setWorkspaceSwitcherOpen(false);
  }

  private handleSwitcherEscapeKeyDown(event: KeyboardEvent): void {
    if (this.torndown || event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
    if (this.agentsMenu?.isOpen()) {
      event.preventDefault();
      event.stopPropagation();
      this.agentsMenu.handleEscape();
      return;
    }
    if (!this.switcherOpen) return;
    event.preventDefault();
    event.stopPropagation();
    if (this.switcherSearch && this.switcherSearch.value !== "") {
      this.switcherSearch.value = "";
      this.renderWorkspaceSwitcherList();
      return;
    }
    this.setWorkspaceSwitcherOpen(false);
    this.switcherTrigger?.focus({ preventScroll: true });
  }

  private setWorkspaceSwitcherOpen(open: boolean, focusSearch = false): void {
    if (!this.switcherMenu || !this.switcherTrigger || this.torndown) return;
    if (open) this.agentsMenu?.close(false);
    if (open && this.editing) this.finishEditing("implicit");
    if (open && this.savingAs) this.cancelSavingAs();
    if (open && this.pickerOverlayOpen) {
      this.pickerOverlayOpen = false;
      this.syncPanePickerVisibility();
    }
    this.switcherOpen = open;
    if (open) showHeaderMenu(this.switcherMenu);
    else hideHeaderMenu(this.switcherMenu);
    this.switcherTrigger.setAttribute("aria-expanded", String(open));
    if (!open) {
      this.switcherKeyboardActiveId = undefined;
      this.switcherSearch?.removeAttribute("aria-activedescendant");
    } else {
      this.switcherKeyboardActiveId = undefined;
      this.announceSwitcherStatus("");
      if (this.switcherSearch) this.switcherSearch.value = "";
      if (this.switcherResetOrderBtn) this.switcherResetOrderBtn.hidden = this.customWorkspaceOrder.length === 0;
      this.renderWorkspaceSwitcherList();
      void this.refreshWorkspaceList();
      if (focusSearch) this.switcherSearch?.focus({ preventScroll: true });
    }
  }

  private async refreshWorkspaceList(): Promise<void> {
    const api = this.options.workspaceAPI;
    if (!api || this.torndown) return;
    const navGen = this.navigationGeneration;
    try {
      const list = await api.list();
      if (this.torndown || navGen !== this.navigationGeneration) return;
      this.workspacesList = this.mergeForwardWorkspaceList(list.items);
      this.evictDeletedWorkspaces(list.items);
      this.renderWorkspaceStrip();
      this.agentsMenu?.sync();
      if (this.switcherOpen) this.renderWorkspaceSwitcherList();
    } catch {
      /* keep cached workspace list on transient failure */
    }
  }

  // Diffed stable workspace tab strip: shows saved workspaces in stable/custom
  // order with the active workspace highlighted in-place, mini layout glyphs
  // (no green session dots), and a synthetic leading tab for #scratch.
  private renderWorkspaceStrip(): void {
    const container = this.workspaceStrip;
    if (!container || (!this.record && !this.scratchId)) return;
    const displayTitle = this.record?.name ?? "Scratch workspace";
    if (this.srHeading) this.srHeading.textContent = displayTitle;

    const ordered = this.orderedWorkspaces();
    const desiredNodes: HTMLElement[] = [];
    const seenIds = new Set<string>();

    if (this.isScratch()) {
      let scratchNode = this.scratchTabNode;
      if (!scratchNode) {
        scratchNode = element("span", "ws-workspace-tab ws-workspace-tab--scratch");
        const glyph = element("span", "ws-workspace-tab__glyph");
        const label = element("span", "ws-workspace-tab__label ws-workspace-title", "Scratch workspace");
        const badge = element("span", "ws-workspace-scratch-badge", "Unsaved");
        scratchNode.append(glyph, label, badge);
        this.scratchTabNode = scratchNode;
      }
      scratchNode.dataset.wsCurrent = "true";
      const glyph = scratchNode.querySelector<HTMLElement>(".ws-workspace-tab__glyph");
      if (glyph && glyph.dataset.wsFolderVariant !== "scratch") {
        glyph.dataset.wsFolderVariant = "scratch";
        glyph.replaceChildren(workspaceFolderIcon("scratch", undefined, this.win.document));
      }
      desiredNodes.push(scratchNode);
    }

    for (const item of ordered) {
      let href: string;
      try { href = workspaceURL(this.win.location.href, item.name); } catch { continue; }
      seenIds.add(item.workspaceId);
      const isCurrent = !this.isScratch() && item.workspaceId === this.record?.workspaceId;
      const poolState = !isCurrent ? this.workspacePoolState(item.workspaceId) : undefined;
      const readiness = this.workspaceReadiness(item, isCurrent);
      const agentAttention = this.workspaceAgentAttentionCount(item, isCurrent);

      let tab = this.workspaceTabNodes.get(item.workspaceId);
      if (!tab) {
        tab = element("a", "ws-workspace-tab");
        const glyph = element("span", "ws-workspace-tab__glyph");
        const label = element("span", "ws-workspace-tab__label");
        const agentAttn = element("span", "ws-workspace-tab__agent-attn");
        agentAttn.setAttribute("aria-hidden", "true");
        agentAttn.hidden = true;
        tab.append(glyph, label, agentAttn);
        const workspaceId = item.workspaceId;
        tab.addEventListener("click", (event) => {
          if (!event.isTrusted || this.torndown) { event.preventDefault(); return; }
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
          event.preventDefault();
          this.closeDashboardOverlay(false);
          const currentTarget = this.workspacesList.find((candidate) => candidate.workspaceId === workspaceId)
            ?? (this.record?.workspaceId === workspaceId ? this.record : undefined);
          if (!currentTarget) return;
          if (!this.isScratch() && currentTarget.workspaceId === this.record?.workspaceId) return;
          void this.switchToWorkspace(currentTarget);
        });
        this.workspaceTabNodes.set(item.workspaceId, tab);
      }

      if (tab.getAttribute("href") !== href) tab.href = href;
      tab.dataset.wsWorkspace = item.name;
      tab.dataset.wsWorkspaceId = item.workspaceId;
      const paneCount = leafEntries(item.tree).length;
      const readinessSuffix = readiness.summary ? `, ${readiness.summary}` : "";
      const agentSuffix = agentAttention > 0
        ? `, ${agentAttention === 1 ? "1 agent waiting" : `${agentAttention} agents waiting`}`
        : "";
      const poolSummary = !readiness.summary && poolState === "warm"
        ? ", live for instant switch"
        : !readiness.summary && poolState === "cool"
          ? ", ready for instant switch"
          : "";
      const nextTitle = isCurrent
        ? `Current workspace: ${item.name} (${paneCount} ${paneCount === 1 ? "pane" : "panes"}${readinessSuffix}${agentSuffix})`
        : `Switch to workspace ${item.name} (${paneCount} ${paneCount === 1 ? "pane" : "panes"}${readinessSuffix}${agentSuffix}${poolSummary}) · Right-click for new tab`;
      if (tab.title !== nextTitle) tab.title = nextTitle;

      if (isCurrent) {
        tab.dataset.wsCurrent = "true";
        tab.setAttribute("aria-current", "page");
      } else {
        delete tab.dataset.wsCurrent;
        tab.removeAttribute("aria-current");
      }
      if (poolState) tab.dataset.wsPooled = poolState;
      else delete tab.dataset.wsPooled;
      if (readiness.needsAttention) tab.dataset.wsAttention = "true";
      else delete tab.dataset.wsAttention;
      if (agentAttention > 0) tab.dataset.wsAgentAttention = "true";
      else delete tab.dataset.wsAgentAttention;
      const agentAttnEl = tab.querySelector<HTMLElement>(".ws-workspace-tab__agent-attn");
      if (agentAttnEl) {
        agentAttnEl.hidden = agentAttention === 0;
        if (agentAttention > 0 && agentAttnEl.textContent !== String(agentAttention)) {
          agentAttnEl.textContent = String(agentAttention);
        }
      }

      const label = tab.querySelector<HTMLElement>(".ws-workspace-tab__label");
      if (label) {
        if (label.textContent !== item.name) label.textContent = item.name;
        label.classList.toggle("ws-workspace-title", isCurrent);
      }
      const glyph = tab.querySelector<HTMLElement>(".ws-workspace-tab__glyph");
      const folderVariant = isCurrent ? "open" : "closed";
      if (glyph && glyph.dataset.wsFolderVariant !== folderVariant) {
        glyph.dataset.wsFolderVariant = folderVariant;
        glyph.replaceChildren(workspaceFolderIcon(folderVariant, undefined, this.win.document));
      }
      desiredNodes.push(tab);
    }

    for (const [id, node] of Array.from(this.workspaceTabNodes.entries())) {
      if (!seenIds.has(id)) {
        node.remove();
        this.workspaceTabNodes.delete(id);
      }
    }

    // Reconcile DOM order in-place so focused/hovered tabs are never destroyed
    // on periodic inventory refreshes.
    let orderChanged = container.children.length !== desiredNodes.length;
    if (!orderChanged) {
      for (let i = 0; i < desiredNodes.length; i++) {
        if (container.children[i] !== desiredNodes[i]) { orderChanged = true; break; }
      }
    }
    if (orderChanged) {
      const activeEl = this.win.document.activeElement;
      const focusInsideStrip = activeEl instanceof HTMLElement && container.contains(activeEl);
      for (let i = 0; i < desiredNodes.length; i++) {
        const wanted = desiredNodes[i]!;
        const currentAtPos = container.children[i];
        if (currentAtPos !== wanted) {
          container.insertBefore(wanted, currentAtPos ?? null);
        }
      }
      while (container.children.length > desiredNodes.length) {
        container.lastElementChild?.remove();
      }
      if (focusInsideStrip && activeEl instanceof HTMLElement && this.win.document.activeElement !== activeEl) {
        activeEl.focus({ preventScroll: true });
      }
    }

    this.updateWorkspaceStripOverflow();
  }

  private updateWorkspaceStripOverflow(): void {
    this.fitWorkspaceStrip();
    // Which tabs have room decides where the mark goes.
    if (this.agentPreviewTarget) this.applyAgentPreviewMark();
  }

  private fitWorkspaceStrip(): void {
    const strip = this.workspaceStrip;
    const header = this.headerEl;
    const overflowBadge = this.switcherOverflowBadge;
    const trigger = this.switcherTrigger;
    if (!strip || !header || !overflowBadge || !trigger) return;

    const tabs = Array.from(strip.children).filter((child): child is HTMLElement => child instanceof HTMLElement);
    if (tabs.length === 0) {
      overflowBadge.hidden = true;
      return;
    }

    // While zoomed or showing inline pane pills beside an open covering panel,
    // CSS collapses the strip to the active workspace tab alone so header height
    // stays constant and pane pills have clear room.
    if (header.dataset.wsZoomed === "true" || header.dataset.wsPanelPills === "true") {
      for (const tab of tabs) tab.hidden = false;
      const otherTabs = tabs.filter((tab) => tab.dataset.wsCurrent !== "true");
      const otherCount = otherTabs.length;
      const otherAttention = otherTabs.filter((tab) => tab.dataset.wsAttention === "true").length;
      const otherAgentAttention = otherTabs.filter((tab) => tab.dataset.wsAgentAttention === "true").length;
      overflowBadge.hidden = otherCount === 0;
      if (otherCount > 0) overflowBadge.textContent = `+${otherCount}`;
      if (otherAttention > 0) overflowBadge.dataset.wsAttention = "true";
      else delete overflowBadge.dataset.wsAttention;
      const statusParts: string[] = [];
      if (otherAttention > 0) statusParts.push(`${otherAttention} disconnected`);
      if (otherAgentAttention > 0) statusParts.push(`${otherAgentAttention} with waiting agents`);
      const statusCopy = statusParts.length > 0 ? `, ${statusParts.join(", ")}` : "";
      trigger.setAttribute("aria-label", otherCount > 0 ? `Switch workspace (${otherCount} more${statusCopy})` : "Switch or reorder workspaces");
      return;
    }

    // Unhide all tabs transiently during synchronous width measurement so we can
    // fit as many workspaces as possible while always keeping the active tab.
    strip.classList.add("ws-workspace-strip--measuring");
    for (const tab of tabs) tab.hidden = false;

    const headerWidth = header.clientWidth;
    if (headerWidth <= 0) {
      strip.classList.remove("ws-workspace-strip--measuring");
      overflowBadge.hidden = true;
      delete overflowBadge.dataset.wsAttention;
      return;
    }

    const actions = header.querySelector<HTMLElement>(".ws-workspace-header__actions");
    const picker = this.panePicker;
    const pickerInlineWidth = picker && !picker.hidden && picker.dataset.wsPickerMode === "inline" ? picker.offsetWidth + 8 : 0;
    const noticeWidth = this.headerNotice && !this.headerNotice.hidden ? Math.min(this.headerNotice.offsetWidth, 200) + 8 : 0;
    const saveStateWidth = this.headerSaveState && !this.headerSaveState.hidden ? Math.min(this.headerSaveState.offsetWidth, 224) + 8 : 0;
    const editWidth = this.editButton && !this.editButton.hidden ? this.editButton.offsetWidth + 6 : 0;
    const saveAsWidth = this.saveAsButton && !this.saveAsButton.hidden ? this.saveAsButton.offsetWidth + 6 : 0;
    const actionsWidth = actions ? actions.offsetWidth + 12 : 0;
    // Reserve space for the "+NN ▾" trigger + header padding so overflow never clips.
    const triggerReserve = Math.max(trigger.offsetWidth, 54) + 12;
    const budget = Math.max(120, headerWidth - actionsWidth - pickerInlineWidth - noticeWidth - saveStateWidth - editWidth - saveAsWidth - triggerReserve - 24);

    const gap = 4;
    const widths = tabs.map((tab) => Math.ceil(tab.getBoundingClientRect().width || tab.offsetWidth || 80));
    const activeIndex = tabs.findIndex((tab) => tab.dataset.wsCurrent === "true");
    const keep = new Set<number>();
    let used = 0;
    if (activeIndex >= 0) {
      keep.add(activeIndex);
      used += widths[activeIndex]!;
    }
    for (let i = 0; i < tabs.length; i++) {
      if (keep.has(i) || (tabs[i]!.dataset.wsAttention !== "true" && tabs[i]!.dataset.wsAgentAttention !== "true")) continue;
      const needed = (used > 0 ? gap : 0) + widths[i]!;
      if (used + needed <= budget) {
        keep.add(i);
        used += needed;
      }
    }
    for (let i = 0; i < tabs.length; i++) {
      if (keep.has(i)) continue;
      const needed = (used > 0 ? gap : 0) + widths[i]!;
      if (used + needed <= budget) {
        keep.add(i);
        used += needed;
      }
    }

    let hiddenCount = 0;
    let hiddenAttentionCount = 0;
    let hiddenAgentAttentionCount = 0;
    for (let i = 0; i < tabs.length; i++) {
      const shouldHide = !keep.has(i);
      tabs[i]!.hidden = shouldHide;
      if (shouldHide) {
        hiddenCount += 1;
        if (tabs[i]!.dataset.wsAttention === "true") hiddenAttentionCount += 1;
        if (tabs[i]!.dataset.wsAgentAttention === "true") hiddenAgentAttentionCount += 1;
      }
    }
    strip.classList.remove("ws-workspace-strip--measuring");

    if (hiddenCount > 0) {
      overflowBadge.textContent = `+${hiddenCount}`;
      overflowBadge.hidden = false;
      if (hiddenAttentionCount > 0) overflowBadge.dataset.wsAttention = "true";
      else delete overflowBadge.dataset.wsAttention;
      const statusParts: string[] = [];
      if (hiddenAttentionCount > 0) statusParts.push(`${hiddenAttentionCount} disconnected`);
      if (hiddenAgentAttentionCount > 0) statusParts.push(`${hiddenAgentAttentionCount} with waiting agents`);
      const statusCopy = statusParts.length > 0 ? `, ${statusParts.join(", ")}` : "";
      trigger.setAttribute("aria-label", `Switch workspace (${hiddenCount} more${statusCopy})`);
    } else {
      overflowBadge.textContent = "";
      overflowBadge.hidden = true;
      delete overflowBadge.dataset.wsAttention;
      trigger.setAttribute("aria-label", "Switch or reorder workspaces");
    }
  }

  private renderWorkspaceSwitcherList(): void {
    const container = this.switcherList;
    if (!container) return;
    const query = this.switcherSearch?.value ?? "";
    const items = this.filteredWorkspaces(query);
    if (items.length === 0) {
      const empty = element("p", "ws-workspace-switcher__empty", "No matching workspaces");
      empty.setAttribute("role", "status");
      container.replaceChildren(empty);
      return;
    }
    const canReorder = query.trim() === "" && items.length > 1;
    const nodes: HTMLElement[] = [];
    for (let index = 0; index < items.length; index++) {
      const item = items[index]!;
      let href: string;
      try { href = workspaceURL(this.win.location.href, item.name); } catch { continue; }
      const isCurrent = item.workspaceId === this.record?.workspaceId;
      const poolState = !isCurrent ? this.workspacePoolState(item.workspaceId) : undefined;
      const readiness = this.workspaceReadiness(item, isCurrent);
      const link = element("a", "ws-workspace-switcher__item");
      link.id = `ws-switcher-opt-${item.workspaceId}`;
      link.href = href;
      link.dataset.wsWorkspace = item.name;
      link.dataset.wsWorkspaceId = item.workspaceId;
      if (isCurrent) {
        link.dataset.wsCurrent = "true";
        link.setAttribute("aria-current", "page");
      }
      if (poolState) link.dataset.wsPooled = poolState;
      if (readiness.needsAttention) link.dataset.wsAttention = "true";
      const paneCount = leafEntries(item.tree).length;
      const readinessLabel = readiness.summary ? `, ${readiness.summary}` : "";
      const poolSummary = !readiness.summary && poolState === "warm"
        ? ", live for instant switch"
        : !readiness.summary && poolState === "cool"
          ? ", ready for instant switch"
          : "";
      link.setAttribute("aria-label", `${isCurrent ? "Current workspace " : "Switch to workspace "}${item.name} (${paneCount} ${paneCount === 1 ? "pane" : "panes"}${readinessLabel}${poolSummary})`);
      const diagramHost = element("span", "ws-workspace-switcher__diagram");
      diagramHost.append(renderWorkspaceDiagram(item.tree));
      const body = element("span", "ws-workspace-switcher__body");
      const titleRow = element("span", "ws-workspace-switcher__name-row");
      const folderEl = workspaceFolderIcon(isCurrent ? "open" : "closed", "ws-workspace-switcher__folder", this.win.document);
      const nameSpan = element("span", "ws-workspace-switcher__name", item.name);
      titleRow.append(folderEl, nameSpan);
      if (isCurrent) {
        titleRow.append(element("span", "ws-workspace-switcher__current-tag", "Current"));
      } else if (poolState) {
        const poolTag = element("span", "ws-workspace-switcher__warm-tag", poolState === "warm" ? "Live" : "Ready");
        poolTag.dataset.wsPool = poolState;
        titleRow.append(poolTag);
      }
      const tagSummary = item.tags && item.tags.length > 0 ? ` · ${item.tags.join(", ")}` : "";
      const meta = element("span", "ws-workspace-switcher__meta");
      meta.append(this.win.document.createTextNode(`${paneCount} ${paneCount === 1 ? "pane" : "panes"}${tagSummary}`));
      if (readiness.summary) {
        const readinessEl = element("span", "ws-workspace-switcher__readiness", ` · ${readiness.summary}`);
        if (readiness.needsAttention) readinessEl.dataset.wsAttention = "true";
        meta.append(readinessEl);
      }
      body.append(titleRow, meta);
      link.append(diagramHost, body);
      link.addEventListener("click", (event) => {
        if (!event.isTrusted || this.torndown) { event.preventDefault(); return; }
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        if (isCurrent) {
          this.setWorkspaceSwitcherOpen(false);
          return;
        }
        void this.switchToWorkspace(item);
      });

      const row = element("div", "ws-workspace-switcher__row");
      row.dataset.wsWorkspaceId = item.workspaceId;
      row.append(link);
      if (canReorder) {
        const reorder = element("div", "ws-workspace-switcher__reorder");
        const upBtn = element("button", "ws-workspace-switcher__move", "↑");
        upBtn.type = "button";
        upBtn.dataset.wsMove = "up";
        upBtn.disabled = index === 0;
        upBtn.title = `Move ${item.name} earlier`;
        upBtn.setAttribute("aria-label", `Move ${item.name} earlier`);
        upBtn.addEventListener("click", (event) => {
          event.stopPropagation();
          this.moveWorkspaceOrder(item.workspaceId, -1);
        });
        const downBtn = element("button", "ws-workspace-switcher__move", "↓");
        downBtn.type = "button";
        downBtn.dataset.wsMove = "down";
        downBtn.disabled = index === items.length - 1;
        downBtn.title = `Move ${item.name} later`;
        downBtn.setAttribute("aria-label", `Move ${item.name} later`);
        downBtn.addEventListener("click", (event) => {
          event.stopPropagation();
          this.moveWorkspaceOrder(item.workspaceId, 1);
        });
        reorder.append(upBtn, downBtn);
        row.append(reorder);
      }
      if (poolState) {
        const releaseBtn = element("button", "ws-workspace-switcher__sleep", "×");
        releaseBtn.type = "button";
        const releaseLabel = poolState === "warm"
          ? `Release live panes for ${item.name}`
          : `Release cached panes for ${item.name}`;
        releaseBtn.title = releaseLabel;
        releaseBtn.setAttribute("aria-label", releaseLabel);
        releaseBtn.addEventListener("click", (event) => {
          event.stopPropagation();
          this.evictWorkspacePool(item.workspaceId);
          this.renderWorkspaceStrip();
          this.renderWorkspaceSwitcherList();
        });
        row.append(releaseBtn);
      }
      nodes.push(row);
    }
    container.replaceChildren(...nodes);
    this.syncWorkspaceSwitcherKeyboardDom(false);
  }

  private syncWorkspaceSwitcherKeyboardDom(reveal: boolean): void {
    const container = this.switcherList;
    const search = this.switcherSearch;
    if (!container || !search) return;
    const links = Array.from(container.querySelectorAll<HTMLAnchorElement>(".ws-workspace-switcher__item"));
    let matched: HTMLAnchorElement | undefined;
    for (const link of links) {
      if (this.switcherKeyboardActiveId !== undefined && link.dataset.wsWorkspaceId === this.switcherKeyboardActiveId) {
        link.dataset.keyboardActive = "true";
        matched = link;
      } else {
        delete link.dataset.keyboardActive;
      }
    }
    if (matched) {
      search.setAttribute("aria-activedescendant", matched.id);
      if (reveal && container.scrollHeight > container.clientHeight) {
        const bounds = container.getBoundingClientRect();
        const target = matched.getBoundingClientRect();
        if (target.top < bounds.top || target.bottom > bounds.bottom) {
          container.scrollTop += target.top + target.height / 2 - (bounds.top + bounds.height / 2);
        }
      }
    } else {
      this.switcherKeyboardActiveId = undefined;
      search.removeAttribute("aria-activedescendant");
    }
  }

  private clearWarmTimer(entry: PooledPaneEntry): void {
    if (entry.warmTimer === undefined) return;
    this.win.clearTimeout(entry.warmTimer);
    entry.warmTimer = undefined;
  }

  private findParkedEntryByPane(pane: PaneRuntime): PooledPaneEntry | undefined {
    for (const entry of this.parkedPanes.values()) {
      if (entry.pane === pane) return entry;
    }
    return undefined;
  }

  private retireParkedEntry(poolKey: string, entry: PooledPaneEntry): void {
    this.clearWarmTimer(entry);
    this.parkedPanes.delete(poolKey);
    if (entry.detachedHost) {
      entry.pane.controller?.dispose("retired");
      entry.detachedHost.replaceChildren();
    } else {
      this.view?.retireParkedCell(poolKey);
      entry.pane.controller?.dispose("retired");
    }
  }

  private workspacePoolState(workspaceId: string): "warm" | "cool" | undefined {
    let foundCool = false;
    for (const entry of this.parkedPanes.values()) {
      if (entry.origin !== "workspace" || entry.workspaceId !== workspaceId) continue;
      if (entry.warm) return "warm";
      foundCool = true;
    }
    return foundCool ? "cool" : undefined;
  }

  private workspaceReadiness(item: WorkspaceRecord, isCurrent: boolean): Readonly<{ summary: string; needsAttention: boolean; saving: boolean }> {
    const queue = this.saveQueues.get(item.workspaceId);
    const qState = queue?.state;
    const saving = queue?.hasPendingChanges() === true || qState?.kind === "pending" || qState?.kind === "saving";
    const saveNeedsAttention = qState?.kind === "retrying" || qState?.kind === "conflict" || qState?.kind === "failed";
    const savePart = qState?.kind === "conflict"
      ? "Conflict"
      : qState?.kind === "failed"
        ? "Save failed"
        : qState?.kind === "retrying"
          ? (queue?.hasUncertainOutcome() ? "Save uncertain" : "Save retrying")
          : saving
            ? "Saving…"
            : "";
    const parts: string[] = [];
    const totalLeaves = leafEntries(item.tree).length;
    let paneAttention = false;
    const isAttentionKind = (kind: PaneState["kind"]): boolean => (
      kind === "failed" || kind === "displaced" || kind === "takeover_pending"
      || kind === "adopt_required" || kind === "missing" || kind === "ambiguous"
      || kind === "duplicate_refused" || kind === "projection" || kind === "rate_limited"
      || kind === "realm_unavailable" || kind === "create_failed" || kind === "closed"
    );
    const isReconnectingKind = (kind: PaneState["kind"]): boolean => (
      kind === "reconnecting" || kind === "reattaching"
    );

    if (isCurrent) {
      let liveCount = 0;
      let catchingUpCount = 0;
      let sleepingCount = 0;
      let connectingCount = 0;
      let reconnectingCount = 0;
      let attentionCount = 0;
      for (const pane of this.panes.values()) {
        const kind = pane.cell.state().kind;
        if (kind === "live") liveCount += 1;
        else if (kind === "catching_up") catchingUpCount += 1;
        else if (kind === "sleeping") sleepingCount += 1;
        else if (kind === "connecting" || kind === "resolving" || kind === "not_opened") connectingCount += 1;
        else if (isReconnectingKind(kind)) reconnectingCount += 1;
        else if (isAttentionKind(kind)) attentionCount += 1;
      }
      paneAttention = attentionCount > 0 || reconnectingCount > 0;
      if (liveCount > 0) parts.push(`${liveCount} live`);
      if (catchingUpCount > 0) parts.push(`${catchingUpCount} catching up`);
      if (reconnectingCount > 0) {
        parts.push(liveCount === 0 && attentionCount === 0 && catchingUpCount === 0
          ? `Reconnecting ${reconnectingCount} of ${totalLeaves}`
          : `${reconnectingCount} reconnecting`);
      }
      if (attentionCount > 0) parts.push(`${attentionCount} disconnected`);
      if (connectingCount > 0) parts.push(`${connectingCount} connecting`);
      if (sleepingCount > 0) parts.push(`${sleepingCount} sleeping`);
    } else {
      const explicitSleeping = readSleepingPaneKeys({ kind: "saved", id: item.workspaceId }, this.win);
      const explicitSleepingCount = leafEntries(item.tree).filter((entry) => explicitSleeping.has(entry.key)).length;
      const pooled = [...this.parkedPanes.values()].filter(
        (entry) => entry.origin === "workspace" && entry.workspaceId === item.workspaceId,
      );
      if (pooled.length > 0 || explicitSleepingCount > 0) {
        let warmLive = 0;
        let cached = 0;
        let reconnecting = 0;
        let attention = 0;
        for (const entry of pooled) {
          const kind = entry.pane.cell.state().kind;
          if (entry.warm && entry.pane.live) {
            warmLive += 1;
          } else if (!entry.warm && entry.pane.controller?.isSuspended() === true) {
            cached += 1;
          } else if (isReconnectingKind(kind)) {
            reconnecting += 1;
          } else if (isAttentionKind(kind)) {
            attention += 1;
          } else if (!entry.warm && entry.pane.controller && !entry.pane.controller.isSuspended() && kind !== "live") {
            attention += 1;
          }
        }
        const cold = Math.max(0, totalLeaves - pooled.length - explicitSleepingCount);
        paneAttention = attention > 0 || reconnecting > 0;
        if (warmLive > 0) parts.push(`${warmLive} live`);
        if (cached > 0) parts.push(`${cached} cached`);
        if (explicitSleepingCount > 0) parts.push(`${explicitSleepingCount} sleeping`);
        if (reconnecting > 0) parts.push(`${reconnecting} reconnecting`);
        if (attention > 0) parts.push(`${attention} disconnected`);
        if (cold > 0 && parts.length > 0) parts.push(`${cold} idle`);
      }
    }

    if (savePart) parts.push(savePart);
    return Object.freeze({
      summary: parts.join(" · "),
      needsAttention: paneAttention || saveNeedsAttention,
      saving,
    });
  }

  private demoteWarmEntry(poolKey: string, refreshUi = true): void {
    const entry = this.parkedPanes.get(poolKey);
    if (!entry || (entry.origin !== "workspace" && entry.origin !== "tab") || !entry.warm) return;
    this.clearWarmTimer(entry);
    entry.warm = false;
    entry.pane.live = false;
    entry.pane.controller?.suspend();
    if (entry.pane.controller && !entry.pane.controller.isSuspended() && entry.pane.cell.state().kind === "live") {
      entry.pane.cell.setState(paneStateFromClose(entry.pane.lastClose ?? "attachment_failed"));
    }
    if (refreshUi && !this.torndown) {
      this.renderWorkspaceStrip();
      this.agentsMenu?.sync();
      if (this.switcherOpen) this.renderWorkspaceSwitcherList();
    }
  }

  private handlePaneTransportEnd(pane: PaneRuntime, reason: string): void {
    const isParked = this.panes.get(pane.cell.key) !== pane;
    const closeClass = classifyUnifiedClose(reason);
    if (closeClass === "internal") {
      pane.live = false;
      if (!isParked) {
        pane.cell.setState(paneStateFromClose(reason));
        this.renderPanePicker();
      }
      return;
    }
    pane.live = false;
    pane.lastClose = reason;
    if (isParked) {
      const parked = this.findParkedEntryByPane(pane);
      if (parked && parked.warm) {
        if (closeClass === "transient" || closeClass === "reattach") {
          if (parked.origin === "workspace" || parked.origin === "tab") {
            // Demote seamlessly to Cool Pool so hidden parked panes never run
            // background reconnect loops or linger on a closed/ended socket,
            // and catch up cleanly on return.
            this.demoteWarmEntry(parked.poolKey);
          } else {
            this.clearWarmTimer(parked);
            parked.warm = false;
            pane.controller?.suspend();
            if (pane.controller && !pane.controller.isSuspended() && pane.cell.state().kind === "live") {
              pane.cell.setState(paneStateFromClose(reason));
            }
          }
          return;
        }
        this.clearWarmTimer(parked);
        parked.warm = false;
        if (reason === "session_gone" || reason === "session_closed" || reason === "session_unavailable") {
          this.retireParkedEntry(parked.poolKey, parked);
        } else {
          pane.cell.setState(paneStateFromClose(reason));
        }
        if (parked.origin === "workspace" && !this.torndown) {
          this.renderWorkspaceStrip();
          if (this.switcherOpen) this.renderWorkspaceSwitcherList();
        }
        return;
      }
      pane.cell.setState(paneStateFromClose(reason));
      return;
    }
    pane.cell.setState(paneStateFromClose(reason));
    this.renderPanePicker();
    this.notifyPaneLifecycleForAgents(true);
  }

  // Demotes any Warm workspace panes whose wall-clock idle TTL elapsed while
  // timers were paused (for example across OS sleep or heavy tab throttling).
  private pruneExpiredWarmPanes(): void {
    if (this.warmIdleMs <= 0) return;
    const now = Date.now();
    let demoted = false;
    for (const [poolKey, entry] of Array.from(this.parkedPanes.entries())) {
      if ((entry.origin !== "workspace" && entry.origin !== "tab") || !entry.warm) continue;
      if (now - entry.lastUsedAt < this.warmIdleMs) continue;
      this.demoteWarmEntry(poolKey, false);
      demoted = true;
    }
    if (demoted && !this.torndown) {
      this.renderWorkspaceStrip();
      this.agentsMenu?.sync();
      if (this.switcherOpen) this.renderWorkspaceSwitcherList();
    }
  }

  // Evicts pooled panes belonging to workspaces deleted remotely so removed
  // workspaces never retain invisible open sockets or orphaned view states.
  private evictDeletedWorkspaces(authoritative: readonly WorkspaceRecord[]): void {
    const knownIds = new Set(authoritative.map((item) => item.workspaceId));
    pruneWorkspaceFontContexts(knownIds, safeLocalStorage(this.win) ?? null);
    pruneSleepingSavedWorkspaces(knownIds, this.win);
    pruneWorkspaceStacksSavedWorkspaces(knownIds, this.win);
    for (const workspaceId of Array.from(this.workspaceViewStates.keys())) {
      if (!knownIds.has(workspaceId)) {
        this.workspaceViewStates.delete(workspaceId);
      }
    }
    for (const [workspaceId, queue] of Array.from(this.saveQueues.entries())) {
      if (!knownIds.has(workspaceId) && queue.isIdle()) {
        queue.dispose();
        this.saveQueues.delete(workspaceId);
      }
    }
    const currentOwner = this.currentPoolOwnerId();
    for (const [poolKey, entry] of Array.from(this.parkedPanes.entries())) {
      if ((entry.origin !== "workspace" && entry.origin !== "tab") || !entry.workspaceId) continue;
      if (entry.workspaceId === currentOwner || entry.workspaceId.startsWith("scratch:")) continue;
      if (!knownIds.has(entry.workspaceId)) {
        this.retireParkedEntry(poolKey, entry);
      }
    }
  }

  private evictWorkspacePool(workspaceId: string): void {
    this.workspaceViewStates.delete(workspaceId);
    for (const [poolKey, entry] of Array.from(this.parkedPanes.entries())) {
      if ((entry.origin !== "workspace" && entry.origin !== "tab") || entry.workspaceId !== workspaceId) continue;
      this.retireParkedEntry(poolKey, entry);
    }
  }

  private enforceWorkspacePoolBudget(): void {
    // Tier 1: Demote oldest Warm workspace/tab panes to Cool Pool when exceeding
    // the warm live-socket budget so total live sockets stay tightly bounded.
    const warmEntries = [...this.parkedPanes.entries()]
      .filter(([, entry]) => (entry.origin === "workspace" || entry.origin === "tab") && entry.warm)
      .sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt);
    let totalWarmPanes = warmEntries.length;
    for (const [key] of warmEntries) {
      if (totalWarmPanes <= this.warmMaxPanes) break;
      this.demoteWarmEntry(key, false);
      totalWarmPanes -= 1;
    }

    // Tier 2: Enforce total Warm + Cool pooled workspace and pane caps.
    const byWorkspace = new Map<string, { lastUsedAt: number; keys: string[] }>();
    let totalWorkspacePanes = 0;
    for (const [poolKey, entry] of this.parkedPanes.entries()) {
      if ((entry.origin !== "workspace" && entry.origin !== "tab") || !entry.workspaceId) continue;
      totalWorkspacePanes += 1;
      const bucket = byWorkspace.get(entry.workspaceId) ?? { lastUsedAt: entry.lastUsedAt, keys: [] };
      bucket.lastUsedAt = Math.max(bucket.lastUsedAt, entry.lastUsedAt);
      bucket.keys.push(poolKey);
      byWorkspace.set(entry.workspaceId, bucket);
    }
    const orderedWorkspaces = [...byWorkspace.entries()].sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt);
    while (orderedWorkspaces.length > WORKSPACE_POOL_MAX_WORKSPACES) {
      const oldest = orderedWorkspaces.shift();
      if (!oldest) break;
      this.evictWorkspacePool(oldest[0]);
      totalWorkspacePanes -= oldest[1].keys.length;
    }
    if (totalWorkspacePanes > WORKSPACE_POOL_MAX_PANES) {
      const remaining = [...this.parkedPanes.values()]
        .filter((entry) => entry.origin === "workspace" || entry.origin === "tab")
        .sort((a, b) => a.lastUsedAt - b.lastUsedAt);
      for (const entry of remaining) {
        if (totalWorkspacePanes <= WORKSPACE_POOL_MAX_PANES) break;
        this.retireParkedEntry(entry.poolKey, entry);
        totalWorkspacePanes -= 1;
      }
    }
  }

  private hasRetainedSurface(pane: PaneRuntime): boolean {
    return pane.committedIncarnation !== undefined
      && pane.identity !== undefined
      && pane.committedIncarnation === pane.identity.incarnationKey;
  }

  private resumePooledPane(pane: PaneRuntime, parkedAt?: number, batchReadAfter?: () => number): void {
    if (!pane.controller || !this.paneCanAttach(pane)) return;
    const latestSnapshot = this.inventory.latest();
    if (pane.identity && latestSnapshot) {
      const latestResolved = resolveLeaf(latestSnapshot, pane.identity.selector);
      if (latestResolved.kind === "resolved" && latestResolved.identity.incarnationKey === pane.identity.incarnationKey) {
        const detail = latestResolved.session.unified?.state === "open" ? latestResolved.session.unified.detail : undefined;
        pane.projectionDetail = detail;
        pane.controller.updateProjectionDetail(pane.identity.incarnationKey, detail);
        pane.controller.updatePanePath(pane.identity.incarnationKey, resolvablePanePath(latestResolved.session), latestSnapshot.readOrder);
      }
    }
    pane.controller.setPresented(true);
    if (!pane.controller.isSuspended()) {
      if (pane.live) {
        pane.cell.setState(Object.freeze({
          kind: "live" as const,
          columns: pane.columns,
          rows: pane.rows,
          ...(pane.controlMode ? { mode: pane.controlMode } : {}),
          ...(pane.projectionDetail ? { detail: pane.projectionDetail } : {}),
        }));
      } else if (pane.cell.state().kind === "live" || pane.cell.state().kind === "catching_up") {
        // A Warm-parked pane whose recovery had already halted (e.g. burst limit
        // or terminal detach) must never return pretending to be live.
        pane.cell.setState(paneStateFromClose(pane.lastClose ?? "attachment_failed"));
      }
      return;
    }
    const retained = this.hasRetainedSurface(pane);
    pane.cell.setRetainedSurface(retained);
    // Stay honestly connecting until COMMIT so the header picker never shows a
    // green live dot before admission, while data-ws-surface="live" keeps the
    // retained terminal and folded toolbar visible with zero blanking.
    pane.cell.setState(Object.freeze({ kind: "connecting" as const, ...(pane.projectionDetail ? { detail: pane.projectionDetail } : {}) }));
    const skipSourceRemint = parkedAt !== undefined && Date.now() - parkedAt >= this.inventory.sourceBindingSkipAfterMs();
    // 0-HTTP-RTT fast path: if periodic presentation refresh already holds a
    // fresh, unconsumed control handle for this exact incarnation and xterm has
    // no queued writes ahead of resumePoint, enter attempt 1 at t=0 with
    // persea-resume. delta streaming (and single-flight CSRF refresh if needed).
    const cached = this.inventory.latest();
    if (
      pane.identity
      && pane.lastClose !== "unified_reattach"
      && pane.controller.canResumeDirectly()
      && cached
      && this.inventory.isCurrentFreshForHandles()
    ) {
      const resolved = resolveLeaf(cached, pane.identity.selector);
      if (
        resolved.kind === "resolved"
        && resolved.identity.incarnationKey === pane.identity.incarnationKey
        && resolved.session.unified?.state === "open"
        && !this.inventory.isHandleConsumed(resolved.session.handles.control)
      ) {
        const handle = resolved.session.handles.control;
        const snapshotGeneration = cached.generation;
        pane.controller.resume({
          quiet: retained,
          handle,
          snapshotGeneration,
          skipSourceRemint,
          consumeHandle: () => this.inventory.tryConsumeHandle(handle, snapshotGeneration),
        });
        return;
      }
    }
    const minInventoryGeneration = cached?.generation;
    const minInventoryReadOrder = batchReadAfter ? batchReadAfter() : nextInventoryReadOrder();
    pane.controller.resume({
      quiet: retained,
      skipSourceRemint,
      minInventoryReadOrder,
      ...(minInventoryGeneration !== undefined ? { minInventoryGeneration } : {}),
    });
  }

  private findReusablePoolEntry(
    selector: SessionSelector,
    targetIncarnation: string | undefined,
    claimedPoolKeys: ReadonlySet<string>,
  ): PooledPaneEntry | undefined {
    for (const entry of this.parkedPanes.values()) {
      if (claimedPoolKeys.has(entry.poolKey)) continue;
      const pane = entry.pane;
      if (!pane.controller || !pane.identity) continue;
      if (pane.controller.state().disposed) continue;
      if (pane.controller.capabilityMode() !== "control") continue;
      if (targetIncarnation !== undefined) {
        if (pane.identity.incarnationKey === targetIncarnation) return entry;
      } else if (sameSession(pane.identity.selector, selector)) {
        return entry;
      }
    }
    return undefined;
  }

  // Non-blocking generation-guarded navigation owner for in-place workspace
  // switching. Commits the destination layout synchronously from the cached
  // workspace record so switches paint in 0 ms: overlapping live panes survive
  // untouched, previously visited workspace panes restore from the Cool Pool
  // with their full xterm buffer + scroll anchor and resume via persea-resume.
  // delta catch-up, departing desktop saved-workspace panes suspend cleanly
  // (releasing server control leases immediately), cold leaves attach
  // concurrently, and api.list() reconciles in the background.
  async switchToWorkspace(target: WorkspaceRecord, options?: Readonly<{ fromOverlay?: boolean; focusDraftScope?: string }>): Promise<WorkspaceSwitchOutcome> {
    if (this.torndown || this.saving || !this.opened || !this.view || !this.options.workspaceAPI) return "blocked";
    this.setAgentPreviewTarget(undefined);
    this.agentsMenu?.close(false);
    // If the departing workspace's save queue is in conflict, keep the operator
    // here and surface the conflict row so one click resolves it instead of
    // leaving a silent background conflict.
    if (this.record && target.workspaceId !== this.record.workspaceId && this.saveQueues.get(this.record.workspaceId)?.isConflict()) {
      if (!options?.fromOverlay) {
        this.setWorkspaceSwitcherOpen(false);
        if (!this.editing) this.beginEditing();
        this.focusConflictControl();
      }
      return "conflict";
    }
    if (this.editing) this.finishEditing("implicit");
    if (this.savingAs) this.cancelSavingAs();
    this.setWorkspaceSwitcherOpen(false);
    if (this.record && target.workspaceId === this.record.workspaceId) return "current";

    // Pick the destination record safely: if a save queue for the destination
    // still has unacknowledged local edits (in-flight/retrying/conflict/failed),
    // keep its acknowledged base revision so we never silently skip a 409
    // against another device's newer revision.
    const destQueue = this.saveQueues.get(target.workspaceId);
    const destHasPendingWork = destQueue !== undefined && !destQueue.isIdle();
    target = destHasPendingWork
      ? destQueue.acknowledged
      : (destQueue ? mergeForwardRevision(target, destQueue.acknowledged) : target);

    const api = this.options.workspaceAPI;
    const view = this.view;
    const coarse = this.win.matchMedia?.("(pointer: coarse)").matches === true;
    const prevRecord = this.record;
    const reqGen = ++this.switchRequestGeneration;
    const savedState = this.workspaceViewStates.get(target.workspaceId);
    const useSavedState = savedState !== undefined && savedState.revision === target.revision;
    const destTree = useSavedState
      ? savedState.workingTree
      : destHasPendingWork
        ? applyStoredWeights(destQueue.desiredSnapshot.tree, readDeviceWeights(safeLocalStorage(this.win), target.workspaceId))
        : applyStoredWeights(target.tree, readDeviceWeights(safeLocalStorage(this.win), target.workspaceId));
    if (!destHasPendingWork && !useSavedState && destQueue) {
      destQueue.observeAuthoritative(target);
    }

    const verdict = validateWorkspaceTree(destTree);
    if (!verdict.ok) {
      this.setHeaderNotice(workspaceRefusalMessage(verdict.refusal));
      return "blocked";
    }

    const navGen = ++this.navigationGeneration;
    this.clearResumeTimers();
    this.wakingKeys.clear();
    this.cancelAllSleepPreviews();
    const destEntries = verdict.value;
    const cachedSnapshot = this.inventory.latest();
    const destSleepScope: SleepScope = Object.freeze({ kind: "saved", id: target.workspaceId });
    const destStacksScope: WorkspaceStacksScope = Object.freeze({ kind: "saved", id: target.workspaceId });
    let destStacks = reconcileWorkspaceStacks(destTree, readStoredWorkspaceStacks(destStacksScope, this.win));
    // If jumping directly to a waiting/selected session that is a hidden stacked
    // tab in the destination workspace, activate that tab before attaching!
    if (options?.focusDraftScope && cachedSnapshot) {
      for (const [slotKey, stack] of destStacks.entries()) {
        for (const member of stack.members) {
          const resolved = resolveLeaf(cachedSnapshot, member);
          if (resolved.kind === "resolved" && resolved.identity.incarnationKey === options.focusDraftScope) {
            const memberKey = sessionKey(member);
            if (stack.activeKey !== memberKey) {
              destStacks = activateTabInSlot(destStacks, slotKey, memberKey);
              writeStoredWorkspaceStacks(destStacksScope, destStacks, this.win);
            }
            break;
          }
        }
      }
    }
    const destSleepingKeys = readSleepingPaneKeys(destSleepScope, this.win);
    const sleepingDestSelectors: SessionSelector[] = [];

    // Save the departing workspace's working layout/focus so flipping back
    // preserves unsaved drags/splits and the designated pane.
    if (!coarse && prevRecord !== undefined && this.workingTree) {
      this.workspaceViewStates.set(prevRecord.workspaceId, Object.freeze({
        revision: prevRecord.revision,
        workingTree: this.workingTree,
        designated: this.designated,
        undoStack: Object.freeze([...this.undoStack]),
      }));
    }

    // Flush undo tombstones from the departing workspace without disturbing
    // workspace-pooled entries.
    this.flushParkedPanes("undo");
    this.stackedLeafMeta.clear();
    this.undoStack.length = 0;
    if (useSavedState && savedState.undoStack.length > 0) {
      this.undoStack.push(...savedState.undoStack);
    }

    // Match each destination slot at most once: first check explicit sleep
    // intent (sleeping panes MUST NOT inherit live/pooled controllers), then
    // match against active live panes (zero reconnect) and Warm/Cool Pool.
    const claimedOldKeys = new Set<string>();
    const claimedPoolKeys = new Set<string>();
    const activeMatches: Array<{ oldKey: string; newKey: string; pane: PaneRuntime; nextLeaf: WorkspaceLeaf; activeSel: SessionSelector }> = [];
    const poolMatches: Array<{ poolEntry: PooledPaneEntry; newKey: string; nextLeaf: WorkspaceLeaf; activeSel: SessionSelector }> = [];
    const detachedPoolMatches: Array<{ poolEntry: PooledPaneEntry; newKey: string; nextLeaf: WorkspaceLeaf; activeSel: SessionSelector }> = [];
    const matchedDestKeys = new Set<string>();

    for (const entry of destEntries) {
      const activeSel = slotActiveSelector(destStacks, entry.key) ?? entry.leaf.session;
      if (destSleepingKeys.has(entry.key)) {
        const destStack = destStacks.get(entry.key);
        if (destStack) {
          for (const member of destStack.members) sleepingDestSelectors.push(member);
        } else {
          sleepingDestSelectors.push(activeSel);
        }
        continue;
      }
      const resolved = cachedSnapshot ? resolveLeaf(cachedSnapshot, activeSel) : undefined;
      const targetIncarnation = resolved && resolved.kind === "resolved" ? resolved.identity.incarnationKey : undefined;
      let matched = false;
      for (const [oldKey, pane] of this.panes) {
        if (claimedOldKeys.has(oldKey)) continue;
        if (!pane.controller || !pane.identity) continue;
        if (pane.controller.state().disposed) continue;
        if (pane.controller.capabilityMode() !== "control") continue;
        const identityMatches = targetIncarnation !== undefined
          ? pane.identity.incarnationKey === targetIncarnation
          : sameSession(pane.identity.selector, activeSel);
        if (!identityMatches) continue;
        claimedOldKeys.add(oldKey);
        matchedDestKeys.add(entry.key);
        activeMatches.push({ oldKey, newKey: entry.key, pane, nextLeaf: entry.leaf, activeSel });
        matched = true;
        break;
      }
      if (matched) continue;
      const pooled = this.findReusablePoolEntry(activeSel, targetIncarnation, claimedPoolKeys);
      if (pooled) {
        claimedPoolKeys.add(pooled.poolKey);
        matchedDestKeys.add(entry.key);
        if (pooled.detachedHost) {
          detachedPoolMatches.push({ poolEntry: pooled, newKey: entry.key, nextLeaf: entry.leaf, activeSel });
        } else {
          poolMatches.push({ poolEntry: pooled, newKey: entry.key, nextLeaf: entry.leaf, activeSel });
        }
      }
    }

    // Retire any parked Warm/Cool entries whose session is explicitly sleeping
    // in the destination workspace, plus any unclaimed parked tabs belonging to
    // a departing scratch workspace (which cannot be switched back to).
    const departingScratchOwner = this.scratchId ? `scratch:${this.scratchId}` : undefined;
    if (sleepingDestSelectors.length > 0 || departingScratchOwner) {
      this.retireParkedMatching((entry) => {
        if (claimedPoolKeys.has(entry.poolKey)) return false;
        if (departingScratchOwner && entry.workspaceId === departingScratchOwner) return true;
        const sel = this.paneLiveSelector(entry.pane);
        return sleepingDestSelectors.some((targetSel) => sameSession(sel, targetSel));
      });
    }

    // Phase 1: Park or retire every non-surviving active pane BEFORE re-keying
    // so no old key collides with incoming keys. Healthy live desktop panes
    // park Warm (detached DOM, live socket, bounded by warmMaxPanes &
    // warmIdleMs) for 0 ms return + instant typing; non-live retained panes
    // park directly into Cool Pool (suspended, releasing leases immediately).
    // Any departing pane whose session is explicitly sleeping in the destination
    // workspace is retired immediately instead of entering Warm/Cool Pool.
    const now = Date.now();
    for (const oldKey of Array.from(this.panes.keys())) {
      if (claimedOldKeys.has(oldKey)) continue;
      const pane = this.panes.get(oldKey);
      const sleepingInDest = pane !== undefined && sleepingDestSelectors.some((targetSel) =>
        sameSession(this.paneLiveSelector(pane), targetSel),
      );
      const canCoolPool = !coarse
        && !sleepingInDest
        && prevRecord !== undefined
        && pane !== undefined
        && pane.controller !== undefined
        && !pane.controller.state().disposed
        && this.hasRetainedSurface(pane)
        && pane.controller.capabilityMode() === "control";
      if (canCoolPool && pane && pane.controller && pane.identity) {
        const poolKey = `${pane.identity.incarnationKey}#${++this.poolSequence}`;
        const canWarmPool = pane.live
          && !pane.controller.isSuspended()
          && this.warmMaxPanes > 0
          && this.warmIdleMs > 0;
        pane.controller.setPresented(false);
        pane.controller.cancelPendingAuthority();
        if (!canWarmPool) {
          pane.controller.suspend();
          pane.live = false;
        }
        if (view.parkCell(oldKey, poolKey)) {
          const entry: PooledPaneEntry = {
            poolKey,
            origin: "workspace",
            workspaceId: prevRecord.workspaceId,
            pane,
            lastUsedAt: now,
            warm: canWarmPool,
          };
          if (canWarmPool) {
            entry.warmTimer = this.win.setTimeout(() => this.demoteWarmEntry(poolKey), this.warmIdleMs);
          }
          this.parkedPanes.set(poolKey, entry);
          this.panes.delete(oldKey);
          continue;
        }
      }
      view.retireCell(oldKey);
      this.panes.delete(oldKey);
    }

    // Phase 2: Cycle-safe two-phase re-key of surviving live panes, then
    // restore matched Warm/Cool Pool panes.
    view.setZoomed(undefined);
    view.rekeyCells(activeMatches.map(({ oldKey, newKey, nextLeaf }) => ({ oldKey, newKey, nextLeaf })));
    const previousDesignated = this.designated;
    let nextDesignated: string | undefined;
    for (const { oldKey } of activeMatches) this.panes.delete(oldKey);
    for (const { oldKey, newKey, pane, nextLeaf, activeSel } of activeMatches) {
      // Cancel any in-flight session switch, takeover claim, or width refit
      // started in the departing workspace so a reused controller cannot switch
      // the destination slot to a different session after the workspace changes.
      pane.controller?.cancelPendingAuthority();
      pane.leaf = nextLeaf;
      pane.activeSession = activeSel;
      pane.cell.setActiveSession(activeSel);
      this.panes.set(newKey, pane);
      if (previousDesignated === oldKey) nextDesignated = newKey;
    }

    const restoredPooledPanes: Array<{ pane: PaneRuntime; parkedAt: number }> = [];
    for (const { poolEntry, newKey, nextLeaf, activeSel } of poolMatches) {
      this.clearWarmTimer(poolEntry);
      this.parkedPanes.delete(poolEntry.poolKey);
      const restoredCell = view.restoreParkedCell(poolEntry.poolKey, newKey, nextLeaf);
      if (!restoredCell) {
        poolEntry.pane.controller?.dispose("retired");
        matchedDestKeys.delete(newKey);
        continue;
      }
      const pane = poolEntry.pane;
      pane.leaf = nextLeaf;
      pane.activeSession = activeSel;
      pane.cell.setActiveSession(activeSel);
      this.panes.set(newKey, pane);
      restoredPooledPanes.push({ pane, parkedAt: poolEntry.lastUsedAt });
    }

    this.enforceWorkspacePoolBudget();

    // Phase 3: Commit destination layout, metadata, URL, and focus synchronously,
    // preserving scroll anchors across DOM moves, then present & resume restored
    // Cool Pool and still-suspended active-match panes once destination workspace
    // ownership is fully committed.
    this.updateViewPreservingScroll(destTree);
    this.workingTree = destTree;
    this.stacks = destStacks;
    this.scratchId = undefined;
    this.record = target;
    this.workspaceName = target.name;
    this.upsertWorkspaceRecord(target);
    this.setWorkspaceDocumentTitle(`${target.name} · Persea Terminal`);
    this.updateWorkspaceLocation(target.name, "push");
    this.quickShellDrawer?.setWorkspaceScope(this.currentQuickShellScope());
    this.notesDrawer?.setWorkspaceContextLabel(target.name);
    for (const { poolEntry, newKey, nextLeaf, activeSel } of detachedPoolMatches) {
      this.clearWarmTimer(poolEntry);
      this.parkedPanes.delete(poolEntry.poolKey);
      const cell = view.cell(newKey);
      const controller = poolEntry.pane.controller;
      if (!cell || !controller || controller.state().disposed) {
        controller?.dispose("retired");
        matchedDestKeys.delete(newKey);
        continue;
      }
      cell.setActiveSession(activeSel);
      const pane: PaneRuntime = {
        cell,
        leaf: nextLeaf,
        activeSession: activeSel,
        controller,
        identity: poolEntry.pane.identity,
        committedIncarnation: poolEntry.pane.committedIncarnation,
        columns: poolEntry.pane.columns,
        rows: poolEntry.pane.rows,
        live: poolEntry.pane.live,
        controlMode: poolEntry.pane.controlMode,
        adoptAttempts: 0,
        lastClose: poolEntry.pane.lastClose,
        transportGeneration: poolEntry.pane.transportGeneration,
        projectionDetail: poolEntry.pane.projectionDetail,
      };
      this.panes.set(newKey, pane);
      controller.reparentTo(cell.mount, true);
      controller.setHostPolicy(this.paneHostPolicy(pane), cachedSnapshot?.generation);
      cell.setRetainedSurface(this.hasRetainedSurface(pane));
      restoredPooledPanes.push({ pane, parkedAt: poolEntry.lastUsedAt });
    }
    const nextFontContext = this.currentFontScopeContext();
    let switchBatchReadAfter: number | undefined;
    const sharedBatchReadAfter = (): number => (switchBatchReadAfter ??= nextInventoryReadOrder());
    for (const { pane } of activeMatches) {
      pane.controller?.setFontScopeContext(nextFontContext);
      if (pane.controller?.isSuspended()) {
        try {
          this.resumePooledPane(pane, this.lastSuspendedAt, sharedBatchReadAfter);
        } catch {
          pane.cell.setState(Object.freeze({ kind: "failed", reason: "attach_failed" }));
        }
      } else if (pane.controller && !pane.controller.isPresented()) {
        pane.controller.setPresented(true);
      }
    }
    for (const { pane, parkedAt } of restoredPooledPanes) {
      pane.controller?.setFontScopeContext(nextFontContext);
      try {
        this.resumePooledPane(pane, parkedAt, sharedBatchReadAfter);
      } catch {
        pane.cell.setState(Object.freeze({ kind: "failed", reason: "attach_failed" }));
      }
    }

    // Reserve every unmatched cold destination slot synchronously before async attach.
    const freshCached = cachedSnapshot && this.inventory.isCurrentFreshForHandles()
      ? cachedSnapshot
      : undefined;
    const newTargets: Array<{ entry: LeafEntry; pane: PaneRuntime }> = [];
    const sleepingTargets: PaneRuntime[] = [];
    for (const entry of destEntries) {
      if (matchedDestKeys.has(entry.key)) continue;
      const cell = view.cell(entry.key);
      if (!cell) continue;
      const activeSel = slotActiveSelector(destStacks, entry.key) ?? entry.leaf.session;
      cell.setActiveSession(activeSel);
      const pane: PaneRuntime = { cell, leaf: entry.leaf, activeSession: activeSel, columns: 0, rows: 0, live: false, adoptAttempts: 0, transportGeneration: 0 };
      this.panes.set(entry.key, pane);
      if (destSleepingKeys.has(entry.key)) {
        sleepingTargets.push(pane);
        this.syncPaneIdentity(pane, cachedSnapshot);
        this.hydrateSleepingPane(pane, cachedSnapshot, navGen, false);
        continue;
      }
      const cachedResolved = freshCached ? resolveLeaf(freshCached, activeSel) : undefined;
      if (cachedResolved && cachedResolved.kind === "resolved" && cachedResolved.session.unified?.state === "open") {
        cell.setState(Object.freeze({ kind: "connecting" as const, ...(cachedResolved.session.unified.detail ? { detail: cachedResolved.session.unified.detail } : {}) }));
      } else {
        cell.setState(Object.freeze({ kind: "resolving" }));
      }
      newTargets.push({ entry, pane });
    }
    const focusDraftScope = options?.focusDraftScope;
    let requestedFocusKey: string | undefined;
    if (focusDraftScope) {
      for (const [key, pane] of this.panes) {
        if (pane.identity?.incarnationKey === focusDraftScope) {
          requestedFocusKey = key;
          break;
        }
      }
      if (!requestedFocusKey && cachedSnapshot) {
        for (const entry of destEntries) {
          const activeSel = slotActiveSelector(destStacks, entry.key) ?? entry.leaf.session;
          const resolved = resolveLeaf(cachedSnapshot, activeSel);
          if (resolved.kind === "resolved" && resolved.identity.incarnationKey === focusDraftScope && this.panes.has(entry.key)) {
            requestedFocusKey = entry.key;
            break;
          }
        }
      }
    }
    const preferredDesignated = useSavedState && savedState.designated && this.panes.has(savedState.designated)
      ? savedState.designated
      : undefined;
    this.designated = requestedFocusKey ?? preferredDesignated ?? nextDesignated ?? destEntries.find((e) => !destSleepingKeys.has(e.key))?.key ?? destEntries[0]?.key;
    this.setHeaderNotice("");
    this.syncAllPaneIdentities(cachedSnapshot);
    this.syncSleepPresentation();
    this.applyFocusMarks();
    this.renderWorkspaceStrip();
    this.renderPanePicker();
    this.agentsMenu?.sync();
    if (this.designated && !this.fileDrawer?.containsFocus() && !this.quickShellDrawer?.containsFocus() && !this.dashboardOverlay?.isOpen) {
      const designatedPane = this.panes.get(this.designated);
      const focusTerminal = !coarse && (
        Boolean(designatedPane?.live)
        || (designatedPane?.cell.element.dataset.wsSurface === "live"
          && designatedPane?.controller?.capabilityMode() === "control")
      );
      this.focusPane(this.designated, focusTerminal);
    }
    this.dashboardOverlay?.syncContext();
    if (requestedFocusKey) {
      const requestedPane = this.panes.get(requestedFocusKey);
      if (requestedPane && requestedPane.cell.state().kind === "sleeping") {
        void this.wakePane(requestedPane, focusDraftScope);
      }
    }

    // Phase 4: Attach cold leaves concurrently and reconcile workspace list in
    // the background without blocking the visual switch.
    const attachWork = newTargets.length > 0
      ? this.attachAddedEntries(newTargets, navGen)
      : Promise.resolve();
    const listReconcile = this.listWorkspacesCoalesced(api).then((listResult) => {
      if (this.torndown || reqGen !== this.switchRequestGeneration || navGen !== this.navigationGeneration || this.savingAs) return;
      this.workspacesList = this.mergeForwardWorkspaceList(listResult.items);
      this.evictDeletedWorkspaces(listResult.items);
      if (this.isQueueBusy(target.workspaceId)) {
        this.renderWorkspaceStrip();
        if (this.switcherOpen) this.renderWorkspaceSwitcherList();
        return;
      }
      const listed = this.workspacesList.find((candidate) => candidate.workspaceId === target.workspaceId);
      if (!listed) {
        this.setHeaderNotice("That workspace is no longer available.");
        this.renderWorkspaceStrip();
        return;
      }
      this.adoptListedRecord(listed);
    }).catch(() => { /* keep cached workspace list on transient failure */ });

    await Promise.all([attachWork, listReconcile]);
    if (this.torndown || navGen !== this.navigationGeneration) return "switched";
    this.renderWorkspaceStrip();
    this.renderPanePicker();
    this.dashboardOverlay?.syncContext();
    return "switched";
  }

  // Shows a saved workspace as the server has it now, if it is the open one.
  private adoptListedRecord(listed: WorkspaceRecord): void {
    // Revisions only move forward: ignore stale list snapshots from before a save acked,
    // and NEVER advance this.record or queue.ack without also reconciling the live view
    // so unsaved local edits or an active Edit session still trigger 409 on remote edits.
    const authoritative = this.record && this.record.workspaceId === listed.workspaceId
      ? mergeForwardRevision(this.record, listed)
      : listed;
    const hadLocalUnsaved = this.hasUnsavedStructuralChanges();
    const changedRemotely = authoritative.revision > (this.record?.revision ?? 0);
    if (changedRemotely && (hadLocalUnsaved || this.editing)) {
      this.renderWorkspaceStrip();
      if (this.switcherOpen) this.renderWorkspaceSwitcherList();
      return;
    }
    const q = this.saveQueues.get(authoritative.workspaceId);
    if (q && q.isIdle()) q.observeAuthoritative(authoritative);
    const renamedRemotely = authoritative.name !== this.record?.name;
    this.record = authoritative;
    this.workspaceName = authoritative.name;
    this.notesDrawer?.setWorkspaceContextLabel(authoritative.name);
    this.setWorkspaceDocumentTitle(`${authoritative.name} · Persea Terminal`);
    if (renamedRemotely) this.updateWorkspaceLocation(authoritative.name, "replace");
    if (changedRemotely) {
      // Remote layout replaces local history so Undo can never overwrite another device's change.
      this.undoStack.length = 0;
      const reconciledTree = applyStoredWeights(authoritative.tree, readDeviceWeights(safeLocalStorage(this.win), authoritative.workspaceId));
      if (validateWorkspaceTree(reconciledTree).ok) {
        this.applyLiveTree(reconciledTree, false);
      }
    }
    this.renderWorkspaceStrip();
    this.renderPanePicker();
    if (this.switcherOpen) this.renderWorkspaceSwitcherList();
  }

  private async refreshOpenWorkspaceFromServer(): Promise<void> {
    const api = this.options.workspaceAPI;
    const record = this.record;
    if (this.torndown || !api || !record || this.editing || this.savingAs || this.isScratch()) return;
    if (this.isQueueBusy(record.workspaceId)) return;
    const startNavGen = this.navigationGeneration;
    try {
      const listResult = await this.listWorkspacesCoalesced(api);
      if (this.torndown || startNavGen !== this.navigationGeneration || this.editing || this.savingAs) return;
      this.workspacesList = this.mergeForwardWorkspaceList(listResult.items);
      this.evictDeletedWorkspaces(listResult.items);
      if (!this.record || this.record.workspaceId !== record.workspaceId || this.isQueueBusy(record.workspaceId)) {
        this.renderWorkspaceStrip();
        if (this.switcherOpen) this.renderWorkspaceSwitcherList();
        return;
      }
      const listed = this.workspacesList.find((candidate) => candidate.workspaceId === record.workspaceId);
      if (listed) this.adoptListedRecord(listed);
    } catch {
      // Passive foreground refresh stays silent on transient network faults.
    }
  }

  // Starts a new tab-scoped #scratch=<id> workspace from the active pane
  // without reconnecting its WebSocket or emitting any resize.
  private startNewScratch(): void {
    if (this.torndown || this.saving || !this.opened || !this.view || !this.options.workspaceAPI) return;
    if (this.editing) this.finishEditing("implicit");
    if (this.savingAs) this.cancelSavingAs();
    this.setWorkspaceSwitcherOpen(false);
    const view = this.view;
    const activePane = (this.designated ? this.panes.get(this.designated) : undefined)
      ?? [...this.panes.values()].find((pane) => pane.controller && !pane.controller.state().disposed)
      ?? this.panes.values().next().value;
    if (!activePane) return;
    const selector = this.paneLiveSelector(activePane);
    const nextLeaf = leaf(selector);
    const nextKey = sessionKey(selector);
    const nextTree: WorkspaceNode = nextLeaf;
    const nextScratchId = generateScratchId(this.win);
    const departingScratchOwner = this.scratchId ? `scratch:${this.scratchId}` : undefined;
    this.switchRequestGeneration += 1;
    this.navigationGeneration += 1;
    this.clearResumeTimers();
    this.flushParkedPanes("undo");
    this.stackedLeafMeta.clear();
    if (departingScratchOwner) this.evictWorkspacePool(departingScratchOwner);
    this.undoStack.length = 0;

    const surviving = activePane.controller && !activePane.controller.state().disposed;
    const oldKey = activePane.cell.key;
    for (const key of Array.from(this.panes.keys())) {
      if (surviving && key === oldKey) continue;
      view.retireCell(key);
      this.panes.delete(key);
    }
    this.setWorkspaceZoom(undefined);
    if (surviving) {
      activePane.controller?.cancelPendingAuthority();
      view.rekeyCells([{ oldKey, newKey: nextKey, nextLeaf }]);
      this.panes.delete(oldKey);
      activePane.leaf = nextLeaf;
      activePane.activeSession = nextLeaf.session;
      activePane.cell.setActiveSession(nextLeaf.session);
      this.panes.set(nextKey, activePane);
    }
    this.updateViewPreservingScroll(nextTree);
    if (surviving && activePane.controller) {
      if (activePane.controller.isSuspended()) {
        try {
          this.resumePooledPane(activePane, this.lastSuspendedAt);
        } catch {
          activePane.cell.setState(Object.freeze({ kind: "failed", reason: "attach_failed" }));
        }
      } else if (!activePane.controller.isPresented()) {
        activePane.controller.setPresented(true);
      }
    }
    this.workingTree = nextTree;
    this.stacks = reconcileWorkspaceStacks(nextTree);
    this.record = undefined;
    this.scratchId = nextScratchId;
    this.renderAllSlotTabs();
    this.workspaceName = "Scratch workspace";
    this.quickShellDrawer?.setWorkspaceScope(this.currentQuickShellScope());
    this.notesDrawer?.setWorkspaceContextLabel(undefined);
    if (surviving) {
      activePane.controller?.setFontScopeContext(this.currentFontScopeContext(), { carry: true });
    }
    const persisted = writeScratchArrangement(safeSessionStorage(this.win), nextScratchId, nextTree);
    this.setWorkspaceDocumentTitle("Scratch workspace · Persea Terminal");
    this.updateScratchLocation(nextScratchId, "push");
    if (!surviving) {
      const cell = view.cell(nextKey);
      if (cell) {
        const pane: PaneRuntime = { cell, leaf: nextLeaf, activeSession: nextLeaf.session, columns: 0, rows: 0, live: false, adoptAttempts: 0, transportGeneration: 0 };
        this.panes.set(nextKey, pane);
        cell.setState(Object.freeze({ kind: "resolving" }));
        void this.attachAddedEntries([{ entry: leafEntries(nextTree)[0]!, pane }], this.navigationGeneration);
      }
    }
    this.designated = nextKey;
    this.setHeaderNotice(persisted ? "" : "Temporary layout could not be saved in this tab; use Save as workspace to keep it.");
    this.applyFocusMarks();
    this.renderWorkspaceStrip();
    this.renderPanePicker();
    this.switcherTrigger?.focus({ preventScroll: true });
  }

  // Keep the editor in the top layer at every viewport size so a docked
  // Quick Shell or side drawer can never paint over it, including on narrow
  // touch tablets or across resizes while editing.
  private showEditorSurface(editor: HTMLElement): void {
    showHeaderMenu(editor);
  }

  // A drawer that opens enters the top layer above every menu already there.
  // Menus close; the editor can hold a name or note that is not saved yet, so
  // it stays open and moves back on top. So does every menu if the drawer came
  // late and leaves the operator where they are.
  private yieldHeaderMenusToDrawer(takesFocus = true): void {
    if (!takesFocus) {
      for (const menu of document.querySelectorAll<HTMLElement>("[data-header-menu-layer]")) raiseHeaderMenu(menu);
      return;
    }
    this.agentsMenu?.close(false);
    this.closeUsagePopover();
    if (this.switcherOpen) this.setWorkspaceSwitcherOpen(false);
    if (this.pickerOverlayOpen) {
      this.pickerOverlayOpen = false;
      this.syncPanePickerVisibility();
    }
    for (const pane of this.panes.values()) pane.controller?.closeHeaderMenus();
    if (this.editor) raiseHeaderMenu(this.editor);
  }

  private beginSavingAs(): void {
    if (!this.isScratch() || this.saving || this.savingAs || !this.options.workspaceAPI || !this.editor) return;
    const tree = this.workingTree ?? this.view?.tree();
    if (!tree) return;
    // Cancel any pending workspace switch so a slow navigation response can
    // never race or paint over the Save as workspace drawer.
    this.switchRequestGeneration += 1;
    this.agentsMenu?.close(false);
    this.setWorkspaceSwitcherOpen(false);
    this.savingAs = true;
    this.saveAsName = this.suggestScratchWorkspaceName(tree);
    this.setHeaderNotice("");
    this.renderPanePicker();
    this.renderSaveAsBar();
  }

  private cancelSavingAs(): void {
    if (!this.savingAs || this.saving) return;
    this.savingAs = false;
    this.saveAsName = undefined;
    if (this.editor) {
      hideHeaderMenu(this.editor);
      this.editor.replaceChildren();
    }
    this.renderPanePicker();
  }

  private renderSaveAsBar(): void {
    const editor = this.editor;
    const tree = this.workingTree ?? this.view?.tree();
    if (!editor || !tree || !this.isScratch()) return;
    this.showEditorSurface(editor);
    editor.setAttribute("aria-label", "Save scratch as workspace");

    const bar = element("div", "ws-editor__bar");
    const heading = element("h2", "ws-editor__heading", "Save scratch as workspace");
    const nameLabel = element("label", "ws-editor__field", "Workspace name");
    const nameInput = element("input", "ws-editor__input");
    nameInput.name = "workspace_name";
    nameInput.maxLength = WORKSPACE_NAME_MAX_LENGTH;
    nameInput.autocomplete = "off";
    nameInput.placeholder = "Workspace name";
    nameInput.value = this.saveAsName ?? this.suggestScratchWorkspaceName(tree);
    nameInput.addEventListener("input", () => {
      if (this.saving) return;
      this.saveAsName = nameInput.value;
    });
    nameLabel.append(nameInput);

    const status = element("output", "ws-editor__status");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    this.editorStatus = status;

    const saveBtn = element("button", "ws-editor__save", "Save");
    saveBtn.type = "button";
    saveBtn.disabled = this.saving;
    saveBtn.addEventListener("click", () => { void this.commitSaveAs(nameInput, saveBtn, cancelBtn, status); });

    const cancelBtn = element("button", "ws-editor__cancel", "Cancel");
    cancelBtn.type = "button";
    cancelBtn.disabled = this.saving;
    cancelBtn.addEventListener("click", () => this.cancelSavingAs());

    nameInput.addEventListener("keydown", (event) => {
      if (this.saving || event.key !== "Enter" || event.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      void this.commitSaveAs(nameInput, saveBtn, cancelBtn, status);
    });

    const actions = element("div", "ws-editor__actions");
    actions.append(saveBtn, cancelBtn);
    bar.append(heading, nameLabel, actions);
    editor.replaceChildren(bar, status);
    nameInput.focus({ preventScroll: true });
    nameInput.select();
  }

  private async commitSaveAs(
    nameInput: HTMLInputElement,
    saveBtn: HTMLButtonElement,
    cancelBtn: HTMLButtonElement,
    status: HTMLElement,
  ): Promise<void> {
    if (this.saving || !this.isScratch() || this.torndown) return;
    const api = this.options.workspaceAPI;
    const tree = this.workingTree ?? this.view?.tree();
    const scratchId = this.scratchId;
    if (!api || !tree || !scratchId) return;
    const trimmed = nameInput.value.trim();
    if (boundedWorkspaceName(trimmed) !== trimmed) {
      status.textContent = "Enter a valid workspace name.";
      nameInput.focus({ preventScroll: true });
      return;
    }
    this.saving = true;
    this.switchRequestGeneration += 1;
    this.setSavingInteractionLock(true);
    const navGen = this.navigationGeneration;
    nameInput.disabled = true;
    saveBtn.disabled = true;
    cancelBtn.disabled = true;
    if (this.saveAsButton) this.saveAsButton.disabled = true;
    status.textContent = "Saving workspace…";
    let saved = false;
    try {
      const created = await api.create(trimmed, tree);
      const promotedFontContext = workspaceFontContext(created.workspaceId);
      migrateTerminalFontContext(scratchFontContext(scratchId), promotedFontContext, {
        sourceStorage: safeSessionStorage(this.win) ?? null,
        targetStorage: safeLocalStorage(this.win) ?? null,
      });
      migrateSleepingPanePreferences({ kind: "scratch", id: scratchId }, { kind: "saved", id: created.workspaceId }, this.win);
      const stacksMigrated = migrateWorkspaceStacks({ kind: "scratch", id: scratchId }, { kind: "saved", id: created.workspaceId }, this.win);
      if (this.torndown || navGen !== this.navigationGeneration || this.scratchId !== scratchId) return;
      if (!stacksMigrated) {
        this.setHeaderNotice("Saved workspace, but local stacked tabs could not be persisted in browser storage.");
      }
      writeScratchArrangement(safeSessionStorage(this.win), scratchId, undefined);
      this.scratchId = undefined;
      this.record = created;
      const oldScratchOwner = `scratch:${scratchId}`;
      for (const entry of this.parkedPanes.values()) {
        if (entry.workspaceId === oldScratchOwner) {
          entry.workspaceId = created.workspaceId;
        }
      }
      void this.quickShellDrawer?.migrateWorkspaceScope(`scratch:${scratchId}`, `ws:${created.workspaceId}`);
      for (const pane of this.panes.values()) {
        pane.controller?.setFontScopeContext(promotedFontContext, { carry: true });
      }
      this.workspaceName = created.name;
      this.notesDrawer?.setWorkspaceContextLabel(created.name);
      this.upsertWorkspaceRecord(created);
      this.savingAs = false;
      this.saveAsName = undefined;
      this.undoStack.length = 0;
      this.editSession = undefined;
      this.flushParkedPanes("undo");
      if (this.editor) {
        hideHeaderMenu(this.editor);
        this.editor.replaceChildren();
      }
      this.setWorkspaceDocumentTitle(`${created.name} · Persea Terminal`);
      this.updateWorkspaceLocation(created.name, "replace");
      this.setHeaderNotice("");
      this.renderWorkspaceStrip();
      this.renderPanePicker();
      saved = true;
    } catch (error) {
      if (this.torndown || navGen !== this.navigationGeneration || this.scratchId !== scratchId) return;
      if (error instanceof WorkspaceAPIError && error.code === "conflict") {
        status.textContent = "That workspace name is already in use. Choose another name.";
      } else {
        const copy = workspaceAPIMessage(error, "saved");
        status.textContent = `${copy.headline}. ${copy.detail} (${copy.code})`;
      }
      nameInput.disabled = false;
      saveBtn.disabled = false;
      cancelBtn.disabled = false;
      nameInput.focus({ preventScroll: true });
    } finally {
      if (navGen === this.navigationGeneration) {
        this.saving = false;
        this.setSavingInteractionLock(false);
        if (this.saveAsButton) this.saveAsButton.disabled = false;
        this.renderPanePicker();
        if (saved) this.switcherTrigger?.focus({ preventScroll: true });
      }
    }
  }

  private currentSleepScope(): SleepScope | undefined {
    if (this.record) return Object.freeze({ kind: "saved" as const, id: this.record.workspaceId });
    if (this.scratchId) return Object.freeze({ kind: "scratch" as const, id: this.scratchId });
    return undefined;
  }

  private isKeySleeping(key: string): boolean {
    if (this.wakingKeys.has(key)) return false;
    return readSleepingPaneKeys(this.currentSleepScope(), this.win).has(key);
  }

  private paneIsActive(pane: PaneRuntime, navGen?: number): boolean {
    if (this.torndown || this.panes.get(pane.cell.key) !== pane) return false;
    return navGen === undefined || navGen === this.navigationGeneration;
  }

  private paneCanAttach(pane: PaneRuntime, navGen?: number): boolean {
    return this.paneIsActive(pane, navGen) && !this.isKeySleeping(pane.cell.key);
  }

  private cancelSleepPreviewForKey(key: string): void {
    const abort = this.sleepPreviewAborts.get(key);
    if (abort) {
      abort.abort();
      this.sleepPreviewAborts.delete(key);
    }
    for (let i = this.sleepPreviewQueue.length - 1; i >= 0; i -= 1) {
      if (this.sleepPreviewQueue[i]!.key === key) this.sleepPreviewQueue.splice(i, 1);
    }
  }

  private cancelAllSleepPreviews(): void {
    for (const abort of this.sleepPreviewAborts.values()) abort.abort();
    this.sleepPreviewAborts.clear();
    this.sleepPreviewQueue.length = 0;
    if (this.sleepPreviewTimer !== undefined) {
      this.win.clearTimeout(this.sleepPreviewTimer);
      this.sleepPreviewTimer = undefined;
    }
  }

  private resolveSleepPreviewTarget(pane: PaneRuntime, snapshot?: InventorySnapshot): SessionPreviewTarget | undefined {
    const snap = snapshot ?? this.inventory.latest();
    if (snap) {
      const resolved = resolveLeaf(snap, pane.activeSession);
      if (resolved.kind === "resolved") {
        const target: SessionPreviewTarget = Object.freeze({
          realm: resolved.session.realm,
          server: resolved.session.server,
          sessionId: resolved.session.sessionId,
        });
        pane.sleepTarget = target;
        return target;
      }
      if (resolved.kind === "missing") {
        pane.sleepTarget = undefined;
        return undefined;
      }
    }
    return pane.sleepTarget;
  }

  private existingSleepFrame(pane: PaneRuntime): SleepSnapshotFrame | undefined {
    const state = pane.cell.state();
    if (state.kind !== "sleeping") return undefined;
    if (state.frame) return state.frame;
    return state.preview ? sleepFrameFromPreview(state.preview) : undefined;
  }

  private applySharedPreviewCacheUpdate(cacheKey: string, preview: SessionPreview, fetchedAt: number): void {
    if (this.torndown) return;
    let frame: SleepSnapshotFrame | undefined;
    for (const pane of this.panes.values()) {
      const cur = pane.cell.state();
      if (cur.kind !== "sleeping" || cur.waking) continue;
      const target = this.resolveSleepPreviewTarget(pane);
      if (!target || previewCacheKey(target) !== cacheKey) continue;
      const existing = this.existingSleepFrame(pane);
      if (existing && existing.capturedAt > preview.capturedAt) continue;
      frame ??= sleepFrameFromPreview(preview);
      this.sleepPreviewFetchedAt.set(pane.cell.key, fetchedAt);
      // Deduplicate by memoized frame identity so a pane's own fetch never
      // re-renders the DOM twice, while concurrent shared-cache updates (e.g.
      // Dashboard preview refresh) still update cells whose own fetch is pending.
      if (existing === frame) continue;
      pane.cell.setState(Object.freeze({ kind: "sleeping", frame, loading: cur.loading === true }));
    }
  }

  private hydrateSleepingPane(
    pane: PaneRuntime,
    snapshot: InventorySnapshot | undefined,
    navGen: number,
    forceRefresh: boolean,
    immediate = false,
  ): void {
    if (!this.paneIsActive(pane, navGen) || !this.isKeySleeping(pane.cell.key)) return;
    this.syncPaneIdentity(pane, snapshot);
    const target = this.resolveSleepPreviewTarget(pane, snapshot);
    const existingFrame = this.existingSleepFrame(pane);
    if (!target) {
      const snap = snapshot ?? this.inventory.latest();
      if (!snap) {
        pane.cell.setState(Object.freeze({ kind: "sleeping", ...(existingFrame ? { frame: existingFrame } : {}), loading: true }));
        this.enqueueSleepPreview(pane, navGen, forceRefresh, immediate);
        return;
      }
      const resolved = resolveLeaf(snap, pane.activeSession);
      const msg = resolved.kind === "missing"
        ? "This session is not running."
        : resolved.kind === "realm_unavailable"
          ? "This realm is unreachable."
          : "Preview unavailable.";
      this.sleepPreviewFetchedAt.set(pane.cell.key, Date.now());
      pane.cell.setState(Object.freeze({
        kind: "sleeping",
        ...(existingFrame ? { frame: existingFrame } : {}),
        loading: false,
        error: msg,
      }));
      return;
    }
    const cached = getCachedSessionPreview(target);
    const bestFrame = existingFrame ?? (cached ? sleepFrameFromPreview(cached.preview) : undefined);
    const now = Date.now();
    const isFresh = cached !== undefined && (now - cached.fetchedAt) < SLEEP_PREVIEW_STALE_MS;
    if (cached) {
      this.sleepPreviewFetchedAt.set(pane.cell.key, cached.fetchedAt);
    }
    if (!forceRefresh && isFresh && cached) {
      pane.cell.setState(Object.freeze({ kind: "sleeping", frame: sleepFrameFromPreview(cached.preview), loading: false }));
      return;
    }
    pane.cell.setState(Object.freeze({
      kind: "sleeping",
      ...(bestFrame ? { frame: bestFrame } : {}),
      loading: true,
    }));
    this.enqueueSleepPreview(pane, navGen, forceRefresh, immediate);
  }

  private enqueueSleepPreview(pane: PaneRuntime, navGen: number, force: boolean, immediate: boolean): void {
    const key = pane.cell.key;
    const existingIdx = this.sleepPreviewQueue.findIndex((item) => item.key === key);
    if (existingIdx >= 0) {
      const merged = { key, pane, force: force || this.sleepPreviewQueue[existingIdx]!.force, navGen };
      if (immediate) {
        this.sleepPreviewQueue.splice(existingIdx, 1);
        this.sleepPreviewQueue.unshift(merged);
      } else {
        this.sleepPreviewQueue[existingIdx] = merged;
      }
    } else if (immediate) {
      this.sleepPreviewQueue.unshift({ key, pane, force, navGen });
    } else {
      this.sleepPreviewQueue.push({ key, pane, force, navGen });
    }
    if (immediate) {
      if (this.sleepPreviewTimer !== undefined) {
        this.win.clearTimeout(this.sleepPreviewTimer);
        this.sleepPreviewTimer = undefined;
      }
      void this.drainSleepPreviewQueue();
      return;
    }
    if (this.sleepPreviewTimer === undefined && this.sleepPreviewInFlight === 0) {
      this.sleepPreviewTimer = this.win.setTimeout(() => {
        this.sleepPreviewTimer = undefined;
        void this.drainSleepPreviewQueue();
      }, 60);
    }
  }

  private async drainSleepPreviewQueue(): Promise<void> {
    if (this.torndown || this.suspendedAt !== undefined || this.sleepPreviewQueue.length === 0) return;
    const item = this.sleepPreviewQueue.shift()!;
    const { key, pane, force, navGen } = item;
    this.sleepPreviewInFlight += 1;
    try {
      if (this.paneIsActive(pane, navGen) && this.isKeySleeping(key)) {
        const expectedMountToken = pane.mountToken;
        const expectedMemberKey = sessionKey(pane.activeSession);
        const stillSameSleepingMember = (): boolean =>
          this.paneIsActive(pane, navGen)
          && this.isKeySleeping(key)
          && pane.mountToken === expectedMountToken
          && sessionKey(pane.activeSession) === expectedMemberKey;
        let snap = this.inventory.latest();
        let target = this.resolveSleepPreviewTarget(pane, snap);
        if (!target && !snap) {
          try {
            snap = await this.inventory.snapshot(undefined, -1);
            if (!stillSameSleepingMember()) return;
            this.syncAllPaneIdentities(snap);
            target = this.resolveSleepPreviewTarget(pane, snap);
          } catch {
            target = undefined;
          }
        }
        if (!stillSameSleepingMember()) return;
        if (!target) {
          const prevFrame = this.existingSleepFrame(pane);
          this.sleepPreviewFetchedAt.set(key, Date.now());
          pane.cell.setState(Object.freeze({
            kind: "sleeping",
            ...(prevFrame ? { frame: prevFrame } : {}),
            loading: false,
            error: "This session is not running.",
          }));
        } else {
          const cached = !force ? getCachedSessionPreview(target, SLEEP_PREVIEW_STALE_MS) : undefined;
          if (cached) {
            this.sleepPreviewFetchedAt.set(key, cached.fetchedAt);
            pane.cell.setState(Object.freeze({ kind: "sleeping", frame: sleepFrameFromPreview(cached.preview), loading: false }));
          } else {
            this.sleepPreviewAborts.get(key)?.abort();
            const abort = new AbortController();
            this.sleepPreviewAborts.set(key, abort);
            const frameBeforeFetch = this.existingSleepFrame(pane);
            const fetchedAtBeforeFetch = this.sleepPreviewFetchedAt.get(key) ?? 0;
            try {
              const outcome = await fetchSessionPreview(target, abort.signal);
              if (this.sleepPreviewAborts.get(key) === abort) this.sleepPreviewAborts.delete(key);
              if (!stillSameSleepingMember()) return;
              const prevFrame = this.existingSleepFrame(pane);
              if (outcome.ok) {
                const nextFrame = sleepFrameFromPreview(outcome.preview);
                const keepNewerConcurrent = prevFrame !== undefined
                  && prevFrame !== nextFrame
                  && prevFrame.capturedAt > nextFrame.capturedAt;
                if (!keepNewerConcurrent) {
                  this.sleepPreviewFetchedAt.set(key, outcome.fetchedAt);
                }
                pane.cell.setState(Object.freeze({
                  kind: "sleeping",
                  frame: keepNewerConcurrent ? prevFrame : nextFrame,
                  loading: false,
                }));
              } else {
                const gotConcurrentUpdate = prevFrame !== undefined
                  && prevFrame !== frameBeforeFetch
                  && (this.sleepPreviewFetchedAt.get(key) ?? 0) > fetchedAtBeforeFetch;
                if (gotConcurrentUpdate) {
                  pane.cell.setState(Object.freeze({
                    kind: "sleeping",
                    frame: prevFrame,
                    loading: false,
                  }));
                } else {
                  this.sleepPreviewFetchedAt.set(key, Date.now());
                  pane.cell.setState(Object.freeze({
                    kind: "sleeping",
                    ...(prevFrame ? { frame: prevFrame } : {}),
                    loading: false,
                    error: outcome.message,
                  }));
                }
              }
            } catch {
              if (this.sleepPreviewAborts.get(key) === abort) this.sleepPreviewAborts.delete(key);
            }
          }
        }
      }
    } finally {
      this.sleepPreviewInFlight = Math.max(0, this.sleepPreviewInFlight - 1);
      if (
        !this.torndown
        && this.suspendedAt === undefined
        && this.sleepPreviewQueue.length > 0
        && this.sleepPreviewTimer === undefined
        && this.sleepPreviewInFlight === 0
      ) {
        // Stagger cold/background preview fetches to stay well inside /api/session-previews rate limits.
        this.sleepPreviewTimer = this.win.setTimeout(() => {
          this.sleepPreviewTimer = undefined;
          void this.drainSleepPreviewQueue();
        }, 550);
      }
    }
  }

  private refreshStaleSleepingPanes(snapshot: InventorySnapshot): void {
    if (this.torndown || this.win.document.visibilityState !== "visible") return;
    const now = Date.now();
    const navGen = this.navigationGeneration;
    for (const pane of this.panes.values()) {
      const state = pane.cell.state();
      if (state.kind !== "sleeping" || state.loading || state.waking || !this.isKeySleeping(pane.cell.key)) continue;
      if (this.sleepPreviewAborts.has(pane.cell.key)) continue;
      const lastAt = this.sleepPreviewFetchedAt.get(pane.cell.key) ?? 0;
      if (now - lastAt < SLEEP_PREVIEW_STALE_MS) continue;
      this.hydrateSleepingPane(pane, snapshot, navGen, true);
    }
  }

  private sleepPane(pane: PaneRuntime): void {
    if (!this.paneIsActive(pane) || pane.cell.state().kind === "sleeping") return;
    if (this.paneIsSwitched(pane)) {
      this.setHeaderNotice("Save switch before putting this pane to sleep.");
      return;
    }
    if (pane.controller?.hasVolatileComposerContent()) {
      this.setHeaderNotice("Send or clear staged composer attachments before sleeping this pane.");
      return;
    }
    const navGen = this.navigationGeneration;
    const knownIdentity = pane.identity;
    if (knownIdentity) {
      pane.sleepTarget = Object.freeze({
        realm: knownIdentity.selector.realm,
        server: knownIdentity.selector.server,
        sessionId: knownIdentity.sessionId,
      });
    }
    this.wakingKeys.delete(pane.cell.key);
    pane.wakeToken = undefined;
    pane.wakeExpectedIncarnation = undefined;
    pane.initialClaimIntent = undefined;
    setPaneSleepingPreference(this.currentSleepScope(), pane.cell.key, true, this.win);

    // Path A: capture the exact live xterm buffer & geometry BEFORE disposing
    // so live-to-sleep has 0 ms latency, zero visual jump, and never reuses a
    // stale cached preview from an earlier sleep cycle.
    const prevController = pane.controller;
    const liveFrame = !this.paneIsSwitched(pane) ? prevController?.captureSleepFrame() : undefined;
    this.syncPaneIdentity(pane, this.inventory.latest());
    this.syncSleepPresentation();

    // Tear down any live or pooled controller for this pane and EVERY stacked
    // member of its slot so zero WebSocket and zero server control lease remain open.
    pane.mountToken = ++this.paneMountSeq;
    pane.controller = undefined;
    pane.live = false;
    pane.identity = undefined;
    pane.committedIncarnation = undefined;
    pane.projectionDetail = undefined;
    prevController?.dispose("workspace_sleep");
    pane.cell.setRetainedSurface(false);
    pane.cell.setRetainedSleepSurface(false);
    pane.cell.mount.replaceChildren();
    const slotStack = this.stacks.get(pane.cell.key);
    const retiringMembers = slotStack ? slotStack.members : [pane.activeSession];
    this.retireParkedMatching((entry) => {
      const sel = this.paneLiveSelector(entry.pane);
      return sameSession(sel, pane.activeSession) || retiringMembers.some((m) => sameSession(sel, m));
    });

    if (liveFrame) {
      const staleTarget = this.resolveSleepPreviewTarget(pane, this.inventory.latest());
      if (staleTarget) invalidateCachedSessionPreview(staleTarget);
      this.sleepPreviewFetchedAt.set(pane.cell.key, liveFrame.capturedAt);
      pane.cell.setState(Object.freeze({ kind: "sleeping", frame: liveFrame, loading: false }));
    } else {
      // Pane had not yet presented a live xterm buffer: force a fresh broker
      // preview so re-sleeping never paints an older cached snapshot.
      this.hydrateSleepingPane(pane, this.inventory.latest(), navGen, true, true);
    }
    this.renderPanePicker();
    this.renderWorkspaceStrip();
    this.notifyPaneLifecycleForAgents(true);
    if (this.switcherOpen) this.renderWorkspaceSwitcherList();
  }

  private refreshSleepingPaneManual(pane: PaneRuntime): void {
    if (!this.paneIsActive(pane) || pane.cell.state().kind !== "sleeping") return;
    const navGen = this.navigationGeneration;
    void (async () => {
      let snapshot = this.inventory.latest();
      if (!snapshot || !this.resolveSleepPreviewTarget(pane, snapshot)) {
        try {
          snapshot = await this.inventory.snapshot(undefined, snapshot?.generation ?? -1);
          this.syncAllPaneIdentities(snapshot);
        } catch {
          /* keep latest snapshot */
        }
      }
      if (!this.paneIsActive(pane, navGen) || !this.isKeySleeping(pane.cell.key)) return;
      this.hydrateSleepingPane(pane, snapshot, navGen, true, true);
    })();
  }

  private wakeIsCurrent(pane: PaneRuntime, navGen: number, wakeToken: number): boolean {
    return this.paneIsActive(pane, navGen)
      && this.wakingKeys.has(pane.cell.key)
      && pane.wakeToken === wakeToken;
  }

  private failActiveWake(pane: PaneRuntime, error: string): void {
    const frame = this.existingSleepFrame(pane) ?? pane.cell.retainedSleepFrame();
    this.wakingKeys.delete(pane.cell.key);
    pane.wakeToken = undefined;
    pane.wakeExpectedIncarnation = undefined;
    pane.initialClaimIntent = undefined;
    pane.cell.setState(Object.freeze({
      kind: "sleeping",
      ...(frame ? { frame } : {}),
      loading: false,
      error,
    }));
    pane.cell.setRetainedSleepSurface(false);
    this.renderPanePicker();
  }

  private async wakePane(pane: PaneRuntime, expectedIncarnationKey?: string): Promise<void> {
    if (!this.paneIsActive(pane) || pane.cell.state().kind !== "sleeping") return;
    const navGen = this.navigationGeneration;
    const key = pane.cell.key;
    this.cancelSleepPreviewForKey(key);
    // If the same session is already live in a sibling pane, focus that sibling
    // instead of attempting a duplicate attachment.
    for (const other of this.panes.values()) {
      if (other !== pane && other.live && sameSession(this.paneLiveSelector(other), pane.activeSession)) {
        if (expectedIncarnationKey && other.identity?.incarnationKey !== expectedIncarnationKey) {
          continue;
        }
        this.setHeaderNotice(`Focused ${this.paneDisplayLabel(other)} in sibling pane.`);
        this.activatePaneFromHeader(other.cell.key);
        return;
      }
    }
    // Keep persisted sleep intent intact until admission commits; pass
    // initialClaimIntent: false so waking never silently displaces a foreign lease.
    // Retain the frozen sleep frame while reconnecting so Wake never flashes
    // a blank resolving card before live output presents.
    const prevFrame = this.existingSleepFrame(pane);
    const wakeToken = ++this.nextWakeToken;
    this.wakingKeys.add(key);
    pane.wakeToken = wakeToken;
    pane.wakeExpectedIncarnation = expectedIncarnationKey;
    this.designated = key;
    this.engageComposer("workspace");
    pane.initialClaimIntent = false;
    pane.cell.setRetainedSleepSurface(prevFrame !== undefined);
    pane.cell.setState(Object.freeze({
      kind: "sleeping",
      ...(prevFrame ? { frame: prevFrame } : {}),
      waking: true,
    }));
    this.applyFocusMarks();
    const wakeCoarse = this.win.matchMedia?.("(pointer: coarse)").matches === true;
    if (!wakeCoarse && !this.chromeOwnsFocus()) {
      this.focusPane(key, false);
    }
    this.renderPanePicker();
    this.notifyPaneLifecycleForAgents(true);
    const snapshot = await this.paneSnapshot(pane, navGen, () => this.wakeIsCurrent(pane, navGen, wakeToken));
    if (!snapshot || !this.wakeIsCurrent(pane, navGen, wakeToken)) return;
    if (pane.wakeExpectedIncarnation) {
      const resolved = resolveLeaf(snapshot, pane.activeSession);
      if (resolved.kind !== "resolved" || resolved.identity.incarnationKey !== pane.wakeExpectedIncarnation) {
        this.cancelWakeOnIncarnationMismatch(pane, snapshot, navGen);
        return;
      }
    }
    const entry = leafEntries(this.view?.tree() ?? pane.leaf).find((candidate) => candidate.key === key);
    if (!entry) return;
    await this.attachLeaf(entry, snapshot, navGen, pane, false, pane.wakeExpectedIncarnation, wakeToken);
  }

  private cancelWakeOnIncarnationMismatch(pane: PaneRuntime, snapshot: InventorySnapshot, navGen: number): void {
    this.wakingKeys.delete(pane.cell.key);
    pane.wakeToken = undefined;
    pane.wakeExpectedIncarnation = undefined;
    pane.identity = undefined;
    pane.cell.setRetainedSleepSurface(false);
    this.hydrateSleepingPane(pane, snapshot, navGen, false);
    this.setHeaderNotice("Session changed before waking — pane stayed asleep.");
    this.renderPanePicker();
    this.agentsMenu?.sync();
    this.dashboardOverlay?.syncContext();
  }

  private listWorkspacesCoalesced(api: WorkspaceAPI): ReturnType<WorkspaceAPI["list"]> {
    if (this.inflightWorkspaceList) return this.inflightWorkspaceList;
    const req = api.list();
    this.inflightWorkspaceList = req;
    void req.finally(() => {
      if (this.inflightWorkspaceList === req) {
        this.inflightWorkspaceList = undefined;
      }
    });
    return req;
  }

  private async attachTargetsBounded(
    targets: readonly Readonly<{ entry: LeafEntry; pane: PaneRuntime; mountToken?: number }>[],
    snapshot: InventorySnapshot,
    navGen: number,
    allowAdopt: boolean,
  ): Promise<void> {
    if (targets.length === 0 || this.torndown || navGen !== this.navigationGeneration) return;
    const ordered = [...targets].sort((a, b) => {
      const aDes = a.pane.cell.key === this.designated ? 0 : 1;
      const bDes = b.pane.cell.key === this.designated ? 0 : 1;
      return aDes - bDes;
    });
    const concurrency = Math.min(MAX_CONCURRENT_ATTACHES, ordered.length);
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < ordered.length) {
        if (this.torndown || navGen !== this.navigationGeneration) return;
        const item = ordered[cursor]!;
        cursor += 1;
        await this.attachLeaf(item.entry, snapshot, navGen, item.pane, allowAdopt, undefined, undefined, item.mountToken);
      }
    };
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
  }

  private clearRecoverTimers(): void {
    for (const id of this.recoverTimers) this.win.clearTimeout(id);
    this.recoverTimers.clear();
  }

  private clearResumeTimers(): void {
    for (const id of this.resumeTimers) this.win.clearTimeout(id);
    this.resumeTimers.clear();
  }

  // Per-leaf admission: resolve → adopt if adoptable → mount own controller.
  // Every outcome renders in the cell; a sibling is never touched. Carries the
  // exact reserved PaneRuntime across awaits so a superseded continuation can
  // never double-mount a replacement reservation under the same key.
  private async attachLeaf(
    entry: LeafEntry,
    snapshot: InventorySnapshot,
    navGen = this.navigationGeneration,
    expectedPane?: PaneRuntime,
    allowAdopt = true,
    expectedIncarnationKey?: string,
    expectedWakeToken?: number,
    expectedMountToken?: number,
  ): Promise<void> {
    const pane = expectedPane ?? this.panes.get(entry.key);
    const mountToken = expectedMountToken ?? pane?.mountToken;
    const canContinue = (): boolean =>
      pane !== undefined
      && this.paneCanAttach(pane, navGen)
      && pane.mountToken === mountToken
      && (expectedWakeToken === undefined || (this.wakingKeys.has(pane.cell.key) && pane.wakeToken === expectedWakeToken));
    if (!pane || pane.controller !== undefined || !canContinue()) return;
    const targetIncarnation = expectedIncarnationKey ?? pane.wakeExpectedIncarnation;
    const targetLeaf = this.paneTargetLeaf(pane);
    let resolution = resolveLeaf(snapshot, targetLeaf.session);
    if (targetIncarnation && (resolution.kind !== "resolved" || resolution.identity.incarnationKey !== targetIncarnation)) {
      if (this.wakingKeys.has(pane.cell.key) || pane.wakeExpectedIncarnation) {
        this.cancelWakeOnIncarnationMismatch(pane, snapshot, navGen);
      }
      return;
    }
    if (resolution.kind === "resolved" && resolution.session.unified?.state === "adoptable" && !allowAdopt) {
      pane.identity = resolution.identity;
      pane.cell.setState(Object.freeze({ kind: "adopt_required" }));
      this.schedulePanePickerRender();
      return;
    }
    pane.cell.setState(resolutionPaneState(resolution, targetLeaf));
    this.schedulePanePickerRender();
    if (resolution.kind !== "resolved") return;
    let { session } = resolution;
    const projection = session.unified;
    if (projection?.state === "recovering") {
      pane.identity = resolution.identity;
      const attempt = (pane.recoverAttempts ?? 0) + 1;
      if (attempt <= RECOVER_MAX_ATTEMPTS) {
        pane.recoverAttempts = attempt;
        const base = Math.min(RECOVER_MAX_DELAY_MS, RECOVER_BASE_DELAY_MS * (2 ** (attempt - 1)));
        const delay = Math.round(base * (0.8 + Math.random() * 0.4));
        const timerId = this.win.setTimeout(() => {
          this.recoverTimers.delete(timerId);
          if (!canContinue() || pane.controller !== undefined) return;
          void this.inventory.snapshot(undefined, snapshot.generation).then((nextSnap) => {
            if (!canContinue() || pane.controller !== undefined) return;
            return this.attachLeaf(entry, nextSnap, navGen, pane, allowAdopt, targetIncarnation, expectedWakeToken, mountToken);
          }).catch(() => undefined);
        }, delay);
        this.recoverTimers.add(timerId);
      }
      return;
    }
    if (!projection || (projection.state !== "open" && projection.state !== "adoptable")) return;
    pane.recoverAttempts = 0;
    pane.identity = resolution.identity;
    if (projection.state === "adoptable") {
      const adopted = await this.adopt(pane, resolution.identity, navGen, expectedWakeToken, mountToken);
      if (!adopted || pane.controller !== undefined || !canContinue()) return;
    }
    if (pane.controller !== undefined || !canContinue()) return;
    const tokenOrPromise = csrfTokenOrRefresh();
    let initialCSRF: string;
    if (typeof tokenOrPromise === "string") {
      initialCSRF = tokenOrPromise;
    } else {
      try {
        initialCSRF = await tokenOrPromise;
      } catch {
        if (pane.controller === undefined && canContinue()) {
          if (expectedWakeToken !== undefined || this.wakingKeys.has(pane.cell.key)) {
            this.failActiveWake(pane, "Could not wake pane — try Wake again.");
          } else {
            pane.cell.setState(Object.freeze({ kind: "failed", reason: "attach_failed" }));
            this.schedulePanePickerRender();
          }
        }
        return;
      }
      if (pane.controller !== undefined || !canContinue()) return;
    }
    // Atomically verify & claim the control handle from the current fresh
    // snapshot before opening the WebSocket so an await (adopt/CSRF) or
    // concurrent attach can never replay a spent or stale handle.
    if (!this.inventory.tryConsumeHandle(session.handles.control, resolution.snapshotGeneration)) {
      let freshSnapshot: InventorySnapshot;
      try {
        freshSnapshot = await this.inventory.snapshot(undefined, resolution.snapshotGeneration);
      } catch {
        if (pane.controller === undefined && canContinue()) {
          if (expectedWakeToken !== undefined || this.wakingKeys.has(pane.cell.key)) {
            this.failActiveWake(pane, "Could not wake pane — inventory unavailable.");
          } else {
            pane.cell.setState(Object.freeze({ kind: "failed", reason: "session_list_unavailable" }));
            this.schedulePanePickerRender();
          }
        }
        return;
      }
      if (pane.controller !== undefined || !canContinue()) return;
      const freshResolution = resolveLeaf(freshSnapshot, targetLeaf.session);
      if (targetIncarnation && (freshResolution.kind !== "resolved" || freshResolution.identity.incarnationKey !== targetIncarnation)) {
        if (this.wakingKeys.has(pane.cell.key) || pane.wakeExpectedIncarnation) {
          this.cancelWakeOnIncarnationMismatch(pane, freshSnapshot, navGen);
        }
        return;
      }
      if (freshResolution.kind !== "resolved" || freshResolution.session.unified?.state !== "open") {
        pane.cell.setState(resolutionPaneState(freshResolution, targetLeaf));
        this.schedulePanePickerRender();
        return;
      }
      if (!this.inventory.tryConsumeHandle(freshResolution.session.handles.control, freshResolution.snapshotGeneration)) {
        if (expectedWakeToken !== undefined || this.wakingKeys.has(pane.cell.key)) {
          this.failActiveWake(pane, "Could not wake pane — try Wake again.");
        } else {
          pane.cell.setState(Object.freeze({ kind: "failed", reason: "attach_failed" }));
          this.schedulePanePickerRender();
        }
        return;
      }
      resolution = freshResolution;
      session = freshResolution.session;
      pane.identity = freshResolution.identity;
    }
    this.mountController(entry.key, pane, resolution, initialCSRF);
  }

  // Adoption is the one pre-attach mutation a leaf may perform, and it is per
  // pane: a 429 or a refusal delays or fails THIS pane only. Carries full
  // incarnation authority so a replacement session can never be adopted.
  private async adopt(
    pane: PaneRuntime,
    identity: ResolvedPaneIdentity,
    navGen = this.navigationGeneration,
    expectedWakeToken?: number,
    expectedMountToken?: number,
  ): Promise<boolean> {
    const mountToken = expectedMountToken ?? pane.mountToken;
    const canContinue = (): boolean =>
      this.paneCanAttach(pane, navGen)
      && pane.mountToken === mountToken
      && (expectedWakeToken === undefined || (this.wakingKeys.has(pane.cell.key) && pane.wakeToken === expectedWakeToken));
    const authority = authorityFromDraftScope(identity.incarnationKey);
    while (canContinue()) {
      pane.adoptAttempts += 1;
      let status = 0;
      try {
        const csrf = await refreshCSRFToken();
        if (!canContinue()) return false;
        const response = await boundedFetch("/api/session-adoptions", {
          method: "POST", cache: "no-store", credentials: "same-origin",
          headers: { "Content-Type": "application/json", "X-Persea-CSRF": csrf },
          body: JSON.stringify({
            realm: identity.selector.realm,
            server: identity.selector.server,
            session_id: identity.sessionId,
            history_rows: ADOPTION_HISTORY_ROWS,
            ...(authority ? { authority } : {}),
          }),
        });
        if (!canContinue()) return false;
        status = response.status;
        if (response.ok) return true;
      } catch {
        status = 0;
      }
      if (!canContinue()) return false;
      if (status === 429 && pane.adoptAttempts < ADOPT_MAX_ATTEMPTS) {
        pane.cell.setState(Object.freeze({ kind: "rate_limited" }));
        this.renderPanePicker();
        const exponential = Math.min(ADOPT_MAX_DELAY_MS, ADOPT_BASE_DELAY_MS * (2 ** (pane.adoptAttempts - 1)));
        await new Promise((resolve) => this.win.setTimeout(resolve, Math.round(exponential * (0.8 + Math.random() * 0.4))));
        continue;
      }
      if (expectedWakeToken !== undefined || this.wakingKeys.has(pane.cell.key)) {
        this.failActiveWake(pane, status === 429 ? "Too many wake attempts — try again shortly." : "Could not wake pane — try Wake again.");
      } else {
        pane.cell.setState(Object.freeze({ kind: "failed", reason: status === 429 ? "rate_limited" : "attach_failed" }));
        this.renderPanePicker();
      }
      return false;
    }
    return false;
  }

  // One canonical host policy shared by newly mounted panes and promoted
  // single-terminal controllers so both observe identical workspace behavior.
  private paneHostPolicy(pane: PaneRuntime): UnifiedPaneHostPolicy {
    const connecting = () => {
      pane.cell.setState(Object.freeze({ kind: "connecting" as const, ...(pane.projectionDetail ? { detail: pane.projectionDetail } : {}) }));
      this.schedulePanePickerRender();
    };
    const catchingUp = () => {
      pane.cell.setState(Object.freeze({ kind: "catching_up" as const, columns: pane.columns, rows: pane.rows, ...(pane.projectionDetail ? { detail: pane.projectionDetail } : {}) }));
      this.schedulePanePickerRender();
    };
    const live = () => {
      pane.cell.setState(Object.freeze({
        kind: "live" as const,
        columns: pane.columns,
        rows: pane.rows,
        ...(pane.controlMode ? { mode: pane.controlMode } : {}),
        ...(pane.projectionDetail ? { detail: pane.projectionDetail } : {}),
      }));
      this.schedulePanePickerRender();
    };
    return Object.freeze({
      resolveInventory: this.inventory.resolver(),
      onScrollbackChanged: () => undefined,
      siblingLiveScopes: () => this.siblingLiveScopesFor(pane),
      focusSibling: (target: DashboardSession) => this.focusSiblingByScope(target.draftScope),
      canSplitSession: (target: DashboardSession, direction: SplitDirection) => this.canSplitPaneWithSession(pane, target, direction),
      splitSession: (target: DashboardSession, direction: SplitDirection) => this.splitPaneWithSession(pane, target, direction),
      canOpenSessionAsTab: (target: DashboardSession) => this.canOpenSessionAsTabInPane(pane, target),
      openSessionAsTab: (target: DashboardSession) => this.openSessionAsTabInPane(pane, target),
      workspaceNamesForSession: (target: DashboardSession) => this.workspaceNamesForSession(target),
      activeWorkspaceLabel: () => this.isScratch() ? "this workspace" : (this.record?.name ?? this.workspaceName),
      agentGroupOrder: () => ({ current: this.currentAgentGroupWorkspace(), saved: this.orderedWorkspaces() }),
      onOpenAllAgents: (query) => { this.ensureDashboardOverlay()?.open({ section: "agents", ...(query ? { query } : {}) }); },
      onOpenAgent: (target) => {
        this.ensureDashboardOverlay()?.open({
          section: "agents",
          ...(target.agent ? { agent: target.agent } : {}),
          ...(target.terminal ? { terminal: target.terminal } : {}),
          ...(target.view ? { view: target.view } : {}),
        });
      },
      getFinishedKeys: () => this.agentTracker.finishedKeys(),
      onJumpNextAttention: () => this.jumpToNextAttentionAgent(),
      beforeSessionSwitch: (target: DashboardSession) => {
        this.retireParkedMatching((entry) => entry.pane.identity?.incarnationKey === target.draftScope);
      },
      onHandleConsumed: (handle: string, generation: number) => this.inventory.markHandleConsumed(handle, generation),
      ...(this.canOpenLocalLinks() ? {
        beginFileActivation: () => this.beginLocalActivation(),
        onOpenFile: (target: FileLinkTarget, anchor?: FileOpenAnchor) => this.openFileInDrawer(pane, target, anchor),
      } : {}),
      onSleepPane: () => this.sleepPane(pane),
      // No single-terminal reload key, URL writer, watchReadOnly, or Workspaces
      // switcher tab: the workspace header owns navigation and reload re-resolves.
      onSessionCommitted: (committed: DashboardSession) => {
        const remembered = pendingIdentityFromSession(committed);
        const storage = safeLocalStorage(this.win);
        if (remembered && storage) writeLastSession(storage, Object.freeze({ ...remembered, at: Date.now() }));
      },
      onIdentityReplaced: (next: ResolvedPaneIdentity) => {
        pane.identity = next;
        pane.committedIncarnation = undefined;
        pane.cell.setRetainedSurface(false);
        if (this.isScratch()) this.reconcileScratchSwitchedPane(pane, next);
        this.designated = pane.cell.key;
        this.applyFocusMarks();
        this.renderPanePicker();
        this.notifyPaneLifecycleForAgents(true);
      },
      onSessionRenamed: (result: SessionRenameSuccess) => {
        this.handleSessionRenamed(pane, result);
      },
      // terminal's hook is a VETO: the page's pointer rule decides whether a
      // COMMIT may claim focus at all; this policy only withholds it from
      // non-designated panes and whenever workspace chrome (editor, Save as
      // workspace, switcher, header) currently owns focus.
      claimFocusOnCommit: (context: CommitFocusContext) =>
        context.pointerRuleClaims && pane.cell.key === this.designated && !this.chromeOwnsFocus(),
      isDesignatedPane: () => pane.cell.key === this.designated,
      designatePane: () => this.designateCell(pane.cell.element),
      observer: {
        openTransport: (generation: number) => {
          pane.transportGeneration = generation;
          pane.live = false;
          connecting();
        },
        frame: (generation: number, frame, verdict) => {
          if (verdict !== "ENQUEUED" || generation !== pane.transportGeneration) return;
          const isActive = this.panes.get(pane.cell.key) === pane;
          if (frame.type === "PREPARE" && frame.columns !== undefined && frame.rows !== undefined) {
            pane.columns = frame.columns;
            pane.rows = frame.rows;
            if (pane.live) {
              pane.cell.setState(Object.freeze({
                kind: "live" as const,
                columns: pane.columns,
                rows: pane.rows,
                ...(pane.controlMode ? { mode: pane.controlMode } : {}),
                ...(pane.projectionDetail ? { detail: pane.projectionDetail } : {}),
              }));
              if (isActive) this.schedulePanePickerRender();
            } else if (pane.cell.state().kind === "catching_up") {
              pane.cell.setState(Object.freeze({
                kind: "catching_up" as const,
                columns: pane.columns,
                rows: pane.rows,
                ...(pane.projectionDetail ? { detail: pane.projectionDetail } : {}),
              }));
              if (isActive) this.schedulePanePickerRender();
            }
          } else if (frame.type === "COMMIT") {
            pane.live = false;
            pane.lastClose = undefined;
            pane.committedIncarnation = pane.identity?.incarnationKey;
            pane.cell.setRetainedSurface(this.hasRetainedSurface(pane));
            pane.cell.setState(Object.freeze({
              kind: "catching_up" as const,
              columns: pane.columns,
              rows: pane.rows,
              ...(pane.projectionDetail ? { detail: pane.projectionDetail } : {}),
            }));
            if (isActive) this.schedulePanePickerRender();
          } else if (frame.type === "END") {
            this.handlePaneTransportEnd(pane, frame.reason ?? "attachment_failed");
          }
        },
        modeApplied: (generation: number, mode: "control" | "observe") => {
          if (generation !== pane.transportGeneration) return;
          const isActive = this.panes.get(pane.cell.key) === pane;
          pane.live = true;
          pane.lastClose = undefined;
          pane.controlMode = mode;
          pane.committedIncarnation = pane.identity?.incarnationKey;
          if (isActive && (this.wakingKeys.has(pane.cell.key) || readSleepingPaneKeys(this.currentSleepScope(), this.win).has(pane.cell.key))) {
            this.wakingKeys.delete(pane.cell.key);
            pane.wakeToken = undefined;
            pane.wakeExpectedIncarnation = undefined;
            pane.initialClaimIntent = undefined;
            setPaneSleepingPreference(this.currentSleepScope(), pane.cell.key, false, this.win);
          }
          pane.cell.setRetainedSleepSurface(false);
          pane.cell.setRetainedSurface(this.hasRetainedSurface(pane));
          pane.cell.setState(Object.freeze({
            kind: "live" as const,
            columns: pane.columns,
            rows: pane.rows,
            mode: pane.controlMode,
            ...(pane.projectionDetail ? { detail: pane.projectionDetail } : {}),
          }));
          if (isActive) {
            this.schedulePanePickerRender();
            this.renderWorkspaceStrip();
            this.notifyPaneLifecycleForAgents(true);
          }
        },
        transportClosed: (generation: number, reason: string) => {
          if (generation !== pane.transportGeneration) return;
          this.handlePaneTransportEnd(pane, reason);
        },
        reconnectStatus: (status) => {
          const isActive = this.panes.get(pane.cell.key) === pane;
          let terminalState: PaneState | undefined;
          if (status.state === "OFFLINE") {
            terminalState = Object.freeze({ kind: "failed", reason: "reconnect_offline" });
          } else if (status.state === "DETACHED" && status.reason !== undefined && classifyUnifiedClose(status.reason) === "reattach") {
            terminalState = Object.freeze({ kind: "failed", reason: status.reason });
          } else if (status.state === "EXHAUSTED") {
            terminalState = Object.freeze({ kind: "failed", reason: status.reason ?? "reconnect_exhausted" });
          }
          if (terminalState) {
            pane.controller?.cancelDictation?.();
            pane.live = false;
            pane.cell.setState(terminalState);
            if (!isActive) {
              const parked = this.findParkedEntryByPane(pane);
              if (parked && (parked.origin === "workspace" || parked.origin === "tab") && parked.warm) {
                this.clearWarmTimer(parked);
                parked.warm = false;
                if (!this.torndown) {
                  this.renderWorkspaceStrip();
                  if (this.switcherOpen) this.renderWorkspaceSwitcherList();
                }
              }
            }
          }
          if (isActive) this.schedulePanePickerRender();
        },
        takeoverState: (state) => {
          if (this.panes.get(pane.cell.key) !== pane) return;
          pane.cell.setTakeoverStatus(state);
        },
        projectionDetail: (detail) => {
          pane.projectionDetail = detail;
          if (this.panes.get(pane.cell.key) !== pane) return;
          const state = pane.cell.state();
          if (state.kind === "live") live();
          else if (state.kind === "catching_up") catchingUp();
          else if (state.kind === "connecting") connecting();
        },
      },
    });
  }

  // Synchronously re-keys a switched live pane in place (updating workingTree,
  // panes map, designated key, cell key/leaf, and view without touching any
  // WebSocket or emitting resize). Used by both scratch auto-reconcile and
  // saved-workspace "Save switch".
  private rekeySwitchedPaneInPlace(pane: PaneRuntime, nextTree: WorkspaceNode, newKey: string): boolean {
    const view = this.view;
    if (!view) return false;
    const oldKey = pane.cell.key;
    if (oldKey === newKey) return false;
    if (this.panes.has(newKey)) return false;
    const nextEntry = leafEntries(nextTree).find((candidate) => candidate.key === newKey);
    if (!nextEntry) return false;
    if (!view.rekeyCell(oldKey, newKey, nextEntry.leaf)) return false;
    this.panes.delete(oldKey);
    pane.leaf = nextEntry.leaf;
    pane.activeSession = nextEntry.leaf.session;
    pane.cell.setActiveSession(nextEntry.leaf.session);
    this.panes.set(newKey, pane);
    if (this.designated === oldKey) this.designated = newKey;
    const prevStack = this.stacks.get(oldKey);
    const carriedExtras = prevStack
      ? prevStack.members.filter((sel) => sessionKey(sel) !== oldKey && sessionKey(sel) !== newKey)
      : [];
    const serialized = serializeWorkspaceStacks(this.stacks);
    const nextSlots: Record<string, { readonly members: readonly SessionSelector[]; readonly activeKey: string }> = { ...serialized };
    delete nextSlots[oldKey];
    if (carriedExtras.length > 0) {
      nextSlots[newKey] = {
        members: [nextEntry.leaf.session, ...carriedExtras],
        activeKey: newKey,
      };
    }
    this.stacks = reconcileWorkspaceStacks(nextTree, nextSlots);
    this.persistStacks();
    this.workingTree = nextTree;
    this.updateViewPreservingScroll(nextTree);
    this.renderAllSlotTabs();
    return true;
  }

  // In a scratch workspace, an in-place session switch immediately reconciles
  // the working tree, cell key, and tab sessionStorage so reload and "Save as
  // workspace" always record the exact live sessions (without touching any
  // WebSocket or emitting resize). Saved workspaces keep explicit "Save switch".
  private reconcileScratchSwitchedPane(pane: PaneRuntime, next: ResolvedPaneIdentity): void {
    const view = this.view;
    const base = this.workingTree ?? view?.tree();
    if (!view || !base || !this.isScratch()) return;
    const slotKey = pane.cell.key;
    const activeKey = sessionKey(pane.activeSession);
    const newKey = sessionKey(next.selector);
    if (activeKey === newKey) return;
    // Retire any parked tombstone occupying the incoming selector key so the
    // switched live pane owns that key cleanly.
    this.retireParkedMatching((entry) => entry.poolKey === newKey || entry.pane.identity?.incarnationKey === next.incarnationKey);
    // If switched while viewing a non-anchor stacked tab, replace that member
    // inside the slot's stack and leave the anchor leaf untouched!
    if (activeKey !== slotKey) {
      const nextStacks = replaceMemberInSlot(this.stacks, slotKey, activeKey, next.selector);
      if (!nextStacks) return;
      this.stacks = nextStacks;
      this.persistStacks();
      this.propagateUndoStackReplace(slotKey, activeKey, next.selector);
      pane.activeSession = next.selector;
      pane.cell.setActiveSession(next.selector);
      pane.cell.setSwitched(false);
      this.syncPaneIdentity(pane);
      this.renderAllSlotTabs();
      this.renderPanePicker();
      return;
    }
    const entry = leafEntries(base).find((candidate) => candidate.key === slotKey);
    if (!entry) return;
    const replaced = replaceLeafSession(base, entry.path, next.selector);
    if (!replaced.ok) return;
    if (!this.rekeySwitchedPaneInPlace(pane, replaced.value, newKey)) return;
    this.persistScratchIfActive(replaced.value);
  }

  private handleSessionRenamed(pane: PaneRuntime, result: SessionRenameSuccess): void {
    if (this.torndown) return;
    const oldSelector: SessionSelector = Object.freeze({ realm: result.realm, server: result.server, name: result.oldName });
    const nextSelector: SessionSelector = Object.freeze({ realm: result.realm, server: result.server, name: result.name });
    const oldKey = sessionKey(oldSelector);
    const newKey = sessionKey(nextSelector);

    const rewriteTree = (tree: WorkspaceNode): WorkspaceNode => {
      const entries = leafEntries(tree);
      if (entries.some((entry) => sameSession(entry.leaf.session, nextSelector))) return tree;
      const hit = entries.find((entry) => sameSession(entry.leaf.session, oldSelector));
      if (!hit) return tree;
      const replaced = replaceLeafSession(tree, hit.path, nextSelector);
      return replaced.ok ? replaced.value : tree;
    };

    const rewriteUndoEntry = (entry: LayoutUndoEntry): LayoutUndoEntry => {
      const nextLive = rewriteTree(entry.liveTree);
      const nextDurable = rewriteTree(entry.durableTree);
      const nextStacks = renameSessionInStoredStacks(entry.stacks, oldSelector, nextSelector);
      const nextPromotion = entry.promotion
        ? Object.freeze({
          oldSlotKey: entry.promotion.oldSlotKey === oldKey ? newKey : entry.promotion.oldSlotKey,
          newSlotKey: entry.promotion.newSlotKey === oldKey ? newKey : entry.promotion.newSlotKey,
        })
        : undefined;
      if (
        nextLive === entry.liveTree
        && nextDurable === entry.durableTree
        && nextStacks === entry.stacks
        && (!entry.promotion || (nextPromotion?.oldSlotKey === entry.promotion.oldSlotKey && nextPromotion?.newSlotKey === entry.promotion.newSlotKey))
      ) return entry;
      return Object.freeze({
        liveTree: nextLive,
        durableTree: nextDurable,
        ...(nextStacks ? { stacks: nextStacks } : {}),
        ...(nextPromotion ? { promotion: nextPromotion } : {}),
      });
    };

    // 1. Rewrite every save queue's cached trees FIRST so in-flight saves,
    //    retrying writes, Use theirs, and Keep mine never restore the old name.
    if (oldKey !== newKey) {
      for (const queue of this.saveQueues.values()) {
        queue.rewriteTrees(rewriteTree);
      }
      migrateWorkspaceDeviceStateForSessionRename(oldKey, newKey, this.win);
      this.stacks = renameSessionInStacksState(this.stacks, oldSelector, nextSelector);
      migrateWorkspaceStacksForSessionRename(oldSelector, nextSelector, this.win);
      const movedMeta = this.stackedLeafMeta.get(oldKey);
      if (movedMeta) {
        this.stackedLeafMeta.delete(oldKey);
        this.stackedLeafMeta.set(newKey, movedMeta);
      }
      if (this.editSession?.entryStacks) {
        this.editSession.entryStacks = renameSessionInStoredStacks(this.editSession.entryStacks, oldSelector, nextSelector);
      }
    }

    // 2. Update saved workspace records & queues returned by the server.
    //    Only advance revisions directly when updated.revision === known + 1
    //    (proving no other device edited in between); otherwise keep our local
    //    revision so conflict detection stays intact, and pass the gap record
    //    through adoptListedRecord after local rekeying.
    let remoteGapUpdated: WorkspaceRecord | undefined;
    for (const updated of result.updatedWorkspaces) {
      this.upsertWorkspaceRecord(updated);
      const queue = this.saveQueues.get(updated.workspaceId);
      if (queue) {
        queue.observeSessionRename(updated);
      }
      if (this.record?.workspaceId === updated.workspaceId) {
        if (updated.revision === this.record.revision + 1) {
          this.record = updated;
        } else {
          this.record = Object.freeze({ ...this.record, tree: rewriteTree(this.record.tree) });
          if (updated.revision > this.record.revision) {
            remoteGapUpdated = updated;
          }
        }
      }
    }

    // 3. Rewrite cached view-states for other workspaces so switching back never
    //    revives oldName (including in cached Undo history).
    if (oldKey !== newKey) {
      for (const [wsId, cached] of Array.from(this.workspaceViewStates.entries())) {
        const nextWorking = rewriteTree(cached.workingTree);
        const nextUndo = cached.undoStack.map(rewriteUndoEntry);
        const undoChanged = nextUndo.some((entry, idx) => entry !== cached.undoStack[idx]);
        const nextDesignated = cached.designated === oldKey ? newKey : cached.designated;
        const updatedRec = result.updatedWorkspaces.find((w) => w.workspaceId === wsId);
        const nextRevision = updatedRec && updatedRec.revision === cached.revision + 1
          ? updatedRec.revision
          : cached.revision;
        if (nextWorking !== cached.workingTree || undoChanged || nextDesignated !== cached.designated || nextRevision !== cached.revision) {
          this.workspaceViewStates.set(wsId, Object.freeze({
            revision: nextRevision,
            workingTree: nextWorking,
            designated: nextDesignated,
            undoStack: Object.freeze(nextUndo),
          }));
        }
      }
    }

    // 4. Update live pane identity + re-key active workspace cell/tree/editor state in place (zero disconnect).
    if (pane.identity && sameSession(pane.identity.selector, oldSelector)) {
      pane.identity = Object.freeze({ ...pane.identity, selector: nextSelector, sessionId: result.sessionId });
    }
    if (sameSession(pane.activeSession, oldSelector)) {
      pane.activeSession = nextSelector;
      pane.cell.setActiveSession(nextSelector);
    }
    const view = this.view;
    if (oldKey !== newKey && view && this.workingTree) {
      const nextWorking = rewriteTree(this.workingTree);
      const nextEntry = leafEntries(nextWorking).find((entry) => entry.key === newKey);
      const livePane = this.panes.get(oldKey);
      if (nextWorking !== this.workingTree && nextEntry && livePane && view.rekeyCell(oldKey, newKey, nextEntry.leaf)) {
        this.panes.delete(oldKey);
        this.syncPaneAnchorLeaf(livePane, nextEntry.leaf);
        this.panes.set(newKey, livePane);
        if (this.designated === oldKey) this.designated = newKey;
        this.workingTree = nextWorking;
        this.updateViewPreservingScroll(nextWorking);
        if (this.isScratch()) this.persistScratchIfActive(nextWorking);
      }
      if (this.draft) this.draft = rewriteTree(this.draft);
      if (this.selectedDraftKey === oldKey) this.selectedDraftKey = newKey;
      if (this.pendingAliases.has(oldKey)) {
        const pendingVal = this.pendingAliases.get(oldKey)!;
        this.pendingAliases.delete(oldKey);
        if (!this.pendingAliases.has(newKey)) this.pendingAliases.set(newKey, pendingVal);
      }
      this.clearTextCommitTimer(`alias:${oldKey}`);
      if (this.editSession) {
        const sess = this.editSession;
        const nextAliasErrors = new Map<string, string>();
        for (const [k, msg] of sess.aliasErrors.entries()) {
          nextAliasErrors.set(k === oldKey ? newKey : k, msg);
        }
        const { map: nextEntryWeights } = remapDeviceWeightsMap(sess.entryDeviceWeights, oldKey, newKey);
        this.editSession = {
          ...sess,
          entryDurable: Object.freeze({ ...sess.entryDurable, tree: rewriteTree(sess.entryDurable.tree) }),
          entryLive: rewriteTree(sess.entryLive),
          entryDeviceWeights: nextEntryWeights,
          aliasErrors: nextAliasErrors,
          ...(sess.preAliasTree ? { preAliasTree: rewriteTree(sess.preAliasTree) } : {}),
        };
      }
      if (this.undoStack.length > 0) {
        for (let i = 0; i < this.undoStack.length; i += 1) {
          this.undoStack[i] = rewriteUndoEntry(this.undoStack[i]!);
        }
      }
    }
    if (oldKey !== newKey) {
      for (const entry of this.parkedPanes.values()) {
        if (entry.pane.identity && sameSession(entry.pane.identity.selector, oldSelector)) {
          entry.pane.identity = Object.freeze({ ...entry.pane.identity, selector: nextSelector, sessionId: result.sessionId });
        }
        if (sameSession(entry.pane.activeSession, oldSelector)) {
          entry.pane.activeSession = nextSelector;
          entry.pane.cell.setActiveSession(nextSelector);
        }
        if (sameSession(entry.pane.leaf.session, oldSelector)) {
          entry.pane.leaf = Object.freeze({ ...entry.pane.leaf, session: nextSelector });
        }
      }
    }

    if (remoteGapUpdated) {
      this.adoptListedRecord(remoteGapUpdated);
    } else if (result.updatedWorkspaces.length === 0 && oldKey !== newKey) {
      // Refresh authoritative workspace records after a lost-reply retry or external rename.
      void this.refreshWorkspaceList();
    }

    this.syncPaneIdentity(pane);
    this.renderAllSlotTabs();
    this.applyFocusMarks();
    this.renderWorkspaceStrip();
    this.renderPanePicker();
    if (this.editing) this.renderEditor();
    if (this.switcherOpen) this.renderWorkspaceSwitcherList();
    this.agentsMenu?.sync();
    void this.refreshPresentation();
  }

  private mountController(_key: string, pane: PaneRuntime, resolution: Extract<LeafResolution, { kind: "resolved" }>, initialCSRF?: string): void {
    if (!this.paneCanAttach(pane)) return;
    const { session, identity } = resolution;
    const { styleNonce } = this.options;
    const preferenceScope = stableSessionPreferenceKey(session.realm, session.server, session.name);
    const historyRows = readTerminalScrollbackRowsWithFallback(preferenceScope, identity.incarnationKey, this.options.historyRows);
    pane.projectionDetail = session.unified?.state === "open" ? session.unified.detail : undefined;
    pane.cell.setState(Object.freeze({ kind: "connecting" as const, ...(pane.projectionDetail ? { detail: pane.projectionDetail } : {}) }));
    this.renderPanePicker();
    this.inventory.markHandleConsumed(session.handles.control, resolution.snapshotGeneration);
    const controller = new UnifiedPaneController({
      root: pane.cell.mount, styleNonce, capabilityMode: "control", engine: "unified-dev", historyRows,
      initialHandle: session.handles.control,
      ...(initialCSRF !== undefined ? { initialCSRF } : {}),
      ...(pane.initialClaimIntent !== undefined ? { initialClaimIntent: pane.initialClaimIntent } : {}),
      incarnationKey: identity.incarnationKey,
      composerStorageScope: identity.incarnationKey,
      ...(preferenceScope ? { preferenceScope } : {}),
      fontScopeContext: this.currentFontScopeContext(),
      initialIdentity: identity,
      identityVerified: true,
      initialSnapshotGeneration: resolution.snapshotGeneration,
      sessionName: session.name,
      snippets: this.snippets,
      ...((sameSession(pane.activeSession, pane.leaf.session) ? pane.leaf.aliasHint : undefined) ?? session.aliases[0]?.displayAlias
        ? { aliasLabel: (sameSession(pane.activeSession, pane.leaf.session) ? pane.leaf.aliasHint : undefined) ?? session.aliases[0]?.displayAlias }
        : {}),
      ...(session.canStageImages ? { imageRealm: session.realm } : {}),
      preferences: this.preferences,
      workspaceCell: true,
      speechToText: this.speechToText,
      ...(this.filePreviewUrl ? { filePreviewUrl: this.filePreviewUrl } : {}),
      ...(this.fileBrowserRealms.length > 0 ? { fileBrowserRealms: this.fileBrowserRealms } : {}),
      ...(this.noteRealms.length > 0 ? { noteRealms: this.noteRealms } : {}),
      ...(this.notesRoot ? { notesRoot: this.notesRoot } : {}),
      paneRealm: session.realm,
      ...(resolvablePanePath(session) ? { panePath: resolvablePanePath(session) } : {}),
      panePathKnown: true,
      ...(this.canOpenLocalLinks() ? {
        beginFileActivation: () => this.beginLocalActivation(),
        onOpenFile: (target: FileLinkTarget, anchor?: FileOpenAnchor) => this.openFileInDrawer(pane, target, anchor),
      } : {}),
      onSleepPane: () => this.sleepPane(pane),
      ...(session.canStageImages ? { stageImage: (file: File, signal: AbortSignal) => stageSessionAttachment(session.realm, file, signal) } : {}),
      stageImageForRealm: (realm: string, file: File, signal: AbortSignal) => stageSessionAttachment(realm, file, signal),
      ...this.paneHostPolicy(pane),
    });
    pane.controller = controller;
    if (pane.pendingTypingDropped) {
      pane.pendingTypingDropped = false;
      controller.notePendingHumanInputDropped();
    }
    controller.updateProjectionDetail(identity.incarnationKey, pane.projectionDetail);
    this.syncSinglePaneAgentBadge(pane);
    controller.connect();
  }

  private async affordance(cell: WorkspaceCell, affordance: PaneAffordance): Promise<void> {
    const pane = this.panes.get(cell.key);
    if (!pane || this.torndown) return;
    switch (affordance) {
      case "adopt": {
        const navGen = this.navigationGeneration;
        if (!this.paneCanAttach(pane, navGen)) return;
        pane.cell.setState(Object.freeze({ kind: "resolving" }));
        this.renderPanePicker();
        const snapshot = await this.paneSnapshot(pane);
        if (!this.paneCanAttach(pane, navGen)) return;
        const entry = leafEntries(this.view?.tree() ?? pane.leaf).find((candidate) => candidate.key === cell.key);
        if (snapshot && entry) await this.attachLeaf(entry, snapshot, navGen, pane, true);
        return;
      }
      case "create": {
        await this.createSession(pane);
        return;
      }
      case "skip": {
        pane.cell.setState(Object.freeze({ kind: "missing", onMissing: "skip" }));
        this.renderPanePicker();
        return;
      }
      case "retry": {
        const navGen = this.navigationGeneration;
        if (!this.paneCanAttach(pane, navGen)) return;
        if (pane.controller) {
          pane.controller.dispose("retry");
          pane.controller = undefined;
        }
        pane.identity = undefined;
        pane.committedIncarnation = undefined;
        pane.live = false;
        pane.cell.setRetainedSurface(false);
        pane.cell.setState(Object.freeze({ kind: "resolving" }));
        this.renderPanePicker();
        const snapshot = await this.paneSnapshot(pane);
        if (!this.paneCanAttach(pane, navGen)) return;
        const entry = leafEntries(this.view?.tree() ?? pane.leaf).find((candidate) => candidate.key === cell.key);
        if (snapshot && entry) await this.attachLeaf(entry, snapshot, navGen, pane);
        return;
      }
      case "take_control": {
        pane.controller?.requestControlTakeover();
        return;
      }
      case "wake": {
        await this.wakePane(pane);
        return;
      }
      case "refresh_preview": {
        this.refreshSleepingPaneManual(pane);
        return;
      }
      case "dashboard":
        return;
    }
  }

  private async createSession(pane: PaneRuntime): Promise<void> {
    const navGen = this.navigationGeneration;
    const mountToken = pane.mountToken;
    if (!this.paneCanAttach(pane, navGen)) return;
    const session = pane.activeSession;
    const targetKey = sessionKey(session);
    const stillCurrent = (): boolean =>
      this.paneCanAttach(pane, navGen)
      && pane.mountToken === mountToken
      && sessionKey(pane.activeSession) === targetKey;
    pane.cell.setState(Object.freeze({ kind: "resolving" }));
    this.renderPanePicker();
    let csrf: string;
    try {
      csrf = await refreshCSRFToken();
    } catch {
      if (!stillCurrent()) return;
      pane.cell.setState(Object.freeze({ kind: "create_failed", code: "unreachable", status: 0 }));
      this.renderPanePicker();
      return;
    }
    if (!stillCurrent()) return;
    let response: Response;
    const cellRect = pane.cell.element.getBoundingClientRect();
    const cellViewport = cellRect.width > 0 && cellRect.height > 0
      ? Object.freeze({ width: Math.round(cellRect.width), height: Math.round(cellRect.height) })
      : undefined;
    const birthSize = resolveNewSessionBirthSize(this.preferences.snapshot().preferences, cellViewport);
    try {
      response = await boundedFetch("/api/sessions", {
        method: "POST", cache: "no-store", credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-Persea-CSRF": csrf },
        body: JSON.stringify({
          realm: session.realm,
          server: session.server,
          name: session.name,
          ...(birthSize ? { columns: birthSize.columns, rows: birthSize.rows } : {}),
        }),
      });
    } catch (error) {
      if (!stillCurrent()) return;
      pane.cell.setState(error instanceof RequestTimeoutError
        ? Object.freeze({ kind: "failed", reason: "create_outcome_unknown" })
        : Object.freeze({ kind: "create_failed", code: "unreachable", status: 0 }));
      this.renderPanePicker();
      return;
    }
    if (!stillCurrent()) return;
    if (response.status !== 201) {
      const code = (await response.text().catch(() => "")).trim();
      if (!stillCurrent()) return;
      pane.cell.setState(Object.freeze({ kind: "create_failed", code: /^[a-z][a-z0-9_]{0,63}$/.test(code) ? code : "create_failed", status: response.status }));
      this.renderPanePicker();
      return;
    }
    const snapshot = await this.paneSnapshot(pane, navGen, stillCurrent);
    if (!stillCurrent()) return;
    const entry = leafEntries(this.view?.tree() ?? pane.leaf).find((candidate) => candidate.key === pane.cell.key);
    if (snapshot && entry) await this.attachLeaf(entry, snapshot, navGen, pane);
  }

  private async paneSnapshot(
    pane: PaneRuntime,
    navGen = this.navigationGeneration,
    stillCurrent: () => boolean = () => this.paneCanAttach(pane, navGen),
  ): Promise<InventorySnapshot | undefined> {
    try {
      const snapshot = await this.inventory.snapshot(undefined, this.inventory.latest()?.generation ?? -1);
      return stillCurrent() ? snapshot : undefined;
    } catch {
      if (stillCurrent()) {
        if (this.wakingKeys.has(pane.cell.key)) {
          this.failActiveWake(pane, "Could not wake pane — inventory unavailable.");
        } else {
          pane.cell.setState(Object.freeze({ kind: "failed", reason: "session_list_unavailable" }));
          this.renderPanePicker();
        }
      }
      return undefined;
    }
  }

  private retire(cell: WorkspaceCell): void {
    const active = this.panes.get(cell.key);
    if (active && active.cell === cell) {
      active.controller?.dispose("retired");
      this.panes.delete(cell.key);
      if (this.designated === cell.key) this.designated = this.panes.keys().next().value;
      return;
    }
    for (const [poolKey, entry] of Array.from(this.parkedPanes.entries())) {
      if (entry.pane.cell === cell) {
        entry.pane.controller?.dispose("retired");
        this.parkedPanes.delete(poolKey);
        return;
      }
    }
  }

  private hasUnsavedStructuralChanges(): boolean {
    if (!this.record || !this.workingTree) return false;
    const queue = this.saveQueues.get(this.record.workspaceId);
    const savedOrSavingTree = queue && !queue.isIdle() ? queue.desiredSnapshot.tree : this.record.tree;
    return !treesEqualIgnoringWeights(this.workingTree, savedOrSavingTree);
  }

  private pushUndo(
    liveTree: WorkspaceNode,
    durableTree?: WorkspaceNode,
    promotion?: Readonly<{ oldSlotKey: string; newSlotKey: string }>,
  ): void {
    const resolvedDurable = durableTree
      ?? (this.editing || !this.record ? liveTree : this.effectiveWorkspaceSnapshot(this.record).tree);
    const stacksSnapshot = serializeWorkspaceStacks(this.stacks);
    this.undoStack.push(Object.freeze({
      liveTree,
      durableTree: resolvedDurable,
      ...(Object.keys(stacksSnapshot).length > 0 ? { stacks: stacksSnapshot } : {}),
      ...(promotion ? { promotion: Object.freeze({ ...promotion }) } : {}),
    }));
    if (this.undoStack.length > UNDO_STACK_LIMIT) this.undoStack.shift();
  }

  private propagateUndoStackReplace(slotKey: SlotKey, oldMemberKey: string, nextSelector: SessionSelector): void {
    for (let i = 0; i < this.undoStack.length; i += 1) {
      const entry = this.undoStack[i]!;
      if (!entry.stacks) continue;
      const blocked = new Set(leafEntries(entry.liveTree).map((e) => e.key));
      const nextStacks = replaceMemberInStoredStacks(entry.stacks, slotKey, oldMemberKey, nextSelector, blocked);
      if (nextStacks === entry.stacks) continue;
      this.undoStack[i] = Object.freeze({
        liveTree: entry.liveTree,
        durableTree: entry.durableTree,
        ...(nextStacks ? { stacks: nextStacks } : {}),
        ...(entry.promotion ? { promotion: entry.promotion } : {}),
      });
    }
  }

  private propagateUndoStackRemove(slotKey: SlotKey, memberKey: string): void {
    for (let i = 0; i < this.undoStack.length; i += 1) {
      const entry = this.undoStack[i]!;
      if (!entry.stacks) continue;
      const nextStacks = removeMemberFromStoredStacks(entry.stacks, slotKey, memberKey);
      if (nextStacks === entry.stacks) continue;
      this.undoStack[i] = Object.freeze({
        liveTree: entry.liveTree,
        durableTree: entry.durableTree,
        ...(nextStacks ? { stacks: nextStacks } : {}),
        ...(entry.promotion ? { promotion: entry.promotion } : {}),
      });
    }
  }

  private willDisposePaneControllerOnPark(pane: PaneRuntime, disposeInstead = false): boolean {
    const controller = pane.controller;
    if (!controller || controller.state().disposed) return false;
    if (disposeInstead) return true;
    const coarse = this.win.matchMedia?.("(pointer: coarse)").matches === true;
    if (coarse) return true;
    return pane.identity === undefined || !this.hasRetainedSurface(pane) || controller.capabilityMode() !== "control";
  }

  private guardPaneVolatileComposerBeforeDispose(
    pane: PaneRuntime,
    disposeInstead: boolean,
    action: "switch" | "leave",
    targetLabel: string | undefined,
    proceed: () => void,
  ): void {
    const controller = pane.controller;
    if (!controller || !this.willDisposePaneControllerOnPark(pane, disposeInstead) || !controller.hasVolatileComposerContent()) {
      proceed();
      return;
    }
    const slotKey = pane.cell.key;
    const mountToken = pane.mountToken;
    const navGen = this.navigationGeneration;
    void controller.confirmDiscardVolatileComposer(action, targetLabel).then((confirmed) => {
      if (!confirmed || this.torndown || navGen !== this.navigationGeneration) return;
      if (this.panes.get(slotKey) !== pane || pane.mountToken !== mountToken) return;
      proceed();
    });
  }

  private commitStructuralSave(durableTree: WorkspaceNode, delayMs = 250): void {
    const record = this.record;
    if (!record || !this.options.workspaceAPI || this.editing || this.torndown) return;
    void refreshCSRFToken().catch(() => undefined);
    const queue = this.ensureSaveQueue(record);
    const base = this.effectiveWorkspaceSnapshot(record);
    const nextSnap = Object.freeze({
      name: base.name,
      description: base.description,
      tags: base.tags,
      tree: durableTree,
    });
    if (queue.state.kind === "failed") {
      queue.resumeWith(nextSnap, delayMs);
    } else {
      queue.set(nextSnap, delayMs);
    }
    this.renderPanePicker();
  }

  private persistPendingRecoveriesToSession(): void {
    const storage = safeSessionStorage(this.win);
    if (!storage) return;
    const recoveries = new Map<string, WorkspacePendingRecovery>();
    for (const [workspaceId, queue] of this.saveQueues.entries()) {
      const exported = queue.exportPendingRecovery();
      if (exported) recoveries.set(workspaceId, exported);
    }
    writePendingWorkspaceRecoveries(storage, recoveries);
  }

  private handleLiveWeightChange(next: WorkspaceNode, weightChange: WorkspaceWeightChange | undefined, phase: WorkspaceTreeChangePhase | undefined): void {
    if (this.saving || this.torndown) return;
    // Merge only the changed split seam weights into the canonical tree so a
    // divider nudge can never overwrite newly committed pane labels (aliasHint).
    const canonical = (this.editing && this.draft) ? this.draft : this.workingTree;
    let updated = next;
    if (canonical && weightChange) {
      const merged = applySplitWeightsByMatch(
        canonical,
        weightChange.path,
        weightChange.direction,
        weightChange.childSignatures,
        weightChange.weights,
      );
      if (merged.ok) updated = merged.value;
    }
    this.workingTree = updated;
    if (this.editing) {
      this.draft = updated;
      if (weightChange) {
        this.refreshEditorDiagram();
        if (phase === "commit") {
          this.flushPendingAliases(false);
          if (this.editSession) this.editSession.sessionMutated = true;
          this.syncEditorToolbarButtons();
          // Divider drag saves 400ms after drag end (never during pointer moves).
          this.scheduleEditSave(400);
        }
      }
      return;
    }
    if (phase === "commit" && weightChange && this.record) {
      writeDeviceWeight(
        safeLocalStorage(this.win),
        this.record.workspaceId,
        splitSeamKey(weightChange.direction, weightChange.childSignatures),
        weightChange.weights,
      );
    } else if (phase === "commit" && this.isScratch()) {
      this.persistScratchIfActive(updated);
    }
  }

  private currentStacksScope(): WorkspaceStacksScope | undefined {
    if (this.record) return Object.freeze({ kind: "saved" as const, id: this.record.workspaceId });
    if (this.scratchId) return Object.freeze({ kind: "scratch" as const, id: this.scratchId });
    return undefined;
  }

  private persistStacks(): void {
    writeStoredWorkspaceStacks(this.currentStacksScope(), this.stacks, this.win);
  }

  private renderSlotTabs(slotKey: SlotKey, snapshot?: InventorySnapshot): void {
    const pane = this.panes.get(slotKey);
    if (!pane) return;
    const stack = this.stacks.get(slotKey);
    if (!stack || stack.members.length < 2) {
      pane.cell.setTabs(undefined);
      return;
    }
    const snap = snapshot ?? this.inventory.latest();
    const prefs = readAgentPreferences(safeLocalStorage(this.win) ?? null);
    const nowMs = Date.now();
    const tabs: WorkspaceCellTabItem[] = stack.members.map((member) => {
      const mKey = sessionKey(member);
      const isAnchor = mKey === slotKey;
      const active = mKey === stack.activeKey;
      const alias = (isAnchor ? pane.leaf.aliasHint : this.stackedLeafMeta.get(mKey)?.aliasHint) ?? globalAliasForSelector(snap, member);
      const resolved = snap ? resolveLeaf(snap, member) : undefined;
      const sess = resolved && resolved.kind === "resolved" ? resolved.session : undefined;
      const agentBadge = sess
        ? buildPaneAgentBadge(sess, prefs, this.agentTracker.isFinished(sess.agent?.handle ?? sess.draftScope), nowMs)
        : undefined;
      const label = alias ?? member.name;
      return Object.freeze({
        key: mKey,
        session: member,
        label,
        isAnchor,
        active,
        ...(agentBadge ? { agentBadge } : {}),
        tooltip: `${label}${alias && alias !== member.name ? ` (${member.name})` : ""} · ${member.realm} · ${member.server}`,
      });
    });

    const activeTab = tabs.find((t) => t.active) ?? tabs[0]!;
    const actions: WorkspaceCellTabMenuAction[] = [];
    const baseTree = (this.editing && this.draft) ? this.draft : (this.workingTree ?? this.view?.tree());
    const entries = baseTree ? leafEntries(baseTree) : [];
    const canSplitMore = entries.length < PANE_CAP;
    if (canSplitMore) {
      if (this.canDropTabOnSlot(slotKey, activeTab.key, slotKey, "right")) {
        actions.push(Object.freeze({
          id: "split-right",
          label: `Split ${activeTab.label} out right`,
          run: () => this.splitTabOut(slotKey, activeTab.key, slotKey, "right"),
        }));
      }
      if (this.canDropTabOnSlot(slotKey, activeTab.key, slotKey, "bottom")) {
        actions.push(Object.freeze({
          id: "split-below",
          label: `Split ${activeTab.label} out below`,
          run: () => this.splitTabOut(slotKey, activeTab.key, slotKey, "bottom"),
        }));
      }
    }
    const otherSlots = entries.filter((entry) => entry.key !== slotKey);
    for (const other of otherSlots) {
      const otherPane = this.panes.get(other.key);
      const otherLabel = otherPane ? this.paneDisplayLabel(otherPane) : (other.leaf.aliasHint ?? other.leaf.session.name);
      actions.push(Object.freeze({
        id: `move-to:${other.key}`,
        label: `Move ${activeTab.label} to ${otherLabel}`,
        run: () => this.moveTabToSlot(slotKey, activeTab.key, other.key),
      }));
    }
    for (const other of otherSlots) {
      const otherPane = this.panes.get(other.key);
      const otherLabel = otherPane ? this.paneDisplayLabel(otherPane) : (other.leaf.aliasHint ?? other.leaf.session.name);
      actions.push(Object.freeze({
        id: `swap:${other.key}`,
        label: otherSlots.length === 1 ? "Swap panes" : `Swap with ${otherLabel}`,
        run: () => this.swapPanes(slotKey, other.key),
      }));
    }
    actions.push(Object.freeze({
      id: "remove-tab",
      label: `Remove ${activeTab.label} from pane`,
      dividerBefore: actions.length > 0,
      run: () => this.removeSlotTab(slotKey, activeTab.key),
    }));

    pane.cell.setTabs(Object.freeze({
      tabs: Object.freeze(tabs),
      actions: Object.freeze(actions),
    }));
  }

  private renderAllSlotTabs(snapshot?: InventorySnapshot): void {
    const snap = snapshot ?? this.inventory.latest();
    for (const slotKey of this.panes.keys()) {
      this.renderSlotTabs(slotKey, snap);
    }
  }

  private makeDetachedCellShim(
    slotKey: SlotKey,
    leafNode: WorkspaceLeaf,
    activeSession: SessionSelector,
    mount: HTMLDivElement,
    initialState: PaneState,
  ): WorkspaceCell {
    let curState = initialState;
    let curLeaf = leafNode;
    let curActive = activeSession;
    return {
      get key() { return slotKey; },
      get leaf() { return curLeaf; },
      get activeSession() { return curActive; },
      element: mount,
      mount,
      setLeaf(next) { curLeaf = next; },
      setActiveSession(next) { curActive = next; },
      setTabs() { /* detached */ },
      setIdentity() { /* detached */ },
      setState(next) { curState = next; },
      setTakeoverStatus() { /* detached */ },
      setRetainedSurface() { /* detached */ },
      setRetainedSleepSurface() { /* detached */ },
      retainedSleepFrame() { return undefined; },
      clearSleepingPreview() { /* detached */ },
      isFocusInTabsBar() { return false; },
      setSwitched() { /* detached */ },
      setAgentBadge() { /* detached */ },
      state() { return curState; },
    };
  }

  private currentPoolOwnerId(): string | undefined {
    if (this.record) return this.record.workspaceId;
    if (this.scratchId) return `scratch:${this.scratchId}`;
    return undefined;
  }

  private parkPaneControllerIntoTabPool(pane: PaneRuntime, disposeInstead = false): void {
    pane.mountToken = ++this.paneMountSeq;
    const controller = pane.controller;
    const coarse = this.win.matchMedia?.("(pointer: coarse)").matches === true;
    const canPool = !disposeInstead
      && !coarse
      && controller !== undefined
      && !controller.state().disposed
      && pane.identity !== undefined
      && this.hasRetainedSurface(pane)
      && controller.capabilityMode() === "control";
    if (canPool && controller && pane.identity) {
      const parkHost = this.win.document.createElement("div");
      const parkedPane: PaneRuntime = {
        cell: this.makeDetachedCellShim(pane.cell.key, pane.leaf, pane.activeSession, parkHost, pane.cell.state()),
        leaf: pane.leaf,
        activeSession: pane.activeSession,
        controller,
        identity: pane.identity,
        committedIncarnation: pane.committedIncarnation,
        columns: pane.columns,
        rows: pane.rows,
        live: pane.live,
        controlMode: pane.controlMode,
        adoptAttempts: 0,
        lastClose: pane.lastClose,
        transportGeneration: pane.transportGeneration,
        projectionDetail: pane.projectionDetail,
      };
      const poolKey = `${pane.identity.incarnationKey}#${++this.poolSequence}`;
      const canWarm = pane.live
        && !controller.isSuspended()
        && this.warmMaxPanes > 0
        && this.warmIdleMs > 0;
      controller.setPresented(false);
      controller.cancelPendingAuthority();
      controller.reparentTo(parkHost, true);
      controller.setHostPolicy(this.paneHostPolicy(parkedPane));
      if (!canWarm) {
        controller.suspend();
        parkedPane.live = false;
      }
      const entry: PooledPaneEntry = {
        poolKey,
        origin: "tab",
        workspaceId: this.currentPoolOwnerId(),
        pane: parkedPane,
        detachedHost: parkHost,
        lastUsedAt: Date.now(),
        warm: canWarm,
      };
      if (canWarm) {
        entry.warmTimer = this.win.setTimeout(() => this.demoteWarmEntry(poolKey), this.warmIdleMs);
      }
      this.parkedPanes.set(poolKey, entry);
      this.enforceWorkspacePoolBudget();
    } else {
      controller?.dispose("retired");
    }
    pane.controller = undefined;
    pane.identity = undefined;
    pane.committedIncarnation = undefined;
    pane.live = false;
    pane.adoptAttempts = 0;
    pane.recoverAttempts = 0;
    pane.projectionDetail = undefined;
    pane.lastClose = undefined;
    pane.cell.setRetainedSurface(false);
    pane.cell.mount.replaceChildren();
  }

  private mountOrAttachSessionInSlot(
    pane: PaneRuntime,
    nextSession: SessionSelector,
    focusTerminal: boolean,
  ): void {
    const slotKey = pane.cell.key;
    // Idempotent guard: if this pane ALREADY holds an active controller for
    // `nextSession`, avoid resetting state to "resolving" or issuing a duplicate attach.
    if (pane.controller !== undefined && !pane.controller.state().disposed && sameSession(pane.activeSession, nextSession)) {
      this.syncPaneIdentity(pane);
      this.renderAllSlotTabs();
      this.applyFocusMarks();
      this.renderPanePicker();
      this.renderWorkspaceStrip();
      this.agentsMenu?.sync();
      const coarse = this.win.matchMedia?.("(pointer: coarse)").matches === true;
      if (focusTerminal && !coarse) {
        this.focusPane(slotKey, true);
      }
      return;
    }

    pane.mountToken = ++this.paneMountSeq;
    pane.adoptAttempts = 0;
    pane.recoverAttempts = 0;
    pane.activeSession = nextSession;
    pane.cell.setActiveSession(nextSession);
    pane.sleepTarget = undefined;
    this.syncPaneIdentity(pane);

    const navGen = this.navigationGeneration;
    if (this.isKeySleeping(slotKey)) {
      const nextKey = sessionKey(nextSession);
      this.retireParkedMatching((entry) => sessionKey(this.paneLiveSelector(entry.pane)) === nextKey);
      this.cancelSleepPreviewForKey(slotKey);
      this.sleepPreviewFetchedAt.delete(slotKey);
      pane.cell.clearSleepingPreview();
      this.hydrateSleepingPane(pane, this.inventory.latest(), navGen, false, true);
      this.renderAllSlotTabs();
      this.applyFocusMarks();
      this.renderPanePicker();
      this.agentsMenu?.sync();
      return;
    }

    const cachedSnapshot = this.inventory.latest();
    const resolved = cachedSnapshot ? resolveLeaf(cachedSnapshot, nextSession) : undefined;
    const targetIncarnation = resolved && resolved.kind === "resolved" ? resolved.identity.incarnationKey : undefined;
    const pooled = this.findReusablePoolEntry(nextSession, targetIncarnation, new Set());
    if (pooled && pooled.pane.controller && !pooled.pane.controller.state().disposed) {
      this.clearWarmTimer(pooled);
      this.parkedPanes.delete(pooled.poolKey);
      if (!pooled.detachedHost) {
        this.view?.dropParkedCellWrapper(pooled.poolKey);
      }
      const controller = pooled.pane.controller;
      pane.controller = controller;
      pane.identity = pooled.pane.identity;
      pane.committedIncarnation = pooled.pane.committedIncarnation;
      pane.columns = pooled.pane.columns;
      pane.rows = pooled.pane.rows;
      pane.live = pooled.pane.live;
      pane.controlMode = pooled.pane.controlMode;
      pane.lastClose = pooled.pane.lastClose;
      pane.transportGeneration = pooled.pane.transportGeneration;
      pane.projectionDetail = pooled.pane.projectionDetail;
      controller.reparentTo(pane.cell.mount, true);
      controller.setHostPolicy(this.paneHostPolicy(pane), cachedSnapshot?.generation);
      controller.setFontScopeContext(this.currentFontScopeContext());
      pane.cell.setRetainedSurface(this.hasRetainedSurface(pane));
      try {
        this.resumePooledPane(pane, pooled.lastUsedAt);
      } catch {
        pane.cell.setState(Object.freeze({ kind: "failed", reason: "attach_failed" }));
      }
    } else {
      const entry = leafEntries(this.workingTree ?? this.view?.tree() ?? pane.leaf)
        .find((candidate) => candidate.key === slotKey);
      pane.cell.setState(Object.freeze({ kind: "resolving" }));
      if (entry) {
        void this.attachAddedEntries([{ entry, pane }], navGen);
      }
    }

    this.designated = slotKey;
    this.engageComposer("workspace");
    this.renderAllSlotTabs();
    this.applyFocusMarks();
    this.renderPanePicker();
    this.renderWorkspaceStrip();
    this.agentsMenu?.sync();
    const coarse = this.win.matchMedia?.("(pointer: coarse)").matches === true;
    if (focusTerminal && !coarse) {
      this.focusPane(slotKey, true);
    }
  }

  private canOpenSessionAsTabInPane(pane: PaneRuntime, target: DashboardSession): boolean {
    if (this.saving || this.torndown || !this.view) return false;
    const selector: SessionSelector = Object.freeze({ realm: target.realm, server: target.server, name: target.name });
    if (sameSession(this.paneLiveSelector(pane), selector)) return false;
    for (const other of this.panes.values()) {
      if (other.identity && sameSession(other.identity.selector, selector)) return false;
    }
    return canAddTabToSlot(this.stacks, pane.cell.key, selector);
  }

  private openSessionAsTabInPane(pane: PaneRuntime, target: DashboardSession): void {
    if (this.saving || this.torndown || !this.view) return;
    const slotKey = pane.cell.key;
    const selector: SessionSelector = Object.freeze({ realm: target.realm, server: target.server, name: target.name });
    this.guardPaneVolatileComposerBeforeDispose(pane, false, "switch", target.name, () => {
      if (this.saving || this.torndown || !this.view) return;
      const nextStacks = addTabToSlot(this.stacks, slotKey, selector, true);
      if (!nextStacks) {
        if (totalWorkspaceMemberCount(this.stacks) >= WORKSPACE_STACK_MEMBER_CAP) {
          this.setHeaderNotice(`At most ${WORKSPACE_STACK_MEMBER_CAP} sessions can be open in one workspace.`);
        }
        return;
      }
      this.setHeaderNotice("");
      this.stacks = nextStacks;
      this.persistStacks();
      this.parkPaneControllerIntoTabPool(pane, this.isKeySleeping(slotKey));
      this.mountOrAttachSessionInSlot(pane, selector, true);
    });
  }

  private selectSlotTab(slotKey: SlotKey, memberKey: string, focusTerminal: boolean): void {
    if (this.saving || this.torndown || !this.view) return;
    const pane = this.panes.get(slotKey);
    const stack = this.stacks.get(slotKey);
    if (!pane || !stack) return;
    const targetSel = stack.members.find((sel) => sessionKey(sel) === memberKey);
    if (!targetSel) return;
    if (sessionKey(pane.activeSession) === memberKey && !this.paneIsSwitched(pane)) {
      this.activatePaneFromHeader(slotKey);
      return;
    }
    this.guardPaneVolatileComposerBeforeDispose(pane, false, "switch", targetSel.name, () => {
      if (this.saving || this.torndown || !this.view) return;
      this.stacks = activateTabInSlot(this.stacks, slotKey, memberKey);
      this.persistStacks();
      this.parkPaneControllerIntoTabPool(pane, false);
      this.mountOrAttachSessionInSlot(pane, targetSel, focusTerminal);
    });
  }

  private reorderSlotTab(slotKey: SlotKey, memberKey: string, beforeKey?: string): void {
    if (this.saving || this.torndown) return;
    const next = reorderTabInSlot(this.stacks, slotKey, memberKey, beforeKey);
    if (next === this.stacks) return;
    this.stacks = next;
    this.persistStacks();
    this.renderSlotTabs(slotKey);
  }

  private removeSlotTab(slotKey: SlotKey, memberKey: string): void {
    if (this.saving || this.torndown || !this.view) return;
    const pane = this.panes.get(slotKey);
    if (!pane) return;
    const wasActive = sessionKey(pane.activeSession) === memberKey;
    const focusWasInTabsBar = pane.cell.isFocusInTabsBar();
    this.guardPaneVolatileComposerBeforeDispose(pane, wasActive, "leave", undefined, () => {
      if (this.saving || this.torndown || !this.view) return;
      const curPane = this.panes.get(slotKey);
      if (!curPane) return;
      const outcome = removeTabFromSlot(this.stacks, slotKey, memberKey);
      if (outcome.kind === "invalid") return;
      this.stackedLeafMeta.delete(memberKey);

      const curWasActive = sessionKey(curPane.activeSession) === memberKey;
      const nextSlotKey = outcome.kind === "promote_anchor" ? outcome.newSlotKey : slotKey;
      const remainingCount = slotMembers(outcome.state, nextSlotKey).length;
      const keepTabStripFocus = focusWasInTabsBar && remainingCount >= 2;
      // Removing a tab NEVER kills the tmux session, but does release any pooled lease for that tab.
      this.retireParkedMatching((entry) => sessionKey(this.paneLiveSelector(entry.pane)) === memberKey);

      if (outcome.kind === "updated") {
        this.stacks = outcome.state;
        this.persistStacks();
        this.propagateUndoStackRemove(slotKey, memberKey);
        if (curWasActive) {
          this.parkPaneControllerIntoTabPool(curPane, true);
          this.mountOrAttachSessionInSlot(curPane, outcome.nextActive, !keepTabStripFocus);
        } else {
          this.renderAllSlotTabs();
          this.renderPanePicker();
          this.agentsMenu?.sync();
        }
        return;
      }

      // Anchor tab removed -> promote the next remaining member to the saved leaf
      // (clearing the departing anchor's aliasHint/role so an unrelated session never inherits them).
      const base = (this.editing && this.draft) ? this.draft : (this.workingTree ?? this.view.tree());
      const entry = leafEntries(base).find((candidate) => candidate.key === outcome.oldSlotKey);
      if (!entry) return;
      const replacedLive = replaceLeafSession(base, entry.path, outcome.newAnchor, false);
      if (!replacedLive.ok) {
        this.setHeaderNotice(workspaceRefusalMessage(replacedLive.refusal));
        return;
      }
      const savedBefore = !this.editing && this.record ? this.effectiveWorkspaceSnapshot(this.record).tree : undefined;
      this.pushUndo(base, savedBefore, { oldSlotKey: outcome.oldSlotKey, newSlotKey: outcome.newSlotKey });
      this.setHeaderNotice("");

      migrateSingleWorkspaceDeviceStateForLeafPromotion(
        this.currentSleepScope(),
        this.record?.workspaceId,
        outcome.oldSlotKey,
        outcome.newSlotKey,
        this.win,
      );
      const nextLeaf = leafEntries(replacedLive.value).find((candidate) => candidate.key === outcome.newSlotKey)?.leaf;
      if (!nextLeaf) return;

      this.stacks = outcome.state;
      this.persistStacks();

      if (curWasActive) {
        this.parkPaneControllerIntoTabPool(curPane, true);
      }
      if (this.view.rekeyCell(outcome.oldSlotKey, outcome.newSlotKey, nextLeaf)) {
        this.panes.delete(outcome.oldSlotKey);
        curPane.leaf = nextLeaf;
        this.panes.set(outcome.newSlotKey, curPane);
        if (this.designated === outcome.oldSlotKey) this.designated = outcome.newSlotKey;
        this.workingTree = replacedLive.value;
        this.persistScratchIfActive(replacedLive.value);
        this.updateViewPreservingScroll(replacedLive.value);
      }
      if (curWasActive) {
        this.mountOrAttachSessionInSlot(curPane, outcome.nextActive, !keepTabStripFocus);
      } else {
        this.syncPaneIdentity(curPane);
        this.renderAllSlotTabs();
        this.renderPanePicker();
        this.agentsMenu?.sync();
      }

      if (this.editing) {
        this.draft = this.workingTree;
        if (this.editSession) this.editSession.sessionMutated = true;
        this.renderEditor();
        this.scheduleEditSave(250);
      } else if (savedBefore) {
        const savedEntry = leafEntries(savedBefore).find((candidate) => candidate.key === outcome.oldSlotKey);
        const durableReplaced = savedEntry ? replaceLeafSession(savedBefore, savedEntry.path, outcome.newAnchor, false) : undefined;
        const durableTree = durableReplaced?.ok
          ? durableReplaced.value
          : applyStoredWeights(replacedLive.value, extractSplitWeights(savedBefore));
        this.commitStructuralSave(durableTree, 250);
      }
    });
  }

  private canCombineSlots(fromSlotKey: SlotKey, toSlotKey: SlotKey): boolean {
    if (fromSlotKey === toSlotKey) return false;
    return combineSlotIntoTarget(this.stacks, fromSlotKey, toSlotKey).kind === "combined";
  }

  private combineSlots(fromSlotKey: SlotKey, toSlotKey: SlotKey): void {
    if (this.saving || this.torndown || !this.view) return;
    if (this.editing) this.flushPendingAliases(false);
    const outcome = combineSlotIntoTarget(this.stacks, fromSlotKey, toSlotKey);
    if (outcome.kind !== "combined") {
      if (outcome.reason === "cap") {
        this.setHeaderNotice(`At most ${WORKSPACE_STACK_MEMBER_CAP} sessions can be stacked in one workspace.`);
      }
      return;
    }
    const base = (this.editing && this.draft) ? this.draft : (this.workingTree ?? this.view.tree());
    const fromEntry = leafEntries(base).find((candidate) => candidate.key === fromSlotKey);
    if (!fromEntry) return;
    if (fromEntry.leaf.aliasHint || fromEntry.leaf.role) {
      this.stackedLeafMeta.set(fromSlotKey, Object.freeze({
        ...(fromEntry.leaf.aliasHint ? { aliasHint: fromEntry.leaf.aliasHint } : {}),
        ...(fromEntry.leaf.role ? { role: fromEntry.leaf.role } : {}),
      }));
    }
    const removedLive = removeLeaf(base, fromEntry.path);
    if (!removedLive.ok) {
      this.setHeaderNotice(workspaceRefusalMessage(removedLive.refusal));
      return;
    }
    const savedBefore = !this.editing && this.record ? this.effectiveWorkspaceSnapshot(this.record).tree : undefined;
    this.pushUndo(base, savedBefore);
    this.setHeaderNotice("");

    // Park departing slot's live controller into Warm tab pool BEFORE removing its cell
    // so flipping into `toSlotKey` reuses its exact live WebSocket with 0 ms reconnect!
    // If `toSlotKey` is sleeping, retire incoming sockets immediately so Wake never hits lease_held.
    const destSleeping = this.isKeySleeping(toSlotKey);
    const fromMembers = slotMembers(this.stacks, fromSlotKey);
    const fromPane = this.panes.get(fromSlotKey);
    if (fromPane) this.parkPaneControllerIntoTabPool(fromPane, destSleeping);
    if (destSleeping) {
      const movingKeys = new Set(fromMembers.map(sessionKey));
      this.retireParkedMatching((entry) => movingKeys.has(sessionKey(this.paneLiveSelector(entry.pane))));
    }

    this.stacks = outcome.state;
    this.persistStacks();
    this.applyLiveTree(removedLive.value, false);

    const toPane = this.panes.get(toSlotKey);
    if (toPane) {
      if (sessionKey(toPane.activeSession) !== sessionKey(outcome.nextActive)) {
        this.parkPaneControllerIntoTabPool(toPane, destSleeping);
        this.mountOrAttachSessionInSlot(toPane, outcome.nextActive, true);
      } else {
        this.renderAllSlotTabs();
      }
    }

    if (this.editing) {
      this.draft = this.workingTree;
      if (this.editSession) this.editSession.sessionMutated = true;
      this.renderEditor();
      this.scheduleEditSave(250);
    } else if (savedBefore) {
      const savedFrom = leafEntries(savedBefore).find((candidate) => candidate.key === fromSlotKey);
      const durableRemoved = savedFrom ? removeLeaf(savedBefore, savedFrom.path) : undefined;
      const durableTree = durableRemoved?.ok
        ? durableRemoved.value
        : applyStoredWeights(removedLive.value, extractSplitWeights(savedBefore));
      this.commitStructuralSave(durableTree, 250);
    }
  }

  private swapPanes(fromKey: string, toKey: string): void {
    if (this.saving || this.torndown || !this.view) return;
    if (this.editing) this.flushPendingAliases(false);
    const base = (this.editing && this.draft) ? this.draft : (this.workingTree ?? this.view.tree());
    const moved = moveLeaf(base, fromKey, toKey, "center");
    if (!moved.ok) {
      this.setHeaderNotice(workspaceRefusalMessage(moved.refusal));
      return;
    }
    const savedBefore = !this.editing && this.record ? this.effectiveWorkspaceSnapshot(this.record).tree : undefined;
    this.pushUndo(base, savedBefore);
    this.setHeaderNotice("");
    this.applyLiveTree(moved.value, false);
    if (this.editing) {
      this.draft = this.workingTree;
      if (this.editSession) this.editSession.sessionMutated = true;
      this.renderEditor();
      this.scheduleEditSave(250);
    } else if (savedBefore) {
      const durableMoved = moveLeaf(savedBefore, fromKey, toKey, "center");
      const durableTree = durableMoved.ok
        ? durableMoved.value
        : applyStoredWeights(moved.value, extractSplitWeights(savedBefore));
      this.commitStructuralSave(durableTree, 250);
    }
  }

  private canDropTabOnSlot(fromSlotKey: SlotKey, memberKey: string, toSlotKey: SlotKey, zone: DockZone): boolean {
    if (this.saving || this.torndown || !this.view) return false;
    const fromStack = this.stacks.get(fromSlotKey);
    if (!fromStack || !fromStack.members.some((sel) => sessionKey(sel) === memberKey)) return false;
    if (zone === "center") {
      return fromSlotKey !== toSlotKey && this.stacks.has(toSlotKey);
    }
    if (fromStack.members.length < 2) return false;
    const base = (this.editing && this.draft) ? this.draft : (this.workingTree ?? this.view.tree());
    const entries = leafEntries(base);
    if (entries.length >= PANE_CAP) return false;
    const targetEntry = entries.find((entry) => entry.key === toSlotKey);
    if (!targetEntry) return false;
    const direction: SplitDirection = zone === "left" || zone === "right" ? "row" : "column";
    const position = zone === "left" || zone === "top" ? "before" : "after";
    const tabSel = fromStack.members.find((sel) => sessionKey(sel) === memberKey)!;
    // Preview tree with anchor promotion if needed.
    let previewTree = base;
    if (memberKey === fromSlotKey) {
      const remaining = fromStack.members.filter((sel) => sessionKey(sel) !== memberKey);
      const fromEntry = entries.find((entry) => entry.key === fromSlotKey);
      if (!fromEntry || remaining.length === 0) return false;
      const promoted = replaceLeafSession(base, fromEntry.path, remaining[0]!);
      if (!promoted.ok) return false;
      previewTree = promoted.value;
    }
    const nextTargetKey = toSlotKey === fromSlotKey && memberKey === fromSlotKey
      ? sessionKey(fromStack.members.find((sel) => sessionKey(sel) !== memberKey)!)
      : toSlotKey;
    const nextTargetEntry = leafEntries(previewTree).find((entry) => entry.key === nextTargetKey);
    if (!nextTargetEntry) return false;
    return splitLeaf(previewTree, nextTargetEntry.path, direction, leaf(tabSel), position).ok;
  }

  private dropTabOnSlot(fromSlotKey: SlotKey, memberKey: string, toSlotKey: SlotKey, zone: DockZone): void {
    if (zone === "center") {
      this.moveTabToSlot(fromSlotKey, memberKey, toSlotKey);
      return;
    }
    this.splitTabOut(fromSlotKey, memberKey, toSlotKey, zone);
  }

  private moveTabToSlot(fromSlotKey: SlotKey, memberKey: string, toSlotKey: SlotKey, beforeKey?: string): void {
    if (this.saving || this.torndown || !this.view) return;
    const initialToPane = this.panes.get(toSlotKey);
    const destSleeping = this.isKeySleeping(toSlotKey);
    const initialFromPane = this.panes.get(fromSlotKey);
    const runMove = (): void => {
      if (this.saving || this.torndown || !this.view) return;
      if (this.editing) this.flushPendingAliases(false);
      const outcome = moveTabBetweenSlots(this.stacks, fromSlotKey, memberKey, toSlotKey, beforeKey);
      if (outcome.kind !== "moved") return;

      const curDestSleeping = this.isKeySleeping(toSlotKey);
      const fromPane = this.panes.get(fromSlotKey);
      const wasActiveInFrom = fromPane !== undefined && sessionKey(fromPane.activeSession) === memberKey;
      if (fromPane && wasActiveInFrom) {
        this.parkPaneControllerIntoTabPool(fromPane, curDestSleeping);
      }
      if (curDestSleeping) {
        this.retireParkedMatching((entry) => sessionKey(this.paneLiveSelector(entry.pane)) === memberKey);
      }

      const base = (this.editing && this.draft) ? this.draft : (this.workingTree ?? this.view.tree());
      const savedBefore = !this.editing && this.record ? this.effectiveWorkspaceSnapshot(this.record).tree : undefined;

      if (outcome.collapseFromSlot) {
        const fromEntry = leafEntries(base).find((entry) => entry.key === fromSlotKey);
        if (!fromEntry) return;
        const removedLive = removeLeaf(base, fromEntry.path);
        if (!removedLive.ok) {
          this.setHeaderNotice(workspaceRefusalMessage(removedLive.refusal));
          return;
        }
        this.pushUndo(base, savedBefore);
        this.stacks = outcome.state;
        this.persistStacks();
        this.applyLiveTree(removedLive.value, false);
        if (this.editing) {
          this.draft = this.workingTree;
          if (this.editSession) this.editSession.sessionMutated = true;
          this.renderEditor();
          this.scheduleEditSave(250);
        } else if (savedBefore) {
          const savedFrom = leafEntries(savedBefore).find((entry) => entry.key === fromSlotKey);
          const durableRemoved = savedFrom ? removeLeaf(savedBefore, savedFrom.path) : undefined;
          const durableTree = durableRemoved?.ok
            ? durableRemoved.value
            : applyStoredWeights(removedLive.value, extractSplitWeights(savedBefore));
          this.commitStructuralSave(durableTree, 250);
        }
      } else if (outcome.promoteAnchor) {
        const fromEntry = leafEntries(base).find((entry) => entry.key === fromSlotKey);
        if (!fromEntry) return;
        if (fromEntry.leaf.aliasHint || fromEntry.leaf.role) {
          this.stackedLeafMeta.set(fromSlotKey, Object.freeze({
            ...(fromEntry.leaf.aliasHint ? { aliasHint: fromEntry.leaf.aliasHint } : {}),
            ...(fromEntry.leaf.role ? { role: fromEntry.leaf.role } : {}),
          }));
        }
        const replacedLive = replaceLeafSession(base, fromEntry.path, outcome.promoteAnchor.newAnchor, false);
        if (!replacedLive.ok) {
          this.setHeaderNotice(workspaceRefusalMessage(replacedLive.refusal));
          return;
        }
        this.pushUndo(base, savedBefore, { oldSlotKey: outcome.promoteAnchor.oldSlotKey, newSlotKey: outcome.promoteAnchor.newSlotKey });
        migrateSingleWorkspaceDeviceStateForLeafPromotion(
          this.currentSleepScope(),
          this.record?.workspaceId,
          outcome.promoteAnchor.oldSlotKey,
          outcome.promoteAnchor.newSlotKey,
          this.win,
        );
        this.stacks = outcome.state;
        this.persistStacks();
        const nextLeaf = leafEntries(replacedLive.value).find((entry) => entry.key === outcome.promoteAnchor!.newSlotKey)?.leaf;
        if (fromPane && nextLeaf && this.view.rekeyCell(outcome.promoteAnchor.oldSlotKey, outcome.promoteAnchor.newSlotKey, nextLeaf)) {
          this.panes.delete(outcome.promoteAnchor.oldSlotKey);
          fromPane.leaf = nextLeaf;
          this.panes.set(outcome.promoteAnchor.newSlotKey, fromPane);
          if (this.designated === outcome.promoteAnchor.oldSlotKey) this.designated = outcome.promoteAnchor.newSlotKey;
          this.workingTree = replacedLive.value;
          this.persistScratchIfActive(replacedLive.value);
          this.updateViewPreservingScroll(replacedLive.value);
        }
        if (fromPane && wasActiveInFrom) {
          const nextFromSel = slotActiveSelector(this.stacks, outcome.promoteAnchor.newSlotKey) ?? outcome.promoteAnchor.newAnchor;
          this.mountOrAttachSessionInSlot(fromPane, nextFromSel, false);
        }
        if (this.editing) {
          this.draft = this.workingTree;
          if (this.editSession) this.editSession.sessionMutated = true;
          this.renderEditor();
          this.scheduleEditSave(250);
        } else if (savedBefore) {
          const savedFrom = leafEntries(savedBefore).find((entry) => entry.key === fromSlotKey);
          const durableReplaced = savedFrom ? replaceLeafSession(savedBefore, savedFrom.path, outcome.promoteAnchor.newAnchor, false) : undefined;
          const durableTree = durableReplaced?.ok
            ? durableReplaced.value
            : applyStoredWeights(replacedLive.value, extractSplitWeights(savedBefore));
          this.commitStructuralSave(durableTree, 250);
        }
      } else {
        this.stacks = outcome.state;
        this.persistStacks();
        if (fromPane && wasActiveInFrom) {
          const nextFromSel = slotActiveSelector(this.stacks, fromSlotKey) ?? fromPane.leaf.session;
          this.mountOrAttachSessionInSlot(fromPane, nextFromSel, false);
        }
      }

      const toPane = this.panes.get(toSlotKey);
      if (toPane) {
        this.parkPaneControllerIntoTabPool(toPane, curDestSleeping);
        this.mountOrAttachSessionInSlot(toPane, outcome.tab, true);
      }
    };
    const guardTo = (): void => {
      if (initialToPane) {
        this.guardPaneVolatileComposerBeforeDispose(initialToPane, destSleeping, "switch", undefined, runMove);
      } else {
        runMove();
      }
    };
    if (initialFromPane && sessionKey(initialFromPane.activeSession) === memberKey) {
      this.guardPaneVolatileComposerBeforeDispose(initialFromPane, destSleeping, "switch", undefined, guardTo);
    } else {
      guardTo();
    }
  }

  private splitTabOut(slotKey: SlotKey, memberKey: string, targetSlotKey: SlotKey, edge: Exclude<DockZone, "center">): void {
    if (this.saving || this.torndown || !this.view) return;
    const initialFromPane = this.panes.get(slotKey);
    if (initialFromPane && sessionKey(initialFromPane.activeSession) === memberKey) {
      this.guardPaneVolatileComposerBeforeDispose(initialFromPane, false, "switch", undefined, () => {
        this.splitTabOutNow(slotKey, memberKey, targetSlotKey, edge);
      });
      return;
    }
    this.splitTabOutNow(slotKey, memberKey, targetSlotKey, edge);
  }

  private splitTabOutNow(slotKey: SlotKey, memberKey: string, targetSlotKey: SlotKey, edge: Exclude<DockZone, "center">): void {
    if (this.saving || this.torndown || !this.view) return;
    if (this.editing) this.flushPendingAliases(false);
    const outcome = splitTabOutOfSlot(this.stacks, slotKey, memberKey);
    if (outcome.kind !== "split_out") return;

    const base = (this.editing && this.draft) ? this.draft : (this.workingTree ?? this.view.tree());
    let nextTree = base;
    let effectiveTargetKey = targetSlotKey;
    const savedMeta = this.stackedLeafMeta.get(memberKey);
    let carriedAliasHint = savedMeta?.aliasHint;
    let carriedRole = savedMeta?.role;
    if (outcome.promoteAnchor) {
      const fromEntry = leafEntries(base).find((entry) => entry.key === slotKey);
      if (!fromEntry) return;
      carriedAliasHint = fromEntry.leaf.aliasHint ?? carriedAliasHint;
      carriedRole = fromEntry.leaf.role ?? carriedRole;
      const promoted = replaceLeafSession(base, fromEntry.path, outcome.promoteAnchor.newAnchor, false);
      if (!promoted.ok) {
        this.setHeaderNotice(workspaceRefusalMessage(promoted.refusal));
        return;
      }
      nextTree = promoted.value;
      if (effectiveTargetKey === slotKey) effectiveTargetKey = outcome.promoteAnchor.newSlotKey;
    }

    const direction: SplitDirection = edge === "left" || edge === "right" ? "row" : "column";
    const position = edge === "left" || edge === "top" ? "before" : "after";
    const targetEntry = leafEntries(nextTree).find((entry) => entry.key === effectiveTargetKey);
    if (!targetEntry) return;
    const outgoingLeaf = leaf(outcome.tab, "offer", carriedAliasHint, carriedRole);
    const splitResult = splitLeaf(nextTree, targetEntry.path, direction, outgoingLeaf, position);
    if (!splitResult.ok) {
      this.setHeaderNotice(workspaceRefusalMessage(splitResult.refusal));
      return;
    }
    this.stackedLeafMeta.delete(memberKey);

    const savedBefore = !this.editing && this.record ? this.effectiveWorkspaceSnapshot(this.record).tree : undefined;
    this.pushUndo(
      base,
      savedBefore,
      outcome.promoteAnchor
        ? { oldSlotKey: outcome.promoteAnchor.oldSlotKey, newSlotKey: outcome.promoteAnchor.newSlotKey }
        : undefined,
    );
    this.setHeaderNotice("");

    const fromPane = this.panes.get(slotKey);
    const wasActiveInFrom = fromPane !== undefined && sessionKey(fromPane.activeSession) === memberKey;
    if (fromPane && wasActiveInFrom) {
      this.parkPaneControllerIntoTabPool(fromPane, false);
    }
    if (outcome.promoteAnchor) {
      migrateSingleWorkspaceDeviceStateForLeafPromotion(
        this.currentSleepScope(),
        this.record?.workspaceId,
        outcome.promoteAnchor.oldSlotKey,
        outcome.promoteAnchor.newSlotKey,
        this.win,
      );
      const promotedLeaf = leafEntries(splitResult.value).find((e) => e.key === outcome.promoteAnchor!.newSlotKey)?.leaf;
      if (fromPane && promotedLeaf && this.view.rekeyCell(outcome.promoteAnchor.oldSlotKey, outcome.promoteAnchor.newSlotKey, promotedLeaf)) {
        this.panes.delete(outcome.promoteAnchor.oldSlotKey);
        fromPane.leaf = promotedLeaf;
        this.panes.set(outcome.promoteAnchor.newSlotKey, fromPane);
        if (this.designated === outcome.promoteAnchor.oldSlotKey) this.designated = outcome.promoteAnchor.newSlotKey;
      }
    }

    this.stacks = outcome.state;
    this.persistStacks();
    this.setWorkspaceZoom(undefined);
    this.applyLiveTree(splitResult.value, false);

    const survivingKey = outcome.promoteAnchor ? outcome.promoteAnchor.newSlotKey : slotKey;
    const survivingPane = this.panes.get(survivingKey);
    if (survivingPane && wasActiveInFrom) {
      const nextSurvivingSel = slotActiveSelector(this.stacks, survivingKey) ?? survivingPane.leaf.session;
      if (!sameSession(survivingPane.activeSession, nextSurvivingSel) || survivingPane.controller === undefined) {
        this.mountOrAttachSessionInSlot(survivingPane, nextSurvivingSel, false);
      }
    }

    const newKey = sessionKey(outcome.tab);
    this.designated = newKey;
    this.engageComposer("workspace");
    this.renderAllSlotTabs();
    this.applyFocusMarks();
    this.renderPanePicker();

    if (this.editing) {
      this.draft = this.workingTree;
      if (this.editSession) this.editSession.sessionMutated = true;
      this.renderEditor();
      this.scheduleEditSave(250);
    } else if (savedBefore) {
      let durableBase = savedBefore;
      let durableTargetKey = targetSlotKey;
      if (outcome.promoteAnchor) {
        const savedFrom = leafEntries(durableBase).find((e) => e.key === slotKey);
        const dp = savedFrom ? replaceLeafSession(durableBase, savedFrom.path, outcome.promoteAnchor.newAnchor, false) : undefined;
        if (dp?.ok) {
          durableBase = dp.value;
          if (durableTargetKey === slotKey) durableTargetKey = outcome.promoteAnchor.newSlotKey;
        }
      }
      const savedTarget = leafEntries(durableBase).find((e) => e.key === durableTargetKey);
      const durableSplit = savedTarget ? splitLeaf(durableBase, savedTarget.path, direction, outgoingLeaf, position) : undefined;
      const durableTree = durableSplit?.ok
        ? durableSplit.value
        : applyStoredWeights(splitResult.value, extractSplitWeights(savedBefore));
      this.commitStructuralSave(durableTree, 250);
    }
  }

  private dockPane(fromKey: string, toKey: string, zone: DockZone): void {
    if (this.saving || this.torndown || !this.view) return;
    if (zone === "center") {
      this.combineSlots(fromKey, toKey);
      return;
    }
    if (this.editing) this.flushPendingAliases(false);
    const base = (this.editing && this.draft) ? this.draft : (this.workingTree ?? this.view.tree());
    const moved = moveLeaf(base, fromKey, toKey, zone);
    if (!moved.ok) {
      this.setHeaderNotice(workspaceRefusalMessage(moved.refusal));
      return;
    }
    const savedBefore = !this.editing && this.record ? this.effectiveWorkspaceSnapshot(this.record).tree : undefined;
    this.pushUndo(base, savedBefore);
    this.setHeaderNotice("");
    this.applyLiveTree(moved.value, false);
    if (this.editing) {
      this.draft = this.workingTree;
      if (this.editSession) this.editSession.sessionMutated = true;
      this.renderEditor();
      this.scheduleEditSave(250);
    } else if (savedBefore) {
      const durableMoved = moveLeaf(savedBefore, fromKey, toKey, zone);
      const durableTree = durableMoved.ok
        ? durableMoved.value
        : applyStoredWeights(moved.value, extractSplitWeights(savedBefore));
      this.commitStructuralSave(durableTree, 250);
    }
  }

  private canSplitPaneWithSession(pane: PaneRuntime, target: DashboardSession, direction: SplitDirection): boolean {
    if (this.saving || this.torndown || !this.view) return false;
    const base = (this.editing && this.draft) ? this.draft : (this.workingTree ?? this.view.tree());
    const entries = leafEntries(base);
    if (entries.length >= PANE_CAP) return false;
    const selector: SessionSelector = Object.freeze({ realm: target.realm, server: target.server, name: target.name });
    if (entries.some((entry) => sameSession(entry.leaf.session, selector))) return false;
    if (workspaceHasSelector(this.stacks, selector)) return false;
    for (const other of this.panes.values()) {
      if (other.identity && sameSession(other.identity.selector, selector)) return false;
    }
    if (totalWorkspaceMemberCount(this.stacks) >= WORKSPACE_STACK_MEMBER_CAP) return false;
    const current = entries.find((entry) => entry.key === pane.cell.key);
    if (!current) return false;
    return splitLeaf(base, current.path, direction, leaf(selector), "after").ok;
  }

  /** `autosave`: saves the split into the durable workspace (Keep passes false because Keep saves immediately itself). */
  private splitPaneWithSession(pane: PaneRuntime, target: DashboardSession, direction: SplitDirection, autosave = true): void {
    if (this.saving || this.torndown || !this.view) return;
    if (this.editing) this.flushPendingAliases(false);
    const base = (this.editing && this.draft) ? this.draft : (this.workingTree ?? this.view.tree());
    const current = leafEntries(base).find((entry) => entry.key === pane.cell.key);
    if (!current) return;
    const selector: SessionSelector = Object.freeze({ realm: target.realm, server: target.server, name: target.name });
    const result = splitLeaf(base, current.path, direction, leaf(selector), "after");
    if (!result.ok) {
      this.setHeaderNotice(workspaceRefusalMessage(result.refusal));
      return;
    }
    const targetKey = sessionKey(selector);
    const savedBefore = !this.editing && this.record ? this.effectiveWorkspaceSnapshot(this.record).tree : undefined;
    // An explicit split names a specific session incarnation: never resurrect a
    // parked switched pane controlling some other session under targetKey, and
    // retire any non-reusable parked entry holding target's incarnation while
    // allowing applyLiveTree() to resurrect Warm/Cool control panes in place.
    this.retireParkedMatching((entry) =>
      (entry.poolKey === targetKey && entry.pane.identity?.incarnationKey !== target.draftScope)
      || (entry.pane.identity?.incarnationKey === target.draftScope
        && (!entry.pane.controller || entry.pane.controller.state().disposed || entry.pane.controller.capabilityMode() !== "control")));
    this.pushUndo(base, savedBefore);
    this.setHeaderNotice("");
    // The new pane becomes the active one, so a maximized pane must not hide it.
    this.setWorkspaceZoom(undefined);
    this.applyLiveTree(result.value, true);
    this.designated = targetKey;
    this.engageComposer("workspace");
    this.applyFocusMarks();
    this.renderPanePicker();
    if (this.editing) {
      this.draft = this.workingTree;
      if (autosave && this.editSession) this.editSession.sessionMutated = true;
      this.renderEditor();
      if (autosave) this.scheduleEditSave(250);
    } else if (autosave && savedBefore) {
      const savedCurrent = leafEntries(savedBefore).find((entry) => entry.key === pane.cell.key);
      const durableSplit = savedCurrent ? splitLeaf(savedBefore, savedCurrent.path, direction, leaf(selector), "after") : undefined;
      const durableTree = durableSplit?.ok
        ? durableSplit.value
        : applyStoredWeights(result.value, extractSplitWeights(savedBefore));
      this.commitStructuralSave(durableTree, 250);
    }
  }

  private undoLiveLayout(): void {
    if (this.saving || this.torndown || this.undoStack.length === 0) return;
    const previous = this.undoStack.pop();
    if (!previous) return;
    this.setHeaderNotice("");
    if (previous.promotion) {
      // Reverse the single-workspace sleep/divider promotion migration BEFORE
      // applyLiveTree reads sleeping keys so a sleeping stacked slot stays asleep
      // and never auto-attaches or displaces a foreign holder!
      migrateSingleWorkspaceDeviceStateForLeafPromotion(
        this.currentSleepScope(),
        this.record?.workspaceId,
        previous.promotion.newSlotKey,
        previous.promotion.oldSlotKey,
        this.win,
      );
    }
    const baseRestored = reconcileWorkspaceStacks(previous.liveTree, previous.stacks);
    const nextStacks = mergeSurvivingExtraTabs(baseRestored, this.stacks);
    // Park any surviving slot whose active controller belongs to a different session
    // under the restored stacks BEFORE applyLiveTree so reparenting reuses every live socket.
    for (const [slotKey, pane] of this.panes) {
      const restoredActive = slotActiveSelector(nextStacks, slotKey);
      if (restoredActive && sessionKey(pane.activeSession) !== sessionKey(restoredActive)) {
        this.parkPaneControllerIntoTabPool(pane, false);
      }
    }
    this.stacks = nextStacks;
    this.persistStacks();
    this.applyLiveTree(previous.liveTree, true);
    for (const [slotKey, pane] of this.panes) {
      const restoredActive = slotActiveSelector(this.stacks, slotKey);
      if (restoredActive && sessionKey(pane.activeSession) !== sessionKey(restoredActive)) {
        this.mountOrAttachSessionInSlot(pane, restoredActive, false);
      }
    }
    this.renderAllSlotTabs();
    if (this.editing) {
      this.draft = this.workingTree;
      this.pendingAliases.clear();
      if (this.editSession) {
        this.editSession.aliasErrors.clear();
        this.editSession.preAliasTree = undefined;
        this.editSession.sessionMutated = true;
      }
      this.renderEditor();
      this.scheduleEditSave(250, true);
    } else if (this.record && this.options.workspaceAPI) {
      this.commitStructuralSave(previous.durableTree, 250);
    }
  }

  private effectiveWorkspaceSnapshot(record: WorkspaceRecord): WorkspaceSnapshot {
    const queue = this.saveQueues.get(record.workspaceId);
    return queue && !queue.isIdle() ? queue.desiredSnapshot : snapshotOfRecord(record);
  }

  private retireParkedMatching(predicate: (entry: PooledPaneEntry) => boolean): void {
    let retiredWorkspace = false;
    for (const [poolKey, entry] of Array.from(this.parkedPanes.entries())) {
      if (!predicate(entry)) continue;
      if (entry.origin === "workspace") retiredWorkspace = true;
      this.retireParkedEntry(poolKey, entry);
    }
    if (retiredWorkspace && !this.torndown) {
      this.renderWorkspaceStrip();
      this.agentsMenu?.sync();
      if (this.switcherOpen) this.renderWorkspaceSwitcherList();
    }
  }

  private flushParkedPanes(scope: "all" | PooledPaneOrigin = "all"): void {
    if (scope === "all") {
      this.workspaceViewStates.clear();
      for (const entry of this.parkedPanes.values()) {
        this.clearWarmTimer(entry);
        entry.pane.controller?.dispose("retired");
      }
      this.parkedPanes.clear();
      this.view?.retireAllParked();
      return;
    }
    this.retireParkedMatching((entry) => entry.origin === scope);
  }

  // Enforces visible + connecting + undo-tombstones <= PANE_CAP by evicting the
  // oldest undo tombstones before spawning new panes. Workspace-origin entries
  // follow their own two-tier Warm -> Cool budget.
  private enforceTombstoneCap(projectedActiveCount: number): void {
    const undoEntries = [...this.parkedPanes.values()].filter((entry) => entry.origin === "undo");
    let undoCount = undoEntries.length;
    for (const entry of undoEntries) {
      if (projectedActiveCount + undoCount <= PANE_CAP) break;
      this.retireParkedEntry(entry.poolKey, entry);
      undoCount -= 1;
    }
  }

  private onFocusIn(event: FocusEvent): void {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const cellElement = target.closest(".ws-cell");
    if (cellElement instanceof HTMLElement) this.designateCell(cellElement);
  }

  private designateCell(cellElement: HTMLElement): void {
    let changed = false;
    let paneKey: string | undefined;
    for (const pane of this.panes.values()) {
      if (pane.cell.element === cellElement) {
        paneKey = pane.cell.key;
        changed = this.designated !== pane.cell.key;
        this.designated = pane.cell.key;
        this.engageComposer("workspace");
        break;
      }
    }
    this.applyFocusMarks();
    if (paneKey) {
      const focusedPane = this.panes.get(paneKey);
      if (focusedPane && focusedPane.cell.state().kind !== "sleeping") {
        this.markPaneViewedForAgents(focusedPane);
      }
    }
    if (changed && paneKey) {
      this.renderPanePicker();
      this.keepPaneVisible(paneKey);
    }
  }

  private applyFocusMarks(): void {
    for (const pane of this.panes.values()) {
      if (pane.cell.key === this.designated) pane.cell.element.dataset.wsDesignated = "true";
      else {
        pane.controller?.cancelDictation?.();
        delete pane.cell.element.dataset.wsDesignated;
      }
    }
    this.applyAgentPreviewMark();
  }

  private setAgentPreviewTarget(target?: AgentsMenuPreviewTarget): void {
    if (this.torndown) return;
    this.agentPreviewTarget = target;
    this.applyAgentPreviewMark();
  }

  private applyAgentPreviewMark(): void {
    for (const pane of this.panes.values()) {
      delete pane.cell.element.dataset.wsAgentPreview;
    }
    for (const tab of this.workspaceTabNodes.values()) {
      delete tab.dataset.wsAgentPreview;
    }
    if (this.switcherTrigger) delete this.switcherTrigger.dataset.wsAgentPreview;
    const target = this.agentPreviewTarget;
    // The drawer marks the shell itself. Its button stands for a drawer that is not on screen.
    const behindButton = this.quickShellDrawer?.setPreviewTarget(target?.quickShell && !target.workspaceId ? target.scope : undefined);
    if (behindButton) this.quickShellButton?.setAttribute("data-qs-agent-preview", "true");
    else this.quickShellButton?.removeAttribute("data-qs-agent-preview");
    if (!target || this.torndown) return;
    const snap = this.inventory.latest();
    for (const pane of this.panes.values()) {
      if (this.resolvedPaneScope(pane, snap) === target.scope) {
        pane.cell.element.dataset.wsAgentPreview = "true";
        return;
      }
    }
    if (snap) {
      for (const [slotKey, stack] of this.stacks.entries()) {
        const hit = stack.members.some((member) => {
          const r = resolveLeaf(snap, member);
          return r.kind === "resolved" && r.identity.incarnationKey === target.scope;
        });
        if (hit) {
          const pane = this.panes.get(slotKey);
          if (pane) {
            pane.cell.element.dataset.wsAgentPreview = "true";
            return;
          }
        }
      }
    }
    if (target.workspaceId) {
      const tab = this.workspaceTabNodes.get(target.workspaceId);
      if (tab && tab.dataset.wsCurrent !== "true") {
        // A strip without room hides some tabs. The switcher beside it stands for them.
        const shown = tab.getBoundingClientRect().width > 0 ? tab : this.switcherTrigger;
        if (shown) shown.dataset.wsAgentPreview = "true";
      }
    }
  }

  private setHeaderNotice(message: string): void {
    if (this.headerNoticeFadeTimer !== undefined) {
      clearTimeout(this.headerNoticeFadeTimer);
      this.headerNoticeFadeTimer = undefined;
    }
    if (!this.headerNotice) return;
    this.headerNotice.textContent = message;
    this.headerNotice.hidden = message === "";
  }

  private showTransientHeaderNotice(message: string, durationMs = 2600): void {
    if (!this.headerNotice || !message) return;
    // Never overwrite an active persistent warning notice.
    if (!this.headerNotice.hidden && this.headerNoticeFadeTimer === undefined) return;
    this.setHeaderNotice(message);
    this.headerNoticeFadeTimer = setTimeout(() => {
      this.headerNoticeFadeTimer = undefined;
      if (!this.torndown && this.headerNotice?.textContent === message) {
        this.headerNotice.textContent = "";
        this.headerNotice.hidden = true;
        this.updateWorkspaceStripOverflow();
      }
    }, durationMs);
    this.updateWorkspaceStripOverflow();
  }

  private saveSwitchedPane(): void {
    if (this.saving || this.editing || this.torndown || !this.view) return;
    const api = this.options.workspaceAPI;
    const record = this.record;
    const pane = this.switchedPaneToSave();
    if (!api || !record || !pane || !pane.identity || !this.paneIsSwitched(pane)) return;
    const queue = this.ensureSaveQueue(record);
    if (queue.isConflict()) {
      this.beginEditing();
      this.focusConflictControl();
      return;
    }
    const nextSelector = pane.identity.selector;
    const newKey = sessionKey(nextSelector);
    const slotKey = pane.cell.key;
    const activeKey = sessionKey(pane.activeSession);
    // If switched while viewing a non-anchor stacked tab, replace that member
    // in the local stack without overwriting the slot's saved anchor leaf!
    if (activeKey !== slotKey) {
      const nextStacks = replaceMemberInSlot(this.stacks, slotKey, activeKey, nextSelector);
      if (!nextStacks) {
        this.setHeaderNotice("That session is already open in this workspace.");
        this.renderPanePicker();
        return;
      }
      this.retireParkedMatching((entry) => entry.poolKey === newKey || entry.pane.identity?.incarnationKey === pane.identity?.incarnationKey);
      this.stacks = nextStacks;
      this.persistStacks();
      this.propagateUndoStackReplace(slotKey, activeKey, nextSelector);
      pane.activeSession = nextSelector;
      pane.cell.setActiveSession(nextSelector);
      pane.cell.setSwitched(false);
      this.syncPaneIdentity(pane);
      this.renderAllSlotTabs();
      this.renderPanePicker();
      this.setHeaderNotice("");
      return;
    }

    const liveBefore = this.workingTree ?? this.view.tree();
    const savedBefore = this.effectiveWorkspaceSnapshot(record).tree;
    const liveEntry = leafEntries(liveBefore).find((candidate) => candidate.key === slotKey);
    const savedEntry = leafEntries(savedBefore).find((candidate) => candidate.key === slotKey);
    if (!liveEntry || !savedEntry) return;
    const replacedDurable = replaceLeafSession(savedBefore, savedEntry.path, nextSelector);
    if (!replacedDurable.ok) {
      this.setHeaderNotice(workspaceRefusalMessage(replacedDurable.refusal));
      this.renderPanePicker();
      return;
    }
    const replacedLive = replaceLeafSession(liveBefore, liveEntry.path, nextSelector);
    if (!replacedLive.ok) {
      this.setHeaderNotice(workspaceRefusalMessage(replacedLive.refusal));
      this.renderPanePicker();
      return;
    }
    // Capture Undo BEFORE re-keying so Undo preserves the pre-switch slot stacks!
    this.pushUndo(liveBefore, savedBefore);
    this.retireParkedMatching((entry) => entry.poolKey === newKey || entry.pane.identity?.incarnationKey === pane.identity?.incarnationKey);
    if (!this.rekeySwitchedPaneInPlace(pane, replacedLive.value, newKey)) {
      this.undoStack.pop();
      return;
    }
    this.setHeaderNotice("");
    this.commitStructuralSave(replacedDurable.value, 0);
  }

  private bindSaveQueueCallbacks(workspaceId: string, queue: WorkspaceSaveQueue): void {
    queue.rebindCallbacks({
      isHidden: () => this.win.document.visibilityState === "hidden",
      onAck: (ackRec, body, durationMs) => this.handleQueueAck(ackRec, body, durationMs),
      onStateChange: (state) => this.handleQueueStateChange(workspaceId, state),
      onNameTaken: (taken, restored, owner) => this.handleQueueNameTaken(workspaceId, taken, restored, owner),
    });
  }

  private ensureSaveQueue(record: WorkspaceRecord): WorkspaceSaveQueue {
    const existing = this.saveQueues.get(record.workspaceId);
    if (existing) {
      existing.observeAuthoritative(record);
      this.bindSaveQueueCallbacks(record.workspaceId, existing);
      return existing;
    }
    const api = this.options.workspaceAPI!;
    const queue = new WorkspaceSaveQueue(record, {
      update: (rec, name, tree, meta) => api.update(rec, name, tree, meta),
      isHidden: () => this.win.document.visibilityState === "hidden",
      onAck: (ackRec, body, durationMs) => this.handleQueueAck(ackRec, body, durationMs),
      onStateChange: (state) => this.handleQueueStateChange(record.workspaceId, state),
      onNameTaken: (taken, restored, owner) => this.handleQueueNameTaken(record.workspaceId, taken, restored, owner),
    });
    this.saveQueues.set(record.workspaceId, queue);
    return queue;
  }

  private isQueueBusy(workspaceId: string): boolean {
    return this.saveQueues.get(workspaceId)?.isBusy() === true;
  }

  private handleQueueAck(ackRec: WorkspaceRecord, body: WorkspaceSnapshot, durationMs: number): void {
    if (this.torndown) return;
    this.upsertWorkspaceRecord(ackRec);
    const ackQueue = this.saveQueues.get(ackRec.workspaceId);
    if (!ackQueue || ackQueue.isIdle()) {
      clearPendingWorkspaceRecovery(safeSessionStorage(this.win), ackRec.workspaceId);
    }

    // Keep cached desktop view-state in sync when its structure matches this ack
    // (ignoring device-local divider weights so Undo history and focus survive).
    const cachedView = this.workspaceViewStates.get(ackRec.workspaceId);
    if (cachedView && cachedView.revision < ackRec.revision) {
      if (treesEqualIgnoringWeights(cachedView.workingTree, body.tree)) {
        this.workspaceViewStates.set(ackRec.workspaceId, Object.freeze({
          ...cachedView,
          revision: ackRec.revision,
        }));
      }
    }

    if (this.record?.workspaceId === ackRec.workspaceId) {
      if (ackRec.revision > this.record.revision) {
        const renamed = ackRec.name !== this.record.name;
        this.record = ackRec;
        this.workspaceName = ackRec.name;
        this.notesDrawer?.setWorkspaceContextLabel(ackRec.name);
        this.setWorkspaceDocumentTitle(`${ackRec.name} · Persea Terminal`);
        pruneSleepingLeaves({ kind: "saved", id: ackRec.workspaceId }, new Set(leafEntries(ackRec.tree).map((entry) => entry.key)), this.win);
        if (renamed && body.name === ackRec.name) {
          this.updateWorkspaceLocation(ackRec.name, "replace");
        }
      }
      if (this.editSession?.workspaceId === ackRec.workspaceId) {
        this.editSession.savedInSession = true;
        if (this.editSession.sessionMutated && !this.editSession.clearedDeviceWeights) {
          clearDeviceWeights(safeLocalStorage(this.win), ackRec.workspaceId);
          this.editSession.clearedDeviceWeights = true;
        }
      }
      if (!this.editing) {
        this.armHeaderSavedFade(ackRec.workspaceId);
      }
    } else {
      if (!this.editing) {
        this.showTransientHeaderNotice(`Saved changes to ${ackRec.name}`);
      }
    }

    this.renderWorkspaceStrip();
    if (this.switcherOpen) this.renderWorkspaceSwitcherList();
    this.renderEditorSaveState();
    this.renderEditorAlertRow();
    this.syncEditorToolbarButtons();
    this.renderPanePicker();
  }

  private armHeaderSavedFade(workspaceId: string): void {
    if (this.headerSavedFadeTimer !== undefined) {
      clearTimeout(this.headerSavedFadeTimer);
      this.headerSavedFadeTimer = undefined;
    }
    if (this.headerNoticeFadeTimer !== undefined) {
      clearTimeout(this.headerNoticeFadeTimer);
      this.headerNoticeFadeTimer = undefined;
    }
    this.headerSavedVisibleForId = workspaceId;
    this.headerSavedFadeTimer = setTimeout(() => {
      this.headerSavedFadeTimer = undefined;
      if (!this.torndown && this.headerSavedVisibleForId === workspaceId) {
        this.headerSavedVisibleForId = undefined;
        this.renderHeaderSaveState();
      }
    }, 2000);
  }

  /** The state that a save ends in, or "retrying" when it did not get through at first. */
  private settledSave(queue: WorkspaceSaveQueue): Promise<WorkspaceSaveQueueState["kind"]> {
    return new Promise((resolve) => {
      const check = (): boolean => {
        const { kind } = queue.state;
        if (kind === "pending" || kind === "saving") return false;
        resolve(kind);
        return true;
      };
      if (!check()) this.saveWaiters.add(check);
    });
  }

  private handleQueueStateChange(workspaceId: string, state: WorkspaceSaveQueueState): void {
    if (this.torndown) return;
    if (state.kind === "saved") {
      const queue = this.saveQueues.get(workspaceId);
      if (!queue || queue.isIdle()) {
        clearPendingWorkspaceRecovery(safeSessionStorage(this.win), workspaceId);
      }
    }
    for (const check of this.saveWaiters) {
      if (check()) this.saveWaiters.delete(check);
    }
    if (this.record?.workspaceId !== workspaceId) {
      this.renderWorkspaceStrip();
      this.agentsMenu?.sync();
      if (this.switcherOpen) this.renderWorkspaceSwitcherList();
      return;
    }
    if (state.kind !== "saved") {
      if (this.headerSavedFadeTimer !== undefined) {
        clearTimeout(this.headerSavedFadeTimer);
        this.headerSavedFadeTimer = undefined;
      }
      this.headerSavedVisibleForId = undefined;
    }
    this.renderEditorSaveState();
    this.renderEditorAlertRow();
    this.syncEditorToolbarButtons();
    this.renderPanePicker();
  }

  private handleQueueNameTaken(workspaceId: string, takenName: string, restoredName: string, owner: WorkspaceRecord): void {
    if (this.torndown) return;
    this.upsertWorkspaceRecord(owner);
    const message = `“${takenName}” is already used by another workspace.`;
    if (this.editSession?.workspaceId === workspaceId) {
      this.editSession.committedName = restoredName;
      this.editSession.nameError = message;
      if (this.editorNameErrorEl) {
        this.editorNameErrorEl.textContent = message;
        this.editorNameErrorEl.hidden = false;
      }
      const nameInput = this.editor?.querySelector<HTMLInputElement>('input[name="workspace_name"]');
      if (nameInput) nameInput.setAttribute("aria-invalid", "true");
      if (this.editorStatus) this.editorStatus.textContent = message;
      return;
    }
    if (this.record?.workspaceId === workspaceId) {
      this.setHeaderNotice(message);
    }
  }

  private renderHeaderSaveState(): void {
    const el = this.headerSaveState;
    if (!el) return;
    const prevKey = this.headerSaveStateKey;
    const syncOverlay = (): void => {
      if (this.headerSaveStateKey !== prevKey) this.dashboardOverlay?.syncContext();
    };
    const record = this.record;
    if (this.editing || this.isScratch() || !record) {
      if (this.headerSaveStateKey !== "hidden") {
        this.headerSaveStateKey = "hidden";
        el.hidden = true;
        el.replaceChildren();
        delete el.dataset.wsSaveTone;
        syncOverlay();
      }
      return;
    }
    const queue = this.saveQueues.get(record.workspaceId);
    if (!queue) {
      if (this.headerSaveStateKey !== "hidden") {
        this.headerSaveStateKey = "hidden";
        el.hidden = true;
        el.replaceChildren();
        delete el.dataset.wsSaveTone;
        syncOverlay();
      }
      return;
    }
    const state = queue.state;
    const hasPending = queue.hasPendingChanges();
    const uncertain = state.kind === "retrying" && queue.hasUncertainOutcome();
    const effectiveKind = (state.kind === "saved" && hasPending) ? "saving" : state.kind;
    const nextKey = effectiveKind === "saved"
      ? (this.headerSavedVisibleForId === record.workspaceId ? `saved:${record.workspaceId}` : "hidden")
      : effectiveKind === "failed"
        ? `failed:${record.workspaceId}:${state.kind === "failed" ? state.reason : ""}`
        : effectiveKind === "retrying"
          ? `retrying:${record.workspaceId}:${uncertain ? "uncertain" : "retry"}`
          : `${effectiveKind}:${record.workspaceId}`;
    if (this.headerSaveStateKey === nextKey) return;
    this.headerSaveStateKey = nextKey;

    if (nextKey === "hidden") {
      el.hidden = true;
      el.replaceChildren();
      delete el.dataset.wsSaveTone;
      syncOverlay();
      return;
    }
    if (effectiveKind === "pending" || effectiveKind === "saving") {
      el.hidden = false;
      el.dataset.wsSaveTone = "muted";
      el.replaceChildren(this.win.document.createTextNode("Saving…"));
      syncOverlay();
      return;
    }
    if (effectiveKind === "saved") {
      el.hidden = false;
      el.dataset.wsSaveTone = "ok";
      el.replaceChildren(this.win.document.createTextNode("✓ Saved"));
      syncOverlay();
      return;
    }
    if (effectiveKind === "retrying") {
      el.hidden = false;
      el.dataset.wsSaveTone = "warn";
      const retry = element("button", "ws-workspace-save-state__action", "Retry");
      retry.type = "button";
      retry.addEventListener("click", () => queue.retryNow());
      el.replaceChildren(this.win.document.createTextNode(uncertain ? "Save uncertain · " : "Not saved · "), retry);
      return;
    }
    if (state.kind === "conflict") {
      el.hidden = false;
      el.dataset.wsSaveTone = "warn";
      const resolve = element("button", "ws-workspace-save-state__action", "Resolve");
      resolve.type = "button";
      resolve.addEventListener("click", () => {
        if (!this.editing) this.beginEditing();
        this.focusConflictControl();
      });
      el.replaceChildren(this.win.document.createTextNode("Changed elsewhere · "), resolve);
      return;
    }
    el.hidden = false;
    el.dataset.wsSaveTone = "danger";
    const open = element("button", "ws-workspace-save-state__action", "Open");
    open.type = "button";
    open.addEventListener("click", () => {
      if (!this.editing) this.beginEditing();
    });
    el.replaceChildren(this.win.document.createTextNode("Not saved · "), open);
  }

  private renderEditorSaveState(): void {
    const el = this.editorSaveStateEl;
    const session = this.editSession;
    const record = this.record;
    if (!el || !session || !record || !this.editing) return;
    const queue = this.saveQueues.get(record.workspaceId);
    const state = queue?.state;
    const setDoneTooltip = (title: string) => {
      if (this.editorDoneBtn) this.editorDoneBtn.title = title;
    };
    if (!queue || !state || (state.kind === "saved" && !session.sessionMutated && !session.savedInSession && queue.isIdle())) {
      el.setAttribute("aria-live", "off");
      el.dataset.wsSaveTone = "muted";
      el.replaceChildren(this.win.document.createTextNode("Changes save automatically"));
      setDoneTooltip("Close editor.");
      return;
    }
    if (state.kind === "pending" || state.kind === "saving" || (state.kind === "saved" && queue.hasPendingChanges())) {
      el.setAttribute("aria-live", "off");
      el.dataset.wsSaveTone = "muted";
      delete el.dataset.wsRetryKind;
      el.replaceChildren(this.win.document.createTextNode("Saving…"));
      setDoneTooltip("Close and finish saving in the background.");
      return;
    }
    if (state.kind === "saved") {
      el.setAttribute("aria-live", (state.savedDurationMs ?? 0) >= 600 ? "polite" : "off");
      el.dataset.wsSaveTone = "ok";
      delete el.dataset.wsRetryKind;
      el.replaceChildren(this.win.document.createTextNode("✓ Saved"));
      setDoneTooltip("Close. Your changes are already saved.");
      return;
    }
    if (state.kind === "retrying") {
      const uncertain = queue.hasUncertainOutcome();
      const retryKind = uncertain ? "uncertain" : "retrying";
      el.setAttribute("aria-live", "assertive");
      el.dataset.wsSaveTone = "warn";
      setDoneTooltip(uncertain ? "Close (save outcome uncertain — still retrying)." : "Close (changes are still retrying).");
      const existingRetry = el.querySelector<HTMLButtonElement>(".ws-editor__save-state-btn");
      if (!existingRetry || el.dataset.wsRetryKind !== retryKind) {
        el.dataset.wsRetryKind = retryKind;
        const retry = element("button", "ws-editor__save-state-btn", "Retry now");
        retry.type = "button";
        retry.addEventListener("click", () => queue.retryNow());
        el.replaceChildren(
          this.win.document.createTextNode(uncertain ? "Save outcome uncertain — retrying " : "Not saved — retrying "),
          retry,
        );
      }
      return;
    }
    delete el.dataset.wsRetryKind;
    if (state.kind === "conflict") {
      el.setAttribute("aria-live", "assertive");
      el.dataset.wsSaveTone = "warn";
      el.replaceChildren(this.win.document.createTextNode("Changed elsewhere"));
      setDoneTooltip("Close (workspace conflict needs resolution).");
      return;
    }
    el.setAttribute("aria-live", "assertive");
    el.dataset.wsSaveTone = "danger";
    setDoneTooltip("Close (changes could not be saved).");
    const reasonText = state.reason === "deleted"
      ? "workspace was deleted"
      : state.reason === "capacity"
        ? "workspace limit reached"
        : "change refused";
    el.replaceChildren(this.win.document.createTextNode(`Not saved: ${reasonText}`));
  }

  private renderEditorAlertRow(): void {
    const host = this.editorAlertHost;
    const record = this.record;
    const session = this.editSession;
    if (!host || !record || !session || !this.editing) return;
    const queue = this.saveQueues.get(record.workspaceId);
    const state = queue?.state;
    if (!queue || !state || (state.kind !== "conflict" && state.kind !== "failed")) {
      if (this.editorAlertKey !== "") {
        this.editorAlertKey = "";
        host.replaceChildren();
      }
      return;
    }
    const nextKey = state.kind === "conflict"
      ? `conflict:${record.workspaceId}:${record.name}:${state.current?.revision ?? "unknown"}`
      : `failed:${record.workspaceId}:${state.reason}:${this.undoStack.length > 0 ? "u1" : "u0"}`;
    if (this.editorAlertKey === nextKey && host.childElementCount > 0) return;
    this.editorAlertKey = nextKey;

    if (state.kind === "conflict") {
      const conflict = element("div", "ws-editor__conflict");
      conflict.setAttribute("role", "alert");
      const msg = element("span", "ws-editor__conflict-msg", `‘${record.name}’ changed on another device or tab.`);
      conflict.append(msg);
      const currentRecord = state.current;
      if (currentRecord) {
        const useTheirs = element("button", "ws-editor__reload", "Use theirs");
        useTheirs.type = "button";
        useTheirs.addEventListener("click", () => {
          this.adoptConflictRemote(currentRecord);
        });
        const keepMine = element("button", "ws-editor__keep-mine", "Keep mine");
        keepMine.type = "button";
        keepMine.addEventListener("click", () => {
          queue.resolveKeepMine(currentRecord);
        });
        conflict.append(useTheirs, keepMine);
      } else {
        const reloadLatest = element("button", "ws-editor__reload", "Reload latest");
        reloadLatest.type = "button";
        reloadLatest.addEventListener("click", () => { void this.reloadConflictLatest(reloadLatest); });
        conflict.append(reloadLatest);
      }
      host.replaceChildren(conflict);
      return;
    }
    const failed = element("div", "ws-editor__failed");
    failed.setAttribute("role", "alert");
    if (state.reason === "deleted") {
      failed.append(element("span", "ws-editor__failed-msg", "Not saved: this workspace no longer exists on the server."));
      const saveNew = element("button", "ws-editor__save-new", "Save as new workspace");
      saveNew.type = "button";
      saveNew.addEventListener("click", () => { void this.saveDeletedWorkspaceAsNew(saveNew); });
      failed.append(saveNew);
    } else if (state.reason === "capacity") {
      failed.append(element("span", "ws-editor__failed-msg", "Not saved: workspace storage is full."));
      const retry = element("button", "ws-editor__retry-failed", "Retry now");
      retry.type = "button";
      retry.addEventListener("click", () => queue.retryNow());
      failed.append(retry);
    } else {
      failed.append(element("span", "ws-editor__failed-msg", "Not saved: this workspace change was refused."));
      if (this.undoStack.length > 0) {
        const undo = element("button", "ws-editor__undo-failed", "Undo");
        undo.type = "button";
        undo.addEventListener("click", () => this.undoLiveLayout());
        failed.append(undo);
      }
    }
    host.replaceChildren(failed);
  }

  private focusConflictControl(): void {
    const target = this.editor?.querySelector<HTMLButtonElement>(".ws-editor__conflict button");
    target?.scrollIntoView({ block: "nearest" });
    target?.focus({ preventScroll: true });
  }

  private adoptConflictRemote(remote: WorkspaceRecord): void {
    const queue = this.record ? this.saveQueues.get(this.record.workspaceId) : undefined;
    const renamedElsewhere = remote.name !== this.record?.name;
    this.clearAllTextCommitTimers();
    this.undoStack.length = 0;
    clearPendingWorkspaceRecovery(safeSessionStorage(this.win), remote.workspaceId);
    this.record = remote;
    this.workspaceName = remote.name;
    this.notesDrawer?.setWorkspaceContextLabel(remote.name);
    this.upsertWorkspaceRecord(remote);
    queue?.resolveUseTheirs(remote);
    const displayTree = applyStoredWeights(remote.tree, readDeviceWeights(safeLocalStorage(this.win), remote.workspaceId));
    this.draft = displayTree;
    this.draftName = remote.name;
    this.draftDescription = remote.description ?? "";
    this.draftTags = (remote.tags ?? []).join(", ");
    this.pendingAliases.clear();
    if (this.editSession) {
      this.editSession.committedName = remote.name;
      this.editSession.committedDescription = remote.description ?? "";
      this.editSession.committedTags = Object.freeze([...(remote.tags ?? [])]);
      this.editSession.nameError = undefined;
      this.editSession.descriptionError = undefined;
      this.editSession.tagsError = undefined;
      this.editSession.aliasErrors.clear();
      this.editSession.preAliasTree = undefined;
    }
    this.applyLiveTree(displayTree, true);
    this.view?.setDisabledSplits(new Set());
    this.setWorkspaceDocumentTitle(`${remote.name} · Persea Terminal`);
    if (renamedElsewhere) this.updateWorkspaceLocation(remote.name, "replace");
    this.renderEditor();
    this.renderWorkspaceStrip();
    this.renderPanePicker();
  }

  private async reloadConflictLatest(button: HTMLButtonElement): Promise<void> {
    const api = this.options.workspaceAPI;
    const record = this.record;
    if (!api || !record || this.torndown) return;
    button.disabled = true;
    try {
      const list = await api.list();
      if (this.torndown || this.record?.workspaceId !== record.workspaceId) return;
      this.workspacesList = this.mergeForwardWorkspaceList(list.items);
      const latest = list.items.find((item) => item.workspaceId === record.workspaceId);
      if (!latest) {
        if (this.editorStatus) this.editorStatus.textContent = "This workspace no longer exists on the server.";
        return;
      }
      this.adoptConflictRemote(latest);
    } catch {
      if (!this.torndown) {
        button.disabled = false;
        if (this.editorStatus) this.editorStatus.textContent = "Could not load the latest version. Try again.";
      }
    }
  }

  private async saveDeletedWorkspaceAsNew(button: HTMLButtonElement): Promise<void> {
    const api = this.options.workspaceAPI;
    const record = this.record;
    const queue = record ? this.saveQueues.get(record.workspaceId) : undefined;
    if (!api || !record || !queue || this.torndown) return;
    button.disabled = true;
    const desired = queue.desiredSnapshot;
    try {
      const created = await api.create(desired.name, desired.tree, {
        description: desired.description,
        tags: desired.tags,
      });
      if (this.torndown || this.record?.workspaceId !== record.workspaceId) return;
      this.saveQueues.delete(record.workspaceId);
      this.record = created;
      const oldFontContext = workspaceFontContext(record.workspaceId);
      const newFontContext = workspaceFontContext(created.workspaceId);
      migrateTerminalFontContext(oldFontContext, newFontContext, {
        sourceStorage: safeLocalStorage(this.win) ?? null,
        targetStorage: safeLocalStorage(this.win) ?? null,
      });
      migrateSleepingPanePreferences({ kind: "saved", id: record.workspaceId }, { kind: "saved", id: created.workspaceId }, this.win);
      migrateWorkspaceStacks({ kind: "saved", id: record.workspaceId }, { kind: "saved", id: created.workspaceId }, this.win);
      for (const pane of this.panes.values()) {
        pane.controller?.setFontScopeContext(newFontContext, { carry: true });
      }
      void this.quickShellDrawer?.migrateWorkspaceScope(`ws:${record.workspaceId}`, `ws:${created.workspaceId}`);
      this.workspaceName = created.name;
      this.notesDrawer?.setWorkspaceContextLabel(created.name);
      this.upsertWorkspaceRecord(created);
      const nextQueue = this.ensureSaveQueue(created);
      if (!snapshotsEqual(queue.desiredSnapshot, desired)) {
        nextQueue.set(queue.desiredSnapshot, 0);
      }
      this.setWorkspaceDocumentTitle(`${created.name} · Persea Terminal`);
      this.updateWorkspaceLocation(created.name, "replace");
      this.renderEditor();
      this.renderWorkspaceStrip();
      this.renderPanePicker();
    } catch (error) {
      if (this.torndown) return;
      button.disabled = false;
      const copy = workspaceAPIMessage(error, "saved");
      if (this.editorStatus) this.editorStatus.textContent = `${copy.headline}. ${copy.detail}`;
    }
  }

  private clearTextCommitTimer(key: string): void {
    const existing = this.textCommitTimers.get(key);
    if (existing !== undefined) {
      clearTimeout(existing);
      this.textCommitTimers.delete(key);
    }
  }

  private clearAllTextCommitTimers(): void {
    for (const timer of this.textCommitTimers.values()) clearTimeout(timer);
    this.textCommitTimers.clear();
  }

  private scheduleTextCommit(key: string, delayMs: number, fn: () => void): void {
    this.clearTextCommitTimer(key);
    const timer = setTimeout(() => {
      this.textCommitTimers.delete(key);
      if (!this.torndown && this.editing) fn();
    }, delayMs);
    this.textCommitTimers.set(key, timer);
  }

  private currentEditSnapshot(): WorkspaceSnapshot | undefined {
    const session = this.editSession;
    const tree = this.draft ?? this.workingTree ?? this.record?.tree;
    if (!session || !tree) return undefined;
    return Object.freeze({
      name: session.committedName,
      description: session.committedDescription,
      tags: session.committedTags,
      tree,
    });
  }

  private scheduleEditSave(delayMs: number, _resumeRefused = false): void {
    const record = this.record;
    const snapshot = this.currentEditSnapshot();
    if (!record || !snapshot || !this.options.workspaceAPI) return;
    void refreshCSRFToken().catch(() => undefined);
    const queue = this.ensureSaveQueue(record);
    if (queue.state.kind === "failed") {
      queue.resumeWith(snapshot, delayMs);
    } else {
      queue.set(snapshot, delayMs);
    }
    if (this.editSession) {
      this.editSession.revertedInSession = false;
    }
    this.renderEditorSaveState();
    this.syncEditorToolbarButtons();
  }

  private shouldShowRevert(): boolean {
    const session = this.editSession;
    const record = this.record;
    if (!session || !record) return false;
    if (session.sessionMutated) return true;
    const queue = this.saveQueues.get(record.workspaceId);
    if (queue && !snapshotsEqual(queue.desiredSnapshot, session.entryDurable)) return true;
    return false;
  }

  private syncEditorToolbarButtons(): void {
    if (this.editorRevertBtn) {
      this.editorRevertBtn.hidden = !this.shouldShowRevert();
    }
  }

  private commitNameField(saveDelayMs: number): boolean {
    const session = this.editSession;
    const record = this.record;
    if (!session || !record) return true;
    const input = this.editor?.querySelector<HTMLInputElement>('input[name="workspace_name"]');
    const raw = input ? input.value : (this.draftName ?? session.committedName);
    this.draftName = raw;
    const trimmed = raw.trim();
    const setErr = (msg: string | undefined) => {
      const prevErr = session.nameError;
      session.nameError = msg;
      if (this.editorNameErrorEl) {
        this.editorNameErrorEl.textContent = msg ?? "";
        this.editorNameErrorEl.hidden = !msg;
      }
      if (input) {
        if (msg) input.setAttribute("aria-invalid", "true");
        else input.removeAttribute("aria-invalid");
      }
      if (this.editorStatus) {
        if (msg) this.editorStatus.textContent = msg;
        else if (prevErr && this.editorStatus.textContent === prevErr) this.editorStatus.textContent = "";
      }
    };
    if (boundedWorkspaceName(trimmed) !== trimmed) {
      setErr("Enter a valid workspace name.");
      return false;
    }
    const lower = trimmed.toLowerCase();
    const conflict = this.workspacesList.find((w) => w.workspaceId !== record.workspaceId && w.normalizedName === lower);
    if (conflict) {
      setErr(`“${trimmed}” is already used by another workspace.`);
      return false;
    }
    setErr(undefined);
    if (trimmed !== session.committedName) {
      session.committedName = trimmed;
      session.sessionMutated = true;
      this.syncEditorToolbarButtons();
      this.scheduleEditSave(saveDelayMs);
    }
    return true;
  }

  private commitDescriptionField(saveDelayMs: number): boolean {
    const session = this.editSession;
    if (!session) return true;
    this.clearTextCommitTimer("description");
    const input = this.editor?.querySelector<HTMLInputElement>('input[name="workspace_description"]');
    const raw = input ? input.value : (this.draftDescription ?? session.committedDescription);
    this.draftDescription = raw;
    const verdict = validateWorkspaceDescription(raw);
    if (!verdict.ok) {
      session.descriptionError = verdict.message;
      if (this.editorDescErrorEl) {
        this.editorDescErrorEl.textContent = verdict.message;
        this.editorDescErrorEl.hidden = false;
      }
      input?.setAttribute("aria-invalid", "true");
      if (this.editorStatus) this.editorStatus.textContent = verdict.message;
      return false;
    }
    const prevDescErr = session.descriptionError;
    session.descriptionError = undefined;
    if (this.editorDescErrorEl) {
      this.editorDescErrorEl.textContent = "";
      this.editorDescErrorEl.hidden = true;
    }
    input?.removeAttribute("aria-invalid");
    if (prevDescErr && this.editorStatus?.textContent === prevDescErr) {
      this.editorStatus.textContent = "";
    }
    if (verdict.value !== session.committedDescription) {
      session.committedDescription = verdict.value;
      session.sessionMutated = true;
      this.syncEditorToolbarButtons();
      this.scheduleEditSave(saveDelayMs);
    }
    return true;
  }

  private commitTagsField(saveDelayMs: number): boolean {
    const session = this.editSession;
    if (!session) return true;
    this.clearTextCommitTimer("tags");
    const input = this.editor?.querySelector<HTMLInputElement>('input[name="workspace_tags"]');
    const raw = input ? input.value : (this.draftTags ?? session.committedTags.join(", "));
    this.draftTags = raw;
    const verdict = validateWorkspaceTags(raw);
    if (!verdict.ok) {
      session.tagsError = verdict.message;
      if (this.editorTagsErrorEl) {
        this.editorTagsErrorEl.textContent = verdict.message;
        this.editorTagsErrorEl.hidden = false;
      }
      input?.setAttribute("aria-invalid", "true");
      if (this.editorStatus) this.editorStatus.textContent = verdict.message;
      return false;
    }
    const prevTagsErr = session.tagsError;
    session.tagsError = undefined;
    if (this.editorTagsErrorEl) {
      this.editorTagsErrorEl.textContent = "";
      this.editorTagsErrorEl.hidden = true;
    }
    input?.removeAttribute("aria-invalid");
    if (prevTagsErr && this.editorStatus?.textContent === prevTagsErr) {
      this.editorStatus.textContent = "";
    }
    const changed = verdict.value.length !== session.committedTags.length
      || verdict.value.some((tag, i) => tag !== session.committedTags[i]);
    if (changed) {
      session.committedTags = verdict.value;
      session.sessionMutated = true;
      this.syncEditorToolbarButtons();
      this.scheduleEditSave(saveDelayMs);
    }
    return true;
  }

  private commitAliasField(key: string, saveDelayMs: number, deferSave = false): boolean {
    const session = this.editSession;
    if (!session || !this.draft) return true;
    this.clearTextCommitTimer(`alias:${key}`);
    const paneEl = this.editor?.querySelector<HTMLElement>(`.ws-editor__pane[data-ws-pane-key="${CSS.escape(key)}"]`);
    const input = paneEl?.querySelector<HTMLInputElement>(".ws-editor__alias input");
    const errEl = paneEl?.querySelector<HTMLElement>(".ws-editor__alias-error");
    const rawValue = input ? input.value : this.pendingAliases.get(key);
    if (rawValue === undefined) {
      session.aliasErrors.delete(key);
      return true;
    }
    const entry = leafEntries(this.draft).find((candidate) => candidate.key === key);
    if (!entry) {
      this.pendingAliases.delete(key);
      session.aliasErrors.delete(key);
      return true;
    }
    if (rawValue === (entry.leaf.aliasHint ?? "")) {
      this.pendingAliases.delete(key);
      session.aliasErrors.delete(key);
      if (errEl) { errEl.textContent = ""; errEl.hidden = true; }
      input?.removeAttribute("aria-invalid");
      return true;
    }
    const nextHint = rawValue === "" ? undefined : rawValue;
    const result = setLeafAliasHint(this.draft, entry.path, nextHint);
    if (!result.ok) {
      const msg = workspaceRefusalMessage(result.refusal);
      this.pendingAliases.set(key, rawValue);
      session.aliasErrors.set(key, msg);
      if (errEl) { errEl.textContent = msg; errEl.hidden = false; }
      input?.setAttribute("aria-invalid", "true");
      if (this.editorStatus) this.editorStatus.textContent = msg;
      return false;
    }
    const undoBase = session.preAliasTree ?? this.workingTree ?? this.draft;
    this.pushUndo(undoBase);
    session.preAliasTree = undefined;
    this.draft = result.value;
    this.workingTree = result.value;
    const updatedLeaf = leafEntries(result.value).find((candidate) => candidate.key === key)?.leaf;
    const livePane = this.panes.get(key);
    if (updatedLeaf && livePane) {
      livePane.leaf = updatedLeaf;
      livePane.cell.setLeaf(updatedLeaf);
    }
    this.pendingAliases.delete(key);
    session.aliasErrors.delete(key);
    if (errEl) { errEl.textContent = ""; errEl.hidden = true; }
    input?.removeAttribute("aria-invalid");
    session.sessionMutated = true;
    this.refreshEditorDiagram();
    this.syncEditorToolbarButtons();
    this.renderPanePicker();
    if (!deferSave) {
      this.scheduleEditSave(saveDelayMs);
    }
    return true;
  }

  private commitAllEditTextFields(
    strict: boolean,
    saveDelayMs: number,
  ): Readonly<{ ok: true }> | Readonly<{ ok: false; firstInvalid?: HTMLInputElement; invalidLabels: readonly string[] }> {
    const invalidLabels: string[] = [];
    let firstInvalid: HTMLInputElement | undefined;

    if (!this.commitNameField(saveDelayMs)) {
      invalidLabels.push("workspace name");
      firstInvalid ??= this.editor?.querySelector<HTMLInputElement>('input[name="workspace_name"]') ?? undefined;
    }
    if (this.draft) {
      const keys = new Set<string>(this.pendingAliases.keys());
      if (this.editor) {
        for (const paneEl of Array.from(this.editor.querySelectorAll<HTMLElement>(".ws-editor__pane"))) {
          if (paneEl.dataset.wsPaneKey) keys.add(paneEl.dataset.wsPaneKey);
        }
      }
      for (const key of keys) {
        if (!this.commitAliasField(key, saveDelayMs, true)) {
          invalidLabels.push("pane label");
          firstInvalid ??= this.editor?.querySelector<HTMLInputElement>(`.ws-editor__pane[data-ws-pane-key="${CSS.escape(key)}"] .ws-editor__alias input`) ?? undefined;
        }
      }
    }
    if (!this.commitDescriptionField(saveDelayMs)) {
      invalidLabels.push("description");
      firstInvalid ??= this.editor?.querySelector<HTMLInputElement>('input[name="workspace_description"]') ?? undefined;
    }
    if (!this.commitTagsField(saveDelayMs)) {
      invalidLabels.push("tags");
      firstInvalid ??= this.editor?.querySelector<HTMLInputElement>('input[name="workspace_tags"]') ?? undefined;
    }
    // If any alias committed via deferSave=true, enqueue the updated snapshot now.
    if (this.editSession?.sessionMutated) {
      this.scheduleEditSave(saveDelayMs);
    }
    if (invalidLabels.length > 0 && strict) {
      return Object.freeze({ ok: false, firstInvalid, invalidLabels: Object.freeze(invalidLabels) });
    }
    if (invalidLabels.length > 0) {
      return Object.freeze({ ok: false, firstInvalid, invalidLabels: Object.freeze(invalidLabels) });
    }
    return Object.freeze({ ok: true });
  }

  private flushPendingWorkBeforeUnload(): void {
    if (this.torndown) return;
    if (this.editing && this.editSession) {
      this.clearAllTextCommitTimers();
      // Pass a non-zero delay so text commits only stage `desired` on the queue;
      // the loop below flushes synchronously before unload.
      this.commitAllEditTextFields(false, 250);
    }
    for (const queue of this.saveQueues.values()) {
      queue.flush();
    }
  }

  private beginEditing(): void {
    if (this.editing || this.saving || !this.record || !this.options.workspaceAPI || !this.view) return;
    const record = this.record;
    const queue = this.ensureSaveQueue(record);
    // Proactively prime the CSRF cookie if it expired after idle so an
    // immediate pagehide/reload flush has a synchronous token.
    void refreshCSRFToken().catch(() => undefined);
    this.editing = true;
    this.agentsMenu?.close(false);
    const current = this.workingTree ?? this.view.tree();
    const entryDurable = this.effectiveWorkspaceSnapshot(record);
    const entryDeviceWeights = readDeviceWeights(safeLocalStorage(this.win), record.workspaceId);
    const entryStacks = serializeWorkspaceStacks(this.stacks);
    this.editSession = {
      workspaceId: record.workspaceId,
      entryDurable,
      entryLive: current,
      entryDeviceWeights,
      ...(Object.keys(entryStacks).length > 0 ? { entryStacks } : {}),
      sessionMutated: false,
      revertedInSession: false,
      savedInSession: false,
      clearedDeviceWeights: false,
      committedName: entryDurable.name,
      committedDescription: entryDurable.description,
      committedTags: entryDurable.tags,
      aliasErrors: new Map<string, string>(),
    };
    this.draft = current;
    this.draftName = entryDurable.name;
    this.draftDescription = entryDurable.description;
    this.draftTags = entryDurable.tags.join(", ");
    this.pendingAliases.clear();
    this.setHeaderNotice("");
    this.selectedDraftKey = this.designated ?? leafEntries(this.draft)[0]?.key;
    // Clear layout zoom through setWorkspaceZoom BEFORE setEditing(true) so
    // previously zoom-hidden sibling controllers restore presented=true cleanly.
    this.setWorkspaceZoom(undefined);
    this.view.setEditing(true);
    this.view.setDividersInteractive(true);
    this.view.setDisabledSplits(new Set());
    this.editButton?.setAttribute("aria-expanded", "true");
    this.renderPanePicker();
    this.renderEditor();
  }

  private finishEditing(mode: "done" | "escape" | "implicit"): boolean {
    if (!this.editing || !this.record || !this.view) return true;
    const record = this.record;
    const session = this.editSession;
    this.clearAllTextCommitTimers();

    const committed = this.commitAllEditTextFields(mode === "done", 0);
    if (!committed.ok) {
      if (mode === "done") {
        const msg = "Fix the highlighted field, or press Esc to discard it.";
        if (this.editorStatus) this.editorStatus.textContent = msg;
        if (committed.firstInvalid) {
          const metaDetails = committed.firstInvalid.closest<HTMLDetailsElement>(".ws-editor__meta-details");
          if (metaDetails) metaDetails.open = true;
          committed.firstInvalid.focus({ preventScroll: true });
        }
        return false;
      }
      // Escape and implicit close paths keep all valid changes and drop only invalid text.
      const uniqueInvalid = [...new Set(committed.invalidLabels)].join(", ");
      this.setHeaderNotice(`Unsaved invalid ${uniqueInvalid} discarded.`);
    }

    // Flush any pending valid changes immediately (never losing work on close!),
    // and clear stale device divider weights whenever Edit changed the layout so
    // an immediate reload reflects the saved Edit proportions even before ack.
    const queue = this.saveQueues.get(record.workspaceId);
    if (session?.sessionMutated && !session.clearedDeviceWeights) {
      clearDeviceWeights(safeLocalStorage(this.win), record.workspaceId);
      session.clearedDeviceWeights = true;
    }
    if (queue && session?.sessionMutated) {
      queue.flush();
    }

    if (session?.revertedInSession) {
      this.undoStack.length = 0;
    }
    this.editing = false;
    this.editSession = undefined;
    this.draft = undefined;
    this.draftName = undefined;
    this.draftDescription = undefined;
    this.draftTags = undefined;
    this.selectedDraftKey = undefined;
    this.pendingAliases.clear();
    this.editorSaveStateEl = undefined;
    this.editorAlertHost = undefined;
    this.editorAlertKey = "";
    this.editorDoneBtn = undefined;
    this.editorNameErrorEl = undefined;
    this.editorDescErrorEl = undefined;
    this.editorTagsErrorEl = undefined;
    this.editorRevertBtn = undefined;
    this.flushParkedPanes("undo");

    const coarse = this.win.matchMedia?.("(pointer: coarse)").matches === true;
    this.view.setEditing(false);
    this.view.setDividersInteractive(!coarse);
    this.view.setDockingEnabled(!coarse);
    this.editButton?.setAttribute("aria-expanded", "false");
    if (this.editor) hideHeaderMenu(this.editor);
    this.renderPanePicker();
    return true;
  }

  private revertEditSession(): void {
    const session = this.editSession;
    const record = this.record;
    if (!this.editing || !session || !record || !this.view) return;
    this.clearAllTextCommitTimers();
    if (this.workingTree) this.pushUndo(this.workingTree);

    // Restore live view (resurrecting parked panes that belong in entryLive and
    // retiring non-entry panes synchronously so sockets never exceed PANE_CAP)
    // AND restore the stacked tabs snapshot from Edit entry!
    this.stacks = reconcileWorkspaceStacks(session.entryLive, session.entryStacks);
    this.persistStacks();
    this.applyLiveTree(session.entryLive, false);
    this.renderAllSlotTabs();
    writeAllDeviceWeights(safeLocalStorage(this.win), session.workspaceId, session.entryDeviceWeights);

    this.draft = session.entryLive;
    this.draftName = session.entryDurable.name;
    this.draftDescription = session.entryDurable.description;
    this.draftTags = session.entryDurable.tags.join(", ");
    this.pendingAliases.clear();
    session.committedName = session.entryDurable.name;
    session.committedDescription = session.entryDurable.description;
    session.committedTags = session.entryDurable.tags;
    session.nameError = undefined;
    session.descriptionError = undefined;
    session.tagsError = undefined;
    session.aliasErrors.clear();
    session.preAliasTree = undefined;
    session.clearedDeviceWeights = false;
    session.sessionMutated = false;
    session.revertedInSession = true;

    const queue = this.ensureSaveQueue(record);
    if (queue.state.kind === "failed") {
      queue.resumeWith(session.entryDurable, 0);
    } else {
      // Also updates `desired` when paused in `conflict` (without auto-retrying)
      // so a subsequent "Keep mine" sends the reverted state shown on screen.
      queue.set(session.entryDurable, 0);
    }
    // Flush any hidden panes that were NOT restored by Revert.
    this.flushParkedPanes("undo");
    this.renderEditor();
    this.renderPanePicker();
  }

  private syncDivergedSeams(): void {
    if (!this.editing || !this.view || !this.draft) return;
    // One live working tree: the live layout IS the draft, so seams never diverge.
    this.view.setDisabledSplits(new Set());
  }

  // Synchronizes every valid rendered or pending pane label into this.draft before
  // a structural edit so typed labels are never silently dropped.
  private flushPendingAliases(strict: boolean): Readonly<{ ok: true }> | Readonly<{ ok: false; key: string; message: string }> {
    if (!this.draft) return Object.freeze({ ok: true });
    const keys = new Set<string>(this.pendingAliases.keys());
    if (this.editor) {
      for (const paneEl of Array.from(this.editor.querySelectorAll<HTMLElement>(".ws-editor__pane"))) {
        if (paneEl.dataset.wsPaneKey) keys.add(paneEl.dataset.wsPaneKey);
      }
    }
    for (const key of keys) {
      const ok = this.commitAliasField(key, 250, true);
      if (!ok && strict) {
        const msg = this.editSession?.aliasErrors.get(key) ?? "Invalid pane label.";
        return Object.freeze({ ok: false, key, message: msg });
      }
    }
    return Object.freeze({ ok: true });
  }

  private applyDraft(
    result: WorkspaceResult<WorkspaceNode>,
    opts?: Readonly<{ skipMutatedMark?: boolean; delayMs?: number; nextStacks?: WorkspaceStacksState }>,
  ): boolean {
    if (this.saving) return false;
    if (!result.ok) {
      if (this.editorStatus) this.editorStatus.textContent = workspaceRefusalMessage(result.refusal);
      return false;
    }
    const currentTree = this.draft ?? this.workingTree;
    const currentLeafKeys = new Set(currentTree ? leafEntries(currentTree).map((e) => e.key) : []);
    const nextLeafKeys = new Set(leafEntries(result.value).map((e) => e.key));
    for (const addedKey of nextLeafKeys) {
      if (currentLeafKeys.has(addedKey)) continue;
      for (const [paneKey, pane] of this.panes.entries()) {
        if (paneKey !== addedKey && nextLeafKeys.has(paneKey) && pane.identity && sessionKey(pane.identity.selector) === addedKey) {
          if (this.editorStatus) this.editorStatus.textContent = "That session is already open in a switched pane.";
          return false;
        }
      }
    }
    // Central member-cap validation: count unique sessions across target leaves
    // plus surviving slots' extra stacked tabs so Edit mutations never silently
    // drop an existing 12th tab.
    const candidateStacks = opts?.nextStacks ?? this.stacks;
    const projectedMembers = new Set<string>(nextLeafKeys);
    for (const [slotKey, stack] of candidateStacks.entries()) {
      if (!nextLeafKeys.has(slotKey)) continue;
      for (const member of stack.members) projectedMembers.add(sessionKey(member));
    }
    if (projectedMembers.size > WORKSPACE_STACK_MEMBER_CAP) {
      if (this.editorStatus) {
        this.editorStatus.textContent = `At most ${WORKSPACE_STACK_MEMBER_CAP} sessions can be open in one workspace — remove a stacked tab first.`;
      }
      return false;
    }
    if (this.workingTree) this.pushUndo(this.workingTree);
    if (opts?.nextStacks) {
      this.stacks = opts.nextStacks;
    }
    this.draft = result.value;
    // One live working tree: reflect additions, removals (with bounded hidden
    // tombstones so accidental uncheck + Add back/Undo costs zero reconnect),
    // reorders, and presets immediately in the live workspace layout.
    this.applyLiveTree(result.value, true);
    const keys = new Set(leafEntries(this.draft).map((entry) => entry.key));
    for (const key of Array.from(this.pendingAliases.keys())) {
      if (!keys.has(key)) {
        this.pendingAliases.delete(key);
        this.editSession?.aliasErrors.delete(key);
        this.clearTextCommitTimer(`alias:${key}`);
      }
    }
    if (this.selectedDraftKey && !keys.has(this.selectedDraftKey)) {
      this.selectedDraftKey = leafEntries(this.draft)[0]?.key;
    }
    if (this.editSession && !opts?.skipMutatedMark) {
      this.editSession.sessionMutated = true;
    }
    this.syncDivergedSeams();
    this.renderEditor();
    this.scheduleEditSave(opts?.delayMs ?? 250);
    return true;
  }

  private refreshEditorDiagram(): void {
    const host = this.editorDiagramHost;
    const draft = this.draft;
    const record = this.record;
    if (!host || !draft || !record) return;
    // Compare "Added" badges against the durable state at Edit open so badges stay
    // meaningful after auto-save updates this.record!
    const baseTree = this.editSession?.entryDurable.tree ?? record.tree;
    const durableKeys = new Set(leafEntries(baseTree).map((entry) => entry.key));
    const addedKeys = new Set(leafEntries(draft).filter((entry) => !durableKeys.has(entry.key)).map((entry) => entry.key));
    const snapshot = this.inventory.latest();
    host.replaceChildren(renderWorkspaceDiagram(draft, {
      interactive: true,
      showLabels: true,
      selectedKey: this.selectedDraftKey,
      addedKeys,
      labelFor: (leafNode) => {
        const key = sessionKey(leafNode.session);
        const pending = this.pendingAliases.get(key);
        const previewHint = pending !== undefined && !this.editSession?.aliasErrors.has(key)
          ? (pending === "" ? undefined : pending)
          : leafNode.aliasHint;
        return previewHint ?? globalAliasForSelector(snapshot, leafNode.session) ?? leafNode.session.name;
      },
      onSelect: (key) => {
        this.selectedDraftKey = key;
        this.refreshEditorDiagram();
        if (this.editor) {
          for (const card of Array.from(this.editor.querySelectorAll<HTMLElement>(".ws-editor__pane"))) {
            if (card.dataset.wsPaneKey === key) {
              card.dataset.wsSelected = "true";
              card.scrollIntoView({ block: "nearest" });
            } else {
              delete card.dataset.wsSelected;
            }
          }
        }
      },
      ariaLabel: "Draft workspace layout",
    }));
  }

  private openableSessionsSorted(): readonly DashboardSession[] {
    const snapshot = this.inventory.latest();
    if (!snapshot) return [];
    const now = Date.now();
    return snapshot.inventory.realms.flatMap((realm) => realm.servers.flatMap((server) => server.sessions))
      .filter((session) => session.unified !== undefined && (session.unified.state === "open" || session.unified.state === "adoptable"))
      .sort((a, b) => (knownOutputTime(b.outputActivity, now) ?? 0) - (knownOutputTime(a.outputActivity, now) ?? 0) || compareSessionNames(a, b));
  }

  private availableSessions(tree: WorkspaceNode): readonly SessionSelector[] {
    const selected = leafEntries(tree).map((entry) => entry.leaf.session);
    const switchedLive = new Set<string>();
    for (const pane of this.panes.values()) {
      if (pane.identity && this.paneIsSwitched(pane)) {
        switchedLive.add(sessionKey(pane.identity.selector));
      }
    }
    return this.openableSessionsSorted()
      .map((session) => Object.freeze({ realm: session.realm, server: session.server, name: session.name }))
      .filter((selector) =>
        !selected.some((candidate) => sameSession(candidate, selector))
        && !workspaceHasSelector(this.stacks, selector)
        && !switchedLive.has(sessionKey(selector)));
  }

  private sessionPicker(candidates: readonly SessionSelector[], label: string): HTMLSelectElement {
    const select = element("select", "ws-editor__select");
    select.setAttribute("aria-label", label);
    const snapshot = this.inventory.latest();
    candidates.forEach((selector, index) => {
      const option = element("option");
      option.value = String(index);
      option.textContent = formatSelectorChoice(selector, globalAliasForSelector(snapshot, selector));
      select.append(option);
    });
    select.disabled = candidates.length === 0;
    return select;
  }

  private renderEditor(): void {
    const editor = this.editor;
    const draft = this.draft;
    const record = this.record;
    const session = this.editSession;
    if (!editor || !draft || !record || !session) return;
    type FocusMemory =
      | Readonly<{ kind: "session"; key: string }>
      | Readonly<{ kind: "preset"; preset: string }>
      | Readonly<{ kind: "move"; key: string; dir: "prev" | "next" }>
      | Readonly<{ kind: "remove"; index: number }>
      | Readonly<{ kind: "alias"; key: string; start: number | null; end: number | null }>
      | Readonly<{ kind: "input"; name: string; start: number | null; end: number | null }>
      | Readonly<{ kind: "editor" }>;
    let focusMemory: FocusMemory | undefined;
    const activeEl = document.activeElement;
    if (activeEl instanceof HTMLElement && editor.contains(activeEl)) {
      if (activeEl instanceof HTMLInputElement && activeEl.type === "checkbox" && activeEl.dataset.wsSessionKey) {
        focusMemory = { kind: "session", key: activeEl.dataset.wsSessionKey };
      } else if (activeEl instanceof HTMLButtonElement && activeEl.dataset.wsPreset) {
        focusMemory = { kind: "preset", preset: activeEl.dataset.wsPreset };
      } else if (activeEl instanceof HTMLButtonElement && activeEl.dataset.wsMoveKey && (activeEl.dataset.wsMoveDir === "prev" || activeEl.dataset.wsMoveDir === "next")) {
        focusMemory = { kind: "move", key: activeEl.dataset.wsMoveKey, dir: activeEl.dataset.wsMoveDir };
      } else if (activeEl instanceof HTMLButtonElement && activeEl.dataset.wsRemoveIndex !== undefined) {
        focusMemory = { kind: "remove", index: Number(activeEl.dataset.wsRemoveIndex) };
      } else if (activeEl instanceof HTMLInputElement && activeEl.dataset.wsAliasKey) {
        focusMemory = { kind: "alias", key: activeEl.dataset.wsAliasKey, start: activeEl.selectionStart, end: activeEl.selectionEnd };
      } else if (activeEl instanceof HTMLInputElement && activeEl.name) {
        focusMemory = { kind: "input", name: activeEl.name, start: activeEl.selectionStart, end: activeEl.selectionEnd };
      } else {
        focusMemory = { kind: "editor" };
      }
    }
    this.showEditorSurface(editor);
    editor.setAttribute("aria-label", "Edit workspace");
    const snapshot = this.inventory.latest();
    const isPlainEnter = (event: KeyboardEvent): boolean =>
      event.key === "Enter" && !event.isComposing && event.keyCode !== 229 && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;

    const bar = element("div", "ws-editor__bar");
    const barTop = element("div", "ws-editor__bar-top");
    const heading = element("h2", "ws-editor__heading", "Edit workspace");
    const saveStateEl = element("span", "ws-editor__save-state");
    saveStateEl.setAttribute("role", "status");
    saveStateEl.setAttribute("aria-live", "polite");
    this.editorSaveStateEl = saveStateEl;

    const revertBtn = element("button", "ws-editor__revert", "Revert");
    revertBtn.type = "button";
    revertBtn.title = "Restore the workspace to how it was when you opened Edit";
    revertBtn.hidden = !this.shouldShowRevert();
    revertBtn.addEventListener("click", () => this.revertEditSession());
    this.editorRevertBtn = revertBtn;

    const done = element("button", "ws-editor__done", "Done");
    done.type = "button";
    done.title = "Close editor.";
    done.addEventListener("click", () => {
      if (this.finishEditing("done")) {
        this.editButton?.focus({ preventScroll: true });
      }
    });
    this.editorDoneBtn = done;
    barTop.append(heading, saveStateEl, revertBtn, done);

    const nameLabel = element("label", "ws-editor__field", "Workspace name");
    const name = element("input", "ws-editor__input");
    name.name = "workspace_name";
    name.autocomplete = "off";
    name.value = this.draftName ?? session.committedName;
    if (session.nameError) name.setAttribute("aria-invalid", "true");
    name.addEventListener("input", () => {
      // Name NEVER triggers a PUT while typing; commits on blur, Enter, or Done.
      this.draftName = name.value;
      if (session.nameError) {
        const prevErr = session.nameError;
        session.nameError = undefined;
        if (this.editorNameErrorEl) {
          this.editorNameErrorEl.textContent = "";
          this.editorNameErrorEl.hidden = true;
        }
        if (this.editorStatus?.textContent === prevErr) {
          this.editorStatus.textContent = "";
        }
        name.removeAttribute("aria-invalid");
      }
    });
    name.addEventListener("blur", () => {
      if (this.editing) this.commitNameField(250);
    });
    name.addEventListener("keydown", (event) => {
      if (!isPlainEnter(event)) return;
      event.preventDefault();
      this.commitNameField(0);
    });
    const nameErrorEl = element("p", "ws-editor__field-error", session.nameError ?? "");
    nameErrorEl.hidden = !session.nameError;
    this.editorNameErrorEl = nameErrorEl;
    nameLabel.append(name, nameErrorEl);

    const barTools = element("div", "ws-editor__bar-tools");
    if (this.undoStack.length > 0) {
      const undoBtn = element("button", "ws-editor__undo", "Undo");
      undoBtn.type = "button";
      undoBtn.title = "Undo last change (saves automatically)";
      undoBtn.addEventListener("click", () => this.undoLiveLayout());
      barTools.append(undoBtn);
    }

    if (readDeviceWeights(safeLocalStorage(this.win), record.workspaceId).size > 0) {
      const resetWeights = element("button", "ws-editor__reset-weights", "Reset sizes");
      resetWeights.type = "button";
      resetWeights.title = "Clear local divider sizes on this device and restore saved defaults";
      resetWeights.addEventListener("click", () => {
        clearDeviceWeights(safeLocalStorage(this.win), record.workspaceId);
        const savedWeights = extractSplitWeights(record.tree);
        if (this.draft) {
          this.flushPendingAliases(false);
          const resetTree = applyStoredWeights(this.draft, savedWeights);
          this.applyDraft(Object.freeze({ ok: true as const, value: resetTree }), { skipMutatedMark: true, delayMs: 250 });
        } else {
          this.renderEditor();
        }
        if (this.editorStatus) this.editorStatus.textContent = "Cleared local divider sizes on this device.";
      });
      barTools.append(resetWeights);
    }
    barTools.hidden = barTools.childElementCount === 0;
    bar.append(barTop, nameLabel, barTools);

    const status = element("output", "ws-editor__status");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    this.editorStatus = status;

    const alertHost = element("div", "ws-editor__alert-host");
    this.editorAlertHost = alertHost;
    this.editorAlertKey = "";

    const draftEntries = leafEntries(draft);
    // Compare removed panes against the state at Edit open (NOT this.record.tree),
    // so auto-save never erases "Removed in this edit" chips mid-session.
    const entryDurableEntries = leafEntries(session.entryDurable.tree);
    const entryDurableByKey = new Map(entryDurableEntries.map((entry) => [entry.key, entry.leaf]));
    const draftKeys = new Set(draftEntries.map((entry) => entry.key));
    const removedLeaves = entryDurableEntries.filter((entry) => !draftKeys.has(entry.key));

    const overview = element("div", "ws-editor__overview");
    const diagramBox = element("div", "ws-editor__diagram-box");
    const diagramFrame = element("div", "ws-editor__diagram-frame");
    this.editorDiagramHost = diagramFrame;
    diagramBox.append(diagramFrame);
    this.refreshEditorDiagram();

    const presets = availablePresetsForCount(draftEntries.length);
    if (presets.length > 0) {
      const presetBar = element("div", "ws-editor__presets");
      presetBar.append(element("span", "ws-editor__presets-label", "Layout:"));
      for (const preset of presets) {
        const button = element("button", "ws-editor__preset", presetLabel(preset, draftEntries.length));
        button.type = "button";
        button.dataset.wsPreset = preset;
        button.addEventListener("click", () => {
          this.flushPendingAliases(false);
          const currentDraft = this.draft ?? draft;
          const currentLeaves = leafEntries(currentDraft).map((entry) => entry.leaf);
          this.applyDraft(arrangeWithPreset(currentLeaves, preset));
        });
        presetBar.append(button);
      }
      diagramBox.append(presetBar);
    }

    const atMemberCap = totalWorkspaceMemberCount(this.stacks) >= WORKSPACE_STACK_MEMBER_CAP;
    const isAlreadyStacked = (key: string): boolean => {
      for (const stack of this.stacks.values()) {
        if (stack.members.some((m) => sessionKey(m) === key)) return true;
      }
      return false;
    };
    const switchedLiveKeys = new Set<string>();
    for (const pane of this.panes.values()) {
      if (pane.identity && this.paneIsSwitched(pane)) {
        switchedLiveKeys.add(sessionKey(pane.identity.selector));
      }
    }

    const removedBar = element("div", "ws-editor__removed");
    removedBar.hidden = removedLeaves.length === 0;
    if (removedLeaves.length > 0) {
      removedBar.append(element("span", undefined, "Removed in this edit:"));
      for (const removed of removedLeaves) {
        const chip = element("span", "ws-editor__removed-chip");
        const label = removed.leaf.aliasHint ?? globalAliasForSelector(snapshot, removed.leaf.session) ?? removed.leaf.session.name;
        chip.append(element("span", undefined, label));
        if (draftEntries.length < PANE_CAP && (!atMemberCap || isAlreadyStacked(removed.key)) && !switchedLiveKeys.has(removed.key)) {
          const addBack = element("button", "ws-editor__undo-remove", "Add back");
          addBack.type = "button";
          addBack.addEventListener("click", () => {
            this.flushPendingAliases(false);
            this.applyDraft(addLeaf(this.draft ?? draft, removed.leaf, "row"));
          });
          chip.append(addBack);
        }
        removedBar.append(chip);
      }
      diagramBox.append(removedBar);
    }

    // One-click output-sorted session checkboxes: check to add, uncheck to remove.
    const liveSessions = this.openableSessionsSorted();
    const serversPerRealm = new Map<string, Set<string>>();
    for (const realm of snapshot?.inventory.realms ?? []) {
      const set = serversPerRealm.get(realm.name) ?? new Set<string>();
      for (const server of realm.servers) set.add(server.label);
      serversPerRealm.set(realm.name, set);
    }
    type QuickSessionOption = Readonly<{
      selector: SessionSelector;
      key: string;
      primary: string;
      tmuxName?: string;
      scopeLabel: string;
    }>;
    const quickOptions: QuickSessionOption[] = liveSessions.map((sess) => {
      const selector: SessionSelector = Object.freeze({ realm: sess.realm, server: sess.server, name: sess.name });
      const key = sessionKey(selector);
      const alias = sess.aliases[0]?.displayAlias;
      const multiServer = (serversPerRealm.get(sess.realm)?.size ?? 0) > 1;
      return {
        selector,
        key,
        primary: alias ?? sess.name,
        tmuxName: alias && alias !== sess.name ? sess.name : undefined,
        scopeLabel: multiServer ? `${sess.realm} · ${sess.server}` : sess.realm,
      };
    });
    const seenQuickKeys = new Set(quickOptions.map((opt) => opt.key));
    for (const entry of draftEntries) {
      if (seenQuickKeys.has(entry.key)) continue;
      seenQuickKeys.add(entry.key);
      const alias = entry.leaf.aliasHint ?? globalAliasForSelector(snapshot, entry.leaf.session);
      const multiServer = (serversPerRealm.get(entry.leaf.session.realm)?.size ?? 0) > 1;
      quickOptions.push({
        selector: entry.leaf.session,
        key: entry.key,
        primary: alias ?? entry.leaf.session.name,
        tmuxName: alias && alias !== entry.leaf.session.name ? entry.leaf.session.name : undefined,
        scopeLabel: multiServer ? `${entry.leaf.session.realm} · ${entry.leaf.session.server}` : entry.leaf.session.realm,
      });
    }

    const sessionsField = element("fieldset", "ws-editor__sessions");
    sessionsField.append(element("legend", undefined, `Sessions (${draftEntries.length}/${PANE_CAP})`));
    const sessionsGrid = element("div", "ws-editor__sessions-grid");
    for (const opt of quickOptions) {
      const checked = draftKeys.has(opt.key);
      const chip = element("label", "ws-editor__session-chip");
      if (checked) chip.dataset.checked = "true";
      chip.dataset.wsSession = opt.selector.name;
      const box = element("input");
      box.type = "checkbox";
      box.dataset.wsSessionKey = opt.key;
      box.checked = checked;
      const capBlocksAdd = !checked && atMemberCap && !isAlreadyStacked(opt.key);
      const switchedBlocksAdd = !checked && switchedLiveKeys.has(opt.key);
      box.disabled = (checked && draftEntries.length <= 1) || (!checked && draftEntries.length >= PANE_CAP) || capBlocksAdd || switchedBlocksAdd;
      if (switchedBlocksAdd) {
        chip.title = "Already open in a switched pane";
      } else if (capBlocksAdd) {
        chip.title = `At most ${WORKSPACE_STACK_MEMBER_CAP} sessions can be open in one workspace — remove a stacked tab first`;
      }
      box.addEventListener("change", () => {
        this.flushPendingAliases(false);
        const currentDraft = this.draft ?? draft;
        const currentEntries = leafEntries(currentDraft);
        if (box.checked) {
          if (currentEntries.length >= PANE_CAP || currentEntries.some((e) => e.key === opt.key)) {
            box.checked = currentEntries.some((e) => e.key === opt.key);
            return;
          }
          const restored = entryDurableByKey.get(opt.key) ?? leaf(opt.selector);
          if (!this.applyDraft(addLeaf(currentDraft, restored, "row"))) {
            box.checked = false;
          }
        } else {
          const match = currentEntries.find((e) => e.key === opt.key);
          if (!match || currentEntries.length <= 1) {
            box.checked = true;
            return;
          }
          if (!this.applyDraft(removeLeaf(currentDraft, match.path))) {
            box.checked = true;
          }
        }
      });
      chip.append(box, element("span", "ws-editor__session-name", opt.primary));
      if (opt.tmuxName) chip.append(element("span", "ws-editor__session-tmux", opt.tmuxName));
      chip.append(element("span", "ws-editor__session-scope", opt.scopeLabel));
      sessionsGrid.append(chip);
    }
    sessionsField.append(sessionsGrid);
    overview.append(diagramBox, sessionsField);

    const candidates = this.availableSessions(draft);
    const panes = element("ol", "ws-editor__panes");
    draftEntries.forEach((entry, entryIndex) => {
      const item = element("li", "ws-editor__pane");
      item.dataset.wsSession = entry.leaf.session.name;
      item.dataset.wsPaneKey = entry.key;
      if (this.selectedDraftKey === entry.key) item.dataset.wsSelected = "true";

      const head = element("div", "ws-editor__pane-head");
      const globalAlias = globalAliasForSelector(snapshot, entry.leaf.session);
      const title = element("strong", "ws-editor__pane-name", globalAlias ?? entry.leaf.session.name);
      head.append(title);
      if (globalAlias && globalAlias !== entry.leaf.session.name) {
        head.append(element("span", "ws-editor__pane-sub", entry.leaf.session.name));
      }
      if (draftEntries.length > 1) {
        const movePrev = element("button", "ws-editor__move", "←");
        movePrev.type = "button";
        movePrev.dataset.wsMoveKey = entry.key;
        movePrev.dataset.wsMoveDir = "prev";
        movePrev.setAttribute("aria-label", `Move ${entry.leaf.session.name} earlier`);
        movePrev.title = "Move earlier";
        movePrev.disabled = entryIndex === 0;
        movePrev.addEventListener("click", () => {
          const prev = draftEntries[entryIndex - 1];
          if (!prev) return;
          this.flushPendingAliases(false);
          const currentDraft = this.draft ?? draft;
          const curEntries = leafEntries(currentDraft);
          const cur = curEntries.find((c) => c.key === entry.key);
          const target = curEntries.find((c) => c.key === prev.key);
          if (cur && target) this.applyDraft(swapLeaves(currentDraft, cur.path, target.path));
        });
        const moveNext = element("button", "ws-editor__move", "→");
        moveNext.type = "button";
        moveNext.dataset.wsMoveKey = entry.key;
        moveNext.dataset.wsMoveDir = "next";
        moveNext.setAttribute("aria-label", `Move ${entry.leaf.session.name} later`);
        moveNext.title = "Move later";
        moveNext.disabled = entryIndex === draftEntries.length - 1;
        moveNext.addEventListener("click", () => {
          const next = draftEntries[entryIndex + 1];
          if (!next) return;
          this.flushPendingAliases(false);
          const currentDraft = this.draft ?? draft;
          const curEntries = leafEntries(currentDraft);
          const cur = curEntries.find((c) => c.key === entry.key);
          const target = curEntries.find((c) => c.key === next.key);
          if (cur && target) this.applyDraft(swapLeaves(currentDraft, cur.path, target.path));
        });
        head.append(movePrev, moveNext);
      }
      const remove = element("button", "ws-editor__remove", "Remove");
      remove.type = "button";
      remove.dataset.wsRemoveIndex = String(entryIndex);
      remove.setAttribute("aria-label", `Remove pane ${entry.leaf.session.name}`);
      remove.disabled = draftEntries.length === 1;
      remove.addEventListener("click", () => {
        this.flushPendingAliases(false);
        const currentDraft = this.draft ?? draft;
        const cur = leafEntries(currentDraft).find((c) => c.key === entry.key);
        if (cur) this.applyDraft(removeLeaf(currentDraft, cur.path));
      });
      head.append(remove);
      item.append(head);

      const aliasLabel = element("label", "ws-editor__alias", "Display label");
      const alias = element("input", "ws-editor__input");
      alias.dataset.wsAliasKey = entry.key;
      alias.value = this.pendingAliases.get(entry.key) ?? entry.leaf.aliasHint ?? "";
      alias.placeholder = "Optional pane label";
      const existingAliasErr = session.aliasErrors.get(entry.key);
      if (existingAliasErr) alias.setAttribute("aria-invalid", "true");
      const aliasErrEl = element("p", "ws-editor__field-error ws-editor__alias-error", existingAliasErr ?? "");
      aliasErrEl.hidden = !existingAliasErr;

      alias.addEventListener("input", () => {
        this.pendingAliases.set(entry.key, alias.value);
        const currentDraft = this.draft ?? draft;
        const currentEntry = leafEntries(currentDraft).find((candidate) => candidate.key === entry.key);
        if (!currentEntry) return;
        const nextHint = alias.value === "" ? undefined : alias.value;
        const checked = setLeafAliasHint(currentDraft, currentEntry.path, nextHint);
        if (!checked.ok) {
          const msg = workspaceRefusalMessage(checked.refusal);
          session.aliasErrors.set(entry.key, msg);
          alias.setAttribute("aria-invalid", "true");
          aliasErrEl.textContent = msg;
          aliasErrEl.hidden = false;
          if (this.editorStatus) this.editorStatus.textContent = msg;
          this.clearTextCommitTimer(`alias:${entry.key}`);
          return;
        }
        session.aliasErrors.delete(entry.key);
        alias.removeAttribute("aria-invalid");
        aliasErrEl.textContent = "";
        aliasErrEl.hidden = true;
        if (this.editorStatus) this.editorStatus.textContent = "";
        if (!session.preAliasTree) {
          session.preAliasTree = this.workingTree ?? currentDraft;
        }
        this.refreshEditorDiagram();
        // Debounce committing pane label (800ms) so typing never fires per-keystroke PUTs or Undo entries.
        this.scheduleTextCommit(`alias:${entry.key}`, 800, () => {
          this.commitAliasField(entry.key, 0);
        });
      });
      alias.addEventListener("blur", () => {
        if (this.editing) this.commitAliasField(entry.key, 250);
      });
      alias.addEventListener("keydown", (event) => {
        if (!isPlainEnter(event)) return;
        event.preventDefault();
        this.commitAliasField(entry.key, 0);
      });
      aliasLabel.append(alias);
      item.append(aliasLabel, aliasErrEl);

      const livePane = this.panes.get(entry.key);
      if (livePane && this.paneIsSwitched(livePane) && livePane.identity) {
        const switchedSelector = livePane.identity.selector;
        const activeKey = sessionKey(livePane.activeSession);
        const isNonAnchorTab = activeKey !== entry.key;
        const canUseCurrent = isNonAnchorTab
          ? replaceMemberInSlot(this.stacks, entry.key, activeKey, switchedSelector) !== undefined
          : replaceLeafSession(draft, entry.path, switchedSelector).ok
            && !workspaceHasSelector(this.stacks, switchedSelector);
        if (canUseCurrent) {
          const switchedAlias = globalAliasForSelector(snapshot, switchedSelector);
          const switchedLabel = switchedAlias && switchedAlias !== switchedSelector.name
            ? `${switchedAlias} (${switchedSelector.name})`
            : switchedSelector.name;
          const useCurrent = element("button", "ws-editor__use-current", `Use current (${switchedLabel})`);
          useCurrent.type = "button";
          useCurrent.addEventListener("click", () => {
            this.flushPendingAliases(false);
            const currentPane = this.panes.get(entry.key);
            const currentSelector = currentPane && this.paneIsSwitched(currentPane) ? currentPane.identity?.selector : undefined;
            if (!currentPane || !currentSelector) return;
            const curActiveKey = sessionKey(currentPane.activeSession);
            if (curActiveKey !== entry.key) {
              const nextStacks = replaceMemberInSlot(this.stacks, entry.key, curActiveKey, currentSelector);
              if (!nextStacks) {
                if (this.editorStatus) this.editorStatus.textContent = "That session is already open in this workspace.";
                return;
              }
              const newKey = sessionKey(currentSelector);
              this.retireParkedMatching((e) => e.poolKey === newKey || e.pane.identity?.incarnationKey === currentPane.identity?.incarnationKey);
              this.stacks = nextStacks;
              this.persistStacks();
              this.propagateUndoStackReplace(entry.key, curActiveKey, currentSelector);
              currentPane.activeSession = currentSelector;
              currentPane.cell.setActiveSession(currentSelector);
              currentPane.cell.setSwitched(false);
              this.syncPaneIdentity(currentPane);
              this.renderAllSlotTabs();
              this.renderPanePicker();
              this.renderEditor();
              return;
            }
            const currentDraft = this.draft ?? draft;
            const currentEntry = leafEntries(currentDraft).find((candidate) => candidate.key === entry.key);
            if (!currentEntry) return;
            const nextStacks = replaceAnchorInStacksState(this.stacks, entry.key, currentSelector);
            this.applyDraft(replaceLeafSession(currentDraft, currentEntry.path, currentSelector), { nextStacks });
          });
          const switchRow = element("div", "ws-editor__pane-ops");
          switchRow.append(useCurrent);
          item.append(switchRow);
        }
      }

      if (candidates.length > 0) {
        const more = element("details", "ws-editor__pane-more");
        more.append(element("summary", undefined, "Split or replace…"));
        const opsRow = element("div", "ws-editor__pane-ops");
        const picker = this.sessionPicker(candidates, `Session to split or replace ${entry.leaf.session.name}`);
        opsRow.append(picker);
        const replaceBtn = element("button", "ws-editor__replace", "Replace");
        replaceBtn.type = "button";
        replaceBtn.addEventListener("click", () => {
          const selector = candidates[Number(picker.value)];
          if (!selector) return;
          this.flushPendingAliases(false);
          const currentDraft = this.draft ?? draft;
          const cur = leafEntries(currentDraft).find((c) => c.key === entry.key);
          if (!cur) return;
          const nextStacks = replaceAnchorInStacksState(this.stacks, entry.key, selector);
          this.applyDraft(replaceLeafSession(currentDraft, cur.path, selector), { nextStacks });
        });
        opsRow.append(replaceBtn);
        if (draftEntries.length < PANE_CAP && !atMemberCap) {
          for (const [copy, direction] of [["Split beside", "row"], ["Split below", "column"]] as const) {
            const button = element("button", "ws-editor__split", copy);
            button.type = "button";
            button.addEventListener("click", () => {
              const selector = candidates[Number(picker.value)];
              if (!selector) return;
              this.flushPendingAliases(false);
              const currentDraft = this.draft ?? draft;
              const cur = leafEntries(currentDraft).find((c) => c.key === entry.key);
              if (cur) this.applyDraft(splitLeaf(currentDraft, cur.path, direction, leaf(selector)));
            });
            opsRow.append(button);
          }
        }
        more.append(opsRow);
        item.append(more);
      }
      panes.append(item);
    });

    const metaWasOpen = Boolean(editor.querySelector<HTMLDetailsElement>(".ws-editor__meta-details")?.open)
      || Boolean(session.descriptionError || session.tagsError);
    const metaDetails = element("details", "ws-editor__meta-details");
    metaDetails.open = metaWasOpen;
    metaDetails.append(element("summary", undefined, "Description & tags"));
    const metaFields = element("div", "ws-editor__meta-fields");

    const descLabel = element("label", "ws-editor__field", "Description (optional)");
    const descInput = element("input", "ws-editor__input");
    descInput.name = "workspace_description";
    descInput.maxLength = 512;
    descInput.autocomplete = "off";
    descInput.placeholder = "What this workflow is for";
    descInput.value = this.draftDescription ?? session.committedDescription;
    if (session.descriptionError) descInput.setAttribute("aria-invalid", "true");
    const descErrorEl = element("p", "ws-editor__field-error", session.descriptionError ?? "");
    descErrorEl.hidden = !session.descriptionError;
    this.editorDescErrorEl = descErrorEl;
    descInput.addEventListener("input", () => {
      this.draftDescription = descInput.value;
      const verdict = validateWorkspaceDescription(descInput.value);
      if (!verdict.ok) {
        session.descriptionError = verdict.message;
        descInput.setAttribute("aria-invalid", "true");
        descErrorEl.textContent = verdict.message;
        descErrorEl.hidden = false;
        this.clearTextCommitTimer("description");
        return;
      }
      session.descriptionError = undefined;
      descInput.removeAttribute("aria-invalid");
      descErrorEl.textContent = "";
      descErrorEl.hidden = true;
      this.scheduleTextCommit("description", 800, () => {
        this.commitDescriptionField(0);
      });
    });
    descInput.addEventListener("blur", () => {
      if (this.editing) this.commitDescriptionField(250);
    });
    descInput.addEventListener("keydown", (event) => {
      if (!isPlainEnter(event)) return;
      event.preventDefault();
      this.commitDescriptionField(0);
    });
    descLabel.append(descInput, descErrorEl);

    const tagsLabel = element("label", "ws-editor__field", "Tags (comma-separated)");
    const tagsInput = element("input", "ws-editor__input");
    tagsInput.name = "workspace_tags";
    tagsInput.maxLength = 600;
    tagsInput.autocomplete = "off";
    tagsInput.placeholder = "e.g. backend, deploy";
    tagsInput.value = this.draftTags ?? session.committedTags.join(", ");
    if (session.tagsError) tagsInput.setAttribute("aria-invalid", "true");
    const tagsErrorEl = element("p", "ws-editor__field-error", session.tagsError ?? "");
    tagsErrorEl.hidden = !session.tagsError;
    this.editorTagsErrorEl = tagsErrorEl;
    tagsInput.addEventListener("input", () => {
      this.draftTags = tagsInput.value;
      const verdict = validateWorkspaceTags(tagsInput.value);
      if (!verdict.ok) {
        session.tagsError = verdict.message;
        tagsInput.setAttribute("aria-invalid", "true");
        tagsErrorEl.textContent = verdict.message;
        tagsErrorEl.hidden = false;
        this.clearTextCommitTimer("tags");
        return;
      }
      session.tagsError = undefined;
      tagsInput.removeAttribute("aria-invalid");
      tagsErrorEl.textContent = "";
      tagsErrorEl.hidden = true;
      this.scheduleTextCommit("tags", 800, () => {
        this.commitTagsField(0);
      });
    });
    tagsInput.addEventListener("blur", () => {
      if (this.editing) this.commitTagsField(250);
    });
    tagsInput.addEventListener("keydown", (event) => {
      if (!isPlainEnter(event)) return;
      event.preventDefault();
      this.commitTagsField(0);
    });
    tagsLabel.append(tagsInput, tagsErrorEl);
    metaFields.append(descLabel, tagsLabel);
    metaDetails.append(metaFields);

    const splits = element("div", "ws-editor__splits");
    let splitCount = 0;
    const walk = (node: WorkspaceNode, path: NodePath): void => {
      if (node.kind === "leaf") return;
      splitCount += 1;
      const group = element("div", "ws-editor__unsplit");
      group.append(element("span", undefined, `Collapse ${node.direction} split:`));
      node.children.forEach((child, index) => {
        const keep = element("button", "ws-editor__keep", `Keep ${splitGroupSummary(child, snapshot)}`);
        keep.type = "button";
        keep.addEventListener("click", () => {
          this.flushPendingAliases(false);
          this.applyDraft(unsplit(this.draft ?? draft, path, index));
        });
        group.append(keep);
      });
      splits.append(group);
      node.children.forEach((child, index) => walk(child, [...path, index]));
    };
    walk(draft, []);

    const children: HTMLElement[] = [bar, status, alertHost, overview, panes, metaDetails];
    if (splitCount > 0) {
      const disclosure = element("details", "ws-editor__splits-disclosure");
      disclosure.append(element("summary", undefined, `Split structure (${splitCount} ${splitCount === 1 ? "split" : "splits"})`), splits);
      children.push(disclosure);
    }
    editor.replaceChildren(...children);
    this.renderEditorSaveState();
    this.renderEditorAlertRow();

    if (focusMemory) {
      let target: HTMLElement | null = null;
      if (focusMemory.kind === "session") {
        target = editor.querySelector<HTMLInputElement>(`input[data-ws-session-key="${CSS.escape(focusMemory.key)}"]`);
      } else if (focusMemory.kind === "preset") {
        target = editor.querySelector<HTMLButtonElement>(`button[data-ws-preset="${CSS.escape(focusMemory.preset)}"]`);
      } else if (focusMemory.kind === "move") {
        const exact = editor.querySelector<HTMLButtonElement>(`button[data-ws-move-key="${CSS.escape(focusMemory.key)}"][data-ws-move-dir="${focusMemory.dir}"]`);
        const otherDir = focusMemory.dir === "prev" ? "next" : "prev";
        const alt = editor.querySelector<HTMLButtonElement>(`button[data-ws-move-key="${CSS.escape(focusMemory.key)}"][data-ws-move-dir="${otherDir}"]`);
        target = (exact && !exact.disabled ? exact : null) ?? (alt && !alt.disabled ? alt : null)
          ?? editor.querySelector<HTMLInputElement>(`input[data-ws-alias-key="${CSS.escape(focusMemory.key)}"]`);
      } else if (focusMemory.kind === "remove") {
        const removes = Array.from(editor.querySelectorAll<HTMLButtonElement>("button.ws-editor__remove")).filter((btn) => !btn.disabled);
        target = removes[Math.min(focusMemory.index, Math.max(0, removes.length - 1))] ?? null;
      } else if (focusMemory.kind === "alias") {
        const input = editor.querySelector<HTMLInputElement>(`input[data-ws-alias-key="${CSS.escape(focusMemory.key)}"]`);
        if (input) {
          input.focus({ preventScroll: true });
          if (focusMemory.start !== null && focusMemory.end !== null) {
            try { input.setSelectionRange(focusMemory.start, focusMemory.end); } catch { /* ignore */ }
          }
          return;
        }
      } else if (focusMemory.kind === "input") {
        const input = editor.querySelector<HTMLInputElement>(`input[name="${CSS.escape(focusMemory.name)}"]`);
        if (input) {
          input.focus({ preventScroll: true });
          if (focusMemory.start !== null && focusMemory.end !== null) {
            try { input.setSelectionRange(focusMemory.start, focusMemory.end); } catch { /* ignore */ }
          }
          return;
        }
      }
      if (target && !((target as HTMLButtonElement).disabled)) {
        target.focus({ preventScroll: true });
      } else {
        editor.focus({ preventScroll: true });
      }
    }
  }

  // Structural layout updates from live docking, switcher splits, Undo/Revert,
  // or the workspace editor: keeps surviving cell elements, parks removed live
  // panes in bounded hidden tombstones when parkRemoved=true (enforcing
  // visible + connecting + parked <= PANE_CAP), resurrects parked panes with
  // zero reconnect when restored, re-keys switched panes whose live session
  // matches a new durable leaf, and restores focus and selection cleanly.
  updateTree(tree: WorkspaceNode): boolean {
    return this.applyLiveTree(tree, false);
  }

  private updateViewPreservingScroll(tree: WorkspaceNode): void {
    const view = this.view;
    if (!view) return;
    const preserved: UnifiedPaneController[] = [];
    for (const pane of this.panes.values()) {
      if (pane.controller && !pane.controller.state().disposed && pane.controller.isPresented()) {
        pane.controller.saveScrollAnchor();
        preserved.push(pane.controller);
      }
    }
    view.update(tree);
    for (const controller of preserved) {
      controller.restoreScrollAnchor();
    }
  }

  private applyLiveTree(tree: WorkspaceNode, parkRemoved: boolean): boolean {
    const view = this.view;
    if (!view) return false;
    const verdict = validateWorkspaceTree(tree);
    if (!verdict.ok) return false;
    const active = this.win.document.activeElement;
    const focusedPane = [...this.panes.values()].find((pane) => active instanceof Node && pane.cell.element.contains(active));
    // Selection is captured as node references and offsets, not as live
    // Range objects: a Range collapses when the view re-parents the cell
    // that holds its endpoints, while the nodes themselves survive the move.
    const selection = this.win.getSelection();
    const ranges: Readonly<{ startContainer: Node; startOffset: number; endContainer: Node; endOffset: number }>[] = [];
    if (selection) {
      for (let i = 0; i < selection.rangeCount; i += 1) {
        const range = selection.getRangeAt(i);
        ranges.push({ startContainer: range.startContainer, startOffset: range.startOffset, endContainer: range.endContainer, endOffset: range.endOffset });
      }
    }
    const nextByKey = new Map(verdict.value.map((entry) => [entry.key, entry]));
    const currentSleepingKeys = readSleepingPaneKeys(this.currentSleepScope(), this.win);
    // Key reconciliation for in-place switched panes: if an outgoing durable
    // key currently holds a live controller attached to an incoming durable
    // key not yet owned by another pane, transfer that cell/runtime in place
    // before view.update() so its WebSocket and terminal survive untouched.
    const rekeys: { oldKey: string; newKey: string; pane: PaneRuntime; nextLeaf: WorkspaceLeaf }[] = [];
    const claimedNewKeys = new Set<string>();
    for (const [oldKey, pane] of this.panes) {
      if (nextByKey.has(oldKey) || !pane.controller || !pane.identity) continue;
      const liveKey = sessionKey(pane.identity.selector);
      const nextEntry = nextByKey.get(liveKey);
      if (!nextEntry || currentSleepingKeys.has(liveKey) || this.panes.has(liveKey) || this.parkedPanes.has(liveKey) || claimedNewKeys.has(liveKey)) continue;
      claimedNewKeys.add(liveKey);
      rekeys.push({ oldKey, newKey: liveKey, pane, nextLeaf: nextEntry.leaf });
    }
    for (const { oldKey, newKey, pane, nextLeaf } of rekeys) {
      if (!view.rekeyCell(oldKey, newKey, nextLeaf)) continue;
      this.panes.delete(oldKey);
      this.syncPaneAnchorLeaf(pane, nextLeaf);
      this.panes.set(newKey, pane);
      if (this.designated === oldKey) this.designated = newKey;
    }

    const cachedSnapshot = this.inventory.latest();
    const claimedPool = new Set<string>();
    const restoredPooledPanes: Array<{ pane: PaneRuntime; parkedAt: number }> = [];
    const detachedPoolRestores: Array<{ poolEntry: PooledPaneEntry; entry: LeafEntry; activeSel: SessionSelector }> = [];
    const nextStacks = reconcileWorkspaceStacks(tree, serializeWorkspaceStacks(this.stacks));

    // Park outgoing live panes (and any surviving pane whose currently mounted
    // controller belongs to an incoming leaf or different active tab) BEFORE
    // searching the pool so Undo after anchor removal and Edit promotions reuse
    // exact live sockets with zero control_displaced reconnects!
    const incomingActiveKeys = new Set<string>();
    for (const entry of verdict.value) {
      const activeSel = slotActiveSelector(nextStacks, entry.key) ?? entry.leaf.session;
      incomingActiveKeys.add(sessionKey(activeSel));
    }
    const nowForPark = Date.now();
    for (const [oldKey, pane] of Array.from(this.panes.entries())) {
      if (!pane.controller || pane.controller.state().disposed) continue;
      if (!nextByKey.has(oldKey)) {
        const liveKey = sessionKey(this.paneLiveSelector(pane));
        const neededByIncoming = incomingActiveKeys.has(liveKey) || workspaceHasSelector(nextStacks, this.paneLiveSelector(pane));
        if (neededByIncoming && !parkRemoved) {
          this.parkPaneControllerIntoTabPool(pane, false);
          continue;
        }
        if (parkRemoved) {
          if (neededByIncoming) {
            this.parkPaneControllerIntoTabPool(pane, false);
            view.retireCell(oldKey);
            this.panes.delete(oldKey);
            if (this.designated === oldKey) this.designated = undefined;
            continue;
          }
          const poolKey = pane.identity?.incarnationKey ?? oldKey;
          const stale = this.parkedPanes.get(poolKey);
          if (stale) this.retireParkedEntry(poolKey, stale);
          pane.controller.setPresented(false);
          pane.controller.cancelPendingAuthority();
          if (view.parkCell(oldKey, poolKey)) {
            this.panes.delete(oldKey);
            this.parkedPanes.set(poolKey, { poolKey, origin: "undo", pane, lastUsedAt: nowForPark, warm: true });
            if (this.designated === oldKey) this.designated = undefined;
          }
        }
      } else {
        const nextActiveSel = slotActiveSelector(nextStacks, oldKey) ?? nextByKey.get(oldKey)!.leaf.session;
        if (!sameSession(pane.activeSession, nextActiveSel) && incomingActiveKeys.has(sessionKey(this.paneLiveSelector(pane)))) {
          this.parkPaneControllerIntoTabPool(pane, false);
        }
      }
    }

    // Resurrect any parked tombstones or Warm/Cool Pool entries that appear in
    // the target tree BEFORE checking cap so they reuse their exact cell and socket.
    // Explicitly sleeping keys never resurrect live/pooled controllers.
    for (const entry of verdict.value) {
      if (this.panes.has(entry.key) || currentSleepingKeys.has(entry.key)) continue;
      const activeSel = slotActiveSelector(nextStacks, entry.key) ?? entry.leaf.session;
      const resolved = cachedSnapshot ? resolveLeaf(cachedSnapshot, activeSel) : undefined;
      const targetIncarnation = resolved && resolved.kind === "resolved" ? resolved.identity.incarnationKey : undefined;
      const directUndo = this.parkedPanes.get(entry.key);
      const matched = (directUndo && !claimedPool.has(directUndo.poolKey))
        ? directUndo
        : this.findReusablePoolEntry(activeSel, targetIncarnation, claimedPool);
      if (!matched) continue;
      claimedPool.add(matched.poolKey);
      this.clearWarmTimer(matched);
      this.parkedPanes.delete(matched.poolKey);
      if (matched.detachedHost) {
        detachedPoolRestores.push({ poolEntry: matched, entry, activeSel });
        continue;
      }
      const restoredCell = view.restoreParkedCell(matched.poolKey, entry.key, entry.leaf);
      if (!restoredCell) {
        matched.pane.controller?.dispose("retired");
        continue;
      }
      const pane = matched.pane;
      pane.leaf = entry.leaf;
      pane.activeSession = activeSel;
      pane.cell.setActiveSession(activeSel);
      this.panes.set(entry.key, pane);
      restoredPooledPanes.push({ pane, parkedAt: matched.lastUsedAt });
    }

    // Strictly enforce visible + connecting + parked <= PANE_CAP before
    // view.update() mounts any newly added panes.
    this.enforceTombstoneCap(verdict.value.length);

    this.workingTree = tree;
    this.stacks = nextStacks;
    this.persistStacks();
    this.persistScratchIfActive(tree);
    this.updateViewPreservingScroll(tree);
    for (const { poolEntry, entry, activeSel } of detachedPoolRestores) {
      const cell = view.cell(entry.key);
      const controller = poolEntry.pane.controller;
      if (!cell || !controller || controller.state().disposed) {
        controller?.dispose("retired");
        continue;
      }
      cell.setActiveSession(activeSel);
      const pane: PaneRuntime = {
        cell,
        leaf: entry.leaf,
        activeSession: activeSel,
        controller,
        identity: poolEntry.pane.identity,
        committedIncarnation: poolEntry.pane.committedIncarnation,
        columns: poolEntry.pane.columns,
        rows: poolEntry.pane.rows,
        live: poolEntry.pane.live,
        controlMode: poolEntry.pane.controlMode,
        adoptAttempts: 0,
        lastClose: poolEntry.pane.lastClose,
        transportGeneration: poolEntry.pane.transportGeneration,
        projectionDetail: poolEntry.pane.projectionDetail,
      };
      this.panes.set(entry.key, pane);
      controller.reparentTo(cell.mount, true);
      controller.setHostPolicy(this.paneHostPolicy(pane), cachedSnapshot?.generation);
      cell.setRetainedSurface(this.hasRetainedSurface(pane));
      restoredPooledPanes.push({ pane, parkedAt: poolEntry.lastUsedAt });
    }
    let treeBatchReadAfter: number | undefined;
    const sharedTreeBatchReadAfter = (): number => (treeBatchReadAfter ??= nextInventoryReadOrder());
    for (const { pane, parkedAt } of restoredPooledPanes) {
      pane.controller?.setFontScopeContext(this.currentFontScopeContext());
      try {
        this.resumePooledPane(pane, parkedAt, sharedTreeBatchReadAfter);
      } catch {
        pane.cell.setState(Object.freeze({ kind: "failed", reason: "attach_failed" }));
      }
    }
    this.syncPresentedFromZoom();
    const addedTargets: Array<{ entry: LeafEntry; pane: PaneRuntime }> = [];
    const navGen = this.navigationGeneration;
    for (const entry of verdict.value) {
      const existing = this.panes.get(entry.key);
      const activeSel = slotActiveSelector(this.stacks, entry.key) ?? entry.leaf.session;
      if (existing) {
        this.syncPaneAnchorLeaf(existing, entry.leaf);
        if (!sameSession(existing.activeSession, activeSel)) {
          this.parkPaneControllerIntoTabPool(existing, false);
          this.mountOrAttachSessionInSlot(existing, activeSel, false);
        }
        continue;
      }
      const cell = view.cell(entry.key);
      if (!cell) continue;
      cell.setActiveSession(activeSel);
      const pane: PaneRuntime = { cell, leaf: entry.leaf, activeSession: activeSel, columns: 0, rows: 0, live: false, adoptAttempts: 0, transportGeneration: 0 };
      this.panes.set(entry.key, pane);
      if (currentSleepingKeys.has(entry.key)) {
        this.hydrateSleepingPane(pane, this.inventory.latest(), navGen, false);
      } else {
        cell.setState(Object.freeze({ kind: "resolving" }));
        addedTargets.push({ entry, pane });
      }
    }
    if (!parkRemoved) {
      pruneSleepingLeaves(this.currentSleepScope(), new Set(verdict.value.map((entry) => entry.key)), this.win);
    }
    if (addedTargets.length > 0) {
      void this.attachAddedEntries(addedTargets, navGen);
    }
    if (!this.designated || !this.panes.has(this.designated)) {
      this.designated = verdict.value[0]?.key;
    }
    if (focusedPane && active instanceof HTMLElement && focusedPane.cell.element.contains(active)) {
      active.focus({ preventScroll: true });
      if (selection && ranges.length > 0) {
        selection.removeAllRanges();
        for (const saved of ranges) {
          if (!saved.startContainer.isConnected || !saved.endContainer.isConnected) continue;
          const range = this.win.document.createRange();
          range.setStart(saved.startContainer, saved.startOffset);
          range.setEnd(saved.endContainer, saved.endOffset);
          selection.addRange(range);
        }
      }
    }
    this.renderAllSlotTabs();
    this.applyFocusMarks();
    this.renderPanePicker();
    return true;
  }

  private async attachAddedEntries(targets: readonly Readonly<{ entry: LeafEntry; pane: PaneRuntime }>[], navGen: number): Promise<void> {
    if (targets.length === 0 || this.torndown || navGen !== this.navigationGeneration) return;
    const targetTokens = targets.map(({ entry, pane }) => ({ entry, pane, mountToken: pane.mountToken }));
    const cached = this.inventory.latest();
    const canReuseCached = cached !== undefined
      && this.inventory.isCurrentFreshForHandles()
      && targetTokens.every(({ pane }) => {
        const resolved = resolveLeaf(cached, pane.activeSession);
        if (resolved.kind !== "resolved") return false;
        return !this.inventory.isHandleConsumed(resolved.session.handles.control);
      });
    let snapshot: InventorySnapshot | undefined = canReuseCached ? cached : undefined;
    if (!snapshot) {
      try {
        snapshot = await this.inventory.snapshot(undefined, cached?.generation ?? -1);
      } catch {
        // Never fall back to a cached snapshot whose handles were already spent
        // or expired — replaying spent handles causes deterministic 410 errors.
        snapshot = undefined;
      }
    }
    const stillCurrent = targetTokens.filter(({ pane, mountToken }) => pane.mountToken === mountToken);
    if (!snapshot || this.torndown || navGen !== this.navigationGeneration) {
      if (!snapshot && !this.torndown && navGen === this.navigationGeneration) {
        for (const { pane } of stillCurrent) {
          if (this.paneIsActive(pane, navGen) && !pane.controller) {
            pane.cell.setState(Object.freeze({ kind: "failed", reason: "session_list_unavailable" }));
          }
        }
        this.renderPanePicker();
      }
      return;
    }
    if (stillCurrent.length === 0) return;
    await this.attachTargetsBounded(stillCurrent, snapshot, navGen, true);
  }

  parkedCount(): number { return this.parkedPanes.size; }

  panesSnapshot(): readonly Readonly<{ key: string; state: PaneState; generation: number; identity?: ResolvedPaneIdentity; counters?: UnifiedPaneControllerState }>[] {
    return [...this.panes.values()].map((pane) => Object.freeze({
      key: pane.cell.key, state: pane.cell.state(), generation: pane.transportGeneration,
      ...(pane.identity ? { identity: pane.identity } : {}),
      ...(pane.controller ? { counters: pane.controller.state() } : {}),
    }));
  }

  designatedKey(): string | undefined { return this.designated; }
  zoomedKey(): string | undefined { return this.view?.zoomedKey(); }
  inventoryRequestCount(): number { return this.inventory.requestCount(); }
  posture(): WorkspacePosture { return "desktop"; }

  private suspend(): void {
    if (this.torndown) return;
    this.clearResumeTimers();
    this.clearRecoverTimers();
    this.cancelAllSleepPreviews();
    const interruptedWaking = new Set(this.wakingKeys);
    this.wakingKeys.clear();
    this.unsubscribePreviewCache?.();
    this.unsubscribePreviewCache = undefined;
    const now = Date.now();
    this.suspendedAt = now;
    this.lastSuspendedAt = now;
    this.flushParkedPanes();
    let normalizedSleeping = false;
    for (const pane of this.panes.values()) {
      const state = pane.cell.state();
      const wasInterruptedWake = interruptedWaking.has(pane.cell.key) || pane.wakeToken !== undefined;
      pane.wakeToken = undefined;
      if (wasInterruptedWake && pane.controller && !pane.live) {
        const prevController = pane.controller;
        pane.controller = undefined;
        pane.live = false;
        pane.identity = undefined;
        pane.committedIncarnation = undefined;
        pane.projectionDetail = undefined;
        pane.cell.setRetainedSurface(false);
        pane.cell.mount.replaceChildren();
        prevController.dispose("page_hidden");
      }
      if (wasInterruptedWake || (state.kind === "sleeping" && (state.loading === true || state.waking === true))) {
        const frame = this.existingSleepFrame(pane) ?? pane.cell.retainedSleepFrame();
        pane.wakeExpectedIncarnation = undefined;
        pane.initialClaimIntent = undefined;
        pane.cell.setState(Object.freeze({
          kind: "sleeping",
          ...(frame ? { frame } : {}),
          loading: false,
        }));
        pane.cell.setRetainedSleepSurface(false);
        normalizedSleeping = true;
      } else {
        pane.controller?.suspend();
      }
    }
    this.quickShellDrawer?.suspend();
    if (normalizedSleeping) this.renderPanePicker();
  }

  private resume(): void {
    if (this.torndown) return;
    this.clearResumeTimers();
    this.ensurePreviewCacheSubscription();
    const parkedAt = this.suspendedAt;
    this.suspendedAt = undefined;
    const skipSourceRemint = parkedAt !== undefined && Date.now() - parkedAt >= this.inventory.sourceBindingSkipAfterMs();
    const cached = this.inventory.latest();
    const minInventoryGeneration = cached?.generation;
    let batchReadAfter: number | undefined;
    const suspendedPanes = [...this.panes.values()].filter((pane) => pane.controller && pane.controller.isSuspended());
    suspendedPanes.sort((a, b) => {
      const aDes = a.cell.key === this.designated ? 0 : 1;
      const bDes = b.cell.key === this.designated ? 0 : 1;
      return aDes - bDes;
    });
    const navGen = this.navigationGeneration;
    let resumedAny = false;
    suspendedPanes.forEach((pane, idx) => {
      resumedAny = true;
      const retained = this.hasRetainedSurface(pane);
      pane.cell.setRetainedSurface(retained);
      pane.cell.setState(Object.freeze({ kind: "connecting" as const, ...(pane.projectionDetail ? { detail: pane.projectionDetail } : {}) }));
      batchReadAfter ??= nextInventoryReadOrder();
      const readAfter = batchReadAfter;
      const doResume = () => {
        if (!this.paneIsActive(pane, navGen) || !pane.controller || !pane.controller.isSuspended()) return;
        pane.controller.resume({
          quiet: retained,
          skipSourceRemint,
          minInventoryReadOrder: readAfter,
          ...(minInventoryGeneration !== undefined ? { minInventoryGeneration } : {}),
        });
      };
      if (idx === 0) {
        doResume();
      } else {
        const wave = Math.floor((idx - 1) / RESUME_WAVE_SIZE) + 1;
        const delayMs = wave * RESUME_WAVE_BASE_MS + Math.floor(Math.random() * RESUME_WAVE_JITTER_MS);
        const timerId = this.win.setTimeout(() => {
          this.resumeTimers.delete(timerId);
          doResume();
        }, delayMs);
        this.resumeTimers.add(timerId);
      }
    });
    const now = Date.now();
    let updatedSleeping = false;
    for (const pane of this.panes.values()) {
      if (pane.controller || !this.isKeySleeping(pane.cell.key)) continue;
      const state = pane.cell.state();
      if (state.kind !== "sleeping") continue;
      const frame = this.existingSleepFrame(pane) ?? pane.cell.retainedSleepFrame();
      if (state.loading === true || state.waking === true) {
        pane.wakeExpectedIncarnation = undefined;
        pane.initialClaimIntent = undefined;
        pane.cell.setState(Object.freeze({
          kind: "sleeping",
          ...(frame ? { frame } : {}),
          loading: false,
        }));
        pane.cell.setRetainedSleepSurface(false);
        updatedSleeping = true;
      }
      const lastAt = this.sleepPreviewFetchedAt.get(pane.cell.key) ?? 0;
      const needsHydrate = !frame || (lastAt > 0 && now - lastAt >= SLEEP_PREVIEW_STALE_MS);
      if (needsHydrate) {
        this.hydrateSleepingPane(pane, cached, navGen, false, false);
        updatedSleeping = true;
      }
    }
    this.quickShellDrawer?.resume(skipSourceRemint);
    if (resumedAny || updatedSleeping) this.renderPanePicker();
  }

  private syncQuickShellTargets(inventory: DashboardInventory): void {
    const targets = extractEphemeralTargetsFromInventory(inventory);
    this.quickShellTargets = targets;
    const wasHidden = this.quickShellButton?.hidden ?? true;
    if (this.quickShellButton) {
      this.quickShellButton.hidden = targets.length === 0;
    }
    this.quickShellDrawer?.setTargets(this.quickShellTargets);
    if (targets.length > 0 && wasHidden) {
      this.updateWorkspaceStripOverflow();
    }
    if (targets.length > 0 && !this.quickShellProbed) {
      this.quickShellProbed = true;
      void this.ensureQuickShellDrawer()?.refreshDiscovery();
    }
  }

  private currentQuickShellScope(): string | undefined {
    if (this.record) return `ws:${this.record.workspaceId}`;
    if (this.scratchId) return `scratch:${this.scratchId}`;
    return undefined;
  }

  private resolveQuickShellScopeLabel(scope: string): string | undefined {
    if (scope === "standalone") return "Standalone terminal";
    if (scope.startsWith("scratch:")) return "Scratch workspace";
    if (scope.startsWith("ws:")) {
      const id = scope.slice(3);
      if (this.record?.workspaceId === id) return this.record.name;
      const found = this.workspacesList.find((w) => w.workspaceId === id);
      if (found) return found.name;
      return "Other workspace";
    }
    return undefined;
  }

  private ensureQuickShellDrawer(): QuickShellDrawer | undefined {
    if (this.torndown || this.quickShellTargets.length === 0) return undefined;
    if (!this.quickShellDrawer) {
      const drawer = new QuickShellDrawer({
        styleNonce: this.options.styleNonce,
        win: this.win,
        preferences: this.preferences,
        snippets: this.snippets,
        ...(this.currentQuickShellScope() ? { workspaceScope: this.currentQuickShellScope() } : {}),
        resolveWorkspaceScopeLabel: (scope) => this.resolveQuickShellScopeLabel(scope),
        getPromotionContext: () => {
          const scope = this.currentQuickShellScope();
          const targetPane = this.designated ? this.panes.get(this.designated) : this.panes.values().next().value;
          return Object.freeze({
            ...(scope ? { workspaceScope: scope } : {}),
            workspaceLabel: this.workspaceName,
            ...(targetPane ? { targetPaneKey: targetPane.cell.key } : {}),
            ...(targetPane?.identity?.incarnationKey ? { targetIncarnation: targetPane.identity.incarnationKey } : {}),
            navigationGen: this.navigationGeneration,
          });
        },
        getKeepContext: () => this.keepContext(),
        refreshKeepContext: () => this.refreshWorkspaceList(),
        getPromotedFontContext: (destination) => (
          destination.kind === "here" ? this.currentFontScopeContext()
            : destination.kind === "workspace" ? workspaceFontContext(destination.workspaceId)
              : undefined
        ),
        speechToText: this.speechToText,
        ...(this.filePreviewUrl ? { filePreviewUrl: this.filePreviewUrl } : {}),
        ...(this.fileBrowserRealms.length > 0 ? { fileBrowserRealms: this.fileBrowserRealms } : {}),
        ...(this.noteRealms.length > 0 ? { noteRealms: this.noteRealms } : {}),
        ...(this.notesRoot ? { notesRoot: this.notesRoot } : {}),
        topAnchor: () => this.root.querySelector<HTMLElement>(".ws-workspace-header"),
        getSourceContext: () => {
          const activePane = this.designated ? this.panes.get(this.designated) : undefined;
          const liveSel = activePane ? this.paneLiveSelector(activePane) : undefined;
          const realm = liveSel?.realm;
          const server = liveSel?.server;
          const sourceBinding = activePane?.controller?.currentSourceBinding();
          let panePath: string | undefined;
          let panePathLossy: boolean | undefined;
          if (activePane) {
            const snap = this.inventory.latest();
            const scope = this.resolvedPaneScope(activePane, snap);
            if (snap && scope) {
              outer: for (const r of snap.inventory.realms) {
                for (const srv of r.servers) {
                  for (const sess of srv.sessions) {
                    if (sess.draftScope === scope) {
                      panePath = sess.panePath;
                      panePathLossy = sess.panePathLossy;
                      break outer;
                    }
                  }
                }
              }
            }
          }
          return Object.freeze({
            ...(realm ? { realm } : {}),
            ...(server ? { server } : {}),
            ...(sourceBinding ? { sourceBinding } : {}),
            ...(panePath ? { panePath } : {}),
            ...(panePathLossy ? { panePathLossy: true } : {}),
          });
        },
        resolveOpenDock: (homeDock) => {
          if (homeDock !== "left" && homeDock !== "right") return homeDock;
          const vw = this.win.innerWidth || 0;
          const coarse = this.win.matchMedia?.("(pointer: coarse)").matches === true;
          if (coarse || vw <= 719 || this.quickShellDrawer?.isPhone) return homeDock;
          const est = estimatePanelWidthPx(this.quickShellDrawer?.rightPct ?? 52, 420, 0.85, vw);
          return this.placeSidePanelOnOpen("quick-shell", homeDock, est) ?? homeDock;
        },
        onDockChange: (dock, explicitByUser) => {
          if (explicitByUser && this.quickShellDrawer?.isOpen && !this.quickShellDrawer.isPhone
            && (dock === "left" || dock === "right")) {
            claimSide(this.sidePanelAdapters(), "quick-shell", dock, "move");
          }
          this.syncPanelHeaderPills();
        },
        onEngaged: () => this.engageComposer("quick_shell"),
        onPresentationChange: (open, takesFocus) => {
          if (open) this.yieldHeaderMenusToDrawer(takesFocus);
          else this.insertSurface = "workspace";
          const qs = this.quickShellDrawer;
          if (open && qs && !qs.isPhone && (qs.dock === "left" || qs.dock === "right")) {
            claimSide(this.sidePanelAdapters(), "quick-shell", qs.dock, "open");
          }
          this.syncPanelHeaderPills();
        },
        onStateChange: (state) => {
          this.syncQuickShellButton(state);
          if (this.agentPreviewTarget) this.applyAgentPreviewMark();
          this.syncOpenAgentLists();
        },
        // An agent whose shell closed must not stay in the list, or keep counting
        // as waiting, until the next poll. The drawer knows already; reloading it
        // here would take tabs away while they are being used.
        onShellsChanged: () => {
          this.inventory.invalidate();
          void this.refreshPresentation(undefined, true);
        },
        onRestoreWorkspaceFocus: () => {
          if (this.torndown || !this.designated) return;
          const coarse = this.win.matchMedia?.("(pointer: coarse)").matches === true;
          const pane = this.panes.get(this.designated);
          if (pane) this.focusPane(this.designated, !coarse && Boolean(pane.live));
        },
        onPromoted: (event) => { void this.handleQuickShellPromoted(event); },
        onOpenLineage: (handle) => {
          this.ensureDashboardOverlay()?.open({ section: "agents", agent: handle, view: "lineage" });
        },
        onOpenAgentSettings: () => this.openAgentSettings(),
        onToast: (message, long) => this.showQuickShellToast(message, long),
        ...(this.canOpenLocalLinks() ? {
          beginFileActivation: () => this.beginLocalActivation(),
          onOpenFile: (target: FileLinkTarget, anchor?: FileOpenAnchor) => {
            const activePane = this.designated ? this.panes.get(this.designated) : this.panes.values().next().value;
            return this.openFileInDrawer(activePane, target, anchor, this.quickShellHorizontalRect());
          },
        } : {}),
        ...(this.fileBrowserRealms.length > 0 ? {
          onBrowseFiles: (realm: string, startPath?: string) => {
            const fd = this.ensureFileDrawer();
            if (!fd || !this.fileBrowserRealms.includes(realm)) return false;
            const est = estimatePanelWidthPx(fd.widthPct, 320, 0.85, this.win.innerWidth || 0);
            const preferredSide = !fd.isOpen
              ? this.placeSidePanelOnOpen("files", fd.homeSide, est, { sourceRect: this.quickShellHorizontalRect() })
              : undefined;
            fd.open({ realm, ...(startPath ? { path: startPath } : {}) }, {
              focus: true,
              ...(preferredSide ? { preferredSide } : {}),
            });
            return true;
          },
        } : {}),
      });
      drawer.setTargets(this.quickShellTargets);
      this.quickShellDrawer = drawer;
    }
    return this.quickShellDrawer;
  }

  private readonly listedQuickShell = (draftScope: string) => this.quickShellDrawer?.listedShell(draftScope);

  private quickShellAgents(): readonly EphemeralAgent[] {
    if (this.quickShellTargets.length === 0) return [];
    return withListedScopes(inventoryEphemeralAgents(this.inventory.latest()?.inventory), this.listedQuickShell);
  }

  // Opens a quick shell where it belongs. One that belongs to another saved
  // workspace takes the operator there. Any other shell moves here, which its
  // row said and the drawer reports.
  private async openQuickShell(draftScope: string, openKeep: boolean, beforeFocus?: () => void, confirmedMove = false): Promise<boolean> {
    const drawer = this.ensureQuickShellDrawer();
    if (!drawer) return false;
    const agent = this.quickShellAgents().find((candidate) => candidate.draftScope === draftScope);
    // Always verify server-side scope for any shell not already attached in
    // this drawer so a shell moved on another device is never pulled back.
    const stays = drawer.watchFocus();
    const known = drawer.hasLocalEntry(draftScope) ? agent : await drawer.findShell(draftScope);
    if (this.torndown) return false;
    const homeId = workspaceIdOfScope(known?.workspaceScope);
    const home = homeId !== this.record?.workspaceId
      ? this.workspacesList.find((record) => record.workspaceId === homeId)
      : undefined;
    // Going about in the dashboard, which is open until now, or on to another workspace is not leaving.
    const left = !home && !(beforeFocus && this.dashboardOverlay?.isOpen) && !stays();
    if (home) {
      beforeFocus?.();
      // The switch takes effect before its first await; its panes attach later.
      void this.switchToWorkspace(home);
      if (this.record?.workspaceId !== home.workspaceId) return false;
    }
    this.agentTracker.markViewed(agent?.agent.handle ?? draftScope);
    const movesFrom = confirmedMove && agent && !agent.scopeUnknown && agent.workspaceScope ? agent.workspaceScope : undefined;
    return drawer.focusShellByDraftScope(draftScope, {
      openKeep,
      ...(left ? { takesFocus: false } : {}),
      ...(movesFrom ? { movesFrom } : {}),
      ...(beforeFocus ? { beforeFocus } : {}),
    });
  }

  private openAgentSettings(): void {
    this.ensureDashboardOverlay()?.open({ section: "settings", panel: "agent-commands" });
  }

  private syncQuickShellButton(state: QuickShellStateChange): void {
    const btn = this.quickShellButton;
    if (!btn) return;
    btn.setAttribute("aria-pressed", String(state.open));
    if (state.live) btn.dataset.wsQuickShellLive = "true";
    else delete btn.dataset.wsQuickShellLive;
    if (this.quickShellDot) this.quickShellDot.hidden = !state.live;
    if (this.quickShellCount) {
      this.quickShellCount.hidden = state.liveCount <= 1;
      this.quickShellCount.textContent = state.liveCount > 1 ? String(state.liveCount) : "";
    }
    const plural = state.liveCount > 1 ? `${state.liveCount} quick shells` : "quick shell";
    if (state.open) {
      btn.setAttribute("aria-label", `Minimize ${plural}`);
      btn.title = `Minimize ${plural} (keeps running — Alt+Shift+F6, then T)`;
    } else if (state.minimized) {
      btn.setAttribute("aria-label", `Restore minimized ${plural}`);
      btn.title = `${state.liveCount > 1 ? `${state.liveCount} quick shells` : "Quick shell"} running (minimized) — click to restore (Alt+Shift+F6, then T)`;
    } else {
      btn.setAttribute("aria-label", "Open quick shell");
      btn.title = "Open ephemeral quick shell (Alt+Shift+F6, then T)";
    }
  }

  private async toggleQuickShell(): Promise<void> {
    const drawer = this.ensureQuickShellDrawer();
    if (!drawer) return;
    this.agentsMenu?.close(false);
    await drawer.toggle();
  }

  private async toggleQuickShellFromShortcut(): Promise<void> {
    const drawer = this.ensureQuickShellDrawer();
    const wasFocused = this.quickShellFocusedBeforeChord;
    this.quickShellFocusedBeforeChord = false;
    if (!drawer) return;
    await drawer.toggleFromShortcut(wasFocused);
  }

  private showQuickShellToast(message: string, long = false): void {
    if (this.quickShellDrawer?.showNoticeToast(message, long)) {
      return;
    }
    const shownKey = this.view?.zoomedKey() ?? this.designated;
    const shownPane = shownKey ? this.panes.get(shownKey) : undefined;
    if (shownPane?.controller && !shownPane.controller.state().disposed) {
      shownPane.controller.showNoticeToast(message, long);
      return;
    }
    this.setHeaderNotice(message);
    this.win.setTimeout(() => {
      if (!this.torndown && this.headerNotice?.textContent === message) {
        this.setHeaderNotice("");
      }
    }, long ? LONG_TOAST_MS : TOAST_MS);
  }

  private liveTree(): WorkspaceNode | undefined {
    if (!this.view) return undefined;
    return (this.editing && this.draft) ? this.draft : (this.workingTree ?? this.view.tree());
  }

  /** Why the open workspace cannot take a pane. A save under way is no reason: the next one follows it. */
  private keepHereBlock(): KeepBlock | undefined {
    if (this.saving) return "busy";
    if (totalWorkspaceMemberCount(this.stacks) >= WORKSPACE_STACK_MEMBER_CAP) return "stack_full";
    const block = this.record ? workspaceSaveBlock(this.win, this.record.workspaceId) : undefined;
    return block === "saving" ? undefined : block;
  }

  /** Edits of this page that would be lost if another save gave the workspace a new revision. */
  private keepBlock(workspaceId: string): KeepBlock | undefined {
    const saving = workspaceSaveBlock(this.win, workspaceId);
    if (saving) return saving;
    const cached = this.workspaceViewStates.get(workspaceId);
    const record = this.workspacesList.find((item) => item.workspaceId === workspaceId);
    if (cached && record && cached.revision === record.revision && !treesEqualIgnoringWeights(cached.workingTree, record.tree)) {
      return "unsaved";
    }
    if (record) {
      const stored = readStoredWorkspaceStacks({ kind: "saved", id: workspaceId }, this.win);
      if (storedWorkspaceTotalMembers(record.tree, stored) >= WORKSPACE_STACK_MEMBER_CAP) {
        return "stack_full";
      }
    }
    return undefined;
  }

  private keepContext(): KeepContext {
    const tree = this.liveTree();
    const hereBlock = this.keepHereBlock();
    const known = this.inventory.latest()?.inventory;
    return Object.freeze({
      ...(tree ? { here: { name: this.workspaceName, panes: leafCount(tree), ...(hereBlock ? { block: hereBlock } : {}) } } : {}),
      workspaces: this.orderedWorkspaces()
        .filter((record) => record.workspaceId !== this.record?.workspaceId)
        .map((record) => {
          const block = this.keepBlock(record.workspaceId);
          return { workspaceId: record.workspaceId, name: record.name, panes: leafCount(record.tree), ...(block ? { block } : {}) };
        }),
      ...(known ? { isNameTaken: (realm: string, server: string, name: string) => sessionNameTaken(known, realm, server, name) } : {}),
    });
  }

  private keepHerePorts(event: QuickShellPromotedEvent): KeepHere {
    return {
      name: event.sourceWorkspaceLabel ?? this.workspaceName,
      isOpen: () => !this.torndown
        && (event.sourceNavigationGen === undefined || event.sourceNavigationGen === this.navigationGeneration)
        && (event.sourceWorkspaceScope === undefined || event.sourceWorkspaceScope === this.currentQuickShellScope()),
      tree: () => this.liveTree(),
      paneKey: () => {
        const source = event.sourceTargetPaneKey ? this.panes.get(event.sourceTargetPaneKey) : undefined;
        return source && (event.sourceTargetIncarnation === undefined || source.identity?.incarnationKey === event.sourceTargetIncarnation)
          ? source.cell.key
          : this.designated;
      },
      block: () => this.keepHereBlock(),
      saved: () => {
        const record = this.record;
        if (!record || !this.options.workspaceAPI) return "itself";
        return this.hasUnsavedStructuralChanges() ? "unsaved" : this.effectiveWorkspaceSnapshot(record).tree;
      },
      split: (paneKey, session, direction) => {
        const pane = this.panes.get(paneKey);
        if (!pane || !this.canSplitPaneWithSession(pane, session, direction)) return false;
        // An editor would save this device's divider sizes and unsaved edits with it.
        this.splitPaneWithSession(pane, session, direction, false);
        return true;
      },
      save: (tree) => {
        const record = this.record!;
        void refreshCSRFToken().catch(() => undefined);
        const queue = this.ensureSaveQueue(record);
        const nextSnap = Object.freeze({ ...this.effectiveWorkspaceSnapshot(record), tree });
        if (queue.state.kind === "failed") {
          queue.resumeWith(nextSnap, 0);
        } else {
          queue.set(nextSnap, 0);
        }
        this.renderPanePicker();
        return this.settledSave(queue);
      },
      keepSizes: (seam, weights) => {
        if (this.record) writeDeviceWeight(safeLocalStorage(this.win), this.record.workspaceId, seam, weights);
      },
    };
  }

  private async handleQuickShellPromoted(event: QuickShellPromotedEvent): Promise<void> {
    if (this.torndown) return;
    const here = this.keepHerePorts(event);
    const report = await finishKeep({ session: event, destination: event.destination, alias: event.alias, agent: event.agent }, {
      // The drawer reported the change first, so this is a read from after it.
      inventory: async () => (await this.inventory.snapshot(undefined, -1)).inventory,
      addHere: (session) => {
        // A pane label that is still being typed is an edit of its own, which the editor saves.
        if (here.isOpen()) {
          const draft = this.draft;
          if (this.editing) this.flushPendingAliases(false);
          if (this.draft !== draft) this.scheduleEditSave(250);
        }
        return keepHere(session, here);
      },
      ...(this.options.workspaceAPI ? { workspaces: this.options.workspaceAPI } : {}),
      workspaceBlock: (workspaceId) => this.keepBlock(workspaceId),
      onWorkspaceSaved: (record) => {
        if (this.torndown) return;
        this.upsertWorkspaceRecord(record);
        // It may have been opened while it was being saved.
        if (this.record?.workspaceId === record.workspaceId && !this.isQueueBusy(record.workspaceId)) this.adoptListedRecord(record);
        this.renderWorkspaceStrip();
        this.agentsMenu?.sync();
        if (this.switcherOpen) this.renderWorkspaceSwitcherList();
      },
      saveAlias,
      patchAgent: patchAgentSession,
      onAgentSaved: dispatchAgentPatched,
    });
    if (this.torndown) return;
    if (event.alias !== undefined) {
      this.inventory.invalidate();
      void this.refreshPresentation(undefined, true);
    }
    this.showQuickShellToast(report.message, report.long);
  }

  private buildWorkspaceComposerBridge(
    getDrawer: () => Readonly<{ isCoveringViewport(): boolean; close(): void }> | undefined,
  ): ReviewComposerBridge {
    const targetIdForPane = (paneKey: string, pane: PaneRuntime): string | undefined => {
      const incarnation = pane.identity?.incarnationKey ?? pane.committedIncarnation;
      if (!incarnation) return undefined;
      return `${paneKey}\0${incarnation}`;
    };
    return Object.freeze({
      listTargets: () => {
        const out: Array<Readonly<{ id: string; label: string; realm?: string }>> = [];
        for (const [paneKey, pane] of this.panes) {
          if (!pane.controller || pane.controller.state().disposed) continue;
          if (pane.controller.capabilityMode() !== "control") continue;
          const id = targetIdForPane(paneKey, pane);
          if (!id) continue;
          const liveSel = this.paneLiveSelector(pane);
          const realm = liveSel.realm;
          const anchorAlias = sameSession(pane.activeSession, pane.leaf.session) ? pane.leaf.aliasHint : undefined;
          const name = anchorAlias || liveSel.name || paneKey;
          const label = realm ? `${name} (${realm})` : name;
          out.push(Object.freeze({ id, label, ...(realm ? { realm } : {}) }));
        }
        return Object.freeze(out);
      },
      getDefaultTargetId: () => {
        if (this.designated) {
          const p = this.panes.get(this.designated);
          if (p?.controller && !p.controller.state().disposed && p.controller.capabilityMode() === "control") {
            return targetIdForPane(this.designated, p);
          }
        }
        return undefined;
      },
      insertIntoComposer: (
        text: string,
        targetId?: string,
        opts?: Readonly<{ beforeFocus?: () => void; placement?: "block" | "inline" }>,
      ) => {
        if (!targetId) return "unavailable";
        const sep = targetId.indexOf("\0");
        if (sep <= 0) return "unavailable";
        const paneKey = targetId.slice(0, sep);
        const expectedIncarnation = targetId.slice(sep + 1);
        const pane = this.panes.get(paneKey);
        if (!pane?.controller || pane.controller.state().disposed || pane.controller.capabilityMode() !== "control") {
          return "unavailable";
        }
        const actualIncarnation = pane.identity?.incarnationKey ?? pane.committedIncarnation;
        if (!actualIncarnation || actualIncarnation !== expectedIncarnation) {
          return "unavailable";
        }
        const drawer = getDrawer();
        const covering = drawer?.isCoveringViewport() ?? false;
        return pane.controller.stageComposerText(text, {
          focus: true,
          ...(opts?.placement ? { placement: opts.placement } : {}),
          beforeFocus: () => {
            opts?.beforeFocus?.();
            if (covering) drawer?.close();
            if (this.view?.zoomedKey() && this.view.zoomedKey() !== paneKey) {
              this.setWorkspaceZoom(paneKey);
            }
            if (this.designated !== paneKey) {
              this.designated = paneKey;
              this.applyFocusMarks();
              this.renderPanePicker();
            }
            this.keepPaneVisible(paneKey);
          },
        });
      },
    });
  }

  private canOpenLocalLinks(): boolean {
    return this.fileBrowserRealms.length > 0 || (this.noteRealms.length > 0 && Boolean(this.notesRoot));
  }

  private invalidateLocalActivation(): void {
    this.localActivationSeq += 1;
    this.lastLocalActivation = undefined;
  }

  private beginLocalActivation(): number {
    const seq = ++this.localActivationSeq;
    this.lastLocalActivation = Object.freeze({
      seq,
      ...(this.fileDrawer ? { fileToken: this.fileDrawer.beginActivation() } : {}),
      ...(this.notesDrawer ? { noteToken: this.notesDrawer.beginActivation() } : {}),
    });
    return seq;
  }

  private ensureNoteImageLightbox(): NoteImageLightbox | undefined {
    if (this.torndown || this.noteRealms.length === 0) return undefined;
    if (!this.noteImageLightbox) {
      this.noteImageLightbox = new NoteImageLightbox({
        win: this.win,
        onToast: (message) => this.showQuickShellToast(message),
      });
    }
    return this.noteImageLightbox;
  }

  private openNoteTargetFromSurface(target: NoteTargetActivation): boolean {
    if (target.kind === "noteAsset") {
      return this.ensureNoteImageLightbox()?.open({
        realm: target.realm,
        name: target.name,
        path: target.path,
      }) ?? false;
    }
    const drawer = this.ensureNotesDrawer();
    if (!drawer || !this.noteRealms.includes(target.realm)) return false;
    const est = estimatePanelWidthPx(drawer.widthPct, 320, 0.85, this.win.innerWidth || 0);
    const activePane = this.designated ? this.panes.get(this.designated) : this.panes.values().next().value;
    const preferredSide = !drawer.isOpen
      ? this.placeSidePanelOnOpen("notes", drawer.homeSide, est, activePane ? { pane: activePane } : undefined)
      : undefined;
    drawer.openNote({
      realm: target.realm,
      name: target.name,
      ...(target.line !== undefined ? { line: target.line } : {}),
      ...(target.endLine !== undefined ? { endLine: target.endLine } : {}),
    }, {
      ...(preferredSide ? { preferredSide } : {}),
      focus: true,
    });
    return true;
  }

  private ensureFileDrawer(): FilePreviewDrawer | undefined {
    if (this.torndown || this.fileBrowserRealms.length === 0) return undefined;
    if (!this.fileDrawer) {
      this.fileDrawer = new FilePreviewDrawer({
        realms: this.fileBrowserRealms,
        reviewRealms: this.reviewRealms,
        noteRealms: this.noteRealms,
        ...(this.notesRoot ? { notesRoot: this.notesRoot } : {}),
        onOpenNoteTarget: (target) => this.openNoteTargetFromSurface(target),
        win: this.win,
        topAnchor: () => this.root.querySelector<HTMLElement>(".ws-workspace-header"),
        onOpenChange: (open) => {
          this.invalidateLocalActivation();
          this.filesButton?.setAttribute("aria-pressed", String(open));
          if (open) this.yieldHeaderMenusToDrawer();
          if (open && this.fileDrawer) claimSide(this.sidePanelAdapters(), "files", this.fileDrawer.side, "open");
          this.syncPanelHeaderPills();
        },
        onSideChange: (side, explicitByUser) => {
          if (explicitByUser && this.fileDrawer?.isOpen) {
            claimSide(this.sidePanelAdapters(), "files", side, "move");
          }
        },
        composerBridge: this.buildWorkspaceComposerBridge(() => this.fileDrawer),
        insertEditors: this.insertEditors,
      });
    }
    return this.fileDrawer;
  }

  private ensureNotesDrawer(): NotesDrawer | undefined {
    if (this.torndown || this.noteRealms.length === 0) return undefined;
    if (!this.notesDrawer) {
      this.notesDrawer = new NotesDrawer({
        speechToText: this.speechToText,
        realms: this.noteRealms,
        ...(this.notesRoot ? { notesRoot: this.notesRoot } : {}),
        imageMaxBytes: this.noteImageMaxBytes,
        win: this.win,
        topAnchor: () => this.root.querySelector<HTMLElement>(".ws-workspace-header"),
        onOpenChange: (open) => {
          this.invalidateLocalActivation();
          this.notesButton?.setAttribute("aria-pressed", String(open));
          if (open) this.yieldHeaderMenusToDrawer();
          if (open && this.notesDrawer) claimSide(this.sidePanelAdapters(), "notes", this.notesDrawer.side, "open");
          this.syncPanelHeaderPills();
        },
        onSideChange: (side, explicitByUser) => {
          if (explicitByUser && this.notesDrawer?.isOpen) {
            claimSide(this.sidePanelAdapters(), "notes", side, "move");
          }
        },
        onToast: (message) => this.showQuickShellToast(message),
        onOpenNoteAsset: (asset) => this.ensureNoteImageLightbox()?.open(asset) ?? false,
        onOpenExternalFile: (target) => {
          const activePane = this.designated ? this.panes.get(this.designated) : this.panes.values().next().value;
          return this.openFileInDrawer(activePane, target, { focus: true });
        },
        composerBridge: this.buildWorkspaceComposerBridge(() => this.notesDrawer),
        insertEditors: this.insertEditors,
      });
      this.notesDrawer.setWorkspaceContextLabel(this.isScratch() ? undefined : this.workspaceName);
    }
    return this.notesDrawer;
  }

  private activePaneForSplit(): PaneRuntime | undefined {
    return (this.designated ? this.panes.get(this.designated) : undefined)
      ?? this.panes.values().next().value;
  }

  private focusedPaneRealm(): string | undefined {
    const target = this.focusedInsertTarget();
    if (target) return target.realm;
    const pane = (this.designated ? this.panes.get(this.designated) : undefined)
      ?? this.activePaneForSplit();
    return pane ? this.paneLiveSelector(pane).realm : undefined;
  }

  /** The operator went to a pane or a quick shell, so an agent reference goes to its Composer. */
  private engageComposer(surface: "workspace" | "quick_shell"): void {
    this.insertSurface = surface;
    this.insertEditors.clear();
  }

  private syncOpenAgentLists(): void {
    if (this.agentsMenu?.isOpen()) this.agentsMenu.sync();
    if (this.dashboardOverlay?.isOpen) this.dashboardOverlay.syncContext();
  }

  private insertDisabledTitle(): string | undefined {
    if (this.insertEditors.current()) return EDITOR_INSERT_DISABLED_TITLE;
    return this.insertSurface === "quick_shell" ? QUICK_SHELL_INSERT_DISABLED_TITLE : undefined;
  }

  /**
   * The note, file or Composer the operator worked in last. A quick shell or an
   * editor that takes no text gives none: what is behind it is not what they mean.
   */
  private insertDestination(): AgentInsertTarget | undefined {
    const editor = this.insertEditors.current();
    if (editor) return editor.target();
    if (this.insertSurface === "quick_shell") return this.quickShellDrawer?.activeInsertTarget();
    const bridge = this.buildWorkspaceComposerBridge(() => undefined);
    const scope = bridge.getDefaultTargetId?.();
    if (!scope || !this.designated) return undefined;
    const pane = this.panes.get(this.designated);
    if (!pane?.controller || pane.controller.state().disposed || pane.controller.capabilityMode() !== "control") {
      return undefined;
    }
    const realm = this.paneLiveSelector(pane).realm;
    if (!realm) return undefined;
    const source = pane.controller.activeSource();
    return Object.freeze({ realm, ...(source ? { source } : {}), scope });
  }

  /** Two workspaces can show the same session in the same pane, and the same note beside it. */
  private focusedInsertTarget(): AgentInsertTarget | undefined {
    return this.stampInsertTarget(this.insertDestination());
  }

  private stampInsertTarget(target: AgentInsertTarget | undefined): AgentInsertTarget | undefined {
    return this.insertEditors.stamp(target, this.currentQuickShellScope());
  }

  /**
   * Puts an agent reference into the text it was meant for. Staging its file
   * takes a while, and the operator can have gone elsewhere: then it goes nowhere.
   */
  private insertAgentRef(text: string, expectedScope: string | undefined, beforeFocus?: () => void): AgentRefInsertResult {
    const target = this.insertDestination();
    if (!target || this.stampInsertTarget(target)?.scope !== expectedScope || behindDialog(this.win.document)) return "target_changed";
    const editor = this.insertEditors.current();
    if (editor) return editor.insert(text, beforeFocus);
    const opts = { placement: "inline" as const, ...(beforeFocus ? { beforeFocus } : {}) };
    if (this.insertSurface === "quick_shell" && this.quickShellDrawer) return this.quickShellDrawer.insertIntoActiveComposer(text, target.scope, opts);
    const bridge = this.buildWorkspaceComposerBridge(() => undefined);
    return bridge.insertIntoComposer(text, bridge.getDefaultTargetId?.(), opts);
  }

  private activatePastAgentTerminal(record: AgentRegistryRecord): void {
    const session = findLiveSessionForPastRecord(record, this.allInventorySessions());
    if (!session) return;
    const currentWs = this.currentAgentGroupWorkspace();
    if (currentWs?.liveScopes.has(session.draftScope)) {
      this.focusSiblingByScope(session.draftScope);
      return;
    }
    const saved = this.orderedWorkspaces().find(
      (ws) => ws.workspaceId !== this.record?.workspaceId && leafEntries(ws.tree).some(
        (entry) =>
          entry.leaf.session.realm === session.realm
          && entry.leaf.session.server === session.server
          && entry.leaf.session.name === session.name,
      ),
    );
    if (saved) {
      void this.switchToWorkspace(saved, { focusDraftScope: session.draftScope });
      return;
    }
    if (session.unified === undefined || session.unified.state === "open" || session.unified.state === "adoptable") {
      try {
        const url = unifiedAdoptURL(this.win.location.href, session, readScrollbackRows(), "control");
        this.win.open(url, "_blank", "noopener");
      } catch { /* ignore invalid URL */ }
    }
  }

  private workspaceHasSessionInTreeOrStacks(ws: WorkspaceRecord, target: Readonly<{ realm: string; server: string; name: string }>): boolean {
    if (leafEntries(ws.tree).some(
      (entry) =>
        entry.leaf.session.realm === target.realm
        && entry.leaf.session.server === target.server
        && entry.leaf.session.name === target.name,
    )) {
      return true;
    }
    const stored = readStoredWorkspaceStacks({ kind: "saved", id: ws.workspaceId }, this.win);
    if (!stored) return false;
    return Object.values(stored).some((rec) => rec.members.some(
      (sel) => sel.realm === target.realm && sel.server === target.server && sel.name === target.name,
    ));
  }

  private workspaceNamesForSession(session: DashboardSession): readonly string[] {
    const out: string[] = [];
    for (const rec of this.workspacesList) {
      if (this.workspaceHasSessionInTreeOrStacks(rec, session)) {
        if (!out.includes(rec.name)) out.push(rec.name);
      }
    }
    return out;
  }

  private allInventorySessions(snap = this.inventory.latest()): readonly DashboardSession[] {
    if (!snap) return [];
    const out: DashboardSession[] = [];
    for (const realm of snap.inventory.realms) {
      for (const server of realm.servers) {
        for (const session of server.sessions) out.push(session);
      }
    }
    return out;
  }

  private currentAgentGroupWorkspace(): AgentGroupCurrentWorkspace | undefined {
    const liveScopes = new Set<string>();
    const leafOrder: string[] = [];
    const snap = this.inventory.latest();
    const tree = this.workingTree ?? this.view?.tree();
    if (tree) {
      for (const entry of leafEntries(tree)) {
        const pane = this.panes.get(entry.key);
        const scope = pane ? this.resolvedPaneScope(pane, snap) : undefined;
        if (scope && !liveScopes.has(scope)) {
          liveScopes.add(scope);
          leafOrder.push(scope);
        }
        if (snap) {
          for (const member of slotMembers(this.stacks, entry.key)) {
            const r = resolveLeaf(snap, member);
            if (r.kind !== "resolved") continue;
            if (!liveScopes.has(r.identity.incarnationKey)) {
              liveScopes.add(r.identity.incarnationKey);
              leafOrder.push(r.identity.incarnationKey);
            }
          }
        }
      }
    } else {
      for (const pane of this.panes.values()) {
        const scope = this.resolvedPaneScope(pane, snap);
        if (!scope) continue;
        liveScopes.add(scope);
        leafOrder.push(scope);
      }
    }
    const id = this.isScratch() ? (this.scratchId ?? "scratch") : (this.record?.workspaceId ?? this.workspaceName);
    const name = this.isScratch() ? "Scratch workspace" : (this.record?.name ?? this.workspaceName);
    return Object.freeze({
      id,
      name,
      scratch: this.isScratch(),
      liveScopes,
      leafOrder: Object.freeze(leafOrder),
    });
  }

  private onAgentPatchedListener?: (event: Event) => void;

  private paneStateForScope(scope: string): AgentPaneState | undefined {
    const snap = this.inventory.latest();
    for (const pane of this.panes.values()) {
      if (this.resolvedPaneScope(pane, snap) !== scope) continue;
      if (pane.cell.state().kind === "sleeping") {
        return this.wakingKeys.has(pane.cell.key) ? "waking" : "sleeping";
      }
      if (pane.live) return "live";
    }
    return undefined;
  }

  private setWorkspaceDocumentTitle(baseTitle: string): void {
    this.workspaceBaseTitle = baseTitle;
    this.applyWorkspaceDocumentTitle();
  }

  private applyWorkspaceDocumentTitle(): void {
    const next = formatAttentionDocumentTitle(this.workspaceBaseTitle, this.workspaceAttentionCount);
    if (this.win.document.title !== next) {
      this.win.document.title = next;
    }
  }

  private resolveSessionForPane(pane: PaneRuntime, snapshot?: InventorySnapshot): DashboardSession | undefined {
    const snap = snapshot ?? this.inventory.latest();
    if (!snap) return undefined;
    if (pane.identity) {
      const resolved = resolveLeaf(snap, pane.identity.selector);
      if (resolved.kind === "resolved" && resolved.identity.incarnationKey === pane.identity.incarnationKey) {
        return resolved.session;
      }
    }
    const resolved = resolveLeaf(snap, pane.activeSession);
    if (resolved.kind !== "resolved") return undefined;
    if (pane.sleepTarget && resolved.identity.sessionId !== pane.sleepTarget.sessionId) {
      return undefined;
    }
    return resolved.session;
  }

  private workspaceAgentAttentionCount(item: WorkspaceRecord, isCurrent: boolean, snapshot?: InventorySnapshot): number {
    const prefs = readAgentPreferences(safeLocalStorage(this.win) ?? null);
    if (!prefs.enabled) return 0;
    const snap = snapshot ?? this.inventory.latest();
    if (!snap) return 0;
    const nowMs = Date.now();
    const terminals: AgentTerminal[] = this.quickShellAgents().filter((agent) => workspaceIdOfScope(agent.workspaceScope) === item.workspaceId);
    if (isCurrent) {
      for (const pane of this.panes.values()) {
        const sess = this.resolveSessionForPane(pane, snap);
        if (sess) terminals.push(sess);
      }
      for (const stack of this.stacks.values()) {
        for (const member of stack.members) {
          const resolved = resolveLeaf(snap, member);
          if (resolved.kind === "resolved") terminals.push(resolved.session);
        }
      }
    } else {
      for (const entry of leafEntries(item.tree)) {
        const resolved = resolveLeaf(snap, entry.leaf.session);
        if (resolved.kind === "resolved") terminals.push(resolved.session);
      }
      const stored = readStoredWorkspaceStacks({ kind: "saved", id: item.workspaceId }, this.win);
      if (stored) {
        for (const rec of Object.values(stored)) {
          for (const member of rec.members) {
            const resolved = resolveLeaf(snap, member);
            if (resolved.kind === "resolved") terminals.push(resolved.session);
          }
        }
      }
    }
    return new Set(terminals
      .filter((terminal) => isAgentOccupantEnabled(terminal.agent, prefs)
        && presentAgentState(terminal.agent, nowMs, terminal.outputActivity).tone === "attention")
      .map((terminal) => terminal.draftScope)).size;
  }

  private syncSinglePaneAgentBadge(pane: PaneRuntime, snapshot?: InventorySnapshot): void {
    const prefs = readAgentPreferences(safeLocalStorage(this.win) ?? null);
    const sess = this.resolveSessionForPane(pane, snapshot);
    const badge = sess
      ? buildPaneAgentBadge(sess, prefs, this.agentTracker.isFinished(sess.agent?.handle ?? sess.draftScope))
      : undefined;
    pane.cell.setAgentBadge(badge);
    pane.controller?.setAgentBadge(badge, sess);
  }

  private markPaneViewedForAgents(pane: PaneRuntime): void {
    const sess = this.resolveSessionForPane(pane);
    const scope = sess?.draftScope ?? pane.identity?.incarnationKey;
    const handle = sess?.agent?.handle;
    const cleared = (handle ? this.agentTracker.markViewed(handle) : false)
      || (scope ? this.agentTracker.markViewed(scope) : false);
    if (cleared) {
      this.syncSinglePaneAgentBadge(pane);
      this.agentsMenu?.sync();
    }
  }

  private syncAgentAttentionAndBadges(snapshot?: InventorySnapshot): void {
    if (this.torndown) return;
    const snap = snapshot ?? this.inventory.latest();
    const prefs = readAgentPreferences(safeLocalStorage(this.win) ?? null);
    const terminals: readonly AgentTerminal[] = [...this.allInventorySessions(snap), ...this.quickShellAgents()];
    const viewedScopes = new Set<string>();
    const designatedPane = this.designated ? this.panes.get(this.designated) : undefined;
    const designatedLiveScope = designatedPane && designatedPane.cell.state().kind !== "sleeping"
      ? this.resolvedPaneScope(designatedPane, snap)
      : undefined;
    const windowFocused = isWindowFocusedForViewed(this.win.document);
    if (windowFocused && !this.dashboardOverlay?.isOpen && designatedLiveScope) {
      viewedScopes.add(designatedLiveScope);
    }
    if (windowFocused && !this.dashboardOverlay?.isOpen && this.quickShellDrawer?.shownScope) {
      viewedScopes.add(this.quickShellDrawer.shownScope);
    }
    const nowMs = Date.now();
    const obs = this.agentTracker.observe(terminals, prefs, viewedScopes, nowMs);
    this.workspaceAttentionCount = obs.attentionSessions.length;
    this.applyWorkspaceDocumentTitle();

    if (this.nextAttentionButton) {
      const jumpableWaiting = prefs.enabled
        ? obs.attentionSessions.filter((s) => !viewedScopes.has(s.draftScope))
        : [];
      const count = jumpableWaiting.length;
      const wasHidden = this.nextAttentionButton.hidden;
      this.nextAttentionButton.hidden = count === 0;
      if (count > 0) {
        const label = `${count} waiting`;
        if (this.nextAttentionButton.textContent !== label) {
          this.nextAttentionButton.textContent = label;
        }
        const tip = `Jump to next waiting agent (${count} waiting · Alt+Shift+F6, then J)`;
        this.nextAttentionButton.title = tip;
        this.nextAttentionButton.setAttribute("aria-label", tip);
      } else if (this.nextAttentionButton.textContent !== "") {
        this.nextAttentionButton.textContent = "";
      }
      if (wasHidden !== this.nextAttentionButton.hidden) {
        this.updateWorkspaceStripOverflow();
      }
    }

    for (const pane of this.panes.values()) {
      const sess = this.resolveSessionForPane(pane, snap);
      const badge = sess
        ? buildPaneAgentBadge(sess, prefs, this.agentTracker.isFinished(sess.agent?.handle ?? sess.draftScope), nowMs)
        : undefined;
      pane.cell.setAgentBadge(badge);
      pane.controller?.setAgentBadge(badge, sess);
    }
    this.renderAllSlotTabs(snap);

    maybeDispatchAgentNotifications(obs, {
      prefs,
      doc: this.win.document,
      win: this.win,
      onActivate: (sess) => this.activateAgentSessionFromNotification(sess),
    });
  }

  private activateAgentSessionFromNotification(session: AgentTerminal): void {
    if (this.torndown) return;
    this.agentTracker.markViewed(session.agent?.handle ?? session.draftScope);
    this.closeDashboardOverlay(false);
    this.agentsMenu?.close(false);
    if (isEphemeralAgent(session)) {
      void this.openQuickShell(session.draftScope, false);
      return;
    }
    if (this.focusSiblingByScope(session.draftScope)) return;
    const saved = this.orderedWorkspaces().find((ws) => this.workspaceHasSessionInTreeOrStacks(ws, session));
    if (saved) {
      void this.switchToWorkspace(saved, { focusDraftScope: session.draftScope });
      return;
    }
    this.ensureDashboardOverlay()?.open({ section: "agents", ...(session.agent?.handle ? { agent: session.agent.handle } : {}) });
  }

  /** The terminal the operator is in: the quick shell with focus, or else the active pane. */
  private attentionScope(): string | undefined {
    if (this.quickShellDrawer?.containsFocus()) return this.quickShellDrawer.shownScope;
    const pane = this.designated ? this.panes.get(this.designated) : undefined;
    return pane ? this.resolvedPaneScope(pane) : undefined;
  }

  private jumpToNextAttentionAgent(): void {
    if (this.torndown) return;
    const prefs = readAgentPreferences(safeLocalStorage(this.win) ?? null);
    if (!prefs.enabled) return;
    const ordered = orderedAttentionSessions<AgentTerminal>([...this.allInventorySessions(), ...this.quickShellAgents()], prefs);
    if (ordered.length === 0) return;
    const currentScope = this.attentionScope();
    const target = pickNextAttentionSession(ordered, currentScope, this.lastAttentionJump);
    if (!target) return;
    const jump: AttentionJump = { from: currentScope, to: target.draftScope };
    this.lastAttentionJump = jump;
    this.closeDashboardOverlay(false);
    this.agentsMenu?.close(false);
    if (isEphemeralAgent(target)) {
      void this.openQuickShell(target.draftScope, false).then(() => {
        // The shell can be in another workspace, which has an active pane of its own.
        const pane = this.designated ? this.panes.get(this.designated) : undefined;
        if (this.lastAttentionJump === jump) this.lastAttentionJump = { ...jump, from: pane ? this.resolvedPaneScope(pane) : undefined };
      });
      return;
    }
    if (this.focusSiblingByScope(target.draftScope)) {
      return;
    }
    const saved = this.orderedWorkspaces().find((ws) => this.workspaceHasSessionInTreeOrStacks(ws, target));
    if (saved) {
      void this.switchToWorkspace(saved, { focusDraftScope: target.draftScope });
      return;
    }
    if (target.unified === undefined || target.unified.state === "open" || target.unified.state === "adoptable") {
      try {
        const url = unifiedAdoptURL(this.win.location.href, target, readScrollbackRows(), "control");
        this.win.open(url, "_blank", "noopener");
        return;
      } catch { /* fall through */ }
    }
    this.ensureDashboardOverlay()?.open({ section: "agents", ...(target.agent?.handle ? { agent: target.agent.handle } : {}) });
  }

  private notifyPaneLifecycleForAgents(invalidateInventory: boolean): void {
    if (this.torndown) return;
    if (invalidateInventory) this.inventory.invalidateAgentMetadata();
    this.syncAgentAttentionAndBadges();
    this.renderWorkspaceStrip();
    this.agentsMenu?.sync();
    this.dashboardOverlay?.syncContext();
    if (invalidateInventory && this.agentsMenu?.isOpen()) {
      void this.agentsMenu.refresh(true);
    }
  }

  private async refreshInventoryForAgentsMenu(): Promise<boolean> {
    try {
      const latest = this.inventory.latest();
      const snap = await this.inventory.snapshot(undefined, latest?.generation ?? -1);
      if (!this.torndown) {
        this.syncAllPaneIdentities(snap);
        this.renderPanePicker();
        this.renderWorkspaceStrip();
      }
      return true;
    } catch {
      return false;
    }
  }

  private closeUsagePopover(): void {
    const popover = this.usagePopoverEl;
    if (!popover || !this.usageGauge?.isOpen()) return;
    try {
      if (typeof popover.hidePopover === "function" && popover.hasAttribute("popover")) {
        popover.hidePopover();
        return;
      }
    } catch { /* fall through */ }
    popover.hidden = true;
  }

  private toggleAgentsMenu(): void {
    if (this.torndown) return;
    if (!readAgentPreferences(safeLocalStorage(this.win) ?? null).enabled) {
      this.showQuickShellToast("Agents view is disabled in Dashboard Settings.");
      return;
    }
    if (this.agentsMenu) {
      this.agentsMenu.toggle();
      return;
    }
    this.openActivePaneAgentSwitcher();
  }

  private openActivePaneAgentSwitcher(): void {
    const pane = this.activePaneForSplit();
    if (!pane?.controller || pane.controller.state().disposed || !pane.controller.openAgentSwitcher()) {
      this.showQuickShellToast("Wake or focus a live pane to open Agents.");
    }
  }

  private ensureDashboardOverlay(): WorkspaceDashboardOverlay | undefined {
    if (this.torndown || !this.options.workspaceAPI) return undefined;
    if (!this.dashboardOverlay) {
      this.dashboardOverlay = new WorkspaceDashboardOverlay({
        win: this.win,
        styleNonce: this.options.styleNonce,
        headerEl: () => this.headerEl,
        inertTarget: () => this.layoutHostEl,
        workspaceAPI: this.options.workspaceAPI,
        preferences: this.preferences,
        snippets: this.snippets,
        readInventory: async (force = false) => {
          const latest = this.inventory.latest();
          if (!force && latest && this.inventory.latestAgeMs() < 55_000) {
            return latest.inventory;
          }
          const snap = await this.inventory.snapshot(undefined, force ? (latest?.generation ?? 0) : -1);
          return snap.inventory;
        },
        activeWorkspaceId: () => this.isScratch() ? undefined : this.record?.workspaceId,
        activeWorkspaceName: () => this.isScratch() ? "Scratch workspace" : (this.record?.name ?? this.workspaceName),
        activeWorkspaceSaveLabel: () => {
          if (this.headerSaveState && !this.headerSaveState.hidden) {
            const text = (this.headerSaveState.textContent ?? "").trim();
            if (text) return text;
          }
          const queue = this.record ? this.saveQueues.get(this.record.workspaceId) : undefined;
          if (queue?.isConflict()) return "Save conflict";
          if (queue?.hasPendingChanges()) return "Saving…";
          return undefined;
        },
        activeRealm: () => this.focusedPaneRealm(),
        getInsertTarget: () => this.focusedInsertTarget(),
        insertDisabledTitle: () => this.focusedInsertTarget() ? undefined : this.insertDisabledTitle(),
        activeSessionScopes: () => {
          const scopes = new Set<string>();
          const snap = this.inventory.latest();
          for (const pane of this.panes.values()) {
            const scope = this.resolvedPaneScope(pane, snap);
            if (scope) scopes.add(scope);
          }
          if (snap) {
            for (const stack of this.stacks.values()) {
              for (const member of stack.members) {
                const resolved = resolveLeaf(snap, member);
                if (resolved.kind === "resolved") scopes.add(resolved.identity.incarnationKey);
              }
            }
          }
          return scopes;
        },
        quickShellScope: () => this.currentQuickShellScope(),
        listedQuickShell: this.listedQuickShell,
        activeSessionLeafOrder: () => this.currentAgentGroupWorkspace()?.leafOrder ?? [],
        canAddSessionPane: (session: DashboardSession) => {
          const targetPane = this.activePaneForSplit();
          return targetPane ? this.canSplitPaneWithSession(targetPane, session, "row") : false;
        },
        onOpenWorkspace: (record: WorkspaceRecord) => this.switchToWorkspace(record, { fromOverlay: true }),
        onEditActiveWorkspace: () => {
          if (!this.saving && !this.isScratch() && !this.editing) this.beginEditing();
        },
        onFocusActiveSession: (session: DashboardSession, beforeFocus?: () => void) => this.focusSiblingByScope(session.draftScope, beforeFocus),
        onAddSessionPane: (session: DashboardSession) => {
          const targetPane = this.activePaneForSplit();
          if (!targetPane || !this.canSplitPaneWithSession(targetPane, session, "row")) return false;
          this.splitPaneWithSession(targetPane, session, "row");
          return true;
        },
        onInsertReference: (text: string, _session?: DashboardSession, beforeFocus?: () => void, expectedScope?: string) => (
          this.insertAgentRef(text, expectedScope, beforeFocus)
        ),
        onStageForkCommand: async (command: string, targetRealm?: string, beforeFocus?: () => void) => {
          const drawer = this.ensureQuickShellDrawer();
          if (!drawer) return "unavailable";
          const outcome = await drawer.openAndStageCommand(command, targetRealm, beforeFocus);
          if (outcome === "failed") {
            const copied = await copyTextDeviceLocal(command).catch(() => false);
            this.showQuickShellToast(
              copied
                ? "Couldn't stage fork command in Quick Shell — copied to clipboard instead."
                : "Couldn't stage fork command in Quick Shell.",
            );
          }
          return outcome;
        },
        onFocusQuickShell: async (draftScope: string, opts?: Readonly<{ openKeep?: boolean }>, beforeFocus?: () => void) => {
          return this.openQuickShell(draftScope, opts?.openKeep === true, beforeFocus);
        },
        onLaunchEphemeralAgent: async (req, beforeFocus) => {
          const drawer = this.ensureQuickShellDrawer();
          if (!drawer) return "unavailable";
          return drawer.launchEphemeralAgent(req, beforeFocus);
        },
        onWorkspacesMutated: (records: readonly WorkspaceRecord[]) => {
          if (this.torndown) return;
          this.workspacesList = [...records];
          this.renderWorkspaceStrip();
          if (this.switcherOpen) this.renderWorkspaceSwitcherList();
        },
        onStateChange: (open: boolean) => {
          this.insertEditors.moveOn();
          this.dashboardButton?.setAttribute("aria-expanded", String(open));
          if (!open) {
            this.syncAgentAttentionAndBadges();
            this.renderWorkspaceStrip();
            this.agentsMenu?.sync();
          }
        },
        onRestoreFocus: () => {
          this.dashboardButton?.focus({ preventScroll: true });
        },
      });
    }
    return this.dashboardOverlay;
  }

  private toggleDashboardOverlay(): void {
    if (this.torndown) return;
    if (this.dashboardOverlay?.isOpen) {
      this.dashboardOverlay.close("toggle");
      return;
    }
    this.setWorkspaceSwitcherOpen(false);
    this.agentsMenu?.close(false);
    const overlay = this.ensureDashboardOverlay();
    overlay?.open();
  }

  private closeDashboardOverlay(restoreFocus = false): void {
    if (this.dashboardOverlay?.isOpen) {
      this.dashboardOverlay.close("close", restoreFocus);
    }
  }

  private sidePanelAdapters(): readonly SidePanelAdapter[] {
    return [
      {
        id: "files",
        isOpen: () => Boolean(this.fileDrawer?.isOpen),
        side: () => this.fileDrawer?.isOpen ? this.fileDrawer.side : undefined,
        moveTo: (side) => this.fileDrawer?.setSide(side, false),
        dismiss: () => this.fileDrawer?.close(),
      },
      {
        id: "notes",
        isOpen: () => Boolean(this.notesDrawer?.isOpen),
        side: () => this.notesDrawer?.isOpen ? this.notesDrawer.side : undefined,
        moveTo: (side) => this.notesDrawer?.setSide(side, false),
        dismiss: () => this.notesDrawer?.close(),
      },
      {
        id: "quick-shell",
        isOpen: () => Boolean(this.quickShellDrawer?.isOpen),
        side: () => (
          this.quickShellDrawer?.isOpen
          && !this.quickShellDrawer.isPhone
          && (this.quickShellDrawer.dock === "left" || this.quickShellDrawer.dock === "right")
            ? this.quickShellDrawer.dock
            : undefined
        ),
        moveTo: (side) => this.quickShellDrawer?.setDock(side, { persist: false }),
        dismiss: () => {
          const qs = this.quickShellDrawer;
          if (qs) qs.minimize(qs.containsFocus());
        },
      },
    ];
  }

  private quickShellHorizontalRect(): HorizontalRect | undefined {
    const qs = this.quickShellDrawer;
    if (!qs?.isOpen || qs.isPhone || (qs.dock !== "left" && qs.dock !== "right")) return undefined;
    const rect = qs.element.getBoundingClientRect();
    return rect.width > 0 ? rect : undefined;
  }

  private hasCoveringPanelOpen(): boolean {
    if (this.fileDrawer?.isOpen || this.notesDrawer?.isOpen) return true;
    return Boolean(this.quickShellDrawer?.isOpen && !this.quickShellDrawer.isPhone && this.quickShellDrawer.dock !== "bottom");
  }

  private syncPanelHeaderPills(): void {
    const hadPanelPills = this.headerEl?.dataset.wsPanelPills === "true";
    this.syncPanePickerVisibility();
    const hasPanelPills = this.headerEl?.dataset.wsPanelPills === "true";
    if (hadPanelPills !== hasPanelPills) {
      this.renderWorkspaceStrip();
    }
  }

  private placeSidePanelOnOpen(
    moverId: string,
    homeSide: HorizontalSide,
    estimatedWidthPx: number,
    opts?: Readonly<{ pane?: PaneRuntime; sourceRect?: HorizontalRect; anchorClientX?: number }>,
  ): HorizontalSide | undefined {
    const vw = this.win.innerWidth || 0;
    const coarse = this.win.matchMedia?.("(pointer: coarse)").matches === true;
    if (!(vw > 0) || coarse || vw <= 719) return undefined;
    let paneRect: HorizontalRect | undefined;
    if (opts?.sourceRect && opts.sourceRect.width > 0) {
      paneRect = opts.sourceRect;
    } else if (this.view?.zoomedKey() === undefined) {
      const targetPane = opts?.pane ?? (this.designated ? this.panes.get(this.designated) : undefined);
      const rect = targetPane?.cell.element.getBoundingClientRect();
      if (rect && rect.width > 0) paneRect = rect;
    }
    const occupiedSides = new Set<HorizontalSide>();
    for (const panel of this.sidePanelAdapters()) {
      if (panel.id === moverId || !panel.isOpen()) continue;
      const side = panel.side();
      if (side) occupiedSides.add(side);
    }
    return placeOnOpen({
      ...(paneRect ? { pane: paneRect } : {}),
      panelWidthPx: estimatedWidthPx,
      viewportWidth: vw,
      occupiedSides,
      ...(opts?.anchorClientX !== undefined ? { anchorClientX: opts.anchorClientX } : {}),
      homeSide,
    });
  }

  private keepPaneVisible(key: string): void {
    if (this.torndown || this.view?.zoomedKey() !== undefined) return;
    const vw = this.win.innerWidth || 0;
    const coarse = this.win.matchMedia?.("(pointer: coarse)").matches === true;
    if (coarse || vw <= 719) return;
    const pane = this.panes.get(key);
    if (!pane) return;
    const rect = pane.cell.element.getBoundingClientRect();
    if (!(rect.width > 0)) return;
    const move = chooseAutoShift(
      this.sidePanelAdapters(),
      rect,
      vw,
      (panel) => {
        if (panel.id === "files") {
          const w = this.fileDrawer?.renderedWidthPx() ?? 0;
          return w > 0 ? w : estimatePanelWidthPx(this.fileDrawer?.widthPct ?? 50, 320, 0.85, vw);
        }
        if (panel.id === "notes") {
          const w = this.notesDrawer?.renderedWidthPx() ?? 0;
          return w > 0 ? w : estimatePanelWidthPx(this.notesDrawer?.widthPct ?? 50, 320, 0.85, vw);
        }
        const w = this.quickShellDrawer?.renderedWidthPx() ?? 0;
        return w > 0 ? w : estimatePanelWidthPx(this.quickShellDrawer?.rightPct ?? 52, 420, 0.85, vw);
      },
    );
    if (move) move.panel.moveTo(move.side);
  }

  private toggleFileDrawer(): void {
    const drawer = this.ensureFileDrawer();
    if (!drawer) return;
    this.agentsMenu?.close(false);
    const activePane = this.designated ? this.panes.get(this.designated) : undefined;
    const activeRealm = activePane ? this.paneLiveSelector(activePane).realm : undefined;
    const est = estimatePanelWidthPx(drawer.widthPct, 320, 0.85, this.win.innerWidth || 0);
    const preferredSide = !drawer.isOpen
      ? this.placeSidePanelOnOpen("files", drawer.homeSide, est, { pane: activePane })
      : undefined;
    drawer.toggle(activeRealm, preferredSide ? { preferredSide } : undefined);
  }

  private toggleNotesDrawer(): void {
    const drawer = this.ensureNotesDrawer();
    if (!drawer) return;
    this.agentsMenu?.close(false);
    const activePane = this.designated ? this.panes.get(this.designated) : undefined;
    const activeRealm = activePane ? this.paneLiveSelector(activePane).realm : undefined;
    const est = estimatePanelWidthPx(drawer.widthPct, 320, 0.85, this.win.innerWidth || 0);
    const preferredSide = !drawer.isOpen
      ? this.placeSidePanelOnOpen("notes", drawer.homeSide, est, { pane: activePane })
      : undefined;
    drawer.toggle(activeRealm, preferredSide ? { preferredSide } : undefined);
  }

  private openFileInDrawer(
    pane: PaneRuntime | undefined,
    target: FileLinkTarget,
    anchor?: FileOpenAnchor,
    sourceRect?: HorizontalRect,
  ): boolean {
    let fileToken: number | undefined;
    let noteToken: number | undefined;
    if (anchor?.activationToken !== undefined) {
      if (!this.lastLocalActivation || this.lastLocalActivation.seq !== anchor.activationToken) {
        return true;
      }
      fileToken = this.lastLocalActivation.fileToken;
      noteToken = this.lastLocalActivation.noteToken;
    }
    if (this.notesRoot) {
      const classified = classifyNotesPath(target.path, target.realm ?? "", {
        notesRoot: this.notesRoot,
        noteRealms: this.noteRealms,
      });
      if (classified.kind === "restricted") {
        this.showQuickShellToast(restrictedNotesMessage(classified.reason));
        return true;
      }
      if (classified.kind === "noteAsset") {
        const lb = this.ensureNoteImageLightbox();
        if (!lb) return false;
        lb.open({
          realm: classified.realm,
          name: classified.name,
          path: target.path,
        });
        return true;
      }
      if (classified.kind === "note") {
        const drawer = this.ensureNotesDrawer();
        if (!drawer) return false;
        const est = estimatePanelWidthPx(drawer.widthPct, 320, 0.85, this.win.innerWidth || 0);
        const preferredSide = !drawer.isOpen
          ? this.placeSidePanelOnOpen("notes", drawer.homeSide, est, {
            ...(pane ? { pane } : {}),
            ...(sourceRect ? { sourceRect } : {}),
            ...(anchor?.clientX !== undefined ? { anchorClientX: anchor.clientX } : {}),
          })
          : undefined;
        drawer.openNote({
          realm: classified.realm,
          name: classified.name,
          ...(target.line !== undefined ? { line: target.line } : {}),
          ...(target.endLine !== undefined ? { endLine: target.endLine } : {}),
        }, {
          ...(preferredSide ? { preferredSide } : {}),
          ...(noteToken !== undefined ? { activationToken: noteToken } : {}),
          focus: anchor?.focus === true,
        });
        return true;
      }
    }
    if (!target.realm || !this.fileBrowserRealms.includes(target.realm)) return false;
    const drawer = this.ensureFileDrawer();
    if (!drawer) return false;
    // Auto-dock opposite the triggering pane's horizontal half (or Quick Shell
    // when triggered from a side-docked Quick Shell) so the source stays visible.
    const est = estimatePanelWidthPx(drawer.widthPct, 320, 0.85, this.win.innerWidth || 0);
    const preferredSide = !drawer.isOpen
      ? this.placeSidePanelOnOpen("files", drawer.homeSide, est, {
        ...(pane ? { pane } : {}),
        ...(sourceRect ? { sourceRect } : {}),
        ...(anchor?.clientX !== undefined ? { anchorClientX: anchor.clientX } : {}),
      })
      : undefined;
    drawer.open({
      realm: target.realm,
      path: target.path,
      ...(target.line !== undefined ? { line: target.line } : {}),
      ...(target.endLine !== undefined ? { endLine: target.endLine } : {}),
    }, {
      ...(preferredSide ? { preferredSide } : {}),
      ...(fileToken !== undefined ? { activationToken: fileToken } : {}),
      ...(anchor?.focus ? { focus: true } : {}),
    });
    return true;
  }

  teardown(reason: string): void {
    if (this.torndown) return;
    // Before tearing down on same-document navigation (e.g. Browser Back/Forward
    // or route switch), commit valid pending edit text fields and flush active
    // save queues so in-flight and queued PUTs drain cleanly without touching
    // this destroyed page. (page_hidden already flushed with keepalive: true.)
    if (reason !== "page_hidden") {
      this.flushPendingWorkBeforeUnload();
    }
    this.torndown = true;
    this.agentPreviewTarget = undefined;
    for (const pane of this.panes.values()) {
      delete pane.cell.element.dataset.wsAgentPreview;
    }
    for (const tab of this.workspaceTabNodes.values()) {
      delete tab.dataset.wsAgentPreview;
    }
    this.switchRequestGeneration += 1;
    this.navigationGeneration += 1;
    this.clearResumeTimers();
    this.clearRecoverTimers();
    this.cancelAllSleepPreviews();
    this.wakingKeys.clear();
    this.unsubscribePreviewCache?.();
    this.unsubscribePreviewCache = undefined;
    this.unsubscribeLateFonts?.();
    this.unsubscribeLateFonts = undefined;
    if (this.panePickerFrame !== undefined) {
      this.win.cancelAnimationFrame?.(this.panePickerFrame);
      this.panePickerFrame = undefined;
    }
    this.presentationHooksInstalled = false;
    this.switcherOpen = false;
    this.pickerOverlayOpen = false;
    this.headerResizeObserver?.disconnect();
    this.headerResizeObserver = undefined;
    if (this.stripOverflowFrame !== undefined) {
      this.win.cancelAnimationFrame(this.stripOverflowFrame);
      this.stripOverflowFrame = undefined;
    }
    this.workspaceTabNodes.clear();
    this.scratchTabNode = undefined;
    this.root.removeEventListener("focusin", this.onRootFocusIn);
    this.win.removeEventListener("keydown", this.onWindowKeyDown, { capture: true });
    this.win.removeEventListener("keyup", this.onWindowKeyUp, { capture: true });
    this.win.removeEventListener("pagehide", this.onWindowPageHide);
    this.win.removeEventListener("pageshow", this.onWindowPageShow);
    this.win.removeEventListener("online", this.onWindowOnline);
    this.win.removeEventListener("focus", this.onWindowFocus);
    this.win.document.removeEventListener("pointerdown", this.onDocumentPointerDown, true);
    this.win.document.removeEventListener("keydown", this.onDocumentEscapeKeyDown, true);
    this.win.document.removeEventListener("visibilitychange", this.onVisibilityChange);
    this.clearAllTextCommitTimers();
    if (this.headerSavedFadeTimer !== undefined) {
      clearTimeout(this.headerSavedFadeTimer);
      this.headerSavedFadeTimer = undefined;
    }
    if (this.headerNoticeFadeTimer !== undefined) {
      clearTimeout(this.headerNoticeFadeTimer);
      this.headerNoticeFadeTimer = undefined;
    }
    if (reason === "page_hidden") {
      for (const queue of this.saveQueues.values()) queue.dispose();
      this.saveQueues.clear();
    } else {
      for (const [workspaceId, queue] of Array.from(this.saveQueues.entries())) {
        if (queue.isIdle()) {
          queue.dispose();
          this.saveQueues.delete(workspaceId);
        } else {
          queue.detachCallbacks(() => {
            if (this.saveQueues.get(workspaceId) === queue && queue.isIdle()) {
              queue.dispose();
              this.saveQueues.delete(workspaceId);
            }
          });
          queue.flush();
        }
      }
    }
    if (this.presentationTimer !== undefined) this.win.clearInterval(this.presentationTimer);
    this.presentationTimer = undefined;
    this.preferenceSub?.dispose();
    this.preferenceSub = undefined;
    this.stopWatchingPreferences?.();
    this.stopWatchingPreferences = undefined;
    this.disposeTap?.();
    this.disposeTap = undefined;
    if (this.usagePopoverEl && this.usagePopoverToggleHandler) {
      this.usagePopoverEl.removeEventListener("toggle", this.usagePopoverToggleHandler);
    }
    this.usagePopoverEl = undefined;
    this.usagePopoverToggleHandler = undefined;
    this.usageGauge?.dispose();
    this.usageGauge = undefined;
    if (this.onAgentPatchedListener) {
      this.win.removeEventListener(AGENT_PATCHED_EVENT, this.onAgentPatchedListener);
      this.onAgentPatchedListener = undefined;
    }
    this.agentsMenu?.dispose();
    this.agentsMenu = undefined;
    this.agentsButton = undefined;
    this.dashboardOverlay?.dispose();
    this.dashboardOverlay = undefined;
    this.dashboardButton = undefined;
    this.layoutHostEl = undefined;
    this.fileDrawer?.dispose();
    this.fileDrawer = undefined;
    this.filesButton = undefined;
    this.notesDrawer?.dispose();
    this.notesDrawer = undefined;
    this.noteImageLightbox?.dispose();
    this.noteImageLightbox = undefined;
    this.notesButton = undefined;
    this.quickShellDrawer?.dispose();
    this.quickShellDrawer = undefined;
    this.quickShellButton = undefined;
    this.quickShellDot = undefined;
    this.quickShellCount = undefined;
    this.flushParkedPanes();
    for (const pane of this.panes.values()) pane.controller?.dispose(reason);
    this.panes.clear();
    this.snippets.dispose();
  }
}

function sameLeafSet(tree: WorkspaceNode, selectors: readonly SessionSelector[]): boolean {
  const leaves = leafEntries(tree);
  if (leaves.length !== selectors.length) return false;
  return leaves.every((entry) => selectors.some((selector) => sameSession(selector, entry.leaf.session)));
}
