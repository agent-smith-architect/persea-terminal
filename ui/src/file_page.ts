import { readDocumentCapabilities } from "./capabilities";
import { buildFileViewerUrl, FileBrowserView, parseFileLineHash } from "./file_browser_view";

function parsePositiveInt(raw: string | null): number | undefined {
  if (!raw || !/^[1-9]\d{0,6}$/.test(raw)) return undefined;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 1 ? n : undefined;
}

/**
 * Mounts the standalone `/file` preview & directory browser route.
 * Never opens a terminal WebSocket or acquires any control lease.
 */
export function mountFilePage(root: HTMLElement): () => void {
  const caps = readDocumentCapabilities(document);
  const params = new URLSearchParams(window.location.search);
  const realm = params.get("realm") ?? caps.fileBrowserRealms[0] ?? "";
  const filePath = params.get("path") ?? undefined;
  const hashRange = parseFileLineHash(window.location.hash);
  const queryLine = parsePositiveInt(params.get("line"));
  const queryEnd = parsePositiveInt(params.get("end_line"));
  const line = hashRange?.start ?? queryLine;
  const endLine = hashRange?.end ?? (queryEnd && line && queryEnd > line ? queryEnd : line);

  document.body.classList.add("file-browser-mode");
  const view = new FileBrowserView({
    realms: caps.fileBrowserRealms,
    reviewRealms: caps.reviewRealms,
    mode: "page",
    initial: {
      realm,
      ...(filePath ? { path: filePath } : {}),
      ...(line ? { line } : {}),
      ...(endLine ? { endLine } : {}),
    },
    onLocationChanged: (loc) => {
      const nextUrl = buildFileViewerUrl(loc.realm, loc.path, loc.line, loc.endLine);
      try {
        if (`${window.location.pathname}${window.location.search}${window.location.hash}` !== nextUrl) {
          window.history.replaceState(null, "", nextUrl);
        }
      } catch {
        // history updates are best-effort
      }
      const name = loc.path ? loc.path.split("/").filter(Boolean).at(-1) : loc.realm;
      document.title = name ? `${name} — Persea Files` : "Persea Files";
    },
  });
  root.replaceChildren(view.element);

  return () => {
    view.dispose();
    document.body.classList.remove("file-browser-mode");
  };
}
