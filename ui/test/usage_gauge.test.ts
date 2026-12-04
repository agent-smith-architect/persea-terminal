import {
  USAGE_GAUGE_STORAGE_KEY,
  computePillSummary,
  formatPct,
  formatRelativeAge,
  formatResetCountdown,
  orderUsageProviders,
  parseUsageSnapshot,
  readUsageGaugePrefs,
  usageTone,
  writeUsageGaugePrefs,
} from "../src/usage_gauge";

function assertEqual<T>(actual: T, expected: T, message?: string): void {
  if (actual !== expected) {
    throw new Error(message ?? `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function assertDeepEqual(actual: unknown, expected: unknown, message?: string): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(message ?? `expected ${b}, got ${a}`);
}

// 1. parseUsageSnapshot validates bounds and drops malformed items
const parsed = parseUsageSnapshot({
  enabled: true,
  generated_at: "2026-12-04T07:30:00Z",
  providers: [
    {
      id: "codex",
      label: "Codex",
      status: "ok",
      plan: "pro",
      updated_at: "2026-12-04T07:28:00Z",
      stale: false,
      windows: [{ id: "weekly", label: "Weekly", used_pct: 45, resets_at: "2026-12-10T07:26:38Z" }],
    },
    {
      id: "antigravity",
      label: "Antigravity",
      status: "ok",
      stale: false,
      windows: [
        { id: "gemini-5h", label: "Gemini 5h", used_pct: 17.64 },
        { id: "gemini-weekly", label: "Gemini Weekly", used_pct: 120 },
      ],
    },
    { id: "BAD ID!", label: "Ignored", status: "ok", stale: false, windows: [] },
    { id: "cursor", label: "Cursor", status: "unauthenticated", reason: "not_signed_in", stale: false, windows: [] },
  ],
});
assertEqual(parsed?.enabled, true);
assertEqual(parsed?.providers.length, 3);
assertEqual(parsed?.providers[1]?.windows[0]?.usedPct, 17.6);
assertEqual(parsed?.providers[1]?.windows[1]?.usedPct, 100);

// 2. Ordering, tone, and pill summary (peak vs pinned vs hidden vs stale)
const ordered = orderUsageProviders(parsed!.providers, ["cursor", "codex"]);
assertDeepEqual(ordered.map((p) => p.id), ["cursor", "codex", "antigravity"]);

const peak = computePillSummary(parsed!.providers, { hiddenIds: [], order: [], summaryMode: "peak" });
assertEqual(peak.label, "100%");
assertEqual(peak.tone, "high");

const pinned = computePillSummary(parsed!.providers, { hiddenIds: [], order: [], summaryMode: "codex" });
assertEqual(pinned.label, "Codex 45%");
assertEqual(pinned.tone, "ok");

const allHidden = computePillSummary(parsed!.providers, { hiddenIds: ["codex", "antigravity", "cursor"], order: [], summaryMode: "peak" });
assertEqual(allHidden.label, "Usage");
assertEqual(allHidden.tone, "muted");
assertEqual(allHidden.pct, undefined);

// Fresh provider wins over a higher stale provider in peak summary mode
const freshVsStale = computePillSummary([
  { id: "stale-high", label: "Old", status: "ok", stale: true, reason: "awaiting_refresh", windows: [{ id: "w", label: "Weekly", usedPct: 88 }] },
  { id: "fresh-mid", label: "Fresh", status: "ok", stale: false, windows: [{ id: "w", label: "Weekly", usedPct: 54 }] },
], { hiddenIds: [], order: [], summaryMode: "peak" });
assertEqual(freshVsStale.label, "54%");
assertEqual(freshVsStale.tone, "ok");

// Falls back to stale provider cleanly when all providers are stale
const allStale = computePillSummary([
  { id: "stale-high", label: "Old", status: "ok", stale: true, reason: "rate_limited", windows: [{ id: "w", label: "Weekly", usedPct: 88 }] },
], { hiddenIds: [], order: [], summaryMode: "peak" });
assertEqual(allStale.label, "88%");
assertEqual(allStale.tone, "muted");

assertEqual(usageTone(69.9), "ok");
assertEqual(usageTone(70), "warn");
assertEqual(usageTone(89.9), "warn");
assertEqual(usageTone(90), "high");
assertEqual(formatPct(45.6), "46%");

// 3. Countdown and relative age formatting
const nowMs = Date.parse("2026-12-04T08:00:00Z");
assertEqual(formatResetCountdown("2026-12-04T09:35:00Z", undefined, nowMs), "1h 35m");
assertEqual(formatResetCountdown("2026-12-07T11:00:00Z", undefined, nowMs), "3d 3h");
assertEqual(formatResetCountdown("2026-12-04T07:59:00Z", undefined, nowMs), "resets soon");
assertEqual(formatRelativeAge("2026-12-04T07:56:00Z", nowMs), "4m ago");
assertEqual(formatRelativeAge("2026-12-04T07:59:40Z", nowMs), "just now");

// 4. Local preferences storage round-trip and defensive parsing
const map = new Map<string, string>();
const memStorage: Pick<Storage, "getItem" | "setItem" | "removeItem"> = {
  getItem: (k) => map.get(k) ?? null,
  setItem: (k, v) => { map.set(k, v); },
  removeItem: (k) => { map.delete(k); },
};
writeUsageGaugePrefs(memStorage, { hiddenIds: ["cursor"], order: ["codex", "antigravity"], summaryMode: "codex" });
assertDeepEqual(readUsageGaugePrefs(memStorage), { hiddenIds: ["cursor"], order: ["codex", "antigravity"], summaryMode: "codex" });
map.set(USAGE_GAUGE_STORAGE_KEY, "{broken json");
assertDeepEqual(readUsageGaugePrefs(memStorage), { hiddenIds: [], order: [], summaryMode: "peak" });

console.log("USAGE_GAUGE_UNIT_PASS");
