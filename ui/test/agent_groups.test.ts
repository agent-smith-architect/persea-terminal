import {
  buildSavedWorkspaceIdsIndex,
  compactDirectoryTail,
  compactRelativeAge,
  groupAgentsByWorkspace,
  savedWorkspaceGroupSpecs,
  UNASSIGNED_AGENT_GROUP_KEY,
  UNASSIGNED_AGENT_GROUP_LABEL,
  type AgentGroupableItem,
} from "../src/agent_groups";
import type { DashboardSession } from "../src/dashboard";
import type { WorkspaceRecord } from "../src/workspace_api";

function assertEqual(actual: unknown, expected: unknown, label?: string): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${label ?? "assertion failed"}: expected ${b}, got ${a}`);
}

function makeSession(name: string, extra?: Partial<DashboardSession>): DashboardSession {
  return {
    handles: { alias: `a-${name}`, observe: `o-${name}`, control: `c-${name}` },
    realm: "local",
    uid: 1000,
    server: "default",
    serverStatus: "ok",
    sessionId: `$${name}`,
    name,
    width: 120,
    height: 36,
    attached: 1,
    activity: 1000,
    outputActivity: 1000,
    aliases: [],
    draftScope: `scope:${name}`,
    unified: { state: "open", origin: "reconstructed" },
    agent: { kind: "codex", state: "working", presence: "reported", reportedAt: 1000 },
    ...extra,
  };
}

function makeWorkspace(id: string, name: string, sessions: string[]): WorkspaceRecord {
  const leaves = sessions.map((s) => ({
    kind: "leaf" as const,
    session: { realm: "local", server: "default", name: s },
    onMissing: "offer" as const,
  }));
  const tree = leaves.length === 1
    ? leaves[0]!
    : { kind: "split" as const, direction: "row" as const, weights: leaves.map(() => 1), children: leaves };
  return {
    workspaceId: id,
    name,
    normalizedName: name.toLowerCase(),
    revision: 1,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    tree,
  };
}

// 1. Single placement per session: current > saved strip order > unassigned, plus +N extra hints.
{
  const wsBackend = makeWorkspace("ws-b", "Backend", ["s1", "s2"]);
  const wsShared = makeWorkspace("ws-s", "Shared", ["s2", "s3"]);
  const wsExtra = makeWorkspace("ws-e", "Extra", ["s3"]);
  const records = [wsBackend, wsShared, wsExtra];
  const savedIds = buildSavedWorkspaceIdsIndex(records);

  const items: AgentGroupableItem[] = [
    { session: makeSession("s1", { outputActivity: 500 }), tone: "working" },
    { session: makeSession("s2", { outputActivity: 400 }), tone: "attention" },
    { session: makeSession("s3", { outputActivity: 300 }), tone: "idle" },
    { session: makeSession("s4", { outputActivity: 600 }), tone: "working" },
    { session: makeSession("s5", { outputActivity: 100 }), tone: "attention" },
  ];

  const groups = groupAgentsByWorkspace(items, {
    current: {
      id: "ws-b",
      name: "Backend",
      scratch: false,
      liveScopes: new Set(["scope:s1", "scope:s2"]),
      leafOrder: ["scope:s2", "scope:s1"],
    },
    saved: savedWorkspaceGroupSpecs(records, "ws-b"),
    savedIdsForSession: savedIds,
  });

  assertEqual(groups.length, 3);
  assertEqual(groups[0]!.kind, "current");
  assertEqual(groups[0]!.label, "Backend");
  assertEqual(groups[0]!.attention, true);
  // Honors leafOrder inside current workspace.
  assertEqual(groups[0]!.items.map((i) => i.session.name), ["s2", "s1"]);
  // s2 is also in Shared -> extraWorkspaces carries ["Shared"] without duplicating s2 in Shared!
  assertEqual(groups[0]!.extraWorkspaces.get("scope:s2"), ["Shared"]);

  assertEqual(groups[1]!.kind, "saved");
  assertEqual(groups[1]!.label, "Shared");
  assertEqual(groups[1]!.items.map((i) => i.session.name), ["s3"]);
  // s3 is also in Extra -> extraWorkspaces carries ["Extra"] and empty Extra group is dropped.
  assertEqual(groups[1]!.extraWorkspaces.get("scope:s3"), ["Extra"]);

  assertEqual(groups[2]!.kind, "none");
  assertEqual(groups[2]!.key, UNASSIGNED_AGENT_GROUP_KEY);
  assertEqual(groups[2]!.label, UNASSIGNED_AGENT_GROUP_LABEL);
  // Unassigned sorts attention first, then outputActivity desc.
  assertEqual(groups[2]!.items.map((i) => i.session.name), ["s5", "s4"]);
}

// 2. Scratch workspace uses liveScopes (never collides with saved workspaces).
{
  const wsOps = makeWorkspace("ws-o", "Ops", ["s1"]);
  const savedIds = buildSavedWorkspaceIdsIndex([wsOps]);
  const items: AgentGroupableItem[] = [
    { session: makeSession("s1"), tone: "working" },
    { session: makeSession("s2"), tone: "idle" },
  ];
  const groups = groupAgentsByWorkspace(items, {
    current: { id: "scratch-1", name: "Unsaved workspace", scratch: true, liveScopes: new Set(["scope:s1", "scope:s2"]) },
    saved: savedWorkspaceGroupSpecs([wsOps]),
    savedIdsForSession: savedIds,
  });
  assertEqual(groups.length, 1);
  assertEqual(groups[0]!.scratch, true);
  assertEqual(groups[0]!.workspaceId, undefined);
  assertEqual(groups[0]!.extraWorkspaces.get("scope:s1"), ["Ops"]);
}

// 3. Pinned order keeps existing items stable while appending newly arrived agents at end.
{
  const items: AgentGroupableItem[] = [
    { session: makeSession("s1", { outputActivity: 100 }), tone: "idle" },
    { session: makeSession("s2", { outputActivity: 900 }), tone: "attention" },
    { session: makeSession("s3", { outputActivity: 950 }), tone: "attention" },
  ];
  const groups = groupAgentsByWorkspace(items, {
    saved: [],
    savedIdsForSession: () => [],
    pinnedOrder: new Map([["scope:s1", 0], ["scope:s2", 1]]),
  });
  assertEqual(groups[0]!.items.map((i) => i.session.name), ["s1", "s2", "s3"]);
}

// 4. Compact directory tail and compact relative age helpers.
{
  assertEqual(compactDirectoryTail("/workspace/team/backend-api/", 2), "team/backend-api");
  assertEqual(compactDirectoryTail("/solo", 2), "solo");
  assertEqual(compactDirectoryTail("/", 2), "/");
  assertEqual(compactDirectoryTail("", 2), "");

  const nowMs = 1_700_000_000_000;
  const nowSec = Math.floor(nowMs / 1000);
  assertEqual(compactRelativeAge(nowSec - 10, nowMs), "now");
  assertEqual(compactRelativeAge(nowSec - 50, nowMs), "now", "45-59s must stay now, never 0m");
  assertEqual(compactRelativeAge(nowSec - 60, nowMs), "1m");
  assertEqual(compactRelativeAge(nowSec - 180, nowMs), "3m");
  assertEqual(compactRelativeAge(nowSec - 7200, nowMs), "2h");
  assertEqual(compactRelativeAge(nowSec - 200_000, nowMs), "2d");
}

// 5. Attention-first ordering within workspace groups, then leafOrder for peers.
{
  const items: AgentGroupableItem[] = [
    { session: makeSession("p1", { outputActivity: 500 }), tone: "working" },
    { session: makeSession("p2", { outputActivity: 400 }), tone: "idle" },
    { session: makeSession("p3", { outputActivity: 300 }), tone: "attention" },
  ];
  const groups = groupAgentsByWorkspace(items, {
    current: {
      id: "ws-att",
      name: "Work",
      scratch: false,
      liveScopes: new Set(["scope:p1", "scope:p2", "scope:p3"]),
      leafOrder: ["scope:p1", "scope:p2", "scope:p3"],
    },
    saved: [],
    savedIdsForSession: () => [],
  });
  assertEqual(groups[0]!.items.map((i) => i.session.name), ["p3", "p1", "p2"]);
}

console.log("agent_groups.test.ts PASS");
