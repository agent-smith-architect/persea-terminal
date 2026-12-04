import { parseSafeHttpUrl } from "./terminal_links";

export type LinkAnchorRect = Readonly<{
  left: number;
  top: number;
  right: number;
  bottom: number;
}>;

export type LinkPresentation = Readonly<{
  url: string;
  label?: string;
  copyText?: string;
  kind?: "url" | "file";
}>;

export function isApplePlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform ?? navigator.platform ?? navigator.userAgent ?? "";
  return /mac|iphone|ipad|ipod/i.test(platform);
}

export function linkActivationModifierLabel(): string {
  return isApplePlatform() ? "\u2318" : "Ctrl";
}

export function isLinkActivationModifier(event: MouseEvent): boolean {
  if (event.altKey) return false;
  if (isApplePlatform()) return event.metaKey && !event.ctrlKey;
  return event.ctrlKey && !event.metaKey;
}

/**
 * Opens a validated HTTP(S) URL synchronously in a new tab with strict
 * `noopener,noreferrer` isolation so the terminal tab never navigates away and
 * the opened tab receives null `opener` and an empty referrer.
 */
export function openSafeExternalUrl(rawUrl: string): Window | null {
  const safe = parseSafeHttpUrl(rawUrl);
  if (!safe || typeof window === "undefined") return null;
  return window.open(safe, "_blank", "noopener,noreferrer");
}

/**
 * Copies text strictly to the device-local clipboard (never shared clips
 * storage, because terminal URLs or paths can embed private details).
 */
export async function copyTextDeviceLocal(text: string): Promise<boolean> {
  if (!text || typeof navigator === "undefined" || typeof navigator.clipboard?.writeText !== "function") {
    return false;
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Copies a validated URL strictly to the device-local clipboard. */
export async function copyUrlDeviceLocal(rawUrl: string): Promise<boolean> {
  const safe = parseSafeHttpUrl(rawUrl);
  return safe ? copyTextDeviceLocal(safe) : false;
}

export type TerminalLinkUIOptions = Readonly<{
  stage: HTMLElement;
  isClosed: () => boolean;
  onToast: (message: string) => void;
  onHideHover?: () => void;
  zoom?: () => number;
}>;

function normalizePresentation(input: string | LinkPresentation): Readonly<{
  url: string;
  label: string;
  copyText: string;
  kind: "url" | "file";
}> | undefined {
  const rawUrl = typeof input === "string" ? input : input.url;
  const safe = parseSafeHttpUrl(rawUrl);
  if (!safe) return undefined;
  const kind = typeof input === "string" ? "url" : (input.kind ?? "url");
  const label = typeof input === "string" ? safe : (input.label || safe);
  const copyText = typeof input === "string" ? safe : (input.copyText || safe);
  return Object.freeze({ url: safe, label, copyText, kind });
}

/**
 * Per-pane presentation controller for clickable terminal links:
 * - Floating hover tooltip showing full validated destination + modifier hint
 * - Compact out-of-flow touch action pill (Open/Preview in new tab / Copy locally / Dismiss)
 *
 * Mounted inside `.persea-unified-stage` out of grid flow so showing or hiding
 * never perturbs the viewport dimensions watched by ResizeObserver.
 */
export class TerminalLinkUI {
  readonly tooltip: HTMLDivElement;
  readonly pill: HTMLDivElement;

  private readonly tooltipUrl: HTMLSpanElement;
  private readonly tooltipHint: HTMLSpanElement;
  private readonly pillUrl: HTMLSpanElement;
  private readonly pillOpen: HTMLButtonElement;
  private readonly pillCopy: HTMLButtonElement;
  private readonly pillDismiss: HTMLButtonElement;

  private activeTooltipKey = "";
  private activePillUrl = "";
  private activePillCopyText = "";
  private activePillKind: "url" | "file" = "url";
  private pendingCompatClick?: Readonly<{ x: number; y: number; expiresAt: number }>;
  private pendingWindowClickSuppress?: Readonly<{ expiresAt: number }>;
  private readonly cleanup: Array<() => void> = [];

  constructor(private readonly options: TerminalLinkUIOptions) {
    const tooltip = document.createElement("div");
    tooltip.className = "persea-unified-link-tooltip";
    tooltip.setAttribute("role", "tooltip");
    tooltip.hidden = true;
    const tooltipUrl = document.createElement("span");
    tooltipUrl.className = "persea-unified-link-tooltip__url";
    const tooltipHint = document.createElement("span");
    tooltipHint.className = "persea-unified-link-tooltip__hint";
    tooltip.append(tooltipUrl, tooltipHint);

    const pill = document.createElement("div");
    pill.className = "persea-unified-link-pill";
    pill.setAttribute("role", "region");
    pill.setAttribute("aria-label", "Link actions");
    pill.hidden = true;

    const pillUrl = document.createElement("span");
    pillUrl.className = "persea-unified-link-pill__url";

    const actions = document.createElement("div");
    actions.className = "persea-unified-link-pill__actions";

    const pillOpen = document.createElement("button");
    pillOpen.type = "button";
    pillOpen.className = "persea-unified-link-pill__btn persea-unified-link-pill__open";
    pillOpen.textContent = "Open \u2197";
    pillOpen.setAttribute("aria-label", "Open link in new tab");

    const pillCopy = document.createElement("button");
    pillCopy.type = "button";
    pillCopy.className = "persea-unified-link-pill__btn persea-unified-link-pill__copy";
    pillCopy.textContent = "Copy";
    pillCopy.setAttribute("aria-label", "Copy link to this device");

    const pillDismiss = document.createElement("button");
    pillDismiss.type = "button";
    pillDismiss.className = "persea-unified-link-pill__btn persea-unified-link-pill__dismiss";
    pillDismiss.textContent = "\u00d7";
    pillDismiss.setAttribute("aria-label", "Dismiss link actions");

    actions.append(pillOpen, pillCopy, pillDismiss);
    pill.append(pillUrl, actions);
    options.stage.append(tooltip, pill);

    this.tooltip = tooltip;
    this.tooltipUrl = tooltipUrl;
    this.tooltipHint = tooltipHint;
    this.pill = pill;
    this.pillUrl = pillUrl;
    this.pillOpen = pillOpen;
    this.pillCopy = pillCopy;
    this.pillDismiss = pillDismiss;

    const onPillPointerDown = () => {
      this.pendingCompatClick = undefined;
    };
    const onPillClickCapture = (event: MouseEvent) => {
      const guard = this.pendingCompatClick;
      if (!guard) return;
      this.pendingCompatClick = undefined;
      if (performance.now() <= guard.expiresAt
        && Math.hypot(event.clientX - guard.x, event.clientY - guard.y) <= 48) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
      }
    };
    const onOpenClick = (event: MouseEvent) => {
      if (!event.isTrusted || this.options.isClosed() || !this.activePillUrl) return;
      event.preventDefault();
      event.stopPropagation();
      const target = this.activePillUrl;
      this.hidePill();
      openSafeExternalUrl(target);
    };
    const onCopyClick = (event: MouseEvent) => {
      if (!event.isTrusted || this.options.isClosed() || !this.activePillCopyText) return;
      event.preventDefault();
      event.stopPropagation();
      const copyTarget = this.activePillCopyText;
      const isFile = this.activePillKind === "file";
      void copyTextDeviceLocal(copyTarget).then((ok) => {
        if (this.options.isClosed()) return;
        this.options.onToast(ok ? (isFile ? "Path copied to this device" : "Link copied to this device") : "Copy unavailable");
        if (ok) this.hidePill();
      });
    };
    const onDismissClick = (event: MouseEvent) => {
      if (!event.isTrusted || this.options.isClosed()) return;
      event.preventDefault();
      event.stopPropagation();
      this.hidePill();
    };
    const onDocPointerDown = (event: PointerEvent) => {
      if (this.pill.hidden) return;
      const target = event.target;
      if (target instanceof Node && this.pill.contains(target)) return;
      this.hidePill();
    };
    const onWindowClickCapture = (event: MouseEvent) => {
      const guard = this.pendingWindowClickSuppress;
      if (!guard) return;
      this.pendingWindowClickSuppress = undefined;
      if (performance.now() <= guard.expiresAt) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
      }
    };

    pill.addEventListener("pointerdown", onPillPointerDown, true);
    pill.addEventListener("click", onPillClickCapture, true);
    pillOpen.addEventListener("click", onOpenClick);
    pillCopy.addEventListener("click", onCopyClick);
    pillDismiss.addEventListener("click", onDismissClick);
    document.addEventListener("pointerdown", onDocPointerDown, true);
    window.addEventListener("click", onWindowClickCapture, true);

    this.cleanup.push(
      () => pill.removeEventListener("pointerdown", onPillPointerDown, true),
      () => pill.removeEventListener("click", onPillClickCapture, true),
      () => pillOpen.removeEventListener("click", onOpenClick),
      () => pillCopy.removeEventListener("click", onCopyClick),
      () => pillDismiss.removeEventListener("click", onDismissClick),
      () => document.removeEventListener("pointerdown", onDocPointerDown, true),
      () => window.removeEventListener("click", onWindowClickCapture, true),
    );
  }

  get tooltipVisible(): boolean { return !this.tooltip.hidden; }
  get pillVisible(): boolean { return !this.pill.hidden; }
  get pillUrlValue(): string { return this.activePillUrl; }

  showTooltip(input: string | LinkPresentation, anchor: LinkAnchorRect): void {
    if (this.options.isClosed()) return;
    const item = normalizePresentation(input);
    if (!item) {
      this.hideTooltip();
      return;
    }
    const key = `${item.kind}:${item.url}:${item.label}`;
    if (this.activeTooltipKey !== key || this.tooltip.hidden) {
      this.activeTooltipKey = key;
      this.tooltipUrl.textContent = item.label;
      this.tooltipHint.textContent = item.kind === "file"
        ? `${linkActivationModifierLabel()}+Click to preview file`
        : `${linkActivationModifierLabel()}+Click to open in new tab`;
      this.tooltip.hidden = false;
    }
    this.positionTooltip(anchor);
  }

  hideTooltip(): void {
    if (!this.tooltip.hidden) this.tooltip.hidden = true;
    this.activeTooltipKey = "";
  }

  showPill(input: string | LinkPresentation, tapClientPoint?: Readonly<{ x: number; y: number }>): void {
    if (this.options.isClosed()) return;
    const item = normalizePresentation(input);
    if (!item) return;
    this.hideTooltip();
    this.activePillUrl = item.url;
    this.activePillCopyText = item.copyText;
    this.activePillKind = item.kind;
    this.pillUrl.textContent = item.label;
    this.pillUrl.title = item.label;
    this.pill.dataset.linkUrl = item.url;
    this.pill.dataset.linkKind = item.kind;
    this.pillOpen.textContent = item.kind === "file" ? "Preview \u2197" : "Open \u2197";
    this.pillOpen.setAttribute("aria-label", item.kind === "file" ? "Preview file in new tab" : "Open link in new tab");
    this.pillCopy.textContent = item.kind === "file" ? "Copy path" : "Copy";
    this.pillCopy.setAttribute("aria-label", item.kind === "file" ? "Copy file path to this device" : "Copy link to this device");
    this.pill.hidden = false;
    if (tapClientPoint) {
      this.pendingCompatClick = Object.freeze({
        x: tapClientPoint.x,
        y: tapClientPoint.y,
        expiresAt: performance.now() + 450,
      });
    } else {
      this.pendingCompatClick = undefined;
    }
  }

  hidePill(): void {
    if (!this.pill.hidden) this.pill.hidden = true;
    this.activePillUrl = "";
    this.activePillCopyText = "";
    this.activePillKind = "url";
    delete this.pill.dataset.linkUrl;
    delete this.pill.dataset.linkKind;
    this.pendingCompatClick = undefined;
  }

  hideAll(): void {
    this.hideTooltip();
    this.hidePill();
    this.pendingWindowClickSuppress = undefined;
  }

  suppressNextWindowClick(windowMs = 250): void {
    this.pendingWindowClickSuppress = Object.freeze({ expiresAt: performance.now() + windowMs });
  }

  clearWindowClickSuppression(): void {
    this.pendingWindowClickSuppress = undefined;
  }

  handleEscape(): boolean {
    if (!this.pill.hidden) {
      this.hidePill();
      return true;
    }
    if (!this.tooltip.hidden) {
      this.hideTooltip();
      this.options.onHideHover?.();
      return true;
    }
    return false;
  }

  dispose(): void {
    this.hideAll();
    for (const fn of this.cleanup.splice(0)) fn();
    this.tooltip.remove();
    this.pill.remove();
  }

  private positionTooltip(anchor: LinkAnchorRect): void {
    const stageRect = this.options.stage.getBoundingClientRect();
    const z = this.options.zoom?.() || 1;
    const zoom = z > 0 && Number.isFinite(z) ? z : 1;
    const stageWidth = stageRect.width / zoom;
    const stageHeight = stageRect.height / zoom;
    if (!(stageWidth > 0) || !(stageHeight > 0)) return;
    const tipRect = this.tooltip.getBoundingClientRect();
    const pad = 8;
    const gap = 6;
    const tipWidth = (tipRect.width / zoom) || 240;
    const tipHeight = (tipRect.height / zoom) || 36;

    const relTop = (anchor.top - stageRect.top) / zoom;
    const relBottom = (anchor.bottom - stageRect.top) / zoom;
    const relLeft = (anchor.left - stageRect.left) / zoom;

    const placeAbove = relTop - gap - tipHeight >= pad;
    const top = placeAbove
      ? Math.max(pad, relTop - gap - tipHeight)
      : Math.min(Math.max(pad, stageHeight - tipHeight - pad), relBottom + gap);
    const maxLeft = Math.max(pad, stageWidth - tipWidth - pad);
    const left = Math.max(pad, Math.min(maxLeft, relLeft));

    this.tooltip.style.left = `${Math.round(left)}px`;
    this.tooltip.style.top = `${Math.round(top)}px`;
  }
}
