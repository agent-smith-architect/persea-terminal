import type { IBufferCell, IBufferRange, Terminal } from "@xterm/xterm";
import {
  serializeFrozenRange,
  type FrozenTerminalCellStyle,
  type FrozenTerminalPoint,
  type FrozenTerminalSegment,
  type FrozenTerminalSnapshot,
} from "./frozen_terminal_snapshot";
import {
  cellFgStyleKey,
  HARD_WRAP_CLOSING_TAIL_CHARS,
  HARD_WRAP_NEXT_BULLET_RE,
  HARD_WRAP_STRICT_JOINER_CHARS,
  HARD_WRAP_TOKEN_STOP_RE,
  MAX_HARD_WRAP_ROWS,
  MAX_LINK_CHARS,
  parseSafeHttpUrl,
  stripLeadingOpenWrappers,
  unwrapHardWrappedLinkSelection,
} from "./terminal_links";

const ANSI_THEME_KEYS = Object.freeze([
  "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
  "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
] as const);

const DEFAULT_THEME_BG = "#111318";
const DEFAULT_THEME_FG = "#f3f4f6";
const PORTABLE_MONOSPACE_FALLBACKS = Object.freeze([
  "Menlo",
  "Consolas",
  "DejaVu Sans Mono",
  "Liberation Mono",
  "Monaco",
  "monospace",
]);
const DEFAULT_FONT_FAMILY = PORTABLE_MONOSPACE_FALLBACKS.join(", ");
const UNPORTABLE_RICH_COPY_FAMILIES = new Set([
  "ui-monospace",
  "sfmono-regular",
  "system-ui",
  "-apple-system",
  "blinkmacsystemfont",
  "ui-sans-serif",
  "ui-serif",
  "ui-rounded",
]);

export function rgbColor(value: number): string {
  return `#${(value & 0xffffff).toString(16).padStart(6, "0")}`;
}

export function paletteColor(index: number, theme: Readonly<Record<string, string | undefined>>): string | undefined {
  if (index >= 0 && index < ANSI_THEME_KEYS.length) return theme[ANSI_THEME_KEYS[index]!];
  if (index >= 16 && index <= 231) {
    const value = index - 16;
    const levels = [0, 95, 135, 175, 215, 255] as const;
    return rgbColor((levels[Math.floor(value / 36)]! << 16) | (levels[Math.floor(value / 6) % 6]! << 8) | levels[value % 6]!);
  }
  if (index >= 232 && index <= 255) {
    const shade = 8 + (index - 232) * 10;
    return rgbColor((shade << 16) | (shade << 8) | shade);
  }
  return undefined;
}

export function frozenStyleKey(style: FrozenTerminalCellStyle): string {
  return [
    style.foreground, style.fgKey, style.background, style.bold, style.dim, style.italic,
    style.underline, style.inverse, style.strikethrough, style.invisible,
    style.blink, style.overline,
  ].join("|");
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const SAFE_CSS_COLOR = /^(?:#[0-9a-fA-F]{3,8}|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)|rgba\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*(?:0|1|0?\.\d+)\s*\))$/;

export function sanitizeCssColor(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  return SAFE_CSS_COLOR.test(trimmed) ? trimmed : undefined;
}

export function sanitizeCssFontFamily(value: string | undefined): string {
  if (!value) return DEFAULT_FONT_FAMILY;
  // Strip characters that could break out of an inline CSS declaration or HTML attribute.
  const cleaned = value.replace(/[;<>&\\]/g, "").replace(/"/g, "'").trim();
  return cleaned || DEFAULT_FONT_FAMILY;
}

/**
 * Normalizes a terminal CSS font stack for pasted HTML so rich-text importers
 * (such as Apple Notes, Mail, and Word) resolve a real installed monospace
 * typeface instead of falling back to proportional body text when CSS-only
 * keywords (`ui-monospace`) or PostScript names (`SFMono-Regular`) appear first.
 */
export function richCopyFontFamily(value: string | undefined): string {
  const sanitized = sanitizeCssFontFamily(value);
  const kept: string[] = [];
  const seen = new Set<string>();
  let hasConcrete = false;
  for (const raw of sanitized.split(",")) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const unquoted = trimmed.replace(/^'+|'+$/g, "").trim();
    const key = unquoted.toLowerCase();
    if (!unquoted || UNPORTABLE_RICH_COPY_FAMILIES.has(key) || seen.has(key)) continue;
    seen.add(key);
    kept.push(unquoted);
    if (key !== "monospace") hasConcrete = true;
  }
  if (!hasConcrete) return DEFAULT_FONT_FAMILY;
  if (!seen.has("monospace")) kept.push("monospace");
  return kept.join(", ");
}

export type StyledCopyRow = Readonly<{
  isWrapped: boolean;
  segments: readonly FrozenTerminalSegment[];
}>;

export type RichCopyThemeOptions = Readonly<{
  fontFamily?: string;
  fontSizePixels?: number;
  background?: string;
  foreground?: string;
}>;

function trimTrailingUnstyledSpaces(segments: readonly FrozenTerminalSegment[], defaultBg: string): FrozenTerminalSegment[] {
  const result = segments.map((seg) => ({ text: seg.text, style: seg.style }));
  while (result.length > 0) {
    const last = result[result.length - 1]!;
    const bg = sanitizeCssColor(last.style.background);
    // Preserve trailing spaces when they carry an explicit non-default highlight background.
    if (bg && bg.toLowerCase() !== defaultBg.toLowerCase()) break;
    const trimmed = last.text.replace(/[ \t]+$/u, "");
    if (trimmed.length === 0) {
      result.pop();
      continue;
    }
    if (trimmed.length !== last.text.length) {
      last.text = trimmed;
    }
    break;
  }
  return result;
}

function inlineCssForStyle(style: FrozenTerminalCellStyle, defaultFg: string, defaultBg: string): string {
  const parts: string[] = [];
  const fg = sanitizeCssColor(style.foreground);
  const bg = sanitizeCssColor(style.background);
  // Only emit background-color for explicit non-default highlight cells (e.g.
  // diff tints, badges, inverse video). Never paint the terminal's canvas
  // background onto normal text so pasted output adapts cleanly to both dark-
  // and light-mode rich-text editors without jagged highlight stripes.
  const hasExplicitBg = bg !== undefined && (style.inverse === true || bg.toLowerCase() !== defaultBg.toLowerCase());
  if (hasExplicitBg) {
    // Always pair an explicit background highlight with an explicit foreground
    // so text inside badges/inverse blocks stays legible on any editor canvas.
    parts.push(`color:${fg ?? defaultFg}`);
    parts.push(`background-color:${bg}`);
  } else if (fg && fg.toLowerCase() !== defaultFg.toLowerCase()) {
    parts.push(`color:${fg}`);
  }
  if (style.bold) parts.push("font-weight:700");
  if (style.italic) parts.push("font-style:italic");
  if (style.dim) parts.push("opacity:0.65");
  const decorations: string[] = [];
  if (style.underline) decorations.push("underline");
  if (style.strikethrough) decorations.push("line-through");
  if (style.overline) decorations.push("overline");
  if (decorations.length > 0) parts.push(`text-decoration:${decorations.join(" ")}`);
  return parts.join(";");
}

/**
 * Renders styled terminal rows into a clean HTML `<pre>` block that preserves
 * ANSI/RGB accent colors, explicit highlights, monospace font family, and text
 * attributes while adapting cleanly to the destination editor's canvas, default
 * text color, font scale, and line wrapping (Notes, Mail, Docs, Notion, Slack).
 */
export function renderStyledRowsToHtml(rows: readonly StyledCopyRow[], options: RichCopyThemeOptions = {}): string {
  const bg = sanitizeCssColor(options.background) ?? DEFAULT_THEME_BG;
  const fg = sanitizeCssColor(options.foreground) ?? DEFAULT_THEME_FG;
  const fontFamily = richCopyFontFamily(options.fontFamily);

  const chunks: string[] = [];
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    const nextRow = rows[index + 1];
    if (index > 0 && !row.isWrapped) chunks.push("\n");
    // Only trim trailing whitespace at logical line ends (not mid-wrap).
    const segments = nextRow?.isWrapped
      ? row.segments
      : trimTrailingUnstyledSpaces(row.segments, bg);
    for (const seg of segments) {
      const visible = seg.style.invisible ? " ".repeat(seg.text.length) : seg.text;
      if (visible.length === 0) continue;
      const escaped = escapeHtml(visible.replace(/\u00a0/g, " "));
      const css = inlineCssForStyle(seg.style, fg, bg);
      chunks.push(css ? `<span style="${css}">${escaped}</span>` : escaped);
    }
  }
  // Omit container background-color, default foreground color, and fixed pixel
  // font-size so rich-text apps render text on their native dark/light canvas
  // at comfortable document size instead of jagged highlight stripes or tiny
  // pixel-to-point shrunk text.
  const containerStyle = `margin:0;font-family:${escapeHtml(fontFamily)};line-height:1.35;white-space:pre-wrap;`;
  return `<pre style="${containerStyle}">${chunks.join("")}</pre>`;
}

export function extractCellStyle(
  cell: IBufferCell,
  theme: Readonly<Record<string, string | undefined>>,
  drawBoldBright: boolean,
): FrozenTerminalCellStyle {
  const resolveColor = (foreground: boolean): string | undefined => {
    if (foreground ? cell.isFgRGB() : cell.isBgRGB()) {
      return rgbColor(foreground ? cell.getFgColor() : cell.getBgColor());
    }
    if (foreground ? cell.isFgPalette() : cell.isBgPalette()) {
      let index = foreground ? cell.getFgColor() : cell.getBgColor();
      if (foreground && cell.isBold() && index < 8 && drawBoldBright) index += 8;
      return paletteColor(index, theme);
    }
    return undefined;
  };
  let foreground = resolveColor(true);
  let background = resolveColor(false);
  const inverse = cell.isInverse() !== 0;
  if (inverse) {
    const originalForeground = foreground ?? theme.foreground ?? DEFAULT_THEME_FG;
    foreground = background ?? theme.background ?? DEFAULT_THEME_BG;
    background = originalForeground;
  }
  const fgKey = cell.isInvisible() ? "" : cellFgStyleKey(cell);
  return Object.freeze({
    ...(foreground ? { foreground } : {}),
    fgKey,
    ...(background ? { background } : {}),
    ...(cell.isBold() ? { bold: true as const } : {}),
    ...(cell.isDim() ? { dim: true as const } : {}),
    ...(cell.isItalic() ? { italic: true as const } : {}),
    ...(cell.isUnderline() ? { underline: true as const } : {}),
    ...(inverse ? { inverse: true as const } : {}),
    ...(cell.isStrikethrough() ? { strikethrough: true as const } : {}),
    ...(cell.isInvisible() ? { invisible: true as const } : {}),
    ...(cell.isBlink() ? { blink: true as const } : {}),
    ...(cell.isOverline() ? { overline: true as const } : {}),
  });
}

export type RichCopyPayload = Readonly<{ plain: string; html: string }>;

function collectLiveStyledRows(
  buffer: Terminal["buffer"]["active"],
  startRow: number,
  endRow: number,
  cols: number,
  rangeForRow: (rowIndex: number) => Readonly<{ colFrom: number; colTo: number }>,
  joinWrapped: boolean,
  theme: Readonly<Record<string, string | undefined>>,
  drawBoldBright: boolean,
): readonly StyledCopyRow[] {
  const styledRows: StyledCopyRow[] = [];
  for (let rowIndex = startRow; rowIndex <= endRow; rowIndex += 1) {
    const line = buffer.getLine(rowIndex);
    const { colFrom, colTo } = rangeForRow(rowIndex);
    const clampedFrom = Math.max(0, Math.min(cols, colFrom));
    const clampedTo = Math.max(clampedFrom, Math.min(cols, colTo));
    const segments: FrozenTerminalSegment[] = [];
    for (let col = clampedFrom; col < clampedTo; col += 1) {
      const cell = line?.getCell(col);
      if (!cell) {
        const previous = segments.at(-1);
        const emptyStyle: FrozenTerminalCellStyle = Object.freeze({});
        if (previous && frozenStyleKey(previous.style) === frozenStyleKey(emptyStyle)) {
          segments[segments.length - 1] = Object.freeze({ text: previous.text + " ", style: previous.style });
        } else {
          segments.push(Object.freeze({ text: " ", style: emptyStyle }));
        }
        continue;
      }
      if (cell.getWidth() === 0) {
        const combining = cell.getChars();
        if (combining && segments.length > 0) {
          const previous = segments[segments.length - 1]!;
          segments[segments.length - 1] = Object.freeze({ text: previous.text + combining, style: previous.style });
        }
        continue;
      }
      const chars = cell.getChars() || " ";
      const style = extractCellStyle(cell, theme, drawBoldBright);
      const previous = segments.at(-1);
      if (previous && frozenStyleKey(previous.style) === frozenStyleKey(style)) {
        segments[segments.length - 1] = Object.freeze({ text: previous.text + chars, style });
      } else {
        segments.push(Object.freeze({ text: chars, style }));
      }
    }
    styledRows.push(Object.freeze({
      isWrapped: joinWrapped && rowIndex > startRow && line?.isWrapped === true,
      segments: Object.freeze(segments),
    }));
  }
  return styledRows;
}

function styledRowsPlainForCompare(rows: readonly StyledCopyRow[]): string {
  const logicalLines: string[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    const raw = row.segments.map((seg) => seg.text).join("");
    if (row.isWrapped && logicalLines.length > 0) {
      logicalLines[logicalLines.length - 1] += raw;
    } else {
      logicalLines.push(raw);
    }
  }
  return logicalLines.map((line) => line.replace(/ +$/u, "")).join("\n");
}

function styledRowsPlainVisible(rows: readonly StyledCopyRow[]): string {
  const logicalLines: string[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    const raw = row.segments
      .map((seg) => (seg.style.invisible ? " ".repeat(seg.text.length) : seg.text))
      .join("");
    if (row.isWrapped && logicalLines.length > 0) {
      logicalLines[logicalLines.length - 1] += raw;
    } else {
      logicalLines.push(raw);
    }
  }
  return logicalLines.map((line) => line.replace(/ +$/u, "")).join("\n");
}

function normalizePlainForCompare(text: string): string {
  return text.split("\n").map((line) => line.replace(/ +$/u, "")).join("\n");
}

const UNDERLINED_WRAP_CLOSING_BRACKETS = new Set([")", "]", "}"]);

function segmentsVisibleChars(segments: readonly FrozenTerminalSegment[]): Readonly<{
  text: string;
  underline: readonly boolean[];
  fg: readonly string[];
}> {
  let text = "";
  const underline: boolean[] = [];
  const fg: string[] = [];
  for (const seg of segments) {
    const visible = seg.style.invisible ? " ".repeat(seg.text.length) : seg.text.replace(/\u00a0/g, " ");
    const isUnderlined = seg.style.underline === true && seg.style.invisible !== true;
    const fgKey = seg.style.invisible === true ? "" : (seg.style.fgKey ?? seg.style.foreground ?? "");
    text += visible;
    for (let i = 0; i < visible.length; i += 1) {
      underline.push(isUnderlined);
      fg.push(fgKey);
    }
  }
  return { text, underline, fg };
}

function trimSegmentsTrailingSpaces(segments: readonly FrozenTerminalSegment[]): FrozenTerminalSegment[] {
  const out = segments.map((seg) => ({ text: seg.text, style: seg.style }));
  while (out.length > 0) {
    const last = out[out.length - 1]!;
    if (last.style.invisible) break;
    const trimmed = last.text.replace(/ +$/u, "");
    if (trimmed.length === 0) {
      out.pop();
      continue;
    }
    if (trimmed.length !== last.text.length) {
      out[out.length - 1] = { text: trimmed, style: last.style };
    }
    break;
  }
  return out.map((seg) => Object.freeze(seg));
}

function trimSegmentsLeadingSpaces(segments: readonly FrozenTerminalSegment[]): FrozenTerminalSegment[] {
  const out = segments.map((seg) => ({ text: seg.text, style: seg.style }));
  while (out.length > 0) {
    const first = out[0]!;
    if (first.style.invisible) break;
    const trimmed = first.text.replace(/^ +/u, "");
    if (trimmed.length === 0) {
      out.shift();
      continue;
    }
    if (trimmed.length !== first.text.length) {
      out[0] = { text: trimmed, style: first.style };
    }
    break;
  }
  return out.map((seg) => Object.freeze(seg));
}

function appendMergedSegments(
  target: FrozenTerminalSegment[],
  addition: readonly FrozenTerminalSegment[],
): void {
  for (const seg of addition) {
    if (seg.text.length === 0) continue;
    const prev = target.at(-1);
    if (prev && frozenStyleKey(prev.style) === frozenStyleKey(seg.style)) {
      target[target.length - 1] = Object.freeze({ text: prev.text + seg.text, style: prev.style });
    } else {
      target.push(seg);
    }
  }
}

function unwrapUnderlinedWrappedUrlsInStyledRows(
  rows: readonly StyledCopyRow[],
): Readonly<{ rows: readonly StyledCopyRow[]; changed: boolean }> {
  if (rows.length < 2) return { rows, changed: false };

  // Group already-soft-wrapped physical rows into logical lines first.
  const logicalLines: FrozenTerminalSegment[][] = [];
  for (const row of rows) {
    if (row.isWrapped && logicalLines.length > 0) {
      appendMergedSegments(logicalLines[logicalLines.length - 1]!, row.segments);
    } else {
      const next: FrozenTerminalSegment[] = [];
      appendMergedSegments(next, row.segments);
      logicalLines.push(next);
    }
  }
  if (logicalLines.length < 2) return { rows, changed: false };

  const outLines: FrozenTerminalSegment[][] = [];
  let changed = false;
  let i = 0;

  while (i < logicalLines.length) {
    let current = logicalLines[i]!;
    const firstInfo = segmentsVisibleChars(current);
    let trimEnd = firstInfo.text.length;
    while (trimEnd > 0 && firstInfo.text[trimEnd - 1] === " ") trimEnd -= 1;

    let trailStart = trimEnd;
    while (trailStart > 0 && !HARD_WRAP_TOKEN_STOP_RE.test(firstInfo.text[trailStart - 1]!)) {
      trailStart -= 1;
    }
    const rawTrailToken = firstInfo.text.slice(trailStart, trimEnd);
    const trailToken = stripLeadingOpenWrappers(rawTrailToken);
    const trailLastChar = trailToken[trailToken.length - 1] ?? "";
    const trailUnderlined = trailToken.length > 0
      && /^https?:\/\//i.test(trailToken)
      && firstInfo.underline[trimEnd - 1] === true
      && !HARD_WRAP_CLOSING_TAIL_CHARS.has(trailLastChar)
      && !UNDERLINED_WRAP_CLOSING_BRACKETS.has(trailLastChar);

    if (trailUnderlined) {
      let joinedToken = trailToken;
      let prevLineTrimEnd = trimEnd;
      let prevTrailFg = firstInfo.fg[trimEnd - 1] ?? "";
      let consumed = 0;
      const pendingContinuations: FrozenTerminalSegment[][] = [];

      while (
        i + 1 + consumed < logicalLines.length
        && consumed < MAX_HARD_WRAP_ROWS
      ) {
        const nextSegs = logicalLines[i + 1 + consumed]!;
        const nextInfo = segmentsVisibleChars(nextSegs);
        let nextTrimEnd = nextInfo.text.length;
        while (nextTrimEnd > 0 && nextInfo.text[nextTrimEnd - 1] === " ") nextTrimEnd -= 1;
        let nextLeadStart = 0;
        while (nextLeadStart < nextTrimEnd && nextInfo.text[nextLeadStart] === " ") nextLeadStart += 1;
        if (nextLeadStart >= nextTrimEnd || nextLeadStart > 16) break;

        let nextLeadEnd = nextLeadStart;
        while (nextLeadEnd < nextTrimEnd && !HARD_WRAP_TOKEN_STOP_RE.test(nextInfo.text[nextLeadEnd]!)) {
          nextLeadEnd += 1;
        }
        const nextToken = nextInfo.text.slice(nextLeadStart, nextLeadEnd);
        if (!nextToken) break;
        if (HARD_WRAP_NEXT_BULLET_RE.test(nextInfo.text.slice(nextLeadStart, nextTrimEnd))) break;
        if (/^(?:https?|file):\/\//i.test(nextToken)) break;
        if (nextInfo.underline[nextLeadStart] !== true) break;
        if ((nextInfo.fg[nextLeadStart] ?? "") !== prevTrailFg) break;
        // Reject underlined multi-word headings/phrases where underline crosses spaces.
        if (nextLeadEnd < nextTrimEnd && nextInfo.underline[nextLeadEnd] === true) break;

        // Guard against a short standalone underlined URL followed by a single-word
        // underlined heading on the next line (e.g. "https://example.org/a\nOverview").
        const prevLastChar = joinedToken[joinedToken.length - 1]!;
        const prevLooksBroken = HARD_WRAP_STRICT_JOINER_CHARS.has(prevLastChar)
          || prevLastChar === "."
          || /^https?:\/\/[^/?#.]*\.?$/i.test(joinedToken);
        const nextLooksLikeContinuation = HARD_WRAP_STRICT_JOINER_CHARS.has(nextToken[0]!)
          || nextToken[0] === "."
          || /[/?#&=.]/.test(nextToken);
        const prevLineReachedWrapWidth = prevLineTrimEnd >= 50
          && !/^[A-Z][a-z]+$/.test(nextToken);
        if (!prevLooksBroken && !nextLooksLikeContinuation && !prevLineReachedWrapWidth) break;

        joinedToken += nextToken;
        prevLineTrimEnd = nextTrimEnd;
        prevTrailFg = nextInfo.fg[nextTrimEnd - 1] ?? prevTrailFg;
        pendingContinuations.push(nextSegs);
        consumed += 1;
        // Stop if the continuation line had trailing text after the URL token.
        if (nextLeadEnd < nextTrimEnd) break;
        const nextLastChar = nextToken[nextToken.length - 1]!;
        if (HARD_WRAP_CLOSING_TAIL_CHARS.has(nextLastChar) || UNDERLINED_WRAP_CLOSING_BRACKETS.has(nextLastChar)) break;
      }

      const candidateForValidation = joinedToken.replace(/[),.;:!?]+$/u, "");
      if (consumed > 0 && parseSafeHttpUrl(candidateForValidation)) {
        const merged = trimSegmentsTrailingSpaces(current);
        for (let k = 0; k < pendingContinuations.length; k += 1) {
          const piece = k < pendingContinuations.length - 1
            ? trimSegmentsTrailingSpaces(trimSegmentsLeadingSpaces(pendingContinuations[k]!))
            : trimSegmentsLeadingSpaces(pendingContinuations[k]!);
          appendMergedSegments(merged, piece);
        }
        current = merged;
        changed = true;
        i += 1 + consumed;
        outLines.push(current);
        continue;
      }
    }

    outLines.push(current);
    i += 1;
  }

  if (!changed) return { rows, changed: false };
  return {
    rows: outLines.map((segments) => Object.freeze({ isWrapped: false, segments: Object.freeze(segments) })),
    changed: true,
  };
}

function hasStyledHardWrapDiscontinuity(rows: readonly StyledCopyRow[]): boolean {
  const logicalLines: FrozenTerminalSegment[][] = [];
  for (const row of rows) {
    if (row.isWrapped && logicalLines.length > 0) {
      appendMergedSegments(logicalLines[logicalLines.length - 1]!, row.segments);
    } else {
      const next: FrozenTerminalSegment[] = [];
      appendMergedSegments(next, row.segments);
      logicalLines.push(next);
    }
  }
  if (logicalLines.length < 2) return false;
  for (let i = 0; i < logicalLines.length - 1; i += 1) {
    const prevInfo = segmentsVisibleChars(logicalLines[i]!);
    const nextInfo = segmentsVisibleChars(logicalLines[i + 1]!);
    let prevEnd = prevInfo.text.length;
    while (prevEnd > 0 && prevInfo.text[prevEnd - 1] === " ") prevEnd -= 1;
    let nextStart = 0;
    while (nextStart < nextInfo.text.length && nextInfo.text[nextStart] === " ") nextStart += 1;
    if (prevEnd === 0 || nextStart >= nextInfo.text.length) continue;
    const prevU = prevInfo.underline[prevEnd - 1] === true;
    const nextU = nextInfo.underline[nextStart] === true;
    const prevFg = prevInfo.fg[prevEnd - 1] ?? "";
    const nextFg = nextInfo.fg[nextStart] ?? "";
    if (prevU !== nextU || prevFg !== nextFg) return true;
  }
  return false;
}

function unwrapRichCopyWrappedLinks(
  styledRows: readonly StyledCopyRow[],
  rawPlain: string,
): Readonly<{ rows: readonly StyledCopyRow[]; plain: string }> {
  const underlined = unwrapUnderlinedWrappedUrlsInStyledRows(styledRows);
  if (underlined.changed) {
    return {
      rows: underlined.rows,
      plain: styledRowsPlainVisible(underlined.rows),
    };
  }

  if (hasStyledHardWrapDiscontinuity(styledRows)) {
    return { rows: styledRows, plain: rawPlain };
  }

  const singleUnwrapped = unwrapHardWrappedLinkSelection(rawPlain);
  if (singleUnwrapped) {
    const joinedSegments: FrozenTerminalSegment[] = [];
    for (const row of styledRows) {
      const piece = trimSegmentsTrailingSpaces(trimSegmentsLeadingSpaces(row.segments));
      appendMergedSegments(joinedSegments, piece);
    }
    if (joinedSegments.length > 0) {
      return {
        rows: [Object.freeze({ isWrapped: false, segments: Object.freeze(joinedSegments) })],
        plain: singleUnwrapped,
      };
    }
  }

  return { rows: styledRows, plain: rawPlain };
}

/**
 * Extracts both plain text and styled rich HTML for the current live xterm
 * selection, using xterm's active buffer cells and current theme palette.
 * Supports both normal stream selections and Alt-drag rectangular column
 * selections, and fails closed (returning undefined) if extracted cell text
 * does not match xterm's exact plain-text selection so unselected terminal
 * output can never be disclosed via HTML.
 */
export function extractLiveSelectionRichCopy(terminal: Terminal, fontSizePixels?: number): RichCopyPayload | undefined {
  if (!terminal.hasSelection()) return undefined;
  const plain = terminal.getSelection().replace(/\r\n?/g, "\n");
  if (!plain) return undefined;
  const pos = terminal.getSelectionPosition();
  if (!pos) return undefined;
  const buffer = terminal.buffer.active;
  const theme = (terminal.options.theme ?? {}) as Readonly<Record<string, string | undefined>>;
  const drawBoldBright = terminal.options.drawBoldTextInBrightColors !== false;
  const forward = pos.start.y < pos.end.y || (pos.start.y === pos.end.y && pos.start.x <= pos.end.x);
  const start = forward ? pos.start : pos.end;
  const end = forward ? pos.end : pos.start;
  const startRow = Math.max(0, Math.min(buffer.length - 1, start.y));
  const endRow = Math.max(startRow, Math.min(buffer.length - 1, end.y));
  const expectedPlain = normalizePlainForCompare(plain);

  let isRectangular = false;
  let styledRows: readonly StyledCopyRow[] | undefined = collectLiveStyledRows(
    buffer,
    startRow,
    endRow,
    terminal.cols,
    (rowIndex) => ({
      colFrom: rowIndex === startRow ? start.x : 0,
      colTo: rowIndex === endRow ? end.x : terminal.cols,
    }),
    true,
    theme,
    drawBoldBright,
  );
  if (styledRowsPlainForCompare(styledRows) !== expectedPlain) {
    styledRows = undefined;
    if (endRow > startRow) {
      const rectFrom = Math.min(start.x, end.x);
      const rectTo = Math.max(start.x, end.x);
      const rectRows = collectLiveStyledRows(
        buffer,
        startRow,
        endRow,
        terminal.cols,
        () => ({ colFrom: rectFrom, colTo: rectTo }),
        false,
        theme,
        drawBoldBright,
      );
      if (styledRowsPlainForCompare(rectRows) === expectedPlain) {
        styledRows = rectRows;
        isRectangular = true;
      }
    }
  }
  if (!styledRows) return undefined;

  const unwrapped = isRectangular
    ? { rows: styledRows, plain }
    : unwrapRichCopyWrappedLinks(styledRows, plain);
  const html = renderStyledRowsToHtml(unwrapped.rows, {
    fontFamily: terminal.options.fontFamily,
    fontSizePixels: fontSizePixels ?? terminal.options.fontSize,
    background: theme.background,
    foreground: theme.foreground,
  });
  return Object.freeze({ plain: unwrapped.plain, html });
}

/**
 * What stands left of the live selection on its first row. An Alt-drag
 * rectangle has nothing there: it cuts all of its rows at the same column.
 */
export function liveSelectionLead(terminal: Terminal): string {
  const position = terminal.getSelectionPosition();
  if (!position) return "";
  const { start, end } = position;
  const cells = (row: number, from: number, to: number, trim: boolean): string =>
    terminal.buffer.active.getLine(row)?.translateToString(trim, from, to).replace(/\u00a0/g, " ") ?? "";
  const [left, right] = start.x < end.x ? [start.x, end.x] : [end.x, start.x];
  const isRectangle = terminal.getSelection().split(/\r?\n/)
    .every((line, i) => line === cells(start.y + i, left, right, true));
  return isRectangle ? "" : cells(start.y, 0, start.x, false);
}

/**
 * Styled cells of a range in `terminal.buffer.normal` (used by the in-pane
 * Reader Split, including while an alternate-screen program owns
 * `terminal.buffer.active`), whichever end it was dragged from.
 */
function collectNormalBufferRows(terminal: Terminal, range: IBufferRange): readonly StyledCopyRow[] {
  const buffer = terminal.buffer.normal;
  if (buffer.length <= 0 || terminal.cols <= 0) return [];
  const forward = range.start.y < range.end.y || (range.start.y === range.end.y && range.start.x <= range.end.x);
  const start = forward ? range.start : range.end;
  const end = forward ? range.end : range.start;
  const startRow = Math.max(0, Math.min(buffer.length - 1, start.y));
  const endRow = Math.max(startRow, Math.min(buffer.length - 1, end.y));
  const startCol = Math.max(0, Math.min(terminal.cols, start.x));
  const endCol = Math.max(0, Math.min(terminal.cols, end.x));
  if (startRow === endRow && endCol <= startCol) return [];
  return collectLiveStyledRows(
    buffer,
    startRow,
    endRow,
    terminal.cols,
    (rowIndex) => ({
      colFrom: rowIndex === startRow ? startCol : 0,
      colTo: rowIndex === endRow ? endCol : terminal.cols,
    }),
    true,
    (terminal.options.theme ?? {}) as Readonly<Record<string, string | undefined>>,
    terminal.options.drawBoldTextInBrightColors !== false,
  );
}

/** The text of a cell range in `terminal.buffer.normal` as its rows show it: a wrapped link keeps its line breaks. */
export function extractNormalBufferRangeText(terminal: Terminal, range: IBufferRange): string {
  return styledRowsPlainVisible(collectNormalBufferRows(terminal, range));
}

/** Reader's ordered selection, bounded before reading even one line during a drag. */
export function extractNormalBufferLinkText(terminal: Terminal, { start, end }: IBufferRange): string | undefined {
  const rowSpan = end.y - start.y;
  const cells = rowSpan * terminal.cols + end.x - start.x;
  if (rowSpan < 0 || cells <= 0 || cells > MAX_LINK_CHARS * 2) return undefined;
  const buffer = terminal.buffer.normal;
  const scratch = buffer.getNullCell();
  const rows: StyledCopyRow[] = [];
  let length = 0;
  let hardBreaks = 0;
  for (let y = start.y; y <= end.y; y++) {
    const line = buffer.getLine(y);
    if (!line) return undefined;
    const isWrapped = y > start.y && line.isWrapped;
    if (y > start.y && !isWrapped) {
      hardBreaks += 1;
      if (hardBreaks > 16) return undefined;
    }
    const segments: FrozenTerminalSegment[] = [];
    let run: { text: string; style: FrozenTerminalCellStyle } | undefined;
    const from = y === start.y ? Math.max(0, start.x) : 0;
    const to = y === end.y ? Math.min(terminal.cols, end.x) : terminal.cols;
    for (let x = from; x < to; x++) {
      const cell = line.getCell(x, scratch);
      if (!cell) return undefined;
      const continuation = cell.getWidth() === 0;
      const text = cell.getChars() || (continuation ? "" : " ");
      length += text.length;
      if (length > MAX_LINK_CHARS * 2) return undefined;
      if (continuation) {
        if (run) run.text += text;
        continue;
      }
      // Only a hard wrap needs foreground/underline evidence. Keep concealed
      // text masked even on a single row, where translateToString exposes it.
      const invisible = cell.isInvisible() ? true : undefined;
      const underline = rowSpan && !invisible && cell.isUnderline() ? true : undefined;
      const fgKey = rowSpan && !invisible ? cellFgStyleKey(cell) : "";
      if (run && run.style.invisible === invisible && run.style.underline === underline && run.style.fgKey === fgKey) {
        run.text += text;
      } else {
        run = { text, style: { invisible, underline, fgKey } };
        segments.push(run);
      }
    }
    rows.push({ isWrapped, segments });
  }
  const raw = styledRowsPlainVisible(rows);
  const plain = raw.includes("\n") ? unwrapRichCopyWrappedLinks(rows, raw).plain.trim() : raw.trim();
  // Don't let the plain-text resolver retry a join rejected by styled copy.
  return plain.includes("\n") ? undefined : plain;
}

/** Extracts both plain text and styled rich HTML from an arbitrary cell range in `terminal.buffer.normal`. */
export function extractNormalBufferRangeRichCopy(
  terminal: Terminal,
  range: IBufferRange,
  fontSizePixels?: number,
): RichCopyPayload | undefined {
  const styledRows = collectNormalBufferRows(terminal, range);
  const rawPlain = styledRowsPlainVisible(styledRows);
  if (!rawPlain) return undefined;
  const theme = (terminal.options.theme ?? {}) as Readonly<Record<string, string | undefined>>;
  const unwrapped = unwrapRichCopyWrappedLinks(styledRows, rawPlain);
  const html = renderStyledRowsToHtml(unwrapped.rows, {
    fontFamily: terminal.options.fontFamily,
    fontSizePixels: fontSizePixels ?? terminal.options.fontSize,
    background: theme.background,
    foreground: theme.foreground,
  });
  return Object.freeze({ plain: unwrapped.plain, html });
}

function sliceRowSegments(
  segments: readonly FrozenTerminalSegment[],
  from: number,
  to: number,
): readonly FrozenTerminalSegment[] {
  if (to <= from) return [];
  const sliced: FrozenTerminalSegment[] = [];
  let cursor = 0;
  for (const seg of segments) {
    const segStart = cursor;
    const segEnd = cursor + seg.text.length;
    cursor = segEnd;
    if (segEnd <= from) continue;
    if (segStart >= to) break;
    const part = seg.text.slice(Math.max(0, from - segStart), Math.min(seg.text.length, to - segStart));
    if (part.length > 0) sliced.push(Object.freeze({ text: part, style: seg.style }));
  }
  return sliced;
}

/**
 * Extracts both plain text and styled rich HTML from a frozen Select snapshot
 * range, reusing its captured per-cell theme colors and styles.
 */
export function extractFrozenRangeRichCopy(
  snapshot: FrozenTerminalSnapshot,
  first: FrozenTerminalPoint,
  second: FrozenTerminalPoint,
  theme: Readonly<Record<string, string | undefined>> = {},
): RichCopyPayload | undefined {
  const plain = serializeFrozenRange(snapshot, first, second).replace(/\r\n?/g, "\n");
  if (!plain) return undefined;
  const forward = first.row < second.row || (first.row === second.row && first.offset <= second.offset);
  const start = forward ? first : second;
  const end = forward ? second : first;
  if (start.row < 0 || end.row >= snapshot.lines.length) return undefined;

  const styledRows: StyledCopyRow[] = [];
  for (let rowIndex = start.row; rowIndex <= end.row; rowIndex += 1) {
    const row = snapshot.lines[rowIndex]!;
    const from = rowIndex === start.row ? Math.max(0, start.offset) : 0;
    const to = rowIndex === end.row ? Math.max(from, end.offset) : row.text.length;
    const segments = row.segments && row.segments.length > 0
      ? sliceRowSegments(row.segments, from, to)
      : [Object.freeze({ text: (row.copyText ?? row.text).slice(from, to), style: Object.freeze({}) })];
    styledRows.push(Object.freeze({
      isWrapped: rowIndex > start.row && row.isWrapped,
      segments,
    }));
  }

  const unwrapped = unwrapRichCopyWrappedLinks(styledRows, plain);
  const html = renderStyledRowsToHtml(unwrapped.rows, {
    fontFamily: snapshot.fontFamily,
    fontSizePixels: snapshot.fontSizePixels,
    background: theme.background,
    foreground: theme.foreground,
  });
  return Object.freeze({ plain: unwrapped.plain, html });
}
