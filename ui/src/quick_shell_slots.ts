// Quick Shell slot ownership and tab-group model — pure and DOM-free.
//
// In split view, every quick shell belongs to exactly one slot (`p1`, `p2`, ...).
// The split tree (quick_shell_layout.ts) holds slot IDs as its leaves, while
// each slot holds an ordered list of member shell IDs (filtered from the
// drawer's global tab order) and one active shell ID.
//
// Collapsing down to one slot returns `{ kind: "single", activeId }` so single-
// slot mode stays completely unchanged (one global tab strip, 34 px folded bar).

import {
  QUICK_SHELL_PANE_CAP,
  dockPane,
  dropPane,
  followDock,
  layoutShape,
  movePane,
  neighbourOf,
  pairLayout,
  paneKeys,
  paneLeaf,
  swapPanes,
  withoutPane,
  type MoveDirection,
} from "./quick_shell_layout";
import type { DockZone, SplitDirection, WorkspaceNode } from "./workspace_model";

export type QuickShellSlotRecord = Readonly<{
  id: string;
  members: readonly string[];
  activeId: string;
}>;

export type QuickShellSlotState = Readonly<{
  tree: WorkspaceNode;
  slots: ReadonlyMap<string, QuickShellSlotRecord>;
  activeSlotId: string;
}>;

export type SlotEditOutcome =
  | Readonly<{ kind: "invalid" }>
  | Readonly<{ kind: "single"; activeId: string; keepWaitingSlots?: boolean; nextOrder?: readonly string[] }>
  | Readonly<{ kind: "split"; state: QuickShellSlotState; nextOrder?: readonly string[] }>;

export function nextSlotId(used: Iterable<string>): string {
  const taken = new Set(used);
  for (let i = 1; i <= QUICK_SHELL_PANE_CAP + 8; i += 1) {
    const candidate = `p${i}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `p${taken.size + 1}`;
}

export function slotOfShell(
  state: QuickShellSlotState,
  shellId: string,
): QuickShellSlotRecord | undefined {
  for (const slot of state.slots.values()) {
    if (slot.members.includes(shellId)) return slot;
  }
  return undefined;
}

export function activeShellOf(state: QuickShellSlotState): string {
  return state.slots.get(state.activeSlotId)!.activeId;
}

/** Active shell IDs of all visible slots, in tree reading order. */
export function visibleShellIds(state: QuickShellSlotState): readonly string[] {
  return paneKeys(state.tree).map((slotId) => state.slots.get(slotId)!.activeId);
}

/** All slot records in tree reading order. */
export function orderedSlots(state: QuickShellSlotState): readonly QuickShellSlotRecord[] {
  return paneKeys(state.tree).map((slotId) => state.slots.get(slotId)!);
}

export function slotLayoutShape(state: QuickShellSlotState, withMembers = false): string {
  const render = (node: WorkspaceNode): string => {
    if (node.kind === "leaf") {
      const slot = state.slots.get(node.session.name);
      if (!slot) return node.session.name;
      if (!withMembers) return slot.id;
      return `[${slot.members.map((id) => (id === slot.activeId ? `${id}*` : id)).join(",")}]`;
    }
    return `${node.direction}(${node.children.map(render).join(",")})`;
  };
  return render(state.tree);
}

function sortByOrder(ids: readonly string[], orderIndex: ReadonlyMap<string, number>): readonly string[] {
  const unique = [...new Set(ids)];
  unique.sort((a, b) => (orderIndex.get(a) ?? Number.MAX_SAFE_INTEGER) - (orderIndex.get(b) ?? Number.MAX_SAFE_INTEGER));
  return Object.freeze(unique);
}

function buildOrderIndex(orderedShellIds: readonly string[]): Map<string, number> {
  const index = new Map<string, number>();
  orderedShellIds.forEach((id, i) => {
    if (!index.has(id)) index.set(id, i);
  });
  return index;
}

function freezeSlot(id: string, members: readonly string[], activeId: string): QuickShellSlotRecord {
  const resolvedActive = members.includes(activeId) ? activeId : members[0]!;
  return Object.freeze({ id, members: Object.freeze([...members]), activeId: resolvedActive });
}

function pickRemainingActive(
  members: readonly string[],
  removedId: string,
  currentActiveId: string,
): string {
  const remaining = members.filter((id) => id !== removedId);
  if (currentActiveId !== removedId && remaining.includes(currentActiveId)) return currentActiveId;
  const removedIdx = members.indexOf(removedId);
  return remaining[Math.min(Math.max(0, removedIdx), remaining.length - 1)]!;
}

/**
 * Splits a single-slot list of shells into two slots (`p1`, `p2`) preserving
 * reading order so no shell is orphaned outside a slot.
 */
export function createPairSlots(
  orderedShellIds: readonly string[],
  firstActiveId: string,
  secondActiveId: string,
  direction: SplitDirection,
  splitPct: number,
  activeSlot: "first" | "second" = "second",
): QuickShellSlotState | undefined {
  if (firstActiveId === secondActiveId) return undefined;
  const orderIndex = buildOrderIndex(orderedShellIds);
  const firstIdx = orderIndex.get(firstActiveId);
  const secondIdx = orderIndex.get(secondActiveId);
  if (firstIdx === undefined || secondIdx === undefined) return undefined;

  const firstMembers: string[] = [];
  const secondMembers: string[] = [];
  if (firstIdx < secondIdx) {
    for (const id of orderedShellIds) {
      const idx = orderIndex.get(id)!;
      if (idx < secondIdx) firstMembers.push(id);
      else secondMembers.push(id);
    }
  } else {
    for (const id of orderedShellIds) {
      const idx = orderIndex.get(id)!;
      if (idx < firstIdx) secondMembers.push(id);
      else firstMembers.push(id);
    }
  }
  const slots = new Map<string, QuickShellSlotRecord>([
    ["p1", freezeSlot("p1", firstMembers, firstActiveId)],
    ["p2", freezeSlot("p2", secondMembers, secondActiveId)],
  ]);
  return Object.freeze({
    tree: pairLayout("p1", "p2", direction, splitPct),
    slots,
    activeSlotId: activeSlot === "first" ? "p1" : "p2",
  });
}

/**
 * Enforces the partition invariant after shells are added, removed, or reordered:
 * - Every shell in `orderedShellIds` belongs to exactly one slot.
 * - Each slot's members follow `orderedShellIds` order.
 * - Empty slots collapse cleanly into their tree neighbour.
 * - If fewer than two slots remain, returns `undefined` (single-slot mode).
 */
export function reconcileSlots(
  state: QuickShellSlotState,
  orderedShellIds: readonly string[],
  options?: Readonly<{ newShellSlotId?: string; preferActiveShellId?: string }>,
): QuickShellSlotState | undefined {
  const liveSet = new Set(orderedShellIds);
  if (liveSet.size < 2) return undefined;
  const orderIndex = buildOrderIndex(orderedShellIds);

  let tree: WorkspaceNode | undefined = state.tree;
  let activeSlotId = state.activeSlotId;
  const nextSlots = new Map<string, QuickShellSlotRecord>();
  const assigned = new Set<string>();

  for (const slotId of paneKeys(state.tree)) {
    const existing = state.slots.get(slotId);
    if (!existing) {
      if (tree) {
        if (activeSlotId === slotId) activeSlotId = neighbourOf(tree, slotId) ?? "";
        tree = withoutPane(tree, slotId);
      }
      continue;
    }
    const kept = existing.members.filter((id) => liveSet.has(id) && !assigned.has(id));
    if (kept.length === 0) {
      if (tree) {
        if (activeSlotId === slotId) activeSlotId = neighbourOf(tree, slotId) ?? "";
        tree = withoutPane(tree, slotId);
      }
      continue;
    }
    for (const id of kept) assigned.add(id);
    // Preserve previous neighbour inside the same slot if its active shell closed.
    let nextActive = existing.activeId;
    if (!kept.includes(nextActive)) {
      const oldIdx = existing.members.indexOf(existing.activeId);
      const after = existing.members.slice(oldIdx + 1).find((id) => kept.includes(id));
      const before = [...existing.members.slice(0, Math.max(0, oldIdx))].reverse().find((id) => kept.includes(id));
      nextActive = after ?? before ?? kept[0]!;
    }
    nextSlots.set(slotId, freezeSlot(slotId, sortByOrder(kept, orderIndex), nextActive));
  }

  if (!tree || tree.kind !== "split") return undefined;
  const remainingSlotIds = paneKeys(tree);
  if (remainingSlotIds.length < 2) return undefined;

  if (!nextSlots.has(activeSlotId)) {
    activeSlotId = remainingSlotIds[0]!;
  }

  const targetForNew = options?.newShellSlotId && nextSlots.has(options.newShellSlotId)
    ? options.newShellSlotId
    : activeSlotId;
  const unassigned = orderedShellIds.filter((id) => !assigned.has(id));
  if (unassigned.length > 0) {
    const host = nextSlots.get(targetForNew)!;
    const merged = sortByOrder([...host.members, ...unassigned], orderIndex);
    const active = options?.preferActiveShellId && merged.includes(options.preferActiveShellId)
      ? options.preferActiveShellId
      : host.activeId;
    nextSlots.set(targetForNew, freezeSlot(targetForNew, merged, active));
  }

  if (options?.preferActiveShellId) {
    for (const [slotId, slot] of nextSlots.entries()) {
      if (slot.members.includes(options.preferActiveShellId)) {
        activeSlotId = slotId;
        if (slot.activeId !== options.preferActiveShellId) {
          nextSlots.set(slotId, freezeSlot(slotId, slot.members, options.preferActiveShellId));
        }
        break;
      }
    }
  }

  return Object.freeze({ tree, slots: nextSlots, activeSlotId });
}

export function renameShellInSlots(
  state: QuickShellSlotState,
  fromId: string,
  toId: string,
): QuickShellSlotState {
  if (fromId === toId) return state;
  const owner = slotOfShell(state, fromId);
  if (!owner) return state;
  let tree: WorkspaceNode | undefined = state.tree;
  let activeSlotId = state.activeSlotId;
  const nextSlots = new Map<string, QuickShellSlotRecord>();
  for (const [slotId, slot] of state.slots.entries()) {
    if (slotId === owner.id) {
      const members = [...new Set(slot.members.map((id) => (id === fromId ? toId : id)))];
      const activeId = slot.activeId === fromId ? toId : slot.activeId;
      nextSlots.set(slotId, freezeSlot(slotId, members, activeId));
      continue;
    }
    if (!slot.members.includes(toId)) {
      nextSlots.set(slotId, slot);
      continue;
    }
    // Strip any stale duplicate inserted by a concurrent discovery snapshot before POST returned.
    const remaining = slot.members.filter((id) => id !== toId);
    if (remaining.length === 0) {
      if (tree) {
        if (activeSlotId === slotId) activeSlotId = owner.id;
        tree = withoutPane(tree, slotId);
      }
      continue;
    }
    const nextActive = pickRemainingActive(slot.members, toId, slot.activeId);
    nextSlots.set(slotId, freezeSlot(slotId, remaining, nextActive));
  }
  if (!tree) return state;
  if (!nextSlots.has(activeSlotId)) activeSlotId = owner.id;
  return Object.freeze({ tree, slots: nextSlots, activeSlotId });
}

export function selectShellInSlots(
  state: QuickShellSlotState,
  shellId: string,
): QuickShellSlotState {
  const owner = slotOfShell(state, shellId);
  if (!owner) return state;
  if (state.activeSlotId === owner.id && owner.activeId === shellId) return state;
  const nextSlots = new Map(state.slots);
  if (owner.activeId !== shellId) {
    nextSlots.set(owner.id, freezeSlot(owner.id, owner.members, shellId));
  }
  return Object.freeze({ tree: state.tree, slots: nextSlots, activeSlotId: owner.id });
}

export function alignPairSlots(
  state: QuickShellSlotState,
  direction: SplitDirection,
  splitPct: number,
): QuickShellSlotState {
  const aligned = followDock(state.tree, direction, splitPct);
  return aligned === state.tree ? state : Object.freeze({ ...state, tree: aligned });
}

export function swapSlots(
  state: QuickShellSlotState,
  oneSlotId: string,
  otherSlotId: string,
): QuickShellSlotState {
  if (oneSlotId === otherSlotId || !state.slots.has(oneSlotId) || !state.slots.has(otherSlotId)) return state;
  return Object.freeze({
    ...state,
    tree: swapPanes(state.tree, oneSlotId, otherSlotId),
  });
}

export function moveSlotInDirection(
  state: QuickShellSlotState,
  slotId: string,
  toward: MoveDirection,
): QuickShellSlotState | undefined {
  if (!state.slots.has(slotId)) return undefined;
  const nextTree = movePane(state.tree, slotId, toward);
  if (!nextTree) return undefined;
  return Object.freeze({ ...state, tree: nextTree });
}

/**
 * Closes a slot by folding all its member shells into its tree neighbour.
 * Never kills or disconnects any shell.
 */
export function closeSlotToNeighbour(
  state: QuickShellSlotState,
  slotId: string,
  orderedShellIds: readonly string[],
): SlotEditOutcome {
  const closing = state.slots.get(slotId);
  if (!closing) return { kind: "invalid" };
  const neighbourId = neighbourOf(state.tree, slotId);
  if (!neighbourId) return { kind: "invalid" };
  const neighbour = state.slots.get(neighbourId);
  if (!neighbour) return { kind: "invalid" };

  const orderIndex = buildOrderIndex(orderedShellIds);
  const nextTree = withoutPane(state.tree, slotId);
  const mergedMembers = sortByOrder([...neighbour.members, ...closing.members], orderIndex);
  if (!nextTree || nextTree.kind !== "split") {
    return {
      kind: "single",
      activeId: state.activeSlotId === slotId ? neighbour.activeId : activeShellOf(state),
    };
  }
  const nextSlots = new Map(state.slots);
  nextSlots.delete(slotId);
  nextSlots.set(neighbourId, freezeSlot(neighbourId, mergedMembers, neighbour.activeId));
  return {
    kind: "split",
    state: Object.freeze({
      tree: nextTree,
      slots: nextSlots,
      activeSlotId: state.activeSlotId === slotId ? neighbourId : state.activeSlotId,
    }),
  };
}

/**
 * Drops a single shell tab onto a slot's drop zone:
 * - Center on a different slot: joins that slot's tabs (collapsing source slot if emptied).
 * - Edge when source slot has 1 member: moves the slot to that edge (no slot count increase).
 * - Edge when source slot has >= 2 members (or single-slot mode): splits that shell out into a new slot.
 */
export function dropShellOnSlot(
  state: QuickShellSlotState | undefined,
  orderedShellIds: readonly string[],
  fromShellId: string,
  targetSlotId: string,
  zone: DockZone,
  singleContext?: Readonly<{ activeId: string; partnerId?: string }>,
  options?: Readonly<{ allowSameShape?: boolean }>,
): SlotEditOutcome {
  const orderIndex = buildOrderIndex(orderedShellIds);
  if (!orderIndex.has(fromShellId)) return { kind: "invalid" };

  // Single-slot mode -> center displays another tab in place; edge splits into 2 slots.
  if (!state) {
    if (!singleContext) return { kind: "invalid" };
    if (zone === "center") {
      if (fromShellId === singleContext.activeId) return { kind: "invalid" };
      return { kind: "single", activeId: fromShellId };
    }
    if (orderedShellIds.length < 2) return { kind: "invalid" };
    const rest = orderedShellIds.filter((id) => id !== fromShellId);
    if (rest.length === 0) return { kind: "invalid" };
    const restActive = fromShellId === singleContext.activeId
      ? (singleContext.partnerId && rest.includes(singleContext.partnerId) ? singleContext.partnerId : rest[0]!)
      : (rest.includes(singleContext.activeId) ? singleContext.activeId : rest[0]!);
    const tree = dockPane(paneLeaf("p1"), "p2", zone);
    const slots = new Map<string, QuickShellSlotRecord>([
      ["p1", freezeSlot("p1", rest, restActive)],
      ["p2", freezeSlot("p2", [fromShellId], fromShellId)],
    ]);
    return {
      kind: "split",
      state: Object.freeze({ tree, slots, activeSlotId: "p2" }),
    };
  }

  const source = slotOfShell(state, fromShellId);
  const target = state.slots.get(targetSlotId);
  if (!source || !target) return { kind: "invalid" };

  if (zone === "center") {
    if (source.id === target.id) return { kind: "invalid" };
    const remainingSource = source.members.filter((id) => id !== fromShellId);
    const mergedTarget = sortByOrder([...target.members, fromShellId], orderIndex);
    const nextSlots = new Map(state.slots);
    nextSlots.set(target.id, freezeSlot(target.id, mergedTarget, fromShellId));
    if (remainingSource.length > 0) {
      const srcActive = pickRemainingActive(source.members, fromShellId, source.activeId);
      nextSlots.set(source.id, freezeSlot(source.id, remainingSource, srcActive));
      return {
        kind: "split",
        state: Object.freeze({ tree: state.tree, slots: nextSlots, activeSlotId: target.id }),
      };
    }
    const nextTree = withoutPane(state.tree, source.id);
    nextSlots.delete(source.id);
    if (!nextTree || nextTree.kind !== "split") {
      return { kind: "single", activeId: fromShellId };
    }
    return {
      kind: "split",
      state: Object.freeze({ tree: nextTree, slots: nextSlots, activeSlotId: target.id }),
    };
  }

  // Edge drop: sole member moves its whole slot without stealing focus; multi-member splits one shell out.
  if (source.members.length === 1) {
    if (source.id === target.id) return { kind: "invalid" };
    const nextTree = dropPane(state.tree, source.id, target.id, zone);
    if (!nextTree || (!options?.allowSameShape && layoutShape(nextTree) === layoutShape(state.tree))) {
      return { kind: "invalid" };
    }
    return {
      kind: "split",
      state: Object.freeze({ tree: nextTree, slots: state.slots, activeSlotId: state.activeSlotId }),
    };
  }

  const newId = nextSlotId(state.slots.keys());
  const nextTree = dropPane(state.tree, newId, target.id, zone);
  if (!nextTree) return { kind: "invalid" };
  const remainingSource = source.members.filter((id) => id !== fromShellId);
  const srcActive = pickRemainingActive(source.members, fromShellId, source.activeId);
  const nextSlots = new Map(state.slots);
  nextSlots.set(source.id, freezeSlot(source.id, remainingSource, srcActive));
  nextSlots.set(newId, freezeSlot(newId, [fromShellId], fromShellId));
  return {
    kind: "split",
    state: Object.freeze({ tree: nextTree, slots: nextSlots, activeSlotId: newId }),
  };
}

/**
 * Drops a whole slot (dragged via its free bar or menu handle) onto another slot:
 * - Center: merges all members into the target slot (collapsing source slot).
 * - Edge: moves the whole slot to that edge.
 */
export function dropSlotOnSlot(
  state: QuickShellSlotState,
  orderedShellIds: readonly string[],
  fromSlotId: string,
  targetSlotId: string,
  zone: DockZone,
): SlotEditOutcome {
  if (fromSlotId === targetSlotId) return { kind: "invalid" };
  const source = state.slots.get(fromSlotId);
  const target = state.slots.get(targetSlotId);
  if (!source || !target) return { kind: "invalid" };

  if (zone === "center") {
    const orderIndex = buildOrderIndex(orderedShellIds);
    const merged = sortByOrder([...target.members, ...source.members], orderIndex);
    const nextTree = withoutPane(state.tree, fromSlotId);
    const fromWasActive = state.activeSlotId === fromSlotId;
    if (!nextTree || nextTree.kind !== "split") {
      return { kind: "single", activeId: fromWasActive ? source.activeId : target.activeId };
    }
    const nextSlots = new Map(state.slots);
    nextSlots.delete(fromSlotId);
    nextSlots.set(targetSlotId, freezeSlot(targetSlotId, merged, fromWasActive ? source.activeId : target.activeId));
    return {
      kind: "split",
      state: Object.freeze({
        tree: nextTree,
        slots: nextSlots,
        activeSlotId: fromWasActive ? targetSlotId : state.activeSlotId,
      }),
    };
  }

  const nextTree = dropPane(state.tree, fromSlotId, targetSlotId, zone);
  if (!nextTree || layoutShape(nextTree) === layoutShape(state.tree)) return { kind: "invalid" };
  return {
    kind: "split",
    state: Object.freeze({ tree: nextTree, slots: state.slots, activeSlotId: state.activeSlotId }),
  };
}

/**
 * Moves a single shell tab into a specific position in a slot's tab strip
 * (reordering within the same slot or moving across slots). Computes the updated
 * global tab order so persisted tab ordering stays consistent.
 */
export function moveShellToSlotStrip(
  state: QuickShellSlotState,
  orderedShellIds: readonly string[],
  fromShellId: string,
  targetSlotId: string,
  beforeShellId?: string,
): SlotEditOutcome {
  const source = slotOfShell(state, fromShellId);
  const target = state.slots.get(targetSlotId);
  if (!source || !target || !orderedShellIds.includes(fromShellId)) return { kind: "invalid" };
  if (beforeShellId === fromShellId) return { kind: "invalid" };

  // Compute next global order: remove fromShellId, insert right before `beforeShellId`
  // (or right after the last member of `target` if appending to target's strip).
  const withoutFrom = orderedShellIds.filter((id) => id !== fromShellId);
  let insertAt: number;
  if (beforeShellId && withoutFrom.includes(beforeShellId)) {
    insertAt = withoutFrom.indexOf(beforeShellId);
  } else {
    const targetRemaining = target.members.filter((id) => id !== fromShellId);
    const lastTarget = targetRemaining.at(-1);
    insertAt = lastTarget && withoutFrom.includes(lastTarget)
      ? withoutFrom.indexOf(lastTarget) + 1
      : withoutFrom.length;
  }
  const nextOrder = [...withoutFrom];
  nextOrder.splice(insertAt, 0, fromShellId);
  const orderIndex = buildOrderIndex(nextOrder);

  if (source.id === target.id) {
    const nextMembers = sortByOrder(source.members, orderIndex);
    const sameOrder = nextMembers.length === source.members.length
      && nextMembers.every((id, idx) => id === source.members[idx]);
    if (sameOrder) return { kind: "invalid" };
    const nextSlots = new Map(state.slots);
    nextSlots.set(source.id, freezeSlot(source.id, nextMembers, source.activeId));
    return {
      kind: "split",
      state: Object.freeze({ tree: state.tree, slots: nextSlots, activeSlotId: state.activeSlotId }),
      nextOrder: Object.freeze(nextOrder),
    };
  }

  const remainingSource = source.members.filter((id) => id !== fromShellId);
  const mergedTarget = sortByOrder([...target.members, fromShellId], orderIndex);
  const nextSlots = new Map(state.slots);
  nextSlots.set(target.id, freezeSlot(target.id, mergedTarget, fromShellId));
  if (remainingSource.length > 0) {
    const srcActive = pickRemainingActive(source.members, fromShellId, source.activeId);
    nextSlots.set(source.id, freezeSlot(source.id, remainingSource, srcActive));
    return {
      kind: "split",
      state: Object.freeze({ tree: state.tree, slots: nextSlots, activeSlotId: target.id }),
      nextOrder: Object.freeze(nextOrder),
    };
  }
  const nextTree = withoutPane(state.tree, source.id);
  nextSlots.delete(source.id);
  if (!nextTree || nextTree.kind !== "split") {
    return { kind: "single", activeId: fromShellId, nextOrder: Object.freeze(nextOrder) };
  }
  return {
    kind: "split",
    state: Object.freeze({ tree: nextTree, slots: nextSlots, activeSlotId: target.id }),
    nextOrder: Object.freeze(nextOrder),
  };
}
