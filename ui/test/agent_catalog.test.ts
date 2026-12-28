declare function require(name: string): unknown;
const fs = require("node:fs") as { readFileSync(file: string, encoding: "utf8"): string };
const path = require("node:path") as { join(...parts: string[]): string };
const nodeProcess = require("node:process") as { cwd(): string };
import {
  BUILTIN_AGENT_PROVIDERS,
  DEFAULT_LAUNCH_COMMAND_BY_PROVIDER,
  EPHEMERAL_LAUNCH_PROVIDERS,
  FORK_SUPPORTED_PROVIDERS,
  agentDisplayTitle,
  agentProviderDescriptor,
  buildAgentDescriptorJSON,
  buildBasedOnPastAgentCommand,
  buildSafeAgentForkCommand,
  canonicalAgentKind,
  effectiveLiveAgentActivity,
  encodePerseaSessionRef,
  folderBasenameFromPath,
  formatAgentHandoffBlock,
  formatAgentRefLine,
  formatAgentTime,
  formatAgentTooltip,
  isAgentPathCopyable,
  isForkSupportedProvider,
  normalizeComparablePath,
  parseAgentOccupant,
  pathsDiffer,
  presentAgentState,
  sessionMatchesAgentSearch,
  validAgentHandle,
  validateForkCommandPrefix,
  validateLaunchCommandWord,
  type AgentReferableSession,
} from "../src/agent_catalog";
import {
  DEFAULT_AGENT_PREFERENCES,
  effectiveAgentForkPrefix,
  effectiveAgentLaunchCommand,
  isAgentOccupantEnabled,
  isAgentProviderEnabled,
  isAgentVisibleInAgentsView,
  knownAgentProviderKinds,
  readAgentPreferences,
  setAgentForkCommandPrefix,
  setAgentLaunchCommand,
  setAgentProviderEnabled,
  writeAgentPreferences,
} from "../src/agent_preferences";

function assert(condition: unknown, message: string): asserts condition {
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
  equal(agentProviderDescriptor("claude").monogram, "CC");
  equal(agentProviderDescriptor("opencode").monogram, "OC");
  equal(agentProviderDescriptor("persea").monogram, "PS");
  equal(validAgentHandle("ag_k7v2aaab"), true);
  equal(validAgentHandle("ag_bad"), false);
  equal(validAgentHandle("persea:v1:abc"), false);

  // Title precedence, launchCwd automatic fallback, and compact time thresholds.
  equal(agentDisplayTitle({ alias: "Registry", title: "Raw", providerKind: "claude", launchCwd: "/workspace/api", terminalName: "term-a" }), "Registry");
  equal(agentDisplayTitle({ title: "Raw", providerKind: "claude", launchCwd: "/workspace/api", terminalName: "term-a" }), "Raw");
  equal(agentDisplayTitle({ providerKind: "claude", launchCwd: "/workspace/api/", terminalName: "term-a" }), "Claude Code · api");
  equal(agentDisplayTitle({ providerKind: "claude", launchCwd: "/workspace/api", branch: "feat/auth", terminalName: "term-a" }), "Claude Code · api (feat/auth)");
  equal(agentDisplayTitle({ providerKind: "claude", terminalName: "term-a" }), "Claude Code in term-a");
  equal(folderBasenameFromPath("/workspace/team/backend-api/"), "backend-api");
  equal(folderBasenameFromPath("/"), "");
  equal(DEFAULT_AGENT_PREFERENCES.browserNotifications, false, "browserNotifications must default to opt-in false");
  const nowSec = 1_790_000_000;
  equal(formatAgentTime(nowSec - 20, nowSec * 1000), "now");
  equal(formatAgentTime(nowSec - 50, nowSec * 1000), "now", "45-59s must never produce 0m ago");
  equal(formatAgentTime(nowSec - 60, nowSec * 1000), "1m ago");
  equal(formatAgentTime(nowSec - 12 * 60, nowSec * 1000), "12m ago");
  equal(formatAgentTime(nowSec - 3 * 3600, nowSec * 1000), "3h ago");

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
    handle: "ag_k7v2aaab",
    alias: "Parser lead",
    first_seen_at: 1_789_999_000,
    last_active_at: 1_790_000_000,
    revision: 3,
  });
  assert(parsed !== undefined, "valid occupant parses");
  equal(parsed!.kind, "antigravity");
  equal(parsed!.wireKind, "agy", "preserves exact broker wire kind for references");
  equal(parsed!.role, "subagent");
  equal(parsed!.handle, "ag_k7v2aaab", "parses short registry handle");
  equal(parsed!.alias, "Parser lead", "parses custom agent alias");
  equal(parsed!.revision, 3, "parses registry revision");
  equal(presentAgentState(parsed!, 1_790_000_030 * 1000).label, "Working");
  // After 20 minutes with NO recent output, working decays to Present.
  equal(presentAgentState(parsed!, (1_790_000_000 + 20 * 60) * 1000).label, "Present");
  // After 20 minutes WITH recent terminal output, working stays Working!
  equal(presentAgentState(parsed!, (1_790_000_000 + 20 * 60) * 1000, 1_790_000_000 + 19 * 60).label, "Working");
  // effectiveLiveAgentActivity picks newest valid timestamp across lastActiveAt, reportedAt, and outputActivity (clamping future skew).
  equal(effectiveLiveAgentActivity(parsed!, 1_790_000_120, 1_790_000_200 * 1000), 1_790_000_120);
  equal(effectiveLiveAgentActivity({ lastActiveAt: 1_790_000_180, reportedAt: 1_790_000_050 }, 1_790_000_100, 1_790_000_200 * 1000), 1_790_000_180);
  equal(effectiveLiveAgentActivity({ lastActiveAt: 1_790_999_999, reportedAt: 1_790_000_050 }, undefined, 1_790_000_200 * 1000), 1_790_000_050);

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
      handle: "ag_k7v2aaab",
      alias: "Fix `backtick` $(subshell)",
      state: "idle",
      presence: "reported",
      launchCwd: "/workspace/example-app",
      title: "Fix `backtick` $(subshell)",
      reportedAt: 1_790_000_000,
      firstSeenAt: 1_789_999_000,
      lastActiveAt: 1_790_000_000,
      revision: 2,
    },
  };
  const ref = encodePerseaSessionRef(session);
  assert(ref && ref.startsWith("persea:v1:"), "legacy persea:v1 encoder remains valid");
  const decodedPayload = JSON.parse(atob(ref!.slice("persea:v1:".length).replace(/-/g, "+").replace(/_/g, "/"))) as Record<string, unknown>;
  equal(decodedPayload.agent_kind, "agy", "reference preserves wireKind so Go validation matches");

  const handoff = formatAgentHandoffBlock(session, ["Backend", "Release"]);
  assert(!handoff.includes("\n") && !handoff.includes("\r"), "handoff must be strictly 1 line");
  assert(!handoff.includes("persea:v1:"), "handoff must NEVER emit ugly base64 persea:v1 blobs");
  assert(handoff.startsWith('[tmux="dev 1; $ (id)" agent=antigravity ') && handoff.endsWith("]"), `unexpected 1-line handoff: ${handoff}`);
  assert(handoff.includes('handle=ag_k7v2aaab describe="persea-terminal agent describe ag_k7v2aaab --json"'), "handoff uses crisp short handle describe command");
  assert(!handoff.includes("realm=local"), "same-realm local handoff must omit redundant realm=local");
  assert(!handoff.includes("$(subshell)") && !handoff.includes("`backtick`"), "shell metacharacters neutralized in handoff");

  // Cross-realm fallbacks (both registered and handle-less) must keep realm= and omit cwd=.
  const crossReg = formatAgentHandoffBlock(session, [], { crossRealm: true, omitCwd: true });
  assert(crossReg.includes("realm=local") && crossReg.includes("lookup=source_realm_only") && !crossReg.includes("describe=") && !crossReg.includes("cwd="), `cross-realm registered fallback wrong: ${crossReg}`);
  const { handle: _h, ...unregAgent } = session.agent!;
  const crossUnreg = formatAgentHandoffBlock({ ...session, agent: unregAgent }, [], { crossRealm: true, omitCwd: true });
  assert(crossUnreg.includes("realm=local") && !crossUnreg.includes("cwd="), `cross-realm handle-less fallback wrong: ${crossUnreg}`);

  // Cross-language golden parity with Go formatAgentRefLine.
  const goldenPath = path.join(nodeProcess.cwd(), "..", "internal", "frontdoor", "testdata", "agent_ref_line.golden.json");
  const goldenCases = JSON.parse(fs.readFileSync(goldenPath, "utf8")) as Array<{
    name: string;
    input: {
      handle?: string;
      realm?: string;
      kind?: string;
      role?: string;
      name?: string;
      tmux?: string;
      tmux_is_last?: boolean;
      server?: string;
      sid?: string;
      json_path?: string;
      expires_date?: string;
      cross_realm?: boolean;
      describe_cmd?: string;
      cwd?: string;
    };
    expected: string;
  }>;
  assert(goldenCases.length >= 21, "all 21 golden vectors loaded");
  for (const tc of goldenCases) {
    const actual = formatAgentRefLine({
      ...(tc.input.handle !== undefined ? { handle: tc.input.handle } : {}),
      ...(tc.input.realm !== undefined ? { realm: tc.input.realm } : {}),
      ...(tc.input.kind !== undefined ? { kind: tc.input.kind } : {}),
      ...(tc.input.role !== undefined ? { role: tc.input.role } : {}),
      ...(tc.input.name !== undefined ? { name: tc.input.name } : {}),
      ...(tc.input.tmux !== undefined ? { tmux: tc.input.tmux } : {}),
      ...(tc.input.tmux_is_last !== undefined ? { tmuxIsLast: tc.input.tmux_is_last } : {}),
      ...(tc.input.server !== undefined ? { server: tc.input.server } : {}),
      ...(tc.input.sid !== undefined ? { sid: tc.input.sid } : {}),
      ...(tc.input.json_path !== undefined ? { jsonPath: tc.input.json_path } : {}),
      ...(tc.input.expires_date !== undefined ? { expiresDate: tc.input.expires_date } : {}),
      ...(tc.input.cross_realm !== undefined ? { crossRealm: tc.input.cross_realm } : {}),
      ...(tc.input.describe_cmd !== undefined ? { describeCmd: tc.input.describe_cmd } : {}),
      ...(tc.input.cwd !== undefined ? { cwd: tc.input.cwd } : {}),
    });
    equal(actual, tc.expected, `golden vector ${tc.name}`);
  }

  // Parse lineage fields on live occupant + match parent in search.
  const withLineage = parseAgentOccupant({
    kind: "codex",
    id: "01a2991c-0001-7000-8000-000000000001",
    presence: "reported",
    state: "working",
    handle: "ag_k7v2aaac",
    lineage: {
      parent_handle: "ag_k7v2aaab",
      parent_label: "API Lead",
      kind: "fork",
      source: "auto",
    },
  });
  assert(withLineage?.lineage?.parentHandle === "ag_k7v2aaab" && withLineage?.lineage?.kind === "fork", "parses occupant lineage");
  assert(sessionMatchesAgentSearch({ ...session, agent: withLineage }, "api lead", []), "search matches lineage parent label");

  const jsonDesc = JSON.parse(buildAgentDescriptorJSON(session, ["Backend"])) as Record<string, unknown>;
  equal(jsonDesc.schema, "persea.agent-session/v1");
  equal(jsonDesc.handle, "ag_k7v2aaab");
  equal(jsonDesc.agent_id, "00000000-0000-4000-8000-000000000001");
  equal(jsonDesc.status, "live");
  const cmds = jsonDesc.commands as Record<string, string>;
  equal(cmds.describe, "persea-terminal agent describe ag_k7v2aaab --json");
  equal(cmds.read, undefined, "client-side fallback descriptor must not fabricate agent read command");
  assert(Array.isArray(jsonDesc.current_terminals) && (jsonDesc.current_terminals as Array<Record<string, unknown>>)[0]?.name === session.name, "canonical persea.agent-session/v1 current_terminals");
  assert(!("terminal" in jsonDesc) && !("agent" in jsonDesc), "registered agent JSON must not mix legacy nested terminal/agent fields");

  // Unregistered / plain terminal fallback uses distinct schema identifier.
  const plainDesc = JSON.parse(buildAgentDescriptorJSON({ ...session, agent: undefined }, ["Backend"])) as Record<string, unknown>;
  equal(plainDesc.schema, "persea.terminal-snapshot/v1");
  assert(Array.isArray(plainDesc.workspaces) && (plainDesc.workspaces as string[])[0] === "Backend", "plain terminal snapshot workspaces");

  const tip = formatAgentTooltip(session, ["Backend"], 1_790_000_060 * 1000);
  assert(tip.includes("Antigravity") && tip.includes("Handle: ag_k7v2aaab") && tip.includes("First seen:") && tip.includes("Launch dir:") && tip.includes("Pane dir:") && tip.includes("Workspaces: Backend"), "rich tooltip includes handle, first seen, launch+pane dirs and workspaces");

  assert(sessionMatchesAgentSearch(session, "ag_k7v2aaab", ["Backend"]), "search matches short handle");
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

  // 5. Wave 3B safe fork command builder & custom prefix sanitization.
  equal(FORK_SUPPORTED_PROVIDERS.join(","), "codex,claude");
  equal(isForkSupportedProvider("codex"), true);
  equal(isForkSupportedProvider("claude-code"), true);
  equal(isForkSupportedProvider("antigravity"), false);
  equal(isForkSupportedProvider("opencode"), false);

  const uuid = "11111111-2222-3333-4444-555555555555";
  const codexCmd = buildSafeAgentForkCommand({ providerKind: "codex", agentId: uuid, launchCwd: "/workspace/team/api" });
  assert(codexCmd.ok, "valid codex fork command succeeds");
  equal(codexCmd.command, `cd -- '/workspace/team/api' && codex fork ${uuid}`);

  const claudeCmd = buildSafeAgentForkCommand({ providerKind: "claude-code", agentId: uuid, launchCwd: "/workspace/team/it's here" });
  assert(claudeCmd.ok, "POSIX single-quote escaping in launchCwd succeeds");
  equal(claudeCmd.command, `cd -- '/workspace/team/it'\\''s here' && claude --resume ${uuid} --fork-session`);

  const customPrefCmd = buildSafeAgentForkCommand({
    providerKind: "codex",
    agentId: uuid,
    launchCwd: "/workspace/app",
    customPrefix: "/usr/local/bin/codex --profile fast",
  });
  assert(customPrefCmd.ok, "safe custom prefix allowed");
  equal(customPrefCmd.command, `cd -- '/workspace/app' && /usr/local/bin/codex --profile fast fork ${uuid}`);

  // Rejections: unsupported provider, non-UUID, missing/relative/truncated (>=256) cwd, control chars, shell metachars, unsafe flags.
  equal(buildSafeAgentForkCommand({ providerKind: "antigravity", agentId: uuid, launchCwd: "/workspace/app" }).ok, false, "unsupported provider rejected");
  equal(buildSafeAgentForkCommand({ providerKind: "codex", agentId: "not-a-uuid", launchCwd: "/workspace/app" }).ok, false, "non-UUID agent ID rejected");
  equal(buildSafeAgentForkCommand({ providerKind: "codex", agentId: uuid, launchCwd: "" }).ok, false, "empty cwd rejected");
  equal(buildSafeAgentForkCommand({ providerKind: "codex", agentId: uuid, launchCwd: "relative/dir" }).ok, false, "relative cwd rejected");
  equal(buildSafeAgentForkCommand({ providerKind: "codex", agentId: uuid, launchCwd: `/${"a".repeat(255)}` }).ok, false, "256-char possibly truncated cwd rejected");
  equal(buildSafeAgentForkCommand({ providerKind: "codex", agentId: uuid, launchCwd: "/tmp/bad\nline" }).ok, false, "newline in cwd rejected");
  equal(validateForkCommandPrefix("codex; touch /tmp/x").ok, false, "semicolon injection rejected");
  equal(validateForkCommandPrefix("codex $(id)").ok, false, "subshell injection rejected");
  equal(validateForkCommandPrefix("claude --dangerously-skip-permissions").ok, false, "permission-bypass flag rejected");
  equal(validateForkCommandPrefix("codex --dangerously-bypass-approvals-and-sandbox").ok, false, "codex sandbox-bypass flag rejected by allowlist");
  equal(validateForkCommandPrefix("claude --permission-mode bypassPermissions", "claude").ok, false, "claude permission-mode bypass rejected by allowlist");
  equal(validateForkCommandPrefix("claude -p foo", "claude").ok, false, "claude -p (--print) rejected by per-provider allowlist");
  equal(validateForkCommandPrefix("claude --model=opus", "claude").ok, true, "claude --model=opus accepted");
  equal(validateForkCommandPrefix("codex -c model=gpt-5", "codex").ok, true, "codex -c key=value accepted");
  equal(validateForkCommandPrefix("--flag-first").ok, false, "leading flag without executable rejected");

  const withPrefix = writeAgentPreferences(setAgentForkCommandPrefix(def, "codex", "codex --profile review"), store);
  equal(withPrefix.forkCommandPrefix.codex, "codex --profile review");
  const rereadPref = readAgentPreferences(store);
  equal(rereadPref.forkCommandPrefix.codex, "codex --profile review", "fork prefix persists");
  const rejectedPref = setAgentForkCommandPrefix(rereadPref, "codex", "codex && evil");
  equal(rejectedPref.forkCommandPrefix.codex, undefined, "invalid fork prefix never persisted");

  // 6. First-class CWD helpers (copy safety & trailing-slash normalization).
  equal(normalizeComparablePath("/srv/app///"), "/srv/app");
  equal(normalizeComparablePath("/"), "/");
  equal(pathsDiffer("/srv/app", "/srv/app/"), false, "trailing slash does not count as drift");
  equal(pathsDiffer("/srv/app", "/srv/app/sub"), true, "distinct subdirs count as drift");
  equal(pathsDiffer("/srv/app", ""), false, "missing path does not count as drift");
  equal(isAgentPathCopyable("/srv/app"), true);
  equal(isAgentPathCopyable("/srv/app", true), false, "lossy path must not be copyable");
  equal(isAgentPathCopyable(`/${"a".repeat(255)}`), false, "256-char possibly truncated path must not be copyable");
  equal(isAgentPathCopyable(""), false);

  // 7. Ephemeral agent launcher command word validation, preferences & based-on-past builder.
  equal(EPHEMERAL_LAUNCH_PROVIDERS.join(","), "claude,codex,antigravity,cursor,grok-build,opencode");
  equal(DEFAULT_LAUNCH_COMMAND_BY_PROVIDER.claude, "claude");
  equal(DEFAULT_LAUNCH_COMMAND_BY_PROVIDER.codex, "codex");
  equal(DEFAULT_LAUNCH_COMMAND_BY_PROVIDER.antigravity, "agy");

  const validWord = validateLaunchCommandWord("my-claude");
  assert(validWord.ok && validWord.value === "my-claude", "bare alias my-claude accepted");
  const validPath = validateLaunchCommandWord("/usr/local/bin/codex");
  assert(validPath.ok && validPath.value === "/usr/local/bin/codex", "bare path accepted");
  const blankWord = validateLaunchCommandWord("   ");
  assert(blankWord.ok && blankWord.value === "", "blank resets to default");
  equal(validateLaunchCommandWord("claude --dangerously-skip-permissions").ok, false, "flags rejected in bare command word");
  equal(validateLaunchCommandWord("my-claude; id").ok, false, "shell metachars rejected");
  equal(validateLaunchCommandWord("my-claude\nid").ok, false, "newlines rejected");
  equal(validateLaunchCommandWord("-bad").ok, false, "leading dash rejected");
  equal(validateLaunchCommandWord("a".repeat(65)).ok, false, "over-length command rejected");

  const withLaunch = writeAgentPreferences(
    setAgentLaunchCommand(setAgentLaunchCommand(DEFAULT_AGENT_PREFERENCES, "claude", "my-claude"), "antigravity", "my-agy"),
    store,
  );
  equal(effectiveAgentLaunchCommand(withLaunch, "claude"), "my-claude");
  equal(effectiveAgentLaunchCommand(withLaunch, "codex"), "codex");
  equal(effectiveAgentLaunchCommand(withLaunch, "antigravity"), "my-agy");
  equal(effectiveAgentForkPrefix(withLaunch, "claude"), "my-claude", "fork prefix inherits launchCommand when unset");
  equal(effectiveAgentForkPrefix(withLaunch, "codex"), undefined, "fork prefix stays undefined when both unset");
  const withExplicitFork = setAgentForkCommandPrefix(withLaunch, "claude", "claude --model=opus");
  equal(effectiveAgentForkPrefix(withExplicitFork, "claude"), "claude --model=opus", "explicit forkCommandPrefix overrides launchCommand");
  const rereadLaunch = readAgentPreferences(store);
  equal(rereadLaunch.launchCommand.claude, "my-claude", "launchCommand persists across reloads");
  equal(rereadLaunch.launchCommand.antigravity, "my-agy", "antigravity launchCommand persists across reloads");

  const pastCmd = buildBasedOnPastAgentCommand({ provider: "claude", launchCwd: "/srv/team/my'app", commandWord: "my-claude" });
  assert(pastCmd.ok, "based-on-past builds safe cd && cmd");
  equal(pastCmd.command, `cd -- '/srv/team/my'\\''app' && my-claude`);
  const pastDefault = buildBasedOnPastAgentCommand({ provider: "antigravity", launchCwd: "/srv/team/app" });
  assert(pastDefault.ok && pastDefault.command === `cd -- '/srv/team/app' && agy`, "based-on-past uses default agy word");
  equal(buildBasedOnPastAgentCommand({ provider: "codex", launchCwd: "" }).ok, false, "empty cwd rejected");
  equal(buildBasedOnPastAgentCommand({ provider: "codex", launchCwd: "relative/dir" }).ok, false, "relative cwd rejected");
  equal(buildBasedOnPastAgentCommand({ provider: "codex", launchCwd: "/srv/app", commandWord: "codex --bad" }).ok, false, "unsafe command word rejected");
}

console.log("agent_catalog & agent_preferences unit tests PASS");
