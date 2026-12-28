// Header menus open in the browser's top layer, above docked drawers.
//
// Quick Shell, Notes and Files are popovers, and no z-index reaches above the
// top layer, so a header menu has to join it while it is open. The element
// keeps its place in the document: outside-click checks, Escape handlers,
// focus order and theme variables work as they do for a positioned element.
// The popover is "manual" because every menu owns its own dismissal; the
// Agents menu closes its editor, then its filter, and only then itself.
//
// The stylesheet stays the only source of position. An empty, invisible copy
// of the element is laid out where the CSS puts it and measured, then the
// result is kept inside the visible viewport and pinned on the real element.
// Without popover support the element simply keeps that CSS position.

const VIEWPORT_MARGIN_PX = 8;
const MIN_MENU_HEIGHT_PX = 160;
const UNBOUNDED_PROBE_PX = 100_000;
const PINNED_PROPERTIES = ["position", "top", "right", "bottom", "left", "margin", "width", "max-height"] as const;

export type HeaderMenuLayerOptions = Readonly<{
  /** The edge that stays put while content changes. "bottom" is for a bottom sheet. */
  edge?: "top" | "bottom";
  /** The content sets the width, so only the position is pinned. */
  fitContent?: boolean;
}>;

type OpenMenu = Readonly<{ place(): void; release(): void }>;

const openMenus = new WeakMap<HTMLElement, OpenMenu>();

function inTopLayer(menu: HTMLElement): boolean {
  try { return menu.matches(":popover-open"); } catch { return false; }
}

// The rectangle the stylesheet gives this menu. The probe's height is far
// taller than any menu, so its measured height is the CSS max-height.
function measureStyledRect(menu: HTMLElement): DOMRect {
  const probe = menu.ownerDocument.createElement(menu.tagName);
  for (const { name, value } of Array.from(menu.attributes)) {
    if (name === "id" || name === "style" || name === "popover" || name === "data-header-menu-layer") continue;
    probe.setAttribute(name, value);
  }
  probe.inert = true;
  probe.setAttribute("aria-hidden", "true");
  probe.style.visibility = "hidden";
  probe.style.height = `${UNBOUNDED_PROBE_PX}px`;
  menu.after(probe);
  try {
    return probe.getBoundingClientRect();
  } finally {
    probe.remove();
  }
}

function placeMenu(menu: HTMLElement, options: HeaderMenuLayerOptions): void {
  const win = menu.ownerDocument.defaultView;
  if (!win) return;
  const rect = measureStyledRect(menu);
  const layoutWidth = menu.ownerDocument.documentElement.clientWidth;
  // A software keyboard shrinks the visual viewport. Pinch zoom shrinks it too,
  // but then the operator pans around a page whose layout has not changed.
  const viewport = win.visualViewport;
  const useVisual = viewport !== null && viewport !== undefined && Math.abs(viewport.scale - 1) < 0.01;
  const visibleTop = useVisual ? viewport.offsetTop : 0;
  const visibleBottom = useVisual ? viewport.offsetTop + viewport.height : win.innerHeight;

  const style = menu.style;
  style.position = "fixed";
  style.right = "auto";
  style.margin = "0";

  const measuredWidth = options.fitContent ? menu.offsetWidth : rect.width;
  // Keep the stylesheet's own insets whenever they fit.
  const overflowsX = rect.left < 0 || rect.left + measuredWidth > layoutWidth;
  const marginX = overflowsX ? VIEWPORT_MARGIN_PX : 0;
  const width = Math.min(measuredWidth, layoutWidth - 2 * marginX);
  style.left = `${Math.max(marginX, Math.min(rect.left, layoutWidth - marginX - width))}px`;
  if (!options.fitContent) style.width = `${width}px`;

  if (options.edge === "bottom") {
    const bottom = Math.min(rect.bottom, visibleBottom);
    style.maxHeight = `${Math.max(0, Math.min(rect.height, bottom - visibleTop))}px`;
    style.top = "auto";
    style.bottom = `${win.innerHeight - bottom}px`;
    // innerHeight is not the containing block's height in every browser while
    // a keyboard or a collapsing address bar is on screen.
    const drift = menu.getBoundingClientRect().bottom - bottom;
    if (Math.abs(drift) > 0.5) style.bottom = `${win.innerHeight - bottom + drift}px`;
    return;
  }
  const lowest = visibleBottom - VIEWPORT_MARGIN_PX;
  const minHeight = Math.min(rect.height, MIN_MENU_HEIGHT_PX);
  const top = Math.max(visibleTop, Math.min(rect.top, lowest - minHeight));
  style.bottom = "auto";
  style.top = `${top}px`;
  style.maxHeight = `${Math.max(minHeight, Math.min(rect.height, lowest - top))}px`;
}

/** Shows a header menu above every drawer. Calling it again only repositions the menu. */
export function showHeaderMenu(menu: HTMLElement, options: HeaderMenuLayerOptions = {}): void {
  menu.hidden = false;
  const open = openMenus.get(menu);
  if (open) { open.place(); return; }
  const win = menu.ownerDocument.defaultView;
  if (!win || !menu.isConnected || typeof menu.showPopover !== "function") return;
  menu.setAttribute("popover", "manual");
  try {
    menu.showPopover();
  } catch {
    menu.removeAttribute("popover");
    return;
  }
  menu.setAttribute("data-header-menu-layer", "");

  const place = (): void => {
    if (!menu.isConnected) { release(); return; }
    // Moving a menu's ancestors in the document drops it from the top layer.
    if (!inTopLayer(menu)) {
      try { menu.showPopover(); } catch { return; }
    }
    placeMenu(menu, options);
  };
  const container = menu.parentElement;
  const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(place);
  if (container) observer?.observe(container);
  win.addEventListener("resize", place);
  win.visualViewport?.addEventListener("resize", place);
  win.visualViewport?.addEventListener("scroll", place);
  const release = (): void => {
    openMenus.delete(menu);
    observer?.disconnect();
    win.removeEventListener("resize", place);
    win.visualViewport?.removeEventListener("resize", place);
    win.visualViewport?.removeEventListener("scroll", place);
  };
  openMenus.set(menu, Object.freeze({ place, release }));
  placeMenu(menu, options);
}

export function hideHeaderMenu(menu: HTMLElement): void {
  menu.hidden = true;
  const open = openMenus.get(menu);
  if (!open) return;
  open.release();
  if (inTopLayer(menu)) menu.hidePopover();
  menu.removeAttribute("popover");
  menu.removeAttribute("data-header-menu-layer");
  for (const property of PINNED_PROPERTIES) menu.style.removeProperty(property);
  if (menu.getAttribute("style") === "") menu.removeAttribute("style");
}

/** Puts an open menu back above a drawer that has opened since. */
export function raiseHeaderMenu(menu: HTMLElement): void {
  if (!openMenus.has(menu) || !inTopLayer(menu)) return;
  menu.hidePopover();
  menu.showPopover();
}
