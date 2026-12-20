export const COMPOSER_DRAFT_INDEX_KEY = "persea-terminal.composer.draft.index.v1";
export const MAX_COMPOSER_DRAFT_ENTRIES = 32;
export const MAX_COMPOSER_DRAFT_TOTAL_BYTES = 256 * 1024;
export const MAX_COMPOSER_DRAFT_ENTRY_BYTES = 128 * 1024;
// 72 hours: survives multi-day mobile continuity without leaving drafts on
// shared devices for a week.
export const MAX_COMPOSER_DRAFT_AGE_MS = 72 * 60 * 60 * 1000;

export type DraftStorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type ComposerDraftBackends = Readonly<{
  primary?: DraftStorageLike | null;
  fallback?: DraftStorageLike | null;
  now?: () => number;
  maxEntryBytes?: number;
  maxTotalBytes?: number;
  maxEntries?: number;
  maxAgeMs?: number;
}>;

type DraftIndexEntry = Readonly<{
  key: string;
  bytes: number;
  savedAt: number;
}>;

export type WriteDraftResult = Readonly<{
  stored: boolean;
  durable: boolean;
}>;

export type ReadDraftResult = Readonly<{
  raw: string | null;
  durable: boolean;
}>;

const textEncoder = new TextEncoder();

// Use the larger of UTF-8 byte length and UTF-16 code-unit bytes so browser
// storage ceilings (which Safari/WebKit count in UTF-16) are never underestimated.
function storageBytes(value: string): number {
  return Math.max(textEncoder.encode(value).byteLength, value.length * 2);
}

function defaultPrimary(): DraftStorageLike | undefined {
  try {
    return typeof window !== "undefined" ? window.localStorage : undefined;
  } catch {
    return undefined;
  }
}

function defaultFallback(): DraftStorageLike | undefined {
  try {
    return typeof window !== "undefined" ? window.sessionStorage : undefined;
  } catch {
    return undefined;
  }
}

function resolveBackends(options?: ComposerDraftBackends): Readonly<{
  primary: DraftStorageLike | undefined;
  fallback: DraftStorageLike | undefined;
  now: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
  maxEntries: number;
  maxAgeMs: number;
}> {
  const primary = options?.primary === undefined ? defaultPrimary() : (options.primary ?? undefined);
  const fallback = options?.fallback === undefined ? defaultFallback() : (options.fallback ?? undefined);
  return {
    primary,
    fallback,
    now: options?.now ? options.now() : Date.now(),
    maxEntryBytes: options?.maxEntryBytes ?? MAX_COMPOSER_DRAFT_ENTRY_BYTES,
    maxTotalBytes: options?.maxTotalBytes ?? MAX_COMPOSER_DRAFT_TOTAL_BYTES,
    maxEntries: options?.maxEntries ?? MAX_COMPOSER_DRAFT_ENTRIES,
    maxAgeMs: options?.maxAgeMs ?? MAX_COMPOSER_DRAFT_AGE_MS,
  };
}

function readIndex(store: DraftStorageLike): DraftIndexEntry[] {
  try {
    const raw = store.getItem(COMPOSER_DRAFT_INDEX_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: DraftIndexEntry[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      if (
        typeof rec.key !== "string"
        || rec.key.length === 0
        || typeof rec.bytes !== "number"
        || !Number.isFinite(rec.bytes)
        || rec.bytes < 0
        || typeof rec.savedAt !== "number"
        || !Number.isFinite(rec.savedAt)
      ) {
        continue;
      }
      if (seen.has(rec.key)) continue;
      seen.add(rec.key);
      out.push({ key: rec.key, bytes: rec.bytes, savedAt: rec.savedAt });
    }
    return out;
  } catch {
    return [];
  }
}

function writeIndex(store: DraftStorageLike, entries: readonly DraftIndexEntry[]): boolean {
  try {
    if (entries.length === 0) store.removeItem(COMPOSER_DRAFT_INDEX_KEY);
    else store.setItem(COMPOSER_DRAFT_INDEX_KEY, JSON.stringify(entries));
    return true;
  } catch {
    return false;
  }
}

function pruneIndex(
  store: DraftStorageLike,
  entries: DraftIndexEntry[],
  now: number,
  maxAgeMs: number,
  maxEntries: number,
  maxTotalBytes: number,
  incomingBytes: number,
): DraftIndexEntry[] {
  const kept: DraftIndexEntry[] = [];
  for (const entry of entries) {
    if (now - entry.savedAt > maxAgeMs || entry.savedAt > now + 60_000) {
      try { store.removeItem(entry.key); } catch { /* ignore */ }
      continue;
    }
    kept.push(entry);
  }
  kept.sort((a, b) => a.savedAt - b.savedAt);
  let total = kept.reduce((sum, item) => sum + item.bytes, 0);
  while (kept.length > 0 && (kept.length >= maxEntries || total + incomingBytes > maxTotalBytes)) {
    const oldest = kept.shift()!;
    total -= oldest.bytes;
    try { store.removeItem(oldest.key); } catch { /* ignore */ }
  }
  return kept;
}

function extractSavedAt(raw: string | null): number | undefined {
  if (raw === null) return undefined;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed && typeof parsed === "object" && typeof parsed.savedAt === "number" && Number.isFinite(parsed.savedAt)) {
      return parsed.savedAt;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/**
 * Persists a serialized composer draft durably in localStorage (surviving
 * mobile browser exits and OS tab evictions) with LRU/byte-budget pruning,
 * falling back to sessionStorage only when localStorage is unavailable.
 *
 * When localStorage fails under quota pressure after an earlier durable write,
 * the stale localStorage copy is explicitly removed (and the index updated) so
 * reload can never resurrect an older draft over the newer fallback copy.
 */
export function writeStoredComposerDraft(
  storageKey: string,
  value: string,
  savedAt: number,
  options?: ComposerDraftBackends,
): WriteDraftResult {
  const { primary, fallback, now, maxEntryBytes, maxTotalBytes, maxEntries, maxAgeMs } = resolveBackends(options);
  const bytes = storageBytes(value);
  if (bytes > maxEntryBytes) {
    return { stored: false, durable: false };
  }

  if (primary) {
    let pruned: DraftIndexEntry[] = [];
    try {
      const existing = readIndex(primary).filter((entry) => entry.key !== storageKey);
      pruned = pruneIndex(primary, existing, now, maxAgeMs, maxEntries, maxTotalBytes, bytes);
      try {
        primary.setItem(storageKey, value);
      } catch {
        // QuotaExceededError recovery: evict oldest half of tracked drafts and retry once.
        const evictCount = Math.max(1, Math.ceil(pruned.length / 2));
        for (let i = 0; i < evictCount && pruned.length > 0; i += 1) {
          const victim = pruned.shift()!;
          try { primary.removeItem(victim.key); } catch { /* ignore */ }
        }
        primary.setItem(storageKey, value);
      }
      pruned.push({ key: storageKey, bytes, savedAt });
      writeIndex(primary, pruned);
      if (fallback && fallback !== primary) {
        try { fallback.removeItem(storageKey); } catch { /* ignore */ }
      }
      return { stored: true, durable: true };
    } catch {
      // Clear any stale older durable copy for this key and reconcile the index
      // before falling back to sessionStorage so reads cannot resurrect stale text.
      try { primary.removeItem(storageKey); } catch { /* ignore */ }
      writeIndex(primary, pruned);
    }
  }

  if (fallback && fallback !== primary) {
    try {
      fallback.setItem(storageKey, value);
      return { stored: true, durable: false };
    } catch {
      return { stored: false, durable: false };
    }
  }

  return { stored: false, durable: false };
}

/**
 * Reads the newest persisted composer draft across localStorage and legacy/
 * fallback sessionStorage, preferring the newer `savedAt` timestamp so a stale
 * durable copy can never mask a newer fallback write.
 */
export function readStoredComposerDraft(
  storageKey: string,
  options?: ComposerDraftBackends,
): ReadDraftResult {
  const { primary, fallback, now, maxEntryBytes, maxTotalBytes, maxEntries, maxAgeMs } = resolveBackends(options);

  let primaryRaw: string | null = null;
  if (primary) {
    try { primaryRaw = primary.getItem(storageKey); } catch { primaryRaw = null; }
  }
  let fallbackRaw: string | null = null;
  if (fallback && fallback !== primary) {
    try { fallbackRaw = fallback.getItem(storageKey); } catch { fallbackRaw = null; }
  }

  if (primaryRaw !== null && fallbackRaw !== null) {
    const primaryAt = extractSavedAt(primaryRaw) ?? -Infinity;
    const fallbackAt = extractSavedAt(fallbackRaw) ?? -Infinity;
    if (primaryAt >= fallbackAt) {
      try { fallback?.removeItem(storageKey); } catch { /* ignore */ }
      return { raw: primaryRaw, durable: true };
    }
    // Fallback holds the newer draft (e.g. written under temporary quota failure).
    // Attempt best-effort promotion; keep fallback authoritative if promotion fails.
    const bytes = storageBytes(fallbackRaw);
    if (primary && bytes <= maxEntryBytes) {
      try {
        const existing = readIndex(primary).filter((entry) => entry.key !== storageKey);
        const pruned = pruneIndex(primary, existing, now, maxAgeMs, maxEntries, maxTotalBytes, bytes);
        primary.setItem(storageKey, fallbackRaw);
        pruned.push({ key: storageKey, bytes, savedAt: fallbackAt > 0 ? fallbackAt : now });
        writeIndex(primary, pruned);
        try { fallback?.removeItem(storageKey); } catch { /* ignore */ }
        return { raw: fallbackRaw, durable: true };
      } catch {
        return { raw: fallbackRaw, durable: false };
      }
    }
    return { raw: fallbackRaw, durable: false };
  }

  if (primaryRaw !== null) {
    return { raw: primaryRaw, durable: true };
  }

  if (fallbackRaw !== null) {
    let migrated = false;
    const bytes = storageBytes(fallbackRaw);
    if (primary && bytes <= maxEntryBytes) {
      try {
        const existing = readIndex(primary).filter((entry) => entry.key !== storageKey);
        const pruned = pruneIndex(primary, existing, now, maxAgeMs, maxEntries, maxTotalBytes, bytes);
        primary.setItem(storageKey, fallbackRaw);
        const savedAt = extractSavedAt(fallbackRaw) ?? now;
        pruned.push({ key: storageKey, bytes, savedAt });
        writeIndex(primary, pruned);
        try { fallback?.removeItem(storageKey); } catch { /* ignore */ }
        migrated = true;
      } catch {
        // Keep entry in fallback if primary refuses writes.
      }
    }
    return { raw: fallbackRaw, durable: migrated };
  }

  return { raw: null, durable: primary !== undefined };
}

/**
 * Deletes a persisted composer draft from both durable and legacy stores.
 */
export function deleteStoredComposerDraft(
  storageKey: string,
  options?: ComposerDraftBackends,
): boolean {
  const { primary, fallback } = resolveBackends(options);
  let ok = true;
  if (primary) {
    try {
      primary.removeItem(storageKey);
      const next = readIndex(primary).filter((entry) => entry.key !== storageKey);
      writeIndex(primary, next);
    } catch {
      ok = false;
    }
  }
  if (fallback && fallback !== primary) {
    try {
      fallback.removeItem(storageKey);
    } catch {
      ok = false;
    }
  }
  return ok;
}
