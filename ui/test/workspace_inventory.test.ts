import { nextInventoryReadOrder } from "../src/inventory_read_order";
import { WorkspaceInventory } from "../src/workspace_page";
import type { DashboardInventory } from "../src/dashboard";

const assert = (value: unknown, message: string): void => { if (!value) throw new Error(message); };

// Each fetch is held until the test resolves it, so the order in which reads
// start and finish is chosen by the test.
function heldReads() {
  const reads: { resolve: (inventory: DashboardInventory) => void; signal: AbortSignal }[] = [];
  const fetch = (signal: AbortSignal) => new Promise<DashboardInventory>((resolve) => { reads.push({ resolve, signal }); });
  return { reads, fetch };
}
const inventory = (label: string): DashboardInventory => ({ realms: [{ name: label, displayName: label, uid: 0, servers: [] }], detachedAliases: [] } as unknown as DashboardInventory);
const label = (snapshot: { inventory: DashboardInventory }) => snapshot.inventory.realms[0]?.name;

async function main(): Promise<void> {
  {
    // Callers without a save share one read and its snapshot.
    const { reads, fetch } = heldReads();
    const shared = new WorkspaceInventory(fetch);
    const a = shared.snapshot(undefined, 0), b = shared.snapshot(undefined, 0);
    assert(reads.length === 1, "two callers did not share one read");
    reads[0]!.resolve(inventory("first"));
    const [first, second] = await Promise.all([a, b]);
    assert(first === second && label(first) === "first", "shared callers received different snapshots");
    assert(await shared.snapshot(undefined, -1) === first, "a newer snapshot was not reused");
  }
  {
    // A snapshot read before a save is not reused for a caller that needs a
    // read after it, even when it is newer than that caller's last snapshot.
    const { reads, fetch } = heldReads();
    const shared = new WorkspaceInventory(fetch);
    const before = shared.snapshot(undefined, 0);
    reads[0]!.resolve(inventory("before-save"));
    await before;
    const fence = nextInventoryReadOrder();
    const after = shared.snapshot(undefined, -1, fence);
    assert(reads.length === 2, "a snapshot read before the save was reused");
    reads[1]!.resolve(inventory("after-save"));
    const snapshot = await after;
    assert(label(snapshot) === "after-save" && snapshot.readOrder > fence, "the snapshot does not follow the save");
  }
  {
    // A read in flight since before a save is not joined. It still serves its
    // own callers, and when it finishes last it does not replace the later read.
    const { reads, fetch } = heldReads();
    const shared = new WorkspaceInventory(fetch);
    const sibling = shared.snapshot(undefined, 0);
    const fence = nextInventoryReadOrder();
    const waiter = new AbortController();
    const after = shared.snapshot(waiter.signal, 0, fence);
    assert(reads.length === 2, "a read started before the save was joined");
    reads[1]!.resolve(inventory("after-save"));
    assert(label(await after) === "after-save", "the caller after the save did not receive the later read");
    reads[0]!.resolve(inventory("before-save"));
    const siblingSnapshot = await sibling;
    assert(!reads[0]!.signal.aborted, "the shared read was cancelled for its other callers");
    assert(label(siblingSnapshot) === "after-save", "the earlier read's callers did not receive the later result");
    assert(label(shared.latest()!) === "after-save", "an earlier read replaced a later one");
  }
  {
    // Detaching one waiter never cancels the shared read.
    const { reads, fetch } = heldReads();
    const shared = new WorkspaceInventory(fetch);
    const waiter = new AbortController();
    const detached = shared.snapshot(waiter.signal, 0).then(() => "settled", () => "detached");
    const other = shared.snapshot(undefined, 0);
    waiter.abort();
    assert(await detached === "detached" && !reads[0]!.signal.aborted, "detaching a waiter cancelled the shared read");
    reads[0]!.resolve(inventory("shared"));
    assert(label(await other) === "shared", "the other caller lost the shared read");
  }
  {
    // Per-target handle reuse: consuming pane A's handle from generation 2 must
    // still let sibling pane B claim its untouched handle from generation 2
    // without triggering an extra /api/inventory fetch, while re-requesting A's
    // already-spent handle forces generation 3.
    const { reads, fetch } = heldReads();
    const shared = new WorkspaceInventory(fetch);
    const invWith = (gen: number, handleTtlSeconds?: number): DashboardInventory => ({
      realms: [{
        name: "local",
        displayName: "Local",
        uid: 1000,
        servers: [{
          realm: "local",
          label: "private",
          status: "ok",
          canCreate: true,
          sessions: [
            { handles: { alias: `a-${gen}`, observe: `o1-${gen}`, control: `c1-${gen}` }, realm: "local", uid: 1000, server: "private", serverStatus: "ok", sessionId: "$1", name: "ws01", width: 80, height: 24, attached: 0, activity: 1, aliases: [], draftScope: "scope-1" },
            { handles: { alias: `b-${gen}`, observe: `o2-${gen}`, control: `c2-${gen}` }, realm: "local", uid: 1000, server: "private", serverStatus: "ok", sessionId: "$2", name: "ws02", width: 80, height: 24, attached: 0, activity: 1, aliases: [], draftScope: "scope-2" },
          ],
        }],
      }],
      detachedAliases: [],
      ...(handleTtlSeconds !== undefined ? { handleTtlSeconds } : {}),
    });
    const p1 = shared.snapshot(undefined, 0, 0, { incarnationKey: "scope-1", mode: "control" });
    reads[0]!.resolve(invWith(1, 30));
    const snap1 = await p1;
    shared.markHandleConsumed("c1-1", snap1.generation);
    assert(shared.handleTtlMs() === 30_000, "handleTtlMs did not derive from handleTtlSeconds");
    assert(shared.cachedHandleMaxAgeMs() === 15_000, "cachedHandleMaxAgeMs did not scale with 30 s server TTL");
    assert(shared.sourceBindingSkipAfterMs() === 25_500, "sourceBindingSkipAfterMs did not scale with 30 s server TTL");

    const snapForSibling = await shared.snapshot(undefined, 0, 0, { incarnationKey: "scope-2", mode: "control" });
    assert(reads.length === 1 && snapForSibling === snap1, "sibling pane with unconsumed handle triggered an extra inventory fetch");

    const p3 = shared.snapshot(undefined, 0, 0, { incarnationKey: "scope-1", mode: "control" });
    assert(reads.length === 2, "requesting an already-consumed target handle did not force a fresh fetch");
    reads[1]!.resolve(invWith(2, 1));
    await p3;
    assert(shared.cachedHandleMaxAgeMs() === 0, "1 s server TTL must disable cached handle reuse");
    assert(shared.sourceBindingSkipAfterMs() === 1_000, "1 s server TTL must skip source binding after 1 s");
  }
  {
    // Inventory freshness must be measured from request start, treat near-expiry
    // snapshotExpiresAt (< 1 s) as spent (0 ms, never default 120 s), and enforce
    // handle freshness inside per-target snapshot reuse.
    const origNow = Date.now;
    let fakeNow = 100_000;
    Date.now = () => fakeNow;
    try {
      const { reads, fetch } = heldReads();
      const shared = new WorkspaceInventory(fetch);
      const mkInv = (gen: number, extra: Readonly<{ handleTtlSeconds?: number; snapshotExpiresAt?: number }>): DashboardInventory => ({
        realms: [{
          name: "local",
          displayName: "Local",
          uid: 1000,
          servers: [{
            realm: "local",
            label: "private",
            status: "ok",
            canCreate: true,
            sessions: [
              { handles: { alias: `a-${gen}`, observe: `o1-${gen}`, control: `c1-${gen}` }, realm: "local", uid: 1000, server: "private", serverStatus: "ok", sessionId: "$1", name: "ws01", width: 80, height: 24, attached: 0, activity: 1, aliases: [], draftScope: "scope-1" },
              { handles: { alias: `b-${gen}`, observe: `o2-${gen}`, control: `c2-${gen}` }, realm: "local", uid: 1000, server: "private", serverStatus: "ok", sessionId: "$2", name: "ws02", width: 80, height: 24, attached: 0, activity: 1, aliases: [], draftScope: "scope-2" },
            ],
          }],
        }],
        detachedAliases: [],
        ...extra,
      });

      // 4 s handle delivered after 5 s in flight -> already spent on arrival!
      const pSlow = shared.snapshot(undefined, 0, 0, { incarnationKey: "scope-1", mode: "control" });
      fakeNow += 5_000;
      reads[0]!.resolve(mkInv(1, { handleTtlSeconds: 4 }));
      await pSlow;
      assert(shared.latestAgeMs() === 5_000, `expected age 5000 ms accounting for in-flight latency, got ${shared.latestAgeMs()}`);
      assert(!shared.isCurrentFreshForHandles(), "4 s handle delivered after 5 s in flight must not be treated as fresh");
      const pAfterSlow = shared.snapshot(undefined, 0, 0, { incarnationKey: "scope-2", mode: "control" });
      assert(reads.length === 2, "per-target snapshot reused an expired handle delivered after a slow fetch");

      // Expiry-only fallback with 800 ms remaining must yield 0 ms TTL (not 120 s default).
      reads[1]!.resolve(mkInv(2, { snapshotExpiresAt: fakeNow + 800 }));
      await pAfterSlow;
      assert(shared.handleTtlMs() === 0, `expected 0 ms TTL for 800 ms remaining expiry-only snapshot, got ${shared.handleTtlMs()}`);
      assert(shared.cachedHandleMaxAgeMs() === 0, "near-expiry snapshot must disable cached handle reuse");
      assert(!shared.isCurrentFreshForHandles(), "near-expiry snapshot must not be fresh for handles");

      // Fresh 4 s handle reused immediately, then rejected after 30 s even if target handle is unconsumed.
      const pFresh = shared.snapshot(undefined, 0, 0, { incarnationKey: "scope-1", mode: "control" });
      assert(reads.length === 3, "near-expiry snapshot did not force a fresh read");
      reads[2]!.resolve(mkInv(3, { handleTtlSeconds: 4 }));
      const snap3 = await pFresh;
      assert(shared.isCurrentFreshForHandles(), "fresh 4 s handle should be reusable immediately");
      const siblingImmediate = await shared.snapshot(undefined, 0, 0, { incarnationKey: "scope-2", mode: "control" });
      assert(reads.length === 3 && siblingImmediate === snap3, "immediate sibling should share fresh 4 s snapshot");
      fakeNow += 30_000;
      const pAged = shared.snapshot(undefined, 0, 0, { incarnationKey: "scope-2", mode: "control" });
      assert(reads.length === 4, "30 s aged 4 s-TTL snapshot was reused for an unconsumed handle");
      reads[3]!.resolve(mkInv(4, { handleTtlSeconds: 120 }));
      await pAged;
    } finally {
      Date.now = origNow;
    }
  }
  console.log("workspace inventory read order tests passed");
}

// An unhandled rejection fails the run.
void main();
