export type HorizontalSide = "left" | "right";

export type HorizontalRect = Readonly<{
  left: number;
  width: number;
}>;

/** Minimum fraction-of-pane advantage (25 percentage points) required to switch sides. */
export const SHIFT_ADVANTAGE_THRESHOLD = 0.25;

/**
 * Fraction in [0, 1] of `pane.width` obscured by a panel of `panelWidthPx`
 * docked on `side` of a viewport with width `viewportWidth`.
 */
export function hiddenShare(
  pane: HorizontalRect,
  panelWidthPx: number,
  viewportWidth: number,
  side: HorizontalSide,
): number {
  if (
    !Number.isFinite(pane.left) ||
    !Number.isFinite(pane.width) ||
    !Number.isFinite(panelWidthPx) ||
    !Number.isFinite(viewportWidth) ||
    pane.width <= 0 ||
    viewportWidth <= 0 ||
    panelWidthPx <= 0
  ) {
    return 0;
  }
  const paneStart = pane.left;
  const paneEnd = pane.left + pane.width;
  const panelStart = side === "left" ? 0 : Math.max(0, viewportWidth - panelWidthPx);
  const panelEnd = side === "left" ? Math.min(viewportWidth, panelWidthPx) : viewportWidth;
  const overlap = Math.max(0, Math.min(paneEnd, panelEnd) - Math.max(paneStart, panelStart));
  return Math.min(1, overlap / pane.width);
}

/**
 * Estimates a CSS-clamped side panel width in pixels matching
 * `min-width: <minPx>; width: <pct>vw; max-width: <maxVwRatio * 100>vw`.
 */
export function estimatePanelWidthPx(
  pct: number,
  minPx: number,
  maxVwRatio: number,
  viewportWidth: number,
): number {
  if (!(viewportWidth > 0) || !Number.isFinite(pct) || !Number.isFinite(minPx) || !Number.isFinite(maxVwRatio)) {
    return 0;
  }
  return Math.min(viewportWidth * maxVwRatio, Math.max(minPx, (pct / 100) * viewportWidth));
}

/**
 * Returns the side that hides at least `SHIFT_ADVANTAGE_THRESHOLD` less of `pane`
 * than the opposite side, or `undefined` when neither side has a clear advantage.
 */
export function sideAvoiding(
  pane: HorizontalRect,
  panelWidthPx: number,
  viewportWidth: number,
): HorizontalSide | undefined {
  if (
    !Number.isFinite(pane.left) ||
    !Number.isFinite(pane.width) ||
    !Number.isFinite(panelWidthPx) ||
    !Number.isFinite(viewportWidth) ||
    viewportWidth <= 0 ||
    pane.width <= 0 ||
    panelWidthPx <= 0 ||
    panelWidthPx >= viewportWidth * 0.85
  ) {
    return undefined;
  }
  const hLeft = hiddenShare(pane, panelWidthPx, viewportWidth, "left");
  const hRight = hiddenShare(pane, panelWidthPx, viewportWidth, "right");
  if (hRight - hLeft >= SHIFT_ADVANTAGE_THRESHOLD) return "left";
  if (hLeft - hRight >= SHIFT_ADVANTAGE_THRESHOLD) return "right";
  return undefined;
}

/**
 * Chooses the initial dock side when opening a side panel:
 * 1. Avoid the target pane if one side clearly hides less of it.
 * 2. Take the free side if exactly one side is already occupied.
 * 3. Place opposite a meaningfully off-center pointer anchor (>= 5% from center).
 * 4. Fall back to `homeSide`.
 */
export function placeOnOpen(
  opts: Readonly<{
    pane?: HorizontalRect;
    panelWidthPx: number;
    viewportWidth: number;
    occupiedSides?: ReadonlySet<HorizontalSide>;
    anchorClientX?: number;
    homeSide: HorizontalSide;
  }>,
): HorizontalSide {
  if (opts.pane) {
    const avoided = sideAvoiding(opts.pane, opts.panelWidthPx, opts.viewportWidth);
    if (avoided) return avoided;
  }
  if (opts.occupiedSides) {
    const leftOccupied = opts.occupiedSides.has("left");
    const rightOccupied = opts.occupiedSides.has("right");
    if (leftOccupied !== rightOccupied) return leftOccupied ? "right" : "left";
  }
  if (
    typeof opts.anchorClientX === "number" &&
    Number.isFinite(opts.anchorClientX) &&
    opts.viewportWidth > 0 &&
    Math.abs(opts.anchorClientX - opts.viewportWidth / 2) >= opts.viewportWidth * 0.05
  ) {
    return opts.anchorClientX < opts.viewportWidth / 2 ? "right" : "left";
  }
  return opts.homeSide;
}

export type SidePanelAdapter = Readonly<{
  id: string;
  isOpen(): boolean;
  side(): HorizontalSide | undefined;
  moveTo(side: HorizontalSide): void;
  dismiss(): void;
}>;

/**
 * Resolves side conflicts when `moverId` opens onto or moves to `targetSide`.
 * Panels returning `side() === undefined` (e.g. bottom/top/phone Quick Shell) are ignored.
 */
export function claimSide(
  panels: readonly SidePanelAdapter[],
  moverId: string,
  targetSide: HorizontalSide,
  mode: "open" | "move",
): void {
  const siblings = panels.filter((p) => p.id !== moverId && p.isOpen() && p.side() === targetSide);
  if (siblings.length === 0) return;
  if (mode === "open") {
    for (const sibling of siblings) sibling.dismiss();
    return;
  }
  const otherSide: HorizontalSide = targetSide === "left" ? "right" : "left";
  const otherOccupied = panels.some((p) => p.id !== moverId && p.isOpen() && p.side() === otherSide);
  if (!otherOccupied && siblings.length === 1) {
    siblings[0].moveTo(otherSide);
    return;
  }
  for (const sibling of siblings) sibling.dismiss();
}

/**
 * Auto-shifts the sole open side panel to avoid `pane` when warranted.
 * Returns `undefined` when zero or multiple side panels are open.
 */
export function chooseAutoShift(
  panels: readonly SidePanelAdapter[],
  pane: HorizontalRect,
  viewportWidth: number,
  getPanelWidthPx: (panel: SidePanelAdapter) => number,
): Readonly<{ panel: SidePanelAdapter; side: HorizontalSide }> | undefined {
  const openSidePanels = panels.filter((p) => p.isOpen() && p.side() !== undefined);
  if (openSidePanels.length !== 1) return undefined;
  const onlyPanel = openSidePanels[0];
  const target = sideAvoiding(pane, getPanelWidthPx(onlyPanel), viewportWidth);
  if (target && target !== onlyPanel.side()) return { panel: onlyPanel, side: target };
  return undefined;
}
