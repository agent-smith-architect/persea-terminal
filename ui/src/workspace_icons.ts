const SVG_NS = "http://www.w3.org/2000/svg";

export type WorkspaceFolderVariant = "closed" | "open" | "scratch";

const FOLDER_CLOSED_PATH = "M3 6.5C3 5.4 3.9 4.5 5 4.5h4.2c.6 0 1.2.3 1.6.8l1 1.2H19c1.1 0 2 .9 2 2v9c0 1.1-.9 2-2 2H5c-1.1 0-2-.9-2-2v-11Z";
const FOLDER_OPEN_PATH = "M3 18.5V6.5C3 5.4 3.9 4.5 5 4.5h4.2c.6 0 1.2.3 1.6.8l1 1.2H18c1.1 0 2 .9 2 2v2M4.5 19.5h14.1c.9 0 1.7-.6 1.9-1.5l1.3-5.2c.2-.9-.4-1.8-1.4-1.8H8.6c-.9 0-1.6.5-1.9 1.4l-1.8 5.4c-.3.9-.1 1.7-.4 1.7Z";
const DASHBOARD_PATH = "M3.5 3.5h7v8h-7z M14 3.5h6.5V8H14z M14 11.5h6.5v9H14z M3.5 15h7v5.5h-7z";
const FILES_TREE_PATH = "M9 5.5h11 M13 12h7 M13 18.5h7 M4.5 5.5v11a2 2 0 0 0 2 2H9 M4.5 10a2 2 0 0 0 2 2h2.5";
const NOTES_PATH = "M7 3.5h11A1.5 1.5 0 0 1 19.5 5v14a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 19V5A1.5 1.5 0 0 1 7 3.5z M3.5 8h4 M3.5 12h4 M3.5 16h4 M11.5 8.5H16 M11.5 12H16";
const FILE_DOC_PATH = "M6 3.5h8.5L19 8v12.5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-16a1 1 0 0 1 1-1z M14.5 3.5V8H19";
const CHEVRON_RIGHT_PATH = "M9 6l6 6-6 6";

function createStrokeIcon(
  pathD: string,
  baseClass: string,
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
  svg.setAttribute("class", className ? `${baseClass} ${className}` : baseClass);
  const path = doc.createElementNS(SVG_NS, "path");
  path.setAttribute("d", pathD);
  svg.append(path);
  return svg;
}

/**
 * Shared modern stroke-based folder icon for workspace/project identity across
 * the workspace top bar, workspace switcher dropdown, single-terminal switcher,
 * file explorer tree, and Dashboard Workspaces section.
 */
export function workspaceFolderIcon(
  variant: WorkspaceFolderVariant = "closed",
  className?: string,
  doc: Document = document,
): SVGSVGElement {
  const svg = createStrokeIcon(
    variant === "open" ? FOLDER_OPEN_PATH : FOLDER_CLOSED_PATH,
    "ws-folder-icon",
    className,
    doc,
  );
  svg.dataset.wsFolderVariant = variant;
  if (variant === "scratch") {
    svg.firstElementChild?.setAttribute("stroke-dasharray", "3.2 2.4");
  }
  return svg;
}

export function dashboardIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(DASHBOARD_PATH, "persea-ui-icon persea-ui-icon--dashboard", className, doc);
}

export function filesTreeIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(FILES_TREE_PATH, "persea-ui-icon persea-ui-icon--files", className, doc);
}

export function notesIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(NOTES_PATH, "persea-ui-icon persea-ui-icon--notes", className, doc);
}

export function fileDocIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(FILE_DOC_PATH, "persea-ui-icon persea-ui-icon--file", className, doc);
}

export function chevronIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(CHEVRON_RIGHT_PATH, "persea-ui-icon persea-ui-icon--chevron", className, doc);
}
