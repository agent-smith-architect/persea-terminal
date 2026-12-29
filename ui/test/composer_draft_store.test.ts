import {
  COMPOSER_DRAFT_INDEX_KEY,
  MAX_COMPOSER_DRAFT_AGE_MS,
  MAX_COMPOSER_DRAFT_ENTRIES,
  MAX_COMPOSER_DRAFT_TOTAL_BYTES,
  clearInsertedDraft,
  composerDraftFitsStorage,
  composerDraftKey,
  expireComposerDrafts,
  holdComposerInsert,
  listComposerInserts,
  listUnsyncedComposerDrafts,
  readComposerDraft,
  releaseComposerInsert,
  saveComposerDraft,
  storageBytes,
  updateComposerDraftSync,
  type ComposerDraftRecord,
  type ComposerStorage,
} from "../src/composer_draft_store";

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

// In whatever order an object has its fields.
const sorted = (value: unknown): string => JSON.stringify(value, (_key, item: unknown) =>
  item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1))) : item) ?? "undefined";

function equal<T>(actual: T, expected: T, message?: string): void {
  if (sorted(actual) !== sorted(expected)) {
    throw new Error(`${message ? `${message}: ` : ""}expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function memoryStorage(): ComposerStorage & { map: Map<string, string>; failWrite: boolean; capacity: number } {
  const map = new Map<string, string>();
  const state = {
    map,
    failWrite: false,
    capacity: Infinity,
    get length() { return map.size; },
    key: (index: number) => [...map.keys()][index] ?? null,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      const used = [...map].reduce((sum, [name, held]) => sum + (name === key ? 0 : name.length + held.length), key.length + value.length);
      if (state.failWrite || used > state.capacity) throw new Error("QuotaExceededError");
      map.set(key, value);
    },
    removeItem: (key: string) => { map.delete(key); },
  };
  return state;
}

const T0 = 1_790_000_000_000;
const V1 = "persea-terminal.composer.draft.v1.";
const draft = (text: string, savedAt = T0): ComposerDraftRecord => ({ text, mode: "code", size: "compact", savedAt });
const json = (value: unknown): string => JSON.stringify(value);

// 1. Drafts are durable in localStorage and survive clearing sessionStorage (mobile browser exit).
{
  const primary = memoryStorage();
  const fallback = memoryStorage();
  const backends = { primary, fallback, now: () => T0 };
  equal(saveComposerDraft("s", draft("hello mobile"), backends), { stored: true, durable: true });
  fallback.map.clear();
  equal(readComposerDraft("s", { ...backends, now: () => T0 + 60_000 }), { draft: draft("hello mobile"), durable: true, generation: 0 });
}

// 2. Quota failure after an earlier durable write MUST NOT resurrect the older localStorage draft!
{
  const primary = memoryStorage();
  const fallback = memoryStorage();
  const backends = { primary, fallback, now: () => T0 + 10_000 };
  saveComposerDraft("s", draft("v1-old"), backends);
  const old = primary.map.get(composerDraftKey("s"))!;

  // Quota fills up on localStorage; newer draft falls back to sessionStorage.
  primary.failWrite = true;
  equal(saveComposerDraft("s", draft("v2-new", T0 + 5000), backends), { stored: true, durable: false });
  equal(primary.map.has(composerDraftKey("s")), false, "stale localStorage copy removed on fallback");

  // Even if an older durable copy somehow persisted alongside a newer fallback
  // copy, the newer one is read.
  primary.map.set(composerDraftKey("s"), old);
  const read = readComposerDraft("s", backends);
  equal([read.draft?.text, read.durable], ["v2-new", false]);
  primary.failWrite = false;
  equal([readComposerDraft("s", backends).durable, fallback.map.size], [true, 0], "it is durable once there is room");

  // Nothing can be written at all: the last stored version is better than none.
  primary.failWrite = fallback.failWrite = true;
  equal(saveComposerDraft("s", draft("v3", T0 + 6000), backends).stored, false);
  equal(readComposerDraft("s", backends).draft?.text, "v2-new");
}

// 3. Budgets: about 128K ASCII characters fit, escapes and wide text are counted, 64 sessions are kept.
{
  equal(composerDraftFitsStorage("a".repeat(130_500)), true, "128K ASCII characters");
  equal(composerDraftFitsStorage("a".repeat(131_072)), false, "the record's own fields count");
  equal(composerDraftFitsStorage("\"".repeat(65_536)), false, "JSON escapes count");
  equal(composerDraftFitsStorage("\u6f22".repeat(87_000)), true, "wide text counts by its larger encoding");
  equal(composerDraftFitsStorage("\u6f22".repeat(87_400)), false, "in UTF-8 here");
  const primary = memoryStorage();
  const backends = { primary, fallback: null, now: () => T0 };
  equal(saveComposerDraft("long", draft("a".repeat(130_500)), backends).durable, true, "and are stored");
  equal(saveComposerDraft("long", draft("a".repeat(131_072), T0 + 1), backends).stored, false, "a longer draft is not");
  equal(readComposerDraft("long", backends).draft?.text.length, 130_500, "and changes nothing");

  const drafts = () => [...primary.map].filter(([key]) => key.startsWith(composerDraftKey("")));
  const has = (scope: string) => primary.map.has(composerDraftKey(scope));
  for (let i = 0; i < 80; i += 1) saveComposerDraft(`d${i}`, draft(`text ${i}`, T0 + 1 + i), backends);
  equal(drafts().length, MAX_COMPOSER_DRAFT_ENTRIES);
  equal([has("d16"), has("d15"), has("long")], [true, false, false], "the oldest made room");
  for (let i = 0; i < 6; i += 1) saveComposerDraft(`big${i}`, draft("b".repeat(120_000), T0 + 100 + i), backends);
  const total = drafts().reduce((sum, [, value]) => sum + storageBytes(value), 0);
  equal([total <= MAX_COMPOSER_DRAFT_TOTAL_BYTES, has("big5"), has("big0")], [true, true, false], `the total stays within budget: ${total}`);
}

// 4. A clear is a record that makes room first, and its time outlives the record.
{
  const primary = memoryStorage();
  let now = T0;
  const backends = { primary, fallback: null, now: () => now, maxEntries: 3 };
  const has = (scope: string) => primary.map.has(composerDraftKey(scope));
  saveComposerDraft("sent", draft("text"), backends);
  saveComposerDraft("sent", draft("", T0 + 50), backends);
  equal(readComposerDraft("sent", backends), { draft: draft("", T0 + 50), durable: true, generation: T0 + 50 }, "the clear is stored with its time");

  saveComposerDraft("old", draft("oldest draft", T0 + 10), backends);
  saveComposerDraft("new", draft("newer", T0 + 60), backends);
  saveComposerDraft("third", draft("third", T0 + 70), backends);
  equal([has("sent"), has("old")], [false, true], "a clear makes room before any draft does");
  equal(readComposerDraft("sent", backends).draft, draft("", T0 + 50), "and is still known as a clear");
  saveComposerDraft("fourth", draft("fourth", T0 + 80), backends);
  equal(readComposerDraft("old", backends), { durable: true, generation: T0 + 10 }, "an evicted draft is not a clear");

  now = T0 + MAX_COMPOSER_DRAFT_AGE_MS + 75;
  equal(readComposerDraft("third", backends).draft, undefined, "a draft expires after 72 h");
  saveComposerDraft("later", draft("later", now), backends);
  equal([has("new"), has("third"), has("fourth")], [false, false, true], "and leaves storage");
}

// 5. A sessionStorage copy from a full disk never comes back over a clear, or over a later draft that was evicted.
{
  const primary = memoryStorage();
  const fallback = memoryStorage();
  const stale = { primary, fallback, now: () => T0 + 1000 };
  const otherTab = { primary, fallback: null, now: () => T0 + 1000 };
  const evictAll = () => { for (let i = 0; i < 70; i += 1) saveComposerDraft(`other${i}`, draft("x", T0 + 900), otherTab); };
  const copy = () => fallback.map.set(composerDraftKey("s"), json(draft("older copy", T0 + 100)));
  copy();
  saveComposerDraft("s", draft("", T0 + 200), otherTab);
  evictAll();
  equal(primary.map.has(composerDraftKey("s")), false);
  equal(readComposerDraft("s", stale).draft?.text, "", "after a clear");

  copy();
  saveComposerDraft("s", draft("the latest", T0 + 300), otherTab);
  evictAll();
  equal(readComposerDraft("s", stale), { durable: true, generation: T0 + 300 }, "after an eviction");
  equal(fallback.map.size, 0, "and the copy is gone");

  copy();
  primary.map.clear();
  equal(readComposerDraft("s", stale).draft?.text, "older copy", "a copy that nothing replaced is still used");
}

// 6. A clear that finds no room still removes the text.
{
  const primary = memoryStorage();
  const fallback = memoryStorage();
  const backends = { primary, fallback, now: () => T0 + 100 };
  saveComposerDraft("s", draft("sent text"), backends);
  primary.failWrite = fallback.failWrite = true;
  saveComposerDraft("s", draft("", T0 + 50), backends);
  equal(readComposerDraft("s", backends).draft, undefined);
}

// 7. The previous version's drafts are moved in once, newest copy first, and stay for its open tabs.
{
  const primary = memoryStorage();
  const fallback = memoryStorage();
  let now = T0 + 1000;
  const backends = { primary, fallback, now: () => now };
  const read = () => readComposerDraft("s", backends).draft?.text;
  primary.map.set(`${V1}s`, json(draft("from v1", T0)));
  equal(readComposerDraft("s", backends), { draft: draft("from v1"), durable: true, generation: T0 });
  equal([primary.map.has(`${V1}s`), primary.map.has(composerDraftKey("s"))], [true, true], "a copy, so an open v1 tab keeps its text");
  saveComposerDraft("s", draft("edited", T0 + 10), backends);
  equal(read(), "edited");
  primary.map.delete(composerDraftKey("s"));
  equal(read(), undefined, "the old copy does not come back after an eviction");
  // An open v1 tab prunes and rewrites its own keys only.
  primary.map.delete(`${V1}s`);
  saveComposerDraft("s", draft("still here", T0 + 20), backends);
  equal(read(), "still here", "what v1 removes is not removed here");
  primary.map.set(`${V1}s`, json(draft("typed in v1", T0 + 30)));
  equal(read(), "typed in v1", "text typed there later is newer");
  saveComposerDraft("s", draft("", T0 + 40), backends);
  equal([primary.map.has(`${V1}s`), read()], [false, ""], "a clear removes it there too");
  fallback.map.set(`${V1}tab`, json(draft("from sessionStorage", T0 + 5)));
  equal([readComposerDraft("tab", backends).draft?.text, primary.map.has(composerDraftKey("tab"))], ["from sessionStorage", true]);
  primary.map.set(`${V1}full`, json(draft("no room to move", T0 + 5)));
  primary.failWrite = true;
  const full = readComposerDraft("full", { ...backends, fallback: null });
  equal([full.draft?.text, full.durable], ["no room to move", true], "a full disk does not hide it");
  primary.failWrite = false;

  primary.map.set(`${V1}s`, json(draft("nobody opens this session again", T0 + 500)));
  now = T0 + MAX_COMPOSER_DRAFT_AGE_MS + 2000;
  expireComposerDrafts(backends);
  equal([...primary.map.keys()], [COMPOSER_DRAFT_INDEX_KEY], "after 72 h nothing of either version is left");
}

// 8. What a server copy needs is kept from save to save, and checked when read.
// Other text is a new change: the operation that has the old one may arrive yet.
{
  const primary = memoryStorage();
  const backends = { primary, fallback: null, now: () => T0 + 100 };
  const sync = { recordId: "r1", baseRev: 4, seenRev: 5, storeGen: "g1", opId: "o2", unacked: ["o1"], dirty: true };
  saveComposerDraft("s", { ...draft("synced"), ...sync }, backends);
  saveComposerDraft("s", draft("edited", T0 + 1), backends);
  const changed = { recordId: "r1", baseRev: 4, seenRev: 5, storeGen: "g1", unacked: ["o1", "o2"], dirty: true };
  equal(readComposerDraft("s", backends).draft, { ...changed, ...draft("edited", T0 + 1) });
  updateComposerDraftSync("s", { opId: "o3", dirty: false }, backends);
  saveComposerDraft("s", draft("edited", T0 + 2), backends);
  equal(readComposerDraft("s", backends).draft, { ...changed, opId: "o3", dirty: false, ...draft("edited", T0 + 2) }, "the same text is no change");
  saveComposerDraft("s", draft("", T0 + 3), backends);
  equal(readComposerDraft("s", backends).draft, { ...changed, unacked: ["o1", "o2", "o3"], ...draft("", T0 + 3) }, "a clear is one");
  primary.map.set(composerDraftKey("s"), json({ ...draft("t"), recordId: 7, baseRev: -1, unacked: ["a", null, ..."bcdefghi"], other: true }));
  equal(readComposerDraft("s", backends).draft, { unacked: [..."bcdefghi"], ...draft("t") }, "bad and unknown fields are left out");
  for (const bad of [null, [], { ...draft("t"), text: 1 }, { ...draft("t"), mode: "x" }, { ...draft("t"), size: "x" }, { ...draft("t"), savedAt: "x" }, draft("t", T0 + 1_000_000)]) {
    primary.map.set(composerDraftKey("bad"), json(bad));
    equal(readComposerDraft("bad", backends).draft, undefined, `refuses ${json(bad)}`);
  }
}

// 9. Held Inserts: one key each, out of the drafts' reach, until each is released.
{
  const primary = memoryStorage();
  const fallback = memoryStorage();
  let now = T0;
  const backends = { primary, fallback, now: () => now, maxEntries: 3 };
  const insert = (id: string, startedAt = T0) => ({ id, scope: "s", text: `insert ${id}`, startedAt });
  const ids = () => listComposerInserts(backends).map(({ id }) => id);
  equal(holdComposerInsert({ ...insert("a"), images: 2 } as ReturnType<typeof insert>, backends), true);
  holdComposerInsert(insert("b", T0 + 1), backends);
  equal(listComposerInserts(backends), [insert("a"), insert("b", T0 + 1)]);
  saveComposerDraft("s", draft("next"), backends);
  saveComposerDraft("s", draft("", T0 + 1), backends);
  for (let i = 0; i < 5; i += 1) saveComposerDraft(`other${i}`, draft("x", T0 + 10 + i), backends);
  equal(ids(), ["a", "b"], "drafts, clears and evictions leave them");
  holdComposerInsert({ ...insert("a"), outcome: "sent" }, backends);
  equal(listComposerInserts(backends)[0], { ...insert("a"), outcome: "sent" }, "an outcome can be noted");
  releaseComposerInsert("a", backends);
  releaseComposerInsert("unknown", backends);
  equal(ids(), ["b"]);

  primary.failWrite = true;
  equal(holdComposerInsert(insert("c", T0 + 2), backends), true, "sessionStorage is the second choice");
  fallback.failWrite = true;
  equal(holdComposerInsert(insert("d"), backends), false, "no room is reported");
  equal([ids(), fallback.map.size], [["b", "c"], 1]);
  now = T0 + MAX_COMPOSER_DRAFT_AGE_MS + 1;
  equal(ids(), ["b", "c"], "they last as long as drafts");
  now += 10;
  equal(ids(), [], "and no longer");
  expireComposerDrafts(backends);
  equal([...primary.map.keys(), ...fallback.map.keys()].filter((key) => key.includes("pending")), []);
  assert(storageBytes("\u6f22") === 3, "UTF-8 is the larger one here");
}

// The index can be older than a draft: another tab saved it in between.
{
  const primary = memoryStorage();
  const backends = { primary, fallback: null, now: () => T0 + 100, maxEntries: 3 };
  const texts = () => ["a", "b", "c", "d", "e"].filter((scope) => readComposerDraft(scope, backends).draft?.text);
  for (const [index, scope] of ["a", "b", "c"].entries()) saveComposerDraft(scope, draft(scope, T0 + index), backends);
  const index = primary.map.get(COMPOSER_DRAFT_INDEX_KEY)!;
  saveComposerDraft("a", draft("a, just edited", T0 + 50), backends);
  primary.map.set(COMPOSER_DRAFT_INDEX_KEY, index);
  saveComposerDraft("d", draft("d", T0 + 60), backends);
  equal(texts(), ["a", "c", "d"], "the oldest draft goes, not the oldest index entry");
  saveComposerDraft("e", draft("e", T0 + 70), backends);
  equal(texts(), ["a", "d", "e"], "and the index has learned of it");

  // The same when the index entry has expired, and when storage is full.
  const late = { ...backends, now: () => T0 + MAX_COMPOSER_DRAFT_AGE_MS + 65 };
  const [entry, ...others] = JSON.parse(primary.map.get(COMPOSER_DRAFT_INDEX_KEY)!) as Array<{ scope: string; savedAt: number }>;
  saveComposerDraft("d", draft("d, just edited", late.now()), late);
  primary.map.set(COMPOSER_DRAFT_INDEX_KEY, json([entry, ...others]));
  saveComposerDraft("e", draft("e again", late.now()), late);
  equal(readComposerDraft("d", late).draft?.text, "d, just edited", "an expired entry does not take a fresh draft");

  const full = memoryStorage();
  const tight = { primary: full, fallback: null, now: () => T0 + 100 };
  for (const [index, scope] of ["a", "b"].entries()) saveComposerDraft(scope, draft("x".repeat(200), T0 + index), tight);
  const stale = full.map.get(COMPOSER_DRAFT_INDEX_KEY)!;
  saveComposerDraft("a", draft("y".repeat(200), T0 + 50), tight);
  full.map.set(COMPOSER_DRAFT_INDEX_KEY, stale);
  full.capacity = [...full.map].reduce((sum, [key, value]) => sum + key.length + value.length, 0) + 100;
  saveComposerDraft("c", draft("z".repeat(200), T0 + 60), tight);
  equal(readComposerDraft("a", tight).draft?.text, "y".repeat(200), "nor does a full disk");
}

// A draft after a clear ends the clear.
{
  const primary = memoryStorage();
  const backends = { primary, fallback: null, now: () => T0 + 100 };
  saveComposerDraft("s", draft("first"), backends);
  saveComposerDraft("s", draft("", T0 + 1), backends);
  saveComposerDraft("s", draft("second", T0 + 2), backends);
  primary.map.delete(composerDraftKey("s"));
  equal(readComposerDraft("s", backends), { durable: true, generation: T0 + 1 }, "a record that is gone is no clear");
  primary.map.set(`${V1}s`, json(draft("first")));
  equal(readComposerDraft("s", backends).draft, undefined, "and what was cleared stays so");
}

// The previous version has no marks, so its text was not written for a server
// copy. It takes none from the draft that it replaces, and gets some only when
// somebody edits it.
{
  const primary = memoryStorage();
  const backends = { primary, fallback: null, now: () => T0 + 100 };
  const sync = { recordId: "r", baseRev: 3, seenRev: 4, storeGen: "g", opId: "o", unacked: ["p"], dirty: true };
  saveComposerDraft("s", { ...draft("ours"), ...sync }, backends);
  primary.map.set(`${V1}s`, json(draft("theirs", T0 + 1)));
  const read = readComposerDraft("s", backends);
  equal([read.draft?.text, read.displaced], ["theirs", "ours"], "the newer text is read, and the replaced one is reported");
  const { text, savedAt, ...rest } = JSON.parse(primary.map.get(composerDraftKey("s"))!) as Record<string, unknown>;
  equal([text, savedAt], ["theirs", T0 + 1]);
  equal(rest, { mode: "code", size: "compact" }, "without a mark");
  equal(listUnsyncedComposerDrafts("g", backends), [], "nothing is to be sent");
  equal(readComposerDraft("s", backends).displaced, undefined, "it is reported once");
  saveComposerDraft("s", draft("theirs", T0 + 2), backends);
  equal(readComposerDraft("s", backends).draft, draft("theirs", T0 + 2), "nor by being stored again");

  // The same text there is no other draft.
  saveComposerDraft("t", { ...draft("same"), ...sync }, backends);
  primary.map.set(`${V1}t`, json(draft("same", T0 + 1)));
  equal(readComposerDraft("t", backends).draft, { ...draft("same", T0 + 1), ...sync });

  // A copy that this version left in sessionStorage has its own marks.
  const fallback = memoryStorage();
  const own = { ...sync, opId: "later", baseRev: 5 };
  saveComposerDraft("u", { ...draft("before"), ...sync }, backends);
  fallback.map.set(composerDraftKey("u"), json({ ...draft("after", T0 + 1), ...own }));
  equal(readComposerDraft("u", { ...backends, fallback }).draft, { ...draft("after", T0 + 1), ...own });
}

// No room beside the draft: the Insert that it became can have its place.
{
  const primary = memoryStorage();
  const backends = { primary, fallback: null, now: () => T0 + 100 };
  const used = (): number => [...primary.map].reduce((sum, [key, value]) => sum + key.length + value.length, 0);
  const text = "z".repeat(2_000);
  const pending = { id: "i", scope: "s", text, startedAt: T0 + 10, draftAt: T0 };
  saveComposerDraft("s", draft(text), backends);
  const stored = primary.map.get(composerDraftKey("s"));
  primary.capacity = used() + 10;
  equal([holdComposerInsert(pending, backends), primary.map.get(composerDraftKey("s"))], [false, stored], "without room for either, the draft stays");
  primary.capacity = used() + 200;
  equal([holdComposerInsert({ ...pending, startedAt: T0 - 1, draftAt: T0 - 1 }, backends), primary.map.get(composerDraftKey("s"))], [false, stored], "nor does it take the place of a later draft");
  equal([holdComposerInsert(pending, backends), primary.map.has(composerDraftKey("s")), listComposerInserts(backends)], [true, false, [pending]]);
}

// The page went between the two: only the draft that was inserted is cleared.
{
  const primary = memoryStorage();
  const backends = { primary, fallback: null, now: () => T0 + 100 };
  const pending = { id: "i", scope: "s", text: "run it", startedAt: T0 + 10 };
  for (const [stored, extra, left] of [
    [draft("run it"), {}, ""], [draft("run", T0), { draftAt: T0 }, ""], [draft("run it\n", T0 + 5), { draftAt: T0 }, ""],
    [draft("typed in another tab", T0 + 5), { draftAt: T0 }, "typed in another tab"], [draft("run it", T0 + 11), {}, "run it"], [draft("next", T0 + 11), {}, "next"],
  ] as const) {
    primary.map.clear();
    saveComposerDraft("s", stored, backends);
    clearInsertedDraft({ ...pending, ...extra }, backends);
    equal(readComposerDraft("s", backends).draft?.text, left, json([stored, extra]));
  }
}

console.log("composer_draft_store unit tests PASS");
