import {
  isAgentOccupantEnabled,
  isAgentVisibleInAgentsView,
  readAgentPreferences,
  subscribeAgentPreferences,
  type AgentPreferences,
} from "./agent_preferences";
import {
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
  type AgentWorkspaceGroup,
} from "./agent_groups";
import { agentShortcutHint, createAgentRow, renderAgentGroupHead, type AgentRowHandle, type AgentRowModel } from "./agent_row";
import type { DashboardSession } from "./dashboard";
import { readScrollbackRows } from "./scrollback_preferences";
import { unifiedAdoptURL } from "./terminal_adopt_url";
import type { WorkspaceRecord } from "./workspace_api";
import { workspaceURL } from "./workspace_url";
import { refreshIcon } from "./workspace_icons";

export type AgentsMenuHostKind = "workspace" | "standalone";

export type AgentsMenuSummary = Readonly<{
  total: number;
  subagentCount: number;
  attention: boolean;
  attentionCount: number;
  visible: boolean;
}>;

export type AgentsMenuOptions = Readonly<{
  doc?: Document;
  win?: Window;
  host: AgentsMenuHostKind;
  id?: string;
  trigger: HTMLButtonElement;
  getSessions: () => readonly DashboardSession[];
  getInventoryAgeMs: () => number;
  getCurrentWorkspace?: () => AgentGroupCurrentWorkspace | undefined;
  getSavedWorkspaces: () => readonly WorkspaceRecord[];
  getActiveDraftScope?: () => string | null;
  getCurrentDraftScope?: () => string | null;
  isSelectable?: (session: DashboardSession) => boolean;
  onRefresh: () => Promise<boolean>;
  onOpenWorkspace?: (record: WorkspaceRecord, focusDraftScope: string) => void;
  onFocusCurrentPane?: (session: DashboardSession) => void;
  onSelectSession?: (session: DashboardSession) => void;
  onInsertRef?: (text: string, session: DashboardSession) => boolean;
  canInsertRef?: () => boolean;
  insertDisabledTitle?: () => string | undefined;
  onOpenAgentSettings?: () => void;
  onBeforeOpen?: () => void;
  onOpenChange?: (open: boolean) => void;
  onVisibilityChange?: (summary: AgentsMenuSummary) => void;
}>;

const STALE_OPEN_REFRESH_MS = 15_000;
const PAGE_JUMP_ROWS = 8;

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
  private readonly search: HTMLInputElement;
  private readonly subagentsBtn: HTMLButtonElement;
  private readonly subagentsCountEl: HTMLSpanElement;
  private readonly refreshBtn: HTMLButtonElement;
  private readonly statusEl: HTMLParagraphElement;
  private readonly listEl: HTMLDivElement;
  private readonly liveEl: HTMLDivElement;

  private readonly rows = new Map<string, AgentRowHandle>();
  private readonly groupEls = new Map<string, HTMLElement>();
  private readonly rowGroupByScope = new Map<string, AgentWorkspaceGroup<AgentGroupableItem>>();
  private orderedScopes: string[] = [];

  private prefs: AgentPreferences;
  private subagentsOverride?: boolean;
  private pinnedOrder?: ReadonlyMap<string, number>;
  private activeScope?: string;
  private keyboardActive = false;
  private openState = false;
  private disposed = false;
  private inflightRefresh?: Promise<void>;
  private refreshFailed = false;
  private lastSummaryKey = "";
  private lastEmptyKey = "";
  private readonly unsubscribePrefs: () => void;

  constructor(private readonly options: AgentsMenuOptions) {
    this.doc = options.doc ?? document;
    this.win = options.win ?? window;
    this.menuId = options.id ?? `persea-agents-menu-${++agentsMenuSerial}`;
    this.trigger = options.trigger;
    this.prefs = readAgentPreferences(this.win.localStorage);

    const root = this.doc.createElement("section");
    root.className = "persea-agents-menu";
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

    bar.append(search, subagentsBtn, refreshBtn);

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
    footEl.textContent = agentShortcutHint(true);

    const liveEl = this.doc.createElement("div");
    liveEl.className = "persea-agents-menu__live";
    liveEl.setAttribute("role", "status");
    liveEl.setAttribute("aria-live", "polite");

    root.append(bar, statusEl, listEl, footEl, liveEl);

    this.element = root;
    this.search = search;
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
      this.activeScope = undefined;
      this.keyboardActive = false;
      this.render();
    });
    search.addEventListener("blur", (event) => {
      const next = event.relatedTarget;
      if (next instanceof Node && this.element.contains(next)) return;
      this.keyboardActive = false;
      this.syncActiveRowDom(false);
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
      void this.refresh();
    });
    root.addEventListener("focusin", (event) => {
      const target = event.target;
      const row = target instanceof Element ? target.closest<HTMLElement>(".persea-agent-row") : null;
      const scope = row?.dataset.sessionScope;
      if (scope && this.rows.has(scope)) {
        this.activeScope = scope;
        this.keyboardActive = true;
        this.syncActiveRowDom(false);
      } else if (target === this.search) {
        this.activeScope = undefined;
        this.keyboardActive = false;
        this.syncActiveRowDom(false);
      }
    });
    root.addEventListener("keydown", (event) => this.handleKeyDown(event));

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

  summary(): AgentsMenuSummary {
    const sessions = this.options.getSessions();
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

  open(): void {
    if (this.disposed || this.openState) return;
    this.options.onBeforeOpen?.();
    this.openState = true;
    this.element.hidden = false;
    this.trigger.setAttribute("aria-expanded", "true");
    this.search.value = "";
    this.activeScope = undefined;
    this.keyboardActive = false;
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
    if (this.options.getInventoryAgeMs() > STALE_OPEN_REFRESH_MS) {
      void this.refresh();
    }
  }

  close(restoreFocus = false): void {
    if (this.disposed || !this.openState) return;
    this.openState = false;
    this.element.hidden = true;
    this.trigger.setAttribute("aria-expanded", "false");
    this.pinnedOrder = undefined;
    this.activeScope = undefined;
    this.keyboardActive = false;
    this.refreshFailed = false;
    this.statusEl.textContent = "";
    this.search.removeAttribute("aria-activedescendant");
    this.element.removeAttribute("aria-activedescendant");
    this.sync();
    this.options.onOpenChange?.(false);
    if (restoreFocus && this.trigger.isConnected && !this.trigger.hidden) {
      this.trigger.focus({ preventScroll: true });
    }
  }

  toggle(): void {
    if (this.openState) this.close(true);
    else this.open();
  }

  handleEscape(): boolean {
    if (!this.openState || this.disposed) return false;
    if (this.search.value !== "") {
      this.search.value = "";
      this.activeScope = undefined;
      this.keyboardActive = false;
      this.render();
      if (!this.isCoarsePointer()) this.search.focus({ preventScroll: true });
      return true;
    }
    this.close(true);
    return true;
  }

  refresh(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.inflightRefresh) return this.inflightRefresh;
    this.refreshBtn.disabled = true;
    this.refreshFailed = false;
    this.statusEl.textContent = "Refreshing\u2026";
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
      this.refreshBtn.disabled = false;
    });
    this.inflightRefresh = promise;
    return promise;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.openState = false;
    this.unsubscribePrefs();
    for (const handle of this.rows.values()) handle.dispose();
    this.rows.clear();
    this.groupEls.clear();
    this.rowGroupByScope.clear();
    this.element.remove();
  }

  private announce(message: string): void {
    this.liveEl.textContent = "";
    if (message) this.liveEl.textContent = message;
  }

  private activateSession(session: DashboardSession, group: AgentWorkspaceGroup<AgentGroupableItem> | undefined): void {
    if (this.disposed) return;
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

  private resolveTargetHandle(allowSoleMatch: boolean): AgentRowHandle | undefined {
    const focusedRow = this.doc.activeElement instanceof Element
      ? this.doc.activeElement.closest<HTMLElement>(".persea-agent-row")
      : null;
    const focusedScope = focusedRow?.dataset.sessionScope;
    if (focusedScope && this.rows.has(focusedScope)) {
      return this.rows.get(focusedScope);
    }
    if (this.activeScope && this.rows.has(this.activeScope)) {
      return this.rows.get(this.activeScope);
    }
    if (allowSoleMatch && this.search.value.trim() !== "" && this.orderedScopes.length === 1) {
      return this.rows.get(this.orderedScopes[0]!);
    }
    return undefined;
  }

  private handleKeyDown(event: KeyboardEvent): void {
    if (this.disposed || !this.openState || event.isComposing || event.keyCode === 229) return;
    const target = event.target;
    const isSearch = target === this.search;
    const isButton = target instanceof HTMLButtonElement && !target.classList.contains("persea-agent-row__act");
    const isCopyShortcut = (event.ctrlKey || event.metaKey) && !event.altKey && (event.key === "c" || event.key === "C");

    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.handleEscape();
      return;
    }

    if (isCopyShortcut) {
      if (event.shiftKey) {
        const handle = this.resolveTargetHandle(true);
        if (!handle) return;
        event.preventDefault();
        handle.triggerCopyJSON();
        return;
      }
      // Do not hijack text copy when the user highlighted text inside search or elsewhere.
      if (isSearch && this.search.selectionStart !== this.search.selectionEnd) return;
      if (!isSearch && (this.win.getSelection?.()?.toString().length ?? 0) > 0) return;
      const handle = this.resolveTargetHandle(true);
      if (!handle) return;
      event.preventDefault();
      handle.triggerCopyRef();
      return;
    }

    if (event.ctrlKey || event.metaKey || event.altKey) return;

    if (event.key === "Enter" && event.shiftKey) {
      if (isButton) return;
      const handle = this.resolveTargetHandle(true);
      if (!handle) return;
      event.preventDefault();
      handle.triggerInsertRef();
      return;
    }

    if (event.key === "Enter" && !event.shiftKey) {
      if (isButton) return;
      if (target instanceof HTMLAnchorElement && target.classList.contains("persea-agent-row__main")) {
        return; // Allow native anchor activation.
      }
      const handle = this.resolveTargetHandle(true);
      if (!handle) return;
      const scope = handle.element.dataset.sessionScope;
      if (!scope) return;
      const group = this.rowGroupByScope.get(scope);
      const session = this.options.getSessions().find((s) => s.draftScope === scope);
      if (!session) return;
      event.preventDefault();
      if (handle.mainLink.target === "_blank") {
        handle.mainLink.click();
        return;
      }
      this.activateSession(session, group);
      return;
    }

    if (this.orderedScopes.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End" || event.key === "PageDown" || event.key === "PageUp") {
      if ((event.key === "Home" || event.key === "End") && isSearch && this.search.value !== "" && !this.keyboardActive) {
        return;
      }
      event.preventDefault();
      const len = this.orderedScopes.length;
      const focusedRow = this.doc.activeElement instanceof Element
        ? this.doc.activeElement.closest<HTMLElement>(".persea-agent-row")
        : null;
      const focusedScope = focusedRow?.dataset.sessionScope;
      const curIdx = focusedScope
        ? this.orderedScopes.indexOf(focusedScope)
        : (this.activeScope ? this.orderedScopes.indexOf(this.activeScope) : -1);
      if (event.key === "ArrowUp" && curIdx === 0 && !this.isCoarsePointer()) {
        this.activeScope = undefined;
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
      this.activeScope = this.orderedScopes[nextIdx];
      this.keyboardActive = true;
      this.syncActiveRowDom(true, true);
    }
  }

  private syncActiveRowDom(scrollIntoView: boolean, moveFocus = false): void {
    for (const [scope, handle] of this.rows) {
      const active = this.keyboardActive && scope === this.activeScope;
      handle.setKeyboardActive(active);
      if (active) {
        if (moveFocus) handle.mainLink.focus({ preventScroll: true });
        if (scrollIntoView) handle.element.scrollIntoView?.({ block: "nearest" });
      }
    }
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

    for (const session of sessions) {
      distinctServers.add(`${session.realm}\0${session.server}`);
      distinctRealms.add(session.realm);
      if (!isAgentOccupantEnabled(session.agent, this.prefs)) continue;
      totalAgents += 1;
      if (isSubagentRole(session.agent.role)) totalSubagents += 1;
      if (!isAgentVisibleInAgentsView(session.agent, this.prefs, showSubagents)) continue;

      const allNames = savedIdsForSession(session)
        .map((id) => savedNameById.get(id))
        .filter((name): name is string => Boolean(name));
      if (currentWs?.scratch && currentWs.liveScopes.has(session.draftScope) && !allNames.includes(currentWs.name)) {
        allNames.unshift(currentWs.name);
      }
      if (!sessionMatchesAgentSearch(session, query, allNames)) continue;
      const tone = presentAgentState(session.agent, nowMs, session.outputActivity).tone;
      visibleItems.push({ session, tone });
    }

    this.subagentsBtn.hidden = totalSubagents === 0;
    this.subagentsBtn.setAttribute("aria-pressed", String(showSubagents));
    this.subagentsCountEl.textContent = String(totalSubagents);

    if (!this.inflightRefresh && !this.refreshFailed) {
      this.statusEl.textContent = "";
    }

    const groups = groupAgentsByWorkspace(visibleItems, {
      ...(currentWs ? { current: currentWs } : {}),
      saved: savedWorkspaceGroupSpecs(savedRecords, currentWs && !currentWs.scratch ? currentWs.id : undefined),
      savedIdsForSession,
      ...(this.pinnedOrder ? { pinnedOrder: this.pinnedOrder } : {}),
    });

    const showServerLabel = distinctServers.size > 1;
    const showRealmPrefix = distinctRealms.size > 1;
    const activeDraftScope = this.options.getActiveDraftScope?.() ?? null;
    const currentDraftScope = this.options.getCurrentDraftScope?.() ?? null;
    const canInsert = this.options.canInsertRef ? this.options.canInsertRef() : Boolean(this.options.onInsertRef);
    const insertDisabledTitle = this.options.insertDisabledTitle?.();
    const scrollback = readScrollbackRows();

    const nextOrderedScopes: string[] = [];
    const seenScopes = new Set<string>();
    const seenGroups = new Set<string>();
    this.rowGroupByScope.clear();

    if (groups.length === 0) {
      for (const handle of this.rows.values()) handle.dispose();
      this.rows.clear();
      this.groupEls.clear();
      this.orderedScopes = [];
      this.activeScope = undefined;
      this.syncActiveRowDom(false);

      const trimmedQuery = query.trim();
      const emptyKey = totalAgents === 0
        ? `none:${Boolean(this.options.onOpenAgentSettings)}`
        : trimmedQuery !== ""
          ? `query:${trimmedQuery}`
          : "subagents-hidden";
      if (this.lastEmptyKey === emptyKey && this.listEl.firstElementChild?.classList.contains("persea-agents-menu__empty")) {
        return;
      }
      this.lastEmptyKey = emptyKey;

      const empty = this.doc.createElement("div");
      empty.className = "persea-agents-menu__empty";
      const msg = this.doc.createElement("p");
      if (totalAgents === 0) {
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
      } else if (trimmedQuery !== "") {
        msg.textContent = `No agents match \u201c${trimmedQuery}\u201d.`;
        const clearBtn = this.doc.createElement("button");
        clearBtn.type = "button";
        clearBtn.className = "persea-agents-menu__empty-btn";
        clearBtn.textContent = "Clear";
        clearBtn.addEventListener("click", () => {
          this.search.value = "";
          this.activeScope = undefined;
          this.render();
          if (!this.isCoarsePointer()) this.search.focus({ preventScroll: true });
        });
        empty.append(msg, clearBtn);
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
      this.listEl.replaceChildren(empty);
      return;
    }
    this.lastEmptyKey = "";

    const desiredGroupEls: HTMLElement[] = [];
    let rowIndex = 0;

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
      );
      head.setAttribute("aria-label", `${group.label}, ${group.items.length}`);

      const desiredRowEls: HTMLElement[] = [head];
      for (const item of group.items) {
        const { session } = item;
        const scope = session.draftScope;
        seenScopes.add(scope);
        nextOrderedScopes.push(scope);
        this.rowGroupByScope.set(scope, group);

        const allNames = savedIdsForSession(session)
          .map((id) => savedNameById.get(id))
          .filter((name): name is string => Boolean(name));
        if (currentWs?.scratch && currentWs.liveScopes.has(scope) && !allNames.includes(currentWs.name)) {
          allNames.unshift(currentWs.name);
        }

        const isWorkspaceHost = this.options.host === "workspace";
        const isCurrent = isWorkspaceHost
          ? (activeDraftScope !== null && scope === activeDraftScope)
          : (currentDraftScope !== null && scope === currentDraftScope);
        const inPane = isWorkspaceHost && group.kind === "current" && !isCurrent;
        const openInNewTab = isWorkspaceHost && group.kind === "none" && isOpenableSession(session);
        const selectable = isWorkspaceHost
          ? (group.kind === "none" ? openInNewTab : true)
          : (!isCurrent && (this.options.isSelectable ? this.options.isSelectable(session) : isOpenableSession(session)));

        let href = "#";
        if (isWorkspaceHost && group.kind === "saved" && group.workspaceId) {
          const rec = savedRecById.get(group.workspaceId);
          if (rec) {
            try { href = workspaceURL(this.win.location.href, rec.name); } catch { href = "#"; }
          }
        } else {
          try { href = unifiedAdoptURL(this.win.location.href, session, scrollback, "control"); } catch { href = "#"; }
        }

        const model: AgentRowModel = {
          session,
          rowId: buildRowId(this.menuId, scope, rowIndex++),
          href,
          selectable,
          current: isCurrent,
          currentLabel: isWorkspaceHost ? "Active" : "Current",
          inPane,
          workspaceNames: allNames,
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
          handle = createAgentRow(model, {
            onActivate: (targetSession) => {
              const targetGroup = this.rowGroupByScope.get(targetSession.draftScope);
              this.activateSession(targetSession, targetGroup);
            },
            ...(this.options.onInsertRef ? { onInsertRef: this.options.onInsertRef } : {}),
            onAnnounce: (msg) => this.announce(msg),
          }, this.doc);
          this.rows.set(scope, handle);
        } else {
          handle.update(model);
        }
        desiredRowEls.push(handle.element);
      }

      // Reconcile group children in place to preserve DOM identity.
      let childChanged = groupEl.children.length !== desiredRowEls.length;
      if (!childChanged) {
        for (let i = 0; i < desiredRowEls.length; i += 1) {
          if (groupEl.children[i] !== desiredRowEls[i]) { childChanged = true; break; }
        }
      }
      if (childChanged) {
        for (let i = 0; i < desiredRowEls.length; i += 1) {
          const wanted = desiredRowEls[i]!;
          if (groupEl.children[i] !== wanted) {
            groupEl.insertBefore(wanted, groupEl.children[i] ?? null);
          }
        }
        while (groupEl.children.length > desiredRowEls.length) {
          groupEl.lastElementChild?.remove();
        }
      }
      desiredGroupEls.push(groupEl);
    }

    for (const [scope, handle] of Array.from(this.rows.entries())) {
      if (!seenScopes.has(scope)) {
        handle.dispose();
        this.rows.delete(scope);
      }
    }
    for (const [key, el] of Array.from(this.groupEls.entries())) {
      if (!seenGroups.has(key)) {
        el.remove();
        this.groupEls.delete(key);
      }
    }

    // Replace empty-state placeholder if present, else reconcile group order in place.
    const hasEmptyPlaceholder = this.listEl.querySelector(".persea-agents-menu__empty") !== null;
    if (hasEmptyPlaceholder) {
      this.listEl.replaceChildren(...desiredGroupEls);
    } else {
      let groupOrderChanged = this.listEl.children.length !== desiredGroupEls.length;
      if (!groupOrderChanged) {
        for (let i = 0; i < desiredGroupEls.length; i += 1) {
          if (this.listEl.children[i] !== desiredGroupEls[i]) { groupOrderChanged = true; break; }
        }
      }
      if (groupOrderChanged) {
        for (let i = 0; i < desiredGroupEls.length; i += 1) {
          const wanted = desiredGroupEls[i]!;
          if (this.listEl.children[i] !== wanted) {
            this.listEl.insertBefore(wanted, this.listEl.children[i] ?? null);
          }
        }
        while (this.listEl.children.length > desiredGroupEls.length) {
          this.listEl.lastElementChild?.remove();
        }
      }
    }

    this.orderedScopes = nextOrderedScopes;
    if (this.activeScope && !seenScopes.has(this.activeScope)) {
      this.activeScope = undefined;
      this.keyboardActive = false;
    }
    this.syncActiveRowDom(false);
  }
}
