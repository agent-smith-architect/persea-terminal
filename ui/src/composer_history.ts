export const COMPOSER_HISTORY_STORAGE_KEY = "persea-terminal.composer.history.v1";
export const COMPOSER_HISTORY_MAX_ENTRIES = 20;
export const COMPOSER_HISTORY_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const COMPOSER_HISTORY_MAX_ENTRY_CHARS = 65_536;
export const COMPOSER_HISTORY_MAX_STORAGE_BYTES = 256 * 1024;
export const COMPOSER_HISTORY_FUTURE_SKEW_MS = 60_000;
export const COMPOSER_HISTORY_PREVIEW_MAX_CHARS = 320;

export type ComposerHistoryFilter = "session" | "all";

export type ComposerHistoryEntry = Readonly<{
  id: string;
  scope: string;
  text: string;
  insertedAt: number;
}>;

export type ComposerHistoryCounts = Readonly<{
  session: number;
  all: number;
}>;

export type ComposerHistoryStorage = Readonly<{
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}>;

export type ComposerHistoryCache = {
  loaded: boolean;
  storageWriteFailed: boolean;
  rawSnapshot: string | null | undefined;
  oldestInsertedAt: number;
  newestInsertedAt: number;
  entries: ComposerHistoryEntry[];
};

const MAX_SCOPE_LENGTH = 4096;
const MAX_ID_LENGTH = 128;
const encoder = new TextEncoder();

let entrySerial = 0;

export function createComposerHistoryCache(): ComposerHistoryCache {
  return {
    loaded: false,
    storageWriteFailed: false,
    rawSnapshot: undefined,
    oldestInsertedAt: Number.POSITIVE_INFINITY,
    newestInsertedAt: Number.NEGATIVE_INFINITY,
    entries: [],
  };
}

const defaultCache: ComposerHistoryCache = createComposerHistoryCache();
const historyListeners = new Set<() => void>();

export function subscribeComposerHistory(listener: () => void): () => void {
  historyListeners.add(listener);
  return () => { historyListeners.delete(listener); };
}

function notifyHistoryListeners(): void {
  for (const listener of historyListeners) {
    try { listener(); } catch { /* listener errors must not break history persistence */ }
  }
}

function resolveStorage(storage?: ComposerHistoryStorage | null): ComposerHistoryStorage | undefined {
  if (storage === null) return undefined;
  if (storage !== undefined) return storage;
  try {
    return typeof window !== "undefined" ? window.localStorage : undefined;
  } catch {
    return undefined;
  }
}

function normalizeScope(scope: string | null | undefined): string {
  if (typeof scope !== "string") return "";
  if (scope.length === 0 || scope.length > MAX_SCOPE_LENGTH) return "";
  return scope;
}

function isFreshTimestamp(timestamp: number, nowMs: number): boolean {
  if (!Number.isFinite(timestamp)) return false;
  if (timestamp > nowMs + COMPOSER_HISTORY_FUTURE_SKEW_MS) return false;
  return nowMs - timestamp <= COMPOSER_HISTORY_MAX_AGE_MS;
}

function updateCacheTimestampBounds(cache: ComposerHistoryCache): void {
  let oldest = Number.POSITIVE_INFINITY;
  let newest = Number.NEGATIVE_INFINITY;
  for (const entry of cache.entries) {
    if (entry.insertedAt < oldest) oldest = entry.insertedAt;
    if (entry.insertedAt > newest) newest = entry.insertedAt;
  }
  cache.oldestInsertedAt = oldest;
  cache.newestInsertedAt = newest;
}

function cacheEntriesFreshAt(cache: ComposerHistoryCache, nowMs: number): boolean {
  if (cache.entries.length === 0) return true;
  if (nowMs - cache.oldestInsertedAt > COMPOSER_HISTORY_MAX_AGE_MS) return false;
  if (cache.newestInsertedAt > nowMs + COMPOSER_HISTORY_FUTURE_SKEW_MS) return false;
  return true;
}

function parseEntry(raw: unknown, nowMs: number): ComposerHistoryEntry | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const candidate = raw as Record<string, unknown>;
  const id = candidate.id;
  const scope = candidate.scope;
  const text = candidate.text;
  const insertedAt = candidate.insertedAt;
  if (typeof id !== "string" || id.length === 0 || id.length > MAX_ID_LENGTH) return undefined;
  if (typeof scope !== "string" || scope.length === 0 || scope.length > MAX_SCOPE_LENGTH) return undefined;
  if (typeof text !== "string" || text.trim().length === 0 || text.length > COMPOSER_HISTORY_MAX_ENTRY_CHARS) return undefined;
  if (typeof insertedAt !== "number" || !isFreshTimestamp(insertedAt, nowMs)) return undefined;
  return Object.freeze({ id, scope, text, insertedAt });
}

function trimEntriesToBudget(entries: readonly ComposerHistoryEntry[]): ComposerHistoryEntry[] {
  const bounded = entries.slice(0, COMPOSER_HISTORY_MAX_ENTRIES);
  while (bounded.length > 0) {
    const serialized = JSON.stringify(bounded);
    if (encoder.encode(serialized).byteLength <= COMPOSER_HISTORY_MAX_STORAGE_BYTES) {
      return bounded;
    }
    bounded.pop();
  }
  return [];
}

function parseRawEntries(
  raw: string | null,
  nowMs: number,
): Readonly<{ entries: ComposerHistoryEntry[]; needsRewrite: boolean }> {
  if (raw === null) return Object.freeze({ entries: [], needsRewrite: false });
  if (encoder.encode(raw).byteLength > COMPOSER_HISTORY_MAX_STORAGE_BYTES * 2) {
    return Object.freeze({ entries: [], needsRewrite: true });
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return Object.freeze({ entries: [], needsRewrite: true });
    const seenIds = new Set<string>();
    const seenScopeText = new Set<string>();
    const out: ComposerHistoryEntry[] = [];
    let dropped = false;
    for (const item of parsed) {
      const entry = parseEntry(item, nowMs);
      if (!entry) {
        dropped = true;
        continue;
      }
      const dedupeKey = `${entry.scope}\u0000${entry.text}`;
      if (seenIds.has(entry.id) || seenScopeText.has(dedupeKey)) {
        dropped = true;
        continue;
      }
      seenIds.add(entry.id);
      seenScopeText.add(dedupeKey);
      out.push(entry);
    }
    out.sort((a, b) => b.insertedAt - a.insertedAt);
    const trimmed = trimEntriesToBudget(out);
    const needsRewrite = dropped || trimmed.length !== parsed.length;
    return Object.freeze({ entries: trimmed, needsRewrite });
  } catch {
    return Object.freeze({ entries: [], needsRewrite: true });
  }
}

function writeStoredEntries(
  store: ComposerHistoryStorage,
  entries: readonly ComposerHistoryEntry[],
  removeOnFailure = false,
): Readonly<{ ok: boolean; raw: string | null | undefined }> {
  try {
    if (entries.length === 0) {
      if (typeof store.removeItem === "function") {
        store.removeItem(COMPOSER_HISTORY_STORAGE_KEY);
        return Object.freeze({ ok: true, raw: null });
      }
      store.setItem(COMPOSER_HISTORY_STORAGE_KEY, "[]");
      return Object.freeze({ ok: true, raw: "[]" });
    }
    const serialized = JSON.stringify(entries);
    store.setItem(COMPOSER_HISTORY_STORAGE_KEY, serialized);
    return Object.freeze({ ok: true, raw: serialized });
  } catch {
    if (removeOnFailure && typeof store.removeItem === "function") {
      try { store.removeItem(COMPOSER_HISTORY_STORAGE_KEY); } catch { /* best-effort cleanup */ }
    }
    return Object.freeze({ ok: false, raw: undefined });
  }
}

function loadEntries(
  nowMs: number,
  storage?: ComposerHistoryStorage | null,
  cache: ComposerHistoryCache = defaultCache,
): ComposerHistoryEntry[] {
  const store = resolveStorage(storage);
  if (store && !cache.storageWriteFailed) {
    let raw: string | null;
    try {
      raw = store.getItem(COMPOSER_HISTORY_STORAGE_KEY);
    } catch {
      raw = undefined as unknown as null;
    }
    if (raw !== (undefined as unknown as null)) {
      // O(1) fast path when the stored JSON string has not changed and no entry
      // has crossed the 24h expiry boundary — avoids JSON.parse / TextEncoder
      // overhead on every Composer keystroke.
      if (cache.loaded && cache.rawSnapshot === raw && cacheEntriesFreshAt(cache, nowMs)) {
        return cache.entries;
      }
      const parsed = parseRawEntries(raw, nowMs);
      cache.loaded = true;
      cache.entries = parsed.entries;
      updateCacheTimestampBounds(cache);
      if (parsed.needsRewrite) {
        const write = writeStoredEntries(store, parsed.entries, parsed.entries.length === 0);
        cache.storageWriteFailed = !write.ok;
        cache.rawSnapshot = write.ok ? write.raw : undefined;
      } else {
        cache.rawSnapshot = raw;
      }
      return cache.entries;
    }
  }
  cache.loaded = true;
  if (!cacheEntriesFreshAt(cache, nowMs)) {
    cache.entries = trimEntriesToBudget(
      cache.entries.filter((entry) => isFreshTimestamp(entry.insertedAt, nowMs)),
    );
    updateCacheTimestampBounds(cache);
  }
  return cache.entries;
}

function persistEntries(
  entries: readonly ComposerHistoryEntry[],
  storage?: ComposerHistoryStorage | null,
  cache: ComposerHistoryCache = defaultCache,
  removeOnFailure = false,
): boolean {
  const trimmed = trimEntriesToBudget(entries);
  cache.loaded = true;
  cache.entries = trimmed;
  updateCacheTimestampBounds(cache);
  const store = resolveStorage(storage);
  let persisted = false;
  if (store) {
    const write = writeStoredEntries(store, trimmed, removeOnFailure);
    persisted = write.ok;
    cache.storageWriteFailed = !write.ok;
    cache.rawSnapshot = write.ok ? write.raw : undefined;
  } else {
    cache.rawSnapshot = undefined;
  }
  if (cache === defaultCache) notifyHistoryListeners();
  return persisted;
}

function makeEntryId(nowMs: number): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    // Fall back to monotonic timestamp-prefixed ID in environments without randomUUID.
  }
  entrySerial = (entrySerial + 1) & 0xfffff;
  const random = Math.floor(Math.random() * 0xffffffff).toString(36);
  return `${Math.max(0, Math.floor(nowMs)).toString(36)}-${entrySerial.toString(36)}-${random}`;
}

/**
 * Sweeps expired (>24h) or malformed entries from browser storage on app boot
 * and periodically while a page remains open, even on non-terminal routes.
 */
export function pruneComposerHistory(
  options?: Readonly<{
    nowMs?: number;
    storage?: ComposerHistoryStorage | null;
    cache?: ComposerHistoryCache;
  }>,
): number {
  const nowMs = options?.nowMs ?? Date.now();
  const cache = options?.cache ?? defaultCache;
  const before = cache.entries.length;
  const after = loadEntries(nowMs, options?.storage, cache).length;
  return Math.max(0, before - after);
}

/**
 * Records a confirmed-inserted Composer prompt in browser-local history.
 * Unverified (empty-scope), empty/whitespace-only, and oversized prompts are
 * ignored. Re-inserting identical text within the same session bumps it to top.
 */
export function recordComposerHistory(
  text: string,
  scope: string | null | undefined,
  options?: Readonly<{
    nowMs?: number;
    storage?: ComposerHistoryStorage | null;
    cache?: ComposerHistoryCache;
  }>,
): ComposerHistoryEntry | undefined {
  if (typeof text !== "string" || text.trim().length === 0) return undefined;
  if (text.length > COMPOSER_HISTORY_MAX_ENTRY_CHARS) return undefined;
  const normalizedScope = normalizeScope(scope);
  if (normalizedScope === "") return undefined;
  const nowMs = options?.nowMs ?? Date.now();
  const cache = options?.cache ?? defaultCache;
  const existing = loadEntries(nowMs, options?.storage, cache);
  const entry: ComposerHistoryEntry = Object.freeze({
    id: makeEntryId(nowMs),
    scope: normalizedScope,
    text,
    insertedAt: nowMs,
  });
  if (encoder.encode(JSON.stringify([entry])).byteLength > COMPOSER_HISTORY_MAX_STORAGE_BYTES) {
    return undefined;
  }
  const deduplicated = existing.filter(
    (item) => !(item.scope === normalizedScope && item.text === text),
  );
  const next = [entry, ...deduplicated];
  persistEntries(next, options?.storage, cache, false);
  return entry;
}

export function listComposerHistory(
  options?: Readonly<{
    scope?: string | null;
    filter?: ComposerHistoryFilter;
    nowMs?: number;
    storage?: ComposerHistoryStorage | null;
    cache?: ComposerHistoryCache;
  }>,
): readonly ComposerHistoryEntry[] {
  const nowMs = options?.nowMs ?? Date.now();
  const cache = options?.cache ?? defaultCache;
  const all = loadEntries(nowMs, options?.storage, cache);
  const filter = options?.filter ?? "session";
  if (filter === "all") return Object.freeze(all.slice());
  const normalizedScope = normalizeScope(options?.scope);
  if (normalizedScope === "") return Object.freeze([]);
  return Object.freeze(all.filter((entry) => entry.scope === normalizedScope));
}

export function countComposerHistory(
  scope: string | null | undefined,
  options?: Readonly<{
    nowMs?: number;
    storage?: ComposerHistoryStorage | null;
    cache?: ComposerHistoryCache;
  }>,
): ComposerHistoryCounts {
  const nowMs = options?.nowMs ?? Date.now();
  const cache = options?.cache ?? defaultCache;
  const all = loadEntries(nowMs, options?.storage, cache);
  const normalizedScope = normalizeScope(scope);
  let sessionCount = 0;
  if (normalizedScope !== "") {
    for (const entry of all) {
      if (entry.scope === normalizedScope) sessionCount += 1;
    }
  }
  return Object.freeze({ session: sessionCount, all: all.length });
}

export function removeComposerHistoryEntry(
  id: string,
  options?: Readonly<{
    nowMs?: number;
    storage?: ComposerHistoryStorage | null;
    cache?: ComposerHistoryCache;
  }>,
): boolean {
  if (typeof id !== "string" || id.length === 0) return false;
  const nowMs = options?.nowMs ?? Date.now();
  const cache = options?.cache ?? defaultCache;
  const existing = loadEntries(nowMs, options?.storage, cache);
  const next = existing.filter((entry) => entry.id !== id);
  if (next.length === existing.length) return false;
  persistEntries(next, options?.storage, cache, true);
  return true;
}

export function clearComposerHistory(
  options?: Readonly<{
    scope?: string | null;
    filter?: ComposerHistoryFilter;
    nowMs?: number;
    storage?: ComposerHistoryStorage | null;
    cache?: ComposerHistoryCache;
  }>,
): number {
  const nowMs = options?.nowMs ?? Date.now();
  const cache = options?.cache ?? defaultCache;
  const existing = loadEntries(nowMs, options?.storage, cache);
  const filter = options?.filter ?? "all";
  if (filter === "all") {
    if (existing.length === 0) return 0;
    persistEntries([], options?.storage, cache, true);
    return existing.length;
  }
  const normalizedScope = normalizeScope(options?.scope);
  if (normalizedScope === "") return 0;
  const remaining = existing.filter((entry) => entry.scope !== normalizedScope);
  const removed = existing.length - remaining.length;
  if (removed > 0) persistEntries(remaining, options?.storage, cache, true);
  return removed;
}

export function formatComposerHistoryPreview(
  text: string,
  maxChars = COMPOSER_HISTORY_PREVIEW_MAX_CHARS,
): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  const chars = Array.from(trimmed);
  if (chars.length <= maxChars) return trimmed;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join("").trimEnd()}\u2026`;
}

export function formatComposerHistoryAge(insertedAt: number, nowMs = Date.now()): string {
  const diffMs = Math.max(0, nowMs - insertedAt);
  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 45) return "just now";
  const diffMin = Math.max(1, Math.round(diffSec / 60));
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.max(1, Math.floor(diffMin / 60));
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${Math.max(1, Math.floor(diffHr / 24))}d ago`;
}

export function formatComposerHistoryMeta(
  entry: ComposerHistoryEntry,
  nowMs = Date.now(),
): string {
  const age = formatComposerHistoryAge(entry.insertedAt, nowMs);
  const chars = Array.from(entry.text).length;
  const lines = entry.text.split("\n").length;
  const sizePart = lines > 1
    ? `${lines.toLocaleString()} lines \u00b7 ${chars.toLocaleString()} ch`
    : `${chars.toLocaleString()} ch`;
  return `${age} \u00b7 ${sizePart}`;
}
