// Where a dragged pane lands on the pane under the pointer: an edge or the
// center. Pure, and shared by workspace panes and Quick Shell panes.
import type { DockZone } from "./workspace_model";

export const DOCK_EDGE_BAND = 0.25;
/** A press that moves less than this stays a click. */
export const PANE_DRAG_THRESHOLD_PX = 6;

export type DockRect = Readonly<{ left: number; top: number; width: number; height: number }>;

/** The zone under a point, or undefined outside of the pane. */
export function dockZoneAt(rect: DockRect, x: number, y: number): DockZone | undefined {
  if (rect.width <= 0 || rect.height <= 0) return undefined;
  if (x < rect.left || x > rect.left + rect.width || y < rect.top || y > rect.top + rect.height) return undefined;
  const rx = (x - rect.left) / rect.width;
  const ry = (y - rect.top) / rect.height;
  const distances: ReadonlyArray<Readonly<{ zone: DockZone; dist: number }>> = [
    { zone: "left", dist: rx },
    { zone: "right", dist: 1 - rx },
    { zone: "top", dist: ry },
    { zone: "bottom", dist: 1 - ry },
  ];
  const nearest = distances.reduce((best, candidate) => (candidate.dist < best.dist ? candidate : best));
  return nearest.dist >= DOCK_EDGE_BAND ? "center" : nearest.zone;
}

/** Like legalDockZoneAt, but an edge without room says so. Another edge in reach takes the pane instead, never the center. */
export function dockTargetAt(rect: DockRect, x: number, y: number, legal: (zone: DockZone) => boolean): Readonly<{ zone: DockZone; legal: boolean }> | undefined {
  const zone = dockZoneAt(rect, x, y);
  if (zone === undefined) return undefined;
  if (zone === "center" || legal(zone)) return { zone, legal: legal(zone) };
  const across = zone === "left" || zone === "right" ? (y - rect.top) / rect.height : (x - rect.left) / rect.width;
  const other: DockZone | undefined = zone === "left" || zone === "right"
    ? (across < DOCK_EDGE_BAND ? "top" : across > 1 - DOCK_EDGE_BAND ? "bottom" : undefined)
    : (across < DOCK_EDGE_BAND ? "left" : across > 1 - DOCK_EDGE_BAND ? "right" : undefined);
  return other && legal(other) ? { zone: other, legal: true } : { zone, legal: false };
}

/** An edge that cannot take the pane gives way to the center. */
export function legalDockZoneAt(rect: DockRect, x: number, y: number, legal: (zone: DockZone) => boolean): DockZone | undefined {
  const zone = dockZoneAt(rect, x, y);
  if (zone === undefined || legal(zone)) return zone;
  return zone !== "center" && legal("center") ? "center" : undefined;
}
