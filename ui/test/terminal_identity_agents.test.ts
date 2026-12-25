import {
  classifyEarlierTerminalAgents,
  shortenAgentId,
} from "../src/terminal_identity_agents";
import type { AgentPreferences } from "../src/agent_preferences";
import type { AgentRegistryRecord } from "../src/agent_registry_client";

const assert = {
  ok(value: unknown, message?: string): void {
    if (!value) throw new Error(message ?? "Expected truthy value");
  },
  equal<T>(actual: T, expected: T, message?: string): void {
    if (!Object.is(actual, expected)) {
      throw new Error(message ?? `Expected ${JSON.stringify(actual)} to equal ${JSON.stringify(expected)}`);
    }
  },
  notEqual<T>(actual: T, unexpected: T, message?: string): void {
    if (Object.is(actual, unexpected)) {
      throw new Error(message ?? `Expected ${JSON.stringify(actual)} not to equal ${JSON.stringify(unexpected)}`);
    }
  },
  deepEqual(actual: unknown, expected: unknown, message?: string): void {
    const a = JSON.stringify(actual);
    const b = JSON.stringify(expected);
    if (a !== b) {
      throw new Error(message ?? `Expected ${a} to deep-equal ${b}`);
    }
  },
};

const defaultPrefs: AgentPreferences = Object.freeze({
  enabled: true,
  defaultDashboardToAgents: true,
  showSubagents: false,
  browserNotifications: false,
  compactCodexCalls: true,
  disabledProviders: Object.freeze([]),
  forkCommandPrefix: Object.freeze({}),
  launchCommand: Object.freeze({}),
});

function makeRecord(overrides: Partial<AgentRegistryRecord> & Pick<AgentRegistryRecord, "handle" | "agentId">): AgentRegistryRecord {
  const base: AgentRegistryRecord = {
    handle: overrides.handle,
    realm: "local",
    provider: { kind: "codex", label: "Codex", monogram: "CX" },
    agentId: overrides.agentId,
    status: "past",
    firstSeenAt: 1_700_000_000,
    lastActiveAt: 1_700_000_500,
    endedAt: 1_700_000_500,
    revision: "1",
    terminals: Object.freeze([]),
    workspaces: Object.freeze([]),
    currentWorkspaces: Object.freeze([]),
    visitCount: 1,
    historyTruncated: false,
    commands: Object.freeze({ describe: `persea-terminal agent describe ${overrides.handle} --json` }),
  };
  return Object.freeze({ ...base, ...overrides });
}

// 1. shortenAgentId preserves prefix & suffix for long UUIDs, leaves short IDs intact.
assert.equal(shortenAgentId(undefined), "");
assert.equal(shortenAgentId(""), "");
assert.equal(shortenAgentId("short-id-123456"), "short-id-123456");
assert.equal(shortenAgentId("1234567890123456"), "1234567890123456");
assert.equal(
  shortenAgentId("0199b3f2-7c1e-7000-8000-abcdef1a9f3e"),
  "0199b3f2\u20261a9f3e",
);
assert.notEqual(
  shortenAgentId("0199b3f2-7c1e-7000-8000-000000aaaaaa"),
  shortenAgentId("0199b3f2-7c1e-7000-8000-000000bbbbbb"),
  "time-ordered UUIDv7 IDs sharing a prefix must stay distinguishable",
);

// 2. classifyEarlierTerminalAgents excludes current live occupant, retains moved-live
//    agents with "Now in <terminal>", sorts by last seen in THIS terminal, and falls
//    back cleanly when draftScope is absent for closed terminal entries.
const scopeA = "local:default:1000:socket_name:default:boot:10:20:$1:1700000000";
const scopeB = "local:default:1000:socket_name:default:boot:10:20:$2:1700000001";
const nowMs = 1_700_010_000 * 1000;

const records: readonly AgentRegistryRecord[] = [
  // Currently live in scopeA -> must be excluded.
  makeRecord({
    handle: "ag_aaaa2222",
    agentId: "live-current-uuid",
    status: "live",
    live: { state: "working", presence: "reported", draftScope: scopeA, server: "default", terminal: "term-a" },
    terminals: [{ realm: "local", server: "default", name: "term-a", draftScope: scopeA, visits: 1, firstSeenAt: 1_700_009_000, lastSeenAt: 1_700_009_900, alive: true }],
  }),
  // Ran in scopeA earlier, then moved live to scopeB -> keep as "Now in term-b".
  makeRecord({
    handle: "ag_bbbb2222",
    agentId: "0199b3f2-0000-7000-8000-111111222222",
    alias: "Moved Agent",
    provider: { kind: "antigravity", label: "Antigravity", monogram: "AG" },
    status: "live",
    lastActiveAt: 1_700_009_800,
    live: { state: "working", presence: "reported", draftScope: scopeB, server: "default", terminal: "term-b" },
    terminals: [
      { realm: "local", server: "default", name: "term-b", draftScope: scopeB, visits: 1, firstSeenAt: 1_700_009_000, lastSeenAt: 1_700_009_800, alive: true },
      { realm: "local", server: "default", name: "term-a", draftScope: scopeA, visits: 1, firstSeenAt: 1_700_001_000, lastSeenAt: 1_700_004_000, alive: true },
    ],
  }),
  // Past agent with missing draftScope on terminal entry -> matches by realm/server/name.
  makeRecord({
    handle: "ag_cccc2222",
    agentId: "past-unscoped-id",
    alias: "Schema Review",
    provider: { kind: "claude", label: "Claude Code", monogram: "CC" },
    status: "past",
    endedAt: 1_700_003_000,
    lastActiveAt: 1_700_003_000,
    terminals: [
      { realm: "local", server: "default", name: "term-a", visits: 2, firstSeenAt: 1_700_002_000, lastSeenAt: 1_700_006_500, alive: false },
    ],
  }),
  // Past agent with no matching terminal entry -> falls back to endedAt.
  makeRecord({
    handle: "ag_dddd2222",
    agentId: "past-fallback-ended",
    alias: "Early Spike",
    status: "past",
    endedAt: 1_700_002_000,
    lastActiveAt: 1_700_002_000,
    terminals: [],
  }),
  // Subagent -> hidden when showSubagents=false, shown when true.
  makeRecord({
    handle: "ag_eeee2222",
    agentId: "past-subagent-id",
    role: "subagent",
    alias: "Worker Sub",
    status: "past",
    endedAt: 1_700_008_000,
    lastActiveAt: 1_700_008_000,
    terminals: [{ realm: "local", server: "default", name: "term-a", draftScope: scopeA, visits: 1, firstSeenAt: 1_700_007_000, lastSeenAt: 1_700_008_000, alive: true }],
  }),
];

const classified = classifyEarlierTerminalAgents(records, {
  currentScope: scopeA,
  currentLiveHandle: "ag_aaaa2222",
  currentLiveAgentId: "live-current-uuid",
  currentLiveKind: "codex",
  currentTerminalKey: { realm: "local", server: "default", name: "term-a" },
  prefs: defaultPrefs,
  nowMs,
});

assert.equal(classified.totalCount, 3, "must exclude live current agent and hidden subagent");
assert.deepEqual(
  classified.items.map((item) => item.handle),
  ["ag_cccc2222", "ag_bbbb2222", "ag_dddd2222"],
  "must sort by lastSeenHereAt descending (term-a visit 1700006500 > term-a visit 1700004000 > endedAt 1700002000)",
);
const moved = classified.items.find((item) => item.handle === "ag_bbbb2222");
assert.equal(moved?.statusText, "Now in term-b");
assert.equal(moved?.movedToTerminal, "term-b");
assert.equal(moved?.tone, "working");

const unscoped = classified.items.find((item) => item.handle === "ag_cccc2222");
assert.equal(unscoped?.lastSeenHereAt, 1_700_006_500);
assert.equal(unscoped?.tone, "ended");

// 3. Preferences: showSubagents, disabledProviders, and global enabled=false.
const withSub = classifyEarlierTerminalAgents(records, {
  currentScope: scopeA,
  currentLiveHandle: "ag_aaaa2222",
  currentTerminalKey: { realm: "local", server: "default", name: "term-a" },
  prefs: { ...defaultPrefs, showSubagents: true },
  nowMs,
});
assert.equal(withSub.totalCount, 4);
assert.equal(withSub.items[0]?.handle, "ag_eeee2222");

const noClaude = classifyEarlierTerminalAgents(records, {
  currentScope: scopeA,
  currentLiveHandle: "ag_aaaa2222",
  currentTerminalKey: { realm: "local", server: "default", name: "term-a" },
  prefs: { ...defaultPrefs, disabledProviders: ["claude"] },
  nowMs,
});
assert.ok(!noClaude.items.some((item) => item.providerKind === "claude"));

const disabled = classifyEarlierTerminalAgents(records, {
  currentScope: scopeA,
  prefs: { ...defaultPrefs, enabled: false },
  nowMs,
});
assert.equal(disabled.totalCount, 0);

// 4. Live occupant excluded by agentId+kind even when handle is not yet attached.
const byIdOnly = classifyEarlierTerminalAgents(
  [makeRecord({ handle: "ag_ffff2222", agentId: "same-id-123", status: "past", endedAt: 1_700_005_000 })],
  {
    currentScope: scopeA,
    currentLiveAgentId: "same-id-123",
    currentLiveKind: "openai-codex",
    prefs: defaultPrefs,
    nowMs,
  },
);
assert.equal(byIdOnly.totalCount, 0);

console.log("terminal_identity_agents.test.ts: PASS");
