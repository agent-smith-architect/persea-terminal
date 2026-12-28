import {
  COMPOSER_OPEN_STORAGE_KEY,
  COMPOSER_CLOSED_STORAGE_KEY,
  formatComposerInsertSummary,
  readComposerSessionClosed,
  readComposerSessionOpen,
  saveComposerSessionClosed,
  saveComposerSessionOpen,
} from "../src/composer_session_state";

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

function equal<T>(actual: T, expected: T, message?: string): void {
  if (actual !== expected) {
    throw new Error(`${message ? `${message}: ` : ""}expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
  };
}

// 1. Scopes default to closed and stay strictly isolated across sessions.
{
  const store = memoryStorage();
  const fallback = new Map<string, boolean>();
  equal(readComposerSessionOpen("scope-a", store, fallback), false, "default closed");
  equal(saveComposerSessionOpen("scope-a", true, store, fallback), true);
  equal(readComposerSessionOpen("scope-a", store, fallback), true, "opened scope reads true");
  equal(readComposerSessionOpen("scope-b", store, fallback), false, "other scope stays closed");
  equal(saveComposerSessionOpen("scope-a", false, store, fallback), true);
  equal(readComposerSessionOpen("scope-a", store, fallback), false, "closed scope clears");
}

// 2. Storage failure falls back cleanly to bounded in-memory map.
{
  const throwing = {
    getItem: () => { throw new Error("blocked"); },
    setItem: () => { throw new Error("blocked"); },
  };
  const fallback = new Map<string, boolean>();
  equal(saveComposerSessionOpen("scope-a", true, throwing, fallback), false);
  equal(readComposerSessionOpen("scope-a", throwing, fallback), true, "memory fallback retains open scope");
  equal(readComposerSessionOpen("scope-b", throwing, fallback), false, "memory fallback isolates other scope");
  saveComposerSessionOpen("scope-a", false, throwing, fallback);
  equal(readComposerSessionOpen("scope-a", throwing, fallback), false, "memory fallback clears closed scope");

  // Read-only / full sessionStorage: closing a previously stored open scope
  // must stay closed in this tab instead of reading stale storage back.
  const readOnlyFull = {
    getItem: () => JSON.stringify(["scope-stale"]),
    setItem: () => { throw new Error("quota exceeded"); },
  };
  const fallback2 = new Map<string, boolean>();
  equal(readComposerSessionOpen("scope-stale", readOnlyFull, fallback2), true, "reads stored scope initially");
  equal(saveComposerSessionOpen("scope-stale", false, readOnlyFull, fallback2), false, "failed write returns false");
  equal(readComposerSessionOpen("scope-stale", readOnlyFull, fallback2), false, "closed scope must not resurrect from stale storage");
}

// Closed by the operator is not the same as never opened.
{
  const store = memoryStorage();
  const page = () => [readComposerSessionOpen("s", store, new Map()), readComposerSessionClosed("s", store, new Map())];
  equal(JSON.stringify(page()), "[false,false]", "no preference");
  saveComposerSessionClosed("s", false, store, new Map());
  equal(store.getItem(COMPOSER_CLOSED_STORAGE_KEY), null, "none is stored either");
  saveComposerSessionClosed("s", true, store, new Map());
  equal(JSON.stringify(page()), "[false,true]", "closed, also for the next page");
  equal(readComposerSessionClosed("other", store, new Map()), false, "for that session only");
  saveComposerSessionClosed("s", false, store, new Map());
  equal(JSON.stringify(page()), "[false,false]", "opening it ends that");
}

// 3. Bounded to 128 scopes and ignores malformed storage entries.
{
  const store = memoryStorage();
  const fallback = new Map<string, boolean>();
  store.setItem(COMPOSER_OPEN_STORAGE_KEY, "not-json");
  equal(readComposerSessionOpen("scope-1", store, fallback), false);
  for (let i = 0; i < 140; i += 1) {
    saveComposerSessionOpen(`scope-${i}`, true, store, fallback);
  }
  const raw = JSON.parse(store.getItem(COMPOSER_OPEN_STORAGE_KEY) ?? "[]") as string[];
  equal(raw.length, 128, "capped at 128 entries");
  equal(readComposerSessionOpen("scope-0", store, fallback), false, "oldest evicted");
  equal(readComposerSessionOpen("scope-139", store, fallback), true, "newest kept");
  equal(readComposerSessionOpen("", store, fallback), false, "empty scope ignored");
  equal(saveComposerSessionOpen(undefined, true, store, fallback), false, "undefined scope ignored");
}

// 4. Concise human-readable insert summary formatting.
{
  equal(formatComposerInsertSummary("Inserting", 5, 0), "Inserting 5 chars\u2026");
  equal(formatComposerInsertSummary("Inserted", 1, 0), "Inserted 1 char");
  equal(formatComposerInsertSummary("Inserted", 0, 1), "Inserted 1 file");
  equal(formatComposerInsertSummary("Inserted", 0, 2), "Inserted 2 files");
  equal(formatComposerInsertSummary("Inserted", 42, 1), "Inserted 42 chars \u00b7 1 file");
  assert(formatComposerInsertSummary("Inserted", 1111, 0).includes("chars"), "large count uses chars");
  assert(!formatComposerInsertSummary("Inserted", 0, 1).includes("char"), "file-only omits char count");

  // Enter pressed with the Insert: said once it is written, never while it is
  // still on its way, and absent unless asked for.
  equal(formatComposerInsertSummary("Inserted", 42, 0, true), "Inserted 42 chars \u00b7 Enter pressed");
  equal(formatComposerInsertSummary("Inserted", 1, 0, true), "Inserted 1 char \u00b7 Enter pressed");
  equal(formatComposerInsertSummary("Inserted", 0, 2, true), "Inserted 2 files \u00b7 Enter pressed");
  equal(formatComposerInsertSummary("Inserted", 42, 1, true), "Inserted 42 chars \u00b7 1 file \u00b7 Enter pressed");
  equal(formatComposerInsertSummary("Inserted", 0, 0, true), "Inserted \u00b7 Enter pressed");
  equal(formatComposerInsertSummary("Inserting", 42, 1, true), "Inserting 42 chars \u00b7 1 file\u2026");
  for (const [text, files] of [[42, 0], [0, 2], [42, 1], [0, 0]] as const) {
    equal(formatComposerInsertSummary("Inserted", text, files, false), formatComposerInsertSummary("Inserted", text, files));
    equal(formatComposerInsertSummary("Inserting", text, files, true), formatComposerInsertSummary("Inserting", text, files));
  }
}

console.log("composer_session_state unit tests PASS");
