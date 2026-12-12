import type { DashboardInventory, DashboardSession, DraftScopeResolution } from "./dashboard";
import type { SessionDiscovery } from "./session_discovery";
import { sessionScopeIdentity, type LastSessionRecord } from "./session_memory";

export const RECENT_PAGE_SIZE = 3;
export const SESSION_PAGE_SIZE = 10;

export function totalPageCount(totalItems: number, pageSize: number): number {
  if (!Number.isSafeInteger(totalItems) || totalItems <= 0 || !Number.isSafeInteger(pageSize) || pageSize <= 0) {
    return 1;
  }
  return Math.ceil(totalItems / pageSize);
}

export function clampPage(page: number, totalItems: number, pageSize: number): number {
  const pages = totalPageCount(totalItems, pageSize);
  if (!Number.isSafeInteger(page) || page <= 0) return 0;
  return Math.min(page, pages - 1);
}

export function paginateItems<T>(items: readonly T[], page: number, pageSize: number): readonly T[] {
  if (items.length === 0 || !Number.isSafeInteger(pageSize) || pageSize <= 0) return [];
  const safePage = clampPage(page, items.length, pageSize);
  const start = safePage * pageSize;
  return items.slice(start, start + pageSize);
}

// A remembered name is only a lookup hint. The resulting row, handle and staged
// identity always come from the inventory that already supplied the main list.
export function recentSessionResolution(inventory: DashboardInventory, scope: string, name?: string): DraftScopeResolution {
  const sessions = inventory.realms.flatMap(realm => realm.servers.flatMap(server => server.sessions));
  const exact = sessions.filter(session => session.draftScope === scope);
  if (exact.length === 1) return { kind: "found", session: exact[0] };
  if (exact.length > 1) return { kind: "ambiguous" };
  const identity = sessionScopeIdentity(scope);
  if (!identity || !name) return { kind: "missing" };
  const named = sessions.filter(session => session.realm === identity.realm && session.server === identity.server && session.name === name);
  if (named.length === 1) return { kind: "found", session: named[0] };
  return { kind: named.length > 1 ? "ambiguous" : "missing" };
}

export type RecentSession = Readonly<{ session: DashboardSession; at: number; recreated: boolean }>;

export function recentSessions(inventory: DashboardInventory, discovery: SessionDiscovery, last?: LastSessionRecord): readonly RecentSession[] {
  const remembered = new Map(discovery.recent.map(item => [item.scope, { ...item }]));
  if (last) {
    const previous = remembered.get(last.draftScope);
    remembered.set(last.draftScope, { scope: last.draftScope, at: Math.max(last.at, previous?.at ?? 0), name: previous?.name ?? last.name });
  }
  const ordered = [...remembered.values()].sort((a, b) => b.at - a.at || (a.scope < b.scope ? -1 : a.scope > b.scope ? 1 : 0));
  const seen = new Set<string>();
  const result: RecentSession[] = [];
  for (const item of ordered) {
    const resolved = recentSessionResolution(inventory, item.scope, item.name);
    if (resolved.kind !== "found" || seen.has(resolved.session.draftScope)) continue;
    seen.add(resolved.session.draftScope);
    result.push({ session: resolved.session, at: item.at, recreated: resolved.session.draftScope !== item.scope });
  }
  return result;
}
