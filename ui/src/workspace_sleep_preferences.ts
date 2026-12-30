// Device-local workspace sleeping-pane preferences.
//
// Sleep intent is strictly a browser-local resource preference scoped to
// (workspaceScope, slotKey), anchored on the saved leaf key and never written
// to the server workspace record:
// - Saved workspaces persist in localStorage keyed by workspaceId.
// - Scratch workspaces persist in sessionStorage keyed by scratchId, and
//   migrate cleanly into localStorage on Save As.
// - Storage unavailability falls back honestly to an in-memory map for the
//   lifetime of the tab without throwing or blocking Sleep/Wake.

export const WORKSPACE_SLEEP_STORAGE_KEY = "persea-workspace-sleeping-panes-v1";
export const SCRATCH_SLEEP_STORAGE_KEY = "persea-workspace-sleeping-scratch-v1";

/** Durable slot anchor key (`sessionKey(anchorLeaf.session)`) stored per workspace. */
export type WorkspaceSlotKey = string;

export type SleepScope =
  | Readonly<{ kind: "saved"; id: string }>
  | Readonly<{ kind: "scratch"; id: string }>;

const MAX_SCOPES = 64;
const MAX_KEYS_PER_SCOPE = 16;

const memorySaved = new Map<string, string[]>();
const memoryScratch = new Map<string, string[]>();

function storageFor(scope: SleepScope, win: Window | undefined): Storage | undefined {
  if (!win) return undefined;
  try {
    return scope.kind === "saved" ? win.localStorage : win.sessionStorage;
  } catch {
    return undefined;
  }
}

function keyFor(kind: SleepScope["kind"]): string {
  return kind === "saved" ? WORKSPACE_SLEEP_STORAGE_KEY : SCRATCH_SLEEP_STORAGE_KEY;
}

function memoryFor(kind: SleepScope["kind"]): Map<string, string[]> {
  return kind === "saved" ? memorySaved : memoryScratch;
}

function parseMap(raw: string | null | undefined): Map<string, string[]> {
  const result = new Map<string, string[]>();
  if (!raw) return result;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return result;
    for (const [scopeId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof scopeId !== "string" || scopeId.length === 0 || scopeId.length > 128) continue;
      if (!Array.isArray(value)) continue;
      const clean: string[] = [];
      const seen = new Set<string>();
      for (const item of value) {
        if (typeof item !== "string" || item.length === 0 || item.length > 512 || seen.has(item)) continue;
        seen.add(item);
        clean.push(item);
        if (clean.length >= MAX_KEYS_PER_SCOPE) break;
      }
      if (clean.length > 0) {
        result.set(scopeId, clean);
        if (result.size >= MAX_SCOPES) break;
      }
    }
  } catch {
    return new Map();
  }
  return result;
}

function readBucket(kind: SleepScope["kind"], win: Window | undefined): Map<string, string[]> {
  const storage = storageFor({ kind, id: "" }, win);
  if (!storage) {
    const copy = new Map<string, string[]>();
    for (const [k, v] of memoryFor(kind)) copy.set(k, [...v]);
    return copy;
  }
  try {
    return parseMap(storage.getItem(keyFor(kind)));
  } catch {
    const copy = new Map<string, string[]>();
    for (const [k, v] of memoryFor(kind)) copy.set(k, [...v]);
    return copy;
  }
}

function writeBucket(kind: SleepScope["kind"], map: Map<string, string[]>, win: Window | undefined): boolean {
  const mem = memoryFor(kind);
  mem.clear();
  const obj: Record<string, string[]> = {};
  let count = 0;
  for (const [scopeId, keys] of map) {
    if (keys.length === 0) continue;
    const bounded = keys.slice(0, MAX_KEYS_PER_SCOPE);
    mem.set(scopeId, [...bounded]);
    obj[scopeId] = bounded;
    count += 1;
    if (count >= MAX_SCOPES) break;
  }
  const storage = storageFor({ kind, id: "" }, win);
  if (!storage) return false;
  try {
    if (count === 0) storage.removeItem(keyFor(kind));
    else storage.setItem(keyFor(kind), JSON.stringify(obj));
    return true;
  } catch {
    return false;
  }
}

export function readSleepingPaneKeys(
  scope: SleepScope | undefined,
  win: Window | undefined = typeof window !== "undefined" ? window : undefined,
): ReadonlySet<string> {
  if (!scope || !scope.id) return new Set();
  const bucket = readBucket(scope.kind, win);
  return new Set(bucket.get(scope.id) ?? []);
}

export function setPaneSleepingPreference(
  scope: SleepScope | undefined,
  leafKey: string,
  sleeping: boolean,
  win: Window | undefined = typeof window !== "undefined" ? window : undefined,
): boolean {
  if (!scope || !scope.id || !leafKey) return false;
  const bucket = readBucket(scope.kind, win);
  const current = new Set(bucket.get(scope.id) ?? []);
  if (sleeping) current.add(leafKey);
  else current.delete(leafKey);
  if (current.size === 0) bucket.delete(scope.id);
  else bucket.set(scope.id, [...current]);
  return writeBucket(scope.kind, bucket, win);
}

export function migrateSleepingPanePreferences(
  fromScope: SleepScope | undefined,
  toScope: SleepScope | undefined,
  win: Window | undefined = typeof window !== "undefined" ? window : undefined,
): void {
  if (!fromScope || !toScope || !fromScope.id || !toScope.id) return;
  if (fromScope.kind === toScope.kind && fromScope.id === toScope.id) return;
  const fromBucket = readBucket(fromScope.kind, win);
  const moved = fromBucket.get(fromScope.id);
  if (!moved || moved.length === 0) return;
  fromBucket.delete(fromScope.id);
  writeBucket(fromScope.kind, fromBucket, win);

  const toBucket = fromScope.kind === toScope.kind ? fromBucket : readBucket(toScope.kind, win);
  const merged = new Set([...(toBucket.get(toScope.id) ?? []), ...moved]);
  toBucket.set(toScope.id, [...merged]);
  writeBucket(toScope.kind, toBucket, win);
}

export function pruneSleepingLeaves(
  scope: SleepScope | undefined,
  liveLeafKeys: ReadonlySet<string>,
  win: Window | undefined = typeof window !== "undefined" ? window : undefined,
): void {
  if (!scope || !scope.id) return;
  const bucket = readBucket(scope.kind, win);
  const existing = bucket.get(scope.id);
  if (!existing || existing.length === 0) return;
  const kept = existing.filter((key) => liveLeafKeys.has(key));
  if (kept.length === existing.length) return;
  if (kept.length === 0) bucket.delete(scope.id);
  else bucket.set(scope.id, kept);
  writeBucket(scope.kind, bucket, win);
}

/**
 * Rewrites a sleeping leaf key (`oldLeafKey` -> `newLeafKey`) across all saved
 * and scratch sleep buckets when a tmux session is renamed in place.
 */
export function renameSleepingLeafKey(
  oldLeafKey: string,
  newLeafKey: string,
  win: Window | undefined = typeof window !== "undefined" ? window : undefined,
): void {
  if (!oldLeafKey || !newLeafKey || oldLeafKey === newLeafKey) return;
  for (const kind of ["saved", "scratch"] as const) {
    const bucket = readBucket(kind, win);
    let changed = false;
    for (const [id, keys] of bucket.entries()) {
      if (!keys.includes(oldLeafKey)) continue;
      const next = new Set(keys.map((k) => (k === oldLeafKey ? newLeafKey : k)));
      bucket.set(id, [...next]);
      changed = true;
    }
    if (changed) writeBucket(kind, bucket, win);
  }
}

export function pruneSleepingSavedWorkspaces(
  liveWorkspaceIds: ReadonlySet<string>,
  win: Window | undefined = typeof window !== "undefined" ? window : undefined,
): void {
  const bucket = readBucket("saved", win);
  let changed = false;
  for (const id of Array.from(bucket.keys())) {
    if (!liveWorkspaceIds.has(id)) {
      bucket.delete(id);
      changed = true;
    }
  }
  if (changed) writeBucket("saved", bucket, win);
}

const DEVICE_WEIGHTS_STORAGE_PREFIX = "persea-ws-weights-v1:";

/**
 * Rewrites a nested JSON split seam key (`JSON.stringify([dir, childSigs])`)
 * when a tmux session key changes from `oldKey` to `newKey`.
 */
export function remapSplitSeamKey(seam: string, oldKey: string, newKey: string): string {
  if (!oldKey || !newKey || oldKey === newKey) return seam;
  try {
    const parsed: unknown = JSON.parse(seam);
    if (!Array.isArray(parsed) || parsed.length !== 2 || typeof parsed[0] !== "string" || !Array.isArray(parsed[1])) {
      return seam;
    }
    let anyChanged = false;
    const nextSigs = (parsed[1] as unknown[]).map((sig) => {
      if (typeof sig !== "string") return sig;
      try {
        const keys: unknown = JSON.parse(sig);
        if (!Array.isArray(keys)) return sig;
        let sigChanged = false;
        const mapped = keys.map((k) => {
          if (k === oldKey) { sigChanged = true; anyChanged = true; return newKey; }
          return k;
        });
        return sigChanged ? JSON.stringify(mapped) : sig;
      } catch {
        return sig;
      }
    });
    return anyChanged ? JSON.stringify([parsed[0], nextSigs]) : seam;
  } catch {
    return seam;
  }
}

export function remapDeviceWeightsMap(
  weightsMap: ReadonlyMap<string, readonly number[]>,
  oldKey: string,
  newKey: string,
): Readonly<{ map: Map<string, readonly number[]>; changed: boolean }> {
  const remapped = new Map<string, readonly number[]>();
  let changed = false;
  for (const [seam, weights] of weightsMap.entries()) {
    const nextSeam = remapSplitSeamKey(seam, oldKey, newKey);
    if (nextSeam !== seam) changed = true;
    remapped.set(nextSeam, weights);
  }
  return Object.freeze({ map: remapped, changed });
}

/**
 * Rewrites device-local sleep and divider state for a single workspace when an
 * anchor tab is promoted to another member in that workspace only. Unlike
 * `migrateWorkspaceDeviceStateForSessionRename`, this never touches other
 * workspaces' sleep lists or divider weights.
 */
export function migrateSingleWorkspaceDeviceStateForLeafPromotion(
  scope: SleepScope | undefined,
  workspaceId: string | undefined,
  oldLeafKey: string,
  newLeafKey: string,
  win: Window | undefined = typeof window !== "undefined" ? window : undefined,
): void {
  if (!oldLeafKey || !newLeafKey || oldLeafKey === newLeafKey) return;
  if (scope) {
    const bucket = readBucket(scope.kind, win);
    const existing = bucket.get(scope.id);
    if (existing && existing.includes(oldLeafKey)) {
      const next = new Set(existing.map((k) => (k === oldLeafKey ? newLeafKey : k)));
      bucket.set(scope.id, [...next]);
      writeBucket(scope.kind, bucket, win);
    }
  }
  if (!win || !workspaceId) return;
  try {
    const storage = win.localStorage;
    const storageKey = `${DEVICE_WEIGHTS_STORAGE_PREFIX}${workspaceId}`;
    const raw = storage.getItem(storageKey);
    if (!raw) return;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
    let changed = false;
    const nextObj: Record<string, unknown> = {};
    for (const [seam, weights] of Object.entries(parsed as Record<string, unknown>)) {
      const nextSeam = remapSplitSeamKey(seam, oldLeafKey, newLeafKey);
      if (nextSeam !== seam) changed = true;
      nextObj[nextSeam] = weights;
    }
    if (changed) {
      storage.setItem(storageKey, JSON.stringify(nextObj));
    }
  } catch {
    /* ignore degraded storage */
  }
}

/**
 * Rewrites device-local workspace sleep preferences AND all stored per-workspace
 * divider weight seams referencing `oldLeafKey` -> `newLeafKey`. Invoked by both
 * WorkspacePage and Standalone terminal renames so renaming from any host keeps
 * sleeping panes and divider proportions intact across workspaces.
 */
export function migrateWorkspaceDeviceStateForSessionRename(
  oldLeafKey: string,
  newLeafKey: string,
  win: Window | undefined = typeof window !== "undefined" ? window : undefined,
): void {
  if (!oldLeafKey || !newLeafKey || oldLeafKey === newLeafKey) return;
  renameSleepingLeafKey(oldLeafKey, newLeafKey, win);
  if (!win) return;
  let storage: Storage;
  try {
    storage = win.localStorage;
  } catch {
    return;
  }
  const weightKeys: string[] = [];
  try {
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (k && k.startsWith(DEVICE_WEIGHTS_STORAGE_PREFIX)) weightKeys.push(k);
    }
  } catch {
    return;
  }
  for (const storageKey of weightKeys) {
    try {
      const raw = storage.getItem(storageKey);
      if (!raw) continue;
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      let changed = false;
      const nextObj: Record<string, unknown> = {};
      for (const [seam, weights] of Object.entries(parsed as Record<string, unknown>)) {
        const nextSeam = remapSplitSeamKey(seam, oldLeafKey, newLeafKey);
        if (nextSeam !== seam) changed = true;
        nextObj[nextSeam] = weights;
      }
      if (changed) {
        storage.setItem(storageKey, JSON.stringify(nextObj));
      }
    } catch {
      // ignore malformed entry
    }
  }
}

export function resetSleepingMemoryCacheForTests(): void {
  memorySaved.clear();
  memoryScratch.clear();
}
