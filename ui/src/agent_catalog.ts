export type AgentPresence = "reported" | "detected";
export type AgentRole = "primary" | "subagent" | "worker" | "ephemeral";
export type AgentState = "working" | "idle" | "attention" | "unknown";
export type AgentLineageKind = "fork" | "spawn" | "continuation";

export type SessionAgentLineage = Readonly<{
  parentHandle?: string;
  parentLabel?: string;
  parentAgentId?: string;
  kind?: AgentLineageKind;
  source?: "auto" | "manual";
}>;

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
  lineage?: SessionAgentLineage;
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
  if (delta < 60) return "just now";
  if (delta < 3600) return `${Math.floor(delta / 60)}m ago`;
  if (delta < 86_400) return `${Math.floor(delta / 3600)}h ago`;
  return `${Math.floor(delta / 86_400)}d ago`;
}

/**
 * Formats a compact, locale-aware timestamp for agent cards and details:
 * <60s "now", <60m "12m ago", <24h "3h ago", <7d "Tue 14:05", older "Dec 3"
 * (or "Dec 3, 2025" in a different calendar year).
 */
export function formatAgentTime(unixSeconds: number | undefined, nowMs = Date.now()): string {
  if (!unixSeconds || !Number.isFinite(unixSeconds) || unixSeconds <= 0) return "";
  const tsMs = Math.floor(unixSeconds) * 1000;
  const deltaSec = Math.max(0, Math.floor((nowMs - tsMs) / 1000));
  if (deltaSec < 60) return "now";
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

export const AGENT_PATH_MAX_LEN = 256;

/**
 * Normalizes a directory path for equality comparisons (trims whitespace and
 * trailing slashes except for root "/").
 */
export function normalizeComparablePath(raw: string | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed === "/") return "/";
  return trimmed.replace(/\/+$/, "") || "/";
}

/**
 * Returns true when both paths are non-empty and point to distinct directories.
 */
export function pathsDiffer(a: string | undefined, b: string | undefined): boolean {
  const na = normalizeComparablePath(a);
  const nb = normalizeComparablePath(b);
  return Boolean(na && nb && na !== nb);
}

/**
 * Returns true when a directory path is safe to copy verbatim (non-empty, not
 * marked lossy by the broker, and below the 256-char sanitization truncation cap).
 */
export function isAgentPathCopyable(raw: string | undefined, lossy?: boolean): boolean {
  if (!raw || lossy) return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length >= AGENT_PATH_MAX_LEN) return false;
  return true;
}

/**
 * Extracts a meaningful folder basename from an absolute or relative path
 * (returning "" for bare "/" or "~" so generic fallbacks stay clean).
 */
export function folderBasenameFromPath(raw: string | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed || trimmed === "/" || trimmed === "~" || trimmed === ".") return "";
  const slash = trimmed.lastIndexOf("/");
  const base = slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
  if (!base || base === "~" || base === "." || base === "..") return "";
  return base;
}

/**
 * Canonical agent display title precedence:
 * 1. User-editable agent alias
 * 2. Provider-reported title
 * 3. Folder basename (with optional branch) when `launchCwd` is available: "<Provider> · <folder>"
 * 4. "<Provider> in <terminal>" fallback (never bare tmux name alone when terminal pill shows it).
 */
export function agentDisplayTitle(opts: Readonly<{
  alias?: string;
  title?: string;
  providerKind: string;
  launchCwd?: string;
  branch?: string;
  terminalName?: string;
}>): string {
  const alias = opts.alias?.trim();
  if (alias) return alias;
  const title = opts.title?.trim();
  if (title) return title;
  const provider = agentProviderDescriptor(opts.providerKind).label;
  const folder = folderBasenameFromPath(opts.launchCwd);
  if (folder) {
    const branch = opts.branch?.trim();
    return branch ? `${provider} \u00b7 ${folder} (${branch})` : `${provider} \u00b7 ${folder}`;
  }
  const term = opts.terminalName?.trim();
  return term ? `${provider} in ${term}` : provider;
}

export type PaneAgentBadge = Readonly<{
  kind: string;
  monogram: string;
  providerLabel: string;
  tone: AgentStatePresentation["tone"];
  stateLabel: string;
  alias?: string;
  finished: boolean;
  tooltip: string;
}>;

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
  let lineage: SessionAgentLineage | undefined;
  if (v.lineage && typeof v.lineage === "object" && !Array.isArray(v.lineage)) {
    const ln = v.lineage as Record<string, unknown>;
    const parentHandle = validAgentHandle(ln.parent_handle) ? ln.parent_handle : undefined;
    const parentLabel = typeof ln.parent_label === "string" && ln.parent_label.length > 0 && ln.parent_label.length <= 160 ? ln.parent_label : undefined;
    const parentAgentId = typeof ln.parent_agent_id === "string" && AGENT_ID_RE.test(ln.parent_agent_id) ? ln.parent_agent_id : undefined;
    const rawKind = ln.kind;
    const lKind: AgentLineageKind | undefined =
      rawKind === "fork" || rawKind === "spawn" || rawKind === "continuation" ? rawKind : undefined;
    const lSource: "auto" | "manual" | undefined =
      ln.source === "auto" || ln.source === "manual" ? ln.source : undefined;
    if (parentHandle || parentAgentId) {
      lineage = Object.freeze({
        ...(parentHandle ? { parentHandle } : {}),
        ...(parentLabel ? { parentLabel } : {}),
        ...(parentAgentId ? { parentAgentId } : {}),
        ...(lKind ? { kind: lKind } : {}),
        ...(lSource ? { source: lSource } : {}),
      });
    }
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
    ...(lineage ? { lineage } : {}),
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

const AGENT_REF_LINE_MAX_RUNES = 512;
const AGENT_REF_NAME_MAX_RUNES = 40;
const AGENT_REF_TMUX_MAX_RUNES = 64;
const AGENT_REF_CWD_MAX_RUNES = 120;
const AGENT_REF_BARE_VAL_RE = /^[A-Za-z0-9._:@/+~,-]+$/;
const AGENT_REF_SAFE_SID_RE = /^[A-Za-z0-9._:@/+-]{1,128}$/;
const AGENT_REF_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export type AgentRefLineFields = Readonly<{
  handle?: string;
  realm?: string;
  kind?: string;
  role?: string;
  name?: string;
  tmux?: string;
  tmuxIsLast?: boolean;
  server?: string;
  sid?: string;
  cwd?: string;
  jsonPath?: string;
  expiresDate?: string;
  crossRealm?: boolean;
  describeCmd?: string;
}>;

function isRefLineScrubbedCodePoint(cp: number): boolean {
  if (cp < 0x20 || cp === 0x7f || (cp >= 0x80 && cp <= 0x9f)) return true;
  if (
    cp === 0x061c ||
    (cp >= 0x200b && cp <= 0x200f) ||
    cp === 0x2028 ||
    cp === 0x2029 ||
    (cp >= 0x202a && cp <= 0x202e) ||
    (cp >= 0x2066 && cp <= 0x2069) ||
    cp === 0xfeff
  ) {
    return true;
  }
  return false;
}

function sanitizeRefLineValue(raw: string | undefined): string {
  if (!raw) return "";
  let out = "";
  let lastSpace = false;
  for (const ch of raw) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp === 0xfffd || isRefLineScrubbedCodePoint(cp) || /\s/.test(ch)) {
      if (out.length > 0 && !lastSpace) {
        out += " ";
        lastSpace = true;
      }
      continue;
    }
    if (ch === "`") {
      out += "'";
      lastSpace = false;
      continue;
    }
    out += ch;
    lastSpace = false;
  }
  out = out.trim();
  while (out.includes("$(")) {
    out = out.replace("$(", "$ (");
  }
  return out;
}

function truncateRefRunes(value: string, maxRunes: number, ellipsis: boolean): string {
  const runes = Array.from(value);
  if (maxRunes <= 0 || runes.length <= maxRunes) return value;
  if (ellipsis && maxRunes > 1) return `${runes.slice(0, maxRunes - 1).join("")}\u2026`;
  return runes.slice(0, maxRunes).join("");
}

function truncateRefCWD(value: string, maxRunes: number): string {
  const runes = Array.from(value);
  if (maxRunes <= 0 || runes.length <= maxRunes) return value;
  const tail = runes.slice(runes.length - (maxRunes - 1)).join("");
  const slash = tail.indexOf("/");
  if (slash >= 0 && slash < tail.length - 1) return `\u2026${tail.slice(slash)}`;
  return `\u2026${tail}`;
}

function encodeRefLineToken(value: string): string {
  if (AGENT_REF_BARE_VAL_RE.test(value)) return value;
  return JSON.stringify(value);
}

function sanitizeRefNameBrackets(value: string): string {
  return value.includes("[") || value.includes("]")
    ? value.replace(/\[/g, "(").replace(/\]/g, ")")
    : value;
}

/**
 * Formats a strictly single-line, bracket-delimited, shell-safe, human- and
 * machine-readable logfmt agent/terminal reference matching Go's
 * `formatAgentRefLine` (`internal/frontdoor/testdata/agent_ref_line.golden.json`).
 * An omitted `realm=` field implies `realm=local` (same-realm local default).
 */
export function formatAgentRefLine(fields: AgentRefLineFields): string {
  const rawHandle = sanitizeRefLineValue(fields.handle);
  const handle = validAgentHandle(rawHandle) ? rawHandle : "";
  const realm = sanitizeRefLineValue(fields.realm);
  const kind = canonicalAgentKind(sanitizeRefLineValue(fields.kind));
  const isAgent = handle !== "" || kind !== "";

  let role = "";
  if (isAgent && fields.role) {
    const r = fields.role.trim().toLowerCase();
    if (r === "subagent" || r === "worker" || r === "ephemeral") role = r;
  }
  // Rewrite brackets BEFORE sanitizeRefLineValue so hostile "$[id]" is
  // neutralized to "$ (id)" instead of re-creating shell substitution.
  const name = truncateRefRunes(sanitizeRefLineValue(sanitizeRefNameBrackets(fields.name ?? "")), AGENT_REF_NAME_MAX_RUNES, true);
  const tmuxKey = fields.tmuxIsLast ? "last_tmux" : "tmux";
  const tmuxVal = truncateRefRunes(sanitizeRefLineValue(fields.tmux), AGENT_REF_TMUX_MAX_RUNES, true);
  const serverVal = handle === "" ? sanitizeRefLineValue(fields.server) : "";
  const showRealm = realm !== "" && serverVal === "" && (Boolean(fields.crossRealm) || realm !== "local");
  const sidVal = isAgent && fields.sid && AGENT_REF_SAFE_SID_RE.test(fields.sid) ? fields.sid : "";
  const cwdVal = handle === "" ? truncateRefCWD(sanitizeRefLineValue(fields.cwd), AGENT_REF_CWD_MAX_RUNES) : "";
  let metadataJSONPath = "";
  let describeCmd = "";
  let expiresDate = "";
  if (handle !== "") {
    const jp = sanitizeRefLineValue(fields.jsonPath);
    if (jp) metadataJSONPath = jp;
    if (fields.crossRealm) {
      const ed = sanitizeRefLineValue(fields.expiresDate);
      if (AGENT_REF_DATE_RE.test(ed)) expiresDate = ed;
    } else {
      const dc = sanitizeRefLineValue(fields.describeCmd);
      describeCmd = dc || `persea-terminal agent describe ${handle} --json`;
    }
  }

  const build = (
    includeRole: boolean,
    includeName: boolean,
    includeCWD: boolean,
    includeSID: boolean,
    useJSON: boolean,
  ): string => {
    const parts: string[] = [];
    const add = (k: string, v: string): void => {
      if (!v) return;
      parts.push(`${k}=${encodeRefLineToken(v)}`);
    };
    if (tmuxVal) add(tmuxKey, tmuxVal);
    if (kind) add("agent", kind);
    if (showRealm) add("realm", realm);
    if (includeRole && role) add("role", role);
    if (includeName && name) add("name", name);
    if (serverVal) add("server", serverVal);
    if (includeSID && sidVal) add("sid", sidVal);
    if (includeCWD && cwdVal) add("cwd", cwdVal);
    if (handle) add("handle", handle);
    if (fields.crossRealm && handle) {
      if (useJSON && metadataJSONPath) {
        add("metadata_json", metadataJSONPath);
        if (expiresDate) add("expires", expiresDate);
      } else {
        add("lookup", "source_realm_only");
      }
    } else if (handle) {
      if (useJSON && metadataJSONPath) add("metadata_json", metadataJSONPath);
      else if (describeCmd) add("describe", describeCmd);
    }
    return parts.length === 0 ? "" : `[${parts.join(" ")}]`;
  };

  // Progressive drop order under the 512-rune budget.
  // tmux, agent, realm, and handle are never dropped; metadata_json is never truncated.
  const steps: ReadonlyArray<readonly [boolean, boolean, boolean, boolean, boolean]> = [
    [true, true, true, true, true],
    [true, true, false, true, true],
    [true, false, false, true, true],
    [false, false, false, true, true],
    [false, false, false, false, true],
    [true, true, false, true, false],
    [true, false, false, true, false],
    [false, false, false, true, false],
    [false, false, false, false, false],
  ];
  let line = "";
  for (const [r, n, c, s, j] of steps) {
    line = build(r, n, c, s, j);
    if (Array.from(line).length <= AGENT_REF_LINE_MAX_RUNES) return line;
  }
  return line;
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
 * Formats a strictly 1-line fallback reference with ZERO base64 blobs and ZERO
 * multi-line boilerplate.
 */
export function formatAgentHandoffBlock(
  session: AgentReferableSession,
  _workspaces: readonly string[] = [],
  opts?: Readonly<{ showServer?: boolean; omitCwd?: boolean; crossRealm?: boolean }>,
): string {
  if (session.agent?.handle && validAgentHandle(session.agent.handle)) {
    return formatAgentRefLine({
      handle: session.agent.handle,
      realm: session.realm,
      kind: session.agent.kind,
      ...(session.agent.role ? { role: session.agent.role } : {}),
      ...(session.agent.alias ? { name: session.agent.alias } : {}),
      tmux: session.name,
      ...(session.agent.id ? { sid: session.agent.id } : {}),
      ...(opts?.crossRealm ? { crossRealm: true } : { describeCmd: `persea-terminal agent describe ${session.agent.handle} --json` }),
    });
  }
  const termAlias = session.aliases[0]?.displayAlias || undefined;
  const serverVal = opts?.showServer ? `${session.realm}/${session.server}` : undefined;
  const cwdVal = opts?.omitCwd ? undefined : (session.agent?.launchCwd || session.panePath);
  if (session.agent) {
    return formatAgentRefLine({
      realm: session.realm,
      kind: session.agent.kind,
      ...(session.agent.role ? { role: session.agent.role } : {}),
      ...(termAlias && termAlias !== session.name ? { name: termAlias } : {}),
      tmux: session.name,
      ...(serverVal ? { server: serverVal } : {}),
      ...(session.agent.id ? { sid: session.agent.id } : {}),
      ...(cwdVal ? { cwd: cwdVal } : {}),
      ...(opts?.crossRealm ? { crossRealm: true } : {}),
    });
  }
  return formatAgentRefLine({
    realm: session.realm,
    ...(termAlias && termAlias !== session.name ? { name: termAlias } : {}),
    tmux: session.name,
    ...(serverVal ? { server: serverVal } : {}),
    ...(cwdVal ? { cwd: cwdVal } : {}),
    ...(opts?.crossRealm ? { crossRealm: true } : {}),
  });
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
    if (session.agent.lineage?.parentHandle || session.agent.lineage?.parentAgentId) {
      const rel = session.agent.lineage.kind === "spawn" ? "Spawned from" : session.agent.lineage.kind === "continuation" ? "Continued from" : "Forked from";
      const parentDesc = session.agent.lineage.parentLabel
        ? (session.agent.lineage.parentHandle ? `${session.agent.lineage.parentLabel} (${session.agent.lineage.parentHandle})` : session.agent.lineage.parentLabel)
        : (session.agent.lineage.parentHandle ?? shortAgentID(session.agent.lineage.parentAgentId, 12));
      parts.push(`${rel}: ${parentDesc}`);
    }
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

export const FORK_SUPPORTED_PROVIDERS = Object.freeze(["codex", "claude"] as const);
export type ForkSupportedProvider = (typeof FORK_SUPPORTED_PROVIDERS)[number];

const FORK_UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const FORK_PREFIX_TOKEN_RE = /^[A-Za-z0-9._/@:+=-]+$/;
// Per-provider allowlist of benign non-permission CLI flags permitted inside a
// custom fork command prefix. Note: `-p` and `-c` are Codex profile/config
// value flags, whereas in Claude Code they mean `--print`/`--continue`, so
// each provider gets its own exact allowlist.
const FORK_VALUE_FLAGS_BY_PROVIDER: Readonly<Record<ForkSupportedProvider, ReadonlySet<string>>> = Object.freeze({
  codex: new Set(["--model", "-m", "--profile", "-p", "--config", "-c"]),
  claude: new Set(["--model", "-m", "--effort", "--agent"]),
});
const FORK_BOOL_FLAGS_BY_PROVIDER: Readonly<Record<ForkSupportedProvider, ReadonlySet<string>>> = Object.freeze({
  codex: new Set<string>(),
  claude: new Set(["--verbose", "-v"]),
});
export const EPHEMERAL_LAUNCH_PROVIDERS = Object.freeze(["claude", "codex", "antigravity", "cursor", "grok-build", "opencode"] as const);
export type EphemeralLaunchProvider = (typeof EPHEMERAL_LAUNCH_PROVIDERS)[number];

export const DEFAULT_LAUNCH_COMMAND_BY_PROVIDER: Readonly<Record<EphemeralLaunchProvider, string>> = Object.freeze({
  claude: "claude",
  codex: "codex",
  antigravity: "agy",
  cursor: "cursor-agent",
  "grok-build": "grok-build",
  opencode: "opencode",
});

export const LAUNCH_COMMAND_MAX_LEN = 64;
const LAUNCH_COMMAND_WORD_RE = /^(?:[A-Za-z0-9][A-Za-z0-9_./-]{0,63}|\/[A-Za-z0-9_./-]{1,63})$/;

export type LaunchCommandValidation =
  | Readonly<{ ok: true; value: string }>
  | Readonly<{ ok: false; reason: string }>;

/**
 * Validates an operator-configured launch command: one word, which may be a
 * shell alias, a program name or a path (e.g. "my-claude" or
 * "/usr/local/bin/claude"). Options belong inside the alias. The front door
 * applies the same law; internal/frontdoor/testdata/agent_command_law.json
 * holds the shared cases.
 */
export function validateLaunchCommandWord(raw: string): LaunchCommandValidation {
  const trimmed = raw.trim();
  if (trimmed === "") return Object.freeze({ ok: true, value: "" });
  if (trimmed.length > LAUNCH_COMMAND_MAX_LEN) {
    return Object.freeze({ ok: false, reason: `Launch command must be ${LAUNCH_COMMAND_MAX_LEN} characters or fewer.` });
  }
  if (/\s/.test(trimmed)) {
    return Object.freeze({ ok: false, reason: "Launch command must be a single command word. Put options in a shell alias." });
  }
  if (!LAUNCH_COMMAND_WORD_RE.test(trimmed)) {
    return Object.freeze({ ok: false, reason: "Launch command may only contain letters, digits, '.', '_', '/', or '-' and must not start with '-'." });
  }
  return Object.freeze({ ok: true, value: trimmed });
}

export type BasedOnPastAgentCommandResult =
  | Readonly<{ ok: true; command: string }>
  | Readonly<{ ok: false; reason: string }>;

/**
 * Builds a shell-safe staged command for launching a fresh agent in a past
 * agent's recorded launch directory (staged in Composer for operator review).
 */
export function buildBasedOnPastAgentCommand(opts: Readonly<{
  provider: EphemeralLaunchProvider;
  launchCwd?: string;
  commandWord?: string;
}>): BasedOnPastAgentCommandResult {
  const cwd = opts.launchCwd?.trim() ?? "";
  if (!cwd) return Object.freeze({ ok: false, reason: "Launch requires a recorded launch directory." });
  if (!cwd.startsWith("/") || cwd.length >= FORK_LAUNCH_CWD_MAX_LEN || /[\x00-\x1f\x7f]/.test(cwd)) {
    return Object.freeze({ ok: false, reason: "Launch directory is unavailable or may be truncated." });
  }
  const checked = validateLaunchCommandWord(opts.commandWord ?? "");
  if (!checked.ok) return checked;
  const cmd = checked.value || DEFAULT_LAUNCH_COMMAND_BY_PROVIDER[opts.provider];
  const quotedCwd = `'${cwd.replace(/'/g, "'\\''")}'`;
  return Object.freeze({ ok: true, command: `cd -- ${quotedCwd} && ${cmd}` });
}

export const FORK_LAUNCH_CWD_MAX_LEN = 256;
export const FORK_COMMAND_PREFIX_MAX_LEN = 64;

export function isForkSupportedProvider(kind: string): kind is ForkSupportedProvider {
  const canonical = canonicalAgentKind(kind);
  return canonical === "codex" || canonical === "claude";
}

export type ForkPrefixValidation =
  | Readonly<{ ok: true; value: string }>
  | Readonly<{ ok: false; reason: string }>;

/**
 * Validates an optional user-configured CLI prefix for staged fork commands
 * (e.g. "codex --profile review", "claude --model=opus").
 * Rejects shell metacharacters, quotes, newlines, and non-allowlisted flags.
 */
export function validateForkCommandPrefix(raw: string, provider?: ForkSupportedProvider): ForkPrefixValidation {
  const trimmed = raw.trim();
  if (trimmed === "") return Object.freeze({ ok: true, value: "" });
  if (trimmed.length > FORK_COMMAND_PREFIX_MAX_LEN) {
    return Object.freeze({ ok: false, reason: `Command prefix must be ${FORK_COMMAND_PREFIX_MAX_LEN} characters or fewer.` });
  }
  if (/[\x00-\x1f\x7f;|&$`<>(){}'\"\\]/.test(trimmed)) {
    return Object.freeze({ ok: false, reason: "Command prefix cannot contain shell metacharacters or quotes." });
  }
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length === 0 || tokens.length > 4) {
    return Object.freeze({ ok: false, reason: "Command prefix may have at most 4 whitespace-separated tokens." });
  }
  if (tokens[0]!.startsWith("-")) {
    return Object.freeze({ ok: false, reason: "Command prefix must start with an executable name or path." });
  }
  const allowedValueFlags = provider
    ? FORK_VALUE_FLAGS_BY_PROVIDER[provider]
    : new Set(["--model", "-m", "--profile", "--config", "--effort", "--agent"]);
  const allowedBoolFlags = provider
    ? FORK_BOOL_FLAGS_BY_PROVIDER[provider]
    : new Set(["--verbose", "-v"]);
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i]!;
    if (!FORK_PREFIX_TOKEN_RE.test(tok)) {
      return Object.freeze({ ok: false, reason: `Unsupported token "${tok}" in command prefix.` });
    }
    if (i === 0) continue;
    const eqIdx = tok.indexOf("=");
    if (eqIdx > 0 && tok.startsWith("-")) {
      const flag = tok.slice(0, eqIdx).toLowerCase();
      const val = tok.slice(eqIdx + 1);
      if (!allowedValueFlags.has(flag) || !val) {
        return Object.freeze({ ok: false, reason: `Flag "${flag}" is not allowed in fork command prefix.` });
      }
      continue;
    }
    if (tok.startsWith("-")) {
      const lower = tok.toLowerCase();
      if (allowedBoolFlags.has(lower)) continue;
      if (allowedValueFlags.has(lower)) {
        const nextTok = tokens[i + 1];
        if (!nextTok || nextTok.startsWith("-") || !FORK_PREFIX_TOKEN_RE.test(nextTok)) {
          return Object.freeze({ ok: false, reason: `Flag "${tok}" requires a plain value.` });
        }
        i += 1;
        continue;
      }
      return Object.freeze({ ok: false, reason: `Flag "${tok}" is not allowed in fork command prefix.` });
    }
    return Object.freeze({ ok: false, reason: `Unexpected positional argument "${tok}" in command prefix.` });
  }
  return Object.freeze({ ok: true, value: tokens.join(" ") });
}

export type SafeAgentForkCommandResult =
  | Readonly<{ ok: true; command: string; provider: ForkSupportedProvider }>
  | Readonly<{ ok: false; reason: string }>;

/**
 * Builds a shell-safe, review-before-running fork command for Codex or Claude Code.
 * Always requires a strict UUID agent session ID and an untruncated absolute
 * launch directory (<256 chars, POSIX single-quoted). Never auto-executes.
 */
export function buildSafeAgentForkCommand(opts: Readonly<{
  providerKind: string;
  agentId?: string;
  launchCwd?: string;
  customPrefix?: string;
}>): SafeAgentForkCommandResult {
  const canonical = canonicalAgentKind(opts.providerKind);
  if (canonical !== "codex" && canonical !== "claude") {
    return Object.freeze({ ok: false, reason: "Fork command staging is supported for Codex and Claude Code only." });
  }
  const id = (opts.agentId ?? "").trim();
  if (!FORK_UUID_RE.test(id)) {
    return Object.freeze({ ok: false, reason: "Fork requires a valid UUID session ID from this agent." });
  }
  const cwd = opts.launchCwd ?? "";
  if (!cwd || !cwd.startsWith("/")) {
    return Object.freeze({ ok: false, reason: "Original launch directory is unavailable for this agent." });
  }
  if (cwd.length >= FORK_LAUNCH_CWD_MAX_LEN) {
    return Object.freeze({ ok: false, reason: "Launch directory path may be truncated (256+ chars); fork manually." });
  }
  if (/[\x00-\x1f\x7f]/.test(cwd)) {
    return Object.freeze({ ok: false, reason: "Launch directory contains unsupported control characters." });
  }
  const prefixCheck = validateForkCommandPrefix(opts.customPrefix ?? "", canonical);
  if (!prefixCheck.ok) {
    return Object.freeze({ ok: false, reason: prefixCheck.reason });
  }
  const prefix = prefixCheck.value || canonical;
  const quotedCwd = `'${cwd.replace(/'/g, "'\\''")}'`;
  const command = canonical === "codex"
    ? `cd -- ${quotedCwd} && ${prefix} fork ${id}`
    : `cd -- ${quotedCwd} && ${prefix} --resume ${id} --fork-session`;
  return Object.freeze({ ok: true, command, provider: canonical });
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
    if (session.agent.lineage?.parentHandle) haystacks.push(session.agent.lineage.parentHandle);
    if (session.agent.lineage?.parentLabel) haystacks.push(session.agent.lineage.parentLabel);
    if (session.agent.lineage?.parentAgentId) haystacks.push(session.agent.lineage.parentAgentId);
  }
  haystacks.push(...workspaces);
  return haystacks.some((value) => value.toLowerCase().includes(normalized));
}
