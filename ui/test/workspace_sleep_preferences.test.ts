const assert = {
  ok(cond: unknown, msg?: string): void {
    if (!cond) throw new Error(msg ?? "Assertion failed");
  },
  equal(actual: unknown, expected: unknown, msg?: string): void {
    if (!Object.is(actual, expected)) {
      throw new Error(msg ?? `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
  },
  deepEqual(actual: unknown, expected: unknown, msg?: string): void {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a !== e) throw new Error(msg ?? `Expected ${e}, got ${a}`);
  },
};
import {
  SCRATCH_SLEEP_STORAGE_KEY,
  WORKSPACE_SLEEP_STORAGE_KEY,
  migrateSingleWorkspaceDeviceStateForLeafPromotion,
  migrateSleepingPanePreferences,
  pruneSleepingLeaves,
  pruneSleepingSavedWorkspaces,
  readSleepingPaneKeys,
  resetSleepingMemoryCacheForTests,
  setPaneSleepingPreference,
  type SleepScope,
} from "../src/workspace_sleep_preferences";
import {
  SLEEP_PREVIEW_STALE_MS,
  clearSessionPreviewCache,
  getCachedSessionPreview,
  onSessionPreviewCached,
  previewCacheKey,
  putCachedSessionPreview,
  renderTerminalPreview,
  type SessionPreview,
  type SessionPreviewTarget,
} from "../src/terminal_preview";
import { unifiedTheme } from "../src/unified_themes";

class MemoryStorage implements Storage {
  private readonly map = new Map<string, string>();
  public throwOnAccess = false;
  get length(): number {
    if (this.throwOnAccess) throw new Error("storage disabled");
    return this.map.size;
  }
  clear(): void {
    if (this.throwOnAccess) throw new Error("storage disabled");
    this.map.clear();
  }
  getItem(key: string): string | null {
    if (this.throwOnAccess) throw new Error("storage disabled");
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(index: number): string | null {
    if (this.throwOnAccess) throw new Error("storage disabled");
    return [...this.map.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    if (this.throwOnAccess) throw new Error("storage disabled");
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    if (this.throwOnAccess) throw new Error("storage disabled");
    this.map.set(key, value);
  }
}

function makeFakeWindow(local: Storage | undefined, session: Storage | undefined): Window {
  const win: Record<string, unknown> = {};
  Object.defineProperty(win, "localStorage", {
    get() {
      if (!local) throw new Error("localStorage blocked");
      return local;
    },
  });
  Object.defineProperty(win, "sessionStorage", {
    get() {
      if (!session) throw new Error("sessionStorage blocked");
      return session;
    },
  });
  return win as unknown as Window;
}

// 1. Saved workspace localStorage persistence & removal.
{
  resetSleepingMemoryCacheForTests();
  const local = new MemoryStorage();
  const session = new MemoryStorage();
  const win = makeFakeWindow(local, session);
  const savedA: SleepScope = { kind: "saved", id: "ws-a" };
  const savedB: SleepScope = { kind: "saved", id: "ws-b" };

  assert.equal(readSleepingPaneKeys(savedA, win).size, 0);
  assert.equal(setPaneSleepingPreference(savedA, "local:private:ws01", true, win), true);
  assert.equal(setPaneSleepingPreference(savedA, "local:private:ws02", true, win), true);
  assert.equal(setPaneSleepingPreference(savedB, "local:private:ws01", true, win), true);

  assert.deepEqual([...readSleepingPaneKeys(savedA, win)].sort(), ["local:private:ws01", "local:private:ws02"]);
  assert.deepEqual([...readSleepingPaneKeys(savedB, win)], ["local:private:ws01"]);
  assert.ok(local.getItem(WORKSPACE_SLEEP_STORAGE_KEY)?.includes("ws-a"));
  assert.equal(session.getItem(SCRATCH_SLEEP_STORAGE_KEY), null);

  setPaneSleepingPreference(savedA, "local:private:ws01", false, win);
  assert.deepEqual([...readSleepingPaneKeys(savedA, win)], ["local:private:ws02"]);
  setPaneSleepingPreference(savedA, "local:private:ws02", false, win);
  assert.equal(readSleepingPaneKeys(savedA, win).size, 0);
  assert.deepEqual([...readSleepingPaneKeys(savedB, win)], ["local:private:ws01"]);
}

// 2. Scratch sessionStorage isolation + Save-As migration to saved localStorage.
{
  resetSleepingMemoryCacheForTests();
  const local = new MemoryStorage();
  const session = new MemoryStorage();
  const win = makeFakeWindow(local, session);
  const scratch: SleepScope = { kind: "scratch", id: "scratch-1" };
  const saved: SleepScope = { kind: "saved", id: "ws-saved-1" };

  setPaneSleepingPreference(scratch, "local:private:ws03", true, win);
  assert.equal(local.getItem(WORKSPACE_SLEEP_STORAGE_KEY), null);
  assert.ok(session.getItem(SCRATCH_SLEEP_STORAGE_KEY)?.includes("scratch-1"));

  migrateSleepingPanePreferences(scratch, saved, win);
  assert.equal(readSleepingPaneKeys(scratch, win).size, 0);
  assert.equal(session.getItem(SCRATCH_SLEEP_STORAGE_KEY), null);
  assert.deepEqual([...readSleepingPaneKeys(saved, win)], ["local:private:ws03"]);
}

// 3. Leaf pruning and deleted saved workspace pruning.
{
  resetSleepingMemoryCacheForTests();
  const local = new MemoryStorage();
  const session = new MemoryStorage();
  const win = makeFakeWindow(local, session);
  const ws1: SleepScope = { kind: "saved", id: "ws-1" };
  const ws2: SleepScope = { kind: "saved", id: "ws-2" };

  setPaneSleepingPreference(ws1, "k1", true, win);
  setPaneSleepingPreference(ws1, "k2", true, win);
  setPaneSleepingPreference(ws2, "k3", true, win);

  pruneSleepingLeaves(ws1, new Set(["k2", "k9"]), win);
  assert.deepEqual([...readSleepingPaneKeys(ws1, win)], ["k2"]);

  pruneSleepingSavedWorkspaces(new Set(["ws-1"]), win);
  assert.deepEqual([...readSleepingPaneKeys(ws1, win)], ["k2"]);
  assert.equal(readSleepingPaneKeys(ws2, win).size, 0);

  pruneSleepingSavedWorkspaces(new Set(), win);
  assert.equal(local.getItem(WORKSPACE_SLEEP_STORAGE_KEY), null);
}

// 4. Corrupted storage JSON recovery & unavailable storage in-memory fallback.
{
  resetSleepingMemoryCacheForTests();
  const local = new MemoryStorage();
  const session = new MemoryStorage();
  local.setItem(WORKSPACE_SLEEP_STORAGE_KEY, "{not valid json");
  const win = makeFakeWindow(local, session);
  const ws1: SleepScope = { kind: "saved", id: "ws-1" };
  assert.equal(readSleepingPaneKeys(ws1, win).size, 0);

  const blockedWin = makeFakeWindow(undefined, undefined);
  assert.equal(setPaneSleepingPreference(ws1, "mem-pane", true, blockedWin), false);
  assert.deepEqual([...readSleepingPaneKeys(ws1, blockedWin)], ["mem-pane"]);
  setPaneSleepingPreference(ws1, "mem-pane", false, blockedWin);
  assert.equal(readSleepingPaneKeys(ws1, blockedWin).size, 0);
}

// 5. Shared preview cache: freshness window (5 min), LRU bound (64), and notifications.
{
  clearSessionPreviewCache();
  const target: SessionPreviewTarget = { realm: "local", server: "private", sessionId: "$1" };
  const samplePreview = (line: string, at: number): SessionPreview => ({
    rows: [line],
    ansiRows: [line],
    capturedAt: at,
    width: 80,
    height: 24,
    truncated: false,
  });

  const events: string[] = [];
  const unsub = onSessionPreviewCached((key, entry) => {
    events.push(`${key}:${entry.preview.rows[0]}`);
  });

  const t0 = 1_700_000_000_000;
  putCachedSessionPreview(target, samplePreview("snapshot-v1", t0), t0);
  assert.equal(events.length, 1);
  assert.equal(events[0], `${previewCacheKey(target)}:snapshot-v1`);

  // Fresh inside 5-minute window, stale past 5 minutes.
  assert.equal(getCachedSessionPreview(target, SLEEP_PREVIEW_STALE_MS, t0 + SLEEP_PREVIEW_STALE_MS - 1)?.preview.rows[0], "snapshot-v1");
  assert.equal(getCachedSessionPreview(target, SLEEP_PREVIEW_STALE_MS, t0 + SLEEP_PREVIEW_STALE_MS + 1), undefined);
  // Unbounded read still returns last cached snapshot for fallback painting.
  assert.equal(getCachedSessionPreview(target, undefined, t0 + SLEEP_PREVIEW_STALE_MS + 60_000)?.preview.rows[0], "snapshot-v1");

  // Unsubscribe stops listener notifications.
  unsub();
  putCachedSessionPreview(target, samplePreview("snapshot-v2", t0 + 1000), t0 + 1000);
  assert.equal(events.length, 1);

  // Bounded 64-entry LRU evicts oldest entry.
  clearSessionPreviewCache();
  for (let i = 0; i < 70; i += 1) {
    putCachedSessionPreview({ realm: "local", server: "private", sessionId: `$${i}` }, samplePreview(`row-${i}`, t0 + i), t0 + i);
  }
  assert.equal(getCachedSessionPreview({ realm: "local", server: "private", sessionId: "$0" }), undefined);
  assert.equal(getCachedSessionPreview({ realm: "local", server: "private", sessionId: "$5" }), undefined);
  assert.equal(getCachedSessionPreview({ realm: "local", server: "private", sessionId: "$6" })?.preview.rows[0], "row-6");
  assert.equal(getCachedSessionPreview({ realm: "local", server: "private", sessionId: "$69" })?.preview.rows[0], "row-69");
  clearSessionPreviewCache();
}

// 6. CSP-safe plainClassOnly preview rendering emits zero inline styles while preserving text emphasis classes.
{
  type FakeNode = {
    tagName?: string;
    textContent: string;
    classes: Set<string>;
    style: Record<string, string>;
    children: FakeNode[];
    classList: { add: (c: string) => void };
    append: (...nodes: FakeNode[]) => void;
    replaceChildren: (...nodes: FakeNode[]) => void;
  };
  const makeNode = (tagName?: string): FakeNode => {
    const node: FakeNode = {
      tagName,
      textContent: "",
      classes: new Set<string>(),
      style: {},
      children: [],
      classList: { add(c: string) { node.classes.add(c); } },
      append(...nodes: FakeNode[]) {
        for (const n of nodes) {
          if (n.tagName === "#fragment") node.children.push(...n.children);
          else node.children.push(n);
        }
      },
      replaceChildren(...nodes: FakeNode[]) {
        node.children = [];
        node.append(...nodes);
      },
    };
    return node;
  };
  const prevDoc = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = {
    createDocumentFragment: () => makeNode("#fragment"),
    createElement: (tag: string) => makeNode(tag),
    createTextNode: (text: string) => Object.assign(makeNode("#text"), { textContent: text }),
  };
  try {
    const screen = makeNode("pre");
    renderTerminalPreview(
      screen as unknown as HTMLElement,
      ["bold color dim secret"],
      ["\x1b[1;31mbold\x1b[0m \x1b[32mcolor\x1b[0m \x1b[2;3;4;9mdim\x1b[0m \x1b[8msecret\x1b[0m"],
      unifiedTheme("default"),
      { plainClassOnly: true },
    );
    assert.ok(screen.children.length >= 4);
    for (const child of screen.children) {
      assert.deepEqual(child.style, {}, `plainClassOnly must emit zero inline styles (got ${JSON.stringify(child.style)})`);
    }
    const boldNode = screen.children.find((n) => n.textContent === "bold");
    const dimNode = screen.children.find((n) => n.textContent === "dim");
    const secretNode = screen.children.find((n) => n.textContent === "secret");
    assert.ok(boldNode?.classes.has("persea-preview-bold"));
    assert.ok(dimNode?.classes.has("persea-preview-dim"));
    assert.ok(dimNode?.classes.has("persea-preview-italic"));
    assert.ok(dimNode?.classes.has("persea-preview-underline"));
    assert.ok(dimNode?.classes.has("persea-preview-strike"));
    assert.ok(secretNode?.classes.has("persea-preview-concealed"));
  } finally {
    (globalThis as { document?: unknown }).document = prevDoc;
  }
}

// 7. Single-workspace anchor promotion rewrites ONLY the target workspace's sleep & weights,
// never touching other workspaces that also contain oldLeafKey.
{
  resetSleepingMemoryCacheForTests();
  const local = new MemoryStorage();
  const session = new MemoryStorage();
  const win = makeFakeWindow(local, session);
  const wsA: SleepScope = { kind: "saved", id: "ws-a" };
  const wsB: SleepScope = { kind: "saved", id: "ws-b" };
  const oldKey = "local:private:ws01";
  const newKey = "local:private:ws03";
  const siblingKey = "local:private:ws02";

  setPaneSleepingPreference(wsA, oldKey, true, win);
  setPaneSleepingPreference(wsB, oldKey, true, win);

  const seam = JSON.stringify(["row", [JSON.stringify([oldKey]), JSON.stringify([siblingKey])]]);
  const expectedNewSeam = JSON.stringify(["row", [JSON.stringify([newKey]), JSON.stringify([siblingKey])]]);
  local.setItem("persea-ws-weights-v1:ws-a", JSON.stringify({ [seam]: [62, 38] }));
  local.setItem("persea-ws-weights-v1:ws-b", JSON.stringify({ [seam]: [70, 30] }));

  migrateSingleWorkspaceDeviceStateForLeafPromotion(wsA, "ws-a", oldKey, newKey, win);

  assert.deepEqual([...readSleepingPaneKeys(wsA, win)], [newKey], "target workspace sleep key must be promoted");
  assert.deepEqual([...readSleepingPaneKeys(wsB, win)], [oldKey], "other workspace sleep key must stay untouched");

  const weightsA = JSON.parse(local.getItem("persea-ws-weights-v1:ws-a") ?? "{}");
  const weightsB = JSON.parse(local.getItem("persea-ws-weights-v1:ws-b") ?? "{}");
  assert.deepEqual(weightsA, { [expectedNewSeam]: [62, 38] }, "target workspace seam weights must be remapped");
  assert.deepEqual(weightsB, { [seam]: [70, 30] }, "other workspace seam weights must stay untouched");
}

console.log("workspace sleep preferences & shared preview cache unit tests: PASS");
