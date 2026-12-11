const SVG_NS = "http://www.w3.org/2000/svg";

export type WorkspaceFolderVariant = "closed" | "open" | "scratch";

const FOLDER_CLOSED_PATH = "M3 6.5C3 5.4 3.9 4.5 5 4.5h4.2c.6 0 1.2.3 1.6.8l1 1.2H19c1.1 0 2 .9 2 2v9c0 1.1-.9 2-2 2H5c-1.1 0-2-.9-2-2v-11Z";
const FOLDER_OPEN_PATH = "M3 18.5V6.5C3 5.4 3.9 4.5 5 4.5h4.2c.6 0 1.2.3 1.6.8l1 1.2H18c1.1 0 2 .9 2 2v2M4.5 19.5h14.1c.9 0 1.7-.6 1.9-1.5l1.3-5.2c.2-.9-.4-1.8-1.4-1.8H8.6c-.9 0-1.6.5-1.9 1.4l-1.8 5.4c-.3.9-.1 1.7-.4 1.7Z";

/**
 * Shared modern stroke-based folder icon for workspace/project identity across
 * the workspace top bar, workspace switcher dropdown, single-terminal switcher,
 * and Dashboard Workspaces section.
 */
export function workspaceFolderIcon(
  variant: WorkspaceFolderVariant = "closed",
  className?: string,
  doc: Document = document,
): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("class", className ? `ws-folder-icon ${className}` : "ws-folder-icon");
  svg.dataset.wsFolderVariant = variant;

  const path = doc.createElementNS(SVG_NS, "path");
  path.setAttribute("d", variant === "open" ? FOLDER_OPEN_PATH : FOLDER_CLOSED_PATH);
  if (variant === "scratch") {
    path.setAttribute("stroke-dasharray", "3.2 2.4");
  }
  svg.append(path);
  return svg;
}
