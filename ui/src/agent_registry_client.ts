import {
  agentProviderDescriptor,
  formatAgentRefLine,
  validAgentHandle,
  type AgentLineageKind,
  type AgentRole,
  type AgentState,
} from "./agent_catalog";
import { boundedFetch } from "./bounded_fetch";
import { refreshCSRFToken } from "./csrf_refresh";
import { copyTextDeviceLocal } from "./terminal_links_ui";

export type AgentRegistryProvider = Readonly<{
  kind: string;
  label: string;
  monogram: string;
}>;

export type AgentRegistryTerminal = Readonly<{
  realm: string;
  server: string;
  name: string;
  alias?: string;
  ephemeral?: boolean;
  panePath?: string;
  panePathLossy?: boolean;
  draftScope?: string;
  visits: number;
  firstSeenAt: number;
  lastSeenAt: number;
  alive: boolean;
}>;

export type AgentRegistryWorkspace = Readonly<{
  id: string;
  name: string;
  visits: number;
}>;

export type AgentRegistryWorkspaceRef = Readonly<{
  id: string;
  name: string;
}>;

export type AgentRegistryLastWorkspace = Readonly<{
  id: string;
  name: string;
  deleted?: boolean;
}>;

export type AgentRegistryVisit = Readonly<{
  visit: number;
  server: string;
  terminal: string;
  alias?: string;
  ephemeral?: boolean;
  startedAt: string;
  lastActiveAt: string;
  endedAt?: string;
  endReason?: string;
  launchCwd?: string;
  workspaces: readonly AgentRegistryWorkspaceRef[];
}>;

export type AgentRegistryLive = Readonly<{
  state: AgentState;
  presence: string;
  draftScope?: string;
  server?: string;
  terminal?: string;
  ephemeral?: boolean;
  panePath?: string;
  panePathLossy?: boolean;
  visit?: number;
}>;

export type AgentRegistryLineageParent = Readonly<{
  handle: string;
  label: string;
  provider: AgentRegistryProvider;
}>;

export type AgentRegistryLineage = Readonly<{
  parentHandle?: string;
  parentLabel?: string;
  parentAgentId?: string;
  kind?: AgentLineageKind;
  source?: "auto" | "manual";
  hasAutoParent?: boolean;
  rootHandle?: string;
  childHandles?: readonly string[];
  parent?: AgentRegistryLineageParent;
}>;

export type AgentRegistryRecord = Readonly<{
  handle: string;
  realm: string;
  provider: AgentRegistryProvider;
  agentId: string;
  role?: Exclude<AgentRole, "primary">;
  alias?: string;
  description?: string;
  title?: string;
  launchCwd?: string;
  status: "live" | "past" | "unknown";
  firstSeenAt: number;
  lastActiveAt: number;
  endedAt?: number;
  revision: string;
  live?: AgentRegistryLive;
  lineage?: AgentRegistryLineage;
  terminals: readonly AgentRegistryTerminal[];
  workspaces: readonly AgentRegistryWorkspace[];
  currentWorkspaces: readonly AgentRegistryWorkspaceRef[];
  lastWorkspace?: AgentRegistryLastWorkspace;
  visitCount: number;
  historyTruncated: boolean;
  visits?: readonly AgentRegistryVisit[];
  commands: Readonly<{ describe: string; read?: string }>;
}>;

export type AgentRegistryCounts = Readonly<{
  live: number;
  past: number;
  subagents: number;
  standalone?: number;
  pastByWorkspace?: Readonly<Record<string, number>>;
}>;

export type AgentSessionsListResponse = Readonly<{
  items: readonly AgentRegistryRecord[];
  nextCursor?: string;
  counts: AgentRegistryCounts;
}>;

export type AgentSessionsQuery = Readonly<{
  status?: "live" | "past" | "all";
  q?: string;
  workspace?: string;
  lastWorkspace?: string;
  terminal?: string;
  terminalIncarnation?: string;
  kind?: string;
  role?: string;
  realm?: string;
  since?: string;
  limit?: number;
  cursor?: string;
  refresh?: boolean;
  lineage?: boolean;
}>;

export const AGENT_PATCHED_EVENT = "persea:agent-patched";

export function dispatchAgentPatched(record: AgentRegistryRecord, target: EventTarget = window): void {
  try {
    target.dispatchEvent(new CustomEvent<AgentRegistryRecord>(AGENT_PATCHED_EVENT, { detail: record }));
  } catch {
    // ignore in minimal test environments
  }
}

export type AgentRefMaterializeResult =
  | Readonly<{
    ok: true;
    handle: string;
    destinationRealm: string;
    fileStaged: boolean;
    path?: string;
    expiresAt?: string;
    degradedReason?: string;
    text: string;
    descriptor: Record<string, unknown>;
  }>
  | Readonly<{
    ok: false;
    kind: "not_found" | "forbidden" | "cross_realm_confirmation_required" | "error";
    message: string;
  }>;

export type AgentPatchResult =
  | Readonly<{ ok: true; record: AgentRegistryRecord }>
  | Readonly<{ ok: false; kind: "conflict"; record: AgentRegistryRecord }>
  | Readonly<{ ok: false; kind: "validation" | "not_found" | "error"; message: string }>;

export type AgentDeleteResult =
  | Readonly<{ ok: true }>
  | Readonly<{ ok: false; kind: "live" | "not_found" | "conflict" | "error"; message: string }>;

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

export function parseAgentRegistryRecord(raw: unknown): AgentRegistryRecord | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  if (!validAgentHandle(o.handle)) return undefined;
  const realm = str(o.realm);
  const agentId = str(o.agent_id);
  const firstSeenAt = num(o.first_seen_at);
  const lastActiveAt = num(o.last_active_at);
  if (!realm || !agentId || firstSeenAt === undefined || lastActiveAt === undefined) return undefined;

  const rawProv = (o.provider && typeof o.provider === "object" ? o.provider : {}) as Record<string, unknown>;
  const provKind = str(rawProv.kind) ?? "agent";
  const desc = agentProviderDescriptor(provKind);
  const provider: AgentRegistryProvider = Object.freeze({
    kind: desc.kind,
    label: str(rawProv.label) ?? desc.label,
    monogram: str(rawProv.monogram) ?? desc.monogram,
  });

  const rawStatus = o.status;
  const status: "live" | "past" | "unknown" =
    rawStatus === "live" || rawStatus === "past" || rawStatus === "unknown"
      ? rawStatus
      : "past";

  const rawRole = o.role;
  const role: Exclude<AgentRole, "primary"> | undefined =
    rawRole === "subagent" || rawRole === "worker" || rawRole === "ephemeral" ? rawRole : undefined;

  let live: AgentRegistryLive | undefined;
  if (o.live && typeof o.live === "object" && !Array.isArray(o.live)) {
    const lv = o.live as Record<string, unknown>;
    const rawState = lv.state;
    const state: AgentState =
      rawState === "working" || rawState === "idle" || rawState === "attention" || rawState === "unknown"
        ? rawState
        : "unknown";
    live = Object.freeze({
      state,
      presence: str(lv.presence) ?? "reported",
      ...(str(lv.draft_scope) ? { draftScope: str(lv.draft_scope) } : {}),
      ...(str(lv.server) ? { server: str(lv.server) } : {}),
      ...(str(lv.terminal) ? { terminal: str(lv.terminal) } : {}),
      ...(lv.ephemeral === true ? { ephemeral: true } : {}),
      ...(str(lv.pane_path) ? { panePath: str(lv.pane_path) } : {}),
      ...(lv.pane_path_lossy === true ? { panePathLossy: true } : {}),
      ...(num(lv.visit) ? { visit: num(lv.visit) } : {}),
    });
  }

  const terminals: AgentRegistryTerminal[] = [];
  if (Array.isArray(o.terminals)) {
    for (const entry of o.terminals) {
      if (!entry || typeof entry !== "object") continue;
      const t = entry as Record<string, unknown>;
      const tRealm = str(t.realm) ?? realm;
      const tServer = str(t.server);
      const tName = str(t.name);
      if (!tServer || !tName) continue;
      terminals.push(Object.freeze({
        realm: tRealm,
        server: tServer,
        name: tName,
        ...(str(t.alias) ? { alias: str(t.alias) } : {}),
        ...(t.ephemeral === true ? { ephemeral: true } : {}),
        ...(str(t.pane_path) ? { panePath: str(t.pane_path) } : {}),
        ...(t.pane_path_lossy === true ? { panePathLossy: true } : {}),
        ...(str(t.draft_scope) ? { draftScope: str(t.draft_scope) } : {}),
        visits: num(t.visits) ?? 1,
        firstSeenAt: num(t.first_seen_at) ?? firstSeenAt,
        lastSeenAt: num(t.last_seen_at) ?? lastActiveAt,
        alive: t.alive === true,
      }));
    }
  }

  const workspaces: AgentRegistryWorkspace[] = [];
  if (Array.isArray(o.workspaces)) {
    for (const entry of o.workspaces) {
      if (!entry || typeof entry !== "object") continue;
      const w = entry as Record<string, unknown>;
      const id = str(w.id);
      const name = str(w.name);
      if (!id || !name) continue;
      workspaces.push(Object.freeze({ id, name, visits: num(w.visits) ?? 1 }));
    }
  }

  const currentWorkspaces: AgentRegistryWorkspaceRef[] = [];
  if (Array.isArray(o.current_workspaces)) {
    for (const entry of o.current_workspaces) {
      if (!entry || typeof entry !== "object") continue;
      const w = entry as Record<string, unknown>;
      const id = str(w.id);
      const name = str(w.name);
      if (!id || !name) continue;
      currentWorkspaces.push(Object.freeze({ id, name }));
    }
  }

  let lastWorkspace: AgentRegistryLastWorkspace | undefined;
  if (o.last_workspace && typeof o.last_workspace === "object" && !Array.isArray(o.last_workspace)) {
    const lw = o.last_workspace as Record<string, unknown>;
    const id = str(lw.id);
    const name = str(lw.name);
    if (id && name) {
      lastWorkspace = Object.freeze({
        id,
        name,
        ...(lw.deleted === true ? { deleted: true } : {}),
      });
    }
  }

  let visits: AgentRegistryVisit[] | undefined;
  if (Array.isArray(o.visits)) {
    visits = [];
    for (const entry of o.visits) {
      if (!entry || typeof entry !== "object") continue;
      const v = entry as Record<string, unknown>;
      const visitNum = num(v.visit);
      const server = str(v.server);
      const terminal = str(v.terminal);
      const startedAt = str(v.started_at);
      const vLastActiveAt = str(v.last_active_at);
      if (!visitNum || !server || !terminal || !startedAt || !vLastActiveAt) continue;
      const vws: AgentRegistryWorkspaceRef[] = [];
      if (Array.isArray(v.workspaces)) {
        for (const w of v.workspaces) {
          if (!w || typeof w !== "object") continue;
          const wr = w as Record<string, unknown>;
          const wid = str(wr.id);
          const wname = str(wr.name);
          if (wid && wname) vws.push(Object.freeze({ id: wid, name: wname }));
        }
      }
      visits.push(Object.freeze({
        visit: visitNum,
        server,
        terminal,
        ...(str(v.alias) ? { alias: str(v.alias) } : {}),
        ...(v.ephemeral === true ? { ephemeral: true } : {}),
        startedAt,
        lastActiveAt: vLastActiveAt,
        ...(str(v.ended_at) ? { endedAt: str(v.ended_at) } : {}),
        ...(str(v.end_reason) ? { endReason: str(v.end_reason) } : {}),
        ...(str(v.launch_cwd) ? { launchCwd: str(v.launch_cwd) } : {}),
        workspaces: Object.freeze(vws),
      }));
    }
  }

  const rawCmds = (o.commands && typeof o.commands === "object" ? o.commands : {}) as Record<string, unknown>;
  const commands = Object.freeze({
    describe: str(rawCmds.describe) ?? `persea-terminal agent describe ${o.handle} --json`,
    ...(str(rawCmds.read) ? { read: str(rawCmds.read) } : {}),
  });

  const revision = typeof o.revision === "string" && o.revision
    ? o.revision
    : typeof o.revision === "number" && Number.isSafeInteger(o.revision)
      ? String(o.revision)
      : "1";

  let lineage: AgentRegistryLineage | undefined;
  if (o.lineage && typeof o.lineage === "object" && !Array.isArray(o.lineage)) {
    const ln = o.lineage as Record<string, unknown>;
    const parentHandle = validAgentHandle(ln.parent_handle) ? ln.parent_handle : undefined;
    const parentAgentId = str(ln.parent_agent_id);
    const rawKind = ln.kind;
    const lKind: AgentLineageKind | undefined =
      rawKind === "fork" || rawKind === "spawn" || rawKind === "continuation" ? rawKind : undefined;
    const lSource: "auto" | "manual" | undefined =
      ln.source === "auto" || ln.source === "manual" ? ln.source : undefined;
    const hasAutoParent = ln.has_auto_parent === true;
    const rootHandle = validAgentHandle(ln.root_handle) ? ln.root_handle : undefined;
    const childHandles: string[] = [];
    if (Array.isArray(ln.child_handles)) {
      for (const ch of ln.child_handles) {
        if (validAgentHandle(ch)) childHandles.push(ch);
      }
    }
    let parent: AgentRegistryLineageParent | undefined;
    if (ln.parent && typeof ln.parent === "object" && !Array.isArray(ln.parent)) {
      const pObj = ln.parent as Record<string, unknown>;
      if (validAgentHandle(pObj.handle)) {
        const pProvRaw = (pObj.provider && typeof pObj.provider === "object" ? pObj.provider : {}) as Record<string, unknown>;
        const pDesc = agentProviderDescriptor(str(pProvRaw.kind) ?? "agent");
        parent = Object.freeze({
          handle: pObj.handle,
          label: str(pObj.label) ?? pObj.handle,
          provider: Object.freeze({
            kind: pDesc.kind,
            label: str(pProvRaw.label) ?? pDesc.label,
            monogram: str(pProvRaw.monogram) ?? pDesc.monogram,
          }),
        });
      }
    }
    if (parentHandle || parentAgentId || childHandles.length > 0 || rootHandle || hasAutoParent) {
      const parentLabel = parent?.label ?? str(ln.parent_label);
      lineage = Object.freeze({
        ...(parentHandle ? { parentHandle } : {}),
        ...(parentLabel ? { parentLabel } : {}),
        ...(parentAgentId ? { parentAgentId } : {}),
        ...(lKind ? { kind: lKind } : {}),
        ...(lSource ? { source: lSource } : {}),
        ...(hasAutoParent ? { hasAutoParent: true } : {}),
        ...(rootHandle ? { rootHandle } : {}),
        ...(childHandles.length > 0 ? { childHandles: Object.freeze(childHandles) } : {}),
        ...(parent ? { parent } : {}),
      });
    }
  }

  return Object.freeze({
    handle: o.handle,
    realm,
    provider,
    agentId,
    ...(role ? { role } : {}),
    ...(str(o.alias) ? { alias: str(o.alias) } : {}),
    ...(str(o.description) ? { description: str(o.description) } : {}),
    ...(str(o.title) ? { title: str(o.title) } : {}),
    ...(str(o.launch_cwd) ? { launchCwd: str(o.launch_cwd) } : {}),
    status,
    firstSeenAt,
    lastActiveAt,
    ...(num(o.ended_at) !== undefined ? { endedAt: num(o.ended_at) } : {}),
    revision,
    ...(live ? { live } : {}),
    ...(lineage ? { lineage } : {}),
    terminals: Object.freeze(terminals),
    workspaces: Object.freeze(workspaces),
    currentWorkspaces: Object.freeze(currentWorkspaces),
    ...(lastWorkspace ? { lastWorkspace } : {}),
    visitCount: num(o.visit_count) ?? Math.max(1, terminals.length),
    historyTruncated: o.history_truncated === true,
    ...(visits ? { visits: Object.freeze(visits) } : {}),
    commands,
  });
}

export async function fetchAgentSessions(
  query: AgentSessionsQuery = {},
  fetcher: FetchLike = boundedFetch,
  signal?: AbortSignal,
): Promise<AgentSessionsListResponse> {
  const params = new URLSearchParams();
  if (query.status) params.set("status", query.status);
  if (query.q) params.set("q", query.q);
  if (query.workspace) params.set("workspace", query.workspace);
  if (query.lastWorkspace) params.set("last_workspace", query.lastWorkspace);
  if (query.terminal) params.set("terminal", query.terminal);
  if (query.terminalIncarnation) params.set("terminal_incarnation", query.terminalIncarnation);
  if (query.kind) params.set("kind", query.kind);
  if (query.role) params.set("role", query.role);
  if (query.realm) params.set("realm", query.realm);
  if (query.since) params.set("since", query.since);
  if (query.limit) params.set("limit", String(query.limit));
  if (query.cursor) params.set("cursor", query.cursor);
  if (query.refresh === false) params.set("refresh", "0");
  if (query.lineage) params.set("lineage", "1");
  const qs = params.toString();
  const res = await fetcher(qs ? `/api/agent-sessions?${qs}` : "/api/agent-sessions", {
    cache: "no-store",
    credentials: "same-origin",
    signal,
  });
  if (!res.ok) throw new Error(`Failed to load agent sessions (${res.status})`);
  const raw = (await res.json()) as Record<string, unknown>;
  const items: AgentRegistryRecord[] = [];
  if (Array.isArray(raw.items)) {
    for (const entry of raw.items) {
      const parsed = parseAgentRegistryRecord(entry);
      if (parsed) items.push(parsed);
    }
  }
  const rawCounts = (raw.counts && typeof raw.counts === "object" ? raw.counts : {}) as Record<string, unknown>;
  let pastByWorkspace: Record<string, number> | undefined;
  if (rawCounts.past_by_workspace && typeof rawCounts.past_by_workspace === "object" && !Array.isArray(rawCounts.past_by_workspace)) {
    const map: Record<string, number> = {};
    for (const [k, v] of Object.entries(rawCounts.past_by_workspace as Record<string, unknown>)) {
      const n = num(v);
      if (k && n !== undefined && n >= 0) map[k] = n;
    }
    pastByWorkspace = Object.freeze(map);
  }
  const counts: AgentRegistryCounts = Object.freeze({
    live: num(rawCounts.live) ?? 0,
    past: num(rawCounts.past) ?? 0,
    subagents: num(rawCounts.subagents) ?? 0,
    ...(num(rawCounts.standalone) !== undefined ? { standalone: num(rawCounts.standalone) } : {}),
    ...(pastByWorkspace ? { pastByWorkspace } : {}),
  });
  return Object.freeze({
    items: Object.freeze(items),
    ...(str(raw.next_cursor) ? { nextCursor: str(raw.next_cursor) } : {}),
    counts,
  });
}

export async function fetchAgentSessionDetail(
  handle: string,
  fetcher: FetchLike = boundedFetch,
  signal?: AbortSignal,
): Promise<AgentRegistryRecord | undefined> {
  if (!validAgentHandle(handle)) return undefined;
  const res = await fetcher(`/api/agent-sessions/${encodeURIComponent(handle)}`, {
    cache: "no-store",
    credentials: "same-origin",
    signal,
  });
  if (!res.ok) return undefined;
  return parseAgentRegistryRecord(await res.json());
}

export async function patchAgentSession(
  handle: string,
  revision: string,
  patch: Readonly<{
    alias?: string;
    description?: string;
    parentHandle?: string;
    lineageKind?: AgentLineageKind | "";
  }>,
  fetcher: FetchLike = boundedFetch,
): Promise<AgentPatchResult> {
  if (!validAgentHandle(handle)) {
    return Object.freeze({ ok: false, kind: "not_found", message: "Agent no longer in history" });
  }
  try {
    const csrf = await refreshCSRFToken(undefined, fetcher);
    const body: Record<string, string> = {};
    if (patch.alias !== undefined) body.alias = patch.alias;
    if (patch.description !== undefined) body.description = patch.description;
    if (patch.parentHandle !== undefined) body.parent_handle = patch.parentHandle;
    if (patch.lineageKind !== undefined) body.lineage_kind = patch.lineageKind;
    const res = await fetcher(`/api/agent-sessions/${encodeURIComponent(handle)}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        "X-Persea-CSRF": csrf,
        "If-Match": `"${revision}"`,
      },
      body: JSON.stringify(body),
      cache: "no-store",
      credentials: "same-origin",
    });
    if (res.ok) {
      const rec = parseAgentRegistryRecord(await res.json());
      if (rec) return Object.freeze({ ok: true, record: rec });
      return Object.freeze({ ok: false, kind: "error", message: "Unexpected server response" });
    }
    const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.status === 409) {
      const latest = parseAgentRegistryRecord(payload.record);
      if (latest) return Object.freeze({ ok: false, kind: "conflict", record: latest });
    }
    if (res.status === 404) {
      return Object.freeze({ ok: false, kind: "not_found", message: "Agent no longer in history" });
    }
    if (res.status === 400) {
      const detail = str(payload.detail) ?? str(payload.error) ?? "Invalid alias or description";
      return Object.freeze({ ok: false, kind: "validation", message: detail });
    }
    return Object.freeze({ ok: false, kind: "error", message: "Couldn't save. Check the connection and try again." });
  } catch {
    return Object.freeze({ ok: false, kind: "error", message: "Couldn't save. Check the connection and try again." });
  }
}

export async function deleteAgentSession(
  handle: string,
  revision: string,
  fetcher: FetchLike = boundedFetch,
): Promise<AgentDeleteResult> {
  if (!validAgentHandle(handle)) {
    return Object.freeze({ ok: false, kind: "not_found", message: "Agent no longer in history" });
  }
  try {
    const csrf = await refreshCSRFToken(undefined, fetcher);
    const res = await fetcher(`/api/agent-sessions/${encodeURIComponent(handle)}`, {
      method: "DELETE",
      headers: {
        "X-Persea-CSRF": csrf,
        "If-Match": `"${revision}"`,
      },
      cache: "no-store",
      credentials: "same-origin",
    });
    if (res.status === 204 || res.ok) return Object.freeze({ ok: true });
    const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.status === 404) return Object.freeze({ ok: false, kind: "not_found", message: "Agent no longer in history" });
    if (res.status === 409) {
      if (payload.error === "agent_live") {
        return Object.freeze({ ok: false, kind: "live", message: "This agent is live again — it can't be removed." });
      }
      return Object.freeze({ ok: false, kind: "conflict", message: "Changed elsewhere. Refresh and try again." });
    }
    return Object.freeze({ ok: false, kind: "error", message: "Couldn't remove agent from history." });
  } catch {
    return Object.freeze({ ok: false, kind: "error", message: "Couldn't remove agent from history." });
  }
}

export function formatRecordFallbackRefText(
  record: AgentRegistryRecord,
  opts?: Readonly<{ crossRealm?: boolean }>,
): string {
  const tmuxName = record.status === "live"
    ? (record.live?.terminal ?? record.terminals[0]?.name)
    : record.terminals[0]?.name;
  return formatAgentRefLine({
    handle: record.handle,
    realm: record.realm,
    kind: record.provider.kind,
    ...(record.role ? { role: record.role } : {}),
    ...(record.alias ? { name: record.alias } : {}),
    ...(tmuxName ? { tmux: tmuxName } : {}),
    tmuxIsLast: record.status !== "live",
    sid: record.agentId,
    ...(opts?.crossRealm ? { crossRealm: true } : { describeCmd: record.commands.describe }),
  });
}

/**
 * Builds a canonical whitelisted `persea.agent-session/v1` JSON descriptor
 * matching the server's `agentRefDescriptor` schema (snake_case, ISO-8601
 * timestamps, zero private witness fields) for offline/fallback Copy JSON.
 */
export function buildAgentRecordDescriptorJSON(record: AgentRegistryRecord, nowMs = Date.now()): string {
  const iso = (sec: number): string => new Date(sec * 1000).toISOString();
  const mapTerminal = (t: AgentRegistryTerminal) => ({
    realm: t.realm,
    server: t.server,
    name: t.name,
    ...(t.alias ? { alias: t.alias } : {}),
    visits: t.visits,
    first_seen_at: t.firstSeenAt,
    last_seen_at: t.lastSeenAt,
    alive: t.alive,
  });
  const terminals = record.terminals.map(mapTerminal);
  const currentTerminals = record.status === "live" && record.live
    ? record.terminals
      .filter((t) => t.alive && (
        record.live!.draftScope && t.draftScope
          ? t.draftScope === record.live!.draftScope
          : (t.server === record.live!.server && t.name === record.live!.terminal)
      ))
      .map(mapTerminal)
    : [];
  const descriptor: Record<string, unknown> = {
    schema: "persea.agent-session/v1",
    generated_at: new Date(nowMs).toISOString(),
    handle: record.handle,
    realm: record.realm,
    provider: {
      kind: record.provider.kind,
      label: record.provider.label,
      monogram: record.provider.monogram,
    },
    agent_id: record.agentId,
    ...(record.role ? { role: record.role } : {}),
    ...(record.alias ? { alias: record.alias } : {}),
    ...(record.description ? { description: record.description } : {}),
    ...(record.title ? { title: record.title } : {}),
    ...(record.launchCwd ? { launch_cwd: record.launchCwd } : {}),
    status: record.status === "live" ? "live" : record.status === "unknown" ? "unknown" : "ended",
    ...(record.live?.state ? { live_state: record.live.state } : {}),
    first_seen_at: iso(record.firstSeenAt),
    last_active_at: iso(record.lastActiveAt),
    ...(record.endedAt !== undefined ? { ended_at: iso(record.endedAt) } : {}),
    ...(record.lineage
      ? {
        lineage: {
          ...(record.lineage.parentHandle ? { parent_handle: record.lineage.parentHandle } : {}),
          ...(record.lineage.parentAgentId ? { parent_agent_id: record.lineage.parentAgentId } : {}),
          ...(record.lineage.kind ? { kind: record.lineage.kind } : {}),
          ...(record.lineage.source ? { source: record.lineage.source } : {}),
          ...(record.lineage.rootHandle ? { root_handle: record.lineage.rootHandle } : {}),
          ...(record.lineage.childHandles && record.lineage.childHandles.length > 0 ? { child_handles: [...record.lineage.childHandles] } : {}),
          ...(record.lineage.parent ? { parent: { handle: record.lineage.parent.handle, label: record.lineage.parent.label, provider: { ...record.lineage.parent.provider } } } : {}),
        },
      }
      : {}),
    current_terminals: currentTerminals,
    ...(terminals[0] ? { last_terminal: terminals[0] } : {}),
    terminals,
    current_workspaces: record.currentWorkspaces.map((w) => ({ id: w.id, name: w.name })),
    workspaces: record.workspaces.map((w) => ({ id: w.id, name: w.name, visits: w.visits })),
    ...(record.lastWorkspace
      ? {
        last_workspace: {
          id: record.lastWorkspace.id,
          name: record.lastWorkspace.name,
          ...(record.lastWorkspace.deleted ? { deleted: true } : {}),
        },
      }
      : {}),
    visit_count: record.visitCount,
    ...(record.historyTruncated ? { history_truncated: true } : {}),
    visits: (record.visits ?? []).map((v) => ({
      visit: v.visit,
      server: v.server,
      terminal: v.terminal,
      ...(v.alias ? { alias: v.alias } : {}),
      started_at: v.startedAt,
      last_active_at: v.lastActiveAt,
      ...(v.endedAt ? { ended_at: v.endedAt } : {}),
      ...(v.endReason ? { end_reason: v.endReason } : {}),
      ...(v.launchCwd ? { launch_cwd: v.launchCwd } : {}),
      ...(v.workspaces.length > 0 ? { workspaces: v.workspaces.map((w) => ({ id: w.id, name: w.name })) } : {}),
    })),
    commands: {
      describe: record.commands.describe,
      ...(record.commands.read ? { read: record.commands.read } : {}),
    },
  };
  return JSON.stringify(descriptor, null, 2);
}

/**
 * Shared client-side filter for Recently ended past-agent lists across
 * `Agents ▾` dropdown and `SessionSwitcher → Agents`.
 */
export function filterPastAgentRecords(
  records: readonly AgentRegistryRecord[],
  opts: Readonly<{
    isProviderEnabled: (kind: string) => boolean;
    showSubagents: boolean;
    query?: string;
    workspaceName?: string;
    maxItems?: number;
  }>,
): Readonly<{ visible: readonly AgentRegistryRecord[]; hiddenSubagents: number }> {
  const needle = (opts.query ?? "").trim().toLowerCase();
  const wsFilter = (opts.workspaceName ?? "").trim().toLowerCase();
  const visible: AgentRegistryRecord[] = [];
  let hiddenSubagents = 0;

  for (const rec of records) {
    if (rec.status !== "past") continue;
    if (!opts.isProviderEnabled(rec.provider.kind)) continue;
    const isSub = rec.role === "subagent" || rec.role === "worker";
    if (wsFilter) {
      const wsMatch = rec.workspaces.some((w) => w.name.toLowerCase() === wsFilter)
        || rec.currentWorkspaces.some((w) => w.name.toLowerCase() === wsFilter);
      if (!wsMatch) continue;
    }
    if (needle) {
      const hay = [
        rec.handle,
        rec.alias ?? "",
        rec.title ?? "",
        rec.description ?? "",
        rec.provider.label,
        rec.provider.kind,
        rec.agentId,
        rec.launchCwd ?? "",
        rec.lineage?.parentHandle ?? "",
        rec.lineage?.parent?.label ?? "",
        rec.lineage?.parentAgentId ?? "",
        ...rec.terminals.map((t) => `${t.name} ${t.alias ?? ""}`),
        ...rec.workspaces.map((w) => w.name),
      ].join("\n").toLowerCase();
      if (!hay.includes(needle)) continue;
    }
    if (isSub && !opts.showSubagents) {
      hiddenSubagents += 1;
      continue;
    }
    visible.push(rec);
  }
  visible.sort((a, b) => (b.endedAt ?? b.lastActiveAt) - (a.endedAt ?? a.lastActiveAt));
  const capped = opts.maxItems !== undefined && visible.length > opts.maxItems
    ? visible.slice(0, opts.maxItems)
    : visible;
  return Object.freeze({ visible: capped, hiddenSubagents });
}

export async function materializeAgentRef(
  handle: string,
  opts: Readonly<{
    destinationSource?: string;
    destinationRealm?: string;
    allowCrossRealm?: boolean;
    skipFile?: boolean;
    fetcher?: FetchLike;
    timeoutMs?: number;
  }> = {},
): Promise<AgentRefMaterializeResult> {
  if (!validAgentHandle(handle)) {
    return Object.freeze({ ok: false, kind: "not_found", message: "Agent handle unavailable" });
  }
  const fetcher = opts.fetcher ?? boundedFetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 2500);
  try {
    const csrf = await refreshCSRFToken(controller.signal, fetcher);
    const body: Record<string, unknown> = {};
    if (opts.destinationSource) body.destination_source = opts.destinationSource;
    else if (opts.destinationRealm) body.destination_realm = opts.destinationRealm;
    if (opts.allowCrossRealm) body.allow_cross_realm = true;
    if (opts.skipFile) body.skip_file = true;
    const res = await fetcher(`/api/agent-sessions/${encodeURIComponent(handle)}/ref`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Persea-CSRF": csrf,
      },
      body: JSON.stringify(body),
      cache: "no-store",
      credentials: "same-origin",
      signal: controller.signal,
    });
    if (res.ok) {
      const payload = (await res.json()) as Record<string, unknown>;
      const text = str(payload.text);
      const descriptor = (payload.descriptor && typeof payload.descriptor === "object"
        ? payload.descriptor
        : {}) as Record<string, unknown>;
      if (!text) return Object.freeze({ ok: false, kind: "error", message: "Invalid ref response" });
      return Object.freeze({
        ok: true,
        handle,
        destinationRealm: str(payload.destination_realm) ?? "",
        fileStaged: payload.file_staged === true,
        ...(str(payload.path) ? { path: str(payload.path) } : {}),
        ...(str(payload.expires_at) ? { expiresAt: str(payload.expires_at) } : {}),
        ...(str(payload.degraded_reason) ? { degradedReason: str(payload.degraded_reason) } : {}),
        text,
        descriptor,
      });
    }
    if (res.status === 404) {
      return Object.freeze({ ok: false, kind: "not_found", message: "Agent no longer in history" });
    }
    if (res.status === 403) {
      try {
        const errPayload = (await res.json()) as Record<string, unknown>;
        if (errPayload.error === "cross_realm_confirmation_required") {
          return Object.freeze({
            ok: false,
            kind: "cross_realm_confirmation_required",
            message: "Confirm sharing this agent reference into another realm",
          });
        }
      } catch {
        // ignore parse errors
      }
      return Object.freeze({ ok: false, kind: "forbidden", message: "Can't write a ref for this terminal" });
    }
    return Object.freeze({ ok: false, kind: "error", message: "Ref file unavailable" });
  } catch {
    return Object.freeze({ ok: false, kind: "error", message: "Ref file unavailable" });
  } finally {
    clearTimeout(timer);
  }
}

export type RefCopyOutcome = Readonly<{
  state: "ok" | "degraded" | "err";
  message: string;
}>;

/**
 * WebKit-safe clipboard write for async ref materialization:
 * passes a Promise-backed Blob into `new ClipboardItem` synchronously inside
 * the user's click handler so Safari/WebKit never drops the user gesture across
 * the server round-trip. Falls back to compact handle text if staging degrades.
 */
export async function copyAgentRefWithMaterialization(
  opts: Readonly<{
    handle?: string;
    destinationSource?: string;
    destinationRealm?: string;
    fallbackText: string;
    mode?: "ref" | "json";
    fetcher?: FetchLike;
  }>,
): Promise<RefCopyOutcome> {
  const mode = opts.mode ?? "ref";
  if (!opts.handle || !validAgentHandle(opts.handle)) {
    const ok = await copyTextDeviceLocal(opts.fallbackText);
    return ok
      ? Object.freeze({ state: "ok", message: mode === "json" ? "Copied agent JSON descriptor" : "Copied agent reference" })
      : Object.freeze({ state: "err", message: "Copy blocked by the browser" });
  }

  const outcome: { state: "ok" | "degraded" | "err"; message: string } = {
    state: "ok",
    message: mode === "json" ? `Copied JSON for ${opts.handle}` : `Copied ref ${opts.handle}`,
  };

  const textPromise = materializeAgentRef(opts.handle, {
    destinationSource: opts.destinationSource,
    destinationRealm: opts.destinationRealm,
    skipFile: mode === "json",
    fetcher: opts.fetcher,
  }).then((res) => {
    if (res.ok) {
      if (mode === "json") {
        return JSON.stringify(res.descriptor, null, 2);
      }
      if (!res.fileStaged) {
        outcome.state = "degraded";
        outcome.message = "Ref file unavailable — copied handle only";
      }
      return res.text;
    }
    if (res.kind === "not_found" || res.kind === "forbidden") {
      outcome.state = "err";
      outcome.message = res.message;
      throw new Error(res.message);
    }
    outcome.state = "degraded";
    outcome.message = mode === "json" ? "Copied local JSON descriptor" : "Ref file unavailable — copied handle only";
    return opts.fallbackText;
  });

  if (typeof ClipboardItem !== "undefined" && navigator.clipboard && typeof navigator.clipboard.write === "function") {
    try {
      const item = new ClipboardItem({
        "text/plain": textPromise.then((t) => new Blob([t], { type: "text/plain" })),
      });
      await navigator.clipboard.write([item]);
      return Object.freeze({ state: outcome.state, message: outcome.message });
    } catch {
      if (outcome.state === "err") {
        return Object.freeze({ state: "err", message: outcome.message });
      }
      // Fallback when ClipboardItem promise fails in non-secure / headless contexts.
      try {
        const text = await textPromise;
        const ok = await copyTextDeviceLocal(text);
        return ok
          ? Object.freeze({ state: outcome.state, message: outcome.message })
          : Object.freeze({ state: "err", message: "Copy blocked by the browser" });
      } catch {
        return Object.freeze({ state: "err", message: outcome.message });
      }
    }
  }

  try {
    const text = await textPromise;
    const ok = await copyTextDeviceLocal(text);
    return ok
      ? Object.freeze({ state: outcome.state, message: outcome.message })
      : Object.freeze({ state: "err", message: "Copy blocked by the browser" });
  } catch {
    return Object.freeze({ state: "err", message: outcome.message });
  }
}
