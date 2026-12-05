import type { IBuffer, IBufferLine } from "@xterm/xterm";
import type { FrozenTerminalSnapshot } from "./frozen_terminal_snapshot";

/** Maximum physical rows walked in either direction when joining soft wraps. */
export const MAX_LINK_WRAP_ROWS = 16;
/** Maximum hard-wrapped logical rows walked in either direction for TUI-broken links. */
export const MAX_HARD_WRAP_ROWS = 4;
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
  /** Optional per-character ANSI underline state (for TUI hard-wrapped links). */
  charUnderline?: readonly boolean[];
  /** Optional per-character explicit non-default foreground color key (`""` for default fg). */
  charFgKey?: readonly string[];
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
export const HARD_WRAP_TOKEN_STOP_RE = /[\s<>"'`\u2500-\u257f]/u;
export const HARD_WRAP_NEXT_BULLET_RE = /^(?:[\u2022\u25e6\u25aa\u25b8\u25cf\u2023\u2043]|[*+-](?:\s|$)|>\s|[\u2500-\u257f])/u;
export const HARD_WRAP_CLOSING_TAIL_CHARS: ReadonlySet<string> = new Set([",", ";", ">", "\"", "'", "`", "!", "\u2026"]);
export const HARD_WRAP_STRICT_JOINER_CHARS: ReadonlySet<string> = new Set(["/", "-", "_", "?", "&", "=", "#", "%", "+", "~", ":"]);
const HARD_WRAP_KNOWN_EXT_RE = /^(?:html?|php|aspx?|jsp|json|xml|ya?ml|toml|pdf|png|jpe?g|gif|svg|webp|md|txt|csv|tsv|m?js|cjs|tsx?|jsx|css|scss|py|go|rs|sh|bash|zsh|sql|zip|tar|gz|tgz|log|ini|conf|cfg|env)$/i;
const SIMPLE_TRAILING_PUNCT = new Set([".", ",", ";", ":", "!", "?", "'", "\"", "\u2026", "\u00b7", "\u2022", "\u00bb", "\u201d", "\u2019", "\u200b"]);
const CLOSING_BRACKETS: Readonly<Record<string, string>> = Object.freeze({
  ")": "(",
  "]": "[",
  "}": "{",
});

/** Strips leading open delimiters (`(`, `[`, `{`) before classifying a wrapped link prefix. */
export function stripLeadingOpenWrappers(token: string): string {
  let idx = 0;
  while (idx < token.length && (token[idx] === "(" || token[idx] === "[" || token[idx] === "{")) {
    idx += 1;
  }
  return idx > 0 ? token.slice(idx) : token;
}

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
function cellFgStyleKey(cell: ReturnType<IBufferLine["getCell"]>): string {
  if (!cell) return "";
  if (typeof cell.isFgRGB === "function" && cell.isFgRGB()) {
    return `r:${typeof cell.getFgColor === "function" ? cell.getFgColor() : 0}`;
  }
  if (typeof cell.isFgPalette === "function" && cell.isFgPalette()) {
    return `p:${typeof cell.getFgColor === "function" ? cell.getFgColor() : 0}`;
  }
  return "";
}

export function extractBufferLineForLinks(
  line: IBufferLine | undefined,
  cols: number,
  nextLineWrapped: boolean,
): ExtractedLinkRow {
  if (!line || cols <= 0) {
    return Object.freeze({ text: "", charStartCol: [], charEndCol: [], charUnderline: [], charFgKey: [] });
  }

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
  const charUnderline: boolean[] = [];
  const charFgKey: string[] = [];
  let lastStartCol = 0;
  let lastEndCol = 0;
  let lastUnderline = false;
  let lastFgKey = "";
  let hasLead = false;

  for (let col = 0; col < effectiveCols; col += 1) {
    const cell = line.getCell(col);
    if (!cell) {
      text += " ";
      charStartCol.push(col);
      charEndCol.push(col + 1);
      charUnderline.push(false);
      charFgKey.push("");
      lastStartCol = col;
      lastEndCol = col + 1;
      lastUnderline = false;
      lastFgKey = "";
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
          charUnderline.push(lastUnderline);
          charFgKey.push(lastFgKey);
        }
      }
      continue;
    }
    const endCol = Math.min(cols, col + Math.max(1, width));
    const rawChars = cell.getChars();
    const invisible = cell.isInvisible() !== 0;
    const isWhitespaceBoundary = invisible || rawChars === "" || rawChars === " " || rawChars === "\u00a0" || rawChars === "\t";
    const piece = isWhitespaceBoundary ? " " : rawChars;
    const underline = !invisible && typeof cell.isUnderline === "function" && cell.isUnderline() !== 0;
    const fgKey = invisible ? "" : cellFgStyleKey(cell);
    text += piece;
    for (let i = 0; i < piece.length; i += 1) {
      charStartCol.push(col);
      charEndCol.push(endCol);
      charUnderline.push(underline);
      charFgKey.push(fgKey);
    }
    lastStartCol = col;
    lastEndCol = endCol;
    lastUnderline = underline;
    lastFgKey = fgKey;
    hasLead = true;
  }

  return Object.freeze({ text, charStartCol, charEndCol, charUnderline, charFgKey });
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
      const charUnderline = new Array<boolean>(effectiveLen).fill(false);
      const charFgKey = new Array<string>(effectiveLen).fill("");
      if (line.segments && line.segments.length > 0) {
        let offset = 0;
        for (const seg of line.segments) {
          if (offset >= effectiveLen) break;
          const end = Math.min(effectiveLen, offset + seg.text.length);
          const underlined = seg.style.underline === true && seg.style.invisible !== true;
          const fg = seg.style.invisible === true ? "" : (seg.style.foreground ?? "");
          for (let i = offset; i < end; i += 1) {
            charUnderline[i] = underlined;
            charFgKey[i] = fg;
          }
          offset = end;
        }
      }
      return Object.freeze({
        text,
        charStartCol: charStartCol.slice(0, effectiveLen),
        charEndCol: charEndCol.slice(0, effectiveLen),
        charUnderline,
        charFgKey,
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

type LogicalSoftLine = Readonly<{
  firstRow: number;
  lastRow: number;
  truncatedBefore: boolean;
  truncatedAfter: boolean;
  text: string;
  charRow: readonly number[];
  charStartCol: readonly number[];
  charEndCol: readonly number[];
  charUnderline: readonly boolean[];
  charFgKey: readonly string[];
}>;

type EdgeTokens = Readonly<{
  leadingSpaces: number;
  trimEndLen: number;
  leadStart: number;
  leadEnd: number;
  leadToken: string;
  trailStart: number;
  trailEnd: number;
  trailToken: string;
}>;

function extractLogicalSoftLine(source: LinkLineSource, anchorRow: number): LogicalSoftLine {
  let firstRow = anchorRow;
  let stepsBack = 0;
  while (firstRow > 0 && source.isWrapped(firstRow) && stepsBack < MAX_LINK_WRAP_ROWS) {
    firstRow -= 1;
    stepsBack += 1;
  }
  let lastRow = anchorRow;
  let stepsForward = 0;
  while (lastRow + 1 < source.rowCount && source.isWrapped(lastRow + 1) && stepsForward < MAX_LINK_WRAP_ROWS) {
    lastRow += 1;
    stepsForward += 1;
  }

  const truncatedBefore = firstRow > 0 && source.isWrapped(firstRow);
  const truncatedAfter = lastRow + 1 < source.rowCount && source.isWrapped(lastRow + 1);

  let text = "";
  const charRow: number[] = [];
  const charStartCol: number[] = [];
  const charEndCol: number[] = [];
  const charUnderline: boolean[] = [];
  const charFgKey: string[] = [];

  for (let r = firstRow; r <= lastRow; r += 1) {
    const extracted = source.extractRow(r);
    if (!extracted) continue;
    text += extracted.text;
    for (let i = 0; i < extracted.text.length; i += 1) {
      charRow.push(r);
      charStartCol.push(extracted.charStartCol[i]!);
      charEndCol.push(extracted.charEndCol[i]!);
      charUnderline.push(extracted.charUnderline?.[i] === true);
      charFgKey.push(extracted.charFgKey?.[i] ?? "");
    }
  }

  return Object.freeze({
    firstRow,
    lastRow,
    truncatedBefore,
    truncatedAfter,
    text,
    charRow,
    charStartCol,
    charEndCol,
    charUnderline,
    charFgKey,
  });
}

function inspectLineEdgeTokens(text: string): EdgeTokens | undefined {
  let trimEndLen = text.length;
  while (trimEndLen > 0 && text[trimEndLen - 1] === " ") trimEndLen -= 1;
  if (trimEndLen === 0) return undefined;

  let leadingSpaces = 0;
  while (leadingSpaces < trimEndLen && text[leadingSpaces] === " ") leadingSpaces += 1;

  let leadEnd = leadingSpaces;
  while (leadEnd < trimEndLen && !HARD_WRAP_TOKEN_STOP_RE.test(text[leadEnd]!)) leadEnd += 1;

  let trailStart = trimEndLen;
  while (trailStart > leadingSpaces && !HARD_WRAP_TOKEN_STOP_RE.test(text[trailStart - 1]!)) trailStart -= 1;

  return Object.freeze({
    leadingSpaces,
    trimEndLen,
    leadStart: leadingSpaces,
    leadEnd,
    leadToken: text.slice(leadingSpaces, leadEnd),
    trailStart,
    trailEnd: trimEndLen,
    trailToken: text.slice(trailStart, trimEndLen),
  });
}

function hasUnbalancedClosingBracket(prefix: string, closingChar: string): boolean {
  const opener = CLOSING_BRACKETS[closingChar];
  if (!opener) return false;
  let opens = 0;
  let closes = 0;
  for (const ch of prefix) {
    if (ch === opener) opens += 1;
    else if (ch === closingChar) closes += 1;
  }
  return closes >= opens;
}

function canHardWrapSeamJoin(
  prevLine: LogicalSoftLine,
  prevEdges: EdgeTokens,
  nextLine: LogicalSoftLine,
  nextEdges: EdgeTokens,
  cols: number,
  accumulatedPrefix: string,
  allowFileLinks: boolean,
  requireLinkPrefix: boolean,
): boolean {
  const prevToken = prevEdges.trailToken;
  const nextToken = nextEdges.leadToken;
  if (!prevToken || !nextToken) return false;

  const nextIndentCol = nextLine.charStartCol[nextEdges.leadStart] ?? 0;
  if (nextIndentCol > 16) return false;

  // Reject list bullets, blockquotes, box borders, and brand-new URL schemes.
  if (HARD_WRAP_NEXT_BULLET_RE.test(nextLine.text.slice(nextEdges.leadStart, nextEdges.trimEndLen))) return false;
  if (HTTP_SCHEME_PREFIX_RE.test(nextToken) || FILE_SCHEME_PREFIX_RE.test(nextToken)) return false;

  // Reject trailing sentence/list closing delimiters on the previous line.
  const prevLastChar = prevToken[prevToken.length - 1]!;
  if (HARD_WRAP_CLOSING_TAIL_CHARS.has(prevLastChar)) return false;
  if (prevLastChar in CLOSING_BRACKETS && hasUnbalancedClosingBracket(accumulatedPrefix, prevLastChar)) return false;

  const cleanPrefix = stripLeadingOpenWrappers(accumulatedPrefix);
  const prefixIsHttp = HTTP_SCHEME_PREFIX_RE.test(cleanPrefix);
  const prefixIsFile = FILE_SCHEME_PREFIX_RE.test(cleanPrefix);
  const prefixIsPath = !prefixIsHttp && !prefixIsFile && cleanPrefix.startsWith("/") && !cleanPrefix.startsWith("//");

  if (requireLinkPrefix && !prefixIsHttp && !(allowFileLinks && (prefixIsFile || prefixIsPath))) {
    return false;
  }

  const prevEndCol = prevLine.charEndCol[prevEdges.trailEnd - 1] ?? 0;
  const nextTokenEndCol = nextLine.charEndCol[nextEdges.leadEnd - 1] ?? nextIndentCol;
  const nextTokenCols = Math.max(nextToken.length, nextTokenEndCol - nextIndentCol);

  // Prevent adjacent path lines (e.g. `rg --files` / `ls -1`) from merging
  // unless the prior path literally filled the right margin, while still
  // allowing backward walks of a multi-line HTTP(S) URL that wrapped before `/`.
  if ((prefixIsPath || (requireLinkPrefix && !prefixIsHttp)) && nextToken.startsWith("/") && prevEndCol < cols - 4) {
    return false;
  }

  const prevLastIdx = prevEdges.trailEnd - 1;
  const nextFirstIdx = nextEdges.leadStart;
  const prevUnderlined = prevLine.charUnderline[prevLastIdx] === true;
  const nextUnderlined = nextLine.charUnderline[nextFirstIdx] === true;
  const underlineContinuesPastNext = nextEdges.leadEnd < nextEdges.trimEndLen
    && nextLine.charUnderline[nextEdges.leadEnd] === true;
  const bothUnderlined = prevUnderlined && nextUnderlined && !underlineContinuesPastNext;

  const prevFg = prevLine.charFgKey[prevLastIdx] ?? "";
  const nextFg = nextLine.charFgKey[nextFirstIdx] ?? "";
  const fgContinuesPastNext = nextFg !== ""
    && nextEdges.leadEnd < nextEdges.trimEndLen
    && nextLine.charFgKey[nextEdges.leadEnd] === nextFg;
  const sameExplicitFg = prevFg !== "" && prevFg === nextFg && !fgContinuesPastNext;

  const prevEndsWithJoiner = HARD_WRAP_STRICT_JOINER_CHARS.has(prevLastChar);
  const prevEndsWithDot = prevLastChar === ".";
  const prevHasIncompleteHost = prefixIsHttp && /^https?:\/\/[^/?#.]*\.?$/i.test(cleanPrefix);
  const overflowsMargin = prevEndCol + nextTokenCols >= cols - 10;

  const cleanNextForExt = nextToken.replace(/[),.;:!?]+$/u, "");
  const dotContinuationValid = prevHasIncompleteHost
    || /[/?#&=.]/.test(nextToken)
    || HARD_WRAP_KNOWN_EXT_RE.test(cleanNextForExt);

  // Gate 1: Explicit ANSI underline continuity across the wrap (e.g. TUI link styling).
  if (bothUnderlined) {
    return overflowsMargin || prevEndsWithJoiner || prevEndsWithDot || prevHasIncompleteHost;
  }

  // Gate 2: Explicit non-default foreground color continuity across a broken or overflowing wrap.
  if (sameExplicitFg) {
    return prevEndsWithJoiner
      || prevHasIncompleteHost
      || (prevEndsWithDot && dotContinuationValid)
      || (overflowsMargin && prevEndCol >= cols - 6);
  }

  // Gate 3: Unstyled TUI hard-wrap where the continuation token overflowed
  // either the terminal width or a TUI's fixed prose wrap column (~76-80 cols).
  const unstyledWrapThreshold = Math.min(cols - 8, 72);
  if (prevEndCol + nextTokenCols <= unstyledWrapThreshold) return false;
  if (prevHasIncompleteHost || prevEndsWithJoiner) return true;
  if (prevEndsWithDot) return dotContinuationValid;
  return prevEndCol >= cols - 4 && nextIndentCol <= 8 && !/^[A-Z][a-z]+$/.test(cleanNextForExt);
}

function stitchHardWrappedChain(
  chain: readonly Readonly<{ line: LogicalSoftLine; edges: EdgeTokens }>[],
): Readonly<{
  text: string;
  charRow: readonly number[];
  charStartCol: readonly number[];
  charEndCol: readonly number[];
  truncatedBefore: boolean;
  truncatedAfter: boolean;
}> {
  let text = "";
  const charRow: number[] = [];
  const charStartCol: number[] = [];
  const charEndCol: number[] = [];

  for (let idx = 0; idx < chain.length; idx += 1) {
    const { line, edges } = chain[idx]!;
    const sliceStart = idx === 0 ? 0 : edges.leadStart;
    const sliceEnd = idx === chain.length - 1 ? line.text.length : edges.trailEnd;
    text += line.text.slice(sliceStart, sliceEnd);
    for (let i = sliceStart; i < sliceEnd; i += 1) {
      charRow.push(line.charRow[i]!);
      charStartCol.push(line.charStartCol[i]!);
      charEndCol.push(line.charEndCol[i]!);
    }
  }

  return Object.freeze({
    text,
    charRow,
    charStartCol,
    charEndCol,
    truncatedBefore: chain[0]!.line.truncatedBefore,
    truncatedAfter: chain[chain.length - 1]!.line.truncatedAfter,
  });
}

function resolveLinkInLogicalText(
  logicalText: string,
  charRow: readonly number[],
  charStartCol: readonly number[],
  charEndCol: readonly number[],
  truncatedBefore: boolean,
  truncatedAfter: boolean,
  row: number,
  col: number,
  options?: LinkResolveOptions,
): ResolvedTerminalLink | undefined {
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

/**
 * Resolves a literal HTTP(S) URL (or, when file links are enabled, a local
 * `file://` URI or absolute Unix path) at exact 0-based `(row, col)` within
 * `source`, joining both terminal soft wraps (`isWrapped === true`, up to
 * `MAX_LINK_WRAP_ROWS`) and bounded TUI hard-wrapped URL/path continuations
 * (up to `MAX_HARD_WRAP_ROWS`) with strict style/overflow validation.
 */
export function resolveLinkAt(
  source: LinkLineSource,
  row: number,
  col: number,
  options?: LinkResolveOptions,
): ResolvedTerminalLink | undefined {
  if (!Number.isSafeInteger(row) || !Number.isSafeInteger(col)) return undefined;
  if (row < 0 || row >= source.rowCount || col < 0 || col >= source.cols) return undefined;

  const anchor = extractLogicalSoftLine(source, row);
  if (anchor.text.length === 0) return undefined;

  const anchorEdges = inspectLineEdgeTokens(anchor.text);
  const allowFileLinks = hasFileLinkDestination(options);

  if (anchorEdges) {
    const colInTokenRange = (startIdx: number, endIdx: number): boolean => {
      for (let i = startIdx; i < endIdx; i += 1) {
        if (anchor.charRow[i] === row && col >= anchor.charStartCol[i]! && col < anchor.charEndCol[i]!) {
          return true;
        }
      }
      return false;
    };
    const inLeadToken = colInTokenRange(anchorEdges.leadStart, anchorEdges.leadEnd);
    const inTrailToken = colInTokenRange(anchorEdges.trailStart, anchorEdges.trailEnd);

    if (inLeadToken || inTrailToken) {
      // Walk backward up to MAX_HARD_WRAP_ROWS only when pointing at the row's
      // leading token (which may continue a hard-wrapped link from prior rows).
      const chain: Array<{ line: LogicalSoftLine; edges: EdgeTokens }> = [{ line: anchor, edges: anchorEdges }];
      if (inLeadToken) {
        let stepsBack = 0;
        while (stepsBack < MAX_HARD_WRAP_ROWS) {
          const head = chain[0]!;
          if (head.line.firstRow <= 0 || head.line.truncatedBefore) break;
          const prevLine = extractLogicalSoftLine(source, head.line.firstRow - 1);
          const prevEdges = inspectLineEdgeTokens(prevLine.text);
          if (!prevEdges) break;
          if (!canHardWrapSeamJoin(prevLine, prevEdges, head.line, head.edges, source.cols, prevEdges.trailToken, allowFileLinks, false)) {
            break;
          }
          chain.unshift({ line: prevLine, edges: prevEdges });
          stepsBack += 1;
          // Stop walking backward once the trailing token starts mid-line (it has
          // preceding text on that line, so it cannot be a continuation of earlier rows).
          if (prevEdges.trailStart > prevEdges.leadingSpaces) break;
        }
      }

      // Re-validate seams from the start of the gathered prefix with full link
      // prefix awareness, trimming any leading rows that do not start a link.
      let validStart = 0;
      while (validStart < chain.length - 1) {
        let acc = chain[validStart]!.edges.trailToken;
        let ok = true;
        for (let i = validStart; i < chain.length - 1; i += 1) {
          const cur = chain[i]!;
          const next = chain[i + 1]!;
          if (!canHardWrapSeamJoin(cur.line, cur.edges, next.line, next.edges, source.cols, acc, allowFileLinks, true)) {
            ok = false;
            break;
          }
          acc += next.edges.leadToken;
        }
        if (ok) break;
        validStart += 1;
      }
      const validated: Array<{ line: LogicalSoftLine; edges: EdgeTokens }> = chain.slice(validStart);

      // Walk forward up to MAX_HARD_WRAP_ROWS only when pointing at the row's
      // trailing token (which may continue onto subsequent hard-wrapped rows).
      if (inTrailToken) {
        let accumulatedPrefix = validated[0]!.edges.trailToken;
        for (let i = 1; i < validated.length; i += 1) {
          accumulatedPrefix += validated[i]!.edges.leadToken;
        }
        let stepsForward = 0;
        while (stepsForward < MAX_HARD_WRAP_ROWS) {
          const tail = validated[validated.length - 1]!;
          // If a continuation line already had trailing prose after its leading
          // token, that link ended on this line and cannot continue further.
          if (validated.length > 1 && tail.edges.leadEnd < tail.edges.trimEndLen) break;
          if (tail.line.lastRow + 1 >= source.rowCount || tail.line.truncatedAfter) break;
          const nextLine = extractLogicalSoftLine(source, tail.line.lastRow + 1);
          const nextEdges = inspectLineEdgeTokens(nextLine.text);
          if (!nextEdges) break;
          if (!canHardWrapSeamJoin(tail.line, tail.edges, nextLine, nextEdges, source.cols, accumulatedPrefix, allowFileLinks, true)) {
            break;
          }
          validated.push({ line: nextLine, edges: nextEdges });
          accumulatedPrefix += nextEdges.leadToken;
          stepsForward += 1;
          if (nextEdges.leadEnd < nextEdges.trimEndLen) break;
        }
      }

      if (validated.length > 1) {
        const stitched = stitchHardWrappedChain(validated);
        const stitchedResult = resolveLinkInLogicalText(
          stitched.text,
          stitched.charRow,
          stitched.charStartCol,
          stitched.charEndCol,
          stitched.truncatedBefore,
          stitched.truncatedAfter,
          row,
          col,
          options,
        );
        if (stitchedResult) return stitchedResult;
      }
    }
  }

  return resolveLinkInLogicalText(
    anchor.text,
    anchor.charRow,
    anchor.charStartCol,
    anchor.charEndCol,
    anchor.truncatedBefore,
    anchor.truncatedAfter,
    row,
    col,
    options,
  );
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
 * If a multi-line terminal selection consists solely of a single hard-wrapped
 * HTTP(S) URL, `file://` URI, or long wrapped absolute Unix path (with zero
 * blank intermediate lines and zero internal whitespace on any line), returns
 * the cleanly joined unwrapped link string. Otherwise returns `undefined` so
 * code blocks, prose, tables, and multi-item lists are never modified.
 */
export function unwrapHardWrappedLinkSelection(selectedText: string): string | undefined {
  if (!/[\r\n]/.test(selectedText)) return undefined;
  const rawLines = selectedText.replace(/\r\n?/g, "\n").split("\n");
  let start = 0;
  let end = rawLines.length;
  while (start < end && rawLines[start]!.trim() === "") start += 1;
  while (end > start && rawLines[end - 1]!.trim() === "") end -= 1;
  const lines = rawLines.slice(start, end);
  if (lines.length < 2 || lines.length > 6) return undefined;

  const trimmedLines: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim();
    if (trimmed.length === 0) return undefined; // blank intermediate line
    if (/\s/.test(trimmed) || /[\u2500-\u257f]/u.test(trimmed)) return undefined;
    if (i > 0) {
      if (HTTP_SCHEME_PREFIX_RE.test(trimmed) || FILE_SCHEME_PREFIX_RE.test(trimmed)) return undefined;
      if (HARD_WRAP_NEXT_BULLET_RE.test(trimmed)) return undefined;
    }
    trimmedLines.push(trimmed);
  }

  const joined = trimmedLines.join("");
  const candidate = unwrapSelectedCandidate(joined);
  if (!candidate) return undefined;

  if (HTTP_SCHEME_PREFIX_RE.test(candidate)) {
    const first = stripLeadingOpenWrappers(trimmedLines[0]!);
    if (first.endsWith(".") && !/^https?:\/\/[^/?#.]+\.$/i.test(first) && /^[A-Z][a-z]+$/.test(trimmedLines[1]!)) {
      return undefined;
    }
    return parseSafeHttpUrl(candidate) ? joined : undefined;
  }

  if (FILE_SCHEME_PREFIX_RE.test(candidate)) {
    return parseSafeFileUri(candidate) ? joined : undefined;
  }

  if (candidate.startsWith("/") && !candidate.startsWith("//")) {
    // Reject adjacent separate paths like "/etc/hosts\n/etc/passwd" or short
    // unrelated lines like "/opt/foo\nbar".
    for (let i = 1; i < trimmedLines.length; i += 1) {
      if (trimmedLines[i]!.startsWith("/")) return undefined;
      const prev = trimmedLines[i - 1]!;
      const prevLast = prev[prev.length - 1]!;
      if (!HARD_WRAP_STRICT_JOINER_CHARS.has(prevLast) && prevLast !== "." && prev.length < 40) {
        return undefined;
      }
    }
    return parseSafeUnixPathCandidate(candidate) ? joined : undefined;
  }

  return undefined;
}

/**
 * Resolves a terminal selection into a single safe HTTP(S) URL when the
 * selection contains one standalone URL (including TUI hard-wrapped URLs).
 */
export function resolveSingleSelectedUrl(selectedText: string): string | undefined {
  const unwrapped = unwrapHardWrappedLinkSelection(selectedText);
  const candidate = unwrapSelectedCandidate(unwrapped ?? selectedText);
  return candidate ? parseSafeHttpUrl(candidate) : undefined;
}

/**
 * Resolves a terminal selection into either a safe HTTP(S) URL or (when
 * file links are enabled) a previewable Unix path / `file://` URI, including
 * TUI hard-wrapped multi-line selections.
 */
export function resolveSingleSelectedLink(
  selectedText: string,
  options?: LinkResolveOptions,
): Readonly<{ url: string; raw: string; copyText: string; kind: "url" | "file"; file?: FileLinkTarget }> | undefined {
  const unwrapped = unwrapHardWrappedLinkSelection(selectedText);
  const candidate = unwrapSelectedCandidate(unwrapped ?? selectedText);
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
