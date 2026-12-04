import type { IBuffer, IBufferLine } from "@xterm/xterm";
import type { FrozenTerminalSnapshot } from "./frozen_terminal_snapshot";

/** Maximum physical rows walked in either direction when joining soft wraps. */
export const MAX_LINK_WRAP_ROWS = 16;
/** Maximum allowed URL length in UTF-16 code units. */
export const MAX_LINK_CHARS = 2048;

export type LinkSegment = Readonly<{
  row: number;
  /** Inclusive 0-based terminal column. */
  startCol: number;
  /** Exclusive 0-based terminal column (`startCol < endCol`). */
  endCol: number;
}>;

export type ResolvedTerminalLink = Readonly<{
  /** Canonical normalized HTTP(S) URL validated with `new URL()`. */
  url: string;
  /** Matched visible text (literal) or raw destination URI (OSC 8). */
  raw: string;
  source: "literal" | "osc8";
  segments: readonly LinkSegment[];
}>;

export type ExtractedLinkRow = Readonly<{
  text: string;
  charStartCol: readonly number[];
  charEndCol: readonly number[];
}>;

export type LinkLineSource = Readonly<{
  rowCount: number;
  cols: number;
  isWrapped(row: number): boolean;
  extractRow(row: number): ExtractedLinkRow | undefined;
}>;

const CONTROL_OR_SPACE_RE = /[\u0000-\u0020\u007f]/u;
const HTTP_SCHEME_PREFIX_RE = /^https?:\/\//i;
const LITERAL_URL_RE = /https?:\/\/[^\s<>"'`]+/giu;
const SIMPLE_TRAILING_PUNCT = new Set([".", ",", ";", ":", "!", "?", "'", "\"", "\u2026", "\u00b7", "\u2022", "\u00bb", "\u201d", "\u2019", "\u200b"]);
const CLOSING_BRACKETS: Readonly<Record<string, string>> = Object.freeze({
  ")": "(",
  "]": "[",
  "}": "{",
});

/**
 * Validates and normalizes an explicit absolute HTTP(S) URL.
 * Rejects control chars, whitespace, backslashes (which WHATWG URL rewrites
 * into `/` and can spoof authorities), non-HTTP(S) schemes, and empty/dot-only hosts.
 */
export function parseSafeHttpUrl(raw: string): string | undefined {
  if (raw.length === 0 || raw.length > MAX_LINK_CHARS) return undefined;
  if (CONTROL_OR_SPACE_RE.test(raw) || raw.includes("\\")) return undefined;
  if (!HTTP_SCHEME_PREFIX_RE.test(raw)) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
  if (parsed.hostname.length === 0 || parsed.hostname.replace(/\./g, "").length === 0) return undefined;
  return parsed.href;
}

function countChar(text: string, target: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === target) count += 1;
  }
  return count;
}

/**
 * Trims trailing prose punctuation from a literal URL match while preserving
 * balanced parentheses/brackets (e.g. Wikipedia URLs and IPv6 literals).
 */
export function trimLiteralUrlCandidate(candidate: string): string {
  let value = candidate;
  while (value.length > 0) {
    const last = value[value.length - 1]!;
    if (SIMPLE_TRAILING_PUNCT.has(last)) {
      value = value.slice(0, -1);
      continue;
    }
    const opener = CLOSING_BRACKETS[last];
    if (opener !== undefined && countChar(value, last) > countChar(value, opener)) {
      value = value.slice(0, -1);
      continue;
    }
    break;
  }
  return value;
}

/**
 * Extracts one physical xterm buffer row into visible text plus per-UTF-16-offset
 * terminal column bounds.
 *
 * - Concealed cells (`isInvisible()`) emit a space boundary so hidden text never
 *   leaks into URLs.
 * - Combining characters (`width === 0` with chars) attach to their lead cell's
 *   column span.
 * - Trailing unwritten empty cells at the right margin when `nextLineWrapped` is
 *   true (e.g. the empty margin cell xterm leaves before a wide glyph wraps) are
 *   omitted so wrapped URLs join seamlessly; literal spaces remain boundaries.
 */
export function extractBufferLineForLinks(
  line: IBufferLine | undefined,
  cols: number,
  nextLineWrapped: boolean,
): ExtractedLinkRow {
  if (!line || cols <= 0) return Object.freeze({ text: "", charStartCol: [], charEndCol: [] });

  let effectiveCols = cols;
  if (nextLineWrapped) {
    while (effectiveCols > 0) {
      const tail = line.getCell(effectiveCols - 1);
      if (tail && tail.getWidth() === 1 && tail.getChars() === "" && tail.isInvisible() === 0) {
        effectiveCols -= 1;
        continue;
      }
      break;
    }
  }

  let text = "";
  const charStartCol: number[] = [];
  const charEndCol: number[] = [];
  let lastStartCol = 0;
  let lastEndCol = 0;
  let hasLead = false;

  for (let col = 0; col < effectiveCols; col += 1) {
    const cell = line.getCell(col);
    if (!cell) {
      text += " ";
      charStartCol.push(col);
      charEndCol.push(col + 1);
      lastStartCol = col;
      lastEndCol = col + 1;
      hasLead = true;
      continue;
    }
    const width = cell.getWidth();
    if (width === 0) {
      const combining = cell.getChars();
      if (combining && hasLead) {
        const piece = cell.isInvisible() !== 0 ? " ".repeat(combining.length) : combining;
        text += piece;
        for (let i = 0; i < piece.length; i += 1) {
          charStartCol.push(lastStartCol);
          charEndCol.push(lastEndCol);
        }
      }
      continue;
    }
    const endCol = Math.min(cols, col + Math.max(1, width));
    const rawChars = cell.getChars();
    const invisible = cell.isInvisible() !== 0;
    const isWhitespaceBoundary = invisible || rawChars === "" || rawChars === " " || rawChars === "\u00a0" || rawChars === "\t";
    const piece = isWhitespaceBoundary ? " " : rawChars;
    text += piece;
    for (let i = 0; i < piece.length; i += 1) {
      charStartCol.push(col);
      charEndCol.push(endCol);
    }
    lastStartCol = col;
    lastEndCol = endCol;
    hasLead = true;
  }

  return Object.freeze({ text, charStartCol, charEndCol });
}

/** Creates a `LinkLineSource` backed directly by an xterm `IBuffer`. */
export function bufferLineSource(buffer: IBuffer, cols: number): LinkLineSource {
  const rowCount = buffer.length;
  return Object.freeze({
    rowCount,
    cols,
    isWrapped(row: number): boolean {
      if (row <= 0 || row >= rowCount) return false;
      return buffer.getLine(row)?.isWrapped === true;
    },
    extractRow(row: number): ExtractedLinkRow | undefined {
      if (row < 0 || row >= rowCount) return undefined;
      const nextWrapped = row + 1 < rowCount && buffer.getLine(row + 1)?.isWrapped === true;
      return extractBufferLineForLinks(buffer.getLine(row), cols, nextWrapped);
    },
  });
}

/** Creates a `LinkLineSource` backed by a `FrozenTerminalSnapshot`. */
export function frozenLineSource(snapshot: FrozenTerminalSnapshot): LinkLineSource {
  const rowCount = snapshot.lines.length;
  const cols = snapshot.columns;
  return Object.freeze({
    rowCount,
    cols,
    isWrapped(row: number): boolean {
      if (row <= 0 || row >= rowCount) return false;
      return snapshot.lines[row]?.isWrapped === true;
    },
    extractRow(row: number): ExtractedLinkRow | undefined {
      const line = snapshot.lines[row];
      if (!line) return undefined;
      const sourceText = line.copyText ?? line.text;
      const nextWrapped = row + 1 < rowCount && snapshot.lines[row + 1]?.isWrapped === true;
      const marginTrim = nextWrapped ? Math.max(0, Math.min(cols, line.wrappedMarginCols ?? 0)) : 0;
      const effectiveCols = cols - marginTrim;

      const charStartCol = new Array<number>(sourceText.length).fill(0);
      const charEndCol = new Array<number>(sourceText.length).fill(1);
      let effectiveLen = sourceText.length;

      if (line.columnRanges && line.columnRanges.length > 0) {
        const covered = new Uint8Array(sourceText.length);
        for (let col = 0; col < Math.min(effectiveCols, line.columnRanges.length); col += 1) {
          const range = line.columnRanges[col];
          if (!range || range.end <= range.start) continue;
          const start = Math.max(0, Math.min(sourceText.length, range.start));
          const end = Math.max(start, Math.min(sourceText.length, range.end));
          for (let offset = start; offset < end; offset += 1) {
            if (covered[offset] === 0) {
              charStartCol[offset] = col;
              charEndCol[offset] = col + 1;
              covered[offset] = 1;
            } else {
              charEndCol[offset] = Math.max(charEndCol[offset]!, col + 1);
            }
          }
        }
        if (marginTrim > 0 && effectiveCols < line.columnRanges.length) {
          const trimStart = line.columnRanges[effectiveCols]?.start;
          if (trimStart !== undefined && trimStart >= 0 && trimStart <= sourceText.length) {
            effectiveLen = trimStart;
          }
        }
      } else {
        effectiveLen = Math.max(0, sourceText.length - marginTrim);
        for (let offset = 0; offset < effectiveLen; offset += 1) {
          const col = Math.min(Math.max(0, cols - 1), offset);
          charStartCol[offset] = col;
          charEndCol[offset] = Math.min(cols, col + 1);
        }
      }

      const text = sourceText.slice(0, effectiveLen).replace(/\u00a0/g, " ");
      return Object.freeze({
        text,
        charStartCol: charStartCol.slice(0, effectiveLen),
        charEndCol: charEndCol.slice(0, effectiveLen),
      });
    },
  });
}

function buildSegments(
  startOffset: number,
  endOffset: number,
  charRow: readonly number[],
  charStartCol: readonly number[],
  charEndCol: readonly number[],
): readonly LinkSegment[] {
  const segments: LinkSegment[] = [];
  for (let i = startOffset; i < endOffset; i += 1) {
    const row = charRow[i]!;
    const startCol = charStartCol[i]!;
    const endCol = charEndCol[i]!;
    if (endCol <= startCol) continue;
    const prev = segments.at(-1);
    if (prev && prev.row === row && startCol <= prev.endCol) {
      segments[segments.length - 1] = Object.freeze({
        row,
        startCol: Math.min(prev.startCol, startCol),
        endCol: Math.max(prev.endCol, endCol),
      });
    } else {
      segments.push(Object.freeze({ row, startCol, endCol }));
    }
  }
  return Object.freeze(segments);
}

/**
 * Resolves a literal HTTP(S) URL at exact 0-based `(row, col)` within `source`,
 * joining soft-wrapped rows (`isWrapped === true`) up to `MAX_LINK_WRAP_ROWS`
 * in each direction while treating hard newlines as strict boundaries.
 */
export function resolveLinkAt(
  source: LinkLineSource,
  row: number,
  col: number,
): ResolvedTerminalLink | undefined {
  if (!Number.isSafeInteger(row) || !Number.isSafeInteger(col)) return undefined;
  if (row < 0 || row >= source.rowCount || col < 0 || col >= source.cols) return undefined;

  let firstRow = row;
  let stepsBack = 0;
  while (firstRow > 0 && source.isWrapped(firstRow) && stepsBack < MAX_LINK_WRAP_ROWS) {
    firstRow -= 1;
    stepsBack += 1;
  }
  let lastRow = row;
  let stepsForward = 0;
  while (lastRow + 1 < source.rowCount && source.isWrapped(lastRow + 1) && stepsForward < MAX_LINK_WRAP_ROWS) {
    lastRow += 1;
    stepsForward += 1;
  }

  const truncatedBefore = firstRow > 0 && source.isWrapped(firstRow);
  const truncatedAfter = lastRow + 1 < source.rowCount && source.isWrapped(lastRow + 1);

  let logicalText = "";
  const charRow: number[] = [];
  const charStartCol: number[] = [];
  const charEndCol: number[] = [];

  for (let r = firstRow; r <= lastRow; r += 1) {
    const extracted = source.extractRow(r);
    if (!extracted) continue;
    logicalText += extracted.text;
    for (let i = 0; i < extracted.text.length; i += 1) {
      charRow.push(r);
      charStartCol.push(extracted.charStartCol[i]!);
      charEndCol.push(extracted.charEndCol[i]!);
    }
  }

  if (logicalText.length === 0) return undefined;

  LITERAL_URL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = LITERAL_URL_RE.exec(logicalText)) !== null) {
    const rawStart = match.index;
    const rawMatch = match[0];
    const rawEnd = rawStart + rawMatch.length;

    // Discard any candidate that touches a row-walk truncation boundary so an
    // over-budget soft-wrapped URL never silently opens a truncated target.
    if ((truncatedBefore && rawStart === 0) || (truncatedAfter && rawEnd === logicalText.length)) {
      continue;
    }

    const trimmed = trimLiteralUrlCandidate(rawMatch);
    if (trimmed.length === 0) continue;
    const matchEnd = rawStart + trimmed.length;
    const url = parseSafeHttpUrl(trimmed);
    if (!url) continue;

    const segments = buildSegments(rawStart, matchEnd, charRow, charStartCol, charEndCol);
    if (segments.some((seg) => seg.row === row && col >= seg.startCol && col < seg.endCol)) {
      return Object.freeze({
        url,
        raw: trimmed,
        source: "literal" as const,
        segments,
      });
    }
  }

  return undefined;
}

/**
 * Resolves a terminal selection into a single safe HTTP(S) URL when the
 * selection contains one standalone URL (with optional surrounding whitespace,
 * brackets, quotes, or trailing sentence punctuation).
 */
export function resolveSingleSelectedUrl(selectedText: string): string | undefined {
  let candidate = selectedText.trim();
  if (candidate.length === 0 || candidate.length > MAX_LINK_CHARS + 16) return undefined;

  // Strip balanced enclosing wrappers such as <url>, (url), [url], "url", 'url'.
  const wrappers: ReadonlyArray<readonly [string, string]> = [
    ["<", ">"],
    ["(", ")"],
    ["[", "]"],
    ["{", "}"],
    ["\"", "\""],
    ["'", "'"],
    ["`", "`"],
  ];
  let unwrapped = true;
  while (unwrapped && candidate.length >= 2) {
    unwrapped = false;
    const trimmed = trimLiteralUrlCandidate(candidate);
    if (trimmed !== candidate) {
      candidate = trimmed;
      unwrapped = true;
    }
    for (const [open, close] of wrappers) {
      if (candidate.startsWith(open) && candidate.endsWith(close)) {
        candidate = candidate.slice(1, -1).trim();
        unwrapped = true;
        break;
      }
    }
  }

  candidate = trimLiteralUrlCandidate(candidate);
  return parseSafeHttpUrl(candidate);
}
