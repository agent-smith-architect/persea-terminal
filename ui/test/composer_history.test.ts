import {
  COMPOSER_HISTORY_MAX_AGE_MS,
  COMPOSER_HISTORY_MAX_DELETED,
  COMPOSER_HISTORY_MAX_ENTRIES,
  COMPOSER_HISTORY_MAX_STORAGE_BYTES,
  COMPOSER_HISTORY_PREFIX,
  COMPOSER_HISTORY_PREVIEW_MAX_CHARS,
  COMPOSER_HISTORY_V1_KEY,
  clearComposerHistory,
  countComposerHistory,
  createComposerHistoryCache,
  finishComposerInsert,
  formatComposerHistoryAge,
  formatComposerHistoryMeta,
  formatComposerHistoryPreview,
  hasUnstoredComposerPrompt,
  listComposerHistory,
  pruneComposerHistory,
  recordComposerHistory,
  recordUnsentComposerPrompt,
  recoverComposerInserts,
  removeComposerHistoryEntry,
  subscribeComposerHistory,
  type ComposerHistoryState,
} from "../src/composer_history";
import {
  MAX_COMPOSER_DRAFT_ENTRY_BYTES,
  composerDraftFitsStorage,
  holdComposerInsert,
  listComposerInserts,
  type ComposerStorage,
} from "../src/composer_draft_store";

declare const process: { stdout: { write(value: string): void } };

const assert = (condition: boolean, message: string): void => {
  if (!condition) throw new Error(message);
};

class MemoryStorage implements ComposerStorage {
  readonly data = new Map<string, string>();
  readonly writes: Array<{ key: string; value: string | null }> = [];
  failWrites = false;

  get length(): number { return this.data.size; }
  key(index: number): string | null { return [...this.data.keys()][index] ?? null; }

  /** The prompts as stored, without the marks of deleted ones. */
  prompts(): Array<{ text: string; state?: string }> {
    return [...this.data].filter(([key]) => key.startsWith(COMPOSER_HISTORY_PREFIX))
      .map(([, value]) => JSON.parse(value) as { text: string }).filter(({ text }) => text !== undefined);
  }

  put(entry: { id: string; [field: string]: unknown }): void { this.data.set(COMPOSER_HISTORY_PREFIX + entry.id, JSON.stringify(entry)); }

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

// 3. 72h auto-expiry prunes expired items on read and rewrites storage cleanly.
{
  const storage = new MemoryStorage();
  const cache = createComposerHistoryCache();
  recordComposerHistory("stale prompt", "s1", { nowMs: BASE_TIME, storage, cache });
  recordComposerHistory("fresh prompt", "s1", { nowMs: BASE_TIME + COMPOSER_HISTORY_MAX_AGE_MS - 1_000, storage, cache });

  const nowAfterExpiry = BASE_TIME + COMPOSER_HISTORY_MAX_AGE_MS + 1;
  const fresh = listComposerHistory({ scope: "s1", filter: "all", nowMs: nowAfterExpiry, storage, cache });
  assert(fresh.length === 1 && fresh[0]?.text === "fresh prompt", "entries older than 72h must expire");

  const persisted = storage.prompts();
  assert(persisted.length === 1 && persisted[0]?.text === "fresh prompt", "expired entries must be swept from localStorage");
}

// 4. Cap at MAX_ENTRIES and enforce per-entry char & total byte budgets.
{
  const storage = new MemoryStorage();
  const cache = createComposerHistoryCache();
  for (let i = 0; i < COMPOSER_HISTORY_MAX_ENTRIES + 5; i += 1) {
    recordComposerHistory(`prompt-${i}`, "s1", { nowMs: BASE_TIME + i * 1_000, storage, cache });
  }
  const all = listComposerHistory({ scope: "s1", filter: "all", nowMs: BASE_TIME + 300_000, storage, cache });
  assert(all.length === COMPOSER_HISTORY_MAX_ENTRIES, `must cap at ${COMPOSER_HISTORY_MAX_ENTRIES} entries`);
  assert(all[0]?.text === `prompt-${COMPOSER_HISTORY_MAX_ENTRIES + 4}`, "newest entry must be retained");
  assert(all[all.length - 1]?.text === "prompt-5", "oldest entries beyond cap must be evicted");

  // The most that a server copy takes: 512 KiB as JSON. That is every Insert of 256 KiB.
  for (const [text, listed] of [
    ["x".repeat(262_144), true], ["\"".repeat(262_144), true], ["\"".repeat(262_145), false],
    ["\n".repeat(262_143) + "x", true], ["\u6f22".repeat(87_381), true], ["x".repeat(524_288), true], ["x".repeat(524_289), false],
  ] as const) {
    const own = createComposerHistoryCache();
    const entry = recordComposerHistory(text, "s1", { nowMs: BASE_TIME + 300_000, storage: new MemoryStorage(), cache: own });
    assert((entry !== undefined) === listed, `a sent prompt of ${text.length} characters`);
  }

  // Fill with large entries of 60,000 characters (120,000 bytes in UTF-16) to verify that the total byte budget evicts the oldest.
  const bigStorage = new MemoryStorage();
  const bigCache = createComposerHistoryCache();
  for (let i = 0; i < 12; i += 1) {
    recordComposerHistory(`${i}-${"a".repeat(60_000)}`, "s1", { nowMs: BASE_TIME + i * 1_000, storage: bigStorage, cache: bigCache });
  }
  const raw = [...bigStorage.data.values()].join("");
  assert(raw.length * 2 <= COMPOSER_HISTORY_MAX_STORAGE_BYTES, "persisted JSON must stay within total byte budget");
  const bigEntries = listComposerHistory({ scope: "s1", filter: "all", nowMs: BASE_TIME + 12_000, storage: bigStorage, cache: bigCache });
  assert(bigEntries.length === 9 && bigEntries[0]?.text.startsWith("11-") && bigEntries[8]?.text.startsWith("3-"), "newest large entries must survive byte-budget eviction");

  // What a server copy has can be listed from there: it goes before older ones that only this browser has.
  const mixed = new MemoryStorage();
  const half = COMPOSER_HISTORY_MAX_ENTRIES / 2;
  for (let i = 0; i < COMPOSER_HISTORY_MAX_ENTRIES + half; i += 1) {
    mixed.put({ id: `m${i}`, scope: "s1", text: `m${i}`, insertedAt: BASE_TIME + i, state: "sent", ...(i < half ? {} : { storeGen: "g1", seenRev: 1, synced: true }) });
  }
  const left = listComposerHistory({ scope: "s1", nowMs: BASE_TIME + 1_000, storage: mixed, cache: createComposerHistoryCache() }).map(({ text }) => text);
  assert(left.length === COMPOSER_HISTORY_MAX_ENTRIES && left.includes("m0") && left.includes(`m${half + half}`) && !left.includes(`m${half + half - 1}`), `the only copies stay: ${left.slice(-3).join()}`);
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
  assert(storage.prompts().length === 0 && ![...storage.data.values()].join().includes("alpha"), "no deleted text may stay in storage");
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
  const persisted = storage.prompts();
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
  storage.data.set(`${COMPOSER_HISTORY_PREFIX}broken`, "{not valid json");
  storage.data.set(COMPOSER_HISTORY_V1_KEY, "{nor is this");
  assert(listComposerHistory({ scope: "s1", filter: "all", nowMs: BASE_TIME, storage, cache }).length === 0, "corrupted JSON must yield empty list");

  storage.put({ id: "future", scope: "s1", text: "from tomorrow", insertedAt: BASE_TIME + 300_000 });
  storage.put({ id: "bad-text", scope: "s1", text: "   ", insertedAt: BASE_TIME - 1_000 });
  storage.put({ id: "ok", scope: "s1", text: "valid prompt", insertedAt: BASE_TIME - 1_000 });
  const cleaned = listComposerHistory({ scope: "s1", filter: "all", nowMs: BASE_TIME, storage, cache });
  assert(cleaned.length === 1 && cleaned[0]?.id === "ok", "future-skewed and malformed records must be pruned");
  assert([...storage.data.keys()].filter((key) => key.startsWith(COMPOSER_HISTORY_PREFIX)).join() === `${COMPOSER_HISTORY_PREFIX}ok`, "and leave storage");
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
  const old = { id: "old", scope: "s1", text: "expired", insertedAt: BASE_TIME };
  storage.put({ ...old, state: "sent" });
  storage.data.set(COMPOSER_HISTORY_V1_KEY, JSON.stringify([old]));
  storage.data.set("persea-terminal.composer.draft.v1.gone", JSON.stringify({ text: "x", mode: "code", size: "compact", savedAt: BASE_TIME }));
  pruneComposerHistory({ nowMs: BASE_TIME + COMPOSER_HISTORY_MAX_AGE_MS + 1_000, storage, cache });
  assert(storage.data.size === 0, `pruneComposerHistory must remove expired text of every version: ${[...storage.data.keys()].join()}`);

  const longText = "a".repeat(COMPOSER_HISTORY_PREVIEW_MAX_CHARS + 50);
  const preview = formatComposerHistoryPreview(longText);
  assert(preview.length === COMPOSER_HISTORY_PREVIEW_MAX_CHARS && preview.endsWith("\u2026"), "preview must truncate long entries with ellipsis");
  // Characters of two UTF-16 units, at, one over and far over the limit.
  const rockets = (count: number): string => "\ud83d\ude80".repeat(count);
  assert(formatComposerHistoryPreview(rockets(8), 8) === rockets(8), "a text of the limit is whole");
  for (const count of [9, 10, 5_000]) assert(formatComposerHistoryPreview(rockets(count), 8) === `${rockets(7)}\u2026`, `${count} characters are cut between two of them`);
  assert(formatComposerHistoryMeta({ text: `${rockets(3)}\n\ud83d\ud83dx\n`, insertedAt: BASE_TIME }, BASE_TIME) === "just now \u00b7 3 lines \u00b7 8 ch", "half a pair counts as one");
}

// 12. A delete that finds no room still takes the text out of storage.
{
  const storage = new MemoryStorage();
  const cache = createComposerHistoryCache();
  const a = recordComposerHistory("one", "s1", { nowMs: BASE_TIME + 1_000, storage, cache })!;
  recordComposerHistory("two", "s1", { nowMs: BASE_TIME + 2_000, storage, cache });
  const setItem = storage.setItem.bind(storage);
  storage.setItem = () => { throw new Error("QuotaExceededError"); };
  removeComposerHistoryEntry(a.id, { nowMs: BASE_TIME + 3_000, storage, cache });
  assert(storage.prompts().map(({ text }) => text).join() === "two", "only the deleted prompt is removed");
  storage.setItem = setItem;
  assert(recordComposerHistory("one", "s1", { id: a.id, nowMs: BASE_TIME + 4_000, storage, cache }) === undefined, "and it stays deleted here");
}

const at = (storage: ComposerStorage, cache = createComposerHistoryCache()) => (ms: number, extra = {}) => ({ nowMs: BASE_TIME + ms, storage, cache, ...extra });
const states = (options: Parameters<typeof listComposerHistory>[0]): string => (
  listComposerHistory({ scope: "s1", ...options }).map((entry) => `${entry.text}:${entry.state}`).join());
const insert = (id: string, text: string, startedAt: number, scope = "s1") => ({ id, text, scope, startedAt: BASE_TIME + startedAt });

// 13. The previous version's list is moved in, also what its open tabs add later.
{
  const storage = new MemoryStorage();
  const options = at(storage);
  const v1 = (...entries: Array<[string, string, number]>): void => {
    storage.data.set(COMPOSER_HISTORY_V1_KEY, JSON.stringify(entries.map(([id, text, ms]) => ({ id, scope: "s1", text, insertedAt: BASE_TIME + ms }))));
  };
  v1(["a", "first", 1], ["b", "second", 2]);
  assert(states(options(10)) === "second:sent,first:sent", "v1 prompts were all confirmed");
  assert(!storage.data.has(COMPOSER_HISTORY_V1_KEY), "the old list is removed once it is moved");
  removeComposerHistoryEntry("a", options(11));
  finishComposerInsert(insert("c", "may have run", 12), "uncertain", options(12));
  // What a v1 tab does: it drops fields it does not know and keeps 20 entries.
  v1(["a", "first", 1], ["b", "second", 2], ["c", "may have run", 12], ["d", "third", 13]);
  assert(states(options(20)) === "third:sent,may have run:uncertain,second:sent", `states and deletions must stand: ${states(options(20))}`);

  const setItem = storage.setItem.bind(storage);
  storage.setItem = () => { throw new Error("QuotaExceededError"); };
  v1(["e", "no room", 14]);
  assert(storage.data.has(COMPOSER_HISTORY_V1_KEY) && listComposerHistory({ scope: "s1", ...options(21) }).length === 3, "nothing is removed that was not moved");
  storage.setItem = setItem;
  assert(listComposerHistory({ scope: "s1", ...options(22) })[0]?.text === "no room", "and it is moved later");
}

// 14. One Insert is one entry. What is known replaces what is not, never the other way round.
{
  const storage = new MemoryStorage();
  const options = at(storage);
  const finish = (id: string, state: ComposerHistoryState, startedAt = 1_000): boolean => finishComposerInsert(insert(id, "deploy", startedAt), state, options(9_000));
  const now = (): string => states(options(9_000));
  for (const [order, expected] of [
    [["uncertain", "sent"], "sent"], [["sent", "uncertain"], "sent"],
    [["uncertain", "not_sent"], "not_sent"], [["not_sent", "uncertain"], "not_sent"],
  ] as const) {
    clearComposerHistory(options(9_000));
    for (const state of order) assert(finish(order.join(), state), "each report is settled");
    assert(now() === `deploy:${expected}`, `${order.join(" then ")}: ${now()}`);
  }
  clearComposerHistory(options(9_000));
  finish("a", "sent", 2_000);
  finish("b", "uncertain", 1_000);
  assert(now() === "deploy:sent", "an older attempt with the same text must not show");
  finish("c", "uncertain", 3_000);
  assert(now() === "deploy:uncertain", "a newer one without an answer must");
  finish("a", "sent", 2_000);
  assert(now() === "deploy:uncertain", "also when the older one is confirmed again");
  finishComposerInsert(insert("d", "older", 100), "uncertain", options(9_000));
  assert(now() === "deploy:uncertain,older:uncertain", "entries must stay in the order of their Inserts");
}

// 15. Every draft that can be stored, and the longest Insert, can be kept here. Sending it takes it off the list.
{
  const storage = new MemoryStorage();
  const options = at(storage);
  // Four stored bytes for each quote.
  let fits = MAX_COMPOSER_DRAFT_ENTRY_BYTES / 4;
  assert(!composerDraftFitsStorage("\"".repeat(fits)), "the search starts above the limit");
  while (!composerDraftFitsStorage("\"".repeat(fits))) fits -= 64;
  for (const text of ["\"".repeat(fits), "l".repeat(262_144)]) {
    assert(recordUnsentComposerPrompt(text, "s1", options(1_000)), `${text.length} characters must fit`);
    assert(listComposerHistory({ scope: "s1", ...options(2_000) }).some((entry) => entry.text === text), "and be read back");
  }
  // A paste of 256 KiB is the longest that the terminal accepts. JSON doubles these.
  for (const [text, scope] of [["\"".repeat(262_120), "s1"], ["\n".repeat(262_143) + "x", "\"".repeat(4_096)]] as const) {
    const [crashed, id] = [new MemoryStorage(), `i${scope.length}`];
    holdComposerInsert(insert(id, text, 1_000, scope), { primary: crashed, fallback: null });
    recoverComposerInserts({ scope, ...at(crashed)(2_000) });
    const [entry] = listComposerHistory({ scope, ...at(crashed)(3_000) });
    assert(entry?.text === text && entry.state === "uncertain", "an Insert that was accepted must be recovered whatever its text is");
    assert(listComposerInserts({ primary: crashed, fallback: null, now: () => BASE_TIME + 3_000 }).length === 0, "and is then settled");
  }
  assert(recordComposerHistory("l".repeat(262_144), "s1", options(3_000))?.state === "sent", "a sent one can be kept too");
  assert(listComposerHistory({ scope: "s1", ...options(3_001) }).filter(({ text }) => text.startsWith("l")).length === 1, "once");
  // No Insert is this long. A text that no server copy takes is listed only while the terminal may not have it.
  const tooLong = "\u0001".repeat(90_000);
  assert(recordUnsentComposerPrompt(tooLong, "s1", options(4_000)), "unsent, it is kept");
  assert(recordComposerHistory(tooLong, "s1", options(4_001)) === undefined, "sent, it is not");
  assert(!listComposerHistory({ scope: "s1", ...options(4_002) }).some(({ text }) => text === tooLong), "and must not stay listed as unsent");
}

// 16. The caller hears when a prompt could not be stored, and when there is nothing to store.
{
  const storage = new MemoryStorage();
  const options = at(storage);
  storage.failWrites = true;
  assert(!recordUnsentComposerPrompt("keep me", "s1", options(1_000)), "a refused write must be reported");
  assert(recordComposerHistory("sent, not stored", "s1", options(1_001)) === undefined, "for a sent prompt too");
  assert(states(options(1_002)) === "sent, not stored:sent,keep me:not_sent", "both are listed in this tab");
  storage.failWrites = false;
  assert(recordUnsentComposerPrompt("  ", "s1", options(2_000)), "blank text needs no other copy");
  assert(storage.prompts().length === 0 && listComposerHistory({ scope: "s1", ...options(2_001) }).length === 2 && storage.prompts().length === 2, "they are stored with the next access");
  assert(recordUnsentComposerPrompt("too old", "s1", options(COMPOSER_HISTORY_MAX_AGE_MS + 5_000, { insertedAt: BASE_TIME })), "nor does expired text");
}

// 17. Sent prompts make room for text that may have no other copy.
{
  const storage = new MemoryStorage();
  const options = at(storage);
  recordUnsentComposerPrompt("the oldest", "s1", options(1));
  for (let i = 0; i < COMPOSER_HISTORY_MAX_ENTRIES + 3; i += 1) recordComposerHistory(`p${i}`, "s1", options(10 + i));
  const listed = listComposerHistory({ scope: "s1", ...options(1_000) }).map(({ text }) => text);
  assert(listed.length === COMPOSER_HISTORY_MAX_ENTRIES && listed.at(-1) === "the oldest" && listed.at(-2) === "p4", `kept: ${listed.slice(-3).join()}`);
  for (let i = 0; i < COMPOSER_HISTORY_MAX_ENTRIES; i += 1) recordUnsentComposerPrompt(`u${i}`, "s1", options(2_000 + i));
  assert(!recordUnsentComposerPrompt("first to go", "s1", options(5_000, { insertedAt: BASE_TIME + 1_500 })), "an entry that the limits drop at once is not stored");
  assert(finishComposerInsert(insert("late", "sent while the list is full", 6_000), "sent", options(6_000)), "but a sent one needs no other copy");
  assert(storage.prompts().length === COMPOSER_HISTORY_MAX_ENTRIES, "storage holds what is listed");
}

// 18. Two tabs at once: whatever one does between another's read and write, no entry is lost and none comes back.
{
  const storage = new MemoryStorage();
  const [a, b] = [at(storage), at(storage)];
  for (const id of ["1", "2", "3"]) recordComposerHistory(`kept ${id}`, "s1", a(Number(id), { id }));
  listComposerHistory({ scope: "s1", ...b(9) });
  // B acts inside every storage access of A's append, then of A's delete.
  let step = 0;
  const busy = new Proxy(storage, {
    get: (target, name) => {
      const value: unknown = Reflect.get(target, name, target);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        step += 1;
        if (step <= 40) recordComposerHistory(`b${step}`, "s1", b(100 + step, { id: `b${step}` }));
        if (step === 2) removeComposerHistoryEntry("1", b(200));
        return (value as (...values: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  const slow = at(busy);
  recordComposerHistory("from a", "s1", slow(300, { id: "a" }));
  removeComposerHistoryEntry("2", slow(301));
  const texts = listComposerHistory({ scope: "s1", ...at(storage)(400) }).map(({ text }) => text);
  assert(step > 40 && texts.length === 42 && texts.includes("from a") && texts.includes("kept 3") && texts.includes("b1") && texts.includes("b40"), `an append was lost: ${step} ${texts.join()}`);
  assert(!texts.includes("kept 1") && !texts.includes("kept 2"), "a deletion was undone");

  // An Insert that was deleted from the list does not return with its answer, nor through the held copy.
  holdComposerInsert(insert("x", "deleted while open", 500), { primary: storage, fallback: null });
  recoverComposerInserts({ scope: "s1", ...a(501) });
  assert(removeComposerHistoryEntry("x", b(502)), "a held Insert is listed");
  assert(finishComposerInsert(insert("x", "deleted while open", 500), "sent", a(503)) && !states(a(504)).includes("deleted while open"), "its deletion stands");
}

// 19. The marks of deleted prompts hold no text, and there are not too many of them.
{
  const storage = new MemoryStorage();
  const options = at(storage);
  for (let i = 0; i < COMPOSER_HISTORY_MAX_DELETED + 5; i += 1) storage.data.set(`${COMPOSER_HISTORY_PREFIX}d${i}`, JSON.stringify({ deletedAt: BASE_TIME + i }));
  listComposerHistory({ scope: "s1", ...options(2_000) });
  assert(storage.data.size === COMPOSER_HISTORY_MAX_DELETED && !storage.data.has(`${COMPOSER_HISTORY_PREFIX}d4`), "the oldest go first");
  listComposerHistory({ scope: "s1", ...options(COMPOSER_HISTORY_MAX_AGE_MS + 9_000) });
  assert(storage.data.size === 0, "all of them expire with the text they mark");
  // One that a server copy still has to hear of outlives newer ones that it knows.
  storage.data.set(`${COMPOSER_HISTORY_PREFIX}unsent`, JSON.stringify({ deletedAt: BASE_TIME, storeGen: "g1", seenRev: 1 }));
  for (let i = 0; i < COMPOSER_HISTORY_MAX_DELETED; i += 1) storage.data.set(`${COMPOSER_HISTORY_PREFIX}d${i}`, JSON.stringify({ deletedAt: BASE_TIME + 1 + i }));
  listComposerHistory({ scope: "s1", ...options(5_000) });
  assert(storage.data.size === COMPOSER_HISTORY_MAX_DELETED && storage.data.has(`${COMPOSER_HISTORY_PREFIX}unsent`) && !storage.data.has(`${COMPOSER_HISTORY_PREFIX}d0`), "an unsent deletion stays");
}

// 20. A held Insert goes only once its entry is stored.
{
  const storage = new MemoryStorage();
  const options = at(storage);
  const backends = { primary: storage, fallback: null, now: () => BASE_TIME + 10 };
  const held = (): string => listComposerInserts(backends).map(({ id, outcome }) => `${id}:${outcome}`).join();
  holdComposerInsert(insert("open", "open text", 1), backends);
  holdComposerInsert(insert("sent", "sent text", 2), backends);
  holdComposerInsert(insert("other", "other text", 3, "s2"), backends);
  const setItem = storage.setItem.bind(storage);
  storage.setItem = (key, value) => { if (key.startsWith(COMPOSER_HISTORY_PREFIX)) throw new Error("QuotaExceededError"); setItem(key, value); };
  assert(!finishComposerInsert(insert("open", "open text", 1), "uncertain", options(10)), "the refusal is reported");
  assert(!finishComposerInsert(insert("sent", "sent text", 2), "sent", options(10)), "the refusal is reported");
  assert(held() === "open:undefined,sent:sent,other:undefined", `each copy stays, with what is known: ${held()}`);
  holdComposerInsert(insert("deleted", "deleted here", 4), backends);
  finishComposerInsert(insert("deleted", "deleted here", 4), "uncertain", options(10));
  assert(removeComposerHistoryEntry("deleted", options(11)) && !held().includes("deleted"), "deleting a prompt deletes its held copy");
  storage.setItem = setItem;
  recoverComposerInserts({ scope: "s1", ...at(storage)(20) });
  assert(states(at(storage)(21)) === "sent text:sent,open text:uncertain" && held() === "other:undefined", "the next page of that session lists them");
  // No page opens that session again.
  pruneComposerHistory(options(60_000));
  assert(held() === "other:undefined", "an Insert that a page may still wait for is left alone");
  pruneComposerHistory(options(3 * 60_000));
  assert(held() === "" && listComposerHistory({ filter: "all", ...options(3 * 60_000) })[0]?.text === "other text", "an abandoned one is listed under All");
}

// 21. What a server copy needs is kept, and checked. An unknown state asks for a look at the terminal.
{
  const storage = new MemoryStorage();
  const options = at(storage);
  const entry = { id: "a", scope: "s1", text: "synced", insertedAt: BASE_TIME, state: "sent", seenRev: 7, storeGen: "g1", synced: true };
  storage.put(entry);
  storage.put({ ...entry, id: "b", text: "odd", state: "later", storeGen: 5, seenRev: "x", synced: 1, other: true });
  for (const [index, seenRev] of [-1, 1.5, 2 ** 53].entries()) storage.put({ ...entry, id: `c${index}`, text: `revision ${seenRev}`, seenRev });
  const [a, b, ...rest] = [...listComposerHistory({ scope: "s1", ...options(1) })].sort((x, y) => (x.id < y.id ? -1 : 1));
  assert(rest.length === 3 && rest.every((item) => !("seenRev" in item) && item.synced === true), `a revision is a whole number from 0: ${JSON.stringify(rest)}`);
  assert(JSON.stringify(a) === JSON.stringify(entry), `fields must be kept: ${JSON.stringify(a)}`);
  assert(JSON.stringify(b) === JSON.stringify({ id: "b", scope: "s1", text: "odd", insertedAt: BASE_TIME, state: "uncertain" }), `bad ones left out: ${JSON.stringify(b)}`);
}

// 22. In a page, reading costs no storage access until another tab writes or the page comes back.
{
  let reads = 0;
  const storage = new MemoryStorage();
  const listeners = new Map<string, (event: { key?: string | null }) => void>();
  const addEventListener = (type: string, listener: (event: object) => void): void => { listeners.set(type, listener); };
  const localStorage: ComposerStorage = {
    get length() { reads += 1; return storage.length; },
    key: (index) => storage.key(index),
    getItem: (key) => { reads += 1; return storage.getItem(key); },
    setItem: (key, value) => storage.setItem(key, value),
    removeItem: (key) => storage.removeItem(key),
  };
  const nowMs = Date.now();
  // Earlier cases left entries in this cache that a page would not have.
  pruneComposerHistory({ nowMs, storage });
  const timers: Array<() => void> = [];
  const settle = (): void => { for (const run of timers.splice(0)) run(); };
  Object.assign(globalThis, { window: { localStorage, addEventListener, setTimeout: (run: () => void) => timers.push(run) }, document: { addEventListener, visibilityState: "visible" } });
  const other = createComposerHistoryCache();
  const otherTab = (text: string): string => recordComposerHistory(text, "s1", { nowMs, storage, cache: other })!.id;
  const count = (): number => countComposerHistory("s1", { nowMs }).session;
  let notified = 0;
  const unsubscribe = subscribeComposerHistory(() => { notified += 1; });
  recordComposerHistory("one", "s1", { nowMs });
  count();
  reads = 0;
  for (let i = 0; i < 50; i += 1) { count(); listComposerHistory({ scope: "s1", nowMs }); }
  assert(reads === 0, `renders must not read storage: ${reads} reads`);
  const id = otherTab("two");
  notified = 0;
  listeners.get("storage")!({ key: "something else" });
  assert(notified === 0 && count() === 1, "other keys must not matter");
  listeners.get("storage")!({ key: COMPOSER_HISTORY_PREFIX + id });
  settle();
  assert(notified === 1 && count() === 2, "a write from another tab must be announced");
  storage.data.set(COMPOSER_HISTORY_V1_KEY, JSON.stringify([{ id: "v1", scope: "s1", text: "from a v1 tab", insertedAt: nowMs }]));
  listeners.get("storage")!({ key: COMPOSER_HISTORY_V1_KEY });
  assert(count() === 3, "also one of the previous version");
  otherTab("three");
  listeners.get("pageshow")!({});
  assert(count() === 4, "a suspended page must catch up");
  notified = 0;
  listeners.get("visibilitychange")!({});
  assert(notified === 0, "and stay quiet when nothing changed");
  otherTab("four");
  recordComposerHistory("five", "s1", { nowMs });
  assert(count() === 6, "a mutation must keep what a missed event would have announced");

  // Two tabs wrote one entry at the same time, neither saw the other's. What is known stands.
  const changed = (id: string): void => { listeners.get("storage")!({ key: COMPOSER_HISTORY_PREFIX + id }); settle(); };
  const held = (id: string): { state?: string; deletedAt?: number } => JSON.parse(storage.data.get(COMPOSER_HISTORY_PREFIX + id)!);
  const late = { scope: "s1", insertedAt: nowMs, state: "uncertain" };
  recordComposerHistory("confirmed here", "s1", { nowMs, id: "both" });
  storage.put({ ...late, id: "both", text: "confirmed here" });
  changed("both");
  assert(held("both").state === "sent" && count() === 7, "an outcome that is known is stored again");
  removeComposerHistoryEntry("both", { nowMs });
  storage.put({ ...late, id: "both", text: "confirmed here" });
  changed("both");
  assert((held("both").deletedAt ?? 0) >= nowMs && count() === 6, "and so is a deletion");
  storage.data.delete(COMPOSER_HISTORY_PREFIX + "both");
  changed("both");
  assert(!storage.data.has(COMPOSER_HISTORY_PREFIX + "both"), "an entry that is only gone is left alone");

  // Clear All elsewhere: one event per prompt.
  for (let i = 0; i < COMPOSER_HISTORY_MAX_ENTRIES; i += 1) recordComposerHistory(`many ${i}`, "s1", { nowMs: nowMs + i });
  assert(count() === COMPOSER_HISTORY_MAX_ENTRIES, "the list is full");
  const ids = listComposerHistory({ scope: "s1", nowMs }).map((entry) => entry.id);
  assert(clearComposerHistory({ nowMs: nowMs + 300, storage, cache: other }) === COMPOSER_HISTORY_MAX_ENTRIES, "another tab clears it");
  [reads, notified] = [0, 0];
  for (const deleted of ids) listeners.get("storage")!({ key: COMPOSER_HISTORY_PREFIX + deleted });
  assert(reads === ids.length, `each event reads its own key only: ${reads} reads`);
  assert(timers.length === 1 && notified === 0, "the listeners wait for the rest");
  settle();
  assert(notified === 1 && count() === 0 && reads === ids.length, `they are told once, and read nothing: ${notified} times, ${reads} reads`);
  otherTab("after the clear");
  listeners.get("storage")!({ key: null });
  assert(count() === 1, "an event for all of storage reads all of it");
  assert(listComposerHistory({ scope: "s1", nowMs: nowMs + COMPOSER_HISTORY_MAX_AGE_MS + 1 }).length === 0, "entries must expire without an event");
  unsubscribe();
  Reflect.deleteProperty(globalThis, "window");
  Reflect.deleteProperty(globalThis, "document");
}

// 23. A change that storage refused is tried again, but not over what another tab stored since.
{
  const storage = new MemoryStorage();
  const [options, elsewhere] = [at(storage), at(storage)];
  storage.failWrites = true;
  finishComposerInsert(insert("deleted", "deleted elsewhere", 1), "uncertain", options(10));
  finishComposerInsert(insert("sent", "sent elsewhere", 2), "not_sent", options(10));
  storage.failWrites = false;
  finishComposerInsert(insert("sent", "sent elsewhere", 2), "sent", elsewhere(11));
  finishComposerInsert(insert("deleted", "deleted elsewhere", 1), "uncertain", elsewhere(12));
  removeComposerHistoryEntry("deleted", elsewhere(13));
  assert(states(options(20)) === "sent elsewhere:sent", `the later knowledge stands: ${states(options(20))}`);
  assert("deletedAt" in JSON.parse(storage.data.get(`${COMPOSER_HISTORY_PREFIX}deleted`)!), "the deletion too");
  // The answer comes to a tab that has not heard of either.
  for (const id of ["deleted", "sent"]) assert(finishComposerInsert(insert(id, `${id} elsewhere`, 1), "uncertain", options(21)), "it is settled");
  assert(states(options(22)) === "sent elsewhere:sent", "with the same result");
  // What only this tab knows for certain is not undone by a later doubt either.
  storage.failWrites = true;
  finishComposerInsert(insert("known", "known here", 3), "sent", options(22));
  storage.failWrites = false;
  finishComposerInsert(insert("known", "known here", 3), "uncertain", options(22));
  assert(states(options(22)) === "known here:sent,sent elsewhere:sent", `it stays confirmed: ${states(options(22))}`);
  removeComposerHistoryEntry("known", options(22));
  // A deletion waits as well, and replaces whatever is there.
  storage.failWrites = true;
  removeComposerHistoryEntry("sent", options(23));
  storage.failWrites = false;
  assert(states(options(24)) === "" && states(at(storage)(25)) === "", "a deletion is final");
}

// 24. An open tab of the previous version adds a prompt while its list is moved.
for (const adds of [1, 9]) {
  const storage = new MemoryStorage();
  const options = at(storage);
  const list = [{ id: "old", scope: "s1", text: "old", insertedAt: BASE_TIME }];
  storage.data.set(COMPOSER_HISTORY_V1_KEY, JSON.stringify(list));
  const setItem = storage.setItem.bind(storage);
  let added = 0;
  storage.setItem = (key, value) => {
    setItem(key, value);
    if (added >= adds || !key.startsWith(COMPOSER_HISTORY_PREFIX)) return;
    added += 1;
    list.push({ id: `new${added}`, scope: "s1", text: `new ${added}`, insertedAt: BASE_TIME + added });
    storage.data.set(COMPOSER_HISTORY_V1_KEY, JSON.stringify(list));
  };
  for (let load = 0; load < 6; load += 1) listComposerHistory({ scope: "s1", ...options(100 + load) });
  assert(added === adds && listComposerHistory({ scope: "s1", ...options(200) }).length === adds + 1, `every prompt is moved: ${states(options(200))}`);
  assert(!storage.data.has(COMPOSER_HISTORY_V1_KEY), "and then the old list is removed");
}

// 25. Text that only this tab has is reported until storage takes it.
{
  const storage = new MemoryStorage();
  const options = at(storage);
  storage.failWrites = true;
  recordComposerHistory("in the terminal", "s1", options(1));
  assert(!hasUnstoredComposerPrompt("s1", options(2)), "a sent prompt is not missed");
  recordUnsentComposerPrompt("only here", "s1", options(3));
  assert(hasUnstoredComposerPrompt("s1", options(4, { retry: true })) && !hasUnstoredComposerPrompt("s2", options(4)), "it belongs to its session");
  storage.failWrites = false;
  assert(hasUnstoredComposerPrompt("s1", options(5)) && !hasUnstoredComposerPrompt("s1", options(6, { retry: true })), "a retry stores it");
}

process.stdout.write("composer history unit tests: PASS\n");
