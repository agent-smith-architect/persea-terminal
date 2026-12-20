import "./chrome_controls.css";
import { installTapFeedback } from "./tap_feedback";
import { hasDraft, preserveFocus, reconcileChildren } from "./dashboard_dom";
import { compareSessionNames, knownOutputTime, sessionMetadata, SESSION_METADATA_HELP } from "./session_metadata";
import { readSessionDiscovery, type SessionDiscovery } from "./session_discovery";
import { RECENT_PAGE_SIZE, SESSION_PAGE_SIZE, clampPage, paginateItems, recentSessionResolution, recentSessions, totalPageCount, type RecentSession } from "./dashboard_recent";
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
import { SCROLLBACK_CHOICES as HISTORY_CHOICES, ADOPTION_HISTORY_ROWS, SCROLLBACK_STORAGE_KEY, TERMINAL_SCROLLBACK_STORAGE_KEY, type ScrollbackRows as HistoryChoice, createScrollbackControl, readScrollbackRows, readTerminalScrollbackRows, saveScrollbackRows } from "./scrollback_preferences";
import { clearTerminalFontContext, pruneWorkspaceFontContexts, workspaceFontContext } from "./terminal_font_preferences";
import { defaultSessionState, landingMemoryState, parseDefaultSessionPreference, newOperationId, pendingIdentityFromSession, readLastSession, stagePendingSession, type DefaultSessionPreference, type DefaultSessionState, type LastSessionRecord } from "./session_memory";
import { PANE_CAP, addLeaf, arrangeWithPreset, availablePresetsForCount, leaf, leafEntries, presetLabel, removeLeaf, sameSession, sessionKey, type SessionSelector, type WorkspaceLayoutPreset, type WorkspaceNode } from "./workspace_model";
import { renderWorkspaceDiagram } from "./workspace_diagram";
import {
  arrowRightIcon,
  copyIcon,
  filesTreeIcon,
  insertIcon,
  sortIcon,
  starIcon,
  workspaceFolderIcon,
} from "./workspace_icons";
import {
  UNASSIGNED_AGENT_GROUP_KEY,
  UNASSIGNED_AGENT_GROUP_LABEL,
  buildSavedWorkspaceIdsIndex,
  compactDirectoryTail,
  compactRelativeAge,
  groupAgentsByWorkspace,
  savedWorkspaceGroupSpecs,
  type AgentGroupCurrentWorkspace,
  type AgentWorkspaceGroup,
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
  agentProviderDescriptor,
  agentRoleLabel,
  buildAgentDescriptorJSON,
  formatAgentHandoffBlock,
  formatAgentTooltip,
  isSubagentRole,
  parseAgentOccupant,
  presentAgentState,
  sessionMatchesAgentSearch,
  shortAgentID,
  type SessionAgentOccupant,
} from "./agent_catalog";
export type { SessionAgentOccupant } from "./agent_catalog";
import {
  isAgentOccupantEnabled,
  isAgentProviderEnabled,
  isAgentVisibleInAgentsView,
  knownAgentProviderKinds,
  readAgentPreferences,
  setAgentProviderEnabled,
  subscribeAgentPreferences,
  writeAgentPreferences,
  type AgentPreferences,
} from "./agent_preferences";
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
export { csrfToken, aliasRequest } from "./alias_client";
export type { DashboardAlias } from "./alias_client";
export type UnifiedSessionProjection =
  | Readonly<{ state: "open"; origin: "birth" | "reconstructed"; detail?: UnifiedInventoryDetail }>
  | Readonly<{ state: "adoptable" }>
  | Readonly<{ state: "recovering" }>
  | Readonly<{ state: "blocked_alt_screen" | "blocked_multi_pane" | "blocked_multi_window" | "blocked_foreign_server" | "slots_exhausted" | "unavailable" }>;
// Presentation filters of the session list. Sorting defaults to latest output
// activity first and can be toggled to alphabetical name order without refetching.
const LIST_MODES = [["all", "All"], ["agents", "Agents"], ["pinned", "Favorites"], ["recent", "Recent"]] as const;
type ListMode = typeof LIST_MODES[number][0];
type SessionSortMode = "output" | "name";
export type SessionAgentActivity = Readonly<{ agentId: string; startedAt: number; lastWriteAt: number; expiresAt: number }>;
export type DashboardSession = Readonly<{ handles: Readonly<{ alias: string; observe: string; control: string }>; realm: string; uid: number; server: string; serverStatus: string; sessionId: string; name: string; width: number; height: number; attached: number; activity: number; outputActivity?: number; paneCommand?: string; panePath?: string; panePathLossy?: true; alternateScreen?: boolean; role?: string; note?: string; protected?: boolean; metadataRevision?: number; agentActive?: SessionAgentActivity; humanPaused?: boolean; agent?: SessionAgentOccupant; aliases: readonly DashboardAlias[]; draftScope: string; unified?: UnifiedSessionProjection; canStageImages?: true }>;

/** Returns a lossless working directory suitable for relative file-link resolution. */
export function resolvablePanePath(session: Pick<DashboardSession, "panePath" | "panePathLossy"> | undefined): string | undefined {
  if (!session || session.panePathLossy) return undefined;
  return session.panePath;
}
export type UnifiedDevLaunch = Readonly<{ state: "create"; name: string }>;
export type DashboardServer = Readonly<{ realm: string; label: string; status: string; error?: string; canCreate: boolean; canCreateEphemeral?: true; sessions: readonly DashboardSession[]; unifiedDev?: UnifiedDevLaunch }>;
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
      return { realm: name, label, status, ...(serverError ? { error: serverError } : {}), canCreate: boolean(server.can_create, `${sp}.can_create`), ...(canCreateEphemeral ? { canCreateEphemeral: true as const } : {}), sessions, ...(unifiedDev ? { unifiedDev } : {}) };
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
  const url = new URL(terminalURL(base, handle, "control", readTerminalScrollbackRows(session.draftScope, history), labels, session.draftScope));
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
  grid: HTMLElement;
  pager: PagerView;
  key: string;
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
      canAddSessionPane: (session: DashboardSession) => boolean;
      onClose: () => void;
      onOpenWorkspace: (record: WorkspaceRecord) => Promise<WorkspaceSwitchOutcome>;
      onEditActiveWorkspace: () => void;
      onFocusActiveSession: (session: DashboardSession) => boolean;
      onAddSessionPane: (session: DashboardSession) => boolean;
      onInsertReference?: (text: string, session: DashboardSession) => boolean;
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
  private readonly settingsPanel = element("section", "dashboard-settings");
  private readonly aliasArchive = element("details", "dashboard-settings-panel detached-aliases");
  private discovery: SessionDiscovery = { pinned: [], recent: [] };
  private readonly favorites: DashboardFavorites;
  private readonly favoritesStatus = element("p", "dashboard-favorites-status");
  private listMode: ListMode = "all";
  private sortMode: SessionSortMode = "output";
  private agentPrefs: AgentPreferences = readAgentPreferences();
  private workspaceFilterId = "";
  private showSubagentsFilter?: boolean;
  private readonly listModes = element("div", "dashboard-list-modes");
  private readonly segmentedModes = element("div", "dashboard-segmented");
  private readonly secondaryFilters = element("div", "dashboard-secondary-filters");
  private readonly workspaceFilterSelect = element("select", "dashboard-workspace-filter");
  private readonly subagentsToggle = element("button", "dashboard-subagents-toggle");
  private readonly agentGroupsCard = element("section", "realm-card agent-groups-card");
  private readonly agentGroupNodes = new Map<string, AgentGroupView>();
  private readonly agentGroupPages = new Map<string, number>();
  private agentExtraWorkspaces = new Map<string, readonly string[]>();
  private syncAgentSettings?: () => void;
  private lastWorkspaceFilterSignature = "";
  private cachedWorkspaceIndexSource?: readonly WorkspaceRecord[];
  private cachedWorkspacesBySession = new Map<string, readonly string[]>();
  private cachedWorkspaceIdsBySession = new Map<string, ReadonlySet<string>>();
  private readonly sortToggle = element("button", "dashboard-sort-toggle");
  private readonly newSession = element("button", "dashboard-create-shortcut", "+ New session");
  private readonly refreshButton = element("button", "dashboard-refresh dashboard-icon-button", "↻");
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
  private recentPage = 0;
  private readonly recentSection = element("section", "dashboard-recent");
  private readonly recentRows = element("div", "dashboard-recent-rows session-grid");
  private readonly recentNotes = element("div", "dashboard-recent-notes");
  private recentPager?: PagerView;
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
  private readonly gate = new RefreshGate(); private readonly status = element("p", "dashboard-status"); private readonly content = element("div", "dashboard-content"); private requestSerial = 0; private periodic?: number; private navigationReloadPending = false;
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
    if (this.navigationReloadPending) return;
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    if (!fragment.has("handle")) return;
    this.navigationReloadPending = true;
    window.location.reload();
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
    this.clipboard = new ClipboardPanel({
      text: host.kind === "overlay" ? host.snippets : new SnippetService({ fetch, origin: deviceOrigin(window) }),
      images: new ClipboardImages({ fetch, origin: deviceOrigin(window) }),
      preferences: new ClipboardPreferencesService({ fetch }),
    });
  }
  mount(): void {
    this.mountContent();
    if (this.host.kind === "page") {
      this.installPageLifecycle();
    } else {
      void this.loadDefaultPreference();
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
    this.refreshButton.type = "button"; this.refreshButton.title = "Refresh sessions"; this.refreshButton.setAttribute("aria-label", "Refresh sessions"); this.refreshButton.addEventListener("click", () => void this.refresh("manual"));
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
    headerActions.append(this.newSession, clipboard);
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
    this.searchInput.addEventListener("input", () => { this.keyboardActiveCardId = undefined; this.filterQuery = this.searchInput.value; this.serverPages.clear(); this.agentGroupPages.clear(); this.applyPresentation(); });
    this.searchInput.addEventListener("blur", () => { this.keyboardActiveCardId = undefined; this.syncSearchKeyboardActiveDom(false); });
    const clear = element("button", "dashboard-search-clear", "×"); clear.type = "button"; clear.setAttribute("aria-label", "Clear session filter");
    clear.addEventListener("click", () => { this.keyboardActiveCardId = undefined; this.searchInput.value = ""; this.filterQuery = ""; this.serverPages.clear(); this.agentGroupPages.clear(); this.applyPresentation(); this.searchInput.focus(); });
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
    search.append(searchWrap, this.refreshButton);
    this.agentGroupsCard.hidden = true;
    this.agentGroupsCard.setAttribute("aria-label", "Agent sessions by workspace");
    this.status.setAttribute("role", "status"); this.status.setAttribute("aria-live", "polite"); this.workspacePanel.setAttribute("aria-label", "Workspaces");
    if (isOverlay) {
      this.root.classList.add("dashboard", "dashboard--overlay");
      this.root.setAttribute("aria-label", "Persea Terminal dashboard overlay");
    } else {
      this.root.className = "dashboard";
      this.root.setAttribute("aria-label", "Persea Terminal dashboard");
    }
    this.landing.setAttribute("aria-label", "Recent and default sessions");
    const recentHeading = element("div", "dashboard-recent-heading");
    const recentTitleGroup = element("div", "dashboard-recent-title");
    recentTitleGroup.append(element("h2", undefined, "Recent"), element("p", undefined, "Opened on this device"));
    this.recentPager = this.createPager("recent sessions", (delta) => {
      this.recentPage = clampPage(this.recentPage + delta, this.recentProjection.length, RECENT_PAGE_SIZE);
      preserveFocus(() => this.renderLanding());
    }, true);
    recentHeading.append(recentTitleGroup, this.recentPager.el);
    this.recentSection.append(recentHeading, this.recentNotes, this.recentRows);
    this.defaultSection.append(element("h2", undefined, "Default session"), this.defaultNotes, this.defaultRows);
    this.landing.append(this.recentSection, this.defaultSection);
    this.landing.hidden = true;
    this.resultStatus.setAttribute("role", "status");
    this.emptyResults.hidden = true;
    const reset = element("button", undefined, "Clear filter"); reset.type = "button";
    reset.addEventListener("click", () => {
      this.listMode = "all";
      this.workspaceFilterId = "";
      this.workspaceFilterSelect.value = "";
      this.showSubagentsFilter = undefined;
      clear.click();
    });
    this.emptyResults.append(element("p", undefined, "No sessions match this filter."), reset);
    if (this.agentPrefs.enabled && this.agentPrefs.defaultDashboardToAgents) {
      this.listMode = "agents";
    }
    this.listModes.setAttribute("aria-label", "Session lists");
    this.segmentedModes.setAttribute("role", "group");
    this.segmentedModes.setAttribute("aria-label", "Filter mode");
    for (const [mode, label] of LIST_MODES) {
      const button = element("button", undefined, label); button.type = "button"; button.dataset.mode = mode;
      if (mode === "agents" && !this.agentPrefs.enabled) button.hidden = true;
      button.addEventListener("click", () => { this.listMode = mode; this.serverPages.clear(); this.agentGroupPages.clear(); if (this.inventory) preserveFocus(() => this.render(this.inventory!)); else this.applyPresentation(); });
      this.segmentedModes.append(button);
    }
    this.listModes.append(this.segmentedModes);
    this.workspaceFilterSelect.setAttribute("aria-label", "Filter by workspace");
    this.workspaceFilterSelect.title = "Filter sessions by workspace";
    this.workspaceFilterSelect.addEventListener("change", () => {
      this.workspaceFilterId = this.workspaceFilterSelect.value;
      this.serverPages.clear();
      this.agentGroupPages.clear();
      this.applyPresentation();
    });
    this.subagentsToggle.type = "button";
    this.subagentsToggle.addEventListener("click", () => {
      const current = this.showSubagentsFilter ?? this.agentPrefs.showSubagents;
      this.showSubagentsFilter = !current;
      this.serverPages.clear();
      this.agentGroupPages.clear();
      this.applyPresentation();
    });
    this.secondaryFilters.append(this.workspaceFilterSelect, this.subagentsToggle);
    this.secondaryFilters.hidden = true;
    this.cleanup.push(subscribeAgentPreferences((next) => {
      this.agentPrefs = next;
      if (!next.enabled && this.listMode === "agents") this.listMode = "all";
      this.syncAgentSettings?.();
      if (this.inventory) preserveFocus(() => this.render(this.inventory!));
      else this.applyPresentation();
    }));
    this.sortToggle.type = "button";
    this.syncSortToggle();
    this.sortToggle.addEventListener("click", () => {
      this.sortMode = this.sortMode === "output" ? "name" : "output";
      this.serverPages.clear();
      this.agentGroupPages.clear();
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
      if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey && !this.sessionsPanel.hidden) {
        const target = event.target;
        if (target instanceof HTMLElement && (target.matches("input, textarea, select") || target.isContentEditable)) return;
        event.preventDefault(); this.searchInput.focus(); this.searchInput.select();
      }
    };
    document.addEventListener("keydown", onKeydown); this.cleanup.push(() => document.removeEventListener("keydown", onKeydown));
    const toolbar = element("div", "dashboard-toolbar"); this.listModes.append(this.resultStatus); toolbar.append(search, this.listModes, this.secondaryFilters);
    this.favoritesStatus.setAttribute("role", "status");
    this.sessionsPanel.append(toolbar, this.favoritesStatus, this.emptyResults, this.content);
    this.settingsPanel.append(this.sessionsCard(scrollback.label), this.agentsCard(), this.appearanceCard(), this.startupSizingCard(), this.keyboardCard(), this.aliasArchive);
    const navigation = element("nav", "dashboard-navigation"); navigation.setAttribute("aria-label", "Dashboard sections");
    const panels = [{ label: "Sessions", panel: this.sessionsPanel }, { label: "Workspaces", panel: this.workspacePanel }, { label: "Settings", panel: this.settingsPanel }];
    for (const { label, panel } of panels) {
      panel.id = `dashboard-${label.toLowerCase()}`;
      const button = element("button", undefined, label); button.type = "button";
      button.setAttribute("aria-controls", panel.id); button.setAttribute("aria-current", label === "Sessions" ? "page" : "false");
      button.addEventListener("click", () => {
        titles.querySelector("h1")!.textContent = label;
        for (const entry of panels) entry.panel.hidden = entry.panel !== panel;
        this.landing.hidden = panel !== this.sessionsPanel || !this.landingHasContent || this.listMode === "agents";
        this.creationPanel.hidden = true; this.newSession.setAttribute("aria-expanded", "false");
        this.newSession.hidden = panel !== this.sessionsPanel || this.createTargets.size === 0;
        if (panel === this.workspacePanel || (panel === this.settingsPanel && !this.workspacesLoaded)) void this.refreshWorkspaces();
        if (panel === this.settingsPanel) { this.syncQuickShellSettings?.(); this.syncAgentSettings?.(); }
        this.landingFocusPending = false;
        for (const sibling of Array.from(navigation.children)) sibling.setAttribute("aria-current", String(sibling === button ? "page" : "false"));
      });
      navigation.append(button); panel.hidden = label !== "Sessions";
    }
    navigation.addEventListener("keydown", (event) => {
      const buttons = Array.from(navigation.querySelectorAll<HTMLButtonElement>("button"));
      const index = buttons.findIndex((candidate) => candidate === document.activeElement);
      if (index < 0 || buttons.length === 0) return;
      if (event.key === "ArrowRight") { event.preventDefault(); buttons[(index + 1) % buttons.length]!.focus(); }
      else if (event.key === "ArrowLeft") { event.preventDefault(); buttons[(index - 1 + buttons.length) % buttons.length]!.focus(); }
      else if (event.key === "Home") { event.preventDefault(); buttons[0]!.focus(); }
      else if (event.key === "End") { event.preventDefault(); buttons[buttons.length - 1]!.focus(); }
    });
    this.root.replaceChildren(header, navigation, this.creationPanel, this.landing, this.status, this.sessionsPanel, this.workspacePanel, this.settingsPanel);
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
    window.addEventListener("pageshow", this.onPageShow); window.addEventListener("hashchange", this.handleFragmentTransition); document.addEventListener("visibilitychange", this.onVisibility); window.addEventListener("online", this.onOnline); this.periodic = window.setInterval(() => { if (document.visibilityState === "visible") void this.refresh("background"); }, 60_000); void this.refresh("initial");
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
    window.clearTimeout(this.refreshRetry);
    this.refreshRetry = undefined;
    for (const control of this.previewVisibilityControls) control.suspend();
  }
  /** Resumes the mounted overlay, preserving tab/search/scroll state and refreshing cleanly. */
  resume(): void {
    if (this.destroyed) return;
    this.suspended = false;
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
    if (this.searchInput.value !== "" || this.keyboardActiveCardId !== undefined) {
      this.keyboardActiveCardId = undefined;
      this.searchInput.value = "";
      this.filterQuery = "";
      this.serverPages.clear();
      this.agentGroupPages.clear();
      this.applyPresentation();
      this.searchInput.focus({ preventScroll: true });
      return true;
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
    togglesGrid.append(enabledToggle.label, defaultAgentsToggle.label, subagentsToggle.label);

    const providersWrap = element("div", "dashboard-agent-providers");
    const providersHeading = element("span", "dashboard-appearance__caption", "Enabled agent harnesses");
    const providersList = element("div", "dashboard-agent-provider-chips");
    providersWrap.append(providersHeading, providersList);

    const sync = (): void => {
      const prefs = this.agentPrefs;
      enabledToggle.input.checked = prefs.enabled;
      defaultAgentsToggle.input.checked = prefs.defaultDashboardToAgents;
      defaultAgentsToggle.input.disabled = !prefs.enabled;
      subagentsToggle.input.checked = prefs.showSubagents;
      subagentsToggle.input.disabled = !prefs.enabled;

      const observed = new Set<string>();
      for (const realm of this.inventory?.realms ?? []) {
        for (const srv of realm.servers) {
          for (const sess of srv.sessions) {
            if (sess.agent?.kind) observed.add(sess.agent.kind);
          }
        }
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

    body.append(note, togglesGrid, providersWrap);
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

  private syncWorkspaceFilterOptions(): void {
    const records = this.workspaceRecords;
    const prev = this.workspaceFilterId;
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
    if (sig !== this.lastWorkspaceFilterSignature) {
      this.lastWorkspaceFilterSignature = sig;
      const options = entries.map((entry) => {
        const opt = element("option", undefined, entry.label);
        opt.value = entry.value;
        return opt;
      });
      this.workspaceFilterSelect.replaceChildren(...options);
    }
    if (prev && entries.some((entry) => entry.value === prev)) {
      if (this.workspaceFilterSelect.value !== prev) this.workspaceFilterSelect.value = prev;
    } else {
      this.workspaceFilterId = "";
      if (this.workspaceFilterSelect.value !== "") this.workspaceFilterSelect.value = "";
    }
    this.workspaceFilterSelect.hidden = entries.length <= 1;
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
  destroy(): void { this.destroyed = true; this.suspended = true; this.requestSerial += 1; this.workspaceSerial += 1; window.removeEventListener("pageshow", this.onPageShow); document.removeEventListener("visibilitychange", this.onVisibility); window.removeEventListener("online", this.onOnline); window.removeEventListener("hashchange", this.handleFragmentTransition); if (this.periodic !== undefined) window.clearInterval(this.periodic); window.clearTimeout(this.refreshRetry); this.previewVisibilityControls.clear(); for (const dispose of this.cleanup.splice(0)) dispose(); for (const rows of [this.sessionNodes, this.recentNodes]) { for (const row of rows.values()) row.dispose(); rows.clear(); } this.clipboard.dispose(); this.favorites.dispose(); }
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
    if (this.host.kind !== "overlay" || reason === "initial" || reason === "manual") {
      void this.favorites.load(reason === "manual").then(() => {
        try { if (!this.destroyed) void this.favorites.migrateDevicePins(window.localStorage); } catch { /* device migration is optional */ }
      });
    }
    if (automatic && this.refreshFailures === 0 && this.lastUpdated && Date.now() - this.lastUpdated < 55_000) return;
    window.clearTimeout(this.refreshRetry); this.refreshRetry = undefined;
    const serial = ++this.requestSerial;
    this.refreshPending = true;
    for (const button of [this.refreshButton, this.workspaceRefresh]) { button.disabled = true; button.setAttribute("aria-busy", "true"); }
    if (!this.inventory) this.status.textContent = "Loading sessions…";
    try {
      let inventory: DashboardInventory;
      if (this.host.kind === "overlay") {
        inventory = await this.host.readInventory(reason === "manual" || reason === "mutation");
      } else {
        const response = await this.fetcher("/api/inventory", { cache: "no-store", credentials: "same-origin" });
        if (!response.ok) throw new Error(`Session refresh failed (${response.status}).`);
        inventory = parseInventory(await response.json());
      }
      if (serial !== this.requestSerial || this.destroyed) return;
      this.workspaceInventory = inventory; this.lastUpdated = Date.now(); this.refreshError = ""; this.refreshFailures = 0;
      preserveFocus(() => this.render(inventory));
      // The inventory just moved favorites with their sessions (a tmux restart):
      // read them now instead of at the next minute.
      if (inventory.favoritesRevision !== undefined && inventory.favoritesRevision > this.favorites.snapshot().revision) void this.favorites.load(true, inventory.favoritesRevision);
      const shouldLoadWorkspaces = reason === "manual" || reason === "mutation"
        || !this.workspacePanel.hidden
        || this.listMode === "agents"
        || (reason === "initial" && (this.host.kind === "page" || !this.workspacesLoaded));
      if (shouldLoadWorkspaces) void this.refreshWorkspaces();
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
      this.syncWorkspaceFilterOptions();
      if (this.inventory) preserveFocus(() => this.render(this.inventory!));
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
    reconcileChildren(this.content, [...view.map(realm => realm.el), this.agentGroupsCard]);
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
    this.view = view; this.inventory = inventory; this.workspaceInventory = inventory; this.renderLanding(); this.applyPresentation(); if (this.workspaceCreate) this.updateWorkspaceCardsAvailability();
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
    const totalRecent = this.recentProjection.length;
    const totalRecentPages = totalPageCount(totalRecent, RECENT_PAGE_SIZE);
    this.recentPage = clampPage(this.recentPage, totalRecent, RECENT_PAGE_SIZE);
    const selected = paginateItems(this.recentProjection, this.recentPage, RECENT_PAGE_SIZE);
    if (this.recentPager) {
      this.recentPager.el.hidden = totalRecentPages <= 1;
      this.recentPager.prev.disabled = this.recentPage <= 0;
      this.recentPager.next.disabled = this.recentPage >= totalRecentPages - 1;
      const start = totalRecent === 0 ? 0 : this.recentPage * RECENT_PAGE_SIZE + 1;
      const end = Math.min(totalRecent, (this.recentPage + 1) * RECENT_PAGE_SIZE);
      assignText(this.recentPager.status, `${this.recentPage + 1} / ${totalRecentPages}`);
      this.recentPager.status.title = `Showing ${start}–${end} of ${totalRecent} recent sessions`;
    }
    const recentEls = selected.map(item => {
      const row = this.renderSession(item.session, this.recentNodes, "recent:");
      row.dataset.landingKind = "recent";
      if (item.recreated) row.dataset.recreated = "true";
      else delete row.dataset.recreated;
      return row;
    });
    const memory = landingMemoryState(this.lastSession, this.lastSession ? recentSessionResolution(inventory, this.lastSession.draftScope, this.lastSession.name) : undefined);
    const notes: HTMLElement[] = [];
    if (memory.kind === "ended") notes.push(element("p", "landing-note", landingEndedMessage(memory.record)));
    if (memory.kind === "ambiguous") { notes.push(element("p", "landing-note", landingAmbiguousMessage(memory.record))); this.applyAmbiguousFilter(memory.record.name); }
    if (memory.kind === "blocked") notes.push(element("p", "landing-note", landingBlockedMessage(memory.record, memory.blocked)));
    const defaultEls: HTMLElement[] = []; const defaultNotes: HTMLElement[] = [];
    if (this.recentProjection.length === 0) {
      const fallback = defaultSessionState(inventory, this.defaultPreference);
      if (fallback.kind === "open") {
        const row = this.renderSession(fallback.session, this.recentNodes, "recent:");
        row.dataset.landingKind = "default"; defaultEls.push(row);
      } else if (fallback.kind !== "none") defaultNotes.push(element("p", "landing-note", defaultUnavailableMessage(fallback)));
    }
    // An adoption owns its row until the response arrives. Other Recent rows
    // still reconcile, but a refresh cannot replace this disabled action.
    for (const row of this.recentNodes.values()) {
      if (row.el.dataset.openPending !== "true" || recentEls.includes(row.el) || defaultEls.includes(row.el)) continue;
      (row.el.dataset.landingKind === "default" ? defaultEls : recentEls).push(row.el);
    }
    const retained = new Set([...recentEls, ...defaultEls]);
    for (const [scope, row] of this.recentNodes) if (!retained.has(row.el)) { row.dispose(); this.recentNodes.delete(scope); this.expandedSessions.delete("recent:" + scope); }
    const hadFocus = this.landing.contains(document.activeElement);
    reconcileChildren(this.recentRows, recentEls); reconcileChildren(this.defaultRows, defaultEls);
    reconcileChildren(this.recentNotes, notes); reconcileChildren(this.defaultNotes, defaultNotes);
    this.recentSection.hidden = recentEls.length === 0 && notes.length === 0;
    this.defaultSection.hidden = defaultEls.length === 0 && defaultNotes.length === 0;
    this.landingHasContent = !this.recentSection.hidden || !this.defaultSection.hidden;
    this.landing.hidden = this.sessionsPanel.hidden || !this.landingHasContent || this.listMode === "agents";
    const primary = (!this.recentSection.hidden ? recentEls[0] : undefined)?.querySelector<HTMLElement>(".session-open-action") ?? defaultEls[0]?.querySelector<HTMLElement>(".session-open-action");
    // A PWA/resume launch focuses once; it never activates or stages an action.
    if (!this.landing.hidden && this.landingFocusPending && primary) { this.landingFocusPending = false; primary.focus(); }
    else if (!this.landing.hidden && hadFocus && primary && !this.landing.contains(document.activeElement)) primary.focus();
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

  private ensureAgentGroupView(group: AgentWorkspaceGroup<{ session: DashboardSession; tone: ReturnType<typeof presentAgentState>["tone"]; el: HTMLElement }>): AgentGroupView {
    let view = this.agentGroupNodes.get(group.key);
    if (!view) {
      const section = element("section", "agent-group");
      section.dataset.groupKey = group.key;
      const head = element("div", "agent-group__head");
      const toggle = element("button", "server-collapse agent-group__collapse");
      toggle.type = "button";
      const collapseKey = `agents:${group.key}`;
      toggle.addEventListener("click", () => {
        if (this.collapsedGroups.has(collapseKey)) this.collapsedGroups.delete(collapseKey);
        else this.collapsedGroups.add(collapseKey);
        writeCollapsedGroups(window.localStorage, this.collapsedGroups);
        this.applyPresentation();
      });
      const iconHost = element("span", "agent-group__icon");
      const titleEl = element("h3", "agent-group__name");
      const currentPill = element("span", "dashboard-pill dashboard-pill--accent", "Current");
      currentPill.hidden = true;
      const headEnd = element("div", "agent-group__head-end");
      const countPill = element("span", "dashboard-pill agent-group__count");
      const openLink = element("a", "agent-group__open");
      openLink.append(arrowRightIcon("dashboard-control-icon"));
      openLink.hidden = true;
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
      const grid = element("div", "session-grid");
      const pager = this.createPager(`agents in ${group.label}`, (delta) => {
        const current = this.agentGroupPages.get(group.key) ?? 0;
        this.agentGroupPages.set(group.key, Math.max(0, current + delta));
        this.applyPresentation();
      });
      body.append(grid, pager.el);
      section.append(head, body);
      view = { el: section, toggle, iconHost, titleEl, currentPill, countPill, openLink, body, grid, pager, key: group.key };
      this.agentGroupNodes.set(group.key, view);
    }
    return view;
  }

  private syncAgentLineExtras(card: HTMLElement, extras: readonly string[]): void {
    const line = card.querySelector<HTMLElement>(".session-agent-line");
    if (!line) return;
    let extraEl = line.querySelector<HTMLElement>(".session-agent-line__extra");
    if (extras.length === 0) {
      extraEl?.remove();
      return;
    }
    const text = `+${extras.length}`;
    const title = `Also in: ${extras.join(", ")}`;
    if (!extraEl) {
      extraEl = element("span", "session-agent-line__part session-agent-line__extra", text);
      line.append(extraEl);
    } else if (extraEl.textContent !== text) {
      assignText(extraEl, text);
    }
    if (extraEl.title !== title) extraEl.title = title;
  }

  // Filtering, pagination, and collapsing are presentation only: they toggle
  // visibility on the rendered inventory and never change what was fetched or
  // parsed. Applying them to existing nodes preserves in-progress edits.
  private applyPresentation(): void {
    this.syncWorkspaceFilterOptions();
    const prefs = this.agentPrefs;
    const agentsEnabled = prefs.enabled;
    if (!agentsEnabled && this.listMode === "agents") this.listMode = "all";
    this.sessionsPanel.dataset.viewMode = this.listMode;
    this.landing.hidden = this.sessionsPanel.hidden || !this.landingHasContent || this.listMode === "agents";
    const includeSubagents = this.showSubagentsFilter ?? prefs.showSubagents;
    const subset = this.listMode === "pinned" || this.listMode === "recent" || this.listMode === "agents" || this.workspaceFilterId !== "";
    const queryActive = normalizeSessionFilter(this.filterQuery) !== "";

    let totalAgents = 0;
    let totalSubagents = 0;
    for (const realm of this.view) {
      for (const server of realm.servers) {
        for (const item of server.sessions) {
          if (isAgentOccupantEnabled(item.session.agent, prefs)) {
            totalAgents += 1;
            if (isSubagentRole(item.session.agent.role)) totalSubagents += 1;
          }
        }
      }
    }

    if (!this.workspacesLoaded && !this.workspacesLoading && this.inventory && ((agentsEnabled && totalAgents > 0) || this.listMode === "agents")) {
      void this.refreshWorkspaces();
    }

    this.subagentsToggle.hidden = this.listMode !== "agents" || totalSubagents === 0;
    if (!this.subagentsToggle.hidden) {
      this.subagentsToggle.setAttribute("aria-pressed", String(includeSubagents));
      this.subagentsToggle.replaceChildren(
        element("span", undefined, "Sub-agents"),
        element("span", "dashboard-pill", String(totalSubagents)),
      );
      this.subagentsToggle.title = includeSubagents ? "Hide sub-agent and worker sessions" : "Show sub-agent and worker sessions";
    }
    this.secondaryFilters.hidden = (this.workspaceFilterSelect.hidden && this.subagentsToggle.hidden)
      || (this.listMode !== "agents" && this.workspaceFilterId === "");

    let matched = 0;
    let soleMatchedScope: string | undefined;

    if (this.listMode === "agents") {
      const nowMs = Date.now();
      const matchedItems: Array<{ session: DashboardSession; tone: ReturnType<typeof presentAgentState>["tone"]; el: HTMLElement }> = [];
      for (const realm of this.view) {
        let realmHasPinned = false;
        for (const server of realm.servers) {
          const pinnedHere = this.safeReconcileCards(server.grid, []);
          for (const card of Array.from(server.grid.children)) {
            if (card instanceof HTMLElement && card.classList.contains("session-card")) {
              card.hidden = !this.isCardPinnedInPlace(card);
            }
          }
          const serverHasPinned = pinnedHere.length > 0;
          server.el.hidden = !serverHasPinned;
          if (serverHasPinned) realmHasPinned = true;
          for (const item of server.sessions) {
            const scope = item.el.dataset.sessionScope ?? "";
            const wsNames = this.workspaceNamesForSession(item.session);
            const queryMatch = !queryActive || sessionMatchesAgentSearch(item.session, this.filterQuery, wsNames);
            const workspaceMatch = this.sessionInWorkspace(item.session, this.workspaceFilterId);
            const modeMatch = isAgentVisibleInAgentsView(item.session.agent, prefs, includeSubagents);
            if (queryMatch && workspaceMatch && modeMatch && item.session.agent) {
              const tone = presentAgentState(item.session.agent, nowMs, item.session.outputActivity).tone;
              matchedItems.push({ session: item.session, tone, el: item.el });
              matched += 1;
              soleMatchedScope = matched === 1 ? scope : undefined;
            }
          }
        }
        realm.el.hidden = !realmHasPinned;
      }

      const activeId = this.host.kind === "overlay" ? this.host.activeWorkspaceId() : undefined;
      const activeName = this.host.kind === "overlay" ? (this.host.activeWorkspaceName() ?? "Current workspace") : undefined;
      const liveScopes = this.host.kind === "overlay" ? this.host.activeSessionScopes() : undefined;
      const currentWs: AgentGroupCurrentWorkspace | undefined = this.host.kind === "overlay" && liveScopes && liveScopes.size > 0
        ? Object.freeze({
            id: activeId ?? "scratch",
            name: activeName ?? "Current workspace",
            scratch: !activeId,
            liveScopes,
          })
        : undefined;
      let savedSpecs = savedWorkspaceGroupSpecs(this.workspaceRecords, activeId);
      if (this.workspaceFilterId && this.workspaceFilterId !== UNASSIGNED_AGENT_GROUP_KEY && this.workspaceFilterId !== activeId) {
        const prioritized = savedSpecs.find((s) => s.id === this.workspaceFilterId);
        if (prioritized) savedSpecs = [prioritized, ...savedSpecs.filter((s) => s.id !== this.workspaceFilterId)];
      }
      const groups = groupAgentsByWorkspace(matchedItems, {
        current: currentWs,
        saved: savedSpecs,
        savedIdsForSession: buildSavedWorkspaceIdsIndex(this.workspaceRecords),
      });

      const nextExtras = new Map<string, readonly string[]>();
      const groupEls: HTMLElement[] = [];
      const activeGroupKeys = new Set<string>();
      for (const group of groups) {
        activeGroupKeys.add(group.key);
        const gv = this.ensureAgentGroupView(group);
        gv.el.dataset.groupKind = group.kind;
        const folderVariant = group.kind === "current" ? (group.scratch ? "scratch" : "open") : "closed";
        if (gv.iconHost.dataset.variant !== folderVariant) {
          gv.iconHost.dataset.variant = folderVariant;
          gv.iconHost.replaceChildren(workspaceFolderIcon(folderVariant, "agent-group__folder-icon"));
        }
        if (gv.titleEl.textContent !== group.label) assignText(gv.titleEl, group.label);
        gv.titleEl.title = group.label;
        gv.currentPill.hidden = group.kind !== "current";
        assignText(gv.countPill, String(group.items.length));
        const showOpenLink = this.host.kind === "page" && group.kind === "saved" && group.workspaceId !== undefined;
        gv.openLink.hidden = !showOpenLink;
        if (showOpenLink && group.workspaceId) {
          gv.openLink.href = workspaceURL(window.location.href, group.label);
          gv.openLink.dataset.workspaceId = group.workspaceId;
          gv.openLink.setAttribute("aria-label", `Open workspace ${group.label}`);
          gv.openLink.title = `Open workspace ${group.label}`;
        }

        const totalPages = totalPageCount(group.items.length, SESSION_PAGE_SIZE);
        const page = clampPage(this.agentGroupPages.get(group.key) ?? 0, group.items.length, SESSION_PAGE_SIZE);
        if (page === 0) this.agentGroupPages.delete(group.key);
        else this.agentGroupPages.set(group.key, page);
        const start = page * SESSION_PAGE_SIZE;
        const end = start + SESSION_PAGE_SIZE;
        const visibleSet = new Set(group.items.slice(start, end).map((item) => item.el));
        for (const item of group.items) {
          const extras = group.extraWorkspaces.get(item.session.draftScope) ?? [];
          nextExtras.set(item.session.draftScope, extras);
          this.syncAgentLineExtras(item.el, extras);
          const keepPinnedOpen = this.isCardPinnedInPlace(item.el);
          item.el.hidden = !visibleSet.has(item.el) && !keepPinnedOpen;
        }
        this.safeReconcileCards(gv.grid, group.items.map((item) => item.el));

        gv.pager.el.hidden = totalPages <= 1;
        gv.pager.prev.disabled = page <= 0;
        gv.pager.next.disabled = page >= totalPages - 1;
        if (totalPages > 1) {
          const shownEnd = Math.min(group.items.length, end);
          assignText(gv.pager.status, `${start + 1}–${shownEnd} of ${group.items.length} · Page ${page + 1} / ${totalPages}`);
        }
        const collapseKey = `agents:${group.key}`;
        const collapsed = effectiveCollapse(this.collapsedGroups.has(collapseKey), queryActive);
        gv.body.hidden = collapsed;
        gv.toggle.setAttribute("aria-expanded", String(!collapsed));
        gv.toggle.setAttribute("aria-label", `Toggle agents in ${group.label}`);
        assignText(gv.toggle, collapsed ? "▸" : "▾");
        gv.el.hidden = false;
        groupEls.push(gv.el);
      }
      this.agentExtraWorkspaces = nextExtras;

      for (const [key, gv] of this.agentGroupNodes) {
        if (activeGroupKeys.has(key)) continue;
        const pinnedHere = this.safeReconcileCards(gv.grid, []);
        if (pinnedHere.length > 0) {
          for (const card of Array.from(gv.grid.children)) {
            if (card instanceof HTMLElement && card.classList.contains("session-card")) card.hidden = !this.isCardPinnedInPlace(card);
          }
          gv.el.hidden = false;
          groupEls.push(gv.el);
        } else {
          this.agentGroupNodes.delete(key);
        }
      }
      reconcileChildren(this.agentGroupsCard, groupEls);
      this.agentGroupsCard.hidden = groupEls.length === 0;
    } else {
      this.agentExtraWorkspaces = new Map();
      this.view.forEach((realm) => {
        realm.servers.forEach((server) => {
          const desiredEls = server.sessions.map((item) => item.el);
          this.safeReconcileCards(server.grid, desiredEls.length ? desiredEls : [element("p", "empty", "No live sessions")]);
          const matchingIndices: number[] = [];
          server.sessions.forEach((item, xi) => {
            const scope = item.el.dataset.sessionScope ?? "";
            const wsNames = this.workspaceNamesForSession(item.session);
            const queryMatch = !queryActive || sessionMatchesAgentSearch(item.session, this.filterQuery, wsNames);
            const workspaceMatch = this.sessionInWorkspace(item.session, this.workspaceFilterId);
            const modeMatch = this.listMode === "pinned"
              ? this.isFavorite(scope)
              : this.listMode === "recent"
                ? this.recentAt(scope) > 0
                : true;
            if (queryMatch && workspaceMatch && modeMatch) {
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

      const retainedGroups: HTMLElement[] = [];
      for (const [key, gv] of this.agentGroupNodes) {
        const pinnedHere = this.safeReconcileCards(gv.grid, []);
        if (pinnedHere.length > 0) {
          for (const card of Array.from(gv.grid.children)) {
            if (card instanceof HTMLElement && card.classList.contains("session-card")) card.hidden = !this.isCardPinnedInPlace(card);
          }
          gv.el.hidden = false;
          retainedGroups.push(gv.el);
        } else {
          this.agentGroupNodes.delete(key);
        }
      }
      reconcileChildren(this.agentGroupsCard, retainedGroups);
      this.agentGroupsCard.hidden = retainedGroups.length === 0;
    }

    this.lastMatchedCount = matched;
    this.lastSoleMatchedScope = matched === 1 ? soleMatchedScope : undefined;
    const total = this.inventory?.realms.reduce((sum, realm) => sum + realm.servers.reduce((n, server) => n + server.sessions.length, 0), 0) ?? 0;
    const label = this.listMode === "agents"
      ? `${matched} agent${matched === 1 ? "" : "s"}`
      : (queryActive || subset ? `${matched} of ${total} sessions` : `${total} live session${total === 1 ? "" : "s"}`);
    if (this.resultStatus.textContent !== label) this.resultStatus.textContent = label;
    this.emptyResults.hidden = (!queryActive && !subset) || matched > 0;
    const emptyText = this.emptyResults.querySelector("p");
    if (emptyText) {
      emptyText.textContent = queryActive
        ? "No sessions match this filter."
        : this.listMode === "agents"
          ? (totalAgents === 0 ? "No active coding agents reported yet. Enable hooks or open an agent in tmux to populate this view." : "No matching agents in this workspace or scope filter.")
          : this.listMode === "pinned"
            ? "No favorites are live. Use the star beside Open to save a session across your devices."
            : this.workspaceFilterId !== ""
              ? (this.workspaceFilterId === UNASSIGNED_AGENT_GROUP_KEY ? "No live standalone sessions outside workspaces." : "No live sessions belong to this workspace.")
              : "No recent sessions are live on this device yet.";
    }
    for (const button of Array.from(this.segmentedModes.children)) {
      const mode = (button as HTMLElement).dataset.mode;
      if (!mode) continue;
      if (mode === "agents") {
        (button as HTMLElement).hidden = !agentsEnabled || (totalAgents === 0 && this.listMode !== "agents");
        button.setAttribute("aria-label", totalAgents > 0 ? `Agents (${totalAgents})` : "Agents");
      }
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
    if (this.listMode !== "agents") {
      this.safeReconcileCards(grid, sessions.length ? sessions.map(item => item.el) : [element("p", "empty", "No live sessions")]);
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
    const agentLine = element("div", "session-agent-line");
    agentLine.hidden = true;
    const agentBadges = element("div", "session-agent-badges");
    agentBadges.hidden = true;
    const metadata = element("span", "session-metadata"); metadata.title = SESSION_METADATA_HELP;
    title.append(names, agentBadges);
    const unifiedStatus = element("span", "session-unified-status");
    unifiedStatus.setAttribute("role", "status");
    const open = element("div", "session-actions session-open");
    row.append(title, agentLine, metadata, unifiedStatus);
    const detail = element("div", "session-detail");
    detail.hidden = !expanded;
    const facts = element("dl", "session-facts");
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
    const rowRefActions: HTMLButtonElement[] = [];
    if (this.host.kind === "overlay" && this.host.onInsertReference) {
      rowRefActions.push(makeRefButton(
        "insert",
        "Insert ref",
        "insert",
        "Stage a structured reference to this session in the active Control terminal's Composer",
        (btn) => {
          if (this.host.kind !== "overlay" || !this.host.onInsertReference) return;
          const ok = this.host.onInsertReference(formatAgentHandoffBlock(session, this.workspaceNamesForSession(session)), session);
          flashRefFeedback(ok ? "Inserted" : "Select an active Control pane", ok, btn);
        },
        "session-ref-btn--primary session-agent-row-action",
      ));
    }
    rowRefActions.push(makeRefButton(
      "copy",
      "Copy ref",
      "copy-ref",
      "Copy structured handoff reference for pasting into any agent",
      (btn) => {
        void copyTextDeviceLocal(formatAgentHandoffBlock(session, this.workspaceNamesForSession(session))).then((ok) => {
          flashRefFeedback(ok ? "Copied" : "Copy failed", ok, btn);
        });
      },
      "session-agent-row-action",
    ));
    const secondaryActions = element("div", "session-secondary-actions"); secondaryActions.append(...rowRefActions, preview.rowButton, pin, disclosure);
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
          if (this.host.kind !== "overlay" || !this.host.onInsertReference) return;
          const ok = this.host.onInsertReference(formatAgentHandoffBlock(session, this.workspaceNamesForSession(session)), session);
          flashRefFeedback(ok ? "Inserted" : "Select an active Control pane", ok, btn);
        },
        "session-ref-btn--primary",
      ));
    }
    detailRefButtons.push(
      makeRefButton(
        "copy",
        "Copy ref",
        "copy-ref",
        "Copy structured handoff reference for pasting into any agent",
        (btn) => {
          void copyTextDeviceLocal(formatAgentHandoffBlock(session, this.workspaceNamesForSession(session))).then((ok) => {
            flashRefFeedback(ok ? "Copied" : "Copy failed", ok, btn);
          });
        },
      ),
      makeRefButton(
        "copy",
        "Copy JSON",
        "copy-json",
        "Copy on-demand machine-readable JSON descriptor",
        (btn) => {
          void copyTextDeviceLocal(buildAgentDescriptorJSON(session, this.workspaceNamesForSession(session))).then((ok) => {
            flashRefFeedback(ok ? "Copied" : "Copy failed", ok, btn);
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
    info.setAttribute("aria-labelledby", infoHeading.id); info.append(infoHeading, detailRefBar, facts, agentEditor, history);
    detail.id = `session-detail-${domId}`; disclosure.setAttribute("aria-controls", detail.id);
    detail.append(info, preview.el);
    let aliasVersion = ""; let actionVersion = ""; let agentMetaVersion = ""; let agentBadgeVersion = ""; let agentLineVersion = "";
    let baseUnifiedStatus = ""; let renderedFavError = "";
    const update = (next: DashboardSession): void => {
      if (article.dataset.openPending === "true") return;
      session = next;
      const nowMs = Date.now();
      const wsNames = this.workspaceNamesForSession(session);
      const visibleAgent = isAgentOccupantEnabled(session.agent, this.agentPrefs) ? session.agent : undefined;
      name.textContent = session.aliases[0]?.displayAlias ?? session.name; name.title = visibleAgent ? formatAgentTooltip(session, wsNames, nowMs) : name.textContent;
      editAlias.setAttribute("aria-label", `Edit alias for ${session.name}`);
      disclosure.setAttribute("aria-label", `Session information for ${session.name}`);
      aliasHeading.textContent = `Alias for ${session.name}`;
      alias.className = "session-tmux-name";
      alias.textContent = session.aliases.length ? session.name : ""; alias.title = alias.textContent; alias.hidden = !alias.textContent;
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

      const extras = this.agentExtraWorkspaces.get(session.draftScope) ?? [];
      const compactAge = visibleAgent ? compactRelativeAge(visibleAgent.reportedAt, nowMs) : "";
      const dir = visibleAgent ? (visibleAgent.launchCwd || session.panePath) : undefined;
      const dirTail = compactDirectoryTail(dir, 2);
      const nextAgentLineKey = JSON.stringify([
        visibleAgent?.state ?? "",
        visibleAgent?.presence ?? "",
        visibleAgent?.role ?? "",
        visibleAgent?.title ?? "",
        visibleAgent?.id ?? "",
        stateInfo?.label ?? "",
        stateInfo?.tone ?? "",
        compactAge,
        Boolean(session.protected),
        Boolean(session.humanPaused),
        dir ?? "",
        session.panePath ?? "",
        extras,
      ]);
      if (nextAgentLineKey !== agentLineVersion) {
        agentLineVersion = nextAgentLineKey;
        if (visibleAgent && stateInfo) {
          const parts: HTMLElement[] = [];
          const statePart = element("span", "session-agent-line__part session-agent-line__state", stateInfo.label);
          statePart.dataset.agentTone = stateInfo.tone;
          parts.push(statePart);
          if (compactAge) parts.push(element("span", "session-agent-line__part", compactAge));
          if (isSubagentRole(visibleAgent.role)) {
            parts.push(element("span", "session-agent-line__part session-agent-line__role", agentRoleLabel(visibleAgent.role)));
          }
          if (session.protected) parts.push(element("span", "session-agent-line__part", "Protected"));
          if (session.humanPaused) parts.push(element("span", "session-agent-line__part", "Paused"));
          if (visibleAgent.title) {
            const titlePart = element("span", "session-agent-line__part session-agent-line__title", visibleAgent.title);
            titlePart.title = visibleAgent.title;
            parts.push(titlePart);
          }
          if (dirTail && dir) {
            const dirPart = element("span", "session-agent-line__part", dirTail);
            dirPart.title = visibleAgent.launchCwd && session.panePath && session.panePath !== visibleAgent.launchCwd
              ? `Launch: ${visibleAgent.launchCwd}\nCurrent pane: ${session.panePath}`
              : dir;
            parts.push(dirPart);
          }
          if (visibleAgent.id) {
            const idPart = element("span", "session-agent-line__part");
            const codeEl = element("code", "session-agent-line__code", shortAgentID(visibleAgent.id, 10));
            idPart.title = `ID: ${visibleAgent.id}`;
            idPart.append(codeEl);
            parts.push(idPart);
          }
          if (extras.length > 0) {
            const extraPart = element("span", "session-agent-line__part session-agent-line__extra", `+${extras.length}`);
            extraPart.title = `Also in: ${extras.join(", ")}`;
            parts.push(extraPart);
          }
          const spaced: (Node | string)[] = [];
          parts.forEach((part, idx) => {
            if (idx > 0) spaced.push(" ");
            spaced.push(part);
          });
          agentLine.replaceChildren(...spaced);
          agentLine.hidden = false;
        } else {
          agentLine.replaceChildren();
          agentLine.hidden = true;
        }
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
        ["Session id", session.sessionId],
        ["Identity", `${session.realm} · UID ${session.uid} · ${session.server}`],
        ...(visibleAgent ? [
          ["Agent", `${agentProviderDescriptor(visibleAgent.kind).label}${visibleAgent.role ? ` (${agentRoleLabel(visibleAgent.role)})` : ""} · ${presentAgentState(visibleAgent).label}`] as [string, string],
          ...(visibleAgent.id ? [["Conversation id", visibleAgent.id] as [string, string]] : []),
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
    if (expanded) queueMicrotask(preview.load);
    disclosure.addEventListener("click", () => {
      const next = !this.expandedSessions.has(sessionKey);
      if (next) this.expandedSessions.add(sessionKey); else this.expandedSessions.delete(sessionKey);
      detail.hidden = !next;
      disclosure.setAttribute("aria-expanded", String(next));
      if (next) preview.load();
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
          const focusBtn = element("button", "action session-open-action action-overlay-focus", "Focus pane");
          focusBtn.type = "button";
          focusBtn.dataset.overlayAction = "focus";
          focusBtn.title = `Focus ${session.name} in this workspace`;
          focusBtn.setAttribute("aria-label", `Focus ${session.name} in this workspace`);
          focusBtn.addEventListener("click", () => {
            if (host.onFocusActiveSession(currentSession())) host.onClose();
          });
          open.append(focusBtn);
          if (unified.state === "open" && unified.detail === "rotation_deferred_alt_screen") {
            const reason = "Journal rotation is deferred while a full-screen app is active.";
            assignText(status, reason);
            status.title = reason;
            status.setAttribute("aria-label", reason);
          }
          return;
        }
        if (host.canAddSessionPane(session)) {
          const addBtn = element("button", "action session-overlay-add", "+ Add pane");
          addBtn.type = "button";
          addBtn.dataset.overlayAction = "add";
          addBtn.title = `Add ${session.name} as a pane in this workspace`;
          addBtn.setAttribute("aria-label", `Add ${session.name} as a pane in this workspace`);
          addBtn.addEventListener("click", () => {
            if (host.onAddSessionPane(currentSession())) host.onClose();
          });
          open.append(addBtn);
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
