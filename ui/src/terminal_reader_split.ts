import type { IBufferRange, Terminal } from "@xterm/xterm";
import { TerminalHistoryBackdrop } from "./terminal_history_backdrop";
import { resolveSingleSelectedLink, type FileLinkTarget, type LinkResolveOptions, type LinkSegment } from "./terminal_links";
import { openSafeExternalUrl, type LinkAnchorRect } from "./terminal_links_ui";
import { extractNormalBufferRangeRichCopy, extractNormalBufferRangeText, type RichCopyPayload } from "./terminal_rich_copy";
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
  letterSpacing: string;
  background: string;
  foreground: string;
  selectionBackground: string;
  evictionOffset: number;
  theme: Readonly<Record<string, string | undefined>>;
  themeKey: string;
  drawBoldBright: boolean;
}>;

export type TerminalReaderSplitOptions = Readonly<{
  stage: HTMLElement;
  interactionGeneration: () => number;
  isClosed: () => boolean;
  getSyncState: () => ReaderSplitSyncState | undefined;
  syncEviction: () => void;
  onVisibilityChanged: (open: boolean) => void;
  copyRich: (plain: string, html: string | undefined) => Promise<boolean>;
  /** Shows the selected text formatted; `lead` is what stands left of it on its first row. */
  onPreview: (text: string, lead: string) => void;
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
  private readonly titleEl: HTMLSpanElement;
  private readonly orientBtn: HTMLButtonElement;
  private readonly liveBtn: HTMLButtonElement;
  private readonly openLinkBtn: HTMLButtonElement;
  private readonly copyBtn: HTMLButtonElement;
  private readonly previewBtn: HTMLButtonElement;
  private readonly closeBtn: HTMLButtonElement;
  private readonly range: HTMLDivElement;
  private readonly backdrop: TerminalHistoryBackdrop;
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
  private orientation: ReaderSplitOrientation = "top";
  private sharePercent = DEFAULT_READER_SHARE;
  private followTail = false;
  private lastEvictionOffset = 0;
  private lastBufferLength = 0;
  private lastCellHeight = 0;
  private lastCellWidth = 0;
  private lastPadX = -1;
  private lastCols = 0;
  private selection?: ReaderSelection;
  private selectionAnchor?: { absRow: number; col: number };
  private drag?: ReaderDrag;
  private dividerDrag?: { pointerId: number };
  private copyResetTimer?: number;
  private lastSyncState?: ReaderSplitSyncState;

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
    previewBtn.hidden = true;
    previewBtn.title = "Preview formatted reader selection";
    previewBtn.setAttribute("aria-label", "Preview formatted reader selection");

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

    controls.append(openLinkBtn, previewBtn, copyBtn, liveBtn, orientBtn, closeBtn);
    bar.append(title, controls);

    const scroller = document.createElement("div");
    scroller.className = "persea-unified-reader__scroll";
    scroller.tabIndex = 0;
    scroller.setAttribute("role", "region");
    scroller.setAttribute("aria-label", "Read-only terminal history");

    const range = document.createElement("div");
    range.className = "persea-unified-reader__range";

    const backdrop = new TerminalHistoryBackdrop({ accessible: true });
    range.append(backdrop.element);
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
    this.titleEl = title;
    this.orientBtn = orientBtn;
    this.liveBtn = liveBtn;
    this.openLinkBtn = openLinkBtn;
    this.copyBtn = copyBtn;
    this.previewBtn = previewBtn;
    this.closeBtn = closeBtn;
    this.scroller = scroller;
    this.range = range;
    this.backdrop = backdrop;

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
      bindTapActivation(liveBtn, () => this.jumpToLive(), () => undefined, alive, gen),
      bindTapActivation(orientBtn, () => this.toggleOrientation(), () => undefined, alive, gen),
      bindTapActivation(closeBtn, () => this.setOpen(false), () => undefined, alive, gen),
    );

    const onScroll = () => {
      if (!this.openState) return;
      this.followTail = this.isNearBottom();
      this.syncLiveButton();
      this.syncNow();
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

    scroller.addEventListener("mousedown", onMouseDown);
    scroller.addEventListener("keydown", onKeyDown);
    window.addEventListener("mousemove", onMouseMove, true);
    window.addEventListener("mouseup", onMouseUp, true);
    window.addEventListener("blur", onWindowBlur);
    this.cleanup.push(
      () => scroller.removeEventListener("mousedown", onMouseDown),
      () => scroller.removeEventListener("keydown", onKeyDown),
      () => window.removeEventListener("mousemove", onMouseMove, true),
      () => window.removeEventListener("mouseup", onMouseUp, true),
      () => window.removeEventListener("blur", onWindowBlur),
    );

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

  hasSelection(): boolean {
    return this.currentBufferRange() !== undefined;
  }

  setOpen(open: boolean): void {
    if (this.options.isClosed() || this.openState === open) return;
    this.openState = open;
    if (open) {
      const stageWidth = this.options.stage.getBoundingClientRect().width;
      this.orientation = stageWidth >= 900 ? "left" : "top";
      this.panel.hidden = false;
      this.divider.hidden = false;
      this.applyStageAttributes();
      this.followTail = false;
      const state = this.options.getSyncState();
      if (state) {
        this.lastEvictionOffset = state.evictionOffset;
        this.sync(state);
        // Position the reader cleanly near the top of the current live screen
        // (or slightly into recent scrollback) so the operator sees context
        // without fighting the live bottom tail.
        const normal = state.terminal.buffer.normal;
        const targetRow = Math.max(0, normal.baseY - Math.min(normal.baseY, Math.floor(state.terminal.rows / 2)));
        const maxTop = Math.max(0, this.scroller.scrollHeight - this.scroller.clientHeight);
        this.scroller.scrollTop = Math.max(0, Math.min(maxTop, READER_PAD_Y + targetRow * state.cellHeight));
        this.followTail = this.isNearBottom();
        this.syncLiveButton();
        this.sync(state);
      }
    } else {
      this.finishDrag();
      this.clearSelection();
      this.backdrop.hide();
      this.panel.hidden = true;
      this.divider.hidden = true;
      delete this.options.stage.dataset.readerSplit;
      this.options.stage.style.removeProperty("--persea-reader-share");
    }
    this.options.onVisibilityChanged(open);
  }

  toggle(): boolean {
    this.setOpen(!this.openState);
    return this.openState;
  }

  toggleOrientation(): void {
    if (!this.openState) return;
    this.orientation = this.orientation === "top" ? "left" : "top";
    this.applyStageAttributes();
    this.syncNow();
  }

  jumpToLive(): void {
    if (!this.openState) return;
    this.followTail = true;
    const maxTop = Math.max(0, this.scroller.scrollHeight - this.scroller.clientHeight);
    this.scroller.scrollTop = maxTop;
    this.syncLiveButton();
    this.syncNow();
  }

  clearSelection(): void {
    this.selection = undefined;
    this.selectionAnchor = undefined;
    this.syncCopyButton();
    this.backdrop.syncSelection(undefined);
  }

  invalidate(): void {
    this.backdrop.invalidate();
    if (this.openState) this.syncNow();
  }

  reset(): void {
    this.finishDrag();
    this.clearSelection();
    this.lastEvictionOffset = 0;
    this.lastBufferLength = 0;
    this.backdrop.invalidate();
    if (this.openState) this.syncNow();
  }

  // Invoked when burst output overflows scrollback and disposes the eviction
  // marker so exact pre-burst row identity is lost. Clears selection, drag,
  // and cached rows so Copy can never silently retarget unrelated output.
  handleEvictionOverflow(): void {
    this.finishDrag();
    this.clearSelection();
    this.backdrop.invalidate();
    if (this.lastSyncState) this.lastEvictionOffset = this.lastSyncState.evictionOffset;
    if (this.openState) this.syncNow();
  }

  syncNow(): void {
    if (!this.openState || this.options.isClosed()) return;
    const state = this.options.getSyncState();
    if (state) this.sync(state);
  }

  sync(state: ReaderSplitSyncState): void {
    if (!this.openState || this.options.isClosed()) return;
    this.lastSyncState = state;
    const { terminal, cellHeight, cellWidth, evictionOffset } = state;
    if (!(cellHeight > 0) || !(cellWidth > 0) || terminal.cols <= 0) return;

    const normal = terminal.buffer.normal;
    const totalRows = normal.length;
    const inAltScreen = terminal.buffer.active.type === "alternate";
    this.titleEl.textContent = inAltScreen ? "Reader · normal buffer" : "Reader";
    this.panel.dataset.altScreen = inAltScreen ? "true" : "false";

    if (this.lastCols > 0 && this.lastCols !== terminal.cols) {
      this.clearSelection();
    }
    this.lastCols = terminal.cols;

    const prevCellHeight = this.lastCellHeight;
    const prevTopRow = prevCellHeight > 0
      ? Math.max(0, (this.scroller.scrollTop - READER_PAD_Y) / prevCellHeight)
      : 0;

    const padX = state.padXPx !== undefined && Number.isFinite(state.padXPx) && state.padXPx >= 0
      ? Math.round(state.padXPx)
      : READER_PAD_X_FALLBACK;
    if (this.lastPadX !== padX) {
      this.range.style.setProperty("--persea-unified-pad-x", `${padX}px`);
      this.lastPadX = padX;
    }
    const contentHeight = Math.max(0, totalRows * cellHeight + READER_PAD_Y * 2);
    this.range.style.height = `${contentHeight}px`;
    this.range.style.width = state.gridWidthPx || `${terminal.cols * cellWidth + padX * 2}px`;

    // Maintain parked scroll position across scrollback ring eviction and
    // cell-height changes (font refits), and keep Live-following pinned to the
    // bottom across every height or extent change.
    const evictedDelta = evictionOffset - this.lastEvictionOffset;
    const cellHeightChanged = prevCellHeight > 0 && Math.abs(cellHeight - prevCellHeight) >= 0.01;
    const maxTop = Math.max(0, this.scroller.scrollHeight - this.scroller.clientHeight);
    if (this.followTail) {
      this.scroller.scrollTop = maxTop;
    } else if (evictedDelta > 0 || cellHeightChanged) {
      const nextTopRow = Math.max(0, prevTopRow - Math.max(0, evictedDelta));
      this.scroller.scrollTop = Math.max(0, Math.min(maxTop, READER_PAD_Y + nextTopRow * cellHeight));
    }
    this.lastEvictionOffset = evictionOffset;
    this.lastBufferLength = totalRows;
    this.lastCellHeight = cellHeight;
    this.lastCellWidth = cellWidth;

    const range = this.currentBufferRange();
    this.backdrop.sync({
      historyRows: totalRows,
      cols: terminal.cols,
      cellHeight,
      cellWidth,
      rowZeroY: READER_PAD_Y,
      gridWidthPx: state.gridWidthPx,
      fontFamily: state.fontFamily,
      fontSizePx: state.fontSizePx,
      letterSpacing: state.letterSpacing,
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
    });
    this.syncLiveButton();
    this.syncCopyButton();
  }

  extractSelectionRichCopy(): RichCopyPayload | undefined {
    if (!this.openState || this.options.isClosed()) return undefined;
    const state = this.options.getSyncState() ?? this.lastSyncState;
    const range = this.currentBufferRange();
    if (!state || !range) return undefined;
    return extractNormalBufferRangeRichCopy(state.terminal, range, state.fontSizePx);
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
    const terminal = (this.options.getSyncState() ?? this.lastSyncState)?.terminal;
    const range = this.currentBufferRange();
    if (!this.openState || this.options.isClosed() || !terminal || !range) return;
    const text = extractNormalBufferRangeText(terminal, range);
    if (!text) return;
    const row = terminal.buffer.normal.getLine(range.start.y);
    this.options.onPreview(text, row?.translateToString(false, 0, range.start.x) ?? "");
  }

  dispose(): void {
    this.finishDrag();
    if (this.copyResetTimer !== undefined) clearTimeout(this.copyResetTimer);
    this.copyResetTimer = undefined;
    for (const fn of this.cleanup.splice(0)) fn();
    this.backdrop.dispose();
    this.panel.remove();
    this.divider.remove();
    delete this.options.stage.dataset.readerSplit;
    this.options.stage.style.removeProperty("--persea-reader-share");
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
    const hasSel = this.hasSelection();
    this.copyBtn.disabled = !hasSel;
    let url = "";
    let label = "";
    let copyText = "";
    let kind: "url" | "file" = "url";
    let file: FileLinkTarget | undefined;
    let relative: true | undefined;
    let home: true | undefined;
    let relativeText: string | undefined;
    if (hasSel) {
      const payload = this.extractSelectionRichCopy();
      if (payload) {
        const resolved = resolveSingleSelectedLink(payload.plain, this.options.getLinkResolveOptions?.());
        if (resolved) {
          url = resolved.url;
          label = resolved.raw;
          copyText = resolved.copyText;
          kind = resolved.kind;
          file = resolved.file;
          relative = resolved.relative;
          home = resolved.home;
          relativeText = resolved.relativeText;
        }
      }
    }
    this.selectedLinkUrl = url;
    this.selectedLinkRaw = label;
    this.selectedLinkCopyText = copyText;
    this.selectedLinkKind = kind;
    this.selectedLinkFile = file;
    this.selectedLinkRelative = relative;
    this.selectedLinkHome = home;
    this.selectedLinkRelativeText = relativeText;
    this.openLinkBtn.hidden = url === "";
    // A link by itself has nothing to format, and a narrow bar has no room for both.
    this.previewBtn.hidden = !hasSel || url !== "";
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
    const state = this.lastSyncState;
    if (!state || !(this.lastCellHeight > 0) || !(this.lastCellWidth > 0)) return undefined;
    const total = state.terminal.buffer.normal.length;
    const cols = state.terminal.cols;
    if (total <= 0 || cols <= 0) return undefined;
    const z = zoom > 0 && Number.isFinite(zoom) ? zoom : 1;
    const scrollerRect = this.scroller.getBoundingClientRect();
    const visibleRight = scrollerRect.left + this.scroller.clientWidth * z;
    const visibleBottom = scrollerRect.top + this.scroller.clientHeight * z;
    if (clientX < scrollerRect.left || clientX >= visibleRight || clientY < scrollerRect.top || clientY >= visibleBottom) {
      return undefined;
    }
    const rect = this.backdrop.element.getBoundingClientRect();
    const style = getComputedStyle(this.backdrop.element);
    const padLeft = Number.parseFloat(style.paddingLeft);
    const padX = Number.isFinite(padLeft) ? padLeft : READER_PAD_X_FALLBACK;
    const leftEdge = rect.left + padX * z;
    const relY = (clientY - rect.top) / z;
    const relX = (clientX - leftEdge) / z;
    if (relY < 0 || relX < 0) return undefined;
    const row = Math.floor(relY / this.lastCellHeight);
    const col = Math.floor(relX / this.lastCellWidth);
    if (row < 0 || row >= total || col < 0 || col >= cols) return undefined;
    return Object.freeze({ row, col });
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
    for (const seg of segments) {
      const top = rect.top + seg.row * this.lastCellHeight * z;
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

  private currentBufferRange(): IBufferRange | undefined {
    const sel = this.selection;
    const state = this.lastSyncState;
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

  private cellAtClientPoint(clientX: number, clientY: number, mode: "cell" | "boundary"): Readonly<{ row: number; col: number }> | undefined {
    const state = this.lastSyncState;
    if (!state || !(this.lastCellHeight > 0) || !(this.lastCellWidth > 0)) return undefined;
    const total = state.terminal.buffer.normal.length;
    const cols = state.terminal.cols;
    if (total <= 0 || cols <= 0) return undefined;
    const rect = this.backdrop.element.getBoundingClientRect();
    const style = getComputedStyle(this.backdrop.element);
    const padLeft = Number.parseFloat(style.paddingLeft);
    const leftEdge = rect.left + (Number.isFinite(padLeft) ? padLeft : READER_PAD_X_FALLBACK);
    const relY = clientY - rect.top;
    const relX = clientX - leftEdge;
    const row = Math.max(0, Math.min(total - 1, Math.floor(relY / this.lastCellHeight)));
    const rawCol = mode === "boundary"
      ? Math.round(relX / this.lastCellWidth)
      : Math.floor(relX / this.lastCellWidth);
    const maxCol = mode === "boundary" ? cols : cols - 1;
    const col = Math.max(0, Math.min(maxCol, rawCol));
    return { row, col };
  }

  private handleMouseDown(event: MouseEvent): void {
    if (!this.openState || this.options.isClosed() || event.button !== 0) return;
    this.options.syncEviction();
    const state = this.options.getSyncState();
    if (state) this.lastSyncState = state;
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
      this.scroller.scrollTop = Math.max(0, Math.min(maxTop, before + delta));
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
    this.options.syncEviction();
    const state = this.options.getSyncState() ?? this.lastSyncState;
    if (!state) return;
    this.lastSyncState = state;
    const total = state.terminal.buffer.normal.length;
    const cols = state.terminal.cols;
    if (total <= 0 || cols <= 0 || !(this.lastCellHeight > 0)) return;
    const eviction = state.evictionOffset;
    const visibleRows = Math.max(1, Math.floor(this.scroller.clientHeight / this.lastCellHeight));
    const topVisible = Math.max(0, Math.min(total - 1, Math.floor(Math.max(0, this.scroller.scrollTop - READER_PAD_Y) / this.lastCellHeight)));

    let anchorRow: number;
    let focusRow: number;
    if (this.selection) {
      anchorRow = Math.max(0, Math.min(total - 1, this.selection.anchorAbsRow - eviction));
      focusRow = Math.max(0, Math.min(total - 1, this.selection.focusAbsRow - eviction));
    } else {
      anchorRow = topVisible;
      focusRow = topVisible;
    }

    if (direction === "down") focusRow = Math.min(total - 1, focusRow + 1);
    else if (direction === "up") focusRow = Math.max(0, focusRow - 1);
    else if (direction === "page_down") focusRow = Math.min(total - 1, focusRow + visibleRows);
    else if (direction === "page_up") focusRow = Math.max(0, focusRow - visibleRows);
    else if (direction === "home") focusRow = 0;
    else focusRow = total - 1;

    const forward = anchorRow <= focusRow;
    this.selectionAnchor = { absRow: eviction + anchorRow, col: forward ? 0 : cols };
    this.selection = {
      anchorAbsRow: eviction + anchorRow,
      anchorCol: forward ? 0 : cols,
      focusAbsRow: eviction + focusRow,
      focusCol: forward ? cols : 0,
    };
    const rowTop = READER_PAD_Y + focusRow * this.lastCellHeight;
    const rowBottom = rowTop + this.lastCellHeight;
    if (rowTop < this.scroller.scrollTop) {
      this.scroller.scrollTop = Math.max(0, rowTop - READER_PAD_Y);
    } else if (rowBottom > this.scroller.scrollTop + this.scroller.clientHeight) {
      this.scroller.scrollTop = Math.max(0, rowBottom - this.scroller.clientHeight + READER_PAD_Y);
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
      this.options.syncEviction();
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
      event.preventDefault();
      event.stopPropagation();
      if (this.hasSelection()) this.clearSelection();
      else this.setOpen(false);
    }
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
    const backward = this.orientation === "left" ? "ArrowLeft" : "ArrowUp";
    const forward = this.orientation === "left" ? "ArrowRight" : "ArrowDown";
    if (event.key !== backward && event.key !== forward) return;
    event.preventDefault();
    const delta = event.key === backward ? -5 : 5;
    this.sharePercent = Math.max(READER_SHARE_MIN, Math.min(READER_SHARE_MAX, this.sharePercent + delta));
    this.applyStageAttributes();
  }
}
