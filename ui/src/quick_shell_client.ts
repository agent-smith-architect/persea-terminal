import { parseAgentOccupant, type SessionAgentOccupant } from "./agent_catalog";
import { boundedFetch } from "./bounded_fetch";
import { csrfTokenOrRefresh } from "./csrf_refresh";
import type { DashboardInventory, DashboardSession, UnifiedSessionProjection } from "./dashboard";

export type EphemeralAuthority = Readonly<{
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
}>;

export type EphemeralShellSummary = Readonly<{
  realm: string;
  server: string;
  name: string;
  sessionId: string;
  authority: EphemeralAuthority;
  draftScope: string;
  width?: number;
  height?: number;
  workspaceScope?: string;
  panePath?: string;
  panePathLossy?: true;
  paneCommand?: string;
  busy: boolean;
  createdAt?: number;
  canStageImages?: true;
  sourceApplied?: true;
  agent?: SessionAgentOccupant;
  unified?: UnifiedSessionProjection;
}>;

export type EphemeralShellRecord = EphemeralShellSummary & Readonly<{
  handle: string;
  expiresAt: number;
}>;

export type EphemeralServerStatus = Readonly<{
  label: string;
  status: string;
  maxSessions?: number;
  detachedTtlSeconds?: number;
}>;

export type EphemeralRealmStatus = Readonly<{
  name: string;
  displayName?: string;
  status: string;
  servers: readonly EphemeralServerStatus[];
}>;

export type EphemeralDiscoveryResult = Readonly<{
  shells: readonly EphemeralShellSummary[];
  realms: readonly EphemeralRealmStatus[];
  imageUpload: boolean;
}>;

export type EphemeralListResult = Readonly<{
  shells: readonly EphemeralShellRecord[];
  realms: readonly EphemeralRealmStatus[];
  imageUpload: boolean;
}>;

export type EphemeralTarget = Readonly<{
  realm: string;
  displayName: string;
  server: string;
  maxSessions?: number;
}>;

export type EphemeralCreateOutcome =
  | Readonly<{ kind: "created"; shell: EphemeralShellRecord }>
  | Readonly<{ kind: "error"; code: string; status: number }>;

export type EphemeralScrapOutcome =
  | Readonly<{ kind: "scrapped"; alreadyGone: boolean }>
  | Readonly<{ kind: "command_running"; command: string }>
  | Readonly<{ kind: "error"; code: string; status: number }>;

export type EphemeralPromoteOutcome =
  | Readonly<{ kind: "promoted"; realm: string; server: string; name: string; sessionId: string; authority: EphemeralAuthority; draftScope: string }>
  | Readonly<{ kind: "error"; code: string; status: number }>;

export type EphemeralSetScopeOutcome =
  | Readonly<{ kind: "updated"; realm: string; server: string; sessionId: string; workspaceScope: string }>
  | Readonly<{ kind: "error"; code: string; status: number }>;

export type EphemeralErrorAction = "create" | "scrap" | "promote" | "scope";

type FetchLike = typeof boundedFetch;

function asObject(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function asSafeInt(value: unknown, min = 0): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min ? value : undefined;
}

function parseUnifiedProjection(raw: unknown): UnifiedSessionProjection | undefined {
  const obj = asObject(raw);
  if (!obj) return undefined;
  const state = asNonEmptyString(obj.state);
  if (!state) return undefined;
  if (state === "open") {
    const origin = obj.origin === "birth" || obj.origin === "reconstructed" ? obj.origin : "birth";
    const detail = obj.detail === "rotation_deferred_alt_screen" ? obj.detail : undefined;
    return Object.freeze({ state: "open" as const, origin, ...(detail ? { detail } : {}) });
  }
  switch (state) {
    case "adoptable":
    case "blocked_alt_screen":
    case "blocked_multi_pane":
    case "blocked_multi_window":
    case "blocked_foreign_server":
    case "slots_exhausted":
    case "unavailable":
      return Object.freeze({ state });
    default:
      return undefined;
  }
}

export function parseEphemeralAuthority(raw: unknown): EphemeralAuthority | undefined {
  const obj = asObject(raw);
  if (!obj) return undefined;
  const realm = asNonEmptyString(obj.realm);
  const server = asNonEmptyString(obj.server);
  const selectorKind = asNonEmptyString(obj.selector_kind);
  const selectorValue = asNonEmptyString(obj.selector_value);
  const bootId = asNonEmptyString(obj.boot_id);
  const sessionId = asNonEmptyString(obj.session_id);
  const uid = asSafeInt(obj.uid, 0);
  const serverPid = asSafeInt(obj.server_pid, 1);
  const serverStart = asSafeInt(obj.server_start, 1);
  const sessionCreated = asSafeInt(obj.session_created, 1);
  if (!realm || !server || !selectorKind || !selectorValue || !bootId || !sessionId
    || uid === undefined || serverPid === undefined || serverStart === undefined || sessionCreated === undefined) {
    return undefined;
  }
  return Object.freeze({
    realm,
    server,
    uid,
    selector_kind: selectorKind,
    selector_value: selectorValue,
    boot_id: bootId,
    server_pid: serverPid,
    server_start: serverStart,
    session_id: sessionId,
    session_created: sessionCreated,
  });
}

export function ephemeralDraftScope(auth: EphemeralAuthority): string {
  return JSON.stringify([
    auth.realm,
    auth.server,
    auth.selector_kind,
    auth.selector_value,
    auth.boot_id,
    auth.session_id,
    auth.uid,
    auth.server_pid,
    auth.server_start,
    auth.session_created,
  ]);
}

export function parseEphemeralShellSummary(raw: unknown): EphemeralShellSummary | undefined {
  const obj = asObject(raw);
  if (!obj) return undefined;
  const authority = parseEphemeralAuthority(obj.authority);
  const realm = asNonEmptyString(obj.realm);
  const server = asNonEmptyString(obj.server);
  const name = asNonEmptyString(obj.name);
  const sessionId = asNonEmptyString(obj.session_id);
  if (!authority || !realm || !server || !name || !sessionId) return undefined;
  if (authority.realm !== realm || authority.server !== server || authority.session_id !== sessionId) return undefined;
  const panePath = typeof obj.pane_path === "string" && obj.pane_path.length > 0 ? obj.pane_path : undefined;
  const paneCommand = typeof obj.pane_command === "string" && obj.pane_command.length > 0 ? obj.pane_command : undefined;
  const width = asSafeInt(obj.width, 1);
  const height = asSafeInt(obj.height, 1);
  const workspaceScope = typeof obj.workspace_scope === "string" && obj.workspace_scope.length > 0 ? obj.workspace_scope : undefined;
  const createdAt = asSafeInt(obj.created_at, 1);
  const agent = parseAgentOccupant(obj.agent);
  const unified = parseUnifiedProjection(obj.unified);
  return Object.freeze({
    realm,
    server,
    name,
    sessionId,
    authority,
    draftScope: ephemeralDraftScope(authority),
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(workspaceScope ? { workspaceScope } : {}),
    ...(panePath ? { panePath } : {}),
    ...(obj.pane_path_lossy === true ? { panePathLossy: true as const } : {}),
    ...(paneCommand ? { paneCommand } : {}),
    busy: obj.busy === true,
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(obj.can_stage_images === true ? { canStageImages: true as const } : {}),
    ...(obj.source_applied === true ? { sourceApplied: true as const } : {}),
    ...(agent ? { agent } : {}),
    ...(unified ? { unified } : {}),
  });
}

export function parseEphemeralShellRecord(raw: unknown): EphemeralShellRecord | undefined {
  const summary = parseEphemeralShellSummary(raw);
  if (!summary) return undefined;
  const obj = asObject(raw);
  if (!obj) return undefined;
  const handle = asNonEmptyString(obj.handle);
  if (!handle) return undefined;
  const expiresAt = asSafeInt(obj.expires_at, 1) ?? (Date.now() + 60_000);
  return Object.freeze({
    ...summary,
    handle,
    expiresAt,
  });
}

function parseRealmStatuses(raw: unknown): readonly EphemeralRealmStatus[] {
  if (!Array.isArray(raw)) return Object.freeze([]);
  const out: EphemeralRealmStatus[] = [];
  for (const item of raw) {
    const obj = asObject(item);
    if (!obj) continue;
    const name = asNonEmptyString(obj.name);
    const displayName = asNonEmptyString(obj.display_name);
    const status = asNonEmptyString(obj.status);
    if (!name || !status) continue;
    const servers: EphemeralServerStatus[] = [];
    if (Array.isArray(obj.servers)) {
      for (const srvItem of obj.servers) {
        const srvObj = asObject(srvItem);
        const label = asNonEmptyString(srvObj?.label);
        const srvStatus = asNonEmptyString(srvObj?.status);
        const maxSessions = asSafeInt(srvObj?.max_sessions, 1);
        const detachedTtlSeconds = asSafeInt(srvObj?.detached_ttl_seconds, 0);
        if (label && srvStatus) {
          servers.push(Object.freeze({
            label,
            status: srvStatus,
            ...(maxSessions !== undefined ? { maxSessions } : {}),
            ...(detachedTtlSeconds !== undefined ? { detachedTtlSeconds } : {}),
          }));
        }
      }
    }
    out.push(Object.freeze({
      name,
      ...(displayName ? { displayName } : {}),
      status,
      servers: Object.freeze(servers),
    }));
  }
  return Object.freeze(out);
}

async function readErrorPayload(response: Response): Promise<{ code: string; command: string }> {
  try {
    const parsed = asObject(await response.json());
    if (parsed) {
      const code = typeof parsed.code === "string" ? parsed.code.trim() : "";
      const command = typeof parsed.command === "string" ? parsed.command.trim() : "";
      if (code) return { code, command };
    }
  } catch { /* fall through */ }
  return { code: response.status === 503 ? "broker_unavailable" : "request_failed", command: "" };
}

export async function discoverEphemeralShells(
  fetcher: FetchLike = boundedFetch,
  signal?: AbortSignal,
): Promise<EphemeralDiscoveryResult> {
  const response = await fetcher("/api/ephemeral-shells", {
    method: "GET",
    cache: "no-store",
    credentials: "same-origin",
    headers: { "X-Persea-Ephemeral-Discover": "1" },
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw new Error(`ephemeral discovery failed (${response.status})`);
  const body = asObject(await response.json());
  if (!body || !Array.isArray(body.shells)) throw new Error("malformed ephemeral discovery response");
  const shells: EphemeralShellSummary[] = [];
  for (const item of body.shells) {
    const parsed = parseEphemeralShellSummary(item);
    if (parsed) shells.push(parsed);
  }
  return Object.freeze({
    shells: Object.freeze(shells),
    realms: parseRealmStatuses(body.realms),
    imageUpload: body.image_upload === true,
  });
}

export async function listEphemeralShells(
  fetcher: FetchLike = boundedFetch,
  signal?: AbortSignal,
): Promise<EphemeralListResult> {
  const response = await fetcher("/api/ephemeral-shells", {
    method: "GET",
    cache: "no-store",
    credentials: "same-origin",
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw new Error(`ephemeral list failed (${response.status})`);
  const body = asObject(await response.json());
  if (!body || !Array.isArray(body.shells)) throw new Error("malformed ephemeral list response");
  const shells: EphemeralShellRecord[] = [];
  for (const item of body.shells) {
    const parsed = parseEphemeralShellRecord(item);
    if (parsed) shells.push(parsed);
  }
  return Object.freeze({
    shells: Object.freeze(shells),
    realms: parseRealmStatuses(body.realms),
    imageUpload: body.image_upload === true,
  });
}

/**
 * Evaluates whether a discovery or list response proved healthy server state
 * for (targetRealm, targetServer). Any unreachable realm, missing realm entry,
 * or server error fails closed as "error" so a transient fault never falsely
 * proves `session_gone`. When the realm itself answered `status: "ok"` and
 * omitted targetServer, returns "disabled" (ephemeral shells are no longer
 * enabled for that server, so surviving sessions surfaced on the Dashboard).
 */
export function ephemeralServerStatus(
  listed: EphemeralDiscoveryResult | EphemeralListResult,
  targetRealm: string,
  targetServer: string,
): "ok" | "no_server" | "disabled" | "error" {
  const realm = listed.realms.find((r) => r.name === targetRealm);
  if (!realm || realm.status !== "ok") return "error";
  const server = realm.servers.find((s) => s.label === targetServer);
  if (!server) return "disabled";
  if (server.status === "ok") return "ok";
  if (server.status === "no_server") return "no_server";
  return "error";
}

export function extractEphemeralTargetsFromInventory(
  inventory: DashboardInventory,
): readonly EphemeralTarget[] {
  const targets: EphemeralTarget[] = [];
  for (const realm of inventory.realms) {
    if (realm.error) continue;
    for (const server of realm.servers) {
      if ((server.status === "ok" || server.status === "no_server") && server.canCreateEphemeral) {
        targets.push(Object.freeze({
          realm: realm.name,
          displayName: realm.displayName,
          server: server.label,
        }));
      }
    }
  }
  return Object.freeze(targets);
}

export function extractEphemeralTargetsFromList(
  listed: EphemeralDiscoveryResult | EphemeralListResult,
): readonly EphemeralTarget[] {
  const targets: EphemeralTarget[] = [];
  for (const realm of listed.realms) {
    if (realm.status !== "ok") continue;
    for (const server of realm.servers) {
      if (server.status === "ok" || server.status === "no_server") {
        targets.push(Object.freeze({
          realm: realm.name,
          displayName: realm.displayName ?? realm.name,
          server: server.label,
          ...(server.maxSessions !== undefined ? { maxSessions: server.maxSessions } : {}),
        }));
      }
    }
  }
  return Object.freeze(targets);
}

export async function createEphemeralShell(
  opts: Readonly<{
    realm: string;
    server: string;
    sourceBinding?: string;
    sourceAliasHandle?: string;
    sourceAgent?: string;
    columns?: number;
    rows?: number;
    workspaceScope?: string;
  }>,
  fetcher: FetchLike = boundedFetch,
  signal?: AbortSignal,
): Promise<EphemeralCreateOutcome> {
  const csrf = await csrfTokenOrRefresh(signal);
  const payload: Record<string, string | number> = {
    realm: opts.realm,
    server: opts.server,
  };
  if (opts.sourceBinding) payload.source_binding = opts.sourceBinding;
  else if (opts.sourceAliasHandle) payload.source_alias_handle = opts.sourceAliasHandle;
  else if (opts.sourceAgent) payload.source_agent = opts.sourceAgent;
  if (opts.columns !== undefined && opts.rows !== undefined) {
    payload.columns = opts.columns;
    payload.rows = opts.rows;
  }
  if (opts.workspaceScope) payload.workspace_scope = opts.workspaceScope;
  const response = await fetcher("/api/ephemeral-shells", {
    method: "POST",
    cache: "no-store",
    credentials: "same-origin",
    ...(signal ? { signal } : {}),
    headers: { "Content-Type": "application/json", "X-Persea-CSRF": csrf },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const err = await readErrorPayload(response);
    return Object.freeze({ kind: "error", code: err.code, status: response.status });
  }
  const parsed = parseEphemeralShellRecord(await response.json());
  if (!parsed) {
    return Object.freeze({ kind: "error", code: "create_failed", status: response.status });
  }
  return Object.freeze({ kind: "created", shell: parsed });
}

export async function adoptEphemeralShell(
  shell: EphemeralShellSummary,
  historyRows: number,
  fetcher: FetchLike = boundedFetch,
  signal?: AbortSignal,
): Promise<boolean> {
  const csrf = await csrfTokenOrRefresh(signal);
  const response = await fetcher("/api/session-adoptions", {
    method: "POST",
    cache: "no-store",
    credentials: "same-origin",
    ...(signal ? { signal } : {}),
    headers: { "Content-Type": "application/json", "X-Persea-CSRF": csrf },
    body: JSON.stringify({
      realm: shell.realm,
      server: shell.server,
      session_id: shell.sessionId,
      authority: shell.authority,
      history_rows: historyRows,
    }),
  });
  return response.ok;
}

export async function scrapEphemeralShell(
  opts: Readonly<{
    realm: string;
    server: string;
    authority: EphemeralAuthority;
    force?: boolean;
  }>,
  fetcher: FetchLike = boundedFetch,
  signal?: AbortSignal,
): Promise<EphemeralScrapOutcome> {
  const csrf = await csrfTokenOrRefresh(signal);
  const response = await fetcher("/api/ephemeral-shells", {
    method: "DELETE",
    cache: "no-store",
    credentials: "same-origin",
    ...(signal ? { signal } : {}),
    headers: { "Content-Type": "application/json", "X-Persea-CSRF": csrf },
    body: JSON.stringify({
      realm: opts.realm,
      server: opts.server,
      authority: opts.authority,
      force: opts.force === true,
    }),
  });
  if (response.status === 409) {
    const err = await readErrorPayload(response);
    if (err.code === "command_running") {
      return Object.freeze({ kind: "command_running", command: err.command || "command" });
    }
    return Object.freeze({ kind: "error", code: err.code, status: response.status });
  }
  if (!response.ok) {
    const err = await readErrorPayload(response);
    return Object.freeze({ kind: "error", code: err.code, status: response.status });
  }
  const body = asObject(await response.json());
  return Object.freeze({ kind: "scrapped", alreadyGone: body?.already_gone === true });
}

export async function promoteEphemeralShell(
  opts: Readonly<{
    realm: string;
    server: string;
    authority: EphemeralAuthority;
    name: string;
  }>,
  fetcher: FetchLike = boundedFetch,
  signal?: AbortSignal,
): Promise<EphemeralPromoteOutcome> {
  const csrf = await csrfTokenOrRefresh(signal);
  const response = await fetcher("/api/ephemeral-shells/promote", {
    method: "POST",
    cache: "no-store",
    credentials: "same-origin",
    ...(signal ? { signal } : {}),
    headers: { "Content-Type": "application/json", "X-Persea-CSRF": csrf },
    body: JSON.stringify({
      realm: opts.realm,
      server: opts.server,
      authority: opts.authority,
      name: opts.name,
    }),
  });
  if (!response.ok) {
    const err = await readErrorPayload(response);
    return Object.freeze({ kind: "error", code: err.code, status: response.status });
  }
  const body = asObject(await response.json());
  const name = asNonEmptyString(body?.name);
  const sessionId = asNonEmptyString(body?.session_id);
  const realm = asNonEmptyString(body?.realm) ?? opts.realm;
  const server = asNonEmptyString(body?.server) ?? opts.server;
  const authority = parseEphemeralAuthority(body?.authority) ?? opts.authority;
  if (!name || !sessionId) {
    return Object.freeze({ kind: "error", code: "promote_failed", status: response.status });
  }
  return Object.freeze({
    kind: "promoted",
    realm,
    server,
    name,
    sessionId,
    authority,
    draftScope: ephemeralDraftScope(authority),
  });
}

export async function setEphemeralShellScope(
  opts: Readonly<{
    realm: string;
    server: string;
    authority: EphemeralAuthority;
    workspaceScope: string;
  }>,
  fetcher: FetchLike = boundedFetch,
  signal?: AbortSignal,
): Promise<EphemeralSetScopeOutcome> {
  const csrf = await csrfTokenOrRefresh(signal);
  const response = await fetcher("/api/ephemeral-shells/scope", {
    method: "POST",
    cache: "no-store",
    credentials: "same-origin",
    ...(signal ? { signal } : {}),
    headers: { "Content-Type": "application/json", "X-Persea-CSRF": csrf },
    body: JSON.stringify({
      realm: opts.realm,
      server: opts.server,
      authority: opts.authority,
      workspace_scope: opts.workspaceScope,
    }),
  });
  if (!response.ok) {
    const err = await readErrorPayload(response);
    return Object.freeze({ kind: "error", code: err.code, status: response.status });
  }
  const body = asObject(await response.json());
  const workspaceScope = asNonEmptyString(body?.workspace_scope) ?? opts.workspaceScope;
  const sessionId = asNonEmptyString(body?.session_id) ?? opts.authority.session_id;
  return Object.freeze({
    kind: "updated",
    realm: asNonEmptyString(body?.realm) ?? opts.realm,
    server: asNonEmptyString(body?.server) ?? opts.server,
    sessionId,
    workspaceScope,
  });
}

/**
 * Wraps the active ephemeral shell list as a minimal DashboardInventory so
 * UnifiedPaneController's reconnect, adoption, and session-gone resolution work
 * natively without exposing ephemeral shells in regular /api/inventory.
 *
 * Truthfully propagates realm and server errors so UnifiedPaneController never
 * mistakes a transient broker/tmux fault for a healthy empty server (`session_gone`).
 */
export function syntheticInventoryForEphemeral(
  listed: EphemeralListResult,
  targetRealm: string,
  targetServer: string,
): DashboardInventory {
  const targetStatus = ephemeralServerStatus(listed, targetRealm, targetServer);
  const byRealm = new Map<string, { error?: string; servers: Map<string, { status: string; error?: string; sessions: DashboardSession[] }> }>();
  const ensureRealm = (realmName: string, realmError?: string) => {
    let entry = byRealm.get(realmName);
    if (!entry) {
      entry = { ...(realmError ? { error: realmError } : {}), servers: new Map() };
      byRealm.set(realmName, entry);
    } else if (realmError) {
      entry.error = realmError;
    }
    return entry;
  };
  const ensureServer = (realmName: string, serverLabel: string, status: string, realmError?: string) => {
    const realmEntry = ensureRealm(realmName, realmError);
    let srv = realmEntry.servers.get(serverLabel);
    if (!srv) {
      srv = { status, ...(status !== "ok" && status !== "no_server" ? { error: "unavailable" } : {}), sessions: [] };
      realmEntry.servers.set(serverLabel, srv);
    }
    return srv;
  };

  for (const r of listed.realms) {
    const realmErr = r.status !== "ok" ? "unavailable" : undefined;
    ensureRealm(r.name, realmErr);
    for (const s of r.servers) {
      ensureServer(r.name, s.label, r.status === "ok" ? s.status : "error", realmErr);
    }
  }
  const targetRealmErr = targetStatus === "error" ? "unavailable" : undefined;
  ensureServer(targetRealm, targetServer, targetStatus === "disabled" ? "ok" : targetStatus, targetRealmErr);

  for (const shell of listed.shells) {
    const status = ephemeralServerStatus(listed, shell.realm, shell.server);
    const srv = ensureServer(shell.realm, shell.server, status === "error" || status === "disabled" ? "ok" : status);
    const unified: UnifiedSessionProjection = shell.unified ?? Object.freeze({ state: "open", origin: "birth" });
    srv.sessions.push({
      handles: { alias: shell.handle, observe: shell.handle, control: shell.handle },
      realm: shell.realm,
      uid: shell.authority.uid,
      server: shell.server,
      serverStatus: srv.status,
      sessionId: shell.sessionId,
      name: shell.name,
      width: shell.width ?? 120,
      height: shell.height ?? 36,
      attached: 1,
      activity: Math.floor(Date.now() / 1000),
      ...(shell.paneCommand ? { paneCommand: shell.paneCommand } : {}),
      ...(shell.panePath ? { panePath: shell.panePath } : {}),
      ...(shell.panePathLossy ? { panePathLossy: true as const } : {}),
      aliases: [],
      draftScope: shell.draftScope,
      unified,
      ...(shell.canStageImages ? { canStageImages: true as const } : {}),
    });
  }
  const realms = Array.from(byRealm.entries()).map(([realmName, entry]) => ({
    name: realmName,
    displayName: realmName,
    ...(entry.error ? { error: entry.error } : {}),
    servers: Array.from(entry.servers.entries()).map(([serverLabel, srv]) => ({
      realm: realmName,
      label: serverLabel,
      status: srv.status,
      ...(srv.error ? { error: srv.error } : {}),
      canCreate: true,
      canCreateEphemeral: true as const,
      sessions: srv.sessions,
    })),
  }));
  return { realms, detachedAliases: [] };
}

export function formatEphemeralPath(rawPath: string | undefined): string {
  if (!rawPath) return "";
  const cleaned = rawPath.replace(/\/+$/, "") || "/";
  const parts = cleaned.split("/").filter(Boolean);
  if (parts.length <= 2) return cleaned;
  return `\u2026/${parts.slice(-2).join("/")}`;
}

export function ephemeralErrorMessage(code: string, action?: EphemeralErrorAction): string {
  switch (code) {
    case "not_permitted":
      return "Quick shell is not enabled for this realm.";
    case "at_capacity":
      if (action === "promote") {
        return "Session limit reached for this realm — close an existing session first.";
      }
      return "Quick shell limit reached — scrap or keep an existing quick shell first.";
    case "slots_exhausted":
      return "This realm has reached its unified terminal slot limit — scrap an unused quick shell or close an existing terminal first.";
    case "no_server":
      return "No tmux server is running for this realm.";
    case "server_unavailable":
    case "broker_unavailable":
      return "The realm broker is currently unreachable.";
    case "invalid_name":
      return "Enter a valid session name (letters, digits, dashes, or underscores).";
    case "name_taken":
      return "A session with that name already exists.";
    case "session_gone":
      return "This quick shell has already ended.";
    case "not_ephemeral":
      return "This session is no longer ephemeral.";
    default:
      return "Quick shell operation failed. Try again.";
  }
}
