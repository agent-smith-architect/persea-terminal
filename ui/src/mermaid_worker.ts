import { renderMermaidSVG, type RenderOptions } from "beautiful-mermaid";

const MAX_SOURCE_BYTES = 50 * 1024;
const MAX_SVG_BYTES = 2 * 1024 * 1024;

interface MermaidWorkerRequest {
  id: number;
  source: string;
  theme?: RenderOptions;
}

interface MermaidWorkerResponse {
  id: number;
  ok: boolean;
  svg?: string;
  error?: string;
}

/**
 * Strips full CSS `@import` statements (e.g., remote Google Fonts URLs whose
 * query parameters contain `;` such as `wght@400;500;600;700`) so the remaining
 * font-family rules stay intact and offline/CSP-clean. Structural XML/SVG
 * validation happens on the main thread via `DOMParser("image/svg+xml")`.
 */
function prepareMermaidSvg(rawSvg: string): string | undefined {
  if (!rawSvg || rawSvg.length > MAX_SVG_BYTES) return undefined;
  const trimmed = rawSvg.trim();
  if (!trimmed.startsWith("<svg") || !trimmed.endsWith("</svg>")) return undefined;
  let cleaned = trimmed.replace(/^\s*@import\b[^\n]*$/gim, "");
  // Lift root `<svg ... style="...">` CSS variables into `<style>` so WebKit
  // `DOMParser` never triggers `style-src-attr:inline` CSP violations on strict
  // routes like `/file`.
  const openEnd = cleaned.indexOf(">");
  if (openEnd > 0) {
    const openTag = cleaned.slice(0, openEnd + 1);
    const styleAttrRe = /\sstyle="([^"]*)"/;
    const match = styleAttrRe.exec(openTag);
    if (match) {
      const cssVars = match[1]!.trim();
      const newOpen = openTag.replace(styleAttrRe, "");
      const rest = cleaned.slice(openEnd + 1);
      if (cssVars && rest.includes("<style>")) {
        cleaned = newOpen + rest.replace("<style>", `<style>\n  svg { ${cssVars}; }`);
      } else if (cssVars) {
        cleaned = `${newOpen}<style>svg { ${cssVars}; }</style>${rest}`;
      } else {
        cleaned = newOpen + rest;
      }
    }
  }
  return cleaned;
}

const workerScope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<MermaidWorkerRequest>) => void) | null;
  postMessage: (message: MermaidWorkerResponse) => void;
};

workerScope.onmessage = (event: MessageEvent<MermaidWorkerRequest>) => {
  const msg = event.data;
  if (!msg || typeof msg.id !== "number" || typeof msg.source !== "string") return;
  try {
    const byteLen = new TextEncoder().encode(msg.source).byteLength;
    if (byteLen === 0 || byteLen > MAX_SOURCE_BYTES) {
      workerScope.postMessage({ id: msg.id, ok: false, error: "size_limit" });
      return;
    }
    const rawSvg = renderMermaidSVG(msg.source, msg.theme ?? {});
    const prepared = prepareMermaidSvg(rawSvg);
    if (!prepared) {
      workerScope.postMessage({ id: msg.id, ok: false, error: "invalid_svg" });
      return;
    }
    workerScope.postMessage({ id: msg.id, ok: true, svg: prepared });
  } catch (err) {
    const detail = err instanceof Error ? err.message : "render_failed";
    workerScope.postMessage({ id: msg.id, ok: false, error: detail.slice(0, 200) });
  }
};
