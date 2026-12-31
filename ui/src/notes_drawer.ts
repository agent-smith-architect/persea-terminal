import { DictationBar } from "./dictation_bar";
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
import { acquireMathPreviewClient, type SharedMathPreviewHandle } from "./math_preview";
import { acquireMermaidPreviewClient, type SharedMermaidPreviewHandle } from "./mermaid_preview";
import {
  ALLOWED_NOTE_IMAGE_MIMES,
  buildNoteAssetUrl,
  computeNoteAssetName,
  extractNoteOriginPrefix,
  generateNoteFilename,
  getNoteDoc,
  listNotes,
  mutateNote,
  NOTE_ASSET_NAME_RE,
  NOTE_ASSET_REL_RE,
  NOTE_INSERT_TEXT_MAX_BYTES,
  NOTE_KEEPALIVE_MAX_BYTES,
  NOTE_MAX_BYTES,
  putNoteDoc,
  rewriteNoteAssetLinksToAbsolute,
  sanitizeNotePrefix,
  sniffImageBytes,
  strictAppendOnlyMerge,
  uploadNoteAsset,
  utf8ByteLength,
  type NoteDocument,
  type NoteSummary,
} from "./notes_api";
import { insertDocumentId, insertReferenceAtCaret, type InsertEditor, type InsertEditors } from "./insert_editors";
import { NoteImageLightbox, type NoteImageTarget } from "./note_image_preview";
import {
  classifyNotesPath,
  computeLineSelectionOffsets,
  isValidNoteName,
  normalizeNotesRoot,
  resolveMarkdownLocalHref,
  restrictedNotesMessage,
} from "./notes_links";
import { convertClipboardToMarkdown, insertTextIntoTextarea, isSingleImageHtml, stripAnsiEscapes } from "./notes_paste";
import type { FileLinkTarget } from "./terminal_links";

const DRAWER_PREFS_KEY = "persea-notes-drawer-prefs-v1";
const EDITOR_PREFS_KEY = "persea-notes-editor-prefs-v1";
const TABS_STORAGE_KEY = "persea-notes-tabs-v1";
const DRAFTS_STORAGE_KEY = "persea-notes-drafts-v1";
const SHARED_NOTES_SCOPE = "shared";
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

interface PendingSubmission {
  readonly id: number;
  readonly kind: "create" | "replace";
  readonly baseSha: string;
  readonly payload: string;
  readonly editRev: number;
  /** Pre-merge local content when `payload` was synthesized by append-only merge retry. */
  readonly mergeBaseLocal?: string;
  /** True when explicit conflict resolution disavowed this still-in-flight submission. */
  disavowed?: boolean;
  inFlight: boolean;
}

const DEFINITIVE_WRITE_FAIL_CODES = new Set([
  "note_invalid", "invalid", "too_large", "note_too_large", "note_quota",
  "forbidden", "disabled", "csrf_required", "csrf_invalid",
]);

interface TabState {
  key: string; // `${realm}/${name}`
  realm: string;
  name: string;
  path: string;
  title: string; // custom title ("" if none)
  derivedTitle: string;
  displayTitle: string;
  sha256: string; // "" when not yet persisted on server
  etag: string; // representation ETag (body SHA + title hash) for GET If-None-Match
  persisted: boolean;
  content: string;
  lastSavedContent: string;
  lastPersistedBackupContent?: string; // last draft content ACTUALLY persisted to localStorage by THIS tab
  lastQueuedBackupContent?: string; // last draft content queued in the 250ms debounce timer by THIS tab
  lastLocalEditAt: number; // monotonic logical edit sequence across tabs for cross-workspace backup precedence
  editRev: number; // monotonic local content revision incremented on every content change
  ackGen: number; // monotonic acknowledged server/disk state generation (guards stale async/keepalive responses)
  uncertainGen: number; // monotonic counter incremented whenever any submission enters uncertain (!inFlight) state
  conflictEpoch: number; // monotonic counter incremented whenever conflictRemote is raised
  dirty: boolean;
  saving: boolean;
  locked: boolean; // true while Keep Both / Delete / Recovery is in flight so edits cannot be dropped
  pendingKeepalive?: Promise<void>;
  unackedWrites: PendingSubmission[]; // in-flight or ambiguously-failed writes pending server confirmation
  conflictRemote?: NoteDocument;
  recoveredDraft?: LocalDraftBackup;
  deletedRemotely?: boolean;
  /** True once the user explicitly discarded this tab's edits (prevents late PUT callbacks from resurrecting backups). */
  discarded?: boolean;
  /** Original backup snapshot preserved across Keep-as-new-note until replacement backup or server create succeeds. */
  legacyBackup?: Readonly<{ key: string; content: string }>;
}

export type NotesOpenTarget = Readonly<{
  realm: string;
  name: string;
  line?: number;
  endLine?: number;
}>;

export type NotesOpenOptions = Readonly<{
  preferredSide?: DrawerSide;
  focus?: boolean;
  activationToken?: number;
}>;

export type NotesDrawerOptions = Readonly<{
  speechToText?: import("./capabilities").SpeechCapability;
  realms: readonly string[];
  /** Absolute host root directory containing per-realm Notes directories (`<notesRoot>/<realm>`). */
  notesRoot?: string;
  /** Mount mode: `"drawer"` (default overlay) or `"page"` (standalone `/file` view). */
  mode?: "drawer" | "page";
  /** Max image upload size in bytes (0 disables image paste/attach; existing images still render in Preview). */
  imageMaxBytes?: number;
  win?: Window;
  fetch?: typeof boundedFetch;
  topAnchor?: () => HTMLElement | null;
  onOpenChange?: (open: boolean) => void;
  onSideChange?: (side: DrawerSide, explicitByUser: boolean) => void;
  onToast?: (message: string) => void;
  /** Optional handler for opening a clicked Notes image asset link. */
  onOpenNoteAsset?: (target: NoteImageTarget) => boolean;
  /** Optional handler for opening an explicit non-Notes absolute file link from Markdown Preview. */
  onOpenExternalFile?: (target: FileLinkTarget) => boolean;
  /** Optional callback fired when the active note changes (used by standalone `/file` page). */
  onActiveNoteChanged?: (loc: Readonly<{ realm: string; name?: string; path?: string; displayTitle?: string; line?: number; endLine?: number }>) => void;
  composerBridge?: ReviewComposerBridge;
  /** Hears that the operator went into the note editor, so that an agent reference goes there. */
  insertEditors?: InsertEditors;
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
  private readonly dictation?: DictationBar;
  private dictationTab?: TabState;
  readonly element: HTMLElement;

  private readonly win: Window;
  private readonly doc: Document;
  private readonly fetcher: typeof boundedFetch;
  private readonly isPageMode: boolean;
  private readonly drawer?: DockedDrawer;
  private readonly notesRoot?: string;
  private fallbackImageLightbox?: NoteImageLightbox;
  private readonly notesId: string;
  private readonly fontStyleEl: HTMLStyleElement;
  private readonly idleSaveMs: number;
  private readonly maxWaitSaveMs: number;
  private readonly imageMaxBytes: number;
  private readonly imageInputEl: HTMLInputElement;
  private readonly realmNotesDir = new Map<string, string>();
  private readonly parkedScopeTabs = new Map<string, Map<string, TabState>>();
  private assetUploadChain: Promise<void> = Promise.resolve();
  private dragDepth = 0;

  // Root & structural DOM
  private readonly rootEl: HTMLDivElement;
  private readonly tabsWrapEl: HTMLDivElement;
  private readonly newBtn: HTMLButtonElement;
  private readonly allBtn: HTMLButtonElement;
  private readonly previewBtn: HTMLButtonElement;
  private readonly sendBtn: HTMLButtonElement;
  private readonly flipBtn: HTMLButtonElement;
  private readonly overflowBtn: HTMLButtonElement;
  private readonly closeBtn: HTMLButtonElement;

  private readonly renameBar: HTMLFormElement;
  private readonly renameInput: HTMLInputElement;
  private readonly conflictBanner: HTMLDivElement;
  private readonly recoveryBanner: HTMLDivElement;
  private readonly deletedBanner: HTMLDivElement;
  private readonly undoBanner: HTMLDivElement;
  private readonly undoMsgEl: HTMLSpanElement;

  private readonly libraryViewEl: HTMLDivElement;
  private readonly libraryCountEl: HTMLSpanElement;
  private readonly allSearchInput: HTMLInputElement;
  private readonly allRealmSelect: HTMLSelectElement;
  private readonly allListEl: HTMLDivElement;
  private readonly sendPopover: HTMLDivElement;
  private readonly overflowPopover: HTMLDivElement;

  private readonly editorEl: HTMLTextAreaElement;
  private readonly insertEditor: InsertEditor;
  private readonly previewEl: HTMLDivElement;
  private readonly emptyEl: HTMLDivElement;
  private readonly pathEl: HTMLElement;
  private readonly statusEl: HTMLSpanElement;

  private readonly cleanup: Array<() => void> = [];
  private readonly mermaidHandle: SharedMermaidPreviewHandle;
  private readonly mathHandle: SharedMathPreviewHandle;
  private previewAbort?: AbortController;

  private editorPrefs: NotesEditorPrefs;
  private currentScope: string;
  private activeRealm: string;
  private workspaceContextLabel?: string;
  private viewMode: "library" | "note" = "library";
  private mode: "edit" | "preview" = "edit";
  private openPopover: "none" | "send" | "overflow" = "none";
  private renamingKey?: string;
  private disposed = false;
  private hydrating = false;
  private scopeHydrated = false;
  private bgHydrationGen = 0;
  private readonly closedBeforeHydration = new Set<string>();
  private readonly unresolvedSavedTabs = new Set<string>();
  private noteActivationSeq = 0;
  private pendingActivation?: Readonly<{
    token: number;
    drawerToken: number;
    interactionSeq: number;
    editClock: number;
    scope: string;
  }>;
  private activeLineRange?: Readonly<{ key: string; line: number; endLine?: number }>;
  private measureWidthPx?: number;
  private pageNotFoundMessage?: string;
  private lastReportedActiveNoteKey = "";
  private hydrationGen = 0;
  private userInteractionSeq = 0;
  private resolvingConflict = false;
  private resolvingConflictTab?: TabState;

  private tabs: TabState[] = [];
  private activeTabKey?: string;
  private readonly libraryCache = new Map<string, NoteSummary[]>();
  private readonly libraryState = new Map<string, "idle" | "loading" | "loaded" | "error">();
  private libraryReqSeq = 0;
  private activeSendTargetId?: string;
  private shiftPastePending = false;

  private idleTimer?: ReturnType<typeof setTimeout>;
  private maxWaitTimer?: ReturnType<typeof setTimeout>;
  private backupTimer?: ReturnType<typeof setTimeout>;
  private pendingBackup?: Readonly<{ key: string; content: string; baseSha: string; ownerTab?: TabState }>;
  private saveChain: Promise<void> = Promise.resolve();
  private writeSeq = 0;
  private editClock = 0;
  private readonly pendingOptimisticAssets = new Set<string>();
  private undoTrash?: Readonly<{ realm: string; trashId: string; title: string }>;
  private undoDiscardedTab?: Readonly<{
    realm: string;
    name: string;
    title: string;
    content: string;
    baseSha: string;
    displayTitle: string;
  }>;
  private undoTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly options: NotesDrawerOptions) {
    this.win = options.win ?? window;
    this.doc = this.win.document;
    this.fetcher = options.fetch ?? boundedFetch;
    this.isPageMode = options.mode === "page";
    this.notesRoot = normalizeNotesRoot(options.notesRoot);
    this.idleSaveMs = options.idleSaveMs ?? NOTES_IDLE_SAVE_MS;
    this.maxWaitSaveMs = options.maxWaitSaveMs ?? NOTES_MAX_WAIT_SAVE_MS;
    this.imageMaxBytes = Math.max(0, options.imageMaxBytes ?? 0);
    this.currentScope = options.initialScope || SHARED_NOTES_SCOPE;
    this.activeRealm = options.realms[0] ?? "";
    if (!this.isPageMode && this.currentScope === SHARED_NOTES_SCOPE) {
      this.migrateLegacyScopesToShared();
    }
    notesInstanceSeq += 1;
    this.notesId = `n${notesInstanceSeq}`;
    this.editorPrefs = this.readEditorPrefs();
    this.mermaidHandle = acquireMermaidPreviewClient(this.win);
    this.mathHandle = acquireMathPreviewClient(this.win);
    if (typeof MutationObserver === "function" && this.doc.body) {
      const themeObs = new MutationObserver(() => {
        if (this.disposed || !this.isSurfaceOpen() || this.mode !== "preview") return;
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

    let mountHost: HTMLElement;
    if (this.isPageMode) {
      const pageWrap = this.doc.createElement("div");
      pageWrap.className = "persea-notes-page persea-notes-drawer";
      pageWrap.setAttribute("role", "main");
      pageWrap.setAttribute("aria-label", "Notes");
      this.element = pageWrap;
      mountHost = pageWrap;
    } else {
      const drawer = new DockedDrawer({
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
            this.dictation?.reset();
            this.hydrationGen += 1;
            this.hydrating = false;
            this.closePopovers();
            this.cancelRename();
            this.clearPreviewEnhancements();
            options.insertEditors?.release(this.insertEditor);
            void this.flushActiveSave();
          } else if (this.mode === "preview") {
            this.renderPreviewIfVisible();
          }
          options.onOpenChange?.(open);
        },
        ...(options.onSideChange ? { onSideChange: options.onSideChange } : {}),
        onGeometryChange: (prefs) => this.syncOverflowGeometry(prefs),
        onEscape: () => this.handleDrawerEscape(),
      });
      this.drawer = drawer;
      this.element = drawer.element;
      mountHost = drawer.content;
    }

    const root = this.doc.createElement("div");
    root.className = "persea-notes";
    root.dataset.notesId = this.notesId;
    root.tabIndex = -1;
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

    const allBtn = this.makeBtn("All", "Browse all notes in this realm", "persea-notes__btn persea-notes__all");
    allBtn.setAttribute("aria-pressed", "true");
    allBtn.addEventListener("click", () => {
      void this.toggleLibraryView();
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

    const flipBtn = this.makeBtn("\u21c4", "Dock notes on left side", "persea-notes__btn persea-notes__btn--icon persea-notes__flip");
    flipBtn.addEventListener("click", () => {
      const next: DrawerSide = this.side === "right" ? "left" : "right";
      this.setSide(next, true);
    });
    this.flipBtn = flipBtn;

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

    controls.append(previewBtn, sendBtn, flipBtn, overflowBtn, closeBtn);
    if (this.isPageMode) {
      flipBtn.hidden = true;
      closeBtn.hidden = true;
      if (!options.composerBridge) {
        sendBtn.hidden = true;
      }
      const dashLink = this.doc.createElement("a");
      dashLink.className = "persea-notes__btn persea-notes__dash-link";
      dashLink.href = "/";
      dashLink.textContent = "Dashboard";
      controls.append(dashLink);
    } else if (this.drawer) {
      this.syncFlipButton(this.drawer.currentPrefs);
    }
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
    restoreDraftBtn.addEventListener("click", () => { void this.applyRecoveredDraft(); });
    const discardDraftBtn = this.makeBtn("Discard", "Discard local draft backup", "persea-notes__btn");
    discardDraftBtn.addEventListener("click", () => { this.discardRecoveredDraft(); });
    recoveryActions.append(restoreDraftBtn, discardDraftBtn);
    recoveryBanner.append(recoveryText, recoveryActions);
    this.recoveryBanner = recoveryBanner;

    // --- Deleted-elsewhere banner ---
    const deletedBanner = this.doc.createElement("div");
    deletedBanner.className = "persea-notes__banner persea-notes__deleted";
    deletedBanner.hidden = true;
    deletedBanner.setAttribute("role", "alert");
    const deletedText = this.doc.createElement("span");
    deletedText.textContent = "This note was deleted on another device. Save your edits as a new note or discard them.";
    const deletedActions = this.doc.createElement("div");
    deletedActions.className = "persea-notes__banner-actions";
    const keepNewBtn = this.makeBtn("Keep as new note", "Save local edits under a fresh note filename", "persea-notes__btn persea-notes__btn--primary");
    keepNewBtn.addEventListener("click", () => { void this.keepDeletedAsNewNote(); });
    const closeDeletedBtn = this.makeBtn("Discard edits", "Discard local edits and close tab (10s Undo)", "persea-notes__btn persea-notes__btn--danger");
    closeDeletedBtn.addEventListener("click", () => { void this.discardDeletedTab(); });
    deletedActions.append(keepNewBtn, closeDeletedBtn);
    deletedBanner.append(deletedText, deletedActions);
    this.deletedBanner = deletedBanner;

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

    // --- First-class All Notes library view (body-hosted, shared across workspaces & devices) ---
    const libraryView = this.doc.createElement("div");
    libraryView.className = "persea-notes__library";
    libraryView.hidden = true;
    libraryView.tabIndex = -1;
    libraryView.setAttribute("role", "region");
    libraryView.setAttribute("aria-label", "All notes");
    const libraryHead = this.doc.createElement("div");
    libraryHead.className = "persea-notes__library-head";
    const libraryTitleRow = this.doc.createElement("div");
    libraryTitleRow.className = "persea-notes__library-title-row";
    const libraryTitleGroup = this.doc.createElement("div");
    libraryTitleGroup.className = "persea-notes__library-title-group";
    const libraryHeading = this.doc.createElement("span");
    libraryHeading.className = "persea-notes__library-title";
    libraryHeading.textContent = "All notes";
    const libraryCount = this.doc.createElement("span");
    libraryCount.className = "persea-notes__library-count";
    libraryTitleGroup.append(libraryHeading, libraryCount);
    const libraryNewBtn = this.makeBtn("+ New note", "Create a new note", "persea-notes__btn persea-notes__btn--primary persea-notes__library-new");
    libraryNewBtn.addEventListener("click", () => {
      this.closePopovers();
      this.createNewTab(this.activeRealm);
    });
    libraryTitleRow.append(libraryTitleGroup, libraryNewBtn);
    const librarySubtitle = this.doc.createElement("p");
    librarySubtitle.className = "persea-notes__library-subtitle";
    librarySubtitle.textContent = "Shared across workspaces & devices \u00b7 saved on server";
    const allHead = this.doc.createElement("div");
    allHead.className = "persea-notes__popover-head";
    const allSearch = this.doc.createElement("input");
    allSearch.type = "search";
    allSearch.className = "persea-notes__search";
    allSearch.placeholder = "Filter notes\u2026";
    allSearch.setAttribute("aria-label", "Filter notes");
    allSearch.addEventListener("input", () => {
      this.userInteractionSeq += 1;
      this.renderAllList();
    });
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
      this.hydrationGen += 1;
      this.hydrating = false;
      this.userInteractionSeq += 1;
      this.dictation?.reset();
      this.activeRealm = allRealmSelect.value;
      this.syncAllButtonLabel();
      this.renderAllList();
      if (this.viewMode === "library") this.updateLibraryFooter();
      void this.refreshAllList();
    });
    allHead.append(allSearch, allRealmSelect);
    libraryHead.append(libraryTitleRow, librarySubtitle, allHead);
    const allList = this.doc.createElement("div");
    allList.className = "persea-notes__list";
    libraryView.append(libraryHead, allList);
    this.libraryViewEl = libraryView;
    this.libraryCountEl = libraryCount;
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
    this.insertEditor = Object.freeze({
      isOpen: () => this.isSurfaceOpen() && !editor.hidden && Boolean(this.activeTab()),
      target: () => {
        const tab = this.activeTab();
        if (!tab || tab.locked || editor.readOnly || editor.disabled) return undefined;
        return Object.freeze({ realm: tab.realm, scope: `notes\0${tab.realm}\0${insertDocumentId(tab)}`, place: "the note" });
      },
      insert: (text: string, beforeFocus?: () => void) => {
        const outcome = insertReferenceAtCaret(editor, text, (next) => utf8ByteLength(next) <= NOTE_MAX_BYTES, beforeFocus);
        if (outcome === true) this.handleEditorInput();
        return outcome;
      },
    });
    const engage = (): void => { options.insertEditors?.engage(this.insertEditor); };
    editor.addEventListener("focus", engage);
    editor.addEventListener("pointerdown", engage);

    const preview = this.doc.createElement("div");
    preview.className = "persea-notes__preview persea-md";
    preview.hidden = true;
    preview.tabIndex = 0;
    preview.addEventListener("click", (event) => {
      const target = event.target;
      if (target instanceof HTMLElement && target.classList.contains("persea-md-img")) {
        target.dataset.zoom = target.dataset.zoom === "full" ? "" : "full";
      }
    });
    this.previewEl = preview;

    // Persistent hidden file picker OUTSIDE overflowPopover so renderOverflowMenu
    // never destroys it and iOS Safari accepts synchronous input.click().
    const imageInput = this.doc.createElement("input");
    imageInput.type = "file";
    imageInput.className = "persea-notes__file-input";
    imageInput.accept = "image/png,image/jpeg,image/gif,image/webp";
    imageInput.multiple = true;
    imageInput.hidden = true;
    imageInput.setAttribute("aria-hidden", "true");
    imageInput.tabIndex = -1;
    imageInput.addEventListener("change", () => {
      const files = imageInput.files ? Array.from(imageInput.files) : [];
      imageInput.value = "";
      if (files.length > 0) {
        void this.attachImageFiles(files);
      }
    });
    this.imageInputEl = imageInput;

    const empty = this.doc.createElement("div");
    empty.className = "persea-notes__empty";
    empty.textContent = "No note open. Click + to start a new note or open one from All.";
    empty.hidden = true;
    this.emptyEl = empty;

    body.append(libraryView, editor, preview, empty);

    // --- Footer ---
    const footer = this.doc.createElement("div");
    footer.className = "persea-notes__footer";
    const pathEl = this.doc.createElement("code");
    pathEl.className = "persea-notes__path";
    pathEl.title = "Click to copy note path";
    pathEl.addEventListener("click", () => {
      if (this.viewMode === "note") void this.copyActivePath();
    });
    this.pathEl = pathEl;
    const statusEl = this.doc.createElement("span");
    statusEl.className = "persea-notes__status";
    statusEl.setAttribute("aria-live", "polite");
    statusEl.textContent = "Saved";
    this.statusEl = statusEl;
    if (options.speechToText?.enabled) {
      this.dictation = new DictationBar(editor, options.speechToText, {
        destination: "note",
        available: () => !this.disposed && this.isSurfaceOpen() && this.mode === "edit" && this.viewMode === "note"
          && !!this.dictationTab && !this.dictationTab.locked && this.activeTab() === this.dictationTab,
        // A scratch note acquires its permanent key on the first autosave.
        // Object identity keeps the same editor valid across that rename.
        scope: () => this.currentScope,
        generation: () => this.hydrationGen,
        fits: value => {
          const bytes = utf8ByteLength(value);
          if (bytes > NOTE_MAX_BYTES) return { message: "Note exceeds the 1 MiB save limit. Trim it before inserting." };
          if (!this.fitsDraftBackup(this.dictationTab!.key, bytes)) {
            return { message: "Note exceeds local backup storage (256 KiB). Trim it or choose Add anyway to rely on server autosave.", allowOverride: true };
          }
        },
      });
      this.dictation.mic.hidden = true;
      this.dictation.normal.append(pathEl, statusEl, this.dictation.undoButton, this.dictation.mic);
      this.dictation.slot.classList.add("persea-notes__footer");
      body.append(this.dictation.details, this.dictation.pill);
    } else footer.append(pathEl, statusEl);

    root.append(
      header,
      renameBar,
      conflictBanner,
      recoveryBanner,
      deletedBanner,
      undoBanner,
      sendPopover,
      overflowPopover,
      body,
      this.dictation?.slot ?? footer,
      imageInput,
    );
    mountHost.append(root);

    // Whole-drawer drag-and-drop protection: prevent missed image drops from
    // navigating the browser away from the terminal app.
    const hasDraggedFiles = (event: DragEvent): boolean => {
      const types = event.dataTransfer?.types;
      if (!types) return false;
      for (let i = 0; i < types.length; i++) {
        if (types[i] === "Files") return true;
      }
      return false;
    };
    const onDragEnter = (event: DragEvent) => {
      if (!hasDraggedFiles(event) || this.viewMode !== "note" || !this.activeTab()) return;
      event.preventDefault();
      this.dragDepth += 1;
      root.dataset.dropActive = "true";
    };
    const onDragOver = (event: DragEvent) => {
      if (!hasDraggedFiles(event)) return;
      event.preventDefault();
      const canDrop = this.viewMode === "note" && Boolean(this.activeTab()) && this.imageMaxBytes > 0;
      if (event.dataTransfer) event.dataTransfer.dropEffect = canDrop ? "copy" : "none";
      if (canDrop) root.dataset.dropActive = "true";
    };
    const onDragLeave = (event: DragEvent) => {
      if (!hasDraggedFiles(event)) return;
      this.dragDepth = Math.max(0, this.dragDepth - 1);
      if (this.dragDepth === 0) {
        delete root.dataset.dropActive;
      }
    };
    const onDrop = (event: DragEvent) => {
      if (!hasDraggedFiles(event)) return;
      event.preventDefault();
      event.stopPropagation();
      this.dragDepth = 0;
      delete root.dataset.dropActive;
      if (this.viewMode !== "note" || !this.activeTab()) return;
      const files = event.dataTransfer?.files ? Array.from(event.dataTransfer.files) : [];
      if (files.length === 0) return;
      if (this.imageMaxBytes <= 0) {
        this.setStatus("Image attachments are disabled");
        return;
      }
      const images = files.filter((f) => ALLOWED_NOTE_IMAGE_MIMES.has(f.type) || f.type === "");
      if (images.length === 0) {
        this.setStatus("Only PNG, JPEG, GIF, or WebP images can be attached");
        return;
      }
      void this.attachImageFiles(images);
    };
    root.addEventListener("dragenter", onDragEnter);
    root.addEventListener("dragover", onDragOver);
    root.addEventListener("dragleave", onDragLeave);
    root.addEventListener("drop", onDrop);
    this.cleanup.push(() => {
      root.removeEventListener("dragenter", onDragEnter);
      root.removeEventListener("dragover", onDragOver);
      root.removeEventListener("dragleave", onDragLeave);
      root.removeEventListener("drop", onDrop);
    });

    this.applyEditorPrefs();
    this.renderOverflowMenu();
    this.renderActiveTab();

    // Outside-click dismisses open popovers inside drawer.
    const onRootPointerDown = (event: PointerEvent) => {
      if (this.openPopover === "none") return;
      const target = event.target as Node | null;
      if (!target) return;
      if (
        this.sendPopover.contains(target)
        || this.overflowPopover.contains(target)
        || this.sendBtn.contains(target)
        || this.overflowBtn.contains(target)
      ) {
        return;
      }
      this.closePopovers();
    };
    root.addEventListener("pointerdown", onRootPointerDown);

    if (this.isPageMode) {
      const onPageKeyDown = (event: KeyboardEvent) => {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key !== "Escape") return;
        if (this.handleDrawerEscape()) {
          event.preventDefault();
          event.stopPropagation();
        }
      };
      root.addEventListener("keydown", onPageKeyDown);
      const onPageBeforeUnload = (event: BeforeUnloadEvent) => {
        if (this.hasPendingEdits()) {
          event.preventDefault();
          event.returnValue = "";
        }
      };
      this.win.addEventListener("beforeunload", onPageBeforeUnload);
      this.cleanup.push(
        () => root.removeEventListener("keydown", onPageKeyDown),
        () => this.win.removeEventListener("beforeunload", onPageBeforeUnload),
      );
    }

    const onVisibilityChange = () => {
      if (this.doc.visibilityState === "hidden") {
        this.flushKeepaliveOnUnload();
      } else if (this.isSurfaceOpen()) {
        void this.refreshActiveFromDisk(true);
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

  private isSurfaceOpen(): boolean {
    return this.isPageMode ? !this.disposed : Boolean(this.drawer?.isOpen);
  }

  get isOpen(): boolean { return this.isSurfaceOpen(); }
  get side(): DrawerSide { return this.drawer?.side ?? "left"; }
  get homeSide(): DrawerSide { return this.drawer?.homeSide ?? "left"; }
  get widthPct(): number { return this.drawer?.widthPct ?? 100; }

  renderedWidthPx(): number { return this.drawer?.renderedWidthPx() ?? this.rootEl.getBoundingClientRect().width; }
  setSide(side: DrawerSide, explicitByUser = true): void { this.drawer?.setSide(side, explicitByUser); }

  isCoveringViewport(): boolean { return this.drawer?.isCoveringViewport() ?? true; }
  containsFocus(): boolean {
    if (this.drawer) return this.drawer.containsFocus();
    const active = this.doc.activeElement;
    return Boolean(active && this.element.contains(active));
  }

  beginActivation(): number {
    const token = ++this.noteActivationSeq;
    const drawerToken = this.drawer ? this.drawer.beginActivation() : 0;
    this.pendingActivation = Object.freeze({
      token,
      drawerToken,
      interactionSeq: this.userInteractionSeq,
      editClock: this.editClock,
      scope: this.currentScope,
    });
    return token;
  }

  hasPendingEdits(): boolean {
    return this.tabs.some((tab) => this.isTabPendingOrDirty(tab) || tab.locked);
  }

  /**
   * Flushes all dirty tabs cleanly via normal non-keepalive saves before
   * unmounting a standalone page view. Returns `false` (retaining the editor
   * and showing the offending tab/banner) if any save fails or a conflict/
   * remote-deletion remains unresolved.
   */
  async flushBeforeLeave(): Promise<boolean> {
    if (this.disposed) return true;
    this.clearSaveTimers();
    this.flushPendingDraftBackup();
    await this.assetUploadChain;
    if (this.disposed) return true;
    for (const tab of [...this.tabs]) {
      if (this.disposed) return true;
      await this.awaitPendingSaves(tab);
      if (this.disposed || !this.tabs.includes(tab)) continue;
      if (tab.locked || tab.conflictRemote || tab.deletedRemotely) {
        this.activeTabKey = tab.key;
        this.viewMode = "note";
        this.renderTabs();
        this.renderActiveTab();
        this.setStatusForTab(tab, "Resolve unsaved changes before leaving");
        return false;
      }
      if (tab.dirty) {
        const saved = await this.saveTabSerialized(tab, false);
        if (this.disposed) return true;
        if (!saved || tab.dirty || tab.conflictRemote || tab.deletedRemotely) {
          this.activeTabKey = tab.key;
          this.viewMode = "note";
          this.renderTabs();
          this.renderActiveTab();
          this.setStatusForTab(tab, tab.conflictRemote ? "Conflict — resolve before leaving" : "Could not save changes — resolve before leaving");
          return false;
        }
      }
      if (tab.unackedWrites.some((u) => !u.inFlight)) {
        const reconciled = await this.reconcileUncertainWritesBeforeCommit(tab);
        if (this.disposed) return true;
        if (!reconciled || tab.dirty || tab.conflictRemote || tab.deletedRemotely) {
          this.activeTabKey = tab.key;
          this.viewMode = "note";
          this.renderTabs();
          this.renderActiveTab();
          this.setStatusForTab(tab, "Could not confirm save — resolve before leaving");
          return false;
        }
      }
    }
    return !this.hasPendingEdits();
  }

  setWorkspaceContextLabel(label?: string): void {
    const cleaned = label?.trim() || undefined;
    if (cleaned === this.workspaceContextLabel) return;
    this.workspaceContextLabel = cleaned;
    if (this.viewMode === "library") {
      this.renderAllList();
    }
  }

  private isNarrowOrCoarseViewport(): boolean {
    const vw = this.win.innerWidth || 1280;
    const coarse = this.win.matchMedia?.("(pointer: coarse)").matches === true;
    return vw <= 719 || coarse;
  }

  open(opts?: Readonly<{ realm?: string; focus?: boolean; preferredSide?: DrawerSide }>): boolean {
    if (this.disposed || this.options.realms.length === 0) return false;
    this.pendingActivation = undefined;
    const wasOpen = this.isSurfaceOpen();
    if (opts?.realm && this.options.realms.includes(opts.realm)) {
      if (opts.realm !== this.activeRealm) this.dictation?.reset();
      this.activeRealm = opts.realm;
      this.allRealmSelect.value = opts.realm;
    }
    const landOnLibrary = !this.isPageMode && !wasOpen && this.isNarrowOrCoarseViewport();
    if (landOnLibrary) {
      this.viewMode = "library";
    }
    const focusBefore = this.doc.activeElement;
    const startInteractionSeq = ++this.userInteractionSeq;
    const shown = this.drawer
      ? this.drawer.show({
        ...(opts?.preferredSide ? { preferredSide: opts.preferredSide } : {}),
      })
      : true;
    if (!shown) return false;
    // Move focus immediately into the drawer so typing never leaks to an
    // underlying terminal while hydration runs, and Escape works right away.
    // While initial hydration will hide libraryViewEl/editorEl/previewEl, focus
    // the always-visible rootEl so focus never falls back to document.body.
    let initialFocusTarget: HTMLElement | undefined;
    if (opts?.focus !== false) {
      if (this.tabs.length === 0) {
        initialFocusTarget = this.rootEl;
        this.rootEl.focus({ preventScroll: true });
      } else if (landOnLibrary || this.viewMode === "library") {
        initialFocusTarget = this.isNarrowOrCoarseViewport() ? this.libraryViewEl : this.allSearchInput;
        this.focusLibrarySurface();
      } else {
        initialFocusTarget = this.rootEl;
        this.rootEl.focus({ preventScroll: true });
      }
    }
    void this.ensureScopeHydrated(landOnLibrary).then(() => {
      if (this.disposed || !this.isSurfaceOpen() || this.userInteractionSeq !== startInteractionSeq) return;
      if (opts?.focus === false || this.renamingKey !== undefined) return;
      const nowActive = this.doc.activeElement;
      if (nowActive !== initialFocusTarget && nowActive !== focusBefore && nowActive !== this.doc.body) {
        return;
      }
      if (this.viewMode === "library") {
        this.focusLibrarySurface();
        return;
      }
      this.focusNoteAfterPick();
    }).catch(() => {
      if (!this.disposed) this.setStatus("Failed to load notes");
    });
    return true;
  }

  /**
   * Opens a specific realm note directly (never toggling an open drawer closed
   * and never landing on the mobile library view). Revalidates via ETag even if
   * the tab is already active so external agent edits appear immediately, and
   * optionally jumps to and selects cited 1-based line(s) in editor mode.
   */
  openNote(target: NotesOpenTarget, opts?: NotesOpenOptions): boolean {
    if (this.disposed || !this.options.realms.includes(target.realm) || !isValidNoteName(target.name)) {
      return false;
    }
    let drawerActivationToken: number | undefined;
    if (opts?.activationToken !== undefined) {
      const rec = this.pendingActivation;
      if (
        !rec
        || rec.token !== opts.activationToken
        || rec.interactionSeq !== this.userInteractionSeq
        || rec.editClock !== this.editClock
        || rec.scope !== this.currentScope
      ) {
        return false;
      }
      this.pendingActivation = undefined;
      drawerActivationToken = rec.drawerToken;
    } else {
      this.pendingActivation = undefined;
    }
    const shown = this.drawer
      ? this.drawer.show({
        ...(opts?.preferredSide ? { preferredSide: opts.preferredSide } : {}),
        ...(drawerActivationToken !== undefined ? { activationToken: drawerActivationToken } : {}),
      })
      : true;
    if (!shown) return false;
    if (target.realm !== this.activeRealm) {
      this.dictation?.reset();
      this.activeRealm = target.realm;
      this.allRealmSelect.value = target.realm;
    }
    this.pageNotFoundMessage = undefined;
    if (opts?.focus !== false && !this.containsFocus()) {
      this.rootEl.focus({ preventScroll: true });
    }
    void this.openExistingNote(target.realm, target.name, {
      ...(target.line !== undefined ? { line: target.line } : {}),
      ...(target.endLine !== undefined ? { endLine: target.endLine } : {}),
      focus: opts?.focus !== false,
      forceRefresh: true,
    });
    return true;
  }

  toggle(defaultRealm?: string, opts?: Readonly<{ preferredSide?: DrawerSide }>): boolean {
    if (this.disposed) return false;
    if (this.drawer?.isOpen) {
      this.close();
      return false;
    }
    return this.open({
      ...(defaultRealm ? { realm: defaultRealm } : {}),
      ...(opts?.preferredSide ? { preferredSide: opts.preferredSide } : {}),
      focus: true,
    });
  }

  close(): void {
    this.pendingActivation = undefined;
    this.drawer?.close();
  }

  setWorkspaceScope(scope: string | undefined): void {
    const normalized = scope || "standalone";
    if (normalized === this.currentScope) return;
    this.pendingActivation = undefined;
    this.dictation?.reset();
    this.flushPendingDraftBackup();
    const leavingScope = this.currentScope;
    const leavingTabs = [...this.tabs];
    // Park any dirty, saving, or conflicted tabs in memory so a failed save on
    // a >256 KiB note (beyond localStorage recovery) is never silently lost when
    // switching workspaces and returning.
    const parked = this.parkedScopeTabs.get(leavingScope) ?? new Map<string, TabState>();
    for (const tab of leavingTabs) {
      if (this.isTabPendingOrDirty(tab)) {
        parked.set(tab.key, tab);
      } else {
        parked.delete(tab.key);
      }
    }
    if (parked.size > 0) {
      this.parkedScopeTabs.set(leavingScope, parked);
    } else {
      this.parkedScopeTabs.delete(leavingScope);
    }
    void this.flushAllDirtyTabs();
    this.closePopovers();
    this.cancelRename();
    this.hydrationGen += 1;
    this.hydrating = false;
    this.scopeHydrated = false;
    this.bgHydrationGen += 1;
    this.closedBeforeHydration.clear();
    this.unresolvedSavedTabs.clear();
    this.activeLineRange = undefined;
    this.currentScope = normalized;
    this.tabs = [];
    this.activeTabKey = undefined;
    this.renderTabs();
    this.renderActiveTab();
    if (this.isSurfaceOpen()) {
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
    const parked = this.parkedScopeTabs.get(fromScope);
    if (parked) {
      this.parkedScopeTabs.set(toScope, parked);
      this.parkedScopeTabs.delete(fromScope);
    }
    if (this.currentScope === fromScope) {
      this.currentScope = toScope;
      if (this.hydrating) {
        this.hydrationGen += 1;
        this.hydrating = false;
        if (this.isSurfaceOpen()) {
          void this.ensureScopeHydrated().catch(() => {
            if (!this.disposed) this.setStatus("Failed to load notes");
          });
        }
      }
    }
  }

  private isTabPendingOrDirty(tab: TabState): boolean {
    return Boolean(
      tab.dirty
      || tab.saving
      || tab.conflictRemote
      || tab.deletedRemotely
      || tab.pendingKeepalive
      || tab.unackedWrites.length > 0,
    );
  }

  private setStatusForTab(tab: TabState, message: string): void {
    if (this.viewMode !== "note" || this.activeTab() !== tab) return;
    this.setStatus(message);
  }

  private announceSavedIfClean(tab: TabState): void {
    if (
      this.viewMode === "note"
      && this.activeTab() === tab
      && !tab.dirty
      && !tab.conflictRemote
      && !tab.deletedRemotely
      && !tab.unackedWrites.some((u) => !u.inFlight)
    ) {
      this.setStatus(tab.persisted ? "Saved" : "New draft");
    }
  }

  private recordUnackedWrite(
    tab: TabState,
    kind: "create" | "replace",
    baseSha: string,
    payload: string,
    editRev: number,
    mergeBaseLocal?: string,
  ): number {
    const id = ++this.writeSeq;
    tab.unackedWrites.push({
      id,
      kind,
      baseSha,
      payload,
      editRev,
      ...(mergeBaseLocal !== undefined ? { mergeBaseLocal } : {}),
      inFlight: true,
    });
    return id;
  }

  private removeUnackedWrite(tab: TabState, id: number): void {
    const idx = tab.unackedWrites.findIndex((u) => u.id === id);
    if (idx >= 0) tab.unackedWrites.splice(idx, 1);
  }

  private finishSupersededWrite(tab: TabState, id: number): boolean {
    this.removeUnackedWrite(tab, id);
    tab.dirty = tab.content !== tab.lastSavedContent;
    this.pruneParkedTabIfClean(tab);
    if (!tab.dirty && !tab.conflictRemote && !tab.deletedRemotely && tab.unackedWrites.length === 0 && !tab.pendingKeepalive) {
      this.deleteDraftBackupIfOwned(tab, tab.lastSavedContent, { requireContentMatch: true });
      this.announceSavedIfClean(tab);
    }
    if (this.tabs.includes(tab)) {
      this.renderTabs();
    }
    return !tab.dirty && !tab.conflictRemote && !tab.deletedRemotely;
  }

  private couldSupersededFailureStillCommit(tab: TabState, id: number): boolean {
    const sub = tab.unackedWrites.find((u) => u.id === id);
    if (!sub) return false;
    const conflictSha = tab.conflictRemote?.sha256;
    if (
      sub.payload === tab.lastSavedContent
      && !sub.disavowed
      && (!conflictSha || sub.payload === tab.conflictRemote?.content)
    ) {
      return false;
    }
    if (sub.kind === "replace") {
      return sub.baseSha === tab.sha256 || (Boolean(conflictSha) && sub.baseSha === conflictSha);
    }
    return !tab.persisted;
  }

  private async handleSupersededAmbiguousFailure(
    tab: TabState,
    writeId: number,
    forceCreateEmpty: boolean,
    staleRetry: boolean,
  ): Promise<boolean> {
    if (tab.discarded) {
      this.removeUnackedWrite(tab, writeId);
      return false;
    }
    if (!this.couldSupersededFailureStillCommit(tab, writeId)) {
      return this.finishSupersededWrite(tab, writeId);
    }
    // The superseded conditional PUT could still have committed against our
    // current acknowledged SHA or an outstanding conflict's SHA (e.g. delayed
    // merge retry committing after an identical-content keepalive or keepalive
    // 412, then losing its response). Retain uncertainty, drop any stale
    // "Saved" label, and probe disk before declaring the tab clean!
    this.markUnackedWriteUncertain(tab, writeId);
    this.writeDraftBackupForTab(tab);
    if (this.tabs.includes(tab)) {
      if (!tab.conflictRemote && !tab.deletedRemotely) {
        this.setStatusForTab(tab, "Unsaved");
      }
      this.renderTabs();
    }
    const reconciled = await this.reconcileUncertainWritesBeforeCommit(tab);
    if (this.disposed || !reconciled || tab.conflictRemote || tab.deletedRemotely) return false;
    tab.dirty = tab.content !== tab.lastSavedContent;
    if (!tab.dirty) {
      if (tab.unackedWrites.length === 0 && !tab.pendingKeepalive) {
        this.deleteDraftBackupIfOwned(tab, tab.lastSavedContent, { requireContentMatch: true });
        this.announceSavedIfClean(tab);
        if (this.tabs.includes(tab)) this.renderTabs();
      }
      return true;
    }
    if (!staleRetry) {
      return this.saveTabNow(tab, forceCreateEmpty, true);
    }
    this.setStatusForTab(tab, "Unsaved");
    this.scheduleSave();
    return false;
  }

  private async handleSupersededKeepaliveAmbiguousFailure(tab: TabState, writeId: number): Promise<void> {
    if (tab.discarded) {
      this.removeUnackedWrite(tab, writeId);
      return;
    }
    if (!this.couldSupersededFailureStillCommit(tab, writeId)) {
      this.finishSupersededWrite(tab, writeId);
      return;
    }
    this.markUnackedWriteUncertain(tab, writeId);
    this.writeDraftBackupForTab(tab);
    if (this.tabs.includes(tab)) {
      if (!tab.conflictRemote && !tab.deletedRemotely) {
        this.setStatusForTab(tab, "Unsaved");
      }
      this.renderTabs();
    }
    const reconciled = await this.reconcileUncertainWritesBeforeCommit(tab);
    if (this.disposed || !reconciled || tab.conflictRemote || tab.deletedRemotely) return;
    tab.dirty = tab.content !== tab.lastSavedContent;
    if (tab.dirty) {
      this.writeDraftBackupForTab(tab);
      this.setStatusForTab(tab, "Unsaved");
      this.scheduleSave();
    } else if (tab.unackedWrites.length === 0) {
      this.deleteDraftBackupIfOwned(tab, tab.lastSavedContent, { requireContentMatch: true });
      this.announceSavedIfClean(tab);
      if (this.tabs.includes(tab)) this.renderTabs();
    }
  }

  private async handleSupersededSavedDoc(
    tab: TabState,
    writeId: number,
    doc: NoteDocument,
    forceCreateEmpty: boolean,
    staleRetry: boolean,
  ): Promise<boolean> {
    if (tab.discarded) {
      this.removeUnackedWrite(tab, writeId);
      return false;
    }
    if (doc.sha256 === tab.sha256 && !tab.conflictRemote && !tab.deletedRemotely) {
      if (this.finishSupersededWrite(tab, writeId)) return true;
      if (tab.conflictRemote || tab.deletedRemotely) return false;
      return !staleRetry ? this.saveTabNow(tab, forceCreateEmpty, true) : false;
    }
    // A superseded PUT returned a DIFFERENT SHA than our current acknowledged
    // baseline (or landed while a conflict/deletion banner was open) — it may
    // have committed AFTER the newer ack or BEFORE deletion. Ensure a
    // submission record exists, keep it uncertain, and probe disk before
    // declaring the tab clean or clearing deletion recovery!
    if (!tab.unackedWrites.some((u) => u.id === writeId)) {
      tab.unackedWrites.push({
        id: writeId,
        kind: "replace",
        baseSha: "",
        payload: doc.content,
        editRev: -1,
        disavowed: true,
        inFlight: false,
      });
      tab.uncertainGen += 1;
    } else {
      this.markUnackedWriteUncertain(tab, writeId);
    }
    this.writeDraftBackupForTab(tab);
    if (this.tabs.includes(tab)) {
      if (!tab.conflictRemote && !tab.deletedRemotely) {
        this.setStatusForTab(tab, "Unsaved");
      }
      this.renderTabs();
    }
    const reconciled = await this.reconcileUncertainWritesBeforeCommit(tab);
    if (this.disposed || !reconciled || tab.conflictRemote || tab.deletedRemotely) return false;
    tab.dirty = tab.content !== tab.lastSavedContent;
    if (!tab.dirty) {
      if (tab.unackedWrites.length === 0 && !tab.pendingKeepalive) {
        this.deleteDraftBackupIfOwned(tab, tab.lastSavedContent, { requireContentMatch: true });
        this.announceSavedIfClean(tab);
        if (this.tabs.includes(tab)) this.renderTabs();
      }
      return true;
    }
    if (!staleRetry) {
      return this.saveTabNow(tab, forceCreateEmpty, true);
    }
    this.setStatusForTab(tab, "Unsaved");
    this.scheduleSave();
    return false;
  }

  private async handleSupersededKeepaliveSavedDoc(
    tab: TabState,
    writeId: number,
    doc: NoteDocument,
  ): Promise<void> {
    if (tab.discarded) {
      this.removeUnackedWrite(tab, writeId);
      return;
    }
    if (doc.sha256 === tab.sha256 && !tab.conflictRemote && !tab.deletedRemotely) {
      this.finishSupersededWrite(tab, writeId);
      return;
    }
    if (!tab.unackedWrites.some((u) => u.id === writeId)) {
      tab.unackedWrites.push({
        id: writeId,
        kind: "replace",
        baseSha: "",
        payload: doc.content,
        editRev: -1,
        disavowed: true,
        inFlight: false,
      });
      tab.uncertainGen += 1;
    } else {
      this.markUnackedWriteUncertain(tab, writeId);
    }
    this.writeDraftBackupForTab(tab);
    if (this.tabs.includes(tab)) {
      if (!tab.conflictRemote && !tab.deletedRemotely) {
        this.setStatusForTab(tab, "Unsaved");
      }
      this.renderTabs();
    }
    const reconciled = await this.reconcileUncertainWritesBeforeCommit(tab);
    if (this.disposed || !reconciled || tab.conflictRemote || tab.deletedRemotely) return;
    tab.dirty = tab.content !== tab.lastSavedContent;
    if (tab.dirty) {
      this.writeDraftBackupForTab(tab);
      this.setStatusForTab(tab, "Unsaved");
      this.scheduleSave();
    } else if (tab.unackedWrites.length === 0) {
      this.deleteDraftBackupIfOwned(tab, tab.lastSavedContent, { requireContentMatch: true });
      this.announceSavedIfClean(tab);
      if (this.tabs.includes(tab)) this.renderTabs();
    }
  }

  private markUnackedWriteUncertain(tab: TabState, id: number): void {
    const entry = tab.unackedWrites.find((u) => u.id === id);
    if (entry) {
      entry.inFlight = false;
      tab.uncertainGen += 1;
    }
    if (tab.unackedWrites.length > 8) {
      const oldestNonInFlight = tab.unackedWrites.findIndex((u) => !u.inFlight);
      if (oldestNonInFlight >= 0) tab.unackedWrites.splice(oldestNonInFlight, 1);
    }
  }

  private findMatchingUnackedWrite(
    tab: TabState,
    content: string,
    kind?: "create" | "replace",
  ): PendingSubmission | undefined {
    for (let i = tab.unackedWrites.length - 1; i >= 0; i -= 1) {
      const u = tab.unackedWrites[i]!;
      if (kind && u.kind !== kind) continue;
      if (u.payload === content) return u;
    }
    return undefined;
  }

  /**
   * Reconciles a confirmed server document matching one of our own unacked
   * submissions (`ownMatch`). For ordinary editor snapshots, adopts `doc` as
   * the acknowledged baseline WITHOUT overwriting `tab.content` (preserving
   * subsequent local deletions). For append-only merge-retry submissions
   * (`ownMatch.mergeBaseLocal !== undefined`), preserves the committed remote
   * contribution by adopting `doc.content` when unchanged, carrying pure
   * append tails onto `doc.content`, or raising an explicit conflict on
   * non-append concurrent edits.
   */
  private adoptServerBaseline(
    tab: TabState,
    doc: NoteDocument,
    ownMatch?: PendingSubmission,
  ): "adopted" | "conflict" {
    const matchedWriteId = ownMatch?.id;
    const pruneMatched = () => {
      tab.unackedWrites = tab.unackedWrites.filter((u) => {
        if (matchedWriteId !== undefined && u.id === matchedWriteId) return false;
        if (!u.inFlight && (matchedWriteId === undefined || u.id <= matchedWriteId || u.payload === doc.content)) {
          return false;
        }
        return true;
      });
    };

    if (ownMatch?.disavowed) {
      // An earlier in-flight write that explicit conflict resolution disavowed
      // still committed on disk — surface an explicit conflict instead of
      // silently undoing Reload disk / Keep both / Overwrite!
      pruneMatched();
      this.setTabConflict(tab, doc);
      if (this.tabs.includes(tab)) {
        this.writeDraftBackupForTab(tab);
        this.renderBanners();
        this.renderTabs();
        this.setStatusForTab(tab, "Conflict — earlier save committed after conflict resolution");
      }
      return "conflict";
    }

    if (ownMatch?.mergeBaseLocal !== undefined) {
      pruneMatched();
      if (tab.editRev === ownMatch.editRev) {
        this.applySavedDoc(tab, doc, ownMatch.editRev, ownMatch.mergeBaseLocal);
        if (this.activeTab() === tab) {
          this.syncEditorValuePreservingCaret(tab.content);
          this.renderPreviewIfVisible();
          this.setStatus("Merged remote append");
        }
        return "adopted";
      }
      if (ownMatch.mergeBaseLocal.length > 0 && tab.content.startsWith(ownMatch.mergeBaseLocal)) {
        const extraTail = tab.content.slice(ownMatch.mergeBaseLocal.length);
        tab.content = `${doc.content}${extraTail}`;
        tab.editRev += 1;
        tab.derivedTitle = deriveClientTitle(tab.name, tab.content);
        tab.displayTitle = tab.title || tab.derivedTitle;
        this.applySavedDoc(tab, doc, -1);
        if (this.activeTab() === tab) {
          this.syncEditorValuePreservingCaret(tab.content);
          this.renderPreviewIfVisible();
          this.setStatus("Merged remote append — saving new edits…");
        }
        return "adopted";
      }
      this.setTabConflict(tab, doc);
      if (this.tabs.includes(tab)) {
        this.writeDraftBackupForTab(tab);
        this.renderBanners();
        this.renderTabs();
        this.setStatusForTab(tab, "Conflict — choose Keep both or Overwrite");
      }
      return "conflict";
    }

    tab.persisted = true;
    tab.ackGen += 1;
    tab.path = doc.path;
    tab.sha256 = doc.sha256;
    tab.etag = doc.etag ?? doc.sha256;
    tab.title = doc.title ?? "";
    tab.derivedTitle = doc.derived_title;
    tab.displayTitle = doc.display_title;
    tab.lastSavedContent = doc.content;
    tab.conflictRemote = undefined;
    tab.deletedRemotely = false;
    this.deleteLegacyBackupIfUnchanged(tab);
    pruneMatched();
    tab.dirty = tab.content !== tab.lastSavedContent;
    this.pruneParkedTabIfClean(tab);
    if (this.tabs.includes(tab)) {
      this.renderTabs();
      this.renderBanners();
      if (this.viewMode === "note" && this.activeTab() === tab) {
        this.pathEl.textContent = tab.path;
      }
    }
    return "adopted";
  }

  /**
   * Probes the server once when a tab has unacknowledged/uncertain writes
   * (`!inFlight`) before committing a clean close, reverted-to-base save, or
   * Delete. Adopts matching self-authored disk writes so subsequent local
   * deletions are NEVER silently dropped; raises an explicit conflict if disk
   * holds a differing version; returns false on conflict or offline failure.
   */
  private async reconcileUncertainWritesBeforeCommit(tab: TabState, retriesLeft = 2): Promise<boolean> {
    if (tab.discarded) return false;
    const snapshotUncertainIds = new Set(tab.unackedWrites.filter((u) => !u.inFlight).map((u) => u.id));
    if (snapshotUncertainIds.size === 0) return true;
    const reqAckGen = tab.ackGen;
    const reqUncertainGen = tab.uncertainGen;
    try {
      const probe = await getNoteDoc(tab.realm, tab.name, { fetch: this.fetcher });
      if (this.disposed || tab.discarded || this.resolvingConflictTab === tab) return false;
      const hasNewerUncertain = tab.uncertainGen !== reqUncertainGen
        || tab.unackedWrites.some((u) => !u.inFlight && !snapshotUncertainIds.has(u.id));
      if (tab.ackGen !== reqAckGen || hasNewerUncertain) {
        if (tab.conflictRemote) return false;
        if (tab.unackedWrites.some((u) => !u.inFlight)) {
          if (retriesLeft > 0) {
            return this.reconcileUncertainWritesBeforeCommit(tab, retriesLeft - 1);
          }
          if (this.tabs.includes(tab)) {
            this.setStatusForTab(tab, "Unsaved");
            this.renderTabs();
          }
          return false;
        }
        return true;
      }
      if (probe.status === "ok") {
        const ownMatch = this.findMatchingUnackedWrite(tab, probe.doc.content, tab.persisted ? undefined : "create");
        if (ownMatch && !(ownMatch.disavowed && tab.persisted && probe.doc.sha256 === tab.sha256)) {
          return this.adoptServerBaseline(tab, probe.doc, ownMatch) === "adopted";
        }
        if (tab.persisted && probe.doc.sha256 === tab.sha256) {
          tab.unackedWrites = tab.unackedWrites.filter((u) => u.inFlight);
          this.pruneParkedTabIfClean(tab);
          if (this.tabs.includes(tab)) this.renderTabs();
          return true;
        }
        tab.unackedWrites = tab.unackedWrites.filter((u) => u.inFlight);
        this.setTabConflict(tab, probe.doc);
        if (this.tabs.includes(tab)) {
          this.renderBanners();
          this.renderTabs();
          this.setStatusForTab(tab, "Changed on disk — resolve conflict first");
        }
        return false;
      }
      if (probe.status === "not_found" && !tab.persisted) {
        tab.unackedWrites = tab.unackedWrites.filter((u) => u.inFlight);
        this.pruneParkedTabIfClean(tab);
        if (this.tabs.includes(tab)) this.renderTabs();
        return true;
      }
      if (probe.status === "not_found" && tab.persisted) {
        tab.unackedWrites = tab.unackedWrites.filter((u) => u.inFlight);
        tab.ackGen += 1;
        tab.conflictRemote = undefined;
        tab.deletedRemotely = true;
        this.writeDraftBackupForTab(tab);
        if (this.tabs.includes(tab)) {
          this.renderTabs();
          this.renderBanners();
          this.setStatusForTab(tab, "Deleted elsewhere — choose Keep as new note");
        }
        return false;
      }
      if (this.tabs.includes(tab) && !tab.conflictRemote) {
        this.setStatusForTab(tab, "Unsaved");
        this.renderTabs();
      }
      this.options.onToast?.("Could not verify whether note was saved on disk.");
      return false;
    } catch {
      if (!this.disposed) {
        if (this.tabs.includes(tab) && !tab.conflictRemote) {
          this.setStatusForTab(tab, "Unsaved");
          this.renderTabs();
        }
        this.options.onToast?.("Could not verify whether note was saved (offline).");
      }
      return false;
    }
  }

  private async verifyDisavowedAfterResolution(tab: TabState, cleanStatus?: string): Promise<void> {
    const ok = await this.reconcileUncertainWritesBeforeCommit(tab);
    if (this.disposed || !ok || tab.conflictRemote) return;
    tab.dirty = tab.content !== tab.lastSavedContent;
    this.pruneParkedTabIfClean(tab);
    if (!tab.dirty && tab.unackedWrites.length === 0 && !tab.pendingKeepalive) {
      this.deleteDraftBackupIfOwned(tab, tab.lastSavedContent, { requireContentMatch: true });
      if (cleanStatus) {
        this.setStatusForTab(tab, cleanStatus);
      } else {
        this.announceSavedIfClean(tab);
      }
      if (this.tabs.includes(tab)) this.renderTabs();
    }
  }

  private pruneParkedTabIfClean(tab: TabState): void {
    if (this.isTabPendingOrDirty(tab)) return;
    for (const [scope, map] of this.parkedScopeTabs.entries()) {
      if (map.get(tab.key) === tab) {
        map.delete(tab.key);
        if (map.size === 0) this.parkedScopeTabs.delete(scope);
      }
    }
  }

  /**
   * Moves any still-active parked tabs for `this.currentScope` into `this.tabs`
   * (used when an explicit action like New or All Notes interrupts initial
   * hydration so parked >256 KiB unsaved drafts are never orphaned).
   */
  private adoptParkedTabsForCurrentScope(): void {
    const bucket = this.parkedScopeTabs.get(this.currentScope);
    if (!bucket || bucket.size === 0) return;
    for (const [key, p] of Array.from(bucket.entries())) {
      if (!this.isTabPendingOrDirty(p)) {
        bucket.delete(key);
        continue;
      }
      if (this.tabs.some((t) => t.key === p.key)) continue;
      if (this.tabs.length >= MAX_TABS_PER_SCOPE) break;
      this.tabs.push(p);
      bucket.delete(key);
    }
    if (bucket.size === 0) {
      this.parkedScopeTabs.delete(this.currentScope);
    }
  }

  private rekeyParkedTab(oldKey: string, tab: TabState): void {
    const allScopes = this.readAllScopeTabs();
    let scopesChanged = false;
    for (const [scope, map] of this.parkedScopeTabs.entries()) {
      if (map.get(oldKey) === tab) {
        map.delete(oldKey);
        map.set(tab.key, tab);
        const rec = allScopes[scope];
        if (rec) {
          const nextOpen = rec.open.map((k) => (k === oldKey ? tab.key : k));
          const nextActive = rec.active === oldKey ? tab.key : rec.active;
          allScopes[scope] = nextActive
            ? Object.freeze({ open: nextOpen, active: nextActive })
            : Object.freeze({ open: nextOpen });
          scopesChanged = true;
        }
      }
    }
    if (scopesChanged) {
      this.writeAllScopeTabs(allScopes);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.dictation?.destroy();
    this.flushPendingDraftBackup();
    this.flushKeepaliveOnUnload();
    this.clearSaveTimers();
    this.clearUndoBanner();
    this.clearPreviewEnhancements();
    this.hydrationGen += 1;
    this.bgHydrationGen += 1;
    this.disposed = true;
    for (const fn of this.cleanup.splice(0)) fn();
    this.fallbackImageLightbox?.dispose();
    this.fallbackImageLightbox = undefined;
    this.mermaidHandle.release();
    this.mathHandle.release();
    this.drawer?.dispose();
    this.fontStyleEl.remove();
  }

  // --- Scope hydration & tab lifecycle ---

  private async ensureScopeHydrated(preferLibraryLanding = false): Promise<void> {
    if (this.tabs.length > 0) {
      if (preferLibraryLanding || this.viewMode === "library") {
        this.viewMode = "library";
        this.renderActiveTab();
        await Promise.all([
          this.refreshAllList(),
          this.refreshActiveFromDisk(),
        ]);
      } else {
        await this.refreshActiveFromDisk();
      }
      return;
    }
    const gen = ++this.hydrationGen;
    this.bgHydrationGen += 1;
    const scopeAtStart = this.currentScope;
    this.hydrating = true;
    this.renderActiveTab();
    try {
      const parkedForScope = this.parkedScopeTabs.get(scopeAtStart);
      const isParkedActive = (p: TabState): boolean => this.isTabPendingOrDirty(p);
      // Read-only lookup during hydration: NEVER delete from `parkedScopeTabs`
      // until the hydrationGen guard succeeds and `this.tabs` is committed!
      const peekParked = (key: string): TabState | undefined => {
        const p = parkedForScope?.get(key);
        return p && isParkedActive(p) ? p : undefined;
      };
      const commitLoadedTabs = (loaded: TabState[], activeKey: string, consumedParked: readonly TabState[]): void => {
        const currentBucket = this.parkedScopeTabs.get(scopeAtStart);
        if (currentBucket) {
          for (const p of consumedParked) {
            if (currentBucket.get(p.key) === p) {
              currentBucket.delete(p.key);
            }
          }
          for (const [k, p] of Array.from(currentBucket.entries())) {
            if (!isParkedActive(p)) currentBucket.delete(k);
          }
          if (currentBucket.size === 0) {
            this.parkedScopeTabs.delete(scopeAtStart);
          }
        }
        this.hydrating = false;
        this.scopeHydrated = true;
        this.closedBeforeHydration.clear();
        this.unresolvedSavedTabs.clear();
        this.tabs = loaded;
        this.activeTabKey = activeKey;
        this.viewMode = preferLibraryLanding ? "library" : "note";
        this.persistScopeTabs();
        this.renderTabs();
        this.renderActiveTab();
      };
      const allScopes = this.readAllScopeTabs();
      const saved = allScopes[scopeAtStart];
      if (saved && saved.open.length > 0) {
        const loaded: TabState[] = [];
        const consumedParked: TabState[] = [];
        for (const key of saved.open.slice(0, MAX_TABS_PER_SCOPE)) {
          const parsed = parseTabKey(key);
          if (!parsed || !this.options.realms.includes(parsed.realm)) continue;
          const restoredParked = peekParked(key);
          if (restoredParked) {
            loaded.push(restoredParked);
            consumedParked.push(restoredParked);
            continue;
          }
          const tab = await this.loadNoteIntoTab(parsed.realm, parsed.name);
          if (this.disposed || this.hydrationGen !== gen) return;
          if (tab) loaded.push(tab);
        }
        if (parkedForScope) {
          for (const key of Array.from(parkedForScope.keys())) {
            if (loaded.length >= MAX_TABS_PER_SCOPE) break;
            const p = peekParked(key);
            if (p && !loaded.some((t) => t.key === p.key)) {
              loaded.push(p);
              consumedParked.push(p);
            }
          }
        }
        if (this.disposed || this.hydrationGen !== gen) return;
        if (loaded.length > 0) {
          const preferred = saved.active && loaded.some((t) => t.key === saved.active) ? saved.active : loaded[0]!.key;
          commitLoadedTabs(loaded, preferred, consumedParked);
          if (preferLibraryLanding) {
            await this.refreshAllList();
          }
          return;
        }
      } else if (parkedForScope && parkedForScope.size > 0) {
        const loaded: TabState[] = [];
        const consumedParked: TabState[] = [];
        for (const key of Array.from(parkedForScope.keys())) {
          if (loaded.length >= MAX_TABS_PER_SCOPE) break;
          const p = peekParked(key);
          if (p) {
            loaded.push(p);
            consumedParked.push(p);
          }
        }
        if (this.disposed || this.hydrationGen !== gen) return;
        if (loaded.length > 0) {
          commitLoadedTabs(loaded, loaded[0]!.key, consumedParked);
          if (preferLibraryLanding) {
            await this.refreshAllList();
          }
          return;
        }
      }
      // No saved tabs for this scope: land directly in the shared All Notes
      // library view instead of silently auto-opening a note or minting an
      // empty draft.
      this.hydrating = false;
      this.scopeHydrated = true;
      this.closedBeforeHydration.clear();
      this.unresolvedSavedTabs.clear();
      this.viewMode = "library";
      this.renderTabs();
      this.renderActiveTab();
      await this.refreshAllList();
      if (this.disposed || this.hydrationGen !== gen) return;
      this.renderActiveTab();
    } catch {
      if (this.disposed || this.hydrationGen !== gen) return;
      this.hydrating = false;
      this.viewMode = "library";
      this.renderTabs();
      this.renderActiveTab();
      this.setStatus("Offline — unable to load notes");
    }
  }

  private async loadNoteIntoTab(realm: string, name: string): Promise<TabState | undefined> {
    const res = await this.loadNoteIntoTabResult(realm, name);
    return res.status === "ok" ? res.tab : undefined;
  }

  private async loadNoteIntoTabResult(
    realm: string,
    name: string,
    guard?: Readonly<{ scope: string; bgGen?: number }>,
  ): Promise<
    | Readonly<{ status: "ok"; tab: TabState }>
    | Readonly<{ status: "not_found" }>
    | Readonly<{ status: "error" }>
  > {
    const key = tabKey(realm, name);
    const loadGen = this.hydrationGen;
    const loadScope = guard?.scope ?? this.currentScope;
    const isStale = (): boolean => (
      this.disposed
      || this.currentScope !== loadScope
      || (guard?.bgGen !== undefined ? this.bgHydrationGen !== guard.bgGen : this.hydrationGen !== loadGen)
    );
    try {
      const res = await getNoteDoc(realm, name, { fetch: this.fetcher });
      if (isStale()) {
        return Object.freeze({ status: "error" as const });
      }
      if (res.status === "not_found" || res.status === "error") {
        // Recover local draft backups on 404 or transient HTTP errors:
        // - baseSha === "": offline new draft (preserves create-only CAS)
        // - baseSha !== "" on confirmed note_not_found: remote deletion recovery
        //   so local edits are NEVER stranded invisibly after reload!
        const offlineDraft = this.readDraftBackup(key);
        if (offlineDraft && offlineDraft.baseSha === "") {
          const derived = deriveClientTitle(name, offlineDraft.content);
          return Object.freeze({
            status: "ok" as const,
            tab: {
              key,
              realm,
              name,
              path: "",
              title: "",
              derivedTitle: derived,
              displayTitle: derived,
              sha256: "",
              etag: "",
              persisted: false,
              content: offlineDraft.content,
              lastSavedContent: "",
              lastLocalEditAt: 0,
              editRev: 0,
              ackGen: 0,
              uncertainGen: 0,
              conflictEpoch: 0,
              dirty: offlineDraft.content.length > 0,
              saving: false,
              locked: false,
              unackedWrites: [],
            },
          });
        }
        if (offlineDraft && res.status === "not_found") {
          const derived = deriveClientTitle(name, offlineDraft.content);
          return Object.freeze({
            status: "ok" as const,
            tab: {
              key,
              realm,
              name,
              path: "",
              title: "",
              derivedTitle: derived,
              displayTitle: derived,
              sha256: offlineDraft.baseSha,
              etag: offlineDraft.baseSha,
              persisted: true,
              deletedRemotely: true,
              content: offlineDraft.content,
              lastSavedContent: "",
              lastLocalEditAt: 0,
              editRev: 0,
              ackGen: 0,
              uncertainGen: 0,
              conflictEpoch: 0,
              dirty: true,
              saving: false,
              locked: false,
              unackedWrites: [],
            },
          });
        }
        return Object.freeze({ status: res.status === "not_found" ? ("not_found" as const) : ("error" as const) });
      }
      if (res.status !== "ok") return Object.freeze({ status: "error" as const });
      const doc = res.doc;
      const backup = this.readDraftBackup(key);
      let recoveredDraft: LocalDraftBackup | undefined;
      if (backup) {
        const ownedByParkedOrLive = this.tabs.some((t) => t.key === key && this.isTabPendingOrDirty(t))
          || this.isKeyContentOwnedByParkedTab(key, backup.content)
          || this.pendingBackup?.key === key;
        if (backup.content === doc.content && !ownedByParkedOrLive) {
          this.deleteDraftBackup(key);
        } else if (backup.content !== doc.content) {
          recoveredDraft = backup;
        }
      }
      return Object.freeze({
        status: "ok" as const,
        tab: {
          key,
          realm,
          name: doc.name,
          path: doc.path,
          title: doc.title ?? "",
          derivedTitle: doc.derived_title,
          displayTitle: doc.display_title,
          sha256: doc.sha256,
          etag: doc.etag ?? doc.sha256,
          persisted: true,
          content: doc.content,
          lastSavedContent: doc.content,
          lastLocalEditAt: 0,
          editRev: 0,
          ackGen: 0,
          uncertainGen: 0,
          conflictEpoch: 0,
          dirty: false,
          saving: false,
          locked: false,
          unackedWrites: [],
          ...(recoveredDraft ? { recoveredDraft } : {}),
        },
      });
    } catch {
      if (isStale()) {
        return Object.freeze({ status: "error" as const });
      }
      const offlineDraft = this.readDraftBackup(key);
      if (offlineDraft && offlineDraft.baseSha === "") {
        const derived = deriveClientTitle(name, offlineDraft.content);
        return Object.freeze({
          status: "ok" as const,
          tab: {
            key,
            realm,
            name,
            path: "",
            title: "",
            derivedTitle: derived,
            displayTitle: derived,
            sha256: "",
            etag: "",
            persisted: false,
            content: offlineDraft.content,
            lastSavedContent: "",
            lastLocalEditAt: 0,
            editRev: 0,
            ackGen: 0,
            uncertainGen: 0,
            conflictEpoch: 0,
            dirty: offlineDraft.content.length > 0,
            saving: false,
            locked: false,
            unackedWrites: [],
          },
        });
      }
      return Object.freeze({ status: "error" as const });
    }
  }

  private findEvictableCleanTabIndex(): number {
    const cleanNonActive = this.tabs.findIndex(
      (t) => !this.isTabPendingOrDirty(t) && !t.locked && t.key !== this.activeTabKey,
    );
    if (cleanNonActive >= 0) return cleanNonActive;
    return this.tabs.findIndex((t) => !this.isTabPendingOrDirty(t) && !t.locked);
  }

  /**
   * Ensures there is room for one additional tab without EVER discarding
   * dirty, saving, conflicted, or locked unsaved work.
   */
  private makeRoomForNewTab(): boolean {
    while (this.tabs.length >= MAX_TABS_PER_SCOPE) {
      const evictIdx = this.findEvictableCleanTabIndex();
      if (evictIdx < 0) {
        this.setStatus("Save or close an unsaved tab first (12 tab limit)");
        this.options.onToast?.("All 12 note tabs have unsaved changes — save or close one before opening another.");
        return false;
      }
      this.tabs.splice(evictIdx, 1);
    }
    return true;
  }

  private createNewTab(realmOverride?: string): void {
    this.dictation?.reset();
    const realm = realmOverride
      || (this.viewMode === "library" ? this.activeRealm : this.activeTab()?.realm)
      || this.activeRealm
      || this.options.realms[0]
      || "";
    if (!realm) return;
    // Supersede any in-flight scope hydration so a late load never overwrites this explicit tab,
    // while adopting any parked dirty/failed drafts for this scope so they stay visible and safe.
    this.hydrationGen += 1;
    this.hydrating = false;
    this.userInteractionSeq += 1;
    this.cancelRename();
    this.adoptParkedTabsForCurrentScope();
    if (!this.makeRoomForNewTab()) {
      this.renderTabs();
      this.renderActiveTab();
      return;
    }
    if (this.options.realms.includes(realm)) {
      this.activeRealm = realm;
      this.allRealmSelect.value = realm;
    }
    void this.flushActiveSave();
    const name = generateNoteFilename(new Date(), this.workspaceContextLabel);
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
      etag: "",
      persisted: false,
      content: "",
      lastSavedContent: "",
      lastLocalEditAt: 0,
      editRev: 0,
      ackGen: 0,
      uncertainGen: 0,
      conflictEpoch: 0,
      dirty: false,
      saving: false,
      locked: false,
      unackedWrites: [],
    };
    this.tabs.push(tab);
    this.activeTabKey = key;
    this.viewMode = "note";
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

  private async selectTab(
    key: string,
    opts?: Readonly<{ forceRefresh?: boolean; focus?: boolean }>,
  ): Promise<void> {
    this.dictation?.reset();
    const interactionAtStart = ++this.userInteractionSeq;
    const focus = opts?.focus !== false;
    if (key === this.activeTabKey) {
      // Invalidate any in-flight openExistingNote / hydration so a slow GET can
      // never hijack the active tab after an explicit click.
      this.hydrationGen += 1;
      this.hydrating = false;
      this.pageNotFoundMessage = undefined;
      if (this.viewMode !== "note") {
        this.viewMode = "note";
        this.renderActiveTab();
        if (focus) this.focusNoteAfterPick();
        try {
          await this.refreshActiveFromDisk();
        } catch {
          if (!this.disposed) this.setStatus("Offline");
        }
      } else if (opts?.forceRefresh) {
        if (focus) this.focusNoteAfterPick();
        try {
          await this.refreshActiveFromDisk();
        } catch {
          if (!this.disposed) this.setStatus("Offline");
        }
      }
      return;
    }
    const gen = ++this.hydrationGen;
    this.hydrating = false;
    const scopeAtStart = this.currentScope;
    this.flushPendingDraftBackup();
    const prevTab = this.activeTab();
    if (prevTab?.dirty && !prevTab.conflictRemote && !prevTab.deletedRemotely && !prevTab.locked) {
      await this.saveTabSerialized(prevTab, false);
    }
    if (
      this.disposed
      || this.hydrationGen !== gen
      || this.userInteractionSeq !== interactionAtStart
      || this.currentScope !== scopeAtStart
    ) return;
    if (!this.tabs.some((t) => t.key === key)) return;
    this.cancelRename();
    this.pageNotFoundMessage = undefined;
    this.activeLineRange = undefined;
    this.activeTabKey = key;
    this.viewMode = "note";
    const nextTab = this.activeTab();
    if (nextTab && this.options.realms.includes(nextTab.realm)) {
      this.activeRealm = nextTab.realm;
      this.allRealmSelect.value = nextTab.realm;
    }
    this.persistScopeTabs();
    this.renderTabs();
    this.renderActiveTab();
    if (focus) this.focusNoteAfterPick();
    try {
      await this.refreshActiveFromDisk();
    } catch {
      if (!this.disposed) this.setStatus("Offline");
    }
  }

  private measureEditorOffsetTop(textBeforeCaret: string): number | undefined {
    const host = this.editorEl.parentElement;
    const width = this.editorEl.clientWidth;
    if (!host || width <= 0) return undefined;
    this.measureWidthPx = width;
    this.syncDynamicStyles();
    const mirror = this.doc.createElement("div");
    mirror.className = "persea-notes__measure";
    mirror.dataset.font = this.editorPrefs.font;
    mirror.dataset.wrap = String(this.editorPrefs.wrap);
    mirror.setAttribute("aria-hidden", "true");
    mirror.append(this.doc.createTextNode(textBeforeCaret));
    const marker = this.doc.createElement("span");
    marker.textContent = "\u200b";
    mirror.append(marker);
    host.append(mirror);
    const top = marker.offsetTop;
    mirror.remove();
    return Number.isFinite(top) ? top : undefined;
  }

  private revealEditorLines(line: number, endLine?: number, focus = true): void {
    const tab = this.activeTab();
    if (!tab || this.viewMode !== "note") return;
    if (this.mode !== "edit") {
      this.setMode("edit");
    }
    if (this.editorEl.hidden) return;
    if (this.editorEl.value !== tab.content) {
      this.editorEl.value = tab.content;
    }
    const sel = computeLineSelectionOffsets(this.editorEl.value, line, endLine);
    const shouldFocusEditor = focus && !this.isNarrowOrCoarseViewport();
    const prevActive = this.doc.activeElement;
    if (shouldFocusEditor) {
      this.editorEl.focus({ preventScroll: true });
    }
    try {
      this.editorEl.setSelectionRange(sel.start, sel.end);
    } catch { /* ignore */ }
    // WebKit can implicitly focus a textarea on setSelectionRange(); preserve
    // caller focus (terminal or non-keyboard phone surface) when not requested.
    if (!shouldFocusEditor && this.doc.activeElement === this.editorEl) {
      if (prevActive instanceof HTMLElement && prevActive !== this.editorEl && this.doc.contains(prevActive)) {
        prevActive.focus({ preventScroll: true });
      } else {
        this.editorEl.blur();
      }
    }
    const viewportHeight = this.editorEl.clientHeight || 240;
    const measuredTop = this.measureEditorOffsetTop(this.editorEl.value.slice(0, sel.start));
    if (measuredTop !== undefined) {
      this.editorEl.scrollTop = Math.max(0, Math.round(measuredTop - viewportHeight / 3));
    } else {
      const computed = this.win.getComputedStyle?.(this.editorEl);
      const parsedLH = computed ? Number.parseFloat(computed.lineHeight) : NaN;
      const lineHeight = Number.isFinite(parsedLH) && parsedLH > 0 ? parsedLH : this.editorPrefs.fontSizePx * 1.5;
      this.editorEl.scrollTop = Math.max(0, Math.round((sel.clampedLine - 1) * lineHeight - viewportHeight / 3));
    }
    if (sel.exceeded) {
      this.setStatus(`Line ${line} exceeds note length (${sel.totalLines} lines)`);
    }
    this.activeLineRange = Object.freeze({
      key: tab.key,
      line: sel.clampedLine,
      ...(sel.clampedEndLine > sel.clampedLine ? { endLine: sel.clampedEndLine } : {}),
    });
    this.notifyActiveNoteChanged(tab);
  }

  private async hydrateRemainingSavedTabsInBackground(
    scope: string,
    savedKeys: readonly string[],
  ): Promise<void> {
    if (this.isPageMode || this.scopeHydrated || this.disposed || this.currentScope !== scope) return;
    const bgGen = ++this.bgHydrationGen;
    const candidateKeys = savedKeys.slice(0, MAX_TABS_PER_SCOPE);
    for (const k of candidateKeys) {
      if (!this.closedBeforeHydration.has(k) && !this.tabs.some((t) => t.key === k)) {
        this.unresolvedSavedTabs.add(k);
      }
    }
    const restored: TabState[] = [];
    const consumedParked: TabState[] = [];
    const parkedForScope = this.parkedScopeTabs.get(scope);

    for (const savedKey of candidateKeys) {
      if (this.disposed || this.currentScope !== scope || this.bgHydrationGen !== bgGen) return;
      if (this.closedBeforeHydration.has(savedKey)) {
        this.unresolvedSavedTabs.delete(savedKey);
        continue;
      }
      if (this.tabs.some((t) => t.key === savedKey) || restored.some((t) => t.key === savedKey)) {
        this.unresolvedSavedTabs.delete(savedKey);
        continue;
      }
      if (this.tabs.length + restored.length >= MAX_TABS_PER_SCOPE) break;
      const parsed = parseTabKey(savedKey);
      if (!parsed || !this.options.realms.includes(parsed.realm)) {
        this.unresolvedSavedTabs.delete(savedKey);
        continue;
      }
      const parked = parkedForScope?.get(savedKey);
      if (parked && this.isTabPendingOrDirty(parked)) {
        restored.push(parked);
        consumedParked.push(parked);
        this.unresolvedSavedTabs.delete(savedKey);
        continue;
      }
      const loaded = await this.loadNoteIntoTabResult(parsed.realm, parsed.name, { scope, bgGen });
      if (this.disposed || this.currentScope !== scope || this.bgHydrationGen !== bgGen) return;
      if (this.closedBeforeHydration.has(savedKey) || this.tabs.some((t) => t.key === savedKey)) {
        this.unresolvedSavedTabs.delete(savedKey);
        continue;
      }
      if (loaded.status === "ok") {
        restored.push(loaded.tab);
        this.unresolvedSavedTabs.delete(savedKey);
      } else if (loaded.status === "not_found") {
        // Confirmed deleted on server with no local draft backup.
        this.unresolvedSavedTabs.delete(savedKey);
      }
      // On transient "error" (503 / offline), keep `savedKey` in
      // `this.unresolvedSavedTabs` so `persistScopeTabs()` preserves it.
    }

    if (this.disposed || this.currentScope !== scope || this.bgHydrationGen !== bgGen) return;
    const toInsert = restored.filter(
      (t) => !this.closedBeforeHydration.has(t.key) && !this.tabs.some((existing) => existing.key === t.key),
    );
    const room = Math.max(0, MAX_TABS_PER_SCOPE - this.tabs.length);
    const fitting = toInsert.slice(0, room);
    if (fitting.length > 0) {
      const currentBucket = this.parkedScopeTabs.get(scope);
      if (currentBucket) {
        for (const p of consumedParked) {
          if (fitting.includes(p) && currentBucket.get(p.key) === p) {
            currentBucket.delete(p.key);
          }
        }
        if (currentBucket.size === 0) this.parkedScopeTabs.delete(scope);
      }
      this.tabs.unshift(...fitting);
    }
    this.scopeHydrated = true;
    this.closedBeforeHydration.clear();
    this.persistScopeTabs();
    this.renderTabs();
  }

  private async openExistingNote(
    realm: string,
    name: string,
    opts?: Readonly<{ line?: number; endLine?: number; focus?: boolean; forceRefresh?: boolean }>,
  ): Promise<void> {
    this.dictation?.reset();
    const focus = opts?.focus !== false;
    const key = tabKey(realm, name);
    const existing = this.tabs.find((t) => t.key === key);
    if (existing) {
      this.closePopovers();
      const localEditBefore = existing.lastLocalEditAt;
      const selectPromise = this.selectTab(key, {
        ...(opts?.forceRefresh ? { forceRefresh: true } : {}),
        focus: opts?.line === undefined ? focus : false,
      });
      const interactionAfterStart = this.userInteractionSeq;
      await selectPromise;
      if (
        !this.disposed
        && this.activeTabKey === key
        && this.viewMode === "note"
        && opts?.line !== undefined
        && this.userInteractionSeq === interactionAfterStart
        && existing.lastLocalEditAt === localEditBefore
      ) {
        this.revealEditorLines(opts.line, opts.endLine, focus);
      }
      return;
    }
    const wasHydrating = this.hydrating;
    const interactionAtStart = ++this.userInteractionSeq;
    // Supersede pending initial hydration AND fence against workspace-scope changes while awaiting,
    // adopting any parked drafts for this scope first so opening an existing note never drops them.
    const openGen = ++this.hydrationGen;
    this.hydrating = false;
    this.adoptParkedTabsForCurrentScope();
    const adoptedTarget = this.tabs.find((t) => t.key === key);
    if (adoptedTarget) {
      this.cancelRename();
      this.pageNotFoundMessage = undefined;
      this.activeTabKey = adoptedTarget.key;
      this.viewMode = "note";
      if (this.options.realms.includes(adoptedTarget.realm)) {
        this.activeRealm = adoptedTarget.realm;
        this.allRealmSelect.value = adoptedTarget.realm;
      }
      this.closePopovers();
      this.persistScopeTabs();
      this.renderTabs();
      this.renderActiveTab();
      const localEditBefore = adoptedTarget.lastLocalEditAt;
      if (opts?.forceRefresh) {
        try {
          await this.refreshActiveFromDisk();
        } catch {
          if (!this.disposed) this.setStatus("Offline");
        }
        if (
          this.disposed
          || this.hydrationGen !== openGen
          || this.userInteractionSeq !== interactionAtStart
          || this.activeTabKey !== adoptedTarget.key
          || this.viewMode !== "note"
          || adoptedTarget.lastLocalEditAt !== localEditBefore
        ) return;
      }
      if (opts?.line !== undefined) {
        this.revealEditorLines(opts.line, opts.endLine, focus);
      } else if (focus) {
        this.focusNoteAfterPick();
      }
      return;
    }
    const scopeAtStart = this.currentScope;
    const savedKeysBeforeOpen = !this.isPageMode && !this.scopeHydrated
      ? (this.readAllScopeTabs()[scopeAtStart]?.open ?? [])
      : [];
    this.flushPendingDraftBackup();
    await this.flushActiveSave();
    if (
      this.disposed
      || this.hydrationGen !== openGen
      || this.userInteractionSeq !== interactionAtStart
      || this.currentScope !== scopeAtStart
    ) return;
    const loaded = await this.loadNoteIntoTabResult(realm, name);
    if (
      this.disposed
      || this.hydrationGen !== openGen
      || this.userInteractionSeq !== interactionAtStart
      || this.currentScope !== scopeAtStart
    ) return;
    if (loaded.status !== "ok") {
      const shortStatus = loaded.status === "not_found" ? "Note not found or deleted." : "Could not open note";
      const msg = loaded.status === "not_found"
        ? "Note not found or deleted."
        : "Could not open note — the server is unreachable.";
      this.options.onToast?.(msg);
      if (this.isPageMode && this.tabs.length === 0) {
        this.pageNotFoundMessage = msg;
        this.renderActiveTab();
      } else if ((wasHydrating || !this.scopeHydrated) && this.tabs.length === 0) {
        // Hydrate the scope so the drawer never stays stuck on "Loading notes…"
        // or empty after a cold/mid-load deleted-note click, then show status.
        void this.ensureScopeHydrated().finally(() => {
          if (!this.disposed && this.userInteractionSeq === interactionAtStart) {
            this.setStatus(shortStatus);
          }
        });
      } else {
        this.renderActiveTab();
        if (this.viewMode === "library") {
          void this.refreshAllList().finally(() => {
            if (!this.disposed && this.userInteractionSeq === interactionAtStart) {
              this.setStatus(shortStatus);
            }
          });
        } else {
          this.setStatus(shortStatus);
        }
      }
      return;
    }
    const tab = loaded.tab;
    const dup = this.tabs.find((t) => t.key === tab.key);
    if (dup) {
      this.closePopovers();
      const localEditBefore = dup.lastLocalEditAt;
      const selectPromise = this.selectTab(dup.key, {
        ...(opts?.forceRefresh ? { forceRefresh: true } : {}),
        focus: opts?.line === undefined ? focus : false,
      });
      const interactionAfterStart = this.userInteractionSeq;
      await selectPromise;
      if (
        !this.disposed
        && this.activeTabKey === dup.key
        && this.viewMode === "note"
        && opts?.line !== undefined
        && this.userInteractionSeq === interactionAfterStart
        && dup.lastLocalEditAt === localEditBefore
      ) {
        this.revealEditorLines(opts.line, opts.endLine, focus);
      }
      return;
    }
    if (!this.makeRoomForNewTab()) return;
    this.cancelRename();
    this.pageNotFoundMessage = undefined;
    this.closedBeforeHydration.delete(tab.key);
    this.unresolvedSavedTabs.delete(tab.key);
    this.activeLineRange = opts?.line !== undefined
      ? Object.freeze({
        key: tab.key,
        line: opts.line,
        ...(opts.endLine !== undefined && opts.endLine > opts.line ? { endLine: opts.endLine } : {}),
      })
      : undefined;
    this.tabs.push(tab);
    this.activeTabKey = tab.key;
    this.viewMode = "note";
    if (this.options.realms.includes(tab.realm)) {
      this.activeRealm = tab.realm;
      this.allRealmSelect.value = tab.realm;
    }
    this.closePopovers();
    this.persistScopeTabs();
    this.renderTabs();
    this.renderActiveTab();
    if (opts?.line !== undefined) {
      this.revealEditorLines(opts.line, opts.endLine, focus);
    } else if (focus) {
      this.focusNoteAfterPick();
    }
    if (!this.isPageMode && !this.scopeHydrated) {
      if (savedKeysBeforeOpen.length > 0) {
        void this.hydrateRemainingSavedTabsInBackground(scopeAtStart, savedKeysBeforeOpen);
      } else {
        this.scopeHydrated = true;
        this.closedBeforeHydration.clear();
      }
    }
  }

  private async closeTab(key: string, skipSave = false): Promise<boolean> {
    this.userInteractionSeq += 1;
    const idx = this.tabs.findIndex((t) => t.key === key);
    if (idx < 0) return false;
    const target = this.tabs[idx]!;
    const closeGen = this.hydrationGen;
    const scopeAtStart = this.currentScope;
    if (!skipSave) {
      if (target.locked) {
        return false;
      }
      if (target.conflictRemote) {
        this.hydrationGen += 1;
        this.hydrating = false;
        if (this.activeTabKey !== target.key || this.viewMode !== "note") {
          this.activeTabKey = target.key;
          this.viewMode = "note";
          this.renderTabs();
          this.renderActiveTab();
          this.focusNoteAfterPick();
        }
        this.setStatus("Resolve conflict before closing tab");
        this.options.onToast?.("Resolve the conflict (Keep both, Overwrite, or Reload disk) before closing this tab.");
        return false;
      }
      if (target.deletedRemotely) {
        this.hydrationGen += 1;
        this.hydrating = false;
        if (this.activeTabKey !== target.key || this.viewMode !== "note") {
          this.activeTabKey = target.key;
          this.viewMode = "note";
          this.renderTabs();
          this.renderActiveTab();
          this.focusNoteAfterPick();
        }
        this.setStatus("Deleted elsewhere — choose Keep as new note or Discard edits");
        this.options.onToast?.("Note was deleted elsewhere — choose Keep as new note or Discard edits.");
        return false;
      }
      if (target.pendingKeepalive || target.saving || target.unackedWrites.length > 0) {
        this.flushPendingDraftBackup();
        await this.awaitPendingSaves(target);
        if (this.disposed || this.hydrationGen !== closeGen || this.currentScope !== scopeAtStart || !this.tabs.includes(target)) {
          return false;
        }
        if (target.conflictRemote) {
          this.renderTabs();
          this.renderBanners();
          this.setStatusForTab(target, "Resolve conflict before closing tab");
          this.options.onToast?.("Resolve the conflict (Keep both, Overwrite, or Reload disk) before closing this tab.");
          return false;
        }
        if (target.unackedWrites.some((u) => !u.inFlight)) {
          const ok = await this.reconcileUncertainWritesBeforeCommit(target);
          if (this.disposed || this.hydrationGen !== closeGen || this.currentScope !== scopeAtStart || !this.tabs.includes(target)) {
            return false;
          }
          if (!ok || target.conflictRemote || target.deletedRemotely) {
            this.renderTabs();
            this.renderBanners();
            return false;
          }
        }
        // After close-time reconciliation confirms disk equality with no
        // pending writes or separate recovery prompt, clear the matching backup
        // so reopening after another writer's edit won't offer stale content.
        if (
          !target.dirty
          && !target.conflictRemote
          && !target.deletedRemotely
          && !target.recoveredDraft
          && target.unackedWrites.length === 0
          && !target.pendingKeepalive
        ) {
          this.deleteDraftBackupIfOwned(target, target.lastSavedContent, { requireContentMatch: true });
        }
      }
      if (target.dirty || target.saving) {
        this.flushPendingDraftBackup();
        const saved = await this.saveTabSerialized(target, false);
        if (this.disposed || this.hydrationGen !== closeGen || this.currentScope !== scopeAtStart) {
          return false;
        }
        if (!saved || target.dirty || target.conflictRemote || target.deletedRemotely || target.pendingKeepalive || target.unackedWrites.length > 0) {
          this.renderTabs();
          this.renderBanners();
          this.options.onToast?.("Could not save note — keeping tab open so edits aren't lost.");
          return false;
        }
      }
      // Unconditional final fail-closed guard right before detaching the tab:
      // a keepalive, save, conflict, deletion, lock, or edit may have started
      // while awaiting close-time reconciliation even if `target.dirty` is now false.
      if (
        target.locked
        || target.dirty
        || target.saving
        || target.conflictRemote
        || target.deletedRemotely
        || target.pendingKeepalive
        || target.unackedWrites.length > 0
      ) {
        this.renderTabs();
        this.renderBanners();
        this.options.onToast?.("Could not save note — keeping tab open so edits aren't lost.");
        return false;
      }
    }
    // Match strictly by TabState object identity so a delayed close from an
    // earlier workspace can NEVER remove a distinct tab with the same realm/name.
    const currentIdx = this.tabs.indexOf(target);
    if (currentIdx < 0) return false;
    this.tabs.splice(currentIdx, 1);
    this.unresolvedSavedTabs.delete(target.key);
    if (this.activeLineRange?.key === target.key) {
      this.activeLineRange = undefined;
    }
    if (!this.scopeHydrated) {
      this.closedBeforeHydration.add(target.key);
    }
    if (this.activeTabKey === target.key) {
      const next = this.tabs[Math.min(currentIdx, this.tabs.length - 1)];
      this.activeTabKey = next?.key;
    }
    if (this.tabs.length === 0) {
      this.viewMode = "library";
    }
    this.persistScopeTabs();
    this.renderTabs();
    this.renderActiveTab();
    if (this.tabs.length === 0 && this.isSurfaceOpen()) {
      void this.refreshAllList();
    }
    return true;
  }

  // --- Editor input, paste & keyboard ---

  private syncEditorReadOnly(): void {
    const tab = this.activeTab();
    const locked = Boolean(tab?.locked);
    if (this.editorEl.readOnly !== locked) {
      this.editorEl.readOnly = locked;
      this.options.insertEditors?.notifyChanged();
    }
    this.dictation?.syncAvailability();
  }

  private syncEditorValuePreservingCaret(nextValue: string): void {
    const prevValue = this.editorEl.value;
    if (prevValue === nextValue) return;
    const prevStart = this.editorEl.selectionStart ?? prevValue.length;
    const prevEnd = this.editorEl.selectionEnd ?? prevStart;
    const wasAtEnd = prevStart === prevEnd && prevEnd === prevValue.length;
    this.dictation?.edited();
    this.editorEl.value = nextValue;
    if (wasAtEnd) {
      this.editorEl.selectionStart = this.editorEl.selectionEnd = nextValue.length;
      return;
    }
    const clampedStart = Math.max(0, Math.min(prevStart, nextValue.length));
    const clampedEnd = Math.max(clampedStart, Math.min(prevEnd, nextValue.length));
    this.editorEl.selectionStart = clampedStart;
    this.editorEl.selectionEnd = clampedEnd;
  }

  private handleEditorInput(overrideEditAt?: number): void {
    const tab = this.activeTab();
    if (!tab) return;
    if (tab.locked) {
      this.editorEl.value = tab.content;
      return;
    }
    this.userInteractionSeq += 1;
    if (this.activeLineRange?.key === tab.key) {
      this.activeLineRange = undefined;
    }
    this.dictation?.edited();
    tab.content = this.editorEl.value;
    tab.editRev += 1;
    tab.lastLocalEditAt = Math.max(tab.lastLocalEditAt, overrideEditAt ?? ++this.editClock);
    tab.derivedTitle = deriveClientTitle(tab.name, tab.content);
    tab.displayTitle = tab.title || tab.derivedTitle;
    tab.dirty = tab.content !== tab.lastSavedContent;
    const needsSync = tab.dirty
      || Boolean(tab.conflictRemote)
      || Boolean(tab.deletedRemotely)
      || tab.unackedWrites.length > 0
      || Boolean(tab.pendingKeepalive);
    if (needsSync) {
      this.scheduleDraftBackupForTab(tab);
      this.persistScopeTabs();
      if (!tab.conflictRemote && !tab.deletedRemotely) {
        this.setStatus("Unsaved");
        this.scheduleSave();
      } else if (tab.deletedRemotely) {
        this.setStatus("Deleted elsewhere — choose Keep as new note");
      }
    } else {
      this.deleteDraftBackupIfOwned(tab, tab.lastSavedContent, { requireContentMatch: true });
      this.clearSaveTimers();
      this.announceSavedIfClean(tab);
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
    const active = this.activeTab();
    if (active?.locked) {
      event.preventDefault();
      return;
    }
    const cd = event.clipboardData;
    if (!cd) return;
    const forcePlain = this.shiftPastePending || this.editorPrefs.pasteMode === "plain";
    this.shiftPastePending = false;
    const plain = cd.getData("text/plain") ?? "";
    const html = forcePlain ? "" : (cd.getData("text/html") ?? "");

    // Clipboard image paste: intercept whenever plain text is empty (even in
    // Plain paste mode so pasted screenshots always work!) OR when smart paste
    // receives a bare single <img> (keeping Excel/Word tables on the Markdown path).
    if (plain.trim() === "" || (!forcePlain && isSingleImageHtml(html))) {
      const imageFiles = this.extractClipboardImages(cd);
      if (imageFiles.length > 0) {
        event.preventDefault();
        if (this.imageMaxBytes <= 0) {
          this.setStatus("Image attachments are disabled");
          return;
        }
        void this.attachImageFiles(imageFiles);
        return;
      }
    }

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

  private extractClipboardImages(cd: DataTransfer): File[] {
    const out: File[] = [];
    if (cd.items && cd.items.length > 0) {
      for (let i = 0; i < cd.items.length; i++) {
        const item = cd.items[i]!;
        if (item.kind === "file" && ALLOWED_NOTE_IMAGE_MIMES.has(item.type)) {
          const f = item.getAsFile();
          if (f) out.push(f);
        }
      }
    }
    if (out.length === 0 && cd.files && cd.files.length > 0) {
      for (let i = 0; i < cd.files.length; i++) {
        const f = cd.files[i]!;
        if (ALLOWED_NOTE_IMAGE_MIMES.has(f.type)) {
          out.push(f);
        }
      }
    }
    return out;
  }

  private notesDirForTab(tab: TabState): string | undefined {
    if (tab.path && tab.path.startsWith("/")) {
      const slash = tab.path.lastIndexOf("/");
      if (slash > 0) return tab.path.slice(0, slash);
    }
    return this.realmNotesDir.get(tab.realm) ?? (this.notesRoot ? `${this.notesRoot}/${tab.realm}` : undefined);
  }

  private notesRootForTab(tab: TabState): string | undefined {
    if (this.notesRoot) return this.notesRoot;
    const dir = this.notesDirForTab(tab);
    if (!dir) return undefined;
    const suffix = `/${tab.realm}`;
    if (!dir.endsWith(suffix)) return undefined;
    return normalizeNotesRoot(dir.slice(0, -suffix.length));
  }

  private handlePreviewLink(tab: TabState, rawHref: string): void {
    const dir = this.notesDirForTab(tab);
    const basePath = tab.path || (dir ? `${dir}/${tab.name}` : undefined);
    if (!basePath) return;
    const resolved = resolveMarkdownLocalHref(basePath, rawHref);
    if (!resolved) return;
    const notesRoot = this.notesRootForTab(tab);
    // Classify unnormalized `rawPath` so encoded/raw traversal like `.trash/%2e%2e/b.md`
    // or `<notesRoot>/other/%2e%2e/local/a.md` fails closed.
    const classified = classifyNotesPath(resolved.rawPath, tab.realm, {
      ...(notesRoot ? { notesRoot } : {}),
      noteRealms: this.options.realms,
    });
    if (classified.kind === "note") {
      this.openNote({
        realm: classified.realm,
        name: classified.name,
        ...(resolved.line !== undefined ? { line: resolved.line } : {}),
        ...(resolved.endLine !== undefined ? { endLine: resolved.endLine } : {}),
      }, { focus: true });
      return;
    }
    if (classified.kind === "noteAsset") {
      const assetTarget: NoteImageTarget = Object.freeze({
        realm: classified.realm,
        name: classified.name,
        path: resolved.path,
      });
      if (this.options.onOpenNoteAsset?.(assetTarget)) {
        return;
      }
      if (!this.fallbackImageLightbox) {
        this.fallbackImageLightbox = new NoteImageLightbox({
          win: this.win,
          ...(this.options.onToast ? { onToast: this.options.onToast } : {}),
        });
      }
      this.fallbackImageLightbox.open(assetTarget);
      return;
    }
    if (classified.kind === "restricted") {
      this.options.onToast?.(restrictedNotesMessage(classified.reason));
      return;
    }
    if (this.options.onOpenExternalFile) {
      const opened = this.options.onOpenExternalFile(Object.freeze({
        realm: tab.realm,
        path: resolved.path,
        ...(resolved.line !== undefined ? { line: resolved.line } : {}),
        ...(resolved.endLine !== undefined ? { endLine: resolved.endLine } : {}),
      }));
      if (opened) return;
    }
    this.options.onToast?.("File links require File Browser to be enabled for this realm.");
  }

  private resolvePreviewImageSrc(tab: TabState, rawSrc: string): string | undefined {
    const relMatch = NOTE_ASSET_REL_RE.exec(rawSrc);
    if (relMatch) {
      return buildNoteAssetUrl(tab.realm, relMatch[1]!);
    }
    const dir = this.notesDirForTab(tab);
    if (dir) {
      const prefix = `${dir.replace(/\/+$/, "")}/assets/`;
      if (rawSrc.startsWith(prefix)) {
        const name = rawSrc.slice(prefix.length);
        if (NOTE_ASSET_NAME_RE.test(name)) {
          return buildNoteAssetUrl(tab.realm, name);
        }
      }
    }
    return undefined;
  }

  /**
   * Inserts a delayed async image Markdown snippet WITHOUT calling `focus()` or
   * `execCommand` (so a closed drawer or switched focus can NEVER type text into
   * the terminal). Updates non-active/closed tabs directly and persists them.
   * Returns the exact insertion span and any replaced selection text so a
   * permanent upload rejection can restore replaced prose losslessly.
   */
  private insertDelayedImageSnippet(
    tab: TabState,
    snippet: string,
    caret?: Readonly<{ start: number; end: number }>,
    editAt?: number,
  ): Readonly<{ start: number; end: number; replacedText: string }> | undefined {
    if (this.disposed || tab.locked) return undefined;
    if (this.isSurfaceOpen() && this.activeTab() === tab && this.mode === "edit" && !this.editorEl.hidden) {
      const currentVal = this.editorEl.value;
      const len = currentVal.length;
      if (caret) {
        const start = Math.max(0, Math.min(caret.start, len));
        const end = Math.max(start, Math.min(caret.end, len));
        const replacedText = start < end ? currentVal.slice(start, end) : "";
        this.editorEl.setRangeText(snippet, start, end, "end");
        this.handleEditorInput(editAt);
        return Object.freeze({ start, end: start + snippet.length, replacedText });
      }
      const sep = len > 0 && !currentVal.endsWith("\n") ? "\n" : "";
      const start = len + sep.length;
      this.editorEl.setRangeText(`${sep}${snippet}`, len, len, "end");
      this.handleEditorInput(editAt);
      return Object.freeze({ start, end: start + snippet.length, replacedText: "" });
    }
    const len = tab.content.length;
    let start: number;
    let replacedText = "";
    if (caret && caret.start >= 0 && caret.start <= len && caret.end >= caret.start && caret.end <= len) {
      start = caret.start;
      replacedText = caret.start < caret.end ? tab.content.slice(caret.start, caret.end) : "";
      tab.content = `${tab.content.slice(0, caret.start)}${snippet}${tab.content.slice(caret.end)}`;
    } else {
      const sep = tab.content.length > 0 && !tab.content.endsWith("\n") ? "\n" : "";
      start = tab.content.length + sep.length;
      tab.content = `${tab.content}${sep}${snippet}`;
    }
    tab.editRev += 1;
    tab.lastLocalEditAt = Math.max(tab.lastLocalEditAt, editAt ?? ++this.editClock);
    tab.derivedTitle = deriveClientTitle(tab.name, tab.content);
    tab.displayTitle = tab.title || tab.derivedTitle;
    tab.dirty = tab.content !== tab.lastSavedContent;
    if (tab.dirty) {
      // Write backup directly (never overwriting another workspace's pending slot)
      // and persist immediately so closed or background tabs aren't stranded.
      this.writeDraftBackupForTab(tab);
      if (this.tabs.includes(tab)) {
        this.persistScopeTabs();
      }
      void this.saveTabSerialized(tab, false);
    }
    if (this.tabs.includes(tab)) {
      this.renderTabs();
    }
    if (this.activeTab() === tab) {
      if (this.mode === "edit" && !this.editorEl.hidden) {
        this.editorEl.value = tab.content;
      } else {
        this.renderPreviewIfVisible();
      }
    }
    return Object.freeze({ start, end: start + snippet.length, replacedText });
  }

  private replaceOrRemoveImageSnippet(
    tab: TabState,
    targetSnippet: string,
    replacement = "",
    opts?: Readonly<{ expectedStart?: number; expectedRev?: number; countBefore?: number; allowWhileLocked?: boolean }>,
  ): void {
    if (this.disposed || (tab.locked && !opts?.allowWhileLocked)) return;
    let idx = -1;
    const expectedStart = opts?.expectedStart;
    const revMatches = opts?.expectedRev === undefined || tab.editRev === opts.expectedRev;
    if (
      revMatches
      && expectedStart !== undefined
      && expectedStart >= 0
      && tab.content.slice(expectedStart, expectedStart + targetSnippet.length) === targetSnippet
    ) {
      idx = expectedStart;
    } else if ((opts?.countBefore ?? 0) === 0) {
      // Only fall back to content matching when ZERO copies of this snippet
      // existed before insertion AND exactly one copy exists now — never guess
      // across shifted duplicates or touch an earlier surviving identical image!
      const first = tab.content.indexOf(targetSnippet);
      if (first >= 0 && tab.content.indexOf(targetSnippet, first + 1) < 0) {
        idx = first;
      }
    }
    if (idx < 0) return;
    const updated = `${tab.content.slice(0, idx)}${replacement}${tab.content.slice(idx + targetSnippet.length)}`;
    tab.content = updated;
    tab.editRev += 1;
    tab.derivedTitle = deriveClientTitle(tab.name, tab.content);
    tab.displayTitle = tab.title || tab.derivedTitle;
    tab.dirty = tab.content !== tab.lastSavedContent;
    if (this.activeTab() === tab && this.mode === "edit" && !this.editorEl.hidden) {
      if (this.editorEl.value !== updated) this.dictation?.edited();
      const prevStart = this.editorEl.selectionStart ?? updated.length;
      this.editorEl.value = updated;
      const clamped = Math.max(0, Math.min(prevStart, updated.length));
      this.editorEl.selectionStart = this.editorEl.selectionEnd = clamped;
    }
    const needsSync = tab.dirty || tab.unackedWrites.length > 0 || Boolean(tab.pendingKeepalive);
    if (needsSync) {
      this.writeDraftBackupForTab(tab);
      if (!tab.locked) {
        void this.saveTabSerialized(tab, false);
      }
    } else {
      this.deleteDraftBackupIfOwned(tab, tab.lastSavedContent, { requireContentMatch: true });
    }
    if (this.tabs.includes(tab)) {
      this.renderTabs();
    }
    if (this.activeTab() === tab) {
      this.renderPreviewIfVisible();
    }
  }

  private async attachImageFiles(files: readonly File[]): Promise<void> {
    if (this.disposed || this.viewMode !== "note") return;
    if (this.imageMaxBytes <= 0) {
      this.setStatus("Image attachments are disabled");
      return;
    }
    const tab = this.activeTab();
    if (!tab) return;
    if (tab.locked) {
      this.options.onToast?.("Wait for the current note operation to finish before attaching images.");
      return;
    }

    const targetTab = tab;
    const realm = targetTab.realm;
    // Capture the logical interactive edit timestamp when the user initiates
    // paste/drop/attach so delayed upload completion or rollback can NEVER
    // outrank a newer interactive edit made in another workspace.
    const attachEditAt = ++this.editClock;
    const maxMiB = Math.max(1, Math.round(this.imageMaxBytes / (1024 * 1024)));
    // Capture caret, edit revision, AND exact content snapshot synchronously
    // before any await so delayed inserts land at the exact trigger point ONLY
    // when nothing (local typing OR remote refresh/adoption) changed the text.
    const batchCursor: {
      rev: number;
      content: string;
      caret: Readonly<{ start: number; end: number }> | undefined;
    } = {
      rev: targetTab.editRev,
      content: targetTab.content,
      caret: this.isSurfaceOpen() && this.mode === "edit" && !this.editorEl.hidden
        ? { start: this.editorEl.selectionStart ?? targetTab.content.length, end: this.editorEl.selectionEnd ?? targetTab.content.length }
        : undefined,
    };
    const PERMANENT_FAIL_CODES = new Set(["too_large", "unsupported", "note_quota", "disabled", "note_invalid", "invalid"]);
    const batch = { ok: 0, failed: 0 };
    const reportBatchStatus = () => {
      if (this.disposed) return;
      if (batch.failed > 0 && batch.ok > 0) {
        this.setStatus(`Attached ${batch.ok} image${batch.ok === 1 ? "" : "s"} (${batch.failed} failed)`);
      } else if (batch.failed > 0) {
        this.setStatus(`${batch.failed} image upload${batch.failed === 1 ? "" : "s"} failed`);
      } else if (batch.ok > 0) {
        this.setStatus("Image attached — click Preview to view");
      }
    };

    const resolveSafeCaret = (
      captured: Readonly<{ start: number; end: number }> | undefined,
      revAtCapture: number,
      contentAtCapture: string,
    ): Readonly<{ start: number; end: number }> | undefined => {
      if (targetTab.editRev === revAtCapture && targetTab.content === contentAtCapture) {
        return captured;
      }
      // Document changed (typing or disk sync) while reading/hashing/uploading:
      // append cleanly on a new line instead of overwriting or splitting changed prose.
      return undefined;
    };

    const countOccurrences = (haystack: string, needle: string): number => {
      if (!needle) return 0;
      let count = 0;
      let pos = 0;
      while (true) {
        const at = haystack.indexOf(needle, pos);
        if (at < 0) return count;
        count += 1;
        pos = at + 1;
      }
    };

    // Once any file in this batch defers insertion until upload success (e.g.
    // nonempty text selection or missing WebCrypto), keep all subsequent files
    // in the batch on the same serialized upload-then-insert path so order and
    // selection preservation stay exact.
    let deferredMode = false;

    for (const file of files) {
      if (this.disposed || targetTab.locked || !this.tabs.includes(targetTab)) return;
      if (file.size <= 0) continue;
      if (file.size > this.imageMaxBytes) {
        batch.failed += 1;
        const msg = `Image exceeds ${maxMiB} MiB limit — use Attach for compressed photos`;
        this.setStatus(msg);
        this.options.onToast?.(msg);
        continue;
      }

      // Sniff magic bytes + compute deterministic hash, then immediately drop
      // the temporary ArrayBuffer so queued multi-photo batches keep only the
      // File handle in memory (important on iOS).
      let sniffed: Readonly<{ ext: string; mime: string }> | undefined;
      let computed: Readonly<{ name: string; relPath: string; mime: string }> | undefined;
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (this.disposed) return;
        sniffed = sniffImageBytes(bytes);
        if (sniffed) {
          computed = await computeNoteAssetName(bytes);
        }
      } catch {
        batch.failed += 1;
        this.setStatus("Could not read image file");
        continue;
      }
      if (this.disposed || targetTab.locked || !this.tabs.includes(targetTab)) return;
      if (!sniffed) {
        batch.failed += 1;
        const msg = "Unsupported image format (PNG, JPEG, GIF, WebP only)";
        this.setStatus(msg);
        this.options.onToast?.(msg);
        continue;
      }

      const uploadFile = file;
      const uploadMime = computed?.mime ?? sniffed.mime;
      const caretNow = deferredMode ? undefined : resolveSafeCaret(batchCursor.caret, batchCursor.rev, batchCursor.content);
      const hasSelection = caretNow !== undefined && caretNow.end > caretNow.start;
      const candidateSnippet = computed ? `![image](${computed.relPath})\n` : "";
      const isDuplicateAsset = computed !== undefined && (
        countOccurrences(targetTab.content, candidateSnippet) > 0
        || this.pendingOptimisticAssets.has(computed.name)
      );
      if (!computed || hasSelection || isDuplicateAsset) {
        deferredMode = true;
      }

      if (computed && !deferredMode) {
        const snippet = candidateSnippet;
        const countBefore = countOccurrences(targetTab.content, snippet);
        const inserted = this.insertDelayedImageSnippet(targetTab, snippet, caretNow, attachEditAt);
        if (!inserted) return;
        const insertedRev = targetTab.editRev;
        batchCursor.rev = targetTab.editRev;
        batchCursor.content = targetTab.content;
        // Always advance cursor to the actual inserted end (collapsed), even
        // after an append fallback, so a second file in the same batch never
        // reuses a previously invalidated selection range.
        batchCursor.caret = { start: inserted.end, end: inserted.end };
        const insertedStart = inserted.start;
        this.setStatus("Uploading image…");
        const expectedName = computed.name;
        this.pendingOptimisticAssets.add(expectedName);
        this.assetUploadChain = this.assetUploadChain.then(async () => {
          if (this.disposed) {
            this.pendingOptimisticAssets.delete(expectedName);
            return;
          }
          try {
            const res = await uploadNoteAsset(realm, uploadFile, uploadMime, {
              ...(this.options.fetch ? { fetch: this.options.fetch } : {}),
            });
            if (this.disposed) return;
            if (res.status === "ok") {
              const slash = res.asset.path.lastIndexOf("/assets/");
              if (slash > 0) this.realmNotesDir.set(realm, res.asset.path.slice(0, slash));
              if (res.asset.name !== expectedName) {
                this.replaceOrRemoveImageSnippet(targetTab, snippet, `![image](${res.asset.rel_path})\n`, {
                  expectedStart: insertedStart,
                  expectedRev: insertedRev,
                  countBefore,
                  allowWhileLocked: true,
                });
              }
              batch.ok += 1;
              reportBatchStatus();
              if (this.mode === "preview" && this.activeTab()?.realm === realm) {
                this.renderPreviewIfVisible();
              }
            } else {
              batch.failed += 1;
              if (PERMANENT_FAIL_CODES.has(res.code)) {
                this.replaceOrRemoveImageSnippet(targetTab, snippet, "", {
                  expectedStart: insertedStart,
                  expectedRev: insertedRev,
                  countBefore,
                  allowWhileLocked: true,
                });
                const msg = `${res.message || "Image rejected"} (${res.code})`;
                this.options.onToast?.(msg);
              } else {
                this.options.onToast?.(`Image upload failed (${res.code}) — paste or attach again to retry`);
              }
              reportBatchStatus();
            }
          } catch {
            if (!this.disposed) {
              batch.failed += 1;
              this.options.onToast?.("Image upload failed (offline) — paste or attach again to retry");
              reportBatchStatus();
            }
          } finally {
            this.pendingOptimisticAssets.delete(expectedName);
          }
        });
      } else {
        // Defer replacing nonempty selections (or when WebCrypto subtle.digest
        // is unavailable) until upload succeeds so rejected uploads or shifted
        // concurrent edits can NEVER destroy selected prose.
        this.setStatus("Uploading image…");
        this.assetUploadChain = this.assetUploadChain.then(async () => {
          if (this.disposed || targetTab.locked || !this.tabs.includes(targetTab)) return;
          try {
            const res = await uploadNoteAsset(realm, uploadFile, uploadMime, {
              ...(this.options.fetch ? { fetch: this.options.fetch } : {}),
            });
            if (this.disposed || targetTab.locked || !this.tabs.includes(targetTab)) return;
            if (res.status === "ok") {
              const slash = res.asset.path.lastIndexOf("/assets/");
              if (slash > 0) this.realmNotesDir.set(realm, res.asset.path.slice(0, slash));
              const safeCaret = resolveSafeCaret(batchCursor.caret, batchCursor.rev, batchCursor.content);
              const inserted = this.insertDelayedImageSnippet(targetTab, `![image](${res.asset.rel_path})\n`, safeCaret, attachEditAt);
              if (inserted) {
                batchCursor.rev = targetTab.editRev;
                batchCursor.content = targetTab.content;
                batchCursor.caret = { start: inserted.end, end: inserted.end };
              }
              batch.ok += 1;
              reportBatchStatus();
              if (this.mode === "preview" && this.activeTab()?.realm === realm) {
                this.renderPreviewIfVisible();
              }
            } else {
              batch.failed += 1;
              this.options.onToast?.(`${res.message || "Image upload failed"} (${res.code})`);
              reportBatchStatus();
            }
          } catch {
            if (!this.disposed) {
              batch.failed += 1;
              this.options.onToast?.("Image upload failed (offline) — paste or attach again to retry");
              reportBatchStatus();
            }
          }
        });
      }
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
    if (tab.conflictRemote || tab.deletedRemotely) {
      return false;
    }
    if (
      !tab.dirty
      && !tab.saving
      && !tab.pendingKeepalive
      && tab.unackedWrites.length === 0
      && (tab.persisted || !forceCreateEmpty)
    ) {
      return true;
    }
    let ok = true;
    this.saveChain = this.saveChain.then(async () => {
      ok = await this.saveTabNow(tab, forceCreateEmpty);
    });
    await this.saveChain;
    return ok;
  }

  private setTabConflict(tab: TabState, remote: NoteDocument): void {
    tab.conflictRemote = remote;
    tab.conflictEpoch += 1;
    tab.ackGen += 1;
  }

  private async awaitPendingSaves(tab?: TabState): Promise<void> {
    await this.saveChain;
    if (tab?.pendingKeepalive) {
      await tab.pendingKeepalive;
    }
    await this.saveChain;
  }

  private async flushAllDirtyTabs(): Promise<void> {
    this.clearSaveTimers();
    for (const tab of [...this.tabs]) {
      if ((tab.dirty || tab.unackedWrites.length > 0 || Boolean(tab.pendingKeepalive)) && !tab.conflictRemote && !tab.deletedRemotely && !tab.locked) {
        await this.saveTabSerialized(tab, false);
      }
    }
  }

  private handleConfirmedRemoteDeletion(tab: TabState, writeId: number, ackGenAtStart: number): boolean {
    if (tab.discarded) {
      this.removeUnackedWrite(tab, writeId);
      return false;
    }
    if (tab.ackGen !== ackGenAtStart) {
      return this.finishSupersededWrite(tab, writeId);
    }
    this.removeUnackedWrite(tab, writeId);
    tab.ackGen += 1;
    tab.conflictRemote = undefined;
    tab.deletedRemotely = true;
    this.writeDraftBackupForTab(tab);
    if (this.tabs.includes(tab)) {
      this.renderTabs();
      this.renderBanners();
      this.setStatusForTab(tab, "Deleted elsewhere — choose Keep as new note");
    }
    return false;
  }

  private deleteLegacyBackupIfUnchanged(tab: TabState): void {
    const legacy = tab.legacyBackup;
    if (!legacy) return;
    tab.legacyBackup = undefined;
    if (this.tabs.some((t) => t !== tab && t.key === legacy.key)) return;
    if (this.pendingBackup?.key === legacy.key && this.pendingBackup.content !== legacy.content) return;
    const existing = this.readDraftBackup(legacy.key);
    if (existing && existing.content === legacy.content) {
      this.deleteDraftBackup(legacy.key);
    }
  }

  async flushActiveSave(forceCreateEmpty = false): Promise<boolean> {
    this.clearSaveTimers();
    this.flushPendingDraftBackup();
    const tab = this.activeTab();
    if (!tab) return true;
    return this.saveTabSerialized(tab, forceCreateEmpty);
  }

  private async saveTabNow(tab: TabState, forceCreateEmpty: boolean, staleRetry = false): Promise<boolean> {
    if (this.disposed || tab.discarded || tab.conflictRemote || tab.deletedRemotely) return false;
    // If content currently equals stale `lastSavedContent` (e.g. user reverted
    // an edit) while a keepalive or uncertain write is outstanding, wait/probe
    // first so a committed newer disk version isn't left un-reverted!
    if (!tab.dirty && tab.pendingKeepalive) {
      await tab.pendingKeepalive;
      if (this.disposed || tab.conflictRemote) return false;
    }
    if (
      (!tab.dirty && tab.unackedWrites.some((u) => !u.inFlight))
      || tab.unackedWrites.some((u) => !u.inFlight && u.disavowed)
    ) {
      const reconciled = await this.reconcileUncertainWritesBeforeCommit(tab);
      if (this.disposed || !reconciled || tab.conflictRemote) return false;
    }
    if (!tab.dirty && (tab.persisted || !forceCreateEmpty)) {
      if (tab.unackedWrites.length === 0 && !tab.pendingKeepalive) {
        this.deleteDraftBackupIfOwned(tab, tab.lastSavedContent, { requireContentMatch: true });
        this.announceSavedIfClean(tab);
        if (this.tabs.includes(tab)) this.renderTabs();
      }
      return true;
    }
    const payload = tab.content;
    const sentRev = tab.editRev;
    const ackGenAtStart = tab.ackGen;
    const conflictEpochAtStart = tab.conflictEpoch;
    if (utf8ByteLength(payload) > NOTE_MAX_BYTES) {
      this.setStatusForTab(tab, "Too large (max 1 MiB)");
      this.options.onToast?.("Note exceeds 1 MiB limit; trim content to save.");
      return false;
    }
    const baseContent = tab.lastSavedContent;
    tab.saving = true;
    this.setStatusForTab(tab, "Saving…");

    const isCreate = !tab.persisted;
    const condition = tab.persisted
      ? ({ kind: "replace", expectedSha: tab.sha256 } as const)
      : ({ kind: "create" } as const);
    const writeId = this.recordUnackedWrite(
      tab,
      condition.kind,
      condition.kind === "replace" ? condition.expectedSha : "",
      payload,
      sentRev,
    );

    try {
      const res = await putNoteDoc(tab.realm, tab.name, payload, condition, { fetch: this.fetcher });
      if (this.disposed || tab.discarded) return false;

      if (res.status === "saved") {
        // Never allow an older save acknowledgement to roll back a newer
        // baseline already confirmed by keepalive, refresh, or conflict handling,
        // NOR silently discard a delayed PUT that actually committed a different SHA!
        if (tab.ackGen !== ackGenAtStart) {
          return this.handleSupersededSavedDoc(tab, writeId, res.doc, forceCreateEmpty, staleRetry);
        }
        this.removeUnackedWrite(tab, writeId);
        // Never allow an earlier in-flight save response to silently clear a
        // conflict raised after submission (e.g. from draft recovery).
        if (tab.conflictRemote || tab.conflictEpoch !== conflictEpochAtStart) {
          tab.persisted = true;
          tab.path = res.doc.path;
          tab.sha256 = res.doc.sha256;
          tab.etag = res.doc.etag ?? res.doc.sha256;
          tab.lastSavedContent = res.doc.content;
          this.setTabConflict(tab, res.doc);
          if (this.tabs.includes(tab)) {
            this.renderTabs();
            this.renderBanners();
          }
          return false;
        }
        this.applySavedDoc(tab, res.doc, sentRev);
        if (tab.unackedWrites.some((u) => !u.inFlight)) {
          const reconciled = await this.reconcileUncertainWritesBeforeCommit(tab);
          if (this.disposed || !reconciled || tab.conflictRemote) return false;
          tab.dirty = tab.content !== tab.lastSavedContent;
          if (tab.dirty) {
            return !staleRetry ? this.saveTabNow(tab, forceCreateEmpty, true) : false;
          }
        }
        this.announceSavedIfClean(tab);
        return true;
      }

      if (res.status === "conflict") {
        if (res.current) {
          // If a newer save/keepalive/refresh already advanced acknowledged state,
          // do not clobber it with a stale 412; reconcile against the fresh state.
          if (tab.ackGen !== ackGenAtStart) {
            const clean = this.finishSupersededWrite(tab, writeId);
            if (tab.conflictRemote) return false;
            if (clean && res.current.sha256 === tab.sha256) return true;
            if (tab.dirty && !staleRetry) {
              return this.saveTabNow(tab, forceCreateEmpty, true);
            }
            return !tab.dirty;
          }
          this.removeUnackedWrite(tab, writeId);
          // If another in-flight or lost-ack client write (create OR replace)
          // committed `res.current.content`, adopt it as our acknowledged baseline
          // WITHOUT overwriting newer local edits (including deletions!), then
          // follow up cleanly against its SHA if local content still differs.
          const ownMatch = this.findMatchingUnackedWrite(tab, res.current.content);
          if (ownMatch) {
            const outcome = this.adoptServerBaseline(tab, res.current, ownMatch);
            if (outcome === "conflict") return false;
            if (!tab.dirty) {
              if (tab.unackedWrites.length === 0) {
                this.deleteDraftBackupIfOwned(tab, res.current.content, { requireContentMatch: true });
              }
              if (ownMatch.mergeBaseLocal === undefined) {
                this.announceSavedIfClean(tab);
              }
              return true;
            }
            const followAckGen = tab.ackGen;
            const followRev = tab.editRev;
            const followPayload = tab.content;
            const followId = this.recordUnackedWrite(tab, "replace", res.current.sha256, followPayload, followRev);
            try {
              const followUp = await putNoteDoc(
                tab.realm,
                tab.name,
                followPayload,
                { kind: "replace", expectedSha: res.current.sha256 },
                { fetch: this.fetcher },
              );
              if (this.disposed) return false;
              if (followUp.status === "saved") {
                if (tab.ackGen !== followAckGen) {
                  return this.handleSupersededSavedDoc(tab, followId, followUp.doc, forceCreateEmpty, staleRetry);
                }
                this.removeUnackedWrite(tab, followId);
                if (tab.conflictRemote || tab.conflictEpoch !== conflictEpochAtStart) {
                  tab.persisted = true;
                  tab.path = followUp.doc.path;
                  tab.sha256 = followUp.doc.sha256;
                  tab.etag = followUp.doc.etag ?? followUp.doc.sha256;
                  tab.lastSavedContent = followUp.doc.content;
                  this.setTabConflict(tab, followUp.doc);
                  if (this.tabs.includes(tab)) {
                    this.renderTabs();
                    this.renderBanners();
                  }
                  return false;
                }
                this.applySavedDoc(tab, followUp.doc, followRev);
                if (tab.unackedWrites.some((u) => !u.inFlight)) {
                  const reconciled = await this.reconcileUncertainWritesBeforeCommit(tab);
                  if (this.disposed || !reconciled || tab.conflictRemote) return false;
                  tab.dirty = tab.content !== tab.lastSavedContent;
                  if (tab.dirty) {
                    return !staleRetry ? this.saveTabNow(tab, forceCreateEmpty, true) : false;
                  }
                }
                this.announceSavedIfClean(tab);
                return true;
              }
              if (followUp.status === "conflict" && followUp.current) {
                if (tab.ackGen !== followAckGen) {
                  return this.finishSupersededWrite(tab, followId);
                }
                this.removeUnackedWrite(tab, followId);
                this.setTabConflict(tab, followUp.current);
                if (this.tabs.includes(tab)) {
                  this.renderBanners();
                  this.setStatusForTab(tab, "Conflict — choose Keep both or Overwrite");
                }
                return false;
              }
              if (followUp.status === "not_found" && tab.persisted) {
                return this.handleConfirmedRemoteDeletion(tab, followId, followAckGen);
              }
              const code = followUp.status === "error" ? followUp.code : followUp.status;
              if (tab.ackGen !== followAckGen) {
                if (DEFINITIVE_WRITE_FAIL_CODES.has(code)) {
                  return this.finishSupersededWrite(tab, followId);
                }
                return this.handleSupersededAmbiguousFailure(tab, followId, forceCreateEmpty, staleRetry);
              }
              if (DEFINITIVE_WRITE_FAIL_CODES.has(code)) {
                this.removeUnackedWrite(tab, followId);
              } else {
                this.markUnackedWriteUncertain(tab, followId);
              }
              const backedUpFollow = this.writeDraftBackupForTab(tab);
              this.setStatusForTab(tab, backedUpFollow
                ? `Save failed (${code}) — backed up locally`
                : `Save failed (${code}) — draft too large for local backup`);
              return false;
            } catch {
              if (tab.ackGen !== followAckGen) {
                return this.handleSupersededAmbiguousFailure(tab, followId, forceCreateEmpty, staleRetry);
              }
              this.markUnackedWriteUncertain(tab, followId);
              const backedUpFollow = this.writeDraftBackupForTab(tab);
              this.setStatusForTab(tab, backedUpFollow
                ? "Offline — draft backed up locally"
                : "Offline — draft too large for local backup");
              return false;
            }
          }
          if (tab.conflictRemote || tab.conflictEpoch !== conflictEpochAtStart) {
            this.setTabConflict(tab, res.current);
            if (this.tabs.includes(tab)) {
              this.renderBanners();
            }
            return false;
          }
          // If other unacknowledged client writes remain unresolved (ambiguous
          // write ownership), NEVER run automatic append-only merge (which could
          // misclassify our own deleted suffix as a remote append and resurrect it),
          // and NEVER prune uncertain submissions from a potentially stale 412.
          if (tab.unackedWrites.length > 0) {
            this.setTabConflict(tab, res.current);
            if (this.tabs.includes(tab)) {
              this.renderTabs();
              this.renderBanners();
              this.setStatusForTab(tab, "Conflict — choose Keep both or Overwrite");
            }
            return false;
          }
          // Re-evaluate against the latest local content & edit revision so edits
          // typed while the PUT was in flight are never silently overwritten.
          const latestLocal = tab.content;
          const latestRev = tab.editRev;
          const merged = strictAppendOnlyMerge(baseContent, latestLocal, res.current.content);
          if (merged.ok) {
            if (merged.kind === "identical" || merged.kind === "remote_only") {
              this.applySavedDoc(tab, res.current, latestRev);
              if (this.activeTab() === tab) {
                this.syncEditorValuePreservingCaret(tab.content);
                this.renderPreviewIfVisible();
                this.setStatus("Synced from disk");
              }
              return true;
            }
            // Retry once cleanly against remote's latest SHA with the merged content.
            // Only tag `mergeBaseLocal` when the retry synthesized remote bytes
            // beyond `latestLocal` (so reconciling a pure-local snapshot preserves
            // subsequent user deletions while reconciling a true two-sided merge
            // preserves the remote contribution!).
            const retryAckGen = tab.ackGen;
            const retryId = this.recordUnackedWrite(
              tab,
              "replace",
              res.current.sha256,
              merged.merged,
              latestRev,
              merged.merged !== latestLocal ? latestLocal : undefined,
            );
            try {
              const retry = await putNoteDoc(
                tab.realm,
                tab.name,
                merged.merged,
                { kind: "replace", expectedSha: res.current.sha256 },
                { fetch: this.fetcher },
              );
              if (this.disposed) return false;
              if (retry.status === "saved") {
                if (tab.ackGen !== retryAckGen) {
                  return this.handleSupersededSavedDoc(tab, retryId, retry.doc, forceCreateEmpty, staleRetry);
                }
                this.removeUnackedWrite(tab, retryId);
                if (tab.conflictRemote || tab.conflictEpoch !== conflictEpochAtStart) {
                  tab.persisted = true;
                  tab.path = retry.doc.path;
                  tab.sha256 = retry.doc.sha256;
                  tab.etag = retry.doc.etag ?? retry.doc.sha256;
                  tab.lastSavedContent = retry.doc.content;
                  this.setTabConflict(tab, retry.doc);
                  if (this.tabs.includes(tab)) {
                    this.renderTabs();
                    this.renderBanners();
                  }
                  return false;
                }
                if (tab.editRev === latestRev) {
                  this.applySavedDoc(tab, retry.doc, latestRev);
                  if (this.activeTab() === tab) {
                    this.syncEditorValuePreservingCaret(tab.content);
                    this.renderPreviewIfVisible();
                    this.setStatus("Merged remote append");
                  }
                  return true;
                }
                // User typed further while the append-merge retry was in flight:
                // preserve the committed remote contribution if the extra edits
                // were pure appends onto `latestLocal`, else surface conflict!
                if (latestLocal.length > 0 && tab.content.startsWith(latestLocal)) {
                  const extraTail = tab.content.slice(latestLocal.length);
                  tab.content = `${retry.doc.content}${extraTail}`;
                  tab.editRev += 1;
                  tab.derivedTitle = deriveClientTitle(tab.name, tab.content);
                  tab.displayTitle = tab.title || tab.derivedTitle;
                  this.applySavedDoc(tab, retry.doc, -1);
                  if (this.activeTab() === tab) {
                    this.syncEditorValuePreservingCaret(tab.content);
                    this.renderPreviewIfVisible();
                    this.setStatus("Merged remote append — saving new edits…");
                  }
                  return true;
                }
                this.setTabConflict(tab, retry.doc);
                if (this.tabs.includes(tab)) {
                  this.writeDraftBackupForTab(tab);
                  this.renderBanners();
                  this.renderTabs();
                  this.setStatusForTab(tab, "Conflict — choose Keep both or Overwrite");
                }
                return false;
              }
              if (retry.status === "conflict" && retry.current) {
                if (tab.ackGen !== retryAckGen) {
                  return this.finishSupersededWrite(tab, retryId);
                }
                this.removeUnackedWrite(tab, retryId);
                this.setTabConflict(tab, retry.current);
                if (this.tabs.includes(tab)) {
                  this.renderBanners();
                  this.setStatusForTab(tab, "Conflict — choose Keep both or Overwrite");
                }
                return false;
              }
              if (retry.status === "not_found" && tab.persisted) {
                return this.handleConfirmedRemoteDeletion(tab, retryId, retryAckGen);
              }
              const retryCode = retry.status === "error" ? retry.code : retry.status;
              if (tab.ackGen !== retryAckGen) {
                if (DEFINITIVE_WRITE_FAIL_CODES.has(retryCode)) {
                  return this.finishSupersededWrite(tab, retryId);
                }
                return this.handleSupersededAmbiguousFailure(tab, retryId, forceCreateEmpty, staleRetry);
              }
              if (DEFINITIVE_WRITE_FAIL_CODES.has(retryCode)) {
                this.removeUnackedWrite(tab, retryId);
              } else {
                this.markUnackedWriteUncertain(tab, retryId);
              }
              const backedUpRetry = this.writeDraftBackupForTab(tab);
              this.setStatusForTab(tab, backedUpRetry
                ? `Save failed (${retryCode}) — backed up locally`
                : `Save failed (${retryCode}) — draft too large for local backup`);
              return false;
            } catch {
              if (tab.ackGen !== retryAckGen) {
                return this.handleSupersededAmbiguousFailure(tab, retryId, forceCreateEmpty, staleRetry);
              }
              this.markUnackedWriteUncertain(tab, retryId);
              const backedUpRetry = this.writeDraftBackupForTab(tab);
              this.setStatusForTab(tab, backedUpRetry
                ? "Offline — draft backed up locally"
                : "Offline — draft too large for local backup");
              return false;
            }
          }
          this.setTabConflict(tab, res.current);
          if (this.tabs.includes(tab)) {
            this.renderBanners();
            this.setStatusForTab(tab, "Conflict — choose Keep both or Overwrite");
          }
          return false;
        }
        // Name reservation conflict on create — pick a fresh filename automatically!
        this.removeUnackedWrite(tab, writeId);
        if (!tab.persisted) {
          const wasActive = this.activeTab() === tab;
          const inCurrentScope = this.tabs.includes(tab);
          const oldKey = tab.key;
          tab.unackedWrites = tab.unackedWrites.filter((u) => u.inFlight);
          this.deleteDraftBackupIfOwned(tab, payload);
          tab.name = generateNoteFilename(new Date(), this.workspaceContextLabel);
          tab.key = tabKey(tab.realm, tab.name);
          if (wasActive) {
            this.activeTabKey = tab.key;
          }
          if (inCurrentScope) {
            this.persistScopeTabs();
          } else {
            this.rekeyParkedTab(oldKey, tab);
          }
          return this.saveTabNow(tab, forceCreateEmpty, staleRetry);
        }
        this.setStatusForTab(tab, "Conflict");
        return false;
      }

      if (res.status === "not_found" && tab.persisted) {
        return this.handleConfirmedRemoteDeletion(tab, writeId, ackGenAtStart);
      }

      const errCode = res.status === "error" ? res.code : res.status;
      if (tab.ackGen !== ackGenAtStart) {
        if (DEFINITIVE_WRITE_FAIL_CODES.has(errCode)) {
          return this.finishSupersededWrite(tab, writeId);
        }
        return this.handleSupersededAmbiguousFailure(tab, writeId, forceCreateEmpty, staleRetry);
      }
      if (DEFINITIVE_WRITE_FAIL_CODES.has(errCode)) {
        this.removeUnackedWrite(tab, writeId);
      } else {
        this.markUnackedWriteUncertain(tab, writeId);
      }
      const backedUp = this.writeDraftBackupForTab(tab);
      this.setStatusForTab(tab, backedUp
        ? `Save failed (${errCode}) — backed up locally`
        : `Save failed (${errCode}) — draft too large for local backup`);
      return false;
    } catch {
      if (tab.ackGen !== ackGenAtStart) {
        return this.handleSupersededAmbiguousFailure(tab, writeId, forceCreateEmpty, staleRetry);
      }
      this.markUnackedWriteUncertain(tab, writeId);
      const backedUp = this.writeDraftBackupForTab(tab);
      this.setStatusForTab(tab, backedUp
        ? "Offline — draft backed up locally"
        : "Offline — draft too large for local backup");
      return false;
    } finally {
      tab.saving = false;
      this.pruneParkedTabIfClean(tab);
    }
  }

  private applySavedDoc(tab: TabState, doc: NoteDocument, submittedRev: number, extraExpectedBackup?: string): void {
    tab.persisted = true;
    tab.ackGen += 1;
    tab.path = doc.path;
    tab.sha256 = doc.sha256;
    tab.etag = doc.etag ?? doc.sha256;
    tab.title = doc.title ?? "";
    tab.derivedTitle = doc.derived_title;
    tab.displayTitle = doc.display_title;
    tab.lastSavedContent = doc.content;
    tab.conflictRemote = undefined;
    tab.deletedRemotely = false;
    this.deleteLegacyBackupIfUnchanged(tab);
    tab.unackedWrites = tab.unackedWrites.filter((u) => {
      if (u.inFlight) return true;
      // Preserve any uncertain submission conditional on `doc.sha256` (e.g.
      // when an identical-content 200 raced with a post-commit lost-ack PUT):
      // `doc` alone does not prove it did not commit on disk.
      if (u.kind === "replace" && u.baseSha === doc.sha256 && (u.payload !== doc.content || u.disavowed)) {
        return true;
      }
      return false;
    });
    const hasRemainingUncertain = tab.unackedWrites.some((u) => !u.inFlight);
    const cleanupOpts = extraExpectedBackup !== undefined ? { extraExpectedContent: extraExpectedBackup } : undefined;
    // Only mark clean and adopt server bytes if no newer local edits happened
    // after the submitted revision.
    if (tab.editRev === submittedRev) {
      if (tab.content !== doc.content) {
        tab.content = doc.content;
        tab.editRev += 1;
      }
      tab.dirty = false;
      if (hasRemainingUncertain) {
        if (this.tabs.includes(tab)) {
          this.writeDraftBackupForTab(tab);
          this.setStatusForTab(tab, "Unsaved");
        }
      } else if (tab.unackedWrites.every((u) => u.payload === doc.content)) {
        this.deleteDraftBackupIfOwned(tab, doc.content, cleanupOpts);
      }
    } else {
      tab.dirty = tab.content !== tab.lastSavedContent;
      if (tab.dirty || hasRemainingUncertain) {
        if (this.tabs.includes(tab)) {
          this.writeDraftBackupForTab(tab);
          this.setStatusForTab(tab, "Unsaved");
          if (tab.dirty) this.scheduleSave();
        }
      } else if (tab.unackedWrites.every((u) => u.payload === doc.content)) {
        this.deleteDraftBackupIfOwned(tab, doc.content, cleanupOpts);
      }
    }
    this.pruneParkedTabIfClean(tab);
    if (this.tabs.includes(tab)) {
      this.renderTabs();
      this.renderBanners();
      if (this.viewMode === "note" && this.activeTab() === tab) {
        this.pathEl.textContent = tab.path;
      }
    }
  }

  private flushKeepaliveOnUnload(): void {
    this.clearSaveTimers();
    this.flushPendingDraftBackup();
    for (const tab of this.tabs) {
      if (tab.conflictRemote || tab.locked) continue;
      if (tab.deletedRemotely) {
        this.writeDraftBackupForTab(tab);
        continue;
      }
      const hasUnresolvedWrites = tab.unackedWrites.length > 0 || Boolean(tab.pendingKeepalive);
      if (!tab.dirty && !hasUnresolvedWrites) continue;
      // Preserve a recovery backup even when content equals stale lastSavedContent
      // while unresolved writes exist (e.g. user reverted to base after a lost ack).
      this.writeDraftBackupForTab(tab);
      if (!tab.dirty) continue;
      if (utf8ByteLength(tab.content) > NOTE_KEEPALIVE_MAX_BYTES) continue;
      const runKeepalive = async (): Promise<void> => {
        // Evaluate condition, payload, and acknowledged-state generation when
        // this queued step ACTUALLY starts so consecutive keepalive triggers
        // coalesce already-saved content and delayed responses can NEVER roll
        // back a newer acknowledged baseline.
        if (this.disposed || tab.discarded || tab.locked || tab.conflictRemote || tab.deletedRemotely) return;
        if (!tab.dirty || tab.content === tab.lastSavedContent) return;
        const payload = tab.content;
        const sentRev = tab.editRev;
        const ackGenAtStart = tab.ackGen;
        const conflictEpochAtStart = tab.conflictEpoch;
        if (utf8ByteLength(payload) > NOTE_KEEPALIVE_MAX_BYTES) return;
        const condition = tab.persisted
          ? ({ kind: "replace", expectedSha: tab.sha256 } as const)
          : ({ kind: "create" } as const);
        const writeId = this.recordUnackedWrite(
          tab,
          condition.kind,
          condition.kind === "replace" ? condition.expectedSha : "",
          payload,
          sentRev,
        );
        try {
          const res = await putNoteDoc(tab.realm, tab.name, payload, condition, {
            fetch: this.fetcher,
            keepalive: true,
            syncCsrfOnly: true,
          });
          if (this.disposed || tab.discarded) return;
          if (res.status === "saved") {
            // Revalidate if a superseded keepalive committed a different SHA,
            // otherwise finish cleanly without rolling back newer baseline.
            if (tab.ackGen !== ackGenAtStart) {
              await this.handleSupersededKeepaliveSavedDoc(tab, writeId, res.doc);
              return;
            }
            this.removeUnackedWrite(tab, writeId);
            if (tab.conflictRemote || tab.conflictEpoch !== conflictEpochAtStart) {
              tab.persisted = true;
              tab.path = res.doc.path;
              tab.sha256 = res.doc.sha256;
              tab.etag = res.doc.etag ?? res.doc.sha256;
              tab.lastSavedContent = res.doc.content;
              this.setTabConflict(tab, res.doc);
              if (this.tabs.includes(tab)) {
                this.renderTabs();
                this.renderBanners();
              }
              return;
            }
            this.applySavedDoc(tab, res.doc, sentRev);
            if (tab.unackedWrites.some((u) => !u.inFlight)) {
              const reconciled = await this.reconcileUncertainWritesBeforeCommit(tab);
              if (this.disposed || !reconciled || tab.conflictRemote) return;
              tab.dirty = tab.content !== tab.lastSavedContent;
              if (tab.dirty) {
                this.writeDraftBackupForTab(tab);
                this.setStatusForTab(tab, "Unsaved");
                this.scheduleSave();
                return;
              }
            }
            this.announceSavedIfClean(tab);
          } else if (res.status === "conflict") {
            if (tab.ackGen !== ackGenAtStart) {
              this.finishSupersededWrite(tab, writeId);
              return;
            }
            this.removeUnackedWrite(tab, writeId);
            // Reconcile matching in-flight OR lost-ack self-authored writes
            // (creates, replaces, and append-only merge retries) cleanly!
            const ownMatch = res.current ? this.findMatchingUnackedWrite(tab, res.current.content) : undefined;
            if (res.current && ownMatch) {
              const outcome = this.adoptServerBaseline(tab, res.current, ownMatch);
              if (outcome === "conflict") return;
              if (!tab.dirty) {
                if (tab.unackedWrites.length === 0) {
                  this.deleteDraftBackupIfOwned(tab, res.current.content, { requireContentMatch: true });
                }
                if (ownMatch.mergeBaseLocal === undefined) {
                  this.announceSavedIfClean(tab);
                }
                return;
              }
              const followAckGen = tab.ackGen;
              const followRev = tab.editRev;
              const followPayload = tab.content;
              if (utf8ByteLength(followPayload) > NOTE_KEEPALIVE_MAX_BYTES) return;
              const followId = this.recordUnackedWrite(tab, "replace", res.current.sha256, followPayload, followRev);
              try {
                const followUp = await putNoteDoc(
                  tab.realm,
                  tab.name,
                  followPayload,
                  { kind: "replace", expectedSha: res.current.sha256 },
                  { fetch: this.fetcher, keepalive: true, syncCsrfOnly: true },
                );
                if (this.disposed) return;
                if (followUp.status === "saved") {
                  if (tab.ackGen !== followAckGen) {
                    await this.handleSupersededKeepaliveSavedDoc(tab, followId, followUp.doc);
                    return;
                  }
                  this.removeUnackedWrite(tab, followId);
                  this.applySavedDoc(tab, followUp.doc, followRev);
                  if (tab.unackedWrites.some((u) => !u.inFlight)) {
                    const reconciled = await this.reconcileUncertainWritesBeforeCommit(tab);
                    if (this.disposed || !reconciled || tab.conflictRemote) return;
                    tab.dirty = tab.content !== tab.lastSavedContent;
                    if (tab.dirty) {
                      this.writeDraftBackupForTab(tab);
                      this.setStatusForTab(tab, "Unsaved");
                      this.scheduleSave();
                      return;
                    }
                  }
                  this.announceSavedIfClean(tab);
                } else if (followUp.status === "conflict" && followUp.current) {
                  if (tab.ackGen !== followAckGen) {
                    this.finishSupersededWrite(tab, followId);
                    return;
                  }
                  this.removeUnackedWrite(tab, followId);
                  this.setTabConflict(tab, followUp.current);
                  if (this.tabs.includes(tab)) {
                    this.renderBanners();
                  }
                } else if (followUp.status === "not_found" && tab.persisted) {
                  this.handleConfirmedRemoteDeletion(tab, followId, followAckGen);
                } else {
                  const code = followUp.status === "error" ? followUp.code : followUp.status;
                  if (tab.ackGen !== followAckGen) {
                    if (DEFINITIVE_WRITE_FAIL_CODES.has(code)) {
                      this.finishSupersededWrite(tab, followId);
                    } else {
                      await this.handleSupersededKeepaliveAmbiguousFailure(tab, followId);
                    }
                    return;
                  }
                  if (DEFINITIVE_WRITE_FAIL_CODES.has(code)) {
                    this.removeUnackedWrite(tab, followId);
                  } else {
                    this.markUnackedWriteUncertain(tab, followId);
                  }
                }
              } catch {
                if (tab.ackGen === followAckGen) {
                  this.markUnackedWriteUncertain(tab, followId);
                } else {
                  await this.handleSupersededKeepaliveAmbiguousFailure(tab, followId);
                }
              }
              return;
            }
            // Explicit 412 with a differing document proves another version exists
            // under this name — surface genuine conflict without pruning any
            // uncertain submissions (the 412 snapshot may predate them).
            if (res.current) {
              this.setTabConflict(tab, res.current);
              if (this.tabs.includes(tab)) {
                this.renderTabs();
                this.renderBanners();
              }
            }
          } else if (res.status === "not_found" && tab.persisted) {
            this.handleConfirmedRemoteDeletion(tab, writeId, ackGenAtStart);
          } else {
            const errCode = res.status === "error" ? res.code : res.status;
            if (tab.ackGen !== ackGenAtStart) {
              if (DEFINITIVE_WRITE_FAIL_CODES.has(errCode)) {
                this.finishSupersededWrite(tab, writeId);
              } else {
                await this.handleSupersededKeepaliveAmbiguousFailure(tab, writeId);
              }
              return;
            }
            if (DEFINITIVE_WRITE_FAIL_CODES.has(errCode)) {
              this.removeUnackedWrite(tab, writeId);
            } else {
              this.markUnackedWriteUncertain(tab, writeId);
            }
          }
        } catch {
          if (tab.ackGen === ackGenAtStart) {
            this.markUnackedWriteUncertain(tab, writeId);
          } else {
            await this.handleSupersededKeepaliveAmbiguousFailure(tab, writeId);
          }
        }
      };
      // Run immediately (synchronously reaching fetch(..., { keepalive: true }))
      // when no prior keepalive is in flight; otherwise chain strictly behind it.
      const reqPromise = tab.pendingKeepalive
        ? tab.pendingKeepalive.then(runKeepalive)
        : runKeepalive();
      tab.pendingKeepalive = reqPromise;
      void reqPromise.finally(() => {
        if (tab.pendingKeepalive === reqPromise) {
          tab.pendingKeepalive = undefined;
          this.pruneParkedTabIfClean(tab);
          if (
            !tab.dirty
            && !tab.conflictRemote
            && !tab.recoveredDraft
            && tab.unackedWrites.length === 0
          ) {
            this.deleteDraftBackupIfOwned(tab, tab.lastSavedContent, { requireContentMatch: true });
            this.announceSavedIfClean(tab);
          }
          if (this.tabs.includes(tab)) {
            this.renderTabs();
          }
        }
      });
    }
  }

  private async refreshActiveFromDisk(keepDictation = false): Promise<void> {
    if (!keepDictation) this.dictation?.reset();
    const tab = this.activeTab();
    // NEVER overwrite or auto-merge an unresolved conflict or deleted-elsewhere prompt!
    if (!tab || !tab.persisted || tab.saving || tab.locked || tab.conflictRemote || tab.deletedRemotely) return;
    const reqSha = tab.sha256;
    const reqETag = tab.etag;
    const reqAckGen = tab.ackGen;
    const reqUncertainGen = tab.uncertainGen;
    const reqSendETag = tab.etag || tab.sha256;
    let res;
    try {
      res = await getNoteDoc(tab.realm, tab.name, { fetch: this.fetcher, etag: reqSendETag });
    } catch {
      return;
    }
    if (this.disposed) return;
    if (res.status === "not_found") {
      if (
        tab.saving
        || tab.locked
        || tab.conflictRemote
        || tab.deletedRemotely
        || tab.ackGen !== reqAckGen
        || tab.uncertainGen !== reqUncertainGen
        || tab.sha256 !== reqSha
        || tab.unackedWrites.length > 0
        || Boolean(tab.pendingKeepalive)
        || !this.tabs.includes(tab)
      ) return;
      if (!tab.dirty && !tab.recoveredDraft) {
        this.deleteDraftBackupIfOwned(tab, tab.lastSavedContent, { requireContentMatch: true });
        await this.closeTab(tab.key, true);
        this.options.onToast?.("Note was deleted elsewhere.");
        return;
      }
      if (!tab.dirty && tab.recoveredDraft) {
        const draft = tab.recoveredDraft;
        tab.recoveredDraft = undefined;
        tab.content = draft.content;
        tab.editRev += 1;
        tab.derivedTitle = deriveClientTitle(tab.name, tab.content);
        tab.displayTitle = tab.title || tab.derivedTitle;
        tab.dirty = true;
        if (this.activeTab() === tab) {
          this.editorEl.value = tab.content;
          this.renderPreviewIfVisible();
        }
      }
      tab.ackGen += 1;
      tab.conflictRemote = undefined;
      tab.deletedRemotely = true;
      this.writeDraftBackupForTab(tab);
      this.renderTabs();
      this.renderBanners();
      this.setStatusForTab(tab, "Deleted elsewhere — choose Keep as new note");
      return;
    }
    if (res.status !== "ok") return;
    if (
      tab.saving
      || tab.locked
      || tab.conflictRemote
      || tab.deletedRemotely
      || tab.ackGen !== reqAckGen
      || tab.uncertainGen !== reqUncertainGen
      || tab.sha256 !== reqSha
      || tab.etag !== reqETag
      || !this.tabs.includes(tab)
    ) return;
    const remote = res.doc;
    // If disk now holds our own in-flight or lost-ack submission, adopt it as
    // the acknowledged baseline WITHOUT clobbering newer local edits/deletions!
    const ownMatch = this.findMatchingUnackedWrite(tab, remote.content);
    if (ownMatch) {
      const outcome = this.adoptServerBaseline(tab, remote, ownMatch);
      if (outcome === "conflict") return;
      if (tab.dirty) {
        this.writeDraftBackupForTab(tab);
        this.scheduleSave();
      } else {
        if (tab.unackedWrites.length === 0) {
          this.deleteDraftBackupIfOwned(tab, remote.content, { requireContentMatch: true });
        }
        if (ownMatch.mergeBaseLocal === undefined) {
          this.announceSavedIfClean(tab);
        }
      }
      return;
    }
    // If other unacknowledged client writes remain unresolved (ambiguous write
    // ownership), NEVER auto-merge or resurrect text from disk, and NEVER prune
    // uncertain submissions from this potentially stale refresh snapshot!
    if (tab.unackedWrites.length > 0) {
      if (remote.sha256 === tab.sha256) return;
      this.setTabConflict(tab, remote);
      this.renderTabs();
      this.renderBanners();
      this.setStatusForTab(tab, "Conflict — changed on disk");
      return;
    }
    if (!tab.dirty) {
      const contentChanged = tab.content !== remote.content;
      tab.ackGen += 1;
      tab.path = remote.path;
      tab.sha256 = remote.sha256;
      tab.etag = remote.etag ?? remote.sha256;
      tab.title = remote.title ?? "";
      tab.derivedTitle = remote.derived_title;
      tab.displayTitle = remote.display_title;
      tab.content = remote.content;
      tab.lastSavedContent = remote.content;
      if (contentChanged) {
        tab.editRev += 1;
      }
      if (this.viewMode === "note" && this.activeTab() === tab) {
        this.syncEditorValuePreservingCaret(tab.content);
        this.pathEl.textContent = tab.path;
        this.renderPreviewIfVisible();
      }
      this.renderTabs();
      this.setStatusForTab(tab, "Synced from disk");
      return;
    }
    const merged = strictAppendOnlyMerge(tab.lastSavedContent, tab.content, remote.content);
    if (merged.ok) {
      const contentChanged = merged.merged !== tab.content;
      tab.ackGen += 1;
      tab.path = remote.path;
      tab.sha256 = remote.sha256;
      tab.etag = remote.etag ?? remote.sha256;
      tab.title = remote.title ?? "";
      tab.derivedTitle = remote.derived_title;
      tab.displayTitle = remote.display_title;
      tab.lastSavedContent = remote.content;
      if (contentChanged) {
        tab.content = merged.merged;
        tab.editRev += 1;
      }
      tab.dirty = tab.content !== tab.lastSavedContent;
      if (!tab.dirty) {
        this.deleteDraftBackupIfOwned(tab, remote.content);
      } else {
        this.writeDraftBackupForTab(tab);
      }
      if (this.viewMode === "note" && this.activeTab() === tab) {
        if (contentChanged) {
          this.syncEditorValuePreservingCaret(tab.content);
          this.renderPreviewIfVisible();
        }
        this.pathEl.textContent = tab.path;
      }
      this.renderTabs();
      this.setStatusForTab(tab, tab.dirty ? "Merged remote append" : "Synced from disk");
      if (tab.dirty) this.scheduleSave();
    } else {
      this.setTabConflict(tab, remote);
      this.renderBanners();
      this.setStatusForTab(tab, "Conflict — changed on disk");
    }
  }

  // --- Conflict & recovery actions ---

  private async resolveConflictKeepBoth(): Promise<void> {
    if (this.resolvingConflict) return;
    const tab = this.activeTab();
    if (!tab || !tab.conflictRemote || tab.locked) return;
    this.resolvingConflict = true;
    this.resolvingConflictTab = tab;
    tab.locked = true;
    this.syncEditorReadOnly();
    try {
      await this.assetUploadChain;
      if (this.disposed || !this.tabs.includes(tab) || !tab.conflictRemote) return;
      const capturedRev = tab.editRev;
      const localContent = tab.content;
      const remote = tab.conflictRemote;
      const copyName = generateNoteFilename(new Date(), this.workspaceContextLabel);
      const copyRes = await putNoteDoc(tab.realm, copyName, localContent, { kind: "create" }, { fetch: this.fetcher });
      if (this.disposed || !this.tabs.includes(tab)) return;
      if (copyRes.status !== "saved") {
        this.options.onToast?.("Could not create copy for local edits.");
        return;
      }
      const hadConcurrentEdit = tab.editRev !== capturedRev;
      const postEditContent = tab.content;
      // Reload remote cleanly into current tab and open local copy in a new tab.
      // Preserve ALL unresolved submissions (both in-flight and uncertain) as
      // disavowed so neither a late PUT commit nor an in-flight verification
      // GET can silently undo Keep both.
      tab.persisted = true;
      for (const u of tab.unackedWrites) u.disavowed = true;
      tab.ackGen += 1;
      tab.conflictRemote = undefined;
      tab.sha256 = remote.sha256;
      tab.etag = remote.etag ?? remote.sha256;
      tab.path = remote.path;
      tab.title = remote.title ?? "";
      tab.derivedTitle = remote.derived_title;
      tab.displayTitle = remote.display_title;
      tab.content = remote.content;
      tab.lastSavedContent = remote.content;
      tab.editRev += 1;
      tab.dirty = false;
      this.deleteDraftBackupIfOwned(tab, localContent, { requireContentMatch: true, extraExpectedContent: remote.content });
      if (this.activeTab() === tab) {
        this.editorEl.value = tab.content;
        this.pathEl.textContent = tab.path;
        this.renderPreviewIfVisible();
      }
      this.renderTabs();
      this.renderBanners();
      tab.locked = false;
      this.resolvingConflictTab = undefined;
      this.syncEditorReadOnly();
      if (tab.unackedWrites.some((u) => !u.inFlight)) {
        void this.verifyDisavowedAfterResolution(tab);
      }
      await this.openExistingNote(tab.realm, copyRes.doc.name);
      if (hadConcurrentEdit && !this.disposed) {
        const copyTab = this.tabs.find((t) => t.key === tabKey(tab.realm, copyRes.doc.name));
        if (copyTab && postEditContent !== copyTab.content) {
          copyTab.content = postEditContent;
          copyTab.editRev += 1;
          copyTab.dirty = true;
          this.writeDraftBackupForTab(copyTab);
          if (this.activeTab() === copyTab) {
            this.editorEl.value = copyTab.content;
            this.renderPreviewIfVisible();
          }
          this.renderTabs();
          this.scheduleSave();
        }
      }
      this.options.onToast?.(`Kept both — local copy saved as ${copyRes.doc.name}`);
    } catch {
      if (!this.disposed) this.options.onToast?.("Could not create copy for local edits.");
    } finally {
      tab.locked = false;
      if (this.resolvingConflictTab === tab) this.resolvingConflictTab = undefined;
      this.syncEditorReadOnly();
      this.resolvingConflict = false;
    }
  }

  private async resolveConflictOverwrite(): Promise<void> {
    const tab = this.activeTab();
    if (!tab || !tab.conflictRemote || tab.locked) return;
    const remote = tab.conflictRemote;
    tab.persisted = true;
    for (const u of tab.unackedWrites) u.disavowed = true;
    tab.ackGen += 1;
    tab.path = remote.path;
    tab.sha256 = remote.sha256;
    tab.etag = remote.etag ?? remote.sha256;
    tab.lastSavedContent = remote.content;
    tab.conflictRemote = undefined;
    tab.dirty = tab.content !== tab.lastSavedContent;
    this.renderBanners();
    await this.flushActiveSave();
  }

  private resolveConflictReloadDisk(): void {
    this.dictation?.reset();
    const tab = this.activeTab();
    if (!tab || !tab.conflictRemote || tab.locked) return;
    const remote = tab.conflictRemote;
    const prevContent = tab.content;
    tab.persisted = true;
    for (const u of tab.unackedWrites) u.disavowed = true;
    tab.ackGen += 1;
    tab.conflictRemote = undefined;
    tab.path = remote.path;
    tab.sha256 = remote.sha256;
    tab.etag = remote.etag ?? remote.sha256;
    tab.title = remote.title ?? "";
    tab.derivedTitle = remote.derived_title;
    tab.displayTitle = remote.display_title;
    tab.content = remote.content;
    tab.lastSavedContent = remote.content;
    tab.editRev += 1;
    tab.dirty = false;
    this.deleteDraftBackupIfOwned(tab, prevContent, { requireContentMatch: true, extraExpectedContent: remote.content });
    if (this.activeTab() === tab) {
      this.editorEl.value = tab.content;
      this.pathEl.textContent = tab.path;
      this.renderPreviewIfVisible();
    }
    this.renderTabs();
    this.renderBanners();
    if (tab.unackedWrites.some((u) => !u.inFlight)) {
      this.setStatus("Reloaded from disk — verifying earlier save…");
      void this.verifyDisavowedAfterResolution(tab, "Reloaded from disk");
    } else {
      this.setStatus("Reloaded from disk");
    }
  }

  private async applyRecoveredDraft(): Promise<void> {
    const tab = this.activeTab();
    if (!tab || !tab.recoveredDraft || tab.locked) return;
    const draft = tab.recoveredDraft;
    tab.locked = true;
    this.syncEditorReadOnly();
    try {
      // Serialize draft recovery behind any in-flight save (e.g. triggered by
      // editor blur when clicking Restore draft) so an acknowledged save can
      // never clear the resulting conflict and overwrite fresh disk content.
      await this.awaitPendingSaves(tab);
      if (this.disposed || !this.tabs.includes(tab)) return;
      // If draining the pending save raised a genuine remote conflict (412),
      // preserve that real conflictRemote and keep recoveredDraft intact until
      // the user resolves the active conflict first.
      if (tab.conflictRemote) {
        this.renderBanners();
        this.renderTabs();
        this.setStatus("Resolve the active disk conflict before restoring the backup draft");
        return;
      }
      // If the drained save failed (e.g. 502/offline) leaving unsaved live edits
      // that differ from the recovered draft, NEVER overwrite those live edits
      // or clobber their recovery backup!
      if (tab.dirty && tab.content !== draft.content) {
        this.renderBanners();
        this.renderTabs();
        this.setStatus("Save or discard current unsaved edits before restoring backup draft");
        return;
      }
      tab.recoveredDraft = undefined;
      if (draft.content === tab.lastSavedContent) {
        tab.content = draft.content;
        tab.dirty = false;
        this.deleteDraftBackupIfOwned(tab, draft.content);
        if (this.activeTab() === tab) {
          this.editorEl.value = tab.content;
          this.renderPreviewIfVisible();
        }
        this.renderBanners();
        this.renderTabs();
        this.setStatus("Saved");
        return;
      }
      // Any recovered draft whose baseSha does not match the current disk SHA
      // (including an unacknowledged new draft with `baseSha === ""` when the
      // note now exists on disk) must go through explicit conflict resolution.
      const diskChangedSinceDraft = tab.persisted && draft.baseSha !== tab.sha256;
      if (diskChangedSinceDraft) {
        // Persist the divergent recovered draft back to localStorage BEFORE
        // clearing recovery state so switching workspaces before resolving the
        // conflict can never lose the recovered draft.
        this.writeDraftBackupForTab(tab, draft.content, draft.baseSha);
        // Never silently overwrite newer disk edits: route through conflict resolution.
        this.setTabConflict(tab, Object.freeze({
          realm: tab.realm,
          name: tab.name,
          path: tab.path,
          ...(tab.title ? { title: tab.title } : {}),
          derived_title: tab.derivedTitle,
          display_title: tab.displayTitle,
          sha256: tab.sha256,
          ...(tab.etag ? { etag: tab.etag } : {}),
          size: utf8ByteLength(tab.lastSavedContent),
          mtime_ms: Date.now(),
          content: tab.lastSavedContent,
        }));
        tab.content = draft.content;
        tab.editRev += 1;
        tab.lastLocalEditAt = ++this.editClock;
        tab.dirty = true;
        if (this.activeTab() === tab) {
          this.editorEl.value = tab.content;
          this.renderPreviewIfVisible();
        }
        this.renderBanners();
        this.renderTabs();
        this.setStatus("Draft diverged from disk — choose Keep both or Overwrite");
        return;
      }
      tab.content = draft.content;
      tab.editRev += 1;
      tab.lastLocalEditAt = ++this.editClock;
      tab.dirty = tab.content !== tab.lastSavedContent;
      if (tab.dirty) {
        this.writeDraftBackupForTab(tab);
      }
      if (this.activeTab() === tab) {
        this.editorEl.value = tab.content;
        this.renderPreviewIfVisible();
      }
      this.renderBanners();
      this.renderTabs();
      if (tab.dirty) this.scheduleSave();
    } finally {
      tab.locked = false;
      this.syncEditorReadOnly();
    }
  }

  private discardRecoveredDraft(): void {
    const tab = this.activeTab();
    if (!tab) return;
    const discarded = tab.recoveredDraft?.content;
    tab.recoveredDraft = undefined;
    this.deleteDraftBackupIfOwned(tab, discarded ?? tab.content, { requireContentMatch: true });
    this.renderBanners();
  }

  private async keepDeletedAsNewNote(): Promise<void> {
    const tab = this.activeTab();
    if (!tab || !tab.deletedRemotely || tab.locked) return;
    const oldKey = tab.key;
    const prevContent = tab.content;
    const prevBaseSha = tab.sha256;
    tab.deletedRemotely = false;
    tab.conflictRemote = undefined;
    tab.persisted = false;
    tab.sha256 = "";
    tab.etag = "";
    tab.path = "";
    tab.lastSavedContent = "";
    tab.unackedWrites = tab.unackedWrites.filter((u) => u.inFlight);
    tab.ackGen += 1;
    tab.name = generateNoteFilename(new Date(), this.workspaceContextLabel);
    tab.key = tabKey(tab.realm, tab.name);
    tab.derivedTitle = deriveClientTitle(tab.name, tab.content);
    tab.displayTitle = tab.title || tab.derivedTitle;
    tab.dirty = true;
    if (this.activeTabKey === oldKey) {
      this.activeTabKey = tab.key;
    }
    this.persistScopeTabs();
    // Write the replacement backup BEFORE removing oldKey's backup so a storage
    // quota failure or >256 KiB payload can never strand edits unbacked-up.
    const backedUp = this.writeDraftBackupForTab(tab, prevContent, "");
    if (backedUp) {
      tab.legacyBackup = Object.freeze({ key: oldKey, content: prevContent });
      this.deleteLegacyBackupIfUnchanged(tab);
    } else {
      tab.legacyBackup = Object.freeze({ key: oldKey, content: prevContent });
      if (!this.readDraftBackup(oldKey)) {
        this.writeDraftBackup(oldKey, prevContent, prevBaseSha);
      }
      this.options.onToast?.("Local backup full — keeping previous backup until save completes.");
    }
    this.renderTabs();
    this.renderBanners();
    this.renderActiveTab();
    this.focusNoteAfterPick();
    const saved = await this.flushActiveSave(true);
    if (saved) {
      this.deleteLegacyBackupIfUnchanged(tab);
    }
  }

  private async discardDeletedTab(): Promise<void> {
    this.dictation?.reset();
    const tab = this.activeTab();
    if (!tab || !tab.deletedRemotely || tab.locked) return;
    const snapshot = Object.freeze({
      realm: tab.realm,
      name: tab.name,
      title: tab.title,
      content: tab.content,
      baseSha: tab.sha256,
      displayTitle: tab.displayTitle,
    });
    tab.deletedRemotely = false;
    tab.discarded = true;
    this.deleteDraftBackupIfOwned(tab, tab.content);
    this.deleteLegacyBackupIfUnchanged(tab);
    await this.closeTab(tab.key, true);
    this.showDiscardUndoBanner(snapshot);
    if (this.viewMode === "library") {
      this.focusLibrarySurface();
    } else {
      this.focusNoteAfterPick();
    }
  }

  // --- Rename, Delete & Undo ---

  private beginRename(tab: TabState): void {
    if (this.viewMode !== "note" || !this.tabs.includes(tab)) return;
    this.userInteractionSeq += 1;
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
    if (this.viewMode !== "note" || this.activeTabKey !== key) {
      this.cancelRename();
      return;
    }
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
        // Only accept the server's representation ETag when its body SHA prefix
        // matches the body currently in this tab; otherwise the body changed on
        // disk concurrently and we must refresh instead of hiding behind a 304.
        if (res.etag && res.etag.slice(0, 64) === tab.sha256) {
          tab.etag = res.etag;
        } else {
          tab.etag = "";
          if (res.etag) {
            void this.refreshActiveFromDisk();
          }
        }
        this.cancelRename(true);
        this.renderTabs();
        this.setStatus("Title updated");
        return;
      }
      if (res.status === "conflict") {
        // Broker omits `current_title` when custom title is empty (`omitempty`).
        tab.title = res.currentTitle ?? "";
        if (res.displayTitle !== undefined) tab.displayTitle = res.displayTitle;
        tab.etag = "";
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
    this.dictation?.reset();
    if (this.viewMode !== "note") return;
    const tab = this.activeTab();
    if (!tab || tab.locked) return;
    this.closePopovers();
    if (tab.conflictRemote) {
      this.renderBanners();
      this.setStatus("Resolve conflict before deleting");
      return;
    }
    tab.locked = true;
    this.syncEditorReadOnly();
    try {
      this.clearSaveTimers();
      this.flushPendingDraftBackup();
      // Drain any pending optimistic image uploads FIRST so permanent
      // rejections restore replaced prose before flushing or deleting.
      await this.assetUploadChain;
      if (this.disposed || !this.tabs.includes(tab)) return;
      // Wait for any in-flight save OR keepalive create/replace before deciding
      // whether this note exists on disk or needs reconciliation.
      await this.awaitPendingSaves(tab);
      if (this.disposed || !this.tabs.includes(tab)) return;
      if (tab.conflictRemote) {
        this.renderBanners();
        this.setStatus("Resolve conflict before deleting");
        return;
      }
      if (tab.unackedWrites.some((u) => !u.inFlight)) {
        const reconciled = await this.reconcileUncertainWritesBeforeCommit(tab);
        if (!reconciled || this.disposed || !this.tabs.includes(tab)) return;
      }
      if (tab.conflictRemote) {
        this.renderBanners();
        this.setStatus("Resolve conflict before deleting");
        return;
      }
      if (!tab.persisted) {
        this.deleteDraftBackupIfOwned(tab, tab.content, { requireContentMatch: true, extraExpectedContent: tab.lastSavedContent });
        tab.dirty = false;
        await this.closeTab(tab.key, true);
        return;
      }
      // Flush dirty edits before delete so Undo restores the latest content.
      if (tab.dirty) {
        const saved = await this.saveTabSerialized(tab, false);
        if (!saved || this.disposed || !this.tabs.includes(tab) || tab.conflictRemote) return;
      }
      const capturedRev = tab.editRev;
      const titleLabel = tab.displayTitle;
      const res = await mutateNote(tab.realm, {
        action: "delete",
        name: tab.name,
        expected_sha: tab.sha256,
      }, { fetch: this.fetcher });
      if (this.disposed || !this.tabs.includes(tab)) return;
      if (res.status === "conflict" && res.current) {
        this.setTabConflict(tab, res.current);
        this.renderBanners();
        this.setStatus("Changed on disk before delete");
        return;
      }
      if (res.status !== "ok") {
        this.options.onToast?.("Could not delete note.");
        return;
      }
      const hadConcurrentEdit = tab.editRev !== capturedRev;
      const concurrentContent = tab.content;
      this.deleteDraftBackupIfOwned(tab, tab.content, { requireContentMatch: true, extraExpectedContent: tab.lastSavedContent });
      tab.dirty = false;
      await this.closeTab(tab.key, true);
      if (hadConcurrentEdit && !this.disposed) {
        this.createNewTab(tab.realm);
        const rescue = this.activeTab();
        if (rescue) {
          rescue.content = concurrentContent;
          rescue.editRev += 1;
          rescue.dirty = concurrentContent.length > 0;
          this.editorEl.value = concurrentContent;
          if (rescue.dirty) {
            this.writeDraftBackupForTab(rescue);
            this.scheduleSave();
          }
          this.renderTabs();
        }
      }
      if (res.trashId) {
        this.showUndoBanner(tab.realm, res.trashId, titleLabel);
      }
    } catch {
      if (!this.disposed) this.options.onToast?.("Could not delete note (offline).");
    } finally {
      tab.locked = false;
      this.syncEditorReadOnly();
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

  private showDiscardUndoBanner(snapshot: NonNullable<NotesDrawer["undoDiscardedTab"]>): void {
    this.clearUndoBanner();
    this.undoDiscardedTab = snapshot;
    this.undoMsgEl.textContent = `Discarded local edits to "${snapshot.displayTitle}".`;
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
    this.undoDiscardedTab = undefined;
    this.undoBanner.hidden = true;
  }

  private async undoLastDelete(): Promise<void> {
    this.dictation?.reset();
    if (this.undoDiscardedTab) {
      const snap = this.undoDiscardedTab;
      // Suspend Undo expiration IMMEDIATELY upon acceptance so an async
      // flushActiveSave() can never let the 10s timer silently cancel Undo.
      if (this.undoTimer !== undefined) {
        clearTimeout(this.undoTimer);
        this.undoTimer = undefined;
      }
      // Invalidate any pending library open / hydration and flush outgoing draft
      // BEFORE mutating tabs so slow opens can never steal focus or typing.
      const undoGen = ++this.hydrationGen;
      this.hydrating = false;
      const interactionAtStart = ++this.userInteractionSeq;
      const scopeAtStart = this.currentScope;
      this.flushPendingDraftBackup();
      await this.flushActiveSave();
      if (
        this.disposed
        || this.hydrationGen !== undoGen
        || this.userInteractionSeq !== interactionAtStart
        || this.currentScope !== scopeAtStart
        || this.undoDiscardedTab !== snap
      ) {
        if (!this.disposed && this.undoDiscardedTab === snap && this.undoTimer === undefined) {
          this.undoTimer = setTimeout(() => { this.clearUndoBanner(); }, UNDO_BANNER_MS);
        }
        return;
      }
      // Keep the snapshot intact (and reschedule expiration) if the 12-tab limit refuses restoration.
      if (!this.makeRoomForNewTab()) {
        this.undoTimer = setTimeout(() => { this.clearUndoBanner(); }, UNDO_BANNER_MS);
        return;
      }

      const origKey = tabKey(snap.realm, snap.name);
      const existingTab = this.tabs.find((t) => t.key === origKey);
      const existingBackup = this.readDraftBackup(origKey);
      const origOccupied = Boolean(existingTab) || Boolean(existingBackup && existingBackup.content !== snap.content);

      let restored: TabState;
      if (origOccupied) {
        // Original note was reopened/recreated independently — restore discarded
        // edits into a brand-new local draft tab so live edits are NEVER clobbered!
        const freshName = generateNoteFilename(new Date(), this.workspaceContextLabel);
        const freshKey = tabKey(snap.realm, freshName);
        const derived = deriveClientTitle(freshName, snap.content);
        restored = {
          key: freshKey,
          realm: snap.realm,
          name: freshName,
          path: "",
          title: snap.title,
          derivedTitle: derived,
          displayTitle: snap.title || derived,
          sha256: "",
          etag: "",
          persisted: false,
          deletedRemotely: false,
          content: snap.content,
          lastSavedContent: "",
          lastLocalEditAt: ++this.editClock,
          editRev: 0,
          ackGen: 0,
          uncertainGen: 0,
          conflictEpoch: 0,
          dirty: true,
          saving: false,
          locked: false,
          unackedWrites: [],
        };
      } else {
        const derived = deriveClientTitle(snap.name, snap.content);
        restored = {
          key: origKey,
          realm: snap.realm,
          name: snap.name,
          path: "",
          title: snap.title,
          derivedTitle: derived,
          displayTitle: snap.title || derived,
          sha256: snap.baseSha,
          etag: snap.baseSha,
          persisted: true,
          deletedRemotely: true,
          content: snap.content,
          lastSavedContent: "",
          lastLocalEditAt: ++this.editClock,
          editRev: 0,
          ackGen: 0,
          uncertainGen: 0,
          conflictEpoch: 0,
          dirty: true,
          saving: false,
          locked: false,
          unackedWrites: [],
        };
      }
      this.clearUndoBanner();
      this.cancelRename();
      this.tabs.push(restored);
      this.activeTabKey = restored.key;
      if (this.options.realms.includes(restored.realm)) {
        this.activeRealm = restored.realm;
        this.allRealmSelect.value = restored.realm;
      }
      this.writeDraftBackupForTab(restored, snap.content, restored.persisted ? snap.baseSha : "");
      this.viewMode = "note";
      this.persistScopeTabs();
      this.renderTabs();
      this.renderActiveTab();
      this.setStatus(origOccupied ? "Restored local edits as new draft" : "Restored local edits");
      this.focusNoteAfterPick();
      return;
    }
    const pending = this.undoTrash;
    if (!pending) return;
    const undoGen = this.hydrationGen;
    const interactionAtStart = ++this.userInteractionSeq;
    const scopeAtStart = this.currentScope;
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
        if (this.undoTrash === pending) {
          this.clearUndoBanner();
        }
        const restoredKey = tabKey(pending.realm, res.doc.name);
        if (
          this.hydrationGen === undoGen
          && this.userInteractionSeq === interactionAtStart
          && this.currentScope === scopeAtStart
        ) {
          await this.openExistingNote(pending.realm, res.doc.name);
          if (!this.disposed && this.viewMode === "note" && this.activeTabKey === restoredKey) {
            this.setStatus("Restored note");
          } else if (!this.disposed) {
            this.options.onToast?.(`Restored "${pending.title}" (available in All notes).`);
          }
        } else {
          // Newer user interaction occurred while restore was in flight: keep
          // the server restoration without stealing focus or redirecting typing.
          if (this.viewMode === "library") {
            void this.refreshAllList();
          }
          this.options.onToast?.(`Restored "${pending.title}" (available in All notes).`);
        }
      } else {
        this.options.onToast?.("Could not restore deleted note.");
        if (this.undoTrash === pending) {
          this.undoTimer = setTimeout(() => this.clearUndoBanner(), UNDO_BANNER_MS);
        }
      }
    } catch {
      if (!this.disposed) {
        this.options.onToast?.("Could not restore deleted note (offline — retry Undo).");
        if (this.undoTrash === pending) {
          this.undoTimer = setTimeout(() => this.clearUndoBanner(), UNDO_BANNER_MS);
        }
      }
    }
  }

  // --- Send to terminal Composer (realm-checked & incarnation-revalidated) ---

  private resolveDefaultSendTargetId(): string | undefined {
    const bridge = this.options.composerBridge;
    if (!bridge) return undefined;
    const targets = bridge.listTargets();
    if (this.activeSendTargetId && targets.some((t) => t.id === this.activeSendTargetId)) {
      return this.activeSendTargetId;
    }
    const defaultId = bridge.getDefaultTargetId?.();
    if (defaultId && targets.some((t) => t.id === defaultId)) return defaultId;
    return targets[0]?.id;
  }

  private async sendPathToTerminal(targetId?: string): Promise<void> {
    if (this.viewMode !== "note") return;
    const tab = this.activeTab();
    if (!tab) return;
    const bridge = this.options.composerBridge;
    // Preserve an explicitly selected/captured destination ID strictly: if that
    // terminal slept or disappeared while Send was open, reject rather than
    // silently falling back to another pane.
    const explicitTargetId = targetId ?? this.activeSendTargetId;
    const capturedTargetId = explicitTargetId !== undefined ? explicitTargetId : this.resolveDefaultSendTargetId();
    this.closePopovers();
    if (bridge && capturedTargetId && !bridge.listTargets().some((t) => t.id === capturedTargetId)) {
      this.options.onToast?.("Target terminal changed or is unavailable.");
      return;
    }
    const saved = await this.flushActiveSave(true);
    if (this.disposed) return;
    if (!saved || !tab.path) {
      this.options.onToast?.("Save the note before sending its path.");
      return;
    }
    if (!bridge) {
      await this.copyActivePath();
      return;
    }
    const targets = bridge.listTargets();
    const target = capturedTargetId ? targets.find((t) => t.id === capturedTargetId) : undefined;
    if (!target) {
      this.options.onToast?.(capturedTargetId ? "Target terminal changed or is unavailable." : "No controllable terminal available.");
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
    const outcome = bridge.insertIntoComposer(tab.path, target.id, { placement: "inline" });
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
    if (this.viewMode !== "note") return;
    const tab = this.activeTab();
    if (!tab) return;
    const bridge = this.options.composerBridge;
    const explicitTargetId = targetId ?? this.activeSendTargetId;
    const capturedTargetId = explicitTargetId !== undefined ? explicitTargetId : this.resolveDefaultSendTargetId();
    this.closePopovers();
    const rawText = this.notesDirForTab(tab)
      ? rewriteNoteAssetLinksToAbsolute(tab.content, this.notesDirForTab(tab)!)
      : tab.content;
    if (utf8ByteLength(rawText) > NOTE_INSERT_TEXT_MAX_BYTES) {
      this.options.onToast?.("Note exceeds 256 KiB text insert cap — use Insert path instead.");
      return;
    }
    if (!bridge) {
      this.options.onToast?.("No controllable terminal available.");
      return;
    }
    const targets = bridge.listTargets();
    const target = capturedTargetId ? targets.find((t) => t.id === capturedTargetId) : undefined;
    if (!target) {
      this.options.onToast?.(capturedTargetId ? "Target terminal changed or is unavailable." : "No controllable terminal available.");
      return;
    }
    const outcome = bridge.insertIntoComposer(rawText, target.id);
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
    if (this.viewMode !== "note") return;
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

  // --- Library view, popovers & menus ---

  private focusNoteAfterPick(): void {
    if (!this.isSurfaceOpen() || this.viewMode !== "note") return;
    if (this.isNarrowOrCoarseViewport()) {
      this.rootEl.focus({ preventScroll: true });
      return;
    }
    if (this.mode === "edit" && !this.editorEl.hidden) {
      this.editorEl.focus({ preventScroll: true });
    } else if (!this.previewEl.hidden) {
      this.previewEl.focus({ preventScroll: true });
    } else {
      this.rootEl.focus({ preventScroll: true });
    }
  }

  private focusLibrarySurface(): void {
    if (!this.isSurfaceOpen() || this.viewMode !== "library") return;
    if (this.isNarrowOrCoarseViewport()) {
      this.libraryViewEl.focus({ preventScroll: true });
    } else {
      this.allSearchInput.focus({ preventScroll: true });
    }
  }

  private async toggleLibraryView(): Promise<void> {
    this.closePopovers();
    this.userInteractionSeq += 1;
    this.pageNotFoundMessage = undefined;
    if (this.viewMode === "library" && this.activeTab()) {
      this.hydrationGen += 1;
      this.viewMode = "note";
      this.renderActiveTab();
      this.focusNoteAfterPick();
      return;
    }
    this.cancelRename();
    this.viewMode = "library";
    this.allSearchInput.value = "";
    this.renderActiveTab();
    this.focusLibrarySurface();
    await this.refreshAllList();
  }

  private async togglePopover(which: "send" | "overflow"): Promise<void> {
    if (this.openPopover === which) {
      this.closePopovers();
      return;
    }
    this.closePopovers();
    this.openPopover = which;
    if (which === "send") {
      this.dictation?.clearNotice();
      this.activeSendTargetId = undefined;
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
    if (this.viewMode === "note" && this.mode === "edit" && !this.editorEl.hidden) {
      this.editorEl.focus({ preventScroll: true });
    } else if (this.viewMode === "note" && !this.previewEl.hidden) {
      this.previewEl.focus({ preventScroll: true });
    } else {
      this.closeBtn.focus({ preventScroll: true });
    }
  }

  private closePopovers(restoreFocus = false): void {
    const prev = this.openPopover;
    const active = this.doc.activeElement;
    const focusWasInside = active instanceof Node && (
      this.sendPopover.contains(active)
      || this.overflowPopover.contains(active)
    );
    this.openPopover = "none";
    if (prev === "send") this.activeSendTargetId = undefined;
    this.sendPopover.hidden = true;
    this.overflowPopover.hidden = true;
    this.sendBtn.setAttribute("aria-expanded", "false");
    this.overflowBtn.setAttribute("aria-expanded", "false");
    if ((restoreFocus || focusWasInside) && prev !== "none") {
      const trigger = prev === "send" ? this.sendBtn : this.overflowBtn;
      trigger.focus({ preventScroll: true });
    }
  }

  private handleDrawerEscape(): boolean {
    if (this.dictation?.consumeEscape()) return true;
    if (this.openPopover !== "none") {
      this.closePopovers(true);
      return true;
    }
    if (this.renamingKey !== undefined) {
      this.cancelRename(true);
      return true;
    }
    if (this.viewMode === "library" && this.activeTab()) {
      this.hydrationGen += 1;
      this.userInteractionSeq += 1;
      this.viewMode = "note";
      this.renderActiveTab();
      this.focusNoteAfterPick();
      return true;
    }
    return false;
  }

  private async refreshAllList(): Promise<void> {
    const realm = this.activeRealm || this.options.realms[0] || "";
    if (!realm) return;
    const seq = ++this.libraryReqSeq;
    if (!this.libraryCache.has(realm)) {
      this.libraryState.set(realm, "loading");
      this.syncAllButtonLabel();
      if (this.viewMode === "library") {
        this.renderAllList();
        this.updateLibraryFooter();
      }
    }
    try {
      const res = await listNotes(realm, { fetch: this.fetcher });
      if (this.disposed || seq !== this.libraryReqSeq || this.activeRealm !== realm) return;
      if (res.ok) {
        if (res.data.notes_dir) {
          this.realmNotesDir.set(realm, res.data.notes_dir);
        }
        this.libraryCache.set(realm, [...res.data.items]);
        this.libraryState.set(realm, "loaded");
      } else {
        this.libraryState.set(realm, "error");
      }
      this.syncAllButtonLabel();
      this.renderAllList();
      if (this.viewMode === "library") {
        this.updateLibraryFooter();
      }
    } catch {
      if (!this.disposed && seq === this.libraryReqSeq && this.activeRealm === realm) {
        this.libraryState.set(realm, "error");
        this.syncAllButtonLabel();
        this.renderAllList();
        if (this.viewMode === "library") {
          this.updateLibraryFooter();
        }
      }
    }
  }

  private syncAllButtonLabel(): void {
    const realm = this.activeRealm || this.options.realms[0] || "";
    const state = this.libraryState.get(realm);
    const items = this.libraryCache.get(realm);
    const count = state === "loaded" && items ? items.length : undefined;
    this.allBtn.textContent = count !== undefined && count > 0 ? `All (${count})` : "All";
    this.allBtn.setAttribute("aria-pressed", String(this.viewMode === "library"));
    this.libraryCountEl.textContent = count !== undefined ? `${count}` : "";
    this.libraryCountEl.hidden = count === undefined;
  }

  private updateLibraryFooter(): void {
    const realm = this.activeRealm || this.options.realms[0] || "";
    const dir = this.realmNotesDir.get(realm);
    this.pathEl.textContent = dir || (realm ? `Notes (${realm})` : "");
    const state = this.libraryState.get(realm);
    const items = this.libraryCache.get(realm) ?? [];
    if (state === "error") {
      this.setStatus("Could not load notes");
    } else if (state === "loaded") {
      const n = items.length;
      this.setStatus(n === 1 ? "1 note" : `${n} notes`);
    } else {
      this.setStatus("Loading\u2026");
    }
  }

  private collectLocalOnlyDrafts(
    realm: string,
    serverItemNames?: ReadonlySet<string>,
  ): Array<Readonly<{ key: string; realm: string; name: string; title: string; isOpen: boolean; kind: "draft" | "deleted" }>> {
    const out: Array<Readonly<{ key: string; realm: string; name: string; title: string; isOpen: boolean; kind: "draft" | "deleted" }>> = [];
    const seen = new Set<string>();
    for (const tab of this.tabs) {
      if (tab.realm !== realm) continue;
      // Always claim every open tab key first so an open persisted/saving tab
      // can never appear as a stale "Deleted elsewhere" duplicate in Library.
      seen.add(tab.key);
      if (tab.deletedRemotely) {
        out.push(Object.freeze({
          key: tab.key,
          realm: tab.realm,
          name: tab.name,
          title: tab.displayTitle || deriveClientTitle(tab.name, tab.content),
          isOpen: true,
          kind: "deleted",
        }));
        continue;
      }
      if (tab.persisted) continue;
      if (!tab.dirty && tab.content.trim() === "") continue;
      out.push(Object.freeze({
        key: tab.key,
        realm: tab.realm,
        name: tab.name,
        title: tab.displayTitle || deriveClientTitle(tab.name, tab.content),
        isOpen: true,
        kind: "draft",
      }));
    }
    const backups = this.readAllDraftBackups();
    for (const [key, backup] of Object.entries(backups)) {
      if (seen.has(key)) continue;
      const parsed = parseTabKey(key);
      if (!parsed || parsed.realm !== realm) continue;
      if (backup.baseSha === "") {
        seen.add(key);
        out.push(Object.freeze({
          key,
          realm: parsed.realm,
          name: parsed.name,
          title: deriveClientTitle(parsed.name, backup.content),
          isOpen: false,
          kind: "draft",
        }));
      } else if (serverItemNames && !serverItemNames.has(parsed.name)) {
        seen.add(key);
        out.push(Object.freeze({
          key,
          realm: parsed.realm,
          name: parsed.name,
          title: deriveClientTitle(parsed.name, backup.content),
          isOpen: false,
          kind: "deleted",
        }));
      }
    }
    return out;
  }

  private renderAllList(): void {
    const q = this.allSearchInput.value.trim().toLowerCase();
    const realm = this.activeRealm || this.options.realms[0] || "";
    const activeWsSlug = this.workspaceContextLabel ? sanitizeNotePrefix(this.workspaceContextLabel) : undefined;
    const state = this.libraryState.get(realm) ?? "idle";
    const items = this.libraryCache.get(realm) ?? [];
    const serverNames = state === "loaded" ? new Set(items.map((item) => item.name)) : undefined;
    const localDrafts = this.collectLocalOnlyDrafts(realm, serverNames).filter((d) =>
      !q || d.title.toLowerCase().includes(q) || d.name.toLowerCase().includes(q),
    );
    const filtered = q
      ? items.filter((item) => item.display_title.toLowerCase().includes(q) || item.name.toLowerCase().includes(q))
      : items;
    const openKeys = new Set(this.tabs.map((t) => t.key));
    this.allListEl.replaceChildren();

    if (localDrafts.length > 0) {
      const draftHead = this.doc.createElement("div");
      draftHead.className = "persea-notes__list-section";
      draftHead.textContent = "Local drafts (this device)";
      this.allListEl.append(draftHead);
      for (const draft of localDrafts) {
        const btn = this.doc.createElement("button");
        btn.type = "button";
        btn.className = "persea-notes__list-item persea-notes__list-item--draft";
        if (draft.isOpen) btn.dataset.openTab = "true";
        const titleSpan = this.doc.createElement("span");
        titleSpan.className = "persea-notes__list-title";
        titleSpan.textContent = draft.title;
        const metaWrap = this.doc.createElement("span");
        metaWrap.className = "persea-notes__list-meta-group";
        const badge = this.doc.createElement("span");
        badge.className = "persea-notes__list-badge persea-notes__list-badge--draft";
        badge.textContent = draft.kind === "deleted" ? "Deleted elsewhere" : "Local draft";
        metaWrap.append(badge);
        btn.append(titleSpan, metaWrap);
        btn.title = draft.kind === "deleted"
          ? `${draft.name} (deleted on server — click to recover local edits)`
          : `${draft.name} (not yet saved to server)`;
        btn.addEventListener("click", () => {
          if (draft.isOpen) {
            void this.selectTab(draft.key);
          } else {
            void this.openExistingNote(draft.realm, draft.name);
          }
        });
        this.allListEl.append(btn);
      }
      if (filtered.length > 0) {
        const savedHead = this.doc.createElement("div");
        savedHead.className = "persea-notes__list-section";
        savedHead.textContent = "Saved on server";
        this.allListEl.append(savedHead);
      }
    }

    if (state === "error") {
      const errWrap = this.doc.createElement("div");
      errWrap.className = "persea-notes__empty persea-notes__list-error";
      const errMsg = this.doc.createElement("span");
      errMsg.textContent = items.length > 0
        ? "Could not refresh notes — showing cached list."
        : "Could not load notes.";
      const retryBtn = this.makeBtn("Retry", "Retry loading notes", "persea-notes__btn persea-notes__retry-btn");
      retryBtn.addEventListener("click", () => {
        this.focusLibrarySurface();
        void this.refreshAllList();
      });
      errWrap.append(errMsg, retryBtn);
      this.allListEl.append(errWrap);
      if (items.length === 0) return;
    }

    if ((state === "loading" || state === "idle") && items.length === 0 && localDrafts.length === 0) {
      const loading = this.doc.createElement("div");
      loading.className = "persea-notes__empty";
      loading.textContent = "Loading notes\u2026";
      this.allListEl.append(loading);
      return;
    }

    if (filtered.length === 0 && localDrafts.length === 0) {
      const empty = this.doc.createElement("div");
      empty.className = "persea-notes__empty";
      empty.textContent = q ? "No matching notes." : "No notes saved yet in this realm.";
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
      const metaWrap = this.doc.createElement("span");
      metaWrap.className = "persea-notes__list-meta-group";
      const origin = extractNoteOriginPrefix(item.name);
      if (origin) {
        const originBadge = this.doc.createElement("span");
        originBadge.className = "persea-notes__list-badge";
        if (activeWsSlug && activeWsSlug !== "note" && origin === activeWsSlug) {
          originBadge.dataset.currentWorkspace = "true";
        }
        originBadge.textContent = origin;
        metaWrap.append(originBadge);
      }
      const metaSpan = this.doc.createElement("span");
      metaSpan.className = "persea-notes__list-meta";
      metaSpan.textContent = formatRelativeTime(item.mtime_ms);
      metaWrap.append(metaSpan);
      btn.append(titleSpan, metaWrap);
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
    if (this.activeSendTargetId && !targets.some((t) => t.id === this.activeSendTargetId)) {
      this.activeSendTargetId = undefined;
    }
    const selectedId = this.resolveDefaultSendTargetId();

    const primarySection = this.doc.createElement("div");
    primarySection.className = "persea-notes__menu-section";
    const insertPathBtn = this.makeBtn("Insert path into Composer", "Save and insert note path into terminal Composer", "persea-notes__btn persea-notes__menu-action persea-notes__btn--primary");
    insertPathBtn.disabled = !tab || !bridge || targets.length === 0;
    insertPathBtn.addEventListener("click", () => { void this.sendPathToTerminal(selectedId); });

    const insertTextBtn = this.makeBtn("Insert text into Composer", "Insert Markdown text into terminal Composer", "persea-notes__btn persea-notes__menu-action");
    insertTextBtn.disabled = !tab || !bridge || targets.length === 0;
    insertTextBtn.addEventListener("click", () => { void this.sendTextToTerminal(selectedId); });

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
        btn.setAttribute("aria-pressed", String(target.id === selectedId));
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
    const tab = this.viewMode === "note" ? this.activeTab() : undefined;
    const compactHeader = (this.win.innerWidth || 1280) <= 520;

    // Note actions
    const actionsSection = this.doc.createElement("div");
    actionsSection.className = "persea-notes__menu-section";
    if (compactHeader) {
      const previewToggleBtn = this.makeBtn(
        this.mode === "edit" ? "Preview Markdown" : "Edit Markdown",
        "Toggle Edit / Preview",
        "persea-notes__btn persea-notes__menu-action",
      );
      previewToggleBtn.dataset.menuKey = "preview-toggle";
      previewToggleBtn.disabled = !tab;
      previewToggleBtn.addEventListener("click", () => {
        this.closePopovers();
        this.setMode(this.mode === "edit" ? "preview" : "edit");
      });
      actionsSection.append(previewToggleBtn);
      if (this.options.composerBridge) {
        const sendMenuBtn = this.makeBtn(
          "Send to terminal\u2026",
          "Send note path or text to terminal Composer",
          "persea-notes__btn persea-notes__menu-action",
        );
        sendMenuBtn.dataset.menuKey = "open-send";
        sendMenuBtn.disabled = !tab;
        sendMenuBtn.addEventListener("click", () => {
          void this.togglePopover("send");
        });
        actionsSection.append(sendMenuBtn);
      }
    }
    if (!this.options.composerBridge) {
      const copyPathBtn = this.makeBtn("Copy path", "Copy absolute path to clipboard", "persea-notes__btn persea-notes__menu-action");
      copyPathBtn.dataset.menuKey = "copy-path";
      copyPathBtn.disabled = !tab;
      copyPathBtn.addEventListener("click", () => {
        this.closePopovers(true);
        void this.copyActivePath();
      });
      actionsSection.append(copyPathBtn);
    }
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
    if (this.imageMaxBytes > 0) {
      const attachBtn = this.makeBtn("Attach image…", "Attach a PNG, JPEG, GIF, or WebP image", "persea-notes__btn persea-notes__menu-action persea-notes__attach-image");
      attachBtn.dataset.menuKey = "attach-image";
      attachBtn.disabled = !tab;
      attachBtn.addEventListener("click", () => {
        if (!tab) return;
        // Call input.click() synchronously inside the click handler (before any
        // await) so iOS Safari / WebKit accepts the user gesture.
        this.closePopovers();
        this.imageInputEl.click();
      });
      actionsSection.append(attachBtn);
    }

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

    // Danger zone: Delete
    const dangerSection = this.doc.createElement("div");
    dangerSection.className = "persea-notes__menu-section";
    const deleteBtn = this.makeBtn("Delete note", "Move note to trash (10s Undo)", "persea-notes__btn persea-notes__menu-action persea-notes__btn--danger");
    deleteBtn.dataset.menuKey = "delete";
    deleteBtn.disabled = !tab;
    deleteBtn.addEventListener("click", () => { void this.deleteActiveNote(); });
    dangerSection.append(deleteBtn);

    if (this.drawer) {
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
        pctBtn.addEventListener("click", () => this.drawer?.setWidthPct(pct, true));
        dockRow.append(pctBtn);
      }
      dockSection.append(dockLabel, dockRow);
      this.overflowPopover.append(actionsSection, fontSection, dockSection, dangerSection);
    } else {
      this.overflowPopover.append(actionsSection, fontSection, dangerSection);
    }
    if (hadFocus || focusKey) {
      const match = activeMenuKey
        ? Array.from(this.overflowPopover.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.dataset.menuKey === activeMenuKey)
        : undefined;
      (match ?? this.overflowPopover.querySelector<HTMLButtonElement>("button:not(:disabled)"))?.focus({ preventScroll: true });
    }
  }

  private syncFlipButton(prefs: DrawerPrefs): void {
    if (!this.flipBtn) return;
    const opposite: DrawerSide = prefs.side === "right" ? "left" : "right";
    const label = `Dock notes on ${opposite} side`;
    this.flipBtn.title = label;
    this.flipBtn.setAttribute("aria-label", label);
  }

  private syncOverflowGeometry(prefs: DrawerPrefs): void {
    this.syncFlipButton(prefs);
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

      if (tab.dirty || Boolean(tab.conflictRemote) || Boolean(tab.deletedRemotely) || tab.unackedWrites.length > 0 || Boolean(tab.pendingKeepalive)) {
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
    const activeWrap = this.tabsWrapEl.querySelector<HTMLElement>('.persea-notes__tab[data-active="true"]');
    activeWrap?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
  }

  private clearPreviewEnhancements(): void {
    this.previewAbort?.abort();
    this.previewAbort = undefined;
    this.mermaidHandle.client.cleanupContainer(this.previewEl);
    this.mathHandle.client.cleanupContainer(this.previewEl);
  }

  private renderActiveTab(): void {
    this.renderNoteSurface();
    if (this.editorEl.hidden) this.options.insertEditors?.release(this.insertEditor);
  }

  private renderNoteSurface(): void {
    const tab = this.activeTab();
    const showLibrary = !this.hydrating && (this.viewMode === "library" || !tab);
    if (this.dictation) {
      const editable = !showLibrary && !this.hydrating && this.mode === "edit" ? tab : undefined;
      if (this.dictationTab !== editable) this.dictation.reset();
      this.dictationTab = editable;
      this.dictation.mic.hidden = !editable;
    }
    this.rootEl.dataset.viewMode = showLibrary ? "library" : "note";
    this.previewBtn.disabled = showLibrary || !tab;
    this.sendBtn.disabled = showLibrary || !tab;
    this.syncAllButtonLabel();
    if (this.hydrating) {
      this.clearPreviewEnhancements();
      this.libraryViewEl.hidden = true;
      this.editorEl.hidden = true;
      this.previewEl.hidden = true;
      this.emptyEl.hidden = false;
      this.emptyEl.textContent = "Loading notes\u2026";
      this.pathEl.textContent = "";
      this.setStatus("Loading\u2026");
      this.renderBanners();
      return;
    }
    if (this.isPageMode && !tab && this.pageNotFoundMessage) {
      this.clearPreviewEnhancements();
      this.libraryViewEl.hidden = true;
      this.editorEl.hidden = true;
      this.previewEl.hidden = true;
      this.emptyEl.hidden = false;
      this.emptyEl.textContent = this.pageNotFoundMessage;
      this.pathEl.textContent = "";
      this.setStatus(this.pageNotFoundMessage);
      this.renderBanners();
      return;
    }
    if (showLibrary) {
      this.viewMode = "library";
      this.syncAllButtonLabel();
      this.clearPreviewEnhancements();
      this.editorEl.hidden = true;
      this.previewEl.hidden = true;
      this.emptyEl.hidden = true;
      this.libraryViewEl.hidden = false;
      this.renderAllList();
      this.updateLibraryFooter();
      this.renderBanners();
      this.notifyActiveNoteChanged(undefined);
      return;
    }
    this.libraryViewEl.hidden = true;
    this.emptyEl.hidden = true;
    this.pathEl.textContent = tab!.path || (tab!.dirty ? "Local draft (not yet saved to server)" : "Local draft (this device) \u2014 saves on edit");
    this.syncNoteFooterStatus(tab!);
    if (this.mode === "edit") {
      this.clearPreviewEnhancements();
      this.previewEl.hidden = true;
      this.editorEl.hidden = false;
      this.syncEditorReadOnly();
      if (this.editorEl.value !== tab!.content) {
        this.editorEl.value = tab!.content;
      }
    } else {
      this.editorEl.hidden = true;
      this.previewEl.hidden = false;
      this.renderPreviewIfVisible();
    }
    this.renderBanners();
    this.notifyActiveNoteChanged(tab);
  }

  private notifyActiveNoteChanged(tab: TabState | undefined): void {
    if (!this.options.onActiveNoteChanged) return;
    const realm = tab?.realm ?? this.activeRealm;
    const range = tab && this.activeLineRange?.key === tab.key ? this.activeLineRange : undefined;
    const sig = tab
      ? `${tab.realm}\0${tab.name}\0${tab.path}\0${tab.displayTitle}\0${range?.line ?? ""}\0${range?.endLine ?? ""}`
      : `lib\0${realm}`;
    if (sig === this.lastReportedActiveNoteKey) return;
    this.lastReportedActiveNoteKey = sig;
    if (!tab) {
      this.options.onActiveNoteChanged(Object.freeze({ realm }));
      return;
    }
    const dir = this.notesDirForTab(tab);
    const path = tab.path || (dir ? `${dir}/${tab.name}` : undefined);
    this.options.onActiveNoteChanged(Object.freeze({
      realm: tab.realm,
      name: tab.name,
      ...(path ? { path } : {}),
      displayTitle: tab.displayTitle,
      ...(range ? { line: range.line, ...(range.endLine !== undefined ? { endLine: range.endLine } : {}) } : {}),
    }));
  }

  private renderPreviewIfVisible(): void {
    if (this.mode !== "preview") return;
    this.clearPreviewEnhancements();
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
    this.previewEl.append(renderSafeMarkdown(tab.content, {
      doc: this.doc,
      onRelativeLink: (href) => this.handlePreviewLink(tab, href),
      resolveImageSrc: (rawSrc) => this.resolvePreviewImageSrc(tab, rawSrc),
    }));
    const abort = new AbortController();
    this.previewAbort = abort;
    this.mermaidHandle.client.enhanceContainer(this.previewEl, { signal: abort.signal });
    this.mathHandle.client.enhanceContainer(this.previewEl, { signal: abort.signal, fitInline: true });
    this.options.onPreviewRendered?.(this.previewEl);
  }

  private renderBanners(): void {
    const tab = this.viewMode === "note" ? this.activeTab() : undefined;
    this.conflictBanner.hidden = !tab?.conflictRemote;
    this.recoveryBanner.hidden = !tab?.recoveredDraft;
    this.deletedBanner.hidden = !tab?.deletedRemotely;
  }

  private syncNoteFooterStatus(tab: TabState): void {
    if (tab.deletedRemotely) {
      this.setStatus("Deleted elsewhere — choose Keep as new note");
    } else if (tab.conflictRemote) {
      this.setStatus("Conflict — choose Keep both or Overwrite");
    } else if (tab.saving) {
      this.setStatus("Saving…");
    } else if (tab.dirty || tab.unackedWrites.length > 0 || Boolean(tab.pendingKeepalive)) {
      this.setStatus("Unsaved");
    } else {
      this.setStatus(tab.persisted ? "Saved" : "New draft");
    }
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

  private syncDynamicStyles(): void {
    const measureDecl = this.measureWidthPx !== undefined ? ` --notes-measure-width: ${this.measureWidthPx}px;` : "";
    this.fontStyleEl.textContent = `.persea-notes[data-notes-id="${this.notesId}"] { --notes-editor-size: ${this.editorPrefs.fontSizePx}px;${measureDecl} }`;
  }

  private applyEditorPrefs(): void {
    this.editorEl.dataset.font = this.editorPrefs.font;
    this.editorEl.dataset.wrap = String(this.editorPrefs.wrap);
    const prose = this.editorPrefs.font === "prose";
    this.editorEl.spellcheck = prose;
    this.editorEl.setAttribute("autocorrect", prose ? "on" : "off");
    this.editorEl.setAttribute("autocapitalize", prose ? "sentences" : "off");
    this.syncDynamicStyles();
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

  private migrateLegacyScopesToShared(): void {
    const all = this.readAllScopeTabs();
    if (SHARED_NOTES_SCOPE in all) return;
    const legacyKeys = Object.keys(all);
    if (legacyKeys.length === 0) return;
    const drafts = this.readAllDraftBackups();
    const ordered: string[] = [];
    const seen = new Set<string>();
    const addKey = (k: string): void => {
      if (seen.has(k) || ordered.length >= MAX_TABS_PER_SCOPE) return;
      const parsed = parseTabKey(k);
      if (!parsed || !this.options.realms.includes(parsed.realm)) return;
      seen.add(k);
      ordered.push(k);
    };
    // Prioritize notes with local unsaved backups first, then previously active tabs, then remaining tabs.
    for (const scope of legacyKeys) {
      for (const k of all[scope]!.open) {
        if (k in drafts) addKey(k);
      }
    }
    let chosenActive: string | undefined;
    for (const scope of legacyKeys) {
      const act = all[scope]!.active;
      if (act) {
        addKey(act);
        if (!chosenActive && seen.has(act)) chosenActive = act;
      }
    }
    for (const scope of legacyKeys) {
      for (const k of all[scope]!.open) {
        addKey(k);
      }
    }
    const next: Record<string, ScopeTabsRecord> = {};
    next[SHARED_NOTES_SCOPE] = Object.freeze({
      open: ordered,
      ...(chosenActive ? { active: chosenActive } : ordered[0] ? { active: ordered[0] } : {}),
    });
    this.writeAllScopeTabs(next);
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
    if (this.isPageMode) return;
    const all = this.readAllScopeTabs();
    // Retain persisted tabs AND unsaved dirty drafts (so offline new notes survive reload).
    const keptKeys = this.tabs.filter((t) => t.persisted || t.dirty).map((t) => t.key);
    let merged = keptKeys;
    // Preserve unhydrated saved tabs AND any saved tabs whose background fetch
    // hit a transient error (503 / offline) so temporary failures never drop
    // previously open tabs from localStorage.
    if (!this.scopeHydrated || this.unresolvedSavedTabs.size > 0) {
      const preserved = this.scopeHydrated
        ? Array.from(this.unresolvedSavedTabs)
        : (all[this.currentScope]?.open ?? []);
      const filteredPreserved = preserved.filter((k) => !this.closedBeforeHydration.has(k));
      const combined: string[] = [];
      const seen = new Set<string>();
      for (const k of [...filteredPreserved, ...keptKeys]) {
        if (!seen.has(k)) {
          seen.add(k);
          combined.push(k);
        }
      }
      merged = combined.slice(-MAX_TABS_PER_SCOPE);
    }
    all[this.currentScope] = Object.freeze({
      open: merged,
      ...(this.activeTabKey && merged.includes(this.activeTabKey) ? { active: this.activeTabKey } : {}),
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

  private scheduleDraftBackupForTab(tab: TabState): void {
    if (this.hasParkedTabForKey(tab)) {
      const existing = this.readDraftBackup(tab.key);
      if (
        existing
        && existing.content !== tab.content
        && this.isContentOwnedByNewerParkedSibling(tab, existing.content)
      ) {
        return;
      }
    }
    tab.lastQueuedBackupContent = tab.content;
    this.scheduleDraftBackup(tab.key, tab.content, tab.sha256, tab);
  }

  private scheduleDraftBackup(key: string, content: string, baseSha: string, ownerTab?: TabState): void {
    this.pendingBackup = Object.freeze({ key, content, baseSha, ...(ownerTab ? { ownerTab } : {}) });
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
      if (pending.ownerTab) {
        this.writeDraftBackupForTab(pending.ownerTab, pending.content, pending.baseSha);
      } else {
        this.writeDraftBackup(pending.key, pending.content, pending.baseSha);
      }
    }
  }

  /**
   * Writes a localStorage backup for `tab` ONLY when `tab` owns `tab.key`:
   * - Never overwrites a live tab's backup or timer from a detached tab;
   * - Never overwrites a NEWER parked dirty/conflicted workspace tab's backup;
   * - Records `tab.lastPersistedBackupContent` separately from queued edits so
   *   multi-edit clean reverts remove BOTH the queued timer AND this tab's own
   *   preceding persisted draft without touching another workspace's backup.
   */
  private writeDraftBackupForTab(tab: TabState, content = tab.content, baseSha = tab.sha256): boolean {
    if (tab.discarded) return false;
    if (!this.tabs.includes(tab)) {
      if (this.tabs.some((t) => t.key === tab.key)) return false;
      if (this.pendingBackup?.key === tab.key) return false;
      if (this.readDraftBackup(tab.key)) return false;
    } else if (this.hasParkedTabForKey(tab)) {
      const existing = this.readDraftBackup(tab.key);
      if (
        existing
        && existing.content !== content
        && this.isContentOwnedByNewerParkedSibling(tab, existing.content)
      ) {
        return false;
      }
    }
    const ok = this.writeDraftBackup(tab.key, content, baseSha);
    if (ok) {
      tab.lastPersistedBackupContent = content;
      tab.lastQueuedBackupContent = undefined;
    }
    return ok;
  }

  private fitsDraftBackup(key: string, bytes: number): boolean {
    return bytes + key.length + 128 <= MAX_DRAFTS_STORAGE_BYTES;
  }

  private writeDraftBackup(key: string, content: string, baseSha: string): boolean {
    // Check storage ceiling BEFORE cancelling any queued backup timer so a
    // rejected >256 KiB write can never clear a valid smaller pending backup.
    if (!this.fitsDraftBackup(key, utf8ByteLength(content))) {
      return false;
    }
    // Supersede any queued debounced backup for this key so a stale 250ms timer
    // can never overwrite a newer authoritative backup (e.g. post-merge).
    if (this.pendingBackup?.key === key) {
      this.pendingBackup = undefined;
      if (this.backupTimer !== undefined) {
        clearTimeout(this.backupTimer);
        this.backupTimer = undefined;
      }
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

  private hasParkedTabForKey(tab: TabState): boolean {
    for (const map of this.parkedScopeTabs.values()) {
      const p = map.get(tab.key);
      if (p && p !== tab && this.isTabPendingOrDirty(p)) return true;
    }
    return false;
  }

  private isKeyContentOwnedByParkedTab(key: string, content: string): boolean {
    for (const map of this.parkedScopeTabs.values()) {
      const p = map.get(key);
      if (
        p
        && this.isTabPendingOrDirty(p)
        && (
          p.content === content
          || p.lastPersistedBackupContent === content
          || p.lastQueuedBackupContent === content
        )
      ) {
        return true;
      }
    }
    return false;
  }

  private isContentOwnedByParkedSibling(tab: TabState, content: string): boolean {
    for (const map of this.parkedScopeTabs.values()) {
      const p = map.get(tab.key);
      if (
        p
        && p !== tab
        && this.isTabPendingOrDirty(p)
        && (
          p.content === content
          || p.lastPersistedBackupContent === content
          || p.lastQueuedBackupContent === content
        )
      ) {
        return true;
      }
    }
    return false;
  }

  private isContentOwnedByNewerParkedSibling(tab: TabState, content: string): boolean {
    for (const map of this.parkedScopeTabs.values()) {
      const p = map.get(tab.key);
      if (
        p
        && p !== tab
        && this.isTabPendingOrDirty(p)
        && p.lastLocalEditAt > tab.lastLocalEditAt
        && (
          p.content === content
          || p.lastPersistedBackupContent === content
          || p.lastQueuedBackupContent === content
        )
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * Deletes the shared localStorage draft backup ONLY if `tab` owns it:
   * - Never deletes another workspace's parked dirty draft or pending timer;
   * - When `requireContentMatch` is set (reconciliation / superseded / revert
   *   cleanup) or another workspace has a parked dirty tab for the same key,
   *   deletes ONLY when the stored/pending content matches `expectedContent`,
   *   `extraExpectedContent`, `tab.lastPersistedBackupContent`, or
   *   `tab.lastQueuedBackupContent` (and is NOT owned by a parked sibling).
   */
  private deleteDraftBackupIfOwned(
    tab: TabState,
    expectedContent: string,
    opts?: Readonly<{ requireContentMatch?: boolean; extraExpectedContent?: string }>,
  ): void {
    const isLive = this.tabs.includes(tab);
    const matches = (val: string): boolean => {
      if (this.isContentOwnedByParkedSibling(tab, val)) return false;
      if (val === expectedContent) return true;
      if (opts?.extraExpectedContent !== undefined && val === opts.extraExpectedContent) return true;
      if (tab.lastPersistedBackupContent !== undefined && val === tab.lastPersistedBackupContent) return true;
      if (tab.lastQueuedBackupContent !== undefined && val === tab.lastQueuedBackupContent) return true;
      return false;
    };
    if (isLive && !opts?.requireContentMatch && !this.hasParkedTabForKey(tab)) {
      this.deleteDraftBackup(tab.key);
      tab.lastPersistedBackupContent = undefined;
      tab.lastQueuedBackupContent = undefined;
      return;
    }
    if (!isLive) {
      // Never delete a live workspace tab's backup or cancel its queued 250ms
      // backup timer from a detached earlier-workspace completion!
      if (this.tabs.some((t) => t.key === tab.key)) {
        return;
      }
      if (this.pendingBackup?.key === tab.key) {
        return;
      }
    } else if (this.pendingBackup?.key === tab.key) {
      if (matches(this.pendingBackup.content)) {
        this.pendingBackup = undefined;
        tab.lastQueuedBackupContent = undefined;
        if (this.backupTimer !== undefined) {
          clearTimeout(this.backupTimer);
          this.backupTimer = undefined;
        }
      } else {
        return;
      }
    }
    const all = this.readAllDraftBackups();
    const existing = all[tab.key];
    if (existing && matches(existing.content)) {
      delete all[tab.key];
      tab.lastPersistedBackupContent = undefined;
      tab.lastQueuedBackupContent = undefined;
      try {
        this.win.localStorage?.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(all));
      } catch { /* ignore */ }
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
