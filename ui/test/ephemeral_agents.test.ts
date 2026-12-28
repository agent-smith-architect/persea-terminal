import { AgentActivityTracker, orderedAttentionSessions } from "../src/agent_activity_tracker";
import { groupQuickShellAgents } from "../src/agent_groups";
import { DEFAULT_AGENT_PREFERENCES } from "../src/agent_preferences";
import type { AgentRegistryRecord } from "../src/agent_registry_client";
import { inventoryEphemeralAgents, quickShellHomeName, quickShellPlace, withAgentRecord, withListedScopes, type AgentTerminal } from "../src/ephemeral_agents";
import { parseInventory, resolveDraftScope } from "../src/dashboard";

declare const process: { exitCode: number };

function same(actual: unknown, expected: unknown, message: string): void {
  const a = JSON.stringify(actual); const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${message}: ${a} !== ${b}`);
}

const authority = (id: number) => ({
  realm: "local", server: "private", uid: 1000, selector_kind: "socket_name", selector_value: "default",
  boot_id: "boot", server_pid: 10, server_start: 20, session_id: `$${id}`, session_created: 1_700_000_000 + id,
});
const shell = (id: number, state: string, patch: Record<string, unknown> = {}) => ({
  realm: "local", server: "private", session_id: `$${id}`, name: `persea-ephem-${id}`, authority: authority(id), pane_command: "claude",
  agent: { kind: "claude", id: `agent-${id}`, handle: `ag_k7v2aaa${"abcdefgh"[id]}`, state, presence: "reported", revision: 1, reported_at: Math.floor(Date.now() / 1000) },
  workspace_scope_known: true,
  ...patch,
});
const inventory = (ephemeral: unknown) => parseInventory({
  realms: [{ name: "local", display_name: "Local", servers: [{ label: "private", status: "ok", sessions: [], ephemeral_agents: ephemeral }] }],
  aliases: [],
});

const saved = [{ workspaceId: "w1", name: "Alpha" }, { workspaceId: "w2", name: "Beta" }];

const cases: Record<string, () => void> = {
  "the inventory keeps quick shells apart from sessions"() {
    const parsed = inventory([shell(1, "working", { workspace_scope: "ws:w1", output_activity: 1_700_000_100, pane_path: "/srv/project" })]);
    const agents = inventoryEphemeralAgents(parsed);
    same(agents.map((agent) => [agent.name, agent.workspaceScope, agent.outputActivity, agent.panePath, agent.agent.state]),
      [["persea-ephem-1", "ws:w1", 1_700_000_100, "/srv/project", "working"]], "fields");
    same(parsed.realms[0]!.servers[0]!.sessions.length, 0, "not a session");
    same(resolveDraftScope(parsed, agents[0]!.draftScope).kind === "found", false, "no page can attach to it as a session");
    same("handles" in agents[0]!, false, "no handles");
  },
  "a row that cannot be read never costs the rest of the inventory"() {
    const { agent: _agent, ...withoutAgent } = shell(3, "idle");
    const rows = [null, {}, shell(1, "idle", { session_id: "$9" }), withoutAgent, shell(2, "idle", { output_activity: "soon" })];
    same(inventoryEphemeralAgents(inventory(rows)).map((agent) => [agent.sessionId, agent.outputActivity ?? null]), [["$2", null]], "readable rows");
    same(inventoryEphemeralAgents(inventory(undefined)), [], "an older front door sends none");
    same(inventoryEphemeralAgents(inventory("x")), [], "not a list");
    same(inventoryEphemeralAgents(undefined), [], "no inventory yet");
  },
  "where a quick shell opens"() {
    const place = (scope: string | undefined, here: string | undefined, canOpen = true) => quickShellPlace(scope === undefined ? {} : { workspaceScope: scope }, here, saved, canOpen);
    same(place("ws:w1", "ws:w1"), {}, "already here");
    same(place(undefined, "ws:w1"), {}, "belongs nowhere");
    same(place("ws:w2", "ws:w1"), { label: "Beta", workspaceId: "w2" }, "another saved workspace");
    same(place("ws:w2", "standalone", false), { label: "Beta", moves: true }, "a page that cannot switch workspaces");
    same(place("ws:gone", "ws:w1"), { label: "another workspace", moves: true }, "a deleted workspace");
    same(place("standalone", "ws:w1"), { label: "the standalone terminal", moves: true }, "standalone");
    same(place("scratch:a", "scratch:b"), { label: "a scratch workspace", moves: true }, "another scratch workspace");
  },
  "a shell in no workspace differs from one whose workspace is unknown"() {
    const row = (id: number, patch: Record<string, unknown>) => inventoryEphemeralAgents(inventory([shell(id, "idle", patch)]))[0]!;
    const nowhere = row(1, {});
    same([nowhere.workspaceScope ?? null, nowhere.scopeUnknown ?? false], [null, false], "the broker says it belongs nowhere");
    same(quickShellPlace(nowhere, "ws:w1", saved, true), {}, "so it can open here");
    // An earlier broker leaves the workspace out, and an earlier front door also
    // leaves out that it did.
    const unnamed = [row(1, { workspace_scope_known: false }), row(2, { workspace_scope_known: undefined }), row(3, { workspace_scope_known: "yes" })];
    for (const agent of unnamed) {
      same([agent.workspaceScope ?? null, agent.scopeUnknown], [null, true], "unknown");
      same(quickShellPlace(agent, "ws:w1", saved, true), { label: "Workspace unknown", unknown: true }, "the page has to find out first");
    }

    // The list of quick shells knows, for the shells it has.
    const list = new Map([[unnamed[0]!.draftScope, { workspaceScope: "ws:w2" }], [unnamed[1]!.draftScope, {}]]);
    const filled = withListedScopes([nowhere, ...unnamed], (scope) => list.get(scope));
    same(filled.slice(1).map((agent) => [agent.workspaceScope ?? null, agent.scopeUnknown ?? false]), [["ws:w2", false], [null, false], [null, true]], "filled in from the list");
    same(withListedScopes([nowhere], () => ({ workspaceScope: "ws:w2" }))[0] === nowhere, true, "what the broker said stays");
    same(withListedScopes(unnamed, undefined) === unnamed, true, "a page without a list");
  },
  "the workspace named on a Dashboard card"() {
    same([
      { workspaceScope: "ws:w2" }, { workspaceScope: "ws:gone" }, { workspaceScope: "standalone" }, { workspaceScope: "scratch:a" }, {}, { scopeUnknown: true as const },
    ].map((shellHome) => quickShellHomeName(shellHome, saved)),
      ["Beta", "Another workspace", "Standalone terminal", "Scratch workspace", "No workspace", "Workspace unknown"], "names");
  },
  "waiting agents come first, then the ones that belong here"() {
    const agents = inventoryEphemeralAgents(inventory([
      shell(1, "idle", { workspace_scope: "standalone", output_activity: 1_700_000_900 }),
      shell(2, "idle", { workspace_scope: "ws:w1", output_activity: 1_700_000_100 }),
      shell(3, "attention", { workspace_scope: "ws:w2", output_activity: 1_700_000_000 }),
    ]));
    const items = agents.map((session) => ({ session, tone: session.agent.state as "idle" | "attention" }));
    const isHere = (item: typeof items[number]) => item.session.workspaceScope === "ws:w1";
    const names = (pinned?: ReadonlyMap<string, number>) => groupQuickShellAgents(items, isHere, pinned)!.items.map((item) => item.session.sessionId);
    same(names(), ["$3", "$2", "$1"], "order");
    same(names(new Map(agents.map((agent, index) => [agent.draftScope, index]))), ["$1", "$2", "$3"], "an open list keeps its order");
    same(groupQuickShellAgents(items, isHere)!.attention, true, "the group shows that one waits");
    same(groupQuickShellAgents([], isHere), undefined, "no empty section");
  },
  "waiting quick shells count and notify like sessions"() {
    const tracker = new AgentActivityTracker();
    const at = (state: string): readonly AgentTerminal[] => inventoryEphemeralAgents(inventory([shell(1, state)]));
    tracker.observe(at("working"), DEFAULT_AGENT_PREFERENCES, new Set());
    const waiting = at("attention");
    const seen = tracker.observe(waiting, DEFAULT_AGENT_PREFERENCES, new Set());
    same([seen.attentionSessions.length, seen.newlyAttention.length], [1, 1], "counted once, reported once");
    same(orderedAttentionSessions(waiting, DEFAULT_AGENT_PREFERENCES).map((terminal) => terminal.sessionId), ["$1"], "in the Next waiting order");
  },
  "a saved alias shows at once"() {
    const agents = inventoryEphemeralAgents(inventory([shell(1, "idle"), shell(2, "idle")]));
    const record = { handle: agents[1]!.agent.handle, alias: "Reviewer", revision: "4" } as AgentRegistryRecord;
    same(withAgentRecord(agents, record).map((agent) => [agent.agent.alias ?? null, agent.agent.revision]), [[null, 1], ["Reviewer", 4]], "patched");
    same(withAgentRecord(agents, { ...record, handle: "ag_other" }) === agents, true, "the same list when nothing matches");
  },
};

for (const [name, run] of Object.entries(cases)) {
  try { run(); } catch (error) { console.error(`${name}: ${(error as Error).stack}`); process.exitCode = 1; }
}
if (!process.exitCode) console.log(`quick-shell agents: ${Object.keys(cases).length} cases passed`);
