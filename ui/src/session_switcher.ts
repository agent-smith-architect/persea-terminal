import { inventoryEphemeralAgents, type EphemeralAgent } from "./ephemeral_agents";
import type { DashboardInventory, DashboardSession } from "./dashboard";
import { bindTapActivation } from "./tap_activation";
import { compareSessionNames, knownOutputTime, outputActivityLabel } from "./session_metadata";
import { preserveFocus, reconcileChildren } from "./dashboard_dom";
import {
  formatPreviewMeta,
  renderTrimmedTerminalPreview,
  type SessionPreview,
  type SessionPreviewOutcome,
} from "./terminal_preview";
import { unifiedTheme, type UnifiedTheme } from "./unified_themes";
import { unifiedAdoptURL } from "./terminal_adopt_url";
import { workspaceURL } from "./workspace_url";
import { renderWorkspaceDiagram } from "./workspace_diagram";
import {
  arrowRightIcon,
  chevronDownIcon,
  openAsTabIcon,
  previewEyeIcon,
  refreshIcon,
  sortIcon,
  splitBelowIcon,
  splitRightIcon,
  workspaceFolderIcon,
} from "./workspace_icons";
import { leafEntries } from "./workspace_model";
import type { WorkspaceRecord } from "./workspace_api";
import {
  agentDisplayTitle,
  agentProviderDescriptor,
  formatAgentTime,
  formatAgentTooltip,
  isSubagentRole,
  presentAgentState,
  sessionMatchesAgentSearch,
} from "./agent_catalog";
import {
  buildSavedWorkspaceIdsIndex,
  groupAgentsByWorkspace,
  savedWorkspaceGroupSpecs,
  type AgentGroupOrderSource,
  type AgentTone,
  type AgentWorkspaceGroup,
} from "./agent_groups";
import {
  AGENT_PATCHED_EVENT,
  fetchAgentSessionDetail,
  fetchAgentSessions,
  filterPastAgentRecords,
  type AgentRegistryRecord,
} from "./agent_registry_client";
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
  type AgentRefInsertResult,
  type AgentRowHandle,
  type PastAgentRowHandle,
  type PastAgentRowModel,
} from "./agent_row";
import {
  isAgentOccupantEnabled,
  isAgentProviderEnabled,
  isAgentVisibleInAgentsView,
  readAgentPreferences,
  subscribeAgentPreferences,
  type AgentPreferences,
} from "./agent_preferences";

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
  // For the Agents menu and its counts. The switcher itself lists sessions.
  ephemeralAgents?: readonly EphemeralAgent[];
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
    ephemeralAgents: inventoryEphemeralAgents(inventory),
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
  canOpenSessionAsTab?: (session: DashboardSession) => boolean;
  openSessionAsTab?: (session: DashboardSession) => void;
  // Optional saved-workspace loader for the single-terminal Sessions |
  // Workspaces view toggle. Loaded lazily when the operator switches to
  // Workspaces so normal session switching incurs zero extra network traffic.
  loadWorkspaces?: (signal: AbortSignal) => Promise<readonly WorkspaceRecord[]>;
  // Optional reference-insertion callback (stages a formatted agent/session
  // handoff block into the current terminal's composer without sending to PTY).
  insertReference?: (text: string, session?: DashboardSession, expectedScope?: string) => AgentRefInsertResult;
  // Optional guard/router for external page navigation (e.g. confirming
  // volatile composer content before leaving a standalone terminal).
  navigateExternal?: (url: string, label?: string) => void;
  // Optional destination realm used when materializing short-handle ref files.
  getDestinationRealm?: () => string | undefined;
  getInsertTarget?: () => AgentInsertTarget | undefined;
  insertDisabledTitle?: () => string | undefined;
  // Optional handler for the "All agents & history" footer link.
  onOpenAllAgents?: (query?: string) => void;
  onAgentPatched?: (record: AgentRegistryRecord) => void;
  getFinishedKeys?: () => ReadonlySet<string>;
  onJumpNextAttention?: () => void;
  // Optional saved-workspace lookup for per-workspace search & handoff context.
  workspaceNamesForSession?: (session: DashboardSession) => readonly string[];
  activeWorkspaceLabel?: () => string | undefined;
  // Optional live/saved workspace order source for grouping the Agents tab.
  agentGroupOrder?: () => AgentGroupOrderSource | undefined;
  sharedEditDrafts?: Map<string, AgentEditDraft>;
  onEditorOpen?: () => void;
}>;

const SWITCHER_PAST_EXPANDED_STORAGE_KEY = "persea-terminal.session-switcher.past-expanded.v1";
const SWITCHER_PAST_STALE_MS = 15_000;
const SWITCHER_PAST_RECENT_WINDOW_SEC = 24 * 3600;
const SWITCHER_PAST_RECENT_LIMIT = 3;
const SWITCHER_PAST_SEARCH_LIMIT = 10;

function readSwitcherPastExpanded(fallback: boolean): boolean {
  try {
    const raw = window.localStorage.getItem(SWITCHER_PAST_EXPANDED_STORAGE_KEY);
    if (raw === "true") return true;
    if (raw === "false") return false;
  } catch { /* ignore storage refusal */ }
  return fallback;
}

function writeSwitcherPastExpanded(expanded: boolean): void {
  try {
    window.localStorage.setItem(SWITCHER_PAST_EXPANDED_STORAGE_KEY, expanded ? "true" : "false");
  } catch { /* ignore storage refusal */ }
}

function filterSwitcherPastAgents(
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
    : records.filter((r) => (r.endedAt ?? 0) > 0 && (nowSec - (r.endedAt ?? 0)) <= SWITCHER_PAST_RECENT_WINDOW_SEC);
  return filterPastAgentRecords(pool, {
    isProviderEnabled: (kind) => isAgentProviderEnabled(kind, prefs),
    showSubagents,
    query: trimmed,
    maxItems: isSearching ? SWITCHER_PAST_SEARCH_LIMIT : SWITCHER_PAST_RECENT_LIMIT,
  }).visible;
}

let previewPanelSerial = 0;
let switcherOptionSerial = 0;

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
  canOpenSessionAsTab?: (session: DashboardSession) => boolean;
  openSessionAsTab?: (session: DashboardSession) => void;
  loadWorkspaces?: (signal: AbortSignal) => Promise<readonly WorkspaceRecord[]>;
  insertReference?: (text: string, session?: DashboardSession, expectedScope?: string) => AgentRefInsertResult;
  getDestinationRealm?: () => string | undefined;
  getInsertTarget?: () => AgentInsertTarget | undefined;
  insertDisabledTitle?: () => string | undefined;
  onOpenAllAgents?: (query?: string) => void;
  onAgentPatched?: (record: AgentRegistryRecord) => void;
  getFinishedKeys?: () => ReadonlySet<string>;
  onJumpNextAttention?: () => void;
  workspaceNamesForSession?: (session: DashboardSession) => readonly string[];
  activeWorkspaceLabel?: () => string | undefined;
  agentGroupOrder?: () => AgentGroupOrderSource | undefined;
  onEditorOpen?: () => void;
}>;

type GroupedAgentEntry = Readonly<{
  row: SessionSwitcherRow;
  session: DashboardSession;
  tone: AgentTone;
}>;

type SwitcherAgentNavEntry =
  | Readonly<{ kind: "live"; key: string; row: SessionSwitcherRow; handle: AgentRowHandle }>
  | Readonly<{ kind: "past"; key: string; record: AgentRegistryRecord; session?: DashboardSession; canNavigate: boolean; handle: PastAgentRowHandle }>;

export class SessionSwitcherView {
  readonly search: HTMLInputElement;
  readonly sortButton: HTMLButtonElement;
  readonly refresh: HTMLButtonElement;
  private readonly sortLabel: HTMLSpanElement;
  private readonly list: HTMLDivElement;
  private readonly agentList: HTMLDivElement;
  private readonly agentFooter: HTMLDivElement;
  private readonly modesBar: HTMLDivElement;
  private readonly agentNextAttnButton: HTMLButtonElement;
  private readonly agentSubagentsButton: HTMLButtonElement;
  private readonly agentSubagentsCount: HTMLSpanElement;
  private readonly liveStatus: HTMLOutputElement;
  private readonly workspaceList: HTMLDivElement;
  private readonly sessionsTab: HTMLButtonElement;
  private readonly agentsTab: HTMLButtonElement;
  private readonly workspacesTab: HTMLButtonElement;
  private hostCallbacks: SessionSwitcherHostCallbacks;
  private agentPrefs: AgentPreferences = readAgentPreferences();
  private viewMode: "sessions" | "agents" | "workspaces" = "sessions";
  private agentsShowSubagentsOverride?: boolean;
  private workspaces: readonly WorkspaceRecord[] = [];
  private workspacesLoaded = false;
  private workspacesLoading = false;
  private workspacesError = "";
  private workspacesAbort?: AbortController;
  private workspacesGeneration = 0;
  private readonly workspaceItemDisposers: (() => void)[] = [];
  private renderedWorkspaceItems: Array<Readonly<{ record: WorkspaceRecord; link: HTMLAnchorElement; href: string }>> = [];
  private readonly agentRowHandles = new Map<string, AgentRowHandle>();
  private readonly pastRowHandles = new Map<string, PastAgentRowHandle>();
  private readonly editDrafts: Map<string, AgentEditDraft>;
  private readonly ownsEditDrafts: boolean;
  private readonly patchedRecords = new Map<string, AgentRegistryRecord>();
  private editingHandle?: string;
  private editingRealm?: string;
  private editingForm?: AgentEditFormHandle;
  private editDetailAbort?: AbortController;
  private renderedAgentEntries: Array<Readonly<{ row: SessionSwitcherRow; handle: AgentRowHandle }>> = [];
  private renderedPastEntries: Array<Readonly<{ record: AgentRegistryRecord; session?: DashboardSession; canNavigate: boolean; handle: PastAgentRowHandle }>> = [];
  private renderedAgentNavOrder: SwitcherAgentNavEntry[] = [];
  private pastSectionEl?: HTMLElement;
  private pastToggleBtn?: HTMLButtonElement;
  private pastToggleLabelEl?: HTMLSpanElement;
  private pastToggleCountEl?: HTMLSpanElement;
  private pastRowsHostEl?: HTMLDivElement;
  private searchHistoryBtnEl?: HTMLButtonElement;
  private pastAgents: readonly AgentRegistryRecord[] = [];
  private pastAgentsFetchedAtMs = 0;
  private pastAgentsAbort?: AbortController;
  private pastAgentsInflight?: Promise<void>;
  private pastExpanded = readSwitcherPastExpanded(true);
  private pastSearchCollapsed = false;
  private disposed = false;
  private agentPinnedOrder: ReadonlyMap<string, number> | undefined;
  private cachedSavedRecords?: readonly WorkspaceRecord[];
  private cachedSavedIdsIndex?: (session: Pick<DashboardSession, "realm" | "server" | "name">) => readonly string[];
  private cachedSavedNameById?: ReadonlyMap<string, string>;
  private keyboardActiveScope: string | undefined;
  private keyboardActivePastHandle: string | undefined;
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
    this.editDrafts = options.sharedEditDrafts ?? new Map<string, AgentEditDraft>();
    this.ownsEditDrafts = options.sharedEditDrafts === undefined;
    this.hostCallbacks = Object.freeze({
      ...(options.siblingLiveScopes ? { siblingLiveScopes: options.siblingLiveScopes } : {}),
      ...(options.focusSibling ? { focusSibling: options.focusSibling } : {}),
      ...(options.canSplitSession ? { canSplitSession: options.canSplitSession } : {}),
      ...(options.splitSession ? { splitSession: options.splitSession } : {}),
      ...(options.canOpenSessionAsTab ? { canOpenSessionAsTab: options.canOpenSessionAsTab } : {}),
      ...(options.openSessionAsTab ? { openSessionAsTab: options.openSessionAsTab } : {}),
      ...(options.loadWorkspaces ? { loadWorkspaces: options.loadWorkspaces } : {}),
      ...(options.insertReference ? { insertReference: options.insertReference } : {}),
      ...(options.getDestinationRealm ? { getDestinationRealm: options.getDestinationRealm } : {}),
      ...(options.getInsertTarget ? { getInsertTarget: options.getInsertTarget } : {}),
      ...(options.insertDisabledTitle ? { insertDisabledTitle: options.insertDisabledTitle } : {}),
      ...(options.onOpenAllAgents ? { onOpenAllAgents: options.onOpenAllAgents } : {}),
      ...(options.onAgentPatched ? { onAgentPatched: options.onAgentPatched } : {}),
      ...(options.getFinishedKeys ? { getFinishedKeys: options.getFinishedKeys } : {}),
      ...(options.onJumpNextAttention ? { onJumpNextAttention: options.onJumpNextAttention } : {}),
      ...(options.workspaceNamesForSession ? { workspaceNamesForSession: options.workspaceNamesForSession } : {}),
      ...(options.activeWorkspaceLabel ? { activeWorkspaceLabel: options.activeWorkspaceLabel } : {}),
      ...(options.agentGroupOrder ? { agentGroupOrder: options.agentGroupOrder } : {}),
      ...(options.onEditorOpen ? { onEditorOpen: options.onEditorOpen } : {}),
    });
    this.search = document.createElement("input");
    this.search.type = "search";
    this.search.className = "persea-session-switcher__search";
    this.search.placeholder = "Search sessions";
    this.search.setAttribute("aria-label", "Search sessions");
    this.sortButton = document.createElement("button");
    this.sortButton.type = "button";
    this.sortButton.className = "persea-session-switcher__sort";
    const sortGlyph = sortIcon("persea-session-switcher__sort-icon");
    this.sortLabel = document.createElement("span");
    this.sortLabel.className = "persea-session-switcher__sort-label";
    this.sortButton.append(sortGlyph, this.sortLabel);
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
    const subBtn = document.createElement("button");
    subBtn.type = "button";
    subBtn.className = "persea-session-switcher__subagents";
    subBtn.setAttribute("aria-pressed", "true");
    subBtn.hidden = true;
    const subBtnLabel = document.createElement("span");
    subBtnLabel.textContent = "Sub-agents";
    const subBtnCount = document.createElement("span");
    subBtnCount.className = "persea-pill";
    subBtn.append(subBtnLabel, subBtnCount);
    this.agentSubagentsButton = subBtn;
    this.agentSubagentsCount = subBtnCount;
    this.refresh = document.createElement("button");
    this.refresh.type = "button";
    this.refresh.className = "persea-session-switcher__refresh";
    this.refresh.append(refreshIcon());
    this.refresh.title = "Refresh sessions";
    this.refresh.setAttribute("aria-label", "Refresh sessions");
    this.list = document.createElement("div");
    this.list.className = "persea-session-switcher__list";
    this.list.setAttribute("aria-label", "Available sessions");
    const agentList = document.createElement("div");
    agentList.className = "persea-session-switcher__agents";
    agentList.setAttribute("aria-label", "Active agents");
    agentList.hidden = true;
    this.agentList = agentList;
    const agentFooter = document.createElement("div");
    agentFooter.className = "persea-session-switcher__agent-foot";
    agentFooter.hidden = true;
    const allAgentsLink = document.createElement("button");
    allAgentsLink.type = "button";
    allAgentsLink.className = "persea-agents-menu__all-link";
    allAgentsLink.append(document.createTextNode("All agents & history "), arrowRightIcon());
    const agentFootHint = document.createElement("span");
    agentFootHint.className = "persea-agents-menu__foot-hint";
    agentFootHint.textContent = agentShortcutHint(false);
    agentFooter.append(allAgentsLink, agentFootHint);
    this.agentFooter = agentFooter;
    this.cleanup.push(bindTapActivation(
      allAgentsLink,
      () => {
        if (this.hostCallbacks.onOpenAllAgents) {
          this.hostCallbacks.onOpenAllAgents();
        } else {
          this.navigateExternal("/#section=agents", "Agents");
        }
      },
      () => undefined,
      () => allAgentsLink.isConnected,
      this.options.interactionGeneration,
    ));
    const nextAttnBtn = document.createElement("button");
    nextAttnBtn.type = "button";
    nextAttnBtn.className = "persea-agents-menu__next-attn";
    nextAttnBtn.hidden = true;
    nextAttnBtn.title = "Jump to next waiting agent";
    nextAttnBtn.setAttribute("aria-label", "Jump to next agent needing attention");
    nextAttnBtn.textContent = "Next waiting";
    this.agentNextAttnButton = nextAttnBtn;

    const controls = document.createElement("div");
    controls.className = "persea-session-switcher__controls";
    controls.append(this.search, this.sortButton, this.agentNextAttnButton, this.agentSubagentsButton, this.refresh);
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
      bindTapActivation(nextAttnBtn, () => {
        if (!this.disposed && this.hostCallbacks.onJumpNextAttention) {
          this.hostCallbacks.onJumpNextAttention();
        }
      }, () => undefined, () => nextAttnBtn.isConnected && !nextAttnBtn.hidden, this.options.interactionGeneration),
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
    const onAgentPatched = (event: Event): void => {
      const rec = (event as CustomEvent<AgentRegistryRecord>).detail;
      if (!rec?.handle) return;
      this.patchedRecords.set(rec.handle, rec);
      let pastChanged = false;
      this.pastAgents = this.pastAgents.map((item) => {
        if (item.handle !== rec.handle) return item;
        pastChanged = true;
        return rec;
      });
      if (this.editingHandle === rec.handle && this.editingForm) {
        this.editingForm.noteExternalRevision(rec.revision);
      }
      if ((pastChanged || this.viewMode === "agents" || this.viewMode === "sessions")) this.render();
    };
    window.addEventListener(AGENT_PATCHED_EVENT, onAgentPatched);
    this.cleanup.push(() => window.removeEventListener(AGENT_PATCHED_EVENT, onAgentPatched));
    options.root.append(modes, controls, liveStatus, this.list, this.agentList, this.agentFooter, wsList);
    const onSearchInput = (): void => {
      this.clearKeyboardActive();
      if (this.search.value.trim() === "") this.pastSearchCollapsed = false;
      if (this.viewMode === "workspaces") this.renderWorkspaces();
      else this.render();
    };
    const onSearchBlur = (): void => {
      this.clearKeyboardActive();
    };
    const handleAgentShortcut = (event: KeyboardEvent, allowInputSelectionCheck: boolean): boolean => {
      if (this.viewMode !== "agents" || !event.isTrusted || event.isComposing || event.keyCode === 229 || event.altKey) {
        return false;
      }
      if (event.target instanceof Element && event.target.closest(".persea-agent-edit") !== null) {
        return false;
      }
      const active = this.activeAgentNavEntry();
      if (event.key === "F2" && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.repeat) {
        if (!active) return false;
        event.preventDefault();
        active.handle.triggerEdit();
        return true;
      }
      if (event.key === "Enter" && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.repeat) {
        if (event.target instanceof Element && event.target.closest("button") !== null) return false;
        if (!active) return false;
        event.preventDefault();
        active.handle.triggerInsertRef();
        return true;
      }
      const keyLower = event.key.toLowerCase();
      if (keyLower === "c" && (event.ctrlKey || event.metaKey) && !event.repeat) {
        if (event.shiftKey) {
          if (!active) return false;
          event.preventDefault();
          active.handle.triggerCopyJSON();
          return true;
        }
        if (allowInputSelectionCheck && this.search.selectionStart !== this.search.selectionEnd) return false;
        if ((window.getSelection()?.toString() ?? "") !== "") return false;
        if (!active) return false;
        event.preventDefault();
        active.handle.triggerCopyRef();
        return true;
      }
      return false;
    };
    const onSearchKeydown = (event: KeyboardEvent): void => {
      if (handleAgentShortcut(event, true)) return;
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
          : (this.keyboardActiveScope !== undefined || this.keyboardActivePastHandle !== undefined);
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
            this.navigateExternal(active.href, active.record.name);
            return;
          }
        }
        if (normalizeSessionFilter(this.search.value) === "") return;
        const matches = this.workspaces.filter((record) => workspaceMatchesFilter(record, this.search.value));
        if (matches.length !== 1) return;
        event.preventDefault();
        this.navigateExternal(workspaceURL(window.location.href, matches[0]!.name), matches[0]!.name);
        return;
      }
      if (this.viewMode === "agents") {
        const active = this.activeAgentNavEntry();
        if (active) {
          event.preventDefault();
          if (active.kind === "past") {
            if (active.canNavigate && active.session) {
              this.activateSessionTarget(active.session);
            } else {
              this.liveStatus.textContent = active.handle.blockedMessage() ?? "Terminal closed \u2014 copy its ref instead";
            }
            return;
          }
          if (active.row.selectable && !active.row.current) {
            this.activateSessionTarget(active.row.session);
          }
          return;
        }
        if (normalizeSessionFilter(this.search.value) === "") return;
        const target = soleSelectableSwitchTarget(this.rows());
        if (!target) return;
        event.preventDefault();
        this.activateSessionTarget(target);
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
    const onAgentListKeydown = (event: KeyboardEvent): void => {
      if (this.viewMode !== "agents" || !event.isTrusted || event.isComposing || event.keyCode === 229) return;
      const targetEl = event.target instanceof HTMLElement ? event.target : null;
      if (targetEl?.closest(".persea-agent-edit")) return;
      const rowEl = targetEl?.closest<HTMLElement>(".persea-agent-row");
      const pastHandle = rowEl?.dataset.agentHandle;
      const scope = rowEl?.dataset.sessionScope;
      if (pastHandle) {
        this.keyboardActivePastHandle = pastHandle;
        this.keyboardActiveScope = undefined;
        this.syncKeyboardActiveDom(false);
      } else if (scope) {
        this.keyboardActiveScope = scope;
        this.keyboardActivePastHandle = undefined;
        this.syncKeyboardActiveDom(false);
      }
      if (handleAgentShortcut(event, false)) return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
        if (this.moveKeyboardActive(event.key)) {
          event.preventDefault();
          this.activeAgentNavEntry()?.handle.mainLink.focus({ preventScroll: true });
        }
      }
    };
    this.search.addEventListener("input", onSearchInput);
    this.search.addEventListener("keydown", onSearchKeydown);
    this.search.addEventListener("blur", onSearchBlur);
    this.agentList.addEventListener("keydown", onAgentListKeydown);
    this.cleanup.push(
      () => this.search.removeEventListener("input", onSearchInput),
      () => this.search.removeEventListener("keydown", onSearchKeydown),
      () => this.search.removeEventListener("blur", onSearchBlur),
      () => this.agentList.removeEventListener("keydown", onAgentListKeydown),
    );
  }

  openAgentsTab(): void {
    this.setViewMode("agents");
  }

  focusAgentsTab(): void {
    if (!this.agentsTab.hidden) this.agentsTab.focus({ preventScroll: true });
  }

  setViewMode(mode: "sessions" | "agents" | "workspaces"): void {
    if (mode === "workspaces" && !this.hostCallbacks.loadWorkspaces) return;
    if (mode === "agents" && !this.agentPrefs.enabled) return;
    if (this.viewMode === mode) {
      this.syncModesChrome();
      if (mode === "agents") {
        this.maybeLoadWorkspacesForAgents();
        void this.loadPastAgents(false);
      }
      return;
    }
    this.viewMode = mode;
    this.clearKeyboardActive();
    if (mode !== "sessions") this.closePreview();
    this.syncModesChrome();
    if (mode === "workspaces") {
      if (!this.workspacesLoaded && !this.workspacesLoading) void this.loadWorkspaces(false);
      else this.renderWorkspaces();
    } else if (mode === "agents") {
      this.maybeLoadWorkspacesForAgents();
      void this.loadPastAgents(false);
      this.render();
    } else {
      this.render();
    }
  }

  private maybeLoadWorkspacesForAgents(): void {
    if (this.hostCallbacks.agentGroupOrder) return;
    if (!this.hostCallbacks.loadWorkspaces) return;
    if (this.workspacesLoaded || this.workspacesLoading || this.workspacesError !== "") return;
    void this.loadWorkspaces(false);
  }

  private loadPastAgents(force: boolean): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (!force && this.pastAgentsFetchedAtMs > 0 && (Date.now() - this.pastAgentsFetchedAtMs) <= SWITCHER_PAST_STALE_MS) {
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
      this.pastAgents = res.items;
      this.pastAgentsFetchedAtMs = Date.now();
      if (this.editingForm && this.editingHandle) {
        this.editingForm.updateParentOptions(this.buildParentOptions(this.editingHandle, this.editingRealm));
      }
      if (this.viewMode === "agents") preserveFocus(() => this.render());
    }).catch(() => {
      // Tolerate history fetch failure silently so live agent list renders cleanly.
    }).finally(() => {
      if (this.pastAgentsAbort === controller) this.pastAgentsAbort = undefined;
      if (this.pastAgentsInflight === promise) this.pastAgentsInflight = undefined;
    });
    this.pastAgentsInflight = promise;
    return promise;
  }

  private syncModesChrome(): void {
    const isWorkspaces = this.viewMode === "workspaces";
    const isAgents = this.viewMode === "agents";
    const hasWorkspacesTab = this.hostCallbacks.loadWorkspaces !== undefined;
    const nowMs = Date.now();
    let agentCount = 0;
    let subagentCount = 0;
    let anyAttention = false;
    if (this.agentPrefs.enabled) {
      for (const s of this.inventory.sessions) {
        if (!isAgentOccupantEnabled(s.agent, this.agentPrefs)) continue;
        agentCount += 1;
        if (isSubagentRole(s.agent.role)) subagentCount += 1;
        if (!anyAttention && presentAgentState(s.agent, nowMs, s.outputActivity).tone === "attention") {
          anyAttention = true;
        }
      }
    }
    const showAgentsTab = this.agentPrefs.enabled && (agentCount > 0 || isAgents || hasWorkspacesTab);
    this.agentsTab.hidden = !showAgentsTab;
    // Keep the visible tab label fixed ("Agents") so count changes never shift
    // tab widths; announce count and attention state via aria-label and dot.
    this.agentsTab.textContent = "Agents";
    if (anyAttention) this.agentsTab.dataset.attention = "true";
    else delete this.agentsTab.dataset.attention;
    const ariaParts = agentCount > 0 ? `Agents (${agentCount})` : "Agents";
    this.agentsTab.setAttribute("aria-label", anyAttention ? `${ariaParts}, needs attention` : ariaParts);
    this.agentsTab.title = agentCount > 0
      ? `${agentCount} active agent${agentCount === 1 ? "" : "s"}${anyAttention ? " (attention needed)" : ""}`
      : "Agents";
    this.workspacesTab.hidden = !hasWorkspacesTab;
    this.modesBar.hidden = !hasWorkspacesTab && !showAgentsTab;
    this.sessionsTab.setAttribute("aria-selected", String(this.viewMode === "sessions"));
    this.agentsTab.setAttribute("aria-selected", String(isAgents));
    this.workspacesTab.setAttribute("aria-selected", String(isWorkspaces));
    this.list.hidden = this.viewMode !== "sessions";
    this.list.dataset.viewMode = this.viewMode;
    this.agentList.hidden = !isAgents;
    this.agentFooter.hidden = !isAgents;
    this.workspaceList.hidden = !isWorkspaces;
    this.sortButton.hidden = isWorkspaces || isAgents;
    const showSubagentsBtn = isAgents && subagentCount > 0;
    this.agentSubagentsButton.hidden = !showSubagentsBtn;
    if (showSubagentsBtn) {
      const showSub = this.agentsShowSubagentsOverride ?? this.agentPrefs.showSubagents;
      this.agentSubagentsCount.textContent = String(subagentCount);
      this.agentSubagentsButton.setAttribute("aria-pressed", String(showSub));
      this.agentSubagentsButton.setAttribute("aria-label", `${showSub ? "Hide" : "Show"} sub-agents (${subagentCount})`);
      this.agentSubagentsButton.title = showSub
        ? `Showing ${subagentCount} sub-agent${subagentCount === 1 ? "" : "s"}. Activate to hide.`
        : `Hiding ${subagentCount} sub-agent${subagentCount === 1 ? "" : "s"}. Activate to show.`;
    }
    this.search.placeholder = isWorkspaces
      ? "Search workspaces"
      : isAgents
        ? "Filter agents"
        : "Search sessions";
    this.search.setAttribute("aria-label", this.search.placeholder);
    this.refresh.title = isWorkspaces ? "Refresh workspaces" : isAgents ? "Refresh agents" : "Refresh sessions";
    this.refresh.setAttribute("aria-label", this.refresh.title);
  }

  setHostCallbacks(next: SessionSwitcherHostCallbacks): void {
    this.hostCallbacks = next;
    this.agentPinnedOrder = undefined;
    if (!next.loadWorkspaces) {
      this.workspacesAbort?.abort();
      this.workspacesAbort = undefined;
      if (this.viewMode === "workspaces") this.viewMode = "sessions";
      this.workspaceList.hidden = true;
    }
    this.syncModesChrome();
    if (this.viewMode === "agents") this.maybeLoadWorkspacesForAgents();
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
    if (this.viewMode === "workspaces") this.renderWorkspaces();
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
        if (this.viewMode === "workspaces") this.renderWorkspaces();
        else if (this.viewMode === "agents") preserveFocus(() => this.render());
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
          if (event.isTrusted) this.navigateExternal(href, record.name);
        }, () => undefined, () => link.isConnected, this.options.interactionGeneration),
      };
      this.workspaceItemDisposers.push(item.dispose);
      this.renderedWorkspaceItems.push(Object.freeze({ record, link, href }));
      nodes.push(link);
    }
    container.replaceChildren(...nodes);
    this.syncKeyboardActiveDom(false);
  }

  private navigateExternal(url: string, label?: string): void {
    if (this.options.navigateExternal) {
      this.options.navigateExternal(url, label);
      return;
    }
    window.location.assign(url);
  }

  private activateSessionTarget(target: DashboardSession): void {
    if (this.hostCallbacks.siblingLiveScopes?.().has(target.draftScope) && this.hostCallbacks.focusSibling) {
      this.hostCallbacks.focusSibling(target);
      return;
    }
    this.options.select(target);
  }

  private allAgentNavEntries(): SwitcherAgentNavEntry[] {
    return this.renderedAgentNavOrder.slice();
  }

  private activeAgentNavEntry(): SwitcherAgentNavEntry | undefined {
    if (this.keyboardActivePastHandle !== undefined) {
      const found = this.renderedPastEntries.find((entry) => entry.record.handle === this.keyboardActivePastHandle);
      if (found) {
        return {
          kind: "past",
          key: `past:${found.record.handle}`,
          record: found.record,
          ...(found.session ? { session: found.session } : {}),
          canNavigate: found.canNavigate,
          handle: found.handle,
        };
      }
    }
    if (this.keyboardActiveScope !== undefined) {
      const found = this.renderedAgentEntries.find((entry) => entry.row.session.draftScope === this.keyboardActiveScope);
      if (found) {
        return { kind: "live", key: found.row.session.draftScope, row: found.row, handle: found.handle };
      }
    }
    return undefined;
  }

  private resolvedAgentGroupSource(): AgentGroupOrderSource {
    const provided = this.hostCallbacks.agentGroupOrder?.();
    if (provided) return provided;
    return Object.freeze({ saved: this.workspaces });
  }

  private savedWorkspaceHelpers(records: readonly WorkspaceRecord[]): Readonly<{
    idsForSession: (session: Pick<DashboardSession, "realm" | "server" | "name">) => readonly string[];
    nameById: ReadonlyMap<string, string>;
  }> {
    if (this.cachedSavedRecords !== records || !this.cachedSavedIdsIndex || !this.cachedSavedNameById) {
      this.cachedSavedRecords = records;
      this.cachedSavedIdsIndex = buildSavedWorkspaceIdsIndex(records);
      const nameById = new Map<string, string>();
      for (const rec of records) nameById.set(rec.workspaceId, rec.name);
      this.cachedSavedNameById = nameById;
    }
    return {
      idsForSession: this.cachedSavedIdsIndex,
      nameById: this.cachedSavedNameById,
    };
  }

  private resolvedWorkspaceNamesForSession(
    session: DashboardSession,
    source: AgentGroupOrderSource = this.resolvedAgentGroupSource(),
  ): readonly string[] {
    if (this.hostCallbacks.workspaceNamesForSession) {
      return this.hostCallbacks.workspaceNamesForSession(session);
    }
    const { idsForSession, nameById } = this.savedWorkspaceHelpers(source.saved);
    const names: string[] = [];
    if (source.current && source.current.liveScopes.has(session.draftScope)) {
      names.push(source.current.name);
    }
    for (const id of idsForSession(session)) {
      const name = nameById.get(id);
      if (name && !names.includes(name)) names.push(name);
    }
    return names;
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
    this.keyboardActivePastHandle = undefined;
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
      this.keyboardActivePastHandle = undefined;
      this.syncKeyboardActiveDom(true);
      return true;
    }
    if (this.viewMode === "agents") {
      const items = this.allAgentNavEntries();
      if (items.length === 0) {
        this.clearKeyboardActive();
        return false;
      }
      const currentKey = this.keyboardActivePastHandle !== undefined
        ? `past:${this.keyboardActivePastHandle}`
        : this.keyboardActiveScope;
      const currentIdx = currentKey !== undefined
        ? items.findIndex((entry) => entry.key === currentKey)
        : -1;
      let nextIdx: number;
      if (key === "Home") nextIdx = 0;
      else if (key === "End") nextIdx = items.length - 1;
      else if (key === "ArrowDown") nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % items.length;
      else nextIdx = currentIdx < 0 ? items.length - 1 : (currentIdx - 1 + items.length) % items.length;
      const nextItem = items[nextIdx]!;
      if (nextItem.kind === "past") {
        this.keyboardActivePastHandle = nextItem.record.handle;
        this.keyboardActiveScope = undefined;
      } else {
        this.keyboardActiveScope = nextItem.row.session.draftScope;
        this.keyboardActivePastHandle = undefined;
      }
      this.keyboardActiveWorkspaceId = undefined;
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
    this.keyboardActivePastHandle = undefined;
    this.keyboardActiveWorkspaceId = undefined;
    this.syncKeyboardActiveDom(true);
    return true;
  }

  private syncKeyboardActiveDom(reveal: boolean): void {
    for (const entry of this.rowNodes.values()) {
      delete entry.button.dataset.keyboardActive;
    }
    for (const handle of this.agentRowHandles.values()) {
      handle.setKeyboardActive(false);
    }
    for (const handle of this.pastRowHandles.values()) {
      handle.setKeyboardActive(false);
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
    if (this.viewMode === "agents") {
      if (this.keyboardActiveScope !== undefined || this.keyboardActivePastHandle !== undefined) {
        const active = this.activeAgentNavEntry();
        if (active && active.handle.mainLink.isConnected) {
          active.handle.setKeyboardActive(true);
          this.search.setAttribute("aria-activedescendant", active.handle.mainLink.id);
          if (reveal && this.agentList.clientHeight > 0) {
            revealRow(active.handle.element, this.agentList, this.options.surface);
          }
          return;
        }
        this.keyboardActiveScope = undefined;
        this.keyboardActivePastHandle = undefined;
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
    this.agentPinnedOrder = undefined;
    this.pastAgentsFetchedAtMs = 0;
    if (this.viewMode === "agents") void this.loadPastAgents(true);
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
    this.agentPinnedOrder = undefined;
    this.clearKeyboardActive();
    this.closePreview();
    this.previewSnapshots.clear();
    this.previewErrors.clear();
    if (this.viewMode === "agents") {
      this.maybeLoadWorkspacesForAgents();
      void this.loadPastAgents(false);
      preserveFocus(() => this.render());
      this.agentList.scrollTop = 0;
      this.options.surface.scrollTop = 0;
      return;
    }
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
    this.closeEditor(false);
    this.pinnedOrder = undefined;
    this.agentPinnedOrder = undefined;
    this.pastSearchCollapsed = false;
    this.pastAgentsAbort?.abort();
    this.pastAgentsAbort = undefined;
    this.pastAgentsInflight = undefined;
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
    this.disposed = true;
    this.onClose();
    for (const dispose of this.workspaceItemDisposers.splice(0)) dispose();
    for (const dispose of this.cleanup.splice(0)) dispose();
    for (const entry of this.rowNodes.values()) entry.dispose();
    this.rowNodes.clear();
    for (const handle of this.agentRowHandles.values()) handle.dispose();
    this.agentRowHandles.clear();
    for (const handle of this.pastRowHandles.values()) handle.dispose();
    this.pastRowHandles.clear();
    this.renderedAgentEntries = [];
    this.renderedPastEntries = [];
    this.renderedAgentNavOrder = [];
    if (this.ownsEditDrafts) this.editDrafts.clear();
    this.patchedRecords.clear();
  }

  // Graceful Escape unwinding innermost-first: close inline agent editor ->
  // collapse open preview -> clear non-empty search -> return false so caller closes popover.
  handleEscape(): boolean {
    if (this.editingHandle) {
      if (this.editingForm?.isSaving()) return true;
      this.closeEditor(true);
      return true;
    }
    if (this.openPreviewScope !== undefined) {
      this.closePreview();
      return true;
    }
    if (this.search.value !== "") {
      this.search.value = "";
      this.pastSearchCollapsed = false;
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
    const q = this.search.value;
    const source = this.resolvedAgentGroupSource();
    return base.filter((row) => {
      if (!isAgentVisibleInAgentsView(row.session.agent, prefs, includeSubagents)) return false;
      const wsNames = this.resolvedWorkspaceNamesForSession(row.session, source);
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

  private ensurePastSection(): Readonly<{
    section: HTMLElement;
    toggleBtn: HTMLButtonElement;
    labelEl: HTMLSpanElement;
    countEl: HTMLSpanElement;
    rowsHost: HTMLDivElement;
  }> {
    if (!this.pastSectionEl || !this.pastToggleBtn || !this.pastToggleLabelEl || !this.pastToggleCountEl || !this.pastRowsHostEl) {
      const section = document.createElement("section");
      section.className = "persea-agent-group persea-agent-group--past";
      section.dataset.groupKey = "__past__";
      section.dataset.groupKind = "past";
      section.setAttribute("role", "group");
      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "persea-agent-group__toggle";
      const chev = chevronDownIcon("persea-agent-group__chev");
      const labelEl = document.createElement("span");
      labelEl.className = "persea-agent-group__name";
      const meta = document.createElement("span");
      meta.className = "persea-agent-group__meta";
      const countEl = document.createElement("span");
      countEl.className = "persea-pill";
      meta.append(countEl);
      toggleBtn.append(chev, labelEl, meta);
      const rowsHost = document.createElement("div");
      rowsHost.className = "persea-agent-group__rows";
      section.append(toggleBtn, rowsHost);

      this.cleanup.push(bindTapActivation(toggleBtn, () => {
        if (this.disposed) return;
        if (this.search.value.trim() !== "") {
          this.pastSearchCollapsed = !this.pastSearchCollapsed;
        } else {
          this.pastExpanded = !this.pastExpanded;
          writeSwitcherPastExpanded(this.pastExpanded);
        }
        this.render();
      }, () => undefined, () => toggleBtn.isConnected, this.options.interactionGeneration));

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

  private collectParentExcluded(rootHandle: string): Set<string> {
    const childrenByParent = new Map<string, string[]>();
    const addEdge = (child: string, parent: string | undefined): void => {
      if (!parent || child === parent) return;
      const list = childrenByParent.get(parent) ?? [];
      list.push(child);
      childrenByParent.set(parent, list);
    };
    for (const s of this.inventory.sessions) {
      const occ = s.agent;
      if (!occ?.handle) continue;
      const patched = this.patchedRecords.get(occ.handle);
      addEdge(occ.handle, (patched?.lineage ?? occ.lineage)?.parentHandle);
    }
    for (const r of this.pastAgents) {
      const eff = this.patchedRecords.get(r.handle) ?? r;
      addEdge(eff.handle, eff.lineage?.parentHandle);
    }
    for (const r of this.patchedRecords.values()) addEdge(r.handle, r.lineage?.parentHandle);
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
    const seen = this.collectParentExcluded(excludeHandle);
    const opts: AgentParentOption[] = [];
    for (const s of this.inventory.sessions) {
      const occ = s.agent;
      if (!occ?.handle || seen.has(occ.handle)) continue;
      if (targetRealm && s.realm !== targetRealm) continue;
      seen.add(occ.handle);
      const patched = this.patchedRecords.get(occ.handle);
      const provider = agentProviderDescriptor(occ.kind);
      opts.push(Object.freeze({
        handle: occ.handle,
        label: agentDisplayTitle({
          alias: patched?.alias ?? occ.alias,
          title: patched?.title ?? occ.title,
          providerKind: occ.kind,
          launchCwd: occ.launchCwd || s.panePath,
          terminalName: s.aliases[0]?.displayAlias || s.name,
        }),
        providerLabel: provider.label,
        status: "live" as const,
      }));
    }
    for (const rec of this.pastAgents) {
      if (seen.has(rec.handle)) continue;
      if (targetRealm && rec.realm !== targetRealm) continue;
      seen.add(rec.handle);
      opts.push(Object.freeze({
        handle: rec.handle,
        label: agentDisplayTitle({
          alias: rec.alias,
          title: rec.title,
          providerKind: rec.provider.kind,
          launchCwd: rec.launchCwd,
          terminalName: rec.terminals[0]?.alias || rec.terminals[0]?.name,
        }),
        providerLabel: rec.provider.label,
        status: "past" as const,
      }));
    }
    return opts;
  }

  private findAgentRowByHandle(handle: string): AgentRowHandle | PastAgentRowHandle | undefined {
    const pastRow = this.pastRowHandles.get(handle);
    if (pastRow) return pastRow;
    for (const s of this.inventory.sessions) {
      if (s.agent?.handle === handle) return this.agentRowHandles.get(s.draftScope);
    }
    return undefined;
  }

  getParentOptions(excludeHandle: string, targetRealm?: string): readonly AgentParentOption[] {
    return this.buildParentOptions(excludeHandle, targetRealm);
  }

  ensurePastAgentsForParentOptions(onLoaded: () => void): void {
    if (this.disposed) return;
    void this.loadPastAgents(false).then(() => {
      if (!this.disposed) onLoaded();
    });
  }

  closeEditor(restoreFocus = false, discardDraft = false): void {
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
    if (this.popoverOpen && this.viewMode === "agents") this.render();
    if (restoreFocus && this.popoverOpen) {
      const btn = this.findAgentRowByHandle(prevHandle)?.editButton;
      if (btn && btn.isConnected) btn.focus({ preventScroll: true });
    }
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

  private openEditorForLive(session: DashboardSession): void {
    const occ = session.agent;
    const handle = occ?.handle;
    if (!occ || !handle) return;
    if (this.editingHandle === handle) {
      this.closeEditor(true);
      return;
    }
    if (this.editingHandle) this.closeEditor(false);
    this.hostCallbacks.onEditorOpen?.();
    const patched = this.patchedRecords.get(handle);
    const provider = agentProviderDescriptor(occ.kind);
    const displayLabel = agentDisplayTitle({
      alias: patched?.alias ?? occ.alias,
      title: patched?.title ?? occ.title,
      providerKind: occ.kind,
      launchCwd: occ.launchCwd,
      terminalName: session.aliases[0]?.displayAlias || session.name,
    });
    const initialLineage = patched?.lineage ?? occ.lineage;
    const restoredDraft = this.editDrafts.get(handle);
    const formHandle = createAgentEditForm({
      handle,
      displayLabel,
      layout: "inline",
      ...((patched?.alias ?? occ.alias) !== undefined ? { initialAlias: patched?.alias ?? occ.alias } : {}),
      ...(patched?.description !== undefined ? { initialDescription: patched.description } : {}),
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
      loadingDetail: patched === undefined,
      ...(restoredDraft ? { restoredDraft } : {}),
      onDraftChange: (draft) => {
        if (draft) this.editDrafts.set(handle, draft);
        else this.editDrafts.delete(handle);
      },
      onCopyRef: () => this.findAgentRowByHandle(handle)?.triggerCopyRef() ?? false,
      onCopyJSON: () => this.findAgentRowByHandle(handle)?.triggerCopyJSON() ?? false,
      onSaved: (saved) => {
        this.editDrafts.delete(handle);
        this.editingForm?.element.remove();
        this.editingForm?.dispose();
        this.editingForm = undefined;
        this.editingHandle = undefined;
        this.editingRealm = undefined;
        this.patchedRecords.set(saved.handle, saved);
        this.hostCallbacks.onAgentPatched?.(saved);
        this.render();
        this.findAgentRowByHandle(handle)?.flashEditSaved();
        this.liveStatus.textContent = "Saved";
        const btn = this.findAgentRowByHandle(handle)?.editButton;
        if (btn && btn.isConnected) btn.focus({ preventScroll: true });
      },
      onCancel: () => this.closeEditor(true, true),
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
    this.hostCallbacks.onEditorOpen?.();
    const eff = this.patchedRecords.get(handle) ?? record;
    const displayLabel = agentDisplayTitle({
      alias: eff.alias,
      title: eff.title,
      providerKind: eff.provider.kind,
      launchCwd: eff.launchCwd,
      terminalName: eff.terminals[0]?.alias || eff.terminals[0]?.name,
    });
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
      onCopyRef: () => this.findAgentRowByHandle(handle)?.triggerCopyRef() ?? false,
      onCopyJSON: () => this.findAgentRowByHandle(handle)?.triggerCopyJSON() ?? false,
      onSaved: (saved) => {
        this.editDrafts.delete(handle);
        this.editingForm?.element.remove();
        this.editingForm?.dispose();
        this.editingForm = undefined;
        this.editingHandle = undefined;
        this.editingRealm = undefined;
        this.patchedRecords.set(saved.handle, saved);
        this.pastAgents = this.pastAgents.map((r) => (r.handle === saved.handle ? saved : r));
        this.hostCallbacks.onAgentPatched?.(saved);
        this.render();
        this.findAgentRowByHandle(handle)?.flashEditSaved();
        this.liveStatus.textContent = "Saved";
        const btn = this.findAgentRowByHandle(handle)?.editButton;
        if (btn && btn.isConnected) btn.focus({ preventScroll: true });
      },
      onCancel: () => this.closeEditor(true, true),
    });
    this.editingHandle = handle;
    this.editingRealm = eff.realm;
    this.editingForm = formHandle;
    this.render();
    formHandle.focusPrimary(!restoredDraft);
    this.hydrateEditorDetail(handle, eff.realm, formHandle);
  }

  private renderAgents(rows: readonly SessionSwitcherRow[]): void {
    const nowMs = Date.now();
    const source = this.resolvedAgentGroupSource();
    const { idsForSession } = this.savedWorkspaceHelpers(source.saved);
    const excludeId = source.current && !source.current.scratch ? source.current.id : undefined;
    const finishedKeys = this.hostCallbacks.getFinishedKeys?.();
    const items: GroupedAgentEntry[] = rows.map((row) => {
      const tone: AgentTone = row.session.agent
        ? presentAgentState(row.session.agent, nowMs, row.session.outputActivity).tone
        : "unknown";
      return { row, session: row.session, tone };
    });
    const attentionCount = items.filter((i) => i.tone === "attention").length;
    this.agentNextAttnButton.hidden = !this.hostCallbacks.onJumpNextAttention || attentionCount === 0;
    if (!this.agentNextAttnButton.hidden) {
      this.agentNextAttnButton.textContent = attentionCount === 1 ? "Next waiting" : `Next (${attentionCount})`;
    }
    const groups: readonly AgentWorkspaceGroup<GroupedAgentEntry>[] = groupAgentsByWorkspace(items, {
      ...(source.current ? { current: source.current } : {}),
      saved: savedWorkspaceGroupSpecs(source.saved, excludeId),
      savedIdsForSession: idsForSession,
      ...(this.agentPinnedOrder ? { pinnedOrder: this.agentPinnedOrder } : {}),
    });
    const canPin = this.popoverOpen
      && this.agentPinnedOrder === undefined
      && rows.length > 0
      && (this.hostCallbacks.agentGroupOrder !== undefined || this.workspacesLoaded || !this.hostCallbacks.loadWorkspaces);
    if (canPin) {
      const ranks = new Map<string, number>();
      let idx = 0;
      for (const group of groups) {
        for (const item of group.items) ranks.set(item.session.draftScope, idx++);
      }
      this.agentPinnedOrder = ranks;
    }

    const distinctServers = new Set(rows.map((r) => `${r.session.realm}\u0000${r.serverLabel}`));
    const showServerLabel = distinctServers.size > 1;
    const hasWorkspaceScope = this.hostCallbacks.siblingLiveScopes !== undefined;
    const canInsertRef = this.hostCallbacks.insertReference !== undefined
      && (!this.hostCallbacks.getInsertTarget || this.hostCallbacks.getInsertTarget() !== undefined);
    const insertDisabledTitle = this.hostCallbacks.insertDisabledTitle?.() ?? "Focus a live pane to insert";

    const existingSections = new Map<string, HTMLElement>();
    for (const child of Array.from(this.agentList.children)) {
      if (child instanceof HTMLElement && child.dataset.groupKey) {
        existingSections.set(child.dataset.groupKey, child);
      }
    }

    const showSubagents = this.agentsShowSubagentsOverride ?? this.agentPrefs.showSubagents;
    const isSearching = this.search.value.trim() !== "";
    const visiblePast = filterSwitcherPastAgents(
      this.pastAgents,
      this.agentPrefs,
      showSubagents,
      this.search.value,
      nowMs,
    );
    const savedNameById = new Map(source.saved.map((rec) => [rec.workspaceId, rec.name]));
    const liveGroupKeyByWorkspaceId = new Map<string, string>();
    for (const group of groups) {
      if (group.workspaceId) liveGroupKeyByWorkspaceId.set(group.workspaceId, group.key);
    }
    const pastByLiveGroupKey = new Map<string, AgentRegistryRecord[]>();
    const trailingPast: AgentRegistryRecord[] = [];
    for (const rec of visiblePast) {
      const lw = rec.lastWorkspace;
      const targetGroupKey = lw && !lw.deleted ? liveGroupKeyByWorkspaceId.get(lw.id) : undefined;
      if (targetGroupKey) {
        let bucket = pastByLiveGroupKey.get(targetGroupKey);
        if (!bucket) { bucket = []; pastByLiveGroupKey.set(targetGroupKey, bucket); }
        bucket.push(rec);
      } else {
        trailingPast.push(rec);
      }
    }

    const activeEditorEl = this.editingForm?.element;
    let editorMounted = false;
    const nextSections: HTMLElement[] = [];
    const nextRendered: Array<Readonly<{ row: SessionSwitcherRow; handle: AgentRowHandle }>> = [];
    const seenPastHandles = new Set<string>();
    const nextRenderedPast: Array<Readonly<{ record: AgentRegistryRecord; session?: DashboardSession; canNavigate: boolean; handle: PastAgentRowHandle }>> = [];
    const nextNavOrder: SwitcherAgentNavEntry[] = [];
    const currentScope = this.options.currentDraftScope();

    const renderPastRow = (
      rawRecord: AgentRegistryRecord,
      showWorkspaceLabel: boolean,
      targetEls: HTMLElement[],
      pushNav: boolean,
    ): void => {
      const record = this.patchedRecords.get(rawRecord.handle) ?? rawRecord;
      seenPastHandles.add(record.handle);
      const lastTerm = record.terminals[0];
      const liveSession = lastTerm && lastTerm.alive
        ? (lastTerm.draftScope
          ? this.inventory.sessions.find((s) => s.draftScope === lastTerm.draftScope)
          : this.inventory.sessions.find((s) => s.realm === lastTerm.realm && s.server === lastTerm.server && s.name === lastTerm.name))
        : undefined;
      const isCurrent = liveSession !== undefined && liveSession.draftScope === currentScope;
      const siblingLive = liveSession !== undefined && !isCurrent && this.hostCallbacks.siblingLiveScopes?.().has(liveSession.draftScope) === true;
      const selectable = liveSession !== undefined
        && !isCurrent
        && (liveSession.unified?.state === "open" || liveSession.unified?.state === "adoptable");
      const blockedReason: "current" | "busy" | "closed" | undefined = selectable
        ? undefined
        : isCurrent
          ? "current"
          : (liveSession ? "busy" : "closed");
      const href = selectable && liveSession
        ? unifiedAdoptURL(
            window.location.href,
            liveSession,
            undefined,
            siblingLive ? "observe" : "control",
          )
        : undefined;

      let workspaceLabel: string | undefined;
      if (showWorkspaceLabel && record.lastWorkspace) {
        workspaceLabel = record.lastWorkspace.deleted
          ? `was: ${record.lastWorkspace.name}`
          : (savedNameById.get(record.lastWorkspace.id) ?? record.lastWorkspace.name);
      }

      const isEditingThis = Boolean(this.editingHandle === record.handle && activeEditorEl && !editorMounted);
      const pastModel: PastAgentRowModel = {
        record,
        rowId: `persea-switcher-opt-${++switcherOptionSerial}`,
        ...(href ? { href } : {}),
        canNavigate: selectable,
        ...(blockedReason ? { blockedReason } : {}),
        editing: isEditingThis,
        ...(isEditingThis && activeEditorEl ? { editFormId: activeEditorEl.id } : {}),
        ...(workspaceLabel ? { workspaceLabel } : {}),
        canInsertRef,
        insertDisabledTitle,
        nowMs,
      };
      let rowHandle = this.pastRowHandles.get(record.handle);
      if (!rowHandle) {
        rowHandle = createPastAgentRow(pastModel, {
          onActivate: () => {
            if (liveSession && selectable) this.activateSessionTarget(liveSession);
          },
          onInsertRef: (text, _rec, expectedScope) => this.hostCallbacks.insertReference?.(text, undefined, expectedScope) ?? false,
          onEdit: (targetRec) => this.openEditorForPast(targetRec),
          onAnnounce: (message) => {
            this.liveStatus.textContent = message;
          },
          getDestinationRealm: () => this.hostCallbacks.getDestinationRealm?.(),
          ...(this.hostCallbacks.getInsertTarget ? { getInsertTarget: this.hostCallbacks.getInsertTarget } : {}),
        });
        this.pastRowHandles.set(record.handle, rowHandle);
      } else {
        rowHandle.update({ ...pastModel, rowId: rowHandle.mainLink.id });
      }
      targetEls.push(rowHandle.element);
      if (isEditingThis && activeEditorEl) {
        targetEls.push(activeEditorEl);
        editorMounted = true;
      }
      if (pushNav) {
        const pastItem = Object.freeze({
          record,
          ...(liveSession ? { session: liveSession } : {}),
          canNavigate: selectable,
          handle: rowHandle,
        });
        nextRenderedPast.push(pastItem);
        nextNavOrder.push({
          kind: "past",
          key: `past:${record.handle}`,
          record,
          ...(liveSession ? { session: liveSession } : {}),
          canNavigate: selectable,
          handle: rowHandle,
        });
      }
    };

    for (const group of groups) {
      const section = existingSections.get(group.key) ?? document.createElement("section");
      section.className = "persea-agent-group";
      section.dataset.groupKey = group.key;
      section.dataset.groupKind = group.kind;

      const existingHead = section.querySelector<HTMLDivElement>(":scope > .persea-agent-group__head") ?? undefined;
      const head = renderAgentGroupHead(group, undefined, document, existingHead);

      const groupChildren: HTMLElement[] = [head];
      for (const item of group.items) {
        const { row } = item;
        const scope = row.session.draftScope;
        const occHandle = row.session.agent?.handle;
        let patched = occHandle ? this.patchedRecords.get(occHandle) : undefined;
        if (patched && row.session.agent?.revision && row.session.agent.revision >= Number(patched.revision)) {
          this.patchedRecords.delete(occHandle!);
          patched = undefined;
        }
        const effectiveSession = patched && row.session.agent
          ? Object.freeze({
            ...row.session,
            agent: Object.freeze({
              ...row.session.agent,
              ...(patched.alias ? { alias: patched.alias } : { alias: undefined }),
              ...(patched.lineage ? { lineage: patched.lineage } : { lineage: undefined }),
              revision: Number(patched.revision) || row.session.agent.revision,
            }),
          })
          : row.session;
        const siblingLive = !row.current && this.hostCallbacks.siblingLiveScopes?.().has(scope) === true;
        const href = row.selectable
          ? unifiedAdoptURL(
              window.location.href,
              effectiveSession,
              undefined,
              row.current || siblingLive ? "observe" : "control",
            )
          : "";
        const isEditingThis = Boolean(occHandle && this.editingHandle === occHandle && activeEditorEl);
        const finished = Boolean(finishedKeys && ((occHandle && finishedKeys.has(occHandle)) || finishedKeys.has(scope)));
        const model = {
          session: effectiveSession,
          rowId: `persea-switcher-opt-${++switcherOptionSerial}`,
          href,
          selectable: row.selectable && !row.current,
          current: row.current,
          ...(row.current ? { currentLabel: hasWorkspaceScope ? "Active" : "Current" } : {}),
          inPane: siblingLive,
          ...(finished ? { finished: true } : {}),
          ...(patched?.alias !== undefined ? { aliasOverride: patched.alias } : {}),
          editing: isEditingThis,
          ...(isEditingThis && activeEditorEl ? { editFormId: activeEditorEl.id } : {}),
          workspaceNames: this.resolvedWorkspaceNamesForSession(effectiveSession, source),
          extraWorkspaces: group.extraWorkspaces.get(scope) ?? [],
          showServerLabel,
          serverDisplayLabel: row.serverLabel,
          canInsertRef,
          insertDisabledTitle,
          nowMs,
        };
        let handle = this.agentRowHandles.get(scope);
        if (!handle) {
          handle = createAgentRow(model, {
            onActivate: (session) => {
              this.activateSessionTarget(session);
            },
            onInsertRef: (text, session, expectedScope) => this.hostCallbacks.insertReference?.(text, session, expectedScope) ?? false,
            onEdit: (targetSession) => this.openEditorForLive(targetSession),
            onAnnounce: (message) => {
              this.liveStatus.textContent = message;
            },
            getDestinationRealm: () => this.hostCallbacks.getDestinationRealm?.(),
            ...(this.hostCallbacks.getInsertTarget ? { getInsertTarget: this.hostCallbacks.getInsertTarget } : {}),
          });
          this.agentRowHandles.set(scope, handle);
        } else {
          handle.update({ ...model, rowId: handle.mainLink.id });
        }
        groupChildren.push(handle.element);
        if (isEditingThis && activeEditorEl) {
          groupChildren.push(activeEditorEl);
          editorMounted = true;
        }
        nextRendered.push(Object.freeze({ row, handle }));
        nextNavOrder.push({ kind: "live", key: scope, row, handle });
      }
      const inlinePast = pastByLiveGroupKey.get(group.key);
      if (inlinePast && inlinePast.length > 0) {
        let divider = section.querySelector<HTMLDivElement>(":scope > .persea-agent-group__subdivider");
        if (!divider) {
          divider = document.createElement("div");
          divider.className = "persea-agent-group__subdivider";
          divider.setAttribute("aria-hidden", "true");
          divider.textContent = "Ended";
        }
        groupChildren.push(divider);
        for (const rec of inlinePast) {
          renderPastRow(rec, false, groupChildren, true);
        }
      }
      reconcileChildren(section, groupChildren);
      nextSections.push(section);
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
      for (const rawRecord of trailingPast) {
        renderPastRow(rawRecord, true, desiredPastEls, expanded);
      }
      if (expanded) reconcileChildren(rowsHost, desiredPastEls);
      nextSections.push(section);
    }

    const ensureSearchAllHistoryBtn = (): HTMLButtonElement => {
      if (!this.searchHistoryBtnEl) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "persea-agents-menu__history-link";
        btn.textContent = "Search all history";
        this.cleanup.push(bindTapActivation(btn, () => {
          if (this.disposed) return;
          const q = this.search.value.trim();
          if (this.hostCallbacks.onOpenAllAgents) {
            this.hostCallbacks.onOpenAllAgents(q || undefined);
          } else {
            this.navigateExternal("/#section=agents", "Agents");
          }
        }, () => undefined, () => btn.isConnected, this.options.interactionGeneration));
        this.searchHistoryBtnEl = btn;
      }
      return this.searchHistoryBtnEl;
    };

    if (this.editingHandle && activeEditorEl && !editorMounted) {
      nextSections.unshift(activeEditorEl);
    }

    for (const [handleKey, handle] of Array.from(this.pastRowHandles.entries())) {
      if (!seenPastHandles.has(handleKey)) {
        handle.dispose();
        this.pastRowHandles.delete(handleKey);
      }
    }

    this.renderedAgentEntries = nextRendered;
    this.renderedPastEntries = nextRenderedPast;
    this.renderedAgentNavOrder = nextNavOrder;
    if (nextSections.length === 0) {
      const hiddenSubagents = !showSubagents && (
        this.inventory.sessions.some((s) => isAgentOccupantEnabled(s.agent, this.agentPrefs) && isSubagentRole(s.agent.role))
        || this.pastAgents.some((r) => isAgentProviderEnabled(r.provider.kind, this.agentPrefs) && isSubagentRole(r.role))
      );
      const empty = document.createElement("p");
      empty.className = "persea-session-switcher__empty";
      empty.setAttribute("role", "status");
      empty.textContent = isSearching
        ? `No agents match \u201c${this.search.value.trim()}\u201d`
        : hiddenSubagents
          ? "Sub-agents are hidden"
          : "No agents running";
      reconcileChildren(this.agentList, isSearching ? [empty, ensureSearchAllHistoryBtn()] : [empty]);
    } else {
      if (isSearching) nextSections.push(ensureSearchAllHistoryBtn());
      reconcileChildren(this.agentList, nextSections);
    }

    const live = new Set(this.inventory.sessions.map((s) => s.draftScope));
    for (const [scope, handle] of this.agentRowHandles) {
      if (!live.has(scope)) {
        handle.dispose();
        this.agentRowHandles.delete(scope);
      }
    }
    this.syncKeyboardActiveDom(false);
  }

  render(): void {
    this.syncModesChrome();
    if (this.viewMode === "workspaces") return;
    const rows = this.rows();
    if (this.viewMode === "agents") {
      this.renderAgents(rows);
      return;
    }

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
        agentMono.className = "persea-agent-mono persea-session-switcher__agent-mono";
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
        currentChip.className = "persea-pill persea-pill--accent persea-session-switcher__current";
        currentChip.textContent = "Current";
        const siblingChip = document.createElement("span");
        siblingChip.className = "persea-pill persea-session-switcher__sibling";
        siblingChip.textContent = "In pane";
        siblingChip.hidden = true;
        badges.append(activity, currentChip, siblingChip);
        name.append(star, agentMono, alias, sessionName, badges);
        const meta = document.createElement("span");
        meta.className = "persea-session-switcher__meta";
        button.append(name, meta);

        const previewPanelId = `persea-switcher-preview-${++previewPanelSerial}`;
        const previewButton = document.createElement("button");
        previewButton.type = "button";
        previewButton.className = "persea-session-switcher__preview-btn";
        previewButton.setAttribute("aria-expanded", "false");
        previewButton.setAttribute("aria-controls", previewPanelId);
        previewButton.append(previewEyeIcon());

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
        previewRefresh.append(refreshIcon());
        previewFooter.append(previewInfo, previewRefresh);
        previewPanel.append(previewScreen, previewFooter);

        const openAsTabButton = document.createElement("button");
        openAsTabButton.type = "button";
        openAsTabButton.className = "persea-session-switcher__split-btn persea-session-switcher__tab-btn";
        openAsTabButton.dataset.openAsTab = "true";
        openAsTabButton.append(openAsTabIcon());
        openAsTabButton.hidden = true;

        const splitRowButton = document.createElement("button");
        splitRowButton.type = "button";
        splitRowButton.className = "persea-session-switcher__split-btn";
        splitRowButton.dataset.splitDirection = "row";
        splitRowButton.append(splitRightIcon());
        splitRowButton.hidden = true;

        const splitColumnButton = document.createElement("button");
        splitColumnButton.type = "button";
        splitColumnButton.className = "persea-session-switcher__split-btn";
        splitColumnButton.dataset.splitDirection = "column";
        splitColumnButton.append(splitBelowIcon());
        splitColumnButton.hidden = true;

        const rowActions = document.createElement("span");
        rowActions.className = "persea-session-switcher__row-actions";
        rowActions.append(openAsTabButton, splitRowButton, splitColumnButton, previewButton);

        itemBar.append(button, rowActions);
        item.append(itemBar, previewPanel);

        let current = row;
        const disposeSwitch = bindTapActivation(button, () => {
          if (!current.selectable || current.current) return;
          if (this.hostCallbacks.siblingLiveScopes?.().has(current.session.draftScope) && this.hostCallbacks.focusSibling) {
            this.hostCallbacks.focusSibling(current.session);
            return;
          }
          this.options.select(current.session);
        }, () => undefined, () => current.selectable && !current.current && button.isConnected, this.options.interactionGeneration);
        const disposeOpenAsTab = bindTapActivation(openAsTabButton, () => {
          if (!openAsTabButton.hidden) this.hostCallbacks.openSessionAsTab?.(current.session);
        }, () => undefined, () => !openAsTabButton.hidden && openAsTabButton.isConnected, this.options.interactionGeneration);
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
            const linkHint = blocked ? "" : next.current || siblingLive ? " · Right-click to open read-only mirror" : " · Right-click to open in new window";
            const baseTitle = `${next.commandLabel ? `${next.commandLabel} · ` : ""}${next.geometryLabel} · ${next.attachmentLabel} · ${next.statusLabel}${linkHint}`;
            const visibleAgent = isAgentOccupantEnabled(next.session.agent, this.agentPrefs) ? next.session.agent : undefined;
            let patchedRecord = visibleAgent?.handle ? this.patchedRecords.get(visibleAgent.handle) : undefined;
            if (patchedRecord && visibleAgent?.revision && visibleAgent.revision >= Number(patchedRecord.revision)) {
              this.patchedRecords.delete(visibleAgent.handle!);
              patchedRecord = undefined;
            }
            const patchedAgentAlias = patchedRecord?.alias;
            const effectiveAgentAlias = (patchedAgentAlias !== undefined ? patchedAgentAlias : visibleAgent?.alias)?.trim() || "";
            const leadingAlias = effectiveAgentAlias || next.primaryAlias;
            button.dataset.alias = String(leadingAlias !== "");
            button.setAttribute("aria-label", `${next.current ? "Current session " : siblingLive ? "Focus pane " : "Switch to "}${next.session.name}${leadingAlias && leadingAlias !== next.session.name ? ` · ${leadingAlias}` : ""}${next.favorite ? " · Favorite" : ""}`);
            const wsNames = this.resolvedWorkspaceNamesForSession(next.session);
            if (visibleAgent) {
              const nowMs = Date.now();
              const provider = agentProviderDescriptor(visibleAgent.kind);
              const stateInfo = presentAgentState(visibleAgent, nowMs, next.session.outputActivity);
              agentMono.hidden = false;
              agentMono.textContent = provider.monogram;
              agentMono.setAttribute("role", "img");
              agentMono.setAttribute("aria-label", `${provider.label} · ${stateInfo.label}`);
              agentMono.dataset.agentTone = stateInfo.tone;
              agentMono.title = formatAgentTooltip(next.session, wsNames, nowMs);
              button.title = `${formatAgentTooltip(next.session, wsNames, nowMs)}\n${baseTitle}`;
            } else {
              agentMono.hidden = true;
              button.title = baseTitle;
            }
            star.hidden = !next.favorite;
            sessionName.textContent = next.session.name; sessionName.title = next.session.name;
            const showAlias = leadingAlias !== "" && leadingAlias !== next.session.name;
            alias.textContent = showAlias ? leadingAlias : ""; alias.title = alias.textContent; alias.hidden = !showAlias;
            activity.textContent = next.compactActivityLabel;
            activity.dataset.freshness = next.freshness;
            activity.title = next.activityLabel;
            activity.hidden = next.compactActivityLabel === "";
            currentChip.hidden = !next.current;
            siblingChip.hidden = !siblingLive;
            badges.hidden = activity.hidden && currentChip.hidden && siblingChip.hidden;
            meta.hidden = next.selectable;
            meta.textContent = next.selectable ? "" : next.reason;
            const tabEligible = this.hostCallbacks.openSessionAsTab !== undefined
              && next.selectable
              && !next.current
              && !siblingLive;
            const canOpenAsTab = tabEligible && (this.hostCallbacks.canOpenSessionAsTab ? this.hostCallbacks.canOpenSessionAsTab(next.session) : true);
            openAsTabButton.hidden = !canOpenAsTab;
            openAsTabButton.title = `Open ${next.session.name} as tab here`;
            openAsTabButton.setAttribute("aria-label", `Open ${next.session.name} as tab here`);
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
            rowActions.hidden = openAsTabButton.hidden && splitRowButton.hidden && splitColumnButton.hidden && previewButton.hidden;
          },
          dispose: () => {
            disposeSwitch();
            disposeOpenAsTab();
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
      empty.textContent = "No matching sessions";
      this.list.append(empty);
    }
    this.syncKeyboardActiveDom(false);
  }
}
