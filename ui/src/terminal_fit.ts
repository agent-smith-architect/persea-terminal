// Pure terminal grid-fit and horizontal-padding geometry shared by live
// UnifiedTerminalPage panes and sleeping workspace pane snapshots.

import type { ResolvedTerminalFont, TerminalFontFit } from "./terminal_font_preferences";
import { createXtermGridProbe } from "./terminal_typography";

export type HorizontalGridLayout = Readonly<{
  padX: number;
  hostWidth: number;
  overflows: boolean;
}>;

/**
 * Computes horizontal padding and host width so content that fits inside the
 * viewport's inner width never triggers a phantom horizontal scrollbar from
 * fixed side padding or subpixel viewport rounding.
 */
export function computeHorizontalGridLayout(params: Readonly<{
  contentWidth: number;
  viewportInnerWidth: number;
  basePadX: number;
}>): HorizontalGridLayout {
  const safeBasePad = Number.isFinite(params.basePadX) && params.basePadX > 0 ? Math.round(params.basePadX) : 0;
  const rawContent = Number.isFinite(params.contentWidth) && params.contentWidth > 0 ? params.contentWidth : 0;
  const rawInner = Number.isFinite(params.viewportInnerWidth) && params.viewportInnerWidth > 0 ? params.viewportInnerWidth : 0;
  const ceilContent = rawContent > 0 ? Math.ceil(rawContent) : 0;
  // Subpixel quantization epsilon absorbs CSS zoom LayoutUnit (1/64px) rounding
  // (e.g. 592.890625 / 1.1 = 538.9915 for a 539px extent) without masking genuine
  // >= 0.1px horizontal content overflow.
  const SUBPIXEL_EPS = 0.05;
  const inner = rawInner > 0 ? Math.floor(rawInner + SUBPIXEL_EPS) : 0;
  if (inner <= 0 || ceilContent <= 0) {
    return Object.freeze({
      padX: safeBasePad,
      hostWidth: ceilContent + 2 * safeBasePad,
      overflows: false,
    });
  }
  if (rawContent <= rawInner + SUBPIXEL_EPS) {
    const fitContent = Math.min(inner, ceilContent);
    const slack = inner - fitContent;
    const padX = Math.min(safeBasePad, Math.floor(slack / 2));
    return Object.freeze({
      padX,
      hostWidth: fitContent + 2 * padX,
      overflows: false,
    });
  }
  return Object.freeze({
    padX: safeBasePad,
    hostWidth: ceilContent + 2 * safeBasePad,
    overflows: true,
  });
}

export type FittedPaneTypography = Readonly<{
  fontSizePx: number;
  rowHeightPx: number;
  gridWidthPx: number;
  padX: number;
  padY: number;
}>;

/**
 * Computes the exact xterm-matching font size, row pitch, and padding for a
 * pane grid (`cols × rows`) inside a container box, honoring both explicit px
 * overrides and `"both" | "width" | "height"` fit modes without touching xterm.
 */
export function resolveFittedPaneTypography(params: Readonly<{
  containerWidth: number;
  containerHeight: number;
  cols: number;
  rows: number;
  fontFamily: string;
  fontMode: ResolvedTerminalFont;
  basePadX?: number;
  basePadY?: number;
}>): FittedPaneTypography {
  const basePadX = params.basePadX ?? 8;
  const basePadY = params.basePadY ?? 8;
  const cols = Math.max(1, Math.round(params.cols));
  const rows = Math.max(1, Math.round(params.rows));
  // Host any DOM fallback span on document.body (never inside a workspace cell).
  const probe = createXtermGridProbe({
    fontFamily: params.fontFamily,
    cols,
    rows,
    letterSpacing: 0,
    lineHeight: 1,
    host: typeof document !== "undefined" ? document.body : undefined,
  });

  try {
    let fontSizePx: number;
    let measured: Readonly<{ width: number; height: number; cellHeight: number }> | undefined;

    if (params.fontMode.kind === "px") {
      fontSizePx = params.fontMode.px;
      measured = probe.measure(fontSizePx);
    } else {
      const fit: TerminalFontFit = params.fontMode.fit;
      const availW = Math.max(1, params.containerWidth - basePadX * 2);
      const availH = Math.max(1, params.containerHeight - basePadY * 2);
      const fitsAxes = (w: number, h: number): boolean => {
        const fitsWidth = Math.ceil(w) <= availW;
        const fitsHeight = h <= availH;
        return fit === "width" ? fitsWidth : fit === "height" ? fitsHeight : (fitsWidth && fitsHeight);
      };
      let lo = 900;
      let hi = 2400;
      let best = 900;
      let bestDim: Readonly<{ width: number; height: number; cellHeight: number }> | undefined;
      let valid = true;
      while (lo <= hi) {
        const candidate = Math.floor((lo + hi) / 2);
        const dim = probe.measure(candidate / 100);
        if (!dim) {
          valid = false;
          break;
        }
        if (fitsAxes(dim.width, dim.height)) {
          best = candidate;
          bestDim = dim;
          lo = candidate + 1;
        } else {
          hi = candidate - 1;
        }
      }
      fontSizePx = valid ? best / 100 : 14;
      measured = valid ? (bestDim ?? probe.measure(fontSizePx)) : undefined;
    }

    const rowHeightPx = measured?.cellHeight ?? Math.ceil(fontSizePx * 1.32);
    const contentWidth = measured?.width ?? Math.ceil(fontSizePx * 0.6 * cols);
    const horizontal = computeHorizontalGridLayout({
      contentWidth,
      viewportInnerWidth: params.containerWidth,
      basePadX,
    });
    return Object.freeze({
      fontSizePx,
      rowHeightPx,
      gridWidthPx: Math.ceil(contentWidth),
      padX: horizontal.padX,
      padY: basePadY,
    });
  } finally {
    probe.dispose();
  }
}
