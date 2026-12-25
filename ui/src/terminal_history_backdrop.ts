import type { IBuffer, IBufferLine, IBufferRange } from "@xterm/xterm";
import type { FoldProjection } from "./terminal_call_folds";
import type { FrozenTerminalCellStyle } from "./frozen_terminal_snapshot";
import type { LinkSegment } from "./terminal_links";
import type { SearchHighlightSegment } from "./terminal_search";
import { extractCellStyle, frozenStyleKey } from "./terminal_rich_copy";
import { measureGlyphAdvance } from "./terminal_typography";

export type HistoryCellRun = Readonly<{
  text: string;
  style: FrozenTerminalCellStyle;
  /** Non-undefined when the run represents a single wide glyph (>1 cell) that needs an explicit column box. */
  cellSpan?: number;
}>;

const DEFAULT_FG = "#f3f4f6";
const DEFAULT_BG = "#111318";
const OVERSCAN_ROWS = 6;
const MAX_POOLED_ROWS = 128;

export function dimForegroundColor(foreground: string | undefined, defaultForeground: string): string {
  const base = foreground ?? (defaultForeground || DEFAULT_FG);
  return `color-mix(in srgb, ${base} 50%, transparent)`;
}

export function extractBufferLineRuns(
  line: IBufferLine | undefined,
  cols: number,
  theme: Readonly<Record<string, string | undefined>>,
  drawBoldBright: boolean,
): readonly HistoryCellRun[] {
  if (!line || cols <= 0) return [];
  const runs: HistoryCellRun[] = [];
  let lastLeadIndex = -1;
  for (let column = 0; column < cols; column += 1) {
    const cell = line.getCell(column);
    if (!cell) {
      const emptyStyle: FrozenTerminalCellStyle = Object.freeze({});
      const previous = runs.at(-1);
      if (previous && previous.cellSpan === undefined && frozenStyleKey(previous.style) === frozenStyleKey(emptyStyle)) {
        runs[runs.length - 1] = Object.freeze({ text: previous.text + " ", style: previous.style });
      } else {
        runs.push(Object.freeze({ text: " ", style: emptyStyle }));
      }
      lastLeadIndex = runs.length - 1;
      continue;
    }
    const width = cell.getWidth();
    if (width === 0) {
      const combining = cell.getChars();
      if (combining && lastLeadIndex >= 0 && lastLeadIndex < runs.length) {
        const lead = runs[lastLeadIndex]!;
        runs[lastLeadIndex] = Object.freeze({
          text: lead.text + combining,
          style: lead.style,
          ...(lead.cellSpan !== undefined ? { cellSpan: lead.cellSpan } : {}),
        });
      }
      continue;
    }
    const chars = cell.getChars() || " ";
    const style = extractCellStyle(cell, theme, drawBoldBright);
    if (width > 1) {
      runs.push(Object.freeze({ text: chars, style, cellSpan: width }));
      lastLeadIndex = runs.length - 1;
      continue;
    }
    const previous = runs.at(-1);
    if (previous && previous.cellSpan === undefined && frozenStyleKey(previous.style) === frozenStyleKey(style)) {
      runs[runs.length - 1] = Object.freeze({ text: previous.text + chars, style });
    } else {
      runs.push(Object.freeze({ text: chars, style }));
    }
    lastLeadIndex = runs.length - 1;
  }
  return runs;
}

export function applyFrozenCellStyle(
  element: HTMLElement,
  style: FrozenTerminalCellStyle,
  defaultForeground: string,
): void {
  if (style.dim) {
    element.style.color = dimForegroundColor(style.foreground, defaultForeground);
  } else if (style.foreground) {
    element.style.color = style.foreground;
  }
  if (style.background) element.style.backgroundColor = style.background;
  if (style.bold) element.style.fontWeight = "700";
  if (style.italic) element.style.fontStyle = "italic";
  if (style.invisible) {
    element.dataset.invisible = "true";
    element.style.visibility = "hidden";
    element.setAttribute("aria-hidden", "true");
  }
  if (style.blink) {
    element.dataset.blink = "true";
    element.classList.add("persea-unified-select__cell--blink");
  }
  if (style.overline) element.dataset.overline = "true";
  const decorations = [
    style.underline ? "underline" : "",
    style.strikethrough ? "line-through" : "",
    style.overline ? "overline" : "",
  ].filter(Boolean);
  if (decorations.length > 0) element.style.textDecorationLine = decorations.join(" ");
}

export type CellTypography = Readonly<{ fontFamily: string; fontSizePx: number; cellWidthPx: number }>;

/** Smallest spacing error worth its own element; a whole row of smaller ones stays within a cell. */
const GLYPH_DRIFT_TOLERANCE_PX = 0.05;

/**
 * Fills a cell span so that every glyph starts on its own column. A glyph the
 * terminal font lacks (`\u23bf`, some symbols, CJK) comes from a fallback font with
 * another advance and would shift the rest of the row away from the column grid
 * that hit testing and highlights use. Like xterm's renderer, give such a glyph
 * the letter spacing that fills its columns.
 */
export function setCellText(
  element: HTMLElement,
  text: string,
  style: FrozenTerminalCellStyle,
  typography: CellTypography,
  columnsAt: (offset: number) => number = () => 1,
): void {
  element.textContent = text;
  if (/^[\u0000-\u00a0]*$/.test(text) || !(typography.cellWidthPx > 0)) return;
  const cssFont = `${style.italic ? "italic " : ""}${style.bold ? "700 " : ""}${typography.fontSizePx}px ${typography.fontFamily}`;
  const regular = measureGlyphAdvance(cssFont, "W");
  if (regular === undefined) return;
  const parts: Array<string | HTMLElement> = [];
  let plainFrom = 0;
  for (const match of text.matchAll(/[^\u0000-\u00a0]\p{M}*/gu)) {
    const columns = columnsAt(match.index);
    const advance = columns > 0 ? measureGlyphAdvance(cssFont, match[0]) : undefined;
    if (advance === undefined) continue;
    const spacing = columns * typography.cellWidthPx - advance;
    if (Math.abs(spacing - (typography.cellWidthPx - regular)) <= GLYPH_DRIFT_TOLERANCE_PX) continue;
    const glyph = document.createElement("span");
    glyph.style.letterSpacing = `${spacing}px`;
    glyph.textContent = match[0];
    parts.push(text.slice(plainFrom, match.index), glyph);
    plainFrom = match.index + match[0].length;
  }
  if (parts.length > 0) element.replaceChildren(...parts.filter((part) => part !== ""), text.slice(plainFrom));
}

export function renderRunsIntoRow(
  rowElement: HTMLElement,
  runs: readonly HistoryCellRun[],
  defaultForeground: string,
  typography: CellTypography,
  cellClassName: string,
): void {
  const fragment = document.createDocumentFragment();
  for (const run of runs) {
    const span = document.createElement("span");
    span.className = cellClassName;
    applyFrozenCellStyle(span, run.style, defaultForeground);
    if (run.cellSpan !== undefined) {
      span.textContent = run.text;
      if (typography.cellWidthPx > 0) {
        span.style.display = "inline-block";
        span.style.width = `${run.cellSpan * typography.cellWidthPx}px`;
      }
    } else {
      setCellText(span, run.text, run.style, typography);
    }
    fragment.append(span);
  }
  rowElement.replaceChildren(fragment);
}

export type HistoryBackdropSyncParams = Readonly<{
  historyRows: number;
  cols: number;
  cellHeight: number;
  cellWidth: number;
  rowZeroY: number;
  gridWidthPx: string;
  fontFamily: string;
  fontSizePx: number;
  letterSpacing: string;
  background: string;
  foreground: string;
  selectionBackground: string;
  scrollTop: number;
  viewportHeight: number;
  evictionOffset: number;
  buffer: IBuffer;
  theme: Readonly<Record<string, string | undefined>>;
  themeKey: string;
  drawBoldBright: boolean;
  selection: IBufferRange | undefined;
  /**
   * Optional first buffer row index considered live/mutable (typically
   * `buffer.baseY` when rendering full-buffer Reader Split over
   * `0 .. buffer.length - 1`). Rows `< mutableFrom` remain cached as immutable
   * scrollback; rows `>= mutableFrom` refresh on sync, and rows crossing from
   * `[prevMutableFrom, nextMutableFrom)` are re-rendered one final time so
   * scrolled-off rows never freeze with stale mid-frame content.
   */
  mutableFrom?: number;
  /**
   * When true, defers live-region re-renders and boundary-crossing finalization
   * (e.g. while an operator is actively dragging a selection inside the reader)
   * until resumed.
   */
  pauseMutableRefresh?: boolean;
  /**
   * Optional Reader-only fold projection translating visible row indices to
   * source buffer rows. Main view always omits this (`undefined`) for zero
   * scanning, projection, or layout overhead.
   */
  foldProjection?: FoldProjection;
}>;

type RenderedRow = {
  element: HTMLDivElement;
  bufferRow: number;
  contentKey?: string;
};

function runsContentKey(runs: readonly HistoryCellRun[]): string {
  let out = "";
  for (let i = 0; i < runs.length; i += 1) {
    const run = runs[i]!;
    out += `${run.text.length}:${run.text}\u0001${frozenStyleKey(run.style)}\u0001${run.cellSpan ?? 1}\u0002`;
  }
  return out;
}

/**
 * Virtualized read-only scrollback renderer positioned directly above the
 * live xterm host inside `.persea-unified-scroll-range`. Reads exclusively
 * from `terminal.buffer.normal` (single VT100 and transcript authority) and
 * paints only the visible history rows `[first, end) ∩ [0, historyRows)`.
 */
export class TerminalHistoryBackdrop {
  readonly element: HTMLDivElement;
  private readonly selectionLayer: HTMLDivElement;
  private readonly searchLayer: HTMLDivElement;
  private readonly linkLayer: HTMLDivElement;
  private readonly rowsLayer: HTMLDivElement;
  private readonly rendered = new Map<number, RenderedRow>();
  private readonly pool: HTMLDivElement[] = [];

  private lastSignature = "";
  private lastHistoryRows = 0;
  private lastCellHeight = 0;
  private lastCellWidth = 0;
  private lastCols = 0;
  private lastRowZeroY = -1;
  private lastGridWidth = "";
  private lastFontSize = -1;
  private lastLetterSpacing = "";
  private lastFontFamily = "";
  private lastBg = "";
  private lastFg = "";
  private lastSelBg = "";
  private visibleFirst = 0;
  private visibleEnd = 0;
  private lastSelectionKey = "";
  private lastSearchKey = "";
  private activeSearchSegments?: readonly SearchHighlightSegment[];
  private lastLinkKey = "";
  private activeLinkSegments?: readonly LinkSegment[];
  private activeFoldProjection?: FoldProjection;
  private lastFoldRevision = -1;
  private lastMutableFromAbs = Number.POSITIVE_INFINITY;

  constructor(options?: Readonly<{ accessible?: boolean }>) {
    const root = document.createElement("div");
    root.className = "persea-unified-history";
    root.hidden = true;
    if (!options?.accessible) root.setAttribute("aria-hidden", "true");
    const selectionLayer = document.createElement("div");
    selectionLayer.className = "persea-unified-history__selection";
    selectionLayer.setAttribute("aria-hidden", "true");
    const searchLayer = document.createElement("div");
    searchLayer.className = "persea-unified-history__search";
    searchLayer.setAttribute("aria-hidden", "true");
    const linkLayer = document.createElement("div");
    linkLayer.className = "persea-unified-history__links";
    linkLayer.setAttribute("aria-hidden", "true");
    const rowsLayer = document.createElement("div");
    rowsLayer.className = "persea-unified-history__rows";
    root.append(selectionLayer, searchLayer, linkLayer, rowsLayer);
    this.element = root;
    this.selectionLayer = selectionLayer;
    this.searchLayer = searchLayer;
    this.linkLayer = linkLayer;
    this.rowsLayer = rowsLayer;
  }

  getVisibleRange(): Readonly<{ first: number; end: number }> {
    return Object.freeze({ first: this.visibleFirst, end: this.visibleEnd });
  }

  invalidate(): void {
    this.lastSignature = "";
    this.lastSelectionKey = "";
    this.lastSearchKey = "";
    this.lastLinkKey = "";
    this.lastFoldRevision = -1;
    this.lastMutableFromAbs = Number.POSITIVE_INFINITY;
    for (const entry of this.rendered.values()) {
      entry.element.remove();
      entry.element.replaceChildren();
      delete entry.element.dataset.sourceRow;
      delete entry.element.dataset.foldCollapsed;
      if (this.pool.length < MAX_POOLED_ROWS) this.pool.push(entry.element);
    }
    this.rendered.clear();
  }

  hide(): void {
    if (!this.element.hidden) this.element.hidden = true;
    if (this.rendered.size > 0) this.invalidate();
    if (this.selectionLayer.childElementCount > 0) this.selectionLayer.replaceChildren();
    if (this.searchLayer.childElementCount > 0) this.searchLayer.replaceChildren();
    if (this.linkLayer.childElementCount > 0) this.linkLayer.replaceChildren();
    this.lastHistoryRows = 0;
    this.visibleFirst = 0;
    this.visibleEnd = 0;
    this.lastSelectionKey = "";
    this.lastSearchKey = "";
    this.lastLinkKey = "";
    this.activeSearchSegments = undefined;
    this.activeLinkSegments = undefined;
    this.activeFoldProjection = undefined;
    this.lastFoldRevision = -1;
    this.lastMutableFromAbs = Number.POSITIVE_INFINITY;
  }

  sync(params: HistoryBackdropSyncParams): void {
    const proj = params.foldProjection;
    const { cols, cellHeight, cellWidth, rowZeroY } = params;
    const historyRows = proj ? proj.visibleCount : params.historyRows;
    if (historyRows <= 0 || cols <= 0 || !(cellHeight > 0) || !(cellWidth > 0)) {
      this.hide();
      return;
    }

    if (proj === undefined && this.lastFoldRevision !== -1) {
      this.invalidate();
    }
    this.activeFoldProjection = proj;
    this.lastFoldRevision = proj ? proj.revision : -1;

    const signature = `${cols}|${params.themeKey}|${params.drawBoldBright ? 1 : 0}|${params.fontSizePx}|${cellWidth.toFixed(3)}|${params.letterSpacing}|${params.fontFamily}`;
    if (signature !== this.lastSignature) {
      this.invalidate();
      this.lastSignature = signature;
      this.activeFoldProjection = proj;
      this.lastFoldRevision = proj ? proj.revision : -1;
    }

    if (this.element.hidden) this.element.hidden = false;

    const topPx = `${rowZeroY}px`;
    if (this.lastRowZeroY !== rowZeroY) {
      this.element.style.top = topPx;
      this.lastRowZeroY = rowZeroY;
    }
    const heightPx = `${historyRows * cellHeight}px`;
    if (this.lastHistoryRows !== historyRows || this.lastCellHeight !== cellHeight) {
      this.element.style.height = heightPx;
      this.element.style.setProperty("--persea-history-row-height", `${cellHeight}px`);
    }
    if (this.lastGridWidth !== params.gridWidthPx) {
      this.element.style.width = params.gridWidthPx;
      this.element.style.setProperty("--persea-unified-grid-width", params.gridWidthPx);
      this.lastGridWidth = params.gridWidthPx;
    }
    if (this.lastFontFamily !== params.fontFamily) {
      this.element.style.fontFamily = params.fontFamily;
      this.lastFontFamily = params.fontFamily;
    }
    if (this.lastFontSize !== params.fontSizePx) {
      this.element.style.fontSize = `${params.fontSizePx}px`;
      this.lastFontSize = params.fontSizePx;
    }
    if (this.lastLetterSpacing !== params.letterSpacing) {
      this.element.style.letterSpacing = params.letterSpacing;
      this.lastLetterSpacing = params.letterSpacing;
    }
    if (this.lastBg !== params.background) {
      this.element.style.backgroundColor = params.background || DEFAULT_BG;
      this.lastBg = params.background;
    }
    if (this.lastFg !== params.foreground) {
      this.element.style.color = params.foreground || DEFAULT_FG;
      this.lastFg = params.foreground;
    }
    if (this.lastSelBg !== params.selectionBackground) {
      this.element.style.setProperty("--persea-history-selection-bg", params.selectionBackground);
      this.lastSelBg = params.selectionBackground;
    }

    const heightChanged = this.lastCellHeight !== cellHeight;
    this.lastHistoryRows = historyRows;
    this.lastCellHeight = cellHeight;
    this.lastCellWidth = cellWidth;
    this.lastCols = cols;

    const first = Math.max(0, Math.min(historyRows, Math.floor((params.scrollTop - rowZeroY) / cellHeight) - OVERSCAN_ROWS));
    const end = Math.max(first, Math.min(historyRows, Math.ceil((params.scrollTop + params.viewportHeight - rowZeroY) / cellHeight) + OVERSCAN_ROWS));
    this.visibleFirst = first;
    this.visibleEnd = end;

    const sourceTotal = proj ? proj.sourceCount : historyRows;
    const mutableFrom = params.mutableFrom !== undefined
      ? Math.max(0, Math.min(sourceTotal, params.mutableFrom))
      : sourceTotal;
    const nextMutableFromAbs = params.evictionOffset + mutableFrom;
    const pauseMutable = params.pauseMutableRefresh === true;

    const typography: CellTypography = { fontFamily: params.fontFamily, fontSizePx: params.fontSizePx, cellWidthPx: cellWidth };
    const toAppend = document.createDocumentFragment();

    if (proj) {
      const visibleAbsIds = new Set<number>();
      for (let visRow = first; visRow < end; visRow += 1) {
        visibleAbsIds.add(params.evictionOffset + proj.sourceRow(visRow));
      }
      for (const [absId, entry] of this.rendered) {
        if (!visibleAbsIds.has(absId)) {
          entry.element.remove();
          entry.element.replaceChildren();
          delete entry.element.dataset.sourceRow;
          delete entry.element.dataset.foldCollapsed;
          if (this.pool.length < MAX_POOLED_ROWS) this.pool.push(entry.element);
          this.rendered.delete(absId);
        }
      }
      for (let visRow = first; visRow < end; visRow += 1) {
        const srcRow = proj.sourceRow(visRow);
        const absId = params.evictionOffset + srcRow;
        const foldHere = proj.foldAt(visRow);
        const isCollapsedInvocation = foldHere !== undefined && !foldHere.expanded;
        const existing = this.rendered.get(absId);
        if (existing) {
          if (existing.bufferRow !== visRow || heightChanged) {
            existing.bufferRow = visRow;
            existing.element.dataset.row = String(visRow);
            existing.element.style.transform = `translateY(${visRow * cellHeight}px)`;
            existing.element.style.height = `${cellHeight}px`;
            existing.element.style.lineHeight = `${cellHeight}px`;
          }
          if (existing.element.dataset.sourceRow !== String(srcRow)) {
            existing.element.dataset.sourceRow = String(srcRow);
          }
          if (isCollapsedInvocation) {
            existing.element.dataset.foldCollapsed = "true";
          } else if (existing.element.dataset.foldCollapsed !== undefined) {
            delete existing.element.dataset.foldCollapsed;
          }
          const crossedIntoHistory = absId >= this.lastMutableFromAbs && absId < nextMutableFromAbs;
          const inLiveRegion = srcRow >= mutableFrom;
          if (!pauseMutable && (crossedIntoHistory || inLiveRegion)) {
            const runs = extractBufferLineRuns(params.buffer.getLine(srcRow), cols, params.theme, params.drawBoldBright);
            const nextKey = runsContentKey(runs);
            if (existing.contentKey !== nextKey) {
              renderRunsIntoRow(existing.element, runs, params.foreground || DEFAULT_FG, typography, "persea-unified-history__cell");
              existing.contentKey = nextKey;
            }
            if (crossedIntoHistory && !inLiveRegion) {
              existing.contentKey = undefined;
            }
          }
          continue;
        }
        const element = this.pool.pop() ?? document.createElement("div");
        element.className = "persea-unified-history__row";
        element.dataset.row = String(visRow);
        element.dataset.sourceRow = String(srcRow);
        if (isCollapsedInvocation) element.dataset.foldCollapsed = "true";
        else delete element.dataset.foldCollapsed;
        element.style.transform = `translateY(${visRow * cellHeight}px)`;
        element.style.height = `${cellHeight}px`;
        element.style.lineHeight = `${cellHeight}px`;
        const runs = extractBufferLineRuns(params.buffer.getLine(srcRow), cols, params.theme, params.drawBoldBright);
        renderRunsIntoRow(element, runs, params.foreground || DEFAULT_FG, typography, "persea-unified-history__cell");
        const contentKey = srcRow >= mutableFrom ? runsContentKey(runs) : undefined;
        this.rendered.set(absId, { element, bufferRow: visRow, ...(contentKey !== undefined ? { contentKey } : {}) });
        toAppend.append(element);
      }
    } else {
      const minAbs = params.evictionOffset + first;
      const maxAbs = params.evictionOffset + end;

      for (const [absId, entry] of this.rendered) {
        if (absId < minAbs || absId >= maxAbs) {
          entry.element.remove();
          entry.element.replaceChildren();
          delete entry.element.dataset.sourceRow;
          delete entry.element.dataset.foldCollapsed;
          if (this.pool.length < MAX_POOLED_ROWS) this.pool.push(entry.element);
          this.rendered.delete(absId);
        }
      }

      for (let row = first; row < end; row += 1) {
        const absId = params.evictionOffset + row;
        const existing = this.rendered.get(absId);
        if (existing) {
          if (existing.bufferRow !== row || heightChanged) {
            existing.bufferRow = row;
            existing.element.dataset.row = String(row);
            existing.element.style.transform = `translateY(${row * cellHeight}px)`;
            existing.element.style.height = `${cellHeight}px`;
            existing.element.style.lineHeight = `${cellHeight}px`;
          }
          const crossedIntoHistory = absId >= this.lastMutableFromAbs && absId < nextMutableFromAbs;
          const inLiveRegion = row >= mutableFrom;
          if (!pauseMutable && (crossedIntoHistory || inLiveRegion)) {
            const runs = extractBufferLineRuns(params.buffer.getLine(row), cols, params.theme, params.drawBoldBright);
            const nextKey = runsContentKey(runs);
            if (existing.contentKey !== nextKey) {
              renderRunsIntoRow(existing.element, runs, params.foreground || DEFAULT_FG, typography, "persea-unified-history__cell");
              existing.contentKey = nextKey;
            }
            if (crossedIntoHistory && !inLiveRegion) {
              // Now permanently immutable scrollback; drop mutable comparison key.
              existing.contentKey = undefined;
            }
          }
          continue;
        }
        const element = this.pool.pop() ?? document.createElement("div");
        element.className = "persea-unified-history__row";
        element.dataset.row = String(row);
        delete element.dataset.sourceRow;
        delete element.dataset.foldCollapsed;
        element.style.transform = `translateY(${row * cellHeight}px)`;
        element.style.height = `${cellHeight}px`;
        element.style.lineHeight = `${cellHeight}px`;
        const runs = extractBufferLineRuns(params.buffer.getLine(row), cols, params.theme, params.drawBoldBright);
        renderRunsIntoRow(element, runs, params.foreground || DEFAULT_FG, typography, "persea-unified-history__cell");
        const contentKey = row >= mutableFrom ? runsContentKey(runs) : undefined;
        this.rendered.set(absId, { element, bufferRow: row, ...(contentKey !== undefined ? { contentKey } : {}) });
        toAppend.append(element);
      }
    }
    if (toAppend.childNodes.length > 0) this.rowsLayer.append(toAppend);
    if (!pauseMutable) {
      this.lastMutableFromAbs = nextMutableFromAbs;
    }

    this.syncSelection(params.selection);
    this.syncSearchHighlights(this.activeSearchSegments);
    this.syncLinkHighlight(this.activeLinkSegments);
  }

  syncSearchHighlights(segments: readonly SearchHighlightSegment[] | undefined): void {
    this.activeSearchSegments = segments && segments.length > 0 ? segments : undefined;
    if (
      this.element.hidden
      || this.lastHistoryRows <= 0
      || !this.activeSearchSegments
      || !(this.lastCellHeight > 0)
      || !(this.lastCellWidth > 0)
    ) {
      if (this.lastSearchKey !== "") {
        this.searchLayer.replaceChildren();
        this.lastSearchKey = "";
      }
      return;
    }
    const proj = this.activeFoldProjection;
    const visible: Array<{ row: number; startCol: number; endCol: number; active: boolean }> = [];
    for (const seg of this.activeSearchSegments) {
      const visRow = proj ? proj.visibleRow(seg.row) : seg.row;
      if (visRow === undefined || visRow < this.visibleFirst || visRow >= this.visibleEnd || visRow >= this.lastHistoryRows) continue;
      const startCol = Math.max(0, Math.min(this.lastCols, seg.startCol));
      const endCol = Math.max(startCol, Math.min(this.lastCols, seg.endCol));
      if (endCol > startCol) visible.push({ row: visRow, startCol, endCol, active: seg.active });
    }
    if (visible.length === 0) {
      if (this.lastSearchKey !== "") {
        this.searchLayer.replaceChildren();
        this.lastSearchKey = "";
      }
      return;
    }
    const key = `${this.lastFoldRevision}|${visible.map((s) => `${s.row}:${s.startCol}-${s.endCol}:${s.active ? 1 : 0}`).join(",")}|${this.lastCellHeight.toFixed(3)}|${this.lastCellWidth.toFixed(3)}`;
    if (key === this.lastSearchKey) return;
    this.lastSearchKey = key;

    const fragment = document.createDocumentFragment();
    for (const seg of visible) {
      const mark = document.createElement("div");
      mark.className = seg.active
        ? "persea-unified-search-mark persea-unified-search-mark--active"
        : "persea-unified-search-mark";
      mark.style.transform = `translate(${seg.startCol * this.lastCellWidth}px, ${seg.row * this.lastCellHeight}px)`;
      mark.style.width = `${(seg.endCol - seg.startCol) * this.lastCellWidth}px`;
      mark.style.height = `${this.lastCellHeight}px`;
      fragment.append(mark);
    }
    this.searchLayer.replaceChildren(fragment);
  }

  syncLinkHighlight(segments: readonly LinkSegment[] | undefined): void {
    this.activeLinkSegments = segments && segments.length > 0 ? segments : undefined;
    if (
      this.element.hidden
      || this.lastHistoryRows <= 0
      || !this.activeLinkSegments
      || !(this.lastCellHeight > 0)
      || !(this.lastCellWidth > 0)
    ) {
      if (this.lastLinkKey !== "") {
        this.linkLayer.replaceChildren();
        this.lastLinkKey = "";
      }
      return;
    }
    const proj = this.activeFoldProjection;
    const visible: LinkSegment[] = [];
    for (const seg of this.activeLinkSegments) {
      const visRow = proj ? proj.visibleRow(seg.row) : seg.row;
      if (visRow === undefined || visRow < this.visibleFirst || visRow >= this.visibleEnd || visRow >= this.lastHistoryRows) continue;
      const startCol = Math.max(0, Math.min(this.lastCols, seg.startCol));
      const endCol = Math.max(startCol, Math.min(this.lastCols, seg.endCol));
      if (endCol > startCol) visible.push({ row: visRow, startCol, endCol });
    }
    if (visible.length === 0) {
      if (this.lastLinkKey !== "") {
        this.linkLayer.replaceChildren();
        this.lastLinkKey = "";
      }
      return;
    }
    const key = `${this.lastFoldRevision}|${visible.map((s) => `${s.row}:${s.startCol}-${s.endCol}`).join(",")}|${this.lastCellHeight.toFixed(3)}|${this.lastCellWidth.toFixed(3)}`;
    if (key === this.lastLinkKey) return;
    this.lastLinkKey = key;

    const fragment = document.createDocumentFragment();
    for (const seg of visible) {
      const bar = document.createElement("div");
      bar.className = "persea-unified-history__link-bar";
      bar.style.transform = `translate(${seg.startCol * this.lastCellWidth}px, ${seg.row * this.lastCellHeight}px)`;
      bar.style.width = `${(seg.endCol - seg.startCol) * this.lastCellWidth}px`;
      bar.style.height = `${this.lastCellHeight}px`;
      fragment.append(bar);
    }
    this.linkLayer.replaceChildren(fragment);
  }

  syncSelection(selection: IBufferRange | undefined): void {
    if (this.element.hidden || this.lastHistoryRows <= 0 || !selection || !(this.lastCellHeight > 0) || !(this.lastCellWidth > 0)) {
      if (this.lastSelectionKey !== "") {
        this.selectionLayer.replaceChildren();
        this.lastSelectionKey = "";
      }
      return;
    }
    const forward = selection.start.y < selection.end.y
      || (selection.start.y === selection.end.y && selection.start.x <= selection.end.x);
    const start = forward ? selection.start : selection.end;
    const end = forward ? selection.end : selection.start;
    const proj = this.activeFoldProjection;
    if (proj) {
      const visFrom = this.visibleFirst;
      const visTo = Math.min(this.visibleEnd - 1, this.lastHistoryRows - 1);
      if (visFrom > visTo) {
        if (this.lastSelectionKey !== "") {
          this.selectionLayer.replaceChildren();
          this.lastSelectionKey = "";
        }
        return;
      }
      const key = `p:${proj.revision}|${start.x},${start.y}:${end.x},${end.y}|${visFrom}-${visTo}|${this.lastCellHeight.toFixed(3)}|${this.lastCellWidth.toFixed(3)}`;
      if (key === this.lastSelectionKey) return;
      this.lastSelectionKey = key;

      const fragment = document.createDocumentFragment();
      for (let visRow = visFrom; visRow <= visTo; visRow += 1) {
        const srcRow = proj.sourceRow(visRow);
        if (srcRow < start.y || srcRow > end.y) continue;
        const colFrom = srcRow === start.y ? Math.max(0, Math.min(this.lastCols, start.x)) : 0;
        const colTo = srcRow === end.y ? Math.max(colFrom, Math.min(this.lastCols, end.x)) : this.lastCols;
        if (colTo <= colFrom) continue;
        const bar = document.createElement("div");
        bar.className = "persea-unified-history__sel";
        bar.style.transform = `translate(${colFrom * this.lastCellWidth}px, ${visRow * this.lastCellHeight}px)`;
        bar.style.width = `${(colTo - colFrom) * this.lastCellWidth}px`;
        bar.style.height = `${this.lastCellHeight}px`;
        fragment.append(bar);
      }
      this.selectionLayer.replaceChildren(fragment);
      return;
    }
    const fromRow = Math.max(this.visibleFirst, start.y);
    const toRow = Math.min(this.visibleEnd - 1, this.lastHistoryRows - 1, end.y);
    if (fromRow > toRow) {
      if (this.lastSelectionKey !== "") {
        this.selectionLayer.replaceChildren();
        this.lastSelectionKey = "";
      }
      return;
    }
    const key = `${start.x},${start.y}:${end.x},${end.y}|${fromRow}-${toRow}|${this.lastCellHeight.toFixed(3)}|${this.lastCellWidth.toFixed(3)}`;
    if (key === this.lastSelectionKey) return;
    this.lastSelectionKey = key;

    const fragment = document.createDocumentFragment();
    for (let row = fromRow; row <= toRow; row += 1) {
      const colFrom = row === start.y ? Math.max(0, Math.min(this.lastCols, start.x)) : 0;
      const colTo = row === end.y ? Math.max(colFrom, Math.min(this.lastCols, end.x)) : this.lastCols;
      if (colTo <= colFrom) continue;
      const bar = document.createElement("div");
      bar.className = "persea-unified-history__sel";
      bar.style.transform = `translate(${colFrom * this.lastCellWidth}px, ${row * this.lastCellHeight}px)`;
      bar.style.width = `${(colTo - colFrom) * this.lastCellWidth}px`;
      bar.style.height = `${this.lastCellHeight}px`;
      fragment.append(bar);
    }
    this.selectionLayer.replaceChildren(fragment);
  }

  dispose(): void {
    this.hide();
    this.pool.length = 0;
    this.element.remove();
  }
}
