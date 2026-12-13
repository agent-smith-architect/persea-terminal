import "./notes_drawer.css";
import { boundedFetch } from "./bounded_fetch";
import {
  DockedDrawer,
  DRAWER_WIDTH_PRESETS,
  type DrawerPrefs,
  type DrawerSide,
} from "./docked_drawer";
import type { ReviewComposerBridge } from "./file_review_notes";
import { renderSafeMarkdown } from "./markdown_render";
import { acquireMermaidPreviewClient, type SharedMermaidPreviewHandle } from "./mermaid_preview";
import {
  generateNoteFilename,
  getNoteDoc,
  listNotes,
  mutateNote,
  NOTE_INSERT_TEXT_MAX_BYTES,
  NOTE_KEEPALIVE_MAX_BYTES,
  NOTE_MAX_BYTES,
  putNoteDoc,
  strictAppendOnlyMerge,
  utf8ByteLength,
  type NoteDocument,
  type NoteSummary,
} from "./notes_api";
import { convertClipboardToMarkdown, insertTextIntoTextarea, stripAnsiEscapes } from "./notes_paste";

const DRAWER_PREFS_KEY = "persea-notes-drawer-prefs-v1";
const EDITOR_PREFS_KEY = "persea-notes-editor-prefs-v1";
const TABS_STORAGE_KEY = "persea-notes-tabs-v1";
const DRAFTS_STORAGE_KEY = "persea-notes-drafts-v1";
const MAX_DRAFTS_STORAGE_BYTES = 256 * 1024;
const MAX_TABS_PER_SCOPE = 12;
const UNDO_BANNER_MS = 10_000;

export const NOTES_IDLE_SAVE_MS = 2_000;
export const NOTES_MAX_WAIT_SAVE_MS = 15_000;

export type NotesFontKind = "mono" | "prose";
export type NotesPasteMode = "smart" | "plain";

export type NotesEditorPrefs = Readonly<{
  font: NotesFontKind;
  fontSizePx: number;
  wrap: boolean;
  pasteMode: NotesPasteMode;
}>;

type ScopeTabsRecord = Readonly<{
  open: readonly string[]; // "realm/name"
  active?: string;
}>;

type LocalDraftBackup = Readonly<{
  content: string;
  baseSha: string;
  updatedAt: number;
}>;

interface TabState {
  key: string; // `${realm}/${name}`
  realm: string;
  name: string;
  path: string;
  title: string; // custom title ("" if none)
  derivedTitle: string;
  displayTitle: string;
  sha256: string; // "" when not yet persisted on server
  persisted: boolean;
  content: string;
  lastSavedContent: string;
  dirty: boolean;
  saving: boolean;
  conflictRemote?: NoteDocument;
  recoveredDraft?: LocalDraftBackup;
}

export type NotesDrawerOptions = Readonly<{
  realms: readonly string[];
  win?: Window;
  fetch?: typeof boundedFetch;
  topAnchor?: () => HTMLElement | null;
  onOpenChange?: (open: boolean) => void;
  onToast?: (message: string) => void;
  composerBridge?: ReviewComposerBridge;
  initialScope?: string;
  /** Optional hook run after Markdown preview DOM is rendered (used by Mermaid preview). */
  onPreviewRendered?: (container: HTMLElement) => void;
  /** Optional debounce overrides for deterministic unit/browser tests. */
  idleSaveMs?: number;
  maxWaitSaveMs?: number;
}>;

let notesInstanceSeq = 0;

function readDocumentStyleNonce(doc: Document): string | undefined {
  const el = doc.querySelector<HTMLMetaElement>('meta[name="persea-style-nonce"]');
  const value = el?.content?.trim() ?? "";
  return /^[A-Za-z0-9+/=_-]{16,64}$/.test(value) ? value : undefined;
}

function clampFontSize(raw: number, coarse: boolean): number {
  const minPx = coarse ? 16 : 12;
  if (!Number.isFinite(raw)) return coarse ? 16 : 14;
  return Math.round(Math.min(24, Math.max(minPx, raw)));
}

function deriveClientTitle(name: string, content: string): string {
  for (const rawLine of content.replace(/\r\n?/g, "\n").split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const stripped = line.replace(/^#{1,6}\s+/, "").trim();
    if (stripped) return [...stripped].slice(0, 120).join("");
  }
  return name.replace(/\.md$/, "");
}

function tabKey(realm: string, name: string): string {
  return `${realm}/${name}`;
}

function parseTabKey(key: string): Readonly<{ realm: string; name: string }> | undefined {
  const idx = key.indexOf("/");
  if (idx <= 0 || idx >= key.length - 1) return undefined;
  return Object.freeze({ realm: key.slice(0, idx), name: key.slice(idx + 1) });
}

function formatRelativeTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return "just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

/**
 * Durable per-realm Markdown Notes drawer built on `DockedDrawer` (left dock
 * default). Supports workspace-scoped multi-tabs, All Notes browser, custom
 * titles, debounced SSD-friendly saves with local recovery backup, strict
 * append-only merge + conflict bar, 10s Delete Undo, parse5 smart Markdown
 * paste, and realm-checked Send to Terminal Composer.
 */
export class NotesDrawer {
  readonly element: HTMLElement;

  private readonly win: Window;
  private readonly doc: Document;
  private readonly fetcher: typeof boundedFetch;
  private readonly drawer: DockedDrawer;
  private readonly notesId: string;
  private readonly fontStyleEl: HTMLStyleElement;
  private readonly idleSaveMs: number;
  private readonly maxWaitSaveMs: number;

  // Root & structural DOM
  private readonly rootEl: HTMLDivElement;
  private readonly tabsWrapEl: HTMLDivElement;
  private readonly newBtn: HTMLButtonElement;
  private readonly allBtn: HTMLButtonElement;
  private readonly previewBtn: HTMLButtonElement;
  private readonly sendBtn: HTMLButtonElement;
  private readonly overflowBtn: HTMLButtonElement;
  private readonly closeBtn: HTMLButtonElement;

  private readonly renameBar: HTMLFormElement;
  private readonly renameInput: HTMLInputElement;
  private readonly conflictBanner: HTMLDivElement;
  private readonly recoveryBanner: HTMLDivElement;
  private readonly undoBanner: HTMLDivElement;
  private readonly undoMsgEl: HTMLSpanElement;

  private readonly allPopover: HTMLDivElement;
  private readonly allSearchInput: HTMLInputElement;
  private readonly allRealmSelect: HTMLSelectElement;
  private readonly allListEl: HTMLDivElement;
  private readonly sendPopover: HTMLDivElement;
  private readonly overflowPopover: HTMLDivElement;

  private readonly editorEl: HTMLTextAreaElement;
  private readonly previewEl: HTMLDivElement;
  private readonly emptyEl: HTMLDivElement;
  private readonly pathEl: HTMLElement;
  private readonly statusEl: HTMLSpanElement;

  private readonly cleanup: Array<() => void> = [];
  private readonly mermaidHandle: SharedMermaidPreviewHandle;
  private previewMermaidAbort?: AbortController;

  private editorPrefs: NotesEditorPrefs;
  private currentScope: string;
  private activeRealm: string;
  private mode: "edit" | "preview" = "edit";
  private openPopover: "none" | "all" | "send" | "overflow" = "none";
  private renamingKey?: string;
  private disposed = false;
  private hydrating = false;
  private hydrationGen = 0;
  private resolvingConflict = false;

  private tabs: TabState[] = [];
  private activeTabKey?: string;
  private allItems: NoteSummary[] = [];
  private activeSendTargetId?: string;
  private shiftPastePending = false;

  private idleTimer?: ReturnType<typeof setTimeout>;
  private maxWaitTimer?: ReturnType<typeof setTimeout>;
  private backupTimer?: ReturnType<typeof setTimeout>;
  private pendingBackup?: Readonly<{ key: string; content: string; baseSha: string }>;
  private saveChain: Promise<void> = Promise.resolve();
  private undoTrash?: Readonly<{ realm: string; trashId: string; title: string }>;
  private undoTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly options: NotesDrawerOptions) {
    this.win = options.win ?? window;
    this.doc = this.win.document;
    this.fetcher = options.fetch ?? boundedFetch;
    this.idleSaveMs = options.idleSaveMs ?? NOTES_IDLE_SAVE_MS;
    this.maxWaitSaveMs = options.maxWaitSaveMs ?? NOTES_MAX_WAIT_SAVE_MS;
    this.currentScope = options.initialScope || "standalone";
    this.activeRealm = options.realms[0] ?? "";
    notesInstanceSeq += 1;
    this.notesId = `n${notesInstanceSeq}`;
    this.editorPrefs = this.readEditorPrefs();
    this.mermaidHandle = acquireMermaidPreviewClient(this.win);
    if (typeof MutationObserver === "function" && this.doc.body) {
      const themeObs = new MutationObserver(() => {
        if (this.disposed || !this.drawer.isOpen || this.mode !== "preview") return;
        if (this.previewEl.querySelector('.persea-mermaid, pre[data-fence="mermaid"]')) {
          this.renderPreviewIfVisible();
        }
      });
      themeObs.observe(this.doc.body, { attributes: true, attributeFilter: ["data-ws-theme", "data-persea-theme"] });
      this.cleanup.push(() => themeObs.disconnect());
    }

    const styleEl = this.doc.createElement("style");
    styleEl.dataset.perseaNotesStyle = this.notesId;
    const nonce = readDocumentStyleNonce(this.doc);
    if (nonce) styleEl.setAttribute("nonce", nonce);
    (this.doc.head ?? this.doc.documentElement).append(styleEl);
    this.fontStyleEl = styleEl;

    this.drawer = new DockedDrawer({
      storageKey: DRAWER_PREFS_KEY,
      defaultSide: "left",
      defaultWidthPct: 45,
      ariaLabel: "Notes",
      resizeLabel: "Resize notes drawer",
      extraClass: "persea-notes-drawer",
      contentExtraClass: "persea-notes-drawer__content",
      resizeExtraClass: "persea-notes-drawer__resize",
      win: this.win,
      fitMobileVisualViewport: true,
      ...(options.topAnchor ? { topAnchor: options.topAnchor } : {}),
      onOpenChange: (open) => {
        if (!open) {
          this.closePopovers();
          this.cancelRename();
          this.clearPreviewMermaid();
          void this.flushActiveSave();
        } else if (this.mode === "preview") {
          this.renderPreviewIfVisible();
        }
        options.onOpenChange?.(open);
      },
      onGeometryChange: (prefs) => this.syncOverflowGeometry(prefs),
      onEscape: () => this.handleDrawerEscape(),
    });
    this.element = this.drawer.element;

    const root = this.doc.createElement("div");
    root.className = "persea-notes";
    root.dataset.notesId = this.notesId;
    this.rootEl = root;

    // --- Header (single non-wrapping row) ---
    const header = this.doc.createElement("div");
    header.className = "persea-notes__header";

    const tabsWrap = this.doc.createElement("div");
    tabsWrap.className = "persea-notes__tabs-wrap";
    tabsWrap.setAttribute("role", "tablist");
    tabsWrap.setAttribute("aria-label", "Open notes");
    this.tabsWrapEl = tabsWrap;

    const newBtn = this.makeBtn("+", "New note", "persea-notes__btn persea-notes__btn--icon persea-notes__new");
    newBtn.addEventListener("click", () => {
      this.closePopovers();
      this.createNewTab();
    });
    this.newBtn = newBtn;

    const allBtn = this.makeBtn("All \u25be", "Browse all notes", "persea-notes__btn persea-notes__all");
    allBtn.setAttribute("aria-haspopup", "dialog");
    allBtn.setAttribute("aria-expanded", "false");
    allBtn.addEventListener("click", () => {
      void this.togglePopover("all");
    });
    this.allBtn = allBtn;

    const controls = this.doc.createElement("div");
    controls.className = "persea-notes__controls";

    const previewBtn = this.makeBtn("Preview", "Toggle Markdown preview", "persea-notes__btn persea-notes__preview-toggle");
    previewBtn.setAttribute("aria-pressed", "false");
    previewBtn.addEventListener("click", () => {
      this.setMode(this.mode === "edit" ? "preview" : "edit");
    });
    this.previewBtn = previewBtn;

    const sendBtn = this.makeBtn("Send \u25be", "Send note path or text to terminal", "persea-notes__btn persea-notes__send");
    sendBtn.setAttribute("aria-haspopup", "menu");
    sendBtn.setAttribute("aria-expanded", "false");
    sendBtn.addEventListener("click", () => {
      void this.togglePopover("send");
    });
    this.sendBtn = sendBtn;

    const overflowBtn = this.makeBtn("\u22ef", "Note options", "persea-notes__btn persea-notes__btn--icon persea-notes__overflow");
    overflowBtn.setAttribute("aria-haspopup", "menu");
    overflowBtn.setAttribute("aria-expanded", "false");
    overflowBtn.addEventListener("click", () => {
      void this.togglePopover("overflow");
    });
    this.overflowBtn = overflowBtn;

    const closeBtn = this.makeBtn("\u00d7", "Close notes", "persea-notes__btn persea-notes__btn--icon persea-notes__close");
    closeBtn.addEventListener("click", () => this.close());
    this.closeBtn = closeBtn;

    controls.append(previewBtn, sendBtn, overflowBtn, closeBtn);
    header.append(tabsWrap, newBtn, allBtn, controls);

    // --- Inline rename bar ---
    const renameBar = this.doc.createElement("form");
    renameBar.className = "persea-notes__rename-bar";
    renameBar.hidden = true;
    const renameInput = this.doc.createElement("input");
    renameInput.type = "text";
    renameInput.className = "persea-notes__rename-input";
    renameInput.maxLength = 120;
    renameInput.placeholder = "Custom note title (leave empty for auto-title)";
    renameInput.setAttribute("aria-label", "Custom note title");
    const renameSaveBtn = this.makeBtn("Save title", "Save custom title", "persea-notes__btn persea-notes__btn--primary");
    renameSaveBtn.type = "submit";
    const renameCancelBtn = this.makeBtn("Cancel", "Cancel rename", "persea-notes__btn");
    renameCancelBtn.addEventListener("click", () => this.cancelRename());
    renameBar.addEventListener("submit", (event) => {
      event.preventDefault();
      void this.commitRename();
    });
    renameBar.append(renameInput, renameSaveBtn, renameCancelBtn);
    this.renameBar = renameBar;
    this.renameInput = renameInput;

    // --- Conflict banner ---
    const conflictBanner = this.doc.createElement("div");
    conflictBanner.className = "persea-notes__banner persea-notes__conflict";
    conflictBanner.hidden = true;
    conflictBanner.setAttribute("role", "alert");
    const conflictText = this.doc.createElement("span");
    conflictText.textContent = "This note changed on disk (for example, edited by an agent).";
    const conflictActions = this.doc.createElement("div");
    conflictActions.className = "persea-notes__banner-actions";
    const keepBothBtn = this.makeBtn("Keep both", "Save local edits as a new note and reload disk", "persea-notes__btn persea-notes__btn--primary");
    keepBothBtn.addEventListener("click", () => { void this.resolveConflictKeepBoth(); });
    const overwriteBtn = this.makeBtn("Overwrite", "Overwrite disk with local edits", "persea-notes__btn persea-notes__btn--danger");
    overwriteBtn.addEventListener("click", () => { void this.resolveConflictOverwrite(); });
    const reloadDiskBtn = this.makeBtn("Reload disk", "Discard local edits and load disk version", "persea-notes__btn");
    reloadDiskBtn.addEventListener("click", () => { this.resolveConflictReloadDisk(); });
    conflictActions.append(keepBothBtn, overwriteBtn, reloadDiskBtn);
    conflictBanner.append(conflictText, conflictActions);
    this.conflictBanner = conflictBanner;

    // --- Recovery banner ---
    const recoveryBanner = this.doc.createElement("div");
    recoveryBanner.className = "persea-notes__banner persea-notes__recovery";
    recoveryBanner.hidden = true;
    const recoveryText = this.doc.createElement("span");
    recoveryText.textContent = "Recovered an unsaved local draft for this note.";
    const recoveryActions = this.doc.createElement("div");
    recoveryActions.className = "persea-notes__banner-actions";
    const restoreDraftBtn = this.makeBtn("Restore draft", "Restore local draft into editor", "persea-notes__btn persea-notes__btn--primary");
    restoreDraftBtn.addEventListener("click", () => { this.applyRecoveredDraft(); });
    const discardDraftBtn = this.makeBtn("Discard", "Discard local draft backup", "persea-notes__btn");
    discardDraftBtn.addEventListener("click", () => { this.discardRecoveredDraft(); });
    recoveryActions.append(restoreDraftBtn, discardDraftBtn);
    recoveryBanner.append(recoveryText, recoveryActions);
    this.recoveryBanner = recoveryBanner;

    // --- Undo delete banner ---
    const undoBanner = this.doc.createElement("div");
    undoBanner.className = "persea-notes__banner persea-notes__undo";
    undoBanner.hidden = true;
    undoBanner.setAttribute("role", "status");
    const undoMsg = this.doc.createElement("span");
    this.undoMsgEl = undoMsg;
    const undoActions = this.doc.createElement("div");
    undoActions.className = "persea-notes__banner-actions";
    const undoBtn = this.makeBtn("Undo", "Restore deleted note", "persea-notes__btn persea-notes__btn--primary");
    undoBtn.addEventListener("click", () => { void this.undoLastDelete(); });
    const undoDismissBtn = this.makeBtn("\u00d7", "Dismiss", "persea-notes__btn persea-notes__btn--icon");
    undoDismissBtn.addEventListener("click", () => this.clearUndoBanner());
    undoActions.append(undoBtn, undoDismissBtn);
    undoBanner.append(undoMsg, undoActions);
    this.undoBanner = undoBanner;

    // --- Popover: All notes ---
    const allPopover = this.doc.createElement("div");
    allPopover.className = "persea-notes__popover persea-notes__popover--left persea-notes__all-popover";
    allPopover.hidden = true;
    allPopover.setAttribute("role", "dialog");
    allPopover.setAttribute("aria-label", "All notes");
    const allHead = this.doc.createElement("div");
    allHead.className = "persea-notes__popover-head";
    const allSearch = this.doc.createElement("input");
    allSearch.type = "search";
    allSearch.className = "persea-notes__search";
    allSearch.placeholder = "Filter notes…";
    allSearch.setAttribute("aria-label", "Filter notes");
    allSearch.addEventListener("input", () => this.renderAllList());
    const allRealmSelect = this.doc.createElement("select");
    allRealmSelect.className = "persea-notes__realm-select";
    allRealmSelect.setAttribute("aria-label", "Notes realm");
    for (const r of options.realms) {
      const opt = this.doc.createElement("option");
      opt.value = r;
      opt.textContent = r;
      allRealmSelect.append(opt);
    }
    allRealmSelect.value = this.activeRealm;
    allRealmSelect.hidden = options.realms.length <= 1;
    allRealmSelect.addEventListener("change", () => {
      this.activeRealm = allRealmSelect.value;
      void this.refreshAllList();
    });
    allHead.append(allSearch, allRealmSelect);
    const allList = this.doc.createElement("div");
    allList.className = "persea-notes__list";
    allPopover.append(allHead, allList);
    this.allPopover = allPopover;
    this.allSearchInput = allSearch;
    this.allRealmSelect = allRealmSelect;
    this.allListEl = allList;

    // --- Popover: Send ---
    const sendPopover = this.doc.createElement("div");
    sendPopover.className = "persea-notes__popover persea-notes__send-popover";
    sendPopover.hidden = true;
    sendPopover.setAttribute("role", "menu");
    sendPopover.setAttribute("aria-label", "Send note");
    this.sendPopover = sendPopover;

    // --- Popover: Overflow (⋯) ---
    const overflowPopover = this.doc.createElement("div");
    overflowPopover.className = "persea-notes__popover persea-notes__overflow-popover";
    overflowPopover.hidden = true;
    overflowPopover.setAttribute("role", "menu");
    overflowPopover.setAttribute("aria-label", "Note options");
    this.overflowPopover = overflowPopover;

    // --- Body ---
    const body = this.doc.createElement("div");
    body.className = "persea-notes__body";

    const editor = this.doc.createElement("textarea");
    editor.className = "persea-notes__editor";
    editor.placeholder = "Write Markdown notes… Paste formatted text (Ctrl+V) or plain text (Ctrl+Shift+V).";
    editor.setAttribute("aria-label", "Note editor");
    editor.addEventListener("input", () => this.handleEditorInput());
    editor.addEventListener("blur", () => { void this.flushActiveSave(); });
    editor.addEventListener("keydown", (event) => this.handleEditorKeyDown(event));
    editor.addEventListener("paste", (event) => this.handleEditorPaste(event));
    this.editorEl = editor;

    const preview = this.doc.createElement("div");
    preview.className = "persea-notes__preview";
    preview.hidden = true;
    preview.tabIndex = 0;
    this.previewEl = preview;

    const empty = this.doc.createElement("div");
    empty.className = "persea-notes__empty";
    empty.textContent = "No note open. Click + to start a new note or open one from All.";
    empty.hidden = true;
    this.emptyEl = empty;

    body.append(editor, preview, empty);

    // --- Footer ---
    const footer = this.doc.createElement("div");
    footer.className = "persea-notes__footer";
    const pathEl = this.doc.createElement("code");
    pathEl.className = "persea-notes__path";
    pathEl.title = "Click to copy note path";
    pathEl.addEventListener("click", () => { void this.copyActivePath(); });
    this.pathEl = pathEl;
    const statusEl = this.doc.createElement("span");
    statusEl.className = "persea-notes__status";
    statusEl.setAttribute("aria-live", "polite");
    statusEl.textContent = "Saved";
    this.statusEl = statusEl;
    footer.append(pathEl, statusEl);

    root.append(
      header,
      renameBar,
      conflictBanner,
      recoveryBanner,
      undoBanner,
      allPopover,
      sendPopover,
      overflowPopover,
      body,
      footer,
    );
    this.drawer.content.append(root);

    this.applyEditorPrefs();
    this.renderOverflowMenu();
    this.renderActiveTab();

    // Outside-click dismisses open popovers inside drawer.
    const onRootPointerDown = (event: PointerEvent) => {
      if (this.openPopover === "none") return;
      const target = event.target as Node | null;
      if (!target) return;
      if (
        this.allPopover.contains(target)
        || this.sendPopover.contains(target)
        || this.overflowPopover.contains(target)
        || this.allBtn.contains(target)
        || this.sendBtn.contains(target)
        || this.overflowBtn.contains(target)
      ) {
        return;
      }
      this.closePopovers();
    };
    root.addEventListener("pointerdown", onRootPointerDown);

    const onVisibilityChange = () => {
      if (this.doc.visibilityState === "hidden") {
        this.flushKeepaliveOnUnload();
      } else if (this.drawer.isOpen) {
        void this.refreshActiveFromDisk();
      }
    };
    const onPageHide = () => {
      this.flushKeepaliveOnUnload();
    };
    this.doc.addEventListener("visibilitychange", onVisibilityChange);
    this.win.addEventListener("pagehide", onPageHide);
    this.cleanup.push(
      () => root.removeEventListener("pointerdown", onRootPointerDown),
      () => this.doc.removeEventListener("visibilitychange", onVisibilityChange),
      () => this.win.removeEventListener("pagehide", onPageHide),
    );
  }

  get isOpen(): boolean { return this.drawer.isOpen; }
  get side(): DrawerSide { return this.drawer.side; }
  get widthPct(): number { return this.drawer.widthPct; }

  isCoveringViewport(): boolean { return this.drawer.isCoveringViewport(); }
  containsFocus(): boolean { return this.drawer.containsFocus(); }

  open(opts?: Readonly<{ realm?: string; focus?: boolean }>): boolean {
    if (this.disposed || this.options.realms.length === 0) return false;
    if (opts?.realm && this.options.realms.includes(opts.realm)) {
      this.activeRealm = opts.realm;
      this.allRealmSelect.value = opts.realm;
    }
    const focusBefore = this.doc.activeElement;
    const shown = this.drawer.show();
    if (!shown) return false;
    void this.ensureScopeHydrated().then(() => {
      if (this.disposed || !this.drawer.isOpen) return;
      if (opts?.focus === false) return;
      const nowActive = this.doc.activeElement;
      if (nowActive !== focusBefore && nowActive !== this.doc.body && !this.element.contains(nowActive)) {
        return;
      }
      if (this.mode === "edit" && !this.editorEl.hidden) {
        this.editorEl.focus({ preventScroll: true });
      } else if (!this.previewEl.hidden) {
        this.previewEl.focus({ preventScroll: true });
      }
    }).catch(() => {
      if (!this.disposed) this.setStatus("Failed to load notes");
    });
    return true;
  }

  toggle(defaultRealm?: string): boolean {
    if (this.disposed) return false;
    if (this.isOpen) {
      this.close();
      return false;
    }
    return this.open({ ...(defaultRealm ? { realm: defaultRealm } : {}), focus: true });
  }

  close(): void {
    this.drawer.close();
  }

  setWorkspaceScope(scope: string | undefined): void {
    const normalized = scope || "standalone";
    if (normalized === this.currentScope) return;
    this.flushPendingDraftBackup();
    void this.flushAllDirtyTabs();
    this.closePopovers();
    this.cancelRename();
    this.hydrationGen += 1;
    this.hydrating = false;
    this.currentScope = normalized;
    this.tabs = [];
    this.activeTabKey = undefined;
    this.renderTabs();
    this.renderActiveTab();
    if (this.drawer.isOpen) {
      void this.ensureScopeHydrated().catch(() => {
        if (!this.disposed) this.setStatus("Failed to load notes");
      });
    }
  }

  migrateWorkspaceScope(fromScope: string, toScope: string): void {
    if (!fromScope || !toScope || fromScope === toScope) return;
    const allScopes = this.readAllScopeTabs();
    const prev = allScopes[fromScope];
    if (prev) {
      allScopes[toScope] = prev;
      delete allScopes[fromScope];
      this.writeAllScopeTabs(allScopes);
    }
    if (this.currentScope === fromScope) {
      this.currentScope = toScope;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.flushPendingDraftBackup();
    this.flushKeepaliveOnUnload();
    this.clearSaveTimers();
    this.clearUndoBanner();
    this.clearPreviewMermaid();
    this.hydrationGen += 1;
    this.disposed = true;
    for (const fn of this.cleanup.splice(0)) fn();
    this.mermaidHandle.release();
    this.drawer.dispose();
    this.fontStyleEl.remove();
  }

  // --- Scope hydration & tab lifecycle ---

  private async ensureScopeHydrated(): Promise<void> {
    if (this.tabs.length > 0) {
      await this.refreshActiveFromDisk();
      return;
    }
    const gen = ++this.hydrationGen;
    const scopeAtStart = this.currentScope;
    this.hydrating = true;
    this.renderActiveTab();
    try {
      const allScopes = this.readAllScopeTabs();
      const saved = allScopes[scopeAtStart];
      if (saved && saved.open.length > 0) {
        const loaded: TabState[] = [];
        for (const key of saved.open.slice(0, MAX_TABS_PER_SCOPE)) {
          const parsed = parseTabKey(key);
          if (!parsed || !this.options.realms.includes(parsed.realm)) continue;
          const tab = await this.loadNoteIntoTab(parsed.realm, parsed.name);
          if (this.disposed || this.hydrationGen !== gen) return;
          if (tab) loaded.push(tab);
        }
        if (loaded.length > 0) {
          this.hydrating = false;
          this.tabs = loaded;
          const preferred = saved.active && loaded.some((t) => t.key === saved.active) ? saved.active : loaded[0]!.key;
          this.activeTabKey = preferred;
          this.persistScopeTabs();
          this.renderTabs();
          this.renderActiveTab();
          return;
        }
      }
      // No saved tabs for this scope: check existing notes in active realm.
      const realm = this.activeRealm || this.options.realms[0] || "";
      if (!realm) {
        this.hydrating = false;
        this.renderActiveTab();
        return;
      }
      const listed = await listNotes(realm, { fetch: this.fetcher });
      if (this.disposed || this.hydrationGen !== gen) return;
      if (listed.ok && listed.data.items.length > 0) {
        this.allItems = [...listed.data.items];
        const newest = listed.data.items[0]!;
        const tab = await this.loadNoteIntoTab(realm, newest.name);
        if (this.disposed || this.hydrationGen !== gen) return;
        if (tab) {
          this.hydrating = false;
          this.tabs = [tab];
          this.activeTabKey = tab.key;
          this.persistScopeTabs();
          this.renderTabs();
          this.renderActiveTab();
          return;
        }
      }
      this.hydrating = false;
      // Empty realm: start with a fresh unsaved draft tab ready to type (no empty SSD write until needed).
      this.createNewTab(realm);
    } catch {
      if (this.disposed || this.hydrationGen !== gen) return;
      this.hydrating = false;
      this.createNewTab(this.activeRealm || this.options.realms[0] || "");
      this.setStatus("Offline — new draft");
    }
  }

  private async loadNoteIntoTab(realm: string, name: string): Promise<TabState | undefined> {
    const key = tabKey(realm, name);
    try {
      const res = await getNoteDoc(realm, name, { fetch: this.fetcher });
      if (res.status === "not_found") {
        // Recover new note created while offline (baseSha === "").
        const offlineDraft = this.readDraftBackup(key);
        if (offlineDraft && offlineDraft.baseSha === "") {
          const derived = deriveClientTitle(name, offlineDraft.content);
          return {
            key,
            realm,
            name,
            path: "",
            title: "",
            derivedTitle: derived,
            displayTitle: derived,
            sha256: "",
            persisted: false,
            content: offlineDraft.content,
            lastSavedContent: "",
            dirty: offlineDraft.content.length > 0,
            saving: false,
          };
        }
        return undefined;
      }
      if (res.status !== "ok") return undefined;
      const doc = res.doc;
      const backup = this.readDraftBackup(key);
      let recoveredDraft: LocalDraftBackup | undefined;
      if (backup) {
        if (backup.content === doc.content) {
          this.deleteDraftBackup(key);
        } else {
          recoveredDraft = backup;
        }
      }
      return {
        key,
        realm,
        name: doc.name,
        path: doc.path,
        title: doc.title ?? "",
        derivedTitle: doc.derived_title,
        displayTitle: doc.display_title,
        sha256: doc.sha256,
        persisted: true,
        content: doc.content,
        lastSavedContent: doc.content,
        dirty: false,
        saving: false,
        ...(recoveredDraft ? { recoveredDraft } : {}),
      };
    } catch {
      const offlineDraft = this.readDraftBackup(key);
      if (offlineDraft && offlineDraft.baseSha === "") {
        const derived = deriveClientTitle(name, offlineDraft.content);
        return {
          key,
          realm,
          name,
          path: "",
          title: "",
          derivedTitle: derived,
          displayTitle: derived,
          sha256: "",
          persisted: false,
          content: offlineDraft.content,
          lastSavedContent: "",
          dirty: offlineDraft.content.length > 0,
          saving: false,
        };
      }
      return undefined;
    }
  }

  private evictOldestTabIfFull(): void {
    while (this.tabs.length > MAX_TABS_PER_SCOPE) {
      // Prefer evicting the oldest clean non-active tab first.
      let evictIdx = this.tabs.findIndex((t) => !t.dirty && t.key !== this.activeTabKey);
      if (evictIdx < 0) {
        evictIdx = this.tabs.findIndex((t) => t.key !== this.activeTabKey);
      }
      if (evictIdx < 0) evictIdx = 0;
      const [evicted] = this.tabs.splice(evictIdx, 1);
      if (evicted?.dirty) {
        void this.saveTabSerialized(evicted, false);
      }
    }
  }

  private createNewTab(realmOverride?: string): void {
    const realm = realmOverride || this.activeTab()?.realm || this.activeRealm || this.options.realms[0] || "";
    if (!realm) return;
    if (this.options.realms.includes(realm)) {
      this.activeRealm = realm;
      this.allRealmSelect.value = realm;
    }
    void this.flushActiveSave();
    const name = generateNoteFilename();
    const key = tabKey(realm, name);
    const derived = deriveClientTitle(name, "");
    const tab: TabState = {
      key,
      realm,
      name,
      path: "",
      title: "",
      derivedTitle: derived,
      displayTitle: derived,
      sha256: "",
      persisted: false,
      content: "",
      lastSavedContent: "",
      dirty: false,
      saving: false,
    };
    this.tabs.push(tab);
    this.activeTabKey = key;
    this.evictOldestTabIfFull();
    this.setMode("edit");
    this.persistScopeTabs();
    this.renderTabs();
    this.renderActiveTab();
    this.setStatus("New draft");
    this.editorEl.focus({ preventScroll: true });
  }

  private activeTab(): TabState | undefined {
    if (!this.activeTabKey) return undefined;
    return this.tabs.find((t) => t.key === this.activeTabKey);
  }

  private async selectTab(key: string): Promise<void> {
    if (key === this.activeTabKey) return;
    this.flushPendingDraftBackup();
    const prevTab = this.activeTab();
    if (prevTab?.dirty && !prevTab.conflictRemote) {
      await this.saveTabSerialized(prevTab, false);
    }
    if (this.disposed) return;
    this.cancelRename();
    this.activeTabKey = key;
    const nextTab = this.activeTab();
    if (nextTab && this.options.realms.includes(nextTab.realm)) {
      this.activeRealm = nextTab.realm;
      this.allRealmSelect.value = nextTab.realm;
    }
    this.persistScopeTabs();
    this.renderTabs();
    this.renderActiveTab();
    try {
      await this.refreshActiveFromDisk();
    } catch {
      if (!this.disposed) this.setStatus("Offline");
    }
  }

  private async openExistingNote(realm: string, name: string): Promise<void> {
    const key = tabKey(realm, name);
    const existing = this.tabs.find((t) => t.key === key);
    if (existing) {
      this.closePopovers();
      await this.selectTab(key);
      return;
    }
    this.flushPendingDraftBackup();
    await this.flushActiveSave();
    const tab = await this.loadNoteIntoTab(realm, name);
    if (!tab || this.disposed) return;
    this.tabs.push(tab);
    this.activeTabKey = tab.key;
    this.evictOldestTabIfFull();
    this.closePopovers();
    this.persistScopeTabs();
    this.renderTabs();
    this.renderActiveTab();
  }

  private async closeTab(key: string, skipSave = false): Promise<void> {
    const idx = this.tabs.findIndex((t) => t.key === key);
    if (idx < 0) return;
    const target = this.tabs[idx]!;
    if (!skipSave && target.dirty && !target.conflictRemote) {
      this.flushPendingDraftBackup();
      await this.saveTabSerialized(target, false);
    }
    const currentIdx = this.tabs.findIndex((t) => t.key === key);
    if (currentIdx < 0) return;
    this.tabs.splice(currentIdx, 1);
    if (this.activeTabKey === key) {
      const next = this.tabs[Math.min(currentIdx, this.tabs.length - 1)];
      this.activeTabKey = next?.key;
    }
    this.persistScopeTabs();
    this.renderTabs();
    this.renderActiveTab();
  }

  // --- Editor input, paste & keyboard ---

  private handleEditorInput(): void {
    const tab = this.activeTab();
    if (!tab) return;
    tab.content = this.editorEl.value;
    tab.derivedTitle = deriveClientTitle(tab.name, tab.content);
    tab.displayTitle = tab.title || tab.derivedTitle;
    tab.dirty = tab.content !== tab.lastSavedContent;
    if (tab.dirty) {
      this.scheduleDraftBackup(tab.key, tab.content, tab.sha256);
      this.persistScopeTabs();
      this.setStatus("Unsaved");
      this.scheduleSave();
    } else {
      this.deleteDraftBackup(tab.key);
      this.clearSaveTimers();
      this.setStatus(tab.persisted ? "Saved" : "New draft");
    }
    this.renderTabs();
  }

  private handleEditorKeyDown(event: KeyboardEvent): void {
    const mod = event.ctrlKey || event.metaKey;
    if (mod && (event.key === "s" || event.key === "S") && !event.altKey) {
      event.preventDefault();
      void this.flushActiveSave(true);
      return;
    }
    if (mod && event.shiftKey && (event.key === "v" || event.key === "V")) {
      this.shiftPastePending = true;
      setTimeout(() => { this.shiftPastePending = false; }, 100);
    }
  }

  private handleEditorPaste(event: ClipboardEvent): void {
    const cd = event.clipboardData;
    if (!cd) return;
    const forcePlain = this.shiftPastePending || this.editorPrefs.pasteMode === "plain";
    this.shiftPastePending = false;
    const plain = cd.getData("text/plain") ?? "";
    const html = forcePlain ? "" : (cd.getData("text/html") ?? "");

    if (forcePlain) {
      const cleaned = stripAnsiEscapes(plain);
      if (cleaned !== plain) {
        event.preventDefault();
        insertTextIntoTextarea(this.editorEl, cleaned);
        this.handleEditorInput();
      }
      return;
    }
    const converted = convertClipboardToMarkdown(html, plain);
    if (converted.usedHtml || converted.text !== plain) {
      event.preventDefault();
      insertTextIntoTextarea(this.editorEl, converted.text);
      this.handleEditorInput();
    }
  }

  // --- SSD-friendly debounced saving & conflict handling ---

  private scheduleSave(): void {
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      void this.flushActiveSave();
    }, this.idleSaveMs);
    if (this.maxWaitTimer === undefined) {
      this.maxWaitTimer = setTimeout(() => {
        this.maxWaitTimer = undefined;
        void this.flushActiveSave();
      }, this.maxWaitSaveMs);
    }
  }

  private clearSaveTimers(): void {
    if (this.idleTimer !== undefined) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
    if (this.maxWaitTimer !== undefined) {
      clearTimeout(this.maxWaitTimer);
      this.maxWaitTimer = undefined;
    }
  }

  private async saveTabSerialized(tab: TabState, forceCreateEmpty: boolean): Promise<boolean> {
    if (!tab.dirty && (tab.persisted || !forceCreateEmpty)) {
      return true;
    }
    if (tab.conflictRemote) {
      return false;
    }
    let ok = true;
    this.saveChain = this.saveChain.then(async () => {
      ok = await this.saveTabNow(tab, forceCreateEmpty);
    });
    await this.saveChain;
    return ok;
  }

  private async flushAllDirtyTabs(): Promise<void> {
    this.clearSaveTimers();
    for (const tab of [...this.tabs]) {
      if (tab.dirty && !tab.conflictRemote) {
        await this.saveTabSerialized(tab, false);
      }
    }
  }

  async flushActiveSave(forceCreateEmpty = false): Promise<boolean> {
    this.clearSaveTimers();
    this.flushPendingDraftBackup();
    const tab = this.activeTab();
    if (!tab) return true;
    return this.saveTabSerialized(tab, forceCreateEmpty);
  }

  private async saveTabNow(tab: TabState, forceCreateEmpty: boolean): Promise<boolean> {
    if (this.disposed) return false;
    if (!tab.dirty && (tab.persisted || !forceCreateEmpty)) return true;
    const payload = tab.content;
    if (utf8ByteLength(payload) > NOTE_MAX_BYTES) {
      this.setStatus("Too large (max 1 MiB)");
      this.options.onToast?.("Note exceeds 1 MiB limit; trim content to save.");
      return false;
    }
    const baseContent = tab.lastSavedContent;
    tab.saving = true;
    this.setStatus("Saving…");

    const condition = tab.persisted
      ? ({ kind: "replace", expectedSha: tab.sha256 } as const)
      : ({ kind: "create" } as const);

    try {
      const res = await putNoteDoc(tab.realm, tab.name, payload, condition, { fetch: this.fetcher });
      tab.saving = false;
      if (this.disposed) return false;

      if (res.status === "saved") {
        this.applySavedDoc(tab, res.doc, payload);
        this.setStatus("Saved");
        return true;
      }

      if (res.status === "conflict") {
        if (res.current) {
          const merged = strictAppendOnlyMerge(baseContent, payload, res.current.content);
          if (merged.ok) {
            if (merged.kind === "identical" || merged.kind === "remote_only") {
              this.applySavedDoc(tab, res.current, res.current.content);
              if (tab.key === this.activeTabKey) {
                this.editorEl.value = tab.content;
                this.renderPreviewIfVisible();
              }
              this.setStatus("Synced from disk");
              return true;
            }
            // Retry once cleanly against remote's latest SHA with the merged content.
            const retry = await putNoteDoc(
              tab.realm,
              tab.name,
              merged.merged,
              { kind: "replace", expectedSha: res.current.sha256 },
              { fetch: this.fetcher },
            );
            if (retry.status === "saved") {
              this.applySavedDoc(tab, retry.doc, payload);
              if (tab.key === this.activeTabKey) {
                const start = this.editorEl.selectionStart;
                this.editorEl.value = tab.content;
                this.editorEl.selectionStart = this.editorEl.selectionEnd = Math.min(start, tab.content.length);
                this.renderPreviewIfVisible();
              }
              this.setStatus("Merged remote append");
              return true;
            }
          }
          tab.conflictRemote = res.current;
          this.renderBanners();
          this.setStatus("Conflict — choose Keep both or Overwrite");
          return false;
        }
        // Name reservation conflict on create — pick a fresh filename automatically!
        if (!tab.persisted) {
          const oldKey = tab.key;
          this.deleteDraftBackup(oldKey);
          tab.name = generateNoteFilename();
          tab.key = tabKey(tab.realm, tab.name);
          if (this.activeTabKey === oldKey) {
            this.activeTabKey = tab.key;
          }
          this.persistScopeTabs();
          return this.saveTabNow(tab, forceCreateEmpty);
        }
        this.setStatus("Conflict");
        return false;
      }

      const backedUp = this.writeDraftBackup(tab.key, tab.content, tab.sha256);
      const errCode = res.status === "error" ? res.code : res.status;
      this.setStatus(backedUp
        ? `Save failed (${errCode}) — backed up locally`
        : `Save failed (${errCode}) — draft too large for local backup`);
      return false;
    } catch {
      tab.saving = false;
      const backedUp = this.writeDraftBackup(tab.key, tab.content, tab.sha256);
      this.setStatus(backedUp
        ? "Offline — draft backed up locally"
        : "Offline — draft too large for local backup");
      return false;
    }
  }

  private applySavedDoc(tab: TabState, doc: NoteDocument, writtenPayload: string): void {
    tab.persisted = true;
    tab.path = doc.path;
    tab.sha256 = doc.sha256;
    tab.title = doc.title ?? "";
    tab.derivedTitle = doc.derived_title;
    tab.displayTitle = doc.display_title;
    tab.lastSavedContent = doc.content;
    tab.conflictRemote = undefined;
    // If user didn't type further while save was in flight, mark clean!
    if (tab.content === writtenPayload) {
      tab.content = doc.content;
      tab.dirty = false;
      this.deleteDraftBackup(tab.key);
    } else {
      tab.dirty = tab.content !== tab.lastSavedContent;
      if (tab.dirty) this.scheduleSave();
    }
    this.renderTabs();
    this.renderBanners();
    if (tab.key === this.activeTabKey) {
      this.pathEl.textContent = tab.path;
    }
  }

  private flushKeepaliveOnUnload(): void {
    this.clearSaveTimers();
    this.flushPendingDraftBackup();
    for (const tab of this.tabs) {
      if (!tab.dirty || tab.conflictRemote) continue;
      this.writeDraftBackup(tab.key, tab.content, tab.sha256);
      const payload = tab.content;
      if (utf8ByteLength(payload) > NOTE_KEEPALIVE_MAX_BYTES) continue;
      const condition = tab.persisted
        ? ({ kind: "replace", expectedSha: tab.sha256 } as const)
        : ({ kind: "create" } as const);
      void putNoteDoc(tab.realm, tab.name, payload, condition, {
        fetch: this.fetcher,
        keepalive: true,
        syncCsrfOnly: true,
      }).then((res) => {
        if (!this.disposed && res.status === "saved") {
          this.applySavedDoc(tab, res.doc, payload);
          if (tab.key === this.activeTabKey && !tab.dirty) {
            this.setStatus("Saved");
          }
        }
      }).catch(() => { /* localStorage backup remains */ });
    }
  }

  private async refreshActiveFromDisk(): Promise<void> {
    const tab = this.activeTab();
    if (!tab || !tab.persisted || tab.saving) return;
    let res;
    try {
      res = await getNoteDoc(tab.realm, tab.name, { fetch: this.fetcher, etag: tab.sha256 });
    } catch {
      return;
    }
    if (this.disposed || res.status !== "ok") return;
    const remote = res.doc;
    if (!tab.dirty) {
      tab.path = remote.path;
      tab.sha256 = remote.sha256;
      tab.title = remote.title ?? "";
      tab.derivedTitle = remote.derived_title;
      tab.displayTitle = remote.display_title;
      tab.content = remote.content;
      tab.lastSavedContent = remote.content;
      if (tab.key === this.activeTabKey) {
        this.editorEl.value = tab.content;
        this.pathEl.textContent = tab.path;
        this.renderPreviewIfVisible();
      }
      this.renderTabs();
      this.setStatus("Synced from disk");
      return;
    }
    const merged = strictAppendOnlyMerge(tab.lastSavedContent, tab.content, remote.content);
    if (merged.ok) {
      tab.sha256 = remote.sha256;
      tab.lastSavedContent = remote.content;
      tab.content = merged.merged;
      tab.dirty = tab.content !== tab.lastSavedContent;
      if (!tab.dirty) {
        this.deleteDraftBackup(tab.key);
      }
      if (tab.key === this.activeTabKey) {
        this.editorEl.value = tab.content;
        this.renderPreviewIfVisible();
      }
      this.setStatus(tab.dirty ? "Merged remote append" : "Synced from disk");
      if (tab.dirty) this.scheduleSave();
    } else {
      tab.conflictRemote = remote;
      this.renderBanners();
      this.setStatus("Conflict — changed on disk");
    }
  }

  // --- Conflict & recovery actions ---

  private async resolveConflictKeepBoth(): Promise<void> {
    if (this.resolvingConflict) return;
    const tab = this.activeTab();
    if (!tab || !tab.conflictRemote) return;
    this.resolvingConflict = true;
    try {
      const localContent = tab.content;
      const remote = tab.conflictRemote;
      const copyName = generateNoteFilename();
      const copyRes = await putNoteDoc(tab.realm, copyName, localContent, { kind: "create" }, { fetch: this.fetcher });
      if (this.disposed) return;
      if (copyRes.status !== "saved") {
        this.options.onToast?.("Could not create copy for local edits.");
        return;
      }
      // Reload remote cleanly into current tab and open local copy in a new tab.
      tab.conflictRemote = undefined;
      tab.sha256 = remote.sha256;
      tab.path = remote.path;
      tab.title = remote.title ?? "";
      tab.derivedTitle = remote.derived_title;
      tab.displayTitle = remote.display_title;
      tab.content = remote.content;
      tab.lastSavedContent = remote.content;
      tab.dirty = false;
      this.deleteDraftBackup(tab.key);
      if (tab.key === this.activeTabKey) {
        this.editorEl.value = tab.content;
        this.renderPreviewIfVisible();
      }
      this.renderTabs();
      this.renderBanners();
      await this.openExistingNote(tab.realm, copyRes.doc.name);
      this.options.onToast?.(`Kept both — local copy saved as ${copyRes.doc.name}`);
    } catch {
      if (!this.disposed) this.options.onToast?.("Could not create copy for local edits.");
    } finally {
      this.resolvingConflict = false;
    }
  }

  private async resolveConflictOverwrite(): Promise<void> {
    const tab = this.activeTab();
    if (!tab || !tab.conflictRemote) return;
    tab.sha256 = tab.conflictRemote.sha256;
    tab.lastSavedContent = tab.conflictRemote.content;
    tab.conflictRemote = undefined;
    tab.dirty = tab.content !== tab.lastSavedContent;
    this.renderBanners();
    await this.flushActiveSave();
  }

  private resolveConflictReloadDisk(): void {
    const tab = this.activeTab();
    if (!tab || !tab.conflictRemote) return;
    const remote = tab.conflictRemote;
    tab.conflictRemote = undefined;
    tab.sha256 = remote.sha256;
    tab.title = remote.title ?? "";
    tab.derivedTitle = remote.derived_title;
    tab.displayTitle = remote.display_title;
    tab.content = remote.content;
    tab.lastSavedContent = remote.content;
    tab.dirty = false;
    this.deleteDraftBackup(tab.key);
    if (tab.key === this.activeTabKey) {
      this.editorEl.value = tab.content;
      this.renderPreviewIfVisible();
    }
    this.renderTabs();
    this.renderBanners();
    this.setStatus("Reloaded from disk");
  }

  private applyRecoveredDraft(): void {
    const tab = this.activeTab();
    if (!tab || !tab.recoveredDraft) return;
    const draft = tab.recoveredDraft;
    tab.recoveredDraft = undefined;
    const diskChangedSinceDraft = tab.persisted && draft.baseSha !== "" && draft.baseSha !== tab.sha256;
    if (diskChangedSinceDraft) {
      // Never silently overwrite newer disk edits: route through conflict resolution.
      tab.conflictRemote = Object.freeze({
        realm: tab.realm,
        name: tab.name,
        path: tab.path,
        ...(tab.title ? { title: tab.title } : {}),
        derived_title: tab.derivedTitle,
        display_title: tab.displayTitle,
        sha256: tab.sha256,
        size: utf8ByteLength(tab.lastSavedContent),
        mtime_ms: Date.now(),
        content: tab.lastSavedContent,
      });
      tab.content = draft.content;
      tab.dirty = true;
      this.editorEl.value = tab.content;
      this.renderPreviewIfVisible();
      this.renderBanners();
      this.renderTabs();
      this.setStatus("Draft diverged from disk — choose Keep both or Overwrite");
      return;
    }
    tab.content = draft.content;
    tab.dirty = tab.content !== tab.lastSavedContent;
    this.editorEl.value = tab.content;
    this.renderPreviewIfVisible();
    this.renderBanners();
    this.renderTabs();
    if (tab.dirty) this.scheduleSave();
  }

  private discardRecoveredDraft(): void {
    const tab = this.activeTab();
    if (!tab) return;
    tab.recoveredDraft = undefined;
    this.deleteDraftBackup(tab.key);
    this.renderBanners();
  }

  // --- Rename, Delete & Undo ---

  private beginRename(tab: TabState): void {
    if (!tab.persisted) {
      void this.flushActiveSave(true).then((ok) => {
        if (ok && !this.disposed) this.beginRename(tab);
      });
      return;
    }
    this.closePopovers();
    this.renamingKey = tab.key;
    this.renameInput.value = tab.title;
    this.renameBar.hidden = false;
    this.renameInput.focus({ preventScroll: true });
    this.renameInput.select();
  }

  private cancelRename(restoreFocus = false): void {
    const hadFocus = this.doc.activeElement instanceof Node && this.renameBar.contains(this.doc.activeElement);
    this.renamingKey = undefined;
    this.renameBar.hidden = true;
    if (restoreFocus || hadFocus) {
      this.focusEditorOrDrawer();
    }
  }

  private async commitRename(): Promise<void> {
    const key = this.renamingKey;
    if (!key) return;
    const tab = this.tabs.find((t) => t.key === key);
    if (!tab) {
      this.cancelRename(true);
      return;
    }
    const nextTitle = this.renameInput.value.trim();
    try {
      const res = await mutateNote(tab.realm, {
        action: "set_title",
        name: tab.name,
        title: nextTitle,
        expected_title: tab.title,
      }, { fetch: this.fetcher });
      if (this.disposed) return;
      if (res.status === "ok") {
        tab.title = res.title ?? nextTitle;
        if (res.derivedTitle !== undefined) tab.derivedTitle = res.derivedTitle;
        tab.displayTitle = res.displayTitle ?? (tab.title || tab.derivedTitle);
        this.cancelRename(true);
        this.renderTabs();
        this.setStatus("Title updated");
        return;
      }
      if (res.status === "conflict") {
        // Broker omits `current_title` when custom title is empty (`omitempty`).
        tab.title = res.currentTitle ?? "";
        if (res.displayTitle !== undefined) tab.displayTitle = res.displayTitle;
        this.setStatus("Title changed elsewhere — press Save title to retry");
        this.renderTabs();
        return;
      }
      this.setStatus("Rename failed");
    } catch {
      if (!this.disposed) this.setStatus("Rename failed (offline)");
    }
  }

  private async deleteActiveNote(): Promise<void> {
    const tab = this.activeTab();
    if (!tab) return;
    this.closePopovers();
    if (!tab.persisted) {
      this.deleteDraftBackup(tab.key);
      tab.dirty = false;
      await this.closeTab(tab.key, true);
      return;
    }
    // Flush dirty edits before delete so Undo restores the latest content.
    if (tab.dirty && !tab.conflictRemote) {
      const saved = await this.flushActiveSave();
      if (!saved || this.disposed) return;
    }
    const titleLabel = tab.displayTitle;
    try {
      const res = await mutateNote(tab.realm, {
        action: "delete",
        name: tab.name,
        expected_sha: tab.sha256,
      }, { fetch: this.fetcher });
      if (this.disposed) return;
      if (res.status === "conflict" && res.current) {
        tab.conflictRemote = res.current;
        this.renderBanners();
        this.setStatus("Changed on disk before delete");
        return;
      }
      if (res.status !== "ok") {
        this.options.onToast?.("Could not delete note.");
        return;
      }
      this.deleteDraftBackup(tab.key);
      tab.dirty = false;
      await this.closeTab(tab.key, true);
      if (res.trashId) {
        this.showUndoBanner(tab.realm, res.trashId, titleLabel);
      }
    } catch {
      if (!this.disposed) this.options.onToast?.("Could not delete note (offline).");
    }
  }

  private showUndoBanner(realm: string, trashId: string, title: string): void {
    this.clearUndoBanner();
    this.undoTrash = Object.freeze({ realm, trashId, title });
    this.undoMsgEl.textContent = `Deleted "${title}".`;
    this.undoBanner.hidden = false;
    this.undoTimer = setTimeout(() => {
      this.clearUndoBanner();
    }, UNDO_BANNER_MS);
  }

  private clearUndoBanner(): void {
    if (this.undoTimer !== undefined) {
      clearTimeout(this.undoTimer);
      this.undoTimer = undefined;
    }
    this.undoTrash = undefined;
    this.undoBanner.hidden = true;
  }

  private async undoLastDelete(): Promise<void> {
    const pending = this.undoTrash;
    if (!pending) return;
    if (this.undoTimer !== undefined) {
      clearTimeout(this.undoTimer);
      this.undoTimer = undefined;
    }
    try {
      const res = await mutateNote(pending.realm, {
        action: "restore",
        trash_id: pending.trashId,
      }, { fetch: this.fetcher });
      if (this.disposed) return;
      if (res.status === "ok" && res.doc) {
        this.clearUndoBanner();
        await this.openExistingNote(pending.realm, res.doc.name);
        this.setStatus("Restored note");
      } else {
        this.options.onToast?.("Could not restore deleted note.");
        this.undoTimer = setTimeout(() => this.clearUndoBanner(), UNDO_BANNER_MS);
      }
    } catch {
      if (!this.disposed) {
        this.options.onToast?.("Could not restore deleted note (offline — retry Undo).");
        this.undoTimer = setTimeout(() => this.clearUndoBanner(), UNDO_BANNER_MS);
      }
    }
  }

  // --- Send to terminal Composer (realm-checked & incarnation-revalidated) ---

  private async sendPathToTerminal(targetId?: string): Promise<void> {
    const tab = this.activeTab();
    if (!tab) return;
    this.closePopovers();
    const saved = await this.flushActiveSave(true);
    if (!saved || !tab.path) {
      this.options.onToast?.("Save the note before sending its path.");
      return;
    }
    const bridge = this.options.composerBridge;
    if (!bridge) {
      await this.copyActivePath();
      return;
    }
    const targets = bridge.listTargets();
    const resolvedId = targetId ?? this.activeSendTargetId ?? bridge.getDefaultTargetId?.() ?? targets[0]?.id;
    const target = targets.find((t) => t.id === resolvedId);
    if (!target) {
      this.options.onToast?.("No controllable terminal available.");
      return;
    }
    if (target.realm !== tab.realm) {
      const msg = target.realm
        ? `Target terminal is in realm "${target.realm}", but this note is in "${tab.realm}".`
        : `Target terminal realm is unknown; cannot verify access to "${tab.realm}" note.`;
      this.setStatus("Cross-realm send blocked");
      this.options.onToast?.(msg);
      return;
    }
    const outcome = bridge.insertIntoComposer(tab.path, target.id);
    if (outcome === "unavailable") {
      this.options.onToast?.("Target terminal changed or is unavailable.");
    } else if (outcome === "too_large") {
      this.options.onToast?.("Composer text limit reached.");
    } else if (outcome === "recovery_pending") {
      this.options.onToast?.("Finish composer draft recovery in the terminal first.");
    } else {
      this.options.onToast?.("Inserted note path into Composer.");
    }
  }

  private async sendTextToTerminal(targetId?: string): Promise<void> {
    const tab = this.activeTab();
    if (!tab) return;
    this.closePopovers();
    if (utf8ByteLength(tab.content) > NOTE_INSERT_TEXT_MAX_BYTES) {
      this.options.onToast?.("Note exceeds 256 KiB text insert cap — use Insert path instead.");
      return;
    }
    const bridge = this.options.composerBridge;
    if (!bridge) {
      this.options.onToast?.("No controllable terminal available.");
      return;
    }
    const targets = bridge.listTargets();
    const resolvedId = targetId ?? this.activeSendTargetId ?? bridge.getDefaultTargetId?.() ?? targets[0]?.id;
    const target = targets.find((t) => t.id === resolvedId);
    if (!target) {
      this.options.onToast?.("No controllable terminal available.");
      return;
    }
    const outcome = bridge.insertIntoComposer(tab.content, target.id);
    if (outcome === "unavailable") {
      this.options.onToast?.("Target terminal changed or is unavailable.");
    } else if (outcome === "too_large") {
      this.options.onToast?.("Note exceeds Composer limit — use Insert path instead.");
    } else if (outcome === "recovery_pending") {
      this.options.onToast?.("Finish composer draft recovery in the terminal first.");
    } else {
      this.options.onToast?.("Inserted note text into Composer.");
    }
  }

  private async copyActivePath(): Promise<void> {
    const tab = this.activeTab();
    if (!tab) return;
    this.closePopovers();
    const saved = await this.flushActiveSave(true);
    if (!saved || !tab.path) return;
    try {
      await this.win.navigator.clipboard?.writeText(tab.path);
      this.options.onToast?.("Copied note path.");
    } catch {
      this.options.onToast?.(tab.path);
    }
  }

  // --- Popovers & menus ---

  private async togglePopover(which: "all" | "send" | "overflow"): Promise<void> {
    if (this.openPopover === which) {
      this.closePopovers();
      return;
    }
    this.closePopovers();
    this.openPopover = which;
    if (which === "all") {
      this.allPopover.hidden = false;
      this.allBtn.setAttribute("aria-expanded", "true");
      this.allSearchInput.value = "";
      this.allSearchInput.focus({ preventScroll: true });
      await this.refreshAllList();
    } else if (which === "send") {
      this.renderSendMenu();
      this.sendPopover.hidden = false;
      this.sendBtn.setAttribute("aria-expanded", "true");
    } else {
      this.renderOverflowMenu();
      this.overflowPopover.hidden = false;
      this.overflowBtn.setAttribute("aria-expanded", "true");
    }
  }

  private focusEditorOrDrawer(): void {
    if (this.mode === "edit" && !this.editorEl.hidden) {
      this.editorEl.focus({ preventScroll: true });
    } else if (!this.previewEl.hidden) {
      this.previewEl.focus({ preventScroll: true });
    } else {
      this.closeBtn.focus({ preventScroll: true });
    }
  }

  private closePopovers(restoreFocus = false): void {
    const prev = this.openPopover;
    const active = this.doc.activeElement;
    const focusWasInside = active instanceof Node && (
      this.allPopover.contains(active)
      || this.sendPopover.contains(active)
      || this.overflowPopover.contains(active)
    );
    this.openPopover = "none";
    this.allPopover.hidden = true;
    this.sendPopover.hidden = true;
    this.overflowPopover.hidden = true;
    this.allBtn.setAttribute("aria-expanded", "false");
    this.sendBtn.setAttribute("aria-expanded", "false");
    this.overflowBtn.setAttribute("aria-expanded", "false");
    if ((restoreFocus || focusWasInside) && prev !== "none") {
      const trigger = prev === "all" ? this.allBtn : prev === "send" ? this.sendBtn : this.overflowBtn;
      trigger.focus({ preventScroll: true });
    }
  }

  private handleDrawerEscape(): boolean {
    if (this.openPopover !== "none") {
      this.closePopovers(true);
      return true;
    }
    if (this.renamingKey !== undefined) {
      this.cancelRename(true);
      return true;
    }
    return false;
  }

  private async refreshAllList(): Promise<void> {
    const realm = this.activeRealm || this.options.realms[0] || "";
    if (!realm) return;
    try {
      const res = await listNotes(realm, { fetch: this.fetcher });
      if (this.disposed || this.activeRealm !== realm) return;
      if (res.ok) {
        this.allItems = [...res.data.items];
      }
      this.renderAllList();
    } catch {
      if (!this.disposed && this.activeRealm === realm) {
        this.renderAllList();
      }
    }
  }

  private renderAllList(): void {
    const q = this.allSearchInput.value.trim().toLowerCase();
    const realm = this.activeRealm || this.options.realms[0] || "";
    const filtered = q
      ? this.allItems.filter((item) => item.display_title.toLowerCase().includes(q) || item.name.toLowerCase().includes(q))
      : this.allItems;
    const openKeys = new Set(this.tabs.map((t) => t.key));
    this.allListEl.replaceChildren();
    if (filtered.length === 0) {
      const empty = this.doc.createElement("div");
      empty.className = "persea-notes__empty";
      empty.textContent = q ? "No matching notes." : "No saved notes yet.";
      this.allListEl.append(empty);
      return;
    }
    for (const item of filtered) {
      const btn = this.doc.createElement("button");
      btn.type = "button";
      btn.className = "persea-notes__list-item";
      const k = tabKey(realm, item.name);
      if (openKeys.has(k)) btn.dataset.openTab = "true";
      const titleSpan = this.doc.createElement("span");
      titleSpan.className = "persea-notes__list-title";
      titleSpan.textContent = item.display_title;
      const metaSpan = this.doc.createElement("span");
      metaSpan.className = "persea-notes__list-meta";
      metaSpan.textContent = formatRelativeTime(item.mtime_ms);
      btn.append(titleSpan, metaSpan);
      btn.title = item.path;
      btn.addEventListener("click", () => {
        void this.openExistingNote(realm, item.name);
      });
      this.allListEl.append(btn);
    }
  }

  private renderSendMenu(focusKey?: string): void {
    const hadFocus = this.doc.activeElement instanceof Node && this.sendPopover.contains(this.doc.activeElement);
    this.sendPopover.replaceChildren();
    const tab = this.activeTab();
    const bridge = this.options.composerBridge;
    const targets = bridge ? bridge.listTargets() : [];
    const defaultId = bridge?.getDefaultTargetId?.();
    if (!this.activeSendTargetId || !targets.some((t) => t.id === this.activeSendTargetId)) {
      this.activeSendTargetId = defaultId ?? targets[0]?.id;
    }

    const primarySection = this.doc.createElement("div");
    primarySection.className = "persea-notes__menu-section";
    const insertPathBtn = this.makeBtn("Insert path into Composer", "Save and insert note path into terminal Composer", "persea-notes__btn persea-notes__menu-action persea-notes__btn--primary");
    insertPathBtn.disabled = !tab || !bridge || targets.length === 0;
    insertPathBtn.addEventListener("click", () => { void this.sendPathToTerminal(); });

    const insertTextBtn = this.makeBtn("Insert text into Composer", "Insert Markdown text into terminal Composer", "persea-notes__btn persea-notes__menu-action");
    insertTextBtn.disabled = !tab || !bridge || targets.length === 0;
    insertTextBtn.addEventListener("click", () => { void this.sendTextToTerminal(); });

    const copyPathBtn = this.makeBtn("Copy path", "Copy absolute path to clipboard", "persea-notes__btn persea-notes__menu-action");
    copyPathBtn.disabled = !tab;
    copyPathBtn.addEventListener("click", () => { void this.copyActivePath(); });

    primarySection.append(insertPathBtn, insertTextBtn, copyPathBtn);
    this.sendPopover.append(primarySection);

    if (targets.length > 1) {
      const targetSection = this.doc.createElement("div");
      targetSection.className = "persea-notes__menu-section";
      const label = this.doc.createElement("div");
      label.className = "persea-notes__menu-label";
      label.textContent = "Target terminal";
      targetSection.append(label);
      for (const target of targets) {
        const mismatch = Boolean(tab && target.realm !== tab.realm);
        const btn = this.makeBtn(
          mismatch ? `${target.label} (other realm)` : target.label,
          mismatch ? `Different realm (${target.realm ?? "unknown"})` : `Send to ${target.label}`,
          "persea-notes__btn persea-notes__menu-action",
        );
        btn.dataset.menuKey = `target:${target.id}`;
        btn.setAttribute("aria-pressed", String(target.id === this.activeSendTargetId));
        btn.addEventListener("click", () => {
          this.activeSendTargetId = target.id;
          this.renderSendMenu(`target:${target.id}`);
        });
        targetSection.append(btn);
      }
      this.sendPopover.append(targetSection);
    }
    if (hadFocus || focusKey) {
      const targetBtn = (focusKey
        ? Array.from(this.sendPopover.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.dataset.menuKey === focusKey)
        : undefined) ?? this.sendPopover.querySelector<HTMLButtonElement>("button:not(:disabled)");
      targetBtn?.focus({ preventScroll: true });
    }
  }

  private renderOverflowMenu(focusKey?: string): void {
    const activeEl = this.doc.activeElement;
    const hadFocus = activeEl instanceof Node && this.overflowPopover.contains(activeEl);
    const activeMenuKey = focusKey ?? (activeEl instanceof HTMLElement ? activeEl.dataset.menuKey : undefined);
    this.overflowPopover.replaceChildren();
    const tab = this.activeTab();

    // Note actions
    const actionsSection = this.doc.createElement("div");
    actionsSection.className = "persea-notes__menu-section";
    const renameBtn = this.makeBtn("Rename title…", "Set custom display title", "persea-notes__btn persea-notes__menu-action");
    renameBtn.dataset.menuKey = "rename";
    renameBtn.disabled = !tab;
    renameBtn.addEventListener("click", () => {
      if (tab) this.beginRename(tab);
    });
    const refreshBtn = this.makeBtn("Refresh from disk", "Check for external edits on disk", "persea-notes__btn persea-notes__menu-action");
    refreshBtn.dataset.menuKey = "refresh";
    refreshBtn.disabled = !tab || !tab.persisted;
    refreshBtn.addEventListener("click", () => {
      this.closePopovers(true);
      void this.refreshActiveFromDisk();
    });
    actionsSection.append(renameBtn, refreshBtn);

    // Editor typography & paste mode
    const fontSection = this.doc.createElement("div");
    fontSection.className = "persea-notes__menu-section";
    const fontLabel = this.doc.createElement("div");
    fontLabel.className = "persea-notes__menu-label";
    fontLabel.textContent = "Editor";
    const fontRow = this.doc.createElement("div");
    fontRow.className = "persea-notes__menu-row";

    const monoBtn = this.makeBtn("Mono", "Monospace font", "persea-notes__btn");
    monoBtn.dataset.menuKey = "font:mono";
    monoBtn.setAttribute("aria-pressed", String(this.editorPrefs.font === "mono"));
    monoBtn.addEventListener("click", () => this.updateEditorPrefs({ font: "mono" }, "font:mono"));
    const proseBtn = this.makeBtn("Prose", "Proportional font", "persea-notes__btn");
    proseBtn.dataset.menuKey = "font:prose";
    proseBtn.setAttribute("aria-pressed", String(this.editorPrefs.font === "prose"));
    proseBtn.addEventListener("click", () => this.updateEditorPrefs({ font: "prose" }, "font:prose"));

    const decBtn = this.makeBtn("A-", "Decrease font size", "persea-notes__btn");
    decBtn.dataset.menuKey = "font:dec";
    decBtn.addEventListener("click", () => this.updateEditorPrefs({ fontSizePx: this.editorPrefs.fontSizePx - 1 }, "font:dec"));
    const sizeLabel = this.doc.createElement("span");
    sizeLabel.className = "persea-notes__menu-label";
    sizeLabel.textContent = `${this.editorPrefs.fontSizePx}px`;
    const incBtn = this.makeBtn("A+", "Increase font size", "persea-notes__btn");
    incBtn.dataset.menuKey = "font:inc";
    incBtn.addEventListener("click", () => this.updateEditorPrefs({ fontSizePx: this.editorPrefs.fontSizePx + 1 }, "font:inc"));

    const wrapBtn = this.makeBtn("Wrap", "Toggle soft word wrap", "persea-notes__btn");
    wrapBtn.dataset.menuKey = "font:wrap";
    wrapBtn.setAttribute("aria-pressed", String(this.editorPrefs.wrap));
    wrapBtn.addEventListener("click", () => this.updateEditorPrefs({ wrap: !this.editorPrefs.wrap }, "font:wrap"));

    fontRow.append(monoBtn, proseBtn, decBtn, sizeLabel, incBtn, wrapBtn);

    const pasteRow = this.doc.createElement("div");
    pasteRow.className = "persea-notes__menu-row";
    const smartPasteBtn = this.makeBtn("Smart paste", "Convert pasted rich HTML to Markdown", "persea-notes__btn");
    smartPasteBtn.dataset.menuKey = "paste:smart";
    smartPasteBtn.setAttribute("aria-pressed", String(this.editorPrefs.pasteMode === "smart"));
    smartPasteBtn.addEventListener("click", () => this.updateEditorPrefs({ pasteMode: "smart" }, "paste:smart"));
    const plainPasteBtn = this.makeBtn("Plain paste", "Always paste plain text", "persea-notes__btn");
    plainPasteBtn.dataset.menuKey = "paste:plain";
    plainPasteBtn.setAttribute("aria-pressed", String(this.editorPrefs.pasteMode === "plain"));
    plainPasteBtn.addEventListener("click", () => this.updateEditorPrefs({ pasteMode: "plain" }, "paste:plain"));
    pasteRow.append(smartPasteBtn, plainPasteBtn);

    fontSection.append(fontLabel, fontRow, pasteRow);

    // Dock & width (desktop)
    const dockSection = this.doc.createElement("div");
    dockSection.className = "persea-notes__menu-section persea-notes__dock-section";
    const dockLabel = this.doc.createElement("div");
    dockLabel.className = "persea-notes__menu-label";
    dockLabel.textContent = "Drawer layout";
    const dockRow = this.doc.createElement("div");
    dockRow.className = "persea-notes__menu-row";
    for (const pct of DRAWER_WIDTH_PRESETS) {
      const pctBtn = this.makeBtn(`${pct}%`, `Set drawer width to ${pct}%`, "persea-notes__btn");
      pctBtn.dataset.widthPct = String(pct);
      pctBtn.dataset.menuKey = `width:${pct}`;
      pctBtn.setAttribute("aria-pressed", String(this.drawer.widthPct === pct));
      pctBtn.addEventListener("click", () => this.drawer.setWidthPct(pct, true));
      dockRow.append(pctBtn);
    }
    const opposite: DrawerSide = this.drawer.side === "left" ? "right" : "left";
    const flipBtn = this.makeBtn(`Dock ${opposite}`, `Dock notes on ${opposite} side`, "persea-notes__btn");
    flipBtn.dataset.menuKey = "dock:flip";
    flipBtn.addEventListener("click", () => {
      this.drawer.setSide(opposite, true);
      this.renderOverflowMenu("dock:flip");
    });
    dockRow.append(flipBtn);
    dockSection.append(dockLabel, dockRow);

    // Danger zone: Delete
    const dangerSection = this.doc.createElement("div");
    dangerSection.className = "persea-notes__menu-section";
    const deleteBtn = this.makeBtn("Delete note", "Move note to trash (10s Undo)", "persea-notes__btn persea-notes__menu-action persea-notes__btn--danger");
    deleteBtn.dataset.menuKey = "delete";
    deleteBtn.disabled = !tab;
    deleteBtn.addEventListener("click", () => { void this.deleteActiveNote(); });
    dangerSection.append(deleteBtn);

    this.overflowPopover.append(actionsSection, fontSection, dockSection, dangerSection);
    if (hadFocus || focusKey) {
      const match = activeMenuKey
        ? Array.from(this.overflowPopover.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.dataset.menuKey === activeMenuKey)
        : undefined;
      (match ?? this.overflowPopover.querySelector<HTMLButtonElement>("button:not(:disabled)"))?.focus({ preventScroll: true });
    }
  }

  private syncOverflowGeometry(_prefs: DrawerPrefs): void {
    if (this.openPopover === "overflow") {
      this.renderOverflowMenu();
    }
  }

  // --- Rendering ---

  private setMode(next: "edit" | "preview"): void {
    this.mode = next;
    this.previewBtn.setAttribute("aria-pressed", String(next === "preview"));
    this.previewBtn.textContent = next === "preview" ? "Edit" : "Preview";
    this.renderActiveTab();
  }

  private renderTabs(): void {
    this.tabsWrapEl.replaceChildren();
    for (const tab of this.tabs) {
      const wrap = this.doc.createElement("div");
      wrap.className = "persea-notes__tab";
      wrap.dataset.active = String(tab.key === this.activeTabKey);
      wrap.dataset.noteKey = tab.key;

      const selectBtn = this.doc.createElement("button");
      selectBtn.type = "button";
      selectBtn.className = "persea-notes__tab-select";
      selectBtn.setAttribute("role", "tab");
      selectBtn.setAttribute("aria-selected", String(tab.key === this.activeTabKey));
      selectBtn.title = tab.path || tab.name;

      const label = this.doc.createElement("span");
      label.className = "persea-notes__tab-label";
      label.textContent = tab.displayTitle;
      selectBtn.append(label);

      if (tab.dirty) {
        const dot = this.doc.createElement("span");
        dot.className = "persea-notes__tab-dirty";
        dot.setAttribute("aria-label", "Unsaved changes");
        selectBtn.append(dot);
      }

      selectBtn.addEventListener("click", () => { void this.selectTab(tab.key); });
      selectBtn.addEventListener("dblclick", () => { this.beginRename(tab); });

      const closeBtn = this.doc.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "persea-notes__tab-close";
      closeBtn.textContent = "\u00d7";
      closeBtn.setAttribute("aria-label", `Close tab ${tab.displayTitle}`);
      closeBtn.title = "Close tab (keeps note saved on disk)";
      closeBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        void this.closeTab(tab.key);
      });

      wrap.append(selectBtn, closeBtn);
      this.tabsWrapEl.append(wrap);
    }
  }

  private clearPreviewMermaid(): void {
    this.previewMermaidAbort?.abort();
    this.previewMermaidAbort = undefined;
    this.mermaidHandle.client.cleanupContainer(this.previewEl);
  }

  private renderActiveTab(): void {
    const tab = this.activeTab();
    if (!tab) {
      this.clearPreviewMermaid();
      this.editorEl.hidden = true;
      this.previewEl.hidden = true;
      this.emptyEl.hidden = false;
      this.emptyEl.textContent = this.hydrating
        ? "Loading notes…"
        : "No note open. Click + to start a new note or open one from All.";
      this.pathEl.textContent = "";
      this.setStatus(this.hydrating ? "Loading…" : "No note open");
      this.renderBanners();
      return;
    }
    this.emptyEl.hidden = true;
    this.pathEl.textContent = tab.path || `${tab.realm}/${tab.name} (unsaved)`;
    if (this.mode === "edit") {
      this.clearPreviewMermaid();
      this.previewEl.hidden = true;
      this.editorEl.hidden = false;
      if (this.editorEl.value !== tab.content) {
        this.editorEl.value = tab.content;
      }
    } else {
      this.editorEl.hidden = true;
      this.previewEl.hidden = false;
      this.renderPreviewIfVisible();
    }
    this.renderBanners();
  }

  private renderPreviewIfVisible(): void {
    if (this.mode !== "preview") return;
    this.clearPreviewMermaid();
    const tab = this.activeTab();
    this.previewEl.replaceChildren();
    if (!tab) return;
    if (!tab.content.trim()) {
      const empty = this.doc.createElement("div");
      empty.className = "persea-notes__empty";
      empty.textContent = "Empty note.";
      this.previewEl.append(empty);
      return;
    }
    this.previewEl.append(renderSafeMarkdown(tab.content, { doc: this.doc }));
    const abort = new AbortController();
    this.previewMermaidAbort = abort;
    this.mermaidHandle.client.enhanceContainer(this.previewEl, { signal: abort.signal });
    this.options.onPreviewRendered?.(this.previewEl);
  }

  private renderBanners(): void {
    const tab = this.activeTab();
    this.conflictBanner.hidden = !tab?.conflictRemote;
    this.recoveryBanner.hidden = !tab?.recoveredDraft;
  }

  private setStatus(text: string): void {
    this.statusEl.textContent = text;
  }

  // --- Preferences & storage ---

  private updateEditorPrefs(patch: Partial<NotesEditorPrefs>, focusKey?: string): void {
    const coarse = this.win.matchMedia?.("(pointer: coarse)").matches === true;
    this.editorPrefs = Object.freeze({
      font: patch.font ?? this.editorPrefs.font,
      fontSizePx: clampFontSize(patch.fontSizePx ?? this.editorPrefs.fontSizePx, coarse),
      wrap: patch.wrap ?? this.editorPrefs.wrap,
      pasteMode: patch.pasteMode ?? this.editorPrefs.pasteMode,
    });
    this.applyEditorPrefs();
    try {
      this.win.localStorage?.setItem(EDITOR_PREFS_KEY, JSON.stringify(this.editorPrefs));
    } catch { /* ignore */ }
    if (this.openPopover === "overflow") {
      this.renderOverflowMenu(focusKey);
    }
  }

  private applyEditorPrefs(): void {
    this.editorEl.dataset.font = this.editorPrefs.font;
    this.editorEl.dataset.wrap = String(this.editorPrefs.wrap);
    const prose = this.editorPrefs.font === "prose";
    this.editorEl.spellcheck = prose;
    this.editorEl.setAttribute("autocorrect", prose ? "on" : "off");
    this.editorEl.setAttribute("autocapitalize", prose ? "sentences" : "off");
    this.fontStyleEl.textContent = `.persea-notes[data-notes-id="${this.notesId}"] { --notes-editor-size: ${this.editorPrefs.fontSizePx}px; }`;
  }

  private readEditorPrefs(): NotesEditorPrefs {
    const coarse = this.win.matchMedia?.("(pointer: coarse)").matches === true;
    const defaults: NotesEditorPrefs = Object.freeze({
      font: "mono",
      fontSizePx: coarse ? 16 : 14,
      wrap: true,
      pasteMode: "smart",
    });
    try {
      const raw = this.win.localStorage?.getItem(EDITOR_PREFS_KEY);
      if (!raw) return defaults;
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      return Object.freeze({
        font: parsed.font === "prose" ? "prose" : "mono",
        fontSizePx: clampFontSize(typeof parsed.fontSizePx === "number" ? parsed.fontSizePx : defaults.fontSizePx, coarse),
        wrap: parsed.wrap !== false,
        pasteMode: parsed.pasteMode === "plain" ? "plain" : "smart",
      });
    } catch {
      return defaults;
    }
  }

  private readAllScopeTabs(): Record<string, ScopeTabsRecord> {
    try {
      const raw = this.win.localStorage?.getItem(TABS_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      const out: Record<string, ScopeTabsRecord> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (!v || typeof v !== "object" || Array.isArray(v)) continue;
        const rec = v as Record<string, unknown>;
        const open = Array.isArray(rec.open)
          ? rec.open.filter((x): x is string => typeof x === "string").slice(0, MAX_TABS_PER_SCOPE)
          : [];
        const active = typeof rec.active === "string" ? rec.active : undefined;
        out[k] = Object.freeze({ open, ...(active ? { active } : {}) });
      }
      return out;
    } catch {
      return {};
    }
  }

  private writeAllScopeTabs(all: Record<string, ScopeTabsRecord>): void {
    try {
      this.win.localStorage?.setItem(TABS_STORAGE_KEY, JSON.stringify(all));
    } catch { /* ignore */ }
  }

  private persistScopeTabs(): void {
    const all = this.readAllScopeTabs();
    // Retain persisted tabs AND unsaved dirty drafts (so offline new notes survive reload).
    const keptKeys = this.tabs.filter((t) => t.persisted || t.dirty).map((t) => t.key);
    all[this.currentScope] = Object.freeze({
      open: keptKeys,
      ...(this.activeTabKey && keptKeys.includes(this.activeTabKey) ? { active: this.activeTabKey } : {}),
    });
    this.writeAllScopeTabs(all);
  }

  private readAllDraftBackups(): Record<string, LocalDraftBackup> {
    try {
      const raw = this.win.localStorage?.getItem(DRAFTS_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      const out: Record<string, LocalDraftBackup> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (!v || typeof v !== "object" || Array.isArray(v)) continue;
        const rec = v as Record<string, unknown>;
        if (typeof rec.content === "string" && typeof rec.baseSha === "string" && typeof rec.updatedAt === "number") {
          out[k] = Object.freeze({ content: rec.content, baseSha: rec.baseSha, updatedAt: rec.updatedAt });
        }
      }
      return out;
    } catch {
      return {};
    }
  }

  private readDraftBackup(key: string): LocalDraftBackup | undefined {
    return this.readAllDraftBackups()[key];
  }

  private scheduleDraftBackup(key: string, content: string, baseSha: string): void {
    this.pendingBackup = Object.freeze({ key, content, baseSha });
    if (this.backupTimer !== undefined) clearTimeout(this.backupTimer);
    this.backupTimer = setTimeout(() => {
      this.backupTimer = undefined;
      this.flushPendingDraftBackup();
    }, 250);
  }

  private flushPendingDraftBackup(): void {
    if (this.backupTimer !== undefined) {
      clearTimeout(this.backupTimer);
      this.backupTimer = undefined;
    }
    const pending = this.pendingBackup;
    this.pendingBackup = undefined;
    if (pending) {
      this.writeDraftBackup(pending.key, pending.content, pending.baseSha);
    }
  }

  private writeDraftBackup(key: string, content: string, baseSha: string): boolean {
    const entrySize = utf8ByteLength(content) + key.length + 128;
    if (entrySize > MAX_DRAFTS_STORAGE_BYTES) {
      return false;
    }
    const all = this.readAllDraftBackups();
    all[key] = Object.freeze({ content, baseSha, updatedAt: Date.now() });
    // Enforce 256 KiB total localStorage recovery ceiling by pruning oldest drafts first.
    const entries = Object.entries(all).sort((a, b) => b[1].updatedAt - a[1].updatedAt);
    const bounded: Record<string, LocalDraftBackup> = {};
    let total = 0;
    for (const [k, v] of entries) {
      const sz = utf8ByteLength(v.content) + k.length + 128;
      if (total + sz > MAX_DRAFTS_STORAGE_BYTES && Object.keys(bounded).length > 0) continue;
      if (sz > MAX_DRAFTS_STORAGE_BYTES) continue;
      bounded[k] = v;
      total += sz;
    }
    try {
      this.win.localStorage?.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(bounded));
      return key in bounded;
    } catch {
      return false;
    }
  }

  private deleteDraftBackup(key: string): void {
    if (this.pendingBackup?.key === key) {
      this.pendingBackup = undefined;
      if (this.backupTimer !== undefined) {
        clearTimeout(this.backupTimer);
        this.backupTimer = undefined;
      }
    }
    const all = this.readAllDraftBackups();
    if (!(key in all)) return;
    delete all[key];
    try {
      this.win.localStorage?.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(all));
    } catch { /* ignore */ }
  }

  private makeBtn(text: string, label: string, className: string): HTMLButtonElement {
    const btn = this.doc.createElement("button");
    btn.type = "button";
    btn.className = className;
    btn.textContent = text;
    btn.title = label;
    btn.setAttribute("aria-label", label);
    return btn;
  }
}
