import type { UnifiedViewportInsetSource, InsertTextResult, TakeoverUIState, UnifiedQuickShellUIState, UnifiedTerminalPageOptions } from "./unified_terminal_options";
export type { UnifiedViewportInsetSource, InsertTextResult, TakeoverUIState, UnifiedQuickShellUIState, UnifiedTerminalPageOptions } from "./unified_terminal_options";
import type { WidthRefitResult, WidthRefitAttempt, PendingWidthRefit, UnifiedGeometryAction, UnifiedGeometryAvailabilityCode, UnifiedGeometryAvailability, UnifiedGeometryAvailabilityInput, GeometryFormView } from "./unified_terminal_geometry_types";
export type { WidthRefitResult, WidthRefitAttempt, UnifiedGeometryAction, UnifiedGeometryAvailabilityCode, UnifiedGeometryAvailability, UnifiedGeometryAvailabilityInput } from "./unified_terminal_geometry_types";
import type { CopyToClipsResult, UnifiedPopoverOwner, UnifiedExplainerTopic, ScrollAnchor, InputTraceEntry } from "./unified_terminal_state_types";
import { Terminal, type IBuffer, type IBufferRange, type IDisposable, type IEvent, type IMarker } from "@xterm/xterm";
import type { FinalizeCause, PortSendResult } from "./attachment_port";
import type { AttachmentTransportSink, ReconnectStatus } from "./websocket_attachment_transport";
import { MAX_FIT_CELLS, MAX_FIT_ROWS, MAX_INPUT_BYTES, MIN_FIT_ROWS, validVerticalFit, validateServerFrame, type BrowserFrame, type Prepare, type ServerFrame, type StreamPosition } from "./attachment_protocol";
import { Composer, needsMultilinePasteGuard, normalizeComposedText, pasteFrameBytes, shouldFrameBracketedPaste, type ComposerAvailability, type ComposerInjectionResult } from "./composer";
import { triageClipboardItems, type ComposerStagedImage } from "./composer_attachments";
import { IOSBackspaceRouter, syntheticInsertTextEvent } from "./continuous_surface/ios_backspace_router";
import type { LogicalKey } from "./continuous_surface/types";
import { bindExplainedTapActivation, bindGenerationFencedClickActivation, bindTapActivation } from "./tap_activation";
import { SNIPPET_BODY_MAX_BYTES, SNIPPET_BODY_MAX_LABEL, SNIPPET_JSON_BODY_MAX_LABEL, classifySnippetBody, exceedsUTF8Bytes, isStorableSnippetBody, parseOSC52, type SnippetOutcome } from "./snippet_client";
import { ClipboardPanel } from "./clipboard_panel";
import { clipboardIcon } from "./clipboard_icons";
import { dashboardIcon as createDashboardIcon, agentsIcon, attachIcon, chevronDownIcon, closeIcon, externalLinkIcon, filesTreeIcon, hideKeyboardIcon, infoCircleIcon, keyboardIcon, moonIcon, notesIcon, previewEyeIcon, searchIcon, shellIcon, slidersIcon, splitRightIcon } from "./workspace_icons";
import "./chrome_controls.css";
import "./terminal_menu.css";
import "./scrollback_control.css";
import { AgentsMenu, findLiveSessionForPastRecord, type AgentsMenuSummary } from "./agents_menu";
import {
  AgentActivityTracker,
  buildPaneAgentBadge,
  formatAttentionDocumentTitle,
  isWindowFocusedForViewed,
  maybeDispatchAgentNotifications,
  orderedAttentionSessions,
  pickNextAttentionSession,
  type AttentionJump,
  shouldPollHiddenAgentNotifications,
} from "./agent_activity_tracker";
import { validateLaunchCommandWord, type PaneAgentBadge } from "./agent_catalog";
import { behindDialog, EDITOR_INSERT_DISABLED_TITLE, InsertEditors } from "./insert_editors";
import { QUICK_SHELL_INSERT_DISABLED_TITLE, type AgentInsertTarget, type AgentRefInsertResult } from "./agent_row";
import type { AgentGroupOrderSource } from "./agent_groups";
import { readAgentPreferences } from "./agent_preferences";
import { AGENT_PATCHED_EVENT, type AgentRegistryRecord } from "./agent_registry_client";
import type { AgentEditDraft } from "./agent_edit_form";
import { TerminalIdentityAgents } from "./terminal_identity_agents";
import type { WorkspaceRecord } from "./workspace_api";
import { createScrollbackControl, migrateRenamedSessionScrollback, readScrollbackRows, readTerminalScrollbackRowsWithFallback, saveTerminalScrollbackRows, terminalScrollbackOverride, type ScrollbackRows } from "./scrollback_preferences";
import { clampTerminalFontPx, migrateRenamedSessionFontOverrides, overrideForTerminalFontFit, readComposerHeightOverrideWithFallback, readTerminalFontOverrideWithFallback, resolveTerminalFontMode, resolvedTerminalFontEqual, saveTerminalFontOverride, stableSessionPreferenceKey, terminalFontOverrideDiffersFromDefault, terminalFontScope, type ResolvedTerminalFont, type TerminalFontFit, type TerminalFontOverride } from "./terminal_font_preferences";
import { renameSession, validateTmuxSessionName } from "./session_rename_client";
import { DEFAULT_COMPOSER_FONT_SIZE, type OperatorPreferenceSnapshot, type OperatorPreferenceSubscription } from "./operator_preferences";
import { boundedFetch } from "./bounded_fetch";
import { parseDashboardFavorites } from "./dashboard_favorites";
import { commitFocusClaim, pointerRuleClaims, type CommitFocusContext, type CommitFocusPolicy } from "./unified_focus_claim";
import { createPreferencesStore } from "./preferences";
import { TerminalKeysPanel } from "./terminal_keys_panel";
import { actionGlyph, keyAction, keyEncodingNote, planKey, resolveAction, type KeyChord, type KeyModifiers, type TerminalActionEntry } from "./terminal_actions";
import { unifiedComposerAvailability, withCompactDensity, withStoredDensity } from "./unified_composer_adapter";
import { syntheticCtrlReleaseEvent, syntheticKeydownEvent, unifiedKeyDescriptor, type UnifiedKeyDescriptor } from "./unified_key_bar";
import { UNIFIED_HANDOFF_REASONS, UNIFIED_RECONNECTABLE_NOTICES, UNIFIED_TAKEOVER_REASONS, automaticClaimAllowed, boundedUnifiedReason, classifyUnifiedClose, unifiedCloseNotice } from "./unified_close_policy";
import { REFUSAL_NOTICE_MS, refusalPausesTyping, refusalReleasesFit, unifiedPausedNotice, unifiedRefusalNotice } from "./unified_refusal_notice";
import { INPUT_UNCERTAIN_NOTICE, inputDelivery, type InputDelivery, type InputResultCode, type InputResumeOutcome } from "./input_results";
import { browserTransportLivenessRuntime } from "./transport_liveness";
import { UnifiedKeyboardBaseline } from "./unified_keyboard_baseline";
import { SessionSwitcherView, type SessionSwitcherHostCallbacks, type SessionSwitcherInventory } from "./session_switcher";
import type { DashboardSession } from "./dashboard";
import { isEphemeralAgent, withAgentRecord, withListedScopes, type AgentTerminal, type EphemeralAgent } from "./ephemeral_agents";
import { saveAlias, type DashboardAlias } from "./alias_client";
import { nextInventoryReadOrder } from "./inventory_read_order";
import "./alias_editor.css";
import { UNIFIED_THEME_IDS, unifiedTheme, type UnifiedThemeID } from "./unified_themes";
import { DEFAULT_TERMINAL_FONT, PERSEA_MONO_STACK, SYSTEM_MONO_STACK, createXtermGridProbe, onTerminalFontsLateLoad, terminalFontStack, type TerminalFontChoice } from "./terminal_typography";
import { computeHorizontalGridLayout, type HorizontalGridLayout } from "./terminal_fit";
export { computeHorizontalGridLayout, type HorizontalGridLayout } from "./terminal_fit";
import { SLEEP_DEFAULT_COLOR, sleepRunStyleEqual, type SleepColor, type SleepRun, type SleepSnapshotFrame } from "./sleep_snapshot";
import { fetchSessionPreview } from "./terminal_preview";
import { FormulaSearch, openFormattedPreview, type FormattedPreview, type PreviewSource } from "./formatted_preview";
import { answerAround, bufferRows, HistoryRows, snapshotRows, type TerminalAnswer } from "./terminal_answer";
import { DEFAULT_TERMINAL_POSITION, centersVertically, type TerminalPosition } from "./terminal_position";
import { sessionScopeIdentity } from "./session_memory";
import { CopyFeedback, type CopyFeedbackState } from "./copy_feedback";
import { frozenRangeAtColumn, serializeFrozenRange, serializeFrozenScreen, type FrozenTerminalCellStyle, type FrozenTerminalPoint, type FrozenTerminalSegment, type FrozenTerminalSnapshot } from "./frozen_terminal_snapshot";
import type { ReviewComposerStageResult } from "./file_review_notes";
import { bindFrozenSelectionInput } from "./frozen_selection_input";
import { extractFrozenRangeRichCopy, extractLiveSelectionRichCopy, frozenStyleKey, liveSelectionLead, paletteColor, rgbColor } from "./terminal_rich_copy";
import { TerminalHistoryBackdrop, applyFrozenCellStyle, setCellText, type CellTypography } from "./terminal_history_backdrop";
import { TerminalReaderSplit, type ReaderSplitSyncState } from "./terminal_reader_split";
import { isAutomatedTerminalReply, isTerminalQueryReply, shouldScrollToBottomOnTerminalData } from "./terminal_input_scroll";
import { LinkHoverCellCache, MAX_LINK_CHARS, bufferLineSource, buildBuiltInFileUrl, cellFgStyleKey, formatFileLinkLabel, frozenLineSource, hasFileLinkDestination, normalizeAbsoluteDirPath, parseRelativePathCandidate, parseSafeHttpUrl, resolveLinkAt, resolveOscLinkUri, resolveSingleSelectedLink, unwrapHardWrappedLinkSelection, type FileLinkTarget, type LinkHoverCacheKey, type LinkResolveOptions, type LinkSegment, type ResolvedTerminalLink } from "./terminal_links";
import { classifyNotesPath, isNotesDirPath, normalizeNotesRoot, restrictedNotesMessage } from "./notes_links";
import { TerminalLinkUI, isApplePlatform, isLinkActivationModifier, isLinkActivationModifierKey, openSafeExternalUrl, type LinkAnchorRect } from "./terminal_links_ui";
import { RelativeFileStatVerifier, statMatchesTarget, type StatVerifyResult } from "./terminal_links_stat";
import { ensureRealmHomeDirLoaded, getRealmHomeDir } from "./realm_home_dirs";
import { flattenSearchSegments, formatSearchCountLabel, pickInitialMatchIndex, searchTerminalBuffer, stepSearchMatchIndex, type SearchHighlightSegment, type TerminalSearchMatch } from "./terminal_search";
import { isDoubleTapWindow, pointToRectDistance, shouldTouchTapSummonKeyboard, touchLinkSlopOffsets, type TouchTapAnchor } from "./unified_touch_tap_policy";
import { hideHeaderMenu, showHeaderMenu } from "./header_menu_layer";
import { stablePostureEnvironment, workspacePosture } from "./workspace_posture";

// Reattach burst limiter: more than this many re-attachable refusals within the
// window means the session is genuinely stuck, so it degrades to a terminal
// notice rather than looping.
const REATTACH_WINDOW_MS = 60_000;
const REATTACH_BURST_LIMIT = 3;
// Completed MODE-admitted generation handoffs (rotations/refits) are bounded
// separately from failed reattach attempts so 4 legitimate rotations within a
// minute recover seamlessly while a runaway loop still stops safely.
const HANDOFF_BURST_LIMIT = 12;
// Bounded resolution window for an uncertain width-refit HTTP failure: if the
// server committed the refit, generation_refit arrives quickly; otherwise we
// retire the ambiguous attachment and revalidate authoritative state so typing
// can never stay permanently sealed.
const UNCERTAIN_REFIT_RESOLVE_MS = 2_500;
// A current broker does not evict a view for being slow: the view catches up
// from the journal on the same attachment. A subscriber_lagged close before
// the first MODE therefore means the broker could not serve that catch-up —
// reader capacity was exhausted, or the journal no longer served the view.
// After the third such close in a row on one history, the page stops and offers
// Reconnect rather than download that history again and again. A handoff
// (a rotation or refit replacing the history) starts the count again. This is
// a retry cutoff, not proof that the view can never catch up: Reconnect
// resumes it.
const MAX_CATCH_UP_FAILURES = 3;
// A cross-device reopen may auto-take control this many times before it stops
// fighting, so two devices reopening each other cannot ping-pong forever.
const MAX_AUTO_TAKEOVERS = 3;
const CANCEL = Uint8Array.of(0x18);
type InputSend = Readonly<{ result: PortSendResult; ordinal: number }>;
// The history backlog follows COMMIT and the first MODE marks its end. On a
// slow link that takes long enough to notice, so the strip says so before a
// refused keystroke has to.
const HISTORY_LOADING_NOTICE = "Loading history…";
const HISTORY_LOADING_NOTICE_DELAY_MS = 1_000;
const VEIL_HARD_CAP_MS = 2_500;
const VEIL_QUIET_ROTATION_MS = 750;
const TERMINAL_LONG_PRESS_MS = 500;
const TERMINAL_LONG_PRESS_MOVE_PX = 12;

const geometryUnavailable = (code: Exclude<UnifiedGeometryAvailabilityCode, "available">, message: string): UnifiedGeometryAvailability =>
  Object.freeze({ enabled: false, code, message });

/**
 * Closed availability owner for every explicit terminal-size action. Keeping
 * the reason next to the predicate means visual, pointer and keyboard paths
 * cannot disagree about why an operation is unavailable.
 */
export function unifiedGeometryAvailability(input: UnifiedGeometryAvailabilityInput): UnifiedGeometryAvailability {
  if (input.closed) return geometryUnavailable("closed", "This terminal is closed.");
  if (!input.prepared || !input.committed) return geometryUnavailable("connecting", "Terminal size is unavailable until this attachment is ready.");
  if (input.capabilityMode === "observe") return geometryUnavailable("observe_mode", "Take control before changing terminal size.");
  if (!input.controlGranted) return geometryUnavailable("no_control", "Take control before changing terminal size.");
  if (input.replaying) return geometryUnavailable("replaying", "Wait for terminal history to finish loading.");
  if (input.fitPending || input.refitPending) return geometryUnavailable("pending_size", "A terminal size change is already in progress.");
  if (!(input.committedColumns > 0) || !(input.committedRows > 0)) return geometryUnavailable("unknown_geometry", "Terminal geometry is not known yet.");
  if (input.action !== "apply" && input.keyboardGuard) return geometryUnavailable("keyboard", "Close the software keyboard before fitting to the visible area.");
  if (input.action === "fit_width" && input.bufferType === "alternate") {
    return geometryUnavailable("alternate_buffer", "Width cannot change while a full-screen program is running; rows can");
  }
  if (input.action !== "apply") {
    if (input.measurement === undefined) return geometryUnavailable("missing_measurement", "The terminal is not measurable yet.");
    const committed = input.action === "fit_width" ? input.committedColumns : input.committedRows;
    if (input.measurement === committed) {
      return geometryUnavailable("already_fit", `${input.action === "fit_width" ? "Width" : "Height"} already fits (${committed}).`);
    }
  }
  return Object.freeze({ enabled: true, code: "available", message: "" });
}



// The COMMIT focus-claim context and its monotone resolution live in
// unified_focus_claim.ts (unit-pinned); the type is re-exported for workspaces.
export type { CommitFocusContext } from "./unified_focus_claim";

// How long the transient toast stays up.
export const TOAST_MS = 3_000;
// Two sentences, one of them an instruction.
export const LONG_TOAST_MS = 6_000;
// How often a pending Resume typing press asks the broker again.
const TYPING_RESUME_RETRY_MS = 500;
const UNIFIED_EXPLAINERS: ReadonlyArray<Readonly<{ topic: UnifiedExplainerTopic; title: string; detail: string }>> = Object.freeze([
  Object.freeze({ topic: "copy", title: "Copy", detail: "Copies the selection to this device and adds it to your shared Clipboard. Copying selected Persea text with the device’s Copy command also shares it; copies made in other apps can be pasted or saved from Clipboard." }),
  Object.freeze({ topic: "select", title: "Select", detail: "Freezes a selectable copy of the terminal so you can select text with your finger (a long press on the terminal does the same). Tap blank terminal space to return to typing, or tap Select again or press Escape to leave without copying." }),
  Object.freeze({ topic: "paste", title: "Paste / Copy", detail: "Opens Clipboard with Paste from this device at the top and your shared items below. Pasting text never appends Enter (unsafe multiline text and images open in the composer for review); Save from device stores an item without pasting. While text is selected, this control becomes Copy." }),
  Object.freeze({ topic: "preview", title: "Preview formatted", detail: "Shows the selected text, or the answer on screen when nothing is selected, in a window over the terminal: headings, tables, code, diagrams and LaTeX formulas appear as they are meant to be read. It is in the ≡ menu, and in Reader Split as Preview. While formulas are on screen, View formulas at the top right opens it too. Nothing is sent to the terminal." }),
  Object.freeze({ topic: "fit", title: "tmux Fit rows / cols", detail: "Changes the real tmux window size for all connected clients. Rows resizes in place; Cols rebuilds this session at the column count that fits the visible width. Both run only when you tap them and fix the tmux window at the new size. To give sizing back to other clients, run tmux set-option -wu window-size in that window." }),
  Object.freeze({ topic: "view", title: "Text size and tmux size", detail: "Opens two separate controls: Text size (this pane only, never resizes tmux) and tmux window (resizes the real tmux session for all connected clients)." }),
  Object.freeze({ topic: "size", title: "tmux window size", detail: "Type rows and columns, then Apply. A row-only change resizes in place; a column change rebuilds this session at that width, carrying the rows you typed. Like Fit rows / cols, Apply fixes the tmux window at that size for every terminal attached to this session." }),
  Object.freeze({ topic: "sessions", title: "Sessions", detail: "Choose a named session for this terminal view, or return to the Dashboard." }),
]);


// The fixed refusal table for every snippet/clip mutation. Bounded, never an
// echo of a body, a label or a server message.
const SNIPPET_REFUSALS: Readonly<Record<SnippetOutcome, string>> = Object.freeze({
  ok: "",
  conflict: "Changed on another device — list refreshed",
  full: "The shared clipboard is full",
  too_large: `Too large to save (${SNIPPET_BODY_MAX_LABEL} limit)`,
  unavailable: "Shared clipboard unavailable",
  refused: "The server refused that change",
  unreachable: "Shared clipboard is unreachable",
});

// the local copy landed and only the STORE half was out of grammar.
const CLIPS_TOO_LARGE_COPY_TEXT = `Copied to this device; over the ${SNIPPET_BODY_MAX_LABEL} shared clipboard limit`;
const PASTE_LIMIT_TEXT = "Not pasted: the terminal paste limit is 256 KB.";
const OSC_COPY_TOO_LARGE_TEXT = `A program's copy was over the ${SNIPPET_JSON_BODY_MAX_LABEL} limit and was not saved. Select the text to copy it.`;
const CLIPS_UNSUPPORTED_COPY_TEXT = "Copied to this device; unsupported characters for the shared clipboard";

// Relative-link working-directory freshness and retry throttle bounds.
const PANE_PATH_ACTIVATION_MAX_AGE_MS = 3_000;
const PANE_PATH_REFRESH_MIN_INTERVAL_MS = 5_000;

// copying to THIS DEVICE never depends on the shared store. When the
// store is known unavailable the local copy still happens, no snippet mutation
// is emitted, and the status says exactly which half worked.
const CLIPS_UNAVAILABLE_COPY_TEXT = "Copied to this device; shared clipboard unavailable";
// The fit hint shows when the fitted row count and the committed row count
// disagree by more than this fraction of the committed rows.
const FIT_HINT_MISMATCH = 0.3;

// What the session tag's status dot means, in words. The dot is decoration;
// this is the state an assistive technology is given.
const UNIFIED_PHASE_WORDS: Readonly<Record<"live" | "pending" | "down", string>> = Object.freeze({
  live: "attached",
  pending: "connecting",
  down: "disconnected",
});



// The size xterm is constructed with before anything measures the viewport. It
// is a seed, not a default preference: in auto mode the first fit replaces it
// within a frame, and an explicit preference replaces it outright.
const UNIFIED_SEED_FONT_SIZE = 14;

// data-font-baseline carries the tri-state directly, so a reader never has to
// infer "auto" from a number that an operator could also have chosen.
function fontBaselineAttribute(preference: number | null): string {
  return preference === null ? "auto" : String(preference);
}

function fontFitAttribute(resolved: ResolvedTerminalFont): string {
  return resolved.kind === "fit" ? resolved.fit : "px";
}

function formatRenderedFontPx(px: number): string {
  const rounded = Math.round(px * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/**
 * Detects poisoned `@xterm/xterm` DomRenderer default `letter-spacing`.
 *
 * When xterm's DomRenderer runs `_setDefaultSpacing()` while hidden or detached
 * (`display: none`), `WidthCache.get("W")` measures `offsetWidth === 0` and
 * stamps `~cellWidth` inline `letter-spacing` onto `.xterm-rows`. Healthy
 * monospace rendering differs from the configured `letterSpacing` by at most a
 * subpixel rounding fraction (< 1px), never by ~half a cell width or more.
 */
export function hasPoisonedDomLetterSpacing(
  letterSpacing: string,
  cellWidth: number,
  configuredLetterSpacing = 0,
): boolean {
  if (!(cellWidth > 0) || !letterSpacing || letterSpacing === "normal") return false;
  const parsed = Number.parseFloat(letterSpacing);
  if (!Number.isFinite(parsed)) return false;
  return Math.abs(parsed - configuredLetterSpacing) >= Math.max(2, cellWidth * 0.45);
}

/**
 * Computes the normal-buffer "live tail" scrollTop for a terminal viewport.
 *
 * When the live tmux grid fits within the viewport (`gridOuterHeight <= viewportHeight`),
 * the tail is simply `maximumTop` (`scrollHeight - clientHeight`). When the viewport is
 * shorter than the live grid (e.g., a compact Quick Shell drawer or split pane) and the
 * active cursor is near the top of the screen (fresh prompt or after `clear`), jumping to
 * `maximumTop` would scroll the cursor off the top into blank trailing rows. Anchoring the
 * tail to keep `cursorY` visible tracks the prompt row-by-row down to `maximumTop`.
 */
export function computeNormalLiveTailTop(params: Readonly<{
  gridOuterHeight: number;
  viewportHeight: number;
  hostTopY: number;
  padY: number;
  cellHeight: number;
  terminalRows: number;
  cursorY: number;
  maximumTop: number;
  /** Highest 0-based live screen row (0..terminalRows-1) containing non-whitespace content. */
  lastContentRow?: number;
  /** True when the terminal hid the hardware cursor (DECTCEM off), e.g. Ink/TUI renderers. */
  cursorHidden?: boolean;
}>): number {
  const maxTop = Math.max(0, params.maximumTop);
  if (params.gridOuterHeight <= params.viewportHeight + 1 || !(params.cellHeight > 0)) {
    return maxTop;
  }
  const maxRow = Math.max(0, params.terminalRows - 1);
  const clampedCursorY = Math.max(0, Math.min(maxRow, params.cursorY));
  const clampedContentRow = params.lastContentRow !== undefined && Number.isFinite(params.lastContentRow)
    ? Math.max(0, Math.min(maxRow, Math.floor(params.lastContentRow)))
    : clampedCursorY;
  const liveScreenTop = Math.max(0, params.hostTopY - params.padY);
  const cursorTopY = Math.max(0, params.hostTopY + clampedCursorY * params.cellHeight - params.padY);
  const cursorBottomY = params.hostTopY + (clampedCursorY + 1) * params.cellHeight + params.padY;
  const contentBottomRow = params.cursorHidden
    ? clampedContentRow
    : Math.max(clampedCursorY, clampedContentRow);
  const contentBottomY = params.hostTopY + (contentBottomRow + 1) * params.cellHeight + params.padY;
  const desiredBottomY = params.cursorHidden
    ? contentBottomY
    : Math.max(cursorBottomY, Math.min(contentBottomY, cursorTopY + params.viewportHeight));
  const followBottom = Math.max(liveScreenTop, desiredBottomY - params.viewportHeight);
  const ceiling = params.cursorHidden ? maxTop : cursorTopY;
  return Math.max(0, Math.min(maxTop, Math.min(followBottom, ceiling)));
}

const INPUT_TRACE_LIMIT = 300;
const INPUT_TRACE_TEXT_LIMIT = 160;
const INPUT_TRACE_DECODER = new TextDecoder();
const TITLE_ENCODER = new TextEncoder();

// Only skip projection if xterm actually reported the entire OSC 0/2 payload
// in this write. A title event alone says nothing about adjacent screen edits.
function isStandaloneTitle(data: Uint8Array, title: string): boolean {
  if (title.length + 5 > data.length) return false; // May have started in a much earlier write.
  if (data[0] !== 0x1b || data[1] !== 0x5d || (data[2] !== 0x30 && data[2] !== 0x32)) return false;
  const end = data[data.length - 1] === 0x07 ? "\x07" : "\x1b\\";
  const expected = TITLE_ENCODER.encode("\x1b]" + String.fromCharCode(data[2]) + ";" + title + end);
  return expected.length === data.length && expected.every((byte, i) => byte === data[i]);
}

// a toolbar control whose word lives in its own span, so gates
// can measure the word against the button's content box; the button keeps
// its own token and its aria-label.
function wordedButton(button: HTMLButtonElement, word: string): HTMLSpanElement {
  const label = document.createElement("span");
  label.className = "persea-unified-toolbar__word";
  label.textContent = word;
  button.replaceChildren(label);
  return label;
}

// The trace keeps the tail of a string: the recent end of a dictation field is
// the part a repeat fault shows, and a bounded tail keeps 300 entries small.
function traceText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return value.length > INPUT_TRACE_TEXT_LIMIT ? `…${value.slice(-INPUT_TRACE_TEXT_LIMIT)}` : value;
}

function openTerminalWithStyleNonce(terminal: Terminal, host: HTMLElement, nonce: string): void {
  if (!/^[A-Za-z0-9+/]{22}$/.test(nonce)) throw new Error("UnifiedTerminalPage requires a valid per-document style nonce");
  const createElement = document.createElement;
  document.createElement = function (tagName: string, options?: ElementCreationOptions): HTMLElement {
    const element = createElement.call(document, tagName, options);
    if (tagName.toLowerCase() === "style") element.setAttribute("nonce", nonce);
    return element;
  } as typeof document.createElement;
  try {
    terminal.open(host);
  } finally {
    document.createElement = createElement;
  }
}

// Distinguishes the toolbar popover ids should two pages ever share a document.
let toolbarSerial = 0;
let geometrySerial = 0;

type XtermNormalBuffer = {
  scrollTop: number;
  scrollBottom: number;
  lines?: {
    onTrim?: IEvent<number>;
    onInsert?: IEvent<{ index: number; amount: number }>;
  };
};

// UnifiedTerminalPage has one VT100 and transcript authority: xterm. The page
// keeps only protocol coordinates and forwards journal bytes directly to the
// emulator (pinned strictly to committedRows). Read-only history rows painted
// above the live host and frozen Select rows are direct views of xterm's
// buffer, never a second parser or text model.
export class UnifiedTerminalPage implements AttachmentTransportSink {
  private readonly terminal: Terminal;
  private readonly stage: HTMLDivElement;
  private readonly viewport: HTMLDivElement;
  private readonly scrollRange: HTMLDivElement;
  private readonly historyBackdrop: TerminalHistoryBackdrop;
  private readonly readerSplit: TerminalReaderSplit;
  private readonly liveLinkLayer: HTMLDivElement;
  private readonly liveSearchLayer: HTMLDivElement;
  private readonly linkUI: TerminalLinkUI;
  private readonly searchBar: HTMLDivElement;
  private readonly searchInput: HTMLInputElement;
  private readonly searchCount: HTMLSpanElement;
  private readonly searchCaseButton: HTMLButtonElement;
  private readonly searchRegexButton: HTMLButtonElement;
  private readonly searchPrevButton: HTMLButtonElement;
  private readonly searchNextButton: HTMLButtonElement;
  private searchOpen = false;
  private searchCaseSensitive = false;
  private searchRegex = false;
  private searchMatches: readonly TerminalSearchMatch[] = Object.freeze([]);
  private searchActiveIndex = -1;
  private searchTruncated = false;
  private searchInvalidRegex?: string;
  private searchSegments?: readonly SearchHighlightSegment[];
  private lastLiveSearchKey = "";
  private searchRefreshTimer?: number;
  private searchedBufferVersion = -1;
  private selectLinkLayer?: HTMLDivElement;
  private filePreviewUrl?: string;
  private fileBrowserRealms: readonly string[] = Object.freeze([]);
  private noteRealms: readonly string[] = Object.freeze([]);
  private notesRoot?: string;
  private paneRealm?: string;
  private panePath?: string;
  private panePathUpdatedAtMs = 0;
  private panePathLastAttemptMs = 0;
  private panePathStatus: "unknown" | "known" | "transient_error" = "unknown";
  private panePathRefreshAbort?: AbortController;
  private panePathRefreshInFlight?: Promise<Readonly<{ status: "ok"; panePath: string | undefined } | { status: "missing" } | { status: "error" }>>;
  private readonly relativeStatVerifier = new RelativeFileStatVerifier();
  private relativeHoverTimer?: number;
  private relativeHoverToken = 0;
  private relativeHoverKey = "";
  private relativeActionToken = 0;
  private linkModifierHeld = false;
  private readonly hoverLinkCache = new LinkHoverCellCache<Readonly<{
    link: ResolvedTerminalLink;
    anchor?: LinkAnchorRect;
    isLiveCell?: boolean;
    oscSnapshotText?: string;
  }> | undefined>();
  private linkHoverFrame?: number;
  private pendingLinkHover?: Readonly<{ surface: "terminal" | "reader" | "select"; clientX: number; clientY: number }>;
  private lastAppliedHoverHit?: unknown;
  private lastAppliedHoverSurface?: "terminal" | "reader" | "select";
  private terminalBufferVersion = 0;
  private parsedTitle?: string;
  private writeParsedCoalesced = false;
  private selectionEpoch = 0;
  private beginFileActivationCb?: UnifiedTerminalPageOptions["beginFileActivation"];
  private onOpenFileCb?: UnifiedTerminalPageOptions["onOpenFile"];
  private onBrowseFilesCb?: UnifiedTerminalPageOptions["onBrowseFiles"];
  private onOpenNotesCb?: UnifiedTerminalPageOptions["onOpenNotes"];
  private onQuickShellCb?: UnifiedTerminalPageOptions["onQuickShell"];
  private onSleepPaneCb?: UnifiedTerminalPageOptions["onSleepPane"];
  private onOpenAgentCb?: UnifiedTerminalPageOptions["onOpenAgent"];
  private identitySleepButton?: HTMLButtonElement;
  private filesToolbarBtn?: HTMLButtonElement;
  private browseFilesTile?: HTMLButtonElement;
  private notesToolbarBtn?: HTMLButtonElement;
  private notesTile?: HTMLButtonElement;
  private quickShellToolbarBtn?: HTMLButtonElement;
  private quickShellToolbarDot?: HTMLSpanElement;
  private quickShellToolbarCount?: HTMLSpanElement;
  private quickShellTile?: HTMLButtonElement;
  private agentsToolbarGroup?: HTMLDivElement;
  private agentsToolbarBtn?: HTMLButtonElement;
  private nextAttnToolbarBtn?: HTMLButtonElement;
  private agentsMenu?: AgentsMenu;
  private agentsTile?: HTMLButtonElement;
  private readonly standaloneAgentTracker = new AgentActivityTracker();
  private paneAgentBadge?: PaneAgentBadge;
  private standaloneLastAttentionJump?: AttentionJump;
  private standaloneAttentionCount = 0;
  private agentsWorkspaceCache: readonly WorkspaceRecord[] = Object.freeze([]);
  private agentsWorkspacesLoaded = false;
  private agentsWorkspacesLoad?: Promise<readonly WorkspaceRecord[]>;
  private sessionInventoryFetchedAtMs = 0;
  private standaloneAgentsPrimed = false;
  private agentGroupOrderCb?: () => AgentGroupOrderSource | undefined;
  private readonly insertEditors: InsertEditors;
  /** The quick shell of the agent that the Agents menu points at, by its draft scope. */
  private previewedQuickShell?: string;
  private quickShellState: UnifiedQuickShellUIState = Object.freeze({
    available: false,
    open: false,
    live: false,
    liveCount: 0,
    minimized: false,
  });
  private activeOscLink?: Readonly<{ url: string; raw: string; copyText: string; kind: "url" | "file"; file?: FileLinkTarget; range: IBufferRange; snapshotText: string; generation: number }>;
  private lastLinkPointer?: Readonly<{ surface: "terminal" | "reader" | "select"; clientX: number; clientY: number }>;
  private quietResumeActive = false;
  private quietResumeTimer?: number;
  private quietResumePendingStatus?: string;
  private pendingDesktopLink?: Readonly<{
    surface: "terminal" | "reader" | "select";
    url: string;
    kind: "url" | "file";
    file?: FileLinkTarget;
    relative?: true;
    home?: true;
    relativeText?: string;
    startX: number;
    startY: number;
    generation: number;
    selectEpoch: number;
    oscSnapshotText?: string;
  }>;
  private pendingTouchLink?: Readonly<{
    pointerId: number;
    surface: "terminal" | "reader" | "select";
    url: string;
    startX: number;
    startY: number;
    startedAt: number;
    generation: number;
    selectEpoch: number;
    scrollRecentAtDown: boolean;
  }>;
  private pendingTouchNonLink?: Readonly<{
    pointerId: number;
    startX: number;
    startY: number;
    startedAt: number;
    generation: number;
    selectEpoch: number;
    scrollRecentAtDown: boolean;
  }>;
  private lastSuppressedTouchTap?: TouchTapAnchor;
  private staleFocusAfterKeyboardClose = false;
  private lastKeyboardSummonAt = -Infinity;
  private lastUserScrollAt = -Infinity;
  private userScrollEpoch = 0;
  private activeTouchDownScrollEpoch = 0;
  private gestureScrollSuppressed = false;
  private terminalCursorHidden = false;
  private touchLinkCompatSuppress?: Readonly<{
    x: number;
    y: number;
    expiresAt: number;
  }>;
  private claimedTouchEnd?: Readonly<{
    surface: "terminal" | "reader" | "select";
    x: number;
    y: number;
    expiresAt: number;
  }>;
  private lastLiveLinkKey = "";
  private lastSelectLinkKey = "";
  private readonly fitWidthChip: HTMLDivElement;
  private readonly fitWidthChipAction: HTMLButtonElement;
  private fitWidthChipDismissedKey = "";
  private readonly scrollBottomButton: HTMLButtonElement;
  private readonly host: HTMLDivElement;
  private readonly resizeObserver: ResizeObserver;
  private readonly terminalDisposables: Array<{ dispose(): void }> = [];
  private readonly cleanupListeners: Array<() => void> = [];
  private readonly copyFeedback = new Map<HTMLButtonElement, CopyFeedback>();
  private readonly copyAnnouncementAttempts = new Map<HTMLElement, number>();
  private cellHeightPixels = 0;
  private cellWidthPixels = 0;
  private gridPadX = 8;
  private gridPadY = 8;
  // Terminal position. The horizontal axis is the stylesheet's, keyed by the
  // shell's data-terminal-position; the vertical offset belongs to the
  // projection and is re-derived wherever the grid is measured.
  private terminalPosition: TerminalPosition = DEFAULT_TERMINAL_POSITION;
  // Vertical band above the top padding: nonzero only for Center while total
  // transcript height is shorter than the viewport.
  private gridOffsetY = 0;
  // Document Y coordinate of buffer row 0 inside scrollRange (gridOffsetY + gridPadY).
  private rowZeroY = 8;
  // Free vertical space remaining below the transcript (viewportHeight - contentHeight).
  private gridFreeHeight = 0;
  // Keep the laid-out offset stable until the parked anchor has been captured.
  private evictionOffset = 0;
  private pendingEvictions = 0;
  private trackedBufferLength = 0;
  private normalBuffer?: XtermNormalBuffer;
  private normalTrimListener?: IDisposable;
  private regionArchive?: { base: number; offset: number; count: number; selection?: IBufferRange };
  private liveSelectionMarker?: IMarker;
  private readonly reconcileLiveSelection: () => void;
  private historyDrag?: {
    anchorAbsRow: number;
    anchorCol: number;
    startedInHistory: boolean;
    active: boolean;
    startX: number;
    startY: number;
    lastClientX: number;
    lastClientY: number;
    scrollFrame?: number;
  };
  // Persistent directional start boundary for Shift+Click selection extension
  // across history and live rows (clamped on eviction, cleared on reflow/reset).
  private selectionAnchor?: {
    absRow: number;
    col: number;
  };
  private projectedRow = -1;
  private projectedBuffer: "normal" | "alternate" = "normal";
  private projectedBufferVersion = -1;
  private projectedDevicePixelRatio = 0;
  private applyingProjection = false;
  private presented = true;
  private presentationEpoch = 0;
  private needsRendererRefresh = false;
  private keysResizeFrame?: number;
  private fontSizeFrame?: number;
  private parkedAnchor?: ScrollAnchor;
  private selectionPointerActive = false;
  private selectionEdgeActive = false;
  private nativeInput: "wheel" | "touch" | "key" | "pointer" | undefined;
  private nativeInputTimer?: number;
  private viewportPointerDown = false;
  private writesInFlight = 0;
  private lastBracketedPasteMode = false;
  private lastQueuedWrite?: { generation: number; callbacks: Array<() => void>; afterAckCallbacks: Array<() => void> };
  // During initial history backlog catch-up (committed && !modeFrameSeen),
  // adjacent LIVE frames are coalesced into larger xterm writes (up to
  // BACKLOG_COALESCE_MAX_BYTES) and DOM scroll syncs are deferred until MODE
  // (with a periodic fallback), cutting parse passes and layout thrash without
  // altering resume-cursor or flow-ACK ordering.
  private backlogCoalesce?: {
    generation: number;
    anchor: ScrollAnchor;
    chunks: Uint8Array[];
    totalBytes: number;
    steps: Array<Readonly<{ position: StreamPosition | undefined; bytes: number }>>;
    callbacks: Array<() => void>;
    timer: unknown | undefined;
  };
  // Automated terminal protocol replies (focus reports, CPR/DA/DECRQM/OSC
  // query answers) emitted while xterm writes are still in flight wait until
  // those writes finish and send their PERSEA-FLOW/1 ACK first, preventing an
  // automated reply from leaping ahead of its own chunk's ACK on the wire.
  private readonly pendingProtocolReplies: Array<Readonly<{ generation: number; source: string; epoch: bigint; data: Uint8Array; isFocus: boolean }>> = [];
  private backlogScrollSyncDeferred = false;
  // Freeze-frame DOM veil held across non-resumed same-session re-admissions
  // (e.g. generation_rotated, broker restart) so terminal.reset() never flashes
  // a blank screen. Engaged only after a completed MODE and released 2 frames
  // after the replacement MODE drains queued writes (or via hard-cap/guards).
  private veilEligible = false;
  private veilEl?: HTMLDivElement;
  private veilHardTimer?: number;
  private veilReleaseFrame1?: number;
  private veilReleaseFrame2?: number;
  private veilAwaitingSyncOutput = false;
  // Set whenever xterm.js parses output while DEC mode 2026 (synchronized output)
  // is holding canvas/DOM rendering. Deferring backdrop & scroll-range sync until
  // mode 2026 exits (or xterm's 1 s safety flush fires onRender) prevents the
  // history backdrop from shifting mid-frame against a frozen live grid.
  private syncOutputScrollDeferred = false;
  private writeDrainWaiters: Array<() => void> = [];
  private fitting = false;
  private replaying = false;
  private reconcileFrame: number | undefined;
  private autoFitFrame: number | undefined;
  private liveScrollFrame: number | undefined;
  private historyScrollFrame: number | undefined;
  private pendingLiveScroll?: { generation: number; followTail: boolean; anchor: ScrollAnchor };
  private followingTail = true;
  private lastLiveSyncAt = -Infinity;
  private lastSyncedScrollTop = 0;
  private lastSyncedScrollHeight = 0;
  private lastSyncedClientHeight = 0;
  private lastScrollInputAt = Number.NEGATIVE_INFINITY;
  // Always scrolled to its end, in a box as tall as the viewport.
  private readonly growthProbe: HTMLDivElement;
  private growthProbeEnd = 0;
  private lastSyncedScrollLeft = 0;
  private lastLiveTailTop: number | undefined;
  private syncedBaseY = 0;
  private lastHostHeight = "";
  private lastHostWidth = "";
  private lastHostTop = "";
  private lastRangeHeight = "";
  private lastRangeWidth = "";
  private lastPadX = "";
  private activeBufferType: "normal" | "alternate" = "normal";
  private normalAnchor: ScrollAnchor = { bufferType: "normal", row: 0, fraction: 0, scalarRemainder: 0, following: true };
  private generation = 0;
  private prepared?: Prepare;
  // The page's place in its session's committed stream: the stream its last
  // full admission started and the position after the last frame the
  // terminal has parsed, owned by the generation that delivered it. A
  // reconnect offers it, so the server sends only what follows instead of the
  // whole history. Unset whenever the terminal may not hold exactly that
  // prefix (a reset, a session switch, a history reload), which makes the
  // next admission replay the whole stream.
  private resumePoint?: Readonly<{ stream: string; seq: number; offset: number; generation: number }>;
  // Multi-chunk compacted checkpoints omit position on PREPARE and intermediate
  // LIVE frames, carrying the anchor position on the final checkpoint chunk.
  private pendingResumeStream?: Readonly<{ stream: string; generation: number }>;
  // The point the last endpoint offered, frozen when it was built.
  private resumeOffer?: Readonly<{ stream: string; seq: number; offset: number }>;
  private committed = false;
  private closed = false;
  private readonly geometryReadout: HTMLButtonElement;
  private readonly viewPopover: HTMLDivElement;
  private viewPopoverOpen = false;
  private popoverOwner: UnifiedPopoverOwner = "none";
  private readonly explainerPopover: HTMLElement;
  private readonly explainerHeading: HTMLElement;
  private readonly explainerBody: HTMLElement;
  private explainerReturnFocus?: HTMLElement;
  // The session tag and its details popover. The dot's state is derived
  // from this page's existing admission/reconnect state on every render; it is
  // never latched, so it cannot disagree with the surfaces beside it.
  private readonly identityTag: HTMLButtonElement;
  private readonly identityDot: HTMLSpanElement;
  private readonly identityAgentBadge: HTMLSpanElement;
  private readonly identityName: HTMLSpanElement;
  private readonly identityAlias: HTMLSpanElement;
  private readonly identityReadiness: HTMLSpanElement;
  private readonly identityDetails: HTMLElement;
  private readonly identityInfoToggle: HTMLButtonElement;
  private readonly identityInfoDrawer: HTMLElement;
  private identityInfoOpen = false;
  private readonly identityFacts: HTMLDListElement;
  private readonly identityAgents: TerminalIdentityAgents;
  private readonly sharedAgentEditDrafts = new Map<string, AgentEditDraft>();
  private readonly identitySessionList: HTMLElement;
  private readonly identitySessionStatus: HTMLElement;
  private identitySessionSwitcher?: SessionSwitcherView;
  private activeThemeID: UnifiedThemeID = "default";
  private sessionFavoritesLoaded = false;
  private sessionFavoritesRevision = -1;
  private sessionFavoritesWantedRevision = -1;
  private sessionFavoritesAbort?: AbortController;
  private sessionFavoritesRequest?: Promise<void>;
  // What the popover currently lists. Rows are rebuilt only when this changes,
  // so a repeated render never replaces the DOM under a reading operator.
  private identityDetailsKey = "";
  private readonly coarsePointerQuery = window.matchMedia?.("(pointer: coarse)");
  // The iOS backspace router's eligibility mirrors the legacy interaction
  // controller: any-pointer, not primary-pointer — an iPad with a trackpad
  // attached still has the software keyboard.
  private readonly anyCoarsePointerQuery = window.matchMedia?.("(any-pointer: coarse)");
  private readonly iosBackspace: IOSBackspaceRouter;
  // the last INPUT_TRACE_LIMIT input events on this page, kept
  // only in memory until the operator copies them from Help. Deliberately
  // includes the hidden field's tail and the bytes sent, because a dictation
  // fault is exactly a disagreement between those two.
  private readonly inputTrace: InputTraceEntry[] = [];
  // Depth of our own synthetic keydown dispatches (key bar, router). The
  // custom key handler waves these through: the router must never classify
  // our own dispatches as operator keydowns.
  private syntheticKeyDepth = 0;
  // Set synchronously by xterm's onKey listener right before onData fires for a
  // physical keystroke, so real user keys (including modified F3 sequences)
  // snap back to the live prompt while automated protocol/focus/mouse replies
  // never disturb a scrolled-up viewport.
  private inUserKeyEvent = false;
  // The committed geometry is the server's, never this page's guess. It moves
  // only when a committed geometry event says so.
  private committedColumns = 0;
  private committedRows = 0;
  private fitPending = false;
  private verticalFitDroppedBytes = 0;
  // Committed geometries received but not yet applied: each waits behind the
  // output before it (inOrder). While one waits, a Fit is not requested, so
  // the next geometry applied after a request is always its answer.
  private geometryQueued = 0;
  private pendingRefit?: PendingWidthRefit;
  private readonly geometryForms: GeometryFormView[] = [];
  // Diagnostics only: how many input bytes the seal dropped. Nothing is kept
  // for replay, so this is a count, never a buffer.
  private sealedInputBytes = 0;

  private get refitPending(): boolean { return this.pendingRefit !== undefined; }
  // Failure/reconnect surface. The blank-page class dies here: every
  // terminal-fatal close renders a visible notice with a way out, and
  // transient losses render a visible reconnecting state.
  private readonly connectionStatus: HTMLDivElement;
  // Honest initial state over the xterm viewport. It is presentation only:
  // the attachment protocol remains the sole owner of replay readiness, and
  // the first accepted COMMIT removes this in the same receiveDecoded task.
  private readonly loadingPanel: HTMLElement;
  // The loading surface names the session it is waiting for. An in-place
  // session switch changes that name, so the label is kept addressable.
  private readonly loadingIdentityLabel: HTMLElement;
  // Operational refusals — one request's outcome on a live attachment —
  // pass through here and dismiss themselves; they are never a state.
  private readonly refusalStrip: HTMLElement;
  private refusalTimer?: ReturnType<typeof setTimeout>;
  // The one refusal that is a state: typing paused after input_paused, until
  // the operator presses Resume typing (see pauseTyping).
  private typingPaused = false;
  private typingResumePending = false;
  private typingResumeTimer?: ReturnType<typeof setTimeout>;
  // Input sent before the pause has no result: the paused notice says so.
  private pausedUncertain = false;
  // Background auto-resume state used only when a non-user terminal protocol
  // reply (never human typing) was refused with input_paused by the broker.
  private silentResumePending = false;
  private silentResumeAttempts = 0;
  private silentResumeGeneration = 0;
  private silentResumeTimer?: unknown;
  // FIFO queue of in-flight INPUT_RESUME requests on the current generation so
  // resume requests are serialized and a stale silent or cancelled manual reply
  // can never unpause human typing.
  private readonly resumeInFlightQueue: Array<"silent" | "manual" | "cancelled"> = [];
  // True only inside deliverText() (Composer Insert / Snippet / Paste), where
  // the caller owns the whole atomic payload and keeps the draft on NOT_SENT.
  private inManagedDelivery = false;
  // Whether the Enter now down was pressed in the terminal (see the key handler).
  private terminalEnterDown = false;
  // What became of the INPUT frames this generation sent (input_results.ts):
  // how many the transport accepted, how many have a result, which ordinals
  // carried genuine user input, and the composer Inserts waiting for theirs.
  // A retired record takes no more input and ignores late results (retireInput).
  private inputs = { generation: 0, sent: 0, settled: 0, retired: false, waiting: new Map<number, (delivery: InputDelivery) => void>(), userOrdinals: new Set<number>() };
  // The last INPUT send, read back by deliverText.
  private lastInputSend?: InputSend;
  private readonly pausedNotice: HTMLElement;
  private readonly pausedMessage: HTMLElement;
  private readonly pausedResumeButton: HTMLButtonElement;
  private readonly noticePanel: HTMLElement;
  private readonly noticeHeadline: HTMLHeadingElement;
  private readonly noticeDetail: HTMLParagraphElement;
  private readonly noticeCode: HTMLParagraphElement;
  private readonly takeControlButton: HTMLButtonElement;
  private readonly watchReadOnlyLink: HTMLAnchorElement;
  private readonly reconnectButton: HTMLButtonElement;
  private takeoverPending = false;
  private firstCommitPublished = false;
  // The control grant, mirroring the legacy page: input is refused by the
  // broker until a MODE_REQUEST → MODE(CONTROL) round-trip completes, and the
  // front door turns that refusal into a socket close. sendInput, the composer,
  // and the vertical fit all gate on this, and no INPUT — a keystroke or
  // xterm's own focus-in report — is emitted before it. Reset per admission.
  private controlGranted = false;
  // Whether this admission has applied its first MODE (after any queued
  // backlog writes finished parsing and queued their flow ACKs). Until then a
  // missing grant means the history backlog is still arriving, not that
  // control was taken away.
  private modeReceived = false;
  // Whether a MODE frame has arrived on the wire for this admission, used to
  // route subsequent LIVE frames straight to inOrder instead of backlog
  // coalescing while a deferred MODE(CONTROL) waits for backlog drain.
  private modeFrameSeen = false;
  // Monotonic fence so a deferred MODE(CONTROL) callback can never apply after
  // a newer MODE frame, reconnect, prepare, or transport close.
  private modeOrderSerial = 0;
  private historyNoticeTimer?: number;
  // Consecutive evictions before a first MODE; see MAX_CATCH_UP_FAILURES.
  private catchUpFailures = 0;
  // The reattach burst limiter. A reattachable close (rotation, refit, lag)
  // recovers by re-attaching, but a session that keeps closing must still
  // reach a terminal notice rather than loop. Timestamps within the window
  // are counted; the window is NOT reset by a commit, so a close that recurs
  // across re-attachments is still bounded.
  private readonly reattachEvents: number[] = [];
  private readonly handoffEvents: number[] = [];
  private pendingStickyNotice?: string;
  // Bounded automatic control takeover for a cross-device reopen. Reopening is
  // explicit operator intent, so a lease held by another live attachment is
  // claimed automatically — but only a few times, so two devices cannot fight
  // forever. Reset on a successful commit.
  private autoTakeoverAttempts = 0;
  // Operator intent to control this session: the page was just opened,
  // Reconnect was pressed, or the session was switched. The next COMMIT
  // consumes it; after that only a stale lease of this page's own may be
  // claimed automatically (automaticClaimAllowed).
  private claimIntent = true;
  // When this page last lost a committed control connection to a transport
  // failure, while the front door may still hold that connection's lease.
  private controlLostAt?: number;
  // The code of the failure notice on screen, if any.
  private shownNotice?: string;
  // The last prepared source binding; survives transport generations so a
  // takeover claim can be source-based once any PREPARE has been seen.
  private knownSource?: string;
  private scrollbackRows: ScrollbackRows;
  private scrollbackScope: string | undefined;
  private preferenceScope: string | undefined;
  private fontScopeContext: string | undefined;
  private scrollbackSelect?: HTMLSelectElement;
  private readonly shell: HTMLElement;
  private renameInput!: HTMLInputElement;
  private renameEditing = false;
  private renameSummary!: HTMLElement;
  private renameFields!: HTMLElement;
  private renameEdit!: HTMLButtonElement;
  private renameCancel!: HTMLButtonElement;
  private renameSave!: HTMLButtonElement;
  private renameStatus!: HTMLOutputElement;
  private renameBusy = false;
  private aliasInput!: HTMLInputElement;
  private aliasEditing = false;
  private aliasSummary!: HTMLElement;
  private aliasFields!: HTMLElement;
  private aliasEdit!: HTMLButtonElement;
  private aliasCancel!: HTMLButtonElement;
  private aliasSave!: HTMLButtonElement;
  private aliasClear!: HTMLButtonElement;
  private aliasStatus!: HTMLOutputElement;
  private aliasCurrentSession?: DashboardSession;
  // The newest saved alias known for the current session: from a save's
  // acknowledgement or a later inventory. Cancel returns to it, absence
  // included after a Clear.
  private aliasSaved?: DashboardAlias;
  // The saved alias a draft is based on; its revision is the save's If-Match.
  private aliasBaseline?: DashboardAlias;
  private aliasBusy = false;
  // The read order taken when the last alias save replied. Only a session
  // list read after it can show that save, so an older list never sets alias
  // state and is never reused for a refresh.
  private aliasFence = 0;
  private quickShellFence = 0;
  private readonly insetViewport?: UnifiedViewportInsetSource;
  private readonly keyBar: HTMLDivElement;
  private readonly keyBankToggle: HTMLButtonElement;
  private readonly keyRow: HTMLDivElement;
  private readonly keysPanel: TerminalKeysPanel;
  private readonly barKeyDisposers: (() => void)[] = [];
  private barRenderKey = "";
  private manualKeysOpen = false;
  private keysScrollAnchor?: ScrollAnchor;
  // Every disclosure/bank transition advances this token. A touch release
  // captured by a now-hidden sheet tile or replaced bank node must not gain
  // authority in the new presentation state.
  private keyInteractionGeneration = 0;
  private readonly keysPointers = new Set<number>();
  // The compact composer. Constructed for both capability modes, like the
  // legacy page: an observe page shows it with availability explaining why
  // Insert is refused. The dock is its own grid row directly above the key
  // bar, inside the shell, so the keyboard height pin keeps it above the
  // software keyboard with no positioning arithmetic. Optional because it is
  // assigned last in the constructor, after paths that already run.
  private composer?: Composer;
  private readonly composerToggles: HTMLButtonElement[] = [];
  // The shell height currently pinned for the software keyboard, in CSS
  // pixels; 0 means the stylesheet's 100dvh is in force.
  private keyboardInsetHeight = 0;
  // The visible band, published to the stylesheet as
  // --persea-visual-viewport-height. Several composer rules are written
  // against it and fall back to 100dvh; on this page nobody published it, so
  // every one of them was sizing against the WHOLE screen — which is how the
  // expanded composer grew under the keyboard. undefined means the
  // fallback is deliberately in force (a pinch-zoomed page magnifies a fixed
  // layout; it does not lose screen space).
  private visualViewportHeight: number | undefined;
  // The keyboard state machine. One boolean drives both outputs — the shell's
  // inset pin and the key bar row — in one synchronous batch, so they can
  // never disagree. It is re-derived from live viewport readings on every
  // signal, never latched off a stale event.
  private keyboardOpen = false;
  // The resting high-water baseline and its rotation/split-view reseed rules,
  // extracted so the open-across-rotation behavior is directly testable.
  private readonly keyboardBaseline = new UnifiedKeyboardBaseline();
  private keyboardVerifyTimer: number | undefined;
  private keyboardWatchdog: number | undefined;
  // "Keyboard only when asked" (coarse pointers): the one-shot restore,
  // captured when a transport generation closes (keyboard OPEN per the
  // classifier AND a page text entry focused), consumed by the next COMMIT's
  // focus claim and cleared by anything that ends the keyboard's session —
  // an explicit Hide, a dismissal the classifier sees, failure, destroy.
  private restoreKeyboardOnCommit = false;
  // Set when this page's admission came through a control-takeover claim
  // (the automatic cross-device reopen or the manual button); the COMMIT that
  // follows displaced another controller and says so once.
  private admittedViaTakeover = false;
  // The menu opens tools; input keys have one home in Keys.
  private readonly quickActionsToggle: HTMLButtonElement;
  private readonly sheet: HTMLElement;
  private sheetOpen = false;
  private readonly sheetImageTile: HTMLButtonElement;
  private readonly sheetReaderSplitTile: HTMLButtonElement;
  private readonly sheetHideKeyboardTile: HTMLButtonElement;
  private readonly sheetOpenLinkTile: HTMLButtonElement;
  private readonly sheetPreviewTile: HTMLButtonElement;
  private readonly formulaChip: HTMLButtonElement;
  private formulaChipTimer?: ReturnType<typeof setTimeout>;
  private readonly historyRows = new HistoryRows();
  private readonly formulaSearch = new FormulaSearch();
  private formattedPreview?: FormattedPreview;
  private readonly sheetStatus: HTMLElement;
  private readonly clipboardPanel?: ClipboardPanel;
  private clipboardRestoreTerminalFocus = false;
  private sessionInventoryLoaded = false;
  private sessionInventory?: SessionSwitcherInventory;
  private sessionInventoryAbort?: AbortController;
  private sessionInventoryRequest?: Promise<void>;
  private sessionInventoryReadAfter = 0;
  private sessionSwitchPending = false;
  private volatileConfirmDialog?: HTMLDialogElement;
  private readonly selectOverlay: HTMLElement;
  private readonly selectBody: HTMLElement;
  private readonly selectContextButton: HTMLButtonElement;
  private readonly selectWord: HTMLSpanElement;
  private readonly pasteWord: HTMLSpanElement;
  // The Paste slot: Paste until a selection exists, then Copy for that
  // selection (nothing can be pasted into a frozen selection), then the copy
  // outcome, then Paste again. One box, four faces, no layout change.
  private readonly pasteSlotButton: HTMLButtonElement;
  private pasteCopyFailed = false;
  private pasteCopyFailedTimer?: ReturnType<typeof setTimeout>;
  private readonly selectAnnouncement: HTMLElement;
  private selectMode = false;
  private selectEpoch = 0;
  private selectCopyAttempt = 0;
  private selectCopied = false;
  private selectContextGesture = false;
  private selectSnapshot?: FrozenTerminalSnapshot;
  private selectSelectionValue = "";
  private selectSelectionRange?: Readonly<{ first: FrozenTerminalPoint; second: FrozenTerminalPoint }>;
  private selectRestoreFocus?: HTMLElement;
  private selectRestoreKeyboard = false;
  private selectCopiedTimer?: ReturnType<typeof setTimeout>;
  private sessionName?: string;
  private sessionAlias?: string;
  private sessionDraftScope: string | null;
  private endpointOperation = 0;
  private takeoverController?: AbortController;
  // preferences presentation authority. Every pane in a document subscribes to the
  // same service; these arrays contain the fine-pointer and coarse-pointer
  // views of that one record, never independent stores.
  private preferenceSubscription?: OperatorPreferenceSubscription;
  // The composer face follows the dashboard Appearance preference. The applied
  // value is a custom property on the shell, so the stylesheet owns every face
  // rule and this page owns only the number.
  private composerFontPreference = DEFAULT_COMPOSER_FONT_SIZE;
  // Global default terminal font size from Dashboard Appearance (`null` = auto-fit).
  private defaultFont: number | null = null;
  private activeTerminalFont: TerminalFontChoice = DEFAULT_TERMINAL_FONT;
  // Optional per-terminal, per-device font override set via this terminal's Text
  // size controls (A−/A+/Fit Both/Width/Height). Never writes to the global server record.
  private fontOverride: TerminalFontOverride | null = null;
  private fontReadout!: HTMLElement;
  private fontResetButton!: HTMLButtonElement;
  private textSectionScope!: HTMLSpanElement;
  private textFitButtons!: Readonly<Record<TerminalFontFit, HTMLButtonElement>>;
  private lastFitClamp: "none" | "min" | "max" = "none";
  private userHorizScrollEpoch = 0;
  private autoHorizFollow = true;
  // Transient, non-blocking notices ("Control taken from another window").
  private readonly toast: HTMLElement;
  private toastTimer?: ReturnType<typeof setTimeout>;
  private toastActionCleanup?: () => void;
  private composerHasDraft = false;
  // The one-time "Tap ↕ to fit rows" hint. Per page instance only: it is
  // evaluated once per admission until it has been shown, and hidden for good
  // by the first explicit fit or a dismissal. Nothing is persisted.
  private readonly fitHint: HTMLButtonElement;
  private fitHintState: "unseen" | "shown" | "done" = "unseen";
  private fitHintPending = false;
  // Swappable host-owned policy so a live single-terminal page can be
  // reparented into a workspace cell with zero reconnect and zero resize.
  private workspaceCellMode: boolean;
  private claimFocusPolicy?: CommitFocusPolicy;
  private onScrollbackChangedCb?: (rows: ScrollbackRows) => void;
  private watchReadOnlyPolicy?: UnifiedTerminalPageOptions["watchReadOnly"];
  private identityDashboardLink?: HTMLAnchorElement;
  private sessionSwitchHostCallbacks: SessionSwitcherHostCallbacks;

  constructor(private readonly options: UnifiedTerminalPageOptions) {
    this.insertEditors = options.insertEditors ?? new InsertEditors();
    this.workspaceCellMode = Boolean(options.workspaceCell);
    this.claimFocusPolicy = options.claimFocusOnCommit;
    this.onScrollbackChangedCb = options.onScrollbackChanged;
    this.watchReadOnlyPolicy = options.watchReadOnly;
    this.sessionSwitchHostCallbacks = Object.freeze({
      ...(options.sessionSwitch?.siblingLiveScopes ? { siblingLiveScopes: options.sessionSwitch.siblingLiveScopes } : {}),
      ...(options.sessionSwitch?.focusSibling ? { focusSibling: options.sessionSwitch.focusSibling } : {}),
      ...(options.sessionSwitch?.canSplitSession ? { canSplitSession: options.sessionSwitch.canSplitSession } : {}),
      ...(options.sessionSwitch?.splitSession ? { splitSession: options.sessionSwitch.splitSession } : {}),
      ...(options.sessionSwitch?.canOpenSessionAsTab ? { canOpenSessionAsTab: options.sessionSwitch.canOpenSessionAsTab } : {}),
      ...(options.sessionSwitch?.openSessionAsTab ? { openSessionAsTab: options.sessionSwitch.openSessionAsTab } : {}),
      ...(options.sessionSwitch?.loadWorkspaces ? { loadWorkspaces: options.sessionSwitch.loadWorkspaces } : {}),
    });
    this.agentGroupOrderCb = options.sessionSwitch?.agentGroupOrder;
    this.claimIntent = options.initialClaimIntent ?? true;
    this.scrollbackScope = options.scrollbackScope ?? options.composerStorageScope;
    this.preferenceScope = options.preferenceScope;
    this.fontScopeContext = options.fontScopeContext;
    this.scrollbackRows = readTerminalScrollbackRowsWithFallback(this.preferenceScope ?? this.scrollbackScope, this.scrollbackScope, options.historyRows ?? readScrollbackRows());
    this.sessionName = options.sessionName;
    this.sessionAlias = options.aliasLabel;
    this.sessionDraftScope = options.composerStorageScope ?? null;
    const initialPreferences = options.preferences?.snapshot();
    const initialTheme = unifiedTheme(initialPreferences?.preferences.theme ?? "default");
    this.activeThemeID = initialTheme.id;
    this.defaultFont = initialPreferences?.preferences.fontSize ?? null;
    this.activeTerminalFont = initialPreferences?.preferences.terminalFont ?? DEFAULT_TERMINAL_FONT;
    this.fontOverride = readTerminalFontOverrideWithFallback(this.fontScope(), this.legacyFontScope());
    readComposerHeightOverrideWithFallback(this.fontScope(), this.legacyFontScope());
    this.composerFontPreference = initialPreferences?.preferences.composerFontSize ?? DEFAULT_COMPOSER_FONT_SIZE;
    this.terminalPosition = initialPreferences?.preferences.terminalPosition ?? DEFAULT_TERMINAL_POSITION;
    const shell = document.createElement("section");
    shell.className = "persea-unified-terminal";
    shell.dataset.capabilityMode = options.capabilityMode;
    shell.dataset.theme = initialTheme.id;
    shell.dataset.terminalPosition = this.terminalPosition;
    shell.dataset.terminalFont = this.activeTerminalFont;
    shell.dataset.fontBaseline = fontBaselineAttribute(this.effectiveFont());
    shell.dataset.fontFit = fontFitAttribute(this.resolvedFont());
    shell.dataset.fontSource = this.fontOverride !== null ? "terminal" : "default";
    shell.style.setProperty("--persea-composer-font-size", `${this.composerFontPreference}px`);
    shell.dataset.composerFont = String(this.composerFontPreference);
    // The toolbar is a control row, and a control row never scrolls. Its
    // controls are split by priority: the essential ones (the geometry
    // readout with its ↕ action, the ✎ composer toggle) always render in the
    // viewport; the secondary ones (zoom, fit font, copy) render
    // inline on a wide viewport and collapse under one ⋯ toggle into a
    // positioned popover on a narrow one. The stylesheet owns the breakpoint;
    // this page only owns the toggle's state.
    const toolbar = document.createElement("div");
    toolbar.className = "persea-unified-toolbar";
    // The top bar's leading slot is the session's identity, not a build
    // caption. It is a tag: a status dot whose colour is the page's OWN
    // connection/attachment state — no second state machine — and the session
    // name and the alias from the latest inventory in a code face. The
    // tag is a button because the details an operator occasionally needs
    // (server, session id, size) must not cost row width: they live in a
    // positioned popover, which is not a grid row and changes no measured box.
    const identity = document.createElement("div");
    identity.className = "persea-unified-identity";
    const identityDetails = document.createElement("div");
    identityDetails.className = "persea-unified-identity__details";
    identityDetails.id = `persea-unified-identity-${(toolbarSerial += 1)}`;
    identityDetails.hidden = true;
    const identityFacts = document.createElement("dl");
    identityFacts.className = "persea-unified-identity__facts";
    const identitySessionList = document.createElement("div");
    identitySessionList.className = "persea-unified-identity__sessions";
    identitySessionList.hidden = options.sessionSwitch === undefined;
    const identitySessionStatus = document.createElement("p");
    identitySessionStatus.className = "persea-unified-identity__session-status";
    identitySessionStatus.setAttribute("role", "status");
    const identityBar = document.createElement("div");
    identityBar.className = "persea-unified-identity__bar";
    if (!options.workspaceCell) {
      const dashboard = document.createElement("a");
      dashboard.href = "/";
      dashboard.className = "persea-unified-identity__bar-btn persea-unified-identity__dashboard";
      const dashboardIcon = document.createElement("span");
      dashboardIcon.className = "persea-unified-identity__dashboard-icon";
      dashboardIcon.setAttribute("aria-hidden", "true");
      dashboardIcon.append(createDashboardIcon("persea-unified-icon"));
      dashboard.append(dashboardIcon, "Dashboard");
      dashboard.title = "Open the dashboard";
      dashboard.setAttribute("aria-label", "Open the dashboard");
      this.cleanupListeners.push(bindTapActivation(dashboard, (event) => {
        if (!event.isTrusted) return;
        this.guardStandaloneNavigation("Dashboard", () => { window.location.assign("/"); });
      }, () => undefined, () => !this.closed, () => this.keyInteractionGeneration));
      this.identityDashboardLink = dashboard;
      identityBar.append(dashboard);
    }
    const identityInfoDrawer = document.createElement("div");
    identityInfoDrawer.className = "persea-unified-identity__drawer";
    identityInfoDrawer.id = `persea-unified-identity-info-${(toolbarSerial += 1)}`;
    const defaultInfoOpen = options.sessionSwitch === undefined;
    identityInfoDrawer.hidden = !defaultInfoOpen;
    this.identityInfoOpen = defaultInfoOpen;
    const identityInfoToggle = document.createElement("button");
    identityInfoToggle.type = "button";
    identityInfoToggle.className = "persea-unified-identity__bar-btn persea-unified-identity__info-toggle";
    identityInfoToggle.append(infoCircleIcon("persea-unified-icon"), "Info");
    identityInfoToggle.title = "Show alias and current session details";
    identityInfoToggle.setAttribute("aria-label", "Session info");
    identityInfoToggle.setAttribute("aria-expanded", String(defaultInfoOpen));
    identityInfoToggle.setAttribute("aria-controls", identityInfoDrawer.id);
    this.cleanupListeners.push(bindTapActivation(
      identityInfoToggle,
      () => this.setIdentityInfo(!this.identityInfoOpen),
      () => undefined,
      () => !this.closed,
      () => this.keyInteractionGeneration,
    ));
    identityBar.append(identityInfoToggle);
    this.onSleepPaneCb = options.onSleepPane;
    this.onOpenAgentCb = options.onOpenAgent;
    const sleepButton = document.createElement("button");
    sleepButton.type = "button";
    sleepButton.className = "persea-unified-identity__bar-btn persea-unified-identity__sleep-btn";
    const sleepIcon = moonIcon("persea-unified-icon");
    sleepButton.append(sleepIcon, "Sleep");
    sleepButton.title = "Disconnect this pane and show a frozen snapshot until woken";
    sleepButton.setAttribute("aria-label", "Sleep pane");
    sleepButton.hidden = !this.onSleepPaneCb;
    this.cleanupListeners.push(bindTapActivation(
      sleepButton,
      () => {
        this.setIdentityDetails(false);
        this.onSleepPaneCb?.();
      },
      () => undefined,
      () => !this.closed && Boolean(this.onSleepPaneCb),
      () => this.keyInteractionGeneration,
    ));
    this.identitySleepButton = sleepButton;
    identityBar.append(sleepButton);
    const renameEditor = this.createSessionRenameEditor();
    const aliasEditor = this.createAliasEditor();
    this.identityAgents = new TerminalIdentityAgents({
      currentScope: () => this.pinnedAliasScope() ?? this.sessionDraftScope ?? null,
      isLive: () => !this.closed,
      interactionGeneration: () => this.keyInteractionGeneration,
      toast: (message) => this.showToast(message, 2_400),
      openAgents: (target) => {
        this.setIdentityDetails(false);
        if (this.onOpenAgentCb) {
          this.onOpenAgentCb(target);
          return;
        }
        const params = new URLSearchParams({ section: "agents" });
        if (target.agent) params.set("agent", target.agent);
        else if (target.terminal) params.set("terminal", target.terminal);
        if (target.view) params.set("view", target.view);
        this.navigateStandaloneUrl(`/#${params.toString()}`, "Agents");
      },
      workspaceNamesForSession: (session) => this.sessionSwitchHostCallbacks.workspaceNamesForSession?.(session) ?? [],
      destinationRealm: () => this.currentPaneRealm(),
      currentTerminalKey: () => {
        const scope = this.pinnedAliasScope() ?? this.sessionDraftScope;
        const parsed = scope ? sessionScopeIdentity(scope) : undefined;
        if (!parsed || !this.sessionName) return undefined;
        return Object.freeze({ realm: parsed.realm, server: parsed.server, name: this.sessionName });
      },
      sharedEditDrafts: this.sharedAgentEditDrafts,
      getParentOptions: (excludeHandle, realm) => this.identitySessionSwitcher?.getParentOptions(excludeHandle, realm) ?? [],
      ensureParentOptionsLoaded: (onLoaded) => {
        this.identitySessionSwitcher?.ensurePastAgentsForParentOptions(onLoaded);
      },
      onEditorOpen: () => {
        this.identitySessionSwitcher?.closeEditor(false);
      },
      onAgentPatched: (record) => {
        this.applyAgentPatchedToInventory(record);
      },
      fallbackFocusTarget: () => this.identityTag,
    });
    identityInfoDrawer.append(renameEditor, aliasEditor, identityFacts, this.identityAgents.details);
    identityDetails.append(identityBar, this.identityAgents.strip, identityInfoDrawer, identitySessionList, identitySessionStatus, this.identityAgents.statusRegion);
    const tag = document.createElement("button");
    tag.type = "button";
    tag.className = "persea-unified-tag";
    tag.setAttribute("aria-expanded", "false");
    tag.setAttribute("aria-controls", identityDetails.id);
    const dot = document.createElement("span");
    dot.className = "persea-unified-tag__dot";
    dot.dataset.state = "pending";
    // The dot is decoration: its meaning is in the tag's accessible name, so a
    // reader is never asked to interpret a colour.
    dot.setAttribute("aria-hidden", "true");
    const agentBadge = document.createElement("span");
    agentBadge.className = "persea-agent-mono persea-unified-tag__agent";
    agentBadge.hidden = true;
    agentBadge.setAttribute("role", "img");
    const tagLabels = document.createElement("span");
    tagLabels.className = "persea-unified-tag__labels";
    const tagName = document.createElement("span");
    tagName.className = "persea-unified-tag__name";
    const tagAlias = document.createElement("span");
    tagAlias.className = "persea-unified-tag__alias";
    tagAlias.hidden = true;
    const tagReadiness = document.createElement("span");
    tagReadiness.className = "persea-unified-tag__readiness";
    tagReadiness.hidden = true;
    tagLabels.append(tagAlias, tagName, tagReadiness);
    tag.append(dot, agentBadge, tagLabels);
    identity.append(tag, identityDetails);
    this.cleanupListeners.push(bindTapActivation(
      tag,
      () => this.setIdentityDetails(Boolean(identityDetails.hidden)),
      () => undefined,
      () => !this.closed,
      () => this.keyInteractionGeneration,
    ));
    this.identityTag = tag;
    this.identityDot = dot;
    this.identityAgentBadge = agentBadge;
    this.identityName = tagName;
    this.identityAlias = tagAlias;
    this.identityReadiness = tagReadiness;
    this.identityDetails = identityDetails;
    this.identityInfoToggle = identityInfoToggle;
    this.identityInfoDrawer = identityInfoDrawer;
    this.identityFacts = identityFacts;
    this.identitySessionList = identitySessionList;
    this.identitySessionStatus = identitySessionStatus;
    const controls = document.createElement("div");
    controls.className = "persea-unified-toolbar__controls";
    const viewPopover = document.createElement("div");
    viewPopover.className = "persea-unified-view-popover";
    viewPopover.id = `persea-unified-view-${(toolbarSerial += 1)}`;
    viewPopover.hidden = true;
    viewPopover.setAttribute("role", "group");
    viewPopover.setAttribute("aria-label", "Text size and tmux size");

    // Section 1: local rendering text size only — never emits a tmux resize.
    const textSection = document.createElement("div");
    textSection.className = "persea-unified-view-popover__text";
    textSection.setAttribute("role", "group");
    const textHeadingId = `persea-unified-text-heading-${(toolbarSerial += 1)}`;
    textSection.setAttribute("aria-labelledby", textHeadingId);
    const textSectionHead = document.createElement("div");
    textSectionHead.className = "persea-unified-view-popover__section-head";
    const textHeading = document.createElement("div");
    textHeading.className = "persea-unified-view-popover__heading";
    textHeading.id = textHeadingId;
    const textTitle = document.createElement("span");
    textTitle.className = "persea-unified-view-popover__title";
    textTitle.textContent = "Text size";
    const textScope = document.createElement("span");
    textScope.className = "persea-unified-view-popover__scope";
    textScope.textContent = this.workspaceCellMode ? " \u00b7 this pane only" : " \u00b7 this view only";
    textHeading.append(textTitle, textScope);
    const fontResetButton = document.createElement("button");
    fontResetButton.type = "button";
    fontResetButton.className = "persea-unified-view-popover__font-reset";
    fontResetButton.textContent = "Reset";

    const viewZoom = document.createElement("div");
    viewZoom.className = "persea-unified-view-popover__zoom";
    const zoomOut = document.createElement("button");
    zoomOut.type = "button";
    zoomOut.className = "persea-unified-view-popover__zoom-symbol persea-unified-view-popover__zoom-out";
    zoomOut.textContent = "Zoom out";
    zoomOut.setAttribute("aria-label", "Zoom out");
    zoomOut.title = "Decrease text size (this view only)";
    const fontReadout = document.createElement("span");
    fontReadout.className = "persea-unified-view-popover__font-readout";
    fontReadout.setAttribute("aria-live", "polite");
    const zoomIn = document.createElement("button");
    zoomIn.type = "button";
    zoomIn.className = "persea-unified-view-popover__zoom-symbol persea-unified-view-popover__zoom-in";
    zoomIn.textContent = "Zoom in";
    zoomIn.setAttribute("aria-label", "Zoom in");
    zoomIn.title = "Increase text size (this view only)";
    textSectionHead.append(textHeading, fontReadout);

    const textFitRow = document.createElement("div");
    textFitRow.className = "persea-unified-text-fit";
    const makeTextFitButton = (mode: TerminalFontFit, label: string, ariaLabel: string, title: string): HTMLButtonElement => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "persea-unified-text-fit__btn";
      btn.dataset.textFit = mode;
      btn.textContent = label;
      btn.setAttribute("aria-label", ariaLabel);
      btn.setAttribute("aria-pressed", "false");
      btn.title = title;
      return btn;
    };
    const fitTextBoth = makeTextFitButton("both", "Both", "Fit text (both)", "Fit text to width and height (this view only)");
    const fitTextWidth = makeTextFitButton("width", "Width", "Fit text (width)", "Fit text to width; scroll vertically (this view only)");
    const fitTextHeight = makeTextFitButton("height", "Height", "Fit text (height)", "Fit text to height; scroll horizontally if needed (this view only)");
    viewZoom.append(zoomOut, fitTextBoth, zoomIn);
    textFitRow.append(fitTextHeight, fitTextWidth, fontResetButton);
    textSection.append(textSectionHead, viewZoom, textFitRow);

    this.textSectionScope = textScope;
    this.fontReadout = fontReadout;
    this.fontResetButton = fontResetButton;
    this.textFitButtons = Object.freeze({
      both: fitTextBoth,
      width: fitTextWidth,
      height: fitTextHeight,
    });
    const geometryReadout = document.createElement("button");
    geometryReadout.type = "button";
    geometryReadout.className = "persea-unified-geometry persea-unified-view-disclosure";
    geometryReadout.setAttribute("aria-live", "polite");
    geometryReadout.setAttribute("aria-controls", viewPopover.id);
    geometryReadout.setAttribute("aria-expanded", "false");
    geometryReadout.title = "Text size and tmux size";
    // Select is a plain toggle (Select ⇄ Selecting) whose second tap
    // always leaves the frozen overlay, selection or not. The copy of that
    // selection lives on the Paste slot next to it: while text is selected
    // nothing can be pasted, so that box reads Copy, then the outcome, then
    // Paste again. Both boxes are fixed-width; only their language changes.
    const selectContext = document.createElement("button");
    selectContext.type = "button";
    selectContext.className = "persea-unified-copy persea-unified-select-context";
    // the word lives in its own span so gates can measure it
    // against the button's content box; the button keeps its own token —
    // font, height, padding — and its accessible name (aria-label).
    this.selectWord = wordedButton(selectContext, "Select");
    selectContext.title = "Select terminal text";
    selectContext.setAttribute("aria-label", "Select terminal text");
    selectContext.setAttribute("aria-pressed", "false");
    selectContext.dataset.selectState = "select";
    const paste = document.createElement("button");
    paste.type = "button";
    paste.className = "persea-unified-toolbar-paste";
    this.pasteWord = wordedButton(paste, "");
    this.pasteWord.append(clipboardIcon("clipboard"));
    paste.title = "Open clipboard";
    paste.setAttribute("aria-label", "Open clipboard");
    paste.setAttribute("aria-haspopup", "dialog");
    paste.dataset.pasteState = "paste";
    // A tap on these boxes collapses the document selection before the action
    // runs; the gesture flag keeps the frozen selection value alive across it.
    const beginSelectContextGesture = () => { this.selectContextGesture = true; };
    const endSelectContextGesture = () => { setTimeout(() => { this.selectContextGesture = false; }, 0); };
    const keepSelectionDuringTap = (button: HTMLButtonElement): void => {
      button.addEventListener("pointerdown", beginSelectContextGesture, true);
      for (const type of ["pointerup", "pointercancel", "lostpointercapture"] as const) {
        button.addEventListener(type, endSelectContextGesture, true);
      }
      this.cleanupListeners.push(
        () => button.removeEventListener("pointerdown", beginSelectContextGesture, true),
        ...(["pointerup", "pointercancel", "lostpointercapture"] as const).map((type) =>
          () => button.removeEventListener(type, endSelectContextGesture, true)),
      );
    };
    keepSelectionDuringTap(selectContext);
    keepSelectionDuringTap(paste);
    this.selectContextButton = selectContext;
    this.pasteSlotButton = paste;
    this.cleanupListeners.push(bindExplainedTapActivation(
      paste,
      (event) => this.activatePasteSlot(event),
      () => this.openExplainer("paste", paste),
      () => undefined,
      () => !this.closed && !paste.disabled,
      () => this.keyInteractionGeneration,
    ));
    // The copy OUTCOME still has to reach a screen reader, and it is the one
    // thing the button's own state cannot say. It lives in a visually hidden
    // live region: announced, never painted, and outside the row's layout, so
    // it cannot move a box.
    const copyStatus = document.createElement("span");
    copyStatus.className = "persea-unified-copy-status";
    copyStatus.setAttribute("role", "status");
    copyStatus.setAttribute("aria-live", "polite");
    this.selectAnnouncement = copyStatus;
    // The ONE quick-actions opener, on every pointer. It used to be a
    // floating puck on a coarse pointer and this button on a fine one, so a
    // phone paid terminal area for a control a laptop kept in the row — and
    // the two had to be swapped whenever the pointer medium changed. One
    // control in one place is the same surface with none of that.
    //
    // It carries the puck's keyboard-preserving activation, which it now needs:
    // on a phone this is the control an operator reaches with the keyboard up,
    // and a button that takes focus on tap would drop it. The pointerdown is
    // cancelled (focus never moves), the action fires on the tap's pointerup,
    // and a keyboard-driven activation still arrives as a detail-0 click.
    const quickActions = document.createElement("button");
    quickActions.type = "button";
    quickActions.className = "persea-unified-quick-actions";
    quickActions.replaceChildren(clipboardIcon("menu"));
    quickActions.title = "Quick actions";
    quickActions.setAttribute("aria-label", "Quick actions");
    quickActions.setAttribute("aria-expanded", "false");
    keepSelectionDuringTap(quickActions);
    this.cleanupListeners.push(bindTapActivation(
      quickActions,
      () => this.setSheet(!this.sheetOpen),
      () => undefined,
      () => !this.closed,
      () => this.keyInteractionGeneration,
    ));
    this.quickActionsToggle = quickActions;
    // The composer's fine-pointer affordance. The key bar only exists on
    // coarse pointers, so the always-present toolbar carries the same toggle
    // for desktop; on a phone it works too, at the cost of one keyboard
    // round-trip (the composer textarea's focus brings it back).
    const composerToggle = document.createElement("button");
    composerToggle.type = "button";
    composerToggle.className = "persea-unified-composer-toggle";
    composerToggle.replaceChildren(clipboardIcon("compose"));
    composerToggle.title = "Open composer";
    composerToggle.setAttribute("aria-label", "Open composer");
    composerToggle.setAttribute("aria-expanded", "false");
    this.cleanupListeners.push(bindTapActivation(
      composerToggle,
      (event) => this.toggleComposer(event),
      () => undefined,
      () => !this.closed,
      () => this.keyInteractionGeneration,
    ));
    this.composerToggles.push(composerToggle);
    // The retired one-time hint remains as state only so old lifecycle paths
    // can settle it. It is deliberately not rendered in the compact row.
    const fitHint = document.createElement("button");
    fitHint.type = "button";
    fitHint.className = "persea-unified-fit-hint";
    fitHint.textContent = "Tap \u2195 to fit tmux rows";
    fitHint.title = "Dismiss";
    fitHint.setAttribute("aria-label", "Tap \u2195 to fit tmux rows (dismiss this hint)");
    fitHint.hidden = true;
    this.cleanupListeners.push(bindGenerationFencedClickActivation(
      fitHint,
      () => this.dismissFitHint(),
      () => !this.closed,
      () => this.keyInteractionGeneration,
    ));
    const viewSize = this.createGeometryForm("view");
    // Theme remains on the dashboard, and the composer face now lives in the
    // composer header. This popover separates local text sizing from explicit
    // tmux window sizing into two unmistakably scoped sections.
    viewPopover.append(textSection, viewSize);
    if (options.capabilityMode === "observe") {
      composerToggle.hidden = true;
      const modeBadge = document.createElement("span");
      modeBadge.className = "persea-unified-mode-badge";
      modeBadge.textContent = "Read-only";
      controls.append(modeBadge);
      if (options.switchToControl) {
        const switchToControl = options.switchToControl;
        const takeControlLink = document.createElement("a");
        takeControlLink.className = "persea-unified-take-control-link";
        takeControlLink.href = switchToControl.href();
        takeControlLink.textContent = "Take control";
        takeControlLink.title = "Open this session in control mode";
        this.cleanupListeners.push(bindTapActivation(
          takeControlLink,
          (event) => {
            takeControlLink.href = switchToControl.href();
            if (event.isTrusted) void switchToControl.activate();
          },
          () => undefined,
          () => !this.closed && takeControlLink.isConnected,
          () => this.keyInteractionGeneration,
        ));
        controls.append(takeControlLink);
      }
    }
    this.onOpenFileCb = options.onOpenFile;
    this.onBrowseFilesCb = options.onBrowseFiles;
    this.onOpenNotesCb = options.onOpenNotes;
    this.onQuickShellCb = options.onQuickShell;
    let mountedAgentsMenu: AgentsMenu | undefined;
    if (!options.workspaceCell && (options.onQuickShell || options.onOpenNotes || options.onBrowseFiles || options.sessionSwitch)) {
      const toolsGroup = document.createElement("div");
      toolsGroup.className = "persea-unified-toolbar__group";
      toolsGroup.dataset.group = "tools";
      if (options.onQuickShell) {
        const quickShellBtn = document.createElement("button");
        quickShellBtn.type = "button";
        quickShellBtn.className = "persea-unified-quick-shell persea-tool";
        quickShellBtn.dataset.tool = "shell";
        const shellLabel = document.createElement("span");
        shellLabel.className = "persea-tool__label";
        shellLabel.textContent = "Shell";
        const quickShellDot = document.createElement("span");
        quickShellDot.className = "persea-unified-quick-shell__dot";
        quickShellDot.setAttribute("aria-hidden", "true");
        quickShellDot.hidden = true;
        const quickShellCount = document.createElement("span");
        quickShellCount.className = "persea-unified-quick-shell__count";
        quickShellCount.setAttribute("aria-hidden", "true");
        quickShellCount.hidden = true;
        quickShellBtn.append(shellIcon("persea-tool__icon"), shellLabel, quickShellDot, quickShellCount);
        quickShellBtn.title = "Open quick shell";
        quickShellBtn.setAttribute("aria-label", "Open quick shell");
        quickShellBtn.setAttribute("aria-pressed", "false");
        quickShellBtn.hidden = true;
        this.cleanupListeners.push(bindTapActivation(
          quickShellBtn,
          () => {
            this.agentsMenu?.close(false);
            this.onQuickShellCb?.();
          },
          () => undefined,
          () => !this.closed && !quickShellBtn.hidden,
          () => this.keyInteractionGeneration,
        ));
        this.quickShellToolbarBtn = quickShellBtn;
        this.quickShellToolbarDot = quickShellDot;
        this.quickShellToolbarCount = quickShellCount;
        toolsGroup.append(quickShellBtn);
      }
      if (options.onOpenNotes) {
        const notesBtn = document.createElement("button");
        notesBtn.type = "button";
        notesBtn.className = "persea-unified-notes persea-tool";
        notesBtn.dataset.tool = "notes";
        const notesLabel = document.createElement("span");
        notesLabel.className = "persea-tool__label";
        notesLabel.textContent = "Notes";
        notesBtn.append(notesIcon("persea-tool__icon"), notesLabel);
        notesBtn.title = "Open Notes drawer";
        notesBtn.setAttribute("aria-label", "Open Notes drawer");
        notesBtn.hidden = true;
        this.cleanupListeners.push(bindTapActivation(
          notesBtn,
          () => {
            this.agentsMenu?.close(false);
            const paneRealm = this.currentPaneRealm();
            const realm = paneRealm && this.noteRealms.includes(paneRealm) ? paneRealm : this.noteRealms[0];
            if (realm) {
              this.onOpenNotesCb?.(realm);
            }
          },
          () => undefined,
          () => !this.closed && !notesBtn.hidden,
          () => this.keyInteractionGeneration,
        ));
        this.notesToolbarBtn = notesBtn;
        toolsGroup.append(notesBtn);
      }
      if (options.onBrowseFiles) {
        const filesBtn = document.createElement("button");
        filesBtn.type = "button";
        filesBtn.className = "persea-unified-files persea-tool";
        filesBtn.dataset.tool = "files";
        const filesLabel = document.createElement("span");
        filesLabel.className = "persea-tool__label";
        filesLabel.textContent = "Files";
        filesBtn.append(filesTreeIcon("persea-tool__icon"), filesLabel);
        filesBtn.title = "Open file browser drawer";
        filesBtn.setAttribute("aria-label", "Open file browser drawer");
        filesBtn.hidden = true;
        this.cleanupListeners.push(bindTapActivation(
          filesBtn,
          () => {
            this.agentsMenu?.close(false);
            const realm = this.currentPaneRealm();
            if (realm && this.fileBrowserRealms.includes(realm)) {
              this.onBrowseFilesCb?.(realm);
            }
          },
          () => undefined,
          () => !this.closed && !filesBtn.hidden,
          () => this.keyInteractionGeneration,
        ));
        this.filesToolbarBtn = filesBtn;
        toolsGroup.append(filesBtn);
      }
      if (options.sessionSwitch) {
        const switchOpts = options.sessionSwitch;
        const agentsBtn = document.createElement("button");
        agentsBtn.type = "button";
        agentsBtn.className = "persea-unified-agents persea-tool";
        agentsBtn.dataset.tool = "agents";
        agentsBtn.hidden = true;
        const agentsLabel = document.createElement("span");
        agentsLabel.className = "persea-tool__label";
        agentsLabel.textContent = "Agents";
        const agentsDot = document.createElement("span");
        agentsDot.className = "persea-tool__dot";
        agentsDot.setAttribute("aria-hidden", "true");
        const agentsCount = document.createElement("span");
        agentsCount.className = "persea-tool__count";
        agentsCount.setAttribute("aria-hidden", "true");
        agentsCount.hidden = true;
        agentsBtn.append(agentsIcon("persea-tool__icon"), agentsLabel, agentsCount, agentsDot, chevronDownIcon("persea-tool__caret"));
        this.cleanupListeners.push(bindTapActivation(
          agentsBtn,
          () => {
            this.agentsMenu?.toggle();
          },
          () => undefined,
          () => !this.closed && !agentsBtn.hidden,
          () => this.keyInteractionGeneration,
        ));
        const agentsMenu = new AgentsMenu({
          doc: document,
          win: window,
          host: "standalone",
          trigger: agentsBtn,
          getSessions: () => this.sessionInventory?.sessions ?? [],
          quickShells: {
            agents: () => this.quickShellAgents(),
            scope: () => "standalone",
            shown: () => this.quickShellState.shownScope,
            open: (agent, keep) => { this.openQuickShell(agent, keep, true); },
          },
          getInventoryAgeMs: () => this.sessionInventoryFetchedAtMs > 0
            ? Math.max(0, Date.now() - this.sessionInventoryFetchedAtMs)
            : Number.POSITIVE_INFINITY,
          getCurrentWorkspace: () => this.agentGroupOrderCb?.()?.current,
          getSavedWorkspaces: () => this.agentGroupOrderCb?.()?.saved ?? this.agentsWorkspaceCache,
          getCurrentDraftScope: () => this.options.sessionSwitch?.currentDraftScope() ?? null,
          getFinishedKeys: () => this.standaloneAgentTracker.finishedKeys(),
          onJumpNextAttention: () => this.jumpToNextAttentionStandalone(),
          isSelectable: (session) => session.unified?.state === "open" || session.unified?.state === "adoptable",
          onRefresh: async () => {
            const [invOk] = await Promise.all([
              this.loadSessionInventory(true),
              this.loadWorkspacesForAgentsMenu(true),
            ]);
            return invOk;
          },
          onSelectSession: (session) => {
            void this.selectSession(session);
          },
          onInsertRef: (text, _session, expectedScope) => (
            this.insertAgentRef(text, expectedScope, () => { this.agentsMenu?.close(false); })
          ),
          canInsertRef: () => Boolean(this.currentInsertTarget()),
          insertDisabledTitle: () => this.insertDisabledTitle(),
          getDestinationRealm: () => this.currentInsertTarget()?.realm ?? this.currentPaneRealm(),
          getInsertTarget: () => this.currentInsertTarget(),
          onActivatePastTerminal: (record: AgentRegistryRecord) => {
            const session = findLiveSessionForPastRecord(record, this.sessionInventory?.sessions ?? []);
            if (!session) return;
            const currentScope = this.options.sessionSwitch?.currentDraftScope() ?? null;
            if (session.draftScope === currentScope) return;
            if (session.unified?.state === "open" || session.unified?.state === "adoptable") {
              void this.selectSession(session);
            }
          },
          onAgentPatched: (record: AgentRegistryRecord) => {
            this.applyAgentPatchedToInventory(record);
          },
          onPreviewTarget: (target) => {
            this.previewedQuickShell = target?.quickShell ? target.scope : undefined;
            this.syncQuickShellPreview();
          },
          onOpenAllAgents: (query) => this.openAllAgentsPage(query),
          onOpenAgentSettings: () => this.openAgentSettings(),
          onOpenChange: () => this.insertEditors.moveOn(),
          onBeforeOpen: () => {
            this.claimPopover("none");
            if (!this.agentsWorkspacesLoaded && switchOpts.loadWorkspaces) {
              void this.loadWorkspacesForAgentsMenu(false);
            }
          },
          onVisibilityChange: (summary) => {
            this.syncAgentsTile(summary);
          },
        });
        this.agentsToolbarBtn = agentsBtn;
        this.agentsMenu = agentsMenu;
        mountedAgentsMenu = agentsMenu;
        const nextAttnBtn = document.createElement("button");
        nextAttnBtn.type = "button";
        nextAttnBtn.className = "persea-unified-next-attn persea-tool persea-tool--next-attn";
        nextAttnBtn.hidden = true;
        nextAttnBtn.title = "Jump to next waiting agent";
        nextAttnBtn.setAttribute("aria-label", "Jump to next agent needing attention");
        this.cleanupListeners.push(bindTapActivation(
          nextAttnBtn,
          () => this.jumpToNextAttentionStandalone(),
          () => undefined,
          () => !this.closed && !nextAttnBtn.hidden,
          () => this.keyInteractionGeneration,
        ));
        this.nextAttnToolbarBtn = nextAttnBtn;
        const onGlobalAgentPatched = (event: Event): void => {
          if (this.closed) return;
          const record = (event as CustomEvent<AgentRegistryRecord>).detail;
          if (record?.handle) this.applyAgentPatchedToInventory(record);
        };
        window.addEventListener(AGENT_PATCHED_EVENT, onGlobalAgentPatched);
        this.cleanupListeners.push(() => window.removeEventListener(AGENT_PATCHED_EVENT, onGlobalAgentPatched));
        const standalonePollId = window.setInterval(() => {
          if (this.closed || this.aliasBusy) return;
          const prefs = readAgentPreferences(window.localStorage);
          if (!prefs.enabled) return;
          if (document.visibilityState !== "visible" && !shouldPollHiddenAgentNotifications(prefs, window)) return;
          void this.loadSessionInventory(true);
        }, 30_000);
        this.cleanupListeners.push(() => window.clearInterval(standalonePollId));
        const onStandaloneWindowFocus = (): void => {
          if (this.closed) return;
          const activeScope = this.options.sessionSwitch?.currentDraftScope() ?? this.sessionDraftScope ?? null;
          if (!activeScope) return;
          const curSess = this.sessionInventory?.sessions.find((s) => s.draftScope === activeScope);
          const cleared = (curSess?.agent?.handle ? this.standaloneAgentTracker.markViewed(curSess.agent.handle) : false)
            || this.standaloneAgentTracker.markViewed(activeScope);
          if (cleared && this.sessionInventory) {
            this.syncStandaloneAgentsState(this.sessionInventory);
            this.agentsMenu?.sync();
          }
        };
        window.addEventListener("focus", onStandaloneWindowFocus);
        this.cleanupListeners.push(() => window.removeEventListener("focus", onStandaloneWindowFocus));
        toolsGroup.append(agentsBtn, nextAttnBtn);
      }
      this.agentsToolbarGroup = toolsGroup;
      controls.append(selectContext, paste, toolsGroup, geometryReadout, quickActions, composerToggle);
    } else {
      controls.append(selectContext, paste, geometryReadout, quickActions, composerToggle);
    }
    const explainer = document.createElement("div");
    explainer.className = "persea-unified-explainer";
    explainer.hidden = true;
    explainer.setAttribute("role", "dialog");
    explainer.setAttribute("aria-modal", "false");
    const explainerHeading = document.createElement("h3");
    explainerHeading.className = "persea-unified-explainer__heading";
    const explainerBody = document.createElement("div");
    explainerBody.className = "persea-unified-explainer__body";
    explainer.append(explainerHeading, explainerBody);
    if (mountedAgentsMenu) toolbar.append(identity, controls, viewPopover, explainer, mountedAgentsMenu.element);
    else toolbar.append(identity, controls, viewPopover, explainer);
    this.explainerPopover = explainer;
    this.explainerHeading = explainerHeading;
    this.explainerBody = explainerBody;
    this.viewPopover = viewPopover;
    // The popover closes on a pointer landing outside the toolbar or on
    // Escape; it stays open across its own controls so zoom can be repeated.
    const onToolbarOutsidePointer = (event: PointerEvent) => {
      if (this.volatileConfirmDialog?.open) return;
      const target = event.target as Node | null;
      if (this.agentsMenu?.isOpen() && !this.agentsMenu.containsTarget(target) && !this.agentsToolbarBtn?.contains(target)) {
        this.agentsMenu.close(false);
      }
      if (toolbar.contains(target)) return;
      if (this.viewPopoverOpen) this.setViewPopover(false);
      if (!this.identityDetails.hidden) this.setIdentityDetails(false);
      if (!this.explainerPopover.hidden) this.closeExplainer();
    };
    const onToolbarKeydown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
      if (this.volatileConfirmDialog?.open) return;
      if (event.isTrusted && this.linkUI?.handleEscape()) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        return;
      }
      if (this.agentsMenu?.isOpen()) {
        event.preventDefault();
        event.stopPropagation();
        this.agentsMenu.handleEscape();
        return;
      }
      if (!this.explainerPopover.hidden) {
        event.preventDefault();
        event.stopPropagation();
        const restore = this.explainerReturnFocus;
        this.closeExplainer();
        if (!this.selectMode && restore?.isConnected) restore.focus({ preventScroll: true });
        return;
      }
      if (this.viewPopoverOpen) {
        event.preventDefault();
        event.stopPropagation();
        const restoreDisclosureFocus = document.activeElement instanceof HTMLElement
          && this.viewPopover.contains(document.activeElement);
        this.setViewPopover(false);
        // A terminal-focused operator may open View without giving it focus.
        // Preserve that xterm/software-keyboard posture on Escape; only return
        // focus to the disclosure when Escape actually came from the popover.
        if (restoreDisclosureFocus) geometryReadout.focus({ preventScroll: true });
        return;
      }
      if (!this.identityDetails.hidden) {
        event.preventDefault();
        event.stopPropagation();
        if (this.identityAgents.handleEscape(tag)) return;
        if (this.identitySessionSwitcher?.handleEscape()) return;
        this.setIdentityDetails(false);
        tag.focus({ preventScroll: true });
        return;
      }
    };
    document.addEventListener("pointerdown", onToolbarOutsidePointer, true);
    document.addEventListener("keydown", onToolbarKeydown, true);
    this.cleanupListeners.push(
      () => document.removeEventListener("pointerdown", onToolbarOutsidePointer, true),
      () => document.removeEventListener("keydown", onToolbarKeydown, true),
    );
    const viewport = document.createElement("div");
    viewport.className = "persea-unified-scroll";
    const scrollRange = document.createElement("div");
    scrollRange.className = "persea-unified-scroll-range";
    const historyBackdrop = new TerminalHistoryBackdrop();
    const host = document.createElement("div");
    host.className = "persea-unified-xterm";
    host.tabIndex = 0;
    host.setAttribute("role", "application");
    host.setAttribute("aria-label", "Unified terminal input");
    const liveLinkLayer = document.createElement("div");
    liveLinkLayer.className = "persea-unified-live-links";
    liveLinkLayer.setAttribute("aria-hidden", "true");
    const liveSearchLayer = document.createElement("div");
    liveSearchLayer.className = "persea-unified-live-search";
    liveSearchLayer.setAttribute("aria-hidden", "true");
    scrollRange.append(historyBackdrop.element, host, liveSearchLayer, liveLinkLayer);
    const growthProbe = document.createElement("div");
    growthProbe.className = "persea-unified-growth-probe";
    growthProbe.setAttribute("aria-hidden", "true");
    viewport.append(scrollRange, growthProbe);
    this.historyBackdrop = historyBackdrop;
    this.liveLinkLayer = liveLinkLayer;
    this.liveSearchLayer = liveSearchLayer;
    const loading = document.createElement("section");
    loading.className = "persea-unified-loading";
    loading.dataset.state = "replaying";
    loading.setAttribute("role", "status");
    loading.setAttribute("aria-live", "polite");
    loading.setAttribute("aria-atomic", "true");
    const loadingIdentity = document.createElement("span");
    loadingIdentity.className = "persea-unified-loading__identity";
    loadingIdentity.textContent = options.sessionName || "Unified terminal";
    const loadingDetail = document.createElement("span");
    loadingDetail.className = "persea-unified-loading__detail";
    loadingDetail.textContent = "Replaying…";
    loading.append(loadingIdentity, loadingDetail);
    this.loadingPanel = loading;
    this.loadingIdentityLabel = loadingIdentity;

    // The mobile key bar. A phone keyboard has no arrows, Esc, Tab or Ctrl, so
    // coarse-pointer devices get an accessory key row docked under the
    // terminal, shown exactly while the software keyboard is up (the keyboard
    // state machine below drives it together with the inset pin). Toggling
    // the bar changes only the viewport's height, and the ResizeObserver's
    // coarse-pointer height-only gate keeps that out of fitFont, so the
    // toggle cannot flap the font — the flicker that once kept this bar
    // always-visible. A fine pointer never sees the bar.
    const keyBar = document.createElement("div");
    keyBar.className = "persea-unified-keybar";
    keyBar.setAttribute("role", "toolbar");
    keyBar.setAttribute("aria-label", "Terminal keys");
    const keyRow = document.createElement("div");
    keyRow.className = "persea-unified-keybar-row";
    const keyButton = (label: string, title: string, activate: (event: Event) => void): HTMLButtonElement => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "persea-unified-keybar-key";
      button.textContent = label;
      button.title = title;
      button.setAttribute("aria-label", title);
      this.cleanupListeners.push(bindTapActivation(button, activate, () => {}, () => !this.closed, () => this.keyInteractionGeneration));
      return button;
    };
    this.keyRow = keyRow;
    const keyBankToggle = keyButton("Keys", "Terminal Keys", () => {
      const focused = document.activeElement === this.keyBankToggle;
      this.keysPanel.toggle();
      if (focused && this.keyBar.hidden) this.quickActionsToggle.focus({ preventScroll: true });
    });
    keyBankToggle.classList.add("persea-unified-keybar-key--bank");
    keyBankToggle.setAttribute("aria-expanded", "false");
    this.keyBankToggle = keyBankToggle;
    keyBar.append(keyRow, keyBankToggle);
    keyBar.hidden = true;
    this.keyBar = keyBar;
    this.keysPanel = new TerminalKeysPanel({
      generation: () => this.keyInteractionGeneration,
      isLive: () => !this.closed && !document.hidden,
      dispatch: (entry, event) => { const result = this.dispatchTerminalAction(entry, event); this.showToast(result); return result; },
      beforeChange: () => { this.keysScrollAnchor ??= this.captureAnchor(); },
      changed: () => {
        this.keyInteractionGeneration++;
        this.keyBankToggle.setAttribute("aria-expanded", String(this.keysPanel.open));
        this.keyBankToggle.setAttribute("aria-pressed", String(this.keysPanel.open));
        if (!this.keysPanel.open && this.manualKeysOpen) {
          this.manualKeysOpen = false;
          this.setKeyBarVisible(this.keyboardOpen);
        }
        this.renderCtrlLatch();
        this.composer?.remeasureInset();
        this.measureKeysPanel();
        if (this.keysScrollAnchor) {
          const anchor = this.keysScrollAnchor;
          this.keysScrollAnchor = undefined;
          this.syncNativeScroll(anchor.following, anchor);
        }
        this.scheduleReconcile();
      },
      preferencesChanged: () => this.renderKeyBar(),
      barRowVisible: () => !this.keyBar.hidden && !this.keyRow.hidden,
      keyboardOpen: () => this.keyboardOpen,
      settingsReturnFocus: () => this.quickActionsToggle,
      hideKeyboard: () => {
        if (this.pageTextEntryFocused()) (document.activeElement as HTMLElement)?.blur();
      },
    });
    this.keysPanel.element.id = `persea-terminal-keys-${toolbarSerial}`;
    keyBankToggle.setAttribute("aria-controls", this.keysPanel.element.id);
    this.renderKeyBar();
    let nativeKeysDismissTimer: number | undefined;
    const onNativeEdit = (event: Event): void => {
      const target = event.target;
      if (this.syntheticKeyDepth > 0 || this.keysPanel.element.contains(target as Node)) return;
      if (!(target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement || (target instanceof HTMLElement && target.isContentEditable))) return;
      if (!this.keysPanel.open && !this.keysPanel.hasModifiers) return;
      const character = event.isTrusted && event.cancelable && !event.defaultPrevented && target === this.terminal.textarea
        ? event instanceof KeyboardEvent && event.type === "keydown" && !event.isComposing && !event.metaKey && !event.ctrlKey && !event.altKey
          ? event.key
          : event instanceof InputEvent && event.type === "beforeinput" && event.inputType === "insertText" && !event.isComposing
            ? event.data ?? "" : ""
        : "";
      const nativeChord = this.keysPanel.takeNativeCharacter(character);
      if (event.type === "keydown" && !nativeChord) return;
      // Consume only an explicit single-letter terminal chord. Other editing
      // (including composition and paste) disarms it without touching the input.
      // Defer disclosure geometry changes until the native transaction finishes.
      const generation = ++this.keyInteractionGeneration;
      this.keysPanel.disarmForNativeInput();
      this.renderCtrlLatch();
      if (nativeChord) {
        event.preventDefault(); event.stopImmediatePropagation();
        const result = this.dispatchTerminalAction(nativeChord, event);
        if (!result.includes(" sent")) this.showToast(result);
      }
      if (nativeKeysDismissTimer !== undefined) clearTimeout(nativeKeysDismissTimer);
      nativeKeysDismissTimer = window.setTimeout(() => {
        nativeKeysDismissTimer = undefined;
        if (!this.closed && this.keyInteractionGeneration === generation) this.keysPanel.cancel();
      }, 0);
    };
    const onTerminalPointer = (): void => this.keysPanel.cancel();
    const onKeysBackground = (): void => { if (document.hidden) this.resetKeyInteractionAuthorityForLifecycle(); };
    for (const name of ["keydown", "beforeinput", "input", "compositionstart", "paste"]) {
      shell.addEventListener(name, onNativeEdit, true);
      this.cleanupListeners.push(() => shell.removeEventListener(name, onNativeEdit, true));
    }
    this.cleanupListeners.push(() => { if (nativeKeysDismissTimer !== undefined) clearTimeout(nativeKeysDismissTimer); });
    host.addEventListener("pointerdown", onTerminalPointer, true);
    document.addEventListener("visibilitychange", onKeysBackground);
    this.cleanupListeners.push(() => host.removeEventListener("pointerdown", onTerminalPointer, true), () => document.removeEventListener("visibilitychange", onKeysBackground), () => this.keysPanel.dispose());


    // Transient losses render here (aria-live so a reader hears the state
    // change); CSS hides the strip while it is empty.
    const connectionStatus = document.createElement("div");
    connectionStatus.className = "persea-unified-connection";
    connectionStatus.setAttribute("role", "status");
    connectionStatus.setAttribute("aria-live", "polite");
    // Terminal-fatal closes render here: headline, sentence, the raw code for
    // diagnosability, and a way out (dashboard; take-control when claimable).
    // Operational refusals render here and leave by themselves. The strip
    // is positioned out of the grid flow on purpose: it must never change the
    // viewport's height, because the Fit measures that height.
    const refusal = document.createElement("div");
    refusal.className = "persea-unified-refusal";
    refusal.setAttribute("role", "status");
    refusal.setAttribute("aria-live", "polite");
    refusal.hidden = true;
    // Typing paused: it sits in the strip's slot, out of the grid flow for the
    // same reason, but it stays until the operator answers it, so it holds the
    // Resume typing button and takes pointer events. The message has its own
    // element so what it says is exactly the refusal notice.
    const paused = document.createElement("div");
    paused.className = "persea-unified-paused";
    paused.hidden = true;
    const pausedMessage = document.createElement("span");
    pausedMessage.className = "persea-unified-paused__message";
    pausedMessage.setAttribute("role", "status");
    pausedMessage.setAttribute("aria-live", "polite");
    const resumeTypingButton = document.createElement("button");
    resumeTypingButton.type = "button";
    resumeTypingButton.className = "persea-unified-paused__resume";
    resumeTypingButton.textContent = "Resume typing";
    this.cleanupListeners.push(bindGenerationFencedClickActivation(
      resumeTypingButton,
      (event) => {
        // The boundary is the operator's: only their own press marks it.
        if (!event.isTrusted || !this.typingPaused) return;
        this.resumeTyping();
      },
      () => !this.closed,
      () => this.keyInteractionGeneration,
    ));
    paused.append(pausedMessage, resumeTypingButton);
    const notice = document.createElement("section");
    notice.className = "persea-unified-notice";
    notice.hidden = true;
    const noticeHeadline = document.createElement("h2");
    noticeHeadline.className = "persea-unified-notice__headline";
    const noticeDetail = document.createElement("p");
    noticeDetail.className = "persea-unified-notice__detail";
    const noticeCode = document.createElement("p");
    noticeCode.className = "persea-unified-notice__code";
    const noticeActions = document.createElement("div");
    noticeActions.className = "persea-unified-notice__actions";
    const takeControlButton = document.createElement("button");
    takeControlButton.type = "button";
    takeControlButton.className = "persea-unified-notice__take-control";
    takeControlButton.textContent = "Take control here";
    takeControlButton.hidden = true;
    this.cleanupListeners.push(bindGenerationFencedClickActivation(
      takeControlButton,
      (event) => this.onTakeControlClick(event),
      () => !this.closed,
      () => this.keyInteractionGeneration,
    ));
    const watchReadOnlyLink = document.createElement("a");
    watchReadOnlyLink.className = "persea-unified-notice__observe";
    watchReadOnlyLink.textContent = "Watch read-only";
    watchReadOnlyLink.hidden = true;
    this.cleanupListeners.push(bindTapActivation(
      watchReadOnlyLink,
      (event) => {
        if (!event.isTrusted || watchReadOnlyLink.hidden || !this.watchReadOnlyPolicy) return;
        watchReadOnlyLink.href = this.watchReadOnlyPolicy.href();
        void this.watchReadOnlyPolicy.activate();
      },
      () => undefined,
      () => !this.closed && !watchReadOnlyLink.hidden && this.watchReadOnlyPolicy !== undefined,
      () => this.keyInteractionGeneration,
    ));
    const reconnectButton = document.createElement("button");
    reconnectButton.type = "button";
    reconnectButton.className = "persea-unified-notice__reconnect";
    reconnectButton.textContent = "Reconnect";
    reconnectButton.hidden = true;
    this.cleanupListeners.push(bindGenerationFencedClickActivation(
      reconnectButton,
      (event) => {
        if (!event.isTrusted || reconnectButton.hidden || reconnectButton.disabled || this.noticePanel.hidden) return;
        reconnectButton.disabled = true;
        this.hideFailureNotice();
        this.claimIntent = true;
        this.controlLostAt = undefined;
        this.catchUpFailures = 0;
        // A trusted retry starts the existing finite recovery cycle. It never
        // reuses a capability or replays input from the disconnected socket.
        this.options.port.attachAgain?.();
      },
      () => !this.closed,
      () => this.keyInteractionGeneration,
    ));
    const noticeDashboard = document.createElement("a");
    noticeDashboard.className = "persea-unified-notice__dashboard";
    noticeDashboard.textContent = "Dashboard";
    noticeDashboard.href = "/";
    noticeActions.append(takeControlButton, watchReadOnlyLink, reconnectButton, noticeDashboard);
    notice.append(noticeHeadline, noticeDetail, noticeCode, noticeActions);
    this.connectionStatus = connectionStatus;
    this.refusalStrip = refusal;
    this.pausedNotice = paused;
    this.pausedMessage = pausedMessage;
    this.pausedResumeButton = resumeTypingButton;
    this.noticePanel = notice;
    this.noticeHeadline = noticeHeadline;
    this.noticeDetail = noticeDetail;
    this.noticeCode = noticeCode;
    this.takeControlButton = takeControlButton;
    this.watchReadOnlyLink = watchReadOnlyLink;
    this.reconnectButton = reconnectButton;

    // The composer dock: an in-flow grid row directly above the key bar. Its
    // only visible content is the composer panel, so while the panel is
    // hidden the row contributes nothing and showing or hiding the composer
    // is a height-only change to the viewport — which the ResizeObserver's
    // coarse-pointer height-only gate keeps out of fitFont, exactly like the
    // key bar row.
    const composerDock = document.createElement("div");
    composerDock.className = "persea-unified-composer-dock";
    composerDock.dataset.composer = "closed";

    // The stage is the viewport's grid track. The sheet is
    // absolutely positioned inside it, so "docked above the key bar (and the
    // composer dock)" holds by composition: the stage's bottom edge IS the top
    // of whichever bottom rows are showing, and no offset is ever published
    // or measured. Neither is a grid row, so opening the sheet changes no box
    // the ResizeObserver watches and can never reach fitFont.
    const stage = document.createElement("div");
    stage.className = "persea-unified-stage";
    this.stage = stage;
    const quick = this.buildQuickActions(quickActions);
    const readerSplit = new TerminalReaderSplit({
      stage,
      interactionGeneration: () => this.keyInteractionGeneration,
      isClosed: () => this.closed,
      getSyncState: () => this.readerSplitSyncState(),
      getZoom: () => this.localZoomFactor(),
      onVisibilityChanged: (open, detail) => {
        this.dropVeil();
        if (!open) this.clearLinkInteractions();
        this.sheetReaderSplitTile?.setAttribute("aria-pressed", String(open));
        if (this.sheetReaderSplitTile) {
          const label = this.sheetReaderSplitTile.querySelector(".persea-unified-sheet__label");
          if (label) label.textContent = open ? "Close reader" : "Reader split";
        }
        if (!open && detail?.ownedFocus) {
          const coarse = window.matchMedia?.("(pointer: coarse)").matches === true;
          if (!coarse && !this.selectMode) {
            this.focusTerminalPreservingKeyboard();
          }
        }
        this.scheduleAutoFitFont();
      },
      onOrientationChanged: () => {
        this.clearLinkInteractions();
        this.scheduleAutoFitFont();
      },
      onProjectionChanged: () => {
        this.clearLinkInteractions();
      },
      copyRich: async (plain, html) => {
        const result = await this.copyToClips(plain, html);
        return result.local;
      },
      getLinkResolveOptions: () => this.linkResolveOptions(),
      onActivateLink: (item, clientX) => {
        if (item.relative) {
          this.activateRelativeLinkAsync(item, clientX);
          return true;
        }
        return this.activateResolvedLink(item, clientX);
      },
      onPreview: (source) => this.showFormattedPreview(source),
      defaultCompact: () => readAgentPreferences().compactCodexCalls,
    });
    this.readerSplit = readerSplit;
    this.filePreviewUrl = options.filePreviewUrl ? parseSafeHttpUrl(options.filePreviewUrl) : undefined;
    this.fileBrowserRealms = options.fileBrowserRealms ? Object.freeze([...options.fileBrowserRealms]) : Object.freeze([]);
    this.noteRealms = options.noteRealms ? Object.freeze([...options.noteRealms]) : Object.freeze([]);
    this.notesRoot = normalizeNotesRoot(options.notesRoot);
    this.relativeStatVerifier.setNotesContext(this.notesRoot
      ? Object.freeze({ notesRoot: this.notesRoot, noteRealms: this.noteRealms })
      : undefined);
    this.paneRealm = options.paneRealm;
    this.beginFileActivationCb = options.beginFileActivation;
    const initialPanePath = normalizeAbsoluteDirPath(options.panePath);
    if (initialPanePath) {
      this.panePath = initialPanePath;
      this.panePathUpdatedAtMs = Date.now();
      this.panePathStatus = "known";
    } else if (options.panePathKnown) {
      this.panePathUpdatedAtMs = Date.now();
      this.panePathStatus = "known";
    }
    this.syncFilesToolbarButton();
    this.syncNotesToolbarButton();

    const fitWidthChip = document.createElement("div");
    fitWidthChip.className = "persea-unified-fit-chip";
    fitWidthChip.hidden = true;
    const fitWidthChipAction = document.createElement("button");
    fitWidthChipAction.type = "button";
    fitWidthChipAction.className = "persea-unified-fit-chip__action";
    fitWidthChipAction.textContent = "tmux width";
    const fitWidthChipDismiss = document.createElement("button");
    fitWidthChipDismiss.type = "button";
    fitWidthChipDismiss.className = "persea-unified-fit-chip__dismiss";
    fitWidthChipDismiss.textContent = "×";
    fitWidthChipDismiss.setAttribute("aria-label", "Dismiss fit width suggestion");
    fitWidthChipDismiss.title = "Dismiss";
    fitWidthChip.append(fitWidthChipAction, fitWidthChipDismiss);
    this.fitWidthChip = fitWidthChip;
    this.fitWidthChipAction = fitWidthChipAction;
    this.cleanupListeners.push(
      bindTapActivation(
        fitWidthChipAction,
        () => this.requestHorizontalFit(),
        () => undefined,
        () => !this.closed && !fitWidthChip.hidden,
        () => this.keyInteractionGeneration,
      ),
      bindTapActivation(
        fitWidthChipDismiss,
        () => {
          const cols = this.measureFitColumns();
          this.fitWidthChipDismissedKey = `${this.committedColumns}:${cols ?? 0}`;
          fitWidthChip.hidden = true;
        },
        () => undefined,
        () => !this.closed && !fitWidthChip.hidden,
        () => this.keyInteractionGeneration,
      ),
    );

    const scrollBottomButton = document.createElement("button");
    scrollBottomButton.type = "button";
    scrollBottomButton.className = "persea-unified-scroll-bottom";
    scrollBottomButton.textContent = "\u2193 Bottom";
    scrollBottomButton.setAttribute("aria-label", "Jump to bottom");
    scrollBottomButton.title = "Jump to bottom";
    scrollBottomButton.hidden = true;
    this.scrollBottomButton = scrollBottomButton;
    this.cleanupListeners.push(
      bindTapActivation(
        scrollBottomButton,
        () => {
          const restoreFocus = document.activeElement === scrollBottomButton;
          this.scrollToBottom();
          if (restoreFocus && !this.closed && !this.selectMode) {
            this.focusTerminalPreservingKeyboard();
          }
        },
        () => undefined,
        () => !this.closed && !scrollBottomButton.hidden,
        () => this.keyInteractionGeneration,
      ),
    );

    const formulaChip = document.createElement("button");
    formulaChip.type = "button";
    formulaChip.className = "persea-unified-formula-chip";
    formulaChip.textContent = "View formulas";
    formulaChip.title = "Show the answer on screen with its formulas drawn";
    formulaChip.hidden = true;
    this.formulaChip = formulaChip;
    this.cleanupListeners.push(
      () => clearTimeout(this.formulaChipTimer),
      bindTapActivation(
        formulaChip,
        () => this.previewVisibleFormulas(),
        () => undefined,
        () => !this.closed && !formulaChip.hidden,
        () => this.keyInteractionGeneration,
      ),
    );

    const selectOverlay = document.createElement("section");
    selectOverlay.className = "persea-unified-select";
    selectOverlay.hidden = true;
    selectOverlay.setAttribute("aria-label", "Frozen terminal selection");
    const selectBody = document.createElement("div");
    selectBody.className = "persea-unified-select__body";
    selectOverlay.append(selectBody);
    stage.append(viewport, readerSplit.panel, readerSplit.divider, fitWidthChip, scrollBottomButton, formulaChip, loading, quick.dock, selectOverlay);
    this.linkUI = new TerminalLinkUI({
      stage,
      statusHost: controls,
      statusBefore: geometryReadout,
      isClosed: () => this.closed,
      onToast: (message) => this.showToast(message),
      onActivateLink: (item) => this.activateResolvedLink(item),
      onPillHide: () => {
        if (!this.linkModifierHeld) this.clearLiteralLinkHighlights();
      },
    });
    this.selectOverlay = selectOverlay;
    this.selectBody = selectBody;
    this.cleanupListeners.push(bindFrozenSelectionInput(selectBody,
      () => !this.closed && this.selectMode ? this.selectEpoch : undefined,
      () => this.exitSelectMode(true),
    ));
    const onFrozenSelectionChange = () => this.refreshFrozenSelection();
    document.addEventListener("selectionchange", onFrozenSelectionChange);
    const onFrozenSelectionEscape = (event: KeyboardEvent) => {
      if (!event.isTrusted || !this.selectMode || event.key !== "Escape") return;
      if (this.volatileConfirmDialog?.open) return;
      if (!this.explainerPopover.hidden) return;
      event.preventDefault();
      event.stopPropagation();
      this.exitSelectMode();
    };
    document.addEventListener("keydown", onFrozenSelectionEscape, true);
    this.cleanupListeners.push(
      () => document.removeEventListener("selectionchange", onFrozenSelectionChange),
      () => document.removeEventListener("keydown", onFrozenSelectionEscape, true),
    );
    this.sheet = quick.sheet;
    this.sheetImageTile = quick.imageTile;
    this.sheetReaderSplitTile = quick.readerSplitTile;
    this.sheetHideKeyboardTile = quick.hideKeyboardTile;
    this.sheetOpenLinkTile = quick.openLinkTile;
    this.sheetPreviewTile = quick.previewTile;
    this.sheetStatus = quick.status;
    if (options.sessionSwitch) {
      const list = document.createElement("div");
      this.identitySessionList.append(list);
      const switcher = new SessionSwitcherView({
        root: list,
        surface: this.identityDetails,
        currentDraftScope: () => this.options.sessionSwitch?.currentDraftScope() ?? null,
        blockedMessage: (session) => this.options.sessionSwitch?.blockedMessage(session) ?? "Unified terminal unavailable",
        select: (session) => { void this.selectSession(session); },
        interactionGeneration: () => this.keyInteractionGeneration,
        fetchPreview: (session, signal) => fetchSessionPreview(session, signal),
        theme: () => unifiedTheme(this.activeThemeID),
        sharedEditDrafts: this.sharedAgentEditDrafts,
        navigateExternal: (url, label) => this.navigateStandaloneUrl(url, label),
        ...this.buildSwitcherHostCallbacks(),
      });
      this.cleanupListeners.push(() => switcher.dispose());
      this.cleanupListeners.push(bindTapActivation(
        switcher.refresh,
        () => {
          if (switcher.refreshWorkspacesIfVisible()) return;
          switcher.requestRefreshSort();
          void this.loadSessionInventory(true);
        },
        () => undefined,
        () => !this.closed,
        () => this.keyInteractionGeneration,
      ));
      this.identitySessionSwitcher = switcher;
    }
    this.fitHint = fitHint;
    // Transient notices, positioned out of the grid flow like the refusal
    // strip so they never change the viewport's height.
    const toast = document.createElement("div");
    toast.className = "persea-unified-toast";
    toast.setAttribute("role", "status");
    toast.setAttribute("aria-live", "polite");
    toast.hidden = true;
    this.toast = toast;

    // Terminal output Find capsule: floats out of grid flow inside the stage so
    // opening/closing never alters viewport height or triggers tmux resize.
    const searchBar = document.createElement("div");
    searchBar.className = "persea-unified-search";
    searchBar.setAttribute("role", "search");
    searchBar.setAttribute("aria-label", "Find in terminal");
    searchBar.hidden = true;
    const searchInput = document.createElement("input");
    searchInput.type = "search";
    searchInput.className = "persea-unified-search__input";
    searchInput.placeholder = "Find in terminal…";
    searchInput.setAttribute("aria-label", "Find in terminal");
    searchInput.setAttribute("autocomplete", "off");
    searchInput.setAttribute("autocorrect", "off");
    searchInput.setAttribute("autocapitalize", "off");
    searchInput.spellcheck = false;
    const searchCount = document.createElement("span");
    searchCount.className = "persea-unified-search__count";
    searchCount.setAttribute("aria-live", "polite");
    const makeSearchBtn = (cls: string, label: string, title: string): HTMLButtonElement => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `persea-unified-search__btn ${cls}`;
      btn.textContent = label;
      btn.title = title;
      btn.setAttribute("aria-label", title);
      return btn;
    };
    const searchCaseButton = makeSearchBtn("persea-unified-search__toggle", "Aa", "Match case");
    searchCaseButton.setAttribute("aria-pressed", "false");
    const searchRegexButton = makeSearchBtn("persea-unified-search__toggle", ".*", "Use regular expression");
    searchRegexButton.setAttribute("aria-pressed", "false");
    const searchPrevButton = makeSearchBtn("persea-unified-search__step", "↑", "Previous match (Shift+Enter)");
    const searchNextButton = makeSearchBtn("persea-unified-search__step", "↓", "Next match (Enter)");
    const searchCloseButton = makeSearchBtn("persea-unified-search__close", "×", "Close find (Escape)");
    const searchControls = document.createElement("div");
    searchControls.className = "persea-unified-search__controls";
    searchControls.append(searchCaseButton, searchRegexButton, searchPrevButton, searchNextButton, searchCloseButton);
    searchBar.append(searchInput, searchCount, searchControls);
    this.searchBar = searchBar;
    this.searchInput = searchInput;
    this.searchCount = searchCount;
    this.searchCaseButton = searchCaseButton;
    this.searchRegexButton = searchRegexButton;
    this.searchPrevButton = searchPrevButton;
    this.searchNextButton = searchNextButton;

    const onSearchInput = () => {
      if (this.closed || !this.searchOpen) return;
      this.runSearch(true);
    };
    const onSearchKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        this.stepSearch(event.shiftKey ? -1 : 1);
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        this.closeSearch(true);
      }
    };
    searchInput.addEventListener("input", onSearchInput);
    searchInput.addEventListener("keydown", onSearchKeyDown);
    const onShellSearchKeyDown = (event: KeyboardEvent) => {
      if (this.closed || this.selectMode || event.isComposing) return;
      if (this.isTerminalSearchShortcut(event)) {
        event.preventDefault();
        event.stopPropagation();
        this.openSearch();
        return;
      }
      if (event.key === "Escape" && this.searchOpen && this.searchBar.contains(event.target as Node | null)) {
        event.preventDefault();
        event.stopPropagation();
        this.closeSearch(true);
      }
    };
    shell.addEventListener("keydown", onShellSearchKeyDown);
    this.cleanupListeners.push(
      () => searchInput.removeEventListener("input", onSearchInput),
      () => searchInput.removeEventListener("keydown", onSearchKeyDown),
      () => shell.removeEventListener("keydown", onShellSearchKeyDown),
      bindGenerationFencedClickActivation(searchCaseButton, () => {
        if (this.closed) return;
        this.searchCaseSensitive = !this.searchCaseSensitive;
        this.searchCaseButton.setAttribute("aria-pressed", String(this.searchCaseSensitive));
        this.runSearch(true);
        this.searchInput.focus({ preventScroll: true });
      }, () => !this.closed, () => this.keyInteractionGeneration),
      bindGenerationFencedClickActivation(searchRegexButton, () => {
        if (this.closed) return;
        this.searchRegex = !this.searchRegex;
        this.searchRegexButton.setAttribute("aria-pressed", String(this.searchRegex));
        this.runSearch(true);
        this.searchInput.focus({ preventScroll: true });
      }, () => !this.closed, () => this.keyInteractionGeneration),
      bindGenerationFencedClickActivation(searchPrevButton, () => {
        if (this.closed) return;
        this.stepSearch(-1);
      }, () => !this.closed, () => this.keyInteractionGeneration),
      bindGenerationFencedClickActivation(searchNextButton, () => {
        if (this.closed) return;
        this.stepSearch(1);
      }, () => !this.closed, () => this.keyInteractionGeneration),
      bindGenerationFencedClickActivation(searchCloseButton, () => {
        if (this.closed) return;
        this.closeSearch(true);
      }, () => !this.closed, () => this.keyInteractionGeneration),
    );

    // Until the grant claims focus (or while a pending resize/width-refit gates
    // input), a typed key can land on <body>, <html>, or non-editable toolbar
    // chrome and be lost without the terminal hearing it; its tail must not run
    // as a command.
    if (!this.workspaceCellMode) {
      const onEarlyKey = (event: KeyboardEvent): void => {
        if (this.closed || !this.presented || !event.isTrusted || event.isComposing || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
        const target = event.target;
        if (!(target instanceof HTMLElement) || !this.isInputGated()) return;
        if (
          target !== document.body
          && target !== document.documentElement
          && (!this.shell.contains(target) || target.classList.contains("xterm-helper-textarea") || target.closest(".persea-unified-select, .persea-unified-reader"))
        ) return;
        if (target.matches("input, textarea, select") || target.isContentEditable) return;
        if (target.closest("button, a") && (event.key === "Enter" || event.key === " ")) return;
        if (event.key.length !== 1 && event.key !== "Enter" && event.key !== "Backspace") return;
        this.notePendingHumanInputDropped();
      };
      window.addEventListener("keydown", onEarlyKey, true);
      this.cleanupListeners.push(() => window.removeEventListener("keydown", onEarlyKey, true));
    }

    // Every passing surface lives in one column over the stage; the order here
    // is the order on screen (see .persea-unified-notices).
    const notices = document.createElement("div");
    notices.className = "persea-unified-notices";
    notices.setAttribute("role", "group");
    notices.setAttribute("aria-label", "Terminal notifications");
    notices.append(notice, searchBar, connectionStatus, paused, refusal, toast);
    shell.append(toolbar, notices, stage, composerDock, this.keysPanel.element, keyBar, copyStatus);
    const keysPointerDown = (event: PointerEvent): void => { this.keysPointers.add(event.pointerId); };
    const keysPointerEnd = (event: PointerEvent): void => {
      // Wait until the activation handler has completed before moving controls.
      queueMicrotask(() => { this.keysPointers.delete(event.pointerId); if (!this.closed && this.presented) this.measureKeysPanel(); });
    };
    shell.addEventListener("pointerdown", keysPointerDown, true);
    window.addEventListener("pointerup", keysPointerEnd, true);
    window.addEventListener("pointercancel", keysPointerEnd, true);
    this.cleanupListeners.push(() => shell.removeEventListener("pointerdown", keysPointerDown, true), () => window.removeEventListener("pointerup", keysPointerEnd, true), () => window.removeEventListener("pointercancel", keysPointerEnd, true));
    const keysResize = new ResizeObserver(() => {
      if (this.closed || !this.presented || this.keysResizeFrame !== undefined) return;
      // The composer and key strip share a height budget. Settle those writes
      // together outside ResizeObserver delivery, after the strip mode is known.
      this.keysResizeFrame = requestAnimationFrame(() => {
        this.keysResizeFrame = undefined;
        if (!this.closed && this.presented) { this.measureKeysPanel(); this.composer?.remeasureInset(); }
      });
    });
    keysResize.observe(shell);
    keysResize.observe(composerDock);
    keysResize.observe(toolbar);
    keysResize.observe(keyBar);
    this.cleanupListeners.push(() => { keysResize.disconnect(); if (this.keysResizeFrame !== undefined) { cancelAnimationFrame(this.keysResizeFrame); this.keysResizeFrame = undefined; } }, () => this.barKeyDisposers.splice(0).forEach((dispose) => dispose()));
    options.root.replaceChildren(shell);
    this.shell = shell;
    this.insetViewport = options.viewportInset ?? (typeof window === "undefined" ? undefined : window.visualViewport ?? undefined);

    this.terminal = new Terminal({
      allowProposedApi: false,
      cols: 80,
      rows: 24,
      scrollback: this.scrollbackRows,
      convertEol: false,
      fontFamily: terminalFontStack(this.activeTerminalFont),
      fontSize: this.effectiveFont() ?? UNIFIED_SEED_FONT_SIZE,
      lineHeight: 1,
      theme: initialTheme.xterm,
      linkHandler: {
        allowNonHttpProtocols: true,
        activate: () => {
          // Handled exclusively by the unified capture-phase modifier-click
          // controller so OSC 8 and literal links share one gesture, never
          // invoke window.confirm, and never double-open tabs.
        },
        hover: (event, uri, range) => {
          if (this.closed || !this.presented || this.selectMode || this.historyDrag?.active) return;
          const resolved = resolveOscLinkUri(uri, this.linkResolveOptions());
          if (!resolved) {
            this.clearActiveOscLink();
            return;
          }
          const snapshotText = this.readBufferRangeText(range);
          this.activeOscLink = Object.freeze({
            url: resolved.url,
            raw: resolved.raw,
            copyText: resolved.copyText,
            kind: resolved.kind,
            ...(resolved.file ? { file: resolved.file } : {}),
            range,
            snapshotText,
            generation: this.generation,
          });
          if (!isLinkActivationModifier(event)) {
            this.clearLinkHoverVisuals();
            return;
          }
          this.clearLiteralLinkHighlights();
          this.shell.dataset.linkHover = "true";
          this.linkUI.showStatus({ url: resolved.url, label: resolved.raw, copyText: resolved.copyText, kind: resolved.kind });
        },
        leave: () => {
          this.clearActiveOscLink();
        },
      },
    });
    openTerminalWithStyleNonce(this.terminal, host, options.styleNonce);
    this.cleanupListeners.push(onTerminalFontsLateLoad(() => this.handleLateTerminalFontLoad()));
    // If xterm opened while hidden/detached (display:none or disconnected),
    // DomRenderer's WidthCache probes read offsetWidth=0 and stamp ~cellWidth
    // inline letter-spacing onto .xterm-rows. Mark the renderer dirty so the
    // first measurable presented frame clears WidthCache and recomputes spacing.
    if (!shell.isConnected || viewport.clientWidth <= 0 || viewport.clientHeight <= 0) {
      this.needsRendererRefresh = true;
    }
    // OSC 52 clipboard capture: exactly ONE handler per xterm instance, disposed
    // with that instance — no addon, no package dependency, and no global
    // parser state that could cross panes. Every sequence is consumed with
    // `true`, so a READ or a malformed payload produces no reply and no
    // browser-to-pane byte; only a valid `c`/`p` write reaches the
    // device-local coalescer.
    this.terminalDisposables.push(this.terminal.parser.registerOscHandler(52, (data) => {
      // Only live output on a currently presented pane may update the device
      // clipboard via OSC 52; historical replay bytes and hidden Warm/Undo
      // parked panes must never clobber what the operator copied in a visible pane.
      if (!this.closed && this.presented && !this.replaying && this.committed) {
        const verdict = parseOSC52(data);
        if (verdict.kind === "write") this.options.snippets?.publishOSC(verdict.body);
        // The program believes its copy worked, so a dropped one must be said.
        else if (verdict.reason === "oversize") this.showToast(OSC_COPY_TOO_LARGE_TEXT, LONG_TOAST_MS);
      }
      return true;
    }));
    // DECRQM (CSI ? Ps $ p / CSI Ps $ p) suppression: tmux is the authoritative
    // PTY terminal that answers mode queries directly to the pane (e.g. Mode
    // 2026 on tmux 3.7+), yet still forwards the raw query bytes over -CC
    // %output. Consuming DECRQM here prevents xterm.js from emitting duplicate
    // or late DECRPM ($y) replies back through INPUT into the pane's stdin.
    this.terminalDisposables.push(
      this.terminal.parser.registerCsiHandler({ prefix: "?", intermediates: "$", final: "p" }, () => true),
      this.terminal.parser.registerCsiHandler({ intermediates: "$", final: "p" }, () => true),
      // Track DECTCEM cursor visibility (CSI ? 25 l / h) and terminal resets via
      // public parser hooks rather than private xterm internals.
      this.terminal.parser.registerCsiHandler({ prefix: "?", final: "l" }, (params) => {
        for (let i = 0; i < params.length; i += 1) {
          if (params[i] === 25) this.terminalCursorHidden = true;
        }
        return false;
      }),
      this.terminal.parser.registerCsiHandler({ prefix: "?", final: "h" }, (params) => {
        for (let i = 0; i < params.length; i += 1) {
          if (params[i] === 25) this.terminalCursorHidden = false;
        }
        return false;
      }),
      this.terminal.parser.registerCsiHandler({ intermediates: "!", final: "p" }, () => {
        this.terminalCursorHidden = false;
        return false;
      }),
    );
    host.addEventListener("focus", () => { if (!this.selectMode) this.terminal.focus(); });
    this.viewport = viewport;
    this.scrollRange = scrollRange;
    this.growthProbe = growthProbe;
    this.host = host;
    this.geometryReadout = geometryReadout;
    this.activeBufferType = this.terminal.buffer.active.type;
    this.projectedBuffer = this.activeBufferType;
    this.terminal.attachCustomWheelEventHandler(() => false);
    const suppressXtermWheel = (event: WheelEvent) => event.stopPropagation();
    host.addEventListener("wheel", suppressXtermWheel, { passive: true, capture: true });
    this.cleanupListeners.push(() => host.removeEventListener("wheel", suppressXtermWheel, true));

    // iOS hold-backspace. The software keyboard's native accelerating delete
    // (characters, then whole words) only engages while the keyboard is
    // deleting real text from a real editable field, so the legacy router
    // seeds xterm's own hidden textarea with a zero-width sentinel and
    // translates the resulting deleteContentBackward / deleteWordBackward
    // input events into logical Backspace / Ctrl+W dispatches. The sentinel is
    // invisible to xterm's data path: its input listener forwards only
    // insertText data and never reads textarea.value, the intercepted
    // Backspace keydown bypasses its keyboard evaluator through the custom key
    // handler below, and the capture-phase compositionstart listener removes
    // the sentinel before xterm's own listener records composition positions.
    this.iosBackspace = new IOSBackspaceRouter({
      liveHost: host,
      isFeatureEligible: () => !this.closed
        && this.options.capabilityMode === "control"
        && this.anyCoarsePointerQuery?.matches === true
        && this.terminal.options.screenReaderMode !== true,
      sendLogicalKey: (key) => {
        const descriptor = unifiedKeyDescriptor(key);
        return descriptor !== undefined && this.dispatchSyntheticKey(descriptor);
      },
      dispatchSyntheticInsert: (data) => this.dispatchSyntheticInsertText(data),
    });
    this.terminal.attachCustomKeyEventHandler((event) => {
      if (this.syntheticKeyDepth > 0) return true;
      // An Enter pressed elsewhere can still be down when the terminal takes
      // focus (a composer Insert, Resume typing). Its repeats are not presses
      // in the terminal and must not run what is at the prompt.
      if (event.key === "Enter" && event.type !== "keypress") {
        if (event.type === "keydown" && event.repeat && !this.terminalEnterDown) {
          event.preventDefault();
          return false;
        }
        this.terminalEnterDown = event.type === "keydown";
      }
      if (!this.closed && !this.selectMode && this.typingPaused && event.key === "Tab"
        && !event.ctrlKey && !event.altKey && !event.metaKey && this.pausedResumeButton.getClientRects().length > 0) {
        // Nothing typed is sent while paused, so Tab is free to reach the one way out.
        if (event.type === "keydown") {
          event.preventDefault();
          this.pausedResumeButton.focus({ preventScroll: true });
        }
        return false;
      }
      if (!this.closed && !this.selectMode && !event.isComposing && this.isTerminalSearchShortcut(event)) {
        if (event.type === "keydown") {
          event.preventDefault();
          event.stopPropagation();
          this.openSearch();
        }
        return false;
      }
      if (
        !this.closed
        && !this.selectMode
        && event.ctrlKey
        && event.shiftKey
        && !event.altKey
        && !event.metaKey
        && (event.key === "c" || event.key === "C")
        && this.terminal.hasSelection()
      ) {
        if (event.type === "keydown") {
          event.preventDefault();
          const rich = extractLiveSelectionRichCopy(this.terminal, this.renderedFontSize());
          const raw = this.terminal.getSelection();
          const text = rich?.plain ?? unwrapHardWrappedLinkSelection(raw) ?? raw;
          if (text) {
            const attempt = ++this.selectCopyAttempt;
            const selEpoch = this.selectionEpoch;
            const gen = this.generation;
            void this.copyToClips(text, rich?.html).then((result) => {
              if (
                !this.closed
                && this.presented
                && result.local
                && attempt === this.selectCopyAttempt
                && selEpoch === this.selectionEpoch
                && gen === this.generation
              ) {
                this.showPasteSlotCopied(false);
              }
            });
          }
        }
        return false;
      }
      // On Apple browsers (especially Safari/WebKit), selecting scrollback in
      // HistoryBackdrop creates an xterm buffer selection with a collapsed DOM
      // selection and an empty helper textarea, where native Cmd+C may not
      // dispatch a `copy` event. Intercept Cmd+C directly only when neither a
      // DOM selection nor a focused textarea selection exists.
      if (
        !this.closed
        && !this.selectMode
        && isApplePlatform()
        && event.metaKey
        && !event.ctrlKey
        && !event.shiftKey
        && !event.altKey
        && (event.key === "c" || event.key === "C")
        && this.terminal.hasSelection()
      ) {
        const domSel = document.getSelection();
        const hasDomSelection = Boolean(domSel && !domSel.isCollapsed && domSel.toString().length > 0);
        const activeEl = document.activeElement;
        const hasTextareaSelection = activeEl instanceof HTMLTextAreaElement && activeEl.selectionStart !== activeEl.selectionEnd;
        if (!hasDomSelection && !hasTextareaSelection) {
          if (event.type === "keydown") {
            event.preventDefault();
            const rich = extractLiveSelectionRichCopy(this.terminal, this.renderedFontSize());
            const raw = this.terminal.getSelection();
            const text = rich?.plain ?? unwrapHardWrappedLinkSelection(raw) ?? raw;
            if (text) {
              const attempt = ++this.selectCopyAttempt;
              const selEpoch = this.selectionEpoch;
              const gen = this.generation;
              void this.copyToClips(text, rich?.html).then((result) => {
                if (
                  !this.closed
                  && this.presented
                  && result.local
                  && attempt === this.selectCopyAttempt
                  && selEpoch === this.selectionEpoch
                  && gen === this.generation
                ) {
                  this.showPasteSlotCopied(false);
                }
              });
            }
          }
          return false;
        }
      }
      if (
        !this.closed
        && !this.selectMode
        && event.shiftKey
        && !event.ctrlKey
        && !event.altKey
        && !event.metaKey
        && (event.key === "PageUp" || event.key === "PageDown")
        && this.terminal.buffer.active.type === "normal"
      ) {
        const maxScroll = Math.max(0, this.viewport.scrollHeight - this.viewport.clientHeight);
        if (maxScroll > 0) {
          if (event.type === "keydown") {
            event.preventDefault();
            const cellHeight = this.cellHeightPixels || this.measureCellHeight() || 16;
            const pageStep = Math.max(cellHeight, this.viewport.clientHeight - cellHeight);
            const delta = event.key === "PageUp" ? -pageStep : pageStep;
            this.viewport.scrollTop = Math.max(0, Math.min(maxScroll, this.viewport.scrollTop + delta));
            this.followingTail = this.isFollowingTail();
            this.applyCanonicalScroll();
          }
          return false;
        }
      }
      const disposition = this.iosBackspace.handleCustomKey(event);
      if (event.type === "keydown") {
        this.traceInput("keydown", { key: event.key, code: event.code, keyCode: event.keyCode, composing: event.isComposing, repeat: event.repeat, disposition });
      }
      return disposition !== "intercept-backspace" && disposition !== "intercept-dictation-prelude";
    });
    const onRouterBeforeInput = (event: Event) => {
      const input = event as InputEvent;
      // Before the browser applies the edit: the field still holds the prior text.
      this.traceInput("beforeinput", { inputType: input.inputType, data: traceText(input.data), composing: input.isComposing });
      this.iosBackspace.onBeforeInput(input);
    };
    // Capture phase runs before xterm's own textarea listener, so the router
    // can stop a raw dictation replacement from being forwarded verbatim.
    const onRouterInputCapture = (event: Event) => {
      const input = event as InputEvent;
      this.traceInput("input", { inputType: input.inputType, data: traceText(input.data), composing: input.isComposing });
      this.iosBackspace.onInputCapture(input);
    };
    const onRouterInput = (event: Event) => this.iosBackspace.onInput(event as InputEvent);
    const onRouterCompositionStart = (event: Event) => {
      this.traceInput("compositionstart", { data: traceText((event as CompositionEvent).data) });
      this.iosBackspace.onCompositionStart(event as CompositionEvent);
    };
    const onRouterCompositionEnd = (event: Event) => {
      this.traceInput("compositionend", { data: traceText((event as CompositionEvent).data) });
      this.iosBackspace.onCompositionEnd(event as CompositionEvent);
    };
    const onRouterFocusIn = (event: Event) => this.iosBackspace.onFocusIn(event as FocusEvent);
    const onRouterBlur = (event: Event) => {
      this.terminalEnterDown = false;
      this.iosBackspace.onBlur(event as FocusEvent);
    };
    const onRouterSelectionChange = () => this.iosBackspace.onSelectionChange();
    const onRouterPolicyChange = () => this.iosBackspace.onPolicyChange();
    // Intercept trusted image pastes directly in the terminal (e.g. Cmd+V /
    // Ctrl+V with a screenshot) and stage them into the composer for review.
    // Plain-text pastes are never intercepted here and flow straight to xterm.
    const onTerminalImagePaste = (event: Event): void => {
      const pasteEvent = event as ClipboardEvent;
      if (!pasteEvent.isTrusted || this.closed || !this.composer?.canAttachImages) return;
      const data = pasteEvent.clipboardData;
      if (!data) return;
      const triage = triageClipboardItems(Array.from(data.items));
      if (!triage.captured) return;
      pasteEvent.preventDefault();
      pasteEvent.stopImmediatePropagation();
      const text = data.getData("text/plain");
      let accepted = 0;
      for (const file of triage.allowed) {
        if (this.composer.addClipboardImage(file)) accepted++;
      }
      for (const refused of triage.refused) {
        this.composer.addClipboardRefusedImage(refused);
      }
      if (accepted > 0) this.showToast(accepted === 1 ? "File added to the composer for review" : `${accepted} files added to the composer for review`);
      // Last, so that a refusal of the text is the message that stays.
      this.draftOrAttach(text, pasteEvent);
    };
    // xterm would send a text paste as one INPUT frame. One that cannot fit is
    // taken here instead, so nothing partial is sent and typing stays on.
    const onTerminalLargePaste = (event: Event): void => {
      const pasteEvent = event as ClipboardEvent;
      if (!pasteEvent.isTrusted || this.closed || this.options.capabilityMode === "observe") return;
      const text = pasteEvent.clipboardData?.getData("text/plain") ?? "";
      if (!this.exceedsOnePaste(text)) return;
      pasteEvent.preventDefault();
      pasteEvent.stopImmediatePropagation();
      this.showToast(this.insertStatus(this.attachPastedText(text), "paste"), LONG_TOAST_MS);
    };
    // xterm's paste handler clears textarea.value synchronously; reconcile
    // after it has run (same-phase listener registered after xterm's own).
    const onRouterPaste = () => this.iosBackspace.onXtermOperationComplete();
    host.addEventListener("beforeinput", onRouterBeforeInput, true);
    host.addEventListener("input", onRouterInputCapture, true);
    host.addEventListener("input", onRouterInput);
    host.addEventListener("compositionstart", onRouterCompositionStart, true);
    host.addEventListener("compositionend", onRouterCompositionEnd);
    host.addEventListener("focusin", onRouterFocusIn, true);
    host.addEventListener("blur", onRouterBlur, true);
    document.addEventListener("selectionchange", onRouterSelectionChange);
    this.anyCoarsePointerQuery?.addEventListener("change", onRouterPolicyChange);
    const routerPasteTarget = this.terminal.textarea;
    routerPasteTarget?.addEventListener("paste", onTerminalImagePaste, true);
    routerPasteTarget?.addEventListener("paste", onTerminalLargePaste, true);
    routerPasteTarget?.addEventListener("paste", onRouterPaste);
    this.cleanupListeners.push(
      () => host.removeEventListener("beforeinput", onRouterBeforeInput, true),
      () => host.removeEventListener("input", onRouterInputCapture, true),
      () => host.removeEventListener("input", onRouterInput),
      () => host.removeEventListener("compositionstart", onRouterCompositionStart, true),
      () => host.removeEventListener("compositionend", onRouterCompositionEnd),
      () => host.removeEventListener("focusin", onRouterFocusIn, true),
      () => host.removeEventListener("blur", onRouterBlur, true),
      () => document.removeEventListener("selectionchange", onRouterSelectionChange),
      () => this.anyCoarsePointerQuery?.removeEventListener("change", onRouterPolicyChange),
      () => routerPasteTarget?.removeEventListener("paste", onTerminalImagePaste, true),
      () => routerPasteTarget?.removeEventListener("paste", onTerminalLargePaste, true),
      () => routerPasteTarget?.removeEventListener("paste", onRouterPaste),
    );
    // Enter and Ctrl+C clear xterm's textarea synchronously; reseed after.
    // Also mark synchronous physical keystrokes before xterm emits onData so
    // scroll-to-bottom distinguishes real typing from focus/protocol replies.
    this.terminalDisposables.push(this.terminal.onKey(({ key, domEvent }) => {
      this.inUserKeyEvent = true;
      queueMicrotask(() => { this.inUserKeyEvent = false; });
      this.iosBackspace.onXtermKeyHandled(domEvent, key);
    }));

    const onViewportScroll = () => {
      if (this.closed || !this.presented) return;
      const movedDistance = Math.abs(this.viewport.scrollTop - this.lastSyncedScrollTop);
      const movedLeft = Math.abs(this.viewport.scrollLeft - this.lastSyncedScrollLeft);
      if (this.parkedAnchor !== undefined) {
        // Ignore browser scrollTop=0 reset events while a parked anchor is
        // waiting for layout restoration; release immediately on real user
        // input (wheel, touch, scroll keys, scrollbar drag) or any positive
        // scroll movement away from the last programmatic write.
        const positiveUserMove = this.viewport.scrollTop > 0 && movedDistance > 2;
        if (this.nativeInput === undefined && !this.viewportPointerDown && !positiveUserMove) return;
        this.parkedAnchor = undefined;
      }
      if (this.movedByLayout()) {
        // Note the new state, so that the next step up counts as the operator's.
        this.noteSyncedScroll();
        if (this.autoFitFrame === undefined) this.scheduleReconcile();
        return;
      }
      const unchangedProgrammatic = movedDistance <= 2
        && movedLeft <= 2
        && this.nativeInput === undefined
        && !this.viewportPointerDown;
      if ((this.liveScrollFrame !== undefined || this.writesInFlight > 0) && unchangedProgrammatic) {
        // Ignore the asynchronous scroll event fired by our own programmatic
        // scrollTop assignment (or horizontal-only scroll) while LIVE writes or
        // a deferred LIVE sync are pending: applyCanonicalScroll against a
        // not-yet-resized scrollRange would push host.style.top past
        // scrollRange and break isFollowingTail().
        return;
      }
      if (
        this.liveScrollFrame === undefined
        && this.writesInFlight === 0
        && this.historyScrollFrame === undefined
        && movedDistance < 0.5
        && movedLeft < 0.5
        && Math.abs(this.viewport.scrollTop - this.historyBackdrop.syncedScrollTop) < 0.5
        && this.pendingEvictions === 0
      ) {
        // Ignore the asynchronous scroll echo after a synchronous render
        // (e.g. syncNativeScroll, Shift+PageUp/PageDown, or search jump) when
        // neither axis moved and the backdrop already painted this exact offset.
        return;
      }
      if (!unchangedProgrammatic && (movedDistance > 2 || movedLeft > 2)) {
        this.lastUserScrollAt = performance.now();
        this.userScrollEpoch += 1;
        if (movedLeft > 2) {
          this.userHorizScrollEpoch += 1;
          this.autoHorizFollow = this.isCursorHorizontallyVisible();
        }
      }
      const atBottom = this.isFollowingTail();
      if (this.terminal.buffer.active.type === "normal" && (atBottom || !unchangedProgrammatic)) {
        this.followingTail = atBottom;
      }
      this.lastSyncedScrollTop = this.viewport.scrollTop;
      this.lastSyncedScrollLeft = this.viewport.scrollLeft;
      if (this.refreshPendingLiveAnchor()) {
        this.updateScrollBottomButton();
        return;
      }
      this.applyCanonicalScroll(true);
    };
    viewport.addEventListener("scroll", onViewportScroll, { passive: true });
    this.cleanupListeners.push(() => viewport.removeEventListener("scroll", onViewportScroll));

    const markNativeInput = (kind: "wheel" | "touch" | "key" | "pointer", holdMs = 0, scrolls = true) => {
      this.nativeInput = kind;
      if (scrolls) this.lastScrollInputAt = performance.now();
      if (this.nativeInputTimer !== undefined) {
        window.clearTimeout(this.nativeInputTimer);
        this.nativeInputTimer = undefined;
      }
      this.nativeInputTimer = window.setTimeout(() => {
        this.nativeInputTimer = undefined;
        if (this.nativeInput === kind) this.nativeInput = undefined;
      }, holdMs);
    };
    const onWheel = () => {
      this.dropVeil();
      markNativeInput("wheel");
    };
    // A tap also starts and ends a touch, and does not scroll.
    const onTouch = (event: TouchEvent) => {
      if (event.type === "touchstart") this.dropVeil();
      markNativeInput("touch", 0, event.type === "touchmove");
    };
    const onViewportPointerDown = () => {
      this.dropVeil();
      this.viewportPointerDown = true;
      markNativeInput("pointer", 100, false);
    };
    const onViewportPointerEnd = () => {
      this.viewportPointerDown = false;
    };
    const onViewportKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "PageDown"
        || event.key === "PageUp"
        || event.key === "Home"
        || event.key === "End"
        || event.key === "ArrowDown"
        || event.key === "ArrowUp"
        || event.key === " "
      ) {
        markNativeInput("key", 100);
      }
    };
    viewport.addEventListener("wheel", onWheel, { passive: true, capture: true });
    viewport.addEventListener("touchstart", onTouch, { passive: true, capture: true });
    viewport.addEventListener("touchmove", onTouch, { passive: true, capture: true });
    viewport.addEventListener("touchend", onTouch, { passive: true, capture: true });
    viewport.addEventListener("pointerdown", onViewportPointerDown, { passive: true, capture: true });
    viewport.addEventListener("keydown", onViewportKeyDown, { passive: true, capture: true });
    window.addEventListener("pointerup", onViewportPointerEnd, { passive: true, capture: true });
    window.addEventListener("pointercancel", onViewportPointerEnd, { passive: true, capture: true });
    window.addEventListener("blur", onViewportPointerEnd);
    this.cleanupListeners.push(
      () => viewport.removeEventListener("wheel", onWheel, true),
      () => viewport.removeEventListener("touchstart", onTouch, true),
      () => viewport.removeEventListener("touchmove", onTouch, true),
      () => viewport.removeEventListener("touchend", onTouch, true),
      () => viewport.removeEventListener("pointerdown", onViewportPointerDown, true),
      () => viewport.removeEventListener("keydown", onViewportKeyDown, true),
      () => window.removeEventListener("pointerup", onViewportPointerEnd, true),
      () => window.removeEventListener("pointercancel", onViewportPointerEnd, true),
      () => window.removeEventListener("blur", onViewportPointerEnd),
    );

    let terminalLongPressTimer: number | undefined;
    let terminalLongPressOrigin: Readonly<{ x: number; y: number }> | undefined;
    const cancelTerminalLongPress = () => {
      if (terminalLongPressTimer !== undefined) clearTimeout(terminalLongPressTimer);
      terminalLongPressTimer = undefined;
      terminalLongPressOrigin = undefined;
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      this.selectionPointerActive = true;
      this.selectionEdgeActive = false;
      if (this.coarsePointerQuery?.matches !== true || !event.isPrimary || this.selectMode) return;
      cancelTerminalLongPress();
      terminalLongPressOrigin = Object.freeze({ x: event.clientX, y: event.clientY });
      terminalLongPressTimer = window.setTimeout(() => {
        terminalLongPressTimer = undefined;
        const origin = terminalLongPressOrigin;
        terminalLongPressOrigin = undefined;
        if (!origin || this.closed || this.selectMode) return;
        const point = this.frozenCellAtClientPoint(origin.x, origin.y);
        if (point) this.enterSelectMode(point);
      }, TERMINAL_LONG_PRESS_MS);
    };
    const onPointerMove = (event: PointerEvent) => {
      if (!this.selectionPointerActive || (event.buttons & 1) === 0) return;
      if (terminalLongPressOrigin
        && Math.hypot(event.clientX - terminalLongPressOrigin.x, event.clientY - terminalLongPressOrigin.y) > TERMINAL_LONG_PRESS_MOVE_PX) {
        cancelTerminalLongPress();
      }
      const bounds = viewport.getBoundingClientRect();
      this.selectionEdgeActive = event.clientY <= bounds.top + 1 || event.clientY >= bounds.bottom - 1;
    };
    const endPointer = () => {
      cancelTerminalLongPress();
      this.selectionPointerActive = false;
      this.selectionEdgeActive = false;
    };
    const onHistoryMouseDown = (event: MouseEvent) => {
      if (this.closed || this.selectMode || event.button !== 0 || this.terminal.buffer.active.type !== "normal") return;
      this.syncEvictionForInteractiveRead();
      const cell = this.bufferCellAtClientPoint(event.clientX, event.clientY, true, !event.shiftKey && event.detail === 2 ? "cell" : "boundary");
      if (!cell || cell.row >= this.syncedBaseY) return;
      event.preventDefault();
      if (!event.shiftKey) {
        if (event.detail >= 3) {
          this.selectHistoryLogicalLine(cell.row);
          this.focusTerminalPreservingKeyboard();
          return;
        }
        if (event.detail === 2) {
          this.selectHistoryWord(cell.row, cell.column);
          this.focusTerminalPreservingKeyboard();
          return;
        }
      } else if (!event.altKey) {
        const anchor = this.resolveSelectionAnchor();
        if (anchor) {
          this.stopHistoryDragScroll();
          this.selectionAnchor = anchor;
          this.historyDrag = {
            anchorAbsRow: anchor.absRow,
            anchorCol: anchor.col,
            startedInHistory: true,
            active: true,
            startX: event.clientX,
            startY: event.clientY,
            lastClientX: event.clientX,
            lastClientY: event.clientY,
          };
          this.updateHistoryDragSelection(event.clientX, event.clientY);
          return;
        }
      }
      this.terminal.clearSelection();
      this.stopHistoryDragScroll();
      const anchor = { absRow: this.evictionOffset + cell.row, col: cell.column };
      this.selectionAnchor = anchor;
      this.historyDrag = {
        anchorAbsRow: anchor.absRow,
        anchorCol: anchor.col,
        startedInHistory: true,
        active: false,
        startX: event.clientX,
        startY: event.clientY,
        lastClientX: event.clientX,
        lastClientY: event.clientY,
      };
    };
    const onLiveHostMouseDown = (event: MouseEvent) => {
      if (
        this.closed
        || this.selectMode
        || event.button !== 0
        || event.altKey
        || this.terminal.buffer.active.type !== "normal"
      ) return;
      this.syncEvictionForInteractiveRead();
      const cell = this.bufferCellAtClientPoint(event.clientX, event.clientY, true, "boundary");
      if (!cell || cell.row < this.syncedBaseY) return;
      if (event.shiftKey && this.syncedBaseY > 0) {
        const anchor = this.resolveSelectionAnchor();
        const anchorRow = anchor ? anchor.absRow - this.evictionOffset : -1;
        const selPos = this.terminal.hasSelection() ? this.terminal.getSelectionPosition() : undefined;
        const selectionTouchesHistory = selPos !== undefined && (selPos.start.y < this.syncedBaseY || selPos.end.y < this.syncedBaseY);
        if (anchor && (anchorRow < this.syncedBaseY || selectionTouchesHistory)) {
          // Extending a history-anchored or cross-boundary selection into the
          // live screen: handle cleanly in capture phase so xterm's pinned
          // viewport cannot drop the history portion or transmit spurious
          // mouse-reporting bytes.
          event.preventDefault();
          event.stopPropagation();
          this.stopHistoryDragScroll();
          this.selectionAnchor = anchor;
          this.historyDrag = {
            anchorAbsRow: anchor.absRow,
            anchorCol: anchor.col,
            startedInHistory: false,
            active: true,
            startX: event.clientX,
            startY: event.clientY,
            lastClientX: event.clientX,
            lastClientY: event.clientY,
          };
          this.updateHistoryDragSelection(event.clientX, event.clientY);
          return;
        }
      }
      const mouseReporting = this.terminal.modes.mouseTrackingMode !== "none";
      if (!event.shiftKey && mouseReporting) return;
      if (!event.shiftKey) {
        this.selectionAnchor = { absRow: this.evictionOffset + cell.row, col: cell.column };
      }
      if (mouseReporting || this.syncedBaseY <= 0) return;
      this.stopHistoryDragScroll();
      const anchor = event.shiftKey
        ? (this.resolveSelectionAnchor() ?? { absRow: this.evictionOffset + cell.row, col: cell.column })
        : { absRow: this.evictionOffset + cell.row, col: cell.column };
      this.selectionAnchor = anchor;
      this.historyDrag = {
        anchorAbsRow: anchor.absRow,
        anchorCol: anchor.col,
        startedInHistory: false,
        active: false,
        startX: event.clientX,
        startY: event.clientY,
        lastClientX: event.clientX,
        lastClientY: event.clientY,
      };
    };
    const onHistoryMouseMoveCapture = (event: MouseEvent) => {
      const drag = this.historyDrag;
      if (!drag) return;
      if ((event.buttons & 1) === 0 || this.closed || this.selectMode) {
        this.finishHistoryDrag(false);
        return;
      }
      drag.lastClientX = event.clientX;
      drag.lastClientY = event.clientY;
      if (!drag.startedInHistory && !drag.active) {
        if (event.altKey || this.terminal.buffer.active.type !== "normal" || this.syncedBaseY <= 0) return;
        const screenRect = this.renderedScreen()?.getBoundingClientRect();
        if (!screenRect || event.clientY >= screenRect.top) return;
        drag.active = true;
      } else if (drag.startedInHistory && !drag.active) {
        if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 3) return;
        drag.active = true;
      }
      if (!drag.active) return;
      event.stopPropagation();
      this.updateHistoryDragSelection(event.clientX, event.clientY);
      this.ensureHistoryDragScroll();
    };
    const onHistoryMouseUpCapture = () => {
      if (!this.historyDrag) return;
      this.finishHistoryDrag(true);
    };
    const onHistoryWindowBlur = () => {
      if (!this.historyDrag) return;
      this.finishHistoryDrag(false);
    };
    viewport.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointermove", onPointerMove, true);
    window.addEventListener("pointerup", endPointer, true);
    window.addEventListener("pointercancel", endPointer, true);
    this.historyBackdrop.element.addEventListener("mousedown", onHistoryMouseDown);
    host.addEventListener("mousedown", onLiveHostMouseDown, true);
    window.addEventListener("mousemove", onHistoryMouseMoveCapture, true);
    window.addEventListener("mouseup", onHistoryMouseUpCapture, true);
    window.addEventListener("blur", onHistoryWindowBlur);
    this.cleanupListeners.push(
      () => viewport.removeEventListener("pointerdown", onPointerDown),
      () => window.removeEventListener("pointermove", onPointerMove, true),
      () => window.removeEventListener("pointerup", endPointer, true),
      () => window.removeEventListener("pointercancel", endPointer, true),
      () => this.historyBackdrop.element.removeEventListener("mousedown", onHistoryMouseDown),
      () => host.removeEventListener("mousedown", onLiveHostMouseDown, true),
      () => window.removeEventListener("mousemove", onHistoryMouseMoveCapture, true),
      () => window.removeEventListener("mouseup", onHistoryMouseUpCapture, true),
      () => window.removeEventListener("blur", onHistoryWindowBlur),
      () => this.stopHistoryDragScroll(),
      cancelTerminalLongPress,
    );
    this.installLinkInteractions();

    this.observeNormalTrims();
    this.terminalDisposables.push(
      { dispose: () => this.normalTrimListener?.dispose() },
      this.terminal.onTitleChange(title => { this.parsedTitle = title; }),
      this.terminal.onWriteParsed(() => {
        if (this.writeParsedCoalesced) {
          this.writeParsedCoalesced = false;
        } else {
          this.terminalBufferVersion += 1;
        }
      }),
      this.terminal.onResize(() => {
        this.terminalBufferVersion += 1;
        this.historyRows.clear();
      }),
      this.terminal.onRender(() => this.handleTerminalRender()),
      this.terminal.buffer.onBufferChange((buffer) => {
        // A terminal reset replaces the normal ring even if its type is unchanged.
        if (buffer.type === "normal") this.observeNormalTrims();
        this.terminalBufferVersion += 1;
        this.bufferChanged(buffer.type);
      }),
      this.terminal.onScroll((line) => this.handleXtermScroll(line)),
    );
    // Only a real container resize re-fits. A scrollbar appearing or vanishing
    // changes the content box but not the border box, and re-fitting on that
    // would revert a manual zoom the moment its own scrollbar showed up.
    let observedInline = -1;
    let observedBlock = -1;
    let observedClientWidth = -1;
    let observedShellBlock = -1;
    this.resizeObserver = new ResizeObserver((entries) => {
      if (!this.presented) return;
      const box = entries[entries.length - 1]?.borderBoxSize?.[0];
      const shellBlock = this.shell.getBoundingClientRect().height;
      const currentClientWidth = this.viewport.clientWidth;
      let heightOnly = false;
      let internalHeightOnly = false;
      if (box) {
        if (box.inlineSize === 0 && box.blockSize === 0) return;
        if (box.inlineSize === observedInline && box.blockSize === observedBlock) {
          // A classic desktop scrollbar appearing or vanishing changes clientWidth
          // without changing borderBoxSize. Reconcile horizontal bounds without
          // re-fitting the font so manual zoom stays stable.
          if (currentClientWidth !== observedClientWidth) {
            observedClientWidth = currentClientWidth;
            this.scheduleReconcile();
          }
          return;
        }
        if (observedInline !== -1 || observedBlock !== -1) {
          this.dropVeil();
        }
        heightOnly = observedInline !== -1 && box.inlineSize === observedInline;
        internalHeightOnly = heightOnly
          && observedShellBlock > 0
          && shellBlock > 0
          && Math.abs(shellBlock - observedShellBlock) <= 0.5;
        observedInline = box.inlineSize;
        observedBlock = box.blockSize;
        observedClientWidth = currentClientWidth;
        if (!internalHeightOnly && shellBlock > 0) observedShellBlock = shellBlock;
      }
      // A height-only viewport change whose outer shell height did not change
      // comes from in-flow chrome inside the pane (composer dock, keys panel,
      // or mobile key bar) growing or shrinking; on a coarse pointer, software
      // keyboard and browser chrome height changes behave the same way.
      // Refitting here would flap the terminal font and shift scrollback while
      // typing in the composer or toggling keys; reconcile the scroll anchor
      // and keep the font steady. Outer shell resizes and width changes remain
      // refit triggers.
      if (internalHeightOnly || (heightOnly && this.coarsePointerQuery?.matches === true)) {
        this.scheduleReconcile();
        return;
      }
      this.scheduleAutoFitFont();
    });
    this.resizeObserver.observe(viewport);
    // The iOS software keyboard overlays the layout viewport without resizing
    // it: 100dvh keeps the key bar and the cursor row underneath the keyboard,
    // where no scroll can reach them. The keyboard state machine listens to
    // every signal that can accompany a keyboard transition — visual viewport
    // resize and scroll, window resize (rotation), focus entering or leaving
    // the terminal (blur is how iOS dismissals that drop the resize event
    // still announce themselves), visibility changes, and the pointer medium —
    // and re-derives the state from live readings each time, so no single
    // missed event can strand a pin.
    const onKeyboardSignal = () => {
      if (document.visibilityState !== "visible") this.dropVeil();
      this.evaluateKeyboardState();
    };
    const onDocumentFocusSignal = () => {
      if (this.coarsePointerQuery?.matches === true) this.evaluateKeyboardState();
    };
    const insetViewport = this.insetViewport;
    if (insetViewport) {
      insetViewport.addEventListener("resize", onKeyboardSignal);
      insetViewport.addEventListener("scroll", onKeyboardSignal);
      this.cleanupListeners.push(
        () => insetViewport.removeEventListener("resize", onKeyboardSignal),
        () => insetViewport.removeEventListener("scroll", onKeyboardSignal),
      );
    }
    this.coarsePointerQuery?.addEventListener("change", onKeyboardSignal);
    window.addEventListener("resize", onKeyboardSignal);
    shell.addEventListener("focusin", onKeyboardSignal);
    shell.addEventListener("focusout", onKeyboardSignal);
    document.addEventListener("focusin", onDocumentFocusSignal);
    document.addEventListener("visibilitychange", onKeyboardSignal);
    this.cleanupListeners.push(
      () => this.coarsePointerQuery?.removeEventListener("change", onKeyboardSignal),
      () => window.removeEventListener("resize", onKeyboardSignal),
      () => shell.removeEventListener("focusin", onKeyboardSignal),
      () => shell.removeEventListener("focusout", onKeyboardSignal),
      () => document.removeEventListener("focusin", onDocumentFocusSignal),
      () => document.removeEventListener("visibilitychange", onKeyboardSignal),
      () => this.disarmKeyboardTimers(),
    );
    this.cleanupListeners.push(
      bindGenerationFencedClickActivation(zoomOut, () => this.setFontSize(this.renderedFontSize() - 1), () => !this.closed, () => this.keyInteractionGeneration),
      bindGenerationFencedClickActivation(zoomIn, () => this.setFontSize(this.renderedFontSize() + 1), () => !this.closed, () => this.keyInteractionGeneration),
      bindGenerationFencedClickActivation(fitTextBoth, () => this.requestTextFit("both"), () => !this.closed, () => this.keyInteractionGeneration),
      bindGenerationFencedClickActivation(fitTextWidth, () => this.requestTextFit("width"), () => !this.closed, () => this.keyInteractionGeneration),
      bindGenerationFencedClickActivation(fitTextHeight, () => this.requestTextFit("height"), () => !this.closed, () => this.keyInteractionGeneration),
      bindGenerationFencedClickActivation(fontResetButton, () => this.resetFontToDefault(), () => !this.closed && fontResetButton.getAttribute("aria-disabled") !== "true", () => this.keyInteractionGeneration),
    );
    this.syncFontPresentation();
    // These top-row controls share one tap/long-press recognizer. The committed
    // geometry is the sole view disclosure; opening it is presentation only.
    this.cleanupListeners.push(
      bindExplainedTapActivation(
        geometryReadout,
        () => this.setViewPopover(!this.viewPopoverOpen),
        () => this.openExplainer("view", geometryReadout),
        () => undefined,
        () => !this.closed,
        () => this.keyInteractionGeneration,
      ),
      bindExplainedTapActivation(
        selectContext,
        () => this.activateContextualSelection(),
        () => this.openExplainer("select", selectContext),
        () => undefined,
        () => !this.closed && (this.selectMode || (this.committed && !this.replaying)),
        () => this.keyInteractionGeneration,
      ),
    );
    const onLiveSelectionChange = () => {
      // A new selection retires the previous outcome: "Selection copied" left
      // standing over a different selection is a lie, and an active dwell must
      // never block copying a newly chosen selection.
      this.selectionEpoch += 1;
      copyStatus.textContent = "";
      if (this.selectCopied && this.terminal.hasSelection()) {
        if (this.selectCopiedTimer !== undefined) clearTimeout(this.selectCopiedTimer);
        this.selectCopiedTimer = undefined;
        this.selectCopied = false;
      }
      if (this.pasteCopyFailed && this.terminal.hasSelection()) {
        if (this.pasteCopyFailedTimer !== undefined) clearTimeout(this.pasteCopyFailedTimer);
        this.pasteCopyFailedTimer = undefined;
        this.pasteCopyFailed = false;
      }
      const selection = this.terminal.getSelectionPosition();
      this.trackLiveSelection(selection?.start.y);
      this.historyBackdrop.syncSelection(selection);
      if (this.sheetOpen) this.renderSheetState();
      // A mouse selection turns the Paste slot into Copy on a fine pointer too.
      this.renderContextualSelectionState();
    };
    this.terminalDisposables.push(this.terminal.onSelectionChange(onLiveSelectionChange));
    // xterm 6 retains the last notified coordinates across clearSelection().
    // An identical select() or native mouseup can therefore skip the event.
    this.reconcileLiveSelection = () => {
      if (this.closed) return;
      const selection = this.terminal.getSelectionPosition();
      if (selection && this.liveSelectionMarker?.line !== selection.start.y && this.terminal.buffer.active.type === "normal") {
        onLiveSelectionChange();
      }
    };
    // Bubble after xterm's document mouseup, including drags ending outside the host.
    window.addEventListener("mouseup", this.reconcileLiveSelection);
    host.addEventListener("contextmenu", this.reconcileLiveSelection);
    this.cleanupListeners.push(
      () => window.removeEventListener("mouseup", this.reconcileLiveSelection),
      () => host.removeEventListener("contextmenu", this.reconcileLiveSelection),
    );
    this.terminalDisposables.push(this.terminal.onData((value) => {
      const fromUserKey = this.inUserKeyEvent;
      this.inUserKeyEvent = false;
      if (this.options.capabilityMode === "observe") return;
      // tmux control mode (-C) forwards raw pane %output verbatim after tmux
      // has already processed pane-level queries. Drop xterm.js query replies
      // that would leak into the pane through the shadow attach client PTY
      // (CPR/DSR, DA, DECRQM, XTWINOPS, OSC 4/12, DECRQSS), while preserving
      // user keystrokes (including modified F3 via fromUserKey), mouse
      // reports, DECSET 1004 focus events, and OSC 10/11 color reports (which
      // tmux consumes on the shadow client without leaking into the pane).
      if (!fromUserKey && isTerminalQueryReply(value)) {
        this.traceInput("suppressed-query-reply", { bytes: value.length, text: traceText(value) });
        return;
      }
      const userInitiated = shouldScrollToBottomOnTerminalData(value, fromUserKey);
      const automatedReply = !userInitiated && isAutomatedTerminalReply(value);
      if (
        userInitiated
        && this.controlGranted
        && !this.typingPaused
        && !this.fitPending
        && !this.refitPending
        && !this.pendingRefit
        && !this.selectMode
      ) {
        this.autoHorizFollow = true;
        this.scrollToBottom();
        this.revealCursorHorizontally(true);
      }
      this.sendInput(new TextEncoder().encode(value), userInitiated, automatedReply);
    }));
    this.terminalDisposables.push(this.terminal.onBinary((value) => {
      if (this.options.capabilityMode === "observe") return;
      // onBinary carries legacy binary mouse-tracking reports, never typing;
      // sending it must never yank a scrolled-up viewport back to the bottom.
      const bytes = Uint8Array.from(value, (character) => character.charCodeAt(0) & 0xff);
      this.sendInput(bytes, false, false);
    }));
    // The composer, reused whole from the legacy page and adapted at this
    // boundary. The legacy overlay-inset machinery (a panel floating over the
    // terminal's bottom edge) has no counterpart here: the dock is an in-flow
    // grid row, so opening the composer shrinks the viewport and the ordinary
    // reconcile/anchor path re-pins the tail. The overlay hooks therefore
    // reduce to the invariants they exist to protect rather than the
    // mechanism they drove on the legacy page.
    const preferencesStore = createPreferencesStore(window.localStorage);
    this.composer = new Composer({
      page: shell,
      dock: composerDock,
      speechToText: options.capabilityMode === "control" ? options.speechToText : undefined,
      canDictate: () => !this.closed && this.presented && (options.canDictate?.() ?? true),
      hasControl: () => this.committed && this.controlGranted && !this.inputs.retired && this.inputs.generation === this.generation,
      authorityGeneration: () => this.generation,
      isDesignatedPane: options.isDesignatedPane,
      designatePane: options.designatePane,
      symbolicChrome: true,
      interactionGeneration: () => this.keyInteractionGeneration,
      ...(options.composerStorageScope ? { storageScope: options.composerStorageScope } : {}),
      ...(this.fontScope() ? { heightScope: this.fontScope() } : {}),
      ...(options.stageImage ? { stageImage: options.stageImage } : {}),
      attachmentPreview: {
        canPreview: () => this.currentFileBrowserRealm() !== undefined,
        open: (path, event) => this.openStagedAttachment(path, event),
      },
      availability: () => this.composerAvailability(),
      inject: (text, _event, onDelivery, pressEnter) => this.injectComposerText(text, onDelivery, pressEnter),
      refocusTerminal: () => this.focusTerminalPreservingKeyboard(),
      // The most height the panel may claim. Measured off the shell and the
      // rows around the viewport — never off the viewport's current height,
      // which already includes the panel's own claim and would feed back
      // through the panel's ResizeObserver. Keeps at least four terminal
      // rows visible.
      insetBudget: () => this.composerInsetBudget(),
      // In flow there is nothing to commit: the grid reflows synchronously
      // when the panel's box changes. Resolving true keeps the Composer's
      // publication bookkeeping settled (false would make it retry forever).
      commitOverlayInset: async () => true,
      // "Reveal the live edge" survives as its invariant: after the panel
      // takes or releases height, an operator who was at the prompt stays at
      // the prompt, while an operator scrolled up in history stays pinned to
      // their reading anchor instead of being yanked to the bottom.
      revealLiveEdgeForOverlay: () => {
        if (this.closed || !this.presented) return;
        const anchor = this.captureResizeAnchor();
        this.syncNativeScroll(anchor.following, anchor);
      },
      // No reveal scheduler exists on this page; there is nothing to cancel.
      cancelPendingOverlayReveal: () => undefined,
      // Compact IS the unified design: reads force compact density, writes
      // restore the stored density so the shared store never flips the
      // legacy page's layout.
      preferences: () => withCompactDensity(preferencesStore.snapshot().preferences),
      updatePreferences: (preferences) => {
        preferencesStore.update(withStoredDensity(preferencesStore.snapshot().preferences, preferences));
      },
      initialComposerFontSize: this.composerFontPreference,
      onOpenChange: (open) => {
        composerDock.dataset.composer = open ? "open" : "closed";
        if (open && this.toast.dataset.action === "present") this.clearToast();
        this.syncComposerToggleChrome(open, this.composerHasDraft);
      },
      onDraftPresenceChange: (hasDraft) => {
        this.composerHasDraft = hasDraft;
        this.syncComposerToggleChrome(this.composerIsOpen(), hasDraft);
      },
      onInsertConfirmed: (summary, { offerNew }) => {
        if (this.closed) return;
        const message = `\u2713 ${summary}`;
        if (!offerNew) {
          this.showToast(message, 2_400);
          return;
        }
        this.showToast(message, 4_000, {
          label: "New",
          ariaLabel: "Write a new draft",
          onActivate: (event) => {
            this.clearToast();
            this.composer?.openFromTrustedEvent(event);
          },
        });
      },
    });
    this.updateGeometryControl();
    this.clipboardPanel = options.snippets ? new ClipboardPanel({
      text: options.snippets,
      terminal: {
        identity: () => `${this.generation}:${this.prepared?.source ?? ""}:${this.prepared?.epoch ?? ""}`,
        unavailable: () => { const state = this.composerAvailability(); return state.canInject ? "" : state.reason; },
        send: (text, event) => {
          const result = this.insertText(text, "paste", event);
          const accepted = result === "SENT" || result === "COMPOSER" || result === "ATTACHED";
          const message = this.insertStatus(result, "paste");
          if (accepted) this.showToast(message, result === "ATTACHED" ? LONG_TOAST_MS : TOAST_MS);
          // The modal must close before terminal focus can be restored.
          // Cancel and the multiline review guard never resume terminal input.
          const afterClose = result === "SENT" && this.clipboardRestoreTerminalFocus
            ? () => { if (!this.closed) this.focusTerminalPreservingKeyboard(); }
            : undefined;
          return { accepted, message, afterClose };
        },
        draftText: (text, event) => {
          this.draftOrAttach(text, event);
        },
        canAttach: () => this.composer?.canAttachImages ?? false,
        attach: (file) => {
          const accepted = this.composer?.addClipboardImage(file) ?? false;
          if (accepted) this.showToast("Image added to the composer for review");
          return { accepted, message: "The composer cannot add this image. Remove an attachment and try again." };
        },
      },
    }) : undefined;
    this.installNativeCopySharing();
    this.installImageDrop();
    if (options.snippets) {
      const syncHandoff = (pending: boolean): void => {
        if (this.closed) return;
        if (pending) this.pasteSlotButton.dataset.clipboardHandoff = "true";
        else delete this.pasteSlotButton.dataset.clipboardHandoff;
      };
      syncHandoff(options.snippets.snapshot().clipboardHandoff !== undefined);
      const sub = options.snippets.subscribe((snapshot) => syncHandoff(snapshot.clipboardHandoff !== undefined));
      this.cleanupListeners.push(() => sub.dispose());
    }
    this.preferenceSubscription = options.preferences?.subscribe((snapshot) => this.applyPreferences(snapshot));
    this.evaluateKeyboardState();
    this.scheduleReconcile();
  }

  // --- operator preferences (preferences) -----------------------------------------

  // Applying the dashboard composer text size is one custom property on the
  // shell plus a data attribute that makes the applied value readable without
  // parsing a style. The stylesheet owns what the face actually becomes —
  // notably the coarse-pointer floor, which no number here may go under.
  private applyComposerFontSize(size: number): void {
    this.composerFontPreference = size;
    if (this.composer) {
      this.composer.applyFontSize(size);
    } else {
      this.shell.style.setProperty("--persea-composer-font-size", `${size}px`);
      this.shell.dataset.composerFont = String(size);
    }
    // The panel's height cap is measured off the textarea, which just changed
    // face; re-measure rather than wait for the next unrelated signal.
    this.composer?.remeasureInset();
  }

  private applyTheme(id: (typeof UNIFIED_THEME_IDS)[number]): void {
    this.projectedBufferVersion = -1;
    const theme = unifiedTheme(id);
    this.activeThemeID = id;
    this.shell.dataset.theme = id;
    document.body.dataset.perseaTheme = id;
    this.terminal.options.theme = theme.xterm;
    this.identitySessionSwitcher?.setTheme();
    this.historyBackdrop.invalidate();
    this.readerSplit.invalidate();
    this.renderHistoryBackdrop();
  }

  // The stylesheet moves the grid sideways as soon as the attribute changes;
  // the vertical offset follows on the ordinary reconcile, which measures the
  // grid again. Position changes no scroll range or row mapping, so the
  // reconcile's anchor holds the same rows in view.
  private applyTerminalPosition(position: TerminalPosition): void {
    if (position === this.terminalPosition) return;
    this.terminalPosition = position;
    this.shell.dataset.terminalPosition = position;
    this.scheduleReconcile();
  }

  private applyTerminalFont(choice: TerminalFontChoice): void {
    if (choice === this.activeTerminalFont) return;
    this.projectedBufferVersion = -1;
    this.activeTerminalFont = choice;
    this.shell.dataset.terminalFont = choice;
    this.terminal.options.fontFamily = terminalFontStack(choice);
    this.historyBackdrop.invalidate();
    this.readerSplit.invalidate();
    if (!this.presented) {
      this.needsRendererRefresh = true;
      return;
    }
    this.scheduleAutoFitFont();
    this.syncReaderSplit();
  }

  private handleLateTerminalFontLoad(): void {
    if (this.closed) return;
    this.projectedBufferVersion = -1;
    // Toggle fontFamily through a distinct stack before restoring the active
    // stack so xterm.js clears its internal WidthCache and remeasures loaded
    // primary ("Persea Mono") and lazy fallback ("Persea Mono Math") glyphs
    // regardless of whether Persea Mono or System monospace is selected.
    const activeStack = terminalFontStack(this.activeTerminalFont);
    this.terminal.options.fontFamily = activeStack === "monospace" ? "sans-serif" : "monospace";
    this.terminal.options.fontFamily = activeStack;
    this.historyBackdrop.invalidate();
    this.readerSplit.invalidate();
    if (!this.presented) {
      this.needsRendererRefresh = true;
      return;
    }
    this.scheduleAutoFitFont();
    this.syncReaderSplit();
  }

  private applyPreferences(snapshot: OperatorPreferenceSnapshot): void {
    if (this.closed) return;
    this.applyTheme(snapshot.preferences.theme);
    this.applyTerminalPosition(snapshot.preferences.terminalPosition);
    this.applyTerminalFont(snapshot.preferences.terminalFont);
    const prevResolved = this.resolvedFont();
    this.defaultFont = snapshot.preferences.fontSize;
    const nextResolved = this.resolvedFont();
    this.syncFontPresentation();
    if (this.fontOverride === null && !resolvedTerminalFontEqual(prevResolved, nextResolved)) {
      if (nextResolved.kind === "fit") this.autoFitFont();
      else this.applyFontSize(nextResolved.px, this.captureAnchor());
    }
    this.applyComposerFontSize(snapshot.preferences.composerFontSize);
  }

  // --- quick actions: the sheet -----------------------------------------------
  //
  // The toolbar's opener reveals secondary terminal tools that do not already
  // have a dedicated primary control on the top bar: Keys, Attach image,
  // Hide keyboard (while open), Keyboard settings, Help, and Scrollback.
  // Opening, closing and dismissing the sheet make no focus call: the element
  // that had focus keeps it, so the keyboard state is exactly what it was.
  private buildQuickActions(opener: HTMLButtonElement): Readonly<{
    dock: HTMLElement; sheet: HTMLElement; status: HTMLElement;
    imageTile: HTMLButtonElement; readerSplitTile: HTMLButtonElement; hideKeyboardTile: HTMLButtonElement;
    openLinkTile: HTMLButtonElement; previewTile: HTMLButtonElement;
  }> {
    const sheet = document.createElement("section");
    sheet.className = "persea-unified-sheet persea-unified-sheet--menu";
    sheet.id = "persea-unified-sheet-" + (++toolbarSerial);
    sheet.setAttribute("role", "group"); sheet.setAttribute("aria-label", "Terminal menu"); sheet.hidden = true;
    opener.setAttribute("aria-controls", sheet.id);
    const status = document.createElement("div"); status.className = "persea-unified-sheet__status";
    status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
    const tile = (glyph: string | SVGSVGElement, label: string, title = label): HTMLButtonElement => {
      const button = document.createElement("button"); button.type = "button"; button.className = "persea-unified-sheet__tile";
      const symbol = document.createElement("span"); symbol.className = "persea-unified-sheet__glyph"; symbol.setAttribute("aria-hidden", "true");
      if (typeof glyph === "string") symbol.textContent = glyph;
      else symbol.append(glyph);
      const name = document.createElement("span"); name.className = "persea-unified-sheet__label"; name.textContent = label;
      const reason = document.createElement("span"); reason.className = "persea-unified-sheet__reason";
      button.append(symbol, name, reason); button.title = title; button.setAttribute("aria-label", title); return button;
    };
    const bind = (button: HTMLButtonElement, action: (event: Event) => void | boolean): void => this.bindSheetTap(button, action);
    const heading = document.createElement("div"); heading.className = "persea-unified-sheet__menu-heading";
    const title = document.createElement("h2"); title.textContent = "Terminal";
    const close = tile(closeIcon("persea-unified-sheet-icon"), "Close", "Close terminal menu"); bind(close, () => this.setSheet(false)); heading.append(title, close);
    const keys = tile(keyboardIcon("persea-unified-sheet-icon"), "Keys", "Open Terminal Keys");
    bind(keys, () => { this.setSheet(false); this.openKeys(); return false; });
    const imageTile = tile(attachIcon("persea-unified-sheet-icon"), "Attach file", "Attach a file or image in the composer");
    this.cleanupListeners.push(bindGenerationFencedClickActivation(imageTile, (event) => {
      if (!event.isTrusted || this.closed || !this.composer) return;
      if (this.composer.openImagePickerFromTrustedEvent(event)) this.setSheet(false);
    }, () => !this.closed, () => this.keyInteractionGeneration));
    const hideKeyboardTile = tile(hideKeyboardIcon("persea-unified-sheet-icon"), "Hide keyboard", "Hide keyboard");
    this.cleanupListeners.push(bindGenerationFencedClickActivation(hideKeyboardTile, (event) => {
      if (!event.isTrusted || this.closed) return;
      this.restoreKeyboardOnCommit = false;
      const active = document.activeElement;
      if (active instanceof HTMLElement && this.shell.contains(active)) active.blur();
      this.renderSheetState();
    }, () => !this.closed, () => this.keyInteractionGeneration));
    const readerSplitTile = tile(splitRightIcon("persea-unified-sheet-icon"), "Reader split", "Toggle read-only scrollback split view");
    readerSplitTile.setAttribute("aria-pressed", "false");
    bind(readerSplitTile, () => { this.setSheet(false); this.toggleReaderSplit(); return false; });
    const findTile = tile(searchIcon("persea-unified-sheet-icon"), "Find", "Find in terminal (Ctrl+Shift+F)");
    bind(findTile, () => { this.setSheet(false); this.openSearch(); return false; });
    const keyboardSettings = tile(slidersIcon("persea-unified-sheet-icon"), "Keyboard settings", "Keyboard settings: shared defaults and this device");
    bind(keyboardSettings, () => { this.setSheet(false); this.keysPanel.openSettings(); return false; });
    const help = tile(infoCircleIcon("persea-unified-sheet-icon"), "Help", "Explain terminal controls"); bind(help, () => { this.openExplainer(undefined, help); return false; });
    const openLinkTile = tile(externalLinkIcon("persea-unified-sheet-icon"), "Open link", "Open selected link in new tab");
    openLinkTile.hidden = true;
    this.cleanupListeners.push(bindGenerationFencedClickActivation(
      openLinkTile,
      (event) => {
        if (!event.isTrusted || this.closed || openLinkTile.disabled) return;
        const selected = this.resolveContextualSelectedLink();
        if (!selected) return;
        this.setSheet(false);
        if (selected.relative) {
          this.activateRelativeLinkAsync(selected);
        } else {
          this.activateResolvedLink(selected);
        }
      },
      () => !this.closed && !openLinkTile.disabled,
      () => this.keyInteractionGeneration,
    ));
    const previewTile = tile(previewEyeIcon("persea-unified-sheet-icon"), "Preview formatted", "Preview formatted: the selection, or the answer on screen");
    bind(previewTile, () => {
      this.previewContextualSelection();
      return false;
    });
    const quickShellTile = tile(shellIcon("persea-unified-sheet-icon"), "Quick shell", "Open ephemeral quick shell");
    quickShellTile.hidden = true;
    quickShellTile.classList.add("persea-unified-sheet__quick-shell");
    this.cleanupListeners.push(bindGenerationFencedClickActivation(
      quickShellTile,
      (event) => {
        if (!event.isTrusted || this.closed || quickShellTile.hidden) return;
        this.setSheet(false);
        this.onQuickShellCb?.();
      },
      () => !this.closed && !quickShellTile.hidden,
      () => this.keyInteractionGeneration,
    ));
    this.quickShellTile = quickShellTile;
    this.syncQuickShellControls();
    const notesTile = tile(notesIcon("persea-unified-sheet-icon"), "Notes", "Open durable Markdown notes");
    notesTile.hidden = true;
    notesTile.classList.add("persea-unified-sheet__notes");
    this.cleanupListeners.push(bindGenerationFencedClickActivation(
      notesTile,
      (event) => {
        if (!event.isTrusted || this.closed || notesTile.hidden) return;
        const paneRealm = this.currentPaneRealm();
        const realm = paneRealm && this.noteRealms.includes(paneRealm) ? paneRealm : this.noteRealms[0];
        if (!realm) return;
        this.setSheet(false);
        this.onOpenNotesCb?.(realm);
      },
      () => !this.closed && !notesTile.hidden,
      () => this.keyInteractionGeneration,
    ));
    this.notesTile = notesTile;
    this.syncNotesToolbarButton();
    const browseFilesTile = tile(filesTreeIcon("persea-unified-sheet-icon"), "Browse files", "Open file browser drawer");
    browseFilesTile.hidden = true;
    browseFilesTile.classList.add("persea-unified-sheet__browse-files");
    this.cleanupListeners.push(bindGenerationFencedClickActivation(
      browseFilesTile,
      (event) => {
        if (!event.isTrusted || this.closed || browseFilesTile.hidden) return;
        const realm = this.currentPaneRealm();
        if (!realm || !this.fileBrowserRealms.includes(realm)) return;
        this.setSheet(false);
        this.onBrowseFilesCb?.(realm);
      },
      () => !this.closed && !browseFilesTile.hidden,
      () => this.keyInteractionGeneration,
    ));
    // Blurring a focused editor on mouse-down removes the keyboard tile.
    // That can move the entire sheet between press and click, losing the
    // activation that should hand off dictation to the drawer.
    for (const destination of [quickShellTile, notesTile, browseFilesTile]) {
      destination.addEventListener("mousedown", event => {
        if (event.button === 0 && this.pageTextEntryFocused()) event.preventDefault();
      });
    }
    this.browseFilesTile = browseFilesTile;
    this.syncFilesToolbarButton();
    const agentsTile = tile(agentsIcon("persea-unified-sheet-icon"), "Agents", "Switch to an agent session");
    agentsTile.hidden = true;
    agentsTile.classList.add("persea-unified-sheet__agents");
    this.cleanupListeners.push(bindGenerationFencedClickActivation(
      agentsTile,
      (event) => {
        if (!event.isTrusted || this.closed || agentsTile.hidden) return;
        this.setSheet(false);
        if (this.agentsMenu) this.agentsMenu.open(this.quickActionsToggle);
        else this.openAgentSwitcher();
      },
      () => !this.closed && !agentsTile.hidden,
      () => this.keyInteractionGeneration,
    ));
    this.agentsTile = agentsTile;
    this.syncAgentsTile();
    const actionsGrid = document.createElement("div");
    actionsGrid.className = "persea-unified-sheet__grid";
    actionsGrid.append(keys, imageTile, findTile, previewTile, readerSplitTile, quickShellTile, notesTile, browseFilesTile, agentsTile, keyboardSettings, help, hideKeyboardTile, openLinkTile);
    const scrollback = document.createElement("section"); scrollback.className = "persea-unified-sheet__scrollback";
    const scrollbackStatus = document.createElement("output"); scrollbackStatus.setAttribute("role", "status");
    const chooseHistory = (rows: ScrollbackRows, inherit: boolean): void => {
      if (this.closed) return;
      const increased = rows > this.scrollbackRows;
      const primaryScope = this.preferenceScope ?? this.scrollbackScope;
      const saved = saveTerminalScrollbackRows(primaryScope, inherit ? undefined : rows, this.scrollbackScope);
      this.applyScrollbackRows(rows);
      scrollbackStatus.textContent = `${rows ? `${rows.toLocaleString()} rows` : "Screen only"}.${saved ? (inherit ? " Using this device's default." : " Saved for this terminal on this device.") : " Applied here; this browser could not save the setting."}${increased ? " Reload to restore available older rows." : ""}`;
    };
    const historyControl = createScrollbackControl(this.scrollbackRows, rows => chooseHistory(rows, false), {
      useDeviceDefault: () => chooseHistory(readScrollbackRows(), true),
    });
    this.scrollbackSelect = historyControl.select;
    this.syncScrollbackControl();
    const historyHelp = document.createElement("p"); historyHelp.textContent = "Older rows must still be available in tmux or the recording.";
    const reloadHistory = tile("↻", "Reload available history", "Reload available recorded history");
    reloadHistory.hidden = !this.options.reloadRecordedHistory;
    bind(reloadHistory, () => {
      if (!this.committed || this.replaying || this.selectMode || !this.options.reloadRecordedHistory?.()) {
        scrollbackStatus.textContent = "Wait for this session to finish connecting or changing, then try again."; return false;
      }
      scrollbackStatus.textContent = "Reloading available recorded history…";
      this.setSheet(false); return false;
    });
    scrollback.append(historyControl.label, historyHelp, reloadHistory, scrollbackStatus);
    sheet.append(heading, status, actionsGrid, scrollback);
    const onOutsidePointer = (event: PointerEvent): void => {
      if (!this.sheetOpen) return;
      const target = event.target as Node | null;
      if (sheet.contains(target) || opener.contains(target)) return;
      this.setSheet(false);
    };
    const onEscape = (event: KeyboardEvent): void => {
      if (!event.isTrusted || !this.sheetOpen || event.key !== "Escape") return;
      event.preventDefault(); event.stopPropagation(); this.setSheet(false);
    };
    document.addEventListener("pointerdown", onOutsidePointer, true); document.addEventListener("keydown", onEscape, true);
    this.cleanupListeners.push(() => document.removeEventListener("pointerdown", onOutsidePointer, true), () => document.removeEventListener("keydown", onEscape, true));
    const dock = document.createElement("div"); dock.className = "persea-unified-quick"; dock.append(sheet);
    return Object.freeze({ dock, sheet, status, imageTile, readerSplitTile, hideKeyboardTile, openLinkTile, previewTile });
  }

  private createSessionRenameEditor(): HTMLFormElement {
    const form = document.createElement("form"); form.className = "persea-unified-identity__rename";
    form.hidden = this.options.canRenameSession === false || !(this.options.aliasSession || this.options.sessionSwitch);
    const compact = document.createElement("div"); compact.className = "persea-unified-identity__rename-summary";
    const caption = document.createElement("span"); caption.textContent = "Tmux session";
    this.renameSummary = document.createElement("span"); this.renameSummary.className = "persea-unified-identity__rename-value";
    this.renameEdit = document.createElement("button"); this.renameEdit.type = "button"; this.renameEdit.textContent = "Rename";
    this.renameEdit.setAttribute("aria-label", "Rename current tmux session");
    compact.append(caption, this.renameSummary, this.renameEdit);
    this.renameFields = document.createElement("div"); this.renameFields.className = "persea-unified-identity__rename-fields";
    const label = document.createElement("label"); label.textContent = "Tmux session name";
    this.renameInput = document.createElement("input"); this.renameInput.type = "text";
    this.renameInput.name = "session_name"; this.renameInput.maxLength = 64; this.renameInput.autocomplete = "off";
    this.renameInput.spellcheck = false;
    this.renameInput.setAttribute("autocapitalize", "off");
    this.renameInput.setAttribute("autocorrect", "off");
    this.renameInput.setAttribute("aria-label", "Tmux session name");
    label.append(this.renameInput);
    this.renameSave = document.createElement("button"); this.renameSave.type = "button"; this.renameSave.textContent = "Save";
    this.renameSave.setAttribute("aria-label", "Save tmux session name");
    this.renameCancel = document.createElement("button"); this.renameCancel.type = "button"; this.renameCancel.textContent = "Cancel";
    this.renameCancel.setAttribute("aria-label", "Cancel renaming tmux session");
    const actions = document.createElement("div"); actions.className = "persea-unified-identity__rename-actions";
    actions.append(this.renameSave, this.renameCancel);
    this.renameFields.append(label, actions);
    this.cleanupListeners.push(bindGenerationFencedClickActivation(this.renameEdit, () => {
      this.renameEditing = true;
      this.renameStatus.textContent = "";
      this.renameInput.value = this.renameInput.defaultValue = this.aliasCurrentSession?.name ?? this.sessionName ?? "";
      this.renderRenameControls();
      this.renameInput.focus({ preventScroll: true });
      this.renameInput.select();
    }, () => !this.closed && !this.renameEdit.disabled, () => this.keyInteractionGeneration));
    this.cleanupListeners.push(bindGenerationFencedClickActivation(this.renameCancel, () => {
      this.renameInput.value = this.renameInput.defaultValue = this.aliasCurrentSession?.name ?? this.sessionName ?? "";
      this.renameEditing = false;
      this.renameStatus.textContent = "";
      this.renderRenameControls();
      this.renameEdit.focus({ preventScroll: true });
    }, () => !this.closed && !this.renameCancel.disabled, () => this.keyInteractionGeneration));
    this.cleanupListeners.push(bindGenerationFencedClickActivation(this.renameSave, () => {
      void this.mutateCurrentSessionName(this.renameInput.value);
    }, () => !this.closed && !this.renameSave.disabled, () => this.keyInteractionGeneration));
    this.renameStatus = document.createElement("output");
    this.renameStatus.setAttribute("role", "status");
    this.renameStatus.setAttribute("aria-live", "polite");
    form.append(compact, this.renameFields, this.renameStatus);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (event.isTrusted && !this.closed && !this.renameSave.disabled) {
        void this.mutateCurrentSessionName(this.renameInput.value);
      }
    });
    this.renderRenameControls();
    return form;
  }

  private renderRenameControls(): void {
    const disabled = this.renameBusy || !this.aliasCurrentSession || this.options.canRenameSession === false;
    if (this.renameSummary.parentElement) this.renameSummary.parentElement.hidden = this.renameEditing;
    this.renameFields.hidden = !this.renameEditing;
    this.renameEdit.hidden = this.renameEditing;
    this.renameEdit.disabled = disabled;
    this.renameEdit.setAttribute("aria-expanded", String(this.renameEditing));
    const shownName = this.aliasCurrentSession?.name ?? this.sessionName ?? "";
    this.renameSummary.textContent = shownName || "Unknown";
    this.renameSummary.title = this.renameSummary.textContent;
    this.renameInput.disabled = disabled || !this.renameEditing;
    this.renameSave.disabled = disabled || !this.renameEditing;
    this.renameCancel.disabled = this.renameBusy;
  }

  private async mutateCurrentSessionName(rawName: string): Promise<void> {
    const session = this.aliasCurrentSession;
    if (this.closed || this.renameBusy || !session || this.options.canRenameSession === false) return;
    const nextName = rawName.trim();
    if (nextName === session.name) {
      this.renameEditing = false;
      this.renameStatus.textContent = "";
      this.renderRenameControls();
      this.renameEdit.focus({ preventScroll: true });
      return;
    }
    const validationErr = validateTmuxSessionName(nextName);
    if (validationErr) {
      this.renameStatus.textContent = validationErr;
      this.renameInput.focus({ preventScroll: true });
      return;
    }
    const hadFocus = this.renameFields.contains(document.activeElement);
    let succeeded = false;
    this.renameBusy = true;
    this.renderRenameControls();
    this.renameStatus.textContent = "Renaming tmux session\u2026";
    try {
      const result = await renameSession(session.handles.alias, nextName);
      this.aliasFence = nextInventoryReadOrder();
      if (!result.ok) {
        if (!this.closed && this.pinnedAliasScope() === session.draftScope) {
          this.renameStatus.textContent = result.message;
        }
        return;
      }
      // On retry after a lost HTTP response, tmux already holds the new name so
      // the server may report oldName === name; preserve the client's prior name
      // so local preference/workspace rekeying still completes cleanly.
      const effectiveOldName = result.oldName !== result.name ? result.oldName : session.name;
      const effectiveResult = effectiveOldName !== result.oldName
        ? Object.freeze({ ...result, oldName: effectiveOldName })
        : result;
      // Always migrate device-local preferences and notify host (workspace/app)
      // on a committed rename even if the user switched panes while in flight.
      migrateRenamedSessionFontOverrides(effectiveResult.realm, effectiveResult.server, effectiveResult.oldName, effectiveResult.name);
      migrateRenamedSessionScrollback(effectiveResult.realm, effectiveResult.server, effectiveResult.oldName, effectiveResult.name);
      const stillOnPane = !this.closed && this.pinnedAliasScope() === session.draftScope;
      if (!stillOnPane) {
        this.options.onSessionRenamed?.(effectiveResult);
        return;
      }
      succeeded = true;
      this.sessionName = effectiveResult.name;
      this.aliasCurrentSession = Object.freeze({ ...session, name: effectiveResult.name });
      this.preferenceScope = stableSessionPreferenceKey(effectiveResult.realm, effectiveResult.server, effectiveResult.name) ?? this.preferenceScope;
      this.composer?.setHeightScope(this.fontScope());
      this.renameInput.value = this.renameInput.defaultValue = effectiveResult.name;
      this.renameEditing = false;
      const updatedNames = effectiveResult.updatedWorkspaces.map((ws) => ws.name);
      const skippedNames = effectiveResult.skippedWorkspaces.map((ws) => ws.name);
      if (effectiveResult.workspaceSyncFailed) {
        this.renameStatus.textContent = `Renamed to ${effectiveResult.name}. Saved workspaces could not be updated automatically.`;
      } else if (skippedNames.length > 0) {
        const updatedPart = updatedNames.length > 0 ? ` Updated ${updatedNames.join(", ")}.` : "";
        this.renameStatus.textContent = `Renamed to ${effectiveResult.name}.${updatedPart} Skipped ${skippedNames.join(", ")} (already has a pane named ${effectiveResult.name}).`;
      } else if (updatedNames.length > 0) {
        this.renameStatus.textContent = `Renamed to ${effectiveResult.name} (updated ${updatedNames.join(", ")}).`;
      } else {
        this.renameStatus.textContent = `Renamed to ${effectiveResult.name}.`;
      }
      this.renderRenameControls();
      this.renderSessionTag();
      this.options.onSessionRenamed?.(effectiveResult);
      await this.loadSessionInventory(true);
    } finally {
      this.renameBusy = false;
      this.renderRenameControls();
      if (hadFocus && !this.closed && this.pinnedAliasScope() === session.draftScope) {
        if (succeeded) this.renameEdit.focus({ preventScroll: true });
        else if (this.renameEditing) this.renameInput.focus({ preventScroll: true });
      }
    }
  }

  private createAliasEditor(): HTMLFormElement {
    const form = document.createElement("form"); form.className = "persea-unified-identity__alias";
    form.hidden = !(this.options.aliasSession || this.options.sessionSwitch);
    const compact = document.createElement("div"); compact.className = "persea-unified-identity__alias-summary";
    const caption = document.createElement("span"); caption.textContent = "Session alias";
    this.aliasSummary = document.createElement("span"); this.aliasSummary.className = "persea-unified-identity__alias-value";
    this.aliasEdit = document.createElement("button"); this.aliasEdit.type = "button"; this.aliasEdit.textContent = "Edit"; this.aliasEdit.setAttribute("aria-label", "Edit alias for current session");
    compact.append(caption, this.aliasSummary, this.aliasEdit);
    this.aliasFields = document.createElement("div"); this.aliasFields.className = "persea-unified-identity__alias-fields";
    const label = document.createElement("label"); label.textContent = "Session alias";
    this.aliasInput = document.createElement("input"); this.aliasInput.type = "text";
    this.aliasInput.name = "display_alias"; this.aliasInput.maxLength = 128; this.aliasInput.autocomplete = "off";
    this.aliasInput.setAttribute("aria-label", "Alias for current session"); label.append(this.aliasInput);
    // Save is a plain button so that only its fenced activation can save. A
    // submit button would let a click the fence rejects fall through to a native
    // form submission. Enter in the field still submits the form implicitly.
    this.aliasSave = document.createElement("button"); this.aliasSave.type = "button"; this.aliasSave.textContent = "Save";
    this.aliasClear = document.createElement("button"); this.aliasClear.type = "button"; this.aliasClear.textContent = "Clear";
    this.aliasCancel = document.createElement("button"); this.aliasCancel.type = "button"; this.aliasCancel.textContent = "Cancel";
    const actions = document.createElement("div"); actions.className = "persea-unified-identity__alias-actions"; actions.append(this.aliasSave, this.aliasClear, this.aliasCancel);
    this.aliasFields.append(label, actions);
    this.cleanupListeners.push(bindGenerationFencedClickActivation(this.aliasEdit, () => {
      this.aliasEditing = true; this.aliasStatus.textContent = ""; this.renderAliasControls(); this.aliasInput.focus({ preventScroll: true });
    }, () => !this.closed && !this.aliasEdit.disabled, () => this.keyInteractionGeneration));
    this.cleanupListeners.push(bindGenerationFencedClickActivation(this.aliasCancel, () => {
      this.aliasBaseline = this.aliasSaved;
      this.aliasInput.value = this.aliasInput.defaultValue = this.aliasBaseline?.displayAlias ?? "";
      this.aliasEditing = false; this.aliasStatus.textContent = ""; this.renderAliasControls(); this.aliasEdit.focus({ preventScroll: true });
    }, () => !this.closed && !this.aliasCancel.disabled, () => this.keyInteractionGeneration));
    this.cleanupListeners.push(bindGenerationFencedClickActivation(this.aliasSave, () => {
      void this.mutateCurrentAlias(this.aliasInput.value);
    }, () => !this.closed && !this.aliasSave.disabled, () => this.keyInteractionGeneration));
    this.cleanupListeners.push(bindGenerationFencedClickActivation(this.aliasClear, () => {
      void this.mutateCurrentAlias(undefined);
    }, () => !this.closed && !this.aliasClear.disabled, () => this.keyInteractionGeneration));
    this.aliasStatus = document.createElement("output"); this.aliasStatus.setAttribute("role", "status"); this.aliasStatus.setAttribute("aria-live", "polite");
    form.append(compact, this.aliasFields, this.aliasStatus);
    form.addEventListener("submit", event => {
      // The form has no submit button, so a trusted submission comes only from
      // Enter in the alias field.
      event.preventDefault();
      if (event.isTrusted && !this.closed && !this.aliasSave.disabled) void this.mutateCurrentAlias(this.aliasInput.value);
    });
    this.renderAliasControls();
    return form;
  }

  private renderAliasControls(): void {
    const disabled = this.aliasBusy || !this.aliasCurrentSession;
    if (this.aliasSummary.parentElement) this.aliasSummary.parentElement.hidden = this.aliasEditing;
    this.aliasFields.hidden = !this.aliasEditing;
    this.aliasEdit.hidden = this.aliasEditing; this.aliasEdit.disabled = disabled;
    this.aliasEdit.setAttribute("aria-expanded", String(this.aliasEditing));
    this.aliasSummary.textContent = this.sessionAlias || "None"; this.aliasSummary.title = this.aliasSummary.textContent;
    this.aliasInput.disabled = disabled || !this.aliasEditing;
    this.aliasSave.disabled = disabled || !this.aliasEditing; this.aliasClear.disabled = disabled || !this.aliasEditing;
    this.aliasCancel.disabled = this.aliasBusy;
    this.aliasClear.hidden = !this.aliasBaseline;
  }

  // The session this page is attached to. A save's reply belongs to it while
  // the page stays on it, even if the latest list lacks it (an incomplete list).
  private pinnedAliasScope(): string | null | undefined {
    return (this.options.aliasSession ?? this.options.sessionSwitch)?.currentDraftScope();
  }

  private updateAliasSession(inventory: SessionSwitcherInventory): void {
    const key = this.pinnedAliasScope();
    const session = inventory.sessions.find(item => item.draftScope === key);
    const prevName = this.aliasCurrentSession?.name ?? this.sessionName;
    const sameSession = this.aliasCurrentSession?.draftScope === session?.draftScope;
    this.aliasCurrentSession = session;
    if (session) {
      // If the same pinned tmux incarnation now carries a different name (external
      // `tmux rename-session` or rename from another tab, including on the first
      // inventory read), idempotently migrate device-local preferences without
      // clearing already-migrated targets and notify host so URL/state stay synced.
      const externallyRenamed = Boolean(prevName && prevName !== session.name && this.options.canRenameSession !== false);
      if (externallyRenamed && prevName) {
        migrateRenamedSessionFontOverrides(session.realm, session.server, prevName, session.name, {
          clearTargetIfSourceMissing: false,
        });
        migrateRenamedSessionScrollback(session.realm, session.server, prevName, session.name, false);
        const nextPrefScope = stableSessionPreferenceKey(session.realm, session.server, session.name);
        if (nextPrefScope && nextPrefScope !== this.preferenceScope) {
          this.preferenceScope = nextPrefScope;
          this.composer?.setHeightScope(this.fontScope());
        }
      }
      this.sessionName = session.name;
      this.aliasSaved = session.aliases[0];
      this.sessionAlias = this.aliasSaved?.displayAlias;
      if (!this.aliasBusy && (!sameSession || this.aliasInput.value === this.aliasInput.defaultValue)) {
        this.aliasBaseline = this.aliasSaved;
        this.aliasInput.value = this.aliasInput.defaultValue = this.aliasBaseline?.displayAlias ?? "";
      } else if (
        !this.aliasBusy
        && sameSession
        && this.aliasBaseline
        && this.aliasSaved
        && this.aliasBaseline.aliasId === this.aliasSaved.aliasId
        && this.aliasBaseline.displayAlias === this.aliasSaved.displayAlias
        && this.aliasBaseline.revision !== this.aliasSaved.revision
      ) {
        // Metadata-only revision bump (e.g. tmux rename): keep the user's dirty
        // alias draft but advance the baseline revision so Save doesn't false-409.
        this.aliasBaseline = this.aliasSaved;
      }
      if (!this.renameBusy && (!sameSession || this.renameInput.value === this.renameInput.defaultValue)) {
        this.renameInput.value = this.renameInput.defaultValue = session.name;
      }
      if (externallyRenamed && prevName && !this.renameBusy) {
        this.options.onSessionRenamed?.(Object.freeze({
          ok: true as const,
          realm: session.realm,
          server: session.server,
          oldName: prevName,
          name: session.name,
          sessionId: session.sessionId,
          updatedWorkspaces: Object.freeze([]),
          skippedWorkspaces: Object.freeze([]),
          workspaceSyncFailed: false,
        }));
      }
    }
    this.renderRenameControls();
    this.renderAliasControls();
    this.renderSessionTag();
  }

  private async mutateCurrentAlias(displayAlias: string | undefined): Promise<void> {
    const session = this.aliasCurrentSession;
    if (this.closed || this.aliasBusy || !session) return;
    let returnFocus = false;
    this.aliasBusy = true; this.renderAliasControls(); this.aliasStatus.textContent = "Saving alias…";
    try {
      const result = await saveAlias(this.aliasBaseline, session.handles.alias, displayAlias);
      this.aliasFence = nextInventoryReadOrder();
      if (this.closed || this.pinnedAliasScope() !== session.draftScope) return;
      if (!result.ok) {
        this.aliasStatus.textContent = result.message;
        if (result.code === "alias_exists" && result.current) {
          this.aliasSaved = this.aliasBaseline = result.current;
          this.aliasInput.value = this.aliasInput.defaultValue = result.current.displayAlias;
          this.sessionAlias = result.current.displayAlias;
          this.renderSessionTag();
          await this.loadSessionInventory(true);
        } else if (result.code === "alias_changed") {
          const reload = document.createElement("button"); reload.type = "button"; reload.textContent = "Reload saved alias";
          this.cleanupListeners.push(bindGenerationFencedClickActivation(reload, () => {
            this.aliasInput.value = this.aliasInput.defaultValue;
            // A later save owns the status line; this reload must not clear it.
            const fence = this.aliasFence;
            void this.loadSessionInventory(true).then(() => { if (this.aliasFence === fence && !this.aliasBusy) this.aliasStatus.textContent = ""; });
          }, () => !this.closed && !this.aliasBusy && reload.isConnected, () => this.keyInteractionGeneration));
          this.aliasStatus.append(reload);
        }
        return;
      }
      this.aliasSaved = this.aliasBaseline = result.alias;
      this.sessionAlias = result.alias?.displayAlias;
      this.aliasInput.value = this.aliasInput.defaultValue = result.alias?.displayAlias ?? "";
      returnFocus = this.aliasFields.contains(document.activeElement);
      this.aliasEditing = false;
      this.aliasStatus.textContent = displayAlias === undefined ? "Alias cleared." : "Alias saved.";
      this.renderAliasControls();
      this.renderSessionTag();
      await this.loadSessionInventory(true);
    } finally {
      this.aliasBusy = false; this.renderAliasControls();
      if (returnFocus && !this.closed && this.pinnedAliasScope() === session.draftScope) this.aliasEdit.focus({ preventScroll: true });
    }
  }

  private async loadSessionFavorites(wantedRevision: number): Promise<void> {
    if (this.closed || !this.identitySessionSwitcher) return;
    this.sessionFavoritesWantedRevision = Math.max(this.sessionFavoritesWantedRevision, wantedRevision);
    if (this.sessionFavoritesRequest) return this.sessionFavoritesRequest;
    const requestedWanted = this.sessionFavoritesWantedRevision;
    const controller = new AbortController();
    this.sessionFavoritesAbort = controller;
    let request: Promise<void> | undefined;
    request = (async () => {
      try {
        const response = await boundedFetch("/api/dashboard-preferences", {
          method: "GET",
          cache: "no-store",
          credentials: "same-origin",
          signal: controller.signal,
        });
        if (!response.ok || this.closed || controller.signal.aborted || this.sessionFavoritesAbort !== controller) return;
        const record = parseDashboardFavorites(await response.json(), response.headers.get("ETag"));
        if (this.closed || controller.signal.aborted || this.sessionFavoritesAbort !== controller) return;
        if (!record.available) return;
        this.sessionFavoritesLoaded = true;
        this.sessionFavoritesRevision = Math.max(this.sessionFavoritesRevision, record.revision);
        this.identitySessionSwitcher?.setFavorites(new Set(record.favorites));
      } catch {
        // Favorites enhance ordering when available; failure never blocks session switching.
      } finally {
        if (this.sessionFavoritesAbort === controller) this.sessionFavoritesAbort = undefined;
        if (this.sessionFavoritesRequest === request) this.sessionFavoritesRequest = undefined;
        if (!this.closed && this.sessionFavoritesWantedRevision > requestedWanted
          && this.sessionFavoritesWantedRevision > this.sessionFavoritesRevision) {
          void this.loadSessionFavorites(this.sessionFavoritesWantedRevision);
        }
      }
    })();
    this.sessionFavoritesRequest = request;
    await request;
  }

  currentScrollbackRows(): ScrollbackRows { return this.scrollbackRows; }

  private syncScrollbackControl(): void {
    const select = this.scrollbackSelect;
    if (!select) return;
    const defaults = readScrollbackRows();
    const option = select.querySelector<HTMLOptionElement>('option[value="default"]');
    if (option) option.textContent = `Device default (${defaults ? `${defaults.toLocaleString()} rows` : "screen only"})`;
    select.value = terminalScrollbackOverride(this.preferenceScope ?? this.scrollbackScope) === undefined
      && terminalScrollbackOverride(this.scrollbackScope) === undefined
      && this.scrollbackRows === defaults ? "default" : String(this.scrollbackRows);
  }

  private applyScrollbackRows(rows: ScrollbackRows): void {
    const anchor = this.captureAnchor();
    this.scrollbackRows = rows;
    this.terminal.options.scrollback = rows;
    // xterm can trim the normal buffer here without a write or resize event.
    this.terminalBufferVersion += 1;
    this.syncEvictionOffset();
    this.historyBackdrop.invalidate();
    this.syncNativeScroll(anchor.following, anchor);
    if (this.searchOpen && this.searchInput.value) this.runSearch(false);
    this.syncScrollbackControl();
    this.onScrollbackChangedCb?.(rows);
  }

  private syncAgentsTile(summary?: AgentsMenuSummary): void {
    const tile = this.agentsTile;
    if (!tile) return;
    if (this.workspaceCellMode || !this.options.sessionSwitch) {
      tile.hidden = true;
      delete tile.dataset.attention;
      return;
    }
    const info = summary ?? this.agentsMenu?.summary();
    const visible = Boolean(info && info.visible && info.total > 0);
    tile.hidden = !visible;
    if (info?.attention) tile.dataset.attention = "true";
    else delete tile.dataset.attention;
    const label = info && info.total > 0
      ? (info.attentionCount > 0 ? `Agents (${info.total}, ${info.attentionCount} need attention)` : `Agents (${info.total})`)
      : "Agents";
    tile.title = label;
    tile.setAttribute("aria-label", label);
  }

  private loadWorkspacesForAgentsMenu(force: boolean): Promise<readonly WorkspaceRecord[]> {
    const loader = this.options.sessionSwitch?.loadWorkspaces;
    if (!loader || this.closed) return Promise.resolve(this.agentsWorkspaceCache);
    if (this.agentsWorkspacesLoad && !force) return this.agentsWorkspacesLoad;
    const controller = new AbortController();
    const request = loader(controller.signal).then((items) => {
      if (!this.closed) {
        this.agentsWorkspaceCache = Object.freeze([...items]);
        this.agentsWorkspacesLoaded = true;
        this.agentsMenu?.sync();
      }
      return this.agentsWorkspaceCache;
    }).catch(() => this.agentsWorkspaceCache).finally(() => {
      if (this.agentsWorkspacesLoad === request) this.agentsWorkspacesLoad = undefined;
    });
    this.agentsWorkspacesLoad = request;
    return request;
  }

  private async loadSessionInventory(refresh: boolean): Promise<boolean> {
    const source = this.options.aliasSession ?? this.options.sessionSwitch;
    if (this.closed || !source) return false;
    const readAfter = Math.max(this.aliasFence, this.quickShellFence);
    if (this.sessionInventoryRequest) {
      if (this.sessionInventoryReadAfter === readAfter) {
        await this.sessionInventoryRequest;
        return this.sessionInventoryLoaded;
      }
      // That request may predate the latest alias save or quick-shell change.
      // Stop waiting for it; a shared read it joined still serves its other callers.
      this.sessionInventoryAbort?.abort();
    }
    this.sessionInventoryReadAfter = readAfter;
    const loading = refresh ? "Refreshing sessions…" : "Loading sessions…";
    this.identitySessionStatus.textContent = loading;
    const controller = new AbortController();
    this.sessionInventoryAbort = controller;
    let ok = false;
    let request: Promise<void> | undefined;
    request = (async () => {
      try {
        const inventory = await source.inventory(refresh, controller.signal, readAfter);
        if (this.closed || controller.signal.aborted || this.sessionInventoryAbort !== controller) return;
        this.sessionInventory = inventory;
        this.sessionInventoryLoaded = true;
        this.sessionInventoryFetchedAtMs = Date.now();
        ok = true;
        if ((inventory.readOrder ?? 0) > this.aliasFence) this.updateAliasSession(inventory);
        this.identitySessionSwitcher?.setInventory(inventory);
        this.syncStandaloneAgentsState(inventory);
        if (this.options.workspaceCell) {
          const currentScope = this.pinnedAliasScope() ?? this.sessionDraftScope ?? null;
          const currentSession = currentScope ? inventory.sessions.find((s) => s.draftScope === currentScope) : undefined;
          if (currentSession) this.identityAgents.setLive(currentSession, this.paneAgentBadge);
        }
        this.agentsMenu?.sync();
        this.syncAgentsTile();
        if (this.identitySessionSwitcher && inventory.favoritesRevision !== undefined
          && (!this.sessionFavoritesLoaded || inventory.favoritesRevision > this.sessionFavoritesRevision)) {
          void this.loadSessionFavorites(inventory.favoritesRevision);
        }
        this.identitySessionStatus.textContent = "";
      } catch {
        if (!controller.signal.aborted && !this.closed) {
          this.identitySessionStatus.textContent = "Inventory unavailable";
        }
      } finally {
        if (this.sessionInventoryAbort === controller) this.sessionInventoryAbort = undefined;
        if (this.sessionInventoryRequest === request) this.sessionInventoryRequest = undefined;
      }
    })();
    this.sessionInventoryRequest = request;
    await request;
    return ok;
  }

  private applyAgentPatchedToInventory(record: AgentRegistryRecord): void {
    const inv = this.sessionInventory;
    if (!inv) return;
    const nextSessions = withAgentRecord(inv.sessions, record);
    const ephemeralAgents = withAgentRecord(inv.ephemeralAgents ?? [], record);
    if (nextSessions === inv.sessions && ephemeralAgents === (inv.ephemeralAgents ?? ephemeralAgents)) return;
    const nextGroups = inv.groups?.map((g) => {
      const updated = withAgentRecord(g.sessions, record);
      return updated === g.sessions ? g : Object.freeze({ ...g, sessions: updated });
    });
    this.sessionInventory = Object.freeze({
      ...inv,
      sessions: nextSessions,
      ephemeralAgents,
      ...(nextGroups ? { groups: Object.freeze(nextGroups) } : {}),
    });
    this.identitySessionSwitcher?.setInventory(this.sessionInventory);
    this.syncStandaloneAgentsState(this.sessionInventory);
    this.agentsMenu?.sync();
    this.syncAgentsTile();
  }

  /** A quick shell was kept, closed or moved: the list must come from a read after that. */
  quickShellsChanged(): void {
    if (this.closed) return;
    this.quickShellFence = nextInventoryReadOrder();
    void this.loadSessionInventory(true);
  }

  private quickShellAgents(): readonly EphemeralAgent[] {
    if (!this.quickShellState.available) return [];
    return withListedScopes(this.sessionInventory?.ephemeralAgents ?? [], this.quickShellState.listedShell);
  }

  private openQuickShell(agent: EphemeralAgent, keep = false, confirmedMove = false): void {
    this.standaloneAgentTracker.markViewed(agent.agent.handle ?? agent.draftScope);
    const movesFrom = confirmedMove && !agent.scopeUnknown && agent.workspaceScope ? agent.workspaceScope : undefined;
    this.onQuickShellCb?.({ draftScope: agent.draftScope, keep, ...(movesFrom ? { movesFrom } : {}) });
  }

  private syncStandaloneAgentsState({ sessions }: SessionSwitcherInventory): void {
    if (this.closed || this.options.workspaceCell) return;
    const prefs = readAgentPreferences(window.localStorage);
    const currentScope = this.pinnedAliasScope() ?? this.sessionDraftScope ?? null;
    const viewed = new Set<string>();
    const shownScope = this.quickShellState.shownScope;
    if (isWindowFocusedForViewed(document)) {
      if (currentScope) viewed.add(currentScope);
      if (shownScope) viewed.add(shownScope);
    }
    const nowMs = Date.now();
    const obs = this.standaloneAgentTracker.observe<AgentTerminal>([...sessions, ...this.quickShellAgents()], prefs, viewed, nowMs);
    this.standaloneAttentionCount = obs.attentionSessions.length;
    if (this.nextAttnToolbarBtn) {
      const otherWaiting = obs.attentionSessions.filter((s) => s.draftScope !== currentScope && s.draftScope !== shownScope);
      this.nextAttnToolbarBtn.hidden = otherWaiting.length === 0;
      if (!this.nextAttnToolbarBtn.hidden) {
        this.nextAttnToolbarBtn.textContent = `${otherWaiting.length} waiting`;
      } else if (this.nextAttnToolbarBtn.textContent !== "") {
        this.nextAttnToolbarBtn.textContent = "";
      }
    }
    const currentSession = currentScope ? sessions.find((s) => s.draftScope === currentScope) : undefined;
    if (currentSession) {
      const finished = this.standaloneAgentTracker.isFinished(currentSession.agent?.handle ?? currentSession.draftScope);
      this.setAgentBadge(buildPaneAgentBadge(currentSession, prefs, finished, nowMs), currentSession);
    } else {
      this.setAgentBadge(undefined, undefined);
    }
    this.renderSessionTag();
    maybeDispatchAgentNotifications(obs, {
      prefs,
      doc: document,
      win: window,
      onActivate: (session) => {
        if (isEphemeralAgent(session)) this.openQuickShell(session);
        else if (session.draftScope !== currentScope) void this.selectSession(session);
      },
    });
  }

  // An open Quick Shell keeps the focus while the terminal changes, and the last
  // jump may have put it there. What the operator types next is for the agent of
  // this jump.
  private focusTerminalAfterJump(): void {
    if (this.coarsePointerQuery?.matches !== true) this.focusTerminalPreservingKeyboard();
  }

  private async jumpToNextAttentionStandalone(): Promise<void> {
    if (this.closed || !this.options.sessionSwitch) return;
    if (this.sessionInventoryFetchedAtMs === 0) {
      await this.loadSessionInventory(true);
      if (this.closed || !this.options.sessionSwitch) return;
    }
    const terminals: readonly AgentTerminal[] = [...(this.sessionInventory?.sessions ?? []), ...this.quickShellAgents()];
    const prefs = readAgentPreferences(window.localStorage);
    const ordered = orderedAttentionSessions(terminals, prefs, Date.now());
    const sessionScope = this.options.sessionSwitch.currentDraftScope() ?? this.sessionDraftScope ?? undefined;
    const inQuickShell = Boolean(document.activeElement?.closest(".persea-quick-shell"));
    const currentScope = (inQuickShell ? this.quickShellState.shownScope : undefined) ?? sessionScope;
    const target = pickNextAttentionSession(ordered, currentScope, this.standaloneLastAttentionJump);
    if (!target) return;
    const previousJump = this.standaloneLastAttentionJump;
    this.standaloneLastAttentionJump = { from: sessionScope, to: target.draftScope };
    this.standaloneAgentTracker.markViewed(target.agent?.handle ?? target.draftScope);
    if (isEphemeralAgent(target)) {
      this.openQuickShell(target);
      return;
    }
    if (target.draftScope === sessionScope) {
      this.setIdentityDetails(false);
      this.focusTerminalAfterJump();
      this.showToast("This terminal's agent needs attention", 1_800);
      return;
    }
    if (target.unified === undefined || target.unified.state === "open" || target.unified.state === "adoptable") {
      await this.selectSession(target);
      if (this.closed) return;
      if (this.options.sessionSwitch?.currentDraftScope() !== target.draftScope) {
        // Refused, for example during a reconnect: the next click tries it again.
        this.standaloneLastAttentionJump = previousJump;
        return;
      }
      this.focusTerminalAfterJump();
    } else {
      this.showToast(`${target.name} is open in another window`, 2_200);
    }
  }

  private volatileComposerContentKind(): "none" | "attachments" | "text" | "both" {
    if (this.closed) return "none";
    return this.composer?.volatileContentKind() ?? "none";
  }

  volatileComposerContentToken(): string {
    if (this.closed) return "";
    return this.composer?.volatileContentToken() ?? "";
  }

  confirmDiscardVolatileComposer(action: "switch" | "leave", targetLabel?: string): Promise<boolean> {
    if (this.closed) return Promise.resolve(false);
    const kind = this.volatileComposerContentKind();
    if (kind === "none") return Promise.resolve(true);
    if (this.volatileConfirmDialog) return Promise.resolve(false);

    const suffix = action === "switch"
      ? (targetLabel ? `switch to ${targetLabel}` : "switch sessions")
      : (targetLabel ? `leave for ${targetLabel}` : "leave this terminal");
    const description = kind === "both"
      ? `Composer has staged attachments and unsaved text (held in this tab only) that will be lost if you ${suffix}.`
      : kind === "attachments"
        ? `Composer has staged attachments that will be lost if you ${suffix}.`
        : `Composer has unsaved text held in this tab only that will be lost if you ${suffix}.`;

    const dialog = document.createElement("dialog");
    dialog.className = "persea-unified-confirm-dialog";
    const idPrefix = `persea-volatile-confirm-${(toolbarSerial += 1)}`;
    const titleId = `${idPrefix}-title`;
    const bodyId = `${idPrefix}-body`;
    dialog.setAttribute("aria-labelledby", titleId);
    dialog.setAttribute("aria-describedby", bodyId);

    const heading = document.createElement("h2");
    heading.id = titleId;
    heading.className = "persea-unified-confirm-dialog__title";
    heading.textContent = "Discard unsaved Composer content?";

    const body = document.createElement("p");
    body.id = bodyId;
    body.className = "persea-unified-confirm-dialog__body";
    body.textContent = description;

    const form = document.createElement("form");
    form.method = "dialog";
    form.className = "persea-unified-confirm-dialog__actions";

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "submit";
    cancelBtn.value = "cancel";
    cancelBtn.className = "persea-unified-confirm-dialog__btn persea-unified-confirm-dialog__btn--cancel";
    cancelBtn.textContent = "Keep draft";
    cancelBtn.autofocus = true;

    const discardBtn = document.createElement("button");
    discardBtn.type = "submit";
    discardBtn.value = "discard";
    discardBtn.className = "persea-unified-confirm-dialog__btn persea-unified-confirm-dialog__btn--discard";
    discardBtn.textContent = action === "switch" ? "Discard & switch" : "Discard & leave";

    form.append(cancelBtn, discardBtn);
    dialog.append(heading, body, form);
    this.shell.append(dialog);
    this.volatileConfirmDialog = dialog;

    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (confirmed: boolean): void => {
        if (settled) return;
        settled = true;
        if (this.volatileConfirmDialog === dialog) this.volatileConfirmDialog = undefined;
        dialog.returnValue = "";
        dialog.remove();
        resolve(confirmed);
      };
      dialog.addEventListener("close", () => {
        finish(dialog.returnValue === "discard");
      }, { once: true });
      form.addEventListener("submit", (ev) => {
        if (typeof dialog.showModal !== "function") {
          ev.preventDefault();
          const submitter = (ev as SubmitEvent).submitter;
          const value = submitter instanceof HTMLButtonElement ? submitter.value : "";
          finish(value === "discard");
        }
      });
      if (typeof dialog.showModal === "function") {
        try {
          dialog.showModal();
          cancelBtn.focus({ preventScroll: true });
        } catch {
          dialog.setAttribute("open", "");
          cancelBtn.focus({ preventScroll: true });
        }
      } else {
        dialog.setAttribute("open", "");
      }
    });
  }

  private guardStandaloneNavigation(label: string | undefined, proceed: () => void): void {
    if (this.closed) return;
    if (this.volatileComposerContentKind() === "none") {
      proceed();
      return;
    }
    void this.confirmDiscardVolatileComposer("leave", label).then((confirmed) => {
      if (confirmed && !this.closed) proceed();
    });
  }

  private openAllAgentsPage(query?: string): void {
    this.navigateStandaloneUrl(query ? `/#section=agents&query=${encodeURIComponent(query)}` : "/#section=agents", "Agents");
  }

  openAgentSettings(): void {
    this.navigateStandaloneUrl("/#section=settings&panel=agent-commands", "Settings");
  }

  private navigateStandaloneUrl(url: string, label?: string): void {
    this.guardStandaloneNavigation(label, () => { window.location.assign(url); });
  }

  private async selectSession(session: DashboardSession): Promise<void> {
    if (this.closed || !this.options.sessionSwitch) return;
    const currentScope = this.options.sessionSwitch.currentDraftScope();
    if (currentScope !== null && session.draftScope === currentScope) return;
    if (this.sessionSwitchPending) {
      this.identitySessionStatus.textContent = "Switching…";
      return;
    }
    let approvedVolatileToken = "";
    const initialToken = this.volatileComposerContentToken();
    if (initialToken !== "") {
      const confirmed = await this.confirmDiscardVolatileComposer("switch", session.name);
      if (!confirmed || this.closed || this.sessionSwitchPending) return;
      approvedVolatileToken = initialToken;
    }
    this.sessionSwitchPending = true;
    this.identitySessionStatus.textContent = `Switching to ${session.name}…`;
    this.renderSheetState();
    try {
      const result = await this.options.sessionSwitch.select(session, approvedVolatileToken);
      if (this.closed) return;
      if (!result.ok) {
        this.identitySessionStatus.textContent = result.message;
        return;
      }
      this.sessionInventoryFetchedAtMs = 0;
      this.identitySessionSwitcher?.render();
      if (this.sessionInventory) this.syncStandaloneAgentsState(this.sessionInventory);
      this.agentsMenu?.sync();
      if (this.agentsMenu?.isOpen()) void this.agentsMenu.refresh(true);
      else void this.loadSessionInventory(true);
      this.setIdentityDetails(false);
    } finally {
      this.sessionSwitchPending = false;
      this.renderSheetState();
    }
  }

  // Exactly one control opens the sheet, and which one depends on the pointer
  // Open/close changes disclosure ownership. It advances the interaction
  // generation and clears Ctrl before changing visibility, so neither a
  // hidden modifier nor a captured release from the prior sheet state can
  // cross the transition. No focus call or blur is manufactured here.
  private setSheet(open: boolean, coordinated = false): void {
    if (this.closed || this.sheetOpen === open) return;
    this.advanceKeyInteractionGeneration();
    if (open) this.keysPanel.setOpen(false);
    if (open && !coordinated) this.claimPopover("sheet");
    this.sheetOpen = open;
    // On a phone a drawer covers the whole page, so the sheet and a drawer are
    // never on screen together and the sheet stays inside its pane.
    if (!open) hideHeaderMenu(this.sheet);
    else if (workspacePosture(stablePostureEnvironment(window)) === "phone") this.sheet.hidden = false;
    else showHeaderMenu(this.sheet, { edge: "bottom" });
    this.quickActionsToggle.setAttribute("aria-expanded", open ? "true" : "false");
    this.quickActionsToggle.dataset.open = open ? "true" : "false";
    if (open) {
      this.sheetStatus.textContent = "";
      this.syncScrollbackControl();
      this.renderSheetState();
    }
    if (!open) {
      if (this.popoverOwner === "sheet") this.popoverOwner = "none";
      this.restoreFrozenSelection();
    }
  }

  // Every tile that can be unavailable renders why, on the tile.
  private renderSheetState(): void {
    if (this.closed) return;
    const setAvailability = (button: HTMLButtonElement, reason: string, disable = reason !== ""): void => {
      const available = !disable;
      button.disabled = disable;
      button.setAttribute("aria-disabled", available ? "false" : "true");
      const label = button.getAttribute("aria-label") ?? "";
      button.title = reason === "" ? label : `${label} \u2014 ${reason}`;
      const reasonNode = button.querySelector<HTMLElement>(".persea-unified-sheet__reason");
      if (reasonNode) reasonNode.textContent = reason;
    };
    setAvailability(this.sheetImageTile, this.composer?.canAttachImages ? "" : "Files unavailable for this session");
    const keyboardVisible = this.pageTextEntryFocused() || this.keyboardOpen;
    setAvailability(this.sheetHideKeyboardTile, keyboardVisible ? "" : "Keyboard is closed");
    this.sheetHideKeyboardTile.hidden = !keyboardVisible;
    const selection = this.contextualSelectionText();
    const linkOpts = this.linkResolveOptions();
    const selectedLink = this.resolveContextualSelectedLink(linkOpts, selection);
    const linkUnavailableReason = hasFileLinkDestination(linkOpts) ? "Select a single HTTP(S) URL or file path" : "Select a single HTTP(S) URL";
    setAvailability(this.sheetOpenLinkTile, selectedLink ? "" : linkUnavailableReason);
    this.sheetOpenLinkTile.hidden = !selectedLink;
    if (selectedLink) {
      const labelNode = this.sheetOpenLinkTile.querySelector<HTMLElement>(".persea-unified-sheet__label");
      if (labelNode) labelNode.textContent = selectedLink.kind === "file" ? "Preview file" : "Open link";
      this.sheetOpenLinkTile.title = selectedLink.kind === "file"
        ? `Preview ${selectedLink.raw} in new tab`
        : `Open ${selectedLink.raw} in new tab`;
    }
  }

  // The state that makes an explicit Fit unavailable, for the tile's reason.
  private fitUnavailableReason(): string {
    if (this.closed) return "the page is closed";
    if (this.options.capabilityMode !== "control") return "observing";
    if (this.prepared === undefined || !this.committed) return "connecting";
    if (this.replaying) return "replaying";
    if (!this.controlGranted) return "control is pending";
    if (this.fitPending) return "a fit is pending";
    if (!(this.committedColumns > 0 && this.committedRows > 0)) return "geometry is unknown";
    if (this.softwareKeyboardGuardActive()) return "the keyboard is open";
    return "";
  }

  // --- Shared Clipboard and terminal paste ----------------------------------
  //
  // Everything below is either presentation of the ONE document-global
  // snapshot or a terminal effect on THIS page. No path here consults a
  // global "active terminal", a focused element, or a sibling controller:
  // the row the operator tapped belongs to this page, so the bytes go to this
  // page's pane and to no other.

  /**
   * Keyboard-preserving tap activation for anything inside the scrollable
   * sheet — tiles and snippet rows alike. The pointerdown is cancelled so
   * focus never moves (an open keyboard stays open), the action fires on the
   * tap's pointerup so a scroll fires nothing, and the terminal's focus is
   * restored ONLY when a text entry of this page held it.
   */
  private bindSheetTap(button: HTMLButtonElement, activate: (event: Event) => void | boolean): void {
    let restore = false;
    this.cleanupListeners.push(bindTapActivation(
      button,
      (event) => {
        if (button.disabled) return;
        restore = this.pageTextEntryFocused();
        if (activate(event) === false) restore = false;
      },
      () => { if (restore && !this.selectMode) this.focusTerminalPreservingKeyboard(); restore = false; },
      () => !this.closed,
      () => this.keyInteractionGeneration,
    ));
  }

  private bindSheetExplainedTap(
    button: HTMLButtonElement,
    topic: UnifiedExplainerTopic,
    activate: (event: Event) => void | boolean,
  ): void {
    let restore = false;
    this.cleanupListeners.push(bindExplainedTapActivation(
      button,
      (event) => {
        if (button.disabled) return false;
        restore = this.pageTextEntryFocused();
        if (activate(event) === false) { restore = false; return false; }
      },
      () => { restore = false; this.openExplainer(topic, button); },
      () => { if (restore && !this.selectMode) this.focusTerminalPreservingKeyboard(); restore = false; },
      () => !this.closed && !button.disabled,
      () => this.keyInteractionGeneration,
    ));
  }

  private openClipboard(): void {
    if (this.closed) return;
    // Only a completed terminal Send resumes existing text input on a phone.
    // Other dialog exits return to their opener without raising a keyboard.
    this.clipboardRestoreTerminalFocus = this.pageTextEntryFocused() || this.coarsePointerQuery?.matches !== true;
    this.setSheet(false); this.keysPanel.setOpen(false);
    if (!this.clipboardPanel) { this.showToast("Shared clipboard unavailable"); return; }
    this.clipboardPanel.open(this.pasteSlotButton);
  }

  private installImageDrop(): void {
    let dragDepth = 0;
    const hasFiles = (event: DragEvent): boolean =>
      Boolean(this.composer?.canAttachImages && event.dataTransfer && Array.from(event.dataTransfer.types).includes("Files"));
    const clearDrop = (): void => { dragDepth = 0; delete this.shell.dataset.imageDrop; };
    const onDragEnter = (event: DragEvent): void => {
      if (this.closed || !hasFiles(event)) return;
      event.preventDefault();
      dragDepth += 1;
      this.shell.dataset.imageDrop = "active";
    };
    const onDragOver = (event: DragEvent): void => {
      if (this.closed || !hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      this.shell.dataset.imageDrop = "active";
    };
    const onDragLeave = (event: DragEvent): void => {
      if (!this.shell.dataset.imageDrop) return;
      void event;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) delete this.shell.dataset.imageDrop;
    };
    const onDrop = (event: DragEvent): void => {
      clearDrop();
      if (!event.isTrusted || this.closed || !this.composer?.canAttachImages) return;
      const rawItems = Array.from(event.dataTransfer?.items ?? []);
      let skippedDirectories = 0;
      const files: File[] = [];
      if (rawItems.length > 0) {
        for (const item of rawItems) {
          if (item.kind !== "file") continue;
          const entry = (item as DataTransferItem & { webkitGetAsEntry?: () => { isDirectory?: boolean } | null }).webkitGetAsEntry?.();
          if (entry?.isDirectory) {
            skippedDirectories += 1;
            continue;
          }
          const file = item.getAsFile();
          if (file) files.push(file);
        }
      } else {
        files.push(...Array.from(event.dataTransfer?.files ?? []));
      }
      if (!files.length && skippedDirectories === 0) return;
      event.preventDefault();
      if (!files.length && skippedDirectories > 0) {
        this.showToast("Folders cannot be uploaded — archive them first");
        return;
      }
      let accepted = 0;
      for (const file of files) {
        if (this.composer.addClipboardImage(file)) accepted++;
      }
      const skippedOverCap = files.length - accepted;
      const notes: string[] = [];
      if (skippedDirectories > 0) {
        notes.push(`${skippedDirectories} folder${skippedDirectories === 1 ? "" : "s"} skipped`);
      }
      if (skippedOverCap > 0) {
        notes.push(`${skippedOverCap} skipped (8 file limit)`);
      }
      if (accepted > 0) {
        const lead = accepted === 1 ? "File added to the composer for review" : `${accepted} files added to the composer for review`;
        this.showToast(notes.length > 0 ? `${lead} (${notes.join(", ")})` : lead);
      } else if (skippedOverCap > 0) {
        this.showToast("8 files is the limit for one insertion");
      }
    };
    this.shell.addEventListener("dragenter", onDragEnter);
    this.shell.addEventListener("dragover", onDragOver);
    this.shell.addEventListener("dragleave", onDragLeave);
    this.shell.addEventListener("drop", onDrop);
    this.cleanupListeners.push(
      () => this.shell.removeEventListener("dragenter", onDragEnter),
      () => this.shell.removeEventListener("dragover", onDragOver),
      () => this.shell.removeEventListener("dragleave", onDragLeave),
      () => this.shell.removeEventListener("drop", onDrop),
    );
  }

  private installNativeCopySharing(): void {
    const onCopy = (event: ClipboardEvent): void => {
      if (!event.isTrusted || event.defaultPrevented || this.closed || !this.presented) return;
      // The selection stands behind the preview, whose copies stay on this device.
      if (this.formattedPreview) return;
      const target = event.target;
      const isDocumentRootTarget = target === null || target === document || target === document.body || target === document.documentElement;
      const targetInShell = target instanceof Node && this.shell.contains(target);
      // Strict single-pane ownership: if the copy target belongs to another
      // workspace pane, drawer, or dialog outside this pane's shell, ignore it
      // completely even if this pane still holds a frozen DOM range or selection.
      if (!targetInShell && !isDocumentRootTarget) return;

      let text = "";
      let richHtml: string | undefined;
      let terminalOwnedCopy = false;
      const isHelperTextarea = target instanceof HTMLTextAreaElement && this.host.contains(target);
      const targetIsNonTerminalEditable = !isHelperTextarea && (
        target instanceof HTMLInputElement
        || target instanceof HTMLTextAreaElement
        || (target instanceof HTMLElement && target.isContentEditable)
      );

      if (targetIsNonTerminalEditable) {
        if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
          const start = target.selectionStart ?? 0;
          const end = target.selectionEnd ?? 0;
          if (end > start) text = target.value.slice(start, end);
        } else {
          const selection = document.getSelection();
          if (selection && !selection.isCollapsed) text = selection.toString();
        }
      } else if (isHelperTextarea) {
        // Xterm mirrors live selections into its helper textarea on Linux/X11 and
        // some browsers; recognize both populated and empty helper textareas as
        // terminal-owned copies while preserving exact helper substrings.
        const helperSel = target.value.slice(target.selectionStart, target.selectionEnd);
        const liveRaw = this.terminal.getSelection();
        if (helperSel) {
          if (helperSel === liveRaw) {
            const rich = extractLiveSelectionRichCopy(this.terminal, this.renderedFontSize());
            text = rich?.plain ?? unwrapHardWrappedLinkSelection(liveRaw) ?? helperSel;
            richHtml = rich?.html;
          } else {
            text = helperSel;
          }
          terminalOwnedCopy = true;
        } else if (this.terminal.hasSelection()) {
          const rich = extractLiveSelectionRichCopy(this.terminal, this.renderedFontSize());
          text = rich?.plain ?? unwrapHardWrappedLinkSelection(liveRaw) ?? liveRaw;
          richHtml = rich?.html;
          terminalOwnedCopy = text.length > 0;
        }
      } else if (this.readerSplit.open && target instanceof Node && this.readerSplit.panel.contains(target) && this.readerSplit.hasSelection()) {
        const rich = this.readerSplit.extractSelectionRichCopy();
        if (rich) {
          text = rich.plain;
          richHtml = rich.html;
          terminalOwnedCopy = true;
        }
      } else {
        const selection = document.getSelection();
        const domSelectionEmpty = !selection || selection.isCollapsed;
        const frozenOwnsSelection = this.selectMode
          && Boolean(
            selection?.anchorNode
            && selection.focusNode
            && this.selectBody.contains(selection.anchorNode)
            && this.selectBody.contains(selection.focusNode),
          );
        if (frozenOwnsSelection && (targetInShell || (!this.workspaceCellMode && isDocumentRootTarget))) {
          const rich = this.frozenSelectionRichCopy();
          const raw = selection!.toString();
          text = rich?.plain ?? unwrapHardWrappedLinkSelection(raw) ?? raw;
          richHtml = rich?.html;
          terminalOwnedCopy = text.length > 0;
        } else if (
          this.terminal.hasSelection()
          && (
            (target instanceof Node && (this.host.contains(target) || (targetInShell && domSelectionEmpty)))
            || (!this.workspaceCellMode && domSelectionEmpty && isDocumentRootTarget)
          )
        ) {
          const rich = extractLiveSelectionRichCopy(this.terminal, this.renderedFontSize());
          const raw = this.terminal.getSelection();
          text = rich?.plain ?? unwrapHardWrappedLinkSelection(raw) ?? raw;
          richHtml = rich?.html;
          terminalOwnedCopy = text.length > 0;
        }
      }
      // Populate rich text (text/html + text/plain) on terminal copies so pasting
      // into rich-text apps preserves terminal colors, font, and text styling.
      if (text && terminalOwnedCopy && event.clipboardData) {
        event.clipboardData.setData("text/plain", text);
        if (richHtml) event.clipboardData.setData("text/html", richHtml);
        event.preventDefault();
        // Device-local copy is complete synchronously at t = 0 ms: acknowledge
        // any matching OSC handoff and confirm immediately without waiting for
        // the background shared-clipboard sync.
        const normalized = text.replace(/\r\n?/g, "\n");
        this.options.snippets?.acknowledgeClipboard(normalized);
        const toastImmediately = !this.options.snippets
          || (this.options.snippets.snapshot().status !== "unavailable" && isStorableSnippetBody(normalized));
        this.showPasteSlotCopied(!toastImmediately);
        if (toastImmediately) {
          this.showToast("Copied", 1_200);
        }
      }
      // A normal Ctrl+C without a selection remains the terminal's interrupt.
      // Only an actual browser Copy of selected text creates a shared item.
      if (text && this.options.snippets) void this.shareCopiedText(text, terminalOwnedCopy ? true : undefined);
    };
    document.addEventListener("copy", onCopy);
    this.cleanupListeners.push(() => document.removeEventListener("copy", onCopy));
  }

  private copyViaSynchronousFallback(body: string): boolean {
    if (typeof document.execCommand !== "function" || !document.body) return false;
    const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const ta = document.createElement("textarea");
    ta.value = body;
    ta.setAttribute("readonly", "");
    ta.setAttribute("aria-hidden", "true");
    ta.className = "persea-sr-only";
    document.body.append(ta);
    let ok = false;
    try {
      ta.select();
      ta.setSelectionRange(0, body.length);
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    } finally {
      ta.remove();
      if (prevFocus && prevFocus.isConnected) {
        try { prevFocus.focus({ preventScroll: true }); } catch { /* ignore */ }
      }
    }
    return ok;
  }

  private frozenSelectionRichCopy(): Readonly<{ plain: string; html: string }> | undefined {
    if (!this.selectMode || !this.selectSnapshot) return undefined;
    const theme = (this.terminal.options.theme ?? {}) as Readonly<Record<string, string | undefined>>;
    const range = this.selectSelectionRange;
    if (range) {
      return extractFrozenRangeRichCopy(this.selectSnapshot, range.first, range.second, theme);
    }
    const selection = window.getSelection();
    if (selection && selection.rangeCount === 1 && !selection.isCollapsed) {
      const domRange = selection.getRangeAt(0);
      const start = this.frozenPoint(domRange.startContainer, domRange.startOffset);
      const end = this.frozenPoint(domRange.endContainer, domRange.endOffset);
      if (start !== undefined && end !== undefined) {
        return extractFrozenRangeRichCopy(this.selectSnapshot, start, end, theme);
      }
    }
    return undefined;
  }

  private async shareCopiedText(text: string, local?: boolean): Promise<SnippetOutcome> {
    const body = text.replace(/\r\n?/g, "\n");
    const service = this.options.snippets;
    if (!service || service.snapshot().status === "unavailable") {
      this.showToast(local ? CLIPS_UNAVAILABLE_COPY_TEXT : "Shared clipboard unavailable");
      return "unavailable";
    }
    const bodyClass = classifySnippetBody(body);
    if (bodyClass !== "ok") {
      if (bodyClass === "too_large") {
        this.showToast(local ? CLIPS_TOO_LARGE_COPY_TEXT : `This copy is over the ${SNIPPET_BODY_MAX_LABEL} shared clipboard limit`);
        return "too_large";
      }
      this.showToast(local ? CLIPS_UNSUPPORTED_COPY_TEXT : "This copy contains unsupported characters for the shared clipboard.");
      return "refused";
    }
    let outcome: SnippetOutcome;
    try { outcome = await service.createClip(body); } catch { outcome = "unreachable"; }
    if (this.closed) return outcome;
    // Background shared-clipboard sync stays silent on success when local copy
    // already succeeded at t = 0 ms, avoiding a delayed secondary toast. Surface
    // a notice only when shared storage refused/failed or local copy failed.
    if (outcome === "ok") {
      if (local === false) this.showToast("Saved to shared clipboard");
    } else {
      this.showToast(local ? "Copied to this device; " + SNIPPET_REFUSALS[outcome].charAt(0).toLowerCase() + SNIPPET_REFUSALS[outcome].slice(1) : SNIPPET_REFUSALS[outcome]);
    }
    return outcome;
  }

  /** Local copying settles independently of the shared storage request. */
  private async copyToClips(text: string, html?: string): Promise<CopyToClipsResult> {
    const body = text.replace(/\r\n?/g, "\n");
    if (!body) { this.showToast("Nothing to copy"); return { local: false, store: "not-attempted" }; }
    let copied = false;
    if (html && typeof ClipboardItem === "function" && typeof navigator.clipboard?.write === "function") {
      try {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/plain": new Blob([body], { type: "text/plain" }),
            "text/html": new Blob([html], { type: "text/html" }),
          }),
        ]);
        copied = true;
        this.options.snippets?.acknowledgeClipboard(body);
      } catch {
        // Fall back to plain-text clipboard write when rich ClipboardItem is blocked or unsupported.
      }
    }
    if (!copied && typeof navigator.clipboard?.writeText === "function") {
      try {
        await navigator.clipboard.writeText(body);
        copied = true;
        this.options.snippets?.acknowledgeClipboard(body);
      } catch {
        // Fall through to synchronous fallback below when async API is denied.
      }
    }
    if (!copied && typeof navigator.clipboard?.writeText !== "function") {
      copied = this.copyViaSynchronousFallback(body);
      if (copied) this.options.snippets?.acknowledgeClipboard(body);
    }
    if (!this.options.snippets || this.options.snippets.snapshot().status === "unavailable") {
      this.showToast(copied ? CLIPS_UNAVAILABLE_COPY_TEXT : "Copy unavailable");
      return { local: copied, store: "not-attempted" };
    }
    const bodyClass = classifySnippetBody(body);
    if (bodyClass !== "ok") {
      if (bodyClass === "too_large") {
        this.showToast(copied ? CLIPS_TOO_LARGE_COPY_TEXT : `This text is over the ${SNIPPET_BODY_MAX_LABEL} shared clipboard limit`);
        return { local: copied, store: "too-large" };
      }
      this.showToast(copied ? CLIPS_UNSUPPORTED_COPY_TEXT : "This text contains unsupported characters for the shared clipboard");
      return { local: copied, store: "too-large" };
    }
    if (copied) this.showToast("Copied", 1_200);
    void this.shareCopiedText(body, copied);
    return { local: copied, store: "pending" };
  }

  private renderedLetterSpacing(cellWidth = this.cellWidthPixels): string {
    const rowsEl = this.terminal.element?.querySelector<HTMLElement>(".xterm-rows");
    if (!rowsEl) return "normal";
    let spacing = getComputedStyle(rowsEl).letterSpacing || "normal";
    const configured = this.terminal.options.letterSpacing ?? 0;
    if (cellWidth > 0 && hasPoisonedDomLetterSpacing(spacing, cellWidth, configured)) {
      this.needsRendererRefresh = true;
      this.refreshPresentedRendererIfNeeded();
      spacing = getComputedStyle(rowsEl).letterSpacing || "normal";
      if (hasPoisonedDomLetterSpacing(spacing, cellWidth, configured)) {
        return configured === 0 ? "normal" : `${configured}px`;
      }
    }
    return spacing;
  }

  private bufferCellAtClientPoint(
    clientX: number,
    clientY: number,
    clamp: boolean,
    columnRounding: "boundary" | "cell" = "boundary",
  ): Readonly<{ row: number; column: number }> | undefined {
    const screen = this.renderedScreen();
    const screenBounds = screen?.getBoundingClientRect();
    const viewportBounds = this.viewport.getBoundingClientRect();
    const zoom = this.localZoomFactor();
    const cellHeight = this.cellHeightPixels || this.measureCellHeight() || 0;
    const cellWidth = screenBounds && this.terminal.cols > 0
      ? (screenBounds.width / zoom) / this.terminal.cols
      : this.cellWidthPixels;
    if (!screenBounds || !(cellHeight > 0) || !(cellWidth > 0)) return undefined;
    const buffer = this.terminal.buffer.active;
    const historyRows = buffer.type === "normal" ? this.syncedBaseY : 0;
    const totalRows = historyRows + this.terminal.rows;
    if (totalRows <= 0) return undefined;
    const originY = viewportBounds.top + this.viewport.clientTop * zoom;
    const contentY = (clientY - originY) / zoom + this.viewport.scrollTop - this.rowZeroY;
    const localX = (clientX - screenBounds.left) / zoom;
    const rawRow = Math.floor(contentY / cellHeight);
    const rawCol = Math.floor(localX / cellWidth);
    if (!clamp) {
      if (clientX < screenBounds.left || clientX > screenBounds.right) return undefined;
      if (clientY < viewportBounds.top || clientY > viewportBounds.bottom) return undefined;
      if (rawRow < 0 || rawRow >= totalRows) return undefined;
      return Object.freeze({
        row: rawRow,
        column: Math.max(0, Math.min(this.terminal.cols - 1, rawCol)),
      });
    }
    return Object.freeze({
      row: Math.max(0, Math.min(totalRows - 1, rawRow)),
      column: columnRounding === "cell"
        ? Math.max(0, Math.min(this.terminal.cols - 1, rawCol))
        : Math.max(0, Math.min(this.terminal.cols, Math.round(localX / cellWidth))),
    });
  }

  private frozenCellAtClientPoint(clientX: number, clientY: number): Readonly<{ row: number; column: number }> | undefined {
    return this.bufferCellAtClientPoint(clientX, clientY, false);
  }

  private captureFrozenSnapshot(): FrozenTerminalSnapshot {
    const buffer = this.terminal.buffer.active;
    const lineCount = buffer.type === "alternate" ? Math.min(buffer.length, this.terminal.rows) : buffer.length;
    const theme = (this.terminal.options.theme ?? {}) as Readonly<Record<string, string | undefined>>;
    const exemplar = buffer.getLine(0)?.getCell(0);
    const color = (cell: NonNullable<typeof exemplar>, foreground: boolean): string | undefined => {
      if (foreground ? cell.isFgRGB() : cell.isBgRGB()) return rgbColor(foreground ? cell.getFgColor() : cell.getBgColor());
      if (foreground ? cell.isFgPalette() : cell.isBgPalette()) {
        let index = foreground ? cell.getFgColor() : cell.getBgColor();
        if (foreground && cell.isBold() && index < 8 && this.terminal.options.drawBoldTextInBrightColors !== false) index += 8;
        return paletteColor(index, theme);
      }
      return undefined;
    };
    const lines = [];
    for (let index = 0; index < lineCount; index += 1) {
      const line = buffer.getLine(index);
      const segments: FrozenTerminalSegment[] = [];
      const columnOffsets: number[] = [];
      const columnRanges: Array<Readonly<{ start: number; end: number }>> = [];
      let oscLinks: Array<string | undefined> | undefined;
      let text = "";
      let copyText = "";
      let leadColumns: number[] = [];
      let leadStart = 0;
      let leadInvisible = false;
      for (let column = 0; column < this.terminal.cols; column += 1) {
        columnOffsets[column] = text.length;
        const cell = line?.getCell(column);
        if (!cell) {
          const start = text.length;
          text += " ";
          copyText += " ";
          columnRanges[column] = Object.freeze({ start, end: text.length });
          continue;
        }
        if (cell.getWidth() === 0) {
          const combining = cell.getChars();
          if (combining && leadColumns.length > 0) {
            text += combining;
            copyText += leadInvisible ? " ".repeat(combining.length) : combining;
            const previous = segments.at(-1);
            if (previous) segments[segments.length - 1] = Object.freeze({ text: previous.text + combining, style: previous.style });
            for (const leadColumn of leadColumns) columnRanges[leadColumn] = Object.freeze({ start: leadStart, end: text.length });
          }
          const range = leadColumns.length > 0
            ? Object.freeze({ start: leadStart, end: text.length })
            : Object.freeze({ start: text.length, end: text.length });
          columnRanges[column] = range;
          continue;
        }
        const chars = cell.getChars() || " ";
        let foreground = color(cell, true);
        let background = color(cell, false);
        const inverse = cell.isInverse() !== 0;
        if (inverse) {
          const originalForeground = foreground ?? theme.foreground;
          foreground = background ?? theme.background;
          background = originalForeground;
        }
        const fgKey = cell.isInvisible() ? "" : cellFgStyleKey(cell);
        const style: FrozenTerminalCellStyle = Object.freeze({
          ...(foreground ? { foreground } : {}),
          fgKey,
          ...(background ? { background } : {}),
          ...(cell.isBold() ? { bold: true as const } : {}),
          ...(cell.isDim() ? { dim: true as const } : {}),
          ...(cell.isItalic() ? { italic: true as const } : {}),
          ...(cell.isUnderline() ? { underline: true as const } : {}),
          ...(inverse ? { inverse: true as const } : {}),
          ...(cell.isStrikethrough() ? { strikethrough: true as const } : {}),
          ...(cell.isInvisible() ? { invisible: true as const } : {}),
          ...(cell.isBlink() ? { blink: true as const } : {}),
          ...(cell.isOverline() ? { overline: true as const } : {}),
        });
        const previous = segments.at(-1);
        if (previous && frozenStyleKey(previous.style) === frozenStyleKey(style)) {
          segments[segments.length - 1] = Object.freeze({ text: previous.text + chars, style });
        } else {
          segments.push(Object.freeze({ text: chars, style }));
        }
        leadStart = text.length;
        leadInvisible = style.invisible === true;
        text += chars;
        copyText += style.invisible ? " ".repeat(chars.length) : chars;
        leadColumns = [];
        const width = Math.max(1, cell.getWidth());
        const cellOscUri = this.osc8UriForCell(cell);
        if (cellOscUri !== undefined) {
          if (!oscLinks) oscLinks = new Array<string | undefined>(this.terminal.cols);
          for (let offset = 0; offset < width && column + offset < this.terminal.cols; offset += 1) {
            oscLinks[column + offset] = cellOscUri;
          }
        }
        for (let offset = 0; offset < width && column + offset < this.terminal.cols; offset += 1) {
          leadColumns.push(column + offset);
          columnRanges[column + offset] = Object.freeze({ start: leadStart, end: text.length });
        }
      }
      columnOffsets[this.terminal.cols] = text.length;
      if (typeof Intl.Segmenter === "function") {
        for (const part of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)) {
          const start = part.index;
          const end = start + part.segment.length;
          for (let column = 0; column < columnRanges.length; column += 1) {
            const range = columnRanges[column];
            if (range && range.end > start && range.start < end) columnRanges[column] = Object.freeze({ start, end });
          }
        }
      }
      let wrappedMarginCols = 0;
      const nextWrapped = index + 1 < lineCount && buffer.getLine(index + 1)?.isWrapped === true;
      if (nextWrapped && line) {
        for (let column = this.terminal.cols - 1; column >= 0; column -= 1) {
          const tail = line.getCell(column);
          if (tail && tail.getWidth() === 1 && tail.getChars() === "" && tail.isInvisible() === 0) {
            wrappedMarginCols += 1;
            continue;
          }
          break;
        }
      }
      lines.push(Object.freeze({
        text,
        copyText,
        isWrapped: line?.isWrapped === true,
        ...(wrappedMarginCols > 0 ? { wrappedMarginCols } : {}),
        segments: Object.freeze(segments),
        columnOffsets: Object.freeze(columnOffsets),
        columnRanges: Object.freeze(columnRanges),
        ...(oscLinks ? { oscLinks: Object.freeze(oscLinks) } : {}),
      }));
    }
    return Object.freeze({
      bufferType: buffer.type,
      columns: this.terminal.cols,
      rows: this.terminal.rows,
      baseY: buffer.baseY,
      viewportY: buffer.viewportY,
      fontFamily: this.terminal.options.fontFamily ?? terminalFontStack(this.activeTerminalFont),
      fontSizePixels: this.renderedFontSize(),
      rowHeightPixels: this.cellHeightPixels || this.measureCellHeight() || 17,
      cellWidthPixels: this.cellWidthPixels || undefined,
      letterSpacing: this.renderedLetterSpacing(),
      lines: Object.freeze(lines),
    });
  }

  private renderFrozenSnapshot(snapshot: FrozenTerminalSnapshot): void {
    // Freeze the renderer's actual presentation together with its cells. The
    // live xterm may refit while this overlay is open; selection geometry must
    // continue to describe the captured grid, not a fallback 14px transcript.
    const theme = unifiedTheme(this.activeThemeID);
    this.selectBody.style.setProperty("--persea-terminal-font-family", snapshot.fontFamily);
    this.selectBody.style.setProperty("--persea-terminal-font-size", `${snapshot.fontSizePixels}px`);
    this.selectBody.style.setProperty("--persea-terminal-row-height", `${snapshot.rowHeightPixels}px`);
    this.selectBody.style.setProperty("--persea-terminal-letter-spacing", snapshot.letterSpacing ?? "normal");
    // Placement mirrors the live transcript's exact top origin, width, and
    // end gutter so entering Select preserves pixel position with zero void.
    const padBottom = Math.max(this.gridPadY, this.gridPadY + this.gridFreeHeight);
    this.selectBody.style.setProperty("--persea-select-offset-top", `${this.rowZeroY}px`);
    this.selectBody.style.setProperty("--persea-select-pad-bottom", `${padBottom}px`);
    this.selectBody.style.setProperty("--persea-select-grid-width", this.host.style.width);
    this.selectBody.style.setProperty("--persea-unified-pad-x", `${this.gridPadX}px`);
    const CHUNK_ROWS = 64;
    const typography: CellTypography = {
      fontFamily: snapshot.fontFamily,
      fontSizePx: snapshot.fontSizePixels,
      cellWidthPx: snapshot.cellWidthPixels ?? 0,
    };
    const canvas = document.createElement("div");
    canvas.className = "persea-unified-select__canvas";
    canvas.style.height = `${snapshot.lines.length * snapshot.rowHeightPixels}px`;
    for (let start = 0; start < snapshot.lines.length; start += CHUNK_ROWS) {
      const chunk = document.createElement("div");
      chunk.className = "persea-unified-select__chunk";
      chunk.style.top = `${start * snapshot.rowHeightPixels}px`;
      const end = Math.min(snapshot.lines.length, start + CHUNK_ROWS);
      for (let index = start; index < end; index += 1) {
        const line = snapshot.lines[index]!;
        const row = document.createElement("span");
        row.className = "persea-unified-select__row";
        row.dataset.row = String(index);
        if (line.segments && line.segments.length > 0) {
          let segmentStart = 0;
          // Columns per glyph, keyed by text offset; built only for rows that hold a non-ASCII glyph.
          let columnsByOffset: Map<number, number> | undefined;
          const columnsAt = (offset: number): number => {
            if (!line.columnRanges) return 1;
            if (!columnsByOffset) {
              columnsByOffset = new Map();
              for (const range of line.columnRanges) {
                if (range) columnsByOffset.set(range.start, (columnsByOffset.get(range.start) ?? 0) + 1);
              }
            }
            return columnsByOffset.get(offset) ?? 0;
          };
          for (const segment of line.segments) {
            const cell = document.createElement("span");
            cell.className = "persea-unified-select__cell";
            cell.dataset.style = frozenStyleKey(segment.style);
            const from = segmentStart;
            setCellText(cell, segment.text, segment.style, typography, (offset) => columnsAt(from + offset));
            segmentStart += segment.text.length;
            applyFrozenCellStyle(cell, segment.style, theme.foreground);
            row.append(cell);
          }
        } else {
          row.textContent = line.text;
        }
        chunk.append(row);
      }
      canvas.append(chunk);
    }
    const selectLinks = document.createElement("div");
    selectLinks.className = "persea-unified-select__links";
    selectLinks.setAttribute("aria-hidden", "true");
    canvas.append(selectLinks);
    this.selectLinkLayer = selectLinks;
    this.lastSelectLinkKey = "";
    this.selectBody.replaceChildren(canvas);
  }

  private selectFrozenCell(snapshot: FrozenTerminalSnapshot, cell: Readonly<{ row: number; column: number }>): void {
    const line = snapshot.lines[cell.row];
    if (!line) return;
    const exact = frozenRangeAtColumn(line, cell.column);
    const start = exact?.start ?? line.columnOffsets?.[cell.column] ?? Math.min(line.text.length, cell.column);
    const end = exact?.end ?? line.columnOffsets?.[cell.column + 1] ?? Math.min(line.text.length, start + 1);
    if (start >= end || start >= line.text.length) return;
    this.selectFrozenRange(snapshot, { row: cell.row, offset: start }, { row: cell.row, offset: end });
  }

  private selectFrozenRange(snapshot: FrozenTerminalSnapshot, first: FrozenTerminalPoint, second: FrozenTerminalPoint): void {
    const domPoint = (point: FrozenTerminalPoint): Readonly<{ node: Node; offset: number }> | undefined => {
      const row = this.selectBody.querySelector<HTMLElement>(`.persea-unified-select__row[data-row="${point.row}"]`);
      if (!row) return undefined;
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      let remaining = point.offset;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node as Text;
        if (remaining <= text.data.length) return Object.freeze({ node: text, offset: remaining });
        remaining -= text.data.length;
      }
      // A blank row has no text to point into.
      return Object.freeze({ node: row, offset: 0 });
    };
    const from = domPoint(first);
    const to = domPoint(second);
    const selection = window.getSelection();
    if (!from || !to || !selection) return;
    const range = document.createRange();
    range.setStart(from.node, from.offset);
    range.setEnd(to.node, to.offset);
    this.selectContextGesture = true;
    selection.removeAllRanges();
    selection.addRange(range);
    this.selectSelectionRange = Object.freeze({ first, second });
    this.selectSelectionValue = serializeFrozenRange(snapshot, first, second);
    this.renderContextualSelectionState();
    setTimeout(() => { this.selectContextGesture = false; }, 0);
  }

  // Shows the frozen selection again when a tap on the sheet or the preview
  // took the document selection away but its text was kept.
  private restoreFrozenSelection(): void {
    const range = this.selectSelectionRange;
    if (!this.selectSnapshot || !range || window.getSelection()?.isCollapsed !== true) return;
    this.selectFrozenRange(this.selectSnapshot, range.first, range.second);
  }

  private enterSelectMode(cell?: Readonly<{ row: number; column: number }>): void {
    if (this.closed || this.selectMode || !this.committed || this.replaying) return;
    this.dropVeil();
    if (this.searchOpen) this.closeSearch(false);
    this.clearLinkInteractions();
    const active = document.activeElement instanceof HTMLElement && this.shell.contains(document.activeElement)
      ? document.activeElement
      : undefined;
    this.selectEpoch += 1;
    this.selectCopied = false;
    if (this.selectCopiedTimer !== undefined) clearTimeout(this.selectCopiedTimer);
    this.selectCopiedTimer = undefined;
    this.selectRestoreFocus = active;
    this.selectRestoreKeyboard = this.keyboardOpen && active !== undefined;
    this.selectSnapshot = this.captureFrozenSnapshot();
    this.selectSelectionValue = "";
    this.selectSelectionRange = undefined;
    this.renderFrozenSnapshot(this.selectSnapshot);
    if (active) active.blur();
    this.setSheet(false);
    this.selectMode = true;
    this.viewport.inert = true;
    this.viewport.setAttribute("aria-hidden", "true");
    this.selectOverlay.hidden = false;
    this.selectBody.scrollTop = this.viewport.scrollTop;
    this.selectBody.scrollLeft = this.viewport.scrollLeft;
    if (cell) this.selectFrozenCell(this.selectSnapshot, cell);
    this.renderContextualSelectionState();
    this.renderSheetState();
    this.updateScrollBottomButton();
    this.updateFormulaChip();
  }

  private exitSelectMode(resumeInput = false): void {
    if (!this.selectMode) return;
    this.clearLinkInteractions();
    this.selectLinkLayer = undefined;
    const epoch = this.selectEpoch;
    const savedScrollTop = this.selectBody.scrollTop;
    const selectMaxTop = Math.max(0, this.selectBody.scrollHeight - this.selectBody.clientHeight);
    const wasAtSelectBottom = selectMaxTop <= 2 || savedScrollTop >= selectMaxTop - 2;
    const keepFollowingTail = this.followingTail && wasAtSelectBottom;
    const helper = this.host.querySelector(".xterm-helper-textarea");
    const restore = resumeInput ? this.terminal.textarea
      : this.selectRestoreKeyboard || this.selectRestoreFocus === helper ? this.selectRestoreFocus : undefined;
    this.selectMode = false;
    this.selectSnapshot = undefined;
    this.selectSelectionValue = "";
    this.selectSelectionRange = undefined;
    this.selectRestoreFocus = undefined;
    this.selectRestoreKeyboard = false;
    this.selectOverlay.hidden = true;
    this.selectBody.replaceChildren();
    this.viewport.inert = false;
    this.viewport.removeAttribute("aria-hidden");
    // Preserve vertical scrollback position across Select exit without
    // stranding the live viewport horizontally after wide-line panning.
    const maxTop = Math.max(0, this.viewport.scrollHeight - this.viewport.clientHeight);
    if (keepFollowingTail) {
      const tailTarget = this.terminal.buffer.active.type === "normal" && this.lastLiveTailTop !== undefined
        ? Math.min(maxTop, this.lastLiveTailTop)
        : maxTop;
      this.viewport.scrollTop = tailTarget;
      if (this.terminal.buffer.active.type === "normal") this.followingTail = true;
    } else {
      this.viewport.scrollTop = Math.max(0, Math.min(maxTop, savedScrollTop));
      if (this.terminal.buffer.active.type === "normal") this.followingTail = this.isFollowingTail();
    }
    this.applyCanonicalScroll();
    if (restore?.isConnected && epoch === this.selectEpoch) {
      restore.focus({ preventScroll: true });
      // Selection/copy changes document selection and may make WebKit clear or
      // displace xterm's helper value. Reconcile in the same synchronous
      // focus-return task so a Backspace already held by the operator still
      // finds the sentinel on its next native repeat.
      this.iosBackspace.onXtermOperationComplete();
    }
    this.renderContextualSelectionState();
    if (this.sheetOpen) this.renderSheetState();
    this.updateFormulaChip();
  }

  private frozenPoint(node: Node, offset: number): FrozenTerminalPoint | undefined {
    const element = node instanceof Element ? node : node.parentElement;
    const row = element?.closest<HTMLElement>(".persea-unified-select__row");
    if (!row || !this.selectBody.contains(row)) return undefined;
    const rowIndex = Number(row.dataset.row);
    if (!Number.isSafeInteger(rowIndex)) return undefined;
    const prefix = document.createRange();
    prefix.selectNodeContents(row);
    try {
      prefix.setEnd(node, offset);
    } catch {
      return undefined;
    }
    const textOffset = prefix.toString().length;
    return Object.freeze({ row: rowIndex, offset: textOffset });
  }

  private refreshFrozenSelection(): void {
    if (!this.selectMode || !this.selectSnapshot) return;
    const selection = window.getSelection();
    let value = "";
    let nextRange: Readonly<{ first: FrozenTerminalPoint; second: FrozenTerminalPoint }> | undefined;
    if (selection && selection.rangeCount === 1 && !selection.isCollapsed) {
      const range = selection.getRangeAt(0);
      const start = this.frozenPoint(range.startContainer, range.startOffset);
      const end = this.frozenPoint(range.endContainer, range.endOffset);
      if (start !== undefined && end !== undefined) {
        value = serializeFrozenRange(this.selectSnapshot, start, end);
        nextRange = Object.freeze({ first: start, second: end });
      }
    }
    // The sheet and the preview act on the selection, so it outlives losing its
    // highlight to a tap or to the dialog; closing them brings that back.
    const inUse = this.selectContextGesture || this.sheetOpen || this.formattedPreview !== undefined;
    if (value === "" && inUse && this.selectSelectionValue !== "") return;
    const changed = value !== this.selectSelectionValue;
    this.selectSelectionValue = value;
    this.selectSelectionRange = value === "" ? undefined : nextRange;
    if (changed) {
      this.selectCopyAttempt += 1;
    }
    this.renderContextualSelectionState();
    if (this.sheetOpen) this.renderSheetState();
  }

  // Select is a toggle: the second tap always leaves the frozen overlay, with
  // or without a selection. Copying is the Paste slot's job while selected.
  private activateContextualSelection(): void {
    if (this.selectMode) this.exitSelectMode();
    else this.enterSelectMode();
  }

  // The text a Copy on the Paste slot would take: the frozen selection while
  // selecting, otherwise xterm's own mouse selection.
  private contextualSelectionText(): string {
    if (this.selectMode) return this.selectSelectionValue;
    return this.terminal.hasSelection() ? this.terminal.getSelection() : "";
  }

  // What stands left of that selection on its first row.
  private contextualSelectionLead(): string {
    if (!this.selectMode) return liveSelectionLead(this.terminal);
    const first = this.selectSelectionRange?.first;
    return first ? this.selectSnapshot?.lines[first.row]?.text.slice(0, first.offset) ?? "" : "";
  }

  private previewContextualSelection(): void {
    const text = this.contextualSelectionText();
    if (/\S/.test(text)) this.showFormattedPreview({ text, lead: this.contextualSelectionLead() });
    else this.previewAnswer(this.visibleAnswer());
  }

  private previewVisibleFormulas(): void {
    const answer = this.visibleAnswer();
    this.previewAnswer(answer, this.formulaSearch.visibleLine(answer, this.terminal.cols));
  }

  private previewAnswer({ lines, firstLine }: TerminalAnswer, formulaLine?: number): void {
    this.showFormattedPreview({ text: lines.join("\n"), firstLine, formulaLine });
  }

  /** The answer on screen, as Select or the live terminal shows it. */
  private visibleAnswer(): TerminalAnswer {
    const { left, top, bottom } = this.viewport.getBoundingClientRect();
    const snapshot = this.selectMode ? this.selectSnapshot : undefined;
    if (!snapshot) {
      const rowAt = (y: number): number => this.bufferCellAtClientPoint(left, y, true)?.row ?? 0;
      const buffer = this.terminal.buffer.active;
      const rows = buffer.type === "normal" ? this.historyRows.read(buffer, this.evictionOffset + this.pendingEvictions) : bufferRows(buffer);
      return answerAround(rows, rowAt(top + 1), rowAt(bottom - 1));
    }
    // Select lies over the viewport and has the same origin, but scrolls by itself.
    const rowAt = (y: number): number => Math.max(0, Math.min(snapshot.lines.length - 1,
      Math.floor((this.selectBody.scrollTop + y - this.rowZeroY) / snapshot.rowHeightPixels)));
    return answerAround(snapshotRows(snapshot), rowAt(1), rowAt(this.selectBody.clientHeight - 1));
  }

  // Output and scrolling call this often: it looks at most four times a second.
  private syncFormulaChip(): void {
    if (this.closed || this.formulaChipTimer !== undefined) return;
    this.formulaChipTimer = setTimeout(() => {
      this.formulaChipTimer = undefined;
      this.updateFormulaChip();
    }, 250);
  }

  // Shown while a formula is on screen. It lies over the stage, so it changes no
  // size that Fit or tmux sees.
  private updateFormulaChip(): void {
    // An open preview gives the focus back to the chip when it closes.
    if (this.closed || this.formattedPreview) return;
    const canShow = this.presented && this.committed && !this.replaying && !this.selectMode;
    this.setFormulaChip(canShow && this.formulaSearch.visibleLine(this.visibleAnswer(), this.terminal.cols) !== undefined);
  }

  private setFormulaChip(shown: boolean): void {
    if (this.formulaChip.hidden === !shown) return;
    const hadFocus = document.activeElement === this.formulaChip;
    this.formulaChip.hidden = !shown;
    if (hadFocus) this.focusTerminalPreservingKeyboard();
  }

  // The text is captured here: later output, a lost connection or a new
  // selection does not change an open preview.
  private showFormattedPreview(source: Omit<PreviewSource, "columns">): void {
    if (!/\S/.test(source.text)) {
      this.setSheet(false);
      this.showToast("There is no text on screen to preview");
      return;
    }
    // Closing the preview returns focus to where it is now, and a tile of the
    // sheet that is about to close could not take it.
    if (this.sheet.contains(document.activeElement)) this.quickActionsToggle.focus({ preventScroll: true });
    this.setSheet(false);
    this.formattedPreview = openFormattedPreview({ ...source, columns: this.terminal.cols }, () => {
      this.formattedPreview = undefined;
      this.restoreFrozenSelection();
      this.syncFormulaChip();
    });
  }

  // Style-aware single-link resolution for the Open link sheet action: multi-line
  // selections reuse the rich-copy unwrapper so an explicit underline/color
  // discontinuity vetoes joining across rows just like hover, click, and copy.
  private resolveContextualSelectedLink(
    options = this.linkResolveOptions(),
    raw = this.contextualSelectionText(),
  ): ReturnType<typeof resolveSingleSelectedLink> {
    // This runs on every selection change: a selection far longer than any link
    // or spanning dozens of sparse rows never needs the styled rows built.
    if (!raw || raw.length > MAX_LINK_CHARS * 2) return undefined;
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    // A line break around the link (a triple click takes one) joins nothing.
    if (trimmed.includes("\n")) {
      let newlines = 0;
      for (let i = 0; i < trimmed.length; i += 1) {
        if (trimmed.charCodeAt(i) === 10 && ++newlines > 16) return undefined;
      }
      const rich = this.selectMode
        ? this.frozenSelectionRichCopy()
        : extractLiveSelectionRichCopy(this.terminal, this.renderedFontSize());
      if (rich) {
        const plain = rich.plain.trim();
        return plain.includes("\n") ? undefined : resolveSingleSelectedLink(plain, options);
      }
    }
    return resolveSingleSelectedLink(trimmed, options);
  }

  private renderContextualSelectionState(): void {
    const button = this.selectContextButton;
    button.setAttribute("aria-pressed", this.selectMode ? "true" : "false");
    // Readiness (committed, not replaying) is evaluated at activation time by
    // the gesture binding and enterSelectMode, never stored here: this renderer
    // also runs on xterm selection changes during replay, and a stored
    // `disabled` would outlive the state that set it.
    button.disabled = this.closed;
    if (this.selectMode) {
      this.selectWord.textContent = "Select";
      button.title = "Leave selection (nothing is copied)";
      button.setAttribute("aria-label", "Leave selection without copying");
      button.dataset.selectState = "selecting";
    } else {
      this.selectWord.textContent = "Select";
      button.title = "Select terminal text";
      button.setAttribute("aria-label", "Select terminal text");
      button.dataset.selectState = "select";
    }
    this.renderPasteSlot();
  }

  private renderPasteSlot(): void {
    const button = this.pasteSlotButton;
    button.disabled = this.closed;
    button.removeAttribute("aria-haspopup");
    if (this.selectCopied) {
      this.pasteWord.textContent = "Copied";
      button.title = "Selection copied";
      button.setAttribute("aria-label", "Selection copied");
      button.dataset.pasteState = "copied";
      return;
    }
    if (this.pasteCopyFailed) {
      this.pasteWord.textContent = "Failed";
      button.title = "Copy failed · the selection is still there";
      button.setAttribute("aria-label", "Copy failed, the selection is still there");
      button.dataset.pasteState = "failed";
      return;
    }
    if (this.contextualSelectionText() !== "") {
      this.pasteWord.textContent = "Copy";
      button.title = "Copy the selected text";
      button.setAttribute("aria-label", "Copy the selected text");
      button.dataset.pasteState = "copy";
      return;
    }
    if (!this.pasteWord.querySelector("svg")) this.pasteWord.replaceChildren(clipboardIcon("clipboard"));
    button.title = "Open clipboard";
    button.setAttribute("aria-label", "Open clipboard");
    button.setAttribute("aria-haspopup", "dialog");
    button.dataset.pasteState = "paste";
  }

  // Copy while a selection exists; otherwise open the shared Clipboard.
  // Device reads happen only in its explicit Paste from device gesture.
  private activatePasteSlot(event: Event): void {
    if (this.selectCopied || this.pasteCopyFailed) return;
    const text = this.contextualSelectionText();
    if (text === "") {
      this.openClipboard();
      return;
    }
    if (this.selectMode) this.copyContextualSelection();
    else this.copyLiveSelection(text);
  }

  private showPasteSlotCopied(announce = true): void {
    if (this.selectCopiedTimer !== undefined) clearTimeout(this.selectCopiedTimer);
    this.selectCopied = true;
    this.renderContextualSelectionState();
    if (announce) this.announceCopy(this.selectAnnouncement, "Selection copied");
    this.selectCopiedTimer = setTimeout(() => {
      this.selectCopiedTimer = undefined;
      this.selectCopied = false;
      this.renderContextualSelectionState();
    }, 1_200);
  }

  private showPasteSlotCopyFailed(): void {
    if (this.pasteCopyFailedTimer !== undefined) clearTimeout(this.pasteCopyFailedTimer);
    this.pasteCopyFailed = true;
    this.renderContextualSelectionState();
    this.announceCopy(this.selectAnnouncement, "Selection copy unavailable");
    this.pasteCopyFailedTimer = setTimeout(() => {
      this.pasteCopyFailedTimer = undefined;
      this.pasteCopyFailed = false;
      this.renderContextualSelectionState();
    }, 2_500);
  }

  // A mouse selection on a fine pointer: one local write, xterm's selection
  // stays (a later selection change retires the outcome as it always did).
  private copyLiveSelection(text: string): void {
    const attempt = (this.selectCopyAttempt += 1);
    const rich = extractLiveSelectionRichCopy(this.terminal, this.renderedFontSize());
    const copyText = rich?.plain ?? unwrapHardWrappedLinkSelection(text) ?? text;
    void this.copyToClips(copyText, rich?.html).then((result) => {
      if (this.closed || attempt !== this.selectCopyAttempt) return;
      if (result.local) {
        // the copied range is consumed, so the slot can return to
        // Paste after the dwell; a failed copy keeps the range for a retry.
        this.terminal.clearSelection();
        this.showPasteSlotCopied(false);
      } else {
        this.showPasteSlotCopyFailed();
      }
    });
  }

  private copyContextualSelection(): void {
    const text = this.selectSelectionValue;
    if (!this.selectMode || text === "") return;
    const rich = this.frozenSelectionRichCopy();
    const copyText = rich?.plain ?? unwrapHardWrappedLinkSelection(text) ?? text;
    const epoch = this.selectEpoch;
    const attempt = (this.selectCopyAttempt += 1);
    void this.copyToClips(copyText, rich?.html).then((result) => {
      if (!this.selectMode || epoch !== this.selectEpoch || attempt !== this.selectCopyAttempt) return;
      if (!result.local) {
        this.showRefusalNotice("Copy failed · selection remains frozen");
        this.showPasteSlotCopyFailed();
        return;
      }
      this.exitSelectMode();
      this.showPasteSlotCopied(false);
    });
  }

  private insertStatus(result: InsertTextResult, via: "snippet" | "clip" | "paste"): string {
    switch (result) {
      case "SENT":
        // the receipt says what happened. Help explains that insertion never
        // appends Return; individual receipts need not repeat it.
        return via === "paste" ? "Pasted" : via === "clip" ? "Clip inserted" : "Snippet inserted";
      case "COMPOSER":
        return "Not pasted yet: line breaks may act as Enter. Review in the composer.";
      case "ATTACHED":
        return "Over the 256 KB paste limit, so it was attached as clipboard.txt. Press Insert to send its path.";
      case "TOO_LARGE":
        return this.composer?.canAttachImages
          ? `Not pasted: over the 256 KB paste limit, and the composer cannot attach it. It takes 8 files, and text up to ${SNIPPET_BODY_MAX_LABEL}.`
          : PASTE_LIMIT_TEXT;
      case "REFUSED_NO_CONTROL":
        return this.composerAvailability().reason;
      case "REFUSED_EMPTY":
        return "Nothing to insert";
      case "REFUSED_DESTROYED":
        return "This page is closed.";
    }
  }

  /**
   * The ONE insert mechanism for snippets, clips and pastes. It never
   * appends Return: the text is normalized (hostile controls and trailing
   * newlines removed) and delivered through xterm's own paste path, so the
   * last byte on the wire is the body's last visible character. Multiline or
   * tabbed text with bracketed paste OFF sends nothing at all and lands in
   * this pane's composer draft, where the composer's own guard applies. On a
   * coarse pointer the delivery does not focus the helper textarea, so an
   * insert never raises a keyboard the operator did not ask for. Text that one
   * INPUT frame cannot carry is attached to the composer as a file instead:
   * splitting it could leave a program inside half a bracketed paste.
   */
  insertText(text: string, via: "snippet" | "clip" | "paste", event?: Event): InsertTextResult {
    if (this.closed) return "REFUSED_DESTROYED";
    void via;
    const normalized = normalizeComposedText(text);
    if (normalized === "") return "REFUSED_EMPTY";
    if (this.exceedsOnePaste(normalized)) return this.attachPastedText(text);
    const availability = this.composerAvailability();
    if (needsMultilinePasteGuard(normalized, availability.bracketedPasteMode)) {
      this.handOffToComposer(normalized, event);
      return "COMPOSER";
    }
    if (!availability.canInject) return "REFUSED_NO_CONTROL";
    const coarse = this.coarsePointerQuery?.matches === true;
    return this.deliverText(normalized, !coarse) === "SENT" ? "SENT" : "REFUSED_NO_CONTROL";
  }

  private exceedsOnePaste(text: string): boolean {
    // A UTF-16 unit is at most three bytes, so ordinary pastes skip encoding.
    return text.length * 3 + 12 > MAX_INPUT_BYTES && pasteFrameBytes(text, this.terminal.modes.bracketedPasteMode) > MAX_INPUT_BYTES;
  }

  private attachPastedText(text: string): InsertTextResult {
    if (exceedsUTF8Bytes(text, SNIPPET_BODY_MAX_BYTES)) return "TOO_LARGE";
    const file = new File([text], "clipboard.txt", { type: "text/plain" });
    return this.composer?.addClipboardImage(file) ? "ATTACHED" : "TOO_LARGE";
  }

  /** Text pasted along with files joins the draft, or the files if too long. */
  private draftOrAttach(text: string, event?: Event): void {
    const normalized = normalizeComposedText(text);
    if (normalized === "") return;
    if (this.exceedsOnePaste(normalized)) this.showToast(this.insertStatus(this.attachPastedText(text), "paste"), LONG_TOAST_MS);
    else this.handOffToComposer(normalized, event);
  }

  /**
   * The multiline guard's landing: the text goes to this pane's composer
   * draft (never a sibling's).
   *
   * clipboard-focus-ownership / CLIPBOARD-1: it does NOT claim focus, and it DOES make the composer
   * visible. Opening from the tap's trusted event focused the textarea, which
   * raised the keyboard on a coarse pointer — the thing "one tap, no
   * keyboard" forbids. Merely writing the draft was the opposite error: the
   * status said "opened in the composer instead" while the composer stayed
   * hidden, so the text went somewhere the operator could not see. The draft
   * is populated first, then the panel is shown through the composer's own
   * focus-free open transition. Whatever had focus keeps it, in both
   * keyboard states.
   */
  private handOffToComposer(text: string, event?: Event): void {
    void event;
    const composer = this.composer;
    if (!composer) return;
    const existing = composer.textarea.value;
    composer.textarea.value = existing === "" ? text : `${existing}\n${text}`;
    composer.textarea.dispatchEvent(new Event("input", { bubbles: true }));
    composer.showMultilineGuardWithoutFocus();
  }

  private syncComposerToggleChrome(open: boolean, hasDraft: boolean): void {
    const label = open ? "Hide composer" : hasDraft ? "Open composer (draft held)" : "Open composer";
    for (const toggle of this.composerToggles) {
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
      toggle.dataset.hasDraft = hasDraft ? "true" : "false";
      toggle.setAttribute("aria-label", label);
      toggle.title = label;
    }
  }

  private clearToast(restoreFocusIfFocused = false): void {
    if (this.toastTimer !== undefined) {
      clearTimeout(this.toastTimer);
      this.toastTimer = undefined;
    }
    const hadFocus = restoreFocusIfFocused && this.toast.contains(document.activeElement);
    this.toastActionCleanup?.();
    this.toastActionCleanup = undefined;
    delete this.toast.dataset.action;
    this.toast.hidden = true;
    this.toast.replaceChildren();
    if (hadFocus && !this.closed) this.focusTerminalPreservingKeyboard();
  }

  private showToast(
    text: string,
    durationMs = TOAST_MS,
    action?: Readonly<{ label: string; ariaLabel: string; onActivate: (event: Event) => void }>,
  ): void {
    if (this.closed) return;
    if (this.toastTimer !== undefined) clearTimeout(this.toastTimer);
    this.toastActionCleanup?.();
    this.toastActionCleanup = undefined;
    let actionButton: HTMLButtonElement | undefined;
    if (action) {
      this.toast.dataset.action = "present";
      const label = document.createElement("span");
      label.className = "persea-unified-toast__text";
      label.textContent = text;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "persea-unified-toast__action";
      button.textContent = action.label;
      button.title = action.ariaLabel;
      button.setAttribute("aria-label", action.ariaLabel);
      // Keyboard-preserving tap activation prevents blur-bounce on iOS Safari
      // so the software keyboard stays up seamlessly when tapping New.
      this.toastActionCleanup = bindTapActivation(
        button,
        (event) => action.onActivate(event),
        () => this.restoreComposerFocus(),
        () => !this.closed,
        () => this.keyInteractionGeneration,
      );
      actionButton = button;
      this.toast.replaceChildren(label, button);
    } else {
      delete this.toast.dataset.action;
      this.toast.textContent = text;
    }
    this.toast.hidden = false;
    const scheduleDismiss = (delayMs: number, extensionsLeft: number): void => {
      this.toastTimer = setTimeout(() => {
        this.toastTimer = undefined;
        if (this.closed) return;
        const activeOnAction = actionButton !== undefined
          && (document.activeElement === actionButton || actionButton.matches(":hover"));
        if (activeOnAction && extensionsLeft > 0) {
          scheduleDismiss(2_000, extensionsLeft - 1);
          return;
        }
        this.clearToast(true);
      }, delayMs);
    };
    scheduleDismiss(durationMs, action ? 3 : 0);
  }

  // --- COMMIT focus claim -------------------------------------------------------
  //
  // A reconnect must leave Composer keystrokes with the editor, including
  // while a dictation action is being replaced and focus is briefly on body.
  // Coarse pointers only restore a previously open keyboard.
  private claimFocusOnCommit(): boolean {
    if (this.selectMode || !this.presented || this.composer?.blocksTerminalFocus()) return false;
    const coarsePointer = this.coarsePointerQuery?.matches === true;
    const restoreKeyboardOnCommit = this.restoreKeyboardOnCommit;
    const context: CommitFocusContext = Object.freeze({
      coarsePointer, restoreKeyboardOnCommit, pointerRuleClaims: pointerRuleClaims(coarsePointer, restoreKeyboardOnCommit),
    });
    // Monotone: the hook can veto the page's claim, never promote one.
    return commitFocusClaim(context, this.claimFocusPolicy);
  }

  // --- keyboard state machine ------------------------------------------------
  //
  // The presence judgement — resting high-water baseline, rotation/split-view
  // reseeding, and the keyboard baseline rule that a width-change sample taken while OPEN
  // and focused never becomes the baseline — lives in UnifiedKeyboardBaseline
  // (unified_keyboard_baseline.ts), where it is unit-tested directly. Every
  // evaluation re-derives the state from live getters, so a wrong belief
  // lasts only until the next signal; while OPEN a 1s watchdog manufactures
  // that signal, because a dismissal iOS forgets to announce (or announces
  // while the page is backgrounded) would otherwise strand the pin. Misreads
  // bias toward CLOSED, whose outputs — no pin, no bar — are always safe.
  // The visible band, as a CSS length the stylesheet can use. Published near
  // scale 1 only, and withdrawn otherwise, exactly as the legacy page does:
  // under pinch-zoom the operator is magnifying a fixed layout, so the page
  // must not shrink to the magnified band.
  private publishVisualViewportHeight(): void {
    const viewport = this.insetViewport;
    if (viewport === undefined) return;
    if (viewport.scale < 0.99 || viewport.scale > 1.01) {
      if (this.visualViewportHeight === undefined) return;
      this.visualViewportHeight = undefined;
      this.shell.style.removeProperty("--persea-visual-viewport-height");
      this.composer?.remeasureInset();
      return;
    }
    const height = Math.round(viewport.height);
    if (!(height > 0) || height === this.visualViewportHeight) return;
    this.visualViewportHeight = height;
    this.shell.style.setProperty("--persea-visual-viewport-height", `${height}px`);
    this.composer?.remeasureInset();
  }

  private evaluateKeyboardState(): void {
    if (this.closed) return;
    const coarse = this.coarsePointerQuery?.matches === true;
    const viewport = this.insetViewport;
    // Every keyboard signal is also a visual-viewport signal, and the band can
    // move without the pin or the bar changing (an iOS accessory row appearing,
    // a partial keyboard dismissal). Publishing here rather than inside
    // applyKeyboardOutputs — which returns early when neither output moves —
    // is what makes "recompute on visualViewport resize and scroll" true.
    this.publishVisualViewportHeight();
    if (!viewport) {
      // With no viewport signal, focused text is the best available hint.
      // The explicit Keys action remains available in the toolbar's menu.
      this.keyboardOpen = coarse && this.pageTextEntryFocused();
      this.staleFocusAfterKeyboardClose = false;
      this.setKeyBarVisible(this.presented && (this.keyboardOpen || this.manualKeysOpen));
      this.refreshGeometryAffordances();
      return;
    }
    const textFocused = this.pageTextEntryFocused();
    const open = this.keyboardBaseline.evaluate({
      scaledHeight: viewport.height * viewport.scale,
      layoutWidth: window.innerWidth,
      coarsePointer: coarse,
      textEntryFocused: textFocused,
    });
    const changed = open !== this.keyboardOpen;
    this.keyboardOpen = open;
    if (open || !textFocused) {
      this.staleFocusAfterKeyboardClose = false;
    } else if (changed && !open) {
      // Software keyboard dismissed while xterm's textarea remained focused.
      this.staleFocusAfterKeyboardClose = true;
    }
    if (changed && !open) { this.manualKeysOpen = false; this.keysPanel.cancel(); }
    if (changed) this.keysPanel.keyboardChanged();
    // A dismissal the classifier sees (blur, the keyboard going) ends the
    // keyboard's session: a pending restore would reopen what the operator
    // just closed.
    if (!open) {
      this.restoreKeyboardOnCommit = false;
    }
    this.applyKeyboardOutputs();
    this.refreshGeometryAffordances();
    if (this.sheetOpen) this.renderSheetState();
    // Failsafe: one short-delay re-read after each transition catches a value
    // sampled mid-transition; the watchdog covers dismissals that fire no
    // event at all. Both re-enter this method and stop rescheduling as soon
    // as a re-read confirms the standing state.
    if (changed) this.scheduleKeyboardVerify();
    this.armKeyboardWatchdog(open);
  }

  // every keyboard / visual-viewport signal (resize, scroll,
  // scale, focus, visibility) changes what the geometry block may offer — the
  // typed geometry availability and the width measurement itself — so the
  // visible affordance is recomputed
  // on the same signal, not only on a keyboard-state transition. Only an open
  // surface can show stale state; a closed popover is refreshed as it opens.
  private refreshGeometryAffordances(): void {
    if (this.viewPopover.hidden && !this.sheetOpen) return;
    this.updateGeometryControl();
  }

  // The single writer of both keyboard outputs, one synchronous batch so the
  // bar and the pin cannot disagree within a frame. Releasing the pin is
  // always safe and is never gated; APPLYING it is gated on scale ≈ 1,
  // because a pinch-zoomed shell pinned to the visual height would fight the
  // operator's own zoom. The anchor is captured before the box changes:
  // following-the-tail is decided against the geometry the operator was
  // actually reading.
  private applyKeyboardOutputs(): void {
    const viewport = this.insetViewport;
    if (!viewport) return;
    const open = this.keyboardOpen;
    const coarse = this.coarsePointerQuery?.matches === true;
    const scaleNeutral = viewport.scale >= 0.99 && viewport.scale <= 1.01;
    const otherTextFocused = this.otherTextEntryFocused();
    const keyboardOwnedHere = open && this.presented && !otherTextFocused;
    // iOS pans the layout viewport to chase the focused textarea. The pinned
    // shell already keeps it visible, so the pan only hides the toolbar.
    if (keyboardOwnedHere && scaleNeutral && window.scrollY !== 0) window.scrollTo(0, 0);
    // Safari can leave a residual pan behind after the keyboard goes,
    // stranding the page shifted with nothing left to scroll. The classic
    // trigger — focus auto-zoom on a sub-16px input — is cured at the
    // stylesheet (the helper textarea's 16px font); this restore is belt and
    // braces for a pan that outlived the keyboard. A real zoom (scale off 1)
    // is the operator's own and is never fought.
    if (!open && this.presented && !otherTextFocused && coarse && scaleNeutral
      && (viewport.offsetLeft !== 0 || viewport.offsetTop !== 0 || window.scrollX !== 0 || window.scrollY !== 0)) {
      window.scrollTo(0, 0);
    }
    // Embedded panes (workspace cells and Quick Shell drawer) fill their host
    // container via height: 100%; pinning shell.style.height to visualViewport
    // height would overflow the drawer/cell header and clip the key bar.
    const target = !this.workspaceCellMode && keyboardOwnedHere && scaleNeutral ? Math.round(viewport.height) : 0;
    const barVisible = keyboardOwnedHere || (this.presented && this.manualKeysOpen && this.keysPanel.open);
    const barChanges = this.keyBar.hidden !== !barVisible;
    if (!barChanges && target === this.keyboardInsetHeight) return;
    // The anchor is captured before EITHER box change — the bar row and the
    // pin land in the same batch, and following-the-tail must be decided
    // against the geometry the operator was actually reading.
    const anchor = this.captureAnchor();
    this.setKeyBarVisible(barVisible);
    this.keyboardInsetHeight = target;
    if (target === 0) this.shell.style.removeProperty("height");
    else this.shell.style.height = `${target}px`;
    this.syncNativeScroll(anchor.following, anchor);
    // The pin and the bar row both feed the composer's height budget; an open
    // panel re-measures against the new shell geometry.
    this.composer?.remeasureInset();
  }

  // Whether a text-entry element of THIS page holds focus: the xterm helper
  // textarea or the composer's input. The keyboard baseline rule keys on it — while it holds
  // and the keyboard reads open, a rotation/split-view sample is
  // keyboard-reduced and must not become the resting baseline.
  private pageTextEntryFocused(): boolean {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !this.shell.contains(active)) return false;
    return active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement || active.isContentEditable;
  }

  private otherTextEntryFocused(): boolean {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || this.shell.contains(active)) return false;
    return active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement || active.isContentEditable;
  }

  private setKeyBarVisible(visible: boolean): void {
    if (this.keyBar.hidden === !visible) return;
    this.keyInteractionGeneration++;
    this.keyBar.hidden = !visible;
    this.keysPanel.cancelModifiers();
    this.keysPanel.barVisibilityChanged();
    if (this.sheetOpen) this.renderSheetState();
  }

  private scheduleKeyboardVerify(): void {
    if (this.keyboardVerifyTimer !== undefined) clearTimeout(this.keyboardVerifyTimer);
    this.keyboardVerifyTimer = window.setTimeout(() => {
      this.keyboardVerifyTimer = undefined;
      this.evaluateKeyboardState();
    }, 250);
  }

  private armKeyboardWatchdog(open: boolean): void {
    if (open === (this.keyboardWatchdog !== undefined)) return;
    if (open) {
      this.keyboardWatchdog = window.setInterval(() => this.evaluateKeyboardState(), 1000);
    } else {
      clearInterval(this.keyboardWatchdog);
      this.keyboardWatchdog = undefined;
    }
  }

  private disarmKeyboardTimers(): void {
    if (this.keyboardVerifyTimer !== undefined) clearTimeout(this.keyboardVerifyTimer);
    this.keyboardVerifyTimer = undefined;
    if (this.keyboardWatchdog !== undefined) clearInterval(this.keyboardWatchdog);
    this.keyboardWatchdog = undefined;
  }

  openTransport(generation: number): void {
    if (this.closed) return;
    // Flush any pending backlog frames from the ending generation into xterm's
    // FIFO queue before advancing generation so superseded bytes stay ordered
    // ahead of the next admission's CANCEL/reset.
    this.flushBacklogCoalesce();
    // A newly opened transport is a fresh input authority even when the
    // visible row was already Standard. Clear held gestures and Ctrl without
    // manufacturing focus before accepting the new generation.
    this.resetKeyInteractionAuthorityForLifecycle();
    this.retireInput(true);
    this.generation = generation;
    this.lastQueuedWrite = undefined;
    this.pendingProtocolReplies.length = 0;
    this.clearSilentInputResume();
    this.resumeInFlightQueue.length = 0;
    this.resolveWriteDrainWaiters();
    this.resetTypingResumePending();
    this.lastLiveSyncAt = -Infinity;
    this.projectedBufferVersion = -1;
    this.projectedDevicePixelRatio = 0;
    this.backlogScrollSyncDeferred = false;
    this.syncOutputScrollDeferred = false;
    this.cancelLiveScrollSync();
    this.inputs = { generation, sent: 0, settled: 0, retired: false, waiting: new Map(), userOrdinals: new Set() };
    this.prepared = undefined;
    this.committed = false;
    this.setControlGranted("pending");
    this.modeReceived = false;
    this.modeFrameSeen = false;
    this.modeOrderSerial++;
    // The ordinary vertical Fit is socket-local and never resent. An explicit
    // width refit is different: transportClosed classified whether this is its
    // typed generation_refit handoff or a terminal/unrelated close, so its
    // exact-operation seal deliberately survives only the former.
    this.fitPending = false;
    this.updateGeometryControl();
  }

  receiveDecoded(generation: number, value: unknown): "ENQUEUED" | "STALE" | "CLOSED" {
    if (this.closed) return "CLOSED";
    if (generation !== this.generation) return "STALE";
    let frame: ServerFrame;
    try { frame = validateServerFrame(value); } catch { this.options.port.finalize({ generation, cause: "MALFORMED_FRAME" }); return "CLOSED"; }
    if (frame.type === "PREPARE") {
      this.flushBacklogCoalesce();
      this.acceptPrepare(frame);
      return "ENQUEUED";
    }
    if (!this.prepared || frame.source !== this.prepared.source || frame.epoch !== this.prepared.epoch) {
      this.options.port.finalize({ generation, cause: "ACTIVE_TUPLE_MISMATCH" });
      return "CLOSED";
    }
    if (frame.type === "COMMIT") {
      this.flushBacklogCoalesce();
      if (frame.cut !== this.prepared.cut) {
        this.options.port.finalize({ generation, cause: "ACTIVE_TUPLE_MISMATCH" });
        return "CLOSED";
      }
      this.committed = true;
      const pendingRefit = this.pendingRefit;
      const expectedRefit = pendingRefit?.expected;
      if (pendingRefit && expectedRefit
		&& pendingRefit.successorSource === frame.source
        && expectedRefit.generation === generation
        && expectedRefit.source === frame.source
        && expectedRefit.epoch === frame.epoch
        && expectedRefit.cut === frame.cut) {
		this.settlePendingRefit(pendingRefit.operation);
      }
      // The replay write callback has already sent READY, so this COMMIT is
      // the first moment the painted bytes are authoritative. Remove the
      // honest loading surface synchronously here — no timeout/rAF gap can
      // expose both a committed transcript and a stale loading claim.
      this.loadingPanel.hidden = true;
      // A successful commit means the session is healthy again: reset the
      // auto-takeover budget so a later, unrelated displacement gets fresh
      // attempts. The operator intent that opened this connection is spent.
      this.autoTakeoverAttempts = 0;
      this.claimIntent = false;
      this.controlLostAt = undefined;
      if (!this.firstCommitPublished) {
        this.firstCommitPublished = true;
        this.options.onFirstCommit?.();
        if (!this.workspaceCellMode && this.options.sessionSwitch && !this.sessionInventoryLoaded && !this.standaloneAgentsPrimed && readAgentPreferences().enabled) {
          this.standaloneAgentsPrimed = true;
          void this.loadSessionInventory(false);
        }
      }
      this.options.onCommit?.(generation);
      this.endQuietResume(false);
      this.hideFailureNotice();
      this.connectionStatus.textContent = "";
      window.clearTimeout(this.historyNoticeTimer);
      this.historyNoticeTimer = window.setTimeout(() => {
        this.historyNoticeTimer = undefined;
        if (this.closed || this.modeReceived || !this.committed || this.connectionStatus.textContent !== "") return;
        this.connectionStatus.textContent = HISTORY_LOADING_NOTICE;
        this.renderSessionTag();
      }, HISTORY_LOADING_NOTICE_DELAY_MS);
      this.updateGeometryControl();
      this.options.port.connectionCommitted?.(generation);
      // Ask for the control grant BEFORE focusing the terminal. focus() can
      // make xterm emit a focus-in report (ESC[I) once the replayed journal has
      // armed DECSET 1004, and that byte must never reach the broker ahead of
      // the grant — the broker would refuse it and the front door would close
      // the attachment. sendInput additionally refuses until the grant, so even
      // a synchronous focus report is dropped rather than sent early. An
      // observe page asks for OBSERVE, which changes nothing: its answer, like
      // the grant, arrives after the whole history backlog, so every
      // admission learns when its view has caught up.
      this.send({ type: "MODE_REQUEST", version: 1, source: frame.source, epoch: frame.epoch, mode: this.options.capabilityMode === "control" ? "CONTROL" : "OBSERVE" });
      if (this.options.capabilityMode !== "control") {
        if (this.claimFocusOnCommit()) this.focusTerminalPreservingKeyboard();
        this.restoreKeyboardOnCommit = false;
      }
      if (this.admittedViaTakeover) {
        this.admittedViaTakeover = false;
        this.showToast("Control taken from another window");
      }
      // The fit hint is judged once the Fit is actually available (the
      // grant arrives after this frame); see updateGeometryControl.
      this.fitHintPending = true;
      if (this.searchOpen && this.searchInput.value.length > 0) {
        this.scheduleSearchRefresh();
      }
      if (this.panePathStatus !== "known" && this.options.refreshPanePath) {
        const realm = this.currentPaneRealm();
        if (realm && this.fileBrowserRealms.includes(realm)) {
          const canRetry = this.panePathStatus === "unknown"
            || Date.now() - this.panePathLastAttemptMs >= PANE_PATH_REFRESH_MIN_INTERVAL_MS;
          if (canRetry) {
            void this.runCoalescedPanePathRefresh();
          }
        }
      }
      return "ENQUEUED";
    }
    if (frame.type === "MODE") {
      this.flushBacklogCoalesce();
      this.modeFrameSeen = true;
      const modeSerial = ++this.modeOrderSerial;
      const applyMode = (): void => {
        if (this.closed || generation !== this.generation || modeSerial !== this.modeOrderSerial || !this.committed) return;
        // The control grant. Input is sealed until CONTROL is granted and sealed
        // again if it is ever revoked to OBSERVE.
        if (this.controlGranted !== (frame.mode === "CONTROL")) this.resetKeyInteractionAuthorityForLifecycle();
        this.setControlGranted(frame.mode === "CONTROL");
        if (!this.controlGranted) this.pendingProtocolReplies.length = 0;
        const firstMode = !this.modeReceived;
        if (firstMode) {
          // The first MODE follows the whole history backlog: the view caught up.
          window.clearTimeout(this.historyNoticeTimer);
          this.historyNoticeTimer = undefined;
          if (this.connectionStatus.textContent === HISTORY_LOADING_NOTICE) this.connectionStatus.textContent = "";
          this.catchUpFailures = 0;
          this.veilEligible = true;
          this.options.port.connectionCaughtUp?.(generation);
        }
        this.modeReceived = true;
        this.options.onModeApplied?.(this.controlGranted ? "control" : "observe", generation);
        if (firstMode) {
          this.armStickyNoticeDismiss();
          this.requestTypingResume();
        }
        if (firstMode && this.options.capabilityMode === "control") {
          if (this.controlGranted && this.claimFocusOnCommit()) {
            this.focusTerminalPreservingKeyboard();
          }
          this.restoreKeyboardOnCommit = false;
        }
        const needsBacklogSync = firstMode && (
          this.backlogScrollSyncDeferred
          || (this.terminal.buffer.active.type === "normal"
            && (this.syncedBaseY !== this.terminal.buffer.active.baseY
              || (this.followingTail && !this.isFollowingTail())))
        );
        if (needsBacklogSync) {
          this.backlogScrollSyncDeferred = true;
          const bufferTypeAtMode = this.terminal.buffer.active.type;
          const syncAfterBacklog = () => {
            if (!this.backlogScrollSyncDeferred) return;
            this.backlogScrollSyncDeferred = false;
            if (this.closed || generation !== this.generation) return;
            if (this.terminal.modes.synchronizedOutputMode) {
              this.syncOutputScrollDeferred = true;
              return;
            }
            if (bufferTypeAtMode === this.terminal.buffer.active.type) {
              if (this.deferHiddenLiveScroll(generation)) return;
              const decision = this.liveScrollDecision();
              this.syncNativeScroll(decision.followTail, decision.anchor);
            } else {
              this.scheduleReconcile();
            }
          };
          if (this.lastQueuedWrite && this.lastQueuedWrite.generation === generation) {
            this.lastQueuedWrite.callbacks.push(syncAfterBacklog);
          } else {
            syncAfterBacklog();
          }
        }
        if (firstMode && this.veilEl !== undefined) {
          const readyToReleaseVeil = () => {
            if (this.closed || generation !== this.generation || this.veilEl === undefined) return;
            if (this.terminal.modes.synchronizedOutputMode) {
              this.veilAwaitingSyncOutput = true;
              return;
            }
            this.scheduleVeilReleaseFrames(generation);
          };
          if (this.lastQueuedWrite && this.lastQueuedWrite.generation === generation) {
            this.lastQueuedWrite.callbacks.push(readyToReleaseVeil);
          } else {
            readyToReleaseVeil();
          }
        }
        this.updateGeometryControl();
      };
      // Revoking control (OBSERVE) applies immediately so input seals without
      // waiting behind queued output. Granting CONTROL waits until every queued
      // backlog write has parsed and queued its flow ACK so historical queries
      // in the backlog (e.g. CPR/DA) cannot leak replies onto the live prompt
      // or arrive at the broker ahead of the backlog's consumption receipt.
      if (frame.mode !== "CONTROL" || this.writesInFlight === 0) {
        applyMode();
      } else if (this.lastQueuedWrite && this.lastQueuedWrite.generation === generation) {
        this.lastQueuedWrite.afterAckCallbacks.push(applyMode);
      } else {
        this.inOrder(generation, "LIVE_WRITE_FAILED", "", applyMode);
      }
      return "ENQUEUED";
    }
    if (frame.type === "LIVE") {
      if (!this.committed || frame.cut !== this.prepared.cut) {
        this.options.port.finalize({ generation, cause: "OUT_OF_STATE" });
        return "CLOSED";
      }
      if (!this.modeFrameSeen) {
        this.enqueueBacklogLive(generation, frame.data, frame.position);
        return "ENQUEUED";
      }
      const bufferTypeAtEnqueue = this.terminal.buffer.active.type;
      const position = frame.position, bytes = frame.data.byteLength;
      this.inOrder(generation, "LIVE_WRITE_FAILED", frame.data, (titleOnly) => {
        if (this.closed) return;
        this.advanceResume(generation, position, bytes);
        if (!this.presented) return;
        if (titleOnly && !this.syncOutputScrollDeferred && this.projectedBufferVersion === this.terminalBufferVersion) return;
        if (this.terminal.modes.synchronizedOutputMode) {
          this.syncOutputScrollDeferred = true;
          return;
        }
        if (this.veilAwaitingSyncOutput && this.veilEl !== undefined && generation === this.generation) {
          this.veilAwaitingSyncOutput = false;
          this.scheduleVeilReleaseFrames(generation);
        }
        const flushingSyncFrame = this.syncOutputScrollDeferred;
        this.syncOutputScrollDeferred = false;
        if (bufferTypeAtEnqueue === this.terminal.buffer.active.type) {
          if (this.deferHiddenLiveScroll(generation)) return;
          const decision = this.liveScrollDecision();
          const now = typeof performance !== "undefined" ? performance.now() : 0;
          if (this.writesInFlight === 0 && (flushingSyncFrame || now - this.lastLiveSyncAt >= 16)) {
            this.lastLiveSyncAt = now;
            this.syncNativeScroll(decision.followTail, decision.anchor);
          } else {
            this.scheduleLiveScrollSync(generation, decision.anchor);
          }
        } else {
          this.scheduleReconcile();
        }
      });
      return "ENQUEUED";
    }
    if (frame.type === "END") {
      this.flushBacklogCoalesce();
      this.transportClosed(generation, frame.reason);
    }
    return "ENQUEUED";
  }

  transportClosed(generation: number, reason: string): void {
    if (generation !== this.generation || this.closed) return;
    this.flushBacklogCoalesce();
    // Captured before anything else resets: on a coarse pointer the next
    // COMMIT restores the keyboard only if it was OPEN (the viewport
    // classifier's verdict — focus alone is not keyboard state) AND a text
    // entry of this page held focus as this generation ended.
    this.restoreKeyboardOnCommit = this.coarsePointerQuery?.matches === true && this.keyboardOpen && this.pageTextEntryFocused();
    // Internal cuts (including generation_refit) do not close presentation
    // overlays, but they are still transport authority boundaries.
    this.resetKeyInteractionAuthorityForLifecycle();
    const closeClass = classifyUnifiedClose(reason);
    if (closeClass !== "internal") {
      this.admittedViaTakeover = false;
      if (!this.pendingStickyNotice) this.hideRefusalNotice();
      else this.pauseStickyNoticeDismiss();
      this.closePresentationOverlays(true);
    }
    if (closeClass === "transient" && this.committed && this.options.capabilityMode === "control"
      && this.presented && document.visibilityState === "visible") {
      this.controlLostAt = Date.now();
    } else if (reason === "page_hidden") {
      // Deliberate suspension (Cool Pool park / bfcache) released our own
      // lease cleanly; any lease_held on restore belongs to another holder.
      this.controlLostAt = undefined;
    }
    this.committed = false;
    this.resetTypingResumePending();
    this.retireInput(true);
    this.pendingProtocolReplies.length = 0;
    this.clearSilentInputResume();
    this.resumeInFlightQueue.length = 0;
    // Transport retry policy also retries unknown close codes. Explicit
    // ownership losses must still discard draft audio, even before MODE.
    const lostOwner = ["taken_over", "takeover_requested", "session_switch", "session_gone", "capability_revoked"].includes(reason);
    const autoClaim = reason === "lease_held"
      && this.options.capabilityMode === "control"
      && this.options.takeControl !== undefined
      && this.options.port.takeControl !== undefined
      && this.autoTakeoverAttempts < MAX_AUTO_TAKEOVERS
      && automaticClaimAllowed({ operatorIntent: this.claimIntent, visible: this.presented && document.visibilityState === "visible", controlLostAt: this.controlLostAt, now: Date.now() });
    const reconnecting = autoClaim || closeClass === "reattach"
      || (!lostOwner && (closeClass === "transient" || closeClass === "internal"));
    this.setControlGranted(reconnecting ? "pending" : false);
    this.modeFrameSeen = false;
    this.modeOrderSerial++;
    this.settleVerticalFitSeal();
    if (reason === "generation_refit") {
      this.veilEligible = false;
      this.dropVeil();
      const pending = this.pendingRefit;
      if (pending && pending.predecessorGeneration === generation && this.prepared?.source === pending.predecessorSource) {
        pending.awaitingSuccessor = true;
      } else {
        this.settlePendingRefit();
      }
    } else {
      this.settlePendingRefit();
    }
    this.updateGeometryControl();
    switch (closeClass) {
      case "internal":
        // The page inflicted this close on itself; nothing to render.
        return;
      case "transient":
        // The transport keeps its bounded auto-retry; render it visibly unless
        // suppressed by an intentional Cool Pool quiet-resume grace window.
        // Exhaustion arrives through reconnectStatus and is terminal there.
        this.setTransientConnectionStatus(this.reconnectingText());
        return;
      case "reattach": {
        // A recoverable broker close (UNIFIED_REATTACH_REASONS): the
        // transport already scheduled a re-attach on the same identity —
        // render it, do not stop it. Distinguish unsuccessful reattach loops
        // (closed before MODE) from completed MODE-admitted generation handoffs
        // so legitimate rotations/refits do not trip the 3-failure burst cap.
        if (UNIFIED_HANDOFF_REASONS.has(reason)) this.catchUpFailures = 0;
        if (reason === "subscriber_lagged" && !this.modeReceived && ++this.catchUpFailures >= MAX_CATCH_UP_FAILURES) {
          this.options.port.detach?.(reason);
          this.setControlGranted(false);
          this.showFailureNotice(reason);
          return;
        }
        const now = Date.now();
        const completedHandoff = UNIFIED_HANDOFF_REASONS.has(reason) && this.modeReceived;
        const bucket = completedHandoff ? this.handoffEvents : this.reattachEvents;
        const limit = completedHandoff ? HANDOFF_BURST_LIMIT : REATTACH_BURST_LIMIT;
        bucket.push(now);
        while (bucket.length > 0 && now - bucket[0] > REATTACH_WINDOW_MS) bucket.shift();
        if (bucket.length > limit) {
          this.options.port.detach?.(reason);
          this.setControlGranted(false);
          this.showFailureNotice(reason === "subscriber_lagged" ? reason : "reattach_paused");
          return;
        }
        if (reason === "generation_rotated" && this.modeReceived) {
          this.beginQuietResume(VEIL_QUIET_ROTATION_MS);
        }
        this.setTransientConnectionStatus(this.reconnectingText());
        return;
      }
      case "terminal":
        // Opening, Reconnect and a session switch are explicit operator
        // intent, so a lease held by another live attachment is claimed
        // automatically — bounded, so two devices cannot fight forever. An
        // automatic recovery claims only this visible page's own stale lease
        // (automaticClaimAllowed). control_displaced/takeover_superseded keep
        // the manual button: the operator moved control there deliberately.
        if (autoClaim) {
          this.autoTakeoverAttempts += 1;
          this.claimControl(true);
          return;
        }
        // A typed refusal of this attachment: retrying replays the refusal,
        // so stop the reconnect loop and show the reason with a way out.
        this.options.port.detach?.(reason);
        this.showFailureNotice(reason);
        return;
    }
  }

  // The reconnecting strip names the session being restored when the fragment
  // carried a display name, so a reopen reads as "restoring THIS" rather than a
  // bare loss.
  private reconnectingText(): string {
    const name = this.sessionName;
    return name ? `Reconnecting to ${name}…` : "Connection lost — reconnecting…";
  }

  // The flow acknowledgement point for a delivered frame. When this frame (or
  // an earlier one in the same generation) already queued an xterm write via
  // inOrder, piggyback the flow acknowledgement onto that write's completion
  // callback instead of scheduling an extra empty terminal.write(""). Fall
  // back to an empty write only when no inOrder write is queued. A frame for a
  // superseded generation is consumed at once: its socket is gone and the
  // transport can no longer send for it.
  afterConsumed(generation: number, done: () => void): void {
    if (this.closed || generation !== this.generation) {
      done();
      return;
    }
    if (this.backlogCoalesce && this.backlogCoalesce.generation === generation) {
      this.backlogCoalesce.callbacks.push(done);
      return;
    }
    if (this.lastQueuedWrite && this.lastQueuedWrite.generation === generation) {
      this.lastQueuedWrite.callbacks.push(done);
      return;
    }
    // Every earlier inOrder write has already parsed into xterm when
    // writesInFlight is zero, so control frames (COMMIT, MODE) can acknowledge
    // immediately instead of paying an extra empty terminal.write("") turn.
    if (this.writesInFlight === 0) {
      this.guardedWriteCallback(generation, "LIVE_WRITE_FAILED", done)();
      return;
    }
    this.inOrder(generation, "LIVE_WRITE_FAILED", "", () => done());
  }

  private enqueueBacklogLive(generation: number, data: Uint8Array, position: StreamPosition | undefined): void {
    const MAX_COALESCE_BYTES = 128 << 10;
    const COALESCE_FLUSH_MS = 4;
    if (this.backlogCoalesce && this.backlogCoalesce.generation !== generation) {
      this.flushBacklogCoalesce();
    }
    let batch = this.backlogCoalesce;
    if (!batch) {
      this.writesInFlight++;
      batch = {
        generation,
        anchor: this.captureAnchor(),
        chunks: [],
        totalBytes: 0,
        steps: [],
        callbacks: [],
        timer: undefined,
      };
      this.backlogCoalesce = batch;
    }
    batch.chunks.push(data);
    batch.totalBytes += data.byteLength;
    batch.steps.push(Object.freeze({ position, bytes: data.byteLength }));
    if (batch.totalBytes >= MAX_COALESCE_BYTES) {
      this.flushBacklogCoalesce();
      return;
    }
    if (batch.timer === undefined) {
      batch.timer = browserTransportLivenessRuntime.setTimeout(() => {
        if (this.backlogCoalesce === batch) {
          batch.timer = undefined;
          this.flushBacklogCoalesce();
        }
      }, COALESCE_FLUSH_MS);
    }
  }

  private flushBacklogCoalesce(): void {
    const batch = this.backlogCoalesce;
    if (!batch) return;
    if (batch.timer !== undefined) {
      browserTransportLivenessRuntime.clearTimeout(batch.timer);
      batch.timer = undefined;
    }
    this.backlogCoalesce = undefined;
    let payload: Uint8Array;
    if (batch.chunks.length === 1) {
      payload = batch.chunks[0];
    } else {
      payload = new Uint8Array(batch.totalBytes);
      let offset = 0;
      for (const chunk of batch.chunks) {
        payload.set(chunk, offset);
        offset += chunk.byteLength;
      }
    }
    const { generation, anchor, steps, callbacks } = batch;
    this.backlogScrollSyncDeferred = true;
    this.inOrder(generation, "LIVE_WRITE_FAILED", payload, () => {
      if (this.closed) return;
      for (const step of steps) {
        this.advanceResume(generation, step.position, step.bytes);
      }
      if (this.terminal.modes.synchronizedOutputMode) {
        this.backlogScrollSyncDeferred = false;
        this.syncOutputScrollDeferred = true;
        return;
      }
      if (this.veilAwaitingSyncOutput && this.veilEl !== undefined && generation === this.generation) {
        this.veilAwaitingSyncOutput = false;
        this.scheduleVeilReleaseFrames(generation);
      }
      const flushingSyncFrame = this.syncOutputScrollDeferred;
      this.syncOutputScrollDeferred = false;
      if (anchor.bufferType === this.terminal.buffer.active.type) {
        if (this.deferHiddenLiveScroll(generation)) {
          this.backlogScrollSyncDeferred = false;
          return;
        }
        const decision = this.liveScrollDecision();
        const now = typeof performance !== "undefined" ? performance.now() : 0;
        const syncInterval = this.modeReceived ? 16 : 32;
        if (this.writesInFlight === 0 && (flushingSyncFrame || now - this.lastLiveSyncAt >= syncInterval)) {
          this.lastLiveSyncAt = now;
          this.backlogScrollSyncDeferred = false;
          this.syncNativeScroll(decision.followTail, decision.anchor);
        } else if (this.modeReceived || now - this.lastLiveSyncAt >= syncInterval) {
          this.backlogScrollSyncDeferred = false;
          this.scheduleLiveScrollSync(generation, decision.anchor);
        }
      } else {
        this.backlogScrollSyncDeferred = false;
        this.scheduleReconcile();
      }
    }, callbacks);
    // Release the coalescing placeholder after inOrder has incremented
    // writesInFlight, keeping writesInFlight continuously > 0 until xterm
    // finishes parsing the merged buffer.
    this.writesInFlight--;
    if (this.writesInFlight === 0) this.resolveWriteDrainWaiters();
  }

  private discardBacklogCoalesce(): void {
    this.backlogScrollSyncDeferred = false;
    this.syncOutputScrollDeferred = false;
    const batch = this.backlogCoalesce;
    if (!batch) return;
    if (batch.timer !== undefined) {
      browserTransportLivenessRuntime.clearTimeout(batch.timer);
      batch.timer = undefined;
    }
    this.backlogCoalesce = undefined;
    for (const callback of batch.callbacks) callback();
    this.writesInFlight--;
    if (this.writesInFlight === 0) {
      this.resolveWriteDrainWaiters();
      this.flushPendingProtocolReplies();
    }
  }

  // Every change to what the terminal shows goes through xterm's write queue.
  // xterm runs a write's callback right after parsing that write and before
  // the next one, so work done in an empty write's callback (a reset, a
  // geometry) applies exactly between the output queued before and after it.
  // writesInFlight counts what is queued.
  private inOrder(generation: number, cause: FinalizeCause, data: string | Uint8Array, applied: (titleOnly: boolean) => void, extraCallbacks?: ReadonlyArray<() => void>): void {
    this.writesInFlight++;
    const slot = { generation, callbacks: extraCallbacks ? [...extraCallbacks] : [] as Array<() => void>, afterAckCallbacks: [] as Array<() => void> };
    this.lastQueuedWrite = slot;
    this.terminal.write(data, this.guardedWriteCallback(generation, cause, () => {
      if (this.lastQueuedWrite === slot) this.lastQueuedWrite = undefined;
      this.writesInFlight--;
      // Bump buffer version before applied() so Reader/hover caches populated
      // inside the write callback record the new version; xterm fires
      // onWriteParsed immediately after the callback loop, so coalesce that
      // trailing notification to avoid a spurious cache invalidation.
      const titleOnly = this.parsedTitle !== undefined && typeof data !== "string" && isStandaloneTitle(data, this.parsedTitle);
      this.parsedTitle = undefined;
      if (!titleOnly) this.terminalBufferVersion += 1;
      this.writeParsedCoalesced = true;
      applied(titleOnly);
      const nextBP = this.terminal.modes.bracketedPasteMode;
      if (nextBP !== this.lastBracketedPasteMode) {
        this.lastBracketedPasteMode = nextBP;
        if (this.composer?.isGuardActive()) this.composer.refreshAvailability();
      }
      for (const callback of slot.callbacks) callback();
      for (const callback of slot.afterAckCallbacks) callback();
      if (this.writesInFlight === 0) {
        this.resolveWriteDrainWaiters();
        this.flushPendingProtocolReplies();
      }
    }));
  }

  private resolveWriteDrainWaiters(): void {
    if (this.writeDrainWaiters.length === 0) return;
    const waiters = this.writeDrainWaiters.splice(0);
    for (const resolve of waiters) resolve();
  }

  // xterm runs write callbacks inside its write loop, and a callback that
  // throws stops that loop for good: every later write, and with it every
  // flow acknowledgement, would wait behind a frozen view while liveness
  // keeps the connection open. A failed callback ends the attachment with a
  // notice instead, and the loop carries on.
  private guardedWriteCallback(generation: number, cause: FinalizeCause, callback: () => void): () => void {
    return () => {
      try {
        callback();
      } catch {
        try { this.options.port.finalize({ generation, cause }); } catch { /* the loop must still continue */ }
      }
    };
  }

  // An operational refusal relayed in-band by the front door. The transport
  // is still open and the attachment is still live: the only local state a
  // refusal touches is the Fit seal it answers, and the typing pause.
  operationalRefusal(generation: number, code: string): void {
    if (this.closed || generation !== this.generation) return;
    if (refusalReleasesFit(code) && this.fitPending) {
      this.settleVerticalFitSeal();
      this.updateGeometryControl();
    }
    if (refusalPausesTyping(code)) {
      this.pauseTyping();
      return;
    }
    this.showRefusalNotice(unifiedRefusalNotice(code));
  }

  // The result of the INPUT frames through `through` on this generation's
  // socket. Results arrive in order and always advance; anything else is a
  // peer protocol violation.
  inputResult(generation: number, through: number, code: InputResultCode): void {
    const inputs = this.inputs;
    if (this.closed || generation !== this.generation || inputs.generation !== generation || inputs.retired) return;
    if (through <= inputs.settled || through > inputs.sent) {
      this.options.port.finalize({ generation, cause: "MALFORMED_FRAME" });
      return;
    }
    inputs.settled = through;
    let includesUserInput = false;
    for (const ordinal of inputs.userOrdinals) {
      if (ordinal <= through) {
        includesUserInput = true;
        inputs.userOrdinals.delete(ordinal);
      }
    }
    const delivery = inputDelivery(code);
    for (const [ordinal, deliver] of inputs.waiting) {
      if (ordinal > through) break;
      inputs.waiting.delete(ordinal);
      deliver(delivery);
    }
    if (code === "") return;
    if (refusalPausesTyping(code)) {
      if (includesUserInput) {
        this.pauseTyping();
      } else {
        // Only automated non-user protocol replies (focus reports, CPR/DA
        // queries, mouse reports) were refused: zero operator typing was lost.
        // Do not lock out typing; quietly clear the broker's pause state once
        // pending terminal writes finish and flush their flow ACK.
        this.scheduleSilentInputResume(generation);
      }
      return;
    }
    if (!includesUserInput && code === "input_refused") return;
    this.showRefusalNotice(unifiedRefusalNotice(code));
  }

  // When a socket ends or the page leaves it (a session switch, destroy),
  // the INPUT frames it has no result for may or may not have reached the
  // terminal. Nothing resends them: a waiting composer Insert is told, and for
  // anything else the operator is told once. Retiring twice does nothing.
  private retireInput(notify: boolean): void {
    const inputs = this.inputs;
    if (inputs.retired) return;
    inputs.retired = true;
    inputs.settled = inputs.sent;
    const waiting = [...inputs.waiting.values()];
    let unansweredUserOutsideComposer = 0;
    for (const ordinal of inputs.userOrdinals) {
      if (!inputs.waiting.has(ordinal)) unansweredUserOutsideComposer++;
    }
    inputs.userOrdinals.clear();
    inputs.waiting.clear();
    for (const deliver of waiting) deliver("uncertain");
    if (notify && unansweredUserOutsideComposer > 0) {
      if (this.typingPaused) this.setTypingPaused(true, true);
      else this.showStickyNotice(INPUT_UNCERTAIN_NOTICE);
    }
  }

  // Typing paused. The broker refused a keystroke because this page was far
  // behind the session, so whatever the operator types next would reach the
  // shell without its beginning — and a pause in typing is not a command
  // boundary. The page therefore drops every keystroke, paste and Insert
  // (sendInput, and composerAvailability for the composer) until the operator
  // marks the boundary by pressing Resume typing. Nothing typed before it is
  // replayed; a page that is still behind has its next keystroke refused and
  // pauses again. Refusals for keys already in flight land while paused and
  // change nothing.
  //
  // The pause belongs to the session on screen, not to one socket. A
  // reconnect of the same session keeps it, because the operator has not yet
  // seen that their typing was lost and a new socket does not change that;
  // its notice stands aside only while the reconnect or failure surface is up
  // (see the stylesheet). Only Resume typing, a session switch
  // (replaceSessionPresentation) or closing the page (destroy) clears it.
  // True while a Control terminal is currently dropping direct human input
  // (pre-admission/reconnecting before CONTROL, or a pending resize/width refit).
  isInputGated(): boolean {
    if (this.closed || this.options.capabilityMode !== "control") return false;
    // A failure card means no grant is coming, unless its Take control was just
    // pressed: the card stays up until the claim is answered.
    if (!this.noticePanel.hidden && !this.takeoverPending) return false;
    return !this.prepared || !this.committed || !this.controlGranted
      || this.pendingRefit !== undefined || this.fitPending || this.refitPending;
  }

  // Host-driven safety hook when the operator typed into a pending host surface
  // (such as a connecting/waking/reconnecting workspace cell header or <body>
  // during startup or geometry refit) before input can safely be delivered.
  notePendingHumanInputDropped(): void {
    if (!this.isInputGated()) return;
    this.pauseTyping();
  }

  private pauseTyping(): void {
    this.pendingProtocolReplies.length = 0;
    this.clearSilentInputResume();
    if (this.typingPaused) return;
    // One surface per fact: the paused notice takes over a pending "check that
    // it arrived", which would otherwise leave while typing is still off.
    const uncertain = this.pendingStickyNotice === INPUT_UNCERTAIN_NOTICE;
    if (uncertain) this.hideRefusalNotice(true);
    this.setTypingPaused(true, uncertain);
    this.updateGeometryControl();
  }

  private clearSilentInputResume(): void {
    this.silentResumePending = false;
    this.silentResumeAttempts = 0;
    this.silentResumeGeneration = 0;
    if (this.silentResumeTimer !== undefined) {
      browserTransportLivenessRuntime.clearTimeout(this.silentResumeTimer);
      this.silentResumeTimer = undefined;
    }
  }

  private scheduleSilentInputResume(generation: number): void {
    if (this.closed || this.typingPaused || this.options.capabilityMode !== "control") return;
    if (generation !== this.generation || !this.committed || !this.controlGranted) return;
    // Never auto-resume while any human input ordinal is still unsettled or any
    // resume request is already in flight on this generation.
    if (this.inputs.userOrdinals.size > 0 || this.resumeInFlightQueue.length > 0) return;
    const request = this.options.port.requestInputResume;
    if (request === undefined) return;
    if (this.silentResumeGeneration !== generation) {
      this.clearSilentInputResume();
      this.silentResumeGeneration = generation;
    }
    if (this.silentResumePending || this.silentResumeTimer !== undefined) return;
    const attempt = (): void => {
      if (this.closed || this.typingPaused || generation !== this.generation || !this.committed || !this.controlGranted) return;
      if (this.inputs.userOrdinals.size > 0 || this.resumeInFlightQueue.length > 0) return;
      if (this.writesInFlight > 0) {
        this.writeDrainWaiters.push(() => {
          if (!this.closed && !this.typingPaused && generation === this.generation) attempt();
        });
        return;
      }
      if (this.silentResumePending) return;
      const result = request.call(this.options.port, generation);
      if (result === "ACCEPTED") {
        this.silentResumePending = true;
        this.resumeInFlightQueue.push("silent");
        this.silentResumeAttempts += 1;
      } else if (result === "SATURATED" && this.silentResumeAttempts < 4) {
        this.silentResumeAttempts += 1;
        this.silentResumeTimer = browserTransportLivenessRuntime.setTimeout(() => {
          this.silentResumeTimer = undefined;
          attempt();
        }, 250);
      }
    };
    attempt();
  }

  private resumeTyping(): void {
    if (this.closed || this.options.capabilityMode !== "control" || !this.typingPaused || this.typingResumePending) return;
    this.clearSilentInputResume();
    if (this.options.port.requestInputResume === undefined) {
      this.setTypingPaused(false);
      this.updateGeometryControl();
      this.focusTerminalPreservingKeyboard();
      return;
    }
    // One press is enough. It stays pending until the broker can answer it, and
    // a key typed after it (sendInput) or a lost connection withdraws it.
    this.typingResumePending = true;
    this.pausedResumeButton.setAttribute("aria-disabled", "true");
    this.pausedResumeButton.textContent = "Resuming…";
    this.focusTerminalPreservingKeyboard();
    this.requestTypingResume();
  }

  // Also called by the first MODE, for a press made while history was loading.
  private requestTypingResume(): void {
    if (this.closed || !this.typingResumePending || !this.committed || !this.controlGranted) return;
    // Serialize resume requests: if a prior silent or cancelled manual resume is
    // still awaiting its broker reply, wait for it to drain before sending ours.
    if (this.resumeInFlightQueue.length > 0) return;
    if (this.options.port.requestInputResume?.(this.generation) === "ACCEPTED") {
      this.resumeInFlightQueue.push("manual");
    } else {
      this.retryTypingResume();
    }
  }

  private retryTypingResume(): void {
    if (this.typingResumeTimer !== undefined) clearTimeout(this.typingResumeTimer);
    this.typingResumeTimer = setTimeout(() => {
      this.typingResumeTimer = undefined;
      this.requestTypingResume();
    }, TYPING_RESUME_RETRY_MS);
  }

  inputResumeResult(generation: number, outcome: InputResumeOutcome): void {
    if (this.closed || generation !== this.generation) return;
    const kind = this.resumeInFlightQueue.shift();
    if (kind === undefined) return;
    if (kind === "silent") {
      this.silentResumePending = false;
      if (this.typingPaused) {
        if (this.typingResumePending && this.resumeInFlightQueue.length === 0) {
          this.requestTypingResume();
        }
        return;
      }
      if (outcome === "resumed") {
        this.clearSilentInputResume();
        return;
      }
      if (this.silentResumeAttempts < 4 && this.silentResumeTimer === undefined && this.inputs.userOrdinals.size === 0) {
        this.silentResumeTimer = browserTransportLivenessRuntime.setTimeout(() => {
          this.silentResumeTimer = undefined;
          this.scheduleSilentInputResume(generation);
        }, 500);
      }
      return;
    }
    if (kind === "cancelled") {
      if (this.typingPaused && this.typingResumePending && this.resumeInFlightQueue.length === 0) {
        this.requestTypingResume();
      }
      return;
    }
    // kind === "manual": only clear a human typing pause when still pending.
    if (!this.typingPaused || !this.typingResumePending) return;
    if (outcome !== "resumed") {
      this.retryTypingResume();
      return;
    }
    this.setTypingPaused(false);
    this.updateGeometryControl();
  }

  private resetTypingResumePending(): void {
    if (this.typingResumeTimer !== undefined) clearTimeout(this.typingResumeTimer);
    this.typingResumeTimer = undefined;
    this.typingResumePending = false;
    for (let i = 0; i < this.resumeInFlightQueue.length; i += 1) {
      if (this.resumeInFlightQueue[i] === "manual") this.resumeInFlightQueue[i] = "cancelled";
    }
    this.pausedResumeButton.removeAttribute("aria-disabled");
    this.pausedResumeButton.textContent = "Resume typing";
  }

  private setTypingPaused(paused: boolean, uncertain = false): void {
    this.resetTypingResumePending();
    this.typingPaused = paused;
    this.pausedUncertain = paused && uncertain;
    this.pausedMessage.textContent = paused ? unifiedPausedNotice(uncertain) : "";
    if (paused) this.pausedNotice.dataset.refusalCode = "input_paused";
    else delete this.pausedNotice.dataset.refusalCode;
    this.pausedNotice.hidden = !paused;
    this.renderSessionTag();
  }

  private showRefusalNotice(text: string): void {
    if (this.closed) return;
    if (this.refusalTimer !== undefined) clearTimeout(this.refusalTimer);
    this.refusalStrip.textContent = text;
    this.refusalStrip.hidden = false;
    this.refusalTimer = setTimeout(() => {
      this.refusalTimer = undefined;
      if (!this.closed) this.hideRefusalNotice();
    }, REFUSAL_NOTICE_MS);
  }

  // Sticky uncertainty / dropped-input feedback: stays pending while the pane
  // is hidden or parked, survives follow-up transient disconnects, and only
  // starts its auto-dismiss clock once actually visible to the operator.
  private showStickyNotice(text: string): void {
    if (this.closed) return;
    // Delivery uncertainty outranks secondary sticky notices (such as resize
    // drop counts): never overwrite a pending uncertainty warning.
    if (this.pendingStickyNotice === INPUT_UNCERTAIN_NOTICE && text !== INPUT_UNCERTAIN_NOTICE) return;
    this.pendingStickyNotice = text;
    if (this.refusalTimer !== undefined) {
      clearTimeout(this.refusalTimer);
      this.refusalTimer = undefined;
    }
    this.refusalStrip.textContent = text;
    this.refusalStrip.hidden = false;
    this.armStickyNoticeDismiss();
    this.renderSessionTag();
  }

  private armStickyNoticeDismiss(): void {
    // Its clock runs only while the operator can act on it: on screen, and with
    // the terminal they must check caught up again. The first MODE calls this.
    if (!this.pendingStickyNotice || this.refusalStrip.textContent !== this.pendingStickyNotice || this.connectionPhase() !== "live"
      || !this.presented || document.visibilityState !== "visible") return;
    if (this.refusalTimer !== undefined) clearTimeout(this.refusalTimer);
    const expected = this.pendingStickyNotice;
    this.refusalTimer = setTimeout(() => {
      this.refusalTimer = undefined;
      if (this.closed || this.pendingStickyNotice !== expected) return;
      if (this.connectionPhase() !== "live" || !this.presented || document.visibilityState !== "visible") return;
      this.pendingStickyNotice = undefined;
      this.refusalStrip.hidden = true;
      this.refusalStrip.textContent = "";
      this.renderSessionTag();
    }, REFUSAL_NOTICE_MS);
  }

  private pauseStickyNoticeDismiss(): void {
    if (!this.pendingStickyNotice || this.refusalStrip.textContent !== this.pendingStickyNotice) return;
    if (this.refusalTimer !== undefined) {
      clearTimeout(this.refusalTimer);
      this.refusalTimer = undefined;
    }
  }

  private hideRefusalNotice(clearSticky = false): void {
    if (clearSticky) this.pendingStickyNotice = undefined;
    if (this.refusalTimer !== undefined) {
      clearTimeout(this.refusalTimer);
      this.refusalTimer = undefined;
    }
    if (this.pendingStickyNotice) {
      this.refusalStrip.textContent = this.pendingStickyNotice;
      this.refusalStrip.hidden = false;
      this.armStickyNoticeDismiss();
      return;
    }
    this.refusalStrip.hidden = true;
    this.refusalStrip.textContent = "";
  }

  reconnectStatus(status: ReconnectStatus): void {
    if (this.closed) return;
    // The strip this method writes is one of the dot's three inputs, so the
    // tag is re-derived after every branch below.
    try {
      this.applyReconnectStatus(status);
    } finally {
      if (!this.closed) this.renderSessionTag();
    }
  }

  private applyReconnectStatus(status: ReconnectStatus): void {
    switch (status.state) {
      case "CONNECTED":
        this.endQuietResume(false);
        this.connectionStatus.textContent = "";
        return;
      case "WAITING":
      case "ATTEMPTING": {
        // A probe under the OFFLINE notice leaves the page as the operator
        // arranged it: overlays closed when the connection was lost, and
        // anything opened since (the switcher, details) stays open.
        if (this.shownNotice !== "reconnect_offline") this.closePresentationOverlays();
        const name = this.sessionName;
        const base = name ? `Reconnecting to ${name}…` : "Reconnecting…";
        const message = `${base} (attempt ${status.attempt})`;
        if (this.quietResumeActive && status.attempt <= 1) {
          this.quietResumePendingStatus = message;
          return;
        }
        this.endQuietResume(false);
        this.connectionStatus.textContent = message;
        return;
      }
      case "OFFLINE":
        // The failure card covers Stop and Cancel even while probes continue.
        this.setControlGranted(false);
        this.endQuietResume(false);
        // Automatic attempts continue; the notice says so and offers an
        // immediate one. A probe that failed again only clears its strip.
        if (this.shownNotice === "reconnect_offline") {
          this.connectionStatus.textContent = "";
          return;
        }
        this.showFailureNotice("reconnect_offline");
        return;
      case "EXHAUSTED":
        this.setControlGranted(false);
        this.endQuietResume(false);
        this.showFailureNotice(status.reason ?? "reconnect_exhausted");
        return;
      case "DETACHED":
        this.endQuietResume(false);
        if (status.reason === "page_hidden") {
          // Deliberate suspension (Cool Pool park / bfcache) released our own
          // lease or abandoned an in-progress reconnect cleanly; never carry
          // stale auto-takeover eligibility or prior claim intent into restore.
          this.controlLostAt = undefined;
          this.claimIntent = false;
          this.autoTakeoverAttempts = 0;
        }
        // Either this page asked for the detach (the notice is already up) or
        // the app is unmounting; nothing to render.
        return;
    }
  }

  private showFailureNotice(reason: string): void {
    this.dropVeil();
    const code = boundedUnifiedReason(reason);
    this.reconnectButton.hidden = this.options.port.attachAgain === undefined || !UNIFIED_RECONNECTABLE_NOTICES.has(code);
    this.reconnectButton.disabled = false;
    this.closePresentationOverlays();
    this.selectRestoreKeyboard = false;
    this.exitSelectMode();
    this.restoreKeyboardOnCommit = false;
    // A typed terminal failure replaces initial loading; a pane must never
    // expose a blank shell or claim it is still replaying after refusal.
    this.loadingPanel.hidden = true;
    const notice = unifiedCloseNotice(code);
    this.noticeHeadline.textContent = notice.headline;
    this.noticeDetail.textContent = notice.detail;
    this.noticeCode.textContent = `code: ${code}`;
    const claimable = UNIFIED_TAKEOVER_REASONS.has(code)
      && this.options.capabilityMode === "control"
      && this.options.takeControl !== undefined
      && this.options.port.takeControl !== undefined;
    this.takeControlButton.hidden = !claimable;
    this.takeControlButton.disabled = false;
    this.takeControlButton.textContent = "Take control here";
    if (!this.takeoverPending) this.emitTakeoverState(Object.freeze({ status: "idle" }));
    const canObserve = claimable && this.watchReadOnlyPolicy !== undefined;
    this.watchReadOnlyLink.hidden = !canObserve;
    if (canObserve && this.watchReadOnlyPolicy) {
      this.watchReadOnlyLink.href = this.watchReadOnlyPolicy.href();
    } else {
      this.watchReadOnlyLink.removeAttribute("href");
    }
    this.noticePanel.hidden = false;
    this.shownNotice = code;
    this.pauseStickyNoticeDismiss();
    this.connectionStatus.textContent = "";
    this.renderSessionTag();
  }

  private hideFailureNotice(): void {
    this.noticePanel.hidden = true;
    this.shownNotice = undefined;
    this.armStickyNoticeDismiss();
    this.renderSessionTag();
  }

  // Mirrors the legacy page's claim flow: trusted click only, one claim in
  // flight, source-based when a PREPARE has named one, and a refusal renders
  // its closed code on the button rather than dead-ending.
  private onTakeControlClick(event: MouseEvent): void {
    if (!event.isTrusted) return;
    this.claimControl(false);
  }

  // A host-driven manual claim (a workspace cell's own "Take control"
  // affordance): the same path as the notice button — one claim in
  // flight, source-based once a PREPARE has named one.
  requestControlTakeover(): void {
    this.claimControl(false);
  }

  // Cancels any in-flight takeover claim when the pane suspends or parks so a
  // delayed takeover reply can never reopen a parked socket in the background.
  cancelPendingTakeover(): void {
    if (!this.takeoverPending && !this.takeoverController) return;
    this.endpointOperation += 1;
    this.takeoverController?.abort();
    this.takeoverController = undefined;
    this.takeoverPending = false;
    if (!this.closed) {
      this.takeControlButton.disabled = false;
      this.takeControlButton.textContent = "Take control here";
      this.emitTakeoverState(Object.freeze({ status: "idle" }));
    }
  }

  private emitTakeoverState(state: TakeoverUIState): void {
    try { this.options.onTakeoverState?.(state); } catch { /* observation has no product authority */ }
  }

  // The controller calls this inside its one synchronous identity commit,
  // before it opens the target endpoint. It seals A input immediately,
  // cancels A-only takeover work, flushes/rescopes the draft and image
  // authority, and clears the one renderer without replacing it.
  replaceSessionPresentation(value: Readonly<{
    sessionName: string;
    aliasLabel?: string;
    composerStorageScope: string;
    preferenceScope?: string;
    historyRows?: ScrollbackRows;
    panePath?: string;
    panePathKnown?: boolean;
    stageImage?: (file: File, signal: AbortSignal) => Promise<ComposerStagedImage>;
  }>): void {
    if (this.closed) return;
    this.claimIntent = true;
    this.controlLostAt = undefined;
    this.formattedPreview?.close();
    this.closePresentationOverlays();
    this.hideRefusalNotice(true);
    this.exitSelectMode();
    this.readerSplit.reset();
    this.endpointOperation += 1;
    this.takeoverController?.abort();
    this.takeoverController = undefined;
    this.takeoverPending = false;
    this.emitTakeoverState(Object.freeze({ status: "idle" }));
    this.sessionName = value.sessionName;
    this.sessionAlias = value.aliasLabel;
    this.renameEditing = false;
    this.renameInput.value = this.renameInput.defaultValue = value.sessionName;
    this.renameStatus.textContent = "";
    this.aliasEditing = false;
    this.aliasCurrentSession = undefined;
    this.aliasSaved = this.aliasBaseline = undefined;
    this.aliasInput.value = this.aliasInput.defaultValue = "";
    this.aliasStatus.textContent = "";
    this.renderRenameControls();
    this.renderAliasControls();
    this.sessionDraftScope = value.composerStorageScope;
    this.scrollbackScope = value.composerStorageScope;
    this.preferenceScope = value.preferenceScope;
    this.abortPanePathRefresh();
    this.panePathLastAttemptMs = 0;
    this.panePathStatus = value.panePathKnown || value.panePath !== undefined ? "known" : "unknown";
    this.relativeStatVerifier.clear();
    this.setPanePath(value.panePath);
    this.syncFilesToolbarButton();
    // The old session's input is settled before the composer changes scope.
    this.retireInput(true);
    this.clearToast();
    readComposerHeightOverrideWithFallback(this.fontScope(), this.legacyFontScope());
    this.composer?.rescope(value.composerStorageScope, value.stageImage, this.fontScope());
    this.prepared = undefined;
    this.committed = false;
    this.setControlGranted(false);
    this.modeReceived = false;
    this.modeFrameSeen = false;
    this.modeOrderSerial++;
    this.pendingProtocolReplies.length = 0;
    this.clearSilentInputResume();
    this.resumeInFlightQueue.length = 0;
    if (this.searchOpen) this.closeSearch(false);
    // Catch-up failures describe the previous session's history, and so does
    // a typing pause: the typing it reported was lost in that session.
    this.catchUpFailures = 0;
    this.setTypingPaused(false);
    this.fitPending = false;
    // A session identity commit is the terminal owner for a pending refit on
    // the previous incarnation. The replacement's later COMMIT must never
    // settle or inherit that operation's input-drop accounting.
	this.settlePendingRefit();
    this.replaying = false;
    this.veilEligible = false;
    this.dropVeil();
    this.knownSource = undefined;
    this.resumePoint = undefined;
    this.pendingResumeStream = undefined;
    this.resumeOffer = undefined;
    this.discardBacklogCoalesce();
    this.resetEvictionTracking();
    this.terminalBufferVersion += 1;
    this.terminal.reset();
    this.terminalCursorHidden = false;
    this.staleFocusAfterKeyboardClose = false;
    this.readerSplit.reset();
    this.fitWidthChipDismissedKey = "";
    this.fitWidthChip.hidden = true;
    this.applyScrollbackRows(value.historyRows ?? readTerminalScrollbackRowsWithFallback(this.preferenceScope ?? this.scrollbackScope, this.scrollbackScope));
    const prevResolvedFont = this.resolvedFont();
    this.fontOverride = readTerminalFontOverrideWithFallback(this.fontScope(), this.legacyFontScope());
    readComposerHeightOverrideWithFallback(this.fontScope(), this.legacyFontScope());
    const nextResolvedFont = this.resolvedFont();
    this.syncFontPresentation();
    if (!resolvedTerminalFontEqual(prevResolvedFont, nextResolvedFont)) {
      if (nextResolvedFont.kind === "fit") this.autoFitFont();
      else this.applyFontSize(nextResolvedFont.px, this.captureAnchor());
    }
    // The transcript has just been cleared and the new session has not
    // committed anything yet, so the viewport is blank. Restore the same
    // honest loading surface a first attach shows — named for the session
    // now being awaited — and take down the previous session's terminal
    // notice, which described a session this pane no longer holds. The
    // accepted COMMIT hides the surface again on the ordinary path, and a
    // typed failure replaces it, exactly as on first attach.
    this.loadingIdentityLabel.textContent = value.sessionName || "Unified terminal";
    this.hideFailureNotice();
    this.loadingPanel.hidden = false;
    this.updateGeometryControl();
    this.identityAgents.reset();
    this.setAgentBadge(undefined, undefined);
    this.setIdentityInfo(this.options.sessionSwitch === undefined);
    this.identitySessionSwitcher?.render();
  }

  sessionSwitchState(): Readonly<{
    transcriptOwner: string | null;
    draftScope: string | null;
    admission: Readonly<{ prepared: boolean; committed: boolean; controlGranted: boolean }>;
  }> {
    return Object.freeze({
      transcriptOwner: this.sessionName ?? null,
      draftScope: this.sessionDraftScope,
      admission: Object.freeze({ prepared: this.prepared !== undefined, committed: this.committed, controlGranted: this.controlGranted }),
    });
  }

  failSessionSwitch(reason: string): void {
    this.options.port.detach?.(reason);
    this.showFailureNotice(reason);
  }

  // The control-takeover claim, shared by the manual button and the automatic
  // cross-device reopen. Manual claims surface progress and refusals on the
  // button; automatic claims surface them on the reconnecting strip and fall
  // back to the manual affordance if the claim itself fails, so an auto path
  // can never strand the page.
  private claimControl(auto: boolean): void {
    if (this.closed || this.takeoverPending || !this.options.takeControl || !this.options.port.takeControl) return;
    this.takeoverPending = true;
    if (auto) {
      this.hideFailureNotice();
      this.setTransientConnectionStatus(this.reconnectingText());
    } else {
      this.takeControlButton.disabled = true;
      this.takeControlButton.textContent = "Taking control…";
      this.emitTakeoverState(Object.freeze({ status: "pending" }));
    }
    const controller = new AbortController();
    const operation = this.endpointOperation;
    const reclaimOnly = auto && !this.claimIntent;
    if (reclaimOnly) this.emitTakeoverState(Object.freeze({ status: "reclaiming" }));
    this.takeoverController = controller;
    void this.options.takeControl(this.knownSource, controller.signal, reclaimOnly ? Object.freeze({ reclaimOnly: true }) : undefined).then((endpoint) => {
      if (controller.signal.aborted || operation !== this.endpointOperation) return;
      this.takeoverController = undefined;
      this.takeoverPending = false;
      if (this.closed) return;
      this.emitTakeoverState(Object.freeze({ status: "idle" }));
      this.hideFailureNotice();
      // The COMMIT this claim leads to displaced whoever held the lease.
      this.admittedViaTakeover = true;
      this.options.port.takeControl?.(endpoint);
    }).catch((error: unknown) => {
      if (controller.signal.aborted || operation !== this.endpointOperation) return;
      this.takeoverController = undefined;
      this.takeoverPending = false;
      if (this.closed) return;
      const code = error instanceof Error && /^[a-z][a-z0-9_]{0,63}$/.test(error.message) ? error.message : "takeover_unavailable";
      if (auto) {
        // The automatic claim could not be made; offer the manual affordance
        // rather than loop or dead-end silently.
        this.setControlGranted(false);
        this.emitTakeoverState(Object.freeze({ status: "idle" }));
        this.connectionStatus.textContent = "";
        this.showFailureNotice("lease_held");
      } else {
        this.takeControlButton.textContent = `Takeover unavailable · ${code}`;
        this.takeControlButton.disabled = false;
        this.emitTakeoverState(Object.freeze({ status: "failed", code }));
      }
    });
  }

  destroy(): void {
    if (this.closed) return;
    if (this.volatileConfirmDialog) {
      const dlg = this.volatileConfirmDialog;
      this.volatileConfirmDialog = undefined;
      try { dlg.close("cancel"); } catch { dlg.remove(); }
    }
    this.formattedPreview?.close();
    this.retireInput(false);
	this.settlePendingRefit();
    this.selectRestoreKeyboard = false;
    this.exitSelectMode();
    // Restore every reusable presentation node before the controller becomes
    // closed; disclosure cleanup must run before the page becomes unavailable.
    this.closePresentationOverlays();
    this.closed = true;
    this.veilEligible = false;
    this.dropVeil();
    this.hideRefusalNotice(true);
    this.discardBacklogCoalesce();
    window.clearTimeout(this.historyNoticeTimer);
    this.historyNoticeTimer = undefined;
    this.endpointOperation += 1;
    this.takeoverController?.abort();
    this.takeoverController = undefined;
    this.sessionInventoryAbort?.abort();
    this.sessionInventoryAbort = undefined;
    this.sessionFavoritesAbort?.abort();
    this.sessionFavoritesAbort = undefined;
    this.restoreKeyboardOnCommit = false;
    this.stopHistoryDragScroll();
    this.historyDrag = undefined;
    this.resetEvictionTracking();
    this.historyBackdrop.dispose();
    this.readerSplit.dispose();
    this.endQuietResume(false);
    this.pendingProtocolReplies.length = 0;
    this.clearSilentInputResume();
    this.resumeInFlightQueue.length = 0;
    this.modeOrderSerial++;
    this.linkUI.dispose();
    this.cancelRelativeHover();
    this.relativeActionToken += 1;
    this.abortPanePathRefresh();
    this.relativeStatVerifier.clear();
    this.closeSearch(false);
    this.liveSearchLayer.remove();
    this.liveLinkLayer.remove();
    this.clipboardPanel?.dispose();
    this.identityAgents.dispose();
    this.sharedAgentEditDrafts.clear();
    this.agentsMenu?.dispose();
    this.agentsMenu = undefined;
    this.preferenceSubscription?.dispose();
    this.preferenceSubscription = undefined;
    for (const feedback of this.copyFeedback.values()) feedback.dispose();
    this.copyFeedback.clear();
    this.copyAnnouncementAttempts.clear();
    // Before terminal teardown: destroy() flushes any pending draft to
    // storage and detaches the composer's own observers and listeners.
    this.composer?.destroy();
    if (this.refusalTimer !== undefined) clearTimeout(this.refusalTimer);
    this.setTypingPaused(false);
    this.clearToast();
    if (this.nativeInputTimer !== undefined) window.clearTimeout(this.nativeInputTimer);
    this.nativeInputTimer = undefined;
    if (this.reconcileFrame !== undefined) cancelAnimationFrame(this.reconcileFrame);
    if (this.autoFitFrame !== undefined) cancelAnimationFrame(this.autoFitFrame);
    this.autoFitFrame = undefined;
    if (this.fontSizeFrame !== undefined) cancelAnimationFrame(this.fontSizeFrame);
    this.fontSizeFrame = undefined;
    if (this.keysResizeFrame !== undefined) cancelAnimationFrame(this.keysResizeFrame);
    this.keysResizeFrame = undefined;
    this.cancelLiveScrollSync();
    this.lastQueuedWrite = undefined;
    this.resolveWriteDrainWaiters();
    this.resizeObserver.disconnect();
    for (const dispose of this.terminalDisposables.splice(0)) dispose.dispose();
    for (const cleanup of this.cleanupListeners.splice(0)) cleanup();
    // Before terminal.dispose(): removing the sole sentinel needs the textarea.
    this.iosBackspace.destroy();
    this.terminal.dispose();
    this.options.port.destroy?.();
  }

  private registerCopyFeedback(
    button: HTMLButtonElement,
    glyph: string,
    readyLabel: string,
    trailingLabel = "",
  ): void {
    const existingGlyph = button.querySelector<HTMLElement>(".persea-unified-sheet__glyph");
    const glyphNode = existingGlyph ?? document.createElement("span");
    glyphNode.classList.add("persea-copy-feedback__glyph");
    glyphNode.textContent = glyph;
    glyphNode.setAttribute("aria-hidden", "true");
    if (existingGlyph === null && trailingLabel === "") {
      button.replaceChildren(glyphNode);
    } else if (existingGlyph === null) {
      const label = document.createElement("span");
      label.className = "persea-copy-feedback__label";
      label.textContent = trailingLabel;
      button.replaceChildren(glyphNode, label);
    }
    const feedback = new CopyFeedback((state: CopyFeedbackState) => {
      button.dataset.copyState = state;
      glyphNode.textContent = state === "done" ? "✓" : state === "failed" ? "✗" : glyph;
      const label = state === "done" ? "Copied" : state === "failed" ? "Copy failed" : readyLabel;
      button.title = label;
      button.setAttribute("aria-label", label);
    });
    this.copyFeedback.set(button, feedback);
  }

  private setCopyReady(button: HTMLButtonElement, ready: boolean): void {
    this.copyFeedback.get(button)?.setReady(ready);
  }

  private selectionChanged(button: HTMLButtonElement, ready: boolean): void {
    this.copyFeedback.get(button)?.selectionChanged(ready);
  }

  private flashCopy(button: HTMLButtonElement, copied: boolean): void {
    this.copyFeedback.get(button)?.flash(copied);
  }

  private beginCopy(button: HTMLButtonElement): number {
    return this.copyFeedback.get(button)?.beginAttempt() ?? 0;
  }

  private settleCopy(button: HTMLButtonElement, attempt: number, copied: boolean): void {
    this.copyFeedback.get(button)?.settleAttempt(attempt, copied);
  }

  private announceCopy(region: HTMLElement, message: string): void {
    const attempt = (this.copyAnnouncementAttempts.get(region) ?? 0) + 1;
    this.copyAnnouncementAttempts.set(region, attempt);
    region.textContent = "";
    queueMicrotask(() => {
      if (!this.closed && attempt === this.copyAnnouncementAttempts.get(region)) region.textContent = message;
    });
  }

  private acceptPrepare(frame: Prepare): void {
    if (frame.history.length !== 0 || frame.kind === "HISTORY") {
      this.options.port.finalize({ generation: this.generation, cause: "ADMISSION_INVARIANT" });
      return;
    }
    if (frame.kind === "RESIZE") {
      // A committed geometry event, carried in the same ordered stream as
      // output. It is not an admission: the transcript, the cursor, the
      // selection and the reader's scroll position all have to survive it.
      const active = this.prepared;
      if (!active || !this.committed || frame.source !== active.source || frame.epoch !== active.epoch || frame.cut !== active.cut) {
        this.options.port.finalize({ generation: this.generation, cause: "ACTIVE_TUPLE_MISMATCH" });
        return;
      }
      // It applies after the output before it has been parsed, never under
      // it. A superseded generation's geometry still keeps its output
      // company; its successor resets or continues from what that leaves.
      const generation = this.generation;
      this.geometryQueued++;
      this.inOrder(generation, "LIVE_WRITE_FAILED", "", () => {
        this.geometryQueued--;
        if (this.closed) return;
        if (generation !== this.generation) {
          this.applyTerminalGeometry(frame.columns, frame.rows);
          this.advanceResume(generation, frame.position, 0);
          return;
        }
        this.applyCommittedGeometry(frame);
        this.advanceResume(generation, frame.position, 0);
      });
      return;
    }
    // A resumed admission continues the terminal from the position this
    // page offered. Anything else is a broken promise: the attachment ends,
    // and with the point gone the next one replays the whole stream.
    if (frame.resumed && !this.resumeHolds(frame)) {
      this.resumePoint = undefined;
      this.pendingResumeStream = undefined;
      this.resumeOffer = undefined;
      this.options.port.finalize({ generation: this.generation, cause: "ADMISSION_INVARIANT" });
      return;
    }
	const pendingRefit = this.pendingRefit;
	if (pendingRefit && this.endpointOperation === pendingRefit.predecessorEndpointOperation
	  && this.generation !== pendingRefit.predecessorGeneration) {
	  if (
	    pendingRefit.uncertain
	    && pendingRefit.awaitingSuccessor
	    && pendingRefit.successorSource === ""
	    && frame.source !== ""
	    && frame.source !== pendingRefit.predecessorSource
	  ) {
	    // The refit HTTP response was lost after the broker already committed
	    // the successor generation and closed the predecessor with generation_refit.
	    // Accept the authoritative successor source instead of faulting with
	    // ACTIVE_TUPLE_MISMATCH.
	    pendingRefit.successorSource = frame.source;
	  }
	  if (!pendingRefit.awaitingSuccessor || pendingRefit.successorSource === "" || frame.source !== pendingRefit.successorSource) {
		this.options.port.finalize({ generation: this.generation, cause: "ACTIVE_TUPLE_MISMATCH" });
		return;
	  }
	  const expected = Object.freeze({ generation: this.generation, source: frame.source, epoch: frame.epoch, cut: frame.cut });
	  if (pendingRefit.expected === undefined) pendingRefit.expected = expected;
	}
    this.prepared = frame;
    this.committed = false;
    this.setControlGranted("pending");
    this.modeReceived = false;
    this.modeFrameSeen = false;
    this.modeOrderSerial++;
    this.pendingProtocolReplies.length = 0;
    this.clearSilentInputResume();
    this.backlogScrollSyncDeferred = false;
    this.syncOutputScrollDeferred = false;
    this.fitPending = false;
    this.knownSource = frame.source;
    // A fresh admission supersedes any earlier failure surface.
    this.hideFailureNotice();
    this.connectionStatus.textContent = "";
    this.options.rememberSource(frame.source);
    this.replaying = true;
    const generation = this.generation;
    if (frame.resumed) {
      // The terminal already shows everything before the offered position,
      // at the geometry in force there; the replay and the backlog continue
      // it. The transcript, the reader's scroll position and the selection
      // all stay.
      const stream = frame.stream!, at = frame.position!;
      // Until the replay is parsed the terminal is between two positions.
      this.resumePoint = undefined;
      this.pendingResumeStream = undefined;
      this.resumeOffer = undefined;
      this.inOrder(generation, "REPLAY_FAILED", frame.replay, () => {
        this.replaying = false;
        if (this.prepared !== frame || this.closed) return;
        this.resumePoint = Object.freeze({ stream, seq: at.seq, offset: at.offset, generation });
        const decision = this.liveScrollDecision();
        this.syncNativeScroll(decision.followTail, decision.anchor);
        this.updateGeometryControl();
        this.send({ type: "READY", version: 1, source: frame.source, epoch: frame.epoch, cut: frame.cut });
      });
      return;
    }
    // The terminal is about to be reset: nothing it shows is a position.
    this.scrollBottomButton.hidden = true;
    this.setFormulaChip(false);
    this.staleFocusAfterKeyboardClose = false;
    this.resumePoint = undefined;
    this.pendingResumeStream = undefined;
    this.resumeOffer = undefined;
    this.projectedRow = -1;
    this.parkedAnchor = undefined;
    this.lastLiveTailTop = undefined;
    this.followingTail = true;
    this.normalAnchor = { bufferType: "normal", row: 0, fraction: 0, scalarRemainder: 0, following: true };
    // Reset exactly once per admission, after everything queued before it
    // has been parsed, then size to the generation's birth geometry. Replay
    // re-derives the current geometry from the committed events that follow,
    // in the order the live session produced them, so a reload wraps its
    // lines the same way the live screen did. reset() keeps xterm's parser
    // and UTF-8 decoder state, so CAN first ends any sequence or character a
    // lost connection cut short. It is written as a byte: output is bytes,
    // and only the byte decoder holds a cut character.
    this.inOrder(generation, "REPLAY_FAILED", CANCEL, () => {
      if (this.prepared !== frame || this.closed) return;
      if (this.veilEl !== undefined) {
        // Keep the original frozen screen and its original hard deadline if a
        // second disconnect arrives before the previous veil released.
        this.cancelVeilRelease();
      } else if (
        this.veilEligible
        && this.presented
        && document.visibilityState === "visible"
        && !this.selectMode
        && this.pendingRefit === undefined
        && this.loadingPanel.hidden
        && this.noticePanel.hidden
      ) {
        this.veilEligible = false;
        this.engageVeil();
      } else {
        this.veilEligible = false;
      }
      this.resetEvictionTracking();
      this.historyBackdrop.hide();
      this.readerSplit.reset();
      this.terminalBufferVersion += 1;
      this.terminal.reset();
      this.terminalCursorHidden = false;
      this.applyTerminalGeometry(frame.columns, frame.rows);
    });
    this.inOrder(generation, "REPLAY_FAILED", frame.replay, () => {
      this.replaying = false;
      if (this.prepared !== frame || this.closed) return;
      const at = frame.position;
      if (frame.stream !== undefined && at !== undefined
        && (at.offset === frame.replay.byteLength || (frame.compacted === true && at.seq > 0 && at.offset >= frame.replay.byteLength))) {
        this.resumePoint = Object.freeze({ stream: frame.stream, seq: at.seq, offset: at.offset, generation });
        this.pendingResumeStream = undefined;
      } else if (frame.stream !== undefined && frame.compacted === true && at === undefined) {
        this.resumePoint = undefined;
        this.pendingResumeStream = Object.freeze({ stream: frame.stream, generation });
      } else {
        this.resumePoint = undefined;
        this.pendingResumeStream = undefined;
      }
      this.syncNativeScroll(true);
      // The resize observer can run against the seed grid before admission.
      // Fit again with the admitted geometry after xterm has painted it.
      requestAnimationFrame(() => this.autoFitFont());
      this.updateGeometryControl();
      this.send({ type: "READY", version: 1, source: frame.source, epoch: frame.epoch, cut: frame.cut });
    });
  }

  // applyCommittedGeometry is the mid-session path, and it is deliberately not
  // the admission path: it must never call reset(). Both the normal and the
  // alternate buffer participate in a public xterm resize.
  private applyCommittedGeometry(frame: Prepare): void {
    const anchor = this.captureAnchor();
    this.applyTerminalGeometry(frame.columns, frame.rows);
    this.settleVerticalFitSeal();
    this.syncNativeScroll(anchor.following, anchor);
    this.updateGeometryControl();
  }

  // Moves the resume point past a frame the terminal has just parsed: output
  // moves the offset by exactly its bytes, a geometry moves only the
  // sequence. A frame of another generation, without a position, or that
  // does not follow the point leaves the page unable to say where it stands;
  // what it shows is still right.
  private advanceResume(generation: number, position: StreamPosition | undefined, bytes: number): void {
    const point = this.resumePoint;
    if (!point) {
      const pending = this.pendingResumeStream;
      if (!pending) return;
      if (generation !== pending.generation) {
        this.pendingResumeStream = undefined;
        return;
      }
      if (position === undefined) return;
      this.pendingResumeStream = undefined;
      if (position.seq > 0) {
        this.resumePoint = Object.freeze({ stream: pending.stream, seq: position.seq, offset: position.offset, generation });
      }
      return;
    }
    const follows = position !== undefined && generation === point.generation && position.offset === point.offset + bytes
      && (bytes === 0 ? position.seq > point.seq : position.seq >= point.seq);
    this.resumePoint = follows ? Object.freeze({ stream: point.stream, seq: position.seq, offset: position.offset, generation }) : undefined;
  }

  // Whether a resumed admission continues exactly what the terminal shows:
  // the point is still the one this page offered, nothing is queued to the
  // terminal, the geometry is the one in force there, and the replay follows
  // the offered position.
  private resumeHolds(frame: Prepare): boolean {
    const offer = this.resumeOffer, point = this.resumePoint, at = frame.position;
    return offer !== undefined && point !== undefined && at !== undefined && this.writesInFlight === 0
      && point.stream === offer.stream && point.seq === offer.seq && point.offset === offer.offset
      && frame.stream === offer.stream && frame.columns === this.committedColumns && frame.rows === this.committedRows
      && at.offset === offer.offset + frame.replay.byteLength && (frame.replay.byteLength === 0 ? at.seq === offer.seq : at.seq > offer.seq);
  }

  // Brief bounded drain before building a reconnect or takeover endpoint: if
  // the last LIVE frame or an in-flight resumed PREPARE replay is still
  // finishing xterm parsing, waiting briefly lets resumePoint settle so
  // resumeProtocol() can offer the exact cursor instead of forcing a full replay.
  flushAndHasIdleWrites(): boolean {
    this.flushBacklogCoalesce();
    return !this.closed && this.writesInFlight === 0;
  }

  waitForWritesToDrain(maxWaitMs = 250, signal?: AbortSignal): Promise<void> {
    this.flushBacklogCoalesce();
    if (this.closed || this.writesInFlight === 0 || signal?.aborted || maxWaitMs <= 0) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        signal?.removeEventListener("abort", finish);
        const index = this.writeDrainWaiters.indexOf(finish);
        if (index >= 0) this.writeDrainWaiters.splice(index, 1);
        resolve();
      };
      this.writeDrainWaiters.push(finish);
      signal?.addEventListener("abort", finish, { once: true });
      timer = setTimeout(finish, maxWaitMs);
    });
  }

  // The resume subprotocol for a new endpoint. It is offered only while the
  // terminal has parsed everything queued to it, so the point is exactly
  // what it shows, and the offer is frozen for the admission to match.
  resumeProtocol(): string | undefined {
    const point = this.resumePoint;
    const offer = point && this.writesInFlight === 0 ? Object.freeze({ stream: point.stream, seq: point.seq, offset: point.offset }) : undefined;
    this.resumeOffer = offer;
    return offer && `persea-resume.${offer.stream}.${offer.seq}.${offer.offset}`;
  }

  // A history reload asks for the whole stream again.
  forgetResumePoint(): void {
    this.veilEligible = false;
    this.dropVeil();
    this.resumePoint = undefined;
    this.pendingResumeStream = undefined;
    this.resumeOffer = undefined;
  }

  private engageVeil(): void {
    if (
      this.closed
      || !this.presented
      || document.visibilityState !== "visible"
      || this.selectMode
      || this.veilEl !== undefined
    ) return;
    try {
      const vpWidth = this.viewport.clientWidth;
      const vpHeight = this.viewport.clientHeight;
      if (vpWidth <= 0 || vpHeight <= 0) return;
      const liveRows = this.host.querySelector<HTMLElement>(".xterm-rows");
      if (!liveRows || (liveRows.children.length === 0 && this.historyBackdrop.element.hidden)) return;
      const zoom = this.localZoomFactor();
      const z = zoom > 0 && Number.isFinite(zoom) ? zoom : 1;
      const stageRect = this.stage.getBoundingClientRect();
      const vpRect = this.viewport.getBoundingClientRect();
      const vpLeft = (vpRect.left - stageRect.left) / z + this.viewport.clientLeft;
      const vpTop = (vpRect.top - stageRect.top) / z + this.viewport.clientTop;
      const scrollTop = this.viewport.scrollTop;
      const scrollLeft = this.viewport.scrollLeft;
      const rowsStyle = getComputedStyle(liveRows);
      const gridWidthVar = getComputedStyle(this.viewport).getPropertyValue("--persea-unified-grid-width").trim();

      const veil = this.viewport.cloneNode(true) as HTMLDivElement;
      for (const node of Array.from(veil.querySelectorAll(
        "style, textarea, .xterm-helpers, .xterm-accessibility, .xterm-char-measure-element, .persea-unified-growth-probe, .xterm-scrollable-element > .scrollbar",
      ))) {
        node.remove();
      }
      veil.removeAttribute("id");
      veil.removeAttribute("tabindex");
      for (const el of Array.from(veil.querySelectorAll("[id], [tabindex]"))) {
        el.removeAttribute("id");
        el.removeAttribute("tabindex");
      }
      veil.classList.remove("persea-unified-scroll");
      veil.classList.add("persea-unified-veil");
      for (const screen of Array.from(veil.querySelectorAll(".xterm-screen"))) {
        screen.classList.remove("xterm-screen");
        screen.classList.add("persea-unified-veil__screen");
      }
      for (const clonedRows of Array.from(veil.querySelectorAll<HTMLElement>(".xterm-rows"))) {
        clonedRows.style.fontFamily = rowsStyle.fontFamily;
        clonedRows.style.fontSize = rowsStyle.fontSize;
        clonedRows.style.lineHeight = rowsStyle.lineHeight;
        clonedRows.style.letterSpacing = rowsStyle.letterSpacing;
        clonedRows.style.color = rowsStyle.color;
      }
      if (gridWidthVar) {
        veil.style.setProperty("--persea-unified-grid-width", gridWidthVar);
      }
      veil.style.left = `${vpLeft}px`;
      veil.style.top = `${vpTop}px`;
      veil.style.width = `${vpWidth}px`;
      veil.style.height = `${vpHeight}px`;
      veil.setAttribute("aria-hidden", "true");
      veil.inert = true;
      veil.dataset.perseaVeil = "active";
      this.veilEl = veil;
      this.stage.append(veil);
      veil.scrollTop = scrollTop;
      veil.scrollLeft = scrollLeft;
      this.veilHardTimer = window.setTimeout(() => this.dropVeil(), VEIL_HARD_CAP_MS);
    } catch {
      this.dropVeil();
    }
  }

  private cancelVeilRelease(): void {
    this.veilAwaitingSyncOutput = false;
    if (this.veilReleaseFrame1 !== undefined) {
      cancelAnimationFrame(this.veilReleaseFrame1);
      this.veilReleaseFrame1 = undefined;
    }
    if (this.veilReleaseFrame2 !== undefined) {
      cancelAnimationFrame(this.veilReleaseFrame2);
      this.veilReleaseFrame2 = undefined;
    }
  }

  private scheduleVeilReleaseFrames(generation: number): void {
    this.cancelVeilRelease();
    if (this.closed || this.veilEl === undefined || generation !== this.generation) return;
    this.veilReleaseFrame1 = requestAnimationFrame(() => {
      this.veilReleaseFrame1 = undefined;
      if (this.closed || this.veilEl === undefined || generation !== this.generation) return;
      this.veilReleaseFrame2 = requestAnimationFrame(() => {
        this.veilReleaseFrame2 = undefined;
        if (this.closed || this.veilEl === undefined || generation !== this.generation) return;
        this.dropVeil();
      });
    });
  }

  private dropVeil(): void {
    this.cancelVeilRelease();
    if (this.veilHardTimer !== undefined) {
      window.clearTimeout(this.veilHardTimer);
      this.veilHardTimer = undefined;
    }
    if (this.veilEl !== undefined) {
      this.veilEl.remove();
      this.veilEl = undefined;
    }
  }

  private applyTerminalGeometry(columns: number, rows: number): void {
    this.projectedBufferVersion = -1;
    this.committedColumns = columns;
    this.committedRows = rows;
    if (this.terminal.cols !== columns || this.terminal.rows !== rows) {
      this.finishHistoryDrag(false);
      this.selectionAnchor = undefined;
      this.terminal.resize(columns, rows);
      this.syncEvictionOffset();
      this.historyBackdrop.invalidate();
    }
  }

  // --- explicit vertical fit ------------------------------------------------

  // --- the session tag --------------------------------------------------
  //
  // One derivation, read live on every render from the state the rest of the
  // page already keeps: the failure notice, the reconnect strip, and the
  // admission triple (prepared / committed / replaying). Nothing is latched
  // and no second state machine exists, so the dot cannot contradict the
  // strip or the notice it sits above.
  private connectionPhase(): "live" | "pending" | "down" {
    if (this.closed) return "down";
    if (!this.noticePanel.hidden) return "down";
    if (this.connectionStatus.textContent !== "") return "pending";
    if (this.prepared !== undefined && this.committed && !this.replaying && this.modeReceived) return "live";
    return "pending";
  }

  /**
   * Suppresses transient "Reconnecting… (attempt 1)" chrome for a bounded grace
   * window during an intentional Cool Pool workspace restore. If catch-up takes
   * longer than `graceMs` or falls through to attempt 2+, the honest status
   * surfaces automatically. Input remains honestly pending until MODE(CONTROL).
   */
  beginQuietResume(graceMs = 1_500): void {
    if (this.closed) return;
    this.endQuietResume(false);
    this.quietResumeActive = true;
    this.quietResumePendingStatus = undefined;
    this.connectionStatus.textContent = "";
    this.quietResumeTimer = window.setTimeout(() => {
      this.quietResumeTimer = undefined;
      if (!this.closed && this.quietResumeActive) {
        this.endQuietResume(true);
      }
    }, Math.max(0, graceMs));
    this.renderSessionTag();
  }

  private setTransientConnectionStatus(message: string): void {
    if (this.quietResumeActive) {
      this.quietResumePendingStatus = message;
      return;
    }
    this.connectionStatus.textContent = message;
  }

  private endQuietResume(flushPending: boolean): void {
    if (this.quietResumeTimer !== undefined) {
      window.clearTimeout(this.quietResumeTimer);
      this.quietResumeTimer = undefined;
    }
    const pending = this.quietResumePendingStatus;
    this.quietResumePendingStatus = undefined;
    if (!this.quietResumeActive) return;
    this.quietResumeActive = false;
    if (flushPending && pending && !this.closed && !this.committed) {
      this.connectionStatus.textContent = pending;
    }
    if (!this.closed) this.renderSessionTag();
  }

  setFilePreviewUrl(rawUrl: string | undefined): void {
    if (this.closed) return;
    this.filePreviewUrl = rawUrl ? parseSafeHttpUrl(rawUrl) : undefined;
  }

  setFileBrowserCapabilities(realms: readonly string[] | undefined, paneRealm?: string): void {
    if (this.closed) return;
    this.fileBrowserRealms = realms ? Object.freeze([...realms]) : Object.freeze([]);
    if (paneRealm !== undefined) this.paneRealm = paneRealm;
    this.syncFilesToolbarButton();
    this.composer?.refreshAttachmentPreview();
  }

  setPanePath(panePath: string | undefined): void {
    if (this.closed) return;
    const normalized = normalizeAbsoluteDirPath(panePath);
    this.panePathUpdatedAtMs = Date.now();
    this.panePathStatus = "known";
    if (this.panePath === normalized) return;
    this.panePath = normalized;
    if (!this.panePathRefreshInFlight) {
      this.relativeActionToken += 1;
      this.linkUI.hidePill();
    }
    this.cancelRelativeHover();
    this.clearLinkHoverState();
  }

  abortPanePathRefresh(): void {
    this.panePathRefreshAbort?.abort();
    this.panePathRefreshAbort = undefined;
    this.panePathRefreshInFlight = undefined;
  }

  private runCoalescedPanePathRefresh(): Promise<
    Readonly<{ status: "ok"; panePath: string | undefined } | { status: "missing" } | { status: "error" }>
  > {
    if (this.closed || !this.options.refreshPanePath) {
      return Promise.resolve(Object.freeze({ status: "missing" as const }));
    }
    if (this.panePathRefreshInFlight) return this.panePathRefreshInFlight;
    this.panePathLastAttemptMs = Date.now();
    const abort = new AbortController();
    this.panePathRefreshAbort = abort;
    const promise = this.options.refreshPanePath(abort.signal)
      .then((res) => {
        if (this.closed || abort.signal.aborted) {
          return Object.freeze({ status: "error" as const });
        }
        if (res.status === "ok" || res.status === "missing") {
          this.panePathStatus = "known";
        } else if (this.panePathStatus !== "known") {
          this.panePathStatus = "transient_error";
        }
        return res;
      })
      .catch(() => {
        if (!this.closed && this.panePathStatus !== "known") {
          this.panePathStatus = "transient_error";
        }
        return Object.freeze({ status: "error" as const });
      })
      .finally(() => {
        if (this.panePathRefreshAbort === abort) this.panePathRefreshAbort = undefined;
        if (this.panePathRefreshInFlight === promise) this.panePathRefreshInFlight = undefined;
      });
    this.panePathRefreshInFlight = promise;
    return promise;
  }

  private syncFilesToolbarButton(): void {
    const realm = this.currentFileBrowserRealm();
    if (realm) {
      void ensureRealmHomeDirLoaded(realm);
    }
    const available = !this.workspaceCellMode
      && Boolean(this.onBrowseFilesCb)
      && realm !== undefined;
    if (this.filesToolbarBtn) this.filesToolbarBtn.hidden = !available;
    if (this.browseFilesTile) this.browseFilesTile.hidden = !available;
  }

  private syncNotesToolbarButton(): void {
    const available = !this.workspaceCellMode
      && Boolean(this.onOpenNotesCb)
      && this.noteRealms.length > 0;
    if (this.notesToolbarBtn) this.notesToolbarBtn.hidden = !available;
    if (this.notesTile) this.notesTile.hidden = !available;
  }

  setQuickShellState(state: UnifiedQuickShellUIState): void {
    if (this.closed) return;
    const previous = this.quickShellState;
    this.quickShellState = Object.freeze({ ...state });
    this.syncQuickShellControls();
    this.syncQuickShellPreview();
    if ((state.available !== previous.available || state.shownScope !== previous.shownScope) && this.sessionInventory?.ephemeralAgents?.length) {
      this.syncStandaloneAgentsState(this.sessionInventory);
      this.agentsMenu?.sync();
    } else if (this.agentsMenu?.isOpen()) {
      this.agentsMenu.sync();
    }
    if (!this.identityDetails.hidden) this.identitySessionSwitcher?.render();
  }

  /** Shows which quick shell the agent under the pointer runs in: the drawer marks it, or its button does. */
  private syncQuickShellPreview(): void {
    const behindButton = this.quickShellState.preview?.(this.previewedQuickShell);
    if (behindButton) this.quickShellToolbarBtn?.setAttribute("data-qs-agent-preview", "true");
    else this.quickShellToolbarBtn?.removeAttribute("data-qs-agent-preview");
  }

  /** An editor beside this terminal closed, or takes text again or no longer, which the open agent lists show. */
  syncAgentLists(): void {
    if (this.closed) return;
    if (this.agentsMenu?.isOpen()) this.agentsMenu.sync();
    if (!this.identityDetails.hidden) this.identitySessionSwitcher?.render();
  }

  private syncQuickShellControls(): void {
    const state = this.quickShellState;
    const available = !this.workspaceCellMode && Boolean(this.onQuickShellCb) && state.available;
    const phonePosture = workspacePosture(stablePostureEnvironment(window)) === "phone";
    const count = state.liveCount;
    if (this.quickShellToolbarBtn) {
      this.quickShellToolbarBtn.hidden = !available || phonePosture;
      this.quickShellToolbarBtn.setAttribute("aria-pressed", String(available && state.open));
      this.quickShellToolbarBtn.dataset.quickShellLive = available && state.live ? "true" : "false";
      if (this.quickShellToolbarDot) this.quickShellToolbarDot.hidden = !(available && state.live);
      if (this.quickShellToolbarCount) {
        const showCount = available && count >= 2;
        this.quickShellToolbarCount.hidden = !showCount;
        this.quickShellToolbarCount.textContent = showCount ? String(count) : "";
      }
      const label = state.open
        ? "Minimize quick shell"
        : state.minimized && state.live
          ? (count > 1 ? `Resume quick shell (${count} running)` : "Resume quick shell (running)")
          : "Open quick shell";
      this.quickShellToolbarBtn.setAttribute("aria-label", label);
      this.quickShellToolbarBtn.title = label;
    }
    if (this.quickShellTile) {
      this.quickShellTile.hidden = !available;
      this.quickShellTile.dataset.quickShellLive = available && state.live ? "true" : "false";
      const labelEl = this.quickShellTile.querySelector<HTMLElement>(".persea-unified-sheet__label");
      const reasonEl = this.quickShellTile.querySelector<HTMLElement>(".persea-unified-sheet__reason");
      const tileLabel = state.minimized && state.live
        ? (count > 1 ? `Resume quick shell (${count})` : "Resume quick shell")
        : "Quick shell";
      const tileReason = state.open
        ? "Open"
        : state.minimized && state.live
          ? (count > 1 ? `${count} running` : "Running")
          : "";
      const persistenceCopy = state.detachedTtlSeconds && state.detachedTtlSeconds > 0
        ? `auto-cleaned ~${state.detachedTtlSeconds >= 3600 && state.detachedTtlSeconds % 3600 === 0
          ? `${state.detachedTtlSeconds / 3600}h`
          : state.detachedTtlSeconds >= 60
            ? `${Math.round(state.detachedTtlSeconds / 60)}m`
            : `${state.detachedTtlSeconds}s`} after all tabs detach`
        : "stays running until scrapped, exited, or kept";
      const tileTitle = state.open
        ? "Quick shell (open)"
        : state.minimized && state.live
          ? `Resume quick shell \u2014 ${persistenceCopy}`
          : `Open quick shell \u2014 ${persistenceCopy}`;
      if (labelEl) labelEl.textContent = tileLabel;
      if (reasonEl) reasonEl.textContent = tileReason;
      this.quickShellTile.title = tileTitle;
      this.quickShellTile.setAttribute("aria-label", tileLabel);
    }
    if (available && state.minimized && state.live) {
      this.quickActionsToggle.dataset.quickShellLive = "true";
      const label = count > 1
        ? `Quick actions (${count} quick shells minimized)`
        : "Quick actions (quick shell minimized)";
      this.quickActionsToggle.title = label;
      this.quickActionsToggle.setAttribute("aria-label", label);
    } else {
      delete this.quickActionsToggle.dataset.quickShellLive;
      this.quickActionsToggle.title = "Quick actions";
      this.quickActionsToggle.setAttribute("aria-label", "Quick actions");
    }
  }

  private activateResolvedLink(
    item: Readonly<{ url: string; kind: "url" | "file"; file?: FileLinkTarget }>,
    clientX?: number,
    activationToken?: number,
    focus = false,
  ): boolean {
    if (activationToken === undefined) {
      this.relativeActionToken += 1;
    }
    if (item.kind === "file" && item.file && this.notesRoot) {
      const classified = classifyNotesPath(item.file.path, item.file.realm ?? this.currentPaneRealm() ?? "", {
        notesRoot: this.notesRoot,
        noteRealms: this.noteRealms,
      });
      if (classified.kind === "restricted") {
        this.showToast(restrictedNotesMessage(classified.reason), 2_200);
        return true;
      }
    }
    if (item.kind === "file" && item.file?.realm && this.onOpenFileCb) {
      const anchor = clientX !== undefined || activationToken !== undefined || focus
        ? Object.freeze({
          ...(clientX !== undefined ? { clientX } : {}),
          ...(activationToken !== undefined ? { activationToken } : {}),
          ...(focus ? { focus } : {}),
        })
        : undefined;
      if (this.onOpenFileCb(item.file, anchor)) {
        return true;
      }
    }
    openSafeExternalUrl(item.url);
    return true;
  }

  private currentPaneRealm(): string | undefined {
    const scopeRealm = this.sessionDraftScope ? sessionScopeIdentity(this.sessionDraftScope)?.realm : undefined;
    return scopeRealm ?? this.paneRealm;
  }

  private currentFileBrowserRealm(): string | undefined {
    const realm = this.currentPaneRealm();
    return realm && this.fileBrowserRealms.includes(realm) ? realm : undefined;
  }

  // A composer chip opens the same preview as a click on the path once it is
  // in the terminal.
  private openStagedAttachment(path: string, event: MouseEvent): void {
    const realm = this.currentFileBrowserRealm();
    const resolved = realm ? this.buildResolvedRelativeTarget(realm, { path }) : undefined;
    if (this.closed || !resolved) return;
    // On a phone the preview covers the page; the draft's keyboard would stay
    // up and cover the preview.
    if (window.matchMedia?.("(pointer: coarse)").matches && document.activeElement === this.composer?.textarea) {
      this.composer?.textarea.blur();
    }
    const fromKeyboard = event.detail === 0;
    this.activateResolvedLink(resolved, fromKeyboard ? undefined : event.clientX, undefined, fromKeyboard);
  }

  /** Where the operator worked last: in an editor beside this terminal, in its Composer, or in that of the quick shell. */
  private insertDestination(): AgentInsertTarget | undefined {
    if (this.closed) return undefined;
    const editor = this.insertEditors.current();
    if (editor) return editor.target();
    if (!this.composer) return undefined;
    const quickShell = this.quickShellState.insert;
    if (quickShell?.engaged()) return quickShell.target();
    const realm = this.currentPaneRealm();
    if (!realm) return undefined;
    const scope = this.options.sessionSwitch?.currentDraftScope()
      ?? this.sessionDraftScope
      ?? `op:${this.endpointOperation}`;
    const source = this.prepared?.source;
    return Object.freeze({ realm, ...(source ? { source } : {}), scope });
  }

  private currentInsertTarget(): AgentInsertTarget | undefined {
    return this.insertEditors.stamp(this.insertDestination());
  }

  private insertDisabledTitle(): string | undefined {
    if (this.insertEditors.current()) return EDITOR_INSERT_DISABLED_TITLE;
    return this.quickShellState.insert?.engaged() ? QUICK_SHELL_INSERT_DISABLED_TITLE : undefined;
  }

  private insertAgentRef(text: string, expectedScope: string | undefined, beforeFocus: () => void): AgentRefInsertResult {
    const target = this.insertDestination();
    if (!target || this.insertEditors.stamp(target)?.scope !== expectedScope || behindDialog(document)) return "target_changed";
    const editor = this.insertEditors.current();
    if (editor) return editor.insert(text, beforeFocus);
    const quickShell = this.quickShellState.insert;
    if (quickShell?.engaged()) return quickShell.insert(text, target.scope, { placement: "inline", beforeFocus });
    return this.stageComposerText(text, { focus: true, placement: "inline", beforeFocus });
  }

  private linkResolveOptions(): LinkResolveOptions | undefined {
    const realm = this.currentPaneRealm();
    const hasBuiltIn = Boolean(realm && this.fileBrowserRealms.includes(realm));
    const hasNotes = Boolean(realm && this.notesRoot && this.noteRealms.includes(realm));
    if (!hasBuiltIn && !hasNotes && !this.filePreviewUrl) return undefined;
    const homeDir = hasBuiltIn && realm ? getRealmHomeDir(realm) : undefined;
    if (hasBuiltIn && realm && !homeDir) {
      void ensureRealmHomeDirLoaded(realm);
    }
    const notesCtx = this.notesRoot ? { notesRoot: this.notesRoot, noteRealms: this.noteRealms } : undefined;
    const allowPanePath = Boolean(
      this.panePath
      && (hasBuiltIn || (hasNotes && isNotesDirPath(this.panePath, realm, notesCtx))),
    );
    return Object.freeze({
      ...((hasBuiltIn || hasNotes) && realm ? { realm } : {}),
      ...(hasBuiltIn ? { fileBrowserRealms: this.fileBrowserRealms } : {}),
      ...(this.notesRoot ? { notesRoot: this.notesRoot, noteRealms: this.noteRealms } : {}),
      ...(allowPanePath && this.panePath ? { panePath: this.panePath } : {}),
      ...(homeDir ? { homeDir } : {}),
      ...(this.filePreviewUrl ? { filePreviewUrl: this.filePreviewUrl } : {}),
    });
  }

  private isLinkBaseFresh(link: Readonly<{ home?: true }>): boolean {
    return link.home === true || Date.now() - this.panePathUpdatedAtMs < PANE_PATH_ACTIVATION_MAX_AGE_MS;
  }

  private buildResolvedRelativeTarget(
    realm: string,
    target: FileLinkTarget,
  ): Readonly<{ url: string; raw: string; copyText: string; kind: "file"; file: FileLinkTarget }> | undefined {
    const { col: _omittedCol, ...lineOnly } = target;
    const boundTarget: FileLinkTarget = Object.freeze({ ...lineOnly, realm });
    const builtInUrl = buildBuiltInFileUrl(realm, boundTarget);
    if (!builtInUrl) return undefined;
    return Object.freeze({
      url: builtInUrl,
      raw: formatFileLinkLabel(boundTarget),
      copyText: boundTarget.path,
      kind: "file" as const,
      file: boundTarget,
    });
  }

  private async verifyAndResolveRelativeLink(
    item: Readonly<{ url: string; raw?: string; copyText?: string; kind: "url" | "file"; file?: FileLinkTarget; relative?: true; home?: true; relativeText?: string }>,
    allowRefresh: boolean,
  ): Promise<
    Readonly<
      | { kind: "ok"; resolved: Readonly<{ url: string; raw: string; copyText: string; kind: "file"; file: FileLinkTarget }> }
      | { kind: "missing" }
      | { kind: "forbidden" }
      | { kind: "error" }
      | { kind: "aborted" }
    >
  > {
    if (this.closed || item.kind !== "file" || !item.file?.realm) return Object.freeze({ kind: "missing" as const });
    const realm = item.file.realm;
    const hasFiles = this.fileBrowserRealms.includes(realm);
    const hasNotes = Boolean(this.notesRoot && this.noteRealms.includes(realm));
    if (!hasFiles && !hasNotes) return Object.freeze({ kind: "missing" as const });

    let activeFile: FileLinkTarget = item.file;
    let refreshedThisCall = false;

    const tryRefreshPanePath = async (minIntervalMs: number): Promise<boolean> => {
      if (item.home || !allowRefresh || !item.relativeText || !this.options.refreshPanePath) return false;
      if (Date.now() - this.panePathLastAttemptMs < minIntervalMs && !this.panePathRefreshInFlight) return false;
      refreshedThisCall = true;
      const res = await this.runCoalescedPanePathRefresh();
      if (this.closed || res.status !== "ok" || !res.panePath) return false;
      const rebased = parseRelativePathCandidate(item.relativeText, res.panePath);
      if (!rebased) return false;
      const changed = rebased.path !== activeFile.path;
      activeFile = Object.freeze({ ...rebased, realm });
      return changed;
    };

    // On explicit activation, refresh an aged working-directory observation
    // BEFORE accepting a positive stat so a routine `cd` between two folders
    // that both contain `README.md` opens the current directory's file.
    // Home-expanded (`~/...`) links are anchored to the realm home directory and
    // never depend on pane cwd.
    if (!item.home && allowRefresh && Date.now() - this.panePathUpdatedAtMs >= PANE_PATH_ACTIVATION_MAX_AGE_MS) {
      await tryRefreshPanePath(PANE_PATH_REFRESH_MIN_INTERVAL_MS);
      if (this.closed) return Object.freeze({ kind: "aborted" as const });
    }

    const isAllowedForRealmCapabilities = (target: FileLinkTarget): boolean => {
      if (hasFiles) return true;
      if (!this.notesRoot) return false;
      const classified = classifyNotesPath(target.path, realm, {
        notesRoot: this.notesRoot,
        noteRealms: this.noteRealms,
      });
      return classified.kind === "note" || classified.kind === "noteAsset";
    };

    const verifyOnce = (target: FileLinkTarget): Promise<StatVerifyResult> => {
      if (!isAllowedForRealmCapabilities(target)) {
        return Promise.resolve("missing");
      }
      return this.relativeStatVerifier.verify(realm, target.path, {
        bypassMissCache: allowRefresh,
        priority: allowRefresh ? "action" : "hover",
      });
    };

    let statResult = await verifyOnce(activeFile);
    if (this.closed || statResult === "aborted") return Object.freeze({ kind: "aborted" as const });
    if (statMatchesTarget(statResult, activeFile)) {
      const resolved = this.buildResolvedRelativeTarget(realm, activeFile);
      return resolved ? Object.freeze({ kind: "ok" as const, resolved }) : Object.freeze({ kind: "missing" as const });
    }
    if (statResult === "error") return Object.freeze({ kind: "error" as const });
    if (statResult === "forbidden") return Object.freeze({ kind: "forbidden" as const });

    // Only retry directory refresh on an actual miss (or file-vs-dir mismatch),
    // never on 403/5xx outages, and honor the refresh throttle.
    if (!item.home && allowRefresh && !refreshedThisCall) {
      const changedDir = await tryRefreshPanePath(PANE_PATH_REFRESH_MIN_INTERVAL_MS);
      if (this.closed) return Object.freeze({ kind: "aborted" as const });
      if (changedDir) {
        statResult = await verifyOnce(activeFile);
        if (this.closed || statResult === "aborted") return Object.freeze({ kind: "aborted" as const });
        if (statMatchesTarget(statResult, activeFile)) {
          const resolved = this.buildResolvedRelativeTarget(realm, activeFile);
          return resolved ? Object.freeze({ kind: "ok" as const, resolved }) : Object.freeze({ kind: "missing" as const });
        }
        if (statResult === "error") return Object.freeze({ kind: "error" as const });
        if (statResult === "forbidden") return Object.freeze({ kind: "forbidden" as const });
      }
    }

    // After any working-directory refresh retry, if a missing relative target
    // still resolves to a valid Note in this realm's Notes directory, route it
    // to NotesDrawer so it can recover local drafts or report "Note not found or deleted."
    if (allowRefresh && statResult === "missing" && this.notesRoot) {
      const classified = classifyNotesPath(activeFile.path, realm, {
        notesRoot: this.notesRoot,
        noteRealms: this.noteRealms,
      });
      if (classified.kind === "note") {
        const resolved = this.buildResolvedRelativeTarget(realm, activeFile);
        if (resolved) return Object.freeze({ kind: "ok" as const, resolved });
      }
    }
    return Object.freeze({ kind: "missing" as const });
  }

  private activateRelativeLinkAsync(
    item: Readonly<{ url: string; raw?: string; copyText?: string; kind: "url" | "file"; file?: FileLinkTarget; relative?: true; home?: true; relativeText?: string }>,
    clientX?: number,
  ): void {
    const token = ++this.relativeActionToken;
    const drawerToken = this.beginFileActivationCb?.();
    const gen = this.generation;
    const selEpoch = this.selectEpoch;
    void this.verifyAndResolveRelativeLink(item, true).then((outcome) => {
      if (this.closed || !this.presented || token !== this.relativeActionToken || gen !== this.generation || selEpoch !== this.selectEpoch) return;
      if (outcome.kind === "ok") {
        this.activateResolvedLink(outcome.resolved, clientX, drawerToken);
      } else if (outcome.kind === "missing") {
        this.showToast(item.home ? "File not found" : "File not found in working directory", 2_000);
      } else if (outcome.kind === "forbidden") {
        this.showToast("Path is outside configured file-browser roots", 2_200);
      } else if (outcome.kind === "error") {
        this.showToast("Could not check file right now", 2_000);
      }
    });
  }

  setAgentBadge(badge: PaneAgentBadge | undefined, session: DashboardSession | undefined): void {
    if (this.closed) return;
    this.paneAgentBadge = badge;
    this.identityAgents.setLive(session, badge);
    if (!badge) {
      this.identityAgentBadge.hidden = true;
      delete this.identityAgentBadge.dataset.agentTone;
      delete this.identityAgentBadge.dataset.agentFinished;
      this.identityAgentBadge.textContent = "";
      this.identityAgentBadge.removeAttribute("aria-label");
      this.identityAgentBadge.removeAttribute("title");
      this.renderSessionTag();
      return;
    }
    this.identityAgentBadge.hidden = false;
    this.identityAgentBadge.textContent = badge.monogram;
    this.identityAgentBadge.dataset.agentTone = badge.tone;
    if (badge.finished) this.identityAgentBadge.dataset.agentFinished = "true";
    else delete this.identityAgentBadge.dataset.agentFinished;
    this.identityAgentBadge.setAttribute("aria-label", `${badge.providerLabel}, ${badge.stateLabel}`);
    this.identityAgentBadge.title = badge.tooltip;
    this.renderSessionTag();
  }

  private readinessState(phase: "live" | "pending" | "down"): Readonly<{ code: string; label: string }> {
    if (phase === "down") return Object.freeze({ code: "attention", label: "Disconnected" });
    if (this.pendingRefit?.uncertain || this.pendingStickyNotice !== undefined || this.pausedUncertain) {
      return Object.freeze({ code: "check_input", label: "Check last input" });
    }
    if (phase === "pending") {
      if (this.committed && !this.modeReceived) {
        return Object.freeze({ code: "catching_up", label: "Catching up" });
      }
      if (this.connectionStatus.textContent !== "") {
        return Object.freeze({ code: "reconnecting", label: "Reconnecting" });
      }
      return Object.freeze({ code: "connecting", label: "Connecting" });
    }
    if (this.controlGranted) return Object.freeze({ code: "control", label: "Control" });
    return Object.freeze({ code: "watching", label: "Watching" });
  }

  private renderSessionTag(): void {
    const phase = this.connectionPhase();
    const readiness = this.readinessState(phase);
    const name = this.sessionName === undefined || this.sessionName === "" ? "terminal" : this.sessionName;
    const alias = this.sessionAlias ?? "";
    const status = readiness.label;
    this.identityDot.dataset.state = phase;
    this.identityTag.dataset.readiness = readiness.code;
    this.identityName.textContent = name;
    this.identityAlias.textContent = alias;
    this.identityAlias.hidden = alias === "";
    const showBadge = readiness.code === "catching_up"
      || readiness.code === "watching"
      || readiness.code === "check_input"
      || readiness.code === "attention";
    this.identityReadiness.textContent = showBadge ? readiness.label : "";
    this.identityReadiness.hidden = !showBadge;
    this.identityReadiness.dataset.readiness = readiness.code;
    this.identityTag.dataset.hasAlias = String(alias !== "");
    if (window.location.pathname === "/terminal") {
      document.title = formatAttentionDocumentTitle(`${alias || name} · Persea Terminal`, this.standaloneAttentionCount);
    }
    // The dot is decoration; the state is in the accessible name, so nothing
    // here asks a reader to interpret a colour.
    const agentSpoken = this.paneAgentBadge
      ? `, ${this.paneAgentBadge.providerLabel} ${this.paneAgentBadge.stateLabel}`
      : "";
    const spoken = `Session ${name}${alias === "" ? "" : ` (${alias})`} \u2014 ${status}${agentSpoken}. Show session details`;
    this.identityTag.setAttribute("aria-label", spoken);
    this.identityTag.title = spoken;
    if (this.identityDetails.hidden) return;
    this.renderIdentityDetails(phase);
  }

  // The details an operator occasionally needs, none of which is worth row
  // width. Realm, server and session id are decoded from the draft scope this
  // page already holds; the size is the committed geometry, the same number
  // the readout renders. Anything the page does not hold is not listed at all;
  // an empty row would be a claim.
  private renderIdentityDetails(phase: "live" | "pending" | "down"): void {
    const scope = this.sessionDraftScope ? sessionScopeIdentity(this.sessionDraftScope) : undefined;
    const readiness = this.readinessState(phase);
    const rows: Array<readonly [string, string]> = [["Status", readiness.label]];
    if (scope) rows.push(["Server", `${scope.realm} \u00b7 ${scope.server}`]);
    const showAliasRow = !(this.options.aliasSession || this.options.sessionSwitch);
    if (this.sessionName) rows.push(["Session", this.sessionName]);
    if (this.sessionAlias && showAliasRow) rows.push(["Alias", this.sessionAlias]);
    if (scope) rows.push(["tmux ID", scope.sessionId]);
    if (this.committedColumns > 0 && this.committedRows > 0) {
      rows.push(["Size", `${this.committedColumns}\u00d7${this.committedRows}`]);
    }
    const key = rows.map(([term, value]) => `${term} ${value}`).join("");
    if (this.identityDetailsKey === key) return;
    this.identityDetailsKey = key;
    this.identityFacts.replaceChildren(...rows.map(([term, value]) => {
      const row = document.createElement("div");
      row.className = "persea-unified-identity__row";
      const term_ = document.createElement("dt");
      term_.textContent = term;
      const detail = document.createElement("dd");
      detail.textContent = value;
      row.append(term_, detail);
      return row;
    }));
  }

  private setIdentityInfo(open: boolean): void {
    if (this.identityInfoOpen === open) return;
    this.keyInteractionGeneration++;
    this.identityInfoOpen = open;
    this.identityInfoDrawer.hidden = !open;
    this.identityInfoToggle.setAttribute("aria-expanded", String(open));
    if (open) this.renderIdentityDetails(this.connectionPhase());
    this.identityAgents.setInfoVisible(!this.identityDetails.hidden && this.identityInfoOpen);
  }

  // Presentation only, exactly like the overflow popover: it writes its own
  // hidden flag and the tag's expanded state. The popover is positioned, so
  // opening it changes no box the ResizeObserver watches.
  private setIdentityDetails(open: boolean, coordinated = false): void {
    if (this.closed || this.identityDetails.hidden === !open) return;
    this.insertEditors.moveOn();
    // A press on a row of its session list belongs to the panel as shown.
    this.keyInteractionGeneration++;
    if (open && !coordinated) this.claimPopover("tag");
    if (!open) hideHeaderMenu(this.identityDetails);
    else {
      this.identityDetails.hidden = false;
      this.renderIdentityDetails(this.connectionPhase());
      if (this.options.aliasSession || this.options.sessionSwitch) void this.loadSessionInventory(true);
      showHeaderMenu(this.identityDetails);
    }
    if (!open) {
      this.identityAgents.onPopoverClose();
      this.identitySessionSwitcher?.onClose();
      this.setIdentityInfo(this.options.sessionSwitch === undefined);
    }
    if (open) this.identitySessionSwitcher?.onOpen();
    this.identityAgents.setInfoVisible(open && this.identityInfoOpen);
    this.identityTag.setAttribute("aria-expanded", open ? "true" : "false");
    if (!open && this.popoverOwner === "tag") this.popoverOwner = "none";
  }

  private updateGeometryControl(): void {
    if (this.closed) return;
    const readout = this.committedColumns > 0 && this.committedRows > 0
      ? `${this.committedColumns}\u00d7${this.committedRows}`
      : "";
    this.geometryReadout.textContent = readout;
    this.geometryReadout.setAttribute("aria-label", readout === "" ? "Text size and tmux size" : `Text size and tmux size, tmux ${readout}`);
    const fitRowsMeasurement = this.measureFitRows();
    const fitWidthMeasurement = this.measureFitColumns();
    const fitRowsAvailability = this.geometryAvailability("fit_rows", false, fitRowsMeasurement);
    const fitWidthAvailability = this.geometryAvailability("fit_width", false, fitWidthMeasurement);
    const fitRowsText = fitRowsMeasurement !== undefined
      ? (fitRowsMeasurement === this.committedRows ? `\u2195 Rows = ${fitRowsMeasurement}` : `\u2195 Rows \u2192 ${fitRowsMeasurement}`)
      : "\u2195 Fit rows";
    const fitRowsAria = fitRowsMeasurement !== undefined
      ? `Resize tmux to ${fitRowsMeasurement} rows`
      : "Resize tmux rows to fit";
    const fitWidthText = fitWidthMeasurement !== undefined
      ? (fitWidthMeasurement === this.committedColumns ? `\u2194 Cols = ${fitWidthMeasurement}` : `\u2194 Cols \u2192 ${fitWidthMeasurement}`)
      : "\u2194 Fit cols";
    const fitWidthAria = fitWidthMeasurement !== undefined
      ? `Resize tmux to ${fitWidthMeasurement} columns`
      : "Resize tmux width to fit";
    for (const form of this.geometryForms) {
      // A focus transfer can briefly leave the form unfocused. While Apply is
      // pending, the committed size is still old and must not replace its draft.
      if (!this.fitPending && !form.root.matches(":focus-within")) {
        form.columns.value = this.committedColumns > 0 ? String(this.committedColumns) : "";
        form.rows.value = this.committedRows > 0 ? String(this.committedRows) : "";
      }
      const known = this.committedColumns > 0 && this.committedRows > 0;
      form.columns.disabled = !known;
      form.rows.disabled = !known;
      const applyAvailability = this.geometryApplyAvailability(form);
      // Explainable actions remain native-focusable. aria-disabled paints the
      // state; the guarded activation below owns both pointer and keyboard
      // suppression and publishes the same bounded reason inside View.
      form.apply.disabled = false;
      form.apply.textContent = this.refitPending ? "Refitting…" : this.fitPending ? "Applying…" : "Apply";
      form.fitRows.disabled = false;
      form.fitWidth.disabled = false;
      form.fitRows.textContent = fitRowsText;
      form.fitRows.setAttribute("aria-label", fitRowsAria);
      form.fitWidth.textContent = fitWidthText;
      form.fitWidth.setAttribute("aria-label", fitWidthAria);
      this.renderGeometryAvailability(form.fitRows, fitRowsAvailability, "Resize tmux window height to fit this view (affects all clients)");
      this.renderGeometryAvailability(form.fitWidth, fitWidthAvailability,
        fitWidthMeasurement === undefined
          ? "Resize tmux window width to fit this view (affects all clients)"
          : `Rebuild this session at ${fitWidthMeasurement} columns to fit the visible width`);
      this.renderGeometryAvailability(form.apply, applyAvailability, "Apply the typed tmux rows and columns (affects all clients)");
      const currentAction = form.reason.dataset.action as UnifiedGeometryAction | undefined;
      if (currentAction !== undefined && !form.reason.hidden) {
        const current = currentAction === "fit_rows" ? fitRowsAvailability
          : currentAction === "fit_width" ? fitWidthAvailability : applyAvailability;
        if (current.enabled) this.clearGeometryReason(form);
        else form.reason.value = current.message;
      }
    }
    // Every availability-changing transition passes through here (commit,
    // transport loss, seal open/close, committed geometry), so this is the
    // composer's one refresh choke point.
    this.composer?.refreshAvailability();
    this.renderSheetState();
    this.renderSessionTag();
    this.updateFitWidthChip();
    // The one-time hint: judged at the first moment after an admission that
    // an explicit Fit is available, and only until it has been shown once.
    if (this.fitHintPending && fitRowsAvailability.enabled) {
      this.fitHintPending = false;
      if (this.fitHintState === "unseen" && this.fitRowsDisagree()) {
        this.fitHintState = "shown";
        this.fitHint.hidden = false;
      }
    }
  }

  private geometryAvailability(action: UnifiedGeometryAction, explicit: boolean, measurement?: number): UnifiedGeometryAvailability {
    return unifiedGeometryAvailability({
      action,
      closed: this.closed,
      prepared: this.prepared !== undefined,
      committed: this.committed,
      controlGranted: this.controlGranted,
      replaying: this.replaying,
      capabilityMode: this.options.capabilityMode,
      fitPending: this.fitPending,
      refitPending: this.refitPending,
      committedColumns: this.committedColumns,
      committedRows: this.committedRows,
      keyboardGuard: !explicit && this.softwareKeyboardGuardActive(),
      bufferType: this.activeBufferType,
      ...(measurement === undefined ? {} : { measurement }),
    });
  }

  private geometryApplyAvailability(form: GeometryFormView): UnifiedGeometryAvailability {
    const columns = /^(?:0|[1-9][0-9]*)$/.test(form.columns.value) ? Number(form.columns.value) : undefined;
    if (columns !== undefined && columns !== this.committedColumns) {
      return this.geometryAvailability("fit_width", true, columns);
    }
    return this.geometryAvailability("apply", true);
  }

  private renderGeometryAvailability(button: HTMLButtonElement, availability: UnifiedGeometryAvailability, enabledTitle: string): void {
    button.setAttribute("aria-disabled", availability.enabled ? "false" : "true");
    button.dataset.availability = availability.code;
    button.title = availability.enabled ? enabledTitle : availability.message;
  }

  private showGeometryReason(form: GeometryFormView, action: UnifiedGeometryAction, availability: UnifiedGeometryAvailability): void {
    form.reason.dataset.action = action;
    form.reason.value = availability.message;
    form.reason.hidden = false;
  }

  private clearGeometryReason(form: GeometryFormView): void {
    delete form.reason.dataset.action;
    form.reason.value = "";
    form.reason.hidden = true;
  }

  private activateGeometry(
    form: GeometryFormView,
    action: UnifiedGeometryAction,
    availability: UnifiedGeometryAvailability,
    activate: () => void,
  ): boolean {
    if (!availability.enabled) {
      this.showGeometryReason(form, action, availability);
      return false;
    }
    this.clearGeometryReason(form);
    activate();
    return true;
  }

  // Whether the rows that would fit and the committed rows disagree by more
  // than the hint threshold. A measurement only — it never resizes anything.
  private fitRowsDisagree(): boolean {
    if (!(this.committedRows > 0)) return false;
    const rows = this.measureFitRows();
    if (rows === undefined) return false;
    return Math.abs(rows - this.committedRows) > FIT_HINT_MISMATCH * this.committedRows;
  }

  private dismissFitHint(): void {
    this.fitHintState = "done";
    this.fitHintPending = false;
    this.fitHint.hidden = true;
  }

  // --- View and size popover --------------------------------------------------

  private setViewPopover(open: boolean, coordinated = false): void {
    if (this.closed || this.viewPopoverOpen === open) return;
    if (open && !coordinated) this.claimPopover("view");
    if (!open && document.activeElement instanceof HTMLElement && this.viewPopover.contains(document.activeElement)) {
      document.activeElement.blur();
    }
    this.viewPopoverOpen = open;
    if (open) showHeaderMenu(this.viewPopover);
    else hideHeaderMenu(this.viewPopover);
    // The Fit width measurement depends on the current viewport, so refresh
    // the block's availability as the popover opens.
    if (open) this.updateGeometryControl();
    else for (const form of this.geometryForms) this.clearGeometryReason(form);
    this.geometryReadout.setAttribute("aria-expanded", open ? "true" : "false");
    if (!open && this.popoverOwner === "view") this.popoverOwner = "none";
  }

  private openExplainer(topic: UnifiedExplainerTopic | undefined, anchor: HTMLElement): void {
    if (this.closed) return;
    this.claimPopover("explainer");
    this.explainerReturnFocus = anchor;
    const rows = topic === undefined ? UNIFIED_EXPLAINERS : UNIFIED_EXPLAINERS.filter((entry) => entry.topic === topic);
    this.explainerHeading.textContent = topic === undefined ? "Terminal help" : rows[0]?.title ?? "Terminal help";
    if (topic === undefined) {
      const list = document.createElement("dl");
      list.className = "persea-unified-explainer__list";
      for (const entry of rows) {
        const title = document.createElement("dt");
        title.textContent = entry.title;
        const detail = document.createElement("dd");
        detail.textContent = entry.detail;
        list.append(title, detail);
      }
      const tools = document.createElement("p");
      tools.className = "persea-unified-explainer__tools";
      const traceButton = document.createElement("button");
      traceButton.type = "button";
      traceButton.className = "persea-unified-explainer__tool";
      traceButton.textContent = "Copy input trace";
      traceButton.setAttribute("aria-label", "Copy the recent input trace for a bug report");
      this.cleanupListeners.push(bindGenerationFencedClickActivation(
        traceButton,
        () => void this.copyInputTrace(),
        () => !this.closed && !this.explainerPopover.hidden,
        () => this.keyInteractionGeneration,
      ));
      const traceNote = document.createElement("span");
      traceNote.className = "persea-unified-explainer__tool-note";
      traceNote.textContent = "For a typing or dictation bug report: the last few hundred key, input, and send events on this page, including the text they carried.";
      tools.append(traceButton, traceNote);
      this.explainerBody.replaceChildren(list, tools);
    } else {
      const detail = document.createElement("p");
      detail.textContent = rows[0]?.detail ?? "";
      this.explainerBody.replaceChildren(detail);
    }
    showHeaderMenu(this.explainerPopover);
  }

  private traceInput(kind: string, fields: Record<string, unknown>): void {
    const textarea = this.terminal.textarea;
    const router = this.iosBackspace.instrumentation();
    this.inputTrace.push(Object.freeze({
      t: Math.round(performance.now()),
      kind,
      ...fields,
      field: traceText(textarea?.value),
      fieldLength: textarea?.value.length ?? null,
      selection: textarea === undefined ? null : [textarea.selectionStart, textarea.selectionEnd],
      router: {
        active: router.active,
        composing: router.composing,
        tracked: router.trackedEmissionCount,
        pendingInsert: router.pendingInsertKind,
        prelude: router.dictationPreludePending,
        replacementDisabled: router.replacementDisabledForFocusSession,
        rewrites: router.replacementRewrites,
      },
    }));
    if (this.inputTrace.length > INPUT_TRACE_LIMIT) this.inputTrace.splice(0, this.inputTrace.length - INPUT_TRACE_LIMIT);
  }

  // The trace goes to the local clipboard only — never to the clips store,
  // where it would sit beside the operator's own snippets.
  private async copyInputTrace(): Promise<void> {
    const report = {
      version: 1,
      capturedAt: new Date().toISOString(),
      userAgent: navigator.userAgent,
      coarsePointer: this.coarsePointerQuery?.matches ?? null,
      geometry: { columns: this.terminal.cols, rows: this.terminal.rows },
      entries: this.inputTrace,
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(report, null, 1));
      this.showToast(`Input trace copied (${this.inputTrace.length} events)`);
    } catch {
      this.showToast("Could not copy the input trace");
    }
  }

  private closeExplainer(coordinated = false): void {
    if (this.explainerPopover.hidden) return;
    hideHeaderMenu(this.explainerPopover);
    this.explainerReturnFocus = undefined;
    if (!coordinated && this.popoverOwner === "explainer") this.popoverOwner = "none";
  }

  // A transport transition owns the whole terminal surface. No pane-local
  // disclosure may remain above a reconnect, replacement loading panel, or
  // typed terminal failure. This is deliberately focus-neutral: lifecycle
  // teardown never manufactures a focus target on a surface that is ending.
  private closePresentationOverlays(keyAuthorityAlreadyCut = false): void {
    if (!keyAuthorityAlreadyCut) this.resetKeyInteractionAuthorityForLifecycle();
    if (this.viewPopoverOpen) this.setViewPopover(false, true);
    if (!this.identityDetails.hidden) this.setIdentityDetails(false, true);
    if (this.sheetOpen) this.setSheet(false, true);
    if (!this.explainerPopover.hidden) this.closeExplainer(true);
    this.agentsMenu?.close(false);
    this.popoverOwner = "none";
  }

  private claimPopover(owner: UnifiedPopoverOwner): void {
    if (owner !== "view" && this.viewPopoverOpen) this.setViewPopover(false, true);
    if (owner !== "tag" && !this.identityDetails.hidden) this.setIdentityDetails(false, true);
    if (owner !== "sheet" && this.sheetOpen) this.setSheet(false, true);
    if (owner !== "explainer" && !this.explainerPopover.hidden) this.closeExplainer(true);
    this.agentsMenu?.close(false);
    this.popoverOwner = owner;
  }

  // the software-keyboard guard protects MEASURED fits (Fit rows,
  // Fit width read the visible band, which the keyboard has just shrunk). A
  // typed size is the operator's explicit number and is not measured, so an
  // explicit request ignores the guard — on a phone the keyboard is still up
  // when the operator taps Apply right after typing, and refusing there made
  // Apply look dead.
  // The scale-aware software-keyboard guard. A shrunken visual viewport while
  // the keyboard is up is not the space the terminal has; measuring then would
  // shrink the real session to the size of a keyboard. Pinch-zoom shrinks the
  // visual viewport too and is likewise not a measurement opportunity. Real iOS
  // keyboard behaviour stays hardware-pending; no desktop engine reproduces it.
  private softwareKeyboardGuardActive(): boolean {
    const viewport = this.insetViewport;
    if (!viewport) return false;
    if (viewport.scale < 0.99 || viewport.scale > 1.01) return true;
    return viewport.height + 1 < window.innerHeight;
  }

  private baseHorizontalPadding(): number {
    const rootSize = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    const pad = Number.isFinite(rootSize) && rootSize > 0 ? Math.round(rootSize * 0.5) : 8;
    return Math.max(0, pad);
  }

  private viewportInnerWidth(zoom = this.localZoomFactor()): number {
    const clientW = this.viewport.clientWidth;
    if (!(clientW > 0)) return 0;
    const rect = this.viewport.getBoundingClientRect();
    if (!(rect.width > 0)) return clientW;
    const chromeW = Math.max(0, this.viewport.offsetWidth - clientW);
    const exactInner = (rect.width / zoom) - chromeW;
    if (!Number.isFinite(exactInner) || exactInner <= 0) return clientW;
    return Math.max(1, Math.min(clientW, exactInner));
  }

  // Measures how many rows fit in the terminal route's actually available
  // content height at the current font size. Columns are not measured: the
  // browser is never authoritative for width.
  private measureFitRows(): number | undefined {
    const cellHeight = this.measureCellHeight();
    if (cellHeight === undefined) return undefined;
    const verticalPadding = this.baseHorizontalPadding() * 2;
    const available = this.viewport.clientHeight - verticalPadding;
    if (!Number.isFinite(available) || available <= 0) return undefined;
    const rows = Math.floor(available / cellHeight);
    return Number.isFinite(rows) && rows > 0 ? rows : undefined;
  }

  // the Terminal size block reads top-down the way the operator
  // thinks about it — first the two fit-to-view actions, then the explicit
  // form `Columns [ ] Rows [ ] [Apply]`. Apply is ONE request: a row-only
  // change is the live rows request; a column change is the generation refit,
  // which now carries the typed rows too. Nothing here can emit a width
  // through the attachment frame.
  private createGeometryForm(surface: "view"): HTMLElement {
    const root = document.createElement("div");
    root.className = "persea-unified-size";
    root.dataset.surface = surface;
    root.setAttribute("role", "group");
    const tmuxHeadingId = `persea-unified-tmux-heading-${(geometrySerial += 1)}`;
    root.setAttribute("aria-labelledby", tmuxHeadingId);
    const tmuxHead = document.createElement("div");
    tmuxHead.className = "persea-unified-view-popover__section-head";
    const tmuxHeading = document.createElement("div");
    tmuxHeading.className = "persea-unified-view-popover__heading";
    tmuxHeading.id = tmuxHeadingId;
    const tmuxTitle = document.createElement("span");
    tmuxTitle.className = "persea-unified-view-popover__title";
    tmuxTitle.textContent = "tmux window";
    const tmuxScope = document.createElement("span");
    tmuxScope.className = "persea-unified-view-popover__scope persea-unified-view-popover__scope--tmux";
    tmuxScope.textContent = " \u00b7 all clients";
    tmuxHeading.append(tmuxTitle, tmuxScope);
    tmuxHead.append(tmuxHeading);
    const actions = document.createElement("div");
    actions.className = "persea-unified-size__actions";
    const fitRows = document.createElement("button");
    fitRows.type = "button";
    fitRows.className = "persea-unified-size__secondary persea-unified-size__fit";
    fitRows.textContent = "↕ Fit rows";
    fitRows.title = "Resize tmux window height to fit this view (affects all clients)";
    fitRows.setAttribute("aria-label", "Resize tmux rows to fit");
    const fitWidth = document.createElement("button");
    fitWidth.type = "button";
    fitWidth.className = "persea-unified-size__secondary persea-unified-size__fit-width";
    fitWidth.textContent = "↔ Fit cols";
    fitWidth.title = "Rebuild this terminal at the column count that fits the visible width";
    fitWidth.setAttribute("aria-label", "Resize tmux width to fit");
    actions.append(fitRows, fitWidth);
    const form = document.createElement("div");
    form.className = "persea-unified-size__form";
    // a compact row. The visible caption is short; the
    // accessible name stays the full word.
    const field = (caption: string, name: string): { label: HTMLLabelElement; input: HTMLInputElement } => {
      const label = document.createElement("label");
      const text = document.createElement("span");
      text.className = "persea-unified-size__caption";
      text.textContent = caption;
      const input = document.createElement("input");
      input.type = "text";
      input.inputMode = "numeric";
      input.setAttribute("aria-label", name);
      label.append(text, input);
      return { label, input };
    };
    const columnsField = field("Cols", "Columns");
    const rowsField = field("Rows", "Rows");
    const columns = columnsField.input;
    const rows = rowsField.input;
    const apply = document.createElement("button");
    apply.type = "button";
    apply.className = "persea-unified-size__primary";
    apply.textContent = "Apply";
    apply.title = "Apply the typed rows and columns";
    const reason = document.createElement("output");
    reason.id = `persea-unified-geometry-reason-${(geometrySerial += 1)}`;
    reason.className = "persea-unified-size__reason";
    reason.setAttribute("role", "status");
    reason.setAttribute("aria-live", "polite");
    reason.hidden = true;
    for (const button of [fitRows, fitWidth, apply]) button.setAttribute("aria-describedby", reason.id);
    const view: GeometryFormView = Object.freeze({ root, columns, rows, apply, fitRows, fitWidth, reason });
    this.cleanupListeners.push(bindExplainedTapActivation(
      fitRows,
      () => this.activateGeometry(view, "fit_rows", this.geometryAvailability("fit_rows", false, this.measureFitRows()), () => this.requestVerticalFit()),
      () => this.openExplainer("fit", fitRows),
      () => undefined,
      () => !this.closed,
      () => this.keyInteractionGeneration,
    ));
    this.cleanupListeners.push(bindExplainedTapActivation(
      fitWidth,
      () => this.activateGeometry(view, "fit_width", this.geometryAvailability("fit_width", false, this.measureFitColumns()), () => this.requestHorizontalFit()),
      () => this.openExplainer("fit", fitWidth),
      () => undefined,
      () => !this.closed,
      () => this.keyInteractionGeneration,
    ));
    this.cleanupListeners.push(bindExplainedTapActivation(
      apply,
      () => this.activateGeometry(view, "apply", this.geometryApplyAvailability(view), () => this.applyTypedGeometry(columns.value, rows.value)),
      () => this.openExplainer("size", apply),
      () => undefined,
      () => !this.closed,
      () => this.keyInteractionGeneration,
    ));
    const onInput = (): void => this.updateGeometryControl();
    columns.addEventListener("input", onInput);
    rows.addEventListener("input", onInput);
    this.cleanupListeners.push(
      () => columns.removeEventListener("input", onInput),
      () => rows.removeEventListener("input", onInput),
    );
    form.append(rowsField.label, columnsField.label, apply);
    root.append(tmuxHead, actions, form, reason);
    this.geometryForms.push(view);
    return root;
  }

  // The one Apply. Validation is strict and reject-not-clamp, like the broker.
  private applyTypedGeometry(columnsText: string, rowsText: string): void {
    if (!/^(?:0|[1-9][0-9]*)$/.test(columnsText) || !/^(?:0|[1-9][0-9]*)$/.test(rowsText)) {
      this.showRefusalNotice("Terminal size must use whole decimal numbers");
      return;
    }
    const columns = Number(columnsText);
    const rows = Number(rowsText);
    if (!Number.isSafeInteger(columns) || columns < 20 || columns > 300) {
      this.showRefusalNotice("Terminal columns must be between 20 and 300");
      return;
    }
    if (!validVerticalFit(columns, rows)) {
      this.showRefusalNotice(rows < MIN_FIT_ROWS || rows > MAX_FIT_ROWS
        ? `Terminal rows must be between ${MIN_FIT_ROWS} and ${MAX_FIT_ROWS}`
        : `${columns}×${rows} exceeds ${MAX_FIT_CELLS} cells`);
      return;
    }
    if (columns === this.committedColumns && rows === this.committedRows) {
      this.showToast(`Already ${columns}×${rows}`);
      return;
    }
    if (columns === this.committedColumns) {
      this.requestRowsOnly(rows, true);
      return;
    }
    const widthAvailability = this.geometryAvailability("fit_width", true, columns);
    if (!widthAvailability.enabled) {
      this.showRefusalNotice(widthAvailability.message);
      return;
    }
    this.requestWidthRefit(columns, rows === this.committedRows ? undefined : rows, true);
  }

  // Columns that fit the visible width at the current font: the rendered
  // grid's own cell width against the viewport's content box, the same two
  // measurements the automatic font fit trusts. Never automatic: only the
  // explicit ↔ tap reaches this.
  private measureFitColumns(): number | undefined {
    const bounds = this.renderedScreen()?.getBoundingClientRect();
    if (!bounds || bounds.width <= 0 || this.terminal.cols <= 0) return undefined;
    const zoom = this.localZoomFactor();
    const cellWidth = (bounds.width / zoom) / this.terminal.cols;
    const horizontalPadding = this.baseHorizontalPadding() * 2;
    const available = this.viewportInnerWidth(zoom) - horizontalPadding;
    if (!Number.isFinite(available) || available <= 0 || !Number.isFinite(cellWidth) || cellWidth <= 0) return undefined;
    let columns = Math.floor(available / cellWidth);
    while (columns > 1 && Math.ceil(columns * cellWidth) > available) {
      columns -= 1;
    }
    return Number.isFinite(columns) && columns > 0 ? columns : undefined;
  }

  private requestHorizontalFit(): void {
    const columns = this.measureFitColumns();
    if (!this.geometryAvailability("fit_width", false, columns).enabled || columns === undefined) return;
    if (columns < 20 || columns > 300) {
      this.showRefusalNotice(`Fit not possible: ${columns} columns is outside 20–300`);
      return;
    }
    if (!validVerticalFit(columns, this.committedRows)) {
      this.showRefusalNotice(`Fit not possible: ${columns}×${this.committedRows} exceeds ${MAX_FIT_CELLS} cells`);
      return;
    }
    if (columns === this.committedColumns) {
      this.showToast(`Width already fits (${columns} columns)`);
      return;
    }
    this.requestWidthRefit(columns);
  }

  private requestWidthRefit(columns: number, rows?: number, explicit = false): void {
	if (!this.geometryAvailability("fit_width", explicit, columns).enabled) return;
	if (!Number.isSafeInteger(columns) || columns < 20 || columns > 300) {
	  this.showRefusalNotice("Terminal columns must be between 20 and 300");
	  return;
	}
	if (columns === this.committedColumns) return;
	const request = this.options.refitWidth;
	if (!request) return;
	const attempt = request(columns, rows);
	this.pendingRefit = {
	  operation: attempt.operation,
	  predecessorSource: attempt.predecessorSource,
	  predecessorIncarnation: attempt.predecessorIncarnation,
	  predecessorGeneration: this.generation,
	  predecessorEndpointOperation: this.endpointOperation,
	  successorSource: "",
	  awaitingSuccessor: false,
	  droppedBytes: 0,
	};
	this.closePresentationOverlays();
	this.updateGeometryControl();
	void attempt.result.then((result) => {
	  const pending = this.pendingRefit;
	  if (this.closed || pending?.operation !== attempt.operation
		|| pending.predecessorSource !== attempt.predecessorSource
		|| pending.predecessorIncarnation !== attempt.predecessorIncarnation) return;
	  if (result.ok) {
		pending.successorSource = result.successorSource;
		return;
	  }
	  if (result.disposition === "refused") {
		this.settlePendingRefit(attempt.operation);
	  } else if (result.disposition === "terminal") {
	    // The exact operation is terminal even if the socket close is a later
	    // task. Remove input authority now; no byte may slip into the uncertain
	    // geometry interval.
		this.settlePendingRefit(attempt.operation);
	    this.committed = false;
	    this.setControlGranted(false);
	  } else if (result.disposition === "uncertain") {
	    // Keep input sealed while the outcome is unknown, with a bounded
	    // deadline so typing can never stay permanently disabled if the HTTP
	    // request was dropped and the original socket remained open.
	    pending.uncertain = true;
	    if (pending.uncertainTimer !== undefined) window.clearTimeout(pending.uncertainTimer);
	    const opId = attempt.operation;
	    const preGen = pending.predecessorGeneration;
	    pending.uncertainTimer = window.setTimeout(() => {
	      const active = this.pendingRefit;
	      if (this.closed || !active || active.operation !== opId) return;
	      active.uncertainTimer = undefined;
	      if (active.awaitingSuccessor) return;
	      if (this.generation !== preGen) return;
	      const settled = this.settlePendingRefit(opId, true);
	      this.committed = false;
	      this.setControlGranted("pending");
	      this.updateGeometryControl();
	      if (settled && settled.droppedBytes > 0) {
	        this.showStickyNotice(`${settled.droppedBytes} input bytes were not sent while verifying width refit — reconnecting`);
	      } else {
	        this.showStickyNotice("Width refit outcome unknown — revalidating session");
	      }
	      this.controlLostAt = Date.now();
      this.options.port.detach?.("client_disconnect");
      this.options.port.attachAgain?.({ skipSourceRemint: true });
	    }, UNCERTAIN_REFIT_RESOLVE_MS);
	  }
	  this.updateGeometryControl();
	  if (this.presented) {
	    if (result.disposition === "uncertain") this.showStickyNotice(result.message);
	    else this.showRefusalNotice(result.message);
	  }
	});
  }

	// Every terminal owner of an explicit refit converges here. The operation
	// token makes settlement idempotent; the pane-local record owns exactly its
	// dropped bytes, which are reported once and are never queued or replayed.
	private settlePendingRefit(operation?: string, suppressToast = false): PendingWidthRefit | undefined {
	  const pending = this.pendingRefit;
	  if (!pending || (operation !== undefined && pending.operation !== operation)) return undefined;
	  if (pending.uncertainTimer !== undefined) {
	    window.clearTimeout(pending.uncertainTimer);
	    pending.uncertainTimer = undefined;
	  }
	  this.pendingRefit = undefined;
	  if (!suppressToast && pending.droppedBytes > 0) {
	    const msg = `${pending.droppedBytes} input bytes were not sent during width refit`;
	    this.showStickyNotice(msg);
	  }
	  return pending;
	}

  private settleVerticalFitSeal(): void {
    const dropped = this.verticalFitDroppedBytes;
    this.fitPending = false;
    this.verticalFitDroppedBytes = 0;
    if (dropped > 0 && !this.closed) {
      const msg = `${dropped} input bytes were not sent during terminal resize`;
      this.showStickyNotice(msg);
    }
  }

  private requestVerticalFit(): void {
    // The first explicit fit retires the hint whatever its outcome.
    this.dismissFitHint();
    const rows = this.measureFitRows();
    if (!this.geometryAvailability("fit_rows", false, rows).enabled || rows === undefined) return;
    this.requestRowsOnly(rows);
  }

  // The sole attachment-frame construction site for explicit geometry. Width
  // remains the committed witness; scrollback owns generation refit.
  private requestRowsOnly(rows: number, explicit = false): void {
    const active = this.prepared;
    const availability = explicit
      ? this.geometryAvailability("apply", true)
      : this.geometryAvailability("fit_rows", false, rows);
    if (!active || !availability.enabled) {
      // A typed request is never dropped silently.
      if (explicit) this.showRefusalNotice(availability.message);
      return;
    }
    // Out-of-policy measurements are refused here, never clamped and never
    // sent: the broker's policy is reject-not-clamp, and the browser is not
    // the place to quietly invent a different request. The operator is told
    // why nothing happened.
    if (!validVerticalFit(this.committedColumns, rows)) {
      this.showRefusalNotice(rows < MIN_FIT_ROWS || rows > MAX_FIT_ROWS
        ? `Fit not possible: ${rows} rows is outside ${MIN_FIT_ROWS}–${MAX_FIT_ROWS}`
        : `Fit not possible: ${this.committedColumns}×${rows} exceeds ${MAX_FIT_CELLS} cells`);
      return;
    }
    // A geometry still waiting behind output would be applied after this
    // request and taken for its answer, opening the input seal early; and the
    // height it brings is not yet the committed one compared below.
    if (this.geometryQueued > 0) {
      if (explicit) this.showRefusalNotice("Fit not possible yet — the terminal is still resizing");
      return;
    }
    // Already the committed height: complete as a no-op rather than spending a
    // deliberate tmux mutation on nothing.
    if (rows === this.committedRows) return;
    this.fitPending = true;
    this.updateGeometryControl();
    const result = this.send({
      type: "RESIZE_REQUEST", version: 1, source: active.source, epoch: active.epoch,
      columns: this.committedColumns, rows,
    });
    if (result !== "ACCEPTED") {
      this.fitPending = false;
      this.updateGeometryControl();
    }
  }

  private renderedScreen(): HTMLElement | undefined {
    return this.terminal.element?.querySelector<HTMLElement>(".xterm-screen") ?? undefined;
  }

  // Returns the cumulative CSS zoom factor affecting viewport layout boxes.
  // getBoundingClientRect() reports zoom-scaled viewport pixels while
  // clientHeight / scrollHeight / scrollTop / inline style lengths operate in
  // unzoomed local CSS pixels, so rect measurements divide by this factor.
  private localZoomFactor(): number {
    const el = this.viewport as HTMLElement & { currentCSSZoom?: number };
    if (typeof el.currentCSSZoom === "number" && Number.isFinite(el.currentCSSZoom) && el.currentCSSZoom > 0.1) {
      return el.currentCSSZoom;
    }
    let zoom = 1;
    for (let node: HTMLElement | null = this.viewport; node; node = node.parentElement) {
      const raw = (getComputedStyle(node) as CSSStyleDeclaration & { zoom?: string }).zoom;
      const parsed = raw ? Number.parseFloat(raw) : Number.NaN;
      if (Number.isFinite(parsed) && parsed > 0.1 && Math.abs(parsed - 1) > 1e-4) {
        zoom *= parsed;
      }
    }
    return zoom;
  }

  private measureCellHeight(): number | undefined {
    const screen = this.renderedScreen();
    const height = screen?.getBoundingClientRect().height ?? 0;
    const renderedRows = screen?.querySelectorAll(".xterm-rows > div").length ?? 0;
    const rowDivisor = renderedRows > 0 ? renderedRows : this.terminal.rows;
    const measured = (height / this.localZoomFactor()) / rowDivisor;
    return Number.isFinite(measured) && measured > 0 ? measured : undefined;
  }

  private measureGrid(): {
    cellHeight: number;
    cellWidth: number;
    contentWidth: number;
    basePadX: number;
    padX: number;
    padY: number;
    width: number;
    overflowsX: boolean;
    hostHeight: number;
    outerHeight: number;
  } | undefined {
    const screen = this.renderedScreen();
    const rect = screen?.getBoundingClientRect();
    if (!screen || !rect) return undefined;
    const zoom = this.localZoomFactor();
    const localWidth = rect.width / zoom;
    const localHeight = rect.height / zoom;
    const renderedRows = screen.querySelectorAll(".xterm-rows > div").length;
    const rowDivisor = renderedRows > 0 ? renderedRows : this.terminal.rows;
    const cellHeight = localHeight / rowDivisor;
    const cellWidth = localWidth / this.terminal.cols;
    if (!Number.isFinite(cellHeight) || cellHeight <= 0 || !Number.isFinite(cellWidth) || cellWidth <= 0 || !(localWidth > 0)) return undefined;
    // Vertical padding lives once at the top and bottom outer edges of the
    // transcript (always 0.5rem) rather than on the host itself, so history
    // row baseY-1 meets live row 0 with zero gap and tightening horizontal
    // padding never shifts vertical geometry.
    const basePad = this.baseHorizontalPadding();
    const horizontal = computeHorizontalGridLayout({
      contentWidth: localWidth,
      viewportInnerWidth: this.viewportInnerWidth(zoom),
      basePadX: basePad,
    });
    const padY = basePad > 0 ? basePad : 8;
    const gridHeight = cellHeight * this.terminal.rows;
    return {
      cellHeight,
      cellWidth,
      contentWidth: localWidth,
      basePadX: basePad,
      padX: horizontal.padX,
      padY,
      width: horizontal.hostWidth,
      overflowsX: horizontal.overflows,
      hostHeight: Math.ceil(gridHeight),
      outerHeight: Math.ceil(gridHeight + 2 * padY),
    };
  }

  private observeNormalTrims(): void {
    // Pinned xterm 6 exposes the actual trim count only on its CircularList.
    // Screen edits also move/dispose markers, and onScroll includes inner
    // regions and buffer switches. Neither identifies a top-of-ring trim.
    const normal = (this.terminal as unknown as {
      _core?: { buffers?: { normal?: XtermNormalBuffer } };
    })._core?.buffers?.normal;
    const lines = normal?.lines;
    if (this.normalBuffer && this.normalBuffer.lines === lines) return;
    this.normalTrimListener?.dispose();
    if (this.normalBuffer) {
      // RIS replaces the ring in-band. No pending trims or selections from
      // the previous screen have meaning in the replacement.
      this.resetEvictionTracking();
      this.historyBackdrop.invalidate();
      this.readerSplit.reset();
    }
    this.normalBuffer = normal;
    const trim = lines?.onTrim?.(count => { this.pendingEvictions += count; });
    const insert = lines?.onInsert?.(({ index, amount }) => {
      if (!normal || (normal.scrollTop === 0 && normal.scrollBottom === this.terminal.rows - 1)) return;
      // Both partial LF at the top and patched SU splice a blank just past
      // the region bottom, before any trim. SU can batch several per scroll.
      const base = this.terminal.buffer.normal.baseY;
      if (index !== base + normal.scrollBottom + 1) return;
      this.regionArchive ??= {
        base, offset: this.evictionOffset + this.pendingEvictions, count: 0,
        selection: this.terminal.getSelectionPosition(),
      };
      this.regionArchive.count += amount;
    });
    this.normalTrimListener = { dispose: () => { trim?.dispose(); insert?.dispose(); } };
  }

  private resetEvictionTracking(): void {
    this.historyRows.clear();
    this.normalBuffer = undefined;
    this.regionArchive = undefined;
    this.finishHistoryDrag(false);
    this.selectionAnchor = undefined;
    this.trackLiveSelection(undefined);
    this.pendingEvictions = 0;
    this.trackedBufferLength = 0;
    this.evictionOffset = 0;
  }

  // xterm clamps a length-based selection to row zero when its start is
  // trimmed. Retire that selection before Copy or Preview can read a new row.
  private trackLiveSelection(row: number | undefined): void {
    const previous = this.liveSelectionMarker;
    if (previous?.line === row) return;
    this.liveSelectionMarker = undefined;
    previous?.dispose();
    const buffer = this.terminal.buffer.active;
    if (row === undefined || buffer.type !== "normal") return;
    const marker = this.terminal.registerMarker(row - buffer.baseY - buffer.cursorY);
    this.liveSelectionMarker = marker;
    marker?.onDispose(() => {
      if (this.liveSelectionMarker !== marker) return;
      this.liveSelectionMarker = undefined;
      this.selectionAnchor = undefined;
      this.terminal.clearSelection();
    });
  }

  private resolveSelectionAnchor(): { absRow: number; col: number } | undefined {
    if (this.selectionAnchor) return this.selectionAnchor;
    if (!this.terminal.hasSelection()) return undefined;
    const pos = this.terminal.getSelectionPosition();
    if (!pos) return undefined;
    const forward = pos.start.y < pos.end.y || (pos.start.y === pos.end.y && pos.start.x <= pos.end.x);
    const start = forward ? pos.start : pos.end;
    return { absRow: this.evictionOffset + start.y, col: start.x };
  }

  private syncEvictionOffset(): number {
    const evicted = this.pendingEvictions;
    const previousLength = this.trackedBufferLength;
    this.trackedBufferLength = this.terminal.buffer.normal.length;
    this.pendingEvictions = 0;
    this.evictionOffset += evicted;
    if (previousLength > 0 && evicted >= previousLength) {
      this.selectionAnchor = undefined;
      this.historyBackdrop.invalidate();
      this.readerSplit.handleEvictionOverflow();
    }
    return evicted;
  }

  private syncEvictionForInteractiveRead(): number {
    const evicted = this.syncEvictionOffset();
    if (evicted <= 0 || this.terminal.buffer.active.type !== "normal") return evicted;
    const cellHeight = this.cellHeightPixels || this.measureCellHeight();
    if (cellHeight !== undefined && !this.followingTail) {
      const nextTop = Math.max(0, this.viewport.scrollTop - evicted * cellHeight);
      if (Math.abs(nextTop - this.viewport.scrollTop) > 0.5) {
        this.viewport.scrollTop = nextTop;
      }
      this.lastSyncedScrollTop = this.viewport.scrollTop;
    }
    this.refreshPendingLiveAnchor();
    return evicted;
  }

  // A deferred write must respect navigation even when the browser's later
  // scroll event will be ignored as an echo. Return true for a queued tail follow.
  private refreshPendingLiveAnchor(): boolean {
    if (!this.pendingLiveScroll) return false;
    const anchor = this.captureAnchor();
    const followTail = this.followingTail && (anchor.following || this.movedByLayout());
    this.pendingLiveScroll = {
      generation: this.pendingLiveScroll.generation, followTail, anchor: { ...anchor, following: followTail },
    };
    return followTail;
  }

  private pinXtermToLiveTail(): void {
    const buffer = this.terminal.buffer.active;
    if (buffer.type !== "normal" || buffer.viewportY === buffer.baseY) return;
    this.applyingProjection = true;
    try {
      this.terminal.scrollToBottom();
    } finally {
      this.applyingProjection = false;
    }
  }

  private lastLiveContentRow(buffer: IBuffer, cursorHidden: boolean): number {
    const baseRow = buffer.type === "normal" ? buffer.baseY : 0;
    // Both callers already include the visible cursor in the content bottom.
    const firstRow = cursorHidden ? 0 : buffer.cursorY + 1;
    if (firstRow >= this.terminal.rows) return 0;
    const cols = this.terminal.cols;
    const scratchCell = buffer.getNullCell();
    for (let row = this.terminal.rows - 1; row >= firstRow; row -= 1) {
      const line = buffer.getLine(baseRow + row);
      if (!line) continue;
      if (line.translateToString(true).trim().length > 0) return row;
      for (let col = 0; col < cols; col += 1) {
        const cell = line.getCell(col, scratchCell);
        if (cell && (!cell.isBgDefault() || cell.isInverse() > 0)) return row;
      }
    }
    return 0;
  }

  private isTerminalCursorHidden(): boolean {
    return this.terminalCursorHidden;
  }

  private updateScrollBottomButton(): void {
    this.syncFormulaChip();
    const btn = this.scrollBottomButton;
    if (!btn) return;
    if (this.closed || !this.presented || !this.committed || this.replaying || this.selectMode
      || this.followingTail || this.terminal.buffer.active.type !== "normal") {
      if (!btn.hidden) btn.hidden = true;
      return;
    }
    const cellHeight = this.cellHeightPixels || 16;
    const maximum = Math.max(0, this.viewport.scrollHeight - this.viewport.clientHeight);
    const tailTop = this.lastLiveTailTop !== undefined ? Math.min(maximum, this.lastLiveTailTop) : maximum;
    const threshold = Math.max(120, cellHeight * 6);
    const show = tailTop - this.viewport.scrollTop >= threshold;
    if (btn.hidden !== !show) btn.hidden = !show;
  }

  private isFollowingTail(): boolean {
    const maximum = Math.max(0, this.viewport.scrollHeight - this.viewport.clientHeight);
    if (
      this.terminal.buffer.active.type === "normal"
      && this.lastLiveTailTop !== undefined
    ) {
      const target = Math.min(maximum, this.lastLiveTailTop);
      if (target < maximum - 2) {
        return Math.abs(this.viewport.scrollTop - target) <= 2;
      }
    }
    return this.viewport.scrollTop >= maximum - 2;
  }

  // True when only layout took the view off the tail. The browser lowers
  // scrollTop by itself when the text shrinks or the pane grows. The pane can be
  // short again, or back at its old size, before a LIVE write or the scroll
  // event looks, and then this resembles a step into the history. The probe
  // tells them apart: the tallest moment lowered it just as far.
  private movedByLayout(): boolean {
    const lost = this.lastSyncedScrollTop - this.viewport.scrollTop;
    if (!this.followingTail || !(lost > 0) || this.viewportPointerDown || this.terminal.buffer.active.type !== "normal") return false;
    if (performance.now() - Math.max(this.lastScrollInputAt, this.lastUserScrollAt) <= 500) return false;
    const growth = Math.max(
      0,
      this.viewport.clientHeight - this.lastSyncedClientHeight,
      this.growthProbeEnd - this.growthProbe.scrollTop,
    );
    const shrink = Math.max(0, this.lastSyncedScrollHeight - this.viewport.scrollHeight);
    return lost <= growth + shrink + 2;
  }

  private noteSyncedScroll(): void {
    this.lastSyncedScrollTop = this.viewport.scrollTop;
    this.lastSyncedScrollHeight = this.viewport.scrollHeight;
    this.lastSyncedClientHeight = this.viewport.clientHeight;
    this.growthProbe.scrollTop = this.growthProbe.scrollHeight;
    this.growthProbeEnd = this.growthProbe.scrollTop;
  }

  private liveScrollDecision(): Readonly<{ followTail: boolean; anchor: ScrollAnchor }> {
    if (this.parkedAnchor !== undefined) {
      const parked = this.parkedAnchor;
      const followTail = this.terminal.buffer.active.type === "normal" ? parked.following : true;
      return {
        followTail,
        anchor: { ...parked, following: followTail },
      };
    }
    const current = this.captureAnchor();
    const unmovedAtTail = this.followingTail
      && !this.viewportPointerDown
      && this.nativeInput === undefined
      && Math.abs(this.viewport.scrollTop - this.lastSyncedScrollTop) <= 2;
    const followTail = this.terminal.buffer.active.type === "normal"
      ? (this.followingTail && (current.following || unmovedAtTail || this.movedByLayout()))
      : true;
    if (this.terminal.buffer.active.type === "normal" && !followTail) {
      this.followingTail = false;
    }
    return {
      followTail,
      anchor: { ...current, following: followTail },
    };
  }

  private captureAnchor(
    bufferType = this.terminal.buffer.active.type,
    baseY = this.terminal.buffer.active.baseY,
  ): ScrollAnchor {
    // Capture against the CURRENT laid-out evictionOffset (before syncNativeScroll
    // advances evictionOffset for newly evicted rows), so restoring anchor.absRow
    // after syncEvictionOffset() keeps a parked reader glued to the exact same line.
    const top = Math.max(0, this.viewport.scrollTop);
    const measured = this.cellHeightPixels || this.measureCellHeight() || 0;
    if (!(measured > 0)) {
      return { bufferType, row: 0, fraction: 0, scalarRemainder: 0, scrollTop: top, following: this.isFollowingTail() };
    }
    const relY = top - this.rowZeroY;
    if (relY < 0) {
      return {
        bufferType,
        row: 0,
        absRow: bufferType === "normal" ? this.evictionOffset : undefined,
        fraction: 0,
        scalarRemainder: 0,
        scrollTop: top,
        inTopGutter: true,
        gutterTop: top,
        following: this.isFollowingTail(),
      };
    }
    const maxRow = Math.max(0, (bufferType === "normal" ? baseY : 0) + this.terminal.rows - 1);
    const row = Math.max(0, Math.min(maxRow, Math.floor((relY + 0.001) / measured)));
    const scalarRemainder = Math.max(0, relY - row * measured);
    return {
      bufferType,
      row,
      absRow: bufferType === "normal" ? this.evictionOffset + row : undefined,
      fraction: Math.max(0, Math.min(0.999_999, scalarRemainder / measured)),
      scalarRemainder,
      scrollTop: top,
      following: this.isFollowingTail(),
    };
  }

  private cancelHistoryScrollFrame(): void {
    if (this.historyScrollFrame !== undefined) {
      cancelAnimationFrame(this.historyScrollFrame);
      this.historyScrollFrame = undefined;
    }
  }

  private cancelLiveScrollSync(): void {
    this.cancelHistoryScrollFrame();
    if (this.liveScrollFrame !== undefined) cancelAnimationFrame(this.liveScrollFrame);
    this.liveScrollFrame = undefined;
    this.pendingLiveScroll = undefined;
  }

  // Keep parsing and flow ACKs running in background tabs. Only the first
  // deferred write needs to capture an anchor for the next paint.
  private deferHiddenLiveScroll(generation: number): boolean {
    if (typeof document === "undefined" || !document.hidden) return false;
    if (this.presented && this.liveScrollFrame === undefined) {
      this.scheduleLiveScrollSync(generation, this.liveScrollDecision().anchor);
    }
    return true;
  }

  private scheduleLiveScrollSync(generation: number, anchor: ScrollAnchor): void {
    if (this.closed || !this.presented || generation !== this.generation) return;
    // Always keep the latest captured anchor so a newer scrolled-up position
    // is never rewound by an earlier queued LIVE frame.
    const follow = this.terminal.buffer.active.type === "normal" ? (this.followingTail && anchor.following) : true;
    this.pendingLiveScroll = { generation, followTail: follow, anchor: { ...anchor, following: follow } };
    if (this.liveScrollFrame !== undefined) return;
    this.liveScrollFrame = requestAnimationFrame(() => {
      this.liveScrollFrame = undefined;
      const pending = this.pendingLiveScroll;
      this.pendingLiveScroll = undefined;
      if (this.closed) return;
      if (this.replaying || this.fitting) {
        this.backlogScrollSyncDeferred = true;
        return;
      }
      if (this.terminal.modes.synchronizedOutputMode) {
        this.syncOutputScrollDeferred = true;
        return;
      }
      const targetGeneration = pending?.generation ?? this.generation;
      if (targetGeneration !== this.generation) return;
      this.guardedWriteCallback(targetGeneration, "LIVE_WRITE_FAILED", () => {
        this.lastLiveSyncAt = typeof performance !== "undefined" ? performance.now() : 0;
        // Preserve a queued non-tail absolute anchor across deferred LIVE
        // frames (including hidden-tab suspension where an intervening render
        // such as a theme update may have already advanced evictionOffset).
        const decision = (
          pending
          && !pending.followTail
          && pending.anchor.bufferType === this.terminal.buffer.active.type
          && this.parkedAnchor === undefined
        )
          ? { followTail: false, anchor: pending.anchor }
          : this.liveScrollDecision();
        this.syncNativeScroll(decision.followTail, decision.anchor);
      })();
    });
  }

  private syncNativeScroll(followTail: boolean, requestedAnchor?: ScrollAnchor): boolean {
    this.projectedBufferVersion = -1;
    this.cancelLiveScrollSync();
    if (this.closed || !this.presented) return false;
    this.refreshPresentedRendererIfNeeded();
    let grid = this.measureGrid();
    if (grid === undefined) {
      // Do not spin 60fps layout retries while detached/parked or zero-sized;
      // ResizeObserver will reconcile once the host returns with nonzero bounds.
      if (this.shell.isConnected && this.viewport.clientWidth > 0 && this.viewport.clientHeight > 0) {
        this.scheduleReconcile();
      }
      return false;
    }
    const rowsEl = this.terminal.element?.querySelector<HTMLElement>(".xterm-rows");
    let letterSpacing = rowsEl ? getComputedStyle(rowsEl).letterSpacing || "normal" : "normal";
    if (hasPoisonedDomLetterSpacing(letterSpacing, grid.cellWidth, this.terminal.options.letterSpacing ?? 0)) {
      this.needsRendererRefresh = true;
      this.refreshPresentedRendererIfNeeded();
      grid = this.measureGrid() ?? grid;
      letterSpacing = this.renderedLetterSpacing(grid.cellWidth);
    }
    this.pinXtermToLiveTail();
    const anchor = requestedAnchor ?? this.captureAnchor();
    this.syncEvictionOffset();
    const measured = grid.cellHeight;
    const previousHeight = this.cellHeightPixels || measured;
    const previousWidth = this.cellWidthPixels || grid.cellWidth;
    this.cellHeightPixels = measured;
    this.cellWidthPixels = grid.cellWidth;
    this.gridPadX = grid.padX;
    this.gridPadY = grid.padY;
    const metricsChanged = Math.abs(previousHeight - measured) >= 0.01 || Math.abs(previousWidth - grid.cellWidth) >= 0.01;
    const padXPx = `${grid.padX}px`;
    if (this.lastPadX !== padXPx) {
      this.scrollRange.style.setProperty("--persea-unified-pad-x", padXPx);
      this.lastPadX = padXPx;
    }
    const hostHeight = `${grid.hostHeight}px`;
    const hostWidth = `${grid.width}px`;
    if (this.lastHostHeight !== hostHeight) {
      this.host.style.height = hostHeight;
      this.lastHostHeight = hostHeight;
    }
    if (this.lastHostWidth !== hostWidth) {
      this.host.style.width = hostWidth;
      // The stylesheet centres a narrow grid from this value; see the
      // data-terminal-position rules for .persea-unified-xterm.
      this.host.style.setProperty("--persea-unified-grid-width", hostWidth);
      this.lastHostWidth = hostWidth;
    }
    const buffer = this.terminal.buffer.active;
    const historyRows = buffer.type === "normal" ? buffer.baseY : 0;
    const historyHeight = historyRows * measured;
    const viewportHeight = this.viewport.clientHeight;
    // Center positions a short live grid at restY; as normal scrollback grows,
    // history fills the band above it smoothly without half-row jitter. Once
    // history + live fills the viewport, topPad reaches 0 and all three
    // positions flush the live tail to the viewport bottom. Alternate screen
    // uses historyRows = 0 and stays boxed exactly at restY.
    const restY = centersVertically(this.terminalPosition)
      ? Math.floor(Math.max(0, viewportHeight - grid.outerHeight) / 2)
      : 0;
    const topPad = Math.max(0, restY - historyHeight);
    const rowZeroY = topPad + grid.padY;
    const contentHeight = topPad + historyHeight + grid.outerHeight;
    const rangeHeight = Math.ceil(Math.max(viewportHeight, contentHeight));
    this.gridOffsetY = topPad;
    this.rowZeroY = rowZeroY;
    this.gridFreeHeight = Math.max(0, viewportHeight - contentHeight);
    this.syncedBaseY = historyRows;

    const rangeHeightPx = `${rangeHeight}px`;
    const clientWidthBeforeRange = this.viewport.clientWidth;
    if (this.lastRangeHeight !== rangeHeightPx) {
      this.scrollRange.style.height = rangeHeightPx;
      this.lastRangeHeight = rangeHeightPx;
    }
    // Move the live grid with the range before measuring scrollbar changes.
    const hostTop = `${rowZeroY + historyHeight}px`;
    if (this.lastHostTop !== hostTop) {
      this.host.style.top = hostTop;
      this.lastHostTop = hostTop;
    }
    let effectivePadX = grid.padX;
    let effectiveHostWidth = hostWidth;
    let effectiveOverflowsX = grid.overflowsX;
    // Writing rangeHeight can cause a classic desktop vertical scrollbar to
    // appear or disappear immediately, shrinking or expanding clientWidth.
    // Re-evaluate horizontal bounds in the same pass so no stale scrollbar lingers.
    if (this.viewport.clientWidth !== clientWidthBeforeRange) {
      const updatedHoriz = computeHorizontalGridLayout({
        contentWidth: grid.contentWidth,
        viewportInnerWidth: this.viewportInnerWidth(),
        basePadX: grid.basePadX,
      });
      effectivePadX = updatedHoriz.padX;
      effectiveHostWidth = `${updatedHoriz.hostWidth}px`;
      effectiveOverflowsX = updatedHoriz.overflows;
      this.gridPadX = effectivePadX;
      const updatedPadXPx = `${effectivePadX}px`;
      if (this.lastPadX !== updatedPadXPx) {
        this.scrollRange.style.setProperty("--persea-unified-pad-x", updatedPadXPx);
        this.lastPadX = updatedPadXPx;
      }
      if (this.lastHostWidth !== effectiveHostWidth) {
        this.host.style.width = effectiveHostWidth;
        this.host.style.setProperty("--persea-unified-grid-width", effectiveHostWidth);
        this.lastHostWidth = effectiveHostWidth;
      }
    }
    const rangeWidth = effectiveOverflowsX ? effectiveHostWidth : "100%";
    if (this.lastRangeWidth !== rangeWidth) {
      this.scrollRange.style.width = rangeWidth;
      this.lastRangeWidth = rangeWidth;
    }
    // Under fractional CSS zoom combined with a classic native vertical
    // scrollbar, independent rect/offsetWidth rounding can misclassify an
    // exact-fit grid as overflowing by ~1px. Reconcile directly against actual
    // scroll-container overflow when rendered content is at the fit boundary.
    const liveClientWidth = this.viewport.clientWidth;
    if (effectiveOverflowsX && liveClientWidth > 0 && grid.contentWidth <= liveClientWidth + 0.5) {
      const candidateWidth = `${Math.min(liveClientWidth, Math.ceil(grid.contentWidth))}px`;
      this.scrollRange.style.setProperty("--persea-unified-pad-x", "0px");
      this.host.style.width = candidateWidth;
      this.host.style.setProperty("--persea-unified-grid-width", candidateWidth);
      this.scrollRange.style.width = "100%";
      if (this.viewport.scrollWidth <= this.viewport.clientWidth) {
        effectivePadX = 0;
        effectiveHostWidth = candidateWidth;
        effectiveOverflowsX = false;
        this.gridPadX = 0;
        this.lastPadX = "0px";
        this.lastHostWidth = candidateWidth;
        this.lastRangeWidth = "100%";
      } else {
        const restorePad = `${effectivePadX}px`;
        this.scrollRange.style.setProperty("--persea-unified-pad-x", restorePad);
        this.host.style.width = effectiveHostWidth;
        this.host.style.setProperty("--persea-unified-grid-width", effectiveHostWidth);
        this.scrollRange.style.width = rangeWidth;
      }
    }
    if (!effectiveOverflowsX && this.viewport.scrollLeft !== 0) {
      this.viewport.scrollLeft = 0;
    }
    this.lastSyncedScrollLeft = this.viewport.scrollLeft;

    // Read the range back from layout rather than trusting the height just
    // written. clientHeight is reported as a whole number, so under page zoom
    // it understates a fractional content box and the computed maximum lands
    // past what the browser will honour.
    const maximumTop = Math.max(0, this.viewport.scrollHeight - this.viewport.clientHeight);

    let targetTop = 0;
    if (buffer.type === "normal") {
      const cursorHidden = this.isTerminalCursorHidden();
      const liveTailTop = computeNormalLiveTailTop({
        gridOuterHeight: grid.outerHeight,
        viewportHeight,
        hostTopY: rowZeroY + historyHeight,
        padY: grid.padY,
        cellHeight: measured,
        terminalRows: this.terminal.rows,
        cursorY: buffer.cursorY,
        maximumTop,
        lastContentRow: grid.outerHeight > viewportHeight + 1 ? this.lastLiveContentRow(buffer, cursorHidden) : undefined,
        cursorHidden,
      });
      this.lastLiveTailTop = liveTailTop;
      this.followingTail = followTail;
      if (followTail) {
        targetTop = liveTailTop;
      } else if (anchor.bufferType === buffer.type) {
        if (anchor.inTopGutter) {
          targetTop = anchor.gutterTop ?? 0;
        } else {
          const maxRow = Math.max(0, historyRows + this.terminal.rows - 1);
          const resolvedRow = anchor.absRow !== undefined
            ? Math.max(0, Math.min(maxRow, anchor.absRow - this.evictionOffset))
            : Math.max(0, Math.min(maxRow, anchor.row));
          const remainder = Math.abs(previousHeight - measured) < 0.01
            ? anchor.scalarRemainder
            : anchor.fraction * measured;
          targetTop = rowZeroY + resolvedRow * measured + remainder;
        }
      } else {
        targetTop = this.viewport.scrollTop;
      }
    } else if (buffer.type === this.projectedBuffer) {
      const savedTop = anchor.bufferType === buffer.type && anchor.scrollTop !== undefined
        ? anchor.scrollTop
        : this.viewport.scrollTop;
      targetTop = Math.min(savedTop, maximumTop);
    }
    this.projectedBuffer = buffer.type;
    this.projectedRow = historyRows;
    this.viewport.scrollTop = Math.max(0, Math.min(maximumTop, targetTop));
    this.noteSyncedScroll();
    if (followTail) {
      this.revealCursorHorizontally(false);
    }
    this.parkedAnchor = undefined;
    this.renderHistoryBackdrop(false, letterSpacing);
    if (this.searchOpen) this.syncLiveSearchHighlight(this.searchSegments);
    this.updateFitWidthChip();
    this.updateScrollBottomButton();
    if (metricsChanged) this.refreshGeometryAffordances();
    this.projectedBufferVersion = this.terminalBufferVersion;
    this.projectedDevicePixelRatio = typeof window !== "undefined" ? (window.devicePixelRatio || 1) : 1;
    return true;
  }

  toggleReaderSplit(): boolean {
    return this.readerSplit.toggle();
  }

  isReaderSplitOpen(): boolean {
    return this.readerSplit.open;
  }

  /** Inserts text into the pane's Composer draft without auto-sending to the PTY. */
  stageComposerText(
    text: string,
    opts?: Readonly<{ focus?: boolean; beforeFocus?: () => void; placement?: "block" | "inline" }>,
  ): ReviewComposerStageResult {
    if (this.closed || !this.composer) return "unavailable";
    return this.composer.appendDraftText(text, opts);
  }

  /**
   * Sends a validated bare operator launcher command word (e.g. "my-claude",
   * "codex-fast", "my-agy") followed by CR over an active Control channel. Rejects
   * whitespace, flags, or shell metacharacters as defense-in-depth, and verifies
   * the transport actually accepted the frame (falling back cleanly without
   * latching typingPaused if dropped during refit/select/uncommitted state).
   */
  submitLaunchCommandWord(commandWord: string): boolean {
    if (this.closed || this.options.capabilityMode !== "control" || !this.controlGranted || this.typingPaused) {
      return false;
    }
    const checked = validateLaunchCommandWord(commandWord);
    if (!checked.ok || !checked.value) return false;
    const prevSend = this.lastInputSend;
    this.sendInput(new TextEncoder().encode(`${checked.value}\r`), false, false);
    return this.lastInputSend !== prevSend && this.lastInputSend?.result === "ACCEPTED";
  }

  /** Opens the terminal switcher popover directly on the Agents tab (Alt+Shift+F6, A). */
  openAgentSwitcher(): boolean {
    if (this.closed || !this.identitySessionSwitcher) return false;
    this.setIdentityDetails(true);
    this.identitySessionSwitcher.setViewMode("agents");
    if (window.matchMedia?.("(pointer: coarse)").matches) {
      this.identitySessionSwitcher.focusAgentsTab();
    } else {
      this.identitySessionSwitcher.search.focus({ preventScroll: true });
    }
    return true;
  }

  committedGeometry(): Readonly<{ columns: number; rows: number; committed: boolean }> {
    return Object.freeze({ columns: this.committedColumns, rows: this.committedRows, committed: this.committed });
  }

  showNoticeToast(message: string, long = false): void {
    this.showToast(message, long ? LONG_TOAST_MS : TOAST_MS);
  }

  /** Closes this terminal's menus because a drawer is about to cover them. */
  closeHeaderMenus(): void {
    if (!this.closed) this.claimPopover("none");
  }

  private buildSwitcherHostCallbacks(): SessionSwitcherHostCallbacks {
    const callbacks = this.sessionSwitchHostCallbacks;
    return Object.freeze({
      ...(callbacks.siblingLiveScopes ? { siblingLiveScopes: callbacks.siblingLiveScopes } : {}),
      ...(callbacks.focusSibling ? {
        focusSibling: (session: DashboardSession) => {
          this.setIdentityDetails(false);
          this.sessionSwitchHostCallbacks.focusSibling?.(session);
        },
      } : {}),
      ...(callbacks.canSplitSession ? { canSplitSession: callbacks.canSplitSession } : {}),
      ...(callbacks.splitSession ? {
        splitSession: (session: DashboardSession, direction: "row" | "column") => {
          this.setIdentityDetails(false);
          this.sessionSwitchHostCallbacks.splitSession?.(session, direction);
        },
      } : {}),
      ...(callbacks.canOpenSessionAsTab ? { canOpenSessionAsTab: callbacks.canOpenSessionAsTab } : {}),
      ...(callbacks.openSessionAsTab ? {
        openSessionAsTab: (session: DashboardSession) => {
          this.setIdentityDetails(false);
          this.sessionSwitchHostCallbacks.openSessionAsTab?.(session);
        },
      } : {}),
      ...(callbacks.loadWorkspaces ? { loadWorkspaces: callbacks.loadWorkspaces } : {}),
      ...(callbacks.workspaceNamesForSession ? { workspaceNamesForSession: callbacks.workspaceNamesForSession } : {}),
      ...(callbacks.activeWorkspaceLabel ? { activeWorkspaceLabel: callbacks.activeWorkspaceLabel } : {}),
      ...(this.agentGroupOrderCb ? { agentGroupOrder: this.agentGroupOrderCb } : {}),
      getDestinationRealm: () => this.currentInsertTarget()?.realm ?? this.currentPaneRealm(),
      getInsertTarget: () => this.currentInsertTarget(),
      insertDisabledTitle: () => this.insertDisabledTitle(),
      onOpenAllAgents: (query?: string) => {
        if (callbacks.onOpenAllAgents) {
          this.setIdentityDetails(false);
          callbacks.onOpenAllAgents(query);
        } else {
          this.openAllAgentsPage(query);
        }
      },
      onAgentPatched: (record: AgentRegistryRecord) => {
        this.applyAgentPatchedToInventory(record);
      },
      onEditorOpen: () => {
        this.identityAgents.closeEditor(false);
      },
      ...(callbacks.getFinishedKeys
        ? { getFinishedKeys: callbacks.getFinishedKeys }
        : (!this.options.workspaceCell ? { getFinishedKeys: () => this.standaloneAgentTracker.finishedKeys() } : {})),
      ...(callbacks.onJumpNextAttention
        ? {
          onJumpNextAttention: () => {
            this.setIdentityDetails(false);
            callbacks.onJumpNextAttention?.();
          },
        }
        : (!this.options.workspaceCell
          ? {
            onJumpNextAttention: () => {
              this.setIdentityDetails(false);
              this.jumpToNextAttentionStandalone();
            },
          }
          : {})),
      insertReference: (text: string, _session?: DashboardSession, expectedScope?: string) => (
        this.insertAgentRef(text, expectedScope, () => { this.setIdentityDetails(false); })
      ),
    });
  }

  // Repairs xterm's DOM renderer after detached/hidden parking. While a pane
  // is detached or display:none, xterm's DOM WidthCache probes read offsetWidth=0
  // and can stamp ~cellWidth inline letter-spacing onto rendered spans or
  // .xterm-rows (which TerminalHistoryBackdrop also copies). On the first
  // measurable presented frame, toggling fontWeight between equivalent CSS
  // weights ("normal" <-> "400") and restoring it forces DomRenderer's
  // _handleOptionsChanged() -> _updateDimensions() + _widthCache.setFont()
  // (clearing WidthCache) + _setDefaultSpacing() against live connected probes
  // WITHOUT touching ThemeService (preserving OSC 4/10/11/12 runtime palette
  // colors), without creating <style> elements, and without resizing tmux,
  // followed by full row refresh and backdrop invalidation.
  private refreshPresentedRendererIfNeeded(): void {
    if (
      this.closed
      || !this.presented
      || !this.needsRendererRefresh
      || !this.shell.isConnected
      || this.viewport.clientWidth <= 0
      || this.viewport.clientHeight <= 0
    ) {
      return;
    }
    this.needsRendererRefresh = false;
    this.projectedBufferVersion = -1;
    const currentWeight = this.terminal.options.fontWeight ?? "normal";
    this.terminal.options.fontWeight = currentWeight === "normal" ? "400" : "normal";
    this.terminal.options.fontWeight = currentWeight;
    if (this.terminal.rows > 0) {
      this.terminal.refresh(0, this.terminal.rows - 1);
    }
    this.historyBackdrop.invalidate();
  }

  // Saves the current scroll anchor ahead of a DOM reparenting move (split,
  // swap, dock, or promotion) so browser scrollTop=0 resets never lose reading
  // position or tail-following.
  saveScrollAnchor(): void {
    if (this.closed || !this.presented) return;
    if (this.viewport.clientWidth > 0 && this.viewport.clientHeight > 0) {
      this.parkedAnchor = this.captureResizeAnchor();
    }
  }

  restoreScrollAnchor(): void {
    if (this.closed || !this.presented || this.parkedAnchor === undefined) return;
    if (this.viewport.clientWidth > 0 && this.viewport.clientHeight > 0) {
      const restored = this.parkedAnchor;
      this.syncNativeScroll(restored.following, restored);
    }
  }

  private setControlGranted(granted: boolean | "pending"): void {
    this.controlGranted = granted === true;
    this.composer?.syncDictationControl?.(granted === "pending");
  }

  cancelDictation(): void {
    this.composer?.cancelDictation();
  }

  composerKeepsFocus(): boolean {
    return this.composer?.keepsFocus() === true;
  }

  // Suspends DOM/layout/rAF projection and auto-claim eligibility while a pane
  // is detached in the workspace pool (or hidden by workspace zoom), saving its
  // scroll anchor beforehand and restoring it cleanly on re-presentation without
  // resizing tmux.
  setPresented(presented: boolean): void {
    if (this.closed || this.presented === presented) return;
    this.presentationEpoch += 1;
    this.projectedBufferVersion = -1;
    this.projectedDevicePixelRatio = 0;
    if (!presented) {
      this.dropVeil();
      this.formattedPreview?.close();
      this.saveScrollAnchor();
      this.presented = false;
      this.pauseStickyNoticeDismiss();
      this.needsRendererRefresh = true;
      this.composer?.setPresented(false);
      this.cancelLiveScrollSync();
      this.readerSplit.cancelScheduledSync();
      if (this.fontSizeFrame !== undefined) {
        cancelAnimationFrame(this.fontSizeFrame);
        this.fontSizeFrame = undefined;
        this.fitting = false;
      }
      if (this.keysResizeFrame !== undefined) {
        cancelAnimationFrame(this.keysResizeFrame);
        this.keysResizeFrame = undefined;
      }
      if (this.searchRefreshTimer !== undefined) {
        window.clearTimeout(this.searchRefreshTimer);
        this.searchRefreshTimer = undefined;
      }
      if (this.autoFitFrame !== undefined) {
        cancelAnimationFrame(this.autoFitFrame);
        this.autoFitFrame = undefined;
      }
      if (this.reconcileFrame !== undefined) {
        cancelAnimationFrame(this.reconcileFrame);
        this.reconcileFrame = undefined;
      }
      this.setIdentityDetails(false);
      this.setSheet(false);
      this.clearLinkInteractions();
      this.setKeyBarVisible(false);
      if (this.keyboardInsetHeight !== 0) {
        this.keyboardInsetHeight = 0;
        this.shell.style.removeProperty("height");
      }
      return;
    }
    this.presented = true;
    this.refreshPresentedRendererIfNeeded();
    this.restoreScrollAnchor();
    this.composer?.setPresented(true);
    this.evaluateKeyboardState();
    this.armStickyNoticeDismiss();
    if (this.prepared) this.scheduleAutoFitFont();
    else this.scheduleReconcile();
  }

  isPresented(): boolean {
    return this.presented;
  }

  hasVolatileComposerContent(): boolean {
    return this.volatileComposerContentKind() !== "none";
  }

  captureSleepFrame(): SleepSnapshotFrame | undefined {
    if (this.closed || !this.prepared || !this.presented) return undefined;
    const buffer = this.terminal.buffer.active;
    const cols = Math.max(1, this.terminal.cols);
    const rows = Math.max(1, this.terminal.rows);
    const isAlt = buffer.type === "alternate";
    const endRow = isAlt ? Math.min(buffer.length, rows) : Math.min(buffer.length, buffer.baseY + rows);
    const startRow = isAlt ? 0 : Math.max(0, buffer.viewportY - 200);
    if (endRow <= startRow) return undefined;

    const exemplar = buffer.getLine(0)?.getCell(0);
    const cellColor = (cell: NonNullable<typeof exemplar>, foreground: boolean): SleepColor => {
      if (foreground ? cell.isFgRGB() : cell.isBgRGB()) {
        const packed = foreground ? cell.getFgColor() : cell.getBgColor();
        return Object.freeze({
          kind: "rgb" as const,
          r: (packed >> 16) & 0xff,
          g: (packed >> 8) & 0xff,
          b: packed & 0xff,
        });
      }
      if (foreground ? cell.isFgPalette() : cell.isBgPalette()) {
        const index = foreground ? cell.getFgColor() : cell.getBgColor();
        return Object.freeze({ kind: "palette" as const, index: Math.max(0, Math.min(255, index)) });
      }
      return SLEEP_DEFAULT_COLOR;
    };

    const lines: (readonly SleepRun[])[] = [];
    for (let rowIndex = startRow; rowIndex < endRow; rowIndex += 1) {
      const line = buffer.getLine(rowIndex);
      const runs: SleepRun[] = [];
      let lastNonEmptyRunEnd = -1;
      for (let col = 0; col < cols; col += 1) {
        const cell = line?.getCell(col);
        if (!cell) continue;
        if (cell.getWidth() === 0) {
          const combining = cell.getChars();
          if (combining && runs.length > 0) {
            const prev = runs[runs.length - 1]!;
            runs[runs.length - 1] = Object.freeze({ ...prev, text: prev.text + combining });
            lastNonEmptyRunEnd = runs.length;
          }
          continue;
        }
        const rawChars = cell.getChars();
        const chars = rawChars || " ";
        const fg = cellColor(cell, true);
        const bg = cellColor(cell, false);
        const inverse = cell.isInverse() !== 0;
        const run: SleepRun = Object.freeze({
          text: chars,
          fg,
          bg,
          ...(cell.isBold() ? { bold: true } : {}),
          ...(cell.isDim() ? { dim: true } : {}),
          ...(cell.isItalic() ? { italic: true } : {}),
          ...(cell.isUnderline() ? { underline: true } : {}),
          ...(inverse ? { inverse: true } : {}),
          ...(cell.isStrikethrough() ? { strike: true } : {}),
          ...(cell.isInvisible() ? { concealed: true } : {}),
        });
        const prev = runs[runs.length - 1];
        if (prev && sleepRunStyleEqual(prev, run)) {
          runs[runs.length - 1] = Object.freeze({ ...prev, text: prev.text + chars });
        } else {
          runs.push(run);
        }
        if (rawChars !== "" || bg.kind !== "default" || inverse) {
          lastNonEmptyRunEnd = runs.length;
        }
      }
      if (lastNonEmptyRunEnd <= 0) {
        lines.push(Object.freeze([]));
      } else {
        const kept = runs.slice(0, lastNonEmptyRunEnd);
        const tail = kept[kept.length - 1]!;
        if (tail.bg.kind === "default" && !tail.inverse) {
          const trimmedTail = tail.text.replace(/ +$/, "");
          if (trimmedTail.length === 0) kept.pop();
          else if (trimmedTail.length !== tail.text.length) kept[kept.length - 1] = Object.freeze({ ...tail, text: trimmedTail });
        }
        lines.push(Object.freeze(kept));
      }
    }

    const metrics = this.measureGrid();
    const exactTypography = metrics
      ? Object.freeze({
        fontSizePx: this.renderedFontSize(),
        rowHeightPx: metrics.cellHeight,
        gridWidthPx: Math.ceil(metrics.contentWidth),
        padX: metrics.padX,
        padY: metrics.padY,
      })
      : undefined;
    const following = isAlt || buffer.viewportY >= buffer.baseY;
    return Object.freeze({
      source: "live" as const,
      cols,
      rows,
      lines: Object.freeze(lines),
      capturedAt: Date.now(),
      truncated: false,
      ...(exactTypography ? { exactTypography } : {}),
      initialScroll: Object.freeze({
        following,
        scrollTopRow: Math.max(0, buffer.viewportY - startRow),
      }),
    });
  }

  // Moves the live terminal shell into another container inside the same
  // document (single-terminal → workspace cell promotion) without touching
  // xterm, the buffer, or the WebSocket transport and without emitting resize.
  reparentTo(nextRoot: HTMLElement, workspaceCell: boolean): void {
    if (this.closed) return;
    this.saveScrollAnchor();
    this.setIdentityDetails(false);
    this.setSheet(false);
    this.clearLinkInteractions();
    this.workspaceCellMode = workspaceCell;
    if (this.textSectionScope) {
      this.textSectionScope.textContent = workspaceCell ? " \u00b7 this pane only" : " \u00b7 this view only";
    }
    if (workspaceCell && this.identityDashboardLink) {
      this.identityDashboardLink.hidden = true;
      this.identityDashboardLink.remove();
    }
    if (workspaceCell && this.filesToolbarBtn) {
      this.filesToolbarBtn.hidden = true;
      this.filesToolbarBtn.remove();
    }
    if (workspaceCell && this.notesToolbarBtn) {
      this.notesToolbarBtn.hidden = true;
      this.notesToolbarBtn.remove();
    }
    if (workspaceCell && this.quickShellToolbarBtn) {
      this.quickShellToolbarBtn.hidden = true;
      this.quickShellToolbarBtn.remove();
    }
    if (workspaceCell && this.agentsToolbarBtn) {
      this.agentsToolbarBtn.hidden = true;
      this.agentsToolbarBtn.remove();
    }
    if (workspaceCell && this.agentsMenu) {
      this.agentsMenu.dispose();
      this.agentsMenu = undefined;
    }
    if (workspaceCell && this.agentsToolbarGroup) {
      this.agentsToolbarGroup.remove();
      this.agentsToolbarGroup = undefined;
    }
    if (workspaceCell) {
      this.syncQuickShellControls();
      this.syncAgentsTile();
    }
    if (this.shell.parentElement !== nextRoot) {
      nextRoot.replaceChildren(this.shell);
    }
    this.restoreScrollAnchor();
    this.scheduleAutoFitFont();
    this.updateFitWidthChip();
  }

  updateHostPolicy(next: Readonly<{
    claimFocusOnCommit?: CommitFocusPolicy;
    onScrollbackChanged?: (rows: ScrollbackRows) => void;
    watchReadOnly?: UnifiedTerminalPageOptions["watchReadOnly"];
    siblingLiveScopes?: SessionSwitcherHostCallbacks["siblingLiveScopes"];
    focusSibling?: SessionSwitcherHostCallbacks["focusSibling"];
    canSplitSession?: SessionSwitcherHostCallbacks["canSplitSession"];
    splitSession?: SessionSwitcherHostCallbacks["splitSession"];
    canOpenSessionAsTab?: SessionSwitcherHostCallbacks["canOpenSessionAsTab"];
    openSessionAsTab?: SessionSwitcherHostCallbacks["openSessionAsTab"];
    loadWorkspaces?: SessionSwitcherHostCallbacks["loadWorkspaces"];
    workspaceNamesForSession?: SessionSwitcherHostCallbacks["workspaceNamesForSession"];
    activeWorkspaceLabel?: SessionSwitcherHostCallbacks["activeWorkspaceLabel"];
    agentGroupOrder?: () => AgentGroupOrderSource | undefined;
    onOpenAllAgents?: (query?: string) => void;
    getFinishedKeys?: () => ReadonlySet<string>;
    onJumpNextAttention?: () => void;
    beginFileActivation?: UnifiedTerminalPageOptions["beginFileActivation"];
    onOpenFile?: UnifiedTerminalPageOptions["onOpenFile"];
    onBrowseFiles?: UnifiedTerminalPageOptions["onBrowseFiles"];
    onOpenNotes?: UnifiedTerminalPageOptions["onOpenNotes"];
    onQuickShell?: UnifiedTerminalPageOptions["onQuickShell"];
    onSleepPane?: UnifiedTerminalPageOptions["onSleepPane"];
    onOpenAgent?: UnifiedTerminalPageOptions["onOpenAgent"];
  }>): void {
    if (this.closed) return;
    this.claimFocusPolicy = next.claimFocusOnCommit;
    this.onScrollbackChangedCb = next.onScrollbackChanged;
    this.watchReadOnlyPolicy = next.watchReadOnly;
    this.beginFileActivationCb = next.beginFileActivation;
    this.onOpenFileCb = next.onOpenFile;
    this.onBrowseFilesCb = next.onBrowseFiles;
    this.onOpenNotesCb = next.onOpenNotes;
    this.onQuickShellCb = next.onQuickShell;
    this.onSleepPaneCb = next.onSleepPane;
    this.onOpenAgentCb = next.onOpenAgent;
    if (this.identitySleepButton) {
      this.identitySleepButton.hidden = !this.onSleepPaneCb;
    }
    this.syncFilesToolbarButton();
    this.syncNotesToolbarButton();
    this.syncQuickShellControls();
    if (!next.watchReadOnly) {
      this.watchReadOnlyLink.hidden = true;
      this.watchReadOnlyLink.removeAttribute("href");
    }
    this.sessionSwitchHostCallbacks = Object.freeze({
      ...(next.siblingLiveScopes ? { siblingLiveScopes: next.siblingLiveScopes } : {}),
      ...(next.focusSibling ? { focusSibling: next.focusSibling } : {}),
      ...(next.canSplitSession ? { canSplitSession: next.canSplitSession } : {}),
      ...(next.splitSession ? { splitSession: next.splitSession } : {}),
      ...(next.canOpenSessionAsTab ? { canOpenSessionAsTab: next.canOpenSessionAsTab } : {}),
      ...(next.openSessionAsTab ? { openSessionAsTab: next.openSessionAsTab } : {}),
      ...(next.loadWorkspaces ? { loadWorkspaces: next.loadWorkspaces } : {}),
      ...(next.workspaceNamesForSession ? { workspaceNamesForSession: next.workspaceNamesForSession } : {}),
      ...(next.activeWorkspaceLabel ? { activeWorkspaceLabel: next.activeWorkspaceLabel } : {}),
      ...(next.onOpenAllAgents ? { onOpenAllAgents: next.onOpenAllAgents } : {}),
      ...(next.getFinishedKeys ? { getFinishedKeys: next.getFinishedKeys } : {}),
      ...(next.onJumpNextAttention ? { onJumpNextAttention: next.onJumpNextAttention } : {}),
    });
    this.agentGroupOrderCb = next.agentGroupOrder;
    this.identitySessionSwitcher?.setHostCallbacks(this.buildSwitcherHostCallbacks());
  }

  private readerSplitSyncState(letterSpacing?: string): ReaderSplitSyncState | undefined {
    if (this.closed) return undefined;
    // Reader can render independently of LIVE (preferences, fonts, selection
    // and its own scroll frame). Track both the offset and the length it saw.
    this.syncEvictionForInteractiveRead();
    const cellHeight = this.cellHeightPixels || this.measureCellHeight() || 0;
    const cellWidth = this.cellWidthPixels;
    if (!(cellHeight > 0) || !(cellWidth > 0)) return undefined;
    const theme = unifiedTheme(this.activeThemeID);
    const xtermTheme = (this.terminal.options.theme ?? theme.xterm) as Readonly<Record<string, string | undefined>>;
    return Object.freeze({
      terminal: this.terminal,
      cellHeight,
      cellWidth,
      gridWidthPx: this.lastHostWidth || this.host.style.width,
      padXPx: this.gridPadX,
      fontFamily: this.terminal.options.fontFamily ?? terminalFontStack(this.activeTerminalFont),
      fontSizePx: this.renderedFontSize(),
      explicitFontSize: this.resolvedFont().kind === "px",
      letterSpacing: letterSpacing ?? this.renderedLetterSpacing(),
      background: xtermTheme.background ?? theme.background,
      foreground: xtermTheme.foreground ?? theme.foreground,
      selectionBackground: xtermTheme.selectionBackground ?? theme.selectionBackground,
      evictionOffset: this.evictionOffset,
      bufferVersion: this.terminalBufferVersion,
      theme: xtermTheme,
      themeKey: theme.id,
      drawBoldBright: this.terminal.options.drawBoldTextInBrightColors !== false,
    });
  }

  private syncReaderSplit(letterSpacing?: string): void {
    if (!this.readerSplit.open || this.closed) return;
    const state = this.readerSplitSyncState(letterSpacing);
    if (state) this.readerSplit.sync(state);
  }

  // Strictly opt-in Fit width chip for narrow workspace cells clipping at the
  // 9 px font floor. Never mutates tmux geometry automatically.
  private updateFitWidthChip(): void {
    if (this.closed || !this.workspaceCellMode || !this.committed || this.replaying || this.selectMode) {
      this.fitWidthChip.hidden = true;
      return;
    }
    const fontSize = this.renderedFontSize();
    const clipsHorizontally = fontSize <= 9.05 && this.viewport.scrollWidth > this.viewport.clientWidth + 8;
    if (!clipsHorizontally) {
      this.fitWidthChip.hidden = true;
      return;
    }
    const measuredCols = this.measureFitColumns();
    const availability = this.geometryAvailability("fit_width", false, measuredCols);
    if (!availability.enabled || measuredCols === undefined || measuredCols < 20 || measuredCols >= this.committedColumns) {
      this.fitWidthChip.hidden = true;
      return;
    }
    const dismissKey = `${this.committedColumns}:${measuredCols}`;
    if (this.fitWidthChipDismissedKey === dismissKey) {
      this.fitWidthChip.hidden = true;
      return;
    }
    const action = this.fitWidthChipAction;
    const text = `tmux \u2192 ${measuredCols} cols`;
    const label = `Resize tmux window to ${measuredCols} columns`;
    const title = `${label} (affects all clients)`;
    if (action.textContent !== text) action.textContent = text;
    if (action.title !== title) action.title = title;
    if (action.getAttribute("aria-label") !== label) action.setAttribute("aria-label", label);
    this.fitWidthChip.hidden = false;
  }

  private renderHistoryBackdrop(fromViewportScroll = false, letterSpacing?: string): void {
    this.cancelHistoryScrollFrame();
    if (this.closed || !this.presented) return;
    const evicted = this.syncEvictionForInteractiveRead();
    if (!fromViewportScroll || evicted > 0) {
      this.syncReaderSplit(letterSpacing);
    }
    const buffer = this.terminal.buffer.active;
    this.syncLiveSearchHighlight(this.searchSegments);
    if (buffer.type !== "normal" || this.syncedBaseY <= 0) {
      this.historyBackdrop.hide();
      return;
    }
    const cellHeight = this.cellHeightPixels || this.measureCellHeight() || 0;
    const cellWidth = this.cellWidthPixels;
    if (!(cellHeight > 0) || !(cellWidth > 0)) return;
    const theme = unifiedTheme(this.activeThemeID);
    const xtermTheme = (this.terminal.options.theme ?? theme.xterm) as Readonly<Record<string, string | undefined>>;
    this.historyBackdrop.sync({
      historyRows: Math.min(this.syncedBaseY, buffer.baseY),
      cols: this.terminal.cols,
      cellHeight,
      cellWidth,
      rowZeroY: this.rowZeroY,
      gridWidthPx: this.lastHostWidth || this.host.style.width,
      fontFamily: this.terminal.options.fontFamily ?? terminalFontStack(this.activeTerminalFont),
      fontSizePx: this.renderedFontSize(),
      letterSpacing: letterSpacing ?? this.renderedLetterSpacing(),
      background: xtermTheme.background ?? theme.background,
      foreground: xtermTheme.foreground ?? theme.foreground,
      selectionBackground: xtermTheme.selectionBackground ?? theme.selectionBackground,
      scrollTop: this.viewport.scrollTop,
      viewportHeight: this.viewport.clientHeight,
      evictionOffset: this.evictionOffset,
      buffer: this.terminal.buffer.normal,
      theme: xtermTheme,
      themeKey: theme.id,
      drawBoldBright: this.terminal.options.drawBoldTextInBrightColors !== false,
      selection: this.terminal.getSelectionPosition(),
    });
  }

  private applyCanonicalScroll(deferBackdrop = false): void {
    if (!deferBackdrop) {
      this.lastSyncedScrollTop = this.viewport.scrollTop;
      this.refreshPendingLiveAnchor();
    }
    const cellHeight = this.cellHeightPixels || this.measureCellHeight();
    if (cellHeight === undefined) {
      this.scheduleReconcile();
      return;
    }
    this.cellHeightPixels = cellHeight;
    this.pinXtermToLiveTail();
    this.syncEvictionForInteractiveRead();
    if (!deferBackdrop) {
      this.renderHistoryBackdrop();
    } else if (this.historyScrollFrame === undefined) {
      // Keep scroll bookkeeping synchronous. Paint the latest history window
      // once per animation frame instead of mutating row transforms inside the
      // scroll handler (avoids Firefox's scroll-linked positioning warning and
      // coalesces rapid scroll bursts). Any intervening synchronous render
      // cancels this frame so duplicate renders cannot occur.
      const gen = this.generation;
      const epoch = this.presentationEpoch;
      this.historyScrollFrame = requestAnimationFrame(() => {
        this.historyScrollFrame = undefined;
        if (this.closed || !this.presented || this.generation !== gen || this.presentationEpoch !== epoch) return;
        this.renderHistoryBackdrop(true);
      });
    }
    this.updateScrollBottomButton();
  }

  private handleTerminalRender(): void {
    if (this.closed || !this.presented || this.replaying || this.fitting || this.applyingProjection) return;
    if (this.terminal.modes.synchronizedOutputMode) return;
    if (this.veilAwaitingSyncOutput && this.veilEl !== undefined) {
      this.veilAwaitingSyncOutput = false;
      this.scheduleVeilReleaseFrames(this.generation);
    }
    this.syncFormulaChip();
    if (this.searchOpen && this.searchInput.value.length > 0 && this.searchedBufferVersion !== this.terminalBufferVersion) {
      this.scheduleSearchRefresh();
    }
    const buffer = this.terminal.buffer.active;
    if (this.syncOutputScrollDeferred) {
      this.syncOutputScrollDeferred = false;
      if (this.backlogCoalesce === undefined && buffer.type === "normal") {
        if (this.deferHiddenLiveScroll(this.generation)) return;
        const decision = this.liveScrollDecision();
        this.syncNativeScroll(decision.followTail, decision.anchor);
        return;
      }
      if (!(typeof document !== "undefined" && document.hidden)) this.syncReaderSplit();
      this.scheduleReconcile();
      return;
    }
    const rowsChanged = buffer.baseY !== this.syncedBaseY || this.pendingEvictions > 0;
    if (this.backlogCoalesce === undefined && buffer.type === "normal" && rowsChanged) {
      if (this.deferHiddenLiveScroll(this.generation)) return;
      const decision = this.liveScrollDecision();
      this.syncNativeScroll(decision.followTail, decision.anchor);
      return;
    }
    if (this.followingTail && this.autoHorizFollow) {
      this.revealCursorHorizontally(false);
    }
    // xterm queues its render before the write callback. A matching LIVE
    // projection can already be complete or still queued for this same paint.
    // Preserve independent presentation, geometry and display-scale changes.
    const currentDpr = typeof window !== "undefined" ? (window.devicePixelRatio || 1) : 1;
    const pendingProjection = this.liveScrollFrame !== undefined
      && this.pendingLiveScroll?.generation === this.generation
      && this.pendingLiveScroll.anchor.bufferType === buffer.type && this.projectedBufferVersion >= 0;
    if (!rowsChanged && this.backlogCoalesce === undefined
      && this.projectedBuffer === buffer.type && (pendingProjection || this.projectedBufferVersion === this.terminalBufferVersion)
      && this.projectedDevicePixelRatio === currentDpr
      && !this.needsRendererRefresh && this.cellHeightPixels > 0 && this.cellWidthPixels > 0) return;
    if (!(typeof document !== "undefined" && document.hidden)) this.syncReaderSplit();
    this.scheduleReconcile();
  }

  private handleXtermScroll(line: number): void {
    if (this.closed || this.applyingProjection || this.terminal.buffer.active.type !== "normal") return;
    const baseY = this.terminal.buffer.normal.baseY;
    const normal = this.normalBuffer;
    // Reconcile while the parser still has the scrolling margins. The same
    // write may reset them before any LIVE callback or paint.
    const innerScroll = normal && normal.scrollTop > 0 && line === baseY
      && this.activeBufferType === "normal" && this.writesInFlight > 0;
    if (normal && (this.regionArchive || innerScroll)) this.reconcileRegionScroll(normal);
    if (this.replaying || this.fitting) return;
    if (this.terminal.modes.synchronizedOutputMode) {
      this.syncOutputScrollDeferred = true;
      return;
    }
    if (line < baseY) {
      const cellHeight = this.cellHeightPixels || this.measureCellHeight();
      if (cellHeight !== undefined && !this.historyDrag?.active) {
        const deltaRows = baseY - Math.max(0, Math.floor(line));
        this.viewport.scrollTop = Math.max(0, this.viewport.scrollTop - deltaRows * cellHeight);
        this.followingTail = this.isFollowingTail();
        this.applyCanonicalScroll();
        return;
      }
      this.pinXtermToLiveTail();
      this.renderHistoryBackdrop();
    }
  }

  private reconcileRegionScroll(normal: XtermNormalBuffer): void {
    const archive = this.regionArchive;
    this.regionArchive = undefined;
    const offset = archive?.offset ?? this.evictionOffset + this.pendingEvictions;
    const base = offset + (archive?.base ?? this.terminal.buffer.normal.baseY);
    const count = archive?.count ?? 0;
    const top = base + normal.scrollTop, bottom = base + normal.scrollBottom;
    // History retains absolute row ids. Fixed rows above and below the
    // region advance with the screen. An inner LF moves rows in place,
    // whereas inner SU takes rows out of order. Drop ambiguous ranges.
    const shift = (first: number, last: number): number | undefined => {
      if (last < base || (top === base && last <= bottom)) return 0;
      if ((first >= base && last < top) || first > bottom) return count;
      return undefined;
    };
    // A burst can trim more than a screen without displacing fixed rows.
    this.trackedBufferLength += count;
    this.readerSplit.reconcileRegionScroll(shift);
    const anchor = this.selectionAnchor;
    if (anchor) {
      const delta = shift(anchor.absRow, anchor.absRow);
      if (delta === undefined) {
        this.selectionAnchor = undefined;
        this.finishHistoryDrag(false);
      } else {
        anchor.absRow += delta;
        if (this.historyDrag) this.historyDrag.anchorAbsRow += delta;
      }
    }
    const range = archive ? archive.selection : this.terminal.getSelectionPosition();
    if (!range) return;
    const { start, end } = range;
    const delta = shift(offset + start.y, offset + end.y);
    if (delta === undefined) {
      this.selectionAnchor = undefined;
      this.finishHistoryDrag(false);
      this.terminal.clearSelection();
    } else if (archive && delta > 0) {
      // xterm adjusts its selection on trim only. Restore the original
      // screen-relative range after the complete series of inserts and trims.
      const row = this.terminal.buffer.normal.baseY + (start.y - archive.base);
      this.terminal.select(start.x, row, (end.y - start.y) * this.terminal.cols + end.x - start.x);
      this.reconcileLiveSelection();
    }
  }

  private selectHistoryWord(row: number, column: number): void {
    const line = this.terminal.buffer.normal.getLine(row);
    if (!line) return;
    const separators = this.terminal.options.wordSeparator ?? " ()[]{}',\"`─‘’|";
    const isSep = (ch: string): boolean => ch === "" || separators.includes(ch);
    const charAt = (col: number): string => line.getCell(col)?.getChars() || " ";
    const cols = this.terminal.cols;
    const clampedCol = Math.max(0, Math.min(cols - 1, column));
    const clickedSep = isSep(charAt(clampedCol));
    let start = clampedCol;
    let end = clampedCol + 1;
    while (start > 0 && isSep(charAt(start - 1)) === clickedSep) start -= 1;
    while (end < cols && isSep(charAt(end)) === clickedSep) end += 1;
    this.selectionAnchor = { absRow: this.evictionOffset + row, col: start };
    this.terminal.select(start, row, Math.max(1, end - start));
    this.reconcileLiveSelection();
  }

  private selectHistoryLogicalLine(row: number): void {
    const normal = this.terminal.buffer.normal;
    let start = Math.max(0, Math.min(normal.length - 1, row));
    let end = start;
    while (start > 0 && normal.getLine(start)?.isWrapped) start -= 1;
    while (end + 1 < normal.length && normal.getLine(end + 1)?.isWrapped) end += 1;
    this.selectionAnchor = { absRow: this.evictionOffset + start, col: 0 };
    this.terminal.selectLines(start, end);
    this.reconcileLiveSelection();
  }

  private updateHistoryDragSelection(clientX: number, clientY: number): void {
    const drag = this.historyDrag;
    if (!drag || !drag.active) return;
    if (this.terminal.buffer.active.type !== "normal") {
      this.finishHistoryDrag(false);
      return;
    }
    this.syncEvictionForInteractiveRead();
    const focus = this.bufferCellAtClientPoint(clientX, clientY, true, "boundary");
    if (!focus) return;
    const cols = this.terminal.cols;
    const maxRow = Math.max(0, this.terminal.buffer.normal.length - 1);
    const rawAnchorRow = drag.anchorAbsRow - this.evictionOffset;
    const anchorRow = rawAnchorRow < 0 ? 0 : Math.min(maxRow, rawAnchorRow);
    const anchorCol = rawAnchorRow < 0 ? 0 : drag.anchorCol;
    const forward = anchorRow < focus.row
      || (anchorRow === focus.row && anchorCol <= focus.column);
    let startRow = forward ? anchorRow : focus.row;
    let startCol = forward ? anchorCol : focus.column;
    const endRow = forward ? focus.row : anchorRow;
    const endCol = forward ? focus.column : anchorCol;
    if (startCol >= cols && endRow > startRow) {
      startRow += 1;
      startCol = 0;
    }
    const length = (endRow - startRow) * cols + (endCol - startCol);
    if (length <= 0) {
      this.terminal.clearSelection();
    } else {
      this.terminal.select(Math.max(0, Math.min(cols - 1, startCol)), startRow, length);
      this.reconcileLiveSelection();
    }
  }

  private ensureHistoryDragScroll(): void {
    const drag = this.historyDrag;
    if (!drag || !drag.active || drag.scrollFrame !== undefined) return;
    const step = () => {
      const current = this.historyDrag;
      if (!current || !current.active || this.closed || this.selectMode) {
        if (current) current.scrollFrame = undefined;
        return;
      }
      const bounds = this.viewport.getBoundingClientRect();
      const edge = 24;
      let delta = 0;
      if (current.lastClientY < bounds.top + edge) {
        delta = -Math.max(4, Math.min(24, Math.round((bounds.top + edge - current.lastClientY) / 2)));
      } else if (current.lastClientY > bounds.bottom - edge) {
        delta = Math.max(4, Math.min(24, Math.round((current.lastClientY - (bounds.bottom - edge)) / 2)));
      }
      if (delta === 0) {
        current.scrollFrame = undefined;
        return;
      }
      const before = this.viewport.scrollTop;
      const maximumTop = Math.max(0, this.viewport.scrollHeight - this.viewport.clientHeight);
      this.viewport.scrollTop = Math.max(0, Math.min(maximumTop, before + delta));
      if (this.viewport.scrollTop !== before) {
        this.followingTail = this.isFollowingTail();
        this.applyCanonicalScroll();
        this.updateHistoryDragSelection(current.lastClientX, current.lastClientY);
      }
      current.scrollFrame = requestAnimationFrame(step);
    };
    const bounds = this.viewport.getBoundingClientRect();
    if (drag.lastClientY < bounds.top + 24 || drag.lastClientY > bounds.bottom - 24) {
      drag.scrollFrame = requestAnimationFrame(step);
    }
  }

  private stopHistoryDragScroll(): void {
    if (this.historyDrag?.scrollFrame !== undefined) {
      cancelAnimationFrame(this.historyDrag.scrollFrame);
      this.historyDrag.scrollFrame = undefined;
    }
  }

  private finishHistoryDrag(allowFocusOnClick: boolean): void {
    const drag = this.historyDrag;
    this.stopHistoryDragScroll();
    this.historyDrag = undefined;
    if (allowFocusOnClick && (drag?.startedInHistory || drag?.active) && !this.closed && !this.selectMode) {
      this.focusTerminalPreservingKeyboard();
    }
  }

  private scheduleReconcile(): void {
    if (this.closed || !this.presented || this.reconcileFrame !== undefined || this.writesInFlight !== 0 || this.replaying || this.fitting) return;
    this.reconcileFrame = requestAnimationFrame(() => {
      this.reconcileFrame = undefined;
      if (this.closed || !this.presented || this.writesInFlight !== 0 || this.replaying || this.fitting) return;
      if (this.terminal.modes.synchronizedOutputMode) {
        this.syncOutputScrollDeferred = true;
        return;
      }
      const anchor = this.captureResizeAnchor();
      this.syncNativeScroll(anchor.following, anchor);
    });
  }

  private bufferChanged(type: "normal" | "alternate"): void {
    if (type === this.activeBufferType) return;
    if (!this.presented) {
      if (this.activeBufferType === "normal" && this.parkedAnchor?.bufferType === "normal") {
        this.normalAnchor = this.parkedAnchor;
      }
      this.activeBufferType = type;
      this.projectedRow = -1;
      this.needsRendererRefresh = true;
      if (type === "alternate") {
        this.cancelHistoryScrollFrame();
        this.finishHistoryDrag(false);
        this.selectionAnchor = undefined;
        this.historyBackdrop.hide();
        this.parkedAnchor = { bufferType: "alternate", row: 0, fraction: 0, scalarRemainder: 0, following: true };
      } else {
        this.parkedAnchor = this.normalAnchor;
      }
      return;
    }
    if (this.activeBufferType === "normal") {
      this.normalAnchor = this.captureAnchor("normal", this.terminal.buffer.normal.baseY);
    }
    this.activeBufferType = type;
    this.projectedRow = -1;
    this.clearLinkInteractions();
    if (type === "alternate") {
      this.cancelHistoryScrollFrame();
      this.finishHistoryDrag(false);
      this.selectionAnchor = undefined;
      this.historyBackdrop.hide();
      this.syncNativeScroll(true);
    } else {
      this.syncNativeScroll(this.normalAnchor.following, this.normalAnchor);
    }
    // Width refits are refused on the alternate screen.
    this.syncReaderSplit();
    if (this.searchOpen) this.runSearch(false);
    this.updateGeometryControl();
    this.updateFitWidthChip();
  }

  private scrollToBottom(): void {
    this.syncNativeScroll(true);
  }

  // The size xterm is painting right now, which is what a zoom step must move
  // by one. In auto mode this is the fitted size, not the stored preference:
  // stepping the stored number is exactly the defect auto sizing must prevent (a phone
  // fitted to 9px jumped to 15px on the first "Zoom in").
  private renderedFontSize(): number {
    return this.terminal.options.fontSize ?? UNIFIED_SEED_FONT_SIZE;
  }

  // Coalesces high-frequency ResizeObserver deliveries (such as dragging a
  // workspace divider across multiple panes) to at most one fitFont pass per
  // animation frame.
  private scheduleAutoFitFont(): void {
    if (this.closed || !this.presented || !this.prepared || this.autoFitFrame !== undefined) return;
    if (this.reconcileFrame !== undefined) {
      cancelAnimationFrame(this.reconcileFrame);
      this.reconcileFrame = undefined;
    }
    this.autoFitFrame = requestAnimationFrame(() => {
      this.autoFitFrame = undefined;
      this.autoFitFont();
    });
  }

  // Captures the scroll anchor for a viewport resize (divider drag, window
  // resize, or Reader Split toggle). When the operator was pinned to the live
  // tail and has not scrolled away (`scrollTop` still equals our last synced
  // position), preserve `following: true` so shrinking the viewport re-pins
  // cleanly to the bottom instead of drifting into scrollback.
  private captureResizeAnchor(): ScrollAnchor {
    if (this.parkedAnchor !== undefined) {
      return this.parkedAnchor;
    }
    const captured = this.captureAnchor();
    if (this.followingTail && (Math.abs(this.viewport.scrollTop - this.lastSyncedScrollTop) <= 2 || this.movedByLayout())) {
      return { ...captured, following: true };
    }
    return captured;
  }

  private fontScope(): string | undefined {
    return terminalFontScope(this.preferenceScope ?? this.scrollbackScope, this.fontScopeContext);
  }

  private legacyFontScope(): string | undefined {
    if (!this.preferenceScope || !this.scrollbackScope || this.preferenceScope === this.scrollbackScope) return undefined;
    return terminalFontScope(this.scrollbackScope, this.fontScopeContext);
  }

  /**
   * Rebinds this pane's device-local font-override namespace when a live
   * terminal controller is reparented into a workspace, reused across an
   * in-place workspace switch, or promoted from a scratch workspace to a saved
   * workspace. Immediately reconciles the rendered font size to the new
   * context's stored override (or global default) without reconnecting.
   *
   * When `options.carry` is true (split promotion from `/terminal`, `+ New
   * scratch`, or Save-as promotion), an active in-memory override is copied
   * into the destination scope if it has no stored override yet so the pane
   * keeps its visual size without linking back to the origin scope.
   */
  setFontScopeContext(context: string | undefined, options?: Readonly<{ carry?: boolean }>): void {
    if (this.closed) return;
    const normalized = context && context.length > 0 ? context : undefined;
    if (this.fontScopeContext === normalized) return;
    const prevResolved = this.resolvedFont();
    const prevOverride = this.fontOverride;
    this.fontScopeContext = normalized;
    const stored = readTerminalFontOverrideWithFallback(this.fontScope(), this.legacyFontScope());
    if (stored !== null) {
      this.fontOverride = stored;
    } else if (options?.carry && prevOverride !== null) {
      this.fontOverride = prevOverride;
      saveTerminalFontOverride(this.fontScope(), prevOverride, undefined, this.legacyFontScope());
    } else {
      this.fontOverride = null;
    }
    const nextResolved = this.resolvedFont();
    readComposerHeightOverrideWithFallback(this.fontScope(), this.legacyFontScope());
    this.composer?.setHeightScope(this.fontScope(), options);
    this.syncFontPresentation();
    if (!resolvedTerminalFontEqual(prevResolved, nextResolved)) {
      if (this.autoFitFrame !== undefined) {
        cancelAnimationFrame(this.autoFitFrame);
        this.autoFitFrame = undefined;
      }
      if (nextResolved.kind === "fit") {
        if (this.presented) this.autoFitFont();
        else this.needsRendererRefresh = true;
      } else {
        this.applyFontSize(nextResolved.px, this.captureAnchor());
      }
    }
  }

  private resolvedFont(): ResolvedTerminalFont {
    return resolveTerminalFontMode(this.fontOverride, this.defaultFont);
  }

  private effectiveFont(): number | null {
    const resolved = this.resolvedFont();
    return resolved.kind === "px" ? resolved.px : null;
  }

  private syncFontPresentation(): void {
    const resolved = this.resolvedFont();
    const effective = resolved.kind === "px" ? resolved.px : null;
    this.shell.dataset.fontBaseline = fontBaselineAttribute(effective);
    this.shell.dataset.fontFit = fontFitAttribute(resolved);
    this.shell.dataset.fontSource = this.fontOverride !== null ? "terminal" : "default";
    if (this.textFitButtons) {
      for (const mode of ["both", "width", "height"] as const) {
        const active = resolved.kind === "fit" && resolved.fit === mode;
        this.textFitButtons[mode].setAttribute("aria-pressed", active ? "true" : "false");
      }
    }
    if (!this.fontReadout || !this.fontResetButton) return;
    if (resolved.kind === "fit") {
      const fitLabel = resolved.fit === "both" ? "Fit both" : resolved.fit === "width" ? "Fit width" : "Fit height";
      const clampSuffix = this.lastFitClamp === "min" ? " (min)" : this.lastFitClamp === "max" ? " (max)" : "";
      const pxText = this.terminal ? `${formatRenderedFontPx(this.renderedFontSize())} px${clampSuffix}` : "";
      this.fontReadout.textContent = pxText ? `${pxText} \u00b7 ${fitLabel}` : fitLabel;
    } else {
      const scopeText = this.fontOverride !== null
        ? (this.fontScopeContext ? "This pane" : "This terminal")
        : "Default";
      this.fontReadout.textContent = `${resolved.px} px \u00b7 ${scopeText}`;
    }
    // Reset keeps its place and dims, so nothing moves under the finger that
    // pressed + or a fit mode.
    const canReset = terminalFontOverrideDiffersFromDefault(this.fontOverride, this.defaultFont);
    const defLabel = this.defaultFont === null ? "Fit both" : `${this.defaultFont} px`;
    this.fontResetButton.setAttribute("aria-disabled", canReset ? "false" : "true");
    this.fontResetButton.title = canReset ? `Reset to default (${defLabel})` : `Already at default (${defLabel})`;
    this.fontResetButton.setAttribute("aria-label", `Reset to default (${defLabel})`);
  }

  // The resize path. An explicit font size is not a starting point the viewport
  // may overrule, so a box change only re-anchors; fit modes re-run local fitting.
  private autoFitFont(): void {
    if (this.closed || !this.presented || !this.prepared) return;
    if (this.fitting) {
      this.scheduleAutoFitFont();
      return;
    }
    const resolved = this.resolvedFont();
    if (resolved.kind === "px") {
      if (this.viewport.clientWidth <= 0 || this.viewport.clientHeight <= 0) {
        this.scheduleAutoFitFont();
        return;
      }
      this.applyFontSize(resolved.px, this.captureResizeAnchor());
      return;
    }
    this.fitFont(resolved.fit);
  }

  // Local text fitting modes (Both / Width / Height): adjusts THIS pane's font
  // size only — never alters global defaults, sibling panes, or tmux geometry.
  private requestTextFit(fit: TerminalFontFit): void {
    this.dropVeil();
    if (this.autoFitFrame !== undefined) {
      cancelAnimationFrame(this.autoFitFrame);
      this.autoFitFrame = undefined;
    }
    if (fit === "height") {
      this.autoHorizFollow = true;
    }
    this.lastFitClamp = "none";
    this.fontOverride = overrideForTerminalFontFit(fit, this.defaultFont);
    saveTerminalFontOverride(this.fontScope(), this.fontOverride, undefined, this.legacyFontScope());
    this.syncFontPresentation();
    this.autoFitFont();
  }

  private requestAutoFont(): void {
    this.requestTextFit("both");
  }

  // Zoom in / Zoom out: adjusts font size for THIS terminal on THIS device
  // only. Never mutates OperatorPreferencesService or sibling panes.
  private setFontSize(value: number): void {
    this.dropVeil();
    if (this.autoFitFrame !== undefined) {
      cancelAnimationFrame(this.autoFitFrame);
      this.autoFitFrame = undefined;
    }
    this.lastFitClamp = "none";
    const next = clampTerminalFontPx(value);
    this.fontOverride = Object.freeze({ mode: "px", px: next });
    saveTerminalFontOverride(this.fontScope(), this.fontOverride, undefined, this.legacyFontScope());
    this.syncFontPresentation();
    this.applyFontSize(next, this.captureAnchor());
  }

  // Clears this terminal's local zoom override so it follows the global default.
  private resetFontToDefault(): void {
    this.dropVeil();
    if (this.autoFitFrame !== undefined) {
      cancelAnimationFrame(this.autoFitFrame);
      this.autoFitFrame = undefined;
    }
    this.lastFitClamp = "none";
    this.fontOverride = null;
    saveTerminalFontOverride(this.fontScope(), null, undefined, this.legacyFontScope());
    this.syncFontPresentation();
    if (this.defaultFont === null) this.autoFitFont();
    else this.applyFontSize(this.defaultFont, this.captureAnchor());
  }

  private isCursorHorizontallyVisible(): boolean {
    if (this.viewport.scrollWidth <= this.viewport.clientWidth + 1) return true;
    const cellWidth = this.cellWidthPixels;
    if (!(cellWidth > 0) || this.terminal.cols <= 0) return true;
    const cursorCol = Math.max(0, Math.min(this.terminal.cols - 1, this.terminal.buffer.active.cursorX));
    const cursorLeft = this.gridPadX + cursorCol * cellWidth;
    const cursorRight = cursorLeft + cellWidth;
    return cursorLeft >= this.viewport.scrollLeft - 1
      && cursorRight <= this.viewport.scrollLeft + this.viewport.clientWidth + 1;
  }

  private revealCursorHorizontally(force = false): void {
    if (this.closed || !this.presented || this.selectMode) return;
    const resolved = this.resolvedFont();
    if (resolved.kind !== "fit" || resolved.fit !== "height") return;
    if (!force && !this.autoHorizFollow) return;
    if (this.viewport.scrollWidth <= this.viewport.clientWidth + 1) return;
    const cellWidth = this.cellWidthPixels;
    if (!(cellWidth > 0) || this.terminal.cols <= 0) return;
    if (force) this.autoHorizFollow = true;
    const cursorCol = Math.max(0, Math.min(this.terminal.cols - 1, this.terminal.buffer.active.cursorX));
    const cursorLeft = this.gridPadX + cursorCol * cellWidth;
    const cursorRight = cursorLeft + cellWidth;
    const viewLeft = this.viewport.scrollLeft;
    const viewWidth = this.viewport.clientWidth;
    const viewRight = viewLeft + viewWidth;
    const margin = Math.min(cellWidth * 2, Math.floor(viewWidth * 0.15));
    const maxLeft = Math.max(0, this.viewport.scrollWidth - viewWidth);
    let targetLeft = viewLeft;
    if (cursorRight > viewRight) {
      targetLeft = Math.min(maxLeft, Math.ceil(cursorRight + margin - viewWidth));
    } else if (cursorLeft < viewLeft) {
      targetLeft = Math.max(0, Math.floor(cursorLeft - margin));
    } else {
      return;
    }
    if (Math.abs(targetLeft - viewLeft) >= 1) {
      this.viewport.scrollLeft = targetLeft;
      this.lastSyncedScrollLeft = this.viewport.scrollLeft;
    }
  }

  private applyFontSize(value: number, anchor: ScrollAnchor): void {
    if (this.closed) return;
    if (!this.presented) {
      if (Math.abs((this.terminal.options.fontSize ?? UNIFIED_SEED_FONT_SIZE) - value) >= 0.01) {
        this.terminal.options.fontSize = value;
        this.needsRendererRefresh = true;
      }
      this.syncFontPresentation();
      return;
    }
    if (Math.abs((this.terminal.options.fontSize ?? UNIFIED_SEED_FONT_SIZE) - value) < 0.01) {
      this.syncFontPresentation();
      this.syncNativeScroll(anchor.following, anchor);
      return;
    }
    if (this.fontSizeFrame !== undefined) {
      cancelAnimationFrame(this.fontSizeFrame);
      this.fontSizeFrame = undefined;
    }
    this.fitting = true;
    const admission = this.prepared;
    const replaying = this.replaying;
    const epoch = this.presentationEpoch;
    const scrollEpoch = this.userScrollEpoch;
    this.terminal.options.fontSize = value;
    this.syncFontPresentation();
    this.fontSizeFrame = requestAnimationFrame(() => {
      this.fontSizeFrame = undefined;
      if (this.closed) return;
      this.fitting = false;
      if (!this.presented || epoch !== this.presentationEpoch) return;
      // A replay may finish between the font change and this layout callback.
      // Its fresh transcript owns the viewport; an older anchor must not move it.
      // Likewise, if the user scrolled while this frame was pending, respect the
      // newer reading position instead of snapping back to the pre-scroll anchor.
      const effective = this.parkedAnchor
        ?? (this.userScrollEpoch !== scrollEpoch ? this.captureAnchor() : anchor);
      const preserveTail = effective.following
        || (this.userScrollEpoch === scrollEpoch
          && this.followingTail
          && (Math.abs(this.viewport.scrollTop - this.lastSyncedScrollTop) <= 2 || this.movedByLayout()));
      const resolvedAnchor = preserveTail === effective.following ? effective : { ...effective, following: preserveTail };
      if (!replaying && !this.replaying && this.prepared === admission) {
        this.backlogScrollSyncDeferred = false;
        this.syncNativeScroll(resolvedAnchor.following, resolvedAnchor);
      } else {
        this.scheduleReconcile();
      }
    });
  }

  private fitFont(fit: TerminalFontFit = "both"): void {
    if (this.closed || this.fitting || !this.prepared) return;
    const screen = this.renderedScreen();
    const bounds = screen?.getBoundingClientRect();
    if (!bounds || bounds.width <= 0 || bounds.height <= 0 || this.viewport.clientWidth <= 0 || this.viewport.clientHeight <= 0) {
      this.scheduleReconcile();
      return;
    }
    const basePad = this.baseHorizontalPadding();
    const horizontalPadding = basePad * 2;
    const verticalPadding = basePad > 0 ? basePad * 2 : 16;
    const zoom = this.localZoomFactor();
    const anchor = this.captureResizeAnchor();
    const horizEpochBefore = this.userHorizScrollEpoch;
    const setRenderedFont = (px: number): void => {
      if (Math.abs((this.terminal.options.fontSize ?? UNIFIED_SEED_FONT_SIZE) - px) >= 0.001) {
        this.terminal.options.fontSize = px;
      }
    };
    const probe = createXtermGridProbe({
      fontFamily: this.terminal.options.fontFamily ?? terminalFontStack(this.activeTerminalFont),
      cols: this.terminal.cols,
      rows: this.terminal.rows,
      letterSpacing: this.terminal.options.letterSpacing ?? 0,
      lineHeight: this.terminal.options.lineHeight ?? 1,
      host: this.host,
    });
    // xterm rounds cell dimensions to device pixels, so scaling the current
    // grid by a ratio is neither exact nor repeatable. Pre-search candidate
    // sizes via xterm's exact cell-metric formula (zero `<style>` rewrites) and
    // verify against the live DOM screen bounds so only 0-1 xterm option
    // mutations happen in the common case while remaining exact on every engine.
    const search = (availW: number, availH: number): Readonly<{ best: number; clamped: "none" | "min" | "max" }> => {
      const fitsAxes = (w: number, h: number): boolean => {
        const fitsWidth = Math.ceil(w) <= availW;
        const fitsHeight = h <= availH;
        return fit === "width" ? fitsWidth : fit === "height" ? fitsHeight : (fitsWidth && fitsHeight);
      };
      const measureActual = (candidate: number): Readonly<{ w: number; h: number; fits: boolean }> => {
        setRenderedFont(candidate / 100);
        const measured = screen!.getBoundingClientRect();
        const w = measured.width / zoom;
        const h = measured.height / zoom;
        return { w, h, fits: fitsAxes(w, h) };
      };
      const checkMaxClamp = (m: Readonly<{ w: number; h: number }>): "none" | "max" => {
        const wRoom = Math.ceil(m.w) < availW - 2;
        const hRoom = m.h < availH - 2;
        return (fit === "width" ? wRoom : fit === "height" ? hRoom : (wRoom && hRoom)) ? "max" : "none";
      };

      let probeValid = true;
      let probeLo = 900;
      let probeHi = 2400;
      let probeBest = 900;
      let probeBestDim: Readonly<{ width: number; height: number }> | undefined;
      while (probeLo <= probeHi) {
        const candidate = Math.floor((probeLo + probeHi) / 2);
        const dim = probe.measure(candidate / 100);
        if (!dim) {
          probeValid = false;
          break;
        }
        if (fitsAxes(dim.width, dim.height)) {
          probeBest = candidate;
          probeBestDim = dim;
          probeLo = candidate + 1;
        } else {
          probeHi = candidate - 1;
        }
      }

      if (probeValid) {
        const atProbe = measureActual(probeBest);
        if (!atProbe.fits) {
          if (probeBest === 900) {
            return { best: 900, clamped: "min" };
          }
          let lower = 900;
          let upper = probeBest - 1;
          let best = 900;
          let anyFit = false;
          while (lower <= upper) {
            const candidate = Math.floor((lower + upper) / 2);
            const m = measureActual(candidate);
            if (m.fits) {
              anyFit = true;
              best = candidate;
              lower = candidate + 1;
            } else {
              upper = candidate - 1;
            }
          }
          return { best, clamped: !anyFit && best === 900 ? "min" : "none" };
        }
        if (probeBest === 2400) {
          return { best: 2400, clamped: checkMaxClamp(atProbe) };
        }
        if (
          probeBestDim
          && Math.abs(atProbe.w - probeBestDim.width) <= 0.5
          && Math.abs(atProbe.h - probeBestDim.height) <= 0.5
        ) {
          return { best: probeBest, clamped: "none" };
        }
        const stepUp = measureActual(probeBest + 1);
        if (!stepUp.fits) {
          return { best: probeBest, clamped: "none" };
        }
        let best = probeBest + 1;
        let bestMeasure = stepUp;
        let lower = probeBest + 2;
        let upper = 2400;
        while (lower <= upper) {
          const candidate = Math.floor((lower + upper) / 2);
          const m = measureActual(candidate);
          if (m.fits) {
            best = candidate;
            bestMeasure = m;
            lower = candidate + 1;
          } else {
            upper = candidate - 1;
          }
        }
        return { best, clamped: best === 2400 ? checkMaxClamp(bestMeasure) : "none" };
      }

      let lower = 900;
      let upper = 2400;
      let best = lower;
      let anyFit = false;
      let bestMeasure: Readonly<{ w: number; h: number }> | undefined;
      while (lower <= upper) {
        const candidate = Math.floor((lower + upper) / 2);
        const m = measureActual(candidate);
        if (m.fits) {
          anyFit = true;
          best = candidate;
          bestMeasure = m;
          lower = candidate + 1;
        } else {
          upper = candidate - 1;
        }
      }
      let clamped: "none" | "min" | "max" = "none";
      if (!anyFit && best === 900) {
        clamped = "min";
      } else if (best === 2400) {
        clamped = checkMaxClamp(bestMeasure ?? measureActual(2400));
      }
      return { best, clamped };
    };

    try {
      const availW1 = Math.max(1, this.viewportInnerWidth() - horizontalPadding);
      const availH1 = Math.max(1, this.viewport.clientHeight - verticalPadding);
      let result = search(availW1, availH1);
      setRenderedFont(result.best / 100);
      this.lastFitClamp = result.clamped;
      // A replay's fresh transcript owns the viewport; an older anchor must not move it.
      if (this.replaying) {
        this.syncFontPresentation();
        this.scheduleReconcile();
        return;
      }
      this.syncNativeScroll(anchor.following, anchor);
      // Bounded 2nd pass: if classic desktop scrollbars appeared after syncing
      // scrollRange and shrank the viewport along the fitted axis, tighten once
      // monotonically so rows/columns remain unclipped with zero oscillation.
      const availW2 = Math.max(1, this.viewportInnerWidth() - horizontalPadding);
      const availH2 = Math.max(1, this.viewport.clientHeight - verticalPadding);
      const axisShrank = (fit === "height" && availH2 < availH1 - 1)
        || (fit === "width" && availW2 < availW1 - 1)
        || (fit === "both" && (availW2 < availW1 - 1 || availH2 < availH1 - 1));
      if (axisShrank) {
        result = search(Math.min(availW1, availW2), Math.min(availH1, availH2));
        setRenderedFont(result.best / 100);
        this.lastFitClamp = result.clamped;
        this.syncNativeScroll(anchor.following, anchor);
      }
      if (fit === "height" && this.userHorizScrollEpoch === horizEpochBefore) {
        this.revealCursorHorizontally(false);
      }
      this.syncFontPresentation();
    } finally {
      probe.dispose();
    }
  }

  // sendInput is sealed for exactly one pending explicit Fit.
  //
  // A resize is a cut, and the attachment's protocol reducer does not accept
  // input during one. The seal is deliberately a *drop*, not a queue: a
  // keystroke held across a cut and replayed afterwards would arrive in the
  // wrong screen at the wrong geometry, and one held across a refusal, a
  // transport loss, or a reconnect would arrive in a session the operator has
  // stopped looking at. Dropping is the only behaviour that cannot surprise.
  //
  // The seal opens again when the committed geometry event has been applied,
  // which is the first moment the page knows the resize the click asked for is
  // durable truth.
  // Direct human keystrokes dropped while input is gated (including while a
  // takeover claim is in flight from a visible failure card) pause typing so
  // subsequent tail bytes cannot run truncated once Control lands.
  private mayPauseOnDirectHumanDrop(userInitiated: boolean): boolean {
    return userInitiated
      && !this.inManagedDelivery
      && !this.selectMode
      && this.options.capabilityMode === "control"
      && (this.noticePanel.hidden === true || this.takeoverPending);
  }

  private sendInput(data: Uint8Array, userInitiated = true, automatedReply = false): void {
    if (data.byteLength === 0) return;
    this.traceInput("send", { bytes: data.byteLength, text: traceText(INPUT_TRACE_DECODER.decode(data)) });
	// A key typed after Resume typing was pressed is lost too, so that press no
	// longer marks where the operator's text begins: they must press again.
	if (userInitiated && this.typingPaused) this.resetTypingResumePending();
	// The refit operation owns attempted input across the transport gap too.
	// Charge before connectivity/grant guards: after generation_refit those
	// guards are intentionally false, but the seal remains authoritative until
	// its exact successor or terminal owner settles it.
	if (this.pendingRefit) {
      this.sealedInputBytes += data.byteLength;
	  // Focus, mouse and query replies are not something the operator typed.
	  if (userInitiated) this.pendingRefit.droppedBytes += data.byteLength;
	  if (this.mayPauseOnDirectHumanDrop(userInitiated)) {
	    this.pauseTyping();
	  }
      return;
    }
	if (this.selectMode || this.options.capabilityMode !== "control") return;
	if (!this.prepared || !this.committed) {
	  // Any human keystroke dropped before COMMIT (during initial admission,
	  // sleep/wake, takeover claim, or Cool/reconnect catch-up) latches typing
	  // paused so later tail characters arriving after Control cannot execute a
	  // truncated command.
	  if (this.mayPauseOnDirectHumanDrop(userInitiated)) this.pauseTyping();
	  return;
	}
	if (!this.controlGranted) {
	  if (!userInitiated) return;
	  if (this.mayPauseOnDirectHumanDrop(userInitiated)) this.pauseTyping();
	  return;
	}
	if (this.fitPending || this.refitPending) {
	  this.sealedInputBytes += data.byteLength;
	  if (this.fitPending && userInitiated) this.verticalFitDroppedBytes += data.byteLength;
	  if (this.mayPauseOnDirectHumanDrop(userInitiated)) this.pauseTyping();
	  return;
	}
	// Typing paused (see pauseTyping): dropped, never queued, until the
	// operator presses Resume typing. The paused notice is already showing.
	if (this.typingPaused) return;
    const inputs = this.inputs;
    if (inputs.retired || inputs.generation !== this.generation) {
      if (this.mayPauseOnDirectHumanDrop(userInitiated)) this.pauseTyping();
      return;
    }
    if (automatedReply && this.writesInFlight > 0) {
      // Defer automated protocol replies (e.g. DECSET 1004 focus reports or
      // OSC 10/11 color reports emitted synchronously during xterm._innerWrite)
      // until the in-flight write finishes and queues its PERSEA-FLOW/1 ACK first.
      this.enqueuePendingProtocolReply(data);
      return;
    }
    if (userInitiated && this.pendingProtocolReplies.length > 0) {
      // Drop any superseded queued focus report once genuine human input is
      // sent so a stale focus event is never reordered after typing.
      for (let i = this.pendingProtocolReplies.length - 1; i >= 0; i--) {
        if (this.pendingProtocolReplies[i].isFocus) this.pendingProtocolReplies.splice(i, 1);
      }
    }
    // Larger than one frame can carry, so nothing is sent. The link is fine and
    // no command was cut short, so typing stays on.
    if (data.byteLength > MAX_INPUT_BYTES) {
      this.showToast(PASTE_LIMIT_TEXT);
      return;
    }
    // Input is never queued for later, so a send the transport could not
    // accept is lost: pause direct human typing so subsequent characters cannot
    // execute a truncated command once the link clears (Composer / snippet
    // deliveries handle their own atomic NOT_SENT state without pausing).
    const result = this.send({ type: "INPUT", version: 1, source: this.prepared.source, epoch: this.prepared.epoch, data });
    if (result === "ACCEPTED") {
      inputs.sent += 1;
      if (userInitiated) inputs.userOrdinals.add(inputs.sent);
    }
    this.lastInputSend = Object.freeze({ result, ordinal: inputs.sent });
    if (result !== "ACCEPTED" && userInitiated && !this.inManagedDelivery) {
      this.pauseTyping();
    }
  }

  private enqueuePendingProtocolReply(data: Uint8Array): void {
    if (!this.prepared) return;
    const isFocus = data.byteLength === 3 && data[0] === 0x1b && data[1] === 0x5b && (data[2] === 0x49 || data[2] === 0x4f);
    if (isFocus) {
      for (let i = this.pendingProtocolReplies.length - 1; i >= 0; i--) {
        if (this.pendingProtocolReplies[i].isFocus) this.pendingProtocolReplies.splice(i, 1);
      }
    }
    if (this.pendingProtocolReplies.length >= 16) this.pendingProtocolReplies.shift();
    this.pendingProtocolReplies.push(Object.freeze({
      generation: this.generation,
      source: this.prepared.source,
      epoch: this.prepared.epoch,
      data: new Uint8Array(data),
      isFocus,
    }));
  }

  private flushPendingProtocolReplies(): void {
    if (this.pendingProtocolReplies.length === 0) return;
    const queued = this.pendingProtocolReplies.splice(0);
    if (
      this.closed
      || this.selectMode
      || this.options.capabilityMode !== "control"
      || !this.prepared
      || !this.committed
      || !this.controlGranted
      || this.typingPaused
      || this.fitPending
      || this.refitPending
      || this.pendingRefit
    ) {
      return;
    }
    for (const entry of queued) {
      if (
        entry.generation !== this.generation
        || !this.prepared
        || entry.source !== this.prepared.source
        || entry.epoch !== this.prepared.epoch
      ) {
        continue;
      }
      this.sendInput(entry.data, false, false);
    }
  }

  private send(frame: BrowserFrame): PortSendResult {
    return this.options.port.trySend(this.generation, frame);
  }

  // --- mobile key bar --------------------------------------------------------

  private resetKeyInteractionAuthorityForLifecycle(): void {
    this.keyInteractionGeneration++;
    this.keysPanel?.cancel();
    this.renderCtrlLatch();
  }

  private advanceKeyInteractionGeneration(): void {
    this.keyInteractionGeneration++;
    this.keysPanel?.cancelModifiers();
    this.renderCtrlLatch();
  }

  private renderCtrlLatch(): void {
    this.keyRow?.querySelectorAll<HTMLButtonElement>("[data-bar-modifier]").forEach((button) => {
      const active = String(this.keysPanel.isModifierLatched(button.dataset.barModifier as keyof KeyModifiers));
      button.setAttribute("aria-pressed", active); button.dataset.latched = active;
    });
  }

  private measureKeysPanel(): void {
    if (!this.keysPanel || this.keysPointers.size) return;
    const compact = this.keysPanel.open && this.keysUseStrip();
    const panel = this.keysPanel.element;
    // Keyboard/composer changes can schedule this writer for a later frame.
    // Preserve the reading position across this separate layout change;
    // capturing afterward can mistake a newly hidden tail for reading history.
    const anchor = this.keysPanel.open ? this.captureAnchor() : undefined;
    const previousMaximum = panel.style.maxHeight;
    const compactRows = !this.composerIsOpen() && this.shell.getBoundingClientRect().bottom - this.viewport.getBoundingClientRect().top >= 150 ? 2 : 1;
    const rowsChanged = panel.dataset.compactRows !== String(compactRows);
    const modeChanged = compact !== (panel.dataset.compact === "true");
    panel.dataset.compactRows = String(compactRows);
    if (modeChanged) {
      panel.dataset.compact = String(compact);
      this.keyRow.hidden = compact;
      if (compact) this.keyBar.insertBefore(panel, this.keyBankToggle);
      else this.shell.insertBefore(panel, this.keyBar);
      this.keysPanel.barVisibilityChanged();
      this.composer?.remeasureInset();
    }
    if (!this.keysPanel.open) return;
    if (compact) panel.style.maxHeight = compactRows === 2 ? "92px" : "44px";
    else {
      const shell = this.shell.getBoundingClientRect();
      const stage = this.viewport.getBoundingClientRect();
      const dock = this.shell.querySelector<HTMLElement>(".persea-unified-composer-dock")?.getBoundingClientRect().height ?? 0;
      const bar = this.keyBar.hidden ? 0 : this.keyBar.getBoundingClientRect().height;
      // Independent of panel height, so ResizeObserver cannot create feedback.
      // Reserve readable terminal content. In very short bands the entire Keys
      // surface moves into the existing strip, including its navigation.
      const available = Math.max(0, shell.bottom - stage.top - dock - bar);
      // Let taller viewports fit complete key rows, reserving a quarter of this
      // band, or 88px when larger, for terminal context where space permits.
      // A maximum, rather than a fixed height, leaves smaller catalogs compact.
      const maximum = Math.max(44, Math.min(available * .75, available - 88));
      panel.style.maxHeight = `${maximum}px`;
    }
    if (anchor && (modeChanged || rowsChanged || panel.style.maxHeight !== previousMaximum)) {
      this.syncNativeScroll(anchor.following, anchor);
    }
  }

  private keysUseStrip(): boolean {
    if (this.keyBar.hidden) return false;
    // Compact mode removes decorative top padding. Use the normal strip's
    // size for the threshold so removing padding cannot reverse the decision.
    const removedPadding = this.keysPanel.open && this.keysPanel.element.dataset.compact === "true" ? .3 * parseFloat(getComputedStyle(document.documentElement).fontSize) : 0;
    const extraPanelHeight = this.keysPanel.open && this.keysPanel.element.dataset.compact === "true" && this.keysPanel.element.dataset.compactRows === "2" ? 48 : 0;
    const band = this.shell.getBoundingClientRect().bottom - this.viewport.getBoundingClientRect().top - this.keyBar.getBoundingClientRect().height - removedPadding + extraPanelHeight;
    return band < (this.composerIsOpen() ? 320 : 220);
  }

  private openKeys(group?: string, ctrl = false): void {
    this.manualKeysOpen = !this.keyboardOpen;
    this.setKeyBarVisible(true);
    if (group) this.keysPanel.showAll(group, ctrl);
    else this.keysPanel.setOpen(true);
  }

  private renderKeyBar(): void {
    if (!this.keysPanel || this.closed) return;
    const preferences = this.keysPanel.preferences;
    const ids = preferences.layout.bar;
    const renderKey = ids.join("|");
    if (this.barRenderKey === renderKey && this.keyRow.children.length === ids.length) return;
    const focused = this.keyRow.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.barKey : undefined;
    this.barRenderKey = renderKey;
    this.barKeyDisposers.splice(0).forEach((dispose) => dispose());
    this.keyRow.replaceChildren();
    for (const id of ids) {
      const button = document.createElement("button");
      button.type = "button"; button.className = "persea-unified-keybar-key"; button.dataset.barKey = id;
      let activate: (event: Event) => void;
      let repeat: Parameters<typeof bindTapActivation>[5];
      if (id.startsWith("modifier:")) {
        const modifier = id.slice(9) as keyof KeyModifiers;
        button.textContent = modifier === "shift" ? "⇧" : modifier === "ctrl" ? "Ctrl" : "Alt";
        button.title = `Use ${modifier === "shift" ? "Shift" : button.textContent} with the next terminal key or typed letter`;
        button.classList.add("persea-unified-keybar-key--latch"); button.dataset.barModifier = modifier;
        activate = () => this.keysPanel.toggleModifier(modifier);
      } else {
        const entry = resolveAction(id); if (!entry) continue;
        button.textContent = actionGlyph(entry); button.title = entry.label;
        button.dataset.keyGlyph = String(button.textContent.length === 1);
        activate = (event) => this.keysPanel.activateBar(entry, event);
        if (entry.action.kind === "key" && /^arrow-(left|right|up|down)$/.test(entry.action.chord.key)) {
          repeat = {
            begin: (event) => {
              const chord = this.keysPanel.activateBar(entry, event);
              return () => { this.dispatchTerminalAction(chord, event); };
            },
            isLive: () => !this.keyBar.hidden && !this.keyRow.hidden && !this.selectMode && this.composerAvailability().canInject,
          };
        }
      }
      button.setAttribute("aria-label", button.title);
      this.barKeyDisposers.push(bindTapActivation(button, activate, () => {}, () => !this.closed && !document.hidden, () => this.keyInteractionGeneration, repeat));
      this.keyRow.append(button);
    }
    this.renderCtrlLatch();
    if (focused) (Array.from(this.keyRow.querySelectorAll<HTMLButtonElement>("[data-bar-key]")).find((button) => button.dataset.barKey === focused) ?? this.keyBankToggle).focus({ preventScroll: true });
  }

  private dispatchTerminalAction(entry: TerminalActionEntry, event: Event): string {
    if (this.closed || document.hidden) return "Terminal unavailable.";
    const action = entry.action;
    if (action.kind === "local") {
      this.keysPanel.cancelModifiers();
      switch (action.action) {
        case "composer": this.keysPanel.setOpen(false); this.toggleComposer(event); return "Composer";
        case "select": this.keysPanel.setOpen(false); this.activateContextualSelection(); return "Select text";
        case "copy": {
          const text = this.contextualSelectionText();
          if (!text) return "Select terminal text first.";
          if (this.selectMode) this.copyContextualSelection(); else this.copyLiveSelection(text);
          return "Copy requested";
        }
        case "fit-font": this.requestAutoFont(); return "Font fitted locally";
      }
    }
    const availability = this.composerAvailability();
    if (this.selectMode || !availability.canInject) return this.selectMode ? "Return from selection to send keys." : availability.reason;
    // Resolve all steps before any emission. No timers or queues: one gesture
    // owns this exact source, epoch and control generation for the entire send.
    if (action.kind === "text") return this.deliverText(action.text, false) === "SENT" ? "Text inserted" : "Text unavailable";
    let chords: readonly KeyChord[];
    if (action.kind === "sequence") {
      const prefix = resolveAction(this.keysPanel.preferences.prefixes[action.prefix]);
      if (prefix?.action.kind !== "key") return "Configure a supported prefix first.";
      chords = [prefix.action.chord, ...action.keys];
    } else chords = [action.chord];
    const plans = chords.map(planKey);
    const refusal = plans.find((plan) => typeof plan === "string");
    if (typeof refusal === "string") return refusal;
    const authority = this.keyInteractionGeneration;
    for (const plan of plans) {
      if (typeof plan === "string") return plan;
      if (authority !== this.keyInteractionGeneration || !this.composerAvailability().canInject) return "Key action canceled.";
      if (plan.prefixEscape && !this.dispatchSyntheticKey(unifiedKeyDescriptor("escape")!)) return "Key was not encoded.";
      let emitted = false;
      if (plan.character !== undefined) {
        this.syntheticKeyDepth++;
        try { emitted = this.dispatchSyntheticInsertText(plan.character); }
        finally { this.syntheticKeyDepth--; }
      } else if (plan.descriptor) emitted = this.dispatchSyntheticKey(plan.descriptor);
      if (!emitted) return "Key was not encoded.";
    }
    const note = action.kind === "key" ? keyEncodingNote(action.chord) : "";
    return `${entry.label} sent${note ? ". " + note : ""}`;
  }

  // Key bar presses are dispatched as synthetic keydowns at xterm's own hidden
  // textarea, where its keydown listener lives, so its keyboard evaluator
  // encodes the bytes against the DEC private modes it tracked from the
  // replayed journal — application cursor keys make arrows ESC O A rather than
  // ESC [ A. The page never encodes escape sequences itself. The emitted bytes
  // arrive through the ordinary onData path, so mode gating and the Fit seal
  // apply unchanged.
  private sendKeyBarKey(key: LogicalKey): void {
    const entry = typeof key === "string" ? keyAction(key) : keyAction(key.ctrl, { ctrl: true, alt: false, shift: false });
    this.keysPanel.cancelModifiers();
    const result = this.dispatchTerminalAction(entry, new Event("terminal-key"));
    if (!result.endsWith(" sent")) this.showToast(result);
  }

  // The one synthetic dispatch path, shared by the key bar and the iOS
  // backspace router. The depth guard makes the custom key handler wave our
  // own dispatches through, and the onData subscription reports whether xterm
  // actually emitted bytes — the router treats that as the delete intent.
  private dispatchSyntheticKey(descriptor: UnifiedKeyDescriptor): boolean {
    const textarea = this.terminal.textarea;
    if (this.closed || !textarea) return false;
    let emitted = false;
    const subscription = this.terminal.onData((data) => {
      if (data.length > 0) emitted = true;
    });
    this.syntheticKeyDepth += 1;
    try {
      try {
        textarea.dispatchEvent(syntheticKeydownEvent(descriptor));
      } finally {
        // xterm tracks whether keydown preceded composed insertText. A neutral
        // Control release clears that public event-path state without focusing.
        textarea.dispatchEvent(syntheticCtrlReleaseEvent());
      }
    } finally {
      this.syntheticKeyDepth -= 1;
      subscription.dispose();
    }
    return emitted;
  }

  /**
   * Route a rewritten dictation revision through xterm's real insertText
   * path, confirming through onData that xterm emitted it. Same probe shape
   * as dispatchSyntheticKey above.
   */
  private dispatchSyntheticInsertText(data: string): boolean {
    const textarea = this.terminal.textarea;
    if (this.closed || !textarea) return false;
    let emitted = false;
    const subscription = this.terminal.onData((chunk) => {
      if (chunk === data) emitted = true;
    });
    try {
      textarea.dispatchEvent(syntheticInsertTextEvent(data));
    } finally {
      subscription.dispose();
    }
    return emitted;
  }

  private focusTerminalPreservingKeyboard(): void {
    if (this.selectMode) return;
    // preventScroll matters: the default focus behaviour scrolls the element
    // into view, which on a shrunken visual viewport moves the grid under the
    // operator.
    this.terminal.textarea?.focus({ preventScroll: true });
  }

  // --- composer ---------------------------------------------------------------

  // canInject mirrors sendInput's own gate exactly (prepared, committed,
  // control capability, NOT the typing pause, and NOT the Fit input seal), so
  // an Insert the composer permits can never be dropped by the pause or the
  // seal. bracketedPasteMode is xterm's tracked DEC 2004 state: this page's
  // terminal replayed the full journal through the same parser, so the mode is
  // already correct and tracks live writes.
  private composerAvailability(): ComposerAvailability {
    return unifiedComposerAvailability({
      closed: this.closed,
      capabilityMode: this.options.capabilityMode,
      prepared: this.prepared !== undefined,
      committed: this.committed,
      controlGranted: this.controlGranted,
      typingPaused: this.typingPaused,
      // Width refit and vertical Fit share one input floor: neither the
      // composer nor direct Paste may bypass the exact-operation seal.
      fitPending: this.fitPending || this.refitPending,
      bracketedPasteMode: this.terminal.modes.bracketedPasteMode,
    });
  }

  // Same delivery path as the legacy page's live paste: xterm's own paste()
  // converts newlines to carriage returns and applies bracketed-paste framing
  // per its tracked mode, then emits through onData into sendInput — so mode
  // gating and the Fit seal apply unchanged (and can no longer bite: the
  // availability gate above was just consulted in the same tick).
  private injectComposerText(text: string, onDelivery: (delivery: InputDelivery) => void, pressEnter = false): ComposerInjectionResult {
    return this.deliverText(text, true, onDelivery, pressEnter);
  }

  // The single delivery point for every path that puts operator text in the
  // pane (the composer's Insert and clipboard's snippets/clips/paste). `focusFirst`
  // is the composer's long-standing behaviour and keeps the ONE terminal
  // focus() call site this method has always had; the snippet paths pass
  // false on coarse pointers, where focusing would raise a keyboard nobody
  // asked for.
  //
  // SENT means the transport accepted the frame, never that it arrived:
  // xterm's paste() emits onData synchronously, so the send's own result is
  // read back here, and onDelivery hears what became of it (inputResult).
  private deliverText(text: string, focusFirst: boolean, onDelivery?: (delivery: InputDelivery) => void, pressEnter = false): ComposerInjectionResult {
    if (this.closed || this.selectMode) return "REFUSED_DESTROYED";
    const availability = this.composerAvailability();
    if (!availability.canInject) return "REFUSED_NO_CONTROL";
    // One INPUT frame carries the whole paste: line breaks become CR, and
    // bracketed paste markers wrap every bracketed, multiline, or tabbed insert
    // so tmux enforces the pane's true bracketed-paste mode even when xterm.js
    // has not seen an initial DECSET 2004.
    // pressEnter (the composer's Shift+Insert only) puts Enter in that same
    // frame, after a paste that is always bracketed: without the markers a
    // program that times keystrokes can take a fast Enter for pasted text, and
    // tmux drops them for panes that did not ask for them. ESC could end the
    // paste early, and the composer has already removed it, so refuse it here.
    if (pressEnter && text.includes("\x1b")) return "NOT_SENT";
    const frameBracketed = pressEnter || shouldFrameBracketedPaste(text, availability.bracketedPasteMode);
    const framed = new TextEncoder().encode(text.replace(/\r?\n/g, "\r")).byteLength + (frameBracketed ? 12 : 0) + (pressEnter ? 1 : 0);
    if (framed > MAX_INPUT_BYTES) return "TOO_LARGE";
    // Focus can send its own report; only the paste's send counts. paste() /
    // input() sends synchronously through sendInput, which records the send.
    if (focusFirst) this.terminal.focus();
    this.lastInputSend = undefined;
    const prevUserKey = this.inUserKeyEvent;
    const prevManagedDelivery = this.inManagedDelivery;
    this.inUserKeyEvent = true;
    this.inManagedDelivery = true;
    try {
      if (pressEnter || (!availability.bracketedPasteMode && frameBracketed && !/\x1b/.test(text))) {
        this.terminal.input(`\x1b[200~${text.replace(/\r?\n/g, "\r")}\x1b[201~${pressEnter ? "\r" : ""}`, true);
        if (this.terminal.textarea) this.terminal.textarea.value = "";
      } else {
        this.terminal.paste(text);
      }
      this.iosBackspace.onXtermOperationComplete();
    } finally {
      this.inManagedDelivery = prevManagedDelivery;
      this.inUserKeyEvent = prevUserKey;
    }
    const sent = this.lastInputSend as InputSend | undefined;
    this.lastInputSend = undefined;
    if (sent?.result !== "ACCEPTED") return "NOT_SENT";
    if (onDelivery) this.inputs.waiting.set(sent.ordinal, onDelivery);
    return "SENT";
  }

  // The most height the composer panel may claim, published into its
  // max-height. Every term is independent of the panel's own current height —
  // shell height, the chrome above the viewport, the key bar row, four
  // terminal rows — so the panel's ResizeObserver cannot feed the budget back
  // into itself.
  // The most height the composer panel may claim. It is the band between the
  // top of the terminal viewport (everything above it — the control row, the
  // reconnect strip — is already excluded by construction) and the lowest edge
  // the operator can actually see, less the key bar and four terminal rows.
  //
  // The lowest visible edge is the shell's bottom AND the visual viewport's
  // bottom, whichever is higher. The shell's own keyboard pin usually makes
  // those the same, but not always: the pin is gated on the classifier having
  // decided the keyboard is open and on the page not being zoomed, and in the
  // gap between a keyboard appearing and that decision the shell is still
  // 100dvh. Bounding by both boxes is what stops the panel from being sized
  // against screen the keyboard is covering.
  private composerInsetBudget(): number {
    const shellRect = this.shell.getBoundingClientRect();
    if (!(shellRect.height > 0)) return 0;
    const stageTop = this.viewport.getBoundingClientRect().top;
    const keyBarHeight = this.keyBar.hidden ? 0 : this.keyBar.getBoundingClientRect().height;
    const cellHeight = this.measureCellHeight() ?? 17;
    const viewport = this.insetViewport;
    // getBoundingClientRect and visualViewport.offsetTop are both relative to
    // the layout viewport's origin, so they compare directly.
    const visibleBottom = viewport === undefined || viewport.scale < 0.99 || viewport.scale > 1.01
      ? shellRect.bottom
      : Math.min(shellRect.bottom, viewport.offsetTop + viewport.height);
    const keysReserve = this.keysPanel.open && !this.keysUseStrip() ? 88 : 0;
    const composer = this.shell.querySelector<HTMLElement>(".attachment-page__composer");
    const style = composer ? getComputedStyle(composer) : undefined;
    // max-height bounds the content box; padding and borders still occupy
    // dock space and must not consume the terminal rows reserved above.
    const decoration = style && style.boxSizing !== "border-box"
      ? [style.paddingTop, style.paddingBottom, style.borderTopWidth, style.borderBottomWidth].reduce((sum, value) => sum + (parseFloat(value) || 0), 0) : 0;
    return Math.max(48, Math.floor(visibleBottom - stageTop - keyBarHeight - Math.max(44, 4 * cellHeight) - keysReserve - decoration));
  }

  private toggleComposer(event: Event): void {
    if (this.closed || this.options.capabilityMode === "observe" || !this.composer) return;
    if (this.composerIsOpen()) this.composer.closeFromTrustedEvent(event);
    else this.composer.openFromTrustedEvent(event);
  }

  private composerIsOpen(): boolean {
    return this.composerToggles[0]?.getAttribute("aria-expanded") === "true";
  }

  // Keyboard-preserving focus hand-off for the key-bar toggle: to the
  // composer textarea when the toggle opened it, back to the terminal when it
  // closed it. Either way an editable element keeps focus synchronously
  // inside the gesture, so the software keyboard never drops.
  private restoreComposerFocus(): void {
    if (this.closed || this.selectMode) return;
    if (this.composerIsOpen() && this.composer) this.composer.textarea.focus({ preventScroll: true });
    else this.focusTerminalPreservingKeyboard();
  }

  // --- clickable terminal links ----------------------------------------------

  private readBufferRangeText(range: IBufferRange): string {
    const buffer = this.terminal.buffer.active;
    const cols = this.terminal.cols;
    const startRow = Math.max(0, range.start.y - 1);
    const endRow = Math.min(buffer.length - 1, range.end.y - 1);
    if (startRow > endRow || cols <= 0) return "";
    let out = "";
    for (let row = startRow; row <= endRow; row += 1) {
      const line = buffer.getLine(row);
      if (!line) continue;
      const fromCol = row === startRow ? Math.max(0, range.start.x - 1) : 0;
      const toCol = row === endRow ? Math.min(cols, range.end.x) : cols;
      for (let col = fromCol; col < toCol; col += 1) {
        const cell = line.getCell(col);
        if (!cell || cell.getWidth() === 0) continue;
        out += cell.isInvisible() !== 0 ? " " : (cell.getChars() || " ");
      }
      if (row < endRow) out += "\n";
    }
    return out;
  }

  private pointInOscRange(bufferRow: number, col: number, range: IBufferRange): boolean {
    const startRow = range.start.y - 1;
    const endRow = range.end.y - 1;
    if (bufferRow < startRow || bufferRow > endRow) return false;
    if (bufferRow === startRow && col < range.start.x - 1) return false;
    if (bufferRow === endRow && col >= range.end.x) return false;
    return true;
  }

  private oscLinkAnchorRect(range: IBufferRange): LinkAnchorRect | undefined {
    const screenBounds = this.renderedScreen()?.getBoundingClientRect();
    const viewportBounds = this.viewport.getBoundingClientRect();
    const zoom = this.localZoomFactor();
    const cellHeight = this.cellHeightPixels || this.measureCellHeight() || 0;
    const cellWidth = screenBounds && this.terminal.cols > 0
      ? (screenBounds.width / zoom) / this.terminal.cols
      : this.cellWidthPixels;
    if (!screenBounds || !(cellHeight > 0) || !(cellWidth > 0)) return undefined;
    const buffer = this.terminal.buffer.active;
    const liveRow = (range.start.y - 1) - (buffer.type === "normal" ? buffer.viewportY : 0);
    if (liveRow < 0 || liveRow >= this.terminal.rows) return undefined;
    const startCol = Math.max(0, Math.min(this.terminal.cols, range.start.x - 1));
    const endCol = range.end.y === range.start.y
      ? Math.max(startCol + 1, Math.min(this.terminal.cols, range.end.x))
      : this.terminal.cols;
    const top = screenBounds.top + liveRow * cellHeight * zoom;
    const bottom = top + cellHeight * zoom;
    const left = screenBounds.left + startCol * cellWidth * zoom;
    const right = screenBounds.left + endCol * cellWidth * zoom;
    return Object.freeze({
      left: Math.max(viewportBounds.left, left),
      top: Math.max(viewportBounds.top, top),
      right: Math.min(viewportBounds.right, right),
      bottom: Math.min(viewportBounds.bottom, bottom),
    });
  }

  private terminalLinkAnchorRect(segments: readonly LinkSegment[], preferRow: number): LinkAnchorRect | undefined {
    const screenBounds = this.renderedScreen()?.getBoundingClientRect();
    const viewportBounds = this.viewport.getBoundingClientRect();
    const zoom = this.localZoomFactor();
    const cellHeight = this.cellHeightPixels || this.measureCellHeight() || 0;
    const cellWidth = screenBounds && this.terminal.cols > 0
      ? (screenBounds.width / zoom) / this.terminal.cols
      : this.cellWidthPixels;
    if (!screenBounds || !(cellHeight > 0) || !(cellWidth > 0)) return undefined;
    const buffer = this.terminal.buffer.active;
    const historyRows = buffer.type === "normal" ? this.syncedBaseY : 0;
    const ordered = [
      ...segments.filter((s) => s.row === preferRow),
      ...segments.filter((s) => s.row !== preferRow),
    ];
    for (const seg of ordered) {
      let top: number;
      if (buffer.type === "normal" && seg.row < historyRows) {
        const originY = viewportBounds.top + this.viewport.clientTop * zoom;
        top = originY + (this.rowZeroY + seg.row * cellHeight - this.viewport.scrollTop) * zoom;
      } else {
        const liveRow = buffer.type === "normal" ? seg.row - buffer.viewportY : seg.row;
        if (liveRow < 0 || liveRow >= this.terminal.rows) continue;
        top = screenBounds.top + liveRow * cellHeight * zoom;
      }
      const bottom = top + cellHeight * zoom;
      if (bottom < viewportBounds.top || top > viewportBounds.bottom) continue;
      const left = screenBounds.left + seg.startCol * cellWidth * zoom;
      const right = screenBounds.left + seg.endCol * cellWidth * zoom;
      return Object.freeze({
        left: Math.max(viewportBounds.left, left),
        top: Math.max(viewportBounds.top, top),
        right: Math.min(viewportBounds.right, right),
        bottom: Math.min(viewportBounds.bottom, bottom),
      });
    }
    return undefined;
  }

  private syncLiveLinkHighlight(segments: readonly LinkSegment[] | undefined): void {
    if (!segments || segments.length === 0) {
      if (this.lastLiveLinkKey !== "") {
        this.liveLinkLayer.replaceChildren();
        this.lastLiveLinkKey = "";
      }
      return;
    }
    const buffer = this.terminal.buffer.active;
    const screenBounds = this.renderedScreen()?.getBoundingClientRect();
    const rangeBounds = this.scrollRange.getBoundingClientRect();
    const zoom = this.localZoomFactor();
    const cellHeight = this.cellHeightPixels || this.measureCellHeight() || 0;
    const cellWidth = screenBounds && this.terminal.cols > 0
      ? (screenBounds.width / zoom) / this.terminal.cols
      : this.cellWidthPixels;
    if (!screenBounds || !(cellHeight > 0) || !(cellWidth > 0)) {
      if (this.lastLiveLinkKey !== "") {
        this.liveLinkLayer.replaceChildren();
        this.lastLiveLinkKey = "";
      }
      return;
    }
    const baseRow = buffer.type === "normal" ? buffer.viewportY : 0;
    const visible: Array<Readonly<{ liveRow: number; startCol: number; endCol: number }>> = [];
    for (const seg of segments) {
      const liveRow = seg.row - baseRow;
      if (liveRow < 0 || liveRow >= this.terminal.rows) continue;
      const startCol = Math.max(0, Math.min(this.terminal.cols, seg.startCol));
      const endCol = Math.max(startCol, Math.min(this.terminal.cols, seg.endCol));
      if (endCol > startCol) visible.push({ liveRow, startCol, endCol });
    }
    if (visible.length === 0) {
      if (this.lastLiveLinkKey !== "") {
        this.liveLinkLayer.replaceChildren();
        this.lastLiveLinkKey = "";
      }
      return;
    }
    const originLeft = (screenBounds.left - rangeBounds.left) / zoom;
    const originTop = (screenBounds.top - rangeBounds.top) / zoom;
    const key = `${originLeft.toFixed(1)},${originTop.toFixed(1)}|${cellWidth.toFixed(3)},${cellHeight.toFixed(3)}|${visible.map((v) => `${v.liveRow}:${v.startCol}-${v.endCol}`).join(",")}`;
    if (key === this.lastLiveLinkKey) return;
    this.lastLiveLinkKey = key;

    const fragment = document.createDocumentFragment();
    for (const seg of visible) {
      const bar = document.createElement("div");
      bar.className = "persea-unified-link-bar";
      bar.style.transform = `translate(${originLeft + seg.startCol * cellWidth}px, ${originTop + seg.liveRow * cellHeight}px)`;
      bar.style.width = `${(seg.endCol - seg.startCol) * cellWidth}px`;
      bar.style.height = `${cellHeight}px`;
      fragment.append(bar);
    }
    this.liveLinkLayer.replaceChildren(fragment);
  }

  private isTerminalSearchShortcut(event: KeyboardEvent): boolean {
    if (event.altKey || event.key.toLowerCase() !== "f") return false;
    // Ctrl+Shift+F works across every OS without colliding with plain Ctrl+F (0x06).
    if (event.ctrlKey && event.shiftKey && !event.metaKey) return true;
    // Cmd+F on macOS never reaches the PTY, so bind it naturally too.
    const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
    return isMac && event.metaKey && !event.ctrlKey && !event.shiftKey;
  }

  openSearch(): void {
    if (this.closed || this.selectMode) return;
    const wasClosed = !this.searchOpen;
    this.searchOpen = true;
    this.searchBar.hidden = false;
    if (wasClosed && this.terminal.hasSelection()) {
      const selected = this.terminal.getSelection().trim();
      if (selected.length > 0 && selected.length <= 120 && !/[\r\n]/.test(selected)) {
        this.searchInput.value = selected;
      }
    }
    this.searchInput.focus({ preventScroll: true });
    this.searchInput.select();
    this.runSearch(true);
  }

  closeSearch(returnFocus: boolean): void {
    if (this.searchRefreshTimer !== undefined) {
      window.clearTimeout(this.searchRefreshTimer);
      this.searchRefreshTimer = undefined;
    }
    const wasOpen = this.searchOpen;
    this.searchOpen = false;
    this.searchBar.hidden = true;
    this.searchMatches = Object.freeze([]);
    this.searchActiveIndex = -1;
    this.searchTruncated = false;
    this.searchInvalidRegex = undefined;
    this.searchSegments = undefined;
    this.searchCount.textContent = "";
    this.searchBar.dataset.searchInvalid = "false";
    this.historyBackdrop.syncSearchHighlights(undefined);
    this.syncLiveSearchHighlight(undefined);
    if (wasOpen && returnFocus && !this.closed && this.presented) {
      this.focusTerminalPreservingKeyboard();
    }
  }

  private scheduleSearchRefresh(): void {
    if (this.searchRefreshTimer !== undefined) return;
    this.searchRefreshTimer = window.setTimeout(() => {
      this.searchRefreshTimer = undefined;
      if (this.closed || !this.presented || !this.searchOpen || !this.searchInput.value) return;
      this.runSearch(false);
    }, 180);
  }

  private visibleBufferRowRange(): Readonly<{ top: number; bottom: number }> {
    const buffer = this.terminal.buffer.active;
    if (buffer.type !== "normal") {
      return Object.freeze({ top: 0, bottom: Math.max(0, this.terminal.rows - 1) });
    }
    const cellHeight = this.cellHeightPixels || this.measureCellHeight() || 16;
    const top = Math.max(0, Math.floor((this.viewport.scrollTop - this.rowZeroY) / cellHeight));
    const bottom = Math.max(top, Math.min(
      Math.max(0, buffer.length - 1),
      Math.ceil((this.viewport.scrollTop + this.viewport.clientHeight - this.rowZeroY) / cellHeight) - 1,
    ));
    return Object.freeze({ top, bottom });
  }

  private runSearch(jumpToMatch: boolean): void {
    const query = this.searchInput.value;
    const buffer = this.terminal.buffer.active;
    this.searchedBufferVersion = this.terminalBufferVersion;
    const result = searchTerminalBuffer(buffer, query, {
      caseSensitive: this.searchCaseSensitive,
      regex: this.searchRegex,
    });
    this.searchMatches = result.matches;
    this.searchTruncated = result.truncated;
    this.searchInvalidRegex = result.invalidRegex;
    if (result.matches.length === 0) {
      this.searchActiveIndex = -1;
    } else if (jumpToMatch || this.searchActiveIndex < 0 || this.searchActiveIndex >= result.matches.length) {
      const range = this.visibleBufferRowRange();
      this.searchActiveIndex = pickInitialMatchIndex(result.matches, range.top, range.bottom);
    }
    this.renderSearchState();
    if (jumpToMatch && this.searchActiveIndex >= 0) {
      this.scrollToSearchMatch(this.searchMatches[this.searchActiveIndex]!);
    }
  }

  private stepSearch(delta: 1 | -1): void {
    if (!this.searchOpen) return;
    if (this.searchMatches.length === 0) {
      if (this.searchInput.value.length > 0) this.runSearch(true);
      return;
    }
    this.searchActiveIndex = stepSearchMatchIndex(this.searchActiveIndex, this.searchMatches.length, delta);
    this.renderSearchState();
    if (this.searchActiveIndex >= 0) {
      this.scrollToSearchMatch(this.searchMatches[this.searchActiveIndex]!);
    }
  }

  private renderSearchState(): void {
    const hasQuery = this.searchInput.value.length > 0;
    this.searchCount.textContent = formatSearchCountLabel(
      this.searchActiveIndex,
      this.searchMatches.length,
      this.searchTruncated,
      hasQuery,
      this.searchInvalidRegex,
    );
    this.searchBar.dataset.searchInvalid = String(Boolean(this.searchInvalidRegex));
    this.searchBar.dataset.searchEmpty = String(hasQuery && !this.searchInvalidRegex && this.searchMatches.length === 0);
    const hasMatches = this.searchMatches.length > 0;
    this.searchPrevButton.disabled = !hasMatches;
    this.searchNextButton.disabled = !hasMatches;
    this.searchSegments = hasMatches
      ? flattenSearchSegments(this.searchMatches, this.searchActiveIndex)
      : undefined;
    this.historyBackdrop.syncSearchHighlights(this.searchSegments);
    this.syncLiveSearchHighlight(this.searchSegments);
  }

  private scrollToSearchMatch(match: TerminalSearchMatch): void {
    const buffer = this.terminal.buffer.active;
    if (buffer.type !== "normal") return;
    this.syncEvictionForInteractiveRead();
    const cellHeight = this.cellHeightPixels || this.measureCellHeight() || 16;
    const maxScroll = Math.max(0, this.viewport.scrollHeight - this.viewport.clientHeight);
    const targetTop = this.rowZeroY + match.firstRow * cellHeight - Math.max(0, (this.viewport.clientHeight - cellHeight) / 2);
    const clamped = Math.max(0, Math.min(maxScroll, targetTop));
    if (Math.abs(this.viewport.scrollTop - clamped) > 0.5) {
      this.viewport.scrollTop = clamped;
      this.followingTail = this.isFollowingTail();
      this.applyCanonicalScroll();
    } else {
      this.historyBackdrop.syncSearchHighlights(this.searchSegments);
      this.syncLiveSearchHighlight(this.searchSegments);
    }
  }

  private syncLiveSearchHighlight(segments: readonly SearchHighlightSegment[] | undefined): void {
    if (!segments || segments.length === 0) {
      if (this.lastLiveSearchKey !== "") {
        this.liveSearchLayer.replaceChildren();
        this.lastLiveSearchKey = "";
      }
      return;
    }
    const buffer = this.terminal.buffer.active;
    const screenBounds = this.renderedScreen()?.getBoundingClientRect();
    const rangeBounds = this.scrollRange.getBoundingClientRect();
    const zoom = this.localZoomFactor();
    const cellHeight = this.cellHeightPixels || this.measureCellHeight() || 0;
    const cellWidth = screenBounds && this.terminal.cols > 0
      ? (screenBounds.width / zoom) / this.terminal.cols
      : this.cellWidthPixels;
    if (!screenBounds || !(cellHeight > 0) || !(cellWidth > 0)) {
      if (this.lastLiveSearchKey !== "") {
        this.liveSearchLayer.replaceChildren();
        this.lastLiveSearchKey = "";
      }
      return;
    }
    const baseRow = buffer.type === "normal" ? buffer.viewportY : 0;
    const visible: Array<Readonly<{ liveRow: number; startCol: number; endCol: number; active: boolean }>> = [];
    for (const seg of segments) {
      const liveRow = seg.row - baseRow;
      if (liveRow < 0 || liveRow >= this.terminal.rows) continue;
      const startCol = Math.max(0, Math.min(this.terminal.cols, seg.startCol));
      const endCol = Math.max(startCol, Math.min(this.terminal.cols, seg.endCol));
      if (endCol > startCol) visible.push({ liveRow, startCol, endCol, active: seg.active });
    }
    if (visible.length === 0) {
      if (this.lastLiveSearchKey !== "") {
        this.liveSearchLayer.replaceChildren();
        this.lastLiveSearchKey = "";
      }
      return;
    }
    const originLeft = (screenBounds.left - rangeBounds.left) / zoom;
    const originTop = (screenBounds.top - rangeBounds.top) / zoom;
    const key = `${originLeft.toFixed(1)},${originTop.toFixed(1)}|${cellWidth.toFixed(3)},${cellHeight.toFixed(3)}|${visible.map((v) => `${v.liveRow}:${v.startCol}-${v.endCol}:${v.active ? 1 : 0}`).join(",")}`;
    if (key === this.lastLiveSearchKey) return;
    this.lastLiveSearchKey = key;

    const fragment = document.createDocumentFragment();
    for (const seg of visible) {
      const mark = document.createElement("div");
      mark.className = seg.active
        ? "persea-unified-search-mark persea-unified-search-mark--active"
        : "persea-unified-search-mark";
      mark.style.transform = `translate(${originLeft + seg.startCol * cellWidth}px, ${originTop + seg.liveRow * cellHeight}px)`;
      mark.style.width = `${(seg.endCol - seg.startCol) * cellWidth}px`;
      mark.style.height = `${cellHeight}px`;
      fragment.append(mark);
    }
    this.liveSearchLayer.replaceChildren(fragment);
  }

  private syncSelectLinkHighlight(segments: readonly LinkSegment[] | undefined): void {
    const layer = this.selectLinkLayer;
    const snapshot = this.selectSnapshot;
    if (!layer || !snapshot || !segments || segments.length === 0) {
      if (this.lastSelectLinkKey !== "" && layer) {
        layer.replaceChildren();
      }
      this.lastSelectLinkKey = "";
      return;
    }
    const cellWidth = snapshot.cellWidthPixels || this.cellWidthPixels;
    const rowHeight = snapshot.rowHeightPixels;
    if (!(cellWidth > 0) || !(rowHeight > 0)) return;
    const key = `${this.selectEpoch}|${cellWidth.toFixed(3)},${rowHeight.toFixed(3)}|${segments.map((s) => `${s.row}:${s.startCol}-${s.endCol}`).join(",")}`;
    if (key === this.lastSelectLinkKey) return;
    this.lastSelectLinkKey = key;

    const fragment = document.createDocumentFragment();
    for (const seg of segments) {
      const bar = document.createElement("div");
      bar.className = "persea-unified-link-bar";
      bar.style.transform = `translate(${seg.startCol * cellWidth}px, ${seg.row * rowHeight}px)`;
      bar.style.width = `${(seg.endCol - seg.startCol) * cellWidth}px`;
      bar.style.height = `${rowHeight}px`;
      fragment.append(bar);
    }
    layer.replaceChildren(fragment);
  }

  private clearLiteralLinkHighlights(): void {
    this.historyBackdrop.syncLinkHighlight(undefined);
    this.readerSplit.setLinkHighlight(undefined);
    this.syncLiveLinkHighlight(undefined);
    this.syncSelectLinkHighlight(undefined);
  }

  private cancelRelativeHover(): void {
    if (this.relativeHoverTimer !== undefined) {
      window.clearTimeout(this.relativeHoverTimer);
      this.relativeHoverTimer = undefined;
    }
    this.relativeHoverToken += 1;
    this.relativeHoverKey = "";
    this.relativeStatVerifier.cancelQueuedHovers();
  }

  private cancelPendingLinkHoverFrame(): void {
    if (this.linkHoverFrame !== undefined) {
      cancelAnimationFrame(this.linkHoverFrame);
      this.linkHoverFrame = undefined;
    }
    this.pendingLinkHover = undefined;
  }

  private clearLinkHoverVisuals(forceHighlights = false): void {
    this.lastAppliedHoverHit = undefined;
    this.lastAppliedHoverSurface = undefined;
    this.cancelRelativeHover();
    if (forceHighlights || !this.linkUI.pillVisible) {
      this.clearLiteralLinkHighlights();
    }
    this.linkUI.hideStatus();
    if (this.shell.dataset.linkHover !== undefined) {
      delete this.shell.dataset.linkHover;
    }
  }

  private clearActiveOscLink(): void {
    if (!this.activeOscLink) return;
    this.activeOscLink = undefined;
    this.hoverLinkCache.invalidate();
    this.linkUI.hideStatus();
    if (this.shell.dataset.linkHover !== undefined) {
      delete this.shell.dataset.linkHover;
    }
  }

  private clearLinkHoverState(): void {
    this.activeOscLink = undefined;
    this.clearLinkHoverVisuals();
  }

  private clearHoverAndPending(): void {
    this.linkModifierHeld = false;
    this.cancelPendingLinkHoverFrame();
    this.hoverLinkCache.invalidate();
    this.lastLinkPointer = undefined;
    this.pendingDesktopLink = undefined;
    this.pendingTouchLink = undefined;
    this.pendingTouchNonLink = undefined;
    this.lastSuppressedTouchTap = undefined;
    this.touchLinkCompatSuppress = undefined;
    this.claimedTouchEnd = undefined;
    this.relativeActionToken += 1;
    this.linkUI.clearWindowClickSuppression();
    this.clearLinkHoverState();
  }

  private clearLinkInteractions(): void {
    this.linkUI.hidePill();
    this.clearHoverAndPending();
    this.clearLiteralLinkHighlights();
  }

  private linkResolveOptionsKey(options: LinkResolveOptions | undefined): string {
    if (!options) return "";
    return `${options.filePreviewUrl ?? ""}\0${options.realm ?? ""}\0${options.panePath ?? ""}\0${options.homeDir ?? ""}\0${options.fileBrowserRealms?.join(",") ?? ""}\0${options.notesRoot ?? ""}\0${options.noteRealms?.join(",") ?? ""}`;
  }

  private activeOscHoverKey(): string {
    const osc = this.activeOscLink;
    if (!osc || osc.generation !== this.generation) return "";
    const r = osc.range;
    return `${osc.generation}:${osc.url}:${r.start.x},${r.start.y}-${r.end.x},${r.end.y}`;
  }

  private osc8UriForCell(cell: unknown): string | undefined {
    const ext = (cell as { extended?: { urlId?: number } } | undefined)?.extended;
    const urlId = typeof ext?.urlId === "number" ? ext.urlId : 0;
    if (urlId <= 0) return undefined;
    const service = (this.terminal as unknown as {
      _core?: { _oscLinkService?: { getLinkData?(id: number): { uri?: string } | undefined } };
    })._core?._oscLinkService;
    const uri = service?.getLinkData?.(urlId)?.uri;
    return typeof uri === "string" && uri.length > 0 ? uri : "";
  }

  private resolveOsc8AtBufferCell(
    buffer: IBuffer,
    row: number,
    col: number,
  ): Readonly<{ present: true; link?: ResolvedTerminalLink }> | undefined {
    const line = buffer.getLine(row);
    const cell = line?.getCell(col);
    const ext = (cell as { extended?: { urlId?: number } } | undefined)?.extended;
    const urlId = typeof ext?.urlId === "number" ? ext.urlId : 0;
    if (urlId <= 0) return undefined;
    const uri = this.osc8UriForCell(cell);
    if (!uri) return Object.freeze({ present: true as const });
    const resolved = resolveOscLinkUri(uri, this.linkResolveOptions());
    if (!resolved) return Object.freeze({ present: true as const });
    const cols = this.terminal.cols;
    let startCol = col;
    while (startCol > 0) {
      const prev = line?.getCell(startCol - 1);
      const prevId = (prev as { extended?: { urlId?: number } } | undefined)?.extended?.urlId ?? 0;
      if (prevId !== urlId) break;
      startCol -= 1;
    }
    let endCol = col + Math.max(1, cell?.getWidth() ?? 1);
    while (endCol < cols) {
      const next = line?.getCell(endCol);
      const nextId = (next as { extended?: { urlId?: number } } | undefined)?.extended?.urlId ?? 0;
      if (nextId !== urlId) break;
      endCol += Math.max(1, next?.getWidth() ?? 1);
    }
    return Object.freeze({
      present: true as const,
      link: Object.freeze({
        url: resolved.url,
        raw: resolved.raw,
        copyText: resolved.copyText,
        kind: resolved.kind,
        ...(resolved.file ? { file: resolved.file } : {}),
        source: "osc8" as const,
        segments: Object.freeze([Object.freeze({ row, startCol, endCol })]),
      }),
    });
  }

  private resolveTerminalLinkAtClientPoint(clientX: number, clientY: number, useHoverCache = false): Readonly<{
    link: ResolvedTerminalLink;
    anchor?: LinkAnchorRect;
    isLiveCell: boolean;
    oscSnapshotText?: string;
  }> | undefined {
    if (this.closed || !this.presented || this.selectMode) return undefined;
    this.syncEvictionForInteractiveRead();
    const cell = this.bufferCellAtClientPoint(clientX, clientY, false, "cell");
    if (!cell) return undefined;
    const buffer = this.terminal.buffer.active;
    const historyRows = buffer.type === "normal" ? this.syncedBaseY : 0;
    const isLiveCell = buffer.type === "alternate" || cell.row >= historyRows;
    const bufferRow = buffer.type === "normal" && cell.row >= historyRows
      ? buffer.viewportY + (cell.row - historyRows)
      : cell.row;

    const options = this.linkResolveOptions();
    let cacheKey: LinkHoverCacheKey | undefined;
    if (useHoverCache) {
      cacheKey = {
        surface: "terminal",
        row: bufferRow,
        col: cell.column,
        bufferVersion: this.terminalBufferVersion,
        bufferType: buffer.type,
        evictionOffset: this.evictionOffset,
        scrollTop: this.viewport.scrollTop,
        viewportY: buffer.viewportY,
        cols: this.terminal.cols,
        rows: this.terminal.rows,
        generation: this.generation,
        selectEpoch: this.selectEpoch,
        foldRevision: -1,
        oscRangeKey: isLiveCell ? this.activeOscHoverKey() : "",
        optionsKey: this.linkResolveOptionsKey(options),
      };
      const cached = this.hoverLinkCache.get(cacheKey);
      if (cached.hit) return cached.value as Readonly<{
        link: ResolvedTerminalLink;
        anchor?: LinkAnchorRect;
        isLiveCell: boolean;
        oscSnapshotText?: string;
      }> | undefined;
    }

    const store = <T extends Readonly<{
      link: ResolvedTerminalLink;
      anchor?: LinkAnchorRect;
      isLiveCell: boolean;
      oscSnapshotText?: string;
    }> | undefined>(value: T): T => (cacheKey ? this.hoverLinkCache.set(cacheKey, value) as T : value);

    if (isLiveCell && this.activeOscLink && this.activeOscLink.generation === this.generation
      && this.pointInOscRange(bufferRow, cell.column, this.activeOscLink.range)) {
      const currentText = this.readBufferRangeText(this.activeOscLink.range);
      if (currentText !== this.activeOscLink.snapshotText) {
        this.clearActiveOscLink();
        return undefined;
      }
      return store(Object.freeze({
        link: Object.freeze({
          url: this.activeOscLink.url,
          raw: this.activeOscLink.raw,
          copyText: this.activeOscLink.copyText,
          kind: this.activeOscLink.kind,
          ...(this.activeOscLink.file ? { file: this.activeOscLink.file } : {}),
          source: "osc8" as const,
          segments: Object.freeze([]),
        }),
        anchor: this.oscLinkAnchorRect(this.activeOscLink.range),
        isLiveCell: true,
        oscSnapshotText: currentText,
      }));
    }

    // Check explicit OSC 8 cell metadata directly so first touch taps and
    // scrollback rows honor explicit OSC 8 destinations without prior hover,
    // and never fall back to relative-path guesses on an explicit OSC 8 cell.
    const cellOsc = this.resolveOsc8AtBufferCell(buffer, bufferRow, cell.column);
    if (cellOsc) {
      if (!cellOsc.link) return store(undefined);
      return store(Object.freeze({
        link: cellOsc.link,
        anchor: this.terminalLinkAnchorRect(cellOsc.link.segments, bufferRow),
        isLiveCell,
      }));
    }

    const link = resolveLinkAt(bufferLineSource(buffer, this.terminal.cols), bufferRow, cell.column, options);
    if (!link) return store(undefined);
    return store(Object.freeze({
      link,
      anchor: this.terminalLinkAnchorRect(link.segments, bufferRow),
      isLiveCell,
    }));
  }

  private resolveReaderLinkAtClientPoint(clientX: number, clientY: number, useHoverCache = false): Readonly<{
    link: ResolvedTerminalLink;
    anchor?: LinkAnchorRect;
  }> | undefined {
    if (this.closed || !this.presented || !this.readerSplit.open) return undefined;
    this.syncEvictionForInteractiveRead();
    const zoom = this.localZoomFactor();
    const cell = this.readerSplit.linkCellAtClientPoint(clientX, clientY, zoom);
    if (!cell) return undefined;
    const options = this.linkResolveOptions();
    let cacheKey: LinkHoverCacheKey | undefined;
    if (useHoverCache) {
      cacheKey = {
        surface: "reader",
        row: cell.row,
        col: cell.col,
        bufferVersion: this.terminalBufferVersion,
        bufferType: "normal",
        evictionOffset: this.evictionOffset,
        scrollTop: this.readerSplit.scroller.scrollTop,
        viewportY: 0,
        cols: this.terminal.cols,
        rows: this.terminal.rows,
        generation: this.generation,
        selectEpoch: this.selectEpoch,
        foldRevision: this.readerSplit.foldRevision,
        oscRangeKey: "",
        optionsKey: this.linkResolveOptionsKey(options),
      };
      const cached = this.hoverLinkCache.get(cacheKey);
      if (cached.hit) return cached.value;
    }
    const store = <T extends Readonly<{ link: ResolvedTerminalLink; anchor?: LinkAnchorRect }> | undefined>(value: T): T =>
      (cacheKey ? this.hoverLinkCache.set(cacheKey, value) as T : value);

    const cellOsc = this.resolveOsc8AtBufferCell(this.terminal.buffer.normal, cell.row, cell.col);
    if (cellOsc) {
      if (!cellOsc.link) return store(undefined);
      return store(Object.freeze({
        link: cellOsc.link,
        anchor: this.readerSplit.linkAnchorRect(cellOsc.link.segments, zoom),
      }));
    }
    const link = resolveLinkAt(bufferLineSource(this.terminal.buffer.normal, this.terminal.cols), cell.row, cell.col, options);
    if (!link) return store(undefined);
    return store(Object.freeze({
      link,
      anchor: this.readerSplit.linkAnchorRect(link.segments, zoom),
    }));
  }

  private resolveFrozenLinkAtClientPoint(clientX: number, clientY: number, useHoverCache = false): Readonly<{
    link: ResolvedTerminalLink;
    anchor?: LinkAnchorRect;
  }> | undefined {
    const snapshot = this.selectSnapshot;
    if (this.closed || !this.presented || !this.selectMode || !snapshot) return undefined;
    const zoom = this.localZoomFactor();
    const bodyRect = this.selectBody.getBoundingClientRect();
    const visibleRight = bodyRect.left + this.selectBody.clientWidth * zoom;
    const visibleBottom = bodyRect.top + this.selectBody.clientHeight * zoom;
    if (clientX < bodyRect.left || clientX >= visibleRight || clientY < bodyRect.top || clientY >= visibleBottom) {
      return undefined;
    }
    const target = document.elementFromPoint(clientX, clientY);
    const rowEl = target instanceof Element ? target.closest<HTMLElement>(".persea-unified-select__row") : null;
    if (!rowEl || !this.selectBody.contains(rowEl)) return undefined;
    const rowIndex = Number(rowEl.dataset.row);
    if (!Number.isSafeInteger(rowIndex) || rowIndex < 0 || rowIndex >= snapshot.lines.length) return undefined;
    const cellWidth = snapshot.cellWidthPixels || this.cellWidthPixels;
    if (!(cellWidth > 0)) return undefined;
    const rowRect = rowEl.getBoundingClientRect();
    const relX = (clientX - rowRect.left) / zoom;
    if (relX < 0) return undefined;
    const col = Math.floor(relX / cellWidth);
    if (col < 0 || col >= snapshot.columns) return undefined;

    const options = this.linkResolveOptions();
    let cacheKey: LinkHoverCacheKey | undefined;
    if (useHoverCache) {
      cacheKey = {
        surface: "select",
        row: rowIndex,
        col,
        bufferVersion: this.terminalBufferVersion,
        bufferType: "frozen",
        evictionOffset: 0,
        scrollTop: this.selectBody.scrollTop,
        viewportY: 0,
        cols: snapshot.columns,
        rows: snapshot.lines.length,
        generation: this.generation,
        selectEpoch: this.selectEpoch,
        foldRevision: -1,
        oscRangeKey: "",
        optionsKey: this.linkResolveOptionsKey(options),
      };
      const cached = this.hoverLinkCache.get(cacheKey);
      if (cached.hit) return cached.value;
    }
    const store = <T extends Readonly<{ link: ResolvedTerminalLink; anchor?: LinkAnchorRect }> | undefined>(value: T): T =>
      (cacheKey ? this.hoverLinkCache.set(cacheKey, value) as T : value);

    const frozenRow = snapshot.lines[rowIndex];
    const frozenOscUri = frozenRow?.oscLinks?.[col];
    if (frozenOscUri !== undefined) {
      if (!frozenOscUri) return store(undefined);
      const resolved = resolveOscLinkUri(frozenOscUri, options);
      if (!resolved) return store(undefined);
      let startCol = col;
      while (startCol > 0 && frozenRow?.oscLinks?.[startCol - 1] === frozenOscUri) startCol -= 1;
      let endCol = col + 1;
      while (endCol < snapshot.columns && frozenRow?.oscLinks?.[endCol] === frozenOscUri) endCol += 1;
      const seg: LinkSegment = Object.freeze({ row: rowIndex, startCol, endCol });
      const link: ResolvedTerminalLink = Object.freeze({
        url: resolved.url,
        raw: resolved.raw,
        copyText: resolved.copyText,
        kind: resolved.kind,
        ...(resolved.file ? { file: resolved.file } : {}),
        source: "osc8" as const,
        segments: Object.freeze([seg]),
      });
      const anchor: LinkAnchorRect = Object.freeze({
        left: Math.max(bodyRect.left, rowRect.left + startCol * cellWidth * zoom),
        top: Math.max(bodyRect.top, rowRect.top),
        right: Math.min(visibleRight, rowRect.left + endCol * cellWidth * zoom),
        bottom: Math.min(visibleBottom, rowRect.bottom),
      });
      return store(Object.freeze({ link, anchor }));
    }
    const link = resolveLinkAt(frozenLineSource(snapshot), rowIndex, col, options);
    if (!link) return store(undefined);
    const seg = link.segments.find((s) => s.row === rowIndex) ?? link.segments[0];
    const anchor: LinkAnchorRect | undefined = seg
      ? Object.freeze({
        left: Math.max(bodyRect.left, rowRect.left + seg.startCol * cellWidth * zoom),
        top: Math.max(bodyRect.top, rowRect.top),
        right: Math.min(visibleRight, rowRect.left + seg.endCol * cellWidth * zoom),
        bottom: Math.min(visibleBottom, rowRect.bottom),
      })
      : undefined;
    return store(Object.freeze({ link, anchor }));
  }

  private resolveLinkOnSurface(
    surface: "terminal" | "reader" | "select",
    clientX: number,
    clientY: number,
    useHoverCache = false,
  ): Readonly<{
    link: ResolvedTerminalLink;
    anchor?: LinkAnchorRect;
    isLiveCell?: boolean;
    oscSnapshotText?: string;
  }> | undefined {
    if (surface === "terminal") return this.resolveTerminalLinkAtClientPoint(clientX, clientY, useHoverCache);
    if (surface === "reader") return this.resolveReaderLinkAtClientPoint(clientX, clientY, useHoverCache);
    return this.resolveFrozenLinkAtClientPoint(clientX, clientY, useHoverCache);
  }

  private isFreshRelativeMiss(link: ResolvedTerminalLink): boolean {
    if (!link.relative || !link.file?.realm) return false;
    if (!this.isLinkBaseFresh(link)) return false;
    const cached = this.relativeStatVerifier.peek(link.file.realm, link.file.path);
    return cached !== undefined && !statMatchesTarget(cached, link.file);
  }

  private resolveTouchLinkOnSurface(
    surface: "terminal" | "reader" | "select",
    clientX: number,
    clientY: number,
  ): Readonly<{
    link: ResolvedTerminalLink;
    anchor?: LinkAnchorRect;
    isLiveCell?: boolean;
    oscSnapshotText?: string;
  }> | undefined {
    const exact = this.resolveLinkOnSurface(surface, clientX, clientY);
    if (exact && !this.isFreshRelativeMiss(exact.link)) return exact;

    const zoom = this.localZoomFactor();
    const cellHeight = (this.cellHeightPixels || this.measureCellHeight() || 16) * zoom;
    const cellWidth = (this.cellWidthPixels || 8) * zoom;
    const offsets = touchLinkSlopOffsets(cellWidth, cellHeight);
    const liveMouseTracking = surface === "terminal" && this.terminal.modes.mouseTrackingMode !== "none";
    const exactCell = surface === "terminal" ? this.bufferCellAtClientPoint(clientX, clientY, false, "cell") : undefined;
    const activeBuffer = this.terminal.buffer.active;
    const cursorAbsRow = activeBuffer.type === "alternate"
      ? activeBuffer.cursorY
      : this.syncedBaseY + activeBuffer.cursorY;
    const exactOnCursorRow = exactCell !== undefined && exactCell.row === cursorAbsRow;

    let best: Readonly<{
      hit: Readonly<{
        link: ResolvedTerminalLink;
        anchor?: LinkAnchorRect;
        isLiveCell?: boolean;
        oscSnapshotText?: string;
      }>;
      anchorDist: number;
      probeDist: number;
    }> | undefined;

    for (let i = 1; i < offsets.length; i += 1) {
      const off = offsets[i];
      // Do not let vertical hit-slop steal a tap aimed squarely at the active
      // prompt/cursor row onto a file path on an adjacent status/output row.
      if (exactOnCursorRow && off.dy !== 0) continue;
      const candidate = this.resolveLinkOnSurface(surface, clientX + off.dx, clientY + off.dy);
      if (!candidate || this.isFreshRelativeMiss(candidate.link)) continue;
      if (liveMouseTracking && candidate.isLiveCell && candidate.link.relative && candidate.link.file?.realm) {
        const freshBase = this.isLinkBaseFresh(candidate.link);
        const cached = this.relativeStatVerifier.peek(candidate.link.file.realm, candidate.link.file.path);
        const verifiedHit = freshBase && cached !== undefined && statMatchesTarget(cached, candidate.link.file);
        if (!verifiedHit) continue;
      }
      const probeDist = Math.hypot(off.dx, off.dy);
      const anchorDist = candidate.anchor
        ? pointToRectDistance(clientX, clientY, candidate.anchor)
        : probeDist;
      if (
        !best
        || anchorDist < best.anchorDist - 0.5
        || (Math.abs(anchorDist - best.anchorDist) <= 0.5 && probeDist < best.probeDist)
      ) {
        best = { hit: candidate, anchorDist, probeDist };
      }
    }
    return best?.hit;
  }

  private summonKeyboardForTouchTap(): void {
    if (this.closed || !this.presented || this.selectMode || this.options.capabilityMode !== "control") return;
    const textarea = this.terminal.textarea;
    if (!textarea) return;
    const now = performance.now();
    // On iOS Safari, dismissing the software keyboard can leave xterm's hidden
    // helper textarea as document.activeElement while keyboardOpen is false.
    // Calling focus() on an already-focused textarea is a silent no-op on iOS,
    // so cycle blur -> focus synchronously inside the trusted touch release
    // gesture — only after the keyboard was observed closing with focus still
    // held and debounced against actual summons (never pushed out by throttled
    // taps) so rapid taps or hardware keyboard use never bounce focus.
    if (document.activeElement === textarea && !this.keyboardOpen) {
      if (
        this.coarsePointerQuery?.matches === true
        && this.staleFocusAfterKeyboardClose
        && now - this.lastKeyboardSummonAt >= 800
      ) {
        this.staleFocusAfterKeyboardClose = false;
        this.lastKeyboardSummonAt = now;
        textarea.blur();
        this.focusTerminalPreservingKeyboard();
      }
      return;
    }
    this.lastKeyboardSummonAt = now;
    this.focusTerminalPreservingKeyboard();
  }

  private evaluateTerminalTouchKeyboardTap(
    clientX: number,
    clientY: number,
    isDoubleTap: boolean,
    scrollRecent = false,
  ): boolean {
    const screen = this.renderedScreen();
    const screenRect = screen?.getBoundingClientRect();
    const viewportRect = this.viewport.getBoundingClientRect();
    const zoom = this.localZoomFactor();
    const cellHeight = (this.cellHeightPixels || this.measureCellHeight() || 16) * zoom;
    const buffer = this.terminal.buffer.active;
    const historyRows = buffer.type === "normal" ? this.syncedBaseY : 0;
    const cell = this.bufferCellAtClientPoint(clientX, clientY, false, "cell");
    const bottomEdgeForgiveness = Math.max(cellHeight, 16);
    const isLiveCell = buffer.type === "alternate"
      || (cell !== undefined
        ? cell.row >= historyRows
        : Boolean(
            screenRect
            && clientY >= screenRect.top
            && clientY <= screenRect.bottom + bottomEdgeForgiveness,
          ));
    const liveTop = screenRect ? screenRect.top : viewportRect.top;
    let liveBottom = screenRect ? screenRect.bottom : viewportRect.bottom;
    let cursorClientY: number | undefined;
    if (screenRect && this.terminal.rows > 0 && screenRect.height > 0) {
      const rowHeight = screenRect.height / this.terminal.rows;
      const cursorHidden = this.isTerminalCursorHidden();
      const cursorRow = Math.max(0, Math.min(this.terminal.rows - 1, buffer.cursorY));
      const contentBottomRow = Math.max(cursorHidden ? 0 : cursorRow, this.lastLiveContentRow(buffer, cursorHidden));
      liveBottom = Math.min(screenRect.bottom, screenRect.top + (contentBottomRow + 1) * rowHeight);
      if (!cursorHidden) {
        cursorClientY = screenRect.top + (cursorRow + 0.5) * rowHeight;
      }
    }
    return shouldTouchTapSummonKeyboard({
      isTouchPointer: true,
      keyboardOpen: this.keyboardOpen,
      mouseTrackingActive: this.terminal.modes.mouseTrackingMode !== "none",
      isLiveCell,
      clientY,
      liveTop,
      liveBottom,
      viewportHeight: viewportRect.height,
      cellHeight,
      cursorClientY,
      isDoubleTap,
      recentScroll: scrollRecent || performance.now() - this.lastUserScrollAt < 250,
    });
  }

  private installLinkInteractions(): void {
    const paintSurfaceLinkHighlight = (
      surface: "terminal" | "reader" | "select",
      link: ResolvedTerminalLink,
    ): void => {
      if (link.source === "osc8") {
        this.clearLiteralLinkHighlights();
        return;
      }
      if (surface === "terminal") {
        this.activeOscLink = undefined;
        const historyRows = this.terminal.buffer.active.type === "normal" ? this.syncedBaseY : 0;
        const historySegs = link.segments.filter((s) => s.row < historyRows);
        this.historyBackdrop.syncLinkHighlight(historySegs);
        this.syncLiveLinkHighlight(link.segments);
        this.readerSplit.setLinkHighlight(undefined);
        this.syncSelectLinkHighlight(undefined);
      } else if (surface === "reader") {
        this.activeOscLink = undefined;
        this.historyBackdrop.syncLinkHighlight(undefined);
        this.syncLiveLinkHighlight(undefined);
        this.syncSelectLinkHighlight(undefined);
        this.readerSplit.setLinkHighlight(link.segments);
      } else {
        this.activeOscLink = undefined;
        this.historyBackdrop.syncLinkHighlight(undefined);
        this.syncLiveLinkHighlight(undefined);
        this.readerSplit.setLinkHighlight(undefined);
        this.syncSelectLinkHighlight(link.segments);
      }
    };

    const applyHoverVisuals = (
      surface: "terminal" | "reader" | "select",
      hit: Readonly<{ link: ResolvedTerminalLink; anchor?: LinkAnchorRect; isLiveCell?: boolean; oscSnapshotText?: string }>,
    ): void => {
      if (
        this.lastAppliedHoverHit === hit
        && this.lastAppliedHoverSurface === surface
        && this.shell.dataset.linkHover === "true"
      ) {
        return;
      }
      paintSurfaceLinkHighlight(surface, hit.link);
      this.shell.dataset.linkHover = "true";
      this.lastAppliedHoverHit = hit;
      this.lastAppliedHoverSurface = surface;
      this.linkUI.showStatus({
        url: hit.link.url,
        label: hit.link.raw,
        copyText: hit.link.copyText,
        kind: hit.link.kind,
      });
    };

    const evaluateHoverAt = (surface: "terminal" | "reader" | "select", clientX: number, clientY: number): void => {
      if (this.closed || !this.presented || this.historyDrag?.active || this.readerSplit.isDraggingSelection()) return;
      const hit = this.resolveLinkOnSurface(surface, clientX, clientY, true);
      if (!hit) {
        this.clearLinkHoverState();
        return;
      }
      if (hit.link.relative && hit.link.file?.realm) {
        const realm = hit.link.file.realm;
        const targetFile = hit.link.file;
        const targetPath = targetFile.path;
        const cached = this.relativeStatVerifier.peek(realm, targetPath);
        if (cached !== undefined) {
          if (statMatchesTarget(cached, targetFile)) {
            this.cancelRelativeHover();
            applyHoverVisuals(surface, hit);
          } else {
            this.clearLinkHoverState();
          }
          return;
        }
        const hoverKey = `${surface}\0${hit.link.url}`;
        if (this.relativeHoverKey === hoverKey) return;
        this.clearLinkHoverState();
        this.relativeHoverKey = hoverKey;
        const token = ++this.relativeHoverToken;
        const gen = this.generation;
        const selEpoch = this.selectEpoch;
        const expectedUrl = hit.link.url;
        this.relativeHoverTimer = window.setTimeout(() => {
          this.relativeHoverTimer = undefined;
          if (this.closed || !this.presented || !this.linkModifierHeld || token !== this.relativeHoverToken || gen !== this.generation || selEpoch !== this.selectEpoch) return;
          void this.relativeStatVerifier.verify(realm, targetPath, { priority: "hover" }).then((statRes) => {
            if (this.closed || !this.presented || !this.linkModifierHeld || token !== this.relativeHoverToken || gen !== this.generation || selEpoch !== this.selectEpoch) return;
            if (!statMatchesTarget(statRes, targetFile)) {
              this.clearLinkHoverState();
              return;
            }
            const pointer = this.lastLinkPointer;
            if (!pointer || pointer.surface !== surface) return;
            const current = this.resolveLinkOnSurface(pointer.surface, pointer.clientX, pointer.clientY);
            if (!current || current.link.url !== expectedUrl) return;
            applyHoverVisuals(pointer.surface, current);
          });
        }, 90);
        return;
      }
      this.cancelRelativeHover();
      applyHoverVisuals(surface, hit);
    };

    const scheduleHoverEvaluation = (surface: "terminal" | "reader" | "select", clientX: number, clientY: number): void => {
      this.pendingLinkHover = Object.freeze({ surface, clientX, clientY });
      if (this.linkHoverFrame !== undefined) return;
      this.linkHoverFrame = requestAnimationFrame(() => {
        this.linkHoverFrame = undefined;
        const pending = this.pendingLinkHover;
        this.pendingLinkHover = undefined;
        if (!pending || !this.linkModifierHeld) return;
        evaluateHoverAt(pending.surface, pending.clientX, pending.clientY);
      });
    };

    const updateHover = (surface: "terminal" | "reader" | "select", event: MouseEvent): void => {
      if (
        this.closed
        || !this.presented
        || (event.buttons & 1) !== 0
        || this.historyDrag?.active
        || this.readerSplit.isDraggingSelection()
      ) return;
      this.lastLinkPointer = Object.freeze({ surface, clientX: event.clientX, clientY: event.clientY });
      if (!isLinkActivationModifier(event)) {
        this.linkModifierHeld = false;
        this.cancelPendingLinkHoverFrame();
        this.hoverLinkCache.invalidate();
        this.clearLinkHoverVisuals();
        return;
      }
      this.linkModifierHeld = true;
      scheduleHoverEvaluation(surface, event.clientX, event.clientY);
    };

    const onModifierKeyDown = (event: KeyboardEvent): void => {
      if (event.repeat || this.closed || !this.presented) return;
      if (!isLinkActivationModifierKey(event.key) || event.altKey) return;
      this.linkModifierHeld = true;
      const pointer = this.lastLinkPointer;
      if (!pointer) return;
      scheduleHoverEvaluation(pointer.surface, pointer.clientX, pointer.clientY);
    };

    const onModifierKeyUp = (event: KeyboardEvent): void => {
      if (!isLinkActivationModifierKey(event.key)) return;
      this.linkModifierHeld = false;
      this.cancelPendingLinkHoverFrame();
      this.hoverLinkCache.invalidate();
      this.clearLinkHoverVisuals();
    };

    const onMouseDownCapture = (surface: "terminal" | "reader" | "select") => (event: MouseEvent): void => {
      if (!event.isTrusted || event.button !== 0) return;
      if (!isLinkActivationModifier(event)) return;
      this.relativeActionToken += 1;
      if (this.closed || !this.presented) return;
      const hit = this.resolveLinkOnSurface(surface, event.clientX, event.clientY);
      if (!hit) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      this.pendingDesktopLink = Object.freeze({
        surface,
        url: hit.link.url,
        kind: hit.link.kind,
        ...(hit.link.file ? { file: hit.link.file } : {}),
        ...(hit.link.relative ? { relative: true as const } : {}),
        ...(hit.link.home ? { home: true as const } : {}),
        ...(hit.link.relativeText ? { relativeText: hit.link.relativeText } : {}),
        startX: event.clientX,
        startY: event.clientY,
        generation: this.generation,
        selectEpoch: this.selectEpoch,
        ...(hit.oscSnapshotText !== undefined ? { oscSnapshotText: hit.oscSnapshotText } : {}),
      });
    };

    const onWindowMouseMoveCapture = (event: MouseEvent): void => {
      const pending = this.pendingDesktopLink;
      if (pending && Math.hypot(event.clientX - pending.startX, event.clientY - pending.startY) > 4) {
        this.pendingDesktopLink = undefined;
      }
    };

    const onWindowMouseUpCapture = (event: MouseEvent): void => {
      const pending = this.pendingDesktopLink;
      if (!pending) return;
      this.pendingDesktopLink = undefined;
      if (
        !event.isTrusted
        || event.button !== 0
        || this.closed
        || !this.presented
        || pending.generation !== this.generation
        || pending.selectEpoch !== this.selectEpoch
        || Math.hypot(event.clientX - pending.startX, event.clientY - pending.startY) > 4
      ) return;
      const current = this.resolveLinkOnSurface(pending.surface, event.clientX, event.clientY);
      if (!current || current.link.url !== pending.url) return;
      if (pending.oscSnapshotText !== undefined && current.oscSnapshotText !== pending.oscSnapshotText) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      this.linkUI.suppressNextWindowClick(250);
      if (pending.relative && pending.file?.realm) {
        const cached = this.relativeStatVerifier.peek(pending.file.realm, pending.file.path);
        const freshBase = this.isLinkBaseFresh(pending);
        if (freshBase && cached !== undefined && statMatchesTarget(cached, pending.file)) {
          this.activateResolvedLink({
            url: pending.url,
            kind: pending.kind,
            file: pending.file,
          }, event.clientX);
        } else {
          this.activateRelativeLinkAsync({
            url: pending.url,
            kind: pending.kind,
            file: pending.file,
            relative: true,
            ...(pending.home ? { home: true as const } : {}),
            ...(pending.relativeText ? { relativeText: pending.relativeText } : {}),
          }, event.clientX);
        }
        return;
      }
      this.activateResolvedLink({
        url: pending.url,
        kind: pending.kind,
        ...(pending.file ? { file: pending.file } : {}),
      }, event.clientX);
    };

    const armTouchCompatSuppression = (x: number, y: number): void => {
      this.touchLinkCompatSuppress = Object.freeze({
        x,
        y,
        expiresAt: performance.now() + 450,
      });
      this.linkUI.suppressNextWindowClick(450);
    };

    const suppressNonLinkTerminalTapIfNeeded = (
      clientX: number,
      clientY: number,
      onSuppress: () => void,
      scrollRecent = false,
    ): boolean => {
      const now = performance.now();
      const doubleTap = isDoubleTapWindow(this.lastSuppressedTouchTap, clientX, clientY, now);
      if (this.evaluateTerminalTouchKeyboardTap(clientX, clientY, doubleTap, scrollRecent)) {
        this.lastSuppressedTouchTap = undefined;
        this.summonKeyboardForTouchTap();
        return false;
      }
      this.lastSuppressedTouchTap = Object.freeze({ x: clientX, y: clientY, at: now });
      onSuppress();
      return true;
    };

    const onSurfaceTouchEnd = (surface: "terminal" | "reader" | "select") => (event: TouchEvent): void => {
      if (!event.isTrusted || this.closed || !this.presented) return;
      if (event.touches.length !== 0 || event.changedTouches.length !== 1) return;
      const touch = event.changedTouches[0];
      if (!touch) return;
      const now = performance.now();

      // Path A: Chromium/WebKit dispatched `pointerup` BEFORE `touchend` and
      // already claimed the touch link tap or suppressed a read-only output tap.
      // Cancel `touchend` here so no compatibility mousemove/mousedown/mouseup/click
      // reaches xterm.
      const claimed = this.claimedTouchEnd;
      if (claimed) {
        this.claimedTouchEnd = undefined;
        if (
          claimed.surface === surface
          && now <= claimed.expiresAt
          && Math.hypot(touch.clientX - claimed.x, touch.clientY - claimed.y) <= 24
        ) {
          if (event.cancelable) event.preventDefault();
          armTouchCompatSuppression(touch.clientX, touch.clientY);
          return;
        }
      }

      // Path B: Engine dispatched `touchend` BEFORE `pointerup` (classic iOS WebKit).
      const pending = this.pendingTouchLink;
      if (pending && pending.surface === surface) {
        if (
          pending.generation !== this.generation
          || pending.selectEpoch !== this.selectEpoch
          || (surface === "terminal" && this.selectMode)
        ) return;
        if (
          event.timeStamp - pending.startedAt > TERMINAL_LONG_PRESS_MS
          || Math.hypot(touch.clientX - pending.startX, touch.clientY - pending.startY) > TERMINAL_LONG_PRESS_MOVE_PX
        ) return;
        const current = this.resolveTouchLinkOnSurface(surface, touch.clientX, touch.clientY);
        if (!current || current.link.url !== pending.url) {
          if (surface === "terminal" && !this.selectMode) {
            this.pendingTouchLink = undefined;
            suppressNonLinkTerminalTapIfNeeded(touch.clientX, touch.clientY, () => {
              if (event.cancelable) event.preventDefault();
              armTouchCompatSuppression(touch.clientX, touch.clientY);
            }, pending.scrollRecentAtDown);
          }
          return;
        }
        if (current.link.relative && current.link.file?.realm) {
          const freshBase = this.isLinkBaseFresh(current.link);
          const cached = this.relativeStatVerifier.peek(current.link.file.realm, current.link.file.path);
          const verifiedHit = freshBase && cached !== undefined && statMatchesTarget(cached, current.link.file);
          const verifiedMiss = freshBase && cached !== undefined && !verifiedHit;
          if (verifiedMiss) {
            if (surface === "terminal" && !this.selectMode) {
              this.pendingTouchLink = undefined;
              suppressNonLinkTerminalTapIfNeeded(touch.clientX, touch.clientY, () => {
                if (event.cancelable) event.preventDefault();
                armTouchCompatSuppression(touch.clientX, touch.clientY);
              }, pending.scrollRecentAtDown);
            }
            return;
          }
          // Under live mouse tracking, never swallow a tap on an unverified
          // relative-path candidate whose stat has not resolved positively yet.
          if (surface === "terminal" && current.isLiveCell && this.terminal.modes.mouseTrackingMode !== "none" && !verifiedHit) {
            return;
          }
          // Inside the active input zone (outside mouse tracking), an unverified
          // relative filename typed in the prompt should raise the keyboard right
          // away while warming pane-path + stat verification in the background so
          // valid relative links near the prompt open cleanly on subsequent taps.
          if (
            !verifiedHit
            && surface === "terminal"
            && current.isLiveCell === true
            && !this.selectMode
            && this.evaluateTerminalTouchKeyboardTap(touch.clientX, touch.clientY, false, pending.scrollRecentAtDown)
          ) {
            this.pendingTouchLink = undefined;
            this.lastSuppressedTouchTap = undefined;
            void this.verifyAndResolveRelativeLink(current.link, true);
            this.summonKeyboardForTouchTap();
            return;
          }
        }
        if (event.cancelable) event.preventDefault();
        armTouchCompatSuppression(touch.clientX, touch.clientY);
        return;
      }

      if (surface !== "terminal" || this.selectMode) return;
      if (this.gestureScrollSuppressed) {
        this.gestureScrollSuppressed = false;
        if (!this.keyboardOpen && this.terminal.modes.mouseTrackingMode === "none") {
          if (event.cancelable) event.preventDefault();
          armTouchCompatSuppression(touch.clientX, touch.clientY);
          return;
        }
      }
      const pendingNonLink = this.pendingTouchNonLink;
      if (!pendingNonLink) return;
      this.pendingTouchNonLink = undefined;
      if (
        pendingNonLink.generation !== this.generation
        || pendingNonLink.selectEpoch !== this.selectEpoch
        || event.timeStamp - pendingNonLink.startedAt > TERMINAL_LONG_PRESS_MS
        || Math.hypot(touch.clientX - pendingNonLink.startX, touch.clientY - pendingNonLink.startY) > TERMINAL_LONG_PRESS_MOVE_PX
      ) {
        this.lastSuppressedTouchTap = undefined;
        return;
      }
      suppressNonLinkTerminalTapIfNeeded(touch.clientX, touch.clientY, () => {
        if (event.cancelable) event.preventDefault();
        armTouchCompatSuppression(touch.clientX, touch.clientY);
      }, pendingNonLink.scrollRecentAtDown);
    };

    const onSurfaceTouchCompatMouse = (event: MouseEvent): void => {
      const guard = this.touchLinkCompatSuppress;
      if (!guard) return;
      if (performance.now() > guard.expiresAt) {
        this.touchLinkCompatSuppress = undefined;
        return;
      }
      if (Math.hypot(event.clientX - guard.x, event.clientY - guard.y) > 24) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
    };

    const onTouchPointerDown = (surface: "terminal" | "reader" | "select") => (event: PointerEvent): void => {
      if (!event.isTrusted) return;
      // A fresh pointer sequence always retires any previous tap's compat
      // suppression and cancels any superseded in-flight relative verification
      // without being self-canceled by a touch tap's own compatibility mousedown.
      this.touchLinkCompatSuppress = undefined;
      this.claimedTouchEnd = undefined;
      this.gestureScrollSuppressed = false;
      this.activeTouchDownScrollEpoch = this.userScrollEpoch;
      this.relativeActionToken += 1;
      if (event.pointerType !== "touch") {
        this.pendingTouchNonLink = undefined;
        this.lastSuppressedTouchTap = undefined;
        return;
      }
      if (!event.isPrimary) {
        this.pendingTouchLink = undefined;
        this.pendingTouchNonLink = undefined;
        this.lastSuppressedTouchTap = undefined;
        return;
      }
      if (event.button !== 0 || this.closed || !this.presented) return;
      const scrollRecentAtDown = performance.now() - this.lastUserScrollAt < 250;
      const hit = this.resolveTouchLinkOnSurface(surface, event.clientX, event.clientY);
      if (!hit) {
        this.pendingTouchLink = undefined;
        if (surface === "terminal" && !this.selectMode) {
          this.pendingTouchNonLink = Object.freeze({
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            startedAt: event.timeStamp,
            generation: this.generation,
            selectEpoch: this.selectEpoch,
            scrollRecentAtDown,
          });
        } else {
          this.pendingTouchNonLink = undefined;
        }
        return;
      }
      this.pendingTouchNonLink = undefined;
      this.lastSuppressedTouchTap = undefined;
      // On touchscreens there is no Cmd/Ctrl click modifier, so tapping directly
      // on a resolved URL, OSC 8 link, or verified file path opens the
      // non-destructive action pill even inside mouse-tracking TUIs (Claude Code,
      // Codex, Antigravity, tmux mouse mode). Taps on non-link cells are handled
      // by the touch keyboard gating policy above.
      if (hit.link.relative && hit.link.file?.realm) {
        const freshBase = this.isLinkBaseFresh(hit.link);
        const cached = this.relativeStatVerifier.peek(hit.link.file.realm, hit.link.file.path);
        if (freshBase && cached !== undefined && !statMatchesTarget(cached, hit.link.file)) {
          this.pendingTouchLink = undefined;
          return;
        }
        // Pre-warm pane path + /api/file-stat during the finger-down dwell so
        // valid relative links can open synchronously on finger lift even after
        // the 3s pane-path cache window ages out.
        if (freshBase && cached === undefined) {
          void this.relativeStatVerifier.verify(hit.link.file.realm, hit.link.file.path, { priority: "action" });
        } else if (!freshBase) {
          void this.verifyAndResolveRelativeLink(hit.link, true);
        }
      }
      this.pendingTouchLink = Object.freeze({
        pointerId: event.pointerId,
        surface,
        url: hit.link.url,
        startX: event.clientX,
        startY: event.clientY,
        startedAt: event.timeStamp,
        generation: this.generation,
        selectEpoch: this.selectEpoch,
        scrollRecentAtDown,
      });
    };

    const onWindowPointerMove = (event: PointerEvent): void => {
      const pending = this.pendingTouchLink;
      if (pending && event.pointerId === pending.pointerId) {
        if (Math.hypot(event.clientX - pending.startX, event.clientY - pending.startY) > TERMINAL_LONG_PRESS_MOVE_PX) {
          this.pendingTouchLink = undefined;
        }
      }
      const pendingNonLink = this.pendingTouchNonLink;
      if (pendingNonLink && event.pointerId === pendingNonLink.pointerId) {
        if (Math.hypot(event.clientX - pendingNonLink.startX, event.clientY - pendingNonLink.startY) > TERMINAL_LONG_PRESS_MOVE_PX) {
          this.pendingTouchNonLink = undefined;
          this.lastSuppressedTouchTap = undefined;
        }
      }
    };

    const onWindowPointerUp = (event: PointerEvent): void => {
      const pending = this.pendingTouchLink;
      if (pending && event.pointerId === pending.pointerId) {
        this.pendingTouchLink = undefined;
        if (
          !event.isTrusted
          || this.closed
          || !this.presented
          || pending.generation !== this.generation
          || pending.selectEpoch !== this.selectEpoch
          || event.timeStamp - pending.startedAt > TERMINAL_LONG_PRESS_MS
          || Math.hypot(event.clientX - pending.startX, event.clientY - pending.startY) > TERMINAL_LONG_PRESS_MOVE_PX
        ) return;
        if (pending.surface === "terminal" && this.selectMode) return;
        const claimTouchRelease = (): void => {
          this.claimedTouchEnd = Object.freeze({
            surface: pending.surface,
            x: event.clientX,
            y: event.clientY,
            expiresAt: performance.now() + 450,
          });
          armTouchCompatSuppression(event.clientX, event.clientY);
        };
        const current = this.resolveTouchLinkOnSurface(pending.surface, event.clientX, event.clientY);
        if (!current || current.link.url !== pending.url) {
          if (pending.surface === "terminal" && !this.selectMode) {
            suppressNonLinkTerminalTapIfNeeded(event.clientX, event.clientY, claimTouchRelease, pending.scrollRecentAtDown);
          }
          return;
        }
        const anchorPt = Object.freeze({ x: event.clientX, y: event.clientY });
        if (current.link.relative && current.link.file?.realm) {
          const cached = this.relativeStatVerifier.peek(current.link.file.realm, current.link.file.path);
          const freshBase = this.isLinkBaseFresh(current.link);
          const verifiedHit = freshBase && cached !== undefined && statMatchesTarget(cached, current.link.file);
          const verifiedMiss = freshBase && cached !== undefined && !verifiedHit;
          if (verifiedHit) {
            claimTouchRelease();
            this.relativeActionToken += 1;
            paintSurfaceLinkHighlight(pending.surface, current.link);
            this.linkUI.showPill({
              url: current.link.url,
              label: current.link.raw,
              copyText: current.link.copyText,
              kind: current.link.kind,
              file: current.link.file,
            }, anchorPt);
            return;
          }
          if (verifiedMiss) {
            if (pending.surface === "terminal" && !this.selectMode) {
              suppressNonLinkTerminalTapIfNeeded(event.clientX, event.clientY, claimTouchRelease, pending.scrollRecentAtDown);
            }
            return;
          }
          const liveMouseTracking = pending.surface === "terminal"
            && current.isLiveCell === true
            && this.terminal.modes.mouseTrackingMode !== "none";
          if (
            !liveMouseTracking
            && pending.surface === "terminal"
            && current.isLiveCell === true
            && !this.selectMode
            && this.evaluateTerminalTouchKeyboardTap(event.clientX, event.clientY, false, pending.scrollRecentAtDown)
          ) {
            this.lastSuppressedTouchTap = undefined;
            void this.verifyAndResolveRelativeLink(current.link, true);
            this.summonKeyboardForTouchTap();
            return;
          }
          // Under active mouse tracking, let an unverified relative-path candidate
          // pass through as an ordinary TUI tap (while still verifying asynchronously
          // so a verified file opens cleanly without eating non-file taps).
          if (!liveMouseTracking) {
            claimTouchRelease();
          }
          const token = ++this.relativeActionToken;
          const gen = this.generation;
          const selEpoch = this.selectEpoch;
          const surface = pending.surface;
          const expectedUrl = current.link.url;
          const expectedRaw = current.link.raw;
          void this.verifyAndResolveRelativeLink(current.link, true).then((outcome) => {
            if (this.closed || !this.presented || token !== this.relativeActionToken || gen !== this.generation || selEpoch !== this.selectEpoch) return;
            if (outcome.kind !== "ok") return;
            // Re-verify the terminal cell was not repainted to unrelated text while stat was in flight.
            const latest = this.resolveTouchLinkOnSurface(surface, anchorPt.x, anchorPt.y);
            if (!latest || (latest.link.url !== expectedUrl && latest.link.raw !== expectedRaw)) return;
            paintSurfaceLinkHighlight(surface, latest.link);
            this.linkUI.showPill({
              url: outcome.resolved.url,
              label: outcome.resolved.raw,
              copyText: outcome.resolved.copyText,
              kind: outcome.resolved.kind,
              file: outcome.resolved.file,
            }, anchorPt);
          });
          return;
        }
        claimTouchRelease();
        this.relativeActionToken += 1;
        paintSurfaceLinkHighlight(pending.surface, current.link);
        this.linkUI.showPill({
          url: current.link.url,
          label: current.link.raw,
          copyText: current.link.copyText,
          kind: current.link.kind,
          ...(current.link.file ? { file: current.link.file } : {}),
        }, anchorPt);
        return;
      }

      const pendingNonLink = this.pendingTouchNonLink;
      if (!pendingNonLink || event.pointerId !== pendingNonLink.pointerId) {
        if (this.gestureScrollSuppressed && event.pointerType === "touch") {
          this.gestureScrollSuppressed = false;
          if (!this.keyboardOpen && !this.selectMode && this.terminal.modes.mouseTrackingMode === "none") {
            this.claimedTouchEnd = Object.freeze({
              surface: "terminal",
              x: event.clientX,
              y: event.clientY,
              expiresAt: performance.now() + 450,
            });
            armTouchCompatSuppression(event.clientX, event.clientY);
          }
        }
        return;
      }
      this.pendingTouchNonLink = undefined;
      if (
        !event.isTrusted
        || this.closed
        || !this.presented
        || this.selectMode
        || pendingNonLink.generation !== this.generation
        || pendingNonLink.selectEpoch !== this.selectEpoch
        || event.timeStamp - pendingNonLink.startedAt > TERMINAL_LONG_PRESS_MS
        || Math.hypot(event.clientX - pendingNonLink.startX, event.clientY - pendingNonLink.startY) > TERMINAL_LONG_PRESS_MOVE_PX
      ) {
        this.lastSuppressedTouchTap = undefined;
        return;
      }
      suppressNonLinkTerminalTapIfNeeded(event.clientX, event.clientY, () => {
        this.claimedTouchEnd = Object.freeze({
          surface: "terminal",
          x: event.clientX,
          y: event.clientY,
          expiresAt: performance.now() + 450,
        });
        armTouchCompatSuppression(event.clientX, event.clientY);
      }, pendingNonLink.scrollRecentAtDown);
    };

    const onTouchCancel = (): void => {
      this.pendingTouchLink = undefined;
      this.pendingTouchNonLink = undefined;
      this.gestureScrollSuppressed = false;
    };

    const onSurfaceScroll = (event: Event): void => {
      if (event.currentTarget === this.viewport) {
        const activeTerminalTouch = this.pendingTouchNonLink !== undefined || this.pendingTouchLink?.surface === "terminal";
        if (activeTerminalTouch && this.userScrollEpoch !== this.activeTouchDownScrollEpoch) {
          this.gestureScrollSuppressed = true;
        }
      }
      this.clearHoverAndPending();
    };

    const onTerminalHover = (event: MouseEvent) => updateHover("terminal", event);
    const onReaderHover = (event: MouseEvent) => updateHover("reader", event);
    const onSelectHover = (event: MouseEvent) => updateHover("select", event);
    const onSurfaceLeave = () => {
      this.lastLinkPointer = undefined;
      this.cancelPendingLinkHoverFrame();
      this.hoverLinkCache.invalidate();
      this.clearLinkHoverState();
    };
    const onTerminalMouseDown = onMouseDownCapture("terminal");
    const onReaderMouseDown = onMouseDownCapture("reader");
    const onSelectMouseDown = onMouseDownCapture("select");
    const onTerminalTouchDown = onTouchPointerDown("terminal");
    const onReaderTouchDown = onTouchPointerDown("reader");
    const onSelectTouchDown = onTouchPointerDown("select");
    const onTerminalTouchEnd = onSurfaceTouchEnd("terminal");
    const onReaderTouchEnd = onSurfaceTouchEnd("reader");
    const onSelectTouchEnd = onSurfaceTouchEnd("select");
    const onWindowBlur = () => {
      this.gestureScrollSuppressed = false;
      this.clearHoverAndPending();
    };
    const onVisibility = () => {
      if (document.hidden) {
        this.gestureScrollSuppressed = false;
        this.clearHoverAndPending();
        this.pauseStickyNoticeDismiss();
      } else this.armStickyNoticeDismiss();
    };

    this.viewport.addEventListener("mousemove", onSurfaceTouchCompatMouse, true);
    this.viewport.addEventListener("mousemove", onTerminalHover);
    this.viewport.addEventListener("mouseleave", onSurfaceLeave);
    this.viewport.addEventListener("mousedown", onSurfaceTouchCompatMouse, true);
    this.viewport.addEventListener("mouseup", onSurfaceTouchCompatMouse, true);
    this.viewport.addEventListener("mousedown", onTerminalMouseDown, true);
    this.viewport.addEventListener("pointerdown", onTerminalTouchDown, true);
    this.viewport.addEventListener("touchend", onTerminalTouchEnd, { passive: false, capture: true });
    this.viewport.addEventListener("scroll", onSurfaceScroll, { passive: true });

    this.readerSplit.scroller.addEventListener("mousemove", onSurfaceTouchCompatMouse, true);
    this.readerSplit.scroller.addEventListener("mousemove", onReaderHover);
    this.readerSplit.scroller.addEventListener("mouseleave", onSurfaceLeave);
    this.readerSplit.scroller.addEventListener("mousedown", onSurfaceTouchCompatMouse, true);
    this.readerSplit.scroller.addEventListener("mouseup", onSurfaceTouchCompatMouse, true);
    this.readerSplit.scroller.addEventListener("mousedown", onReaderMouseDown, true);
    this.readerSplit.scroller.addEventListener("pointerdown", onReaderTouchDown, true);
    this.readerSplit.scroller.addEventListener("touchend", onReaderTouchEnd, { passive: false, capture: true });
    this.readerSplit.scroller.addEventListener("scroll", onSurfaceScroll, { passive: true });

    this.selectBody.addEventListener("mousemove", onSurfaceTouchCompatMouse, true);
    this.selectBody.addEventListener("mousemove", onSelectHover);
    this.selectBody.addEventListener("mouseleave", onSurfaceLeave);
    this.selectBody.addEventListener("mousedown", onSurfaceTouchCompatMouse, true);
    this.selectBody.addEventListener("mouseup", onSurfaceTouchCompatMouse, true);
    this.selectBody.addEventListener("mousedown", onSelectMouseDown, true);
    this.selectBody.addEventListener("pointerdown", onSelectTouchDown, true);
    this.selectBody.addEventListener("touchend", onSelectTouchEnd, { passive: false, capture: true });
    this.selectBody.addEventListener("scroll", onSurfaceScroll, { passive: true });

    window.addEventListener("mousemove", onWindowMouseMoveCapture, true);
    window.addEventListener("mouseup", onWindowMouseUpCapture, true);
    window.addEventListener("keydown", onModifierKeyDown);
    window.addEventListener("keyup", onModifierKeyUp);
    window.addEventListener("pointermove", onWindowPointerMove, true);
    window.addEventListener("pointerup", onWindowPointerUp, true);
    window.addEventListener("pointercancel", onTouchCancel, true);
    window.addEventListener("blur", onWindowBlur);
    document.addEventListener("visibilitychange", onVisibility);

    this.cleanupListeners.push(
      () => this.viewport.removeEventListener("mousemove", onSurfaceTouchCompatMouse, true),
      () => this.viewport.removeEventListener("mousemove", onTerminalHover),
      () => this.viewport.removeEventListener("mouseleave", onSurfaceLeave),
      () => this.viewport.removeEventListener("mousedown", onSurfaceTouchCompatMouse, true),
      () => this.viewport.removeEventListener("mouseup", onSurfaceTouchCompatMouse, true),
      () => this.viewport.removeEventListener("mousedown", onTerminalMouseDown, true),
      () => this.viewport.removeEventListener("pointerdown", onTerminalTouchDown, true),
      () => this.viewport.removeEventListener("touchend", onTerminalTouchEnd, true),
      () => this.viewport.removeEventListener("scroll", onSurfaceScroll),
      () => this.readerSplit.scroller.removeEventListener("mousemove", onSurfaceTouchCompatMouse, true),
      () => this.readerSplit.scroller.removeEventListener("mousemove", onReaderHover),
      () => this.readerSplit.scroller.removeEventListener("mouseleave", onSurfaceLeave),
      () => this.readerSplit.scroller.removeEventListener("mousedown", onSurfaceTouchCompatMouse, true),
      () => this.readerSplit.scroller.removeEventListener("mouseup", onSurfaceTouchCompatMouse, true),
      () => this.readerSplit.scroller.removeEventListener("mousedown", onReaderMouseDown, true),
      () => this.readerSplit.scroller.removeEventListener("pointerdown", onReaderTouchDown, true),
      () => this.readerSplit.scroller.removeEventListener("touchend", onReaderTouchEnd, true),
      () => this.readerSplit.scroller.removeEventListener("scroll", onSurfaceScroll),
      () => this.selectBody.removeEventListener("mousemove", onSurfaceTouchCompatMouse, true),
      () => this.selectBody.removeEventListener("mousemove", onSelectHover),
      () => this.selectBody.removeEventListener("mouseleave", onSurfaceLeave),
      () => this.selectBody.removeEventListener("mousedown", onSurfaceTouchCompatMouse, true),
      () => this.selectBody.removeEventListener("mouseup", onSurfaceTouchCompatMouse, true),
      () => this.selectBody.removeEventListener("mousedown", onSelectMouseDown, true),
      () => this.selectBody.removeEventListener("pointerdown", onSelectTouchDown, true),
      () => this.selectBody.removeEventListener("touchend", onSelectTouchEnd, true),
      () => this.selectBody.removeEventListener("scroll", onSurfaceScroll),
      () => window.removeEventListener("mousemove", onWindowMouseMoveCapture, true),
      () => window.removeEventListener("mouseup", onWindowMouseUpCapture, true),
      () => window.removeEventListener("keydown", onModifierKeyDown),
      () => window.removeEventListener("keyup", onModifierKeyUp),
      () => window.removeEventListener("pointermove", onWindowPointerMove, true),
      () => window.removeEventListener("pointerup", onWindowPointerUp, true),
      () => window.removeEventListener("pointercancel", onTouchCancel, true),
      () => window.removeEventListener("blur", onWindowBlur),
      () => document.removeEventListener("visibilitychange", onVisibility),
      () => { this.cancelPendingLinkHoverFrame(); this.hoverLinkCache.invalidate(); },
    );
  }
}
