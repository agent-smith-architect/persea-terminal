import {
  BUILTIN_AGENT_PROVIDERS,
  agentProviderDescriptor,
  buildAgentDescriptorJSON,
  canonicalAgentKind,
  encodePerseaSessionRef,
  formatAgentHandoffBlock,
  formatAgentTooltip,
  parseAgentOccupant,
  presentAgentState,
  sessionMatchesAgentSearch,
  type AgentReferableSession,
} from "../src/agent_catalog";
import {
  DEFAULT_AGENT_PREFERENCES,
  isAgentOccupantEnabled,
  isAgentProviderEnabled,
  isAgentVisibleInAgentsView,
  knownAgentProviderKinds,
  readAgentPreferences,
  setAgentProviderEnabled,
  writeAgentPreferences,
} from "../src/agent_preferences";

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

function equal<T>(actual: T, expected: T, message?: string): void {
  if (actual !== expected) {
    throw new Error(`${message ? `${message}: ` : ""}expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

// 1. Extensible built-in + custom future harness provider catalog + prototype safety.
{
  equal(BUILTIN_AGENT_PROVIDERS.length, 7, "includes built-in harnesses");
  equal(canonicalAgentKind("agy"), "antigravity");
  equal(canonicalAgentKind("grokbuild"), "grok-build");
  equal(agentProviderDescriptor("antigravity").monogram, "AG");
  equal(agentProviderDescriptor("opencode").monogram, "OC");
  equal(agentProviderDescriptor("persea").monogram, "PS");

  // Prototype-colliding valid slugs MUST NOT crash parsing, prefs, or descriptor lookup.
  for (const hostile of ["constructor", "tostring", "valueof", "hasownproperty", "__proto__"]) {
    const parsed = parseAgentOccupant({ kind: hostile, presence: "reported", state: "idle" });
    if (hostile === "__proto__") {
      equal(parsed, undefined, "leading underscore rejected by slug grammar");
      continue;
    }
    assert(parsed !== undefined, `${hostile} must parse safely`);
    equal(parsed!.kind, hostile);
    equal(isAgentOccupantEnabled(parsed, DEFAULT_AGENT_PREFERENCES), true);
    const desc = agentProviderDescriptor(parsed!.kind);
    assert(desc.monogram.length === 2, `${hostile} descriptor monogram`);
  }

  const custom = agentProviderDescriptor("future-swarm_v2");
  equal(custom.builtIn, false);
  equal(custom.label, "Future Swarm V2");
  equal(custom.monogram, "FS");
  assert(knownAgentProviderKinds(["future-swarm_v2", "agy"]).includes("future-swarm_v2"), "dynamic provider included");
}

// 2. Strict parsing + honest freshness decay (attention NEVER decays; working respects live output).
{
  const parsed = parseAgentOccupant({
    kind: "agy",
    id: "00000000-0000-4000-8000-000000000001",
    role: "subagent",
    state: "working",
    presence: "reported",
    launch_cwd: "/workspace/example-app",
    title: "Parser refactor",
    reported_at: 1_790_000_000,
  });
  assert(parsed !== undefined, "valid occupant parses");
  equal(parsed!.kind, "antigravity");
  equal(parsed!.wireKind, "agy", "preserves exact broker wire kind for references");
  equal(parsed!.role, "subagent");
  equal(presentAgentState(parsed!, 1_790_000_030 * 1000).label, "Working");
  // After 20 minutes with NO recent output, working decays to Present.
  equal(presentAgentState(parsed!, (1_790_000_000 + 20 * 60) * 1000).label, "Present");
  // After 20 minutes WITH recent terminal output, working stays Working!
  equal(presentAgentState(parsed!, (1_790_000_000 + 20 * 60) * 1000, 1_790_000_000 + 19 * 60).label, "Working");

  // Attention NEVER decays after 15+ minutes.
  const waiting = parseAgentOccupant({
    kind: "claude",
    id: "00000000-0000-4000-8000-000000000002",
    state: "attention",
    presence: "reported",
    reported_at: 1_790_000_000,
  })!;
  equal(presentAgentState(waiting, (1_790_000_000 + 90 * 60) * 1000).label, "Needs attention");

  // Invalid payloads rejected.
  equal(parseAgentOccupant({ kind: "../evil", presence: "reported" }), undefined);
  equal(parseAgentOccupant({ kind: "codex", presence: "bogus" }), undefined);
  equal(parseAgentOccupant({ kind: "codex", presence: "reported", id: "has spaces" }), undefined);
}

// 3. Incarnation-pinned reference (shell-safe, preserves wireKind), handoff block, JSON descriptor, tooltip & search.
{
  const session: AgentReferableSession = {
    realm: "local",
    server: "default",
    sessionId: "$22",
    name: "dev 1; $(id)",
    draftScope: JSON.stringify(["local", "default", "socket_name", "default", "boot-1", "$22", 1000, 5601, 999999, 1700000000]),
    aliases: [{ displayAlias: "Backend API" }],
    paneCommand: "agy",
    panePath: "/workspace/example-app/sub",
    note: "Migration `check` $(noop)",
    agent: {
      kind: "antigravity",
      wireKind: "agy",
      id: "00000000-0000-4000-8000-000000000001",
      state: "idle",
      presence: "reported",
      launchCwd: "/workspace/example-app",
      title: "Fix `backtick` $(subshell)",
      reportedAt: 1_790_000_000,
    },
  };
  const ref = encodePerseaSessionRef(session);
  assert(ref && ref.startsWith("persea:v1:"), "encodes persea:v1 reference");
  const decodedPayload = JSON.parse(atob(ref!.slice("persea:v1:".length).replace(/-/g, "+").replace(/_/g, "/"))) as Record<string, unknown>;
  equal(decodedPayload.agent_kind, "agy", "reference preserves wireKind so Go validation matches");

  const handoff = formatAgentHandoffBlock(session, ["Backend", "Release"]);
  assert(handoff.includes(`Lookup: persea-terminal agent describe ${ref} --json`), "handoff uses pinned describe ref");
  assert(handoff.includes(`Read output: persea-terminal agent read ${ref} --lines 80`), "handoff uses incarnation-pinned read ref (no raw name)");
  assert(!handoff.includes("$(subshell)") && !handoff.includes("`backtick`"), "shell metacharacters neutralized in handoff");

  const jsonDesc = JSON.parse(buildAgentDescriptorJSON(session, ["Backend"])) as Record<string, unknown>;
  equal(jsonDesc.reference, ref);
  equal(jsonDesc.snapshot_command, `persea-terminal agent read ${ref} --lines 80`);
  assert(Array.isArray(jsonDesc.workspaces) && (jsonDesc.workspaces as string[])[0] === "Backend", "JSON descriptor workspaces");

  const tip = formatAgentTooltip(session, ["Backend"], 1_790_000_060 * 1000);
  assert(tip.includes("Antigravity") && tip.includes("Launch dir:") && tip.includes("Pane dir:") && tip.includes("Workspaces: Backend"), "rich tooltip includes launch+pane dirs and workspaces");

  assert(sessionMatchesAgentSearch(session, "00000000-0000", ["Backend"]), "search matches conversation ID");
  assert(sessionMatchesAgentSearch(session, "example-app", ["Backend"]), "search matches launch_cwd");
  assert(sessionMatchesAgentSearch(session, "antigravity", ["Backend"]), "search matches provider");
  assert(sessionMatchesAgentSearch(session, "release", ["Release"]), "search matches workspace name");
}

// 4. Preferences persistence, defaults, per-provider toggle, sub-agent noise filter.
{
  const map = new Map<string, string>();
  const store = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
  };
  const def = readAgentPreferences(store);
  equal(def.enabled, true, "enabled by default");
  equal(def.defaultDashboardToAgents, false);
  equal(def.showSubagents, true);
  equal(isAgentProviderEnabled("antigravity", def), true);
  equal(isAgentProviderEnabled("opencode", def), true);
  equal(isAgentProviderEnabled("persea", def), true);

  const disabledCodex = writeAgentPreferences(setAgentProviderEnabled(def, "codex", false), store);
  equal(isAgentProviderEnabled("codex", disabledCodex), false);
  equal(isAgentProviderEnabled("claude", disabledCodex), true);
  const reread = readAgentPreferences(store);
  equal(isAgentProviderEnabled("codex", reread), false, "persisted disabled provider");

  const hideSub = writeAgentPreferences({ ...DEFAULT_AGENT_PREFERENCES, showSubagents: false }, store);
  equal(isAgentVisibleInAgentsView({ kind: "codex", role: "subagent", state: "working", presence: "reported" }, hideSub), false);
  equal(isAgentVisibleInAgentsView({ kind: "codex", state: "working", presence: "reported" }, hideSub), true);
}

console.log("agent_catalog & agent_preferences unit tests PASS");
