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
  selectProviderSummaryWindow,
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
writeUsageGaugePrefs(memStorage, { hiddenIds: ["cursor"], order: ["codex", "antigravity"], summaryMode: "codex", pinnedProviderId: "codex", displayMode: "used", windowPolicy: "limiting" });
assertDeepEqual(readUsageGaugePrefs(memStorage), { hiddenIds: ["cursor"], order: ["codex", "antigravity"], summaryMode: "codex", pinnedProviderId: "codex", displayMode: "used", windowPolicy: "limiting" });
map.set(USAGE_GAUGE_STORAGE_KEY, "{broken json");
assertDeepEqual(readUsageGaugePrefs(memStorage), { hiddenIds: [], order: [], summaryMode: "peak", pinnedProviderId: "", displayMode: "remaining", windowPolicy: "weekly" });

// 6. Primary weekly vs limiting window policy (Antigravity 3P secondary pool MUST NOT hijack primary Gemini Weekly!)
const liveLike = parseUsageSnapshot({
  enabled: true,
  providers: [
    {
      id: "antigravity",
      label: "Antigravity",
      status: "ok",
      stale: false,
      windows: [
        { id: "gemini-weekly", label: "Gemini Weekly", role: "primary_weekly", used_pct: 35.7, remaining_pct: 64.3, window_seconds: 604800 },
        { id: "gemini-5h", label: "Gemini 5h", role: "primary_session", used_pct: 9.4, remaining_pct: 90.6, window_seconds: 18000 },
        { id: "3p-weekly", label: "Claude/GPT Weekly", role: "secondary", used_pct: 100, remaining_pct: 0, window_seconds: 604800 },
        { id: "3p-5h", label: "Claude/GPT 5h", role: "secondary", used_pct: 0, remaining_pct: 100, window_seconds: 18000 },
      ],
    },
    {
      id: "claude",
      label: "Claude",
      status: "ok",
      stale: false,
      windows: [
        { id: "session", label: "5h", role: "primary_session", used_pct: 77, remaining_pct: 23, window_seconds: 18000 },
        { id: "weekly", label: "Weekly", role: "primary_weekly", used_pct: 8.1, remaining_pct: 91.9, window_seconds: 604800 },
        { id: "weekly-fable", label: "Fable Weekly", role: "secondary", used_pct: 99, remaining_pct: 1, window_seconds: 604800 },
      ],
    },
    {
      id: "codex",
      label: "Codex",
      status: "ok",
      stale: false,
      windows: [
        { id: "weekly", label: "Weekly", role: "primary_weekly", used_pct: 1, remaining_pct: 99, window_seconds: 604800 },
      ],
    },
    {
      id: "sideonly",
      label: "SideOnly",
      status: "ok",
      stale: false,
      windows: [
        { id: "3p-weekly", label: "3P Weekly", role: "secondary", used_pct: 95, remaining_pct: 5, window_seconds: 604800 },
      ],
    },
  ],
})!;

// Default ("weekly"): pinned Antigravity shows 64% (Gemini Weekly), NOT 0% (Claude/GPT Weekly)!
const agyWeekly = computePillSummary(liveLike.providers, { hiddenIds: [], order: [], summaryMode: "antigravity", pinnedProviderId: "antigravity", windowPolicy: "weekly" });
assertEqual(agyWeekly.label, "Antigravity 64%");
assertEqual(agyWeekly.tone, "ok");

// Auto in "weekly" mode ignores secondary pools AND ignores tighter 5h session, picking Antigravity Gemini Weekly (64%)!
const autoWeekly = computePillSummary(liveLike.providers, { hiddenIds: [], order: [], summaryMode: "peak", pinnedProviderId: "", windowPolicy: "weekly" });
assertEqual(autoWeekly.label, "64%");
assertEqual(autoWeekly.tone, "ok");

// In "limiting" mode, Claude's 5h (23% left) beats Claude's Weekly (92% left) AND Antigravity's Weekly (64% left), tagged with "5h", still ignoring secondary Fable 1% and 3P 0%!
const claudeLimiting = computePillSummary(liveLike.providers, { hiddenIds: [], order: [], summaryMode: "claude", pinnedProviderId: "claude", windowPolicy: "limiting" });
assertEqual(claudeLimiting.label, "Claude 23% 5h");
assertEqual(claudeLimiting.windowTag, "5h");
assertEqual(claudeLimiting.tone, "warn");

const autoLimiting = computePillSummary(liveLike.providers, { hiddenIds: [], order: [], summaryMode: "peak", pinnedProviderId: "", windowPolicy: "limiting" });
assertEqual(autoLimiting.label, "23% 5h");
assertEqual(autoLimiting.windowTag, "5h");

// Secondary-only provider never substitutes a secondary pool when pinned
const sidePinned = computePillSummary(liveLike.providers, { hiddenIds: [], order: [], summaryMode: "sideonly", pinnedProviderId: "sideonly", windowPolicy: "weekly" });
assertEqual(sidePinned.label, "SideOnly \u2014");
assertEqual(sidePinned.tone, "muted");
assertEqual(sidePinned.pct, undefined);

// Session-only provider falls back cleanly to primary_session with 5h tag
const sessionOnlyPicked = selectProviderSummaryWindow({
  id: "s",
  label: "S",
  status: "ok",
  stale: false,
  windows: [{ id: "session", label: "5h", role: "primary_session", usedPct: 58, remainingPct: 42, windowSeconds: 18000 }],
}, "weekly");
assertEqual(sessionOnlyPicked?.window.id, "session");
assertEqual(sessionOnlyPicked?.isShortWindow, true);

// Daily window with id "session" MUST tag as "24h" (not "5h")
const dailySessionPill = computePillSummary([{
  id: "dailyprov",
  label: "DailyProv",
  status: "ok",
  stale: false,
  windows: [
    { id: "session", label: "Daily", role: "primary_session", usedPct: 82, remainingPct: 18, windowSeconds: 86400 },
    { id: "weekly", label: "Weekly", role: "primary_weekly", usedPct: 10, remainingPct: 90, windowSeconds: 604800 },
  ],
}], { hiddenIds: [], order: [], summaryMode: "dailyprov", pinnedProviderId: "dailyprov", windowPolicy: "limiting" });
assertEqual(dailySessionPill.label, "DailyProv 18% 24h");
assertEqual(dailySessionPill.windowTag, "24h");

// Exhausted 5h window (0% left) under "weekly" policy escalates tone to "high" and surfaces compact "5h 0%" tag
const exhaustedShortWeekly = computePillSummary([{
  id: "claude",
  label: "Claude",
  status: "ok",
  stale: false,
  windows: [
    { id: "session", label: "5h", role: "primary_session", usedPct: 100, remainingPct: 0, windowSeconds: 18000 },
    { id: "weekly", label: "Weekly", role: "primary_weekly", usedPct: 12, remainingPct: 88, windowSeconds: 604800 },
  ],
}], { hiddenIds: [], order: [], summaryMode: "claude", pinnedProviderId: "claude", windowPolicy: "weekly" });
assertEqual(exhaustedShortWeekly.tone, "high");
assertEqual(exhaustedShortWeekly.windowTag, "5h 0%");
assertEqual(exhaustedShortWeekly.label, "Claude 88% 5h 0%");
assertEqual(exhaustedShortWeekly.ariaLabel.includes("5h 0% limit reached"), true, `ariaLabel must mention exhausted short window: ${exhaustedShortWeekly.ariaLabel}`);

// Legacy role-less Antigravity snapshot still excludes 3P secondary pools
const legacyAgy = computePillSummary([{
  id: "antigravity",
  label: "Antigravity",
  status: "ok",
  stale: false,
  windows: [
    { id: "3p-weekly", label: "Claude/GPT Weekly", usedPct: 100, remainingPct: 0, windowSeconds: 604800 },
    { id: "gemini-weekly", label: "Gemini Weekly", usedPct: 30, remainingPct: 70, windowSeconds: 604800 },
  ],
}], { hiddenIds: [], order: [], summaryMode: "antigravity", pinnedProviderId: "antigravity", windowPolicy: "weekly" });
assertEqual(legacyAgy.label, "Antigravity 70%");

// Legacy role-less secondary-only snapshot MUST NOT produce a 0% primary pill
const legacySecondaryOnly = computePillSummary([{
  id: "antigravity",
  label: "Antigravity",
  status: "ok",
  stale: false,
  windows: [
    { id: "3p-weekly", label: "Claude/GPT Weekly", usedPct: 100, remainingPct: 0, windowSeconds: 604800 },
  ],
}], { hiddenIds: [], order: [], summaryMode: "antigravity", pinnedProviderId: "antigravity", windowPolicy: "weekly" });
assertEqual(legacySecondaryOnly.label, "Antigravity \u2014");
assertEqual(legacySecondaryOnly.pct, undefined);

// Daily session WITHOUT explicit windowSeconds must normalize to 86400 and tag "24h"
assertEqual(inferWindowSeconds(undefined, "session", "Daily"), 24 * 3600);
const dailyNoSecPill = computePillSummary([{
  id: "dailyprov",
  label: "DailyProv",
  status: "ok",
  stale: false,
  windows: [
    { id: "session", label: "Daily", role: "primary_session", usedPct: 80, remainingPct: 20 },
    { id: "weekly", label: "Weekly", role: "primary_weekly", usedPct: 10, remainingPct: 90, windowSeconds: 604800 },
  ],
}], { hiddenIds: [], order: [], summaryMode: "dailyprov", pinnedProviderId: "dailyprov", windowPolicy: "limiting" });
assertEqual(dailyNoSecPill.label, "DailyProv 20% 24h");

// "Quota used" display mode with exhausted 5h shows "5h 100%", NOT "5h 0%"
const exhaustedUsedMode = computePillSummary([{
  id: "claude",
  label: "Claude",
  status: "ok",
  stale: false,
  windows: [
    { id: "session", label: "5h", role: "primary_session", usedPct: 100, remainingPct: 0, windowSeconds: 18000 },
    { id: "weekly", label: "Weekly", role: "primary_weekly", usedPct: 20, remainingPct: 80, windowSeconds: 604800 },
  ],
}], { hiddenIds: [], order: [], summaryMode: "claude", pinnedProviderId: "claude", displayMode: "used", windowPolicy: "weekly" });
assertEqual(exhaustedUsedMode.label, "Claude 20% 5h 100%");
assertEqual(exhaustedUsedMode.tone, "high");

// Auto mode under "weekly" policy surfaces exhausted 5h even when another provider has lower weekly quota
const autoCrossProviderExhausted = computePillSummary([
  {
    id: "antigravity",
    label: "Antigravity",
    status: "ok",
    stale: false,
    windows: [
      { id: "gemini-weekly", label: "Gemini Weekly", role: "primary_weekly", usedPct: 55, remainingPct: 45, windowSeconds: 604800 },
      { id: "gemini-5h", label: "Gemini 5h", role: "primary_session", usedPct: 10, remainingPct: 90, windowSeconds: 18000 },
    ],
  },
  {
    id: "claude",
    label: "Claude",
    status: "ok",
    stale: false,
    windows: [
      { id: "session", label: "5h", role: "primary_session", usedPct: 100, remainingPct: 0, windowSeconds: 18000 },
      { id: "weekly", label: "Weekly", role: "primary_weekly", usedPct: 12, remainingPct: 88, windowSeconds: 604800 },
    ],
  },
], { hiddenIds: [], order: [], summaryMode: "peak", pinnedProviderId: "", windowPolicy: "weekly" });
assertEqual(autoCrossProviderExhausted.tone, "high");
assertEqual(autoCrossProviderExhausted.label, "45% 5h 0%");

// Auto mode with TWO exhausted providers attributes both provider name and window tag to the SAME candidate!
const autoDualExhausted = computePillSummary([
  {
    id: "dailyprov",
    label: "DailyProv",
    status: "ok",
    stale: false,
    windows: [
      { id: "session", label: "Daily", role: "primary_session", usedPct: 100, remainingPct: 0, windowSeconds: 86400 },
      { id: "weekly", label: "Weekly", role: "primary_weekly", usedPct: 20, remainingPct: 80, windowSeconds: 604800 },
    ],
  },
  {
    id: "claude",
    label: "Claude",
    status: "ok",
    stale: false,
    windows: [
      { id: "session", label: "5h", role: "primary_session", usedPct: 100, remainingPct: 0, windowSeconds: 18000 },
      { id: "weekly", label: "Weekly", role: "primary_weekly", usedPct: 50, remainingPct: 50, windowSeconds: 604800 },
    ],
  },
], { hiddenIds: [], order: [], summaryMode: "peak", pinnedProviderId: "", windowPolicy: "weekly" });
assertEqual(autoDualExhausted.label, "50% 5h 0%");
assertEqual(autoDualExhausted.ariaLabel.includes("DailyProv"), false, `must not attribute Claude's 5h to DailyProv: ${autoDualExhausted.ariaLabel}`);

// Multi-day "7-day" label without explicit windowSeconds MUST infer as 7d (weekly), NOT 24h!
assertEqual(inferWindowSeconds(undefined, "main", "7-day"), 7 * 24 * 3600);
const sevenDayPill = computePillSummary([{
  id: "custom7d",
  label: "Custom7d",
  status: "ok",
  stale: false,
  windows: [{ id: "main", label: "7-day", usedPct: 64, remainingPct: 36 }],
}], { hiddenIds: [], order: [], summaryMode: "custom7d", pinnedProviderId: "custom7d", windowPolicy: "weekly" });
assertEqual(sevenDayPill.label, "Custom7d 36%");

console.log("USAGE_GAUGE_UNIT_PASS");
