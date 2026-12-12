/**
 * Mobile touch tap policy for resolving the competing intents on touchscreens:
 *  1. Opening links (URLs, OSC 8 links, file paths) reliably despite fingertip imprecision.
 *  2. Summoning the software keyboard only when tapping the active terminal input area
 *     (around the cursor or in the bottom prompt strip), not when tapping read-only output
 *     or scrollback history — while keeping a double-tap escape hatch on the live screen
 *     and preserving SGR mouse reporting for interactive TUIs.
 */

export type TouchSlopOffset = Readonly<{
  dx: number;
  dy: number;
}>;

export type TouchTapAnchor = Readonly<{
  x: number;
  y: number;
  at: number;
}>;

export type TouchRect = Readonly<{
  left: number;
  top: number;
  right: number;
  bottom: number;
}>;

export type TouchKeyboardTapInput = Readonly<{
  /** True when the tap originated from a touch pointer (not mouse/pen). */
  isTouchPointer: boolean;
  /** True when the software keyboard is currently open. */
  keyboardOpen: boolean;
  /** True when the terminal currently has active mouse reporting (X10/VT200/drag/any). */
  mouseTrackingActive: boolean;
  /** True when the tapped point maps to the live screen rather than scrollback history. */
  isLiveCell: boolean;
  /** Tap Y coordinate in viewport client pixels. */
  clientY: number;
  /** Top edge of the live terminal screen in client pixels. */
  liveTop: number;
  /** Bottom edge of the live terminal content in client pixels (clamped to screen bottom, not pulled up when scrolled). */
  liveBottom: number;
  /** Viewport height in client pixels (caps input-zone sizing on tall grids without shrinking when scrolled). */
  viewportHeight?: number;
  /** Rendered cell height in client pixels (including any local zoom). */
  cellHeight: number;
  /** Vertical center of the live terminal cursor row in client pixels, if available. */
  cursorClientY?: number;
  /** True when this tap completes a quick double-tap after a suppressed tap on the live screen. */
  isDoubleTap: boolean;
  /** True when a real user scroll occurred just before/during this tap (fling arrest). */
  recentScroll?: boolean;
}>;

export const TOUCH_DOUBLE_TAP_WINDOW_MS = 400;
export const TOUCH_DOUBLE_TAP_RADIUS_PX = 28;

/**
 * Returns the exact point followed by bounded cardinal fingertip hit-slop offsets.
 *
 * Vertical slop is strictly `< 0.5 * cellHeight` (capped at 7px) so a tap aimed at the
 * center of an adjacent plain row never gets stolen by a neighboring link row, while
 * taps landing on a link row's top/bottom margin still resolve the link.
 */
export function touchLinkSlopOffsets(
  cellWidth: number,
  cellHeight: number,
): readonly TouchSlopOffset[] {
  const safeH = Number.isFinite(cellHeight) && cellHeight > 0 ? cellHeight : 16;
  const safeW = Number.isFinite(cellWidth) && cellWidth > 0 ? cellWidth : 8;
  const dy = Math.min(7, Math.max(0, Math.floor(safeH * 0.38)));
  const dx = Math.min(10, Math.max(0, Math.round(safeW * 1.25)));
  const offsets: TouchSlopOffset[] = [Object.freeze({ dx: 0, dy: 0 })];
  if (dy > 0) {
    offsets.push(Object.freeze({ dx: 0, dy: -dy }), Object.freeze({ dx: 0, dy }));
  }
  if (dx > 0) {
    offsets.push(Object.freeze({ dx: -dx, dy: 0 }), Object.freeze({ dx, dy: 0 }));
  }
  return Object.freeze(offsets);
}

/** Euclidean distance from a point to an axis-aligned rectangle (0 when inside). */
export function pointToRectDistance(x: number, y: number, rect: TouchRect): number {
  const dx = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
  const dy = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
  return Math.hypot(dx, dy);
}

/** Returns true when (x, y, nowMs) falls within the double-tap escape window of prev. */
export function isDoubleTapWindow(
  prev: TouchTapAnchor | undefined,
  x: number,
  y: number,
  nowMs: number,
): boolean {
  if (!prev) return false;
  const dt = nowMs - prev.at;
  return (
    dt >= 0
    && dt <= TOUCH_DOUBLE_TAP_WINDOW_MS
    && Math.hypot(x - prev.x, y - prev.y) <= TOUCH_DOUBLE_TAP_RADIUS_PX
  );
}

/**
 * Decides whether a non-link single-finger touch tap on the terminal surface should
 * let native focus summon the software keyboard.
 */
export function shouldTouchTapSummonKeyboard(input: TouchKeyboardTapInput): boolean {
  if (!input.isTouchPointer) return true;
  if (input.keyboardOpen) return true;
  if (!input.isLiveCell) return false;
  if (input.mouseTrackingActive) return true;
  if (input.isDoubleTap) return true;
  if (input.recentScroll) return false;

  const screenHeight = Math.max(0, input.liveBottom - input.liveTop);
  const bandHeight = input.viewportHeight !== undefined && Number.isFinite(input.viewportHeight) && input.viewportHeight > 0
    ? (screenHeight > 0 ? Math.min(screenHeight, input.viewportHeight) : input.viewportHeight)
    : screenHeight;
  const cellH = Number.isFinite(input.cellHeight) && input.cellHeight > 0 ? input.cellHeight : 16;
  // Fail open if geometry is unavailable or the terminal surface itself is ultra-compact
  // (<= 5 rows), where essentially the whole live band is the prompt/input zone.
  if (bandHeight <= 0 || bandHeight <= cellH * 5) return true;

  const cursorBandHalf = Math.min(bandHeight * 0.25, Math.max(56, cellH * 3.5));
  if (
    input.cursorClientY !== undefined
    && Number.isFinite(input.cursorClientY)
    && Math.abs(input.clientY - input.cursorClientY) <= cursorBandHalf
  ) {
    return true;
  }

  const bottomStripHeight = Math.min(bandHeight * 0.38, Math.max(108, bandHeight * 0.28, cellH * 5));
  if (input.clientY >= input.liveBottom - bottomStripHeight) {
    return true;
  }

  return false;
}
