import type { DashboardInventory, DashboardSession } from "./dashboard";
import { bindTapActivation } from "./tap_activation";
import { compareSessionNames, knownOutputTime, outputActivityLabel } from "./session_metadata";
import { preserveFocus, reconcileChildren } from "./dashboard_dom";
import {
  PREVIEW_EYE_ICON_PATH,
  formatPreviewMeta,
  renderTrimmedTerminalPreview,
  type SessionPreview,
  type SessionPreviewOutcome,
} from "./terminal_preview";
import { unifiedTheme, type UnifiedTheme } from "./unified_themes";
import { unifiedAdoptURL } from "./terminal_adopt_url";
import { workspaceURL } from "./workspace_url";
import { renderWorkspaceDiagram } from "./workspace_diagram";
import { workspaceFolderIcon } from "./workspace_icons";
import { leafEntries } from "./workspace_model";
import type { WorkspaceRecord } from "./workspace_api";
import {
  agentProviderDescriptor,
  agentRoleLabel,
  buildAgentDescriptorJSON,
  formatAgentHandoffBlock,
  formatAgentTooltip,
  isSubagentRole,
  presentAgentState,
  sessionMatchesAgentSearch,
  shortAgentID,
} from "./agent_catalog";
import {
  isAgentOccupantEnabled,
  isAgentVisibleInAgentsView,
  readAgentPreferences,
  subscribeAgentPreferences,
  type AgentPreferences,
} from "./agent_preferences";
import { copyTextDeviceLocal } from "./terminal_links_ui";

export function normalizeSessionFilter(query: string): string { return query.trim().toLowerCase(); }

export function sessionMatchesFilter(session: Pick<DashboardSession, "name" | "aliases"> & Partial<Pick<DashboardSession, "realm" | "server" | "role" | "note" | "paneCommand" | "panePath" | "agent">>, query: string): boolean {
  const normalized = normalizeSessionFilter(query);
  if (normalized === "") return true;
  if ([session.name, ...session.aliases.map((alias) => alias.displayAlias)]
    .some((label) => label.toLowerCase().includes(normalized))) return true;
  if (session.agent) {
    const provider = agentProviderDescriptor(session.agent.kind);
    const fields = [
      session.agent.kind,
      provider.label,
      session.agent.id ?? "",
      session.agent.launchCwd ?? "",
      session.agent.title ?? "",
      session.agent.role ?? "",
    ];
    if (fields.some((f) => f !== "" && f.toLowerCase().includes(normalized))) return true;
  }
  return false;
}

export function effectiveCollapse(collapsed: boolean, filterActive: boolean): boolean { return collapsed && !filterActive; }

export type SessionListServer = Readonly<{ key: string; hasError: boolean; sessions: readonly Pick<DashboardSession, "name" | "aliases">[] }>;
export type SessionListRealm = Readonly<{ hasError: boolean; servers: readonly SessionListServer[] }>;
export type SessionListPresentation = Readonly<{ filterActive: boolean; realms: readonly Readonly<{ visible: boolean; servers: readonly Readonly<{ visible: boolean; collapsed: boolean; sessions: readonly boolean[] }>[] }>[] }>;

export function sessionListPresentation(realms: readonly SessionListRealm[], query: string, collapsedGroups: ReadonlySet<string>): SessionListPresentation {
  const filterActive = normalizeSessionFilter(query) !== "";
  return {
    filterActive,
    realms: realms.map((realm) => {
      let visibleServers = 0;
      const servers = realm.servers.map((server) => {
        const sessions = server.sessions.map((session) => sessionMatchesFilter(session, query));
        const matches = sessions.filter((visible) => visible).length;
        const visible = !filterActive || matches > 0 || server.hasError;
        if (visible) visibleServers += 1;
        return { visible, collapsed: effectiveCollapse(collapsedGroups.has(server.key), filterActive), sessions };
      });
      return { visible: !(filterActive && visibleServers === 0 && !realm.hasError), servers };
    }),
  };
}

export function filterSessionList<S extends Pick<DashboardSession, "name" | "aliases">>(sessions: readonly S[], query: string): readonly S[] {
  return sessions.filter((session) => sessionMatchesFilter(session, query));
}

export type SessionSwitcherGroup = Readonly<{
  key: string;
  realm: string;
  realmLabel: string;
  server: string;
  sessions: readonly DashboardSession[];
}>;
export type SessionSwitcherSortMode = "output" | "name";
export type OutputFreshness = "active" | "recent" | "idle" | "unknown";

export type SessionSwitcherInventory = Readonly<{
  sessions: readonly DashboardSession[];
  groups?: readonly SessionSwitcherGroup[];
  // The order of the read that produced this list (inventory_read_order.ts).
  readOrder?: number;
  favoritesRevision?: number;
}>;
export type SessionSwitcherRow = Readonly<{
  session: DashboardSession;
  selectable: boolean;
  current: boolean;
  favorite: boolean;
  reason: string;
  activityLabel: string;
  compactActivityLabel: string;
  freshness: OutputFreshness;
  commandLabel: string;
  statusLabel: string;
  groupKey: string;
  realmLabel: string;
  serverLabel: string;
  primaryAlias: string;
  geometryLabel: string;
  attachmentLabel: string;
}>;

export function compactOutputActivityLabel(activity: number | undefined, nowMs = Date.now()): string {
  const known = knownOutputTime(activity, nowMs);
  if (known === undefined) return "";
  const seconds = Math.max(0, Math.floor(nowMs / 1000) - known);
  if (seconds < 60) return "now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86_400)}d`;
}

export function outputFreshness(activity: number | undefined, nowMs = Date.now()): OutputFreshness {
  const known = knownOutputTime(activity, nowMs);
  if (known === undefined) return "unknown";
  const seconds = Math.max(0, Math.floor(nowMs / 1000) - known);
  if (seconds < 120) return "active";
  if (seconds < 1800) return "recent";
  return "idle";
}

export function soleSelectableSwitchTarget(rows: readonly SessionSwitcherRow[]): DashboardSession | undefined {
  let match: DashboardSession | undefined;
  for (const row of rows) {
    if (!row.selectable || row.current) continue;
    if (match !== undefined) return undefined;
    match = row.session;
  }
  return match;
}

export function switcherInventory(inventory: DashboardInventory, readOrder: number): SessionSwitcherInventory {
  const groups = inventory.realms.flatMap((realm) => realm.servers.map((server) => Object.freeze({
    key: `${realm.name}\u0000${server.label}`,
    realm: realm.name,
    realmLabel: realm.displayName,
    server: server.label,
    sessions: server.sessions,
  })));
  return Object.freeze({
    sessions: Object.freeze(groups.flatMap((group) => group.sessions)),
    groups: Object.freeze(groups),
    readOrder,
    ...(inventory.favoritesRevision === undefined ? {} : { favoritesRevision: inventory.favoritesRevision }),
  });
}

export function sessionSwitcherRows(
  inventory: SessionSwitcherInventory,
  currentDraftScope: string | null,
  query: string,
  blockedMessage: (session: DashboardSession) => string,
  nowMs = Date.now(),
  options?: Readonly<{ favorites?: ReadonlySet<string>; sort?: SessionSwitcherSortMode; pinnedOrder?: ReadonlyMap<string, number> }>,
): readonly SessionSwitcherRow[] {
  const favorites = options?.favorites;
  const sortMode = options?.sort ?? "output";
  const pinnedOrder = options?.pinnedOrder;
  const groupByScope = new Map<string, SessionSwitcherGroup>();
  for (const group of inventory.groups ?? []) for (const session of group.sessions) groupByScope.set(session.draftScope, group);
  const groupOrder = new Map<string, number>();
  const groupKey = (session: DashboardSession): string => `${session.realm}\u0000${session.server}`;
  for (const session of inventory.sessions) if (!groupOrder.has(groupKey(session))) groupOrder.set(groupKey(session), groupOrder.size);
  const compareWithinGroup = (a: DashboardSession, b: DashboardSession): number => {
    if (pinnedOrder && pinnedOrder.size > 0) {
      const rankA = pinnedOrder.get(a.draftScope);
      const rankB = pinnedOrder.get(b.draftScope);
      if (rankA !== undefined && rankB !== undefined && rankA !== rankB) return rankA - rankB;
      if (rankA !== undefined && rankB === undefined) return -1;
      if (rankA === undefined && rankB !== undefined) return 1;
    }
    if (favorites && favorites.size > 0) {
      const favDiff = Number(favorites.has(b.draftScope)) - Number(favorites.has(a.draftScope));
      if (favDiff !== 0) return favDiff;
    }
    if (sortMode === "output") {
      const timeA = knownOutputTime(a.outputActivity, nowMs) ?? -1;
      const timeB = knownOutputTime(b.outputActivity, nowMs) ?? -1;
      if (timeA !== timeB) return timeB - timeA;
    }
    return compareSessionNames(a, b);
  };
  return Object.freeze([...filterSessionList(inventory.sessions, query)].sort((a, b) => (groupOrder.get(groupKey(a))! - groupOrder.get(groupKey(b))!) || compareWithinGroup(a, b)).map((session) => {
    const selectable = session.unified?.state === "open" || session.unified?.state === "adoptable";
    const reason = selectable ? "" : session.unified ? blockedMessage(session) : "Unified terminal unavailable";
    const group = groupByScope.get(session.draftScope);
    const current = session.draftScope === currentDraftScope;
    const favorite = favorites?.has(session.draftScope) === true;
    const activity = outputActivityLabel(session.outputActivity, nowMs);
    const commandLabel = session.paneCommand?.trim() ?? "";
    return Object.freeze({
      session,
      selectable,
      current,
      favorite,
      reason,
      activityLabel: activity,
      compactActivityLabel: compactOutputActivityLabel(session.outputActivity, nowMs),
      freshness: outputFreshness(session.outputActivity, nowMs),
      commandLabel,
      statusLabel: reason || activity,
      groupKey: group?.key ?? `${session.realm}\u0000${session.server}`,
      realmLabel: group?.realmLabel ?? session.realm,
      serverLabel: group?.server ?? session.server,
      primaryAlias: session.aliases[0]?.displayAlias ?? "",
      geometryLabel: `${session.width}\u00d7${session.height}`,
      attachmentLabel: `${session.attached} attached`,
    });
  }));
}

export type SessionSwitcherViewOptions = Readonly<{
  root: HTMLElement;
  // The panel or sheet that holds root; revealing a row scrolls nothing
  // outside it.
  surface: HTMLElement;
  currentDraftScope(): string | null;
  blockedMessage(session: DashboardSession): string;
  select(session: DashboardSession): void;
  interactionGeneration(): number;
  fetchPreview?: (session: DashboardSession, signal: AbortSignal) => Promise<SessionPreviewOutcome>;
  theme?: () => UnifiedTheme;
  // Live incarnation keys currently open in sibling panes of the same
  // workspace. Clicking one focuses the sibling pane rather than displacing its
  // control lease, and its href targets a read-only observe mirror.
  siblingLiveScopes?: () => ReadonlySet<string>;
  focusSibling?: (session: DashboardSession) => void;
  // Optional in-workspace (and later desktop /terminal promotion) split actions
  // beside each selectable non-duplicate session row, evaluated per direction
  // so depth-limited trees never enable an impossible split axis.
  canSplitSession?: (session: DashboardSession, direction: "row" | "column") => boolean;
  splitSession?: (session: DashboardSession, direction: "row" | "column") => void;
  // Optional saved-workspace loader for the single-terminal Sessions |
  // Workspaces view toggle. Loaded lazily when the operator switches to
  // Workspaces so normal session switching incurs zero extra network traffic.
  loadWorkspaces?: (signal: AbortSignal) => Promise<readonly WorkspaceRecord[]>;
  // Optional reference-insertion callback (stages a formatted agent/session
  // handoff block into the current terminal's composer without sending to PTY).
  insertReference?: (text: string, session: DashboardSession) => boolean;
  // Optional saved-workspace lookup for per-workspace filtering & badges.
  workspaceNamesForSession?: (session: DashboardSession) => readonly string[];
  activeWorkspaceLabel?: () => string | undefined;
}>;

let previewPanelSerial = 0;
let switcherOptionSerial = 0;

function createPreviewEyeIcon(): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("persea-session-switcher__preview-icon");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", PREVIEW_EYE_ICON_PATH);
  svg.append(path);
  return svg;
}

// One DOM renderer shared by single-terminal and workspace pane controllers.
// It owns presentation only: the pane-local controller owns inventory and the
// identity transaction, and trusted tap activation prevents a scrolling row
// from becoming a switch.
// Brings the row into view in each box that scrolls it, from the list out to
// the surface (the tag panel, or the quick-actions sheet in which the list
// grows), innermost first. Nothing outside the surface moves, not the page
// and not the terminal; the keyboard focus stays; a box that already shows
// the whole row is left where it is.
function revealRow(row: HTMLElement, list: HTMLElement, surface: HTMLElement): void {
  for (let box: HTMLElement | null = list; box; box = box === surface ? null : box.parentElement) {
    if (box.scrollHeight <= box.clientHeight || !/auto|scroll/.test(getComputedStyle(box).overflowY)) continue;
    const bounds = box.getBoundingClientRect();
    const target = row.getBoundingClientRect();
    if (target.top < bounds.top || target.bottom > bounds.bottom) {
      if (target.height >= bounds.height) box.scrollTop += target.top - bounds.top;
      else box.scrollTop += target.top + target.height / 2 - (bounds.top + bounds.height / 2);
    }
  }
}

type RowEntry = {
  item: HTMLDivElement;
  button: HTMLAnchorElement;
  previewButton: HTMLButtonElement;
  previewPanel: HTMLDivElement;
  previewScreen: HTMLPreElement;
  previewMeta: HTMLSpanElement;
  previewNotice: HTMLOutputElement;
  previewRefresh: HTMLButtonElement;
  paintedSnapshot?: SessionPreview;
  paintedThemeId?: string;
  currentRow: () => SessionSwitcherRow;
  update(row: SessionSwitcherRow): void;
  dispose(): void;
};

type WorkspaceItemEntry = {
  link: HTMLAnchorElement;
  dispose(): void;
};

function workspaceFreshness(record: WorkspaceRecord, inventory: SessionSwitcherInventory, nowMs: number): OutputFreshness {
  let latest: number | undefined;
  for (const entry of leafEntries(record.tree)) {
    const match = inventory.sessions.find(
      (session) => session.realm === entry.leaf.session.realm
        && session.server === entry.leaf.session.server
        && session.name === entry.leaf.session.name,
    );
    const known = knownOutputTime(match?.outputActivity, nowMs);
    if (known !== undefined && (latest === undefined || known > latest)) latest = known;
  }
  return outputFreshness(latest, nowMs);
}

function workspaceMatchesFilter(record: WorkspaceRecord, query: string): boolean {
  const normalized = normalizeSessionFilter(query);
  if (normalized === "") return true;
  if (record.name.toLowerCase().includes(normalized)) return true;
  if (record.description && record.description.toLowerCase().includes(normalized)) return true;
  return (record.tags ?? []).some((tag) => tag.toLowerCase().includes(normalized));
}

export type SessionSwitcherHostCallbacks = Readonly<{
  siblingLiveScopes?: () => ReadonlySet<string>;
  focusSibling?: (session: DashboardSession) => void;
  canSplitSession?: (session: DashboardSession, direction: "row" | "column") => boolean;
  splitSession?: (session: DashboardSession, direction: "row" | "column") => void;
  loadWorkspaces?: (signal: AbortSignal) => Promise<readonly WorkspaceRecord[]>;
  insertReference?: (text: string, session: DashboardSession) => boolean;
  workspaceNamesForSession?: (session: DashboardSession) => readonly string[];
  activeWorkspaceLabel?: () => string | undefined;
}>;

export class SessionSwitcherView {
  readonly search: HTMLInputElement;
  readonly sortButton: HTMLButtonElement;
  readonly refresh: HTMLButtonElement;
  private readonly sortLabel: HTMLSpanElement;
  private readonly list: HTMLDivElement;
  private readonly modesBar: HTMLDivElement;
  private readonly agentFiltersBar: HTMLDivElement;
  private readonly agentScopeButton: HTMLButtonElement;
  private readonly agentSubagentsButton: HTMLButtonElement;
  private readonly liveStatus: HTMLOutputElement;
  private readonly workspaceList: HTMLDivElement;
  private readonly sessionsTab: HTMLButtonElement;
  private readonly agentsTab: HTMLButtonElement;
  private readonly workspacesTab: HTMLButtonElement;
  private hostCallbacks: SessionSwitcherHostCallbacks;
  private agentPrefs: AgentPreferences = readAgentPreferences();
  private viewMode: "sessions" | "agents" | "workspaces" = "sessions";
  private agentsWorkspaceOnly = false;
  private agentsShowSubagentsOverride?: boolean;
  private workspaces: readonly WorkspaceRecord[] = [];
  private workspacesLoaded = false;
  private workspacesLoading = false;
  private workspacesError = "";
  private workspacesAbort?: AbortController;
  private workspacesGeneration = 0;
  private readonly workspaceItemDisposers: (() => void)[] = [];
  private renderedWorkspaceItems: Array<Readonly<{ record: WorkspaceRecord; link: HTMLAnchorElement; href: string }>> = [];
  private keyboardActiveScope: string | undefined;
  private keyboardActiveWorkspaceId: string | undefined;
  // Set when the panel opens in Name sort. The first render that shows the
  // current session in a visible list brings it into view, once, so the
  // operator's own scrolling is kept. In Output sort, opening stays at top so
  // favorites and latest-output sessions are immediately visible.
  private revealPending = false;
  private popoverOpen = false;
  private pinnedOrder: ReadonlyMap<string, number> | undefined;
  private inventory: SessionSwitcherInventory = Object.freeze({ sessions: Object.freeze([]) });
  private favorites: ReadonlySet<string> = new Set();
  private sortMode: SessionSwitcherSortMode = "output";
  private openPreviewScope: string | undefined;
  private previewAbort: AbortController | undefined;
  private previewBusyScope: string | undefined;
  private previewGeneration = 0;
  private readonly previewSnapshots = new Map<string, SessionPreview>();
  private readonly previewErrors = new Map<string, string>();
  private readonly rowNodes = new Map<string, RowEntry>();
  private readonly cleanup: (() => void)[] = [];

  constructor(private readonly options: SessionSwitcherViewOptions) {
    this.hostCallbacks = Object.freeze({
      ...(options.siblingLiveScopes ? { siblingLiveScopes: options.siblingLiveScopes } : {}),
      ...(options.focusSibling ? { focusSibling: options.focusSibling } : {}),
      ...(options.canSplitSession ? { canSplitSession: options.canSplitSession } : {}),
      ...(options.splitSession ? { splitSession: options.splitSession } : {}),
      ...(options.loadWorkspaces ? { loadWorkspaces: options.loadWorkspaces } : {}),
      ...(options.insertReference ? { insertReference: options.insertReference } : {}),
      ...(options.workspaceNamesForSession ? { workspaceNamesForSession: options.workspaceNamesForSession } : {}),
      ...(options.activeWorkspaceLabel ? { activeWorkspaceLabel: options.activeWorkspaceLabel } : {}),
    });
    this.search = document.createElement("input");
    this.search.type = "search";
    this.search.className = "persea-session-switcher__search";
    this.search.placeholder = "Search sessions";
    this.search.setAttribute("aria-label", "Search sessions");
    this.sortButton = document.createElement("button");
    this.sortButton.type = "button";
    this.sortButton.className = "persea-session-switcher__sort";
    const sortIcon = document.createElement("span");
    sortIcon.className = "persea-session-switcher__sort-icon";
    sortIcon.setAttribute("aria-hidden", "true");
    sortIcon.textContent = "⇅";
    this.sortLabel = document.createElement("span");
    this.sortLabel.className = "persea-session-switcher__sort-label";
    this.sortButton.append(sortIcon, this.sortLabel);
    this.syncSortButton();
    this.cleanup.push(bindTapActivation(this.sortButton, () => {
      this.sortMode = this.sortMode === "output" ? "name" : "output";
      this.revealPending = false;
      this.pinnedOrder = undefined;
      this.clearKeyboardActive();
      this.syncSortButton();
      preserveFocus(() => this.render());
      if (this.popoverOpen) this.capturePinnedOrder();
      this.list.scrollTop = 0;
      this.options.surface.scrollTop = 0;
    }, () => undefined, () => this.sortButton.isConnected, this.options.interactionGeneration));
    this.refresh = document.createElement("button");
    this.refresh.type = "button";
    this.refresh.className = "persea-session-switcher__refresh";
    this.refresh.textContent = "↻";
    this.refresh.title = "Refresh sessions";
    this.refresh.setAttribute("aria-label", "Refresh sessions");
    this.list = document.createElement("div");
    this.list.className = "persea-session-switcher__list";
    this.list.setAttribute("aria-label", "Available sessions");
    const controls = document.createElement("div");
    controls.className = "persea-session-switcher__controls";
    controls.append(this.search, this.sortButton, this.refresh);
    options.root.classList.add("persea-session-switcher");
    const modes = document.createElement("div");
    modes.className = "persea-session-switcher__modes";
    modes.setAttribute("role", "tablist");
    modes.setAttribute("aria-label", "Switch list");
    const sessionsTab = document.createElement("button");
    sessionsTab.type = "button";
    sessionsTab.className = "persea-session-switcher__mode";
    sessionsTab.setAttribute("role", "tab");
    sessionsTab.setAttribute("aria-selected", "true");
    sessionsTab.textContent = "Sessions";
    const agentsTab = document.createElement("button");
    agentsTab.type = "button";
    agentsTab.className = "persea-session-switcher__mode";
    agentsTab.setAttribute("role", "tab");
    agentsTab.setAttribute("aria-selected", "false");
    agentsTab.textContent = "Agents";
    agentsTab.hidden = true;
    const workspacesTab = document.createElement("button");
    workspacesTab.type = "button";
    workspacesTab.className = "persea-session-switcher__mode";
    workspacesTab.setAttribute("role", "tab");
    workspacesTab.setAttribute("aria-selected", "false");
    workspacesTab.textContent = "Workspaces";
    workspacesTab.hidden = !options.loadWorkspaces;
    modes.append(sessionsTab, agentsTab, workspacesTab);
    modes.hidden = !options.loadWorkspaces;
    this.modesBar = modes;
    this.sessionsTab = sessionsTab;
    this.agentsTab = agentsTab;
    this.workspacesTab = workspacesTab;

    const agentFilters = document.createElement("div");
    agentFilters.className = "persea-session-switcher__agent-filters";
    agentFilters.hidden = true;
    const scopeBtn = document.createElement("button");
    scopeBtn.type = "button";
    scopeBtn.className = "persea-session-switcher__filter-chip";
    scopeBtn.setAttribute("aria-pressed", "false");
    scopeBtn.textContent = "This workspace";
    const subBtn = document.createElement("button");
    subBtn.type = "button";
    subBtn.className = "persea-session-switcher__filter-chip";
    subBtn.setAttribute("aria-pressed", "true");
    subBtn.textContent = "Sub-agents";
    agentFilters.append(scopeBtn, subBtn);
    this.agentFiltersBar = agentFilters;
    this.agentScopeButton = scopeBtn;
    this.agentSubagentsButton = subBtn;

    const wsList = document.createElement("div");
    wsList.className = "persea-session-switcher__workspaces";
    wsList.setAttribute("aria-label", "Saved workspaces");
    wsList.hidden = true;
    this.workspaceList = wsList;
    const liveStatus = document.createElement("output");
    liveStatus.className = "persea-session-switcher__live-status";
    liveStatus.setAttribute("role", "status");
    liveStatus.setAttribute("aria-live", "polite");
    this.liveStatus = liveStatus;
    this.cleanup.push(
      bindTapActivation(sessionsTab, () => this.setViewMode("sessions"), () => undefined, () => sessionsTab.isConnected, this.options.interactionGeneration),
      bindTapActivation(agentsTab, () => this.setViewMode("agents"), () => undefined, () => agentsTab.isConnected, this.options.interactionGeneration),
      bindTapActivation(workspacesTab, () => this.setViewMode("workspaces"), () => undefined, () => workspacesTab.isConnected, this.options.interactionGeneration),
      bindTapActivation(scopeBtn, () => {
        this.agentsWorkspaceOnly = !this.agentsWorkspaceOnly;
        this.render();
      }, () => undefined, () => scopeBtn.isConnected, this.options.interactionGeneration),
      bindTapActivation(subBtn, () => {
        const cur = this.agentsShowSubagentsOverride ?? this.agentPrefs.showSubagents;
        this.agentsShowSubagentsOverride = !cur;
        this.render();
      }, () => undefined, () => subBtn.isConnected, this.options.interactionGeneration),
      subscribeAgentPreferences((next) => {
        this.agentPrefs = next;
        if (!next.enabled && this.viewMode === "agents") this.setViewMode("sessions");
        else this.render();
      }),
    );
    options.root.append(modes, controls, agentFilters, liveStatus, this.list, wsList);
    const onSearchInput = (): void => {
      this.clearKeyboardActive();
      if (this.viewMode === "workspaces") this.renderWorkspaces();
      else this.render();
    };
    const onSearchBlur = (): void => {
      this.clearKeyboardActive();
    };
    const onSearchKeydown = (event: KeyboardEvent): void => {
      if (
        !event.isTrusted
        || event.altKey
        || event.ctrlKey
        || event.metaKey
        || event.shiftKey
        || event.isComposing
        || event.keyCode === 229
      ) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
        const hasActive = this.viewMode === "workspaces"
          ? this.keyboardActiveWorkspaceId !== undefined
          : this.keyboardActiveScope !== undefined;
        if ((event.key === "Home" || event.key === "End") && this.search.value !== "" && !hasActive) return;
        const moved = this.moveKeyboardActive(event.key);
        if (moved) event.preventDefault();
        return;
      }
      if (event.key !== "Enter" || event.repeat) return;
      if (this.viewMode === "workspaces") {
        if (this.keyboardActiveWorkspaceId !== undefined) {
          const active = this.renderedWorkspaceItems.find((item) => item.record.workspaceId === this.keyboardActiveWorkspaceId);
          if (active) {
            event.preventDefault();
            window.location.assign(active.href);
            return;
          }
        }
        if (normalizeSessionFilter(this.search.value) === "") return;
        const matches = this.workspaces.filter((record) => workspaceMatchesFilter(record, this.search.value));
        if (matches.length !== 1) return;
        event.preventDefault();
        window.location.assign(workspaceURL(window.location.href, matches[0]!.name));
        return;
      }
      if (this.keyboardActiveScope !== undefined) {
        const active = this.navigableSessionEntries().find(({ row }) => row.session.draftScope === this.keyboardActiveScope);
        if (active) {
          event.preventDefault();
          this.activateSessionTarget(active.row.session);
          return;
        }
      }
      if (normalizeSessionFilter(this.search.value) === "") return;
      const target = soleSelectableSwitchTarget(this.rows());
      if (!target) return;
      event.preventDefault();
      this.activateSessionTarget(target);
    };
    this.search.addEventListener("input", onSearchInput);
    this.search.addEventListener("keydown", onSearchKeydown);
    this.search.addEventListener("blur", onSearchBlur);
    this.cleanup.push(
      () => this.search.removeEventListener("input", onSearchInput),
      () => this.search.removeEventListener("keydown", onSearchKeydown),
      () => this.search.removeEventListener("blur", onSearchBlur),
    );
  }

  setViewMode(mode: "sessions" | "agents" | "workspaces"): void {
    if (mode === "workspaces" && !this.hostCallbacks.loadWorkspaces) return;
    if (mode === "agents" && !this.agentPrefs.enabled) return;
    if (this.viewMode === mode) {
      this.syncModesChrome();
      return;
    }
    this.viewMode = mode;
    this.clearKeyboardActive();
    this.syncModesChrome();
    if (mode === "workspaces") {
      this.closePreview();
      if (!this.workspacesLoaded && !this.workspacesLoading) void this.loadWorkspaces(false);
      else this.renderWorkspaces();
    } else {
      this.render();
    }
  }

  private syncModesChrome(): void {
    const isWorkspaces = this.viewMode === "workspaces";
    const isAgents = this.viewMode === "agents";
    const hasWorkspacesTab = this.hostCallbacks.loadWorkspaces !== undefined;
    const agentCount = this.agentPrefs.enabled
      ? this.inventory.sessions.filter((s) => isAgentOccupantEnabled(s.agent, this.agentPrefs)).length
      : 0;
    const showAgentsTab = this.agentPrefs.enabled && (agentCount > 0 || isAgents || hasWorkspacesTab);
    this.agentsTab.hidden = !showAgentsTab;
    // Keep the visible tab label fixed ("Agents") so count changes never shift
    // tab widths; announce the count accessibly in aria-label and title.
    this.agentsTab.textContent = "Agents";
    this.agentsTab.setAttribute("aria-label", agentCount > 0 ? `Agents (${agentCount})` : "Agents");
    this.agentsTab.title = agentCount > 0 ? `${agentCount} active agent${agentCount === 1 ? "" : "s"}` : "Agents";
    this.workspacesTab.hidden = !hasWorkspacesTab;
    this.modesBar.hidden = !hasWorkspacesTab && !showAgentsTab;
    this.sessionsTab.setAttribute("aria-selected", String(this.viewMode === "sessions"));
    this.agentsTab.setAttribute("aria-selected", String(isAgents));
    this.workspacesTab.setAttribute("aria-selected", String(isWorkspaces));
    this.list.hidden = isWorkspaces;
    this.list.dataset.viewMode = this.viewMode;
    this.workspaceList.hidden = !isWorkspaces;
    this.sortButton.hidden = isWorkspaces;
    this.search.placeholder = isWorkspaces
      ? "Search workspaces"
      : isAgents
        ? "Search agents, IDs, projects…"
        : "Search sessions";
    this.search.setAttribute("aria-label", this.search.placeholder);
    this.refresh.title = isWorkspaces ? "Refresh workspaces" : isAgents ? "Refresh agents" : "Refresh sessions";
    this.refresh.setAttribute("aria-label", this.refresh.title);
  }

  setHostCallbacks(next: SessionSwitcherHostCallbacks): void {
    this.hostCallbacks = next;
    if (!next.loadWorkspaces) {
      this.workspacesAbort?.abort();
      this.workspacesAbort = undefined;
      if (this.viewMode === "workspaces") this.viewMode = "sessions";
      this.workspaceList.hidden = true;
    }
    this.syncModesChrome();
    this.render();
  }

  refreshWorkspacesIfVisible(): boolean {
    if (this.viewMode !== "workspaces" || !this.hostCallbacks.loadWorkspaces) return false;
    void this.loadWorkspaces(true);
    return true;
  }

  private async loadWorkspaces(force: boolean): Promise<void> {
    if (!this.hostCallbacks.loadWorkspaces) return;
    if (this.workspacesLoading && !force) return;
    this.workspacesAbort?.abort();
    const controller = new AbortController();
    this.workspacesAbort = controller;
    const generation = ++this.workspacesGeneration;
    this.workspacesLoading = true;
    this.workspacesError = "";
    this.renderWorkspaces();
    try {
      const records = await this.hostCallbacks.loadWorkspaces(controller.signal);
      if (controller.signal.aborted || generation !== this.workspacesGeneration) return;
      this.workspaces = records;
      this.workspacesLoaded = true;
      this.workspacesError = "";
    } catch {
      if (controller.signal.aborted || generation !== this.workspacesGeneration) return;
      this.workspacesError = "Workspaces could not be loaded right now.";
    } finally {
      if (generation === this.workspacesGeneration) {
        if (this.workspacesAbort === controller) this.workspacesAbort = undefined;
        this.workspacesLoading = false;
        this.renderWorkspaces();
      }
    }
  }

  private renderWorkspaces(): void {
    const container = this.workspaceList;
    if (!container) return;
    for (const dispose of this.workspaceItemDisposers.splice(0)) dispose();
    this.renderedWorkspaceItems = [];
    if (this.workspacesLoading && !this.workspacesLoaded) {
      const loading = document.createElement("p");
      loading.className = "persea-session-switcher__empty";
      loading.setAttribute("role", "status");
      loading.textContent = "Loading workspaces…";
      container.replaceChildren(loading);
      this.syncKeyboardActiveDom(false);
      return;
    }
    if (this.workspacesError !== "" && !this.workspacesLoaded) {
      const err = document.createElement("p");
      err.className = "persea-session-switcher__empty";
      err.setAttribute("role", "status");
      err.textContent = this.workspacesError;
      container.replaceChildren(err);
      this.syncKeyboardActiveDom(false);
      return;
    }
    const filtered = this.workspaces.filter((record) => workspaceMatchesFilter(record, this.search.value));
    if (filtered.length === 0) {
      const empty = document.createElement("p");
      empty.className = "persea-session-switcher__empty";
      empty.setAttribute("role", "status");
      empty.textContent = this.workspaces.length === 0 ? "No saved workspaces yet" : "No matching workspaces";
      container.replaceChildren(empty);
      this.syncKeyboardActiveDom(false);
      return;
    }
    const nowMs = Date.now();
    const nodes: HTMLElement[] = [];
    for (const record of filtered) {
      let href: string;
      try {
        href = workspaceURL(window.location.href, record.name);
      } catch {
        continue;
      }
      const link = document.createElement("a");
      link.id = `persea-switcher-opt-${++switcherOptionSerial}`;
      link.className = "persea-session-switcher__workspace";
      link.href = href;
      const paneCount = leafEntries(record.tree).length;
      const freshness = workspaceFreshness(record, this.inventory, nowMs);
      link.setAttribute("aria-label", `Open workspace ${record.name} (${paneCount} ${paneCount === 1 ? "pane" : "panes"})`);
      const diagramWrap = document.createElement("span");
      diagramWrap.className = "persea-session-switcher__workspace-diagram";
      diagramWrap.append(renderWorkspaceDiagram(record.tree));
      const body = document.createElement("span");
      body.className = "persea-session-switcher__workspace-body";
      const heading = document.createElement("span");
      heading.className = "persea-session-switcher__workspace-name";
      const dot = document.createElement("span");
      dot.className = "persea-session-switcher__workspace-dot";
      dot.dataset.freshness = freshness;
      dot.setAttribute("aria-hidden", "true");
      const folderIcon = workspaceFolderIcon("closed", "persea-session-switcher__workspace-folder");
      const title = document.createElement("span");
      title.className = "persea-session-switcher__workspace-title";
      title.textContent = record.name;
      heading.append(dot, folderIcon, title);
      const meta = document.createElement("span");
      meta.className = "persea-session-switcher__workspace-meta";
      const tagSummary = record.tags && record.tags.length > 0 ? ` · ${record.tags.join(", ")}` : "";
      meta.textContent = `${paneCount} ${paneCount === 1 ? "pane" : "panes"}${tagSummary}`;
      body.append(heading, meta);
      link.append(diagramWrap, body);
      const item: WorkspaceItemEntry = {
        link,
        dispose: bindTapActivation(link, (event) => {
          if (event.isTrusted) window.location.assign(href);
        }, () => undefined, () => link.isConnected, this.options.interactionGeneration),
      };
      this.workspaceItemDisposers.push(item.dispose);
      this.renderedWorkspaceItems.push(Object.freeze({ record, link, href }));
      nodes.push(link);
    }
    container.replaceChildren(...nodes);
    this.syncKeyboardActiveDom(false);
  }

  private activateSessionTarget(target: DashboardSession): void {
    if (this.hostCallbacks.siblingLiveScopes?.().has(target.draftScope) && this.hostCallbacks.focusSibling) {
      this.hostCallbacks.focusSibling(target);
      return;
    }
    this.options.select(target);
  }

  private navigableSessionEntries(): Array<Readonly<{ row: SessionSwitcherRow; entry: RowEntry }>> {
    const out: Array<Readonly<{ row: SessionSwitcherRow; entry: RowEntry }>> = [];
    for (const row of this.rows()) {
      if (!row.selectable || row.current) continue;
      const entry = this.rowNodes.get(row.session.draftScope);
      if (!entry || !entry.button.isConnected) continue;
      out.push(Object.freeze({ row, entry }));
    }
    return out;
  }

  private clearKeyboardActive(): void {
    this.keyboardActiveScope = undefined;
    this.keyboardActiveWorkspaceId = undefined;
    this.syncKeyboardActiveDom(false);
  }

  private moveKeyboardActive(key: "ArrowDown" | "ArrowUp" | "Home" | "End"): boolean {
    if (this.viewMode === "workspaces") {
      const items = this.renderedWorkspaceItems;
      if (items.length === 0) {
        this.clearKeyboardActive();
        return false;
      }
      const currentIdx = this.keyboardActiveWorkspaceId !== undefined
        ? items.findIndex((item) => item.record.workspaceId === this.keyboardActiveWorkspaceId)
        : -1;
      let nextIdx: number;
      if (key === "Home") nextIdx = 0;
      else if (key === "End") nextIdx = items.length - 1;
      else if (key === "ArrowDown") nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % items.length;
      else nextIdx = currentIdx < 0 ? items.length - 1 : (currentIdx - 1 + items.length) % items.length;
      this.keyboardActiveWorkspaceId = items[nextIdx]!.record.workspaceId;
      this.keyboardActiveScope = undefined;
      this.syncKeyboardActiveDom(true);
      return true;
    }
    const items = this.navigableSessionEntries();
    if (items.length === 0) {
      this.clearKeyboardActive();
      return false;
    }
    const currentIdx = this.keyboardActiveScope !== undefined
      ? items.findIndex(({ row }) => row.session.draftScope === this.keyboardActiveScope)
      : -1;
    let nextIdx: number;
    if (key === "Home") nextIdx = 0;
    else if (key === "End") nextIdx = items.length - 1;
    else if (key === "ArrowDown") nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % items.length;
    else nextIdx = currentIdx < 0 ? items.length - 1 : (currentIdx - 1 + items.length) % items.length;
    this.keyboardActiveScope = items[nextIdx]!.row.session.draftScope;
    this.keyboardActiveWorkspaceId = undefined;
    this.syncKeyboardActiveDom(true);
    return true;
  }

  private syncKeyboardActiveDom(reveal: boolean): void {
    for (const entry of this.rowNodes.values()) {
      delete entry.button.dataset.keyboardActive;
    }
    for (const item of this.renderedWorkspaceItems) {
      delete item.link.dataset.keyboardActive;
    }
    if (this.viewMode === "workspaces") {
      if (this.keyboardActiveWorkspaceId !== undefined) {
        const active = this.renderedWorkspaceItems.find((item) => item.record.workspaceId === this.keyboardActiveWorkspaceId);
        if (active && active.link.isConnected) {
          active.link.dataset.keyboardActive = "true";
          this.search.setAttribute("aria-activedescendant", active.link.id);
          if (reveal && this.workspaceList && this.workspaceList.clientHeight > 0) {
            revealRow(active.link, this.workspaceList, this.options.surface);
          }
          return;
        }
        this.keyboardActiveWorkspaceId = undefined;
      }
      this.search.removeAttribute("aria-activedescendant");
      return;
    }
    if (this.keyboardActiveScope !== undefined) {
      const active = this.navigableSessionEntries().find(({ row }) => row.session.draftScope === this.keyboardActiveScope);
      if (active) {
        active.entry.button.dataset.keyboardActive = "true";
        this.search.setAttribute("aria-activedescendant", active.entry.button.id);
        if (reveal && this.list.clientHeight > 0) {
          revealRow(active.entry.item, this.list, this.options.surface);
        }
        return;
      }
      this.keyboardActiveScope = undefined;
    }
    this.search.removeAttribute("aria-activedescendant");
  }

  private currentTheme(): UnifiedTheme {
    return this.options.theme ? this.options.theme() : unifiedTheme("default");
  }

  private capturePinnedOrder(): void {
    const ordered = sessionSwitcherRows(this.inventory, this.options.currentDraftScope(), "", this.options.blockedMessage, Date.now(), {
      favorites: this.favorites,
      sort: this.sortMode,
    });
    if (ordered.length === 0) return;
    const ranks = new Map<string, number>();
    ordered.forEach((row, index) => ranks.set(row.session.draftScope, index));
    this.pinnedOrder = ranks;
  }

  private syncSortButton(): void {
    const byOutput = this.sortMode === "output";
    this.sortLabel.textContent = byOutput ? "Output" : "Name";
    this.sortButton.setAttribute("aria-pressed", String(byOutput));
    this.sortButton.setAttribute("aria-label", "Sort by latest output");
    this.sortButton.title = byOutput
      ? "Sorted by latest output (favorites first). Activate to sort by name."
      : "Sorted by name (favorites first). Activate to sort by latest output.";
  }

  // Explicit operator Refresh unlocks the open-session order pin and clears
  // cached closed previews so the next peek fetches fresh output.
  requestRefreshSort(): void {
    this.pinnedOrder = undefined;
    for (const scope of Array.from(this.previewSnapshots.keys())) {
      if (scope !== this.openPreviewScope) {
        this.previewSnapshots.delete(scope);
        this.previewErrors.delete(scope);
      }
    }
  }

  setInventory(inventory: SessionSwitcherInventory): void {
    this.inventory = inventory;
    const nowMs = Date.now();
    for (const session of inventory.sessions) {
      if (session.draftScope === this.openPreviewScope) continue;
      const snapshot = this.previewSnapshots.get(session.draftScope);
      if (!snapshot) continue;
      const activity = knownOutputTime(session.outputActivity, nowMs);
      if (activity !== undefined && activity * 1000 > snapshot.capturedAt) {
        this.previewSnapshots.delete(session.draftScope);
        this.previewErrors.delete(session.draftScope);
      }
    }
    preserveFocus(() => {
      this.render();
      if (this.viewMode === "workspaces") this.renderWorkspaces();
    });
    if (this.popoverOpen && this.pinnedOrder === undefined && inventory.sessions.length > 0) {
      this.capturePinnedOrder();
    }
  }

  setFavorites(favorites: ReadonlySet<string>): void {
    this.favorites = new Set(favorites);
    preserveFocus(() => this.render());
  }

  setTheme(): void {
    if (this.openPreviewScope !== undefined) this.syncPreviewDom(this.openPreviewScope);
  }

  // Call once the surface is shown. The rows already held are rendered at
  // once with fresh relative times, so the menu does not wait for the network.
  onOpen(): void {
    this.popoverOpen = true;
    this.pinnedOrder = undefined;
    this.clearKeyboardActive();
    this.closePreview();
    this.previewSnapshots.clear();
    this.previewErrors.clear();
    if (this.sortMode === "name") {
      this.revealCurrent();
      if (this.inventory.sessions.length > 0) this.capturePinnedOrder();
      return;
    }
    this.revealPending = false;
    if (this.inventory.sessions.length > 0) {
      preserveFocus(() => this.render());
      this.capturePinnedOrder();
    }
    this.list.scrollTop = 0;
    this.options.surface.scrollTop = 0;
  }

  onClose(): void {
    this.popoverOpen = false;
    this.pinnedOrder = undefined;
    this.clearKeyboardActive();
    this.closePreview();
    this.previewSnapshots.clear();
    this.previewErrors.clear();
    this.workspacesAbort?.abort();
    this.workspacesAbort = undefined;
    this.workspacesLoading = false;
    if (this.viewMode === "workspaces") this.setViewMode("sessions");
  }

  dispose(): void {
    this.onClose();
    for (const dispose of this.workspaceItemDisposers.splice(0)) dispose();
    for (const dispose of this.cleanup.splice(0)) dispose();
    for (const entry of this.rowNodes.values()) entry.dispose();
    this.rowNodes.clear();
  }

  // Graceful Escape unwinding innermost-first: collapse open preview -> clear
  // non-empty search -> return false so caller closes the popover.
  handleEscape(): boolean {
    if (this.openPreviewScope !== undefined) {
      this.closePreview();
      return true;
    }
    if (this.search.value !== "") {
      this.search.value = "";
      this.clearKeyboardActive();
      if (this.viewMode === "workspaces") this.renderWorkspaces();
      else this.render();
      return true;
    }
    return false;
  }

  // Call once the surface is shown in Name mode. The rows already held are
  // rendered at once, so the reveal does not wait for the network.
  revealCurrent(): void {
    this.revealPending = true;
    if (this.inventory.sessions.length > 0) preserveFocus(() => this.render());
  }

  rows(): readonly SessionSwitcherRow[] {
    const query = this.viewMode === "agents" ? "" : this.search.value;
    const base = sessionSwitcherRows(this.inventory, this.options.currentDraftScope(), query, this.options.blockedMessage, Date.now(), {
      favorites: this.favorites,
      sort: this.sortMode,
      ...(this.pinnedOrder ? { pinnedOrder: this.pinnedOrder } : {}),
    });
    if (this.viewMode !== "agents") return base;
    const prefs = this.agentPrefs;
    const includeSubagents = this.agentsShowSubagentsOverride ?? prefs.showSubagents;
    const siblingScopes = this.hostCallbacks.siblingLiveScopes?.();
    const currentScope = this.options.currentDraftScope();
    const q = this.search.value;
    return base.filter((row) => {
      if (!isAgentVisibleInAgentsView(row.session.agent, prefs, includeSubagents)) return false;
      if (this.agentsWorkspaceOnly && siblingScopes) {
        const inWs = row.session.draftScope === currentScope || siblingScopes.has(row.session.draftScope);
        if (!inWs) return false;
      }
      const wsNames = this.hostCallbacks.workspaceNamesForSession?.(row.session) ?? [];
      return sessionMatchesAgentSearch(row.session, q, wsNames);
    });
  }

  private closePreview(): void {
    const previous = this.openPreviewScope;
    const entry = previous !== undefined ? this.rowNodes.get(previous) : undefined;
    const focusInsidePreview = entry !== undefined
      && document.activeElement instanceof HTMLElement
      && entry.previewPanel.contains(document.activeElement);
    this.openPreviewScope = undefined;
    this.previewGeneration += 1;
    this.previewAbort?.abort();
    this.previewAbort = undefined;
    this.previewBusyScope = undefined;
    if (previous !== undefined) this.syncPreviewDom(previous);
    if (focusInsidePreview && this.popoverOpen) {
      if (entry.previewButton.isConnected && !entry.previewButton.hidden) {
        entry.previewButton.focus({ preventScroll: true });
      } else if (this.search.isConnected) {
        this.search.focus({ preventScroll: true });
      }
    }
  }

  private togglePreview(session: DashboardSession): void {
    if (!this.options.fetchPreview) return;
    const scope = session.draftScope;
    if (this.openPreviewScope === scope) {
      this.closePreview();
      return;
    }
    this.closePreview();
    this.openPreviewScope = scope;
    this.syncPreviewDom(scope);
    const entry = this.rowNodes.get(scope);
    if (entry && this.list.clientHeight > 0) revealRow(entry.item, this.list, this.options.surface);
    if (!this.previewSnapshots.has(scope)) void this.loadPreview(session, false);
  }

  private async loadPreview(session: DashboardSession, force: boolean): Promise<void> {
    if (!this.options.fetchPreview) return;
    const scope = session.draftScope;
    if (this.openPreviewScope !== scope) return;
    if (this.previewBusyScope === scope && !force) return;
    this.previewAbort?.abort();
    const controller = new AbortController();
    this.previewAbort = controller;
    const generation = ++this.previewGeneration;
    const scrollBeforeLoad = this.list.scrollTop;
    const surfaceScrollBeforeLoad = this.options.surface.scrollTop;
    this.previewBusyScope = scope;
    this.previewErrors.delete(scope);
    this.syncPreviewDom(scope);
    try {
      const outcome = await this.options.fetchPreview(session, controller.signal);
      if (controller.signal.aborted || generation !== this.previewGeneration || this.openPreviewScope !== scope) return;
      if (outcome.ok) {
        this.previewSnapshots.set(scope, outcome.preview);
        this.previewErrors.delete(scope);
      } else {
        this.previewErrors.set(scope, outcome.message);
      }
    } catch {
      if (controller.signal.aborted || generation !== this.previewGeneration || this.openPreviewScope !== scope) return;
      this.previewErrors.set(scope, "The preview could not be loaded. Use its Refresh button to retry.");
    } finally {
      if (generation === this.previewGeneration) {
        if (this.previewAbort === controller) this.previewAbort = undefined;
        if (this.previewBusyScope === scope) this.previewBusyScope = undefined;
        this.syncPreviewDom(scope);
        const entry = this.rowNodes.get(scope);
        if (entry && this.openPreviewScope === scope && this.list.clientHeight > 0
          && Math.abs(this.list.scrollTop - scrollBeforeLoad) <= 2
          && Math.abs(this.options.surface.scrollTop - surfaceScrollBeforeLoad) <= 2) {
          revealRow(entry.item, this.list, this.options.surface);
        }
      }
    }
  }

  private syncPreviewDom(scope: string): void {
    const entry = this.rowNodes.get(scope);
    if (!entry) return;
    const row = entry.currentRow();
    const open = this.openPreviewScope === scope && !row.current && this.options.fetchPreview !== undefined;
    const busy = open && this.previewBusyScope === scope;
    const snapshot = this.previewSnapshots.get(scope);
    const errorMessage = this.previewErrors.get(scope) ?? "";

    entry.item.dataset.previewOpen = String(open);
    entry.previewButton.setAttribute("aria-expanded", String(open));
    entry.previewButton.setAttribute(
      "aria-label",
      `${open ? "Hide preview of " : "Preview output of "}${row.session.name}`,
    );
    entry.previewButton.title = open
      ? `Hide preview of ${row.session.name}`
      : `Preview recent output of ${row.session.name}`;
    entry.previewPanel.hidden = !open;
    entry.previewRefresh.setAttribute("aria-disabled", String(busy));
    entry.previewRefresh.setAttribute("aria-busy", String(busy));

    if (!open) {
      entry.paintedSnapshot = undefined;
      entry.paintedThemeId = undefined;
      entry.previewScreen.replaceChildren();
      entry.previewMeta.textContent = "";
      entry.previewNotice.textContent = "";
      return;
    }
    const palette = this.currentTheme();
    entry.previewScreen.style.backgroundColor = palette.background;
    entry.previewScreen.style.color = palette.foreground;
    if (snapshot) {
      if (entry.paintedSnapshot !== snapshot || entry.paintedThemeId !== palette.id) {
        renderTrimmedTerminalPreview(entry.previewScreen, snapshot, palette, entry.paintedSnapshot !== undefined);
        entry.paintedSnapshot = snapshot;
        entry.paintedThemeId = palette.id;
      }
      entry.previewMeta.textContent = formatPreviewMeta(snapshot);
    } else if (busy) {
      entry.paintedSnapshot = undefined;
      entry.paintedThemeId = undefined;
      entry.previewScreen.textContent = "Loading preview…";
      entry.previewMeta.textContent = "Capturing active pane…";
    } else {
      entry.paintedSnapshot = undefined;
      entry.paintedThemeId = undefined;
      entry.previewScreen.textContent = "Preview unavailable";
      entry.previewMeta.textContent = "";
    }
    entry.previewNotice.textContent = errorMessage || (busy && snapshot ? "Refreshing preview…" : "");
  }

  render(): void {
    this.syncModesChrome();
    const isAgentsMode = this.viewMode === "agents";
    const hasWorkspaceScope = this.hostCallbacks.siblingLiveScopes !== undefined;
    const subagentCount = this.agentPrefs.enabled
      ? this.inventory.sessions.filter((s) => isAgentOccupantEnabled(s.agent, this.agentPrefs) && isSubagentRole(s.agent.role)).length
      : 0;
    this.agentScopeButton.hidden = !hasWorkspaceScope;
    if (hasWorkspaceScope) {
      const wsLabel = this.hostCallbacks.activeWorkspaceLabel?.();
      this.agentScopeButton.textContent = wsLabel ? `In ${wsLabel}` : "This workspace";
      this.agentScopeButton.setAttribute("aria-pressed", String(this.agentsWorkspaceOnly));
    }
    this.agentSubagentsButton.hidden = subagentCount === 0;
    if (subagentCount > 0) {
      const showSub = this.agentsShowSubagentsOverride ?? this.agentPrefs.showSubagents;
      this.agentSubagentsButton.textContent = `Sub-agents (${subagentCount})`;
      this.agentSubagentsButton.setAttribute("aria-pressed", String(showSub));
    }
    this.agentFiltersBar.hidden = !isAgentsMode || (this.agentScopeButton.hidden && this.agentSubagentsButton.hidden);

    const rows = this.rows();
    const realmServers = new Map<string, Set<string>>();
    for (const row of rows) {
      const servers = realmServers.get(row.session.realm) ?? new Set<string>();
      servers.add(row.serverLabel);
      realmServers.set(row.session.realm, servers);
    }
    const realms = new Map<string, HTMLElement>();
    const servers = new Map<string, HTMLElement>();
    const children = new Map<HTMLElement, HTMLElement[]>();
    for (const row of rows) {
      let realm = realms.get(row.session.realm);
      if (!realm) {
        realm = Array.from(this.list.children).find(node => (node as HTMLElement).dataset.realm === row.session.realm) as HTMLElement | undefined ?? document.createElement("section");
        realm.className = "persea-session-switcher__group";
        realm.dataset.realm = row.session.realm;
        const heading = realm.querySelector("h3") ?? document.createElement("h3");
        heading.className = "persea-session-switcher__group-heading";
        heading.textContent = row.realmLabel;
        children.set(realm, [heading]);
        realms.set(row.session.realm, realm);
      }
      let server = servers.get(row.groupKey);
      if (!server) {
        server = Array.from(realm.children).find(node => (node as HTMLElement).dataset.server === row.serverLabel) as HTMLElement | undefined ?? document.createElement("div");
        server.className = "persea-session-switcher__server";
        server.dataset.server = row.serverLabel;
        children.set(server, []);
        if ((realmServers.get(row.session.realm)?.size ?? 0) > 1) {
          const heading = server.querySelector("h4") ?? document.createElement("h4");
          heading.className = "persea-session-switcher__server-heading";
          heading.textContent = row.serverLabel;
          children.get(server)!.push(heading);
        }
        servers.set(row.groupKey, server);
        children.get(realm)!.push(server);
      }
      let entry = this.rowNodes.get(row.session.draftScope);
      if (!entry) {
        const item = document.createElement("div");
        item.className = "persea-session-switcher__item";
        item.dataset.previewOpen = "false";

        const itemBar = document.createElement("div");
        itemBar.className = "persea-session-switcher__item-bar";

        const button = document.createElement("a");
        button.id = `persea-switcher-opt-${++switcherOptionSerial}`;
        button.className = "persea-session-switcher__row";
        // An alias is the label the operator chose, so it leads; the tmux name
        // follows it in a code face. Without an alias the tmux name leads.
        const name = document.createElement("span");
        name.className = "persea-session-switcher__name";
        const star = document.createElement("span");
        star.className = "persea-session-switcher__star";
        star.setAttribute("aria-hidden", "true");
        star.textContent = "★";
        const agentMono = document.createElement("span");
        agentMono.className = "persea-session-switcher__agent-mono";
        agentMono.hidden = true;
        const alias = document.createElement("span");
        alias.className = "persea-session-switcher__alias";
        const sessionName = document.createElement("span");
        sessionName.className = "persea-session-switcher__session-name";
        const badges = document.createElement("span");
        badges.className = "persea-session-switcher__badges";
        const activity = document.createElement("span");
        activity.className = "persea-session-switcher__activity";
        const currentChip = document.createElement("span");
        currentChip.className = "persea-session-switcher__current";
        currentChip.textContent = "Current";
        const siblingChip = document.createElement("span");
        siblingChip.className = "persea-session-switcher__sibling";
        siblingChip.textContent = "In pane";
        siblingChip.hidden = true;
        badges.append(activity, currentChip, siblingChip);
        name.append(star, agentMono, alias, sessionName, badges);
        const agentMeta = document.createElement("span");
        agentMeta.className = "persea-session-switcher__agent-meta";
        agentMeta.hidden = true;
        const meta = document.createElement("span");
        meta.className = "persea-session-switcher__meta";
        button.append(name, agentMeta, meta);

        const previewPanelId = `persea-switcher-preview-${++previewPanelSerial}`;
        const previewButton = document.createElement("button");
        previewButton.type = "button";
        previewButton.className = "persea-session-switcher__preview-btn";
        previewButton.setAttribute("aria-expanded", "false");
        previewButton.setAttribute("aria-controls", previewPanelId);
        previewButton.append(createPreviewEyeIcon());

        const previewPanel = document.createElement("div");
        previewPanel.className = "persea-session-switcher__preview";
        previewPanel.id = previewPanelId;
        previewPanel.hidden = true;
        const previewScreen = document.createElement("pre");
        previewScreen.className = "persea-session-switcher__preview-screen";
        previewScreen.setAttribute("role", "region");
        previewScreen.tabIndex = 0;
        const previewFooter = document.createElement("div");
        previewFooter.className = "persea-session-switcher__preview-footer";
        const previewInfo = document.createElement("div");
        previewInfo.className = "persea-session-switcher__preview-info";
        const previewMeta = document.createElement("span");
        previewMeta.className = "persea-session-switcher__preview-meta";
        const previewNotice = document.createElement("output");
        previewNotice.className = "persea-session-switcher__preview-notice";
        previewNotice.setAttribute("role", "status");
        previewInfo.append(previewMeta, previewNotice);
        const previewRefresh = document.createElement("button");
        previewRefresh.type = "button";
        previewRefresh.className = "persea-session-switcher__preview-refresh";
        previewRefresh.textContent = "↻";
        previewFooter.append(previewInfo, previewRefresh);
        previewPanel.append(previewScreen, previewFooter);

        const splitRowButton = document.createElement("button");
        splitRowButton.type = "button";
        splitRowButton.className = "persea-session-switcher__split-btn";
        splitRowButton.dataset.splitDirection = "row";
        splitRowButton.textContent = "◫";
        splitRowButton.hidden = true;

        const splitColumnButton = document.createElement("button");
        splitColumnButton.type = "button";
        splitColumnButton.className = "persea-session-switcher__split-btn";
        splitColumnButton.dataset.splitDirection = "column";
        splitColumnButton.textContent = "⬓";
        splitColumnButton.hidden = true;

        const insertRefButton = document.createElement("button");
        insertRefButton.type = "button";
        insertRefButton.className = "persea-session-switcher__ref-btn";
        insertRefButton.textContent = "Ref";
        insertRefButton.hidden = true;

        const copyJsonButton = document.createElement("button");
        copyJsonButton.type = "button";
        copyJsonButton.className = "persea-session-switcher__ref-btn";
        copyJsonButton.textContent = "{}";
        copyJsonButton.hidden = true;

        itemBar.append(button, insertRefButton, copyJsonButton, splitRowButton, splitColumnButton, previewButton);
        item.append(itemBar, previewPanel);

        let current = row;
        const btnTimers = new Map<HTMLButtonElement, ReturnType<typeof setTimeout>>();
        const flashButton = (btn: HTMLButtonElement, orig: string, msg: string, announcement: string): void => {
          const prev = btnTimers.get(btn);
          if (prev !== undefined) clearTimeout(prev);
          btn.textContent = msg;
          this.liveStatus.textContent = announcement;
          btnTimers.set(btn, setTimeout(() => { btn.textContent = orig; btnTimers.delete(btn); }, 1400));
        };
        const disposeSwitch = bindTapActivation(button, () => {
          if (!current.selectable || current.current) return;
          if (this.hostCallbacks.siblingLiveScopes?.().has(current.session.draftScope) && this.hostCallbacks.focusSibling) {
            this.hostCallbacks.focusSibling(current.session);
            return;
          }
          this.options.select(current.session);
        }, () => undefined, () => current.selectable && !current.current && button.isConnected, this.options.interactionGeneration);
        const disposeInsertRef = bindTapActivation(insertRefButton, () => {
          if (insertRefButton.hidden) return;
          const wsNames = this.hostCallbacks.workspaceNamesForSession?.(current.session) ?? [];
          const block = formatAgentHandoffBlock(current.session, wsNames);
          if (this.hostCallbacks.insertReference) {
            const ok = this.hostCallbacks.insertReference(block, current.session);
            flashButton(insertRefButton, "Ref", ok ? "✓" : "!", ok ? `Reference to ${current.session.name} inserted into Composer` : `Could not insert reference to ${current.session.name}`);
          } else {
            void copyTextDeviceLocal(block).then((ok) => flashButton(insertRefButton, "Ref", ok ? "✓" : "!", ok ? `Reference to ${current.session.name} copied` : "Copy failed"));
          }
        }, () => undefined, () => !insertRefButton.hidden && insertRefButton.isConnected, this.options.interactionGeneration);
        const disposeCopyJson = bindTapActivation(copyJsonButton, () => {
          if (copyJsonButton.hidden) return;
          const wsNames = this.hostCallbacks.workspaceNamesForSession?.(current.session) ?? [];
          const payload = buildAgentDescriptorJSON(current.session, wsNames);
          void copyTextDeviceLocal(payload).then((ok) => flashButton(copyJsonButton, "{}", ok ? "✓" : "!", ok ? `JSON descriptor for ${current.session.name} copied` : "Copy failed"));
        }, () => undefined, () => !copyJsonButton.hidden && copyJsonButton.isConnected, this.options.interactionGeneration);
        const disposeSplitRow = bindTapActivation(splitRowButton, () => {
          if (!splitRowButton.hidden) this.hostCallbacks.splitSession?.(current.session, "row");
        }, () => undefined, () => !splitRowButton.hidden && splitRowButton.isConnected, this.options.interactionGeneration);
        const disposeSplitCol = bindTapActivation(splitColumnButton, () => {
          if (!splitColumnButton.hidden) this.hostCallbacks.splitSession?.(current.session, "column");
        }, () => undefined, () => !splitColumnButton.hidden && splitColumnButton.isConnected, this.options.interactionGeneration);
        const disposePreview = bindTapActivation(previewButton, () => {
          if (!previewButton.hidden) this.togglePreview(current.session);
        }, () => undefined, () => !previewButton.hidden && previewButton.isConnected, this.options.interactionGeneration);
        const disposePreviewRefresh = bindTapActivation(previewRefresh, () => {
          if (this.previewBusyScope !== current.session.draftScope) void this.loadPreview(current.session, true);
        }, () => undefined, () => this.previewBusyScope !== current.session.draftScope && previewRefresh.isConnected, this.options.interactionGeneration);

        entry = {
          item,
          button,
          previewButton,
          previewPanel,
          previewScreen,
          previewMeta,
          previewNotice,
          previewRefresh,
          currentRow: () => current,
          update: (next) => {
            current = next;
            const siblingLive = !next.current && this.hostCallbacks.siblingLiveScopes?.().has(next.session.draftScope) === true;
            const blocked = !next.selectable;
            if (blocked) {
              button.removeAttribute("href");
              button.setAttribute("aria-disabled", "true");
            } else {
              button.href = unifiedAdoptURL(
                window.location.href,
                next.session,
                undefined,
                next.current || siblingLive ? "observe" : "control",
              );
              button.removeAttribute("aria-disabled");
            }
            button.dataset.current = String(next.current);
            button.dataset.siblingLive = String(siblingLive);
            button.dataset.favorite = String(next.favorite);
            button.setAttribute("aria-current", next.current ? "true" : "false");
            button.dataset.state = next.session.unified?.state ?? "unavailable";
            button.setAttribute("aria-label", `${next.current ? "Current session " : siblingLive ? "Focus pane " : "Switch to "}${next.session.name}${next.primaryAlias ? ` · ${next.primaryAlias}` : ""}${next.favorite ? " · Favorite" : ""}`);
            button.dataset.alias = String(next.primaryAlias !== "");
            const linkHint = blocked ? "" : next.current || siblingLive ? " · Right-click to open read-only mirror" : " · Right-click to open in new window";
            const baseTitle = `${next.commandLabel ? `${next.commandLabel} · ` : ""}${next.geometryLabel} · ${next.attachmentLabel} · ${next.statusLabel}${linkHint}`;
            const visibleAgent = isAgentOccupantEnabled(next.session.agent, this.agentPrefs) ? next.session.agent : undefined;
            const wsNames = this.hostCallbacks.workspaceNamesForSession?.(next.session) ?? [];
            if (visibleAgent) {
              const nowMs = Date.now();
              const provider = agentProviderDescriptor(visibleAgent.kind);
              const stateInfo = presentAgentState(visibleAgent, nowMs, next.session.outputActivity);
              const roleText = agentRoleLabel(visibleAgent.role);
              agentMono.hidden = false;
              agentMono.textContent = provider.monogram;
              agentMono.setAttribute("role", "img");
              agentMono.setAttribute("aria-label", `${provider.label} · ${stateInfo.label}`);
              agentMono.dataset.agentAccent = provider.accent;
              agentMono.dataset.agentTone = stateInfo.tone;
              agentMono.title = formatAgentTooltip(next.session, wsNames, nowMs);
              button.title = `${formatAgentTooltip(next.session, wsNames, nowMs)}\n${baseTitle}`;
              const subParts = [
                provider.label,
                roleText || "",
                visibleAgent.id ? shortAgentID(visibleAgent.id, 10) : "ID unknown",
                stateInfo.label,
                visibleAgent.launchCwd ? visibleAgent.launchCwd.split("/").filter(Boolean).slice(-2).join("/") : "",
              ].filter(Boolean);
              agentMeta.textContent = subParts.join(" · ");
              agentMeta.hidden = this.viewMode !== "agents";
            } else {
              agentMono.hidden = true;
              agentMeta.hidden = true;
              agentMeta.textContent = "";
              button.title = baseTitle;
            }
            const showRefButtons = this.viewMode === "agents" || visibleAgent !== undefined;
            insertRefButton.hidden = !showRefButtons;
            insertRefButton.title = this.hostCallbacks.insertReference
              ? `Insert reference to ${next.session.name} into current Composer`
              : `Copy reference to ${next.session.name}`;
            insertRefButton.setAttribute("aria-label", insertRefButton.title);
            copyJsonButton.hidden = this.viewMode !== "agents";
            copyJsonButton.title = `Copy structured JSON descriptor for ${next.session.name}`;
            copyJsonButton.setAttribute("aria-label", copyJsonButton.title);
            star.hidden = !next.favorite;
            sessionName.textContent = next.session.name; sessionName.title = next.session.name;
            alias.textContent = next.primaryAlias; alias.title = next.primaryAlias; alias.hidden = !next.primaryAlias;
            activity.textContent = next.compactActivityLabel;
            activity.dataset.freshness = next.freshness;
            activity.title = next.activityLabel;
            activity.hidden = next.compactActivityLabel === "";
            currentChip.hidden = !next.current;
            siblingChip.hidden = !siblingLive;
            badges.hidden = activity.hidden && currentChip.hidden && siblingChip.hidden;
            meta.hidden = next.selectable;
            meta.textContent = next.selectable ? "" : next.reason;
            const splitEligible = this.hostCallbacks.splitSession !== undefined
              && next.selectable
              && !next.current
              && !siblingLive;
            const canSplitRow = splitEligible && (this.hostCallbacks.canSplitSession ? this.hostCallbacks.canSplitSession(next.session, "row") : true);
            const canSplitCol = splitEligible && (this.hostCallbacks.canSplitSession ? this.hostCallbacks.canSplitSession(next.session, "column") : true);
            splitRowButton.hidden = !canSplitRow;
            splitRowButton.title = `Split right with ${next.session.name}`;
            splitRowButton.setAttribute("aria-label", `Split right with ${next.session.name}`);
            splitColumnButton.hidden = !canSplitCol;
            splitColumnButton.title = `Split below with ${next.session.name}`;
            splitColumnButton.setAttribute("aria-label", `Split below with ${next.session.name}`);
            previewButton.hidden = next.current || this.options.fetchPreview === undefined;
            previewScreen.setAttribute("aria-label", `Output preview of ${next.session.name}`);
            previewRefresh.setAttribute("aria-label", `Refresh preview of ${next.session.name}`);
            previewRefresh.title = `Refresh preview of ${next.session.name}`;
          },
          dispose: () => {
            for (const timer of btnTimers.values()) clearTimeout(timer);
            btnTimers.clear();
            disposeSwitch();
            disposeInsertRef();
            disposeCopyJson();
            disposeSplitRow();
            disposeSplitCol();
            disposePreview();
            disposePreviewRefresh();
          },
        };
        this.rowNodes.set(row.session.draftScope, entry);
      }
      entry.update(row);
      this.syncPreviewDom(row.session.draftScope);
      children.get(server)!.push(entry.item);
    }
    for (const [parent, nodes] of Array.from(children).reverse()) reconcileChildren(parent, nodes);
    reconcileChildren(this.list, Array.from(realms.values()));
    const current = rows.find(row => row.current);
    const currentEntry = current && this.rowNodes.get(current.session.draftScope);
    if (this.revealPending && currentEntry && this.list.clientHeight > 0) {
      this.revealPending = false;
      revealRow(currentEntry.item, this.list, this.options.surface);
    }
    const live = new Set(this.inventory.sessions.map(session => session.draftScope));
    for (const [key, entry] of this.rowNodes) {
      if (!live.has(key)) {
        if (this.openPreviewScope === key) this.closePreview();
        this.previewSnapshots.delete(key);
        this.previewErrors.delete(key);
        entry.button.removeAttribute("href");
        entry.button.setAttribute("aria-disabled", "true");
        entry.dispose();
        this.rowNodes.delete(key);
      }
    }
    if (this.openPreviewScope !== undefined) {
      const visible = rows.some((row) => row.session.draftScope === this.openPreviewScope && !row.current);
      if (!visible) this.closePreview();
    }
    if (rows.length === 0) {
      const empty = document.createElement("p");
      empty.className = "persea-session-switcher__empty";
      empty.setAttribute("role", "status");
      empty.textContent = this.viewMode === "agents" ? "No matching agents" : "No matching sessions";
      this.list.append(empty);
    }
    this.syncKeyboardActiveDom(false);
  }
}
