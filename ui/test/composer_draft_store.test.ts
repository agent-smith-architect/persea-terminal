import {
  COMPOSER_DRAFT_INDEX_KEY,
  deleteStoredComposerDraft,
  readStoredComposerDraft,
  writeStoredComposerDraft,
  type DraftStorageLike,
} from "../src/composer_draft_store";

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

function equal<T>(actual: T, expected: T, message?: string): void {
  if (actual !== expected) {
    throw new Error(`${message ? `${message}: ` : ""}expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function memoryStorage(opts?: { failWrite?: boolean }): DraftStorageLike & { map: Map<string, string>; failWrite: boolean } {
  const map = new Map<string, string>();
  const state = {
    map,
    failWrite: opts?.failWrite === true,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (state.failWrite) throw new Error("QuotaExceededError");
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
  return state;
}

// 1. Writes durably to localStorage and survives clearing sessionStorage (mobile browser exit).
{
  const primary = memoryStorage();
  const fallback = memoryStorage();
  const now = 1_790_000_000_000;
  const res = writeStoredComposerDraft("k1", JSON.stringify({ text: "hello mobile", savedAt: now }), now, { primary, fallback, now: () => now });
  equal(res.stored, true);
  equal(res.durable, true);
  equal(primary.map.get("k1") !== undefined, true, "stored in localStorage");
  fallback.map.clear();
  const read = readStoredComposerDraft("k1", { primary, fallback, now: () => now + 60_000 });
  equal(read.durable, true);
  assert(read.raw?.includes("hello mobile"), "recovered from localStorage after sessionStorage wipe");
}

// 2. Quota failure after an earlier durable write MUST NOT resurrect the older localStorage draft!
{
  const primary = memoryStorage();
  const fallback = memoryStorage();
  const t1 = 1_790_000_000_000;
  const t2 = t1 + 10_000;
  const first = writeStoredComposerDraft("k-quota", JSON.stringify({ text: "v1-old", savedAt: t1 }), t1, { primary, fallback, now: () => t1 });
  equal(first.durable, true);

  // Quota fills up on localStorage; newer draft falls back to sessionStorage.
  primary.failWrite = true;
  const second = writeStoredComposerDraft("k-quota", JSON.stringify({ text: "v2-new", savedAt: t2 }), t2, { primary, fallback, now: () => t2 });
  equal(second.stored, true);
  equal(second.durable, false);
  equal(primary.map.has("k-quota"), false, "stale localStorage copy removed on fallback");

  // Even if an older durable copy somehow persisted alongside a newer fallback copy,
  // read MUST compare savedAt and return v2-new rather than resurrecting v1-old.
  primary.failWrite = false;
  primary.map.set("k-quota", JSON.stringify({ text: "v1-old", savedAt: t1 }));
  primary.failWrite = true;
  const read = readStoredComposerDraft("k-quota", { primary, fallback, now: () => t2 + 1000 });
  equal(read.durable, false);
  assert(read.raw?.includes("v2-new"), `expected v2-new over stale v1-old, got ${read.raw}`);
}

// 3. Migrates legacy sessionStorage draft transparently into localStorage.
{
  const primary = memoryStorage();
  const fallback = memoryStorage();
  const now = 1_790_000_000_000;
  fallback.map.set("legacy-k", JSON.stringify({ text: "from old tab", savedAt: now }));
  const read = readStoredComposerDraft("legacy-k", { primary, fallback, now: () => now + 1000 });
  equal(read.durable, true);
  assert(read.raw?.includes("from old tab"), "read legacy draft");
  assert(primary.map.has("legacy-k"), "migrated into localStorage");
  equal(fallback.map.has("legacy-k"), false, "cleaned legacy sessionStorage duplicate");
}

// 4. Enforces maxEntryBytes (including UTF-16 byte sizing) and LRU/total byte caps.
{
  const primary = memoryStorage();
  const fallback = memoryStorage();
  let t = 1_790_000_000_000;
  const tooBig = writeStoredComposerDraft("huge", "a".repeat(200), t, {
    primary, fallback, now: () => t, maxEntryBytes: 100,
  });
  equal(tooBig.stored, false, "oversized entry rejected");

  for (let i = 0; i < 6; i += 1) {
    t += 1000;
    writeStoredComposerDraft(`d${i}`, "x".repeat(20), t, {
      primary, fallback, now: () => t, maxEntries: 3, maxTotalBytes: 200,
    });
  }
  equal(primary.map.has("d0"), false, "oldest evicted");
  equal(primary.map.has("d2"), false, "exceeding cap evicted");
  equal(primary.map.has("d5"), true, "newest retained");
  const idx = JSON.parse(primary.map.get(COMPOSER_DRAFT_INDEX_KEY) ?? "[]") as Array<{ key: string }>;
  equal(idx.length, 3, "index bounded to maxEntries");

  equal(deleteStoredComposerDraft("d5", { primary, fallback }), true);
  equal(primary.map.has("d5"), false);
  const idxAfter = JSON.parse(primary.map.get(COMPOSER_DRAFT_INDEX_KEY) ?? "[]") as Array<{ key: string }>;
  equal(idxAfter.length, 2);
}

console.log("composer_draft_store unit tests PASS");
