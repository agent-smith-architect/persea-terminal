// Workspace layout renderer — presentation only.
//
// Renders a split tree as nested flex containers with draggable dividers
// (pointer math) and +/- nudge buttons, one cell per leaf. A
// cell exposes a mount point for the unified page and a state slot that
// renders every per-pane state as visible text: the workspace never shows
// a blank cell or a dead-looking control.
//
// Layout is presentation-only; no geometry path exists in this code. Dividers
// change CSS weight classes and nothing else. A cell resize reaches the
// mounted page's own ResizeObserver, which refits the font. This module
// imports no transport, no attachment page, and
// no protocol frame type. Styles are class-based (workspace.css): no element
// ever carries a style attribute, so the shell renders under the base nonce'd
// CSP.
import "./workspace.css";
import type { PaneAgentBadge } from "./agent_catalog";
import { createFailureMessage, unifiedBlockedMessage, type UnifiedSessionProjection } from "./dashboard";
import type { SessionPreview } from "./terminal_preview";
import type { UnifiedThemeID } from "./unified_themes";
import { SleepStyleSheet } from "./sleep_stylesheet";
import { DEFAULT_TERMINAL_FONT, terminalFontStack, type TerminalFontChoice } from "./terminal_typography";
import { DEFAULT_TERMINAL_POSITION, type TerminalPosition } from "./terminal_position";
import type { ResolvedTerminalFont } from "./terminal_font_preferences";
import { resolveFittedPaneTypography } from "./terminal_fit";
import { PANE_DRAG_THRESHOLD_PX, dockZoneAt, legalDockZoneAt } from "./dock_zones";
import {
  palette256ToHex,
  quantizeRgbTo256Hex,
  rgbToHex,
  sleepFrameFromPreview,
  type SleepColor,
  type SleepRun,
  type SleepSnapshotFrame,
} from "./sleep_snapshot";
import { UNIFIED_TAKEOVER_REASONS, boundedUnifiedReason, classifyUnifiedClose, unifiedCloseNotice, type UnifiedCloseClass, type UnifiedInventoryDetail } from "./unified_close_policy";
import type { TakeoverUIState } from "./unified_terminal_options";
import {
  DIVIDER_NUDGE_STEP, canMoveLeaf, dragDivider, leafEntries, legalDockZones, normalizeWeights, nudgeDivider, pathLabel, sameSession, splitChildSignatures, validateWorkspaceTree, workspaceRefusalMessage,
  type DockZone, type NodePath, type OnMissing, type SessionSelector, type SplitDirection, type WorkspaceLeaf, type WorkspaceNode, type WorkspaceRefusal, type WorkspaceSplit,
} from "./workspace_model";

// --- Per-pane state. Resolution states are workspace-owned;
// projection states are the shared UnifiedSessionProjection states (imported,
// never re-declared); attachment states are classified through the shared
// close policy. Rendering is exhaustive by construction (`never` checks), so a
// new state or a new emitted close class fails to compile rather than falling
// through to a default.

export type ProjectionPaneState = Exclude<UnifiedSessionProjection["state"], "open">;

export type PaneState =
  | Readonly<{ kind: "resolving" }>
  | Readonly<{ kind: "connecting"; detail?: UnifiedInventoryDetail }>
  | Readonly<{ kind: "catching_up"; columns: number; rows: number; detail?: UnifiedInventoryDetail }>
  | Readonly<{ kind: "live"; columns: number; rows: number; mode?: "control" | "observe"; detail?: UnifiedInventoryDetail }>
  | Readonly<{ kind: "missing"; onMissing: OnMissing }>
  | Readonly<{ kind: "ambiguous" }>
  | Readonly<{ kind: "create_failed"; code: string; status: number }>
  | Readonly<{ kind: "duplicate_refused" }>
  | Readonly<{ kind: "realm_unavailable" }>
  | Readonly<{ kind: "projection"; state: ProjectionPaneState }>
  // Explicit opt-in gate when a workspace opened without adoption authority
  // (same-tab reload or Dashboard click) encounters an adoptable session.
  | Readonly<{ kind: "adopt_required" }>
  | Readonly<{ kind: "reconnecting"; reason: string }>
  | Readonly<{ kind: "reattaching"; reason: string }>
  | Readonly<{ kind: "takeover_pending"; reason: string }>
  | Readonly<{ kind: "displaced"; reason: string }>
  | Readonly<{ kind: "failed"; reason: string }>
  | Readonly<{ kind: "rate_limited" }>
  | Readonly<{ kind: "closed" }>
  // The phone-class honest state: the session exists and could be
  // attached, but this posture opens no pane — so the card says that, never a
  // transport state that does not exist.
  | Readonly<{ kind: "not_opened" }>
  // Explicit operator-chosen sleep: zero WebSocket and zero control lease,
  // rendering a bounded frozen snapshot until explicitly woken.
  | Readonly<{ kind: "sleeping"; frame?: SleepSnapshotFrame; preview?: SessionPreview; loading?: boolean; waking?: boolean; error?: string }>;

export type PaneStateKind = PaneState["kind"];
export const PANE_STATE_KINDS: readonly PaneStateKind[] = Object.freeze([
  "resolving", "connecting", "live", "missing", "ambiguous", "create_failed", "duplicate_refused", "realm_unavailable",
  "projection", "reconnecting", "reattaching", "takeover_pending", "displaced", "failed", "rate_limited", "closed", "not_opened", "adopt_required",
  "catching_up", "sleeping",
]);
// Derived from a record the compiler checks against the shared projection
// type: a projection state added in dashboard.ts without an entry here fails
// to compile, so the browser gate's FW-blank sample can never silently omit
// one.
const PROJECTION_PANE_STATE_SET = {
  adoptable: true, recovering: true, blocked_alt_screen: true, blocked_multi_pane: true, blocked_multi_window: true, blocked_foreign_server: true, slots_exhausted: true, unavailable: true,
} satisfies Record<ProjectionPaneState, true>;
export const PROJECTION_PANE_STATES: readonly ProjectionPaneState[] = Object.freeze(Object.keys(PROJECTION_PANE_STATE_SET) as ProjectionPaneState[]);

export type PaneAffordance = "adopt" | "create" | "skip" | "retry" | "take_control" | "dashboard" | "wake" | "refresh_preview";
export type PaneTone = "neutral" | "waiting" | "live" | "blocked" | "failed";
export type PaneStateCopy = Readonly<{ tone: PaneTone; badge: string; headline: string; detail: string; code?: string; affordances: readonly PaneAffordance[] }>;

function copy(tone: PaneTone, badge: string, headline: string, detail: string, affordances: readonly PaneAffordance[] = [], code?: string): PaneStateCopy {
  return Object.freeze({ tone, badge, headline, detail, affordances: Object.freeze([...affordances]), ...(code !== undefined ? { code } : {}) });
}

// The projection an inventory row carries maps onto a pane state: an open
// session is about to attach; every other projection renders as itself.
export function paneStateFromProjection(projection: UnifiedSessionProjection): PaneState {
  if (projection.state === "open") return Object.freeze({ kind: "connecting", ...(projection.detail ? { detail: projection.detail } : {}) });
  return Object.freeze({ kind: "projection", state: projection.state });
}

// A transport close reason maps onto a pane state through the ONE shared
// close policy: reattach → reattaching, transient (including the reconnectable
// subscriber_lagged / generation_rotated once the policy carries them) →
// reconnecting, internal → closed, terminal → a takeover state when the reason
// is claimable, otherwise failed-with-reason. No workspace-private enum.
export function paneStateFromClose(reason: string): PaneState {
  const bounded = boundedUnifiedReason(reason);
  const cls: UnifiedCloseClass = classifyUnifiedClose(bounded);
  switch (cls) {
    case "reattach": return Object.freeze({ kind: "reattaching", reason: bounded });
    case "transient": return Object.freeze({ kind: "reconnecting", reason: bounded });
    case "internal": return Object.freeze({ kind: "closed" });
    case "terminal":
      if (UNIFIED_TAKEOVER_REASONS.has(bounded)) {
        return bounded === "lease_held"
          ? Object.freeze({ kind: "takeover_pending", reason: bounded })
          : Object.freeze({ kind: "displaced", reason: bounded });
      }
      return Object.freeze({ kind: "failed", reason: bounded });
    default: {
      const exhaustive: never = cls;
      throw new Error(`unclassified close class ${String(exhaustive)}`);
    }
  }
}

function missingAffordances(onMissing: OnMissing): readonly PaneAffordance[] {
  switch (onMissing) {
    case "offer": return ["create", "skip"];
    case "create": return ["retry", "skip"];
    case "skip": return ["create"];
    default: {
      const exhaustive: never = onMissing;
      throw new Error(`unknown on_missing ${String(exhaustive)}`);
    }
  }
}

// Every inventory detail must have reviewed words before it can reach a pane.
// Switching here rather than testing one string means a new member of
// UNIFIED_INVENTORY_DETAILS breaks the build instead of quietly rendering the
// geometry copy — on a live pane that would be a permanent "80×24 / Attached
// at 80×24." strip over a running terminal.
function detailCopy(detail: UnifiedInventoryDetail, headline: string): PaneStateCopy {
  switch (detail) {
    case "rotation_deferred_alt_screen":
      return copy("waiting", "rotation deferred", headline, "A full-screen app is active; this session remains open while journal rotation waits.");
    default: {
      const exhaustive: never = detail;
      throw new Error(`unreviewed inventory detail ${String(exhaustive)}`);
    }
  }
}

export function paneStateCopy(state: PaneState): PaneStateCopy {
  switch (state.kind) {
    case "resolving": return copy("waiting", "resolving", "Finding this session", "Looking the session up in the current inventory.");
    case "connecting": return state.detail === undefined
      ? copy("waiting", "connecting", "Connecting", "Opening this session's attachment.")
      : detailCopy(state.detail, "Connecting");
    case "catching_up": return state.detail === undefined
      ? copy("waiting", "catching up", "Catching up", "Replaying recent output before typing is enabled.")
      : detailCopy(state.detail, "Catching up");
    case "live": {
      const readiness = state.mode === "observe" ? "Watching" : "Control";
      return state.detail === undefined
        ? copy("live", `${state.columns}×${state.rows}`, readiness, `${readiness} at ${state.columns}×${state.rows}.`)
        : detailCopy(state.detail, readiness);
    }
    case "missing": {
      const detail = state.onMissing === "create"
        ? "No session has this name. The workspace is set to create it; creation did not complete yet."
        : state.onMissing === "skip"
          ? "No session has this name. The workspace is set to skip it."
          : "No session has this name. Create it now, or skip this pane.";
      return copy("blocked", "missing", "This session does not exist", detail, missingAffordances(state.onMissing));
    }
    case "ambiguous": return copy("blocked", "ambiguous", "More than one session matches", "Several sessions carry this name. Pick the one you want from the dashboard; this pane will not guess.", ["dashboard"]);
    case "create_failed": return copy("failed", "create failed", "The session could not be created", createFailureMessage(state.code, state.status), ["retry", "skip"], boundedUnifiedReason(state.code));
    case "duplicate_refused": return copy("blocked", "duplicate", "Already open in this workspace", "A workspace opens each session once. Remove this pane or point it at another session.", ["dashboard"]);
    case "realm_unavailable": return copy("failed", "realm unavailable", "This realm is unreachable", "The realm that hosts this session did not answer. Retry when it is back.", ["retry"]);
    case "projection": {
      if (state.state === "adoptable") {
        return copy("waiting", "adopting", "Adopting", "This session is being adopted into the unified terminal.");
      }
      if (state.state === "recovering") {
        return copy("waiting", "recovering", "Recovering", unifiedBlockedMessage("recovering"), ["retry"], "recovering");
      }
      const detail = unifiedBlockedMessage(state.state);
      return copy("blocked", state.state.replace(/_/g, " "), "Cannot open here", detail, ["retry", "dashboard"], state.state);
    }
    case "adopt_required":
      return copy("blocked", "not enabled", "Browser access not enabled", "Enable browser access to open this session in this pane.", ["adopt", "dashboard"]);
    case "reconnecting": return copy("waiting", "reconnecting", "Reconnecting", "The connection dropped; this pane is reconnecting on its own.", [], state.reason);
    case "reattaching": return copy("waiting", "reattaching", "Reattaching", "The session refused a frame while attaching; this pane is reattaching with a fresh handle.", [], state.reason);
    case "takeover_pending": { const notice = unifiedCloseNotice(state.reason); return copy("blocked", "controlled elsewhere", notice.headline, notice.detail, ["take_control", "dashboard"], state.reason); }
    case "displaced": { const notice = unifiedCloseNotice(state.reason); return copy("failed", "displaced", notice.headline, notice.detail, ["take_control", "dashboard"], state.reason); }
    case "failed": { const notice = unifiedCloseNotice(state.reason); return copy("failed", "failed", notice.headline, notice.detail, ["retry", "dashboard"], state.reason); }
    case "rate_limited": return copy("waiting", "rate limited", "Waiting for a request slot", "The server is rate-limiting this page; this pane retries on its own.");
    case "closed": return copy("neutral", "closed", "Closed", "This pane's attachment was closed by this page.", ["retry"]);
    case "not_opened": return copy("neutral", "not opened on this device", "Not opened on this device", "Workspace panes do not open on a phone-class device. Open the session as a single terminal instead.");
    case "sleeping": return copy("neutral", "\u263e sleeping", "Pane sleeping", "Disconnected to save resources. Wake to reconnect.", ["wake", "refresh_preview"]);
    default: {
      const exhaustive: never = state;
      throw new Error(`unrendered pane state ${JSON.stringify(exhaustive)}`);
    }
  }
}

// --- Posture. The rule itself lives in workspace_posture.ts
// so the dashboard can ask the same question without an import cycle; this
// module keeps its name in the surface its callers already import.
export { PHONE_CLASS_SHORT_EDGE_PX, readPostureEnvironment, workspacePosture } from "./workspace_posture";
export type { PostureEnvironment, WorkspacePosture } from "./workspace_posture";

// --- DOM helpers (class-based only).

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const WEIGHT_CLASS = /^ws-w-\d+$/;
function setWeightClass(node: HTMLElement, weight: number): void {
  for (const name of Array.from(node.classList)) if (WEIGHT_CLASS.test(name)) node.classList.remove(name);
  node.classList.add(`ws-w-${weight}`);
}

const AFFORDANCE_LABEL: Readonly<Record<PaneAffordance, string>> = Object.freeze({
  adopt: "Enable session", create: "Create session", skip: "Skip this pane", retry: "Retry", take_control: "Take control", dashboard: "Dashboard", wake: "Wake", refresh_preview: "Refresh snapshot",
});

// --- Cells.

export type PaneIdentity = Readonly<{
  alias?: string;
  name: string;
  scope: string;
}>;

export type SleepPresentationConfig = Readonly<{
  themeId: UnifiedThemeID;
  fontChoice: TerminalFontChoice;
  defaultFontSize: number | null;
  terminalPosition: TerminalPosition;
  resolveFontMode?: (cell: WorkspaceCell) => ResolvedTerminalFont;
}>;

// Durable placement key anchored on a workspace tree leaf (independent of
// whichever session is currently displayed inside that slot).
export type SlotKey = string;

export type WorkspaceCellTabItem = Readonly<{
  key: string;
  session: SessionSelector;
  label: string;
  isAnchor: boolean;
  active: boolean;
  agentBadge?: PaneAgentBadge;
  tooltip?: string;
}>;

export type WorkspaceCellTabMenuAction = Readonly<{
  id: string;
  label: string;
  hint?: string;
  hintDecorative?: boolean;
  dividerBefore?: boolean;
  run: () => void;
}>;

export type WorkspaceCellTabsModel = Readonly<{
  tabs: readonly WorkspaceCellTabItem[];
  actions?: readonly WorkspaceCellTabMenuAction[];
}>;

export type WorkspaceCell = Readonly<{
  key: SlotKey;
  leaf: WorkspaceLeaf;
  activeSession: SessionSelector;
  element: HTMLElement;
  mount: HTMLElement;
  setLeaf(leaf: WorkspaceLeaf): void;
  setActiveSession(session: SessionSelector): void;
  setTabs(model: WorkspaceCellTabsModel | undefined): void;
  setIdentity(identity: PaneIdentity): void;
  setState(state: PaneState): void;
  setTakeoverStatus(state: TakeoverUIState): void;
  setRetainedSurface(retained: boolean): void;
  setRetainedSleepSurface(retained: boolean): void;
  retainedSleepFrame(): SleepSnapshotFrame | undefined;
  clearSleepingPreview(): void;
  isFocusInTabsBar(): boolean;
  setSwitched(switched: boolean, viewingName?: string): void;
  setAgentBadge(badge: PaneAgentBadge | undefined): void;
  state(): PaneState;
}>;

export type WorkspaceWeightChange = Readonly<{
  path: NodePath;
  direction: SplitDirection;
  childSignatures: readonly string[];
  weights: readonly number[];
}>;

export type WorkspaceTreeChangePhase = "move" | "commit";

export type WorkspaceLayoutHandlers = Readonly<{
  styleNonce?: string;
  onTreeChange?: (tree: WorkspaceNode, cause: "divider_drag" | "divider_nudge" | "divider_key", change?: WorkspaceWeightChange, phase?: WorkspaceTreeChangePhase) => void;
  onPaneDrop?: (fromKey: string, toKey: string, zone: DockZone) => void;
  canCombineSlots?: (fromKey: SlotKey, toKey: SlotKey) => boolean;
  onTabSelect?: (slotKey: SlotKey, memberKey: string) => void;
  onTabRemove?: (slotKey: SlotKey, memberKey: string) => void;
  onTabReorder?: (slotKey: SlotKey, memberKey: string, beforeKey?: string) => void;
  onTabDrop?: (fromSlotKey: SlotKey, memberKey: string, toSlotKey: SlotKey, zone: DockZone) => void;
  canDropTab?: (fromSlotKey: SlotKey, memberKey: string, toSlotKey: SlotKey, zone: DockZone) => boolean;
  onPaneZoom?: (key: string) => void;
  onAffordance?: (cell: WorkspaceCell, affordance: PaneAffordance) => void;
  onCellRetired?: (cell: WorkspaceCell) => void;
}>;

const SVG_NS = "http://www.w3.org/2000/svg";

function buildZoomSvg(restoring: boolean): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "13");
  svg.setAttribute("height", "13");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.6");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute(
    "d",
    restoring
      ? "M6 2.5V6H2.5M10 13.5V10h3.5M13.5 6H10V2.5M2.5 10H6v3.5"
      : "M10 2.5h3.5V6M6 13.5H2.5V10M13.5 2.5L9.5 6.5M2.5 13.5L6.5 9.5",
  );
  svg.append(path);
  return svg;
}

let nextSleepCellToken = 1;

function formatShortTime(timestamp: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.valueOf())) return "";
  try {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  } catch {
    return date.toLocaleTimeString();
  }
}

function formatFullTime(timestamp: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.valueOf())) return "";
  return date.toLocaleTimeString();
}

class CellView implements WorkspaceCell {
  readonly element = element("section", "ws-cell");
  readonly mount = element("div", "ws-cell__mount");
  private readonly header = element("div", "ws-cell__header");
  private readonly dragGrip = element("button", "ws-cell__drag-grip", "⋮⋮");
  private readonly sleepGlyph = element("span", "ws-cell__sleep-glyph", "\u263e");
  private readonly agentBadge = element("span", "persea-agent-mono ws-cell__agent");
  private readonly switchedTag = element("span", "ws-cell__switched", "Switched");
  private readonly zoomBtn = element("button", "ws-cell__zoom");
  private readonly badge = element("span", "ws-cell__badge");
  private readonly slot = element("div", "ws-cell__state");
  private readonly headline = element("p", "ws-cell__state-headline");
  private readonly detail = element("p", "ws-cell__state-detail");
  private readonly code = element("p", "ws-cell__state-code");
  private readonly actions = element("div", "ws-cell__state-actions");
  private readonly notice = element("aside", "ws-cell__notice");
  private readonly noticeBadge = element("span", "ws-cell__notice-badge");
  private readonly noticeDetail = element("p", "ws-cell__notice-detail");
  private readonly sleepControls = element("div", "ws-cell__sleep-controls");
  private readonly sleepMeta = element("span", "ws-cell__sleep-meta");
  private readonly sleepTimeEl = element("time", "ws-cell__sleep-time");
  private readonly sleepMetaSr = element("span", "ws-sr-only");
  private readonly sleepRefreshBtn = element("button", "ws-cell__sleep-refresh");
  private readonly sleepRefreshIcon = element("span", "ws-cell__sleep-refresh-icon", "\u21bb");
  private readonly sleepWakeBtn = element("button", "ws-cell__sleep-wake", "Wake");
  private readonly sleepSurface = element("section", "ws-cell__sleep");
  private readonly sleepScreen = element("div", "ws-cell__sleep-screen");
  private readonly dropOverlay = element("div", "ws-cell__drop-overlay");
  private readonly dropLabel = element("span", "ws-cell__drop-label");
  private readonly tabsBar = element("div", "ws-cell__tabs-bar");
  private readonly tablist = element("div", "ws-cell__tabs");
  private readonly tabsMenuBtn = element("button", "ws-cell__tabs-menu");
  private readonly tabsOverflowCount = element("span", "ws-cell__tabs-overflow");
  private readonly tabsOverflowDot = element("span", "ws-cell__tabs-overflow-dot");
  private readonly tabsMenuCaret = element("span", "ws-cell__tabs-caret", "\u25be");
  private readonly tabsPopover = element("div", "ws-cell__tabs-popover");
  private readonly name = element("span", "ws-cell__name");
  private readonly hint = element("span", "ws-cell__hint");
  private readonly scope = element("span", "ws-cell__scope");
  private readonly sleepToken = nextSleepCellToken++;
  private currentKey: SlotKey;
  private currentLeaf: WorkspaceLeaf;
  private currentActiveSession: SessionSelector;
  private currentIdentity: PaneIdentity;
  private currentTabsModel?: WorkspaceCellTabsModel;
  private lastScrolledTabKey?: string;
  private tabsMenuOpen = false;
  private tabsMenuDismissAbort?: AbortController;
  private tabsResizeObserver?: ResizeObserver;
  private tabsOverflowFrame?: number;
  private hasExplicitIdentity = false;
  private current: PaneState = Object.freeze({ kind: "resolving" });
  private retainedSurface = false;
  private reclaiming = false;
  private retainedSleepSurface = false;
  private zoomed = false;
  private lastRenderedSleepFrame?: SleepSnapshotFrame;
  private lastSleepPreviewInput?: SessionPreview;
  private cachedPreviewFrame?: SleepSnapshotFrame;
  private sleepResizeObserver?: ResizeObserver;
  private sleepRefitFrame?: number;
  private sleepBoxWidth = 0;
  private sleepBoxHeight = 0;
  private exactTypographyValid = false;
  private lastSleepRowHeightPx = 17;

  constructor(
    key: string,
    leaf: WorkspaceLeaf,
    private readonly sleepSheet: SleepStyleSheet,
    private readonly getSleepPresentation: () => SleepPresentationConfig,
    private readonly onAffordance: (cell: WorkspaceCell, affordance: PaneAffordance) => void,
    onGripPointerDown: (key: string, event: PointerEvent) => void,
    onZoomClick: (key: string) => void,
    private readonly tabCallbacks?: Readonly<{
      onSelect(slotKey: SlotKey, memberKey: string): void;
      onRemove(slotKey: SlotKey, memberKey: string): void;
      onReorder(slotKey: SlotKey, memberKey: string, beforeKey?: string): void;
      onTabDragStart(slotKey: SlotKey, memberKey: string, event: PointerEvent): void;
    }>,
  ) {
    this.currentKey = key;
    this.currentLeaf = leaf;
    this.currentActiveSession = leaf.session;
    const { session } = this.currentLeaf;
    this.currentIdentity = Object.freeze({
      ...(leaf.aliasHint ? { alias: leaf.aliasHint } : {}),
      name: session.name,
      scope: `${session.realm} · ${session.server}`,
    });
    this.element.dataset.wsSlot = key;
    this.element.dataset.wsSession = session.name;
    this.dragGrip.type = "button";
    this.dragGrip.tabIndex = -1;
    this.dragGrip.title = "Drag to move or dock pane";
    this.dragGrip.setAttribute("aria-label", "Drag to move or dock pane");
    this.dragGrip.addEventListener("pointerdown", (event) => onGripPointerDown(this.currentKey, event));
    this.sleepGlyph.setAttribute("aria-hidden", "true");
    this.sleepGlyph.hidden = true;
    this.agentBadge.hidden = true;
    this.agentBadge.setAttribute("role", "img");
    this.zoomBtn.type = "button";
    this.zoomBtn.tabIndex = -1;
    this.zoomBtn.setAttribute("aria-pressed", "false");
    this.zoomBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      onZoomClick(this.currentKey);
    });
    this.renderZoomButton();
    this.switchedTag.hidden = true;
    this.sleepTimeEl.setAttribute("aria-hidden", "true");
    this.sleepMeta.append(this.sleepTimeEl, this.sleepMetaSr);
    this.sleepRefreshBtn.type = "button";
    this.sleepRefreshBtn.dataset.wsAffordance = "refresh_preview";
    this.sleepRefreshBtn.setAttribute("aria-label", "Refresh snapshot");
    this.sleepRefreshBtn.title = "Refresh snapshot";
    this.sleepRefreshIcon.setAttribute("aria-hidden", "true");
    this.sleepRefreshBtn.append(this.sleepRefreshIcon);
    this.sleepRefreshBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      this.onAffordance(this, "refresh_preview");
    });
    this.sleepWakeBtn.type = "button";
    this.sleepWakeBtn.dataset.wsAffordance = "wake";
    this.sleepWakeBtn.title = "Reconnect this pane";
    this.sleepWakeBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      this.onAffordance(this, "wake");
    });
    this.sleepControls.append(this.sleepMeta, this.sleepRefreshBtn, this.sleepWakeBtn);
    this.sleepControls.hidden = true;
    this.header.tabIndex = 0;
    this.header.append(
      this.dragGrip,
      this.sleepGlyph,
      this.agentBadge,
      this.hint,
      this.name,
      this.scope,
      this.badge,
      this.switchedTag,
      this.sleepControls,
      this.zoomBtn,
    );
    this.slot.setAttribute("role", "status");
    this.slot.setAttribute("aria-live", "polite");
    this.slot.append(this.headline, this.detail, this.code, this.actions);
    // The notice is the live pane's only voice (see setState). It is a status
    // region, never a control, so it takes no focus and no tab stop.
    this.notice.setAttribute("role", "status");
    this.notice.setAttribute("aria-live", "polite");
    this.notice.hidden = true;
    this.notice.append(this.noticeBadge, this.noticeDetail);
    this.sleepSurface.hidden = true;
    this.sleepScreen.setAttribute("role", "region");
    this.sleepScreen.tabIndex = 0;
    this.sleepScreen.dataset.wsSleepT = String(this.sleepToken);
    this.sleepSurface.append(this.sleepScreen);
    this.dropOverlay.setAttribute("aria-hidden", "true");
    this.dropOverlay.append(this.dropLabel);
    this.tabsBar.hidden = true;
    this.tabsBar.setAttribute("role", "region");
    this.tabsBar.setAttribute("aria-label", "Pane tabs");
    this.tablist.setAttribute("role", "tablist");
    this.tablist.setAttribute("aria-label", "Sessions in this pane");
    this.tablist.addEventListener("keydown", (event) => this.handleTabsKeyDown(event));
    this.tablist.addEventListener("scroll", () => this.scheduleTabsOverflowSync(true), { passive: true });
    this.tabsMenuBtn.type = "button";
    this.tabsMenuBtn.setAttribute("aria-haspopup", "menu");
    this.tabsMenuBtn.setAttribute("aria-expanded", "false");
    this.tabsOverflowCount.hidden = true;
    this.tabsOverflowDot.hidden = true;
    this.tabsOverflowDot.setAttribute("aria-hidden", "true");
    this.tabsMenuCaret.setAttribute("aria-hidden", "true");
    this.tabsMenuBtn.append(this.tabsOverflowCount, this.tabsOverflowDot, this.tabsMenuCaret);
    this.tabsMenuBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      if (this.tabsMenuOpen) this.closeTabsMenu(false);
      else this.openTabsMenu(event.detail === 0);
    });
    this.tabsPopover.setAttribute("role", "menu");
    this.tabsPopover.hidden = true;
    this.tabsPopover.addEventListener("keydown", (event) => this.handleTabsPopoverKeyDown(event));
    this.tabsBar.append(this.tablist, this.tabsMenuBtn);
    const body = element("div", "ws-cell__body");
    body.append(this.mount, this.slot, this.sleepSurface, this.notice);
    this.element.append(this.tabsBar, this.header, body, this.dropOverlay, this.tabsPopover);
    this.setLeaf(this.currentLeaf);
    this.setState(this.current);
  }

  get key(): SlotKey { return this.currentKey; }
  get leaf(): WorkspaceLeaf { return this.currentLeaf; }
  get activeSession(): SessionSelector { return this.currentActiveSession; }
  tabsContainer(): HTMLElement { return this.tablist; }

  setDropHint(label: string | undefined): void {
    this.dropLabel.textContent = label ?? "";
    this.dropLabel.hidden = !label;
  }

  clearTabDropIndicators(): void {
    for (const item of Array.from(this.tablist.querySelectorAll<HTMLElement>(".ws-cell__tab-item"))) {
      delete item.dataset.wsTabDrop;
    }
  }

  setTabs(model: WorkspaceCellTabsModel | undefined): void {
    const prevTabs = this.currentTabsModel?.tabs ?? [];
    const activeEl = document.activeElement;
    const focusInTabs = activeEl instanceof HTMLElement && this.tabsBar.contains(activeEl);
    const focusedTabKey = activeEl instanceof HTMLElement && this.tablist.contains(activeEl)
      ? activeEl.closest<HTMLElement>(".ws-cell__tab-item")?.dataset.wsTabKey
      : undefined;
    const focusedTabIndex = focusedTabKey
      ? prevTabs.findIndex((t) => t.key === focusedTabKey)
      : -1;

    this.currentTabsModel = model;
    if (!model || model.tabs.length < 2) {
      this.tabsBar.hidden = true;
      delete this.element.dataset.wsStacked;
      delete this.tabsBar.dataset.wsTabsCompact;
      this.lastScrolledTabKey = undefined;
      this.closeTabsMenu(false);
      this.stopTabsResizeObserver();
      this.tablist.replaceChildren();
      if (focusInTabs) {
        const xtermInput = this.mount.querySelector<HTMLElement>(".xterm-helper-textarea");
        (xtermInput ?? this.header).focus({ preventScroll: true });
      }
      return;
    }

    this.tabsBar.hidden = false;
    this.element.dataset.wsStacked = "true";
    this.ensureTabsResizeObserver();

    const existingItems = new Map<string, HTMLElement>();
    for (const child of Array.from(this.tablist.children)) {
      if (child instanceof HTMLElement && child.dataset.wsTabKey) {
        existingItems.set(child.dataset.wsTabKey, child);
      }
    }

    let activeItemEl: HTMLElement | undefined;
    const nextChildren: HTMLElement[] = [];
    for (const tab of model.tabs) {
      let item = existingItems.get(tab.key);
      let tabBtn: HTMLButtonElement;
      let agentEl: HTMLSpanElement;
      let labelEl: HTMLSpanElement;
      let closeBtn: HTMLButtonElement;
      if (item) {
        tabBtn = item.querySelector<HTMLButtonElement>(".ws-cell__tab")!;
        agentEl = item.querySelector<HTMLSpanElement>(".ws-cell__tab-agent")!;
        labelEl = item.querySelector<HTMLSpanElement>(".ws-cell__tab-label")!;
        closeBtn = item.querySelector<HTMLButtonElement>(".ws-cell__tab-close")!;
      } else {
        item = element("div", "ws-cell__tab-item");
        item.dataset.wsTabKey = tab.key;
        tabBtn = element("button", "ws-cell__tab");
        tabBtn.type = "button";
        tabBtn.setAttribute("role", "tab");
        agentEl = element("span", "ws-cell__tab-agent");
        agentEl.setAttribute("role", "img");
        agentEl.hidden = true;
        labelEl = element("span", "ws-cell__tab-label");
        tabBtn.append(agentEl, labelEl);
        tabBtn.addEventListener("pointerdown", (event) => {
          const memberKey = item!.dataset.wsTabKey;
          if (!memberKey || event.pointerType === "touch") return;
          this.tabCallbacks?.onTabDragStart(this.currentKey, memberKey, event);
        });
        tabBtn.addEventListener("click", (event) => {
          event.stopPropagation();
          const memberKey = item!.dataset.wsTabKey;
          if (memberKey) this.tabCallbacks?.onSelect(this.currentKey, memberKey);
        });
        closeBtn = element("button", "ws-cell__tab-close", "\u00d7");
        closeBtn.type = "button";
        closeBtn.title = "Remove tab from pane (keeps tmux session running)";
        closeBtn.addEventListener("click", (event) => {
          event.stopPropagation();
          const memberKey = item!.dataset.wsTabKey;
          if (memberKey) this.tabCallbacks?.onRemove(this.currentKey, memberKey);
        });
        item.append(tabBtn, closeBtn);
      }
      if (tab.active) {
        item.dataset.wsTabActive = "true";
        activeItemEl = item;
      } else {
        delete item.dataset.wsTabActive;
      }
      if (tab.isAnchor) item.dataset.wsTabAnchor = "true";
      else delete item.dataset.wsTabAnchor;
      tabBtn.setAttribute("aria-selected", String(tab.active));
      tabBtn.tabIndex = tab.active ? 0 : -1;
      tabBtn.title = tab.tooltip ?? `${tab.label} · ${tab.session.realm} · ${tab.session.server}`;
      labelEl.textContent = tab.label;
      if (tab.agentBadge) {
        agentEl.hidden = false;
        agentEl.textContent = tab.agentBadge.monogram;
        agentEl.dataset.agentTone = tab.agentBadge.tone;
        if (tab.agentBadge.finished) agentEl.dataset.agentFinished = "true";
        else delete agentEl.dataset.agentFinished;
        agentEl.setAttribute("aria-label", `${tab.agentBadge.providerLabel}, ${tab.agentBadge.stateLabel}`);
        agentEl.title = tab.agentBadge.tooltip;
      } else {
        agentEl.hidden = true;
        agentEl.textContent = "";
        delete agentEl.dataset.agentTone;
        delete agentEl.dataset.agentFinished;
        agentEl.removeAttribute("aria-label");
        agentEl.removeAttribute("title");
      }
      closeBtn.tabIndex = tab.active ? 0 : -1;
      closeBtn.setAttribute("aria-label", `Remove tab ${tab.label} from pane`);
      nextChildren.push(item);
    }

    // Reconcile children without detaching already in-order items.
    const sameOrder = this.tablist.children.length === nextChildren.length
      && nextChildren.every((el, idx) => this.tablist.children[idx] === el);
    if (!sameOrder) {
      this.tablist.replaceChildren(...nextChildren);
    }
    if (focusedTabKey) {
      const exactBtn = this.tablist.querySelector<HTMLButtonElement>(`.ws-cell__tab-item[data-ws-tab-key="${CSS.escape(focusedTabKey)}"] .ws-cell__tab`);
      if (exactBtn) {
        if (document.activeElement !== exactBtn) exactBtn.focus({ preventScroll: true });
      } else {
        const fallbackIdx = focusedTabIndex >= 0 ? Math.min(focusedTabIndex, model.tabs.length - 1) : 0;
        const fallbackKey = model.tabs[fallbackIdx]?.key;
        const fallbackBtn = fallbackKey
          ? this.tablist.querySelector<HTMLButtonElement>(`.ws-cell__tab-item[data-ws-tab-key="${CSS.escape(fallbackKey)}"] .ws-cell__tab`)
          : null;
        (fallbackBtn ?? this.tabsMenuBtn).focus({ preventScroll: true });
      }
    }

    const activeTab = model.tabs.find((t) => t.active);
    const activeChanged = Boolean(activeTab && this.lastScrolledTabKey !== activeTab.key);
    if (activeTab && activeItemEl && activeChanged) {
      this.lastScrolledTabKey = activeTab.key;
      try { activeItemEl.scrollIntoView({ block: "nearest", inline: "nearest" }); } catch { /* detached */ }
    }
    this.syncTabsOverflow(!activeChanged);
    if (this.tabsMenuOpen) this.renderTabsPopoverItems();
  }

  private handleTabsKeyDown(event: KeyboardEvent): void {
    const model = this.currentTabsModel;
    if (!model || model.tabs.length < 2) return;
    const buttons = Array.from(this.tablist.querySelectorAll<HTMLButtonElement>('.ws-cell__tab[role="tab"]'));
    const idx = buttons.findIndex((btn) => btn === document.activeElement);
    if (idx < 0) return;
    const currentKey = buttons[idx]?.closest<HTMLElement>(".ws-cell__tab-item")?.dataset.wsTabKey;
    if (!currentKey) return;

    if (event.key === "Delete") {
      event.preventDefault();
      event.stopPropagation();
      this.tabCallbacks?.onRemove(this.currentKey, currentKey);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      this.tabCallbacks?.onSelect(this.currentKey, currentKey);
      return;
    }
    if (event.shiftKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      event.stopPropagation();
      const step = event.key === "ArrowRight" ? 1 : -1;
      const targetIdx = idx + step;
      if (targetIdx < 0 || targetIdx >= model.tabs.length) return;
      const beforeKey = step < 0 ? model.tabs[targetIdx]?.key : model.tabs[targetIdx + 1]?.key;
      this.tabCallbacks?.onReorder(this.currentKey, currentKey, beforeKey);
      return;
    }
    let nextIdx = -1;
    if (event.key === "ArrowRight") nextIdx = (idx + 1) % buttons.length;
    else if (event.key === "ArrowLeft") nextIdx = (idx - 1 + buttons.length) % buttons.length;
    else if (event.key === "Home") nextIdx = 0;
    else if (event.key === "End") nextIdx = buttons.length - 1;
    if (nextIdx >= 0) {
      event.preventDefault();
      event.stopPropagation();
      buttons[nextIdx]?.focus({ preventScroll: true });
      buttons[nextIdx]?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }

  private ensureTabsResizeObserver(): void {
    if (this.tabsResizeObserver || typeof ResizeObserver === "undefined") return;
    this.tabsResizeObserver = new ResizeObserver(() => this.scheduleTabsOverflowSync());
    this.tabsResizeObserver.observe(this.tabsBar);
  }

  private stopTabsResizeObserver(): void {
    if (this.tabsOverflowFrame !== undefined) {
      cancelAnimationFrame(this.tabsOverflowFrame);
      this.tabsOverflowFrame = undefined;
    }
    this.tabsResizeObserver?.disconnect();
    this.tabsResizeObserver = undefined;
  }

  private scheduleTabsOverflowSync(preserveScroll = false): void {
    if (this.tabsOverflowFrame !== undefined) return;
    this.tabsOverflowFrame = requestAnimationFrame(() => {
      this.tabsOverflowFrame = undefined;
      this.syncTabsOverflow(preserveScroll);
    });
  }

  private syncTabsOverflow(preserveScroll = false): void {
    const model = this.currentTabsModel;
    if (!model || model.tabs.length < 2) return;
    delete this.tabsBar.dataset.wsTabsCompact;
    const barWidth = this.tabsBar.clientWidth;
    let hiddenTabs: WorkspaceCellTabItem[] = [];
    if (barWidth > 0 && barWidth < 210) {
      // Transfer keyboard focus off an unselected tab before compact mode hides it.
      const focused = document.activeElement;
      const activeItem = this.tablist.querySelector<HTMLElement>('.ws-cell__tab-item[data-ws-tab-active="true"]');
      if (focused instanceof HTMLElement && this.tablist.contains(focused) && (!activeItem || !activeItem.contains(focused))) {
        const activeBtn = activeItem?.querySelector<HTMLButtonElement>(".ws-cell__tab");
        (activeBtn ?? this.tabsMenuBtn).focus({ preventScroll: true });
      }
      this.tabsBar.dataset.wsTabsCompact = "true";
      hiddenTabs = model.tabs.filter((tab) => !tab.active);
    } else {
      const listRect = this.tablist.getBoundingClientRect();
      if (listRect.width > 0 && this.tablist.scrollWidth > this.tablist.clientWidth + 2) {
        if (!preserveScroll) {
          const activeItem = this.tablist.querySelector<HTMLElement>('.ws-cell__tab-item[data-ws-tab-active="true"]');
          if (activeItem) {
            const ar = activeItem.getBoundingClientRect();
            if (ar.left < listRect.left - 1 || ar.right > listRect.right + 1) {
              try { activeItem.scrollIntoView({ block: "nearest", inline: "nearest" }); } catch { /* detached */ }
            }
          }
        }
        const updatedListRect = this.tablist.getBoundingClientRect();
        const items = Array.from(this.tablist.querySelectorAll<HTMLElement>(".ws-cell__tab-item"));
        const hiddenKeys = new Set<string>();
        for (const item of items) {
          const r = item.getBoundingClientRect();
          if (r.width === 0 || r.left < updatedListRect.left - 2 || r.right > updatedListRect.right + 2) {
            if (item.dataset.wsTabKey) hiddenKeys.add(item.dataset.wsTabKey);
          }
        }
        hiddenTabs = model.tabs.filter((tab) => hiddenKeys.has(tab.key));
      }
    }

    const overflowCount = hiddenTabs.length;
    this.tabsOverflowCount.hidden = overflowCount === 0;
    this.tabsOverflowCount.textContent = overflowCount > 0 ? `+${overflowCount}` : "";
    this.tabsMenuBtn.toggleAttribute("data-ws-has-overflow", overflowCount > 0);

    let urgentTone: "attention" | "working" | undefined;
    for (const hidden of hiddenTabs) {
      const tone = hidden.agentBadge?.tone;
      if (tone === "attention") { urgentTone = "attention"; break; }
      if (tone === "working") urgentTone = "working";
    }
    if (urgentTone) {
      this.tabsOverflowDot.hidden = false;
      this.tabsOverflowDot.dataset.agentTone = urgentTone;
    } else {
      this.tabsOverflowDot.hidden = true;
      delete this.tabsOverflowDot.dataset.agentTone;
    }

    const toneNote = urgentTone === "attention"
      ? ", waiting for input"
      : urgentTone === "working"
        ? ", agent running"
        : "";
    const activeTab = model.tabs.find((t) => t.active);
    const activeLabel = activeTab?.label ?? this.currentActiveSession.name;
    this.tabsMenuBtn.setAttribute(
      "aria-label",
      overflowCount > 0
        ? `Pane tabs (${overflowCount} more${toneNote}) and actions for ${activeLabel}`
        : `Pane tabs and actions for ${activeLabel}`,
    );
    this.tabsMenuBtn.title = overflowCount > 0
      ? `${model.tabs.length} tabs in this pane (${overflowCount} more${toneNote})`
      : `${model.tabs.length} tabs in this pane`;
  }

  private renderTabsPopoverItems(): void {
    const model = this.currentTabsModel;
    if (!model) {
      this.tabsPopover.replaceChildren();
      return;
    }
    const nodes: HTMLElement[] = [];
    for (const tab of model.tabs) {
      const btn = element("button", "ws-cell__tabs-menu-item");
      btn.type = "button";
      btn.setAttribute("role", "menuitemradio");
      btn.setAttribute("aria-checked", String(tab.active));
      btn.dataset.wsTabKey = tab.key;
      if (tab.active) btn.dataset.wsTabActive = "true";
      const labelEl = element("span", "ws-cell__tabs-menu-name", tab.label);
      btn.append(labelEl);
      const statusText = tab.active
        ? "Active"
        : tab.agentBadge
          ? `${tab.agentBadge.monogram} \u00b7 ${tab.agentBadge.stateLabel}`
          : undefined;
      if (statusText) {
        btn.append(element("span", "ws-cell__tabs-menu-meta", statusText));
      }
      btn.addEventListener("click", (event) => {
        event.stopPropagation();
        this.closeTabsMenu(false);
        this.tabCallbacks?.onSelect(this.currentKey, tab.key);
      });
      nodes.push(btn);
    }
    if (model.actions && model.actions.length > 0) {
      let placedDivider = false;
      for (const action of model.actions) {
        if ((!placedDivider && nodes.length > 0) || action.dividerBefore) {
          placedDivider = true;
          const sep = element("div", "ws-cell__tabs-menu-sep");
          sep.setAttribute("role", "separator");
          nodes.push(sep);
        }
        const btn = element("button", "ws-cell__tabs-menu-item");
        btn.type = "button";
        btn.setAttribute("role", "menuitem");
        btn.dataset.wsAction = action.id;
        btn.append(element("span", "ws-cell__tabs-menu-name", action.label));
        if (action.hint) {
          const hintEl = element("span", "ws-cell__tabs-menu-meta", action.hint);
          if (action.hintDecorative) hintEl.setAttribute("aria-hidden", "true");
          btn.append(hintEl);
        }
        btn.addEventListener("click", (event) => {
          event.stopPropagation();
          this.closeTabsMenu(false);
          action.run();
        });
        nodes.push(btn);
      }
    }
    const activeEl = document.activeElement;
    const focusedTabKey = activeEl instanceof HTMLElement && this.tabsPopover.contains(activeEl)
      ? activeEl.dataset.wsTabKey
      : undefined;
    const focusedActionId = activeEl instanceof HTMLElement && this.tabsPopover.contains(activeEl)
      ? activeEl.dataset.wsAction
      : undefined;
    this.tabsPopover.replaceChildren(...nodes);
    if (focusedTabKey || focusedActionId) {
      const target = focusedTabKey
        ? this.tabsPopover.querySelector<HTMLButtonElement>(`button[data-ws-tab-key="${CSS.escape(focusedTabKey)}"]`)
        : focusedActionId
          ? this.tabsPopover.querySelector<HTMLButtonElement>(`button[data-ws-action="${CSS.escape(focusedActionId)}"]`)
          : null;
      const fallback = target ?? this.tabsPopover.querySelector<HTMLButtonElement>('button[role="menuitem"], button[role="menuitemradio"]');
      if (fallback && document.activeElement !== fallback) {
        fallback.focus({ preventScroll: true });
        try { fallback.scrollIntoView({ block: "nearest" }); } catch { /* detached */ }
      }
    }
  }

  private openTabsMenu(byKeyboard: boolean): void {
    if (!this.currentTabsModel || this.currentTabsModel.tabs.length < 2) return;
    this.renderTabsPopoverItems();
    this.tabsMenuOpen = true;
    this.tabsPopover.hidden = false;
    this.tabsMenuBtn.setAttribute("aria-expanded", "true");
    this.element.dataset.wsTabsMenuOpen = "true";
    this.tabsMenuDismissAbort?.abort();
    const abort = new AbortController();
    this.tabsMenuDismissAbort = abort;
    document.addEventListener("pointerdown", (event) => {
      const target = event.target;
      if (target instanceof Node && (this.tabsPopover.contains(target) || this.tabsMenuBtn.contains(target))) return;
      this.closeTabsMenu(false);
    }, { capture: true, signal: abort.signal });
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      this.closeTabsMenu(true);
    }, { capture: true, signal: abort.signal });
    if (byKeyboard) {
      this.tabsPopover.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
    }
  }

  private closeTabsMenu(restoreFocus: boolean): void {
    if (!this.tabsMenuOpen) return;
    this.tabsMenuOpen = false;
    this.tabsMenuDismissAbort?.abort();
    this.tabsMenuDismissAbort = undefined;
    this.tabsPopover.hidden = true;
    this.tabsMenuBtn.setAttribute("aria-expanded", "false");
    delete this.element.dataset.wsTabsMenuOpen;
    if (restoreFocus) this.tabsMenuBtn.focus({ preventScroll: true });
  }

  private handleTabsPopoverKeyDown(event: KeyboardEvent): void {
    const items = Array.from(this.tabsPopover.querySelectorAll<HTMLButtonElement>('button[role="menuitem"], button[role="menuitemradio"]'));
    if (items.length === 0) return;
    const idx = items.findIndex((btn) => btn === document.activeElement);
    let target: HTMLButtonElement | undefined;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      target = items[(idx + 1 + items.length) % items.length];
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      target = items[(idx - 1 + items.length) % items.length];
    } else if (event.key === "Home") {
      event.preventDefault();
      event.stopPropagation();
      target = items[0];
    } else if (event.key === "End") {
      event.preventDefault();
      event.stopPropagation();
      target = items[items.length - 1];
    }
    if (target) {
      target.focus({ preventScroll: true });
      try { target.scrollIntoView({ block: "nearest" }); } catch { /* detached */ }
    }
  }
  setAgentBadge(badge: PaneAgentBadge | undefined): void {
    if (!badge) {
      this.agentBadge.hidden = true;
      delete this.agentBadge.dataset.agentTone;
      delete this.agentBadge.dataset.agentFinished;
      delete this.element.dataset.wsAgentTone;
      this.agentBadge.textContent = "";
      this.agentBadge.removeAttribute("aria-label");
      this.agentBadge.removeAttribute("title");
      return;
    }
    this.agentBadge.hidden = false;
    this.agentBadge.textContent = badge.monogram;
    this.agentBadge.dataset.agentTone = badge.tone;
    if (badge.finished) this.agentBadge.dataset.agentFinished = "true";
    else delete this.agentBadge.dataset.agentFinished;
    this.element.dataset.wsAgentTone = badge.tone;
    this.agentBadge.setAttribute("aria-label", `${badge.providerLabel}, ${badge.stateLabel}`);
    this.agentBadge.title = badge.tooltip;
  }

  state(): PaneState { return this.current; }

  setKey(nextKey: SlotKey): void {
    this.currentKey = nextKey;
    this.element.dataset.wsSlot = nextKey;
  }

  setActiveSession(session: SessionSelector): void {
    const changed = !sameSession(this.currentActiveSession, session);
    this.currentActiveSession = Object.freeze({ ...session });
    this.element.dataset.wsSession = session.name;
    if (changed) {
      this.renderZoomButton();
    }
  }

  setZoomedState(zoomed: boolean): void {
    if (this.zoomed === zoomed) return;
    this.zoomed = zoomed;
    this.renderZoomButton();
  }

  setSwitched(switched: boolean, viewingName?: string): void {
    this.switchedTag.hidden = !switched;
    if (switched) {
      this.element.dataset.wsSwitched = "true";
      this.switchedTag.title = viewingName
        ? `Viewing ${viewingName} instead of saved ${this.currentActiveSession.name}`
        : `Viewing a different session than saved ${this.currentActiveSession.name}`;
    } else {
      delete this.element.dataset.wsSwitched;
      this.switchedTag.removeAttribute("title");
    }
  }

  private renderZoomButton(): void {
    const label = this.zoomed
      ? `Restore pane grid (${this.currentActiveSession.name})`
      : `Maximize pane ${this.currentActiveSession.name}`;
    this.zoomBtn.setAttribute("aria-label", label);
    this.zoomBtn.setAttribute("aria-pressed", String(this.zoomed));
    this.zoomBtn.title = this.zoomed ? "Restore pane grid (Alt+Shift+F6, then Z)" : "Maximize pane (Alt+Shift+F6, then Z)";
    this.zoomBtn.replaceChildren(buildZoomSvg(this.zoomed));
  }

  setLeaf(leaf: WorkspaceLeaf): void {
    const prevLeafSession = this.currentLeaf.session;
    const activeMatchedPrevLeaf = sameSession(this.currentActiveSession, prevLeafSession);
    this.currentLeaf = leaf;
    const { session } = leaf;
    if (activeMatchedPrevLeaf) {
      this.currentActiveSession = session;
      this.element.dataset.wsSession = session.name;
    }
    if (sameSession(this.currentActiveSession, session)) {
      if (!this.hasExplicitIdentity || prevLeafSession.name !== session.name) {
        this.currentIdentity = Object.freeze({
          ...(leaf.aliasHint ? { alias: leaf.aliasHint } : {}),
          name: session.name,
          scope: `${session.realm} · ${session.server}`,
        });
        this.hasExplicitIdentity = false;
      } else if (leaf.aliasHint && this.currentIdentity.alias !== leaf.aliasHint) {
        this.currentIdentity = Object.freeze({
          alias: leaf.aliasHint,
          name: session.name,
          scope: `${session.realm} · ${session.server}`,
        });
      }
      this.applyIdentityToDom();
      this.renderZoomButton();
    }
  }

  setIdentity(identity: PaneIdentity): void {
    this.hasExplicitIdentity = true;
    this.currentIdentity = Object.freeze({
      ...(identity.alias ? { alias: identity.alias } : {}),
      name: identity.name,
      scope: identity.scope,
    });
    this.applyIdentityToDom();
  }

  private applyIdentityToDom(): void {
    const { alias, name, scope } = this.currentIdentity;
    const displayLabel = alias ? `${alias} (${name})` : name;
    this.name.textContent = name;
    this.hint.textContent = alias ?? "";
    this.hint.hidden = !alias;
    this.scope.textContent = scope;
    this.element.dataset.wsHasAlias = alias ? "true" : "false";
    this.dragGrip.setAttribute("aria-label", `Drag pane ${name} to move or dock`);
    this.sleepSurface.setAttribute("aria-label", `Sleeping snapshot for ${displayLabel}`);
    this.sleepScreen.setAttribute("aria-label", `Frozen output of ${displayLabel}`);
    this.syncIdentityAriaLabels();
  }

  private syncIdentityAriaLabels(): void {
    const { alias, name, scope } = this.currentIdentity;
    const displayLabel = alias ? `${alias} (${name})` : name;
    if (this.showsSleepSurface()) {
      const frame = this.activeSleepFrame();
      const shortTime = frame ? formatShortTime(frame.capturedAt) : "";
      const timeClause = shortTime ? `, captured ${shortTime}` : "";
      const label = `Pane ${displayLabel}, sleeping${timeClause}`;
      this.element.setAttribute("aria-label", label);
      this.header.setAttribute("aria-label", `${label} · ${scope}`);
      this.header.title = `${displayLabel} · ${scope} · Sleeping${timeClause}`;
    } else {
      this.element.setAttribute("aria-label", `Pane ${name}`);
      this.header.setAttribute("aria-label", `Focus pane ${name}`);
      this.header.removeAttribute("title");
    }
  }

  setRetainedSurface(retained: boolean): void {
    if (this.retainedSurface === retained) return;
    this.retainedSurface = retained;
    if (retained) this.element.dataset.wsRetained = "true";
    else delete this.element.dataset.wsRetained;
    this.syncSurfaceVisibility();
  }

  setRetainedSleepSurface(retained: boolean): void {
    if (this.retainedSleepSurface === retained) return;
    this.retainedSleepSurface = retained;
    this.syncSurfaceVisibility();
  }

  retainedSleepFrame(): SleepSnapshotFrame | undefined {
    return this.activeSleepFrame();
  }

  clearSleepingPreview(): void {
    this.lastRenderedSleepFrame = undefined;
    this.lastSleepPreviewInput = undefined;
    this.cachedPreviewFrame = undefined;
    this.exactTypographyValid = false;
    this.sleepScreen.replaceChildren();
    if (this.current.kind === "sleeping") {
      this.current = Object.freeze({ kind: "sleeping", loading: true });
    }
  }

  isFocusInTabsBar(): boolean {
    const active = document.activeElement;
    return active instanceof Node && this.tabsBar.contains(active);
  }

  private showsLiveSurface(): boolean {
    return this.current.kind === "live"
      || (this.retainedSurface && (
        this.current.kind === "catching_up"
        || this.current.kind === "connecting"
        || this.current.kind === "reconnecting"
        || this.current.kind === "reattaching"
        || (this.current.kind === "takeover_pending" && this.reclaiming)
      ));
  }

  private showsSleepSurface(): boolean {
    if (this.current.kind === "sleeping") return true;
    return this.retainedSleepSurface && (
      this.current.kind === "resolving"
      || this.current.kind === "connecting"
      || this.current.kind === "catching_up"
    );
  }

  private activeSleepFrame(): SleepSnapshotFrame | undefined {
    if (this.current.kind === "sleeping") {
      if (this.current.frame) return this.current.frame;
      if (this.current.preview) {
        if (this.current.preview !== this.lastSleepPreviewInput) {
          this.lastSleepPreviewInput = this.current.preview;
          this.cachedPreviewFrame = sleepFrameFromPreview(this.current.preview);
        }
        return this.cachedPreviewFrame;
      }
      return undefined;
    }
    return this.lastRenderedSleepFrame;
  }

  private syncSurfaceVisibility(): void {
    const liveSurface = this.showsLiveSurface();
    const sleepSurface = !liveSurface && this.showsSleepSurface();
    this.element.dataset.wsSurface = liveSurface ? "live" : sleepSurface ? "sleep" : "state";
    this.slot.hidden = liveSurface || sleepSurface;
    this.sleepSurface.hidden = !sleepSurface;
    this.sleepGlyph.hidden = !sleepSurface;
    this.sleepControls.hidden = !sleepSurface;
    if (sleepSurface) {
      this.ensureSleepResizeObserver();
      if (this.current.kind === "sleeping") {
        this.renderSleepingSurface(this.current);
      } else {
        // Retained sleep frame while waking (resolving/connecting/catching_up):
        // keep the frozen frame visible with "Waking…" controls until live.
        this.renderSleepingWakingHeader();
      }
      this.syncIdentityAriaLabels();
    } else {
      this.stopSleepResizeObserver();
      this.sleepSheet.release(this.sleepToken);
      if (this.lastRenderedSleepFrame !== undefined) {
        this.lastRenderedSleepFrame = undefined;
        this.lastSleepPreviewInput = undefined;
        this.cachedPreviewFrame = undefined;
        this.exactTypographyValid = false;
        this.sleepScreen.replaceChildren();
      }
      this.syncIdentityAriaLabels();
    }
  }

  setState(state: PaneState): void {
    this.current = state;
    if (state.kind !== "sleeping" && state.kind !== "resolving" && state.kind !== "connecting" && state.kind !== "catching_up") {
      this.retainedSleepSurface = false;
    }
    const rendered = paneStateCopy(state);
    this.element.dataset.wsState = state.kind;
    this.element.dataset.wsTone = rendered.tone;
    this.badge.textContent = rendered.badge;
    this.headline.textContent = rendered.headline;
    this.detail.textContent = rendered.detail;
    this.code.textContent = rendered.code ?? "";
    this.code.hidden = rendered.code === undefined;
    if (state.kind === "sleeping") {
      this.actions.replaceChildren();
      this.actions.hidden = true;
    } else {
      this.actions.replaceChildren(...rendered.affordances.map((affordance) => this.action(affordance)));
      this.actions.hidden = rendered.affordances.length === 0;
    }
    // Live panes (and already-rendered panes recovering transiently) keep the
    // mounted terminal visible so reconnects never blank output with an opaque
    // overlay; sleeping panes keep their frozen surface through Wake until live.
    this.syncSurfaceVisibility();
    // A live pane is the one state whose copy has nowhere to go: the overlay
    // is hidden here and the header badge is hidden in CSS, so the reviewed
    // words for a rotation-deferred live session reached the DOM and reached
    // no reader. An inventory detail is the only thing a live pane still has
    // to say, so it says it in a notice that is positioned OUT OF FLOW. The
    // mount's box never changes, so the terminal never refits and no RESIZE
    // is spent on presentation (workspace rotation).
    const inlineDetail = state.kind === "live" ? state.detail : undefined;
    if (inlineDetail === undefined) delete this.element.dataset.wsDetail;
    else this.element.dataset.wsDetail = inlineDetail;
    this.noticeBadge.textContent = inlineDetail === undefined ? "" : rendered.badge;
    this.noticeDetail.textContent = inlineDetail === undefined ? "" : rendered.detail;
    // The strip is capped to one line in CSS so it cannot cover the terminal
    // it sits over. A cap can hide words, so the reviewed sentence also goes
    // where width cannot truncate it — the title and the accessible name, the
    // same pair the dashboard uses for this very sentence.
    if (inlineDetail === undefined) {
      this.notice.removeAttribute("title");
      this.notice.removeAttribute("aria-label");
    } else {
      const spoken = `${rendered.badge}: ${rendered.detail}`;
      this.notice.title = spoken;
      this.notice.setAttribute("aria-label", spoken);
    }
    this.notice.hidden = inlineDetail === undefined;
  }

  private renderSleepingWakingHeader(): void {
    this.sleepRefreshBtn.disabled = true;
    this.sleepRefreshBtn.setAttribute("aria-busy", "false");
    this.sleepWakeBtn.disabled = true;
    this.sleepWakeBtn.textContent = "Waking\u2026";
    this.sleepTimeEl.textContent = "Waking\u2026";
    this.sleepMetaSr.textContent = "Waking pane\u2026";
    this.sleepMeta.title = "Reconnecting pane\u2026";
    this.sleepMeta.dataset.wsSleepError = "false";
  }

  private renderSleepingSurface(state: Extract<PaneState, { kind: "sleeping" }>): void {
    this.sleepSheet.acquire(this.sleepToken);
    const loading = state.loading === true;
    const waking = state.waking === true;
    this.sleepRefreshBtn.disabled = loading || waking;
    this.sleepRefreshBtn.setAttribute("aria-busy", String(loading));
    this.sleepWakeBtn.disabled = waking;
    this.sleepWakeBtn.textContent = waking ? "Waking\u2026" : "Wake";

    const frame = this.activeSleepFrame();
    if (frame) {
      const isNewFrame = frame !== this.lastRenderedSleepFrame;
      if (isNewFrame) {
        const hadPriorFrame = this.lastRenderedSleepFrame !== undefined;
        const prevTop = this.sleepScreen.scrollTop;
        const prevLeft = this.sleepScreen.scrollLeft;
        const wasAtBottom = !hadPriorFrame || this.sleepScreen.scrollHeight - this.sleepScreen.clientHeight - prevTop <= 2;

        this.renderSleepFrameDom(frame);
        this.lastRenderedSleepFrame = frame;
        this.exactTypographyValid = frame.exactTypography !== undefined;
        this.sleepBoxWidth = this.sleepSurface.clientWidth;
        this.sleepBoxHeight = this.sleepSurface.clientHeight;
        this.applySleepingTypography(frame, this.exactTypographyValid);

        if (frame.initialScroll) {
          if (frame.initialScroll.following) {
            this.sleepScreen.scrollTop = this.sleepScreen.scrollHeight;
          } else {
            this.sleepScreen.scrollTop = Math.max(0, Math.round(frame.initialScroll.scrollTopRow * this.lastSleepRowHeightPx));
          }
        } else if (wasAtBottom) {
          this.sleepScreen.scrollTop = this.sleepScreen.scrollHeight;
        } else {
          this.sleepScreen.scrollTop = Math.min(prevTop, Math.max(0, this.sleepScreen.scrollHeight - this.sleepScreen.clientHeight));
          this.sleepScreen.scrollLeft = prevLeft;
        }
      }

      const shortTime = formatShortTime(frame.capturedAt);
      const fullTime = formatFullTime(frame.capturedAt);
      const baseMeta = fullTime ? `Captured ${fullTime}` : "Snapshot captured";
      const snapLabel = shortTime ? `Snapshot ${shortTime}` : "Snapshot";
      if (waking) {
        this.sleepTimeEl.textContent = "Waking\u2026";
        this.sleepMetaSr.textContent = `${baseMeta} \u00b7 Waking\u2026`;
        this.sleepMeta.title = `${baseMeta} \u00b7 Reconnecting pane\u2026`;
        this.sleepMeta.dataset.wsSleepError = "false";
      } else if (loading) {
        this.sleepTimeEl.textContent = shortTime ? snapLabel : "Snapshot\u2026";
        this.sleepMetaSr.textContent = `${baseMeta} \u00b7 Refreshing\u2026`;
        this.sleepMeta.title = `${baseMeta} \u00b7 Refreshing snapshot\u2026`;
        this.sleepMeta.dataset.wsSleepError = "false";
      } else if (state.error) {
        this.sleepTimeEl.textContent = shortTime ? `\u26a0 ${snapLabel}` : "\u26a0 Snapshot";
        this.sleepMetaSr.textContent = `${baseMeta} \u00b7 ${state.error}`;
        this.sleepMeta.title = `${baseMeta} \u00b7 ${state.error}`;
        this.sleepMeta.dataset.wsSleepError = "true";
      } else {
        this.sleepTimeEl.textContent = snapLabel;
        this.sleepMetaSr.textContent = baseMeta;
        this.sleepMeta.title = baseMeta;
        this.sleepMeta.dataset.wsSleepError = "false";
      }
      this.sleepScreen.dataset.wsSleepEmpty = "false";
    } else {
      this.lastRenderedSleepFrame = undefined;
      this.exactTypographyValid = false;
      this.sleepScreen.dataset.wsSleepEmpty = "true";
      if (waking) {
        this.sleepScreen.textContent = "Waking pane\u2026";
        this.sleepTimeEl.textContent = "Waking\u2026";
        this.sleepMetaSr.textContent = "Waking pane\u2026";
        this.sleepMeta.title = "Reconnecting pane\u2026";
        this.sleepMeta.dataset.wsSleepError = "false";
      } else if (loading) {
        this.sleepScreen.textContent = "Capturing snapshot\u2026";
        this.sleepTimeEl.textContent = "\u2026";
        this.sleepMetaSr.textContent = "Disconnected \u00b7 Capturing snapshot\u2026";
        this.sleepMeta.title = "Disconnected \u00b7 Capturing snapshot\u2026";
        this.sleepMeta.dataset.wsSleepError = "false";
      } else if (state.error) {
        this.sleepScreen.textContent = state.error;
        this.sleepTimeEl.textContent = "\u26a0";
        this.sleepMetaSr.textContent = `Disconnected \u00b7 ${state.error}`;
        this.sleepMeta.title = `Disconnected \u00b7 ${state.error}`;
        this.sleepMeta.dataset.wsSleepError = "true";
      } else {
        this.sleepScreen.textContent = "Pane sleeping \u2014 disconnected to save connections.";
        this.sleepTimeEl.textContent = "\u2014";
        this.sleepMetaSr.textContent = "Disconnected \u00b7 Wake to reconnect";
        this.sleepMeta.title = "Disconnected \u00b7 Wake to reconnect";
        this.sleepMeta.dataset.wsSleepError = "false";
      }
    }
  }

  private renderSleepFrameDom(frame: SleepSnapshotFrame): void {
    const fragment = document.createDocumentFragment();
    if (frame.truncated) {
      const hint = element("div", "ws-sleep-truncated-hint", "Earlier scrollback truncated \u00b7 Wake to view full buffer");
      fragment.append(hint);
    }
    const grid = element("div", "ws-sleep-grid");
    let hasNonWhitespace = false;
    for (const row of frame.lines) {
      const rowEl = element("div", "ws-sleep-row");
      for (const run of row) {
        if (!hasNonWhitespace && (run.text.trim() !== "" || run.bg.kind !== "default" || run.inverse)) {
          hasNonWhitespace = true;
        }
        const span = document.createElement("span");
        span.textContent = run.concealed ? " ".repeat(run.text.length) : run.text;
        this.applyRunClasses(span, run);
        rowEl.append(span);
      }
      grid.append(rowEl);
    }
    if (!hasNonWhitespace && frame.lines.length <= 1) {
      const blank = element("div", "ws-sleep-row", "(blank pane)");
      grid.replaceChildren(blank);
    }
    fragment.append(grid);
    this.sleepScreen.replaceChildren(fragment);
  }

  private applyRunClasses(span: HTMLSpanElement, run: SleepRun): void {
    if (run.bold) span.classList.add("persea-preview-bold");
    if (run.dim) span.classList.add("persea-preview-dim");
    if (run.italic) span.classList.add("persea-preview-italic");
    if (run.underline) span.classList.add("persea-preview-underline");
    if (run.strike) span.classList.add("persea-preview-strike");
    if (run.concealed) span.classList.add("persea-preview-concealed");

    // Mirror xterm's default drawBoldTextInBrightColors: bold promotes ANSI 0..7 fg -> 8..15.
    let fg: SleepColor = run.fg;
    let bg: SleepColor = run.bg;
    if (run.bold && fg.kind === "palette" && fg.index < 8) {
      fg = Object.freeze({ kind: "palette", index: fg.index + 8 });
    }
    if (run.inverse) {
      const origFg = fg;
      fg = bg;
      bg = origFg;
      if (fg.kind === "default") span.classList.add("wsf-inv-bg");
      if (bg.kind === "default") span.classList.add("wsb-inv-fg");
    }
    this.applyColorClass(span, fg, "fg");
    this.applyColorClass(span, bg, "bg");
  }

  private applyColorClass(span: HTMLSpanElement, color: SleepColor, kind: "fg" | "bg"): void {
    if (color.kind === "default") return;
    if (color.kind === "palette") {
      if (color.index < 16) {
        span.classList.add(kind === "fg" ? `wsf-${color.index}` : `wsb-${color.index}`);
        return;
      }
      const hex = palette256ToHex(color.index);
      const cls = this.sleepSheet.ensureColorClass(hex, kind);
      if (cls) span.classList.add(cls);
      return;
    }
    const hex = rgbToHex(color.r, color.g, color.b);
    const cls = this.sleepSheet.ensureColorClass(hex, kind, () => quantizeRgbTo256Hex(color.r, color.g, color.b));
    if (cls) span.classList.add(cls);
  }

  private applySleepingTypography(frame: SleepSnapshotFrame, preferExact: boolean): void {
    const config = this.getSleepPresentation();
    const fontFamily = terminalFontStack(config.fontChoice);
    this.sleepScreen.dataset.terminalPosition = config.terminalPosition;
    if (preferExact && frame.exactTypography) {
      this.lastSleepRowHeightPx = frame.exactTypography.rowHeightPx;
      this.sleepSheet.setCellTypography(this.sleepToken, {
        fontFamily,
        fontSizePx: frame.exactTypography.fontSizePx,
        rowHeightPx: frame.exactTypography.rowHeightPx,
        gridWidthPx: frame.exactTypography.gridWidthPx,
        padX: frame.exactTypography.padX,
        padY: frame.exactTypography.padY,
      });
      return;
    }
    const width = this.sleepSurface.clientWidth;
    const height = this.sleepSurface.clientHeight;
    if (!(width > 0) || !(height > 0)) return;
    const fontMode = config.resolveFontMode ? config.resolveFontMode(this) : Object.freeze({ kind: "fit" as const, fit: "both" as const });
    const fitted = resolveFittedPaneTypography({
      containerWidth: width,
      containerHeight: height,
      cols: frame.cols,
      rows: frame.rows,
      fontFamily,
      fontMode,
      basePadX: 8,
      basePadY: 8,
    });
    this.lastSleepRowHeightPx = fitted.rowHeightPx;
    this.sleepSheet.setCellTypography(this.sleepToken, {
      fontFamily,
      fontSizePx: fitted.fontSizePx,
      rowHeightPx: fitted.rowHeightPx,
      gridWidthPx: fitted.gridWidthPx,
      padX: fitted.padX,
      padY: fitted.padY,
    });
  }

  refitSleepingTypography(invalidateExact = true): void {
    if (!this.showsSleepSurface()) return;
    const frame = this.activeSleepFrame();
    if (!frame) return;
    const wasAtBottom = this.sleepScreen.scrollHeight - this.sleepScreen.clientHeight - this.sleepScreen.scrollTop <= 2;
    if (invalidateExact) this.exactTypographyValid = false;
    this.applySleepingTypography(frame, this.exactTypographyValid);
    if (wasAtBottom) this.sleepScreen.scrollTop = this.sleepScreen.scrollHeight;
  }

  private ensureSleepResizeObserver(): void {
    if (this.sleepResizeObserver || typeof ResizeObserver === "undefined") return;
    this.sleepResizeObserver = new ResizeObserver(() => {
      if (!this.showsSleepSurface() || !this.lastRenderedSleepFrame) return;
      const w = this.sleepSurface.clientWidth;
      const h = this.sleepSurface.clientHeight;
      if (w === this.sleepBoxWidth && h === this.sleepBoxHeight) return;
      this.sleepBoxWidth = w;
      this.sleepBoxHeight = h;
      this.exactTypographyValid = false;
      if (this.sleepRefitFrame !== undefined) return;
      this.sleepRefitFrame = requestAnimationFrame(() => {
        this.sleepRefitFrame = undefined;
        if (!this.showsSleepSurface()) return;
        const frame = this.activeSleepFrame();
        if (!frame) return;
        const wasAtBottom = this.sleepScreen.scrollHeight - this.sleepScreen.clientHeight - this.sleepScreen.scrollTop <= 2;
        this.applySleepingTypography(frame, false);
        if (wasAtBottom) this.sleepScreen.scrollTop = this.sleepScreen.scrollHeight;
      });
    });
    this.sleepResizeObserver.observe(this.sleepSurface);
  }

  private stopSleepResizeObserver(): void {
    if (this.sleepRefitFrame !== undefined) {
      cancelAnimationFrame(this.sleepRefitFrame);
      this.sleepRefitFrame = undefined;
    }
    this.sleepResizeObserver?.disconnect();
    this.sleepResizeObserver = undefined;
  }

  dispose(): void {
    this.closeTabsMenu(false);
    this.stopTabsResizeObserver();
    this.stopSleepResizeObserver();
    this.sleepSheet.release(this.sleepToken);
  }

  setTakeoverStatus(state: TakeoverUIState): void {
    // Keep Stop and Cancel reachable while checking our own stale lease.
    if (this.reclaiming !== (state.status === "reclaiming")) {
      this.reclaiming = state.status === "reclaiming";
      this.syncSurfaceVisibility();
    }
    const button = this.actions.querySelector<HTMLButtonElement>('.ws-cell__action[data-ws-affordance="take_control"]');
    if (!button) return;
    if (state.status === "pending") {
      button.disabled = true;
      button.textContent = "Taking control…";
      button.dataset.wsTakeoverState = "pending";
      return;
    }
    button.disabled = false;
    if (state.status === "failed") {
      const code = boundedUnifiedReason(state.code ?? "takeover_unavailable");
      button.textContent = `Takeover unavailable · ${code}`;
      button.dataset.wsTakeoverState = "failed";
      return;
    }
    button.textContent = AFFORDANCE_LABEL.take_control;
    delete button.dataset.wsTakeoverState;
  }

  private action(affordance: PaneAffordance): HTMLElement {
    if (affordance === "dashboard") {
      const link = element("a", "ws-cell__action", AFFORDANCE_LABEL.dashboard);
      link.href = "/";
      link.dataset.wsAffordance = affordance;
      return link;
    }
    const button = element("button", "ws-cell__action", AFFORDANCE_LABEL[affordance]);
    button.type = "button";
    button.dataset.wsAffordance = affordance;
    button.addEventListener("click", (event) => {
      if ((affordance === "adopt" || affordance === "create") && !event.isTrusted) return;
      this.onAffordance(this, affordance);
    });
    return button;
  }
}

// --- Dividers and pane docking drags.

type DragState = { pointerId: number; path: NodePath; divider: number; dividerElement: HTMLElement; before: HTMLElement; after: HTMLElement; size: number; moved: boolean };
type PaneDragState = {
  pointerId: number;
  kind: "slot" | "tab";
  fromKey: string;
  memberKey?: string;
  startX: number;
  startY: number;
  active: boolean;
  targetKey?: string;
  zone?: DockZone;
  reorderBeforeKey?: string;
  reorderActive?: boolean;
};

// --- The view.

export class WorkspaceLayoutView {
  private readonly root = element("div", "ws-root");
  private readonly cells = new Map<string, CellView>();
  private readonly parked = new Map<string, CellView>();
  private readonly splits = new Map<string, HTMLElement>();
  private current: WorkspaceNode;
  private drag: DragState | undefined;
  private paneDrag: PaneDragState | undefined;
  private lastPaneDragEndedAt = 0;
  // The presentation renderer stays interactive by default for its standalone
  // harness/API. WorkspacePage configures desktop/coarse posture explicitly.
  private editing = true;
  private dividersInteractive = true;
  private dockingEnabled = false;
  private disabledSplits: ReadonlySet<string> = new Set();
  private zoomed?: string;
  private readonly handlers: WorkspaceLayoutHandlers;
  private readonly sleepSheet: SleepStyleSheet;
  private sleepPresentation: SleepPresentationConfig = Object.freeze({
    themeId: "default",
    fontChoice: DEFAULT_TERMINAL_FONT,
    defaultFontSize: null,
    terminalPosition: DEFAULT_TERMINAL_POSITION,
  });
  private readonly onWindowPointerMove = (event: PointerEvent): void => this.movePaneDrag(event);
  private readonly onWindowPointerUp = (event: PointerEvent): void => this.finishPaneDrag(event, true);
  private readonly onWindowPointerCancel = (event: PointerEvent): void => this.finishPaneDrag(event, false);
  private readonly onWindowKeyDown = (event: KeyboardEvent): void => {
    if (this.paneDrag && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.cancelPaneDrag();
    }
  };

  constructor(private readonly host: HTMLElement, tree: WorkspaceNode, handlers: WorkspaceLayoutHandlers = {}) {
    this.handlers = handlers;
    this.sleepSheet = new SleepStyleSheet(host.ownerDocument ?? document, handlers.styleNonce);
    this.current = tree;
    this.root.setAttribute("role", "group");
    this.root.setAttribute("aria-label", "Workspace panes");
    this.root.dataset.wsEditing = "true";
    this.root.dataset.wsDividers = "interactive";
    this.root.dataset.wsDocking = "false";
    this.root.dataset.wsMultiPane = "false";
    host.replaceChildren(this.root);
    this.update(tree);
  }

  setSleepPresentation(config: SleepPresentationConfig): void {
    const prev = this.sleepPresentation;
    this.sleepPresentation = config;
    this.sleepSheet.setTheme(config.themeId);
    const fontOrPosChanged = prev.fontChoice !== config.fontChoice
      || prev.defaultFontSize !== config.defaultFontSize
      || prev.terminalPosition !== config.terminalPosition
      || prev.resolveFontMode !== config.resolveFontMode;
    for (const cell of this.cells.values()) {
      cell.refitSleepingTypography(fontOrPosChanged);
    }
  }

  refitSleepingCells(): void {
    for (const cell of this.cells.values()) {
      cell.refitSleepingTypography(true);
    }
  }

  tree(): WorkspaceNode { return this.current; }
  cell(key: string): WorkspaceCell | undefined { return this.cells.get(key); }
  allCells(): readonly WorkspaceCell[] { return [...this.cells.values()]; }
  zoomedKey(): string | undefined { return this.zoomed; }
  hasParkedCell(key: string): boolean { return this.parked.has(key); }
  parkedKeys(): readonly string[] { return [...this.parked.keys()]; }
  recentlyDraggedPane(): boolean { return Date.now() - this.lastPaneDragEndedAt < 250; }

  setEditing(editing: boolean): void {
    this.editing = editing;
    this.dividersInteractive = editing;
    if (editing && this.zoomed !== undefined) this.setZoomed(undefined);
    if (!editing) this.disabledSplits = new Set();
    this.root.dataset.wsEditing = editing ? "true" : "false";
    this.root.dataset.wsDividers = this.dividersInteractive ? "interactive" : "locked";
    this.syncDividers();
    this.syncDocking();
  }

  setDividersInteractive(interactive: boolean): void {
    this.dividersInteractive = interactive;
    this.root.dataset.wsDividers = interactive ? "interactive" : "locked";
    this.syncDividers();
  }

  setDockingEnabled(enabled: boolean): void {
    this.dockingEnabled = enabled;
    if (!enabled) this.cancelPaneDrag();
    this.syncDocking();
  }

  // Disables specific live split dividers whose structure diverged from a
  // staged draft so dragging an ambiguous seam is impossible.
  setDisabledSplits(paths: ReadonlySet<string>): void {
    this.disabledSplits = new Set(paths);
    this.syncDividers();
  }

  // Presentation-only maximize: hides sibling tracks and dividers with static
  // classes while keeping every mounted cell, socket, and toolbar node intact.
  setZoomed(key: string | undefined): boolean {
    const next = key !== undefined && this.cells.size > 1 && this.cells.has(key) ? key : undefined;
    if (this.zoomed === next) {
      this.applyZoom();
      this.syncDocking();
      return this.zoomed !== undefined;
    }
    if (next !== undefined) this.cancelPaneDrag();
    this.zoomed = next;
    this.applyZoom();
    this.syncDocking();
    return this.zoomed !== undefined;
  }

  private syncDocking(): void {
    const multiPane = this.cells.size > 1;
    const active = this.dockingEnabled && multiPane && this.zoomed === undefined;
    this.root.dataset.wsDocking = active ? "true" : "false";
    this.root.dataset.wsMultiPane = multiPane ? "true" : "false";
  }

  // Starts a pointer-driven 5-zone pane docking drag from either a cell's drag
  // grip or a header pane pill. Captures on the stable `.ws-root` host once
  // pointer movement crosses PANE_DRAG_THRESHOLD_PX so replaceable pills never
  // drop capture mid-drag and plain clicks keep normal activation.
  beginPaneDrag(fromKey: string, event: PointerEvent): void {
    if (!this.dockingEnabled || this.cells.size <= 1 || this.zoomed !== undefined) return;
    if (event.button !== 0 || !event.isPrimary || this.drag !== undefined || this.paneDrag !== undefined) return;
    if (!this.cells.has(fromKey)) return;
    this.paneDrag = {
      pointerId: event.pointerId,
      kind: "slot",
      fromKey,
      startX: event.clientX,
      startY: event.clientY,
      active: false,
    };
    window.addEventListener("pointermove", this.onWindowPointerMove, true);
    window.addEventListener("pointerup", this.onWindowPointerUp, true);
    window.addEventListener("pointercancel", this.onWindowPointerCancel, true);
    window.addEventListener("keydown", this.onWindowKeyDown, true);
  }

  // Starts dragging a single stacked tab (reorder inside its slot strip, move
  // onto another slot's center, or split out onto any slot's edge).
  beginTabDrag(fromSlotKey: SlotKey, memberKey: string, event: PointerEvent): void {
    if (!this.dockingEnabled || this.zoomed !== undefined) return;
    if (event.button !== 0 || !event.isPrimary || event.pointerType === "touch") return;
    if (this.drag !== undefined || this.paneDrag !== undefined) return;
    if (!this.cells.has(fromSlotKey)) return;
    this.paneDrag = {
      pointerId: event.pointerId,
      kind: "tab",
      fromKey: fromSlotKey,
      memberKey,
      startX: event.clientX,
      startY: event.clientY,
      active: false,
    };
    window.addEventListener("pointermove", this.onWindowPointerMove, true);
    window.addEventListener("pointerup", this.onWindowPointerUp, true);
    window.addEventListener("pointercancel", this.onWindowPointerCancel, true);
    window.addEventListener("keydown", this.onWindowKeyDown, true);
  }

  private slotDropAllowed(fromKey: string, targetKey: string, zone: DockZone): boolean {
    if (zone === "center" && this.handlers.canCombineSlots && !this.handlers.canCombineSlots(fromKey, targetKey)) {
      return false;
    }
    return canMoveLeaf(this.current, fromKey, targetKey, zone);
  }

  private tabDropAllowed(fromSlotKey: SlotKey, memberKey: string, targetKey: SlotKey, zone: DockZone): boolean {
    if (this.handlers.canDropTab) return this.handlers.canDropTab(fromSlotKey, memberKey, targetKey, zone);
    return zone !== "center" || fromSlotKey !== targetKey;
  }

  private legalZonesForDrag(drag: PaneDragState, targetKey: SlotKey): readonly DockZone[] {
    if (drag.kind === "slot") {
      if (drag.fromKey === targetKey) return [];
      return legalDockZones(this.current, drag.fromKey, targetKey)
        .filter((zone) => this.slotDropAllowed(drag.fromKey, targetKey, zone));
    }
    if (!drag.memberKey) return [];
    const all: readonly DockZone[] = ["left", "right", "top", "bottom", "center"];
    return all.filter((zone) => this.tabDropAllowed(drag.fromKey, drag.memberKey!, targetKey, zone));
  }

  private dropHintLabel(drag: PaneDragState, target: CellView, zone: DockZone): string {
    const name = target.activeSession.name;
    if (drag.kind === "tab") {
      if (zone === "center") return `Move tab to ${name}`;
      return `Split tab ${zone} of ${name}`;
    }
    if (zone === "center") return `Stack with ${name}`;
    return `Dock ${zone} of ${name}`;
  }

  private movePaneDrag(event: PointerEvent): void {
    const drag = this.paneDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!drag.active) {
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < PANE_DRAG_THRESHOLD_PX) return;
      drag.active = true;
      this.root.dataset.wsDragActive = "true";
      const source = this.cells.get(drag.fromKey);
      if (source && drag.kind === "slot") source.element.dataset.wsDragSource = "true";
      for (const [key, cell] of this.cells) {
        const zones = this.legalZonesForDrag(drag, key);
        if (zones.length > 0) cell.element.dataset.wsLegalZones = zones.join(" ");
      }
      try { this.root.setPointerCapture(drag.pointerId); } catch { /* capture is best-effort for synthetic pointer streams */ }
    }
    event.preventDefault();

    // Check same-slot tab strip reorder first when dragging a single tab.
    if (drag.kind === "tab" && drag.memberKey) {
      const sourceCell = this.cells.get(drag.fromKey);
      if (sourceCell) {
        sourceCell.clearTabDropIndicators();
        const stripRect = sourceCell.tabsContainer().getBoundingClientRect();
        if (
          stripRect.width > 0
          && event.clientX >= stripRect.left - 8
          && event.clientX <= stripRect.right + 8
          && event.clientY >= stripRect.top - 8
          && event.clientY <= stripRect.bottom + 8
        ) {
          if (drag.targetKey) {
            const prior = this.cells.get(drag.targetKey);
            if (prior) {
              delete prior.element.dataset.wsDropZone;
              prior.setDropHint(undefined);
            }
          }
          drag.targetKey = undefined;
          drag.zone = undefined;
          const items = Array.from(sourceCell.tabsContainer().querySelectorAll<HTMLElement>(".ws-cell__tab-item"));
          let beforeKey: string | undefined;
          let markEl: HTMLElement | undefined;
          let markPos: "before" | "after" = "after";
          for (const item of items) {
            const r = item.getBoundingClientRect();
            if (event.clientX < r.left + r.width / 2) {
              beforeKey = item.dataset.wsTabKey;
              markEl = item;
              markPos = "before";
              break;
            }
            markEl = item;
            markPos = "after";
          }
          if (markEl && markEl.dataset.wsTabKey !== drag.memberKey) {
            markEl.dataset.wsTabDrop = markPos;
          }
          drag.reorderActive = true;
          drag.reorderBeforeKey = beforeKey;
          return;
        }
      }
      drag.reorderActive = false;
      drag.reorderBeforeKey = undefined;
    }

    const hit = this.resolveDropTarget(drag, event.clientX, event.clientY);
    if (drag.targetKey === hit?.key && drag.zone === hit?.zone) return;
    if (drag.targetKey) {
      const prior = this.cells.get(drag.targetKey);
      if (prior) {
        delete prior.element.dataset.wsDropZone;
        prior.setDropHint(undefined);
      }
    }
    drag.targetKey = hit?.key;
    drag.zone = hit?.zone;
    if (hit) {
      const target = this.cells.get(hit.key);
      if (target) {
        target.element.dataset.wsDropZone = hit.zone;
        target.setDropHint(this.dropHintLabel(drag, target, hit.zone));
      }
    }
  }

  private resolveDropTarget(drag: PaneDragState, clientX: number, clientY: number): Readonly<{ key: string; zone: DockZone }> | undefined {
    for (const [key, cell] of this.cells) {
      if (drag.kind === "slot" && key === drag.fromKey) continue;
      const rect = cell.element.getBoundingClientRect();
      if (dockZoneAt(rect, clientX, clientY) === undefined) continue;
      const zone = legalDockZoneAt(rect, clientX, clientY, (candidate) => (
        drag.kind === "slot"
          ? this.slotDropAllowed(drag.fromKey, key, candidate)
          : (drag.memberKey !== undefined && this.tabDropAllowed(drag.fromKey, drag.memberKey, key, candidate))
      ));
      return zone && { key, zone };
    }
    return undefined;
  }

  private finishPaneDrag(event: PointerEvent, commit: boolean): void {
    const drag = this.paneDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const { active, kind, fromKey, memberKey, targetKey, zone, reorderActive, reorderBeforeKey } = drag;
    this.cancelPaneDrag();
    if (active) {
      this.lastPaneDragEndedAt = Date.now();
      if (!commit) return;
      if (kind === "tab" && memberKey) {
        if (reorderActive) {
          this.handlers.onTabReorder?.(fromKey, memberKey, reorderBeforeKey);
        } else if (targetKey && zone && this.tabDropAllowed(fromKey, memberKey, targetKey, zone)) {
          this.handlers.onTabDrop?.(fromKey, memberKey, targetKey, zone);
        }
        return;
      }
      if (targetKey && zone && this.slotDropAllowed(fromKey, targetKey, zone)) {
        this.handlers.onPaneDrop?.(fromKey, targetKey, zone);
      }
    }
  }

  cancelPaneDrag(): void {
    const drag = this.paneDrag;
    if (!drag) return;
    this.paneDrag = undefined;
    window.removeEventListener("pointermove", this.onWindowPointerMove, true);
    window.removeEventListener("pointerup", this.onWindowPointerUp, true);
    window.removeEventListener("pointercancel", this.onWindowPointerCancel, true);
    window.removeEventListener("keydown", this.onWindowKeyDown, true);
    delete this.root.dataset.wsDragActive;
    for (const cell of this.cells.values()) {
      delete cell.element.dataset.wsDragSource;
      delete cell.element.dataset.wsDropZone;
      delete cell.element.dataset.wsLegalZones;
      cell.setDropHint(undefined);
      cell.clearTabDropIndicators();
    }
    try {
      if (this.root.hasPointerCapture(drag.pointerId)) this.root.releasePointerCapture(drag.pointerId);
    } catch { /* ignore */ }
  }

  private applyZoom(): void {
    for (const track of Array.from(this.root.querySelectorAll<HTMLElement>(".ws-zoom-hidden"))) {
      track.classList.remove("ws-zoom-hidden");
    }
    for (const cell of this.cells.values()) {
      delete cell.element.dataset.wsZoomed;
      cell.setZoomedState(false);
    }
    const activeKey = this.zoomed;
    const target = activeKey !== undefined && this.cells.size > 1 ? this.cells.get(activeKey) : undefined;
    if (!target) {
      this.zoomed = undefined;
      delete this.root.dataset.wsZoomed;
      return;
    }
    this.root.dataset.wsZoomed = "true";
    target.element.dataset.wsZoomed = "true";
    target.setZoomedState(true);
    let cursor: HTMLElement | null = target.element;
    while (cursor && cursor !== this.root) {
      const parent: HTMLElement | null = cursor.parentElement;
      if (parent) {
        for (const sibling of Array.from(parent.children)) {
          if (sibling instanceof HTMLElement && sibling !== cursor && sibling.classList.contains("ws-track")) {
            sibling.classList.add("ws-zoom-hidden");
          }
        }
      }
      cursor = parent;
    }
  }

  private syncDividers(): void {
    for (const divider of Array.from(this.root.querySelectorAll<HTMLElement>(".ws-divider"))) {
      const splitPath = divider.dataset.wsSplit ?? "";
      const interactive = this.dividersInteractive && !this.disabledSplits.has(splitPath);
      divider.dataset.wsDisabled = interactive ? "false" : "true";
      divider.setAttribute("role", interactive ? "separator" : "presentation");
      divider.tabIndex = interactive ? 0 : -1;
      for (const button of Array.from(divider.querySelectorAll<HTMLButtonElement>(".ws-divider__nudge"))) {
        button.disabled = !interactive;
      }
    }
  }

  // Parks a live cell in a hidden tombstone map without firing onCellRetired so
  // Undo / Revert / workspace switching can restore the exact cell, xterm, and
  // controller with zero recreation. Optional poolKey decouples pool identity
  // (e.g. live incarnationKey) from the departing leaf key.
  parkCell(key: string, poolKey = key): boolean {
    const cell = this.cells.get(key);
    if (!cell) return false;
    this.cells.delete(key);
    cell.element.remove();
    this.parked.set(poolKey, cell);
    if (this.zoomed === key) this.zoomed = undefined;
    this.syncDocking();
    return true;
  }

  // Restores a previously parked cell into the active cells map under nextKey
  // and updates its leaf metadata before update() mounts it back into the tree.
  restoreParkedCell(poolKey: string, nextKey: string, nextLeaf: WorkspaceLeaf): WorkspaceCell | undefined {
    const cell = this.parked.get(poolKey);
    if (!cell || this.cells.has(nextKey)) return undefined;
    this.parked.delete(poolKey);
    cell.setKey(nextKey);
    cell.setLeaf(nextLeaf);
    this.cells.set(nextKey, cell);
    return cell;
  }

  retireParkedCell(key: string): boolean {
    const cell = this.parked.get(key);
    if (!cell) return false;
    this.parked.delete(key);
    cell.dispose();
    this.handlers.onCellRetired?.(cell);
    cell.element.remove();
    return true;
  }

  /** Drops an empty parked cell wrapper after its controller was reparented elsewhere (does not fire onCellRetired). */
  dropParkedCellWrapper(key: string): boolean {
    const cell = this.parked.get(key);
    if (!cell) return false;
    this.parked.delete(key);
    cell.dispose();
    cell.element.remove();
    return true;
  }

  retireAllParked(): void {
    for (const key of Array.from(this.parked.keys())) this.retireParkedCell(key);
  }

  // Re-keys an existing mounted cell in place when a pane that already switched
  // sessions in-place is saved under its new durable selector. Keeps the cell
  // DOM, mounted terminal, and WebSocket intact across the subsequent update().
  rekeyCell(oldKey: string, newKey: string, nextLeaf: WorkspaceLeaf): boolean {
    if (oldKey === newKey || this.cells.has(newKey)) return false;
    const cell = this.cells.get(oldKey);
    if (!cell) return false;
    this.cells.delete(oldKey);
    cell.setKey(newKey);
    cell.setLeaf(nextLeaf);
    this.cells.set(newKey, cell);
    if (this.zoomed === oldKey) this.zoomed = newKey;
    return true;
  }

  // Retires a single mounted cell immediately (disposing its controller via
  // onCellRetired and removing its DOM element) before a workspace transition
  // re-keys surviving cells into destination slots.
  retireCell(key: string): boolean {
    const cell = this.cells.get(key);
    if (!cell) return false;
    cell.dispose();
    this.handlers.onCellRetired?.(cell);
    cell.element.remove();
    this.cells.delete(key);
    if (this.zoomed === key) this.zoomed = undefined;
    return true;
  }

  // Cycle-safe two-phase batch re-key for whole-destination workspace switches:
  // removes all moving old keys first, updates each cell's key and durable
  // leaf, then inserts all new keys. Keeps every surviving cell DOM, xterm
  // instance, and live WebSocket untouched across the subsequent update().
  rekeyCells(moves: readonly Readonly<{ oldKey: string; newKey: string; nextLeaf: WorkspaceLeaf }>[]): void {
    if (moves.length === 0) return;
    const movingOld = new Set(moves.map((move) => move.oldKey));
    const claimedNew = new Set<string>();
    const resolved: Array<{ move: Readonly<{ oldKey: string; newKey: string; nextLeaf: WorkspaceLeaf }>; cell: CellView }> = [];
    for (const move of moves) {
      const cell = this.cells.get(move.oldKey);
      if (!cell) throw new Error(`cannot rekey missing cell ${move.oldKey}`);
      if (claimedNew.has(move.newKey)) throw new Error(`duplicate target cell key ${move.newKey}`);
      if (this.cells.has(move.newKey) && !movingOld.has(move.newKey)) throw new Error(`target cell key ${move.newKey} is occupied`);
      claimedNew.add(move.newKey);
      resolved.push({ move, cell });
    }
    const previousZoomed = this.zoomed;
    let nextZoomed = previousZoomed;
    for (const { move } of resolved) this.cells.delete(move.oldKey);
    for (const { move, cell } of resolved) {
      if (move.oldKey !== move.newKey) cell.setKey(move.newKey);
      cell.setLeaf(move.nextLeaf);
      this.cells.set(move.newKey, cell);
      if (previousZoomed === move.oldKey) nextZoomed = move.newKey;
    }
    this.zoomed = nextZoomed;
  }

  // Keyed reconciliation: a cell whose leaf survives keeps its element (and
  // whatever is mounted in it); split containers and dividers are rebuilt.
  update(tree: WorkspaceNode): void {
    const verdict = validateWorkspaceTree(tree);
    if (!verdict.ok) throw new Error(workspaceRefusalMessage(verdict.refusal));
    this.cancelDividerDrag();
    this.cancelPaneDrag();
    this.current = tree;
    const live = new Set(verdict.value.map((entry) => entry.key));
    for (const [key, cell] of this.cells) {
      if (live.has(key)) continue;
      cell.dispose();
      this.handlers.onCellRetired?.(cell);
      cell.element.remove();
      this.cells.delete(key);
    }
    if (this.zoomed !== undefined && (!this.cells.has(this.zoomed) || this.cells.size <= 1)) {
      this.zoomed = undefined;
    }
    this.splits.clear();
    this.root.replaceChildren(this.build(tree, []));
    this.syncDividers();
    this.applyZoom();
    this.syncDocking();
  }

  destroy(): void {
    this.cancelDividerDrag();
    this.cancelPaneDrag();
    for (const cell of this.cells.values()) {
      cell.dispose();
      this.handlers.onCellRetired?.(cell);
    }
    this.cells.clear();
    this.retireAllParked();
    this.sleepSheet.destroy();
    this.splits.clear();
    this.root.remove();
  }

  private build(node: WorkspaceNode, path: NodePath): HTMLElement {
    if (node.kind === "leaf") {
      const key = JSON.stringify([node.session.realm, node.session.server, node.session.name]);
      let cell = this.cells.get(key);
      if (!cell) {
        const restored = this.parked.get(key);
        if (restored) {
          this.parked.delete(key);
          cell = restored;
          this.cells.set(key, cell);
        } else {
          cell = new CellView(
            key,
            node,
            this.sleepSheet,
            () => this.sleepPresentation,
            (target, affordance) => this.handlers.onAffordance?.(target, affordance),
            (fromKey, event) => this.beginPaneDrag(fromKey, event),
            (targetKey) => this.handlers.onPaneZoom?.(targetKey),
            {
              onSelect: (slotKey, memberKey) => this.handlers.onTabSelect?.(slotKey, memberKey),
              onRemove: (slotKey, memberKey) => this.handlers.onTabRemove?.(slotKey, memberKey),
              onReorder: (slotKey, memberKey, beforeKey) => this.handlers.onTabReorder?.(slotKey, memberKey, beforeKey),
              onTabDragStart: (slotKey, memberKey, event) => this.beginTabDrag(slotKey, memberKey, event),
            },
          );
          this.cells.set(key, cell);
        }
      }
      cell.setLeaf(node);
      cell.element.classList.add("ws-track");
      cell.element.dataset.wsPath = pathLabel(path);
      return cell.element;
    }
    const container = element("div", `ws-split ws-split--${node.direction} ws-track`);
    container.dataset.wsSplit = pathLabel(path);
    this.splits.set(pathLabel(path), container);
    node.children.forEach((child, index) => {
      if (index > 0) container.append(this.divider(node, path, index - 1));
      container.append(this.build(child, [...path, index]));
    });
    this.applyWeights(container, node);
    return container;
  }

  private applyWeights(container: HTMLElement, node: WorkspaceSplit): void {
    const tracks = Array.from(container.children).filter((child): child is HTMLElement => child instanceof HTMLElement && child.classList.contains("ws-track"));
    node.weights.forEach((weight, index) => { const track = tracks[index]; if (track) setWeightClass(track, weight); });
    const normalized = normalizeWeights(node.weights);
    const dividers = Array.from(container.children).filter((child): child is HTMLElement => child instanceof HTMLElement && child.classList.contains("ws-divider"));
    dividers.forEach((divider, index) => {
      const pair = normalized[index] + normalized[index + 1];
      divider.setAttribute("aria-valuenow", String(Math.round((normalized[index] / pair) * 100)));
    });
  }

  private divider(node: WorkspaceSplit, path: NodePath, index: number): HTMLElement {
    const divider = element("div", `ws-divider ws-divider--${node.direction}`);
    const splitPath = pathLabel(path);
    const interactive = this.dividersInteractive && !this.disabledSplits.has(splitPath);
    divider.setAttribute("role", interactive ? "separator" : "presentation");
    divider.setAttribute("aria-orientation", node.direction === "row" ? "vertical" : "horizontal");
    divider.setAttribute("aria-valuemin", "1");
    divider.setAttribute("aria-valuemax", "99");
    divider.setAttribute("aria-label", `Resize panes ${index + 1} and ${index + 2}`);
    divider.tabIndex = interactive ? 0 : -1;
    divider.dataset.wsSplit = splitPath;
    divider.dataset.wsDivider = String(index);
    divider.dataset.wsDisabled = interactive ? "false" : "true";
    const grip = element("div", "ws-divider__grip");
    const shrink = element("button", "ws-divider__nudge", node.direction === "row" ? "◀" : "▲");
    const grow = element("button", "ws-divider__nudge", node.direction === "row" ? "▶" : "▼");
    shrink.type = "button"; grow.type = "button";
    shrink.disabled = !interactive; grow.disabled = !interactive;
    shrink.setAttribute("aria-label", `Shrink pane ${index + 1}`);
    grow.setAttribute("aria-label", `Grow pane ${index + 1}`);
    shrink.dataset.wsNudge = "-1"; grow.dataset.wsNudge = "1";
    shrink.addEventListener("click", () => this.nudge(path, index, -DIVIDER_NUDGE_STEP, "divider_nudge"));
    grow.addEventListener("click", () => this.nudge(path, index, DIVIDER_NUDGE_STEP, "divider_nudge"));
    grip.append(shrink, grow);
    divider.append(grip);
    divider.addEventListener("pointerdown", (event) => this.startDrag(event, divider, path, index));
    divider.addEventListener("pointermove", (event) => this.moveDrag(event));
    divider.addEventListener("pointerup", (event) => this.endDrag(event, divider));
    divider.addEventListener("pointercancel", (event) => this.endDrag(event, divider));
    divider.addEventListener("lostpointercapture", (event) => this.endDrag(event, divider));
    divider.addEventListener("keydown", (event) => {
      if (!this.dividersInteractive || this.disabledSplits.has(splitPath)) return;
      const backward = node.direction === "row" ? "ArrowLeft" : "ArrowUp";
      const forward = node.direction === "row" ? "ArrowRight" : "ArrowDown";
      if (event.key !== backward && event.key !== forward) return;
      event.preventDefault();
      this.nudge(path, index, event.key === backward ? -DIVIDER_NUDGE_STEP : DIVIDER_NUDGE_STEP, "divider_key");
    });
    return divider;
  }

  private startDrag(event: PointerEvent, divider: HTMLElement, path: NodePath, index: number): void {
    if (!this.dividersInteractive || this.disabledSplits.has(pathLabel(path)) || event.button !== 0 || this.drag !== undefined) return;
    if (event.target instanceof HTMLElement && event.target.closest(".ws-divider__nudge")) return;
    const container = this.splits.get(pathLabel(path));
    if (!container) return;
    const tracks = Array.from(container.children).filter((child): child is HTMLElement => child instanceof HTMLElement && child.classList.contains("ws-track"));
    const before = tracks[index]; const after = tracks[index + 1];
    if (!before || !after) return;
    event.preventDefault();
    divider.setPointerCapture(event.pointerId);
    divider.dataset.wsDragging = "true";
    this.drag = { pointerId: event.pointerId, path, divider: index, dividerElement: divider, before, after, size: 8, moved: false };
  }

  private cancelDividerDrag(): void {
    const drag = this.drag;
    if (!drag) return;
    this.drag = undefined;
    delete drag.dividerElement.dataset.wsDragging;
    try {
      if (drag.dividerElement.hasPointerCapture(drag.pointerId)) {
        drag.dividerElement.releasePointerCapture(drag.pointerId);
      }
    } catch { /* ignore */ }
  }

  private moveDrag(event: PointerEvent): void {
    const drag = this.drag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const split = this.findSplit(drag.path);
    if (!split) return;
    const horizontal = split.direction === "row";
    const start = horizontal ? drag.before.getBoundingClientRect().left : drag.before.getBoundingClientRect().top;
    const end = horizontal ? drag.after.getBoundingClientRect().right : drag.after.getBoundingClientRect().bottom;
    const position = horizontal ? event.clientX : event.clientY;
    const extent = end - start - drag.size;
    if (extent <= 0) return;
    const fraction = (position - start - drag.size / 2) / extent;
    const next = dragDivider(this.current, drag.path, drag.divider, fraction);
    if (!next.ok) return;
    drag.moved = true;
    this.commit(next.value, drag.path, "divider_drag", "move");
  }

  private endDrag(event: PointerEvent, divider: HTMLElement): void {
    const drag = this.drag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    this.drag = undefined;
    delete divider.dataset.wsDragging;
    if (divider.hasPointerCapture(event.pointerId)) divider.releasePointerCapture(event.pointerId);
    if (drag.moved) {
      const split = this.findSplit(drag.path);
      const change: WorkspaceWeightChange | undefined = split
        ? Object.freeze({
          path: Object.freeze([...drag.path]),
          direction: split.direction,
          childSignatures: splitChildSignatures(split),
          weights: Object.freeze([...split.weights]),
        })
        : undefined;
      this.handlers.onTreeChange?.(this.current, "divider_drag", change, "commit");
    }
  }

  private nudge(path: NodePath, index: number, delta: number, cause: "divider_nudge" | "divider_key"): void {
    if (!this.dividersInteractive || this.disabledSplits.has(pathLabel(path))) return;
    const next = nudgeDivider(this.current, path, index, delta);
    if (!next.ok) return;
    this.commit(next.value, path, cause, "commit");
  }

  private findSplit(path: NodePath): WorkspaceSplit | undefined {
    let node: WorkspaceNode | undefined = this.current;
    for (const step of path) { if (!node || node.kind !== "split") return undefined; node = node.children[step]; }
    return node?.kind === "split" ? node : undefined;
  }

  // Weight changes are applied in place (class swap on the split's tracks); no
  // cell is rebuilt, so a mounted terminal only sees its cell's box change.
  private commit(tree: WorkspaceNode, path: NodePath, cause: "divider_drag" | "divider_nudge" | "divider_key", phase: WorkspaceTreeChangePhase): void {
    this.current = tree;
    const split = this.findSplit(path);
    const container = this.splits.get(pathLabel(path));
    if (split && container) this.applyWeights(container, split);
    const change: WorkspaceWeightChange | undefined = split
      ? Object.freeze({
        path: Object.freeze([...path]),
        direction: split.direction,
        childSignatures: splitChildSignatures(split),
        weights: Object.freeze([...split.weights]),
      })
      : undefined;
    this.handlers.onTreeChange?.(tree, cause, change, phase);
  }
}

// --- Honest phone-class state: the workspace name, the
// notice, and one link per leaf to open that leaf as a single terminal — the
// href is the same unified terminal URL the dashboard row renders, minted by
// the caller from its inventory snapshot. Zero cells, zero transports.
import { PHONE_STATE_NOTICE } from "./workspace_posture";
export { PHONE_STATE_NOTICE };
export type PhoneStackedMember = Readonly<{
  session: SessionSelector;
  href?: string;
  state: PaneState;
}>;
export type PhoneLeafEntry = Readonly<{
  leaf: WorkspaceLeaf;
  href?: string;
  state: PaneState;
  stackedMembers?: readonly PhoneStackedMember[];
}>;

export function renderWorkspacePhoneState(host: HTMLElement, name: string, leaves: readonly PhoneLeafEntry[]): void {
  const panel = element("section", "ws-phone");
  panel.setAttribute("aria-label", `Workspace ${name}`);
  panel.dataset.wsPosture = "phone";
  const extraCount = leaves.reduce((sum, entry) => sum + (entry.stackedMembers?.length ?? 0), 0);
  const summaryText = extraCount > 0
    ? `${leaves.length} ${leaves.length === 1 ? "pane" : "panes"} (${leaves.length + extraCount} sessions) in this workspace`
    : `${leaves.length} ${leaves.length === 1 ? "pane" : "panes"} in this workspace`;
  const summary = element("p", "ws-phone__summary", summaryText);
  panel.append(element("p", "ws-phone__eyebrow", "Workspace"), element("h1", "ws-phone__title", name), summary, element("p", "ws-phone__notice", PHONE_STATE_NOTICE));
  const list = element("ul", "ws-phone__leaves");
  leaves.forEach((entry, index) => {
    const item = element("li", "ws-phone__leaf");
    const { session } = entry.leaf;
    item.dataset.wsSession = session.name;
    item.dataset.wsPaneIndex = String(index + 1);
    const num = element("span", "ws-phone__leaf-index", String(index + 1));
    num.setAttribute("aria-hidden", "true");
    item.append(num, element("span", "ws-phone__leaf-name", session.name), element("span", "ws-phone__leaf-scope", `${session.realm} · ${session.server}`));
    const rendered = paneStateCopy(entry.state);
    item.dataset.wsState = entry.state.kind;
    item.append(element("span", "ws-phone__leaf-state", rendered.badge));
    if (entry.href !== undefined) {
      const link = element("a", "ws-phone__leaf-link", "Open as a single terminal");
      link.href = entry.href;
      link.setAttribute("aria-label", `Open pane ${index + 1}: ${session.name} as a single terminal`);
      item.append(link);
    }
    if (entry.stackedMembers && entry.stackedMembers.length > 0) {
      const stackList = element("ul", "ws-phone__stack");
      stackList.setAttribute("aria-label", `Stacked tabs in pane ${index + 1}`);
      for (const extra of entry.stackedMembers) {
        const sub = element("li", "ws-phone__stack-member");
        sub.dataset.wsSession = extra.session.name;
        const subCopy = paneStateCopy(extra.state);
        sub.dataset.wsState = extra.state.kind;
        sub.append(
          element("span", "ws-phone__leaf-name", extra.session.name),
          element("span", "ws-phone__leaf-scope", `${extra.session.realm} · ${extra.session.server}`),
          element("span", "ws-phone__leaf-state", subCopy.badge),
        );
        if (extra.href !== undefined) {
          const link = element("a", "ws-phone__leaf-link", "Open as a single terminal");
          link.href = extra.href;
          link.setAttribute("aria-label", `Open stacked tab ${extra.session.name} as a single terminal`);
          sub.append(link);
        }
        stackList.append(sub);
      }
      item.append(stackList);
    }
    list.append(item);
  });
  const dashboard = element("a", "ws-phone__dashboard", "Dashboard");
  dashboard.href = "/";
  panel.append(list, dashboard);
  host.replaceChildren(panel);
}

// --- Workspace-level failure: full surface, a sentence, the code,
// and a way back to the dashboard.
export type WorkspaceUnavailableNotice = Readonly<{ headline: string; detail: string; code?: string }>;

export function renderWorkspaceUnavailable(host: HTMLElement, notice: WorkspaceUnavailableNotice): void {
  const panel = element("section", "ws-unavailable");
  panel.setAttribute("role", "alert");
  panel.dataset.wsUnavailable = notice.code ?? "unavailable";
  panel.append(element("h1", "ws-unavailable__headline", notice.headline), element("p", "ws-unavailable__detail", notice.detail));
  if (notice.code !== undefined) panel.append(element("p", "ws-unavailable__code", notice.code));
  const dashboard = element("a", "ws-unavailable__dashboard", "Dashboard");
  dashboard.href = "/";
  panel.append(dashboard);
  host.replaceChildren(panel);
}

export function workspaceRefusalNotice(refusal: WorkspaceRefusal): WorkspaceUnavailableNotice {
  return Object.freeze({ headline: "This workspace cannot be opened", detail: workspaceRefusalMessage(refusal), code: refusal.code });
}

export { leafEntries };
