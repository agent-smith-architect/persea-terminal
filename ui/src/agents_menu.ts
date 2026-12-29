import {
  isAgentOccupantEnabled,
  isAgentProviderEnabled,
  isAgentVisibleInAgentsView,
  readAgentPreferences,
  subscribeAgentPreferences,
  type AgentPreferences,
} from "./agent_preferences";
import {
  agentDisplayTitle,
  agentProviderDescriptor,
  isSubagentRole,
  presentAgentState,
  sessionMatchesAgentSearch,
} from "./agent_catalog";
import {
  buildSavedWorkspaceIdsIndex,
  groupAgentsByWorkspace,
  savedWorkspaceGroupSpecs,
  type AgentGroupCurrentWorkspace,
  type AgentGroupableItem,
  groupQuickShellAgents,
  type AgentWorkspaceGroup,
} from "./agent_groups";
import {
  isEphemeralAgent,
  quickShellPlace,
  workspaceIdOfScope,
  type AgentTerminal,
  type EphemeralAgent,
  type QuickShellPlace,
} from "./ephemeral_agents";
import {
  AGENT_PATCHED_EVENT,
  fetchAgentSessionDetail,
  fetchAgentSessions,
  filterPastAgentRecords,
  type AgentRegistryRecord,
} from "./agent_registry_client";
import { hideHeaderMenu, showHeaderMenu } from "./header_menu_layer";
import {
  createAgentEditForm,
  type AgentEditDraft,
  type AgentEditFormHandle,
  type AgentParentOption,
} from "./agent_edit_form";
import {
  agentShortcutHint,
  createAgentRow,
  createPastAgentRow,
  renderAgentGroupHead,
  type AgentInsertTarget,
  type AgentPaneState,
  type AgentRefInsertResult,
  type AgentRowHandle,
  type AgentRowModel,
  type PastAgentRowHandle,
  type PastAgentRowModel,
} from "./agent_row";
import { reconcileChildren } from "./dashboard_dom";
import type { DashboardSession } from "./dashboard";
import { readScrollbackRows } from "./scrollback_preferences";
import { unifiedAdoptURL } from "./terminal_adopt_url";
import type { WorkspaceRecord } from "./workspace_api";
import { workspaceURL } from "./workspace_url";
import { arrowRightIcon, chevronDownIcon, refreshIcon } from "./workspace_icons";

export type AgentsMenuHostKind = "workspace" | "standalone";

export type AgentsMenuSummary = Readonly<{
  total: number;
  subagentCount: number;
  attention: boolean;
  attentionCount: number;
  visible: boolean;
}>;

export type AgentsMenuPreviewTarget = Readonly<{
  scope: string;
  /** Set when it is in another saved workspace. */
  workspaceId?: string;
  /** It runs in a quick shell, not in a pane. */
  quickShell?: true;
}>;

/** The quick shells that run an agent, and how this page opens one. */
export type AgentsMenuQuickShells = Readonly<{
  agents: () => readonly EphemeralAgent[];
  /** The scope that this page gives its quick shells. */
  scope: () => string | undefined;
  /** The quick shell on screen, if there is one. */
  shown: () => string | undefined;
  open: (agent: EphemeralAgent, keep: boolean) => void;
}>;

export type AgentsMenuOptions = Readonly<{
  doc?: Document;
  win?: Window;
  host: AgentsMenuHostKind;
  id?: string;
  trigger: HTMLButtonElement;
  getSessions: () => readonly DashboardSession[];
  quickShells?: AgentsMenuQuickShells;
  getInventoryAgeMs: () => number;
  getCurrentWorkspace?: () => AgentGroupCurrentWorkspace | undefined;
  getSavedWorkspaces: () => readonly WorkspaceRecord[];
  getActiveDraftScope?: () => string | null;
  getCurrentDraftScope?: () => string | null;
  getPaneState?: (scope: string) => AgentPaneState | undefined;
  getFinishedKeys?: () => ReadonlySet<string>;
  onJumpNextAttention?: () => void;
  isSelectable?: (session: DashboardSession) => boolean;
  onRefresh: () => Promise<boolean>;
  onOpenWorkspace?: (record: WorkspaceRecord, focusDraftScope: string) => void;
  onFocusCurrentPane?: (session: DashboardSession) => void;
  onSelectSession?: (session: DashboardSession) => void;
  onInsertRef?: (text: string, session?: AgentTerminal, expectedScope?: string) => AgentRefInsertResult;
  canInsertRef?: () => boolean;
  insertDisabledTitle?: () => string | undefined;
  getDestinationRealm?: () => string | undefined;
  getInsertTarget?: () => AgentInsertTarget | undefined;
  onActivatePastTerminal?: (record: AgentRegistryRecord, event: MouseEvent) => void;
  onAgentPatched?: (record: AgentRegistryRecord) => void;
  onPreviewTarget?: (target?: AgentsMenuPreviewTarget) => void;
  onOpenAllAgents?: (query?: string) => void;
  onOpenLineage?: (handle: string) => void;
  onOpenAgentSettings?: () => void;
  onBeforeOpen?: () => void;
  onOpenChange?: (open: boolean) => void;
  onVisibilityChange?: (summary: AgentsMenuSummary) => void;
}>;

const OPEN_REVALIDATE_MIN_AGE_MS = 2_000;
const OPEN_POLL_INTERVAL_MS = 5_000;
const HOVER_PREVIEW_SETTLE_MS = 60;
const PAGE_JUMP_ROWS = 8;
const PAST_EXPANDED_STORAGE_KEY = "persea-terminal.agents-menu.past-expanded.v1";
const PAST_RECENT_WINDOW_SEC = 24 * 3600;
const PAST_RECENT_LIMIT = 3;
const PAST_SEARCH_LIMIT = 10;

type NavEntry =
  | Readonly<{ kind: "live"; key: string; handle: AgentRowHandle<AgentTerminal>; scope: string }>
  | Readonly<{ kind: "past"; key: string; handle: PastAgentRowHandle; record: AgentRegistryRecord; canNavigate: boolean }>;

function readPastExpandedPref(storage: Storage | undefined, fallback: boolean): boolean {
  if (!storage) return fallback;
  try {
    const raw = storage.getItem(PAST_EXPANDED_STORAGE_KEY);
    if (raw === "true") return true;
    if (raw === "false") return false;
  } catch { /* ignore storage refusal */ }
  return fallback;
}

function writePastExpandedPref(storage: Storage | undefined, expanded: boolean): void {
  if (!storage) return;
  try {
    storage.setItem(PAST_EXPANDED_STORAGE_KEY, expanded ? "true" : "false");
  } catch { /* ignore storage refusal */ }
}

/** The running session that holds a past agent's last terminal, never another one that reuses its name. */
export function findLiveSessionForPastRecord(
  record: AgentRegistryRecord,
  sessions: readonly DashboardSession[],
): DashboardSession | undefined {
  const last = record.terminals[0];
  if (!last || !last.alive) return undefined;
  if (last.draftScope) {
    return sessions.find((s) => s.draftScope === last.draftScope);
  }
  return sessions.find((s) => s.realm === last.realm && s.server === last.server && s.name === last.name);
}

function filterPastAgents(
  records: readonly AgentRegistryRecord[],
  prefs: AgentPreferences,
  showSubagents: boolean,
  query: string,
  nowMs: number,
): readonly AgentRegistryRecord[] {
  const nowSec = Math.floor(nowMs / 1000);
  const trimmed = query.trim();
  const isSearching = trimmed !== "";
  const pool = isSearching
    ? records
    : records.filter((r) => (r.endedAt ?? 0) > 0 && (nowSec - (r.endedAt ?? 0)) <= PAST_RECENT_WINDOW_SEC);
  return filterPastAgentRecords(pool, {
    isProviderEnabled: (kind) => isAgentProviderEnabled(kind, prefs),
    showSubagents,
    query: trimmed,
    maxItems: isSearching ? PAST_SEARCH_LIMIT : PAST_RECENT_LIMIT,
  }).visible;
}

let agentsMenuSerial = 0;

function isOpenableSession(session: DashboardSession): boolean {
  return session.unified === undefined
    || session.unified.state === "open"
    || session.unified.state === "adoptable";
}

function buildRowId(menuId: string, scope: string, index: number): string {
  const safe = scope.replace(/[^A-Za-z0-9_-]/g, "").slice(-16);
  return `${menuId}-row-${index}-${safe || "item"}`;
}

export class AgentsMenu {
  readonly element: HTMLElement;
  private readonly doc: Document;
  private readonly win: Window;
  private readonly menuId: string;
  private readonly trigger: HTMLButtonElement;
  private invoker?: HTMLElement;
  private readonly search: HTMLInputElement;
  private readonly nextAttnBtn: HTMLButtonElement;
  private readonly subagentsBtn: HTMLButtonElement;
  private readonly subagentsCountEl: HTMLSpanElement;
  private readonly refreshBtn: HTMLButtonElement;
  private readonly statusEl: HTMLParagraphElement;
  private readonly listEl: HTMLDivElement;
  private readonly liveEl: HTMLDivElement;

  private readonly rows = new Map<string, AgentRowHandle<AgentTerminal>>();
  private readonly pastRows = new Map<string, PastAgentRowHandle>();
  private readonly groupEls = new Map<string, HTMLElement>();
  private readonly groupHeadEls = new Map<string, HTMLDivElement>();
  private readonly groupSubdividerEls = new Map<string, HTMLDivElement>();
  private readonly rowGroupByScope = new Map<string, AgentWorkspaceGroup<AgentGroupableItem>>();
  private readonly previewTargetByNavKey = new Map<string, AgentsMenuPreviewTarget>();
  private readonly lastHandleByScope = new Map<string, string>();
  private readonly editDrafts = new Map<string, AgentEditDraft>();
  private readonly patchedRecords = new Map<string, AgentRegistryRecord>();
  private orderedScopes: string[] = [];
  private orderedNavEntries: NavEntry[] = [];
  private searchHistoryBtnEl?: HTMLButtonElement;
  private pastSectionEl?: HTMLElement;
  private pastToggleBtn?: HTMLButtonElement;
  private pastToggleLabelEl?: HTMLSpanElement;
  private pastToggleCountEl?: HTMLSpanElement;
  private pastRowsHostEl?: HTMLDivElement;

  private editingHandle?: string;
  private editingRealm?: string;
  private editingForm?: AgentEditFormHandle;
  private editDetailAbort?: AbortController;
  private openPollTimer?: ReturnType<typeof setInterval>;

  private hoverPreviewTimer?: ReturnType<typeof setTimeout>;
  private hoverNavKey?: string;
  private lastHoverPointerX = Number.NaN;
  private lastHoverPointerY = Number.NaN;
  private lastEmittedPreviewKey = "";
  private readonly onWinBlurClearPreview: () => void;
  private readonly onDocVisibilityClearPreview: () => void;

  private prefs: AgentPreferences;
  private subagentsOverride?: boolean;
  private pinnedOrder?: ReadonlyMap<string, number>;
  private activeNavKey?: string;
  private keyboardActive = false;
  private openState = false;
  private disposed = false;
  private inflightRefresh?: Promise<void>;
  private refreshFailed = false;
  private pastAgents: readonly AgentRegistryRecord[] = [];
  private pastAgentsFetchedAtMs = 0;
  private pastAgentsAbort?: AbortController;
  private pastAgentsInflight?: Promise<void>;
  private pastExpanded: boolean;
  private pastSearchCollapsed = false;
  private lastSummaryKey = "";
  private lastEmptyKey = "";
  private readonly unsubscribePrefs: () => void;
  private readonly onGlobalAgentPatched: (event: Event) => void;

  constructor(private readonly options: AgentsMenuOptions) {
    this.doc = options.doc ?? document;
    this.win = options.win ?? window;
    this.menuId = options.id ?? `persea-agents-menu-${++agentsMenuSerial}`;
    this.trigger = options.trigger;
    this.prefs = readAgentPreferences(this.win.localStorage);
    let storage: Storage | undefined;
    try { storage = this.win.localStorage; } catch { storage = undefined; }
    this.pastExpanded = readPastExpandedPref(storage, true);

    const root = this.doc.createElement("section");
    root.className = "persea-agents-menu persea-agent-surface";
    root.id = this.menuId;
    root.tabIndex = -1;
    root.hidden = true;
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-label", "Agent sessions");

    const bar = this.doc.createElement("div");
    bar.className = "persea-agents-menu__bar";

    const search = this.doc.createElement("input");
    search.className = "persea-agents-menu__search";
    search.type = "search";
    search.placeholder = "Filter agents";
    search.autocomplete = "off";
    search.setAttribute("aria-label", "Filter agents");
    search.setAttribute("aria-controls", `${this.menuId}-list`);

    const nextAttnBtn = this.doc.createElement("button");
    nextAttnBtn.type = "button";
    nextAttnBtn.className = "persea-agents-menu__next-attn";
    nextAttnBtn.hidden = true;
    nextAttnBtn.title = "Jump to next waiting agent (Alt+Shift+F6, then J)";
    nextAttnBtn.setAttribute("aria-label", "Jump to next agent needing attention");
    nextAttnBtn.textContent = "Next waiting";

    const subagentsBtn = this.doc.createElement("button");
    subagentsBtn.type = "button";
    subagentsBtn.className = "persea-agents-menu__subagents";
    subagentsBtn.hidden = true;
    subagentsBtn.setAttribute("aria-pressed", "false");
    const subagentsLabel = this.doc.createTextNode("Sub-agents");
    const subagentsCountEl = this.doc.createElement("span");
    subagentsCountEl.className = "persea-pill";
    subagentsBtn.append(subagentsLabel, subagentsCountEl);

    const refreshBtn = this.doc.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.className = "persea-agents-menu__refresh";
    refreshBtn.setAttribute("aria-label", "Refresh agent sessions");
    refreshBtn.title = "Refresh";
    refreshBtn.append(refreshIcon(undefined, this.doc));

    bar.append(search, nextAttnBtn, subagentsBtn, refreshBtn);

    const statusEl = this.doc.createElement("p");
    statusEl.className = "persea-agents-menu__status";
    statusEl.setAttribute("role", "status");
    statusEl.setAttribute("aria-live", "polite");

    const listEl = this.doc.createElement("div");
    listEl.className = "persea-agents-menu__list";
    listEl.id = `${this.menuId}-list`;
    listEl.setAttribute("aria-label", "Agent sessions");

    const footEl = this.doc.createElement("div");
    footEl.className = "persea-agents-menu__foot";
    const allLink = this.doc.createElement("button");
    allLink.type = "button";
    allLink.className = "persea-agents-menu__all-link";
    allLink.append(this.doc.createTextNode("All agents & history "), arrowRightIcon(undefined, this.doc));
    allLink.addEventListener("click", () => {
      if (this.disposed) return;
      this.close(false);
      if (this.options.onOpenAllAgents) {
        this.options.onOpenAllAgents();
      } else {
        this.win.location.assign("/#section=agents");
      }
    });
    const footHint = this.doc.createElement("span");
    footHint.className = "persea-agents-menu__foot-hint";
    footHint.textContent = agentShortcutHint(true);
    footEl.append(allLink);
    if (this.options.onOpenAgentSettings) {
      const configure = this.doc.createElement("button");
      configure.type = "button";
      configure.className = "persea-agents-menu__configure";
      configure.textContent = "Configure\u2026";
      configure.title = "Agent settings";
      configure.addEventListener("click", () => {
        if (this.disposed) return;
        this.close(false);
        this.options.onOpenAgentSettings?.();
      });
      footEl.append(configure);
    }
    footEl.append(footHint);

    const liveEl = this.doc.createElement("div");
    liveEl.className = "persea-agents-menu__live";
    liveEl.setAttribute("role", "status");
    liveEl.setAttribute("aria-live", "polite");

    root.append(bar, statusEl, listEl, footEl, liveEl);

    this.element = root;
    this.search = search;
    this.nextAttnBtn = nextAttnBtn;
    this.subagentsBtn = subagentsBtn;
    this.subagentsCountEl = subagentsCountEl;
    this.refreshBtn = refreshBtn;
    this.statusEl = statusEl;
    this.listEl = listEl;
    this.liveEl = liveEl;

    this.trigger.setAttribute("aria-haspopup", "dialog");
    this.trigger.setAttribute("aria-expanded", "false");
    this.trigger.setAttribute("aria-controls", this.menuId);

    search.addEventListener("input", () => {
      this.activeNavKey = undefined;
      this.keyboardActive = false;
      this.clearHoverPreview(true);
      if (this.search.value.trim() === "") this.pastSearchCollapsed = false;
      this.render();
    });
    search.addEventListener("pointerenter", (event) => {
      if (event.pointerType === "mouse") this.clearHoverPreview(true);
    });
    search.addEventListener("blur", (event) => {
      const next = event.relatedTarget;
      if (next instanceof Node && this.element.contains(next)) return;
      this.keyboardActive = false;
      this.syncActiveRowDom(false);
    });
    listEl.addEventListener("pointerover", (event) => {
      if (!this.openState || this.disposed || event.pointerType !== "mouse") return;
      // Ignore synthetic pointerover caused by scroll or 5s re-renders when
      // the pointer itself has not moved.
      if (event.clientX === this.lastHoverPointerX && event.clientY === this.lastHoverPointerY) return;
      this.lastHoverPointerX = event.clientX;
      this.lastHoverPointerY = event.clientY;
      const target = event.target instanceof Element ? event.target : null;
      const row = target?.closest<HTMLElement>(".persea-agent-row") ?? null;
      const navKey = this.rowNavKey(row);
      if (!navKey) {
        this.clearHoverPreview(true);
        return;
      }
      this.scheduleHoverPreview(navKey);
    });
    listEl.addEventListener("pointerleave", (event) => {
      if (event.pointerType !== "mouse") return;
      this.lastHoverPointerX = Number.NaN;
      this.lastHoverPointerY = Number.NaN;
      this.clearHoverPreview(false);
    });
    nextAttnBtn.addEventListener("click", () => {
      if (this.disposed || !this.options.onJumpNextAttention) return;
      this.close(false);
      this.options.onJumpNextAttention();
    });
    subagentsBtn.addEventListener("click", () => {
      if (this.disposed) return;
      const current = this.effectiveShowSubagents();
      this.subagentsOverride = !current;
      this.render();
    });
    refreshBtn.addEventListener("click", () => {
      if (this.disposed) return;
      this.pinnedOrder = undefined;
      void this.refresh(false);
    });
    root.addEventListener("focusin", (event) => {
      const target = event.target;
      if (target instanceof Element && target.closest(".persea-agent-edit")) return;
      const row = target instanceof Element ? target.closest<HTMLElement>(".persea-agent-row") : null;
      const scope = row?.dataset.sessionScope;
      const pastHandle = row?.dataset.agentHandle;
      if (scope && this.rows.has(scope)) {
        this.activeNavKey = scope;
        this.keyboardActive = true;
        this.cancelHoverTimer();
        this.hoverNavKey = undefined;
        this.syncActiveRowDom(false);
      } else if (pastHandle && this.pastRows.has(pastHandle)) {
        this.activeNavKey = `past:${pastHandle}`;
        this.keyboardActive = true;
        this.cancelHoverTimer();
        this.hoverNavKey = undefined;
        this.syncActiveRowDom(false);
      } else if (target === this.search) {
        this.activeNavKey = undefined;
        this.keyboardActive = false;
        this.clearHoverPreview(true);
        this.syncActiveRowDom(false);
      }
    });
    root.addEventListener("keydown", (event) => this.handleKeyDown(event));

    this.onWinBlurClearPreview = () => {
      if (this.openState && !this.disposed) this.clearHoverPreview(true);
    };
    this.onDocVisibilityClearPreview = () => {
      if (this.doc.visibilityState === "hidden" && !this.disposed) this.clearHoverPreview(true);
    };
    this.win.addEventListener("blur", this.onWinBlurClearPreview);
    this.doc.addEventListener("visibilitychange", this.onDocVisibilityClearPreview);

    this.onGlobalAgentPatched = (event: Event) => {
      if (this.disposed) return;
      const detail = (event as CustomEvent<AgentRegistryRecord>).detail;
      if (!detail || !detail.handle) return;
      this.applyPatchedRecord(detail, false);
    };
    this.win.addEventListener(AGENT_PATCHED_EVENT, this.onGlobalAgentPatched);

    this.unsubscribePrefs = subscribeAgentPreferences((next) => {
      if (this.disposed) return;
      if (next.showSubagents !== this.prefs.showSubagents) {
        this.subagentsOverride = undefined;
      }
      this.prefs = next;
      if (!next.enabled && this.openState) {
        this.close(false);
      }
      this.sync();
    }, this.win);

    this.sync();
  }

  isOpen(): boolean {
    return this.openState;
  }

  containsTarget(target: Node | null): boolean {
    return Boolean(target && this.element.contains(target));
  }

  private effectiveShowSubagents(): boolean {
    return this.subagentsOverride ?? this.prefs.showSubagents;
  }

  private isCoarsePointer(): boolean {
    return this.win.matchMedia?.("(pointer: coarse)").matches === true;
  }

  /** Every terminal that can have a live row: sessions, then quick shells. */
  private terminals(): readonly AgentTerminal[] {
    return [...this.options.getSessions(), ...(this.options.quickShells?.agents() ?? [])];
  }

  summary(): AgentsMenuSummary {
    const sessions = this.terminals();
    const nowMs = Date.now();
    let total = 0;
    let subagentCount = 0;
    let attentionCount = 0;
    for (const session of sessions) {
      if (!isAgentOccupantEnabled(session.agent, this.prefs)) continue;
      total += 1;
      if (isSubagentRole(session.agent.role)) subagentCount += 1;
      if (presentAgentState(session.agent, nowMs, session.outputActivity).tone === "attention") {
        attentionCount += 1;
      }
    }
    const attention = attentionCount > 0;
    const visible = this.prefs.enabled && (total > 0 || this.openState);
    return Object.freeze({ total, subagentCount, attention, attentionCount, visible });
  }

  sync(): AgentsMenuSummary {
    if (this.disposed) {
      return Object.freeze({ total: 0, subagentCount: 0, attention: false, attentionCount: 0, visible: false });
    }
    const info = this.summary();
    this.trigger.hidden = !info.visible;
    if (info.attention) this.trigger.dataset.attention = "true";
    else delete this.trigger.dataset.attention;
    const countEl = this.trigger.querySelector<HTMLElement>(".persea-tool__count");
    if (countEl) {
      countEl.textContent = info.attentionCount > 0 ? String(info.attentionCount) : "";
      countEl.hidden = info.attentionCount === 0;
    }
    this.nextAttnBtn.hidden = !this.options.onJumpNextAttention || info.attentionCount === 0;
    if (!this.nextAttnBtn.hidden) {
      this.nextAttnBtn.textContent = info.attentionCount === 1 ? "Next waiting" : `Next (${info.attentionCount})`;
    }
    const label = info.total === 0
      ? "Agents"
      : info.attentionCount > 0
        ? `Agents, ${info.total} running, ${info.attentionCount} need attention`
        : `Agents, ${info.total} running`;
    this.trigger.setAttribute("aria-label", label);
    this.trigger.title = label;

    const summaryKey = `${info.visible ? 1 : 0}:${info.total}:${info.subagentCount}:${info.attentionCount}`;
    if (summaryKey !== this.lastSummaryKey) {
      this.lastSummaryKey = summaryKey;
      this.options.onVisibilityChange?.(info);
    }
    if (this.openState) this.render();
    return info;
  }

  /** `invoker` gets the focus back when the trigger is not on screen. */
  open(invoker?: HTMLElement): void {
    if (this.disposed || this.openState) return;
    this.options.onBeforeOpen?.();
    this.openState = true;
    this.invoker = invoker;
    showHeaderMenu(this.element);
    this.trigger.setAttribute("aria-expanded", "true");
    this.search.value = "";
    this.activeNavKey = undefined;
    this.keyboardActive = false;
    this.pastSearchCollapsed = false;
    this.refreshFailed = false;
    this.statusEl.textContent = "";
    this.pinnedOrder = undefined;
    this.sync();
    // Capture initial rendered order so live state changes cannot jump rows while open.
    const pin = new Map<string, number>();
    this.orderedScopes.forEach((scope, idx) => pin.set(scope, idx));
    this.pinnedOrder = pin;
    if (this.isCoarsePointer()) {
      this.element.focus({ preventScroll: true });
    } else {
      this.search.focus({ preventScroll: true });
    }
    this.options.onOpenChange?.(true);
    this.startOpenPolling();
    void this.loadPastAgents(false);
    if (this.options.getInventoryAgeMs() >= OPEN_REVALIDATE_MIN_AGE_MS) {
      void this.refresh(true);
    }
  }

  close(restoreFocus = false): void {
    if (this.disposed || !this.openState) return;
    this.clearHoverPreview(true);
    this.stopOpenPolling();
    this.closeEditor(false);
    this.openState = false;
    hideHeaderMenu(this.element);
    this.trigger.setAttribute("aria-expanded", "false");
    this.pinnedOrder = undefined;
    this.activeNavKey = undefined;
    this.keyboardActive = false;
    this.lastHoverPointerX = Number.NaN;
    this.lastHoverPointerY = Number.NaN;
    this.pastSearchCollapsed = false;
    this.refreshFailed = false;
    this.statusEl.textContent = "";
    this.search.removeAttribute("aria-activedescendant");
    this.element.removeAttribute("aria-activedescendant");
    this.sync();
    this.options.onOpenChange?.(false);
    const invoker = this.invoker;
    this.invoker = undefined;
    if (restoreFocus) {
      [this.trigger, invoker].find((control) => control?.isConnected && control.getBoundingClientRect().width > 0)
        ?.focus({ preventScroll: true });
    }
  }

  toggle(): void {
    if (this.openState) this.close(true);
    else this.open();
  }

  handleEscape(): boolean {
    if (!this.openState || this.disposed) return false;
    if (this.editingHandle) {
      if (this.editingForm?.isSaving()) return true;
      this.closeEditor(true);
      return true;
    }
    if (this.search.value !== "") {
      this.search.value = "";
      this.activeNavKey = undefined;
      this.keyboardActive = false;
      this.pastSearchCollapsed = false;
      this.render();
      if (!this.isCoarsePointer()) this.search.focus({ preventScroll: true });
      return true;
    }
    this.close(true);
    return true;
  }

  private startOpenPolling(): void {
    this.stopOpenPolling();
    this.openPollTimer = setInterval(() => {
      if (this.disposed || !this.openState) {
        this.stopOpenPolling();
        return;
      }
      if (this.doc.visibilityState === "hidden") return;
      if (this.editingForm?.isSaving()) return;
      void this.refresh(true);
    }, OPEN_POLL_INTERVAL_MS);
  }

  private stopOpenPolling(): void {
    if (this.openPollTimer !== undefined) {
      clearInterval(this.openPollTimer);
      this.openPollTimer = undefined;
    }
  }

  refresh(quiet = false): Promise<void> {
    if (this.disposed) return Promise.resolve();
    void this.loadPastAgents(true);
    if (this.inflightRefresh) return this.inflightRefresh;
    this.refreshBtn.dataset.busy = "true";
    this.refreshBtn.disabled = !quiet;
    this.refreshFailed = false;
    if (!quiet) this.statusEl.textContent = "";
    const promise = this.options.onRefresh().then((ok) => {
      if (this.disposed) return;
      this.refreshFailed = !ok;
      if (this.openState) {
        this.statusEl.textContent = ok ? "" : "Couldn't refresh \u00b7 showing last known list";
        this.sync();
      }
    }).catch(() => {
      if (this.disposed) return;
      this.refreshFailed = true;
      if (this.openState) {
        this.statusEl.textContent = "Couldn't refresh \u00b7 showing last known list";
        this.sync();
      }
    }).finally(() => {
      if (this.inflightRefresh === promise) this.inflightRefresh = undefined;
      delete this.refreshBtn.dataset.busy;
      this.refreshBtn.disabled = false;
    });
    this.inflightRefresh = promise;
    return promise;
  }

  private loadPastAgents(force: boolean): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (!force && this.pastAgentsFetchedAtMs > 0 && (Date.now() - this.pastAgentsFetchedAtMs) <= OPEN_REVALIDATE_MIN_AGE_MS) {
      return Promise.resolve();
    }
    if (this.pastAgentsInflight) return this.pastAgentsInflight;
    this.pastAgentsAbort?.abort();
    const controller = new AbortController();
    this.pastAgentsAbort = controller;
    const promise = fetchAgentSessions(
      { status: "past", since: "7d", limit: 25, refresh: false },
      undefined,
      controller.signal,
    ).then((res) => {
      if (this.disposed || controller.signal.aborted) return;
      this.pastAgents = res.items.map((item) => {
        const patched = this.patchedRecords.get(item.handle);
        if (patched && Number(patched.revision) > Number(item.revision)) return patched;
        if (patched && Number(item.revision) >= Number(patched.revision)) this.patchedRecords.delete(item.handle);
        return item;
      });
      this.pastAgentsFetchedAtMs = Date.now();
      if (this.editingForm && this.editingHandle) {
        this.editingForm.updateParentOptions(this.buildParentOptions(this.editingHandle, this.editingRealm));
        const serverRec = this.pastAgents.find((r) => r.handle === this.editingHandle);
        if (serverRec) this.editingForm.noteExternalRevision(serverRec.revision);
      }
      if (this.openState) this.render();
    }).catch(() => {
      // Gracefully keep live agent list rendering cleanly when history fetch fails.
    }).finally(() => {
      if (this.pastAgentsAbort === controller) this.pastAgentsAbort = undefined;
      if (this.pastAgentsInflight === promise) this.pastAgentsInflight = undefined;
    });
    this.pastAgentsInflight = promise;
    return promise;
  }

  dispose(): void {
    if (this.disposed) return;
    this.clearHoverPreview(true);
    this.disposed = true;
    this.openState = false;
    this.stopOpenPolling();
    this.closeEditor(false);
    this.pastAgentsAbort?.abort();
    this.pastAgentsAbort = undefined;
    this.pastAgentsInflight = undefined;
    this.win.removeEventListener("blur", this.onWinBlurClearPreview);
    this.doc.removeEventListener("visibilitychange", this.onDocVisibilityClearPreview);
    this.win.removeEventListener(AGENT_PATCHED_EVENT, this.onGlobalAgentPatched);
    this.unsubscribePrefs();
    for (const handle of this.rows.values()) handle.dispose();
    this.rows.clear();
    for (const handle of this.pastRows.values()) handle.dispose();
    this.pastRows.clear();
    this.groupEls.clear();
    this.groupHeadEls.clear();
    this.groupSubdividerEls.clear();
    this.rowGroupByScope.clear();
    this.previewTargetByNavKey.clear();
    this.lastHandleByScope.clear();
    this.editDrafts.clear();
    this.patchedRecords.clear();
    this.orderedNavEntries = [];
    this.element.remove();
  }

  private rowNavKey(row: HTMLElement | null): string | undefined {
    if (!row) return undefined;
    if (row.dataset.sessionScope && this.rows.has(row.dataset.sessionScope)) {
      return row.dataset.sessionScope;
    }
    if (row.dataset.agentStatus === "past" && row.dataset.agentHandle && this.pastRows.has(row.dataset.agentHandle)) {
      return `past:${row.dataset.agentHandle}`;
    }
    return undefined;
  }

  private cancelHoverTimer(): void {
    if (this.hoverPreviewTimer !== undefined) {
      clearTimeout(this.hoverPreviewTimer);
      this.hoverPreviewTimer = undefined;
    }
  }

  private emitPreviewTarget(target?: AgentsMenuPreviewTarget): void {
    const key = target ? `${target.scope}|${target.workspaceId ?? ""}|${target.quickShell ?? ""}` : "";
    if (key === this.lastEmittedPreviewKey) return;
    this.lastEmittedPreviewKey = key;
    this.options.onPreviewTarget?.(target);
  }

  private scheduleHoverPreview(navKey: string): void {
    if (this.hoverNavKey === navKey && this.hoverPreviewTimer === undefined) {
      this.emitPreviewTarget(this.previewTargetByNavKey.get(navKey));
      return;
    }
    this.cancelHoverTimer();
    this.hoverNavKey = navKey;
    this.hoverPreviewTimer = setTimeout(() => {
      this.hoverPreviewTimer = undefined;
      if (this.disposed || !this.openState || this.hoverNavKey !== navKey) return;
      this.emitPreviewTarget(this.previewTargetByNavKey.get(navKey));
    }, HOVER_PREVIEW_SETTLE_MS);
  }

  private clearHoverPreview(clearKeyboardFallback: boolean): void {
    this.cancelHoverTimer();
    this.hoverNavKey = undefined;
    if (!clearKeyboardFallback && this.openState && this.keyboardActive && this.activeNavKey) {
      this.emitPreviewTarget(this.previewTargetByNavKey.get(this.activeNavKey));
      return;
    }
    this.emitPreviewTarget(undefined);
  }

  private reconcilePreviewAfterRender(): void {
    if (!this.openState) {
      this.emitPreviewTarget(undefined);
      return;
    }
    if (this.hoverNavKey) {
      const target = this.previewTargetByNavKey.get(this.hoverNavKey);
      if (!target) {
        this.hoverNavKey = undefined;
        this.cancelHoverTimer();
        if (this.keyboardActive && this.activeNavKey) {
          this.emitPreviewTarget(this.previewTargetByNavKey.get(this.activeNavKey));
        } else {
          this.emitPreviewTarget(undefined);
        }
      } else if (this.hoverPreviewTimer === undefined) {
        this.emitPreviewTarget(target);
      }
      return;
    }
    if (this.keyboardActive && this.activeNavKey) {
      this.emitPreviewTarget(this.previewTargetByNavKey.get(this.activeNavKey));
      return;
    }
    this.emitPreviewTarget(undefined);
  }

  private collectDescendants(rootHandle: string): Set<string> {
    const childrenByParent = new Map<string, string[]>();
    const addEdge = (child: string, parent: string | undefined): void => {
      if (!parent || child === parent) return;
      const list = childrenByParent.get(parent) ?? [];
      list.push(child);
      childrenByParent.set(parent, list);
    };
    for (const session of this.terminals()) {
      const occ = session.agent;
      if (!occ?.handle) continue;
      const patched = this.patchedRecords.get(occ.handle);
      addEdge(occ.handle, (patched?.lineage ?? occ.lineage)?.parentHandle);
    }
    for (const rec of this.pastAgents) {
      const eff = this.patchedRecords.get(rec.handle) ?? rec;
      addEdge(eff.handle, eff.lineage?.parentHandle);
    }
    for (const rec of this.patchedRecords.values()) {
      addEdge(rec.handle, rec.lineage?.parentHandle);
    }
    const excluded = new Set<string>([rootHandle]);
    const queue = [rootHandle];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const ch of childrenByParent.get(cur) ?? []) {
        if (excluded.has(ch)) continue;
        excluded.add(ch);
        queue.push(ch);
      }
    }
    return excluded;
  }

  private buildParentOptions(excludeHandle: string, targetRealm?: string): readonly AgentParentOption[] {
    const seen = this.collectDescendants(excludeHandle);
    const options: AgentParentOption[] = [];
    for (const session of this.terminals()) {
      const occ = session.agent;
      if (!occ?.handle || seen.has(occ.handle)) continue;
      if (targetRealm && session.realm !== targetRealm) continue;
      seen.add(occ.handle);
      const patched = this.patchedRecords.get(occ.handle);
      const provider = agentProviderDescriptor(occ.kind);
      const label = agentDisplayTitle({
        alias: patched?.alias ?? occ.alias,
        title: patched?.title ?? occ.title,
        providerKind: occ.kind,
        launchCwd: occ.launchCwd,
        terminalName: session.aliases[0]?.displayAlias || session.name,
      });
      options.push(Object.freeze({
        handle: occ.handle,
        label,
        providerLabel: provider.label,
        status: "live" as const,
      }));
    }
    for (const rec of this.pastAgents) {
      if (seen.has(rec.handle)) continue;
      if (targetRealm && rec.realm !== targetRealm) continue;
      seen.add(rec.handle);
      const label = agentDisplayTitle({
        alias: rec.alias,
        title: rec.title,
        providerKind: rec.provider.kind,
        launchCwd: rec.launchCwd,
        terminalName: rec.terminals[0]?.alias || rec.terminals[0]?.name,
      });
      options.push(Object.freeze({
        handle: rec.handle,
        label,
        providerLabel: rec.provider.label,
        status: "past" as const,
      }));
    }
    return options;
  }

  private applyPatchedRecord(record: AgentRegistryRecord, fromLocalSave: boolean): void {
    this.patchedRecords.set(record.handle, record);
    let updatedPast = false;
    const nextPast = this.pastAgents.map((r) => {
      if (r.handle !== record.handle) return r;
      updatedPast = true;
      return record;
    });
    if (updatedPast) this.pastAgents = nextPast;
    if (fromLocalSave) {
      this.options.onAgentPatched?.(record);
    } else if (this.editingHandle === record.handle && this.editingForm) {
      this.editingForm.noteExternalRevision(record.revision);
    }
    if (this.openState) this.render();
  }

  private findRowHandleByAgentHandle(handle: string): AgentRowHandle<AgentTerminal> | PastAgentRowHandle | undefined {
    const pastRow = this.pastRows.get(handle);
    if (pastRow) return pastRow;
    for (const session of this.terminals()) {
      if (session.agent?.handle === handle) {
        return this.rows.get(session.draftScope);
      }
    }
    return undefined;
  }

  private findEditButtonForHandle(handle: string): HTMLButtonElement | undefined {
    return this.findRowHandleByAgentHandle(handle)?.editButton;
  }

  private closeEditor(restoreFocus: boolean, discardDraft = false): void {
    const prevHandle = this.editingHandle;
    if (!prevHandle) return;
    if (this.editingForm) {
      if (discardDraft) {
        this.editDrafts.delete(prevHandle);
      } else if (this.editingForm.isDirty()) {
        this.editDrafts.set(prevHandle, this.editingForm.currentDraft());
      } else {
        this.editDrafts.delete(prevHandle);
      }
      this.editingForm.element.remove();
      this.editingForm.dispose();
    }
    this.editDetailAbort?.abort();
    this.editDetailAbort = undefined;
    this.editingHandle = undefined;
    this.editingRealm = undefined;
    this.editingForm = undefined;
    if (this.openState) this.render();
    if (restoreFocus && this.openState) {
      const btn = this.findEditButtonForHandle(prevHandle);
      if (btn && btn.isConnected) {
        btn.focus({ preventScroll: true });
      } else if (!this.isCoarsePointer()) {
        this.search.focus({ preventScroll: true });
      }
    }
  }

  private openEditorForLive(session: AgentTerminal): void {
    const occ = session.agent;
    const handle = occ?.handle;
    if (!occ || !handle) return;
    if (this.editingHandle === handle) {
      this.closeEditor(true);
      return;
    }
    if (this.editingHandle) this.closeEditor(false);

    const patched = this.patchedRecords.get(handle);
    const provider = agentProviderDescriptor(occ.kind);
    const displayLabel = agentDisplayTitle({
      alias: patched?.alias ?? occ.alias,
      title: patched?.title ?? occ.title,
      providerKind: occ.kind,
      launchCwd: occ.launchCwd,
      terminalName: session.aliases[0]?.displayAlias || session.name,
    });
    const rowHandle = this.rows.get(session.draftScope);
    const initialAlias = patched?.alias ?? occ.alias;
    const initialDesc = patched?.description;
    const initialLineage = patched?.lineage ?? occ.lineage;
    const hasFullDetail = patched !== undefined;
    const restoredDraft = this.editDrafts.get(handle);

    const formHandle = createAgentEditForm({
      handle,
      displayLabel,
      layout: "inline",
      ...(initialAlias !== undefined ? { initialAlias } : {}),
      ...(initialDesc !== undefined ? { initialDescription: initialDesc } : {}),
      ...(initialLineage?.parentHandle ? { initialParentHandle: initialLineage.parentHandle } : {}),
      ...(initialLineage?.parentAgentId ? { initialParentAgentId: initialLineage.parentAgentId } : {}),
      ...(initialLineage?.kind ? { initialLineageKind: initialLineage.kind } : {}),
      ...(patched?.lineage?.hasAutoParent ? { hasAutoParent: true } : {}),
      initialRevision: patched?.revision ?? String(occ.revision ?? 1),
      aliasPlaceholder: occ.title || `${provider.label} agent`,
      ...(occ.launchCwd ? { launchCwd: occ.launchCwd } : {}),
      ...(session.panePath ? { panePath: session.panePath } : {}),
      ...(session.panePathLossy ? { panePathLossy: true } : {}),
      parentOptions: this.buildParentOptions(handle, session.realm),
      loadingDetail: !hasFullDetail,
      ...(restoredDraft ? { restoredDraft } : {}),
      onDraftChange: (draft) => {
        if (draft) this.editDrafts.set(handle, draft);
        else this.editDrafts.delete(handle);
      },
      onCopyRef: () => this.findRowHandleByAgentHandle(handle)?.triggerCopyRef() ?? false,
      onCopyJSON: () => this.findRowHandleByAgentHandle(handle)?.triggerCopyJSON() ?? false,
      onSaved: (record) => {
        this.editDrafts.delete(handle);
        this.editingForm?.element.remove();
        this.editingForm?.dispose();
        this.editingForm = undefined;
        this.editingHandle = undefined;
        this.editingRealm = undefined;
        this.applyPatchedRecord(record, true);
        this.findRowHandleByAgentHandle(handle)?.flashEditSaved();
        this.announce("Saved");
        const btn = this.findEditButtonForHandle(handle);
        if (btn && btn.isConnected) btn.focus({ preventScroll: true });
      },
      onCancel: () => this.closeEditor(true, true),
      doc: this.doc,
      win: this.win,
    });

    this.editingHandle = handle;
    this.editingRealm = session.realm;
    this.editingForm = formHandle;
    this.render();
    formHandle.focusPrimary(!restoredDraft);

    this.hydrateEditorDetail(handle, session.realm, formHandle);
  }

  private openEditorForPast(record: AgentRegistryRecord): void {
    const handle = record.handle;
    if (this.editingHandle === handle) {
      this.closeEditor(true);
      return;
    }
    if (this.editingHandle) this.closeEditor(false);

    const eff = this.patchedRecords.get(handle) ?? record;
    const displayLabel = agentDisplayTitle({
      alias: eff.alias,
      title: eff.title,
      providerKind: eff.provider.kind,
      terminalName: eff.terminals[0]?.alias || eff.terminals[0]?.name,
    });
    const rowHandle = this.pastRows.get(handle);
    const restoredDraft = this.editDrafts.get(handle);

    const formHandle = createAgentEditForm({
      handle,
      displayLabel,
      layout: "inline",
      ...(eff.alias !== undefined ? { initialAlias: eff.alias } : {}),
      ...(eff.description !== undefined ? { initialDescription: eff.description } : {}),
      ...(eff.lineage?.parentHandle ? { initialParentHandle: eff.lineage.parentHandle } : {}),
      ...(eff.lineage?.parentAgentId ? { initialParentAgentId: eff.lineage.parentAgentId } : {}),
      ...(eff.lineage?.kind ? { initialLineageKind: eff.lineage.kind } : {}),
      ...(eff.lineage?.hasAutoParent ? { hasAutoParent: true } : {}),
      initialRevision: eff.revision,
      aliasPlaceholder: eff.title || `${eff.provider.label} agent`,
      ...(eff.launchCwd ? { launchCwd: eff.launchCwd } : {}),
      parentOptions: this.buildParentOptions(handle, eff.realm),
      loadingDetail: false,
      ...(restoredDraft ? { restoredDraft } : {}),
      onDraftChange: (draft) => {
        if (draft) this.editDrafts.set(handle, draft);
        else this.editDrafts.delete(handle);
      },
      onCopyRef: () => this.findRowHandleByAgentHandle(handle)?.triggerCopyRef() ?? false,
      onCopyJSON: () => this.findRowHandleByAgentHandle(handle)?.triggerCopyJSON() ?? false,
      onSaved: (saved) => {
        this.editDrafts.delete(handle);
        this.editingForm?.element.remove();
        this.editingForm?.dispose();
        this.editingForm = undefined;
        this.editingHandle = undefined;
        this.editingRealm = undefined;
        this.applyPatchedRecord(saved, true);
        this.findRowHandleByAgentHandle(handle)?.flashEditSaved();
        this.announce("Saved");
        const btn = this.findEditButtonForHandle(handle);
        if (btn && btn.isConnected) btn.focus({ preventScroll: true });
      },
      onCancel: () => this.closeEditor(true, true),
      doc: this.doc,
      win: this.win,
    });

    this.editingHandle = handle;
    this.editingRealm = eff.realm;
    this.editingForm = formHandle;
    this.render();
    formHandle.focusPrimary(!restoredDraft);

    this.hydrateEditorDetail(handle, eff.realm, formHandle);
  }

  private hydrateEditorDetail(handle: string, realm: string | undefined, formHandle: AgentEditFormHandle): void {
    this.editDetailAbort?.abort();
    const controller = new AbortController();
    this.editDetailAbort = controller;
    void fetchAgentSessionDetail(handle, undefined, controller.signal).then((detail) => {
      if (this.disposed || controller.signal.aborted || this.editingForm !== formHandle) return;
      if (detail) {
        formHandle.hydrateDetail(detail, false);
        formHandle.updateParentOptions(this.buildParentOptions(handle, detail.realm || realm));
      } else {
        formHandle.hydrateDetail(undefined, true);
      }
    }).catch(() => {
      if (this.disposed || controller.signal.aborted || this.editingForm !== formHandle) return;
      formHandle.hydrateDetail(undefined, true);
    }).finally(() => {
      if (this.editDetailAbort === controller) this.editDetailAbort = undefined;
    });
  }

  private announce(message: string): void {
    this.liveEl.textContent = "";
    if (message) this.liveEl.textContent = message;
  }

  private activateSession(session: AgentTerminal, group: AgentWorkspaceGroup<AgentGroupableItem> | undefined): void {
    if (this.disposed) return;
    if (isEphemeralAgent(session)) {
      this.openQuickShell(session, false);
      return;
    }
    if (this.options.host === "workspace") {
      if (group?.kind === "current") {
        this.close(false);
        this.options.onFocusCurrentPane?.(session);
        return;
      }
      if (group?.kind === "saved" && group.workspaceId) {
        const rec = this.options.getSavedWorkspaces().find((ws) => ws.workspaceId === group.workspaceId);
        if (rec && this.options.onOpenWorkspace) {
          this.close(false);
          this.options.onOpenWorkspace(rec, session.draftScope);
          return;
        }
      }
      // Unassigned rows in workspace host use native target="_blank" link.
      return;
    }
    const currentScope = this.options.getCurrentDraftScope?.() ?? null;
    if (session.draftScope === currentScope) return;
    const selectable = this.options.isSelectable ? this.options.isSelectable(session) : isOpenableSession(session);
    if (!selectable) return;
    this.close(false);
    this.options.onSelectSession?.(session);
  }

  private openQuickShell(agent: EphemeralAgent, keep: boolean): void {
    this.close(false);
    this.options.quickShells?.open(agent, keep);
  }

  private activatePastRecord(record: AgentRegistryRecord, event: MouseEvent): void {
    if (this.disposed) return;
    if (this.options.onActivatePastTerminal) {
      this.close(false);
      this.options.onActivatePastTerminal(record, event);
      return;
    }
    const session = findLiveSessionForPastRecord(record, this.options.getSessions());
    if (!session) return;
    const savedRecords = this.options.getSavedWorkspaces();
    const currentWs = this.options.getCurrentWorkspace?.();
    if (this.options.host === "workspace") {
      if (currentWs?.liveScopes.has(session.draftScope)) {
        this.close(false);
        this.options.onFocusCurrentPane?.(session);
        return;
      }
      const savedIds = buildSavedWorkspaceIdsIndex(savedRecords)(session);
      const savedId = savedIds.find((id) => id !== currentWs?.id);
      const rec = savedId ? savedRecords.find((ws) => ws.workspaceId === savedId) : undefined;
      if (rec && this.options.onOpenWorkspace) {
        this.close(false);
        this.options.onOpenWorkspace(rec, session.draftScope);
        return;
      }
      return;
    }
    const currentScope = this.options.getCurrentDraftScope?.() ?? null;
    if (session.draftScope === currentScope) return;
    const selectable = this.options.isSelectable ? this.options.isSelectable(session) : isOpenableSession(session);
    if (!selectable) return;
    this.close(false);
    this.options.onSelectSession?.(session);
  }

  private resolveTargetNavEntry(allowSoleMatch: boolean): NavEntry | undefined {
    const focusedRow = this.doc.activeElement instanceof Element
      ? this.doc.activeElement.closest<HTMLElement>(".persea-agent-row")
      : null;
    const focusedKey = this.rowNavKey(focusedRow);
    if (focusedKey) {
      const found = this.orderedNavEntries.find((entry) => entry.key === focusedKey);
      if (found) return found;
    }
    if (this.activeNavKey) {
      const found = this.orderedNavEntries.find((entry) => entry.key === this.activeNavKey);
      if (found) return found;
    }
    if (allowSoleMatch && this.search.value.trim() !== "" && this.orderedNavEntries.length === 1) {
      return this.orderedNavEntries[0];
    }
    return undefined;
  }

  private handleKeyDown(event: KeyboardEvent): void {
    if (this.disposed || !this.openState || event.isComposing || event.keyCode === 229) return;
    const target = event.target;
    const inEditor = target instanceof Element && target.closest(".persea-agent-edit") !== null;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.handleEscape();
      return;
    }
    if (inEditor) return;

    const isSearch = target === this.search;
    const isButton = target instanceof Element && target.closest("button") !== null;
    const isPrimaryRowLink = target instanceof HTMLAnchorElement && target.classList.contains("persea-agent-row__main");
    const isCopyShortcut = (event.ctrlKey || event.metaKey) && !event.altKey && (event.key === "c" || event.key === "C");

    if (event.key === "F2" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      const entry = this.resolveTargetNavEntry(true);
      if (!entry) return;
      event.preventDefault();
      entry.handle.triggerEdit();
      return;
    }

    if (isCopyShortcut) {
      if (event.shiftKey) {
        const entry = this.resolveTargetNavEntry(true);
        if (!entry) return;
        event.preventDefault();
        entry.handle.triggerCopyJSON();
        return;
      }
      // Do not hijack text copy when the user highlighted text inside search or elsewhere.
      if (isSearch && this.search.selectionStart !== this.search.selectionEnd) return;
      if (!isSearch && (this.win.getSelection?.()?.toString().length ?? 0) > 0) return;
      const entry = this.resolveTargetNavEntry(true);
      if (!entry) return;
      event.preventDefault();
      entry.handle.triggerCopyRef();
      return;
    }

    if (event.ctrlKey || event.metaKey || event.altKey) return;

    if (event.key === "Enter" && event.shiftKey) {
      if (isButton) return;
      const entry = this.resolveTargetNavEntry(true);
      if (!entry) return;
      event.preventDefault();
      entry.handle.triggerInsertRef();
      return;
    }

    if (event.key === "Enter" && !event.shiftKey) {
      if (isButton || isPrimaryRowLink) return;
      if (!isSearch) return;
      const entry = this.resolveTargetNavEntry(true);
      if (!entry) return;
      event.preventDefault();
      if (entry.kind === "past") {
        if (!entry.canNavigate) {
          this.announce(entry.handle.blockedMessage() ?? "Terminal closed \u2014 copy its ref instead");
          return;
        }
        if (entry.handle.mainLink.target === "_blank") {
          entry.handle.mainLink.click();
          return;
        }
        this.activatePastRecord(entry.record, new MouseEvent("click"));
        return;
      }
      const group = this.rowGroupByScope.get(entry.scope);
      const session = this.terminals().find((s) => s.draftScope === entry.scope);
      if (!session) return;
      if (entry.handle.mainLink.target === "_blank") {
        entry.handle.mainLink.click();
        return;
      }
      this.activateSession(session, group);
      return;
    }

    if (this.orderedNavEntries.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End" || event.key === "PageDown" || event.key === "PageUp") {
      if ((event.key === "Home" || event.key === "End") && isSearch && this.search.value !== "" && !this.keyboardActive) {
        return;
      }
      event.preventDefault();
      const len = this.orderedNavEntries.length;
      const focusedRow = this.doc.activeElement instanceof Element
        ? this.doc.activeElement.closest<HTMLElement>(".persea-agent-row")
        : null;
      const focusedKey = this.rowNavKey(focusedRow);
      const curKey = focusedKey ?? this.activeNavKey;
      const curIdx = curKey ? this.orderedNavEntries.findIndex((entry) => entry.key === curKey) : -1;
      if (event.key === "ArrowUp" && curIdx === 0 && !this.isCoarsePointer()) {
        this.activeNavKey = undefined;
        this.keyboardActive = false;
        this.syncActiveRowDom(false);
        this.search.focus({ preventScroll: true });
        return;
      }
      let nextIdx: number;
      if (event.key === "Home") nextIdx = 0;
      else if (event.key === "End") nextIdx = len - 1;
      else if (event.key === "ArrowDown") nextIdx = curIdx < 0 ? 0 : (curIdx + 1) % len;
      else if (event.key === "ArrowUp") nextIdx = curIdx < 0 ? len - 1 : (curIdx - 1 + len) % len;
      else if (event.key === "PageDown") nextIdx = curIdx < 0 ? 0 : Math.min(len - 1, curIdx + PAGE_JUMP_ROWS);
      else nextIdx = curIdx < 0 ? 0 : Math.max(0, curIdx - PAGE_JUMP_ROWS);
      this.activeNavKey = this.orderedNavEntries[nextIdx]!.key;
      this.keyboardActive = true;
      this.syncActiveRowDom(true, true);
    }
  }

  private syncActiveRowDom(scrollIntoView: boolean, moveFocus = false): void {
    for (const entry of this.orderedNavEntries) {
      const active = this.keyboardActive && entry.key === this.activeNavKey;
      entry.handle.setKeyboardActive(active);
      if (active) {
        if (moveFocus) entry.handle.mainLink.focus({ preventScroll: true });
        if (scrollIntoView) entry.handle.element.scrollIntoView?.({ block: "nearest" });
      }
    }
    for (const [scope, handle] of this.rows) {
      if (!this.keyboardActive || scope !== this.activeNavKey) handle.setKeyboardActive(false);
    }
    for (const [pastHandle, handle] of this.pastRows) {
      if (!this.keyboardActive || `past:${pastHandle}` !== this.activeNavKey) handle.setKeyboardActive(false);
    }
    if (moveFocus) {
      this.cancelHoverTimer();
      this.hoverNavKey = undefined;
    }
    if (this.openState) {
      if (this.keyboardActive && this.activeNavKey) {
        if (!this.hoverNavKey) {
          this.emitPreviewTarget(this.previewTargetByNavKey.get(this.activeNavKey));
        }
      } else if (!this.hoverNavKey) {
        this.emitPreviewTarget(undefined);
      }
    }
  }

  private ensurePastSection(): Readonly<{
    section: HTMLElement;
    toggleBtn: HTMLButtonElement;
    labelEl: HTMLSpanElement;
    countEl: HTMLSpanElement;
    rowsHost: HTMLDivElement;
  }> {
    if (!this.pastSectionEl || !this.pastToggleBtn || !this.pastToggleLabelEl || !this.pastToggleCountEl || !this.pastRowsHostEl) {
      const section = this.doc.createElement("section");
      section.className = "persea-agent-group persea-agent-group--past";
      section.dataset.groupKind = "past";
      section.setAttribute("role", "group");
      const toggleBtn = this.doc.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "persea-agent-group__toggle";
      const chev = chevronDownIcon("persea-agent-group__chev", this.doc);
      const labelEl = this.doc.createElement("span");
      labelEl.className = "persea-agent-group__name";
      const meta = this.doc.createElement("span");
      meta.className = "persea-agent-group__meta";
      const countEl = this.doc.createElement("span");
      countEl.className = "persea-pill";
      meta.append(countEl);
      toggleBtn.append(chev, labelEl, meta);
      const rowsHost = this.doc.createElement("div");
      rowsHost.className = "persea-agent-group__rows";
      section.append(toggleBtn, rowsHost);

      toggleBtn.addEventListener("click", () => {
        if (this.disposed) return;
        if (this.search.value.trim() !== "") {
          this.pastSearchCollapsed = !this.pastSearchCollapsed;
        } else {
          this.pastExpanded = !this.pastExpanded;
          let storage: Storage | undefined;
          try { storage = this.win.localStorage; } catch { storage = undefined; }
          writePastExpandedPref(storage, this.pastExpanded);
        }
        this.render();
      });

      this.pastSectionEl = section;
      this.pastToggleBtn = toggleBtn;
      this.pastToggleLabelEl = labelEl;
      this.pastToggleCountEl = countEl;
      this.pastRowsHostEl = rowsHost;
    }
    return {
      section: this.pastSectionEl,
      toggleBtn: this.pastToggleBtn,
      labelEl: this.pastToggleLabelEl,
      countEl: this.pastToggleCountEl,
      rowsHost: this.pastRowsHostEl,
    };
  }

  private render(): void {
    const sessions = this.options.getSessions();
    const savedRecords = this.options.getSavedWorkspaces();
    const currentWs = this.options.getCurrentWorkspace?.();
    const showSubagents = this.effectiveShowSubagents();
    const query = this.search.value;
    const nowMs = Date.now();

    const savedIdsForSession = buildSavedWorkspaceIdsIndex(savedRecords);
    const savedNameById = new Map(savedRecords.map((rec) => [rec.workspaceId, rec.name]));
    const savedRecById = new Map(savedRecords.map((rec) => [rec.workspaceId, rec]));

    let totalAgents = 0;
    let totalSubagents = 0;
    const distinctServers = new Set<string>();
    const distinctRealms = new Set<string>();
    const visibleItems: AgentGroupableItem[] = [];
    const visibleShells: AgentGroupableItem[] = [];
    const hereScope = this.options.quickShells?.scope();
    const shownQuickShell = this.options.quickShells?.shown();
    const placeOf = (session: AgentTerminal): QuickShellPlace | undefined => isEphemeralAgent(session)
      ? quickShellPlace(session, hereScope, savedRecords, this.options.host === "workspace")
      : undefined;
    const workspaceNamesOf = (session: AgentTerminal): string[] => {
      const ids = isEphemeralAgent(session) ? [workspaceIdOfScope(session.workspaceScope) ?? ""] : savedIdsForSession(session);
      const names = ids.map((id) => savedNameById.get(id)).filter((name): name is string => Boolean(name));
      if (currentWs?.scratch && currentWs.liveScopes.has(session.draftScope) && !names.includes(currentWs.name)) {
        names.unshift(currentWs.name);
      }
      return names;
    };

    for (const session of this.terminals()) {
      distinctServers.add(`${session.realm}\0${session.server}`);
      distinctRealms.add(session.realm);
      if (!isAgentOccupantEnabled(session.agent, this.prefs)) continue;
      totalAgents += 1;
      if (isSubagentRole(session.agent.role)) totalSubagents += 1;
      if (!isAgentVisibleInAgentsView(session.agent, this.prefs, showSubagents)) continue;

      const place = placeOf(session);
      const searchNames = place ? [...workspaceNamesOf(session), "Quick shell", place.label ?? ""] : workspaceNamesOf(session);
      if (!sessionMatchesAgentSearch(session, query, searchNames)) continue;
      const tone = presentAgentState(session.agent, nowMs, session.outputActivity).tone;
      (place ? visibleShells : visibleItems).push({ session, tone });
    }

    this.subagentsBtn.hidden = totalSubagents === 0;
    this.subagentsBtn.setAttribute("aria-pressed", String(showSubagents));
    this.subagentsCountEl.textContent = String(totalSubagents);

    if (!this.inflightRefresh && !this.refreshFailed) {
      this.statusEl.textContent = "";
    }

    const groups = [...groupAgentsByWorkspace(visibleItems, {
      ...(currentWs ? { current: currentWs } : {}),
      saved: savedWorkspaceGroupSpecs(savedRecords, currentWs && !currentWs.scratch ? currentWs.id : undefined),
      savedIdsForSession,
      ...(this.pinnedOrder ? { pinnedOrder: this.pinnedOrder } : {}),
    })];
    const shellGroup = groupQuickShellAgents(visibleShells, (item) => !placeOf(item.session)?.label, this.pinnedOrder);
    if (shellGroup) groups.splice(groups[0]?.kind === "current" ? 1 : 0, 0, shellGroup);

    const showServerLabel = distinctServers.size > 1;
    const showRealmPrefix = distinctRealms.size > 1;
    const activeDraftScope = this.options.getActiveDraftScope?.() ?? null;
    const currentDraftScope = this.options.getCurrentDraftScope?.() ?? null;
    const canInsert = this.options.canInsertRef ? this.options.canInsertRef() : Boolean(this.options.onInsertRef);
    const insertDisabledTitle = this.options.insertDisabledTitle?.();
    const scrollback = readScrollbackRows();

    const nextOrderedScopes: string[] = [];
    const nextNavEntries: NavEntry[] = [];
    const seenScopes = new Set<string>();
    const seenGroups = new Set<string>();
    this.rowGroupByScope.clear();
    this.previewTargetByNavKey.clear();

    const visiblePast = filterPastAgents(this.pastAgents, this.prefs, showSubagents, query, nowMs);
    const trimmedQuery = query.trim();
    const isSearching = trimmedQuery !== "";
    const desiredTopEls: HTMLElement[] = [];

    const activeEditorEl = this.editingForm?.element;
    const focusedInsideEditor = Boolean(
      activeEditorEl && this.doc.activeElement instanceof HTMLElement && activeEditorEl.contains(this.doc.activeElement),
    );
    const savedFocusEl = focusedInsideEditor ? (this.doc.activeElement as HTMLElement) : null;
    const savedSelStart = savedFocusEl instanceof HTMLInputElement || savedFocusEl instanceof HTMLTextAreaElement
      ? savedFocusEl.selectionStart
      : null;
    const savedSelEnd = savedFocusEl instanceof HTMLInputElement || savedFocusEl instanceof HTMLTextAreaElement
      ? savedFocusEl.selectionEnd
      : null;
    const restoreEditorFocus = (): void => {
      if (savedFocusEl && savedFocusEl.isConnected && this.doc.activeElement !== savedFocusEl) {
        savedFocusEl.focus({ preventScroll: true });
        if ((savedFocusEl instanceof HTMLInputElement || savedFocusEl instanceof HTMLTextAreaElement) && savedSelStart !== null && savedSelEnd !== null) {
          try { savedFocusEl.setSelectionRange(savedSelStart, savedSelEnd); } catch { /* ignore */ }
        }
      }
    };

    const openAllHistoryWithQuery = (): void => {
      if (this.disposed) return;
      const q = this.search.value.trim();
      this.close(false);
      if (this.options.onOpenAllAgents) {
        this.options.onOpenAllAgents(q || undefined);
      } else {
        this.win.location.assign("/#section=agents");
      }
    };
    const ensureSearchHistoryBtn = (): HTMLButtonElement => {
      if (!this.searchHistoryBtnEl) {
        const btn = this.doc.createElement("button");
        btn.type = "button";
        btn.className = "persea-agents-menu__history-link";
        btn.textContent = "Search all history";
        btn.addEventListener("click", () => openAllHistoryWithQuery());
        this.searchHistoryBtnEl = btn;
      }
      return this.searchHistoryBtnEl;
    };

    if (groups.length === 0) {
      for (const handle of this.rows.values()) handle.dispose();
      this.rows.clear();
      this.groupEls.clear();
      this.groupHeadEls.clear();
      this.groupSubdividerEls.clear();
      this.orderedScopes = [];

      if (visiblePast.length === 0) {
        for (const handle of this.pastRows.values()) handle.dispose();
        this.pastRows.clear();
        this.orderedNavEntries = [];
        this.activeNavKey = undefined;
        this.syncActiveRowDom(false);
        this.reconcilePreviewAfterRender();

        const emptyKey = `${this.editingHandle ? `ed:${this.editingHandle}:` : ""}${isSearching
          ? `query:${trimmedQuery}`
          : totalAgents === 0
            ? `none:${Boolean(this.options.onOpenAgentSettings)}`
            : "subagents-hidden"}`;
        if (this.lastEmptyKey === emptyKey && this.listEl.querySelector(".persea-agents-menu__empty") !== null) {
          restoreEditorFocus();
          return;
        }
        this.lastEmptyKey = emptyKey;

        const empty = this.doc.createElement("div");
        empty.className = "persea-agents-menu__empty";
        const msg = this.doc.createElement("p");
        if (isSearching) {
          msg.textContent = `No agents match \u201c${trimmedQuery}\u201d.`;
          const clearBtn = this.doc.createElement("button");
          clearBtn.type = "button";
          clearBtn.className = "persea-agents-menu__empty-btn";
          clearBtn.textContent = "Clear";
          clearBtn.addEventListener("click", () => {
            this.search.value = "";
            this.activeNavKey = undefined;
            this.pastSearchCollapsed = false;
            this.render();
            if (!this.isCoarsePointer()) this.search.focus({ preventScroll: true });
          });
          empty.append(msg, clearBtn, ensureSearchHistoryBtn());
        } else if (totalAgents === 0) {
          msg.textContent = "No agents running. Start a coding agent in a tmux pane or enable lifecycle hooks.";
          empty.append(msg);
          if (this.options.onOpenAgentSettings) {
            const settingsBtn = this.doc.createElement("button");
            settingsBtn.type = "button";
            settingsBtn.className = "persea-agents-menu__empty-btn";
            settingsBtn.textContent = "Agent settings";
            settingsBtn.addEventListener("click", () => {
              this.close(false);
              this.options.onOpenAgentSettings?.();
            });
            empty.append(settingsBtn);
          }
        } else {
          msg.textContent = "Sub-agents are hidden.";
          const showBtn = this.doc.createElement("button");
          showBtn.type = "button";
          showBtn.className = "persea-agents-menu__empty-btn";
          showBtn.textContent = "Show sub-agents";
          showBtn.addEventListener("click", () => {
            this.subagentsOverride = true;
            this.render();
          });
          empty.append(msg, showBtn);
        }
        if (this.editingHandle && activeEditorEl) {
          this.listEl.replaceChildren(activeEditorEl, empty);
          restoreEditorFocus();
        } else {
          this.listEl.replaceChildren(empty);
        }
        return;
      }
      this.lastEmptyKey = "";
    } else {
      this.lastEmptyKey = "";
    }

    let rowIndex = 0;
    let editorMounted = false;
    const seenPastHandles = new Set<string>();

    // Partition recent past records: those whose last non-deleted workspace has
    // a rendered live workspace group appear right underneath its live rows
    // after a quiet "Ended" divider; the rest appear in the trailing
    // "Recently ended" section with their last workspace cue.
    const liveGroupKeyByWorkspaceId = new Map<string, string>();
    for (const group of groups) {
      if (group.workspaceId) liveGroupKeyByWorkspaceId.set(group.workspaceId, group.key);
    }
    const pastByLiveGroupKey = new Map<string, AgentRegistryRecord[]>();
    const trailingPast: AgentRegistryRecord[] = [];
    for (const record of visiblePast) {
      const lw = record.lastWorkspace;
      const targetGroupKey = lw && !lw.deleted ? liveGroupKeyByWorkspaceId.get(lw.id) : undefined;
      if (targetGroupKey) {
        let bucket = pastByLiveGroupKey.get(targetGroupKey);
        if (!bucket) { bucket = []; pastByLiveGroupKey.set(targetGroupKey, bucket); }
        bucket.push(record);
      } else {
        trailingPast.push(record);
      }
    }

    const renderPastRowInto = (
      record: AgentRegistryRecord,
      showWorkspaceLabel: boolean,
      targetEls: HTMLElement[],
      pushNav: boolean,
    ): void => {
      seenPastHandles.add(record.handle);
      const effRecord = this.patchedRecords.get(record.handle) ?? record;
      const liveSession = findLiveSessionForPastRecord(effRecord, sessions);
      const isWorkspaceHost = this.options.host === "workspace";
      let canNavigate = false;
      let blockedReason: "current" | "busy" | "closed" | undefined;
      let openInNewTab = false;
      let href: string | undefined;
      if (liveSession) {
        if (isWorkspaceHost) {
          if (currentWs?.liveScopes.has(liveSession.draftScope)) {
            canNavigate = true;
            href = "#";
          } else {
            const savedIds = savedIdsForSession(liveSession);
            const savedId = savedIds.find((id) => id !== currentWs?.id);
            const rec = savedId ? savedRecById.get(savedId) : undefined;
            if (rec) {
              canNavigate = true;
              try { href = workspaceURL(this.win.location.href, rec.name); } catch { href = "#"; }
            } else if (isOpenableSession(liveSession)) {
              canNavigate = true;
              openInNewTab = true;
              try { href = unifiedAdoptURL(this.win.location.href, liveSession, scrollback, "control"); } catch { href = undefined; canNavigate = false; openInNewTab = false; blockedReason = "busy"; }
            } else {
              blockedReason = "busy";
            }
          }
        } else {
          const isCurrent = currentDraftScope !== null && liveSession.draftScope === currentDraftScope;
          const selectable = !isCurrent && (this.options.isSelectable ? this.options.isSelectable(liveSession) : isOpenableSession(liveSession));
          if (selectable) {
            canNavigate = true;
            try { href = unifiedAdoptURL(this.win.location.href, liveSession, scrollback, "control"); } catch { href = undefined; canNavigate = false; blockedReason = "busy"; }
          } else {
            blockedReason = isCurrent ? "current" : "busy";
          }
        }
      } else {
        blockedReason = "closed";
      }

      let workspaceLabel: string | undefined;
      if (showWorkspaceLabel && effRecord.lastWorkspace) {
        workspaceLabel = effRecord.lastWorkspace.deleted
          ? `was: ${effRecord.lastWorkspace.name}`
          : (savedNameById.get(effRecord.lastWorkspace.id) ?? effRecord.lastWorkspace.name);
      }
      const isEditingThis = Boolean(this.editingHandle === effRecord.handle && this.editingForm && !editorMounted);
      const pastModel: PastAgentRowModel = {
        record: effRecord,
        rowId: buildRowId(this.menuId, `past-${effRecord.handle}`, rowIndex++),
        ...(href ? { href } : {}),
        canNavigate,
        ...(blockedReason ? { blockedReason } : {}),
        editing: isEditingThis,
        ...(isEditingThis && this.editingForm ? { editFormId: this.editingForm.element.id } : {}),
        ...(workspaceLabel ? { workspaceLabel } : {}),
        canInsertRef: canInsert,
        ...(insertDisabledTitle ? { insertDisabledTitle } : {}),
        openInNewTab,
        nowMs,
      };
      let rowHandle = this.pastRows.get(effRecord.handle);
      if (!rowHandle) {
        rowHandle = createPastAgentRow(pastModel, {
          onActivate: (rec, evt) => this.activatePastRecord(rec, evt),
          ...(this.options.onInsertRef ? { onInsertRef: (text, _rec, expectedScope) => this.options.onInsertRef!(text, undefined, expectedScope) } : {}),
          onEdit: (rec) => this.openEditorForPast(rec),
          ...(this.options.onOpenLineage ? {
            onOpenLineage: (targetHandle: string) => {
              this.close(false);
              this.options.onOpenLineage!(targetHandle);
            },
          } : {}),
          onAnnounce: (msg) => this.announce(msg),
          ...(this.options.getDestinationRealm ? { getDestinationRealm: this.options.getDestinationRealm } : {}),
          ...(this.options.getInsertTarget ? { getInsertTarget: this.options.getInsertTarget } : {}),
        }, this.doc);
        this.pastRows.set(effRecord.handle, rowHandle);
      } else {
        rowHandle.update({ ...pastModel, rowId: rowHandle.mainLink.id });
      }
      targetEls.push(rowHandle.element);
      if (isEditingThis && activeEditorEl) {
        targetEls.push(activeEditorEl);
        editorMounted = true;
      }
      // Register exact-incarnation preview target for past agent only when its
      // last terminal has a matching live draftScope (never match by mutable
      // terminal name alone, which may have been reused).
      const lastTerm = effRecord.terminals[0];
      if (lastTerm?.alive && lastTerm.draftScope) {
        const exactLive = sessions.find((s) => s.draftScope === lastTerm.draftScope);
        if (exactLive) {
          if (currentWs?.liveScopes.has(exactLive.draftScope)) {
            this.previewTargetByNavKey.set(`past:${effRecord.handle}`, Object.freeze({ scope: exactLive.draftScope }));
          } else {
            const lw = effRecord.lastWorkspace;
            const savedId = lw && !lw.deleted && savedRecById.has(lw.id)
              ? lw.id
              : savedIdsForSession(exactLive).find((id) => id !== currentWs?.id);
            if (savedId) {
              this.previewTargetByNavKey.set(
                `past:${effRecord.handle}`,
                Object.freeze({ scope: exactLive.draftScope, workspaceId: savedId }),
              );
            }
          }
        }
      }

      if (pushNav) {
        nextNavEntries.push({
          kind: "past",
          key: `past:${effRecord.handle}`,
          handle: rowHandle,
          record: effRecord,
          canNavigate,
        });
      }
    };

    for (const group of groups) {
      seenGroups.add(group.key);
      let groupEl = this.groupEls.get(group.key);
      if (!groupEl) {
        groupEl = this.doc.createElement("section");
        groupEl.className = "persea-agent-group";
        groupEl.setAttribute("role", "group");
        this.groupEls.set(group.key, groupEl);
      }
      groupEl.dataset.groupKind = group.kind;
      groupEl.setAttribute("aria-label", group.label);

      const head = renderAgentGroupHead(
        group,
        this.options.host === "workspace" ? { unassignedHint: "opens in new tab" } : undefined,
        this.doc,
        this.groupHeadEls.get(group.key),
      );
      this.groupHeadEls.set(group.key, head);
      head.setAttribute("aria-label", `${group.label}, ${group.items.length}`);

      const desiredRowEls: HTMLElement[] = [head];
      for (const item of group.items) {
        const { session } = item;
        const scope = session.draftScope;
        const place = placeOf(session);
        seenScopes.add(scope);
        nextOrderedScopes.push(scope);
        this.rowGroupByScope.set(scope, group);
        if (place) {
          // One without a label is in the Quick Shell of this page. A shell of a
          // page that cannot be opened from here is nowhere on screen.
          if (!place.label || place.workspaceId) {
            this.previewTargetByNavKey.set(scope, Object.freeze({ scope, quickShell: true, ...(place.workspaceId ? { workspaceId: place.workspaceId } : {}) }));
          }
        } else if (group.kind === "current") {
          this.previewTargetByNavKey.set(scope, Object.freeze({ scope }));
        } else if (group.kind === "saved" && group.workspaceId) {
          this.previewTargetByNavKey.set(scope, Object.freeze({ scope, workspaceId: group.workspaceId }));
        }

        const isWorkspaceHost = this.options.host === "workspace";
        const isCurrent = place
          ? scope === shownQuickShell
          : isWorkspaceHost
            ? (activeDraftScope !== null && scope === activeDraftScope)
            : (currentDraftScope !== null && scope === currentDraftScope);
        const inPane = isWorkspaceHost && group.kind === "current" && !isCurrent;
        const openInNewTab = isWorkspaceHost && group.kind === "none" && !isEphemeralAgent(session) && isOpenableSession(session);
        const selectable = isEphemeralAgent(session) || (isWorkspaceHost
          ? (group.kind === "none" ? openInNewTab : true)
          : !isCurrent && (this.options.isSelectable ? this.options.isSelectable(session) : isOpenableSession(session)));

        let href = "#";
        const homeId = place ? place.workspaceId : isWorkspaceHost && group.kind === "saved" ? group.workspaceId : undefined;
        if (homeId) {
          const rec = savedRecById.get(homeId);
          if (rec) {
            try { href = workspaceURL(this.win.location.href, rec.name); } catch { href = "#"; }
          }
        } else if (!isEphemeralAgent(session)) {
          try { href = unifiedAdoptURL(this.win.location.href, session, scrollback, "control"); } catch { href = "#"; }
        }

        const occHandle = session.agent?.handle;
        let patched = occHandle ? this.patchedRecords.get(occHandle) : undefined;
        if (patched && session.agent?.revision && session.agent.revision >= Number(patched.revision)) {
          this.patchedRecords.delete(occHandle!);
          patched = undefined;
        }
        const effectiveSession = patched && session.agent
          ? Object.freeze({
            ...session,
            agent: Object.freeze({
              ...session.agent,
              ...(patched.alias ? { alias: patched.alias } : { alias: undefined }),
              ...(patched.lineage ? { lineage: patched.lineage } : { lineage: undefined }),
              revision: Number(patched.revision) || session.agent.revision,
            }),
          })
          : session;

        const isEditingThis = Boolean(occHandle && this.editingHandle === occHandle && this.editingForm);
        const paneState = this.options.getPaneState?.(scope);
        const finishedKeys = this.options.getFinishedKeys?.();
        const finished = Boolean(finishedKeys && ((occHandle && finishedKeys.has(occHandle)) || finishedKeys.has(scope)));
        const prevHandleForScope = this.lastHandleByScope.get(scope);
        const handleChanged = Boolean(prevHandleForScope && occHandle && prevHandleForScope !== occHandle);
        if (occHandle) this.lastHandleByScope.set(scope, occHandle);

        const model: AgentRowModel<AgentTerminal> = {
          session: effectiveSession,
          rowId: buildRowId(this.menuId, scope, rowIndex++),
          href,
          selectable,
          current: isCurrent,
          currentLabel: place ? "Open" : isWorkspaceHost ? "Active" : "Current",
          ...(place ? { quickShell: place } : {}),
          inPane,
          ...(paneState ? { paneState } : {}),
          ...(finished ? { finished: true } : {}),
          ...(patched?.alias !== undefined ? { aliasOverride: patched.alias } : {}),
          editing: isEditingThis,
          ...(isEditingThis && this.editingForm ? { editFormId: this.editingForm.element.id } : {}),
          workspaceNames: workspaceNamesOf(session),
          extraWorkspaces: group.extraWorkspaces.get(scope) ?? [],
          showServerLabel,
          ...(showServerLabel ? { serverDisplayLabel: showRealmPrefix ? `${session.realm}/${session.server}` : session.server } : {}),
          canInsertRef: canInsert,
          ...(insertDisabledTitle ? { insertDisabledTitle } : {}),
          openInNewTab,
          nowMs,
        };

        let handle = this.rows.get(scope);
        if (!handle) {
          handle = createAgentRow<AgentTerminal>(model, {
            onActivate: (targetSession) => {
              const targetGroup = this.rowGroupByScope.get(targetSession.draftScope);
              this.activateSession(targetSession, targetGroup);
            },
            ...(this.options.onInsertRef ? { onInsertRef: this.options.onInsertRef } : {}),
            onEdit: (targetSession) => this.openEditorForLive(targetSession),
            ...(this.options.quickShells ? {
              onKeep: (targetSession: AgentTerminal) => {
                if (isEphemeralAgent(targetSession)) this.openQuickShell(targetSession, true);
              },
            } : {}),
            ...(this.options.onOpenLineage ? {
              onOpenLineage: (targetHandle: string) => {
                this.close(false);
                this.options.onOpenLineage!(targetHandle);
              },
            } : {}),
            onAnnounce: (msg) => this.announce(msg),
            ...(this.options.getDestinationRealm ? { getDestinationRealm: this.options.getDestinationRealm } : {}),
            ...(this.options.getInsertTarget ? { getInsertTarget: this.options.getInsertTarget } : {}),
          }, this.doc);
          this.rows.set(scope, handle);
        } else {
          handle.update(model);
          if (handleChanged) handle.flashChanged();
        }
        desiredRowEls.push(handle.element);
        if (isEditingThis && activeEditorEl) {
          desiredRowEls.push(activeEditorEl);
          editorMounted = true;
        }
        nextNavEntries.push({ kind: "live", key: scope, handle, scope });
      }

      const inlinePast = pastByLiveGroupKey.get(group.key);
      if (inlinePast && inlinePast.length > 0) {
        let divider = this.groupSubdividerEls.get(group.key);
        if (!divider) {
          divider = this.doc.createElement("div");
          divider.className = "persea-agent-group__subdivider";
          divider.setAttribute("aria-hidden", "true");
          divider.textContent = "Ended";
          this.groupSubdividerEls.set(group.key, divider);
        }
        desiredRowEls.push(divider);
        for (const rec of inlinePast) {
          renderPastRowInto(rec, false, desiredRowEls, true);
        }
      }

      // Reconcile group children in place via reconcileChildren so existing
      // focused rows keep exact DOM identity across 5-second background polls.
      reconcileChildren(groupEl, desiredRowEls);
      desiredTopEls.push(groupEl);
    }

    for (const [scope, handle] of Array.from(this.rows.entries())) {
      if (!seenScopes.has(scope)) {
        handle.dispose();
        this.rows.delete(scope);
        this.lastHandleByScope.delete(scope);
      }
    }
    for (const [key, el] of Array.from(this.groupEls.entries())) {
      if (!seenGroups.has(key)) {
        el.remove();
        this.groupEls.delete(key);
        this.groupHeadEls.delete(key);
        this.groupSubdividerEls.delete(key);
      }
    }

    if (trailingPast.length > 0) {
      const { section, toggleBtn, labelEl, countEl, rowsHost } = this.ensurePastSection();
      const headingText = isSearching
        ? `Past \u00b7 ${trailingPast.length} ${trailingPast.length === 1 ? "match" : "matches"}`
        : "Recently ended";
      const editingPastHere = Boolean(this.editingHandle && trailingPast.some((r) => r.handle === this.editingHandle));
      const expanded = editingPastHere || (isSearching ? !this.pastSearchCollapsed : this.pastExpanded);
      section.setAttribute("aria-label", headingText);
      labelEl.textContent = headingText;
      countEl.textContent = String(trailingPast.length);
      toggleBtn.setAttribute("aria-expanded", String(expanded));
      rowsHost.hidden = !expanded;

      const desiredPastEls: HTMLElement[] = [];
      for (const record of trailingPast) {
        renderPastRowInto(record, true, desiredPastEls, expanded);
      }

      if (expanded) {
        reconcileChildren(rowsHost, desiredPastEls);
      }
      desiredTopEls.push(section);
    }

    if (isSearching) {
      desiredTopEls.push(ensureSearchHistoryBtn());
    }

    for (const [handleKey, handle] of Array.from(this.pastRows.entries())) {
      if (!seenPastHandles.has(handleKey)) {
        handle.dispose();
        this.pastRows.delete(handleKey);
      }
    }

    // If the edited agent disappeared (e.g. filtered out by search or ended before past fetch caught up),
    // keep the editor mounted at the top of the list so the user never loses unsaved input!
    if (this.editingHandle && activeEditorEl && !editorMounted) {
      desiredTopEls.unshift(activeEditorEl);
    }

    reconcileChildren(this.listEl, desiredTopEls);

    this.orderedScopes = nextOrderedScopes;
    this.orderedNavEntries = nextNavEntries;
    if (this.activeNavKey && !nextNavEntries.some((entry) => entry.key === this.activeNavKey)) {
      this.activeNavKey = undefined;
      this.keyboardActive = false;
    }
    this.syncActiveRowDom(false);
    this.reconcilePreviewAfterRender();
    restoreEditorFocus();
  }
}
