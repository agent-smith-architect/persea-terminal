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
  Object.freeze({ kind: "claude", label: "Claude Code", monogram: "CL", accent: "cl", builtIn: true }),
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

export type AgentStatePresentation = Readonly<{
  label: string;
  tone: "working" | "idle" | "attention" | "detected" | "unknown";
  ageLabel: string;
}>;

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
 * Formats a concise, self-describing plain-text reference suitable for staging
 * in the Composer. Executable commands use ONLY the strict, shell-safe
 * incarnation-pinned `persea:v1:...` token (never raw tmux session names).
 */
export function formatAgentHandoffBlock(
  session: AgentReferableSession,
  workspaces: readonly string[] = [],
): string {
  const lines: string[] = [];
  const aliasPart = session.aliases[0]?.displayAlias
    ? ` (${sanitizeHandoffLine(session.aliases[0].displayAlias)})`
    : "";
  lines.push(session.agent ? "Persea agent session reference" : "Persea terminal session reference");
  lines.push(`Terminal: ${sanitizeHandoffLine(`${session.realm}/${session.server}/${session.name}`)}${aliasPart}`);
  if (session.agent) {
    const provider = agentProviderDescriptor(session.agent.kind);
    const roleText = agentRoleLabel(session.agent.role);
    const idPart = session.agent.id ? ` · ${session.agent.id}` : " (ID unknown)";
    const rolePart = roleText ? ` [${roleText}]` : "";
    lines.push(`Agent: ${provider.label}${rolePart}${idPart}`);
    if (session.agent.title) lines.push(`Title: ${sanitizeHandoffLine(session.agent.title)}`);
  }
  const projectDir = session.agent?.launchCwd || session.panePath;
  if (projectDir) lines.push(`Project: ${sanitizeHandoffLine(projectDir)}`);
  if (session.agent?.launchCwd && session.panePath && session.panePath !== session.agent.launchCwd) {
    lines.push(`Pane CWD: ${sanitizeHandoffLine(session.panePath)}`);
  }
  if (workspaces.length > 0) lines.push(`Workspaces: ${workspaces.map(sanitizeHandoffLine).join(", ")}`);
  if (session.note) lines.push(`Note: ${sanitizeHandoffLine(session.note)}`);
  const ref = encodePerseaSessionRef(session);
  if (ref) {
    lines.push(`Lookup: persea-terminal agent describe ${ref} --json`);
    lines.push(`Read output: persea-terminal agent read ${ref} --lines 80`);
  }
  return lines.join("\n");
}

/**
 * Generates an on-demand structured JSON descriptor for Copy JSON without
 * maintaining persistent per-session JSON files on disk.
 */
export function buildAgentDescriptorJSON(
  session: AgentReferableSession,
  workspaces: readonly string[] = [],
  nowMs = Date.now(),
): string {
  const ref = encodePerseaSessionRef(session);
  const descriptor: Record<string, unknown> = {
    version: 1,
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
        agent: {
          kind: session.agent.kind,
          label: agentProviderDescriptor(session.agent.kind).label,
          ...(session.agent.id ? { id: session.agent.id } : {}),
          role: session.agent.role ?? "primary",
          presence: session.agent.presence,
          state: session.agent.state,
          ...(session.agent.launchCwd ? { launch_cwd: session.agent.launchCwd } : {}),
          ...(session.agent.title ? { title: session.agent.title } : {}),
          ...(session.agent.reportedAt ? { reported_at: session.agent.reportedAt } : {}),
        },
      }
      : {}),
    workspaces: [...workspaces],
    ...(ref
      ? {
        reference: ref,
        describe_command: `persea-terminal agent describe ${ref} --json`,
        snapshot_command: `persea-terminal agent read ${ref} --lines 80`,
      }
      : {}),
    observed_at: new Date(nowMs).toISOString(),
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
    if (session.agent.id) parts.push(`ID: ${session.agent.id}`);
    else parts.push("ID: unknown (detected from foreground command)");
    if (session.agent.title) parts.push(`Title: ${session.agent.title}`);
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
    if (session.agent.role) haystacks.push(session.agent.role, agentRoleLabel(session.agent.role));
    if (session.agent.launchCwd) haystacks.push(session.agent.launchCwd);
    if (session.agent.title) haystacks.push(session.agent.title);
  }
  haystacks.push(...workspaces);
  return haystacks.some((value) => value.toLowerCase().includes(normalized));
}
