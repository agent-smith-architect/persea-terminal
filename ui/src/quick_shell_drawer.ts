import "./quick_shell_drawer.css";
import { boundedFetch } from "./bounded_fetch";
import { readScrollbackRows } from "./scrollback_preferences";
import { stageSessionAttachment } from "./image_staging_client";
import type { OperatorPreferencePort } from "./operator_preferences";
import type { SnippetServicePort } from "./snippet_client";
import type { FileLinkTarget } from "./terminal_links";
import { ephemeralFontContext } from "./terminal_font_preferences";
import {
  adoptEphemeralShell,
  createEphemeralShell,
  ephemeralErrorMessage,
  ephemeralServerStatus,
  formatEphemeralPath,
  listEphemeralShells,
  parseEphemeralAuthority,
  promoteEphemeralShell,
  scrapEphemeralShell,
  syntheticInventoryForEphemeral,
  type EphemeralAuthority,
  type EphemeralShellRecord,
  type EphemeralTarget,
} from "./quick_shell_client";
import { UnifiedPaneController, type InventorySnapshot } from "./unified_pane_controller";

export type QuickShellDock = "bottom" | "right";
export const QUICK_SHELL_SIZE_PRESETS = Object.freeze([35, 50, 70] as const);
export const QUICK_SHELL_MIN_BOTTOM_PCT = 25;
export const QUICK_SHELL_MAX_BOTTOM_PCT = 75;
export const QUICK_SHELL_DEFAULT_BOTTOM_PCT = 42;
export const QUICK_SHELL_MIN_RIGHT_PCT = 30;
export const QUICK_SHELL_MAX_RIGHT_PCT = 80;
export const QUICK_SHELL_DEFAULT_RIGHT_PCT = 45;

export const QUICK_SHELL_PREFS_KEY = "persea-quick-shell-prefs-v1";
export const QUICK_SHELL_TAB_STATE_KEY = "persea-quick-shell-tab-v1";

export type QuickShellPrefs = Readonly<{
  dock: QuickShellDock;
  bottomPct: number;
  rightPct: number;
}>;

export type QuickShellStateChange = Readonly<{
  open: boolean;
  live: boolean;
  minimized: boolean;
  busyAction: boolean;
}>;

export type QuickShellPromotedEvent = Readonly<{
  realm: string;
  server: string;
  name: string;
  sessionId: string;
  draftScope: string;
  split: boolean;
}>;

export type QuickShellSourceContext = Readonly<{
  realm?: string;
  server?: string;
  sourceBinding?: string;
}>;

export type QuickShellDrawerOptions = Readonly<{
  styleNonce: string;
  win?: Window;
  fetch?: typeof boundedFetch;
  preferences?: OperatorPreferencePort;
  snippets?: SnippetServicePort;
  filePreviewUrl?: string;
  fileBrowserRealms?: readonly string[];
  topAnchor?: () => HTMLElement | null;
  getSourceContext?: () => QuickShellSourceContext | undefined;
  canSplitPromoted?: () => boolean;
  onStateChange?: (state: QuickShellStateChange) => void;
  onRestoreWorkspaceFocus?: () => void;
  onPromoted?: (event: QuickShellPromotedEvent) => void;
  onToast?: (message: string) => void;
  beginFileActivation?: () => number;
  onOpenFile?: (target: FileLinkTarget, anchor?: Readonly<{ clientX?: number; activationToken?: number }>) => boolean;
  onBrowseFiles?: (realm: string, startPath?: string) => boolean;
}>;

type StoredTabShell = Readonly<{
  realm: string;
  server: string;
  sessionId: string;
  name: string;
  draftScope: string;
  authority: EphemeralAuthority;
  panePath?: string;
}>;

export function clampQuickShellSize(dock: QuickShellDock, raw: number): number {
  const fallback = dock === "bottom" ? QUICK_SHELL_DEFAULT_BOTTOM_PCT : QUICK_SHELL_DEFAULT_RIGHT_PCT;
  if (!Number.isFinite(raw)) return fallback;
  const min = dock === "bottom" ? QUICK_SHELL_MIN_BOTTOM_PCT : QUICK_SHELL_MIN_RIGHT_PCT;
  const max = dock === "bottom" ? QUICK_SHELL_MAX_BOTTOM_PCT : QUICK_SHELL_MAX_RIGHT_PCT;
  return Math.round(Math.min(max, Math.max(min, raw)));
}

export function parseQuickShellPrefs(raw: string | null | undefined): QuickShellPrefs {
  const defaults: QuickShellPrefs = Object.freeze({
    dock: "bottom",
    bottomPct: QUICK_SHELL_DEFAULT_BOTTOM_PCT,
    rightPct: QUICK_SHELL_DEFAULT_RIGHT_PCT,
  });
  if (!raw) return defaults;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return defaults;
    const dock: QuickShellDock = parsed.dock === "right" ? "right" : "bottom";
    const bottomPct = typeof parsed.bottomPct === "number"
      ? clampQuickShellSize("bottom", parsed.bottomPct)
      : QUICK_SHELL_DEFAULT_BOTTOM_PCT;
    const rightPct = typeof parsed.rightPct === "number"
      ? clampQuickShellSize("right", parsed.rightPct)
      : QUICK_SHELL_DEFAULT_RIGHT_PCT;
    return Object.freeze({ dock, bottomPct, rightPct });
  } catch {
    return defaults;
  }
}

function safeLocalStorage(win: Window): Storage | undefined {
  try { return win.localStorage; } catch { return undefined; }
}

function safeSessionStorage(win: Window): Storage | undefined {
  try { return win.sessionStorage; } catch { return undefined; }
}

function readTabShell(win: Window): StoredTabShell | undefined {
  const store = safeSessionStorage(win);
  if (!store) return undefined;
  try {
    const raw = store.getItem(QUICK_SHELL_TAB_STATE_KEY);
    if (!raw) return undefined;
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!obj || typeof obj !== "object") return undefined;
    const authority = parseEphemeralAuthority(obj.authority);
    if (!authority || typeof obj.realm !== "string" || typeof obj.server !== "string"
      || typeof obj.sessionId !== "string" || typeof obj.name !== "string" || typeof obj.draftScope !== "string") {
      return undefined;
    }
    return Object.freeze({
      realm: obj.realm,
      server: obj.server,
      sessionId: obj.sessionId,
      name: obj.name,
      draftScope: obj.draftScope,
      authority,
      ...(typeof obj.panePath === "string" && obj.panePath ? { panePath: obj.panePath } : {}),
    });
  } catch {
    return undefined;
  }
}

function writeTabShell(win: Window, shell: EphemeralShellRecord | undefined): void {
  const store = safeSessionStorage(win);
  if (!store) return;
  try {
    if (!shell) {
      store.removeItem(QUICK_SHELL_TAB_STATE_KEY);
      return;
    }
    const payload: StoredTabShell = {
      realm: shell.realm,
      server: shell.server,
      sessionId: shell.sessionId,
      name: shell.name,
      draftScope: shell.draftScope,
      authority: shell.authority,
      ...(shell.panePath ? { panePath: shell.panePath } : {}),
    };
    store.setItem(QUICK_SHELL_TAB_STATE_KEY, JSON.stringify(payload));
  } catch { /* degraded storage stays in memory */ }
}

/**
 * Non-disturbing, resizable top-layer Quick Shell overlay drawer backed by a
 * broker-owned ephemeral tmux session.
 *
 * Lifecycle discipline:
 * - No idle auto-close while the tab is open (drawer open OR minimized).
 * - Minimize (`_`) hides the drawer while keeping the WebSocket live (`setPresented(false)`).
 * - Scrap (`×`) destroys the ephemeral tmux session (instant if idle; inline
 *   2-tap confirm if a foreground command is running).
 * - `exit` / `Ctrl-D` naturally ends the session and closes the drawer cleanly.
 * - `Keep` promotes the session in place into a permanent tmux session.
 */
export class QuickShellDrawer {
  readonly element: HTMLElement;

  private readonly win: Window;
  private readonly fetcher: typeof boundedFetch;
  private readonly nativePopover: boolean;
  private readonly resizeHandle: HTMLDivElement;
  private readonly contextEl: HTMLElement;
  private readonly realmSelect: HTMLSelectElement;
  private readonly statusEl: HTMLElement;
  private readonly keepBtn: HTMLButtonElement;
  private readonly flipBtn: HTMLButtonElement;
  private readonly minimizeBtn: HTMLButtonElement;
  private readonly scrapBtn: HTMLButtonElement;
  private readonly presetBtns = new Map<number, HTMLButtonElement>();
  private readonly keepBar: HTMLFormElement;
  private readonly keepInput: HTMLInputElement;
  private readonly keepSubmitBtn: HTMLButtonElement;
  private readonly keepSplitBtn: HTMLButtonElement;
  private readonly keepErrorEl: HTMLElement;
  private readonly scrapConfirmBar: HTMLElement;
  private readonly scrapConfirmMsg: HTMLElement;
  private readonly scrapConfirmBtn: HTMLButtonElement;
  private readonly scrapCancelBtn: HTMLButtonElement;
  private readonly terminalHost: HTMLElement;
  private readonly emptyPanel: HTMLElement;
  private readonly emptyMsg: HTMLElement;
  private readonly emptyRetryBtn: HTMLButtonElement;
  private readonly cleanup: Array<() => void> = [];

  private prefs: QuickShellPrefs;
  private targets: readonly EphemeralTarget[] = Object.freeze([]);
  private selectedTargetKey = "";
  private activeShell?: EphemeralShellRecord;
  private controller?: UnifiedPaneController;
  private openState = false;
  private pendingInitialFocus = false;
  private busyAction = false;
  private scrapping = false;
  private promoting = false;
  private keepOpen = false;
  private scrapConfirmOpen = false;
  private disposed = false;
  private dragPointerId?: number;
  private launchAbort?: AbortController;
  private probeAbort?: AbortController;
  private probePromise?: Promise<"attached" | "missing" | "error">;
  private probeRetryTimer?: ReturnType<typeof setTimeout>;
  private probeRetryAttempt = 0;
  private syntheticGen = 0;

  constructor(private readonly options: QuickShellDrawerOptions) {
    this.win = options.win ?? window;
    this.fetcher = options.fetch ?? boundedFetch;
    this.prefs = this.readPrefs();

    const doc = this.win.document;
    const aside = doc.createElement("aside");
    aside.className = "persea-quick-shell";
    aside.setAttribute("role", "region");
    aside.setAttribute("aria-label", "Quick shell");
    this.nativePopover = typeof (aside as HTMLElement & { showPopover?: () => void }).showPopover === "function";
    if (this.nativePopover) {
      aside.setAttribute("popover", "manual");
    } else {
      aside.hidden = true;
    }

    const resizeHandle = doc.createElement("div");
    resizeHandle.className = "persea-quick-shell__resize";
    resizeHandle.setAttribute("role", "separator");
    resizeHandle.setAttribute("aria-label", "Resize quick shell drawer");
    resizeHandle.tabIndex = 0;

    const surface = doc.createElement("div");
    surface.className = "persea-quick-shell__surface";

    // Header
    const header = doc.createElement("header");
    header.className = "persea-quick-shell__header";

    const identity = doc.createElement("div");
    identity.className = "persea-quick-shell__identity";

    const badge = doc.createElement("span");
    badge.className = "persea-quick-shell__badge";
    const dot = doc.createElement("span");
    dot.className = "persea-quick-shell__dot";
    dot.setAttribute("aria-hidden", "true");
    badge.append(dot, doc.createTextNode("Ephemeral"));

    const realmSelect = doc.createElement("select");
    realmSelect.className = "persea-quick-shell__realm-select";
    realmSelect.setAttribute("aria-label", "Quick shell realm");
    realmSelect.hidden = true;
    realmSelect.addEventListener("change", () => {
      this.selectedTargetKey = realmSelect.value;
    });

    const contextEl = doc.createElement("span");
    contextEl.className = "persea-quick-shell__context";

    const statusEl = doc.createElement("span");
    statusEl.className = "persea-quick-shell__status";
    statusEl.setAttribute("role", "status");
    statusEl.setAttribute("aria-live", "polite");

    identity.append(badge, realmSelect, contextEl, statusEl);

    const actions = doc.createElement("div");
    actions.className = "persea-quick-shell__actions";

    const keepBtn = doc.createElement("button");
    keepBtn.type = "button";
    keepBtn.className = "persea-quick-shell__btn persea-quick-shell__btn--keep";
    keepBtn.textContent = "Keep";
    keepBtn.title = "Promote this ephemeral shell to a permanent tmux session";
    keepBtn.setAttribute("aria-expanded", "false");
    keepBtn.addEventListener("click", () => this.toggleKeepBar());

    const presets = doc.createElement("div");
    presets.className = "persea-quick-shell__presets";
    presets.setAttribute("role", "group");
    presets.setAttribute("aria-label", "Quick shell size");
    for (const pct of QUICK_SHELL_SIZE_PRESETS) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "persea-quick-shell__btn persea-quick-shell__btn--preset";
      btn.textContent = `${pct}%`;
      btn.dataset.sizePct = String(pct);
      btn.setAttribute("aria-label", `Set quick shell size to ${pct} percent`);
      btn.addEventListener("click", () => this.setSizePct(pct, true));
      this.presetBtns.set(pct, btn);
      presets.append(btn);
    }

    const flipBtn = doc.createElement("button");
    flipBtn.type = "button";
    flipBtn.className = "persea-quick-shell__btn persea-quick-shell__btn--flip";
    flipBtn.addEventListener("click", () => {
      const next: QuickShellDock = this.prefs.dock === "bottom" ? "right" : "bottom";
      this.setDock(next, true);
    });

    const minimizeBtn = doc.createElement("button");
    minimizeBtn.type = "button";
    minimizeBtn.className = "persea-quick-shell__btn persea-quick-shell__btn--minimize";
    minimizeBtn.textContent = "\u2014";
    minimizeBtn.setAttribute("aria-label", "Minimize quick shell");
    minimizeBtn.title = "Minimize quick shell (keeps shell running)";
    minimizeBtn.addEventListener("click", () => this.minimize());

    const scrapBtn = doc.createElement("button");
    scrapBtn.type = "button";
    scrapBtn.className = "persea-quick-shell__btn persea-quick-shell__btn--scrap";
    scrapBtn.textContent = "\u00d7";
    scrapBtn.setAttribute("aria-label", "Scrap quick shell");
    scrapBtn.title = "Scrap quick shell (destroys ephemeral tmux session)";
    scrapBtn.addEventListener("click", () => { void this.requestScrap(false); });

    actions.append(keepBtn, presets, flipBtn, minimizeBtn, scrapBtn);
    header.append(identity, actions);

    // Inline Keep (promote) bar
    const keepBar = doc.createElement("form");
    keepBar.className = "persea-quick-shell__bar";
    keepBar.hidden = true;
    const keepInputId = `persea-qs-keep-${Math.random().toString(36).slice(2, 8)}`;
    const keepLabel = doc.createElement("label");
    keepLabel.className = "persea-quick-shell__label";
    keepLabel.htmlFor = keepInputId;
    keepLabel.textContent = "Keep as session";
    const keepInput = doc.createElement("input");
    keepInput.id = keepInputId;
    keepInput.type = "text";
    keepInput.className = "persea-quick-shell__input";
    keepInput.placeholder = "session-name";
    keepInput.maxLength = 64;
    keepInput.required = true;
    keepInput.autocomplete = "off";
    const keepSubmitBtn = doc.createElement("button");
    keepSubmitBtn.type = "submit";
    keepSubmitBtn.className = "persea-quick-shell__btn persea-quick-shell__btn--primary";
    keepSubmitBtn.textContent = "Keep";
    const keepSplitBtn = doc.createElement("button");
    keepSplitBtn.type = "button";
    keepSplitBtn.className = "persea-quick-shell__btn";
    keepSplitBtn.textContent = "Keep & Split";
    keepSplitBtn.addEventListener("click", () => { void this.submitKeep(true); });
    const keepCancelBtn = doc.createElement("button");
    keepCancelBtn.type = "button";
    keepCancelBtn.className = "persea-quick-shell__btn";
    keepCancelBtn.textContent = "Cancel";
    keepCancelBtn.addEventListener("click", () => {
      this.closeKeepBar();
      this.focusTerminal();
    });
    const keepErrorEl = doc.createElement("span");
    keepErrorEl.className = "persea-quick-shell__bar-err";
    keepErrorEl.id = `${keepInputId}-err`;
    keepErrorEl.setAttribute("role", "alert");
    keepBar.append(keepLabel, keepInput, keepSubmitBtn, keepSplitBtn, keepCancelBtn, keepErrorEl);
    keepBar.addEventListener("submit", (event) => {
      event.preventDefault();
      void this.submitKeep(false);
    });

    // Inline busy-command Scrap confirmation bar
    const scrapConfirmBar = doc.createElement("div");
    scrapConfirmBar.className = "persea-quick-shell__bar persea-quick-shell__bar--warn";
    scrapConfirmBar.setAttribute("role", "alert");
    scrapConfirmBar.hidden = true;
    const scrapConfirmMsg = doc.createElement("span");
    scrapConfirmMsg.className = "persea-quick-shell__bar-msg";
    const scrapConfirmBtn = doc.createElement("button");
    scrapConfirmBtn.type = "button";
    scrapConfirmBtn.className = "persea-quick-shell__btn persea-quick-shell__btn--danger";
    scrapConfirmBtn.textContent = "Scrap anyway";
    scrapConfirmBtn.addEventListener("click", () => { void this.requestScrap(true); });
    const scrapCancelBtn = doc.createElement("button");
    scrapCancelBtn.type = "button";
    scrapCancelBtn.className = "persea-quick-shell__btn";
    scrapCancelBtn.textContent = "Cancel";
    scrapCancelBtn.addEventListener("click", () => {
      this.closeScrapConfirmBar();
      this.focusTerminal();
    });
    scrapConfirmBar.append(scrapConfirmMsg, scrapConfirmBtn, scrapCancelBtn);

    // Body
    const body = doc.createElement("div");
    body.className = "persea-quick-shell__body";
    const terminalHost = doc.createElement("div");
    terminalHost.className = "persea-quick-shell__terminal-host";
    const emptyPanel = doc.createElement("div");
    emptyPanel.className = "persea-quick-shell__empty";
    emptyPanel.hidden = true;
    const emptyMsg = doc.createElement("p");
    emptyMsg.setAttribute("role", "status");
    emptyMsg.setAttribute("aria-live", "polite");
    const emptyRetryBtn = doc.createElement("button");
    emptyRetryBtn.type = "button";
    emptyRetryBtn.className = "persea-quick-shell__btn persea-quick-shell__btn--primary";
    emptyRetryBtn.textContent = "Start quick shell";
    emptyRetryBtn.addEventListener("click", () => { void this.launchNew(); });
    emptyPanel.append(emptyMsg, emptyRetryBtn);
    body.append(terminalHost, emptyPanel);

    surface.append(header, keepBar, scrapConfirmBar, body);
    aside.append(resizeHandle, surface);
    doc.body.append(aside);

    this.element = aside;
    this.resizeHandle = resizeHandle;
    this.contextEl = contextEl;
    this.realmSelect = realmSelect;
    this.statusEl = statusEl;
    this.keepBtn = keepBtn;
    this.flipBtn = flipBtn;
    this.minimizeBtn = minimizeBtn;
    this.scrapBtn = scrapBtn;
    this.keepBar = keepBar;
    this.keepInput = keepInput;
    this.keepSubmitBtn = keepSubmitBtn;
    this.keepSplitBtn = keepSplitBtn;
    this.keepErrorEl = keepErrorEl;
    this.scrapConfirmBar = scrapConfirmBar;
    this.scrapConfirmMsg = scrapConfirmMsg;
    this.scrapConfirmBtn = scrapConfirmBtn;
    this.scrapCancelBtn = scrapCancelBtn;
    this.terminalHost = terminalHost;
    this.emptyPanel = emptyPanel;
    this.emptyMsg = emptyMsg;
    this.emptyRetryBtn = emptyRetryBtn;

    this.applyGeometry();
    this.syncControls();

    // Keyboard isolation:
    // - Never intercept Escape when focus is inside xterm (vim/shell/fzf need Escape).
    // - Escape inside inline Keep or Scrap-confirm bars cancels that bar and refocuses xterm.
    // - Escape on drawer chrome (header/empty panel) minimizes the drawer cleanly.
    // - Do not stop propagation for ordinary keys so bubble-phase modifier listeners
    //   on window (e.g. file-link Ctrl/Cmd hover in unified_terminal_page.ts) stay intact.
    const onAsideKeyDown = (event: KeyboardEvent) => {
      if (!this.openState) return;
      const active = this.win.document.activeElement;
      if (!active || !aside.contains(active)) return;
      if (event.code === "F6" && event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey) {
        return;
      }
      if (event.key === "Escape") {
        if (this.keepOpen && keepBar.contains(active)) {
          event.preventDefault();
          event.stopPropagation();
          this.closeKeepBar();
          this.focusTerminal();
          return;
        }
        if (this.scrapConfirmOpen && scrapConfirmBar.contains(active)) {
          event.preventDefault();
          event.stopPropagation();
          this.closeScrapConfirmBar();
          this.focusTerminal();
          return;
        }
        if (!terminalHost.contains(active)) {
          event.preventDefault();
          event.stopPropagation();
          this.minimize();
          return;
        }
        return;
      }
    };
    aside.addEventListener("keydown", onAsideKeyDown);

    const onDocumentFocusIn = (event: FocusEvent) => {
      if (!this.pendingInitialFocus) return;
      const target = event.target;
      if (target instanceof Node && !aside.contains(target)) {
        this.pendingInitialFocus = false;
      }
    };
    doc.addEventListener("focusin", onDocumentFocusIn);

    const onViewportChange = () => {
      if (!this.disposed) this.applyViewportInsets();
    };
    const onRecoverResume = () => {
      if (this.disposed || this.activeShell) return;
      if (this.win.document.visibilityState === "hidden") return;
      if (readTabShell(this.win)) {
        this.probeRetryAttempt = 0;
        void this.probeResumable();
      }
    };
    this.win.addEventListener("resize", onViewportChange);
    this.win.addEventListener("online", onRecoverResume);
    doc.addEventListener("visibilitychange", onRecoverResume);
    const vv = this.win.visualViewport;
    vv?.addEventListener("resize", onViewportChange);
    vv?.addEventListener("scroll", onViewportChange);

    // Drag & keyboard resize handle
    const onPointerDown = (event: PointerEvent) => {
      if (!event.isPrimary || event.button !== 0 || this.disposed) return;
      event.preventDefault();
      this.dragPointerId = event.pointerId;
      aside.dataset.dragging = "true";
      try { resizeHandle.setPointerCapture(event.pointerId); } catch { /* synthetic events may omit capture */ }
    };
    const onPointerMove = (event: PointerEvent) => {
      if (this.dragPointerId === undefined || event.pointerId !== this.dragPointerId) return;
      if (this.prefs.dock === "bottom") {
        const vh = this.win.innerHeight;
        if (!(vh > 0)) return;
        const pct = ((vh - event.clientY) / vh) * 100;
        this.setSizePct(pct, false);
      } else {
        const vw = this.win.innerWidth;
        if (!(vw > 0)) return;
        const pct = ((vw - event.clientX) / vw) * 100;
        this.setSizePct(pct, false);
      }
    };
    const finishDrag = (event: PointerEvent) => {
      if (this.dragPointerId === undefined || event.pointerId !== this.dragPointerId) return;
      this.dragPointerId = undefined;
      delete aside.dataset.dragging;
      this.savePrefs();
    };
    const onHandleKeyDown = (event: KeyboardEvent) => {
      if (this.prefs.dock === "bottom") {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        event.stopPropagation();
        this.setSizePct(this.prefs.bottomPct + (event.key === "ArrowUp" ? 5 : -5), true);
      } else {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        event.stopPropagation();
        this.setSizePct(this.prefs.rightPct + (event.key === "ArrowLeft" ? 5 : -5), true);
      }
    };
    resizeHandle.addEventListener("pointerdown", onPointerDown);
    resizeHandle.addEventListener("pointermove", onPointerMove);
    resizeHandle.addEventListener("pointerup", finishDrag);
    resizeHandle.addEventListener("pointercancel", finishDrag);
    resizeHandle.addEventListener("keydown", onHandleKeyDown);

    this.cleanup.push(
      () => aside.removeEventListener("keydown", onAsideKeyDown),
      () => doc.removeEventListener("focusin", onDocumentFocusIn),
      () => this.win.removeEventListener("resize", onViewportChange),
      () => this.win.removeEventListener("online", onRecoverResume),
      () => doc.removeEventListener("visibilitychange", onRecoverResume),
      () => vv?.removeEventListener("resize", onViewportChange),
      () => vv?.removeEventListener("scroll", onViewportChange),
      () => resizeHandle.removeEventListener("pointerdown", onPointerDown),
      () => resizeHandle.removeEventListener("pointermove", onPointerMove),
      () => resizeHandle.removeEventListener("pointerup", finishDrag),
      () => resizeHandle.removeEventListener("pointercancel", finishDrag),
      () => resizeHandle.removeEventListener("keydown", onHandleKeyDown),
    );
  }

  get isOpen(): boolean { return this.openState; }
  get isLive(): boolean { return Boolean(this.activeShell); }
  get isMinimized(): boolean { return !this.openState && this.isLive; }
  get dock(): QuickShellDock { return this.prefs.dock; }

  containsFocus(): boolean {
    if (!this.openState) return false;
    const active = this.win.document.activeElement;
    return active instanceof Node && this.element.contains(active);
  }

  setTargets(targets: readonly EphemeralTarget[]): void {
    this.targets = Object.freeze([...targets]);
    const validKeys = new Set(targets.map((t) => `${t.realm}\0${t.server}`));
    if (!validKeys.has(this.selectedTargetKey)) {
      this.selectedTargetKey = targets[0] ? `${targets[0].realm}\0${targets[0].server}` : "";
    }
    this.renderRealmSelector();
    this.syncControls();
  }

  /**
   * Checks tab-scoped sessionStorage for a quick shell that survived a page
   * reload or navigation within the broker's detached grace window. When found
   * alive, attaches immediately in minimized mode (`setPresented(false)`) so
   * the broker sees a live WebSocket lease and will NEVER reap the shell while
   * this tab remains open, while keeping the drawer unobtrusive until clicked.
   * On transient errors, preserves the stored hint and schedules bounded
   * exponential retries (plus online/visibility recovery) so a reload during a
   * brief broker outage never orphans the live shell.
   */
  probeResumable(): Promise<"attached" | "missing" | "error"> {
    if (this.disposed) return Promise.resolve("missing");
    if (this.activeShell) return Promise.resolve("attached");
    if (this.probePromise) return this.probePromise;
    const stored = readTabShell(this.win);
    if (!stored) return Promise.resolve("missing");
    this.clearProbeRetry();
    this.probeAbort?.abort();
    const abort = new AbortController();
    this.probeAbort = abort;
    const run = (async (): Promise<"attached" | "missing" | "error"> => {
      try {
        const listed = await listEphemeralShells(this.fetcher, abort.signal);
        if (this.disposed || abort.signal.aborted) return "error";
        if (this.activeShell) return "attached";
        let match = listed.shells.find((candidate) => candidate.draftScope === stored.draftScope);
        if (match) {
          if (match.unified?.state === "adoptable") {
            const adopted = await adoptEphemeralShell(match, readScrollbackRows(), this.fetcher, abort.signal);
            if (this.disposed || abort.signal.aborted) return "error";
            if (this.activeShell) return "attached";
            if (adopted) {
              try {
                const refreshed = await listEphemeralShells(this.fetcher, abort.signal);
                const updated = refreshed.shells.find((candidate) => candidate.draftScope === stored.draftScope);
                if (updated) match = updated;
              } catch { /* attach with existing minted handle */ }
            }
          }
          if (this.disposed || abort.signal.aborted) return "error";
          if (this.activeShell) return "attached";
          this.probeRetryAttempt = 0;
          this.attachShell(match);
          return "attached";
        }
        if (ephemeralServerStatus(listed, stored.realm, stored.server) !== "error") {
          this.probeRetryAttempt = 0;
          writeTabShell(this.win, undefined);
          return "missing";
        }
        this.scheduleProbeRetry();
        return "error";
      } catch {
        if (!this.disposed && !abort.signal.aborted) {
          this.scheduleProbeRetry();
        }
        return "error";
      }
    })();
    const wrapped = run.finally(() => {
      if (this.probePromise === wrapped) this.probePromise = undefined;
    });
    this.probePromise = wrapped;
    return wrapped;
  }

  private clearProbeRetry(): void {
    if (this.probeRetryTimer !== undefined) {
      clearTimeout(this.probeRetryTimer);
      this.probeRetryTimer = undefined;
    }
  }

  private scheduleProbeRetry(): void {
    if (this.disposed || this.activeShell || this.probeRetryTimer !== undefined) return;
    const delays = [1500, 3000, 6000, 12000];
    if (this.probeRetryAttempt >= delays.length) return;
    const delayMs = delays[this.probeRetryAttempt] ?? 12000;
    this.probeRetryAttempt += 1;
    this.probeRetryTimer = setTimeout(() => {
      this.probeRetryTimer = undefined;
      if (!this.disposed && !this.activeShell && readTabShell(this.win)) {
        void this.probeResumable();
      }
    }, delayMs);
  }

  /**
   * Header trigger action:
   * - Open → minimizes (keeps shell running, never scraps silently).
   * - Minimized live → shows drawer immediately & focuses xterm.
   * - No shell → opens drawer and spawns a fresh ephemeral tmux session.
   */
  async toggle(): Promise<void> {
    if (this.disposed) return;
    if (this.openState) {
      this.minimize();
      return;
    }
    await this.open();
  }

  /**
   * Keyboard chord action (`Alt+Shift+F6, T`):
   * - Open and unfocused before the chord → focuses the quick shell instead of minimizing it.
   * - Open and already focused before the chord → minimizes cleanly.
   * - Closed / minimized → opens and focuses.
   */
  async toggleFromShortcut(wasFocusedBeforeChord?: boolean): Promise<void> {
    if (this.disposed) return;
    if (this.openState) {
      const hadFocus = wasFocusedBeforeChord ?? this.containsFocus();
      if (!hadFocus) {
        this.pendingInitialFocus = true;
        this.focusTerminal();
        return;
      }
      this.minimize();
      return;
    }
    await this.open();
  }

  async open(): Promise<void> {
    if (this.disposed) return;
    this.pendingInitialFocus = true;
    this.showSurface();
    if (!this.activeShell && (this.probePromise || readTabShell(this.win))) {
      this.statusEl.textContent = "Reconnecting\u2026";
      this.syncControls();
      const probeResult = await (this.probePromise ?? this.probeResumable());
      if (this.disposed) return;
      this.statusEl.textContent = "";
      if (probeResult === "error" && !this.activeShell) {
        this.showEmptyState(ephemeralErrorMessage("broker_unavailable", "create"));
        this.syncControls();
        this.emitState();
        return;
      }
    }
    if (this.activeShell && this.controller) {
      this.controller.setPresented(true);
      this.syncControls();
      this.emitState();
      this.focusTerminal();
      void this.refreshActiveContext(this.activeShell.draftScope);
      return;
    }
    await this.launchNew();
  }

  minimize(): void {
    if (this.disposed || !this.openState) return;
    this.pendingInitialFocus = false;
    this.closeKeepBar();
    this.closeScrapConfirmBar();
    this.hideSurface();
    this.controller?.setPresented(false);
    this.syncControls();
    this.emitState();
    this.options.onRestoreWorkspaceFocus?.();
  }

  suspend(): void {
    if (this.disposed) return;
    this.controller?.suspend();
  }

  resume(skipSourceRemint: boolean): void {
    if (this.disposed || !this.controller || !this.controller.isSuspended()) return;
    this.controller.resume({
      quiet: true,
      skipSourceRemint,
    });
  }

  async requestScrap(force: boolean): Promise<void> {
    if (this.disposed || this.scrapping || this.promoting) return;
    const shell = this.activeShell;
    if (!shell) {
      this.closeAndReset();
      return;
    }
    this.scrapping = true;
    this.busyAction = true;
    this.closeKeepBar();
    if (force) this.closeScrapConfirmBar();
    this.statusEl.textContent = "Scrapping\u2026";
    this.syncControls();
    this.emitState();
    try {
      const outcome = await scrapEphemeralShell({
        realm: shell.realm,
        server: shell.server,
        authority: shell.authority,
        force,
      }, this.fetcher);
      if (this.disposed) return;
      if (outcome.kind === "command_running") {
        this.statusEl.textContent = "";
        this.openScrapConfirmBar(outcome.command);
        return;
      }
      if (outcome.kind === "error") {
        if (outcome.code === "not_ephemeral" || outcome.code === "session_gone") {
          this.teardownActiveShell();
          this.closeAndReset();
          this.options.onToast?.(ephemeralErrorMessage(outcome.code, "scrap"));
          return;
        }
        this.statusEl.textContent = ephemeralErrorMessage(outcome.code, "scrap");
        return;
      }
      this.teardownActiveShell();
      this.closeAndReset();
      this.options.onToast?.(outcome.alreadyGone ? "Quick shell ended" : "Quick shell scrapped");
    } catch {
      if (!this.disposed) this.statusEl.textContent = "Could not scrap quick shell. Try again.";
    } finally {
      this.scrapping = false;
      this.busyAction = false;
      if (!this.disposed) {
        this.syncControls();
        this.emitState();
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.pendingInitialFocus = false;
    this.clearProbeRetry();
    this.launchAbort?.abort();
    this.probeAbort?.abort();
    for (const off of this.cleanup) off();
    this.cleanup.length = 0;
    // Dispose the local controller cleanly WITHOUT calling DELETE: accidental
    // reloads stay resumable within the broker's detached grace window, while
    // genuinely closed tabs are reaped cleanly by the broker.
    if (this.controller) {
      this.controller.dispose("page_hidden");
      this.controller = undefined;
    }
    this.activeShell = undefined;
    this.hideSurface();
    this.element.remove();
  }

  private pickLaunchTarget(): { realm: string; server: string; sourceBinding?: string } | undefined {
    const source = this.options.getSourceContext?.();
    if (source?.realm) {
      const exact = this.targets.find((t) => t.realm === source.realm && (!source.server || t.server === source.server));
      if (exact) {
        return {
          realm: exact.realm,
          server: exact.server,
          ...(source.sourceBinding ? { sourceBinding: source.sourceBinding } : {}),
        };
      }
    }
    const chosen = this.targets.find((t) => `${t.realm}\0${t.server}` === this.selectedTargetKey) ?? this.targets[0];
    if (!chosen) return undefined;
    const sameSource = source && source.realm === chosen.realm && (!source.server || source.server === chosen.server)
      ? source.sourceBinding
      : undefined;
    return {
      realm: chosen.realm,
      server: chosen.server,
      ...(sameSource ? { sourceBinding: sameSource } : {}),
    };
  }

  private async launchNew(): Promise<void> {
    if (this.disposed || this.busyAction) return;
    const target = this.pickLaunchTarget();
    if (!target) {
      this.showEmptyState("Quick shell is unavailable on this host.");
      return;
    }
    this.launchAbort?.abort();
    const abort = new AbortController();
    this.launchAbort = abort;
    this.busyAction = true;
    this.emptyPanel.hidden = true;
    this.statusEl.textContent = "Starting\u2026";
    this.contextEl.textContent = target.realm;
    this.syncControls();
    this.emitState();
    try {
      const outcome = await createEphemeralShell(target, this.fetcher, abort.signal);
      if (this.disposed || abort.signal.aborted) return;
      if (outcome.kind === "error") {
        this.statusEl.textContent = "";
        this.showEmptyState(ephemeralErrorMessage(outcome.code, "create"));
        return;
      }
      this.statusEl.textContent = "";
      this.attachShell(outcome.shell);
    } catch {
      if (!this.disposed && !abort.signal.aborted) {
        this.statusEl.textContent = "";
        this.showEmptyState("Could not start quick shell. Try again.");
      }
    } finally {
      if (this.launchAbort === abort) this.launchAbort = undefined;
      this.busyAction = false;
      if (!this.disposed) {
        this.syncControls();
        this.emitState();
      }
    }
  }

  private attachShell(shell: EphemeralShellRecord): void {
    this.clearProbeRetry();
    this.teardownActiveShell();
    this.activeShell = shell;
    writeTabShell(this.win, shell);
    this.emptyPanel.hidden = true;
    this.terminalHost.replaceChildren();
    this.updateContextLabel(shell);

    const resolveInventory = async (signal: AbortSignal, newerThan: number): Promise<InventorySnapshot> => {
      const listed = await listEphemeralShells(this.fetcher, signal);
      this.syntheticGen = Math.max(this.syntheticGen + 1, newerThan + 1);
      const updated = listed.shells.find((candidate) => candidate.draftScope === shell.draftScope);
      if (updated && this.activeShell?.draftScope === shell.draftScope) {
        this.activeShell = updated;
        writeTabShell(this.win, updated);
        this.updateContextLabel(updated);
      }
      return Object.freeze({
        generation: this.syntheticGen,
        readOrder: this.syntheticGen,
        inventory: syntheticInventoryForEphemeral(listed, shell.realm, shell.server),
      });
    };

    const controller = new UnifiedPaneController({
      root: this.terminalHost,
      styleNonce: this.options.styleNonce,
      capabilityMode: "control",
      engine: "unified-dev",
      historyRows: readScrollbackRows(),
      initialHandle: shell.handle,
      incarnationKey: shell.draftScope,
      initialIdentity: Object.freeze({
        selector: Object.freeze({ realm: shell.realm, server: shell.server, name: shell.name }),
        incarnationKey: shell.draftScope,
        sessionId: shell.sessionId,
      }),
      identityVerified: true,
      initialSnapshotGeneration: this.syntheticGen,
      resolveInventory,
      sessionName: "Quick shell",
      ...(shell.canStageImages ? { imageRealm: shell.realm } : {}),
      composerStorageScope: shell.draftScope,
      fontScopeContext: ephemeralFontContext("quick-shell"),
      ...(shell.canStageImages ? {
        stageImage: (file, signal) => stageSessionAttachment(shell.realm, file, signal),
        stageImageForRealm: (realm, file, signal) => stageSessionAttachment(realm, file, signal),
      } : {}),
      ...(this.options.snippets ? { snippets: this.options.snippets } : {}),
      ...(this.options.preferences ? { preferences: this.options.preferences } : {}),
      workspaceCell: true,
      ...(this.options.filePreviewUrl ? { filePreviewUrl: this.options.filePreviewUrl } : {}),
      ...(this.options.fileBrowserRealms ? { fileBrowserRealms: this.options.fileBrowserRealms } : {}),
      paneRealm: shell.realm,
      ...(shell.panePath && !shell.panePathLossy ? { panePath: shell.panePath, panePathKnown: true } : {}),
      ...(this.options.beginFileActivation ? { beginFileActivation: this.options.beginFileActivation } : {}),
      ...(this.options.onOpenFile ? { onOpenFile: this.options.onOpenFile } : {}),
      ...(this.options.onBrowseFiles ? { onBrowseFiles: this.options.onBrowseFiles } : {}),
      claimFocusOnCommit: () => {
        if (!this.openState || this.keepOpen || this.scrapConfirmOpen) return false;
        if (this.containsFocus()) {
          this.pendingInitialFocus = false;
          return true;
        }
        if (this.pendingInitialFocus) {
          this.pendingInitialFocus = false;
          return true;
        }
        return false;
      },
      observer: {
        identityResolve: (outcome) => {
          if (outcome === "session_gone") {
            this.handleNaturalExit(shell.draftScope);
          }
        },
        transportClosed: (_gen, reason) => {
          if (reason === "stale_target" || reason === "generation_failed" || reason === "unified_unavailable") {
            void this.verifyNaturalExit(shell.draftScope);
          }
        },
      },
    });
    this.controller = controller;
    controller.connect();
    controller.setPresented(this.openState);
    this.syncControls();
    this.emitState();
    if (this.openState && this.pendingInitialFocus) this.focusTerminal();
  }

  private async refreshActiveContext(draftScope: string): Promise<void> {
    if (this.disposed || this.activeShell?.draftScope !== draftScope) return;
    try {
      const listed = await listEphemeralShells(this.fetcher);
      if (this.disposed || this.activeShell?.draftScope !== draftScope) return;
      const updated = listed.shells.find((candidate) => candidate.draftScope === draftScope);
      if (!updated) return;
      this.activeShell = updated;
      writeTabShell(this.win, updated);
      this.updateContextLabel(updated);
      this.controller?.updatePanePath(
        draftScope,
        updated.panePath && !updated.panePathLossy ? updated.panePath : undefined,
      );
    } catch { /* best-effort header CWD refresh */ }
  }

  private async verifyNaturalExit(draftScope: string): Promise<void> {
    if (this.disposed || this.scrapping || this.promoting || this.activeShell?.draftScope !== draftScope) return;
    const shell = this.activeShell;
    try {
      const listed = await listEphemeralShells(this.fetcher);
      if (this.disposed || this.scrapping || this.promoting || this.activeShell?.draftScope !== draftScope) return;
      if (ephemeralServerStatus(listed, shell.realm, shell.server) === "error") {
        return;
      }
      const stillAlive = listed.shells.some((candidate) => candidate.draftScope === draftScope);
      if (!stillAlive) {
        this.handleNaturalExit(draftScope);
      }
    } catch { /* ignore transient check error */ }
  }

  private handleNaturalExit(draftScope: string): void {
    if (this.disposed || this.scrapping || this.promoting) return;
    if (this.activeShell?.draftScope !== draftScope) return;
    const shouldRestoreFocus = this.openState || this.containsFocus();
    this.teardownActiveShell();
    this.closeAndReset(shouldRestoreFocus);
    this.options.onToast?.("Quick shell ended");
  }

  private toggleKeepBar(): void {
    if (!this.activeShell || this.busyAction) return;
    if (this.keepOpen) {
      this.closeKeepBar();
      this.focusTerminal();
      return;
    }
    this.closeScrapConfirmBar();
    this.keepOpen = true;
    this.keepBar.hidden = false;
    this.keepErrorEl.textContent = "";
    this.keepInput.removeAttribute("aria-invalid");
    this.keepInput.removeAttribute("aria-describedby");
    this.keepSplitBtn.hidden = !(this.options.canSplitPromoted?.() === true);
    this.keepBtn.setAttribute("aria-expanded", "true");
    this.keepInput.focus();
    this.keepInput.select();
  }

  private closeKeepBar(): void {
    this.keepOpen = false;
    this.keepBar.hidden = true;
    this.keepErrorEl.textContent = "";
    this.keepInput.value = "";
    this.keepInput.removeAttribute("aria-invalid");
    this.keepInput.removeAttribute("aria-describedby");
    this.keepBtn.setAttribute("aria-expanded", "false");
  }

  private async submitKeep(split: boolean): Promise<void> {
    if (this.disposed || this.promoting || this.scrapping || !this.activeShell) return;
    const name = this.keepInput.value.trim();
    if (!name || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(name)) {
      this.keepErrorEl.textContent = ephemeralErrorMessage("invalid_name");
      this.keepInput.setAttribute("aria-invalid", "true");
      this.keepInput.setAttribute("aria-describedby", this.keepErrorEl.id);
      this.keepInput.focus();
      return;
    }
    const shell = this.activeShell;
    this.promoting = true;
    this.busyAction = true;
    this.keepErrorEl.textContent = "";
    this.keepInput.disabled = true;
    this.keepSubmitBtn.disabled = true;
    this.keepSplitBtn.disabled = true;
    this.statusEl.textContent = "Keeping\u2026";
    this.syncControls();
    this.emitState();
    try {
      const outcome = await promoteEphemeralShell({
        realm: shell.realm,
        server: shell.server,
        authority: shell.authority,
        name,
      }, this.fetcher);
      if (this.disposed) return;
      if (outcome.kind === "error") {
        if (outcome.code === "not_ephemeral" || outcome.code === "session_gone") {
          this.teardownActiveShell();
          this.closeAndReset();
          this.options.onToast?.(ephemeralErrorMessage(outcome.code, "promote"));
          return;
        }
        this.statusEl.textContent = "";
        this.keepErrorEl.textContent = ephemeralErrorMessage(outcome.code, "promote");
        this.keepInput.setAttribute("aria-invalid", "true");
        this.keepInput.setAttribute("aria-describedby", this.keepErrorEl.id);
        this.keepInput.disabled = false;
        this.keepSubmitBtn.disabled = false;
        this.keepSplitBtn.disabled = false;
        this.keepInput.focus();
        return;
      }
      this.teardownActiveShell();
      this.closeAndReset();
      this.options.onPromoted?.({
        realm: outcome.realm,
        server: outcome.server,
        name: outcome.name,
        sessionId: outcome.sessionId,
        draftScope: outcome.draftScope,
        split,
      });
    } catch {
      if (!this.disposed) {
        this.statusEl.textContent = "";
        this.keepErrorEl.textContent = "Could not keep session. Try again.";
      }
    } finally {
      this.promoting = false;
      this.busyAction = false;
      if (!this.disposed) {
        this.keepInput.disabled = false;
        this.keepSubmitBtn.disabled = false;
        this.keepSplitBtn.disabled = false;
        this.syncControls();
        this.emitState();
      }
    }
  }

  private openScrapConfirmBar(command: string): void {
    this.closeKeepBar();
    this.scrapConfirmOpen = true;
    this.scrapConfirmMsg.textContent = `${command} is still running \u2014 scrap anyway?`;
    this.scrapConfirmBar.hidden = false;
    this.scrapCancelBtn.focus();
  }

  private closeScrapConfirmBar(): void {
    this.scrapConfirmOpen = false;
    this.scrapConfirmBar.hidden = true;
    this.scrapConfirmMsg.textContent = "";
  }

  private teardownActiveShell(): void {
    if (this.controller) {
      this.controller.dispose("client_disconnect");
      this.controller = undefined;
    }
    this.activeShell = undefined;
    writeTabShell(this.win, undefined);
    this.terminalHost.replaceChildren();
  }

  private closeAndReset(restoreFocus?: boolean): void {
    const shouldRestore = restoreFocus ?? (this.openState || this.containsFocus());
    this.pendingInitialFocus = false;
    this.closeKeepBar();
    this.closeScrapConfirmBar();
    this.statusEl.textContent = "";
    this.emptyPanel.hidden = true;
    this.hideSurface();
    this.syncControls();
    this.emitState();
    if (shouldRestore) {
      this.options.onRestoreWorkspaceFocus?.();
    }
  }

  private showEmptyState(message: string): void {
    this.emptyMsg.textContent = message;
    this.emptyPanel.hidden = false;
    this.emptyRetryBtn.hidden = this.targets.length === 0;
  }

  private updateContextLabel(shell: EphemeralShellRecord): void {
    const shortPath = formatEphemeralPath(shell.panePath);
    this.contextEl.textContent = shortPath ? `${shell.realm} \u00b7 ${shortPath}` : shell.realm;
    this.contextEl.title = shell.panePath ? `${shell.realm} \u00b7 ${shell.panePath}` : shell.realm;
  }

  private renderRealmSelector(): void {
    this.realmSelect.replaceChildren();
    for (const target of this.targets) {
      const opt = this.win.document.createElement("option");
      opt.value = `${target.realm}\0${target.server}`;
      opt.textContent = target.displayName !== target.realm ? `${target.displayName} (${target.realm})` : target.realm;
      this.realmSelect.append(opt);
    }
    if (this.selectedTargetKey) {
      this.realmSelect.value = this.selectedTargetKey;
    }
  }

  private focusTerminal(): void {
    if (!this.openState || !this.controller) return;
    const textarea = this.terminalHost.querySelector<HTMLElement>(".xterm-helper-textarea");
    if (textarea) { textarea.focus({ preventScroll: true }); return; }
    const host = this.terminalHost.querySelector<HTMLElement>(".persea-unified-xterm");
    if (host) { host.focus({ preventScroll: true }); }
  }

  private showSurface(): void {
    this.applyViewportInsets();
    this.openState = true;
    this.element.dataset.open = "true";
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
  }

  private hideSurface(): void {
    this.openState = false;
    this.pendingInitialFocus = false;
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
  }

  private setDock(dock: QuickShellDock, persist: boolean): void {
    this.prefs = Object.freeze({ ...this.prefs, dock });
    this.applyGeometry();
    if (persist) this.savePrefs();
  }

  private setSizePct(rawPct: number, persist: boolean): void {
    const clamped = clampQuickShellSize(this.prefs.dock, rawPct);
    this.prefs = Object.freeze(
      this.prefs.dock === "bottom"
        ? { ...this.prefs, bottomPct: clamped }
        : { ...this.prefs, rightPct: clamped },
    );
    this.applyGeometry();
    if (persist) this.savePrefs();
  }

  private applyViewportInsets(): void {
    const anchor = this.options.topAnchor?.();
    const topPx = anchor ? Math.max(0, Math.round(anchor.getBoundingClientRect().bottom)) : 0;
    this.element.style.setProperty("--persea-qs-top", `${topPx}px`);
    const vv = this.win.visualViewport;
    if (vv && vv.height > 0 && this.win.innerHeight > 0) {
      const bottomInset = Math.max(0, Math.round(this.win.innerHeight - (vv.offsetTop + vv.height)));
      const maxH = Math.max(180, Math.round(vv.height * 0.85));
      this.element.style.setProperty("--persea-qs-bottom-inset", `${bottomInset}px`);
      this.element.style.setProperty("--persea-qs-max-h", `${maxH}px`);
    } else {
      this.element.style.removeProperty("--persea-qs-bottom-inset");
      this.element.style.removeProperty("--persea-qs-max-h");
    }
  }

  private applyGeometry(): void {
    this.applyViewportInsets();
    const dock = this.prefs.dock;
    const pct = dock === "bottom" ? this.prefs.bottomPct : this.prefs.rightPct;
    const unit = dock === "bottom" ? "dvh" : "vw";
    this.element.dataset.dock = dock;
    this.element.style.setProperty("--persea-qs-size", `${pct}${unit}`);
    this.resizeHandle.setAttribute("aria-orientation", dock === "bottom" ? "horizontal" : "vertical");
    this.resizeHandle.setAttribute("aria-valuemin", String(dock === "bottom" ? QUICK_SHELL_MIN_BOTTOM_PCT : QUICK_SHELL_MIN_RIGHT_PCT));
    this.resizeHandle.setAttribute("aria-valuemax", String(dock === "bottom" ? QUICK_SHELL_MAX_BOTTOM_PCT : QUICK_SHELL_MAX_RIGHT_PCT));
    this.resizeHandle.setAttribute("aria-valuenow", String(pct));
    this.flipBtn.textContent = dock === "bottom" ? "\u21c4" : "\u21c5";
    this.flipBtn.setAttribute("aria-label", dock === "bottom" ? "Dock quick shell on right" : "Dock quick shell at bottom");
    this.flipBtn.title = dock === "bottom" ? "Dock to right side" : "Dock to bottom";
    for (const [preset, btn] of this.presetBtns) {
      btn.setAttribute("aria-pressed", String(Math.abs(pct - preset) <= 2));
    }
  }

  private syncControls(): void {
    const hasShell = Boolean(this.activeShell);
    this.keepBtn.disabled = !hasShell || this.busyAction;
    this.scrapBtn.disabled = this.busyAction;
    this.scrapBtn.setAttribute("aria-label", hasShell ? "Scrap quick shell" : "Close quick shell drawer");
    this.scrapBtn.title = hasShell ? "Scrap quick shell (destroys ephemeral tmux session)" : "Close quick shell drawer";
    this.minimizeBtn.disabled = this.busyAction;
    this.realmSelect.hidden = hasShell || this.targets.length <= 1;
    this.contextEl.hidden = !hasShell && this.targets.length > 1;
    if (!hasShell && !this.busyAction) {
      const target = this.pickLaunchTarget();
      this.contextEl.textContent = target ? target.realm : "";
    }
  }

  private emitState(): void {
    this.options.onStateChange?.(Object.freeze({
      open: this.openState,
      live: this.isLive,
      minimized: this.isMinimized,
      busyAction: this.busyAction,
    }));
  }

  private readPrefs(): QuickShellPrefs {
    return parseQuickShellPrefs(safeLocalStorage(this.win)?.getItem(QUICK_SHELL_PREFS_KEY));
  }

  private savePrefs(): void {
    try {
      safeLocalStorage(this.win)?.setItem(QUICK_SHELL_PREFS_KEY, JSON.stringify(this.prefs));
    } catch { /* degraded storage keeps in-memory prefs */ }
  }
}
