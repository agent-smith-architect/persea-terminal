// Device-local stacked/tabbed pane placements for Main Workspace.
//
// Rollback invariant: server `workspaces.json` and `workspace-metadata.json`
// NEVER store stack nodes or extra fields. Each workspace tree leaf remains a
// standard leaf serving as the slot's anchor (`SlotKey = sessionKey(leaf.session)`),
// while extra stacked members and the active tab per slot live strictly in
// device-local storage:
// - Saved workspaces: localStorage (`persea-ws-stacks-v1`) keyed by workspaceId
// - Scratch workspaces: sessionStorage (`persea-ws-stacks-scratch-v1`) keyed by scratchId
//
// Active tab changes are purely device-local and never bump server workspace
// revisions or trigger 409 conflicts.

import {
  leafEntries,
  sameSession,
  sessionKey,
  type SessionSelector,
  type WorkspaceNode,
} from "./workspace_model";
import type { SlotKey } from "./workspace_layout";

export const WORKSPACE_STACKS_STORAGE_KEY = "persea-ws-stacks-v1";
export const SCRATCH_STACKS_STORAGE_KEY = "persea-ws-stacks-scratch-v1";

/**
 * Total unique sessions allowed across all slots and stacked tabs in one
 * workspace. Visible slots and visible live panes remain capped at PANE_CAP (6).
 */
export const WORKSPACE_STACK_MEMBER_CAP = 12;

export type WorkspaceStacksScope =
  | Readonly<{ kind: "saved"; id: string }>
  | Readonly<{ kind: "scratch"; id: string }>;

export type WorkspaceSlotStack = Readonly<{
  slotKey: SlotKey;
  anchor: SessionSelector;
  members: readonly SessionSelector[];
  activeKey: string;
}>;

export type WorkspaceStacksState = ReadonlyMap<SlotKey, WorkspaceSlotStack>;

export type StoredSlotStackRecord = Readonly<{
  members: readonly SessionSelector[];
  activeKey: string;
}>;

export type StoredWorkspaceStacksMap = Readonly<Record<string, StoredSlotStackRecord>>;

export type WorkspaceStackRemovalOutcome =
  | Readonly<{ kind: "invalid" }>
  | Readonly<{ kind: "updated"; state: WorkspaceStacksState; nextActive: SessionSelector }>
  | Readonly<{
    kind: "promote_anchor";
    oldSlotKey: SlotKey;
    newSlotKey: SlotKey;
    newAnchor: SessionSelector;
    nextActive: SessionSelector;
    state: WorkspaceStacksState;
  }>;

export type WorkspaceStackCombineOutcome =
  | Readonly<{ kind: "invalid"; reason: "same" | "missing" | "cap" }>
  | Readonly<{
    kind: "combined";
    fromSlotKey: SlotKey;
    toSlotKey: SlotKey;
    nextActive: SessionSelector;
    state: WorkspaceStacksState;
  }>;

export type WorkspaceStackSplitOutOutcome =
  | Readonly<{ kind: "invalid"; reason: "missing" | "single" }>
  | Readonly<{
    kind: "split_out";
    tab: SessionSelector;
    promoteAnchor?: Readonly<{ oldSlotKey: SlotKey; newAnchor: SessionSelector; newSlotKey: SlotKey }>;
    state: WorkspaceStacksState;
  }>;

export type WorkspaceStackMoveTabOutcome =
  | Readonly<{ kind: "invalid"; reason: "same" | "missing" | "cap" }>
  | Readonly<{
    kind: "moved";
    tab: SessionSelector;
    fromSlotKey: SlotKey;
    toSlotKey: SlotKey;
    collapseFromSlot: boolean;
    promoteAnchor?: Readonly<{ oldSlotKey: SlotKey; newAnchor: SessionSelector; newSlotKey: SlotKey }>;
    state: WorkspaceStacksState;
  }>;

function freezeSelector(sel: SessionSelector): SessionSelector {
  return Object.freeze({ realm: sel.realm, server: sel.server, name: sel.name });
}

function parseSelector(raw: unknown): SessionSelector | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.realm !== "string" || obj.realm.trim() === ""
    || typeof obj.server !== "string" || obj.server.trim() === ""
    || typeof obj.name !== "string" || obj.name.trim() === ""
  ) {
    return undefined;
  }
  return freezeSelector({ realm: obj.realm, server: obj.server, name: obj.name });
}

function pickNeighbourActive(
  members: readonly SessionSelector[],
  removedKey: string,
  currentActiveKey: string,
): SessionSelector {
  const remaining = members.filter((sel) => sessionKey(sel) !== removedKey);
  if (currentActiveKey !== removedKey) {
    const kept = remaining.find((sel) => sessionKey(sel) === currentActiveKey);
    if (kept) return kept;
  }
  const removedIdx = members.findIndex((sel) => sessionKey(sel) === removedKey);
  return remaining[Math.min(Math.max(0, removedIdx), remaining.length - 1)]!;
}

/**
 * Reconciles device-local stored stacks against the authoritative workspace
 * tree:
 * - Every leaf in `tree` gets a slot keyed by its anchor `SlotKey`.
 * - Tree anchors always reserve their session first so global uniqueness holds.
 * - Valid stored extra members are preserved in order up to `WORKSPACE_STACK_MEMBER_CAP`.
 * - Stale slots or duplicate sessions are dropped cleanly.
 */
export function reconcileWorkspaceStacks(
  tree: WorkspaceNode,
  stored?: StoredWorkspaceStacksMap,
): WorkspaceStacksState {
  const entries = leafEntries(tree);
  const seen = new Set<string>();
  for (const entry of entries) {
    seen.add(entry.key);
  }
  let totalMembers = seen.size;
  const result = new Map<SlotKey, WorkspaceSlotStack>();

  for (const entry of entries) {
    const anchor = freezeSelector(entry.leaf.session);
    const rec = stored?.[entry.key];
    const members: SessionSelector[] = [];
    let anchorInserted = false;

    if (rec && Array.isArray(rec.members)) {
      for (const candidate of rec.members) {
        const key = sessionKey(candidate);
        if (key === entry.key) {
          if (!anchorInserted) {
            members.push(anchor);
            anchorInserted = true;
          }
          continue;
        }
        if (seen.has(key) || totalMembers >= WORKSPACE_STACK_MEMBER_CAP) continue;
        seen.add(key);
        totalMembers += 1;
        members.push(freezeSelector(candidate));
      }
    }
    if (!anchorInserted) {
      members.unshift(anchor);
    }

    const activeValid = rec?.activeKey && members.some((sel) => sessionKey(sel) === rec.activeKey)
      ? rec.activeKey
      : entry.key;

    result.set(entry.key, Object.freeze({
      slotKey: entry.key,
      anchor,
      members: Object.freeze(members),
      activeKey: activeValid,
    }));
  }

  return result;
}

export function serializeWorkspaceStacks(state: WorkspaceStacksState): StoredWorkspaceStacksMap {
  const out: Record<string, StoredSlotStackRecord> = {};
  for (const [slotKey, stack] of state.entries()) {
    if (stack.members.length < 2) continue;
    out[slotKey] = Object.freeze({
      members: Object.freeze(stack.members.map(freezeSelector)),
      activeKey: stack.activeKey,
    });
  }
  return Object.freeze(out);
}

export function totalWorkspaceMemberCount(state: WorkspaceStacksState): number {
  let count = 0;
  for (const stack of state.values()) count += stack.members.length;
  return count;
}

export function slotMembers(state: WorkspaceStacksState, slotKey: SlotKey): readonly SessionSelector[] {
  return state.get(slotKey)?.members ?? [];
}

export function slotActiveSelector(state: WorkspaceStacksState, slotKey: SlotKey): SessionSelector | undefined {
  const stack = state.get(slotKey);
  if (!stack) return undefined;
  return stack.members.find((sel) => sessionKey(sel) === stack.activeKey) ?? stack.anchor;
}

export function slotActiveKey(state: WorkspaceStacksState, slotKey: SlotKey): string | undefined {
  return state.get(slotKey)?.activeKey;
}

export function allWorkspaceMemberKeys(state: WorkspaceStacksState): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const stack of state.values()) {
    for (const member of stack.members) keys.add(sessionKey(member));
  }
  return keys;
}

export function slotOfSelector(state: WorkspaceStacksState, selector: SessionSelector): SlotKey | undefined {
  const key = sessionKey(selector);
  for (const [slotKey, stack] of state.entries()) {
    if (stack.members.some((member) => sessionKey(member) === key)) return slotKey;
  }
  return undefined;
}

export function workspaceHasSelector(state: WorkspaceStacksState, selector: SessionSelector): boolean {
  return slotOfSelector(state, selector) !== undefined;
}

export function canAddTabToSlot(
  state: WorkspaceStacksState,
  slotKey: SlotKey,
  selector: SessionSelector,
): boolean {
  if (!state.has(slotKey)) return false;
  if (workspaceHasSelector(state, selector)) return false;
  return totalWorkspaceMemberCount(state) < WORKSPACE_STACK_MEMBER_CAP;
}

export function addTabToSlot(
  state: WorkspaceStacksState,
  slotKey: SlotKey,
  selector: SessionSelector,
  activate = true,
): WorkspaceStacksState | undefined {
  if (!canAddTabToSlot(state, slotKey, selector)) return undefined;
  const stack = state.get(slotKey)!;
  const nextSel = freezeSelector(selector);
  const nextKey = sessionKey(nextSel);
  const next = new Map(state);
  next.set(slotKey, Object.freeze({
    ...stack,
    members: Object.freeze([...stack.members, nextSel]),
    activeKey: activate ? nextKey : stack.activeKey,
  }));
  return next;
}

export function activateTabInSlot(
  state: WorkspaceStacksState,
  slotKey: SlotKey,
  memberKey: string,
): WorkspaceStacksState {
  const stack = state.get(slotKey);
  if (!stack || stack.activeKey === memberKey) return state;
  if (!stack.members.some((sel) => sessionKey(sel) === memberKey)) return state;
  const next = new Map(state);
  next.set(slotKey, Object.freeze({ ...stack, activeKey: memberKey }));
  return next;
}

export function reorderTabInSlot(
  state: WorkspaceStacksState,
  slotKey: SlotKey,
  memberKey: string,
  beforeKey?: string,
): WorkspaceStacksState {
  const stack = state.get(slotKey);
  if (!stack || stack.members.length < 2 || memberKey === beforeKey) return state;
  const moving = stack.members.find((sel) => sessionKey(sel) === memberKey);
  if (!moving) return state;
  const without = stack.members.filter((sel) => sessionKey(sel) !== memberKey);
  const insertIdx = beforeKey !== undefined
    ? without.findIndex((sel) => sessionKey(sel) === beforeKey)
    : -1;
  const nextMembers = [...without];
  nextMembers.splice(insertIdx < 0 ? nextMembers.length : insertIdx, 0, moving);
  const unchanged = nextMembers.every((sel, idx) => sessionKey(sel) === sessionKey(stack.members[idx]!));
  if (unchanged) return state;
  const next = new Map(state);
  next.set(slotKey, Object.freeze({ ...stack, members: Object.freeze(nextMembers) }));
  return next;
}

/**
 * Removes a tab from a multi-tab slot (NEVER kills the tmux session).
 * Removing the anchor tab promotes the next remaining member to anchor leaf.
 */
export function removeTabFromSlot(
  state: WorkspaceStacksState,
  slotKey: SlotKey,
  memberKey: string,
): WorkspaceStackRemovalOutcome {
  const stack = state.get(slotKey);
  if (!stack || stack.members.length < 2) return Object.freeze({ kind: "invalid" });
  if (!stack.members.some((sel) => sessionKey(sel) === memberKey)) {
    return Object.freeze({ kind: "invalid" });
  }
  const remaining = stack.members.filter((sel) => sessionKey(sel) !== memberKey);
  const nextActive = pickNeighbourActive(stack.members, memberKey, stack.activeKey);
  const nextActiveKey = sessionKey(nextActive);
  const next = new Map(state);

  if (memberKey !== slotKey) {
    next.set(slotKey, Object.freeze({
      ...stack,
      members: Object.freeze(remaining),
      activeKey: nextActiveKey,
    }));
    return Object.freeze({ kind: "updated", state: next, nextActive });
  }

  // Anchor tab removed -> promote the first remaining tab to be the new saved anchor leaf.
  const newAnchor = remaining[0]!;
  const newSlotKey = sessionKey(newAnchor);
  next.delete(slotKey);
  next.set(newSlotKey, Object.freeze({
    slotKey: newSlotKey,
    anchor: newAnchor,
    members: Object.freeze(remaining),
    activeKey: nextActiveKey,
  }));
  return Object.freeze({
    kind: "promote_anchor",
    oldSlotKey: slotKey,
    newSlotKey,
    newAnchor,
    nextActive,
    state: next,
  });
}

/**
 * Combines all members of `fromSlotKey` into `toSlotKey` (center-drop of a slot).
 * Activates `fromSlot`'s active session inside `toSlot` so the operator immediately
 * sees the pane they dragged onto the target placement.
 */
export function combineSlotIntoTarget(
  state: WorkspaceStacksState,
  fromSlotKey: SlotKey,
  toSlotKey: SlotKey,
): WorkspaceStackCombineOutcome {
  if (fromSlotKey === toSlotKey) return Object.freeze({ kind: "invalid", reason: "same" });
  const from = state.get(fromSlotKey);
  const to = state.get(toSlotKey);
  if (!from || !to) return Object.freeze({ kind: "invalid", reason: "missing" });
  const seen = new Set(to.members.map(sessionKey));
  const merged = [...to.members];
  for (const member of from.members) {
    const key = sessionKey(member);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(member);
  }
  const otherMembers = totalWorkspaceMemberCount(state) - from.members.length - to.members.length;
  if (otherMembers + merged.length > WORKSPACE_STACK_MEMBER_CAP) {
    return Object.freeze({ kind: "invalid", reason: "cap" });
  }
  const nextActive = slotActiveSelector(state, fromSlotKey) ?? from.anchor;
  const next = new Map(state);
  next.delete(fromSlotKey);
  next.set(toSlotKey, Object.freeze({
    ...to,
    members: Object.freeze(merged),
    activeKey: sessionKey(nextActive),
  }));
  return Object.freeze({
    kind: "combined",
    fromSlotKey,
    toSlotKey,
    nextActive,
    state: next,
  });
}

/**
 * Moves a single tab from `fromSlotKey` into `toSlotKey` (optionally before `beforeKey`).
 * If `fromSlotKey` had 1 member, signals `collapseFromSlot: true`.
 * If `memberKey === fromSlotKey` on a multi-tab slot, promotes the next member to anchor.
 */
export function moveTabBetweenSlots(
  state: WorkspaceStacksState,
  fromSlotKey: SlotKey,
  memberKey: string,
  toSlotKey: SlotKey,
  beforeKey?: string,
): WorkspaceStackMoveTabOutcome {
  if (fromSlotKey === toSlotKey) return Object.freeze({ kind: "invalid", reason: "same" });
  const from = state.get(fromSlotKey);
  const to = state.get(toSlotKey);
  if (!from || !to) return Object.freeze({ kind: "invalid", reason: "missing" });
  const moving = from.members.find((sel) => sessionKey(sel) === memberKey);
  if (!moving) return Object.freeze({ kind: "invalid", reason: "missing" });

  const nextToMembers = [...to.members];
  const insertIdx = beforeKey !== undefined
    ? nextToMembers.findIndex((sel) => sessionKey(sel) === beforeKey)
    : -1;
  nextToMembers.splice(insertIdx < 0 ? nextToMembers.length : insertIdx, 0, moving);

  const next = new Map(state);
  next.set(toSlotKey, Object.freeze({
    ...to,
    members: Object.freeze(nextToMembers),
    activeKey: memberKey,
  }));

  if (from.members.length <= 1) {
    next.delete(fromSlotKey);
    return Object.freeze({
      kind: "moved",
      tab: moving,
      fromSlotKey,
      toSlotKey,
      collapseFromSlot: true,
      state: next,
    });
  }

  const remaining = from.members.filter((sel) => sessionKey(sel) !== memberKey);
  const nextFromActive = pickNeighbourActive(from.members, memberKey, from.activeKey);
  if (memberKey === fromSlotKey) {
    const newAnchor = remaining[0]!;
    const newSlotKey = sessionKey(newAnchor);
    next.delete(fromSlotKey);
    next.set(newSlotKey, Object.freeze({
      slotKey: newSlotKey,
      anchor: newAnchor,
      members: Object.freeze(remaining),
      activeKey: sessionKey(nextFromActive),
    }));
    return Object.freeze({
      kind: "moved",
      tab: moving,
      fromSlotKey,
      toSlotKey,
      collapseFromSlot: false,
      promoteAnchor: Object.freeze({ oldSlotKey: fromSlotKey, newAnchor, newSlotKey }),
      state: next,
    });
  }

  next.set(fromSlotKey, Object.freeze({
    ...from,
    members: Object.freeze(remaining),
    activeKey: sessionKey(nextFromActive),
  }));
  return Object.freeze({
    kind: "moved",
    tab: moving,
    fromSlotKey,
    toSlotKey,
    collapseFromSlot: false,
    state: next,
  });
}

/**
 * Splits a tab out of a multi-tab slot into its own standalone slot.
 * Caller checks `PANE_CAP` and mutates the workspace tree via `splitLeaf`.
 */
export function splitTabOutOfSlot(
  state: WorkspaceStacksState,
  slotKey: SlotKey,
  memberKey: string,
): WorkspaceStackSplitOutOutcome {
  const stack = state.get(slotKey);
  if (!stack) return Object.freeze({ kind: "invalid", reason: "missing" });
  if (stack.members.length < 2) return Object.freeze({ kind: "invalid", reason: "single" });
  const tab = stack.members.find((sel) => sessionKey(sel) === memberKey);
  if (!tab) return Object.freeze({ kind: "invalid", reason: "missing" });

  const remaining = stack.members.filter((sel) => sessionKey(sel) !== memberKey);
  const nextRemainingActive = pickNeighbourActive(stack.members, memberKey, stack.activeKey);
  const next = new Map(state);

  let promoteAnchor: Readonly<{ oldSlotKey: SlotKey; newAnchor: SessionSelector; newSlotKey: SlotKey }> | undefined;
  if (memberKey === slotKey) {
    const newAnchor = remaining[0]!;
    const newSlotKey = sessionKey(newAnchor);
    next.delete(slotKey);
    next.set(newSlotKey, Object.freeze({
      slotKey: newSlotKey,
      anchor: newAnchor,
      members: Object.freeze(remaining),
      activeKey: sessionKey(nextRemainingActive),
    }));
    promoteAnchor = Object.freeze({ oldSlotKey: slotKey, newAnchor, newSlotKey });
  } else {
    next.set(slotKey, Object.freeze({
      ...stack,
      members: Object.freeze(remaining),
      activeKey: sessionKey(nextRemainingActive),
    }));
  }

  const splitKey = sessionKey(tab);
  next.set(splitKey, Object.freeze({
    slotKey: splitKey,
    anchor: tab,
    members: Object.freeze([tab]),
    activeKey: splitKey,
  }));

  return Object.freeze({
    kind: "split_out",
    tab,
    ...(promoteAnchor ? { promoteAnchor } : {}),
    state: next,
  });
}

export function renameSessionInStacksState(
  state: WorkspaceStacksState,
  oldSelector: SessionSelector,
  nextSelector: SessionSelector,
): WorkspaceStacksState {
  const oldKey = sessionKey(oldSelector);
  const newKey = sessionKey(nextSelector);
  if (oldKey === newKey) return state;
  const frozenNext = freezeSelector(nextSelector);

  // Determine which slot owns `newKey` after rename to guarantee global uniqueness:
  // 1) Any slot whose anchor is already `newKey` (or renames from `oldKey` -> `newKey`) keeps anchor ownership.
  // 2) Otherwise, the slot that actually owned `oldKey` as a member wins `newKey` over any stale missing
  //    non-anchor member with key `newKey` in another slot.
  let winnerSlotKey: string | undefined;
  for (const [slotKey, stack] of state.entries()) {
    const nextSlotKey = slotKey === oldKey ? newKey : slotKey;
    if (nextSlotKey === newKey) {
      winnerSlotKey = nextSlotKey;
      break;
    }
  }
  if (!winnerSlotKey) {
    for (const [slotKey, stack] of state.entries()) {
      if (stack.members.some((m) => sameSession(m, oldSelector))) {
        winnerSlotKey = slotKey;
        break;
      }
    }
  }

  let changed = false;
  const out = new Map<SlotKey, WorkspaceSlotStack>();
  for (const [slotKey, stack] of state.entries()) {
    const nextSlotKey = slotKey === oldKey ? newKey : slotKey;
    const nextAnchor = sameSession(stack.anchor, oldSelector) ? frozenNext : stack.anchor;
    let membersChanged = false;
    const seen = new Set<string>();
    const nextMembers: SessionSelector[] = [];
    for (const member of stack.members) {
      const mapped = sameSession(member, oldSelector) ? frozenNext : member;
      if (mapped !== member) membersChanged = true;
      const key = sessionKey(mapped);
      if (key === newKey && winnerSlotKey && nextSlotKey !== winnerSlotKey) {
        membersChanged = true;
        continue;
      }
      if (seen.has(key)) {
        membersChanged = true;
        continue;
      }
      seen.add(key);
      nextMembers.push(mapped);
    }
    const nextActiveKey = stack.activeKey === oldKey ? newKey : stack.activeKey;
    const resolvedActive = seen.has(nextActiveKey) ? nextActiveKey : nextSlotKey;
    if (nextSlotKey !== slotKey || nextAnchor !== stack.anchor || membersChanged || resolvedActive !== stack.activeKey) {
      changed = true;
      out.set(nextSlotKey, Object.freeze({
        slotKey: nextSlotKey,
        anchor: nextAnchor,
        members: Object.freeze(nextMembers),
        activeKey: resolvedActive,
      }));
    } else {
      out.set(slotKey, stack);
    }
  }
  return changed ? out : state;
}

/**
 * Replaces a non-anchor member inside `slotKey` (used when switching sessions
 * in place on a stacked tab without disturbing the slot's anchor leaf).
 */
export function replaceMemberInSlot(
  state: WorkspaceStacksState,
  slotKey: SlotKey,
  oldMemberKey: string,
  nextSelector: SessionSelector,
): WorkspaceStacksState | undefined {
  if (oldMemberKey === slotKey) return undefined;
  const stack = state.get(slotKey);
  if (!stack) return undefined;
  const idx = stack.members.findIndex((sel) => sessionKey(sel) === oldMemberKey);
  if (idx < 0) return undefined;
  const nextSel = freezeSelector(nextSelector);
  const nextKey = sessionKey(nextSel);
  if (nextKey !== oldMemberKey && workspaceHasSelector(state, nextSel)) return undefined;
  const nextMembers = [...stack.members];
  nextMembers[idx] = nextSel;
  const next = new Map(state);
  next.set(slotKey, Object.freeze({
    ...stack,
    members: Object.freeze(nextMembers),
    activeKey: stack.activeKey === oldMemberKey ? nextKey : stack.activeKey,
  }));
  return next;
}

/** Rewrites a renamed tmux session inside a serialized stacks snapshot (e.g. Undo history), enforcing global uniqueness. */
export function renameSessionInStoredStacks(
  stored: StoredWorkspaceStacksMap | undefined,
  oldSelector: SessionSelector,
  nextSelector: SessionSelector,
): StoredWorkspaceStacksMap | undefined {
  if (!stored) return stored;
  const oldKey = sessionKey(oldSelector);
  const newKey = sessionKey(nextSelector);
  if (oldKey === newKey) return stored;
  const frozenNext = freezeSelector(nextSelector);
  const entries = Object.entries(stored);
  let winnerSlotKey: string | undefined;
  for (const [slotKey] of entries) {
    const nextSlotKey = slotKey === oldKey ? newKey : slotKey;
    if (nextSlotKey === newKey) {
      winnerSlotKey = nextSlotKey;
      break;
    }
  }
  if (!winnerSlotKey) {
    for (const [slotKey, record] of entries) {
      if (record.members.some((m) => sameSession(m, oldSelector))) {
        winnerSlotKey = slotKey;
        break;
      }
    }
  }
  let changed = false;
  const next: Record<string, StoredSlotStackRecord> = {};
  for (const [slotKey, record] of entries) {
    const nextSlotKey = slotKey === oldKey ? newKey : slotKey;
    let membersChanged = false;
    const seen = new Set<string>();
    const nextMembers: SessionSelector[] = [];
    for (const member of record.members) {
      const mapped = sameSession(member, oldSelector) ? frozenNext : member;
      if (mapped !== member) membersChanged = true;
      const key = sessionKey(mapped);
      if (key === newKey && winnerSlotKey && nextSlotKey !== winnerSlotKey) {
        membersChanged = true;
        continue;
      }
      if (seen.has(key)) {
        membersChanged = true;
        continue;
      }
      seen.add(key);
      nextMembers.push(mapped);
    }
    const nextActiveKey = record.activeKey === oldKey ? newKey : record.activeKey;
    const resolvedActive = seen.has(nextActiveKey) ? nextActiveKey : nextSlotKey;
    if (nextSlotKey !== slotKey || membersChanged || resolvedActive !== record.activeKey) {
      changed = true;
      if (nextMembers.length >= 2) {
        next[nextSlotKey] = Object.freeze({
          members: Object.freeze(nextMembers),
          activeKey: resolvedActive,
        });
      }
    } else {
      next[slotKey] = record;
    }
  }
  if (!changed) return stored;
  return Object.keys(next).length > 0 ? Object.freeze(next) : undefined;
}

/** Propagates a local non-anchor member replacement into a serialized Undo stack snapshot. */
export function replaceMemberInStoredStacks(
  stored: StoredWorkspaceStacksMap | undefined,
  slotKey: SlotKey,
  oldMemberKey: string,
  nextSelector: SessionSelector,
  blockedKeys: ReadonlySet<string>,
): StoredWorkspaceStacksMap | undefined {
  if (!stored || oldMemberKey === slotKey) return stored;
  const record = stored[slotKey];
  if (!record) return stored;
  const idx = record.members.findIndex((m) => sessionKey(m) === oldMemberKey);
  if (idx < 0) return stored;
  const frozenNext = freezeSelector(nextSelector);
  const nextKey = sessionKey(frozenNext);
  if (nextKey !== oldMemberKey) {
    if (blockedKeys.has(nextKey)) return stored;
    for (const rec of Object.values(stored)) {
      if (rec.members.some((m) => sessionKey(m) === nextKey)) return stored;
    }
  }
  const nextMembers = [...record.members];
  nextMembers[idx] = frozenNext;
  return Object.freeze({
    ...stored,
    [slotKey]: Object.freeze({
      members: Object.freeze(nextMembers),
      activeKey: record.activeKey === oldMemberKey ? nextKey : record.activeKey,
    }),
  });
}

/** Propagates a local non-anchor tab removal into a serialized Undo stack snapshot. */
export function removeMemberFromStoredStacks(
  stored: StoredWorkspaceStacksMap | undefined,
  slotKey: SlotKey,
  memberKey: string,
): StoredWorkspaceStacksMap | undefined {
  if (!stored || memberKey === slotKey) return stored;
  const record = stored[slotKey];
  if (!record || !record.members.some((m) => sessionKey(m) === memberKey)) return stored;
  const remaining = record.members.filter((m) => sessionKey(m) !== memberKey);
  const next: Record<string, StoredSlotStackRecord> = { ...stored };
  if (remaining.length < 2) {
    delete next[slotKey];
  } else {
    const nextActive = record.activeKey === memberKey
      ? sessionKey(pickNeighbourActive(record.members, memberKey, record.activeKey))
      : record.activeKey;
    next[slotKey] = Object.freeze({
      members: Object.freeze(remaining),
      activeKey: remaining.some((m) => sessionKey(m) === nextActive) ? nextActive : slotKey,
    });
  }
  return Object.keys(next).length > 0 ? Object.freeze(next) : undefined;
}

/** Rekeys an anchor slot's stack when the anchor leaf itself is replaced (preserving extra tabs). */
export function replaceAnchorInStacksState(
  state: WorkspaceStacksState,
  oldSlotKey: SlotKey,
  nextAnchor: SessionSelector,
): WorkspaceStacksState {
  const stack = state.get(oldSlotKey);
  if (!stack) return state;
  const frozenNext = freezeSelector(nextAnchor);
  const nextKey = sessionKey(frozenNext);
  if (nextKey === oldSlotKey) return state;
  const next = new Map(state);
  next.delete(oldSlotKey);
  const seen = new Set<string>([nextKey]);
  const nextMembers: SessionSelector[] = [frozenNext];
  for (const member of stack.members) {
    const k = sessionKey(member);
    if (k === oldSlotKey || seen.has(k)) continue;
    seen.add(k);
    nextMembers.push(member);
  }
  const nextActiveKey = stack.activeKey === oldSlotKey ? nextKey : stack.activeKey;
  next.set(nextKey, Object.freeze({
    slotKey: nextKey,
    anchor: frozenNext,
    members: Object.freeze(nextMembers),
    activeKey: seen.has(nextActiveKey) ? nextActiveKey : nextKey,
  }));
  return next;
}

export function storedWorkspaceTotalMembers(
  tree: WorkspaceNode,
  stored: StoredWorkspaceStacksMap | undefined,
): number {
  return totalWorkspaceMemberCount(reconcileWorkspaceStacks(tree, stored));
}

/**
 * Merges extra tabs added on surviving slots into a restored Undo stack state
 * without reviving sessions already owned by the restored layout or exceeding
 * `WORKSPACE_STACK_MEMBER_CAP`.
 */
export function mergeSurvivingExtraTabs(
  restored: WorkspaceStacksState,
  current: WorkspaceStacksState,
): WorkspaceStacksState {
  let total = totalWorkspaceMemberCount(restored);
  if (total >= WORKSPACE_STACK_MEMBER_CAP) return restored;
  const taken = new Set<string>();
  for (const stack of restored.values()) {
    for (const member of stack.members) taken.add(sessionKey(member));
  }
  let changed = false;
  const next = new Map(restored);
  for (const [slotKey, restoredStack] of restored.entries()) {
    if (total >= WORKSPACE_STACK_MEMBER_CAP) break;
    const liveStack = current.get(slotKey);
    if (!liveStack || liveStack.members.length < 2) continue;
    const additions: SessionSelector[] = [];
    for (const member of liveStack.members) {
      if (total >= WORKSPACE_STACK_MEMBER_CAP) break;
      const key = sessionKey(member);
      if (taken.has(key)) continue;
      taken.add(key);
      additions.push(freezeSelector(member));
      total += 1;
    }
    if (additions.length > 0) {
      changed = true;
      next.set(slotKey, Object.freeze({
        ...restoredStack,
        members: Object.freeze([...restoredStack.members, ...additions]),
      }));
    }
  }
  return changed ? next : restored;
}

// --- Storage helpers (localStorage for saved workspaces, sessionStorage for scratch).

type PersistedStacksRoot = Record<string, Record<string, { members: SessionSelector[]; activeKey: string }>>;

const memoryFallback = new Map<string, PersistedStacksRoot>();

export function resetWorkspaceStacksMemoryCacheForTests(): void {
  memoryFallback.clear();
}

function resolveStorage(kind: "saved" | "scratch", win?: Window): Storage | undefined {
  const target = win ?? (typeof window !== "undefined" ? window : undefined);
  if (!target) return undefined;
  try {
    return kind === "saved" ? target.localStorage : target.sessionStorage;
  } catch {
    return undefined;
  }
}

function storageKeyFor(kind: "saved" | "scratch"): string {
  return kind === "saved" ? WORKSPACE_STACKS_STORAGE_KEY : SCRATCH_STACKS_STORAGE_KEY;
}

function sanitizeStoredRoot(raw: unknown): PersistedStacksRoot {
  const out: PersistedStacksRoot = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [scopeId, rawSlots] of Object.entries(raw as Record<string, unknown>)) {
    if (!scopeId || !rawSlots || typeof rawSlots !== "object" || Array.isArray(rawSlots)) continue;
    const cleanSlots: Record<string, { members: SessionSelector[]; activeKey: string }> = {};
    for (const [slotKey, rawRec] of Object.entries(rawSlots as Record<string, unknown>)) {
      if (!slotKey || !rawRec || typeof rawRec !== "object" || Array.isArray(rawRec)) continue;
      const obj = rawRec as Record<string, unknown>;
      if (!Array.isArray(obj.members)) continue;
      const members: SessionSelector[] = [];
      const seen = new Set<string>();
      for (const item of obj.members) {
        const parsed = parseSelector(item);
        if (!parsed) continue;
        const k = sessionKey(parsed);
        if (seen.has(k)) continue;
        seen.add(k);
        members.push(parsed);
        if (members.length >= WORKSPACE_STACK_MEMBER_CAP) break;
      }
      if (members.length < 2) continue;
      const activeKey = typeof obj.activeKey === "string" && seen.has(obj.activeKey)
        ? obj.activeKey
        : sessionKey(members[0]!);
      cleanSlots[slotKey] = { members, activeKey };
    }
    if (Object.keys(cleanSlots).length > 0) out[scopeId] = cleanSlots;
  }
  return out;
}

function readRoot(kind: "saved" | "scratch", win?: Window): PersistedStacksRoot {
  const key = storageKeyFor(kind);
  const storage = resolveStorage(kind, win);
  if (!storage) return memoryFallback.get(key) ?? {};
  try {
    const raw = storage.getItem(key);
    if (!raw) return {};
    return sanitizeStoredRoot(JSON.parse(raw));
  } catch {
    return memoryFallback.get(key) ?? {};
  }
}

function writeRoot(kind: "saved" | "scratch", root: PersistedStacksRoot, win?: Window): boolean {
  const key = storageKeyFor(kind);
  const storage = resolveStorage(kind, win);
  if (Object.keys(root).length === 0) {
    memoryFallback.delete(key);
    if (!storage) return true;
    try {
      storage.removeItem(key);
      return true;
    } catch {
      return false;
    }
  }
  memoryFallback.set(key, root);
  if (!storage) return true;
  try {
    storage.setItem(key, JSON.stringify(root));
    return true;
  } catch {
    return false;
  }
}

export function readStoredWorkspaceStacks(
  scope: WorkspaceStacksScope | undefined,
  win?: Window,
): StoredWorkspaceStacksMap | undefined {
  if (!scope) return undefined;
  const root = readRoot(scope.kind, win);
  return root[scope.id];
}

export function writeStoredWorkspaceStacks(
  scope: WorkspaceStacksScope | undefined,
  state: WorkspaceStacksState,
  win?: Window,
): boolean {
  if (!scope) return false;
  const serialized = serializeWorkspaceStacks(state);
  const root = readRoot(scope.kind, win);
  if (Object.keys(serialized).length === 0) {
    if (!(scope.id in root)) return true;
    delete root[scope.id];
  } else {
    const mutable: Record<string, { members: SessionSelector[]; activeKey: string }> = {};
    for (const [k, v] of Object.entries(serialized)) {
      mutable[k] = { members: [...v.members], activeKey: v.activeKey };
    }
    root[scope.id] = mutable;
  }
  return writeRoot(scope.kind, root, win);
}

export function migrateWorkspaceStacks(
  fromScope: WorkspaceStacksScope,
  toScope: WorkspaceStacksScope,
  win?: Window,
): boolean {
  if (fromScope.kind === toScope.kind && fromScope.id === toScope.id) return true;
  const sourceRoot = readRoot(fromScope.kind, win);
  const payload = sourceRoot[fromScope.id];
  if (!payload) return true;
  // Write the destination FIRST so a storage quota failure never deletes the source copy.
  const targetRoot = fromScope.kind === toScope.kind ? { ...sourceRoot } : readRoot(toScope.kind, win);
  targetRoot[toScope.id] = payload;
  if (fromScope.kind === toScope.kind) {
    delete targetRoot[fromScope.id];
  }
  if (!writeRoot(toScope.kind, targetRoot, win)) {
    return false;
  }
  if (fromScope.kind !== toScope.kind) {
    delete sourceRoot[fromScope.id];
    writeRoot(fromScope.kind, sourceRoot, win);
  }
  return true;
}

export function pruneWorkspaceStacksSavedWorkspaces(
  keepWorkspaceIds: ReadonlySet<string>,
  win?: Window,
): void {
  const root = readRoot("saved", win);
  let changed = false;
  for (const wsId of Object.keys(root)) {
    if (!keepWorkspaceIds.has(wsId)) {
      delete root[wsId];
      changed = true;
    }
  }
  if (changed) writeRoot("saved", root, win);
}

export function migrateWorkspaceStacksForSessionRename(
  oldSelector: SessionSelector,
  nextSelector: SessionSelector,
  win?: Window,
): void {
  const oldKey = sessionKey(oldSelector);
  const newKey = sessionKey(nextSelector);
  if (oldKey === newKey) return;
  const frozenNext = freezeSelector(nextSelector);
  for (const kind of ["saved", "scratch"] as const) {
    const root = readRoot(kind, win);
    let changed = false;
    for (const [scopeId, slots] of Object.entries(root)) {
      const entries = Object.entries(slots);
      let winnerSlotKey: string | undefined;
      for (const [slotKey] of entries) {
        const nextSlotKey = slotKey === oldKey ? newKey : slotKey;
        if (nextSlotKey === newKey) {
          winnerSlotKey = nextSlotKey;
          break;
        }
      }
      if (!winnerSlotKey) {
        for (const [slotKey, rec] of entries) {
          if (rec.members.some((m) => sameSession(m, oldSelector))) {
            winnerSlotKey = slotKey;
            break;
          }
        }
      }
      const nextSlots: Record<string, { members: SessionSelector[]; activeKey: string }> = {};
      let scopeChanged = false;
      for (const [slotKey, rec] of entries) {
        const nextSlotKey = slotKey === oldKey ? newKey : slotKey;
        let membersChanged = false;
        const seen = new Set<string>();
        const nextMembers: SessionSelector[] = [];
        for (const member of rec.members) {
          const mapped = sameSession(member, oldSelector) ? frozenNext : member;
          if (mapped !== member) membersChanged = true;
          const k = sessionKey(mapped);
          if (k === newKey && winnerSlotKey && nextSlotKey !== winnerSlotKey) {
            membersChanged = true;
            continue;
          }
          if (seen.has(k)) {
            membersChanged = true;
            continue;
          }
          seen.add(k);
          nextMembers.push(mapped);
        }
        const nextActive = rec.activeKey === oldKey ? newKey : rec.activeKey;
        const resolvedActive = seen.has(nextActive) ? nextActive : (nextMembers[0] ? sessionKey(nextMembers[0]) : nextSlotKey);
        if (nextSlotKey !== slotKey || membersChanged || resolvedActive !== rec.activeKey) {
          scopeChanged = true;
        }
        if (nextMembers.length >= 2) {
          nextSlots[nextSlotKey] = {
            members: nextMembers,
            activeKey: resolvedActive,
          };
        } else {
          scopeChanged = true;
        }
      }
      if (scopeChanged) {
        changed = true;
        if (Object.keys(nextSlots).length > 0) root[scopeId] = nextSlots;
        else delete root[scopeId];
      }
    }
    if (changed) writeRoot(kind, root, win);
  }
}
