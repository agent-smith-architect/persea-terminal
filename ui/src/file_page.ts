import { readDocumentCapabilities } from "./capabilities";
import { buildFileViewerUrl, FileBrowserView, parseFileLineHash } from "./file_browser_view";
import { createNoteImageSurface, type NoteImageTarget } from "./note_image_preview";
import { NotesDrawer } from "./notes_drawer";
import {
  classifyNotesPath,
  restrictedNotesMessage,
  type NoteTargetActivation,
  type RestrictedNotesReason,
} from "./notes_links";

function parsePositiveInt(raw: string | null): number | undefined {
  if (!raw || !/^[1-9]\d{0,6}$/.test(raw)) return undefined;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 1 ? n : undefined;
}

type FileHistoryState = Readonly<{ perseaFileIdx?: number }>;

function readHistoryIdx(): number | undefined {
  const st = window.history.state as FileHistoryState | null;
  return st && typeof st.perseaFileIdx === "number" && Number.isSafeInteger(st.perseaFileIdx)
    ? st.perseaFileIdx
    : undefined;
}

export type FilePageHandle = Readonly<{
  syncLocation(): void;
  dispose(): void;
}>;

/**
 * Mounts the standalone `/file` preview & directory browser route.
 * Never opens a terminal WebSocket or acquires any control lease.
 *
 * When the requested path targets a Persea Note or Note image asset, mounts
 * Notes or the dedicated Note image preview directly without constructing
 * `FileBrowserView` or issuing any `/api/files/*` request.
 */
export function mountFilePage(root: HTMLElement): FilePageHandle {
  const caps = readDocumentCapabilities(document);
  let activeCleanup: (() => void) | undefined;
  let activeNotesPage: NotesDrawer | undefined;
  let activeFileView: FileBrowserView | undefined;
  let disposed = false;
  let currentHistoryIdx = readHistoryIdx() ?? 0;
  let currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  let revertingPopState = false;
  let leavingForPopState = false;
  let navSeq = 0;

  // Stamp initial history entry with a monotonic index so cancelling a Back/
  // Forward navigation on unsaved edits can restore the exact history position.
  try {
    window.history.replaceState({ perseaFileIdx: currentHistoryIdx }, "", currentUrl);
  } catch {
    // history updates are best-effort
  }

  const updateHistoryUrl = (nextUrl: string, mode: "push" | "replace"): void => {
    try {
      if (mode === "push") {
        if (`${window.location.pathname}${window.location.search}${window.location.hash}` !== nextUrl) {
          currentHistoryIdx += 1;
          window.history.pushState({ perseaFileIdx: currentHistoryIdx }, "", nextUrl);
        }
      } else if (`${window.location.pathname}${window.location.search}${window.location.hash}` !== nextUrl) {
        window.history.replaceState({ perseaFileIdx: currentHistoryIdx }, "", nextUrl);
      }
      currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    } catch {
      // history updates are best-effort
    }
  };

  const revertPopState = (targetIdx: number | undefined): void => {
    const delta = targetIdx !== undefined ? currentHistoryIdx - targetIdx : 1;
    try {
      if (delta !== 0) {
        revertingPopState = true;
        window.history.go(delta);
      } else {
        window.history.replaceState({ perseaFileIdx: currentHistoryIdx }, "", currentUrl);
      }
    } catch {
      revertingPopState = false;
    }
  };

  const disposeCurrent = (): void => {
    leavingForPopState = false;
    activeNotesPage = undefined;
    activeFileView = undefined;
    const prev = activeCleanup;
    activeCleanup = undefined;
    prev?.();
  };

  const mountRestrictedView = (reason: RestrictedNotesReason): void => {
    disposeCurrent();
    document.body.classList.remove("file-browser-mode");
    const page = document.createElement("main");
    page.className = "persea-notes-restricted-page";
    const card = document.createElement("section");
    card.className = "persea-notes-restricted-card";
    card.setAttribute("role", "alert");
    const heading = document.createElement("h1");
    heading.textContent = "Access refused";
    const body = document.createElement("p");
    body.textContent = restrictedNotesMessage(reason);
    const link = document.createElement("a");
    link.href = "/";
    link.textContent = "Back to Dashboard";
    card.append(heading, body, link);
    page.append(card);
    root.replaceChildren(page);
    document.title = "Access refused — Persea Notes";
    activeCleanup = () => {
      root.replaceChildren();
    };
  };

  const mountNoteImagePage = (target: NoteImageTarget, historyMode: "push" | "replace"): void => {
    disposeCurrent();
    document.body.classList.remove("file-browser-mode");
    const page = document.createElement("main");
    page.className = "persea-note-image-page";
    const surface = createNoteImageSurface({
      target,
      mode: "page",
      doc: document,
    });
    page.append(surface.element);
    root.replaceChildren(page);
    document.title = `${target.name} — Persea Notes`;
    updateHistoryUrl(buildFileViewerUrl(target.realm, target.path), historyMode);
    activeCleanup = () => {
      surface.dispose();
      root.replaceChildren();
    };
  };

  const mountNoteEditorPage = (
    target: Readonly<{
      realm: string;
      name: string;
      path: string;
      line?: number;
      endLine?: number;
    }>,
    historyMode: "push" | "replace",
  ): void => {
    disposeCurrent();
    document.body.classList.remove("file-browser-mode");
    let notesPage: NotesDrawer | undefined;
    notesPage = new NotesDrawer({
      realms: caps.noteRealms,
      ...(caps.notesRoot ? { notesRoot: caps.notesRoot } : {}),
      mode: "page",
      imageMaxBytes: caps.noteImageMaxBytes,
      win: window,
      // Omit `onOpenNoteAsset` so clicking an image link inside a standalone note
      // opens the modal lightbox overlay over the note instead of replacing the page.
      onOpenExternalFile: (fileTarget) => {
        if (disposed || !notesPage || !fileTarget.realm || !caps.fileBrowserRealms.includes(fileTarget.realm)) return false;
        const seq = ++navSeq;
        const current = notesPage;
        void current.flushBeforeLeave().then((ok) => {
          if (disposed || !ok || seq !== navSeq || activeNotesPage !== current) return;
          mountFileBrowser(fileTarget.realm!, fileTarget.path, fileTarget.line, fileTarget.endLine, "push");
        });
        return true;
      },
      onActiveNoteChanged: (loc) => {
        // Never overwrite the destination history entry while an async popstate
        // leave flush is in flight (the browser has already moved location!).
        if (disposed || leavingForPopState || !notesPage || activeNotesPage !== notesPage) return;
        if (loc.name) {
          const nextPath = loc.path ?? target.path;
          const nextUrl = buildFileViewerUrl(loc.realm, nextPath, loc.line, loc.endLine);
          updateHistoryUrl(nextUrl, "replace");
          document.title = `${loc.displayTitle || loc.name} — Persea Notes`;
        } else {
          document.title = "Persea Notes";
        }
      },
    });
    const mountedNotes = notesPage;
    activeNotesPage = mountedNotes;
    root.replaceChildren(mountedNotes.element);
    document.title = `${target.name} — Persea Notes`;
    updateHistoryUrl(buildFileViewerUrl(target.realm, target.path, target.line, target.endLine), historyMode);
    mountedNotes.openNote({
      realm: target.realm,
      name: target.name,
      ...(target.line !== undefined ? { line: target.line } : {}),
      ...(target.endLine !== undefined ? { endLine: target.endLine } : {}),
    }, { focus: true });
    activeCleanup = () => {
      mountedNotes.dispose();
      root.replaceChildren();
    };
  };

  const handleNoteTarget = (activation: NoteTargetActivation): boolean => {
    if (disposed) return false;
    if (activation.kind === "note") {
      mountNoteEditorPage(activation, "push");
      return true;
    }
    mountNoteImagePage(activation, "push");
    return true;
  };

  const mountFileBrowser = (
    realm: string,
    filePath: string | undefined,
    line: number | undefined,
    endLine: number | undefined,
    historyMode: "push" | "replace",
  ): void => {
    disposeCurrent();
    document.body.classList.add("file-browser-mode");
    let firstLocationSync = true;
    let view: FileBrowserView | undefined;
    view = new FileBrowserView({
      realms: caps.fileBrowserRealms,
      reviewRealms: caps.reviewRealms,
      noteRealms: caps.noteRealms,
      ...(caps.notesRoot ? { notesRoot: caps.notesRoot } : {}),
      onOpenNoteTarget: handleNoteTarget,
      mode: "page",
      initial: {
        realm,
        ...(filePath ? { path: filePath } : {}),
        ...(line ? { line } : {}),
        ...(endLine ? { endLine } : {}),
      },
      onLocationChanged: (loc) => {
        if (disposed || !view || activeFileView !== view) return;
        const nextUrl = buildFileViewerUrl(loc.realm, loc.path, loc.line, loc.endLine);
        const mode = firstLocationSync ? historyMode : "replace";
        firstLocationSync = false;
        updateHistoryUrl(nextUrl, mode);
        const name = loc.path ? loc.path.split("/").filter(Boolean).at(-1) : loc.realm;
        document.title = name ? `${name} — Persea Files` : "Persea Files";
      },
    });
    const mountedView = view;
    activeFileView = mountedView;
    root.replaceChildren(mountedView.element);
    activeCleanup = () => {
      mountedView.dispose();
      document.body.classList.remove("file-browser-mode");
    };
  };

  const mountFromLocation = (): void => {
    if (disposed) return;
    currentHistoryIdx = readHistoryIdx() ?? currentHistoryIdx;
    currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    const params = new URLSearchParams(window.location.search);
    const rawRealmParam = params.get("realm");
    const filePath = params.get("path")?.trim() || undefined;
    const hashRange = parseFileLineHash(window.location.hash);
    const queryLine = parsePositiveInt(params.get("line"));
    const queryEnd = parsePositiveInt(params.get("end_line"));
    const line = hashRange?.start ?? queryLine;
    const endLine = hashRange?.end ?? (queryEnd && line && queryEnd > line ? queryEnd : line);

    if (filePath && caps.notesRoot) {
      const classified = classifyNotesPath(filePath, rawRealmParam ?? undefined, {
        notesRoot: caps.notesRoot,
        noteRealms: caps.noteRealms,
      });
      if (classified.kind === "note") {
        mountNoteEditorPage({
          realm: classified.realm,
          name: classified.name,
          path: filePath,
          ...(line !== undefined ? { line } : {}),
          ...(endLine !== undefined ? { endLine } : {}),
        }, "replace");
        return;
      }
      if (classified.kind === "noteAsset") {
        mountNoteImagePage({
          realm: classified.realm,
          name: classified.name,
          path: filePath,
        }, "replace");
        return;
      }
      if (classified.kind === "restricted") {
        mountRestrictedView(classified.reason);
        return;
      }
    }
    const realm = rawRealmParam ?? caps.fileBrowserRealms[0] ?? "";
    mountFileBrowser(realm, filePath, line, endLine, "replace");
  };

  const syncLocation = (): void => {
    if (disposed) return;
    if (revertingPopState) {
      revertingPopState = false;
      return;
    }
    const targetIdx = readHistoryIdx();
    const targetUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    const seq = ++navSeq;

    if (activeNotesPage && activeNotesPage.hasPendingEdits()) {
      const notesPage = activeNotesPage;
      leavingForPopState = true;
      void notesPage.flushBeforeLeave().then((ok) => {
        if (disposed || seq !== navSeq || activeNotesPage !== notesPage) return;
        leavingForPopState = false;
        if (!ok) {
          revertPopState(targetIdx);
          return;
        }
        mountFromLocation();
      });
      return;
    }

    if (activeFileView) {
      const fileView = activeFileView;
      const canLeave = fileView.guardLeave(() => {
        if (disposed || activeFileView !== fileView) return;
        updateHistoryUrl(targetUrl, "replace");
        mountFromLocation();
      });
      if (!canLeave) {
        revertPopState(targetIdx);
        return;
      }
    }

    mountFromLocation();
  };
  mountFromLocation();

  return Object.freeze({
    syncLocation,
    dispose: () => {
      disposed = true;
      disposeCurrent();
    },
  });
}
