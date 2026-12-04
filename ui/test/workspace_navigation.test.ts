import type { WorkspaceRecord } from "../src/workspace_api";
import { leaf } from "../src/workspace_model";
import {
  WORKSPACE_OPEN_INTENT_KEY,
  WORKSPACE_OPEN_INTENT_MAX_AGE_MS,
  WORKSPACE_ORDER_KEY,
  WORKSPACE_RELOAD_MARKER_KEY,
  WORKSPACE_RELOAD_MAX_GAP_MS,
  compareWorkspaceRecords,
  consumeWorkspaceAutoOpen,
  readWorkspaceOrder,
  sortWorkspacesByOrder,
  stageWorkspaceOpenIntent,
  writeWorkspaceOrder,
  writeWorkspaceReloadMarker,
} from "../src/workspace_navigation";

const assert = {
  equal<T>(actual: T, expected: T, message?: string): void {
    if (actual !== expected) throw new Error(message ?? `${String(actual)} !== ${String(expected)}`);
  },
  ok(cond: unknown, message?: string): void {
    if (!cond) throw new Error(message ?? "assertion failed");
  },
  deepEqual(actual: unknown, expected: unknown, message?: string): void {
    const a = JSON.stringify(actual);
    const b = JSON.stringify(expected);
    if (a !== b) throw new Error(message ?? `${a} !== ${b}`);
  },
};

class MemoryStorage {
  private readonly map = new Map<string, string>();
  getItem(key: string): string | null { return this.map.get(key) ?? null; }
  setItem(key: string, value: string): void { this.map.set(key, value); }
  removeItem(key: string): void { this.map.delete(key); }
  has(key: string): boolean { return this.map.has(key); }
}

const WS_A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const WS_B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const WS_C = "cccccccccccccccccccccccccccccccc";

function makeRecord(id: string, name: string, normalizedName = name.toLowerCase()): WorkspaceRecord {
  return {
    workspaceId: id,
    name,
    normalizedName,
    revision: 1,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    tree: leaf({ realm: "main", server: "default", name: "ws01" }),
  };
}

// 1. Dashboard intent staging and one-shot consumption.
{
  const storage = new MemoryStorage();
  assert.equal(stageWorkspaceOpenIntent(storage, "not-a-hex-id", 10_000), false);
  assert.equal(stageWorkspaceOpenIntent(storage, WS_A, 10_000), true);
  assert.equal(storage.has(WORKSPACE_OPEN_INTENT_KEY), true);

  assert.equal(consumeWorkspaceAutoOpen({
    storage,
    workspaceId: WS_A,
    initialLoad: true,
    navigationType: "navigate",
    visible: true,
    timeOriginMs: 10_200,
    nowMs: 10_300,
  }), "dashboard");
  assert.equal(storage.has(WORKSPACE_OPEN_INTENT_KEY), false, "dashboard intent must be cleared on consumption");

  // Re-reading after consumption returns undefined (one-shot).
  assert.equal(consumeWorkspaceAutoOpen({
    storage,
    workspaceId: WS_A,
    initialLoad: true,
    navigationType: "navigate",
    visible: true,
    timeOriginMs: 10_200,
    nowMs: 10_400,
  }), undefined);
}

// 2. Dashboard intent refuses back_forward, hidden tabs, wrong workspaceId, hashchange (initialLoad=false), and stale age.
{
  const cases: Array<{ label: string; overrides: Partial<Parameters<typeof consumeWorkspaceAutoOpen>[0]> }> = [
    { label: "back_forward", overrides: { navigationType: "back_forward" } },
    { label: "hidden tab", overrides: { visible: false } },
    { label: "non-initial hashchange", overrides: { initialLoad: false } },
    { label: "wrong workspaceId", overrides: { workspaceId: WS_B } },
    { label: "stale age", overrides: { nowMs: 10_000 + WORKSPACE_OPEN_INTENT_MAX_AGE_MS + 1 } },
  ];
  for (const tc of cases) {
    const storage = new MemoryStorage();
    stageWorkspaceOpenIntent(storage, WS_A, 10_000);
    const result = consumeWorkspaceAutoOpen({
      storage,
      workspaceId: WS_A,
      initialLoad: true,
      navigationType: "navigate",
      visible: true,
      timeOriginMs: 10_100,
      nowMs: 10_200,
      ...tc.overrides,
    });
    assert.equal(result, undefined, `dashboard intent must refuse ${tc.label}`);
    assert.equal(storage.has(WORKSPACE_OPEN_INTENT_KEY), false, `dashboard intent must still be cleared on refused ${tc.label}`);
  }
}

// 3. Same-tab reload marker requires navigationType="reload", matching workspaceId, initialLoad, visible, and tight timeOrigin gap.
{
  const storage = new MemoryStorage();
  assert.equal(writeWorkspaceReloadMarker(storage, WS_A, 50_000), true);
  assert.equal(consumeWorkspaceAutoOpen({
    storage,
    workspaceId: WS_A,
    initialLoad: true,
    navigationType: "reload",
    visible: true,
    timeOriginMs: 50_400,
    nowMs: 50_600,
  }), "reload");
  assert.equal(storage.has(WORKSPACE_RELOAD_MARKER_KEY), false, "reload marker must be cleared after consumption");

  // Non-reload (e.g. duplicated tab or fresh URL) must NOT trigger reload auto-open and must still clear the marker.
  writeWorkspaceReloadMarker(storage, WS_A, 50_000);
  assert.equal(consumeWorkspaceAutoOpen({
    storage,
    workspaceId: WS_A,
    initialLoad: true,
    navigationType: "navigate",
    visible: true,
    timeOriginMs: 50_200,
    nowMs: 50_300,
  }), undefined);
  assert.equal(storage.has(WORKSPACE_RELOAD_MARKER_KEY), false);

  // Stale gap (e.g. restored session or long gap) must refuse.
  writeWorkspaceReloadMarker(storage, WS_A, 50_000);
  assert.equal(consumeWorkspaceAutoOpen({
    storage,
    workspaceId: WS_A,
    initialLoad: true,
    navigationType: "reload",
    visible: true,
    timeOriginMs: 50_000 + WORKSPACE_RELOAD_MAX_GAP_MS + 1,
    nowMs: 50_000 + WORKSPACE_RELOAD_MAX_GAP_MS + 100,
  }), undefined);

  // Hidden reload must refuse.
  writeWorkspaceReloadMarker(storage, WS_A, 50_000);
  assert.equal(consumeWorkspaceAutoOpen({
    storage,
    workspaceId: WS_A,
    initialLoad: true,
    navigationType: "reload",
    visible: false,
    timeOriginMs: 50_100,
    nowMs: 50_200,
  }), undefined);

  // Reload for a different workspace (e.g. edited hash before reload) must refuse.
  writeWorkspaceReloadMarker(storage, WS_A, 50_000);
  assert.equal(consumeWorkspaceAutoOpen({
    storage,
    workspaceId: WS_B,
    initialLoad: true,
    navigationType: "reload",
    visible: true,
    timeOriginMs: 50_100,
    nowMs: 50_200,
  }), undefined);

  // Hashchange after initial load (initialLoad=false) must refuse even when navigationType is still "reload"!
  writeWorkspaceReloadMarker(storage, WS_A, 50_000);
  assert.equal(consumeWorkspaceAutoOpen({
    storage,
    workspaceId: WS_A,
    initialLoad: false,
    navigationType: "reload",
    visible: true,
    timeOriginMs: 50_100,
    nowMs: 50_200,
  }), undefined);
}

// 4. Canonical comparator and custom workspace ordering persistence.
{
  const a = makeRecord(WS_A, "Alpha");
  const b = makeRecord(WS_B, "Beta");
  const c = makeRecord(WS_C, "Gamma");
  assert.ok(compareWorkspaceRecords(a, b) < 0);
  assert.ok(compareWorkspaceRecords(c, b) > 0);

  const storage = new MemoryStorage();
  assert.deepEqual(readWorkspaceOrder(storage), []);

  // Invalid / duplicate entries are sanitized on write and read.
  assert.equal(writeWorkspaceOrder(storage, [WS_C, "bad", WS_A, WS_C]), true);
  assert.deepEqual(readWorkspaceOrder(storage), [WS_C, WS_A]);

  // Custom order puts pinned IDs first and appends new/unlisted workspaces canonically.
  const ordered = sortWorkspacesByOrder([b, c, a], [WS_C, WS_A]);
  assert.deepEqual(ordered.map((r) => r.name), ["Gamma", "Alpha", "Beta"]);

  // Empty custom order removes key and falls back to canonical server order.
  assert.equal(writeWorkspaceOrder(storage, []), true);
  assert.equal(storage.has(WORKSPACE_ORDER_KEY), false);
  assert.deepEqual(sortWorkspacesByOrder([c, b, a], []).map((r) => r.name), ["Alpha", "Beta", "Gamma"]);

  // Corrupt JSON in localStorage safely returns empty order.
  storage.setItem(WORKSPACE_ORDER_KEY, "{not-json");
  assert.deepEqual(readWorkspaceOrder(storage), []);
}

console.log("workspace navigation and ordering tests passed");
