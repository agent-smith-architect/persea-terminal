const SVG_NS = "http://www.w3.org/2000/svg";

export type WorkspaceFolderVariant = "closed" | "open" | "scratch";

const FOLDER_CLOSED_PATH = "M3 6.5C3 5.4 3.9 4.5 5 4.5h4.2c.6 0 1.2.3 1.6.8l1 1.2H19c1.1 0 2 .9 2 2v9c0 1.1-.9 2-2 2H5c-1.1 0-2-.9-2-2v-11Z";
const FOLDER_OPEN_PATH = "M3 18.5V6.5C3 5.4 3.9 4.5 5 4.5h4.2c.6 0 1.2.3 1.6.8l1 1.2H18c1.1 0 2 .9 2 2v2M4.5 19.5h14.1c.9 0 1.7-.6 1.9-1.5l1.3-5.2c.2-.9-.4-1.8-1.4-1.8H8.6c-.9 0-1.6.5-1.9 1.4l-1.8 5.4c-.3.9-.1 1.7-.4 1.7Z";
const DASHBOARD_PATH = "M3.5 3.5h7v8h-7z M14 3.5h6.5V8H14z M14 11.5h6.5v9H14z M3.5 15h7v5.5h-7z";
const FILES_TREE_PATH = "M9 5.5h11 M13 12h7 M13 18.5h7 M4.5 5.5v11a2 2 0 0 0 2 2H9 M4.5 10a2 2 0 0 0 2 2h2.5";
const NOTES_PATH = "M7 3.5h11A1.5 1.5 0 0 1 19.5 5v14a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 19V5A1.5 1.5 0 0 1 7 3.5z M3.5 8h4 M3.5 12h4 M3.5 16h4 M11.5 8.5H16 M11.5 12H16";
const FILE_DOC_PATH = "M6 3.5h8.5L19 8v12.5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-16a1 1 0 0 1 1-1z M14.5 3.5V8H19";
const CHEVRON_RIGHT_PATH = "M9 6l6 6-6 6";
const CHEVRON_DOWN_PATH = "M7 10l5 5 5-5";
const SHELL_PATH = "M5 7l4.5 5L5 17 M12 17h7";
const AGENTS_PATH = "M7 8.5h10a2.5 2.5 0 0 1 2.5 2.5v5.5a2.5 2.5 0 0 1-2.5 2.5H7a2.5 2.5 0 0 1-2.5-2.5V11A2.5 2.5 0 0 1 7 8.5z M12 8.5V5 M10 5h4 M9.5 12.75v1.5 M14.5 12.75v1.5";
const COPY_PATH = "M9 9.5h9a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H9A1.5 1.5 0 0 1 7.5 19v-8A1.5 1.5 0 0 1 9 9.5z M16.5 9.5V6A1.5 1.5 0 0 0 15 4.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h1.5";
const INSERT_PATH = "M9 10l-4 4 4 4 M5 14h9a5 5 0 0 0 5-5V5";
const REFRESH_PATH = "M20 11a8 8 0 0 0-14.5-4.5L4 8 M4 4v4h4 M4 13a8 8 0 0 0 14.5 4.5L20 16 M20 20v-4h-4";
const CLOSE_PATH = "M6 6l12 12 M18 6L6 18";
const STAR_PATH = "M12 3.8l2.55 5.17 5.7.83-4.12 4.02.97 5.68L12 16.82 6.9 19.5l.97-5.68-4.12-4.02 5.7-.83L12 3.8z";
const SORT_PATH = "M8 6v12 M4.5 9.5L8 6l3.5 3.5 M16 18V6 M12.5 14.5L16 18l3.5-3.5";
const SPLIT_RIGHT_PATH = "M4.5 5.5h15a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1z M12 5.5v13";
const SPLIT_BELOW_PATH = "M4.5 5.5h15a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1z M3.5 12h17";
const OPEN_AS_TAB_PATH = "M4.5 5.5h15a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1z M3.5 9.5h17 M11 5.5v4 M12 12v4 M10 14h4";
const PREVIEW_EYE_PATH = "M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z M12 14.8a2.8 2.8 0 1 0 0-5.6 2.8 2.8 0 0 0 0 5.6z";
const MOON_PATH = "M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z";
const CHECK_PATH = "M5.5 12.5l4.2 4.2L18.5 7.5";
const EXTERNAL_LINK_PATH = "M14 4.5h5.5V10 M10.5 13.5l9-9 M18.5 13.5v4.5a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 18V7A1.5 1.5 0 0 1 6 5.5h4.5";
const ARROW_RIGHT_PATH = "M5 12h14 M13 6l6 6-6 6";
const EDIT_PENCIL_PATH = "M16.5 4.5l3 3L8 19l-4 1 1-4L16.5 4.5z";
const KEEP_PIN_PATH = "M9 4h6 M10 4l-.5 6L6.5 13v2h11v-2l-3-3L14 4 M12 15v5.5";
const MORE_DOTS_PATH = "M6 12h.01 M12 12h.01 M18 12h.01";
const FORK_BRANCH_PATH = "M7 5a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M17 5a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M7 15a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M7 9v6 M17 9v1a3 3 0 0 1-3 3H7";
const SPAWN_ARROW_PATH = "M6 5v7a3 3 0 0 0 3 3h9 M14 11l4 4-4 4";
const CONTINUATION_PATH = "M19 11a7 7 0 0 0-12.5-4L5 8.5 M5 4.5v4h4 M5 13a7 7 0 0 0 12.5 4L19 15.5 M19 19.5v-4h-4";
const LIST_VIEW_PATH = "M8 6h12 M8 12h12 M8 18h12 M4 6h.01 M4 12h.01 M4 18h.01";
const LINEAGE_VIEW_PATH = "M6 5v14 M6 9h5 M6 16h5 M11 7.5h7v3h-7z M11 14.5h7v3h-7z";
const KEYBOARD_PATH = "M3.5 6.5h17a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5h-17A1.5 1.5 0 0 1 2 16V8a1.5 1.5 0 0 1 1.5-1.5z M6 10h.01 M9.5 10h.01 M13 10h.01 M16.5 10h.01 M7.5 14h9";
const ATTACH_PATH = "M20 11.2l-8.2 8.2a4.5 4.5 0 0 1-6.4-6.4l8.8-8.8a3 3 0 0 1 4.2 4.2l-8.5 8.5a1.5 1.5 0 0 1-2.1-2.1l7.8-7.8";
const HIDE_KEYBOARD_PATH = "M4 6h16a1.5 1.5 0 0 1 1.5 1.5v6A1.5 1.5 0 0 1 20 15H4a1.5 1.5 0 0 1-1.5-1.5v-6A1.5 1.5 0 0 1 4 6z M7 9.5h.01 M10.5 9.5h.01 M14 9.5h.01 M17 9.5h.01 M9 18.5l3 3 3-3";
const SEARCH_PATH = "M11 4.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13z M16 16l4 4";
const SLIDERS_PATH = "M4 7h4 M12 7h8 M10 5v4 M4 17h10 M18 17h2 M16 15v4 M4 12h8 M16 12h4 M14 10v4";
const PLUS_PATH = "M12 5v14 M5 12h14";
const MINIMIZE_PATH = "M3 11h8";
const INFO_CIRCLE_PATH = "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17z M12 11v5 M12 8h.01";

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
 * file explorer tree, Agents dropdown, and Dashboard views.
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

export function shellIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(SHELL_PATH, "persea-ui-icon persea-ui-icon--shell", className, doc);
}

export function agentsIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(AGENTS_PATH, "persea-ui-icon persea-ui-icon--agents", className, doc);
}

export function fileDocIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(FILE_DOC_PATH, "persea-ui-icon persea-ui-icon--file", className, doc);
}

export function chevronIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(CHEVRON_RIGHT_PATH, "persea-ui-icon persea-ui-icon--chevron", className, doc);
}

export function chevronDownIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(CHEVRON_DOWN_PATH, "persea-ui-icon persea-ui-icon--chevron-down", className, doc);
}

export function copyIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(COPY_PATH, "persea-ui-icon persea-ui-icon--copy", className, doc);
}

export function insertIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(INSERT_PATH, "persea-ui-icon persea-ui-icon--insert", className, doc);
}

export function refreshIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(REFRESH_PATH, "persea-ui-icon persea-ui-icon--refresh", className, doc);
}

export function closeIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(CLOSE_PATH, "persea-ui-icon persea-ui-icon--close", className, doc);
}

export function starIcon(filled = false, className?: string, doc: Document = document): SVGSVGElement {
  const svg = createStrokeIcon(STAR_PATH, "persea-ui-icon persea-ui-icon--star", className, doc);
  if (filled) svg.setAttribute("fill", "currentColor");
  return svg;
}

export function sortIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(SORT_PATH, "persea-ui-icon persea-ui-icon--sort", className, doc);
}

export function splitRightIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(SPLIT_RIGHT_PATH, "persea-ui-icon persea-ui-icon--split-right", className, doc);
}

export function splitBelowIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(SPLIT_BELOW_PATH, "persea-ui-icon persea-ui-icon--split-below", className, doc);
}

export function openAsTabIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(OPEN_AS_TAB_PATH, "persea-ui-icon persea-ui-icon--open-as-tab", className, doc);
}

export function previewEyeIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(PREVIEW_EYE_PATH, "persea-ui-icon persea-ui-icon--preview-eye", className, doc);
}

export function moonIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(MOON_PATH, "persea-ui-icon persea-ui-icon--moon", className, doc);
}

export function checkIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(CHECK_PATH, "persea-ui-icon persea-ui-icon--check", className, doc);
}

export function externalLinkIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(EXTERNAL_LINK_PATH, "persea-ui-icon persea-ui-icon--external", className, doc);
}

export function arrowRightIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(ARROW_RIGHT_PATH, "persea-ui-icon persea-ui-icon--arrow-right", className, doc);
}

export function editIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(EDIT_PENCIL_PATH, "persea-ui-icon persea-ui-icon--edit", className, doc);
}

export function keepIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(KEEP_PIN_PATH, "persea-ui-icon persea-ui-icon--keep", className, doc);
}

export function moreDotsIcon(className?: string, doc: Document = document): SVGSVGElement {
  const svg = createStrokeIcon(MORE_DOTS_PATH, "persea-ui-icon persea-ui-icon--more", className, doc);
  svg.setAttribute("stroke-width", "2.6");
  return svg;
}

export function forkIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(FORK_BRANCH_PATH, "persea-ui-icon persea-ui-icon--fork", className, doc);
}

export function spawnIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(SPAWN_ARROW_PATH, "persea-ui-icon persea-ui-icon--spawn", className, doc);
}

export function continuationIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(CONTINUATION_PATH, "persea-ui-icon persea-ui-icon--continuation", className, doc);
}

export function listViewIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(LIST_VIEW_PATH, "persea-ui-icon persea-ui-icon--list-view", className, doc);
}

export function lineageViewIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(LINEAGE_VIEW_PATH, "persea-ui-icon persea-ui-icon--lineage-view", className, doc);
}

export function keyboardIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(KEYBOARD_PATH, "persea-ui-icon persea-ui-icon--keyboard", className, doc);
}

export function attachIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(ATTACH_PATH, "persea-ui-icon persea-ui-icon--attach", className, doc);
}

export function hideKeyboardIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(HIDE_KEYBOARD_PATH, "persea-ui-icon persea-ui-icon--hide-keyboard", className, doc);
}

export function searchIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(SEARCH_PATH, "persea-ui-icon persea-ui-icon--search", className, doc);
}

export function slidersIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(SLIDERS_PATH, "persea-ui-icon persea-ui-icon--sliders", className, doc);
}

export function plusIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(PLUS_PATH, "persea-ui-icon persea-ui-icon--plus", className, doc);
}

/** A bar on the baseline, drawn on the 14px grid so its edges fall on whole pixels. */
export function minimizeIcon(className?: string, doc: Document = document): SVGSVGElement {
  const svg = createStrokeIcon(MINIMIZE_PATH, "persea-ui-icon persea-ui-icon--minimize", className, doc);
  svg.setAttribute("viewBox", "0 0 14 14");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "butt");
  return svg;
}

export function infoCircleIcon(className?: string, doc: Document = document): SVGSVGElement {
  return createStrokeIcon(INFO_CIRCLE_PATH, "persea-ui-icon persea-ui-icon--info", className, doc);
}
