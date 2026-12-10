import "./quick_shell_drawer.css";
import { boundedFetch } from "./bounded_fetch";
import { readScrollbackRows } from "./scrollback_preferences";
import { stageSessionAttachment } from "./image_staging_client";
import type { OperatorPreferencePort } from "./operator_preferences";
import type { SnippetServicePort } from "./snippet_client";
import type { FileLinkTarget } from "./terminal_links";
import { ephemeralFontContext } from "./terminal_font_preferences";
import type { ReviewComposerStageResult } from "./file_review_notes";
import { stablePostureEnvironment, workspacePosture } from "./workspace_posture";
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
  type EphemeralListResult,
  type EphemeralShellRecord,
  type EphemeralTarget,
} from "./quick_shell_client";
import { UnifiedPaneController, type InventorySnapshot } from "./unified_pane_controller";

export type QuickShellDock = "bottom" | "top" | "left" | "right";
export const QUICK_SHELL_DOCKS = Object.freeze(["left", "bottom", "top", "right"] as const);
export const QUICK_SHELL_SIZE_PRESETS = Object.freeze([35, 50, 70] as const);
export const QUICK_SHELL_MIN_BOTTOM_PCT = 25;
export const QUICK_SHELL_MAX_BOTTOM_PCT = 75;
export const QUICK_SHELL_DEFAULT_BOTTOM_PCT = 42;
export const QUICK_SHELL_MIN_RIGHT_PCT = 30;
export const QUICK_SHELL_MAX_RIGHT_PCT = 80;
export const QUICK_SHELL_DEFAULT_RIGHT_PCT = 45;

export const QUICK_SHELL_PREFS_KEY = "persea-quick-shell-prefs-v1";
export const QUICK_SHELL_TAB_STATE_KEY = "persea-quick-shell-tab-v1";
export const QUICK_SHELL_TABS_STATE_KEY = "persea-quick-shell-tabs-v1";

export type QuickShellPrefs = Readonly<{
  dock: QuickShellDock;
  bottomPct: number;
  rightPct: number;
}>;

export type QuickShellStateChange = Readonly<{
  open: boolean;
  live: boolean;
  liveCount: number;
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
  phoneFullScreen?: boolean;
  topAnchor?: () => HTMLElement | null;
  getSourceContext?: () => QuickShellSourceContext | undefined;
  canSplitPromoted?: () => boolean;
  onStateChange?: (state: QuickShellStateChange) => void;
  onPresentationChange?: (open: boolean) => void;
  onRestoreWorkspaceFocus?: () => void;
  onPromoted?: (event: QuickShellPromotedEvent) => void;
  onToast?: (message: string) => void;
  beginFileActivation?: () => number;
  onOpenFile?: (target: FileLinkTarget, anchor?: Readonly<{ clientX?: number; activationToken?: number }>) => boolean;
  onBrowseFiles?: (realm: string, startPath?: string) => boolean;
}>;

type CloseWatcherLike = {
  addEventListener(type: "close", listener: () => void): void;
  removeEventListener(type: "close", listener: () => void): void;
  destroy(): void;
};
type CloseWatcherConstructor = new () => CloseWatcherLike;

type StoredTabShell = Readonly<{
  realm: string;
  server: string;
  sessionId: string;
  name: string;
  draftScope: string;
  authority: EphemeralAuthority;
  panePath?: string;
}>;

type StoredTabShells = Readonly<{
  activeDraftScope?: string;
  shells: readonly StoredTabShell[];
}>;

type QuickShellInstance = {
  id: string;
  index: number;
  shell: EphemeralShellRecord;
  controller: UnifiedPaneController;
  paneHost: HTMLDivElement;
};

function isVerticalEdgeDock(dock: QuickShellDock): boolean {
  return dock === "bottom" || dock === "top";
}

function isQuickShellDock(value: unknown): value is QuickShellDock {
  return value === "bottom" || value === "top" || value === "left" || value === "right";
}

export function clampQuickShellSize(dock: QuickShellDock, raw: number): number {
  const vertical = isVerticalEdgeDock(dock);
  const fallback = vertical ? QUICK_SHELL_DEFAULT_BOTTOM_PCT : QUICK_SHELL_DEFAULT_RIGHT_PCT;
  if (!Number.isFinite(raw)) return fallback;
  const min = vertical ? QUICK_SHELL_MIN_BOTTOM_PCT : QUICK_SHELL_MIN_RIGHT_PCT;
  const max = vertical ? QUICK_SHELL_MAX_BOTTOM_PCT : QUICK_SHELL_MAX_RIGHT_PCT;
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
    const dock: QuickShellDock = isQuickShellDock(parsed.dock) ? parsed.dock : "bottom";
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

function parseStoredTabShell(raw: unknown): StoredTabShell | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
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
}

function readTabShells(win: Window): StoredTabShells {
  const empty: StoredTabShells = Object.freeze({ shells: Object.freeze([]) });
  const store = safeSessionStorage(win);
  if (!store) return empty;
  try {
    const rawMulti = store.getItem(QUICK_SHELL_TABS_STATE_KEY);
    if (rawMulti) {
      const obj = JSON.parse(rawMulti) as Record<string, unknown>;
      if (obj && typeof obj === "object" && Array.isArray(obj.shells)) {
        const seen = new Set<string>();
        const shells: StoredTabShell[] = [];
        for (const item of obj.shells) {
          const parsed = parseStoredTabShell(item);
          if (parsed && !seen.has(parsed.draftScope)) {
            seen.add(parsed.draftScope);
            shells.push(parsed);
          }
        }
        const activeDraftScope = typeof obj.activeDraftScope === "string" ? obj.activeDraftScope : undefined;
        return Object.freeze({
          ...(activeDraftScope ? { activeDraftScope } : {}),
          shells: Object.freeze(shells),
        });
      }
    }
    // Backward compatibility with v0.1.69 single-shell sessionStorage key.
    const rawLegacy = store.getItem(QUICK_SHELL_TAB_STATE_KEY);
    if (rawLegacy) {
      const parsed = parseStoredTabShell(JSON.parse(rawLegacy));
      if (parsed) {
        return Object.freeze({
          activeDraftScope: parsed.draftScope,
          shells: Object.freeze([parsed]),
        });
      }
    }
    return empty;
  } catch {
    return empty;
  }
}

function writeTabShells(
  win: Window,
  shells: readonly StoredTabShell[],
  activeDraftScope: string | undefined,
): void {
  const store = safeSessionStorage(win);
  if (!store) return;
  try {
    store.removeItem(QUICK_SHELL_TAB_STATE_KEY);
    if (shells.length === 0) {
      store.removeItem(QUICK_SHELL_TABS_STATE_KEY);
      return;
    }
    store.setItem(QUICK_SHELL_TABS_STATE_KEY, JSON.stringify({
      ...(activeDraftScope ? { activeDraftScope } : {}),
      shells,
    }));
  } catch { /* degraded storage stays in memory */ }
}

export function hasStoredQuickShells(win: Window): boolean {
  return readTabShells(win).shells.length > 0;
}

function toStoredTabShell(shell: EphemeralShellRecord): StoredTabShell {
  return Object.freeze({
    realm: shell.realm,
    server: shell.server,
    sessionId: shell.sessionId,
    name: shell.name,
    draftScope: shell.draftScope,
    authority: shell.authority,
    ...(shell.panePath ? { panePath: shell.panePath } : {}),
  });
}

function createDockIcon(doc: Document, dock: QuickShellDock): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = doc.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 14 14");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");

  const frame = doc.createElementNS(ns, "rect");
  frame.setAttribute("x", "1.25");
  frame.setAttribute("y", "1.25");
  frame.setAttribute("width", "11.5");
  frame.setAttribute("height", "11.5");
  frame.setAttribute("rx", "1.5");
  frame.setAttribute("fill", "none");
  frame.setAttribute("stroke", "currentColor");
  frame.setAttribute("stroke-width", "1.2");

  const band = doc.createElementNS(ns, "rect");
  band.setAttribute("fill", "currentColor");
  switch (dock) {
    case "left":
      band.setAttribute("x", "2.2");
      band.setAttribute("y", "2.2");
      band.setAttribute("width", "4");
      band.setAttribute("height", "9.6");
      band.setAttribute("rx", "0.7");
      break;
    case "right":
      band.setAttribute("x", "7.8");
      band.setAttribute("y", "2.2");
      band.setAttribute("width", "4");
      band.setAttribute("height", "9.6");
      band.setAttribute("rx", "0.7");
      break;
    case "top":
      band.setAttribute("x", "2.2");
      band.setAttribute("y", "2.2");
      band.setAttribute("width", "9.6");
      band.setAttribute("height", "4");
      band.setAttribute("rx", "0.7");
      break;
    case "bottom":
      band.setAttribute("x", "2.2");
      band.setAttribute("y", "7.8");
      band.setAttribute("width", "9.6");
      band.setAttribute("height", "4");
      band.setAttribute("rx", "0.7");
      break;
  }
  svg.append(frame, band);
  return svg;
}

function dockAccessibleLabel(dock: QuickShellDock): string {
  switch (dock) {
    case "left": return "Dock quick shell on left";
    case "right": return "Dock quick shell on right";
    case "top": return "Dock quick shell at top";
    case "bottom": return "Dock quick shell at bottom";
  }
}

export function formatQuickShellTabLabel(shell: EphemeralShellRecord, showRealm = false): string {
  const shortPath = formatEphemeralPath(shell.panePath);
  if (shortPath) {
    const clean = shortPath.replace(/^\u2026\//, "");
    const segs = clean.split("/").filter(Boolean);
    const tail = segs[segs.length - 1] ?? clean;
    const base = showRealm ? `${shell.realm} \u00b7 ${tail}` : tail;
    return shell.busy && shell.paneCommand ? `${base} (${shell.paneCommand})` : base;
  }
  return shell.busy && shell.paneCommand ? `${shell.realm} (${shell.paneCommand})` : shell.realm;
}

/**
 * Non-disturbing, resizable top-layer Quick Shell overlay drawer backed by
 * one or more broker-owned ephemeral tmux sessions.
 *
 * Lifecycle discipline:
 * - No idle auto-close while the tab is open (drawer open, minimized, or inactive tab).
 * - Minimize (`—`) hides the drawer while keeping every WebSocket live (`setPresented(false)`).
 * - Scrap (`×`) destroys the targeted ephemeral tmux session (instant if idle; inline
 *   2-tap confirm if a foreground command is running in any pane of that session).
 * - `exit` / `Ctrl-D` naturally ends that shell and switches cleanly to any remaining tab.
 * - `Keep` / `Keep & Split` promotes the active shell in place into a permanent tmux session.
 */
export class QuickShellDrawer {
  readonly element: HTMLElement;

  private readonly win: Window;
  private readonly fetcher: typeof boundedFetch;
  private readonly nativePopover: boolean;
  private readonly phoneFullScreen: boolean;
  private readonly resizeHandle: HTMLDivElement;
  private readonly contextEl: HTMLElement;
  private readonly realmSelect: HTMLSelectElement;
  private readonly statusEl: HTMLElement;
  private readonly headerNewBtn: HTMLButtonElement;
  private readonly tabsRow: HTMLDivElement;
  private readonly tablistEl: HTMLDivElement;
  private readonly tabsNewBtn: HTMLButtonElement;
  private readonly keepBtn: HTMLButtonElement;
  private readonly dockBtns = new Map<QuickShellDock, HTMLButtonElement>();
  private readonly minimizeBtn: HTMLButtonElement;
  private readonly scrapBtn: HTMLButtonElement;
  private readonly presetBtns = new Map<number, HTMLButtonElement>();
  private readonly keepBar: HTMLFormElement;
  private readonly keepLabel: HTMLLabelElement;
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
  private userSelectedTarget = false;
  private instances: QuickShellInstance[] = [];
  private pendingFaultedHints: StoredTabShell[] = [];
  private activeId?: string;
  private nextInstanceIndex = 1;
  private pendingScrapId?: string;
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
  private closeWatcher?: CloseWatcherLike;
  private closeWatcherHandler?: () => void;

  constructor(private readonly options: QuickShellDrawerOptions) {
    this.win = options.win ?? window;
    this.fetcher = options.fetch ?? boundedFetch;
    this.prefs = this.readPrefs();
    this.phoneFullScreen = options.phoneFullScreen ?? (workspacePosture(stablePostureEnvironment(this.win)) === "phone");

    const doc = this.win.document;
    const aside = doc.createElement("aside");
    aside.className = "persea-quick-shell";
    aside.setAttribute("role", "region");
    aside.setAttribute("aria-label", "Quick shell");
    if (this.phoneFullScreen) {
      aside.dataset.phone = "true";
    }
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
    badge.append(dot, doc.createTextNode(this.phoneFullScreen ? "Quick" : "Ephemeral"));
    if (this.phoneFullScreen) {
      badge.title = "Ephemeral quick shell \u2014 auto-cleaned ~5 min after backgrounding";
      badge.setAttribute("aria-label", "Ephemeral quick shell");
    }

    const headerNewBtn = doc.createElement("button");
    headerNewBtn.type = "button";
    headerNewBtn.className = "persea-quick-shell__btn persea-quick-shell__btn--new";
    headerNewBtn.textContent = "+";
    headerNewBtn.setAttribute("aria-label", "New quick shell");
    headerNewBtn.title = "Open another ephemeral quick shell";
    headerNewBtn.hidden = true;
    headerNewBtn.addEventListener("click", () => { void this.launchNew(); });

    const realmSelect = doc.createElement("select");
    realmSelect.className = "persea-quick-shell__realm-select";
    realmSelect.setAttribute("aria-label", "Quick shell realm");
    realmSelect.hidden = true;
    realmSelect.addEventListener("change", () => {
      this.selectedTargetKey = realmSelect.value;
      this.userSelectedTarget = true;
    });

    const contextEl = doc.createElement("span");
    contextEl.className = "persea-quick-shell__context";

    const statusEl = doc.createElement("span");
    statusEl.className = "persea-quick-shell__status";
    statusEl.setAttribute("role", "status");
    statusEl.setAttribute("aria-live", "polite");

    identity.append(badge, headerNewBtn, realmSelect, contextEl, statusEl);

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
    if (this.phoneFullScreen) presets.hidden = true;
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

    const docksGroup = doc.createElement("div");
    docksGroup.className = "persea-quick-shell__docks";
    docksGroup.setAttribute("role", "group");
    docksGroup.setAttribute("aria-label", "Quick shell dock position");
    if (this.phoneFullScreen) docksGroup.hidden = true;
    for (const dock of QUICK_SHELL_DOCKS) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "persea-quick-shell__btn persea-quick-shell__btn--dock";
      btn.dataset.dockTarget = dock;
      const label = dockAccessibleLabel(dock);
      btn.setAttribute("aria-label", label);
      btn.title = label;
      btn.setAttribute("aria-pressed", "false");
      btn.append(createDockIcon(doc, dock));
      btn.addEventListener("click", () => this.setDock(dock, true));
      this.dockBtns.set(dock, btn);
      docksGroup.append(btn);
    }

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

    actions.append(keepBtn, presets, docksGroup, minimizeBtn, scrapBtn);
    header.append(identity, actions);

    // Multi-shell tab strip (visible whenever 2+ ephemeral shells are live)
    const tabsRow = doc.createElement("div");
    tabsRow.className = "persea-quick-shell__tabs-row";
    tabsRow.hidden = true;
    const tablistEl = doc.createElement("div");
    tablistEl.className = "persea-quick-shell__tablist";
    tablistEl.setAttribute("role", "tablist");
    tablistEl.setAttribute("aria-label", "Quick shells");
    const tabsNewBtn = doc.createElement("button");
    tabsNewBtn.type = "button";
    tabsNewBtn.className = "persea-quick-shell__btn persea-quick-shell__btn--new";
    tabsNewBtn.textContent = "+";
    tabsNewBtn.setAttribute("aria-label", "New quick shell");
    tabsNewBtn.title = "Open another ephemeral quick shell";
    tabsNewBtn.addEventListener("click", () => { void this.launchNew(); });
    tabsRow.append(tablistEl, tabsNewBtn);

    const onTabListKeyDown = (event: KeyboardEvent) => {
      if (this.instances.length < 2) return;
      const tabs = Array.from(tablistEl.querySelectorAll<HTMLButtonElement>('button[role="tab"]'));
      if (tabs.length === 0) return;
      const current = tabs.findIndex((t) => t === this.win.document.activeElement);
      if (current < 0) return;
      let nextIdx = -1;
      if (event.key === "ArrowRight") nextIdx = (current + 1) % tabs.length;
      else if (event.key === "ArrowLeft") nextIdx = (current - 1 + tabs.length) % tabs.length;
      else if (event.key === "Home") nextIdx = 0;
      else if (event.key === "End") nextIdx = tabs.length - 1;
      if (nextIdx < 0) return;
      event.preventDefault();
      event.stopPropagation();
      const targetTab = tabs[nextIdx];
      const targetId = targetTab?.dataset.shellId;
      if (targetId) {
        this.selectInstance(targetId, false);
        const freshTab = tablistEl.querySelector<HTMLButtonElement>('button[role="tab"][aria-selected="true"]');
        freshTab?.focus({ preventScroll: true });
      }
    };
    tablistEl.addEventListener("keydown", onTabListKeyDown);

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
      if (!this.isCoarsePointer()) this.focusTerminal();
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
    scrapConfirmBtn.addEventListener("click", () => { void this.requestScrap(true, this.pendingScrapId); });
    const scrapCancelBtn = doc.createElement("button");
    scrapCancelBtn.type = "button";
    scrapCancelBtn.className = "persea-quick-shell__btn";
    scrapCancelBtn.textContent = "Cancel";
    scrapCancelBtn.addEventListener("click", () => {
      this.closeScrapConfirmBar();
      if (!this.isCoarsePointer()) this.focusTerminal();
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

    surface.append(header, tabsRow, keepBar, scrapConfirmBar, body);
    aside.append(resizeHandle, surface);
    doc.body.append(aside);

    this.element = aside;
    this.resizeHandle = resizeHandle;
    this.contextEl = contextEl;
    this.realmSelect = realmSelect;
    this.statusEl = statusEl;
    this.headerNewBtn = headerNewBtn;
    this.tabsRow = tabsRow;
    this.tablistEl = tablistEl;
    this.tabsNewBtn = tabsNewBtn;
    this.keepBtn = keepBtn;
    this.minimizeBtn = minimizeBtn;
    this.scrapBtn = scrapBtn;
    this.keepBar = keepBar;
    this.keepLabel = keepLabel;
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
    // - Escape on drawer chrome (header/tabs/empty panel) minimizes the drawer cleanly.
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
      if (this.disposed) return;
      if (this.win.document.visibilityState === "hidden") return;
      if (this.hasUnattachedStoredShells()) {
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

    // Symmetrical 4-edge drag & keyboard resize handle
    const onPointerDown = (event: PointerEvent) => {
      if (this.phoneFullScreen || !event.isPrimary || event.button !== 0 || this.disposed) return;
      event.preventDefault();
      this.dragPointerId = event.pointerId;
      aside.dataset.dragging = "true";
      try { resizeHandle.setPointerCapture(event.pointerId); } catch { /* synthetic events may omit capture */ }
    };
    const onPointerMove = (event: PointerEvent) => {
      if (this.dragPointerId === undefined || event.pointerId !== this.dragPointerId) return;
      const dock = this.prefs.dock;
      if (dock === "bottom") {
        const vh = this.win.innerHeight;
        if (!(vh > 0)) return;
        const activeVv = this.win.visualViewport;
        const bottomEdge = activeVv && activeVv.height > 0 ? activeVv.offsetTop + activeVv.height : vh;
        this.setSizePct(((bottomEdge - event.clientY) / vh) * 100, false);
      } else if (dock === "top") {
        const vh = this.win.innerHeight;
        if (!(vh > 0)) return;
        const anchor = this.options.topAnchor?.();
        const topPx = anchor ? Math.max(0, Math.round(anchor.getBoundingClientRect().bottom)) : 0;
        this.setSizePct(((event.clientY - topPx) / vh) * 100, false);
      } else if (dock === "right") {
        const vw = this.win.innerWidth;
        if (!(vw > 0)) return;
        this.setSizePct(((vw - event.clientX) / vw) * 100, false);
      } else {
        const vw = this.win.innerWidth;
        if (!(vw > 0)) return;
        this.setSizePct((event.clientX / vw) * 100, false);
      }
    };
    const finishDrag = (event: PointerEvent) => {
      if (this.dragPointerId === undefined || event.pointerId !== this.dragPointerId) return;
      this.dragPointerId = undefined;
      delete aside.dataset.dragging;
      this.savePrefs();
    };
    const onHandleKeyDown = (event: KeyboardEvent) => {
      if (this.phoneFullScreen) return;
      const dock = this.prefs.dock;
      if (dock === "bottom") {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        event.stopPropagation();
        this.setSizePct(this.prefs.bottomPct + (event.key === "ArrowUp" ? 5 : -5), true);
      } else if (dock === "top") {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        event.stopPropagation();
        this.setSizePct(this.prefs.bottomPct + (event.key === "ArrowDown" ? 5 : -5), true);
      } else if (dock === "right") {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        event.stopPropagation();
        this.setSizePct(this.prefs.rightPct + (event.key === "ArrowLeft" ? 5 : -5), true);
      } else {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        event.stopPropagation();
        this.setSizePct(this.prefs.rightPct + (event.key === "ArrowRight" ? 5 : -5), true);
      }
    };
    resizeHandle.addEventListener("pointerdown", onPointerDown);
    resizeHandle.addEventListener("pointermove", onPointerMove);
    resizeHandle.addEventListener("pointerup", finishDrag);
    resizeHandle.addEventListener("pointercancel", finishDrag);
    resizeHandle.addEventListener("keydown", onHandleKeyDown);

    this.cleanup.push(
      () => tablistEl.removeEventListener("keydown", onTabListKeyDown),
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
  get isLive(): boolean { return this.instances.length > 0; }
  get liveCount(): number { return this.instances.length; }
  get isMinimized(): boolean { return !this.openState && this.isLive; }
  get dock(): QuickShellDock { return this.prefs.dock; }

  containsFocus(): boolean {
    if (!this.openState) return false;
    const active = this.win.document.activeElement;
    return active instanceof Node && this.element.contains(active);
  }

  showNoticeToast(message: string): boolean {
    if (this.disposed || !this.openState) return false;
    const active = this.activeInstance();
    if (!active || active.controller.state().disposed) return false;
    active.controller.showNoticeToast(message);
    return true;
  }

  activeShellSummary(): Readonly<{ id: string; label: string; realm: string }> | undefined {
    const active = this.activeInstance();
    if (this.disposed || !active || active.controller.state().disposed) return undefined;
    return Object.freeze({
      id: active.id,
      label: this.instances.length > 1 ? `Quick shell #${active.index}` : "Quick shell",
      realm: active.shell.realm,
    });
  }

  stageComposerText(
    text: string,
    opts?: Readonly<{ focus?: boolean; beforeFocus?: () => void }>,
  ): ReviewComposerStageResult {
    const active = this.activeInstance();
    if (this.disposed || !active || active.controller.state().disposed) return "unavailable";
    return active.controller.stageComposerText(text, opts);
  }

  setTargets(targets: readonly EphemeralTarget[]): void {
    this.targets = Object.freeze([...targets]);
    const validKeys = new Set(targets.map((t) => `${t.realm}\0${t.server}`));
    if (!validKeys.has(this.selectedTargetKey)) {
      this.selectedTargetKey = targets[0] ? `${targets[0].realm}\0${targets[0].server}` : "";
      this.userSelectedTarget = false;
    }
    this.renderRealmSelector();
    this.syncControls();
  }

  private activeInstance(): QuickShellInstance | undefined {
    if (this.activeId) {
      const exact = this.instances.find((inst) => inst.id === this.activeId);
      if (exact) return exact;
    }
    return this.instances[0];
  }

  private hasUnattachedStoredShells(): boolean {
    if (this.pendingFaultedHints.length > 0) return true;
    const stored = readTabShells(this.win);
    if (stored.shells.length === 0) return false;
    const liveIds = new Set(this.instances.map((i) => i.id));
    return stored.shells.some((s) => !liveIds.has(s.draftScope));
  }

  /**
   * Checks tab-scoped sessionStorage for any quick shells that survived a page
   * reload or navigation within the broker's detached grace window. Attaches
   * every surviving shell immediately in minimized mode (`setPresented(false)`)
   * so the broker sees live WebSocket leases and will NEVER reap them while
   * this tab remains open. On transient errors, preserves unresolved hints and
   * schedules bounded exponential retries (+ online/visibility recovery).
   */
  probeResumable(prefetched?: EphemeralListResult): Promise<"attached" | "missing" | "error"> {
    if (this.disposed) return Promise.resolve("missing");
    if (!this.hasUnattachedStoredShells()) {
      return Promise.resolve(this.instances.length > 0 ? "attached" : "missing");
    }
    if (this.probePromise) return this.probePromise;
    const stored = readTabShells(this.win);
    if (stored.shells.length === 0) {
      return Promise.resolve(this.instances.length > 0 ? "attached" : "missing");
    }
    this.clearProbeRetry();
    this.probeAbort?.abort();
    const abort = new AbortController();
    this.probeAbort = abort;
    const run = (async (): Promise<"attached" | "missing" | "error"> => {
      try {
        const listed = prefetched ?? await listEphemeralShells(this.fetcher, abort.signal);
        if (this.disposed || abort.signal.aborted) return "error";

        const liveByScope = new Map<string, EphemeralShellRecord>();
        for (const s of listed.shells) liveByScope.set(s.draftScope, s);
        const alreadyAttached = new Set(this.instances.map((i) => i.id));

        let attachedAny = false;
        let hadFault = false;
        const unresolvedFaulted: StoredTabShell[] = [];

        for (const candidate of stored.shells) {
          if (alreadyAttached.has(candidate.draftScope)) {
            attachedAny = true;
            continue;
          }
          let match = liveByScope.get(candidate.draftScope);
          if (match) {
            if (match.unified?.state === "adoptable") {
              const adopted = await adoptEphemeralShell(match, readScrollbackRows(), this.fetcher, abort.signal);
              if (this.disposed || abort.signal.aborted) return "error";
              if (adopted) {
                try {
                  const refreshed = await listEphemeralShells(this.fetcher, abort.signal);
                  const updated = refreshed.shells.find((c) => c.draftScope === candidate.draftScope);
                  if (updated) match = updated;
                } catch { /* attach with existing minted handle */ }
              }
            }
            if (this.disposed || abort.signal.aborted) return "error";
            const shouldActivate = this.instances.length === 0 || candidate.draftScope === stored.activeDraftScope;
            this.attachShell(match, { activate: shouldActivate, persist: false });
            attachedAny = true;
          } else if (ephemeralServerStatus(listed, candidate.realm, candidate.server) === "error") {
            hadFault = true;
            unresolvedFaulted.push(candidate);
          }
        }

        // Persist all live instances plus any faulted hints whose broker was unreachable.
        this.pendingFaultedHints = unresolvedFaulted;
        const nextStored = [
          ...this.instances.map((i) => toStoredTabShell(i.shell)),
          ...unresolvedFaulted,
        ];
        const nextActive = stored.activeDraftScope && this.instances.some((i) => i.id === stored.activeDraftScope)
          ? stored.activeDraftScope
          : this.activeId ?? stored.activeDraftScope;
        if (nextActive && this.instances.some((i) => i.id === nextActive)) {
          this.activeId = nextActive;
          this.applyActiveInstancePresentation(false);
        }
        writeTabShells(this.win, nextStored, nextActive);
        this.renderTabs();
        this.syncControls();
        this.emitState();

        if (hadFault) {
          this.scheduleProbeRetry();
          return attachedAny ? "attached" : "error";
        }
        this.probeRetryAttempt = 0;
        return attachedAny || this.instances.length > 0 ? "attached" : "missing";
      } catch {
        if (!this.disposed && !abort.signal.aborted) {
          const liveIds = new Set(this.instances.map((i) => i.id));
          this.pendingFaultedHints = stored.shells.filter((s) => !liveIds.has(s.draftScope));
          this.scheduleProbeRetry();
        }
        return this.instances.length > 0 ? "attached" : "error";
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
    if (this.disposed || !this.hasUnattachedStoredShells() || this.probeRetryTimer !== undefined) return;
    const delays = [1500, 3000, 6000, 12000];
    if (this.probeRetryAttempt >= delays.length) return;
    const delayMs = delays[this.probeRetryAttempt] ?? 12000;
    this.probeRetryAttempt += 1;
    this.probeRetryTimer = setTimeout(() => {
      this.probeRetryTimer = undefined;
      if (!this.disposed && this.hasUnattachedStoredShells()) {
        void this.probeResumable();
      }
    }, delayMs);
  }

  /**
   * Header trigger action:
   * - Open → minimizes (keeps all shells running, never scraps silently).
   * - Minimized live → shows drawer immediately & focuses active xterm.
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
    // Capture focus intent BEFORE showSurface() so phone inert takeover cannot
    // erase whether a text-entry element (and software keyboard) was active.
    const allowFocus = this.shouldAutoFocusTerminal();
    this.pendingInitialFocus = allowFocus;
    this.showSurface();
    if (this.instances.length === 0 && (this.probePromise || this.hasUnattachedStoredShells())) {
      this.statusEl.textContent = "Reconnecting\u2026";
      this.syncControls();
      const probeResult = await (this.probePromise ?? this.probeResumable());
      if (this.disposed) return;
      this.statusEl.textContent = "";
      if (probeResult === "error" && this.instances.length === 0) {
        this.showEmptyState(ephemeralErrorMessage("broker_unavailable", "create"));
        this.syncControls();
        this.emitState();
        return;
      }
    }
    const active = this.activeInstance();
    if (active) {
      this.activeId = active.id;
      this.statusEl.textContent = "";
      this.emptyPanel.hidden = true;
      this.applyActiveInstancePresentation(allowFocus);
      this.renderTabs();
      this.syncControls();
      this.emitState();
      void this.refreshActiveContext(active.id);
      return;
    }
    await this.launchNew(allowFocus);
  }

  minimize(): void {
    if (this.disposed || !this.openState) return;
    this.pendingInitialFocus = false;
    this.statusEl.textContent = "";
    this.closeKeepBar();
    this.closeScrapConfirmBar();
    // Park controllers BEFORE hiding the popover surface so saveScrollAnchor()
    // reads live nonzero viewport bounds and preserves scrollback position.
    for (const inst of this.instances) {
      inst.controller.setPresented(false);
    }
    this.hideSurface();
    this.syncControls();
    this.emitState();
    this.options.onRestoreWorkspaceFocus?.();
  }

  suspend(): void {
    if (this.disposed) return;
    for (const inst of this.instances) {
      inst.controller.suspend();
    }
  }

  resume(skipSourceRemint: boolean): void {
    if (this.disposed) return;
    for (const inst of this.instances) {
      if (inst.controller.isSuspended()) {
        inst.controller.resume({ quiet: true, skipSourceRemint });
      }
    }
  }

  async requestScrap(force: boolean, targetId?: string): Promise<void> {
    if (this.disposed || this.scrapping || this.promoting) return;
    const inst = targetId
      ? this.instances.find((i) => i.id === targetId)
      : this.activeInstance();
    if (!inst) {
      if (this.instances.length === 0) this.closeAndReset();
      return;
    }
    const shell = inst.shell;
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
        if (this.activeId !== inst.id) {
          this.selectInstance(inst.id, false);
        }
        this.openScrapConfirmBar(outcome.command, inst.id);
        return;
      }
      if (outcome.kind === "error") {
        if (outcome.code === "not_ephemeral" || outcome.code === "session_gone") {
          this.removeInstance(inst.id, true);
          this.options.onToast?.(ephemeralErrorMessage(outcome.code, "scrap"));
          return;
        }
        this.statusEl.textContent = ephemeralErrorMessage(outcome.code, "scrap");
        return;
      }
      this.removeInstance(inst.id, true);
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
    // Dispose local controllers cleanly WITHOUT calling DELETE: accidental
    // reloads stay resumable within the broker's detached grace window, while
    // genuinely closed tabs are reaped cleanly by the broker.
    for (const inst of this.instances) {
      inst.controller.dispose("page_hidden");
      inst.paneHost.remove();
    }
    this.instances = [];
    this.activeId = undefined;
    this.hideSurface();
    this.element.remove();
  }

  private pickLaunchTarget(): { realm: string; server: string; sourceBinding?: string } | undefined {
    const source = this.options.getSourceContext?.();
    if (this.userSelectedTarget && this.selectedTargetKey) {
      const explicit = this.targets.find((t) => `${t.realm}\0${t.server}` === this.selectedTargetKey);
      if (explicit) {
        const sameSource = source && source.realm === explicit.realm && (!source.server || source.server === explicit.server)
          ? source.sourceBinding
          : undefined;
        return {
          realm: explicit.realm,
          server: explicit.server,
          ...(sameSource ? { sourceBinding: sameSource } : {}),
        };
      }
    }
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

  private async launchNew(allowFocus = this.shouldAutoFocusTerminal()): Promise<void> {
    if (this.disposed || this.busyAction) return;
    const target = this.pickLaunchTarget();
    if (!target) {
      if (this.instances.length === 0) {
        this.showEmptyState("Quick shell is unavailable on this host.");
      } else {
        this.statusEl.textContent = "Quick shell is unavailable on this host.";
      }
      return;
    }
    this.launchAbort?.abort();
    const abort = new AbortController();
    this.launchAbort = abort;
    this.busyAction = true;
    this.pendingInitialFocus = allowFocus;
    if (this.instances.length === 0) {
      this.emptyPanel.hidden = true;
      this.contextEl.textContent = target.realm;
    }
    this.statusEl.textContent = "Starting\u2026";
    this.syncControls();
    this.emitState();
    try {
      const outcome = await createEphemeralShell(target, this.fetcher, abort.signal);
      if (this.disposed || abort.signal.aborted) return;
      if (outcome.kind === "error") {
        const message = ephemeralErrorMessage(outcome.code, "create");
        if (this.instances.length === 0) {
          this.statusEl.textContent = "";
          this.showEmptyState(message);
        } else {
          this.statusEl.textContent = message;
          this.options.onToast?.(message);
        }
        return;
      }
      this.statusEl.textContent = "";
      this.userSelectedTarget = false;
      this.attachShell(outcome.shell, { activate: true, persist: true });
    } catch {
      if (!this.disposed && !abort.signal.aborted) {
        const message = "Could not start quick shell. Try again.";
        if (this.instances.length === 0) {
          this.statusEl.textContent = "";
          this.showEmptyState(message);
        } else {
          this.statusEl.textContent = message;
          this.options.onToast?.(message);
        }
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

  private attachShell(
    shell: EphemeralShellRecord,
    opts: Readonly<{ activate: boolean; persist?: boolean }> = { activate: true, persist: true },
  ): void {
    this.pendingFaultedHints = this.pendingFaultedHints.filter((h) => h.draftScope !== shell.draftScope);
    const existing = this.instances.find((inst) => inst.id === shell.draftScope);
    if (existing) {
      existing.shell = shell;
      if (opts.activate) this.selectInstance(existing.id, this.openState);
      if (opts.persist !== false) this.persistTabShells();
      return;
    }

    const willShowNow = this.openState && (opts.activate || !this.activeId);
    if (willShowNow) {
      // Park any outgoing visible pane before attaching and showing the new pane,
      // and keep the new paneHost visible before Terminal.open() runs so xterm's
      // DomRenderer never measures offsetWidth=0 inside display:none.
      for (const inst of this.instances) {
        inst.controller.setPresented(false);
        inst.paneHost.hidden = true;
      }
    }

    const instanceIndex = this.nextInstanceIndex++;
    const paneHost = this.win.document.createElement("div");
    paneHost.className = "persea-quick-shell__pane";
    paneHost.id = `persea-qs-pane-${instanceIndex}`;
    paneHost.dataset.shellId = shell.draftScope;
    paneHost.setAttribute("role", "tabpanel");
    paneHost.setAttribute("aria-labelledby", `persea-qs-tab-${instanceIndex}`);
    paneHost.hidden = !willShowNow;
    this.terminalHost.append(paneHost);

    const resolveInventory = async (signal: AbortSignal, newerThan: number): Promise<InventorySnapshot> => {
      const listed = await listEphemeralShells(this.fetcher, signal);
      this.syntheticGen = Math.max(this.syntheticGen + 1, newerThan + 1);
      const updated = listed.shells.find((candidate) => candidate.draftScope === shell.draftScope);
      if (updated) {
        const currentInst = this.instances.find((i) => i.id === shell.draftScope);
        if (currentInst) {
          currentInst.shell = updated;
          this.persistTabShells();
          if (this.activeId === shell.draftScope) this.updateContextLabel(updated);
          this.renderTabs();
        }
      }
      return Object.freeze({
        generation: this.syntheticGen,
        readOrder: this.syntheticGen,
        inventory: syntheticInventoryForEphemeral(listed, shell.realm, shell.server),
      });
    };

    const controller = new UnifiedPaneController({
      root: paneHost,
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
        if (this.activeId !== shell.draftScope) return false;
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

    const instance: QuickShellInstance = {
      id: shell.draftScope,
      index: instanceIndex,
      shell,
      controller,
      paneHost,
    };
    this.instances.push(instance);
    if (opts.activate || !this.activeId) {
      this.activeId = instance.id;
    }
    this.emptyPanel.hidden = true;
    if (!willShowNow) {
      controller.setPresented(false);
    }
    controller.connect();
    this.applyActiveInstancePresentation(this.openState && this.pendingInitialFocus);
    if (opts.persist !== false) this.persistTabShells();
    this.renderTabs();
    this.syncControls();
    this.emitState();
  }

  private selectInstance(id: string, focusXterm: boolean): void {
    const target = this.instances.find((inst) => inst.id === id);
    if (!target) return;
    if (this.activeId !== id) {
      this.closeKeepBar();
      this.closeScrapConfirmBar();
      this.statusEl.textContent = "";
    }
    this.activeId = id;
    this.emptyPanel.hidden = true;
    this.applyActiveInstancePresentation(focusXterm);
    this.persistTabShells();
    this.renderTabs();
    this.syncControls();
    this.emitState();
    void this.refreshActiveContext(id);
  }

  private applyActiveInstancePresentation(focusActive: boolean): void {
    const active = this.activeInstance();
    // Pass 1: park outgoing panes BEFORE setting hidden=true so saveScrollAnchor()
    // sees live nonzero layout bounds and preserves scrollback reading position.
    for (const inst of this.instances) {
      const isActive = Boolean(active && inst.id === active.id);
      if (!(this.openState && isActive)) {
        inst.controller.setPresented(false);
        inst.paneHost.hidden = !isActive;
      }
    }
    // Pass 2: un-hide the incoming active pane BEFORE setPresented(true) so
    // restoreScrollAnchor() and renderer refresh measure live layout bounds.
    if (active) {
      active.paneHost.hidden = false;
      if (this.openState) {
        active.controller.setPresented(true);
      }
      this.updateContextLabel(active.shell);
      if (this.openState && focusActive) {
        this.focusTerminal();
      }
    }
  }

  private removeInstance(id: string, allowFocusRestore: boolean): void {
    const idx = this.instances.findIndex((inst) => inst.id === id);
    if (idx < 0) return;
    const [removed] = this.instances.splice(idx, 1);
    if (removed) {
      removed.controller.dispose("client_disconnect");
      removed.paneHost.remove();
    }
    if (this.pendingScrapId === id) {
      this.closeScrapConfirmBar();
    }
    if (this.instances.length === 0) {
      this.activeId = undefined;
      this.nextInstanceIndex = 1;
      this.persistTabShells();
      this.renderTabs();
      this.closeAndReset(allowFocusRestore ? undefined : false);
      return;
    }
    if (this.activeId === id) {
      const next = this.instances[Math.min(idx, this.instances.length - 1)] ?? this.instances[0];
      this.activeId = next?.id;
      this.closeKeepBar();
      this.closeScrapConfirmBar();
    }
    this.statusEl.textContent = "";
    this.persistTabShells();
    this.applyActiveInstancePresentation(this.openState && allowFocusRestore);
    this.renderTabs();
    this.syncControls();
    this.emitState();
  }

  private persistTabShells(): void {
    // Preserve any unresolved faulted hints alongside live instances even after
    // timed backoff retries complete, so online/visibility recovery stays intact.
    const liveIds = new Set(this.instances.map((i) => i.id));
    const currentStored = this.instances.map((i) => toStoredTabShell(i.shell));
    for (const hint of this.pendingFaultedHints) {
      if (!liveIds.has(hint.draftScope)) currentStored.push(hint);
    }
    writeTabShells(this.win, currentStored, this.activeId);
  }

  private async refreshActiveContext(draftScope: string): Promise<void> {
    if (this.disposed) return;
    const inst = this.instances.find((i) => i.id === draftScope);
    if (!inst) return;
    try {
      const listed = await listEphemeralShells(this.fetcher);
      if (this.disposed) return;
      const updated = listed.shells.find((candidate) => candidate.draftScope === draftScope);
      const liveInst = this.instances.find((i) => i.id === draftScope);
      if (!updated || !liveInst) return;
      liveInst.shell = updated;
      this.persistTabShells();
      if (this.activeId === draftScope) {
        this.updateContextLabel(updated);
      }
      this.renderTabs();
      liveInst.controller.updatePanePath(
        draftScope,
        updated.panePath && !updated.panePathLossy ? updated.panePath : undefined,
      );
    } catch { /* best-effort header CWD refresh */ }
  }

  private async verifyNaturalExit(draftScope: string): Promise<void> {
    if (this.disposed || this.scrapping || this.promoting) return;
    const inst = this.instances.find((i) => i.id === draftScope);
    if (!inst) return;
    const shell = inst.shell;
    try {
      const listed = await listEphemeralShells(this.fetcher);
      if (this.disposed || this.scrapping || this.promoting) return;
      if (!this.instances.some((i) => i.id === draftScope)) return;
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
    if (!this.instances.some((i) => i.id === draftScope)) return;
    const shouldRestoreFocus = this.openState || this.containsFocus();
    this.removeInstance(draftScope, shouldRestoreFocus);
    this.options.onToast?.("Quick shell ended");
  }

  private toggleKeepBar(): void {
    const active = this.activeInstance();
    if (!active || this.busyAction) return;
    if (this.keepOpen) {
      this.closeKeepBar();
      if (!this.isCoarsePointer()) this.focusTerminal();
      return;
    }
    this.statusEl.textContent = "";
    this.closeScrapConfirmBar();
    this.keepOpen = true;
    this.keepLabel.textContent = this.instances.length > 1
      ? `Keep shell #${active.index} as session`
      : "Keep as session";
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
    const active = this.activeInstance();
    if (this.disposed || this.promoting || this.scrapping || !active) return;
    const name = this.keepInput.value.trim();
    if (!name || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(name)) {
      this.keepErrorEl.textContent = ephemeralErrorMessage("invalid_name", "promote");
      this.keepInput.setAttribute("aria-invalid", "true");
      this.keepInput.setAttribute("aria-describedby", this.keepErrorEl.id);
      this.keepInput.focus();
      return;
    }
    const shell = active.shell;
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
          this.removeInstance(active.id, true);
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
      this.removeInstance(active.id, !split);
      if (split && this.openState && this.instances.length > 0) {
        // Minimize remaining quick shells so the newly split permanent pane is visible immediately.
        this.minimize();
      }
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

  private openScrapConfirmBar(command: string, targetId: string): void {
    this.closeKeepBar();
    this.scrapConfirmOpen = true;
    this.pendingScrapId = targetId;
    this.scrapConfirmMsg.textContent = `${command} is still running \u2014 scrap anyway?`;
    this.scrapConfirmBar.hidden = false;
    this.scrapCancelBtn.focus();
  }

  private closeScrapConfirmBar(): void {
    this.scrapConfirmOpen = false;
    this.pendingScrapId = undefined;
    this.scrapConfirmBar.hidden = true;
    this.scrapConfirmMsg.textContent = "";
  }

  private closeAndReset(restoreFocus?: boolean): void {
    const shouldRestore = restoreFocus ?? (this.openState || this.containsFocus());
    this.pendingInitialFocus = false;
    if (this.instances.length === 0) {
      this.nextInstanceIndex = 1;
      this.userSelectedTarget = false;
    }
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

  private renderTabs(): void {
    const doc = this.win.document;
    const prevFocused = doc.activeElement instanceof HTMLElement && this.tablistEl.contains(doc.activeElement)
      ? {
          shellId: doc.activeElement.dataset.shellId,
          kind: doc.activeElement.classList.contains("persea-quick-shell__tab-scrap") ? "scrap" : "tab",
        }
      : undefined;

    const multi = this.instances.length > 1;
    if (multi) this.element.dataset.multiTabs = "true";
    else delete this.element.dataset.multiTabs;
    this.tabsRow.hidden = !multi;
    this.tablistEl.replaceChildren();
    if (!multi) return;

    const active = this.activeInstance();
    const showRealm = new Set(this.instances.map((i) => i.shell.realm)).size > 1;
    let selectedTabEl: HTMLButtonElement | undefined;
    let restoreFocusEl: HTMLButtonElement | undefined;

    for (const inst of this.instances) {
      const isActive = Boolean(active && inst.id === active.id);
      const item = doc.createElement("span");
      item.className = "persea-quick-shell__tab-item";
      item.setAttribute("role", "none");
      if (isActive) item.dataset.active = "true";

      const tabBtn = doc.createElement("button");
      tabBtn.type = "button";
      tabBtn.id = `persea-qs-tab-${inst.index}`;
      tabBtn.className = "persea-quick-shell__tab";
      tabBtn.setAttribute("role", "tab");
      tabBtn.setAttribute("aria-selected", String(isActive));
      tabBtn.setAttribute("aria-controls", inst.paneHost.id);
      tabBtn.tabIndex = isActive ? 0 : -1;
      tabBtn.dataset.shellId = inst.id;
      const idxSpan = doc.createElement("span");
      idxSpan.className = "persea-quick-shell__tab-index";
      idxSpan.textContent = String(inst.index);
      const labelSpan = doc.createElement("span");
      labelSpan.className = "persea-quick-shell__tab-label";
      labelSpan.textContent = formatQuickShellTabLabel(inst.shell, showRealm);
      tabBtn.title = inst.shell.panePath ? `${inst.shell.realm} \u00b7 ${inst.shell.panePath}` : inst.shell.realm;
      tabBtn.append(idxSpan, labelSpan);
      tabBtn.addEventListener("click", () => this.selectInstance(inst.id, this.shouldAutoFocusTerminal()));

      const scrapTabBtn = doc.createElement("button");
      scrapTabBtn.type = "button";
      scrapTabBtn.className = "persea-quick-shell__tab-scrap";
      scrapTabBtn.dataset.shellId = inst.id;
      scrapTabBtn.textContent = "\u00d7";
      scrapTabBtn.disabled = this.busyAction;
      scrapTabBtn.setAttribute("aria-label", `Scrap quick shell ${inst.index}`);
      scrapTabBtn.title = `Scrap quick shell ${inst.index}`;
      scrapTabBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        void this.requestScrap(false, inst.id);
      });

      item.append(tabBtn, scrapTabBtn);
      this.tablistEl.append(item);
      if (isActive) selectedTabEl = tabBtn;
      if (prevFocused && prevFocused.shellId === inst.id) {
        restoreFocusEl = prevFocused.kind === "scrap" ? scrapTabBtn : tabBtn;
      }
    }

    if (restoreFocusEl) {
      restoreFocusEl.focus({ preventScroll: true });
    }
    if (selectedTabEl && typeof selectedTabEl.scrollIntoView === "function") {
      try {
        selectedTabEl.scrollIntoView({ block: "nearest", inline: "nearest" });
      } catch { /* fallback if detached */ }
    }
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
    const active = this.activeInstance();
    if (!this.openState || !active) return;
    const textarea = active.paneHost.querySelector<HTMLElement>(".xterm-helper-textarea");
    if (textarea) { textarea.focus({ preventScroll: true }); return; }
    const host = active.paneHost.querySelector<HTMLElement>(".persea-unified-xterm");
    if (host) { host.focus({ preventScroll: true }); }
  }

  private isCoarsePointer(): boolean {
    return this.win.matchMedia?.("(pointer: coarse)").matches === true;
  }

  private hasActiveTextEntryFocus(): boolean {
    const active = this.win.document.activeElement;
    if (!(active instanceof HTMLElement)) return false;
    return active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement || active.isContentEditable;
  }

  private shouldAutoFocusTerminal(): boolean {
    return !this.isCoarsePointer() || this.hasActiveTextEntryFocus();
  }

  private installCloseWatcher(): void {
    this.teardownCloseWatcher();
    const ctor = (this.win as unknown as { CloseWatcher?: CloseWatcherConstructor }).CloseWatcher;
    if (typeof ctor !== "function") return;
    try {
      const watcher = new ctor();
      const onClose = () => {
        if (this.disposed || !this.openState) return;
        this.minimize();
      };
      watcher.addEventListener("close", onClose);
      this.closeWatcher = watcher;
      this.closeWatcherHandler = onClose;
    } catch { /* browsers without user activation or partial CloseWatcher support ignore cleanly */ }
  }

  private teardownCloseWatcher(): void {
    if (!this.closeWatcher) return;
    const watcher = this.closeWatcher;
    const handler = this.closeWatcherHandler;
    this.closeWatcher = undefined;
    this.closeWatcherHandler = undefined;
    try {
      if (handler) watcher.removeEventListener("close", handler);
      watcher.destroy();
    } catch { /* ignore */ }
  }

  private showSurface(): void {
    const wasOpen = this.openState;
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
    if (!wasOpen) {
      this.installCloseWatcher();
      this.options.onPresentationChange?.(true);
    }
  }

  private hideSurface(): void {
    const wasOpen = this.openState;
    this.openState = false;
    this.pendingInitialFocus = false;
    this.teardownCloseWatcher();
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
    if (wasOpen) {
      this.options.onPresentationChange?.(false);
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
      isVerticalEdgeDock(this.prefs.dock)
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
      const vvTop = Math.max(0, Math.round(vv.offsetTop));
      const bottomInset = Math.max(0, Math.round(this.win.innerHeight - (vv.offsetTop + vv.height)));
      const maxH = Math.max(180, Math.round((vv.height - (this.prefs.dock === "top" ? topPx : 0)) * 0.85));
      this.element.style.setProperty("--persea-qs-vv-top", `${vvTop}px`);
      this.element.style.setProperty("--persea-qs-bottom-inset", `${bottomInset}px`);
      this.element.style.setProperty("--persea-qs-max-h", `${maxH}px`);
    } else {
      this.element.style.removeProperty("--persea-qs-vv-top");
      this.element.style.removeProperty("--persea-qs-bottom-inset");
      this.element.style.removeProperty("--persea-qs-max-h");
    }
  }

  private applyGeometry(): void {
    this.applyViewportInsets();
    const dock = this.prefs.dock;
    const vertical = isVerticalEdgeDock(dock);
    const pct = vertical ? this.prefs.bottomPct : this.prefs.rightPct;
    const unit = vertical ? "dvh" : "vw";
    this.element.dataset.dock = dock;
    this.element.style.setProperty("--persea-qs-size", `${pct}${unit}`);
    this.resizeHandle.setAttribute("aria-orientation", vertical ? "horizontal" : "vertical");
    this.resizeHandle.setAttribute("aria-valuemin", String(vertical ? QUICK_SHELL_MIN_BOTTOM_PCT : QUICK_SHELL_MIN_RIGHT_PCT));
    this.resizeHandle.setAttribute("aria-valuemax", String(vertical ? QUICK_SHELL_MAX_BOTTOM_PCT : QUICK_SHELL_MAX_RIGHT_PCT));
    this.resizeHandle.setAttribute("aria-valuenow", String(pct));
    for (const [candidate, btn] of this.dockBtns) {
      btn.setAttribute("aria-pressed", String(candidate === dock));
    }
    for (const [preset, btn] of this.presetBtns) {
      btn.setAttribute("aria-pressed", String(Math.abs(pct - preset) <= 2));
    }
  }

  private syncControls(): void {
    const count = this.instances.length;
    const hasShell = count > 0;
    this.keepBtn.disabled = !hasShell || this.busyAction;
    this.scrapBtn.hidden = count > 1;
    this.scrapBtn.disabled = this.busyAction;
    this.scrapBtn.setAttribute("aria-label", hasShell ? "Scrap quick shell" : "Close quick shell drawer");
    this.scrapBtn.title = hasShell ? "Scrap quick shell (destroys ephemeral tmux session)" : "Close quick shell drawer";
    this.minimizeBtn.disabled = this.busyAction;
    this.headerNewBtn.hidden = count !== 1 || this.targets.length === 0;
    this.headerNewBtn.disabled = this.busyAction;
    this.tabsNewBtn.hidden = this.targets.length === 0;
    this.tabsNewBtn.disabled = this.busyAction;
    this.realmSelect.hidden = hasShell || this.targets.length <= 1;
    this.contextEl.hidden = !hasShell && this.targets.length > 1;
    for (const btn of this.tablistEl.querySelectorAll<HTMLButtonElement>(".persea-quick-shell__tab-scrap")) {
      btn.disabled = this.busyAction;
    }
    if (!hasShell && !this.busyAction) {
      const target = this.pickLaunchTarget();
      this.contextEl.textContent = target ? target.realm : "";
    }
  }

  private emitState(): void {
    this.options.onStateChange?.(Object.freeze({
      open: this.openState,
      live: this.isLive,
      liveCount: this.instances.length,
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
