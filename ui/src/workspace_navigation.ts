// Pure navigation-intent and ordering helpers shared by Dashboard and Workspace.
//
// Zero DOM or transport dependencies so both pages stay acyclic and every
// reload / open-intent / ordering rule can be unit-tested exhaustively.
import type { WorkspaceRecord } from "./workspace_api";

export const WORKSPACE_OPEN_INTENT_KEY = "persea-workspace-open-intent-v1";
export const WORKSPACE_RELOAD_MARKER_KEY = "persea-workspace-reload-v1";
export const WORKSPACE_ORDER_KEY = "persea-ws-order-v1";

export const WORKSPACE_OPEN_INTENT_MAX_AGE_MS = 30_000;
export const WORKSPACE_RELOAD_MAX_GAP_MS = 15_000;
const CLOCK_SKEW_TOLERANCE_MS = 5_000;
const WORKSPACE_ORDER_LIMIT = 64;
const WORKSPACE_ID_RE = /^[0-9a-f]{32}$/;

type StoredIntent = Readonly<{ workspaceId: string; at: number }>;

function readStoredIntent(
  storage: Pick<Storage, "getItem" | "removeItem"> | undefined,
  key: string,
): StoredIntent | undefined {
  if (!storage) return undefined;
  let raw: string | null;
  try {
    raw = storage.getItem(key);
    storage.removeItem(key);
  } catch {
    return undefined;
  }
  if (!raw) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const rec = parsed as Record<string, unknown>;
  if (typeof rec.workspaceId !== "string" || !WORKSPACE_ID_RE.test(rec.workspaceId)) return undefined;
  if (typeof rec.at !== "number" || !Number.isFinite(rec.at)) return undefined;
  return Object.freeze({ workspaceId: rec.workspaceId, at: rec.at });
}

function writeStoredIntent(
  storage: Pick<Storage, "setItem" | "removeItem"> | undefined,
  key: string,
  workspaceId: string,
  now: number,
): boolean {
  if (!storage || !WORKSPACE_ID_RE.test(workspaceId) || !Number.isFinite(now)) return false;
  try {
    storage.setItem(key, JSON.stringify({ workspaceId, at: now }));
    return true;
  } catch {
    try { storage.removeItem(key); } catch { /* ignore */ }
    return false;
  }
}

/**
 * Stages a one-shot same-tab intent token when the operator clicks a saved
 * workspace link from the Dashboard. Consumed and cleared on arrival.
 */
export function stageWorkspaceOpenIntent(
  storage: Pick<Storage, "setItem" | "removeItem"> | undefined,
  workspaceId: string,
  now: number = Date.now(),
): boolean {
  return writeStoredIntent(storage, WORKSPACE_OPEN_INTENT_KEY, workspaceId, now);
}

/**
 * Records the live saved workspace on pagehide so an immediate same-tab reload
 * (F5 / Cmd+R) can re-open directly without stopping at the landing card.
 */
export function writeWorkspaceReloadMarker(
  storage: Pick<Storage, "setItem" | "removeItem"> | undefined,
  workspaceId: string,
  now: number = Date.now(),
): boolean {
  return writeStoredIntent(storage, WORKSPACE_RELOAD_MARKER_KEY, workspaceId, now);
}

export type WorkspaceAutoOpenSource = "dashboard" | "reload";

export type WorkspaceAutoOpenContext = Readonly<{
  storage: Pick<Storage, "getItem" | "removeItem"> | undefined;
  workspaceId: string;
  initialLoad: boolean;
  navigationType: string | undefined;
  visible: boolean;
  timeOriginMs: number;
  nowMs: number;
}>;

/**
 * Consumes (and always clears) any staged Dashboard or reload intent for this
 * tab. Returns the verified direct-open source only when the arrival carries
 * fresh same-tab operator intent; bare URLs, hash changes, hidden tabs,
 * duplicated tabs, and Back/Forward navigations always return undefined.
 */
export function consumeWorkspaceAutoOpen(ctx: WorkspaceAutoOpenContext): WorkspaceAutoOpenSource | undefined {
  // Always clear both one-shot markers on every boot so neither can leak into
  // a later hash edit, Back/Forward transition, or duplicated tab.
  const dashboardIntent = readStoredIntent(ctx.storage, WORKSPACE_OPEN_INTENT_KEY);
  const reloadMarker = readStoredIntent(ctx.storage, WORKSPACE_RELOAD_MARKER_KEY);
  if (!ctx.initialLoad || !ctx.visible) return undefined;

  if (
    dashboardIntent !== undefined
    && dashboardIntent.workspaceId === ctx.workspaceId
    && ctx.navigationType !== "back_forward"
  ) {
    const age = ctx.nowMs - dashboardIntent.at;
    if (age >= -CLOCK_SKEW_TOLERANCE_MS && age <= WORKSPACE_OPEN_INTENT_MAX_AGE_MS) {
      return "dashboard";
    }
  }

  if (
    ctx.navigationType === "reload"
    && reloadMarker !== undefined
    && reloadMarker.workspaceId === ctx.workspaceId
  ) {
    const referenceMs = Number.isFinite(ctx.timeOriginMs) && ctx.timeOriginMs > 0 ? ctx.timeOriginMs : ctx.nowMs;
    const gap = referenceMs - reloadMarker.at;
    if (gap >= -CLOCK_SKEW_TOLERANCE_MS && gap <= WORKSPACE_RELOAD_MAX_GAP_MS) {
      return "reload";
    }
  }

  return undefined;
}

/**
 * Byte-lexicographic comparator matching internal/frontdoor/workspace_store.go.
 */
export function compareWorkspaceRecords(a: WorkspaceRecord, b: WorkspaceRecord): number {
  if (a.normalizedName !== b.normalizedName) {
    return a.normalizedName < b.normalizedName ? -1 : 1;
  }
  if (a.workspaceId !== b.workspaceId) {
    return a.workspaceId < b.workspaceId ? -1 : 1;
  }
  return 0;
}

export function readWorkspaceOrder(storage: Pick<Storage, "getItem"> | undefined): readonly string[] {
  if (!storage) return Object.freeze([]);
  let raw: string | null;
  try {
    raw = storage.getItem(WORKSPACE_ORDER_KEY);
  } catch {
    return Object.freeze([]);
  }
  if (!raw) return Object.freeze([]);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return Object.freeze([]);
  }
  if (!Array.isArray(parsed)) return Object.freeze([]);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of parsed) {
    if (typeof item !== "string" || !WORKSPACE_ID_RE.test(item) || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
    if (out.length >= WORKSPACE_ORDER_LIMIT) break;
  }
  return Object.freeze(out);
}

export function writeWorkspaceOrder(
  storage: Pick<Storage, "setItem" | "removeItem"> | undefined,
  ids: readonly string[],
): boolean {
  if (!storage) return false;
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const id of ids) {
    if (!WORKSPACE_ID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    clean.push(id);
    if (clean.length >= WORKSPACE_ORDER_LIMIT) break;
  }
  try {
    if (clean.length === 0) storage.removeItem(WORKSPACE_ORDER_KEY);
    else storage.setItem(WORKSPACE_ORDER_KEY, JSON.stringify(clean));
    return true;
  } catch {
    return false;
  }
}

/**
 * Orders workspaces using per-browser custom order when present, appending any
 * unlisted workspaces in canonical server order.
 */
export function sortWorkspacesByOrder(
  records: readonly WorkspaceRecord[],
  customOrder: readonly string[],
): readonly WorkspaceRecord[] {
  const canonical = [...records].sort(compareWorkspaceRecords);
  if (customOrder.length === 0) return Object.freeze(canonical);
  const rank = new Map<string, number>();
  customOrder.forEach((id, index) => rank.set(id, index));
  const pinned: WorkspaceRecord[] = [];
  const rest: WorkspaceRecord[] = [];
  for (const record of canonical) {
    if (rank.has(record.workspaceId)) pinned.push(record);
    else rest.push(record);
  }
  pinned.sort((a, b) => (rank.get(a.workspaceId) ?? 0) - (rank.get(b.workspaceId) ?? 0));
  return Object.freeze([...pinned, ...rest]);
}
