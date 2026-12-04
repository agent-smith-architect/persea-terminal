import type { IBuffer, IBufferLine } from "@xterm/xterm";
import type { FrozenTerminalSnapshot } from "./frozen_terminal_snapshot";

/** Maximum physical rows walked in either direction when joining soft wraps. */
export const MAX_LINK_WRAP_ROWS = 16;
/** Maximum allowed URL or path length in UTF-16 code units. */
export const MAX_LINK_CHARS = 2048;

export type LinkSegment = Readonly<{
  row: number;
  /** Inclusive 0-based terminal column. */
  startCol: number;
  /** Exclusive 0-based terminal column (`startCol < endCol`). */
  endCol: number;
}>;

export type FileLinkTarget = Readonly<{
  realm?: string;
  path: string;
  line?: number;
  endLine?: number;
  col?: number;
}>;

export type ResolvedTerminalLink = Readonly<{
  /** Canonical normalized HTTP(S) URL or same-origin `/file` route to open. */
  url: string;
  /** Matched visible text (e.g. URL or Unix path with line anchor) or OSC 8 display label. */
  raw: string;
  /** Text copied to the device-local clipboard (canonical URL or raw Unix path). */
  copyText: string;
  kind: "url" | "file";
  source: "literal" | "osc8";
  segments: readonly LinkSegment[];
  file?: FileLinkTarget;
}>;

export type LinkResolveOptions = Readonly<{
  /** Active pane realm, used to route built-in file links when enabled. */
  realm?: string;
  /** Realms advertising built-in `/api/files/*` file-browser support. */
  fileBrowserRealms?: readonly string[];
  /** Optional deprecated HTTP(S) base URL of an external file previewer. */
  filePreviewUrl?: string;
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

const CONTROL_ONLY_RE = /[\u0000-\u001f\u007f]/u;
const CONTROL_OR_SPACE_RE = /[\u0000-\u0020\u007f]/u;
const REALM_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const SAME_ORIGIN_FILE_ROUTE_RE = /^\/file(?:[?#][^\s\\]*)?$/;
const HTTP_SCHEME_PREFIX_RE = /^https?:\/\//i;
const FILE_SCHEME_PREFIX_RE = /^file:\/\//i;
// Exclude whitespace, common prose/HTML wrappers, and Unicode box-drawing chars
// (U+2500..U+257F) so URLs adjacent to TUI borders never swallow border glyphs.
const LITERAL_URL_RE = /https?:\/\/[^\s<>"'`\u2500-\u257f]+/giu;
const LITERAL_FILE_URI_RE = /file:\/\/[^\s<>"'`\u2500-\u257f]+/giu;
const LITERAL_UNIX_PATH_RE = /\/[^\s<>"'`\u2500-\u257f]+/gu;
const PRECEDING_PATH_WORD_RE = /[A-Za-z0-9._-]/u;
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

/**
 * Validates either an absolute HTTP(S) URL or a same-origin built-in `/file`
 * preview route (`/file?...[#Lstart[-Lend]]`). Rejects all other relative paths
 * and schemes so link openers can never navigate to arbitrary endpoints.
 */
export function parseSafeLinkTarget(raw: string): string | undefined {
  const http = parseSafeHttpUrl(raw);
  if (http) return http;
  if (raw.length === 0 || raw.length > MAX_LINK_CHARS) return undefined;
  if (CONTROL_OR_SPACE_RE.test(raw) || raw.includes("\\")) return undefined;
  if (!SAME_ORIGIN_FILE_ROUTE_RE.test(raw)) return undefined;
  return raw;
}

/**
 * Builds the canonical same-origin `/file` route for a realm-scoped file link.
 */
export function buildBuiltInFileUrl(realm: string | undefined, target: FileLinkTarget): string | undefined {
  if (!realm || !REALM_NAME_RE.test(realm)) return undefined;
  const params = new URLSearchParams();
  params.set("realm", realm);
  params.set("path", target.path);
  let hash = "";
  if (target.line !== undefined) {
    hash = target.endLine !== undefined && target.endLine > target.line
      ? `#L${target.line}-L${target.endLine}`
      : `#L${target.line}`;
  }
  return `/file?${params.toString()}${hash}`;
}

function resolveFileDestination(
  target: FileLinkTarget,
  options?: LinkResolveOptions,
): Readonly<{ url: string; file: FileLinkTarget }> | undefined {
  if (options?.realm && options.fileBrowserRealms?.includes(options.realm)) {
    const builtIn = buildBuiltInFileUrl(options.realm, target);
    if (builtIn) {
      return Object.freeze({
        url: builtIn,
        file: Object.freeze({ ...target, realm: options.realm }),
      });
    }
  }
  if (options?.filePreviewUrl) {
    const previewUrl = buildFilePreviewUrl(options.filePreviewUrl, target);
    if (previewUrl) {
      return Object.freeze({ url: previewUrl, file: target });
    }
  }
  return undefined;
}

/** Returns true when `options` enables built-in or external file link resolution. */
export function hasFileLinkDestination(options?: LinkResolveOptions): boolean {
  if (!options) return false;
  if (options.realm && REALM_NAME_RE.test(options.realm) && options.fileBrowserRealms?.includes(options.realm)) {
    return true;
  }
  return Boolean(options.filePreviewUrl && parseSafeHttpUrl(options.filePreviewUrl));
}

function parsePositiveLine(value: string): number | undefined {
  if (!/^[1-9]\d{0,6}$/.test(value)) return undefined;
  const num = Number(value);
  return Number.isSafeInteger(num) && num >= 1 && num <= 1_000_000 ? num : undefined;
}

function validateUnixPath(pathValue: string, allowSpaces = false): string | undefined {
  if (pathValue.length < 3 || pathValue.length > MAX_LINK_CHARS) return undefined;
  if (!pathValue.startsWith("/") || pathValue.startsWith("//")) return undefined;
  if ((allowSpaces ? CONTROL_ONLY_RE : CONTROL_OR_SPACE_RE).test(pathValue) || pathValue.includes("\\")) return undefined;
  if (/[\u2500-\u257f]/u.test(pathValue)) return undefined;
  const normalized = pathValue.length > 1 ? pathValue.replace(/\/+$/u, "") : pathValue;
  const parts = normalized.split("/").slice(1);
  if (parts.length < 2) return undefined;
  for (const part of parts) {
    if (part.length === 0 || part === "." || part === "..") return undefined;
  }
  const leaf = parts[parts.length - 1]!;
  if (!/[A-Za-z0-9]/u.test(leaf)) return undefined;
  return normalized;
}

function splitPathAndAnchor(raw: string, allowSpaces = false): FileLinkTarget | undefined {
  let base = raw;
  let line: number | undefined;
  let endLine: number | undefined;
  let col: number | undefined;

  const hashIdx = base.indexOf("#");
  if (hashIdx >= 0) {
    const frag = base.slice(hashIdx + 1);
    base = base.slice(0, hashIdx);
    const rangeMatch = /^L([1-9]\d{0,6})(?:-L?([1-9]\d{0,6}))?$/i.exec(frag);
    if (rangeMatch) {
      line = parsePositiveLine(rangeMatch[1]!);
      const parsedEnd = rangeMatch[2] ? parsePositiveLine(rangeMatch[2]) : undefined;
      if (line !== undefined && parsedEnd !== undefined && parsedEnd > line) {
        endLine = parsedEnd;
      }
    }
  }

  if (line === undefined) {
    const colonMatch = /:([1-9]\d{0,6})(?::([1-9]\d{0,6}))?$/.exec(base);
    if (colonMatch) {
      line = parsePositiveLine(colonMatch[1]!);
      col = colonMatch[2] ? parsePositiveLine(colonMatch[2]) : undefined;
      base = base.slice(0, colonMatch.index);
    }
  }

  const validPath = validateUnixPath(base, allowSpaces);
  if (!validPath) return undefined;
  return Object.freeze({
    path: validPath,
    ...(line !== undefined ? { line } : {}),
    ...(endLine !== undefined ? { endLine } : {}),
    ...(col !== undefined ? { col } : {}),
  });
}

/** Formats a validated file target for human display in tooltips and pills. */
export function formatFileLinkLabel(target: FileLinkTarget): string {
  if (target.line === undefined) return target.path;
  if (target.endLine !== undefined && target.endLine > target.line) {
    return `${target.path}#L${target.line}-L${target.endLine}`;
  }
  if (target.col !== undefined) {
    return `${target.path}:${target.line}:${target.col}`;
  }
  return `${target.path}:${target.line}`;
}

/**
 * Validates and parses a local `file://` URI (`file:///abs/path` or
 * `file://localhost/abs/path`) with optional `#Lstart[-Lend]` or `:line[:col]`.
 * Rejects remote hosts (`file://host/...`), control bytes, invalid percent
 * encodings, and `..` traversal components.
 */
export function parseSafeFileUri(raw: string): FileLinkTarget | undefined {
  if (raw.length === 0 || raw.length > MAX_LINK_CHARS) return undefined;
  if (CONTROL_OR_SPACE_RE.test(raw) || raw.includes("\\")) return undefined;
  if (!FILE_SCHEME_PREFIX_RE.test(raw)) return undefined;
  // Reject dot-segments BEFORE `new URL()`, which normalizes `/../` away.
  const withoutScheme = raw.replace(FILE_SCHEME_PREFIX_RE, "");
  const slashIdx = withoutScheme.indexOf("/");
  if (slashIdx < 0) return undefined;
  const rawPathPart = withoutScheme.slice(slashIdx).split(/[?#]/, 1)[0] ?? "";
  let rawDecoded: string;
  try {
    rawDecoded = decodeURIComponent(rawPathPart);
  } catch {
    return undefined;
  }
  if (rawDecoded.split("/").some((seg) => seg === "." || seg === "..")) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "file:") return undefined;
  if (parsed.hostname !== "" && parsed.hostname.toLowerCase() !== "localhost") return undefined;
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(parsed.pathname);
  } catch {
    return undefined;
  }
  if (parsed.hash.length > 1) {
    return splitPathAndAnchor(`${decodedPath}${parsed.hash}`, true);
  }
  return splitPathAndAnchor(decodedPath, true);
}

/**
 * Parses a literal absolute Unix file path candidate (e.g. `/dir/file.ts:42:5`
 * or `/dir/file.md#L10-L20`), requiring at least two clean path segments.
 */
export function parseSafeUnixPathCandidate(raw: string): FileLinkTarget | undefined {
  if (raw.length === 0 || raw.length > MAX_LINK_CHARS) return undefined;
  if (HTTP_SCHEME_PREFIX_RE.test(raw) || FILE_SCHEME_PREFIX_RE.test(raw)) return undefined;
  return splitPathAndAnchor(raw);
}

/**
 * Constructs a safe external previewer URL from an operator-configured base URL
 * and a validated Unix file target.
 */
export function buildFilePreviewUrl(previewBaseUrl: string | undefined, target: FileLinkTarget): string | undefined {
  if (!previewBaseUrl) return undefined;
  const safeBase = parseSafeHttpUrl(previewBaseUrl);
  if (!safeBase) return undefined;
  const url = new URL(safeBase);
  url.searchParams.set("path", target.path);
  if (target.line !== undefined) url.searchParams.set("line", String(target.line));
  if (target.endLine !== undefined && target.line !== undefined && target.endLine > target.line) {
    url.searchParams.set("end_line", String(target.endLine));
  }
  if (target.col !== undefined) url.searchParams.set("col", String(target.col));
  return url.href;
}

/**
 * Resolves an explicit OSC 8 hyperlink URI: accepts HTTP(S) URLs always, and
 * local `file://` URIs when `filePreviewUrl` is configured. Rejects all other
 * schemes (`javascript:`, `data:`, `blob:`, remote `file://host/...`, etc.).
 */
export function resolveOscLinkUri(
  uri: string,
  options?: LinkResolveOptions,
): Readonly<{ url: string; raw: string; copyText: string; kind: "url" | "file"; file?: FileLinkTarget }> | undefined {
  const safeHttp = parseSafeHttpUrl(uri);
  if (safeHttp) {
    return Object.freeze({ url: safeHttp, raw: safeHttp, copyText: safeHttp, kind: "url" as const });
  }
  if (hasFileLinkDestination(options)) {
    const file = parseSafeFileUri(uri);
    if (file) {
      const dest = resolveFileDestination(file, options);
      if (dest) {
        return Object.freeze({
          url: dest.url,
          raw: formatFileLinkLabel(dest.file),
          copyText: dest.file.path,
          kind: "file" as const,
          file: dest.file,
        });
      }
    }
  }
  return undefined;
}

function countChar(text: string, target: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === target) count += 1;
  }
  return count;
}

/**
 * Trims trailing prose punctuation from a literal URL or file path match while
 * preserving balanced parentheses/brackets (e.g. Wikipedia URLs and IPv6 literals).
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
 * Resolves a literal HTTP(S) URL (or, when `options.filePreviewUrl` is
 * configured, a local `file://` URI or absolute Unix path) at exact 0-based
 * `(row, col)` within `source`, joining soft-wrapped rows (`isWrapped === true`)
 * up to `MAX_LINK_WRAP_ROWS` in each direction while treating hard newlines as
 * strict boundaries.
 */
export function resolveLinkAt(
  source: LinkLineSource,
  row: number,
  col: number,
  options?: LinkResolveOptions,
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

  const urlSpans: Array<readonly [number, number]> = [];
  LITERAL_URL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = LITERAL_URL_RE.exec(logicalText)) !== null) {
    const rawStart = match.index;
    const rawMatch = match[0];
    const rawEnd = rawStart + rawMatch.length;
    urlSpans.push([rawStart, rawEnd]);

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
        copyText: url,
        kind: "url" as const,
        source: "literal" as const,
        segments,
      });
    }
  }

  if (!hasFileLinkDestination(options)) return undefined;

  const fileSpans: Array<readonly [number, number]> = [];
  LITERAL_FILE_URI_RE.lastIndex = 0;
  while ((match = LITERAL_FILE_URI_RE.exec(logicalText)) !== null) {
    const rawStart = match.index;
    const rawMatch = match[0];
    const rawEnd = rawStart + rawMatch.length;
    fileSpans.push([rawStart, rawEnd]);
    if ((truncatedBefore && rawStart === 0) || (truncatedAfter && rawEnd === logicalText.length)) {
      continue;
    }
    const trimmed = trimLiteralUrlCandidate(rawMatch);
    const file = parseSafeFileUri(trimmed);
    if (!file) continue;
    const dest = resolveFileDestination(file, options);
    if (!dest) continue;
    const matchEnd = rawStart + trimmed.length;
    const segments = buildSegments(rawStart, matchEnd, charRow, charStartCol, charEndCol);
    if (segments.some((seg) => seg.row === row && col >= seg.startCol && col < seg.endCol)) {
      return Object.freeze({
        url: dest.url,
        raw: formatFileLinkLabel(dest.file),
        copyText: dest.file.path,
        kind: "file" as const,
        source: "literal" as const,
        segments,
        file: dest.file,
      });
    }
  }

  const overlapsReserved = (start: number, end: number): boolean =>
    urlSpans.some(([s, e]) => start < e && end > s) || fileSpans.some(([s, e]) => start < e && end > s);

  LITERAL_UNIX_PATH_RE.lastIndex = 0;
  while ((match = LITERAL_UNIX_PATH_RE.exec(logicalText)) !== null) {
    const rawStart = match.index;
    const rawMatch = match[0];
    const rawEnd = rawStart + rawMatch.length;
    if (overlapsReserved(rawStart, rawEnd)) continue;
    if (rawStart > 0) {
      const prevChar = logicalText[rawStart - 1]!;
      if (PRECEDING_PATH_WORD_RE.test(prevChar) || prevChar === "/") continue;
    }
    if ((truncatedBefore && rawStart === 0) || (truncatedAfter && rawEnd === logicalText.length)) {
      continue;
    }
    const trimmed = trimLiteralUrlCandidate(rawMatch);
    const file = parseSafeUnixPathCandidate(trimmed);
    if (!file) continue;
    const dest = resolveFileDestination(file, options);
    if (!dest) continue;
    const matchEnd = rawStart + trimmed.length;
    const segments = buildSegments(rawStart, matchEnd, charRow, charStartCol, charEndCol);
    if (segments.some((seg) => seg.row === row && col >= seg.startCol && col < seg.endCol)) {
      return Object.freeze({
        url: dest.url,
        raw: formatFileLinkLabel(dest.file),
        copyText: dest.file.path,
        kind: "file" as const,
        source: "literal" as const,
        segments,
        file: dest.file,
      });
    }
  }

  return undefined;
}

function unwrapSelectedCandidate(selectedText: string): string {
  let candidate = selectedText.trim();
  if (candidate.length === 0 || candidate.length > MAX_LINK_CHARS + 16) return "";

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
  return trimLiteralUrlCandidate(candidate);
}

/**
 * Resolves a terminal selection into a single safe HTTP(S) URL when the
 * selection contains one standalone URL.
 */
export function resolveSingleSelectedUrl(selectedText: string): string | undefined {
  const candidate = unwrapSelectedCandidate(selectedText);
  return candidate ? parseSafeHttpUrl(candidate) : undefined;
}

/**
 * Resolves a terminal selection into either a safe HTTP(S) URL or (when
 * `filePreviewUrl` is configured) a previewable Unix path / `file://` URI.
 */
export function resolveSingleSelectedLink(
  selectedText: string,
  options?: LinkResolveOptions,
): Readonly<{ url: string; raw: string; copyText: string; kind: "url" | "file"; file?: FileLinkTarget }> | undefined {
  const candidate = unwrapSelectedCandidate(selectedText);
  if (!candidate) return undefined;
  const safeHttp = parseSafeHttpUrl(candidate);
  if (safeHttp) {
    return Object.freeze({ url: safeHttp, raw: safeHttp, copyText: safeHttp, kind: "url" as const });
  }
  if (!hasFileLinkDestination(options)) return undefined;
  const file = FILE_SCHEME_PREFIX_RE.test(candidate)
    ? parseSafeFileUri(candidate)
    : parseSafeUnixPathCandidate(candidate);
  if (!file) return undefined;
  const dest = resolveFileDestination(file, options);
  if (!dest) return undefined;
  return Object.freeze({
    url: dest.url,
    raw: formatFileLinkLabel(dest.file),
    copyText: dest.file.path,
    kind: "file" as const,
    file: dest.file,
  });
}
