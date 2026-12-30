import { leaf, sessionKey, split, type SessionSelector } from "../src/workspace_model";
import {
  WORKSPACE_STACK_MEMBER_CAP,
  WORKSPACE_STACKS_STORAGE_KEY,
  SCRATCH_STACKS_STORAGE_KEY,
  activateTabInSlot,
  addTabToSlot,
  canAddTabToSlot,
  combineSlotIntoTarget,
  mergeSurvivingExtraTabs,
  migrateWorkspaceStacks,
  migrateWorkspaceStacksForSessionRename,
  moveTabBetweenSlots,
  pruneWorkspaceStacksSavedWorkspaces,
  readStoredWorkspaceStacks,
  reconcileWorkspaceStacks,
  removeMemberFromStoredStacks,
  removeTabFromSlot,
  renameSessionInStacksState,
  renameSessionInStoredStacks,
  reorderTabInSlot,
  replaceAnchorInStacksState,
  replaceMemberInSlot,
  replaceMemberInStoredStacks,
  resetWorkspaceStacksMemoryCacheForTests,
  serializeWorkspaceStacks,
  slotActiveKey,
  slotActiveSelector,
  slotMembers,
  slotOfSelector,
  splitTabOutOfSlot,
  storedWorkspaceTotalMembers,
  totalWorkspaceMemberCount,
  workspaceHasSelector,
  writeStoredWorkspaceStacks,
  type WorkspaceStacksScope,
} from "../src/workspace_stacks";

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
const key = (name: string): string => sessionKey(sel(name));

// 1. Reconcile enforces anchor ownership, global uniqueness, and WORKSPACE_STACK_MEMBER_CAP (12).
{
  const tree = split("row", [leaf(sel("s1")), leaf(sel("s2"))], [50, 50]);
  const stored = {
    [key("s1")]: {
      members: [sel("s1"), sel("s3"), sel("s2"), sel("s4"), sel("s3")], // s2 collides with slot 2 anchor; s3 dup
      activeKey: key("s4"),
    },
    [key("s2")]: {
      members: [sel("s2"), sel("s4"), sel("s5")], // s4 already taken by slot 1
      activeKey: key("s999"), // missing -> falls back to anchor s2
    },
    [key("deleted")]: {
      members: [sel("deleted"), sel("s6")],
      activeKey: key("s6"),
    },
  };
  const state = reconcileWorkspaceStacks(tree, stored);
  assert.deepEqual(slotMembers(state, key("s1")).map((s) => s.name), ["s1", "s3", "s4"]);
  assert.equal(slotActiveKey(state, key("s1")), key("s4"));
  assert.deepEqual(slotMembers(state, key("s2")).map((s) => s.name), ["s2", "s5"]);
  assert.equal(slotActiveKey(state, key("s2")), key("s2"));
  assert.equal(state.has(key("deleted")), false);
  assert.equal(totalWorkspaceMemberCount(state), 5);
}

// 2. Cap enforcement: 6 slots + 6 extra tabs = 12 max members; 13th is refused.
{
  const sixSlots = split("row", [
    split("column", [leaf(sel("a1")), leaf(sel("a2")), leaf(sel("a3"))], [34, 33, 33]),
    split("column", [leaf(sel("a4")), leaf(sel("a5")), leaf(sel("a6"))], [34, 33, 33]),
  ], [50, 50]);
  let state = reconcileWorkspaceStacks(sixSlots);
  assert.equal(totalWorkspaceMemberCount(state), 6);
  for (let i = 7; i <= WORKSPACE_STACK_MEMBER_CAP; i += 1) {
    assert.equal(canAddTabToSlot(state, key("a1"), sel(`a${i}`)), true);
    state = addTabToSlot(state, key("a1"), sel(`a${i}`))!;
  }
  assert.equal(totalWorkspaceMemberCount(state), WORKSPACE_STACK_MEMBER_CAP);
  assert.equal(canAddTabToSlot(state, key("a2"), sel("a13")), false);
  assert.equal(addTabToSlot(state, key("a2"), sel("a13")), undefined);
  assert.equal(canAddTabToSlot(state, key("a2"), sel("a7")), false, "global uniqueness blocks duplicate across slots");
}

// 3. Activate, reorder, remove non-anchor, remove anchor (promotes next remaining member).
{
  const tree = split("row", [leaf(sel("s1")), leaf(sel("s2"))], [50, 50]);
  let state = reconcileWorkspaceStacks(tree);
  state = addTabToSlot(state, key("s1"), sel("s3"))!;
  state = addTabToSlot(state, key("s1"), sel("s4"))!;
  assert.equal(slotActiveSelector(state, key("s1"))?.name, "s4");

  state = activateTabInSlot(state, key("s1"), key("s3"));
  assert.equal(slotActiveSelector(state, key("s1"))?.name, "s3");

  state = reorderTabInSlot(state, key("s1"), key("s4"), key("s1"));
  assert.deepEqual(slotMembers(state, key("s1")).map((s) => s.name), ["s4", "s1", "s3"]);

  // Remove active non-anchor s3 -> selects left neighbour s1.
  const rmNonAnchor = removeTabFromSlot(state, key("s1"), key("s3"));
  if (rmNonAnchor.kind !== "updated") throw new Error("expected updated");
  state = rmNonAnchor.state;
  assert.equal(rmNonAnchor.nextActive.name, "s1");
  assert.deepEqual(slotMembers(state, key("s1")).map((s) => s.name), ["s4", "s1"]);

  // Remove anchor s1 -> promotes s4 to be the new anchor leaf and slot key!
  const rmAnchor = removeTabFromSlot(state, key("s1"), key("s1"));
  if (rmAnchor.kind !== "promote_anchor") throw new Error("expected promote_anchor");
  assert.equal(rmAnchor.oldSlotKey, key("s1"));
  assert.equal(rmAnchor.newSlotKey, key("s4"));
  assert.equal(rmAnchor.newAnchor.name, "s4");
  assert.equal(rmAnchor.nextActive.name, "s4");
  assert.deepEqual(slotMembers(rmAnchor.state, key("s4")).map((s) => s.name), ["s4"]);
  // Single-member slots are omitted from serialized storage.
  assert.deepEqual(serializeWorkspaceStacks(rmAnchor.state), {});
}

// 4. Combine slots, move tab between slots, split tab out (including splitting anchor out!).
{
  const tree = split("row", [leaf(sel("s1")), leaf(sel("s2"))], [50, 50]);
  let state = reconcileWorkspaceStacks(tree);
  state = addTabToSlot(state, key("s1"), sel("s3"))!;
  state = addTabToSlot(state, key("s2"), sel("s4"))!;

  // Move non-anchor s3 from slot 1 to slot 2 before s2.
  const moved = moveTabBetweenSlots(state, key("s1"), key("s3"), key("s2"), key("s2"));
  if (moved.kind !== "moved") throw new Error("expected moved");
  assert.equal(moved.collapseFromSlot, false);
  assert.equal(moved.promoteAnchor, undefined);
  assert.deepEqual(slotMembers(moved.state, key("s1")).map((s) => s.name), ["s1"]);
  assert.deepEqual(slotMembers(moved.state, key("s2")).map((s) => s.name), ["s3", "s2", "s4"]);
  assert.equal(slotActiveSelector(moved.state, key("s2"))?.name, "s3");

  // Split anchor s2 out of slot 2 ([s3, s2, s4]) -> s3 promoted to anchor of old slot, s2 gets its own slot!
  const splitOut = splitTabOutOfSlot(moved.state, key("s2"), key("s2"));
  if (splitOut.kind !== "split_out") throw new Error("expected split_out");
  assert.equal(splitOut.tab.name, "s2");
  assert.equal(splitOut.promoteAnchor?.newAnchor.name, "s3");
  assert.deepEqual(slotMembers(splitOut.state, key("s3")).map((s) => s.name), ["s3", "s4"]);
  assert.deepEqual(slotMembers(splitOut.state, key("s2")).map((s) => s.name), ["s2"]);

  // Combine slot s3 ([s3, s4]) into slot s1 ([s1]) -> [s1, s3, s4].
  const combined = combineSlotIntoTarget(splitOut.state, key("s3"), key("s1"));
  if (combined.kind !== "combined") throw new Error("expected combined");
  assert.deepEqual(slotMembers(combined.state, key("s1")).map((s) => s.name), ["s1", "s3", "s4"]);
  assert.equal(combined.state.has(key("s3")), false);
  assert.equal(slotOfSelector(combined.state, sel("s4")), key("s1"));
  assert.equal(workspaceHasSelector(combined.state, sel("s4")), true);
}

// 5. Storage persistence: scratch -> saved migration, rename across all scopes, and workspace pruning.
{
  resetWorkspaceStacksMemoryCacheForTests();
  const local = new MemoryStorage();
  const session = new MemoryStorage();
  const win = makeFakeWindow(local, session);
  const scratch: WorkspaceStacksScope = { kind: "scratch", id: "sc-1" };
  const savedA: WorkspaceStacksScope = { kind: "saved", id: "ws-a" };
  const savedB: WorkspaceStacksScope = { kind: "saved", id: "ws-b" };

  const tree = split("row", [leaf(sel("s1")), leaf(sel("s2"))], [50, 50]);
  let state = addTabToSlot(reconcileWorkspaceStacks(tree), key("s1"), sel("s3"))!;
  writeStoredWorkspaceStacks(scratch, state, win);
  assert.ok(session.getItem(SCRATCH_STACKS_STORAGE_KEY) !== null);
  assert.equal(local.getItem(WORKSPACE_STACKS_STORAGE_KEY), null);

  migrateWorkspaceStacks(scratch, savedA, win);
  assert.equal(readStoredWorkspaceStacks(scratch, win), undefined);
  assert.deepEqual(readStoredWorkspaceStacks(savedA, win)?.[key("s1")]?.members.map((s) => s.name), ["s1", "s3"]);

  writeStoredWorkspaceStacks(savedB, state, win);
  // Rename anchor s1 -> s1-renamed AND non-anchor s3 -> s3-renamed.
  state = renameSessionInStacksState(state, sel("s1"), sel("s1-renamed"));
  assert.equal(state.has(key("s1-renamed")), true);
  assert.equal(state.has(key("s1")), false);

  migrateWorkspaceStacksForSessionRename(sel("s1"), sel("s1-renamed"), win);
  migrateWorkspaceStacksForSessionRename(sel("s3"), sel("s3-renamed"), win);
  const afterRename = readStoredWorkspaceStacks(savedA, win);
  assert.equal(afterRename?.[key("s1")], undefined);
  assert.deepEqual(afterRename?.[key("s1-renamed")]?.members.map((s) => s.name), ["s1-renamed", "s3-renamed"]);
  assert.equal(afterRename?.[key("s1-renamed")]?.activeKey, key("s3-renamed"));

  pruneWorkspaceStacksSavedWorkspaces(new Set(["ws-a"]), win);
  assert.ok(readStoredWorkspaceStacks(savedA, win) !== undefined);
  assert.equal(readStoredWorkspaceStacks(savedB, win), undefined);
}

// 6. Opus review helpers: replaceMemberInSlot, renameSessionInStoredStacks, mergeSurvivingExtraTabs.
{
  const tree = split("row", [leaf(sel("s1")), leaf(sel("s2"))], [50, 50]);
  let state = reconcileWorkspaceStacks(tree);
  state = addTabToSlot(state, key("s1"), sel("s3"))!;
  state = addTabToSlot(state, key("s1"), sel("s4"))!;

  // replaceMemberInSlot replaces non-anchor member in place, preserves order and active key,
  // refuses replacing the anchor or colliding with another workspace member.
  assert.equal(replaceMemberInSlot(state, key("s1"), key("s1"), sel("s9")), undefined, "cannot replace anchor via replaceMemberInSlot");
  assert.equal(replaceMemberInSlot(state, key("s1"), key("s3"), sel("s2")), undefined, "cannot replace with duplicate in another slot");
  const replaced = replaceMemberInSlot(state, key("s1"), key("s4"), sel("s5"));
  assert.ok(replaced !== undefined);
  assert.deepEqual(slotMembers(replaced!, key("s1")).map((s) => s.name), ["s1", "s3", "s5"]);
  assert.equal(slotActiveKey(replaced!, key("s1")), key("s5"));

  // renameSessionInStoredStacks rewrites anchor keys, members, and activeKey without touching other slots.
  const storedBefore = serializeWorkspaceStacks(replaced!);
  const afterAnchorRename = renameSessionInStoredStacks(storedBefore, sel("s1"), sel("s1-new"));
  assert.equal(afterAnchorRename?.[key("s1")], undefined);
  assert.deepEqual(afterAnchorRename?.[key("s1-new")]?.members.map((s) => s.name), ["s1-new", "s3", "s5"]);
  assert.equal(afterAnchorRename?.[key("s1-new")]?.activeKey, key("s5"));
  const afterActiveRename = renameSessionInStoredStacks(afterAnchorRename, sel("s5"), sel("s5-new"));
  assert.deepEqual(afterActiveRename?.[key("s1-new")]?.members.map((s) => s.name), ["s1-new", "s3", "s5-new"]);
  assert.equal(afterActiveRename?.[key("s1-new")]?.activeKey, key("s5-new"));

  // mergeSurvivingExtraTabs preserves extra tabs opened on surviving slots while skipping
  // sessions already owned by the restored layout and respecting WORKSPACE_STACK_MEMBER_CAP.
  const restoredTree = split("row", [leaf(sel("s1")), leaf(sel("s2")), leaf(sel("s6"))], [34, 33, 33]);
  const restored = reconcileWorkspaceStacks(restoredTree);
  let live = reconcileWorkspaceStacks(split("row", [leaf(sel("s1")), leaf(sel("s2"))], [50, 50]));
  live = addTabToSlot(live, key("s1"), sel("s6"))!; // s6 is already in restoredTree -> must NOT duplicate
  live = addTabToSlot(live, key("s1"), sel("s7"))!; // unrelated extra tab on surviving slot s1 -> must survive Undo!
  const merged = mergeSurvivingExtraTabs(restored, live);
  assert.deepEqual(slotMembers(merged, key("s1")).map((s) => s.name), ["s1", "s7"]);
  assert.deepEqual(slotMembers(merged, key("s6")).map((s) => s.name), ["s6"]);
  assert.equal(totalWorkspaceMemberCount(merged), 4);
}

// 7. Astra review fixes: global dedup on rename (H2), Undo delta helpers & anchor replace (H3/M4),
//    and destination-first scratch migration on localStorage quota failure (M6).
{
  const tree = split("row", [leaf(sel("s1")), leaf(sel("s2"))], [50, 50]);
  let state = reconcileWorkspaceStacks(tree);
  state = addTabToSlot(state, key("s1"), sel("s3"))!;
  state = addTabToSlot(state, key("s2"), sel("s4"))!; // stale missing member s4 in slot 2
  // Rename s3 -> s4: slot 1 owns the renamed live session s4, so slot 2's stale s4 must be deduplicated!
  const renamedLive = renameSessionInStacksState(state, sel("s3"), sel("s4"));
  assert.deepEqual(slotMembers(renamedLive, key("s1")).map((s) => s.name), ["s1", "s4"]);
  assert.deepEqual(slotMembers(renamedLive, key("s2")).map((s) => s.name), ["s2"]);

  // Same global dedup for stored snapshots (Undo & storage scopes):
  const storedBefore = serializeWorkspaceStacks(state);
  const renamedStored = renameSessionInStoredStacks(storedBefore, sel("s3"), sel("s4"));
  assert.deepEqual(renamedStored?.[key("s1")]?.members.map((s) => s.name), ["s1", "s4"]);
  assert.equal(renamedStored?.[key("s2")], undefined, "slot 2 drops back to single anchor after stale duplicate is stripped");

  // Anchor ownership wins over non-anchor rename collision:
  const renamedToAnchor = renameSessionInStacksState(state, sel("s3"), sel("s2"));
  assert.deepEqual(slotMembers(renamedToAnchor, key("s1")).map((s) => s.name), ["s1"]);
  assert.deepEqual(slotMembers(renamedToAnchor, key("s2")).map((s) => s.name), ["s2", "s4"]);

  // Undo delta helpers: replaceMemberInStoredStacks & removeMemberFromStoredStacks.
  const replacedUndo = replaceMemberInStoredStacks(storedBefore, key("s1"), key("s3"), sel("s9"), new Set([key("s1"), key("s2")]));
  assert.deepEqual(replacedUndo?.[key("s1")]?.members.map((s) => s.name), ["s1", "s9"]);
  const removedUndo = removeMemberFromStoredStacks(replacedUndo, key("s1"), key("s9"));
  assert.equal(removedUndo?.[key("s1")], undefined);

  // replaceAnchorInStacksState preserves extra tabs when anchor is replaced.
  const reanchored = replaceAnchorInStacksState(state, key("s1"), sel("s8"));
  assert.equal(reanchored.has(key("s1")), false);
  assert.deepEqual(slotMembers(reanchored, key("s8")).map((s) => s.name), ["s8", "s3"]);
  assert.equal(storedWorkspaceTotalMembers(tree, storedBefore), 4);

  // M6: migrateWorkspaceStacks writes destination FIRST and retains source when localStorage throws!
  resetWorkspaceStacksMemoryCacheForTests();
  const throwingLocal = new MemoryStorage();
  throwingLocal.setItem = () => { throw new Error("QuotaExceededError"); };
  const session = new MemoryStorage();
  const win = makeFakeWindow(throwingLocal, session);
  const scratch: WorkspaceStacksScope = { kind: "scratch", id: "sc-quota" };
  const saved: WorkspaceStacksScope = { kind: "saved", id: "ws-quota" };
  assert.equal(writeStoredWorkspaceStacks(scratch, state, win), true);
  assert.equal(migrateWorkspaceStacks(scratch, saved, win), false, "failed destination write must return false");
  assert.ok(session.getItem(SCRATCH_STACKS_STORAGE_KEY)?.includes("s3"), "scratch source must be retained when destination localStorage write fails");
}

console.log("workspace_stacks unit tests passed");
