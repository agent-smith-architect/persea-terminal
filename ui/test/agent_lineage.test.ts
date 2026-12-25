import { buildLineageForest } from "../src/agent_lineage_view";
import type { AgentRegistryRecord } from "../src/agent_registry_client";

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

function equal<T>(actual: T, expected: T, msg?: string): void {
  if (actual !== expected) {
    throw new Error(`${msg ? `${msg}: ` : ""}expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function makeRec(
  handle: string,
  opts: Partial<{
    status: "live" | "past";
    firstSeenAt: number;
    lastActiveAt: number;
    parentHandle: string;
    parentAgentId: string;
    kind: "fork" | "spawn" | "continuation";
    alias: string;
    description: string;
    launchCwd: string;
    ephemeral: boolean;
  }> = {},
): AgentRegistryRecord {
  const first = opts.firstSeenAt ?? 1_790_000_000;
  const last = opts.lastActiveAt ?? first + 60;
  return Object.freeze({
    handle,
    realm: "local",
    provider: Object.freeze({ kind: "codex", label: "Codex", monogram: "CX" }),
    agentId: `id-${handle}`,
    ...(opts.alias ? { alias: opts.alias } : {}),
    ...(opts.description ? { description: opts.description } : {}),
    ...(opts.launchCwd ? { launchCwd: opts.launchCwd } : {}),
    status: opts.status ?? "past",
    firstSeenAt: first,
    lastActiveAt: last,
    ...(opts.status === "live" ? {} : { endedAt: last }),
    revision: "1",
    ...(opts.status === "live" && opts.ephemeral ? { live: Object.freeze({ state: "idle" as const, presence: "reported", ephemeral: true }) } : {}),
    ...((opts.parentHandle || opts.parentAgentId)
      ? {
        lineage: Object.freeze({
          ...(opts.parentHandle ? { parentHandle: opts.parentHandle } : {}),
          ...(opts.parentAgentId ? { parentAgentId: opts.parentAgentId } : {}),
          ...(opts.kind ? { kind: opts.kind } : { kind: "fork" as const }),
        }),
      }
      : {}),
    terminals: opts.ephemeral
      ? Object.freeze([Object.freeze({ realm: "local", server: "default", name: `persea-ephem-${handle.slice(-6)}`, ephemeral: true, visits: 1, firstSeenAt: first, lastSeenAt: last, alive: opts.status === "live" })])
      : Object.freeze([]),
    workspaces: Object.freeze([]),
    currentWorkspaces: Object.freeze([]),
    visitCount: 1,
    historyTruncated: false,
    commands: Object.freeze({ describe: `persea-terminal agent describe ${handle} --json` }),
  });
}

// 1. Live-subtree priority, chronological sibling ordering, rail geometry.
{
  const pastRoot = makeRec("ag_rootpast", { status: "past", firstSeenAt: 1000, lastActiveAt: 5000 });
  const pastChild = makeRec("ag_childpst", { status: "past", firstSeenAt: 1100, lastActiveAt: 5100, parentHandle: "ag_rootpast" });

  const liveRoot = makeRec("ag_rootlive", { status: "past", firstSeenAt: 100, lastActiveAt: 200 });
  const sib2 = makeRec("ag_sib22222", { status: "live", firstSeenAt: 300, lastActiveAt: 400, parentHandle: "ag_rootlive", kind: "fork" });
  const sib1 = makeRec("ag_sib11111", { status: "past", firstSeenAt: 200, lastActiveAt: 300, parentHandle: "ag_rootlive", kind: "spawn" });

  const solo = makeRec("ag_solo0001", { status: "live", firstSeenAt: 9000, lastActiveAt: 9000 });

  const forest = buildLineageForest([pastRoot, pastChild, liveRoot, sib2, sib1, solo]);
  equal(forest.treeCount, 2, "standalone excluded, 2 trees formed");
  equal(forest.chainRecordCount, 5, "5 records across 2 chains");
  equal(forest.nodes[0]!.key, "ag_rootlive", "tree containing live descendant sorted before all-past tree");
  equal(forest.nodes[1]!.key, "ag_sib11111", "older sibling comes first chronologically");
  equal(forest.nodes[2]!.key, "ag_sib22222", "younger sibling comes second");
  equal(forest.nodes[1]!.rails.join(","), "tee", "first sibling uses tee rail");
  equal(forest.nodes[2]!.rails.join(","), "elbow", "last sibling uses elbow rail");
  equal(forest.nodes[1]!.edgeKind, "spawn", "preserves edge kind");
}

// 2. Collapse hides subtree and reports descendant count.
{
  const r = makeRec("ag_root0001", { firstSeenAt: 100 });
  const c1 = makeRec("ag_chld0001", { firstSeenAt: 200, parentHandle: "ag_root0001" });
  const gc = makeRec("ag_gchd0001", { firstSeenAt: 300, parentHandle: "ag_chld0001" });
  const forest = buildLineageForest([r, c1, gc], { collapsedHandles: new Set(["ag_root0001"]) });
  equal(forest.nodes.length, 1, "collapsed root hides children");
  equal(forest.nodes[0]!.collapsed, true);
  equal(forest.nodes[0]!.childCount, 2, "counts all descendants under collapsed root");
}

// 3. Filter keeps matching child AND renders unmatched ancestor as dimmed contextOnly (even if previously collapsed!).
{
  const r = makeRec("ag_root0001", { firstSeenAt: 100 });
  const c1 = makeRec("ag_chld0001", { firstSeenAt: 200, parentHandle: "ag_root0001" });
  const c2 = makeRec("ag_chld0002", { firstSeenAt: 250, parentHandle: "ag_root0001" });
  const forest = buildLineageForest([r, c1, c2], {
    collapsedHandles: new Set(["ag_root0001"]),
    matchedHandles: new Set(["ag_chld0002"]),
  });
  equal(forest.nodes.length, 2, "root context auto-expands so matched child is never hidden");
  equal(forest.nodes[0]!.key, "ag_root0001");
  equal(forest.nodes[0]!.collapsed, false, "ancestor auto-expanded while filtering");
  equal(forest.nodes[0]!.contextOnly, true, "unmatched ancestor flagged contextOnly");
  equal(forest.nodes[1]!.key, "ag_chld0002");
  equal(forest.nodes[1]!.contextOnly, false);
}

// 4. Unregistered external parent groups children under placeholder root.
{
  const a = makeRec("ag_extch001", { firstSeenAt: 100, parentAgentId: "019a-unregistered-parent" });
  const b = makeRec("ag_extch002", { firstSeenAt: 200, parentAgentId: "019a-unregistered-parent" });
  const forest = buildLineageForest([a, b]);
  equal(forest.treeCount, 1);
  equal(forest.nodes.length, 3);
  equal(forest.nodes[0]!.externalParentId, "019a-unregistered-parent");
  equal(forest.nodes[0]!.childCount, 2);
}

// 5. Cycle resilience + deep nesting (> 6 levels) produces `more` rail cap.
{
  const cycA = makeRec("ag_cycle001", { firstSeenAt: 100, parentHandle: "ag_cycle002" });
  const cycB = makeRec("ag_cycle002", { firstSeenAt: 200, parentHandle: "ag_cycle001" });
  const cycForest = buildLineageForest([cycA, cycB]);
  assert(cycForest.nodes.length === 2, "cycle terminates cleanly and renders both nodes");

  const chain: AgentRegistryRecord[] = [makeRec("ag_depth000", { firstSeenAt: 100 })];
  for (let i = 1; i <= 8; i += 1) {
    chain.push(makeRec(`ag_depth00${i}`, { firstSeenAt: 100 + i, parentHandle: `ag_depth00${i - 1}` }));
  }
  const deepForest = buildLineageForest(chain);
  const deepest = deepForest.nodes[deepForest.nodes.length - 1]!;
  equal(deepest.depth, 8);
  equal(deepest.rails.length, 6, "rail cap bounded at 6 columns");
  equal(deepest.rails[0], "more", "leading rail turns into overflow indicator beyond depth 6");
}

// 6. Missing parent handle (e.g. filtered provider or outside window) renders missing-parent placeholder, never disappears!
{
  const orphan = makeRec("ag_orph0001", { firstSeenAt: 100, parentHandle: "ag_miss0001" });
  const forest = buildLineageForest([orphan]);
  equal(forest.treeCount, 1);
  equal(forest.nodes.length, 2);
  equal(forest.nodes[0]!.missingParentHandle, "ag_miss0001");
  equal(forest.nodes[1]!.key, "ag_orph0001");
}

// 7. Large tree (>20 nodes) auto-collapses at depth >= 2 unless explicitly expanded.
{
  const big: AgentRegistryRecord[] = [makeRec("ag_big00000", { firstSeenAt: 100 })];
  big.push(makeRec("ag_big00001", { firstSeenAt: 101, parentHandle: "ag_big00000" }));
  big.push(makeRec("ag_big00002", { firstSeenAt: 102, parentHandle: "ag_big00001" }));
  for (let i = 3; i <= 22; i += 1) {
    big.push(makeRec(`ag_big000${String(i).padStart(2, "0")}`, { firstSeenAt: 100 + i, parentHandle: "ag_big00002" }));
  }
  const collapsedByDefault = buildLineageForest(big, { collapsedHandles: new Set(), expandedHandles: new Set() });
  const d2Node = collapsedByDefault.nodes.find((n) => n.key === "ag_big00002")!;
  equal(d2Node.collapsed, true, "depth-2 node auto-collapses in >20-node tree");
  equal(d2Node.childCount, 20);
  const explicitlyExpanded = buildLineageForest(big, { collapsedHandles: new Set(), expandedHandles: new Set(["ag_big00002"]) });
  equal(explicitlyExpanded.nodes.length, 23, "explicit expandedHandles overrides default auto-collapse");

  // Wave 3A: ensureVisibleHandle forces all collapsed ancestors along the path open.
  const jumped = buildLineageForest(big, {
    collapsedHandles: new Set(["ag_big00000", "ag_big00001", "ag_big00002"]),
    ensureVisibleHandle: "ag_big00015",
  });
  assert(jumped.nodes.some((n) => n.key === "ag_big00015"), "ensureVisibleHandle reveals deeply nested target through collapsed ancestors");
}

// 7. PR B: parentCwd propagation, default-collapsed past trees, and ended unnamed ephemeral noise pruning.
{
  const records = [
    makeRec("ag_live0001", { status: "live", firstSeenAt: 100, launchCwd: "/srv/app" }),
    makeRec("ag_live0002", { status: "live", firstSeenAt: 110, parentHandle: "ag_live0001", launchCwd: "/srv/app/sub", ephemeral: true }),
    makeRec("ag_ephm0003", { status: "past", firstSeenAt: 115, parentHandle: "ag_live0001", launchCwd: "/srv/app", ephemeral: true }),
    makeRec("ag_ephm0004", { status: "past", firstSeenAt: 118, parentHandle: "ag_live0001", alias: "Kept note", ephemeral: true }),
    makeRec("ag_past0001", { status: "past", firstSeenAt: 50, launchCwd: "/srv/old" }),
    makeRec("ag_past0002", { status: "past", firstSeenAt: 60, parentHandle: "ag_past0001", launchCwd: "/srv/old" }),
  ];

  const pruned = buildLineageForest(records, {
    defaultCollapsePastTrees: true,
    hideEndedNoiseEphemeral: true,
  });
  equal(pruned.hiddenEphemeralCount, 1, "hides unnamed/undescribed childless ended ephemeral leaf");
  assert(!pruned.nodes.some((n) => n.key === "ag_ephm0003"), "unnamed ended ephemeral leaf hidden");
  assert(pruned.nodes.some((n) => n.key === "ag_ephm0004"), "aliased ended ephemeral leaf kept");
  assert(pruned.nodes.some((n) => n.key === "ag_live0002"), "live ephemeral child kept");

  const childLive = pruned.nodes.find((n) => n.key === "ag_live0002")!;
  equal(childLive.parentCwd, "/srv/app", "propagates parent launchCwd to child node");

  const pastRoot = pruned.nodes.find((n) => n.key === "ag_past0001")!;
  equal(pastRoot.collapsed, true, "fully-past tree collapses at root by default");
  assert(!pruned.nodes.some((n) => n.key === "ag_past0002"), "collapsed past child omitted until expanded");

  const revealed = buildLineageForest(records, {
    defaultCollapsePastTrees: true,
    hideEndedNoiseEphemeral: true,
    ensureVisibleHandle: "ag_past0002",
  });
  assert(revealed.nodes.some((n) => n.key === "ag_past0002"), "ensureVisibleHandle opens default-collapsed past tree");

  // Regression: hiding subagents via matchedHandles with filterActive=false must
  // NOT disable ended-ephemeral pruning or default collapse of fully-past trees.
  const nonSubagentHandles = new Set(records.map((r) => r.handle));
  const subagentFiltered = buildLineageForest(records, {
    matchedHandles: nonSubagentHandles,
    filterActive: false,
    defaultCollapsePastTrees: true,
    hideEndedNoiseEphemeral: true,
  });
  equal(subagentFiltered.hiddenEphemeralCount, 1, "subagent hiding (filterActive=false) still prunes ended ephemeral noise");
  assert(!subagentFiltered.nodes.some((n) => n.key === "ag_eph00001"), "unnamed ended ephemeral leaf still hidden when filterActive=false");
  const pastRootWithSubFilter = subagentFiltered.nodes.find((n) => n.key === "ag_past0001")!;
  equal(pastRootWithSubFilter.collapsed, true, "fully-past tree still collapses by default when filterActive=false");
}

console.log("agent_lineage unit tests PASS");
