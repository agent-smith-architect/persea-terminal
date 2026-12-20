export type AgentPresence = "reported" | "detected";
export type AgentRole = "primary" | "subagent" | "worker" | "ephemeral";
export type AgentState = "working" | "idle" | "attention" | "unknown";

export type SessionAgentOccupant = Readonly<{
  kind: string;
  // Exact wire slug reported by the broker (preserved in incarnation-pinned
  // references so aliases never disagree with server-side revalidation).
  wireKind?: string;
  id?: string;
  role?: Exclude<AgentRole, "primary">;
  state: AgentState;
  presence: AgentPresence;
  launchCwd?: string;
  title?: string;
  reportedAt?: number;
  handle?: string;
  alias?: string;
  firstSeenAt?: number;
  lastActiveAt?: number;
  revision?: number;
}>;

export type AgentProviderDescriptor = Readonly<{
  kind: string;
  label: string;
  monogram: string;
  accent: string;
  builtIn: boolean;
}>;

export const BUILTIN_AGENT_PROVIDERS: readonly AgentProviderDescriptor[] = Object.freeze([
  Object.freeze({ kind: "antigravity", label: "Antigravity", monogram: "AG", accent: "ag", builtIn: true }),
  Object.freeze({ kind: "claude", label: "Claude Code", monogram: "CC", accent: "cc", builtIn: true }),
  Object.freeze({ kind: "codex", label: "Codex", monogram: "CX", accent: "cx", builtIn: true }),
  Object.freeze({ kind: "cursor", label: "Cursor", monogram: "CR", accent: "cr", builtIn: true }),
  Object.freeze({ kind: "grok-build", label: "Grok Build", monogram: "GB", accent: "gb", builtIn: true }),
  Object.freeze({ kind: "opencode", label: "OpenCode", monogram: "OC", accent: "oc", builtIn: true }),
  Object.freeze({ kind: "persea", label: "Persea", monogram: "PS", accent: "ps", builtIn: true }),
]);

const PROVIDER_BY_KIND = new Map<string, AgentProviderDescriptor>(
  BUILTIN_AGENT_PROVIDERS.map((entry) => [entry.kind, entry]),
);

// Use a Map (never a plain Object) so valid slugs like "constructor" or
// "toString" never collide with Object.prototype properties.
const PROVIDER_ALIASES = new Map<string, string>([
  ["agy", "antigravity"],
  ["claude-code", "claude"],
  ["claudecode", "claude"],
  ["openai-codex", "codex"],
  ["cursor-agent", "cursor"],
  ["grokbuild", "grok-build"],
]);

const AGENT_KIND_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const AGENT_ID_RE = /^[\x21-\x7e]{1,128}$/;
const AGENT_HANDLE_RE = /^ag_[a-z2-7]{8}$/;

export function validAgentHandle(raw: unknown): raw is string {
  return typeof raw === "string" && AGENT_HANDLE_RE.test(raw);
}
// Transient "working" claims decay to "Present" after 15 minutes of silence
// (both hook silence and terminal output silence). "attention" NEVER decays so
// a waiting permission prompt stays prominently surfaced until resolved.
export const AGENT_ACTIVITY_FRESHNESS_SECONDS = 15 * 60;

export function canonicalAgentKind(raw: string): string {
  if (typeof raw !== "string") return "";
  const normalized = raw.trim().toLowerCase();
  if (!AGENT_KIND_RE.test(normalized)) return "";
  return PROVIDER_ALIASES.get(normalized) ?? normalized;
}

export function agentProviderDescriptor(kind: string): AgentProviderDescriptor {
  const canonical = canonicalAgentKind(kind) || "agent";
  const builtIn = PROVIDER_BY_KIND.get(canonical);
  if (builtIn) return builtIn;
  const words = canonical.split(/[-_]+/).filter(Boolean);
  const label = words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ") || "Agent";
  const monogram = words.length >= 2
    ? `${words[0]![0] ?? "A"}${words[1]![0] ?? "G"}`.toUpperCase()
    : canonical.slice(0, 2).toUpperCase();
  return Object.freeze({ kind: canonical, label, monogram, accent: "custom", builtIn: false });
}

export function isSubagentRole(role: SessionAgentOccupant["role"]): boolean {
  return role === "subagent" || role === "worker";
}

export function agentRoleLabel(role: SessionAgentOccupant["role"]): string {
  switch (role) {
    case "subagent": return "Sub-agent";
    case "worker": return "Worker";
    case "ephemeral": return "Quick shell";
    default: return "";
  }
}

export function shortAgentID(id: string | undefined, max = 10): string {
  if (!id) return "";
  return id.length <= max ? id : `${id.slice(0, max)}\u2026`;
}

export function formatRelativeAge(unixSeconds: number | undefined, nowMs = Date.now()): string {
  if (!unixSeconds || !Number.isFinite(unixSeconds) || unixSeconds <= 0) return "";
  const delta = Math.max(0, Math.floor(nowMs / 1000) - Math.floor(unixSeconds));
  if (delta < 45) return "just now";
  if (delta < 3600) return `${Math.floor(delta / 60)}m ago`;
  if (delta < 86_400) return `${Math.floor(delta / 3600)}h ago`;
  return `${Math.floor(delta / 86_400)}d ago`;
}

/**
 * Formats a compact, locale-aware timestamp for agent cards and details:
 * <45s "now", <60m "12m ago", <24h "3h ago", <7d "Tue 14:05", older "Dec 3"
 * (or "Dec 3, 2025" in a different calendar year).
 */
export function formatAgentTime(unixSeconds: number | undefined, nowMs = Date.now()): string {
  if (!unixSeconds || !Number.isFinite(unixSeconds) || unixSeconds <= 0) return "";
  const tsMs = Math.floor(unixSeconds) * 1000;
  const deltaSec = Math.max(0, Math.floor((nowMs - tsMs) / 1000));
  if (deltaSec < 45) return "now";
  if (deltaSec < 3600) return `${Math.floor(deltaSec / 60)}m ago`;
  if (deltaSec < 86_400) return `${Math.floor(deltaSec / 3600)}h ago`;
  const date = new Date(tsMs);
  const nowDate = new Date(nowMs);
  if (deltaSec < 7 * 86_400) {
    try {
      return new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
    } catch {
      return `${Math.floor(deltaSec / 86_400)}d ago`;
    }
  }
  const sameYear = date.getFullYear() === nowDate.getFullYear();
  try {
    return new Intl.DateTimeFormat(
      undefined,
      sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" },
    ).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function formatAgentDateTimeTooltip(unixSeconds: number | undefined): string {
  if (!unixSeconds || !Number.isFinite(unixSeconds) || unixSeconds <= 0) return "";
  const date = new Date(Math.floor(unixSeconds) * 1000);
  try {
    return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
  } catch {
    return date.toISOString();
  }
}

/**
 * Canonical agent display title precedence:
 * 1. User-editable agent alias
 * 2. Provider-reported title
 * 3. "<Provider> in <terminal>" fallback (never bare tmux name alone when terminal pill shows it).
 */
export function agentDisplayTitle(opts: Readonly<{
  alias?: string;
  title?: string;
  providerKind: string;
  terminalName?: string;
}>): string {
  const alias = opts.alias?.trim();
  if (alias) return alias;
  const title = opts.title?.trim();
  if (title) return title;
  const provider = agentProviderDescriptor(opts.providerKind).label;
  const term = opts.terminalName?.trim();
  return term ? `${provider} in ${term}` : provider;
}

export type AgentStatePresentation = Readonly<{
  label: string;
  tone: "working" | "idle" | "attention" | "detected" | "unknown";
  ageLabel: string;
}>;

export function effectiveLiveAgentActivity(
  agent: Pick<SessionAgentOccupant, "reportedAt" | "lastActiveAt"> | undefined,
  outputActivitySeconds?: number,
  nowMs = Date.now(),
): number | undefined {
  const maxSec = Math.floor(nowMs / 1000) + 60;
  const valid = (v: number | undefined): number =>
    v !== undefined && Number.isFinite(v) && v > 0 && v <= maxSec ? Math.floor(v) : 0;
  const best = Math.max(
    valid(agent?.lastActiveAt),
    valid(agent?.reportedAt),
    valid(outputActivitySeconds),
  );
  return best > 0 ? best : undefined;
}

export function presentAgentState(
  agent: SessionAgentOccupant,
  nowMs = Date.now(),
  outputActivitySeconds?: number,
): AgentStatePresentation {
  const ageLabel = formatRelativeAge(agent.reportedAt, nowMs);
  if (agent.presence === "detected") {
    return Object.freeze({ label: "Detected", tone: "detected", ageLabel });
  }
  // Never decay "attention": a waiting permission or approval prompt must stay
  // visibly flagged even if the operator returns 20+ minutes later.
  if (agent.state === "attention") {
    return Object.freeze({ label: "Needs attention", tone: "attention", ageLabel });
  }
  const nowSec = Math.floor(nowMs / 1000);
  const reportedAt = agent.reportedAt ?? 0;
  const outputAt = outputActivitySeconds ?? 0;
  const latestEvidence = Math.max(
    reportedAt > 0 && reportedAt <= nowSec + 60 ? reportedAt : 0,
    outputAt > 0 && outputAt <= nowSec + 60 ? outputAt : 0,
  );
  const staleWorking = latestEvidence === 0 || (nowSec - latestEvidence) > AGENT_ACTIVITY_FRESHNESS_SECONDS;
  if (agent.state === "working" && !staleWorking) {
    return Object.freeze({ label: "Working", tone: "working", ageLabel });
  }
  if (agent.state === "idle") {
    return Object.freeze({ label: "Idle", tone: "idle", ageLabel });
  }
  return Object.freeze({ label: "Present", tone: "unknown", ageLabel });
}

export function parseAgentOccupant(value: unknown): SessionAgentOccupant | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  if (typeof v.kind !== "string") return undefined;
  const rawWire = v.kind.trim().toLowerCase();
  if (!AGENT_KIND_RE.test(rawWire)) return undefined;
  const kind = canonicalAgentKind(rawWire);
  if (!kind) return undefined;
  const presence = v.presence === "reported" || v.presence === "detected" ? v.presence : undefined;
  if (!presence) return undefined;
  let id: string | undefined;
  if (v.id !== undefined) {
    if (typeof v.id !== "string" || !AGENT_ID_RE.test(v.id)) return undefined;
    id = v.id;
  }
  let role: Exclude<AgentRole, "primary"> | undefined;
  if (v.role !== undefined && v.role !== "" && v.role !== "primary") {
    if (v.role !== "subagent" && v.role !== "worker" && v.role !== "ephemeral") return undefined;
    role = v.role;
  }
  const rawState = v.state;
  const state: AgentState = rawState === "working" || rawState === "idle" || rawState === "attention" || rawState === "unknown"
    ? rawState
    : "unknown";
  let launchCwd: string | undefined;
  if (typeof v.launch_cwd === "string" && v.launch_cwd.length > 0 && v.launch_cwd.length <= 512) {
    launchCwd = v.launch_cwd;
  }
  let title: string | undefined;
  if (typeof v.title === "string" && v.title.length > 0 && v.title.length <= 192) {
    title = v.title;
  }
  let reportedAt: number | undefined;
  if (typeof v.reported_at === "number" && Number.isSafeInteger(v.reported_at) && v.reported_at > 0) {
    reportedAt = v.reported_at;
  }
  let handle: string | undefined;
  if (validAgentHandle(v.handle)) {
    handle = v.handle;
  }
  let alias: string | undefined;
  if (typeof v.alias === "string" && v.alias.length > 0 && v.alias.length <= 160) {
    alias = v.alias;
  }
  let firstSeenAt: number | undefined;
  if (typeof v.first_seen_at === "number" && Number.isSafeInteger(v.first_seen_at) && v.first_seen_at > 0) {
    firstSeenAt = v.first_seen_at;
  }
  let lastActiveAt: number | undefined;
  if (typeof v.last_active_at === "number" && Number.isSafeInteger(v.last_active_at) && v.last_active_at > 0) {
    lastActiveAt = v.last_active_at;
  }
  let revision: number | undefined;
  if (typeof v.revision === "number" && Number.isSafeInteger(v.revision) && v.revision > 0) {
    revision = v.revision;
  }
  return Object.freeze({
    kind,
    ...(rawWire !== kind ? { wireKind: rawWire } : {}),
    ...(id ? { id } : {}),
    ...(role ? { role } : {}),
    state,
    presence,
    ...(launchCwd ? { launchCwd } : {}),
    ...(title ? { title } : {}),
    ...(reportedAt ? { reportedAt } : {}),
    ...(handle ? { handle } : {}),
    ...(alias ? { alias } : {}),
    ...(firstSeenAt ? { firstSeenAt } : {}),
    ...(lastActiveAt ? { lastActiveAt } : {}),
    ...(revision ? { revision } : {}),
  });
}

export type AgentReferableSession = Readonly<{
  realm: string;
  server: string;
  sessionId: string;
  name: string;
  draftScope: string;
  aliases: readonly Readonly<{ displayAlias: string }>[];
  paneCommand?: string;
  panePath?: string;
  role?: string;
  note?: string;
  outputActivity?: number;
  agent?: SessionAgentOccupant;
}>;

function base64UrlEncodeUTF8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function parseAuthorityTuple(draftScope: string): Readonly<{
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
    const parsed: unknown = JSON.parse(draftScope);
    if (!Array.isArray(parsed) || parsed.length !== 10) return undefined;
    const [realm, server, selector_kind, selector_value, boot_id, session_id, uid, server_pid, server_start, session_created] = parsed;
    if (
      typeof realm !== "string" || typeof server !== "string" || typeof selector_kind !== "string"
      || typeof selector_value !== "string" || typeof boot_id !== "string" || typeof session_id !== "string"
      || !Number.isSafeInteger(uid) || uid < 0 || !Number.isSafeInteger(server_pid) || server_pid < 1
      || !Number.isSafeInteger(server_start) || server_start < 1 || !Number.isSafeInteger(session_created) || session_created < 1
    ) {
      return undefined;
    }
    return { realm, server, uid, selector_kind, selector_value, boot_id, server_pid, server_start, session_id, session_created };
  } catch {
    return undefined;
  }
}

function sanitizeHandoffLine(raw: string): string {
  return raw
    .replace(/[\r\n\t]+/g, " ")
    // Neutralize shell command-substitution tokens so descriptive fields cannot
    // look executable if an operator ever pastes a block into a shell prompt.
    .replace(/`/g, "'")
    .replace(/\$\(/g, "$ (")
    .trim();
}

/**
 * Encodes an incarnation-pinned, non-secret `persea:v1:...` reference
 * compatible with `proto.DecodeAgentSessionRef`, `agent describe`, and
 * incarnation-pinned `agent read`.
 */
export function encodePerseaSessionRef(session: Pick<AgentReferableSession, "draftScope" | "name" | "agent">): string | undefined {
  const authority = parseAuthorityTuple(session.draftScope);
  if (!authority) return undefined;
  const payload: Record<string, unknown> = {
    v: 1,
    authority,
    name: session.name,
  };
  const wireKind = session.agent?.wireKind ?? session.agent?.kind;
  if (wireKind) payload.agent_kind = wireKind;
  if (session.agent?.id) payload.agent_id = session.agent.id;
  const encoded = `persea:v1:${base64UrlEncodeUTF8(JSON.stringify(payload))}`;
  return encoded.length <= 1024 ? encoded : undefined;
}

/**
 * Formats a concise, human-readable fallback reference with ZERO base64 blobs.
 * Registered conversations emit compact short-handle commands (`ag_...`);
 * unregistered/detected occupants emit a clean informational summary only.
 */
export function formatAgentHandoffBlock(
  session: AgentReferableSession,
  workspaces: readonly string[] = [],
): string {
  const termName = sanitizeHandoffLine(session.name);
  const termAlias = session.aliases[0]?.displayAlias ? sanitizeHandoffLine(session.aliases[0].displayAlias) : "";
  const termLabel = termAlias && termAlias !== termName ? `${termAlias} (${termName})` : termName;

  if (session.agent?.handle && validAgentHandle(session.agent.handle)) {
    const provider = agentProviderDescriptor(session.agent.kind);
    const roleText = agentRoleLabel(session.agent.role);
    const provPart = roleText ? `${provider.label} ${roleText.toLowerCase()}` : provider.label;
    const displayName = session.agent.alias || session.agent.title;
    const stateInfo = presentAgentState(session.agent, Date.now(), session.outputActivity);
    const parts = [
      `Persea agent ${session.agent.handle}`,
      provPart,
      displayName ? `"${sanitizeHandoffLine(displayName)}"` : "",
      stateInfo.label,
      termLabel,
    ].filter(Boolean);
    return [
      parts.join(" · "),
      `persea-terminal agent describe ${session.agent.handle} --json`,
      `persea-terminal agent read ${session.agent.handle} --lines 80`,
    ].join("\n");
  }

  const lines: string[] = [];
  if (session.agent) {
    const provider = agentProviderDescriptor(session.agent.kind);
    const roleText = agentRoleLabel(session.agent.role);
    const provPart = roleText ? `${provider.label} [${roleText}]` : provider.label;
    const idPart = session.agent.id ? ` · ${session.agent.id}` : " (ID unavailable)";
    lines.push(`Persea agent · ${provPart}${idPart} · ${termLabel}`);
  } else {
    lines.push(`Persea terminal · ${sanitizeHandoffLine(`${session.realm}/${session.server}/${session.name}`)}${termAlias ? ` (${termAlias})` : ""}`);
  }
  const projectDir = session.agent?.launchCwd || session.panePath;
  if (projectDir) lines.push(`Project: ${sanitizeHandoffLine(projectDir)}`);
  if (workspaces.length > 0) lines.push(`Workspaces: ${workspaces.map(sanitizeHandoffLine).join(", ")}`);
  return lines.join("\n");
}

/**
 * Generates an on-demand structured JSON descriptor for Copy JSON fallback.
 * - For registered live agents (valid `ag_` handle + `agent.id`), emits the
 *   canonical `persea.agent-session/v1` shape matching server materialization
 *   and `buildAgentRecordDescriptorJSON`.
 * - For plain terminals or unregistered/process-detected sessions, emits the
 *   distinct `persea.terminal-snapshot/v1` schema so consumers never see two
 *   incompatible formats sharing one schema identifier.
 */
export function buildAgentDescriptorJSON(
  session: AgentReferableSession,
  workspaces: readonly string[] = [],
  nowMs = Date.now(),
): string {
  const handle = session.agent?.handle && validAgentHandle(session.agent.handle) ? session.agent.handle : undefined;
  const nowIso = new Date(nowMs).toISOString();
  const nowSec = Math.floor(nowMs / 1000);
  if (handle && session.agent && session.agent.id) {
    const prov = agentProviderDescriptor(session.agent.kind);
    const firstSec = session.agent.firstSeenAt ?? nowSec;
    const lastSec = session.agent.lastActiveAt ?? session.agent.reportedAt ?? nowSec;
    const term = {
      realm: session.realm,
      server: session.server,
      name: session.name,
      ...(session.aliases[0]?.displayAlias ? { alias: session.aliases[0].displayAlias } : {}),
      visits: 1,
      first_seen_at: firstSec,
      last_seen_at: lastSec,
      alive: true,
    };
    const descriptor: Record<string, unknown> = {
      schema: "persea.agent-session/v1",
      generated_at: nowIso,
      handle,
      realm: session.realm,
      provider: {
        kind: prov.kind,
        label: prov.label,
        monogram: prov.monogram,
      },
      agent_id: session.agent.id,
      ...(session.agent.role ? { role: session.agent.role } : {}),
      ...(session.agent.alias ? { alias: session.agent.alias } : {}),
      ...(session.agent.title ? { title: session.agent.title } : {}),
      ...(session.agent.launchCwd ? { launch_cwd: session.agent.launchCwd } : {}),
      status: "live",
      live_state: session.agent.state,
      first_seen_at: new Date(firstSec * 1000).toISOString(),
      last_active_at: new Date(lastSec * 1000).toISOString(),
      current_terminals: [term],
      last_terminal: term,
      terminals: [term],
      current_workspaces: [],
      workspaces: [],
      visit_count: 1,
      visits: [],
      commands: {
        describe: `persea-terminal agent describe ${handle} --json`,
        read: `persea-terminal agent read ${handle} --lines 80`,
      },
    };
    return JSON.stringify(descriptor, null, 2);
  }
  const descriptor: Record<string, unknown> = {
    schema: "persea.terminal-snapshot/v1",
    terminal: {
      realm: session.realm,
      server: session.server,
      session_id: session.sessionId,
      name: session.name,
      ...(session.aliases[0]?.displayAlias ? { alias: session.aliases[0].displayAlias } : {}),
      ...(session.role ? { role: session.role } : {}),
      ...(session.note ? { note: session.note } : {}),
      ...(session.paneCommand ? { pane_command: session.paneCommand } : {}),
      ...(session.panePath ? { pane_path: session.panePath } : {}),
    },
    ...(session.agent
      ? {
        provider: {
          kind: session.agent.kind,
          label: agentProviderDescriptor(session.agent.kind).label,
          monogram: agentProviderDescriptor(session.agent.kind).monogram,
        },
        agent: {
          kind: session.agent.kind,
          label: agentProviderDescriptor(session.agent.kind).label,
          ...(session.agent.id ? { id: session.agent.id } : {}),
          role: session.agent.role ?? "primary",
          presence: session.agent.presence,
          state: session.agent.state,
          ...(session.agent.alias ? { alias: session.agent.alias } : {}),
          ...(session.agent.launchCwd ? { launch_cwd: session.agent.launchCwd } : {}),
          ...(session.agent.title ? { title: session.agent.title } : {}),
          ...(session.agent.firstSeenAt ? { first_seen_at: new Date(session.agent.firstSeenAt * 1000).toISOString() } : {}),
          ...(session.agent.lastActiveAt ? { last_active_at: new Date(session.agent.lastActiveAt * 1000).toISOString() } : {}),
        },
      }
      : {}),
    workspaces: [...workspaces],
    generated_at: nowIso,
  };
  return JSON.stringify(descriptor, null, 2);
}

/**
 * Builds a rich multi-line plain-text tooltip for hover/focus inspection of a
 * session or agent badge across Dashboard, Switcher, and pane headers.
 */
export function formatAgentTooltip(
  session: AgentReferableSession,
  workspaces: readonly string[] = [],
  nowMs = Date.now(),
): string {
  const parts: string[] = [];
  if (session.agent) {
    const provider = agentProviderDescriptor(session.agent.kind);
    const state = presentAgentState(session.agent, nowMs, session.outputActivity);
    const roleText = agentRoleLabel(session.agent.role);
    const headline = [
      provider.label,
      roleText ? `(${roleText})` : "",
      "·",
      state.label,
      state.ageLabel ? `(${state.ageLabel})` : "",
    ].filter(Boolean).join(" ");
    parts.push(headline);
    if (session.agent.handle) parts.push(`Handle: ${session.agent.handle}`);
    if (session.agent.alias) parts.push(`Alias: ${session.agent.alias}`);
    if (session.agent.id) parts.push(`ID: ${session.agent.id}`);
    else parts.push("ID: unknown (detected from foreground command)");
    if (session.agent.title && session.agent.title !== session.agent.alias) parts.push(`Title: ${session.agent.title}`);
    if (session.agent.firstSeenAt) parts.push(`First seen: ${formatAgentDateTimeTooltip(session.agent.firstSeenAt)}`);
    if (session.agent.launchCwd) parts.push(`Launch dir: ${session.agent.launchCwd}`);
  }
  if (session.panePath && session.panePath !== session.agent?.launchCwd) {
    parts.push(`Pane dir: ${session.panePath}`);
  }
  parts.push(`Terminal: ${session.realm}/${session.server}/${session.name}`);
  if (workspaces.length > 0) parts.push(`Workspaces: ${workspaces.join(", ")}`);
  if (session.note) parts.push(`Note: ${session.note}`);
  return parts.join("\n");
}

export function sessionMatchesAgentSearch(
  session: AgentReferableSession,
  query: string,
  workspaces: readonly string[] = [],
): boolean {
  const normalized = query.trim().toLowerCase();
  if (normalized === "") return true;
  const haystacks: string[] = [
    session.name,
    session.realm,
    session.server,
    ...session.aliases.map((a) => a.displayAlias),
  ];
  if (session.role) haystacks.push(session.role);
  if (session.note) haystacks.push(session.note);
  if (session.paneCommand) haystacks.push(session.paneCommand);
  if (session.panePath) haystacks.push(session.panePath);
  if (session.agent) {
    const provider = agentProviderDescriptor(session.agent.kind);
    haystacks.push(
      session.agent.kind,
      provider.label,
      provider.monogram,
      session.agent.presence,
      session.agent.state,
    );
    if (session.agent.id) haystacks.push(session.agent.id);
    if (session.agent.handle) haystacks.push(session.agent.handle);
    if (session.agent.alias) haystacks.push(session.agent.alias);
    if (session.agent.role) haystacks.push(session.agent.role, agentRoleLabel(session.agent.role));
    if (session.agent.launchCwd) haystacks.push(session.agent.launchCwd);
    if (session.agent.title) haystacks.push(session.agent.title);
  }
  haystacks.push(...workspaces);
  return haystacks.some((value) => value.toLowerCase().includes(normalized));
}
