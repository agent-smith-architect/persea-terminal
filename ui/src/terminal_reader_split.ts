import type { IBufferRange, Terminal } from "@xterm/xterm";
import { CallFoldTracker, type CallFold, type FoldProjection } from "./terminal_call_folds";
import { TerminalHistoryBackdrop } from "./terminal_history_backdrop";
import { resolveSingleSelectedLink, type FileLinkTarget, type LinkResolveOptions, type LinkSegment } from "./terminal_links";
import type { PreviewSource } from "./formatted_preview";
import { openSafeExternalUrl, type LinkAnchorRect } from "./terminal_links_ui";
import { extractNormalBufferLinkText, extractNormalBufferRangeRichCopy, extractNormalBufferRangeText, type RichCopyPayload } from "./terminal_rich_copy";
import { answerAround, bufferRows } from "./terminal_answer";
import { createXtermGridProbe } from "./terminal_typography";
import { bindTapActivation } from "./tap_activation";

export type ReaderSplitOrientation = "top" | "left";

export type ReaderSplitSyncState = Readonly<{
  terminal: Terminal;
  cellHeight: number;
  cellWidth: number;
  gridWidthPx: string;
  padXPx?: number;
  fontFamily: string;
  fontSizePx: number;
  /** True when the terminal is using an explicit manual/configured pixel font size rather than auto-fit. */
  explicitFontSize?: boolean;
  letterSpacing: string;
  background: string;
  foreground: string;
  selectionBackground: string;
  evictionOffset: number;
  /** Optional monotonic buffer content version incremented on parsed output/resize/reset. */
  bufferVersion?: number;
  theme: Readonly<Record<string, string | undefined>>;
  themeKey: string;
  drawBoldBright: boolean;
}>;

export type TerminalReaderSplitOptions = Readonly<{
  stage: HTMLElement;
  interactionGeneration: () => number;
  isClosed: () => boolean;
  getSyncState: () => ReaderSplitSyncState | undefined;
  getZoom: () => number;
  onVisibilityChanged: (open: boolean, detail?: Readonly<{ ownedFocus: boolean }>) => void;
  onOrientationChanged?: () => void;
  onProjectionChanged?: () => void;
  copyRich: (plain: string, html: string | undefined) => Promise<boolean>;
  /** Shows text of the reader formatted. */
  onPreview: (source: Omit<PreviewSource, "columns">) => void;
  getLinkResolveOptions?: () => LinkResolveOptions | undefined;
  onActivateLink?: (item: Readonly<{
    url: string;
    raw?: string;
    copyText?: string;
    kind: "url" | "file";
    file?: FileLinkTarget;
    relative?: true;
    home?: true;
    relativeText?: string;
  }>, clientX?: number) => boolean;
  defaultCompact?: () => boolean;
}>;

type ReaderSelection = {
  anchorAbsRow: number;
  anchorCol: number;
  focusAbsRow: number;
  focusCol: number;
};

type ReaderDrag = {
  anchorAbsRow: number;
  anchorCol: number;
  active: boolean;
  startX: number;
  startY: number;
  lastClientX: number;
  lastClientY: number;
  scrollFrame?: number;
};

type HeldReaderFont = Readonly<{
  fontSizePx: number;
  cellHeight: number;
  cellWidth: number;
  letterSpacing: string;
  fontFamily: string;
  gridWidthPx: string;
  cols: number;
}>;

const READER_PAD_X_FALLBACK = 8;
const READER_PAD_Y = 8;
const READER_SHARE_MIN = 20;
const READER_SHARE_MAX = 80;
const DEFAULT_READER_SHARE = 45;

/**
 * In-pane read-only full-buffer ("Reader Split") viewport over
 * `terminal.buffer.normal` (`0 .. length - 1`). Uses a second pooled
 * `TerminalHistoryBackdrop` with zero additional WebSocket, zero broker reader
 * load, zero RESIZE_REQUEST, boundary-crossing row finalization, hybrid scroll
 * anchoring across ring eviction, alt-screen normal-buffer readability, and
 * logical cell-range selection with plain + rich-HTML copy.
 */
export class TerminalReaderSplit {
  readonly panel: HTMLElement;
  readonly divider: HTMLDivElement;
  readonly scroller: HTMLDivElement;
  private readonly barEl: HTMLDivElement;
  private readonly controlsEl: HTMLDivElement;
  private readonly titleEl: HTMLSpanElement;
  private readonly compactBtn: HTMLButtonElement;
  private readonly orientBtn: HTMLButtonElement;
  private readonly liveBtn: HTMLButtonElement;
  private readonly openLinkBtn: HTMLButtonElement;
  private readonly copyBtn: HTMLButtonElement;
  private readonly previewBtn: HTMLButtonElement;
  private readonly closeBtn: HTMLButtonElement;
  private readonly range: HTMLDivElement;
  private readonly backdrop: TerminalHistoryBackdrop;
  private readonly foldsLayer: HTMLDivElement;
  private readonly foldChipNodes = new Map<number, HTMLButtonElement>();
  private readonly cleanup: Array<() => void> = [];
  private selectedLinkUrl = "";
  private selectedLinkRaw = "";
  private selectedLinkCopyText = "";
  private selectedLinkKind: "url" | "file" = "url";
  private selectedLinkFile?: FileLinkTarget;
  private selectedLinkRelative?: true;
  private selectedLinkHome?: true;
  private selectedLinkRelativeText?: string;

  private openState = false;
  private compactState = false;
  private inAltScreen = false;
  private orientation: ReaderSplitOrientation = "top";
  private preCompactOrientation?: ReaderSplitOrientation;
  private sharePercent = DEFAULT_READER_SHARE;
  private followTail = false;
  private lastWrittenScrollTop = -1;
  private lastEvictionOffset = 0;
  private lastBufferLength = 0;
  private lastCellHeight = 0;
  private lastCellWidth = 0;
  private lastEffectiveFontSize = 0;
  private lastPadX = -1;
  private lastCols = 0;
  private preSplitFont?: HeldReaderFont;
  private foldTracker?: CallFoldTracker;
  private projection?: FoldProjection;
  private lastSyncedProjection?: FoldProjection;
  private selection?: ReaderSelection;
  private selectionAnchor?: { absRow: number; col: number };
  private drag?: ReaderDrag;
  private dividerDrag?: { pointerId: number };
  private copyResetTimer?: number;
  private compactFeedbackTimer?: number;
  private scrollSyncFrame?: number;
  private lastRangeHeight = "";
  private lastRangeWidth = "";
  private lastFoldsTop = "";
  private lastFoldsHeight = "";
  private lastFoldsWidth = "";
  private lastFoldsRowHeight = "";
  private lastFoldsFontSize = "";
  private escapeGuardCleanup?: () => void;
  private lastSyncState?: ReaderSplitSyncState;
  private observedTerminal?: Terminal;
  private observedTerminalDisposables: Array<{ dispose(): void }> = [];
  private observedBufferVersion = 0;
  private lastReportedFoldScans = -1;
  private lastReportedMutableExtractions = -1;

  constructor(private readonly options: TerminalReaderSplitOptions) {
    const panel = document.createElement("section");
    panel.className = "persea-unified-reader";
    panel.hidden = true;
    panel.setAttribute("aria-label", "Scrollback reader split");

    const bar = document.createElement("div");
    bar.className = "persea-unified-reader__bar";

    const title = document.createElement("span");
    title.className = "persea-unified-reader__title";
    title.textContent = "Reader";

    const controls = document.createElement("div");
    controls.className = "persea-unified-reader__controls";

    const openLinkBtn = document.createElement("button");
    openLinkBtn.type = "button";
    openLinkBtn.className = "persea-unified-reader__btn persea-unified-reader__open-link";
    openLinkBtn.textContent = "Open link \u2197";
    openLinkBtn.hidden = true;
    openLinkBtn.title = "Open selected link in new tab";
    openLinkBtn.setAttribute("aria-label", "Open selected link in new tab");

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "persea-unified-reader__btn persea-unified-reader__copy";
    copyBtn.textContent = "Copy";
    copyBtn.disabled = true;
    copyBtn.title = "Copy selected reader text";
    copyBtn.setAttribute("aria-label", "Copy reader selection");

    const previewBtn = document.createElement("button");
    previewBtn.type = "button";
    previewBtn.className = "persea-unified-reader__btn persea-unified-reader__preview";
    previewBtn.textContent = "Preview";
    previewBtn.title = "Preview formatted: the selection, or what the reader shows";
    previewBtn.setAttribute("aria-label", previewBtn.title);

    const compactBtn = document.createElement("button");
    compactBtn.type = "button";
    compactBtn.className = "persea-unified-reader__btn persea-unified-reader__compact";
    compactBtn.textContent = "Compact";
    compactBtn.title = "Collapse finished Codex context-mode.ctx_execute tool call arguments in reader";
    compactBtn.setAttribute("aria-label", "Compact reader view");
    compactBtn.setAttribute("aria-pressed", "false");

    const liveBtn = document.createElement("button");
    liveBtn.type = "button";
    liveBtn.className = "persea-unified-reader__btn persea-unified-reader__live";
    liveBtn.textContent = "Live";
    liveBtn.title = "Jump reader to latest output";
    liveBtn.setAttribute("aria-label", "Jump reader to latest output");
    liveBtn.setAttribute("aria-pressed", "false");

    const orientBtn = document.createElement("button");
    orientBtn.type = "button";
    orientBtn.className = "persea-unified-reader__btn persea-unified-reader__orient";
    orientBtn.textContent = "Side";
    orientBtn.title = "Switch reader split orientation";
    orientBtn.setAttribute("aria-label", "Switch reader split orientation");

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "persea-unified-reader__btn persea-unified-reader__close";
    closeBtn.textContent = "×";
    closeBtn.title = "Close reader split";
    closeBtn.setAttribute("aria-label", "Close reader split");

    controls.append(openLinkBtn, previewBtn, copyBtn, compactBtn, liveBtn, orientBtn);
    bar.append(title, controls, closeBtn);

    const scroller = document.createElement("div");
    scroller.className = "persea-unified-reader__scroll";
    scroller.tabIndex = 0;
    scroller.setAttribute("role", "region");
    scroller.setAttribute("aria-label", "Read-only terminal history");

    const range = document.createElement("div");
    range.className = "persea-unified-reader__range";

    const backdrop = new TerminalHistoryBackdrop({ accessible: true });
    const foldsLayer = document.createElement("div");
    foldsLayer.className = "persea-unified-reader__folds";
    foldsLayer.hidden = true;
    range.append(backdrop.element, foldsLayer);
    scroller.append(range);
    panel.append(bar, scroller);

    const divider = document.createElement("div");
    divider.className = "persea-unified-reader__divider";
    divider.hidden = true;
    divider.setAttribute("role", "separator");
    divider.setAttribute("aria-label", "Resize reader split");
    divider.tabIndex = 0;

    this.panel = panel;
    this.divider = divider;
    this.barEl = bar;
    this.controlsEl = controls;
    this.titleEl = title;
    this.compactBtn = compactBtn;
    this.orientBtn = orientBtn;
    this.liveBtn = liveBtn;
    this.openLinkBtn = openLinkBtn;
    this.copyBtn = copyBtn;
    this.previewBtn = previewBtn;
    this.closeBtn = closeBtn;
    this.scroller = scroller;
    this.range = range;
    this.backdrop = backdrop;
    this.foldsLayer = foldsLayer;

    const gen = options.interactionGeneration;
    const alive = () => !options.isClosed() && this.openState;

    const onOpenSelectedLink = (event: MouseEvent) => {
      if (!event.isTrusted || !alive() || !this.selectedLinkUrl) return;
      event.preventDefault();
      event.stopPropagation();
      if (this.options.onActivateLink?.({
        url: this.selectedLinkUrl,
        ...(this.selectedLinkRaw ? { raw: this.selectedLinkRaw } : {}),
        ...(this.selectedLinkCopyText ? { copyText: this.selectedLinkCopyText } : {}),
        kind: this.selectedLinkKind,
        ...(this.selectedLinkFile ? { file: this.selectedLinkFile } : {}),
        ...(this.selectedLinkRelative ? { relative: true as const } : {}),
        ...(this.selectedLinkHome ? { home: true as const } : {}),
        ...(this.selectedLinkRelativeText ? { relativeText: this.selectedLinkRelativeText } : {}),
      }, event.clientX)) {
        return;
      }
      openSafeExternalUrl(this.selectedLinkUrl);
    };
    openLinkBtn.addEventListener("click", onOpenSelectedLink);
    this.cleanup.push(() => openLinkBtn.removeEventListener("click", onOpenSelectedLink));

    this.cleanup.push(
      bindTapActivation(copyBtn, () => { void this.copySelection(); }, () => undefined, () => alive() && !copyBtn.disabled, gen),
      bindTapActivation(previewBtn, () => this.previewSelection(), () => undefined, alive, gen),
      bindTapActivation(compactBtn, () => { this.toggleCompact(); }, () => undefined, () => alive() && !compactBtn.disabled, gen),
      bindTapActivation(liveBtn, () => this.jumpToLive(), () => undefined, alive, gen),
      bindTapActivation(orientBtn, () => this.toggleOrientation(), () => undefined, alive, gen),
      bindTapActivation(closeBtn, () => this.setOpen(false), () => undefined, alive, gen),
    );

    const onScroll = () => {
      if (!this.openState) return;
      const cur = this.scroller.scrollTop;
      const curMaxTop = Math.max(0, this.scroller.scrollHeight - this.scroller.clientHeight);
      const movedUp = this.lastWrittenScrollTop >= 0 && cur < this.lastWrittenScrollTop - 1 && cur < curMaxTop - 1;
      const movedDown = this.lastWrittenScrollTop >= 0 && cur > this.lastWrittenScrollTop + 1;
      this.lastWrittenScrollTop = cur;
      if (movedUp) {
        this.followTail = false;
      } else if (movedDown && this.isNearBottom()) {
        this.followTail = true;
      } else if (!this.isNearBottom()) {
        this.followTail = false;
      }
      this.syncLiveButton();
      if (this.scrollSyncFrame === undefined && Math.abs(cur - this.backdrop.syncedScrollTop) < 0.5) {
        return;
      }
      this.scheduleScrollSync();
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    this.cleanup.push(() => scroller.removeEventListener("scroll", onScroll));
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(() => {
        if (this.openState && !options.isClosed()) this.syncNow();
      });
      ro.observe(scroller);
      this.cleanup.push(() => ro.disconnect());
    }

    const onMouseDown = (event: MouseEvent) => this.handleMouseDown(event);
    const onMouseMove = (event: MouseEvent) => this.handleMouseMove(event);
    const onMouseUp = () => this.finishDrag();
    const onWindowBlur = () => this.finishDrag();
    const onKeyDown = (event: KeyboardEvent) => this.handleScrollerKeyDown(event);
    const onPanelKeyDown = (event: KeyboardEvent) => {
      if (!this.openState || this.options.isClosed() || event.defaultPrevented || event.key !== "Escape") return;
      this.handleReaderEscape(event);
    };

    scroller.addEventListener("mousedown", onMouseDown);
    scroller.addEventListener("keydown", onKeyDown);
    panel.addEventListener("keydown", onPanelKeyDown);
    window.addEventListener("mousemove", onMouseMove, true);
    window.addEventListener("mouseup", onMouseUp, true);
    window.addEventListener("blur", onWindowBlur);
    this.cleanup.push(
      () => scroller.removeEventListener("mousedown", onMouseDown),
      () => scroller.removeEventListener("keydown", onKeyDown),
      () => panel.removeEventListener("keydown", onPanelKeyDown),
      () => window.removeEventListener("mousemove", onMouseMove, true),
      () => window.removeEventListener("mouseup", onMouseUp, true),
      () => window.removeEventListener("blur", onWindowBlur),
    );

    this.cleanup.push(() => {
      this.escapeGuardCleanup?.();
      this.escapeGuardCleanup = undefined;
    });
    const onDividerDown = (event: PointerEvent) => this.startDividerDrag(event);
    const onDividerMove = (event: PointerEvent) => this.moveDividerDrag(event);
    const onDividerUp = (event: PointerEvent) => this.endDividerDrag(event);
    const onDividerKeyDown = (event: KeyboardEvent) => this.handleDividerKeyDown(event);
    divider.addEventListener("pointerdown", onDividerDown);
    divider.addEventListener("pointermove", onDividerMove);
    divider.addEventListener("pointerup", onDividerUp);
    divider.addEventListener("pointercancel", onDividerUp);
    divider.addEventListener("keydown", onDividerKeyDown);
    this.cleanup.push(
      () => divider.removeEventListener("pointerdown", onDividerDown),
      () => divider.removeEventListener("pointermove", onDividerMove),
      () => divider.removeEventListener("pointerup", onDividerUp),
      () => divider.removeEventListener("pointercancel", onDividerUp),
      () => divider.removeEventListener("keydown", onDividerKeyDown),
    );
  }

  get open(): boolean { return this.openState; }

  get compact(): boolean { return this.compactState; }

  get foldRevision(): number { return this.projection ? this.projection.revision : -1; }

  hasSelection(): boolean {
    return this.currentBufferRange() !== undefined;
  }

  setOpen(open: boolean): void {
    if (this.options.isClosed() || this.openState === open) return;
    let ownedFocus = false;
    if (open) {
      // Capture the full-stage pre-split font metrics before opening the split
      // can shrink the live pane via auto-fit.
      const preSplit = this.options.getSyncState();
      this.preSplitFont = preSplit && preSplit.cellHeight > 0 && preSplit.cellWidth > 0 && preSplit.fontSizePx > 0
        ? Object.freeze({
            fontSizePx: preSplit.fontSizePx,
            cellHeight: preSplit.cellHeight,
            cellWidth: preSplit.cellWidth,
            letterSpacing: preSplit.letterSpacing,
            fontFamily: preSplit.fontFamily,
            gridWidthPx: preSplit.gridWidthPx,
            cols: preSplit.terminal.cols,
          })
        : undefined;
      this.openState = true;
      this.inAltScreen = false;
      this.preCompactOrientation = undefined;
      const stageWidth = this.options.stage.getBoundingClientRect().width;
      this.orientation = stageWidth >= 900 ? "left" : "top";
      this.panel.hidden = false;
      this.divider.hidden = false;
      this.applyStageAttributes();
      this.followTail = false;
      const state = preSplit ?? this.options.getSyncState();
      const wantDefaultCompact = this.options.defaultCompact?.() === true
        && state?.terminal.buffer.active.type !== "alternate";
      if (wantDefaultCompact) {
        this.compactState = true;
        this.foldTracker = new CallFoldTracker();
        this.panel.dataset.compact = "true";
        this.compactBtn.setAttribute("aria-pressed", "true");
        if (state && this.orientation === "left") {
          const contentVersion = this.resolveContentVersion(state);
          const initialProj = this.foldTracker.sync(
            state.terminal.buffer.normal,
            state.terminal.cols,
            state.evictionOffset,
            state.terminal.buffer.normal.baseY,
            contentVersion,
          );
          if (initialProj.folds.length > 0) {
            this.preCompactOrientation = "left";
            this.orientation = "top";
            this.applyStageAttributes();
          }
        }
      }
      if (state) {
        this.lastEvictionOffset = state.evictionOffset;
        this.sync(state);
        // Position the reader cleanly near the top of the current live screen
        // (or slightly into recent scrollback) so the operator sees context
        // without fighting the live bottom tail.
        const normal = state.terminal.buffer.normal;
        const rawTargetRow = Math.max(0, normal.baseY - Math.min(normal.baseY, Math.floor(state.terminal.rows / 2)));
        const proj = this.projection;
        const targetVisRow = proj
          ? (proj.visibleRow(rawTargetRow) ?? proj.nearestVisibleRow(rawTargetRow))
          : rawTargetRow;
        const maxTop = Math.max(0, this.scroller.scrollHeight - this.scroller.clientHeight);
        this.writeScrollTop(Math.max(0, Math.min(maxTop, READER_PAD_Y + targetVisRow * (this.lastCellHeight || state.cellHeight))));
        this.followTail = maxTop > 1 && this.isNearBottom();
        this.syncLiveButton();
        this.sync(state);
      }
    } else {
      // Capture focus ownership BEFORE hiding panel/divider drops activeElement to body.
      const active = typeof document !== "undefined" ? document.activeElement : null;
      ownedFocus = active instanceof Node && (this.panel.contains(active) || this.divider.contains(active));
      this.openState = false;
      this.inAltScreen = false;
      this.cancelScheduledSync();
      this.lastWrittenScrollTop = -1;
      this.lastRangeHeight = "";
      this.lastRangeWidth = "";
      this.resetFoldsLayerStyleCache();
      this.finishDrag();
      this.clearSelection();
      this.disableCompactState();
      this.lastSyncedProjection = undefined;
      this.preSplitFont = undefined;
      this.lastCellHeight = 0;
      this.lastCellWidth = 0;
      this.lastEffectiveFontSize = 0;
      this.backdrop.hide();
      this.panel.hidden = true;
      this.divider.hidden = true;
      delete this.options.stage.dataset.readerSplit;
      this.options.stage.style.removeProperty("--persea-reader-share");
    }
    this.options.onVisibilityChanged(open, open ? undefined : Object.freeze({ ownedFocus }));
  }

  toggle(): boolean {
    this.setOpen(!this.openState);
    return this.openState;
  }

  setCompact(enabled: boolean): boolean {
    if (!this.openState || this.options.isClosed()) return false;
    if (enabled) {
      const state = this.options.getSyncState() ?? this.lastSyncState;
      if (state?.terminal.buffer.active.type === "alternate") return false;
      if (this.compactState) return true;
      this.compactState = true;
      this.foldTracker = new CallFoldTracker();
      this.panel.dataset.compact = "true";
      this.compactBtn.setAttribute("aria-pressed", "true");
      let foldCount = 0;
      if (state) {
        const contentVersion = this.resolveContentVersion(state);
        const probeProj = this.foldTracker.sync(
          state.terminal.buffer.normal,
          state.terminal.cols,
          state.evictionOffset,
          state.terminal.buffer.normal.baseY,
          contentVersion,
        );
        foldCount = probeProj.folds.length;
      }
      let orientationChanged = false;
      if (this.orientation === "left" && foldCount > 0) {
        this.preCompactOrientation = "left";
        this.orientation = "top";
        this.applyStageAttributes();
        orientationChanged = true;
      } else {
        this.preCompactOrientation = undefined;
      }
      if (foldCount === 0) {
        this.flashCompactNoFolds();
      } else {
        this.clearCompactFeedback();
      }
      if (orientationChanged) this.options.onOrientationChanged?.();
      else this.options.onProjectionChanged?.();
      this.syncNow();
      return true;
    }
    if (!this.compactState) return false;
    this.clearCompactFeedback();
    const restoreOrientation = this.preCompactOrientation;
    this.disableCompactState();
    let orientationChanged = false;
    if (restoreOrientation && this.orientation !== restoreOrientation) {
      this.orientation = restoreOrientation;
      this.applyStageAttributes();
      orientationChanged = true;
    }
    if (orientationChanged) this.options.onOrientationChanged?.();
    else this.options.onProjectionChanged?.();
    this.syncNow();
    return false;
  }

  private clearCompactFeedback(): void {
    if (this.compactFeedbackTimer !== undefined) {
      clearTimeout(this.compactFeedbackTimer);
      this.compactFeedbackTimer = undefined;
    }
    this.compactBtn.textContent = "Compact";
  }

  private flashCompactNoFolds(): void {
    this.clearCompactFeedback();
    this.compactBtn.textContent = "No foldable calls";
    this.compactFeedbackTimer = window.setTimeout(() => {
      this.compactFeedbackTimer = undefined;
      if (!this.options.isClosed()) this.compactBtn.textContent = "Compact";
    }, 1_800);
  }

  toggleCompact(): boolean {
    return this.setCompact(!this.compactState);
  }

  toggleOrientation(): void {
    if (!this.openState) return;
    this.preCompactOrientation = undefined;
    this.orientation = this.orientation === "top" ? "left" : "top";
    this.applyStageAttributes();
    this.options.onOrientationChanged?.();
    this.syncNow();
  }

  jumpToLive(): void {
    if (!this.openState) return;
    this.followTail = true;
    const maxTop = Math.max(0, this.scroller.scrollHeight - this.scroller.clientHeight);
    this.writeScrollTop(maxTop);
    this.syncLiveButton();
    this.syncNow();
  }

  clearSelection(): void {
    this.selection = undefined;
    this.selectionAnchor = undefined;
    this.syncCopyButton();
    this.backdrop.syncSelection(undefined);
  }

  reconcileRegionScroll(shift: (first: number, last: number) => number | undefined): void {
    const anchor = this.selection?.anchorAbsRow ?? this.selectionAnchor?.absRow;
    if (anchor === undefined) return;
    const focus = this.selection?.focusAbsRow ?? anchor;
    const delta = shift(Math.min(anchor, focus), Math.max(anchor, focus));
    if (delta === undefined) {
      this.clearSelection();
      this.finishDrag();
      return;
    }
    if (this.selection) {
      this.selection.anchorAbsRow += delta;
      this.selection.focusAbsRow += delta;
    }
    if (this.selectionAnchor) this.selectionAnchor.absRow += delta;
    if (this.drag) this.drag.anchorAbsRow += delta;
  }

  invalidate(): void {
    // The page supplies fresh metrics and row identities on the ensuing sync.
    this.backdrop.invalidate();
  }

  reset(): void {
    this.cancelScheduledSync();
    this.finishDrag();
    this.clearSelection();
    this.observedBufferVersion += 1;
    this.lastWrittenScrollTop = -1;
    this.lastRangeHeight = "";
    this.lastRangeWidth = "";
    this.resetFoldsLayerStyleCache();
    this.lastEvictionOffset = 0;
    this.lastBufferLength = 0;
    this.foldTracker?.reset();
    this.projection = undefined;
    this.lastSyncedProjection = undefined;
    this.clearFoldChips();
    this.backdrop.invalidate();
    if (this.openState) this.syncNow();
  }

  // No pre-burst rows survived. Retire the drag, selection and cached rows.
  handleEvictionOverflow(): void {
    this.cancelScheduledSync();
    this.finishDrag();
    this.clearSelection();
    this.observedBufferVersion += 1;
    this.foldTracker?.handleEvictionOverflow();
    this.projection = undefined;
    this.lastSyncedProjection = undefined;
    this.clearFoldChips();
    this.backdrop.invalidate();
    if (this.lastSyncState) this.lastEvictionOffset = this.lastSyncState.evictionOffset;
    if (this.openState) this.syncNow();
  }

  cancelScheduledSync(): void {
    if (this.scrollSyncFrame !== undefined) {
      cancelAnimationFrame(this.scrollSyncFrame);
      this.scrollSyncFrame = undefined;
    }
  }

  private scheduleScrollSync(): void {
    if (this.scrollSyncFrame !== undefined || !this.openState || this.options.isClosed()) return;
    this.scrollSyncFrame = requestAnimationFrame(() => {
      this.scrollSyncFrame = undefined;
      if (!this.openState || this.options.isClosed()) return;
      this.syncNow();
    });
  }

  private resetFoldsLayerStyleCache(): void {
    this.lastFoldsTop = "";
    this.lastFoldsHeight = "";
    this.lastFoldsWidth = "";
    this.lastFoldsRowHeight = "";
    this.lastFoldsFontSize = "";
  }

  syncNow(): void {
    if (!this.openState || this.options.isClosed()) return;
    const state = this.options.getSyncState();
    if (state) this.sync(state);
  }

  sync(state: ReaderSplitSyncState): void {
    this.cancelScheduledSync();
    if (!this.openState || this.options.isClosed()) return;
    this.lastSyncState = state;
    const { terminal, evictionOffset } = state;
    if (!(state.cellHeight > 0) || !(state.cellWidth > 0) || terminal.cols <= 0) return;

    const normal = terminal.buffer.normal;
    const totalRows = normal.length;
    const inAltScreen = terminal.buffer.active.type === "alternate";
    const altScreenChanged = this.inAltScreen !== inAltScreen;
    this.inAltScreen = inAltScreen;
    const compactActive = this.compactState && !inAltScreen;
    this.titleEl.textContent = inAltScreen ? "Reader · normal buffer" : "Reader";
    this.panel.dataset.altScreen = inAltScreen ? "true" : "false";
    this.compactBtn.disabled = inAltScreen;
    this.compactBtn.title = inAltScreen
      ? (this.compactState
        ? "Compact view is paused while a full-screen program is active"
        : "Compact view is unavailable while a full-screen program is active")
      : "Collapse finished Codex context-mode.ctx_execute tool call arguments in reader";
    if (this.compactState) {
      this.panel.dataset.compact = inAltScreen ? "suspended" : "true";
      this.compactBtn.setAttribute("aria-pressed", "true");
    } else {
      delete this.panel.dataset.compact;
      this.compactBtn.setAttribute("aria-pressed", "false");
    }
    if (this.compactState && altScreenChanged) {
      this.options.onProjectionChanged?.();
    }

    const colsChanged = this.lastCols > 0 && this.lastCols !== terminal.cols;
    if (colsChanged) {
      this.clearSelection();
    }
    this.lastCols = terminal.cols;

    // If the scroller moved upward away from our last written position before
    // the browser dispatched its async `scroll` event (common in WebKit/Safari
    // when an upward scroll and a ResizeObserver/output sync land in the same
    // frame, or on slow wheel steps smaller than one row), honor the upward
    // scroll immediately instead of snapping back to the bottom.
    const preMaxTop = Math.max(0, this.scroller.scrollHeight - this.scroller.clientHeight);
    if (
      this.followTail
      && this.lastWrittenScrollTop >= 0
      && this.scroller.scrollTop < this.lastWrittenScrollTop - 1
      && this.scroller.scrollTop < preMaxTop - 1
    ) {
      this.followTail = false;
      this.lastWrittenScrollTop = this.scroller.scrollTop;
    }

    const prevCellHeight = this.lastCellHeight;
    const prevProj = this.lastSyncedProjection;
    const prevTopRow = prevCellHeight > 0
      ? Math.max(0, (this.scroller.scrollTop - READER_PAD_Y) / prevCellHeight)
      : 0;
    const prevTopVisFloor = Math.floor(prevTopRow);
    const prevTopFrac = prevTopRow - prevTopVisFloor;
    const prevTopSrcRel = prevProj
      ? (prevProj.visibleCount > 0 ? prevProj.sourceRow(Math.min(prevProj.visibleCount - 1, prevTopVisFloor)) : 0)
      : prevTopVisFloor;
    const prevTopSrcAbs = this.lastEvictionOffset + prevTopSrcRel;

    const padX = state.padXPx !== undefined && Number.isFinite(state.padXPx) && state.padXPx >= 0
      ? Math.round(state.padXPx)
      : READER_PAD_X_FALLBACK;
    if (this.lastPadX !== padX) {
      this.range.style.setProperty("--persea-unified-pad-x", `${padX}px`);
      this.lastPadX = padX;
    }

    const typo = this.resolveEffectiveTypography(state, padX);
    const { cellHeight, cellWidth, fontSizePx, letterSpacing, gridWidthPx } = typo;

    const contentVersion = this.resolveContentVersion(state);
    const evictedDelta = evictionOffset - this.lastEvictionOffset;
    let nextProj: FoldProjection | undefined;
    if (compactActive) {
      if (!this.foldTracker) this.foldTracker = new CallFoldTracker();
      if (this.drag?.active === true && this.projection && !colsChanged) {
        if (evictionOffset === this.lastEvictionOffset && this.projection.sourceCount <= totalRows) {
          // Freeze fold projection updates during an active selection drag.
          nextProj = this.projection;
        } else if (evictedDelta > 0) {
          // Shift frozen fold row ranges across scrollback eviction so collapsed
          // ranges never drift onto real output or expose call arguments mid-drag.
          nextProj = this.foldTracker.rebaseFrozen(this.projection, evictedDelta, totalRows);
        } else {
          nextProj = this.foldTracker.sync(normal, terminal.cols, evictionOffset, normal.baseY, contentVersion);
        }
      } else {
        nextProj = this.foldTracker.sync(normal, terminal.cols, evictionOffset, normal.baseY, contentVersion);
      }
    }
    this.projection = nextProj;
    const visibleRows = nextProj ? nextProj.visibleCount : totalRows;

    const contentHeight = Math.max(0, visibleRows * cellHeight + READER_PAD_Y * 2);
    const rangeHeightPx = `${contentHeight}px`;
    const rangeWidthPx = gridWidthPx || `${terminal.cols * cellWidth + padX * 2}px`;
    if (this.lastRangeHeight !== rangeHeightPx) {
      this.range.style.height = rangeHeightPx;
      this.lastRangeHeight = rangeHeightPx;
    }
    if (this.lastRangeWidth !== rangeWidthPx) {
      this.range.style.width = rangeWidthPx;
      this.lastRangeWidth = rangeWidthPx;
    }

    // Maintain parked scroll position across scrollback ring eviction,
    // cell-height changes (font refits / Compact pre-split font hold), and
    // fold projection transitions, and keep Live-following pinned to the
    // bottom across every height or extent change.
    const cellHeightChanged = prevCellHeight > 0 && Math.abs(cellHeight - prevCellHeight) >= 0.01;
    const projectionChanged = prevProj !== nextProj;
    const maxTop = Math.max(0, this.scroller.scrollHeight - this.scroller.clientHeight);
    if (this.followTail) {
      this.writeScrollTop(maxTop);
    } else if (evictedDelta > 0 || cellHeightChanged || projectionChanged) {
      const rawTargetSrc = prevTopSrcAbs - evictionOffset;
      let nextTopRow: number;
      if (rawTargetSrc < 0) {
        nextTopRow = 0;
      } else {
        const clampedSrc = Math.min(Math.max(0, totalRows - 1), rawTargetSrc);
        if (nextProj) {
          const exactVis = nextProj.visibleRow(clampedSrc);
          nextTopRow = exactVis !== undefined ? exactVis + prevTopFrac : nextProj.nearestVisibleRow(clampedSrc);
        } else {
          nextTopRow = clampedSrc + prevTopFrac;
        }
      }
      this.writeScrollTop(Math.max(0, Math.min(maxTop, READER_PAD_Y + nextTopRow * cellHeight)));
    } else {
      this.lastWrittenScrollTop = this.scroller.scrollTop;
    }
    this.lastEvictionOffset = evictionOffset;
    this.lastBufferLength = totalRows;
    this.lastCellHeight = cellHeight;
    this.lastCellWidth = cellWidth;
    this.lastEffectiveFontSize = fontSizePx;
    this.lastSyncedProjection = nextProj;

    // A fully trimmed range is invisible, but Shift+Arrow would otherwise
    // extend it from the unrelated row now at the start of the buffer.
    if (this.selection && Math.max(this.selection.anchorAbsRow, this.selection.focusAbsRow) < evictionOffset) {
      this.clearSelection();
    }
    const range = this.currentBufferRange();
    this.backdrop.sync({
      historyRows: totalRows,
      cols: terminal.cols,
      cellHeight,
      cellWidth,
      rowZeroY: READER_PAD_Y,
      gridWidthPx,
      fontFamily: state.fontFamily,
      fontSizePx,
      letterSpacing,
      background: state.background,
      foreground: state.foreground,
      selectionBackground: state.selectionBackground,
      scrollTop: this.scroller.scrollTop,
      viewportHeight: this.scroller.clientHeight,
      evictionOffset,
      buffer: normal,
      theme: state.theme,
      themeKey: state.themeKey,
      drawBoldBright: state.drawBoldBright,
      selection: range,
      mutableFrom: normal.baseY,
      pauseMutableRefresh: this.drag?.active === true,
      ...(nextProj ? { foldProjection: nextProj } : {}),
      ...(contentVersion !== undefined ? { contentVersion } : {}),
    });
    this.syncFoldChips(nextProj, visibleRows, terminal.cols, cellHeight, cellWidth, fontSizePx, padX, gridWidthPx);
    const foldScans = this.foldTracker ? this.foldTracker.scans : 0;
    if (foldScans !== this.lastReportedFoldScans) {
      this.lastReportedFoldScans = foldScans;
      this.panel.dataset.foldScans = String(foldScans);
    }
    const mutableExtractions = this.backdrop.mutableExtractions;
    if (mutableExtractions !== this.lastReportedMutableExtractions) {
      this.lastReportedMutableExtractions = mutableExtractions;
      this.panel.dataset.mutableExtractions = String(mutableExtractions);
    }
    this.syncLiveButton();
    this.syncCopyButton();
  }

  extractSelectionRichCopy(): RichCopyPayload | undefined {
    if (!this.openState || this.options.isClosed()) return undefined;
    const state = this.options.getSyncState() ?? this.lastSyncState;
    const range = this.currentBufferRange(state);
    if (!state || !range) return undefined;
    return extractNormalBufferRangeRichCopy(state.terminal, range, this.lastEffectiveFontSize || state.fontSizePx);
  }

  async copySelection(): Promise<boolean> {
    const payload = this.extractSelectionRichCopy();
    if (!payload) return false;
    const copied = await this.options.copyRich(payload.plain, payload.html);
    if (copied && !this.options.isClosed()) {
      this.copyBtn.textContent = "Copied ✓";
      if (this.copyResetTimer !== undefined) clearTimeout(this.copyResetTimer);
      this.copyResetTimer = window.setTimeout(() => {
        this.copyResetTimer = undefined;
        if (!this.options.isClosed()) this.copyBtn.textContent = "Copy";
      }, 1_600);
    }
    return copied;
  }

  private previewSelection(): void {
    const state = this.options.getSyncState() ?? this.lastSyncState;
    const terminal = state?.terminal;
    const range = this.currentBufferRange(state);
    if (!this.openState || this.options.isClosed() || !terminal) return;
    const text = range ? extractNormalBufferRangeText(terminal, range) : "";
    if (range && /\S/.test(text)) {
      const row = terminal.buffer.normal.getLine(range.start.y);
      this.options.onPreview({ text, lead: row?.translateToString(false, 0, range.start.x) ?? "" });
      return;
    }
    const { left, top, bottom } = this.scroller.getBoundingClientRect();
    const rowAt = (y: number): number => this.cellAtClientPoint(left, y, "cell")?.row ?? 0;
    const { lines, firstLine } = answerAround(bufferRows(terminal.buffer.normal), rowAt(top + 1), rowAt(bottom - 1));
    this.options.onPreview({ text: lines.join("\n"), firstLine });
  }

  dispose(): void {
    this.cancelScheduledSync();
    this.finishDrag();
    this.inAltScreen = false;
    this.clearCompactFeedback();
    this.disableCompactState();
    this.lastSyncedProjection = undefined;
    this.preSplitFont = undefined;
    if (this.copyResetTimer !== undefined) clearTimeout(this.copyResetTimer);
    this.copyResetTimer = undefined;
    for (const fn of this.cleanup.splice(0)) fn();
    this.detachObservedTerminal();
    this.backdrop.dispose();
    this.panel.remove();
    this.divider.remove();
    delete this.options.stage.dataset.readerSplit;
    this.options.stage.style.removeProperty("--persea-reader-share");
  }

  private detachObservedTerminal(): void {
    for (const sub of this.observedTerminalDisposables.splice(0)) {
      try { sub.dispose(); } catch { /* ignore */ }
    }
    this.observedTerminal = undefined;
  }

  private resolveContentVersion(state: ReaderSplitSyncState): number | undefined {
    if (state.bufferVersion !== undefined) return state.bufferVersion;
    const terminal = state.terminal;
    if (typeof terminal.onWriteParsed !== "function") return undefined;
    if (this.observedTerminal !== terminal) {
      this.detachObservedTerminal();
      this.observedTerminal = terminal;
      this.observedBufferVersion += 1;
      this.observedTerminalDisposables.push(
        terminal.onWriteParsed(() => { this.observedBufferVersion += 1; }),
      );
      if (typeof terminal.onResize === "function") {
        this.observedTerminalDisposables.push(
          terminal.onResize(() => { this.observedBufferVersion += 1; }),
        );
      }
    }
    return this.observedBufferVersion;
  }

  private isCompactActive(): boolean {
    return this.compactState && !this.inAltScreen;
  }

  private disableCompactState(): void {
    this.compactState = false;
    this.preCompactOrientation = undefined;
    this.foldTracker?.reset();
    this.foldTracker = undefined;
    this.projection = undefined;
    delete this.panel.dataset.compact;
    this.compactBtn.setAttribute("aria-pressed", "false");
    this.clearFoldChips();
    this.foldsLayer.hidden = true;
  }

  private clearFoldChips(): void {
    if (this.foldChipNodes.size > 0) {
      for (const btn of this.foldChipNodes.values()) btn.remove();
      this.foldChipNodes.clear();
    }
    if (this.foldsLayer.childElementCount > 0) {
      this.foldsLayer.replaceChildren();
    }
  }

  private resolveEffectiveTypography(
    state: ReaderSplitSyncState,
    padX: number,
  ): Readonly<{
    fontSizePx: number;
    cellHeight: number;
    cellWidth: number;
    letterSpacing: string;
    gridWidthPx: string;
  }> {
    const held = this.isCompactActive() && this.orientation === "top" && !state.explicitFontSize
      ? this.preSplitFont
      : undefined;
    if (!held) {
      return {
        fontSizePx: state.fontSizePx,
        cellHeight: state.cellHeight,
        cellWidth: state.cellWidth,
        letterSpacing: state.letterSpacing,
        gridWidthPx: state.gridWidthPx || `${state.terminal.cols * state.cellWidth + padX * 2}px`,
      };
    }
    if (held.fontFamily === state.fontFamily && Math.abs(held.fontSizePx - state.fontSizePx) < 0.01) {
      return {
        fontSizePx: state.fontSizePx,
        cellHeight: state.cellHeight,
        cellWidth: state.cellWidth,
        letterSpacing: state.letterSpacing,
        gridWidthPx: state.gridWidthPx || `${state.terminal.cols * state.cellWidth + padX * 2}px`,
      };
    }
    if (held.fontFamily === state.fontFamily) {
      const gridWidthPx = `${Math.round(state.terminal.cols * held.cellWidth) + padX * 2}px`;
      return {
        fontSizePx: held.fontSizePx,
        cellHeight: held.cellHeight,
        cellWidth: held.cellWidth,
        letterSpacing: held.letterSpacing,
        gridWidthPx,
      };
    }
    const probe = createXtermGridProbe({
      fontFamily: state.fontFamily,
      cols: state.terminal.cols,
      rows: Math.max(1, state.terminal.rows),
      letterSpacing: state.terminal.options.letterSpacing ?? 0,
      lineHeight: state.terminal.options.lineHeight ?? 1,
      host: this.panel,
    });
    try {
      const measured = probe.measure(held.fontSizePx);
      if (measured && measured.width > 0 && measured.cellHeight > 0) {
        const nextCellWidth = measured.width / state.terminal.cols;
        const nextCellHeight = measured.cellHeight;
        const nextGridWidthPx = `${Math.ceil(measured.width) + padX * 2}px`;
        this.preSplitFont = Object.freeze({
          fontSizePx: held.fontSizePx,
          cellHeight: nextCellHeight,
          cellWidth: nextCellWidth,
          letterSpacing: state.letterSpacing,
          fontFamily: state.fontFamily,
          gridWidthPx: nextGridWidthPx,
          cols: state.terminal.cols,
        });
        return {
          fontSizePx: held.fontSizePx,
          cellHeight: nextCellHeight,
          cellWidth: nextCellWidth,
          letterSpacing: state.letterSpacing,
          gridWidthPx: nextGridWidthPx,
        };
      }
    } finally {
      probe.dispose();
    }
    return {
      fontSizePx: held.fontSizePx,
      cellHeight: held.cellHeight,
      cellWidth: held.cellWidth,
      letterSpacing: held.letterSpacing,
      gridWidthPx: `${Math.ceil(state.terminal.cols * held.cellWidth) + padX * 2}px`,
    };
  }

  private toggleFold(foldId: number): void {
    if (!this.openState || !this.isCompactActive() || !this.foldTracker || this.options.isClosed()) return;
    if (this.drag?.active === true) return;
    if (this.scroller.scrollHeight > this.scroller.clientHeight + 1) {
      this.followTail = false;
    }
    this.foldTracker.toggleExpanded(foldId);
    this.projection = this.foldTracker.projection;
    this.options.onProjectionChanged?.();
    this.syncNow();
    this.followTail = this.isNearBottom();
    this.syncLiveButton();
  }

  private syncFoldChips(
    proj: FoldProjection | undefined,
    visibleRows: number,
    cols: number,
    cellHeight: number,
    cellWidth: number,
    fontSizePx: number,
    padX: number,
    gridWidthPx: string,
  ): void {
    if (!this.isCompactActive() || !proj || proj.folds.length === 0 || visibleRows <= 0) {
      this.clearFoldChips();
      this.foldsLayer.hidden = true;
      return;
    }

    if (this.foldsLayer.hidden) this.foldsLayer.hidden = false;
    const foldsTop = `${READER_PAD_Y}px`;
    const foldsHeight = `${visibleRows * cellHeight}px`;
    const foldsWidth = gridWidthPx || `${cols * cellWidth + padX * 2}px`;
    const foldsRowHeight = `${cellHeight}px`;
    const foldsFontSize = `${fontSizePx}px`;
    if (this.lastFoldsTop !== foldsTop) {
      this.foldsLayer.style.top = foldsTop;
      this.lastFoldsTop = foldsTop;
    }
    if (this.lastFoldsHeight !== foldsHeight) {
      this.foldsLayer.style.height = foldsHeight;
      this.lastFoldsHeight = foldsHeight;
    }
    if (this.lastFoldsWidth !== foldsWidth) {
      this.foldsLayer.style.width = foldsWidth;
      this.foldsLayer.style.setProperty("--persea-unified-grid-width", foldsWidth);
      this.lastFoldsWidth = foldsWidth;
    }
    if (this.lastFoldsRowHeight !== foldsRowHeight) {
      this.foldsLayer.style.setProperty("--persea-history-row-height", foldsRowHeight);
      this.lastFoldsRowHeight = foldsRowHeight;
    }
    if (this.lastFoldsFontSize !== foldsFontSize) {
      this.foldsLayer.style.fontSize = foldsFontSize;
      this.lastFoldsFontSize = foldsFontSize;
    }

    const { first, end } = this.backdrop.getVisibleRange();
    if (end <= first) {
      this.clearFoldChips();
      return;
    }

    const firstSrc = proj.sourceRow(first);
    const folds = proj.folds;
    // Binary search for the first fold whose invocationRow >= firstSrc.
    let lo = 0;
    let hi = folds.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (folds[mid]!.invocationRow < firstSrc) lo = mid + 1;
      else hi = mid;
    }

    const terminalEl = this.options.stage.closest(".persea-unified-terminal");
    const pos = terminalEl instanceof HTMLElement ? terminalEl.dataset.terminalPosition : undefined;
    const centered = pos === "top-center" || pos === "center";
    const contentWidth = cols * cellWidth;
    const scrollerWidth = this.scroller.clientWidth;
    const rightGutter = Math.max(0, scrollerWidth - (contentWidth + padX * 2));
    const chipReservePx = Math.max(70, Math.ceil(fontSizePx * 5.6));
    const maxFreeRight = centered
      ? padX + contentWidth + Math.floor(rightGutter / 2)
      : Math.max(padX + contentWidth, scrollerWidth - padX);

    const visibleIds = new Set<number>();
    const toAppend = document.createDocumentFragment();
    for (let i = lo; i < folds.length; i += 1) {
      const fold: CallFold = folds[i]!;
      const visRow = proj.visibleRow(fold.invocationRow);
      if (visRow === undefined) continue;
      if (visRow >= end) break;
      if (visRow < first) continue;

      visibleIds.add(fold.id);
      let btn = this.foldChipNodes.get(fold.id);
      const isNew = !btn;
      if (!btn) {
        btn = document.createElement("button");
        btn.type = "button";
        btn.className = "persea-unified-reader__fold-chip";
        const id = fold.id;
        btn.addEventListener("mousedown", (event) => {
          event.stopPropagation();
        });
        btn.addEventListener("pointerdown", (event) => {
          event.stopPropagation();
        });
        btn.addEventListener("touchend", (event) => {
          event.stopPropagation();
        });
        btn.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          this.toggleFold(id);
        });
        this.foldChipNodes.set(id, btn);
        toAppend.append(btn);
      }

      const noun = fold.hiddenCount === 1 ? "row" : "rows";
      const label = fold.expanded ? `\u2212${fold.hiddenCount} ${noun}` : `+${fold.hiddenCount} ${noun}`;
      const stateAttr = fold.expanded ? "expanded" : "collapsed";
      if (btn.textContent !== label) btn.textContent = label;
      if (btn.dataset.foldId !== String(fold.id)) btn.dataset.foldId = String(fold.id);
      if (btn.dataset.foldHidden !== String(fold.hiddenCount)) btn.dataset.foldHidden = String(fold.hiddenCount);
      if (btn.dataset.foldState !== stateAttr) {
        btn.dataset.foldState = stateAttr;
        btn.setAttribute("aria-expanded", String(fold.expanded));
        btn.setAttribute(
          "aria-label",
          fold.expanded
            ? `Collapse ${fold.hiddenCount} hidden argument ${noun}`
            : `Expand ${fold.hiddenCount} hidden argument ${noun}`,
        );
        btn.title = fold.expanded
          ? `Collapse ${fold.hiddenCount} argument ${noun}`
          : `Expand ${fold.hiddenCount} argument ${noun}`;
      }

      const chipTransform = `translateY(${visRow * cellHeight}px)`;
      const chipHeight = `${cellHeight}px`;
      if (btn.style.transform !== chipTransform) btn.style.transform = chipTransform;
      if (btn.style.height !== chipHeight) btn.style.height = chipHeight;
      const desiredLeft = padX + fold.invocationEndCol * cellWidth + 8;
      if (desiredLeft + chipReservePx <= maxFreeRight) {
        const leftPx = `${desiredLeft}px`;
        if (btn.style.left !== leftPx) btn.style.left = leftPx;
        if (btn.style.right !== "") btn.style.right = "";
        if (btn.dataset.docked !== undefined) delete btn.dataset.docked;
      } else {
        const rightPx = `${padX}px`;
        if (btn.style.left !== "") btn.style.left = "";
        if (btn.style.right !== rightPx) btn.style.right = rightPx;
        if (btn.dataset.docked !== "right") btn.dataset.docked = "right";
      }
      if (isNew) {
        /* already queued in toAppend */
      }
    }

    for (const [id, btn] of this.foldChipNodes) {
      if (!visibleIds.has(id)) {
        btn.remove();
        this.foldChipNodes.delete(id);
      }
    }
    if (toAppend.childNodes.length > 0) this.foldsLayer.append(toAppend);
  }

  private applyStageAttributes(): void {
    this.options.stage.dataset.readerSplit = this.orientation;
    this.options.stage.style.setProperty("--persea-reader-share", `${this.sharePercent}%`);
    this.orientBtn.textContent = this.orientation === "top" ? "Side" : "Top";
    this.orientBtn.title = this.orientation === "top" ? "Switch to side-by-side reader" : "Switch to stacked reader";
    this.divider.setAttribute("aria-orientation", this.orientation === "left" ? "vertical" : "horizontal");
    this.divider.setAttribute("aria-valuenow", String(this.sharePercent));
    this.divider.setAttribute("aria-valuemin", String(READER_SHARE_MIN));
    this.divider.setAttribute("aria-valuemax", String(READER_SHARE_MAX));
  }

  private writeScrollTop(value: number): void {
    if (Math.abs(value - this.scroller.scrollTop) <= 1) {
      this.lastWrittenScrollTop = this.scroller.scrollTop;
      return;
    }
    this.scroller.scrollTop = value;
    this.lastWrittenScrollTop = this.scroller.scrollTop;
  }

  private isNearBottom(): boolean {
    const maxTop = Math.max(0, this.scroller.scrollHeight - this.scroller.clientHeight);
    if (maxTop <= 1) return true;
    const tolerance = Math.max(4, this.lastCellHeight || 16);
    return maxTop - this.scroller.scrollTop <= tolerance;
  }

  private syncLiveButton(): void {
    this.liveBtn.setAttribute("aria-pressed", String(this.followTail));
  }

  private syncCopyButton(): void {
    const range = this.currentBufferRange();
    const hasSel = range !== undefined;
    const text = range && this.lastSyncState && this.openState && !this.options.isClosed()
      ? extractNormalBufferLinkText(this.lastSyncState.terminal, range)
      : undefined;
    const resolved = text ? resolveSingleSelectedLink(text, this.options.getLinkResolveOptions?.()) : undefined;
    const url = resolved?.url ?? "";
    const label = resolved?.raw ?? "";
    const kind = resolved?.kind ?? "url";
    this.selectedLinkUrl = url;
    this.selectedLinkRaw = label;
    this.selectedLinkCopyText = resolved?.copyText ?? "";
    this.selectedLinkKind = kind;
    this.selectedLinkFile = resolved?.file;
    this.selectedLinkRelative = resolved?.relative;
    this.selectedLinkHome = resolved?.home;
    this.selectedLinkRelativeText = resolved?.relativeText;
    const hadSelection = this.barEl.dataset.hasSelection === "true";
    this.barEl.dataset.hasSelection = hasSel ? "true" : "false";
    const nextOpenLinkHidden = url === "";
    // If hiding or disabling a selection-scoped control would evict active
    // keyboard focus to document.body while Reader stays open, hand focus to
    // the Reader scroller FIRST so a subsequent Escape still closes Reader.
    const active = typeof document !== "undefined" ? document.activeElement : null;
    if (
      this.openState
      && active instanceof Node
      && (
        (nextOpenLinkHidden && this.openLinkBtn.contains(active))
        || (!hasSel && this.copyBtn.contains(active))
      )
    ) {
      this.scroller.focus({ preventScroll: true });
    }
    this.copyBtn.disabled = !hasSel;
    this.openLinkBtn.hidden = nextOpenLinkHidden;
    if (!hadSelection && hasSel) {
      this.controlsEl.scrollLeft = 0;
    }
    this.openLinkBtn.textContent = kind === "file" ? "Preview file \u2197" : "Open link \u2197";
    this.openLinkBtn.setAttribute("aria-label", kind === "file" ? "Preview selected file in new tab" : "Open selected link in new tab");
    this.openLinkBtn.title = url
      ? (kind === "file" ? `Preview ${label} in new tab` : `Open ${label} in new tab`)
      : "Open selected link in new tab";
  }

  isDraggingSelection(): boolean {
    return this.drag?.active === true;
  }

  setLinkHighlight(segments: readonly LinkSegment[] | undefined): void {
    this.backdrop.syncLinkHighlight(segments);
  }

  /**
   * Unclamped, bounds-checked, zoom-aware cell hit test for clickable links in
   * Reader Split. Rejects points in scroller padding, scrollbars, header bar,
   * or the resize divider so edge URLs cannot be activated from outside text.
   */
  linkCellAtClientPoint(clientX: number, clientY: number, zoom = 1): Readonly<{ row: number; col: number }> | undefined {
    if (!this.openState || this.options.isClosed()) return undefined;
    if (this.isCompactActive() && typeof document !== "undefined") {
      const hitEl = document.elementFromPoint(clientX, clientY);
      if (hitEl instanceof Element && hitEl.closest(".persea-unified-reader__fold-chip")) {
        return undefined;
      }
    }
    const z = zoom > 0 && Number.isFinite(zoom) ? zoom : 1;
    const scrollerRect = this.scroller.getBoundingClientRect();
    const visibleRight = scrollerRect.left + this.scroller.clientWidth * z;
    const visibleBottom = scrollerRect.top + this.scroller.clientHeight * z;
    if (clientX < scrollerRect.left || clientX >= visibleRight || clientY < scrollerRect.top || clientY >= visibleBottom) {
      return undefined;
    }
    return this.cellAtClientPoint(clientX, clientY, "link", z);
  }

  linkAnchorRect(segments: readonly LinkSegment[], zoom = 1): LinkAnchorRect | undefined {
    if (!this.openState || segments.length === 0 || !(this.lastCellHeight > 0) || !(this.lastCellWidth > 0)) return undefined;
    const z = zoom > 0 && Number.isFinite(zoom) ? zoom : 1;
    const scrollerRect = this.scroller.getBoundingClientRect();
    const rect = this.backdrop.element.getBoundingClientRect();
    const style = getComputedStyle(this.backdrop.element);
    const padLeft = Number.parseFloat(style.paddingLeft);
    const padX = Number.isFinite(padLeft) ? padLeft : READER_PAD_X_FALLBACK;
    const leftEdge = rect.left + padX * z;
    const proj = this.projection;
    for (const seg of segments) {
      const visRow = proj ? proj.visibleRow(seg.row) : seg.row;
      if (visRow === undefined) continue;
      const top = rect.top + visRow * this.lastCellHeight * z;
      const bottom = top + this.lastCellHeight * z;
      if (bottom < scrollerRect.top || top > scrollerRect.bottom) continue;
      const left = Math.max(scrollerRect.left, leftEdge + seg.startCol * this.lastCellWidth * z);
      const right = Math.min(scrollerRect.right, leftEdge + seg.endCol * this.lastCellWidth * z);
      return Object.freeze({
        left,
        top: Math.max(scrollerRect.top, top),
        right: Math.max(left, right),
        bottom: Math.min(scrollerRect.bottom, bottom),
      });
    }
    return undefined;
  }

  private currentBufferRange(state = this.lastSyncState): IBufferRange | undefined {
    const sel = this.selection;
    if (!sel || !state) return undefined;
    const total = state.terminal.buffer.normal.length;
    const cols = state.terminal.cols;
    if (total <= 0 || cols <= 0) return undefined;
    const eviction = state.evictionOffset;
    const aRowRaw = sel.anchorAbsRow - eviction;
    const fRowRaw = sel.focusAbsRow - eviction;
    if (aRowRaw < 0 && fRowRaw < 0) return undefined;
    const aRow = aRowRaw < 0 ? 0 : Math.min(total - 1, aRowRaw);
    const aCol = aRowRaw < 0 ? 0 : Math.max(0, Math.min(cols, sel.anchorCol));
    const fRow = fRowRaw < 0 ? 0 : Math.min(total - 1, fRowRaw);
    const fCol = fRowRaw < 0 ? 0 : Math.max(0, Math.min(cols, sel.focusCol));
    const forward = aRow < fRow || (aRow === fRow && aCol <= fCol);
    const startY = forward ? aRow : fRow;
    const startX = forward ? aCol : fCol;
    const endY = forward ? fRow : aRow;
    const endX = forward ? fCol : aCol;
    if (startY === endY && endX <= startX) return undefined;
    return { start: { x: startX, y: startY }, end: { x: endX, y: endY } };
  }

  private cellAtClientPoint(
    clientX: number, clientY: number, mode: "cell" | "boundary" | "link", zoom = this.options.getZoom(),
  ): Readonly<{ row: number; col: number }> | undefined {
    const state = this.lastSyncState;
    if (!state || !(this.lastCellHeight > 0) || !(this.lastCellWidth > 0)) return undefined;
    const total = state.terminal.buffer.normal.length;
    const cols = state.terminal.cols;
    if (total <= 0 || cols <= 0) return undefined;
    const proj = this.projection;
    const visibleTotal = proj ? proj.visibleCount : total;
    if (visibleTotal <= 0) return undefined;
    const z = zoom > 0 && Number.isFinite(zoom) ? zoom : 1;
    const rect = this.backdrop.element.getBoundingClientRect();
    const style = getComputedStyle(this.backdrop.element);
    const padLeft = Number.parseFloat(style.paddingLeft);
    const leftEdge = rect.left + (Number.isFinite(padLeft) ? padLeft : READER_PAD_X_FALLBACK) * z;
    const relY = (clientY - rect.top) / z;
    const relX = (clientX - leftEdge) / z;
    const rawRow = Math.floor(relY / this.lastCellHeight);
    const rawCol = mode === "boundary"
      ? Math.round(relX / this.lastCellWidth)
      : Math.floor(relX / this.lastCellWidth);
    const maxCol = mode === "boundary" ? cols : cols - 1;
    // Drags clamp outside the text. A link hit must actually land on a cell.
    if (mode === "link" && (rawRow < 0 || rawRow >= visibleTotal || rawCol < 0 || rawCol > maxCol)) return undefined;
    const visRow = Math.max(0, Math.min(visibleTotal - 1, rawRow));
    const sourceRow = proj ? proj.sourceRow(visRow) : visRow;
    if (mode === "link" && (sourceRow < 0 || sourceRow >= total)) return undefined;
    const row = Math.max(0, Math.min(total - 1, sourceRow));
    const col = Math.max(0, Math.min(maxCol, rawCol));
    return { row, col };
  }

  private handleMouseDown(event: MouseEvent): void {
    if (!this.openState || this.options.isClosed() || event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest(".persea-unified-reader__fold-chip")) return;
    const state = this.options.getSyncState();
    if (state) {
      if (state.evictionOffset !== this.lastEvictionOffset) {
        this.sync(state);
      } else {
        this.lastSyncState = state;
      }
    }
    if (!this.lastSyncState) return;
    const cell = this.cellAtClientPoint(event.clientX, event.clientY, !event.shiftKey && event.detail === 2 ? "cell" : "boundary");
    if (!cell) return;
    event.preventDefault();
    this.scroller.focus({ preventScroll: true });

    const eviction = this.lastSyncState.evictionOffset;
    if (!event.shiftKey) {
      if (event.detail >= 3) {
        this.selectLogicalLine(cell.row);
        return;
      }
      if (event.detail === 2) {
        this.selectWord(cell.row, cell.col);
        return;
      }
    } else if (!event.altKey) {
      const anchor = this.selectionAnchor ?? (this.selection ? { absRow: this.selection.anchorAbsRow, col: this.selection.anchorCol } : undefined);
      if (anchor) {
        this.stopDragScroll();
        this.selectionAnchor = anchor;
        this.drag = {
          anchorAbsRow: anchor.absRow,
          anchorCol: anchor.col,
          active: true,
          startX: event.clientX,
          startY: event.clientY,
          lastClientX: event.clientX,
          lastClientY: event.clientY,
        };
        this.selection = {
          anchorAbsRow: anchor.absRow,
          anchorCol: anchor.col,
          focusAbsRow: eviction + cell.row,
          focusCol: cell.col,
        };
        this.syncCopyButton();
        this.backdrop.syncSelection(this.currentBufferRange());
        return;
      }
    }

    this.stopDragScroll();
    const anchor = { absRow: eviction + cell.row, col: cell.col };
    this.selectionAnchor = anchor;
    this.selection = undefined;
    this.syncCopyButton();
    this.backdrop.syncSelection(undefined);
    this.drag = {
      anchorAbsRow: anchor.absRow,
      anchorCol: anchor.col,
      active: false,
      startX: event.clientX,
      startY: event.clientY,
      lastClientX: event.clientX,
      lastClientY: event.clientY,
    };
  }

  private handleMouseMove(event: MouseEvent): void {
    const drag = this.drag;
    if (!drag) return;
    if ((event.buttons & 1) === 0 || !this.openState || this.options.isClosed()) {
      this.finishDrag();
      return;
    }
    drag.lastClientX = event.clientX;
    drag.lastClientY = event.clientY;
    if (!drag.active) {
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 3) return;
      drag.active = true;
    }
    event.stopPropagation();
    this.updateDragSelection(event.clientX, event.clientY);
    this.ensureDragScroll();
  }

  private updateDragSelection(clientX: number, clientY: number): void {
    const drag = this.drag;
    const state = this.lastSyncState;
    if (!drag || !drag.active || !state) return;
    const focus = this.cellAtClientPoint(clientX, clientY, "boundary");
    if (!focus) return;
    this.selection = {
      anchorAbsRow: drag.anchorAbsRow,
      anchorCol: drag.anchorCol,
      focusAbsRow: state.evictionOffset + focus.row,
      focusCol: focus.col,
    };
    this.syncCopyButton();
    this.backdrop.syncSelection(this.currentBufferRange());
  }

  private ensureDragScroll(): void {
    const drag = this.drag;
    if (!drag || !drag.active || drag.scrollFrame !== undefined) return;
    const step = () => {
      const current = this.drag;
      if (!current || !current.active || !this.openState || this.options.isClosed()) {
        if (current) current.scrollFrame = undefined;
        return;
      }
      const bounds = this.scroller.getBoundingClientRect();
      const edge = 24;
      let delta = 0;
      if (current.lastClientY < bounds.top + edge) {
        delta = -Math.max(4, Math.min(24, Math.round((bounds.top + edge - current.lastClientY) / 2)));
      } else if (current.lastClientY > bounds.bottom - edge) {
        delta = Math.max(4, Math.min(24, Math.round((current.lastClientY - (bounds.bottom - edge)) / 2)));
      }
      if (delta === 0) {
        current.scrollFrame = undefined;
        return;
      }
      const before = this.scroller.scrollTop;
      const maxTop = Math.max(0, this.scroller.scrollHeight - this.scroller.clientHeight);
      this.writeScrollTop(Math.max(0, Math.min(maxTop, before + delta)));
      if (this.scroller.scrollTop !== before) {
        this.followTail = this.isNearBottom();
        this.syncNow();
        this.updateDragSelection(current.lastClientX, current.lastClientY);
      }
      current.scrollFrame = requestAnimationFrame(step);
    };
    const bounds = this.scroller.getBoundingClientRect();
    if (drag.lastClientY < bounds.top + 24 || drag.lastClientY > bounds.bottom - 24) {
      drag.scrollFrame = requestAnimationFrame(step);
    }
  }

  private stopDragScroll(): void {
    if (this.drag?.scrollFrame !== undefined) {
      cancelAnimationFrame(this.drag.scrollFrame);
      this.drag.scrollFrame = undefined;
    }
  }

  private finishDrag(): void {
    const wasActive = this.drag?.active === true;
    this.stopDragScroll();
    this.drag = undefined;
    if (wasActive && this.openState) {
      // Resume live-region refresh and finalize any rows that crossed baseY during drag.
      this.syncNow();
    }
  }

  private selectWord(row: number, column: number): void {
    const state = this.lastSyncState;
    if (!state) return;
    const normal = state.terminal.buffer.normal;
    const cols = state.terminal.cols;
    if (normal.length <= 0 || cols <= 0) return;
    const clampedRow = Math.max(0, Math.min(normal.length - 1, row));
    const clampedCol = Math.max(0, Math.min(cols - 1, column));

    // Walk the enclosing soft-wrapped logical line so double-clicking a word
    // split across physical rows selects the entire logical word.
    let firstRow = clampedRow;
    let lastRow = clampedRow;
    while (firstRow > 0 && normal.getLine(firstRow)?.isWrapped) firstRow -= 1;
    while (lastRow + 1 < normal.length && normal.getLine(lastRow + 1)?.isWrapped) lastRow += 1;

    const separators = state.terminal.options.wordSeparator ?? " ()[]{}',\"`─‘’|";
    const isSep = (ch: string): boolean => ch === "" || separators.includes(ch);
    const totalCells = (lastRow - firstRow + 1) * cols;
    const charAtIndex = (idx: number): string => {
      const r = firstRow + Math.floor(idx / cols);
      const c = idx % cols;
      return normal.getLine(r)?.getCell(c)?.getChars() || " ";
    };
    const clickIdx = (clampedRow - firstRow) * cols + clampedCol;
    const clickedSep = isSep(charAtIndex(clickIdx));
    let startIdx = clickIdx;
    let endIdx = clickIdx + 1;
    while (startIdx > 0 && isSep(charAtIndex(startIdx - 1)) === clickedSep) startIdx -= 1;
    while (endIdx < totalCells && isSep(charAtIndex(endIdx)) === clickedSep) endIdx += 1;

    const anchorRow = firstRow + Math.floor(startIdx / cols);
    const anchorCol = startIdx % cols;
    const endInclusive = endIdx - 1;
    const focusRow = firstRow + Math.floor(endInclusive / cols);
    const focusCol = (endInclusive % cols) + 1;
    this.selectionAnchor = { absRow: state.evictionOffset + anchorRow, col: anchorCol };
    this.selection = {
      anchorAbsRow: state.evictionOffset + anchorRow,
      anchorCol,
      focusAbsRow: state.evictionOffset + focusRow,
      focusCol,
    };
    this.syncCopyButton();
    this.backdrop.syncSelection(this.currentBufferRange());
  }

  private selectLogicalLine(row: number): void {
    const state = this.lastSyncState;
    if (!state) return;
    const normal = state.terminal.buffer.normal;
    let start = Math.max(0, Math.min(normal.length - 1, row));
    let end = start;
    while (start > 0 && normal.getLine(start)?.isWrapped) start -= 1;
    while (end + 1 < normal.length && normal.getLine(end + 1)?.isWrapped) end += 1;
    this.selectionAnchor = { absRow: state.evictionOffset + start, col: 0 };
    this.selection = {
      anchorAbsRow: state.evictionOffset + start,
      anchorCol: 0,
      focusAbsRow: state.evictionOffset + end,
      focusCol: state.terminal.cols,
    };
    this.syncCopyButton();
    this.backdrop.syncSelection(this.currentBufferRange());
  }

  private extendKeyboardLineSelection(direction: "up" | "down" | "page_up" | "page_down" | "home" | "end"): void {
    const state = this.options.getSyncState() ?? this.lastSyncState;
    if (!state) return;
    // Rebase the viewport and discard a fully trimmed anchor before extending
    // it, even when the LIVE frame that would do so is still pending.
    if (state.evictionOffset !== this.lastEvictionOffset) this.sync(state);
    else this.lastSyncState = state;
    const total = state.terminal.buffer.normal.length;
    const cols = state.terminal.cols;
    if (total <= 0 || cols <= 0 || !(this.lastCellHeight > 0)) return;
    const proj = this.projection;
    const visibleTotal = proj ? proj.visibleCount : total;
    if (visibleTotal <= 0) return;
    const eviction = state.evictionOffset;
    const visibleRows = Math.max(1, Math.floor(this.scroller.clientHeight / this.lastCellHeight));
    const topVisible = Math.max(0, Math.min(visibleTotal - 1, Math.floor(Math.max(0, this.scroller.scrollTop - READER_PAD_Y) / this.lastCellHeight)));

    let anchorSrcRow: number;
    let focusVisRow: number;
    if (this.selection) {
      anchorSrcRow = Math.max(0, Math.min(total - 1, this.selection.anchorAbsRow - eviction));
      const existingFocusSrc = Math.max(0, Math.min(total - 1, this.selection.focusAbsRow - eviction));
      focusVisRow = proj ? proj.nearestVisibleRow(existingFocusSrc) : existingFocusSrc;
    } else {
      anchorSrcRow = proj ? proj.sourceRow(topVisible) : topVisible;
      focusVisRow = topVisible;
    }

    if (direction === "down") focusVisRow = Math.min(visibleTotal - 1, focusVisRow + 1);
    else if (direction === "up") focusVisRow = Math.max(0, focusVisRow - 1);
    else if (direction === "page_down") focusVisRow = Math.min(visibleTotal - 1, focusVisRow + visibleRows);
    else if (direction === "page_up") focusVisRow = Math.max(0, focusVisRow - visibleRows);
    else if (direction === "home") focusVisRow = 0;
    else focusVisRow = visibleTotal - 1;

    const focusSrcRow = Math.max(0, Math.min(total - 1, proj ? proj.sourceRow(focusVisRow) : focusVisRow));
    const forward = anchorSrcRow <= focusSrcRow;
    this.selectionAnchor = { absRow: eviction + anchorSrcRow, col: forward ? 0 : cols };
    this.selection = {
      anchorAbsRow: eviction + anchorSrcRow,
      anchorCol: forward ? 0 : cols,
      focusAbsRow: eviction + focusSrcRow,
      focusCol: forward ? cols : 0,
    };
    const rowTop = READER_PAD_Y + focusVisRow * this.lastCellHeight;
    const rowBottom = rowTop + this.lastCellHeight;
    if (rowTop < this.scroller.scrollTop) {
      this.writeScrollTop(Math.max(0, rowTop - READER_PAD_Y));
    } else if (rowBottom > this.scroller.scrollTop + this.scroller.clientHeight) {
      this.writeScrollTop(Math.max(0, rowBottom - this.scroller.clientHeight + READER_PAD_Y));
    }
    this.followTail = this.isNearBottom();
    this.syncLiveButton();
    this.syncCopyButton();
    this.sync(state);
  }

  private handleScrollerKeyDown(event: KeyboardEvent): void {
    if (!this.openState || this.options.isClosed()) return;
    if ((event.metaKey || event.ctrlKey) && !event.altKey && (event.key === "c" || event.key === "C")) {
      if (this.hasSelection()) {
        event.preventDefault();
        event.stopPropagation();
        void this.copySelection();
      }
      return;
    }
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && (event.key === "a" || event.key === "A")) {
      const state = this.options.getSyncState() ?? this.lastSyncState;
      if (state && state.terminal.buffer.normal.length > 0 && state.terminal.cols > 0) {
        this.lastSyncState = state;
        event.preventDefault();
        event.stopPropagation();
        const total = state.terminal.buffer.normal.length;
        this.selectionAnchor = { absRow: state.evictionOffset, col: 0 };
        this.selection = {
          anchorAbsRow: state.evictionOffset,
          anchorCol: 0,
          focusAbsRow: state.evictionOffset + total - 1,
          focusCol: state.terminal.cols,
        };
        this.syncCopyButton();
        this.backdrop.syncSelection(this.currentBufferRange());
      }
      return;
    }
    if (event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const map: Record<string, "up" | "down" | "page_up" | "page_down" | "home" | "end"> = {
        ArrowUp: "up",
        ArrowDown: "down",
        PageUp: "page_up",
        PageDown: "page_down",
        Home: "home",
        End: "end",
      };
      const dir = map[event.key];
      if (dir) {
        event.preventDefault();
        event.stopPropagation();
        this.extendKeyboardLineSelection(dir);
        return;
      }
    }
    if (event.key === "Escape") {
      this.handleReaderEscape(event);
    }
  }

  // Consumes Escape repeats through keyup after closing Reader (matching
  // formatted_preview.ts) so a held Escape never leaks ESC bytes into the
  // newly focused live terminal and interrupts a running agent.
  private handleReaderEscape(event: KeyboardEvent): void {
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    if (this.hasSelection()) {
      this.clearSelection();
      return;
    }
    this.armHeldEscapeGuard();
    this.setOpen(false);
  }

  private armHeldEscapeGuard(): void {
    this.escapeGuardCleanup?.();
    const release = (): void => {
      window.removeEventListener("keydown", onHeldEscape, true);
      window.removeEventListener("keyup", onHeldEscape, true);
      window.removeEventListener("blur", release);
      if (this.escapeGuardCleanup === release) this.escapeGuardCleanup = undefined;
    };
    const onHeldEscape = (ev: KeyboardEvent): void => {
      if (ev.key !== "Escape") return;
      if (ev.type === "keydown" && !ev.repeat) {
        release();
        return;
      }
      ev.preventDefault();
      ev.stopImmediatePropagation();
      if (ev.type === "keyup") {
        release();
      }
    };
    this.escapeGuardCleanup = release;
    window.addEventListener("keydown", onHeldEscape, true);
    window.addEventListener("keyup", onHeldEscape, true);
    window.addEventListener("blur", release);
  }

  private startDividerDrag(event: PointerEvent): void {
    if (!this.openState || event.button !== 0 || this.dividerDrag !== undefined) return;
    event.preventDefault();
    this.divider.setPointerCapture(event.pointerId);
    this.divider.dataset.dragging = "true";
    this.dividerDrag = { pointerId: event.pointerId };
  }

  private moveDividerDrag(event: PointerEvent): void {
    if (!this.dividerDrag || event.pointerId !== this.dividerDrag.pointerId) return;
    const stageRect = this.options.stage.getBoundingClientRect();
    const horizontal = this.orientation === "left";
    const extent = horizontal ? stageRect.width : stageRect.height;
    if (extent <= 0) return;
    const offset = horizontal ? event.clientX - stageRect.left : event.clientY - stageRect.top;
    const pct = Math.max(READER_SHARE_MIN, Math.min(READER_SHARE_MAX, Math.round((offset / extent) * 100)));
    if (pct === this.sharePercent) return;
    this.sharePercent = pct;
    this.applyStageAttributes();
  }

  private endDividerDrag(event: PointerEvent): void {
    if (!this.dividerDrag || event.pointerId !== this.dividerDrag.pointerId) return;
    this.dividerDrag = undefined;
    delete this.divider.dataset.dragging;
    if (this.divider.hasPointerCapture(event.pointerId)) this.divider.releasePointerCapture(event.pointerId);
  }

  private handleDividerKeyDown(event: KeyboardEvent): void {
    if (!this.openState) return;
    if (event.key === "Escape") {
      this.handleReaderEscape(event);
      return;
    }
    const backward = this.orientation === "left" ? "ArrowLeft" : "ArrowUp";
    const forward = this.orientation === "left" ? "ArrowRight" : "ArrowDown";
    if (event.key !== backward && event.key !== forward) return;
    event.preventDefault();
    const delta = event.key === backward ? -5 : 5;
    this.sharePercent = Math.max(READER_SHARE_MIN, Math.min(READER_SHARE_MAX, this.sharePercent + delta));
    this.applyStageAttributes();
  }
}
