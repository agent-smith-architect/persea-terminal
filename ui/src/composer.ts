import { normalizeComposedText } from "./dictation_insertion";
export { normalizeComposedText } from "./dictation_insertion";
import type { SpeechCapability } from "./capabilities";
import { DictationBar } from "./dictation_bar";
import { clipboardIcon } from "./clipboard_icons";
import {
  ATTACHMENT_LIMIT_REASON,
  ImageStagingError,
  MAX_COMPOSER_ATTACHMENTS,
  PASTED_IMAGE_REFUSAL_COPY,
  attachmentDisplayLabel,
  attachmentFileName,
  attachmentFailureStatus,
  attachmentSizeLabel,
  attachmentUploadBlockReason,
  canRetryAttachment,
  formatStagedAttachmentTTL,
  imageStagingFailureCopy,
  stagedArtifactSegments,
  stagedCount,
  triageClipboardItems,
  uploadingCount,
  type ComposerAttachment,
  type ComposerStagedImage,
} from "./composer_attachments";
import {
  clearComposerHistory,
  countComposerHistory,
  finishComposerInsert,
  formatComposerHistoryMeta,
  formatComposerHistoryPreview,
  hasUnstoredComposerPrompt,
  listComposerHistory,
  newComposerHistoryId,
  recordUnsentComposerPrompt,
  recoverComposerInserts,
  removeComposerHistoryEntry,
  subscribeComposerHistory,
  type ComposerHistoryEntry,
  type ComposerHistoryFilter,
  type ComposerHistoryState,
} from "./composer_history";
import {
  formatComposerInsertSummary,
  readComposerSessionClosed,
  readComposerSessionOpen,
  saveComposerSessionClosed,
  saveComposerSessionOpen,
} from "./composer_session_state";
import {
  MAX_COMPOSER_DRAFT_AGE_MS,
  composerDraftFitsStorage,
  composerDraftKey,
  composerInsertSync,
  holdComposerInsert,
  readComposerDraft,
  releaseComposerInsert,
  saveComposerDraft,
  type ComposerDraftRecord,
  type ComposerPendingInsert,
  type StoredComposerDraft,
} from "./composer_draft_store";
import { composerSync } from "./composer_sync_port";
import type { ReviewComposerStageResult } from "./file_review_notes";
import type { InputDelivery } from "./input_results";
import { bindKeyboardPreservingActivation } from "./keyboard_preserving_button";
import { DEFAULT_COMPOSER_FONT_SIZE } from "./operator_preferences";
import type { ComposerDensity, ComposerMode, ComposerPanelSize, PreferencesV1 } from "./preferences";
import { rememberStagedFileName, subscribeStagedFiles } from "./staged_files";
import { StagedTextFollower } from "./staged_text_follower";
import { bindGenerationFencedClickActivation, bindTapActivation } from "./tap_activation";
import { copyTextDeviceLocal } from "./terminal_links_ui";
import {
  clampComposerHeightPercent,
  readComposerHeightOverride,
  saveComposerHeightOverride,
  type ComposerHeightOverride,
} from "./terminal_font_preferences";

export type InlineComposerInsertResult = Readonly<{
  next: string;
  caret: number;
  usedBlock: boolean;
}>;

const INLINE_SKIP_LEFT_SPACE_RE = /(?:[\s([{@=]|(?:^|[\s([{=])["'`])$/;
const INLINE_SKIP_RIGHT_SPACE_RE = /^(?:[\s)\]}.,;:!?]|["'`](?=$|[\s)\]}.,;:!?]))/;

/**
 * Pure helper for inline cursor-position insertion into a Composer draft.
 * Inserts single-line text at `insertAt` with smart single-space boundary
 * padding, placing the returned `caret` right after the inserted token (before
 * any auto-added trailing space). Multiline payloads automatically fall back
 * to paragraph-separated block append (`usedBlock: true`).
 */
export function insertInlineComposerText(
  existing: string,
  rawInsert: string,
  insertAt: number,
): InlineComposerInsertResult {
  const trimmed = rawInsert.trim();
  if (trimmed.includes("\n") || trimmed.includes("\r")) {
    const blockTrimmed = rawInsert.trimEnd();
    const next = existing.length === 0
      ? blockTrimmed
      : existing.endsWith("\n\n")
        ? `${existing}${blockTrimmed}`
        : existing.endsWith("\n")
          ? `${existing}\n${blockTrimmed}`
          : `${existing}\n\n${blockTrimmed}`;
    return Object.freeze({ next, caret: next.length, usedBlock: true });
  }
  const pos = Math.max(0, Math.min(insertAt, existing.length));
  const left = existing.slice(0, pos);
  const right = existing.slice(pos);
  const prefix = left.length > 0 && !INLINE_SKIP_LEFT_SPACE_RE.test(left) ? " " : "";
  const suffix = right.length > 0 && !INLINE_SKIP_RIGHT_SPACE_RE.test(right) ? " " : "";
  const next = `${left}${prefix}${trimmed}${suffix}${right}`;
  const caret = left.length + prefix.length + trimmed.length;
  return Object.freeze({ next, caret, usedBlock: false });
}

// SENT: the connection took the text; the delivery callback says later what
// became of it. NOT_SENT: it did not, and the draft is kept. TOO_LARGE: the
// text does not fit one input frame.
export type ComposerInjectionResult =
  | "SENT"
  | "NOT_SENT"
  | "TOO_LARGE"
  | "REFUSED_UNTRUSTED"
  | "REFUSED_NO_CONTROL"
  | "REFUSED_DESTROYED";

export type ComposerAvailability = Readonly<{
  canInject: boolean;
  reason: string;
  bracketedPasteMode: boolean;
}>;

export type ComposerSegment =
  | Readonly<{ kind: "text"; value: string }>
  | Readonly<{ kind: "artifact"; id: string; label: string; expiresAt?: string; resolve(): string }>;

export type ComposerInstrumentation = Readonly<{
  open: boolean;
  draftLength: number;
  lines: number;
  sends: number;
  guardTrips: number;
  restores: number;
  storageWrites: number;
  storageFailures: number;
  mode: "prose" | "code";
  size: "compact" | "expanded";
  // Image attachment counts. Counts and state flags only — never a label,
  // a path, or byte content: an operator's screenshot is their content in
  // exactly the way their draft is.
  attachments: number;
  attachmentUploads: number;
  attachmentFailures: number;
  attachmentBytesTotal: number;
}>;

export type ComposerFocusScrollEvent = Readonly<{
  kind: "composer-focus-trigger" | "composer-inset-publication";
}>;

export type ComposerOptions = Readonly<{
  speechToText?: SpeechCapability;
  canDictate?(): boolean;
  hasControl?(): boolean;
  authorityGeneration?(): number;
  isDesignatedPane?(): boolean;
  designatePane?: () => void;
  page: HTMLElement;
  dock: HTMLElement;
  storageScope?: string;
  heightScope?: string;
  // Presentation only: glyph labels for Insert/Attach, for hosts whose
  // chrome language is symbolic (the unified page). Accessible names are
  // unchanged.
  symbolicChrome?: boolean;
  interactionGeneration(): number;
  availability(): ComposerAvailability;
  // pressEnter ends the same input frame with Enter, so the terminal gets the
  // whole text and then Enter, or no Enter at all.
  inject(text: string, event: Event, onDelivery: (delivery: InputDelivery) => void, pressEnter: boolean): ComposerInjectionResult;
  refocusTerminal(): void;
  insetBudget(): number;
  commitOverlayInset(inset: number, stillCurrent: () => boolean): Promise<boolean>;
  revealLiveEdgeForOverlay(): void;
  cancelPendingOverlayReveal(): void;
  preferences(): PreferencesV1;
  updatePreferences(preferences: PreferencesV1): void;
  initialComposerFontSize?: number;
  onOpenChange?(open: boolean): void;
  onDraftPresenceChange?(hasDraft: boolean): void;
  onInsertConfirmed?(summary: string, opts: Readonly<{ offerNew: boolean }>): void;
  // Image staging, present exactly when the server advertised the capability
  // for this page's realm. Absent, no attach button, no file input, and no
  // paste interception exist: the composer is byte-identical to today. The
  // promise resolves with the staged file's server-chosen absolute path and
  // rejects with an ImageStagingError carrying a closed refusal kind.
  stageImage?(file: File, signal: AbortSignal): Promise<ComposerStagedImage>;
  // Opens a staged attachment in the host's file preview. While canPreview()
  // is false (no file browser for this realm) chips are plain labels, never
  // buttons that would do nothing.
  attachmentPreview?: Readonly<{
    canPreview(): boolean;
    open(path: string, event: MouseEvent): void;
  }>;
}>;

// A mounted chip. It is rebuilt only when `signature` changes, so a control
// the operator has focused or is pressing survives unrelated renders.
type ChipView = Readonly<{
  signature: string;
  element: HTMLLIElement;
  size: HTMLSpanElement;
  open?: HTMLButtonElement;
  retry?: HTMLButtonElement;
  remove: HTMLButtonElement;
  cleanups: ReadonlyArray<() => void>;
}>;

type InsertInFlight = ComposerPendingInsert & Readonly<{ images: number; stashedDraft: string; enter: boolean }>;

const INSERT_OUTCOMES: Readonly<Record<InputDelivery, ComposerHistoryState>> = Object.freeze({
  written: "sent", not_written: "not_sent", partial: "uncertain", uncertain: "uncertain",
});

// What Recent prompts says about text that was not confirmed.
const HISTORY_WARNINGS: Readonly<Partial<Record<ComposerHistoryState, Readonly<{ badge: string; title: string; label: string }>>>> = Object.freeze({
  not_sent: { badge: "Not sent", title: "Nothing of this reached the terminal", label: "not sent" },
  uncertain: {
    badge: "Delivery unknown \u2014 check terminal",
    title: "It may have run already \u2014 check the terminal before inserting it again",
    label: "delivery unknown, check the terminal",
  },
});

const ONLY_HERE = "On this device only";

const COMPOSER_GUARD_CONFIRM_DELAY_MS = 400;
const INSERT_LABEL = "Insert into terminal without running it";
const INSERT_ENTER_LABEL = "Insert into terminal and press Enter";
const SHIFT_HINT = "Hold Shift to also press Enter";
const SHIFT_HINT_BUTTON_EVENTS = Object.freeze(["pointerenter", "pointermove", "pointerleave", "focus"]);

// Read from the press itself, never from the preview's state: a missed keyup
// can leave the preview wrong for a moment but can never press Enter.
function asksForEnter(event: Event): boolean {
  return (event as MouseEvent | KeyboardEvent).shiftKey === true;
}

/**
 * Shared multiline paste guard predicate used by both Composer and direct
 * clipboard/snippet insertion. Only line breaks risk unintended Enter
 * submission when bracketed paste mode is off — tabs never submit a line.
 */
export function needsMultilinePasteGuard(text: string, bracketedPasteMode: boolean): boolean {
  return !bracketedPasteMode && text.includes("\n");
}

/**
 * Whether terminal delivery frames the payload with DEC 2004 bracketed paste
 * markers (`\x1b[200~...\x1b[201~`). Multiline and tabbed text are always
 * framed so tmux enforces the pane's true bracketed-paste mode even when
 * xterm.js has not seen the program's initial DECSET 2004.
 */
export function shouldFrameBracketedPaste(text: string, bracketedPasteMode: boolean): boolean {
  return bracketedPasteMode || /[\n\t]/.test(text);
}

/** The size of the one INPUT frame that a paste of this text becomes. */
export function pasteFrameBytes(text: string, bracketedPasteMode: boolean): number {
  return new TextEncoder().encode(text.replace(/\r?\n/g, "\r")).byteLength
    + (shouldFrameBracketedPaste(text, bracketedPasteMode) ? 12 : 0);
}

// Must match attachment_protocol.MAX_INPUT_BYTES (kept local so Composer stays
// CSS-free for standalone esbuild test harnesses).
const MAX_COMPOSER_INPUT_BYTES = 262_144;
/** Below this budget, one row leaves the editor more room than rows of its own. Touch has larger targets. */
const TIGHT_BELOW_PX = 112;
const TIGHT_BELOW_TOUCH_PX = 136;
const TIGHT_BELOW_DICTATION_PX = 102;
/** In a row this narrow a question's longer Insert becomes a sign, and in the narrowest the toolbar has to close it. */
const TIGHT_NARROW_PX = 420;
const TIGHT_NARROWEST_PX = 320;
const SAVE_DEBOUNCE_MS = 200;
// Steady typing never pauses for the debounce; it is saved at least this often.
const SAVE_MAX_WAIT_MS = 1_000;
const HISTORY_CLEAR_ARM_GUARD_MS = 400;
// A server copy can list 1,000 prompts: more rows than a phone draws at once.
const HISTORY_FIRST_ROWS = 100;
const HISTORY_MORE_ROWS = 200;
const SMART_PUNCTUATION = /[\u2014\u2013\u201c\u201d\u2018\u2019]/;
const SMART_PUNCTUATION_GLOBAL = /[\u2014\u2013\u201c\u201d\u2018\u2019]/g;

let composerSerial = 0;
let attachmentSerial = 0;

function labelControl(button: HTMLButtonElement, label: string): void {
  if (button.title === label) return;
  button.setAttribute("aria-label", label);
  button.title = label;
}

/**
 * Serializes a draft into one pasteable string. Normalization precedes
 * concatenation on purpose: a draft ending in newlines loses them HERE, so a
 * newline can never sit mid-payload where xterm's \n-to-\r rewrite would
 * submit the prompt and leave the paths to be typed into whatever runs next.
 * Artifact paths join text-first with exactly one space before each path
 * (Claude Code substitutes [Image #N] positionally and splits on a space
 * followed by /). When staged attachments carry an expiry timestamp, a compact
 * trailing `[temp, ~6h TTL]` hint is appended after a space so agents know the
 * staged file is temporary without breaking path tokenization, and the result
 * remains a fixed point of normalizeComposedText.
 */
export function serializeComposerSegments(segments: readonly ComposerSegment[], nowMs = Date.now()): string {
  let text = "";
  const artifacts: string[] = [];
  const expiresAt: Array<string | undefined> = [];
  for (const segment of segments) {
    if (segment.kind === "text") text += segment.value;
    else {
      artifacts.push(segment.resolve());
      expiresAt.push(segment.expiresAt);
    }
  }
  const normalized = normalizeComposedText(text);
  if (artifacts.length === 0) return normalized;
  const ttl = formatStagedAttachmentTTL(expiresAt, nowMs);
  const joined = ttl === undefined
    ? artifacts.join(" ")
    : `${artifacts.join(" ")} [temp, ${ttl} TTL]`;
  const lead = normalized.replace(/[ \t]+$/, "");
  return lead === "" ? joined : `${lead} ${joined}`;
}


export class Composer {
  private readonly dictation?: DictationBar;
  private holdDictationHeight = false;
  private measuredEditorWidth = 0;
  private closeOverflow?: () => void;
  private layoutFooter?: () => void;
  private moreButton?: HTMLButtonElement;
  readonly panel: HTMLDivElement;
  readonly textarea: HTMLTextAreaElement;

  private readonly headerLabel: HTMLSpanElement;
  private readonly closeButton: HTMLButtonElement;
  private readonly historyButton: HTMLButtonElement;
  private readonly historyPopover: HTMLDivElement;
  private readonly historySessionTab: HTMLButtonElement;
  private readonly historySessionCount: HTMLSpanElement;
  private readonly historyAllTab: HTMLButtonElement;
  private readonly historyAllCount: HTMLSpanElement;
  private readonly historyClearButton: HTMLButtonElement;
  private readonly historyCloseButton: HTMLButtonElement;
  private readonly historyList: HTMLUListElement;
  private readonly historyEmpty: HTMLDivElement;
  private readonly historyFooter: HTMLDivElement;
  private readonly grip: HTMLDivElement;
  private readonly guardActions: HTMLDivElement;
  private readonly status: HTMLOutputElement;
  private readonly fixButton: HTMLButtonElement;
  private readonly joinButton: HTMLButtonElement;
  private readonly newButton: HTMLButtonElement;
  private readonly restoreButton: HTMLButtonElement;
  private readonly clearButton: HTMLButtonElement;
  private readonly sendButton: HTMLButtonElement;
  private currentScope: string | undefined;
  private stageImage: ComposerOptions["stageImage"];
  private readonly symbolic: boolean;
  private readonly resizeObserver: ResizeObserver | undefined;
  // The draft's text segment. The full pasteable serialization is DERIVED
  // (composedText) from this plus the staged attachments, so a failed or
  // uploading chip structurally cannot contribute to a paste.
  private textValue = "";
  private readonly attachments: ComposerAttachment[] = [];
  // Image-staging affordances stay mounted so a session switch can rebind the
  // capability without replacing the composer. They remain hidden while the
  // current identity has no staging authority.
  private readonly chipStrip: HTMLUListElement | undefined;
  private readonly attachButton: HTMLButtonElement | undefined;
  private readonly fileInput: HTMLInputElement | undefined;

  private destroyed = false;
  private presented = true;
  private parkedScrollTop?: number;
  private parkedScrollLeft?: number;
  private openState = false;
  private contentState: "empty" | "draft" | "guard" | "blocked" | "sent" = "empty";
  private density: ComposerDensity = "standard";
  private mode: ComposerMode = "code";
  private size: ComposerPanelSize = "compact";
  private lastRestore = "";
  private deliveryRecoveryPending = false;
  private volatileMutationSeq = 0;
  private lastSentTextLength = 0;
  private lastDraftPresence: boolean | undefined;
  private storageDegraded = false;
  private draftDirty = false;
  // Another tab stored a newer draft while this one could not take it.
  private draftDeferred = false;
  // The stored draft that this tab last wrote or showed, whether it wrote it,
  // and when the last one that it did not write was saved.
  private lastSyncedDraftAt = 0;
  private lastSyncedText = "";
  private wroteStoredDraft = false;
  private seenDraftAt = 0;
  private saveTimer: number | undefined;
  private unsavedSince: number | undefined;
  private composing = false;
  private measureFrame: number | undefined;
  private focusRevealFrame: number | undefined;
  private typographyRestoreFrame: number | undefined;
  private typographyInteractionGeneration = 0;
  private readonly textareaPointers = new Set<number>();
  private readonly textareaTouches = new Set<number>();
  private appliedInset = 0;
  private pendingInset: number | undefined;
  private insetGeneration = 0;
  private heightScope: string | undefined;
  private heightOverride: ComposerHeightOverride | null = null;
  private resizePercent = 0;
  private drag: Readonly<{ pointerId: number; startY: number; startPercent: number; moved: boolean }> | undefined;
  private sends = 0;
  private guardTrips = 0;
  private guardArmedAt = 0;
  private sendButtonHeldKey: string | undefined;
  private sendButtonArmedWhileHeld = false;
  // Display only (see onShiftHint); what an Insert does is read from its event.
  private shiftDown = false;
  private enterPreview = false;
  private restores = 0;
  private storageWrites = 0;
  private storageFailures = 0;
  private lastSentImages = 0;
  // The one Insert waiting to hear what became of it (input_results.ts).
  // While it waits, Insert and Restore are held back, so the same text cannot
  // go twice; a rescope abandons it. Its text is held in storage until
  // then, so a reload finds it. The notice says what happened to an Insert
  // that did not, or may not, have reached the terminal.
  private pendingInsert: InsertInFlight | undefined;
  private delivery: "pending" | "written" | "failed" = "written";
  private deliveryNotice = "";
  private lastRestoreDroppedImages = false;
  private restoredWithoutImages = false;
  private replacedDraftUndo = "";
  private lastRestoreStashedDraft = "";
  private historyOpen = false;
  private mutatingHistory = false;
  private historyFilter: ComposerHistoryFilter = "session";
  // What the open list is made of, and how many of them have a row.
  private historyEntries: readonly ComposerHistoryEntry[] = [];
  private historyRowLimit = HISTORY_FIRST_ROWS;
  private historyClearArmed = false;
  private historyClearArmedAt = 0;
  // What the list showed when Clear was first clicked.
  private historyClearIds: ReadonlySet<string> = new Set();
  private historyClearConfirmTimer: number | undefined;
  private historyCopiedId: string | undefined;
  private historyCopyResetTimer: number | undefined;
  private historyBrowseIndex = -1;
  private historyBrowseEntries: readonly ComposerHistoryEntry[] = [];
  private historyBrowseStash = "";
  private attachmentUploads = 0;
  private attachmentFailures = 0;
  private attachmentBytesTotal = 0;
  private scopeGeneration = 0;
  private pickerScope: number | undefined;
  private insetPublicationCount = 0;
  private readonly focusScrollListeners = new Set<(event: ComposerFocusScrollEvent) => void>();
  private readonly activationCleanups: Array<() => void> = [];
  private readonly chips = new Map<string, ChipView>();
  private readonly historyActivationCleanups: Array<() => void> = [];
  private readonly unsubscribeHistory: () => void;
  private readonly unsubscribeStagedFiles: () => void;
  private fontSize: number;

  constructor(private readonly options: ComposerOptions) {
    if (!(options.page instanceof HTMLElement) || !(options.dock instanceof HTMLElement)) {
      throw new Error("Composer requires page-owned DOM");
    }
    const serial = (composerSerial += 1);
    const panelId = `persea-composer-${serial}`;
    const labelId = `${panelId}-label`;
    const statusId = `${panelId}-status`;
    const historyId = `${panelId}-history`;
    this.symbolic = options.symbolicChrome === true;
    this.fontSize = options.initialComposerFontSize ?? DEFAULT_COMPOSER_FONT_SIZE;
    this.stageImage = options.stageImage;
    this.currentScope = options.storageScope;
    this.heightScope = options.heightScope ?? options.storageScope;
    this.heightOverride = readComposerHeightOverride(this.heightScope);
    this.storageDegraded = this.currentScope === undefined;
    const preferences = options.preferences();
    this.density = preferences.composer.density;
    this.mode = "code";
    this.size = this.heightOverride?.size ?? preferences.composer.panelSize;

    this.panel = document.createElement("div");
    this.panel.id = panelId;
    this.panel.className = "attachment-page__composer";
    if (this.symbolic) this.panel.classList.add("attachment-page__composer--symbolic");
    this.panel.hidden = true;
    this.panel.dataset.open = "false";
    this.panel.dataset.content = "empty";
    this.panel.setAttribute("role", "group");
    this.panel.setAttribute("aria-labelledby", labelId);

    const header = document.createElement("div");
    header.className = "attachment-page__composer-header";
    this.headerLabel = document.createElement("span");
    this.headerLabel.id = labelId;
    this.headerLabel.className = "attachment-page__composer-label";
    this.headerLabel.textContent = "Composer";
    const headerActions = document.createElement("div");
    headerActions.className = "attachment-page__composer-header-actions";
    // Dismiss control kept on the far left away from Insert (➤) so a phone
    // operator can close the composer or sent-receipt banner in place without
    // reaching back to the top toolbar.
    this.closeButton = this.button("\u00d7", "Hide composer — draft stays here", this.onClose, options.refocusTerminal);
    this.closeButton.classList.add("attachment-page__composer-close");
    this.historyButton = document.createElement("button");
    this.historyButton.type = "button";
    this.historyButton.className = "attachment-page__button attachment-page__composer-history-toggle";
    this.historyButton.append(clipboardIcon("history"));
    this.historyButton.setAttribute("aria-label", "Recent prompts");
    this.historyButton.title = "Recent prompts (\u2191 when empty)";
    this.historyButton.setAttribute("aria-haspopup", "dialog");
    this.historyButton.setAttribute("aria-controls", historyId);
    this.historyButton.setAttribute("aria-expanded", "false");
    this.historyButton.hidden = true;
    this.activationCleanups.push(bindTapActivation(
      this.historyButton,
      (event) => { this.closeOverflow?.(); this.onHistoryToggle(event); },
      () => undefined,
      () => !this.destroyed,
      this.options.interactionGeneration,
    ));
    headerActions.append(this.closeButton, this.historyButton);
    header.append(this.headerLabel, headerActions);

    // Floating recent-prompts popover mounted as a sibling of this.panel inside
    // options.dock so panel overflow: hidden never clips it and opening it
    // causes zero ResizeObserver/terminal reflow.
    this.historyPopover = document.createElement("div");
    this.historyPopover.id = historyId;
    this.historyPopover.className = "attachment-page__composer-history";
    this.historyPopover.setAttribute("role", "dialog");
    this.historyPopover.setAttribute("aria-label", "Recent prompts");
    this.historyPopover.hidden = true;

    const historyHeader = document.createElement("div");
    historyHeader.className = "attachment-page__composer-history-header";
    const historyTabs = document.createElement("div");
    historyTabs.className = "attachment-page__composer-history-tabs";
    historyTabs.setAttribute("role", "group");
    historyTabs.setAttribute("aria-label", "Filter recent prompts");

    this.historySessionTab = document.createElement("button");
    this.historySessionTab.type = "button";
    this.historySessionTab.className = "attachment-page__composer-history-tab";
    this.historySessionTab.dataset.historyFilter = "session";
    this.historySessionTab.setAttribute("aria-pressed", "true");
    this.historySessionCount = document.createElement("span");
    this.historySessionCount.className = "attachment-page__composer-history-count";
    this.historySessionTab.append("This session", this.historySessionCount);
    this.activationCleanups.push(bindTapActivation(
      this.historySessionTab,
      (event) => this.onHistoryFilterSelect(event, "session"),
      () => undefined,
      () => !this.destroyed,
      this.options.interactionGeneration,
    ));

    this.historyAllTab = document.createElement("button");
    this.historyAllTab.type = "button";
    this.historyAllTab.className = "attachment-page__composer-history-tab";
    this.historyAllTab.dataset.historyFilter = "all";
    this.historyAllTab.setAttribute("aria-pressed", "false");
    this.historyAllCount = document.createElement("span");
    this.historyAllCount.className = "attachment-page__composer-history-count";
    this.historyAllTab.append("All", this.historyAllCount);
    this.activationCleanups.push(bindTapActivation(
      this.historyAllTab,
      (event) => this.onHistoryFilterSelect(event, "all"),
      () => undefined,
      () => !this.destroyed,
      this.options.interactionGeneration,
    ));
    historyTabs.append(this.historySessionTab, this.historyAllTab);

    const historyHeaderActions = document.createElement("div");
    historyHeaderActions.className = "attachment-page__composer-history-header-actions";
    this.historyClearButton = document.createElement("button");
    this.historyClearButton.type = "button";
    this.historyClearButton.className = "attachment-page__composer-history-clear";
    this.historyClearButton.dataset.confirm = "false";
    this.historyClearButton.textContent = "Clear";
    this.historyClearButton.setAttribute("aria-label", "Clear this session's recent prompts");
    this.activationCleanups.push(bindTapActivation(
      this.historyClearButton,
      (event) => this.onHistoryClear(event),
      () => undefined,
      () => !this.destroyed,
      this.options.interactionGeneration,
    ));

    this.historyCloseButton = document.createElement("button");
    this.historyCloseButton.type = "button";
    this.historyCloseButton.className = "attachment-page__composer-history-close";
    this.historyCloseButton.textContent = "\u00d7";
    this.historyCloseButton.setAttribute("aria-label", "Close recent prompts");
    this.historyCloseButton.title = "Close recent prompts";
    this.activationCleanups.push(bindTapActivation(
      this.historyCloseButton,
      (event) => this.onHistoryClose(event),
      () => undefined,
      () => !this.destroyed,
      this.options.interactionGeneration,
    ));
    historyHeaderActions.append(this.historyClearButton, this.historyCloseButton);
    historyHeader.append(historyTabs, historyHeaderActions);

    this.historyList = document.createElement("ul");
    this.historyList.className = "attachment-page__composer-history-list";
    this.historyList.setAttribute("role", "list");

    this.historyEmpty = document.createElement("div");
    this.historyEmpty.className = "attachment-page__composer-history-empty";
    this.historyEmpty.textContent = "No prompts inserted in this session yet.";
    this.historyEmpty.hidden = true;

    this.historyFooter = document.createElement("div");
    this.historyFooter.className = "attachment-page__composer-history-footer";
    this.syncHistoryFooter();

    this.historyPopover.append(historyHeader, this.historyList, this.historyEmpty, this.historyFooter);

    this.grip = document.createElement("div");
    this.grip.className = "attachment-page__composer-grip";
    this.grip.setAttribute("role", "separator");
    this.grip.setAttribute("aria-orientation", "horizontal");
    this.grip.setAttribute("aria-label", "Resize composer");
    this.grip.setAttribute("aria-valuemin", "10");
    this.grip.setAttribute("aria-valuemax", "70");
    this.grip.setAttribute("aria-valuenow", "10");
    this.grip.tabIndex = 0;
    this.grip.addEventListener("pointerdown", this.onGripPointerDown);
    this.grip.addEventListener("pointermove", this.onGripPointerMove);
    this.grip.addEventListener("pointerup", this.onGripPointerEnd);
    this.grip.addEventListener("pointercancel", this.onGripPointerEnd);
    this.grip.addEventListener("keydown", this.onGripKeydown);

    this.textarea = document.createElement("textarea");
    this.textarea.className = "attachment-page__composer-textarea";
    // Compact-first: start as a true one-liner (the browser default is two
    // rows) and let auto-grow add lines as they are written. Scoped to the
    // symbolic presentation so the legacy page's footprint is unchanged.
    if (this.symbolic) this.textarea.rows = 1;
    this.textarea.setAttribute("aria-labelledby", labelId);
    this.textarea.setAttribute("aria-describedby", statusId);
    this.textarea.setAttribute("enterkeyhint", "enter");
    // The placeholder renders in the content box and inflates the empty
    // textarea's scrollHeight when it wraps, so the compact presentation
    // keeps it to one line (the empty-state status line carries the longer
    // guidance) — that is what actually makes the closed-to-open footprint a
    // one-liner.
    this.textarea.placeholder = this.symbolic
      ? "Enter adds a line only."
      : "Write or dictate, then Insert. Enter makes a new line — it does not run anything. Drafts stay in this tab until inserted or cleared.";
    this.textarea.addEventListener("input", this.onInput);
    this.textarea.addEventListener("compositionstart", this.onComposition);
    this.textarea.addEventListener("compositionend", this.onComposition);
    this.textarea.addEventListener("keydown", this.onTextareaKeydown);
    this.textarea.addEventListener("focus", this.onTextareaFocus);
    this.textarea.addEventListener("pointerdown", this.onTextareaPointerDown);
    this.textarea.addEventListener("touchstart", this.onTextareaTouchStart, { passive: true });
    this.textarea.addEventListener("scroll", this.onTextareaScroll);
    this.textarea.addEventListener("lostpointercapture", this.onTextareaPointerEnd);
    document.addEventListener("pointerup", this.onTextareaPointerEnd, true);
    document.addEventListener("pointercancel", this.onTextareaPointerEnd, true);
    document.addEventListener("touchend", this.onTextareaTouchEnd, true);
    document.addEventListener("touchcancel", this.onTextareaTouchEnd, true);
    this.textarea.addEventListener("wheel", this.onTextareaScrollIntent, { passive: true });
    this.textarea.addEventListener("touchmove", this.onTextareaScrollIntent, { passive: true });

    this.guardActions = document.createElement("div");
    this.guardActions.className = "attachment-page__composer-guard-actions";
    this.guardActions.hidden = true;
    const refocusOnlyAfterSent = (): void => {
      if (this.contentState === "sent") options.refocusTerminal();
    };
    this.joinButton = this.button(
      "Insert as one line",
      "Insert a single-line copy without modifying this draft",
      this.onInsertOneLine,
      refocusOnlyAfterSent,
    );
    this.joinButton.title = `${this.joinButton.title}. ${SHIFT_HINT}`;
    this.guardActions.append(this.joinButton);
    const guardActions = this.guardActions;

    const footer = document.createElement("div");
    footer.className = "attachment-page__composer-footer";
    // the status is a conditional line — it renders only while
    // there is something to act on (guard, blocked, receipt, upload, restore,
    // punctuation, storage) and is hidden otherwise. No counter: a
    // terminal composer has no length limit, images are visible as chips,
    // and the closed ✎ tab already carries the held count.
    this.status = document.createElement("output");
    this.status.id = statusId;
    this.status.className = "attachment-page__composer-status";
    this.status.setAttribute("role", "status");
    this.status.setAttribute("aria-live", "polite");
    this.fixButton = this.button("Fix", "Replace smart punctuation in the draft", this.onFix, () => this.restoreTextareaFocus());
    this.fixButton.classList.add("attachment-page__composer-fix");
    this.newButton = this.button("New", "Write a new draft", this.onNewDraft, () => this.restoreTextareaFocus());
    this.newButton.classList.add("attachment-page__composer-new");
    this.restoreButton = this.button("Restore", "Restore the last cleared or unconfirmed draft", this.onRestore, () => this.restoreTextareaFocus());
    this.restoreButton.classList.add("attachment-page__composer-restore");
    this.clearButton = this.button("Clear", "Clear composer draft", this.onClear, () => this.restoreTextareaFocus());
    this.clearButton.classList.add("attachment-page__composer-clear");
    this.sendButton = this.button(this.symbolic ? "\u27a4" : "Insert \u25b8", INSERT_LABEL, this.onSend, refocusOnlyAfterSent);
    this.sendButton.classList.add("attachment-page__composer-send");
    this.sendButton.addEventListener("keydown", this.onSendButtonKeydown, true);
    this.sendButton.addEventListener("keyup", this.onSendButtonKeyup, true);
    this.sendButton.addEventListener("blur", this.onSendButtonBlur);
    for (const type of SHIFT_HINT_BUTTON_EVENTS) this.sendButton.addEventListener(type, this.onShiftHint);
    window.addEventListener("keydown", this.onShiftHint, true);
    window.addEventListener("keyup", this.onShiftHint, true);
    window.addEventListener("blur", this.releaseShiftHint);
    {
      this.chipStrip = document.createElement("ul");
      this.chipStrip.className = "attachment-page__composer-chips";
      this.chipStrip.setAttribute("role", "list");
      this.chipStrip.hidden = true;
      this.fileInput = document.createElement("input");
      this.fileInput.type = "file";
      this.fileInput.hidden = true;
      this.fileInput.multiple = true;
      // Leave accept unset so operators can pick any document, archive, text
      // file, or image (including iOS Safari "Choose Files" + "Photo Library").
      this.fileInput.addEventListener("change", this.onFileInputChange);
      // A plain click listener on purpose: the native picker takes focus and
      // collapses the software keyboard regardless, so a keyboard-preserving
      // activation would only fight it. Focus returns to the textarea on
      // change.
      this.attachButton = document.createElement("button");
      this.attachButton.type = "button";
      this.attachButton.className = "attachment-page__button attachment-page__composer-attach";
      this.attachButton.textContent = this.symbolic ? "\u2295" : "\u2295 Attach";
      this.attachButton.setAttribute("aria-label", "Attach files");
      this.attachButton.title = "Attach files";
      this.attachButton.hidden = this.stageImage === undefined;
      this.activationCleanups.push(bindGenerationFencedClickActivation(
        this.attachButton,
        (event) => { this.closeOverflow?.(); this.onAttachClick(event); },
        () => !this.destroyed,
        this.options.interactionGeneration,
      ));
      this.textarea.addEventListener("paste", this.onPaste);
    }
    // The action buttons are grouped so a narrow layout can give the status
    // its own full-width line above them. Clear sits to the left of Attach so
    // an accidental thumb tap beside Send cannot wipe a draft and staged images.
    if (options.speechToText?.enabled) {
      this.panel.dataset.dictation = "true";
      this.dictation = new DictationBar(this.textarea, options.speechToText, {
        destination: "draft",
        starting: () => {
          // A new capture invalidates confirmation even if it ends in silence.
          this.guardArmedAt = 0;
          this.sendButtonArmedWhileHeld = false;
          if (this.contentState === "guard") this.contentState = "draft";
        },
        available: () => !this.destroyed && this.openState && this.presented && !this.pendingInsert
          && (this.options.canDictate?.() ?? true),
        scope: () => this.currentScope,
        generation: () => this.scopeGeneration + options.interactionGeneration(),
        hasControl: options.hasControl,
        authorityGeneration: options.authorityGeneration,
        designated: options.isDesignatedPane,
        designatePane: options.designatePane,
        fits: value => {
          if (!this.fitsDraft(value)) return { message: "Draft exceeds the 256 KiB paste limit. Trim it before inserting." };
          if (!composerDraftFitsStorage(value)) {
            return { message: "Draft exceeds offline reload storage (about 128K characters). Trim it or choose Add anyway to continue without offline recovery.", allowOverride: true };
          }
        },
        changed: () => { if (!this.destroyed) this.render(); },
      });
      this.panel.addEventListener("keydown", event => {
        if (event.isComposing || event.keyCode === 229) return;
        if ((event.key === "Escape" && this.dictation?.consumeEscape())
          || (this.dictation?.busy && event.key === "Enter" && (event.ctrlKey || event.metaKey))) {
          event.preventDefault();
          event.stopPropagation();
        }
      }, true);
    }
    const actions = document.createElement("div");
    actions.className = "attachment-page__composer-actions";
    actions.append(
      ...(this.dictation ? [this.dictation.undoButton] : []),
      this.fixButton,
      this.newButton,
      this.restoreButton,
      this.clearButton,
      ...(this.dictation ? [this.dictation.mic] : []),
      ...(this.attachButton ? [this.attachButton] : []),
      this.sendButton,
    );
    const editor = [this.grip, ...(this.chipStrip ? [this.chipStrip] : []), this.textarea, guardActions];
    if (this.dictation) {
      const body = document.createElement("div");
      body.className = "attachment-page__composer-body";
      body.append(...editor, this.status, this.dictation.details);
      footer.append(actions);
      this.dictation.normal.append(header, footer);
      this.installCompactActions(this.dictation, headerActions);
      this.panel.append(body, this.dictation.slot, this.dictation.pill);
    } else {
      footer.append(this.status, actions);
      this.panel.append(this.grip, header, ...editor.slice(1), footer);
    }
    if (this.fileInput) this.panel.append(this.fileInput);
    options.dock.prepend(this.panel);
    this.panel.after(this.historyPopover);

    this.restoreStoredDraft();
    this.syncResizeTarget(options.preferences());
    this.applyMode();
    this.options.page.style.setProperty("--persea-composer-font-size", `${this.fontSize}px`);
    this.options.page.dataset.composerFont = String(this.fontSize);
    // Reopen silently (without focusing the textarea / popping the mobile
    // keyboard) when a draft was recovered or the operator left it open.
    if (this.currentScope !== undefined && this.opensByItself()) {
      this.setOpen(true, false);
    }
    this.render();

    this.unsubscribeHistory = subscribeComposerHistory(this.onHistoryStoreChange);
    this.unsubscribeStagedFiles = subscribeStagedFiles({
      changed: (change) => {
        for (const { follower } of this.attachments) if (follower?.path === change.path) void follower.follow(change);
      },
      missing: (path) => {
        const attachment = this.attachments.find((candidate) => candidate.status === "staged" && candidate.path === path);
        if (!attachment) return;
        this.expireAttachment(attachment);
        this.render();
      },
    });
    const sync = composerSync();
    if (sync) this.activationCleanups.push(
      sync.subscribe(() => this.onSyncChange()),
      sync.attach({
        scope: () => this.currentScope, mayReplace: () => this.mayReplaceDraft(), follow: () => this.followStoredDraft(),
        focused: () => document.activeElement === this.textarea,
      }),
    );
    window.addEventListener("storage", this.onWindowStorage);
    document.addEventListener("visibilitychange", this.onVisibilityChange);
    window.addEventListener("blur", this.endTextareaGestures);
    window.addEventListener("pagehide", this.onPageHide);
    window.addEventListener("pageshow", this.onPageShow);
    this.textarea.addEventListener("blur", this.onTextareaBlur);
    this.resizeObserver = typeof ResizeObserver === "function"
      ? new ResizeObserver(() => {
        if (!this.presented || !this.panel.isConnected) return;
        this.scheduleInsetPublication();
        if (this.historyOpen) this.syncHistoryMaxHeight();
      })
      : undefined;
    this.resizeObserver?.observe(this.panel);
  }

  /**
   * Show the panel WITHOUT claiming focus (clipboard-focus-ownership).
   *
   * `openFromTrustedEvent` focuses the textarea, which on a coarse pointer
   * raises the keyboard. A caller that has populated the draft on the
   * operator's behalf — the unified page's multiline hand-off — must be able
   * to make that draft visible without taking focus, or the affordance it
   * offers contradicts the keyboard law it is trying to honour. This is the
   * open transition; focusing is the caller's separate decision.
   *
   * It needs no trusted event because it moves no focus and reads no
   * privileged API: it only makes an already-populated panel visible.
   */
  showWithoutFocus(): boolean {
    if (this.destroyed) return false;
    if (this.contentState === "sent") {
      if (this.delivery === "written" && this.pendingInsert === undefined && this.deliveryNotice === "") {
        this.contentState = "empty";
        delete this.panel.dataset.sentReopened;
      } else {
        this.panel.dataset.sentReopened = "true";
      }
    }
    this.setOpen(true);
    return true;
  }

  /** Opens the composer without claiming focus and arms the multiline guard so
   * a clipboard handoff finishes in one confirming press. */
  showMultilineGuardWithoutFocus(): boolean {
    if (this.destroyed) return false;
    const availability = this.options.availability();
    if (availability.canInject && needsMultilinePasteGuard(this.composedText(), availability.bracketedPasteMode)) {
      this.contentState = "guard";
      this.guardArmedAt = Date.now();
      this.guardTrips += 1;
    }
    this.setOpen(true);
    this.render();
    return true;
  }

  isGuardActive(): boolean {
    return this.contentState === "guard";
  }

  openFromTrustedEvent(event: Event): boolean {
    if (!event.isTrusted || this.destroyed) return false;
    if (!this.showWithoutFocus()) return false;
    this.textarea.focus({ preventScroll: true });
    return true;
  }

  // Whether this composer has an image affordance at all (a stageImage was
  // supplied). The server re-authorizes every upload regardless.
  get canAttachImages(): boolean {
    return this.stageImage !== undefined;
  }

  // Flush the old session's local draft before changing scope, drop every
  // staged image (its server object expires independently), then restore only
  // the new session's own draft. The stage callback is replaced in the same
  // synchronous task, so an image can never cross session authority. Text
  // written before the first scope arrived has no session yet: it stays, or
  // moves to Recent prompts when the session has a draft already.
  rescope(
    storageScope: string | undefined,
    stageImage?: ComposerOptions["stageImage"],
    heightScope?: string,
  ): void {
    if (this.destroyed) return;
    this.dictation?.reset();
    this.settleDrag();
    this.shiftDown = false;
    const prevScope = this.currentScope;
    if (prevScope !== undefined) {
      const keepPrevOpen = this.openState && !(this.contentState === "sent" && !this.hasInsertableContent());
      saveComposerSessionOpen(prevScope, keepPrevOpen);
    }
    this.setHistoryOpen(false);
    this.resetHistoryBrowse();
    this.scopeGeneration += 1;
    this.flushStoredDraft();
    this.keepUnsentText(prevScope ?? storageScope);
    this.clearAttachments();
    const unscopedText = prevScope === undefined && storageScope !== undefined ? this.textValue : "";
    this.currentScope = storageScope;
    this.heightScope = heightScope ?? storageScope;
    this.heightOverride = readComposerHeightOverride(this.heightScope);
    this.stageImage = stageImage;
    if (this.attachButton) this.attachButton.hidden = stageImage === undefined;
    if (unscopedText === "") {
      this.setText("");
      this.composing = false;
    }
    this.textarea.style.height = "";
    this.lastRestore = "";
    this.deliveryRecoveryPending = false;
    this.replacedDraftUndo = "";
    this.lastRestoreStashedDraft = "";
    this.lastRestoreDroppedImages = false;
    this.restoredWithoutImages = false;
    this.delivery = "written";
    this.deliveryNotice = "";
    delete this.panel.dataset.sentReopened;
    this.storageDegraded = this.currentScope === undefined;
    this.draftDirty = false;
    this.draftDeferred = false;
    this.lastSyncedDraftAt = 0;
    this.lastSyncedText = "";
    this.wroteStoredDraft = false;
    this.seenDraftAt = 0;
    this.restoreStoredDraft();
    if (unscopedText !== "") {
      if (this.textValue === unscopedText) this.flushStoredDraft(true);
      else if (!this.listUnsent(unscopedText)) this.replacedDraftUndo = unscopedText;
    }
    this.syncResizeTarget(this.options.preferences());
    this.contentState = this.hasInsertableContent() ? "draft" : "empty";
    this.setOpen(this.opensByItself(), false);
    this.render();
    composerSync()?.settle();
  }

  /**
   * Rebinds the per-view composer height scope when a terminal moves between
   * standalone, scratch, and saved workspace contexts WITHOUT touching the
   * active draft text, attachments, or open/closed state.
   */
  setHeightScope(
    nextHeightScope: string | undefined,
    options?: Readonly<{ carry?: boolean }>,
  ): void {
    if (this.destroyed) return;
    this.settleDrag();
    if (this.heightScope === nextHeightScope) return;
    const prevOverride = this.heightOverride;
    const prevSize = this.size;
    const prevPercent = this.resizePercent;
    this.heightScope = nextHeightScope;
    const stored = readComposerHeightOverride(nextHeightScope);
    if (stored !== null) {
      this.heightOverride = stored;
    } else if (options?.carry && prevOverride !== null) {
      this.heightOverride = prevOverride;
      saveComposerHeightOverride(nextHeightScope, prevOverride);
    } else {
      this.heightOverride = null;
    }
    this.syncResizeTarget(this.options.preferences());
    this.panel.dataset.size = this.size;
    if (this.size !== prevSize || this.resizePercent !== prevPercent) {
      this.scheduleAutoGrow();
    }
  }

  // Opens the composer AND its native image picker from one trusted gesture
  // (the quick-actions ⊕ tile). The picker needs the gesture; opening first
  // is what makes the staged image land in a visible composer.
  openImagePickerFromTrustedEvent(event: Event): boolean {
    if (!this.openFromTrustedEvent(event)) return false;
    if (!this.stageImage || !this.fileInput || this.attachments.length >= MAX_COMPOSER_ATTACHMENTS) return false;
    this.pickerScope = this.scopeGeneration;
    this.fileInput.click();
    return true;
  }

  /**
   * Inserts structured text (file review notes, agent refs, note paths) into
   * the local Composer draft and reveals the Composer panel. Strictly
   * draft-only: never sends terminal input, never presses Enter, preserves
   * pending delivery / recovery invariants, and reports whether the combined
   * payload fits PTY input and durable storage.
   *
   * - `placement: "block"` (default): appends as a separated paragraph block.
   * - `placement: "inline"`: inserts single-line text at the textarea's current
   *   caret (`selectionEnd`, never overwriting selected text) with smart
   *   boundary spacing and preserves scroll position; falls back to `"block"`
   *   if the trimmed payload spans multiple lines.
   */
  appendDraftText(
    text: string,
    opts?: Readonly<{ focus?: boolean; beforeFocus?: () => void; placement?: "block" | "inline" }>,
  ): ReviewComposerStageResult {
    if (this.destroyed || !text.trim()) return "unavailable";
    // Never overwrite or hide an unresolved delivery failure recovery prompt
    // or an in-flight Insert. Ordinary Clear undo is non-blocking.
    if (this.pendingInsert !== undefined || (this.deliveryRecoveryPending && this.lastRestore.length > 0)) {
      this.showWithoutFocus();
      return "recovery_pending";
    }
    const existing = this.textValue;
    const wasOpen = this.openState;
    const rawSelectionEnd = typeof this.textarea.selectionEnd === "number"
      ? this.textarea.selectionEnd
      : existing.length;
    const prevScrollTop = wasOpen ? this.textarea.scrollTop : 0;
    const wasNearBottom = wasOpen
      && (this.textarea.scrollHeight - this.textarea.clientHeight - prevScrollTop <= 8);
    const computed = opts?.placement === "inline"
      ? insertInlineComposerText(existing, text, rawSelectionEnd)
      : (() => {
        const trimmed = text.trimEnd();
        const blockNext = existing.length === 0
          ? trimmed
          : existing.endsWith("\n\n")
            ? `${existing}${trimmed}`
            : existing.endsWith("\n")
              ? `${existing}\n${trimmed}`
              : `${existing}\n\n${trimmed}`;
        return Object.freeze({ next: blockNext, caret: blockNext.length, usedBlock: true });
      })();
    const next = computed.next;
    const targetCaret = computed.caret;

    const availability = this.options.availability();
    if (!this.fitsDraft(next)) {
      return "too_large";
    }

    this.setHistoryOpen(false);
    this.resetHistoryBrowse();
    if (computed.usedBlock) {
      this.replacedDraftUndo = "";
    }
    this.showWithoutFocus();
    this.setText(next);
    if (!computed.usedBlock) {
      // Mutating draft content inline disarms any armed multiline guard so the
      // next Insert press cannot send unreviewed changed text under an old arm.
      this.guardArmedAt = 0;
      this.contentState = availability.canInject ? "draft" : "blocked";
    } else if (this.contentState !== "guard") {
      // Preserve an active multiline guard on block append; otherwise promote empty/sent -> draft/blocked.
      this.contentState = availability.canInject ? "draft" : "blocked";
    }
    const persisted = this.flushStoredDraft(true);
    this.render();
    this.scheduleInsetPublication();
    if (opts?.focus) {
      opts.beforeFocus?.();
      this.textarea.focus({ preventScroll: true });
    }
    try {
      this.textarea.setSelectionRange(targetCaret, targetCaret);
    } catch { /* ignore */ }
    if (!computed.usedBlock) {
      if (targetCaret >= next.length) {
        this.textarea.scrollTop = this.textarea.scrollHeight;
      } else if (wasOpen && !wasNearBottom) {
        this.textarea.scrollTop = prevScrollTop;
      } else if (this.textarea.scrollHeight > this.textarea.clientHeight) {
        const ratio = targetCaret / Math.max(1, next.length);
        this.textarea.scrollTop = Math.max(
          0,
          Math.floor(ratio * this.textarea.scrollHeight - this.textarea.clientHeight / 2),
        );
      }
    }
    return persisted ? "staged_durable" : "staged_ephemeral";
  }

  /** Adds an explicitly chosen or dropped file/image through the same staging
   * and cancellation path as a file-picker attachment. It never sends terminal input. */
  addClipboardImage(file: File): boolean {
    if (this.destroyed || !this.stageImage || this.attachments.length >= MAX_COMPOSER_ATTACHMENTS) return false;
    this.stageFile(file);
    this.showWithoutFocus();
    return true;
  }

  addClipboardRefusedImage(refused: File | undefined): boolean {
    if (this.destroyed || !this.stageImage) return false;
    this.addRefusedAttachment(refused);
    this.showWithoutFocus();
    return true;
  }

  closeFromTrustedEvent(event: Event): boolean {
    if (!event.isTrusted || this.destroyed) return false;
    event.preventDefault();
    this.setOpen(false);
    this.options.refocusTerminal();
    return true;
  }

  /** Re-reads whether staged attachments can be previewed. */
  refreshAttachmentPreview(): void {
    if (!this.destroyed) this.renderAttachments();
  }

  refreshAvailability(): void {
    if (this.destroyed) return;
    if (this.hasInsertableContent() && !this.options.availability().canInject && this.contentState !== "guard") {
      this.contentState = "blocked";
    } else if (this.contentState === "blocked") {
      this.contentState = this.hasInsertableContent() ? "draft" : "empty";
    }
    this.render();
  }

  /** Apply one document-global composer face without moving focus or selection. */
  applyFontSize(size: number): void {
    if (this.destroyed) return;
    const sizeChanged = this.fontSize !== size;
    this.fontSize = size;
    if (!sizeChanged) {
      this.options.page.style.setProperty("--persea-composer-font-size", `${size}px`);
      this.options.page.dataset.composerFont = String(size);
      return;
    }
    const selectionStart = this.textarea.selectionStart;
    const selectionEnd = this.textarea.selectionEnd;
    const selectionDirection = this.textarea.selectionDirection;
    const scrollTop = this.textarea.scrollTop;
    const scrollLeft = this.textarea.scrollLeft;
    const value = this.textarea.value;
    const interactionGeneration = this.typographyInteractionGeneration;
    const gestureActive = this.textareaGestureActive();
    this.options.page.style.setProperty("--persea-composer-font-size", `${size}px`);
    this.options.page.dataset.composerFont = String(size);
    const restore = () => {
      if (this.destroyed) return;
      this.textarea.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
      this.textarea.scrollTop = scrollTop;
      this.textarea.scrollLeft = scrollLeft;
    };
    restore();
    this.remeasureInset();
    // Auto-grow runs on the next layout frame and can make the browser reveal
    // the selection again. Restore the operator's scroll after that reflow too.
    if (this.typographyRestoreFrame !== undefined) window.cancelAnimationFrame(this.typographyRestoreFrame);
    this.typographyRestoreFrame = window.requestAnimationFrame(() => {
      this.typographyRestoreFrame = undefined;
      if (gestureActive || this.textareaGestureActive()
        || this.typographyInteractionGeneration !== interactionGeneration
        || this.textarea.value !== value
        || this.textarea.selectionStart !== selectionStart
        || this.textarea.selectionEnd !== selectionEnd
        || this.textarea.selectionDirection !== selectionDirection) return;
      restore();
    });
  }

  /** Intentional product navigation wins over a pending typography repair.
   * Layout preservation writes stay internal and do not use this method. */
  scrollDraftTo(top: number, left: number): void {
    if (this.destroyed) return;
    this.noteTypographyInteraction();
    this.textarea.scrollTop = top;
    this.textarea.scrollLeft = left;
  }

  instrumentation(): ComposerInstrumentation {
    const text = this.text();
    return Object.freeze({
      open: this.openState,
      draftLength: text.length,
      lines: text.length === 0 ? 0 : text.split("\n").length,
      sends: this.sends,
      guardTrips: this.guardTrips,
      restores: this.restores,
      storageWrites: this.storageWrites,
      storageFailures: this.storageFailures,
      mode: this.mode,
      size: this.size,
      attachments: this.attachments.length,
      attachmentUploads: this.attachmentUploads,
      attachmentFailures: this.attachmentFailures,
      attachmentBytesTotal: this.attachmentBytesTotal,
    });
  }

  appliedInsetPx(): number {
    return this.appliedInset;
  }

  focusScrollSnapshot(): Readonly<Record<string, unknown>> {
    const rect = (element: Element | null): Readonly<Record<string, number>> | null => {
      if (!element) return null;
      const value = element.getBoundingClientRect();
      return Object.freeze({
        top: value.top, right: value.right, bottom: value.bottom, left: value.left,
        width: value.width, height: value.height,
      });
    };
    const cssInset = Number.parseFloat(getComputedStyle(this.options.page).getPropertyValue("--persea-composer-inset"));
    return Object.freeze({
      composer: Object.freeze({
        open: this.openState,
        size: this.size,
        panelRect: rect(this.panel),
        textarea: Object.freeze({
          rect: rect(this.textarea),
          scrollTop: this.textarea.scrollTop,
          scrollHeight: this.textarea.scrollHeight,
          clientHeight: this.textarea.clientHeight,
          valueLength: this.textarea.value.length,
          selectionStart: this.textarea.selectionStart,
          selectionEnd: this.textarea.selectionEnd,
        }),
      }),
      inset: Object.freeze({
        measuredComposerHeight: this.openState ? Math.max(0, Math.round(this.panel.getBoundingClientRect().height)) : 0,
        publishedInsetPx: this.appliedInset,
        insetBudgetPx: Math.max(0, this.options.insetBudget()),
        cssPublishedInsetPx: Number.isFinite(cssInset) ? Math.max(0, cssInset) : 0,
        publicationCount: this.insetPublicationCount,
        publicationFramePending: this.measureFrame !== undefined,
      }),
    });
  }

  onFocusScrollEvent(listener: (event: ComposerFocusScrollEvent) => void): () => void {
    this.focusScrollListeners.add(listener);
    return () => { this.focusScrollListeners.delete(listener); };
  }

  private emitFocusScroll(event: ComposerFocusScrollEvent): void {
    for (const listener of this.focusScrollListeners) {
      try { listener(event); } catch { /* diagnostic observation cannot alter Composer behavior */ }
    }
  }

  volatileContentKind(): "none" | "attachments" | "text" | "both" {
    if (this.destroyed) return "none";
    if (this.draftDirty) {
      // Settle any debounced persistence before reporting durability so a newly
      // pasted oversized draft or storage failure is detected immediately, and a
      // draft edited back below the limit clears stale degraded state.
      this.flushStoredDraft();
    }
    const hasAttachments = this.attachments.length > 0;
    const hasNonDurableText = (this.storageDegraded && this.textValue.length > 0)
      || hasUnstoredComposerPrompt(this.currentScope, { retry: true })
      || [this.replacedDraftUndo, this.lastRestoreStashedDraft].some((text) => text.trim() !== "" && !this.listsPrompt(text));
    if (hasAttachments && hasNonDurableText) return "both";
    if (hasAttachments) return "attachments";
    if (hasNonDurableText) return "text";
    return "none";
  }

  volatileContentToken(): string {
    const kind = this.volatileContentKind();
    if (kind === "none") return "";
    return `${kind}:${this.volatileMutationSeq}:${this.attachments.length}:${this.textValue.length}`;
  }

  hasVolatileContent(): boolean {
    return this.volatileContentKind() !== "none";
  }

  destroy(): void {
    if (this.destroyed) return;
    this.dictation?.destroy();
    this.settleDrag();
    this.setHistoryOpen(false);
    this.flushStoredDraft();
    this.keepUnsentText(this.currentScope);
    this.removeInset(false);
    this.destroyed = true;
    this.scopeGeneration += 1;
    this.clearAttachments();
    this.insetGeneration += 1;
    this.cancelSave();
    if (this.historyClearConfirmTimer !== undefined) window.clearTimeout(this.historyClearConfirmTimer);
    if (this.historyCopyResetTimer !== undefined) window.clearTimeout(this.historyCopyResetTimer);
    if (this.measureFrame !== undefined) window.cancelAnimationFrame(this.measureFrame);
    if (this.focusRevealFrame !== undefined) window.cancelAnimationFrame(this.focusRevealFrame);
    if (this.typographyRestoreFrame !== undefined) window.cancelAnimationFrame(this.typographyRestoreFrame);
    this.resizeObserver?.disconnect();
    this.unsubscribeHistory();
    this.unsubscribeStagedFiles();
    window.removeEventListener("storage", this.onWindowStorage);
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    window.removeEventListener("blur", this.endTextareaGestures);
    window.removeEventListener("pagehide", this.onPageHide);
    window.removeEventListener("pageshow", this.onPageShow);
    this.textarea.removeEventListener("blur", this.onTextareaBlur);
    this.textarea.removeEventListener("input", this.onInput);
    this.textarea.removeEventListener("compositionstart", this.onComposition);
    this.textarea.removeEventListener("compositionend", this.onComposition);
    this.textarea.removeEventListener("keydown", this.onTextareaKeydown);
    this.textarea.removeEventListener("focus", this.onTextareaFocus);
    this.textarea.removeEventListener("pointerdown", this.onTextareaPointerDown);
    this.textarea.removeEventListener("touchstart", this.onTextareaTouchStart);
    this.textarea.removeEventListener("scroll", this.onTextareaScroll);
    this.textarea.removeEventListener("lostpointercapture", this.onTextareaPointerEnd);
    document.removeEventListener("pointerup", this.onTextareaPointerEnd, true);
    document.removeEventListener("pointercancel", this.onTextareaPointerEnd, true);
    document.removeEventListener("touchend", this.onTextareaTouchEnd, true);
    document.removeEventListener("touchcancel", this.onTextareaTouchEnd, true);
    this.textareaPointers.clear();
    this.textareaTouches.clear();
    this.textarea.removeEventListener("wheel", this.onTextareaScrollIntent);
    this.textarea.removeEventListener("touchmove", this.onTextareaScrollIntent);
    this.textarea.removeEventListener("paste", this.onPaste);
    this.sendButton.removeEventListener("keydown", this.onSendButtonKeydown, true);
    this.sendButton.removeEventListener("keyup", this.onSendButtonKeyup, true);
    this.sendButton.removeEventListener("blur", this.onSendButtonBlur);
    for (const type of SHIFT_HINT_BUTTON_EVENTS) this.sendButton.removeEventListener(type, this.onShiftHint);
    window.removeEventListener("keydown", this.onShiftHint, true);
    window.removeEventListener("keyup", this.onShiftHint, true);
    window.removeEventListener("blur", this.releaseShiftHint);
    this.fileInput?.removeEventListener("change", this.onFileInputChange);
    for (const cleanup of this.historyActivationCleanups.splice(0)) cleanup();
    for (const id of [...this.chips.keys()]) this.dropChip(id);
    for (const cleanup of this.activationCleanups.splice(0)) cleanup();
    this.grip.removeEventListener("pointerdown", this.onGripPointerDown);
    this.grip.removeEventListener("pointermove", this.onGripPointerMove);
    this.grip.removeEventListener("pointerup", this.onGripPointerEnd);
    this.grip.removeEventListener("pointercancel", this.onGripPointerEnd);
    this.grip.removeEventListener("keydown", this.onGripKeydown);
    this.historyPopover.remove();
    this.panel.remove();
  }

  blocksTerminalFocus(): boolean {
    const active = document.activeElement;
    return !!this.dictation?.busy || this.options.dock.contains(active) || this.historyPopover.contains(active);
  }

  /** Like blocksTerminalFocus, and moves the focus to a running dictation. */
  keepsFocus(): boolean {
    if (!this.blocksTerminalFocus()) return false;
    if (!this.options.dock.contains(document.activeElement)) this.dictation?.focusControls();
    return true;
  }

  syncDictationControl(reconnecting: boolean): void {
    this.dictation?.syncAvailability(reconnecting);
  }

  cancelDictation(): void {
    this.dictation?.cancelActive();
  }

  setPresented(presented: boolean): void {
    if (this.destroyed || this.presented === presented) return;
    if (!presented) {
      this.cancelDictation();
      this.setHistoryOpen(false);
      if (this.openState && this.panel.isConnected) {
        this.parkedScrollTop = this.textarea.scrollTop;
        this.parkedScrollLeft = this.textarea.scrollLeft;
      }
      this.presented = false;
      if (this.measureFrame !== undefined) {
        window.cancelAnimationFrame(this.measureFrame);
        this.measureFrame = undefined;
      }
      if (this.focusRevealFrame !== undefined) {
        window.cancelAnimationFrame(this.focusRevealFrame);
        this.focusRevealFrame = undefined;
      }
      return;
    }
    this.presented = true;
    if (this.openState && this.panel.isConnected) {
      if (this.parkedScrollTop !== undefined) this.textarea.scrollTop = this.parkedScrollTop;
      if (this.parkedScrollLeft !== undefined) this.textarea.scrollLeft = this.parkedScrollLeft;
      this.scheduleAutoGrow();
    }
  }

  remeasureInset(): void {
    if (this.destroyed || !this.presented || !this.openState || !this.panel.isConnected) return;
    this.syncPaneOffsets();
    // The dock itself is observed. A detail reveal isn't a viewport change.
    if (this.holdDictationHeight && this.textarea.clientWidth === this.measuredEditorWidth
      && this.panel.style.getPropertyValue("--persea-composer-inset-budget") === `${Math.floor(this.options.insetBudget())}px`) return;
    this.scheduleAutoGrow();
  }

  private syncPaneOffsets(): void {
    if (!this.dictation) return;
    // Drawers are viewport-wide overlays. Subtract the space outside this
    // terminal before reserving any of a split pane's own width.
    const pane = this.options.page.getBoundingClientRect();
    const style = this.options.dock.style;
    style.setProperty("--composer-pane-left", pane.left + "px");
    style.setProperty("--composer-pane-right", window.innerWidth - pane.right + "px");
  }

  applyPreferences(preferences: PreferencesV1): void {
    if (this.destroyed) return;
    const prevDensity = this.density;
    const prevSize = this.size;
    const prevPercent = this.resizePercent;
    this.density = preferences.composer.density;
    this.mode = "code";
    this.syncResizeTarget(preferences);
    if (this.density !== prevDensity || this.size !== prevSize || this.resizePercent !== prevPercent) {
      this.scheduleAutoGrow();
    }
    this.render();
  }

  private button(
    text: string,
    label: string,
    listener: EventListener,
    restoreFocus: () => void,
  ): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "attachment-page__button";
    button.textContent = text;
    button.setAttribute("aria-label", label);
    button.title = label;
    bindKeyboardPreservingActivation(
      button,
      (event) => {
        if (this.dictation?.blocksTap(event)) return;
        this.closeOverflow?.();
        listener(event);
      },
      restoreFocus,
      () => !this.destroyed,
      this.options.interactionGeneration,
    );
    return button;
  }

  // Keep the original buttons and their activation fences in both layouts.
  // Container width, including split-pane changes, determines what fits.
  private installCompactActions(bar: DictationBar, header: HTMLElement): void {
    const more = this.moreButton = document.createElement("button");
    more.type = "button";
    more.className = "attachment-page__button composer-more";
    more.setAttribute("aria-label", more.title = "More composer actions");
    more.textContent = "…";
    more.hidden = true;
    const menu = document.createElement("div");
    menu.id = this.panel.id + "-more";
    menu.className = "composer-overflow";
    menu.setAttribute("role", "group");
    menu.setAttribute("aria-label", "More composer actions");
    more.setAttribute("aria-controls", menu.id);
    header.append(more);
    bar.normal.append(menu);
    const native = Object.hasOwn(HTMLElement.prototype, "popover");
    const isOpen = () => native ? menu.matches(":popover-open") : !menu.hidden;
    const close = this.closeOverflow = () => {
      if (!isOpen()) return;
      if (native) menu.hidePopover();
      else {
        menu.hidden = true;
        more.setAttribute("aria-expanded", "false");
      }
    };
    const listeners = new AbortController();
    const { signal } = listeners;
    if (native) {
      menu.popover = "auto";
      more.popoverTargetElement = menu;
    } else {
      menu.hidden = true;
      more.setAttribute("aria-expanded", "false");
      this.activationCleanups.push(bindTapActivation(more, () => {
        if (isOpen()) return close();
        menu.hidden = false;
        more.setAttribute("aria-expanded", "true");
      }, () => {}, () => !this.destroyed && !bar.busy, this.options.interactionGeneration));
      document.addEventListener("pointerdown", event => {
        if (event.target instanceof Node && !more.contains(event.target) && !menu.contains(event.target)) close();
      }, { capture: true, signal });
    }
    this.panel.addEventListener("keydown", event => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229 || !isOpen()) return;
      event.preventDefault();
      event.stopPropagation();
      close();
      more.focus({ preventScroll: true });
    }, { capture: true, signal });

    const secondary = [this.fixButton, this.restoreButton, this.clearButton];
    const controls = [this.closeButton, this.historyButton, bar.undoButton, ...secondary, this.newButton,
      bar.mic, ...(this.attachButton ? [this.attachButton] : []), this.sendButton];
    let last = "";
    let layout = "full";
    this.layoutFooter = () => {
      if (bar.busy || !this.openState || !bar.slot.isConnected) return;
      const width = bar.slot.getBoundingClientRect().width;
      if (!width) return;
      const receipt = this.contentState === "sent" && !this.panel.dataset.sentReopened;
      const visible = controls.filter(button => !button.hidden);
      const signature = [width, receipt, ...visible.map(b => b.className + b.textContent)].join("|");
      if (last === signature) return;
      last = signature;

      // A closed popover has no rectangles. Measure the same buttons with
      // their current labels in a single intrinsic, off-flow row. Never move
      // the actual focused control just to find out whether it fits.
      const probe = document.createElement("div");
      probe.className = "composer-measure";
      probe.inert = true;
      const copies = new Map(visible.map(b => [b, b.cloneNode(true) as HTMLButtonElement]));
      probe.append(...copies.values());
      bar.normal.append(probe);
      const full = probe.getBoundingClientRect().width;
      const sendWidth = copies.get(this.sendButton)?.getBoundingClientRect().width ?? 0;
      probe.remove();
      bar.slot.style.setProperty("--insert-zone", Math.ceil(sendWidth) + "px");

      // Keep Undo, Mic and Insert together. Move Close, then Attach, into
      // More only if even the compact set of 44px targets won't fit.
      const compact = !receipt && full > width;
      let needed = sendWidth + 48 * (1 + [this.closeButton, bar.undoButton, bar.mic, this.attachButton]
        .filter(b => b && !b.hidden).length);
      const moveClose = compact && needed > width;
      if (moveClose) needed -= 48;
      const moveAttach = compact && needed > width;
      const next = moveAttach ? "tiny" : moveClose ? "small" : compact ? "compact" : "full";
      if (next === layout) return;
      const focused = document.activeElement;
      const owned = focused instanceof HTMLButtonElement && bar.normal.contains(focused);
      layout = next;
      close();
      more.hidden = !compact;
      if (compact) menu.append(this.historyButton, ...secondary);
      else {
        header.append(this.historyButton);
        bar.undoButton.after(...secondary);
      }
      if (moveClose) menu.prepend(this.closeButton);
      else header.prepend(this.closeButton);
      if (this.attachButton) {
        if (moveAttach) menu.append(this.attachButton);
        else this.sendButton.before(this.attachButton);
      }
      if (owned && (focused !== document.activeElement || !focused.getClientRects().length)) {
        const target = focused.getClientRects().length ? focused : compact ? more
          : !this.historyButton.hidden ? this.historyButton : this.closeButton;
        target.focus({ preventScroll: true });
      }
    };
    const observer = new ResizeObserver(this.layoutFooter);
    observer.observe(bar.slot);
    this.activationCleanups.push(() => { observer.disconnect(); listeners.abort(); });
  }

  private text(): string {
    return this.textValue;
  }

  private setText(value: string): void {
    if (this.textValue !== value) {
      this.volatileMutationSeq += 1;
      this.holdDictationHeight = this.dictation?.inserting ?? false;
      this.dictation?.edited();
    }
    this.textValue = value;
    if (this.textarea.value !== value) this.textarea.value = value;
  }

  // Whether the draft has anything to insert: text, or at least one STAGED
  // image (a draft of zero text and one staged image is a legitimate prompt
  // opener). failed and uploading chips contribute nothing here.
  private hasInsertableContent(): boolean {
    return this.textValue.length > 0 || stagedCount(this.attachments) > 0;
  }

  // The full pasteable serialization: normalized text first, then each
  // staged path after exactly one space, plus a compact remaining-TTL hint
  // when staged attachments carry server expiry timestamps.
  private composedText(nowMs = Date.now()): string {
    return serializeComposerSegments([
      Object.freeze({ kind: "text" as const, value: this.textValue }),
      ...stagedArtifactSegments(this.attachments),
    ], nowMs);
  }

  // Left open, or with a draft that the operator has not closed it on.
  private opensByItself(): boolean {
    return readComposerSessionOpen(this.currentScope)
      || (this.textValue.length > 0 && !readComposerSessionClosed(this.currentScope));
  }

  private setOpen(open: boolean, persistScope = true): void {
    if (this.openState === open) return;
    if (persistScope && this.currentScope !== undefined) {
      saveComposerSessionOpen(this.currentScope, open);
      saveComposerSessionClosed(this.currentScope, !open && this.textValue.length > 0);
    }
    this.openState = open;
    if (!open) this.closeOverflow?.();
    this.panel.hidden = !open;
    this.panel.dataset.open = open ? "true" : "false";
    if (open) {
      this.syncPaneOffsets();
      composerSync()?.opened();
    }
    if (!open) {
      this.dictation?.reset();
      this.setHistoryOpen(false);
      this.resetHistoryBrowse();
      delete this.panel.dataset.sentReopened;
      this.flushStoredDraft();
    }
    this.options.onOpenChange?.(open);
    this.render();
    if (open) this.scheduleInsetPublication();
    else this.removeInset();
  }

  private fitsDraft(value: string): boolean {
    const serialized = serializeComposerSegments([
      { kind: "text", value }, ...stagedArtifactSegments(this.attachments),
    ], Date.now());
    return pasteFrameBytes(normalizeComposedText(serialized), this.options.availability().bracketedPasteMode)
      <= MAX_COMPOSER_INPUT_BYTES;
  }

  private send(event: Event, refocusTerminal = true, flattenLines = false): void {
    if (this.dictation?.busy || this.dictation?.blocksTap(event)) { event.preventDefault(); return; }
    if (!event.isTrusted || this.destroyed) return;
    this.dictation?.clearNotice();
    event.preventDefault();
    // A held Insert changes nothing: the pending one still owns the
    // composer's delivery state.
    if (this.pendingInsert) {
      this.render("Waiting for the last Insert to reach the terminal.");
      return;
    }
    const availability = this.options.availability();
    if (!availability.canInject) {
      this.contentState = "blocked";
      this.render(availability.reason);
      return;
    }
    const uploadBlock = attachmentUploadBlockReason(this.attachments);
    if (uploadBlock !== undefined) {
      this.render(uploadBlock);
      return;
    }
    // Check whether any staged file outlived its server TTL before inserting
    // a path that may already have been reaped.
    const now = Date.now();
    let expiredCount = 0;
    for (const attachment of this.attachments) {
      if (attachment.status !== "staged" || !attachment.expiresAt) continue;
      const expiryMs = Date.parse(attachment.expiresAt);
      if (Number.isFinite(expiryMs) && expiryMs <= now) {
        this.expireAttachment(attachment);
        expiredCount += 1;
      }
    }
    if (expiredCount > 0) {
      this.render();
      return;
    }
    // composedText() already normalizes the text segment BEFORE appending
    // staged paths, and its result is a fixed point of normalizeComposedText,
    // so nothing here needs a second pass.
    const normalized = this.composedText(now);
    if (normalized.length === 0) {
      this.contentState = "empty";
      this.render();
      return;
    }
    const payload = flattenLines ? normalized.replace(/\s*\n\s*/g, " ").trim() : normalized;
    const pressEnter = asksForEnter(event);
    if (pressEnter && payload.trim().length === 0) {
      this.render("The draft is only spaces \u2014 nothing to run.");
      return;
    }
    if (payload.length === 0) {
      this.contentState = "empty";
      this.render();
      return;
    }
    if (!flattenLines && needsMultilinePasteGuard(payload, availability.bracketedPasteMode)) {
      if (this.contentState === "guard") {
        // Second press confirms — ignore a key still held from arming on the
        // focused Insert button, or any press within 400 ms (a held Ctrl+Enter
        // never gets here: onTextareaKeydown drops its repeats).
        if (this.sendButtonArmedWhileHeld
          || (now - this.guardArmedAt) < COMPOSER_GUARD_CONFIRM_DELAY_MS) {
          return;
        }
      } else {
        this.contentState = "guard";
        this.guardArmedAt = now;
        this.guardTrips += 1;
        if (this.sendButtonHeldKey !== undefined) this.sendButtonArmedWhileHeld = true;
        this.render();
        return;
      }
    }
    this.guardArmedAt = 0;
    this.sendButtonArmedWhileHeld = false;
    // The restore slot holds the text only: a staged path could outlive its
    // TTL, and restoring a chip whose file may be gone would lie. If the
    // operator loaded a history prompt over an unsent draft, keep that unsent
    // draft on pending so a confirmed Insert still lets Restore bring it back.
    const pending: InsertInFlight = Object.freeze({
      id: newComposerHistoryId(now),
      startedAt: now,
      draftAt: this.lastSyncedDraftAt,
      text: normalizeComposedText(this.text()),
      images: stagedCount(this.attachments),
      scope: this.currentScope ?? "",
      stashedDraft: this.replacedDraftUndo,
      enter: pressEnter,
      ...(this.currentScope === undefined ? {} : composerInsertSync(this.currentScope)),
    });
    this.pendingInsert = pending;
    this.deliveryNotice = "";
    this.setHistoryOpen(false);
    this.resetHistoryBrowse();
    // Before the terminal can have it: from here on a crash must find it.
    const held = pending.scope === "" || pending.text.trim() === "" || holdComposerInsert(pending);
    const result = this.options.inject(payload, event, (delivery) => this.delivered(pending, delivery), pressEnter);
    if (result !== "SENT") {
      releaseComposerInsert(pending.id);
      this.pendingInsert = undefined;
      this.contentState = "blocked";
      // Settle any pending debounced draft flush BEFORE showing the refusal
      // notice so a timer firing 100ms later cannot overwrite the refusal text.
      this.flushStoredDraft();
      this.render(result === "REFUSED_DESTROYED" ? "This page is closed."
        : result === "NOT_SENT" ? "Not sent \u2014 the connection is not ready. Your text is kept."
          : result === "TOO_LARGE" ? "Too long to insert at once. Your text is kept."
            : "Terminal typing is not available.");
      return;
    }
    this.lastRestore = "";
    this.deliveryRecoveryPending = false;
    this.replacedDraftUndo = "";
    this.lastRestoreStashedDraft = "";
    this.lastRestoreDroppedImages = false;
    this.restoredWithoutImages = false;
    this.lastSentTextLength = Array.from(pending.text).length;
    this.lastSentImages = stagedCount(this.attachments);
    this.setText("");
    this.textarea.style.height = "";
    this.clearAttachments();
    if (held) this.clearStoredDraft();
    else {
      // Storage took no copy. The stored draft stays until the outcome is
      // stored, and Recent prompts shows what only this tab has.
      this.cancelSave();
      this.draftDirty = false;
      this.storageFailures += 1;
      this.recordHistory(() => finishComposerInsert(pending, "uncertain"));
    }
    this.contentState = "sent";
    this.delivery = "pending";
    this.sends += 1;
    this.syncResizeTarget(this.options.preferences());
    this.render();
    if (refocusTerminal) this.options.refocusTerminal();
  }

  // What became of the pending Insert. Only one of which nothing reached the
  // terminal goes back into the draft, and only into the untouched empty
  // draft it left: inserting it again cannot double it. One that may have
  // arrived, whole or in part, stays in Restore so the terminal is checked
  // first. A confirmed Insert never populates Restore — reloading text that
  // is already in the terminal prompt invites accidental double insertion.
  // Once confirmed written and untouched, the composer closes immediately to
  // reclaim terminal height and confirms via an out-of-flow receipt toast.
  private delivered(pending: InsertInFlight, delivery: InputDelivery): void {
    if (this.destroyed || this.pendingInsert !== pending) {
      // The session or the page changed meanwhile, and the Insert is listed
      // under its own session as unknown. Now it is known.
      finishComposerInsert(pending, INSERT_OUTCOMES[delivery]);
      return;
    }
    this.pendingInsert = undefined;
    if (delivery === "written") {
      this.delivery = "written";
      // Never populate Restore with the confirmed-inserted text, but DO retain
      // a previously replaced unsent draft that was never inserted.
      this.lastRestore = pending.stashedDraft;
      this.deliveryRecoveryPending = false;
      this.replacedDraftUndo = "";
      this.lastRestoreStashedDraft = "";
      this.lastRestoreDroppedImages = false;
      this.recordHistory(() => finishComposerInsert(pending, "sent"));
      const summary = formatComposerInsertSummary("Inserted", this.lastSentTextLength, this.lastSentImages, pending.enter);
      const untouched = this.contentState === "sent"
        && this.text().length === 0
        && this.attachments.length === 0
        && this.panel.dataset.sentReopened !== "true";
      if (untouched && this.options.onInsertConfirmed) {
        this.contentState = "empty";
        delete this.panel.dataset.sentReopened;
        this.setOpen(false);
        this.options.onInsertConfirmed(summary, Object.freeze({ offerNew: true }));
      } else {
        if (this.options.onInsertConfirmed && this.contentState === "sent") {
          this.contentState = this.hasInsertableContent() ? "draft" : "empty";
          delete this.panel.dataset.sentReopened;
        }
        this.render();
        this.options.onInsertConfirmed?.(summary, Object.freeze({ offerNew: false }));
      }
      return;
    }
    this.delivery = "failed";
    const untouched = this.contentState === "sent" && this.text().length === 0 && this.attachments.length === 0
      && this.unseenDraft() === undefined;
    if (delivery === "not_written" && untouched) {
      this.setText(pending.text);
      this.deliveryRecoveryPending = false;
      this.replacedDraftUndo = pending.stashedDraft;
      this.lastRestoreStashedDraft = "";
      this.restoredWithoutImages = pending.images > 0;
      this.contentState = "draft";
      this.draftDirty = true;
      if (!this.flushStoredDraft(true)) this.recordHistory(() => finishComposerInsert(pending, "not_sent"));
      else {
        releaseComposerInsert(pending.id);
        // Another tab can have found it and listed it as unknown.
        this.recordHistory(() => removeComposerHistoryEntry(pending.id));
      }
      this.deliveryNotice = "Not inserted \u2014 nothing reached the terminal. Your text is back.";
    } else {
      this.recordHistory(() => finishComposerInsert(pending, INSERT_OUTCOMES[delivery]));
      this.lastRestore = pending.text;
      this.deliveryRecoveryPending = pending.text.length > 0;
      this.lastRestoreStashedDraft = pending.stashedDraft;
      this.lastRestoreDroppedImages = pending.images > 0;
      this.deliveryNotice = delivery === "not_written"
        ? "Not inserted \u2014 nothing reached the terminal. Restore brings the text back."
        : delivery === "partial"
          ? "Only part of this Insert reached the terminal \u2014 check it before inserting again. Restore brings the text back."
          : pending.enter
            ? "The connection dropped before the terminal confirmed this Insert \u2014 it may already have run. Check before inserting again. Restore brings the text back."
            : "The connection dropped before the terminal confirmed this Insert \u2014 check it before inserting again. Restore brings the text back.";
    }
    if (!this.openState) this.setOpen(true);
    this.render();
  }

  private recordHistory<T>(record: () => T): T {
    this.mutatingHistory = true;
    try {
      return record();
    } finally {
      this.mutatingHistory = false;
    }
  }

  private listsPrompt(text: string): boolean {
    return listComposerHistory({ scope: this.currentScope, filter: "session" }).some((entry) => !entry.draft && entry.text === text);
  }

  // A draft that something else replaces waits in Recent prompts, unless that
  // has the text already. False when only this tab holds it. `moved`: this
  // browser had it before, and moving it does not make it new for the server.
  private listUnsent(text: string, moved = false): boolean {
    const scope = this.currentScope;
    if (text.trim() === "" || this.listsPrompt(text)) return true;
    if (scope === undefined) return false;
    const old = moved || (composerSync() !== undefined && this.isOldDraft(readComposerDraft(scope).draft, text));
    return this.recordHistory(() => recordUnsentComposerPrompt(text, scope, old ? { sync: {} } : undefined));
  }

  private isOldDraft(draft: ComposerDraftRecord | undefined, text: string): boolean {
    return draft?.text === text && draft.storeGen !== composerSync()?.stamp().storeGen;
  }

  // The draft has this text again. It leaves the list once that is stored.
  private unlistRestored(text: string): void {
    if (!this.flushStoredDraft(true)) return;
    for (const { id, state, text: listed } of listComposerHistory({ scope: this.currentScope, filter: "session" })) {
      if (state === "not_sent" && listed === text) this.recordHistory(() => removeComposerHistoryEntry(id));
    }
  }

  // Before the session or the composer goes: an open Insert, and text that only
  // this tab still holds. Text that was cleared is meant to go.
  private keepUnsentText(scope: string | undefined): void {
    const insert = this.pendingInsert;
    this.pendingInsert = undefined;
    if (insert) this.recordHistory(() => finishComposerInsert({ ...insert, scope: insert.scope || (scope ?? "") }, "uncertain"));
    if (this.currentScope !== undefined) {
      if (this.storageDegraded) this.listUnsent(this.textValue);
      return;
    }
    // Without a session, nothing could list what a history prompt replaced.
    for (const text of [insert?.stashedDraft ?? "", this.replacedDraftUndo, this.lastRestoreStashedDraft]) {
      if (text !== "") this.recordHistory(() => recordUnsentComposerPrompt(text, scope));
    }
  }

  private render(forcedStatus?: string): void {
    const text = this.text();
    const hasContent = this.hasInsertableContent();
    const availability = this.options.availability();
    if (!hasContent && this.contentState !== "sent") {
      this.contentState = "empty";
      this.guardArmedAt = 0;
    } else if (this.contentState === "guard" && !needsMultilinePasteGuard(this.composedText(), availability.bracketedPasteMode)) {
      this.contentState = availability.canInject ? "draft" : "blocked";
      this.guardArmedAt = 0;
    } else if (hasContent && this.contentState !== "guard" && !availability.canInject) {
      this.contentState = "blocked";
    } else if (hasContent && (this.contentState === "empty" || this.contentState === "sent" || (this.contentState === "blocked" && availability.canInject))) {
      this.contentState = "draft";
    }
    if (this.contentState !== "sent") delete this.panel.dataset.sentReopened;
    this.panel.dataset.content = this.contentState;
    this.panel.dataset.mode = this.mode;
    this.panel.dataset.size = this.size;
    const storageHint = this.storageDegraded && this.textValue.length > 0 && this.contentState !== "sent"
      ? "Draft held in this tab only"
      : hasUnstoredComposerPrompt(this.currentScope) ? "Recent prompts has text held in this tab only" : "";
    const syncHint = this.currentScope !== undefined && this.textValue.length > 0 && composerSync()?.draftOnlyHere(this.currentScope) ? ONLY_HERE : "";
    const punctuationHint = SMART_PUNCTUATION.test(text) ? "Smart punctuation found" : "";
    const uploadHint = attachmentUploadBlockReason(this.attachments) ?? "";
    const failureHint = attachmentFailureStatus(this.attachments);
    const restoreHint = this.restoredWithoutImages ? "Restored text only \u2014 attachments were not restored" : "";
    let stateStatus = "";
    if (forcedStatus) stateStatus = forcedStatus;
    else if (this.contentState === "guard") stateStatus = availability.canInject ? "Line breaks may act as Enter here." : availability.reason;
    else if (this.contentState === "blocked") stateStatus = availability.reason;
    else if (this.contentState === "sent" && this.delivery !== "failed") {
      const verb = this.delivery === "pending" ? "Inserting" : "Inserted";
      stateStatus = formatComposerInsertSummary(verb, this.lastSentTextLength, this.lastSentImages);
    }
    const pendingHint = this.pendingInsert && this.contentState !== "sent" ? "Waiting for the last Insert to reach the terminal" : "";
    this.status.value = [this.deliveryNotice, stateStatus, pendingHint, uploadHint, failureHint, restoreHint, punctuationHint, storageHint, syncHint].filter(Boolean).join(" \u00b7 ");
    // A phrase or its Undo can introduce or remove the sole punctuation
    // hint. Keep its original footprint until the editor is remeasured.
    if (!this.holdDictationHeight || this.status.value !== punctuationHint) {
      this.status.hidden = this.status.value === "";
    }
    this.fixButton.hidden = punctuationHint === "";
    const inGuard = this.contentState === "guard";
    this.guardActions.hidden = !inGuard || !availability.canInject;
    this.joinButton.hidden = !inGuard || !availability.canInject;
    if (this.dictation) {
      if (this.dictation.busy) this.closeOverflow?.();
      this.dictation.mic.hidden = !!this.pendingInsert || (this.contentState === "sent" && !this.panel.dataset.sentReopened);
    }
    this.joinButton.disabled = this.dictation?.busy || !hasContent || !availability.canInject || uploadHint !== "" || this.pendingInsert !== undefined;
    this.newButton.hidden = !(this.contentState === "sent"
      && this.delivery === "written"
      && this.pendingInsert === undefined
      && this.panel.dataset.sentReopened !== "true");
    const hasDraftUndo = this.replacedDraftUndo.length > 0;
    const showRestore = ((text.length === 0 && this.lastRestore.length > 0) || hasDraftUndo) && this.pendingInsert === undefined;
    this.restoreButton.hidden = !showRestore;
    this.restoreButton.textContent = hasDraftUndo ? "Undo" : "Restore";
    const restoreLabel = hasDraftUndo
      ? "Undo loading recent prompt and restore previous draft"
      : "Restore the last cleared or unconfirmed draft";
    this.restoreButton.setAttribute("aria-label", restoreLabel);
    this.restoreButton.title = restoreLabel;
    const historyCounts = countComposerHistory(this.currentScope);
    const showHistory = historyCounts.all > 0 && this.pendingInsert === undefined && this.contentState !== "sent";
    const historyToggleHadFocus = !showHistory && document.activeElement === this.historyButton;
    this.historyButton.hidden = !showHistory;
    if (!showHistory && this.historyOpen) this.setHistoryOpen(false);
    if (historyToggleHadFocus && this.openState) this.restoreTextareaFocus();
    const hasClearable = text.length > 0 || this.attachments.length > 0;
    this.clearButton.hidden = !hasClearable || this.pendingInsert !== undefined;
    this.clearButton.disabled = !hasClearable || this.pendingInsert !== undefined;
    this.sendButton.disabled = this.dictation?.busy || !hasContent || !availability.canInject || uploadHint !== "" || this.pendingInsert !== undefined;
    this.sendButton.setAttribute("aria-disabled", this.sendButton.disabled ? "true" : "false");
    this.enterPreview = this.wantsEnterPreview();
    this.renderSendLabel();
    if (this.sendButton.disabled || inGuard) this.sendButton.setAttribute("aria-describedby", this.status.id);
    else this.sendButton.removeAttribute("aria-describedby");
    this.renderAttachments();
    if (this.lastDraftPresence !== hasContent) {
      this.lastDraftPresence = hasContent;
      this.options.onDraftPresenceChange?.(hasContent);
    }
    if (!this.dictation?.busy && !this.holdDictationHeight) this.scheduleAutoGrow();
    this.followDeferredDraft();
  }

  private renderSendLabel(): void {
    const inGuard = this.contentState === "guard";
    const enter = this.enterPreview;
    this.panel.dataset.enterPreview = String(enter);
    // The guard label keeps its text: a wider one would move the button.
    this.sendButton.textContent = inGuard ? "Insert anyway"
      : this.symbolic ? (enter ? "\u21b5" : "\u27a4") : (enter ? "Insert \u21b5" : "Insert \u25b8");
    const label = inGuard
      ? (enter ? "Insert the multiline draft anyway and press Enter" : "Insert the multiline draft anyway")
      : (enter ? INSERT_ENTER_LABEL : INSERT_LABEL);
    this.sendButton.setAttribute("aria-label", label);
    this.sendButton.title = enter ? label : `${label}. ${SHIFT_HINT}`;
    this.layoutFooter?.();
  }

  // Chip strip re-render, bounded by the 8-attachment cap. Height changes
  // republish the inset through the panel's existing ResizeObserver \u2014 no new
  // publication mechanism exists here.
  private renderAttachments(): void {
    if (!this.chipStrip) return;
    if (this.attachButton) {
      const full = this.attachments.length >= MAX_COMPOSER_ATTACHMENTS;
      this.attachButton.disabled = full;
      this.attachButton.title = full ? ATTACHMENT_LIMIT_REASON : "Attach files";
      this.attachButton.setAttribute("aria-label", full ? ATTACHMENT_LIMIT_REASON : "Attach files");
    }
    const present = new Set(this.attachments.map((attachment) => attachment.localId));
    for (const id of [...this.chips.keys()]) if (!present.has(id)) this.dropChip(id);
    if (this.attachments.length === 0) delete this.panel.dataset.attachments;
    else this.panel.dataset.attachments = "present";
    this.chipStrip.hidden = this.attachments.length === 0;
    this.attachments.forEach((attachment, index) => {
      const signature = this.chipSignature(attachment);
      let chip = this.chips.get(attachment.localId);
      if (chip?.signature !== signature) {
        const previous = chip;
        chip = this.buildChip(attachment, signature);
        if (previous) previous.element.replaceWith(chip.element);
        else this.chipStrip!.append(chip.element);
        this.dropChip(attachment.localId);
        this.chips.set(attachment.localId, chip);
      }
      this.syncChip(chip, attachment, index);
    });
  }

  private chipSignature(attachment: ComposerAttachment): string {
    return JSON.stringify([attachment.status, attachment.error, canRetryAttachment(attachment), this.previewPath(attachment)]);
  }

  // Retires a chip's event-state fences with its node, so repeated upload
  // renders cannot retain stale control provenance or listener closures.
  private dropChip(localId: string): void {
    const chip = this.chips.get(localId);
    if (!chip) return;
    this.chips.delete(localId);
    for (const cleanup of chip.cleanups) cleanup();
    chip.element.remove();
  }

  private previewPath(attachment: ComposerAttachment): string | undefined {
    return attachment.status === "staged" && this.options.attachmentPreview?.canPreview()
      ? attachment.path
      : undefined;
  }

  private buildChip(attachment: ComposerAttachment, signature: string): ChipView {
    const cleanups: Array<() => void> = [];
    const bind = (button: HTMLButtonElement, activate: (event: MouseEvent) => void): void => {
      cleanups.push(bindGenerationFencedClickActivation(button, activate, () => !this.destroyed, this.options.interactionGeneration));
    };
    const chip = document.createElement("li");
    chip.className = "attachment-page__composer-chip";
    chip.dataset.status = attachment.status;
    if (attachment.status === "uploading") chip.setAttribute("aria-busy", "true");
    const label = document.createElement("span");
    label.className = "attachment-page__composer-chip-label";
    label.textContent = attachment.label;
    label.title = attachmentFileName(attachment.file?.name);
    const size = document.createElement("span");
    size.className = "attachment-page__composer-chip-size";
    const previewPath = this.previewPath(attachment);
    let open: HTMLButtonElement | undefined;
    if (previewPath === undefined) {
      chip.append(label, size);
    } else {
      open = document.createElement("button");
      open.type = "button";
      open.className = "attachment-page__composer-chip-open";
      open.append(label, size);
      // Reading an attachment is an aside: a press leaves focus and selection
      // in the draft.
      open.addEventListener("mousedown", (event) => event.preventDefault());
      bind(open, (event) => this.options.attachmentPreview?.open(previewPath, event));
      chip.append(open);
    }
    if (attachment.status === "uploading") {
      const busy = document.createElement("span");
      busy.className = "attachment-page__composer-chip-busy";
      busy.textContent = "\u27f3";
      chip.append(busy);
    }
    let retry: HTMLButtonElement | undefined;
    if (attachment.status === "failed") {
      const note = document.createElement("span");
      note.className = "attachment-page__composer-chip-note";
      note.textContent = attachment.error ?? imageStagingFailureCopy("network");
      note.title = note.textContent;
      chip.append(note);
      if (canRetryAttachment(attachment)) {
        retry = this.chipButton("Retry");
        bind(retry, () => this.retryAttachment(attachment));
        chip.append(retry);
      }
    }
    const remove = this.chipButton("\u00d7");
    bind(remove, () => this.removeAttachment(attachment));
    chip.append(remove);
    return Object.freeze({
      signature,
      element: chip,
      size,
      ...(open ? { open } : {}),
      ...(retry ? { retry } : {}),
      remove,
      cleanups,
    });
  }

  // The parts that change without replacing a control: the size after an
  // edit, and the position in names like "Remove file 2 of 3".
  private syncChip(chip: ChipView, attachment: ComposerAttachment, index: number): void {
    const size = attachmentSizeLabel(attachment.bytes);
    if (chip.size.textContent !== size) chip.size.textContent = size;
    const position = `file ${index + 1} of ${this.attachments.length}`;
    if (chip.open) labelControl(chip.open, `Preview ${attachmentFileName(attachment.file?.name)}, ${size}`);
    if (chip.retry) labelControl(chip.retry, `Retry ${position}`);
    labelControl(chip.remove, `Remove ${position}`);
  }

  // The server no longer has the file: its time is over, or it made room for
  // others. The path must not reach a prompt any more. Retry uploads the latest
  // text, and is not offered while there may be a newer one than the composer has.
  private expireAttachment(attachment: ComposerAttachment): void {
    if (attachment.status === "staged") this.attachmentFailures += 1;
    attachment.status = "failed";
    attachment.path = undefined;
    attachment.follower?.end();
    attachment.error = canRetryAttachment(attachment)
      ? "Staged file expired \u2014 Retry"
      : "Staged file expired \u2014 re-attach to upload latest text";
  }

  // An attachment was edited from the file preview, here or in another tab. Its
  // path in the draft stays right, but Retry after expiry must upload the text
  // as last saved.
  private syncStagedFile(attachment: ComposerAttachment): void {
    const { follower } = attachment;
    if (this.destroyed || !follower || !this.attachments.includes(attachment)) return;
    this.attachmentBytesTotal += follower.file.size - attachment.bytes;
    attachment.bytes = follower.file.size;
    attachment.file = follower.file;
    if (attachment.status === "staged" && !follower.isGone) {
      this.renderAttachments();
      return;
    }
    this.expireAttachment(attachment);
    this.render();
  }

  private chipButton(text: string): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "attachment-page__composer-chip-button";
    button.textContent = text;
    return button;
  }

  // Removal only forgets the chip locally: a staged server-side file is left
  // to expire on its TTL. A delete endpoint would be a second write primitive
  // and a second authorization surface for a file that expires anyway.
  private removeAttachment(attachment: ComposerAttachment): void {
    if (this.destroyed) return;
    const index = this.attachments.indexOf(attachment);
    if (index === -1) return;
    attachment.abort?.abort();
    this.attachments.splice(index, 1);
    this.render();
    this.restoreTextareaFocus();
  }

  private retryAttachment(attachment: ComposerAttachment): void {
    if (this.destroyed || attachment.status !== "failed" || !attachment.file || !canRetryAttachment(attachment) || !this.attachments.includes(attachment)) return;
    this.startUpload(attachment, attachment.file);
    this.render();
  }

  private stageFile(file: File): void {
    if (this.destroyed || !this.stageImage) return;
    if (this.attachments.length >= MAX_COMPOSER_ATTACHMENTS) {
      this.render(ATTACHMENT_LIMIT_REASON);
      return;
    }
    const attachment: ComposerAttachment = {
      localId: `attachment-${(attachmentSerial += 1)}`,
      file,
      label: attachmentDisplayLabel(file.name),
      bytes: file.size,
      status: "uploading",
    };
    this.attachments.push(attachment);
    this.volatileMutationSeq += 1;
    this.attachmentBytesTotal += file.size;
    this.startUpload(attachment, file);
    this.render();
  }

  // An immediately-failed chip for a pasted image outside the allow-list:
  // the operator always sees where their image went. The File, when the
  // clipboard yielded one, is kept so Retry stays possible after they read
  // the reason (the server re-decides and answers with the same closed copy).
  private addRefusedAttachment(file: File | undefined): void {
    if (this.destroyed) return;
    if (this.attachments.length >= MAX_COMPOSER_ATTACHMENTS) {
      this.render(ATTACHMENT_LIMIT_REASON);
      return;
    }
    this.attachments.push({
      localId: `attachment-${(attachmentSerial += 1)}`,
      file,
      label: attachmentDisplayLabel(file?.name),
      bytes: file?.size ?? 0,
      status: "failed",
      error: PASTED_IMAGE_REFUSAL_COPY,
    });
    this.volatileMutationSeq += 1;
    this.attachmentFailures += 1;
    this.render();
  }

  private startUpload(attachment: ComposerAttachment, file: File): void {
    const stageImage = this.stageImage;
    if (!stageImage) return;
    const controller = new AbortController();
    attachment.status = "uploading";
    attachment.error = undefined;
    attachment.path = undefined;
    attachment.serverId = undefined;
    attachment.expiresAt = undefined;
    attachment.follower = undefined;
    attachment.abort = controller;
    this.attachmentUploads += 1;
    void stageImage(file, controller.signal).then((staged) => {
      if (this.destroyed || controller.signal.aborted || !this.attachments.includes(attachment)) return;
      attachment.status = "staged";
      attachment.path = staged.path;
      attachment.serverId = staged.id;
      attachment.expiresAt = staged.expiresAt;
      attachment.follower = new StagedTextFollower(staged.path, file, () => this.syncStagedFile(attachment));
      attachment.abort = undefined;
      rememberStagedFileName(staged.path, attachmentFileName(file.name));
      this.render();
    }).catch((error: unknown) => {
      if (this.destroyed || controller.signal.aborted || !this.attachments.includes(attachment)) return;
      attachment.status = "failed";
      attachment.error = imageStagingFailureCopy(
        error instanceof ImageStagingError ? error.kind : "network",
        error instanceof ImageStagingError ? error.maxBytes : undefined,
      );
      attachment.abort = undefined;
      this.attachmentFailures += 1;
      this.render();
    });
  }

  private clearAttachments(): void {
    for (const attachment of this.attachments) attachment.abort?.abort();
    this.attachments.length = 0;
  }

  private applyMode(): void {
    // Raw terminal input always: never let mobile autocorrect or smart
    // capitalization silently rewrite commands or identifiers.
    this.mode = "code";
    this.textarea.autocapitalize = "off";
    this.textarea.setAttribute("autocorrect", "off");
    this.textarea.spellcheck = false;
    this.textarea.autocomplete = "off";
  }

  private scheduleAutoGrow(): void {
    if (this.holdDictationHeight) {
      this.holdDictationHeight = false;
      this.status.hidden = this.status.value === "";
    }
    if (this.destroyed || !this.presented || !this.openState || !this.panel.isConnected) return;
    // An inset-only frame shares this slot. Content changes must upgrade it
    // to a full measurement rather than lose the requested auto-grow.
    if (this.measureFrame !== undefined) window.cancelAnimationFrame(this.measureFrame);
    this.measureFrame = window.requestAnimationFrame(() => {
      this.measureFrame = undefined;
      if (this.destroyed || !this.presented || !this.openState || !this.panel.isConnected) return;
      const insetBudget = Math.max(0, Math.floor(this.options.insetBudget()));
      this.panel.style.setProperty("--persea-composer-inset-budget", `${insetBudget}px`);
      if (this.lacksRows(insetBudget)) {
        const width = this.options.dock.clientWidth;
        this.panel.dataset.tight = width < TIGHT_NARROWEST_PX ? "narrowest" : width < TIGHT_NARROW_PX ? "narrow" : "wide";
      } else delete this.panel.dataset.tight;
      this.measuredEditorWidth = this.textarea.clientWidth;
      // Hold the dock's outer height steady while probing textarea `height: auto`.
      // Without this pin, forcing layout at `auto` momentarily shrinks an in-flow
      // dock row on every keystroke in a multi-line draft, expanding the terminal
      // viewport and letting the browser clamp terminal scrollTop upward.
      const dock = this.options.dock;
      const previousDockHeight = dock.getBoundingClientRect().height;
      const previousDockMinHeight = dock.style.minHeight;
      if (previousDockHeight > 0) dock.style.minHeight = `${previousDockHeight}px`;
      try {
        // Measuring at auto height can move the browser's internal scroll anchor.
        // Preserve the current reading position, including an interaction that
        // occurred after a typography change scheduled this measurement, or a
        // scroll offset saved ahead of DOM detach parking.
        const scrollTop = this.parkedScrollTop ?? this.textarea.scrollTop;
        const scrollLeft = this.parkedScrollLeft ?? this.textarea.scrollLeft;
        // The temporary auto height can also clamp the enclosing body's
        // scroll position, hiding a just-revealed disclosure or review.
        const body = this.dictation?.details.parentElement;
        const bodyTop = body?.scrollTop;
        this.parkedScrollTop = undefined;
        this.parkedScrollLeft = undefined;
        this.textarea.style.height = "auto";
        // The percentage the operator dragged the grip to, and the height the
        // panel is actually allowed. The second is not optional: a percentage of
        // the page is a percentage of a box that may extend under the software
        // keyboard, and "Taller" then grows the panel past the screen and takes
        // the chrome row — ⊕ ⌫ ➤ — with it. The budget is measured off the
        // visible band by the page that supplies it.
        //
        // The budget bounds the WHOLE panel, so the textarea may have only what
        // is left after the panel's own chrome. That chrome is measured here,
        // with the textarea at its auto height, rather than assumed: it differs
        // between the two presentations and grows with an attachment strip or a
        // guard row.
        const chrome = Math.max(0, Math.round(
          this.panel.getBoundingClientRect().height - this.textarea.getBoundingClientRect().height,
        ));
        const budgetCap = Math.max(24, insetBudget - chrome);
        const percentCap = this.resizePercent > 0
          ? Math.max(24, Math.round(this.options.page.clientHeight * this.resizePercent / 100))
          : Number.POSITIVE_INFINITY;
        const cap = Math.min(percentCap, budgetCap);
        const height = this.resizePercent > 0 ? cap : Math.min(this.textarea.scrollHeight, cap);
        this.textarea.style.height = `${Math.max(24, height)}px`;
        this.textarea.scrollTop = scrollTop;
        this.textarea.scrollLeft = scrollLeft;
        if (body && bodyTop) body.scrollTop = bodyTop;
      } finally {
        dock.style.minHeight = previousDockMinHeight;
      }
      void this.publishInset();
    });
  }

  /** Whether the buttons would leave a budget with the editor above them. */
  private lacksRows(budget: number): boolean {
    // With dictation all but the buttons scrolls, and one line of the draft is enough.
    if (this.dictation) return budget < TIGHT_BELOW_DICTATION_PX;
    const least = window.matchMedia?.("(pointer: coarse)").matches ? TIGHT_BELOW_TOUCH_PX : TIGHT_BELOW_PX;
    const rows = [this.chipStrip, this.guardActions, ...(window.matchMedia?.("(max-width: 719px)").matches ? [this.status] : [])];
    return budget < rows.reduce((sum, row) => sum + (row?.offsetHeight ? row.offsetHeight + 4 : 0), least);
  }

  private scheduleInsetPublication(): void {
    if (this.destroyed || !this.presented || !this.panel.isConnected || this.measureFrame !== undefined) return;
    this.measureFrame = window.requestAnimationFrame(() => {
      this.measureFrame = undefined;
      if (this.destroyed || !this.presented || !this.panel.isConnected) return;
      void this.publishInset();
    });
  }

  private async publishInset(reveal = true): Promise<void> {
    if (this.destroyed || !this.presented || !this.panel.isConnected) return;
    const measured = this.openState ? Math.max(0, Math.round(this.panel.getBoundingClientRect().height)) : 0;
    const next = Math.min(measured, Math.max(0, this.options.insetBudget()));
    if (next === this.appliedInset || next === this.pendingInset) return;
    const generation = ++this.insetGeneration;
    this.pendingInset = next;
    const stillCurrent = (): boolean => {
      if (this.destroyed || !this.presented || !this.panel.isConnected) return false;
      const measured = this.openState ? Math.max(0, Math.round(this.panel.getBoundingClientRect().height)) : 0;
      const reclamped = Math.min(measured, Math.max(0, this.options.insetBudget()));
      return generation === this.insetGeneration && this.pendingInset === next && reclamped === next;
    };
    const committed = await this.options.commitOverlayInset(next, stillCurrent);
    if (this.destroyed || !this.presented || !this.panel.isConnected || generation !== this.insetGeneration || this.pendingInset !== next) return;
    this.pendingInset = undefined;
    if (!committed) {
      this.scheduleInsetPublication();
      return;
    }
    this.appliedInset = next;
    if (reveal) this.options.revealLiveEdgeForOverlay();
    else this.options.cancelPendingOverlayReveal();
    if (this.focusScrollListeners.size !== 0) {
      this.insetPublicationCount += 1;
      this.emitFocusScroll(Object.freeze({ kind: "composer-inset-publication" }));
    }
  }

  private removeInset(reveal = true): void {
    this.panel.style.removeProperty("--persea-composer-inset-budget");
    if (this.appliedInset === 0 && this.pendingInset === undefined) {
      if (!reveal) this.options.cancelPendingOverlayReveal();
      return;
    }
    void this.publishInset(reveal);
  }

  private scheduleStoredDraft(): void {
    const now = Date.now();
    const unsavedSince = this.unsavedSince ?? now;
    this.cancelSave();
    this.draftDirty = true;
    this.unsavedSince = unsavedSince;
    this.saveTimer = window.setTimeout(() => {
      this.flushStoredDraft();
      this.followDeferredDraft();
    }, Math.max(0, Math.min(SAVE_DEBOUNCE_MS, unsavedSince + SAVE_MAX_WAIT_MS - now)));
  }

  // One timer serves both limits, the pause and the longest wait.
  private cancelSave(): void {
    if (this.saveTimer !== undefined) window.clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    this.unsavedSince = undefined;
  }

  // Later than what this tab last stored or saw, also when the clock was set back.
  private nextSavedAt(): number {
    return Math.max(Date.now(), this.lastSyncedDraftAt + 1);
  }

  private flushStoredDraft(force = false): boolean {
    this.cancelSave();
    // Never let an unmodified or empty sibling tab erase or resurrect a draft
    // written or sent by another tab on the same session incarnation.
    if (!force && !this.draftDirty && !this.draftWasEvicted()) {
      return !this.storageDegraded;
    }
    const edited = force || this.draftDirty;
    const wasDegraded = this.storageDegraded;
    const text = this.text();
    if (text.length === 0) {
      this.clearStoredDraft();
      return true;
    }
    if (this.currentScope === undefined) {
      this.storageDegraded = true;
      if (!wasDegraded) this.render();
      return false;
    }
    // Both tabs were edited at once: this text replaces the other one, which
    // stays in Recent prompts.
    const unseen = this.unseenDraft();
    const replaces = unseen !== undefined && unseen.text !== text;
    if (replaces) this.listUnsent(unseen.text);
    if (unseen) this.noteStoredDraft(unseen);
    this.draftDeferred = false;
    const savedAt = this.nextSavedAt();
    const result = saveComposerDraft(this.currentScope, {
      text, mode: this.mode, size: this.size, savedAt, seenAt: this.seenDraftAt, ...(edited ? {} : { dirty: false }),
    });
    if (result.stored) {
      this.draftDirty = false;
      this.lastSyncedDraftAt = savedAt;
      this.lastSyncedText = text;
      this.wroteStoredDraft = true;
      this.storageDegraded = !result.durable;
      this.storageWrites += 1;
      if (replaces || this.storageDegraded !== wasDegraded) this.render();
      return result.durable;
    }
    this.storageDegraded = true;
    this.storageFailures += 1;
    if (!wasDegraded) this.render();
    return false;
  }

  // Drafts of other sessions can take this one's place in storage, or an older
  // one of another tab that wrote at the same time. It is still on screen here,
  // so it is stored again before the page can go.
  private draftWasEvicted(): boolean {
    if (this.textValue.length === 0 || this.currentScope === undefined
      || Date.now() - this.lastSyncedDraftAt > MAX_COMPOSER_DRAFT_AGE_MS) return false;
    const { draft, generation } = this.readStoredDraft(this.currentScope);
    return draft ? draft.savedAt < this.lastSyncedDraftAt : generation <= this.lastSyncedDraftAt;
  }

  private readStoredDraft(scope: string): StoredComposerDraft {
    const stored = readComposerDraft(scope);
    // What a newer draft of the previous version replaced. This tab's own text
    // is its caller's to keep.
    if (stored.displaced !== undefined && stored.displaced !== this.lastSyncedText) this.listUnsent(stored.displaced, true);
    return stored;
  }

  private noteStoredDraft(draft: ComposerDraftRecord): void {
    this.lastSyncedDraftAt = Math.max(this.lastSyncedDraftAt, draft.savedAt);
    this.lastSyncedText = draft.text;
    this.wroteStoredDraft = false;
    this.seenDraftAt = draft.savedAt;
  }

  private restoreStoredDraft(): void {
    const scope = this.currentScope;
    if (scope === undefined) return;
    // The page that waited for these is gone. If it is another tab that still
    // waits, its answer corrects the entry.
    this.recordHistory(() => recoverComposerInserts({ scope }));
    const { draft, durable } = this.readStoredDraft(scope);
    if (!draft) return;
    this.noteStoredDraft(draft);
    this.storageDegraded = !durable;
    if (draft.text === "") return;
    this.setText(draft.text);
    this.mode = "code";
    if (this.heightOverride === null) this.size = draft.size;
  }

  // An explicit clear: other tabs on this session clear theirs too. A draft
  // that one of them stored since is not the one that was cleared here.
  private clearStoredDraft(): void {
    this.cancelSave();
    this.draftDirty = false;
    this.wroteStoredDraft = false;
    if (this.currentScope === undefined) return;
    const unseen = this.unseenDraft();
    if (unseen) {
      // It is shown as soon as it can be, also when its clock ran behind.
      this.lastSyncedDraftAt = Math.min(this.lastSyncedDraftAt, unseen.savedAt - 1);
      this.draftDeferred = true;
      return;
    }
    this.draftDeferred = false;
    this.lastSyncedDraftAt = this.nextSavedAt();
    this.lastSyncedText = "";
    if (!saveComposerDraft(this.currentScope, {
      text: "", mode: this.mode, size: this.size, savedAt: this.lastSyncedDraftAt, seenAt: this.seenDraftAt,
    }).stored) {
      this.storageDegraded = true;
      this.storageFailures += 1;
    }
  }

  // Whether a draft from elsewhere may replace what is in the box: nothing in
  // it is unsaved, in use, or waiting for an answer.
  private mayReplaceDraft(): boolean {
    return !this.draftDirty && this.pendingInsert === undefined && this.contentState !== "guard"
      && !this.composing && !this.dictation?.busy && this.historyBrowseIndex < 0;
  }

  // Another tab's newer draft, or its clear (it sent or cleared the draft).
  // Nothing stored says neither: other sessions took its place, or it expired.
  private followStoredDraft(): void {
    this.draftDeferred = false;
    if (this.destroyed || this.currentScope === undefined) return;
    const { draft } = this.readStoredDraft(this.currentScope);
    if (!draft) return;
    if (draft.savedAt < this.lastSyncedDraftAt) {
      this.flushStoredDraft();
      return;
    }
    if (draft.savedAt === this.lastSyncedDraftAt && draft.text === this.lastSyncedText) return;
    if (draft.text !== this.textValue && !this.mayReplaceDraft()) {
      this.draftDeferred = true;
      return;
    }
    // Its tab had not seen the text that it replaced, so that is still wanted.
    // A clear that does not say may be of this text, or its Insert.
    const seenAt = draft.seenAt ?? (draft.text === "" ? Infinity : 0);
    if (this.wroteStoredDraft && draft.text !== this.lastSyncedText && seenAt < this.lastSyncedDraftAt) this.listUnsent(this.lastSyncedText);
    this.noteStoredDraft(draft);
    if (draft.text === this.textValue) return;
    this.setText(draft.text);
    this.contentState = this.hasInsertableContent() ? "draft" : "empty";
    this.render();
  }

  private followDeferredDraft(): void {
    if ((!this.draftDeferred && !composerSync()?.waiting) || !this.mayReplaceDraft()) return;
    if (this.draftDeferred) this.followStoredDraft();
    if (composerSync()?.waiting) composerSync()!.settle();
  }

  // A draft that another tab stored and this box has not shown. Its event can
  // still be on the way, so storage is asked.
  private unseenDraft(): ComposerDraftRecord | undefined {
    if (this.currentScope === undefined) return undefined;
    const { draft } = this.readStoredDraft(this.currentScope);
    return draft && draft.text !== "" && draft.text !== this.lastSyncedText ? draft : undefined;
  }

  private defaultResizePercent(): number {
    if (this.density === "compact") return this.size === "compact" ? 20 : 35;
    return this.size === "compact" ? 25 : 45;
  }

  private maximumResizePercent(): number {
    return this.density === "compact" ? 55 : 70;
  }

  private syncResizeTarget(preferences: PreferencesV1): void {
    const maxPct = this.maximumResizePercent();
    if (this.heightOverride !== null) {
      this.size = this.heightOverride.size;
      this.resizePercent = clampComposerHeightPercent(this.heightOverride.percent, maxPct);
    } else {
      this.size = preferences.composer.panelSize;
      const globalPct = preferences.composer.heightPercent[this.density][this.size];
      this.resizePercent = globalPct === null ? 0 : clampComposerHeightPercent(globalPct, maxPct);
    }
    this.panel.dataset.size = this.size;
    this.grip.setAttribute("aria-valuemin", "10");
    this.grip.setAttribute("aria-valuemax", String(maxPct));
    this.grip.setAttribute("aria-valuenow", String(this.resizePercent || this.defaultResizePercent()));
  }

  private setResizePercent(value: number, persist: boolean): void {
    const maxPct = this.maximumResizePercent();
    const clamped = clampComposerHeightPercent(value, maxPct);
    this.resizePercent = clamped;
    this.size = this.resizePercent >= 25 ? "expanded" : "compact";
    this.heightOverride = Object.freeze({ size: this.size, percent: clamped });
    this.panel.dataset.size = this.size;
    this.grip.setAttribute("aria-valuemin", "10");
    this.grip.setAttribute("aria-valuemax", String(maxPct));
    this.grip.setAttribute("aria-valuenow", String(clamped));
    if (persist) {
      saveComposerHeightOverride(this.heightScope, this.heightOverride);
    }
    this.scheduleAutoGrow();
  }

  private settleDrag(): void {
    if (!this.drag) return;
    const { pointerId, moved } = this.drag;
    this.drag = undefined;
    if (this.grip.hasPointerCapture(pointerId)) {
      this.grip.releasePointerCapture(pointerId);
    }
    if (moved && this.heightOverride !== null) {
      saveComposerHeightOverride(this.heightScope, this.heightOverride);
    }
  }

  private readonly onClose: EventListener = (event) => {
    if (!event.isTrusted || this.destroyed) return;
    event.preventDefault();
    this.setOpen(false);
    if (event.type === "click") this.options.refocusTerminal();
  };
  private readonly onSendButtonKeydown: EventListener = (value) => {
    const event = value as KeyboardEvent;
    if (!event.isTrusted || this.destroyed) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    if (event.repeat || this.sendButtonArmedWhileHeld) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    this.sendButtonHeldKey = event.key;
  };
  private readonly onSendButtonKeyup: EventListener = (value) => {
    const event = value as KeyboardEvent;
    if (event.key === this.sendButtonHeldKey || event.key === "Enter" || event.key === " ") {
      this.sendButtonHeldKey = undefined;
      this.sendButtonArmedWhileHeld = false;
    }
  };
  private readonly onSendButtonBlur: EventListener = () => {
    this.sendButtonHeldKey = undefined;
    this.sendButtonArmedWhileHeld = false;
    this.syncEnterPreview();
  };
  // Shows what Shift will do, only while Insert is pointed at or focused: Shift
  // is also held for every capital letter typed into the draft.
  private readonly onShiftHint = (event: Event): void => {
    if (event instanceof KeyboardEvent) {
      this.shiftDown = event.key === "Shift" ? event.type === "keydown" : event.shiftKey;
    } else if (event instanceof PointerEvent) {
      this.shiftDown = event.shiftKey;
    }
    this.syncEnterPreview(event.type === "pointerleave");
  };
  // Leaving the window, tab or session can swallow the keyup.
  private readonly releaseShiftHint = (): void => {
    this.shiftDown = false;
    this.syncEnterPreview();
  };
  private wantsEnterPreview(pointerLeft = false): boolean {
    return this.shiftDown && this.openState && !this.sendButton.disabled
      && this.sendButton.matches(pointerLeft ? ":focus" : ":hover, :focus");
  }
  private syncEnterPreview(pointerLeft = false): void {
    const enter = this.wantsEnterPreview(pointerLeft);
    if (this.destroyed || this.enterPreview === enter) return;
    this.enterPreview = enter;
    this.renderSendLabel();
  }
  private readonly onSend: EventListener = (event) => {
    // Only refocus the terminal on non-keyboard clicks after actual delivery
    // (when triggered by keyboard Enter on the button, do NOT move focus while
    // Enter is still physically held down or repeat Enters could hit the PTY).
    const isKeyboardClick = event.type === "click" && (event as MouseEvent).detail === 0;
    this.send(event, event.type === "click" && !isKeyboardClick);
  };
  private readonly onInsertOneLine: EventListener = (event) => {
    const isKeyboardClick = event.type === "click" && (event as MouseEvent).detail === 0;
    this.send(event, event.type === "click" && !isKeyboardClick, true);
  };
  private readonly onInput: EventListener = () => {
    if (this.destroyed) return;
    this.noteTypographyInteraction();
    this.resetHistoryBrowse();
    this.setText(this.textarea.value);
    if (this.textarea.value.length > 0) {
      this.deliveryRecoveryPending = false;
    }
    this.deliveryNotice = "";
    this.guardArmedAt = 0;
    this.contentState = this.hasInsertableContent() ? "draft" : "empty";
    this.scheduleStoredDraft();
    this.render();
  };
  private readonly onTextareaKeydown: EventListener = (value) => {
    const event = value as KeyboardEvent;
    if (!event.isTrusted || this.destroyed) return;
    if (event.isComposing || event.keyCode === 229) return;
    this.noteTypographyInteraction();
    if (event.key === "Escape") {
      if (this.historyOpen) {
        event.preventDefault();
        this.setHistoryOpen(false);
        return;
      }
      event.preventDefault();
      this.closeFromTrustedEvent(event);
    } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      // A held chord acts once.
      if (!event.repeat) this.send(event, true);
    } else if (
      (event.key === "ArrowUp" || event.key === "ArrowDown")
      && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
      && !this.historyOpen
      && this.pendingInsert === undefined
      && this.contentState !== "sent"
    ) {
      // Shell-style ↑/↓ cycling: enters only on an empty textarea, then steps
      // continuously through this session's prompts (including multiline ones)
      // until typing, clicking, or horizontal/home/end navigation exits browse.
      this.stepHistoryWithArrowKey(event);
    } else if (
      this.historyBrowseIndex >= 0
      && (event.key === "ArrowLeft" || event.key === "ArrowRight" || event.key === "Home" || event.key === "End" || event.key === "PageUp" || event.key === "PageDown")
    ) {
      this.resetHistoryBrowse();
      this.followDeferredDraft();
    }
  };
  private readonly onFix: EventListener = (event) => {
    if (!event.isTrusted || this.destroyed) return;
    this.resetHistoryBrowse();
    const replacements: Readonly<Record<string, string>> = Object.freeze({
      "\u2014": "--", "\u2013": "-", "\u201c": "\"", "\u201d": "\"", "\u2018": "'", "\u2019": "'",
    });
    this.setText(this.text().replace(SMART_PUNCTUATION_GLOBAL, (value) => replacements[value] ?? value));
    this.contentState = "draft";
    this.scheduleStoredDraft();
    this.render();
  };
  // Clear clears the whole draft including chips (aborting in-flight
  // uploads); the restore slot keeps the TEXT only, because a staged path
  // could outlive its TTL and a restored chip would then lie.
  // Clear waits, like Insert and Restore, while an Insert waits for its
  // result: that result may need the restore slot.
  private readonly onClear: EventListener = (event) => {
    if (!event.isTrusted || this.destroyed || (this.text().length === 0 && this.attachments.length === 0) || this.pendingInsert) return;
    this.resetHistoryBrowse();
    // Preserve an earlier unsent draft that was replaced by a history load
    // (the history prompt itself remains in History). Ordinary Clear undo is
    // distinct from unresolved delivery failure recovery.
    this.lastRestore = this.replacedDraftUndo || this.text();
    this.deliveryRecoveryPending = false;
    this.replacedDraftUndo = "";
    this.lastRestoreStashedDraft = "";
    this.lastRestoreDroppedImages = this.attachments.length > 0;
    this.restoredWithoutImages = false;
    this.deliveryNotice = "";
    this.clearAttachments();
    this.setText("");
    this.clearStoredDraft();
    this.contentState = "empty";
    this.render();
  };
  private readonly onNewDraft: EventListener = (event) => {
    if (!event.isTrusted || this.destroyed || this.pendingInsert) return;
    this.resetHistoryBrowse();
    this.lastRestore = "";
    this.deliveryRecoveryPending = false;
    this.lastRestoreDroppedImages = false;
    this.replacedDraftUndo = "";
    this.deliveryNotice = "";
    this.restoredWithoutImages = false;
    delete this.panel.dataset.sentReopened;
    this.contentState = this.hasInsertableContent() ? "draft" : "empty";
    this.render();
    this.restoreTextareaFocus();
  };
  private readonly onRestore: EventListener = (event) => {
    if (!event.isTrusted || this.destroyed || this.pendingInsert) return;
    if (this.replacedDraftUndo.length > 0) {
      const previous = this.replacedDraftUndo;
      this.replacedDraftUndo = "";
      this.resetHistoryBrowse();
      this.setText(previous);
      this.restoredWithoutImages = false;
      this.deliveryNotice = "";
      this.contentState = this.hasInsertableContent() ? "draft" : "empty";
      this.restores += 1;
      this.unlistRestored(previous);
      this.render();
      this.restoreTextareaFocus();
      this.textarea.setSelectionRange(previous.length, previous.length);
      return;
    }
    if (this.text().length > 0 || this.lastRestore.length === 0) return;
    const restored = this.lastRestore;
    const droppedImages = this.lastRestoreDroppedImages;
    const stashedDraft = this.lastRestoreStashedDraft;
    this.lastRestore = "";
    this.deliveryRecoveryPending = false;
    this.lastRestoreDroppedImages = false;
    this.lastRestoreStashedDraft = "";
    this.resetHistoryBrowse();
    this.setText(restored);
    this.replacedDraftUndo = stashedDraft;
    this.restoredWithoutImages = droppedImages;
    this.deliveryNotice = "";
    this.contentState = "draft";
    this.restores += 1;
    this.unlistRestored(restored);
    this.render();
    this.restoreTextareaFocus();
  };
  private readonly onAttachClick: EventListener = () => {
    if (this.destroyed || !this.stageImage || !this.fileInput || this.attachments.length >= MAX_COMPOSER_ATTACHMENTS) return;
    this.pickerScope = this.scopeGeneration;
    this.fileInput.click();
  };
  private readonly onFileInputChange: EventListener = () => {
    if (this.destroyed || !this.fileInput) return;
    const stalePicker = this.pickerScope !== undefined && this.pickerScope !== this.scopeGeneration;
    this.pickerScope = undefined;
    const files = Array.from(this.fileInput.files ?? []);
    this.fileInput.value = "";
    if (stalePicker || !this.stageImage) return;
    for (const file of files) {
      this.stageFile(file);
    }
    // Focus returns to the textarea after the picker; on iOS this raises the
    // keyboard only on the operator's next tap, which is the stated cost of
    // the native picker (paste is the fast path).
    this.restoreTextareaFocus();
  };
  // Paste interception: the event is captured only when at least one FILE item is present, so a plain text paste — the
  // phone's only clipboard route into the terminal — is never intercepted. A
  // mixed clipboard keeps both halves; an allow-listed image stages; any
  // other image kind becomes a visible failed chip, never a silent drop.
  private readonly onPaste: EventListener = (value) => {
    const event = value as ClipboardEvent;
    if (this.destroyed || !this.stageImage) return;
    const data = event.clipboardData;
    if (!data) return;
    const triage = triageClipboardItems(Array.from(data.items));
    if (!triage.captured) return;
    event.preventDefault();
    const text = data.getData("text/plain");
    if (text !== "") this.insertTextAtSelection(text);
    for (const file of triage.allowed) this.stageFile(file);
    for (const refused of triage.refused) this.addRefusedAttachment(refused);
  };
  private insertTextAtSelection(text: string): void {
    this.resetHistoryBrowse();
    const start = this.textarea.selectionStart ?? this.textarea.value.length;
    const end = this.textarea.selectionEnd ?? this.textarea.value.length;
    this.textarea.setRangeText(text, start, end, "end");
    this.setText(this.textarea.value);
    this.contentState = this.hasInsertableContent() ? "draft" : "empty";
    this.scheduleStoredDraft();
  }

  private resetHistoryBrowse(): void {
    this.historyBrowseIndex = -1;
    this.historyBrowseEntries = [];
    this.historyBrowseStash = "";
  }

  private stepHistoryWithArrowKey(event: KeyboardEvent): void {
    if (event.key === "ArrowUp") {
      if (this.historyBrowseIndex === -1) {
        if (this.textarea.value.length !== 0) return;
        // Text that may have run already is only in the list, with its warning.
        const entries = listComposerHistory({ scope: this.currentScope ?? "", filter: "session" }).filter((entry) => entry.state !== "uncertain" && !entry.draft);
        if (entries.length === 0) return;
        event.preventDefault();
        this.historyBrowseEntries = entries;
        this.historyBrowseStash = "";
        this.historyBrowseIndex = 0;
        this.applyHistoryBrowseText(entries[0]!.text);
        return;
      }
      event.preventDefault();
      if (this.historyBrowseIndex + 1 < this.historyBrowseEntries.length) {
        this.historyBrowseIndex += 1;
        this.applyHistoryBrowseText(this.historyBrowseEntries[this.historyBrowseIndex]!.text);
      }
      return;
    }
    if (event.key === "ArrowDown" && this.historyBrowseIndex >= 0) {
      event.preventDefault();
      if (this.historyBrowseIndex > 0) {
        this.historyBrowseIndex -= 1;
        this.applyHistoryBrowseText(this.historyBrowseEntries[this.historyBrowseIndex]!.text);
        return;
      }
      const stash = this.historyBrowseStash;
      this.resetHistoryBrowse();
      this.replacedDraftUndo = "";
      this.deliveryNotice = "";
      this.setText(stash);
      this.contentState = this.hasInsertableContent() ? "draft" : "empty";
      if (stash.length === 0) this.clearStoredDraft();
      else this.scheduleStoredDraft();
      this.render();
      this.textarea.setSelectionRange(stash.length, stash.length);
    }
  }

  private applyHistoryBrowseText(text: string): void {
    this.deliveryNotice = "";
    this.restoredWithoutImages = false;
    this.setText(text);
    this.contentState = this.hasInsertableContent() ? "draft" : "empty";
    this.scheduleStoredDraft();
    this.render();
    this.textarea.setSelectionRange(text.length, text.length);
  }

  private setHistoryOpen(open: boolean): void {
    if (this.destroyed) return;
    let nextOpen = open;
    if (nextOpen) {
      const counts = countComposerHistory(this.currentScope);
      if (counts.all === 0 || !this.openState || this.pendingInsert !== undefined || this.contentState === "sent") {
        nextOpen = false;
      }
    }
    if (this.historyOpen === nextOpen) {
      if (nextOpen) {
        this.renderHistoryPopover();
        this.syncHistoryMaxHeight();
      }
      return;
    }
    const focusInsidePopover = !nextOpen
      && document.activeElement instanceof Node
      && this.historyPopover.contains(document.activeElement);
    this.historyOpen = nextOpen;
    this.disarmHistoryClear();
    this.historyPopover.hidden = !nextOpen;
    this.historyButton.setAttribute("aria-expanded", nextOpen ? "true" : "false");
    if (nextOpen) {
      composerSync()?.opened();
      const counts = countComposerHistory(this.currentScope);
      this.historyFilter = counts.session > 0 ? "session" : "all";
      this.renderHistoryPopover();
      this.syncHistoryMaxHeight();
      document.addEventListener("pointerdown", this.onHistoryOutsidePointerDown, true);
      document.addEventListener("keydown", this.onHistoryDocumentKeydown, true);
      window.addEventListener("resize", this.onHistoryViewportResize);
      window.visualViewport?.addEventListener("resize", this.onHistoryViewportResize);
      return;
    }
    delete this.historyPopover.dataset.compact;
    document.removeEventListener("pointerdown", this.onHistoryOutsidePointerDown, true);
    document.removeEventListener("keydown", this.onHistoryDocumentKeydown, true);
    window.removeEventListener("resize", this.onHistoryViewportResize);
    window.visualViewport?.removeEventListener("resize", this.onHistoryViewportResize);
    if (this.historyCopyResetTimer !== undefined) {
      window.clearTimeout(this.historyCopyResetTimer);
      this.historyCopyResetTimer = undefined;
    }
    this.historyCopiedId = undefined;
    this.historyEntries = [];
    this.historyRowLimit = HISTORY_FIRST_ROWS;
    for (const cleanup of this.historyActivationCleanups.splice(0)) cleanup();
    this.historyList.replaceChildren();
    if (focusInsidePopover && this.openState) {
      const canFocusToggle = !this.historyButton.hidden
        && countComposerHistory(this.currentScope).all > 0
        && this.pendingInsert === undefined
        && this.contentState !== "sent";
      const trigger = this.historyButton.getClientRects().length ? this.historyButton : this.moreButton;
      if (canFocusToggle && trigger?.getClientRects().length) trigger.focus({ preventScroll: true });
      else this.restoreTextareaFocus();
    }
  }

  private syncHistoryMaxHeight(): void {
    if (!this.historyOpen || this.destroyed) return;
    const dockRect = this.options.dock.getBoundingClientRect();
    const pageRect = this.options.page.getBoundingClientRect();
    if (pageRect.height <= 0) {
      delete this.historyPopover.dataset.compact;
      this.historyPopover.style.setProperty("--persea-composer-history-max-height", "220px");
      return;
    }
    // Measure the true top boundary: the toolbar's bottom when it sits inside
    // this terminal shell, or the shell's own top edge when desktop workspace
    // chrome places the toolbar above the cell.
    const toolbar = this.options.page.querySelector<HTMLElement>(":scope > .persea-unified-toolbar");
    const toolbarRect = toolbar && !toolbar.hidden ? toolbar.getBoundingClientRect() : null;
    const topBound = toolbarRect && toolbarRect.height > 0 && toolbarRect.bottom > pageRect.top + 1
      ? toolbarRect.bottom + 4
      : pageRect.top + 4;
    const availableAboveDock = Math.floor(dockRect.top - topBound - 6);
    if (availableAboveDock >= 164) {
      delete this.historyPopover.dataset.compact;
      const clamped = Math.min(288, availableAboveDock);
      this.historyPopover.style.setProperty("--persea-composer-history-max-height", `${clamped}px`);
      return;
    }
    // Short viewport (software keyboard up on phone, landscape phone, or a
    // tight split pane): let the popover overlap the composer inside the dock
    // and hide the footer so the list retains full scrollable row height while
    // never covering the top toolbar or overflowing the shell top.
    this.historyPopover.dataset.compact = "true";
    const availableOverDock = Math.max(48, Math.min(288, Math.floor(dockRect.bottom - topBound - 4)));
    this.historyPopover.style.setProperty("--persea-composer-history-max-height", `${availableOverDock}px`);
  }

  private disarmHistoryClear(): void {
    if (this.historyClearConfirmTimer !== undefined) {
      window.clearTimeout(this.historyClearConfirmTimer);
      this.historyClearConfirmTimer = undefined;
    }
    this.historyClearArmed = false;
    this.historyClearArmedAt = 0;
    this.syncHistoryClearButton();
  }

  // Clear is for prompts, and for those that have a row: the operator has not
  // seen the others. The draft of another session goes only by itself.
  private clearableEntries(): readonly ComposerHistoryEntry[] {
    return this.historyEntries.slice(0, this.historyRowLimit).filter((entry) => !entry.draft);
  }

  private syncHistoryClearButton(): void {
    const totalClearable = this.historyEntries.filter((entry) => !entry.draft).length;
    let count: number;
    let isPart: boolean;
    if (this.historyClearArmed) {
      count = this.historyEntries.filter((entry) => !entry.draft && this.historyClearIds.has(entry.id)).length;
      if (count === 0) {
        this.disarmHistoryClear();
        return;
      }
      isPart = count < totalClearable;
    } else {
      count = this.clearableEntries().length;
      isPart = count < totalClearable;
    }
    this.historyClearButton.hidden = count === 0;
    this.historyClearButton.disabled = count === 0;
    this.historyClearButton.dataset.confirm = this.historyClearArmed ? "true" : "false";
    const isAll = this.historyFilter === "all";
    this.historyClearButton.textContent = this.historyClearArmed
      ? (isPart ? `Clear ${count}?` : isAll ? "Clear all?" : "Confirm?")
      : (isPart ? `Clear ${count}` : isAll ? "Clear all" : "Clear");
    const scopeText = isPart ? `the ${count} shown` : isAll ? "all" : "this session's";
    const label = this.historyClearArmed
      ? `Confirm clearing ${scopeText} recent prompts`
      : `Clear ${scopeText} recent prompts`;
    this.historyClearButton.setAttribute("aria-label", label);
    this.historyClearButton.title = label;
  }

  private renderHistoryPopover(): void {
    if (this.destroyed || !this.historyOpen) return;
    for (const cleanup of this.historyActivationCleanups.splice(0)) cleanup();
    const nowMs = Date.now();
    const counts = countComposerHistory(this.currentScope, { nowMs });
    if (counts.all === 0) {
      this.setHistoryOpen(false);
      this.render();
      return;
    }
    this.syncHistoryFooter();
    this.historySessionCount.textContent = String(counts.session);
    this.historyAllCount.textContent = String(counts.all);
    this.historySessionTab.setAttribute("aria-pressed", this.historyFilter === "session" ? "true" : "false");
    this.historyAllTab.setAttribute("aria-pressed", this.historyFilter === "all" ? "true" : "false");

    this.historyEntries = listComposerHistory({ scope: this.currentScope ?? "", filter: this.historyFilter, nowMs });
    this.syncHistoryClearButton();
    if (this.historyEntries.length === 0) {
      this.historyList.hidden = true;
      this.historyList.replaceChildren();
      this.historyEmpty.hidden = false;
      return;
    }
    const prevScrollTop = this.historyList.scrollTop;
    this.historyEmpty.hidden = true;
    this.historyList.hidden = false;
    this.historyList.replaceChildren(...this.historyRows(0, nowMs));
    this.historyList.scrollTop = prevScrollTop;
  }

  // The rows from this one up to the limit, and the button for the ones after it.
  private historyRows(from: number, nowMs: number): HTMLLIElement[] {
    const currentScope = this.currentScope ?? "";
    const rows = this.historyEntries.slice(from, this.historyRowLimit)
      .map((entry, index) => this.renderHistoryRow(entry, from + index, currentScope, nowMs));
    const older = this.historyEntries.length - this.historyRowLimit;
    if (older <= 0) return rows;
    const item = document.createElement("li");
    item.className = "attachment-page__composer-history-more";
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = `Show more (${older.toLocaleString()} older)`;
    this.historyActivationCleanups.push(bindTapActivation(
      button,
      () => this.showMoreHistory(item),
      () => undefined,
      () => !this.destroyed,
      this.options.interactionGeneration,
    ));
    item.append(button);
    return [...rows, item];
  }

  private showMoreHistory(item: HTMLLIElement): void {
    if (this.destroyed || !this.historyOpen || !item.isConnected) return;
    const from = this.historyRowLimit;
    const focused = item.contains(document.activeElement);
    this.historyRowLimit += HISTORY_MORE_ROWS;
    // A first click on Clear was about fewer rows.
    this.disarmHistoryClear();
    const rows = this.historyRows(from, Date.now());
    item.replaceWith(...rows);
    if (focused) rows[0]?.querySelector("button")?.focus({ preventScroll: true });
  }

  private syncHistoryFooter(): void {
    const kept = composerSync()?.status();
    const footer = !kept ? "Stored in this browser \u00b7 expires after 72h \u00b7 never auto-inserts"
      : kept.failing ? "Not synced \u00b7 kept in this browser"
        : `Saved on this server for ${kept.days} ${kept.days === 1 ? "day" : "days"} \u00b7 never auto-inserts`;
    if (this.historyFooter.textContent !== footer) this.historyFooter.textContent = footer;
  }

  private renderHistoryRow(entry: ComposerHistoryEntry, index: number, currentScope: string, nowMs: number): HTMLLIElement {
    const item = document.createElement("li");
    item.className = "attachment-page__composer-history-item";
    item.dataset.entryId = entry.id;

    const previewText = formatComposerHistoryPreview(entry.text);
    const previewId = `${this.historyPopover.id}-preview-${index}`;
    const loadButton = document.createElement("button");
    loadButton.type = "button";
    loadButton.className = "attachment-page__composer-history-load";
    const warning = entry.draft
      ? { badge: "Draft", title: entry.draft.name ? `Not inserted yet, in ${entry.draft.name}` : "Not inserted yet", label: "draft" }
      : HISTORY_WARNINGS[entry.state];
    loadButton.setAttribute("aria-label", `Load prompt${warning ? ` (${warning.label})` : ""}: ${formatComposerHistoryPreview(entry.text, 120)}`);
    loadButton.title = "Load into composer (never auto-inserts)";

    const preview = document.createElement("span");
    preview.id = previewId;
    preview.className = "attachment-page__composer-history-preview";
    preview.textContent = previewText;

    const meta = document.createElement("span");
    meta.className = "attachment-page__composer-history-meta";
    const metaInfo = document.createElement("span");
    metaInfo.textContent = formatComposerHistoryMeta(entry, nowMs);
    meta.append(metaInfo);
    const addBadge = (label: string): HTMLSpanElement => {
      const badge = document.createElement("span");
      badge.className = "attachment-page__composer-history-badge";
      badge.textContent = label;
      meta.append(badge);
      return badge;
    };
    if (warning) addBadge(warning.badge).title = warning.title;
    if (this.historyFilter === "all" && entry.scope !== currentScope) addBadge("Other session");
    if (composerSync()?.promptOnlyHere(entry)) addBadge(ONLY_HERE).title = "The server does not have this text";

    loadButton.append(preview, meta);
    this.historyActivationCleanups.push(bindTapActivation(
      loadButton,
      () => this.loadHistoryEntry(entry),
      () => {
        this.restoreTextareaFocus();
        this.textarea.setSelectionRange(this.textValue.length, this.textValue.length);
      },
      () => !this.destroyed,
      this.options.interactionGeneration,
    ));

    const rowActions = document.createElement("div");
    rowActions.className = "attachment-page__composer-history-row-actions";

    const copied = this.historyCopiedId === entry.id;
    const copyButton = document.createElement("button");
    copyButton.type = "button";
    copyButton.className = "attachment-page__composer-history-action attachment-page__composer-history-copy";
    copyButton.dataset.copied = copied ? "true" : "false";
    copyButton.append(clipboardIcon(copied ? "check" : "copy"));
    copyButton.setAttribute("aria-label", copied ? "Copied prompt" : "Copy prompt");
    copyButton.setAttribute("aria-describedby", previewId);
    copyButton.title = copied ? "Copied" : "Copy prompt";
    this.historyActivationCleanups.push(bindTapActivation(
      copyButton,
      () => this.copyHistoryEntry(entry),
      () => undefined,
      () => !this.destroyed,
      this.options.interactionGeneration,
    ));

    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "attachment-page__composer-history-action attachment-page__composer-history-delete";
    deleteButton.textContent = "\u00d7";
    deleteButton.setAttribute("aria-label", "Remove prompt from history");
    deleteButton.setAttribute("aria-describedby", previewId);
    deleteButton.title = "Remove";
    this.historyActivationCleanups.push(bindTapActivation(
      deleteButton,
      () => this.deleteHistoryEntry(entry, index),
      () => undefined,
      () => !this.destroyed,
      this.options.interactionGeneration,
    ));

    rowActions.append(copyButton, deleteButton);
    item.append(loadButton, rowActions);
    return item;
  }

  private loadHistoryEntry(entry: ComposerHistoryEntry): void {
    if (this.destroyed || this.pendingInsert) return;
    this.resetHistoryBrowse();
    const existing = this.textValue;
    // Undo goes with the page, and holds the first one only.
    if (existing !== entry.text) this.listUnsent(existing);
    if (existing.length > 0 && existing !== entry.text && this.replacedDraftUndo.length === 0) {
      this.replacedDraftUndo = existing;
    } else if (entry.text === this.replacedDraftUndo) {
      this.replacedDraftUndo = "";
    }
    const replaced = this.replacedDraftUndo.length > 0;
    this.setText(entry.text);
    this.restoredWithoutImages = false;
    this.deliveryNotice = replaced ? "Replaced draft \u2014 Undo brings it back" : "";
    this.contentState = this.hasInsertableContent() ? "draft" : "empty";
    this.setHistoryOpen(false);
    this.scheduleStoredDraft();
    this.render();
    this.restoreTextareaFocus();
    this.textarea.setSelectionRange(entry.text.length, entry.text.length);
  }

  private syncHistoryCopyIcons(): void {
    if (!this.historyOpen || this.destroyed) return;
    for (const row of Array.from(this.historyList.children)) {
      if (!(row instanceof HTMLElement)) continue;
      const copyButton = row.querySelector<HTMLButtonElement>(".attachment-page__composer-history-copy");
      if (!copyButton) continue;
      const copied = this.historyCopiedId !== undefined && row.dataset.entryId === this.historyCopiedId;
      if ((copyButton.dataset.copied === "true") === copied) continue;
      copyButton.dataset.copied = copied ? "true" : "false";
      copyButton.replaceChildren(clipboardIcon(copied ? "check" : "copy"));
      copyButton.setAttribute("aria-label", copied ? "Copied prompt" : "Copy prompt");
      copyButton.title = copied ? "Copied" : "Copy prompt";
    }
  }

  private copyHistoryEntry(entry: ComposerHistoryEntry): void {
    if (this.destroyed) return;
    void copyTextDeviceLocal(entry.text).then((copied) => {
      if (this.destroyed || !copied) return;
      this.historyCopiedId = entry.id;
      if (this.historyCopyResetTimer !== undefined) window.clearTimeout(this.historyCopyResetTimer);
      this.historyCopyResetTimer = window.setTimeout(() => {
        this.historyCopyResetTimer = undefined;
        this.historyCopiedId = undefined;
        this.syncHistoryCopyIcons();
      }, 1_400);
      this.syncHistoryCopyIcons();
    });
  }

  private deleteHistoryEntry(entry: ComposerHistoryEntry, rowIndex: number): void {
    if (this.destroyed) return;
    const focusInsideList = document.activeElement instanceof Node
      && this.historyList.contains(document.activeElement);
    this.disarmHistoryClear();
    this.mutatingHistory = true;
    try {
      removeComposerHistoryEntry(entry.id);
    } finally {
      this.mutatingHistory = false;
    }
    this.resetHistoryBrowse();
    const counts = countComposerHistory(this.currentScope);
    if (counts.all === 0) {
      this.setHistoryOpen(false);
      this.render();
      if (focusInsideList && this.openState) this.restoreTextareaFocus();
      return;
    }
    this.renderHistoryPopover();
    this.render();
    if (focusInsideList && this.historyOpen) {
      const remainingDeletes = Array.from(
        this.historyList.querySelectorAll<HTMLButtonElement>(".attachment-page__composer-history-delete"),
      );
      if (remainingDeletes.length > 0) {
        remainingDeletes[Math.min(rowIndex, remainingDeletes.length - 1)]!.focus({ preventScroll: true });
      } else {
        this.historyCloseButton.focus({ preventScroll: true });
      }
    }
  }

  private readonly onHistoryToggle = (event: Event): void => {
    if (!event.isTrusted || this.destroyed) return;
    const wasOpen = this.historyOpen;
    this.setHistoryOpen(!wasOpen);
    // bindTapActivation invokes pointer taps with pointerup and keyboard
    // Enter/Space activations with click (detail === 0); only move focus into
    // the popover on keyboard activation so touch taps keep the keyboard up.
    const viaKeyboard = event.type === "click" && (event as MouseEvent).detail === 0;
    if (!wasOpen && this.historyOpen && viaKeyboard) {
      const target = this.historyFilter === "session" ? this.historySessionTab : this.historyAllTab;
      target.focus({ preventScroll: true });
    }
  };

  private readonly onHistoryClose = (event: Event): void => {
    if (!event.isTrusted || this.destroyed) return;
    this.setHistoryOpen(false);
  };

  private onHistoryFilterSelect(event: Event, filter: ComposerHistoryFilter): void {
    if (!event.isTrusted || this.destroyed) return;
    if (this.historyFilter === filter) return;
    this.historyFilter = filter;
    this.historyRowLimit = HISTORY_FIRST_ROWS;
    this.disarmHistoryClear();
    this.renderHistoryPopover();
  }

  private readonly onHistoryClear = (event: Event): void => {
    if (!event.isTrusted || this.destroyed) return;
    const entries = this.clearableEntries();
    if (entries.length === 0) return;
    const now = Date.now();
    if (!this.historyClearArmed) {
      this.historyClearArmed = true;
      this.historyClearArmedAt = now;
      this.historyClearIds = new Set(entries.map(({ id }) => id));
      if (this.historyClearConfirmTimer !== undefined) window.clearTimeout(this.historyClearConfirmTimer);
      this.historyClearConfirmTimer = window.setTimeout(() => {
        this.historyClearConfirmTimer = undefined;
        this.historyClearArmed = false;
        this.historyClearArmedAt = 0;
        if (this.historyOpen && !this.destroyed) this.syncHistoryClearButton();
      }, 4_000);
      this.syncHistoryClearButton();
      return;
    }
    // Guard against accidental double-click / double-tap clearing immediately.
    if (now - this.historyClearArmedAt < HISTORY_CLEAR_ARM_GUARD_MS) return;
    const focusOnClear = document.activeElement === this.historyClearButton;
    this.disarmHistoryClear();
    this.mutatingHistory = true;
    try {
      // Not a prompt that another device added since the first click.
      clearComposerHistory({ scope: this.currentScope ?? "", filter: this.historyFilter, only: this.historyClearIds });
    } finally {
      this.mutatingHistory = false;
    }
    this.resetHistoryBrowse();
    this.historyRowLimit = HISTORY_FIRST_ROWS;
    const counts = countComposerHistory(this.currentScope);
    if (counts.all === 0) {
      this.setHistoryOpen(false);
    } else {
      this.renderHistoryPopover();
      if (focusOnClear && this.historyOpen) this.historyCloseButton.focus({ preventScroll: true });
    }
    this.render();
  };

  private readonly onHistoryOutsidePointerDown = (event: PointerEvent): void => {
    if (!event.isTrusted || this.destroyed || !this.historyOpen) return;
    const target = event.target;
    if (target instanceof Node && (this.historyPopover.contains(target) || this.historyButton.contains(target))) return;
    this.setHistoryOpen(false);
  };

  private readonly onHistoryDocumentKeydown = (event: KeyboardEvent): void => {
    if (!event.isTrusted || this.destroyed || !this.historyOpen) return;
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key !== "Escape") return;
    // Consume Escape only while focus belongs to this composer or its popover
    // so Escape typed in the terminal (or another workspace pane) is never eaten.
    const active = document.activeElement;
    const ownedFocus = active instanceof Node
      && (this.historyPopover.contains(active) || this.panel.contains(active));
    if (!ownedFocus) return;
    event.preventDefault();
    event.stopPropagation();
    this.setHistoryOpen(false);
  };

  private readonly onHistoryViewportResize = (): void => {
    this.syncHistoryMaxHeight();
  };

  private readonly onHistoryStoreChange = (): void => {
    if (this.destroyed || this.mutatingHistory) return;
    this.resetHistoryBrowse();
    if (this.historyOpen) this.renderHistoryPopover();
    this.render();
  };

  private onSyncChange(): void {
    if (this.destroyed) return;
    if (this.historyOpen) this.renderHistoryPopover();
    this.render();
  }

  private readonly onWindowStorage = (event: StorageEvent): void => {
    if (this.currentScope !== undefined && (event.key === null || event.key === composerDraftKey(this.currentScope))) this.followStoredDraft();
  };

  private readonly onComposition: EventListener = (event) => {
    this.composing = event.type === "compositionstart";
    this.followDeferredDraft();
  };

  private readonly onVisibilityChange = (): void => {
    this.releaseShiftHint();
    if (document.visibilityState === "hidden") {
      this.endTextareaGestures();
      this.flushStoredDraft();
    } else this.followStoredDraft();
  };
  private readonly onPageHide = (): void => { this.flushStoredDraft(); };
  // A suspended page can have missed what other tabs did.
  private readonly onPageShow = (): void => { this.followStoredDraft(); };

  private readonly onTextareaBlur = (): void => {
    if (this.destroyed) return;
    this.composing = false;
    this.flushStoredDraft();
    this.followDeferredDraft();
  };
  private readonly onTextareaPointerDown: EventListener = (event) => {
    this.textareaPointers.add((event as PointerEvent).pointerId);
    this.resetHistoryBrowse();
    this.followDeferredDraft();
    this.noteTypographyInteraction();
  };
  private readonly onTextareaPointerEnd: EventListener = (event) => {
    if (this.textareaPointers.delete((event as PointerEvent).pointerId)) this.noteTypographyInteraction();
  };
  private readonly onTextareaTouchStart: EventListener = (event) => {
    for (const touch of Array.from((event as TouchEvent).changedTouches)) this.textareaTouches.add(touch.identifier);
    this.resetHistoryBrowse();
    this.noteTypographyInteraction();
  };
  private readonly onTextareaTouchEnd: EventListener = (event) => {
    for (const touch of Array.from((event as TouchEvent).changedTouches)) {
      if (this.textareaTouches.delete(touch.identifier)) this.noteTypographyInteraction();
    }
  };
  private textareaGestureActive(): boolean {
    return this.textareaPointers.size !== 0 || this.textareaTouches.size !== 0;
  }
  private readonly endTextareaGestures = (): void => {
    // Leaving the window can prevent either release stream from arriving.
    // Invalidate pending repairs as well as allowing later font changes.
    if (!this.textareaGestureActive()) return;
    this.textareaPointers.clear();
    this.textareaTouches.clear();
    this.noteTypographyInteraction();
  };
  // A native thumb drag can continue without another input event. During a
  // gesture even a layout-generated notification must yield to user intent.
  // Without input intent, font reflow and layout offset writes still need the
  // pending repair. Product navigation declares intent through scrollDraftTo.
  private readonly onTextareaScroll: EventListener = () => {
    if (this.textareaGestureActive()) this.noteTypographyInteraction();
  };
  private readonly onTextareaScrollIntent: EventListener = () => {
    if (!this.destroyed) this.noteTypographyInteraction();
  };
  private readonly onTextareaFocus: EventListener = () => {
    if (this.focusScrollListeners.size !== 0) {
      this.emitFocusScroll(Object.freeze({ kind: "composer-focus-trigger" }));
    }
    if (this.destroyed) return;
    const scroller = document.scrollingElement;
    if (scroller && scroller.scrollTop !== 0) scroller.scrollTop = 0;
    if (this.focusRevealFrame !== undefined) window.cancelAnimationFrame(this.focusRevealFrame);
    this.focusRevealFrame = window.requestAnimationFrame(() => {
      this.focusRevealFrame = undefined;
      if (!this.destroyed && this.presented && this.panel.isConnected) this.options.revealLiveEdgeForOverlay();
    });
  };

  private restoreTextareaFocus(): void {
    if (this.destroyed) return;
    this.textarea.focus({ preventScroll: true });
  }
  private noteTypographyInteraction(): void {
    this.typographyInteractionGeneration += 1;
    this.parkedScrollTop = undefined;
    this.parkedScrollLeft = undefined;
  }
  private readonly onGripPointerDown: EventListener = (value) => {
    const event = value as PointerEvent;
    if (!event.isTrusted || this.destroyed || event.button !== 0) return;
    event.preventDefault();
    const startPercent = this.resizePercent || Math.round(this.textarea.getBoundingClientRect().height / Math.max(1, this.options.page.clientHeight) * 100);
    this.drag = Object.freeze({ pointerId: event.pointerId, startY: event.clientY, startPercent, moved: false });
    this.grip.setPointerCapture(event.pointerId);
  };
  private readonly onGripPointerMove: EventListener = (value) => {
    const event = value as PointerEvent;
    if (!this.drag || this.drag.pointerId !== event.pointerId || this.destroyed) return;
    event.preventDefault();
    if (!this.drag.moved) {
      this.drag = Object.freeze({ ...this.drag, moved: true });
    }
    this.setResizePercent(this.drag.startPercent + (this.drag.startY - event.clientY) / Math.max(1, this.options.page.clientHeight) * 100, false);
  };
  private readonly onGripPointerEnd: EventListener = (value) => {
    const event = value as PointerEvent;
    if (!this.drag || this.drag.pointerId !== event.pointerId) return;
    this.settleDrag();
  };
  private readonly onGripKeydown: EventListener = (value) => {
    const event = value as KeyboardEvent;
    if (!event.isTrusted || this.destroyed) return;
    const current = this.resizePercent || this.defaultResizePercent();
    let next: number | undefined;
    if (event.key === "ArrowUp") next = current + 5;
    else if (event.key === "ArrowDown") next = current - 5;
    else if (event.key === "Home") next = 10;
    else if (event.key === "End") next = this.maximumResizePercent();
    if (next === undefined) return;
    event.preventDefault();
    this.setResizePercent(next, true);
  };
}
