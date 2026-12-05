// Pure, zero-dependency terminal buffer search engine.
// Scans xterm's authoritative buffer (scrollback + live screen, normal or
// alternate) across soft-wrapped logical lines and wide/combining Unicode cells,
// producing row/column highlight segments without mutating terminal selection.

export type SearchBufferCell = Readonly<{
  getChars(): string;
  getWidth(): number;
}>;

export type SearchBufferLine = Readonly<{
  isWrapped: boolean;
  length: number;
  translateToString(trimRight?: boolean, startColumn?: number, endColumn?: number): string;
  getCell(x: number): SearchBufferCell | undefined;
}>;

export type SearchBuffer = Readonly<{
  length: number;
  getLine(y: number): SearchBufferLine | undefined;
}>;

export type TerminalSearchOptions = Readonly<{
  caseSensitive: boolean;
  regex: boolean;
}>;

export type SearchHighlightSegment = Readonly<{
  row: number;
  startCol: number;
  endCol: number;
  active: boolean;
}>;

export type TerminalSearchMatch = Readonly<{
  index: number;
  firstRow: number;
  lastRow: number;
  segments: readonly Readonly<{ row: number; startCol: number; endCol: number }>[];
}>;

export type TerminalSearchResult = Readonly<{
  matches: readonly TerminalSearchMatch[];
  truncated: boolean;
  invalidRegex?: string;
}>;

export const MAX_SEARCH_MATCHES = 5_000;
export const MAX_SEARCH_QUERY_CHARS = 512;

// eslint-disable-next-line no-control-regex
const NON_ASCII_RE = /[^\x00-\x7f]/;

type RowSlice = Readonly<{
  row: number;
  startOffset: number;
  endOffset: number;
  colStarts?: readonly number[];
  colEnds?: readonly number[];
}>;

function extractCellMappedRow(line: SearchBufferLine, trimRight: boolean): { text: string; colStarts: number[]; colEnds: number[] } {
  const cols = line.length;
  const chars: string[] = [];
  const colStarts: number[] = [];
  const colEnds: number[] = [];
  let lastLeadStart = 0;
  let lastLeadEnd = 1;

  for (let col = 0; col < cols; col += 1) {
    const cell = line.getCell(col);
    if (!cell) {
      chars.push(" ");
      colStarts.push(col);
      colEnds.push(col + 1);
      lastLeadStart = col;
      lastLeadEnd = col + 1;
      continue;
    }
    const width = cell.getWidth();
    if (width === 0) {
      // Wide-character continuation spacer or combining mark.
      const extra = cell.getChars();
      if (extra) {
        for (let i = 0; i < extra.length; i += 1) {
          chars.push(extra[i]!);
          colStarts.push(lastLeadStart);
          colEnds.push(lastLeadEnd);
        }
      }
      continue;
    }
    const raw = cell.getChars() || " ";
    const endCol = Math.min(cols, col + width);
    lastLeadStart = col;
    lastLeadEnd = endCol;
    for (let i = 0; i < raw.length; i += 1) {
      chars.push(raw[i]!);
      colStarts.push(col);
      colEnds.push(endCol);
    }
  }

  let end = chars.length;
  if (trimRight) {
    while (end > 0 && chars[end - 1] === " ") end -= 1;
  }
  return {
    text: chars.slice(0, end).join(""),
    colStarts: colStarts.slice(0, end),
    colEnds: colEnds.slice(0, end),
  };
}

function buildSegmentsForSpan(
  slices: readonly RowSlice[],
  matchStart: number,
  matchEnd: number,
): readonly Readonly<{ row: number; startCol: number; endCol: number }>[] {
  const segments: Array<Readonly<{ row: number; startCol: number; endCol: number }>> = [];
  for (let i = 0; i < slices.length; i += 1) {
    const slice = slices[i]!;
    if (slice.endOffset <= matchStart) continue;
    if (slice.startOffset >= matchEnd) break;
    const localStart = Math.max(0, matchStart - slice.startOffset);
    const localEnd = Math.min(slice.endOffset - slice.startOffset, matchEnd - slice.startOffset);
    if (localEnd <= localStart) continue;
    let startCol: number;
    let endCol: number;
    if (slice.colStarts && slice.colEnds) {
      startCol = slice.colStarts[localStart] ?? localStart;
      endCol = slice.colEnds[localEnd - 1] ?? localEnd;
      if (endCol <= startCol) endCol = startCol + 1;
    } else {
      startCol = localStart;
      endCol = localEnd;
    }
    segments.push(Object.freeze({ row: slice.row, startCol, endCol }));
  }
  return Object.freeze(segments);
}

function collectLineMatchRanges(
  text: string,
  query: string,
  options: TerminalSearchOptions,
  compiledRegex: RegExp | undefined,
  maxRemaining: number,
): { ranges: Array<Readonly<{ start: number; end: number }>>; hitCap: boolean } {
  const ranges: Array<Readonly<{ start: number; end: number }>> = [];
  if (maxRemaining <= 0 || text.length === 0) return { ranges, hitCap: false };

  if (compiledRegex) {
    compiledRegex.lastIndex = 0;
    let execResult: RegExpExecArray | null;
    while ((execResult = compiledRegex.exec(text)) !== null) {
      const matched = execResult[0];
      if (matched.length === 0) {
        // Prevent infinite loop on zero-width regexes (e.g. ^, $, a*).
        if (compiledRegex.lastIndex >= text.length) break;
        compiledRegex.lastIndex += 1;
        continue;
      }
      if (ranges.length >= maxRemaining) return { ranges, hitCap: true };
      ranges.push(Object.freeze({ start: execResult.index, end: execResult.index + matched.length }));
    }
    return { ranges, hitCap: false };
  }

  const haystack = options.caseSensitive ? text : text.toLowerCase();
  const needle = options.caseSensitive ? query : query.toLowerCase();
  if (needle.length === 0) return { ranges, hitCap: false };
  let offset = 0;
  while (offset <= haystack.length - needle.length) {
    const found = haystack.indexOf(needle, offset);
    if (found < 0) break;
    if (ranges.length >= maxRemaining) return { ranges, hitCap: true };
    ranges.push(Object.freeze({ start: found, end: found + needle.length }));
    offset = found + needle.length;
  }
  return { ranges, hitCap: false };
}

/**
 * Searches `buffer` across all logical lines (joining soft-wrapped rows).
 */
export function searchTerminalBuffer(
  buffer: SearchBuffer,
  rawQuery: string,
  options: TerminalSearchOptions,
  maxMatches = MAX_SEARCH_MATCHES,
): TerminalSearchResult {
  const query = rawQuery.length > MAX_SEARCH_QUERY_CHARS ? rawQuery.slice(0, MAX_SEARCH_QUERY_CHARS) : rawQuery;
  if (!query || buffer.length <= 0) {
    return Object.freeze({ matches: Object.freeze([]), truncated: false });
  }

  let compiledRegex: RegExp | undefined;
  if (options.regex) {
    try {
      compiledRegex = new RegExp(query, options.caseSensitive ? "g" : "gi");
    } catch {
      return Object.freeze({ matches: Object.freeze([]), truncated: false, invalidRegex: "Invalid regex" });
    }
  }

  const needleLower = !options.regex && !options.caseSensitive ? query.toLowerCase() : "";
  const matches: TerminalSearchMatch[] = [];
  let truncated = false;
  const totalRows = buffer.length;

  let row = 0;
  while (row < totalRows) {
    let endRow = row;
    while (endRow + 1 < totalRows) {
      const nextLine = buffer.getLine(endRow + 1);
      if (!nextLine || !nextLine.isWrapped) break;
      endRow += 1;
    }

    // Fast path: extract trimmed/wrapped text via native translateToString first
    // and skip non-matching logical lines without per-cell inspection.
    const fastParts: string[] = [];
    for (let r = row; r <= endRow; r += 1) {
      const line = buffer.getLine(r);
      fastParts.push(line ? line.translateToString(r === endRow) : "");
    }
    const fastText = fastParts.length === 1 ? fastParts[0]! : fastParts.join("");

    let mightMatch = false;
    if (fastText.length > 0) {
      if (compiledRegex) {
        compiledRegex.lastIndex = 0;
        mightMatch = compiledRegex.test(fastText);
      } else if (options.caseSensitive) {
        mightMatch = fastText.includes(query);
      } else {
        mightMatch = fastText.toLowerCase().includes(needleLower);
      }
    }

    if (mightMatch) {
      const hasNonAscii = NON_ASCII_RE.test(fastText);
      let logicalText: string;
      const slices: RowSlice[] = [];

      if (!hasNonAscii) {
        logicalText = fastText;
        let offset = 0;
        for (let r = row; r <= endRow; r += 1) {
          const part = fastParts[r - row]!;
          slices.push({ row: r, startOffset: offset, endOffset: offset + part.length });
          offset += part.length;
        }
      } else {
        const mappedParts: string[] = [];
        let offset = 0;
        for (let r = row; r <= endRow; r += 1) {
          const line = buffer.getLine(r);
          if (!line) {
            slices.push({ row: r, startOffset: offset, endOffset: offset });
            continue;
          }
          const mapped = extractCellMappedRow(line, r === endRow);
          mappedParts.push(mapped.text);
          slices.push({
            row: r,
            startOffset: offset,
            endOffset: offset + mapped.text.length,
            colStarts: mapped.colStarts,
            colEnds: mapped.colEnds,
          });
          offset += mapped.text.length;
        }
        logicalText = mappedParts.length === 1 ? (mappedParts[0] ?? "") : mappedParts.join("");
      }

      const remaining = maxMatches - matches.length;
      const { ranges, hitCap } = collectLineMatchRanges(logicalText, query, options, compiledRegex, remaining);
      for (const range of ranges) {
        const segments = buildSegmentsForSpan(slices, range.start, range.end);
        if (segments.length === 0) continue;
        matches.push(Object.freeze({
          index: matches.length,
          firstRow: segments[0]!.row,
          lastRow: segments[segments.length - 1]!.row,
          segments,
        }));
      }
      if (hitCap) {
        truncated = true;
        break;
      }
    }

    row = endRow + 1;
  }

  return Object.freeze({ matches: Object.freeze(matches), truncated });
}

/**
 * Picks the most useful initial match for a terminal operator: prefers the
 * latest match currently visible in `[visibleTopRow, visibleBottomRow]`, then
 * the nearest match just above the viewport in scrollback, then the first
 * match below the viewport.
 */
export function pickInitialMatchIndex(
  matches: readonly TerminalSearchMatch[],
  visibleTopRow: number,
  visibleBottomRow: number,
): number {
  if (matches.length === 0) return -1;
  let lastVisible = -1;
  let lastAbove = -1;
  let firstBelow = -1;
  for (let i = 0; i < matches.length; i += 1) {
    const match = matches[i]!;
    if (match.lastRow >= visibleTopRow && match.firstRow <= visibleBottomRow) {
      lastVisible = i;
    } else if (match.lastRow < visibleTopRow) {
      lastAbove = i;
    } else if (firstBelow === -1) {
      firstBelow = i;
    }
  }
  if (lastVisible >= 0) return lastVisible;
  if (lastAbove >= 0) return lastAbove;
  return firstBelow >= 0 ? firstBelow : matches.length - 1;
}

export function stepSearchMatchIndex(current: number, total: number, delta: 1 | -1): number {
  if (total <= 0) return -1;
  if (current < 0 || current >= total) return delta > 0 ? 0 : total - 1;
  return (current + delta + total) % total;
}

export function flattenSearchSegments(
  matches: readonly TerminalSearchMatch[],
  activeIndex: number,
): readonly SearchHighlightSegment[] {
  if (matches.length === 0) return Object.freeze([]);
  const out: SearchHighlightSegment[] = [];
  for (let i = 0; i < matches.length; i += 1) {
    const match = matches[i]!;
    const active = i === activeIndex;
    for (const seg of match.segments) {
      out.push(Object.freeze({
        row: seg.row,
        startCol: seg.startCol,
        endCol: seg.endCol,
        active,
      }));
    }
  }
  return Object.freeze(out);
}

export function formatSearchCountLabel(
  activeIndex: number,
  total: number,
  truncated: boolean,
  hasQuery: boolean,
  invalidRegex?: string,
): string {
  if (invalidRegex) return invalidRegex;
  if (!hasQuery) return "";
  if (total <= 0) return "0 / 0";
  const current = activeIndex >= 0 && activeIndex < total ? activeIndex + 1 : 0;
  return `${current} / ${total}${truncated ? "+" : ""}`;
}
