import {
  QUICK_SHELL_PANE_CAP,
  paneKeys,
} from "../src/quick_shell_layout";
import {
  activeShellOf,
  alignPairSlots,
  closeSlotToNeighbour,
  createPairSlots,
  dropShellOnSlot,
  dropSlotOnSlot,
  moveShellToSlotStrip,
  moveSlotInDirection,
  orderedSlots,
  reconcileSlots,
  renameShellInSlots,
  selectShellInSlots,
  slotLayoutShape,
  slotOfShell,
  swapSlots,
  visibleShellIds,
  type QuickShellSlotState,
} from "../src/quick_shell_slots";
import { DOCK_ZONES } from "../src/workspace_model";

function equal(actual: unknown, expected: unknown, label: string): void {
  const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (a !== b) throw new Error(`${label}:\n  expected ${b}\n  got      ${a}`);
}

function ok(value: unknown, label: string): void {
  if (!value) throw new Error(label);
}

function checkInvariants(state: QuickShellSlotState, ordered: readonly string[], label: string): void {
  const keys = paneKeys(state.tree);
  ok(keys.length >= 2 && keys.length <= QUICK_SHELL_PANE_CAP, `${label}: slot count ${keys.length}`);
  equal([...state.slots.keys()].sort(), [...keys].sort(), `${label}: slot map keys match tree leaves`);
  ok(state.slots.has(state.activeSlotId), `${label}: activeSlotId exists`);
  const seen = new Set<string>();
  const orderIndex = new Map(ordered.map((id, i) => [id, i]));
  for (const slot of state.slots.values()) {
    ok(slot.members.length >= 1, `${label}: slot ${slot.id} non-empty`);
    ok(slot.members.includes(slot.activeId), `${label}: slot ${slot.id} active in members`);
    let prev = -1;
    for (const id of slot.members) {
      ok(!seen.has(id), `${label}: duplicate member ${id}`);
      seen.add(id);
      const idx = orderIndex.get(id);
      ok(idx !== undefined, `${label}: member ${id} is live`);
      ok(idx! > prev, `${label}: slot ${slot.id} members follow global order`);
      prev = idx!;
    }
  }
  equal(seen.size, ordered.length, `${label}: partition covers every shell`);
}

function testPairCreationAndReconcile(): void {
  const s1 = createPairSlots(["1", "2", "3"], "1", "2", "row", 50)!;
  checkInvariants(s1, ["1", "2", "3"], "pair 1|2,3");
  equal(slotLayoutShape(s1, true), "row([1*],[2*,3])", "reading order preserved on pair split");
  equal(activeShellOf(s1), "2", "partner slot active by default");
  equal(visibleShellIds(s1), ["1", "2"], "visible shells in reading order");

  const s2 = createPairSlots(["1", "2", "3"], "2", "3", "column", 45, "first")!;
  checkInvariants(s2, ["1", "2", "3"], "pair 1,2|3");
  equal(slotLayoutShape(s2, true), "column([1,2*],[3*])", "active first keeps leading members");
  equal(activeShellOf(s2), "2", "first slot active when requested");

  // Reconcile adds a new shell into active slot.
  const withNew = reconcileSlots(s1, ["1", "2", "3", "4"], { preferActiveShellId: "4" })!;
  checkInvariants(withNew, ["1", "2", "3", "4"], "new shell joins active slot");
  equal(slotLayoutShape(withNew, true), "row([1*],[2,3,4*])", "new shell lands in active slot p2");

  // Rename provisional -> real ID preserves slot ownership and active tab.
  const renamed = renameShellInSlots(withNew, "4", "real-4");
  checkInvariants(renamed, ["1", "2", "3", "real-4"], "provisional rename");
  equal(activeShellOf(renamed), "real-4", "active shell updated on rename");

  // Removing active shell falls back to sibling in same slot before collapsing.
  const afterCloseActive = reconcileSlots(renamed, ["1", "2", "3"])!;
  checkInvariants(afterCloseActive, ["1", "2", "3"], "close active in multi-tab slot");
  equal(slotLayoutShape(afterCloseActive, true), "row([1*],[2,3*])", "sibling 3 takes active inside p2");

  // Removing sole shell of p1 collapses back to single-slot mode.
  equal(reconcileSlots(afterCloseActive, ["2", "3"]), undefined, "collapsing to 1 slot returns undefined");

  // Aligning unarranged pair tracks dock direction.
  const aligned = alignPairSlots(s1, "column", 60);
  equal(slotLayoutShape(aligned, true), "column([1*],[2*,3])", "alignPairSlots updates direction");
}

function testDropsAndStrips(): void {
  const ordered = ["1", "2", "3", "4", "5"];

  // Single-slot edge drop splits shell 2 to the right of remaining shells [1,3,4,5].
  const split1 = dropShellOnSlot(undefined, ordered, "2", "single", "right", { activeId: "1", partnerId: "2" });
  ok(split1.kind === "split", "single-slot right edge creates split");
  if (split1.kind !== "split") return;
  checkInvariants(split1.state, ordered, "single -> split");
  equal(slotLayoutShape(split1.state, true), "row([1*,3,4,5],[2*])", "remaining shells stay in p1, dragged shell opens p2");

  // Edge drop of shell 3 from multi-tab p1 onto bottom of p2 splits out p3.
  const split2 = dropShellOnSlot(split1.state, ordered, "3", "p2", "bottom");
  ok(split2.kind === "split", "multi-tab shell splits to bottom of p2");
  if (split2.kind !== "split") return;
  checkInvariants(split2.state, ordered, "3 slots");
  equal(slotLayoutShape(split2.state, true), "row([1*,4,5],column([2*],[3*]))", "3-slot layout");

  // Edge drop of shell 4 onto its OWN slot p1 top edge splits p4 above p1!
  const split3 = dropShellOnSlot(split2.state, ordered, "4", "p1", "top");
  ok(split3.kind === "split", "can split tab out of its own multi-tab slot");
  if (split3.kind !== "split") return;
  checkInvariants(split3.state, ordered, "4 slots");
  equal(slotLayoutShape(split3.state, true), "row(column([4*],[1*,5]),column([2*],[3*]))", "4-slot grid");

  // At 4 slots, splitting a 5th slot out of p1 is refused, but center-drop onto p3 joins p3!
  equal(dropShellOnSlot(split3.state, ordered, "5", "p3", "right").kind, "invalid", "5th slot refused at cap");
  const joined = dropShellOnSlot(split3.state, ordered, "5", "p3", "center");
  ok(joined.kind === "split", "center-drop joins target slot even at 4 slots");
  if (joined.kind !== "split") return;
  checkInvariants(joined.state, ordered, "joined at cap");
  equal(slotLayoutShape(joined.state, true), "row(column([4*],[1*]),column([2*],[3,5*]))", "shell 5 joined p3 and activated");

  // Sole-tab slot (p4 = [4]) dragged to right of p3 moves slot without exceeding cap or stealing active slot p3.
  const movedSole = dropShellOnSlot(joined.state, ordered, "4", "p3", "right");
  ok(movedSole.kind === "split", "sole-tab slot moves to edge at 4 slots");
  if (movedSole.kind !== "split") return;
  checkInvariants(movedSole.state, ordered, "moved sole-tab slot");
  equal(movedSole.state.activeSlotId, "p3", "moving inactive sole-tab slot preserves active slot p3");
  equal(slotLayoutShape(movedSole.state, true), "row([1*],column([2*],row([3,5*],[4*])))", "p4 moved beside p3");

  // Whole-slot center drop merges active slot p3 ([3, 5*]) into p2 ([2]), collapsing p3 and activating 5 in p2.
  const mergedSlot = dropSlotOnSlot(movedSole.state, ordered, "p3", "p2", "center");
  ok(mergedSlot.kind === "split", "whole-slot center drop merges tabs");
  if (mergedSlot.kind !== "split") return;
  checkInvariants(mergedSlot.state, ordered, "merged whole slot");
  equal(slotLayoutShape(mergedSlot.state, true), "row([1*],column([2,3,5*],[4*]))", "active p3 tabs joined p2 with 5 active");
  equal(mergedSlot.state.activeSlotId, "p2", "active slot moved with merged active p3");

  // Strip drag reorders within p2 ([2, 3, 5] -> [5, 2, 3]).
  const reordered = moveShellToSlotStrip(mergedSlot.state, ordered, "5", "p2", "2");
  ok(reordered.kind === "split" && reordered.nextOrder !== undefined, "strip reorder within slot");
  if (reordered.kind !== "split" || !reordered.nextOrder) return;
  checkInvariants(reordered.state, reordered.nextOrder, "strip reorder");
  equal(slotOfShell(reordered.state, "5")?.members, ["5", "2", "3"], "p2 strip order updated");
  equal(reordered.nextOrder, ["1", "5", "2", "3", "4"], "global tab order updated");

  // Strip drag across slots moves last tab [4] from p4 into p1 before "1" -> collapses p4.
  const crossStrip = moveShellToSlotStrip(reordered.state, reordered.nextOrder, "4", "p1", "1");
  ok(crossStrip.kind === "split" && crossStrip.nextOrder !== undefined, "cross-slot strip drop");
  if (crossStrip.kind !== "split" || !crossStrip.nextOrder) return;
  checkInvariants(crossStrip.state, crossStrip.nextOrder, "cross-slot strip collapse");
  equal(slotLayoutShape(crossStrip.state, true), "row([4*,1],[5*,2,3])", "p4 collapsed and 4 inserted first in p1");

  // Swap slots keeps each slot's members and active tab intact.
  const swapped = swapSlots(crossStrip.state, "p1", "p2");
  checkInvariants(swapped, crossStrip.nextOrder, "swap slots");
  equal(slotLayoutShape(swapped, true), "row([5*,2,3],[4*,1])", "swapped slots preserve members");

  // Move slot up changes orientation cleanly.
  const movedUp = moveSlotInDirection(swapped, "p1", "top")!;
  checkInvariants(movedUp, crossStrip.nextOrder, "move slot up");
  equal(slotLayoutShape(movedUp, true), "column([4*,1],[5*,2,3])", "moved slot up");

  // Selecting an inactive tab activates its owning slot without touching sibling slot.
  const selected = selectShellInSlots(movedUp, "2");
  checkInvariants(selected, crossStrip.nextOrder, "select inactive tab");
  equal(activeShellOf(selected), "2", "active shell is 2");
  equal(selected.activeSlotId, "p2", "owning slot p2 became active");
  equal(orderedSlots(selected).map((s) => s.activeId), ["4", "2"], "p1 kept active tab 4");

  // Closing one of two slots folds all tabs back to single-slot mode cleanly.
  const closed = closeSlotToNeighbour(selected, "p1", crossStrip.nextOrder);
  equal(closed, { kind: "single", activeId: "2" }, "closing non-active slot keeps active shell 2 in single mode");
}

function testNeighbourSelectionAndRenameDedup(): void {
  // Finding #13: dragging the active middle tab out of [1, 2*, 3] selects its right neighbour 3 (not first tab 1);
  // dragging the last tab out of [1, 2, 3*] selects its left neighbour 2.
  const order = ["1", "2", "3", "4"];
  let state = createPairSlots(order, "1", "4", "row", 50, "first")!;
  state = selectShellInSlots(state, "2");
  const splitMiddle = dropShellOnSlot(state, order, "2", "p1", "bottom");
  if (splitMiddle.kind !== "split") throw new Error("expected split outcome for middle tab drag-out");
  equal(splitMiddle.state.slots.get("p1")?.activeId, "3", "middle tab drag-out selects right neighbour 3");

  const centerMiddle = dropShellOnSlot(state, order, "2", "p2", "center");
  if (centerMiddle.kind !== "split") throw new Error("expected split outcome for middle tab center-drop");
  equal(centerMiddle.state.slots.get("p1")?.activeId, "3", "middle tab center-drop selects right neighbour 3");

  const stripMiddle = moveShellToSlotStrip(state, order, "2", "p2");
  if (stripMiddle.kind !== "split") throw new Error("expected split outcome for middle tab strip-move");
  equal(stripMiddle.state.slots.get("p1")?.activeId, "3", "middle tab strip-move selects right neighbour 3");

  const stateLast = selectShellInSlots(state, "3");
  const splitLast = dropShellOnSlot(stateLast, order, "3", "p1", "bottom");
  if (splitLast.kind !== "split") throw new Error("expected split outcome for last tab drag-out");
  equal(splitLast.state.slots.get("p1")?.activeId, "2", "last tab drag-out selects left neighbour 2");

  // Finding #12: discovery racing a launch inserts the real ID into another slot before POST returns.
  // renameShellInSlots must strip the duplicate from the other slot and upgrade provisional in its launch slot.
  const racedOrder = ["1", "prov", "2", "real-new"];
  const launched = reconcileSlots(createPairSlots(["1", "2"], "1", "2", "row", 50, "first")!, ["1", "prov", "2"], {
    newShellSlotId: "p1",
    preferActiveShellId: "prov",
  })!;
  const raced = reconcileSlots(launched, racedOrder, { newShellSlotId: "p2" })!;
  ok(raced.slots.get("p2")?.members.includes("real-new"), "discovery placed real-new into p2");
  const resolved = renameShellInSlots(raced, "prov", "real-new");
  checkInvariants(resolved, ["1", "real-new", "2"], "rename deduplicates raced discovery entry");
  equal(resolved.slots.get("p1")?.members, ["1", "real-new"], "real-new stays in its launching slot p1");
  equal(resolved.slots.get("p1")?.activeId, "real-new", "real-new stays active in p1");
  equal(resolved.slots.get("p2")?.members, ["2"], "duplicate removed cleanly from p2");
  // Single-slot center drop displays another tab in place; same active tab refuses.
  const singleCenter = dropShellOnSlot(undefined, ["1", "2", "3"], "2", "single", "center", { activeId: "1", partnerId: "2" });
  equal(singleCenter, { kind: "single", activeId: "2" }, "single-slot center drop shows other tab in place");
  const singleSame = dropShellOnSlot(undefined, ["1", "2", "3"], "1", "single", "center", { activeId: "1", partnerId: "2" });
  equal(singleSame.kind, "invalid", "single-slot center drop on active tab refuses");
}

function testRandomizedInvariants(): void {
  let seed = 42;
  const rand = (n: number): number => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };
  for (let round = 0; round < 300; round += 1) {
    let order = ["1", "2", "3", "4", "5", "6"].slice(0, 2 + rand(5));
    let state: QuickShellSlotState | undefined = createPairSlots(order, order[0]!, order[1]!, rand(2) ? "row" : "column", 50);
    for (let step = 0; step < 12 && state; step += 1) {
      checkInvariants(state, order, `round ${round} step ${step}`);
      const slotIds = paneKeys(state.tree);
      const op = rand(6);
      if (op === 0) {
        const from = order[rand(order.length)]!;
        const to = slotIds[rand(slotIds.length)]!;
        const zone = DOCK_ZONES[rand(DOCK_ZONES.length)]!;
        const out = dropShellOnSlot(state, order, from, to, zone);
        if (out.kind === "split") state = out.state;
        else if (out.kind === "single") state = undefined;
      } else if (op === 1) {
        const from = slotIds[rand(slotIds.length)]!;
        const to = slotIds[rand(slotIds.length)]!;
        const zone = DOCK_ZONES[rand(DOCK_ZONES.length)]!;
        const out = dropSlotOnSlot(state, order, from, to, zone);
        if (out.kind === "split") state = out.state;
        else if (out.kind === "single") state = undefined;
      } else if (op === 2) {
        const from = order[rand(order.length)]!;
        const to = slotIds[rand(slotIds.length)]!;
        const target = state.slots.get(to)!;
        const before = rand(2) ? target.members[rand(target.members.length)] : undefined;
        const out = moveShellToSlotStrip(state, order, from, to, before);
        if (out.kind === "split") {
          state = out.state;
          if (out.nextOrder) order = [...out.nextOrder];
        } else if (out.kind === "single") {
          state = undefined;
        }
      } else if (op === 3) {
        const out = closeSlotToNeighbour(state, slotIds[rand(slotIds.length)]!, order);
        if (out.kind === "split") state = out.state;
        else if (out.kind === "single") state = undefined;
      } else if (op === 4 && order.length > 2) {
        const dropIdx = rand(order.length);
        order = order.filter((_, idx) => idx !== dropIdx);
        state = reconcileSlots(state, order);
      } else {
        state = selectShellInSlots(state, order[rand(order.length)]!);
      }
    }
    if (state) checkInvariants(state, order, `round ${round} final`);
  }
}

testPairCreationAndReconcile();
testDropsAndStrips();
testNeighbourSelectionAndRenameDedup();
testRandomizedInvariants();
console.log("quick shell slots unit tests passed");
