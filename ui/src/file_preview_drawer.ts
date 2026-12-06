import { boundedFetch } from "./bounded_fetch";
import { buildFileViewerUrl, FileBrowserView, type FileLocation } from "./file_browser_view";
import type { ReviewComposerBridge } from "./file_review_notes";

export type DrawerSide = "left" | "right";
export const DRAWER_WIDTH_PRESETS = Object.freeze([45, 50, 70] as const);
export const DRAWER_MIN_WIDTH_PCT = 30;
export const DRAWER_MAX_WIDTH_PCT = 85;
export const DRAWER_DEFAULT_WIDTH_PCT = 50;

const STORAGE_KEY = "persea-file-drawer-prefs-v1";

export type DrawerPrefs = Readonly<{
  widthPct: number;
  side: DrawerSide;
  userChoseSide: boolean;
}>;

export function clampDrawerWidthPct(raw: number): number {
  if (!Number.isFinite(raw)) return DRAWER_DEFAULT_WIDTH_PCT;
  return Math.round(Math.min(DRAWER_MAX_WIDTH_PCT, Math.max(DRAWER_MIN_WIDTH_PCT, raw)));
}

export function parseDrawerPrefs(raw: string | null | undefined): DrawerPrefs {
  const defaults: DrawerPrefs = Object.freeze({
    widthPct: DRAWER_DEFAULT_WIDTH_PCT,
    side: "right",
    userChoseSide: false,
  });
  if (!raw) return defaults;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return defaults;
    const widthPct = typeof parsed.widthPct === "number" ? clampDrawerWidthPct(parsed.widthPct) : DRAWER_DEFAULT_WIDTH_PCT;
    const side: DrawerSide = parsed.side === "left" ? "left" : "right";
    const userChoseSide = parsed.userChoseSide === true;
    return Object.freeze({ widthPct, side, userChoseSide });
  } catch {
    return defaults;
  }
}

export type FilePreviewDrawerOptions = Readonly<{
  realms: readonly string[];
  reviewRealms?: readonly string[];
  win?: Window;
  fetch?: typeof boundedFetch;
  topAnchor?: () => HTMLElement | null;
  onOpenChange?: (open: boolean) => void;
  onToast?: (message: string) => void;
  composerBridge?: ReviewComposerBridge;
}>;

export type DrawerOpenOptions = Readonly<{
  preferredSide?: DrawerSide;
  focus?: boolean;
  /** Optional monotonic activation token from `beginActivation()`; stale tokens are ignored. */
  activationToken?: number;
}>;

/**
 * Non-disturbing, resizable top-layer overlay drawer hosting `FileBrowserView`.
 * Mounted directly on `document.body` as a `popover="manual"` region (with
 * fixed fallback) so opening, resizing, flipping sides, or closing never
 * disturbs terminal flex/grid dimensions, ResizeObservers, or control leases.
 *
 * Focus & Escape discipline:
 * - Opening from a terminal click does not steal terminal focus.
 * - Keys pressed while focus is inside the drawer never leak to xterm.
 * - Escape closes the drawer ONLY when focus is inside the drawer; when focus
 *   stays in the terminal beside the drawer, Escape goes straight to the pane.
 */
export class FilePreviewDrawer {
  readonly element: HTMLElement;
  readonly view: FileBrowserView;

  private readonly win: Window;
  private readonly nativePopover: boolean;
  private readonly resizeHandle: HTMLDivElement;
  private readonly presetBtns: Map<number, HTMLButtonElement> = new Map();
  private readonly flipBtn: HTMLButtonElement;
  private readonly openTabLink: HTMLAnchorElement;
  private readonly cleanup: Array<() => void> = [];

  private prefs: DrawerPrefs;
  private openState = false;
  private disposed = false;
  private dragPointerId?: number;
  private activationSeq = 0;

  constructor(private readonly options: FilePreviewDrawerOptions) {
    this.win = options.win ?? window;
    this.prefs = this.readPrefs();

    const aside = this.win.document.createElement("aside");
    aside.className = "persea-file-drawer";
    aside.setAttribute("role", "region");
    aside.setAttribute("aria-label", "File preview");
    this.nativePopover = typeof (aside as HTMLElement & { showPopover?: () => void }).showPopover === "function";
    if (this.nativePopover) {
      aside.setAttribute("popover", "manual");
    } else {
      aside.hidden = true;
    }

    const resizeHandle = this.win.document.createElement("div");
    resizeHandle.className = "persea-file-drawer__resize";
    resizeHandle.setAttribute("role", "separator");
    resizeHandle.setAttribute("aria-orientation", "vertical");
    resizeHandle.setAttribute("aria-label", "Resize file preview drawer");
    resizeHandle.setAttribute("aria-valuemin", String(DRAWER_MIN_WIDTH_PCT));
    resizeHandle.setAttribute("aria-valuemax", String(DRAWER_MAX_WIDTH_PCT));
    resizeHandle.tabIndex = 0;

    const content = this.win.document.createElement("div");
    content.className = "persea-file-drawer__content";

    const openTabLink = this.win.document.createElement("a");
    openTabLink.className = "persea-fb__btn persea-file-drawer__ext";
    openTabLink.textContent = "Open \u2197";
    openTabLink.target = "_blank";
    openTabLink.rel = "noopener noreferrer";
    openTabLink.title = "Open in new tab";
    openTabLink.href = buildFileViewerUrl(options.realms[0] ?? "");
    this.openTabLink = openTabLink;

    const view = new FileBrowserView({
      realms: options.realms,
      ...(options.reviewRealms ? { reviewRealms: options.reviewRealms } : {}),
      mode: "drawer",
      win: this.win,
      fetch: options.fetch ?? boundedFetch,
      onLocationChanged: (loc) => {
        this.syncOpenTabLink(loc);
      },
      ...(options.onToast ? { onToast: options.onToast } : {}),
      ...(options.composerBridge ? { composerBridge: options.composerBridge } : {}),
    });

    const presetGroup = this.win.document.createElement("div");
    presetGroup.className = "persea-file-drawer__presets";
    presetGroup.setAttribute("role", "group");
    presetGroup.setAttribute("aria-label", "Preview width");
    for (const pct of DRAWER_WIDTH_PRESETS) {
      const btn = this.win.document.createElement("button");
      btn.type = "button";
      btn.className = "persea-fb__btn persea-file-drawer__preset";
      btn.textContent = `${pct}%`;
      btn.dataset.widthPct = String(pct);
      btn.setAttribute("aria-label", `Set preview width to ${pct} percent`);
      btn.addEventListener("click", () => {
        this.setWidthPct(pct, true);
      });
      this.presetBtns.set(pct, btn);
      presetGroup.append(btn);
    }

    const flipBtn = this.win.document.createElement("button");
    flipBtn.type = "button";
    flipBtn.className = "persea-fb__btn persea-file-drawer__flip";
    flipBtn.textContent = "\u21c4";
    flipBtn.addEventListener("click", () => {
      const next: DrawerSide = this.prefs.side === "right" ? "left" : "right";
      this.setSide(next, true);
    });

    const closeBtn = this.win.document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "persea-fb__btn persea-file-drawer__close";
    closeBtn.textContent = "\u00d7";
    closeBtn.setAttribute("aria-label", "Close file preview");
    closeBtn.title = "Close file preview";
    closeBtn.addEventListener("click", () => this.close());

    view.headerActionsSlot.append(presetGroup, flipBtn, openTabLink, closeBtn);
    content.append(view.element);
    aside.append(resizeHandle, content);
    this.win.document.body.append(aside);

    this.element = aside;
    this.view = view;
    this.resizeHandle = resizeHandle;
    this.flipBtn = flipBtn;

    this.applyGeometry();
    this.syncOpenTabLink(view.currentLocation);

    // Keyboard isolation: keys inside the drawer never leak to xterm/workspace;
    // Escape closes the drawer ONLY when focus is inside the drawer.
    const onAsideKeyDown = (event: KeyboardEvent) => {
      if (!this.openState) return;
      const active = this.win.document.activeElement;
      if (!active || !aside.contains(active)) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        this.close();
        return;
      }
      event.stopPropagation();
    };
    aside.addEventListener("keydown", onAsideKeyDown);

    // Drag resize handle
    const onPointerDown = (event: PointerEvent) => {
      if (!event.isPrimary || event.button !== 0 || this.disposed) return;
      event.preventDefault();
      this.dragPointerId = event.pointerId;
      aside.dataset.dragging = "true";
      try { resizeHandle.setPointerCapture(event.pointerId); } catch { /* synthetic events may omit capture */ }
    };
    const onPointerMove = (event: PointerEvent) => {
      if (this.dragPointerId === undefined || event.pointerId !== this.dragPointerId) return;
      const vw = this.win.innerWidth;
      if (!(vw > 0)) return;
      const rawPct = this.prefs.side === "right"
        ? ((vw - event.clientX) / vw) * 100
        : (event.clientX / vw) * 100;
      this.setWidthPct(rawPct, false);
    };
    const finishDrag = (event: PointerEvent) => {
      if (this.dragPointerId === undefined || event.pointerId !== this.dragPointerId) return;
      this.dragPointerId = undefined;
      delete aside.dataset.dragging;
      this.savePrefs();
    };
    const onHandleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      event.stopPropagation();
      const grow = (this.prefs.side === "right" && event.key === "ArrowLeft")
        || (this.prefs.side === "left" && event.key === "ArrowRight");
      this.setWidthPct(this.prefs.widthPct + (grow ? 5 : -5), true);
    };

    resizeHandle.addEventListener("pointerdown", onPointerDown);
    resizeHandle.addEventListener("pointermove", onPointerMove);
    resizeHandle.addEventListener("pointerup", finishDrag);
    resizeHandle.addEventListener("pointercancel", finishDrag);
    resizeHandle.addEventListener("keydown", onHandleKeyDown);

    this.cleanup.push(
      () => aside.removeEventListener("keydown", onAsideKeyDown),
      () => resizeHandle.removeEventListener("pointerdown", onPointerDown),
      () => resizeHandle.removeEventListener("pointermove", onPointerMove),
      () => resizeHandle.removeEventListener("pointerup", finishDrag),
      () => resizeHandle.removeEventListener("pointercancel", finishDrag),
      () => resizeHandle.removeEventListener("keydown", onHandleKeyDown),
    );
  }

  get isOpen(): boolean { return this.openState; }
  get side(): DrawerSide { return this.prefs.side; }
  get widthPct(): number { return this.prefs.widthPct; }

  /** True when the drawer overlays almost the entire viewport (e.g. phones). */
  isCoveringViewport(): boolean {
    if (!this.openState) return false;
    const vw = this.win.innerWidth || 0;
    if (vw <= 719) return true;
    const rect = this.element.getBoundingClientRect();
    return vw > 0 && rect.width >= vw * 0.85;
  }

  containsFocus(): boolean {
    if (!this.openState) return false;
    const active = this.win.document.activeElement;
    return active instanceof Node && this.element.contains(active);
  }

  /** Claims a monotonic activation slot for an async link open (e.g. relative stat). */
  beginActivation(): number {
    this.activationSeq += 1;
    return this.activationSeq;
  }

  open(location: FileLocation, opts?: DrawerOpenOptions): boolean {
    if (this.disposed) return false;
    if (opts?.activationToken !== undefined && opts.activationToken !== this.activationSeq) {
      return false;
    }
    this.activationSeq += 1;
    if (opts?.preferredSide && !this.prefs.userChoseSide && !this.openState) {
      this.setSide(opts.preferredSide, false);
    }
    this.showSurface();
    void this.view.open(location);
    if (opts?.focus) {
      const target = this.element.querySelector<HTMLElement>(".persea-fb__body") ?? this.element;
      target.focus({ preventScroll: true });
    }
    return true;
  }

  toggle(defaultRealm?: string): boolean {
    if (this.disposed) return false;
    if (this.openState) {
      this.close();
      return false;
    }
    const existing = this.view.currentLocation;
    const realm = defaultRealm && this.options.realms.includes(defaultRealm)
      ? defaultRealm
      : (existing.realm || this.options.realms[0] || "");
    this.open(existing.path && existing.realm === realm ? existing : { realm }, { focus: true });
    return true;
  }

  close(): void {
    if (this.disposed || !this.openState) return;
    this.activationSeq += 1;
    this.openState = false;
    delete this.element.dataset.open;
    if (this.nativePopover) {
      try {
        if (this.element.matches(":popover-open")) {
          (this.element as HTMLElement & { hidePopover(): void }).hidePopover();
        }
      } catch { /* ignore */ }
    } else {
      this.element.hidden = true;
    }
    this.options.onOpenChange?.(false);
  }

  setWidthPct(rawPct: number, persist = true): void {
    const clamped = clampDrawerWidthPct(rawPct);
    this.prefs = Object.freeze({ ...this.prefs, widthPct: clamped });
    this.applyGeometry();
    if (persist) this.savePrefs();
  }

  setSide(side: DrawerSide, explicitByUser = true): void {
    this.prefs = Object.freeze({
      ...this.prefs,
      side,
      userChoseSide: explicitByUser ? true : this.prefs.userChoseSide,
    });
    this.applyGeometry();
    if (explicitByUser) this.savePrefs();
  }

  dispose(): void {
    if (this.disposed) return;
    this.close();
    this.disposed = true;
    for (const fn of this.cleanup.splice(0)) fn();
    this.view.dispose();
    this.element.remove();
  }

  private showSurface(): void {
    const wasOpen = this.openState;
    this.openState = true;
    this.element.dataset.open = "true";
    this.syncTopInset();
    if (this.nativePopover) {
      try {
        if (!this.element.matches(":popover-open")) {
          (this.element as HTMLElement & { showPopover(): void }).showPopover();
        }
      } catch {
        this.element.hidden = false;
      }
    } else {
      this.element.hidden = false;
    }
    if (!wasOpen) {
      this.options.onOpenChange?.(true);
    }
  }

  private syncTopInset(): void {
    const anchor = this.options.topAnchor?.();
    if (!anchor || !anchor.isConnected) {
      this.element.style.removeProperty("--persea-drawer-top");
      return;
    }
    const bottom = Math.max(0, Math.ceil(anchor.getBoundingClientRect().bottom));
    // Keep desktop header chrome visible and clickable above the docked drawer.
    this.element.style.setProperty("--persea-drawer-top", `${Math.min(bottom, 120)}px`);
  }

  private applyGeometry(): void {
    this.element.dataset.side = this.prefs.side;
    this.element.style.setProperty("--persea-drawer-width", `${this.prefs.widthPct}vw`);
    this.resizeHandle.setAttribute("aria-valuenow", String(this.prefs.widthPct));
    const opposite = this.prefs.side === "right" ? "left" : "right";
    this.flipBtn.title = `Dock preview on ${opposite} side`;
    this.flipBtn.setAttribute("aria-label", `Dock preview on ${opposite} side`);
    for (const [pct, btn] of this.presetBtns) {
      btn.setAttribute("aria-pressed", String(this.prefs.widthPct === pct));
    }
  }

  private syncOpenTabLink(loc: FileLocation): void {
    this.openTabLink.href = buildFileViewerUrl(loc.realm, loc.path, loc.line, loc.endLine);
  }

  private readPrefs(): DrawerPrefs {
    try {
      return parseDrawerPrefs(this.win.localStorage?.getItem(STORAGE_KEY));
    } catch {
      return parseDrawerPrefs(null);
    }
  }

  private savePrefs(): void {
    try {
      this.win.localStorage?.setItem(STORAGE_KEY, JSON.stringify(this.prefs));
    } catch {
      // persistence is best-effort
    }
  }
}
