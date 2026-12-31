import "./note_image_preview.css";
import { buildNoteAssetUrl } from "./notes_api";
import { buildBuiltInFileUrl } from "./terminal_links";
import { copyTextDeviceLocal } from "./terminal_links_ui";

export type NoteImageTarget = Readonly<{
  realm: string;
  name: string;
  path: string;
}>;

export type NoteImageSurfaceOptions = Readonly<{
  target: NoteImageTarget;
  mode: "dialog" | "page";
  doc?: Document;
  headingId?: string;
  onClose?: () => void;
  onToast?: (message: string) => void;
}>;

export type NoteImageSurfaceHandle = Readonly<{
  element: HTMLDivElement;
  closeBtn?: HTMLButtonElement;
  dispose: () => void;
}>;

let noteImageTitleSeq = 0;

/**
 * Builds the shared zoomable Note image preview surface backed strictly by
 * `/api/notes/asset` (`buildNoteAssetUrl`), never `/api/files/*`.
 */
export function createNoteImageSurface(options: NoteImageSurfaceOptions): NoteImageSurfaceHandle {
  const doc = options.doc ?? document;
  const { target, mode } = options;
  const assetUrl = buildNoteAssetUrl(target.realm, target.name);

  const surface = doc.createElement("div");
  surface.className = "persea-note-image__surface";
  surface.dataset.noteAssetRealm = target.realm;
  surface.dataset.noteAssetName = target.name;

  const header = doc.createElement("div");
  header.className = "persea-note-image__header";

  const titleGroup = doc.createElement("div");
  titleGroup.className = "persea-note-image__title-group";

  const badge = doc.createElement("span");
  badge.className = "persea-note-image__badge";
  badge.textContent = "Note image";

  const title = doc.createElement("h1");
  title.className = "persea-note-image__title";
  if (options.headingId) title.id = options.headingId;
  title.textContent = target.name;
  title.title = target.path;

  titleGroup.append(badge, title);

  const actions = doc.createElement("div");
  actions.className = "persea-note-image__actions";

  let zoomed = false;
  const zoomBtn = doc.createElement("button");
  zoomBtn.type = "button";
  zoomBtn.className = "persea-note-image__btn persea-note-image__zoom";
  zoomBtn.textContent = "100%";
  zoomBtn.setAttribute("aria-pressed", "false");
  zoomBtn.title = "Toggle actual size";

  const copyBtn = doc.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "persea-note-image__btn persea-note-image__copy";
  copyBtn.textContent = "Copy path";
  copyBtn.title = "Copy image path to clipboard";

  actions.append(zoomBtn, copyBtn);

  if (mode === "dialog") {
    const pageUrl = buildBuiltInFileUrl(target.realm, { realm: target.realm, path: target.path });
    if (pageUrl) {
      const openLink = doc.createElement("a");
      openLink.className = "persea-note-image__btn persea-note-image__ext";
      openLink.href = pageUrl;
      openLink.target = "_blank";
      openLink.rel = "noopener noreferrer";
      openLink.textContent = "Open \u2197";
      openLink.title = "Open image in new tab";
      actions.append(openLink);
    }
  } else {
    const dashLink = doc.createElement("a");
    dashLink.className = "persea-note-image__btn";
    dashLink.href = "/";
    dashLink.textContent = "Dashboard";
    actions.append(dashLink);
  }

  let closeBtn: HTMLButtonElement | undefined;
  if (mode === "dialog" && options.onClose) {
    closeBtn = doc.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "persea-note-image__btn persea-note-image__close";
    closeBtn.textContent = "\u00d7";
    closeBtn.setAttribute("aria-label", "Close image preview");
    closeBtn.title = "Close image preview";
    closeBtn.autofocus = true;
    closeBtn.addEventListener("click", () => options.onClose?.());
    actions.append(closeBtn);
  }

  header.append(titleGroup, actions);

  const stage = doc.createElement("div");
  stage.className = "persea-note-image__stage";

  const errorEl = doc.createElement("p");
  errorEl.className = "persea-note-image__error";
  errorEl.setAttribute("role", "status");
  errorEl.textContent = "Image not found or deleted.";
  errorEl.hidden = Boolean(assetUrl);

  const dimsEl = doc.createElement("span");
  dimsEl.className = "persea-note-image__dims";

  const img = doc.createElement("img");
  img.className = "persea-note-image__img";
  img.alt = target.name;
  img.decoding = "async";

  const applyZoom = (next: boolean): void => {
    zoomed = next;
    img.dataset.zoom = zoomed ? "full" : "";
    stage.dataset.zoom = zoomed ? "full" : "";
    zoomBtn.textContent = zoomed ? "Fit" : "100%";
    zoomBtn.setAttribute("aria-pressed", String(zoomed));
  };

  zoomBtn.addEventListener("click", () => applyZoom(!zoomed));
  img.addEventListener("click", () => applyZoom(!zoomed));

  let copyResetTimer: ReturnType<typeof setTimeout> | undefined;
  copyBtn.addEventListener("click", () => {
    void copyTextDeviceLocal(target.path).then((ok) => {
      if (ok) {
        copyBtn.textContent = "Copied";
        if (copyResetTimer !== undefined) clearTimeout(copyResetTimer);
        copyResetTimer = setTimeout(() => {
          copyBtn.textContent = "Copy path";
          copyResetTimer = undefined;
        }, 1_500);
        options.onToast?.("Image path copied");
      } else {
        options.onToast?.("Copy unavailable");
      }
    });
  });

  if (assetUrl) {
    img.addEventListener("load", () => {
      errorEl.hidden = true;
      img.hidden = false;
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        dimsEl.textContent = `${img.naturalWidth} \u00d7 ${img.naturalHeight}`;
      }
    });
    img.addEventListener("error", () => {
      img.hidden = true;
      errorEl.hidden = false;
      dimsEl.textContent = "";
    });
    img.src = assetUrl;
  } else {
    img.hidden = true;
  }

  stage.append(img, errorEl);

  const footer = doc.createElement("div");
  footer.className = "persea-note-image__footer";
  const pathEl = doc.createElement("code");
  pathEl.className = "persea-note-image__path";
  pathEl.textContent = target.path;
  pathEl.title = target.path;
  footer.append(pathEl, dimsEl);

  surface.append(header, stage, footer);

  return Object.freeze({
    element: surface,
    ...(closeBtn ? { closeBtn } : {}),
    dispose: () => {
      if (copyResetTimer !== undefined) {
        clearTimeout(copyResetTimer);
        copyResetTimer = undefined;
      }
    },
  });
}

/**
 * Lightweight modal lightbox controller using native `<dialog closedby="any">`
 * (with Safari light-dismiss fallback) to display clicked Notes asset images.
 */
export class NoteImageLightbox {
  private readonly win: Window;
  private readonly onToast?: (message: string) => void;
  private dialog?: HTMLDialogElement;
  private surface?: NoteImageSurfaceHandle;
  private armLightDismissTimer?: ReturnType<typeof setTimeout>;
  private disposed = false;

  constructor(opts?: Readonly<{ win?: Window; onToast?: (message: string) => void }>) {
    this.win = opts?.win ?? window;
    this.onToast = opts?.onToast;
  }

  get isOpen(): boolean {
    return Boolean(this.dialog?.open);
  }

  open(target: NoteImageTarget): boolean {
    if (this.disposed) return false;
    if (!buildNoteAssetUrl(target.realm, target.name)) return false;
    this.close();

    const doc = this.win.document;
    const headingId = `persea-note-image-title-${++noteImageTitleSeq}`;
    const dialog = doc.createElement("dialog");
    dialog.className = "persea-note-image-dialog";
    // Start with `closerequest` so a `<dialog>` opened from a `mouseup` link
    // activation is never immediately light-dismissed by the trailing `click`
    // of that same gesture, then upgrade to `closedby="any"` on the next task.
    dialog.setAttribute("closedby", "closerequest");
    dialog.setAttribute("aria-labelledby", headingId);

    const surface = createNoteImageSurface({
      target,
      mode: "dialog",
      doc,
      headingId,
      onClose: () => {
        if (dialog.open) dialog.close();
        else this.cleanupDialog(dialog);
      },
      ...(this.onToast ? { onToast: this.onToast } : {}),
    });
    dialog.append(surface.element);

    // Fallback light-dismiss for browsers without native `<dialog closedby="any">` (e.g. Safari).
    const supportsClosedBy = typeof HTMLDialogElement !== "undefined" && "closedBy" in HTMLDialogElement.prototype;
    if (!supportsClosedBy) {
      const outside = (event: PointerEvent): boolean => {
        const rect = dialog.getBoundingClientRect();
        return event.clientX < rect.left || event.clientX > rect.right
          || event.clientY < rect.top || event.clientY > rect.bottom;
      };
      let pressedOutside = false;
      dialog.addEventListener("pointerdown", (event) => {
        pressedOutside = outside(event);
      });
      dialog.addEventListener("pointerup", (event) => {
        if (pressedOutside && outside(event) && dialog.open) {
          dialog.close();
        }
        pressedOutside = false;
      });
    }

    dialog.addEventListener("close", () => {
      dialog.returnValue = "";
      this.cleanupDialog(dialog);
    });

    doc.body.append(dialog);
    this.dialog = dialog;
    this.surface = surface;

    if (typeof dialog.showModal === "function") {
      dialog.showModal();
    } else {
      dialog.setAttribute("open", "");
    }
    this.armLightDismissTimer = setTimeout(() => {
      this.armLightDismissTimer = undefined;
      if (!this.disposed && this.dialog === dialog && dialog.open) {
        dialog.setAttribute("closedby", "any");
      }
    }, 0);
    surface.closeBtn?.focus({ preventScroll: true });
    return true;
  }

  close(): void {
    const dialog = this.dialog;
    if (!dialog) return;
    if (dialog.open && typeof dialog.close === "function") {
      dialog.close();
    }
    this.cleanupDialog(dialog);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.close();
  }

  private cleanupDialog(targetDialog: HTMLDialogElement): void {
    if (this.dialog !== targetDialog) return;
    if (this.armLightDismissTimer !== undefined) {
      clearTimeout(this.armLightDismissTimer);
      this.armLightDismissTimer = undefined;
    }
    this.surface?.dispose();
    this.surface = undefined;
    this.dialog = undefined;
    targetDialog.remove();
  }
}
