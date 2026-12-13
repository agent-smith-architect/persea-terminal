// Device-local workspace sleeping-pane preferences.
//
// Sleep intent is strictly a browser-local resource preference scoped to
// (workspaceScope, leafKey), never written to the server workspace record:
// - Saved workspaces persist in localStorage keyed by workspaceId.
// - Scratch workspaces persist in sessionStorage keyed by scratchId, and
//   migrate cleanly into localStorage on Save As.
// - Storage unavailability falls back honestly to an in-memory map for the
//   lifetime of the tab without throwing or blocking Sleep/Wake.

export const WORKSPACE_SLEEP_STORAGE_KEY = "persea-workspace-sleeping-panes-v1";
export const SCRATCH_SLEEP_STORAGE_KEY = "persea-workspace-sleeping-scratch-v1";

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

export function resetSleepingMemoryCacheForTests(): void {
  memorySaved.clear();
  memoryScratch.clear();
}
