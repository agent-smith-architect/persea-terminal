import "./chrome_controls.css";
import { installTapFeedback } from "./tap_feedback";
import { hasDraft, preserveFocus, reconcileChildren } from "./dashboard_dom";
import { compareSessionNames, knownOutputTime, sessionMetadata, SESSION_METADATA_HELP } from "./session_metadata";
import { readSessionDiscovery, type SessionDiscovery } from "./session_discovery";
import { SESSION_PAGE_SIZE, clampPage, recentSessionResolution, recentSessions, totalPageCount, type RecentSession } from "./dashboard_recent";
import { DashboardFavorites } from "./dashboard_favorites";
import {
  PREVIEW_EYE_ICON_PATH,
  SLEEP_PREVIEW_STALE_MS,
  formatPreviewMeta,
  getCachedSessionPreview,
  parsePreview,
  previewFailureMessage,
  previewRequestPath,
  putCachedSessionPreview,
  renderTrimmedTerminalPreview,
  type SessionPreview,
} from "./terminal_preview";
export { formatPreviewMeta, parsePreview, previewFailureMessage, previewRequestPath };
export type { SessionPreview };
import { SCROLLBACK_CHOICES as HISTORY_CHOICES, ADOPTION_HISTORY_ROWS, SCROLLBACK_STORAGE_KEY, TERMINAL_SCROLLBACK_STORAGE_KEY, type ScrollbackRows as HistoryChoice, createScrollbackControl, readScrollbackRows, readTerminalScrollbackRowsWithFallback, saveScrollbackRows } from "./scrollback_preferences";
import { clearTerminalFontContext, pruneWorkspaceFontContexts, stableSessionPreferenceKey, workspaceFontContext } from "./terminal_font_preferences";
import { defaultSessionState, landingMemoryState, parseDefaultSessionPreference, newOperationId, pendingIdentityFromSession, readLastSession, stagePendingSession, type DefaultSessionPreference, type DefaultSessionState, type LastSessionRecord } from "./session_memory";
import { PANE_CAP, addLeaf, arrangeWithPreset, availablePresetsForCount, leaf, leafEntries, presetLabel, removeLeaf, sameSession, sessionKey, type SessionSelector, type WorkspaceLayoutPreset, type WorkspaceNode } from "./workspace_model";
import { renderWorkspaceDiagram } from "./workspace_diagram";
import {
  arrowRightIcon,
  checkIcon,
  continuationIcon,
  copyIcon,
  filesTreeIcon,
  forkIcon,
  insertIcon,
  lineageViewIcon,
  listViewIcon,
  refreshIcon,
  shellIcon,
  sortIcon,
  spawnIcon,
  starIcon,
  workspaceFolderIcon,
} from "./workspace_icons";
import { describeAgentRefInsertFailure, isAgentRefInsertOk, type AgentInsertTarget, type AgentRefInsertResult } from "./agent_row";
import {
  createAgentEditForm,
  type AgentEditDraft,
  type AgentParentOption,
} from "./agent_edit_form";
import {
  buildLineageForest,
  lineageAncestorKeys,
  renderLineageForestDOM,
} from "./agent_lineage_view";
import {
  QUICK_SHELL_AGENT_GROUP_KEY,
  QUICK_SHELL_AGENT_GROUP_LABEL,
  UNASSIGNED_AGENT_GROUP_KEY,
  UNASSIGNED_AGENT_GROUP_LABEL,
  buildSavedWorkspaceIdsIndex,
  groupAgentsByWorkspace,
  savedWorkspaceGroupSpecs,
  type AgentGroupCurrentWorkspace,
  type AgentGroupKind,
} from "./agent_groups";
import {
  COMPOSER_FONT_SIZE_MAX,
  COMPOSER_FONT_SIZE_MIN,
  OperatorPreferencesService,
  SESSION_CREATE_MAX_COLS,
  SESSION_CREATE_MAX_ROWS,
  SESSION_CREATE_MIN_COLS,
  SESSION_CREATE_MIN_ROWS,
  estimateFitWindowSessionSize,
  resolveNewSessionBirthSize,
  validSessionCreateSize,
  type NewSessionSizePreference,
  type OperatorPreferenceOutcome,
  type OperatorPreferencePatch,
  type OperatorPreferenceSnapshot,
} from "./operator_preferences";
import {
  QUICK_SHELL_BIRTH_SIZES,
  QUICK_SHELL_BIRTH_SIZE_LABELS,
  QUICK_SHELL_DEFAULT_COLS,
  QUICK_SHELL_MAX_COLS,
  QUICK_SHELL_MIN_COLS,
  clampQuickShellCols,
  isQuickShellBirthSize,
  readQuickShellPrefs,
  resetQuickShellLayout,
  writeQuickShellPrefs,
} from "./quick_shell_preferences";
import { KeyboardSettings } from "./keyboard_settings";
import { ClipboardPanel } from "./clipboard_panel";
import { clipboardIcon } from "./clipboard_icons";
import { ClipboardImages } from "./clipboard_images";
import { ClipboardPreferencesService } from "./clipboard_preferences";
import { SnippetService, deviceOrigin } from "./snippet_client";
import { UNIFIED_THEME_IDS, isUnifiedThemeID, unifiedTheme } from "./unified_themes";
import { TERMINAL_POSITIONS, TERMINAL_POSITION_LABELS, isTerminalPosition } from "./terminal_position";
import { TERMINAL_FONTS, TERMINAL_FONT_LABELS, isTerminalFontChoice, terminalFontStack } from "./terminal_typography";

// The preferences service validates the terminal font and the composer text
// in the same 9–24 px range; the Appearance card offers exactly that range.
const APPEARANCE_FONT_SIZES: readonly number[] = Object.freeze(
  Array.from({ length: COMPOSER_FONT_SIZE_MAX - COMPOSER_FONT_SIZE_MIN + 1 }, (_unused, index) => COMPOSER_FONT_SIZE_MIN + index),
);
import { WorkspaceAPI, WorkspaceAPIError, workspaceAPIMessage, type WorkspaceMetadataInput, type WorkspaceRecord } from "./workspace_api";
import { workspaceURL } from "./workspace_url";
import { stageWorkspaceOpenIntent } from "./workspace_navigation";
import { unifiedAdoptURL } from "./terminal_adopt_url";
import { readDocumentCapabilities } from "./capabilities";
import { UsageGaugeWidget } from "./usage_gauge";
import { PHONE_STATE_NOTICE, stablePostureEnvironment, workspacePosture } from "./workspace_posture";
import { unifiedInventoryDetail, type UnifiedInventoryDetail } from "./unified_close_policy";
import { effectiveCollapse, filterSessionList, normalizeSessionFilter, sessionListPresentation, sessionMatchesFilter, type SessionListPresentation, type SessionListRealm, type SessionListServer } from "./session_switcher";
export { effectiveCollapse, filterSessionList, normalizeSessionFilter, sessionListPresentation, sessionMatchesFilter } from "./session_switcher";
export type { SessionListPresentation, SessionListRealm, SessionListServer } from "./session_switcher";
import {
  AgentActivityTracker,
  formatAttentionDocumentTitle,
  maybeDispatchAgentNotifications,
  shouldPollHiddenAgentNotifications,
} from "./agent_activity_tracker";
import {
  DEFAULT_LAUNCH_COMMAND_BY_PROVIDER,
  EPHEMERAL_LAUNCH_PROVIDERS,
  LAUNCH_COMMAND_MAX_LEN,
  agentDisplayTitle,
  agentProviderDescriptor,
  agentRoleLabel,
  buildAgentDescriptorJSON,
  buildBasedOnPastAgentCommand,
  buildSafeAgentForkCommand,
  canonicalAgentKind,
  effectiveLiveAgentActivity,
  formatAgentDateTimeTooltip,
  formatAgentHandoffBlock,
  formatAgentRefLine,
  formatAgentTime,
  formatAgentTooltip,
  isAgentPathCopyable,
  isForkSupportedProvider,
  isSubagentRole,
  normalizeComparablePath,
  parseAgentOccupant,
  pathsDiffer,
  presentAgentState,
  sessionMatchesAgentSearch,
  shortAgentID,
  validAgentHandle,
  validateForkCommandPrefix,
  validateLaunchCommandWord,
  type AgentRole,
  type EphemeralLaunchProvider,
  type LaunchCommandValidation,
  type SessionAgentOccupant,
} from "./agent_catalog";
export type { SessionAgentOccupant } from "./agent_catalog";
import {
  AGENT_PATCHED_EVENT,
  buildAgentRecordDescriptorJSON,
  copyAgentRefWithMaterialization,
  deleteAgentSession,
  fetchAgentSessionDetail,
  fetchAgentSessions,
  formatRecordFallbackRefText,
  materializeAgentRef,
  type AgentRegistryCounts,
  type AgentRegistryRecord,
  type AgentRegistryTerminal,
} from "./agent_registry_client";
import {
  effectiveAgentForkPrefix,
  effectiveAgentLaunchCommand,
  ephemeralLaunchProviders,
  isAgentOccupantEnabled,
  isAgentProviderEnabled,
  knownAgentProviderKinds,
  readAgentPreferences,
  setAgentProviderEnabled,
  subscribeAgentPreferences,
  writeAgentPreferences,
  type AgentPreferences,
} from "./agent_preferences";
import { saveAgentCommand, syncAgentCommands } from "./agent_commands";
import {
  inventoryEphemeralAgents,
  isEphemeralAgent,
  parseEphemeralAgents,
  quickShellHomeName,
  quickShellPlace,
  withAgentRecord,
  withListedScopes,
  workspaceIdOfScope,
  type AgentTerminal,
  type EphemeralAgent,
} from "./ephemeral_agents";
import type { EphemeralAgentLaunchOutcome, EphemeralAgentLaunchRequest } from "./quick_shell_drawer";
import { copyTextDeviceLocal } from "./terminal_links_ui";

export type AttachmentMode = "observe" | "control";
export { HISTORY_CHOICES };
export type { HistoryChoice };
export const DEFAULT_HISTORY_CHOICE: HistoryChoice = 1_000;
export const HISTORY_CHOICE_ERROR = `history must be one of ${HISTORY_CHOICES.join(", ")}`;
export function parseHistoryChoice(value: string | null): HistoryChoice {
  const normalized = value ?? String(DEFAULT_HISTORY_CHOICE);
  const match = HISTORY_CHOICES.find((choice) => String(choice) === normalized);
  if (match === undefined) throw new Error(HISTORY_CHOICE_ERROR);
  return match;
}
import { parseAliasRecord, saveAlias, type DashboardAlias } from "./alias_client";
import { refreshCSRFToken } from "./csrf_refresh";
import { boundedFetch, RequestTimeoutError } from "./bounded_fetch";
import { composerSync } from "./composer_sync_port";
export { csrfToken, aliasRequest } from "./alias_client";
export type { DashboardAlias } from "./alias_client";
export type UnifiedSessionProjection =
  | Readonly<{ state: "open"; origin: "birth" | "reconstructed"; detail?: UnifiedInventoryDetail }>
  | Readonly<{ state: "adoptable" }>
  | Readonly<{ state: "recovering" }>
  | Readonly<{ state: "blocked_alt_screen" | "blocked_multi_pane" | "blocked_multi_window" | "blocked_foreign_server" | "slots_exhausted" | "unavailable" }>;
// Presentation filters of the session list. Sorting defaults to latest output
// activity first and can be toggled to alphabetical name order without refetching.
const LIST_MODES = [["all", "All"], ["pinned", "Favorites"], ["recent", "Recent"]] as const;
type ListMode = typeof LIST_MODES[number][0];
type SessionSortMode = "output" | "name";
export type DashboardSection = "sessions" | "agents" | "workspaces" | "settings";
export type DashboardAgentViewMode = "list" | "lineage";
export type DashboardSettingsPanel = "agent-commands";
export type DashboardOpenTarget = Readonly<{
  section?: DashboardSection;
  agent?: string;
  terminal?: string;
  view?: DashboardAgentViewMode;
  query?: string;
  panel?: DashboardSettingsPanel;
}>;
const AGENT_PAST_PAGE_STEP = 10;
const TERMINAL_AGENTS_CACHE_MS = 60_000;
const AGENT_VIEW_STORAGE_KEY = "persea-terminal.dashboard.agent-view.v1";
const LINEAGE_COLLAPSED_STORAGE_KEY = "persea-terminal.dashboard.lineage-collapsed.v1";
function readAgentViewPref(): DashboardAgentViewMode {
  try {
    return window.localStorage.getItem(AGENT_VIEW_STORAGE_KEY) === "lineage" ? "lineage" : "list";
  } catch { return "list"; }
}
function writeAgentViewPref(mode: DashboardAgentViewMode): void {
  try { window.localStorage.setItem(AGENT_VIEW_STORAGE_KEY, mode); } catch { /* ignore */ }
}
function readCollapsedLineageHandles(): Set<string> {
  try {
    const raw = window.localStorage.getItem(LINEAGE_COLLAPSED_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) return new Set(parsed.filter((x): x is string => typeof x === "string"));
  } catch { /* ignore */ }
  return new Set();
}
function writeCollapsedLineageHandles(set: ReadonlySet<string>): void {
  try { window.localStorage.setItem(LINEAGE_COLLAPSED_STORAGE_KEY, JSON.stringify(Array.from(set).slice(-200))); } catch { /* ignore */ }
}
function isDashboardSection(value: string | null): value is DashboardSection {
  return value === "sessions" || value === "agents" || value === "workspaces" || value === "settings";
}
function parseDashboardHash(hash: string): DashboardOpenTarget | undefined {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!raw) return undefined;
  const params = new URLSearchParams(raw);
  if (params.has("handle")) return undefined;
  const sec = params.get("section");
  const agent = params.get("agent");
  const terminal = params.get("terminal");
  const view = params.get("view");
  const parsedView: DashboardAgentViewMode | undefined = view === "lineage" ? "lineage" : view === "list" ? "list" : undefined;
  const query = params.get("query")?.slice(0, 200);
  if (!isDashboardSection(sec) && !agent && !terminal && !parsedView) return undefined;
  return Object.freeze({
    ...(isDashboardSection(sec) ? { section: sec } : {}),
    ...(agent && validAgentHandle(agent) ? { agent } : {}),
    ...(terminal ? { terminal } : {}),
    ...(parsedView ? { view: parsedView } : {}),
    ...(query ? { query } : {}),
    ...(params.get("panel") === "agent-commands" ? { panel: "agent-commands" as const } : {}),
  });
}
function makeTimeEl(unixSeconds: number | undefined, text: string): HTMLElement {
  const timeEl = document.createElement("time");
  assignText(timeEl, text);
  if (unixSeconds && Number.isFinite(unixSeconds) && unixSeconds > 0) {
    timeEl.setAttribute("datetime", new Date(Math.floor(unixSeconds) * 1000).toISOString());
    const tip = formatAgentDateTimeTooltip(unixSeconds);
    if (tip) timeEl.title = tip;
  }
  return timeEl;
}
function formatAgentVisitCount(visits: number): string {
  return visits === 1 ? "1 visit" : `${visits} visits`;
}
export type SessionAgentActivity = Readonly<{ agentId: string; startedAt: number; lastWriteAt: number; expiresAt: number }>;
export type DashboardSession = Readonly<{ handles: Readonly<{ alias: string; observe: string; control: string }>; realm: string; uid: number; server: string; serverStatus: string; sessionId: string; name: string; width: number; height: number; attached: number; activity: number; outputActivity?: number; paneCommand?: string; panePath?: string; panePathLossy?: true; alternateScreen?: boolean; role?: string; note?: string; protected?: boolean; metadataRevision?: number; agentActive?: SessionAgentActivity; humanPaused?: boolean; agent?: SessionAgentOccupant; aliases: readonly DashboardAlias[]; draftScope: string; unified?: UnifiedSessionProjection; canStageImages?: true }>;

/** Returns a lossless working directory suitable for relative file-link resolution. */
export function resolvablePanePath(session: Pick<DashboardSession, "panePath" | "panePathLossy"> | undefined): string | undefined {
  if (!session || session.panePathLossy) return undefined;
  return session.panePath;
}
export type UnifiedDevLaunch = Readonly<{ state: "create"; name: string }>;
export type DashboardServer = Readonly<{ realm: string; label: string; status: string; error?: string; canCreate: boolean; canCreateEphemeral?: true; sessions: readonly DashboardSession[]; ephemeralAgents?: readonly EphemeralAgent[]; unifiedDev?: UnifiedDevLaunch }>;
export type DashboardRealm = Readonly<{ name: string; displayName: string; uid?: number; error?: string; servers: readonly DashboardServer[] }>;
// favoritesRevision is the revision of this operator's favorites after the
// inventory moved them with their sessions (absent when favorites are unavailable).
export type DashboardInventory = Readonly<{ realms: readonly DashboardRealm[]; detachedAliases: readonly DashboardAlias[]; favoritesRevision?: number; handleTtlSeconds?: number; snapshotExpiresAt?: number }>;
type ObjectValue = Record<string, unknown>;
type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;


function object(value: unknown, label: string): ObjectValue { if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`); return value as ObjectValue; }
function array(value: unknown, label: string): unknown[] { if (!Array.isArray(value)) throw new Error(`${label} must be an array`); return value; }
function string(value: unknown, label: string, allowEmpty = false): string { if (typeof value !== "string" || (!allowEmpty && value.length === 0)) throw new Error(`${label} must be a nonempty string`); return value; }
function integer(value: unknown, label: string, minimum = 0): number { if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum) throw new Error(`${label} must be an integer >= ${minimum}`); return value; }
// The broker omits false capability flags; absence grants no affordance.
function boolean(value: unknown, label: string): boolean { if (value === undefined || value === null) return false; if (typeof value !== "boolean") throw new Error(`${label} must be a boolean`); return value; }
function optionalString(value: unknown, label: string): string | undefined {return value === undefined ? undefined : string(value, label); }

type ParsedAlias = DashboardAlias & { incarnationKey?: string };

function authorityKey(value: unknown, label: string): { key: string; uid: number } {
  const v = object(value, label);
  const fields = ["realm", "server", "selector_kind", "selector_value", "boot_id", "session_id"] as const;
  const strings = fields.map((field) => string(v[field], `${label}.${field}`));
  const uid = integer(v.uid, `${label}.uid`);
  return { key: JSON.stringify([...strings, uid, integer(v.server_pid, `${label}.server_pid`, 1), integer(v.server_start, `${label}.server_start`, 1), integer(v.session_created, `${label}.session_created`, 1)]), uid };
}

export function authorityFromDraftScope(draftScope: string): Readonly<{
  realm: string;
  server: string;
  uid: number;
  selector_kind: string;
  selector_value: string;
  boot_id: string;
  server_pid: number;
  server_start: number;
  session_id: string;
  session_created: number;
}> | undefined {
  try {
    const parsed = JSON.parse(draftScope) as unknown;
    if (!Array.isArray(parsed) || parsed.length !== 10) return undefined;
    const [realm, server, selector_kind, selector_value, boot_id, session_id, uid, server_pid, server_start, session_created] = parsed;
    if (typeof realm !== "string" || typeof server !== "string" || typeof selector_kind !== "string"
      || typeof selector_value !== "string" || typeof boot_id !== "string" || typeof session_id !== "string"
      || !Number.isSafeInteger(uid) || uid < 0 || !Number.isSafeInteger(server_pid) || server_pid < 1
      || !Number.isSafeInteger(server_start) || server_start < 1 || !Number.isSafeInteger(session_created) || session_created < 1) {
      return undefined;
    }
    return Object.freeze({ realm, server, uid, selector_kind, selector_value, boot_id, server_pid, server_start, session_id, session_created });
  } catch {
    return undefined;
  }
}

function parseAlias(value: unknown, label: string): ParsedAlias {
  const v = object(value, label);
  const record = parseAliasRecord(value);
  const incarnationKey = record.state === "active" ? authorityKey(v.session_incarnation, `${label}.session_incarnation`).key : undefined;
  return { ...record, ...(incarnationKey ? { incarnationKey } : {}) };
}

function parseUnifiedDev(value: unknown, label: string): UnifiedDevLaunch | undefined {
  if (value === undefined) return undefined;
  try {
    const v = object(value, label);
    const state = string(v.state, `${label}.state`);
    const name = string(v.name, `${label}.name`);
    const keys = Object.keys(v).sort().join(",");
    if (state === "create" && keys === "name,state") return { state, name };
  } catch {
    // An invalid optional projection disables only the experimental action.
  }
  return undefined;
}

const UNIFIED_BLOCKED_STATES = Object.freeze(["blocked_alt_screen", "blocked_multi_pane", "blocked_multi_window", "blocked_foreign_server", "slots_exhausted", "unavailable"] as const);

// Strict key-set parsing, same discipline as parseUnifiedDev: an unknown
// state, a misplaced origin/detail, or an extra field hides only this row's unified
// affordance. The row remains visible with its availability explanation.
function parseUnifiedSession(value: unknown, label: string): UnifiedSessionProjection | undefined {
  if (value === undefined) return undefined;
  try {
    const v = object(value, label);
    const state = string(v.state, `${label}.state`);
    const keys = Object.keys(v).sort().join(",");
    if (state === "open" && (keys === "origin,state" || keys === "detail,origin,state")) {
      const origin = string(v.origin, `${label}.origin`);
      const detail = v.detail === undefined ? undefined : unifiedInventoryDetail(string(v.detail, `${label}.detail`));
      if (v.detail !== undefined && detail === undefined) return undefined;
      if (origin === "birth" || origin === "reconstructed") return { state, origin, ...(detail ? { detail } : {}) };
      return undefined;
    }
    if (keys !== "state") return undefined;
    if (state === "adoptable") return { state };
    if (state === "recovering") return { state };
    const blocked = UNIFIED_BLOCKED_STATES.find((candidate) => candidate === state);
    if (blocked) return { state: blocked };
  } catch {
    // An invalid optional projection disables only this row's unified action.
  }
  return undefined;
}

function parseAgentActivity(value: unknown, label: string): SessionAgentActivity | undefined {
  if (value === undefined || value === null) return undefined;
  try {
    const v = object(value, label);
    return Object.freeze({
      agentId: string(v.agent_id, `${label}.agent_id`),
      startedAt: integer(v.started_at, `${label}.started_at`),
      lastWriteAt: integer(v.last_write_at, `${label}.last_write_at`),
      expiresAt: integer(v.expires_at, `${label}.expires_at`),
    });
  } catch {
    return undefined;
  }
}

/**
 * The one way a page reads the session list, so that every page hears when the
 * server's Composer state changed on another device.
 */
export async function readInventory(fetcher: FetchLike, options: Readonly<{ signal?: AbortSignal; refused?: string }> = {}): Promise<DashboardInventory> {
  const { signal, refused } = options;
  const response = await fetcher("/api/inventory", { cache: "no-store", credentials: "same-origin", ...(signal ? { signal } : {}) });
  if (!response.ok) throw new Error(refused ?? `Session refresh failed (${response.status}).`);
  const value: unknown = await response.json();
  const inventory = parseInventory(value);
  const { composer_etag: etag } = value as { composer_etag?: unknown };
  if (typeof etag === "string") composerSync()?.hint(etag);
  return inventory;
}

export function parseInventory(value: unknown): DashboardInventory {
  const root = object(value, "inventory");
  // Both processes consent independently: the front door's endpoint gate
  // (top-level) AND the realm broker's own advertisement (per server) must
  // agree before a session offers the image affordance. Either absent means
  // no affordance, exactly like can_create.
  const imageUpload = boolean(root.image_upload, "inventory.image_upload");
  const aliases = array(root.aliases, "inventory.aliases").map((item, i) => parseAlias(item, `inventory.aliases[${i}]`));
const aliasesByAuthority = new Map<string, ParsedAlias[]>();
  const aliasIds = new Set<string>();
  for (const alias of aliases) {
    if (aliasIds.has(alias.aliasId)) throw new Error("Duplicate alias ID");
    aliasIds.add(alias.aliasId);
    if (!alias.incarnationKey) continue;
    if (aliasesByAuthority.has(alias.incarnationKey)) throw new Error("Session has multiple active aliases");
    aliasesByAuthority.set(alias.incarnationKey, [alias]);
  }
  const realms = array(root.realms, "inventory.realms").map((realmValue, ri): DashboardRealm => {
    const realm = object(realmValue, `inventory.realms[${ri}]`); const name = string(realm.name, `inventory.realms[${ri}].name`); const displayName = optionalString(realm.display_name, `inventory.realms[${ri}].display_name`) ?? name; const error = optionalString(realm.error, `inventory.realms[${ri}].error`); let realmUID: number | undefined;
    const servers = array(realm.servers, `inventory.realms[${ri}].servers`).map((serverValue, si): DashboardServer => {
      const sp = `inventory.realms[${ri}].servers[${si}]`; const server = object(serverValue, sp); const label = string(server.label, `${sp}.label`); const status = string(server.status, `${sp}.status`); const serverError = optionalString(server.error, `${sp}.error`);
      const canStageImages = imageUpload && boolean(server.can_stage_images, `${sp}.can_stage_images`);
      const canCreateEphemeral = boolean(server.can_create_ephemeral, `${sp}.can_create_ephemeral`);
      const sessions = array(server.sessions, `${sp}.sessions`).map((sessionValue, xi): DashboardSession => {
        const path = `${sp}.sessions[${xi}]`; const session = object(sessionValue, path); const authority = authorityKey(session.authority, `${path}.authority`); const sessionRealm = string(session.realm, `${path}.realm`); const sessionServer = string(session.server, `${path}.server`);
        if (sessionRealm !== name || sessionServer !== label) throw new Error(`${path} identity does not match its group`);
        if (realmUID !== undefined && realmUID !== authority.uid) throw new Error(`realm ${name} contains inconsistent UIDs`); realmUID = authority.uid;
        const sessionName = string(session.name, `${path}.name`);
const matchingAliases = aliasesByAuthority.get(authority.key) ?? [];
        // An alias names its session by realm, server and incarnation. Its stored
        // session name can lag a tmux rename while that server's inventory is
        // incomplete, so the name is display data, not identity.
        if (matchingAliases.some(alias => alias.realm !== sessionRealm || alias.server !== sessionServer)) throw new Error(`${path} alias identity does not match its session`);
        const handles=object(session.handles,`${path}.handles`); const unified = parseUnifiedSession(session.unified, `${path}.unified`);
        const paneCommand = optionalString(session.pane_command, `${path}.pane_command`);
        const panePath = optionalString(session.pane_path, `${path}.pane_path`);
        const panePathLossy = boolean(session.pane_path_lossy, `${path}.pane_path_lossy`);
        const alternateScreen = boolean(session.alternate_screen, `${path}.alternate_screen`);
        const role = optionalString(session.role, `${path}.role`);
        const note = optionalString(session.note, `${path}.note`);
        const isProtected = boolean(session.protected, `${path}.protected`);
        const metadataRevision = session.metadata_revision === undefined ? undefined : integer(session.metadata_revision, `${path}.metadata_revision`);
        const agentActive = parseAgentActivity(session.agent_active, `${path}.agent_active`);
        const humanPaused = boolean(session.human_paused, `${path}.human_paused`);
        const agent = parseAgentOccupant(session.agent);
        return { handles:{alias:string(handles.alias,`${path}.handles.alias`),observe:string(handles.observe,`${path}.handles.observe`),control:string(handles.control,`${path}.handles.control`)}, realm: sessionRealm, uid: authority.uid, server: sessionServer, serverStatus: string(session.server_status, `${path}.server_status`), sessionId: string(session.session_id, `${path}.session_id`), name: sessionName, width: integer(session.width, `${path}.width`, 1), height: integer(session.height, `${path}.height`, 1), attached: integer(session.attached, `${path}.attached`), activity: integer(session.activity, `${path}.activity`), ...(session.output_activity === undefined ? {} : { outputActivity: integer(session.output_activity, `${path}.output_activity`) }), ...(paneCommand ? { paneCommand } : {}), ...(panePath ? { panePath } : {}), ...(panePathLossy ? { panePathLossy: true as const } : {}), ...(alternateScreen ? { alternateScreen: true } : {}), ...(role ? { role } : {}), ...(note ? { note } : {}), ...(isProtected ? { protected: true } : {}), ...(metadataRevision !== undefined ? { metadataRevision } : {}), ...(agentActive ? { agentActive } : {}), ...(humanPaused ? { humanPaused: true } : {}), ...(agent ? { agent } : {}), aliases: matchingAliases.map(({ incarnationKey: _key, ...alias }) => alias), draftScope: authority.key, ...(unified ? { unified } : {}), ...(canStageImages ? { canStageImages: true as const } : {}) };
      });
      const unifiedDev = parseUnifiedDev(server.unified_dev, `${sp}.unified_dev`);
      const ephemeralAgents = parseEphemeralAgents(server.ephemeral_agents);
      return { realm: name, label, status, ...(serverError ? { error: serverError } : {}), canCreate: boolean(server.can_create, `${sp}.can_create`), ...(canCreateEphemeral ? { canCreateEphemeral: true as const } : {}), sessions, ...(ephemeralAgents.length > 0 ? { ephemeralAgents } : {}), ...(unifiedDev ? { unifiedDev } : {}) };
    });
    return { name, displayName, ...(realmUID === undefined ? {} : { uid: realmUID }), ...(error ? { error } : {}), servers };
  });
  const favoritesRevision = root.favorites_revision === undefined ? undefined : integer(root.favorites_revision, "inventory.favorites_revision");
  const handleTtlSeconds = root.handle_ttl_seconds === undefined ? undefined : integer(root.handle_ttl_seconds, "inventory.handle_ttl_seconds", 1);
  const snapshotExpiresAt = root.snapshot_expires_at === undefined ? undefined : integer(root.snapshot_expires_at, "inventory.snapshot_expires_at", 1);
  return { realms, detachedAliases: aliases.filter((alias) => alias.state === "detached").map(({ incarnationKey: _key, ...alias }) => alias), ...(favoritesRevision === undefined ? {} : { favoritesRevision }), ...(handleTtlSeconds === undefined ? {} : { handleTtlSeconds }), ...(snapshotExpiresAt === undefined ? {} : { snapshotExpiresAt }) };
}

// labels are display-only: they name the session on the page and carry no
// authority, which is fixed by the handle.
export function terminalURL(base: string, handle: string, mode: AttachmentMode, history: HistoryChoice = DEFAULT_HISTORY_CHOICE, labels: { name?: string; alias?: string } = {}, draftScope?: string): string { const url = new URL("/terminal", base); url.search = ""; url.hash = new URLSearchParams({ handle, mode, history: String(history), ...(labels.name ? { name: labels.name } : {}), ...(labels.alias ? { alias: labels.alias } : {}), ...(draftScope !== undefined ? { draft_scope: draftScope } : {}) }).toString(); return url.toString(); }
// `openId` names the ONE staged candidate this navigation may claim (operation-owned-candidate).
// It is not an authority and is not derived from one: it grants nothing, it
// names a local storage entry, and the target still needs a valid handle, a
// matching draft scope and a real COMMIT before anything is recorded. Omitted
// by callers that only render a link and stage nothing.
const VERIFIED_TERMINAL_HANDLE_KEY = "persea-verified-terminal-handle-v1";

function safeTabSessionStorage(): Storage | undefined {
  try { return typeof window !== "undefined" ? window.sessionStorage : undefined; } catch { return undefined; }
}

// Records a same-tab inventory-verified (handle, incarnationKey) pair right
// before navigating from Dashboard into /terminal, so single-terminal → scratch
// promotion only trusts handles whose incarnation binding came from live inventory.
export function recordVerifiedTerminalHandle(storage: Pick<Storage, "setItem"> | undefined, handle: string, draftScope: string): void {
  if (!storage || !handle || !draftScope) return;
  try {
    storage.setItem(VERIFIED_TERMINAL_HANDLE_KEY, JSON.stringify({ handle, incarnationKey: draftScope }));
  } catch { /* degraded storage falls back safely to unverified */ }
}

export function takeVerifiedTerminalHandle(storage: Pick<Storage, "getItem" | "removeItem"> | undefined, handle: string, draftScope: string | null): boolean {
  if (!storage) return false;
  let raw: string | null;
  try {
    raw = storage.getItem(VERIFIED_TERMINAL_HANDLE_KEY);
    storage.removeItem(VERIFIED_TERMINAL_HANDLE_KEY);
  } catch {
    return false;
  }
  if (!raw || !draftScope) return false;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return parsed.handle === handle && parsed.incarnationKey === draftScope;
  } catch {
    return false;
  }
}

export function unifiedTerminalURL(base: string, handle: string, session: DashboardSession, openId?: string, history: HistoryChoice = readScrollbackRows()): string {
  const labels = { name: session.name, ...(session.aliases.length ? { alias: session.aliases[0].displayAlias } : {}) };
  const prefScope = stableSessionPreferenceKey(session.realm, session.server, session.name);
  const url = new URL(terminalURL(base, handle, "control", readTerminalScrollbackRowsWithFallback(prefScope, session.draftScope, history), labels, session.draftScope));
  url.search = new URLSearchParams({ engine: "unified-dev" }).toString();
  const fragment = new URLSearchParams(url.hash.slice(1));
  fragment.set("engine", "unified-dev");
  if (openId !== undefined) fragment.set("open_id", openId);
  // Present exactly when the inventory advertised image staging for this
  // session's realm; display/UX-only trust — the server re-authorizes every
  // upload by exact realm name.
  if (session.canStageImages) fragment.set("image_realm", session.realm);
  url.hash = fragment.toString();
  return url.toString();
}
// Link target for opening a session in a new tab/window or copying a link
// (right-click, Cmd/Ctrl-click, middle-click). Authored once in
// terminal_adopt_url.ts and re-exported here so Dashboard, Switcher, and app
// share one handle-free URL contract.
export { unifiedAdoptURL };
// The workspace route constructor is authored once in
// workspace_url.ts beside its parser; the dashboard re-exports it so every
// dashboard entry point composes workspace URLs through the same function.
export { workspaceURL };
/**
 * Operator wording for a creation refusal. The server sends a code from a closed
 * set and never free text, so an unrecognised code falls back to a neutral
 * message rather than being shown raw: a future code must not be able to put
 * unreviewed words on the page.
 */
export function createFailureMessage(code: string, status: number): string {
  switch (code.trim()) {
    case "invalid_name": return "That name is not allowed for this realm.";
    case "invalid_size": return "That initial terminal size is outside the permitted bounds.";
    case "not_permitted": return "This realm does not allow creating sessions here.";
    case "name_taken": return "A session with that name already exists.";
    case "at_capacity": return "This realm is already at its session limit.";
    case "no_server": return "No tmux server is running for this account. Start tmux on the host, then try again.";
    case "server_unavailable": return "The tmux server is unavailable.";
    default: return status === 503 ? "The realm is unreachable." : "The session could not be created.";
  }
}
/**
 * Row wording for a session the unified terminal cannot open right now. Same
 * closed-set rule as creation refusals: states come from the strict parser, so
 * every reachable value has reviewed copy here.
 */
export function unifiedBlockedMessage(state: Exclude<UnifiedSessionProjection, { state: "open" | "adoptable" }>["state"]): string {
  switch (state) {
    case "recovering": return "Rebuilding terminal history. Retry in a moment.";
    case "blocked_alt_screen": return "A full-screen app is active. Retry after it exits.";
    case "blocked_multi_pane": return "This session has multiple panes; the unified terminal opens single-pane sessions.";
    case "blocked_multi_window": return "This session has multiple windows; the unified terminal opens single-window sessions.";
    case "blocked_foreign_server": return "This session lives on a server the unified terminal does not observe.";
    case "slots_exhausted": return "No unified terminal slots remain for this run — close a terminal or scrap an unused Quick Shell first.";
    case "unavailable": return "The unified terminal is unavailable for this session.";
  }
}
/**
 * Operator wording for an adoption refusal. The server sends a code from a
 * closed set and never free text; an unrecognised code falls back to a neutral
 * message rather than being shown raw.
 */
export function adoptFailureMessage(code: string, status: number): string {
  switch (code.trim()) {
    case "blocked_alt_screen": return "A full-screen app is active in this session. Retry after it exits.";
    case "blocked_multi_pane": return "This session has multiple panes; the unified terminal opens single-pane sessions.";
    case "blocked_multi_window": return "This session has multiple windows; the unified terminal opens single-window sessions.";
    case "session_gone": return "This session just ended.";
    case "slots_exhausted": return "No unified terminal slots remain for this run — close a terminal or scrap an unused Quick Shell first.";
    case "adoption_in_progress": return "This session is already being opened. Try again in a moment.";
    case "adoption_contended": return "The session would not settle for capture. Try again.";
    case "not_permitted": return "This session cannot be opened through the unified terminal.";
    case "unified_unavailable": return "The unified terminal is unavailable.";
    default: return status === 503 ? "The realm is unreachable." : "The session could not be opened.";
  }
}
export class RefreshGate { private editing = 0; private mutating = false; beginEdit(): void { this.editing++; } endEdit(): void { this.editing = Math.max(0, this.editing - 1); } setMutating(value: boolean): void { this.mutating = value; } permitsBackgroundRefresh(): boolean { return this.editing === 0 && !this.mutating; } }
export const COLLAPSE_STORAGE_KEY = "persea_terminal_dashboard_collapse_v1";
export type CollapseStorage = Pick<Storage, "getItem" | "setItem">;
export function collapseGroupKey(realm: string, server: string): string { return JSON.stringify([realm, server]); }
// Collapse state is presentation only, so a malformed or unreadable record falls
// back to the default (everything expanded) instead of failing the page.
export function readCollapsedGroups(storage: CollapseStorage): Set<string> {
  try {
    const raw = storage.getItem(COLLAPSE_STORAGE_KEY);
    if (raw === null) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || !parsed.every((item): item is string => typeof item === "string")) return new Set();
    return new Set(parsed);
  } catch { return new Set(); }
}
export function writeCollapsedGroups(storage: CollapseStorage, groups: ReadonlySet<string>): void {
  try { storage.setItem(COLLAPSE_STORAGE_KEY, JSON.stringify([...groups].sort())); } catch { /* persistence is best effort */ }
}
export function assignText(node: { textContent: string | null }, text: string): void { node.textContent = text; }
function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) assignText(node, text); return node; }
function updateSessionMetadata(target: HTMLElement, session: DashboardSession): void {
  const text = sessionMetadata(session);
  if (target.textContent === text) return;
  target.replaceChildren(...text.split(" · ").flatMap((part, index) => [
    ...(index ? [document.createTextNode(" · ")] : []), element("span", "session-metadata-part", part),
  ]));
}
function dashboardIcon(kind: "info" | "edit" | "preview"): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("aria-hidden", "true"); svg.classList.add("dashboard-control-icon");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", {
    info: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M12 11v6M12 7v.1",
    edit: "m15 4 5 5M4 20l5-1L21 7a2 2 0 0 0-5-5L4 14v6Z",
    preview: PREVIEW_EYE_ICON_PATH,
  }[kind]); svg.append(path); return svg;
}
function formatActivity(seconds: number): string { const date = new Date(seconds * 1000); return Number.isNaN(date.valueOf()) ? String(seconds) : date.toLocaleString(); }
function sessionStateKey(session: DashboardSession): string { return session.draftScope; }

export type DraftScopeResolution =
  | Readonly<{ kind: "found"; session: DashboardSession }>
  | Readonly<{ kind: "missing" }>
  | Readonly<{ kind: "ambiguous" }>;

export function resolveDraftScope(inventory: DashboardInventory, draftScope: string): DraftScopeResolution {
  const matches = inventory.realms.flatMap((realm) =>
    realm.servers.flatMap((server) => server.sessions),
  ).filter((session) => session.draftScope === draftScope);
  if (matches.length === 0) return Object.freeze({ kind: "missing" });
  if (matches.length !== 1) return Object.freeze({ kind: "ambiguous" });
  return Object.freeze({ kind: "found", session: matches[0] });
}

// --- session memory landing copy. Reviewed operator-facing wording lives here as pure
// functions so the states can be asserted without a DOM. Every message names
// what is true; none of them promises a session the inventory did not confirm.
export function landingEndedMessage(record: Pick<LastSessionRecord, "name" | "server">): string { return `Your last session ${record.name}${record.server === "default" ? "" : ` · ${record.server}`} has ended.`; }
export function landingAmbiguousMessage(record: Pick<LastSessionRecord, "name">): string { return `Your last session ${record.name} matches more than one live session; the list below is filtered to that name.`; }
export function landingBlockedMessage(record: Pick<LastSessionRecord, "name" | "server">, blocked: Exclude<UnifiedSessionProjection, { state: "open" | "adoptable" }>["state"]): string {
  return `Your last session ${record.name} · ${record.server}: ${unifiedBlockedMessage(blocked)}`;
}
export function defaultCardLabel(preference: Pick<DefaultSessionPreference, "name" | "server">): string { return `Open default session ${preference.name} · ${preference.server}`; }
export function defaultUnavailableMessage(state: DefaultSessionState): string {
  if (state.kind === "missing") return `The default session ${state.preference.name} · ${state.preference.server} is not running.`;
  if (state.kind === "ambiguous") return `More than one live session is named ${state.preference.name} on ${state.preference.server}.`;
  if (state.kind === "blocked") return `The default session ${state.preference.name} · ${state.preference.server}: ${unifiedBlockedMessage(state.blocked)}`;
  return "";
}

function clearAliasReloadFlag(event: Event): void {
  const target = event.currentTarget;
  if (target instanceof HTMLInputElement && target.form) delete target.form.dataset.reload;
}

type PagerView = Readonly<{ el: HTMLElement; prev: HTMLButtonElement; next: HTMLButtonElement; status: HTMLElement }>;
type SessionRow = Readonly<{ el: HTMLElement; update(session: DashboardSession): void; dispose(): void; current(): DashboardSession }>;
type SessionView = Readonly<{ el: HTMLElement; session: DashboardSession }>;
type ServerView = Readonly<{ el: HTMLElement; body: HTMLElement; grid: HTMLElement; toggle: HTMLButtonElement; pager: PagerView; key: string; label: string; hasError: boolean; sessions: readonly SessionView[] }>;
type RealmView = Readonly<{ el: HTMLElement; hasError: boolean; servers: readonly ServerView[] }>;
type AgentGroupView = Readonly<{
  el: HTMLElement;
  toggle: HTMLButtonElement;
  iconHost: HTMLElement;
  titleEl: HTMLElement;
  currentPill: HTMLElement;
  countPill: HTMLElement;
  openLink: HTMLAnchorElement;
  body: HTMLElement;
  list: HTMLElement;
  key: string;
}>;
type UnifiedAgentEntry = Readonly<{
  key: string;
  handle?: string;
  status: "live" | "past" | "unknown";
  providerKind: string;
  providerLabel: string;
  monogram: string;
  agentId?: string;
  role?: Exclude<AgentRole, "primary">;
  alias?: string;
  description?: string;
  title?: string;
  displayTitle: string;
  launchCwd?: string;
  panePath?: string;
  panePathLossy?: boolean;
  ephemeral?: boolean;
  ephemeralDraftScope?: string;
  firstSeenAt?: number;
  lastActiveAt?: number;
  endedAt?: number;
  revision?: string;
  tone: "working" | "idle" | "attention" | "detected" | "unknown" | "ended";
  stateLabel: string;
  terminalName?: string;
  terminalKey?: string;
  terminalAlive: boolean;
  liveSession?: DashboardSession;
  quickShell?: EphemeralAgent;
  record?: AgentRegistryRecord;
}>;

export type WorkspaceSwitchOutcome = "switched" | "current" | "blocked" | "conflict";

export type DashboardHost =
  | Readonly<{ kind: "page" }>
  | Readonly<{
      kind: "overlay";
      workspaceAPI: WorkspaceAPI;
      preferences: OperatorPreferencesService;
      snippets: SnippetService;
      readInventory: (force?: boolean) => Promise<DashboardInventory>;
      activeWorkspaceId: () => string | undefined;
      activeWorkspaceName: () => string | undefined;
      activeWorkspaceSaveLabel: () => string | undefined;
      activeSessionScopes: () => ReadonlySet<string>;
      activeSessionLeafOrder?: () => readonly string[];
      /** The scope that this page gives its quick shells. */
      quickShellScope?: () => string | undefined;
      /** This page's own list of quick shells, which names the workspace when a broker does not. */
      listedQuickShell?: (draftScope: string) => Readonly<{ workspaceScope?: string }> | undefined;
      canAddSessionPane: (session: DashboardSession) => boolean;
      onClose: () => void;
      onOpenWorkspace: (record: WorkspaceRecord) => Promise<WorkspaceSwitchOutcome>;
      onEditActiveWorkspace: () => void;
      onFocusActiveSession: (session: DashboardSession) => boolean;
      onAddSessionPane: (session: DashboardSession) => boolean;
      activeRealm?: () => string | undefined;
      getInsertTarget?: () => AgentInsertTarget | undefined;
      /** Why there is no such target, where more is known than that no pane takes text. */
      insertDisabledTitle?: () => string | undefined;
      onInsertReference?: (text: string, session?: DashboardSession, beforeFocus?: () => void, expectedScope?: string) => AgentRefInsertResult;
      onStageForkCommand?: (command: string, targetRealm?: string) => Promise<"staged" | "unavailable" | "failed">;
      onFocusQuickShell?: (draftScope: string, opts?: Readonly<{ openKeep?: boolean }>) => Promise<boolean>;
      onLaunchEphemeralAgent?: (req: EphemeralAgentLaunchRequest) => Promise<EphemeralAgentLaunchOutcome>;
      onWorkspacesMutated?: (records: readonly WorkspaceRecord[]) => void;
    }>;

export class Dashboard {
  private readonly host: DashboardHost;
  private readonly cleanup: Array<() => void> = [];
  private destroyed = false;
  private suspended = false;
  private readonly previewVisibilityControls = new Set<Readonly<{ suspend: () => void; resume: () => void }>>();
  private overlayWorkspaceBadge?: HTMLElement;
  private overlaySaveBadge?: HTMLElement;
  private workspacesLoaded = false;
  private workspacesLoading = false;
  private workspaceSerial = 0;
  private lastUpdated?: number;
  private refreshPending = false;
  private refreshError = "";
  // Consecutive failed refreshes. While above zero the list is stale: a timer
  // retries with backoff, and a returning page or network retries at once.
  private refreshFailures = 0;
  private refreshRetry?: number;
  private readonly resultStatus = element("p", "dashboard-results");
  private readonly emptyResults = element("div", "dashboard-empty-results");
  private readonly sessionsPanel = element("section", "dashboard-sessions");
  private readonly agentsPanel = element("section", "dashboard-agents");
  private readonly settingsPanel = element("section", "dashboard-settings");
  private readonly aliasArchive = element("details", "dashboard-settings-panel detached-aliases");
  private activeSection: DashboardSection = "sessions";
  private navigationEl?: HTMLElement;
  private titlesHeading?: HTMLElement;
  private readonly navButtons = new Map<DashboardSection, HTMLButtonElement>();
  private readonly resumeNote = element("p", "dashboard-resume-note");
  private resumeRecentApplied = false;
  private discovery: SessionDiscovery = { pinned: [], recent: [] };
  private readonly favorites: DashboardFavorites;
  private readonly favoritesStatus = element("p", "dashboard-favorites-status");
  private listMode: ListMode = "all";
  private sortMode: SessionSortMode = "output";
  private agentPrefs: AgentPreferences = readAgentPreferences();
  private readonly listModes = element("div", "dashboard-list-modes");
  private readonly segmentedModes = element("div", "dashboard-segmented");
  private readonly agentSearchInput = element("input", "dashboard-search-input dashboard-agent-search");
  private readonly agentViewSegmented = element("div", "dashboard-segmented dashboard-agent-view-toggle");
  private readonly agentSegmentedModes = element("div", "dashboard-segmented");
  private readonly agentSubagentsToggle = element("button", "dashboard-subagents-toggle");
  private readonly agentWorkspaceFilterSelect = element("select", "dashboard-workspace-filter dashboard-agent-workspace-filter");
  private readonly agentTerminalChip = element("span", "dashboard-filter-chip");
  private readonly agentTerminalChipLabel = element("span", "dashboard-filter-chip__label");
  private readonly agentFolderChip = element("span", "dashboard-filter-chip");
  private readonly agentFolderChipLabel = element("span", "dashboard-filter-chip__label");
  private readonly agentResultStatus = element("p", "dashboard-results");
  private readonly agentListContainer = element("div", "agent-list");
  private readonly agentEmptyState = element("div", "dashboard-empty");
  private readonly agentGroupNodes = new Map<string, AgentGroupView>();
  private lastAgentWorkspaceFilterSignature = "";
  private agentViewMode: DashboardAgentViewMode = readAgentViewPref();
  private agentStatusFilter: "live" | "past" | "all" = "live";
  private agentSearchQuery = "";
  private agentWorkspaceFilterId = "";
  private agentTerminalFilter = "";
  private agentFolderFilter = "";
  private agentTerminalIncarnationFilter?: Readonly<{ draftScope: string; label: string }>;
  private agentIncarnationRecords = new Map<string, AgentRegistryRecord>();
  private agentIncarnationLoadedScope = "";
  private agentIncarnationLoading = false;
  private agentIncarnationSerial = 0;
  private agentIncludeSubagents?: boolean;
  private agentPastPageLimit = AGENT_PAST_PAGE_STEP;
  private readonly expandedAgentPastDrawers = new Set<string>();
  private readonly collapsedAgentPastDrawersDuringFilter = new Set<string>();
  private readonly expandedPastOnlyGroups = new Set<string>();
  private readonly deepLinkedAgentGroups = new Set<string>();
  private readonly agentPastLimitByGroup = new Map<string, number>();
  private readonly agentGroupPastRecords = new Map<string, AgentRegistryRecord>();
  private readonly agentGroupPastCursor = new Map<string, string>();
  private readonly agentGroupPastLoading = new Set<string>();
  private readonly agentGroupPastExhausted = new Set<string>();
  private lastPastCountByWorkspace: Readonly<Record<string, number>> = Object.freeze({});
  private pendingPastFocusTarget?: Readonly<{ workspaceKey: string; previousShownCount: number }>;
  private agentRegistryRecords = new Map<string, AgentRegistryRecord>();
  private agentRegistryCounts: AgentRegistryCounts = { live: 0, past: 0, subagents: 0 };
  private agentRegistryLoaded = false;
  private agentRegistryLoading = false;
  private agentRegistryLoadingMore = false;
  private agentRegistryError = "";
  private agentRegistryNextCursor?: string;
  private agentFilteredPastRecords = new Map<string, AgentRegistryRecord>();
  private agentFilteredRecordsKey = "";
  private agentFilteredNextCursor = new Map<string, string>();
  private agentFilteredExhausted = new Set<string>();
  private agentRegistrySerial = 0;
  private agentLineageRecords: readonly AgentRegistryRecord[] = [];
  private agentLineageStandaloneCount = 0;
  private agentLineageLoaded = false;
  private agentLineageLoading = false;
  private agentLineageError = "";
  private agentLineageSerial = 0;
  private readonly collapsedLineageHandles = readCollapsedLineageHandles();
  private readonly expandedLineageHandles = new Set<string>();
  private showAllEndedEphemeralLineage = false;
  private agentProjectionEpoch = 0;
  private readonly agentDetailsCache = new Map<string, AgentRegistryRecord>();
  private readonly agentDetailsLoading = new Set<string>();
  private readonly expandedAgents = new Set<string>();
  private readonly pendingAgentDeleteConfirm = new Set<string>();
  private readonly agentEditDrafts = new Map<string, AgentEditDraft>();
  private readonly agentTracker = new AgentActivityTracker();
  private pendingAgentFocusHandle?: string;
  private pendingLineageFocusHandle?: string;
  private highlightedLineageHandle?: string;
  private lineageHighlightTimer?: ReturnType<typeof setTimeout>;
  private agentEditDialog?: HTMLDialogElement;
  private agentEditReturnFocus?: HTMLElement;
  private readonly terminalAgentsCache = new Map<string, Readonly<{ at: number; items: readonly AgentRegistryRecord[]; nextCursor?: string }>>();
  private readonly terminalAgentsInFlight = new Map<string, Promise<void>>();
  private readonly agentRefTimers = new Map<HTMLElement, ReturnType<typeof setTimeout>>();
  private statusTransientTimer?: ReturnType<typeof setTimeout>;
  private syncAgentSettings?: () => void;
  private revealAgentCommands?: () => void;
  private cachedWorkspaceIndexSource?: readonly WorkspaceRecord[];
  private cachedWorkspacesBySession = new Map<string, readonly string[]>();
  private cachedWorkspaceIdsBySession = new Map<string, ReadonlySet<string>>();
  private readonly sortToggle = element("button", "dashboard-sort-toggle");
  private readonly newSession = element("button", "dashboard-create-shortcut", "+ New session");
  private readonly refreshButton = element("button", "dashboard-refresh dashboard-icon-button");
  private agentLoadMoreSerial = 0;
  private readonly workspaceRefresh = element("button", "dashboard-workspace-refresh", "↻ Refresh");
  private readonly creationPanel = element("section", "dashboard-create-panel");
  private readonly createTarget = element("select");
  private readonly createTargets = new Map<string, DashboardServer>();
  private creationBusy = false;
  private createSelectionExplicit = false;
  private readDeviceHints(): void {
    try {
      this.lastSession = readLastSession(window.localStorage); this.discovery = readSessionDiscovery(window.localStorage);
    } catch { /* retain in-page hints if storage is unavailable */ }
  }
  private isFavorite(scope: string): boolean { return this.favorites.snapshot().favorites.includes(scope); }
  private recentAt(scope: string): number { return this.recentTimes.get(scope) ?? 0; }
  private updateRecentProjection(): void {
    this.recentProjection = this.inventory ? recentSessions(this.inventory, this.discovery, this.lastSession) : [];
    this.recentTimes = new Map(this.recentProjection.map(item => [item.session.draftScope, item.at]));
    this.recentRecreated = new Set(this.recentProjection.filter(item => item.recreated).map(item => item.session.draftScope));
  }
  private readonly realmNodes = new Map<string, HTMLElement>();
  private readonly serverNodes = new Map<string, ServerView>();
  private readonly serverPages = new Map<string, number>();
  private lastMatchedCount = 0;
  private lastSoleMatchedScope?: string;
  private keyboardActiveCardId?: string;
  private readonly favoriteCardErrors = new Map<string, string>();
  private readonly sessionNodes = new Map<string, SessionRow>();
  private readonly recentNodes = new Map<string, SessionRow>();
  private recentProjection: readonly RecentSession[] = [];
  private recentTimes = new Map<string, number>();
  private recentRecreated = new Set<string>();
  private readonly defaultSection = element("section", "dashboard-default-session");
  private readonly defaultRows = element("div", "dashboard-default-rows session-grid");
  private readonly defaultNotes = element("div", "dashboard-default-notes");
  private landingHasContent = false;
  private readonly workspaceNodes = new Map<string, { record: WorkspaceRecord; el: HTMLElement }>();
  private readonly workspaceCardDrafts = new Map<string, { tree: WorkspaceNode; dirty: boolean; preset?: WorkspaceLayoutPreset }>();
  private readonly workspaceList = element("ul", "workspace-panel__list");
  private readonly workspaceStatus = element("output", "workspace-panel__status");
  private workspaceCreate?: HTMLElement;
  private resumeLaunchPending = false;
  private resumeUserInteracted = false;
  private syncStartupWorkspaceOptions?: () => void;
  private syncQuickShellSettings?: () => void;
  private readonly onPageShow = (): void => { this.syncScrollbackPreference(); this.syncQuickShellSettings?.(); void this.refresh("return"); };
  private readonly onVisibility = (): void => { if (document.visibilityState === "visible") { this.syncScrollbackPreference(); void this.refresh("return"); } };
  private readonly onOnline = (): void => { if (this.refreshFailures > 0 && document.visibilityState === "visible") void this.refresh("retry"); };
  private readonly clipboard: ClipboardPanel;
  private readonly gate = new RefreshGate(); private readonly status = element("p", "dashboard-status"); private readonly content = element("div", "dashboard-content"); private requestSerial = 0; private periodic?: number; private agentPeriodic?: number; private hiddenNotifPeriodic?: number; private hiddenNotifInFlight = false; private navigationReloadPending = false;
  private readonly workspacePanel = element("section", "workspace-panel");
  private readonly workspaceAPI: WorkspaceAPI;
  private workspaceRecords: readonly WorkspaceRecord[] = [];
  private workspaceInventory?: DashboardInventory;
  private workspaceDraftSelected: string[] = [];
  private workspaceDraftPreset?: WorkspaceLayoutPreset;
  private readonly searchInput = element("input", "dashboard-search-input"); private filterQuery = ""; private collapsedGroups = new Set<string>(); private readonly expandedSessions = new Set<string>(); private view: readonly RealmView[] = [];
  // Device history is a display hint. Recent resolves from the same inventory
  // as the main list, and only a trusted Open stages an identity or adopts.
  private readonly landing = element("section", "dashboard-landing");
  private lastSession?: LastSessionRecord;
  private defaultPreference?: DefaultSessionPreference;
  private inventory?: DashboardInventory;
  private landingFocusPending = false;
  private landingFilterApplied = false;
  private landingActionPending = false;
  private previewDialog?: HTMLDialogElement;
  private previewQueue: Promise<void> = Promise.resolve();
  private readonly previewSnapshots = new Map<string, SessionPreview>();
  private readonly previewSnapshotListeners = new Map<string, Set<(preview: SessionPreview) => void>>();
  private scrollbackRows = readScrollbackRows();
  private scrollbackWasSaved = true;
  private nextSessionDOMId = 0;
  private scrollbackSelect?: HTMLSelectElement;
  private syncScrollbackPreference(refreshTerminals = false): void {
    if (!this.scrollbackWasSaved) return;
    const rows = readScrollbackRows();
    if (rows === this.scrollbackRows && !refreshTerminals) return;
    this.scrollbackRows = rows;
    if (this.scrollbackSelect) this.scrollbackSelect.value = String(rows);
    if (this.inventory) preserveFocus(() => this.render(this.inventory!));
  }
  private readonly handleFragmentTransition = (): void => {
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    if (fragment.has("handle")) {
      if (this.navigationReloadPending) return;
      this.navigationReloadPending = true;
      window.location.reload();
      return;
    }
    if (this.host.kind === "page") {
      const target = parseDashboardHash(window.location.hash);
      if (target) this.navigateToSection(target);
    }
  };
  // One preferences service per page: the default-session read and the
  // Appearance card share its single load (shared-landing-inventory).
  private readonly preferences: OperatorPreferencesService;
  private readonly fetcher: FetchLike;
  // An injected fetch (a test) reaches every client. Otherwise each client
  // keeps its own default request budget: an image transfer gets longer than
  // a small read, and appearance preferences shorter.
  constructor(
    private readonly root: HTMLElement,
    injected?: FetchLike,
    preferences?: OperatorPreferencesService,
    host: DashboardHost = { kind: "page" },
  ) {
    this.host = host;
    const fetch = injected && ((input: string, init: RequestInit) => injected(input, init));
    this.fetcher = injected ?? boundedFetch;
    this.workspaceAPI = host.kind === "overlay" ? host.workspaceAPI : new WorkspaceAPI(injected);
    this.favorites = new DashboardFavorites(fetch);
    this.preferences = host.kind === "overlay" ? host.preferences : (preferences ?? new OperatorPreferencesService({ fetch }));
    syncAgentCommands(this.preferences);
    this.clipboard = new ClipboardPanel({
      text: host.kind === "overlay" ? host.snippets : new SnippetService({ fetch, origin: deviceOrigin(window) }),
      images: new ClipboardImages({ fetch, origin: deviceOrigin(window) }),
      preferences: new ClipboardPreferencesService({ fetch }),
    });
    const onAgentPatched = (event: Event): void => {
      if (this.destroyed) return;
      const record = (event as CustomEvent<AgentRegistryRecord>).detail;
      if (!record?.handle) return;
      const prevDetail = this.agentDetailsCache.get(record.handle);
      const merged = prevDetail?.visits && !record.visits
        ? Object.freeze({ ...record, visits: prevDetail.visits })
        : record;
      this.agentRegistryRecords.set(record.handle, merged);
      if (prevDetail) this.agentDetailsCache.set(record.handle, merged);
      this.terminalAgentsCache.clear();
      this.applyAgentPatchToInventory(merged);
      if (this.agentLineageLoaded) {
        void this.refreshAgentLineage(true);
      }
      if (!this.agentsPanel.hidden) this.renderAgentsSection();
    };
    window.addEventListener(AGENT_PATCHED_EVENT, onAgentPatched);
    this.cleanup.push(() => window.removeEventListener(AGENT_PATCHED_EVENT, onAgentPatched));
  }
  mount(): void {
    this.mountContent();
    if (this.host.kind === "page") {
      this.installPageLifecycle();
    } else {
      void this.loadDefaultPreference();
      this.startPeriodicRefresh();
      void this.refresh("initial");
    }
  }
  private mountContent(): void {
    const isOverlay = this.host.kind === "overlay";
    if (!isOverlay) document.body.classList.add("dashboard-mode");
    const header = element("header", "dashboard-header"); const titles = element("div");
    if (isOverlay) {
      const eyebrowRow = element("div", "dashboard-overlay-context");
      const wsBadge = element("span", "dashboard-overlay-workspace");
      const saveBadge = element("span", "dashboard-overlay-save");
      saveBadge.setAttribute("role", "status");
      saveBadge.setAttribute("aria-live", "polite");
      saveBadge.hidden = true;
      this.overlayWorkspaceBadge = wsBadge;
      this.overlaySaveBadge = saveBadge;
      eyebrowRow.append(element("p", "dashboard-eyebrow", "PERSEA TERMINAL"), wsBadge, saveBadge);
      titles.append(eyebrowRow, element("h1", undefined, "Sessions"));
      this.updateOverlayHeaderContext();
    } else {
      titles.append(element("p", "dashboard-eyebrow", "PERSEA TERMINAL"), element("h1", undefined, "Sessions"));
    }
    this.refreshButton.type = "button"; this.refreshButton.append(refreshIcon("dashboard-control-icon")); this.refreshButton.title = "Refresh sessions"; this.refreshButton.setAttribute("aria-label", "Refresh sessions"); this.refreshButton.addEventListener("click", () => void this.refresh("manual"));
    this.workspaceRefresh.type = "button"; this.workspaceRefresh.setAttribute("aria-label", "Refresh workspaces"); this.workspaceRefresh.addEventListener("click", () => void this.refresh("manual"));
    const clipboard = element("button", "dashboard-clipboard"); clipboard.type = "button"; clipboard.setAttribute("aria-label", "Open shared clipboard"); clipboard.append(clipboardIcon("clipboard"), element("span", undefined, "Clipboard")); clipboard.addEventListener("click", () => this.clipboard.open(clipboard));
    const headerActions = element("div", "dashboard-header-actions");
    const caps = readDocumentCapabilities(document);
    let usageGauge: UsageGaugeWidget | undefined;
    if (!isOverlay && caps.usageGauge) {
      usageGauge = new UsageGaugeWidget({ variant: "dashboard", win: window, fetch: this.fetcher });
      headerActions.append(usageGauge.element);
      this.cleanup.push(() => usageGauge!.dispose());
    }
    if (!isOverlay && caps.fileBrowserRealms.length > 0) {
      const filesLink = element("a", "action dashboard-files-link");
      filesLink.href = `/file?realm=${encodeURIComponent(caps.fileBrowserRealms[0]!)}`;
      filesLink.append(filesTreeIcon("dashboard-action-icon"), document.createTextNode("Files"));
      filesLink.setAttribute("aria-label", "Browse files");
      headerActions.append(filesLink);
    }
    headerActions.append(this.newSession, this.refreshButton, clipboard);
    if (isOverlay) {
      const fullPageLink = element("a", "action dashboard-overlay-full-link", "Full page ↗");
      fullPageLink.href = "/";
      fullPageLink.title = "Open full standalone Dashboard";
      fullPageLink.setAttribute("aria-label", "Open full standalone Dashboard");
      const closeOverlay = element("button", "dashboard-icon-button dashboard-overlay-close", "×");
      closeOverlay.type = "button";
      closeOverlay.title = "Close dashboard overlay (Esc)";
      closeOverlay.setAttribute("aria-label", "Close dashboard overlay");
      closeOverlay.addEventListener("click", () => { if (this.host.kind === "overlay") this.host.onClose(); });
      headerActions.append(fullPageLink, closeOverlay);
    }
    header.append(titles, headerActions);
    try { this.collapsedGroups = readCollapsedGroups(window.localStorage); } catch { /* collapse is only a device hint */ }
    this.readDeviceHints();
    const search = element("div", "dashboard-search");
    const searchWrap = element("div", "dashboard-search-wrap");
    this.searchInput.type = "search"; this.searchInput.name = "session-filter"; this.searchInput.placeholder = "Filter sessions, agents, projects…"; this.searchInput.autocomplete = "off";
    this.searchInput.setAttribute("aria-label", "Filter sessions by name or alias");
    this.searchInput.addEventListener("input", () => { this.keyboardActiveCardId = undefined; this.filterQuery = this.searchInput.value; this.serverPages.clear(); this.applyPresentation(); });
    this.searchInput.addEventListener("blur", () => { this.keyboardActiveCardId = undefined; this.syncSearchKeyboardActiveDom(false); });
    const clear = element("button", "dashboard-search-clear", "×"); clear.type = "button"; clear.setAttribute("aria-label", "Clear session filter");
    clear.addEventListener("click", () => { this.keyboardActiveCardId = undefined; this.searchInput.value = ""; this.filterQuery = ""; this.serverPages.clear(); this.applyPresentation(); this.searchInput.focus(); });
    this.searchInput.addEventListener("keydown", (event) => {
      if (!event.isTrusted || event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        if (this.searchInput.value !== "") {
          event.preventDefault(); event.stopPropagation(); clear.click(); return;
        }
        if (this.keyboardActiveCardId !== undefined) {
          event.preventDefault(); event.stopPropagation(); this.keyboardActiveCardId = undefined; this.syncSearchKeyboardActiveDom(false); return;
        }
        return;
      }
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
        if ((event.key === "Home" || event.key === "End") && this.searchInput.value !== "" && this.keyboardActiveCardId === undefined) return;
        const cards = this.navigableSessionCards();
        if (cards.length === 0) return;
        event.preventDefault();
        const curIdx = this.keyboardActiveCardId !== undefined
          ? cards.findIndex((card) => card.id === this.keyboardActiveCardId)
          : -1;
        let nextIdx: number;
        if (event.key === "Home") nextIdx = 0;
        else if (event.key === "End") nextIdx = cards.length - 1;
        else if (event.key === "ArrowDown") nextIdx = curIdx < 0 ? 0 : (curIdx + 1) % cards.length;
        else nextIdx = curIdx < 0 ? cards.length - 1 : (curIdx - 1 + cards.length) % cards.length;
        this.keyboardActiveCardId = cards[nextIdx]!.id;
        this.syncSearchKeyboardActiveDom(true);
        return;
      }
      if (event.key === "Enter" && !event.repeat) {
        if (this.keyboardActiveCardId !== undefined) {
          const activeCard = this.navigableSessionCards().find((card) => card.id === this.keyboardActiveCardId);
          const scope = activeCard?.dataset.sessionScope;
          const activeRow = scope ? this.sessionNodes.get(scope) : undefined;
          if (activeRow && this.openSessionRow(activeRow)) {
            event.preventDefault();
            return;
          }
        }
        if (normalizeSessionFilter(this.filterQuery) === "") return;
        // Gate Enter on the pre-pagination matched count so a single overflow
        // session sitting alone on page 2 never triggers sole-match open.
        if (this.lastMatchedCount !== 1 || !this.lastSoleMatchedScope) return;
        const soleRow = this.sessionNodes.get(this.lastSoleMatchedScope);
        if (!soleRow || !this.openSessionRow(soleRow)) return;
        event.preventDefault();
      }
    });
    searchWrap.append(this.searchInput, clear);
    search.append(searchWrap);
    this.status.setAttribute("role", "status"); this.status.setAttribute("aria-live", "polite"); this.workspacePanel.setAttribute("aria-label", "Workspaces");
    if (isOverlay) {
      this.root.classList.add("dashboard", "dashboard--overlay");
      this.root.setAttribute("aria-label", "Persea Terminal dashboard overlay");
    } else {
      this.root.className = "dashboard";
      this.root.setAttribute("aria-label", "Persea Terminal dashboard");
    }
    this.landing.setAttribute("aria-label", "Default session");
    this.defaultSection.append(element("h2", undefined, "Default session"), this.defaultNotes, this.defaultRows);
    this.landing.append(this.defaultSection);
    this.landing.hidden = true;
    this.resumeNote.setAttribute("role", "status");
    this.resumeNote.hidden = true;
    this.resultStatus.setAttribute("role", "status");
    this.emptyResults.hidden = true;
    const reset = element("button", undefined, "Clear filter"); reset.type = "button";
    reset.addEventListener("click", () => {
      this.listMode = "all";
      clear.click();
    });
    this.emptyResults.append(element("p", undefined, "No sessions match this filter."), reset);
    this.listModes.setAttribute("aria-label", "Session lists");
    this.segmentedModes.setAttribute("role", "group");
    this.segmentedModes.setAttribute("aria-label", "Filter mode");
    for (const [mode, label] of LIST_MODES) {
      const button = element("button", undefined, label); button.type = "button"; button.dataset.mode = mode;
      button.addEventListener("click", () => { this.listMode = mode; this.serverPages.clear(); if (this.inventory) preserveFocus(() => this.render(this.inventory!)); else this.applyPresentation(); });
      this.segmentedModes.append(button);
    }
    this.listModes.append(this.segmentedModes);
    this.cleanup.push(subscribeAgentPreferences((next) => {
      this.agentPrefs = next;
      const agentsBtn = this.navButtons.get("agents");
      if (agentsBtn) agentsBtn.hidden = !next.enabled;
      if (!next.enabled && this.activeSection === "agents") {
        this.navigateToSection({ section: "sessions" });
      }
      this.syncAgentSettings?.();
      this.syncAgentsNavAttention();
      if (this.inventory) preserveFocus(() => this.render(this.inventory!));
      else this.applyPresentation();
      if (!this.agentsPanel.hidden) this.renderAgentsSection();
    }));
    this.sortToggle.type = "button";
    this.syncSortToggle();
    this.sortToggle.addEventListener("click", () => {
      this.sortMode = this.sortMode === "output" ? "name" : "output";
      this.serverPages.clear();
      this.syncSortToggle();
      if (this.inventory) preserveFocus(() => this.render(this.inventory!));
    });
    this.listModes.append(this.sortToggle);
    this.newSession.type = "button"; this.newSession.hidden = true; this.newSession.setAttribute("aria-label", "New session"); this.newSession.title = "Create a session";
    this.creationPanel.id = "dashboard-create"; this.creationPanel.hidden = true;
    this.newSession.setAttribute("aria-controls", this.creationPanel.id); this.newSession.setAttribute("aria-expanded", "false");
    const createHeading = element("div", "dashboard-panel-heading");
    const closeCreate = element("button", "dashboard-icon-button", "×"); closeCreate.type = "button"; closeCreate.setAttribute("aria-label", "Close new session form");
    closeCreate.addEventListener("click", () => { this.creationPanel.hidden = true; this.newSession.setAttribute("aria-expanded", "false"); this.creationPanel.querySelector(".session-create-open")?.replaceChildren(); this.newSession.focus(); });
    createHeading.append(element("h2", undefined, "New session"), closeCreate);
    this.creationPanel.append(createHeading, this.renderCreate());
    this.newSession.addEventListener("click", () => {
      this.creationPanel.hidden = !this.creationPanel.hidden;
      this.newSession.setAttribute("aria-expanded", String(!this.creationPanel.hidden));
      if (!this.creationPanel.hidden) (this.createTarget.value ? this.creationPanel.querySelector<HTMLInputElement>('input[name="name"]') : this.createTarget)?.focus({ preventScroll: true });
    });
    const scrollback = createScrollbackControl(this.scrollbackRows, rows => {
      this.scrollbackRows = rows;
      const saved = saveScrollbackRows(rows);
      this.scrollbackWasSaved = saved;
      this.status.textContent = saved ? "Default saved on this device. Applies when opening terminals without their own setting; open terminals keep their current limit." : "Default selected for this page. This browser could not save the preference.";
      if (this.inventory) preserveFocus(() => this.render(this.inventory!));
    }, { deviceDefault: true });
    scrollback.label.title = "Default for terminals opened on this device. A terminal's own setting takes priority. Already open terminals keep their current limit.";
    this.scrollbackSelect = scrollback.select;
    const onStorage = (event: StorageEvent): void => {
      if (event.key === SCROLLBACK_STORAGE_KEY || event.key === TERMINAL_SCROLLBACK_STORAGE_KEY || event.key === null) { this.scrollbackWasSaved = true; this.syncScrollbackPreference(true); }
      if (event.key === "persea-terminal.session-discovery.v1" || event.key === "persea-terminal.last-session.v1" || event.key === null) {
        this.readDeviceHints(); if (this.inventory) preserveFocus(() => this.render(this.inventory!));
      }
    };
    window.addEventListener("storage", onStorage); this.cleanup.push(() => window.removeEventListener("storage", onStorage));
    const onKeydown = (event: KeyboardEvent): void => {
      if (!event.isTrusted || this.destroyed || this.suspended || event.defaultPrevented) return;
      if (document.querySelector("dialog[open]")) return;
      if (usageGauge?.isOpen()) return;
      if (event.key === "Escape" && !this.creationPanel.hidden) {
        if (this.host.kind === "overlay") return;
        event.preventDefault(); closeCreate.click(); return;
      }
      if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const target = event.target;
        if (target instanceof HTMLElement && (target.matches("input, textarea, select") || target.isContentEditable)) return;
        if (!this.sessionsPanel.hidden) {
          event.preventDefault(); this.searchInput.focus(); this.searchInput.select();
        } else if (!this.agentsPanel.hidden) {
          event.preventDefault(); this.agentSearchInput.focus(); this.agentSearchInput.select();
        }
      }
    };
    document.addEventListener("keydown", onKeydown); this.cleanup.push(() => document.removeEventListener("keydown", onKeydown));
    const toolbar = element("div", "dashboard-toolbar"); this.listModes.append(this.resultStatus); toolbar.append(search, this.listModes);
    this.favoritesStatus.setAttribute("role", "status");
    this.sessionsPanel.append(this.resumeNote, toolbar, this.favoritesStatus, this.emptyResults, this.content);
    this.buildAgentsPanel();
    this.settingsPanel.append(this.sessionsCard(scrollback.label), this.agentsCard(), this.appearanceCard(), this.startupSizingCard(), this.keyboardCard(), this.aliasArchive);
    this.titlesHeading = titles.querySelector("h1")!;
    const navigation = element("nav", "dashboard-navigation"); navigation.setAttribute("aria-label", "Dashboard sections");
    this.navigationEl = navigation;
    const panels: ReadonlyArray<Readonly<{ key: DashboardSection; label: string; panel: HTMLElement }>> = [
      { key: "sessions", label: "Sessions", panel: this.sessionsPanel },
      { key: "agents", label: "Agents", panel: this.agentsPanel },
      { key: "workspaces", label: "Workspaces", panel: this.workspacePanel },
      { key: "settings", label: "Settings", panel: this.settingsPanel },
    ];
    for (const { key, label, panel } of panels) {
      panel.id = `dashboard-${key}`;
      const button = element("button"); button.type = "button";
      button.dataset.section = key;
      button.dataset.label = label;
      button.append(element("span", undefined, label));
      button.setAttribute("aria-controls", panel.id);
      button.setAttribute("aria-current", key === "sessions" ? "page" : "false");
      if (key === "agents") button.hidden = !this.agentPrefs.enabled;
      button.addEventListener("click", () => {
        this.navigateToSection({ section: key });
      });
      this.navButtons.set(key, button);
      navigation.append(button); panel.hidden = key !== "sessions";
    }
    navigation.addEventListener("keydown", (event) => {
      const buttons = Array.from(navigation.querySelectorAll<HTMLButtonElement>("button")).filter((candidate) => !candidate.hidden);
      const index = buttons.findIndex((candidate) => candidate === document.activeElement);
      if (index < 0 || buttons.length === 0) return;
      if (event.key === "ArrowRight") { event.preventDefault(); buttons[(index + 1) % buttons.length]!.focus(); }
      else if (event.key === "ArrowLeft") { event.preventDefault(); buttons[(index - 1 + buttons.length) % buttons.length]!.focus(); }
      else if (event.key === "Home") { event.preventDefault(); buttons[0]!.focus(); }
      else if (event.key === "End") { event.preventDefault(); buttons[buttons.length - 1]!.focus(); }
    });
    this.root.replaceChildren(header, navigation, this.creationPanel, this.landing, this.status, this.sessionsPanel, this.agentsPanel, this.workspacePanel, this.settingsPanel);
    const hashTarget = this.host.kind === "page" ? parseDashboardHash(window.location.hash) : undefined;
    if (hashTarget) {
      this.navigateToSection(hashTarget);
    } else if (this.agentPrefs.enabled && this.agentPrefs.defaultDashboardToAgents) {
      this.navigateToSection({ section: "agents" });
    } else {
      this.navigateToSection({ section: "sessions" });
    }
    this.cleanup.push(this.favorites.subscribe(snapshot => {
      this.favoritesStatus.textContent = snapshot.message;
      if (snapshot.message === "" && snapshot.pending.length === 0) this.favoriteCardErrors.clear();
      if (this.inventory) preserveFocus(() => this.render(this.inventory!));
    }));
  }
  private installPageLifecycle(): void {
    this.cleanup.push(installTapFeedback(document));
    // Device memory and the operator's default are read before any render;
    // neither is authority, and neither can act on its own.
    this.landingFocusPending = new URLSearchParams(window.location.search).get("resume") === "1";
    this.resumeLaunchPending = this.landingFocusPending;
    if (this.resumeLaunchPending) {
      const markInteracted = (): void => { this.resumeUserInteracted = true; };
      window.addEventListener("pointerdown", markInteracted, { capture: true, once: true });
      window.addEventListener("keydown", markInteracted, { capture: true, once: true });
      this.cleanup.push(() => {
        window.removeEventListener("pointerdown", markInteracted, { capture: true });
        window.removeEventListener("keydown", markInteracted, { capture: true });
      });
    }
    void this.loadDefaultPreference();
    window.addEventListener("pageshow", this.onPageShow); window.addEventListener("hashchange", this.handleFragmentTransition); document.addEventListener("visibilitychange", this.onVisibility); window.addEventListener("online", this.onOnline); this.startPeriodicRefresh(); void this.refresh("initial");
  }
  private startPeriodicRefresh(): void {
    this.stopPeriodicRefresh();
    if (this.host.kind === "page") {
      this.periodic = window.setInterval(() => {
        if (this.destroyed || this.suspended || document.visibilityState !== "visible") return;
        if (this.agentEditDialog?.open) return;
        void this.refresh("background");
      }, 60_000);
    }
    this.agentPeriodic = window.setInterval(() => {
      if (this.destroyed || this.suspended || document.visibilityState !== "visible") return;
      if (this.agentsPanel.hidden || this.agentEditDialog?.open) return;
      void this.refresh("background");
    }, 15_000);
    if (this.host.kind === "page") {
      this.hiddenNotifPeriodic = window.setInterval(() => {
        if (this.destroyed || this.suspended || document.visibilityState === "visible") return;
        if (!shouldPollHiddenAgentNotifications(this.agentPrefs, window)) return;
        void this.refreshHiddenAgentNotifications();
      }, 30_000);
    }
  }
  private async refreshHiddenAgentNotifications(): Promise<void> {
    if (this.destroyed || this.suspended || this.hiddenNotifInFlight || this.refreshPending) return;
    if (!shouldPollHiddenAgentNotifications(this.agentPrefs, window)) return;
    this.hiddenNotifInFlight = true;
    try {
      const parsed = await readInventory(this.fetcher);
      if (this.destroyed) return;
      this.inventory = parsed;
      this.syncAgentsNavAttention();
    } catch {
      // Background hidden-tab notification poll is best-effort.
    } finally {
      this.hiddenNotifInFlight = false;
    }
  }
  private stopPeriodicRefresh(): void {
    if (this.periodic !== undefined) {
      window.clearInterval(this.periodic);
      this.periodic = undefined;
    }
    if (this.agentPeriodic !== undefined) {
      window.clearInterval(this.agentPeriodic);
      this.agentPeriodic = undefined;
    }
    if (this.hiddenNotifPeriodic !== undefined) {
      window.clearInterval(this.hiddenNotifPeriodic);
      this.hiddenNotifPeriodic = undefined;
    }
  }
  private maybeRedirectStartWorkspace(): void {
    if (this.host.kind !== "page" || !this.resumeLaunchPending || this.resumeUserInteracted || this.destroyed) return;
    if (workspacePosture(stablePostureEnvironment(window)) === "phone") {
      this.resumeLaunchPending = false;
      return;
    }
    const prefSnap = this.preferences.snapshot();
    if (prefSnap.status === "loading" || prefSnap.status === "hint" || !this.workspacesLoaded) return;
    this.resumeLaunchPending = false;
    if (prefSnap.status !== "ready") return;
    const targetId = prefSnap.preferences.startWorkspaceId;
    if (!targetId) return;
    const target = this.workspaceRecords.find((record) => record.workspaceId === targetId);
    if (!target) return;
    window.location.replace(workspaceURL(window.location.href, target.name));
  }
  private updateOverlayHeaderContext(): void {
    if (this.host.kind !== "overlay") return;
    if (this.overlayWorkspaceBadge) {
      const wsName = this.host.activeWorkspaceName();
      assignText(this.overlayWorkspaceBadge, wsName ? `Workspace · ${wsName}` : "Workspace");
    }
    if (this.overlaySaveBadge) {
      const saveLabel = this.host.activeWorkspaceSaveLabel() ?? "";
      assignText(this.overlaySaveBadge, saveLabel);
      this.overlaySaveBadge.hidden = saveLabel === "";
    }
  }
  /** Suspends background observers and retry timers while the overlay is hidden. */
  suspend(): void {
    if (this.destroyed || this.suspended) return;
    this.suspended = true;
    this.stopPeriodicRefresh();
    window.clearTimeout(this.refreshRetry);
    this.refreshRetry = undefined;
    for (const control of this.previewVisibilityControls) control.suspend();
  }
  /** Resumes the mounted overlay, preserving tab/search/scroll state and refreshing cleanly. */
  resume(): void {
    if (this.destroyed) return;
    this.suspended = false;
    this.startPeriodicRefresh();
    this.syncScrollbackPreference();
    this.syncOverlayContext();
    for (const control of this.previewVisibilityControls) control.resume();
    void this.refresh("return");
  }
  /** Synchronizes overlay badges and in-place row/workspace actions with the live workspace. */
  syncOverlayContext(): void {
    if (this.destroyed || this.host.kind !== "overlay") return;
    this.updateOverlayHeaderContext();
    for (const rows of [this.sessionNodes, this.recentNodes]) {
      for (const row of rows.values()) row.update(row.current());
    }
    this.syncOverlayWorkspaceCards();
    this.syncInsertButtons();
  }
  private syncOverlayWorkspaceCards(): void {
    if (this.host.kind !== "overlay") return;
    const activeId = this.host.activeWorkspaceId();
    for (const { record, el } of this.workspaceNodes.values()) {
      const isActive = activeId !== undefined && record.workspaceId === activeId;
      if (isActive) el.dataset.wsActiveInOverlay = "true";
      else delete el.dataset.wsActiveInOverlay;
      const badge = el.querySelector<HTMLElement>(".workspace-panel__active-badge");
      if (badge) badge.hidden = !isActive;
      const editLive = el.querySelector<HTMLButtonElement>(".workspace-panel__edit-live");
      if (editLive) editLive.hidden = !isActive;
      const manage = el.querySelector<HTMLElement>(".workspace-panel__manage");
      if (manage) manage.hidden = isActive;
    }
  }
  /** Focuses the primary interactive control when the overlay opens. */
  focusOverlayEntry(): void {
    if (this.destroyed) return;
    if (!this.sessionsPanel.hidden && this.searchInput.isConnected) {
      this.searchInput.focus({ preventScroll: true });
      return;
    }
    if (!this.agentsPanel.hidden && !this.pendingAgentFocusHandle && this.agentSearchInput.isConnected) {
      this.agentSearchInput.focus({ preventScroll: true });
      return;
    }
    if (!this.settingsPanel.hidden && this.settingsPanel.contains(document.activeElement)) return;
    const navCurrent = this.root.querySelector<HTMLButtonElement>('.dashboard-navigation button[aria-current="page"]');
    (navCurrent ?? this.root.querySelector<HTMLElement>(".dashboard-overlay-close"))?.focus({ preventScroll: true });
  }
  /**
   * Unwinds inner dashboard UI state on Escape before closing the overlay.
   * Returns true if Escape was consumed internally (keeping the overlay open),
   * or false if the overlay itself may close (unless a modal dialog is open).
   */
  handleOverlayEscape(): boolean {
    if (this.destroyed) return false;
    if (document.querySelector("dialog[open]")) return true;
    if (!this.creationPanel.hidden) {
      this.creationPanel.hidden = true;
      this.newSession.setAttribute("aria-expanded", "false");
      this.creationPanel.querySelector(".session-create-open")?.replaceChildren();
      this.newSession.focus({ preventScroll: true });
      return true;
    }
    if (!this.sessionsPanel.hidden && (this.searchInput.value !== "" || this.keyboardActiveCardId !== undefined)) {
      this.keyboardActiveCardId = undefined;
      this.searchInput.value = "";
      this.filterQuery = "";
      this.serverPages.clear();
      this.applyPresentation();
      this.searchInput.focus({ preventScroll: true });
      return true;
    }
    if (!this.agentsPanel.hidden) {
      const openMoreMenu = this.agentListContainer.querySelector<HTMLElement>(".lineage-more-menu:not([hidden])");
      if (openMoreMenu) {
        openMoreMenu.hidden = true;
        const trigger = openMoreMenu.previousElementSibling as HTMLElement | null;
        trigger?.setAttribute("aria-expanded", "false");
        trigger?.focus({ preventScroll: true });
        return true;
      }
      if (this.pendingAgentDeleteConfirm.size > 0) {
        this.pendingAgentDeleteConfirm.clear();
        this.renderAgentsSection();
        return true;
      }
      if (this.agentSearchInput.value !== "") {
        this.agentSearchInput.value = "";
        this.agentSearchQuery = "";
        this.agentPastPageLimit = AGENT_PAST_PAGE_STEP;
        this.renderAgentsSection();
        this.agentSearchInput.focus({ preventScroll: true });
        return true;
      }
    }
    const openConfirmation = this.workspacePanel.querySelector<HTMLElement>(".workspace-panel__confirmation:not([hidden])");
    if (openConfirmation) {
      const cancelBtn = openConfirmation.querySelector<HTMLButtonElement>("button:not(.workspace-panel__delete)");
      cancelBtn?.click();
      return true;
    }
    const openManage = this.workspacePanel.querySelector<HTMLDetailsElement>("details.workspace-panel__manage[open]");
    if (openManage) {
      openManage.open = false;
      openManage.querySelector<HTMLElement>("summary")?.focus({ preventScroll: true });
      return true;
    }
    return false;
  }
  // the appearance preferences (theme, terminal font, composer text,
  // terminal position) are operator-wide, so they get a dashboard card. It is
  // collapsed by default — the dashboard's job is choosing a session — and it renders from
  // the page's one preferences read. Saves are ordinary preference updates:
  // every open terminal follows through the storage event, and this card
  // follows theirs the same way.
  private keyboardCard(): HTMLElement {
    const card = element("details", "dashboard-settings-panel dashboard-appearance");
    const heading = element("summary", "dashboard-appearance__summary", "Keyboard");
    const body = element("div", "dashboard-settings-body");
    const note = element("p", "dashboard-appearance__note", "Customize the key bar, favorites and prefixes. Shared defaults apply to every terminal, with optional customization for this device.");
    const open = element("button", "dashboard-settings-action", "Customize keyboard"); open.type = "button";
    const editor = new KeyboardSettings();
    this.cleanup.push(() => editor.dispose());
    open.addEventListener("click", () => editor.open(open));
    body.append(note, open); card.append(heading, body); return card;
  }

  private agentsCard(): HTMLElement {
    const card = element("details", "dashboard-settings-panel dashboard-agents-settings");
    const summary = element("summary", "dashboard-appearance__summary");
    const summaryMeta = element("span", "dashboard-appearance__summary-meta");
    summary.append(element("span", undefined, "Agent sessions"), summaryMeta);
    const body = element("div", "dashboard-settings-body dashboard-agents-settings-body");
    const note = element("p", "dashboard-appearance__note", "Index live coding agents across tmux panes, show hover tooltips, and copy structured handoff references. All providers are enabled by default and new harnesses are discovered automatically.");

    const toggleRow = (labelText: string, onChange: (checked: boolean) => void): Readonly<{ label: HTMLLabelElement; input: HTMLInputElement }> => {
      const label = element("label", "dashboard-check");
      const input = element("input");
      input.type = "checkbox";
      input.addEventListener("change", () => onChange(input.checked));
      label.append(input, element("span", undefined, labelText));
      return { label, input };
    };

    const togglesGrid = element("div", "dashboard-check-grid");
    const enabledToggle = toggleRow("Show agents, badges & tooltips", (checked) => {
      writeAgentPreferences({ ...this.agentPrefs, enabled: checked });
    });
    const defaultAgentsToggle = toggleRow("Start Dashboard on Agents", (checked) => {
      writeAgentPreferences({ ...this.agentPrefs, defaultDashboardToAgents: checked });
    });
    const subagentsToggle = toggleRow("Include sub-agents", (checked) => {
      writeAgentPreferences({ ...this.agentPrefs, showSubagents: checked });
    });
    const compactCodexToggle = toggleRow("Compact Codex calls in Reader Split", (checked) => {
      writeAgentPreferences({ ...this.agentPrefs, compactCodexCalls: checked });
    });
    const notifStatus = element("span", "dashboard-agents-settings__status");
    notifStatus.setAttribute("role", "status");
    notifStatus.setAttribute("aria-live", "polite");
    const notifToggle = toggleRow("Browser notifications (waiting & finished)", (checked) => {
      if (!checked) {
        assignText(notifStatus, "");
        writeAgentPreferences({ ...this.agentPrefs, browserNotifications: false });
        return;
      }
      const NotificationCtor = (window as Window & { Notification?: typeof Notification }).Notification;
      if (typeof NotificationCtor !== "function") {
        notifToggle.input.checked = false;
        assignText(notifStatus, "Browser notifications are not supported in this browser.");
        return;
      }
      if (NotificationCtor.permission === "granted") {
        assignText(notifStatus, "Enabled for waiting and finished agents when this tab is unfocused.");
        writeAgentPreferences({ ...this.agentPrefs, browserNotifications: true });
        return;
      }
      if (NotificationCtor.permission === "denied") {
        notifToggle.input.checked = false;
        assignText(notifStatus, "Notifications are blocked in browser site settings.");
        return;
      }
      void NotificationCtor.requestPermission().then((perm) => {
        if (this.destroyed) return;
        if (perm === "granted") {
          assignText(notifStatus, "Enabled for waiting and finished agents when this tab is unfocused.");
          writeAgentPreferences({ ...this.agentPrefs, browserNotifications: true });
        } else {
          notifToggle.input.checked = false;
          assignText(notifStatus, perm === "denied" ? "Notifications blocked by browser." : "Permission dismissed.");
          writeAgentPreferences({ ...this.agentPrefs, browserNotifications: false });
        }
      }).catch(() => {
        if (this.destroyed) return;
        notifToggle.input.checked = false;
        assignText(notifStatus, "Could not request notification permission.");
      });
    });
    togglesGrid.append(enabledToggle.label, defaultAgentsToggle.label, subagentsToggle.label, compactCodexToggle.label, notifToggle.label);

    const providersWrap = element("div", "dashboard-agent-providers");
    const providersHeading = element("span", "dashboard-appearance__caption", "Enabled agent harnesses");
    const providersList = element("div", "dashboard-agent-provider-chips");
    providersWrap.append(providersHeading, providersList);

    const commandsWrap = element("div", "dashboard-agent-commands");
    commandsWrap.id = "dashboard-agent-commands";
    commandsWrap.tabIndex = -1;
    commandsWrap.setAttribute("role", "group");
    const commandsHeading = element("span", "dashboard-appearance__caption", "Agent commands");
    commandsHeading.id = "dashboard-agent-commands-title";
    commandsWrap.setAttribute("aria-labelledby", commandsHeading.id);
    const commandsNote = element(
      "p",
      "dashboard-appearance__note",
      "Shared by all your devices. Launch is one word: a program, a path or a shell alias that holds the options. Fork may have options and is placed in Composer for you to check; when empty, it uses the launch command. Cursor, Grok Build and OpenCode are offered once you set their command.",
    );
    const commandsGrid = element("div", "dashboard-agent-commands__grid");
    const columnHeads = element("div", "dashboard-agent-commands__heads");
    columnHeads.setAttribute("aria-hidden", "true");
    columnHeads.append(element("span", undefined, "Launch"), element("span", undefined, "Fork"));
    commandsGrid.append(columnHeads);
    const commandStatus = element("span", "dashboard-agents-settings__status");
    commandStatus.setAttribute("role", "status");
    commandStatus.setAttribute("aria-live", "polite");
    let commandSaves = 0;
    const saveCommand = async (label: string, edit: Parameters<typeof saveAgentCommand>[1]): Promise<void> => {
      const serial = ++commandSaves;
      assignText(commandStatus, "Saving…");
      const result = await saveAgentCommand(this.preferences, edit);
      if (this.destroyed || serial !== commandSaves || result === "superseded") return;
      assignText(commandStatus, result === "shared"
        ? (edit.value ? `Saved ${label}.` : `Reset ${label} to the default.`)
        : result === "device"
          ? "Used on this device only: the server could not save it."
          : "Commands changed on another device. Check them and try again.");
    };
    const commandInputs: Array<Readonly<{ input: HTMLInputElement; saved: () => string; placeholder: () => string }>> = [];
    const commandInput = (
      label: string,
      check: (value: string) => LaunchCommandValidation,
      commit: (value: string) => void,
      saved: () => string,
      placeholder: () => string,
    ): HTMLInputElement => {
      const input = element("input", "dashboard-agent-commands__input");
      input.type = "text";
      input.maxLength = LAUNCH_COMMAND_MAX_LEN;
      input.autocomplete = "off";
      input.autocapitalize = "off";
      input.spellcheck = false;
      input.setAttribute("aria-label", label);
      input.addEventListener("change", () => {
        const checked = check(input.value);
        if (!checked.ok) {
          commandSaves += 1;
          assignText(commandStatus, checked.reason);
          input.setAttribute("aria-invalid", "true");
          return;
        }
        input.removeAttribute("aria-invalid");
        commit(checked.value);
      });
      commandInputs.push({ input, saved, placeholder });
      return input;
    };
    for (const provider of EPHEMERAL_LAUNCH_PROVIDERS) {
      const { label } = agentProviderDescriptor(provider);
      const row = element("div", "dashboard-agent-commands__row");
      const launchLabel = `${label} launch command`;
      const launch = commandInput(
        launchLabel,
        validateLaunchCommandWord,
        (value) => void saveCommand(launchLabel, { group: "launch", provider, value }),
        () => this.agentPrefs.launchCommand[provider] ?? "",
        () => DEFAULT_LAUNCH_COMMAND_BY_PROVIDER[provider],
      );
      launch.dataset.launchProvider = provider;
      row.append(element("span", "dashboard-agent-commands__name", label), launch);
      if (isForkSupportedProvider(provider)) {
        const forkLabel = `${label} fork command`;
        const fork = commandInput(
          forkLabel,
          (value) => validateForkCommandPrefix(value, provider),
          (value) => void saveCommand(forkLabel, { group: "fork", provider, value }),
          () => this.agentPrefs.forkCommandPrefix[provider] ?? "",
          () => effectiveAgentLaunchCommand(this.agentPrefs, provider),
        );
        fork.dataset.forkProvider = provider;
        row.append(fork);
      }
      commandsGrid.append(row);
    }
    commandsWrap.append(commandsHeading, commandsNote, commandsGrid, commandStatus);
    this.revealAgentCommands = () => {
      card.open = true;
      const first = commandInputs[0]?.input;
      // On a touch screen the keyboard would cover the panel.
      const coarse = window.matchMedia?.("(pointer: coarse)").matches === true;
      (first && !first.disabled && !coarse ? first : commandsWrap).focus({ preventScroll: true });
      commandsWrap.scrollIntoView({ block: "start" });
    };

    const sync = (): void => {
      const prefs = this.agentPrefs;
      enabledToggle.input.checked = prefs.enabled;
      defaultAgentsToggle.input.checked = prefs.defaultDashboardToAgents;
      defaultAgentsToggle.input.disabled = !prefs.enabled;
      subagentsToggle.input.checked = prefs.showSubagents;
      subagentsToggle.input.disabled = !prefs.enabled;
      compactCodexToggle.input.checked = prefs.compactCodexCalls;
      notifToggle.input.checked = prefs.browserNotifications;
      notifToggle.input.disabled = !prefs.enabled;
      for (const { input, saved, placeholder } of commandInputs) {
        input.disabled = !prefs.enabled;
        input.placeholder = placeholder();
        // Text that the operator is typing stays; text they have not touched
        // follows a change from another device even while it has focus.
        if (document.activeElement === input && input.value !== input.dataset.saved) continue;
        input.dataset.saved = saved();
        input.value = input.dataset.saved;
        input.removeAttribute("aria-invalid");
      }

      const observed = new Set<string>();
      for (const realm of this.inventory?.realms ?? []) {
        for (const srv of realm.servers) {
          for (const sess of srv.sessions) {
            if (sess.agent?.kind) observed.add(sess.agent.kind);
          }
        }
      }
      for (const rec of this.agentRegistryRecords.values()) {
        if (rec.provider.kind) observed.add(rec.provider.kind);
      }
      const kinds = knownAgentProviderKinds(observed);
      const enabledCount = kinds.filter((kind) => isAgentProviderEnabled(kind, prefs)).length;
      assignText(summaryMeta, !prefs.enabled ? "Off" : `On · ${enabledCount}/${kinds.length}`);

      const focusedProvider = document.activeElement instanceof HTMLElement && providersList.contains(document.activeElement)
        ? document.activeElement.dataset.provider
        : undefined;
      const chips: HTMLElement[] = [];
      for (const kind of kinds) {
        const desc = agentProviderDescriptor(kind);
        const active = isAgentProviderEnabled(kind, prefs);
        const btn = element("button", "dashboard-agent-provider-chip");
        btn.type = "button";
        btn.disabled = !prefs.enabled;
        btn.setAttribute("aria-pressed", String(active));
        btn.dataset.provider = kind;
        btn.title = `${active ? "Disable" : "Enable"} ${desc.label} agent metadata`;
        const mono = element("span", "agent-monogram", desc.monogram);
        mono.setAttribute("aria-hidden", "true");
        btn.append(mono, element("span", undefined, desc.label));
        btn.addEventListener("click", () => {
          writeAgentPreferences(setAgentProviderEnabled(this.agentPrefs, kind, !active));
        });
        chips.push(btn);
      }
      providersList.replaceChildren(...chips);
      if (focusedProvider) {
        providersList.querySelector<HTMLButtonElement>(`button[data-provider="${focusedProvider}"]`)?.focus({ preventScroll: true });
      }
    };
    this.syncAgentSettings = sync;
    sync();

    body.append(note, togglesGrid, notifStatus, providersWrap, commandsWrap);
    card.append(summary, body);
    return card;
  }

  private ensureWorkspaceSessionIndex(): void {
    if (this.cachedWorkspaceIndexSource === this.workspaceRecords) return;
    this.cachedWorkspaceIndexSource = this.workspaceRecords;
    const namesMap = new Map<string, string[]>();
    const idsMap = new Map<string, Set<string>>();
    for (const rec of this.workspaceRecords) {
      for (const entry of leafEntries(rec.tree)) {
        const k = sessionKey(entry.leaf.session);
        let names = namesMap.get(k);
        if (!names) { names = []; namesMap.set(k, names); }
        if (!names.includes(rec.name)) names.push(rec.name);
        let ids = idsMap.get(k);
        if (!ids) { ids = new Set(); idsMap.set(k, ids); }
        ids.add(rec.workspaceId);
      }
    }
    this.cachedWorkspacesBySession = namesMap;
    this.cachedWorkspaceIdsBySession = idsMap;
  }

  private workspaceNamesForSession(session: Pick<DashboardSession, "realm" | "server" | "name">): readonly string[] {
    this.ensureWorkspaceSessionIndex();
    return this.cachedWorkspacesBySession.get(sessionKey({ realm: session.realm, server: session.server, name: session.name })) ?? [];
  }

  private workspaceNamesForTerminal(terminal: AgentTerminal): readonly string[] {
    if (!isEphemeralAgent(terminal)) return this.workspaceNamesForSession(terminal);
    const home = this.quickShellHome(terminal);
    return home ? [home.name] : [];
  }

  /** The saved workspace that a quick shell belongs to. */
  private quickShellHome(agent: EphemeralAgent | undefined): WorkspaceRecord | undefined {
    const id = workspaceIdOfScope(agent?.workspaceScope);
    return id ? this.workspaceRecords.find((record) => record.workspaceId === id) : undefined;
  }

  private sessionInWorkspace(session: Pick<DashboardSession, "realm" | "server" | "name" | "draftScope">, workspaceId: string): boolean {
    if (!workspaceId) return true;
    const activeId = this.host.kind === "overlay" ? this.host.activeWorkspaceId() : undefined;
    const inActive = this.host.kind === "overlay" && this.host.activeSessionScopes().has(session.draftScope);
    if (workspaceId === UNASSIGNED_AGENT_GROUP_KEY) {
      if (inActive) return false;
      this.ensureWorkspaceSessionIndex();
      return (this.cachedWorkspaceIdsBySession.get(sessionKey({ realm: session.realm, server: session.server, name: session.name }))?.size ?? 0) === 0;
    }
    if (activeId && workspaceId === activeId && inActive) return true;
    this.ensureWorkspaceSessionIndex();
    return this.cachedWorkspaceIdsBySession.get(sessionKey({ realm: session.realm, server: session.server, name: session.name }))?.has(workspaceId) ?? false;
  }

  private syncAgentWorkspaceFilterOptions(): void {
    const records = this.workspaceRecords;
    const prev = this.agentWorkspaceFilterId;
    const activeId = this.host.kind === "overlay" ? this.host.activeWorkspaceId() : undefined;
    const activeName = this.host.kind === "overlay" ? (this.host.activeWorkspaceName() ?? "Current workspace") : undefined;
    const entries: Array<Readonly<{ value: string; label: string }>> = [{ value: "", label: "All workspaces" }];
    if (activeId) {
      entries.push({ value: activeId, label: `This workspace (${activeName})` });
    }
    for (const rec of records) {
      if (activeId && rec.workspaceId === activeId) continue;
      entries.push({ value: rec.workspaceId, label: rec.name });
    }
    if (activeId || records.length > 0) {
      entries.push({ value: UNASSIGNED_AGENT_GROUP_KEY, label: UNASSIGNED_AGENT_GROUP_LABEL });
    }
    const sig = JSON.stringify(entries);
    if (sig !== this.lastAgentWorkspaceFilterSignature) {
      this.lastAgentWorkspaceFilterSignature = sig;
      const options = entries.map((entry) => {
        const opt = element("option", undefined, entry.label);
        opt.value = entry.value;
        return opt;
      });
      this.agentWorkspaceFilterSelect.replaceChildren(...options);
    }
    if (prev && entries.some((entry) => entry.value === prev)) {
      if (this.agentWorkspaceFilterSelect.value !== prev) this.agentWorkspaceFilterSelect.value = prev;
    } else {
      this.agentWorkspaceFilterId = "";
      if (this.agentWorkspaceFilterSelect.value !== "") this.agentWorkspaceFilterSelect.value = "";
    }
    this.agentWorkspaceFilterSelect.hidden = entries.length <= 1;
  }
  private createPager(subject: string, onStep: (delta: -1 | 1) => void, compact = false): PagerView {
    const nav = element("nav", compact ? "dashboard-pager dashboard-pager--compact" : "dashboard-pager");
    nav.setAttribute("aria-label", `Pagination for ${subject}`);
    nav.hidden = true;
    const prev = element("button", "dashboard-pager__btn", compact ? "‹" : "← Prev");
    prev.type = "button";
    prev.setAttribute("aria-label", `Previous page of ${subject}`);
    prev.addEventListener("click", () => onStep(-1));
    const status = element("span", "dashboard-pager__status");
    const next = element("button", "dashboard-pager__btn", compact ? "›" : "Next →");
    next.type = "button";
    next.setAttribute("aria-label", `Next page of ${subject}`);
    next.addEventListener("click", () => onStep(1));
    nav.append(prev, status, next);
    return { el: nav, prev, next, status };
  }

  private syncSortToggle(): void {
    const byOutput = this.sortMode === "output";
    this.sortToggle.dataset.sort = this.sortMode;
    this.sortToggle.replaceChildren(
      sortIcon("dashboard-action-icon"),
      element("span", undefined, byOutput ? "Output" : "Name"),
    );
    this.sortToggle.title = byOutput ? "Latest output first — click to sort by name" : "Sorted by name — click to sort by latest output";
    this.sortToggle.setAttribute("aria-label", byOutput ? "Sort order: latest output first. Switch to name order" : "Sort order: name. Switch to latest output first");
  }

  private sessionsCard(scrollback: HTMLElement): HTMLElement {
    const card = element("section", "dashboard-settings-panel dashboard-sessions-settings");
    const body = element("div", "dashboard-sessions-settings-grid");
    const qsWrap = element("label", "dashboard-sessions-setting dashboard-sessions-setting--wide");
    const qsSelect = element("select");
    qsSelect.setAttribute("aria-label", "Quick Shell initial size");
    for (const size of QUICK_SHELL_BIRTH_SIZES) {
      const opt = element("option", undefined, QUICK_SHELL_BIRTH_SIZE_LABELS[size]);
      opt.value = size;
      qsSelect.append(opt);
    }
    qsWrap.append(element("span", undefined, "Quick Shell size"), qsSelect);
    const qsCustomRow = element("div", "dashboard-sessions-setting__custom");
    const qsColsField = element("label", "dashboard-sessions-setting__custom-field");
    const qsColsInput = element("input");
    qsColsInput.type = "number";
    qsColsInput.inputMode = "numeric";
    qsColsInput.min = String(QUICK_SHELL_MIN_COLS);
    qsColsInput.max = String(QUICK_SHELL_MAX_COLS);
    qsColsInput.setAttribute("aria-label", "Quick Shell custom columns");
    qsColsField.append(
      element("span", undefined, `Quick Shell width (${QUICK_SHELL_MIN_COLS}\u2013${QUICK_SHELL_MAX_COLS} cols)`),
      qsColsInput,
    );
    const qsColsSave = element("button", "dashboard-settings-action dashboard-sessions-setting__save", "Save width");
    qsColsSave.type = "button";
    qsCustomRow.append(qsColsField, qsColsSave);

    const qsStatus = element("span", "dashboard-sessions-settings-status");
    qsStatus.setAttribute("role", "status");
    qsStatus.setAttribute("aria-live", "polite");
    let qsStatusTimer: ReturnType<typeof setTimeout> | undefined;
    const sayQs = (text: string, transient = true): void => {
      if (qsStatusTimer !== undefined) { clearTimeout(qsStatusTimer); qsStatusTimer = undefined; }
      assignText(qsStatus, text);
      if (transient && text !== "") qsStatusTimer = setTimeout(() => { assignText(qsStatus, ""); qsStatusTimer = undefined; }, 2_500);
    };
    const syncQuickShell = (): void => {
      const prefs = readQuickShellPrefs(window);
      qsSelect.value = prefs.birthSize;
      qsColsInput.value = String(prefs.customColumns ?? QUICK_SHELL_DEFAULT_COLS);
      qsColsInput.removeAttribute("aria-invalid");
      qsCustomRow.hidden = prefs.birthSize !== "custom";
    };
    syncQuickShell();
    this.syncQuickShellSettings = syncQuickShell;

    const commitCustomCols = (): void => {
      const raw = qsColsInput.value.trim();
      const num = qsColsInput.valueAsNumber;
      const valid = /^\d+$/.test(raw)
        && qsColsInput.validity.valid
        && Number.isInteger(num)
        && num >= QUICK_SHELL_MIN_COLS
        && num <= QUICK_SHELL_MAX_COLS;
      if (!valid) {
        qsColsInput.setAttribute("aria-invalid", "true");
        sayQs(`Enter a whole number between ${QUICK_SHELL_MIN_COLS} and ${QUICK_SHELL_MAX_COLS} columns.`, false);
        return;
      }
      qsColsInput.removeAttribute("aria-invalid");
      const cols = clampQuickShellCols(num);
      qsColsInput.value = String(cols);
      const current = readQuickShellPrefs(window);
      writeQuickShellPrefs(Object.freeze({ ...current, birthSize: "custom" as const, customColumns: cols }), window);
      sayQs(`Saved ${cols} cols \u00d7 auto rows for new Quick Shells on this device.`);
    };

    qsSelect.addEventListener("change", () => {
      const chosen = qsSelect.value;
      if (!isQuickShellBirthSize(chosen)) return;
      const current = readQuickShellPrefs(window);
      if (chosen === "custom") {
        const cols = clampQuickShellCols(current.customColumns ?? QUICK_SHELL_DEFAULT_COLS);
        writeQuickShellPrefs(Object.freeze({ ...current, birthSize: "custom" as const, customColumns: cols }), window);
        syncQuickShell();
        qsColsInput.focus();
        sayQs(`Saved ${cols} cols \u00d7 auto rows for new Quick Shells on this device.`);
        return;
      }
      writeQuickShellPrefs(Object.freeze({ ...current, birthSize: chosen }), window);
      syncQuickShell();
      sayQs("Saved for new Quick Shells on this device.");
    });
    qsColsSave.addEventListener("click", commitCustomCols);
    qsColsInput.addEventListener("change", commitCustomCols);
    qsColsInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        commitCustomCols();
      }
    });
    const resetBtn = element("button", "dashboard-settings-action", "Reset Quick Shell layout");
    resetBtn.type = "button";
    resetBtn.addEventListener("click", () => {
      resetQuickShellLayout(window);
      syncQuickShell();
      sayQs("Quick Shell dock and drawer size reset (initial width kept).");
    });
    const actionsRow = element("div", "dashboard-sessions-setting__actions");
    actionsRow.append(resetBtn, qsStatus);
    body.append(scrollback, qsWrap, qsCustomRow, actionsRow);
    this.cleanup.push(() => { if (qsStatusTimer !== undefined) clearTimeout(qsStatusTimer); });
    const cardHead = element("div", "dashboard-settings-heading");
    cardHead.append(element("h2", undefined, "Sessions"), element("span", "dashboard-settings-scope", "This device"));
    card.append(cardHead, body); return card;
  }

  private startupSizingCard(): HTMLElement {
    const PRESETS: readonly Readonly<{ key: string; label: string; cols: number; rows: number }>[] = Object.freeze([
      { key: "80x24", label: "80 \u00d7 24", cols: 80, rows: 24 },
      { key: "120x36", label: "120 \u00d7 36", cols: 120, rows: 36 },
      { key: "160x48", label: "160 \u00d7 48", cols: 160, rows: 48 },
      { key: "200x56", label: "200 \u00d7 56", cols: 200, rows: 56 },
    ]);
    const presetKeyFor = (pref: NewSessionSizePreference): string => {
      if (pref.mode === "server") return "server";
      if (pref.mode === "fit-window") return "fit-window";
      const match = PRESETS.find((p) => p.cols === pref.columns && p.rows === pref.rows);
      return match ? match.key : "custom";
    };
    const describeSize = (pref: NewSessionSizePreference): string => {
      if (pref.mode === "server") return "Server default";
      if (pref.mode === "fit-window") return "Fit this window";
      return `${pref.columns}\u00d7${pref.rows}`;
    };

    const card = element("details", "dashboard-settings-panel dashboard-startup-settings");
    const summary = element("summary", "dashboard-appearance__summary");
    const summaryMeta = element("span", "dashboard-appearance__summary-meta");
    summary.append(element("span", undefined, "New sessions & startup"), summaryMeta);
    const body = element("div", "dashboard-settings-body");
    const grid = element("div", "dashboard-appearance__grid");
    const status = element("p", "dashboard-appearance__status");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");

    const sizeField = element("label", "dashboard-appearance__field");
    const sizeSelect = element("select");
    sizeSelect.setAttribute("aria-label", "New session default size");
    const optServer = element("option", undefined, "Server default"); optServer.value = "server";
    const optFit = element("option", undefined, "Fit this window"); optFit.value = "fit-window";
    sizeSelect.append(optServer, optFit);
    for (const preset of PRESETS) {
      const opt = element("option", undefined, preset.label); opt.value = preset.key; sizeSelect.append(opt);
    }
    const optCustom = element("option", undefined, "Custom\u2026"); optCustom.value = "custom";
    sizeSelect.append(optCustom);
    sizeField.append(element("span", "dashboard-appearance__caption", "New session size"), sizeSelect);

    const startField = element("label", "dashboard-appearance__field");
    const startSelect = element("select");
    startSelect.setAttribute("aria-label", "Start in");
    startField.append(element("span", "dashboard-appearance__caption", "Start in"), startSelect);

    const customSlot = element("div", "dashboard-startup-custom-slot");
    const customRow = element("div", "dashboard-startup-custom");
    const colsField = element("label", "dashboard-startup-custom__field");
    const colsInput = element("input");
    colsInput.type = "number"; colsInput.inputMode = "numeric";
    colsInput.min = String(SESSION_CREATE_MIN_COLS); colsInput.max = String(SESSION_CREATE_MAX_COLS);
    colsInput.setAttribute("aria-label", "Custom columns");
    colsField.append(element("span", undefined, `Columns (${SESSION_CREATE_MIN_COLS}\u2013${SESSION_CREATE_MAX_COLS})`), colsInput);
    const rowsField = element("label", "dashboard-startup-custom__field");
    const rowsInput = element("input");
    rowsInput.type = "number"; rowsInput.inputMode = "numeric";
    rowsInput.min = String(SESSION_CREATE_MIN_ROWS); rowsInput.max = String(SESSION_CREATE_MAX_ROWS);
    rowsInput.setAttribute("aria-label", "Custom rows");
    rowsField.append(element("span", undefined, `Rows (${SESSION_CREATE_MIN_ROWS}\u2013${SESSION_CREATE_MAX_ROWS})`), rowsInput);
    const customSave = element("button", "dashboard-settings-action", "Save size");
    customSave.type = "button";
    customRow.append(colsField, rowsField, customSave);
    const setCustomVisible = (visible: boolean): void => {
      if (visible) {
        if (!customRow.isConnected) customSlot.replaceChildren(customRow);
      } else {
        customSlot.replaceChildren();
      }
      customSlot.hidden = !visible;
    };
    setCustomVisible(false);

    grid.append(sizeField, startField);
    const note = element("p", "dashboard-appearance__note", "New session size applies only when creating sessions and never resizes existing tmux windows. \"Start in\" applies on desktop when launching the installed app; opening the Dashboard directly always stays here.");
    body.append(grid, customSlot, note, status);
    card.append(summary, body);

    const service = this.preferences;
    let clearStatus: ReturnType<typeof setTimeout> | undefined;
    const say = (text: string, transient: boolean): void => {
      if (clearStatus !== undefined) { clearTimeout(clearStatus); clearStatus = undefined; }
      assignText(status, text);
      if (transient && text !== "") clearStatus = setTimeout(() => { assignText(status, ""); clearStatus = undefined; }, 2_500);
    };
    let saveSerial = 0;
    let inFlight = 0;

    const rebuildStartOptions = (selectedId: string | null): void => {
      const fragment = document.createDocumentFragment();
      const dashOpt = element("option", undefined, "Dashboard (default)");
      dashOpt.value = "";
      fragment.append(dashOpt);
      let foundSelected = selectedId === null;
      for (const ws of this.workspaceRecords) {
        const opt = element("option", undefined, `Workspace: ${ws.name}`);
        opt.value = ws.workspaceId;
        if (ws.workspaceId === selectedId) foundSelected = true;
        fragment.append(opt);
      }
      if (selectedId && !foundSelected) {
        const fallback = element("option", undefined, "Saved workspace (unavailable)");
        fallback.value = selectedId;
        fragment.append(fallback);
      }
      startSelect.replaceChildren(fragment);
      startSelect.value = selectedId ?? "";
    };

    const render = (snapshot: OperatorPreferenceSnapshot): void => {
      const editable = snapshot.status === "ready" || snapshot.status === "hint";
      sizeSelect.disabled = startSelect.disabled = colsInput.disabled = rowsInput.disabled = customSave.disabled = !editable;
      const est = estimateFitWindowSessionSize(snapshot.preferences.fontSize, snapshot.preferences.terminalFont);
      optFit.textContent = `Fit this window (est. ${est.columns} \u00d7 ${est.rows})`;
      if (inFlight === 0) {
        const key = presetKeyFor(snapshot.preferences.newSessionSize);
        sizeSelect.value = key;
        setCustomVisible(key === "custom");
        if (snapshot.preferences.newSessionSize.mode === "fixed") {
          colsInput.value = String(snapshot.preferences.newSessionSize.columns);
          rowsInput.value = String(snapshot.preferences.newSessionSize.rows);
        } else if (colsInput.value === "" && rowsInput.value === "") {
          colsInput.value = "120";
          rowsInput.value = "36";
        }
        rebuildStartOptions(snapshot.preferences.startWorkspaceId);
      }
      const startRecord = snapshot.preferences.startWorkspaceId
        ? this.workspaceRecords.find((w) => w.workspaceId === snapshot.preferences.startWorkspaceId)
        : undefined;
      const startLabel = snapshot.preferences.startWorkspaceId
        ? (startRecord ? startRecord.name : "Workspace")
        : "Dashboard";
      assignText(summaryMeta, `${describeSize(snapshot.preferences.newSessionSize)} \u00b7 ${startLabel}`);
    };

    this.syncStartupWorkspaceOptions = () => {
      render(service.snapshot());
    };

    const save = async (patch: OperatorPreferencePatch): Promise<void> => {
      const serial = ++saveSerial;
      inFlight += 1;
      say("Saving\u2026", false);
      let outcome: OperatorPreferenceOutcome;
      try {
        outcome = await service.update(patch);
      } catch {
        const st = service.snapshot().status;
        outcome = st === "conflict" ? "conflict" : st === "ready" ? "saved" : "unavailable";
      } finally {
        inFlight -= 1;
      }
      if (serial !== saveSerial) return;
      render(service.snapshot());
      if (outcome === "saved") say("Saved across devices.", true);
      else if (outcome === "conflict") say("Another tab saved first; showing the newer values.", true);
      else if (outcome === "refused") say("Invalid setting value.", false);
      else say("Could not save: preferences are unavailable.", false);
    };

    sizeSelect.addEventListener("change", () => {
      const val = sizeSelect.value;
      if (val === "server") {
        setCustomVisible(false);
        void save({ newSessionSize: Object.freeze({ mode: "server" as const }) });
        return;
      }
      if (val === "fit-window") {
        setCustomVisible(false);
        void save({ newSessionSize: Object.freeze({ mode: "fit-window" as const }) });
        return;
      }
      if (val === "custom") {
        setCustomVisible(true);
        if (!colsInput.value) colsInput.value = "120";
        if (!rowsInput.value) rowsInput.value = "36";
        colsInput.focus();
        return;
      }
      const preset = PRESETS.find((p) => p.key === val);
      if (preset) {
        setCustomVisible(false);
        void save({ newSessionSize: Object.freeze({ mode: "fixed" as const, columns: preset.cols, rows: preset.rows }) });
      }
    });

    customSave.addEventListener("click", () => {
      const cols = Number.parseInt(colsInput.value.trim(), 10);
      const rows = Number.parseInt(rowsInput.value.trim(), 10);
      if (!validSessionCreateSize(cols, rows)) {
        say(`Enter ${SESSION_CREATE_MIN_COLS}\u2013${SESSION_CREATE_MAX_COLS} columns and ${SESSION_CREATE_MIN_ROWS}\u2013${SESSION_CREATE_MAX_ROWS} rows (max 36,000 cells).`, false);
        return;
      }
      void save({ newSessionSize: Object.freeze({ mode: "fixed" as const, columns: cols, rows }) });
    });

    startSelect.addEventListener("change", () => {
      const val = startSelect.value;
      void save({ startWorkspaceId: val === "" ? null : val });
    });

    const subscription = service.subscribe(render);
    this.cleanup.push(() => {
      subscription.dispose();
      if (clearStatus !== undefined) clearTimeout(clearStatus);
    });
    return card;
  }

  private appearanceCard(): HTMLElement {
    // the one settings surface for every terminal — theme, terminal
    // font and composer text moved here from the terminal's View popover.
    const card = element("details", "dashboard-settings-panel dashboard-appearance");
    card.open = true;
    const summary = element("summary", "dashboard-appearance__summary");
    const summaryMeta = element("span", "dashboard-appearance__summary-meta");
    summary.append(element("span", undefined, "Appearance"), summaryMeta);
    const body = element("div", "dashboard-settings-body");
    const grid = element("div", "dashboard-appearance__grid");
    const status = element("p", "dashboard-appearance__status");
    status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
    const note = element("p", "dashboard-appearance__note", "Default for every open terminal. Terminals you zoom keep their own size.");
    const field = (caption: string, select: HTMLSelectElement, label: string): HTMLLabelElement => {
      const wrap = element("label", "dashboard-appearance__field");
      select.setAttribute("aria-label", label);
      wrap.append(element("span", "dashboard-appearance__caption", caption), select);
      return wrap;
    };
    const option = (select: HTMLSelectElement, value: string, text: string): void => {
      const node = element("option", undefined, text); node.value = value; select.append(node);
    };
    const theme = element("select"); for (const id of UNIFIED_THEME_IDS) option(theme, id, unifiedTheme(id).label);
    const fontFamily = element("select"); for (const id of TERMINAL_FONTS) option(fontFamily, id, TERMINAL_FONT_LABELS[id]);
    const font = element("select"); option(font, "auto", "Fit both (auto)"); for (const size of APPEARANCE_FONT_SIZES) option(font, String(size), `${size} px`);
    // no phone floor — the viewport meta suppresses the iOS focus
    // zoom, so every size 9–24 is the composer's real size on every device.
    const composer = element("select"); for (const size of APPEARANCE_FONT_SIZES) option(composer, String(size), `${size} px`);
    // Live typography and palette sample so operators can compare Charcoal,
    // Midnight, and other themes + font faces directly before switching panes.
    const sample = element("div", "dashboard-appearance__sample");
    sample.setAttribute("aria-hidden", "true");
    const sampleLine1 = element("div", "dashboard-appearance__sample-line");
    const samplePrompt = element("span", "dashboard-appearance__sample-prompt", "dev@host");
    const samplePath = element("span", "dashboard-appearance__sample-blue", " ~/project");
    const sampleBranch = element("span", "dashboard-appearance__sample-green", " (main)");
    const sampleCmd = element("span", undefined, " $ git status -sb");
    sampleLine1.append(samplePrompt, samplePath, sampleBranch, sampleCmd);
    const sampleLine2 = element("div", "dashboard-appearance__sample-line");
    const sampleStatus = element("span", "dashboard-appearance__sample-yellow", " M ");
    const sampleFile = element("span", undefined, "src/server.go ");
    const sampleDim = element("span", "dashboard-appearance__sample-dim", "# 0123456789 Il1 O0 ->");
    sampleLine2.append(sampleStatus, sampleFile, sampleDim);
    sample.append(sampleLine1, sampleLine2);
    // Three placements are easier to recognise than to read, so each option
    // draws the placement it names. The native radio covers its whole option:
    // the option is the touch target and keeps the platform's keyboard and
    // screen-reader behaviour.
    const position = element("fieldset", "dashboard-appearance__position");
    const positionHint = element("p", "dashboard-position__hint", "Used when a terminal is smaller than its window.");
    positionHint.id = "dashboard-position-hint";
    position.setAttribute("aria-describedby", positionHint.id);
    const positionChoices = element("div", "dashboard-position");
    const positions = TERMINAL_POSITIONS.map((value) => {
      const choice = element("label", "dashboard-position__choice");
      const input = element("input"); input.type = "radio"; input.name = "terminal-position"; input.value = value;
      const preview = element("span", "dashboard-position__preview"); preview.dataset.position = value; preview.setAttribute("aria-hidden", "true");
      preview.append(element("span", "dashboard-position__grid"));
      choice.append(input, preview, element("span", "dashboard-position__label", TERMINAL_POSITION_LABELS[value]));
      positionChoices.append(choice);
      return input;
    });
    position.append(element("legend", "dashboard-appearance__caption", "Terminal position"), positionChoices, positionHint);
    grid.append(
      field("Theme", theme, "Terminal theme"),
      field("Terminal font", fontFamily, "Terminal font family"),
      field("Text size", font, "Terminal font size"),
      field("Composer text", composer, "Composer text size"),
      position,
    );
    body.append(grid, sample, note, status); card.append(summary, body);
    const service = this.preferences;
    let clearStatus: ReturnType<typeof setTimeout> | undefined;
    const say = (text: string, transient: boolean): void => {
      if (clearStatus !== undefined) { clearTimeout(clearStatus); clearStatus = undefined; }
      assignText(status, text);
      if (transient && text !== "") clearStatus = setTimeout(() => { assignText(status, ""); clearStatus = undefined; }, 2_000);
    };
    // While the operator's own saves are in flight the selects show what was
    // chosen, not each intermediate publication (writes are serialised, so a
    // quick second pick would otherwise flick back to the first for a moment);
    // once the newest save settles, the record is the sole authority again.
    let saveSerial = 0;
    let inFlight = 0;
    const render = (snapshot: OperatorPreferenceSnapshot): void => {
      const editable = snapshot.status === "ready" || snapshot.status === "hint";
      theme.disabled = fontFamily.disabled = font.disabled = composer.disabled = position.disabled = !editable;
      if (inFlight === 0) {
        theme.value = snapshot.preferences.theme;
        fontFamily.value = snapshot.preferences.terminalFont;
        font.value = snapshot.preferences.fontSize === null ? "auto" : String(snapshot.preferences.fontSize);
        composer.value = String(snapshot.preferences.composerFontSize);
        for (const input of positions) input.checked = input.value === snapshot.preferences.terminalPosition;
      }
      if (snapshot.status === "loading") say("Loading…", false);
      else if (inFlight === 0 && (snapshot.status === "unavailable" || snapshot.status === "conflict")) say(snapshot.message, false);
      else if (snapshot.status === "ready" && inFlight === 0 && status.textContent === "Loading…") say("", false);
      const palette = unifiedTheme(snapshot.preferences.theme);
      const fontDesc = snapshot.preferences.fontSize === null ? "Auto" : `${snapshot.preferences.fontSize} px`;
      assignText(summaryMeta, `${palette.label} · ${fontDesc}`);
      sample.style.fontFamily = terminalFontStack(snapshot.preferences.terminalFont);
      sample.style.fontSize = `${snapshot.preferences.fontSize ?? 13}px`;
      sample.style.background = palette.background;
      sample.style.color = palette.foreground;
      samplePrompt.style.color = palette.xterm.brightWhite ?? palette.foreground;
      samplePath.style.color = palette.xterm.blue ?? palette.accent;
      sampleBranch.style.color = palette.xterm.green ?? palette.foreground;
      sampleStatus.style.color = palette.xterm.yellow ?? palette.foreground;
      sampleDim.style.color = palette.xterm.brightBlack ?? palette.foreground;
      this.root.style.setProperty("--dashboard-bg", palette.pageBackground);
      this.root.style.setProperty("--dashboard-card", palette.background);
      this.root.style.setProperty("--dashboard-chrome", palette.chromeBackground);
      this.root.style.setProperty("--dashboard-fg", palette.foreground);
      this.root.style.setProperty("--dashboard-accent", palette.accent);
      this.root.style.setProperty("--dashboard-terminal-font", terminalFontStack(snapshot.preferences.terminalFont));
      this.root.style.colorScheme = snapshot.preferences.theme === "rose-pine-dawn" ? "light" : "dark";
      if (this.host.kind !== "overlay") {
        document.body.style.background = palette.pageBackground;
        document.body.dataset.perseaTheme = snapshot.preferences.theme;
      }
    };
    const subscription = service.subscribe(render);
    this.cleanup.push(() => { subscription.dispose(); if (clearStatus !== undefined) clearTimeout(clearStatus); });
    // The status line belongs to the newest save: an older operation that
    // settles later must not overwrite it. The service publishes its record
    // synchronously and only then resolves, so a rejection here is a subscriber
    // fault on a write that is already settled — the snapshot is the authority
    // for what to say, and the rejection must not leak out of the void call.
    const save = async (patch: OperatorPreferencePatch): Promise<void> => {
      const serial = ++saveSerial;
      inFlight += 1;
      say("Saving…", false);
      let outcome: OperatorPreferenceOutcome;
      try {
        outcome = await service.update(patch);
      } catch {
        const status = service.snapshot().status;
        outcome = status === "conflict" ? "conflict" : status === "ready" ? "saved" : "unavailable";
      } finally {
        inFlight -= 1;
      }
      if (serial !== saveSerial) return;
      render(service.snapshot());
      if (outcome === "saved") say("Saved — open terminals follow.", true);
      else if (outcome === "conflict") say("Another tab saved first; showing the newer values.", true);
      else say("Could not save: preferences are unavailable.", false);
    };
    theme.addEventListener("change", () => { const id = theme.value; if (isUnifiedThemeID(id)) void save({ theme: id }); });
    fontFamily.addEventListener("change", () => { const id = fontFamily.value; if (isTerminalFontChoice(id)) void save({ terminalFont: id }); });
    font.addEventListener("change", () => void save({ fontSize: font.value === "auto" ? null : Number(font.value) }));
    composer.addEventListener("change", () => void save({ composerFontSize: Number(composer.value) }));
    position.addEventListener("change", (event) => {
      const value = (event.target as HTMLInputElement).value;
      if (isTerminalPosition(value)) void save({ terminalPosition: value });
    });
    // The dashboard never re-reads preferences on focus or visibility
    // (shared-landing-inventory); another tab's save reaches the card through the `storage`
    // signal, which triggers one authoritative server read — a
    // storage event never fires in the document that wrote it.
    if (this.host.kind === "overlay") {
      if (service.snapshot().status === "loading") void service.load();
    } else {
      void service.load().then(() => { if (!this.destroyed) this.cleanup.push(service.watchExternalChanges({ refetchOnForeground: false })); });
    }
    return card;
  }
  // Exactly one preferences read per page, at mount. The default session is an
  // operator preference, not live state: it is never re-fetched on refresh,
  // focus, visibility, or orientation, and a failure simply means no default
  // card.
  private async loadDefaultPreference(): Promise<void> {
    if (this.host.kind !== "overlay" || this.preferences.snapshot().status === "loading") {
      await this.preferences.load();
    }
    if (this.destroyed) return;
    const snapshot = this.preferences.snapshot();
    // An unavailable record offers no default; the list is unaffected.
    this.defaultPreference = snapshot.status === "ready" ? snapshot.preferences.defaultSession ?? undefined : undefined;
    this.renderLanding();
    this.maybeRedirectStartWorkspace();
  }
  destroy(): void {
    this.destroyed = true; this.suspended = true; this.requestSerial += 1; this.workspaceSerial += 1; this.agentRegistrySerial += 1;
    window.removeEventListener("pageshow", this.onPageShow); document.removeEventListener("visibilitychange", this.onVisibility); window.removeEventListener("online", this.onOnline); window.removeEventListener("hashchange", this.handleFragmentTransition);
    this.stopPeriodicRefresh();
    window.clearTimeout(this.refreshRetry);
    if (this.statusTransientTimer !== undefined) { clearTimeout(this.statusTransientTimer); this.statusTransientTimer = undefined; }
    if (this.lineageHighlightTimer !== undefined) { clearTimeout(this.lineageHighlightTimer); this.lineageHighlightTimer = undefined; }
    for (const timer of this.agentRefTimers.values()) clearTimeout(timer);
    this.agentRefTimers.clear();
    if (this.agentEditDialog) { this.agentEditDialog.close(); this.agentEditDialog.remove(); this.agentEditDialog = undefined; }
    this.previewVisibilityControls.clear();
    for (const dispose of this.cleanup.splice(0)) dispose();
    for (const rows of [this.sessionNodes, this.recentNodes]) { for (const row of rows.values()) row.dispose(); rows.clear(); }
    this.clipboard.dispose(); this.favorites.dispose();
  }
  // One retry timer, kept until a refresh starts. A retry that cannot run now
  // (a hidden page, an edit or a save in progress) waits the same delay again
  // instead of being lost; a visible return retries at once when it can.
  private scheduleRefreshRetry(delay: number): void {
    window.clearTimeout(this.refreshRetry);
    if (this.suspended) return;
    this.refreshRetry = window.setTimeout(() => {
      this.refreshRetry = undefined;
      if (this.suspended || this.destroyed) return;
      if (document.visibilityState === "visible" && this.gate.permitsBackgroundRefresh()) void this.refresh("retry");
      else this.scheduleRefreshRetry(delay);
    }, delay);
  }
  async refresh(reason: "initial" | "manual" | "return" | "background" | "mutation" | "retry"): Promise<void> {
    if (this.destroyed || (this.suspended && reason !== "manual")) return;
    const automatic = reason === "background" || reason === "return" || reason === "retry";
    if (automatic && (this.refreshPending || !this.gate.permitsBackgroundRefresh())) return;
    if (reason === "return") { this.readDeviceHints(); preserveFocus(() => this.renderLanding()); }
    const minAutoIntervalMs = !this.agentsPanel.hidden ? 14_000 : 55_000;
    if (automatic && this.refreshFailures === 0 && this.lastUpdated && Date.now() - this.lastUpdated < minAutoIntervalMs) return;
    if (this.host.kind !== "overlay" || reason === "initial" || reason === "manual") {
      void this.favorites.load(reason === "manual").then(() => {
        try { if (!this.destroyed) void this.favorites.migrateDevicePins(window.localStorage); } catch { /* device migration is optional */ }
      });
    }
    window.clearTimeout(this.refreshRetry); this.refreshRetry = undefined;
    const serial = ++this.requestSerial;
    this.refreshPending = true;
    for (const button of [this.refreshButton, this.workspaceRefresh]) { button.disabled = true; button.setAttribute("aria-busy", "true"); }
    if (!this.inventory) this.status.textContent = "Loading sessions…";
    try {
      let inventory: DashboardInventory;
      if (this.host.kind === "overlay") {
        inventory = await this.host.readInventory(
          reason === "manual" || reason === "mutation" || (reason === "background" && !this.agentsPanel.hidden),
        );
      } else {
        inventory = await readInventory(this.fetcher);
      }
      if (serial !== this.requestSerial || this.destroyed) return;
      this.workspaceInventory = inventory; this.lastUpdated = Date.now(); this.refreshError = ""; this.refreshFailures = 0;
      preserveFocus(() => this.render(inventory));
      // The inventory just moved favorites with their sessions (a tmux restart):
      // read them now instead of at the next minute.
      if (inventory.favoritesRevision !== undefined && inventory.favoritesRevision > this.favorites.snapshot().revision) void this.favorites.load(true, inventory.favoritesRevision);
      const shouldLoadWorkspaces = reason === "manual" || reason === "mutation"
        || !this.workspacePanel.hidden
        || this.activeSection === "agents"
        || (reason === "initial" && (this.host.kind === "page" || !this.workspacesLoaded));
      if (shouldLoadWorkspaces) void this.refreshWorkspaces();
      if (this.activeSection === "agents" || (reason === "manual" && this.agentRegistryLoaded)) {
        void this.refreshAgentRegistry(reason === "manual");
      }
      this.status.textContent = "";
    } catch (error) {
      if (serial !== this.requestSerial || this.destroyed) return;
      this.refreshError = error instanceof RequestTimeoutError ? "No reply from the server." : error instanceof Error ? error.message : "Session refresh failed.";
      const age = this.lastUpdated ? ` Showing saved results from ${new Date(this.lastUpdated).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.` : "";
      this.status.textContent = `${this.refreshError}${age} Trying again automatically.`;
      this.refreshFailures += 1;
      // 2, 4, 8, 16, then 30 s, each ±20 %.
      this.scheduleRefreshRetry(Math.min(30_000, 1_000 * 2 ** this.refreshFailures) * (0.8 + Math.random() * 0.4));
    } finally {
      if (serial === this.requestSerial) {
        this.refreshPending = false;
        for (const button of [this.refreshButton, this.workspaceRefresh]) { button.disabled = false; button.removeAttribute("aria-busy"); }
      }
    }
  }

  private async refreshWorkspaces(): Promise<void> {
    const serial = ++this.workspaceSerial;
    this.workspacesLoading = true;
    try {
      const list = await this.workspaceAPI.list();
      if (serial !== this.workspaceSerial || this.destroyed) return;
      this.workspaceRecords = list.items;
      this.workspacesLoaded = true;
      pruneWorkspaceFontContexts(new Set(list.items.map((item) => item.workspaceId)));
      if (this.workspaceStatus.dataset.refreshFailure === "true") { this.workspaceStatus.replaceChildren(); delete this.workspaceStatus.dataset.refreshFailure; }
      preserveFocus(() => this.renderWorkspaces());
      this.syncAgentWorkspaceFilterOptions();
      if (this.inventory) preserveFocus(() => this.render(this.inventory!));
      if (!this.agentsPanel.hidden) preserveFocus(() => this.renderAgentsSection(true));
      this.syncStartupWorkspaceOptions?.();
      this.maybeRedirectStartWorkspace();
      if (this.host.kind === "overlay") this.host.onWorkspacesMutated?.(this.workspaceRecords);
    } catch (error) {
      if (serial !== this.workspaceSerial || this.destroyed) return;
      const notice = workspaceAPIMessage(error);
      const status = element("div", "workspace-panel__failure");
      status.setAttribute("role", "alert");
      status.append(element("strong", undefined, notice.headline), element("span", undefined, notice.detail), element("code", undefined, notice.code));
      const retry = element("button", undefined, "Retry workspaces"); retry.type = "button"; retry.addEventListener("click", () => void this.refreshWorkspaces());
      this.workspaceStatus.replaceChildren(status, retry);
      this.workspaceStatus.dataset.refreshFailure = "true";
      if (!this.workspaceStatus.isConnected) this.workspacePanel.append(this.workspaceStatus);
    } finally {
      if (serial === this.workspaceSerial) this.workspacesLoading = false;
    }
  }

  private openableWorkspaceSessions(): readonly DashboardSession[] {
    const inventory = this.workspaceInventory ?? this.inventory;
    if (!inventory) return [];
    const now = Date.now();
    return inventory.realms.flatMap((realm) => realm.servers.flatMap((server) => server.sessions
      .filter((session) => session.unified?.state === "open" || session.unified?.state === "adoptable")))
      .sort((a, b) => (knownOutputTime(b.outputActivity, now) ?? 0) - (knownOutputTime(a.outputActivity, now) ?? 0) || compareSessionNames(a, b));
  }

  private openableWorkspaceSelectors(): readonly SessionSelector[] {
    return this.openableWorkspaceSessions().map((session) => Object.freeze({ realm: session.realm, server: session.server, name: session.name }));
  }

  private workspaceSessionMatch(selector: SessionSelector): Readonly<{ kind: "ready" | "adoptable" | "blocked" | "missing" | "unavailable"; session?: DashboardSession }> {
    const inventory = this.workspaceInventory ?? this.inventory;
    if (!inventory) return { kind: "unavailable" };
    const realm = inventory.realms.find((candidate) => candidate.name === selector.realm);
    if (!realm) return { kind: "missing" };
    const server = realm.servers.find((candidate) => candidate.label === selector.server);
    if (!server) return realm.error ? { kind: "unavailable" } : { kind: "missing" };
    if (server.error) return { kind: "unavailable" };
    const matches = server.sessions.filter((session) => session.name === selector.name);
    if (matches.length === 0) return { kind: "missing" };
    if (matches.length > 1) return { kind: "blocked" };
    const session = matches[0]!;
    if (session.unified?.state === "open") return { kind: "ready", session };
    if (session.unified?.state === "adoptable") return { kind: "adoptable", session };
    return { kind: "blocked", session };
  }

  private workspaceSessionLabel(selector: SessionSelector, aliasHint?: string): string {
    const match = this.workspaceSessionMatch(selector);
    const alias = aliasHint ?? match.session?.aliases[0]?.displayAlias;
    return alias && alias !== selector.name ? `${alias} (${selector.name})` : selector.name;
  }

  private workspaceSummaryText(record: WorkspaceRecord): Readonly<{ text: string; exceptional: boolean }> {
    const entries = leafEntries(record.tree);
    const base = `${entries.length} ${entries.length === 1 ? "pane" : "panes"}`;
    const inventory = this.workspaceInventory ?? this.inventory;
    if (!inventory) return { text: base, exceptional: false };
    let missing = 0;
    let unavailable = 0;
    let blocked = 0;
    for (const entry of entries) {
      const m = this.workspaceSessionMatch(entry.leaf.session);
      if (m.kind === "missing") missing += 1;
      else if (m.kind === "unavailable") unavailable += 1;
      else if (m.kind === "blocked") blocked += 1;
    }
    const notes: string[] = [];
    if (missing > 0) notes.push(`${missing} missing`);
    if (blocked > 0) notes.push(`${blocked} blocked`);
    if (unavailable > 0) notes.push(`${unavailable} host unavailable`);
    return notes.length > 0 ? { text: `${base} · ${notes.join(", ")}`, exceptional: true } : { text: base, exceptional: false };
  }

  private populateWorkspaceCardLiveState(record: WorkspaceRecord, item: HTMLElement): void {
    const diagramHost = item.querySelector<HTMLElement>(".workspace-panel__diagram");
    if (diagramHost) {
      diagramHost.replaceChildren(renderWorkspaceDiagram(record.tree, {
        showLabels: false,
        availabilityFor: (leafNode) => {
          const m = this.workspaceSessionMatch(leafNode.session);
          if (m.kind === "ready" || m.kind === "adoptable") return "ready";
          if (m.kind === "missing") return "missing";
          if (m.kind === "blocked" || m.kind === "unavailable") return "blocked";
          return undefined;
        },
      }));
    }
    const summaryEl = item.querySelector<HTMLElement>(".workspace-panel__summary");
    if (summaryEl) {
      const summary = this.workspaceSummaryText(record);
      assignText(summaryEl, summary.text);
      if (summary.exceptional) summaryEl.dataset.workspaceExceptional = "true";
      else delete summaryEl.dataset.workspaceExceptional;
    }
    const membersEl = item.querySelector<HTMLElement>(".workspace-panel__members");
    if (membersEl) {
      const chips = leafEntries(record.tree).map((entry) => {
        const match = this.workspaceSessionMatch(entry.leaf.session);
        const chip = element("li", "workspace-panel__member");
        chip.dataset.workspaceAvailability = match.kind;
        const label = this.workspaceSessionLabel(entry.leaf.session, entry.leaf.aliasHint);
        const stateCopy = match.kind === "ready" ? "ready" : match.kind === "adoptable" ? "enable" : match.kind;
        chip.append(
          element("span", "workspace-panel__member-name", label),
          element("span", "workspace-panel__member-scope", `${entry.leaf.session.realm} · ${entry.leaf.session.server}`),
          element("span", "workspace-panel__member-state", stateCopy),
        );
        return chip;
      });
      membersEl.replaceChildren(...chips);
    }
    this.syncWorkspaceCardEditor(record, item);
  }

  private updateWorkspaceCardsAvailability(): void {
    for (const { record, el } of this.workspaceNodes.values()) {
      this.populateWorkspaceCardLiveState(record, el);
    }
    if (this.workspaceCreate && this.workspaceCreate.matches("form.workspace-panel__create")) {
      this.syncWorkspaceCreateForm(this.workspaceCreate);
    }
  }

  private renderWorkspaces(): void {
    if (!this.workspaceCreate) {
      const heading = element("div", "workspace-panel__heading");
      const titleEl = element("h2", "workspace-panel__title");
      titleEl.append(workspaceFolderIcon("closed", "workspace-panel__heading-icon"), document.createTextNode("Workspaces"));
      heading.append(titleEl, element("span", "workspace-panel__count"), this.workspaceRefresh);
      this.workspaceStatus.setAttribute("role", "status"); this.workspaceStatus.setAttribute("aria-live", "polite");
      this.workspaceCreate = this.renderWorkspaceCreateAffordance(this.workspaceStatus);
      this.workspacePanel.replaceChildren(heading, element("p", "workspace-panel__description", "Saved arrangements of terminals. On a phone, open each session individually."), this.workspaceList, this.workspaceCreate, this.workspaceStatus);
    }
    this.workspacePanel.querySelector(".workspace-panel__count")!.textContent = String(this.workspaceRecords.length);
    const rows = this.workspaceRecords.map(record => {
      const previous = this.workspaceNodes.get(record.workspaceId);
      const dirty = previous ? (hasDraft(previous.el) || previous.el.dataset.workspaceTreeDirty === "true") : false;
      if (previous && (previous.record.revision === record.revision || dirty || previous.el.contains(document.activeElement))) {
        if (previous.record.revision !== record.revision) {
          previous.el.dataset.changedElsewhere = "true";
          const link = previous.el.querySelector<HTMLAnchorElement>(".workspace-panel__open")!;
          const nameSpan = link.querySelector<HTMLElement>(".workspace-panel__open-name");
          if (nameSpan) nameSpan.textContent = record.name; else link.textContent = record.name;
          link.href = workspaceURL(window.location.href, record.name);
          const notice = previous.el.querySelector<HTMLElement>(".workspace-panel__changed")!; notice.hidden = false;
        }
        this.populateWorkspaceCardLiveState(previous.record.revision === record.revision ? record : previous.record, previous.el);
        return previous.el;
      }
      this.workspaceCardDrafts.delete(record.workspaceId);
      const el = this.renderWorkspaceRecord(record, this.workspaceStatus);
      this.workspaceNodes.set(record.workspaceId, { record, el }); return el;
    });
    reconcileChildren(this.workspaceList, rows.length ? rows : [element("li", "workspace-panel__empty", "No saved workspaces yet. Create one to keep a group of terminals together.")]);
    for (const key of this.workspaceNodes.keys()) {
      if (!this.workspaceRecords.some(record => record.workspaceId === key)) {
        this.workspaceNodes.delete(key);
        this.workspaceCardDrafts.delete(key);
      }
    }
    if (this.workspaceCreate.matches("form.workspace-panel__create")) {
      this.syncWorkspaceCreateForm(this.workspaceCreate);
    }
    this.syncOverlayWorkspaceCards();
  }

  private renderWorkspaceCreateAffordance(status: HTMLElement): HTMLElement {
    if (workspacePosture(stablePostureEnvironment(window)) !== "phone") return this.renderWorkspaceCreate(status);
    const notice = element("p", "workspace-panel__notice", PHONE_STATE_NOTICE);
    notice.dataset.workspaceCreate = "unavailable";
    return notice;
  }

  private duplicateWorkspaceName(baseName: string): string {
    const taken = new Set(this.workspaceRecords.map((record) => record.normalizedName));
    for (let n = 1; n <= 99; n += 1) {
      const suffix = n === 1 ? " copy" : ` copy ${n}`;
      const candidate = `${baseName.slice(0, Math.max(1, 128 - suffix.length)).trimEnd()}${suffix}`;
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
    return `${baseName.slice(0, 120)} copy`;
  }

  private parseWorkspaceTagsInput(raw: string): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const part of raw.split(/[\s,]+/)) {
      const tag = part.trim().toLowerCase();
      if (!tag || seen.has(tag)) continue;
      seen.add(tag);
      out.push(tag);
    }
    return out;
  }

  private renderWorkspaceRecord(record: WorkspaceRecord, status: HTMLElement): HTMLElement {
    const isPhone = workspacePosture(stablePostureEnvironment(window)) === "phone";
    const item = element("li", "workspace-panel__item"); item.dataset.workspaceId = record.workspaceId;
    const diagram = element("div", "workspace-panel__diagram");
    const info = element("div", "workspace-panel__info");
    const open = element("a", "workspace-panel__open"); open.href = workspaceURL(window.location.href, record.name); open.dataset.workspaceAction = "open";
    open.append(workspaceFolderIcon("closed", "workspace-panel__open-icon"), element("span", "workspace-panel__open-name", record.name));
    open.addEventListener("click", (event) => {
      if (!event.isTrusted || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (this.host.kind === "overlay") {
        event.preventDefault();
        const host = this.host;
        const target = latest();
        void host.onOpenWorkspace(target).then((outcome) => {
          if (this.destroyed) return;
          if (outcome === "switched" || outcome === "current") {
            host.onClose();
          } else if (outcome === "conflict") {
            status.textContent = "Resolve the active workspace save conflict before switching workspaces.";
          } else {
            status.textContent = `Could not switch to “${target.name}” right now.`;
          }
        });
        return;
      }
      try { stageWorkspaceOpenIntent(window.sessionStorage, latest().workspaceId); } catch { /* best-effort direct open */ }
    });
    const activeBadge = element("span", "workspace-panel__active-badge", "Active");
    activeBadge.hidden = true;
    const summary = element("span", "workspace-panel__summary");
    const metaLine = element("span", "workspace-panel__meta-line");
    const tagsEl = element("div", "workspace-panel__tags");
    info.append(open, activeBadge, summary, metaLine, tagsEl);

    const latest = (): WorkspaceRecord => this.workspaceNodes.get(record.workspaceId)?.record ?? record;
    const manage = element("details", "workspace-panel__manage");
    manage.append(element("summary", undefined, isPhone ? "Manage" : "Edit"));
    const members = element("ul", "workspace-panel__members");
    const revision = element("span", "workspace-panel__revision", `r${record.revision}`); revision.title = `Saved revision ${record.revision}`;

    // One unified inline editor form: name, sessions + layout (desktop),
    // description, and tags all submit together in a single PUT.
    const editForm = element("form", "workspace-panel__rename workspace-panel__edit-form");
    const nameRow = element("div", "workspace-panel__edit-row");
    const input = element("input");
    input.name = "name";
    input.autocomplete = "off";
    input.value = input.defaultValue = record.name;
    input.setAttribute("aria-label", `Rename ${record.name}`);
    const save = element("button", "workspace-panel__save-btn", "Save changes");
    save.type = "submit";
    const resetBtn = element("button", "workspace-panel__edit-reset", "Reset");
    resetBtn.type = "button";
    resetBtn.hidden = true;
    nameRow.append(input, save, resetBtn);

    const descLabel = element("label", "workspace-panel__meta-field", "Description (optional)");
    const descInput = element("input"); descInput.name = "description"; descInput.maxLength = 512; descInput.autocomplete = "off";
    descInput.placeholder = "What this workflow is for";
    descInput.value = descInput.defaultValue = record.description ?? "";
    descLabel.append(descInput);
    const tagsLabel = element("label", "workspace-panel__meta-field", "Tags (comma-separated)");
    const tagsInput = element("input"); tagsInput.name = "tags"; tagsInput.maxLength = 600; tagsInput.autocomplete = "off";
    tagsInput.placeholder = "e.g. backend, deploy";
    tagsInput.value = tagsInput.defaultValue = (record.tags ?? []).join(", ");
    tagsLabel.append(tagsInput);
    const metaRow = element("div", "workspace-panel__meta-row");
    metaRow.append(descLabel, tagsLabel);

    const syncDirtyButtons = (): void => {
      const current = latest();
      const draft = this.workspaceCardDrafts.get(current.workspaceId);
      const isDirty = (draft?.dirty === true)
        || input.value !== input.defaultValue
        || descInput.value !== descInput.defaultValue
        || tagsInput.value !== tagsInput.defaultValue;
      resetBtn.hidden = !isDirty;
    };
    input.addEventListener("input", syncDirtyButtons);
    descInput.addEventListener("input", syncDirtyButtons);
    tagsInput.addEventListener("input", syncDirtyButtons);

    if (!isPhone) {
      const sessionsBox = element("div", "workspace-panel__extras workspace-panel__card-sessions");
      const sessionsHead = element("div", "workspace-panel__extras-head");
      const sessionsCount = element("span", "workspace-panel__extras-count");
      sessionsHead.append(element("span", "workspace-panel__extras-title", "Sessions"), sessionsCount);
      const sessionsGrid = element("div", "workspace-panel__extras-grid");
      const presetRow = element("div", "workspace-panel__presets");
      presetRow.hidden = true;
      const presetButtons = element("div", "workspace-panel__preset-buttons");
      const presetPreview = element("div", "workspace-panel__preset-preview");
      presetRow.append(element("span", "workspace-panel__presets-label", "Layout"), presetButtons, presetPreview);
      sessionsBox.append(sessionsHead, sessionsGrid, presetRow);
      editForm.append(nameRow, sessionsBox, metaRow);
    } else {
      editForm.append(nameRow, metaRow);
    }

    resetBtn.addEventListener("click", () => {
      const current = latest();
      input.value = input.defaultValue = current.name;
      descInput.value = descInput.defaultValue = current.description ?? "";
      tagsInput.value = tagsInput.defaultValue = (current.tags ?? []).join(", ");
      this.workspaceCardDrafts.set(current.workspaceId, { tree: current.tree, dirty: false });
      delete item.dataset.workspaceTreeDirty;
      this.syncWorkspaceCardEditor(current, item);
      syncDirtyButtons();
    });

    editForm.addEventListener("submit", (event) => {
      event.preventDefault();
      void this.saveWorkspaceCard(latest(), item, input, descInput, tagsInput, save, resetBtn, status);
    });

    const manageActions = element("div", "workspace-panel__manage-actions");
    if (!isPhone) {
      const duplicate = element("button", "workspace-panel__duplicate", "Duplicate workspace");
      duplicate.type = "button";
      duplicate.addEventListener("click", () => void this.duplicateWorkspace(latest(), duplicate, status));
      manageActions.append(duplicate);
    }
    const remove = element("button", "workspace-panel__delete", "Delete workspace…"); remove.type = "button";
    manageActions.append(remove);

    const confirmation = element("div", "workspace-panel__confirmation"); confirmation.hidden = true;
    const confirm = element("button", "workspace-panel__delete", `Delete ${record.name}`); confirm.type = "button";
    const cancel = element("button", undefined, "Cancel"); cancel.type = "button";
    const confirmPrompt = element("p", undefined, `Delete workspace “${record.name}”? This removes its saved layout. Its terminal sessions stay running.`);
    confirmation.append(confirmPrompt, cancel, confirm);
    remove.addEventListener("click", () => { confirmation.hidden = false; remove.hidden = true; cancel.focus(); });
    cancel.addEventListener("click", () => { confirmation.hidden = true; remove.hidden = false; remove.focus(); });
    confirm.addEventListener("click", () => void this.deleteWorkspace(latest(), confirm, status));
    const changed = element("p", "workspace-panel__changed", "Updated elsewhere. Your unsaved edits are kept."); changed.hidden = true;
    manage.append(members, revision, changed, editForm, manageActions, confirmation);
    if (this.host.kind === "overlay") {
      const editLive = element("button", "workspace-panel__edit-live", "Edit in workspace");
      editLive.type = "button";
      editLive.hidden = true;
      editLive.addEventListener("click", () => {
        if (this.host.kind === "overlay") this.host.onEditActiveWorkspace();
      });
      item.append(diagram, info, editLive, manage);
    } else {
      item.append(diagram, info, manage);
    }
    this.workspaceCardDrafts.set(record.workspaceId, { tree: record.tree, dirty: false });
    this.syncWorkspaceCardDisplay(item, record);
    this.populateWorkspaceCardLiveState(record, item);
    item.addEventListener("focusout", () => queueMicrotask(() => {
      if (item.dataset.changedElsewhere === "true" && !item.contains(document.activeElement) && !hasDraft(item) && item.dataset.workspaceTreeDirty !== "true") {
        preserveFocus(() => this.renderWorkspaces());
      }
    }));
    return item;
  }

  private syncWorkspaceCardEditor(record: WorkspaceRecord, item: HTMLElement): void {
    const sessionsBox = item.querySelector<HTMLElement>(".workspace-panel__card-sessions");
    if (!sessionsBox) return;
    const grid = sessionsBox.querySelector<HTMLElement>(".workspace-panel__extras-grid");
    const countEl = sessionsBox.querySelector<HTMLElement>(".workspace-panel__extras-count");
    const presetRow = sessionsBox.querySelector<HTMLElement>(".workspace-panel__presets");
    const presetButtons = sessionsBox.querySelector<HTMLElement>(".workspace-panel__preset-buttons");
    const presetPreview = sessionsBox.querySelector<HTMLElement>(".workspace-panel__preset-preview");
    const resetBtn = item.querySelector<HTMLButtonElement>(".workspace-panel__edit-reset");
    if (!grid || !countEl || !presetRow || !presetButtons || !presetPreview) return;

    let draft = this.workspaceCardDrafts.get(record.workspaceId);
    if (!draft) {
      draft = { tree: record.tree, dirty: false };
      this.workspaceCardDrafts.set(record.workspaceId, draft);
    } else if (!draft.dirty) {
      draft.tree = record.tree;
      draft.preset = undefined;
    }

    const latest = (): WorkspaceRecord => this.workspaceNodes.get(record.workspaceId)?.record ?? record;
    const savedEntries = leafEntries(record.tree);
    const savedLeafByKey = new Map(savedEntries.map((entry) => [entry.key, entry.leaf]));
    const savedKeys = new Set(savedLeafByKey.keys());
    const draftEntries = leafEntries(draft.tree);
    const draftKeys = new Set(draftEntries.map((entry) => entry.key));
    const totalCount = draftEntries.length;

    const liveSessions = this.openableWorkspaceSessions();
    const serversPerRealm = new Map<string, Set<string>>();
    for (const realm of this.workspaceInventory?.realms ?? []) {
      const set = serversPerRealm.get(realm.name) ?? new Set<string>();
      for (const server of realm.servers) set.add(server.label);
      serversPerRealm.set(realm.name, set);
    }
    for (const session of liveSessions) {
      const set = serversPerRealm.get(session.realm) ?? new Set<string>();
      set.add(session.server);
      serversPerRealm.set(session.realm, set);
    }

    type CardSessionOption = Readonly<{
      selector: SessionSelector;
      key: string;
      primary: string;
      tmuxName?: string;
      scopeLabel: string;
      statusTag?: string;
    }>;
    const options: CardSessionOption[] = liveSessions.map((session) => {
      const selector: SessionSelector = Object.freeze({ realm: session.realm, server: session.server, name: session.name });
      const key = sessionKey(selector);
      const alias = savedLeafByKey.get(key)?.aliasHint ?? session.aliases[0]?.displayAlias;
      const multiServer = (serversPerRealm.get(session.realm)?.size ?? 0) > 1;
      return {
        selector,
        key,
        primary: alias ?? session.name,
        tmuxName: alias && alias !== session.name ? session.name : undefined,
        scopeLabel: multiServer ? `${session.realm} · ${session.server}` : session.realm,
      };
    });
    const optionKeys = new Set(options.map((opt) => opt.key));
    // Include any saved or currently checked sessions that are offline/blocked
    // so the operator can uncheck stale sessions in one click.
    for (const entry of [...draftEntries, ...savedEntries]) {
      if (optionKeys.has(entry.key)) continue;
      optionKeys.add(entry.key);
      const match = this.workspaceSessionMatch(entry.leaf.session);
      const alias = entry.leaf.aliasHint ?? match.session?.aliases[0]?.displayAlias;
      const multiServer = (serversPerRealm.get(entry.leaf.session.realm)?.size ?? 0) > 1;
      options.push({
        selector: entry.leaf.session,
        key: entry.key,
        primary: alias ?? entry.leaf.session.name,
        tmuxName: alias && alias !== entry.leaf.session.name ? entry.leaf.session.name : undefined,
        scopeLabel: multiServer ? `${entry.leaf.session.realm} · ${entry.leaf.session.server}` : entry.leaf.session.realm,
        statusTag: match.kind === "missing" ? "offline" : match.kind,
      });
    }

    assignText(countEl, `${totalCount} of ${PANE_CAP} panes`);
    const focusedKey = document.activeElement instanceof HTMLInputElement && grid.contains(document.activeElement)
      ? document.activeElement.dataset.sessionKey
      : undefined;
    const isSaving = item.dataset.workspaceSaving === "true";
    const signature = JSON.stringify(options.map((opt) => [opt.key, opt.primary, opt.tmuxName ?? "", opt.scopeLabel, opt.statusTag ?? ""]));
    const existingChips = Array.from(grid.querySelectorAll<HTMLLabelElement>(".workspace-panel__extra-chip"));
    if (grid.dataset.signature === signature && existingChips.length === options.length) {
      options.forEach((opt, index) => {
        const chip = existingChips[index]!;
        const box = chip.querySelector<HTMLInputElement>("input[type=checkbox]");
        const checked = draftKeys.has(opt.key);
        if (checked) chip.dataset.checked = "true";
        else delete chip.dataset.checked;
        if (box) {
          box.defaultChecked = savedKeys.has(opt.key);
          box.checked = checked;
          box.disabled = isSaving || (checked && totalCount <= 1) || (!checked && totalCount >= PANE_CAP);
        }
      });
    } else {
      const chips = options.map((opt) => {
        const checked = draftKeys.has(opt.key);
        const chip = element("label", "workspace-panel__extra-chip");
        if (checked) chip.dataset.checked = "true";
        const box = element("input");
        box.type = "checkbox";
        box.dataset.sessionKey = opt.key;
        box.defaultChecked = savedKeys.has(opt.key);
        box.checked = checked;
        box.disabled = isSaving || (checked && totalCount <= 1) || (!checked && totalCount >= PANE_CAP);
        box.addEventListener("change", () => {
          const current = latest();
          if (item.dataset.workspaceSaving === "true") {
            this.syncWorkspaceCardEditor(current, item);
            return;
          }
          const currentDraft = this.workspaceCardDrafts.get(current.workspaceId) ?? { tree: current.tree, dirty: false };
          const currentEntries = leafEntries(currentDraft.tree);
          const originalByKey = new Map(leafEntries(current.tree).map((e) => [e.key, e.leaf]));
          let changed = false;
          if (box.checked) {
            if (currentEntries.length >= PANE_CAP || currentEntries.some((e) => e.key === opt.key)) {
              this.syncWorkspaceCardEditor(current, item);
              return;
            }
            const nextLeaf = originalByKey.get(opt.key) ?? leaf(opt.selector);
            const result = currentDraft.preset
              ? arrangeWithPreset(
                  [...currentEntries.map((e) => e.leaf), nextLeaf],
                  availablePresetsForCount(currentEntries.length + 1).includes(currentDraft.preset)
                    ? currentDraft.preset
                    : availablePresetsForCount(currentEntries.length + 1)[0]!,
                )
              : addLeaf(currentDraft.tree, nextLeaf, "row");
            if (result.ok) {
              currentDraft.tree = result.value;
              currentDraft.dirty = true;
              this.workspaceCardDrafts.set(current.workspaceId, currentDraft);
              item.dataset.workspaceTreeDirty = "true";
              changed = true;
            }
          } else {
            const matchEntry = currentEntries.find((e) => e.key === opt.key);
            if (!matchEntry || currentEntries.length <= 1) {
              box.checked = true;
              return;
            }
            const remaining = currentEntries.filter((e) => e.key !== opt.key).map((e) => e.leaf);
            const result = currentDraft.preset && remaining.length >= 2
              ? arrangeWithPreset(
                  remaining,
                  availablePresetsForCount(remaining.length).includes(currentDraft.preset)
                    ? currentDraft.preset
                    : availablePresetsForCount(remaining.length)[0]!,
                )
              : removeLeaf(currentDraft.tree, matchEntry.path);
            if (result.ok) {
              currentDraft.tree = result.value;
              currentDraft.dirty = true;
              this.workspaceCardDrafts.set(current.workspaceId, currentDraft);
              item.dataset.workspaceTreeDirty = "true";
              changed = true;
            }
          }
          if (changed && resetBtn) resetBtn.hidden = false;
          this.syncWorkspaceCardEditor(current, item);
        });
        chip.append(box, element("span", undefined, opt.primary));
        if (opt.tmuxName) chip.append(element("span", "workspace-panel__extra-tmux", opt.tmuxName));
        chip.append(element("span", "workspace-panel__extra-scope", opt.scopeLabel));
        if (opt.statusTag) chip.append(element("span", "workspace-panel__extra-state", opt.statusTag));
        return chip;
      });
      grid.dataset.signature = signature;
      grid.replaceChildren(...chips);
      if (focusedKey) {
        const matchBox = Array.from(grid.querySelectorAll<HTMLInputElement>("input[type=checkbox]"))
          .find((input) => input.dataset.sessionKey === focusedKey);
        matchBox?.focus({ preventScroll: true });
      }
    }

    if (totalCount < 2) {
      presetRow.hidden = true;
      return;
    }
    presetRow.hidden = false;
    const focusedPreset = document.activeElement instanceof HTMLButtonElement && presetButtons.contains(document.activeElement)
      ? document.activeElement.dataset.preset
      : undefined;
    const presets = availablePresetsForCount(totalCount);
    presetButtons.replaceChildren(...presets.map((preset) => {
      const btn = element("button", "workspace-panel__preset-btn", presetLabel(preset, totalCount));
      btn.type = "button";
      btn.dataset.preset = preset;
      btn.disabled = isSaving;
      btn.setAttribute("aria-pressed", String(draft!.preset === preset));
      btn.addEventListener("click", () => {
        const current = latest();
        if (item.dataset.workspaceSaving === "true") return;
        const currentDraft = this.workspaceCardDrafts.get(current.workspaceId) ?? { tree: current.tree, dirty: false };
        const leaves = leafEntries(currentDraft.tree).map((e) => e.leaf);
        const arranged = arrangeWithPreset(leaves, preset);
        if (!arranged.ok) return;
        currentDraft.tree = arranged.value;
        currentDraft.preset = preset;
        currentDraft.dirty = true;
        this.workspaceCardDrafts.set(current.workspaceId, currentDraft);
        item.dataset.workspaceTreeDirty = "true";
        if (resetBtn) resetBtn.hidden = false;
        this.syncWorkspaceCardEditor(current, item);
      });
      return btn;
    }));
    if (focusedPreset) {
      presetButtons.querySelector<HTMLButtonElement>(`button[data-preset="${CSS.escape(focusedPreset)}"]`)?.focus({ preventScroll: true });
    }
    const labelByKey = new Map(options.map((opt) => [opt.key, opt.primary]));
    presetPreview.replaceChildren(renderWorkspaceDiagram(draft.tree, {
      showLabels: true,
      labelFor: (leafNode) => leafNode.aliasHint ?? labelByKey.get(sessionKey(leafNode.session)) ?? leafNode.session.name,
    }));
  }

  private renderWorkspaceCreate(status: HTMLElement): HTMLElement {
    const form = element("form", "workspace-panel__create");
    const primaryRow = element("div", "workspace-panel__create-row");
    const name = element("input"); name.name = "workspace_name"; name.placeholder = "Workspace name"; name.autocomplete = "off"; name.setAttribute("aria-label", "New workspace name");
    const submit = element("button", undefined, "New workspace"); submit.type = "submit"; submit.disabled = true;
    primaryRow.append(name, submit);

    const extras = element("div", "workspace-panel__extras");
    const extrasHeader = element("div", "workspace-panel__extras-head");
    const extrasMeta = element("div", "workspace-panel__extras-actions");
    const extrasCount = element("span", "workspace-panel__extras-count");
    const extrasClear = element("button", "workspace-panel__extras-clear", "Clear");
    extrasClear.type = "button";
    extrasClear.hidden = true;
    extrasClear.addEventListener("click", () => {
      this.workspaceDraftSelected = [];
      this.workspaceDraftPreset = undefined;
      this.syncWorkspaceCreateForm(form);
    });
    extrasMeta.append(extrasCount, extrasClear);
    extrasHeader.append(element("span", "workspace-panel__extras-title", "Select sessions"), extrasMeta);
    const extrasHint = element("p", "workspace-panel__extras-hint");
    const extrasGrid = element("div", "workspace-panel__extras-grid");
    const presetRow = element("div", "workspace-panel__presets");
    presetRow.hidden = true;
    const presetButtons = element("div", "workspace-panel__preset-buttons");
    const presetPreview = element("div", "workspace-panel__preset-preview");
    presetRow.append(element("span", "workspace-panel__presets-label", "Starter layout"), presetButtons, presetPreview);
    extras.append(extrasHeader, extrasHint, extrasGrid, presetRow);

    const metaDetails = element("details", "workspace-panel__meta-details");
    metaDetails.append(element("summary", undefined, "Description & tags (optional)"));
    const metaFields = element("div", "workspace-panel__meta-fields");
    const descInput = element("input"); descInput.name = "workspace_description"; descInput.maxLength = 512; descInput.autocomplete = "off";
    descInput.placeholder = "Workflow description (optional)"; descInput.setAttribute("aria-label", "New workspace description");
    const tagsInput = element("input"); tagsInput.name = "workspace_tags"; tagsInput.maxLength = 600; tagsInput.autocomplete = "off";
    tagsInput.placeholder = "Tags, comma-separated (optional)"; tagsInput.setAttribute("aria-label", "New workspace tags");
    metaFields.append(descInput, tagsInput);
    metaDetails.append(metaFields);

    form.append(primaryRow, extras, metaDetails);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const openableByKey = new Map(this.openableWorkspaceSelectors().map((selector) => [sessionKey(selector), selector]));
      const selectors: SessionSelector[] = [];
      for (const key of this.workspaceDraftSelected) {
        if (selectors.length >= PANE_CAP) break;
        const match = openableByKey.get(key);
        if (match && !selectors.some((existing) => sameSession(existing, match))) selectors.push(match);
      }
      if (selectors.length === 0) {
        status.textContent = "Select at least one session for this workspace.";
        return;
      }
      let tree: WorkspaceNode = leaf(selectors[0]!);
      if (selectors.length > 1) {
        const presets = availablePresetsForCount(selectors.length);
        const preset = this.workspaceDraftPreset && presets.includes(this.workspaceDraftPreset) ? this.workspaceDraftPreset : presets[0]!;
        const arranged = arrangeWithPreset(selectors.map((selector) => leaf(selector)), preset);
        if (arranged.ok) tree = arranged.value;
      }
      const description = descInput.value.trim();
      const tags = this.parseWorkspaceTagsInput(tagsInput.value);
      const meta: WorkspaceMetadataInput | undefined = description || tags.length > 0
        ? { ...(description ? { description } : {}), ...(tags.length > 0 ? { tags } : {}) }
        : undefined;
      void this.createWorkspace(name, tree, submit, status, form, meta, descInput, tagsInput);
    });
    this.syncWorkspaceCreateForm(form);
    return form;
  }

  private syncWorkspaceCreateForm(form: HTMLElement): void {
    const sessions = this.openableWorkspaceSessions();
    const serversPerRealm = new Map<string, Set<string>>();
    for (const realm of this.workspaceInventory?.realms ?? []) {
      const set = serversPerRealm.get(realm.name) ?? new Set<string>();
      for (const server of realm.servers) set.add(server.label);
      serversPerRealm.set(realm.name, set);
    }
    for (const session of sessions) {
      const set = serversPerRealm.get(session.realm) ?? new Set<string>();
      set.add(session.server);
      serversPerRealm.set(session.realm, set);
    }
    const values = sessions.map((session) => {
      const selector: SessionSelector = Object.freeze({ realm: session.realm, server: session.server, name: session.name });
      const alias = session.aliases[0]?.displayAlias;
      const multiServer = (serversPerRealm.get(session.realm)?.size ?? 0) > 1;
      return {
        selector,
        key: sessionKey(selector),
        primary: alias ?? session.name,
        tmuxName: alias && alias !== session.name ? session.name : undefined,
        scopeLabel: multiServer ? `${session.realm} · ${session.server}` : session.realm,
      };
    });
    const liveKeys = new Set(values.map((item) => item.key));
    this.workspaceDraftSelected = this.workspaceDraftSelected.filter((key) => liveKeys.has(key)).slice(0, PANE_CAP);
    const selectedSet = new Set(this.workspaceDraftSelected);
    const selectedItems = this.workspaceDraftSelected
      .map((key) => values.find((item) => item.key === key))
      .filter((item): item is typeof values[number] => item !== undefined);
    const totalCount = selectedItems.length;

    const submit = form.querySelector<HTMLButtonElement>("button[type=submit]");
    if (submit) submit.disabled = totalCount === 0;

    const extrasGrid = form.querySelector<HTMLElement>(".workspace-panel__extras-grid");
    const extrasCount = form.querySelector<HTMLElement>(".workspace-panel__extras-count");
    const extrasClear = form.querySelector<HTMLButtonElement>(".workspace-panel__extras-clear");
    const extrasHint = form.querySelector<HTMLElement>(".workspace-panel__extras-hint");
    const presetRow = form.querySelector<HTMLElement>(".workspace-panel__presets");
    const presetButtons = form.querySelector<HTMLElement>(".workspace-panel__preset-buttons");
    const presetPreview = form.querySelector<HTMLElement>(".workspace-panel__preset-preview");
    if (!extrasGrid || !extrasCount || !extrasClear || !extrasHint || !presetRow || !presetButtons || !presetPreview) return;

    assignText(extrasCount, `${totalCount} of ${PANE_CAP} panes`);
    extrasClear.hidden = totalCount === 0;
    if (values.length === 0) {
      extrasHint.textContent = "No openable sessions are available yet.";
      extrasHint.hidden = false;
      extrasGrid.replaceChildren();
      presetRow.hidden = true;
      return;
    }
    extrasHint.textContent = totalCount === 0 ? `Choose 1 to ${PANE_CAP} sessions to include.` : "";
    extrasHint.hidden = totalCount > 0;

    // Update existing chips in place when the session list signature matches so
    // keyboard users keep focus while toggling checkboxes, and restore focus by
    // session key if an inventory refresh rebuilds the grid.
    const focusedKey = document.activeElement instanceof HTMLInputElement && extrasGrid.contains(document.activeElement)
      ? document.activeElement.dataset.sessionKey
      : undefined;
    const signature = JSON.stringify(values.map((item) => [item.key, item.primary, item.tmuxName ?? "", item.scopeLabel]));
    const existingChips = Array.from(extrasGrid.querySelectorAll<HTMLLabelElement>(".workspace-panel__extra-chip"));
    if (extrasGrid.dataset.signature === signature && existingChips.length === values.length) {
      values.forEach((item, index) => {
        const chip = existingChips[index]!;
        const box = chip.querySelector<HTMLInputElement>("input[type=checkbox]");
        const checked = selectedSet.has(item.key);
        if (checked) chip.dataset.checked = "true";
        else delete chip.dataset.checked;
        if (box) {
          box.checked = checked;
          box.disabled = !checked && totalCount >= PANE_CAP;
        }
      });
    } else {
      const chips = values.map((item) => {
        const checked = selectedSet.has(item.key);
        const chip = element("label", "workspace-panel__extra-chip");
        if (checked) chip.dataset.checked = "true";
        const box = element("input");
        box.type = "checkbox";
        box.dataset.sessionKey = item.key;
        box.checked = checked;
        box.disabled = !checked && totalCount >= PANE_CAP;
        box.addEventListener("change", () => {
          if (box.checked) {
            if (!this.workspaceDraftSelected.includes(item.key) && this.workspaceDraftSelected.length < PANE_CAP) {
              this.workspaceDraftSelected = [...this.workspaceDraftSelected, item.key];
            }
          } else {
            this.workspaceDraftSelected = this.workspaceDraftSelected.filter((key) => key !== item.key);
          }
          this.syncWorkspaceCreateForm(form);
        });
        chip.append(box, element("span", undefined, item.primary));
        if (item.tmuxName) chip.append(element("span", "workspace-panel__extra-tmux", item.tmuxName));
        chip.append(element("span", "workspace-panel__extra-scope", item.scopeLabel));
        return chip;
      });
      extrasGrid.dataset.signature = signature;
      extrasGrid.replaceChildren(...chips);
      if (focusedKey) {
        const matchBox = Array.from(extrasGrid.querySelectorAll<HTMLInputElement>("input[type=checkbox]"))
          .find((input) => input.dataset.sessionKey === focusedKey);
        matchBox?.focus({ preventScroll: true });
      }
    }

    if (totalCount < 2) {
      presetRow.hidden = true;
      return;
    }
    presetRow.hidden = false;
    const presets = availablePresetsForCount(totalCount);
    const activePreset = this.workspaceDraftPreset && presets.includes(this.workspaceDraftPreset) ? this.workspaceDraftPreset : presets[0]!;
    this.workspaceDraftPreset = activePreset;
    const previewLeaves = selectedItems.slice(0, PANE_CAP).map((item) => leaf(item.selector));
    const previewTree = arrangeWithPreset(previewLeaves, activePreset);
    const focusedCreatePreset = document.activeElement instanceof HTMLButtonElement && presetButtons.contains(document.activeElement)
      ? document.activeElement.dataset.preset
      : undefined;
    presetButtons.replaceChildren(...presets.map((preset) => {
      const btn = element("button", "workspace-panel__preset-btn", presetLabel(preset, totalCount));
      btn.type = "button";
      btn.dataset.preset = preset;
      btn.setAttribute("aria-pressed", String(preset === activePreset));
      btn.addEventListener("click", () => {
        this.workspaceDraftPreset = preset;
        this.syncWorkspaceCreateForm(form);
      });
      return btn;
    }));
    if (focusedCreatePreset) {
      presetButtons.querySelector<HTMLButtonElement>(`button[data-preset="${CSS.escape(focusedCreatePreset)}"]`)?.focus({ preventScroll: true });
    }
    if (previewTree.ok) {
      const labelByKey = new Map(values.map((item) => [item.key, item.primary]));
      presetPreview.replaceChildren(renderWorkspaceDiagram(previewTree.value, {
        showLabels: true,
        labelFor: (leafNode) => labelByKey.get(sessionKey(leafNode.session)) ?? leafNode.session.name,
      }));
    }
  }

  private async createWorkspace(
    input: HTMLInputElement,
    tree: WorkspaceNode,
    submit: HTMLButtonElement,
    status: HTMLElement,
    form: HTMLElement,
    meta?: WorkspaceMetadataInput,
    descInput?: HTMLInputElement,
    tagsInput?: HTMLInputElement,
  ): Promise<void> {
    if (submit.disabled) return;
    submit.disabled = true; this.gate.setMutating(true); status.textContent = "Saving workspace…";
    try {
      const created = await this.workspaceAPI.create(input.value, tree, meta);
      this.workspaceSerial += 1; input.value = input.defaultValue = "";
      if (descInput) descInput.value = descInput.defaultValue = "";
      if (tagsInput) tagsInput.value = tagsInput.defaultValue = "";
      this.workspaceDraftSelected = [];
      this.workspaceDraftPreset = undefined;
      this.workspaceRecords = Object.freeze([...this.workspaceRecords, created].sort((a, b) => a.normalizedName.localeCompare(b.normalizedName)));
      this.renderWorkspaces();
      if (this.host.kind === "overlay") this.host.onWorkspacesMutated?.(this.workspaceRecords);
      this.syncWorkspaceCreateForm(form);
      const openLink = element("a", "action workspace-panel__created-open", `Open ${created.name}`);
      openLink.href = workspaceURL(window.location.href, created.name);
      openLink.addEventListener("click", (event) => {
        if (!event.isTrusted || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        if (this.host.kind === "overlay") {
          event.preventDefault();
          const host = this.host;
          void host.onOpenWorkspace(created).then((outcome) => {
            if (!this.destroyed && (outcome === "switched" || outcome === "current")) host.onClose();
          });
          return;
        }
        try { stageWorkspaceOpenIntent(window.sessionStorage, created.workspaceId); } catch { /* best-effort direct open */ }
      });
      status.replaceChildren(element("span", undefined, `Workspace “${created.name}” created. `), openLink);
    } catch (error) {
      status.textContent = workspaceAPIMessage(error, "created").detail;
    } finally { this.gate.setMutating(false); submit.disabled = this.workspaceDraftSelected.length === 0; }
  }

  private syncWorkspaceCardDisplay(item: HTMLElement, record: WorkspaceRecord): void {
    const open = item.querySelector<HTMLAnchorElement>(".workspace-panel__open");
    if (open) {
      const nameSpan = open.querySelector<HTMLElement>(".workspace-panel__open-name");
      if (nameSpan) nameSpan.textContent = record.name; else open.textContent = record.name;
      open.href = workspaceURL(window.location.href, record.name);
    }
    const rev = item.querySelector<HTMLElement>(".workspace-panel__revision");
    if (rev) { rev.textContent = `r${record.revision}`; rev.title = `Saved revision ${record.revision}`; }
    const metaLine = item.querySelector<HTMLElement>(".workspace-panel__meta-line");
    if (metaLine) { metaLine.textContent = record.description ?? ""; metaLine.hidden = !record.description; }
    const tagsEl = item.querySelector<HTMLElement>(".workspace-panel__tags");
    if (tagsEl) {
      const tags = record.tags ?? [];
      tagsEl.replaceChildren(...tags.map((tag) => element("span", "workspace-panel__tag", tag)));
      tagsEl.hidden = tags.length === 0;
    }
    const nameInput = item.querySelector<HTMLInputElement>('.workspace-panel__rename input[name="name"]');
    if (nameInput) nameInput.setAttribute("aria-label", `Rename ${record.name}`);
    const confirmPrompt = item.querySelector<HTMLElement>(".workspace-panel__confirmation p");
    if (confirmPrompt) confirmPrompt.textContent = `Delete workspace “${record.name}”? This removes its saved layout. Its terminal sessions stay running.`;
    const confirmBtn = item.querySelector<HTMLButtonElement>(".workspace-panel__confirmation .workspace-panel__delete");
    if (confirmBtn) confirmBtn.textContent = `Delete ${record.name}`;
  }

  private async saveWorkspaceCard(
    record: WorkspaceRecord,
    item: HTMLElement,
    nameInput: HTMLInputElement,
    descInput: HTMLInputElement,
    tagsInput: HTMLInputElement,
    submit: HTMLButtonElement,
    resetBtn: HTMLButtonElement,
    status: HTMLElement,
  ): Promise<void> {
    if (submit.disabled) return;
    const draft = this.workspaceCardDrafts.get(record.workspaceId);
    const nextTree = draft?.dirty ? draft.tree : record.tree;
    const submittedName = nameInput.value;
    const submittedDescRaw = descInput.value;
    const submittedTagsRaw = tagsInput.value;
    const description = submittedDescRaw.trim();
    const tags = this.parseWorkspaceTagsInput(submittedTagsRaw);
    const prevDescription = record.description ?? "";
    const prevTags = record.tags ?? [];
    const metaChanged = description !== prevDescription || JSON.stringify(tags) !== JSON.stringify(prevTags);
    const treeChanged = draft?.dirty === true;
    const nameChanged = submittedName !== record.name;
    if (!nameChanged && !treeChanged && !metaChanged) return;

    const editForm = item.querySelector<HTMLFormElement>(".workspace-panel__edit-form");
    const lockedControls: Array<HTMLInputElement | HTMLButtonElement | HTMLSelectElement> = [];
    item.dataset.workspaceSaving = "true";
    if (editForm) {
      for (const control of editForm.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>("input, button, select")) {
        if (!control.disabled) {
          control.disabled = true;
          lockedControls.push(control);
        }
      }
    }
    submit.disabled = true; this.gate.setMutating(true); status.textContent = "Saving workspace…";
    try {
      const meta: WorkspaceMetadataInput | undefined = metaChanged ? { description, tags } : undefined;
      const updated = await this.workspaceAPI.update(record, submittedName, nextTree, meta);
      this.workspaceSerial += 1;
      nameInput.defaultValue = updated.name;
      if (nameInput.value === submittedName) nameInput.value = updated.name;
      const ackDesc = updated.description ?? "";
      const ackTags = (updated.tags ?? []).join(", ");
      descInput.defaultValue = ackDesc;
      if (descInput.value === submittedDescRaw) descInput.value = ackDesc;
      tagsInput.defaultValue = ackTags;
      if (tagsInput.value === submittedTagsRaw) tagsInput.value = ackTags;
      this.workspaceCardDrafts.set(updated.workspaceId, { tree: updated.tree, dirty: false });
      delete item.dataset.workspaceTreeDirty;
      resetBtn.hidden = true;
      const existing = this.workspaceNodes.get(record.workspaceId);
      if (existing) {
        this.workspaceNodes.set(updated.workspaceId, { record: updated, el: existing.el });
        delete existing.el.dataset.changedElsewhere;
        const changed = existing.el.querySelector<HTMLElement>(".workspace-panel__changed");
        if (changed) changed.hidden = true;
        this.syncWorkspaceCardDisplay(existing.el, updated);
      }
      this.workspaceRecords = Object.freeze(this.workspaceRecords.map((entry) => entry.workspaceId === updated.workspaceId ? updated : entry));
      this.renderWorkspaces();
      if (this.host.kind === "overlay") this.host.onWorkspacesMutated?.(this.workspaceRecords);
      status.textContent = `Saved “${updated.name}”.`;
    } catch (error) {
      if (error instanceof WorkspaceAPIError && error.code === "conflict") {
        if (error.current && error.current.workspaceId !== record.workspaceId) {
          status.textContent = "That workspace name is already in use. Choose another name.";
          nameInput.disabled = false;
          nameInput.focus();
        } else {
          nameInput.disabled = false;
          this.renderWorkspaceConflict(status, nameInput);
        }
      } else {
        status.textContent = workspaceAPIMessage(error, "updated").detail;
      }
    } finally {
      delete item.dataset.workspaceSaving;
      for (const control of lockedControls) control.disabled = false;
      const currentRecord = this.workspaceNodes.get(record.workspaceId)?.record ?? record;
      this.syncWorkspaceCardEditor(currentRecord, item);
      this.gate.setMutating(false);
      submit.disabled = false;
    }
  }

  private async duplicateWorkspace(record: WorkspaceRecord, button: HTMLButtonElement, status: HTMLElement): Promise<void> {
    if (button.disabled) return;
    button.disabled = true; this.gate.setMutating(true); status.textContent = "Duplicating workspace…";
    try {
      const nextName = this.duplicateWorkspaceName(record.name);
      const duplicateMeta: WorkspaceMetadataInput | undefined = record.description || (record.tags && record.tags.length > 0)
        ? { ...(record.description ? { description: record.description } : {}), ...(record.tags && record.tags.length > 0 ? { tags: record.tags } : {}) }
        : undefined;
      const created = await this.workspaceAPI.create(nextName, record.tree, duplicateMeta);
      this.workspaceSerial += 1;
      this.workspaceRecords = Object.freeze([...this.workspaceRecords, created].sort((a, b) => a.normalizedName.localeCompare(b.normalizedName)));
      this.renderWorkspaces();
      if (this.host.kind === "overlay") this.host.onWorkspacesMutated?.(this.workspaceRecords);
      const openLink = element("a", "action workspace-panel__created-open", `Open ${created.name}`);
      openLink.href = workspaceURL(window.location.href, created.name);
      openLink.addEventListener("click", (event) => {
        if (!event.isTrusted || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        if (this.host.kind === "overlay") {
          event.preventDefault();
          const host = this.host;
          void host.onOpenWorkspace(created).then((outcome) => {
            if (!this.destroyed && (outcome === "switched" || outcome === "current")) host.onClose();
          });
          return;
        }
        try { stageWorkspaceOpenIntent(window.sessionStorage, created.workspaceId); } catch { /* best-effort direct open */ }
      });
      status.replaceChildren(element("span", undefined, `Duplicated as “${created.name}”. `), openLink);
    } catch (error) {
      status.textContent = workspaceAPIMessage(error, "duplicated").detail;
    } finally { this.gate.setMutating(false); button.disabled = false; }
  }

  private renderWorkspaceConflict(status: HTMLElement, input: HTMLElement): void {
    const reload = element("button", undefined, "Reload saved"); reload.type = "button"; reload.addEventListener("click", () => {
      const item = input.closest<HTMLElement>("[data-workspace-id]");
      if (item?.dataset.workspaceId) {
        this.workspaceNodes.delete(item.dataset.workspaceId);
        this.workspaceCardDrafts.delete(item.dataset.workspaceId);
      }
      void this.refreshWorkspaces();
    });
    const keep = element("button", undefined, "Keep editing"); keep.type = "button"; keep.addEventListener("click", () => input.focus());
    status.replaceChildren(element("span", undefined, "This workspace changed elsewhere. Reload the saved record or keep editing this name."), reload, keep);
  }

  private async deleteWorkspace(record: WorkspaceRecord, button: HTMLButtonElement, status: HTMLElement): Promise<void> {
    if (button.disabled) return;
    button.disabled = true; this.gate.setMutating(true); status.textContent = "Deleting workspace…";
    try {
      await this.workspaceAPI.delete(record);
      clearTerminalFontContext(workspaceFontContext(record.workspaceId));
      this.workspaceSerial += 1;
      this.workspaceRecords = Object.freeze(this.workspaceRecords.filter((item) => item.workspaceId !== record.workspaceId));
      this.renderWorkspaces();
      if (this.host.kind === "overlay") this.host.onWorkspacesMutated?.(this.workspaceRecords);
      this.workspaceStatus.textContent = `Workspace “${record.name}” deleted. Terminal sessions remain running.`;
      this.workspaceCreate?.querySelector<HTMLElement>("input, button")?.focus();
    } catch (error) {
      if (error instanceof WorkspaceAPIError && error.code === "conflict") this.renderWorkspaceConflict(status, button);
      else status.textContent = workspaceAPIMessage(error, "deleted").detail;
    } finally { this.gate.setMutating(false); button.disabled = false; }
  }

  private render(inventory: DashboardInventory): void {
    this.inventory = inventory; this.updateRecentProjection();
    const view: RealmView[] = [];
    const liveScopes = new Set<string>(); const liveServers = new Set<string>();
    for (const realm of inventory.realms) {
      let section = this.realmNodes.get(realm.name);
      if (!section) { section = element("section", "realm-card"); section.dataset.realm = realm.name; section.append(element("div", "realm-title"), element("p", "failure")); this.realmNodes.set(realm.name, section); }
      const title = section.children[0] as HTMLElement;
      const identity = realm.uid === undefined ? `Realm ${realm.name}` : `Realm ${realm.name} · UID ${realm.uid}`;
      if (title.textContent !== realm.displayName) title.replaceChildren(element("h2", undefined, realm.displayName));
      title.title = identity;
      const failure = section.children[1] as HTMLElement; failure.textContent = realm.error ?? ""; failure.hidden = !realm.error;
      const servers = realm.servers.map(server => {
        liveServers.add(collapseGroupKey(server.realm, server.label));
        for (const session of server.sessions) liveScopes.add(session.draftScope);
        const view = this.renderServer(server);
        const heading = view.el.querySelector<HTMLElement>(".server-heading h2, .server-heading h3")!;
        const caption = realm.servers.length === 1 ? realm.displayName : server.label;
        const tag = realm.servers.length === 1 ? "H2" : "H3";
        if (heading.tagName !== tag) heading.replaceWith(element(tag.toLowerCase() as "h2" | "h3", "server-name", caption));
        else heading.textContent = caption;
        return view;
      });
      title.hidden = realm.servers.length === 1;
      reconcileChildren(section, [title, failure, ...servers.map(server => server.el)]);
      view.push({ el: section, hasError: !!realm.error, servers });
    }
    reconcileChildren(this.content, view.map(realm => realm.el));
    const singleGroup = inventory.realms.length === 1 && inventory.realms[0]!.servers.length === 1;
    if (singleGroup) this.content.dataset.singleGroup = "true";
    else delete this.content.dataset.singleGroup;
    for (const key of this.realmNodes.keys()) if (!inventory.realms.some(realm => realm.name === key)) this.realmNodes.delete(key);
    for (const key of this.serverNodes.keys()) if (!liveServers.has(key)) this.serverNodes.delete(key);
    for (const key of this.sessionNodes.keys()) if (!liveScopes.has(key) && this.sessionNodes.get(key)?.el.dataset.openPending !== "true") { this.sessionNodes.get(key)?.dispose(); this.sessionNodes.delete(key); this.expandedSessions.delete(key); }
    for (const scope of this.previewSnapshots.keys()) if (!liveScopes.has(scope)) this.previewSnapshots.delete(scope);
    const archiveKey = JSON.stringify(inventory.detachedAliases);
    if (this.aliasArchive.dataset.version !== archiveKey) {
      this.aliasArchive.dataset.version = archiveKey;
      const body = element("div", "dashboard-settings-body");
      body.append(element("p", undefined, "An alias returns when a session with the same name starts again, for example after a restart."));
      for (const alias of inventory.detachedAliases) {
        const row = element("div", "alias-history-entry");
        const remove = element("button", undefined, "Remove"); remove.type = "button"; remove.setAttribute("aria-label", `Remove alias ${alias.displayAlias}`);
        const status = element("output"); status.setAttribute("role", "status");
        remove.addEventListener("click", () => {
          remove.disabled = true;
          void saveAlias(alias, "", undefined, this.fetcher).then(async result => {
            if (result.ok) await this.refresh("mutation");
            else status.textContent = result.message;
          }).finally(() => { remove.disabled = false; });
        });
        row.append(element("span", undefined, alias.displayAlias), element("code", "alias-history-session", alias.sessionName), remove, status);
        body.append(row);
      }
      this.aliasArchive.replaceChildren(element("summary", undefined, "Aliases of sessions that are not running"), body);
    }
    this.aliasArchive.hidden = inventory.detachedAliases.length === 0;
    this.updateCreateTargets(inventory);
    this.newSession.hidden = this.sessionsPanel.hidden || this.createTargets.size === 0;
    this.view = view; this.inventory = inventory; this.workspaceInventory = inventory; this.renderLanding(); this.syncAgentsNavAttention(); this.applyPresentation(); if (!this.agentsPanel.hidden) preserveFocus(() => this.renderAgentsSection(true)); if (this.workspaceCreate) this.updateWorkspaceCardsAvailability();
  }

  // --- session memory landing -----------------------------------------------------------
  //
  // Renders from ONE inventory snapshot — the one the dashboard just parsed —
  // plus the memory read at mount and the single preferences read. It issues no
  // request of its own, so however many cards it draws the request ledger is
  // unchanged.
  private renderLanding(): void {
    const inventory = this.inventory;
    if (!inventory) return;
    this.updateRecentProjection();
    const memory = landingMemoryState(this.lastSession, this.lastSession ? recentSessionResolution(inventory, this.lastSession.draftScope, this.lastSession.name) : undefined);
    let noteText = "";
    if (memory.kind === "blocked") noteText = landingBlockedMessage(memory.record, memory.blocked);
    else if (memory.kind === "ended") noteText = landingEndedMessage(memory.record);
    else if (memory.kind === "ambiguous") {
      noteText = landingAmbiguousMessage(memory.record);
      this.applyAmbiguousFilter(memory.record.name);
    }
    assignText(this.resumeNote, noteText);
    this.resumeNote.hidden = noteText === "";

    const defaultEls: HTMLElement[] = []; const defaultNotes: HTMLElement[] = [];
    if (this.recentProjection.length === 0) {
      const fallback = defaultSessionState(inventory, this.defaultPreference);
      if (fallback.kind === "open") {
        const row = this.renderSession(fallback.session, this.recentNodes, "recent:");
        row.dataset.landingKind = "default"; defaultEls.push(row);
      } else if (fallback.kind !== "none") defaultNotes.push(element("p", "landing-note", defaultUnavailableMessage(fallback)));
    }
    for (const row of this.recentNodes.values()) {
      if (row.el.dataset.openPending !== "true" || defaultEls.includes(row.el)) continue;
      defaultEls.push(row.el);
    }
    const retained = new Set(defaultEls);
    for (const [scope, row] of this.recentNodes) if (!retained.has(row.el)) { row.dispose(); this.recentNodes.delete(scope); this.expandedSessions.delete("recent:" + scope); }
    const hadFocus = this.landing.contains(document.activeElement);
    reconcileChildren(this.defaultRows, defaultEls);
    reconcileChildren(this.defaultNotes, defaultNotes);
    this.defaultSection.hidden = defaultEls.length === 0 && defaultNotes.length === 0;
    this.landingHasContent = !this.defaultSection.hidden;
    this.landing.hidden = this.activeSection !== "sessions" || !this.landingHasContent;

    // A PWA/resume launch focuses once; it never activates or stages an action.
    if (this.landingFocusPending && this.activeSection === "sessions") {
      if (this.recentProjection.length > 0) {
        if (!this.resumeRecentApplied) {
          this.resumeRecentApplied = true;
          this.listMode = "recent";
          this.applyPresentation();
        }
        const firstRecentAction = this.navigableSessionCards()[0]?.querySelector<HTMLElement>(".session-open-action");
        this.landingFocusPending = false;
        if (firstRecentAction) {
          firstRecentAction.focus();
        }
      } else if (!this.landing.hidden) {
        const defaultAction = defaultEls[0]?.querySelector<HTMLElement>(".session-open-action");
        if (defaultAction) {
          this.landingFocusPending = false;
          defaultAction.focus();
        }
      }
    } else if (!this.landing.hidden && hadFocus && !this.landing.contains(document.activeElement)) {
      defaultEls[0]?.querySelector<HTMLElement>(".session-open-action")?.focus();
    }
  }

  // An ambiguous remembered identity shows the list filtered to that name
  // instead of guessing a session. Applied once per page so it never fights the
  // operator's own typing.
  private applyAmbiguousFilter(name: string): void {
    if (this.landingFilterApplied || this.filterQuery !== "") return;
    this.landingFilterApplied = true;
    this.filterQuery = name;
    this.searchInput.value = name;
    // renderLanding also runs from the preferences read, which is not followed
    // by a presentation pass; applying it here keeps the note and the list in
    // agreement whichever path rendered the card.
    this.applyPresentation();
  }

  // Recent, default and ordinary rows share the same trusted Open action.
  // committed-identity. Every trusted action that navigates into the unified terminal
  // stages the identity of the session IT resolved from the authoritative
  // inventory, immediately before the navigation. The terminal page records
  // only what this staged candidate says; it never reads identity out of the
  // URL, which is client-supplied and proves nothing about what attached.
  //
  // Staging is presentation-adjacent bookkeeping, not authority: it stores no
  // handle, URL, token or capability, it is single-use, and it can only ever
  // narrow what the terminal page may record.
  private stageSessionIdentity(session: DashboardSession): string | undefined {
    const identity = pendingIdentityFromSession(session);
    if (identity === undefined) return undefined;
    const operationId = newOperationId();
    if (operationId === undefined) return undefined;
    return stagePendingSession(window.localStorage, operationId, identity) === "staged" ? operationId : undefined;
  }

  private async adoptAndAssign(session: DashboardSession, control: HTMLElement, status: HTMLElement): Promise<void> {
    if (control.dataset.busy === "true" || (control instanceof HTMLButtonElement && control.disabled) || !control.isConnected || this.landingActionPending) return;
    control.dataset.busy = "true";
    control.setAttribute("aria-disabled", "true");
    control.setAttribute("aria-busy", "true");
    if (control instanceof HTMLButtonElement) control.disabled = true;
    const row = control.closest<HTMLElement>(".session-card"); if (row) row.dataset.openPending = "true";
    this.landingActionPending = true;
    this.gate.setMutating(true);
    assignText(status, "Opening…");
    try {
      const csrf = await refreshCSRFToken(undefined, this.fetcher);
      const response = await this.fetcher("/api/session-adoptions", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Persea-CSRF": csrf },
        body: JSON.stringify({ realm: session.realm, server: session.server, session_id: session.sessionId, history_rows: ADOPTION_HISTORY_ROWS }),
        cache: "no-store",
        credentials: "same-origin",
      });
      if (!response.ok) throw new Error(adoptFailureMessage(await response.text().catch(() => ""), response.status));
      assignText(status, "");
      const openId = this.stageSessionIdentity(session);
      recordVerifiedTerminalHandle(safeTabSessionStorage(), session.handles.control, session.draftScope);
      window.location.assign(unifiedTerminalURL(window.location.href, session.handles.control, session, openId, this.scrollbackRows));
    } catch (error) {
      assignText(status, error instanceof RequestTimeoutError ? "No reply from the server. Check your connection and try again." : error instanceof Error ? error.message : "The session could not be opened.");
      this.landingActionPending = false;
      if (row) delete row.dataset.openPending;
      this.gate.setMutating(false);
      delete control.dataset.busy;
      control.removeAttribute("aria-disabled");
      control.removeAttribute("aria-busy");
      if (control instanceof HTMLButtonElement) control.disabled = false;
      if (!this.destroyed && this.inventory) this.applyPresentation();
    }
  }
  private isCardPinnedInPlace(el: HTMLElement): boolean {
    return el.dataset.openPending === "true" || el.querySelector("dialog[open]") !== null;
  }

  private watchPinnedCard(card: HTMLElement): void {
    if (card.dataset.reconcileWatching === "true") return;
    const openDialog = card.querySelector<HTMLDialogElement>("dialog[open]");
    if (!openDialog) return;
    card.dataset.reconcileWatching = "true";
    openDialog.addEventListener("close", () => {
      delete card.dataset.reconcileWatching;
      if (!this.destroyed) queueMicrotask(() => { if (!this.destroyed) this.applyPresentation(); });
    }, { once: true });
  }

  private safeReconcileCards(parent: HTMLElement, desired: readonly HTMLElement[]): readonly HTMLElement[] {
    const pinnedHere = Array.from(parent.children).filter(
      (child): child is HTMLElement => child instanceof HTMLElement && child.classList.contains("session-card") && this.isCardPinnedInPlace(child),
    );
    for (const card of pinnedHere) this.watchPinnedCard(card);
    const movableDesired = desired.filter((card) => {
      if (card.parentElement !== null && card.parentElement !== parent && this.isCardPinnedInPlace(card)) {
        this.watchPinnedCard(card);
        return false;
      }
      return true;
    });
    const finalDesired = [...movableDesired];
    for (const pinned of pinnedHere) {
      if (!movableDesired.includes(pinned)) finalDesired.push(pinned);
    }
    reconcileChildren(parent, finalDesired);
    return pinnedHere;
  }

  // Filtering, pagination, and collapsing are presentation only: they toggle
  // visibility on the rendered inventory and never change what was fetched or
  // parsed. Applying them to existing nodes preserves in-progress edits.
  private applyPresentation(): void {
    this.landing.hidden = this.activeSection !== "sessions" || !this.landingHasContent;
    const subset = this.listMode === "pinned" || this.listMode === "recent";
    const queryActive = normalizeSessionFilter(this.filterQuery) !== "";

    let matched = 0;
    let soleMatchedScope: string | undefined;

    this.view.forEach((realm) => {
      realm.servers.forEach((server) => {
        const desiredEls = server.sessions.map((item) => item.el);
        this.safeReconcileCards(server.grid, desiredEls.length ? desiredEls : [element("p", "empty", "No live sessions")]);
        const matchingIndices: number[] = [];
        server.sessions.forEach((item, xi) => {
          const scope = item.el.dataset.sessionScope ?? "";
          const wsNames = this.workspaceNamesForSession(item.session);
          const queryMatch = !queryActive || sessionMatchesAgentSearch(item.session, this.filterQuery, wsNames);
          const modeMatch = this.listMode === "pinned"
            ? this.isFavorite(scope)
            : this.listMode === "recent"
              ? this.recentAt(scope) > 0
              : true;
          if (queryMatch && modeMatch) {
            matchingIndices.push(xi);
            matched += 1;
            soleMatchedScope = matched === 1 ? scope : undefined;
          }
        });
        const totalPages = totalPageCount(matchingIndices.length, SESSION_PAGE_SIZE);
        const page = clampPage(this.serverPages.get(server.key) ?? 0, matchingIndices.length, SESSION_PAGE_SIZE);
        if (page === 0) this.serverPages.delete(server.key);
        else this.serverPages.set(server.key, page);
        const start = page * SESSION_PAGE_SIZE;
        const end = start + SESSION_PAGE_SIZE;
        const visibleSet = new Set(matchingIndices.slice(start, end));
        server.sessions.forEach((item, xi) => {
          const keepPinnedOpen = this.isCardPinnedInPlace(item.el);
          item.el.hidden = !visibleSet.has(xi) && !keepPinnedOpen;
        });
        server.pager.el.hidden = totalPages <= 1;
        server.pager.prev.disabled = page <= 0;
        server.pager.next.disabled = page >= totalPages - 1;
        if (totalPages > 1) {
          const shownEnd = Math.min(matchingIndices.length, end);
          assignText(server.pager.status, `${start + 1}–${shownEnd} of ${matchingIndices.length} · Page ${page + 1} / ${totalPages}`);
        }
        server.el.hidden = !server.hasError && (queryActive || subset) && matchingIndices.length === 0;
        const collapsed = effectiveCollapse(this.collapsedGroups.has(server.key), queryActive);
        server.body.hidden = collapsed;
        server.toggle.setAttribute("aria-expanded", String(!collapsed));
        assignText(server.toggle, collapsed ? "▸" : "▾");
      });
      realm.el.hidden = !realm.hasError && realm.servers.every(server => server.el.hidden);
    });

    this.lastMatchedCount = matched;
    this.lastSoleMatchedScope = matched === 1 ? soleMatchedScope : undefined;
    const total = this.inventory?.realms.reduce((sum, realm) => sum + realm.servers.reduce((n, server) => n + server.sessions.length, 0), 0) ?? 0;
    const label = queryActive || subset ? `${matched} of ${total} sessions` : `${total} live session${total === 1 ? "" : "s"}`;
    if (this.resultStatus.textContent !== label) this.resultStatus.textContent = label;
    this.emptyResults.hidden = (!queryActive && !subset) || matched > 0;
    const emptyText = this.emptyResults.querySelector("p");
    if (emptyText) {
      emptyText.textContent = queryActive
        ? "No sessions match this filter."
        : this.listMode === "pinned"
          ? "No favorites are live. Use the star beside Open to save a session across your devices."
          : "No recent sessions are live on this device yet.";
    }
    for (const button of Array.from(this.segmentedModes.children)) {
      const mode = (button as HTMLElement).dataset.mode;
      if (!mode) continue;
      button.setAttribute("aria-pressed", String(mode === this.listMode));
    }
    this.sortToggle.hidden = this.listMode === "recent";
    this.syncSearchKeyboardActiveDom(false);
  }

  private navigableSessionCards(): HTMLElement[] {
    const out: HTMLElement[] = [];
    for (const card of Array.from(this.content.querySelectorAll<HTMLElement>(".session-card"))) {
      if (card.hidden || card.closest("[hidden]")) continue;
      const action = card.querySelector<HTMLAnchorElement | HTMLButtonElement>(".session-open-action");
      if (!action || action.dataset.busy === "true" || (action instanceof HTMLButtonElement && action.disabled)) continue;
      out.push(card);
    }
    return out;
  }

  private syncSearchKeyboardActiveDom(reveal: boolean): void {
    for (const card of Array.from(this.content.querySelectorAll<HTMLElement>(".session-card[data-keyboard-active]"))) {
      delete card.dataset.keyboardActive;
    }
    if (this.keyboardActiveCardId === undefined) {
      this.searchInput.removeAttribute("aria-activedescendant");
      return;
    }
    const active = this.navigableSessionCards().find((card) => card.id === this.keyboardActiveCardId);
    if (!active) {
      this.keyboardActiveCardId = undefined;
      this.searchInput.removeAttribute("aria-activedescendant");
      return;
    }
    active.dataset.keyboardActive = "true";
    this.searchInput.setAttribute("aria-activedescendant", active.id);
    if (reveal) active.scrollIntoView({ block: "nearest" });
  }

  private openSessionRow(row: SessionRow): boolean {
    if (row.el.hidden || row.el.closest("[hidden]")) return false;
    const action = row.el.querySelector<HTMLAnchorElement | HTMLButtonElement>(".session-open-action");
    if (!action || action.dataset.busy === "true" || (action instanceof HTMLButtonElement && action.disabled)) return false;
    const match = row.current();
    if (!match || !match.unified) return false;
    if (this.host.kind === "overlay" && this.host.activeSessionScopes().has(match.draftScope)) {
      if (this.host.onFocusActiveSession(match)) {
        this.host.onClose();
        return true;
      }
      return false;
    }
    if (match.unified.state === "open") {
      const expiresAt = this.inventory?.snapshotExpiresAt;
      if (this.host.kind === "overlay" || (expiresAt !== undefined && Date.now() + 10_000 >= expiresAt)) {
        window.location.assign(unifiedAdoptURL(window.location.href, match, this.scrollbackRows));
      } else {
        recordVerifiedTerminalHandle(safeTabSessionStorage(), match.handles.control, match.draftScope);
        window.location.assign(unifiedTerminalURL(window.location.href, match.handles.control, match, this.stageSessionIdentity(match), this.scrollbackRows));
      }
      return true;
    }
    if (match.unified.state === "adoptable") {
      const rowStatus = row.el.querySelector<HTMLElement>(".session-unified-status") ?? this.status;
      void this.adoptAndAssign(match, action, rowStatus);
      return true;
    }
    return false;
  }
  private renderServer(server: DashboardServer): ServerView {
    const key = collapseGroupKey(server.realm, server.label);
    let previous = this.serverNodes.get(key);
    if (!previous) {
      const section = element("section", "server-card"); const header = element("div", "server-heading");
      const toggle = element("button", "server-collapse"); toggle.type = "button"; toggle.setAttribute("aria-label", `Toggle sessions of ${server.realm} · ${server.label}`);
      toggle.addEventListener("click", () => { if (this.collapsedGroups.has(key)) this.collapsedGroups.delete(key); else this.collapsedGroups.add(key); writeCollapsedGroups(window.localStorage, this.collapsedGroups); this.applyPresentation(); });
      header.append(toggle, element("h3", undefined, server.label), element("span", "server-status"));
      const body = element("div", "server-body");
      const grid = element("div", "session-grid");
      const pager = this.createPager(`${server.realm} · ${server.label} sessions`, (delta) => {
        const current = this.serverPages.get(key) ?? 0;
        this.serverPages.set(key, Math.max(0, current + delta));
        this.applyPresentation();
      });
      body.append(grid, pager.el);
      section.append(header, element("p", "failure"), body);
      previous = { el: section, body, grid, toggle, pager, key, label: server.label, hasError: false, sessions: [] };
    }
    const status = previous.el.querySelector<HTMLElement>(".server-status")!;
    status.textContent = server.status === "ok" ? String(server.sessions.length) : "Unavailable"; status.className = `server-status status-${server.status}`;
    const failure = previous.el.querySelector<HTMLElement>(".failure")!; failure.textContent = server.error ?? ""; failure.hidden = !server.error;
    const grid = previous.grid;
    const live = [...server.sessions];
    for (const row of this.sessionNodes.values()) {
      const current = row.current();
      if (row.el.dataset.openPending === "true" && current.realm === server.realm && current.server === server.label && !live.some(session => session.draftScope === current.draftScope)) live.push(current);
    }
    const now = Date.now();
    const sessions = live.sort((a, b) => {
      if (this.listMode === "recent") {
        return this.recentAt(b.draftScope) - this.recentAt(a.draftScope) || compareSessionNames(a, b);
      }
      const favoriteDiff = Number(this.isFavorite(b.draftScope)) - Number(this.isFavorite(a.draftScope));
      if (favoriteDiff !== 0) return favoriteDiff;
      if (this.sortMode === "output") {
        return (knownOutputTime(b.outputActivity, now) ?? 0) - (knownOutputTime(a.outputActivity, now) ?? 0) || compareSessionNames(a, b);
      }
      return compareSessionNames(a, b);
    }).map(session => ({ el: this.renderSession(session), session }));
    if (sessions.length > 0) {
      this.safeReconcileCards(grid, sessions.map(item => item.el));
    } else {
      this.safeReconcileCards(grid, [element("p", "empty", "No live sessions")]);
    }
    const result = { ...previous, hasError: !!server.error, sessions };
    this.serverNodes.set(key, result); return result;
  }


  /**
   * The realm's broker decides whether creation is offered at all, and decides
   * again on every request. This form is therefore only an affordance: it sends a
   * name, never a command or a directory, and reports back whatever the realm said.
   */
  private updateCreateTargets(inventory: DashboardInventory): void {
    const choices: Array<{ key: string; label: string; server: DashboardServer }> = [];
    for (const realm of inventory.realms) for (const server of realm.servers) {
      if (server.canCreate) choices.push({ key: collapseGroupKey(realm.name, server.label), label: realm.servers.length === 1 ? realm.displayName : `${realm.displayName} · ${server.label}`, server });
    }
    this.createTargets.clear(); for (const choice of choices) this.createTargets.set(choice.key, choice.server);
    const version = JSON.stringify(choices.map(({ key, label }) => [key, label]));
    if (this.createTarget.dataset.version === version) return;
    const selected = this.createTarget.value;
    const placeholder = element("option", undefined, "Choose a user…"); placeholder.value = ""; placeholder.disabled = true;
    const options = choices.map(({ key, label }) => { const option = element("option", undefined, label); option.value = key; return option; });
    this.createTarget.replaceChildren(placeholder, ...options); this.createTarget.dataset.version = version;
    this.createTarget.value = this.createSelectionExplicit && this.createTargets.has(selected) ? selected : choices.length === 1 ? choices[0].key : "";
    this.createTarget.disabled = this.creationBusy || choices.length === 0;
  }

  private renderCreate(): HTMLElement {
    const form = document.createElement("form");
    form.className = "session-create";
    const targetLabel = element("label", "session-create-label", "User");
    this.createTarget.name = "target"; this.createTarget.required = true; this.createTarget.setAttribute("aria-label", "Session user");
    this.createTarget.addEventListener("change", () => { this.createSelectionExplicit = true; });
    targetLabel.append(this.createTarget);
    const label = element("label", "session-create-label", "Session name");
    const input = document.createElement("input");
    input.name = "name";
    input.required = true;
    input.autocomplete = "off";
    input.placeholder = "e.g. research"; input.autocapitalize = "off"; input.spellcheck = false;
    input.setAttribute("aria-label", "New tmux session name");
    const aliasLabel = element("label", "session-create-label", "Alias (optional)");
    const alias = element("input"); alias.name = "display_alias"; alias.maxLength = 128; alias.autocomplete = "off"; alias.placeholder = "A friendly display name"; alias.setAttribute("aria-label", "New session alias (optional)"); aliasLabel.append(alias);
    const submit = document.createElement("button");
    submit.type = "submit";
    submit.textContent = "Create session";
    const status = element("output", "session-create-status");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    const createdAction = element("div", "session-create-open");
    label.append(input);
    form.append(targetLabel, label, aliasLabel, element("p", "session-create-help", "The session name is used in tmux. The alias is its display name on the dashboard."), submit, status, createdAction);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const server = this.createTargets.get(this.createTarget.value);
      if (!server || !form.reportValidity()) { this.createTarget.focus(); return; }
      void this.createSession(server, input, alias, submit, status);
    });
    return form;
  }

  private async createSession(server: DashboardServer, input: HTMLInputElement, alias: HTMLInputElement, submit: HTMLButtonElement, status: HTMLElement): Promise<void> {
    const name = input.value.trim();
    const displayAlias = alias.value.trim();
    if (!name) return;
    if (submit.disabled || this.creationBusy || !submit.isConnected) return;
    this.creationBusy = true;
    submit.disabled = input.disabled = alias.disabled = this.createTarget.disabled = true;
    this.gate.setMutating(true);
    this.creationPanel.querySelector(".session-create-open")?.replaceChildren();
    assignText(status, "Creating…");
    try {
      let csrf: string;
      try {
        csrf = await refreshCSRFToken(undefined, this.fetcher);
      } catch {
        assignText(status, "The request could not be completed.");
        return;
      }
      const birthSize = resolveNewSessionBirthSize(this.preferences.snapshot().preferences);
      const response = await this.fetcher("/api/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Persea-CSRF": csrf },
        body: JSON.stringify({
          realm: server.realm,
          server: server.label,
          name,
          ...(birthSize ? { columns: birthSize.columns, rows: birthSize.rows } : {}),
        }),
        cache: "no-store",
        credentials: "same-origin",
      });
      if (response.status === 201) {
        const created: unknown = await response.json().catch(() => undefined);
        const createdID = created && typeof created === "object" && "session_id" in created && typeof created.session_id === "string" ? created.session_id : undefined;
        input.value = "";
        assignText(status, `Created ${name}.`);
        await this.refresh("mutation");
        const sessions = this.inventory?.realms.find(realm => realm.name === server.realm)?.servers.find(item => item.label === server.label)?.sessions ?? [];
        const target = sessions.find(session => session.sessionId === createdID && session.name === name);
        if (displayAlias) {
          if (!target) { assignText(status, `Created ${name}. Its alias could not be saved yet; your alias is kept in the form.`); return; }
          try {
            const saved = await saveAlias(undefined, target.handles.alias, displayAlias, this.fetcher);
            if (!saved.ok) { this.offerCreatedAliasRetry(target, displayAlias, alias, status, saved.message); return; }
            alias.value = ""; await this.refresh("mutation");
          } catch { this.offerCreatedAliasRetry(target, displayAlias, alias, status); return; }
        }
        this.listMode = "all"; this.searchInput.value = this.filterQuery = "";
        this.collapsedGroups.delete(collapseGroupKey(server.realm, server.label)); this.applyPresentation();
        assignText(status, displayAlias ? `Created ${name} as ${displayAlias}.` : `Created ${name}.`);
        const latestSessions = this.inventory?.realms.find(realm => realm.name === server.realm)?.servers.find(item => item.label === server.label)?.sessions ?? [];
        const latestTarget = latestSessions.find(session => session.sessionId === createdID && session.name === name) ?? target;
        const createdSlot = this.creationPanel.querySelector<HTMLElement>(".session-create-open");
        if (createdSlot && latestTarget && (latestTarget.unified?.state === "open" || latestTarget.unified?.state === "adoptable")) {
          createdSlot.replaceChildren(this.createOpenAction(latestTarget, latestTarget.unified.state, status, () => latestTarget));
        }
        return;
      }
      // The response body carries a closed-set code, never broker text, so the
      // operator-facing wording lives here where it can be reviewed.
      assignText(status, createFailureMessage(await response.text().catch(() => ""), response.status));
    } catch (error) {
      if (error instanceof RequestTimeoutError) {
        // The session may exist: a lost reply says nothing about the outcome.
        assignText(status, `No reply from the server. Check the list for ${name} before you create it again.`);
        void this.refresh("mutation");
      } else assignText(status, "The request could not be completed.");
    } finally {
      this.gate.setMutating(false);
      this.creationBusy = false;
      submit.disabled = input.disabled = alias.disabled = false; this.createTarget.disabled = this.createTargets.size === 0;
    }
  }
  private offerCreatedAliasRetry(created: DashboardSession, displayAlias: string, input: HTMLInputElement, status: HTMLElement, reason = "Aliases are temporarily unavailable."): void {
    const retry = element("button", undefined, "Retry saving alias"); retry.type = "button";
    status.replaceChildren(element("span", undefined, `Created ${created.name}. The alias was not saved. ${reason}`), retry);
    retry.addEventListener("click", () => {
      if (this.creationBusy || !retry.isConnected) return;
      this.creationBusy = true; this.gate.setMutating(true);
      const controls = Array.from(this.creationPanel.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>("input,button,select"));
      for (const control of controls) control.disabled = true;
      void (async () => {
        try {
          await this.refresh("mutation");
          const target = this.inventory?.realms.flatMap(realm => realm.servers.flatMap(server => server.sessions)).find(session => session.draftScope === created.draftScope);
          if (!target) { status.textContent = `Created ${created.name}, but that session is no longer available. The alias was not applied to another session.`; return; }
          if (!target.aliases.some(alias => alias.displayAlias === displayAlias)) {
            const response = await saveAlias(undefined, target.handles.alias, displayAlias, this.fetcher);
            if (!response.ok) { this.offerCreatedAliasRetry(created, displayAlias, input, status, response.message); return; }
            await this.refresh("mutation");
          }
          input.value = ""; status.textContent = `Created ${created.name} as ${displayAlias}.`;
        } catch { this.offerCreatedAliasRetry(created, displayAlias, input, status); }
        finally {
          this.creationBusy = false; this.gate.setMutating(false);
          for (const control of controls) control.disabled = false;
          this.createTarget.disabled = this.createTargets.size === 0;
        }
      })();
    });
  }
  // Both thumbnails and the modal share one capture. Only an explicit refresh
  // replaces it; wide rows request their first capture when they become visible.
  private renderPreview(session: DashboardSession, currentSession = () => session, passive = true): { el: HTMLElement; rowButton: HTMLButtonElement; load: () => void; dispose: () => void } {
    const block = element("div", "session-preview");
    const header = element("div", "session-preview-header");
    const refresh = element("button", "session-preview-refresh", "↻");
    refresh.type = "button";
    refresh.title = `Refresh preview of ${session.name}`;
    refresh.setAttribute("aria-label", `Refresh preview of ${session.name}`);
    const meta = element("span", "session-preview-meta");
    header.append(element("span", "session-preview-title", "Output snapshot"), refresh);
    const thumbnail = element("button", "session-preview-thumbnail"); thumbnail.type = "button"; thumbnail.disabled = true;
    thumbnail.setAttribute("aria-label", `Enlarge output preview of ${session.name}`); thumbnail.setAttribute("aria-haspopup", "dialog");
    const screen = element("span", "session-preview-screen", "Loading preview…"); screen.setAttribute("aria-hidden", "true");
    thumbnail.append(screen, element("span", "session-preview-enlarge", "Expand ⤢"));
    const rowButton = element("button", "session-preview-row-button"); rowButton.type = "button";
    rowButton.setAttribute("aria-label", `Preview output of ${session.name}`); rowButton.setAttribute("aria-haspopup", "dialog"); rowButton.title = `Preview output of ${session.name}`;
    const rowScreen = element("span", "session-preview-screen session-preview-row-screen"); rowScreen.setAttribute("aria-hidden", "true");
    const rowLabel = element("span", "session-preview-row-label", "Preview");
    rowButton.append(rowScreen, dashboardIcon("preview"), rowLabel);
    const notice = element("output", "session-preview-notice"); notice.setAttribute("role", "status");
    block.append(header, thumbnail, meta, notice);
    let busy = false;
    let disposed = false;
    let preview: SessionPreview | undefined;
    let controller: AbortController | undefined;
    let dialog: HTMLDialogElement | undefined;
    let modalScreen: HTMLPreElement | undefined;
    let modalMeta: HTMLElement | undefined;
    let modalNotice: HTMLElement | undefined;
    let modalRefresh: HTMLButtonElement | undefined;
    const paint = (target: HTMLElement): void => {
      if (!preview) return;
      renderTrimmedTerminalPreview(target, preview, unifiedTheme(this.preferences.snapshot().preferences.theme));
    };
    const sync = (): void => {
      refresh.disabled = busy;
      if (modalRefresh) modalRefresh.disabled = busy;
      if (modalNotice) modalNotice.textContent = notice.textContent;
      thumbnail.disabled = !preview;
      rowButton.dataset.loaded = String(!!preview);
      rowButton.setAttribute("aria-busy", String(busy));
      refresh.setAttribute("aria-busy", String(busy));
      if (preview) { assignText(meta, formatPreviewMeta(preview)); if (modalMeta) assignText(modalMeta, formatPreviewMeta(preview)); }
    };
    const DASHBOARD_PREVIEW_REVALIDATE_MS = 15_000;
    const load = (force = false, silent = false): Promise<void> => {
      if (busy || disposed || this.destroyed || !block.isConnected || preview && !force) return Promise.resolve();
      const target = currentSession();
      if (!force) {
        const shared = getCachedSessionPreview(target, SLEEP_PREVIEW_STALE_MS);
        if (shared) {
          preview = shared.preview;
          this.previewSnapshots.set(session.draftScope, shared.preview);
          paint(screen); paint(rowScreen); if (modalScreen) paint(modalScreen);
          sync();
          if (Date.now() - shared.fetchedAt > DASHBOARD_PREVIEW_REVALIDATE_MS) {
            void load(true, true);
          }
          return Promise.resolve();
        }
      }
      busy = true;
      if (!silent) {
        notice.textContent = "";
        sync();
      }
      controller = new AbortController();
      return (async () => {
        try {
          const response = await this.fetcher(previewRequestPath(target), { cache: "no-store", credentials: "same-origin", signal: controller!.signal });
          if (disposed || !block.isConnected || this.destroyed) return;
          if (!response.ok) {
            if (!silent) {
              const message = previewFailureMessage(await response.text().catch(() => ""), response.status);
              assignText(notice, message); if (!preview) { assignText(screen, "Preview unavailable"); if (modalScreen) assignText(modalScreen, "Preview unavailable"); }
            }
            return;
          }
          const next = parsePreview(await response.json());
          if (disposed || !block.isConnected || this.destroyed) return;
          putCachedSessionPreview(target, next);
          const changed = JSON.stringify([preview?.rows, preview?.ansiRows]) !== JSON.stringify([next.rows, next.ansiRows]);
          preview = next;
          this.previewSnapshots.set(session.draftScope, next);
          for (const listener of this.previewSnapshotListeners.get(session.draftScope) ?? []) if (listener !== onSnapshot) listener(next);
          if (changed) { paint(screen); paint(rowScreen); if (modalScreen) paint(modalScreen); }
        } catch {
          if (!disposed && !silent) { assignText(notice, "The preview could not be loaded. Use its Refresh button to retry."); if (!preview) { assignText(screen, "Preview unavailable"); if (modalScreen) assignText(modalScreen, "Preview unavailable"); } }
        } finally {
          busy = false; sync();
        }
      })();
    };
    refresh.addEventListener("click", () => void load(true));
    const enlarge = (trigger: HTMLButtonElement): void => {
      if (disposed || !block.isConnected) return;
      this.previewDialog?.close();
      dialog = element("dialog", "session-preview-dialog"); this.previewDialog = dialog;
      const heading = element("div", "dashboard-panel-heading");
      const name = element("h2", undefined, `Output · ${currentSession().aliases[0]?.displayAlias || currentSession().name}`); name.id = `preview-title-${this.sessionNodes.size}-${Date.now()}`;
      const close = element("button", "dashboard-icon-button", "×"); close.type = "button"; close.setAttribute("aria-label", "Close output preview");
      close.addEventListener("click", () => dialog?.close()); heading.append(name, close);
      dialog.setAttribute("aria-labelledby", name.id);
      modalScreen = element("pre", "session-preview-screen"); modalScreen.tabIndex = 0; modalScreen.setAttribute("aria-label", `Output snapshot of ${currentSession().name}`);
      if (!preview) modalScreen.textContent = "Loading preview…";
      modalMeta = element("p", "session-preview-meta");
      modalNotice = element("output", "session-preview-notice"); modalNotice.setAttribute("role", "status");
      modalRefresh = element("button", "session-preview-refresh", "↻ Refresh preview"); modalRefresh.type = "button"; modalRefresh.addEventListener("click", () => void load(true));
      const modalActions = element("div", "session-preview-dialog-actions");
      modalActions.append(modalRefresh);
      const previewSession = currentSession();
      if (previewSession.unified?.state === "open" || previewSession.unified?.state === "adoptable") {
        modalActions.append(this.createOpenAction(previewSession, previewSession.unified.state, modalNotice, currentSession));
      }
      const footer = element("div", "session-preview-dialog-footer"); footer.append(modalMeta, modalActions);
      const explanation = element("p", "session-preview-explanation", "A snapshot of recent output. It stays still until you refresh it.");
      dialog.append(heading, modalScreen, explanation, footer, modalNotice);
      dialog.addEventListener("click", event => {
        if (event.target !== dialog || !dialog) return;
        const bounds = dialog.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
      });
      const opened = dialog;
      opened.addEventListener("close", () => {
        opened.remove(); if (this.previewDialog === opened) this.previewDialog = undefined;
        if (dialog === opened) { dialog = undefined; modalScreen = undefined; modalMeta = undefined; modalNotice = undefined; modalRefresh = undefined; }
        if (trigger.isConnected && !disposed && !this.previewDialog) trigger.focus({ preventScroll: true });
      });
      this.root.append(dialog); dialog.showModal(); paint(modalScreen); sync(); close.focus();
      void load();
    };
    thumbnail.addEventListener("click", () => enlarge(thumbnail));
    rowButton.addEventListener("click", () => enlarge(rowButton));
    const onSnapshot = (next: SessionPreview): void => {
      if (disposed) return;
      preview = next; paint(screen); paint(rowScreen); if (modalScreen) paint(modalScreen); sync();
    };
    let listeners = this.previewSnapshotListeners.get(session.draftScope);
    if (!listeners) { listeners = new Set(); this.previewSnapshotListeners.set(session.draftScope, listeners); }
    listeners.add(onSnapshot);
    const cached = this.previewSnapshots.get(session.draftScope) ?? getCachedSessionPreview(currentSession(), SLEEP_PREVIEW_STALE_MS)?.preview; if (cached) onSnapshot(cached);
    let staggerTimer: number | undefined;
    let resolveStagger: (() => void) | undefined;
    const passiveCapture = passive && this.host.kind === "page";
    const observer = new IntersectionObserver(entries => {
      if (this.suspended || !entries.some(entry => entry.isIntersecting) || document.visibilityState !== "visible") return;
      observer.disconnect();
      this.previewQueue = this.previewQueue.then(async () => {
        if (disposed || this.destroyed || this.suspended || preview) return;
        const bounds = rowScreen.getBoundingClientRect();
        if (document.visibilityState !== "visible" || !bounds.width || bounds.bottom < 0 || bounds.top > window.innerHeight) { observer.observe(rowScreen); return; }
        // One passive capture at a time, and below the server's two-per-second
        // budget: on a slow link, captures never pile up behind each other.
        const stagger = new Promise<void>(resolve => {
          resolveStagger = resolve;
          staggerTimer = window.setTimeout(() => { staggerTimer = undefined; resolveStagger = undefined; resolve(); }, 550);
        });
        await Promise.all([load(), stagger]);
      });
    });
    if (passiveCapture && !this.suspended) observer.observe(rowScreen);
    const resumeObservation = (): void => {
      if (passiveCapture && !this.suspended && document.visibilityState === "visible" && !disposed && !preview) { observer.unobserve(rowScreen); observer.observe(rowScreen); }
    };
    const visibilityControl = Object.freeze({
      suspend: () => { observer.disconnect(); },
      resume: resumeObservation,
    });
    this.previewVisibilityControls.add(visibilityControl);
    document.addEventListener("visibilitychange", resumeObservation);
    let theme = this.preferences.snapshot().preferences.theme;
    const paletteSubscription = this.preferences.subscribe(snapshot => {
      if (snapshot.preferences.theme !== theme) { theme = snapshot.preferences.theme; if (preview) { paint(screen); paint(rowScreen); if (modalScreen) paint(modalScreen); } }
    });
    const dispose = (): void => {
      disposed = true;
      if (staggerTimer !== undefined) { window.clearTimeout(staggerTimer); staggerTimer = undefined; }
      resolveStagger?.(); resolveStagger = undefined;
      this.previewVisibilityControls.delete(visibilityControl);
      observer.disconnect();
      listeners?.delete(onSnapshot);
      if (!listeners?.size) this.previewSnapshotListeners.delete(session.draftScope);
      document.removeEventListener("visibilitychange", resumeObservation);
      paletteSubscription.dispose();
      controller?.abort();
      dialog?.close();
      dialog?.remove();
    };
    return { el: block, rowButton, load, dispose };
  }
  private renderSession(session: DashboardSession, cache = this.sessionNodes, prefix = ""): HTMLElement {
    const existing = cache.get(session.draftScope);
    if (existing) { existing.update(session); return existing.el; }
    const article = element("article", "session-card");
    const domId = ++this.nextSessionDOMId;
    article.id = `dashboard-session-card-${domId}`;
    article.dataset.sessionScope = session.draftScope; article.dataset.sessionInstance = prefix ? "recent" : "main";
    const sessionKey = prefix + sessionStateKey(session);
    const expanded = this.expandedSessions.has(sessionKey);
    const row = element("div", "session-row");
    const disclosure = element("button", "session-disclosure"); disclosure.append(dashboardIcon("info"));
    disclosure.type = "button";
    disclosure.setAttribute("aria-label", `Session information for ${session.name}`); disclosure.title = "Session information";
    disclosure.setAttribute("aria-expanded", String(expanded));
    const title = element("div", "session-title");
    const agentMonogram = element("span", "agent-monogram session-agent-monogram");
    agentMonogram.hidden = true;
    const name = element("h4", "session-name", session.name); name.title = session.name;
    const alias = element("span", "alias-badge");
    const agentScopePill = element("span", "dashboard-pill session-agent-scope-pill");
    agentScopePill.hidden = true;
    const recreatedBadge = element("span", "session-recreated-badge", "Recreated");
    recreatedBadge.title = "Started again with a new session identity since you last opened it";
    recreatedBadge.hidden = true;
    const editAlias = element("button", "session-alias-edit dashboard-icon-button"); editAlias.type = "button"; editAlias.append(dashboardIcon("edit"));
    editAlias.setAttribute("aria-label", `Edit alias for ${session.name}`); editAlias.title = "Edit alias"; editAlias.setAttribute("aria-haspopup", "dialog");
    const names = element("div", "session-names"); names.append(agentMonogram, name, alias, agentScopePill, recreatedBadge, editAlias);
    const agentBadges = element("div", "session-agent-badges");
    agentBadges.hidden = true;
    const metadata = element("span", "session-metadata"); metadata.title = SESSION_METADATA_HELP;
    title.append(names, agentBadges);
    const unifiedStatus = element("span", "session-unified-status");
    unifiedStatus.setAttribute("role", "status");
    const open = element("div", "session-actions session-open");
    row.append(title, metadata, unifiedStatus);
    const detail = element("div", "session-detail");
    detail.hidden = !expanded;
    const facts = element("dl", "session-facts");
    const sessionAgentsSection = element("section", "session-agents");
    sessionAgentsSection.hidden = true;
    const editors = element("div", "alias-editors");
    const aliasDialog = element("dialog", "session-alias-dialog");
    const aliasHeading = element("h2", undefined, `Alias for ${session.name}`); aliasHeading.id = `alias-heading-${domId}`;
    aliasDialog.setAttribute("aria-labelledby", aliasHeading.id);
    const closeAlias = element("button", "dashboard-icon-button", "×"); closeAlias.type = "button"; closeAlias.setAttribute("aria-label", "Close alias editor");
    const aliasHeader = element("div", "dashboard-panel-heading"); aliasHeader.append(aliasHeading, closeAlias);
    aliasDialog.append(aliasHeader, element("p", "session-alias-help", "A display name shared across your devices. The tmux session name stays the same."), editors);
    closeAlias.addEventListener("click", () => aliasDialog.close());
    editAlias.addEventListener("click", () => { aliasDialog.showModal(); editors.querySelector("input")?.focus(); });
    aliasDialog.addEventListener("close", () => { if (editAlias.isConnected) editAlias.focus({ preventScroll: true }); });
    const preview = this.renderPreview(session, () => session, cache === this.sessionNodes);
    const history = element("p", "session-history-origin");
    const pin = this.createFavoriteButton(() => session);
    const detailRefBar = element("div", "session-ref-actions");
    const detailRefStatus = element("output", "session-ref-status");
    detailRefStatus.setAttribute("role", "status");
    const refButtonTimers = new Map<HTMLElement, ReturnType<typeof setTimeout>>();
    let detailStatusTimer: ReturnType<typeof setTimeout> | undefined;
    const clearRefTimers = (): void => {
      for (const timer of refButtonTimers.values()) clearTimeout(timer);
      refButtonTimers.clear();
      if (detailStatusTimer !== undefined) { clearTimeout(detailStatusTimer); detailStatusTimer = undefined; }
    };
    const flashRefFeedback = (msg: string, ok: boolean, target?: HTMLElement): void => {
      if (detailStatusTimer !== undefined) { clearTimeout(detailStatusTimer); detailStatusTimer = undefined; }
      assignText(detailRefStatus, msg);
      detailStatusTimer = setTimeout(() => { assignText(detailRefStatus, ""); detailStatusTimer = undefined; }, 1800);
      if (target) {
        const prevTimer = refButtonTimers.get(target);
        if (prevTimer !== undefined) clearTimeout(prevTimer);
        const labelSpan = target.querySelector<HTMLElement>(".session-ref-btn__label");
        const orig = target.dataset.origLabel ?? (labelSpan ? labelSpan.textContent : target.textContent) ?? "";
        target.dataset.origLabel = orig;
        target.dataset.feedback = ok ? "ok" : "err";
        if (labelSpan) assignText(labelSpan, msg);
        else assignText(target, msg);
        refButtonTimers.set(target, setTimeout(() => {
          if (labelSpan) assignText(labelSpan, orig);
          else assignText(target, orig);
          delete target.dataset.feedback;
          refButtonTimers.delete(target);
        }, 1800));
      }
    };
    const makeRefButton = (
      kind: "insert" | "copy",
      labelText: string,
      actionKey: string,
      titleText: string,
      onClick: (btn: HTMLButtonElement) => void,
      extraClass?: string,
    ): HTMLButtonElement => {
      const btn = element("button", extraClass ? `session-ref-btn ${extraClass}` : "session-ref-btn");
      btn.type = "button";
      btn.dataset.refAction = actionKey;
      btn.title = titleText;
      btn.setAttribute("aria-label", labelText);
      btn.append(kind === "insert" ? insertIcon() : copyIcon(), element("span", "session-ref-btn__label", labelText));
      btn.addEventListener("click", () => onClick(btn));
      return btn;
    };
    const secondaryActions = element("div", "session-secondary-actions"); secondaryActions.append(preview.rowButton, pin, disclosure);
    const rowActions = element("div", "session-row-actions"); rowActions.append(secondaryActions, open); row.append(rowActions);
    const info = element("section", "session-information");
    const infoHeading = element("h3", undefined, "Session information"); infoHeading.id = `session-info-${domId}`;
    const agentEditor = element("form", "session-agent-editor");
    const roleLabel = element("label", undefined, "Role (optional)");
    const roleInput = element("input"); roleInput.name = "role"; roleInput.type = "text"; roleInput.maxLength = 64; roleInput.autocomplete = "off";
    roleInput.placeholder = "e.g. api-server, tests";
    roleLabel.append(roleInput);
    const noteLabel = element("label", undefined, "Note (optional)");
    const noteInput = element("input"); noteInput.name = "note"; noteInput.type = "text"; noteInput.maxLength = 512; noteInput.autocomplete = "off";
    noteInput.placeholder = "Context for you or agents";
    noteLabel.append(noteInput);
    const protectLabel = element("label", "dashboard-check");
    const protectInput = element("input"); protectInput.name = "protected"; protectInput.type = "checkbox";
    protectLabel.append(protectInput, element("span", undefined, "Protect from agents (read-only)"));
    const saveAgentMeta = element("button", undefined, "Save notes"); saveAgentMeta.type = "submit";
    const agentMetaStatus = element("output", "session-agent-status"); agentMetaStatus.setAttribute("role", "status"); agentMetaStatus.setAttribute("aria-live", "polite");
    const agentMetaActions = element("div", "session-agent-editor-actions"); agentMetaActions.append(saveAgentMeta, agentMetaStatus);
    agentEditor.append(roleLabel, noteLabel, protectLabel, agentMetaActions);
    agentEditor.addEventListener("submit", (event) => {
      event.preventDefault();
      void this.saveSessionMetadata(session, roleInput, noteInput, protectInput, saveAgentMeta, agentMetaStatus);
    });
    const detailRefButtons: HTMLElement[] = [];
    if (this.host.kind === "overlay" && this.host.onInsertReference) {
      detailRefButtons.push(makeRefButton(
        "insert",
        "Insert ref",
        "insert",
        "Stage a structured reference to this session in the active Control terminal's Composer",
        (btn) => {
          if (this.host.kind !== "overlay" || !this.host.onInsertReference || btn.dataset.busy === "true") return;
          const capturedTarget = this.host.getInsertTarget?.();
          const expectedScope = capturedTarget?.scope;
          if (!expectedScope) {
            flashRefFeedback(this.insertDisabledMessage(), false, btn);
            return;
          }
          const destRealm = capturedTarget?.realm ?? this.host.activeRealm?.() ?? session.realm;
          const crossRealm = destRealm !== session.realm;
          const fallback = formatAgentHandoffBlock(
            session,
            this.workspaceNamesForSession(session),
            crossRealm ? { crossRealm: true, omitCwd: true } : undefined,
          );
          const handle = session.agent?.handle;
          if (!handle) {
            const outcome = this.host.onInsertReference(fallback, session, undefined, expectedScope);
            const ok = isAgentRefInsertOk(outcome);
            flashRefFeedback(ok ? "Inserted" : describeAgentRefInsertFailure(outcome, "Select an active Control pane"), ok, btn);
            return;
          }
          let allowCrossRealm = false;
          if (crossRealm) {
            if (!capturedTarget?.source) {
              const outcome = this.host.onInsertReference(fallback, session, undefined, expectedScope);
              const ok = isAgentRefInsertOk(outcome);
              flashRefFeedback(ok ? "Cross-realm file skipped — inserted handle" : describeAgentRefInsertFailure(outcome, "Select an active Control pane"), ok, btn);
              return;
            }
            if (typeof window !== "undefined" && typeof window.confirm === "function") {
              allowCrossRealm = window.confirm(
                `Stage agent reference ${handle} from realm "${session.realm}" into realm "${destRealm}"? Launch paths are omitted across realms.`,
              );
            }
            if (!allowCrossRealm) {
              this.announceTransientStatus("Cross-realm staging cancelled");
              return;
            }
          }
          btn.dataset.busy = "true";
          btn.setAttribute("aria-disabled", "true");
          const matOpts = capturedTarget?.source
            ? { destinationSource: capturedTarget.source, allowCrossRealm, fetcher: this.fetcher }
            : { fetcher: this.fetcher };
          void materializeAgentRef(handle, matOpts).then((res) => {
            delete btn.dataset.busy;
            this.syncInsertButton(btn);
            if (this.host.kind !== "overlay" || !this.host.onInsertReference) return;
            if (res.ok) {
              const outcome = this.host.onInsertReference(res.text, session, undefined, expectedScope);
              const ok = isAgentRefInsertOk(outcome);
              flashRefFeedback(ok ? (res.fileStaged ? "Inserted" : "Inserted handle") : describeAgentRefInsertFailure(outcome), ok, btn);
            } else if (res.kind === "not_found" || res.kind === "forbidden" || res.kind === "cross_realm_confirmation_required") {
              flashRefFeedback(res.message, false, btn);
            } else {
              const outcome = this.host.onInsertReference(fallback, session, undefined, expectedScope);
              const ok = isAgentRefInsertOk(outcome);
              flashRefFeedback(ok ? "Inserted handle" : describeAgentRefInsertFailure(outcome), ok, btn);
            }
          });
        },
        "session-ref-btn--primary",
      ));
      this.syncInsertButton(detailRefButtons[0] as HTMLButtonElement);
    }
    detailRefButtons.push(
      makeRefButton(
        "copy",
        "Copy ref",
        "copy-ref",
        "Copy structured handoff reference for pasting into any agent",
        (btn) => {
          void copyAgentRefWithMaterialization({
            handle: session.agent?.handle,
            fallbackText: formatAgentHandoffBlock(session, this.workspaceNamesForSession(session)),
            mode: "ref",
            fetcher: this.fetcher,
          }).then((outcome) => {
            flashRefFeedback(outcome.message, outcome.state !== "err", btn);
          });
        },
      ),
      makeRefButton(
        "copy",
        "Copy JSON",
        "copy-json",
        "Copy on-demand machine-readable JSON descriptor",
        (btn) => {
          void copyAgentRefWithMaterialization({
            handle: session.agent?.handle,
            fallbackText: buildAgentDescriptorJSON(session, this.workspaceNamesForSession(session)),
            mode: "json",
            fetcher: this.fetcher,
          }).then((outcome) => {
            flashRefFeedback(outcome.message, outcome.state !== "err", btn);
          });
        },
      ),
    );
    const copyIdBtn = makeRefButton(
      "copy",
      "Copy ID",
      "copy-id",
      "Copy full conversation ID",
      (btn) => {
        const id = session.agent?.id;
        if (!id) return;
        void copyTextDeviceLocal(id).then((ok) => {
          flashRefFeedback(ok ? "Copied ID" : "Copy failed", ok, btn);
        });
      },
    );
    copyIdBtn.hidden = true;
    detailRefButtons.push(copyIdBtn);
    detailRefBar.append(...detailRefButtons, detailRefStatus);
    const quickAgentBar = element("div", "session-ref-actions session-quick-agent-actions");
    quickAgentBar.hidden = true;
    if (this.host.kind === "overlay" && this.host.onLaunchEphemeralAgent) {
      const launchAgent = this.host.onLaunchEphemeralAgent;
      const labelEl = element("span", "session-ref-status", "Quick agent here:");
      quickAgentBar.append(labelEl);
      for (const provider of EPHEMERAL_LAUNCH_PROVIDERS) {
        const desc = agentProviderDescriptor(provider);
        const btn = element("button", "session-ref-btn agent-ref-btn");
        btn.type = "button";
        btn.dataset.quickAgentProvider = provider;
        btn.textContent = `${desc.monogram} ${desc.label}`;
        btn.addEventListener("click", () => {
          if (btn.dataset.busy === "true") return;
          btn.dataset.busy = "true";
          const expectedCwd = resolvablePanePath(session);
          void launchAgent({
            provider,
            mode: "based_on_live",
            realm: session.realm,
            server: session.server,
            sourceAliasHandle: session.handles.alias,
            ...(expectedCwd ? { expectedCwd } : {}),
          }).then((outcome) => {
            delete btn.dataset.busy;
            if (this.destroyed) return;
            if (outcome === "unavailable") {
              flashRefFeedback(`Quick shell is unavailable in ${session.realm}`, false, btn);
            }
          }).catch(() => {
            delete btn.dataset.busy;
          });
        });
        quickAgentBar.append(btn);
      }
    }
    info.setAttribute("aria-labelledby", infoHeading.id); info.append(infoHeading, detailRefBar, quickAgentBar, facts, sessionAgentsSection, agentEditor, history);
    detail.id = `session-detail-${domId}`; disclosure.setAttribute("aria-controls", detail.id);
    detail.append(info, preview.el);
    let aliasVersion = ""; let actionVersion = ""; let agentMetaVersion = ""; let agentBadgeVersion = "";
    let baseUnifiedStatus = ""; let renderedFavError = "";
    const update = (next: DashboardSession): void => {
      if (article.dataset.openPending === "true") return;
      session = next;
      const nowMs = Date.now();
      const wsNames = this.workspaceNamesForSession(session);
      const visibleAgent = isAgentOccupantEnabled(session.agent, this.agentPrefs) ? session.agent : undefined;
      const agentAlias = visibleAgent?.alias?.trim() || "";
      const sessionAlias = session.aliases[0]?.displayAlias || "";
      const primaryLabel = agentAlias || sessionAlias || session.name;
      name.textContent = primaryLabel; name.title = visibleAgent ? formatAgentTooltip(session, wsNames, nowMs) : name.textContent;
      editAlias.setAttribute("aria-label", `Edit alias for ${session.name}`);
      editAlias.title = agentAlias
        ? `Edit terminal alias for ${session.name} (agent alias is edited in Agents)`
        : `Edit alias for ${session.name}`;
      disclosure.setAttribute("aria-label", `Session information for ${session.name}`);
      aliasHeading.textContent = `Alias for ${session.name}`;
      alias.className = "session-tmux-name";
      const secondaryParts: string[] = [];
      if (agentAlias && sessionAlias && sessionAlias !== agentAlias && sessionAlias !== session.name) {
        secondaryParts.push(sessionAlias);
      }
      if (primaryLabel !== session.name) secondaryParts.push(session.name);
      alias.textContent = secondaryParts.join(" · "); alias.title = alias.textContent; alias.hidden = !alias.textContent;
      const showRecreated = (prefix === "recent:" || this.listMode === "recent") && this.recentRecreated.has(session.draftScope);
      recreatedBadge.hidden = !showRecreated;

      // Agent monogram badge + rich hover/focus tooltip (on ALL views when enabled).
      const stateInfo = visibleAgent ? presentAgentState(visibleAgent, nowMs, session.outputActivity) : undefined;
      if (visibleAgent && stateInfo) {
        const provider = agentProviderDescriptor(visibleAgent.kind);
        const tooltip = formatAgentTooltip(session, wsNames, nowMs);
        agentMonogram.hidden = false;
        agentMonogram.textContent = provider.monogram;
        agentMonogram.setAttribute("role", "img");
        agentMonogram.dataset.agentTone = stateInfo.tone;
        agentMonogram.title = tooltip;
        agentMonogram.setAttribute("aria-label", `${provider.label} · ${stateInfo.label}${stateInfo.ageLabel ? ` (${stateInfo.ageLabel})` : ""}`);
        article.dataset.hasAgent = "true";
        article.dataset.agentKind = visibleAgent.kind;
      } else {
        agentMonogram.hidden = true;
        agentMonogram.removeAttribute("role");
        delete article.dataset.hasAgent;
        delete article.dataset.agentKind;
      }

      if (isSubagentRole(visibleAgent?.role)) {
        agentScopePill.textContent = agentRoleLabel(visibleAgent?.role);
        agentScopePill.hidden = false;
      } else {
        agentScopePill.hidden = true;
      }

      copyIdBtn.hidden = !visibleAgent?.id;
      if (visibleAgent?.id) {
        copyIdBtn.title = `Copy full conversation ID: ${visibleAgent.id}`;
        copyIdBtn.setAttribute("aria-label", `Copy conversation ID ${visibleAgent.id}`);
      }
      if (this.host.kind === "overlay" && this.host.onLaunchEphemeralAgent && this.agentPrefs.enabled) {
        let visibleCount = 0;
        const offered = ephemeralLaunchProviders(this.agentPrefs);
        for (const btn of Array.from(quickAgentBar.querySelectorAll<HTMLButtonElement>("button[data-quick-agent-provider]"))) {
          const prov = btn.dataset.quickAgentProvider as EphemeralLaunchProvider | undefined;
          const show = Boolean(prov && offered.includes(prov));
          btn.hidden = !show;
          if (show && prov) {
            visibleCount += 1;
            const cmd = effectiveAgentLaunchCommand(this.agentPrefs, prov);
            btn.title = `Start ${agentProviderDescriptor(prov).label} (${cmd}) in a new Quick Shell in ${session.panePath ?? `${session.name}'s directory`}`;
          }
        }
        quickAgentBar.hidden = visibleCount === 0;
      } else {
        quickAgentBar.hidden = true;
      }

      if (!detail.hidden) {
        this.ensureTerminalAgentsLoaded(session, sessionAgentsSection);
      }

      const nextBadgeKey = JSON.stringify([session.role ?? "", !!session.protected, session.agentActive?.agentId ?? "", !!session.humanPaused, visibleAgent?.role ?? ""]);
      if (nextBadgeKey !== agentBadgeVersion) {
        agentBadgeVersion = nextBadgeKey;
        const badges: HTMLElement[] = [];
        if (visibleAgent?.role && !isSubagentRole(visibleAgent.role)) {
          badges.push(element("span", "session-agent-badge session-agent-badge--scope", agentRoleLabel(visibleAgent.role)));
        }
        if (session.role) badges.push(element("span", "session-agent-badge", session.role));
        if (session.protected) badges.push(element("span", "session-agent-badge session-agent-badge--protected", "Protected"));
        if (session.agentActive) {
          const apiBadge = element("span", "session-agent-badge session-agent-badge--active", `API input · ${session.agentActive.agentId}`);
          apiBadge.title = "Recent input sent via Persea's agent API";
          badges.push(apiBadge);
          const takeoverBtn = element("button", "session-takeover-btn", "Take over");
          takeoverBtn.type = "button";
          takeoverBtn.addEventListener("click", () => void this.triggerAgentTakeover(session, false, takeoverBtn));
          badges.push(takeoverBtn);
        } else if (session.humanPaused) {
          badges.push(element("span", "session-agent-badge session-agent-badge--paused", "API input paused"));
          const resumeBtn = element("button", "session-takeover-btn", "Resume API");
          resumeBtn.type = "button";
          resumeBtn.addEventListener("click", () => void this.triggerAgentTakeover(session, true, resumeBtn));
          badges.push(resumeBtn);
        }
        agentBadges.replaceChildren(...badges);
        agentBadges.hidden = badges.length === 0;
      }
      updateSessionMetadata(metadata, session);
      const pinned = this.isFavorite(session.draftScope);
      article.dataset.pinned = String(pinned);
      this.updateFavoriteButton(pin, session);
      const rows: Array<[string, string]> = [
        ["Session", session.name],
        ["tmux ID", session.sessionId],
        ["Identity", `${session.realm} · UID ${session.uid} · ${session.server}`],
        ...(visibleAgent ? [
          ["Agent", `${agentProviderDescriptor(visibleAgent.kind).label}${visibleAgent.role ? ` (${agentRoleLabel(visibleAgent.role)})` : ""} · ${presentAgentState(visibleAgent).label}`] as [string, string],
          ...(visibleAgent.id ? [["Agent session ID", visibleAgent.id] as [string, string]] : []),
          ...(visibleAgent.launchCwd ? [["Agent launch dir", visibleAgent.launchCwd] as [string, string]] : []),
        ] : []),
        ...(wsNames.length > 0 ? [["Workspaces", wsNames.join(", ")] as [string, string]] : []),
        ["Size", `${session.width} × ${session.height}`],
        ["Attached clients", String(session.attached)],
        ...(session.paneCommand ? [["Command", session.paneCommand] as [string, string]] : []),
        ...(session.panePath ? [["Directory", session.panePath] as [string, string]] : []),
        ["Last output", session.outputActivity ? formatActivity(session.outputActivity) : "Unknown"],
        ["Last interaction", session.activity ? formatActivity(session.activity) : "Unknown"],
      ];
      facts.replaceChildren(...rows.flatMap(([term, fact]) => [element("dt", undefined, term), element("dd", undefined, fact)]));
      const nextAgentMetaKey = JSON.stringify([session.role ?? "", session.note ?? "", !!session.protected]);
      if (nextAgentMetaKey !== agentMetaVersion && !hasDraft(agentEditor) && !agentEditor.contains(document.activeElement)) {
        agentMetaVersion = nextAgentMetaKey;
        roleInput.value = roleInput.defaultValue = session.role ?? "";
        noteInput.value = noteInput.defaultValue = session.note ?? "";
        protectInput.checked = protectInput.defaultChecked = !!session.protected;
      }
      history.hidden = session.unified?.state !== "open" || session.unified.origin !== "reconstructed";
      history.textContent = "Earlier output was imported from tmux when browser access began. The scrollback choice sets the import limit for newly enabled sessions and the number of rows retained in the browser. Previously discarded output cannot be recovered by increasing it. New output is recorded as it arrives.";
      const nextAliases = JSON.stringify(session.aliases);
      const reloadAlias = editors.querySelector('[data-reload="true"]') !== null;
      if ((nextAliases !== aliasVersion || reloadAlias) && (reloadAlias || (!hasDraft(editors) && (!editors.contains(document.activeElement) || editors.querySelector('[data-saved="true"]'))))) {
        aliasVersion = nextAliases;
        for (const oldForm of Array.from(editors.querySelectorAll("form"))) oldForm.replaceChildren();
        editors.replaceChildren(this.renderAliasEditor(session, session.aliases[0], () => session));
      }
      const overlayActionKey = this.host.kind === "overlay"
        ? (this.host.activeSessionScopes().has(session.draftScope) ? "focus" : (this.host.canAddSessionPane(session) ? "add" : "open"))
        : "page";
      const nextActions = JSON.stringify([session.unified ?? null, overlayActionKey]);
      if (nextActions !== actionVersion) {
        const hadFocus = open.contains(document.activeElement);
        actionVersion = nextActions; open.replaceChildren(); unifiedStatus.textContent = "";
        if (session.unified) this.renderUnifiedPrimary(session, session.unified, open, unifiedStatus, () => session);
        if (!session.unified) unifiedStatus.textContent = "Browser access is unavailable for this session.";
        baseUnifiedStatus = unifiedStatus.textContent ?? "";
        renderedFavError = "";
        if (hadFocus) (open.querySelector<HTMLElement>(".session-open-action") ?? disclosure).focus({ preventScroll: true });
      }
      if (overlayActionKey === "focus") article.dataset.inActiveWorkspace = "true";
      else delete article.dataset.inActiveWorkspace;
      const favError = this.favoriteCardErrors.get(session.draftScope) ?? "";
      if (favError !== renderedFavError) {
        renderedFavError = favError;
        const combined = favError ? (baseUnifiedStatus ? `${baseUnifiedStatus} · ${favError}` : favError) : baseUnifiedStatus;
        assignText(unifiedStatus, combined);
        if (combined) {
          unifiedStatus.title = combined;
          unifiedStatus.setAttribute("aria-label", combined);
        } else {
          unifiedStatus.removeAttribute("title");
          unifiedStatus.removeAttribute("aria-label");
        }
        if (favError) unifiedStatus.dataset.favoriteError = "true";
        else delete unifiedStatus.dataset.favoriteError;
      }
      const primary = open.querySelector<HTMLAnchorElement>("a.action-unified-open");
      if (primary) primary.href = unifiedAdoptURL(window.location.href, session, this.scrollbackRows);
      const adoptLink = open.querySelector<HTMLAnchorElement>("a.action-unified-adopt");
      if (adoptLink) adoptLink.href = unifiedAdoptURL(window.location.href, session, this.scrollbackRows);
      const action = open.querySelector<HTMLElement>(".session-open-action");
      if (action && !action.classList.contains("action-overlay-focus")) {
        const label = this.host.kind === "overlay" ? `Open ${session.name} full screen` : `Open ${session.name}`;
        action.title = label; action.setAttribute("aria-label", label);
      }
    };
    editors.addEventListener("focusout", () => queueMicrotask(() => { if (article.isConnected) update(session); }));
    agentEditor.addEventListener("focusout", () => queueMicrotask(() => { if (article.isConnected) update(session); }));
    if (expanded) queueMicrotask(() => { preview.load(); this.ensureTerminalAgentsLoaded(session, sessionAgentsSection); });
    disclosure.addEventListener("click", () => {
      const next = !this.expandedSessions.has(sessionKey);
      if (next) this.expandedSessions.add(sessionKey); else this.expandedSessions.delete(sessionKey);
      detail.hidden = !next;
      disclosure.setAttribute("aria-expanded", String(next));
      if (next) {
        preview.load();
        this.ensureTerminalAgentsLoaded(session, sessionAgentsSection);
      }
    });
    article.append(row, detail, aliasDialog);
    update(session);
    // The row cache owns the disposer: a removed row is disposed and dropped
    // with its cache entry, and destroy() disposes the rows still cached.
    const dispose = (): void => {
      clearRefTimers();
      preview.dispose();
      aliasDialog.close();
      // Detach form inputs before dropping the dialog so Chromium's AutofillAgent
      // holding the last-edited input cannot keep this detached card alive.
      for (const form of Array.from(editors.querySelectorAll("form"))) form.replaceChildren();
      editors.replaceChildren();
      aliasDialog.replaceChildren();
      aliasDialog.remove();
    };
    cache.set(session.draftScope, { el: article, update, dispose, current: () => session });
    return article;
  }
  // The row's ONE primary action when the broker projects a unified state:
  // open navigates same-tab with the row's minted control handle, adoptable
  // adopts then opens in the same tab, and
  // blocked states render their reason as row text — never a dead button.
  private renderUnifiedPrimary(session: DashboardSession, unified: UnifiedSessionProjection, open: HTMLElement, status: HTMLElement, currentSession = () => session): void {
    if (unified.state === "open" || unified.state === "adoptable") {
      if (this.host.kind === "overlay") {
        const host = this.host;
        if (host.activeSessionScopes().has(session.draftScope)) {
          const focusBtn = element("button", "action session-overlay-ws-btn action-overlay-focus", "Focus pane");
          focusBtn.type = "button";
          focusBtn.dataset.overlayAction = "focus";
          focusBtn.title = `Focus ${session.name} in this workspace`;
          focusBtn.setAttribute("aria-label", `Focus ${session.name} in this workspace`);
          focusBtn.addEventListener("click", () => {
            if (host.onFocusActiveSession(currentSession())) host.onClose();
          });
          open.append(focusBtn);
        } else if (host.canAddSessionPane(session)) {
          const addBtn = element("button", "action session-overlay-ws-btn session-overlay-add", "+ Add pane");
          addBtn.type = "button";
          addBtn.dataset.overlayAction = "add";
          addBtn.title = `Add ${session.name} as a pane in this workspace`;
          addBtn.setAttribute("aria-label", `Add ${session.name} as a pane in this workspace`);
          addBtn.addEventListener("click", () => {
            if (host.onAddSessionPane(currentSession())) host.onClose();
          });
          open.append(addBtn);
        } else {
          const spacer = element("span", "session-overlay-ws-spacer");
          spacer.setAttribute("aria-hidden", "true");
          open.append(spacer);
        }
      }
      open.append(this.createOpenAction(session, unified.state, status, currentSession));
      if (unified.state === "open" && unified.detail === "rotation_deferred_alt_screen") {
        const reason = "Journal rotation is deferred while a full-screen app is active.";
        assignText(status, reason);
        status.title = reason;
        status.setAttribute("aria-label", reason);
      }
      return;
    }
    const reason = unifiedBlockedMessage(unified.state);
    assignText(status, reason);
    status.title = reason;
    status.setAttribute("aria-label", reason);
  }

  private createOpenAction(session: DashboardSession, state: "open" | "adoptable", status: HTMLElement, currentSession = () => session): HTMLAnchorElement {
    const isOverlay = this.host.kind === "overlay";
    const action = element("a", state === "open" ? "action session-open-action action-unified-open" : "action session-open-action action-unified-adopt");
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("viewBox", "0 0 20 20"); icon.setAttribute("aria-hidden", "true"); icon.setAttribute("focusable", "false");
    const path = document.createElementNS(icon.namespaceURI, "path");
    path.setAttribute("d", "M3 3.5h14v13H3z M6 7l3 3-3 3 M11 13h3"); icon.append(path);
    action.append(icon, element("span", undefined, isOverlay ? "Open ↗" : "Open"));
    const label = isOverlay ? `Open ${session.name} full screen` : `Open ${session.name}`;
    action.title = label; action.setAttribute("aria-label", label);
    if (state === "open") {
      action.href = unifiedAdoptURL(window.location.href, session, this.scrollbackRows);
      action.addEventListener("click", event => {
        if (!event.isTrusted || !action.isConnected || this.landingActionPending) { event.preventDefault(); return; }
        const current = currentSession();
        action.href = unifiedAdoptURL(window.location.href, current, this.scrollbackRows);
        const modified = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0;
        if (modified) return;
        event.preventDefault();
        const expiresAt = this.inventory?.snapshotExpiresAt;
        if (this.host.kind === "overlay" || (expiresAt !== undefined && Date.now() + 10_000 >= expiresAt)) {
          window.location.assign(unifiedAdoptURL(window.location.href, current, this.scrollbackRows));
        } else {
          recordVerifiedTerminalHandle(safeTabSessionStorage(), current.handles.control, current.draftScope);
          window.location.assign(unifiedTerminalURL(window.location.href, current.handles.control, current, this.stageSessionIdentity(current), this.scrollbackRows));
        }
      });
    } else {
      action.href = unifiedAdoptURL(window.location.href, session, this.scrollbackRows);
      action.addEventListener("click", event => {
        if (!event.isTrusted || !action.isConnected) { event.preventDefault(); return; }
        const current = currentSession();
        action.href = unifiedAdoptURL(window.location.href, current, this.scrollbackRows);
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        void this.adoptAndAssign(current, action, status);
      });
    }
    return action;
  }

  private createFavoriteButton(currentSession: () => DashboardSession): HTMLButtonElement {
    const button = element("button", "session-pin dashboard-icon-button"); button.type = "button";
    button.addEventListener("click", () => {
      if (!button.isConnected || button.disabled || button.getAttribute("aria-disabled") === "true") return;
      const session = currentSession();
      const scope = session.draftScope;
      this.favoriteCardErrors.delete(scope);
      void this.favorites.set(scope, !this.isFavorite(scope)).then((ok) => {
        if (this.destroyed) return;
        if (ok) {
          this.favoriteCardErrors.delete(scope);
        } else {
          const message = this.favorites.snapshot().message || "The favorite could not be saved. Use Refresh and try again.";
          this.favoriteCardErrors.set(scope, message);
        }
        if (this.inventory) preserveFocus(() => this.render(this.inventory!));
      });
    });
    this.updateFavoriteButton(button, currentSession()); return button;
  }

  private updateFavoriteButton(button: HTMLButtonElement, session: DashboardSession): void {
    const state = this.favorites.snapshot(); const selected = state.favorites.includes(session.draftScope);
    if (button.dataset.starFilled !== String(selected)) {
      button.dataset.starFilled = String(selected);
      button.replaceChildren(starIcon(selected, "dashboard-control-icon"));
    }
    button.setAttribute("aria-pressed", String(selected));
    button.setAttribute("aria-label", `${selected ? "Remove" : "Add"} ${session.name} ${selected ? "from" : "to"} favorites`);
    button.title = state.available ? "Favorites are shared across your devices" : state.loaded ? "Favorites are temporarily unavailable" : "Loading favorites";
    button.disabled = !state.available;
    button.setAttribute("aria-disabled", String(!state.available || state.pending.includes(session.draftScope)));
    button.setAttribute("aria-busy", String(state.pending.includes(session.draftScope)));
  }

  private renderAliasEditor(session: DashboardSession, alias: DashboardAlias | undefined, currentSession = () => session): HTMLElement {
    const form = element("form", "alias-editor");
    const label = element("label", undefined, "Alias");
    const input = element("input"); input.name = "display_alias"; input.type = "text"; input.maxLength = 128; input.autocomplete = "off";
    input.value = input.defaultValue = alias?.displayAlias ?? ""; input.setAttribute("aria-label", `Alias for ${session.name}`);
    label.append(input);
    const save = element("button", undefined, "Save"); save.type = "submit"; save.setAttribute("aria-label", `Save alias for ${session.name}`);
    form.append(label, save);
    if (alias) { const clear = element("button", "alias-clear dashboard-icon-button", "×"); clear.type = "button"; clear.title = "Clear alias"; clear.setAttribute("aria-label", `Clear alias for ${session.name}`); clear.addEventListener("click", () => void this.mutate(currentSession(), alias, undefined, form)); form.append(clear); }
    form.addEventListener("submit", event => { event.preventDefault(); void this.mutate(currentSession(), alias, input.value, form); });
    input.addEventListener("input", clearAliasReloadFlag);
    const status = element("output", "alias-status"); status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite"); form.append(status);
    return form;
  }
  private async mutate(session: DashboardSession, alias: DashboardAlias | undefined, displayAlias: string | undefined, form: HTMLFormElement): Promise<void> {
    if (form.dataset.busy === "true") return;
    form.dataset.busy = "true"; this.gate.setMutating(true);
    const status = form.querySelector<HTMLElement>(".alias-status")!;
    const row = form.closest<HTMLElement>(".session-card");
    status.textContent = "Saving alias…";
    form.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, button").forEach(control => { control.disabled = true; });
    try {
      const result = await saveAlias(alias, session.handles.alias, displayAlias, this.fetcher);
      if (!result.ok) {
        status.textContent = result.message;
        if (result.code === "alias_exists" && result.current) {
          const current = this.renderAliasEditor(session, result.current, () => this.inventory?.realms.flatMap(realm => realm.servers.flatMap(server => server.sessions)).find(item => item.draftScope === session.draftScope) ?? session);
          current.querySelector<HTMLElement>(".alias-status")!.textContent = result.message;
          form.replaceWith(current);
          form.replaceChildren();
          await this.refresh("mutation");
          const shownStatus = row?.querySelector<HTMLElement>(".alias-status");
          if (shownStatus) shownStatus.textContent = result.message;
        } else if (result.code === "alias_changed") {
          const reload = element("button", undefined, "Reload saved alias"); reload.type = "button";
          reload.addEventListener("click", () => {
            form.dataset.reload = "true";
            void this.refresh("manual").finally(() => { delete form.dataset.reload; row?.querySelector<HTMLElement>(".alias-editor input")?.focus(); });
          });
          status.append(reload);
        }
        return;
      }
      for (const input of Array.from(form.querySelectorAll("input"))) input.defaultValue = input.value;
      form.dataset.busy = "false"; form.dataset.saved = "true";
      await this.refresh("mutation");
      row?.querySelector<HTMLDialogElement>(".session-alias-dialog")?.close();
      this.status.textContent = displayAlias === undefined ? "Alias cleared." : "Alias saved.";
    } finally { this.gate.setMutating(false); form.dataset.busy = "false"; form.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, button").forEach(control => { control.disabled = false; }); }
  }

  private async saveSessionMetadata(
    session: DashboardSession,
    roleInput: HTMLInputElement,
    noteInput: HTMLInputElement,
    protectInput: HTMLInputElement,
    submit: HTMLButtonElement,
    status: HTMLElement,
  ): Promise<void> {
    if (submit.disabled || !submit.isConnected) return;
    const roleRaw = roleInput.value;
    const noteRaw = noteInput.value;
    const role = roleRaw.trim();
    const note = noteRaw.trim();
    const protectChecked = protectInput.checked;
    const roleDirty = role !== roleInput.defaultValue;
    const noteDirty = note !== noteInput.defaultValue;
    const protectDirty = protectChecked !== protectInput.defaultChecked;
    if (!roleDirty && !noteDirty && !protectDirty) {
      assignText(status, "No changes to save.");
      return;
    }
    const form = submit.closest<HTMLFormElement>("form");
    if (form) form.dataset.busy = "true";
    submit.disabled = roleInput.disabled = noteInput.disabled = protectInput.disabled = true;
    this.gate.setMutating(true);
    assignText(status, "Saving…");
    try {
      const csrf = await refreshCSRFToken(undefined, this.fetcher);
      const body: Record<string, unknown> = {
        realm: session.realm,
        server: session.server,
        name: session.name,
        session_id: session.sessionId,
        expected_revision: session.metadataRevision ?? 0,
      };
      // Send ONLY dirty fields so saving a note never submits a stale
      // `protected: false` checkbox and accidentally unlocks a session.
      if (roleDirty) body.role = role;
      if (noteDirty) body.note = note;
      if (protectDirty) body.protected = protectChecked;
      const response = await this.fetcher("/api/session-metadata", {
        method: "PUT",
        headers: { "Content-Type": "application/json", "X-Persea-CSRF": csrf },
        body: JSON.stringify(body),
        cache: "no-store",
        credentials: "same-origin",
      });
      if (!response.ok) {
        if (response.status === 409) {
          assignText(status, "Notes or protection changed elsewhere. Refresh to review before saving.");
        } else if (response.status === 400 || response.status === 413) {
          assignText(status, "Role or note is invalid or too long.");
        } else if (response.status === 507) {
          assignText(status, "Session notes storage is full.");
        } else {
          assignText(status, "Could not save session notes.");
        }
        return;
      }
      if (roleDirty) {
        roleInput.defaultValue = role;
        if (roleInput.value === roleRaw) roleInput.value = role;
      }
      if (noteDirty) {
        noteInput.defaultValue = note;
        if (noteInput.value === noteRaw) noteInput.value = note;
      }
      if (protectDirty) {
        protectInput.defaultChecked = protectChecked;
      }
      assignText(status, "Saved.");
      await this.refresh("mutation");
    } catch (error) {
      assignText(status, error instanceof RequestTimeoutError ? "No reply from the server. Try again." : "Could not save session notes.");
    } finally {
      this.gate.setMutating(false);
      if (form) form.dataset.busy = "false";
      submit.disabled = roleInput.disabled = noteInput.disabled = protectInput.disabled = false;
    }
  }

  private buildAgentsPanel(): void {
    this.agentsPanel.setAttribute("aria-label", "Agents");
    const toolbar = element("div", "dashboard-toolbar dashboard-agent-toolbar");
    const search = element("div", "dashboard-search");
    const searchWrap = element("div", "dashboard-search-wrap");
    this.agentSearchInput.type = "search";
    this.agentSearchInput.name = "agent-filter";
    this.agentSearchInput.placeholder = "Filter agents";
    this.agentSearchInput.autocomplete = "off";
    this.agentSearchInput.setAttribute("aria-label", "Filter agents by alias, ID, or project");
    const clear = element("button", "dashboard-search-clear", "×");
    clear.type = "button";
    clear.setAttribute("aria-label", "Clear agent filter");
    this.agentSearchInput.addEventListener("input", () => {
      this.agentSearchQuery = this.agentSearchInput.value;
      this.agentPastPageLimit = AGENT_PAST_PAGE_STEP;
      this.collapsedAgentPastDrawersDuringFilter.clear();
      this.renderAgentsSection();
    });
    clear.addEventListener("click", () => {
      this.agentSearchInput.value = "";
      this.agentSearchQuery = "";
      this.agentPastPageLimit = AGENT_PAST_PAGE_STEP;
      this.collapsedAgentPastDrawersDuringFilter.clear();
      this.renderAgentsSection();
      this.agentSearchInput.focus();
    });
    this.agentSearchInput.addEventListener("keydown", (event) => {
      if (!event.isTrusted || event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape" && this.agentSearchInput.value !== "") {
        event.preventDefault();
        event.stopPropagation();
        clear.click();
      }
    });
    searchWrap.append(this.agentSearchInput, clear);
    search.append(searchWrap);

    const filters = element("div", "dashboard-list-modes dashboard-agent-filters");
    filters.setAttribute("aria-label", "Agent filters");

    this.agentViewSegmented.setAttribute("role", "group");
    this.agentViewSegmented.setAttribute("aria-label", "Agent view");
    const viewChoices: ReadonlyArray<Readonly<[DashboardAgentViewMode, string, () => SVGSVGElement]>> = [
      ["list", "List", () => listViewIcon()],
      ["lineage", "Lineage", () => lineageViewIcon()],
    ];
    for (const [viewMode, label, makeIcon] of viewChoices) {
      const btn = element("button");
      btn.type = "button";
      btn.dataset.agentView = viewMode;
      btn.setAttribute("aria-pressed", String(viewMode === this.agentViewMode));
      btn.append(makeIcon(), element("span", undefined, label));
      btn.addEventListener("click", () => {
        if (this.agentViewMode === viewMode) return;
        this.agentViewMode = viewMode;
        writeAgentViewPref(viewMode);
        this.syncAgentUrlHash();
        if (viewMode === "lineage" && !this.agentLineageLoaded && !this.agentLineageLoading) {
          void this.refreshAgentLineage(false);
        }
        this.renderAgentsSection();
      });
      this.agentViewSegmented.append(btn);
    }

    this.agentSegmentedModes.setAttribute("role", "group");
    this.agentSegmentedModes.setAttribute("aria-label", "Agent status");
    const statusChoices: ReadonlyArray<Readonly<["live" | "past" | "all", string]>> = [
      ["live", "Live"],
      ["past", "Past"],
      ["all", "All"],
    ];
    for (const [mode, label] of statusChoices) {
      const btn = element("button", undefined, label);
      btn.type = "button";
      btn.dataset.statusMode = mode;
      btn.setAttribute("aria-pressed", String(mode === this.agentStatusFilter));
      btn.addEventListener("click", () => {
        this.agentStatusFilter = mode;
        this.agentPastPageLimit = AGENT_PAST_PAGE_STEP;
        this.renderAgentsSection();
      });
      this.agentSegmentedModes.append(btn);
    }

    this.agentSubagentsToggle.type = "button";
    this.agentSubagentsToggle.hidden = true;
    this.agentSubagentsToggle.addEventListener("click", () => {
      const current = this.agentIncludeSubagents ?? this.agentPrefs.showSubagents;
      this.agentIncludeSubagents = !current;
      this.agentPastPageLimit = AGENT_PAST_PAGE_STEP;
      this.renderAgentsSection();
    });

    this.agentWorkspaceFilterSelect.setAttribute("aria-label", "Filter agents by workspace");
    this.agentWorkspaceFilterSelect.title = "Filter agents by workspace";
    this.agentWorkspaceFilterSelect.addEventListener("change", () => {
      this.agentWorkspaceFilterId = this.agentWorkspaceFilterSelect.value;
      this.agentPastPageLimit = AGENT_PAST_PAGE_STEP;
      this.renderAgentsSection();
    });

    this.agentTerminalChip.hidden = true;
    const clearChip = element("button", "dashboard-filter-chip__clear", "×");
    clearChip.type = "button";
    clearChip.setAttribute("aria-label", "Clear terminal filter");
    clearChip.addEventListener("click", () => {
      this.agentTerminalFilter = "";
      this.agentTerminalIncarnationFilter = undefined;
      this.agentIncarnationRecords.clear();
      this.agentIncarnationLoadedScope = "";
      this.agentPastPageLimit = AGENT_PAST_PAGE_STEP;
      this.renderAgentsSection();
      this.agentSearchInput.focus({ preventScroll: true });
    });
    this.agentTerminalChip.append(this.agentTerminalChipLabel, clearChip);

    this.agentFolderChip.hidden = true;
    this.agentFolderChip.dataset.filterKind = "folder";
    const clearFolderChip = element("button", "dashboard-folder-chip__clear", "\u00d7");
    clearFolderChip.type = "button";
    clearFolderChip.setAttribute("aria-label", "Clear folder filter");
    clearFolderChip.addEventListener("click", () => {
      this.agentFolderFilter = "";
      this.agentPastPageLimit = AGENT_PAST_PAGE_STEP;
      this.renderAgentsSection();
      this.agentSearchInput.focus({ preventScroll: true });
    });
    this.agentFolderChip.append(this.agentFolderChipLabel, clearFolderChip);

    this.agentResultStatus.setAttribute("role", "status");
    // Keep .dashboard-results the last child inside .dashboard-list-modes.
    filters.append(
      this.agentViewSegmented,
      this.agentSegmentedModes,
      this.agentSubagentsToggle,
      this.agentWorkspaceFilterSelect,
      this.agentTerminalChip,
      this.agentFolderChip,
      this.agentResultStatus,
    );
    toolbar.append(search, filters);

    this.agentEmptyState.hidden = true;
    this.agentsPanel.replaceChildren(toolbar, this.agentEmptyState, this.agentListContainer);
  }

  /** Navigates directly to a Dashboard section with optional agent or terminal filter. */
  navigateToSection(target: DashboardOpenTarget): void {
    let section: DashboardSection = target.section ?? (target.agent || target.terminal ? "agents" : this.activeSection);
    if (section === "agents" && !this.agentPrefs.enabled) section = "sessions";
    this.activeSection = section;

    const labels: Record<DashboardSection, string> = {
      sessions: "Sessions",
      agents: "Agents",
      workspaces: "Workspaces",
      settings: "Settings",
    };
    if (this.titlesHeading) assignText(this.titlesHeading, labels[section]);
    this.sessionsPanel.hidden = section !== "sessions";
    this.agentsPanel.hidden = section !== "agents";
    this.workspacePanel.hidden = section !== "workspaces";
    this.settingsPanel.hidden = section !== "settings";
    this.landing.hidden = section !== "sessions" || !this.landingHasContent;
    this.creationPanel.hidden = true;
    this.newSession.setAttribute("aria-expanded", "false");
    this.newSession.hidden = section !== "sessions" || this.createTargets.size === 0;
    this.refreshButton.hidden = section !== "sessions" && section !== "agents";
    const refreshLabel = section === "agents" ? "Refresh agents and sessions" : "Refresh sessions";
    this.refreshButton.title = refreshLabel;
    this.refreshButton.setAttribute("aria-label", refreshLabel);

    for (const [key, button] of this.navButtons) {
      button.setAttribute("aria-current", key === section ? "page" : "false");
      if (key === "agents") button.hidden = !this.agentPrefs.enabled;
    }

    if (this.host.kind === "page") {
      const nextHash = section === "sessions"
        ? ""
        : section === "agents"
          ? `#section=agents${target.agent ? `&agent=${encodeURIComponent(target.agent)}` : ""}${target.terminal ? `&terminal=${encodeURIComponent(target.terminal)}` : ""}`
          : `#section=${section}`;
      if (window.location.hash !== nextHash) {
        try {
          const url = new URL(window.location.href);
          url.hash = nextHash;
          window.history.replaceState(null, "", url.toString());
        } catch { /* ignore history restrictions */ }
      }
    }

    if (section !== "sessions") this.landingFocusPending = false;
    if (section === "workspaces" || (section === "settings" && !this.workspacesLoaded)) void this.refreshWorkspaces();
    if (section === "settings") {
      this.syncQuickShellSettings?.();
      this.syncAgentSettings?.();
      if (target.panel === "agent-commands") this.revealAgentCommands?.();
    }
    if (section === "agents") {
      if (target.view) {
        this.agentViewMode = target.view;
        writeAgentViewPref(target.view);
      } else if (target.agent) {
        this.agentViewMode = "list";
      }
      if (!this.workspacesLoaded && !this.workspacesLoading && this.inventory) void this.refreshWorkspaces();
      if (target.query !== undefined) {
        this.agentSearchQuery = target.query;
        this.agentSearchInput.value = target.query;
        this.agentStatusFilter = "all";
        this.agentPastPageLimit = AGENT_PAST_PAGE_STEP;
        this.collapsedAgentPastDrawersDuringFilter.clear();
      }
      if (target.terminal !== undefined) {
        this.resetAgentFilters();
        this.agentTerminalFilter = target.terminal;
        this.agentStatusFilter = "all";
      }
      if (target.agent && validAgentHandle(target.agent)) {
        this.pendingAgentFocusHandle = target.agent;
        this.expandedAgents.add(target.agent);
        const existing = this.agentRegistryRecords.get(target.agent);
        if (!existing) {
          void this.loadAgentDetailForDeepLink(target.agent);
        } else if (!existing.visits) {
          void this.ensureAgentDetailLoaded(target.agent);
        }
      }
      if (!this.agentRegistryLoaded && !this.agentRegistryLoading) {
        void this.refreshAgentRegistry(false);
      }
      if (this.agentViewMode === "lineage" && !this.agentLineageLoaded && !this.agentLineageLoading) {
        void this.refreshAgentLineage(false);
      }
      this.syncAgentUrlHash(target.agent, target.terminal);
      this.renderAgentsSection();
    }
  }

  private syncAgentUrlHash(agentHandle?: string, terminal?: string): void {
    if (this.host.kind !== "page" || this.activeSection !== "agents") return;
    const parts = ["section=agents"];
    if (this.agentViewMode === "lineage") parts.push("view=lineage");
    if (agentHandle) parts.push(`agent=${encodeURIComponent(agentHandle)}`);
    const effTerminal = terminal !== undefined ? terminal : this.agentTerminalFilter;
    if (effTerminal) parts.push(`terminal=${encodeURIComponent(effTerminal)}`);
    const nextHash = `#${parts.join("&")}`;
    if (window.location.hash !== nextHash) {
      try {
        const url = new URL(window.location.href);
        url.hash = nextHash;
        window.history.replaceState(null, "", url.toString());
      } catch { /* ignore history restrictions */ }
    }
  }

  private async refreshAgentLineage(force = false, fromPoll = false): Promise<void> {
    if (this.destroyed) return;
    if (this.agentLineageLoading && !force) return;
    const serial = ++this.agentLineageSerial;
    this.agentLineageLoading = true;
    this.agentLineageError = "";
    try {
      const resp = await fetchAgentSessions({ lineage: true, status: "all", limit: 500 }, this.fetcher);
      if (serial !== this.agentLineageSerial || this.destroyed) return;
      this.agentLineageRecords = resp.items;
      this.agentLineageStandaloneCount = resp.counts.standalone ?? 0;
      for (const rec of resp.items) {
        const prev = this.agentRegistryRecords.get(rec.handle);
        if (!prev || Number(rec.revision) >= Number(prev.revision)) {
          const cached = this.agentDetailsCache.get(rec.handle);
          const merged = cached && cached.revision === rec.revision && cached.visits && !rec.visits
            ? Object.freeze({ ...rec, visits: cached.visits })
            : rec;
          this.agentRegistryRecords.set(rec.handle, merged);
        }
      }
      this.agentLineageLoaded = true;
      this.agentLineageError = "";
      this.agentLineageLoading = false;
      if (!this.agentsPanel.hidden && this.agentViewMode === "lineage") {
        this.renderAgentsSection(fromPoll);
      }
    } catch {
      if (serial !== this.agentLineageSerial || this.destroyed) return;
      this.agentLineageLoading = false;
      this.agentLineageError = "Lineage could not be loaded. Check the connection and try again.";
      if (!this.agentsPanel.hidden && this.agentViewMode === "lineage") {
        this.renderAgentsSection(fromPoll);
      }
    } finally {
      if (serial === this.agentLineageSerial) this.agentLineageLoading = false;
    }
  }

  private mergeDetailRecord(detail: AgentRegistryRecord, startedEpoch: number): AgentRegistryRecord {
    const prev = this.agentRegistryRecords.get(detail.handle);
    let effective = detail;
    if (prev && Number(detail.revision) === Number(prev.revision) && startedEpoch < this.agentProjectionEpoch) {
      // A newer list refresh committed while this detail fetch was in-flight:
      // keep the fresher list projection's live/terminal status and attach
      // only visit history from the delayed detail response.
      effective = Object.freeze({ ...prev, ...(detail.visits ? { visits: detail.visits } : {}) });
    }
    this.agentDetailsCache.set(detail.handle, effective);
    if (!prev || Number(detail.revision) >= Number(prev.revision)) {
      this.agentRegistryRecords.set(detail.handle, effective);
    }
    return effective;
  }

  private async loadAgentDetailForDeepLink(handle: string): Promise<void> {
    if (this.destroyed || !validAgentHandle(handle)) return;
    const startedEpoch = this.agentProjectionEpoch;
    try {
      const detail = await fetchAgentSessionDetail(handle, this.fetcher);
      if (this.destroyed || !detail) return;
      this.mergeDetailRecord(detail, startedEpoch);
      if (!this.agentsPanel.hidden) this.renderAgentsSection();
    } catch { /* best-effort deep link lookup */ }
  }

  private async ensureAgentDetailLoaded(handle: string): Promise<void> {
    if (this.destroyed || !validAgentHandle(handle)) return;
    if (this.agentDetailsCache.has(handle) || this.agentDetailsLoading.has(handle)) return;
    this.agentDetailsLoading.add(handle);
    const startedEpoch = this.agentProjectionEpoch;
    try {
      const detail = await fetchAgentSessionDetail(handle, this.fetcher);
      if (this.destroyed || !detail) return;
      this.mergeDetailRecord(detail, startedEpoch);
      // Patch ONLY this card's details in place so keyboard focus on ⓘ or any
      // sibling card never drops to <body> (P0-1).
      if (!this.agentsPanel.hidden && this.expandedAgents.has(handle)) {
        const cards = this.agentListContainer.querySelectorAll<HTMLElement>(`.agent-card[data-agent-handle="${CSS.escape(handle)}"]`);
        if (cards.length > 0) {
          const nowMs = Date.now();
          const { live, unverified, past } = this.buildAgentEntries(nowMs);
          const updatedEntry = [...live, ...unverified, ...past].find((e) => e.handle === handle);
          if (updatedEntry) {
            for (const card of cards) {
              const detailsEl = card.querySelector<HTMLElement>(".agent-card__details");
              const disclosureBtn = card.querySelector<HTMLButtonElement>(".agent-card__disclosure");
              if (detailsEl && disclosureBtn && !detailsEl.hidden) {
                this.buildAgentDetailsContent(updatedEntry, detailsEl, disclosureBtn, nowMs);
              }
            }
          }
        }
      }
    } finally {
      this.agentDetailsLoading.delete(handle);
    }
  }

  private async refreshAgentRegistry(force = false): Promise<void> {
    if (this.destroyed) return;
    if (this.agentRegistryLoading && !force) return;
    const serial = ++this.agentRegistrySerial;
    this.agentRegistryLoading = true;
    try {
      const resp = await fetchAgentSessions({ status: "all", limit: 100 }, this.fetcher);
      if (serial !== this.agentRegistrySerial || this.destroyed) return;
      const nextMap = new Map<string, AgentRegistryRecord>();
      for (const rec of resp.items) {
        const cachedDetail = this.agentDetailsCache.get(rec.handle);
        if (cachedDetail && cachedDetail.revision === rec.revision && cachedDetail.visits && !rec.visits) {
          const merged = Object.freeze({ ...rec, visits: cachedDetail.visits });
          nextMap.set(rec.handle, merged);
          this.agentDetailsCache.set(rec.handle, merged);
        } else {
          if (cachedDetail) this.agentDetailsCache.delete(rec.handle);
          nextMap.set(rec.handle, rec);
        }
      }
      // Preserve additional past pages already loaded via "Show 10 more" so a
      // 60s refresh does not silently collapse paged history back to page 1.
      if (this.agentPastPageLimit > AGENT_PAST_PAGE_STEP) {
        for (const [h, prevRec] of this.agentRegistryRecords) {
          if (!nextMap.has(h) && prevRec.status !== "live") {
            nextMap.set(h, prevRec);
          }
        }
      }
      this.agentRegistryRecords = nextMap;
      for (const [h, fresh] of nextMap) {
        if (this.agentGroupPastRecords.has(h)) {
          this.agentGroupPastRecords.set(h, fresh);
        }
      }
      const nextByWs = resp.counts.pastByWorkspace ?? {};
      for (const wsKey of Array.from(this.agentGroupPastExhausted)) {
        if ((nextByWs[wsKey] ?? 0) > (this.lastPastCountByWorkspace[wsKey] ?? 0)) {
          this.agentGroupPastExhausted.delete(wsKey);
          this.agentGroupPastCursor.delete(wsKey);
        }
      }
      this.lastPastCountByWorkspace = nextByWs;
      this.agentProjectionEpoch += 1;
      this.agentRegistryCounts = resp.counts;
      if (this.agentPastPageLimit <= AGENT_PAST_PAGE_STEP || !this.agentRegistryNextCursor) {
        this.agentRegistryNextCursor = resp.nextCursor;
      }
      // Preserve loaded filtered past results across background 15s refreshes
      // while the active filter key is unchanged so "Search older history"
      // results never disappear under the user's cursor; refresh any matching
      // handles in place and clear stale buckets only when the filter changed.
      const currentKey = this.currentAgentFilterKey();
      const hasActiveFilter = this.agentSearchQuery.trim() !== ""
        || this.agentWorkspaceFilterId !== ""
        || this.agentTerminalFilter !== ""
        || this.agentFolderFilter !== "";
      if (!hasActiveFilter || this.agentFilteredRecordsKey !== currentKey) {
        this.agentFilteredPastRecords.clear();
        this.agentFilteredRecordsKey = "";
        this.agentFilteredNextCursor.clear();
        this.agentFilteredExhausted.clear();
      } else {
        for (const [h, fresh] of nextMap) {
          if (this.agentFilteredPastRecords.has(h)) {
            this.agentFilteredPastRecords.set(h, fresh);
          }
        }
      }
      this.agentRegistryLoaded = true;
      this.agentRegistryError = "";
      this.terminalAgentsCache.clear();
      this.syncAgentSettings?.();
      if (this.agentViewMode === "lineage") void this.refreshAgentLineage(true, true);
      if (!this.agentsPanel.hidden) this.renderAgentsSection(true);
    } catch {
      if (serial !== this.agentRegistrySerial || this.destroyed) return;
      this.agentRegistryError = "Agent history is temporarily unavailable.";
      if (!this.agentsPanel.hidden) this.renderAgentsSection(true);
    } finally {
      if (serial === this.agentRegistrySerial) this.agentRegistryLoading = false;
    }
  }

  private resetAgentFilters(): void {
    this.agentSearchInput.value = "";
    this.agentSearchQuery = "";
    this.agentWorkspaceFilterId = "";
    this.agentWorkspaceFilterSelect.value = "";
    this.agentTerminalFilter = "";
    this.agentFolderFilter = "";
    this.agentTerminalIncarnationFilter = undefined;
    this.agentIncarnationRecords.clear();
    this.agentIncarnationLoadedScope = "";
    this.agentPastPageLimit = AGENT_PAST_PAGE_STEP;
  }

  private currentAgentFilterKey(): string {
    return JSON.stringify([
      this.agentSearchQuery.trim().toLowerCase(),
      this.agentWorkspaceFilterId,
      this.agentTerminalFilter,
      this.agentFolderFilter,
      this.agentTerminalIncarnationFilter?.draftScope ?? "",
    ]);
  }

  private async loadPastForWorkspaceGroup(workspaceKey: string, bumpPage: boolean, previousShownCount?: number): Promise<void> {
    if (this.destroyed || this.agentGroupPastLoading.has(workspaceKey)) return;
    const currentLimit = this.agentPastLimitByGroup.get(workspaceKey) ?? AGENT_PAST_PAGE_STEP;
    const nextLimit = bumpPage ? currentLimit + AGENT_PAST_PAGE_STEP : currentLimit;
    this.agentPastLimitByGroup.set(workspaceKey, nextLimit);
    if (previousShownCount !== undefined) {
      this.pendingPastFocusTarget = Object.freeze({ workspaceKey, previousShownCount });
    }
    this.agentGroupPastLoading.add(workspaceKey);
    if (!this.agentsPanel.hidden) this.renderAgentsSection();
    const cursor = this.agentGroupPastCursor.get(workspaceKey);
    try {
      const resp = await fetchAgentSessions({
        status: "past",
        lastWorkspace: workspaceKey,
        limit: 50,
        ...(cursor ? { cursor } : {}),
      }, this.fetcher);
      if (this.destroyed) return;
      for (const rec of resp.items) {
        const cachedDetail = this.agentDetailsCache.get(rec.handle);
        const merged = cachedDetail && cachedDetail.revision === rec.revision && cachedDetail.visits && !rec.visits
          ? Object.freeze({ ...rec, visits: cachedDetail.visits })
          : rec;
        if (cachedDetail && cachedDetail.revision !== rec.revision) this.agentDetailsCache.delete(rec.handle);
        this.agentGroupPastRecords.set(rec.handle, merged);
      }
      this.agentProjectionEpoch += 1;
      this.agentRegistryCounts = resp.counts;
      this.lastPastCountByWorkspace = resp.counts.pastByWorkspace ?? this.lastPastCountByWorkspace;
      if (resp.nextCursor) {
        this.agentGroupPastCursor.set(workspaceKey, resp.nextCursor);
        this.agentGroupPastExhausted.delete(workspaceKey);
      } else {
        this.agentGroupPastCursor.delete(workspaceKey);
        this.agentGroupPastExhausted.add(workspaceKey);
      }
    } catch {
      this.pendingPastFocusTarget = undefined;
      this.announceTransientStatus("Couldn't load more past agents.");
    } finally {
      this.agentGroupPastLoading.delete(workspaceKey);
      if (!this.destroyed && !this.agentsPanel.hidden) this.renderAgentsSection();
    }
  }

  private async loadTerminalIncarnationAgents(draftScope: string): Promise<void> {
    if (this.destroyed || !draftScope) return;
    const serial = ++this.agentIncarnationSerial;
    this.agentIncarnationLoading = true;
    try {
      const resp = await fetchAgentSessions({
        status: "all",
        terminalIncarnation: draftScope,
        limit: 100,
      }, this.fetcher);
      if (this.destroyed || serial !== this.agentIncarnationSerial) return;
      const next = new Map<string, AgentRegistryRecord>();
      for (const rec of resp.items) {
        next.set(rec.handle, rec);
      }
      this.agentIncarnationRecords = next;
      this.agentIncarnationLoadedScope = draftScope;
    } catch {
      if (serial === this.agentIncarnationSerial) {
        this.announceTransientStatus("Couldn't load terminal history.");
      }
    } finally {
      if (serial === this.agentIncarnationSerial) {
        this.agentIncarnationLoading = false;
        if (!this.destroyed && !this.agentsPanel.hidden) this.renderAgentsSection();
      }
    }
  }

  private jumpToLineageHandle(targetHandle: string): void {
    this.pendingLineageFocusHandle = targetHandle;
    this.agentViewMode = "lineage";
    writeAgentViewPref("lineage");
    this.syncAgentUrlHash();
    const targetLoaded = this.agentLineageLoaded && this.agentLineageRecords.some((r) => r.handle === targetHandle);
    if (!targetLoaded) {
      void this.refreshAgentLineage(true);
    }
    this.renderAgentsSection();
  }

  // Where an entry without an ordinary session goes: a quick shell by the scope
  // it belongs to, a past agent by the workspace it was last seen in.
  private resolveRecordWorkspacePlacement(
    entry: UnifiedAgentEntry,
    currentWs: AgentGroupCurrentWorkspace | undefined,
    workspaceById: ReadonlyMap<string, WorkspaceRecord>,
  ): Readonly<{
    groupKey: string;
    workspaceKey: string;
    kind: AgentGroupKind;
    workspaceId?: string;
    label: string;
    scratch: boolean;
    deletedWorkspaceName?: string;
  }> {
    const inWorkspace = (id: string | undefined) => {
      if (id === undefined) return undefined;
      const isCurrent = currentWs !== undefined && !currentWs.scratch && currentWs.id === id;
      const label = isCurrent ? currentWs.name : workspaceById.get(id)?.name;
      if (label === undefined) return undefined;
      const kind = isCurrent ? "current" as const : "saved" as const;
      return Object.freeze({ groupKey: `${kind}:${id}`, workspaceKey: id, kind, workspaceId: id, label, scratch: false });
    };
    const unassigned = (deletedWorkspaceName?: string) => Object.freeze({
      groupKey: UNASSIGNED_AGENT_GROUP_KEY,
      workspaceKey: UNASSIGNED_AGENT_GROUP_KEY,
      kind: "none" as const,
      label: UNASSIGNED_AGENT_GROUP_LABEL,
      scratch: false,
      ...(deletedWorkspaceName ? { deletedWorkspaceName } : {}),
    });

    const last = entry.record?.lastWorkspace;
    if (last) return (last.deleted ? undefined : inWorkspace(last.id)) ?? unassigned(last.name);
    const visited = entry.record?.currentWorkspaces[0] ?? entry.record?.workspaces[0];
    return inWorkspace(visited?.id) ?? unassigned();
  }

  private async loadMorePastAgents(): Promise<void> {
    if (this.destroyed || this.agentRegistryLoadingMore) return;
    this.agentPastPageLimit += AGENT_PAST_PAGE_STEP;
    const queryTrimmed = this.agentSearchQuery.trim();
    const hasFilter = queryTrimmed !== "" || this.agentWorkspaceFilterId !== "" || this.agentTerminalFilter !== "";
    if (hasFilter && this.agentRegistryNextCursor) {
      const filterKey = this.currentAgentFilterKey();
      if (!this.agentFilteredExhausted.has(filterKey)) {
        this.agentRegistryLoadingMore = true;
        const loadSerial = ++this.agentLoadMoreSerial;
        const cursor = this.agentFilteredNextCursor.get(filterKey);
        const isUnassignedWs = this.agentWorkspaceFilterId === UNASSIGNED_AGENT_GROUP_KEY;
        const wsParam = !isUnassignedWs ? this.agentWorkspaceFilterId : "";
        try {
          const resp = await fetchAgentSessions({
            status: "past",
            limit: 50,
            ...(queryTrimmed ? { q: queryTrimmed } : {}),
            ...(isUnassignedWs ? { lastWorkspace: UNASSIGNED_AGENT_GROUP_KEY } : {}),
            ...(wsParam ? { workspace: wsParam } : {}),
            ...(this.agentTerminalFilter ? { terminal: this.agentTerminalFilter } : {}),
            ...(cursor ? { cursor } : {}),
          }, this.fetcher);
          if (this.destroyed || loadSerial !== this.agentLoadMoreSerial) return;
          if (this.agentFilteredRecordsKey !== filterKey) {
            this.agentFilteredPastRecords.clear();
            this.agentFilteredRecordsKey = filterKey;
          }
          for (const rec of resp.items) {
            const cachedDetail = this.agentDetailsCache.get(rec.handle);
            if (cachedDetail && cachedDetail.revision === rec.revision && cachedDetail.visits && !rec.visits) {
              const merged = Object.freeze({ ...rec, visits: cachedDetail.visits });
              this.agentFilteredPastRecords.set(rec.handle, merged);
              this.agentDetailsCache.set(rec.handle, merged);
            } else {
              if (cachedDetail) this.agentDetailsCache.delete(rec.handle);
              this.agentFilteredPastRecords.set(rec.handle, rec);
            }
          }
          this.agentProjectionEpoch += 1;
          this.agentRegistryCounts = resp.counts;
          if (resp.nextCursor) {
            this.agentFilteredNextCursor.set(filterKey, resp.nextCursor);
          } else {
            this.agentFilteredNextCursor.delete(filterKey);
            this.agentFilteredExhausted.add(filterKey);
          }
        } catch {
          if (loadSerial === this.agentLoadMoreSerial) {
            this.announceTransientStatus("Couldn't load more past agents.");
          }
        } finally {
          if (loadSerial === this.agentLoadMoreSerial) this.agentRegistryLoadingMore = false;
        }
      }
      if (!this.destroyed && !this.agentsPanel.hidden) this.renderAgentsSection();
      return;
    }
    const pastCount = Array.from(this.agentRegistryRecords.values()).filter((r) => r.status !== "live").length;
    if (this.agentRegistryNextCursor && pastCount < this.agentPastPageLimit) {
      this.agentRegistryLoadingMore = true;
      const loadSerial = ++this.agentLoadMoreSerial;
      const cursor = this.agentRegistryNextCursor;
      try {
        // Use the same status="all" domain as refreshAgentRegistry so the cursor
        // paginates cleanly without skipping past records beyond the first 100.
        const resp = await fetchAgentSessions({ status: "all", limit: 50, cursor }, this.fetcher);
        if (this.destroyed || loadSerial !== this.agentLoadMoreSerial) return;
        for (const rec of resp.items) {
          const cachedDetail = this.agentDetailsCache.get(rec.handle);
          if (cachedDetail && cachedDetail.revision === rec.revision && cachedDetail.visits && !rec.visits) {
            const merged = Object.freeze({ ...rec, visits: cachedDetail.visits });
            this.agentRegistryRecords.set(rec.handle, merged);
            this.agentDetailsCache.set(rec.handle, merged);
          } else {
            if (cachedDetail) this.agentDetailsCache.delete(rec.handle);
            this.agentRegistryRecords.set(rec.handle, rec);
          }
        }
        this.agentProjectionEpoch += 1;
        this.agentRegistryCounts = resp.counts;
        this.agentRegistryNextCursor = resp.nextCursor;
      } catch {
        if (loadSerial === this.agentLoadMoreSerial) {
          this.announceTransientStatus("Couldn't load more past agents.");
        }
      } finally {
        if (loadSerial === this.agentLoadMoreSerial) this.agentRegistryLoadingMore = false;
      }
    }
    if (!this.destroyed && !this.agentsPanel.hidden) this.renderAgentsSection();
  }

  private announceTransientStatus(message: string): void {
    if (this.statusTransientTimer !== undefined) {
      clearTimeout(this.statusTransientTimer);
      this.statusTransientTimer = undefined;
    }
    assignText(this.status, message);
    if (message !== "") {
      this.statusTransientTimer = setTimeout(() => {
        this.statusTransientTimer = undefined;
        if (!this.destroyed && this.status.textContent === message) {
          assignText(this.status, this.refreshError || "");
        }
      }, 2_400);
    }
  }

  private syncAgentsNavAttention(): void {
    const btn = this.navButtons.get("agents");
    if (!btn) return;
    btn.hidden = !this.agentPrefs.enabled;
    if (!this.agentPrefs.enabled || !this.inventory) {
      delete btn.dataset.attention;
      btn.removeAttribute("aria-label");
      if (this.host.kind === "page" && !this.agentPrefs.enabled) {
        document.title = "Persea Terminal";
      }
      return;
    }
    const nowMs = Date.now();
    const terminals: readonly AgentTerminal[] = [
      ...this.inventory.realms.flatMap((realm) => realm.servers.flatMap((srv) => srv.sessions)),
      ...inventoryEphemeralAgents(this.inventory),
    ];
    const obs = this.agentTracker.observe(terminals, this.agentPrefs, new Set(), nowMs);
    const attentionCount = obs.attentionSessions.length;
    if (this.host.kind === "page") {
      document.title = formatAttentionDocumentTitle("Persea Terminal", attentionCount);
      maybeDispatchAgentNotifications(obs, {
        prefs: this.agentPrefs,
        doc: document,
        win: window,
        onActivate: (sess) => {
          this.agentTracker.markViewed(sess.agent?.handle ?? sess.draftScope);
          if (sess.agent?.handle) this.navigateToSection({ section: "agents", agent: sess.agent.handle });
          else this.navigateToSection({ section: "agents" });
        },
      });
    }
    if (attentionCount > 0) {
      btn.dataset.attention = "true";
      btn.setAttribute("aria-label", attentionCount === 1 ? "Agents — 1 needs attention" : `Agents — ${attentionCount} need attention`);
    } else {
      delete btn.dataset.attention;
      btn.removeAttribute("aria-label");
    }
  }

  private findLiveSessionByTerminal(realm: string, server: string, name: string, draftScope?: string): DashboardSession | undefined {
    const inv = this.inventory;
    if (!inv) return undefined;
    if (draftScope) {
      for (const r of inv.realms) {
        for (const s of r.servers) {
          const match = s.sessions.find((item) => item.draftScope === draftScope);
          if (match) return match;
        }
      }
      return undefined;
    }
    const r = inv.realms.find((item) => item.name === realm);
    const s = r?.servers.find((item) => item.label === server);
    return s?.sessions.find((item) => item.name === name);
  }

  private navigateOrOpenTerminal(session: DashboardSession, control: HTMLElement, statusEl: HTMLElement): void {
    if (this.host.kind === "overlay" && this.host.activeSessionScopes().has(session.draftScope)) {
      if (this.host.onFocusActiveSession(session)) this.host.onClose();
      return;
    }
    if (session.unified?.state === "open") {
      const expiresAt = this.inventory?.snapshotExpiresAt;
      if (this.host.kind === "overlay" || (expiresAt !== undefined && Date.now() + 10_000 >= expiresAt)) {
        window.location.assign(unifiedAdoptURL(window.location.href, session, this.scrollbackRows));
      } else {
        recordVerifiedTerminalHandle(safeTabSessionStorage(), session.handles.control, session.draftScope);
        window.location.assign(unifiedTerminalURL(window.location.href, session.handles.control, session, this.stageSessionIdentity(session), this.scrollbackRows));
      }
      return;
    }
    if (session.unified?.state === "adoptable") {
      void this.adoptAndAssign(session, control, statusEl);
    }
  }

  private applyAgentPatchToInventory(record: AgentRegistryRecord): void {
    if (!this.inventory) return;
    let changed = false;
    const realms = this.inventory.realms.map((realm) => {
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
      this.inventory = { ...this.inventory, realms };
      this.workspaceInventory = this.inventory;
      preserveFocus(() => this.render(this.inventory!));
    }
  }

  private flashAgentRefButton(btn: HTMLButtonElement, ok: "ok" | "degraded" | "err", message: string): void {
    const prevTimer = this.agentRefTimers.get(btn);
    if (prevTimer !== undefined) clearTimeout(prevTimer);
    const labelSpan = btn.querySelector<HTMLElement>(".session-ref-btn__label");
    const origLabel = btn.dataset.origLabel ?? labelSpan?.textContent ?? "";
    if (!btn.dataset.origLabel && labelSpan) btn.dataset.origLabel = origLabel;
    btn.dataset.feedback = ok;
    const iconSlot = btn.querySelector<HTMLElement>(".agent-ref-btn__icon");
    if (iconSlot) {
      if (ok === "ok" || ok === "degraded") iconSlot.replaceChildren(checkIcon());
      else iconSlot.replaceChildren(element("span", "agent-ref-btn__bang", "!"));
    }
    if (labelSpan) {
      if (btn.dataset.refAction === "insert") {
        assignText(labelSpan, ok === "ok" ? "Inserted" : ok === "degraded" ? "Handle inserted" : "Failed");
      } else if (btn.dataset.refAction === "fork") {
        assignText(labelSpan, ok === "err" ? "Failed" : "Copied");
      } else {
        assignText(labelSpan, ok === "ok" ? "Copied" : ok === "degraded" ? "Handle copied" : "Failed");
      }
    }
    this.announceTransientStatus(message);
    this.agentRefTimers.set(btn, setTimeout(() => {
      delete btn.dataset.feedback;
      if (iconSlot) {
        iconSlot.replaceChildren(
          btn.dataset.refAction === "insert"
            ? insertIcon()
            : btn.dataset.refAction === "fork"
              ? forkIcon()
              : copyIcon(),
        );
      }
      if (labelSpan && btn.dataset.origLabel) assignText(labelSpan, btn.dataset.origLabel);
      this.agentRefTimers.delete(btn);
    }, ok === "ok" ? 1_400 : 2_400));
  }

  private buildAgentEntries(nowMs: number): Readonly<{
    live: UnifiedAgentEntry[];
    unverified: UnifiedAgentEntry[];
    past: UnifiedAgentEntry[];
    totalLiveSubagents: number;
    totalPast: number;
  }> {
    const live: UnifiedAgentEntry[] = [];
    const seenLiveHandles = new Set<string>();
    const seenQuickShells = new Set<string>();
    let totalLiveSubagents = 0;

    const listedQuickShell = this.host.kind === "overlay" ? this.host.listedQuickShell : undefined;
    for (const realm of this.inventory?.realms ?? []) {
      for (const srv of realm.servers) {
        for (const session of [...srv.sessions, ...withListedScopes(srv.ephemeralAgents ?? [], listedQuickShell)]) {
          const quickShell = isEphemeralAgent(session) ? session : undefined;
          if (quickShell) seenQuickShells.add(quickShell.draftScope);
          if (!isAgentOccupantEnabled(session.agent, this.agentPrefs)) continue;
          const occ = session.agent;
          const handle = occ.handle;
          if (handle) seenLiveHandles.add(handle);
          const reg = handle ? this.agentRegistryRecords.get(handle) : undefined;
          const role = [quickShell && occ.role === "ephemeral" ? undefined : occ.role, reg?.role === "ephemeral" ? undefined : reg?.role].find(Boolean);
          if (isSubagentRole(role)) totalLiveSubagents += 1;
          const provider = agentProviderDescriptor(occ.kind);
          const stateInfo = presentAgentState(occ, nowMs, session.outputActivity);
          const alias = occ.alias ?? reg?.alias;
          const title = occ.title ?? reg?.title;
          const launchCwd = occ.launchCwd ?? reg?.launchCwd;
          const displayTitle = agentDisplayTitle({
            alias,
            title,
            providerKind: occ.kind,
            launchCwd,
            terminalName: session.aliases[0]?.displayAlias || session.name,
          });
          const liveLastActiveAt = effectiveLiveAgentActivity(
            {
              ...(occ.reportedAt ? { reportedAt: occ.reportedAt } : {}),
              ...((occ.lastActiveAt ?? reg?.lastActiveAt) ? { lastActiveAt: occ.lastActiveAt ?? reg?.lastActiveAt } : {}),
            },
            session.outputActivity,
            nowMs,
          );
          live.push(Object.freeze({
            key: handle ?? session.draftScope,
            ...(handle ? { handle } : {}),
            status: "live" as const,
            providerKind: provider.kind,
            providerLabel: provider.label,
            monogram: provider.monogram,
            ...(occ.id ?? reg?.agentId ? { agentId: occ.id ?? reg?.agentId } : {}),
            ...(role ? { role } : {}),
            ...(alias ? { alias } : {}),
            ...(reg?.description ? { description: reg.description } : {}),
            ...(title ? { title } : {}),
            displayTitle,
            ...(launchCwd ? { launchCwd } : {}),
            ...(session.panePath ? { panePath: session.panePath } : {}),
            ...(session.panePathLossy ? { panePathLossy: true } : {}),
            ...(occ.firstSeenAt ?? reg?.firstSeenAt ? { firstSeenAt: occ.firstSeenAt ?? reg?.firstSeenAt } : {}),
            ...(liveLastActiveAt !== undefined ? { lastActiveAt: liveLastActiveAt } : {}),
            ...(reg?.revision ?? (occ.revision ? String(occ.revision) : undefined)
              ? { revision: reg?.revision ?? String(occ.revision) }
              : {}),
            tone: stateInfo.tone,
            stateLabel: stateInfo.label,
            terminalName: session.name,
            terminalKey: `${session.realm}/${session.server}/${session.name}`,
            terminalAlive: true,
            ...(isEphemeralAgent(session)
              ? { ephemeral: true, ephemeralDraftScope: session.draftScope, quickShell: session }
              : { liveSession: session }),
            ...(reg ? { record: reg } : {}),
          }));
        }
      }
    }

    const unverified: UnifiedAgentEntry[] = [];
    const past: UnifiedAgentEntry[] = [];
    const activeFilterKey = this.currentAgentFilterKey();
    const includeFilteredExtras = this.agentFilteredPastRecords.size > 0
      && this.agentFilteredRecordsKey === activeFilterKey
      && (this.agentSearchQuery.trim() !== "" || this.agentWorkspaceFilterId !== "" || this.agentTerminalFilter !== "");
    const seenPastHandles = new Set<string>();
    const combinedRecords: AgentRegistryRecord[] = Array.from(this.agentRegistryRecords.values());
    for (const rec of this.agentGroupPastRecords.values()) {
      if (!this.agentRegistryRecords.has(rec.handle)) combinedRecords.push(rec);
    }
    if (this.agentTerminalIncarnationFilter && this.agentIncarnationLoadedScope === this.agentTerminalIncarnationFilter.draftScope) {
      for (const rec of this.agentIncarnationRecords.values()) {
        if (!this.agentRegistryRecords.has(rec.handle) && !this.agentGroupPastRecords.has(rec.handle)) {
          combinedRecords.push(rec);
        }
      }
    }
    if (includeFilteredExtras) {
      for (const rec of this.agentFilteredPastRecords.values()) {
        if (!this.agentRegistryRecords.has(rec.handle) && !this.agentGroupPastRecords.has(rec.handle)) combinedRecords.push(rec);
      }
    }
    for (const rawRec of combinedRecords) {
      if (seenLiveHandles.has(rawRec.handle) || seenPastHandles.has(rawRec.handle)) continue;
      if (rawRec.status === "live") {
        // A broker from an earlier release does not list quick-shell agents, so
        // only the registry knows them.
        if (!rawRec.live?.ephemeral || seenQuickShells.has(rawRec.live.draftScope ?? "")) continue;
        if (!isAgentProviderEnabled(rawRec.provider.kind, this.agentPrefs)) continue;
        seenLiveHandles.add(rawRec.handle);
        const rec = rawRec;
        const role = rec.role === "ephemeral" ? undefined : rec.role;
        if (isSubagentRole(role)) totalLiveSubagents += 1;
        const lastTerm = rec.terminals[0];
        const liveState = presentAgentState({
          kind: rec.provider.kind,
          state: rec.live?.state ?? "unknown",
          presence: "reported",
          reportedAt: rec.lastActiveAt,
        }, nowMs);
        const displayTitle = agentDisplayTitle({
          alias: rec.alias,
          title: rec.title,
          providerKind: rec.provider.kind,
          launchCwd: rec.launchCwd,
          terminalName: lastTerm?.alias || lastTerm?.name,
        });
        const ephemTermName = rec.live?.terminal || lastTerm?.name;
        const ephemServer = rec.live?.server || lastTerm?.server;
        const ephemPanePath = rec.live?.panePath || lastTerm?.panePath;
        const ephemPaneLossy = Boolean(rec.live?.panePathLossy || lastTerm?.panePathLossy);
        const ephemScope = rec.live?.draftScope || lastTerm?.draftScope;
        live.push(Object.freeze({
          key: rec.handle,
          handle: rec.handle,
          status: "live" as const,
          providerKind: rec.provider.kind,
          providerLabel: rec.provider.label,
          monogram: rec.provider.monogram,
          agentId: rec.agentId,
          ...(role ? { role } : {}),
          ...(rec.alias ? { alias: rec.alias } : {}),
          ...(rec.description ? { description: rec.description } : {}),
          ...(rec.title ? { title: rec.title } : {}),
          displayTitle,
          ...(rec.launchCwd ? { launchCwd: rec.launchCwd } : {}),
          ...(ephemPanePath ? { panePath: ephemPanePath } : {}),
          ...(ephemPaneLossy ? { panePathLossy: true } : {}),
          ephemeral: true,
          ...(ephemScope ? { ephemeralDraftScope: ephemScope } : {}),
          firstSeenAt: rec.firstSeenAt,
          lastActiveAt: rec.lastActiveAt,
          revision: rec.revision,
          tone: liveState.tone,
          stateLabel: liveState.label,
          ...(ephemTermName ? { terminalName: ephemTermName } : {}),
          ...(ephemTermName && ephemServer ? { terminalKey: `${rec.realm}/${ephemServer}/${ephemTermName}` } : {}),
          terminalAlive: true,
          record: rec,
        }));
        continue;
      }
      if (!isAgentProviderEnabled(rawRec.provider.kind, this.agentPrefs)) continue;
      seenPastHandles.add(rawRec.handle);
      const rec = rawRec;
      const lastTerm = rec.terminals[0];
      const terminalAlive = Boolean(lastTerm?.alive);
      const liveTermSession = terminalAlive && lastTerm
        ? this.findLiveSessionByTerminal(lastTerm.realm, lastTerm.server, lastTerm.name, lastTerm.draftScope)
        : undefined;
      const displayTitle = agentDisplayTitle({
        alias: rec.alias,
        title: rec.title,
        providerKind: rec.provider.kind,
        launchCwd: rec.launchCwd,
        terminalName: lastTerm?.alias || lastTerm?.name,
      });
      const isUnknown = rec.status === "unknown";
      const builtEntry: UnifiedAgentEntry = Object.freeze({
        key: rec.handle,
        handle: rec.handle,
        status: isUnknown ? "unknown" as const : "past" as const,
        providerKind: rec.provider.kind,
        providerLabel: rec.provider.label,
        monogram: rec.provider.monogram,
        agentId: rec.agentId,
        ...(rec.role ? { role: rec.role } : {}),
        ...(rec.alias ? { alias: rec.alias } : {}),
        ...(rec.description ? { description: rec.description } : {}),
        ...(rec.title ? { title: rec.title } : {}),
        displayTitle,
        ...(rec.launchCwd ? { launchCwd: rec.launchCwd } : {}),
        firstSeenAt: rec.firstSeenAt,
        lastActiveAt: rec.lastActiveAt,
        ...(rec.endedAt !== undefined ? { endedAt: rec.endedAt } : {}),
        revision: rec.revision,
        tone: isUnknown ? "unknown" as const : "ended" as const,
        stateLabel: isUnknown ? "Unverified" : "Ended",
        ...(lastTerm ? { terminalName: lastTerm.name, terminalKey: `${lastTerm.realm}/${lastTerm.server}/${lastTerm.name}` } : {}),
        terminalAlive,
        ...(lastTerm?.ephemeral ? { ephemeral: true } : {}),
        ...(liveTermSession ? { liveSession: liveTermSession } : {}),
        record: rec,
      });
      if (isUnknown) unverified.push(builtEntry);
      else past.push(builtEntry);
    }
    unverified.sort((a, b) => (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0));
    past.sort((a, b) => (b.endedAt ?? b.lastActiveAt ?? 0) - (a.endedAt ?? a.lastActiveAt ?? 0));
    const totalPast = Math.max(this.agentRegistryCounts.past, past.length);
    return { live, unverified, past, totalLiveSubagents, totalPast };
  }

  private agentEntryMatchesFilters(entry: UnifiedAgentEntry, queryLower: string, includeSubagents: boolean): boolean {
    if (!includeSubagents && isSubagentRole(entry.role)) return false;
    if (this.agentTerminalIncarnationFilter) {
      const targetScope = this.agentTerminalIncarnationFilter.draftScope;
      if (entry.status === "live") {
        if ((entry.liveSession?.draftScope ?? entry.ephemeralDraftScope) !== targetScope) return false;
      } else {
        const hitScope = entry.record?.terminals.some((t) => t.draftScope === targetScope) ?? false;
        if (!hitScope) return false;
      }
    }
    if (this.agentFolderFilter) {
      const targetDir = normalizeComparablePath(this.agentFolderFilter);
      const launchMatch = normalizeComparablePath(entry.launchCwd) === targetDir;
      const liveMatch = normalizeComparablePath(entry.panePath ?? entry.liveSession?.panePath) === targetDir;
      if (!launchMatch && !liveMatch) return false;
    }
    if (this.agentTerminalFilter) {
      const hitHistory = entry.record?.terminals.some((t) => `${t.realm}/${t.server}/${t.name}` === this.agentTerminalFilter) ?? false;
      if (entry.status === "live") {
        if (entry.terminalKey !== this.agentTerminalFilter && !hitHistory) return false;
      } else if (!hitHistory) {
        return false;
      }
    }
    if (this.agentWorkspaceFilterId) {
      if (entry.status === "live" && entry.liveSession) {
        if (!this.sessionInWorkspace(entry.liveSession, this.agentWorkspaceFilterId)) return false;
      } else if (entry.quickShell?.workspaceScope) {
        if ((this.quickShellHome(entry.quickShell)?.workspaceId ?? UNASSIGNED_AGENT_GROUP_KEY) !== this.agentWorkspaceFilterId) return false;
      } else if (entry.record) {
        const lw = entry.record.lastWorkspace;
        const liveWsIds = new Set(this.workspaceRecords.map((r) => r.workspaceId));
        if (this.agentWorkspaceFilterId === UNASSIGNED_AGENT_GROUP_KEY) {
          if (lw) {
            if (!lw.deleted && liveWsIds.has(lw.id)) return false;
          } else if (entry.record.workspaces.length > 0 || entry.record.currentWorkspaces.length > 0) {
            return false;
          }
        } else {
          const hit = (lw !== undefined && !lw.deleted && lw.id === this.agentWorkspaceFilterId)
            || entry.record.workspaces.some((w) => w.id === this.agentWorkspaceFilterId)
            || entry.record.currentWorkspaces.some((w) => w.id === this.agentWorkspaceFilterId);
          if (!hit) return false;
        }
      }
    }
    if (queryLower) {
      const terminal = entry.status === "live" ? entry.liveSession ?? entry.quickShell : undefined;
      if (terminal && sessionMatchesAgentSearch(terminal, queryLower, this.workspaceNamesForTerminal(terminal))) return true;
      if (entry.ephemeral && "quick shell".includes(queryLower)) return true;
      const haystacks: string[] = [
        entry.displayTitle,
        entry.providerKind,
        entry.providerLabel,
        entry.monogram,
      ];
      if (entry.handle) haystacks.push(entry.handle);
      if (entry.alias) haystacks.push(entry.alias);
      if (entry.description) haystacks.push(entry.description);
      if (entry.title) haystacks.push(entry.title);
      if (entry.agentId) haystacks.push(entry.agentId);
      if (entry.launchCwd) haystacks.push(entry.launchCwd);
      if (entry.terminalName) haystacks.push(entry.terminalName);
      if (entry.record) {
        for (const t of entry.record.terminals) haystacks.push(t.name, t.server, t.realm, ...(t.alias ? [t.alias] : []));
        for (const w of entry.record.workspaces) haystacks.push(w.name);
        for (const w of entry.record.currentWorkspaces) haystacks.push(w.name);
        if (entry.record.lastWorkspace) haystacks.push(entry.record.lastWorkspace.name);
      }
      if (!haystacks.some((h) => h.toLowerCase().includes(queryLower))) return false;
    }
    return true;
  }

  private renderAgentsSection(fromPoll = false): void {
    this.syncAgentWorkspaceFilterOptions();
    const nowMs = Date.now();
    const { live: allLive, unverified: allUnverified, past: allPast, totalLiveSubagents, totalPast } = this.buildAgentEntries(nowMs);

    // Precompute exact earlier-ended agent counts per live terminal incarnation
    // (matched strictly by draftScope, never mutable tmux session name).
    const earlierCountByDraftScope = new Map<string, number>();
    for (const entry of [...allUnverified, ...allPast]) {
      const seenScopesForRec = new Set<string>();
      for (const term of entry.record?.terminals ?? []) {
        if (!term.draftScope || seenScopesForRec.has(term.draftScope)) continue;
        seenScopesForRec.add(term.draftScope);
        earlierCountByDraftScope.set(term.draftScope, (earlierCountByDraftScope.get(term.draftScope) ?? 0) + 1);
      }
    }

    // Handle deep-link target auto-adjustment so the requested agent becomes visible & expanded.
    let deepLinkPastWorkspaceKey: string | undefined;
    if (this.pendingAgentFocusHandle) {
      const targetHandle = this.pendingAgentFocusHandle;
      const inLive = allLive.find((e) => e.handle === targetHandle);
      const inUnverified = allUnverified.find((e) => e.handle === targetHandle);
      const inPastIdx = allPast.findIndex((e) => e.handle === targetHandle);
      const targetEntry = inLive ?? inUnverified ?? (inPastIdx >= 0 ? allPast[inPastIdx] : undefined);
      if (targetEntry) {
        if (targetEntry.status === "past" && this.agentStatusFilter === "live") this.agentStatusFilter = "all";
        if (targetEntry.status !== "past" && this.agentStatusFilter === "past") this.agentStatusFilter = "all";
        if (isSubagentRole(targetEntry.role) && !(this.agentIncludeSubagents ?? this.agentPrefs.showSubagents)) {
          this.agentIncludeSubagents = true;
        }
        if (inPastIdx >= 0) {
          const wsByIdTmp = new Map(this.workspaceRecords.map((r) => [r.workspaceId, r]));
          const activeIdTmp = this.host.kind === "overlay" ? this.host.activeWorkspaceId() : undefined;
          const activeNameTmp = this.host.kind === "overlay" ? (this.host.activeWorkspaceName() ?? "Current workspace") : undefined;
          const liveScopesTmp = this.host.kind === "overlay" ? this.host.activeSessionScopes() : undefined;
          const curWsTmp: AgentGroupCurrentWorkspace | undefined = this.host.kind === "overlay" && liveScopesTmp && liveScopesTmp.size > 0
            ? Object.freeze({ id: activeIdTmp ?? "scratch", name: activeNameTmp ?? "Current workspace", scratch: !activeIdTmp, liveScopes: liveScopesTmp })
            : undefined;
          const placement = this.resolveRecordWorkspacePlacement(targetEntry, curWsTmp, wsByIdTmp);
          deepLinkPastWorkspaceKey = placement.workspaceKey;
          this.expandedAgentPastDrawers.add(placement.workspaceKey);
          this.expandedPastOnlyGroups.add(placement.groupKey);
          this.deepLinkedAgentGroups.add(placement.groupKey);
          this.collapsedGroups.delete(`agents:${placement.groupKey}`);
          // Use within-group index (not global index) so deep-linking does not
          // artificially inflate pagination limit beyond the group's own count.
          let withinGroupIdx = 0;
          for (let i = 0; i < inPastIdx; i += 1) {
            const peer = allPast[i]!;
            if (this.resolveRecordWorkspacePlacement(peer, curWsTmp, wsByIdTmp).workspaceKey === placement.workspaceKey) {
              withinGroupIdx += 1;
            }
          }
          const curLim = this.agentPastLimitByGroup.get(placement.workspaceKey) ?? AGENT_PAST_PAGE_STEP;
          if (withinGroupIdx >= curLim) {
            this.agentPastLimitByGroup.set(
              placement.workspaceKey,
              Math.ceil((withinGroupIdx + 1) / AGENT_PAST_PAGE_STEP) * AGENT_PAST_PAGE_STEP,
            );
          }
        } else if (targetEntry.status === "live" && targetEntry.liveSession) {
          const activeIdTmp = this.host.kind === "overlay" ? this.host.activeWorkspaceId() : undefined;
          const liveScopesTmp = this.host.kind === "overlay" ? this.host.activeSessionScopes() : undefined;
          if (liveScopesTmp?.has(targetEntry.liveSession.draftScope)) {
            const gk = `current:${activeIdTmp ?? "scratch"}`;
            this.deepLinkedAgentGroups.add(gk);
            this.collapsedGroups.delete(`agents:${gk}`);
          } else {
            const wsIds = buildSavedWorkspaceIdsIndex(this.workspaceRecords)(targetEntry.liveSession);
            const gk = wsIds[0] ? `saved:${wsIds[0]}` : UNASSIGNED_AGENT_GROUP_KEY;
            this.deepLinkedAgentGroups.add(gk);
            this.collapsedGroups.delete(`agents:${gk}`);
          }
        } else if (targetEntry.status === "live") {
          this.deepLinkedAgentGroups.add(QUICK_SHELL_AGENT_GROUP_KEY);
          this.collapsedGroups.delete(`agents:${QUICK_SHELL_AGENT_GROUP_KEY}`);
        }
      }
    }

    const includeSubagents = this.agentIncludeSubagents ?? this.agentPrefs.showSubagents;
    const totalSubagents = Math.max(totalLiveSubagents, this.agentRegistryCounts.subagents);
    this.agentSubagentsToggle.hidden = totalSubagents === 0;
    if (!this.agentSubagentsToggle.hidden) {
      this.agentSubagentsToggle.setAttribute("aria-pressed", String(includeSubagents));
      this.agentSubagentsToggle.replaceChildren(
        element("span", undefined, "Sub-agents"),
        element("span", "dashboard-pill", String(totalSubagents)),
      );
      this.agentSubagentsToggle.title = includeSubagents ? "Hide sub-agent and worker sessions" : "Show sub-agent and worker sessions";
    }

    for (const btn of Array.from(this.agentViewSegmented.children)) {
      const vm = (btn as HTMLElement).dataset.agentView;
      btn.setAttribute("aria-pressed", String(vm === this.agentViewMode));
    }
    this.agentSegmentedModes.hidden = this.agentViewMode === "lineage";
    for (const btn of Array.from(this.agentSegmentedModes.children)) {
      const mode = (btn as HTMLElement).dataset.statusMode;
      btn.setAttribute("aria-pressed", String(mode === this.agentStatusFilter));
    }

    if (this.agentTerminalIncarnationFilter) {
      assignText(this.agentTerminalChipLabel, `Terminal: ${this.agentTerminalIncarnationFilter.label}`);
      this.agentTerminalChip.title = `Timeline for terminal ${this.agentTerminalIncarnationFilter.label}`;
      this.agentTerminalChip.hidden = false;
    } else if (this.agentTerminalFilter) {
      const shortName = this.agentTerminalFilter.split("/").pop() || this.agentTerminalFilter;
      assignText(this.agentTerminalChipLabel, `Terminal: ${shortName}`);
      this.agentTerminalChip.title = this.agentTerminalFilter;
      this.agentTerminalChip.hidden = false;
    } else {
      this.agentTerminalChip.hidden = true;
    }

    if (this.agentFolderFilter) {
      const tail = this.agentFolderFilter.split("/").filter(Boolean).slice(-2).join("/") || this.agentFolderFilter;
      assignText(this.agentFolderChipLabel, `Folder: ${tail}`);
      this.agentFolderChip.title = `Same folder: ${this.agentFolderFilter}`;
      this.agentFolderChip.hidden = false;
    } else {
      this.agentFolderChip.hidden = true;
    }

    const queryTrimmed = this.agentSearchQuery.trim();
    const queryLower = queryTrimmed.toLowerCase();
    const hasFilter = queryLower !== ""
      || this.agentWorkspaceFilterId !== ""
      || this.agentTerminalFilter !== ""
      || this.agentFolderFilter !== ""
      || this.agentTerminalIncarnationFilter !== undefined;

    if (this.agentViewMode === "lineage") {
      this.renderAgentLineageSection(allLive, [...allUnverified, ...allPast], includeSubagents, queryLower, hasFilter, nowMs, fromPoll);
      return;
    }

    const matchedLive = this.agentStatusFilter === "past"
      ? []
      : allLive.filter((e) => this.agentEntryMatchesFilters(e, queryLower, includeSubagents));
    const matchedUnverified = this.agentStatusFilter === "past"
      ? []
      : allUnverified.filter((e) => this.agentEntryMatchesFilters(e, queryLower, includeSubagents));
    const matchedPast = this.agentStatusFilter === "live"
      ? []
      : allPast.filter((e) => this.agentEntryMatchesFilters(e, queryLower, includeSubagents));

    // Update .dashboard-results count string.
    let countLabel = "";
    if (hasFilter) {
      const denom = this.agentStatusFilter === "live"
        ? allLive.length + allUnverified.length
        : this.agentStatusFilter === "past"
          ? totalPast
          : allLive.length + allUnverified.length + totalPast;
      const num = matchedLive.length + matchedUnverified.length + matchedPast.length;
      countLabel = `${num} of ${denom}`;
    } else if (this.agentStatusFilter === "live") {
      countLabel = matchedUnverified.length > 0
        ? `${matchedLive.length} live · ${matchedUnverified.length} unverified`
        : `${matchedLive.length} live`;
    } else if (this.agentStatusFilter === "past") {
      countLabel = `${totalPast} past`;
    } else {
      countLabel = matchedUnverified.length > 0
        ? `${matchedLive.length} live · ${matchedUnverified.length} unverified · ${totalPast} past`
        : `${matchedLive.length} live · ${totalPast} past`;
    }
    if (this.agentResultStatus.textContent !== countLabel) assignText(this.agentResultStatus, countLabel);

    // Capture keyboard focus inside the Agents list before rebuilding cards so
    // focus never drops to <body> across refreshes, paging, or toggles (P0-1).
    const activeBefore = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const activeCardKey = activeBefore?.closest<HTMLElement>(".agent-card")?.dataset.agentKey;
    const activeFocusSlot = activeBefore?.dataset.focusSlot;
    const activeGroupCollapse = activeBefore?.classList.contains("agent-group__collapse")
      ? activeBefore.closest<HTMLElement>(".agent-group")?.dataset.groupKey
      : undefined;
    const activeDrawerToggleKey = activeBefore?.classList.contains("agent-past-drawer__toggle")
      ? activeBefore.dataset.workspaceKey
      : undefined;
    const activeLoadMoreKey = activeBefore?.classList.contains("agent-past-more")
      ? (activeBefore.dataset.workspaceKey ?? "__flat__")
      : undefined;

    const sections: HTMLElement[] = [];
    if (this.agentRegistryError && this.agentStatusFilter !== "live") {
      sections.push(element("p", "failure", this.agentRegistryError));
    }

    // Flat newest-first terminal timeline when filtering by a specific live
    // terminal incarnation ("N earlier" chip) — avoids workspace wrapper nesting.
    if (this.agentTerminalIncarnationFilter) {
      const timelineEntries = [...matchedLive, ...matchedUnverified, ...matchedPast].sort((a, b) => {
        if ((a.status === "live") !== (b.status === "live")) return a.status === "live" ? -1 : 1;
        const ta = a.endedAt ?? a.lastActiveAt ?? 0;
        const tb = b.endedAt ?? b.lastActiveAt ?? 0;
        return tb - ta;
      });
      if (timelineEntries.length > 0) {
        const timelineSec = element("section", "agent-timeline");
        timelineSec.setAttribute("aria-label", `Agents in ${this.agentTerminalIncarnationFilter.label}`);
        const list = element("div", "agent-group__list");
        for (const entry of timelineEntries) {
          const delName = entry.record?.lastWorkspace?.deleted ? entry.record.lastWorkspace.name : undefined;
          list.append(this.createAgentCardElement(entry, [], nowMs, delName ? { deletedWorkspaceName: delName } : undefined));
        }
        timelineSec.append(list);
        sections.push(timelineSec);
      }
      this.agentGroupNodes.clear();
    } else {
      // Unified workspace-grouped rendering across Live, Past, and All modes.
      const workspaceById = new Map(this.workspaceRecords.map((r) => [r.workspaceId, r]));
      const workspaceOrderById = new Map(this.workspaceRecords.map((r, idx) => [r.workspaceId, idx]));
      const activeId = this.host.kind === "overlay" ? this.host.activeWorkspaceId() : undefined;
      const activeName = this.host.kind === "overlay" ? (this.host.activeWorkspaceName() ?? "Current workspace") : undefined;
      const liveScopes = this.host.kind === "overlay" ? this.host.activeSessionScopes() : undefined;
      const leafOrder = this.host.kind === "overlay" ? this.host.activeSessionLeafOrder?.() : undefined;
      const currentWs: AgentGroupCurrentWorkspace | undefined = this.host.kind === "overlay" && liveScopes && liveScopes.size > 0
        ? Object.freeze({
          id: activeId ?? "scratch",
          name: activeName ?? "Current workspace",
          scratch: !activeId,
          liveScopes,
          ...(leafOrder && leafOrder.length > 0 ? { leafOrder } : {}),
        })
        : undefined;
      let savedSpecs = savedWorkspaceGroupSpecs(this.workspaceRecords, activeId);
      if (this.agentWorkspaceFilterId && this.agentWorkspaceFilterId !== UNASSIGNED_AGENT_GROUP_KEY && this.agentWorkspaceFilterId !== activeId) {
        const prioritized = savedSpecs.find((s) => s.id === this.agentWorkspaceFilterId);
        if (prioritized) savedSpecs = [prioritized, ...savedSpecs.filter((s) => s.id !== this.agentWorkspaceFilterId)];
      }

      type WorkspaceAgentBucket = {
        groupKey: string;
        workspaceKey: string;
        kind: AgentGroupKind;
        workspaceId?: string;
        label: string;
        scratch: boolean;
        orderRank: number;
        liveItems: Array<Readonly<{ entry: UnifiedAgentEntry; extraWorkspaces: readonly string[] }>>;
        unverifiedItems: Array<Readonly<{ entry: UnifiedAgentEntry; deletedWorkspaceName?: string }>>;
        pastItems: Array<Readonly<{ entry: UnifiedAgentEntry; deletedWorkspaceName?: string }>>;
        latestPastEndedAt: number;
        serverPastCount: number;
      };
      const buckets = new Map<string, WorkspaceAgentBucket>();
      const ensureBucket = (spec: Readonly<{
        groupKey: string;
        workspaceKey: string;
        kind: AgentGroupKind;
        workspaceId?: string;
        label: string;
        scratch: boolean;
      }>): WorkspaceAgentBucket => {
        let bucket = buckets.get(spec.groupKey);
        if (!bucket) {
          const orderRank = spec.kind === "current"
            ? -1
            : spec.kind === "ephemeral"
            ? -0.5
            : spec.kind === "saved" && spec.workspaceId
              ? (workspaceOrderById.get(spec.workspaceId) ?? 10_000)
              : 100_000;
          bucket = {
            groupKey: spec.groupKey,
            workspaceKey: spec.workspaceKey,
            kind: spec.kind,
            ...(spec.workspaceId ? { workspaceId: spec.workspaceId } : {}),
            label: spec.label,
            scratch: spec.scratch,
            orderRank,
            liveItems: [],
            unverifiedItems: [],
            pastItems: [],
            latestPastEndedAt: 0,
            serverPastCount: 0,
          };
          buckets.set(spec.groupKey, bucket);
        }
        return bucket;
      };

      if (matchedLive.length > 0) {
        const groupable = matchedLive
          .filter((e): e is UnifiedAgentEntry & { liveSession: DashboardSession } => e.liveSession !== undefined)
          .map((e) => ({
            session: e.liveSession,
            tone: (e.tone === "ended" ? "unknown" : e.tone) as ReturnType<typeof presentAgentState>["tone"],
            entry: e,
          }));
        const liveGroups = groupAgentsByWorkspace(groupable, {
          current: currentWs,
          saved: savedSpecs,
          savedIdsForSession: buildSavedWorkspaceIdsIndex(this.workspaceRecords),
        });
        for (const group of liveGroups) {
          const workspaceKey = group.workspaceId ?? UNASSIGNED_AGENT_GROUP_KEY;
          const bucket = ensureBucket({
            groupKey: group.key,
            workspaceKey,
            kind: group.kind,
            ...(group.workspaceId ? { workspaceId: group.workspaceId } : {}),
            label: group.label,
            scratch: group.scratch,
          });
          for (const item of group.items) {
            bucket.liveItems.push(Object.freeze({
              entry: item.entry,
              extraWorkspaces: group.extraWorkspaces.get(item.session.draftScope) ?? [],
            }));
          }
        }
        // Same place and order as the quick shells in the header menu.
        const pageScope = this.host.kind === "overlay" ? this.host.quickShellScope?.() : undefined;
        const belongsHere = (entry: UnifiedAgentEntry) => pageScope !== undefined && entry.quickShell?.workspaceScope === pageScope;
        const quickShellEntries = matchedLive.filter((entry) => entry.liveSession === undefined)
          .sort((a, b) => Number(b.tone === "attention") - Number(a.tone === "attention")
            || Number(belongsHere(b)) - Number(belongsHere(a))
            || (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0));
        for (const entry of quickShellEntries) {
          ensureBucket({
            groupKey: QUICK_SHELL_AGENT_GROUP_KEY,
            workspaceKey: QUICK_SHELL_AGENT_GROUP_KEY,
            kind: "ephemeral",
            label: QUICK_SHELL_AGENT_GROUP_LABEL,
            scratch: false,
          }).liveItems.push(Object.freeze({ entry, extraWorkspaces: [] }));
        }
      }

      for (const entry of matchedUnverified) {
        const p = this.resolveRecordWorkspacePlacement(entry, currentWs, workspaceById);
        const bucket = ensureBucket(p);
        bucket.unverifiedItems.push(Object.freeze({
          entry,
          ...(p.deletedWorkspaceName ? { deletedWorkspaceName: p.deletedWorkspaceName } : {}),
        }));
      }

      for (const entry of matchedPast) {
        const p = this.resolveRecordWorkspacePlacement(entry, currentWs, workspaceById);
        const bucket = ensureBucket(p);
        bucket.pastItems.push(Object.freeze({
          entry,
          ...(p.deletedWorkspaceName ? { deletedWorkspaceName: p.deletedWorkspaceName } : {}),
        }));
        const ts = entry.endedAt ?? entry.lastActiveAt ?? 0;
        if (ts > bucket.latestPastEndedAt) bucket.latestPastEndedAt = ts;
      }

      // Include server-known workspace past counts so workspaces whose past
      // sessions sit beyond page 1 still surface accurately in All & Past modes.
      const pastByWsCounts = !hasFilter && this.agentStatusFilter !== "live"
        ? this.agentRegistryCounts.pastByWorkspace
        : undefined;
      if (pastByWsCounts) {
        for (const [wsKey, rawCount] of Object.entries(pastByWsCounts)) {
          if (rawCount <= 0) continue;
          if (wsKey === UNASSIGNED_AGENT_GROUP_KEY) {
            const b = ensureBucket({
              groupKey: UNASSIGNED_AGENT_GROUP_KEY,
              workspaceKey: UNASSIGNED_AGENT_GROUP_KEY,
              kind: "none",
              label: UNASSIGNED_AGENT_GROUP_LABEL,
              scratch: false,
            });
            b.serverPastCount = Math.max(b.serverPastCount, rawCount);
          } else if (currentWs && !currentWs.scratch && currentWs.id === wsKey) {
            const b = ensureBucket({
              groupKey: `current:${wsKey}`,
              workspaceKey: wsKey,
              kind: "current",
              workspaceId: wsKey,
              label: currentWs.name,
              scratch: false,
            });
            b.serverPastCount = Math.max(b.serverPastCount, rawCount);
          } else if (workspaceById.has(wsKey)) {
            const wsRec = workspaceById.get(wsKey)!;
            const b = ensureBucket({
              groupKey: `saved:${wsKey}`,
              workspaceKey: wsKey,
              kind: "saved",
              workspaceId: wsKey,
              label: wsRec.name,
              scratch: false,
            });
            b.serverPastCount = Math.max(b.serverPastCount, rawCount);
          } else {
            // Deleted workspace whose server past count hasn't been bucketed under __none__ yet.
            const b = ensureBucket({
              groupKey: UNASSIGNED_AGENT_GROUP_KEY,
              workspaceKey: UNASSIGNED_AGENT_GROUP_KEY,
              kind: "none",
              label: UNASSIGNED_AGENT_GROUP_LABEL,
              scratch: false,
            });
            b.serverPastCount += rawCount;
          }
        }
      }

      const orderedBuckets = Array.from(buckets.values()).filter((b) => {
        const activeCount = b.liveItems.length + b.unverifiedItems.length;
        const pastTotal = Math.max(b.pastItems.length, b.serverPastCount);
        if (this.agentStatusFilter === "live") return activeCount > 0;
        if (this.agentStatusFilter === "past") return pastTotal > 0;
        return activeCount > 0 || pastTotal > 0;
      });
      orderedBuckets.sort((a, b) => {
        const aHasActive = a.liveItems.length + a.unverifiedItems.length > 0;
        const bHasActive = b.liveItems.length + b.unverifiedItems.length > 0;
        if (aHasActive !== bHasActive) return aHasActive ? -1 : 1;
        if (aHasActive && bHasActive) {
          return a.orderRank - b.orderRank || a.label.localeCompare(b.label);
        }
        // Past-only groups: keep deterministic workspace strip order (with
        // "Not in a workspace" last) so expanding an unloaded group never
        // causes groups to jump around under the operator's pointer.
        if ((a.kind === "none") !== (b.kind === "none")) return a.kind === "none" ? 1 : -1;
        return a.orderRank - b.orderRank || a.label.localeCompare(b.label);
      });

      const activeGroupKeys = new Set<string>();
      for (const bucket of orderedBuckets) {
        activeGroupKeys.add(bucket.groupKey);
        const activeCount = bucket.liveItems.length + bucket.unverifiedItems.length;
        const pastTotal = this.agentStatusFilter === "live"
          ? 0
          : Math.max(bucket.pastItems.length, hasFilter ? 0 : bucket.serverPastCount);
        const isPastOnly = activeCount === 0 && pastTotal > 0;

        let gv = this.agentGroupNodes.get(bucket.groupKey);
        if (!gv) {
          const section = element("section", "realm-card agent-group");
          section.dataset.groupKey = bucket.groupKey;
          const head = element("div", "agent-group__head");
          const toggle = element("button", "server-collapse agent-group__collapse");
          toggle.type = "button";
          const iconHost = element("span", "agent-group__icon");
          const titleEl = element("h3", "agent-group__name");
          const currentPill = element("span", "dashboard-pill dashboard-pill--accent", "Current");
          const headEnd = element("div", "agent-group__head-end");
          const countPill = element("span", "dashboard-pill agent-group__count");
          const openLink = element("a", "agent-group__open");
          openLink.append(arrowRightIcon("dashboard-control-icon"));
          openLink.addEventListener("click", (event) => {
            if (!event.isTrusted || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            const wsId = openLink.dataset.workspaceId;
            if (wsId) {
              try { stageWorkspaceOpenIntent(window.sessionStorage, wsId); } catch { /* best-effort direct open */ }
            }
          });
          headEnd.append(countPill, openLink);
          head.append(toggle, iconHost, titleEl, currentPill, headEnd);
          const body = element("div", "agent-group__body");
          const list = element("div", "agent-group__list");
          body.append(list);
          section.append(head, body);
          gv = { el: section, toggle, iconHost, titleEl, currentPill, countPill, openLink, body, list, key: bucket.groupKey };
          this.agentGroupNodes.set(bucket.groupKey, gv);
        }

        const collapseKey = `agents:${bucket.groupKey}`;
        const defaultCollapsedPastOnly = this.agentStatusFilter === "all" && isPastOnly;
        const hasDeepLinkInBucket = Boolean(
          this.pendingAgentFocusHandle && (
            bucket.liveItems.some((i) => i.entry.handle === this.pendingAgentFocusHandle)
            || bucket.unverifiedItems.some((i) => i.entry.handle === this.pendingAgentFocusHandle)
            || bucket.pastItems.some((i) => i.entry.handle === this.pendingAgentFocusHandle)
          ),
        );
        const collapsed = defaultCollapsedPastOnly
          ? (!hasFilter && !hasDeepLinkInBucket && !this.expandedPastOnlyGroups.has(bucket.groupKey))
          : effectiveCollapse(
            this.collapsedGroups.has(collapseKey) && !this.deepLinkedAgentGroups.has(bucket.groupKey),
            queryLower !== "" || hasDeepLinkInBucket,
          );

        gv.toggle.onclick = () => {
          if (defaultCollapsedPastOnly) {
            if (this.expandedPastOnlyGroups.has(bucket.groupKey)) {
              this.expandedPastOnlyGroups.delete(bucket.groupKey);
            } else {
              this.expandedPastOnlyGroups.add(bucket.groupKey);
              if (bucket.pastItems.length === 0 && bucket.serverPastCount > 0 && !this.agentGroupPastExhausted.has(bucket.workspaceKey)) {
                void this.loadPastForWorkspaceGroup(bucket.workspaceKey, false);
              }
            }
          } else {
            this.deepLinkedAgentGroups.delete(bucket.groupKey);
            if (this.collapsedGroups.has(collapseKey)) this.collapsedGroups.delete(collapseKey);
            else this.collapsedGroups.add(collapseKey);
            writeCollapsedGroups(window.localStorage, this.collapsedGroups);
          }
          this.renderAgentsSection();
        };

        gv.el.dataset.groupKind = bucket.kind;
        gv.el.dataset.pastOnly = isPastOnly ? "true" : "false";
        const iconVariant = bucket.kind === "ephemeral" ? "shell" : bucket.kind === "current" ? (bucket.scratch ? "scratch" : "open") : "closed";
        if (gv.iconHost.dataset.variant !== iconVariant) {
          gv.iconHost.dataset.variant = iconVariant;
          gv.iconHost.replaceChildren(iconVariant === "shell"
            ? shellIcon("agent-group__folder-icon")
            : workspaceFolderIcon(iconVariant, "agent-group__folder-icon"));
        }
        assignText(gv.titleEl, bucket.label);
        gv.titleEl.title = bucket.label;
        gv.currentPill.hidden = bucket.kind !== "current";
        assignText(
          gv.countPill,
          isPastOnly && this.agentStatusFilter === "all"
            ? `${pastTotal} past`
            : String(this.agentStatusFilter === "past" ? pastTotal : activeCount),
        );
        const showOpenLink = this.host.kind === "page" && bucket.kind === "saved" && bucket.workspaceId !== undefined;
        gv.openLink.hidden = !showOpenLink;
        if (showOpenLink && bucket.workspaceId) {
          gv.openLink.href = workspaceURL(window.location.href, bucket.label);
          gv.openLink.dataset.workspaceId = bucket.workspaceId;
          gv.openLink.setAttribute("aria-label", `Open workspace ${bucket.label}`);
          gv.openLink.title = `Open workspace ${bucket.label}`;
        }

        const groupLimit = this.agentPastLimitByGroup.get(bucket.workspaceKey) ?? AGENT_PAST_PAGE_STEP;
        const buildPastMoreButton = (): HTMLButtonElement | undefined => {
          const shownCount = Math.min(bucket.pastItems.length, groupLimit);
          const hasHiddenLoaded = bucket.pastItems.length > shownCount;
          const wsLoading = this.agentGroupPastLoading.has(bucket.workspaceKey);
          const wsExhausted = this.agentGroupPastExhausted.has(bucket.workspaceKey);
          const filterKey = hasFilter ? this.currentAgentFilterKey() : "";
          const hasMoreServer = hasFilter
            ? (Boolean(this.agentRegistryNextCursor) && !this.agentFilteredExhausted.has(filterKey))
            : (!wsExhausted && (bucket.pastItems.length < bucket.serverPastCount || Boolean(this.agentRegistryNextCursor && bucket.pastItems.length >= groupLimit)));
          if (!hasHiddenLoaded && !hasMoreServer) return undefined;
          const moreBtn = element(
            "button",
            "agent-past-more",
            wsLoading || this.agentRegistryLoadingMore
              ? "Loading\u2026"
              : hasFilter && !hasHiddenLoaded
                ? "Search older history"
                : "Show 10 more",
          );
          moreBtn.type = "button";
          moreBtn.dataset.workspaceKey = bucket.workspaceKey;
          // Use aria-disabled (never native disabled) while loading so keyboard
          // focus stays anchored on the button until the new rows arrive.
          if (wsLoading || this.agentRegistryLoadingMore) {
            moreBtn.setAttribute("aria-disabled", "true");
            moreBtn.dataset.busy = "true";
          }
          moreBtn.addEventListener("click", () => {
            if (this.agentGroupPastLoading.has(bucket.workspaceKey) || this.agentRegistryLoadingMore) return;
            if (hasFilter) {
              this.pendingPastFocusTarget = Object.freeze({ workspaceKey: bucket.workspaceKey, previousShownCount: shownCount });
              this.agentPastLimitByGroup.set(bucket.workspaceKey, groupLimit + AGENT_PAST_PAGE_STEP);
              void this.loadMorePastAgents();
              return;
            }
            if (bucket.pastItems.length > shownCount || wsExhausted) {
              this.pendingPastFocusTarget = Object.freeze({ workspaceKey: bucket.workspaceKey, previousShownCount: shownCount });
              this.agentPastLimitByGroup.set(bucket.workspaceKey, groupLimit + AGENT_PAST_PAGE_STEP);
              this.renderAgentsSection();
              return;
            }
            void this.loadPastForWorkspaceGroup(bucket.workspaceKey, true, shownCount);
          });
          return moreBtn;
        };

        const appendEmptyPastExplanation = (targetList: HTMLElement): void => {
          if (this.agentGroupPastLoading.has(bucket.workspaceKey)) {
            targetList.append(element("p", "agent-past-drawer__loading", "Loading past agents\u2026"));
            return;
          }
          const hiddenSubCountInGroup = !includeSubagents
            ? allPast.filter((e) =>
              isSubagentRole(e.role)
              && this.resolveRecordWorkspacePlacement(e, currentWs, workspaceById).workspaceKey === bucket.workspaceKey
              && this.agentEntryMatchesFilters(e, queryLower, true)).length
            : 0;
          if (hiddenSubCountInGroup > 0) {
            const noteRow = element("div", "agent-past-drawer__empty");
            noteRow.append(element("span", undefined, `${hiddenSubCountInGroup} hidden ${hiddenSubCountInGroup === 1 ? "sub-agent" : "sub-agents"}`));
            const showBtn = element("button", "agent-past-drawer__show-subs", "Show sub-agents");
            showBtn.type = "button";
            showBtn.addEventListener("click", () => {
              this.agentIncludeSubagents = true;
              this.renderAgentsSection();
            });
            noteRow.append(showBtn);
            targetList.append(noteRow);
          } else if (!hasFilter && bucket.serverPastCount > 0 && !this.agentGroupPastExhausted.has(bucket.workspaceKey)) {
            targetList.append(element("p", "agent-past-drawer__loading", "Past sessions not loaded yet \u2014 click Show 10 more to load."));
          } else {
            targetList.append(element("p", "agent-past-drawer__loading", "No visible past agents in this workspace (may be filtered by provider or sub-agent settings)."));
          }
        };

        const bodyChildren: HTMLElement[] = [];
        const cards: HTMLElement[] = [];
        if (this.agentStatusFilter !== "past") {
          for (const item of bucket.liveItems) {
            const scope = item.entry.liveSession?.draftScope ?? item.entry.ephemeralDraftScope;
            const earlierCount = scope ? (earlierCountByDraftScope.get(scope) ?? 0) : 0;
            cards.push(this.createAgentCardElement(
              item.entry,
              item.extraWorkspaces,
              nowMs,
              earlierCount > 0 ? { earlierTerminalCount: earlierCount } : undefined,
            ));
          }
          for (const item of bucket.unverifiedItems) {
            cards.push(this.createAgentCardElement(
              item.entry,
              [],
              nowMs,
              item.deletedWorkspaceName ? { deletedWorkspaceName: item.deletedWorkspaceName } : undefined,
            ));
          }
        }

        if (this.agentStatusFilter === "past" || isPastOnly) {
          const shownPast = bucket.pastItems.slice(0, groupLimit);
          for (const item of shownPast) {
            cards.push(this.createAgentCardElement(
              item.entry,
              [],
              nowMs,
              item.deletedWorkspaceName ? { deletedWorkspaceName: item.deletedWorkspaceName } : undefined,
            ));
          }
          gv.list.replaceChildren(...cards);
          if (shownPast.length === 0) {
            appendEmptyPastExplanation(gv.list);
          }
          bodyChildren.push(gv.list);
          const moreBtn = buildPastMoreButton();
          if (moreBtn) bodyChildren.push(moreBtn);
        } else {
          gv.list.replaceChildren(...cards);
          bodyChildren.push(gv.list);
          // In All mode, workspaces with both live/unverified AND past sessions
          // get a quiet collapsed-by-default inner drawer underneath live cards.
          if (this.agentStatusFilter === "all" && pastTotal > 0) {
            const drawerExpanded = hasFilter
              ? !this.collapsedAgentPastDrawersDuringFilter.has(bucket.workspaceKey)
              : (deepLinkPastWorkspaceKey === bucket.workspaceKey || this.expandedAgentPastDrawers.has(bucket.workspaceKey));
            const drawer = element("div", "agent-past-drawer");
            drawer.dataset.workspaceKey = bucket.workspaceKey;
            const drawerToggle = element("button", "agent-past-drawer__toggle");
            drawerToggle.type = "button";
            drawerToggle.dataset.workspaceKey = bucket.workspaceKey;
            drawerToggle.setAttribute("aria-expanded", String(drawerExpanded));
            const lastEndedRel = bucket.latestPastEndedAt > 0 ? formatAgentTime(bucket.latestPastEndedAt, nowMs) : "";
            const drawerText = lastEndedRel
              ? `Past ${pastTotal} \u00b7 last ended ${lastEndedRel}`
              : `Past ${pastTotal}`;
            drawerToggle.append(
              element("span", "agent-past-drawer__chev", drawerExpanded ? "\u25be" : "\u25b8"),
              element("span", "agent-past-drawer__label", drawerText),
            );
            drawerToggle.addEventListener("click", () => {
              if (hasFilter) {
                if (this.collapsedAgentPastDrawersDuringFilter.has(bucket.workspaceKey)) {
                  this.collapsedAgentPastDrawersDuringFilter.delete(bucket.workspaceKey);
                } else {
                  this.collapsedAgentPastDrawersDuringFilter.add(bucket.workspaceKey);
                }
              } else if (this.expandedAgentPastDrawers.has(bucket.workspaceKey)) {
                this.expandedAgentPastDrawers.delete(bucket.workspaceKey);
              } else {
                this.expandedAgentPastDrawers.add(bucket.workspaceKey);
                if (bucket.pastItems.length === 0 && bucket.serverPastCount > 0 && !this.agentGroupPastExhausted.has(bucket.workspaceKey)) {
                  void this.loadPastForWorkspaceGroup(bucket.workspaceKey, false);
                }
              }
              this.renderAgentsSection();
            });
            const drawerBody = element("div", "agent-past-drawer__body");
            drawerBody.hidden = !drawerExpanded;
            if (drawerExpanded) {
              const drawerList = element("div", "agent-group__list");
              const shownPast = bucket.pastItems.slice(0, groupLimit);
              for (const item of shownPast) {
                drawerList.append(this.createAgentCardElement(
                  item.entry,
                  [],
                  nowMs,
                  item.deletedWorkspaceName ? { deletedWorkspaceName: item.deletedWorkspaceName } : undefined,
                ));
              }
              if (shownPast.length === 0) {
                appendEmptyPastExplanation(drawerList);
              }
              drawerBody.append(drawerList);
              const moreBtn = buildPastMoreButton();
              if (moreBtn) drawerBody.append(moreBtn);
            }
            drawer.append(drawerToggle, drawerBody);
            bodyChildren.push(drawer);
          }
        }

        gv.body.replaceChildren(...bodyChildren);
        gv.body.hidden = collapsed;
        gv.toggle.setAttribute("aria-expanded", String(!collapsed));
        gv.toggle.setAttribute("aria-label", `Toggle agents in ${bucket.label}`);
        assignText(gv.toggle, collapsed ? "▸" : "▾");
        sections.push(gv.el);
      }

      for (const key of Array.from(this.agentGroupNodes.keys())) {
        if (!activeGroupKeys.has(key)) this.agentGroupNodes.delete(key);
      }
    }

    // Empty states.
    const totalShown = matchedLive.length + matchedUnverified.length + matchedPast.length;
    if (totalShown === 0 && sections.filter((s) => !s.classList.contains("failure")).length === 0) {
      const emptyP = element("p", "dashboard-empty__text");
      const children: HTMLElement[] = [emptyP];
      const hiddenSubCount = !includeSubagents
        ? (this.agentStatusFilter === "past"
          ? allPast.filter((e) => isSubagentRole(e.role) && this.agentEntryMatchesFilters(e, queryLower, true)).length
          : this.agentStatusFilter === "live"
            ? [...allLive, ...allUnverified].filter((e) => isSubagentRole(e.role) && this.agentEntryMatchesFilters(e, queryLower, true)).length
            : [...allLive, ...allUnverified, ...allPast].filter((e) => isSubagentRole(e.role) && this.agentEntryMatchesFilters(e, queryLower, true)).length)
        : 0;
      if (this.agentTerminalIncarnationFilter && this.agentIncarnationLoading) {
        assignText(emptyP, "Loading terminal agent history\u2026");
      } else if (hiddenSubCount > 0) {
        assignText(emptyP, `Only sub-agents match (${hiddenSubCount} hidden).`);
        const showSubsBtn = element("button", undefined, `Show sub-agents (${hiddenSubCount})`);
        showSubsBtn.type = "button";
        showSubsBtn.addEventListener("click", () => {
          this.agentIncludeSubagents = true;
          this.renderAgentsSection();
          (this.agentListContainer.querySelector<HTMLElement>(".agent-card__disclosure") ?? this.agentSearchInput).focus({ preventScroll: true });
        });
        children.push(showSubsBtn);
      } else if (hasFilter) {
        assignText(emptyP, queryTrimmed ? `No agents match \u201c${queryTrimmed}\u201d.` : "No agents match this filter.");
        const filterKey = this.currentAgentFilterKey();
        if (this.agentStatusFilter !== "live" && !this.agentTerminalIncarnationFilter && Boolean(this.agentRegistryNextCursor) && !this.agentFilteredExhausted.has(filterKey)) {
          const searchOlderBtn = element("button", "agent-past-more", "Search older history");
          searchOlderBtn.type = "button";
          searchOlderBtn.disabled = this.agentRegistryLoadingMore;
          searchOlderBtn.addEventListener("click", () => void this.loadMorePastAgents());
          children.push(searchOlderBtn);
        }
        const clearBtn = element("button", undefined, "Clear filter");
        clearBtn.type = "button";
        clearBtn.addEventListener("click", () => {
          this.resetAgentFilters();
          this.renderAgentsSection();
          this.agentSearchInput.focus({ preventScroll: true });
        });
        children.push(clearBtn);
      } else if (this.agentStatusFilter === "live") {
        assignText(emptyP, "No live agents.");
        if (totalPast > 0) {
          const showPast = element("button", undefined, `Show past (${totalPast})`);
          showPast.type = "button";
          showPast.addEventListener("click", () => {
            this.agentStatusFilter = "past";
            this.agentPastPageLimit = AGENT_PAST_PAGE_STEP;
            this.renderAgentsSection();
            (this.agentListContainer.querySelector<HTMLElement>(".agent-card__disclosure") ?? this.agentSearchInput).focus({ preventScroll: true });
          });
          children.push(showPast);
        }
      } else if (this.agentStatusFilter === "past") {
        assignText(emptyP, this.agentRegistryLoading ? "Loading past agents…" : "No past agents yet.");
      } else {
        assignText(emptyP, this.agentRegistryLoading ? "Loading agents…" : "No live or past agents yet.");
      }
      this.agentEmptyState.replaceChildren(...children);
      this.agentEmptyState.hidden = false;
    } else {
      this.agentEmptyState.hidden = true;
    }

    this.agentListContainer.replaceChildren(...sections);

    // Move keyboard focus onto the first newly appended past row once "Show 10 more" settles (P1-5).
    if (this.pendingPastFocusTarget && !this.agentGroupPastLoading.has(this.pendingPastFocusTarget.workspaceKey) && !this.agentRegistryLoadingMore) {
      const { workspaceKey, previousShownCount } = this.pendingPastFocusTarget;
      this.pendingPastFocusTarget = undefined;
      const drawerScope = this.agentListContainer.querySelector<HTMLElement>(
        `.agent-past-drawer[data-workspace-key="${CSS.escape(workspaceKey)}"] .agent-past-drawer__body`,
      );
      const groupScope = drawerScope
        ?? this.agentListContainer.querySelector<HTMLElement>(
          `.agent-group[data-group-key="saved:${CSS.escape(workspaceKey)}"], .agent-group[data-group-key="current:${CSS.escape(workspaceKey)}"], .agent-group[data-group-key="${CSS.escape(workspaceKey)}"]`,
        );
      const pastCards = groupScope
        ? groupScope.querySelectorAll<HTMLElement>('.agent-card[data-agent-status="past"]')
        : [];
      const firstNew = pastCards[previousShownCount]?.querySelector<HTMLElement>(".agent-card__disclosure");
      const fallbackMore = this.agentListContainer.querySelector<HTMLElement>(`.agent-past-more[data-workspace-key="${CSS.escape(workspaceKey)}"]`);
      (firstNew ?? fallbackMore)?.focus({ preventScroll: true });
    } else if (this.pendingAgentFocusHandle) {
      const targetHandle = this.pendingAgentFocusHandle;
      const targetCard = this.agentListContainer.querySelector<HTMLElement>(`.agent-card[data-agent-handle="${CSS.escape(targetHandle)}"]`);
      if (targetCard) {
        this.pendingAgentFocusHandle = undefined;
        targetCard.scrollIntoView({ block: "nearest" });
        targetCard.querySelector<HTMLButtonElement>(".agent-card__disclosure")?.focus({ preventScroll: true });
      }
    } else if (activeBefore && !activeBefore.isConnected) {
      if (activeCardKey) {
        const card = this.agentListContainer.querySelector<HTMLElement>(`.agent-card[data-agent-key="${CSS.escape(activeCardKey)}"]`);
        const slotEl = activeFocusSlot
          ? card?.querySelector<HTMLElement>(`[data-focus-slot="${CSS.escape(activeFocusSlot)}"]`)
          : null;
        (slotEl ?? card?.querySelector<HTMLElement>(".agent-card__disclosure"))?.focus({ preventScroll: true });
      } else if (activeDrawerToggleKey) {
        this.agentListContainer
          .querySelector<HTMLButtonElement>(`.agent-past-drawer__toggle[data-workspace-key="${CSS.escape(activeDrawerToggleKey)}"]`)
          ?.focus({ preventScroll: true });
      } else if (activeGroupCollapse) {
        this.agentListContainer
          .querySelector<HTMLButtonElement>(`.agent-group[data-group-key="${CSS.escape(activeGroupCollapse)}"] .agent-group__collapse`)
          ?.focus({ preventScroll: true });
      } else if (activeLoadMoreKey) {
        const target = activeLoadMoreKey !== "__flat__"
          ? this.agentListContainer.querySelector<HTMLElement>(`.agent-past-more[data-workspace-key="${CSS.escape(activeLoadMoreKey)}"]`)
          : this.agentListContainer.querySelector<HTMLElement>(".agent-past-more");
        (target ?? this.agentListContainer.querySelector<HTMLElement>(".agent-card__disclosure"))?.focus({ preventScroll: true });
      }
    }
  }

  private createAgentCardElement(
    entry: UnifiedAgentEntry,
    extraWorkspaces: readonly string[],
    nowMs: number,
    cardOpts?: Readonly<{ deletedWorkspaceName?: string; earlierTerminalCount?: number }>,
  ): HTMLElement {
    const card = element("article", "agent-card");
    card.dataset.agentKey = entry.key;
    if (entry.handle) card.dataset.agentHandle = entry.handle;
    card.dataset.agentStatus = entry.status;
    card.dataset.agentTone = entry.tone;
    const isExpanded = this.expandedAgents.has(entry.key);
    card.dataset.expanded = String(isExpanded);

    const row = element("div", "agent-card__row");
    const mono = element("span", "persea-agent-mono agent-card__mono", entry.monogram);
    mono.dataset.agentTone = entry.tone;
    mono.setAttribute("role", "img");
    mono.setAttribute("aria-label", `${entry.providerLabel}, ${entry.stateLabel}`);

    const line1 = element("div", "agent-card__line1");
    const titleEl = element("h4", "agent-card__title", entry.displayTitle);
    titleEl.title = entry.displayTitle;
    line1.append(titleEl);
    if (entry.status === "live" && entry.tone !== "attention" && entry.tone !== "working"
      && this.agentTracker.isFinished(entry.handle ?? entry.liveSession?.draftScope ?? entry.ephemeralDraftScope)) {
      line1.append(element("span", "persea-pill persea-pill--done", "Done"));
    }
    if (isSubagentRole(entry.role)) {
      line1.append(element("span", "persea-pill", agentRoleLabel(entry.role)));
    }
    let editBtn: HTMLButtonElement | undefined;
    if (entry.handle) {
      editBtn = element("button", "dashboard-icon-button agent-card__edit");
      editBtn.type = "button";
      editBtn.dataset.focusSlot = "edit";
      editBtn.setAttribute("aria-haspopup", "dialog");
      editBtn.append(dashboardIcon("edit"));
      editBtn.setAttribute("aria-label", `Edit agent ${entry.displayTitle}`);
      editBtn.title = "Edit alias and description";
      editBtn.addEventListener("click", () => this.openAgentEditDialog(entry, editBtn!));
      line1.append(editBtn);
    }

    const meta = element("div", "agent-card__meta");
    const metaInner = element("div", "agent-card__meta-inner");
    const metaParts: HTMLElement[] = [];
    const addMetaPart = (node: HTMLElement, extraClass?: string): HTMLElement => {
      const part = element("span", extraClass ? `agent-card__meta-part ${extraClass}` : "agent-card__meta-part");
      part.append(node);
      metaParts.push(part);
      return part;
    };
    if (entry.status === "live") {
      const stateSpan = element("span", "agent-card__state", entry.stateLabel);
      stateSpan.dataset.agentTone = entry.tone;
      addMetaPart(stateSpan);
      if (entry.ephemeral) {
        addMetaPart(element("span", "persea-pill", "Quick shell"), "agent-card__meta-shell");
        const home = quickShellHomeName(entry.quickShell ?? { scopeUnknown: true }, this.workspaceRecords);
        const badge = element("span", "persea-pill agent-card__home", home);
        badge.title = entry.quickShell?.workspaceScope?.startsWith("ws:") ? `Workspace: ${home}` : home;
        addMetaPart(badge);
      }
      if (isSubagentRole(entry.role)) {
        addMetaPart(element("span", undefined, agentRoleLabel(entry.role)), "agent-card__meta-role");
      }
      if (entry.lastActiveAt) {
        const part = element("span", "agent-card__meta-part");
        part.append(document.createTextNode("active\u00a0"), makeTimeEl(entry.lastActiveAt, formatAgentTime(entry.lastActiveAt, nowMs)));
        metaParts.push(part);
      }
      if (entry.firstSeenAt) {
        const part = element("span", "agent-card__meta-part agent-card__meta-first-seen");
        part.append(document.createTextNode("first seen\u00a0"), makeTimeEl(entry.firstSeenAt, formatAgentTime(entry.firstSeenAt, nowMs)));
        metaParts.push(part);
      }
      if (entry.terminalName) {
        const part = element("span", "agent-card__meta-part agent-card__term");
        part.append(shellIcon("agent-card__term-icon"), document.createTextNode(entry.terminalName));
        metaParts.push(part);
      }
      if (entry.handle) {
        addMetaPart(element("code", "agent-card__code", entry.handle));
      } else if (entry.agentId) {
        const codePart = addMetaPart(element("code", "agent-card__code", shortAgentID(entry.agentId, 10)));
        codePart.title = entry.agentId;
      }
      if (extraWorkspaces.length > 0) {
        const extraEl = addMetaPart(element("span", "agent-card__extra", `+${extraWorkspaces.length}`));
        extraEl.title = `Also in: ${extraWorkspaces.join(", ")}`;
      }
    } else {
      if (entry.status === "unknown") {
        const stateSpan = element("span", "agent-card__state", "Unverified");
        stateSpan.dataset.agentTone = "unknown";
        addMetaPart(stateSpan);
      } else {
        const endedPart = element("span", "agent-card__meta-part");
        if (entry.endedAt) {
          endedPart.append(document.createTextNode("Ended\u00a0"), makeTimeEl(entry.endedAt, formatAgentTime(entry.endedAt, nowMs)));
        } else {
          endedPart.append(document.createTextNode("Ended"));
        }
        metaParts.push(endedPart);
      }
      if (entry.ephemeral) {
        addMetaPart(element("span", "persea-pill", "Quick shell"));
      }
      if (isSubagentRole(entry.role)) {
        addMetaPart(element("span", undefined, agentRoleLabel(entry.role)), "agent-card__meta-role");
      }
      if (entry.firstSeenAt) {
        const part = element("span", "agent-card__meta-part agent-card__meta-first-seen");
        part.append(document.createTextNode("first seen\u00a0"), makeTimeEl(entry.firstSeenAt, formatAgentTime(entry.firstSeenAt, nowMs)));
        metaParts.push(part);
      }
      if (entry.terminalName) {
        const part = element("span", "agent-card__meta-part agent-card__term");
        part.append(shellIcon("agent-card__term-icon"), document.createTextNode(entry.terminalAlive ? entry.terminalName : `${entry.terminalName} (closed)`));
        metaParts.push(part);
      }
      if (entry.handle) {
        addMetaPart(element("code", "agent-card__code", entry.handle));
      }
      if (cardOpts?.deletedWorkspaceName) {
        const wasEl = addMetaPart(element("span", "agent-card__was-ws", `was: ${cardOpts.deletedWorkspaceName}`));
        wasEl.title = `Deleted workspace: ${cardOpts.deletedWorkspaceName}`;
      }
    }
    const entryLineage = (entry.liveSession ?? entry.quickShell)?.agent?.lineage ?? entry.record?.lineage;
    if (entryLineage && (entryLineage.parentHandle || entryLineage.parentAgentId)) {
      const parentText = entryLineage.parentLabel || entryLineage.parentHandle || shortAgentID(entryLineage.parentAgentId, 8);
      if (parentText) {
        const lSpan = element("span", "agent-card__lineage");
        const lIcon = entryLineage.kind === "spawn"
          ? spawnIcon("agent-card__lineage-icon")
          : entryLineage.kind === "continuation"
            ? continuationIcon("agent-card__lineage-icon")
            : forkIcon("agent-card__lineage-icon");
        lSpan.append(lIcon);
        if (entryLineage.parentHandle) {
          const lBtn = element("button", "agent-card__lineage-link", parentText);
          lBtn.type = "button";
          lBtn.title = `View lineage (parent ${entryLineage.parentHandle})`;
          lBtn.addEventListener("click", () => this.jumpToLineageHandle(entryLineage.parentHandle!));
          lSpan.append(lBtn);
        } else {
          lSpan.append(document.createTextNode(parentText));
        }
        addMetaPart(lSpan);
      }
    }
    const childCount = entry.record?.lineage?.childHandles?.length ?? 0;
    if (entry.handle && childCount > 0) {
      const forkChip = element("button", "agent-card__chip agent-card__chip--forks");
      forkChip.type = "button";
      forkChip.dataset.focusSlot = "forks-chip";
      forkChip.title = `View ${childCount} ${childCount === 1 ? "child agent" : "child agents"} in Lineage`;
      forkChip.setAttribute("aria-label", `View ${childCount} ${childCount === 1 ? "child agent" : "child agents"} in Lineage`);
      forkChip.append(forkIcon("agent-card__chip-icon"), element("span", undefined, String(childCount)));
      forkChip.addEventListener("click", () => this.jumpToLineageHandle(entry.handle!));
      addMetaPart(forkChip);
    }
    const scope = entry.liveSession?.draftScope ?? entry.ephemeralDraftScope;
    if (cardOpts?.earlierTerminalCount && cardOpts.earlierTerminalCount > 0 && scope) {
      const count = cardOpts.earlierTerminalCount;
      const label = entry.liveSession?.aliases[0]?.displayAlias || entry.terminalName || "terminal";
      const earlierChip = element("button", "agent-card__chip agent-card__chip--earlier", `${count} earlier`);
      earlierChip.type = "button";
      earlierChip.dataset.focusSlot = "earlier-chip";
      earlierChip.title = `Show ${count} earlier ${count === 1 ? "agent" : "agents"} in ${label}`;
      earlierChip.setAttribute("aria-label", `Show ${count} earlier ${count === 1 ? "agent" : "agents"} in ${label}`);
      earlierChip.addEventListener("click", () => {
        this.resetAgentFilters();
        this.agentTerminalIncarnationFilter = Object.freeze({ draftScope: scope, label });
        this.agentStatusFilter = "all";
        this.renderAgentsSection();
        void this.loadTerminalIncarnationAgents(scope);
      });
      addMetaPart(earlierChip);
    }
    metaInner.append(...metaParts);
    meta.append(metaInner);

    const actions = element("div", "session-secondary-actions agent-card__actions");
    const liveTerminal = entry.status === "live" ? entry.liveSession ?? entry.quickShell : undefined;
    const buildFallbackText = (crossRealm: boolean): string => (
      liveTerminal
        ? formatAgentHandoffBlock(liveTerminal, this.workspaceNamesForTerminal(liveTerminal), { crossRealm, omitCwd: crossRealm })
        : entry.record
          ? formatRecordFallbackRefText(entry.record, { crossRealm })
          : formatAgentRefLine({
            kind: entry.providerKind,
            ...(entry.displayTitle ? { name: entry.displayTitle } : {}),
            ...(entry.handle ? { handle: entry.handle } : {}),
            ...(crossRealm ? { crossRealm: true } : {}),
          })
    );
    const fallbackText = buildFallbackText(false);
    const sourceRealm = liveTerminal?.realm ?? entry.record?.realm ?? entry.liveSession?.realm;

    // Order actions as ⓘ · [Insert ref] · Copy ref · Open (matching Sessions).
    const uniqueSuffix = (scope ?? entry.status).replace(/[^a-zA-Z0-9_-]/g, "").slice(-10);
    const detailsId = `agent-details-${entry.key.replace(/[^a-zA-Z0-9_-]/g, "_")}-${uniqueSuffix}`;
    const disclosure = element("button", "session-disclosure agent-card__disclosure");
    disclosure.type = "button";
    disclosure.dataset.focusSlot = "disclosure";
    disclosure.append(dashboardIcon("info"));
    disclosure.setAttribute("aria-label", `Details for ${entry.displayTitle}`);
    disclosure.title = "Agent details";
    disclosure.setAttribute("aria-expanded", String(isExpanded));
    disclosure.setAttribute("aria-controls", detailsId);
    actions.append(disclosure);

    if (this.host.kind === "overlay" && this.host.onInsertReference) {
      const insertBtn = element("button", "session-ref-btn session-ref-btn--primary agent-ref-btn");
      insertBtn.type = "button";
      insertBtn.dataset.refAction = "insert";
      insertBtn.dataset.focusSlot = "insert";
      insertBtn.title = "Insert reference into active Composer";
      this.syncInsertButton(insertBtn);
      insertBtn.setAttribute("aria-label", `Insert reference for ${entry.displayTitle}`);
      const iconSlot = element("span", "agent-ref-btn__icon");
      iconSlot.append(insertIcon());
      insertBtn.append(iconSlot, element("span", "session-ref-btn__label", "Insert ref"));
      insertBtn.addEventListener("click", () => {
        this.insertAgentReference({
          handle: entry.handle,
          sourceRealm,
          fallbackText: buildFallbackText,
          liveSession: entry.liveSession,
          btn: insertBtn,
          mode: "card",
        });
      });
      actions.append(insertBtn);
    }

    const copyBtn = element("button", "session-ref-btn agent-ref-btn");
    copyBtn.type = "button";
    copyBtn.dataset.refAction = "copy-ref";
    copyBtn.dataset.focusSlot = "copy-ref";
    copyBtn.title = entry.handle ? `Copy ref ${entry.handle}` : "Copy agent reference";
    copyBtn.setAttribute("aria-label", `Copy reference for ${entry.displayTitle}`);
    const copyIconSlot = element("span", "agent-ref-btn__icon");
    copyIconSlot.append(copyIcon());
    copyBtn.append(copyIconSlot, element("span", "session-ref-btn__label", "Copy ref"));
    copyBtn.addEventListener("click", () => {
      // Copy ref stages strictly within the agent's own realm (zero cross-realm export).
      void copyAgentRefWithMaterialization({
        handle: entry.handle,
        fallbackText,
        mode: "ref",
        fetcher: this.fetcher,
      }).then((outcome) => {
        this.flashAgentRefButton(copyBtn, outcome.state, outcome.message);
      });
    });
    actions.append(copyBtn);

    const openSlot = element("div", "session-open agent-card__open");
    const actionStatus = element("span", "session-unified-status agent-card__status");
    actionStatus.setAttribute("role", "status");
    if (entry.status === "live" && entry.ephemeral && entry.ephemeralDraftScope && this.host.kind === "overlay" && this.host.onFocusQuickShell) {
      const focusQuickShell = this.host.onFocusQuickShell;
      const quickShellScope = entry.ephemeralDraftScope;
      const place = quickShellPlace(entry.quickShell ?? { scopeUnknown: true }, this.host.quickShellScope?.(), this.workspaceRecords, true);
      const qsBtn = element("button", "action session-open-action agent-card__open-terminal");
      qsBtn.type = "button";
      qsBtn.dataset.focusSlot = "open";
      qsBtn.append(
        shellIcon("agent-card__term-icon"),
        element("span", "agent-card__open-label--full", "Quick Shell"),
        element("span", "agent-card__open-label--short", "Shell"),
      );
      qsBtn.title = place.workspaceId
        ? `Open in ${place.label}`
        : place.unknown ? "Open in the workspace it belongs to"
        : place.moves ? `Move here from ${place.label}` : "Open in Quick Shell";
      qsBtn.setAttribute("aria-label", `Open ${entry.displayTitle} in Quick Shell`);
      qsBtn.addEventListener("click", () => {
        void focusQuickShell(quickShellScope);
      });
      openSlot.append(qsBtn);
    } else if (entry.status === "live" && this.host.kind === "page" && this.quickShellHome(entry.quickShell)) {
      // A quick shell opens inside its workspace; this page has no drawer.
      const home = this.quickShellHome(entry.quickShell)!;
      const wsLink = element("a", "action session-open-action agent-card__open-terminal");
      wsLink.href = workspaceURL(window.location.href, home.name);
      wsLink.dataset.focusSlot = "open";
      wsLink.append(
        shellIcon("agent-card__term-icon"),
        element("span", "agent-card__open-label--full", "Open workspace"),
        element("span", "agent-card__open-label--short", "Open"),
      );
      wsLink.title = `Open ${home.name}, where this quick shell runs`;
      wsLink.setAttribute("aria-label", `Open workspace ${home.name} for ${entry.displayTitle}`);
      wsLink.addEventListener("click", (event) => {
        if (!event.isTrusted || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        try { stageWorkspaceOpenIntent(window.sessionStorage, home.workspaceId); } catch { /* best-effort direct open */ }
      });
      openSlot.append(wsLink);
    } else if (entry.status === "live" && entry.liveSession?.unified) {
      this.renderUnifiedPrimary(entry.liveSession, entry.liveSession.unified, openSlot, actionStatus, () => entry.liveSession!);
      const openControl = openSlot.querySelector<HTMLElement>("a, button");
      openControl?.setAttribute("data-focus-slot", "open");
      openControl?.addEventListener("click", () => {
        if (this.agentTracker.markViewed(entry.handle ?? entry.liveSession?.draftScope)) {
          this.renderAgentsSection();
        }
      });
    } else if (entry.status !== "live" && entry.terminalAlive && entry.liveSession?.unified && (entry.liveSession.unified.state === "open" || entry.liveSession.unified.state === "adoptable")) {
      const termBtn = element("button", "action session-open-action agent-card__open-terminal");
      termBtn.type = "button";
      termBtn.dataset.focusSlot = "open";
      termBtn.append(
        shellIcon("agent-card__term-icon"),
        element("span", "agent-card__open-label--full", "Open"),
        element("span", "agent-card__open-label--short", "Open"),
      );
      termBtn.title = `Open last terminal ${entry.terminalName ?? ""}`.trim();
      termBtn.setAttribute("aria-label", `Open last terminal ${entry.terminalName ?? ""}`.trim());
      termBtn.addEventListener("click", () => this.navigateOrOpenTerminal(entry.liveSession!, termBtn, actionStatus));
      openSlot.append(termBtn);
    } else {
      openSlot.dataset.placeholder = "true";
      openSlot.setAttribute("aria-hidden", "true");
      const spacer = element("button", "action session-open-action agent-card__open-terminal agent-card__open-spacer");
      spacer.type = "button";
      spacer.disabled = true;
      spacer.tabIndex = -1;
      spacer.append(
        shellIcon("agent-card__term-icon"),
        element("span", "agent-card__open-label--full", "Open"),
        element("span", "agent-card__open-label--short", "Open"),
      );
      openSlot.append(spacer);
    }

    row.append(mono, line1, meta, actions, openSlot);
    if (entry.description) {
      const descEl = element("p", "agent-card__desc", entry.description);
      descEl.title = entry.description;
      row.append(descEl);
    }

    const details = element("div", "agent-card__details");
    details.id = detailsId;
    details.hidden = !isExpanded;
    if (isExpanded) {
      this.buildAgentDetailsContent(entry, details, disclosure, nowMs);
      if (entry.handle && !this.agentDetailsCache.has(entry.handle)) {
        void this.ensureAgentDetailLoaded(entry.handle);
      }
    }

    disclosure.addEventListener("click", () => {
      const next = !this.expandedAgents.has(entry.key);
      if (next) {
        this.expandedAgents.add(entry.key);
        this.buildAgentDetailsContent(entry, details, disclosure, Date.now());
        if (entry.handle && !this.agentDetailsCache.has(entry.handle)) {
          void this.ensureAgentDetailLoaded(entry.handle);
        }
      } else {
        this.expandedAgents.delete(entry.key);
        if (entry.handle) this.pendingAgentDeleteConfirm.delete(entry.handle);
      }
      card.dataset.expanded = String(next);
      details.hidden = !next;
      disclosure.setAttribute("aria-expanded", String(next));
    });

    card.append(row, actionStatus, details);
    return card;
  }

  private buildAgentDetailsContent(entry: UnifiedAgentEntry, container: HTMLElement, _disclosureBtn: HTMLButtonElement, nowMs: number): void {
    const children: HTMLElement[] = [];
    // Description is unclamped directly in the summary row when expanded (P1-2).

    const facts = element("dl", "session-facts agent-card__facts");
    const factRows: Array<[string, string | HTMLElement]> = [];
    if (entry.handle) factRows.push(["Handle", element("code", "agent-card__code", entry.handle)]);
    const roleLabel = agentRoleLabel(entry.role);
    factRows.push(["Provider", roleLabel ? `${entry.providerLabel} (${roleLabel})` : entry.providerLabel]);
    if (entry.agentId) factRows.push(["Agent ID", element("code", "agent-card__code", entry.agentId)]);
    if (entry.firstSeenAt) factRows.push(["First seen", makeTimeEl(entry.firstSeenAt, `${formatAgentDateTimeTooltip(entry.firstSeenAt)} (${formatAgentTime(entry.firstSeenAt, nowMs)})`)]);
    if (entry.lastActiveAt) factRows.push(["Last active", makeTimeEl(entry.lastActiveAt, `${formatAgentDateTimeTooltip(entry.lastActiveAt)} (${formatAgentTime(entry.lastActiveAt, nowMs)})`)]);
    if (entry.status === "past" && entry.endedAt) factRows.push(["Ended", makeTimeEl(entry.endedAt, `${formatAgentDateTimeTooltip(entry.endedAt)} (${formatAgentTime(entry.endedAt, nowMs)})`)]);
    const makePathFactValue = (path: string, lossy: boolean | undefined, copyLabel: string): HTMLElement => {
      const wrap = element("span", "agent-card__path-row");
      wrap.append(element("code", "agent-card__path-code", path));
      const copyable = isAgentPathCopyable(path, lossy);
      const cpBtn = element("button", "agent-card__path-btn", "Copy");
      cpBtn.type = "button";
      cpBtn.disabled = !copyable;
      cpBtn.title = copyable ? `Copy ${copyLabel}: ${path}` : "Path is lossy or truncated and cannot be copied";
      cpBtn.addEventListener("click", () => {
        void copyTextDeviceLocal(path).then((ok) => {
          cpBtn.dataset.feedback = ok ? "ok" : "err";
          this.announceTransientStatus(ok ? `Copied ${copyLabel}` : "Copy failed");
          setTimeout(() => { delete cpBtn.dataset.feedback; }, 1_200);
        });
      });
      const sameBtn = element("button", "agent-card__path-btn", "Same folder");
      sameBtn.type = "button";
      sameBtn.title = `Filter agents in ${path}`;
      sameBtn.addEventListener("click", () => {
        this.agentFolderFilter = path;
        this.agentPastPageLimit = AGENT_PAST_PAGE_STEP;
        this.renderAgentsSection();
      });
      wrap.append(cpBtn, sameBtn);
      return wrap;
    };
    const launchDir = entry.launchCwd?.trim() || "";
    const liveDir = (entry.panePath ?? entry.liveSession?.panePath ?? "").trim();
    const liveDirLossy = Boolean(entry.panePathLossy ?? entry.liveSession?.panePathLossy);
    if (launchDir) {
      factRows.push(["Launch dir", makePathFactValue(launchDir, false, "launch dir")]);
    }
    if (liveDir && (!launchDir || pathsDiffer(launchDir, liveDir))) {
      factRows.push(["Now in", makePathFactValue(liveDir, liveDirLossy, "live directory")]);
    }
    for (const [k, v] of factRows) {
      const dd = element("dd");
      if (typeof v === "string") assignText(dd, v);
      else dd.append(v);
      facts.append(element("dt", undefined, k), dd);
    }
    children.push(facts);

    // Terminals list (aligned grid with clearer status phrasing).
    const ownTerminal = entry.liveSession ?? entry.quickShell;
    const terminals: readonly AgentRegistryTerminal[] = entry.record?.terminals ?? (ownTerminal ? [{
      realm: ownTerminal.realm,
      server: ownTerminal.server,
      name: ownTerminal.name,
      ...(entry.quickShell ? { ephemeral: true } : {}),
      visits: 1,
      firstSeenAt: entry.firstSeenAt ?? Math.floor(nowMs / 1000),
      lastSeenAt: entry.lastActiveAt ?? Math.floor(nowMs / 1000),
      alive: true,
    }] : []);
    if (terminals.length > 0) {
      const termSec = element("section", "agent-card__section");
      termSec.append(element("h5", "agent-card__section-title", `Terminals (${terminals.length})`));
      const ul = element("ul", "agent-card__terminals");
      for (const term of terminals) {
        const li = element("li", "agent-card__terminal-item");
        const liveSess = term.alive ? this.findLiveSessionByTerminal(term.realm, term.server, term.name, term.draftScope) : undefined;
        const alive = Boolean(liveSess) || Boolean(term.alive && term.ephemeral);
        const relTime = formatAgentTime(term.lastSeenAt, nowMs);
        const seenPhrase = relTime === "now" ? "active now" : `seen ${relTime}`;
        li.append(
          shellIcon("agent-card__term-icon"),
          element("span", "agent-card__term-name", term.name),
          element("span", "agent-card__term-meta", `${formatAgentVisitCount(term.visits)} · ${seenPhrase} · ${alive ? "terminal live" : "terminal closed"}`),
        );
        if (alive && liveSess?.unified && (liveSess.unified.state === "open" || liveSess.unified.state === "adoptable")) {
          const openBtn = element("button", "agent-card__term-open", "Open");
          openBtn.type = "button";
          const st = element("span", "agent-card__term-status");
          openBtn.addEventListener("click", () => this.navigateOrOpenTerminal(liveSess, openBtn, st));
          li.append(openBtn, st);
        }
        ul.append(li);
      }
      termSec.append(ul);
      children.push(termSec);
    }

    // Workspaces summary with direct links to open/filter each workspace.
    const wsList = entry.record?.workspaces ?? [];
    if (wsList.length > 0) {
      const wsSec = element("section", "agent-card__section");
      wsSec.append(element("h5", "agent-card__section-title", "Workspaces"));
      const wsRow = element("div", "agent-card__workspaces-list");
      for (const w of wsList) {
        const wsRec = this.workspaceRecords.find((r) => r.workspaceId === w.id);
        if (wsRec) {
          const a = element("a", "agent-card__ws-link", `${w.name} (${formatAgentVisitCount(w.visits)})`);
          a.href = workspaceURL(window.location.href, wsRec.name);
          a.addEventListener("click", (event) => {
            if (!event.isTrusted || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            if (this.host.kind === "overlay") {
              event.preventDefault();
              const overlayHost = this.host;
              void overlayHost.onOpenWorkspace(wsRec).then((out) => {
                if (out === "switched" || out === "current") overlayHost.onClose();
              });
              return;
            }
            try { stageWorkspaceOpenIntent(window.sessionStorage, wsRec.workspaceId); } catch { /* ignore */ }
          });
          wsRow.append(a);
        } else {
          wsRow.append(element("span", "agent-card__workspaces-text", `${w.name} (${formatAgentVisitCount(w.visits)})`));
        }
      }
      wsSec.append(wsRow);
      children.push(wsSec);
    }

    // Action bar: Edit… (always reachable on phones), Copy JSON, Copy ID, Remove from history (past only).
    const bar = element("div", "session-ref-actions agent-card__detail-actions");
    if (entry.handle) {
      const editDetailBtn = element("button", "session-ref-btn agent-ref-btn");
      editDetailBtn.type = "button";
      editDetailBtn.dataset.focusSlot = "edit-details";
      editDetailBtn.setAttribute("aria-haspopup", "dialog");
      editDetailBtn.append(dashboardIcon("edit"), element("span", "session-ref-btn__label", "Edit\u2026"));
      editDetailBtn.addEventListener("click", () => this.openAgentEditDialog(entry, editDetailBtn));
      bar.append(editDetailBtn);
    }

    const jsonFallback = entry.record
      ? buildAgentRecordDescriptorJSON(entry.record)
      : ownTerminal
        ? buildAgentDescriptorJSON(ownTerminal, this.workspaceNamesForTerminal(ownTerminal))
        : JSON.stringify({ schema: "persea.terminal-snapshot/v1", provider: { kind: entry.providerKind, label: entry.providerLabel, monogram: entry.monogram } }, null, 2);
    const jsonBtn = element("button", "session-ref-btn agent-ref-btn");
    jsonBtn.type = "button";
    jsonBtn.dataset.refAction = "copy-json";
    jsonBtn.dataset.focusSlot = "copy-json";
    const jsonIconSlot = element("span", "agent-ref-btn__icon");
    jsonIconSlot.append(copyIcon());
    jsonBtn.append(jsonIconSlot, element("span", "session-ref-btn__label", "Copy JSON"));
    jsonBtn.addEventListener("click", () => {
      void copyAgentRefWithMaterialization({
        handle: entry.handle,
        fallbackText: jsonFallback,
        mode: "json",
        fetcher: this.fetcher,
      }).then((outcome) => {
        this.flashAgentRefButton(jsonBtn, outcome.state, outcome.message);
      });
    });
    bar.append(jsonBtn);

    if (entry.agentId) {
      const idBtn = element("button", "session-ref-btn agent-ref-btn");
      idBtn.type = "button";
      idBtn.dataset.refAction = "copy-id";
      idBtn.dataset.focusSlot = "copy-id";
      idBtn.title = `Copy full agent ID: ${entry.agentId}`;
      const idIconSlot = element("span", "agent-ref-btn__icon");
      idIconSlot.append(copyIcon());
      idBtn.append(idIconSlot, element("span", "session-ref-btn__label", "Copy ID"));
      idBtn.addEventListener("click", () => {
        void copyTextDeviceLocal(entry.agentId!).then((ok) => {
          this.flashAgentRefButton(idBtn, ok ? "ok" : "err", ok ? "Copied agent ID" : "Copy failed");
        });
      });
      bar.append(idBtn);
    }

    if (isForkSupportedProvider(entry.providerKind)) {
      const canonical = canonicalAgentKind(entry.providerKind);
      const effectiveForkPrefix = effectiveAgentForkPrefix(this.agentPrefs, canonical);
      const forkCmd = buildSafeAgentForkCommand({
        providerKind: entry.providerKind,
        ...(entry.agentId ? { agentId: entry.agentId } : {}),
        ...(entry.launchCwd ? { launchCwd: entry.launchCwd } : {}),
        ...(effectiveForkPrefix ? { customPrefix: effectiveForkPrefix } : {}),
      });
      if (!forkCmd.ok) {
        const disabledFork = element("button", "session-ref-btn agent-ref-btn agent-card__fork-btn");
        disabledFork.type = "button";
        disabledFork.disabled = true;
        disabledFork.dataset.focusSlot = "fork";
        disabledFork.title = forkCmd.reason;
        disabledFork.setAttribute("aria-label", `Fork unavailable: ${forkCmd.reason}`);
        const fIcon = element("span", "agent-ref-btn__icon");
        fIcon.append(forkIcon());
        disabledFork.append(fIcon, element("span", "session-ref-btn__label", "Fork\u2026"));
        bar.append(disabledFork);
      } else if (this.host.kind === "overlay" && this.host.onStageForkCommand) {
        const stageFork = this.host.onStageForkCommand;
        const sourceRealm = (entry.status === "live" ? entry.liveSession?.realm ?? entry.quickShell?.realm : undefined) ?? entry.record?.realm ?? entry.liveSession?.realm;
        const forkBtn = element("button", "session-ref-btn session-ref-btn--primary agent-ref-btn agent-card__fork-btn");
        forkBtn.type = "button";
        forkBtn.dataset.refAction = "fork";
        forkBtn.dataset.focusSlot = "fork";
        forkBtn.title = `Stage fork command in Quick Shell: ${forkCmd.command}`;
        forkBtn.setAttribute("aria-label", `Fork ${entry.displayTitle} in Quick Shell`);
        const fIcon = element("span", "agent-ref-btn__icon");
        fIcon.append(forkIcon());
        forkBtn.append(fIcon, element("span", "session-ref-btn__label", "Fork\u2026"));
        forkBtn.addEventListener("click", () => {
          if (forkBtn.dataset.busy === "true") return;
          forkBtn.dataset.busy = "true";
          void Promise.resolve()
            .then(() => stageFork(forkCmd.command, sourceRealm))
            .catch(() => "failed" as const)
            .then((outcome) => {
              delete forkBtn.dataset.busy;
              if (this.destroyed) return;
              if (outcome === "staged") {
                this.announceTransientStatus("Staged fork command in Quick Shell");
                return;
              }
              if (outcome === "failed") {
                // Overlay already closed to launch Quick Shell; host notified via toast.
                return;
              }
              // Target realm has no Quick Shell target — overlay is still open, so
              // copy immediately and flash feedback right on this button.
              void copyTextDeviceLocal(forkCmd.command).then((copied) => {
                this.flashAgentRefButton(
                  forkBtn,
                  copied ? "degraded" : "err",
                  copied ? "Quick shell unavailable in this realm — copied fork command instead" : "Couldn't stage or copy fork command",
                );
              });
            });
        });
        bar.append(forkBtn);

        const copyForkBtn = element("button", "session-ref-btn agent-ref-btn agent-card__copy-fork-btn");
        copyForkBtn.type = "button";
        copyForkBtn.dataset.focusSlot = "copy-fork";
        copyForkBtn.title = `Copy fork command: ${forkCmd.command}`;
        copyForkBtn.setAttribute("aria-label", `Copy fork command for ${entry.displayTitle}`);
        const cfIcon = element("span", "agent-ref-btn__icon");
        cfIcon.append(copyIcon());
        copyForkBtn.append(cfIcon, element("span", "session-ref-btn__label", "Copy fork cmd"));
        copyForkBtn.addEventListener("click", () => {
          void copyTextDeviceLocal(forkCmd.command).then((ok) => {
            this.flashAgentRefButton(copyForkBtn, ok ? "ok" : "err", ok ? "Copied fork command" : "Copy failed");
          });
        });
        bar.append(copyForkBtn);
      } else {
        const copyForkBtn = element("button", "session-ref-btn agent-ref-btn agent-card__fork-btn");
        copyForkBtn.type = "button";
        copyForkBtn.dataset.refAction = "fork";
        copyForkBtn.dataset.focusSlot = "fork";
        copyForkBtn.title = `Copy fork command: ${forkCmd.command}`;
        copyForkBtn.setAttribute("aria-label", `Copy fork command for ${entry.displayTitle}`);
        const fIcon = element("span", "agent-ref-btn__icon");
        fIcon.append(forkIcon());
        copyForkBtn.append(fIcon, element("span", "session-ref-btn__label", "Copy fork command"));
        copyForkBtn.addEventListener("click", () => {
          void copyTextDeviceLocal(forkCmd.command).then((ok) => {
            this.flashAgentRefButton(copyForkBtn, ok ? "ok" : "err", ok ? "Copied fork command" : "Copy failed");
          });
        });
        bar.append(copyForkBtn);
      }
    }

    if (this.host.kind === "overlay" && this.host.onLaunchEphemeralAgent && this.agentPrefs.enabled) {
      const launchAgent = this.host.onLaunchEphemeralAgent;
      const enabledProviders = ephemeralLaunchProviders(this.agentPrefs);
      // Without a handle there is no way to name a quick shell as the source.
      if (enabledProviders.length > 0 && (entry.handle || !entry.quickShell)) {
        const basedSec = element("section", "agent-card__section");
        basedSec.append(element("h5", "agent-card__section-title", "Based on this agent"));
        const basedBar = element("div", "session-ref-actions agent-card__detail-actions");
        const isLive = entry.status === "live";
        const targetRealm = (isLive ? ownTerminal?.realm : undefined) ?? entry.record?.realm ?? entry.liveSession?.realm;
        const targetServer = (isLive ? ownTerminal?.server : undefined) ?? entry.record?.live?.server ?? entry.liveSession?.server;
        for (const provider of enabledProviders) {
          const desc = agentProviderDescriptor(provider);
          const cmdWord = effectiveAgentLaunchCommand(this.agentPrefs, provider);
          const btn = element("button", "session-ref-btn agent-ref-btn");
          btn.type = "button";
          btn.dataset.basedOnProvider = provider;
          btn.textContent = `${desc.monogram} ${desc.label}`;
          if (!isLive) {
            const checkPast = buildBasedOnPastAgentCommand({
              provider,
              ...(launchDir ? { launchCwd: launchDir } : {}),
              commandWord: cmdWord,
            });
            if (!checkPast.ok) {
              btn.disabled = true;
              btn.title = checkPast.reason;
            } else {
              btn.title = `Stage "${checkPast.command}" in a new Quick Shell`;
            }
          } else {
            btn.title = `Start ${desc.label} (${cmdWord}) in a new Quick Shell in this agent's terminal directory`;
          }
          btn.addEventListener("click", () => {
            if (btn.dataset.busy === "true") return;
            btn.dataset.busy = "true";
            const req: EphemeralAgentLaunchRequest = isLive
              ? {
                provider,
                mode: "based_on_live",
                ...(targetRealm ? { realm: targetRealm } : {}),
                ...(targetServer ? { server: targetServer } : {}),
                ...(entry.handle
                  ? { sourceAgent: entry.handle }
                  : entry.liveSession?.handles.alias
                    ? { sourceAliasHandle: entry.liveSession.handles.alias }
                    : {}),
                ...(!liveDirLossy && liveDir ? { expectedCwd: liveDir } : {}),
              }
              : {
                provider,
                mode: "based_on_past",
                ...(targetRealm ? { realm: targetRealm } : {}),
                ...(targetServer ? { server: targetServer } : {}),
                ...(launchDir ? { pastCwd: launchDir } : {}),
              };
            void launchAgent(req).then((outcome) => {
              delete btn.dataset.busy;
              if (this.destroyed) return;
              if (outcome === "unavailable") {
                this.flashAgentRefButton(btn, "err", "Quick shell is unavailable in this realm");
              }
            }).catch(() => {
              delete btn.dataset.busy;
            });
          });
          basedBar.append(btn);
        }
        basedSec.append(basedBar);
        children.push(basedSec);
      }
    }

    if (entry.status === "live" && entry.ephemeral && entry.ephemeralDraftScope && this.host.kind === "overlay" && this.host.onFocusQuickShell) {
      const keepFocus = this.host.onFocusQuickShell;
      const scope = entry.ephemeralDraftScope;
      const keepBtn = element("button", "session-ref-btn agent-ref-btn", "Keep as permanent\u2026");
      keepBtn.type = "button";
      keepBtn.title = "Promote this Quick Shell agent to a permanent tmux session";
      keepBtn.addEventListener("click", () => {
        void keepFocus(scope, { openKeep: true });
      });
      bar.append(keepBtn);
    }
    if (entry.status === "past" && entry.handle && entry.revision) {
      const handle = entry.handle;
      const rev = entry.revision;
      const confirming = this.pendingAgentDeleteConfirm.has(handle);
      if (!confirming) {
        const removeBtn = element("button", "session-ref-btn agent-card__remove", "Remove from history\u2026");
        removeBtn.type = "button";
        removeBtn.dataset.focusSlot = "remove";
        removeBtn.addEventListener("click", () => {
          this.pendingAgentDeleteConfirm.add(handle);
          this.buildAgentDetailsContent(entry, container, _disclosureBtn, Date.now());
          container.querySelector<HTMLButtonElement>(".agent-card__remove-cancel")?.focus({ preventScroll: true });
        });
        bar.append(removeBtn);
      } else {
        const confirmBox = element("div", "agent-card__remove-confirm");
        const cancelBtn = element("button", "agent-card__remove-cancel", "Cancel");
        cancelBtn.type = "button";
        cancelBtn.dataset.focusSlot = "remove-cancel";
        const confirmBtn = element("button", "agent-card__remove-exec", `Remove "${entry.displayTitle}"`);
        confirmBtn.type = "button";
        confirmBtn.dataset.focusSlot = "remove-confirm";
        const errOut = element("output", "agent-card__remove-status");
        errOut.setAttribute("role", "status");
        cancelBtn.addEventListener("click", () => {
          this.pendingAgentDeleteConfirm.delete(handle);
          this.buildAgentDetailsContent(entry, container, _disclosureBtn, Date.now());
          container.querySelector<HTMLButtonElement>(".agent-card__remove")?.focus({ preventScroll: true });
        });
        confirmBtn.addEventListener("click", () => {
          cancelBtn.disabled = confirmBtn.disabled = true;
          void deleteAgentSession(handle, rev, this.fetcher).then((res) => {
            if (this.destroyed) return;
            if (res.ok) {
              const allCards = Array.from(this.agentListContainer.querySelectorAll<HTMLElement>(".agent-card"));
              const idx = allCards.findIndex((c) => c.dataset.agentHandle === handle);
              const nextHandle = allCards[idx + 1]?.dataset.agentHandle ?? allCards[idx - 1]?.dataset.agentHandle;
              this.pendingAgentDeleteConfirm.delete(handle);
              this.expandedAgents.delete(handle);
              const removedRec = this.agentRegistryRecords.get(handle) ?? this.agentGroupPastRecords.get(handle);
              this.agentRegistryRecords.delete(handle);
              this.agentFilteredPastRecords.delete(handle);
              this.agentGroupPastRecords.delete(handle);
              this.agentIncarnationRecords.delete(handle);
              this.agentDetailsCache.delete(handle);
              let nextPastByWs = this.agentRegistryCounts.pastByWorkspace;
              if (nextPastByWs) {
                const wsKey = removedRec?.lastWorkspace && !removedRec.lastWorkspace.deleted
                  ? removedRec.lastWorkspace.id
                  : UNASSIGNED_AGENT_GROUP_KEY;
                if ((nextPastByWs[wsKey] ?? 0) > 0) {
                  const copy = { ...nextPastByWs };
                  copy[wsKey] = Math.max(0, (copy[wsKey] ?? 0) - 1);
                  nextPastByWs = Object.freeze(copy);
                }
              }
              this.agentRegistryCounts = Object.freeze({
                ...this.agentRegistryCounts,
                past: Math.max(0, this.agentRegistryCounts.past - 1),
                ...(nextPastByWs ? { pastByWorkspace: nextPastByWs } : {}),
              });
              this.terminalAgentsCache.clear();
              this.renderAgentsSection();
              this.announceTransientStatus(`Removed ${entry.displayTitle} from history.`);
              if (nextHandle) {
                this.agentListContainer.querySelector<HTMLButtonElement>(`.agent-card[data-agent-handle="${CSS.escape(nextHandle)}"] .agent-card__disclosure`)?.focus({ preventScroll: true });
              } else {
                this.agentSearchInput.focus({ preventScroll: true });
              }
              return;
            }
            if (res.kind === "not_found") {
              this.pendingAgentDeleteConfirm.delete(handle);
              this.agentRegistryRecords.delete(handle);
              this.agentFilteredPastRecords.delete(handle);
              this.agentGroupPastRecords.delete(handle);
              this.agentIncarnationRecords.delete(handle);
              this.agentDetailsCache.delete(handle);
              this.renderAgentsSection();
              this.announceTransientStatus(res.message);
              return;
            }
            if (res.kind === "live") {
              this.pendingAgentDeleteConfirm.delete(handle);
              assignText(errOut, res.message);
              this.announceTransientStatus(res.message);
              void this.refresh("manual");
              return;
            }
            cancelBtn.disabled = confirmBtn.disabled = false;
            assignText(errOut, res.message);
          });
        });
        confirmBox.append(cancelBtn, confirmBtn, errOut);
        bar.append(confirmBox);
      }
    }
    children.push(bar);
    container.replaceChildren(...children);
  }

  private renderAgentLineageSection(
    allLive: readonly UnifiedAgentEntry[],
    allPast: readonly UnifiedAgentEntry[],
    includeSubagents: boolean,
    queryLower: string,
    hasFilter: boolean,
    nowMs: number,
    fromPoll = false,
  ): void {
    const enabledRecords = this.agentLineageRecords.filter((rec) => isAgentProviderEnabled(rec.provider.kind, this.agentPrefs));
    const entryByHandle = new Map<string, UnifiedAgentEntry>();
    for (const e of allLive) if (e.handle) entryByHandle.set(e.handle, e);
    for (const e of allPast) if (e.handle && !entryByHandle.has(e.handle)) entryByHandle.set(e.handle, e);

    let matchedHandles: Set<string> | undefined;
    if (hasFilter || !includeSubagents) {
      matchedHandles = new Set<string>();
      for (const rec of enabledRecords) {
        if (!includeSubagents && isSubagentRole(rec.role)) continue;
        const entry = entryByHandle.get(rec.handle);
        if (entry) {
          if (this.agentEntryMatchesFilters(entry, queryLower, includeSubagents)) {
            matchedHandles.add(rec.handle);
          }
          continue;
        }
        if (this.agentFolderFilter) {
          const targetDir = normalizeComparablePath(this.agentFolderFilter);
          const recLaunchMatch = normalizeComparablePath(rec.launchCwd) === targetDir;
          const recLiveMatch = normalizeComparablePath(rec.live?.panePath) === targetDir;
          if (!recLaunchMatch && !recLiveMatch) continue;
        }
        if (this.agentTerminalFilter && !rec.terminals.some((t) => `${t.realm}/${t.server}/${t.name}` === this.agentTerminalFilter)) {
          continue;
        }
        if (this.agentWorkspaceFilterId) {
          if (this.agentWorkspaceFilterId === UNASSIGNED_AGENT_GROUP_KEY) {
            if (rec.workspaces.length > 0 || rec.currentWorkspaces.length > 0) continue;
          } else {
            const hit = rec.workspaces.some((w) => w.id === this.agentWorkspaceFilterId)
              || rec.currentWorkspaces.some((w) => w.id === this.agentWorkspaceFilterId);
            if (!hit) continue;
          }
        }
        if (queryLower) {
          const fields = [rec.handle, rec.alias ?? "", rec.description ?? "", rec.title ?? "", rec.agentId, rec.provider.label, rec.launchCwd ?? ""];
          if (!fields.some((f) => f.toLowerCase().includes(queryLower))) continue;
        }
        matchedHandles.add(rec.handle);
      }
    }

    if (fromPoll && !this.pendingLineageFocusHandle && this.agentListContainer.querySelector(".lineage-more-menu:not([hidden])")) {
      return;
    }

    const activeBefore = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const activeNodeKey = activeBefore?.closest<HTMLElement>(".lineage-node")?.dataset.nodeKey;
    const activeFocusSlot = activeBefore?.dataset.focusSlot;

    if (this.pendingLineageFocusHandle) {
      const targetHandle = this.pendingLineageFocusHandle;
      const targetRec = enabledRecords.find((r) => r.handle === targetHandle);
      if (
        targetRec
        && !this.showAllEndedEphemeralLineage
        && targetRec.status !== "live"
        && !targetRec.alias
        && !targetRec.description
        && targetRec.terminals.length > 0
        && targetRec.terminals.every((t) => t.ephemeral === true)
      ) {
        this.showAllEndedEphemeralLineage = true;
      }
      const ancestors = lineageAncestorKeys(enabledRecords, targetHandle);
      let collapseChanged = false;
      for (const anc of ancestors) {
        if (this.collapsedLineageHandles.delete(anc)) collapseChanged = true;
        this.expandedLineageHandles.add(anc);
      }
      if (collapseChanged) writeCollapsedLineageHandles(this.collapsedLineageHandles);
    }

    const forest = buildLineageForest(enabledRecords, {
      collapsedHandles: this.collapsedLineageHandles,
      expandedHandles: this.expandedLineageHandles,
      ...(matchedHandles ? { matchedHandles } : {}),
      filterActive: hasFilter,
      ...(this.pendingLineageFocusHandle ? { ensureVisibleHandle: this.pendingLineageFocusHandle } : {}),
      defaultCollapsePastTrees: true,
      hideEndedNoiseEphemeral: !this.showAllEndedEphemeralLineage,
    });

    const countLabel = this.agentLineageLoading && !this.agentLineageLoaded
      ? "Loading lineage\u2026"
      : this.agentLineageError && forest.nodes.length === 0
        ? "Lineage unavailable"
        : `${forest.treeCount} ${forest.treeCount === 1 ? "chain" : "chains"} \u00b7 ${forest.chainRecordCount} agents`;
    if (this.agentResultStatus.textContent !== countLabel) assignText(this.agentResultStatus, countLabel);
    this.agentEmptyState.hidden = true;

    const canInsertRef = this.host.kind === "overlay" && Boolean(this.host.onInsertReference && this.host.getInsertTarget?.());
    const collapsedLookup = new Map(forest.nodes.map((n) => [n.key, n.collapsed]));
    const activeHighlight = this.pendingLineageFocusHandle ?? this.highlightedLineageHandle;
    const treeDom = renderLineageForestDOM(
      forest,
      {
        standaloneCount: this.agentLineageStandaloneCount,
        hasFilter,
        loading: this.agentLineageLoading && !this.agentLineageLoaded,
        ...(this.agentLineageError ? { error: this.agentLineageError } : {}),
        nowMs,
        canInsertRef,
        ...(activeHighlight ? { highlightHandle: activeHighlight } : {}),
        showingEndedEphemeral: this.showAllEndedEphemeralLineage,
        doc: document,
      },
      {
        onToggleCollapse: (key) => {
          const currentlyCollapsed = collapsedLookup.get(key) === true;
          if (currentlyCollapsed) {
            this.collapsedLineageHandles.delete(key);
            this.expandedLineageHandles.add(key);
          } else {
            this.expandedLineageHandles.delete(key);
            this.collapsedLineageHandles.add(key);
          }
          writeCollapsedLineageHandles(this.collapsedLineageHandles);
          this.renderAgentsSection();
        },
        onActivateRecord: (rec) => {
          if (rec.status === "live") {
            const entry = entryByHandle.get(rec.handle);
            const ephemScope = rec.live?.ephemeral ? (rec.live.draftScope ?? rec.terminals[0]?.draftScope) : undefined;
            if (ephemScope && this.host.kind === "overlay" && this.host.onFocusQuickShell) {
              void this.host.onFocusQuickShell(ephemScope);
              return;
            }
            if (entry?.liveSession) {
              if (this.host.kind === "overlay" && this.host.onFocusActiveSession(entry.liveSession)) {
                return;
              }
              const dummyBtn = document.createElement("button");
              const dummyStatus = document.createElement("span");
              this.navigateOrOpenTerminal(entry.liveSession, dummyBtn, dummyStatus);
              return;
            }
          }
          this.navigateToSection({ section: "agents", agent: rec.handle, view: "list" });
        },
        onViewDetails: (rec) => {
          this.navigateToSection({ section: "agents", agent: rec.handle, view: "list" });
        },
        onForkRecord: (rec, triggerBtn) => {
          const canonical = canonicalAgentKind(rec.provider.kind);
          const effectiveForkPrefix = effectiveAgentForkPrefix(this.agentPrefs, canonical);
          const forkCmd = buildSafeAgentForkCommand({
            providerKind: rec.provider.kind,
            agentId: rec.agentId,
            ...(rec.launchCwd ? { launchCwd: rec.launchCwd } : {}),
            ...(effectiveForkPrefix ? { customPrefix: effectiveForkPrefix } : {}),
          });
          if (!forkCmd.ok) {
            this.announceTransientStatus(forkCmd.reason);
            return;
          }
          if (this.host.kind === "overlay" && this.host.onStageForkCommand) {
            void this.host.onStageForkCommand(forkCmd.command, rec.realm).then((outcome) => {
              if (this.destroyed) return;
              if (outcome === "staged") {
                this.announceTransientStatus("Staged fork command in Quick Shell");
              } else if (outcome === "unavailable") {
                void copyTextDeviceLocal(forkCmd.command).then((ok) => {
                  this.announceTransientStatus(ok ? "Copied fork command (Quick Shell unavailable)" : "Couldn't stage or copy fork command");
                });
              }
            });
          } else {
            void copyTextDeviceLocal(forkCmd.command).then((ok) => {
              triggerBtn.dataset.feedback = ok ? "ok" : "err";
              this.announceTransientStatus(ok ? "Copied fork command" : "Copy failed");
              setTimeout(() => { delete triggerBtn.dataset.feedback; }, 1_200);
            });
          }
        },
        ...(this.host.kind === "overlay" && this.host.onFocusQuickShell ? {
          onKeepEphemeral: (rec) => {
            const ephemScope = rec.live?.draftScope ?? rec.terminals[0]?.draftScope;
            if (ephemScope && this.host.kind === "overlay" && this.host.onFocusQuickShell) {
              void this.host.onFocusQuickShell(ephemScope, { openKeep: true });
            }
          },
        } : {}),
        onFilterSameFolder: (folderPath) => {
          this.agentFolderFilter = folderPath;
          this.renderAgentsSection();
        },
        onToggleShowEndedEphemeral: () => {
          this.showAllEndedEphemeralLineage = !this.showAllEndedEphemeralLineage;
          this.renderAgentsSection();
        },
        ...(this.host.kind === "overlay" && this.host.onInsertReference ? {
          onInsertRef: (rec, btn) => {
            this.insertAgentReference({
              handle: rec.handle,
              sourceRealm: rec.realm,
              fallbackText: (crossRealm) => formatRecordFallbackRefText(rec, { crossRealm }),
              liveSession: entryByHandle.get(rec.handle)?.liveSession,
              btn,
              mode: "icon",
            });
          },
        } : {}),
        onCopyRef: (rec, btn) => {
          btn.dataset.feedback = "pending";
          void copyAgentRefWithMaterialization({
            handle: rec.handle,
            fallbackText: formatRecordFallbackRefText(rec),
            mode: "ref",
            fetcher: this.fetcher,
          }).then((outcome) => {
            btn.dataset.feedback = outcome.state;
            this.announceTransientStatus(outcome.message);
            setTimeout(() => { delete btn.dataset.feedback; }, 1_400);
          });
        },
        onEditRecord: (rec, triggerBtn) => {
          const entry = entryByHandle.get(rec.handle) ?? Object.freeze({
            key: rec.handle,
            handle: rec.handle,
            status: rec.status === "live" ? "live" as const : rec.status === "unknown" ? "unknown" as const : "past" as const,
            providerKind: rec.provider.kind,
            providerLabel: rec.provider.label,
            monogram: rec.provider.monogram,
            agentId: rec.agentId,
            ...(rec.role ? { role: rec.role } : {}),
            ...(rec.alias ? { alias: rec.alias } : {}),
            ...(rec.description ? { description: rec.description } : {}),
            ...(rec.title ? { title: rec.title } : {}),
            displayTitle: agentDisplayTitle({ alias: rec.alias, title: rec.title, providerKind: rec.provider.kind, terminalName: rec.terminals[0]?.name }),
            firstSeenAt: rec.firstSeenAt,
            lastActiveAt: rec.lastActiveAt,
            ...(rec.endedAt !== undefined ? { endedAt: rec.endedAt } : {}),
            revision: rec.revision,
            tone: rec.status === "live" ? "working" as const : rec.status === "unknown" ? "unknown" as const : "ended" as const,
            stateLabel: rec.status === "live" ? "Live" : rec.status === "unknown" ? "Unverified" : "Ended",
            terminalAlive: Boolean(rec.terminals[0]?.alive),
            record: rec,
          });
          this.openAgentEditDialog(entry, triggerBtn);
        },
        onShowList: () => {
          this.agentViewMode = "list";
          writeAgentViewPref("list");
          this.syncAgentUrlHash();
          this.renderAgentsSection();
        },
        onRetry: () => {
          this.agentLineageError = "";
          void this.refreshAgentLineage(true);
          this.renderAgentsSection();
        },
        onAnnounce: (msg) => this.announceTransientStatus(msg),
      },
    );
    this.agentListContainer.replaceChildren(treeDom);
    this.syncInsertButtons();
    if (this.pendingLineageFocusHandle) {
      const targetHandle = this.pendingLineageFocusHandle;
      const targetNode = this.agentListContainer.querySelector<HTMLElement>(
        `.lineage-node[data-node-key="${CSS.escape(targetHandle)}"]`,
      );
      if (targetNode) {
        this.pendingLineageFocusHandle = undefined;
        this.highlightedLineageHandle = targetHandle;
        targetNode.dataset.highlighted = "true";
        if (this.lineageHighlightTimer !== undefined) clearTimeout(this.lineageHighlightTimer);
        this.lineageHighlightTimer = setTimeout(() => {
          this.lineageHighlightTimer = undefined;
          if (this.highlightedLineageHandle === targetHandle) {
            this.highlightedLineageHandle = undefined;
          }
          for (const el of this.agentListContainer.querySelectorAll<HTMLElement>('.lineage-node[data-highlighted="true"]')) {
            delete el.dataset.highlighted;
          }
        }, 2_400);
        targetNode.scrollIntoView({ block: "center" });
        targetNode.querySelector<HTMLElement>('[data-focus-slot="main"], [data-focus-slot="toggle"]')?.focus({ preventScroll: true });
        return;
      }
      // If lineage has finished loading and target isn't present (e.g. filtered out), clear pending.
      if (this.agentLineageLoaded && !this.agentLineageLoading) {
        this.pendingLineageFocusHandle = undefined;
      }
    }
    if (activeBefore && !activeBefore.isConnected && activeNodeKey) {
      const nodeEl = this.agentListContainer.querySelector<HTMLElement>(`.lineage-node[data-node-key="${CSS.escape(activeNodeKey)}"]`);
      const target = (activeFocusSlot
        ? nodeEl?.querySelector<HTMLElement>(`[data-focus-slot="${CSS.escape(activeFocusSlot)}"]`)
        : null)
        ?? nodeEl?.querySelector<HTMLElement>('[data-focus-slot="toggle"], [data-focus-slot="main"]');
      target?.focus({ preventScroll: true });
    }
  }

  private insertDisabledMessage(): string {
    return (this.host.kind === "overlay" ? this.host.insertDisabledTitle?.() : undefined) ?? "Select an active Control pane";
  }

  /** Every Insert button is on while there is a place for the text, and says which one, or why it is off. */
  private syncInsertButton(btn: HTMLButtonElement): void {
    btn.dataset.readyTitle ??= btn.title;
    const target = this.host.kind === "overlay" ? this.host.getInsertTarget?.() : undefined;
    const ready = target !== undefined;
    btn.title = !ready ? this.insertDisabledMessage() : target.place ? `Insert reference into ${target.place}` : btn.dataset.readyTitle;
    if (ready && btn.dataset.busy !== "true") btn.removeAttribute("aria-disabled");
    else btn.setAttribute("aria-disabled", "true");
  }

  private syncInsertButtons(): void {
    for (const btn of this.root.querySelectorAll<HTMLButtonElement>('[data-ref-action="insert"]')) this.syncInsertButton(btn);
  }

  private insertAgentReference(opts: Readonly<{
    handle: string | undefined;
    sourceRealm: string | undefined;
    fallbackText: (crossRealm: boolean) => string;
    liveSession: DashboardSession | undefined;
    btn: HTMLButtonElement;
    mode: "card" | "icon";
  }>): void {
    const { handle, sourceRealm, fallbackText, liveSession, btn, mode } = opts;
    if (this.host.kind !== "overlay" || !this.host.onInsertReference || btn.dataset.busy === "true") return;
    const report = (state: "ok" | "degraded" | "err", message: string): void => {
      if (mode === "card") {
        this.flashAgentRefButton(btn, state, message);
        return;
      }
      btn.dataset.feedback = state;
      this.announceTransientStatus(message);
      setTimeout(() => { delete btn.dataset.feedback; }, state === "ok" ? 1_400 : 2_400);
    };
    const capturedTarget = this.host.getInsertTarget?.();
    const expectedScope = capturedTarget?.scope;
    if (!expectedScope) {
      report("err", this.insertDisabledMessage());
      return;
    }
    const destRealm = capturedTarget?.realm ?? this.host.activeRealm?.() ?? sourceRealm;
    const crossRealm = Boolean(destRealm && sourceRealm && destRealm !== sourceRealm);
    const resolvedFallback = fallbackText(crossRealm);
    if (!handle) {
      const outcome = this.host.onInsertReference(resolvedFallback, liveSession, undefined, expectedScope);
      const ok = isAgentRefInsertOk(outcome);
      report(ok ? "ok" : "err", ok ? "Inserted reference" : describeAgentRefInsertFailure(outcome, "Select an active Control pane"));
      return;
    }
    let allowCrossRealm = false;
    if (crossRealm) {
      if (!capturedTarget?.source) {
        const outcome = this.host.onInsertReference(resolvedFallback, liveSession, undefined, expectedScope);
        const ok = isAgentRefInsertOk(outcome);
        report(ok ? "degraded" : "err", ok ? "Cross-realm file skipped — inserted handle only" : describeAgentRefInsertFailure(outcome, "Select an active Control pane"));
        return;
      }
      if (typeof window !== "undefined" && typeof window.confirm === "function") {
        allowCrossRealm = window.confirm(
          `Stage agent reference ${handle} from realm "${sourceRealm}" into realm "${destRealm}"? Launch paths are omitted across realms.`,
        );
      }
      if (!allowCrossRealm) {
        this.announceTransientStatus("Cross-realm staging cancelled");
        return;
      }
    }
    btn.dataset.busy = "true";
    if (mode === "icon") btn.dataset.feedback = "pending";
    btn.setAttribute("aria-disabled", "true");
    const matOpts = capturedTarget?.source
      ? { destinationSource: capturedTarget.source, allowCrossRealm, fetcher: this.fetcher }
      : { fetcher: this.fetcher };
    void materializeAgentRef(handle, matOpts).then((res) => {
      delete btn.dataset.busy;
      if (mode === "icon" && btn.dataset.feedback === "pending") delete btn.dataset.feedback;
      this.syncInsertButton(btn);
      if (this.host.kind !== "overlay" || !this.host.onInsertReference) return;
      if (res.ok) {
        const outcome = this.host.onInsertReference(res.text, liveSession, undefined, expectedScope);
        if (!isAgentRefInsertOk(outcome)) {
          report("err", describeAgentRefInsertFailure(outcome));
          return;
        }
        report(
          res.fileStaged ? "ok" : "degraded",
          res.fileStaged ? `Inserted ref ${handle}` : "Ref file unavailable — inserted handle only",
        );
      } else if (res.kind === "not_found" || res.kind === "forbidden" || res.kind === "cross_realm_confirmation_required") {
        report("err", res.message);
      } else {
        const outcome = this.host.onInsertReference(resolvedFallback, liveSession, undefined, expectedScope);
        const ok = isAgentRefInsertOk(outcome);
        report(ok ? "degraded" : "err", ok ? "Ref file unavailable — inserted handle only" : describeAgentRefInsertFailure(outcome));
      }
    });
  }

  private collectDashboardDescendants(rootHandle: string): Set<string> {
    const childrenByParent = new Map<string, string[]>();
    const addEdge = (child: string, parent: string | undefined): void => {
      if (!parent || child === parent) return;
      const list = childrenByParent.get(parent) ?? [];
      list.push(child);
      childrenByParent.set(parent, list);
    };
    for (const rec of this.agentRegistryRecords.values()) addEdge(rec.handle, rec.lineage?.parentHandle);
    for (const rec of this.agentLineageRecords) addEdge(rec.handle, rec.lineage?.parentHandle);
    for (const realm of this.inventory?.realms ?? []) {
      for (const srv of realm.servers) {
        for (const sess of srv.sessions) {
          if (sess.agent?.handle) addEdge(sess.agent.handle, sess.agent.lineage?.parentHandle);
        }
      }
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

  private buildDashboardParentOptions(excludeHandle: string, targetRealm?: string): readonly AgentParentOption[] {
    const seen = this.collectDashboardDescendants(excludeHandle);
    const opts: AgentParentOption[] = [];
    const { live, unverified, past } = this.buildAgentEntries(Date.now());
    for (const e of [...live, ...unverified]) {
      if (!e.handle || seen.has(e.handle)) continue;
      const realm = e.liveSession?.realm ?? e.record?.realm;
      if (targetRealm && realm && realm !== targetRealm) continue;
      seen.add(e.handle);
      opts.push(Object.freeze({ handle: e.handle, label: e.displayTitle, providerLabel: e.providerLabel, status: "live" as const }));
    }
    for (const e of past) {
      if (!e.handle || seen.has(e.handle)) continue;
      const realm = e.record?.realm ?? e.liveSession?.realm;
      if (targetRealm && realm && realm !== targetRealm) continue;
      seen.add(e.handle);
      opts.push(Object.freeze({ handle: e.handle, label: e.displayTitle, providerLabel: e.providerLabel, status: "past" as const }));
    }
    for (const rec of this.agentLineageRecords) {
      if (seen.has(rec.handle)) continue;
      if (targetRealm && rec.realm !== targetRealm) continue;
      seen.add(rec.handle);
      opts.push(Object.freeze({
        handle: rec.handle,
        label: agentDisplayTitle({ alias: rec.alias, title: rec.title, providerKind: rec.provider.kind, terminalName: rec.terminals[0]?.name }),
        providerLabel: rec.provider.label,
        status: rec.status === "live" ? "live" as const : "past" as const,
      }));
    }
    return opts;
  }

  private openAgentEditDialog(entry: UnifiedAgentEntry, triggerBtn: HTMLElement): void {
    const handle = entry.handle;
    if (!handle) return;
    if (this.agentEditDialog) {
      this.agentEditDialog.close();
      this.agentEditDialog.remove();
      this.agentEditDialog = undefined;
    }
    this.agentEditReturnFocus = triggerBtn;
    const triggerSlot = triggerBtn.dataset.focusSlot || "edit";
    const targetRealm = entry.record?.realm ?? entry.liveSession?.realm;

    const dialog = element("dialog", "session-alias-dialog agent-edit-dialog");
    this.agentEditDialog = dialog;
    const heading = element("h2", undefined, "Edit agent");
    heading.id = `agent-edit-title-${handle}`;
    dialog.setAttribute("aria-labelledby", heading.id);
    const closeBtn = element("button", "dashboard-icon-button", "×");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "Close edit agent dialog");
    const headRow = element("div", "dashboard-panel-heading");
    headRow.append(heading, closeBtn);

    const contextLine = element("div", "agent-edit-dialog__context");
    const mono = element("span", "persea-agent-mono", entry.monogram);
    mono.dataset.agentTone = entry.tone;
    mono.setAttribute("aria-hidden", "true");
    contextLine.append(
      mono,
      element("span", undefined, ` ${entry.providerLabel} · `),
      element("code", "agent-card__code", handle),
    );
    if (entry.firstSeenAt) {
      contextLine.append(element("span", undefined, " · started "), makeTimeEl(entry.firstSeenAt, formatAgentTime(entry.firstSeenAt)));
    }

    const initialLineage = entry.record?.lineage ?? entry.liveSession?.agent?.lineage;
    const restoredDraft = this.agentEditDrafts.get(handle);
    let clearDraftOnClose = false;
    const formHandle = createAgentEditForm({
      handle,
      displayLabel: entry.displayTitle,
      layout: "dialog",
      ...(entry.alias !== undefined ? { initialAlias: entry.alias } : {}),
      ...(entry.description !== undefined ? { initialDescription: entry.description } : {}),
      ...(initialLineage?.parentHandle ? { initialParentHandle: initialLineage.parentHandle } : {}),
      ...(initialLineage?.parentAgentId ? { initialParentAgentId: initialLineage.parentAgentId } : {}),
      ...(initialLineage?.kind ? { initialLineageKind: initialLineage.kind } : {}),
      ...(entry.record?.lineage?.hasAutoParent ? { hasAutoParent: true } : {}),
      initialRevision: entry.revision ?? entry.record?.revision ?? "1",
      aliasPlaceholder: entry.title || `${entry.providerLabel} agent`,
      parentOptions: this.buildDashboardParentOptions(handle, targetRealm),
      loadingDetail: !entry.record,
      ...(restoredDraft ? { restoredDraft } : {}),
      onDraftChange: (draft) => {
        if (draft) this.agentEditDrafts.set(handle, draft);
        else this.agentEditDrafts.delete(handle);
      },
      fetcher: this.fetcher,
      onSaved: (record) => {
        if (this.destroyed) return;
        clearDraftOnClose = true;
        this.agentEditDrafts.delete(handle);
        const prevDetail = this.agentDetailsCache.get(handle);
        const merged = prevDetail?.visits && !record.visits
          ? Object.freeze({ ...record, visits: prevDetail.visits })
          : record;
        this.agentRegistryRecords.set(handle, merged);
        if (this.agentGroupPastRecords.has(handle)) this.agentGroupPastRecords.set(handle, merged);
        if (this.agentIncarnationRecords.has(handle)) this.agentIncarnationRecords.set(handle, merged);
        if (prevDetail) this.agentDetailsCache.set(handle, merged);
        this.terminalAgentsCache.clear();
        this.applyAgentPatchToInventory(merged);
        if (this.agentLineageLoaded || this.agentViewMode === "lineage") {
          void this.refreshAgentLineage(true);
        }
        this.renderAgentsSection();
        this.announceTransientStatus("Saved");
        dialog.close();
      },
      onCancel: () => {
        clearDraftOnClose = true;
        this.agentEditDrafts.delete(handle);
        dialog.close();
      },
      doc: document,
      win: window,
    });

    closeBtn.addEventListener("click", () => {
      if (!formHandle.isSaving()) dialog.close();
    });
    dialog.addEventListener("cancel", (event) => {
      if (formHandle.isSaving()) event.preventDefault();
    });
    dialog.addEventListener("click", (event) => {
      if (event.target !== dialog || formHandle.isDirty() || formHandle.isSaving()) return;
      const bounds = dialog.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) {
        dialog.close();
      }
    });
    dialog.addEventListener("close", () => {
      if (!clearDraftOnClose && formHandle.isDirty()) {
        this.agentEditDrafts.set(handle, formHandle.currentDraft());
      } else if (clearDraftOnClose || !formHandle.isDirty()) {
        this.agentEditDrafts.delete(handle);
      }
      formHandle.dispose();
      const returnTo = this.agentEditReturnFocus;
      dialog.remove();
      if (this.agentEditDialog === dialog) this.agentEditDialog = undefined;
      if (returnTo && returnTo.isConnected && returnTo.getClientRects().length > 0) {
        returnTo.focus({ preventScroll: true });
      } else {
        const card = this.agentListContainer.querySelector<HTMLElement>(`.agent-card[data-agent-handle="${CSS.escape(handle)}"]`);
        const slotEl = card?.querySelector<HTMLElement>(`[data-focus-slot="${CSS.escape(triggerSlot)}"]`);
        const target = slotEl && slotEl.getClientRects().length > 0
          ? slotEl
          : card?.querySelector<HTMLElement>(".agent-card__disclosure");
        target?.focus({ preventScroll: true });
      }
    });

    dialog.append(headRow, contextLine, formHandle.element);
    this.root.append(dialog);
    dialog.showModal();
    formHandle.focusPrimary(false);

    if (!entry.record) {
      void fetchAgentSessionDetail(handle, this.fetcher).then((detail) => {
        if (this.destroyed || !dialog.open) return;
        if (detail) {
          formHandle.hydrateDetail(detail, false);
          formHandle.updateParentOptions(this.buildDashboardParentOptions(handle, detail.realm || targetRealm));
        } else {
          formHandle.hydrateDetail(undefined, true);
        }
      }).catch(() => {
        if (this.destroyed || !dialog.open) return;
        formHandle.hydrateDetail(undefined, true);
      });
    }
  }

  private ensureTerminalAgentsLoaded(session: DashboardSession, container: HTMLElement): void {
    if (!this.agentPrefs.enabled) {
      container.hidden = true;
      return;
    }
    const key = `${session.realm}/${session.server}/${session.name}`;
    const cached = this.terminalAgentsCache.get(key);
    if (cached && Date.now() - cached.at < TERMINAL_AGENTS_CACHE_MS) {
      this.renderTerminalAgentsSection(session, container, cached);
      return;
    }
    if (this.terminalAgentsInFlight.has(key)) return;
    const req = fetchAgentSessions({ terminal: key, status: "all", limit: 5, refresh: false }, this.fetcher)
      .then((resp) => {
        if (this.destroyed) return;
        const entry = Object.freeze({ at: Date.now(), items: resp.items, ...(resp.nextCursor ? { nextCursor: resp.nextCursor } : {}) });
        this.terminalAgentsCache.set(key, entry);
        if (container.isConnected) this.renderTerminalAgentsSection(session, container, entry);
      })
      .catch(() => {
        if (container.isConnected && !cached) container.hidden = true;
      })
      .finally(() => {
        this.terminalAgentsInFlight.delete(key);
      });
    this.terminalAgentsInFlight.set(key, req);
  }

  private renderTerminalAgentsSection(
    session: DashboardSession,
    container: HTMLElement,
    data: Readonly<{ items: readonly AgentRegistryRecord[]; nextCursor?: string }>,
  ): void {
    if (!this.agentPrefs.enabled || data.items.length === 0) {
      container.replaceChildren();
      container.hidden = true;
      return;
    }
    const nowMs = Date.now();
    const termKey = `${session.realm}/${session.server}/${session.name}`;
    const headingCount = data.nextCursor ? `${data.items.length}+` : String(data.items.length);
    const heading = element("h4", "session-agents__title", `Agents in this terminal (${headingCount})`);
    const list = element("ul", "session-agents__list");
    for (const rec of data.items.slice(0, 5)) {
      const li = element("li", "session-agents__row");
      const tone = rec.status === "live" && rec.live
        ? presentAgentState({
          kind: rec.provider.kind,
          state: rec.live.state,
          presence: rec.live.presence === "detected" ? "detected" : "reported",
          reportedAt: rec.lastActiveAt,
        }, nowMs).tone
        : "ended";
      const mono = element("span", "persea-agent-mono session-agents__mono", rec.provider.monogram);
      mono.dataset.agentTone = tone;
      mono.setAttribute("aria-hidden", "true");
      const title = agentDisplayTitle({
        alias: rec.alias,
        title: rec.title,
        providerKind: rec.provider.kind,
        terminalName: session.name,
      });
      const link = element("a", "session-agents__link", title);
      link.href = `/#section=agents&agent=${encodeURIComponent(rec.handle)}`;
      link.addEventListener("click", (event) => {
        if (!event.isTrusted || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        this.navigateToSection({ section: "agents", agent: rec.handle });
      });
      const stateText = rec.status === "live" && rec.live
        ? (rec.live.state === "attention" ? "Needs attention" : rec.live.state === "working" ? "Working" : rec.live.state === "idle" ? "Idle" : "Live")
        : (rec.endedAt ? `Ended ${formatAgentTime(rec.endedAt, nowMs)}` : "Ended");
      // P1-5: show THIS terminal incarnation's visit count (matching draftScope
      // before name so same-name closed incarnations never shadow the live one).
      const termVisits = (
        rec.terminals.find((t) => t.draftScope === session.draftScope)
        ?? rec.terminals.find((t) => !t.draftScope && t.realm === session.realm && t.server === session.server && t.name === session.name)
        ?? rec.terminals.find((t) => t.realm === session.realm && t.server === session.server && t.name === session.name)
      )?.visits ?? rec.visitCount;
      const meta = element("span", "session-agents__meta", `${stateText} · ${formatAgentVisitCount(termVisits)}`);
      const copyBtn = element("button", "dashboard-icon-button session-agents__copy");
      copyBtn.type = "button";
      copyBtn.title = `Copy ref ${rec.handle}`;
      copyBtn.setAttribute("aria-label", `Copy ref ${rec.handle}`);
      const iconSlot = element("span", "agent-ref-btn__icon");
      iconSlot.append(copyIcon());
      copyBtn.append(iconSlot);
      copyBtn.addEventListener("click", () => {
        void copyAgentRefWithMaterialization({
          handle: rec.handle,
          fallbackText: formatRecordFallbackRefText(rec),
          mode: "ref",
          fetcher: this.fetcher,
        }).then((outcome) => {
          this.flashAgentRefButton(copyBtn, outcome.state, outcome.message);
        });
      });
      li.append(mono, link, meta, copyBtn);
      list.append(li);
    }
    const children: HTMLElement[] = [heading, list];
    if (data.nextCursor || data.items.length > 5) {
      const allLink = element("a", "session-agents__all", "View all in Agents");
      allLink.href = `/#section=agents&terminal=${encodeURIComponent(termKey)}`;
      allLink.addEventListener("click", (event) => {
        if (!event.isTrusted || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        this.navigateToSection({ section: "agents", terminal: termKey });
      });
      children.push(allLink);
    }
    container.replaceChildren(...children);
    container.hidden = false;
  }

  private async triggerAgentTakeover(session: DashboardSession, resume: boolean, button: HTMLButtonElement): Promise<void> {
    if (button.disabled || !button.isConnected) return;
    button.disabled = true;
    this.gate.setMutating(true);
    try {
      const csrf = await refreshCSRFToken(undefined, this.fetcher);
      const response = await this.fetcher("/api/agent-takeover", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Persea-CSRF": csrf },
        body: JSON.stringify({
          realm: session.realm,
          server: session.server,
          name: session.name,
          session_id: session.sessionId,
          ...(resume ? { resume: true } : {}),
        }),
        cache: "no-store",
        credentials: "same-origin",
      });
      if (!response.ok) {
        assignText(this.status, response.status === 409 ? "Session changed; refreshing list." : resume ? "Could not resume agents for this session." : "Could not pause agents for this session.");
        if (response.status === 409) await this.refresh("mutation");
        return;
      }
      assignText(this.status, resume ? `Resumed agent access for ${session.name}.` : `Paused agent writes for ${session.name}.`);
      await this.refresh("mutation");
    } catch (error) {
      assignText(this.status, error instanceof RequestTimeoutError ? "No reply from the server. Try again." : "Could not update agent access.");
    } finally {
      this.gate.setMutating(false);
      button.disabled = false;
    }
  }
}
