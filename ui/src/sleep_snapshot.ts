// Unified theme-independent sleeping-pane snapshot model.
//
// Both capture paths produce one SleepSnapshotFrame representation:
//   - Path A: live xterm buffer capture taken immediately before sleep (zero
//     network round trip, zero visual jump, exact font/padding/scroll).
//   - Path B: broker /api/session-previews capture on cold reload, manual ↻,
//     or 5-minute passive refresh.
//
// Colors are stored as theme-independent palette indices (0..255) or 24-bit
// RGB tuples so live theme switches repaint sleeping panes without refetching.

import { previewRuns, type SessionPreview } from "./terminal_preview";

export type SleepColor =
  | Readonly<{ kind: "default" }>
  | Readonly<{ kind: "palette"; index: number }>
  | Readonly<{ kind: "rgb"; r: number; g: number; b: number }>;

export const SLEEP_DEFAULT_COLOR: SleepColor = Object.freeze({ kind: "default" });

export type SleepRun = Readonly<{
  text: string;
  fg: SleepColor;
  bg: SleepColor;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  inverse?: boolean;
  strike?: boolean;
  concealed?: boolean;
}>;

export type SleepExactTypography = Readonly<{
  fontSizePx: number;
  rowHeightPx: number;
  gridWidthPx: number;
  padX: number;
  padY: number;
}>;

export type SleepInitialScroll = Readonly<{
  following: boolean;
  scrollTopRow: number;
}>;

export type SleepSnapshotFrame = Readonly<{
  source: "live" | "preview";
  cols: number;
  rows: number;
  lines: readonly (readonly SleepRun[])[];
  capturedAt: number;
  truncated: boolean;
  exactTypography?: SleepExactTypography;
  initialScroll?: SleepInitialScroll;
}>;

export function sleepColorEqual(a: SleepColor, b: SleepColor): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "palette" && b.kind === "palette") return a.index === b.index;
  if (a.kind === "rgb" && b.kind === "rgb") return a.r === b.r && a.g === b.g && a.b === b.b;
  return true;
}

export function sleepRunStyleEqual(a: SleepRun, b: SleepRun): boolean {
  return sleepColorEqual(a.fg, b.fg)
    && sleepColorEqual(a.bg, b.bg)
    && Boolean(a.bold) === Boolean(b.bold)
    && Boolean(a.dim) === Boolean(b.dim)
    && Boolean(a.italic) === Boolean(b.italic)
    && Boolean(a.underline) === Boolean(b.underline)
    && Boolean(a.inverse) === Boolean(b.inverse)
    && Boolean(a.strike) === Boolean(b.strike)
    && Boolean(a.concealed) === Boolean(b.concealed);
}

function previewColorToSleepColor(color: number | readonly [number, number, number] | undefined): SleepColor {
  if (color === undefined) return SLEEP_DEFAULT_COLOR;
  if (typeof color === "number") {
    const idx = Math.max(0, Math.min(255, Math.round(color)));
    return Object.freeze({ kind: "palette", index: idx });
  }
  return Object.freeze({
    kind: "rgb",
    r: Math.max(0, Math.min(255, Math.round(color[0]))),
    g: Math.max(0, Math.min(255, Math.round(color[1]))),
    b: Math.max(0, Math.min(255, Math.round(color[2]))),
  });
}

function rowHasVisibleContent(row: readonly SleepRun[]): boolean {
  for (const run of row) {
    if (run.bg.kind !== "default" || run.inverse) return true;
    if (run.text.trim() !== "") return true;
  }
  return false;
}

const previewFrameCache = new WeakMap<SessionPreview, SleepSnapshotFrame>();

/**
 * Converts a broker SessionPreview into a theme-independent SleepSnapshotFrame,
 * preserving full 16/256/24-bit ANSI colors, emphasis, and painted empty rows.
 */
export function sleepFrameFromPreview(preview: SessionPreview): SleepSnapshotFrame {
  const cached = previewFrameCache.get(preview);
  if (cached) return cached;
  let lines: SleepRun[][] = [[]];
  try {
    const runs = previewRuns(preview.ansiRows);
    if (runs.map((r) => r.text).join("") !== preview.rows.join("\n")) {
      throw new Error("Preview representations differ");
    }
    for (const run of runs) {
      const fg = previewColorToSleepColor(run.style.foreground);
      const bg = previewColorToSleepColor(run.style.background);
      const parts = run.text.split("\n");
      for (let i = 0; i < parts.length; i += 1) {
        if (i > 0) lines.push([]);
        const part = parts[i]!;
        if (part.length === 0) continue;
        lines[lines.length - 1]!.push(Object.freeze({
          text: part,
          fg,
          bg,
          ...(run.style.bold ? { bold: true } : {}),
          ...(run.style.dim ? { dim: true } : {}),
          ...(run.style.italic ? { italic: true } : {}),
          ...(run.style.underline ? { underline: true } : {}),
          ...(run.style.inverse ? { inverse: true } : {}),
          ...(run.style.strike ? { strike: true } : {}),
          ...(run.style.concealed ? { concealed: true } : {}),
        }));
      }
    }
  } catch {
    lines = preview.rows.map((row) => {
      const clean = row.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
      return clean.length > 0 ? [Object.freeze({ text: clean, fg: SLEEP_DEFAULT_COLOR, bg: SLEEP_DEFAULT_COLOR })] : [];
    });
  }

  let end = lines.length;
  while (end > 1 && !rowHasVisibleContent(lines[end - 1]!)) {
    end -= 1;
  }
  const trimmed = lines.slice(0, end).map((row) => Object.freeze(row));

  const frame: SleepSnapshotFrame = Object.freeze({
    source: "preview",
    cols: Math.max(1, preview.width),
    rows: Math.max(1, preview.height),
    lines: Object.freeze(trimmed),
    capturedAt: preview.capturedAt,
    truncated: preview.truncated,
  });
  previewFrameCache.set(preview, frame);
  return frame;
}

function byteHex(n: number): string {
  return Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
}

export function palette256ToHex(index: number): string {
  const idx = Math.max(16, Math.min(255, Math.round(index)));
  if (idx >= 232) {
    const gray = 8 + (idx - 232) * 10;
    const h = byteHex(gray);
    return `${h}${h}${h}`;
  }
  const n = idx - 16;
  const channel = (level: number): number => (level === 0 ? 0 : 55 + 40 * level);
  const r = channel(Math.floor(n / 36));
  const g = channel(Math.floor(n / 6) % 6);
  const b = channel(n % 6);
  return `${byteHex(r)}${byteHex(g)}${byteHex(b)}`;
}

export function rgbToHex(r: number, g: number, b: number): string {
  return `${byteHex(r)}${byteHex(g)}${byteHex(b)}`;
}

/**
 * Quantizes an arbitrary RGB tuple to its nearest xterm 256-color (16..255)
 * hex string. Used only if a pathological terminal frame exceeds the dynamic
 * color rule cap.
 */
export function quantizeRgbTo256Hex(r: number, g: number, b: number): string {
  const clamp = (v: number): number => Math.max(0, Math.min(255, Math.round(v)));
  const cr = clamp(r);
  const cg = clamp(g);
  const cb = clamp(b);
  const cubeLevel = (v: number): number => (v < 48 ? 0 : v < 115 ? 1 : Math.min(5, Math.floor((v - 35) / 40)));
  const rIdx = cubeLevel(cr);
  const gIdx = cubeLevel(cg);
  const bIdx = cubeLevel(cb);
  const cubeVal = (l: number): number => (l === 0 ? 0 : 55 + 40 * l);
  const cubeDist = (cr - cubeVal(rIdx)) ** 2 + (cg - cubeVal(gIdx)) ** 2 + (cb - cubeVal(bIdx)) ** 2;

  const avg = (cr + cg + cb) / 3;
  const grayIdx = Math.max(0, Math.min(23, Math.round((avg - 8) / 10)));
  const grayVal = 8 + grayIdx * 10;
  const grayDist = (cr - grayVal) ** 2 + (cg - grayVal) ** 2 + (cb - grayVal) ** 2;

  return palette256ToHex(grayDist < cubeDist ? 232 + grayIdx : 16 + rIdx * 36 + gIdx * 6 + bIdx);
}
