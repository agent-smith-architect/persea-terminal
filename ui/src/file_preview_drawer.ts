import { boundedFetch } from "./bounded_fetch";
import {
  clampDrawerWidthPct,
  DockedDrawer,
  DRAWER_DEFAULT_WIDTH_PCT,
  DRAWER_MAX_WIDTH_PCT,
  DRAWER_MIN_WIDTH_PCT,
  DRAWER_WIDTH_PRESETS,
  parseDrawerPrefs,
  type DrawerPrefs,
  type DrawerSide,
} from "./docked_drawer";
import { buildFileViewerUrl, FileBrowserView, type FileLocation } from "./file_browser_view";
import type { ReviewComposerBridge } from "./file_review_notes";
import type { InsertEditors } from "./insert_editors";
import type { NoteTargetActivation } from "./notes_links";

export {
  clampDrawerWidthPct,
  DRAWER_DEFAULT_WIDTH_PCT,
  DRAWER_MAX_WIDTH_PCT,
  DRAWER_MIN_WIDTH_PCT,
  DRAWER_WIDTH_PRESETS,
  parseDrawerPrefs,
  type DrawerPrefs,
  type DrawerSide,
};

const STORAGE_KEY = "persea-file-drawer-prefs-v1";

export type FilePreviewDrawerOptions = Readonly<{
  realms: readonly string[];
  reviewRealms?: readonly string[];
  noteRealms?: readonly string[];
  notesRoot?: string;
  onOpenNoteTarget?: (target: NoteTargetActivation) => boolean;
  win?: Window;
  fetch?: typeof boundedFetch;
  topAnchor?: () => HTMLElement | null;
  onOpenChange?: (open: boolean) => void;
  onSideChange?: (side: DrawerSide, explicitByUser: boolean) => void;
  onToast?: (message: string) => void;
  composerBridge?: ReviewComposerBridge;
  /** Hears that the operator went into a text box of the file view, so that an agent reference goes there. */
  insertEditors?: InsertEditors;
}>;

export type DrawerOpenOptions = Readonly<{
  preferredSide?: DrawerSide;
  focus?: boolean;
  /** Optional monotonic activation token from `beginActivation()`; stale tokens are ignored. */
  activationToken?: number;
}>;

/**
 * Non-disturbing, resizable top-layer overlay drawer hosting `FileBrowserView`.
 * Delegates drawer mechanics (popover top-layer, drag/keyboard resize, dock side,
 * focus/Escape isolation, and activation-token guards) to `DockedDrawer`.
 */
export class FilePreviewDrawer {
  readonly element: HTMLElement;
  readonly view: FileBrowserView;

  private readonly win: Window;
  private readonly drawer: DockedDrawer;
  private readonly presetBtns: Map<number, HTMLButtonElement> = new Map();
  private readonly flipBtn: HTMLButtonElement;
  private readonly openTabLink: HTMLAnchorElement;
  private disposed = false;

  constructor(private readonly options: FilePreviewDrawerOptions) {
    this.win = options.win ?? window;
    const doc = this.win.document;

    const openTabLink = doc.createElement("a");
    openTabLink.className = "persea-fb__btn persea-file-drawer__ext";
    openTabLink.textContent = "Open \u2197";
    openTabLink.target = "_blank";
    openTabLink.rel = "noopener noreferrer";
    openTabLink.title = "Open in new tab";
    openTabLink.href = buildFileViewerUrl(options.realms[0] ?? "");
    this.openTabLink = openTabLink;

    const view = new FileBrowserView({
      realms: options.realms,
      ...(options.reviewRealms ? { reviewRealms: options.reviewRealms } : {}),
      ...(options.noteRealms ? { noteRealms: options.noteRealms } : {}),
      ...(options.notesRoot ? { notesRoot: options.notesRoot } : {}),
      ...(options.onOpenNoteTarget ? { onOpenNoteTarget: options.onOpenNoteTarget } : {}),
      mode: "drawer",
      win: this.win,
      fetch: options.fetch ?? boundedFetch,
      onLocationChanged: (loc) => {
        this.syncOpenTabLink(loc);
      },
      ...(options.onToast ? { onToast: options.onToast } : {}),
      ...(options.composerBridge ? { composerBridge: options.composerBridge } : {}),
      ...(options.insertEditors ? { insertEditors: options.insertEditors } : {}),
    });

    const presetGroup = doc.createElement("div");
    presetGroup.className = "persea-file-drawer__presets";
    presetGroup.setAttribute("role", "group");
    presetGroup.setAttribute("aria-label", "Preview width");
    for (const pct of DRAWER_WIDTH_PRESETS) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "persea-fb__btn persea-file-drawer__preset";
      btn.textContent = `${pct}%`;
      btn.dataset.widthPct = String(pct);
      btn.setAttribute("aria-label", `Set preview width to ${pct} percent`);
      btn.addEventListener("click", () => {
        this.setWidthPct(pct, true);
      });
      this.presetBtns.set(pct, btn);
      presetGroup.append(btn);
    }

    const flipBtn = doc.createElement("button");
    flipBtn.type = "button";
    flipBtn.className = "persea-fb__btn persea-file-drawer__flip";
    flipBtn.textContent = "\u21c4";
    flipBtn.addEventListener("click", () => {
      const next: DrawerSide = this.side === "right" ? "left" : "right";
      this.setSide(next, true);
    });

    const closeBtn = doc.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "persea-fb__btn persea-file-drawer__close";
    closeBtn.textContent = "\u00d7";
    closeBtn.setAttribute("aria-label", "Close file preview");
    closeBtn.title = "Close file preview";
    closeBtn.addEventListener("click", () => this.requestClose());

    view.headerActionsSlot.append(presetGroup, flipBtn, openTabLink, closeBtn);
    this.view = view;
    this.flipBtn = flipBtn;

    this.drawer = new DockedDrawer({
      storageKey: STORAGE_KEY,
      defaultSide: "right",
      ariaLabel: "File preview",
      resizeLabel: "Resize file preview drawer",
      extraClass: "persea-file-drawer",
      contentExtraClass: "persea-file-drawer__content",
      resizeExtraClass: "persea-file-drawer__resize",
      win: this.win,
      ...(options.topAnchor ? { topAnchor: options.topAnchor } : {}),
      onOpenChange: (open) => {
        if (!open) options.insertEditors?.release(view.insertEditor);
        options.onOpenChange?.(open);
      },
      ...(options.onSideChange ? { onSideChange: options.onSideChange } : {}),
      onGeometryChange: (prefs) => this.syncControls(prefs),
      onEscape: () => {
        this.requestClose();
        return true;
      },
    });

    this.drawer.content.append(view.element);
    this.element = this.drawer.element;
    this.syncControls(this.drawer.currentPrefs);
    this.syncOpenTabLink(view.currentLocation);
  }

  get isOpen(): boolean { return this.drawer.isOpen; }
  get side(): DrawerSide { return this.drawer.side; }
  get homeSide(): DrawerSide { return this.drawer.homeSide; }
  get widthPct(): number { return this.drawer.widthPct; }

  renderedWidthPx(): number { return this.drawer.renderedWidthPx(); }

  /** True when the drawer overlays almost the entire viewport (e.g. phones). */
  isCoveringViewport(): boolean { return this.drawer.isCoveringViewport(); }

  containsFocus(): boolean { return this.drawer.containsFocus(); }

  /** Claims a monotonic activation slot for an async link open (e.g. relative stat). */
  beginActivation(): number { return this.drawer.beginActivation(); }

  open(location: FileLocation, opts?: DrawerOpenOptions): boolean {
    if (this.disposed) return false;
    const shown = this.drawer.show({
      ...(opts?.preferredSide ? { preferredSide: opts.preferredSide } : {}),
      ...(opts?.activationToken !== undefined ? { activationToken: opts.activationToken } : {}),
    });
    if (!shown) return false;
    void this.view.open(location);
    if (opts?.focus) this.view.focusContent();
    return true;
  }

  toggle(defaultRealm?: string, opts?: Readonly<{ preferredSide?: DrawerSide }>): boolean {
    if (this.disposed) return false;
    if (this.isOpen) {
      this.requestClose();
      return this.isOpen;
    }
    const existing = this.view.currentLocation;
    const realm = defaultRealm && this.options.realms.includes(defaultRealm)
      ? defaultRealm
      : (existing.realm || this.options.realms[0] || "");
    this.open(existing.path && existing.realm === realm ? existing : { realm }, {
      focus: true,
      ...(opts?.preferredSide ? { preferredSide: opts.preferredSide } : {}),
    });
    return true;
  }

  /** Hides the drawer. An unsaved edit stays in it and is there on reopening. */
  close(): void { this.drawer.close(); }

  // The operator is done with the file, so an unsaved edit is asked about.
  private requestClose(): void {
    if (this.view.guardLeave(() => this.close())) this.close();
  }

  setWidthPct(rawPct: number, persist = true): void { this.drawer.setWidthPct(rawPct, persist); }

  setSide(side: DrawerSide, explicitByUser = true): void { this.drawer.setSide(side, explicitByUser); }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.drawer.dispose();
    this.view.dispose();
  }

  private syncControls(prefs: DrawerPrefs): void {
    const opposite = prefs.side === "right" ? "left" : "right";
    this.flipBtn.title = `Dock preview on ${opposite} side`;
    this.flipBtn.setAttribute("aria-label", `Dock preview on ${opposite} side`);
    for (const [pct, btn] of this.presetBtns) {
      btn.setAttribute("aria-pressed", String(prefs.widthPct === pct));
    }
  }

  private syncOpenTabLink(loc: FileLocation): void {
    this.openTabLink.href = buildFileViewerUrl(loc.realm, loc.path, loc.line, loc.endLine);
  }
}
