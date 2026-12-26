import type { IBuffer, IBufferCell, IBufferLine } from "@xterm/xterm";

/** Maximum total rows spanned by a single foldable call candidate (`headerRow..closingRow` inclusive). */
export const MAX_CALL_FOLD_ROWS = 256;
/** Maximum reconstructed UTF-8 JSON argument payload bytes per foldable call candidate. */
export const MAX_CALL_FOLD_BYTES = 32 * 1024;

const HEADER_BULLET = "\u2022";
const HEADER_WORD = "Called";
const INVOCATION_PREFIX = "  \u2514 ";
const INVOCATION_TOOL = "context-mode.ctx_execute(";
const HARD_WRAP_INDENT_COLS = 8;

const INVOCATION_TOOL_START = INVOCATION_PREFIX.length; // 4
const INVOCATION_OPEN_BRACE_COL = INVOCATION_TOOL_START + INVOCATION_TOOL.length; // 29
const MIN_INVOCATION_COLS = INVOCATION_OPEN_BRACE_COL + 1; // 30

export type CallFold = Readonly<{
  /** Stable identity across scrollback ring eviction: `evictionOffset + headerRow`. */
  id: number;
  /** 0-based source buffer row index of `• Called`. */
  headerRow: number;
  /** 0-based source buffer row index of `  └ context-mode.ctx_execute({…`. */
  invocationRow: number;
  /** 0-based source buffer row index containing the structural closing `)`. */
  closingRow: number;
  /** Number of source rows hidden when collapsed (`closingRow - invocationRow`, always `>= 1`). */
  hiddenCount: number;
  /** 0-based column strictly past the last visible non-space character on `invocationRow`. */
  invocationEndCol: number;
  /** Whether the operator has individually expanded this call inline. */
  expanded: boolean;
}>;

export type FoldProjection = Readonly<{
  /** Total source buffer rows when this projection was created. */
  sourceCount: number;
  /** Visible row count after hiding collapsed fold interiors. */
  visibleCount: number;
  /** Monotonic revision counter bumped whenever visible mapping or fold state changes. */
  revision: number;
  /** All detected folds (collapsed and expanded), sorted by `headerRow` ascending, non-overlapping. */
  folds: readonly CallFold[];
  /** Maps a visible row index `[0, visibleCount)` to its source buffer row index `[0, sourceCount)`. */
  sourceRow(visibleRow: number): number;
  /** Maps a source buffer row index `[0, sourceCount)` to its visible row index, or `undefined` if hidden. */
  visibleRow(sourceRow: number): number | undefined;
  /** Maps a source buffer row index to its visible row, snapping hidden interior rows to their fold's invocation row. */
  nearestVisibleRow(sourceRow: number): number;
  /** Returns the fold (collapsed or expanded) whose invocation row maps to `visibleRow`, if any. */
  foldAt(visibleRow: number): CallFold | undefined;
}>;

export type ScanCallFoldsOptions = Readonly<{
  evictionOffset?: number;
  startRow?: number;
  endRow?: number;
  expandedIds?: ReadonlySet<number>;
}>;

function utf8ByteLength(str: string): number {
  let bytes = 0;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
        continue;
      }
      bytes += 3;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function lineColLimit(line: IBufferLine, cols: number): number {
  return Math.min(cols, line.length);
}

function isPlainSpaceCell(cell: IBufferCell): boolean {
  if (cell.getWidth() !== 1 || cell.isInvisible() || cell.isInverse()) return false;
  const ch = cell.getChars();
  return ch === "" || ch === " ";
}

function hasOnlyTrailingSpaces(
  line: IBufferLine,
  fromCol: number,
  maxCol: number,
  scratch: IBufferCell,
): boolean {
  for (let col = fromCol; col < maxCol; col += 1) {
    const cell = line.getCell(col, scratch);
    if (!cell) continue;
    const width = cell.getWidth();
    const chars = cell.getChars();
    if (width === 0) {
      if (chars !== "") return false;
      continue;
    }
    if (chars !== "" && chars !== " ") return false;
  }
  return true;
}

/**
 * Matches an exact standalone `• Called` header at col 0.
 * Uses raw xterm `IBufferCell` attributes (never rendered CSS colors):
 * - Bullet `•`: bold, non-dim, non-inverse, non-invisible, ANSI palette index 2 (32 or 38;5;2)
 * - Space at col 1
 * - `Called` at cols 2..7: bold, non-dim, non-inverse, non-invisible
 * - Only trailing spaces/empty cells after col 7
 */
function matchesCalledHeader(
  line: IBufferLine,
  cols: number,
  scratch: IBufferCell,
): boolean {
  if (line.isWrapped) return false;
  const maxCol = lineColLimit(line, cols);
  if (maxCol < 2 + HEADER_WORD.length) return false;

  const bullet = line.getCell(0, scratch);
  if (
    !bullet
    || bullet.getWidth() !== 1
    || bullet.getChars() !== HEADER_BULLET
    || !bullet.isBold()
    || !!bullet.isDim()
    || !!bullet.isInverse()
    || !!bullet.isInvisible()
    || !bullet.isFgPalette()
    || bullet.getFgColor() !== 2
  ) {
    return false;
  }

  const gap = line.getCell(1, scratch);
  if (!gap || !isPlainSpaceCell(gap)) return false;

  for (let i = 0; i < HEADER_WORD.length; i += 1) {
    const cell = line.getCell(2 + i, scratch);
    if (
      !cell
      || cell.getWidth() !== 1
      || cell.getChars() !== HEADER_WORD[i]
      || !cell.isBold()
      || !!cell.isDim()
      || !!cell.isInverse()
      || !!cell.isInvisible()
    ) {
      return false;
    }
  }

  return hasOnlyTrailingSpaces(line, 2 + HEADER_WORD.length, maxCol, scratch);
}

/**
 * Matches `  └ context-mode.ctx_execute({` at cols 0..29 of `headerRow + 1`:
 * - cols 0..3: dim `"  └ "`
 * - cols 4..28: non-dim `"context-mode.ctx_execute("` (any foreground/accent color)
 * - col 29: dim `"{"`
 */
function matchesInvocationPrefix(
  line: IBufferLine,
  cols: number,
  scratch: IBufferCell,
): boolean {
  if (line.isWrapped) return false;
  const maxCol = lineColLimit(line, cols);
  if (maxCol < MIN_INVOCATION_COLS) return false;

  for (let i = 0; i < INVOCATION_PREFIX.length; i += 1) {
    const cell = line.getCell(i, scratch);
    if (
      !cell
      || cell.getWidth() !== 1
      || cell.getChars() !== INVOCATION_PREFIX[i]
      || !cell.isDim()
      || !!cell.isInverse()
      || !!cell.isInvisible()
    ) {
      return false;
    }
  }

  for (let i = 0; i < INVOCATION_TOOL.length; i += 1) {
    const cell = line.getCell(INVOCATION_TOOL_START + i, scratch);
    if (
      !cell
      || cell.getWidth() !== 1
      || cell.getChars() !== INVOCATION_TOOL[i]
      || !!cell.isDim()
      || !!cell.isInverse()
      || !!cell.isInvisible()
    ) {
      return false;
    }
  }

  const brace = line.getCell(INVOCATION_OPEN_BRACE_COL, scratch);
  if (
    !brace
    || brace.getWidth() !== 1
    || brace.getChars() !== "{"
    || !brace.isDim()
    || !!brace.isInverse()
    || !!brace.isInvisible()
  ) {
    return false;
  }

  return true;
}

/**
 * Checks whether a non-wrapped row begins with Codex's 8-space continuation indent.
 */
function hasHardWrapIndent(line: IBufferLine, cols: number, scratch: IBufferCell): boolean {
  const maxCol = lineColLimit(line, cols);
  if (maxCol < HARD_WRAP_INDENT_COLS) return false;
  for (let col = 0; col < HARD_WRAP_INDENT_COLS; col += 1) {
    const cell = line.getCell(col, scratch);
    if (!cell || !isPlainSpaceCell(cell)) return false;
  }
  return true;
}

/**
 * Returns the exclusive right-hand column bound of meaningful content on a row
 * starting at `startCol`: trims trailing empty cells and non-dim right-margin
 * padding spaces, while preserving explicit dim spaces inside JSON strings.
 */
function findRowContentEnd(
  line: IBufferLine,
  startCol: number,
  maxCol: number,
  scratch: IBufferCell,
): number {
  for (let col = maxCol - 1; col >= startCol; col -= 1) {
    const cell = line.getCell(col, scratch);
    if (!cell) continue;
    const width = cell.getWidth();
    const chars = cell.getChars();
    if (width === 0) {
      if (chars !== "") return col + 1;
      continue;
    }
    if ((chars !== "" && chars !== " ") || (chars === " " && !!cell.isDim())) {
      return col + 1;
    }
  }
  return startCol;
}

function measureInvocationEndCol(line: IBufferLine, cols: number, scratch: IBufferCell): number {
  const maxCol = lineColLimit(line, cols);
  for (let col = maxCol - 1; col >= 0; col -= 1) {
    const cell = line.getCell(col, scratch);
    if (!cell) continue;
    const width = cell.getWidth();
    const chars = cell.getChars();
    if (width === 0) {
      if (chars !== "") return Math.min(cols, col + 1);
      continue;
    }
    if (chars !== "" && chars !== " ") {
      return Math.min(cols, col + Math.max(1, width));
    }
  }
  return 0;
}

function tryMatchCallFold(
  buffer: IBuffer,
  cols: number,
  headerRow: number,
  evictionOffset: number,
  expandedIds: ReadonlySet<number> | undefined,
  scratch: IBufferCell,
): CallFold | undefined {
  const invocationRow = headerRow + 1;
  if (invocationRow >= buffer.length) return undefined;

  const headerLine = buffer.getLine(headerRow);
  if (!headerLine || !matchesCalledHeader(headerLine, cols, scratch)) return undefined;

  const invLine = buffer.getLine(invocationRow);
  if (!invLine || !matchesInvocationPrefix(invLine, cols, scratch)) return undefined;

  const maxRow = Math.min(buffer.length - 1, headerRow + MAX_CALL_FOLD_ROWS - 1);
  const jsonParts: string[] = ["{"];
  let byteLen = 1;
  let depth = 1;
  let inString = false;
  let escaped = false;
  let awaitingCloseParen = false;
  let closingRow = -1;

  for (let r = invocationRow; r <= maxRow; r += 1) {
    const line = r === invocationRow ? invLine : buffer.getLine(r);
    if (!line) return undefined;

    let startCol: number;
    if (r === invocationRow) {
      startCol = MIN_INVOCATION_COLS;
    } else if (line.isWrapped) {
      startCol = 0;
    } else if (hasHardWrapIndent(line, cols, scratch)) {
      startCol = HARD_WRAP_INDENT_COLS;
    } else {
      return undefined;
    }

    const maxCol = lineColLimit(line, cols);
    const contentEnd = findRowContentEnd(line, startCol, maxCol, scratch);
    if (r > invocationRow && contentEnd <= startCol) {
      // Blank continuation row inside an unclosed call fails open.
      return undefined;
    }

    for (let col = startCol; col < contentEnd; col += 1) {
      const cell = line.getCell(col, scratch);
      if (!cell) return undefined;
      const width = cell.getWidth();
      const chars = cell.getChars();

      if (width === 0) {
        if (chars !== "") {
          if (awaitingCloseParen || !inString) return undefined;
          byteLen += utf8ByteLength(chars);
          if (byteLen > MAX_CALL_FOLD_BYTES) return undefined;
          jsonParts.push(chars);
        }
        continue;
      }

      if (cell.isInvisible() || cell.isInverse()) return undefined;
      const dim = !!cell.isDim();

      if (awaitingCloseParen) {
        if (dim || width !== 1 || chars !== ")") return undefined;
        // Require only trailing spaces after `)` on this row and any soft-wrapped tail.
        if (!hasOnlyTrailingSpaces(line, col + 1, maxCol, scratch)) return undefined;
        let tailRow = r + 1;
        while (tailRow < buffer.length) {
          const tailLine = buffer.getLine(tailRow);
          if (!tailLine || !tailLine.isWrapped) break;
          if (!hasOnlyTrailingSpaces(tailLine, 0, lineColLimit(tailLine, cols), scratch)) {
            return undefined;
          }
          tailRow += 1;
        }
        closingRow = r;
        break;
      }

      const ch = chars || " ";
      if (!dim && ch !== " ") {
        // Non-dim visible character before the JSON object closes fails open.
        return undefined;
      }

      byteLen += utf8ByteLength(ch);
      if (byteLen > MAX_CALL_FOLD_BYTES) return undefined;
      jsonParts.push(ch);

      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === "\"") {
          inString = false;
        }
      } else if (ch === "\"") {
        inString = true;
        escaped = false;
      } else if (ch === "{") {
        depth += 1;
      } else if (ch === "}") {
        depth -= 1;
        if (depth === 0) {
          awaitingCloseParen = true;
        }
      }
    }

    if (closingRow !== -1) break;
  }

  // Unclosed / streaming call or single-line call produces no fold.
  if (closingRow === -1 || closingRow <= invocationRow) return undefined;

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonParts.join(""));
  } catch {
    return undefined;
  }
  if (
    parsed === null
    || typeof parsed !== "object"
    || Array.isArray(parsed)
    || typeof (parsed as Record<string, unknown>).code !== "string"
  ) {
    return undefined;
  }

  const id = evictionOffset + headerRow;
  return Object.freeze({
    id,
    headerRow,
    invocationRow,
    closingRow,
    hiddenCount: closingRow - invocationRow,
    invocationEndCol: measureInvocationEndCol(invLine, cols, scratch),
    expanded: expandedIds?.has(id) === true,
  });
}

/**
 * Pure scanner for completed multi-line Codex `context-mode.ctx_execute({...})`
 * calls inside `buffer` over `[startRow, endRow)`. Strictly fails open on any
 * mismatch, unclosed call, malformed JSON, or safety bound overflow.
 */
export function scanCallFolds(
  buffer: IBuffer,
  cols: number,
  options?: ScanCallFoldsOptions,
): readonly CallFold[] {
  const total = buffer.length;
  if (total <= 0 || cols < MIN_INVOCATION_COLS) return Object.freeze([]);
  const startRow = Math.max(0, Math.min(total, options?.startRow ?? 0));
  const endRow = Math.max(startRow, Math.min(total, options?.endRow ?? total));
  const evictionOffset = options?.evictionOffset ?? 0;
  const expandedIds = options?.expandedIds;
  const scratch = buffer.getNullCell();
  const folds: CallFold[] = [];

  for (let row = startRow; row < endRow; row += 1) {
    const fold = tryMatchCallFold(buffer, cols, row, evictionOffset, expandedIds, scratch);
    if (fold) {
      folds.push(fold);
      row = fold.closingRow;
    }
  }
  return Object.freeze(folds);
}

/**
 * Builds an immutable O(log F) row-index projection over sorted non-overlapping
 * `folds` without allocating per-row tables.
 */
export function buildFoldProjection(
  sourceCount: number,
  folds: readonly CallFold[],
  revision: number,
): FoldProjection {
  const clampedSource = Math.max(0, sourceCount);
  const frozenFolds = Object.isFrozen(folds) ? folds : Object.freeze([...folds]);

  const collapsedVisInv: number[] = [];
  const collapsedHideStart: number[] = [];
  const collapsedHideEnd: number[] = [];
  const collapsedCumAfter: number[] = [];
  let totalHidden = 0;

  for (let i = 0; i < frozenFolds.length; i += 1) {
    const fold = frozenFolds[i]!;
    if (fold.expanded || fold.hiddenCount <= 0) continue;
    const hideStart = fold.invocationRow + 1;
    const hideEnd = fold.closingRow;
    if (hideStart >= clampedSource || hideEnd < hideStart) continue;
    const boundedEnd = Math.min(clampedSource - 1, hideEnd);
    const len = boundedEnd - hideStart + 1;
    collapsedVisInv.push(fold.invocationRow - totalHidden);
    collapsedHideStart.push(hideStart);
    collapsedHideEnd.push(boundedEnd);
    totalHidden += len;
    collapsedCumAfter.push(totalHidden);
  }

  const collapsedCount = collapsedVisInv.length;
  const visibleCount = Math.max(0, clampedSource - totalHidden);

  const sourceRow = (visibleRow: number): number => {
    if (collapsedCount === 0 || visibleRow <= 0) return visibleRow;
    let lo = 0;
    let hi = collapsedCount;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (collapsedVisInv[mid]! < visibleRow) lo = mid + 1;
      else hi = mid;
    }
    return lo > 0 ? visibleRow + collapsedCumAfter[lo - 1]! : visibleRow;
  };

  const visibleRow = (srcRow: number): number | undefined => {
    if (srcRow < 0 || srcRow >= clampedSource) return undefined;
    if (collapsedCount === 0) return srcRow;
    let lo = 0;
    let hi = collapsedCount;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (collapsedHideEnd[mid]! < srcRow) lo = mid + 1;
      else hi = mid;
    }
    if (lo < collapsedCount && srcRow >= collapsedHideStart[lo]!) {
      return undefined;
    }
    return lo > 0 ? srcRow - collapsedCumAfter[lo - 1]! : srcRow;
  };

  const nearestVisibleRow = (srcRow: number): number => {
    if (visibleCount <= 0) return 0;
    if (srcRow <= 0) return 0;
    if (srcRow >= clampedSource) return visibleCount - 1;
    if (collapsedCount === 0) return srcRow;
    let lo = 0;
    let hi = collapsedCount;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (collapsedHideEnd[mid]! < srcRow) lo = mid + 1;
      else hi = mid;
    }
    if (lo < collapsedCount && srcRow >= collapsedHideStart[lo]!) {
      return collapsedVisInv[lo]!;
    }
    const vis = lo > 0 ? srcRow - collapsedCumAfter[lo - 1]! : srcRow;
    return Math.max(0, Math.min(visibleCount - 1, vis));
  };

  const foldAt = (visRow: number): CallFold | undefined => {
    if (frozenFolds.length === 0 || visRow < 0 || visRow >= visibleCount) return undefined;
    const src = sourceRow(visRow);
    let lo = 0;
    let hi = frozenFolds.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const inv = frozenFolds[mid]!.invocationRow;
      if (inv === src) return frozenFolds[mid]!;
      if (inv < src) lo = mid + 1;
      else hi = mid - 1;
    }
    return undefined;
  };

  return Object.freeze({
    sourceCount: clampedSource,
    visibleCount,
    revision,
    folds: frozenFolds,
    sourceRow,
    visibleRow,
    nearestVisibleRow,
    foldAt,
  });
}

/**
 * Rebases an existing fold projection across `evictedDelta` evicted scrollback
 * rows (dropping folds whose header scrolled off the top or whose range falls
 * outside `[0, sourceCount)`) without scanning for new folds. Used to keep a
 * drag-frozen projection aligned with live buffer indices across ring eviction.
 */
export function rebaseFoldProjection(
  proj: FoldProjection,
  evictedDelta: number,
  sourceCount: number,
  revision: number,
): FoldProjection {
  const total = Math.max(0, sourceCount);
  const shifted: CallFold[] = [];
  for (let i = 0; i < proj.folds.length; i += 1) {
    const f = proj.folds[i]!;
    const headerRow = f.headerRow - evictedDelta;
    const invocationRow = f.invocationRow - evictedDelta;
    const closingRow = f.closingRow - evictedDelta;
    if (headerRow < 0 || invocationRow < 0 || closingRow >= total) continue;
    shifted.push(evictedDelta === 0
      ? f
      : Object.freeze({
          id: f.id,
          headerRow,
          invocationRow,
          closingRow,
          hiddenCount: f.hiddenCount,
          invocationEndCol: f.invocationEndCol,
          expanded: f.expanded,
        }));
  }
  return buildFoldProjection(total, shifted, revision);
}

function foldsEqual(a: readonly CallFold[], b: readonly CallFold[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i]!;
    const y = b[i]!;
    if (
      x.id !== y.id
      || x.headerRow !== y.headerRow
      || x.invocationRow !== y.invocationRow
      || x.closingRow !== y.closingRow
      || x.invocationEndCol !== y.invocationEndCol
      || x.expanded !== y.expanded
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Stateful incremental fold tracker owned by an active Compact Reader Split pane.
 * Scans history once, then rescans only the live tail (with a `MAX_CALL_FOLD_ROWS`-row
 * lookback across `mutableFrom` and any newly arrived burst lines), preserves per-call
 * expansion across scrollback eviction via `evictionOffset + headerRow`, and
 * discards stale expansion IDs on column reflow, reset, or eviction overflow.
 */
export class CallFoldTracker {
  private folds: readonly CallFold[] = Object.freeze([]);
  private readonly expandedIds = new Set<number>();
  private hasInitialScan = false;
  private lastCols = 0;
  private lastEvictionOffset = 0;
  private lastSourceCount = 0;
  private lastMutableFrom = -1;
  private lastContentVersion?: number;
  private scannedImmutableUntilAbs = 0;
  private revision = 0;
  private scanCount = 0;
  private cachedProjection?: FoldProjection;

  get projection(): FoldProjection | undefined {
    return this.cachedProjection;
  }

  get scans(): number {
    return this.scanCount;
  }

  isExpanded(foldId: number): boolean {
    return this.expandedIds.has(foldId);
  }

  setExpanded(foldId: number, expanded: boolean): FoldProjection | undefined {
    const had = this.expandedIds.has(foldId);
    if (had === expanded) return this.cachedProjection;
    if (expanded) this.expandedIds.add(foldId);
    else this.expandedIds.delete(foldId);

    let changed = false;
    const next = this.folds.map((fold) => {
      if (fold.id !== foldId || fold.expanded === expanded) return fold;
      changed = true;
      return Object.freeze({ ...fold, expanded });
    });
    if (changed) {
      this.folds = Object.freeze(next);
      this.revision += 1;
      this.cachedProjection = buildFoldProjection(this.lastSourceCount, this.folds, this.revision);
    }
    return this.cachedProjection;
  }

  toggleExpanded(foldId: number): boolean {
    const next = !this.expandedIds.has(foldId);
    this.setExpanded(foldId, next);
    return next;
  }

  reset(): void {
    this.folds = Object.freeze([]);
    this.expandedIds.clear();
    this.hasInitialScan = false;
    this.lastCols = 0;
    this.lastEvictionOffset = 0;
    this.lastSourceCount = 0;
    this.lastMutableFrom = -1;
    this.lastContentVersion = undefined;
    this.scannedImmutableUntilAbs = 0;
    this.revision += 1;
    this.cachedProjection = undefined;
  }

  handleEvictionOverflow(): void {
    this.reset();
  }

  rebaseFrozen(proj: FoldProjection, evictedDelta: number, sourceCount: number): FoldProjection {
    this.revision += 1;
    return rebaseFoldProjection(proj, evictedDelta, sourceCount, this.revision);
  }

  sync(
    buffer: IBuffer,
    cols: number,
    evictionOffset: number,
    mutableFrom: number,
    contentVersion?: number,
  ): FoldProjection {
    const total = Math.max(0, buffer.length);
    const clampedMutable = Math.max(0, Math.min(total, mutableFrom));

    if (
      contentVersion !== undefined
      && this.hasInitialScan
      && this.cachedProjection !== undefined
      && contentVersion === this.lastContentVersion
      && cols === this.lastCols
      && evictionOffset === this.lastEvictionOffset
      && total === this.lastSourceCount
      && clampedMutable === this.lastMutableFrom
    ) {
      return this.cachedProjection;
    }

    if (total === 0 || cols <= 0) {
      const changed = this.lastSourceCount !== 0
        || this.folds.length !== 0
        || evictionOffset !== this.lastEvictionOffset
        || !this.cachedProjection;
      this.folds = Object.freeze([]);
      this.lastCols = cols;
      this.lastEvictionOffset = evictionOffset;
      this.lastSourceCount = 0;
      this.lastMutableFrom = 0;
      this.lastContentVersion = contentVersion;
      this.scannedImmutableUntilAbs = evictionOffset;
      this.hasInitialScan = true;
      if (changed) {
        this.revision += 1;
        this.cachedProjection = buildFoldProjection(0, this.folds, this.revision);
      }
      return this.cachedProjection!;
    }

    const colsChanged = this.hasInitialScan && cols !== this.lastCols;
    if (colsChanged) {
      this.expandedIds.clear();
    }

    const needsFullScan = !this.hasInitialScan
      || colsChanged
      || evictionOffset < this.lastEvictionOffset
      || total < this.lastSourceCount;

    let nextFolds: readonly CallFold[];
    if (needsFullScan) {
      if (evictionOffset < this.lastEvictionOffset || total < this.lastSourceCount) {
        this.expandedIds.clear();
      }
      this.pruneEvictedExpansions(evictionOffset);
      this.scanCount += 1;
      nextFolds = scanCallFolds(buffer, cols, {
        evictionOffset,
        startRow: 0,
        endRow: total,
        expandedIds: this.expandedIds,
      });
    } else {
      const evictedDelta = evictionOffset - this.lastEvictionOffset;
      this.pruneEvictedExpansions(evictionOffset);

      // Shift cached folds across ring eviction and drop any whose header evicted.
      const shifted: CallFold[] = [];
      for (let i = 0; i < this.folds.length; i += 1) {
        const f = this.folds[i]!;
        const headerRow = f.headerRow - evictedDelta;
        if (headerRow < 0) continue;
        const invocationRow = f.invocationRow - evictedDelta;
        const closingRow = f.closingRow - evictedDelta;
        if (closingRow >= total) continue;
        const expanded = this.expandedIds.has(f.id);
        if (evictedDelta === 0 && expanded === f.expanded) {
          shifted.push(f);
        } else {
          shifted.push(Object.freeze({
            id: f.id,
            headerRow,
            invocationRow,
            closingRow,
            hiddenCount: f.hiddenCount,
            invocationEndCol: f.invocationEndCol,
            expanded,
          }));
        }
      }

      const prevImmutableEnd = Math.max(0, this.scannedImmutableUntilAbs - evictionOffset);
      let rescanFrom = Math.max(0, Math.min(clampedMutable, prevImmutableEnd) - MAX_CALL_FOLD_ROWS);

      const keptPrefix: CallFold[] = [];
      for (let i = 0; i < shifted.length; i += 1) {
        const f = shifted[i]!;
        if (f.closingRow < rescanFrom) {
          keptPrefix.push(f);
        } else {
          // If a previously detected fold straddles `rescanFrom`, widen the
          // rescan window back to its header so we never split or duplicate it.
          if (f.headerRow < rescanFrom) {
            rescanFrom = f.headerRow;
            while (keptPrefix.length > 0 && keptPrefix[keptPrefix.length - 1]!.closingRow >= rescanFrom) {
              keptPrefix.pop();
            }
          }
          break;
        }
      }

      this.scanCount += 1;
      const tailFolds = scanCallFolds(buffer, cols, {
        evictionOffset,
        startRow: rescanFrom,
        endRow: total,
        expandedIds: this.expandedIds,
      });
      nextFolds = keptPrefix.length === 0
        ? tailFolds
        : tailFolds.length === 0
          ? Object.freeze(keptPrefix)
          : Object.freeze([...keptPrefix, ...tailFolds]);
    }

    const changed = !this.cachedProjection
      || total !== this.lastSourceCount
      || evictionOffset !== this.lastEvictionOffset
      || !foldsEqual(this.folds, nextFolds);

    this.folds = nextFolds;
    this.hasInitialScan = true;
    this.lastCols = cols;
    this.lastEvictionOffset = evictionOffset;
    this.lastSourceCount = total;
    this.lastMutableFrom = clampedMutable;
    this.lastContentVersion = contentVersion;
    this.scannedImmutableUntilAbs = evictionOffset + clampedMutable;

    if (changed) {
      this.revision += 1;
      this.cachedProjection = buildFoldProjection(total, this.folds, this.revision);
    }
    return this.cachedProjection!;
  }

  private pruneEvictedExpansions(evictionOffset: number): void {
    if (this.expandedIds.size === 0) return;
    for (const id of this.expandedIds) {
      if (id < evictionOffset) this.expandedIds.delete(id);
    }
  }
}
