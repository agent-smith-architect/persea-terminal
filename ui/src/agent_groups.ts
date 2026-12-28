import type { AgentStatePresentation } from "./agent_catalog";
import type { DashboardSession } from "./dashboard";
import type { AgentTerminal } from "./ephemeral_agents";
import type { WorkspaceRecord } from "./workspace_api";
import { leafEntries, sessionKey } from "./workspace_model";

export type AgentTone = AgentStatePresentation["tone"];

export type AgentGroupableItem = Readonly<{
  session: AgentTerminal;
  tone: AgentTone;
}>;

export type AgentGroupCurrentWorkspace = Readonly<{
  id: string;
  name: string;
  scratch: boolean;
  liveScopes: ReadonlySet<string>;
  // Optional ordered draftScopes matching live pane layout leaf order.
  leafOrder?: readonly string[];
}>;

export type AgentGroupSavedWorkspace = Readonly<{
  id: string;
  name: string;
  // Optional ordered session keys ("realm/server/name" via sessionKey) in leaf order.
  leafSessionKeys?: readonly string[];
}>;

export type AgentGroupKind = "current" | "saved" | "none" | "ephemeral";

export type AgentWorkspaceGroup<T extends AgentGroupableItem> = Readonly<{
  key: string;
  kind: AgentGroupKind;
  workspaceId?: string;
  label: string;
  scratch: boolean;
  items: readonly T[];
  attention: boolean;
  // Extra workspace memberships (other than the group an item is placed in), keyed by draftScope.
  extraWorkspaces: ReadonlyMap<string, readonly string[]>;
}>;

export type AgentGroupingContext = Readonly<{
  current?: AgentGroupCurrentWorkspace;
  saved: readonly AgentGroupSavedWorkspace[];
  savedIdsForSession: (session: Pick<DashboardSession, "realm" | "server" | "name">) => readonly string[];
  // Optional pre-captured scope order for stable rendering while a menu stays open.
  pinnedOrder?: ReadonlyMap<string, number>;
}>;

export type AgentGroupOrderSource = Readonly<{
  current?: AgentGroupCurrentWorkspace;
  saved: readonly WorkspaceRecord[];
}>;

export const UNASSIGNED_AGENT_GROUP_KEY = "__none__";
export const UNASSIGNED_AGENT_GROUP_LABEL = "Not in a workspace";
export const QUICK_SHELL_AGENT_GROUP_KEY = "ephemeral";
export const QUICK_SHELL_AGENT_GROUP_LABEL = "Quick shells";

export function savedWorkspaceGroupSpecs(
  records: readonly WorkspaceRecord[],
  excludeWorkspaceId?: string,
): readonly AgentGroupSavedWorkspace[] {
  const out: AgentGroupSavedWorkspace[] = [];
  for (const rec of records) {
    if (excludeWorkspaceId && rec.workspaceId === excludeWorkspaceId) continue;
    const keys: string[] = [];
    for (const entry of leafEntries(rec.tree)) {
      const k = sessionKey(entry.leaf.session);
      if (!keys.includes(k)) keys.push(k);
    }
    out.push(Object.freeze({
      id: rec.workspaceId,
      name: rec.name,
      leafSessionKeys: Object.freeze(keys),
    }));
  }
  return Object.freeze(out);
}

export function buildSavedWorkspaceIdsIndex(
  records: readonly WorkspaceRecord[],
): (session: Pick<DashboardSession, "realm" | "server" | "name">) => readonly string[] {
  const map = new Map<string, string[]>();
  for (const rec of records) {
    for (const entry of leafEntries(rec.tree)) {
      const k = sessionKey(entry.leaf.session);
      let ids = map.get(k);
      if (!ids) {
        ids = [];
        map.set(k, ids);
      }
      if (!ids.includes(rec.workspaceId)) ids.push(rec.workspaceId);
    }
  }
  return (session) => map.get(sessionKey({ realm: session.realm, server: session.server, name: session.name })) ?? [];
}

function defaultUnassignedCompare<T extends AgentGroupableItem>(a: T, b: T): number {
  const attnDiff = Number(b.tone === "attention") - Number(a.tone === "attention");
  if (attnDiff !== 0) return attnDiff;
  const actA = a.session.outputActivity ?? a.session.agent?.reportedAt ?? 0;
  const actB = b.session.outputActivity ?? b.session.agent?.reportedAt ?? 0;
  if (actA !== actB) return actB - actA;
  const nameA = (a.session.aliases[0]?.displayAlias ?? a.session.name).toLowerCase();
  const nameB = (b.session.aliases[0]?.displayAlias ?? b.session.name).toLowerCase();
  return nameA.localeCompare(nameB, undefined, { numeric: true });
}

function orderWithPin<T extends AgentGroupableItem>(
  items: T[],
  fallbackCompare: (a: T, b: T) => number,
  pinnedOrder?: ReadonlyMap<string, number>,
): T[] {
  if (!pinnedOrder || pinnedOrder.size === 0) {
    return items.sort(fallbackCompare);
  }
  return items.sort((a, b) => {
    const rankA = pinnedOrder.get(a.session.draftScope);
    const rankB = pinnedOrder.get(b.session.draftScope);
    if (rankA !== undefined && rankB !== undefined && rankA !== rankB) return rankA - rankB;
    if (rankA !== undefined && rankB === undefined) return -1;
    if (rankA === undefined && rankB !== undefined) return 1;
    return fallbackCompare(a, b);
  });
}

/**
 * The quick shells of an agent list, as one group: waiting agents first, then
 * the shells that belong to this page, then the most recent output.
 */
export function groupQuickShellAgents<T extends AgentGroupableItem>(
  items: readonly T[],
  isHere: (item: T) => boolean,
  pinnedOrder?: ReadonlyMap<string, number>,
): AgentWorkspaceGroup<T> | undefined {
  if (items.length === 0) return undefined;
  const ordered = orderWithPin([...items], (a, b) => Number(b.tone === "attention") - Number(a.tone === "attention")
    || Number(isHere(b)) - Number(isHere(a))
    || defaultUnassignedCompare(a, b), pinnedOrder);
  return Object.freeze({
    key: QUICK_SHELL_AGENT_GROUP_KEY,
    kind: "ephemeral",
    label: QUICK_SHELL_AGENT_GROUP_LABEL,
    scratch: false,
    items: Object.freeze(ordered),
    attention: ordered.some((item) => item.tone === "attention"),
    extraWorkspaces: new Map(),
  });
}

/**
 * Pure single-placement workspace grouping for live agent sessions.
 *
 * Placement priority:
 * 1. Current workspace if `session.draftScope` is in `current.liveScopes`.
 * 2. First saved workspace (in strip/provided order) containing the session.
 * 3. "Not in a workspace" group.
 *
 * Additional workspace memberships beyond the placed group are returned in
 * `extraWorkspaces` so rows can render a quiet `+N` indicator with full names
 * in tooltip/title while preserving exact single placement.
 */
export function groupAgentsByWorkspace<T extends AgentGroupableItem>(
  items: readonly T[],
  context: AgentGroupingContext,
): readonly AgentWorkspaceGroup<T>[] {
  const savedById = new Map<string, AgentGroupSavedWorkspace>();
  const savedOrderIndex = new Map<string, number>();
  context.saved.forEach((ws, idx) => {
    if (context.current && !context.current.scratch && ws.id === context.current.id) return;
    savedById.set(ws.id, ws);
    savedOrderIndex.set(ws.id, idx);
  });

  const currentItems: T[] = [];
  const currentExtras = new Map<string, readonly string[]>();

  const savedBuckets = new Map<string, { items: T[]; extras: Map<string, readonly string[]> }>();
  const unassignedItems: T[] = [];

  for (const item of items) {
    const scope = item.session.draftScope;
    const savedIds = context.savedIdsForSession(item.session);

    if (context.current && context.current.liveScopes.has(scope)) {
      currentItems.push(item);
      const otherNames: string[] = [];
      for (const id of savedIds) {
        if (!context.current.scratch && id === context.current.id) continue;
        const rec = savedById.get(id);
        if (rec && !otherNames.includes(rec.name)) otherNames.push(rec.name);
      }
      if (otherNames.length > 0) currentExtras.set(scope, Object.freeze(otherNames));
      continue;
    }

    // Find first matching saved workspace in strip/provided order.
    let placedId: string | undefined;
    let bestIdx = Number.POSITIVE_INFINITY;
    for (const id of savedIds) {
      const idx = savedOrderIndex.get(id);
      if (idx !== undefined && idx < bestIdx) {
        bestIdx = idx;
        placedId = id;
      }
    }

    if (placedId !== undefined) {
      let bucket = savedBuckets.get(placedId);
      if (!bucket) {
        bucket = { items: [], extras: new Map() };
        savedBuckets.set(placedId, bucket);
      }
      bucket.items.push(item);
      const otherNames: string[] = [];
      for (const id of savedIds) {
        if (id === placedId) continue;
        if (context.current && !context.current.scratch && id === context.current.id) {
          if (!otherNames.includes(context.current.name)) otherNames.push(context.current.name);
          continue;
        }
        const rec = savedById.get(id);
        if (rec && !otherNames.includes(rec.name)) otherNames.push(rec.name);
      }
      if (otherNames.length > 0) bucket.extras.set(scope, Object.freeze(otherNames));
    } else {
      unassignedItems.push(item);
    }
  }

  const groups: AgentWorkspaceGroup<T>[] = [];

  if (context.current && currentItems.length > 0) {
    const leafRank = new Map<string, number>();
    (context.current.leafOrder ?? []).forEach((s, idx) => {
      if (!leafRank.has(s)) leafRank.set(s, idx);
    });
    const ordered = orderWithPin(currentItems, (a, b) => {
      const attnDiff = Number(b.tone === "attention") - Number(a.tone === "attention");
      if (attnDiff !== 0) return attnDiff;
      const ra = leafRank.get(a.session.draftScope) ?? Number.POSITIVE_INFINITY;
      const rb = leafRank.get(b.session.draftScope) ?? Number.POSITIVE_INFINITY;
      if (ra !== rb) return ra - rb;
      return defaultUnassignedCompare(a, b);
    }, context.pinnedOrder);
    groups.push(Object.freeze({
      key: `current:${context.current.id}`,
      kind: "current",
      workspaceId: context.current.scratch ? undefined : context.current.id,
      label: context.current.name,
      scratch: context.current.scratch,
      items: Object.freeze(ordered),
      attention: ordered.some((i) => i.tone === "attention"),
      extraWorkspaces: currentExtras,
    }));
  }

  for (const ws of context.saved) {
    if (context.current && !context.current.scratch && ws.id === context.current.id) continue;
    const bucket = savedBuckets.get(ws.id);
    if (!bucket || bucket.items.length === 0) continue;
    const leafRank = new Map<string, number>();
    (ws.leafSessionKeys ?? []).forEach((k, idx) => {
      if (!leafRank.has(k)) leafRank.set(k, idx);
    });
    const ordered = orderWithPin(bucket.items, (a, b) => {
      const attnDiff = Number(b.tone === "attention") - Number(a.tone === "attention");
      if (attnDiff !== 0) return attnDiff;
      const ka = sessionKey({ realm: a.session.realm, server: a.session.server, name: a.session.name });
      const kb = sessionKey({ realm: b.session.realm, server: b.session.server, name: b.session.name });
      const ra = leafRank.get(ka) ?? Number.POSITIVE_INFINITY;
      const rb = leafRank.get(kb) ?? Number.POSITIVE_INFINITY;
      if (ra !== rb) return ra - rb;
      return defaultUnassignedCompare(a, b);
    }, context.pinnedOrder);
    groups.push(Object.freeze({
      key: `saved:${ws.id}`,
      kind: "saved",
      workspaceId: ws.id,
      label: ws.name,
      scratch: false,
      items: Object.freeze(ordered),
      attention: ordered.some((i) => i.tone === "attention"),
      extraWorkspaces: bucket.extras,
    }));
  }

  if (unassignedItems.length > 0) {
    const ordered = orderWithPin(unassignedItems, defaultUnassignedCompare, context.pinnedOrder);
    groups.push(Object.freeze({
      key: UNASSIGNED_AGENT_GROUP_KEY,
      kind: "none",
      label: UNASSIGNED_AGENT_GROUP_LABEL,
      scratch: false,
      items: Object.freeze(ordered),
      attention: ordered.some((i) => i.tone === "attention"),
      extraWorkspaces: new Map(),
    }));
  }

  return Object.freeze(groups);
}

/**
 * Compact relative age suitable for dense single-line metadata ("now", "3m", "2h", "4d").
 */
export function compactRelativeAge(unixSeconds: number | undefined, nowMs = Date.now()): string {
  if (!unixSeconds || !Number.isFinite(unixSeconds) || unixSeconds <= 0) return "";
  const delta = Math.max(0, Math.floor(nowMs / 1000) - Math.floor(unixSeconds));
  if (delta < 60) return "now";
  if (delta < 3600) return `${Math.floor(delta / 60)}m`;
  if (delta < 86_400) return `${Math.floor(delta / 3600)}h`;
  return `${Math.floor(delta / 86_400)}d`;
}

/**
 * Last up to 2 meaningful path segments for dense inline display (full path stays in title tooltip).
 */
export function compactDirectoryTail(dir: string | undefined, segments = 2): string {
  if (!dir) return "";
  const trimmed = dir.replace(/\/+$/, "");
  if (!trimmed) return "/";
  const parts = trimmed.split("/").filter(Boolean);
  if (parts.length <= segments) return parts.join("/") || "/";
  return parts.slice(-segments).join("/");
}
