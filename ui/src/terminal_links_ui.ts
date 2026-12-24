import { parseSafeHttpUrl, parseSafeLinkTarget, type FileLinkTarget } from "./terminal_links";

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
  file?: FileLinkTarget;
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

export function isLinkActivationModifierKey(key: string): boolean {
  return isApplePlatform() ? key === "Meta" : key === "Control";
}

export function isLinkActivationModifier(event: MouseEvent): boolean {
  if (event.altKey) return false;
  if (isApplePlatform()) return event.metaKey && !event.ctrlKey;
  return event.ctrlKey && !event.metaKey;
}

/** Middle-truncates long URLs or paths for compact single-line toolbar readouts. */
export function formatMiddleEllipsis(text: string, maxChars = 64): string {
  if (text.length <= maxChars || maxChars < 12) return text;
  const keepStart = Math.ceil((maxChars - 1) * 0.55);
  const keepEnd = Math.floor((maxChars - 1) * 0.45);
  return `${text.slice(0, keepStart)}\u2026${text.slice(text.length - keepEnd)}`;
}

/**
 * Opens a validated HTTP(S) URL synchronously in a new tab with strict
 * `noopener,noreferrer` isolation so the terminal tab never navigates away and
 * the opened tab receives null `opener` and an empty referrer.
 */
export function openSafeExternalUrl(rawUrl: string): Window | null {
  const safe = parseSafeLinkTarget(rawUrl);
  if (!safe || typeof window === "undefined") return null;
  return window.open(safe, "_blank", "noopener,noreferrer");
}

function copyTextLegacyFallback(text: string): boolean {
  if (typeof document === "undefined" || !document.body) return false;
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const field = document.createElement("textarea");
  field.className = "persea-copy-offscreen";
  field.value = text;
  field.setAttribute("readonly", "");
  field.setAttribute("aria-hidden", "true");
  // An open modal makes the rest of the page inert, where nothing can be selected.
  (Array.from(document.querySelectorAll("dialog[open]")).at(-1) ?? document.body).append(field);
  field.select();
  try {
    return typeof document.execCommand === "function" && document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
    previousFocus?.focus?.({ preventScroll: true });
  }
}

/**
 * Copies text strictly to the device-local clipboard (never shared clips
 * storage, because terminal URLs or paths can embed private details).
 */
export async function copyTextDeviceLocal(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== "undefined" && typeof navigator.clipboard?.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to synchronous legacy copy fallback only when Async Clipboard rejects.
    }
  }
  return copyTextLegacyFallback(text);
}

/** Copies a validated URL strictly to the device-local clipboard. */
export async function copyUrlDeviceLocal(rawUrl: string): Promise<boolean> {
  const safe = parseSafeHttpUrl(rawUrl);
  return safe ? copyTextDeviceLocal(safe) : false;
}

export type TerminalLinkUIOptions = Readonly<{
  stage: HTMLElement;
  statusHost?: HTMLElement;
  statusBefore?: Node | null;
  isClosed: () => boolean;
  onToast: (message: string) => void;
  onActivateLink?: (item: Readonly<{ url: string; kind: "url" | "file"; file?: FileLinkTarget }>) => boolean;
  onPillHide?: () => void;
}>;

function normalizePresentation(input: string | LinkPresentation): Readonly<{
  url: string;
  label: string;
  copyText: string;
  kind: "url" | "file";
  file?: FileLinkTarget;
}> | undefined {
  const rawUrl = typeof input === "string" ? input : input.url;
  const safe = parseSafeLinkTarget(rawUrl);
  if (!safe) return undefined;
  const kind = typeof input === "string" ? "url" : (input.kind ?? "url");
  const label = typeof input === "string" ? safe : (input.label || safe);
  const copyText = typeof input === "string" ? safe : (input.copyText || safe);
  const file = typeof input === "string" ? undefined : input.file;
  return Object.freeze({ url: safe, label, copyText, kind, ...(file ? { file } : {}) });
}

/**
 * Per-pane presentation controller for clickable terminal links:
 * - Quiet single-line destination readout inside pane toolbar chrome (shown
 *   only while Cmd/Ctrl is held over a link; never overlays terminal rows)
 * - Compact out-of-flow touch action pill (Open/Preview in new tab / Copy locally / Dismiss)
 *
 * Mounted out of terminal grid flow so showing or hiding never perturbs the
 * viewport dimensions watched by ResizeObserver.
 */
export class TerminalLinkUI {
  readonly statusEl: HTMLSpanElement;
  readonly pill: HTMLDivElement;

  private readonly pillUrl: HTMLSpanElement;
  private readonly pillOpen: HTMLButtonElement;
  private readonly pillCopy: HTMLButtonElement;
  private readonly pillDismiss: HTMLButtonElement;

  private activeStatusKey = "";
  private activeStatusRaw = "";
  private activePillUrl = "";
  private activePillCopyText = "";
  private activePillKind: "url" | "file" = "url";
  private activePillFile?: FileLinkTarget;
  private pendingCompatClick?: Readonly<{ x: number; y: number; expiresAt: number }>;
  private pendingWindowClickSuppress?: Readonly<{ expiresAt: number }>;
  private readonly cleanup: Array<() => void> = [];

  constructor(private readonly options: TerminalLinkUIOptions) {
    const statusEl = document.createElement("span");
    statusEl.className = "persea-unified-link-status";
    statusEl.setAttribute("aria-live", "off");
    statusEl.hidden = true;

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
    if (options.statusHost) {
      options.statusHost.insertBefore(statusEl, options.statusBefore ?? null);
    } else {
      options.stage.append(statusEl);
    }
    options.stage.append(pill);

    this.statusEl = statusEl;
    this.pill = pill;
    this.pillUrl = pillUrl;
    this.pillOpen = pillOpen;
    this.pillCopy = pillCopy;
    this.pillDismiss = pillDismiss;

    const onPillPointerDown = () => {
      this.pendingCompatClick = undefined;
      this.pendingWindowClickSuppress = undefined;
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
      const kind = this.activePillKind;
      const file = this.activePillFile;
      this.hidePill();
      if (this.options.onActivateLink?.({ url: target, kind, ...(file ? { file } : {}) })) {
        return;
      }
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
      this.pendingWindowClickSuppress = undefined;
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

  get statusVisible(): boolean { return !this.statusEl.hidden; }
  get statusDestination(): string { return this.activeStatusRaw; }
  get pillVisible(): boolean { return !this.pill.hidden; }
  get pillUrlValue(): string { return this.activePillUrl; }

  showStatus(input: string | LinkPresentation): void {
    if (this.options.isClosed()) return;
    const item = normalizePresentation(input);
    if (!item) {
      this.hideStatus();
      return;
    }
    const key = `${item.kind}:${item.url}:${item.label}`;
    if (this.activeStatusKey !== key || this.statusEl.hidden) {
      this.activeStatusKey = key;
      this.activeStatusRaw = item.label;
      this.statusEl.textContent = formatMiddleEllipsis(item.label, 64);
      this.statusEl.title = item.label;
      this.statusEl.dataset.linkKind = item.kind;
      this.statusEl.dataset.linkTarget = item.label;
      this.statusEl.hidden = false;
    }
  }

  hideStatus(): void {
    if (!this.statusEl.hidden) this.statusEl.hidden = true;
    this.activeStatusKey = "";
    this.activeStatusRaw = "";
    delete this.statusEl.dataset.linkKind;
    delete this.statusEl.dataset.linkTarget;
  }

  showPill(input: string | LinkPresentation, tapClientPoint?: Readonly<{ x: number; y: number }>): void {
    if (this.options.isClosed()) return;
    const item = normalizePresentation(input);
    if (!item) return;
    this.hideStatus();
    this.activePillUrl = item.url;
    this.activePillCopyText = item.copyText;
    this.activePillKind = item.kind;
    this.activePillFile = item.file;
    this.pillUrl.textContent = item.label;
    this.pillUrl.title = item.label;
    this.pill.dataset.linkUrl = item.url;
    this.pill.dataset.linkKind = item.kind;
    const opensInPlace = item.kind === "file" && Boolean(item.file?.realm && this.options.onActivateLink);
    this.pillOpen.textContent = item.kind === "file"
      ? (opensInPlace ? "Preview" : "Preview \u2197")
      : "Open \u2197";
    this.pillOpen.setAttribute(
      "aria-label",
      item.kind === "file"
        ? (opensInPlace ? "Preview file" : "Preview file in new tab")
        : "Open link in new tab",
    );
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
    const wasVisible = !this.pill.hidden;
    if (wasVisible) this.pill.hidden = true;
    this.activePillUrl = "";
    this.activePillCopyText = "";
    this.activePillKind = "url";
    this.activePillFile = undefined;
    delete this.pill.dataset.linkUrl;
    delete this.pill.dataset.linkKind;
    this.pendingCompatClick = undefined;
    if (wasVisible) this.options.onPillHide?.();
  }

  hideAll(): void {
    this.hideStatus();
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
    return false;
  }

  dispose(): void {
    this.hideAll();
    for (const fn of this.cleanup.splice(0)) fn();
    this.statusEl.remove();
    this.pill.remove();
  }
}
