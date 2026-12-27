export type ClipboardIcon = "clipboard" | "paste" | "copy" | "trash" | "text" | "image" | "settings" | "menu" | "compose" | "back" | "close" | "chevron" | "download" | "check" | "warning" | "info" | "history" | "microphone";

const paths: Readonly<Record<ClipboardIcon, readonly string[]>> = {
  clipboard: ["M9 5H6a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3", "M9 3h6v4H9z", "M8 12h8M8 16h6"],
  paste: ["M9 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3", "M9 3h6v4H9z", "M13 13h8m-3-3 3 3-3 3"],
  copy: ["M9 9h11v11H9z", "M15 5V3H3v12h2"],
  trash: ["M3 6h18M9 6V3h6v3", "m5 6 1 15h12l1-15", "M10 10v7M14 10v7"],
  text: ["M3 5h12M9 5v14M5 19h8", "M19 11v8M15 15h8"],
  image: ["M3 3h18v18H3z", "m3 17 5-5 4 4 3-3 6 6", "M15 7h.01"],
  settings: ["M4 6h16M4 12h16M4 18h16", "M8 3v6M16 9v6M10 15v6"],
  menu: ["M4 6h16", "M4 12h16", "M4 18h16"],
  compose: ["M16.5 3.5a2.12 2.12 0 1 1 3 3L8 18l-4 1 1-4Z", "M14 6l4 4", "M4 21h16"],
  back: ["m15 5-7 7 7 7"],
  close: ["m6 6 12 12M6 18 18 6"],
  chevron: ["m9 5 7 7-7 7"],
  download: ["M12 3v12m-5-5 5 5 5-5", "M4 17v4h16v-4"],
  check: ["M20 6 9 17l-5-5"],
  warning: ["M12 3 2 21h20z", "M12 9v5M12 17h.01"],
  info: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18", "M12 11v6M12 7h.01"],
  microphone: ["M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0z", "M5 10v1a7 7 0 0 0 14 0v-1M12 18v4m-4 0h8"],
  history: ["M3 12a9 9 0 1 0 3-6.7L3 8", "M3 3v5h5", "M12 7v5l3 2"],
};

export function clipboardIcon(name: ClipboardIcon): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const [key, value] of Object.entries({ viewBox: "0 0 24 24", width: "20", height: "20", fill: "none", stroke: "currentColor", "stroke-width": "1.7", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", focusable: "false" })) svg.setAttribute(key, value);
  for (const d of paths[name]) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d); svg.append(path);
  }
  return svg;
}
