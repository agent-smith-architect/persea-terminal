import {
  USAGE_GAUGE_STORAGE_KEY,
  computePillSummary,
  computeWindowPace,
  formatPct,
  formatPillProviderName,
  formatRelativeAge,
  formatResetCountdown,
  inferWindowSeconds,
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

// 1. parseUsageSnapshot validates bounds, computes remainingPct & infers windowSeconds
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
      windows: [{ id: "weekly", label: "Weekly", used_pct: 45, remaining_pct: 55, window_seconds: 604800, resets_at: "2026-12-10T07:26:38Z" }],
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
assertEqual(parsed?.providers[0]?.windows[0]?.remainingPct, 55);
assertEqual(parsed?.providers[0]?.windows[0]?.windowSeconds, 604800);
assertEqual(parsed?.providers[1]?.windows[0]?.usedPct, 17.6);
assertEqual(parsed?.providers[1]?.windows[0]?.remainingPct, 82.4);
assertEqual(parsed?.providers[1]?.windows[0]?.windowSeconds, 18000);
assertEqual(parsed?.providers[1]?.windows[1]?.usedPct, 100);
assertEqual(parsed?.providers[1]?.windows[1]?.remainingPct, 0);

// 2. Ordering, tone, and pill summary (default remaining vs opt-in used vs pinned vs stale)
const ordered = orderUsageProviders(parsed!.providers, ["cursor", "codex"]);
assertDeepEqual(ordered.map((p) => p.id), ["cursor", "codex", "antigravity"]);

const peakRemaining = computePillSummary(parsed!.providers, { hiddenIds: [], order: [], summaryMode: "peak" });
assertEqual(peakRemaining.label, "0%");
assertEqual(peakRemaining.tone, "high");

const peakUsed = computePillSummary(parsed!.providers, { hiddenIds: [], order: [], summaryMode: "peak", displayMode: "used" });
assertEqual(peakUsed.label, "100%");
assertEqual(peakUsed.tone, "high");

const pinnedRemaining = computePillSummary(parsed!.providers, { hiddenIds: [], order: [], summaryMode: "codex" });
assertEqual(pinnedRemaining.label, "Codex 55%");
assertEqual(pinnedRemaining.tone, "ok");
assertEqual(pinnedRemaining.pinnedProviderId, "codex");

const pinnedLong = computePillSummary(parsed!.providers, { hiddenIds: [], order: [], summaryMode: "antigravity" });
assertEqual(pinnedLong.label, "Antigravity 0%");
assertEqual(pinnedLong.pinnedProviderId, "antigravity");
assertEqual(formatPillProviderName("VeryLongProviderName"), "VeryLongPro\u2026");

const pinnedUsed = computePillSummary(parsed!.providers, { hiddenIds: [], order: [], summaryMode: "codex", displayMode: "used" });
assertEqual(pinnedUsed.label, "Codex 45%");
assertEqual(pinnedUsed.tone, "ok");

const allHidden = computePillSummary(parsed!.providers, { hiddenIds: ["codex", "antigravity", "cursor"], order: [], summaryMode: "peak" });
assertEqual(allHidden.label, "Quota");
assertEqual(allHidden.tone, "muted");
assertEqual(allHidden.pct, undefined);

// Fresh provider wins over a tighter stale provider in default summary mode
const freshVsStale = computePillSummary([
  { id: "stale-tight", label: "Old", status: "ok", stale: true, reason: "awaiting_refresh", windows: [{ id: "w", label: "Weekly", usedPct: 88, remainingPct: 12 }] },
  { id: "fresh-mid", label: "Fresh", status: "ok", stale: false, windows: [{ id: "w", label: "Weekly", usedPct: 54, remainingPct: 46 }] },
], { hiddenIds: [], order: [], summaryMode: "peak" });
assertEqual(freshVsStale.label, "46%");
assertEqual(freshVsStale.tone, "ok");

// Falls back to stale provider cleanly when all providers are stale
const allStale = computePillSummary([
  { id: "stale-tight", label: "Old", status: "ok", stale: true, reason: "rate_limited", windows: [{ id: "w", label: "Weekly", usedPct: 88, remainingPct: 12 }] },
], { hiddenIds: [], order: [], summaryMode: "peak" });
assertEqual(allStale.label, "12%");
assertEqual(allStale.tone, "muted");

assertEqual(usageTone(69.9), "ok");
assertEqual(usageTone(70), "warn");
assertEqual(usageTone(89.9), "warn");
assertEqual(usageTone(90), "high");
assertEqual(formatPct(45.6), "46%");

// 3. Pace marker math (remaining & used modes, ahead vs behind vs on_pace)
const baseNow = Date.parse("2026-12-04T12:00:00Z");
// 84h remaining out of 168h weekly window => 50% time remaining => expected 50% left
const halfWeekReset = new Date(baseNow + 84 * 3600 * 1000).toISOString();
const behindPace = computeWindowPace(
  { id: "weekly-scoped", label: "Model Weekly", usedPct: 88, remainingPct: 12, windowSeconds: 604800, resetsAt: halfWeekReset },
  "remaining",
  baseNow,
);
assertEqual(behindPace?.markerPct, 50);
assertEqual(behindPace?.expectedRemainingPct, 50);
assertEqual(behindPace?.deltaPct, -38);
assertEqual(behindPace?.status, "behind");

const aheadPace = computeWindowPace(
  { id: "weekly", label: "Weekly", usedPct: 30, remainingPct: 70, windowSeconds: 604800, resetsAt: halfWeekReset },
  "remaining",
  baseNow,
);
assertEqual(aheadPace?.markerPct, 50);
assertEqual(aheadPace?.deltaPct, 20);
assertEqual(aheadPace?.status, "ahead");

const usedModePace = computeWindowPace(
  { id: "session", label: "5h", usedPct: 75, remainingPct: 25, resetsAt: new Date(baseNow + 2.5 * 3600 * 1000).toISOString() },
  "used",
  baseNow,
);
assertEqual(usedModePace?.markerPct, 50);
assertEqual(usedModePace?.status, "behind");
assertEqual(inferWindowSeconds(undefined, "custom", "Quota"), undefined);
assertEqual(inferWindowSeconds(undefined, "custom-15h", "Burst 15h"), undefined, "15h must not match 5h");

// Provider literally named "peak" does not collide with automatic lowest-remaining mode.
const peakProvider = [{
  id: "peak",
  label: "Peak",
  status: "ok" as const,
  stale: false,
  windows: [{ id: "weekly", label: "Weekly", usedPct: 30, remainingPct: 70 }],
}];
const autoWithPeakProvider = computePillSummary(peakProvider, { hiddenIds: [], order: [], summaryMode: "peak", pinnedProviderId: "" });
assertEqual(autoWithPeakProvider.label, "70%");
assertEqual(autoWithPeakProvider.pinnedProviderId, undefined);
const pinnedPeakProvider = computePillSummary(peakProvider, { hiddenIds: [], order: [], summaryMode: "peak", pinnedProviderId: "peak" });
assertEqual(pinnedPeakProvider.label, "Peak 70%");
assertEqual(pinnedPeakProvider.pinnedProviderId, "peak");

// 4. Countdown and relative age formatting
const nowMs = Date.parse("2026-12-04T08:00:00Z");
assertEqual(formatResetCountdown("2026-12-04T09:35:00Z", undefined, nowMs), "1h 35m");
assertEqual(formatResetCountdown("2026-12-07T11:00:00Z", undefined, nowMs), "3d 3h");
assertEqual(formatResetCountdown("2026-12-04T07:59:00Z", undefined, nowMs), "resets soon");
assertEqual(formatRelativeAge("2026-12-04T07:56:00Z", nowMs), "4m ago");
assertEqual(formatRelativeAge("2026-12-04T07:59:40Z", nowMs), "just now");

// 5. Local preferences storage round-trip and defensive parsing
const map = new Map<string, string>();
const memStorage: Pick<Storage, "getItem" | "setItem" | "removeItem"> = {
  getItem: (k) => map.get(k) ?? null,
  setItem: (k, v) => { map.set(k, v); },
  removeItem: (k) => { map.delete(k); },
};
writeUsageGaugePrefs(memStorage, { hiddenIds: ["cursor"], order: ["codex", "antigravity"], summaryMode: "codex", pinnedProviderId: "codex", displayMode: "used" });
assertDeepEqual(readUsageGaugePrefs(memStorage), { hiddenIds: ["cursor"], order: ["codex", "antigravity"], summaryMode: "codex", pinnedProviderId: "codex", displayMode: "used" });
map.set(USAGE_GAUGE_STORAGE_KEY, "{broken json");
assertDeepEqual(readUsageGaugePrefs(memStorage), { hiddenIds: [], order: [], summaryMode: "peak", pinnedProviderId: "", displayMode: "remaining" });

console.log("USAGE_GAUGE_UNIT_PASS");
