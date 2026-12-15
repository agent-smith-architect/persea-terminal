import "./usage_gauge.css";
import { boundedFetch } from "./bounded_fetch";

export type UsageWindowRole = "primary_weekly" | "primary_session" | "secondary";

export type UsageWindow = Readonly<{
  id: string;
  label: string;
  group?: string;
  role?: UsageWindowRole;
  usedPct: number;
  remainingPct: number;
  windowSeconds?: number;
  resetsAt?: string;
  resetsIn?: string;
}>;

export type UsageDisplayMode = "remaining" | "used";
export type UsageWindowPolicy = "weekly" | "limiting";

export type UsagePaceInfo = Readonly<{
  /** Expected bar position (0..100) for uniform burn across the window. */
  markerPct: number;
  /** Expected remaining % at steady burn (0..100). */
  expectedRemainingPct: number;
  /** Signed difference `remainingPct - expectedRemainingPct` (negative = burning faster than steady pace). */
  deltaPct: number;
  status: "behind" | "on_pace" | "ahead";
}>;

export type UsageProviderStatus = "ok" | "unauthenticated" | "unavailable" | "error";

export type UsageProvider = Readonly<{
  id: string;
  label: string;
  status: UsageProviderStatus;
  plan?: string;
  updatedAt?: string;
  stale: boolean;
  limitReached?: boolean;
  reason?: string;
  windows: readonly UsageWindow[];
}>;

export type UsageSnapshot = Readonly<{
  enabled: boolean;
  generatedAt?: string;
  providers: readonly UsageProvider[];
}>;

export type UsageGaugePrefs = Readonly<{
  hiddenIds: readonly string[];
  order: readonly string[];
  /** Legacy field (`"peak"` = auto, otherwise a provider id). Superseded by `pinnedProviderId` when set. */
  summaryMode: string;
  /** Explicit pinned provider ID (`""` = automatic lowest remaining; supports even a provider named `"peak"`). */
  pinnedProviderId?: string;
  /** Display remaining quota (default) or consumed quota. */
  displayMode?: UsageDisplayMode;
  /** Header pill window selection: main weekly (default) or weekly vs 5h/daily when tighter. */
  windowPolicy?: UsageWindowPolicy;
}>;

export const USAGE_GAUGE_STORAGE_KEY = "persea-usage-gauge-prefs-v1";
const POLL_INTERVAL_MS = 120_000;
const OPEN_STALE_REFRESH_MS = 30_000;
const SVG_NS = "http://www.w3.org/2000/svg";
let widgetSerial = 0;

const DEFAULT_PREFS: UsageGaugePrefs = Object.freeze({
  hiddenIds: Object.freeze([]),
  order: Object.freeze([]),
  summaryMode: "peak",
  pinnedProviderId: "",
  displayMode: "remaining",
  windowPolicy: "weekly",
});

const TOKEN_5H_RE = /(?:^|[^a-z0-9])5h(?:[^a-z0-9]|$)/;
const TOKEN_7D_RE = /(?:^|[^a-z0-9])(?:weekly|7d|7[- ]?days?)(?:[^a-z0-9]|$)/;
const TOKEN_24H_RE = /(?:^|[^a-z0-9])(?:daily|24h|24\s*hr|1d|1[- ]?day)(?:[^a-z0-9]|$)/;
const TOKEN_30D_RE = /(?:^|[^a-z0-9])(?:monthly|30d|30[- ]?days?)(?:[^a-z0-9]|$)/;

function isSafeId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(value);
}

export function requestedPinIdFromPrefs(prefs: UsageGaugePrefs): string | undefined {
  if (prefs.pinnedProviderId !== undefined) {
    return isSafeId(prefs.pinnedProviderId) ? prefs.pinnedProviderId : undefined;
  }
  return prefs.summaryMode !== "peak" && isSafeId(prefs.summaryMode) ? prefs.summaryMode : undefined;
}

export function inferWindowSeconds(explicit: unknown, id: string, label: string): number | undefined {
  if (typeof explicit === "number" && Number.isFinite(explicit) && explicit >= 300 && explicit <= 31_622_400) {
    return Math.round(explicit);
  }
  const lowId = id.trim().toLowerCase();
  const combined = `${lowId} ${label.trim().toLowerCase()}`;
  if (TOKEN_7D_RE.test(combined)) return 7 * 24 * 3600;
  if (TOKEN_30D_RE.test(combined)) return 30 * 24 * 3600;
  if (TOKEN_24H_RE.test(combined)) return 24 * 3600;
  if (TOKEN_5H_RE.test(combined) || lowId === "session") return 5 * 3600;
  return undefined;
}

export function computeWindowPace(
  win: Pick<UsageWindow, "usedPct" | "remainingPct" | "resetsAt" | "windowSeconds" | "id" | "label">,
  displayMode: UsageDisplayMode = "remaining",
  nowMs = Date.now(),
): UsagePaceInfo | undefined {
  if (!win.resetsAt) return undefined;
  const durationSec = inferWindowSeconds(win.windowSeconds, win.id, win.label);
  if (!durationSec) return undefined;
  const resetMs = Date.parse(win.resetsAt);
  if (!Number.isFinite(resetMs)) return undefined;
  const durationMs = durationSec * 1000;
  const timeLeftMs = resetMs - nowMs;
  if (timeLeftMs <= 0 || timeLeftMs > durationMs * 1.05) return undefined;
  const timeLeftFrac = Math.max(0, Math.min(1, timeLeftMs / durationMs));
  const expectedRemainingPct = Math.round(timeLeftFrac * 1000) / 10;
  const expectedUsedPct = Math.round((1 - timeLeftFrac) * 1000) / 10;
  const remaining = Number.isFinite(win.remainingPct) ? win.remainingPct : Math.max(0, Math.min(100, 100 - win.usedPct));
  const deltaPct = Math.round((remaining - expectedRemainingPct) * 10) / 10;
  const status: UsagePaceInfo["status"] = deltaPct <= -3 ? "behind" : deltaPct >= 3 ? "ahead" : "on_pace";
  const markerPct = displayMode === "remaining" ? expectedRemainingPct : expectedUsedPct;
  return Object.freeze({ markerPct, expectedRemainingPct, deltaPct, status });
}

export function readUsageGaugePrefs(storage: Pick<Storage, "getItem"> | undefined): UsageGaugePrefs {
  if (!storage) return DEFAULT_PREFS;
  let raw: string | null;
  try { raw = storage.getItem(USAGE_GAUGE_STORAGE_KEY); } catch { return DEFAULT_PREFS; }
  if (!raw) return DEFAULT_PREFS;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return DEFAULT_PREFS; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return DEFAULT_PREFS;
  const obj = parsed as Record<string, unknown>;
  const hiddenIds = Array.isArray(obj.hiddenIds)
    ? Array.from(new Set(obj.hiddenIds.filter(isSafeId))).slice(0, 32)
    : [];
  const order = Array.isArray(obj.order)
    ? Array.from(new Set(obj.order.filter(isSafeId))).slice(0, 32)
    : [];
  const summaryMode = obj.summaryMode === "peak" || isSafeId(obj.summaryMode) ? obj.summaryMode : "peak";
  const pinnedProviderId = obj.pinnedProviderId === ""
    ? ""
    : isSafeId(obj.pinnedProviderId)
      ? obj.pinnedProviderId
      : (summaryMode !== "peak" ? summaryMode : "");
  const displayMode: UsageDisplayMode = obj.displayMode === "used" ? "used" : "remaining";
  const windowPolicy: UsageWindowPolicy = obj.windowPolicy === "limiting" ? "limiting" : "weekly";
  return Object.freeze({
    hiddenIds: Object.freeze(hiddenIds),
    order: Object.freeze(order),
    summaryMode,
    pinnedProviderId,
    displayMode,
    windowPolicy,
  });
}

export function writeUsageGaugePrefs(storage: Pick<Storage, "setItem" | "removeItem"> | undefined, prefs: UsageGaugePrefs): void {
  if (!storage) return;
  const pinned = requestedPinIdFromPrefs(prefs) ?? "";
  try {
    storage.setItem(USAGE_GAUGE_STORAGE_KEY, JSON.stringify({
      hiddenIds: prefs.hiddenIds,
      order: prefs.order,
      summaryMode: pinned || "peak",
      pinnedProviderId: pinned,
      displayMode: prefs.displayMode === "used" ? "used" : "remaining",
      windowPolicy: prefs.windowPolicy === "limiting" ? "limiting" : "weekly",
    }));
  } catch { /* degrade cleanly when storage is unavailable */ }
}

export function parseUsageSnapshot(raw: unknown): UsageSnapshot | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.enabled !== "boolean") return undefined;
  const rawProviders = Array.isArray(obj.providers) ? obj.providers : [];
  const providers: UsageProvider[] = [];
  for (const item of rawProviders) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (!isSafeId(rec.id)) continue;
    const label = typeof rec.label === "string" && rec.label.trim() ? rec.label.trim().slice(0, 32) : rec.id;
    const rawStatus = rec.status;
    const status: UsageProviderStatus = rawStatus === "ok" || rawStatus === "unauthenticated" || rawStatus === "unavailable" || rawStatus === "error"
      ? rawStatus
      : "error";
    const windows: UsageWindow[] = [];
    if (Array.isArray(rec.windows)) {
      for (const w of rec.windows) {
        if (!w || typeof w !== "object" || Array.isArray(w)) continue;
        const wRec = w as Record<string, unknown>;
        if (typeof wRec.used_pct !== "number" || !Number.isFinite(wRec.used_pct)) continue;
        const clamped = Math.max(0, Math.min(100, Math.round(wRec.used_pct * 10) / 10));
        const remainingPct = typeof wRec.remaining_pct === "number" && Number.isFinite(wRec.remaining_pct)
          ? Math.max(0, Math.min(100, Math.round(wRec.remaining_pct * 10) / 10))
          : Math.max(0, Math.min(100, Math.round((100 - clamped) * 10) / 10));
        const winId = typeof wRec.id === "string" && wRec.id ? wRec.id.slice(0, 32) : "window";
        const winLabel = typeof wRec.label === "string" && wRec.label.trim() ? wRec.label.trim().slice(0, 40) : "Quota";
        const winSeconds = inferWindowSeconds(wRec.window_seconds, winId, winLabel);
        const rawRole = wRec.role;
        const role: UsageWindowRole | undefined = rawRole === "primary_weekly" || rawRole === "primary_session" || rawRole === "secondary"
          ? rawRole
          : undefined;
        windows.push(Object.freeze({
          id: winId,
          label: winLabel,
          ...(typeof wRec.group === "string" && wRec.group.trim() ? { group: wRec.group.trim().slice(0, 40) } : {}),
          ...(role ? { role } : {}),
          usedPct: clamped,
          remainingPct,
          ...(winSeconds !== undefined ? { windowSeconds: winSeconds } : {}),
          ...(typeof wRec.resets_at === "string" && wRec.resets_at.trim() ? { resetsAt: wRec.resets_at.trim() } : {}),
          ...(typeof wRec.resets_in === "string" && wRec.resets_in.trim() ? { resetsIn: wRec.resets_in.trim().slice(0, 24) } : {}),
        }));
      }
    }
    providers.push(Object.freeze({
      id: rec.id,
      label,
      status,
      ...(typeof rec.plan === "string" && rec.plan.trim() ? { plan: rec.plan.trim().slice(0, 24) } : {}),
      ...(typeof rec.updated_at === "string" && rec.updated_at.trim() ? { updatedAt: rec.updated_at.trim() } : {}),
      stale: rec.stale === true,
      ...(rec.limit_reached === true ? { limitReached: true } : {}),
      ...(typeof rec.reason === "string" && rec.reason.trim() ? { reason: rec.reason.trim().slice(0, 32) } : {}),
      windows: Object.freeze(windows),
    }));
  }
  return Object.freeze({
    enabled: obj.enabled,
    ...(typeof obj.generated_at === "string" ? { generatedAt: obj.generated_at } : {}),
    providers: Object.freeze(providers),
  });
}

export function orderUsageProviders(providers: readonly UsageProvider[], order: readonly string[]): readonly UsageProvider[] {
  const rank = new Map<string, number>();
  order.forEach((id, index) => rank.set(id, index));
  return Object.freeze([...providers].sort((a, b) => {
    const ra = rank.get(a.id);
    const rb = rank.get(b.id);
    if (ra !== undefined && rb !== undefined) return ra - rb;
    if (ra !== undefined) return -1;
    if (rb !== undefined) return 1;
    return a.label.localeCompare(b.label);
  }));
}

export function usageTone(pct: number): "ok" | "warn" | "high" {
  if (pct >= 90) return "high";
  if (pct >= 70) return "warn";
  return "ok";
}

export function formatPct(pct: number): string {
  const rounded = Math.round(pct);
  return `${Math.max(0, Math.min(100, rounded))}%`;
}

export function formatResetCountdown(resetsAt: string | undefined, fallbackResetsIn: string | undefined, nowMs = Date.now()): string {
  if (resetsAt) {
    const targetMs = Date.parse(resetsAt);
    if (Number.isFinite(targetMs)) {
      const diffSec = Math.floor((targetMs - nowMs) / 1000);
      if (diffSec <= 0) return "resets soon";
      const days = Math.floor(diffSec / 86400);
      const hours = Math.floor((diffSec % 86400) / 3600);
      const mins = Math.floor((diffSec % 3600) / 60);
      if (days > 0) return `${days}d ${hours}h`;
      if (hours > 0) return `${hours}h ${String(mins).padStart(2, "0")}m`;
      return `${Math.max(1, mins)}m`;
    }
  }
  return fallbackResetsIn || "";
}

export function formatRelativeAge(iso: string | undefined, nowMs = Date.now()): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return "just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function staleReasonCopy(reason: string | undefined): string {
  switch (reason) {
    case "awaiting_refresh": return "awaiting refresh";
    case "rate_limited": return "rate limited";
    case "refresh_failed": return "refresh failed";
    case "network": return "offline";
    default: return "";
  }
}

function statusCopy(provider: UsageProvider): string {
  if (provider.status === "unauthenticated") {
    return provider.reason === "session_expired" ? "Session expired" : "Not signed in";
  }
  if (provider.status === "unavailable") {
    return provider.reason === "cli_not_found" ? "CLI unavailable" : "Unavailable";
  }
  if (provider.reason === "rate_limited") return "Rate limited";
  if (provider.reason === "awaiting_refresh") return "Awaiting refresh";
  if (provider.reason === "refresh_failed") return "Refresh failed";
  if (provider.reason === "network") return "Offline";
  return "Unavailable";
}

export type PillSummary = Readonly<{
  label: string;
  providerName?: string;
  pctText?: string;
  windowTag?: string;
  pct?: number;
  tone: "ok" | "warn" | "high" | "muted";
  ariaLabel: string;
  pinnedProviderId?: string;
  requestedPinId?: string;
}>;

export function formatPillProviderName(label: string): string {
  const trimmed = label.trim();
  const chars = Array.from(trimmed);
  if (chars.length <= 12) return trimmed;
  return `${chars.slice(0, 11).join("").trimEnd()}\u2026`;
}

export function formatShortWindowTag(win: Pick<UsageWindow, "id" | "label" | "windowSeconds">): string {
  if (typeof win.windowSeconds === "number" && Number.isFinite(win.windowSeconds) && win.windowSeconds > 0) {
    if (win.windowSeconds === 5 * 3600) return "5h";
    if (win.windowSeconds === 24 * 3600) return "24h";
  }
  const combined = `${win.id} ${win.label}`.toLowerCase();
  if (!TOKEN_7D_RE.test(combined) && !TOKEN_30D_RE.test(combined)) {
    if (TOKEN_24H_RE.test(combined)) return "24h";
    if (TOKEN_5H_RE.test(combined)) return "5h";
  }
  const inferred = inferWindowSeconds(win.windowSeconds, win.id, win.label);
  if (inferred === 24 * 3600) return "24h";
  if (inferred === 5 * 3600 || win.id === "session") return "5h";
  return "short";
}

function isLegacySecondaryPool(win: UsageWindow): boolean {
  const id = win.id.toLowerCase();
  if (id.startsWith("3p-") || id.startsWith("weekly-")) return true;
  const label = win.label.toLowerCase();
  return label.includes("claude/gpt") || label.includes("fable") || label.includes("sonnet") || label.includes("opus");
}

export function selectProviderSummaryWindow(
  provider: UsageProvider,
  policy: UsageWindowPolicy = "weekly",
): Readonly<{ window: UsageWindow; isShortWindow: boolean; shortWindowExhaustedKind?: string }> | undefined {
  if (provider.status !== "ok" || provider.windows.length === 0) return undefined;
  const hasExplicitRoles = provider.windows.some((w) => w.role !== undefined);
  let primaryWeekly: UsageWindow | undefined;
  let primarySession: UsageWindow | undefined;
  if (hasExplicitRoles) {
    primaryWeekly = provider.windows.find((w) => w.role === "primary_weekly");
    primarySession = provider.windows.find((w) => w.role === "primary_session");
    // Secondary pools never participate in header summary selection.
    if (!primaryWeekly && !primarySession) return undefined;
  } else {
    const primaryCandidates = provider.windows.filter((w) => !isLegacySecondaryPool(w));
    if (primaryCandidates.length === 0) return undefined;
    primaryWeekly = primaryCandidates.find((w) => w.id === "weekly" || w.id === "gemini-weekly")
      ?? primaryCandidates.find((w) => inferWindowSeconds(w.windowSeconds, w.id, w.label) === 7 * 24 * 3600);
    primarySession = primaryCandidates.find((w) => w.id === "session" || w.id === "gemini-5h")
      ?? primaryCandidates.find((w) => {
        const sec = inferWindowSeconds(w.windowSeconds, w.id, w.label);
        return sec === 5 * 3600 || sec === 24 * 3600;
      });
    if (!primaryWeekly && !primarySession) {
      const tightest = primaryCandidates.reduce((best, cur) => (cur.usedPct > best.usedPct ? cur : best), primaryCandidates[0]!);
      return Object.freeze({ window: tightest, isShortWindow: false });
    }
  }
  if (policy === "limiting") {
    if (primaryWeekly && primarySession) {
      // Strictly tighter short window wins; ties stay on weekly.
      if (primarySession.usedPct > primaryWeekly.usedPct) {
        return Object.freeze({ window: primarySession, isShortWindow: true });
      }
      return Object.freeze({ window: primaryWeekly, isShortWindow: false });
    }
    if (primaryWeekly) return Object.freeze({ window: primaryWeekly, isShortWindow: false });
    return primarySession ? Object.freeze({ window: primarySession, isShortWindow: true }) : undefined;
  }
  if (primaryWeekly) {
    const shortExhausted = Boolean(
      primarySession && (primarySession.usedPct >= 100 || primarySession.remainingPct <= 0),
    );
    return Object.freeze({
      window: primaryWeekly,
      isShortWindow: false,
      ...(shortExhausted && primarySession
        ? { shortWindowExhaustedKind: formatShortWindowTag(primarySession) }
        : {}),
    });
  }
  return primarySession ? Object.freeze({ window: primarySession, isShortWindow: true }) : undefined;
}

export function computePillSummary(providers: readonly UsageProvider[], prefs: UsageGaugePrefs): PillSummary {
  const displayMode: UsageDisplayMode = prefs.displayMode === "used" ? "used" : "remaining";
  const windowPolicy: UsageWindowPolicy = prefs.windowPolicy === "limiting" ? "limiting" : "weekly";
  const requestedPinId = requestedPinIdFromPrefs(prefs);
  const hidden = new Set(prefs.hiddenIds);
  const visible = orderUsageProviders(providers, prefs.order).filter((p) => !hidden.has(p.id));
  const okWithWindows = visible.filter((p) => p.status === "ok" && p.windows.length > 0);
  if (okWithWindows.length === 0) {
    return Object.freeze({
      label: "Quota",
      tone: "muted",
      ...(requestedPinId ? { requestedPinId } : {}),
      ariaLabel: "Agent quota — no active readings. Open usage details",
    });
  }

  const shownPct = (win: UsageWindow): number =>
    displayMode === "remaining"
      ? (Number.isFinite(win.remainingPct) ? win.remainingPct : Math.max(0, Math.min(100, Math.round((100 - win.usedPct) * 10) / 10)))
      : win.usedPct;
  const word = displayMode === "remaining" ? "remaining" : "used";
  const formatExhaustedShortTag = (kind: string): string =>
    `${kind} ${displayMode === "used" ? "100%" : "0%"}`;

  if (requestedPinId) {
    const pinned = okWithWindows.find((p) => p.id === requestedPinId);
    if (pinned) {
      const picked = selectProviderSummaryWindow(pinned, windowPolicy);
      const short = formatPillProviderName(pinned.label);
      if (!picked) {
        return Object.freeze({
          label: `${short} \u2014`,
          providerName: short,
          pctText: "\u2014",
          tone: "muted",
          pinnedProviderId: pinned.id,
          requestedPinId,
          ariaLabel: `Agent quota — ${pinned.label} primary quota unavailable. Open usage details`,
        });
      }
      const top = picked.window;
      const pct = shownPct(top);
      const pctText = formatPct(pct);
      const exhaustedTag = picked.shortWindowExhaustedKind
        ? formatExhaustedShortTag(picked.shortWindowExhaustedKind)
        : undefined;
      const windowTag = picked.isShortWindow
        ? formatShortWindowTag(top)
        : exhaustedTag;
      const tone = pinned.stale
        ? "muted"
        : exhaustedTag
          ? "high"
          : usageTone(top.usedPct);
      const label = windowTag ? `${short} ${pctText} ${windowTag}` : `${short} ${pctText}`;
      const exhaustedNote = exhaustedTag ? ` (${exhaustedTag} limit reached)` : "";
      return Object.freeze({
        label,
        providerName: short,
        pctText,
        ...(windowTag ? { windowTag } : {}),
        pct,
        tone,
        pinnedProviderId: pinned.id,
        requestedPinId,
        ariaLabel: `Agent quota — ${pinned.label} ${top.label} ${pctText} ${word}${exhaustedNote}${pinned.stale ? " (stale)" : ""}. Open usage details`,
      });
    }
  }

  const primaryCandidates = okWithWindows
    .map((provider) => {
      const picked = selectProviderSummaryWindow(provider, windowPolicy);
      return picked ? { provider, picked } : undefined;
    })
    .filter((item): item is { provider: UsageProvider; picked: Readonly<{ window: UsageWindow; isShortWindow: boolean; shortWindowExhaustedKind?: string }> } => item !== undefined);

  if (primaryCandidates.length === 0) {
    return Object.freeze({
      label: "Quota",
      tone: "muted",
      ...(requestedPinId ? { requestedPinId } : {}),
      ariaLabel: "Agent quota — no primary readings available. Open usage details",
    });
  }

  const freshPool = primaryCandidates.filter((c) => !c.provider.stale);
  const candidates = freshPool.length > 0 ? freshPool : primaryCandidates;
  let best = candidates[0]!;
  for (const candidate of candidates.slice(1)) {
    if (candidate.picked.window.usedPct > best.picked.window.usedPct) {
      best = candidate;
    }
  }
  const exhaustedCandidate = windowPolicy === "weekly"
    ? (best.picked.shortWindowExhaustedKind !== undefined
      ? best
      : candidates.find((c) => c.picked.shortWindowExhaustedKind !== undefined))
    : undefined;
  const bestProvider = best.provider;
  const bestWindow = best.picked.window;
  const pct = shownPct(bestWindow);
  const pctText = formatPct(pct);
  const effectiveExhaustedKind = exhaustedCandidate?.picked.shortWindowExhaustedKind;
  const exhaustedTag = effectiveExhaustedKind
    ? formatExhaustedShortTag(effectiveExhaustedKind)
    : undefined;
  const windowTag = best.picked.isShortWindow
    ? formatShortWindowTag(bestWindow)
    : exhaustedTag;
  const tone = bestProvider.stale
    ? "muted"
    : exhaustedTag
      ? "high"
      : usageTone(bestWindow.usedPct);
  const exhaustedNote = exhaustedTag && exhaustedCandidate
    ? exhaustedCandidate.provider.id !== bestProvider.id
      ? ` (${exhaustedCandidate.provider.label} ${exhaustedTag} limit reached)`
      : ` (${exhaustedTag} limit reached)`
    : "";
  const prefix = displayMode === "remaining" ? "lowest" : "highest";
  return Object.freeze({
    label: windowTag ? `${pctText} ${windowTag}` : pctText,
    pctText,
    ...(windowTag ? { windowTag } : {}),
    pct,
    tone,
    ...(requestedPinId ? { requestedPinId } : {}),
    ariaLabel: `Agent quota — ${prefix} ${bestProvider.label} ${bestWindow.label} ${pctText} ${word}${exhaustedNote}${bestProvider.stale ? " (stale)" : ""}. Open usage details`,
  });
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function createPinIconSvg(filled: boolean): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "persea-usage-pin-svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "12");
  svg.setAttribute("height", "12");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  if (filled) {
    path.setAttribute("d", "M9.8 1.7a1 1 0 0 1 1.4 0l3.1 3.1a1 1 0 0 1-.2 1.6l-2.3 1.2-.8 2.8a.9.9 0 0 1-1.5.4L7.4 8.7 3.2 13a.75.75 0 0 1-1.06-1.06L6.3 7.6 4.2 5.5a.9.9 0 0 1 .4-1.5l2.8-.8 1.2-2.3a1 1 0 0 1 1.2-.2Z");
    path.setAttribute("fill", "currentColor");
  } else {
    path.setAttribute("d", "M10.2 2.4 13.6 5.8l-2 1.1-.8 2.7-1.6-1.6-1.6-1.6 2.7-.8 1.1-2Zm-3.1 6.5-4 4");
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.4");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
  }
  svg.append(path);
  return svg;
}

export type UsageGaugeWidgetOptions = Readonly<{
  variant: "dashboard" | "workspace";
  win?: Window;
  fetch?: typeof boundedFetch;
  onLayoutChanged?: () => void;
}>;

/**
 * Minimalistic, provider-agnostic agent usage gauge pill + top-layer popover.
 * Uses native `popover="auto"` and CSS Anchor Positioning (progressively
 * enhanced with clean fixed fallback when anchor positioning is absent) plus
 * native `<progress>` bars so zero inline styles are ever emitted (CSP-safe).
 */
export class UsageGaugeWidget {
  readonly element: HTMLDivElement;
  readonly trigger: HTMLButtonElement;
  readonly popover: HTMLElement;

  private readonly win: Window;
  private readonly fetchImpl: typeof boundedFetch;
  private readonly meter: HTMLProgressElement;
  private readonly pillLabel: HTMLSpanElement;
  private readonly subtitle: HTMLSpanElement;
  private readonly autoBtn: HTMLButtonElement;
  private readonly refreshBtn: HTMLButtonElement;
  private readonly customizeBtn: HTMLButtonElement;
  private readonly body: HTMLDivElement;
  private readonly nativePopover: boolean;

  private snapshot?: UsageSnapshot;
  private prefs: UsageGaugePrefs;
  private customizing = false;
  private loading = false;
  private lastFetchAt = 0;
  private disposed = false;
  private fallbackOpen = false;
  private pollTimer?: number;
  private readonly cleanup: Array<() => void> = [];

  constructor(private readonly options: UsageGaugeWidgetOptions) {
    const win = options.win ?? window;
    this.win = win;
    this.fetchImpl = options.fetch ?? boundedFetch;
    this.prefs = readUsageGaugePrefs(this.storage());
    this.nativePopover = typeof HTMLElement !== "undefined" && Object.hasOwn(HTMLElement.prototype, "popover");

    const id = `persea-usage-popover-${++widgetSerial}`;
    const wrapper = el("div", `persea-usage-gauge persea-usage-gauge--${options.variant}`);

    const trigger = el("button", "persea-usage-pill");
    trigger.type = "button";
    trigger.dataset.usageTone = "muted";
    trigger.setAttribute("aria-expanded", "false");
    trigger.setAttribute("aria-controls", id);
    if (this.nativePopover) {
      trigger.setAttribute("popovertarget", id);
    }

    const meter = document.createElement("progress");
    meter.className = "persea-usage-pill__meter";
    meter.max = 100;
    meter.value = 0;
    meter.setAttribute("aria-hidden", "true");

    const pillLabel = el("span", "persea-usage-pill__label", "Quota");
    trigger.append(meter, pillLabel);

    const popover = el("section", "persea-usage-popover");
    popover.id = id;
    popover.tabIndex = -1;
    popover.setAttribute("aria-label", "Agent usage");
    if (this.nativePopover) {
      popover.setAttribute("popover", "auto");
    } else {
      popover.hidden = true;
    }

    const head = el("header", "persea-usage-popover__head");
    const titleGroup = el("div", "persea-usage-popover__titles");
    const heading = el("h2", "persea-usage-popover__title", "Agent usage");
    const subtitle = el("span", "persea-usage-popover__sub", "Loading…");
    titleGroup.append(heading, subtitle);

    const headActions = el("div", "persea-usage-popover__actions");
    const autoBtn = el("button", "persea-usage-popover__auto-btn", "Auto");
    autoBtn.type = "button";
    autoBtn.hidden = true;
    autoBtn.title = "Switch header pill back to lowest remaining across all agents";
    autoBtn.setAttribute("aria-label", "Switch header pill to automatic lowest remaining");

    const refreshBtn = el("button", "persea-usage-popover__icon-btn", "↻");
    refreshBtn.type = "button";
    refreshBtn.title = "Refresh usage";
    refreshBtn.setAttribute("aria-label", "Refresh agent usage");

    const customizeBtn = el("button", "persea-usage-popover__icon-btn", "⚙");
    customizeBtn.type = "button";
    customizeBtn.title = "Customize visible agents";
    customizeBtn.setAttribute("aria-label", "Customize visible agents");
    customizeBtn.setAttribute("aria-pressed", "false");

    headActions.append(autoBtn, refreshBtn, customizeBtn);
    head.append(titleGroup, headActions);

    const body = el("div", "persea-usage-popover__body");
    popover.append(head, body);
    wrapper.append(trigger, popover);

    this.element = wrapper;
    this.trigger = trigger;
    this.popover = popover;
    this.meter = meter;
    this.pillLabel = pillLabel;
    this.subtitle = subtitle;
    this.autoBtn = autoBtn;
    this.refreshBtn = refreshBtn;
    this.customizeBtn = customizeBtn;
    this.body = body;

    const onAutoClick = (event: MouseEvent) => {
      if (this.disposed) return;
      event.stopPropagation();
      this.patchPrefs({ summaryMode: "peak", pinnedProviderId: "" });
      // Auto button hides immediately on click; keep keyboard focus inside popover.
      this.popover.focus({ preventScroll: true });
    };
    const onRefreshClick = (event: MouseEvent) => {
      if (!event.isTrusted || this.disposed) return;
      event.stopPropagation();
      void this.refresh(true);
    };
    const onCustomizeClick = (event: MouseEvent) => {
      if (!event.isTrusted || this.disposed) return;
      event.stopPropagation();
      this.customizing = !this.customizing;
      this.customizeBtn.setAttribute("aria-pressed", String(this.customizing));
      this.renderBody();
    };
    autoBtn.addEventListener("click", onAutoClick);
    refreshBtn.addEventListener("click", onRefreshClick);
    customizeBtn.addEventListener("click", onCustomizeClick);
    this.cleanup.push(
      () => autoBtn.removeEventListener("click", onAutoClick),
      () => refreshBtn.removeEventListener("click", onRefreshClick),
      () => customizeBtn.removeEventListener("click", onCustomizeClick),
    );

    if (this.nativePopover) {
      const onToggle = (event: Event) => {
        const nextOpen = (event as Event & { newState?: string }).newState === "open";
        this.trigger.setAttribute("aria-expanded", String(nextOpen));
        if (nextOpen) {
          this.renderBody();
          const active = this.win.document.activeElement;
          if (!active || !this.element.contains(active)) {
            this.popover.focus({ preventScroll: true });
          }
          if (Date.now() - this.lastFetchAt >= OPEN_STALE_REFRESH_MS) {
            void this.refresh(false);
          }
        } else {
          this.customizing = false;
          this.customizeBtn.setAttribute("aria-pressed", "false");
        }
      };
      popover.addEventListener("toggle", onToggle);
      this.cleanup.push(() => popover.removeEventListener("toggle", onToggle));
    } else {
      const onTriggerClick = (event: MouseEvent) => {
        if (!event.isTrusted || this.disposed) return;
        event.stopPropagation();
        this.setFallbackOpen(!this.fallbackOpen);
      };
      const onDocPointerDown = (event: PointerEvent) => {
        if (!this.fallbackOpen) return;
        const target = event.target;
        if (target instanceof Node && (this.popover.contains(target) || this.trigger.contains(target))) return;
        this.setFallbackOpen(false);
      };
      const onKeyDown = (event: KeyboardEvent) => {
        if (this.fallbackOpen && event.key === "Escape") {
          event.stopPropagation();
          this.setFallbackOpen(false);
          this.trigger.focus({ preventScroll: true });
        }
      };
      trigger.addEventListener("click", onTriggerClick);
      win.document.addEventListener("pointerdown", onDocPointerDown, true);
      win.document.addEventListener("keydown", onKeyDown, true);
      this.cleanup.push(
        () => trigger.removeEventListener("click", onTriggerClick),
        () => win.document.removeEventListener("pointerdown", onDocPointerDown, true),
        () => win.document.removeEventListener("keydown", onKeyDown, true),
      );
    }

    const onVisibility = () => {
      if (!this.disposed && win.document.visibilityState === "visible" && Date.now() - this.lastFetchAt >= POLL_INTERVAL_MS) {
        void this.refresh(false);
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (this.disposed) return;
      if (event.key !== null && event.key !== USAGE_GAUGE_STORAGE_KEY) return;
      this.prefs = readUsageGaugePrefs(this.storage());
      this.render();
      this.options.onLayoutChanged?.();
    };
    win.document.addEventListener("visibilitychange", onVisibility);
    win.addEventListener("storage", onStorage);
    this.cleanup.push(
      () => win.document.removeEventListener("visibilitychange", onVisibility),
      () => win.removeEventListener("storage", onStorage),
    );

    this.pollTimer = win.setInterval(() => {
      if (!this.disposed && win.document.visibilityState === "visible") {
        void this.refresh(false);
      }
    }, POLL_INTERVAL_MS);

    this.render();
    void this.refresh(false);
  }

  private storage(): Storage | undefined {
    try { return this.win.localStorage; } catch { return undefined; }
  }

  private setFallbackOpen(open: boolean): void {
    this.fallbackOpen = open;
    this.popover.hidden = !open;
    this.trigger.setAttribute("aria-expanded", String(open));
    if (open) {
      this.renderBody();
      const active = this.win.document.activeElement;
      if (!active || !this.element.contains(active)) {
        this.popover.focus({ preventScroll: true });
      }
      if (Date.now() - this.lastFetchAt >= OPEN_STALE_REFRESH_MS) {
        void this.refresh(false);
      }
    } else {
      this.customizing = false;
      this.customizeBtn.setAttribute("aria-pressed", "false");
    }
  }

  isOpen(): boolean {
    if (this.disposed) return false;
    if (this.nativePopover) {
      try { return this.popover.matches(":popover-open"); } catch { return false; }
    }
    return this.fallbackOpen;
  }

  async refresh(manual: boolean): Promise<void> {
    if (this.disposed || this.loading) return;
    this.loading = true;
    this.refreshBtn.disabled = true;
    if (manual) this.subtitle.textContent = "Refreshing…";
    try {
      const resp = await this.fetchImpl("/api/usage", {
        method: "GET",
        cache: "no-store",
        credentials: "same-origin",
      });
      if (this.disposed || !resp.ok) return;
      const body: unknown = await resp.json();
      const parsed = parseUsageSnapshot(body);
      if (!parsed) return;
      this.snapshot = parsed;
      this.lastFetchAt = Date.now();
      this.render();
      this.options.onLayoutChanged?.();
    } catch {
      if (!this.disposed && !this.snapshot) {
        this.subtitle.textContent = "Unavailable";
      }
    } finally {
      this.loading = false;
      if (!this.disposed) this.refreshBtn.disabled = false;
    }
  }

  private patchPrefs(patch: Partial<UsageGaugePrefs>): void {
    const latest = readUsageGaugePrefs(this.storage());
    const next = Object.freeze({ ...latest, ...patch });
    this.prefs = next;
    writeUsageGaugePrefs(this.storage(), next);
    this.render();
    this.options.onLayoutChanged?.();
  }

  private render(): void {
    const snap = this.snapshot;
    if (snap && !snap.enabled) {
      this.element.hidden = true;
      return;
    }
    this.element.hidden = false;
    const providers = snap?.providers ?? [];
    const summary = computePillSummary(providers, this.prefs);
    this.trigger.dataset.usageTone = summary.tone;
    if (summary.pinnedProviderId) {
      this.trigger.dataset.usagePinned = summary.pinnedProviderId;
    } else {
      delete this.trigger.dataset.usagePinned;
    }
    this.autoBtn.hidden = !summary.requestedPinId || this.customizing;
    this.trigger.setAttribute("aria-label", summary.ariaLabel);
    this.trigger.title = summary.ariaLabel;
    if (summary.providerName && summary.pctText) {
      const parts: HTMLElement[] = [
        el("span", "persea-usage-pill__name", summary.providerName),
        el("span", "persea-usage-pill__pct", ` ${summary.pctText}`),
      ];
      if (summary.windowTag) {
        parts.push(el("span", "persea-usage-pill__win", ` ${summary.windowTag}`));
      }
      this.pillLabel.replaceChildren(...parts);
    } else if (summary.pctText && summary.windowTag) {
      this.pillLabel.replaceChildren(
        el("span", "persea-usage-pill__pct", summary.pctText),
        el("span", "persea-usage-pill__win", ` ${summary.windowTag}`),
      );
    } else {
      this.pillLabel.textContent = summary.label;
    }
    this.meter.hidden = summary.pct === undefined;
    if (summary.pct !== undefined) {
      this.meter.value = summary.pct;
    }
    this.renderBody();
  }

  private captureFocusInsideBody(): { pinProvider?: string; configKey?: string; hadFocus: boolean } {
    const active = this.win.document.activeElement;
    if (!(active instanceof HTMLElement) || !this.body.contains(active)) {
      return { hadFocus: false };
    }
    const pinProvider = active.dataset.usagePinProvider;
    const configKey = active.dataset.usageFocusKey;
    return { hadFocus: true, ...(pinProvider ? { pinProvider } : {}), ...(configKey ? { configKey } : {}) };
  }

  private restoreFocusInsideBody(saved: { pinProvider?: string; configKey?: string; hadFocus: boolean }): void {
    if (!saved.hadFocus || !this.isOpen()) return;
    if (saved.pinProvider) {
      const target = this.body.querySelector<HTMLElement>(
        `[data-usage-pin-provider="${CSS.escape(saved.pinProvider)}"]`,
      );
      if (target) { target.focus({ preventScroll: true }); return; }
    }
    if (saved.configKey) {
      const target = this.body.querySelector<HTMLElement>(
        `[data-usage-focus-key="${CSS.escape(saved.configKey)}"]`,
      );
      if (target) { target.focus({ preventScroll: true }); return; }
    }
    this.popover.focus({ preventScroll: true });
  }

  private renderBody(): void {
    const savedFocus = this.captureFocusInsideBody();
    const snap = this.snapshot;
    if (!snap) {
      this.subtitle.textContent = this.loading ? "Loading…" : "Unavailable";
      this.body.replaceChildren(el("p", "persea-usage-empty", this.loading ? "Checking agent usage…" : "Usage data unavailable right now."));
      this.restoreFocusInsideBody(savedFocus);
      return;
    }

    const ordered = orderUsageProviders(snap.providers, this.prefs.order);
    const freshest = ordered
      .map((p) => p.updatedAt)
      .filter((ts): ts is string => Boolean(ts))
      .sort()
      .at(-1);
    this.subtitle.textContent = freshest ? `Updated ${formatRelativeAge(freshest)}` : "No recent snapshots";

    if (this.customizing) {
      this.autoBtn.hidden = true;
      this.renderCustomize(ordered);
      this.restoreFocusInsideBody(savedFocus);
      return;
    }

    const requestedPinId = requestedPinIdFromPrefs(this.prefs);
    const hidden = new Set(this.prefs.hiddenIds);
    const visible = ordered.filter((p) => !hidden.has(p.id));
    const activePinnedId = requestedPinId && visible.some((p) => p.id === requestedPinId && p.status === "ok" && p.windows.length > 0)
      ? requestedPinId
      : undefined;
    // Keep Auto visible even when a saved pin is temporarily hidden/unavailable so the operator can clear it in 1 click.
    this.autoBtn.hidden = !requestedPinId;
    this.autoBtn.title = requestedPinId && !activePinnedId
      ? `Clear inactive pin (${requestedPinId}) and use automatic lowest remaining`
      : "Switch header pill back to lowest remaining across all agents";
    if (visible.length === 0) {
      const msg = ordered.length === 0
        ? "No agent usage snapshots found yet."
        : "All agents are hidden. Open ⚙ to choose which agents to show.";
      this.body.replaceChildren(el("p", "persea-usage-empty", msg));
      this.restoreFocusInsideBody(savedFocus);
      return;
    }

    const rows: HTMLElement[] = [];
    const nowMs = Date.now();
    for (const provider of visible) {
      const canPin = provider.status === "ok" && provider.windows.length > 0;
      const isPinned = canPin && activePinnedId === provider.id;
      const card = el("div", "persea-usage-card");
      card.dataset.usageProvider = provider.id;
      card.dataset.usageStatus = provider.status;
      if (provider.stale) card.dataset.usageStale = "true";
      if (isPinned) card.dataset.usagePinned = "true";

      const nameWrap = el("span", "persea-usage-card__name-wrap");
      nameWrap.append(el("span", "persea-usage-card__name", provider.label));
      if (provider.plan) {
        nameWrap.append(el("span", "persea-usage-card__plan", provider.plan));
      }

      const rightWrap = el("span", "persea-usage-card__head-right");
      if (!provider.stale && provider.updatedAt) {
        rightWrap.append(el("span", "persea-usage-card__age", formatRelativeAge(provider.updatedAt, nowMs)));
      }

      if (canPin) {
        const pinBadge = el("span", "persea-usage-card__pin");
        pinBadge.append(createPinIconSvg(isPinned));
        pinBadge.append(el("span", "persea-usage-card__pin-label", isPinned ? "Pinned" : "Pin"));
        rightWrap.append(pinBadge);

        const headBtn = el("button", "persea-usage-card__head persea-usage-card__head--pin");
        headBtn.type = "button";
        headBtn.dataset.usagePinProvider = provider.id;
        headBtn.setAttribute("aria-pressed", String(isPinned));
        headBtn.title = isPinned
          ? `${provider.label} is pinned to the header pill — click to return to automatic`
          : `Show ${provider.label} in the header pill`;
        headBtn.setAttribute(
          "aria-label",
          isPinned
            ? `Unpin ${provider.label} from header pill`
            : `Pin ${provider.label} to header pill`,
        );
        headBtn.append(nameWrap, rightWrap);
        headBtn.addEventListener("click", (event) => {
          if (this.disposed) return;
          event.stopPropagation();
          const currentPin = requestedPinIdFromPrefs(this.prefs);
          const nextPin = currentPin === provider.id ? "" : provider.id;
          this.patchPrefs({ summaryMode: nextPin || "peak", pinnedProviderId: nextPin });
          const nextBtn = this.body.querySelector<HTMLButtonElement>(
            `.persea-usage-card__head--pin[data-usage-pin-provider="${CSS.escape(provider.id)}"]`,
          );
          nextBtn?.focus({ preventScroll: true });
        });
        card.append(headBtn);
      } else {
        const top = el("div", "persea-usage-card__head");
        top.append(nameWrap, rightWrap);
        card.append(top);
      }

      if (provider.stale) {
        const parts = ["stale"];
        if (provider.updatedAt) {
          const age = formatRelativeAge(provider.updatedAt, nowMs);
          if (age) parts.push(age);
        }
        const note = staleReasonCopy(provider.reason);
        if (note) parts.push(note);
        card.append(el("div", "persea-usage-card__stale-row", parts.join(" · ")));
      }

      if (provider.status !== "ok" || provider.windows.length === 0) {
        card.append(el("p", "persea-usage-card__status", statusCopy(provider)));
      } else {
        const list = el("div", "persea-usage-windows");
        const displayMode: UsageDisplayMode = this.prefs.displayMode === "used" ? "used" : "remaining";
        const hasRoles = provider.windows.some((w) => w.role !== undefined);
        const primaryWindows = hasRoles
          ? [
              ...provider.windows.filter((w) => w.role === "primary_weekly"),
              ...provider.windows.filter((w) => w.role === "primary_session"),
            ]
          : [...provider.windows];
        const secondaryWindows = hasRoles
          ? provider.windows.filter((w) => w.role === "secondary")
          : [];

        const renderWindowRow = (win: UsageWindow): HTMLElement => {
          const shownPct = displayMode === "remaining" ? win.remainingPct : win.usedPct;
          const suffix = displayMode === "remaining" ? " left" : " used";
          const pace = !provider.stale ? computeWindowPace(win, displayMode, nowMs) : undefined;
          const item = el("div", "persea-usage-win");
          const meta = el("div", "persea-usage-win__meta");
          meta.append(el("span", "persea-usage-win__label", win.label));
          const right = el("span", "persea-usage-win__values");
          right.append(el("strong", "persea-usage-win__pct", `${formatPct(shownPct)}${suffix}`));
          if (pace && Math.abs(pace.deltaPct) >= 3) {
            const signedDelta = Math.round(displayMode === "remaining" ? pace.deltaPct : -pace.deltaPct);
            const deltaText = signedDelta > 0 ? `+${signedDelta}%` : `${signedDelta}%`;
            const expectedVal = displayMode === "remaining" ? pace.expectedRemainingPct : (100 - pace.expectedRemainingPct);
            const metricWord = displayMode === "remaining" ? "left" : "used";
            const paceTag = el("span", "persea-usage-win__pace", ` ${deltaText}`);
            paceTag.dataset.paceStatus = pace.status;
            paceTag.title = pace.status === "behind"
              ? `Burning faster than steady pace (${formatPct(shownPct)} ${metricWord} vs ${formatPct(expectedVal)} expected)`
              : `Reserve vs steady pace (${formatPct(shownPct)} ${metricWord} vs ${formatPct(expectedVal)} expected)`;
            right.append(paceTag);
          }
          const resetText = formatResetCountdown(win.resetsAt, win.resetsIn, nowMs);
          if (resetText) {
            right.append(el("span", "persea-usage-win__reset", ` · ${resetText}`));
          }
          meta.append(right);

          const track = el("div", "persea-usage-win__track");
          const bar = document.createElement("progress");
          bar.className = "persea-usage-win__bar";
          bar.dataset.usageTone = provider.stale ? "muted" : usageTone(win.usedPct);
          bar.max = 100;
          bar.value = shownPct;
          bar.setAttribute(
            "aria-label",
            `${provider.label} ${win.label}: ${formatPct(shownPct)} ${displayMode === "remaining" ? "remaining" : "used"}`,
          );
          track.append(bar);

          if (pace) {
            // Strict-CSP-safe pace tick line (SVG geometry attributes need zero inline CSS).
            const svg = document.createElementNS(SVG_NS, "svg");
            svg.setAttribute("class", "persea-usage-pace-svg");
            svg.setAttribute("viewBox", "0 0 100 12");
            svg.setAttribute("preserveAspectRatio", "none");
            svg.setAttribute("aria-hidden", "true");
            const line = document.createElementNS(SVG_NS, "line");
            line.setAttribute("class", "persea-usage-pace-line");
            line.setAttribute("x1", String(pace.markerPct));
            line.setAttribute("x2", String(pace.markerPct));
            line.setAttribute("y1", "0");
            line.setAttribute("y2", "12");
            line.setAttribute("data-pace-status", pace.status);
            svg.append(line);
            track.append(svg);
            track.dataset.paceStatus = pace.status;
            const expectedVal = displayMode === "remaining" ? pace.expectedRemainingPct : (100 - pace.expectedRemainingPct);
            const metricWord = displayMode === "remaining" ? "left" : "used";
            const signedDelta = Math.round(displayMode === "remaining" ? pace.deltaPct : -pace.deltaPct);
            const signedStr = signedDelta > 0 ? `+${signedDelta}%` : `${signedDelta}%`;
            track.title = pace.status === "behind"
              ? `Pace marker: ${formatPct(expectedVal)} expected ${metricWord} · ${formatPct(shownPct)} actual (${signedStr} vs steady pace)`
              : pace.status === "ahead"
                ? `Pace marker: ${formatPct(expectedVal)} expected ${metricWord} · ${formatPct(shownPct)} actual (${signedStr} reserve)`
                : `On steady pace (${formatPct(expectedVal)} expected ${metricWord})`;
          }

          item.append(meta, track);
          return item;
        };

        for (const win of primaryWindows) {
          list.append(renderWindowRow(win));
        }
        if (primaryWindows.length === 0) {
          list.append(el("p", "persea-usage-card__status", "No primary quota window"));
        }
        if (secondaryWindows.length > 0) {
          const otherBox = el("div", "persea-usage-other");
          const suffix = displayMode === "remaining" ? " left" : " used";
          const otherHead = el("div", "persea-usage-other__head", "Other model pools");
          otherBox.append(otherHead);
          for (const win of secondaryWindows) {
            const shownPct = displayMode === "remaining" ? win.remainingPct : win.usedPct;
            const row = el("div", "persea-usage-other__row");
            row.append(el("span", "persea-usage-other__label", win.label));
            const vals = el("span", "persea-usage-other__vals");
            const pctEl = el("span", "persea-usage-other__pct", `${formatPct(shownPct)}${suffix}`);
            pctEl.dataset.usageTone = provider.stale ? "muted" : usageTone(win.usedPct);
            vals.append(pctEl);
            const resetText = formatResetCountdown(win.resetsAt, win.resetsIn, nowMs);
            if (resetText) {
              vals.append(el("span", "persea-usage-other__reset", ` · ${resetText}`));
            }
            row.append(vals);
            otherBox.append(row);
          }
          list.append(otherBox);
        }
        card.append(list);
      }
      rows.push(card);
    }
    this.body.replaceChildren(...rows);
    this.restoreFocusInsideBody(savedFocus);
  }

  private renderCustomize(ordered: readonly UsageProvider[]): void {
    const wrap = el("div", "persea-usage-config");
    const requestedPinId = requestedPinIdFromPrefs(this.prefs);
    const hidden = new Set(this.prefs.hiddenIds);

    const modeField = el("label", "persea-usage-config__field");
    modeField.append(el("span", "persea-usage-config__label", "Header pill"));
    const select = document.createElement("select");
    select.className = "persea-usage-config__select";
    select.dataset.usageFocusKey = "header-pill";
    const peakOpt = document.createElement("option");
    peakOpt.value = "";
    peakOpt.textContent = (this.prefs.displayMode ?? "remaining") === "remaining" ? "Lowest remaining" : "Highest usage";
    select.append(peakOpt);
    let matchedSaved = false;
    for (const p of ordered) {
      const opt = document.createElement("option");
      opt.value = p.id;
      const isHidden = hidden.has(p.id);
      opt.textContent = isHidden ? `Pin ${p.label} (hidden)` : `Pin ${p.label}`;
      if (requestedPinId === p.id) matchedSaved = true;
      select.append(opt);
    }
    if (requestedPinId && !matchedSaved) {
      const inactiveOpt = document.createElement("option");
      inactiveOpt.value = requestedPinId;
      inactiveOpt.textContent = `Pin ${requestedPinId} (unavailable)`;
      select.append(inactiveOpt);
    }
    select.value = requestedPinId ?? "";
    select.addEventListener("change", () => {
      const nextPin = select.value;
      this.patchPrefs({ summaryMode: nextPin || "peak", pinnedProviderId: nextPin });
    });
    modeField.append(select);
    wrap.append(modeField);

    const policyField = el("label", "persea-usage-config__field");
    policyField.append(el("span", "persea-usage-config__label", "Quota window"));
    const policySelect = document.createElement("select");
    policySelect.className = "persea-usage-config__select persea-usage-config__policy";
    policySelect.dataset.usageFocusKey = "window-policy";
    const weeklyOpt = document.createElement("option");
    weeklyOpt.value = "weekly";
    weeklyOpt.textContent = "Main weekly";
    const limitingOpt = document.createElement("option");
    limitingOpt.value = "limiting";
    limitingOpt.textContent = "Weekly (or 5h/daily if lower)";
    policySelect.append(weeklyOpt, limitingOpt);
    policySelect.value = this.prefs.windowPolicy === "limiting" ? "limiting" : "weekly";
    policySelect.addEventListener("change", () => {
      const nextPolicy: UsageWindowPolicy = policySelect.value === "limiting" ? "limiting" : "weekly";
      this.patchPrefs({ windowPolicy: nextPolicy });
    });
    policyField.append(policySelect);
    wrap.append(policyField);

    const displayField = el("label", "persea-usage-config__field");
    displayField.append(el("span", "persea-usage-config__label", "Display"));
    const displaySelect = document.createElement("select");
    displaySelect.className = "persea-usage-config__select persea-usage-config__display";
    displaySelect.dataset.usageFocusKey = "display-mode";
    const remOpt = document.createElement("option");
    remOpt.value = "remaining";
    remOpt.textContent = "Quota remaining";
    const usedOpt = document.createElement("option");
    usedOpt.value = "used";
    usedOpt.textContent = "Quota used";
    displaySelect.append(remOpt, usedOpt);
    displaySelect.value = this.prefs.displayMode === "used" ? "used" : "remaining";
    displaySelect.addEventListener("change", () => {
      const nextMode: UsageDisplayMode = displaySelect.value === "used" ? "used" : "remaining";
      this.patchPrefs({ displayMode: nextMode });
    });
    displayField.append(displaySelect);
    wrap.append(displayField);

    const list = el("div", "persea-usage-config__list");
    const currentOrder = ordered.map((p) => p.id);
    ordered.forEach((p, idx) => {
      const row = el("div", "persea-usage-config__row");
      const checkLabel = el("label", "persea-usage-config__check");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = !hidden.has(p.id);
      box.dataset.usageFocusKey = `vis-${p.id}`;
      box.addEventListener("change", () => {
        const latest = readUsageGaugePrefs(this.storage());
        const nextHidden = new Set(latest.hiddenIds);
        if (box.checked) nextHidden.delete(p.id);
        else nextHidden.add(p.id);
        this.patchPrefs({ hiddenIds: Object.freeze([...nextHidden]) });
      });
      checkLabel.append(box, el("span", undefined, p.label));

      const moveWrap = el("div", "persea-usage-config__move");
      const move = (delta: -1 | 1) => {
        const swapIdx = idx + delta;
        if (swapIdx < 0 || swapIdx >= currentOrder.length) return;
        const nextOrder = [...currentOrder];
        const tmp = nextOrder[idx]!;
        nextOrder[idx] = nextOrder[swapIdx]!;
        nextOrder[swapIdx] = tmp;
        this.patchPrefs({ order: Object.freeze(nextOrder) });
      };
      const upBtn = el("button", "persea-usage-config__move-btn", "↑");
      upBtn.type = "button";
      upBtn.disabled = idx === 0;
      upBtn.dataset.usageFocusKey = `up-${p.id}`;
      upBtn.setAttribute("aria-label", `Move ${p.label} up`);
      upBtn.addEventListener("click", () => move(-1));
      const downBtn = el("button", "persea-usage-config__move-btn", "↓");
      downBtn.type = "button";
      downBtn.disabled = idx === ordered.length - 1;
      downBtn.dataset.usageFocusKey = `down-${p.id}`;
      downBtn.setAttribute("aria-label", `Move ${p.label} down`);
      downBtn.addEventListener("click", () => move(1));
      moveWrap.append(upBtn, downBtn);

      row.append(checkLabel, moveWrap);
      list.append(row);
    });
    wrap.append(list);

    const footer = el("div", "persea-usage-config__footer");
    const resetBtn = el("button", "persea-usage-config__reset", "Reset defaults");
    resetBtn.type = "button";
    resetBtn.dataset.usageFocusKey = "reset";
    resetBtn.addEventListener("click", () => {
      this.patchPrefs(DEFAULT_PREFS);
    });
    const doneBtn = el("button", "persea-usage-config__done", "Done");
    doneBtn.type = "button";
    doneBtn.addEventListener("click", () => {
      this.customizing = false;
      this.customizeBtn.setAttribute("aria-pressed", "false");
      this.renderBody();
      this.customizeBtn.focus({ preventScroll: true });
    });
    footer.append(resetBtn, doneBtn);
    wrap.append(footer);
    this.body.replaceChildren(wrap);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.pollTimer !== undefined) {
      this.win.clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
    for (const fn of this.cleanup.splice(0)) fn();
    this.element.remove();
  }
}
