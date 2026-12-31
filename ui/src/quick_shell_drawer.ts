import "./quick_shell_drawer.css";
import { coordinatorFor } from "./dictation_controller";
import { boundedFetch } from "./bounded_fetch";
import { migrateQuickShellScrollback, readScrollbackRows } from "./scrollback_preferences";
import { stageSessionAttachment } from "./image_staging_client";
import type { OperatorPreferencePort } from "./operator_preferences";
import { DEFAULT_TERMINAL_FONT, measureTerminalCell } from "./terminal_typography";
import {
  QUICK_SHELL_BIRTH_SIZES,
  QUICK_SHELL_BIRTH_SIZE_LABELS,
  QUICK_SHELL_DEFAULT_BOTTOM_PCT,
  QUICK_SHELL_DEFAULT_COLS,
  QUICK_SHELL_DEFAULT_RIGHT_PCT,
  QUICK_SHELL_DEFAULT_SPLIT_PCT,
  QUICK_SHELL_DOCKS,
  QUICK_SHELL_MAX_BOTTOM_PCT,
  QUICK_SHELL_MAX_COLS,
  QUICK_SHELL_MAX_RIGHT_PCT,
  QUICK_SHELL_MAX_SPLIT_PCT,
  QUICK_SHELL_MIN_BOTTOM_PCT,
  QUICK_SHELL_MIN_COLS,
  QUICK_SHELL_MIN_RIGHT_PCT,
  QUICK_SHELL_MIN_SPLIT_PCT,
  QUICK_SHELL_PREFS_KEY,
  QUICK_SHELL_SIZE_PRESETS,
  clampQuickShellCols,
  clampQuickShellSize,
  clampQuickShellSplit,
  isQuickShellBirthSize,
  isQuickShellDock,
  isVerticalEdgeDock,
  parseQuickShellPrefs,
  readQuickShellPrefs,
  resetQuickShellLayout,
  withQuickShellSplit,
  writeQuickShellPrefs,
  type QuickShellBirthSize,
  type QuickShellDock,
  type QuickShellPrefs,
} from "./quick_shell_preferences";
export {
  QUICK_SHELL_BIRTH_SIZES,
  QUICK_SHELL_BIRTH_SIZE_LABELS,
  QUICK_SHELL_DEFAULT_BOTTOM_PCT,
  QUICK_SHELL_DEFAULT_COLS,
  QUICK_SHELL_DEFAULT_RIGHT_PCT,
  QUICK_SHELL_DEFAULT_SPLIT_PCT,
  QUICK_SHELL_DOCKS,
  QUICK_SHELL_MAX_BOTTOM_PCT,
  QUICK_SHELL_MAX_COLS,
  QUICK_SHELL_MAX_RIGHT_PCT,
  QUICK_SHELL_MAX_SPLIT_PCT,
  QUICK_SHELL_MIN_BOTTOM_PCT,
  QUICK_SHELL_MIN_COLS,
  QUICK_SHELL_MIN_RIGHT_PCT,
  QUICK_SHELL_MIN_SPLIT_PCT,
  QUICK_SHELL_PREFS_KEY,
  QUICK_SHELL_SIZE_PRESETS,
  clampQuickShellCols,
  clampQuickShellSize,
  clampQuickShellSplit,
  isQuickShellBirthSize,
  isQuickShellDock,
  isVerticalEdgeDock,
  parseQuickShellPrefs,
  readQuickShellPrefs,
  resetQuickShellLayout,
  withQuickShellSplit,
  writeQuickShellPrefs,
  type QuickShellBirthSize,
  type QuickShellDock,
  type QuickShellPrefs,
};
import type { SnippetServicePort } from "./snippet_client";
import type { FileLinkTarget, FileOpenAnchor } from "./terminal_links";
import {
  migrateTerminalFontOverride,
  pruneQuickShellFontOverrides,
  quickShellFontContext,
  saveTerminalFontOverride,
  stableSessionPreferenceKey,
  terminalFontScope,
} from "./terminal_font_preferences";
import type { ReviewComposerStageResult } from "./file_review_notes";
import { stablePostureEnvironment, workspacePosture } from "./workspace_posture";
import { fetchAgentSessionDetail } from "./agent_registry_client";
import { resolveDraftScope } from "./dashboard";
import {
  adoptEphemeralShell,
  createEphemeralShell,
  discoverEphemeralShells,
  ephemeralErrorMessage,
  ephemeralServerStatus,
  extractEphemeralTargetsFromList,
  formatEphemeralPath,
  listEphemeralShells,
  promoteEphemeralShell,
  scrapEphemeralShell,
  setEphemeralShellScope,
  syntheticInventoryForEphemeral,
  type EphemeralDiscoveryResult,
  type EphemeralListResult,
  type EphemeralShellRecord,
  type EphemeralShellSummary,
  type EphemeralTarget,
} from "./quick_shell_client";
import {
  agentProviderDescriptor,
  buildBasedOnPastAgentCommand,
  normalizeComparablePath,
  presentAgentState,
  type EphemeralLaunchProvider,
  type SessionAgentOccupant,
} from "./agent_catalog";
import {
  effectiveAgentLaunchCommand,
  ephemeralLaunchProviders,
  isAgentOccupantEnabled,
  readAgentPreferences,
  subscribeAgentPreferences,
  type AgentPreferences,
} from "./agent_preferences";
import {
  SUGGESTED_NAME_MAX,
  freeSessionName,
  isKeepSettled,
  keepAgentBase,
  keepPromotionMessage,
  promoteOrRecover,
  type KeepAgentEdit,
  type KeepContext,
  type KeepDestination,
  type KeepValues,
} from "./quick_shell_keep";
import { QuickShellKeepForm } from "./quick_shell_keep_form";
import { LONG_TOAST_MS, TOAST_MS } from "./unified_terminal_page";
import { fetchInventory, UnifiedPaneController, type InventorySnapshot } from "./unified_pane_controller";
import { PANE_DRAG_THRESHOLD_PX, dockTargetAt } from "./dock_zones";
import {
  chooseFit,
  compileLayout,
  cssLength,
  dockPane,
  flipLayout,
  holdMinimums,
  layoutFits,
  layoutShape,
  refusalOf,
  lengthPx,
  pairLayout,
  paneKeys,
  seamShare,
  withSeamShare,
  withoutPane,
  type CompiledLayout,
  type DropRefusal,
  type DrawerSize,
  type LayoutBox,
  type LayoutFit,
  type MoveDirection,
} from "./quick_shell_layout";
import {
  activeShellOf,
  alignPairSlots,
  closeSlotToNeighbour,
  createPairSlots,
  dropShellOnSlot,
  dropSlotOnSlot,
  moveShellToSlotStrip,
  moveSlotInDirection,
  orderedSlots,
  reconcileSlots,
  renameShellInSlots,
  selectShellInSlots,
  slotLayoutShape,
  slotOfShell,
  swapSlots,
  visibleShellIds,
  type QuickShellSlotRecord,
  type QuickShellSlotState,
  type SlotEditOutcome,
} from "./quick_shell_slots";
import {
  QUICK_SHELL_TAB_ORDER_KEY,
  QuickShellTabOrders,
  sortsTabsAt,
  tabGapAt,
  tabOrderComparator,
} from "./quick_shell_tab_order";
import type { AgentInsertTarget, AgentRefInsertResult } from "./agent_row";
import { DOCK_ZONES, nodeAt, type DockZone, type SplitDirection, type WorkspaceNode } from "./workspace_model";
import { chevronDownIcon, closeIcon, minimizeIcon, plusIcon, spawnIcon, splitBelowIcon, splitRightIcon } from "./workspace_icons";

export const QUICK_SHELL_HINT_KEY = "persea-quick-shell-hint-v1";
export const QUICK_SHELL_TAB_STATE_KEY = "persea-quick-shell-tab-v1";
export const QUICK_SHELL_TABS_STATE_KEY = "persea-quick-shell-tabs-v1";
export const QUICK_SHELL_SYNC_CHANNEL = "persea-quick-shell-sync-v1";

const SHORT_ENTER_PX = 250;
const SHORT_LEAVE_PX = 270;

const SPLIT_KEY_STEP_PCT = 5;

/** A drag this close to an end of the tab strip scrolls it, by so much per frame. */
const TAB_SCROLL_EDGE_PX = 24;
const TAB_SCROLL_STEP_PX = 7;

const ARROW_MOVES: Readonly<Record<string, MoveDirection>> = Object.freeze({
  ArrowLeft: "left", ArrowRight: "right", ArrowUp: "top", ArrowDown: "bottom",
});
const MOVES: ReadonlyArray<Readonly<{ toward: MoveDirection; word: string; key: string }>> = Object.freeze([
  { toward: "left", word: "left", key: "\u2190" },
  { toward: "right", word: "right", key: "\u2192" },
  { toward: "top", word: "up", key: "\u2191" },
  { toward: "bottom", word: "down", key: "\u2193" },
]);
const EDGE_WORDS: Readonly<Record<MoveDirection, string>> = Object.freeze({
  left: "Left of", right: "Right of", top: "Above", bottom: "Below",
});
const REFUSALS: Readonly<Record<DropRefusal, string>> = Object.freeze({
  full: "Four panes is the most",
  narrow: "Too narrow \u2014 widen the drawer",
  low: "Too low \u2014 make the drawer taller",
});
/** The parts of a slot bar without a button of their own. */
const SLOT_FREE_BAR = ".persea-quick-shell__slot-strip, .persea-quick-shell__slot-tablist";
const COUNT_WORDS = ["no", "one", "two", "three", "four"];

export type QuickShellStateChange = Readonly<{
  open: boolean;
  live: boolean;
  liveCount: number;
  minimized: boolean;
  busyAction: boolean;
  detachedTtlSeconds?: number;
}>;

export type QuickShellPromotionContext = Readonly<{
  workspaceScope?: string;
  workspaceLabel?: string;
  targetPaneKey?: string;
  targetIncarnation?: string;
  navigationGen?: number;
}>;

export type QuickShellPromotedEvent = Readonly<{
  realm: string;
  server: string;
  name: string;
  sessionId: string;
  draftScope: string;
  /** What the Keep form asked for besides the session. The host does it. */
  destination: KeepDestination;
  alias?: string;
  agent?: KeepAgentEdit;
  sourceWorkspaceScope?: string;
  sourceWorkspaceLabel?: string;
  sourceTargetPaneKey?: string;
  sourceTargetIncarnation?: string;
  sourceNavigationGen?: number;
}>;

export type QuickShellSourceContext = Readonly<{
  realm?: string;
  server?: string;
  sourceBinding?: string;
  panePath?: string;
  panePathLossy?: boolean;
}>;

export type EphemeralAgentLaunchOutcome = "launched" | "staged" | "unavailable" | "failed";

export type EphemeralAgentLaunchRequest = Readonly<{
  provider: EphemeralLaunchProvider;
  mode: "fresh" | "based_on_live" | "based_on_past";
  realm?: string;
  server?: string;
  sourceBinding?: string;
  sourceAliasHandle?: string;
  sourceAgent?: string;
  expectedCwd?: string;
  pastCwd?: string;
}>;

export type QuickShellDrawerOptions = Readonly<{
  styleNonce: string;
  win?: Window;
  fetch?: typeof boundedFetch;
  preferences?: OperatorPreferencePort;
  snippets?: SnippetServicePort;
  speechToText?: import("./capabilities").SpeechCapability;
  filePreviewUrl?: string;
  fileBrowserRealms?: readonly string[];
  noteRealms?: readonly string[];
  notesRoot?: string;
  phoneFullScreen?: boolean;
  workspaceScope?: string;
  parkedIdleMs?: number;
  resolveWorkspaceScopeLabel?: (scope: string) => string | undefined;
  getPromotionContext?: () => QuickShellPromotionContext | undefined;
  /** Where a kept shell can go. Without it, Keep only makes a permanent session. */
  getKeepContext?: () => KeepContext;
  /** Reads the saved workspaces again, for the Keep form that has just opened. */
  refreshKeepContext?: () => Promise<void>;
  getPromotedFontContext?: (destination: KeepDestination) => string | undefined;
  topAnchor?: () => HTMLElement | null;
  getSourceContext?: () => QuickShellSourceContext | undefined;
  onTargetsDiscovered?: (targets: readonly EphemeralTarget[]) => void;
  onStateChange?: (state: QuickShellStateChange) => void;
  /** `takesFocus` is false for a drawer that opens after the operator went elsewhere. */
  onPresentationChange?: (open: boolean, takesFocus?: boolean) => void;
  /** The operator works here now: the focus came in, or they opened or chose a shell. */
  onEngaged?: () => void;
  onDockChange?: (dock: QuickShellDock, explicitByUser: boolean) => void;
  resolveOpenDock?: (homeDock: QuickShellDock) => QuickShellDock;
  onRestoreWorkspaceFocus?: () => void;
  onPromoted?: (event: QuickShellPromotedEvent) => void;
  /**
   * The server no longer has a quick shell that it had, or has it in another
   * workspace. An inventory read that started before this call is out of date.
   */
  onShellsChanged?: () => void;
  onOpenLineage?: (handle: string) => void;
  onOpenAgentSettings?: () => void;
  onToast?: (message: string, long?: boolean) => void;
  beginFileActivation?: () => number;
  onOpenFile?: (target: FileLinkTarget, anchor?: FileOpenAnchor) => boolean;
  onBrowseFiles?: (realm: string, startPath?: string) => boolean;
}>;

type CloseWatcherLike = {
  addEventListener(type: "close", listener: () => void): void;
  removeEventListener(type: "close", listener: () => void): void;
  destroy(): void;
};
type CloseWatcherConstructor = new () => CloseWatcherLike;

/** What the shells of a workspace show together. */
type QuickShellArrangement = Readonly<{ slotState: QuickShellSlotState; arranged: boolean; solo: boolean }>;

type QuickShellSlotBar = {
  readonly slotId: string;
  readonly barEl: HTMLDivElement;
  readonly stripEl: HTMLDivElement;
  readonly tablistEl: HTMLDivElement;
  readonly tabGapEl: HTMLDivElement;
  readonly menuBtnEl: HTMLButtonElement;
  readonly overflowCountEl: HTMLSpanElement;
  readonly overflowDotEl: HTMLSpanElement;
  controlsObserver?: ResizeObserver;
  observedControls?: HTMLElement;
  lastScrolledActiveId?: string;
  scrollSyncFrame?: number;
  overflowSyncFrame?: number;
};

type QuickShellPaneDrag = {
  readonly pointerId: number;
  readonly kind: "tab" | "slot";
  /** For `tab`: dragged shell ID. For `slot`: active shell ID of the dragged slot (for ghost text). */
  readonly id: string;
  /** For `slot`: dragged slot ID. */
  readonly slotId?: string;
  readonly x: number;
  readonly y: number;
  /** What had the focus before the press, which a drag must not move. */
  readonly focused: Element | null;
  readonly listeners: AbortController;
  active: boolean;
  at: Readonly<{ x: number; y: number }>;
  /** Over the header tab strip (single-slot) or a slot's tab strip (split). */
  strip?: Readonly<{ slotId?: string; before?: string }>;
  /** Slot strip currently hovered while sorting in split view (even when `strip` is undefined because tab stays in place). */
  sortingSlotId?: string;
  /** Whether a single-slot or slot strip reorder/move target is active. */
  sorting: boolean;
  scrollFrame?: number;
  scrollStrip?: HTMLElement;
  scrollSlotId?: string;
  /** The pane below the pointer, and the arrangement that a release gives. None where it is refused. */
  target?: Readonly<{ slotId: string; zone: DockZone; shape?: string }>;
};

type QuickShellSeamDrag = Readonly<{
  pointerId: number;
  divider: HTMLDivElement;
  grabPx: number;
  shape: string;
  listeners: AbortController;
}>;

type QuickShellEntryState = "starting" | "dormant" | "connecting" | "live" | "unreachable" | "blocked";

type QuickShellAttached = {
  controller: UnifiedPaneController;
};

type QuickShellPendingAutoSend = {
  commandWord: string;
  stays: () => boolean;
  timer: ReturnType<typeof setTimeout>;
  resolve: (outcome: "launched" | "staged" | "failed") => void;
};

type QuickShellEntry = {
  id: string;
  domKey: string;
  provisional: boolean;
  targetRealm: string;
  targetServer: string;
  summary?: EphemeralShellSummary;
  state: QuickShellEntryState;
  blockedReason?: string;
  controlReady?: boolean;
  instance?: QuickShellAttached;
  pendingControlAutoSend?: QuickShellPendingAutoSend;
  paneHost: HTMLDivElement;
  paneFocusEl: HTMLSpanElement;
  tabItemEl: HTMLDivElement;
  tabBtnEl: HTMLButtonElement;
  tabIndexEl: HTMLSpanElement;
  tabAgentEl: HTMLSpanElement;
  tabLabelEl: HTMLSpanElement;
  tabLineageEl: HTMLButtonElement;
  tabScrapEl: HTMLButtonElement;
};

const TOMBSTONE_TTL_MS = 5_000;
const QUICK_SHELL_PARKED_IDLE_MS = 5 * 60 * 1_000;

export function formatDetachedTtl(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  const rounded = Math.round(seconds);
  if (rounded >= 3600 && rounded % 3600 === 0) return `${rounded / 3600}h`;
  if (rounded >= 60) return `${Math.round(rounded / 60)}m`;
  return `${rounded}s`;
}

type ServerMeta = Readonly<{
  status: string;
  maxSessions?: number;
  detachedTtlSeconds?: number;
}>;

type QuickShellSyncMessage =
  | Readonly<{ type: "changed"; senderId: string }>
  | Readonly<{ type: "promoted"; senderId: string; draftScope: string; name?: string }>;

function safeLocalStorage(win: Window): Storage | undefined {
  try { return win.localStorage; } catch { return undefined; }
}

function safeSessionStorage(win: Window): Storage | undefined {
  try { return win.sessionStorage; } catch { return undefined; }
}

const GLOBAL_SCOPE_KEY = "__global__";
const MAX_STORED_SCOPE_HINTS = 32;

function readAndMigrateActiveHints(win: Window): Map<string, string> {
  // Read legacy tab-scoped sessionStorage hint once and remove legacy keys so
  // server discovery is the sole truth for which shells exist.
  const hints = new Map<string, string>();
  let legacyActive: string | undefined;
  const sess = safeSessionStorage(win);
  if (sess) {
    try {
      const rawMulti = sess.getItem(QUICK_SHELL_TABS_STATE_KEY);
      if (rawMulti) {
        const parsed = JSON.parse(rawMulti) as Record<string, unknown>;
        if (typeof parsed?.activeDraftScope === "string" && parsed.activeDraftScope) {
          legacyActive = parsed.activeDraftScope;
        }
      } else {
        const rawLegacy = sess.getItem(QUICK_SHELL_TAB_STATE_KEY);
        if (rawLegacy) {
          const parsed = JSON.parse(rawLegacy) as Record<string, unknown>;
          if (typeof parsed?.draftScope === "string" && parsed.draftScope) {
            legacyActive = parsed.draftScope;
          }
        }
      }
      sess.removeItem(QUICK_SHELL_TABS_STATE_KEY);
      sess.removeItem(QUICK_SHELL_TAB_STATE_KEY);
    } catch { /* ignore degraded storage */ }
  }
  const local = safeLocalStorage(win);
  if (local) {
    try {
      const rawHint = local.getItem(QUICK_SHELL_HINT_KEY);
      if (rawHint) {
        const parsed = JSON.parse(rawHint) as Record<string, unknown>;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const byScope = parsed.byScope;
          if (byScope && typeof byScope === "object" && !Array.isArray(byScope)) {
            for (const [scope, draft] of Object.entries(byScope as Record<string, unknown>)) {
              if (scope && typeof draft === "string" && draft) {
                hints.set(scope, draft);
              }
            }
          }
          if (typeof parsed.activeDraftScope === "string" && parsed.activeDraftScope && !hints.has(GLOBAL_SCOPE_KEY)) {
            hints.set(GLOBAL_SCOPE_KEY, parsed.activeDraftScope);
          }
        }
      }
    } catch { /* ignore */ }
  }
  if (legacyActive && !hints.has(GLOBAL_SCOPE_KEY)) {
    hints.set(GLOBAL_SCOPE_KEY, legacyActive);
  }
  return hints;
}

function writeActiveHints(win: Window, hints: ReadonlyMap<string, string>): void {
  const local = safeLocalStorage(win);
  if (!local) return;
  try {
    if (hints.size === 0) {
      local.removeItem(QUICK_SHELL_HINT_KEY);
      return;
    }
    const trimmed = Array.from(hints.entries()).slice(-MAX_STORED_SCOPE_HINTS);
    const byScope: Record<string, string> = {};
    for (const [k, v] of trimmed) byScope[k] = v;
    local.setItem(QUICK_SHELL_HINT_KEY, JSON.stringify({ byScope }));
  } catch { /* degraded storage stays in memory */ }
}

function createDockIcon(doc: Document, dock: QuickShellDock): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = doc.createElementNS(ns, "svg");
  svg.setAttribute("class", "persea-tool__icon");
  svg.setAttribute("viewBox", "0 0 14 14");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");

  const frame = doc.createElementNS(ns, "rect");
  frame.setAttribute("x", "1.25");
  frame.setAttribute("y", "1.25");
  frame.setAttribute("width", "11.5");
  frame.setAttribute("height", "11.5");
  frame.setAttribute("rx", "1.5");
  frame.setAttribute("fill", "none");
  frame.setAttribute("stroke", "currentColor");
  frame.setAttribute("stroke-width", "1.2");

  const band = doc.createElementNS(ns, "rect");
  band.setAttribute("fill", "currentColor");
  switch (dock) {
    case "left":
      band.setAttribute("x", "2.2");
      band.setAttribute("y", "2.2");
      band.setAttribute("width", "4");
      band.setAttribute("height", "9.6");
      band.setAttribute("rx", "0.7");
      break;
    case "right":
      band.setAttribute("x", "7.8");
      band.setAttribute("y", "2.2");
      band.setAttribute("width", "4");
      band.setAttribute("height", "9.6");
      band.setAttribute("rx", "0.7");
      break;
    case "top":
      band.setAttribute("x", "2.2");
      band.setAttribute("y", "2.2");
      band.setAttribute("width", "9.6");
      band.setAttribute("height", "4");
      band.setAttribute("rx", "0.7");
      break;
    case "bottom":
      band.setAttribute("x", "2.2");
      band.setAttribute("y", "7.8");
      band.setAttribute("width", "9.6");
      band.setAttribute("height", "4");
      band.setAttribute("rx", "0.7");
      break;
  }
  svg.append(frame, band);
  return svg;
}

function dockAccessibleLabel(dock: QuickShellDock): string {
  switch (dock) {
    case "left": return "Dock quick shell on left";
    case "right": return "Dock quick shell on right";
    case "top": return "Dock quick shell at top";
    case "bottom": return "Dock quick shell at bottom";
  }
}

export function formatQuickShellTabLabel(
  shell: EphemeralShellSummary,
  showRealm = false,
  visibleAgent: SessionAgentOccupant | null = shell.agent ?? null,
): string {
  const shortPath = formatEphemeralPath(shell.panePath);
  const pathTail = (() => {
    if (!shortPath) return "";
    const clean = shortPath.replace(/^\u2026\//, "");
    const segs = clean.split("/").filter(Boolean);
    return segs[segs.length - 1] ?? clean;
  })();
  if (visibleAgent) {
    const agentName = visibleAgent.alias?.trim() || visibleAgent.title?.trim() || "";
    const core = agentName || pathTail || agentProviderDescriptor(visibleAgent.kind).label;
    return showRealm ? `${shell.realm} \u00b7 ${core}` : core;
  }
  if (pathTail) {
    const base = showRealm ? `${shell.realm} \u00b7 ${pathTail}` : pathTail;
    return shell.busy && shell.paneCommand ? `${base} (${shell.paneCommand})` : base;
  }
  return shell.busy && shell.paneCommand ? `${shell.realm} (${shell.paneCommand})` : shell.realm;
}

function sanitizeSuggestedSessionName(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "").replace(/-+$/, "").slice(0, SUGGESTED_NAME_MAX);
}

export function stagedPastAgentToast(coarsePointer: boolean): string {
  return coarsePointer
    ? "Command staged. Review, tap Insert, then press Enter."
    : "Command staged. Review, then Shift-click Insert to run, or Insert and press Enter.";
}

export function suggestSessionName(
  shell: EphemeralShellSummary | undefined,
  visibleAgent: SessionAgentOccupant | null = shell?.agent ?? null,
): string {
  if (!shell) return "shell";
  const agentHint = visibleAgent?.alias?.trim() || visibleAgent?.title?.trim() || "";
  if (agentHint) {
    const sanitizedAgent = sanitizeSuggestedSessionName(agentHint);
    if (sanitizedAgent) return sanitizedAgent;
  }
  if (!shell.panePath) return "shell";
  const cleaned = shell.panePath.replace(/\/+$/, "");
  const tail = cleaned.split("/").filter(Boolean).pop() ?? "";
  const sanitized = sanitizeSuggestedSessionName(tail);
  return sanitized || "shell";
}

function describeBlockedUnifiedState(state: string): string {
  switch (state) {
    case "blocked_alt_screen":
      return "This quick shell is running a full-screen terminal app after a broker restart and cannot be re-adopted until it returns to the normal screen.";
    case "blocked_multi_pane":
      return "This quick shell has multiple tmux panes after a broker restart and cannot be re-adopted directly.";
    case "blocked_multi_window":
      return "This quick shell has multiple tmux windows after a broker restart and cannot be re-adopted directly.";
    case "blocked_foreign_server":
      return "This quick shell belongs to a tmux server outside the unified slot set.";
    case "slots_exhausted":
      return ephemeralErrorMessage("slots_exhausted", "create");
    default:
      return "This quick shell is temporarily unavailable for direct attachment.";
  }
}

function compareEntries(a: QuickShellEntry, b: QuickShellEntry): number {
  if (a.provisional !== b.provisional) return a.provisional ? 1 : -1;
  if (a.provisional && b.provisional) return a.domKey.localeCompare(b.domKey);
  const aCreated = a.summary?.authority.session_created ?? a.summary?.createdAt ?? 0;
  const bCreated = b.summary?.authority.session_created ?? b.summary?.createdAt ?? 0;
  if (aCreated !== bCreated) return aCreated - bCreated;
  const rCmp = a.targetRealm.localeCompare(b.targetRealm);
  if (rCmp !== 0) return rCmp;
  const sCmp = a.targetServer.localeCompare(b.targetServer);
  if (sCmp !== 0) return sCmp;
  const aSid = a.summary?.sessionId ?? "";
  const bSid = b.summary?.sessionId ?? "";
  const aNum = aSid.startsWith("$") ? Number.parseInt(aSid.slice(1), 10) : Number.NaN;
  const bNum = bSid.startsWith("$") ? Number.parseInt(bSid.slice(1), 10) : Number.NaN;
  if (Number.isFinite(aNum) && Number.isFinite(bNum) && aNum !== bNum) return aNum - bNum;
  const sidCmp = aSid.localeCompare(bSid);
  if (sidCmp !== 0) return sidCmp;
  return a.id.localeCompare(b.id);
}

/**
 * Non-disturbing, resizable top-layer Quick Shell overlay drawer backed by
 * one or more broker-owned ephemeral tmux sessions.
 *
 * Lifecycle discipline:
 * - Persistent by default: quick shells survive reloads, browser restarts, and
 *   device switches until explicitly scrapped (`×`), exited (`exit`/`Ctrl-D`),
 *   or promoted (`Keep`).
 * - Server-truthful lazy discovery: background discovery queries metadata
 *   without minting control handles or opening WebSockets, avoiding cross-tab
 *   or cross-device lease stealing.
 * - Harmonized 1..N chrome: one always-present single-row tab strip where `+`,
 *   per-tab `×`, `Keep`, layout controls, and `_` never jump rows or swap homes
 *   between 1 shell and multiple shells.
 */
/**
 * A click by key or assistive technology. A tap can come without a count too:
 * scripted by the tap router, or from Chromium when its press was prevented.
 */
function clickedByKey(event: MouseEvent): boolean {
  return event.isTrusted && event.detail === 0 && !(event as Partial<PointerEvent>).pointerType;
}

export class QuickShellDrawer {
  readonly element: HTMLElement;

  private readonly win: Window;
  private readonly fetcher: typeof boundedFetch;
  private readonly nativePopover: boolean;
  private readonly phoneFullScreen: boolean;
  private readonly senderId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  private readonly resizeHandle: HTMLDivElement;
  private readonly surface: HTMLDivElement;
  private readonly markEl: HTMLSpanElement;
  private readonly tablistEl: HTMLDivElement;
  private readonly tabGapEl: HTMLDivElement;
  private readonly newBtn: HTMLButtonElement;
  private readonly newMenuBtn: HTMLButtonElement;
  private readonly realmMenuEl: HTMLDivElement;
  private readonly realmMenuItems = new Map<string, { btn: HTMLButtonElement; nameEl: HTMLSpanElement; metaEl: HTMLSpanElement; target: EphemeralTarget }>();
  private readonly keepBtn: HTMLButtonElement;
  private readonly splitBtn: HTMLButtonElement;
  private readonly dropEl: HTMLDivElement;
  /** Follows the pointer with the name of what is dragged. */
  private readonly ghostEl: HTMLDivElement;
  private readonly paneMenuEl: HTMLDivElement;
  private readonly layoutBtn: HTMLButtonElement;
  private readonly layoutMenuEl: HTMLDivElement;
  private readonly dockBtns = new Map<QuickShellDock, HTMLButtonElement[]>();
  private readonly presetBtns = new Map<number, HTMLButtonElement[]>();
  private readonly paneToolsSlot: HTMLSpanElement;
  private readonly minimizeBtn: HTMLButtonElement;
  private readonly srStatusEl: HTMLElement;
  private readonly keepForm: QuickShellKeepForm;
  private readonly scrapConfirmBar: HTMLElement;
  private readonly scrapConfirmMsg: HTMLElement;
  private readonly scrapConfirmBtn: HTMLButtonElement;
  private readonly scrapCancelBtn: HTMLButtonElement;
  private readonly headerEl: HTMLElement;
  private readonly terminalHost: HTMLElement;
  private readonly emptyPanel: HTMLElement;
  private readonly emptyMsg: HTMLElement;
  private readonly emptyActionsEl: HTMLDivElement;
  private readonly toastEl: HTMLDivElement;
  private readonly cleanup: Array<() => void> = [];

  private prefs: QuickShellPrefs;
  private agentPrefs: AgentPreferences = readAgentPreferences();
  private activeDock: QuickShellDock;
  private workspaceScope?: string;
  private targets: readonly EphemeralTarget[] = Object.freeze([]);
  private serverMeta = new Map<string, ServerMeta>();
  private selectedTargetKey = "";
  private entries: QuickShellEntry[] = [];
  private otherScopeShells: EphemeralShellSummary[] = [];
  private lastServerResult?: EphemeralDiscoveryResult | EphemeralListResult;
  private readonly parkedByScope = new Map<string, QuickShellEntry[]>();
  private readonly parkedAtByScope = new Map<string, number>();
  private readonly parkedTimersByScope = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly parkedIdleMs: number;
  private readonly openByScope = new Map<string, boolean>();
  private readonly activeIdByScope = new Map<string, string>();
  /** Dormant shells previewed with an Attach button; survives parked-scope eviction. */
  private readonly previewedIds = new Set<string>();
  private realmMenuAgentHeading?: HTMLDivElement;
  private realmMenuAgentList?: HTMLDivElement;
  private realmMenuAgentSig = "";
  private realmMenuRealmDivider?: HTMLDivElement;
  private realmMenuRealmHeading?: HTMLDivElement;
  private realmMenuOtherDivider?: HTMLDivElement;
  private realmMenuOtherHeading?: HTMLDivElement;
  private realmMenuOtherList?: HTMLDivElement;
  private realmMenuOtherSig = "";
  private activeId?: string;
  /** Per-slot split state. Undefined means single-slot mode (all tabs in header strip). */
  private slotState?: QuickShellSlotState;
  /** Persistent slot-level bars mounted in terminalHost (never recreated on tab switches). */
  private readonly slotBars = new Map<string, QuickShellSlotBar>();
  /** Whether the operator chose where the panes go. Until then a pair follows the dock. */
  private arranged = false;
  /** Only the active shell shows for now, and `slotState` waits. */
  private solo = false;
  private fit: LayoutFit = "single";
  private fitShape = "";
  /** What is on screen now: `slotState.tree` as it fits, and its geometry. */
  private shown?: Readonly<{ tree: WorkspaceNode; layout: CompiledLayout }>;
  /** Kept in memory only: restoring it after a reload would attach shells unasked. */
  private readonly arrangementByScope = new Map<string, QuickShellArrangement>();
  private readonly dividers: HTMLDivElement[] = [];
  private seamDrag?: QuickShellSeamDrag;
  private paneDrag?: QuickShellPaneDrag;
  private paneMenuForSlot?: string;
  private paneMenuShape = "";
  private lastScrolledActiveId?: string;
  private readonly hintActiveByScope: Map<string, string>;
  private readonly tabOrders: QuickShellTabOrders;
  private nextDomSeq = 1;
  private pendingScrapId?: string;
  /** The shell marked for the Agents menu, and where the tab strip was before. */
  private previewId?: string;
  private previewScrollLeft?: number;
  private previewScroller?: HTMLElement;
  private pendingScrapOther?: EphemeralShellSummary;
  private pendingScrapForce = false;
  private pendingScrapCommand?: string;
  private openState = false;
  private shortState = false;
  private pendingInitialFocus = false;
  private focusDepartures = 0;
  private earlyTypingDropped = false;
  private inFlightActions = 0;
  private mutationSeq = 0;
  private announcedMove?: string;
  private readonly scrappedTombstones = new Map<string, number>();
  private scrapping = false;
  private promoting = false;
  /** Shells that Keep was sent for without learning yet whether they were kept. */
  private readonly unsettledKeeps = new Set<string>();
  private keepAbort?: AbortController;
  private scrapConfirmOpen = false;
  private realmMenuOpen = false;
  private layoutMenuOpen = false;
  private disposed = false;
  private dragPointerId?: number;
  private launchAbort?: AbortController;
  private pendingLaunchRestore?: Readonly<{
    provisionalId: string;
    prevActiveId?: string;
    launchSlotId?: string;
    prevSlotActiveId?: string;
  }>;
  private discoveryAbort?: AbortController;
  private discoveryPromise?: Promise<"ok" | "partial" | "error">;
  private discoveryDirty = false;
  private discoveryDebounceTimer?: ReturnType<typeof setTimeout>;
  private discoveryRetryTimer?: ReturnType<typeof setTimeout>;
  private postLaunchDiscoveryTimer?: ReturnType<typeof setTimeout>;
  private discoveryRetryAttempt = 0;
  private attachAbort?: AbortController;
  private attachTargetId?: string;
  private toastTimer?: ReturnType<typeof setTimeout>;
  private syntheticGen = 0;
  private closeWatcher?: CloseWatcherLike;
  private closeWatcherHandler?: () => void;
  private syncChannel?: BroadcastChannel;
  private readonly syncSurfaceResizeObserver: (observe: boolean) => void;

  constructor(private readonly options: QuickShellDrawerOptions) {
    this.win = options.win ?? window;
    this.fetcher = options.fetch ?? boundedFetch;
    this.workspaceScope = options.workspaceScope;
    this.parkedIdleMs = Math.max(0, options.parkedIdleMs ?? QUICK_SHELL_PARKED_IDLE_MS);
    this.prefs = this.readPrefs();
    this.activeDock = this.prefs.dock;
    this.hintActiveByScope = readAndMigrateActiveHints(this.win);
    this.tabOrders = new QuickShellTabOrders(() => safeLocalStorage(this.win));
    this.phoneFullScreen = options.phoneFullScreen ?? (workspacePosture(stablePostureEnvironment(this.win)) === "phone");

    const doc = this.win.document;
    const aside = doc.createElement("aside");
    aside.className = "persea-quick-shell";
    aside.tabIndex = -1;
    aside.setAttribute("role", "region");
    aside.setAttribute("aria-label", "Quick shell");
    if (this.phoneFullScreen) {
      aside.dataset.phone = "true";
    }
    this.nativePopover = typeof (aside as HTMLElement & { showPopover?: () => void }).showPopover === "function";
    if (this.nativePopover) {
      aside.setAttribute("popover", "manual");
    } else {
      aside.hidden = true;
    }

    const resizeHandle = doc.createElement("div");
    resizeHandle.className = "persea-quick-shell__resize";
    resizeHandle.setAttribute("role", "separator");
    resizeHandle.setAttribute("aria-label", "Resize quick shell drawer");
    resizeHandle.tabIndex = 0;

    const surface = doc.createElement("div");
    surface.className = "persea-quick-shell__surface";

    // Harmonized single-row header: identity mark | [tablist] [+ ▾] | Keep · Split · presets · docks / Layout | _
    const header = doc.createElement("header");
    header.className = "persea-quick-shell__header";

    const mark = doc.createElement("span");
    mark.className = "persea-quick-shell__mark";
    mark.title = "Scratchpad quick shell \u2014 hidden from Dashboard; stays running until scrapped (\u00d7), exited, or kept.";
    const dot = doc.createElement("span");
    dot.className = "persea-quick-shell__dot";
    dot.setAttribute("aria-hidden", "true");
    const markText = doc.createElement("span");
    markText.className = "persea-quick-shell__mark-text";
    markText.textContent = "Quick";
    mark.append(dot, markText);

    const tabsWrap = doc.createElement("div");
    tabsWrap.className = "persea-quick-shell__tabs";

    const tablistEl = doc.createElement("div");
    tablistEl.className = "persea-quick-shell__tablist";
    tablistEl.setAttribute("role", "tablist");
    tablistEl.setAttribute("aria-label", "Quick shells");

    const newGroup = doc.createElement("span");
    newGroup.className = "persea-quick-shell__new-group";

    const newBtn = doc.createElement("button");
    newBtn.type = "button";
    newBtn.className = "persea-tool persea-quick-shell__btn--new";
    newBtn.append(plusIcon("persea-tool__icon", doc));
    newBtn.setAttribute("aria-label", "New quick shell");
    newBtn.title = "Open a new quick shell";
    newBtn.addEventListener("click", () => {
      this.closePopovers();
      void this.launchNew();
    });

    const newMenuBtn = doc.createElement("button");
    newMenuBtn.type = "button";
    newMenuBtn.className = "persea-tool persea-quick-shell__btn--new-menu";
    newMenuBtn.append(chevronDownIcon("persea-tool__caret", doc));
    newMenuBtn.setAttribute("aria-label", "Choose realm for new quick shell");
    newMenuBtn.title = "Choose realm for new quick shell";
    newMenuBtn.setAttribute("aria-haspopup", "menu");
    newMenuBtn.setAttribute("aria-expanded", "false");
    newMenuBtn.hidden = true;
    newMenuBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      this.toggleRealmMenu();
    });

    newGroup.append(newBtn, newMenuBtn);
    // Marks where a dragged tab goes. It lies over the strip, which scrolls below it.
    const tabGapEl = doc.createElement("div");
    tabGapEl.className = "persea-quick-shell__tab-gap";
    tabGapEl.setAttribute("aria-hidden", "true");
    tabGapEl.hidden = true;
    tabsWrap.append(tablistEl, newGroup, tabGapEl);

    const actions = doc.createElement("div");
    actions.className = "persea-quick-shell__actions";

    const keepBtn = doc.createElement("button");
    keepBtn.type = "button";
    keepBtn.className = "persea-tool persea-quick-shell__btn--keep";
    keepBtn.textContent = "Keep";
    keepBtn.title = "Promote active quick shell to a permanent tmux session";
    keepBtn.setAttribute("aria-expanded", "false");
    keepBtn.addEventListener("click", () => {
      this.closePopovers();
      this.toggleKeepBar();
    });

    const splitBtn = doc.createElement("button");
    splitBtn.type = "button";
    splitBtn.className = "persea-tool persea-quick-shell__btn--split";
    splitBtn.setAttribute("aria-pressed", "false");
    splitBtn.hidden = this.phoneFullScreen;
    splitBtn.addEventListener("click", () => {
      this.closePopovers();
      this.toggleSplit();
    });

    const registerPresetBtn = (pct: number, btn: HTMLButtonElement): void => {
      const list = this.presetBtns.get(pct) ?? [];
      list.push(btn);
      this.presetBtns.set(pct, list);
    };
    const registerDockBtn = (dock: QuickShellDock, btn: HTMLButtonElement): void => {
      const list = this.dockBtns.get(dock) ?? [];
      list.push(btn);
      this.dockBtns.set(dock, list);
    };

    const buildPresetsGroup = (inPopover: boolean): HTMLDivElement => {
      const group = doc.createElement("div");
      group.className = inPopover ? "persea-quick-shell__menu-group" : "persea-quick-shell__presets";
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", "Quick shell size");
      if (!inPopover && this.phoneFullScreen) group.hidden = true;
      for (const pct of QUICK_SHELL_SIZE_PRESETS) {
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = `${inPopover ? "persea-quick-shell__btn" : "persea-tool"} persea-quick-shell__btn--preset`;
        btn.textContent = `${pct}%`;
        btn.dataset.sizePct = String(pct);
        btn.setAttribute("aria-label", `Set quick shell size to ${pct} percent`);
        btn.addEventListener("click", () => {
          this.setSizePct(pct, true);
          if (inPopover) this.closeLayoutMenu(false);
        });
        registerPresetBtn(pct, btn);
        group.append(btn);
      }
      return group;
    };

    const buildDocksGroup = (inPopover: boolean): HTMLDivElement => {
      const group = doc.createElement("div");
      group.className = inPopover ? "persea-quick-shell__menu-group" : "persea-quick-shell__docks";
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", "Quick shell dock position");
      if (!inPopover && this.phoneFullScreen) group.hidden = true;
      for (const dock of QUICK_SHELL_DOCKS) {
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = `${inPopover ? "persea-quick-shell__btn" : "persea-tool"} persea-quick-shell__btn--dock`;
        btn.dataset.dockTarget = dock;
        const label = dockAccessibleLabel(dock);
        btn.setAttribute("aria-label", label);
        btn.title = label;
        btn.setAttribute("aria-pressed", "false");
        btn.append(createDockIcon(doc, dock));
        btn.addEventListener("click", () => {
          this.setDock(dock, { persist: true });
          if (inPopover) this.closeLayoutMenu(false);
        });
        registerDockBtn(dock, btn);
        group.append(btn);
      }
      return group;
    };

    const presets = buildPresetsGroup(false);
    const docksGroup = buildDocksGroup(false);

    const layoutBtn = doc.createElement("button");
    layoutBtn.type = "button";
    layoutBtn.className = "persea-tool persea-quick-shell__btn--layout";
    layoutBtn.setAttribute("aria-label", "Quick shell dock and size");
    layoutBtn.title = "Quick shell dock and size";
    layoutBtn.setAttribute("aria-expanded", "false");
    if (this.phoneFullScreen) layoutBtn.hidden = true;
    layoutBtn.append(createDockIcon(doc, this.activeDock));
    layoutBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      this.toggleLayoutMenu();
    });

    const minimizeBtn = doc.createElement("button");
    minimizeBtn.type = "button";
    minimizeBtn.className = "persea-tool persea-quick-shell__btn--minimize";
    minimizeBtn.append(minimizeIcon("persea-tool__icon", doc));
    minimizeBtn.setAttribute("aria-label", "Minimize quick shell");
    minimizeBtn.title = "Minimize quick shell (keeps shells running)";
    minimizeBtn.addEventListener("click", () => {
      this.closePopovers();
      this.closeOrMinimize();
    });

    const srStatusEl = doc.createElement("span");
    srStatusEl.className = "persea-quick-shell__sr-status";
    srStatusEl.setAttribute("role", "status");
    srStatusEl.setAttribute("aria-live", "polite");

    const paneToolsSlot = doc.createElement("span");
    paneToolsSlot.className = "persea-quick-shell__pane-tools-slot";
    paneToolsSlot.setAttribute("aria-hidden", "true");

    // Sets Minimize, which acts on the drawer, apart from the shell controls.
    const minimizeSep = doc.createElement("span");
    minimizeSep.className = "persea-quick-shell__sep";
    minimizeSep.setAttribute("aria-hidden", "true");

    actions.append(keepBtn, splitBtn, presets, docksGroup, layoutBtn, paneToolsSlot, minimizeSep, minimizeBtn);
    header.append(mark, tabsWrap, actions, srStatusEl);

    // Popover: multi-realm target picker (anchored to ▾ button)
    const realmMenuEl = doc.createElement("div");
    realmMenuEl.className = "persea-quick-shell__popover persea-quick-shell__realm-menu";
    realmMenuEl.setAttribute("role", "menu");
    realmMenuEl.setAttribute("aria-label", "Choose realm for new quick shell");
    if (this.nativePopover) realmMenuEl.setAttribute("popover", "auto");
    else realmMenuEl.hidden = true;

    // Popover: dock & size controls for narrow side-docks & coarse tablets
    const layoutMenuEl = doc.createElement("div");
    layoutMenuEl.className = "persea-quick-shell__popover persea-quick-shell__layout-menu";
    layoutMenuEl.setAttribute("role", "group");
    layoutMenuEl.setAttribute("aria-label", "Quick shell dock and size");
    if (this.nativePopover) layoutMenuEl.setAttribute("popover", "auto");
    else layoutMenuEl.hidden = true;
    const dockHeading = doc.createElement("span");
    dockHeading.className = "persea-quick-shell__menu-label";
    dockHeading.textContent = "Dock";
    const sizeHeading = doc.createElement("span");
    sizeHeading.className = "persea-quick-shell__menu-label";
    sizeHeading.textContent = "Size";
    layoutMenuEl.append(dockHeading, buildDocksGroup(true), sizeHeading, buildPresetsGroup(true));

    const onRealmPopoverToggle = (event: Event) => {
      const next = (event as Event & { newState?: string }).newState;
      const open = next === "open";
      this.realmMenuOpen = open;
      this.newMenuBtn.setAttribute("aria-expanded", String(open));
    };
    const onLayoutPopoverToggle = (event: Event) => {
      const next = (event as Event & { newState?: string }).newState;
      const open = next === "open";
      this.layoutMenuOpen = open;
      this.layoutBtn.setAttribute("aria-expanded", String(open));
    };
    // Popover: where a pane goes (anchored to the pane's label)
    const paneMenuEl = doc.createElement("div");
    paneMenuEl.className = "persea-quick-shell__popover persea-quick-shell__pane-menu";
    paneMenuEl.setAttribute("role", "menu");
    if (this.nativePopover) paneMenuEl.setAttribute("popover", "auto");
    else paneMenuEl.hidden = true;
    const onPanePopoverToggle = (event: Event) => {
      if ((event as Event & { newState?: string }).newState === "closed") this.closePaneMenu(false);
    };
    realmMenuEl.addEventListener("toggle", onRealmPopoverToggle);
    layoutMenuEl.addEventListener("toggle", onLayoutPopoverToggle);
    paneMenuEl.addEventListener("toggle", onPanePopoverToggle);
    // Choosing with the pointer leaves the focus where the operator types.
    for (const press of ["pointerdown", "mousedown"]) paneMenuEl.addEventListener(press, (event) => event.preventDefault());

    const onMenuKeyDown = (event: KeyboardEvent) => {
      const menu = event.currentTarget as HTMLElement;
      const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled), button[role="menuitemradio"]:not(:disabled), button.persea-quick-shell__other-btn:not(:disabled)'));
      if (items.length === 0) return;
      const idx = items.findIndex((el) => el === this.win.document.activeElement);
      if (event.key === "ArrowDown") {
        event.preventDefault();
        event.stopPropagation();
        items[(idx + 1 + items.length) % items.length]?.focus();
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        items[(idx - 1 + items.length) % items.length]?.focus();
      } else if (event.key === "Home") {
        event.preventDefault();
        event.stopPropagation();
        items[0]?.focus();
      } else if (event.key === "End") {
        event.preventDefault();
        event.stopPropagation();
        items[items.length - 1]?.focus();
      }
    };
    realmMenuEl.addEventListener("keydown", onMenuKeyDown);
    paneMenuEl.addEventListener("keydown", onMenuKeyDown);
    // The focus can be in a terminal while the menu is open, and Escape must not reach it.
    const onPaneMenuEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !this.paneMenuForSlot) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      this.closePaneMenu(true);
    };
    this.win.addEventListener("keydown", onPaneMenuEscape, true);

    const onTabListKeyDown = (event: KeyboardEvent) => this.handleTablistKeyDown(tablistEl, event);
    tablistEl.addEventListener("keydown", onTabListKeyDown);

    // Overlay bars (absolutely positioned over body so opening Keep / Scrap confirm NEVER reflows xterm!)
    const overlayBars = doc.createElement("div");
    overlayBars.className = "persea-quick-shell__overlay-bars";

    const keepForm = new QuickShellKeepForm(doc, {
      context: () => this.options.getKeepContext?.() ?? { workspaces: [] },
      onSubmit: (values, destination) => { void this.submitKeep(values, destination); },
      onCancel: () => {
        this.closeKeepBar();
        if (!this.isCoarsePointer()) this.focusTerminal();
      },
    });
    keepBtn.setAttribute("aria-controls", keepForm.element.id);

    const scrapConfirmBar = doc.createElement("div");
    scrapConfirmBar.className = "persea-quick-shell__bar persea-quick-shell__bar--warn";
    scrapConfirmBar.setAttribute("role", "alert");
    scrapConfirmBar.hidden = true;
    const scrapConfirmMsg = doc.createElement("span");
    scrapConfirmMsg.className = "persea-quick-shell__bar-msg";
    const scrapConfirmBtn = doc.createElement("button");
    scrapConfirmBtn.type = "button";
    scrapConfirmBtn.className = "persea-quick-shell__btn persea-quick-shell__btn--danger";
    scrapConfirmBtn.textContent = "Scrap anyway";
    scrapConfirmBtn.addEventListener("click", () => {
      if (this.pendingScrapOther) {
        const target = this.pendingScrapOther;
        const force = this.pendingScrapForce;
        void this.requestScrapOther(target, force);
        return;
      }
      void this.requestScrap(this.pendingScrapForce, this.pendingScrapId);
    });
    const scrapCancelBtn = doc.createElement("button");
    scrapCancelBtn.type = "button";
    scrapCancelBtn.className = "persea-quick-shell__btn";
    scrapCancelBtn.textContent = "Cancel";
    scrapCancelBtn.addEventListener("click", () => {
      this.closeScrapConfirmBar();
      if (!this.isCoarsePointer()) this.focusTerminal();
    });
    scrapConfirmBar.append(scrapConfirmMsg, scrapConfirmBtn, scrapCancelBtn);

    overlayBars.append(keepForm.element, scrapConfirmBar);

    // Body
    const bodyEl = doc.createElement("div");
    bodyEl.className = "persea-quick-shell__body";
    const terminalHost = doc.createElement("div");
    terminalHost.className = "persea-quick-shell__terminal-host";
    const dropEl = doc.createElement("div");
    dropEl.className = "persea-quick-shell__drop";
    dropEl.setAttribute("aria-hidden", "true");
    dropEl.hidden = true;
    for (const zone of DOCK_ZONES) {
      const guide = doc.createElement("i");
      guide.className = "persea-quick-shell__drop-guide";
      guide.dataset.dockZone = zone;
      dropEl.append(guide);
    }
    const dropPreview = doc.createElement("div");
    dropPreview.className = "persea-quick-shell__drop-preview";
    dropEl.append(dropPreview);
    terminalHost.append(dropEl);
    const emptyPanel = doc.createElement("div");
    emptyPanel.className = "persea-quick-shell__empty";
    emptyPanel.hidden = true;
    const emptyMsg = doc.createElement("p");
    emptyMsg.setAttribute("role", "status");
    emptyMsg.setAttribute("aria-live", "polite");
    const emptyActionsEl = doc.createElement("div");
    emptyActionsEl.className = "persea-quick-shell__empty-actions";
    emptyPanel.append(emptyMsg, emptyActionsEl);
    const toastEl = doc.createElement("div");
    toastEl.className = "persea-quick-shell__toast";
    toastEl.setAttribute("role", "status");
    toastEl.setAttribute("aria-live", "polite");
    toastEl.hidden = true;
    bodyEl.append(overlayBars, terminalHost, emptyPanel, toastEl);

    surface.append(header, bodyEl);
    // Outside of the surface, which cuts off what leaves it.
    const ghostEl = doc.createElement("div");
    ghostEl.className = "persea-quick-shell__ghost";
    ghostEl.setAttribute("aria-hidden", "true");
    ghostEl.hidden = true;
    ghostEl.append(doc.createElement("span"), doc.createElement("span"));
    this.ghostEl = ghostEl;
    aside.append(resizeHandle, surface, realmMenuEl, layoutMenuEl, paneMenuEl, ghostEl);
    doc.body.append(aside);

    this.element = aside;
    this.resizeHandle = resizeHandle;
    this.surface = surface;
    this.markEl = mark;
    this.headerEl = header;
    this.tablistEl = tablistEl;
    this.tabGapEl = tabGapEl;
    this.newBtn = newBtn;
    this.newMenuBtn = newMenuBtn;
    this.realmMenuEl = realmMenuEl;
    this.keepBtn = keepBtn;
    this.splitBtn = splitBtn;
    this.dropEl = dropEl;
    this.paneMenuEl = paneMenuEl;
    this.layoutBtn = layoutBtn;
    this.layoutMenuEl = layoutMenuEl;
    this.paneToolsSlot = paneToolsSlot;
    this.minimizeBtn = minimizeBtn;
    this.srStatusEl = srStatusEl;
    this.keepForm = keepForm;
    this.scrapConfirmBar = scrapConfirmBar;
    this.scrapConfirmMsg = scrapConfirmMsg;
    this.scrapConfirmBtn = scrapConfirmBtn;
    this.scrapCancelBtn = scrapCancelBtn;
    this.terminalHost = terminalHost;
    this.emptyPanel = emptyPanel;
    this.emptyMsg = emptyMsg;
    this.emptyActionsEl = emptyActionsEl;
    this.toastEl = toastEl;

    this.applyGeometry();
    this.syncControls();

    // Keyboard isolation:
    // - Never intercept Escape when focus is inside xterm (vim/shell/fzf need Escape).
    // - Escape inside popovers closes only that popover and returns focus to its trigger.
    // - Escape inside overlay Keep or Scrap-confirm bars cancels that bar and refocuses xterm.
    //   While Keep's list of destinations is open, or text is being composed, Escape is theirs.
    // - Escape on other drawer chrome minimizes/closes the drawer cleanly.
    const onAsideKeyDown = (event: KeyboardEvent) => {
      if (!this.openState) return;
      const active = this.win.document.activeElement;
      if (!active || !aside.contains(active)) return;
      if (event.code === "F6" && event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey) {
        return;
      }
      if (event.key === "Escape") {
        if (this.realmMenuOpen) {
          event.preventDefault();
          event.stopPropagation();
          this.closeRealmMenu(true);
          return;
        }
        if (this.layoutMenuOpen) {
          event.preventDefault();
          event.stopPropagation();
          this.closeLayoutMenu(true);
          return;
        }
        if (this.keepOpen && keepForm.element.contains(active)) {
          event.stopPropagation();
          if (event.isComposing || event.keyCode === 229 || keepForm.choosing()) return;
          event.preventDefault();
          this.closeKeepBar();
          if (!this.isCoarsePointer()) this.focusTerminal();
          return;
        }
        if (this.scrapConfirmOpen && scrapConfirmBar.contains(active)) {
          event.preventDefault();
          event.stopPropagation();
          this.closeScrapConfirmBar();
          if (!this.isCoarsePointer()) this.focusTerminal();
          return;
        }
        if (!terminalHost.contains(active) || active.matches(".persea-quick-shell__divider, .persea-quick-shell__pane-label") || active.closest(".persea-quick-shell__slot-bar") !== null) {
          event.preventDefault();
          event.stopPropagation();
          this.closeOrMinimize();
          return;
        }
        return;
      }
    };
    aside.addEventListener("keydown", onAsideKeyDown);

    // Fallback outside-click close when native popover="auto" is unavailable
    const onDocPointerDown = (event: PointerEvent) => {
      if (this.nativePopover) return;
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (this.realmMenuOpen && !realmMenuEl.contains(target) && !newMenuBtn.contains(target)) {
        this.closeRealmMenu(false);
      }
      if (this.layoutMenuOpen && !layoutMenuEl.contains(target) && !layoutBtn.contains(target)) {
        this.closeLayoutMenu(false);
      }
      const openMenuTrigger = this.paneMenuForSlot ? this.slotBars.get(this.paneMenuForSlot)?.menuBtnEl : undefined;
      if (this.paneMenuForSlot && !paneMenuEl.contains(target) && (!openMenuTrigger || !openMenuTrigger.contains(target))) {
        this.closePaneMenu(false);
      }
    };
    doc.addEventListener("pointerdown", onDocPointerDown);

    const onDocumentFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (target instanceof Node && !aside.contains(target)) {
        this.pendingInitialFocus = false;
        this.focusDepartures += 1;
      }
    };
    doc.addEventListener("focusin", onDocumentFocusIn);
    const onAsideFocusIn = () => this.engage();
    aside.addEventListener("focusin", onAsideFocusIn);

    // Another window of this browser sorted its tabs.
    const onStorage = (event: StorageEvent) => {
      if (event.key !== QUICK_SHELL_TAB_ORDER_KEY) return;
      const before = this.entries;
      this.entries = [...before];
      this.sortEntries();
      if (this.entries.some((entry, index) => entry !== before[index])) {
        if (this.slotState) {
          this.slotState = reconcileSlots(this.slotState, this.orderedEntryIds()) ?? this.slotState;
        }
        this.presentTabOrder();
      }
    };
    this.win.addEventListener("storage", onStorage);

    // Typed while the new shell is still being created: the opener (or <body>)
    // has the focus, so the terminal never hears these keys.
    const onEarlyKey = (event: KeyboardEvent): void => {
      if (!this.openState || !this.pendingInitialFocus || !event.isTrusted || event.isComposing || event.repeat) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key.length !== 1 && event.key !== "Enter" && event.key !== "Backspace") return;
      const target = event.target;
      if (!(target instanceof HTMLElement) || target.closest(".persea-unified-terminal, input, textarea, select") || target.isContentEditable) return;
      if ((event.key === "Enter" || event.key === " ") && target.closest("button, a")) return;
      const controller = this.activeEntry()?.instance?.controller;
      if (controller && !controller.state().disposed) controller.notePendingHumanInputDropped();
      else this.earlyTypingDropped = true;
    };
    this.win.addEventListener("keydown", onEarlyKey, true);

    const onViewportChange = () => {
      if (!this.disposed) {
        this.applyViewportInsets();
        this.updateShortState();
        this.updateSplitFit();
        this.syncPaneToolsSlotGeometry();
        if (this.realmMenuOpen) this.positionPopover(this.newMenuBtn, this.realmMenuEl);
        if (this.layoutMenuOpen) this.positionPopover(this.layoutBtn, this.layoutMenuEl);
        if (this.paneMenuForSlot) {
          const trigger = this.slotBars.get(this.paneMenuForSlot)?.menuBtnEl;
          if (trigger) this.positionPopover(trigger, this.paneMenuEl);
        }
      }
    };
    const onForegroundDiscovery = () => {
      if (this.disposed) return;
      if (this.win.document.visibilityState === "hidden") return;
      this.pruneExpiredParkedScopes();
      this.discoveryRetryAttempt = 0;
      this.scheduleDiscoveryRefresh(150);
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (this.disposed || !event.persisted) return;
      this.discoveryRetryAttempt = 0;
      this.scheduleDiscoveryRefresh(150);
    };
    const onPageHide = () => {
      if (this.disposed) return;
      this.clearDiscoveryRetry();
      if (this.discoveryDebounceTimer !== undefined) {
        clearTimeout(this.discoveryDebounceTimer);
        this.discoveryDebounceTimer = undefined;
      }
      this.discoveryAbort?.abort();
      this.attachAbort?.abort();
      this.launchAbort?.abort();
    };
    this.win.addEventListener("resize", onViewportChange);
    // A mouse at a tablet, or the hand at a laptop: panes for fingers are larger.
    const coarsePointer = this.win.matchMedia?.("(pointer: coarse)");
    coarsePointer?.addEventListener?.("change", onViewportChange);
    this.win.addEventListener("online", onForegroundDiscovery);
    this.win.addEventListener("pageshow", onPageShow);
    this.win.addEventListener("pagehide", onPageHide);
    doc.addEventListener("visibilitychange", onForegroundDiscovery);
    const vv = this.win.visualViewport;
    vv?.addEventListener("resize", onViewportChange);
    vv?.addEventListener("scroll", onViewportChange);

    let resizeObserver: ResizeObserver | undefined;
    let resizeFrame: number | undefined;
    let resizeObserving = false;
    if (typeof ResizeObserver === "function") {
      resizeObserver = new ResizeObserver(() => {
        if (this.disposed || !this.openState || resizeFrame !== undefined) return;
        resizeFrame = this.win.requestAnimationFrame(() => {
          resizeFrame = undefined;
          if (!this.disposed && this.openState) {
            this.updateShortState();
            this.updateSplitFit();
            this.syncPaneToolsSlotGeometry();
          }
        });
      });
    }
    this.syncSurfaceResizeObserver = (observe: boolean) => {
      if (!resizeObserver) return;
      if (observe) {
        if (resizeObserving || this.disposed) return;
        resizeObserving = true;
        resizeObserver.observe(surface);
        resizeObserver.observe(header);
        resizeObserver.observe(paneToolsSlot);
        resizeObserver.observe(minimizeBtn);
        return;
      }
      if (resizeFrame !== undefined) {
        this.win.cancelAnimationFrame(resizeFrame);
        resizeFrame = undefined;
      }
      if (resizeObserving) {
        resizeObserving = false;
        resizeObserver.disconnect();
      }
    };

    // Cross-tab lightweight UI sync (never carries handles/authorities, never attaches WebSockets)
    const BroadcastCtor = (this.win as unknown as { BroadcastChannel?: typeof BroadcastChannel }).BroadcastChannel;
    if (typeof BroadcastCtor === "function") {
      try {
        const ch = new BroadcastCtor(QUICK_SHELL_SYNC_CHANNEL);
        ch.addEventListener("message", (event: MessageEvent) => {
          if (this.disposed) return;
          const data = event.data as QuickShellSyncMessage | null;
          if (!data || typeof data !== "object" || data.senderId === this.senderId) return;
          if (data.type === "promoted" && typeof data.draftScope === "string") {
            this.handleExternalPromotion(data.draftScope, typeof data.name === "string" ? data.name : undefined);
            this.scheduleDiscoveryRefresh(150);
          } else if (data.type === "changed") {
            this.scheduleDiscoveryRefresh(150);
          }
        });
        this.syncChannel = ch;
      } catch { /* degraded BroadcastChannel */ }
    }

    // Symmetrical 4-edge drag & keyboard resize handle
    const onPointerDown = (event: PointerEvent) => {
      if (this.phoneFullScreen || !event.isPrimary || event.button !== 0 || this.disposed) return;
      event.preventDefault();
      this.closePopovers();
      this.dragPointerId = event.pointerId;
      aside.dataset.dragging = "true";
      try { resizeHandle.setPointerCapture(event.pointerId); } catch { /* synthetic events may omit capture */ }
    };
    const onPointerMove = (event: PointerEvent) => {
      if (this.dragPointerId === undefined || event.pointerId !== this.dragPointerId) return;
      const dock = this.activeDock;
      if (dock === "bottom") {
        const vh = this.win.innerHeight;
        if (!(vh > 0)) return;
        const activeVv = this.win.visualViewport;
        const bottomEdge = activeVv && activeVv.height > 0 ? activeVv.offsetTop + activeVv.height : vh;
        this.setSizePct(((bottomEdge - event.clientY) / vh) * 100, false);
      } else if (dock === "top") {
        const vh = this.win.innerHeight;
        if (!(vh > 0)) return;
        const anchor = this.options.topAnchor?.();
        const topPx = anchor ? Math.max(0, Math.round(anchor.getBoundingClientRect().bottom)) : 0;
        this.setSizePct(((event.clientY - topPx) / vh) * 100, false);
      } else if (dock === "right") {
        const vw = this.win.innerWidth;
        if (!(vw > 0)) return;
        this.setSizePct(((vw - event.clientX) / vw) * 100, false);
      } else {
        const vw = this.win.innerWidth;
        if (!(vw > 0)) return;
        this.setSizePct((event.clientX / vw) * 100, false);
      }
    };
    const finishDrag = (event: PointerEvent) => {
      if (this.dragPointerId === undefined || event.pointerId !== this.dragPointerId) return;
      this.dragPointerId = undefined;
      delete aside.dataset.dragging;
      this.savePrefs();
    };
    const onHandleKeyDown = (event: KeyboardEvent) => {
      if (this.phoneFullScreen) return;
      const dock = this.activeDock;
      if (dock === "bottom") {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        event.stopPropagation();
        this.setSizePct(this.prefs.bottomPct + (event.key === "ArrowUp" ? 5 : -5), true);
      } else if (dock === "top") {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        event.stopPropagation();
        this.setSizePct(this.prefs.bottomPct + (event.key === "ArrowDown" ? 5 : -5), true);
      } else if (dock === "right") {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        event.stopPropagation();
        this.setSizePct(this.prefs.rightPct + (event.key === "ArrowLeft" ? 5 : -5), true);
      } else {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        event.stopPropagation();
        this.setSizePct(this.prefs.rightPct + (event.key === "ArrowRight" ? 5 : -5), true);
      }
    };
    resizeHandle.addEventListener("pointerdown", onPointerDown);
    resizeHandle.addEventListener("pointermove", onPointerMove);
    resizeHandle.addEventListener("pointerup", finishDrag);
    resizeHandle.addEventListener("pointercancel", finishDrag);
    resizeHandle.addEventListener("keydown", onHandleKeyDown);

    // The pane that takes the focus becomes the active one, as in workspaces.
    // A pointer press alone does not, so scrolling a sibling keeps dictation on.
    const onSlotFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      const entry = this.visibleEntries().find((candidate) => candidate.paneHost.contains(target));
      if (entry) this.designate(entry.id);
    };
    terminalHost.addEventListener("focusin", onSlotFocusIn);

    const unsubAgentPrefs = subscribeAgentPreferences((next) => {
      this.agentPrefs = next;
      if (this.disposed) return;
      this.renderTabs();
      this.renderRealmMenu();
      this.syncControls();
    });

    this.cleanup.push(
      unsubAgentPrefs,
      () => realmMenuEl.removeEventListener("toggle", onRealmPopoverToggle),
      () => layoutMenuEl.removeEventListener("toggle", onLayoutPopoverToggle),
      () => realmMenuEl.removeEventListener("keydown", onMenuKeyDown),
      () => this.win.removeEventListener("keydown", onPaneMenuEscape, true),
      () => tablistEl.removeEventListener("keydown", onTabListKeyDown),
      () => aside.removeEventListener("keydown", onAsideKeyDown),
      () => doc.removeEventListener("pointerdown", onDocPointerDown),
      () => doc.removeEventListener("focusin", onDocumentFocusIn),
      () => aside.removeEventListener("focusin", onAsideFocusIn),
      () => this.win.removeEventListener("storage", onStorage),
      () => this.win.removeEventListener("keydown", onEarlyKey, true),
      () => this.win.removeEventListener("resize", onViewportChange),
      () => coarsePointer?.removeEventListener?.("change", onViewportChange),
      () => this.win.removeEventListener("online", onForegroundDiscovery),
      () => this.win.removeEventListener("pageshow", onPageShow),
      () => this.win.removeEventListener("pagehide", onPageHide),
      () => doc.removeEventListener("visibilitychange", onForegroundDiscovery),
      () => vv?.removeEventListener("resize", onViewportChange),
      () => vv?.removeEventListener("scroll", onViewportChange),
      () => this.syncSurfaceResizeObserver(false),
      () => resizeHandle.removeEventListener("pointerdown", onPointerDown),
      () => resizeHandle.removeEventListener("pointermove", onPointerMove),
      () => resizeHandle.removeEventListener("pointerup", finishDrag),
      () => resizeHandle.removeEventListener("pointercancel", finishDrag),
      () => resizeHandle.removeEventListener("keydown", onHandleKeyDown),
      () => terminalHost.removeEventListener("focusin", onSlotFocusIn),
    );
  }

  get isOpen(): boolean { return this.openState; }
  get isLive(): boolean { return this.liveEntryCount() > 0; }
  get liveCount(): number { return this.liveEntryCount(); }
  /** The quick shell on screen, by its draft scope. */
  get shownScope(): string | undefined { return this.openState ? this.activeId : undefined; }
  /** True when this drawer already holds `draftScope` in its current workspace entries. */
  hasLocalEntry(draftScope: string): boolean {
    return this.entries.some((e) => e.id === draftScope);
  }
  /** A quick shell in any workspace, as the server last listed it. */
  listedShell(draftScope: string): EphemeralShellSummary | undefined {
    return this.lastServerResult?.shells.find((shell) => shell.draftScope === draftScope);
  }
  /**
   * Marks the shell whose agent the operator points at in the Agents menu: its
   * tab, and its pane while that is on screen. True when the shell is here but
   * the drawer is not on screen, so that only the host can show where it is.
   */
  setPreviewTarget(draftScope?: string): boolean {
    if (this.disposed) return false;
    if (this.previewId !== draftScope) {
      this.previewId = draftScope;
      this.syncPreviewMarks();
      this.scrollToPreviewedTab();
    }
    return !this.openState && draftScope !== undefined && this.hasLocalEntry(draftScope);
  }

  private syncPreviewMarks(): void {
    const visible = this.visibleEntries();
    const previewOwnerSlot = this.openState && this.splitShown() && this.slotState && this.previewId
      ? slotOfShell(this.slotState, this.previewId)
      : undefined;
    for (const entry of this.entries) {
      const marked = this.openState && entry.id === this.previewId;
      if (marked) entry.tabItemEl.dataset.qsAgentPreview = "true";
      else delete entry.tabItemEl.dataset.qsAgentPreview;
      const highlightPane = (marked && visible.includes(entry))
        || Boolean(previewOwnerSlot && entry.id === previewOwnerSlot.activeId && visible.includes(entry));
      if (highlightPane) entry.paneHost.dataset.qsAgentPreview = "true";
      else delete entry.paneHost.dataset.qsAgentPreview;
    }
    for (const bar of this.slotBars.values()) {
      const markMenu = Boolean(
        previewOwnerSlot
        && bar.slotId === previewOwnerSlot.id
        && this.previewId !== previewOwnerSlot.activeId
        && bar.barEl.dataset.slotCompact === "true",
      );
      if (markMenu) bar.menuBtnEl.dataset.qsAgentPreview = "true";
      else delete bar.menuBtnEl.dataset.qsAgentPreview;
    }
  }

  /** Brings a tab beyond the edge of the strip into view. The strip goes back afterwards. */
  private scrollToPreviewedTab(): void {
    const tab = this.openState ? this.entries.find((entry) => entry.id === this.previewId)?.tabItemEl : undefined;
    const scroller = tab?.parentElement instanceof HTMLElement ? tab.parentElement : this.tablistEl;
    if (tab) {
      if (this.previewScroller && this.previewScroller !== scroller && this.previewScrollLeft !== undefined) {
        this.previewScroller.scrollLeft = this.previewScrollLeft;
        this.previewScrollLeft = undefined;
      }
      this.previewScroller = scroller;
      this.previewScrollLeft ??= scroller.scrollLeft;
      tab.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    } else if (this.previewScrollLeft !== undefined) {
      (this.previewScroller ?? this.tablistEl).scrollLeft = this.previewScrollLeft;
      this.previewScrollLeft = undefined;
      this.previewScroller = undefined;
    }
  }

  /** Asks the server for a fresh list started after this lookup began. */
  async findShell(draftScope: string): Promise<EphemeralShellSummary | undefined> {
    await this.refreshDiscoveryFresh();
    return this.listedShell(draftScope);
  }
  get isMinimized(): boolean { return !this.openState && this.isLive; }
  get dock(): QuickShellDock { return this.activeDock; }
  get homeDock(): QuickShellDock { return this.prefs.dock; }
  get rightPct(): number { return this.prefs.rightPct; }
  get isPhone(): boolean { return this.phoneFullScreen; }

  renderedWidthPx(): number {
    return this.element.getBoundingClientRect().width;
  }

  private liveEntryCount(): number {
    let n = 0;
    for (const e of this.entries) {
      if (!e.provisional) n += 1;
    }
    return n;
  }

  containsFocus(): boolean {
    if (!this.openState) return false;
    const active = this.win.document.activeElement;
    return active instanceof Node && this.element.contains(active);
  }

  private get busyAction(): boolean { return this.inFlightActions > 0; }

  private beginAction(): void {
    this.inFlightActions += 1;
  }

  private endAction(): void {
    this.inFlightActions = Math.max(0, this.inFlightActions - 1);
  }

  private closeOrMinimize(): void {
    if (this.entries.length === 0) this.closeAndReset();
    else this.minimize();
  }

  private pruneTombstones(now = Date.now()): void {
    for (const [scope, expiresAt] of this.scrappedTombstones) {
      if (expiresAt <= now) this.scrappedTombstones.delete(scope);
    }
  }

  private recordTombstone(scope: string): void {
    const now = Date.now();
    this.pruneTombstones(now);
    this.scrappedTombstones.set(scope, now + TOMBSTONE_TTL_MS);
  }

  private isTombstoned(scope: string): boolean {
    const expiresAt = this.scrappedTombstones.get(scope);
    if (expiresAt === undefined) return false;
    if (expiresAt <= Date.now()) {
      this.scrappedTombstones.delete(scope);
      return false;
    }
    return true;
  }

  private clearTombstone(scope: string): void {
    this.scrappedTombstones.delete(scope);
  }

  private effectiveDetachedTtlSeconds(realm?: string, server?: string): number | undefined {
    if (realm && server) {
      const ttl = this.serverMeta.get(`${realm}\0${server}`)?.detachedTtlSeconds;
      return ttl && ttl > 0 ? ttl : undefined;
    }
    const active = this.activeEntry();
    if (active) {
      const ttl = this.serverMeta.get(`${active.targetRealm}\0${active.targetServer}`)?.detachedTtlSeconds;
      if (ttl && ttl > 0) return ttl;
    }
    let minPositive: number | undefined;
    for (const meta of this.serverMeta.values()) {
      if (meta.detachedTtlSeconds && meta.detachedTtlSeconds > 0) {
        minPositive = minPositive === undefined ? meta.detachedTtlSeconds : Math.min(minPositive, meta.detachedTtlSeconds);
      }
    }
    return minPositive;
  }

  private showDrawerToast(message: string, long = false): void {
    if (this.toastTimer !== undefined) {
      clearTimeout(this.toastTimer);
      this.toastTimer = undefined;
    }
    this.toastEl.textContent = message;
    this.toastEl.hidden = false;
    this.toastTimer = setTimeout(() => {
      this.toastTimer = undefined;
      if (!this.disposed) {
        this.toastEl.hidden = true;
        this.toastEl.textContent = "";
      }
    }, long ? LONG_TOAST_MS : TOAST_MS);
  }

  showNoticeToast(message: string, long = false): boolean {
    if (this.disposed || !this.openState) return false;
    const active = this.activeEntry();
    if (active?.instance && !active.instance.controller.state().disposed) {
      active.instance.controller.showNoticeToast(message, long);
      return true;
    }
    this.showDrawerToast(message, long);
    return true;
  }

  activeShellSummary(): Readonly<{ id: string; label: string; realm: string }> | undefined {
    const active = this.activeEntry();
    if (this.disposed || !active?.instance || active.instance.controller.state().disposed || active.provisional || !active.summary) {
      return undefined;
    }
    const idx = this.entryNumber(active.id);
    return Object.freeze({
      id: active.id,
      label: this.entries.length > 1 ? `Quick shell #${idx}` : "Quick shell",
      realm: active.summary.realm,
    });
  }

  stageComposerText(
    text: string,
    opts?: Readonly<{ focus?: boolean; beforeFocus?: () => void; placement?: "block" | "inline" }>,
  ): ReviewComposerStageResult {
    const active = this.activeEntry();
    if (this.disposed || !active?.instance || active.instance.controller.state().disposed) return "unavailable";
    return active.instance.controller.stageComposerText(text, opts);
  }

  /** The active pane, if it is an attached shell that this page controls. */
  private insertEntry(): QuickShellEntry | undefined {
    const entry = !this.disposed && this.openState ? this.activeEntry() : undefined;
    return entry && !entry.provisional && entry.controlReady && this.isAttached(entry)
      && entry.instance!.controller.capabilityMode() === "control" ? entry : undefined;
  }

  /** A shell can move to another workspace along with its draft, so its id alone does not name the place. */
  private insertScope(entry: QuickShellEntry): string {
    return `${this.workspaceScope ?? ""}\0${entry.id}`;
  }

  /** Where an agent reference goes from here. While split, that is the ringed pane. */
  activeInsertTarget(): AgentInsertTarget | undefined {
    const entry = this.insertEntry();
    if (!entry) return undefined;
    const source = entry.instance!.controller.activeSource();
    return Object.freeze({ realm: entry.targetRealm, ...(source ? { source } : {}), scope: this.insertScope(entry) });
  }

  /** Puts text into the Composer of the active pane, but only if that still is the shell, and the workspace, it was meant for. */
  insertIntoActiveComposer(
    text: string,
    expectedScope: string,
    opts?: Readonly<{ placement?: "block" | "inline"; beforeFocus?: () => void }>,
  ): AgentRefInsertResult {
    const entry = this.insertEntry();
    if (!entry || this.insertScope(entry) !== expectedScope) return "target_changed";
    return entry.instance!.controller.stageComposerText(text, {
      focus: true,
      placement: opts?.placement ?? "inline",
      ...(opts?.beforeFocus ? { beforeFocus: opts.beforeFocus } : {}),
    });
  }

  /**
   * Tells later whether the focus went elsewhere since now. A shell that took a
   * while to list, create or attach must not pull it back from there.
   */
  watchFocus(): () => boolean {
    const before = this.focusDepartures;
    return () => this.focusDepartures === before;
  }

  private engage(): void {
    if (this.openState) this.options.onEngaged?.();
  }

  private setControlReady(entry: QuickShellEntry, ready: boolean): void {
    if (Boolean(entry.controlReady) === ready) return;
    entry.controlReady = ready;
    // An open Agents menu offers Insert from now on, or no longer.
    if (!this.disposed && entry === this.activeEntry()) this.emitState();
  }

  private visibleAgentFor(shell: EphemeralShellSummary | undefined): SessionAgentOccupant | null {
    return isAgentOccupantEnabled(shell?.agent, this.agentPrefs) ? (shell?.agent ?? null) : null;
  }

  private schedulePostLaunchDiscovery(delayMs = 2_500): void {
    if (this.disposed) return;
    if (this.postLaunchDiscoveryTimer !== undefined) {
      clearTimeout(this.postLaunchDiscoveryTimer);
    }
    this.postLaunchDiscoveryTimer = setTimeout(() => {
      this.postLaunchDiscoveryTimer = undefined;
      if (!this.disposed && this.entries.length > 0) {
        void this.refreshDiscovery();
      }
    }, delayMs);
  }

  private resolveNewAgentMenuContext(): Readonly<{
    target?: EphemeralTarget;
    mode: "based_on_live" | "fresh";
    sourceBinding?: string;
    expectedCwd?: string;
    cwdHint: string;
    cwdTitle: string;
  }> {
    const source = this.options.getSourceContext?.();
    if (source?.sourceBinding && source.realm) {
      const sourceTarget = this.targets.find((t) => t.realm === source.realm && (!source.server || t.server === source.server))
        ?? this.targets.find((t) => t.realm === source.realm);
      if (sourceTarget) {
        const expectedCwd = !source.panePathLossy && source.panePath ? source.panePath : undefined;
        return Object.freeze({
          target: sourceTarget,
          mode: "based_on_live" as const,
          sourceBinding: source.sourceBinding,
          ...(expectedCwd ? { expectedCwd } : {}),
          cwdHint: expectedCwd ? formatEphemeralPath(expectedCwd) : "focused pane dir",
          cwdTitle: source.panePath ? `Starts in ${source.panePath}` : "Starts in focused pane directory",
        });
      }
    }
    const picked = this.pickLaunchTarget();
    const fallbackTarget = picked
      ? this.targets.find((t) => t.realm === picked.realm && t.server === picked.server) ?? this.targets[0]
      : this.targets[0];
    return Object.freeze({
      ...(fallbackTarget ? { target: fallbackTarget } : {}),
      mode: "fresh" as const,
      cwdHint: "default dir",
      cwdTitle: "Starts in broker default directory",
    });
  }

  /**
   * Opens the Quick Shell drawer and selects the ephemeral shell matching
   * `draftScope`. When `opts.openKeep` is set, opens that tab's Keep/Promote
   * bar directly.
   *
   * A shell of another workspace moves here only if the operator was told so:
   * `opts.movesFrom` is the scope that its row named. Otherwise the shell stays
   * where it is, a notice names its workspace, and choosing it again moves it.
   * `opts.takesFocus` is false if the operator went elsewhere before this call.
   */
  async focusShellByDraftScope(
    draftScope: string,
    opts?: Readonly<{ openKeep?: boolean; movesFrom?: string; takesFocus?: boolean; beforeFocus?: () => void }>,
  ): Promise<boolean> {
    if (this.disposed || !draftScope) return false;
    let staysIn: string | undefined;
    opts?.beforeFocus?.();
    const stays = opts?.takesFocus === false ? () => false : this.watchFocus();
    await this.open({ autoCreate: false, takesFocus: stays() });
    if (this.disposed) return false;
    const locate = async (): Promise<QuickShellEntry | undefined> => {
      const local = this.entries.find((e) => e.id === draftScope);
      if (local) return local;
      const other = this.otherScopeShells.find((s) => s.draftScope === draftScope);
      if (other) {
        const move = `${draftScope}\0${other.workspaceScope}`;
        if (other.workspaceScope !== opts?.movesFrom && this.announcedMove !== move) {
          this.announcedMove = move;
          staysIn = other.workspaceScope === "standalone" ? "the standalone terminal"
            : other.workspaceScope?.startsWith("scratch:") ? "a scratch workspace"
              : this.options.resolveWorkspaceScopeLabel?.(other.workspaceScope ?? "") ?? "another workspace";
          return undefined;
        }
        this.announcedMove = undefined;
        await this.moveOtherShellHere(other, stays);
        if (this.disposed) return undefined;
        return this.entries.find((e) => e.id === draftScope);
      }
      return undefined;
    };
    let entry: QuickShellEntry | undefined = this.entries.find((e) => e.id === draftScope);
    if (!entry && !this.disposed) {
      // Refresh discovery before deciding whether to move a shell from another
      // workspace so a stale cache on this device can never pull back a shell
      // that another device moved elsewhere.
      await this.refreshDiscoveryFresh();
      if (this.disposed) return false;
      entry = await locate();
    }
    if (!entry) {
      if (this.entries.length === 0) {
        this.closeAndReset(false);
      }
      this.notifyToast(staysIn
        ? `That quick shell belongs to ${staysIn}. Choose it again to move it here.`
        : "That quick shell is no longer running.");
      return false;
    }
    await this.selectEntry(entry.id, !opts?.openKeep && stays(), stays());
    if (this.disposed) return false;
    if (opts?.openKeep && !this.keepOpen) {
      this.toggleKeepBar(stays());
    }
    return true;
  }

  /**
   * Opens or launches an idle Quick Shell with an empty Composer draft strictly
   * inside `targetRealm` (when specified) and stages a command into its
   * Composer for review without auto-executing. Returns:
   * - `"staged"` when the command was staged in the target realm's Quick Shell,
   * - `"unavailable"` when `targetRealm` has no ephemeral shell target (without
   *   closing the caller's overlay), or
   * - `"failed"` when the overlay closed to open/launch Quick Shell but launch
   *   or staging did not complete (so caller can notify via visible toast).
   */
  async openAndStageCommand(
    command: string,
    targetRealm?: string,
    beforeFocus?: () => void,
  ): Promise<"staged" | "unavailable" | "failed"> {
    if (this.disposed || !command) return "unavailable";
    if (this.targets.length === 0) {
      try {
        const listed = await listEphemeralShells(this.fetcher);
        if (this.disposed) return "unavailable";
        this.reconcileServerState(listed, { fromDiscovery: false });
      } catch {
        return "unavailable";
      }
    }
    const matchedTarget = targetRealm
      ? this.targets.find((t) => t.realm === targetRealm)
      : this.targets[0];
    if (!matchedTarget) return "unavailable";

    beforeFocus?.();
    const wasOpen = this.openState;
    this.prefs = this.readPrefs();
    if (!wasOpen) {
      this.activeDock = this.options.resolveOpenDock?.(this.prefs.dock) ?? this.prefs.dock;
      this.applyGeometry();
    }
    this.showSurface();
    const stays = this.watchFocus();
    if (this.workspaceScope) {
      this.openByScope.set(this.workspaceScope, true);
    }

    // Reuse ONLY an idle shell in the exact target realm whose Composer draft
    // is empty; never append onto an existing draft or hijack a busy shell.
    const isReusableIdleEmpty = (entry: QuickShellEntry | undefined): entry is QuickShellEntry => {
      if (!entry || entry.provisional) return false;
      if (entry.targetRealm !== matchedTarget.realm) return false;
      if (entry.state === "blocked" || entry.state === "unreachable") return false;
      if (entry.summary?.busy === true) return false;
      const draft = entry.paneHost.querySelector<HTMLTextAreaElement>(".attachment-page__composer-textarea")?.value ?? "";
      return draft.trim() === "";
    };
    const active = this.activeEntry();
    const matchingEntry = isReusableIdleEmpty(active)
      ? active
      : this.entries.find((e) => isReusableIdleEmpty(e));

    let capturedEntryId: string | undefined;
    if (matchingEntry) {
      capturedEntryId = matchingEntry.id;
      if (matchingEntry.instance && !matchingEntry.instance.controller.state().disposed) {
        this.activate(matchingEntry.id);
        this.claimUnscopedEntriesForCurrentScope();
        this.emptyPanel.hidden = true;
        this.applyActiveEntryPresentation(false);
        this.renderTabs();
        this.syncControls();
        this.emitState();
      } else {
        await this.selectEntry(matchingEntry.id, false);
      }
    } else {
      capturedEntryId = await this.launchNew(false, matchedTarget);
    }

    if (this.disposed || !capturedEntryId) return "failed";
    const ready = this.entries.find((e) => e.id === capturedEntryId);
    if (!ready || ready.targetRealm !== matchedTarget.realm || !ready.instance || ready.instance.controller.state().disposed) {
      return "failed";
    }
    const currentDraft = ready.paneHost.querySelector<HTMLTextAreaElement>(".attachment-page__composer-textarea")?.value ?? "";
    if (currentDraft.trim() !== "") return "failed";
    const stillFocusedHere = this.openState && this.entries.includes(ready) && this.activeId === ready.id;
    if (stillFocusedHere) {
      this.applyActiveEntryPresentation(false);
      this.renderTabs();
    }
    const staged = ready.instance.controller.stageComposerText(command, { focus: stillFocusedHere && stays() });
    return staged === "staged_durable" || staged === "staged_ephemeral" ? "staged" : "failed";
  }

  /**
   * Launches a brand-new ephemeral Quick Shell for an agent (`claude`, `codex`,
   * or `antigravity`). Never reuses an existing shell.
   *
   * Safety invariants:
   * - `based_on_past` ALWAYS stages `cd -- '<pastCwd>' && <cmd>` in Composer.
   * - `based_on_live` auto-sends ONLY a bare validated command word when the
   *   newly created shell's returned `panePath` is lossless and matches
   *   `expectedCwd`; otherwise it stages in Composer and warns via toast.
   * - `fresh` auto-sends the bare validated command word once control is ready,
   *   falling back to Composer staging if control does not settle in time.
   */
  async launchEphemeralAgent(
    req: EphemeralAgentLaunchRequest,
    beforeFocus?: () => void,
  ): Promise<EphemeralAgentLaunchOutcome> {
    if (this.disposed) return "unavailable";
    if (this.busyAction) {
      this.notifyToast("Another quick shell action is in progress.");
      return "failed";
    }
    if (this.targets.length === 0) {
      try {
        const listed = await listEphemeralShells(this.fetcher);
        if (this.disposed) return "unavailable";
        this.reconcileServerState(listed, { fromDiscovery: false });
      } catch {
        return "unavailable";
      }
    }
    const matchedTarget = req.realm
      ? (this.targets.find((t) => t.realm === req.realm && (!req.server || t.server === req.server))
        ?? this.targets.find((t) => t.realm === req.realm))
      : this.pickLaunchTarget();
    if (!matchedTarget) return "unavailable";

    const cmdWord = effectiveAgentLaunchCommand(this.agentPrefs, req.provider);
    let pastCommand: string | undefined;
    if (req.mode === "based_on_past") {
      const built = buildBasedOnPastAgentCommand({
        provider: req.provider,
        ...(req.pastCwd ? { launchCwd: req.pastCwd } : {}),
        commandWord: cmdWord,
      });
      if (!built.ok) {
        this.notifyToast(built.reason);
        return "failed";
      }
      pastCommand = built.command;
    }

    beforeFocus?.();
    const wasOpen = this.openState;
    this.prefs = this.readPrefs();
    if (!wasOpen) {
      this.activeDock = this.options.resolveOpenDock?.(this.prefs.dock) ?? this.prefs.dock;
      this.applyGeometry();
    }
    this.showSurface();
    const stays = this.watchFocus();
    if (this.workspaceScope) {
      this.openByScope.set(this.workspaceScope, true);
    }

    const sourceOverride = req.mode === "based_on_live"
      ? (req.sourceBinding
        ? { sourceBinding: req.sourceBinding }
        : req.sourceAliasHandle
          ? { sourceAliasHandle: req.sourceAliasHandle }
          : req.sourceAgent
            ? { sourceAgent: req.sourceAgent }
            : { skipSourceBinding: true })
      : { skipSourceBinding: true };

    const createdId = await this.launchNew(
      this.shouldAutoFocusTerminal(),
      { realm: matchedTarget.realm, server: matchedTarget.server },
      sourceOverride,
    );
    if (this.disposed || !createdId) return "failed";
    const entry = this.entries.find((e) => e.id === createdId);
    if (!entry || !entry.summary || !entry.instance || entry.instance.controller.state().disposed) {
      return "failed";
    }

    const stageFallback = (command: string, toastMessage?: string): "staged" | "failed" => {
      if (this.disposed || !entry.instance || entry.instance.controller.state().disposed) return "failed";
      const stillFocusedHere = this.openState && this.entries.includes(entry) && this.activeId === entry.id;
      if (stillFocusedHere) {
        this.applyActiveEntryPresentation(false);
        this.renderTabs();
      }
      const staged = entry.instance.controller.stageComposerText(command, { focus: stillFocusedHere && stays() });
      if (toastMessage) this.notifyToast(toastMessage);
      return staged === "staged_durable" || staged === "staged_ephemeral" ? "staged" : "failed";
    };

    if (req.mode === "based_on_past" && pastCommand) {
      return stageFallback(pastCommand, stagedPastAgentToast(this.isCoarsePointer()));
    }

    if (req.mode === "based_on_live") {
      const expectedNorm = req.expectedCwd ? normalizeComparablePath(req.expectedCwd) : "";
      const actualNorm = entry.summary.panePath ? normalizeComparablePath(entry.summary.panePath) : "";
      const dirVerified = Boolean(expectedNorm) && !entry.summary.panePathLossy && Boolean(actualNorm) && actualNorm === expectedNorm;
      if (!dirVerified) {
        if (entry.summary.sourceApplied === true && !entry.summary.panePathLossy && actualNorm) {
          // Broker applied the source pane's live CWD (our cached expectedCwd
          // was stale after a cd). Never stage a `cd` back to the stale dir!
          const actualShort = formatEphemeralPath(entry.summary.panePath) || entry.summary.panePath!;
          return stageFallback(
            cmdWord,
            `Source pane is now in ${actualShort} — staged ${cmdWord} in Composer to confirm.`,
          );
        }
        const safeCd = req.expectedCwd
          ? buildBasedOnPastAgentCommand({ provider: req.provider, launchCwd: req.expectedCwd, commandWord: cmdWord })
          : undefined;
        const stagedCmd = safeCd?.ok ? safeCd.command : cmdWord;
        const msg = expectedNorm
          ? `New shell opened in a different directory — staged ${cmdWord} in Composer instead of auto-running.`
          : `Could not verify target directory — staged ${cmdWord} in Composer instead of auto-running.`;
        return stageFallback(stagedCmd, msg);
      }
    }

    if (entry.controlReady) {
      if (entry.instance.controller.submitLaunchCommandWord(cmdWord)) {
        this.schedulePostLaunchDiscovery();
        return "launched";
      }
      return stageFallback(cmdWord, `Couldn't auto-send ${cmdWord} — staged in Composer.`);
    }

    return await new Promise<"launched" | "staged" | "failed">((resolve) => {
      this.cancelPendingAutoSend(entry);
      const timer = setTimeout(() => {
        if (entry.pendingControlAutoSend?.timer !== timer) return;
        entry.pendingControlAutoSend = undefined;
        const res = stageFallback(cmdWord, `Quick shell took too long to connect — staged ${cmdWord} in Composer.`);
        resolve(res);
      }, 6_000);
      entry.pendingControlAutoSend = { commandWord: cmdWord, timer, resolve, stays };
    });
  }

  private async launchEphemeralAgentFromCurrentContext(provider: EphemeralLaunchProvider): Promise<EphemeralAgentLaunchOutcome> {
    const ctx = this.resolveNewAgentMenuContext();
    if (!ctx.target) {
      this.notifyToast("Quick shell is unavailable on this host.");
      return "unavailable";
    }
    const outcome = await this.launchEphemeralAgent({
      provider,
      mode: ctx.mode,
      realm: ctx.target.realm,
      server: ctx.target.server,
      ...(ctx.sourceBinding ? { sourceBinding: ctx.sourceBinding } : {}),
      ...(ctx.expectedCwd ? { expectedCwd: ctx.expectedCwd } : {}),
    });
    if (outcome === "unavailable") {
      this.notifyToast(`Quick shell is unavailable in ${ctx.target.realm}.`);
    }
    return outcome;
  }

  private cancelPendingAutoSend(entry: QuickShellEntry): void {
    const pending = entry.pendingControlAutoSend;
    if (!pending) return;
    entry.pendingControlAutoSend = undefined;
    clearTimeout(pending.timer);
    pending.resolve("failed");
  }

  setTargets(targets: readonly EphemeralTarget[]): void {
    // Merge discovered maxSessions metadata into updated target list without dropping caps.
    this.targets = Object.freeze(targets.map((t) => {
      const meta = this.serverMeta.get(`${t.realm}\0${t.server}`);
      const maxSessions = t.maxSessions ?? meta?.maxSessions;
      return Object.freeze({
        realm: t.realm,
        displayName: t.displayName,
        server: t.server,
        ...(maxSessions !== undefined ? { maxSessions } : {}),
      });
    }));
    const validKeys = new Set(this.targets.map((t) => `${t.realm}\0${t.server}`));
    if (!validKeys.has(this.selectedTargetKey)) {
      this.selectedTargetKey = this.targets[0] ? `${this.targets[0].realm}\0${this.targets[0].server}` : "";
    }
    this.renderTabs();
    this.renderRealmMenu();
    this.syncControls();
  }

  private activeEntry(): QuickShellEntry | undefined {
    if (this.activeId) {
      const exact = this.entries.find((e) => e.id === this.activeId);
      if (exact) return exact;
    }
    return this.entries[0];
  }

  private isAttached(entry: QuickShellEntry): boolean {
    return Boolean(entry.instance && !entry.instance.controller.state().disposed);
  }

  private orderedEntryIds(): string[] {
    return this.entries.map((e) => e.id);
  }

  private slotActiveEntry(slot: QuickShellSlotRecord): QuickShellEntry | undefined {
    return this.entries.find((e) => e.id === slot.activeId)
      ?? slot.members.map((id) => this.entries.find((e) => e.id === id)).find(Boolean);
  }

  private paneLabel(entry: QuickShellEntry): string {
    return entry.provisional ? "Starting\u2026" : `${this.entryNumber(entry.id)} \u00b7 ${entry.tabLabelEl.textContent ?? ""}`;
  }

  private slotLabel(slot: QuickShellSlotRecord): string {
    const active = this.slotActiveEntry(slot);
    if (!active) return slot.id;
    const base = this.paneLabel(active);
    return slot.members.length > 1 ? `${base} (+${slot.members.length - 1})` : base;
  }

  /** The direction in which a drawer at this edge has the most room. */
  private dockDirection(): SplitDirection {
    return isVerticalEdgeDock(this.activeDock) ? "row" : "column";
  }

  private hostSize(): DrawerSize | undefined {
    if (!this.openState) return undefined;
    const { width, height } = this.terminalHost.getBoundingClientRect();
    return width > 0 && height > 0 ? { width, height, touch: this.isCoarsePointer() } : undefined;
  }

  private splitShown(): boolean {
    return Boolean(this.slotState && !this.solo && this.fit !== "single" && !this.phoneFullScreen);
  }

  /** The arrangement as the drawer has room for it. */
  private fittingTree(): WorkspaceNode | undefined {
    const tree = this.slotState?.tree;
    return tree && this.fit === "flipped" ? flipLayout(tree) : tree;
  }

  /** The shells currently displayed on screen, in reading order. */
  private visibleEntries(): QuickShellEntry[] {
    const active = this.activeEntry();
    if (!active) return [];
    if (!this.slotState || !this.splitShown()) return [active];
    const shown = visibleShellIds(this.slotState)
      .map((id) => this.entries.find((e) => e.id === id))
      .filter((entry): entry is QuickShellEntry => entry !== undefined);
    return shown.includes(active) ? shown : [active];
  }

  /** Changes the split slot arrangement. Undefined means single-slot mode. */
  private setSlotState(next: QuickShellSlotState | undefined, arranged = this.arranged): void {
    const prevActiveId = this.activeId;
    this.slotState = next;
    this.arranged = Boolean(next) && arranged;
    if (!next) this.solo = false;
    else this.activeId = activeShellOf(next);
    if (this.activeId !== prevActiveId && !this.promoting) this.closeKeepBar();
    // A new layout needs no slack to show: nothing gave way to a smaller one yet.
    this.fitShape = "";
    this.refit();
  }

  /** Marks every currently visible dormant shell as previewed so arrangement actions never cause unsolicited attachment. */
  private markVisibleDormantPreviewed(): void {
    for (const shown of this.visibleEntries()) {
      if (!this.isAttached(shown) && !shown.provisional) {
        this.previewedIds.add(shown.id);
        if (shown.paneHost.childElementCount === 0) this.ensureUnattachedPaneState(shown);
      }
    }
  }

  /** Finds out what the drawer has room for, and tells whether that changed. */
  private refit(): boolean {
    this.alignPair();
    const size = this.hostSize();
    if (!size || this.phoneFullScreen) return false;
    const tree = this.slotState?.tree ?? pairLayout("p1", "p2", this.dockDirection(), QUICK_SHELL_DEFAULT_SPLIT_PCT);
    const shape = layoutShape(tree, false);
    const fit = chooseFit(tree, size, shape === this.fitShape ? this.fit : "tree");
    const changed = fit !== this.fit;
    this.fit = fit;
    this.fitShape = shape;
    return changed;
  }

  private alignPair(): void {
    if (this.slotState && !this.arranged) {
      this.slotState = alignPairSlots(this.slotState, this.dockDirection(), this.prefs.splitPct ?? QUICK_SHELL_DEFAULT_SPLIT_PCT);
    }
  }

  /**
   * Makes a shell the active one. In split mode, selects it inside its owning
   * slot (or adds a newly created shell to the active slot).
   */
  private activate(id: string): void {
    if (this.slotState) {
      if (slotOfShell(this.slotState, id)) {
        this.slotState = selectShellInSlots(this.slotState, id);
      } else {
        const reconciled = reconcileSlots(this.slotState, this.orderedEntryIds(), {
          newShellSlotId: this.slotState.activeSlotId,
          preferActiveShellId: id,
        });
        if (reconciled) this.slotState = reconciled;
        else this.setSlotState(undefined);
      }
    }
    this.activeId = id;
  }

  /** Keeps slot ownership synchronized with `this.entries`. Collapses empty slots cleanly. */
  private normalizeSplit(): void {
    if (!this.slotState) return;
    const reconciled = reconcileSlots(this.slotState, this.orderedEntryIds(), {
      ...(this.activeId && this.entries.some((e) => e.id === this.activeId) ? { preferActiveShellId: this.activeId } : {}),
    });
    if (!reconciled) {
      const liveSet = new Set(this.orderedEntryIds());
      if (!this.activeId || !liveSet.has(this.activeId)) {
        const survivingActive = orderedSlots(this.slotState)
          .map((slot) => slot.activeId)
          .find((id) => liveSet.has(id))
          ?? orderedSlots(this.slotState)
            .flatMap((slot) => slot.members)
            .find((id) => liveSet.has(id));
        if (survivingActive) this.activeId = survivingActive;
      }
      this.setSlotState(undefined);
      return;
    }
    if (reconciled !== this.slotState) {
      const treeChanged = layoutShape(reconciled.tree) !== layoutShape(this.slotState.tree);
      this.slotState = reconciled;
      if (treeChanged) {
        this.fitShape = "";
        this.refit();
      }
    }
    const nextActive = activeShellOf(this.slotState);
    if (nextActive !== this.activeId) {
      this.solo = false;
      this.closeKeepBar();
      this.activeId = nextActive;
      this.markVisibleDormantPreviewed();
      const activeEntry = this.entries.find((e) => e.id === nextActive);
      if (activeEntry && !activeEntry.provisional) this.setActiveHintForScope(nextActive);
    }
  }

  /**
   * Moves the designation to the pane that has the focus. Never moves the focus
   * itself: the dictation bar calls this before it places its own.
   */
  private designate(id: string): void {
    if (this.activeId === id || !this.splitShown() || !this.slotState) return;
    const owner = slotOfShell(this.slotState, id);
    if (!owner || owner.activeId !== id) return;
    this.closeKeepBar();
    this.slotState = selectShellInSlots(this.slotState, id);
    this.activeId = id;
    if (!this.activeEntry()?.provisional) this.setActiveHintForScope(id);
    this.syncSplitLayout();
    this.cancelSiblingDictation();
    this.renderTabs();
    this.syncControls();
    this.emitState();
  }

  private cancelSiblingDictation(): void {
    const active = this.activeEntry();
    for (const entry of this.visibleEntries()) {
      if (entry !== active) entry.instance?.controller.cancelDictation();
    }
  }

  private toggleSplit(): void {
    const active = this.activeEntry();
    if (!active || this.fit === "single") return;
    if (this.slotState) {
      // A layout that the operator arranged (or parked with "Only this pane") comes
      // back on the next press; a plain Split pair is rebuilt fresh.
      if (this.solo || this.arranged) this.solo = !this.solo;
      else this.setSlotState(undefined);
      this.markVisibleDormantPreviewed();
      this.presentArrangement();
      return;
    }
    const partner = this.partnerOf(active);
    if (active.provisional || !partner) return;
    const pair = createPairSlots(
      this.orderedEntryIds(),
      active.id,
      partner.id,
      this.dockDirection(),
      QUICK_SHELL_DEFAULT_SPLIT_PCT,
      "second",
    );
    if (!pair) return;
    this.setSlotState(pair, false);
    this.markVisibleDormantPreviewed();
    this.showArrival(partner);
  }

  /** The shell that shows beside another one. An attached shell shows at once. A paused
   * one offers Attach instead of taking its session over from another tab or device. */
  private partnerOf(entry: QuickShellEntry): QuickShellEntry | undefined {
    const from = this.entries.indexOf(entry);
    const others = [...this.entries.slice(from + 1), ...this.entries.slice(0, from)].filter((other) => !other.provisional);
    return others.find((other) => this.isAttached(other)) ?? others[0];
  }

  /** Makes a shell on screen the active one without attaching it: a paused shell waits for its button. */
  private showArrival(entry: QuickShellEntry): void {
    if (this.isAttached(entry)) this.previewedIds.delete(entry.id);
    else this.previewedIds.add(entry.id);
    this.switchActive(entry);
    this.engage();
    this.emptyPanel.hidden = true;
    this.ensureUnattachedPaneState(entry);
    this.presentArrangement();
  }

  private switchActive(entry: QuickShellEntry): void {
    if (this.activeId !== entry.id) this.closeKeepBar();
    this.activate(entry.id);
    if (!entry.provisional) this.setActiveHintForScope(entry.id);
  }

  /** Shows a changed set of shells. Typing in the one that stays goes on undisturbed. */
  private presentArrangement(): void {
    const active = this.activeEntry();
    const focused = this.win.document.activeElement;
    const inSlotMenu = Boolean(focused instanceof Element && focused.closest(".persea-quick-shell__slot-menu"));
    const typing = Boolean(active?.paneHost.contains(focused)) && !inSlotMenu;
    const mayFocus = !this.keepOpen && !typing;
    const autoFocus = this.shouldAutoFocusTerminal();
    this.applyActiveEntryPresentation(mayFocus && autoFocus);
    if (mayFocus && active && !this.isAttached(active)) {
      // Keys must not stay on any other terminal (including an underlying
      // workspace pane) or on a paused tab button where Space/Enter would
      // attach it. The notice panel of the paused pane takes them instead.
      active.paneHost.querySelector<HTMLElement>(".persea-quick-shell__pane-state")?.focus({ preventScroll: true });
    } else if (mayFocus && !autoFocus) {
      // A tablet leaves the terminal alone, but its keyboard's Escape still belongs to unresolved dictation.
      active?.instance?.controller.composerKeepsFocus();
    }
    this.renderTabs();
    this.syncControls();
    this.emitState();
  }

  /** Updates the split arrangement in place without moving focus out of an active terminal. */
  private rearrange(next: QuickShellSlotState): void {
    this.setSlotState(next, true);
    this.markVisibleDormantPreviewed();
    this.applyActiveEntryPresentation(false);
    this.renderTabs();
    this.syncControls();
    this.emitState();
  }

  /** Exchanges two slots, preserving each slot's tabs and active shell. */
  private swapTwoSlots(oneSlotId: string, otherSlotId: string): void {
    if (!this.slotState) return;
    const one = this.slotState.slots.get(oneSlotId);
    const other = this.slotState.slots.get(otherSlotId);
    if (!one || !other) return;
    this.slotState = swapSlots(this.slotState, oneSlotId, otherSlotId);
    this.syncSplitLayout();
    this.renderTabs();
    this.announce(`Swapped ${this.slotLabel(one)} with ${this.slotLabel(other)}`);
  }

  private movedSlotState(slotId: string, toward: MoveDirection): QuickShellSlotState | undefined {
    if (!this.splitShown() || !this.slotState) return undefined;
    const size = this.hostSize();
    const fitting = this.fittingTree();
    if (!size || !fitting) return undefined;
    const baseState: QuickShellSlotState = fitting === this.slotState.tree
      ? this.slotState
      : Object.freeze({ ...this.slotState, tree: fitting });
    const next = moveSlotInDirection(baseState, slotId, toward);
    return next && layoutFits(next.tree, size) ? next : undefined;
  }

  private moveSlot(slotId: string, toward: MoveDirection): void {
    const slot = this.slotState?.slots.get(slotId);
    if (!slot) return;
    const next = this.movedSlotState(slotId, toward);
    const word = MOVES.find((move) => move.toward === toward)!.word;
    if (next) this.rearrange(next);
    this.announce(next ? `Moved ${this.slotLabel(slot)} ${word}` : `${this.slotLabel(slot)} cannot move ${word}`);
  }

  private showSlotAlone(slotId: string): void {
    const slot = this.slotState?.slots.get(slotId);
    const entry = slot ? this.slotActiveEntry(slot) : undefined;
    if (!this.slotState || !entry) return;
    if (!this.isAttached(entry) && !entry.provisional) {
      this.previewedIds.add(entry.id);
    }
    this.switchActive(entry);
    this.solo = true;
    this.markVisibleDormantPreviewed();
    this.presentArrangement();
  }

  /**
   * A click on the free part of a slot's bar makes that slot active, as a click
   * in its terminal does, preserving any active text selection.
   */
  private activateSlot(slotId: string): void {
    const slot = this.slotState?.slots.get(slotId);
    const entry = slot ? this.slotActiveEntry(slot) : undefined;
    if (!entry || !this.visibleEntries().includes(entry)) return;
    this.closePopovers();
    this.designate(entry.id);
    this.engage();
    const doc = this.win.document;
    if (entry.paneHost.contains(doc.activeElement) || !this.shouldAutoFocusTerminal()) return;
    const selection = doc.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      this.focusTerminal();
      return;
    }
    const range = selection.getRangeAt(0).cloneRange();
    if (!entry.paneFocusEl.isConnected) entry.paneHost.prepend(entry.paneFocusEl);
    entry.paneFocusEl.focus({ preventScroll: true });
    if (selection.isCollapsed) {
      selection.removeAllRanges();
      selection.addRange(range);
    }
  }

  /** Folds all tabs of a slot into its neighbour and closes the slot (no shell is scrapped). */
  private closeSlot(slotId: string): void {
    if (!this.slotState) return;
    const out = closeSlotToNeighbour(this.slotState, slotId, this.orderedEntryIds());
    this.applySlotEditOutcome(out, { arrange: true });
  }

  private applySlotEditOutcome(
    outcome: SlotEditOutcome,
    opts?: Readonly<{ arrange?: boolean; arriveEntry?: QuickShellEntry; announce?: string }>,
  ): boolean {
    if (outcome.kind === "invalid") return false;
    if (outcome.nextOrder) {
      const byId = new Map(this.entries.map((entry) => [entry.id, entry]));
      const nextSettled = outcome.nextOrder
        .map((id) => byId.get(id))
        .filter((entry): entry is QuickShellEntry => Boolean(entry && !entry.provisional));
      const provisional = this.entries.filter((entry) => entry.provisional);
      this.entries = [...nextSettled, ...provisional];
      this.tabOrders.set(this.currentScopeKey(), nextSettled.map((e) => e.id));
    }
    if (outcome.kind === "single") {
      if (outcome.keepWaitingSlots && this.slotState) {
        if (slotOfShell(this.slotState, outcome.activeId)) {
          this.slotState = selectShellInSlots(this.slotState, outcome.activeId);
        }
      } else {
        this.setSlotState(undefined);
      }
      const nextActive = this.entries.find((e) => e.id === outcome.activeId);
      if (nextActive) this.showArrival(nextActive);
      else this.presentArrangement();
    } else {
      this.solo = false;
      this.setSlotState(outcome.state, opts?.arrange ?? this.arranged);
      this.markVisibleDormantPreviewed();
      const activeEntry = this.entries.find((e) => e.id === activeShellOf(outcome.state));
      const ensureVisible = opts?.arriveEntry ?? activeEntry;
      if (ensureVisible && !this.isAttached(ensureVisible) && !ensureVisible.provisional) {
        this.previewedIds.add(ensureVisible.id);
        this.ensureUnattachedPaneState(ensureVisible);
      }
      if (activeEntry && !activeEntry.provisional) this.setActiveHintForScope(activeEntry.id);
      this.presentArrangement();
    }
    if (opts?.announce) this.announce(opts.announce);
    return true;
  }

  /** Effective split state matching the drawer's current orientation (normal or flipped). */
  private effectiveSlotState(): QuickShellSlotState | undefined {
    if (!this.slotState) return undefined;
    const tree = this.fittingTree();
    if (!tree) return undefined;
    return tree === this.slotState.tree ? this.slotState : Object.freeze({ ...this.slotState, tree });
  }

  /** Computes the resulting edit for a tab or slot drag onto a target slot zone. */
  private evaluateDragDrop(
    drag: Pick<QuickShellPaneDrag, "kind" | "id" | "slotId">,
    targetSlotId: string,
    zone: DockZone,
  ): SlotEditOutcome {
    const ordered = this.orderedEntryIds();
    const effective = this.splitShown() ? this.effectiveSlotState() : undefined;
    if (drag.kind === "slot") {
      if (!effective || !drag.slotId) return { kind: "invalid" };
      return dropSlotOnSlot(effective, ordered, drag.slotId, targetSlotId, zone);
    }
    const entry = this.entries.find((candidate) => candidate.id === drag.id);
    if (!entry) return { kind: "invalid" };
    // Waiting split layout (either parked via Solo or hidden because the drawer
    // shrank to `fit === "single"`): preserve the waiting layout rather than
    // discarding it for a fresh 2-pane pair.
    const active = this.activeEntry();
    if (!effective && this.slotState) {
      if (zone === "center") {
        if (active && entry.id !== active.id) {
          return { kind: "single", activeId: entry.id, keepWaitingSlots: true };
        }
        return { kind: "invalid" };
      }
      if (active && entry.id === active.id) {
        const owner = slotOfShell(this.slotState, entry.id);
        if (owner && this.slotState.slots.size >= 2) {
          const restTree = withoutPane(this.slotState.tree, owner.id);
          if (restTree) {
            const docked = dockPane(restTree, owner.id, zone);
            const nextState = selectShellInSlots(Object.freeze({ ...this.slotState, tree: docked }), entry.id);
            return { kind: "split", state: nextState };
          }
        }
      } else if (active) {
        const activeSlot = slotOfShell(this.slotState, active.id);
        if (activeSlot) {
          return dropShellOnSlot(this.slotState, ordered, entry.id, activeSlot.id, zone, undefined, { allowSameShape: true });
        }
      }
      return { kind: "invalid" };
    }
    const partner = active ? this.partnerOf(active) : undefined;
    return dropShellOnSlot(
      effective,
      ordered,
      entry.id,
      targetSlotId,
      zone,
      active ? { activeId: active.id, ...(partner ? { partnerId: partner.id } : {}) } : undefined,
    );
  }

  private zonesForDrag(drag: Pick<QuickShellPaneDrag, "kind" | "id" | "slotId">, targetSlotId: string): readonly DockZone[] {
    const size = this.hostSize();
    if (!size || this.phoneFullScreen) return [];
    return DOCK_ZONES.filter((zone) => {
      const outcome = this.evaluateDragDrop(drag, targetSlotId, zone);
      if (outcome.kind === "invalid") return false;
      if (outcome.kind === "single") return true;
      return zone === "center" || layoutFits(outcome.state.tree, size);
    });
  }

  private refusalForDrag(drag: Pick<QuickShellPaneDrag, "kind" | "id" | "slotId">, targetSlotId: string, zone: DockZone): string {
    if (!this.splitShown() && this.liveEntryCount() < 2) return "Open another shell to split";
    if (zone === "center") {
      if (!this.splitShown()) return "Drop at an edge to split";
      return "Already in this pane";
    }
    const size = this.hostSize();
    const outcome = this.evaluateDragDrop(drag, targetSlotId, zone);
    const nextTree = outcome.kind === "split" ? outcome.state.tree : undefined;
    return REFUSALS[(size && refusalOf(nextTree, size)) ?? "full"];
  }

  private outcomeTextForDrag(drag: Pick<QuickShellPaneDrag, "kind" | "id" | "slotId">, targetSlotId: string, zone: DockZone): string {
    if (!this.splitShown()) {
      const entry = this.entries.find((e) => e.id === drag.id);
      const active = this.activeEntry();
      if (zone === "center") {
        return `In place of ${active ? this.entryNumber(active.id) : "1"}`;
      }
      if (this.slotState && entry && entry === active) {
        return `${EDGE_WORDS[zone as MoveDirection]} the others`;
      }
      const other = entry && active && entry === active ? this.partnerOf(entry) : active;
      return `${EDGE_WORDS[zone as MoveDirection]} ${other ? this.entryNumber(other.id) : "the others"}`;
    }
    const targetSlot = this.slotState?.slots.get(targetSlotId);
    const targetActive = targetSlot ? this.slotActiveEntry(targetSlot) : undefined;
    const number = targetActive ? String(this.entryNumber(targetActive.id)) : targetSlotId;
    if (zone === "center") {
      return drag.kind === "slot" ? `Combine tabs with ${number}` : `Add tab to ${number}`;
    }
    return `${EDGE_WORDS[zone]} ${number}`;
  }

  private dragOutdated(drag: QuickShellPaneDrag): boolean {
    const entry = this.entries.find((candidate) => candidate.id === drag.id);
    if (!entry) return true;
    if (drag.kind === "slot" && (!this.slotState || !drag.slotId || !this.slotState.slots.has(drag.slotId))) return true;
    if (drag.strip?.slotId && (!this.splitShown() || !this.slotState?.slots.has(drag.strip.slotId))) return true;
    if (!drag.target) return false;
    if (this.splitShown() && !this.slotState?.slots.has(drag.target.slotId)) return true;
    if (drag.target.shape === undefined) return false;
    const outcome = this.evaluateDragDrop(drag, drag.target.slotId, drag.target.zone);
    if (outcome.kind === "invalid") return true;
    const nextShape = outcome.kind === "single" ? `single:${outcome.activeId}` : slotLayoutShape(outcome.state, true);
    return nextShape !== drag.target.shape;
  }

  // --- The order of the tabs. Only their numbers follow it: no pane moves or changes size.

  private sortEntries(): void {
    this.entries.sort(tabOrderComparator(this.tabOrders.order(this.currentScopeKey()), compareEntries));
  }

  private tabsRunLeftToRight(tablistEl: HTMLElement = this.tablistEl): boolean {
    return this.win.getComputedStyle(tablistEl).direction !== "rtl";
  }

  /** The tabs that can be sorted. One that is still starting stays last. */
  private settledEntries(): QuickShellEntry[] {
    return this.entries.filter((entry) => !entry.provisional);
  }

  /** Puts a tab in front of another one, or last (single-slot global strip). */
  private moveTab(entry: QuickShellEntry, before?: QuickShellEntry): void {
    const tabs = this.settledEntries().filter((other) => other !== entry);
    if (entry.provisional || !this.entries.includes(entry)) return;
    const at = before ? tabs.indexOf(before) : -1;
    tabs.splice(at < 0 ? tabs.length : at, 0, entry);
    this.entries = [...tabs, ...this.entries.filter((other) => other.provisional)];
    this.tabOrders.set(this.currentScopeKey(), tabs.map(({ id }) => id));
    if (this.slotState) {
      this.slotState = reconcileSlots(this.slotState, this.orderedEntryIds()) ?? this.slotState;
    }
    this.presentTabOrder();
    entry.tabItemEl.scrollIntoView({ block: "nearest", inline: "nearest" });
    this.announce(`Moved ${entry.tabLabelEl.textContent ?? ""} to position ${tabs.indexOf(entry) + 1} of ${tabs.length}`);
  }

  private stepTab(entry: QuickShellEntry, step: -1 | 1, slotId?: string): void {
    if (entry.provisional) return;
    if (slotId && this.slotState) {
      const slot = this.slotState.slots.get(slotId);
      if (!slot) return;
      const settled = slot.members
        .map((id) => this.entries.find((e) => e.id === id))
        .filter((e): e is QuickShellEntry => Boolean(e && !e.provisional));
      const idx = settled.indexOf(entry);
      const to = idx + step;
      if (idx < 0 || !settled[to]) {
        this.announce(`${entry.tabLabelEl.textContent ?? ""} is already ${step < 0 ? "first" : "last"}`);
        return;
      }
      const before = step < 0 ? settled[to] : settled[to + 1];
      const out = moveShellToSlotStrip(this.slotState, this.settledEntries().map((e) => e.id), entry.id, slotId, before?.id);
      if (out.kind === "split" && out.nextOrder) {
        const byId = new Map(this.entries.map((e) => [e.id, e]));
        const nextSettled = out.nextOrder.map((id) => byId.get(id)).filter((e): e is QuickShellEntry => Boolean(e && !e.provisional));
        this.entries = [...nextSettled, ...this.entries.filter((e) => e.provisional)];
        this.tabOrders.set(this.currentScopeKey(), nextSettled.map((e) => e.id));
        this.slotState = out.state;
        this.presentTabOrder();
        entry.tabBtnEl.focus({ preventScroll: true });
        entry.tabItemEl.scrollIntoView({ block: "nearest", inline: "nearest" });
        this.announce(`Moved ${entry.tabLabelEl.textContent ?? ""} to position ${to + 1} of ${settled.length}`);
      }
      return;
    }
    const tabs = this.settledEntries();
    const to = tabs.indexOf(entry) + step;
    if (tabs[to]) this.moveTab(entry, step < 0 ? tabs[to] : tabs[to + 1]);
    else this.announce(`${entry.tabLabelEl.textContent ?? ""} is already ${step < 0 ? "first" : "last"}`);
  }

  private handleTablistKeyDown(tablistEl: HTMLElement, event: KeyboardEvent, slotId?: string): void {
    const tabs = Array.from(tablistEl.querySelectorAll<HTMLButtonElement>('button[role="tab"]'))
      .filter((t) => t.getClientRects().length > 0);
    if (tabs.length === 0) return;
    const current = tabs.findIndex((t) => t === this.win.document.activeElement);
    if (current < 0) return;
    const currentTab = tabs[current];
    const currentId = currentTab?.dataset.shellId;
    if (event.key === "Delete") {
      if (!currentId || this.busyAction) return;
      const entry = this.entries.find((e) => e.id === currentId);
      if (!entry || entry.provisional) return;
      event.preventDefault();
      event.stopPropagation();
      this.openScrapConfirmBar(undefined, currentId);
      return;
    }
    if (tabs.length < 2) return;
    const arrow = event.key === "ArrowLeft" || event.key === "ArrowRight";
    const step = (event.key === "ArrowRight") === this.tabsRunLeftToRight(tablistEl) ? 1 : -1;
    if (arrow && event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault();
      event.stopPropagation();
      const entry = this.entries.find((e) => e.id === currentId);
      if (entry) this.stepTab(entry, step, slotId);
      return;
    }
    let nextIdx = -1;
    if (arrow) nextIdx = (current + step + tabs.length) % tabs.length;
    else if (event.key === "Home") nextIdx = 0;
    else if (event.key === "End") nextIdx = tabs.length - 1;
    if (nextIdx < 0) return;
    event.preventDefault();
    event.stopPropagation();
    const targetTab = tabs[nextIdx];
    const targetId = targetTab?.dataset.shellId;
    if (targetId) {
      if (this.slotState) {
        // When a split layout is active or waiting behind solo mode, arrow keys
        // walk tabs without replacing or mutating slots; Enter or Space selects.
        targetTab?.focus({ preventScroll: true });
        targetTab?.scrollIntoView({ block: "nearest", inline: "nearest" });
      } else {
        this.focusPreviewEntry(targetId);
        const freshTab = tablistEl.querySelector<HTMLButtonElement>(`button[role="tab"][data-shell-id="${CSS.escape(targetId)}"]`);
        freshTab?.focus({ preventScroll: true });
        freshTab?.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    }
  }

  /** Shows a changed order, and the new numbers wherever a shell goes by its number. */
  private presentTabOrder(): void {
    const focused = this.win.document.activeElement;
    if (this.slotState) {
      this.slotState = reconcileSlots(this.slotState, this.orderedEntryIds()) ?? this.slotState;
    }
    this.closePaneMenu(true);
    this.renderTabs();
    this.syncDividers(this.hostSize());
    this.syncControls();
    for (const entry of this.entries) {
      const notice = entry.state === "dormant" && !entry.instance ? entry.paneHost.querySelector(".persea-quick-shell__pane-state > p") : null;
      if (notice) notice.textContent = this.pausedNotice(entry);
    }
    const kept = this.entries.find((entry) => entry.id === this.keepForm.openFor);
    if (kept) this.keepForm.retitle(this.keepTitle(kept));
    if (this.pendingScrapId) this.scrapConfirmMsg.textContent = this.scrapQuestion(this.pendingScrapId, this.pendingScrapCommand);
    const drag = this.paneDrag;
    const dragged = drag?.active && this.entries.find((entry) => entry.id === drag.id);
    if (drag && dragged) {
      if (this.dragOutdated(drag)) this.cancelPaneDrag();
      else this.showDragTarget(drag, dragged);
    }
    // A tab that moves in the document loses focus; restore it cleanly.
    if (
      focused instanceof HTMLElement
      && (this.tablistEl.contains(focused) || focused.closest(".persea-quick-shell__slot-tablist") !== null)
      && focused !== this.win.document.activeElement
    ) {
      focused.focus({ preventScroll: true });
    }
  }

  // --- Dragging a tab (reorders strip / moves between slots / splits) or a whole slot bar.

  /** Touch scrolls the tabs and uses the slot menu instead. */
  private beginTabDrag(entry: QuickShellEntry, event: PointerEvent): void {
    if (event.button !== 0 || !event.isPrimary || event.pointerType === "touch") return;
    if (!this.openState || this.phoneFullScreen || entry.provisional || this.paneDrag || this.seamDrag) return;
    this.startDragSession({ kind: "tab", id: entry.id }, event);
  }

  private beginSlotDrag(slotId: string, event: PointerEvent): void {
    if (event.button !== 0 || !event.isPrimary || event.pointerType === "touch") return;
    if (!this.openState || this.phoneFullScreen || !this.splitShown() || !this.slotState || this.paneDrag || this.seamDrag) return;
    const slot = this.slotState.slots.get(slotId);
    const active = slot ? this.slotActiveEntry(slot) : undefined;
    if (!slot || !active || active.provisional) return;
    this.startDragSession({ kind: "slot", id: active.id, slotId }, event);
  }

  private startDragSession(
    source: Readonly<{ kind: "tab" | "slot"; id: string; slotId?: string }>,
    event: PointerEvent,
  ): void {
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    this.paneDrag = {
      pointerId: event.pointerId,
      kind: source.kind,
      id: source.id,
      ...(source.slotId ? { slotId: source.slotId } : {}),
      x: event.clientX,
      y: event.clientY,
      focused: this.win.document.activeElement,
      listeners,
      active: false,
      at: { x: event.clientX, y: event.clientY },
      sorting: source.kind === "tab",
    };
    this.win.addEventListener("pointermove", (move) => this.trackPaneDrag(move), options);
    this.win.addEventListener("pointerup", (up) => { if (up.pointerId === event.pointerId) this.finishPaneDrag(); }, options);
    this.win.addEventListener("pointercancel", (gone) => { if (gone.pointerId === event.pointerId) this.endPaneDrag(); }, options);
    this.whenBrokenOff(listeners, () => this.cancelPaneDrag());
    this.win.addEventListener("resize", () => this.cancelPaneDrag(), { signal: listeners.signal });
  }

  /** Escape breaks a drag off, and so does leaving the page, where its release would be missed. */
  private whenBrokenOff({ signal }: AbortController, cancel: () => void): void {
    const doc = this.win.document;
    this.win.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      cancel();
    }, { capture: true, signal });
    this.win.addEventListener("blur", cancel, { signal });
    doc.addEventListener("visibilitychange", () => { if (doc.visibilityState === "hidden") cancel(); }, { signal });
  }

  private trackPaneDrag(event: PointerEvent): void {
    const drag = this.paneDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const entry = this.entries.find((candidate) => candidate.id === drag.id);
    if (!entry || event.buttons === 0) {
      this.endPaneDrag();
      return;
    }
    if (!drag.active) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < PANE_DRAG_THRESHOLD_PX) return;
      drag.active = true;
      this.closePopovers();
      this.element.dataset.paneDrag = "true";
      if (drag.kind === "tab") {
        entry.tabItemEl.dataset.dragSource = "true";
        const owner = this.splitShown() && this.slotState ? slotOfShell(this.slotState, entry.id) : undefined;
        if (owner && owner.members.length === 1) entry.paneHost.dataset.dragSource = "true";
      } else if (drag.slotId) {
        const slot = this.slotState?.slots.get(drag.slotId);
        const active = slot ? this.slotActiveEntry(slot) : undefined;
        if (active) active.paneHost.dataset.dragSource = "true";
      }
      if (this.splitShown() && this.slotState) {
        for (const slot of orderedSlots(this.slotState)) {
          const active = this.slotActiveEntry(slot);
          if (active) active.paneHost.toggleAttribute("data-drop-ok", this.zonesForDrag(drag, slot.id).length > 0);
        }
      } else {
        for (const onto of this.visibleEntries()) {
          onto.paneHost.toggleAttribute("data-drop-ok", this.zonesForDrag(drag, "single").length > 0);
        }
      }
      const ghostTitle = drag.kind === "slot" && drag.slotId && this.slotState?.slots.get(drag.slotId)
        ? this.slotLabel(this.slotState.slots.get(drag.slotId)!)
        : this.paneLabel(entry);
      this.ghostEl.firstElementChild!.textContent = ghostTitle;
      this.ghostEl.hidden = false;
      try { this.terminalHost.setPointerCapture(drag.pointerId); } catch { /* synthetic events may omit capture */ }
      if (drag.focused instanceof HTMLElement && drag.focused !== this.win.document.activeElement) {
        drag.focused.focus({ preventScroll: true });
      }
    }
    event.preventDefault();
    drag.at = { x: event.clientX, y: event.clientY };
    this.showDragTarget(drag, entry);
  }

  private hideAllTabGaps(): void {
    this.tabGapEl.hidden = true;
    for (const bar of this.slotBars.values()) {
      bar.tabGapEl.hidden = true;
      bar.barEl.removeAttribute("data-strip-drop");
    }
  }

  private clearDropPreview(): void {
    this.dropEl.hidden = true;
    delete this.dropEl.dataset.zone;
    delete this.dropEl.dataset.legal;
    this.dropEl.removeAttribute("data-refused");
  }

  /** Over a strip a dragged tab sorts/inserts into that strip; over a pane it joins or splits. */
  private showDragTarget(drag: QuickShellPaneDrag, entry: QuickShellEntry): void {
    const { x, y } = drag.at;
    this.hideAllTabGaps();

    if (drag.kind === "tab") {
      if (!this.splitShown()) {
        const overHeader = sortsTabsAt(this.headerEl.getBoundingClientRect(), x, y, drag.sorting);
        drag.sorting = overHeader;
        drag.sortingSlotId = undefined;
        if (overHeader) {
          drag.target = undefined;
          this.clearDropPreview();
          this.showHeaderTabGap(drag, entry);
          this.scrollStripUnderDrag(drag, this.tablistEl);
          this.sayDrop("");
          this.positionGhost(x, y);
          return;
        }
      } else if (this.slotState) {
        const hitBar = this.findStripUnderPoint(x, y, drag.sortingSlotId ?? drag.strip?.slotId);
        drag.sorting = Boolean(hitBar);
        drag.sortingSlotId = hitBar?.slotId;
        if (hitBar) {
          drag.target = undefined;
          this.clearDropPreview();
          this.showSlotTabGap(drag, entry, hitBar);
          this.scrollStripUnderDrag(drag, hitBar.tablistEl, hitBar.slotId);
          const owner = slotOfShell(this.slotState, entry.id);
          const sameSlot = owner?.id === hitBar.slotId;
          if (!sameSlot) hitBar.barEl.dataset.stripDrop = "true";
          const targetSlot = this.slotState.slots.get(hitBar.slotId);
          const targetActive = targetSlot ? this.slotActiveEntry(targetSlot) : undefined;
          this.sayDrop(sameSlot ? "" : `Move to ${targetActive ? this.entryNumber(targetActive.id) : "pane"} tabs`);
          this.positionGhost(x, y);
          return;
        }
      }
    }

    drag.sorting = false;
    drag.sortingSlotId = undefined;
    drag.strip = undefined;
    this.stopStripScroll(drag);
    drag.target = this.showDropTarget(drag, x, y);
    if (this.dropEl.hidden) this.sayDrop("");
    this.positionGhost(x, y);
  }

  private findStripUnderPoint(x: number, y: number, activeSlotId?: string): QuickShellSlotBar | undefined {
    for (const bar of this.slotBars.values()) {
      if (bar.barEl.hidden) continue;
      const rect = bar.stripEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      if (sortsTabsAt(rect, x, y, activeSlotId === bar.slotId)) return bar;
    }
    return undefined;
  }

  private positionGhost(x: number, y: number): void {
    const { offsetWidth, offsetHeight } = this.ghostEl;
    this.ghostEl.style.setProperty("--qs-ghost-x", `${Math.round(Math.max(6, Math.min(x + 12, this.win.innerWidth - offsetWidth - 6)))}px`);
    this.ghostEl.style.setProperty("--qs-ghost-y", `${Math.round(Math.max(6, Math.min(y + 14, this.win.innerHeight - offsetHeight - 6)))}px`);
  }

  /** Beside the pointer, what a release does here, or why it does nothing. */
  private sayDrop(outcome: string): void {
    this.ghostEl.lastElementChild!.textContent = outcome;
  }

  private showHeaderTabGap(drag: QuickShellPaneDrag, entry: QuickShellEntry): void {
    const tabs = this.settledEntries();
    const boxes = tabs.map((tab) => tab.tabItemEl.getBoundingClientRect());
    const from = tabs.indexOf(entry);
    const ltr = this.tabsRunLeftToRight(this.tablistEl);
    const gap = tabGapAt(boxes, drag.at.x, !ltr);
    const stays = from < 0 || gap === from || gap === from + 1;
    drag.strip = stays ? undefined : { ...(tabs[gap] ? { before: tabs[gap]!.id } : {}) };
    this.tabGapEl.hidden = stays;
    if (stays) return;
    const [end, start] = ltr ? [boxes[gap - 1]?.right, boxes[gap]?.left] : [boxes[gap - 1]?.left, boxes[gap]?.right];
    const beside = ltr ? 2 : -2;
    const x = end === undefined ? start! - beside : start === undefined ? end + beside : (end + start) / 2;
    const strip = this.tablistEl.getBoundingClientRect();
    const origin = this.tabGapEl.offsetParent?.getBoundingClientRect().left ?? strip.left;
    this.tabGapEl.style.setProperty("--qs-gap-x", `${Math.max(strip.left - 2, Math.min(strip.right + 2, x)) - origin}px`);
  }

  private showSlotTabGap(drag: QuickShellPaneDrag, entry: QuickShellEntry, bar: QuickShellSlotBar): void {
    const slot = this.slotState?.slots.get(bar.slotId);
    if (!slot) return;
    const owner = slotOfShell(this.slotState!, entry.id);
    const sameSlot = owner?.id === bar.slotId;
    const tabs = slot.members
      .map((id) => this.entries.find((e) => e.id === id))
      .filter((e): e is QuickShellEntry => Boolean(e && !e.provisional && e.tabItemEl.getClientRects().length > 0));
    const boxes = tabs.map((tab) => tab.tabItemEl.getBoundingClientRect());
    const ltr = this.tabsRunLeftToRight(bar.tablistEl);
    const gap = tabGapAt(boxes, drag.at.x, !ltr);
    const from = tabs.indexOf(entry);
    const stays = sameSlot && (from < 0 || gap === from || gap === from + 1);
    drag.strip = stays ? undefined : { slotId: bar.slotId, ...(tabs[gap] ? { before: tabs[gap]!.id } : {}) };
    bar.tabGapEl.hidden = stays;
    if (stays) return;
    const strip = bar.tablistEl.getBoundingClientRect();
    const origin = bar.tabGapEl.offsetParent?.getBoundingClientRect().left ?? strip.left;
    let x: number;
    if (boxes.length === 0) {
      x = ltr ? strip.left : strip.right;
    } else {
      const [end, start] = ltr ? [boxes[gap - 1]?.right, boxes[gap]?.left] : [boxes[gap - 1]?.left, boxes[gap]?.right];
      const beside = ltr ? 2 : -2;
      x = end === undefined ? start! - beside : start === undefined ? end + beside : (end + start) / 2;
    }
    bar.tabGapEl.style.setProperty("--qs-gap-x", `${Math.max(strip.left - 2, Math.min(strip.right + 2, x)) - origin}px`);
  }

  private stopStripScroll(drag: QuickShellPaneDrag): void {
    if (drag.scrollFrame !== undefined) {
      this.win.cancelAnimationFrame(drag.scrollFrame);
      drag.scrollFrame = undefined;
    }
    drag.scrollStrip = undefined;
    drag.scrollSlotId = undefined;
  }

  /** A strip with more tabs than it shows moves along while the pointer is at its end. */
  private scrollStripUnderDrag(drag: QuickShellPaneDrag, strip: HTMLElement, slotId?: string): void {
    if (drag.scrollFrame !== undefined) {
      if (drag.scrollStrip === strip && drag.scrollSlotId === slotId) return;
      this.stopStripScroll(drag);
    }
    drag.scrollStrip = strip;
    drag.scrollSlotId = slotId;
    drag.scrollFrame = this.win.requestAnimationFrame(() => {
      drag.scrollFrame = undefined;
      drag.scrollStrip = undefined;
      drag.scrollSlotId = undefined;
      const entry = this.entries.find((candidate) => candidate.id === drag.id);
      if (this.paneDrag !== drag || !drag.sorting || !entry) return;
      if (slotId !== undefined) {
        if (!this.splitShown() || drag.sortingSlotId !== slotId) return;
        const bar = this.slotBars.get(slotId);
        if (!bar || bar.tablistEl !== strip) return;
      } else if (this.splitShown() || drag.sortingSlotId !== undefined || strip !== this.tablistEl) {
        return;
      }
      const { left, right } = strip.getBoundingClientRect();
      const was = strip.scrollLeft;
      if (drag.at.x < left + TAB_SCROLL_EDGE_PX) strip.scrollLeft -= TAB_SCROLL_STEP_PX;
      else if (drag.at.x > right - TAB_SCROLL_EDGE_PX) strip.scrollLeft += TAB_SCROLL_STEP_PX;
      if (strip.scrollLeft === was) return;
      if (slotId !== undefined) {
        const bar = this.slotBars.get(slotId);
        if (bar) this.showSlotTabGap(drag, entry, bar);
      } else {
        this.showHeaderTabGap(drag, entry);
      }
      this.scrollStripUnderDrag(drag, strip, slotId);
    });
  }

  private showDropTarget(drag: QuickShellPaneDrag, x: number, y: number): QuickShellPaneDrag["target"] {
    const candidates: Array<Readonly<{ slotId: string; paneHost: HTMLDivElement }>> = this.splitShown() && this.slotState
      ? orderedSlots(this.slotState).flatMap((slot) => {
        const active = this.slotActiveEntry(slot);
        return active ? [{ slotId: slot.id, paneHost: active.paneHost }] : [];
      })
      : this.visibleEntries().map((entry) => ({ slotId: "single", paneHost: entry.paneHost }));

    for (const { slotId, paneHost } of candidates) {
      if (this.splitShown() && this.slotState) {
        if (drag.kind === "slot" && drag.slotId === slotId) continue;
        if (drag.kind === "tab") {
          const owner = slotOfShell(this.slotState, drag.id);
          if (owner && owner.id === slotId && owner.members.length === 1) continue;
        }
      }
      const rect = paneHost.getBoundingClientRect();
      const zones = this.zonesForDrag(drag, slotId);
      const at = dockTargetAt(rect, x, y, (candidate) => zones.includes(candidate));
      if (!at) continue;
      const { zone } = at;
      const host = this.terminalHost.getBoundingClientRect();
      const px = (value: number) => ({ pct: 0, px: value });
      this.placeBox(this.dropEl, { left: px(rect.left - host.left), top: px(rect.top - host.top), width: px(rect.width), height: px(rect.height) });
      this.dropEl.dataset.zone = zone;
      this.dropEl.dataset.legal = zones.join(" ");
      this.dropEl.toggleAttribute("data-refused", !at.legal);
      this.sayDrop(at.legal ? this.outcomeTextForDrag(drag, slotId, zone) : this.refusalForDrag(drag, slotId, zone));
      this.dropEl.hidden = false;
      const next = at.legal ? this.evaluateDragDrop(drag, slotId, zone) : { kind: "invalid" as const };
      const shape = next.kind === "split" ? slotLayoutShape(next.state, true)
        : next.kind === "single" ? `single:${next.activeId}`
          : undefined;
      return { slotId, zone, ...(shape !== undefined ? { shape } : {}) };
    }
    this.clearDropPreview();
    return undefined;
  }

  private finishPaneDrag(): void {
    const drag = this.paneDrag;
    const outdated = drag && this.dragOutdated(drag);
    this.endPaneDrag();
    if (!drag?.active) return;
    this.swallowClick();
    if (outdated) return;
    const entry = this.entries.find((candidate) => candidate.id === drag.id);
    if (!entry) return;
    if (drag.strip) {
      if (drag.strip.slotId) {
        if (!this.splitShown() || !this.slotState?.slots.has(drag.strip.slotId)) return;
        const owner = slotOfShell(this.slotState, entry.id);
        const sameSlot = owner?.id === drag.strip.slotId;
        const out = moveShellToSlotStrip(
          this.slotState,
          this.settledEntries().map((e) => e.id),
          entry.id,
          drag.strip.slotId,
          drag.strip.before,
        );
        if (sameSlot && out.kind === "split" && out.nextOrder) {
          const byId = new Map(this.entries.map((e) => [e.id, e]));
          const nextSettled = out.nextOrder.map((id) => byId.get(id)).filter((e): e is QuickShellEntry => Boolean(e && !e.provisional));
          this.entries = [...nextSettled, ...this.entries.filter((e) => e.provisional)];
          this.tabOrders.set(this.currentScopeKey(), nextSettled.map((e) => e.id));
          this.slotState = out.state;
          this.presentTabOrder();
          const slot = out.state.slots.get(drag.strip.slotId);
          const pos = slot ? slot.members.indexOf(entry.id) + 1 : 1;
          const total = slot ? slot.members.length : nextSettled.length;
          this.announce(`Moved ${entry.tabLabelEl.textContent ?? ""} to position ${pos} of ${total}`);
        } else {
          this.applySlotEditOutcome(out, { arrange: true, arriveEntry: entry });
        }
      } else if (!this.splitShown()) {
        this.moveTab(entry, this.entries.find((candidate) => candidate.id === drag.strip?.before));
      }
      return;
    }
    if (drag.target && drag.target.shape !== undefined) {
      if (!this.zonesForDrag(drag, drag.target.slotId).includes(drag.target.zone)) return;
      const outcome = this.evaluateDragDrop(drag, drag.target.slotId, drag.target.zone);
      const announce = `${drag.kind === "slot" && drag.slotId && this.slotState?.slots.get(drag.slotId) ? this.slotLabel(this.slotState.slots.get(drag.slotId)!) : this.paneLabel(entry)}: ${this.outcomeTextForDrag(drag, drag.target.slotId, drag.target.zone).toLowerCase()}`;
      this.applySlotEditOutcome(outcome, {
        arrange: true,
        ...(drag.kind === "tab" ? { arriveEntry: entry } : {}),
        announce,
      });
    }
  }

  private endPaneDrag(): void {
    const drag = this.paneDrag;
    if (!drag) return;
    this.paneDrag = undefined;
    drag.listeners.abort();
    this.stopStripScroll(drag);
    this.hideAllTabGaps();
    this.clearDropPreview();
    this.ghostEl.hidden = true;
    delete this.element.dataset.paneDrag;
    for (const entry of this.entries) {
      entry.paneHost.removeAttribute("data-drop-ok");
      delete entry.tabItemEl.dataset.dragSource;
      delete entry.paneHost.dataset.dragSource;
    }
    try { this.terminalHost.releasePointerCapture(drag.pointerId); } catch { /* it was not captured */ }
  }

  /** Breaks a drag off while the button is still down, also before it moved far enough to show. */
  private cancelPaneDrag(): void {
    this.endPaneDrag();
    const release = new AbortController();
    const options = { capture: true, signal: release.signal };
    this.win.addEventListener("pointerdown", () => release.abort(), options);
    this.win.addEventListener("pointerup", () => {
      release.abort();
      this.swallowClick();
    }, options);
  }

  /** The release that ends a drag is no click on what lies under it. */
  private swallowClick(): void {
    const swallow = (event: Event): void => {
      event.preventDefault();
      event.stopPropagation();
    };
    this.win.addEventListener("click", swallow, true);
    setTimeout(() => this.win.removeEventListener("click", swallow, true), 0);
  }

  // --- Slot-level horizontal tab bar & arrange menu (keyboard + touch + narrow overflow).

  private createSlotBar(slotId: string): QuickShellSlotBar {
    const doc = this.win.document;
    const barEl = doc.createElement("div");
    barEl.className = "persea-quick-shell__slot-bar";
    barEl.dataset.slotId = slotId;

    const stripEl = doc.createElement("div");
    stripEl.className = "persea-quick-shell__slot-strip";

    const tablistEl = doc.createElement("div");
    tablistEl.className = "persea-quick-shell__slot-tablist";
    tablistEl.setAttribute("role", "tablist");

    const tabGapEl = doc.createElement("div");
    tabGapEl.className = "persea-quick-shell__tab-gap";
    tabGapEl.setAttribute("aria-hidden", "true");
    tabGapEl.hidden = true;

    const menuBtnEl = doc.createElement("button");
    menuBtnEl.type = "button";
    menuBtnEl.className = "persea-tool persea-quick-shell__slot-menu persea-quick-shell__pane-label";
    menuBtnEl.setAttribute("aria-haspopup", "menu");
    menuBtnEl.setAttribute("aria-expanded", "false");
    menuBtnEl.setAttribute("aria-keyshortcuts", Object.keys(ARROW_MOVES).map((key) => `Shift+${key}`).join(" "));

    const overflowCountEl = doc.createElement("span");
    overflowCountEl.className = "persea-quick-shell__slot-overflow";
    overflowCountEl.hidden = true;
    const overflowDotEl = doc.createElement("span");
    overflowDotEl.className = "persea-quick-shell__slot-overflow-dot";
    overflowDotEl.hidden = true;
    overflowDotEl.setAttribute("aria-hidden", "true");
    menuBtnEl.append(overflowCountEl, overflowDotEl, chevronDownIcon("persea-tool__caret", doc));

    stripEl.append(tablistEl, tabGapEl, menuBtnEl);
    barEl.append(stripEl);

    const bar: QuickShellSlotBar = {
      slotId,
      barEl,
      stripEl,
      tablistEl,
      tabGapEl,
      menuBtnEl,
      overflowCountEl,
      overflowDotEl,
    };

    tablistEl.addEventListener("keydown", (event) => this.handleTablistKeyDown(tablistEl, event, slotId));
    tablistEl.addEventListener("scroll", () => {
      if (this.disposed || bar.scrollSyncFrame !== undefined) return;
      bar.scrollSyncFrame = this.win.requestAnimationFrame(() => {
        bar.scrollSyncFrame = undefined;
        if (this.disposed || !this.splitShown()) return;
        const liveSlot = this.slotState?.slots.get(slotId);
        if (liveSlot) this.syncSlotBarOverflow(bar, liveSlot, { preserveScroll: true });
      });
    }, { passive: true });

    // Free space on the slot bar activates or drags the whole slot.
    const onFreeBar = (event: Event): boolean => (
      event.target instanceof Element && event.target.matches(SLOT_FREE_BAR)
    );
    stripEl.addEventListener("mousedown", (event) => { if (onFreeBar(event)) event.preventDefault(); });
    stripEl.addEventListener("pointerdown", (event) => { if (onFreeBar(event)) this.beginSlotDrag(slotId, event); });
    stripEl.addEventListener("click", (event) => { if (onFreeBar(event)) this.activateSlot(slotId); });

    let menuAtPress = false;
    menuBtnEl.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      menuAtPress = this.paneMenuForSlot === slotId;
      this.beginSlotDrag(slotId, event);
    });
    menuBtnEl.addEventListener("mousedown", (event) => event.preventDefault());
    menuBtnEl.addEventListener("click", (event) => {
      const byKey = clickedByKey(event);
      if (byKey ? this.paneMenuForSlot === slotId : menuAtPress) this.closePaneMenu(false);
      else this.openSlotMenu(slotId, byKey);
    });
    menuBtnEl.addEventListener("keydown", (event) => {
      const toward = ARROW_MOVES[event.key];
      if (!toward || !event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
      event.preventDefault();
      event.stopPropagation();
      this.moveSlot(slotId, toward);
    });

    (this.dividers[0] ?? this.dropEl).before(barEl);
    return bar;
  }

  private disposeSlotBar(bar: QuickShellSlotBar): void {
    bar.controlsObserver?.disconnect();
    bar.controlsObserver = undefined;
    bar.observedControls = undefined;
    if (bar.scrollSyncFrame !== undefined) {
      this.win.cancelAnimationFrame(bar.scrollSyncFrame);
      bar.scrollSyncFrame = undefined;
    }
    if (bar.overflowSyncFrame !== undefined) {
      this.win.cancelAnimationFrame(bar.overflowSyncFrame);
      bar.overflowSyncFrame = undefined;
    }
    bar.barEl.remove();
  }

  private scrollSlotActiveTabIntoView(bar: QuickShellSlotBar, slot: QuickShellSlotRecord): void {
    const activeTabEl = this.entries.find((e) => e.id === slot.activeId)?.tabItemEl;
    if (activeTabEl && bar.tablistEl.contains(activeTabEl)) {
      try { activeTabEl.scrollIntoView({ block: "nearest", inline: "nearest" }); } catch { /* detached */ }
    }
    this.syncSlotBarOverflow(bar, slot);
  }

  private syncSlotBarControlsReserve(bar: QuickShellSlotBar, activeEntry: QuickShellEntry | undefined): void {
    const controls = activeEntry?.instance
      ? activeEntry.paneHost.querySelector<HTMLElement>(".persea-unified-toolbar__controls") ?? undefined
      : undefined;
    if (bar.observedControls !== controls) {
      bar.controlsObserver?.disconnect();
      bar.observedControls = controls;
      if (controls && typeof ResizeObserver === "function") {
        bar.controlsObserver = new ResizeObserver(() => {
          if (this.disposed || !this.splitShown()) return;
          const liveSlot = this.slotState?.slots.get(bar.slotId);
          if (!liveSlot) return;
          const liveActive = this.slotActiveEntry(liveSlot);
          const changed = this.measureSlotControlsReserve(bar, controls, liveActive);
          if (changed) this.scrollSlotActiveTabIntoView(bar, liveSlot);
          else this.syncSlotBarOverflow(bar, liveSlot);
        });
        bar.controlsObserver.observe(controls);
      } else {
        bar.controlsObserver = undefined;
      }
    }
    this.measureSlotControlsReserve(bar, controls, activeEntry);
  }

  private measureSlotControlsReserve(
    bar: QuickShellSlotBar,
    controls: HTMLElement | undefined,
    activeEntry: QuickShellEntry | undefined,
  ): boolean {
    const prev = bar.barEl.style.getPropertyValue("--qs-slot-tools-w");
    if (!controls) {
      if (!prev) return false;
      bar.barEl.style.removeProperty("--qs-slot-tools-w");
      return true;
    }
    const ctrlRect = controls.getBoundingClientRect();
    // Keep the previous reserve while an incoming pane is still hidden (width === 0)
    // so the tablist doesn't momentarily expand and skip scrollIntoView.
    if (ctrlRect.width <= 0) return false;
    const paneRect = activeEntry?.paneHost.getBoundingClientRect();
    const reserve = paneRect && paneRect.right > ctrlRect.left
      ? Math.ceil(paneRect.right - ctrlRect.left) + 2
      : Math.ceil(ctrlRect.width) + 6;
    const next = `${reserve}px`;
    if (prev === next) return false;
    bar.barEl.style.setProperty("--qs-slot-tools-w", next);
    return true;
  }

  private syncSlotBarOverflow(
    bar: QuickShellSlotBar,
    slot: QuickShellSlotRecord,
    opts?: Readonly<{ preserveScroll?: boolean }>,
  ): void {
    const memberEntries = slot.members
      .map((id) => this.entries.find((e) => e.id === id))
      .filter((e): e is QuickShellEntry => e !== undefined);
    const activeEntry = this.slotActiveEntry(slot);
    const isCoarse = this.isCoarsePointer();
    const doc = this.win.document;
    let hiddenEntries: QuickShellEntry[] = [];

    delete bar.barEl.dataset.slotCompact;
    delete bar.barEl.dataset.slotNarrow;
    delete bar.barEl.dataset.slotHideScrap;

    const stripWidth = bar.stripEl.clientWidth;
    const menuWidth = Math.ceil(bar.menuBtnEl.getBoundingClientRect().width) || (isCoarse ? 44 : 28);
    const availForTabs = stripWidth > 0 ? Math.max(0, stripWidth - menuWidth - 10) : 0;

    if (stripWidth > 0 && availForTabs < (isCoarse ? 110 : 120)) {
      bar.barEl.dataset.slotNarrow = "true";
    }
    if (isCoarse && stripWidth > 0 && availForTabs < 92) {
      bar.barEl.dataset.slotHideScrap = "true";
    }

    if (memberEntries.length > 1) {
      if (stripWidth > 0 && availForTabs < (isCoarse ? 160 : 140)) {
        // Transfer keyboard focus off an unselected tab before display:none hides it.
        const focused = doc.activeElement;
        if (
          focused instanceof HTMLElement
          && bar.tablistEl.contains(focused)
          && (!activeEntry || !activeEntry.tabItemEl.contains(focused))
        ) {
          (activeEntry?.tabBtnEl ?? bar.menuBtnEl).focus({ preventScroll: true });
        }
        bar.barEl.dataset.slotCompact = "true";
        hiddenEntries = memberEntries.filter((e) => e.id !== slot.activeId);
      } else {
        const listRect = bar.tablistEl.getBoundingClientRect();
        if (listRect.width > 0 && bar.tablistEl.scrollWidth > bar.tablistEl.clientWidth + 2) {
          if (!opts?.preserveScroll && activeEntry && bar.tablistEl.contains(activeEntry.tabItemEl)) {
            const activeRect = activeEntry.tabItemEl.getBoundingClientRect();
            if (activeRect.left < listRect.left - 1 || activeRect.right > listRect.right + 1) {
              try { activeEntry.tabItemEl.scrollIntoView({ block: "nearest", inline: "nearest" }); } catch { /* detached */ }
            }
          }
          const updatedListRect = bar.tablistEl.getBoundingClientRect();
          hiddenEntries = memberEntries.filter((e) => {
            const r = e.tabItemEl.getBoundingClientRect();
            return r.width === 0 || r.left < updatedListRect.left - 2 || r.right > updatedListRect.right + 2;
          });
        }
      }
    }

    const overflowCount = hiddenEntries.length;
    bar.overflowCountEl.hidden = overflowCount === 0;
    bar.overflowCountEl.textContent = overflowCount > 0 ? `+${overflowCount}` : "";
    bar.menuBtnEl.toggleAttribute("data-has-overflow", overflowCount > 0);

    let urgentTone: "attention" | "working" | undefined;
    for (const hidden of hiddenEntries) {
      const agent = hidden.summary ? this.visibleAgentFor(hidden.summary) : undefined;
      if (!agent) continue;
      const tone = presentAgentState(agent, Date.now()).tone;
      if (tone === "attention") { urgentTone = "attention"; break; }
      if (tone === "working") urgentTone = "working";
    }
    if (urgentTone) {
      bar.overflowDotEl.hidden = false;
      bar.overflowDotEl.dataset.agentTone = urgentTone;
    } else {
      bar.overflowDotEl.hidden = true;
      delete bar.overflowDotEl.dataset.agentTone;
    }

    const label = activeEntry ? this.paneLabel(activeEntry) : slot.id;
    const toneNote = urgentTone === "attention"
      ? ", waiting for input"
      : urgentTone === "working"
        ? ", agent running"
        : "";
    const aria = overflowCount > 0
      ? `Pane tabs (${overflowCount} more${toneNote}) and arrange ${label}`
      : `Arrange quick shell pane ${label}`;
    bar.menuBtnEl.setAttribute("aria-label", aria);
    bar.menuBtnEl.title = overflowCount > 0
      ? `${slot.members.length} tabs in this pane (${overflowCount} more${toneNote}) — click to switch or arrange, drag to move pane`
      : `${label} — click to arrange pane, drag to move pane`;
  }

  private slotMenuItems(slotId: string): Array<Readonly<{
    name: string;
    hint?: string;
    hintDecorative?: boolean;
    role?: "menuitem" | "menuitemradio";
    stays?: boolean;
    active?: boolean;
    disabled?: boolean;
    title?: string;
    dividerBefore?: boolean;
    run: () => void;
  }>> {
    if (!this.slotState) return [];
    const slot = this.slotState.slots.get(slotId);
    if (!slot) return [];
    const activeEntry = this.slotActiveEntry(slot);
    const items: Array<Readonly<{
      name: string;
      hint?: string;
      hintDecorative?: boolean;
      role?: "menuitem" | "menuitemradio";
      stays?: boolean;
      active?: boolean;
      disabled?: boolean;
      title?: string;
      dividerBefore?: boolean;
      run: () => void;
    }>> = [];

    // Tab list inside this slot (always first when >= 2 members so narrow +N overflow jumps in 1 click).
    if (slot.members.length >= 2) {
      for (const id of slot.members) {
        const entry = this.entries.find((e) => e.id === id);
        if (!entry) continue;
        const agent = entry.summary ? this.visibleAgentFor(entry.summary) : undefined;
        const hint = entry.id === slot.activeId
          ? "Active"
          : agent
            ? `${agentProviderDescriptor(agent.kind).monogram} \u00b7 ${presentAgentState(agent, Date.now()).label}`
            : entry.state === "dormant" ? "Paused" : undefined;
        items.push({
          name: this.paneLabel(entry),
          ...(hint ? { hint } : {}),
          role: "menuitemradio",
          active: entry.id === slot.activeId,
          run: () => { void this.selectEntry(entry.id, this.shouldAutoFocusTerminal()); },
        });
      }
    }

    const needDivider = items.length > 0;
    let placedDivider = false;
    const pushAction = (action: Readonly<{ name: string; hint?: string; hintDecorative?: boolean; stays?: boolean; disabled?: boolean; title?: string; run: () => void }>): void => {
      if (needDivider && !placedDivider) {
        placedDivider = true;
        items.push({ ...action, dividerBefore: true });
      } else {
        items.push(action);
      }
    };

    for (const { toward, word, key } of MOVES) {
      if (this.movedSlotState(slotId, toward)) {
        pushAction({ name: `Move ${word}`, hint: `\u21e7${key}`, hintDecorative: true, stays: true, run: () => this.moveSlot(slotId, toward) });
      }
    }
    const otherSlots = orderedSlots(this.slotState).filter((other) => other.id !== slotId);
    for (const other of otherSlots) {
      pushAction({
        name: otherSlots.length === 1 ? "Swap" : `Swap with ${this.slotLabel(other)}`,
        stays: true,
        run: () => this.swapTwoSlots(slotId, other.id),
      });
    }
    if (slot.members.length >= 2 && activeEntry && !activeEntry.provisional) {
      const rect = activeEntry.paneHost.getBoundingClientRect();
      const sides: readonly MoveDirection[] = rect.width > rect.height ? ["right", "bottom", "left", "top"] : ["bottom", "right", "top", "left"];
      const dragSpec = { kind: "tab" as const, id: activeEntry.id };
      const legal = this.zonesForDrag(dragSpec, slotId);
      const side = sides.find((z) => legal.includes(z));
      if (side) {
        pushAction({
          name: `Split ${this.paneLabel(activeEntry)} out`,
          run: () => {
            if (!this.splitShown() || !this.zonesForDrag(dragSpec, slotId).includes(side)) return;
            const out = this.evaluateDragDrop(dragSpec, slotId, side);
            this.applySlotEditOutcome(out, { arrange: true, arriveEntry: activeEntry });
          },
        });
      }
      for (const other of otherSlots) {
        pushAction({
          name: `Move ${this.paneLabel(activeEntry)} to ${this.slotLabel(other)}`,
          run: () => {
            if (!this.splitShown() || !this.zonesForDrag(dragSpec, other.id).includes("center")) return;
            const out = this.evaluateDragDrop(dragSpec, other.id, "center");
            this.applySlotEditOutcome(out, { arrange: true, arriveEntry: activeEntry });
          },
        });
      }
    }
    if (this.targets.length > 0 && !this.busyAction) {
      const defaultTarget = this.pickLaunchTarget();
      const defaultAtCap = defaultTarget ? this.isTargetAtCapacity(defaultTarget.realm, defaultTarget.server) : true;
      pushAction({
        name: "New shell in this pane",
        ...(defaultAtCap ? { disabled: true, title: "Quick shell limit reached \u2014 scrap or keep a shell first" } : {}),
        run: () => {
          if (defaultAtCap) return;
          if (this.slotState && this.slotState.slots.has(slotId)) {
            this.slotState = Object.freeze({ ...this.slotState, activeSlotId: slotId });
            this.activeId = activeShellOf(this.slotState);
          }
          void this.launchNew();
        },
      });
    }
    pushAction({ name: slot.members.length > 1 ? "Only this pane" : "Only this shell", run: () => this.showSlotAlone(slotId) });
    pushAction({
      name: otherSlots.length === 1 ? "Merge into single view" : "Close pane",
      run: () => this.closeSlot(slotId),
    });
    const slotBar = this.slotBars.get(slotId);
    if (slotBar?.barEl.dataset.slotHideScrap === "true" && activeEntry && !activeEntry.provisional && !this.busyAction) {
      pushAction({
        name: `Scrap ${this.paneLabel(activeEntry)}`,
        run: () => { void this.requestScrap(false, activeEntry.id); },
      });
    }
    return items;
  }

  /** What the menu's items depend on. */
  private arrangementNow(): string {
    const size = this.hostSize();
    const defaultTarget = this.pickLaunchTarget();
    const defaultAtCap = defaultTarget ? this.isTargetAtCapacity(defaultTarget.realm, defaultTarget.server) : true;
    return JSON.stringify([
      this.splitShown(),
      this.fit,
      this.slotState && slotLayoutShape(this.slotState, true),
      size?.width,
      size?.height,
      defaultAtCap,
      this.entries.map((entry) => entry.id),
    ]);
  }

  private openSlotMenu(slotId: string, byKey: boolean): void {
    this.closePopovers();
    if (!this.splitShown() || !this.slotState) return;
    const slot = this.slotState.slots.get(slotId);
    const bar = this.slotBars.get(slotId);
    if (!slot || !bar) return;
    const doc = this.win.document;
    this.paneMenuEl.setAttribute("aria-label", `Pane ${this.slotLabel(slot)}`);
    const nodes: HTMLElement[] = [];
    for (const item of this.slotMenuItems(slotId)) {
      if (item.dividerBefore) {
        const sep = doc.createElement("div");
        sep.className = "persea-quick-shell__menu-divider";
        sep.setAttribute("role", "separator");
        nodes.push(sep);
      }
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "persea-quick-shell__menu-item";
      const role = item.role ?? "menuitem";
      btn.setAttribute("role", role);
      if (role === "menuitemradio") btn.setAttribute("aria-checked", String(Boolean(item.active)));
      if (item.active) btn.dataset.slotTabActive = "true";
      if (item.disabled) btn.disabled = true;
      if (item.title) btn.title = item.title;
      const nameEl = doc.createElement("span");
      nameEl.className = "persea-quick-shell__menu-item-name";
      nameEl.textContent = item.name;
      btn.append(nameEl);
      if (item.hint) {
        const hintEl = doc.createElement("span");
        hintEl.className = "persea-quick-shell__menu-item-meta";
        if (item.hintDecorative) hintEl.setAttribute("aria-hidden", "true");
        hintEl.textContent = item.hint;
        btn.append(hintEl);
      }
      btn.addEventListener("click", (event) => {
        this.closePaneMenu(false);
        item.run();
        if (item.stays && clickedByKey(event)) this.slotBars.get(slotId)?.menuBtnEl.focus({ preventScroll: true });
      });
      nodes.push(btn);
    }
    this.paneMenuEl.replaceChildren(...nodes);
    this.openPopover(bar.menuBtnEl, this.paneMenuEl);
    this.paneMenuForSlot = slotId;
    this.paneMenuShape = this.arrangementNow();
    bar.menuBtnEl.setAttribute("aria-expanded", "true");
    if (byKey) this.paneMenuEl.querySelector("button")?.focus({ preventScroll: true });
  }

  private closePaneMenu(restoreFocus: boolean): void {
    const slotId = this.paneMenuForSlot;
    if (!slotId) return;
    const focused = this.paneMenuEl.contains(this.win.document.activeElement);
    this.paneMenuForSlot = undefined;
    this.closePopoverEl(this.paneMenuEl);
    const trigger = this.slotBars.get(slotId)?.menuBtnEl;
    trigger?.setAttribute("aria-expanded", "false");
    if (restoreFocus && focused) trigger?.focus({ preventScroll: true });
  }

  // --- Dividers.

  private createDivider(): HTMLDivElement {
    const divider = this.win.document.createElement("div");
    divider.className = "persea-quick-shell__divider";
    divider.setAttribute("role", "separator");
    divider.title = "Drag to resize. Double-click for equal sizes.";
    divider.tabIndex = 0;
    const seam = () => this.shown?.layout.seams[this.dividers.indexOf(divider)];
    divider.addEventListener("pointerdown", (event) => {
      const at = seam();
      if (!at || !this.slotState || !event.isPrimary || event.button !== 0 || this.paneDrag) return;
      event.preventDefault();
      this.closePopovers();
      this.endSeamDrag();
      const rect = divider.getBoundingClientRect();
      const grabPx = at.direction === "column" ? event.clientY - rect.top : event.clientX - rect.left;
      const listeners = new AbortController();
      const [prevTree, share] = [this.slotState.tree, this.prefs.splitPct ?? QUICK_SHELL_DEFAULT_SPLIT_PCT];
      const prevShape = layoutShape(prevTree);
      this.seamDrag = Object.freeze({ pointerId: event.pointerId, divider, grabPx, shape: prevShape, listeners });
      this.whenBrokenOff(listeners, () => {
        this.endSeamDrag();
        if (this.slotState && layoutShape(this.slotState.tree) === prevShape) {
          this.slotState = Object.freeze({ ...this.slotState, tree: prevTree });
        }
        this.prefs = withQuickShellSplit(this.prefs, share);
        this.syncSplitLayout();
      });
      divider.dataset.dragging = "true";
      try { divider.setPointerCapture(event.pointerId); } catch { /* synthetic events may omit capture */ }
    });
    divider.addEventListener("pointermove", (event) => {
      const at = seam();
      if (!at || this.seamDrag?.divider !== divider || event.pointerId !== this.seamDrag.pointerId) return;
      const host = this.terminalHost.getBoundingClientRect();
      const column = at.direction === "column";
      const [start, size, extent] = column ? ["top", "height", host.height] as const : ["left", "width", host.width] as const;
      const pair = lengthPx(at.before[size], extent) + lengthPx(at.after[size], extent);
      const first = (column ? event.clientY - host.top : event.clientX - host.left) - this.seamDrag.grabPx - lengthPx(at.before[start], extent);
      if (pair > 0) this.setSeam(divider, (first / pair) * 100, false);
    });
    const finish = (event: PointerEvent): void => {
      if (this.seamDrag?.divider !== divider || event.pointerId !== this.seamDrag.pointerId) return;
      this.endSeamDrag();
      this.savePrefs();
    };
    divider.addEventListener("pointerup", finish);
    divider.addEventListener("pointercancel", finish);
    divider.addEventListener("keydown", (event) => {
      const at = seam();
      const size = this.hostSize();
      if (!at || !size || !this.shown) return;
      const { now, min, max } = seamShare(this.shown.tree, at, size);
      const column = at.direction === "column";
      const next = event.key === (column ? "ArrowUp" : "ArrowLeft") ? now - SPLIT_KEY_STEP_PCT
        : event.key === (column ? "ArrowDown" : "ArrowRight") ? now + SPLIT_KEY_STEP_PCT
          : event.key === "Home" ? min
            : event.key === "End" ? max
              : undefined;
      if (next === undefined || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
      event.preventDefault();
      event.stopPropagation();
      this.setSeam(divider, next, true);
    });
    divider.addEventListener("dblclick", () => this.setSeam(divider, QUICK_SHELL_DEFAULT_SPLIT_PCT, true));
    return divider;
  }

  private endSeamDrag(): void {
    const drag = this.seamDrag;
    if (!drag) return;
    this.seamDrag = undefined;
    drag.listeners.abort();
    delete drag.divider.dataset.dragging;
    try { drag.divider.releasePointerCapture(drag.pointerId); } catch { /* it was not captured */ }
  }

  /** Shares out the slots on both sides of a divider. The share of a plain pair is a preference. */
  private setSeam(divider: HTMLDivElement, raw: number, persist: boolean): void {
    const size = this.hostSize();
    const seam = this.shown?.layout.seams[this.dividers.indexOf(divider)];
    if (!size || !seam || !this.shown || !this.slotState) return;
    const { min, max } = seamShare(this.shown.tree, seam, size);
    const share = Math.max(min, Math.min(max, raw));
    if (this.arranged) {
      this.slotState = Object.freeze({
        ...this.slotState,
        tree: withSeamShare(this.slotState.tree, this.shown.tree, seam.path, seam.index, share),
      });
    } else {
      this.prefs = withQuickShellSplit(this.prefs, share);
    }
    this.syncSplitLayout();
    if (persist) this.savePrefs();
  }

  private syncDividers(size: DrawerSize | undefined): void {
    const seams = this.shown?.layout.seams ?? [];
    while (this.dividers.length > seams.length) this.dividers.pop()!.remove();
    while (this.dividers.length < seams.length) {
      const divider = this.createDivider();
      this.dividers.push(divider);
      this.dropEl.before(divider);
    }
    if (!this.shown || !this.slotState) return;
    const { tree } = this.shown;
    seams.forEach((seam, index) => {
      const divider = this.dividers[index]!;
      this.placeBox(divider, seam.box);
      divider.setAttribute("aria-orientation", seam.direction === "column" ? "horizontal" : "vertical");
      const sides = [seam.index, seam.index + 1].map((child) => paneKeys(nodeAt(tree, [...seam.path, child])!)
        .flatMap((slotId) => {
          const slot = this.slotState!.slots.get(slotId);
          const entry = slot ? this.slotActiveEntry(slot) : undefined;
          return entry ? [entry] : [];
        }));
      divider.setAttribute("aria-controls", sides[0]!.map((entry) => entry.paneHost.id).join(" "));
      divider.setAttribute("aria-label", `Resize quick shells ${sides.map((side) => side.map((entry) => this.entryNumber(entry.id)).join(", ")).join(" and ")}`);
      if (!size) return;
      const { now, min, max } = seamShare(tree, seam, size);
      divider.setAttribute("aria-valuemin", String(Math.round(min)));
      divider.setAttribute("aria-valuemax", String(Math.round(max)));
      divider.setAttribute("aria-valuenow", String(Math.round(now)));
    });
  }

  private placeBox(el: HTMLElement, box: LayoutBox | undefined): void {
    for (const side of ["left", "top", "width", "height"] as const) {
      const name = `--qs-${side}`;
      const value = box ? cssLength(box[side]) : "";
      if (el.style.getPropertyValue(name) === value) continue;
      if (box) el.style.setProperty(name, value);
      else el.style.removeProperty(name);
    }
  }

  /** Writes the arrangement to the DOM. Panes never move in it: each slot gets a box and persistent bar. */
  private syncSplitLayout(): void {
    this.alignPair();
    const isSplit = this.splitShown() && this.slotState !== undefined;
    const size = this.hostSize();
    const fitting = isSplit ? this.fittingTree() : undefined;
    const tree = fitting && size && layoutFits(fitting, size) ? holdMinimums(fitting, size) : fitting;
    this.shown = tree && { tree, layout: compileLayout(tree) };
    if (tree?.kind === "split") this.element.dataset.split = tree.direction;
    else delete this.element.dataset.split;

    const visibleSlots = isSplit && this.slotState ? orderedSlots(this.slotState) : [];
    const activeBoxByEntryId = new Map<string, { box: LayoutBox; slotIdx: number; slotId: string }>();
    visibleSlots.forEach((slot, idx) => {
      const box = this.shown?.layout.panes.get(slot.id);
      if (box) activeBoxByEntryId.set(slot.activeId, { box, slotIdx: idx, slotId: slot.id });
    });

    for (const entry of this.entries) {
      const placed = activeBoxByEntryId.get(entry.id);
      this.placeBox(entry.paneHost, placed?.box);
      entry.paneHost.toggleAttribute("data-slot-active", Boolean(placed) && entry.id === this.activeId);
      if (placed) {
        entry.paneHost.dataset.slot = String(placed.slotIdx);
        entry.paneHost.dataset.slotId = placed.slotId;
        if (size) entry.paneHost.style.setProperty("--qs-pane-h", `${Math.floor(lengthPx(placed.box.height, size.height))}px`);
      } else {
        delete entry.paneHost.dataset.slot;
        delete entry.paneHost.dataset.slotId;
        entry.paneHost.style.removeProperty("--qs-pane-h");
      }
    }

    // Reconcile persistent slot-level bars (never destroyed on tab switches).
    // Preserve keyboard focus if a focused slot bar/tab is torn down on split collapse.
    const focusedBefore = this.win.document.activeElement;
    let restoreFocusedTabId: string | undefined;
    let restoreAnySlotFocus = false;
    let barsChanged = false;
    const activeSlotIds = new Set(visibleSlots.map((slot) => slot.id));
    for (const [slotId, bar] of Array.from(this.slotBars.entries())) {
      if (!activeSlotIds.has(slotId)) {
        if (focusedBefore instanceof HTMLElement && bar.barEl.contains(focusedBefore)) {
          restoreAnySlotFocus = true;
          restoreFocusedTabId = focusedBefore.closest<HTMLButtonElement>('button[role="tab"]')?.dataset.shellId;
        }
        barsChanged = true;
        // Move any tabs back out before removing the bar so they are never orphaned.
        for (const child of Array.from(bar.tablistEl.children)) child.remove();
        this.disposeSlotBar(bar);
        this.slotBars.delete(slotId);
      }
    }
    visibleSlots.forEach((slot, idx) => {
      let bar = this.slotBars.get(slot.id);
      if (!bar) {
        bar = this.createSlotBar(slot.id);
        this.slotBars.set(slot.id, bar);
        barsChanged = true;
      }
      const box = this.shown?.layout.panes.get(slot.id);
      this.placeBox(bar.barEl, box);
      bar.barEl.hidden = !box;
      bar.barEl.dataset.slot = String(idx);
      bar.barEl.toggleAttribute("data-slot-active", slot.id === this.slotState!.activeSlotId);
      bar.tablistEl.setAttribute("aria-label", `Quick shells in pane ${idx + 1}`);
      const activeEntry = this.slotActiveEntry(slot);
      const paused = !activeEntry?.instance;
      if (paused) bar.barEl.dataset.paused = "true";
      else delete bar.barEl.dataset.paused;
      this.syncSlotBarControlsReserve(bar, activeEntry);
      this.syncSlotBarOverflow(bar, slot);
    });

    // Keep slot bars in visual reading order for Tab-key navigation without detaching in-order bars.
    if (visibleSlots.length > 1) {
      const currentOrder = Array.from(this.terminalHost.children)
        .filter((el): el is HTMLDivElement => el instanceof HTMLDivElement && el.classList.contains("persea-quick-shell__slot-bar"));
      const desiredOrder = visibleSlots.map((slot) => this.slotBars.get(slot.id)!.barEl);
      const needsReorder = currentOrder.length !== desiredOrder.length
        || desiredOrder.some((el, i) => currentOrder[i] !== el);
      if (needsReorder) {
        const focusedInBar = focusedBefore instanceof HTMLElement && focusedBefore.closest(".persea-quick-shell__slot-bar") !== null
          ? focusedBefore
          : undefined;
        const anchor = this.dividers[0] ?? this.dropEl;
        for (const barEl of desiredOrder) {
          anchor.before(barEl);
        }
        if (focusedInBar && focusedInBar.isConnected && this.win.document.activeElement !== focusedInBar) {
          focusedInBar.focus({ preventScroll: true });
        }
      }
    }

    if (barsChanged) {
      this.renderTabs();
    }
    if (restoreAnySlotFocus && this.openState) {
      const targetTab = (restoreFocusedTabId ? this.entries.find((e) => e.id === restoreFocusedTabId)?.tabBtnEl : undefined)
        ?? this.activeEntry()?.tabBtnEl;
      if (targetTab && targetTab.isConnected && this.win.document.activeElement !== targetTab) {
        targetTab.focus({ preventScroll: true });
      }
    }

    this.syncPreviewMarks();
    if (this.seamDrag && (!this.slotState || !tree || this.seamDrag.shape !== layoutShape(this.slotState.tree))) this.endSeamDrag();
    this.syncDividers(size);
    if (this.paneMenuForSlot && this.paneMenuShape !== this.arrangementNow()) this.closePaneMenu(true);
    if (this.paneDrag?.active && this.dragOutdated(this.paneDrag)) this.cancelPaneDrag();
  }

  /** Shows the arrangement as the drawer has room for it: as it is, turned, or the active shell alone. */
  private updateSplitFit(): void {
    if (!this.openState || this.phoneFullScreen) return;
    const changed = this.refit();
    if (changed && this.slotState) {
      this.applyActiveEntryPresentation(false);
      this.renderTabs();
    } else {
      this.syncSplitLayout();
      if (this.splitShown() && this.slotState) {
        for (const slot of orderedSlots(this.slotState)) {
          const bar = this.slotBars.get(slot.id);
          if (bar) this.syncSlotBarOverflow(bar, slot);
        }
      }
    }
    if (changed) this.syncControls();
  }

  private entryNumber(id: string): number {
    const idx = this.entries.findIndex((e) => e.id === id);
    return idx >= 0 ? idx + 1 : 1;
  }

  private showRealmInLabels(): boolean {
    const configuredRealms = new Set(this.targets.map((t) => t.realm));
    return configuredRealms.size > 1;
  }

  private announce(message: string): void {
    this.srStatusEl.textContent = message;
  }

  private broadcastSync(message: QuickShellSyncMessage): void {
    try {
      this.syncChannel?.postMessage(message);
    } catch { /* ignore closed channel */ }
  }

  private scheduleDiscoveryRefresh(delayMs: number): void {
    if (this.disposed) return;
    if (this.discoveryDebounceTimer !== undefined) {
      clearTimeout(this.discoveryDebounceTimer);
    }
    this.discoveryDebounceTimer = setTimeout(() => {
      this.discoveryDebounceTimer = undefined;
      if (!this.disposed) {
        void this.refreshDiscovery();
      }
    }, delayMs);
  }

  private clearDiscoveryRetry(): void {
    if (this.discoveryRetryTimer !== undefined) {
      clearTimeout(this.discoveryRetryTimer);
      this.discoveryRetryTimer = undefined;
    }
  }

  private scheduleDiscoveryRetry(): void {
    if (this.disposed || this.discoveryRetryTimer !== undefined) return;
    const delays = [1500, 3000, 6000, 12000];
    if (this.discoveryRetryAttempt >= delays.length) return;
    const delayMs = delays[this.discoveryRetryAttempt] ?? 12000;
    this.discoveryRetryAttempt += 1;
    this.discoveryRetryTimer = setTimeout(() => {
      this.discoveryRetryTimer = undefined;
      if (!this.disposed) {
        void this.refreshDiscovery();
      }
    }, delayMs);
  }

  /**
   * Server-truthful lazy discovery: refreshes metadata for all live ephemeral
   * shells WITHOUT minting control handles and WITHOUT opening any WebSockets.
   * Updates amber dot / count badges immediately across reloads, tabs, and devices.
   */
  private async refreshDiscoveryFresh(): Promise<"ok" | "partial" | "error"> {
    if (this.disposed) return "error";
    if (this.discoveryPromise) {
      await this.discoveryPromise.catch(() => undefined);
      if (this.disposed) return "error";
    }
    return this.refreshDiscovery();
  }

  refreshDiscovery(
    prefetched?: EphemeralDiscoveryResult | EphemeralListResult,
  ): Promise<"ok" | "partial" | "error"> {
    if (this.disposed) return Promise.resolve("error");
    if (this.discoveryPromise && !prefetched) {
      this.discoveryDirty = true;
      return this.discoveryPromise;
    }
    this.discoveryDirty = false;
    this.clearDiscoveryRetry();
    this.discoveryAbort?.abort();
    const abort = new AbortController();
    this.discoveryAbort = abort;
    const startSeq = this.mutationSeq;
    const startOrder = this.tabOrders.stamp();

    const run = (async (): Promise<"ok" | "partial" | "error"> => {
      try {
        const result = prefetched ?? await discoverEphemeralShells(this.fetcher, abort.signal);
        if (this.disposed || abort.signal.aborted) return "error";
        if (this.mutationSeq !== startSeq) {
          // A local create/scrap/promote mutated entries while discovery was in flight;
          // discard this stale snapshot and schedule one clean follow-up discovery.
          this.discoveryDirty = true;
          return "ok";
        }
        // An order that changed meanwhile, here or in another window, can name shells
        // that are newer than this list. Only the next list tells which ones ended.
        const sameOrder = this.tabOrders.stamp() === startOrder;
        if (!sameOrder) this.discoveryDirty = true;
        const { hasFault } = this.reconcileServerState(result, { fromDiscovery: true, prunesOrder: sameOrder && !prefetched });
        if (hasFault) {
          this.scheduleDiscoveryRetry();
          return "partial";
        }
        this.discoveryRetryAttempt = 0;
        return "ok";
      } catch {
        if (!this.disposed && !abort.signal.aborted) {
          this.scheduleDiscoveryRetry();
        }
        return "error";
      }
    })();

    const wrapped = run.finally(() => {
      if (this.discoveryPromise === wrapped) {
        this.discoveryPromise = undefined;
        if (this.discoveryDirty && !this.disposed) {
          this.discoveryDirty = false;
          this.scheduleDiscoveryRefresh(100);
        }
      }
    });
    this.discoveryPromise = wrapped;
    return wrapped;
  }

  private currentScopeKey(): string {
    return this.workspaceScope ?? GLOBAL_SCOPE_KEY;
  }

  private shellMatchesCurrentScope(shell: EphemeralShellSummary): boolean {
    if (!this.workspaceScope) return true;
    // Legacy pre-v0.1.78 unscoped shells stay visible on upgrade instead of disappearing
    // or causing duplicate spawns; they bind to the active workspace when opened.
    return !shell.workspaceScope || shell.workspaceScope === this.workspaceScope;
  }

  private claimUnscopedEntriesForCurrentScope(): void {
    const scope = this.workspaceScope;
    if (!scope || this.disposed) return;
    const unscoped = this.entries.filter((e) => !e.provisional && e.summary && !e.summary.workspaceScope);
    if (unscoped.length === 0) return;
    for (const entry of unscoped) {
      const shell = entry.summary!;
      const updated = Object.freeze({ ...shell, workspaceScope: scope });
      entry.summary = updated;
      this.patchCachedServerShells((shells) => shells.map((s) => (
        s.draftScope === shell.draftScope ? updated : s
      )));
      void setEphemeralShellScope({
        realm: shell.realm,
        server: shell.server,
        authority: shell.authority,
        workspaceScope: scope,
      }, this.fetcher).then((outcome) => {
        if (!this.disposed && outcome.kind === "updated") {
          this.options.onShellsChanged?.();
          this.broadcastSync({ type: "changed", senderId: this.senderId });
        }
      }).catch(() => undefined);
    }
  }

  private getActiveHintForScope(scopeKey = this.currentScopeKey()): string | undefined {
    return this.hintActiveByScope.get(scopeKey)
      ?? (scopeKey === GLOBAL_SCOPE_KEY ? undefined : this.hintActiveByScope.get(GLOBAL_SCOPE_KEY));
  }

  private setActiveHintForScope(draftScope: string | undefined, scopeKey = this.currentScopeKey()): void {
    // The page attaches the remembered shell when it opens the drawer next.
    if (draftScope && this.previewedIds.has(draftScope)) return;
    if (draftScope) {
      this.hintActiveByScope.delete(scopeKey);
      this.hintActiveByScope.set(scopeKey, draftScope);
    } else {
      this.hintActiveByScope.delete(scopeKey);
    }
    writeActiveHints(this.win, this.hintActiveByScope);
  }

  private clearShellFontOverride(draftScope: string): void {
    const scopeKey = terminalFontScope(draftScope, quickShellFontContext());
    if (!scopeKey) return;
    saveTerminalFontOverride(scopeKey, null, safeLocalStorage(this.win) ?? null);
  }

  private describeWorkspaceScope(scope: string | undefined): string {
    if (!scope) return "Unassigned";
    const resolved = this.options.resolveWorkspaceScopeLabel?.(scope);
    if (resolved) return resolved;
    if (scope === "standalone") return "Standalone terminal";
    if (scope.startsWith("scratch:")) return "Scratch workspace";
    return "Other workspace";
  }

  private patchCachedServerShells(mutate: (shells: EphemeralShellSummary[]) => EphemeralShellSummary[]): void {
    if (!this.lastServerResult) return;
    const next = mutate([...this.lastServerResult.shells]);
    this.lastServerResult = Object.freeze({
      ...this.lastServerResult,
      shells: Object.freeze(next),
    }) as EphemeralDiscoveryResult;
  }

  private clearParkedIdleTimer(scopeKey: string): void {
    const timer = this.parkedTimersByScope.get(scopeKey);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.parkedTimersByScope.delete(scopeKey);
    }
    this.parkedAtByScope.delete(scopeKey);
  }

  private evictParkedScope(scopeKey: string): void {
    this.clearParkedIdleTimer(scopeKey);
    const parked = this.parkedByScope.get(scopeKey);
    if (!parked) return;
    this.parkedByScope.delete(scopeKey);
    for (const entry of parked) {
      if (entry.instance) {
        entry.instance.controller.dispose("page_hidden");
        entry.instance = undefined;
      }
      entry.paneHost.replaceChildren();
      entry.paneHost.remove();
      entry.tabItemEl.remove();
      entry.state = "dormant";
    }
  }

  private armParkedIdleTimer(scopeKey: string): void {
    this.clearParkedIdleTimer(scopeKey);
    const parked = this.parkedByScope.get(scopeKey);
    if (!parked || parked.length === 0 || this.disposed) return;
    if (this.parkedIdleMs === 0) {
      this.evictParkedScope(scopeKey);
      return;
    }
    this.parkedAtByScope.set(scopeKey, Date.now());
    const timer = setTimeout(() => {
      this.parkedTimersByScope.delete(scopeKey);
      this.evictParkedScope(scopeKey);
    }, this.parkedIdleMs);
    this.parkedTimersByScope.set(scopeKey, timer);
  }

  private pruneExpiredParkedScopes(): void {
    if (this.parkedIdleMs === 0) {
      for (const scopeKey of Array.from(this.parkedByScope.keys())) {
        this.evictParkedScope(scopeKey);
      }
      return;
    }
    const now = Date.now();
    for (const [scopeKey, parkedAt] of Array.from(this.parkedAtByScope.entries())) {
      if (now - parkedAt >= this.parkedIdleMs) {
        this.evictParkedScope(scopeKey);
      }
    }
  }

  /**
   * Switches the drawer's active workspace scope:
   * - Remembers the departing workspace's open/minimized state and active tab.
   * - Parks departing live controllers in memory (preserving scroll anchors and
   *   tmux sessions with zero reconnect on return) and hides the drawer.
   * - Restores the destination workspace's shells, badge count, and remembered
   *   open/minimized state (automatically re-opening if left open earlier).
   */
  setWorkspaceScope(nextScope: string | undefined): void {
    if (this.disposed || this.workspaceScope === nextScope) return;
    const prevScope = this.workspaceScope;
    this.setPreviewTarget(undefined);

    // Cancel any pending connect or create started in the departing scope.
    this.attachAbort?.abort();
    this.attachTargetId = undefined;
    this.launchAbort?.abort();
    this.closePopovers();
    this.closeKeepBar();
    this.closeScrapConfirmBar();

    // Clean any provisional launch that this workspace switch cancels, restoring
    // the pre-launch active tab in the launching slot before persisting scope state.
    const launchRestore = this.pendingLaunchRestore;
    this.pendingLaunchRestore = undefined;
    if (launchRestore && this.slotState && launchRestore.prevSlotActiveId) {
      const owner = slotOfShell(this.slotState, launchRestore.provisionalId);
      if (owner && owner.activeId === launchRestore.provisionalId && owner.members.includes(launchRestore.prevSlotActiveId)) {
        const nextSlots = new Map(this.slotState.slots);
        nextSlots.set(owner.id, Object.freeze({ ...owner, activeId: launchRestore.prevSlotActiveId }));
        this.slotState = Object.freeze({ ...this.slotState, slots: nextSlots });
      }
    }
    const survivingIds = this.entries.filter((e) => !e.provisional).map((e) => e.id);
    if (this.activeId && this.entries.some((e) => e.id === this.activeId && e.provisional)) {
      if (launchRestore?.prevActiveId && survivingIds.includes(launchRestore.prevActiveId)) {
        this.activeId = launchRestore.prevActiveId;
      } else {
        this.activeId = undefined;
      }
    }
    if (this.slotState) {
      const cleaned = reconcileSlots(this.slotState, survivingIds, {
        ...(this.activeId && survivingIds.includes(this.activeId) ? { preferActiveShellId: this.activeId } : {}),
      });
      this.slotState = cleaned;
      if (!this.activeId) {
        this.activeId = cleaned ? activeShellOf(cleaned) : survivingIds[0];
      }
    } else if (!this.activeId) {
      this.activeId = survivingIds[0];
    }
    if (prevScope) {
      this.openByScope.set(prevScope, this.openState);
      if (this.activeId) this.activeIdByScope.set(prevScope, this.activeId);
      if (this.slotState) this.arrangementByScope.set(prevScope, Object.freeze({ slotState: this.slotState, arranged: this.arranged, solo: this.solo }));
      else this.arrangementByScope.delete(prevScope);
    }

    // Park live entries from the departing scope BEFORE hiding surface so
    // saveScrollAnchor() measures live nonzero bounds.
    const toPark: QuickShellEntry[] = [];
    for (const entry of this.entries) {
      if (entry.provisional) {
        entry.paneHost.remove();
        entry.tabItemEl.remove();
        continue;
      }
      this.resetAbortedConnecting(entry);
      entry.instance?.controller.setPresented(false);
      entry.paneHost.hidden = true;
      entry.paneHost.remove();
      entry.tabItemEl.remove();
      toPark.push(entry);
    }
    if (prevScope) {
      if (toPark.length > 0) {
        this.parkedByScope.set(prevScope, toPark);
        this.armParkedIdleTimer(prevScope);
      } else {
        this.parkedByScope.delete(prevScope);
        this.clearParkedIdleTimer(prevScope);
      }
    } else {
      for (const entry of toPark) {
        entry.instance?.controller.dispose("page_hidden");
      }
    }

    this.entries = [];
    this.activeId = undefined;
    this.setSlotState(undefined);
    this.lastScrolledActiveId = undefined;
    this.emptyPanel.hidden = true;
    this.hideSurface();

    this.workspaceScope = nextScope;
    const restored = nextScope ? (this.parkedByScope.get(nextScope) ?? []) : [];
    if (nextScope) {
      this.parkedByScope.delete(nextScope);
      this.clearParkedIdleTimer(nextScope);
    }
    for (const entry of restored) {
      entry.paneHost.hidden = true;
      this.terminalHost.append(entry.paneHost);
    }
    this.entries = restored;

    if (this.lastServerResult) {
      this.reconcileServerState(this.lastServerResult, { fromDiscovery: false, suppressOpenClose: true, fromCache: true });
    } else {
      this.sortEntries();
    }

    const rememberedActive = nextScope ? this.activeIdByScope.get(nextScope) : undefined;
    const preferredHint = this.getActiveHintForScope();
    this.activeId = rememberedActive;
    // A shell that has gone since, or whose launch never finished, leaves it at
    // once. The shell beside it then comes before the shells below.
    const remembered = nextScope ? this.arrangementByScope.get(nextScope) : undefined;
    this.solo = remembered?.solo ?? false;
    this.setSlotState(remembered?.slotState, remembered?.arranged);
    this.normalizeSplit();
    if (!this.entries.some((e) => e.id === this.activeId)) {
      this.activeId = this.entries.find((e) => e.id === preferredHint)?.id ?? this.entries[0]?.id;
    }

    const shouldReopen = Boolean(nextScope && this.openByScope.get(nextScope) === true && this.entries.length > 0);
    if (shouldReopen) {
      this.showSurface();
      for (const shown of this.visibleEntries()) this.ensureUnattachedPaneState(shown);
      this.applyActiveEntryPresentation(false);
    }

    this.renderTabs();
    this.renderRealmMenu();
    this.syncControls();
    this.emitState();
    this.scheduleDiscoveryRefresh(100);
  }

  /**
   * Migrates active and parked Quick Shells from a scratch workspace scope to
   * a newly saved workspace scope (both locally and via tmux user options).
   */
  async migrateWorkspaceScope(fromScope: string, toScope: string): Promise<void> {
    if (this.disposed || !fromScope || !toScope || fromScope === toScope) return;
    if (this.openByScope.has(fromScope)) {
      this.openByScope.set(toScope, this.openByScope.get(fromScope)!);
      this.openByScope.delete(fromScope);
    }
    if (this.activeIdByScope.has(fromScope)) {
      this.activeIdByScope.set(toScope, this.activeIdByScope.get(fromScope)!);
      this.activeIdByScope.delete(fromScope);
    }
    const arrangement = this.arrangementByScope.get(fromScope);
    if (arrangement) {
      this.arrangementByScope.set(toScope, arrangement);
      this.arrangementByScope.delete(fromScope);
    }
    const oldHint = this.hintActiveByScope.get(fromScope);
    if (oldHint) {
      this.hintActiveByScope.set(toScope, oldHint);
      this.hintActiveByScope.delete(fromScope);
      writeActiveHints(this.win, this.hintActiveByScope);
    }
    this.tabOrders.move(fromScope, toScope);
    const parked = this.parkedByScope.get(fromScope);
    if (parked) {
      this.clearParkedIdleTimer(fromScope);
      this.parkedByScope.set(toScope, [...(this.parkedByScope.get(toScope) ?? []), ...parked]);
      this.parkedByScope.delete(fromScope);
      this.armParkedIdleTimer(toScope);
    }
    if (this.workspaceScope === fromScope) {
      this.workspaceScope = toScope;
    }
    const targets: Array<{ entry: QuickShellEntry; prevScope: string | undefined; shell: EphemeralShellSummary }> = [];
    for (const entry of this.entries) {
      if (!entry.provisional && entry.summary && (entry.summary.workspaceScope === fromScope || !entry.summary.workspaceScope)) {
        const prevScope = entry.summary.workspaceScope;
        entry.summary = Object.freeze({ ...entry.summary, workspaceScope: toScope });
        targets.push({ entry, prevScope, shell: entry.summary });
      }
    }
    for (const entry of this.parkedByScope.get(toScope) ?? []) {
      if (entry.summary && (entry.summary.workspaceScope === fromScope || !entry.summary.workspaceScope)) {
        const prevScope = entry.summary.workspaceScope;
        entry.summary = Object.freeze({ ...entry.summary, workspaceScope: toScope });
        targets.push({ entry, prevScope, shell: entry.summary });
      }
    }
    if (targets.length === 0) return;
    const movedIds = new Set(targets.map((t) => t.shell.draftScope));
    this.patchCachedServerShells((shells) => shells.map((s) => (
      movedIds.has(s.draftScope) ? Object.freeze({ ...s, workspaceScope: toScope }) : s
    )));
    this.mutationSeq += 1;
    this.beginAction();
    try {
      const results = await Promise.all(targets.map(async (item) => {
        try {
          const outcome = await setEphemeralShellScope({
            realm: item.shell.realm,
            server: item.shell.server,
            authority: item.shell.authority,
            workspaceScope: toScope,
          }, this.fetcher);
          return { item, ok: outcome.kind === "updated" };
        } catch {
          return { item, ok: false };
        }
      }));
      if (this.disposed) return;
      const failed = results.filter((r) => !r.ok);
      for (const { item } of failed) {
        const reverted: EphemeralShellSummary = Object.freeze({
          ...item.shell,
          ...(item.prevScope ? { workspaceScope: item.prevScope } : { workspaceScope: undefined }),
        });
        item.entry.summary = reverted;
        this.patchCachedServerShells((shells) => shells.map((s) => (
          s.draftScope === item.shell.draftScope ? reverted : s
        )));
      }
      this.mutationSeq += 1;
      if (failed.length > 0) {
        this.notifyToast("Some quick shells could not move to the saved workspace.");
      }
      this.options.onShellsChanged?.();
      this.broadcastSync({ type: "changed", senderId: this.senderId });
      this.scheduleDiscoveryRefresh(150);
    } finally {
      this.endAction();
      if (!this.disposed) {
        this.syncControls();
        this.emitState();
      }
    }
  }

  private reconcileServerState(
    result: EphemeralDiscoveryResult | EphemeralListResult,
    opts: Readonly<{ fromDiscovery: boolean; suppressOpenClose?: boolean; fromCache?: boolean; prunesOrder?: boolean }>,
  ): { hasFault: boolean; removedAttached: QuickShellEntry[] } {
    const listedBefore = opts.fromCache ? [] : this.lastServerResult?.shells ?? [];
    if (!opts.fromCache) {
      this.lastServerResult = result;
    }
    let hasFault = false;
    for (const realm of result.realms) {
      if (realm.status !== "ok") {
        hasFault = true;
        continue;
      }
      for (const srv of realm.servers) {
        const key = `${realm.name}\0${srv.label}`;
        this.serverMeta.set(key, Object.freeze({
          status: srv.status,
          ...(srv.maxSessions !== undefined ? { maxSessions: srv.maxSessions } : {}),
          ...(srv.detachedTtlSeconds !== undefined ? { detachedTtlSeconds: srv.detachedTtlSeconds } : {}),
        }));
        if (srv.status !== "ok" && srv.status !== "no_server") {
          hasFault = true;
        }
      }
    }

    // Merge discovered targets and prune servers removed from healthy realms
    // (e.g. ephemeral_enabled turned off), while keeping targets of errored realms.
    const discoveredTargets = extractEphemeralTargetsFromList(result);
    const healthyRealms = new Set(result.realms.filter((r) => r.status === "ok").map((r) => r.name));
    if (this.targets.length === 0) {
      if (discoveredTargets.length > 0) {
        this.setTargets(discoveredTargets);
        this.options.onTargetsDiscovered?.(this.targets);
      }
    } else if (healthyRealms.size > 0) {
      const prevKeys = this.targets.map((t) => `${t.realm}\0${t.server}`).join("\n");
      const discoveredKeys = new Set(discoveredTargets.map((t) => `${t.realm}\0${t.server}`));
      const kept = this.targets.filter((t) => !healthyRealms.has(t.realm) || discoveredKeys.has(`${t.realm}\0${t.server}`));
      const keptKeys = new Set(kept.map((t) => `${t.realm}\0${t.server}`));
      for (const dt of discoveredTargets) {
        if (!keptKeys.has(`${dt.realm}\0${dt.server}`)) kept.push(dt);
      }
      this.setTargets(kept);
      const nextKeys = this.targets.map((t) => `${t.realm}\0${t.server}`).join("\n");
      if (nextKeys !== prevKeys) {
        this.options.onTargetsDiscovered?.(this.targets);
      }
    }

    this.pruneTombstones();
    const allLiveByScope = new Map<string, EphemeralShellSummary>();
    const currentByScope = new Map<string, EphemeralShellSummary>();
    const otherShells: EphemeralShellSummary[] = [];
    for (const shell of result.shells) {
      if (this.isTombstoned(shell.draftScope)) continue;
      allLiveByScope.set(shell.draftScope, shell);
      if (this.shellMatchesCurrentScope(shell)) {
        currentByScope.set(shell.draftScope, shell);
      } else {
        otherShells.push(shell);
      }
    }
    otherShells.sort((a, b) => {
      const aCreated = a.authority.session_created ?? a.createdAt ?? 0;
      const bCreated = b.authority.session_created ?? b.createdAt ?? 0;
      return aCreated - bCreated || a.draftScope.localeCompare(b.draftScope);
    });
    this.otherScopeShells = otherShells;

    // Reconcile parked scopes so shells ended/scrapped elsewhere release controllers
    // and never trigger stale auto-reopen on return.
    for (const [scopeKey, parkedList] of Array.from(this.parkedByScope.entries())) {
      const surviving: QuickShellEntry[] = [];
      for (const entry of parkedList) {
        const fresh = allLiveByScope.get(entry.id);
        if (fresh && fresh.workspaceScope === scopeKey) {
          entry.summary = fresh;
          if (entry.instance) {
            entry.instance.controller.updatePanePath(
              entry.id,
              fresh.panePath && !fresh.panePathLossy ? fresh.panePath : undefined,
            );
          }
          surviving.push(entry);
        } else if (fresh && fresh.workspaceScope === this.workspaceScope) {
          // Shell was moved into the currently active scope elsewhere; keep controller alive for transfer below.
          entry.summary = fresh;
          this.terminalHost.append(entry.paneHost);
          this.entries.push(entry);
        } else if (fresh && fresh.workspaceScope) {
          // Shell moved to another parked scope.
          entry.summary = fresh;
          const dest = this.parkedByScope.get(fresh.workspaceScope) ?? [];
          dest.push(entry);
          this.parkedByScope.set(fresh.workspaceScope, dest);
        } else {
          const srvStatus = ephemeralServerStatus(result, entry.targetRealm, entry.targetServer);
          if (opts.fromCache || srvStatus === "error" || this.keepUnsettled(entry.id)) {
            if (!opts.fromCache && srvStatus === "error") hasFault = true;
            surviving.push(entry);
          } else {
            entry.instance?.controller.dispose("client_disconnect");
            entry.instance = undefined;
            entry.paneHost.remove();
            entry.tabItemEl.remove();
            if (srvStatus !== "disabled") this.clearShellFontOverride(entry.id);
          }
        }
      }
      if (surviving.length > 0) this.parkedByScope.set(scopeKey, surviving);
      else {
        this.parkedByScope.delete(scopeKey);
        if (!hasFault && !otherShells.some((s) => s.workspaceScope === scopeKey)) {
          this.openByScope.delete(scopeKey);
          this.activeIdByScope.delete(scopeKey);
        }
      }
    }

    // Closed, kept or moved in another tab or on another device.
    if (listedBefore.some((old) => {
      const now = allLiveByScope.get(old.draftScope);
      return !this.isTombstoned(old.draftScope) && (!now || now.workspaceScope !== old.workspaceScope);
    })) this.options.onShellsChanged?.();

    const hadEntriesBefore = this.entries.length > 0;
    const removedAttached: QuickShellEntry[] = [];
    const disabledAttached: QuickShellEntry[] = [];
    const nextEntries: QuickShellEntry[] = [];
    const seenScopes = new Set<string>();

    for (const entry of this.entries) {
      if (entry.provisional) {
        nextEntries.push(entry);
        continue;
      }
      const fresh = currentByScope.get(entry.id);
      if (fresh) {
        seenScopes.add(entry.id);
        entry.summary = fresh;
        if (entry.instance) {
          entry.state = "live";
          entry.blockedReason = undefined;
          entry.instance.controller.updatePanePath(
            entry.id,
            fresh.panePath && !fresh.panePathLossy ? fresh.panePath : undefined,
          );
        } else if (entry.state === "unreachable") {
          entry.state = "dormant";
        }
        nextEntries.push(entry);
      } else {
        const movedElsewhere = allLiveByScope.get(entry.id);
        if (movedElsewhere && movedElsewhere.workspaceScope) {
          // Shell moved to another workspace in another tab: park cleanly without destroying tmux!
          entry.summary = movedElsewhere;
          entry.instance?.controller.setPresented(false);
          entry.paneHost.hidden = true;
          entry.paneHost.remove();
          entry.tabItemEl.remove();
          const dest = this.parkedByScope.get(movedElsewhere.workspaceScope) ?? [];
          dest.push(entry);
          this.parkedByScope.set(movedElsewhere.workspaceScope, dest);
          continue;
        }
        const srvStatus = ephemeralServerStatus(result, entry.targetRealm, entry.targetServer);
        if (srvStatus === "error") {
          // Fail closed: unreachable broker/tmux never proves a shell ended.
          hasFault = true;
          if (!entry.instance) {
            entry.state = "unreachable";
          }
          nextEntries.push(entry);
        } else if (this.keepUnsettled(entry.id)) {
          nextEntries.push(entry);
        } else {
          // Server proved this shell is no longer in the ephemeral set
          // (or ephemeral_enabled was turned off and the session surfaced on Dashboard).
          this.cancelPendingAutoSend(entry);
          if (entry.instance) {
            entry.instance.controller.dispose("client_disconnect");
            entry.instance = undefined;
            if (srvStatus === "disabled") {
              disabledAttached.push(entry);
            } else {
              removedAttached.push(entry);
            }
          }
          if (srvStatus !== "disabled") {
            this.clearShellFontOverride(entry.id);
          }
          entry.paneHost.remove();
          entry.tabItemEl.remove();
          if (this.pendingScrapId === entry.id) {
            this.closeScrapConfirmBar();
          }
        }
      }
    }

    if (!hasFault && !opts.fromCache) {
      for (const id of Array.from(this.previewedIds)) {
        if (!allLiveByScope.has(id)) this.previewedIds.delete(id);
      }
    }

    for (const shell of currentByScope.values()) {
      if (seenScopes.has(shell.draftScope) || this.isTombstoned(shell.draftScope)) continue;
      const entry = this.createEntryShell({
        id: shell.draftScope,
        provisional: false,
        targetRealm: shell.realm,
        targetServer: shell.server,
        summary: shell,
        state: "dormant",
      });
      nextEntries.push(entry);
    }

    if (!hasFault && !opts.fromCache) {
      const known = new Set([...allLiveByScope.keys(), ...this.unsettledKeeps]);
      pruneQuickShellFontOverrides(known, safeLocalStorage(this.win) ?? null);
      if (opts.prunesOrder) this.tabOrders.prune((id) => known.has(id));
    }

    this.entries = nextEntries;
    this.sortEntries();

    // Before the remembered tab below: the other shells of a split come first.
    this.normalizeSplit();
    if (this.activeId && !this.entries.some((e) => e.id === this.activeId)) {
      this.activeId = undefined;
      this.closeKeepBar();
    }
    if (!this.activeId && this.entries.length > 0) {
      const preferred = this.getActiveHintForScope();
      const matched = preferred ? this.entries.find((e) => e.id === preferred) : undefined;
      this.activeId = matched?.id ?? this.entries[0]?.id;
    }

    if (this.entries.length === 0) {
      if (!hasFault) {
        this.setActiveHintForScope(undefined);
        if (this.workspaceScope) {
          this.openByScope.delete(this.workspaceScope);
          this.activeIdByScope.delete(this.workspaceScope);
        }
      }
      if (!opts.suppressOpenClose && this.openState && opts.fromDiscovery && hadEntriesBefore && this.inFlightActions === 0) {
        if (hasFault) {
          this.showEmptyState(ephemeralErrorMessage("broker_unavailable", "create"), true);
        } else {
          this.closeAndReset();
        }
      }
    } else {
      this.emptyPanel.hidden = true;
    }

    if (!opts.suppressOpenClose) {
      if (this.openState && this.entries.length > 0) {
        for (const shown of this.visibleEntries()) this.ensureUnattachedPaneState(shown);
        this.applyActiveEntryPresentation(false);
      }
      this.renderTabs();
      this.renderRealmMenu();
      this.syncControls();
      this.emitState();
    }

    // If an attached shell vanished during discovery (e.g. promoted or exited on another device),
    // notify truthfully without blocking reconciliation.
    if (opts.fromDiscovery && !this.scrapping && !this.promoting) {
      for (const gone of removedAttached) {
        void this.notifyDisappearedShell(gone.id);
      }
      if (disabledAttached.length > 0) {
        this.notifyToast("Quick shells were disabled on this server; your shell is still available on the Dashboard.");
      }
    }

    return { hasFault, removedAttached };
  }

  private createEntryShell(opts: Readonly<{
    id: string;
    provisional: boolean;
    targetRealm: string;
    targetServer: string;
    summary?: EphemeralShellSummary;
    state: QuickShellEntryState;
  }>): QuickShellEntry {
    const doc = this.win.document;
    const domKey = String(this.nextDomSeq++);

    const paneHost = doc.createElement("div");
    paneHost.className = "persea-quick-shell__pane";
    paneHost.id = `persea-qs-pane-${domKey}`;
    paneHost.dataset.shellId = opts.id;
    paneHost.setAttribute("role", "tabpanel");
    paneHost.setAttribute("aria-labelledby", `persea-qs-tab-${domKey}`);
    paneHost.hidden = true;
    const paneFocusEl = doc.createElement("span");
    paneFocusEl.className = "persea-quick-shell__pane-focus";
    paneFocusEl.tabIndex = -1;
    paneFocusEl.setAttribute("aria-hidden", "true");
    this.terminalHost.append(paneHost);

    const tabItemEl = doc.createElement("div");
    tabItemEl.className = "persea-quick-shell__tab-item";
    tabItemEl.setAttribute("role", "none");
    tabItemEl.dataset.state = opts.state;

    const tabBtnEl = doc.createElement("button");
    tabBtnEl.type = "button";
    tabBtnEl.id = `persea-qs-tab-${domKey}`;
    tabBtnEl.className = "persea-quick-shell__tab";
    tabBtnEl.setAttribute("role", "tab");
    tabBtnEl.setAttribute("aria-selected", "false");
    tabBtnEl.setAttribute("aria-controls", paneHost.id);
    tabBtnEl.tabIndex = -1;
    tabBtnEl.dataset.shellId = opts.id;

    const tabIndexEl = doc.createElement("span");
    tabIndexEl.className = "persea-quick-shell__tab-index";
    const tabAgentEl = doc.createElement("span");
    tabAgentEl.className = "persea-quick-shell__tab-agent";
    tabAgentEl.hidden = true;
    const tabLabelEl = doc.createElement("span");
    tabLabelEl.className = "persea-quick-shell__tab-label";
    tabBtnEl.append(tabIndexEl, tabAgentEl, tabLabelEl);

    const tabLineageEl = doc.createElement("button");
    tabLineageEl.type = "button";
    tabLineageEl.className = "persea-quick-shell__tab-lineage";
    tabLineageEl.tabIndex = -1;
    tabLineageEl.hidden = true;
    tabLineageEl.append(spawnIcon("persea-quick-shell__tab-icon", doc));
    tabLineageEl.setAttribute("aria-label", "View agent lineage");
    tabLineageEl.title = "View agent lineage";

    const tabScrapEl = doc.createElement("button");
    tabScrapEl.type = "button";
    tabScrapEl.className = "persea-quick-shell__tab-scrap";
    tabScrapEl.tabIndex = -1;
    tabScrapEl.append(closeIcon("persea-quick-shell__tab-icon", doc));
    tabScrapEl.dataset.shellId = opts.id;

    const entry: QuickShellEntry = {
      id: opts.id,
      domKey,
      provisional: opts.provisional,
      targetRealm: opts.targetRealm,
      targetServer: opts.targetServer,
      summary: opts.summary,
      state: opts.state,
      paneHost,
      paneFocusEl,
      tabItemEl,
      tabBtnEl,
      tabIndexEl,
      tabAgentEl,
      tabLabelEl,
      tabLineageEl,
      tabScrapEl,
    };

    tabBtnEl.addEventListener("pointerdown", (event) => this.beginTabDrag(entry, event));
    tabBtnEl.addEventListener("click", () => {
      this.closePopovers();
      void this.selectEntry(entry.id, this.shouldAutoFocusTerminal());
    });
    tabLineageEl.addEventListener("click", (event) => {
      event.stopPropagation();
      this.closePopovers();
      const handle = entry.summary?.agent?.handle;
      if (handle) this.options.onOpenLineage?.(handle);
    });
    tabScrapEl.addEventListener("click", (event) => {
      event.stopPropagation();
      this.closePopovers();
      void this.requestScrap(false, entry.id);
    });

    tabItemEl.append(tabBtnEl, tabLineageEl, tabScrapEl);
    return entry;
  }

  /**
   * Header trigger action:
   * - Open -> minimizes (keeps active shell running, never scraps silently).
   * - Closed with live shells -> opens drawer and lazily attaches ONLY the active tab.
   * - Closed with 0 shells -> opens drawer, checks fresh server list, and spawns a new shell.
   */
  async toggle(): Promise<void> {
    if (this.disposed) return;
    if (this.openState) {
      this.closeOrMinimize();
      return;
    }
    await this.open();
  }

  /**
   * Keyboard chord action (`Alt+Shift+F6, T`):
   * - Open and unfocused before the chord -> focuses the quick shell instead of minimizing it.
   * - Open and already focused before the chord -> minimizes cleanly.
   * - Closed / minimized -> opens and focuses.
   */
  async toggleFromShortcut(wasFocusedBeforeChord?: boolean): Promise<void> {
    if (this.disposed) return;
    if (this.openState) {
      const hadFocus = wasFocusedBeforeChord ?? this.containsFocus();
      if (!hadFocus) {
        this.pendingInitialFocus = true;
        this.engage();
        this.focusTerminal();
        // A paused shell has no terminal. Its notice takes the keys, or the drawer if there is no shell.
        const active = this.activeEntry();
        if (!active?.instance) (active?.paneHost.querySelector<HTMLElement>(".persea-quick-shell__pane-state") ?? this.element).focus({ preventScroll: true });
        return;
      }
      this.closeOrMinimize();
      return;
    }
    await this.open();
  }

  async open(opts?: Readonly<{ autoCreate?: boolean; takesFocus?: boolean }>): Promise<void> {
    if (this.disposed) return;
    // Capture focus intent BEFORE showSurface() so phone inert takeover cannot
    // erase whether a text-entry element (and software keyboard) was active.
    const takesFocus = opts?.takesFocus !== false;
    const allowFocus = takesFocus && this.shouldAutoFocusTerminal();
    this.pendingInitialFocus = allowFocus;
    this.earlyTypingDropped = false;
    const wasOpen = this.openState;
    this.prefs = this.readPrefs();
    if (!wasOpen) {
      this.activeDock = this.options.resolveOpenDock?.(this.prefs.dock) ?? this.prefs.dock;
      this.applyGeometry();
    }
    this.showSurface(takesFocus);
    if (takesFocus) this.engage();
    // Leave the opener: keys typed before the shell is ready must not press it again (Space closes the drawer).
    if (allowFocus && !this.isCoarsePointer()) this.element.focus({ preventScroll: true });
    const stays = this.watchFocus();
    if (this.workspaceScope) {
      this.openByScope.set(this.workspaceScope, true);
    }

    // Fast path: a shell on screen is already attached in this tab, or the active
    // one waits for its Attach button.
    const current = this.activeEntry();
    if (current && (this.previewedIds.has(current.id) || this.visibleEntries().some((shown) => this.isAttached(shown)))) {
      this.activeId = current.id;
      this.claimUnscopedEntriesForCurrentScope();
      this.emptyPanel.hidden = true;
      for (const shown of this.visibleEntries()) this.ensureUnattachedPaneState(shown);
      this.applyActiveEntryPresentation(allowFocus);
      this.renderTabs();
      this.syncControls();
      this.emitState();
      void this.refreshDiscovery();
      return;
    }

    // Need fresh server state (either 0 local entries or active tab is dormant/unreachable/blocked).
    this.attachAbort?.abort();
    const abort = new AbortController();
    this.attachAbort = abort;
    this.attachTargetId = current?.id;
    const startSeq = this.mutationSeq;

    if (current && !current.provisional) {
      current.state = "connecting";
      this.renderPaneState(current, "Connecting\u2026");
      this.applyActiveEntryPresentation(false);
      this.renderTabs();
    } else if (this.entries.length === 0) {
      this.showEmptyState("Checking quick shells\u2026", false);
    }
    this.syncControls();

    let listed: EphemeralListResult;
    try {
      listed = await listEphemeralShells(this.fetcher, abort.signal);
    } catch {
      if (this.disposed) return;
      if (abort.signal.aborted || this.mutationSeq !== startSeq) {
        this.resetAbortedConnecting(current);
        return;
      }
      if (this.entries.length === 0) {
        this.showEmptyState(ephemeralErrorMessage("broker_unavailable", "create"), true);
      } else if (current && this.entries.includes(current)) {
        current.state = "unreachable";
        this.renderPaneState(current, ephemeralErrorMessage("broker_unavailable", "create"), { retry: true, scrap: false });
        this.renderTabs();
      }
      this.syncControls();
      this.emitState();
      return;
    }
    if (this.disposed) return;
    if (abort.signal.aborted || this.mutationSeq !== startSeq) {
      this.resetAbortedConnecting(current);
      return;
    }

    const { hasFault } = this.reconcileServerState(listed, { fromDiscovery: false });
    this.claimUnscopedEntriesForCurrentScope();
    const targetEntry = this.activeEntry();
    if (targetEntry && !targetEntry.provisional) {
      this.emptyPanel.hidden = true;
      const freshRecord = listed.shells.find((s) => s.draftScope === targetEntry.id);
      if (this.previewedIds.has(targetEntry.id)) {
        for (const shown of this.visibleEntries()) this.ensureUnattachedPaneState(shown);
        this.applyActiveEntryPresentation(false);
        this.renderTabs();
        this.syncControls();
      } else if (freshRecord) {
        await this.attachEntryWithRecord(targetEntry, freshRecord, () => allowFocus && stays(), abort.signal);
      } else {
        targetEntry.state = "unreachable";
        this.renderPaneState(targetEntry, ephemeralErrorMessage("broker_unavailable", "create"), { retry: true, scrap: false });
        this.applyActiveEntryPresentation(false);
        this.renderTabs();
        this.syncControls();
      }
      return;
    }

    // Zero shells exist on the server. NEVER auto-create if any ephemeral server errored,
    // if caller requested lookup-only (`autoCreate: false`), or if an explicit launch started!
    if (this.entries.some((e) => e.provisional)) return;
    if (hasFault) {
      this.showEmptyState(ephemeralErrorMessage("broker_unavailable", "create"), true);
      this.syncControls();
      this.emitState();
      return;
    }
    if (opts?.autoCreate === false || !this.openState) {
      this.syncControls();
      this.emitState();
      return;
    }

    await this.launch(allowFocus && stays());
  }

  minimize(restoreFocus = true): void {
    if (this.disposed || !this.openState) return;
    this.pendingInitialFocus = false;
    if (this.attachAbort) {
      this.attachAbort.abort();
      this.attachAbort = undefined;
      this.attachTargetId = undefined;
    }
    if (this.workspaceScope) {
      this.openByScope.set(this.workspaceScope, false);
    }
    this.closePopovers();
    this.closeKeepBar();
    this.closeScrapConfirmBar();
    // Park attached controllers BEFORE hiding the popover surface so saveScrollAnchor()
    // reads live nonzero viewport bounds and preserves scrollback position.
    for (const entry of this.entries) {
      entry.instance?.controller.setPresented(false);
    }
    this.hideSurface();
    this.syncControls();
    this.emitState();
    if (restoreFocus) {
      this.options.onRestoreWorkspaceFocus?.();
    }
  }

  suspend(): void {
    if (this.disposed) return;
    const visible = this.visibleEntries();
    for (const entry of this.entries) {
      if (!entry.instance) continue;
      if (visible.includes(entry)) {
        entry.instance.controller.suspend();
      } else {
        // After page hide, keep only the shells on screen suspended; other tabs
        // return to dormant and reattach lazily when selected.
        entry.instance.controller.dispose("page_hidden");
        entry.instance = undefined;
        entry.paneHost.replaceChildren();
        entry.state = "dormant";
      }
    }
    for (const scopeKey of Array.from(this.parkedTimersByScope.keys())) {
      this.clearParkedIdleTimer(scopeKey);
    }
    for (const parkedList of this.parkedByScope.values()) {
      for (const entry of parkedList) {
        if (!entry.instance) continue;
        entry.instance.controller.dispose("page_hidden");
        entry.instance = undefined;
        entry.paneHost.replaceChildren();
        entry.state = "dormant";
      }
    }
    this.renderTabs();
  }

  resume(skipSourceRemint: boolean): void {
    if (this.disposed) return;
    for (const entry of this.visibleEntries()) {
      if (entry.instance?.controller.isSuspended()) {
        entry.instance.controller.resume({ quiet: true, skipSourceRemint });
      }
    }
    this.scheduleDiscoveryRefresh(150);
  }

  async requestScrap(force: boolean, targetId?: string): Promise<void> {
    if (this.disposed || this.scrapping || this.promoting) return;
    const entry = targetId
      ? this.entries.find((e) => e.id === targetId)
      : this.activeEntry();
    if (!entry || entry.provisional || !entry.summary) {
      if (this.entries.length === 0) this.closeAndReset();
      return;
    }
    const shell = entry.summary;
    this.mutationSeq += 1;
    this.scrapping = true;
    this.beginAction();
    this.closeKeepBar();
    this.closeScrapConfirmBar();
    this.announce("Scrapping quick shell");
    this.syncControls();
    this.emitState();
    try {
      const outcome = await scrapEphemeralShell({
        realm: shell.realm,
        server: shell.server,
        authority: shell.authority,
        force,
      }, this.fetcher);
      if (this.disposed) return;
      if (outcome.kind === "command_running") {
        // Never select/attach an inactive or dormant tab just to confirm scrap!
        this.openScrapConfirmBar(outcome.command, entry.id);
        return;
      }
      if (outcome.kind === "error") {
        if (outcome.code === "not_ephemeral" || outcome.code === "session_gone") {
          this.mutationSeq += 1;
          this.recordTombstone(entry.id);
          this.removeEntry(entry.id, true);
          this.broadcastSync({ type: "changed", senderId: this.senderId });
          this.notifyToast(ephemeralErrorMessage(outcome.code, "scrap"));
          return;
        }
        this.notifyToast(ephemeralErrorMessage(outcome.code, "scrap"));
        return;
      }
      this.mutationSeq += 1;
      this.recordTombstone(entry.id);
      this.removeEntry(entry.id, true);
      this.broadcastSync({ type: "changed", senderId: this.senderId });
      this.notifyToast(outcome.alreadyGone ? "Quick shell ended" : "Quick shell scrapped");
    } catch {
      if (!this.disposed) this.notifyToast("Could not scrap quick shell. Try again.");
    } finally {
      this.scrapping = false;
      this.endAction();
      if (!this.disposed) {
        this.syncControls();
        this.emitState();
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.keepAbort?.abort();
    this.pendingInitialFocus = false;
    this.clearDiscoveryRetry();
    if (this.discoveryDebounceTimer !== undefined) {
      clearTimeout(this.discoveryDebounceTimer);
      this.discoveryDebounceTimer = undefined;
    }
    if (this.postLaunchDiscoveryTimer !== undefined) {
      clearTimeout(this.postLaunchDiscoveryTimer);
      this.postLaunchDiscoveryTimer = undefined;
    }
    if (this.toastTimer !== undefined) {
      clearTimeout(this.toastTimer);
      this.toastTimer = undefined;
    }
    this.launchAbort?.abort();
    this.discoveryAbort?.abort();
    const priorAttach = this.attachTargetId ? this.entries.find((e) => e.id === this.attachTargetId) : undefined;
    this.attachAbort?.abort();
    this.attachTargetId = undefined;
    this.resetAbortedConnecting(priorAttach);
    this.closePopovers();
    for (const bar of this.slotBars.values()) this.disposeSlotBar(bar);
    this.slotBars.clear();
    try { this.syncChannel?.close(); } catch { /* ignore */ }
    this.syncChannel = undefined;
    for (const off of this.cleanup) off();
    this.cleanup.length = 0;
    // Dispose local controllers cleanly WITHOUT calling DELETE: ephemeral shells
    // persist on the tmux server until explicitly scrapped, exited, or kept.
    for (const entry of this.entries) {
      this.cancelPendingAutoSend(entry);
      entry.instance?.controller.dispose("page_hidden");
      entry.paneHost.remove();
      entry.tabItemEl.remove();
    }
    for (const scopeKey of Array.from(this.parkedTimersByScope.keys())) {
      this.clearParkedIdleTimer(scopeKey);
    }
    for (const parkedList of this.parkedByScope.values()) {
      for (const entry of parkedList) {
        this.cancelPendingAutoSend(entry);
        entry.instance?.controller.dispose("page_hidden");
        entry.paneHost.remove();
        entry.tabItemEl.remove();
      }
    }
    this.parkedByScope.clear();
    this.parkedAtByScope.clear();
    this.openByScope.clear();
    this.activeIdByScope.clear();
    this.arrangementByScope.clear();
    for (const bar of this.slotBars.values()) this.disposeSlotBar(bar);
    this.slotBars.clear();
    this.setSlotState(undefined);
    this.otherScopeShells = [];
    this.entries = [];
    this.activeId = undefined;
    this.hideSurface();
    this.element.remove();
  }

  private targetCount(realm: string, server: string): number {
    let count = 0;
    const seenIds = new Set<string>();
    for (const e of this.entries) {
      if (e.targetRealm === realm && e.targetServer === server) {
        count += 1;
        seenIds.add(e.id);
      }
    }
    for (const s of this.otherScopeShells) {
      if (s.realm === realm && s.server === server && !seenIds.has(s.draftScope)) {
        count += 1;
        seenIds.add(s.draftScope);
      }
    }
    return count;
  }

  private computeBirthGeometry(): Readonly<{ columns: number; rows: number }> | undefined {
    const qsPrefs = this.readPrefs();
    const birthSize = qsPrefs.birthSize;
    if (birthSize === "server") return undefined;
    if (birthSize === "80x24") return Object.freeze({ columns: 80, rows: 24 });
    if (birthSize === "120x36") return Object.freeze({ columns: 120, rows: 36 });
    if (birthSize === "160x48") return Object.freeze({ columns: 160, rows: 48 });
    // Default ("auto") uses 110 cols x auto rows on desktop and fits the drawer
    // on phone full-screen overlays; "custom" honors the configured column width
    // with auto rows; "fit" fits both axes to the current drawer viewport.
    const targetCols = birthSize === "custom"
      ? clampQuickShellCols(qsPrefs.customColumns)
      : birthSize === "auto" && !this.phoneFullScreen
        ? QUICK_SHELL_DEFAULT_COLS
        : undefined;
    const fallback = Object.freeze({ columns: targetCols ?? QUICK_SHELL_DEFAULT_COLS, rows: 36 });
    // While split the new shell opens in the active pane, not the whole drawer.
    const slot = this.splitShown() ? this.activeEntry()?.paneHost : undefined;
    const hostRect = (slot ?? this.terminalHost).getBoundingClientRect();
    const surfaceRect = this.surface.getBoundingClientRect();
    const availW = hostRect.width > 120 ? hostRect.width : surfaceRect.width;
    const availH = hostRect.height > 80 ? hostRect.height : Math.max(0, surfaceRect.height - 40);
    if (!(availW > 120 && availH > 80)) return fallback;
    const prefs = this.options.preferences?.snapshot().preferences;
    const fontChoice = prefs?.terminalFont ?? DEFAULT_TERMINAL_FONT;
    let fontSize = prefs?.fontSize ?? 14;
    if (targetCols !== undefined && prefs?.fontSize == null) {
      // When fitting rows for a fixed column target without an explicit global
      // font override, estimate the effective auto-fit font size for this drawer
      // width so narrow side docks do not leave an empty bottom band.
      const baseCell = measureTerminalCell(14, fontChoice);
      const ratio = baseCell.width > 0 ? baseCell.width / 14 : 0.6;
      const fitPx = Math.floor((availW - 24) / (targetCols * ratio));
      if (Number.isFinite(fitPx) && fitPx > 0) {
        fontSize = Math.max(9, Math.min(14, fitPx));
      }
    }
    const cell = measureTerminalCell(fontSize, fontChoice);
    const cellW = cell.width;
    const cellH = cell.height;
    const folded = !slot && !this.isCoarsePointer() && (surfaceRect.width >= 760 || (this.shortState && surfaceRect.width >= 560));
    const innerToolbarH = folded ? 0 : 32;
    const rawCols = Math.floor((availW - 24) / cellW);
    const rawRows = Math.floor((availH - innerToolbarH - 12) / cellH);
    const minCols = QUICK_SHELL_MIN_COLS;
    const maxCols = this.phoneFullScreen ? 140 : 200;
    const minRows = 20;
    const maxRows = this.phoneFullScreen ? 56 : 60;
    return Object.freeze({
      columns: targetCols ?? Math.max(minCols, Math.min(maxCols, rawCols)),
      rows: Math.max(minRows, Math.min(maxRows, rawRows)),
    });
  }

  private targetMax(realm: string, server: string): number | undefined {
    const meta = this.serverMeta.get(`${realm}\0${server}`);
    if (meta?.maxSessions !== undefined) return meta.maxSessions;
    return this.targets.find((t) => t.realm === realm && t.server === server)?.maxSessions;
  }

  private isTargetAtCapacity(realm: string, server: string): boolean {
    const max = this.targetMax(realm, server);
    return max !== undefined && this.targetCount(realm, server) >= max;
  }

  private pickLaunchTarget(
    explicit?: Readonly<{ realm: string; server: string }>,
    sourceOverride?: Readonly<{ skipSourceBinding?: boolean; sourceBinding?: string; sourceAliasHandle?: string; sourceAgent?: string }>,
  ): { realm: string; server: string; sourceBinding?: string; sourceAliasHandle?: string; sourceAgent?: string } | undefined {
    const source = this.options.getSourceContext?.();
    const withSourceBinding = (realm: string, server: string) => {
      if (sourceOverride) {
        if (sourceOverride.skipSourceBinding) return { realm, server };
        if (sourceOverride.sourceBinding) return { realm, server, sourceBinding: sourceOverride.sourceBinding };
        if (sourceOverride.sourceAliasHandle) return { realm, server, sourceAliasHandle: sourceOverride.sourceAliasHandle };
        if (sourceOverride.sourceAgent) return { realm, server, sourceAgent: sourceOverride.sourceAgent };
      }
      const sameSource = source && source.realm === realm && (!source.server || source.server === server)
        ? source.sourceBinding
        : undefined;
      return { realm, server, ...(sameSource ? { sourceBinding: sameSource } : {}) };
    };
    if (explicit) {
      const found = this.targets.find((t) => t.realm === explicit.realm && t.server === explicit.server);
      if (found) return withSourceBinding(found.realm, found.server);
    }
    const active = this.activeEntry();
    if (active) {
      const activeTarget = this.targets.find((t) => t.realm === active.targetRealm && t.server === active.targetServer);
      if (activeTarget) return withSourceBinding(activeTarget.realm, activeTarget.server);
    }
    if (source?.realm) {
      const exact = this.targets.find((t) => t.realm === source.realm && (!source.server || t.server === source.server));
      if (exact) return withSourceBinding(exact.realm, exact.server);
    }
    const chosen = this.targets.find((t) => `${t.realm}\0${t.server}` === this.selectedTargetKey) ?? this.targets[0];
    if (!chosen) return undefined;
    return withSourceBinding(chosen.realm, chosen.server);
  }

  /** The operator asked for a new shell. */
  private launchNew(...request: Parameters<QuickShellDrawer["launch"]>): Promise<string | undefined> {
    if (!this.busyAction) this.engage();
    return this.launch(...request);
  }

  private async launch(
    allowFocus = this.shouldAutoFocusTerminal(),
    explicitTarget?: Readonly<{ realm: string; server: string }>,
    sourceOverride?: Readonly<{ skipSourceBinding?: boolean; sourceBinding?: string; sourceAliasHandle?: string; sourceAgent?: string }>,
  ): Promise<string | undefined> {
    if (this.disposed || this.busyAction) return undefined;
    const target = this.pickLaunchTarget(explicitTarget, sourceOverride);
    if (!target) {
      if (this.entries.length === 0) {
        this.showEmptyState("Quick shell is unavailable on this host.", false);
      } else {
        this.notifyToast("Quick shell is unavailable on this host.");
      }
      return undefined;
    }
    if (explicitTarget) {
      this.selectedTargetKey = `${target.realm}\0${target.server}`;
    }

    const priorAttach = this.attachTargetId ? this.entries.find((e) => e.id === this.attachTargetId) : undefined;
    this.attachAbort?.abort();
    this.attachTargetId = undefined;
    this.resetAbortedConnecting(priorAttach);
    this.launchAbort?.abort();
    const abort = new AbortController();
    this.launchAbort = abort;
    const stays = this.watchFocus();
    this.mutationSeq += 1;
    this.beginAction();
    this.pendingInitialFocus = allowFocus;
    this.emptyPanel.hidden = true;
    this.closeKeepBar();
    this.closeScrapConfirmBar();

    // Insert provisional "Starting…" tab immediately; its exact DOM node and tabpanel
    // are reused in place once POST /api/ephemeral-shells succeeds.
    const prevActiveId = this.activeId;
    const launchSlotId = this.slotState?.activeSlotId;
    const prevSlotActiveId = launchSlotId ? this.slotState?.slots.get(launchSlotId)?.activeId : undefined;
    const provisionalId = `starting:${this.nextDomSeq}`;
    this.pendingLaunchRestore = Object.freeze({
      provisionalId,
      ...(prevActiveId ? { prevActiveId } : {}),
      ...(launchSlotId ? { launchSlotId } : {}),
      ...(prevSlotActiveId ? { prevSlotActiveId } : {}),
    });
    const provisional = this.createEntryShell({
      id: provisionalId,
      provisional: true,
      targetRealm: target.realm,
      targetServer: target.server,
      state: "starting",
    });
    this.entries.push(provisional);
    this.activate(provisional.id);
    this.renderPaneState(provisional, "Starting quick shell\u2026");
    this.applyActiveEntryPresentation(false);
    this.renderTabs();
    this.renderRealmMenu();
    this.syncControls();
    this.emitState();
    this.announce("Starting quick shell");

    const rollbackProvisional = () => {
      if (this.pendingLaunchRestore?.provisionalId === provisionalId) {
        this.pendingLaunchRestore = undefined;
      }
      const idx = this.entries.indexOf(provisional);
      if (idx >= 0) this.entries.splice(idx, 1);
      provisional.paneHost.remove();
      provisional.tabItemEl.remove();
      if (this.slotState && prevSlotActiveId) {
        const owner = slotOfShell(this.slotState, provisional.id);
        if (owner && owner.activeId === provisional.id && owner.members.includes(prevSlotActiveId)) {
          const nextSlots = new Map(this.slotState.slots);
          nextSlots.set(owner.id, Object.freeze({ ...owner, activeId: prevSlotActiveId }));
          this.slotState = Object.freeze({ ...this.slotState, slots: nextSlots });
        }
      }
      if (this.activeId === provisional.id) {
        this.activeId = prevActiveId && this.entries.some((e) => e.id === prevActiveId)
          ? prevActiveId
          : this.entries[0]?.id;
      }
      this.normalizeSplit();
    };

    try {
      const birth = this.computeBirthGeometry();
      const launchScope = this.workspaceScope;
      const outcome = await createEphemeralShell({
        ...target,
        ...(birth ? { columns: birth.columns, rows: birth.rows } : {}),
        ...(launchScope ? { workspaceScope: launchScope } : {}),
      }, this.fetcher, abort.signal);
      if (this.disposed || abort.signal.aborted) {
        rollbackProvisional();
        return;
      }
      if (outcome.kind === "error") {
        rollbackProvisional();
        const otherOnTarget = this.otherScopeShells.filter((s) => s.realm === target.realm && s.server === target.server).length;
        const message = outcome.code === "at_capacity" && otherOnTarget > 0
          ? `Quick shell limit reached in ${target.realm} (${otherOnTarget} running in other workspaces) \u2014 move or scrap one below.`
          : ephemeralErrorMessage(outcome.code, "create");
        if (this.entries.length === 0) {
          this.showEmptyState(message, true);
        } else {
          this.applyActiveEntryPresentation(false);
          this.notifyToast(message);
        }
        this.renderTabs();
        this.renderRealmMenu();
        return;
      }

      // Upgrade the provisional entry & its exact DOM nodes in place!
      if (this.pendingLaunchRestore?.provisionalId === provisionalId) {
        this.pendingLaunchRestore = undefined;
      }
      let shell = outcome.shell;
      if (this.workspaceScope && launchScope && this.workspaceScope !== launchScope) {
        // Scratch workspace was saved into a named workspace while create was in flight.
        const destScope = this.workspaceScope;
        const migrated = await setEphemeralShellScope({
          realm: shell.realm,
          server: shell.server,
          authority: shell.authority,
          workspaceScope: destScope,
        }, this.fetcher).catch(() => undefined);
        if (migrated && migrated.kind === "updated") {
          shell = Object.freeze({ ...shell, workspaceScope: destScope });
        }
      }
      this.mutationSeq += 1;
      this.clearTombstone(shell.draftScope);
      // Deduplicate if a concurrent list/discovery snapshot somehow inserted the
      // same draftScope before POST returned.
      for (let i = this.entries.length - 1; i >= 0; i--) {
        const dup = this.entries[i]!;
        if (dup !== provisional && dup.id === shell.draftScope) {
          dup.instance?.controller.dispose("client_disconnect");
          dup.paneHost.remove();
          dup.tabItemEl.remove();
          this.entries.splice(i, 1);
        }
      }
      // The operator may have moved on to another shell in the meantime.
      const stillActive = this.activeId === provisional.id;
      if (this.slotState) {
        this.slotState = renameShellInSlots(this.slotState, provisional.id, shell.draftScope);
      }
      if (stillActive) this.activeId = shell.draftScope;
      provisional.id = shell.draftScope;
      provisional.provisional = false;
      provisional.targetRealm = shell.realm;
      provisional.targetServer = shell.server;
      provisional.summary = shell;
      provisional.state = "connecting";
      provisional.paneHost.dataset.shellId = shell.draftScope;
      provisional.tabBtnEl.dataset.shellId = shell.draftScope;
      provisional.tabScrapEl.dataset.shellId = shell.draftScope;

      this.sortEntries();
      this.normalizeSplit();
      if (stillActive) this.setActiveHintForScope(provisional.id);
      this.patchCachedServerShells((shells) => [...shells.filter((s) => s.draftScope !== shell.draftScope), shell]);

      this.mountControllerOnEntry(provisional, shell, allowFocus && stays());
      this.broadcastSync({ type: "changed", senderId: this.senderId });
      return provisional.id;
    } catch {
      rollbackProvisional();
      if (!this.disposed && !abort.signal.aborted) {
        const message = "Could not start quick shell. Try again.";
        if (this.entries.length === 0) {
          this.showEmptyState(message, true);
        } else {
          this.applyActiveEntryPresentation(false);
          this.notifyToast(message);
        }
        this.renderTabs();
        this.renderRealmMenu();
      }
    } finally {
      if (this.launchAbort === abort) this.launchAbort = undefined;
      this.endAction();
      if (!this.disposed) {
        this.syncControls();
        this.emitState();
      }
    }
  }

  private async attachEntryWithRecord(
    entry: QuickShellEntry,
    record: EphemeralShellRecord,
    mayFocus: () => boolean,
    signal?: AbortSignal,
  ): Promise<void> {
    if (this.disposed || signal?.aborted || !this.entries.includes(entry)) return;
    let attachRecord = record;

    if (attachRecord.unified?.state === "adoptable") {
      entry.state = "connecting";
      this.renderPaneState(entry, "Reconnecting quick shell\u2026");
      this.applyActiveEntryPresentation(false);
      this.renderTabs();
      const adopted = await adoptEphemeralShell(attachRecord, readScrollbackRows(), this.fetcher, signal);
      if (this.disposed || signal?.aborted || !this.entries.includes(entry)) return;
      const startSeq = this.mutationSeq;
      try {
        const refreshed = await listEphemeralShells(this.fetcher, signal);
        if (this.disposed || signal?.aborted || !this.entries.includes(entry)) return;
        if (this.mutationSeq === startSeq) {
          this.reconcileServerState(refreshed, { fromDiscovery: false });
        }
        if (!this.entries.includes(entry)) return;
        const updated = refreshed.shells.find((s) => s.draftScope === entry.id);
        if (!updated) {
          if (ephemeralServerStatus(refreshed, entry.targetRealm, entry.targetServer) !== "error") {
            this.removeEntry(entry.id, true);
            this.notifyToast("Quick shell ended");
          }
          return;
        }
        attachRecord = updated;
      } catch {
        if (this.disposed || signal?.aborted || !this.entries.includes(entry)) return;
        if (!adopted) {
          entry.state = "unreachable";
          this.renderPaneState(entry, ephemeralErrorMessage("broker_unavailable", "create"), { retry: true, scrap: false });
          this.renderTabs();
          return;
        }
      }
    }

    if (this.disposed || signal?.aborted || !this.entries.includes(entry)) return;
    if (attachRecord.unified && attachRecord.unified.state !== "open") {
      entry.summary = attachRecord;
      entry.state = "blocked";
      entry.blockedReason = describeBlockedUnifiedState(attachRecord.unified.state);
      this.renderPaneState(entry, entry.blockedReason, { retry: true, scrap: true });
      this.applyActiveEntryPresentation(false);
      this.renderTabs();
      this.syncControls();
      return;
    }

    entry.summary = attachRecord;
    entry.blockedReason = undefined;
    this.mountControllerOnEntry(entry, attachRecord, mayFocus());
  }

  private mountControllerOnEntry(
    entry: QuickShellEntry,
    shell: EphemeralShellRecord,
    allowFocus: boolean,
  ): void {
    if (entry.instance && !entry.instance.controller.state().disposed) {
      entry.state = "live";
      this.applyActiveEntryPresentation(allowFocus);
      this.renderTabs();
      this.syncControls();
      this.emitState();
      return;
    }

    const visible = this.visibleEntries();
    const willShowNow = this.openState && visible.includes(entry);
    if (willShowNow) {
      // Park outgoing panes BEFORE showing incoming paneHost, and unhide incoming
      // paneHost BEFORE Terminal.open() so xterm DomRenderer never measures width=0.
      for (const other of this.entries) {
        if (!visible.includes(other)) {
          other.instance?.controller.setPresented(false);
          other.paneHost.hidden = true;
        }
      }
      this.syncSplitLayout();
    }
    entry.paneHost.replaceChildren();
    entry.paneHost.hidden = !willShowNow;
    this.setControlReady(entry, false);

    const resolveInventory = async (signal: AbortSignal, newerThan: number): Promise<InventorySnapshot> => {
      const listed = await listEphemeralShells(this.fetcher, signal);
      this.syntheticGen = Math.max(this.syntheticGen + 1, newerThan + 1);
      const updated = listed.shells.find((candidate) => candidate.draftScope === shell.draftScope);
      if (updated) {
        const liveEntry = this.entries.find((e) => e.id === shell.draftScope);
        if (liveEntry) {
          liveEntry.summary = updated;
          this.renderTabs();
          this.syncControls();
        }
      }
      return Object.freeze({
        generation: this.syntheticGen,
        readOrder: this.syntheticGen,
        inventory: syntheticInventoryForEphemeral(listed, shell.realm, shell.server),
      });
    };

    const controller = new UnifiedPaneController({
      root: entry.paneHost,
      styleNonce: this.options.styleNonce,
      capabilityMode: "control",
      initialClaimIntent: true,
      engine: "unified-dev",
      historyRows: readScrollbackRows(),
      initialHandle: shell.handle,
      incarnationKey: shell.draftScope,
      initialIdentity: Object.freeze({
        selector: Object.freeze({ realm: shell.realm, server: shell.server, name: shell.name }),
        incarnationKey: shell.draftScope,
        sessionId: shell.sessionId,
      }),
      identityVerified: true,
      initialSnapshotGeneration: this.syntheticGen,
      resolveInventory,
      sessionName: "Quick shell",
      ...(shell.canStageImages ? { imageRealm: shell.realm } : {}),
      composerStorageScope: shell.draftScope,
      fontScopeContext: quickShellFontContext(),
      canRenameSession: false,
      ...(shell.canStageImages ? {
        stageImage: (file, signal) => stageSessionAttachment(shell.realm, file, signal),
        stageImageForRealm: (realm, file, signal) => stageSessionAttachment(realm, file, signal),
      } : {}),
      ...(this.options.snippets ? { snippets: this.options.snippets } : {}),
      ...(this.options.preferences ? { preferences: this.options.preferences } : {}),
      workspaceCell: true,
      isDesignatedPane: () => !this.splitShown() || this.activeEntry() === entry,
      designatePane: () => this.designate(entry.id),
      speechToText: this.options.speechToText,
      ...(this.options.filePreviewUrl ? { filePreviewUrl: this.options.filePreviewUrl } : {}),
      ...(this.options.fileBrowserRealms ? { fileBrowserRealms: this.options.fileBrowserRealms } : {}),
      ...(this.options.noteRealms && this.options.noteRealms.length > 0 ? { noteRealms: this.options.noteRealms } : {}),
      ...(this.options.notesRoot ? { notesRoot: this.options.notesRoot } : {}),
      paneRealm: shell.realm,
      ...(shell.panePath && !shell.panePathLossy ? { panePath: shell.panePath, panePathKnown: true } : {}),
      ...(this.options.beginFileActivation ? { beginFileActivation: this.options.beginFileActivation } : {}),
      ...(this.options.onOpenFile ? { onOpenFile: this.options.onOpenFile } : {}),
      ...(this.options.onBrowseFiles ? { onBrowseFiles: this.options.onBrowseFiles } : {}),
      claimFocusOnCommit: () => {
        if (!this.openState || this.keepOpen || this.scrapConfirmOpen) return false;
        if (this.activeId !== shell.draftScope) return false;
        const activeEl = this.win.document.activeElement;
        if (
          activeEl instanceof Node
          && (this.tablistEl.contains(activeEl)
            || (activeEl instanceof Element && activeEl.closest(".persea-quick-shell__slot-bar") !== null)
            || this.realmMenuEl.contains(activeEl)
            || this.layoutMenuEl.contains(activeEl)
            || this.paneMenuEl.contains(activeEl))
        ) {
          this.pendingInitialFocus = false;
          return false;
        }
        // Never steal focus from the Composer textarea or any editable control
        // outside xterm's own helper textarea (e.g. a staged fork command).
        if (
          activeEl instanceof HTMLElement
          && !activeEl.classList.contains("xterm-helper-textarea")
          && (activeEl instanceof HTMLTextAreaElement || activeEl instanceof HTMLInputElement || activeEl.isContentEditable)
        ) {
          this.pendingInitialFocus = false;
          return false;
        }
        if (this.containsFocus()) {
          this.pendingInitialFocus = false;
          return true;
        }
        if (this.pendingInitialFocus) {
          this.pendingInitialFocus = false;
          return true;
        }
        return false;
      },
      observer: {
        modeApplied: (_gen, mode) => {
          this.setControlReady(entry, mode === "control");
          if (mode !== "control") return;
          const pending = entry.pendingControlAutoSend;
          if (!pending) return;
          entry.pendingControlAutoSend = undefined;
          clearTimeout(pending.timer);
          if (!this.disposed && entry.instance && !entry.instance.controller.state().disposed) {
            if (entry.instance.controller.submitLaunchCommandWord(pending.commandWord)) {
              this.schedulePostLaunchDiscovery();
              pending.resolve("launched");
              return;
            }
            const stillFocusedHere = this.openState && this.entries.includes(entry) && this.activeId === entry.id;
            const staged = entry.instance.controller.stageComposerText(pending.commandWord, { focus: stillFocusedHere && pending.stays() });
            this.notifyToast(`Couldn't auto-send ${pending.commandWord} — staged in Composer.`);
            pending.resolve(staged === "staged_durable" || staged === "staged_ephemeral" ? "staged" : "failed");
            return;
          }
          pending.resolve("failed");
        },
        identityResolve: (outcome) => {
          if (outcome === "session_gone") {
            void this.handleNaturalExit(shell.draftScope);
          }
        },
        transportClosed: (_gen, reason) => {
          this.setControlReady(entry, false);
          if (reason === "stale_target" || reason === "generation_failed" || reason === "unified_unavailable") {
            void this.verifyNaturalExit(shell.draftScope);
          }
        },
      },
    });

    entry.instance = { controller };
    this.previewedIds.delete(entry.id);
    entry.state = "live";
    this.emptyPanel.hidden = true;
    if (!willShowNow) {
      controller.setPresented(false);
    }
    if (this.earlyTypingDropped) {
      this.earlyTypingDropped = false;
      if (willShowNow) controller.notePendingHumanInputDropped();
    }
    controller.connect();
    // A pane that finishes attaching must not pull the focus out of its sibling.
    this.applyActiveEntryPresentation(this.openState && this.activeEntry() === entry && (allowFocus || this.pendingInitialFocus));
    this.renderTabs();
    this.renderRealmMenu();
    this.syncControls();
    this.emitState();
  }

  private focusPreviewEntry(id: string): void {
    const entry = this.entries.find((e) => e.id === id);
    if (!entry) return;
    if (this.isAttached(entry)) {
      void this.selectEntry(id, false);
      return;
    }
    if (this.attachTargetId !== id && this.attachAbort) {
      const prevConnecting = this.attachTargetId ? this.entries.find((e) => e.id === this.attachTargetId) : undefined;
      this.attachAbort.abort();
      this.attachAbort = undefined;
      this.attachTargetId = undefined;
      this.resetAbortedConnecting(prevConnecting);
    }
    if (this.activeId !== id) {
      this.closeKeepBar();
    }
    this.activate(id);
    if (!entry.provisional) this.previewedIds.add(entry.id);
    this.emptyPanel.hidden = true;
    if (!entry.provisional) {
      this.ensureUnattachedPaneState(entry);
    }
    this.applyActiveEntryPresentation(false);
    this.renderTabs();
    this.syncControls();
    this.emitState();
  }

  private ensureUnattachedPaneState(entry: QuickShellEntry): void {
    if (entry.instance || entry.provisional) return;
    if (entry.state === "connecting") {
      if (entry.paneHost.childElementCount === 0) {
        this.renderPaneState(entry, "Connecting\u2026");
      }
      return;
    }
    if (entry.state === "unreachable") {
      this.renderPaneState(entry, ephemeralErrorMessage("broker_unavailable", "create"), { retry: true, scrap: false });
      return;
    }
    if (entry.state === "blocked") {
      this.renderPaneState(entry, entry.blockedReason ?? describeBlockedUnifiedState("unavailable"), { retry: true, scrap: true });
      return;
    }
    this.renderPaneState(entry, this.pausedNotice(entry), { attach: true });
  }

  private pausedNotice(entry: QuickShellEntry): string {
    const ttl = this.effectiveDetachedTtlSeconds(entry.targetRealm, entry.targetServer);
    const persistenceNote = ttl
      ? `Auto-cleaned ~${formatDetachedTtl(ttl)} after all tabs detach.`
      : "Stays running until scrapped (\u00d7), exited, or kept.";
    return `Quick shell #${this.entryNumber(entry.id)} is running in ${entry.targetRealm} (paused in this tab). ${persistenceNote}`;
  }

  private resetAbortedConnecting(entry: QuickShellEntry | undefined): void {
    if (!entry || entry.instance || entry.provisional || entry.state !== "connecting") return;
    if (!this.entries.includes(entry)) return;
    entry.state = "dormant";
    this.ensureUnattachedPaneState(entry);
    this.renderTabs();
    this.syncControls();
  }

  private async selectEntry(id: string, focusXterm: boolean, engages = true): Promise<void> {
    const entry = this.entries.find((e) => e.id === id);
    if (!entry) return;
    const stays = this.watchFocus();
    if (this.activeId !== id) {
      this.closeKeepBar();
    }
    this.activate(id);
    if (engages) this.engage();
    this.previewedIds.delete(entry.id);
    if (!entry.provisional) {
      this.setActiveHintForScope(id);
    }
    this.emptyPanel.hidden = true;

    // Fast path: already attached in this browser tab.
    if (this.isAttached(entry)) {
      this.applyActiveEntryPresentation(focusXterm);
      this.renderTabs();
      this.syncControls();
      this.emitState();
      void this.refreshDiscovery();
      return;
    }
    if (entry.provisional) {
      this.applyActiveEntryPresentation(false);
      this.renderTabs();
      this.syncControls();
      return;
    }

    // Dormant / unreachable / blocked tab clicked: fetch fresh attachable handle & attach lazily!
    this.attachAbort?.abort();
    const abort = new AbortController();
    this.attachAbort = abort;
    this.attachTargetId = id;
    const startSeq = this.mutationSeq;

    entry.state = "connecting";
    this.renderPaneState(entry, "Connecting\u2026");
    this.applyActiveEntryPresentation(false);
    this.renderTabs();
    this.syncControls();

    try {
      const listed = await listEphemeralShells(this.fetcher, abort.signal);
      if (this.disposed) return;
      if (abort.signal.aborted) {
        this.resetAbortedConnecting(entry);
        return;
      }
      if (this.mutationSeq === startSeq) {
        this.reconcileServerState(listed, { fromDiscovery: false });
      }
      if (this.isTombstoned(id)) return;
      let liveEntry = this.entries.find((e) => e.id === id);
      const freshRecord = listed.shells.find((s) => s.draftScope === id);
      if (!liveEntry || !freshRecord) {
        if (liveEntry) {
          const srvStatus = ephemeralServerStatus(listed, liveEntry.targetRealm, liveEntry.targetServer);
          if (srvStatus !== "error") {
            // A concurrent sibling mutation (e.g. another tab's WebSocket exiting)
            // bumped mutationSeq and skipped reconcileServerState, but the healthy
            // server response still confirmed this unattached tab is gone.
            this.removeEntry(id, false, srvStatus === "disabled");
            liveEntry = undefined;
          }
        }
        if (!liveEntry) {
          // Stale unattached tab confirmed gone on server: quiet removal + toast, never auto-attach dormant sibling.
          await this.notifyDisappearedShell(id);
          if (this.entries.length === 0) {
            this.closeAndReset();
          } else {
            const fallback = this.activeEntry();
            if (fallback && !fallback.instance && !fallback.provisional) {
              this.ensureUnattachedPaneState(fallback);
            }
            this.applyActiveEntryPresentation(Boolean(fallback?.instance && focusXterm && stays()));
          }
        } else {
          liveEntry.state = "unreachable";
          this.renderPaneState(liveEntry, ephemeralErrorMessage("broker_unavailable", "create"), { retry: true, scrap: false });
          this.renderTabs();
          this.syncControls();
        }
        return;
      }
      await this.attachEntryWithRecord(liveEntry, freshRecord, () => focusXterm && stays(), abort.signal);
    } catch {
      if (this.disposed) return;
      if (abort.signal.aborted) {
        this.resetAbortedConnecting(entry);
        return;
      }
      const stillPresent = this.entries.find((e) => e.id === id);
      if (stillPresent) {
        stillPresent.state = "unreachable";
        this.renderPaneState(stillPresent, ephemeralErrorMessage("broker_unavailable", "create"), { retry: true, scrap: false });
        this.renderTabs();
        this.syncControls();
      }
    }
  }

  private renderPaneState(
    entry: QuickShellEntry,
    message: string,
    actions: Readonly<{ attach?: boolean; retry?: boolean; scrap?: boolean }> = {},
  ): void {
    if (entry.instance) return;
    const doc = this.win.document;
    const panel = doc.createElement("div");
    panel.className = "persea-quick-shell__pane-state";
    panel.tabIndex = -1;
    const p = doc.createElement("p");
    p.textContent = message;
    panel.append(p);
    if (actions.attach || actions.retry || actions.scrap) {
      const btnRow = doc.createElement("div");
      btnRow.className = "persea-quick-shell__empty-actions";
      if (actions.attach) {
        const attachBtn = doc.createElement("button");
        attachBtn.type = "button";
        attachBtn.className = "persea-quick-shell__btn persea-quick-shell__btn--primary persea-quick-shell__btn--attach";
        attachBtn.textContent = "Attach shell";
        attachBtn.addEventListener("click", () => { void this.selectEntry(entry.id, this.shouldAutoFocusTerminal()); });
        btnRow.append(attachBtn);
      }
      if (actions.retry) {
        const retryBtn = doc.createElement("button");
        retryBtn.type = "button";
        retryBtn.className = "persea-quick-shell__btn persea-quick-shell__btn--primary";
        retryBtn.textContent = "Retry";
        retryBtn.addEventListener("click", () => { void this.selectEntry(entry.id, this.shouldAutoFocusTerminal()); });
        btnRow.append(retryBtn);
      }
      if (actions.scrap && !entry.provisional) {
        const scrapBtn = doc.createElement("button");
        scrapBtn.type = "button";
        scrapBtn.className = "persea-quick-shell__btn persea-quick-shell__btn--danger";
        scrapBtn.textContent = "Scrap shell";
        scrapBtn.addEventListener("click", () => { void this.requestScrap(false, entry.id); });
        btnRow.append(scrapBtn);
      }
      panel.append(btnRow);
    }
    const held = doc.activeElement?.parentElement === entry.paneHost;
    entry.paneHost.replaceChildren(panel);
    if (held) panel.focus({ preventScroll: true });
  }

  private applyActiveEntryPresentation(focusActive: boolean): void {
    this.normalizeSplit();
    const active = this.activeEntry();
    const visible = this.visibleEntries();
    // Pass 1: park outgoing panes BEFORE setting hidden=true so saveScrollAnchor()
    // sees live nonzero layout bounds and preserves scrollback reading position.
    for (const entry of this.entries) {
      const onScreen = visible.includes(entry);
      if (!(this.openState && onScreen)) {
        entry.instance?.controller.setPresented(false);
        entry.paneHost.hidden = !onScreen;
      }
    }
    // Panes get their size here, so that none is measured at a wrong one.
    this.syncSplitLayout();
    // Pass 2: un-hide incoming panes BEFORE setPresented(true) so
    // restoreScrollAnchor() and renderer refresh measure live layout bounds.
    for (const entry of visible) {
      if (entry.paneHost.childElementCount === 0) this.ensureUnattachedPaneState(entry);
      entry.paneHost.hidden = false;
      if (this.openState) entry.instance?.controller.setPresented(true);
    }
    this.cancelSiblingDictation();
    if (this.openState && focusActive && active?.instance) {
      this.focusTerminal();
    }
  }

  private removeEntry(id: string, allowFocusRestore: boolean, preserveFontOverride = false): void {
    const idx = this.entries.findIndex((e) => e.id === id);
    if (idx < 0) return;
    if (this.attachTargetId === id) {
      this.attachAbort?.abort();
      this.attachTargetId = undefined;
    }
    this.previewedIds.delete(id);
    const [removed] = this.entries.splice(idx, 1);
    if (removed) {
      this.cancelPendingAutoSend(removed);
      removed.instance?.controller.dispose("client_disconnect");
      removed.instance = undefined;
      removed.paneHost.remove();
      removed.tabItemEl.remove();
    }
    if (!preserveFontOverride) {
      this.clearShellFontOverride(id);
    }
    this.patchCachedServerShells((shells) => shells.filter((s) => s.draftScope !== id));
    if (removed && !removed.provisional) this.options.onShellsChanged?.();
    if (this.pendingScrapId === id) {
      this.closeScrapConfirmBar();
    }
    if (this.entries.length === 0) {
      this.attachAbort?.abort();
      this.attachTargetId = undefined;
      this.activeId = undefined;
      this.setSlotState(undefined);
      this.lastScrolledActiveId = undefined;
      this.setActiveHintForScope(undefined);
      if (this.workspaceScope) {
        this.openByScope.delete(this.workspaceScope);
        this.activeIdByScope.delete(this.workspaceScope);
      }
      this.renderTabs();
      this.renderRealmMenu();
      this.closeAndReset(allowFocusRestore ? undefined : false);
      return;
    }
    const switched = this.activeId === id;
    if (this.slotState) {
      const prevSlotState = this.slotState;
      const liveIds = this.orderedEntryIds();
      const reconciled = reconcileSlots(prevSlotState, liveIds);
      this.setSlotState(reconciled);
      if (switched) {
        this.solo = false;
        this.closeKeepBar();
        let next: QuickShellEntry | undefined;
        if (reconciled) {
          next = this.entries.find((e) => e.id === activeShellOf(reconciled));
        } else {
          const liveSet = new Set(liveIds);
          const survivingActiveId = orderedSlots(prevSlotState)
            .map((slot) => slot.activeId)
            .find((sid) => liveSet.has(sid))
            ?? orderedSlots(prevSlotState)
              .flatMap((slot) => slot.members)
              .find((sid) => liveSet.has(sid));
          next = (survivingActiveId ? this.entries.find((e) => e.id === survivingActiveId) : undefined)
            ?? this.entries[Math.min(idx, this.entries.length - 1)]
            ?? this.entries[0];
        }
        this.activeId = next?.id;
        if (next && !next.provisional) this.setActiveHintForScope(next.id);
      }
    } else if (switched) {
      this.solo = false;
      const next = this.entries[Math.min(idx, this.entries.length - 1)] ?? this.entries[0];
      this.activeId = next?.id;
      if (next && !next.provisional) {
        this.setActiveHintForScope(next.id);
      }
      this.closeKeepBar();
    }
    const active = this.activeEntry();
    if (this.openState && active && !active.instance && !active.provisional) {
      // Never auto-attach a dormant remaining tab (avoids unsolicited lease stealing);
      // render its dormant pane panel with an explicit "Attach shell" button instead.
      this.ensureUnattachedPaneState(active);
    }
    // Typing in the shell that stays (its Composer included), or navigating tabs, goes on undisturbed.
    const focusedNow = this.win.document.activeElement;
    const focusedTabId = focusedNow instanceof HTMLElement && this.element.contains(focusedNow)
      ? focusedNow.closest<HTMLButtonElement>('button[role="tab"]')?.dataset.shellId
      : undefined;
    const keepsFocus = !switched && Boolean(active?.paneHost.contains(focusedNow) || focusedTabId);
    // Run presentation BEFORE renderTabs so `data-split` and slot bars settle
    // while the header tablist is visible for focus preservation.
    this.applyActiveEntryPresentation(this.openState && allowFocusRestore && !keepsFocus);
    this.renderTabs();
    this.renderRealmMenu();
    if (focusedTabId && focusedTabId !== id && this.openState) {
      const targetTab = this.entries.find((e) => e.id === focusedTabId)?.tabBtnEl;
      if (targetTab && targetTab.isConnected && this.win.document.activeElement !== targetTab) {
        targetTab.focus({ preventScroll: true });
      }
    }
    this.syncControls();
    this.emitState();
  }

  private handleExternalPromotion(draftScope: string, name?: string): void {
    const existing = this.entries.find((e) => e.id === draftScope);
    if (!existing) return;
    const wasOpen = this.openState;
    this.mutationSeq += 1;
    this.recordTombstone(draftScope);
    // Quietly detach local quick-shell controller so Keep in another tab
    // does not trigger a spurious "Control moved elsewhere" or "Quick shell ended".
    this.removeEntry(draftScope, false);
    if (name && wasOpen) {
      this.notifyToast(`Kept as ${name}`);
    }
  }

  private async notifyDisappearedShell(draftScope: string): Promise<void> {
    if (this.disposed) return;
    try {
      const abort = new AbortController();
      const inventory = await fetchInventory(abort.signal);
      if (this.disposed) return;
      const resolved = resolveDraftScope(inventory, draftScope);
      if (resolved.kind === "found") {
        this.notifyToast(`Kept as ${resolved.session.name} elsewhere`);
        return;
      }
    } catch { /* fallback to standard ended notice */ }
    if (!this.disposed) {
      this.notifyToast("Quick shell ended");
    }
  }

  private async verifyNaturalExit(draftScope: string): Promise<void> {
    if (this.disposed || this.scrapping || this.promoting) return;
    const entry = this.entries.find((e) => e.id === draftScope);
    if (!entry || entry.provisional) return;
    try {
      const discovered = await discoverEphemeralShells(this.fetcher);
      if (this.disposed || this.scrapping || this.promoting) return;
      if (!this.entries.some((e) => e.id === draftScope)) return;
      if (ephemeralServerStatus(discovered, entry.targetRealm, entry.targetServer) === "error") {
        return;
      }
      const stillAlive = discovered.shells.some((candidate) => candidate.draftScope === draftScope);
      if (!stillAlive) {
        await this.handleNaturalExit(draftScope);
      }
    } catch { /* ignore transient check error */ }
  }

  private async handleNaturalExit(draftScope: string): Promise<void> {
    if (this.disposed || this.scrapping || this.promoting) return;
    if (!this.entries.some((e) => e.id === draftScope)) return;
    const shouldRestoreFocus = this.openState || this.containsFocus();
    this.mutationSeq += 1;
    this.recordTombstone(draftScope);
    this.removeEntry(draftScope, shouldRestoreFocus);
    this.broadcastSync({ type: "changed", senderId: this.senderId });
    await this.notifyDisappearedShell(draftScope);
  }

  private notifyToast(message: string): void {
    this.announce(message);
    this.options.onToast?.(message);
  }

  /** A shell that is being kept has left the list before Keep knows, and Keep still needs its tab and its font. */
  private keepUnsettled(id: string): boolean {
    return this.unsettledKeeps.has(id) && (this.promoting || this.keepForm.openFor === id);
  }

  private get keepOpen(): boolean {
    return this.keepForm.openFor !== undefined;
  }

  private toggleKeepBar(takesFocus = true): void {
    const active = this.activeEntry();
    if (!active || active.provisional || !active.summary || this.busyAction) return;
    if (this.keepOpen) {
      this.closeKeepBar();
      if (!this.isCoarsePointer()) this.focusTerminal();
      return;
    }
    this.closeScrapConfirmBar();
    const shell = active.summary;
    const agent = this.visibleAgentFor(shell);
    const { isNameTaken } = this.options.getKeepContext?.() ?? {};
    const name = freeSessionName(
      suggestSessionName(shell, agent),
      (candidate) => isNameTaken?.(shell.realm, shell.server, candidate) === true,
    );
    this.keepForm.open(active.id, this.keepTitle(active), name, takesFocus);
    this.keepBtn.setAttribute("aria-expanded", "true");
    const abort = new AbortController();
    this.keepAbort = abort;
    void this.options.refreshKeepContext?.().catch(() => { /* The list that is there still holds. */ }).then(() => {
      if (!abort.signal.aborted) this.keepForm.refresh();
    });
    if (agent?.handle) void this.loadKeepAgent(agent.handle, abort.signal);
  }

  private keepTitle(entry: QuickShellEntry): string {
    const label = entry.summary ? formatQuickShellTabLabel(entry.summary, this.showRealmInLabels(), this.visibleAgentFor(entry.summary)) : "";
    return `Keep ${this.entryNumber(entry.id)} \u00b7 ${label}`;
  }

  /** Offers the agent's name and note only with their current text, so Keep cannot write over one unseen. */
  private async loadKeepAgent(handle: string, signal: AbortSignal): Promise<void> {
    try {
      const record = await fetchAgentSessionDetail(handle, this.fetcher, signal);
      if (record && !signal.aborted && !this.promoting) this.keepForm.showAgent(keepAgentBase(record));
    } catch { /* The fields stay hidden. */ }
  }

  private closeKeepBar(): void {
    const shell = this.keepForm.openFor;
    if (shell !== undefined && this.unsettledKeeps.has(shell)) this.scheduleDiscoveryRefresh(150);
    this.keepAbort?.abort();
    this.keepAbort = undefined;
    this.keepForm.close();
    this.keepBtn.setAttribute("aria-expanded", "false");
  }

  private async submitKeep(values: KeepValues, destination: KeepDestination): Promise<void> {
    const active = this.entries.find((entry) => entry.id === this.keepForm.openFor);
    if (this.disposed || this.promoting || this.scrapping || !active || active.provisional || !active.summary) return;
    const shell = active.summary;
    const originScope = this.workspaceScope;
    const originContext = this.options.getPromotionContext?.();
    const originLabel = originContext?.workspaceLabel ?? (originScope ? this.describeWorkspaceScope(originScope) : undefined);
    const originFontContext = this.options.getPromotedFontContext?.(destination);
    this.mutationSeq += 1;
    this.promoting = true;
    const retry = this.unsettledKeeps.has(active.id);
    this.unsettledKeeps.add(active.id);
    this.beginAction();
    this.keepForm.setBusy(true);
    this.announce("Promoting quick shell");
    this.syncControls();
    this.emitState();
    const promotion = await promoteOrRecover(
      shell,
      () => promoteEphemeralShell({ realm: shell.realm, server: shell.server, authority: shell.authority, name: values.name }, this.fetcher),
      () => fetchInventory(new AbortController().signal),
      retry,
    );
    if (isKeepSettled(promotion)) this.unsettledKeeps.delete(active.id);
    this.promoting = false;
    this.endAction();
    if (this.disposed) return;
    this.keepForm.setBusy(false);
    const scopeUnchanged = this.workspaceScope === originScope;
    try {
      if (!promotion.ok) {
        // A shell that did end in the meantime was held back from the last list.
        this.scheduleDiscoveryRefresh(150);
        const message = keepPromotionMessage(promotion.code);
        if (promotion.code === "not_ephemeral" || promotion.code === "session_gone") {
          this.mutationSeq += 1;
          this.recordTombstone(active.id);
          if (scopeUnchanged) this.removeEntry(active.id, true);
          else this.removeParkedOrOtherEntry(active.id);
          this.broadcastSync({ type: "changed", senderId: this.senderId });
          this.notifyToast(message);
        } else if (this.keepForm.openFor === active.id) {
          const naming = promotion.code === "invalid_name" || promotion.code === "name_taken";
          this.keepForm.fail(message, naming ? "name" : undefined);
        } else {
          this.notifyToast(message);
        }
        return;
      }
      const { session } = promotion;
      this.mutationSeq += 1;
      this.recordTombstone(active.id);
      // The font goes with the shell to the place that was chosen, never to a
      // workspace that was opened in the meantime.
      const lostPlace = !scopeUnchanged && (destination.kind === "here" || destination.kind === "split");
      const fromFont = terminalFontScope(shell.draftScope, quickShellFontContext());
      const promotedKey = stableSessionPreferenceKey(session.realm, session.server, session.name) ?? session.draftScope;
      const toFont = terminalFontScope(promotedKey, lostPlace ? undefined : originFontContext);
      if (fromFont && toFont) {
        migrateTerminalFontOverride(fromFont, toFont, { overwrite: true });
      }
      migrateQuickShellScrollback(shell.draftScope, session.realm, session.server, session.name);
      this.broadcastSync({ type: "promoted", senderId: this.senderId, draftScope: session.draftScope, name: session.name });
      if (scopeUnchanged) {
        const beside = destination.kind === "here" || destination.kind === "split";
        this.removeEntry(active.id, !beside, true);
        if (beside && this.openState && this.entries.length > 0) {
          // Minimize remaining quick shells so the new permanent pane is visible immediately.
          this.minimize();
        }
      } else {
        this.removeParkedOrOtherEntry(active.id);
      }
      this.options.onPromoted?.(Object.freeze({
        ...session,
        destination,
        ...(values.alias !== undefined ? { alias: values.alias } : {}),
        ...(values.agent !== undefined ? { agent: values.agent } : {}),
        ...(originScope !== undefined ? { sourceWorkspaceScope: originScope } : {}),
        ...(originLabel !== undefined ? { sourceWorkspaceLabel: originLabel } : {}),
        ...(originContext?.targetPaneKey !== undefined ? { sourceTargetPaneKey: originContext.targetPaneKey } : {}),
        ...(originContext?.targetIncarnation !== undefined ? { sourceTargetIncarnation: originContext.targetIncarnation } : {}),
        ...(originContext?.navigationGen !== undefined ? { sourceNavigationGen: originContext.navigationGen } : {}),
      }));
    } finally {
      this.syncControls();
      this.emitState();
    }
  }

  private removeParkedOrOtherEntry(draftScope: string): void {
    this.otherScopeShells = this.otherScopeShells.filter((s) => s.draftScope !== draftScope);
    this.patchCachedServerShells((shells) => shells.filter((s) => s.draftScope !== draftScope));
    this.options.onShellsChanged?.();
    for (const [scopeKey, parkedList] of Array.from(this.parkedByScope.entries())) {
      const remaining = parkedList.filter((e) => {
        if (e.id !== draftScope) return true;
        e.instance?.controller.dispose("client_disconnect");
        e.paneHost.remove();
        e.tabItemEl.remove();
        return false;
      });
      if (remaining.length > 0) {
        this.parkedByScope.set(scopeKey, remaining);
      } else {
        this.parkedByScope.delete(scopeKey);
        this.clearParkedIdleTimer(scopeKey);
        if (!this.otherScopeShells.some((s) => s.workspaceScope === scopeKey)) {
          this.openByScope.delete(scopeKey);
          this.activeIdByScope.delete(scopeKey);
        }
      }
    }
    this.renderRealmMenu();
  }

  private openScrapConfirmBar(command: string | undefined, targetId: string): void {
    this.closeKeepBar();
    this.clearScrapTargetHighlight();
    this.scrapConfirmOpen = true;
    this.pendingScrapId = targetId;
    this.pendingScrapForce = Boolean(command);
    this.pendingScrapCommand = command;
    const entry = this.entries.find((e) => e.id === targetId);
    if (entry) {
      entry.tabItemEl.dataset.scrapTarget = "true";
    }
    this.scrapConfirmMsg.textContent = this.scrapQuestion(targetId, command);
    this.scrapConfirmBtn.textContent = command ? "Scrap anyway" : "Scrap";
    this.scrapConfirmBar.hidden = false;
    this.scrapCancelBtn.focus();
  }

  private scrapQuestion(targetId: string, command: string | undefined): string {
    const idx = this.entryNumber(targetId);
    const shell = this.entries.find((e) => e.id === targetId)?.summary;
    const label = shell ? formatQuickShellTabLabel(shell, this.showRealmInLabels(), this.visibleAgentFor(shell)) : "shell";
    return command
      ? `${idx} \u00b7 ${label}: ${command} is still running \u2014 scrap anyway?`
      : `Scrap quick shell ${idx} \u00b7 ${label}? This destroys its tmux session.`;
  }

  private clearScrapTargetHighlight(): void {
    for (const e of this.entries) {
      delete e.tabItemEl.dataset.scrapTarget;
    }
  }

  private openScrapOtherConfirmBar(command: string, shell: EphemeralShellSummary): void {
    this.closeKeepBar();
    this.clearScrapTargetHighlight();
    this.scrapConfirmOpen = true;
    this.pendingScrapId = undefined;
    this.pendingScrapOther = shell;
    this.pendingScrapForce = true;
    const scopeLabel = this.describeWorkspaceScope(shell.workspaceScope);
    const label = formatQuickShellTabLabel(shell, this.showRealmInLabels(), this.visibleAgentFor(shell));
    this.scrapConfirmMsg.textContent = `${scopeLabel} \u00b7 ${label}: ${command} is still running \u2014 scrap anyway?`;
    this.scrapConfirmBtn.textContent = "Scrap anyway";
    this.scrapConfirmBar.hidden = false;
    this.scrapCancelBtn.focus();
  }

  private async requestScrapOther(shell: EphemeralShellSummary, force: boolean): Promise<void> {
    if (this.disposed || this.scrapping || this.promoting) return;
    this.mutationSeq += 1;
    this.scrapping = true;
    this.beginAction();
    this.closeKeepBar();
    this.closeScrapConfirmBar();
    this.announce("Scrapping quick shell");
    this.syncControls();
    this.emitState();
    try {
      const outcome = await scrapEphemeralShell({
        realm: shell.realm,
        server: shell.server,
        authority: shell.authority,
        force,
      }, this.fetcher);
      if (this.disposed) return;
      if (outcome.kind === "command_running") {
        this.openScrapOtherConfirmBar(outcome.command, shell);
        return;
      }
      if (outcome.kind === "error" && outcome.code !== "not_ephemeral" && outcome.code !== "session_gone") {
        this.notifyToast(ephemeralErrorMessage(outcome.code, "scrap"));
        return;
      }
      this.mutationSeq += 1;
      this.recordTombstone(shell.draftScope);
      this.clearShellFontOverride(shell.draftScope);
      this.otherScopeShells = this.otherScopeShells.filter((s) => s.draftScope !== shell.draftScope);
      this.patchCachedServerShells((shells) => shells.filter((s) => s.draftScope !== shell.draftScope));
      this.options.onShellsChanged?.();
      for (const [scopeKey, parkedList] of Array.from(this.parkedByScope.entries())) {
        const remaining = parkedList.filter((e) => {
          if (e.id !== shell.draftScope) return true;
          e.instance?.controller.dispose("client_disconnect");
          e.paneHost.remove();
          e.tabItemEl.remove();
          return false;
        });
        if (remaining.length > 0) this.parkedByScope.set(scopeKey, remaining);
        else {
          this.parkedByScope.delete(scopeKey);
          if (!this.otherScopeShells.some((s) => s.workspaceScope === scopeKey)) {
            this.openByScope.delete(scopeKey);
            this.activeIdByScope.delete(scopeKey);
          }
        }
      }
      this.broadcastSync({ type: "changed", senderId: this.senderId });
      this.renderRealmMenu();
      if (!this.emptyPanel.hidden) {
        const nextMsg = this.otherScopeShells.length > 0
          ? "Slot freed \u2014 click Start quick shell to open one here."
          : "No quick shells running \u2014 click Start quick shell to open one.";
        this.showEmptyState(nextMsg, true);
      }
      this.notifyToast("Quick shell scrapped");
      this.scheduleDiscoveryRefresh(100);
    } catch {
      if (!this.disposed) this.notifyToast("Could not scrap quick shell. Try again.");
    } finally {
      this.scrapping = false;
      this.endAction();
      if (!this.disposed) {
        this.syncControls();
        this.emitState();
      }
    }
  }

  private async moveOtherShellHere(shell: EphemeralShellSummary, stays = this.watchFocus()): Promise<void> {
    if (this.disposed || this.busyAction || !this.workspaceScope) return;
    const targetScope = this.workspaceScope;
    this.mutationSeq += 1;
    this.beginAction();
    this.closePopovers();
    this.syncControls();
    this.emitState();
    try {
      const outcome = await setEphemeralShellScope({
        realm: shell.realm,
        server: shell.server,
        authority: shell.authority,
        workspaceScope: targetScope,
      }, this.fetcher);
      if (this.disposed) return;
      if (outcome.kind === "error") {
        if (outcome.code === "session_gone" || outcome.code === "not_ephemeral") {
          this.otherScopeShells = this.otherScopeShells.filter((s) => s.draftScope !== shell.draftScope);
          this.patchCachedServerShells((shells) => shells.filter((s) => s.draftScope !== shell.draftScope));
          this.renderRealmMenu();
          if (!this.emptyPanel.hidden) {
            this.showEmptyState(this.emptyMsg.textContent ?? "", true);
          }
          this.scheduleDiscoveryRefresh(100);
        }
        this.notifyToast(ephemeralErrorMessage(outcome.code, "scope"));
        return;
      }
      this.mutationSeq += 1;
      const updatedSummary: EphemeralShellSummary = Object.freeze({ ...shell, workspaceScope: targetScope });
      this.patchCachedServerShells((shells) => shells.map((s) => (
        s.draftScope === shell.draftScope ? updatedSummary : s
      )));
      this.options.onShellsChanged?.();
      let movedEntry: QuickShellEntry | undefined;
      for (const [scopeKey, parkedList] of Array.from(this.parkedByScope.entries())) {
        const idx = parkedList.findIndex((e) => e.id === shell.draftScope);
        if (idx >= 0) {
          movedEntry = parkedList.splice(idx, 1)[0];
          if (parkedList.length === 0) {
            this.parkedByScope.delete(scopeKey);
            if (!this.otherScopeShells.some((s) => s.workspaceScope === scopeKey && s.draftScope !== shell.draftScope)) {
              this.openByScope.delete(scopeKey);
              this.activeIdByScope.delete(scopeKey);
            }
          }
          break;
        }
      }
      if (this.workspaceScope !== targetScope) {
        // User switched workspaces while move was in flight: park under targetScope instead of attaching here.
        if (movedEntry) {
          movedEntry.summary = updatedSummary;
          const dest = this.parkedByScope.get(targetScope) ?? [];
          dest.push(movedEntry);
          this.parkedByScope.set(targetScope, dest);
        }
        this.otherScopeShells = this.otherScopeShells.map((s) => (
          s.draftScope === shell.draftScope ? updatedSummary : s
        ));
        this.broadcastSync({ type: "changed", senderId: this.senderId });
        this.renderRealmMenu();
        return;
      }
      this.otherScopeShells = this.otherScopeShells.filter((s) => s.draftScope !== shell.draftScope);
      if (movedEntry) {
        movedEntry.summary = updatedSummary;
        this.terminalHost.append(movedEntry.paneHost);
      } else {
        movedEntry = this.createEntryShell({
          id: updatedSummary.draftScope,
          provisional: false,
          targetRealm: updatedSummary.realm,
          targetServer: updatedSummary.server,
          summary: updatedSummary,
          state: "dormant",
        });
      }
      if (!this.entries.some((e) => e.id === movedEntry!.id)) {
        this.entries.push(movedEntry);
      }
      this.sortEntries();
      this.emptyPanel.hidden = true;
      this.broadcastSync({ type: "changed", senderId: this.senderId });
      this.notifyToast("Moved quick shell here");
      this.renderTabs();
      this.renderRealmMenu();
      this.syncControls();
      this.emitState();
      await this.selectEntry(movedEntry.id, this.shouldAutoFocusTerminal() && stays(), stays());
    } catch {
      if (!this.disposed) this.notifyToast("Could not move quick shell. Try again.");
    } finally {
      this.endAction();
      if (!this.disposed) {
        this.syncControls();
        this.emitState();
      }
    }
  }

  private buildOtherScopeListElement(): HTMLDivElement | undefined {
    if (this.otherScopeShells.length === 0) return undefined;
    const doc = this.win.document;
    const list = doc.createElement("div");
    list.className = "persea-quick-shell__other-list";
    const showRealm = this.showRealmInLabels();
    for (const shell of this.otherScopeShells) {
      const row = doc.createElement("div");
      row.className = "persea-quick-shell__other-row";
      row.dataset.otherShellId = shell.draftScope;
      const info = doc.createElement("div");
      info.className = "persea-quick-shell__other-info";
      const scopeLabel = this.describeWorkspaceScope(shell.workspaceScope);
      const tabLabel = formatQuickShellTabLabel(shell, showRealm, this.visibleAgentFor(shell));
      const scopeEl = doc.createElement("span");
      scopeEl.className = "persea-quick-shell__other-scope";
      scopeEl.textContent = scopeLabel;
      const metaEl = doc.createElement("span");
      metaEl.className = "persea-quick-shell__other-meta";
      metaEl.textContent = tabLabel;
      info.append(scopeEl, metaEl);

      const rowActions = doc.createElement("div");
      rowActions.className = "persea-quick-shell__other-actions";
      if (this.workspaceScope) {
        const moveBtn = doc.createElement("button");
        moveBtn.type = "button";
        moveBtn.className = "persea-quick-shell__other-btn persea-quick-shell__other-btn--move";
        moveBtn.textContent = "Move here";
        moveBtn.disabled = this.busyAction;
        moveBtn.setAttribute("aria-label", `Move quick shell from ${scopeLabel} (${tabLabel}) here`);
        moveBtn.title = "Attach this quick shell to the current workspace";
        moveBtn.addEventListener("click", (event) => {
          event.stopPropagation();
          void this.moveOtherShellHere(shell);
        });
        rowActions.append(moveBtn);
      }
      const scrapBtn = doc.createElement("button");
      scrapBtn.type = "button";
      scrapBtn.className = "persea-quick-shell__other-btn persea-quick-shell__other-btn--danger persea-quick-shell__other-btn--scrap";
      scrapBtn.textContent = "Scrap";
      scrapBtn.disabled = this.busyAction;
      scrapBtn.setAttribute("aria-label", `Scrap quick shell from ${scopeLabel} (${tabLabel})`);
      scrapBtn.title = "Scrap this quick shell (destroys its ephemeral tmux session)";
      scrapBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        this.closeRealmMenu(false);
        void this.requestScrapOther(shell, false);
      });
      rowActions.append(scrapBtn);
      row.append(info, rowActions);
      list.append(row);
    }
    return list;
  }

  private closeScrapConfirmBar(): void {
    this.scrapConfirmOpen = false;
    this.pendingScrapId = undefined;
    this.pendingScrapOther = undefined;
    this.pendingScrapForce = false;
    this.pendingScrapCommand = undefined;
    this.clearScrapTargetHighlight();
    this.scrapConfirmBar.hidden = true;
    this.scrapConfirmMsg.textContent = "";
  }

  private closeAndReset(restoreFocus?: boolean): void {
    const shouldRestore = restoreFocus ?? (this.openState || this.containsFocus());
    this.pendingInitialFocus = false;
    if (this.attachAbort) {
      this.attachAbort.abort();
      this.attachAbort = undefined;
      this.attachTargetId = undefined;
    }
    if (this.workspaceScope) {
      this.openByScope.set(this.workspaceScope, false);
    }
    this.closePopovers();
    this.closeKeepBar();
    this.closeScrapConfirmBar();
    this.emptyPanel.hidden = true;
    this.hideSurface();
    this.syncControls();
    this.emitState();
    if (shouldRestore) {
      this.options.onRestoreWorkspaceFocus?.();
    }
  }

  private showEmptyState(message: string, showTargetButtons: boolean): void {
    const doc = this.win.document;
    this.emptyMsg.textContent = message;
    this.emptyActionsEl.replaceChildren();
    if (showTargetButtons) {
      if (this.targets.length <= 1) {
        const retryBtn = doc.createElement("button");
        retryBtn.type = "button";
        retryBtn.className = "persea-quick-shell__btn persea-quick-shell__btn--primary";
        retryBtn.textContent = "Start quick shell";
        retryBtn.hidden = this.targets.length === 0;
        retryBtn.addEventListener("click", () => { void this.launchNew(); });
        this.emptyActionsEl.append(retryBtn);
      } else {
        for (const target of this.targets) {
          const btn = doc.createElement("button");
          btn.type = "button";
          btn.className = "persea-quick-shell__btn persea-quick-shell__btn--primary";
          const label = target.displayName !== target.realm ? `${target.displayName} (${target.realm})` : target.realm;
          btn.textContent = `Start in ${label}`;
          btn.addEventListener("click", () => { void this.launchNew(this.shouldAutoFocusTerminal(), target); });
          this.emptyActionsEl.append(btn);
        }
      }
    }
    const existingOther = this.emptyPanel.querySelector(".persea-quick-shell__empty-other");
    existingOther?.remove();
    const otherList = this.buildOtherScopeListElement();
    if (otherList) {
      const wrap = doc.createElement("div");
      wrap.className = "persea-quick-shell__empty-other";
      const heading = doc.createElement("div");
      heading.className = "persea-quick-shell__menu-section-heading";
      heading.textContent = `Other workspaces (${this.otherScopeShells.length})`;
      wrap.append(heading, otherList);
      this.emptyPanel.append(wrap);
    }
    this.emptyPanel.hidden = false;
  }

  private renderTabs(): void {
    const active = this.activeEntry();
    const isSplit = this.splitShown() && this.slotState !== undefined;
    const showRealm = this.showRealmInLabels();
    const reconcileChildren = (container: HTMLElement, desiredNodes: readonly HTMLDivElement[]): void => {
      const desiredSet = new Set<Node>(desiredNodes);
      for (const child of Array.from(container.children)) {
        if (!desiredSet.has(child)) child.remove();
      }
      for (let i = 0; i < desiredNodes.length; i += 1) {
        const node = desiredNodes[i]!;
        const cur = container.children[i];
        if (cur !== node) container.insertBefore(node, cur ?? null);
      }
    };

    const slotByEntryId = new Map<string, QuickShellSlotRecord>();
    if (isSplit && this.slotState) {
      for (const slot of this.slotState.slots.values()) {
        for (const id of slot.members) slotByEntryId.set(id, slot);
      }
    }

    let selectedHeaderItemEl: HTMLDivElement | undefined;
    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i]!;
      const num = i + 1;
      const isDrawerActive = Boolean(active && entry.id === active.id);
      const owningSlot = slotByEntryId.get(entry.id);
      const isSlotSelected = isSplit ? Boolean(owningSlot && owningSlot.activeId === entry.id) : isDrawerActive;

      entry.tabItemEl.dataset.state = entry.state;
      entry.tabItemEl.dataset.tabIndex = String(num);
      if (isDrawerActive) entry.tabItemEl.dataset.active = "true";
      else delete entry.tabItemEl.dataset.active;
      if (isSlotSelected) entry.tabItemEl.dataset.slotSelected = "true";
      else delete entry.tabItemEl.dataset.slotSelected;
      entry.tabItemEl.toggleAttribute("data-visible", isSplit && isSlotSelected);
      if (this.pendingScrapId === entry.id) entry.tabItemEl.dataset.scrapTarget = "true";
      else delete entry.tabItemEl.dataset.scrapTarget;

      entry.tabBtnEl.setAttribute("aria-selected", String(isSlotSelected));
      entry.tabBtnEl.tabIndex = isSlotSelected ? 0 : -1;
      entry.tabBtnEl.dataset.shellId = entry.id;

      if (entry.provisional) {
        entry.tabIndexEl.textContent = "\u25cc";
        entry.tabAgentEl.hidden = true;
        delete entry.tabAgentEl.dataset.agentTone;
        entry.tabLineageEl.hidden = true;
        entry.tabLabelEl.textContent = "Starting\u2026";
        entry.tabBtnEl.setAttribute("aria-label", `Starting quick shell in ${entry.targetRealm}`);
        entry.tabBtnEl.removeAttribute("aria-keyshortcuts");
        entry.tabBtnEl.title = `Starting quick shell in ${entry.targetRealm}`;
      } else if (entry.summary) {
        const statePrefix = entry.state === "unreachable" ? "!" : entry.state === "blocked" ? "\u26a0" : "";
        entry.tabIndexEl.textContent = statePrefix ? `${num}${statePrefix}` : String(num);
        const visibleAgent = isAgentOccupantEnabled(entry.summary.agent, this.agentPrefs) ? entry.summary.agent : undefined;
        if (visibleAgent) {
          const desc = agentProviderDescriptor(visibleAgent.kind);
          const stateInfo = presentAgentState(visibleAgent, Date.now());
          entry.tabAgentEl.hidden = false;
          entry.tabAgentEl.textContent = desc.monogram;
          entry.tabAgentEl.dataset.agentTone = stateInfo.tone;
          entry.tabAgentEl.title = `${desc.label} \u00b7 ${stateInfo.label}`;
          const hasLineage = Boolean(
            this.options.onOpenLineage
            && visibleAgent.handle
            && (visibleAgent.lineage?.parentHandle || visibleAgent.lineage?.parentLabel),
          );
          entry.tabLineageEl.hidden = !hasLineage;
          if (hasLineage) {
            const parentHint = visibleAgent.lineage?.parentLabel ? ` (from ${visibleAgent.lineage.parentLabel})` : "";
            entry.tabLineageEl.title = `View agent lineage${parentHint}`;
            entry.tabLineageEl.setAttribute("aria-label", `View lineage for ${desc.label}${parentHint}`);
          }
        } else {
          entry.tabAgentEl.hidden = true;
          delete entry.tabAgentEl.dataset.agentTone;
          entry.tabLineageEl.hidden = true;
        }
        const label = formatQuickShellTabLabel(entry.summary, showRealm, visibleAgent ?? null);
        entry.tabLabelEl.textContent = label;
        const stateNote = entry.state === "dormant"
          ? " (paused)"
          : entry.state === "connecting"
            ? " (connecting)"
            : entry.state === "unreachable"
              ? " (broker unreachable)"
              : entry.state === "blocked"
                ? " (unavailable)"
                : "";
        const shownNote = isSplit && isSlotSelected && !isDrawerActive ? " (also on screen)" : "";
        entry.tabBtnEl.setAttribute("aria-label", `Quick shell ${num}: ${label}${stateNote}${shownNote}`);
        entry.tabBtnEl.setAttribute("aria-keyshortcuts", "Delete Shift+ArrowLeft Shift+ArrowRight");
        const pathTitle = entry.summary.panePath
          ? `${entry.summary.realm} \u00b7 ${entry.summary.panePath}`
          : entry.summary.realm;
        entry.tabBtnEl.title = entry.state === "dormant"
          ? `${pathTitle} (click to attach)`
          : entry.state === "unreachable"
            ? `${pathTitle} (broker unreachable)`
            : entry.state === "blocked"
              ? `${pathTitle} (unavailable)`
              : pathTitle;
      }

      entry.tabLineageEl.tabIndex = (isSlotSelected && !entry.tabLineageEl.hidden && !entry.provisional && !this.busyAction) ? 0 : -1;
      entry.tabScrapEl.dataset.shellId = entry.id;
      entry.tabScrapEl.disabled = this.busyAction || entry.provisional;
      entry.tabScrapEl.tabIndex = (isSlotSelected && !entry.provisional && !this.busyAction) ? 0 : -1;
      entry.tabScrapEl.setAttribute("aria-label", `Scrap quick shell ${num}`);
      entry.tabScrapEl.title = `Scrap quick shell ${num} (destroys ephemeral tmux session)`;

      if (isDrawerActive) selectedHeaderItemEl = entry.tabItemEl;
    }

    const focusedTabBefore = this.win.document.activeElement instanceof HTMLElement
      && this.element.contains(this.win.document.activeElement)
      && this.win.document.activeElement.matches('button[role="tab"]')
      ? this.win.document.activeElement
      : undefined;

    if (isSplit && this.slotState) {
      // Mount each slot's tabs inside its persistent slot bar (header tablist stays empty).
      reconcileChildren(this.tablistEl, []);
      for (const slot of orderedSlots(this.slotState)) {
        const bar = this.slotBars.get(slot.id);
        if (!bar) continue;
        const memberNodes = slot.members
          .map((id) => this.entries.find((e) => e.id === id)?.tabItemEl)
          .filter((node): node is HTMLDivElement => node !== undefined);
        reconcileChildren(bar.tablistEl, memberNodes);
        const scrolledNewActive = bar.lastScrolledActiveId !== slot.activeId;
        if (scrolledNewActive) {
          bar.lastScrolledActiveId = slot.activeId;
          const activeTabEl = this.entries.find((e) => e.id === slot.activeId)?.tabItemEl;
          try { activeTabEl?.scrollIntoView({ block: "nearest", inline: "nearest" }); } catch { /* detached */ }
        }
        this.syncSlotBarOverflow(bar, slot);
        if (scrolledNewActive && bar.overflowSyncFrame === undefined) {
          bar.overflowSyncFrame = this.win.requestAnimationFrame(() => {
            bar.overflowSyncFrame = undefined;
            if (this.disposed || !this.splitShown()) return;
            const liveSlot = this.slotState?.slots.get(bar.slotId);
            if (liveSlot) this.scrollSlotActiveTabIntoView(bar, liveSlot);
          });
        }
      }
      this.lastScrolledActiveId = undefined;
    } else {
      reconcileChildren(this.tablistEl, this.entries.map((entry) => entry.tabItemEl));
      const activeKey = active?.id;
      if (selectedHeaderItemEl && activeKey !== this.lastScrolledActiveId && typeof selectedHeaderItemEl.scrollIntoView === "function") {
        this.lastScrolledActiveId = activeKey;
        try {
          selectedHeaderItemEl.scrollIntoView({ block: "nearest", inline: "nearest" });
        } catch { /* fallback if detached */ }
      } else if (!activeKey) {
        this.lastScrolledActiveId = undefined;
      }
    }

    if (
      focusedTabBefore
      && this.openState
      && focusedTabBefore.isConnected
      && this.win.document.activeElement !== focusedTabBefore
    ) {
      focusedTabBefore.focus({ preventScroll: true });
    }

    this.syncPreviewMarks();
    this.syncPendingConfirmationLabels();

    // The tabs under a drag can have changed.
    const drag = this.paneDrag;
    const dragged = drag?.active && drag.sorting ? this.entries.find((entry) => entry.id === drag.id) : undefined;
    if (drag && dragged) {
      if (this.splitShown()) {
        const slotId = drag.sortingSlotId ?? drag.strip?.slotId;
        const bar = slotId ? this.slotBars.get(slotId) : this.findStripUnderPoint(drag.at.x, drag.at.y);
        if (bar) {
          drag.sortingSlotId = bar.slotId;
          this.showSlotTabGap(drag, dragged, bar);
        } else {
          this.stopStripScroll(drag);
          this.hideAllTabGaps();
          drag.sorting = false;
          drag.sortingSlotId = undefined;
          drag.strip = undefined;
          this.sayDrop("");
        }
      } else if (!drag.strip?.slotId) {
        this.showHeaderTabGap(drag, dragged);
      } else {
        this.stopStripScroll(drag);
        this.hideAllTabGaps();
        drag.sorting = false;
        drag.sortingSlotId = undefined;
        drag.strip = undefined;
        this.sayDrop("");
      }
    }
  }

  /** Keeps open Scrap / Keep labels truthful whenever tab numbering or active shell changes. */
  private syncPendingConfirmationLabels(): void {
    if (this.keepForm.openFor) {
      const kept = this.entries.find((entry) => entry.id === this.keepForm.openFor);
      if (kept && (kept.id === this.activeId || this.promoting)) {
        this.keepForm.retitle(this.keepTitle(kept));
      } else if (!this.promoting) {
        this.closeKeepBar();
      }
    }
    if (this.pendingScrapId) {
      if (this.entries.some((entry) => entry.id === this.pendingScrapId)) {
        this.scrapConfirmMsg.textContent = this.scrapQuestion(this.pendingScrapId, this.pendingScrapCommand);
      } else {
        this.closeScrapConfirmBar();
      }
    }
  }

  private renderRealmMenu(): void {
    const doc = this.win.document;
    const validKeys = new Set<string>();
    const desiredNodes: HTMLElement[] = [];

    const enabledLaunchers = this.targets.length > 0 ? ephemeralLaunchProviders(this.agentPrefs) : [];
    if (enabledLaunchers.length > 0) {
      const ctx = this.resolveNewAgentMenuContext();
      const atCap = ctx.target ? this.isTargetAtCapacity(ctx.target.realm, ctx.target.server) : true;
      if (!this.realmMenuAgentHeading) {
        this.realmMenuAgentHeading = doc.createElement("div");
        this.realmMenuAgentHeading.className = "persea-quick-shell__menu-section-heading";
      }
      this.realmMenuAgentHeading.textContent = `New agent \u00b7 ${ctx.cwdHint}`;
      this.realmMenuAgentHeading.title = ctx.cwdTitle;
      const launchSig = `${this.busyAction}|${atCap}|${ctx.cwdHint}|${ctx.target?.realm ?? ""}|${enabledLaunchers.map((p) => `${p}:${effectiveAgentLaunchCommand(this.agentPrefs, p)}`).join(",")}`;
      if (!this.realmMenuAgentList || this.realmMenuAgentSig !== launchSig) {
        const list = doc.createElement("div");
        list.className = "persea-quick-shell__agent-launch-list";
        for (const provider of enabledLaunchers) {
          const desc = agentProviderDescriptor(provider);
          const cmdWord = effectiveAgentLaunchCommand(this.agentPrefs, provider);
          const btn = doc.createElement("button");
          btn.type = "button";
          btn.className = "persea-quick-shell__menu-item";
          btn.setAttribute("role", "menuitem");
          btn.dataset.launchProvider = provider;
          btn.disabled = this.busyAction || atCap;
          btn.title = atCap
            ? "Quick shell limit reached \u2014 scrap or keep a shell first"
            : `Start ${desc.label} (${cmdWord}) in a new quick shell (${ctx.cwdHint})`;
          const nameEl = doc.createElement("span");
          nameEl.className = "persea-quick-shell__menu-item-name";
          nameEl.textContent = `${desc.monogram} \u00b7 ${desc.label}`;
          const metaEl = doc.createElement("span");
          metaEl.className = "persea-quick-shell__menu-item-meta";
          metaEl.textContent = cmdWord;
          btn.append(nameEl, metaEl);
          btn.addEventListener("click", () => {
            this.closeRealmMenu(false);
            void this.launchEphemeralAgentFromCurrentContext(provider);
          });
          list.append(btn);
        }
        if (this.options.onOpenAgentSettings) {
          const configure = doc.createElement("button");
          configure.type = "button";
          configure.className = "persea-quick-shell__menu-item persea-quick-shell__menu-item--configure";
          configure.setAttribute("role", "menuitem");
          configure.title = "Choose the command for each agent";
          configure.textContent = "Configure\u2026";
          configure.addEventListener("click", () => {
            this.closeRealmMenu(false);
            this.options.onOpenAgentSettings?.();
          });
          list.append(configure);
        }
        this.realmMenuAgentList = list;
        this.realmMenuAgentSig = launchSig;
      }
      desiredNodes.push(this.realmMenuAgentHeading, this.realmMenuAgentList);
    } else {
      this.realmMenuAgentList = undefined;
      this.realmMenuAgentSig = "";
    }

    if (this.targets.length > 1) {
      if (desiredNodes.length > 0) {
        if (!this.realmMenuRealmDivider) {
          this.realmMenuRealmDivider = doc.createElement("div");
          this.realmMenuRealmDivider.className = "persea-quick-shell__menu-divider";
          this.realmMenuRealmDivider.setAttribute("role", "separator");
        }
        if (!this.realmMenuRealmHeading) {
          this.realmMenuRealmHeading = doc.createElement("div");
          this.realmMenuRealmHeading.className = "persea-quick-shell__menu-section-heading";
          this.realmMenuRealmHeading.textContent = "New shell in realm";
        }
        desiredNodes.push(this.realmMenuRealmDivider, this.realmMenuRealmHeading);
      }
      for (const target of this.targets) {
        const key = `${target.realm}\0${target.server}`;
        validKeys.add(key);
        let item = this.realmMenuItems.get(key);
        if (!item) {
          const btn = doc.createElement("button");
          btn.type = "button";
          btn.className = "persea-quick-shell__menu-item";
          btn.setAttribute("role", "menuitem");
          const nameEl = doc.createElement("span");
          nameEl.className = "persea-quick-shell__menu-item-name";
          const metaEl = doc.createElement("span");
          metaEl.className = "persea-quick-shell__menu-item-meta";
          btn.append(nameEl, metaEl);
          const record = { btn, nameEl, metaEl, target };
          btn.addEventListener("click", () => {
            this.closeRealmMenu(false);
            void this.launchNew(this.shouldAutoFocusTerminal(), record.target);
          });
          item = record;
          this.realmMenuItems.set(key, item);
        } else {
          item.target = target;
        }

        const count = this.targetCount(target.realm, target.server);
        const max = this.targetMax(target.realm, target.server);
        const atCap = max !== undefined && count >= max;
        const baseName = target.displayName !== target.realm ? `${target.displayName} (${target.realm})` : target.realm;
        item.nameEl.textContent = baseName;
        item.metaEl.textContent = max !== undefined ? `${count}/${max}` : `${count}`;
        item.btn.disabled = this.busyAction || atCap;
        item.btn.title = atCap
          ? `Quick shell limit reached (${count}/${max}) \u2014 scrap or keep a shell first`
          : "";
        desiredNodes.push(item.btn);
      }
    }

    for (const [key, item] of this.realmMenuItems) {
      if (!validKeys.has(key)) {
        item.btn.remove();
        this.realmMenuItems.delete(key);
      }
    }

    const hasOther = this.otherScopeShells.length > 0;
    this.realmMenuEl.setAttribute("role", hasOther ? "group" : "menu");
    if (hasOther) {
      if (desiredNodes.length > 0) {
        if (!this.realmMenuOtherDivider) {
          this.realmMenuOtherDivider = doc.createElement("div");
          this.realmMenuOtherDivider.className = "persea-quick-shell__menu-divider";
          this.realmMenuOtherDivider.setAttribute("role", "separator");
        }
        desiredNodes.push(this.realmMenuOtherDivider);
      }
      if (!this.realmMenuOtherHeading) {
        this.realmMenuOtherHeading = doc.createElement("div");
        this.realmMenuOtherHeading.className = "persea-quick-shell__menu-section-heading";
      }
      this.realmMenuOtherHeading.textContent = `Other workspaces (${this.otherScopeShells.length})`;
      const nextSig = `${this.workspaceScope ?? ""}|${this.busyAction}|${this.otherScopeShells.map((s) => `${s.draftScope}:${s.workspaceScope ?? ""}:${s.panePath ?? ""}:${s.paneCommand ?? ""}:${s.busy}`).join(";")}`;
      if (!this.realmMenuOtherList || this.realmMenuOtherSig !== nextSig) {
        this.realmMenuOtherList = this.buildOtherScopeListElement();
        this.realmMenuOtherSig = nextSig;
      }
      desiredNodes.push(this.realmMenuOtherHeading);
      if (this.realmMenuOtherList) desiredNodes.push(this.realmMenuOtherList);
    } else {
      this.realmMenuOtherList = undefined;
      this.realmMenuOtherSig = "";
    }

    const desiredSet = new Set<Node>(desiredNodes);
    for (const child of Array.from(this.realmMenuEl.children)) {
      if (!desiredSet.has(child)) child.remove();
    }
    for (let i = 0; i < desiredNodes.length; i++) {
      const node = desiredNodes[i]!;
      const cur = this.realmMenuEl.children[i];
      if (cur !== node) {
        this.realmMenuEl.insertBefore(node, cur ?? null);
      }
    }
  }

  private toggleRealmMenu(): void {
    if (this.realmMenuOpen) {
      this.closeRealmMenu(true);
      return;
    }
    this.closeLayoutMenu(false);
    this.renderRealmMenu();
    this.openPopover(this.newMenuBtn, this.realmMenuEl);
    this.realmMenuOpen = true;
    this.newMenuBtn.setAttribute("aria-expanded", "true");
    const first = this.realmMenuEl.querySelector<HTMLButtonElement>('button[role="menuitem"]:not(:disabled), button.persea-quick-shell__other-btn:not(:disabled)');
    first?.focus({ preventScroll: true });
  }

  private closeRealmMenu(restoreFocus: boolean): void {
    if (!this.realmMenuOpen) return;
    this.closePopoverEl(this.realmMenuEl);
    this.realmMenuOpen = false;
    this.newMenuBtn.setAttribute("aria-expanded", "false");
    if (restoreFocus) this.newMenuBtn.focus({ preventScroll: true });
  }

  private toggleLayoutMenu(): void {
    if (this.layoutMenuOpen) {
      this.closeLayoutMenu(true);
      return;
    }
    this.closeRealmMenu(false);
    this.openPopover(this.layoutBtn, this.layoutMenuEl);
    this.layoutMenuOpen = true;
    this.layoutBtn.setAttribute("aria-expanded", "true");
    const activeDock = this.layoutMenuEl.querySelector<HTMLButtonElement>('.persea-quick-shell__btn--dock[aria-pressed="true"]');
    activeDock?.focus({ preventScroll: true });
  }

  private closeLayoutMenu(restoreFocus: boolean): void {
    if (!this.layoutMenuOpen) return;
    this.closePopoverEl(this.layoutMenuEl);
    this.layoutMenuOpen = false;
    this.layoutBtn.setAttribute("aria-expanded", "false");
    if (restoreFocus) this.layoutBtn.focus({ preventScroll: true });
  }

  private closePopovers(): void {
    this.closeRealmMenu(false);
    this.closeLayoutMenu(false);
    this.closePaneMenu(false);
  }

  private openPopover(trigger: HTMLElement, popover: HTMLElement): void {
    if (this.nativePopover) {
      try {
        if (!popover.matches(":popover-open")) {
          (popover as HTMLElement & { showPopover(): void }).showPopover();
        }
      } catch {
        popover.hidden = false;
      }
    } else {
      popover.hidden = false;
    }
    this.positionPopover(trigger, popover);
  }

  private closePopoverEl(popover: HTMLElement): void {
    if (this.nativePopover) {
      try {
        if (popover.matches(":popover-open")) {
          (popover as HTMLElement & { hidePopover(): void }).hidePopover();
        }
      } catch { /* ignore */ }
    } else {
      popover.hidden = true;
    }
  }

  private positionPopover(trigger: HTMLElement, popover: HTMLElement): void {
    const tr = trigger.getBoundingClientRect();
    const pr = popover.getBoundingClientRect();
    const vw = this.win.innerWidth || 375;
    const vh = this.win.innerHeight || 667;
    const margin = 6;
    const belowSpace = vh - tr.bottom - margin;
    const aboveSpace = tr.top - margin;
    const top = (pr.height <= belowSpace || belowSpace >= aboveSpace)
      ? Math.min(vh - pr.height - margin, tr.bottom + 4)
      : Math.max(margin, tr.top - pr.height - 4);
    const preferredLeft = popover === this.paneMenuEl ? tr.left : tr.right - pr.width;
    const left = Math.max(margin, Math.min(preferredLeft, vw - pr.width - margin));
    popover.style.top = `${Math.round(Math.max(margin, top))}px`;
    popover.style.left = `${Math.round(left)}px`;
  }

  private focusTerminal(): void {
    const active = this.activeEntry();
    if (!this.openState || !active?.instance || active.instance.controller.composerKeepsFocus()) return;
    const textarea = active.paneHost.querySelector<HTMLElement>(".xterm-helper-textarea");
    if (textarea) { textarea.focus({ preventScroll: true }); return; }
    const host = active.paneHost.querySelector<HTMLElement>(".persea-unified-xterm");
    if (host) { host.focus({ preventScroll: true }); }
  }

  private isCoarsePointer(): boolean {
    return this.win.matchMedia?.("(pointer: coarse)").matches === true;
  }

  private hasActiveTextEntryFocus(): boolean {
    const active = this.win.document.activeElement;
    if (!(active instanceof HTMLElement)) return false;
    return active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement || active.isContentEditable;
  }

  private shouldAutoFocusTerminal(): boolean {
    return !this.isCoarsePointer() || this.hasActiveTextEntryFocus();
  }

  private installCloseWatcher(): void {
    this.teardownCloseWatcher();
    const ctor = (this.win as unknown as { CloseWatcher?: CloseWatcherConstructor }).CloseWatcher;
    if (typeof ctor !== "function") return;
    try {
      const watcher = new ctor();
      const onClose = () => {
        if (this.disposed || !this.openState) return;
        this.closeOrMinimize();
      };
      watcher.addEventListener("close", onClose);
      this.closeWatcher = watcher;
      this.closeWatcherHandler = onClose;
    } catch { /* browsers without user activation or partial CloseWatcher support ignore cleanly */ }
  }

  private teardownCloseWatcher(): void {
    if (!this.closeWatcher) return;
    const watcher = this.closeWatcher;
    const handler = this.closeWatcherHandler;
    this.closeWatcher = undefined;
    this.closeWatcherHandler = undefined;
    try {
      if (handler) watcher.removeEventListener("close", handler);
      watcher.destroy();
    } catch { /* ignore */ }
  }

  private syncPaneToolsSlotGeometry(): void {
    if (!this.openState) return;
    const slotRect = this.paneToolsSlot.getBoundingClientRect();
    const surfaceRect = this.surface.getBoundingClientRect();
    const hostRect = this.terminalHost.getBoundingClientRect();
    if (surfaceRect.width > 0) {
      this.surface.style.setProperty("--qs-surface-w", `${Math.round(surfaceRect.width)}px`);
    } else {
      this.surface.style.removeProperty("--qs-surface-w");
    }
    if (hostRect.height > 0) {
      this.surface.style.setProperty("--qs-body-h", `${Math.round(hostRect.height - 10)}px`);
      this.surface.style.setProperty("--qs-pane-h", `${Math.floor(hostRect.height)}px`);
    } else {
      this.surface.style.removeProperty("--qs-body-h");
      this.surface.style.removeProperty("--qs-pane-h");
    }
    if (slotRect.width > 0 && surfaceRect.width > 0 && hostRect.top >= surfaceRect.top) {
      const rightPx = Math.max(0, Math.round(surfaceRect.right - slotRect.right));
      const widthPx = Math.round(slotRect.width);
      const topPx = Math.round(slotRect.top - hostRect.top);
      const heightPx = Math.max(28, Math.round(slotRect.height));
      this.surface.style.setProperty("--qs-slot-right", `${rightPx}px`);
      this.surface.style.setProperty("--qs-slot-width", `${widthPx}px`);
      this.surface.style.setProperty("--qs-slot-top", `${topPx}px`);
      this.surface.style.setProperty("--qs-slot-height", `${heightPx}px`);
    } else {
      this.surface.style.removeProperty("--qs-slot-right");
      this.surface.style.removeProperty("--qs-slot-width");
      this.surface.style.removeProperty("--qs-slot-top");
      this.surface.style.removeProperty("--qs-slot-height");
    }
  }

  private updateShortState(): void {
    if (!this.openState) return;
    const h = this.surface.getBoundingClientRect().height;
    if (!(h > 0)) return;
    let changed = false;
    if (!this.shortState && h < SHORT_ENTER_PX) {
      this.shortState = true;
      this.element.dataset.short = "true";
      changed = true;
    } else if (this.shortState && h > SHORT_LEAVE_PX) {
      this.shortState = false;
      delete this.element.dataset.short;
      changed = true;
    }
    if (changed) {
      this.syncPaneToolsSlotGeometry();
    }
  }

  private showSurface(takesFocus = true): void {
    const wasOpen = this.openState;
    this.applyViewportInsets();
    this.openState = true;
    this.element.dataset.open = "true";
    this.syncPreviewMarks();
    if (this.nativePopover) {
      try {
        if (!this.element.matches(":popover-open")) {
          (this.element as HTMLElement & { showPopover(): void }).showPopover();
        }
      } catch {
        this.element.hidden = false;
      }
    } else {
      this.element.hidden = false;
    }
    this.updateShortState();
    this.updateSplitFit();
    this.syncPaneToolsSlotGeometry();
    this.syncSurfaceResizeObserver(true);
    if (!wasOpen) {
      if (this.phoneFullScreen) coordinatorFor(this.win.document).cancel();
      this.installCloseWatcher();
      this.options.onPresentationChange?.(true, takesFocus);
    }
  }

  private hideSurface(): void {
    const wasOpen = this.openState;
    this.openState = false;
    this.syncPreviewMarks();
    this.syncSurfaceResizeObserver(false);
    this.pendingInitialFocus = false;
    this.endPaneDrag();
    this.endSeamDrag();
    this.teardownCloseWatcher();
    delete this.element.dataset.open;
    if (this.nativePopover) {
      try {
        if (this.element.matches(":popover-open")) {
          (this.element as HTMLElement & { hidePopover(): void }).hidePopover();
        }
      } catch { /* ignore */ }
    } else {
      this.element.hidden = true;
    }
    if (wasOpen) {
      this.options.onPresentationChange?.(false);
    }
  }

  setDock(dock: QuickShellDock, opts?: Readonly<{ persist?: boolean }>): void {
    const persist = opts?.persist !== false;
    const changed = dock !== this.activeDock;
    this.activeDock = dock;
    if (persist) {
      this.prefs = Object.freeze({ ...this.prefs, dock });
      this.savePrefs();
    }
    this.applyGeometry();
    if (changed || persist) {
      this.options.onDockChange?.(dock, persist);
    }
  }

  private setSizePct(rawPct: number, persist: boolean): void {
    const clamped = clampQuickShellSize(this.activeDock, rawPct);
    this.prefs = Object.freeze(
      isVerticalEdgeDock(this.activeDock)
        ? { ...this.prefs, bottomPct: clamped }
        : { ...this.prefs, rightPct: clamped },
    );
    this.applyGeometry();
    if (persist) this.savePrefs();
  }

  private applyViewportInsets(): void {
    const anchor = this.options.topAnchor?.();
    const topPx = anchor ? Math.max(0, Math.round(anchor.getBoundingClientRect().bottom)) : 0;
    this.element.style.setProperty("--persea-qs-top", `${topPx}px`);
    const vv = this.win.visualViewport;
    if (vv && vv.height > 0 && this.win.innerHeight > 0) {
      const vvTop = Math.max(0, Math.round(vv.offsetTop));
      const bottomInset = Math.max(0, Math.round(this.win.innerHeight - (vv.offsetTop + vv.height)));
      const maxH = Math.max(180, Math.round((vv.height - (this.activeDock === "top" ? topPx : 0)) * 0.85));
      this.element.style.setProperty("--persea-qs-vv-top", `${vvTop}px`);
      this.element.style.setProperty("--persea-qs-bottom-inset", `${bottomInset}px`);
      this.element.style.setProperty("--persea-qs-max-h", `${maxH}px`);
    } else {
      this.element.style.removeProperty("--persea-qs-vv-top");
      this.element.style.removeProperty("--persea-qs-bottom-inset");
      this.element.style.removeProperty("--persea-qs-max-h");
    }
  }

  private applyGeometry(): void {
    this.applyViewportInsets();
    const dock = this.activeDock;
    const vertical = isVerticalEdgeDock(dock);
    const pct = vertical ? this.prefs.bottomPct : this.prefs.rightPct;
    const unit = vertical ? "dvh" : "vw";
    this.element.dataset.dock = dock;
    this.element.style.setProperty("--persea-qs-size", `${pct}${unit}`);
    this.resizeHandle.setAttribute("aria-orientation", vertical ? "horizontal" : "vertical");
    this.resizeHandle.setAttribute("aria-valuemin", String(vertical ? QUICK_SHELL_MIN_BOTTOM_PCT : QUICK_SHELL_MIN_RIGHT_PCT));
    this.resizeHandle.setAttribute("aria-valuemax", String(vertical ? QUICK_SHELL_MAX_BOTTOM_PCT : QUICK_SHELL_MAX_RIGHT_PCT));
    this.resizeHandle.setAttribute("aria-valuenow", String(pct));
    for (const [candidate, btns] of this.dockBtns) {
      for (const btn of btns) {
        btn.setAttribute("aria-pressed", String(candidate === dock));
      }
    }
    for (const [preset, btns] of this.presetBtns) {
      for (const btn of btns) {
        btn.setAttribute("aria-pressed", String(Math.abs(pct - preset) <= 2));
      }
    }
    this.layoutBtn.replaceChildren(createDockIcon(this.win.document, dock));
    this.syncSplitButton();
    this.updateShortState();
    this.updateSplitFit();
    this.syncPaneToolsSlotGeometry();
  }

  private syncControls(): void {
    const active = this.activeEntry();
    const hasShell = Boolean(active && !active.provisional && active.summary);
    const hasAnyEntries = this.entries.length > 0;
    const defaultTarget = this.pickLaunchTarget();
    const defaultAtCap = defaultTarget ? this.isTargetAtCapacity(defaultTarget.realm, defaultTarget.server) : false;

    const ttl = this.effectiveDetachedTtlSeconds();
    this.markEl.title = ttl
      ? `Scratchpad quick shell \u2014 hidden from Dashboard; auto-cleaned ~${formatDetachedTtl(ttl)} after all tabs detach unless scrapped (\u00d7), exited, or kept.`
      : "Scratchpad quick shell \u2014 hidden from Dashboard; stays running until scrapped (\u00d7), exited, or kept.";

    this.keepBtn.disabled = !hasShell || this.busyAction;
    if (active && !active.provisional && active.summary) {
      const idx = this.entryNumber(active.id);
      const label = formatQuickShellTabLabel(active.summary, this.showRealmInLabels(), this.visibleAgentFor(active.summary));
      const keepTitle = `Keep ${idx} \u00b7 ${label} as a permanent tmux session`;
      this.keepBtn.setAttribute("aria-label", keepTitle);
      this.keepBtn.title = keepTitle;
    } else {
      this.keepBtn.setAttribute("aria-label", "Keep quick shell as permanent session");
      this.keepBtn.title = "Promote active quick shell to a permanent tmux session";
    }
    this.keepBtn.setAttribute("aria-controls", this.keepForm.element.id);

    this.syncSplitButton();

    this.newBtn.disabled = this.busyAction || this.targets.length === 0 || defaultAtCap;
    if (defaultTarget) {
      const count = this.targetCount(defaultTarget.realm, defaultTarget.server);
      const max = this.targetMax(defaultTarget.realm, defaultTarget.server);
      if (defaultAtCap && max !== undefined) {
        const otherOnTarget = this.otherScopeShells.filter((s) => s.realm === defaultTarget.realm && s.server === defaultTarget.server).length;
        const capMsg = otherOnTarget > 0
          ? `Quick shell limit reached in ${defaultTarget.realm} (${count}/${max}, ${otherOnTarget} in other workspaces) \u2014 open \u25be to move or scrap one`
          : `Quick shell limit reached in ${defaultTarget.realm} (${count}/${max}) \u2014 scrap or keep a shell first`;
        this.newBtn.setAttribute("aria-label", capMsg);
        this.newBtn.title = capMsg;
      } else {
        const label = this.targets.length > 1
          ? `New quick shell in ${defaultTarget.realm}`
          : "New quick shell";
        this.newBtn.setAttribute("aria-label", label);
        this.newBtn.title = max !== undefined ? `${label} (${count}/${max})` : label;
      }
    } else {
      this.newBtn.setAttribute("aria-label", "New quick shell");
      this.newBtn.title = "Open a new quick shell";
    }

    // Show the ▾ disclosure whenever agent launchers, multiple realms, or other-workspace shells exist.
    const hasOther = this.otherScopeShells.length > 0;
    const hasAgentLaunchers = this.targets.length > 0 && ephemeralLaunchProviders(this.agentPrefs).length > 0;
    const hideRealmMenu = !hasAgentLaunchers && this.targets.length <= 1 && !hasOther;
    if (this.newMenuBtn.hidden !== hideRealmMenu) {
      this.newMenuBtn.hidden = hideRealmMenu;
    }
    const menuLabel = hasAgentLaunchers
      ? (hasOther
        ? `New quick agent, realm, or ${this.otherScopeShells.length} shells in other workspaces`
        : this.targets.length > 1
          ? "New quick agent or choose realm"
          : "New quick agent")
      : this.targets.length > 1 && hasOther
        ? `Choose realm or view ${this.otherScopeShells.length} quick shells in other workspaces`
        : hasOther
          ? `Quick shells in other workspaces (${this.otherScopeShells.length})`
          : "Choose realm for new quick shell";
    this.newMenuBtn.setAttribute("aria-label", menuLabel);
    this.newMenuBtn.title = menuLabel;
    this.realmMenuEl.setAttribute("aria-label", menuLabel);
    this.newMenuBtn.disabled = this.busyAction;

    this.minimizeBtn.disabled = false;
    this.minimizeBtn.setAttribute("aria-label", hasAnyEntries ? "Minimize quick shell" : "Close quick shell drawer");
    this.minimizeBtn.title = hasAnyEntries
      ? "Minimize quick shell (keeps shells running)"
      : "Close quick shell drawer";

    const splitSlots = this.splitShown() && this.slotState ? orderedSlots(this.slotState) : undefined;
    for (const entry of this.entries) {
      const isActive = Boolean(active && entry.id === active.id);
      const isSlotSelected = splitSlots
        ? splitSlots.some((slot) => slot.activeId === entry.id)
        : isActive;
      entry.tabLineageEl.tabIndex = (isSlotSelected && !entry.tabLineageEl.hidden && !entry.provisional && !this.busyAction) ? 0 : -1;
      entry.tabScrapEl.disabled = this.busyAction || entry.provisional;
      entry.tabScrapEl.tabIndex = (isSlotSelected && !entry.provisional && !this.busyAction) ? 0 : -1;
    }
    this.syncPaneToolsSlotGeometry();
  }

  private syncSplitButton(): void {
    const shown = this.splitShown();
    const count = this.slotState ? paneKeys(this.slotState.tree).length : 2;
    const all = count === 2 ? "both" : `all ${count}`;
    const direction = this.slotState?.tree.kind === "split" ? this.slotState.tree.direction : this.dockDirection();
    const waiting = Boolean(this.slotState && this.solo);
    const active = this.activeEntry();
    const canPair = Boolean(active && !active.provisional && active.summary) && this.liveEntryCount() >= 2;
    const face = `${direction}${waiting ? count : ""}`;
    if (this.splitBtn.dataset.face !== face) {
      this.splitBtn.dataset.face = face;
      const icon = direction === "row" ? splitRightIcon : splitBelowIcon;
      this.splitBtn.replaceChildren(icon("persea-tool__icon", this.win.document), ...(waiting ? [`1/${count}`] : []));
    }
    this.splitBtn.toggleAttribute("data-solo", waiting);
    this.splitBtn.setAttribute("aria-pressed", String(shown));
    this.splitBtn.setAttribute("aria-label", waiting ? `Split view: show ${all} quick shells again` : `Split view: ${COUNT_WORDS[count]} quick shells`);
    this.splitBtn.disabled = this.fit === "single" || (!this.slotState && !canPair);
    this.splitBtn.title = shown
      ? `Show one quick shell (${all} keep running)`
      : !this.slotState && this.liveEntryCount() < 2
        ? "Split view needs two quick shells"
        : this.fit === "single"
          ? `Not enough room for ${COUNT_WORDS[count]} quick shells \u2014 make the drawer ${count > 2 ? "larger" : direction === "column" ? "taller" : "wider"}`
          : waiting ? `Show ${all} quick shells again` : `Show ${COUNT_WORDS[count]} quick shells`;
  }

  private emitState(): void {
    const count = this.liveEntryCount();
    const detachedTtlSeconds = this.effectiveDetachedTtlSeconds();
    this.options.onStateChange?.(Object.freeze({
      open: this.openState,
      live: count > 0,
      liveCount: count,
      minimized: !this.openState && count > 0,
      busyAction: this.busyAction,
      ...(detachedTtlSeconds !== undefined ? { detachedTtlSeconds } : {}),
    }));
  }

  private readPrefs(): QuickShellPrefs {
    return parseQuickShellPrefs(safeLocalStorage(this.win)?.getItem(QUICK_SHELL_PREFS_KEY));
  }

  private savePrefs(): void {
    try {
      // Merge layout edits into the latest stored preferences so Dashboard
      // Settings updates (birthSize / customColumns) are never clobbered.
      const latest = this.readPrefs();
      const merged = withQuickShellSplit({
        ...latest,
        dock: this.prefs.dock,
        bottomPct: this.prefs.bottomPct,
        rightPct: this.prefs.rightPct,
      }, this.prefs.splitPct);
      this.prefs = merged;
      safeLocalStorage(this.win)?.setItem(QUICK_SHELL_PREFS_KEY, JSON.stringify(merged));
    } catch { /* degraded storage keeps in-memory prefs */ }
  }
}
