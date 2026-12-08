import {
  COMPOSER_HISTORY_MAX_AGE_MS,
  COMPOSER_HISTORY_MAX_ENTRIES,
  COMPOSER_HISTORY_MAX_ENTRY_CHARS,
  COMPOSER_HISTORY_MAX_STORAGE_BYTES,
  COMPOSER_HISTORY_PREVIEW_MAX_CHARS,
  COMPOSER_HISTORY_STORAGE_KEY,
  clearComposerHistory,
  countComposerHistory,
  createComposerHistoryCache,
  formatComposerHistoryAge,
  formatComposerHistoryMeta,
  formatComposerHistoryPreview,
  listComposerHistory,
  pruneComposerHistory,
  recordComposerHistory,
  removeComposerHistoryEntry,
  subscribeComposerHistory,
  type ComposerHistoryStorage,
} from "../src/composer_history";

declare const process: { stdout: { write(value: string): void } };

const assert = (condition: boolean, message: string): void => {
  if (!condition) throw new Error(message);
};

class MemoryStorage implements ComposerHistoryStorage {
  readonly data = new Map<string, string>();
  readonly writes: Array<{ key: string; value: string | null }> = [];
  failWrites = false;

  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    if (this.failWrites) throw new Error("QuotaExceededError");
    this.data.set(key, value);
    this.writes.push({ key, value });
  }

  removeItem(key: string): void {
    if (this.failWrites) throw new Error("QuotaExceededError");
    this.data.delete(key);
    this.writes.push({ key, value: null });
  }
}

const BASE_TIME = 1_750_000_000_000;

// 1. Recording, ordering (newest first), scope filtering, and counts.
{
  const storage = new MemoryStorage();
  const cache = createComposerHistoryCache();
  assert(recordComposerHistory("", "s1", { nowMs: BASE_TIME, storage, cache }) === undefined, "empty text must be ignored");
  assert(recordComposerHistory("   \n\t  ", "s1", { nowMs: BASE_TIME, storage, cache }) === undefined, "whitespace-only text must be ignored");
  assert(recordComposerHistory("valid text", "", { nowMs: BASE_TIME, storage, cache }) === undefined, "unverified empty scope must be ignored");
  assert(recordComposerHistory("valid text", undefined, { nowMs: BASE_TIME, storage, cache }) === undefined, "missing scope must be ignored");

  const first = recordComposerHistory("git status", "s1", { nowMs: BASE_TIME + 1_000, storage, cache });
  const second = recordComposerHistory("npm test", "s2", { nowMs: BASE_TIME + 2_000, storage, cache });
  const third = recordComposerHistory("git diff --stat", "s1", { nowMs: BASE_TIME + 3_000, storage, cache });
  assert(first !== undefined && second !== undefined && third !== undefined, "valid entries must be recorded");

  const s1 = listComposerHistory({ scope: "s1", filter: "session", nowMs: BASE_TIME + 4_000, storage, cache });
  assert(s1.length === 2 && s1[0]?.text === "git diff --stat" && s1[1]?.text === "git status", "session filter must return newest-first entries for s1");

  const all = listComposerHistory({ scope: "s1", filter: "all", nowMs: BASE_TIME + 4_000, storage, cache });
  assert(all.length === 3 && all[0]?.text === "git diff --stat" && all[1]?.text === "npm test" && all[2]?.text === "git status", "all filter must return newest-first entries across sessions");

  const counts = countComposerHistory("s1", { nowMs: BASE_TIME + 4_000, storage, cache });
  assert(counts.session === 2 && counts.all === 3, "counts must report session and all totals");
}

// 2. Deduplication within same scope bumps entry to newest without erasing other scopes.
{
  const storage = new MemoryStorage();
  const cache = createComposerHistoryCache();
  recordComposerHistory("run tests", "s1", { nowMs: BASE_TIME + 1_000, storage, cache });
  recordComposerHistory("run tests", "s2", { nowMs: BASE_TIME + 2_000, storage, cache });
  recordComposerHistory("build app", "s1", { nowMs: BASE_TIME + 3_000, storage, cache });
  recordComposerHistory("run tests", "s1", { nowMs: BASE_TIME + 4_000, storage, cache });

  const s1 = listComposerHistory({ scope: "s1", filter: "session", nowMs: BASE_TIME + 5_000, storage, cache });
  assert(s1.length === 2 && s1[0]?.text === "run tests" && s1[1]?.text === "build app", "duplicate text in same scope must bump to top");

  const s2 = listComposerHistory({ scope: "s2", filter: "session", nowMs: BASE_TIME + 5_000, storage, cache });
  assert(s2.length === 1 && s2[0]?.text === "run tests", "duplicate bump in s1 must leave s2 entry intact");
}

// 3. 24h auto-expiry prunes expired items on read and rewrites storage cleanly.
{
  const storage = new MemoryStorage();
  const cache = createComposerHistoryCache();
  recordComposerHistory("stale prompt", "s1", { nowMs: BASE_TIME, storage, cache });
  recordComposerHistory("fresh prompt", "s1", { nowMs: BASE_TIME + COMPOSER_HISTORY_MAX_AGE_MS - 1_000, storage, cache });

  const nowAfterExpiry = BASE_TIME + COMPOSER_HISTORY_MAX_AGE_MS + 1;
  const fresh = listComposerHistory({ scope: "s1", filter: "all", nowMs: nowAfterExpiry, storage, cache });
  assert(fresh.length === 1 && fresh[0]?.text === "fresh prompt", "entries older than 24h must expire");

  const persisted = JSON.parse(storage.getItem(COMPOSER_HISTORY_STORAGE_KEY) ?? "[]") as Array<{ text: string }>;
  assert(persisted.length === 1 && persisted[0]?.text === "fresh prompt", "expired entries must be swept from localStorage");
}

// 4. Cap at MAX_ENTRIES and enforce per-entry char & total byte budgets.
{
  const storage = new MemoryStorage();
  const cache = createComposerHistoryCache();
  for (let i = 0; i < COMPOSER_HISTORY_MAX_ENTRIES + 5; i += 1) {
    recordComposerHistory(`prompt-${i}`, "s1", { nowMs: BASE_TIME + i * 1_000, storage, cache });
  }
  const all = listComposerHistory({ scope: "s1", filter: "all", nowMs: BASE_TIME + 50_000, storage, cache });
  assert(all.length === COMPOSER_HISTORY_MAX_ENTRIES, `must cap at ${COMPOSER_HISTORY_MAX_ENTRIES} entries`);
  assert(all[0]?.text === `prompt-${COMPOSER_HISTORY_MAX_ENTRIES + 4}`, "newest entry must be retained");
  assert(all[all.length - 1]?.text === "prompt-5", "oldest entries beyond cap must be evicted");

  const tooLong = "x".repeat(COMPOSER_HISTORY_MAX_ENTRY_CHARS + 1);
  assert(recordComposerHistory(tooLong, "s1", { nowMs: BASE_TIME + 60_000, storage, cache }) === undefined, "entry above char ceiling must be rejected");

  // Fill with large 60 KiB entries to verify total 256 KiB byte budget evicts oldest entries.
  const bigStorage = new MemoryStorage();
  const bigCache = createComposerHistoryCache();
  for (let i = 0; i < 8; i += 1) {
    recordComposerHistory(`${i}-${"a".repeat(60_000)}`, "s1", { nowMs: BASE_TIME + i * 1_000, storage: bigStorage, cache: bigCache });
  }
  const raw = bigStorage.getItem(COMPOSER_HISTORY_STORAGE_KEY) ?? "";
  assert(new TextEncoder().encode(raw).byteLength <= COMPOSER_HISTORY_MAX_STORAGE_BYTES, "persisted JSON must stay within total byte budget");
  const bigEntries = listComposerHistory({ scope: "s1", filter: "all", nowMs: BASE_TIME + 10_000, storage: bigStorage, cache: bigCache });
  assert(bigEntries.length >= 3 && bigEntries[0]?.text.startsWith("7-"), "newest large entries must survive byte-budget eviction");
}

// 5. Single-entry removal and scoped vs full clear.
{
  const storage = new MemoryStorage();
  const cache = createComposerHistoryCache();
  const a = recordComposerHistory("alpha", "s1", { nowMs: BASE_TIME + 1_000, storage, cache })!;
  recordComposerHistory("beta", "s1", { nowMs: BASE_TIME + 2_000, storage, cache });
  recordComposerHistory("gamma", "s2", { nowMs: BASE_TIME + 3_000, storage, cache });

  assert(removeComposerHistoryEntry(a.id, { nowMs: BASE_TIME + 4_000, storage, cache }) === true, "removing existing id must succeed");
  assert(removeComposerHistoryEntry(a.id, { nowMs: BASE_TIME + 4_000, storage, cache }) === false, "removing already-deleted id must return false");
  assert(countComposerHistory("s1", { nowMs: BASE_TIME + 4_000, storage, cache }).session === 1, "s1 should have 1 entry after single removal");

  const removedS1 = clearComposerHistory({ scope: "s1", filter: "session", nowMs: BASE_TIME + 5_000, storage, cache });
  assert(removedS1 === 1, "scoped clear must remove only current session entries");
  const afterScopedClear = listComposerHistory({ scope: "s1", filter: "all", nowMs: BASE_TIME + 5_000, storage, cache });
  assert(afterScopedClear.length === 1 && afterScopedClear[0]?.text === "gamma", "other session entries must survive scoped clear");

  const removedAll = clearComposerHistory({ filter: "all", nowMs: BASE_TIME + 6_000, storage, cache });
  assert(removedAll === 1, "full clear must remove remaining entries");
  assert(storage.getItem(COMPOSER_HISTORY_STORAGE_KEY) === null, "empty history must clean up storage key");
}

// 6. Read-only / quota-full localStorage must NEVER resurrect deleted or cleared entries in-tab.
{
  const storage = new MemoryStorage();
  const cache = createComposerHistoryCache();
  const first = recordComposerHistory("keep-in-stale-disk", "s1", { nowMs: BASE_TIME + 1_000, storage, cache })!;
  recordComposerHistory("second-entry", "s1", { nowMs: BASE_TIME + 2_000, storage, cache });

  storage.failWrites = true;
  assert(removeComposerHistoryEntry(first.id, { nowMs: BASE_TIME + 3_000, storage, cache }) === true, "delete under write failure must update in-tab cache");
  const afterDelete = listComposerHistory({ scope: "s1", filter: "all", nowMs: BASE_TIME + 4_000, storage, cache });
  assert(afterDelete.length === 1 && afterDelete[0]?.text === "second-entry", "deleted entry must not resurrect from stale read-only storage");

  recordComposerHistory("in-memory-new", "s1", { nowMs: BASE_TIME + 5_000, storage, cache });
  const afterRecord = listComposerHistory({ scope: "s1", filter: "all", nowMs: BASE_TIME + 6_000, storage, cache });
  assert(afterRecord.length === 2 && afterRecord[0]?.text === "in-memory-new", "new entry under write failure must remain visible in-tab");

  clearComposerHistory({ filter: "all", nowMs: BASE_TIME + 7_000, storage, cache });
  const afterClear = listComposerHistory({ scope: "s1", filter: "all", nowMs: BASE_TIME + 8_000, storage, cache });
  assert(afterClear.length === 0, "cleared entries must not resurrect from stale read-only storage");

  // When storage becomes writable again, a subsequent mutation recovers persistence.
  storage.failWrites = false;
  recordComposerHistory("recovered", "s1", { nowMs: BASE_TIME + 9_000, storage, cache });
  const persisted = JSON.parse(storage.getItem(COMPOSER_HISTORY_STORAGE_KEY) ?? "[]") as Array<{ text: string }>;
  assert(persisted.length === 1 && persisted[0]?.text === "recovered", "recovered storage must persist cleanly");
}

// 7. Cross-tab sync when storage is healthy.
{
  const storage = new MemoryStorage();
  const tabA = createComposerHistoryCache();
  const tabB = createComposerHistoryCache();
  recordComposerHistory("from-tab-a", "s1", { nowMs: BASE_TIME + 1_000, storage, cache: tabA });
  const seenInB = listComposerHistory({ scope: "s1", filter: "all", nowMs: BASE_TIME + 2_000, storage, cache: tabB });
  assert(seenInB.length === 1 && seenInB[0]?.text === "from-tab-a", "healthy storage must reflect writes from another tab");

  recordComposerHistory("from-tab-b", "s2", { nowMs: BASE_TIME + 3_000, storage, cache: tabB });
  const seenInA = listComposerHistory({ scope: "s1", filter: "all", nowMs: BASE_TIME + 4_000, storage, cache: tabA });
  assert(seenInA.length === 2 && seenInA[0]?.text === "from-tab-b" && seenInA[1]?.text === "from-tab-a", "writes from tab B must merge cleanly without clobbering tab A");
}

// 8. Corrupted / malformed / future-skewed storage is safely ignored and healed.
{
  const storage = new MemoryStorage();
  const cache = createComposerHistoryCache();
  storage.data.set(COMPOSER_HISTORY_STORAGE_KEY, "{not valid json");
  assert(listComposerHistory({ scope: "s1", filter: "all", nowMs: BASE_TIME, storage, cache }).length === 0, "corrupted JSON must yield empty list");

  storage.data.set(COMPOSER_HISTORY_STORAGE_KEY, JSON.stringify([
    { id: "future", scope: "s1", text: "from tomorrow", insertedAt: BASE_TIME + 300_000 },
    { id: "bad-text", scope: "s1", text: "   ", insertedAt: BASE_TIME - 1_000 },
    { id: "ok", scope: "s1", text: "valid prompt", insertedAt: BASE_TIME - 1_000 },
  ]));
  const cleaned = listComposerHistory({ scope: "s1", filter: "all", nowMs: BASE_TIME, storage, cache });
  assert(cleaned.length === 1 && cleaned[0]?.id === "ok", "future-skewed and malformed records must be pruned");
}

// 9. Relative age and metadata formatting (including astral emoji code points and multiline counts).
{
  assert(formatComposerHistoryAge(BASE_TIME - 10_000, BASE_TIME) === "just now", "<45s should format as just now");
  assert(formatComposerHistoryAge(BASE_TIME - 4 * 60_000, BASE_TIME) === "4m ago", "minutes should format concisely");
  assert(formatComposerHistoryAge(BASE_TIME - 3 * 3_600_000, BASE_TIME) === "3h ago", "hours should format concisely");

  const single = { id: "1", scope: "s1", text: "hi 🚀", insertedAt: BASE_TIME - 10_000 };
  assert(formatComposerHistoryMeta(single, BASE_TIME) === "just now \u00b7 4 ch", "astral emoji must count as one code point");

  const multi = { id: "2", scope: "s1", text: "line 1\nline 2\nline 3", insertedAt: BASE_TIME - 120_000 };
  assert(formatComposerHistoryMeta(multi, BASE_TIME) === "2m ago \u00b7 3 lines \u00b7 20 ch", "multiline entry must show line count and char count");
}

// 10. Default-cache subscribers fire on mutations and unsubscribe cleanly.
{
  const storage = new MemoryStorage();
  let notifications = 0;
  const unsubscribe = subscribeComposerHistory(() => { notifications += 1; });
  recordComposerHistory("sub-test", "s1", { nowMs: BASE_TIME + 1_000, storage });
  assert(notifications === 1, "subscriber must fire on record");
  clearComposerHistory({ filter: "all", nowMs: BASE_TIME + 2_000, storage });
  assert(notifications === 2, "subscriber must fire on clear");
  unsubscribe();
  recordComposerHistory("after-unsub", "s1", { nowMs: BASE_TIME + 3_000, storage });
  assert(notifications === 2, "unsubscribed listener must not fire");
  clearComposerHistory({ filter: "all", nowMs: BASE_TIME + 4_000, storage });
}

// 11. pruneComposerHistory sweeps expired entries on boot, and preview helper bounds DOM text.
{
  const storage = new MemoryStorage();
  const cache = createComposerHistoryCache();
  storage.data.set(COMPOSER_HISTORY_STORAGE_KEY, JSON.stringify([
    { id: "old", scope: "s1", text: "expired", insertedAt: BASE_TIME },
  ]));
  pruneComposerHistory({ nowMs: BASE_TIME + COMPOSER_HISTORY_MAX_AGE_MS + 1_000, storage, cache });
  assert(storage.getItem(COMPOSER_HISTORY_STORAGE_KEY) === null, "pruneComposerHistory must remove expired key from storage");

  const longText = "a".repeat(COMPOSER_HISTORY_PREVIEW_MAX_CHARS + 50);
  const preview = formatComposerHistoryPreview(longText);
  assert(preview.length === COMPOSER_HISTORY_PREVIEW_MAX_CHARS && preview.endsWith("\u2026"), "preview must truncate long entries with ellipsis");
}

// 12. Failed write on delete attempts best-effort removeItem cleanup so deleted item cannot persist on quota failure.
{
  const storage = new MemoryStorage();
  const cache = createComposerHistoryCache();
  const a = recordComposerHistory("one", "s1", { nowMs: BASE_TIME + 1_000, storage, cache })!;
  recordComposerHistory("two", "s1", { nowMs: BASE_TIME + 2_000, storage, cache });
  let removeCalls = 0;
  const quotaStorage: ComposerHistoryStorage = {
    getItem: (key) => storage.getItem(key),
    setItem: () => { throw new Error("QuotaExceededError"); },
    removeItem: (key) => { removeCalls += 1; storage.removeItem(key); },
  };
  removeComposerHistoryEntry(a.id, { nowMs: BASE_TIME + 3_000, storage: quotaStorage, cache });
  assert(removeCalls === 1 && storage.getItem(COMPOSER_HISTORY_STORAGE_KEY) === null, "failed delete write should sweep key via removeItem");
}

process.stdout.write("composer history unit tests: PASS\n");
