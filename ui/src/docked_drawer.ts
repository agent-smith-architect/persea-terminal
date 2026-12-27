import "./docked_drawer.css";
import { coordinatorFor } from "./dictation_controller";
import { FULL_SCREEN_DRAWER } from "./docked_drawer_layout";
export { FULL_SCREEN_DRAWER };

export type DrawerSide = "left" | "right";
export const DRAWER_WIDTH_PRESETS = Object.freeze([45, 50, 70] as const);
export const DRAWER_MIN_WIDTH_PCT = 30;
export const DRAWER_MAX_WIDTH_PCT = 85;
export const DRAWER_DEFAULT_WIDTH_PCT = 50;

export type DrawerPrefs = Readonly<{
  widthPct: number;
  side: DrawerSide;
  userChoseSide: boolean;
}>;

export function clampDrawerWidthPct(raw: number): number {
  if (!Number.isFinite(raw)) return DRAWER_DEFAULT_WIDTH_PCT;
  return Math.round(Math.min(DRAWER_MAX_WIDTH_PCT, Math.max(DRAWER_MIN_WIDTH_PCT, raw)));
}

export function parseDrawerPrefs(raw: string | null | undefined, defaultSide: DrawerSide = "right"): DrawerPrefs {
  const defaults: DrawerPrefs = Object.freeze({
    widthPct: DRAWER_DEFAULT_WIDTH_PCT,
    side: defaultSide,
    userChoseSide: false,
  });
  if (!raw) return defaults;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return defaults;
    const widthPct = typeof parsed.widthPct === "number" ? clampDrawerWidthPct(parsed.widthPct) : DRAWER_DEFAULT_WIDTH_PCT;
    const side: DrawerSide = parsed.side === "left" ? "left" : parsed.side === "right" ? "right" : defaultSide;
    const userChoseSide = parsed.userChoseSide === true;
    return Object.freeze({ widthPct, side, userChoseSide });
  } catch {
    return defaults;
  }
}

export type DockedDrawerOptions = Readonly<{
  storageKey: string;
  defaultSide?: DrawerSide;
  defaultWidthPct?: number;
  ariaLabel: string;
  resizeLabel: string;
  extraClass?: string;
  contentExtraClass?: string;
  resizeExtraClass?: string;
  win?: Window;
  topAnchor?: () => HTMLElement | null;
  onOpenChange?: (open: boolean) => void;
  onSideChange?: (side: DrawerSide, explicitByUser: boolean) => void;
  onGeometryChange?: (prefs: DrawerPrefs) => void;
  /** Optional Escape interceptor when focus is inside the drawer; return true if handled (e.g. closed a sub-menu). */
  onEscape?: () => boolean;
  /** Opt into automatic mobile visualViewport keyboard-fit sheet sizing via nonced stylesheet. */
  fitMobileVisualViewport?: boolean;
}>;

let drawerIdSeq = 0;

function readDocumentStyleNonce(doc: Document): string | undefined {
  const el = doc.querySelector<HTMLMetaElement>('meta[name="persea-style-nonce"]');
  const value = el?.content?.trim() ?? "";
  return /^[A-Za-z0-9+/=_-]{16,64}$/.test(value) ? value : undefined;
}

/**
 * Reusable non-disturbing, resizable top-layer overlay drawer (`popover="manual"`
 * with `[hidden]` fallback). Uses a nonced `<style>` sheet scoped by
 * `data-drawer-id` so zero inline `[style]` attributes are written under strict CSP.
 *
 * Focus & Escape invariants:
 * - Opening does not steal focus from the terminal unless the caller explicitly focuses.
 * - Keydowns inside the drawer never propagate to xterm/workspace.
 * - Escape closes the drawer (or calls `onEscape`) ONLY when focus is inside the drawer.
 * - `beginActivation()` provides monotonic token guards against stale async opens.
 */
export class DockedDrawer {
  readonly element: HTMLElement;
  readonly content: HTMLDivElement;
  readonly resizeHandle: HTMLDivElement;

  private readonly win: Window;
  private readonly drawerId: string;
  private readonly defaultSide: DrawerSide;
  private readonly nativePopover: boolean;
  private readonly dynamicStyleEl: HTMLStyleElement;
  private readonly cleanup: Array<() => void> = [];

  private prefs: DrawerPrefs;
  private activeSide: DrawerSide;
  private openState = false;
  private disposed = false;
  private dragPointerId?: number;
  private previousFocus: HTMLElement | null = null;
  private activationSeq = 0;
  private topInsetPx?: number;
  private mobileVV?: Readonly<{ top: number; height: number }>;

  constructor(private readonly options: DockedDrawerOptions) {
    this.win = options.win ?? window;
    this.defaultSide = options.defaultSide ?? "right";
    drawerIdSeq += 1;
    this.drawerId = `d${drawerIdSeq}`;
    this.prefs = this.readPrefs();
    if (options.defaultWidthPct !== undefined && !this.hasSavedPrefs()) {
      this.prefs = Object.freeze({ ...this.prefs, widthPct: clampDrawerWidthPct(options.defaultWidthPct) });
    }
    this.activeSide = this.prefs.side;

    const doc = this.win.document;
    const aside = doc.createElement("aside");
    aside.className = ["persea-docked-drawer", options.extraClass].filter(Boolean).join(" ");
    aside.dataset.drawerId = this.drawerId;
    aside.setAttribute("role", "region");
    aside.setAttribute("aria-label", options.ariaLabel);
    this.nativePopover = typeof (aside as HTMLElement & { showPopover?: () => void }).showPopover === "function";
    if (this.nativePopover) {
      aside.setAttribute("popover", "manual");
    } else {
      aside.hidden = true;
    }

    const resizeHandle = doc.createElement("div");
    resizeHandle.className = ["persea-docked-drawer__resize", options.resizeExtraClass].filter(Boolean).join(" ");
    resizeHandle.setAttribute("role", "separator");
    resizeHandle.setAttribute("aria-orientation", "vertical");
    resizeHandle.setAttribute("aria-label", options.resizeLabel);
    resizeHandle.setAttribute("aria-valuemin", String(DRAWER_MIN_WIDTH_PCT));
    resizeHandle.setAttribute("aria-valuemax", String(DRAWER_MAX_WIDTH_PCT));
    resizeHandle.tabIndex = 0;

    const content = doc.createElement("div");
    content.className = ["persea-docked-drawer__content", options.contentExtraClass].filter(Boolean).join(" ");

    const styleEl = doc.createElement("style");
    styleEl.dataset.perseaDrawerStyle = this.drawerId;
    const nonce = readDocumentStyleNonce(doc);
    if (nonce) styleEl.setAttribute("nonce", nonce);
    (doc.head ?? doc.documentElement).append(styleEl);
    this.dynamicStyleEl = styleEl;

    aside.append(resizeHandle, content);
    doc.body.append(aside);

    this.element = aside;
    this.content = content;
    this.resizeHandle = resizeHandle;

    this.applyGeometry();

    const onAsideKeyDown = (event: KeyboardEvent) => {
      if (!this.openState) return;
      if (event.isComposing || event.keyCode === 229) return;
      const active = doc.activeElement;
      if (!active || !aside.contains(active)) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (this.options.onEscape?.()) return;
        this.close();
        return;
      }
      event.stopPropagation();
    };
    aside.addEventListener("keydown", onAsideKeyDown);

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
      const rawPct = this.activeSide === "right"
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
      const grow = (this.activeSide === "right" && event.key === "ArrowLeft")
        || (this.activeSide === "left" && event.key === "ArrowRight");
      this.setWidthPct(this.prefs.widthPct + (grow ? 5 : -5), true);
    };

    resizeHandle.addEventListener("pointerdown", onPointerDown);
    resizeHandle.addEventListener("pointermove", onPointerMove);
    resizeHandle.addEventListener("pointerup", finishDrag);
    resizeHandle.addEventListener("pointercancel", finishDrag);
    resizeHandle.addEventListener("keydown", onHandleKeyDown);

    const onDocFocusIn = (event: FocusEvent) => {
      if (!this.openState) return;
      const target = event.target;
      if (target instanceof HTMLElement && !aside.contains(target)) {
        this.previousFocus = target;
      }
    };
    doc.addEventListener("focusin", onDocFocusIn);

    this.cleanup.push(
      () => doc.removeEventListener("focusin", onDocFocusIn),
      () => aside.removeEventListener("keydown", onAsideKeyDown),
      () => resizeHandle.removeEventListener("pointerdown", onPointerDown),
      () => resizeHandle.removeEventListener("pointermove", onPointerMove),
      () => resizeHandle.removeEventListener("pointerup", finishDrag),
      () => resizeHandle.removeEventListener("pointercancel", finishDrag),
      () => resizeHandle.removeEventListener("keydown", onHandleKeyDown),
    );

    if (options.fitMobileVisualViewport) {
      const syncVV = () => this.syncMobileVisualViewport();
      const vv = this.win.visualViewport;
      if (vv) {
        vv.addEventListener("resize", syncVV);
        vv.addEventListener("scroll", syncVV);
        this.cleanup.push(
          () => vv.removeEventListener("resize", syncVV),
          () => vv.removeEventListener("scroll", syncVV),
        );
      }
      this.win.addEventListener("resize", syncVV);
      this.cleanup.push(() => this.win.removeEventListener("resize", syncVV));
    }
  }

  get isOpen(): boolean { return this.openState; }
  get side(): DrawerSide { return this.activeSide; }
  get homeSide(): DrawerSide { return this.prefs.side; }
  get widthPct(): number { return this.prefs.widthPct; }
  get currentPrefs(): DrawerPrefs {
    return Object.freeze({ ...this.prefs, side: this.activeSide });
  }

  renderedWidthPx(): number {
    return this.element.getBoundingClientRect().width;
  }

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

  beginActivation(): number {
    this.activationSeq += 1;
    return this.activationSeq;
  }

  /** Opens the drawer surface. Returns false if disposed or activationToken is stale. */
  show(opts?: Readonly<{ preferredSide?: DrawerSide; activationToken?: number }>): boolean {
    if (this.disposed) return false;
    if (opts?.activationToken !== undefined && opts.activationToken !== this.activationSeq) {
      return false;
    }
    this.activationSeq += 1;
    if (!this.openState) {
      const active = this.win.document.activeElement;
      this.previousFocus = active instanceof HTMLElement && !this.element.contains(active) ? active : null;
      // Every closed-to-open transition honors the caller's opposite-pane
      // preference when provided, otherwise falls back to the persisted manual
      // side (or defaultSide). Never overwrites the persisted fallback side and
      // never jumps while already open.
      const targetSide = opts?.preferredSide ?? this.prefs.side;
      if (targetSide !== this.activeSide) {
        this.activeSide = targetSide;
        this.applyGeometry();
      }
    }
    const wasOpen = this.openState;
    this.openState = true;
    this.element.dataset.open = "true";
    this.syncTopInset();
    if (this.options.fitMobileVisualViewport) this.syncMobileVisualViewport();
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
      if (this.win.matchMedia?.(FULL_SCREEN_DRAWER).matches) coordinatorFor(this.win.document).cancel();
      else coordinatorFor(this.win.document).recheck();
      this.options.onOpenChange?.(true);
    }
    return true;
  }

  close(): void {
    if (this.disposed || !this.openState) return;
    const hadFocus = this.containsFocus();
    const restore = this.previousFocus;
    this.previousFocus = null;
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
    if (hadFocus && restore && restore.isConnected && !this.element.contains(restore)) {
      const isCoarseEditable = this.win.matchMedia?.("(pointer: coarse)").matches === true
        && (restore.tagName === "TEXTAREA" || restore.tagName === "INPUT");
      if (!isCoarseEditable) {
        restore.focus({ preventScroll: true });
      }
    }
  }

  setWidthPct(rawPct: number, persist = true): void {
    const clamped = clampDrawerWidthPct(rawPct);
    this.prefs = Object.freeze({ ...this.prefs, widthPct: clamped });
    this.applyGeometry();
    if (persist) this.savePrefs();
  }

  setSide(side: DrawerSide, explicitByUser = true): void {
    const changed = side !== this.activeSide;
    this.activeSide = side;
    if (explicitByUser) {
      this.prefs = Object.freeze({
        ...this.prefs,
        side,
        userChoseSide: true,
      });
    }
    this.applyGeometry();
    if (explicitByUser) this.savePrefs();
    if (changed || explicitByUser) {
      this.options.onSideChange?.(side, explicitByUser);
    }
  }

  /** Refreshes the dynamic top inset relative to `topAnchor()`. */
  syncTopInset(): void {
    const anchor = this.options.topAnchor?.();
    if (!anchor || !anchor.isConnected) {
      this.topInsetPx = undefined;
    } else {
      const bottom = Math.max(0, Math.ceil(anchor.getBoundingClientRect().bottom));
      this.topInsetPx = Math.min(bottom, 120);
    }
    this.syncDynamicCSS();
  }

  dispose(): void {
    if (this.disposed) return;
    this.close();
    this.disposed = true;
    for (const fn of this.cleanup.splice(0)) fn();
    this.dynamicStyleEl.remove();
    this.element.remove();
  }

  private syncMobileVisualViewport(): void {
    const vw = this.win.innerWidth || 0;
    const coarse = this.win.matchMedia?.("(pointer: coarse)").matches === true;
    if (!this.openState || (vw > 719 && !coarse)) {
      if (this.mobileVV !== undefined) {
        this.mobileVV = undefined;
        this.syncDynamicCSS();
      }
      return;
    }
    const vv = this.win.visualViewport;
    if (!vv || !(vv.height > 0)) return;
    const pinchZoomed = typeof vv.scale === "number" && vv.scale > 1.05;
    const innerH = this.win.innerHeight || vv.height;
    const kbInset = !pinchZoomed ? Math.max(0, Math.round(innerH - (vv.offsetTop + vv.height))) : 0;
    if (kbInset > 60) {
      const next = Object.freeze({
        top: Math.max(0, Math.round(vv.offsetTop)),
        height: Math.max(160, Math.round(vv.height)),
      });
      if (!this.mobileVV || this.mobileVV.top !== next.top || this.mobileVV.height !== next.height) {
        this.mobileVV = next;
        this.syncDynamicCSS();
      }
    } else if (this.mobileVV !== undefined) {
      this.mobileVV = undefined;
      this.syncDynamicCSS();
    }
  }

  private applyGeometry(): void {
    this.element.dataset.side = this.activeSide;
    this.resizeHandle.setAttribute("aria-valuenow", String(this.prefs.widthPct));
    this.syncDynamicCSS();
    if (this.openState) coordinatorFor(this.win.document).recheck();
    this.options.onGeometryChange?.(this.currentPrefs);
  }

  private syncDynamicCSS(): void {
    const sel = `.persea-docked-drawer[data-drawer-id="${this.drawerId}"]`;
    const decls = [`--persea-drawer-width: ${this.prefs.widthPct}vw;`];
    if (this.topInsetPx !== undefined) {
      decls.push(`--persea-drawer-top: ${this.topInsetPx}px;`);
    }
    const rules = [`${sel} { ${decls.join(" ")} }`];
    // The top-layer drawer and the Composer dock are in separate subtrees.
    rules.push(`body:has(${sel}[data-open="true"]) { --persea-open-drawer-${this.activeSide}: clamp(320px, ${this.prefs.widthPct}vw, min(85vw, calc(100vw - 160px))); }`);
    if (this.mobileVV) {
      rules.push(`${sel} { top: ${this.mobileVV.top}px; height: ${this.mobileVV.height}px; bottom: auto; padding-bottom: 0; }`);
    }
    this.dynamicStyleEl.textContent = rules.join("\n");
  }

  private hasSavedPrefs(): boolean {
    try {
      return this.win.localStorage?.getItem(this.options.storageKey) != null;
    } catch {
      return false;
    }
  }

  private readPrefs(): DrawerPrefs {
    try {
      return parseDrawerPrefs(this.win.localStorage?.getItem(this.options.storageKey), this.defaultSide);
    } catch {
      return parseDrawerPrefs(null, this.defaultSide);
    }
  }

  private savePrefs(): void {
    try {
      this.win.localStorage?.setItem(this.options.storageKey, JSON.stringify(this.prefs));
    } catch {
      // persistence is best-effort
    }
  }
}
