const assert = {
  ok(cond: unknown, msg?: string): void {
    if (!cond) throw new Error(msg ?? "Assertion failed");
  },
  equal(actual: unknown, expected: unknown, msg?: string): void {
    if (!Object.is(actual, expected)) {
      throw new Error(msg ?? `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
  },
  deepEqual(actual: unknown, expected: unknown, msg?: string): void {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a !== e) throw new Error(msg ?? `Expected ${e}, got ${a}`);
  },
};
import {
  applyStoredWeights,
  extractSplitWeights,
  leaf,
  leafEntries,
  moveLeaf,
  replaceLeafSession,
  sameSession,
  sessionKey,
  split,
  type SessionSelector,
} from "../src/workspace_model";
import {
  migrateSleepingPanePreferences,
  migrateWorkspaceDeviceStateForSessionRename,
  pruneSleepingLeaves,
  readSleepingPaneKeys,
  resetSleepingMemoryCacheForTests,
  setPaneSleepingPreference,
  type SleepScope,
  type WorkspaceSlotKey,
} from "../src/workspace_sleep_preferences";

class MemoryStorage implements Storage {
  private readonly map = new Map<string, string>();
  get length(): number { return this.map.size; }
  clear(): void { this.map.clear(); }
  getItem(key: string): string | null { return this.map.get(key) ?? null; }
  key(index: number): string | null { return [...this.map.keys()][index] ?? null; }
  removeItem(key: string): void { this.map.delete(key); }
  setItem(key: string, value: string): void { this.map.set(key, value); }
}

function makeFakeWindow(local: Storage, session: Storage): Window {
  return { localStorage: local, sessionStorage: session } as unknown as Window;
}

const sel = (name: string): SessionSelector => Object.freeze({ realm: "local", server: "default", name });

// 1. Anchor slot keys remain stable across layout moves and weight hydration.
{
  const a = sel("alpha");
  const b = sel("beta");
  const c = sel("gamma");
  const tree = split("row", [leaf(a), split("column", [leaf(b), leaf(c)], [40, 60])], [35, 65]);
  const slotA: WorkspaceSlotKey = sessionKey(a);
  const slotB: WorkspaceSlotKey = sessionKey(b);
  const slotC: WorkspaceSlotKey = sessionKey(c);

  const weights = extractSplitWeights(tree);
  const reset = split("row", [leaf(a), split("column", [leaf(b), leaf(c)], [50, 50])], [50, 50]);
  const restored = applyStoredWeights(reset, weights);
  assert.deepEqual(
    leafEntries(restored).map((entry) => entry.key),
    [slotA, slotB, slotC],
    "restored weights must preserve anchor slot keys",
  );
  assert.deepEqual(extractSplitWeights(restored), weights);

  const swapped = moveLeaf(tree, slotA, slotC, "center");
  assert.equal(swapped.ok, true);
  if (swapped.ok) {
    assert.deepEqual(
      new Set(leafEntries(swapped.value).map((entry) => entry.key)),
      new Set([slotA, slotB, slotC]),
      "swapping placements preserves all anchor slot keys",
    );
  }
}

// 2. Device-local sleeping preferences stay anchored to SlotKey and migrate cleanly on rename / promotion.
{
  resetSleepingMemoryCacheForTests();
  const local = new MemoryStorage();
  const session = new MemoryStorage();
  const win = makeFakeWindow(local, session);

  const slotA: WorkspaceSlotKey = sessionKey(sel("alpha"));
  const slotB: WorkspaceSlotKey = sessionKey(sel("beta"));
  const slotRenamed: WorkspaceSlotKey = sessionKey(sel("alpha-renamed"));
  const scratchScope: SleepScope = { kind: "scratch", id: "scratch-1" };
  const savedScope: SleepScope = { kind: "saved", id: "ws-1" };

  setPaneSleepingPreference(scratchScope, slotA, true, win);
  setPaneSleepingPreference(scratchScope, slotB, true, win);
  migrateSleepingPanePreferences(scratchScope, savedScope, win);
  assert.deepEqual([...readSleepingPaneKeys(savedScope, win)].sort(), [slotA, slotB]);

  migrateWorkspaceDeviceStateForSessionRename(slotA, slotRenamed, win);
  assert.deepEqual([...readSleepingPaneKeys(savedScope, win)].sort(), [slotRenamed, slotB]);

  pruneSleepingLeaves(savedScope, new Set<WorkspaceSlotKey>([slotRenamed]), win);
  assert.deepEqual([...readSleepingPaneKeys(savedScope, win)], [slotRenamed]);
}

// 3. Replacing an anchor leaf's session yields a distinct anchor SlotKey while keeping the other slots stable.
{
  const a = sel("alpha");
  const b = sel("beta");
  const d = sel("delta");
  const tree = split("row", [leaf(a), leaf(b)], [50, 50]);
  const entries = leafEntries(tree);
  const replaced = replaceLeafSession(tree, entries[0]!.path, d);
  assert.equal(replaced.ok, true);
  if (replaced.ok) {
    const nextEntries = leafEntries(replaced.value);
    assert.equal(nextEntries[0]!.key, sessionKey(d));
    assert.equal(sameSession(nextEntries[0]!.leaf.session, d), true);
    assert.equal(nextEntries[1]!.key, sessionKey(b));
  }
}

console.log("workspace_slot_keys unit tests passed");
