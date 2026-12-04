import "./usage_gauge.css";
import { boundedFetch } from "./bounded_fetch";

export type UsageWindow = Readonly<{
  id: string;
  label: string;
  group?: string;
  usedPct: number;
  remainingPct: number;
  windowSeconds?: number;
  resetsAt?: string;
  resetsIn?: string;
}>;

export type UsageDisplayMode = "remaining" | "used";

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
  /** `"peak"` shows the tightest quota across visible providers; otherwise a provider id. */
  summaryMode: string;
  /** Display remaining quota (default) or consumed quota. */
  displayMode?: UsageDisplayMode;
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
  displayMode: "remaining",
});

function isSafeId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(value);
}

export function inferWindowSeconds(explicit: unknown, id: string, label: string): number | undefined {
  if (typeof explicit === "number" && Number.isFinite(explicit) && explicit >= 300 && explicit <= 31_622_400) {
    return Math.round(explicit);
  }
  const lowId = id.trim().toLowerCase();
  const combined = `${lowId} ${label.trim().toLowerCase()}`;
  if (lowId === "session" || combined.includes("5h")) return 5 * 3600;
  if (combined.includes("weekly") || combined.includes("7d")) return 7 * 24 * 3600;
  if (combined.includes("daily") || combined.includes("24h")) return 24 * 3600;
  if (combined.includes("monthly") || combined.includes("30d")) return 30 * 24 * 3600;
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
  const displayMode: UsageDisplayMode = obj.displayMode === "used" ? "used" : "remaining";
  return Object.freeze({
    hiddenIds: Object.freeze(hiddenIds),
    order: Object.freeze(order),
    summaryMode,
    displayMode,
  });
}

export function writeUsageGaugePrefs(storage: Pick<Storage, "setItem" | "removeItem"> | undefined, prefs: UsageGaugePrefs): void {
  if (!storage) return;
  try {
    storage.setItem(USAGE_GAUGE_STORAGE_KEY, JSON.stringify({
      hiddenIds: prefs.hiddenIds,
      order: prefs.order,
      summaryMode: prefs.summaryMode,
      displayMode: prefs.displayMode === "used" ? "used" : "remaining",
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
        windows.push(Object.freeze({
          id: winId,
          label: winLabel,
          ...(typeof wRec.group === "string" && wRec.group.trim() ? { group: wRec.group.trim().slice(0, 40) } : {}),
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
  pct?: number;
  tone: "ok" | "warn" | "high" | "muted";
  ariaLabel: string;
}>;

export function computePillSummary(providers: readonly UsageProvider[], prefs: UsageGaugePrefs): PillSummary {
  const displayMode: UsageDisplayMode = prefs.displayMode === "used" ? "used" : "remaining";
  const hidden = new Set(prefs.hiddenIds);
  const visible = orderUsageProviders(providers, prefs.order).filter((p) => !hidden.has(p.id));
  const okWithWindows = visible.filter((p) => p.status === "ok" && p.windows.length > 0);
  if (okWithWindows.length === 0) {
    return Object.freeze({
      label: "Quota",
      tone: "muted",
      ariaLabel: "Agent quota — no active readings. Open usage details",
    });
  }

  // Tightest window = highest usedPct === lowest remainingPct.
  const tightestWindowOf = (p: UsageProvider): UsageWindow =>
    p.windows.reduce((best, cur) => (cur.usedPct > best.usedPct ? cur : best), p.windows[0]!);

  const shownPct = (win: UsageWindow): number =>
    displayMode === "remaining"
      ? (Number.isFinite(win.remainingPct) ? win.remainingPct : Math.max(0, Math.min(100, Math.round((100 - win.usedPct) * 10) / 10)))
      : win.usedPct;
  const word = displayMode === "remaining" ? "remaining" : "used";

  if (prefs.summaryMode !== "peak") {
    const pinned = okWithWindows.find((p) => p.id === prefs.summaryMode);
    if (pinned) {
      const top = tightestWindowOf(pinned);
      const pct = shownPct(top);
      const tone = pinned.stale ? "muted" : usageTone(top.usedPct);
      const short = pinned.label.length > 6 ? pinned.label.slice(0, 6) : pinned.label;
      return Object.freeze({
        label: `${short} ${formatPct(pct)}`,
        pct,
        tone,
        ariaLabel: `Agent quota — ${pinned.label} ${top.label} ${formatPct(pct)} ${word}${pinned.stale ? " (stale)" : ""}. Open usage details`,
      });
    }
  }

  const freshPool = okWithWindows.filter((p) => !p.stale);
  const candidates = freshPool.length > 0 ? freshPool : okWithWindows;
  let bestProvider = candidates[0]!;
  let bestWindow = tightestWindowOf(bestProvider);
  for (const candidate of candidates.slice(1)) {
    const win = tightestWindowOf(candidate);
    if (win.usedPct > bestWindow.usedPct) {
      bestProvider = candidate;
      bestWindow = win;
    }
  }
  const pct = shownPct(bestWindow);
  const tone = bestProvider.stale ? "muted" : usageTone(bestWindow.usedPct);
  const prefix = displayMode === "remaining" ? "lowest" : "highest";
  return Object.freeze({
    label: formatPct(pct),
    pct,
    tone,
    ariaLabel: `Agent quota — ${prefix} ${bestProvider.label} ${bestWindow.label} ${formatPct(pct)} ${word}${bestProvider.stale ? " (stale)" : ""}. Open usage details`,
  });
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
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
    const refreshBtn = el("button", "persea-usage-popover__icon-btn", "↻");
    refreshBtn.type = "button";
    refreshBtn.title = "Refresh usage";
    refreshBtn.setAttribute("aria-label", "Refresh agent usage");

    const customizeBtn = el("button", "persea-usage-popover__icon-btn", "⚙");
    customizeBtn.type = "button";
    customizeBtn.title = "Customize visible agents";
    customizeBtn.setAttribute("aria-label", "Customize visible agents");
    customizeBtn.setAttribute("aria-pressed", "false");

    headActions.append(refreshBtn, customizeBtn);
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
    this.refreshBtn = refreshBtn;
    this.customizeBtn = customizeBtn;
    this.body = body;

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
    refreshBtn.addEventListener("click", onRefreshClick);
    customizeBtn.addEventListener("click", onCustomizeClick);
    this.cleanup.push(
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
    win.document.addEventListener("visibilitychange", onVisibility);
    this.cleanup.push(() => win.document.removeEventListener("visibilitychange", onVisibility));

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

  private updatePrefs(next: UsageGaugePrefs): void {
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
    this.trigger.setAttribute("aria-label", summary.ariaLabel);
    this.trigger.title = summary.ariaLabel;
    this.pillLabel.textContent = summary.label;
    this.meter.hidden = summary.pct === undefined;
    if (summary.pct !== undefined) {
      this.meter.value = summary.pct;
    }
    this.renderBody();
  }

  private renderBody(): void {
    const snap = this.snapshot;
    if (!snap) {
      this.subtitle.textContent = this.loading ? "Loading…" : "Unavailable";
      this.body.replaceChildren(el("p", "persea-usage-empty", this.loading ? "Checking agent usage…" : "Usage data unavailable right now."));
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
      this.renderCustomize(ordered);
      return;
    }

    const hidden = new Set(this.prefs.hiddenIds);
    const visible = ordered.filter((p) => !hidden.has(p.id));
    if (visible.length === 0) {
      const msg = ordered.length === 0
        ? "No agent usage snapshots found yet."
        : "All agents are hidden. Open ⚙ to choose which agents to show.";
      this.body.replaceChildren(el("p", "persea-usage-empty", msg));
      return;
    }

    const rows: HTMLElement[] = [];
    const nowMs = Date.now();
    for (const provider of visible) {
      const card = el("div", "persea-usage-card");
      card.dataset.usageProvider = provider.id;
      card.dataset.usageStatus = provider.status;
      if (provider.stale) card.dataset.usageStale = "true";

      const top = el("div", "persea-usage-card__head");
      const nameWrap = el("div", "persea-usage-card__name-wrap");
      nameWrap.append(el("span", "persea-usage-card__name", provider.label));
      if (provider.plan) {
        nameWrap.append(el("span", "persea-usage-card__plan", provider.plan));
      }
      top.append(nameWrap);
      if (provider.stale) {
        const parts = ["stale"];
        if (provider.updatedAt) {
          const age = formatRelativeAge(provider.updatedAt, nowMs);
          if (age) parts.push(age);
        }
        const note = staleReasonCopy(provider.reason);
        if (note) parts.push(note);
        const staleTag = el("span", "persea-usage-card__stale", parts.join(" · "));
        top.append(staleTag);
      } else if (provider.updatedAt) {
        top.append(el("span", "persea-usage-card__age", formatRelativeAge(provider.updatedAt, nowMs)));
      }
      card.append(top);

      if (provider.status !== "ok" || provider.windows.length === 0) {
        card.append(el("p", "persea-usage-card__status", statusCopy(provider)));
      } else {
        const list = el("div", "persea-usage-windows");
        const displayMode: UsageDisplayMode = this.prefs.displayMode === "used" ? "used" : "remaining";
        for (const win of provider.windows) {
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
          list.append(item);
        }
        card.append(list);
      }
      rows.push(card);
    }
    this.body.replaceChildren(...rows);
  }

  private renderCustomize(ordered: readonly UsageProvider[]): void {
    const wrap = el("div", "persea-usage-config");

    const modeField = el("label", "persea-usage-config__field");
    modeField.append(el("span", "persea-usage-config__label", "Header pill"));
    const select = document.createElement("select");
    select.className = "persea-usage-config__select";
    const peakOpt = document.createElement("option");
    peakOpt.value = "peak";
    peakOpt.textContent = (this.prefs.displayMode ?? "remaining") === "remaining" ? "Lowest remaining" : "Highest usage";
    select.append(peakOpt);
    for (const p of ordered) {
      const opt = document.createElement("option");
      opt.value = p.id;
      opt.textContent = `Pin ${p.label}`;
      select.append(opt);
    }
    select.value = ordered.some((p) => p.id === this.prefs.summaryMode) ? this.prefs.summaryMode : "peak";
    select.addEventListener("change", () => {
      this.updatePrefs(Object.freeze({ ...this.prefs, summaryMode: select.value }));
    });
    modeField.append(select);
    wrap.append(modeField);

    const displayField = el("label", "persea-usage-config__field");
    displayField.append(el("span", "persea-usage-config__label", "Display"));
    const displaySelect = document.createElement("select");
    displaySelect.className = "persea-usage-config__select persea-usage-config__display";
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
      this.updatePrefs(Object.freeze({ ...this.prefs, displayMode: nextMode }));
    });
    displayField.append(displaySelect);
    wrap.append(displayField);

    const list = el("div", "persea-usage-config__list");
    const hidden = new Set(this.prefs.hiddenIds);
    const currentOrder = ordered.map((p) => p.id);
    ordered.forEach((p, idx) => {
      const row = el("div", "persea-usage-config__row");
      const checkLabel = el("label", "persea-usage-config__check");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = !hidden.has(p.id);
      box.addEventListener("change", () => {
        const nextHidden = new Set(this.prefs.hiddenIds);
        if (box.checked) nextHidden.delete(p.id);
        else nextHidden.add(p.id);
        this.updatePrefs(Object.freeze({ ...this.prefs, hiddenIds: Object.freeze([...nextHidden]) }));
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
        this.updatePrefs(Object.freeze({ ...this.prefs, order: Object.freeze(nextOrder) }));
        this.renderBody();
      };
      const upBtn = el("button", "persea-usage-config__move-btn", "↑");
      upBtn.type = "button";
      upBtn.disabled = idx === 0;
      upBtn.setAttribute("aria-label", `Move ${p.label} up`);
      upBtn.addEventListener("click", () => move(-1));
      const downBtn = el("button", "persea-usage-config__move-btn", "↓");
      downBtn.type = "button";
      downBtn.disabled = idx === ordered.length - 1;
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
    resetBtn.addEventListener("click", () => {
      this.updatePrefs(DEFAULT_PREFS);
      this.renderBody();
    });
    const doneBtn = el("button", "persea-usage-config__done", "Done");
    doneBtn.type = "button";
    doneBtn.addEventListener("click", () => {
      this.customizing = false;
      this.customizeBtn.setAttribute("aria-pressed", "false");
      this.renderBody();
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
