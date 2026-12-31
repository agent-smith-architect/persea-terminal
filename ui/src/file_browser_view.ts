import { boundedFetch } from "./bounded_fetch";
import {
  applyCustomReviewHighlights,
  atomicBlockAt,
  buildIndexedTextSurface,
  captureSelectionAnchor,
  clearCustomReviewHighlights,
  FileReviewNoteStore,
  formatAnchorLocation,
  formatReviewNotesMarkdown,
  MAX_REVIEW_COMMENT_CHARS,
  MAX_REVIEW_EXACT_CHARS,
  MAX_REVIEW_REPLY_CHARS,
  MAX_REVIEW_SUGGESTION_CHARS,
  resolveAnchorOnSurface,
  REVIEW_STORAGE_KEY,
  type IndexedTextSurface,
  type ResolvedAnchor,
  type ReviewAnchor,
  type ReviewComposerBridge,
  type ReviewNote,
  type ReviewStoreError,
  type SelectionCaptureResult,
} from "./file_review_notes";
import {
  extractRawSourceSpan,
  formatActorDisplay,
  formatAgentHandoffMarkdown,
  formatDiskStateBadge,
  fromWireAnchor,
  HostReviewClient,
  hostThreadToReviewNote,
  newReviewOpId,
  sha256HexBytes,
  sha256HexUtf8,
  toWireAnchor,
  type HostReviewDocument,
  type HostReviewMutateResponse,
  type HostReviewSourceSpan,
  type HostReviewThread,
} from "./file_review_host";
import { renderSafeMarkdown } from "./markdown_render";
import { acquireMathPreviewClient, type SharedMathPreviewHandle } from "./math_preview";
import { acquireMermaidPreviewClient, type SharedMermaidPreviewHandle } from "./mermaid_preview";
import {
  computeChunkHighlightStates,
  detectHighlightLanguage,
  highlightLanguageLabel,
  INITIAL_HIGHLIGHT_STATE,
  renderHighlightedLine,
  toFastSyntaxLanguage,
  type HighlightState,
  type SyntaxLanguage,
} from "./syntax_highlight";
import {
  renderWorkerLineSpans,
  SyntaxWorkerClient,
  type WorkerLineSpan,
} from "./syntax_worker_client";
import { formatStagedAttachmentTTL } from "./composer_attachments";
import { browserClockExpiry, isStagedAttachmentPath } from "./image_staging_client";
import { publishStagedFileMissing, stagedFileName } from "./staged_files";
import { insertDocumentId, insertReferenceAtCaret, type InsertEditor, type InsertEditors } from "./insert_editors";
import { classifyNotesPath, resolveMarkdownLocalHref, restrictedNotesMessage, type NoteTargetActivation } from "./notes_links";
import { decodeEditableText, StagedTextEditor, type EditableText } from "./staged_text_editor";
import { copyTextDeviceLocal } from "./terminal_links_ui";
import { chevronIcon, fileDocIcon, workspaceFolderIcon } from "./workspace_icons";
import "./file_browser.css";

const REALM_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const MAX_HISTORY_ENTRIES = 64;
const MAX_PRETTY_JSON_LINES = 4000;
const MAX_PRETTY_JSON_CHARS = 262_144;
const CODE_CHUNK_LINES = 100;
const MAX_HIGHLIGHT_LINE_CHARS = 16_384;
const MAX_CSV_TABLE_ROWS = 500;
const MAX_CSV_TABLE_COLS = 64;

export type FileRoot = Readonly<{
  label: string;
  path: string;
}>;

export type FileStat = Readonly<{
  root_label: string;
  root_path: string;
  path: string;
  rel_path: string;
  name: string;
  kind: "file" | "dir";
  size: number;
  mod_time?: string;
  sniffed_mime?: string;
  is_binary?: boolean;
  max_inline_bytes?: number;
  max_download_bytes?: number;
  /** Set for an attachment staged by the composer, which is no root's file. */
  staged?: Readonly<{
    expires_at: string;
    /** Largest text that may be edited; absent when the file is never editable. */
    edit_max_bytes?: number;
  }>;
}>;

export type FileListEntry = Readonly<{
  name: string;
  path: string;
  kind: "file" | "dir" | "other";
  size: number;
  mod_time?: string;
}>;

export type FileListPayload = Readonly<{
  root_label: string;
  root_path: string;
  path: string;
  parent_path?: string;
  truncated: boolean;
  entries: readonly FileListEntry[];
}>;

export type FileLocation = Readonly<{
  realm: string;
  path?: string;
  line?: number;
  endLine?: number;
}>;

export type FileBrowserViewOptions = Readonly<{
  realms: readonly string[];
  reviewRealms?: readonly string[];
  /** Realms advertising durable `/api/notes*` Markdown notes support. */
  noteRealms?: readonly string[];
  /** Absolute host root directory containing per-realm Notes directories (`<notesRoot>/<realm>`). */
  notesRoot?: string;
  /** Optional handler invoked when navigation resolves to a Persea Note or Note image asset. */
  onOpenNoteTarget?: (target: NoteTargetActivation) => boolean;
  mode: "page" | "drawer";
  initial?: FileLocation;
  win?: Window;
  fetch?: typeof boundedFetch;
  onLocationChanged?: (loc: FileLocation) => void;
  onToast?: (message: string) => void;
  composerBridge?: ReviewComposerBridge;
  insertEditors?: InsertEditors;
}>;

let viewerStyleSerial = 0;

export type DelimitedTable = Readonly<{
  headers: readonly string[];
  rows: readonly (readonly string[])[];
  truncated: boolean;
  truncatedRows: boolean;
  truncatedCols: boolean;
}>;

type OpenNavOptions = Readonly<{
  historyMode?: "push" | "replace" | "none";
}>;

type ActiveViewMode = "plain" | "rendered" | "table" | "pretty" | "fit" | "actual";

interface RealmTreeState {
  expanded: Set<string>;
  filterCollapsed: Set<string>;
  discoveredChildren: Map<string, Set<string>>;
  entries: Map<string, FileListPayload>;
  loading: Set<string>;
  errors: Map<string, string>;
  aborts: Map<string, AbortController>;
  filterQuery: string;
  selectedPath?: string;
  scrollTop: number;
}

export function buildFileViewerUrl(realm: string, filePath?: string, line?: number, endLine?: number): string {
  const params = new URLSearchParams();
  if (REALM_RE.test(realm)) params.set("realm", realm);
  if (filePath) params.set("path", filePath);
  const qs = params.toString();
  let hash = "";
  if (line && Number.isSafeInteger(line) && line >= 1) {
    hash = endLine && Number.isSafeInteger(endLine) && endLine > line ? `#L${line}-L${endLine}` : `#L${line}`;
  }
  return `/file${qs ? `?${qs}` : ""}${hash}`;
}

export function buildFileRawUrl(
  realm: string,
  filePath: string,
  opts?: Readonly<{ download?: boolean; inlineText?: boolean; inlinePdf?: boolean }>,
): string {
  const params = new URLSearchParams();
  params.set("realm", realm);
  params.set("path", filePath);
  if (opts?.download) params.set("download", "1");
  if (opts?.inlineText) params.set("inline_text", "1");
  if (opts?.inlinePdf) params.set("inline_pdf", "1");
  return `/api/files/raw?${params.toString()}`;
}

export function parseFileLineHash(hash: string | undefined): Readonly<{ start: number; end: number }> | undefined {
  if (!hash) return undefined;
  const cleaned = hash.replace(/^#/, "").trim();
  const match = /^L([1-9]\d{0,6})(?:-L?([1-9]\d{0,6}))?$/i.exec(cleaned);
  if (!match) return undefined;
  const start = Number(match[1]);
  const rawEnd = match[2] ? Number(match[2]) : start;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(rawEnd) || start < 1) return undefined;
  return Object.freeze({ start, end: Math.max(start, rawEnd) });
}

export function parsePathJumpInput(
  rawInput: string,
): Readonly<{ path: string; line?: number; endLine?: number }> | undefined {
  const trimmed = rawInput.trim();
  if (!trimmed) return undefined;
  // Only strip a trailing `#...` fragment when it is a recognized `#Lstart[-Lend]`
  // line anchor so literal filenames containing `#` (e.g. `/repo/report#final.csv`)
  // remain intact.
  const hashIdx = trimmed.lastIndexOf("#");
  if (hashIdx > 0) {
    const lineRange = parseFileLineHash(trimmed.slice(hashIdx));
    const basePath = trimmed.slice(0, hashIdx).trim();
    if (lineRange && basePath) {
      return Object.freeze({
        path: basePath,
        line: lineRange.start,
        endLine: lineRange.end,
      });
    }
  }
  const colonMatch = /^(.*?):([1-9]\d{0,6})(?:(?::[1-9]\d{0,5})|(?:-([1-9]\d{0,6})))?$/.exec(trimmed);
  if (colonMatch && colonMatch[1]!.trim()) {
    const start = Number(colonMatch[2]);
    const end = colonMatch[3] ? Math.max(start, Number(colonMatch[3])) : start;
    if (Number.isSafeInteger(start) && Number.isSafeInteger(end)) {
      return Object.freeze({ path: colonMatch[1]!.trim(), line: start, endLine: end });
    }
  }
  return Object.freeze({ path: trimmed });
}

export function resolveRelativeFilePath(
  currentFilePath: string,
  rawHref: string,
): Readonly<{ path: string; line?: number; endLine?: number }> | undefined {
  const resolved = resolveMarkdownLocalHref(currentFilePath, rawHref);
  if (!resolved) return undefined;
  return Object.freeze({
    path: resolved.path,
    ...(resolved.line !== undefined ? { line: resolved.line, endLine: resolved.endLine ?? resolved.line } : {}),
  });
}

export function computeParentWithinRoot(rootPath: string, currentPath: string): string | undefined {
  const cleanRoot = rootPath.replace(/\/+$/, "") || "/";
  const cleanCur = currentPath.replace(/\/+$/, "") || "/";
  if (cleanCur === cleanRoot) return undefined;
  const prefix = cleanRoot === "/" ? "/" : `${cleanRoot}/`;
  if (!cleanCur.startsWith(prefix)) return undefined;
  const slash = cleanCur.lastIndexOf("/");
  if (slash < 0) return undefined;
  const parent = slash === 0 ? "/" : cleanCur.slice(0, slash);
  if (parent === cleanRoot || parent.startsWith(prefix)) return parent;
  return cleanRoot;
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KiB", "MiB", "GiB"];
  let value = bytes / 1024;
  let unit = units[0]!;
  for (let i = 1; i < units.length && value >= 1024; i++) {
    value /= 1024;
    unit = units[i]!;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${unit}`;
}

export function isMarkdownFilename(name: string): boolean {
  return /\.(?:md|markdown|mdown|mkd)$/i.test(name);
}

export function isCsvOrTsvFilename(name: string): "csv" | "tsv" | undefined {
  if (/\.csv$/i.test(name)) return "csv";
  if (/\.tsv$/i.test(name)) return "tsv";
  return undefined;
}

export function isJsonFilename(name: string): boolean {
  return /\.json$/i.test(name);
}

/**
 * Token-preserving JSON pretty-printer with strict output row & character
 * budgets. Validates syntax via `JSON.parse`, then formats whitespace around
 * the raw source tokens so 64-bit integer literals, key order, and duplicate
 * keys are preserved byte-for-byte, and falls back (`undefined`) if output
 * would exceed DOM rendering budgets.
 */
export function formatJsonPreservingTokens(
  text: string,
  maxLines = MAX_PRETTY_JSON_LINES,
  maxChars = MAX_PRETTY_JSON_CHARS,
): string | undefined {
  if (!text || text.length > maxChars) return undefined;
  try {
    JSON.parse(text);
  } catch {
    return undefined;
  }
  const out: string[] = [];
  let outLen = 0;
  let lineCount = 1;
  let depth = 0;
  let i = 0;
  const n = text.length;

  const push = (chunk: string): boolean => {
    outLen += chunk.length;
    if (outLen > maxChars) return false;
    out.push(chunk);
    return true;
  };
  const pushNewline = (): boolean => {
    lineCount++;
    if (lineCount > maxLines) return false;
    return push(`\n${"  ".repeat(depth)}`);
  };
  const skipWs = (pos: number): number => {
    while (pos < n) {
      const c = text[pos]!;
      if (c === " " || c === "\t" || c === "\r" || c === "\n") pos++;
      else break;
    }
    return pos;
  };

  while (i < n) {
    i = skipWs(i);
    if (i >= n) break;
    const ch = text[i]!;
    if (ch === "\"") {
      let j = i + 1;
      while (j < n) {
        const c = text[j]!;
        if (c === "\\") { j += 2; continue; }
        if (c === "\"") { j++; break; }
        j++;
      }
      if (!push(text.slice(i, j))) return undefined;
      i = j;
      continue;
    }
    if (ch === "{" || ch === "[") {
      const close = ch === "{" ? "}" : "]";
      const next = skipWs(i + 1);
      if (next < n && text[next] === close) {
        if (!push(ch + close)) return undefined;
        i = next + 1;
        continue;
      }
      depth++;
      if (!push(ch) || !pushNewline()) return undefined;
      i++;
      continue;
    }
    if (ch === "}" || ch === "]") {
      depth = Math.max(0, depth - 1);
      if (!pushNewline() || !push(ch)) return undefined;
      i++;
      continue;
    }
    if (ch === ",") {
      if (!push(",") || !pushNewline()) return undefined;
      i++;
      continue;
    }
    if (ch === ":") {
      if (!push(": ")) return undefined;
      i++;
      continue;
    }
    let j = i;
    while (j < n && !/[\s{}\[\],:]/.test(text[j]!)) j++;
    if (!push(text.slice(i, j))) return undefined;
    i = j;
  }
  return out.join("");
}

export function parseDelimitedTable(
  text: string,
  delimiter: "," | "\t",
  maxRows = MAX_CSV_TABLE_ROWS,
): DelimitedTable {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let truncatedRows = false;
  let truncatedCols = false;
  const limitRows = Math.max(1, maxRows) + 1;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === "\"") {
        if (text[i + 1] === "\"") {
          field += "\"";
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === "\"" && field.length === 0) {
      inQuotes = true;
      continue;
    }
    if (ch === delimiter) {
      if (row.length < MAX_CSV_TABLE_COLS) row.push(field);
      else truncatedCols = true;
      field = "";
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      if (row.length < MAX_CSV_TABLE_COLS) row.push(field);
      else truncatedCols = true;
      field = "";
      if (row.length > 1 || row[0] !== "") {
        rows.push(row);
        if (rows.length >= limitRows) {
          truncatedRows = i + 1 < text.length;
          row = [];
          break;
        }
      }
      row = [];
      continue;
    }
    field += ch;
  }

  if (!truncatedRows && (field.length > 0 || row.length > 0)) {
    if (row.length < MAX_CSV_TABLE_COLS) row.push(field);
    else truncatedCols = true;
    if (row.length > 1 || row[0] !== "") rows.push(row);
  }

  if (rows.length === 0) {
    return Object.freeze({
      headers: Object.freeze([]),
      rows: Object.freeze([]),
      truncated: false,
      truncatedRows: false,
      truncatedCols: false,
    });
  }

  let colCount = 0;
  for (const r of rows) {
    if (r.length > colCount) colCount = r.length;
  }
  const pad = (r: string[]): readonly string[] => {
    const copy = r.slice(0, colCount);
    while (copy.length < colCount) copy.push("");
    return Object.freeze(copy);
  };
  const headers = pad(rows[0]!);
  const bodyRows = Object.freeze(rows.slice(1).map(pad));
  return Object.freeze({
    headers,
    rows: bodyRows,
    truncated: truncatedRows || truncatedCols,
    truncatedRows,
    truncatedCols,
  });
}

export function breadcrumbSegments(
  rootLabel: string,
  rootPath: string,
  currentPath: string,
): readonly Readonly<{ label: string; path: string }>[] {
  const cleanRoot = rootPath.replace(/\/+$/, "") || "/";
  const cleanCur = currentPath.replace(/\/+$/, "") || "/";
  const out: Array<Readonly<{ label: string; path: string }>> = [
    Object.freeze({ label: rootLabel, path: cleanRoot }),
  ];
  if (cleanCur === cleanRoot) {
    return Object.freeze(out);
  }
  const prefix = cleanRoot === "/" ? "/" : `${cleanRoot}/`;
  if (!cleanCur.startsWith(prefix)) {
    return Object.freeze(out);
  }
  const rel = cleanCur.slice(prefix.length);
  let acc = cleanRoot === "/" ? "" : cleanRoot;
  for (const part of rel.split("/")) {
    if (!part) continue;
    acc = `${acc}/${part}`;
    out.push(Object.freeze({ label: part, path: acc }));
  }
  return Object.freeze(out);
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
  doc: Document = document,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function formatModTime(iso?: string): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return iso.slice(0, 10);
}

function imageSubtypeLabel(mime: string): string {
  const sub = mime.split("/")[1]?.split(";")[0]?.trim().toLowerCase() ?? "image";
  if (sub === "x-icon" || sub === "vnd.microsoft.icon") return "ICO";
  return sub.toUpperCase();
}

/**
 * Reusable, CSP-clean file preview & lightweight directory browser component.
 * Mounted both by the standalone `/file` page and by the non-disturbing
 * overlay drawer inside Terminal and Workspace views.
 */
export class FileBrowserView {
  readonly element: HTMLDivElement;
  readonly headerActionsSlot: HTMLDivElement;

  private readonly win: Window;
  private readonly doc: Document;
  private readonly fetchImpl: typeof boundedFetch;
  private readonly realms: readonly string[];
  private readonly reviewRealms: readonly string[];
  private readonly viewerId: string;
  private readonly dynamicStyleEl: HTMLStyleElement;
  private readonly backBtn: HTMLButtonElement;
  private readonly fwdBtn: HTMLButtonElement;
  private readonly upBtn: HTMLButtonElement;
  private readonly rootsBtn: HTMLButtonElement;
  private readonly realmSelect?: HTMLSelectElement;
  private readonly realmBadge?: HTMLSpanElement;
  private readonly breadcrumb: HTMLElement;
  private readonly editPathBtn: HTMLButtonElement;
  private readonly pathForm: HTMLFormElement;
  private readonly pathInput: HTMLInputElement;
  private readonly langBadge: HTMLSpanElement;
  private readonly stagedBadge: HTMLSpanElement;
  private readonly editBtn: HTMLButtonElement;
  private readonly textEditor: StagedTextEditor;
  /** The text box the operator went into last: that of the file editor, or one of a review. */
  private engagedInput?: HTMLTextAreaElement;
  readonly insertEditor: InsertEditor = Object.freeze({
    isOpen: () => Boolean(this.engagedInput && this.engagedInput.getClientRects().length > 0),
    target: () => {
      const input = this.engagedInput;
      if (!input) return undefined;
      if (this.textEditor.element.contains(input)) {
        const edit = this.textEditor.insertTarget();
        return edit && Object.freeze({ realm: edit.realm, scope: `file\0${edit.realm}\0${edit.path}\0${edit.id}`, place: "the file" });
      }
      if (input.disabled || input.readOnly) return undefined;
      return Object.freeze({
        realm: this.activeRealm,
        scope: `file-review\0${this.activeRealm}\0${this.activePath}\0${insertDocumentId(input)}`,
        place: "the file review",
      });
    },
    insert: (text: string, beforeFocus?: () => void) => {
      const input = this.engagedInput;
      if (!input) return "target_changed";
      if (this.textEditor.element.contains(input)) return this.textEditor.insertReference(text, beforeFocus);
      // The other boxes say how much they take, but a reply can be typed longer than a save accepts.
      const isReply = input.classList.contains("persea-fb__reply-input");
      return insertReferenceAtCaret(input, text, (next) => !isReply || next.length <= MAX_REVIEW_REPLY_CHARS, beforeFocus);
    },
  });
  private readonly viewToggleBtn: HTMLButtonElement;
  private readonly findBtn: HTMLButtonElement;
  private readonly addNoteBtn: HTMLButtonElement;
  private readonly notesToggleBtn: HTMLButtonElement;
  private readonly copyPathBtn: HTMLButtonElement;
  private readonly copyContentBtn: HTMLButtonElement;
  private readonly downloadLink: HTMLAnchorElement;
  private readonly findBar: HTMLDivElement;
  private readonly findInput: HTMLInputElement;
  private readonly findCount: HTMLSpanElement;
  private readonly findPrevBtn: HTMLButtonElement;
  private readonly findNextBtn: HTMLButtonElement;
  private readonly statusBanner: HTMLDivElement;
  private readonly toastEl: HTMLDivElement;
  private readonly toastNativePopover: boolean;
  private readonly srStatusEl: HTMLDivElement;
  private readonly body: HTMLDivElement;
  private readonly treePanel: HTMLDivElement;
  private readonly treeFilterInput: HTMLInputElement;
  private readonly treeListEl: HTMLUListElement;
  private readonly docStage: HTMLDivElement;
  private readonly docContent: HTMLDivElement;
  private readonly reviewLayer: HTMLDivElement;
  private readonly selPill: HTMLDivElement;
  private readonly inlineMarkers: HTMLDivElement;
  private readonly inlineDock: HTMLDivElement;
  private readonly mobileSelBar: HTMLDivElement;
  private readonly mobileSelMeta: HTMLSpanElement;
  private readonly mobileSelSuggestBtn: HTMLButtonElement;
  private readonly reviewSheet: HTMLDialogElement;
  private readonly syntaxWorker: SyntaxWorkerClient;
  private readonly mermaidHandle: SharedMermaidPreviewHandle;
  private readonly mathHandle: SharedMathPreviewHandle;
  private readonly hostReviewClient: HostReviewClient;
  private readonly reviewTray: HTMLElement;
  private readonly reviewTrayTitle: HTMLSpanElement;
  private readonly reviewModeBadge: HTMLSpanElement;
  private readonly reviewRefreshBtn: HTMLButtonElement;
  private readonly reviewFilterBar: HTMLDivElement;
  private readonly reviewImportBar: HTMLDivElement;
  private readonly reviewClearBtn: HTMLButtonElement;
  private readonly reviewList: HTMLDivElement;
  private readonly reviewFooter: HTMLDivElement;
  private readonly reviewTargetSelect: HTMLSelectElement;
  private readonly reviewInsertBtn: HTMLButtonElement;
  private readonly reviewCopyBtn: HTMLButtonElement;
  private readonly reviewCriticBtn: HTMLButtonElement;
  private readonly reviewClearAfterInput: HTMLInputElement;
  private readonly reviewStore: FileReviewNoteStore;

  private activeRealm: string;
  private activePath = "";
  private activeParentPath?: string;
  private activeLine?: number;
  private activeEndLine?: number;
  private gutterAnchorLine?: number;
  private activePreviewText?: string;
  private activePrettyJsonText?: string;
  private activeTextTruncated = false;
  private activeTruncationBanner = "";
  private lineNoticeBannerActive = false;
  private activeStaged?: FileStat["staged"];
  private activeEditable?: EditableText;
  private activeFileKind: "none" | "dir" | "text" | "markdown" | "csv" | "tsv" | "json" | "image" | "pdf" | "binary" = "none";
  private activeFileName = "";
  private activeHighlightLang?: string;
  private activeViewMode: ActiveViewMode = "plain";
  private activeImageEl?: HTMLImageElement;
  private activeImageWrapEl?: HTMLDivElement;
  private activePdfState?: Readonly<{ realm: string; stat: FileStat; totalBytes: number; coarseMobile: boolean }>;
  private activeCodeLines: string[] = [];
  private activeCodeRowEls: HTMLElement[] = [];
  private activeCodeContentEls: HTMLElement[] = [];
  private activeCodeChunkEls: HTMLElement[] = [];
  private chunkFastPainted = new Set<number>();
  private chunkWorkerPainted = new Set<number>();
  private visibleCodeChunks = new Set<number>();
  private fastChunkStates: readonly HighlightState[] = [];
  private activeFastLang?: SyntaxLanguage;
  private activeWorkerTokens?: readonly (readonly WorkerLineSpan[] | null)[];
  private deferredSelectionRows = new Set<number>();
  private chunkObserver?: IntersectionObserver;
  private highlightGen = 0;
  private highlightAbort?: AbortController;
  private reviewRefreshRafId?: number;
  private toastSeq = 0;
  private toastTimer?: ReturnType<typeof setTimeout>;
  private readonly copyTimers = new Map<HTMLButtonElement, ReturnType<typeof setTimeout>>();
  private indexedSurface?: IndexedTextSurface;
  private activeFileSha256?: string;
  private activeFileBomBytes = 0;
  private hostLatestDiskSha256?: string;
  private hostReviewEnabled = false;
  private hostReviewUnavailable = false;
  private hostReviewDoc?: HostReviewDocument;
  private hostReviewReadToken = 0;
  private hostReviewMdPath?: string;
  private hostReviewMd?: string;
  private reviewFilter: "open" | "resolved" | "all" = "open";
  private reviewMutating = false;
  private inlineDockToken = 0;
  private readonly trayReplyDrafts = new Map<string, { text: string; opId: string; fp: string }>();
  private activeReviewNotes: readonly ReviewNote[] = [];
  private resolvedReviewAnchors = new Map<string, ResolvedAnchor>();
  private activeReviewNoteId?: string;
  private reviewTrayOpen = false;
  private inlineDockMode: "none" | "compose" | "thread" = "none";
  private inlineDockHost: "inline" | "sheet" = "inline";
  private inlineDockTopPx = 0;
  private inlineDockThreadId?: string;
  private selPillPos?: Readonly<{ top: number; left: number }>;
  private selPillCapture?: SelectionCaptureResult;
  private mobileActionTarget?: Readonly<{
    source: "selection" | "line";
    anchor: ReviewAnchor;
    rawLineCharStart?: number;
    hasReplaceable: boolean;
    label: string;
    topPx: number;
  }>;
  private mobileBarPressing = false;
  private addNoteBtnPressing = false;
  private mobileBarPressTarget?: FileBrowserView["mobileActionTarget"];
  private composerHasUnsavedText?: () => boolean;
  private composerShowAlert?: (msg: string) => void;
  private composerShowLeavePrompt?: (proceed: () => void) => void;
  private composerClearLeavePrompt?: (restoreFocus?: boolean) => boolean;
  private composerDiscardActionLabel = "Cancel";
  private vvRect?: Readonly<{ top: number; left: number; width: number; height: number; kbInset: number }>;
  private vvFocusTimer?: ReturnType<typeof setTimeout>;
  private inlineMarkerTops = new Map<string, number>();
  private pendingPointerSelection?: SelectionCaptureResult;
  private selectedComposerTargetId?: string;
  private hasBodySelection = false;
  private findOpen = false;
  private dirFilterInput?: HTMLInputElement;
  private findMatches: number[] = [];
  private findMatchCursor = -1;
  private pathEditing = false;

  private history: FileLocation[] = [];
  private historyIdx = -1;
  private rootsCache = new Map<string, readonly FileRoot[]>();
  private treeStates = new Map<string, RealmTreeState>();
  private treeRenderedRealm = "";
  private treeScrollEpoch = 0;
  private pendingTreeFocusRestore = false;
  private treeRenderRafId?: number;
  private treeRenderPendingRealm?: string;
  private requestSeq = 0;
  private abortController?: AbortController;
  private readonly cleanup: Array<() => void> = [];
  private disposed = false;

  constructor(private readonly options: FileBrowserViewOptions) {
    this.win = options.win ?? window;
    this.doc = this.win.document;
    this.fetchImpl = options.fetch ?? boundedFetch;
    this.realms = options.realms.filter((r) => REALM_RE.test(r));
    this.reviewRealms = (options.reviewRealms ?? []).filter((r) => REALM_RE.test(r));
    this.viewerId = `fb${++viewerStyleSerial}`;
    this.reviewStore = new FileReviewNoteStore(safeBrowserStorage(this.win));
    this.hostReviewClient = new HostReviewClient(this.fetchImpl, this.win);
    this.activeRealm = options.initial?.realm && this.realms.includes(options.initial.realm)
      ? options.initial.realm
      : (this.realms[0] ?? "");

    const dynamicStyleEl = this.doc.createElement("style");
    const pageNonce = this.doc.querySelector<HTMLMetaElement>('meta[name="persea-style-nonce"]')?.content?.trim() ?? "";
    if (/^[A-Za-z0-9+/=_-]{16,64}$/.test(pageNonce)) {
      dynamicStyleEl.setAttribute("nonce", pageNonce);
    }
    this.doc.head?.append(dynamicStyleEl);
    this.dynamicStyleEl = dynamicStyleEl;

    const rootEl = el("div", `persea-fb persea-fb--${options.mode}`, undefined, this.doc);
    rootEl.dataset.fbId = this.viewerId;

    // Top bar: Back/Forward/Up + realm picker + Roots + custom drawer slot
    const topBar = el("header", "persea-fb__top", undefined, this.doc);
    const leftGroup = el("div", "persea-fb__left", undefined, this.doc);
    if (options.mode === "page") {
      const home = el("a", "persea-fb__home", "\u2190 Dashboard", this.doc);
      home.href = "/";
      leftGroup.append(home);
    }

    const rootsBtn = el("button", "persea-fb__btn persea-fb__roots-btn", "Files", this.doc);
    rootsBtn.type = "button";
    rootsBtn.title = "Show file tree";
    rootsBtn.addEventListener("click", () => {
      if (!this.activeRealm) return;
      if (this.doc.activeElement === rootsBtn) {
        this.pendingTreeFocusRestore = true;
      }
      // When deep-linked straight to a file before the tree was ever expanded,
      // expand directly to the file's parent folder so the user lands in context.
      if (
        this.activeFileKind !== "dir"
        && this.activeParentPath
        && this.getTreeState(this.activeRealm).expanded.size === 0
      ) {
        void this.open({ realm: this.activeRealm, path: this.activeParentPath });
        return;
      }
      void this.open({ realm: this.activeRealm });
    });
    leftGroup.append(rootsBtn);

    const navGroup = el("div", "persea-fb__nav-group", undefined, this.doc);
    navGroup.setAttribute("role", "group");
    navGroup.setAttribute("aria-label", "Navigation");

    const backBtn = el("button", "persea-fb__btn persea-fb__nav-btn persea-fb__nav-back", "\u2190", this.doc);
    backBtn.type = "button";
    backBtn.disabled = true;
    backBtn.title = "Back";
    backBtn.setAttribute("aria-label", "Back");
    backBtn.addEventListener("click", () => this.goBack());

    const fwdBtn = el("button", "persea-fb__btn persea-fb__nav-btn persea-fb__nav-fwd", "\u2192", this.doc);
    fwdBtn.type = "button";
    fwdBtn.disabled = true;
    fwdBtn.title = "Forward";
    fwdBtn.setAttribute("aria-label", "Forward");
    fwdBtn.addEventListener("click", () => this.goForward());

    const upBtn = el("button", "persea-fb__btn persea-fb__nav-btn persea-fb__nav-up", "\u2191", this.doc);
    upBtn.type = "button";
    upBtn.disabled = true;
    upBtn.title = "Parent directory";
    upBtn.setAttribute("aria-label", "Parent directory");
    upBtn.addEventListener("click", () => this.goUp());

    navGroup.append(backBtn, fwdBtn, upBtn);
    leftGroup.append(navGroup);

    if (this.realms.length > 1) {
      const select = this.doc.createElement("select");
      select.className = "persea-fb__realm-select";
      select.setAttribute("aria-label", "File browser realm");
      for (const r of this.realms) {
        const opt = this.doc.createElement("option");
        opt.value = r;
        opt.textContent = r;
        select.append(opt);
      }
      select.value = this.activeRealm;
      select.addEventListener("change", () => {
        void this.open({ realm: select.value });
      });
      this.realmSelect = select;
      leftGroup.append(select);
    } else if (this.activeRealm) {
      const badge = el("span", "persea-fb__realm-badge", this.activeRealm, this.doc);
      this.realmBadge = badge;
      leftGroup.append(badge);
    }

    const headerActionsSlot = el("div", "persea-fb__slot", undefined, this.doc);
    topBar.append(leftGroup, headerActionsSlot);

    // Secondary path & actions bar
    const subBar = el("div", "persea-fb__sub", undefined, this.doc);
    const pathZone = el("div", "persea-fb__path-zone", undefined, this.doc);
    const breadcrumb = el("nav", "persea-fb__crumbs", undefined, this.doc);
    breadcrumb.setAttribute("aria-label", "Breadcrumbs");

    const editPathBtn = el("button", "persea-fb__btn persea-fb__edit-path-btn", "\u270e", this.doc);
    editPathBtn.type = "button";
    editPathBtn.title = "Jump to path";
    editPathBtn.setAttribute("aria-label", "Edit path");
    editPathBtn.addEventListener("click", () => this.beginPathEdit());

    const pathForm = el("form", "persea-fb__path-form", undefined, this.doc);
    pathForm.hidden = true;
    const pathInput = this.doc.createElement("input");
    pathInput.type = "text";
    pathInput.className = "persea-fb__path-input";
    pathInput.placeholder = "/path/to/file[:line]";
    pathInput.spellcheck = false;
    pathInput.autocomplete = "off";
    pathInput.setAttribute("aria-label", "Go to file or directory path");
    pathForm.append(pathInput);
    pathForm.addEventListener("submit", (event) => {
      event.preventDefault();
      const parsed = parsePathJumpInput(pathInput.value);
      this.endPathEdit();
      if (parsed && this.activeRealm) {
        void this.open({
          realm: this.activeRealm,
          path: parsed.path,
          ...(parsed.line ? { line: parsed.line } : {}),
          ...(parsed.endLine ? { endLine: parsed.endLine } : {}),
        });
      }
    });
    pathInput.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        this.endPathEdit();
        editPathBtn.focus({ preventScroll: true });
      }
    });
    pathInput.addEventListener("blur", () => {
      if (this.pathEditing) this.endPathEdit();
    });

    pathZone.append(breadcrumb, editPathBtn, pathForm);

    const fileActions = el("div", "persea-fb__actions", undefined, this.doc);

    const langBadge = el("span", "persea-fb__lang-badge", undefined, this.doc);
    langBadge.hidden = true;

    const stagedBadge = el("span", "persea-fb__staged-badge", undefined, this.doc);
    stagedBadge.hidden = true;
    stagedBadge.title = "Attached files are temporary. Ask for a copy elsewhere to keep one.";

    const editBtn = el("button", "persea-fb__btn persea-fb__edit-btn", "Edit", this.doc);
    editBtn.type = "button";
    editBtn.hidden = true;
    editBtn.addEventListener("click", () => this.beginTextEdit());

    const textEditor = new StagedTextEditor({
      win: this.win,
      ...(options.fetch ? { fetch: options.fetch } : {}),
      formatSize: formatByteSize,
      announce: (message) => this.announceStatus(message),
      notify: (message) => this.notify(message),
      hostHasFocus: () => rootEl.contains(this.doc.activeElement),
      focusHost: () => this.body.focus({ preventScroll: true }),
      onFinish: () => {
        delete rootEl.dataset.editing;
        this.body.hidden = false;
        options.insertEditors?.release(this.insertEditor);
      },
      onInsertTargetChange: () => options.insertEditors?.notifyChanged(),
      reload: (file) => { void this.open({ realm: file.realm, path: file.path }, { historyMode: "none" }); },
    });

    const viewToggleBtn = el("button", "persea-fb__btn persea-fb__view-toggle", "Raw", this.doc);
    viewToggleBtn.type = "button";
    viewToggleBtn.hidden = true;
    viewToggleBtn.addEventListener("click", () => this.toggleViewMode());

    const findBtn = el("button", "persea-fb__btn persea-fb__find-btn", "Find", this.doc);
    findBtn.type = "button";
    findBtn.hidden = true;
    findBtn.title = "Find in file (Ctrl/Cmd+F)";
    findBtn.setAttribute("aria-pressed", "false");
    findBtn.addEventListener("click", () => {
      if (this.findOpen) this.closeFindBar();
      else this.openFindBar();
    });

    const addNoteBtn = el("button", "persea-fb__btn persea-fb__note-add-btn", "Comment", this.doc);
    addNoteBtn.type = "button";
    addNoteBtn.hidden = true;
    addNoteBtn.title = "Add comment (Alt+Shift+N)";
    addNoteBtn.addEventListener("pointerdown", (event) => {
      this.addNoteBtnPressing = true;
      const captured = this.captureLiveBodySelection();
      this.pendingPointerSelection = captured;
      // Preserve selection visually on click so clicking + Note does not wipe
      // the live browser range before the click handler opens the composer.
      if (captured) event.preventDefault();
    });
    const releaseAddNotePress = () => {
      if (!this.addNoteBtnPressing) return;
      setTimeout(() => {
        this.addNoteBtnPressing = false;
        if (!this.disposed && !this.addNoteBtn.hidden) {
          this.syncSelectionNoteAffordance();
        }
      }, 0);
    };
    addNoteBtn.addEventListener("pointerup", releaseAddNotePress);
    addNoteBtn.addEventListener("pointercancel", releaseAddNotePress);
    addNoteBtn.addEventListener("click", () => {
      this.addNoteBtnPressing = false;
      const snapped = this.pendingPointerSelection;
      this.pendingPointerSelection = undefined;
      this.openNoteComposerFromCapture(snapped ?? this.captureLiveBodySelection());
    });

    const notesToggleBtn = el("button", "persea-fb__btn persea-fb__notes-toggle-btn", "Comments", this.doc);
    notesToggleBtn.type = "button";
    notesToggleBtn.hidden = true;
    notesToggleBtn.title = "Toggle comments tray";
    notesToggleBtn.setAttribute("aria-expanded", "false");
    notesToggleBtn.addEventListener("click", () => {
      this.setReviewTrayOpen(!this.reviewTrayOpen);
    });

    const makeCopyBtn = (idleLabel: string, doneLabel = "\u2713 Copied"): HTMLButtonElement => {
      const btn = el("button", "persea-fb__btn persea-fb__copy-btn", undefined, this.doc);
      btn.type = "button";
      btn.setAttribute("aria-label", idleLabel);
      const idle = el("span", "persea-fb__copy-slot persea-fb__copy-idle", idleLabel, this.doc);
      const done = el("span", "persea-fb__copy-slot persea-fb__copy-done", doneLabel, this.doc);
      done.setAttribute("aria-hidden", "true");
      btn.append(idle, done);
      return btn;
    };

    const copyPathBtn = makeCopyBtn("Copy path");
    copyPathBtn.disabled = true;
    copyPathBtn.addEventListener("click", () => {
      if (!this.activePath) return;
      void copyTextDeviceLocal(this.activePath).then((ok) => {
        if (this.disposed) return;
        if (ok) {
          this.flashCopyButton(copyPathBtn, "Path copied to this device");
        } else {
          this.notify("Copy unavailable");
        }
      });
    });

    const copyContentBtn = makeCopyBtn("Copy contents");
    copyContentBtn.hidden = true;
    copyContentBtn.addEventListener("click", () => {
      if (this.activeTextTruncated || this.activePreviewText === undefined) return;
      void copyTextDeviceLocal(this.activePreviewText).then((ok) => {
        if (this.disposed) return;
        if (ok) {
          this.flashCopyButton(copyContentBtn, "File contents copied");
        } else {
          this.notify("Copy unavailable");
        }
      });
    });

    const downloadLink = el("a", "persea-fb__btn persea-fb__download", "Download", this.doc);
    downloadLink.hidden = true;
    downloadLink.setAttribute("download", "");

    fileActions.append(textEditor.actions, langBadge, stagedBadge, editBtn, viewToggleBtn, findBtn, addNoteBtn, notesToggleBtn, copyPathBtn, copyContentBtn, downloadLink);
    subBar.append(pathZone, fileActions);

    // In-file Find bar (hidden until activated)
    const findBar = el("div", "persea-fb__findbar", undefined, this.doc);
    findBar.hidden = true;
    const findInput = this.doc.createElement("input");
    findInput.type = "search";
    findInput.className = "persea-fb__find-input";
    findInput.placeholder = "Find in file\u2026";
    findInput.setAttribute("aria-label", "Find in file");
    const findCount = el("span", "persea-fb__find-count", "", this.doc);
    findCount.setAttribute("aria-live", "polite");
    const findPrevBtn = el("button", "persea-fb__btn persea-fb__find-prev", "\u2191", this.doc);
    findPrevBtn.type = "button";
    findPrevBtn.title = "Previous match";
    findPrevBtn.setAttribute("aria-label", "Previous match");
    findPrevBtn.addEventListener("click", () => this.stepFindMatch(-1));
    const findNextBtn = el("button", "persea-fb__btn persea-fb__find-next", "\u2193", this.doc);
    findNextBtn.type = "button";
    findNextBtn.title = "Next match";
    findNextBtn.setAttribute("aria-label", "Next match");
    findNextBtn.addEventListener("click", () => this.stepFindMatch(1));
    const findCloseBtn = el("button", "persea-fb__btn persea-fb__find-close", "\u00d7", this.doc);
    findCloseBtn.type = "button";
    findCloseBtn.title = "Close find";
    findCloseBtn.setAttribute("aria-label", "Close find");
    findCloseBtn.addEventListener("click", () => this.closeFindBar());

    findInput.addEventListener("input", () => this.applyFindQuery(findInput.value));
    findInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        this.stepFindMatch(event.shiftKey ? -1 : 1);
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        this.closeFindBar();
        this.body.focus({ preventScroll: true });
      }
    });
    findBar.append(findInput, findCount, findPrevBtn, findNextBtn, findCloseBtn);

    const statusBanner = el("div", "persea-fb__banner", undefined, this.doc);
    statusBanner.hidden = true;

    const toastEl = el("div", "persea-fb__toast", undefined, this.doc);
    toastEl.setAttribute("role", "status");
    toastEl.setAttribute("aria-live", "polite");
    toastEl.setAttribute("aria-atomic", "true");
    const toastNativePopover = typeof (toastEl as HTMLElement & { showPopover?: () => void }).showPopover === "function";
    if (toastNativePopover) {
      toastEl.setAttribute("popover", "manual");
    } else {
      toastEl.hidden = true;
    }

    const srStatusEl = el("div", "persea-fb__sr-status", "", this.doc);
    srStatusEl.setAttribute("role", "status");
    srStatusEl.setAttribute("aria-live", "polite");
    srStatusEl.setAttribute("aria-atomic", "true");

    const body = el("div", "persea-fb__body", undefined, this.doc);
    body.tabIndex = 0;

    // Persistent lightweight expandable file explorer tree (hidden, never destroyed, during file preview).
    const treePanel = el("div", "persea-fb__tree-panel", undefined, this.doc);
    treePanel.hidden = true;
    const treeBar = el("div", "persea-fb__tree-bar", undefined, this.doc);
    const treeFilterInput = this.doc.createElement("input");
    treeFilterInput.type = "search";
    treeFilterInput.className = "persea-fb__filter";
    treeFilterInput.placeholder = "Filter files\u2026";
    treeFilterInput.setAttribute("aria-label", "Filter directory entries");
    treeFilterInput.addEventListener("input", () => {
      if (!this.activeRealm) return;
      const realm = this.activeRealm;
      const st = this.getTreeState(realm);
      st.filterQuery = treeFilterInput.value;
      st.filterCollapsed.clear();
      this.renderTree(realm);
      if (st.filterQuery.trim() === "") {
        for (const dirPath of st.expanded) {
          if (!st.entries.has(dirPath) && !st.loading.has(dirPath) && !st.errors.has(dirPath)) {
            void this.loadTreeDir(realm, dirPath);
          }
        }
      }
    });
    treeFilterInput.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (treeFilterInput.value) {
          treeFilterInput.value = "";
          if (this.activeRealm) {
            const realm = this.activeRealm;
            const st = this.getTreeState(realm);
            st.filterQuery = "";
            st.filterCollapsed.clear();
            this.renderTree(realm);
            for (const dirPath of st.expanded) {
              if (!st.entries.has(dirPath) && !st.loading.has(dirPath) && !st.errors.has(dirPath)) {
                void this.loadTreeDir(realm, dirPath);
              }
            }
          }
        } else {
          this.body.focus({ preventScroll: true });
        }
      }
    });
    const treeRefreshBtn = el("button", "persea-fb__btn persea-fb__tree-refresh", "\u21bb", this.doc);
    treeRefreshBtn.type = "button";
    treeRefreshBtn.title = "Refresh expanded folders";
    treeRefreshBtn.setAttribute("aria-label", "Refresh expanded folders");
    treeRefreshBtn.addEventListener("click", () => {
      if (this.activeRealm) void this.refreshTree(this.activeRealm);
    });
    treeBar.append(treeFilterInput, treeRefreshBtn);
    const treeListEl = this.doc.createElement("ul");
    treeListEl.className = "persea-fb__tree";
    treeListEl.setAttribute("role", "tree");
    treeListEl.setAttribute("aria-label", "Files");
    treeListEl.addEventListener("keydown", (event) => this.handleTreeKeyDown(event));
    treePanel.append(treeBar, treeListEl);

    // Pure document surface + sibling review interaction layer (never mutates text nodes).
    const docStage = el("div", "persea-fb__doc-stage", undefined, this.doc);
    const docContent = el("div", "persea-fb__doc-content", undefined, this.doc);
    const reviewLayer = el("div", "persea-fb__review-layer", undefined, this.doc);

    const selPill = el("div", "persea-fb__sel-pill", undefined, this.doc);
    selPill.hidden = true;
    selPill.setAttribute("role", "toolbar");
    selPill.setAttribute("aria-label", "Review selection actions");
    const selCommentBtn = el("button", "persea-fb__sel-pill-btn persea-fb__sel-pill-comment", "Comment", this.doc);
    selCommentBtn.type = "button";
    const selSuggestBtn = el("button", "persea-fb__sel-pill-btn persea-fb__sel-pill-suggest", "Suggest edit", this.doc);
    selSuggestBtn.type = "button";
    const preserveSelPointerDown = (event: PointerEvent) => {
      event.preventDefault();
      event.stopPropagation();
    };
    selCommentBtn.addEventListener("pointerdown", preserveSelPointerDown);
    selSuggestBtn.addEventListener("pointerdown", preserveSelPointerDown);
    selCommentBtn.addEventListener("click", () => {
      const cap = this.selPillCapture ?? this.captureLiveBodySelection();
      const top = this.selPillPos ? this.selPillPos.top + 38 : 32;
      this.hideSelectionPill();
      if (cap) {
        this.openReviewComposer({
          anchor: cap.anchor,
          startWithSuggestion: false,
          anchorTopPx: top,
          rawLineCharStart: cap.rawLineCharStart,
        });
      }
    });
    selSuggestBtn.addEventListener("click", () => {
      const cap = this.selPillCapture ?? this.captureLiveBodySelection();
      const top = this.selPillPos ? this.selPillPos.top + 38 : 32;
      this.hideSelectionPill();
      if (cap) {
        this.openReviewComposer({
          anchor: cap.anchor,
          startWithSuggestion: true,
          anchorTopPx: top,
          rawLineCharStart: cap.rawLineCharStart,
        });
      }
    });
    selPill.append(selCommentBtn, selSuggestBtn);

    const inlineMarkers = el("div", "persea-fb__inline-markers", undefined, this.doc);
    const inlineDock = el("div", "persea-fb__inline-dock", undefined, this.doc);
    inlineDock.hidden = true;
    reviewLayer.append(selPill, inlineMarkers, inlineDock);
    docStage.append(docContent, reviewLayer);
    body.append(treePanel, docStage);

    // Mobile/touch floating bottom action bar (appears cleanly at bottom of visualViewport
    // without colliding with iOS Safari's native Copy/Look Up selection menu).
    const mobileSelBar = el("div", "persea-fb__mobile-sel-bar", undefined, this.doc);
    mobileSelBar.hidden = true;
    mobileSelBar.setAttribute("role", "toolbar");
    mobileSelBar.setAttribute("aria-label", "Selection review actions");
    const mobileSelMeta = el("span", "persea-fb__mobile-sel-meta", "", this.doc);
    const mobileSelBtns = el("div", "persea-fb__mobile-sel-actions", undefined, this.doc);
    const mobileSelCommentBtn = el("button", "persea-fb__btn persea-fb__mobile-sel-comment", "Comment", this.doc);
    mobileSelCommentBtn.type = "button";
    const mobileSelSuggestBtn = el("button", "persea-fb__btn persea-fb__btn--primary persea-fb__mobile-sel-suggest", "Suggest edit", this.doc);
    mobileSelSuggestBtn.type = "button";
    const mobileSelDismissBtn = el("button", "persea-fb__btn persea-fb__mobile-sel-dismiss", "\u00d7", this.doc);
    mobileSelDismissBtn.type = "button";
    mobileSelDismissBtn.setAttribute("aria-label", "Dismiss selection actions");
    const captureBeforeMobileAction = (event: PointerEvent) => {
      event.preventDefault();
      event.stopPropagation();
      this.mobileBarPressing = true;
      const liveCap = this.captureLiveBodySelection();
      if (liveCap && !liveCap.oversizedSelection) {
        this.mobileActionTarget = this.buildMobileSelectionTarget(liveCap);
      }
      this.mobileBarPressTarget = this.mobileActionTarget;
    };
    const releaseMobileBarPress = () => {
      if (!this.mobileBarPressing) return;
      setTimeout(() => {
        this.mobileBarPressing = false;
        this.mobileBarPressTarget = undefined;
      }, 0);
    };
    mobileSelCommentBtn.addEventListener("pointerdown", captureBeforeMobileAction);
    mobileSelSuggestBtn.addEventListener("pointerdown", captureBeforeMobileAction);
    mobileSelBar.addEventListener("pointerup", releaseMobileBarPress);
    mobileSelBar.addEventListener("pointercancel", releaseMobileBarPress);
    mobileSelCommentBtn.addEventListener("click", () => {
      const target = this.mobileBarPressTarget ?? this.mobileActionTarget;
      this.mobileBarPressing = false;
      this.mobileBarPressTarget = undefined;
      this.hideMobileSelectionBar();
      if (target) {
        this.openReviewComposer({
          anchor: target.anchor,
          startWithSuggestion: false,
          anchorTopPx: target.topPx,
          rawLineCharStart: target.rawLineCharStart,
        });
      }
    });
    mobileSelSuggestBtn.addEventListener("click", () => {
      const target = this.mobileBarPressTarget ?? this.mobileActionTarget;
      this.mobileBarPressing = false;
      this.mobileBarPressTarget = undefined;
      this.hideMobileSelectionBar();
      if (target) {
        this.openReviewComposer({
          anchor: target.anchor,
          startWithSuggestion: true,
          anchorTopPx: target.topPx,
          rawLineCharStart: target.rawLineCharStart,
        });
      }
    });
    mobileSelDismissBtn.addEventListener("click", () => {
      this.hideMobileSelectionBar();
    });
    mobileSelBtns.append(mobileSelCommentBtn, mobileSelSuggestBtn, mobileSelDismissBtn);
    mobileSelBar.append(mobileSelMeta, mobileSelBtns);

    // VisualViewport-pinned top-layer <dialog> for mobile composing, editing, and thread replies
    // (guarantees inputs and Save stay strictly above the iPhone/Android software keyboard).
    const reviewSheet = this.doc.createElement("dialog");
    reviewSheet.className = "persea-fb__review-sheet";
    reviewSheet.setAttribute("aria-label", "File review");
    let sheetPressedOutside = false;
    const isOutsideSheetPanel = (ev: PointerEvent): boolean => {
      const panel = reviewSheet.firstElementChild;
      if (!panel) return false;
      const r = panel.getBoundingClientRect();
      return ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom;
    };
    reviewSheet.addEventListener("pointerdown", (ev) => {
      sheetPressedOutside = isOutsideSheetPanel(ev);
    });
    reviewSheet.addEventListener("pointerup", (ev) => {
      if (sheetPressedOutside && isOutsideSheetPanel(ev)) {
        this.requestDismissInlineDock();
      }
      sheetPressedOutside = false;
    });
    reviewSheet.addEventListener("cancel", (ev) => {
      ev.preventDefault();
      this.requestDismissInlineDock();
    });
    reviewSheet.addEventListener("close", () => {
      if (this.inlineDockHost === "sheet" && this.inlineDockMode !== "none") {
        this.inlineDockToken += 1;
        this.inlineDockMode = "none";
        this.inlineDockThreadId = undefined;
        this.composerHasUnsavedText = undefined;
        this.composerShowAlert = undefined;
        this.composerShowLeavePrompt = undefined;
        this.composerClearLeavePrompt = undefined;
        this.composerDiscardActionLabel = "Cancel";
        reviewSheet.replaceChildren();
        this.syncDynamicOverlayCSS();
      }
    });

    // Collapsible Review Threads Overview & Batch Handoff Drawer (zero footprint when hidden)
    const reviewTray = el("section", "persea-fb__review-tray", undefined, this.doc);
    reviewTray.hidden = true;
    reviewTray.setAttribute("aria-label", "Comments");

    const reviewHead = el("div", "persea-fb__review-head", undefined, this.doc);
    const reviewHeadLeft = el("div", "persea-fb__review-head-left", undefined, this.doc);
    const reviewTrayTitle = el("span", "persea-fb__review-title", "Comments", this.doc);
    const reviewModeBadge = el("span", "persea-fb__review-mode-badge", "Local only", this.doc);
    reviewHeadLeft.append(reviewTrayTitle, reviewModeBadge);
    const reviewHeadActions = el("div", "persea-fb__review-head-actions", undefined, this.doc);
    const reviewRefreshBtn = el("button", "persea-fb__btn persea-fb__review-refresh", "\u21bb Refresh", this.doc);
    reviewRefreshBtn.type = "button";
    reviewRefreshBtn.hidden = true;
    reviewRefreshBtn.title = "Reload latest review threads and agent replies from host";
    reviewRefreshBtn.addEventListener("click", () => {
      void this.refreshHostReviews(true);
    });
    const reviewClearBtn = el("button", "persea-fb__btn persea-fb__review-clear", "Clear all", this.doc);
    reviewClearBtn.type = "button";
    reviewClearBtn.hidden = true;
    reviewClearBtn.addEventListener("click", () => this.clearAllReviewNotes());
    const reviewCloseBtn = el("button", "persea-fb__btn persea-fb__review-close", "\u00d7", this.doc);
    reviewCloseBtn.type = "button";
    reviewCloseBtn.title = "Close comments";
    reviewCloseBtn.setAttribute("aria-label", "Close comments");
    reviewCloseBtn.addEventListener("click", () => this.setReviewTrayOpen(false));
    reviewHeadActions.append(reviewRefreshBtn, reviewClearBtn, reviewCloseBtn);
    reviewHead.append(reviewHeadLeft, reviewHeadActions);

    const reviewFilterBar = el("div", "persea-fb__review-filters", undefined, this.doc);
    reviewFilterBar.hidden = true;
    const reviewImportBar = el("div", "persea-fb__review-import", undefined, this.doc);
    reviewImportBar.hidden = true;

    const reviewList = el("div", "persea-fb__review-list", undefined, this.doc);

    const reviewFooter = el("div", "persea-fb__review-footer", undefined, this.doc);
    reviewFooter.hidden = true;
    const reviewTargetSelect = this.doc.createElement("select");
    reviewTargetSelect.className = "persea-fb__review-target-select";
    reviewTargetSelect.setAttribute("aria-label", "Target terminal pane");
    reviewTargetSelect.hidden = true;
    reviewTargetSelect.addEventListener("change", () => {
      this.selectedComposerTargetId = reviewTargetSelect.value || undefined;
    });
    const reviewInsertBtn = el("button", "persea-fb__btn persea-fb__btn--primary persea-fb__review-insert", "Insert into Composer", this.doc);
    reviewInsertBtn.type = "button";
    reviewInsertBtn.hidden = true;
    reviewInsertBtn.addEventListener("click", () => this.insertReviewNotesIntoComposer());
    const reviewCopyBtn = el("button", "persea-fb__btn persea-fb__review-copy", "Copy Markdown", this.doc);
    reviewCopyBtn.type = "button";
    reviewCopyBtn.addEventListener("click", () => this.copyReviewNotesMarkdown());
    const reviewCriticBtn = el("button", "persea-fb__btn persea-fb__review-critic", "CriticMarkup", this.doc);
    reviewCriticBtn.type = "button";
    reviewCriticBtn.hidden = true;
    reviewCriticBtn.title = "Copy read-only whole-file CriticMarkup export (Markdown files)";
    reviewCriticBtn.addEventListener("click", () => {
      void this.copyCriticMarkupExport();
    });
    const reviewClearAfterLabel = el("label", "persea-fb__review-clear-after", undefined, this.doc);
    const reviewClearAfterInput = this.doc.createElement("input");
    reviewClearAfterInput.type = "checkbox";
    reviewClearAfterLabel.append(reviewClearAfterInput, this.doc.createTextNode("Clear after insert"));
    reviewFooter.append(reviewTargetSelect, reviewInsertBtn, reviewCopyBtn, reviewCriticBtn, reviewClearAfterLabel);

    const reviewScroll = el("div", "persea-fb__review-scroll", undefined, this.doc);
    reviewScroll.append(reviewImportBar, reviewFilterBar, reviewList, reviewFooter);
    reviewTray.append(reviewHead, reviewScroll);

    rootEl.append(topBar, subBar, findBar, statusBanner, textEditor.element, body, mobileSelBar, reviewTray, reviewSheet, toastEl, srStatusEl);

    // Keyboard shortcuts: standalone `/file` binds at document scope so Ctrl/Cmd+F
    // works right after load even when focus is on body; drawer stays rootEl-scoped
    // so terminal shortcuts beside the drawer are never hijacked.
    const onShortcutKeyDown = (event: KeyboardEvent) => {
      if (this.textEditor.file) {
        this.handleEditorKeyDown(event);
        return;
      }
      if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && (event.code === "KeyN" || event.key.toLowerCase() === "n")) {
        if (!this.addNoteBtn.hidden) {
          event.preventDefault();
          event.stopPropagation();
          this.openNoteComposerFromCapture(this.captureLiveBodySelection());
        }
        return;
      }
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "f") {
        if (!this.findBtn.hidden) {
          event.preventDefault();
          event.stopPropagation();
          this.openFindBar();
        } else if (this.dirFilterInput && this.dirFilterInput.isConnected) {
          event.preventDefault();
          event.stopPropagation();
          this.dirFilterInput.focus({ preventScroll: true });
          this.dirFilterInput.select();
        }
        return;
      }
      if (event.key === "Escape") {
        if (this.inlineDockMode !== "none") {
          event.preventDefault();
          event.stopPropagation();
          if (this.requestDismissInlineDock()) {
            this.body.focus({ preventScroll: true });
          }
        } else if (this.reviewTrayOpen && this.doc.activeElement && this.reviewTray.contains(this.doc.activeElement)) {
          event.preventDefault();
          event.stopPropagation();
          this.setReviewTrayOpen(false);
          this.body.focus({ preventScroll: true });
        } else if (this.pathEditing) {
          event.preventDefault();
          event.stopPropagation();
          this.endPathEdit();
          this.body.focus({ preventScroll: true });
        } else if (this.findOpen) {
          event.preventDefault();
          event.stopPropagation();
          this.closeFindBar();
          this.body.focus({ preventScroll: true });
        }
      }
    };
    const onSelectionChange = () => {
      if (this.disposed) return;
      if (this.deferredSelectionRows.size > 0) {
        this.flushDeferredSelectionRows();
      }
      if (!this.addNoteBtn.hidden) {
        this.syncSelectionNoteAffordance();
        this.updateSelectionPill();
      }
    };
    const onStorageChange = (event: StorageEvent) => {
      if (this.disposed || (event.key !== null && event.key !== REVIEW_STORAGE_KEY)) return;
      if (this.activeRealm && this.activePath && this.isReviewableTextFile() && !this.hostReviewEnabled) {
        this.activeReviewNotes = this.reviewStore.list(this.activeRealm, this.activePath);
        this.refreshReviewSurfaceAndHighlights();
        this.renderReviewTray();
      }
    };
    const onBodyScroll = () => {
      if (this.disposed) return;
      if (!this.treePanel.hidden) {
        this.treeScrollEpoch += 1;
      }
      if (this.selPillPos) this.updateSelectionPill();
    };
    const onResize = () => {
      if (this.disposed) return;
      this.syncVisualViewport();
      if (this.selPillPos) this.updateSelectionPill();
      if (this.activeReviewNotes.length > 0 && this.isReviewableTextFile()) {
        this.renderInlineMarkers();
      }
    };
    const onVisualViewportChange = () => {
      if (this.disposed) return;
      this.syncVisualViewport();
    };
    // Every text area here takes free text. The path, filter and find fields are inputs.
    const engageInput = (event: Event) => {
      if (this.disposed || !(event.target instanceof HTMLTextAreaElement)) return;
      this.engagedInput = event.target;
      options.insertEditors?.engage(this.insertEditor);
    };
    const onFocusIn = (event: FocusEvent) => {
      if (this.disposed) return;
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (this.pendingTreeFocusRestore && target !== this.rootsBtn && target !== this.body) {
        this.pendingTreeFocusRestore = false;
      }
      engageInput(event);
      if (target.tagName !== "TEXTAREA" && target.tagName !== "INPUT") return;
      this.syncVisualViewport();
      if (this.vvFocusTimer !== undefined) clearTimeout(this.vvFocusTimer);
      this.vvFocusTimer = setTimeout(() => {
        this.vvFocusTimer = undefined;
        if (this.disposed) return;
        this.syncVisualViewport();
        if (this.doc.activeElement === target) {
          target.scrollIntoView({ block: "nearest" });
        }
      }, 180);
    };
    const onFocusOut = () => {
      if (this.disposed) return;
      this.win.requestAnimationFrame(() => {
        if (!this.disposed) this.syncVisualViewport();
      });
    };
    body.addEventListener("scroll", onBodyScroll, { passive: true });
    this.win.addEventListener("resize", onResize, { passive: true });
    this.win.visualViewport?.addEventListener("resize", onVisualViewportChange);
    this.win.visualViewport?.addEventListener("scroll", onVisualViewportChange);
    rootEl.addEventListener("focusin", onFocusIn);
    rootEl.addEventListener("pointerdown", engageInput);
    rootEl.addEventListener("focusout", onFocusOut);
    this.doc.addEventListener("selectionchange", onSelectionChange);
    if (typeof ResizeObserver === "function") {
      const stageRO = new ResizeObserver(() => {
        if (this.disposed) return;
        if (this.activeReviewNotes.length > 0 && this.isReviewableTextFile()) {
          this.renderInlineMarkers();
        }
      });
      stageRO.observe(docStage);
      this.cleanup.push(() => stageRO.disconnect());
    }
    this.win.addEventListener("storage", onStorageChange);
    this.cleanup.push(
      () => body.removeEventListener("scroll", onBodyScroll),
      () => this.win.removeEventListener("resize", onResize),
      () => this.win.visualViewport?.removeEventListener("resize", onVisualViewportChange),
      () => this.win.visualViewport?.removeEventListener("scroll", onVisualViewportChange),
      () => rootEl.removeEventListener("focusin", onFocusIn),
      () => rootEl.removeEventListener("pointerdown", engageInput),
      () => rootEl.removeEventListener("focusout", onFocusOut),
      () => this.doc.removeEventListener("selectionchange", onSelectionChange),
      () => this.win.removeEventListener("storage", onStorageChange),
    );
    if (options.mode === "page") {
      this.doc.addEventListener("keydown", onShortcutKeyDown);
      this.cleanup.push(() => this.doc.removeEventListener("keydown", onShortcutKeyDown));
    } else {
      rootEl.addEventListener("keydown", onShortcutKeyDown);
      this.cleanup.push(() => rootEl.removeEventListener("keydown", onShortcutKeyDown));
    }

    // Re-evaluate PDF desktop iframe vs mobile native-viewer card on orientation/width change.
    const onViewportChange = () => {
      if (this.disposed || this.activeFileKind !== "pdf" || !this.activePdfState) return;
      const nextCoarse = this.isCoarseMobileViewport();
      if (nextCoarse !== this.activePdfState.coarseMobile) {
        const cur = this.activePdfState;
        this.renderPdfPreview(cur.realm, cur.stat, cur.totalBytes);
      }
    };
    const mqlNarrow = this.win.matchMedia?.("(max-width: 719px)");
    const mqlCoarse = this.win.matchMedia?.("(pointer: coarse)");
    mqlNarrow?.addEventListener?.("change", onViewportChange);
    mqlCoarse?.addEventListener?.("change", onViewportChange);
    this.cleanup.push(
      () => mqlNarrow?.removeEventListener?.("change", onViewportChange),
      () => mqlCoarse?.removeEventListener?.("change", onViewportChange),
    );

    this.element = rootEl;
    this.headerActionsSlot = headerActionsSlot;
    this.backBtn = backBtn;
    this.fwdBtn = fwdBtn;
    this.upBtn = upBtn;
    this.rootsBtn = rootsBtn;
    this.breadcrumb = breadcrumb;
    this.editPathBtn = editPathBtn;
    this.pathForm = pathForm;
    this.pathInput = pathInput;
    this.langBadge = langBadge;
    this.stagedBadge = stagedBadge;
    this.editBtn = editBtn;
    this.textEditor = textEditor;
    this.viewToggleBtn = viewToggleBtn;
    this.findBtn = findBtn;
    this.addNoteBtn = addNoteBtn;
    this.notesToggleBtn = notesToggleBtn;
    this.copyPathBtn = copyPathBtn;
    this.copyContentBtn = copyContentBtn;
    this.downloadLink = downloadLink;
    this.findBar = findBar;
    this.findInput = findInput;
    this.findCount = findCount;
    this.findPrevBtn = findPrevBtn;
    this.findNextBtn = findNextBtn;
    this.statusBanner = statusBanner;
    this.toastEl = toastEl;
    this.toastNativePopover = toastNativePopover;
    this.srStatusEl = srStatusEl;
    this.body = body;
    this.treePanel = treePanel;
    this.treeFilterInput = treeFilterInput;
    this.treeListEl = treeListEl;
    this.docStage = docStage;
    this.docContent = docContent;
    this.reviewLayer = reviewLayer;
    this.selPill = selPill;
    this.inlineMarkers = inlineMarkers;
    this.inlineDock = inlineDock;
    this.mobileSelBar = mobileSelBar;
    this.mobileSelMeta = mobileSelMeta;
    this.mobileSelSuggestBtn = mobileSelSuggestBtn;
    this.reviewSheet = reviewSheet;
    this.syntaxWorker = new SyntaxWorkerClient(this.win);
    this.mermaidHandle = acquireMermaidPreviewClient(this.win);
    this.mathHandle = acquireMathPreviewClient(this.win);
    if (typeof MutationObserver === "function" && this.doc.body) {
      const themeObs = new MutationObserver(() => {
        if (this.disposed) return;
        if (
          this.activeFileKind === "markdown"
          && this.activeViewMode === "rendered"
          && this.docContent.querySelector('.persea-mermaid, pre[data-fence="mermaid"]')
        ) {
          this.renderCurrentText();
        }
      });
      themeObs.observe(this.doc.body, { attributes: true, attributeFilter: ["data-ws-theme", "data-persea-theme"] });
      this.cleanup.push(() => themeObs.disconnect());
    }
    this.reviewTray = reviewTray;
    this.reviewTrayTitle = reviewTrayTitle;
    this.reviewModeBadge = reviewModeBadge;
    this.reviewRefreshBtn = reviewRefreshBtn;
    this.reviewFilterBar = reviewFilterBar;
    this.reviewImportBar = reviewImportBar;
    this.reviewClearBtn = reviewClearBtn;
    this.reviewList = reviewList;
    this.reviewFooter = reviewFooter;
    this.reviewTargetSelect = reviewTargetSelect;
    this.reviewInsertBtn = reviewInsertBtn;
    this.reviewCopyBtn = reviewCopyBtn;
    this.reviewCriticBtn = reviewCriticBtn;
    this.reviewClearAfterInput = reviewClearAfterInput;
    this.syncVisualViewport();

    if (options.initial) {
      void this.open(options.initial);
    } else if (this.activeRealm) {
      void this.open({ realm: this.activeRealm });
    } else {
      this.renderEmpty("File browser is not enabled on any configured realm.");
    }
  }

  get currentLocation(): FileLocation {
    return Object.freeze({
      realm: this.activeRealm,
      ...(this.activePath ? { path: this.activePath } : {}),
      ...(this.activeLine ? { line: this.activeLine } : {}),
      ...(this.activeEndLine ? { endLine: this.activeEndLine } : {}),
    });
  }

  /**
   * Asks to leave the current file. True when no typed text is at stake;
   * otherwise the operator is asked and `proceed` runs once they saved or
   * discarded.
   */
  guardLeave(proceed: () => void): boolean {
    if (!this.textEditor.requestClose(proceed)) return false;
    return this.guardReviewDraft(proceed);
  }

  private guardReviewDraft(proceed: () => void): boolean {
    if (this.inlineDockMode !== "none" && this.composerHasUnsavedText?.()) {
      if (this.composerShowLeavePrompt) {
        this.composerShowLeavePrompt(proceed);
      } else {
        const verb = this.inlineDockHost === "sheet" ? "tap" : "click";
        this.composerShowAlert?.(`Draft kept \u2014 ${verb} ${this.composerDiscardActionLabel} to discard.`);
      }
      return false;
    }
    return true;
  }

  /** Moves keyboard focus to the file: its editor if open, else its preview. */
  focusContent(): void {
    if (this.textEditor.file) this.textEditor.focus();
    else this.body.focus({ preventScroll: true });
  }

  async open(target: FileLocation, navOpts?: OpenNavOptions): Promise<void> {
    if (this.disposed) return;
    const editing = this.textEditor.file;
    const targetRealm = target.realm && this.realms.includes(target.realm)
      ? target.realm
      : (this.activeRealm || this.realms[0] || "");
    const targetPath = target.path?.trim() ?? "";
    if (targetPath && this.options.notesRoot) {
      const classified = classifyNotesPath(targetPath, targetRealm || "", {
        notesRoot: this.options.notesRoot,
        ...(this.options.noteRealms ? { noteRealms: this.options.noteRealms } : {}),
      });
      if (classified.kind === "restricted") {
        this.notify(restrictedNotesMessage(classified.reason));
        return;
      }
      if (classified.kind === "note" || classified.kind === "noteAsset") {
        const activation: NoteTargetActivation = classified.kind === "note"
          ? Object.freeze({
            kind: "note" as const,
            realm: classified.realm,
            name: classified.name,
            path: targetPath,
            ...(target.line !== undefined ? { line: target.line } : {}),
            ...(target.endLine !== undefined ? { endLine: target.endLine } : {}),
          })
          : Object.freeze({
            kind: "noteAsset" as const,
            realm: classified.realm,
            name: classified.name,
            path: targetPath,
          });
        if (this.options.mode === "page") {
          if (!this.guardLeave(() => { void this.open(target, navOpts); })) {
            if (this.realmSelect) this.realmSelect.value = this.activeRealm;
            return;
          }
        }
        if (this.options.onOpenNoteTarget?.(activation)) {
          return;
        }
        this.notify("Notes paths are managed in Notes, not File Browser.");
        return;
      }
    }
    if (editing && targetPath === editing.path && targetRealm === editing.realm) return;
    // Always guard before open() reaches resetReviewState(), including same-file
    // line jumps (e.g. notes.txt:2), so active review drafts are never discarded.
    if (!this.guardLeave(() => { void this.open(target, navOpts); })) {
      if (this.realmSelect) this.realmSelect.value = this.activeRealm;
      return;
    }
    // Save outgoing realm's tree scroll offset ONCE against the actual rendered realm.
    if (!this.treePanel.hidden && this.treeRenderedRealm) {
      this.getTreeState(this.treeRenderedRealm).scrollTop = this.body.scrollTop;
    }
    this.dirFilterInput = undefined;
    const seq = ++this.requestSeq;
    this.abortController?.abort();
    const controller = new AbortController();
    this.abortController = controller;

    this.endPathEdit();
    this.closeFindBar(false);

    const realm = target.realm && this.realms.includes(target.realm)
      ? target.realm
      : (this.activeRealm || this.realms[0] || "");
    const realmChanged = Boolean(this.treeRenderedRealm && realm && this.treeRenderedRealm !== realm);
    this.activeRealm = realm;
    if (this.realmSelect && realm) this.realmSelect.value = realm;
    if (this.realmBadge && realm) this.realmBadge.textContent = realm;

    this.activePath = target.path?.trim() ?? "";
    this.activeParentPath = undefined;
    this.activeLine = target.line;
    this.activeEndLine = target.endLine;
    this.gutterAnchorLine = target.line;
    this.activePreviewText = undefined;
    this.activePrettyJsonText = undefined;
    this.activeTextTruncated = false;
    this.activeTruncationBanner = "";
    this.lineNoticeBannerActive = false;
    this.activeStaged = undefined;
    this.activeEditable = undefined;
    this.activeFileKind = "none";
    this.activeFileName = "";
    this.activeHighlightLang = undefined;
    this.activeViewMode = "plain";
    this.activeImageEl = undefined;
    this.activeImageWrapEl = undefined;
    this.activePdfState = undefined;
    this.resetCodeHighlightState();
    this.activeCodeLines = [];
    this.activeCodeRowEls = [];
    this.activeCodeContentEls = [];
    this.activeCodeChunkEls = [];
    this.indexedSurface = undefined;
    this.resetCopyFeedback();
    this.resetReviewState();
    this.resetFileButtons();
    this.hideBanner();

    if (!realm) {
      this.syncNavButtons();
      this.showDocSurface();
      this.renderEmpty("File browser is not enabled on any configured realm.");
      return;
    }

    this.recordHistory(this.currentLocation, navOpts?.historyMode ?? "push");
    this.syncNavButtons();
    this.options.onLocationChanged?.(this.currentLocation);

    if (!this.activePath) {
      this.activeFileKind = "dir";
      this.showTreeSurface(realm);
      await this.loadAndRenderRoots(realm, seq, controller.signal);
      return;
    }

    this.copyPathBtn.disabled = false;
    // Always clear previous document contents immediately so opening a new file
    // from the tree NEVER flashes a previously opened file while loading.
    this.docContent.replaceChildren(el("p", "persea-fb__loading", "Loading\u2026", this.doc));
    // If navigating to a different realm while the previous realm's tree is
    // visible, hide the stale tree immediately so clicks on the old realm's
    // folders can never mix realms or overwrite the incoming location.
    if (realmChanged && !this.treePanel.hidden) {
      this.showDocSurface();
    }

    try {
      const statResp = await this.fetchImpl(
        `/api/files/stat?realm=${encodeURIComponent(realm)}&path=${encodeURIComponent(this.activePath)}`,
        { method: "GET", cache: "no-store", credentials: "same-origin", signal: controller.signal },
      );
      if (this.isStale(seq) || controller.signal.aborted) return;
      if (!statResp.ok) {
        const errInfo = await this.readErrorBody(statResp);
        if (this.isStale(seq) || controller.signal.aborted) return;
        await this.renderErrorWithRoots(realm, errInfo.code, errInfo.error, seq, controller.signal);
        return;
      }
      const reported = (await statResp.json()) as FileStat;
      if (this.isStale(seq) || controller.signal.aborted) return;
      // An attachment goes by the name it was attached under, if this tab
      // knows it; the server only has "file-<id>.txt".
      const stat = reported.staged
        ? { ...reported, name: stagedFileName(reported.path) ?? reported.name }
        : reported;
      this.activeStaged = stat.staged;
      this.activePath = stat.path;
      this.activeParentPath = computeParentWithinRoot(stat.root_path, stat.path);
      this.replaceCurrentHistoryEntry(this.currentLocation);
      this.syncNavButtons();
      if (stat.staged) {
        this.renderSingleBreadcrumb(stat.name);
        this.showStagedBadge(browserClockExpiry(stat.staged.expires_at, statResp.headers.get("Date")));
      } else {
        this.renderBreadcrumbs(stat.root_label, stat.root_path, stat.path);
      }
      this.options.onLocationChanged?.(this.currentLocation);

      if (stat.kind === "dir") {
        this.activeFileKind = "dir";
        await this.openDirectoryInTree(realm, stat, seq, controller.signal);
      } else {
        this.getTreeState(realm).selectedPath = stat.path;
        this.showDocSurface();
        await this.loadFile(realm, stat, seq, controller.signal);
      }
    } catch (err) {
      if (this.isStale(seq) || (err instanceof DOMException && err.name === "AbortError")) return;
      this.showDocSurface();
      this.renderEmpty("Could not load file metadata.");
    }
  }

  goBack(): void { this.stepHistory(-1); }

  goForward(): void { this.stepHistory(1); }

  private stepHistory(delta: 1 | -1): void {
    const target = this.history[this.historyIdx + delta];
    if (!target || !this.guardLeave(() => this.stepHistory(delta))) return;
    this.historyIdx += delta;
    void this.open(target, { historyMode: "none" });
  }

  goUp(): void {
    if (!this.activeRealm || !this.activeParentPath) return;
    void this.open({ realm: this.activeRealm, path: this.activeParentPath });
  }

  dispose(): void {
    this.disposed = true;
    this.dirFilterInput = undefined;
    this.abortController?.abort();
    if (this.treeRenderRafId !== undefined) {
      this.win.cancelAnimationFrame?.(this.treeRenderRafId);
      this.treeRenderRafId = undefined;
    }
    this.treeRenderPendingRealm = undefined;
    for (const st of this.treeStates.values()) {
      for (const ctrl of st.aborts.values()) ctrl.abort();
      st.aborts.clear();
    }
    this.resetCodeHighlightState();
    this.syntaxWorker.dispose();
    this.mermaidHandle.release();
    this.mathHandle.release();
    this.resetCopyFeedback();
    this.hideToast();
    if (this.vvFocusTimer !== undefined) {
      clearTimeout(this.vvFocusTimer);
      this.vvFocusTimer = undefined;
    }
    this.closeInlineDock();
    this.textEditor.dispose();
    clearCustomReviewHighlights(this.win, this);
    for (const fn of this.cleanup.splice(0)) fn();
    this.dynamicStyleEl.remove();
    this.element.remove();
  }

  private recordHistory(loc: FileLocation, mode: "push" | "replace" | "none"): void {
    if (mode === "none") return;
    if (mode === "replace") {
      if (this.historyIdx >= 0 && this.historyIdx < this.history.length) {
        this.history[this.historyIdx] = loc;
        return;
      }
    }
    const cur = this.historyIdx >= 0 ? this.history[this.historyIdx] : undefined;
    if (cur && cur.realm === loc.realm && (cur.path ?? "") === (loc.path ?? "")) {
      this.history[this.historyIdx] = loc;
      return;
    }
    if (this.historyIdx < this.history.length - 1) {
      this.history = this.history.slice(0, this.historyIdx + 1);
    }
    this.history.push(loc);
    if (this.history.length > MAX_HISTORY_ENTRIES) {
      this.history.shift();
    }
    this.historyIdx = this.history.length - 1;
  }

  private replaceCurrentHistoryEntry(loc: FileLocation): void {
    if (this.historyIdx >= 0 && this.historyIdx < this.history.length) {
      this.history[this.historyIdx] = loc;
    }
  }

  private syncNavButtons(): void {
    this.backBtn.disabled = this.historyIdx <= 0;
    this.fwdBtn.disabled = this.historyIdx < 0 || this.historyIdx >= this.history.length - 1;
    this.upBtn.disabled = !this.activeParentPath;
    this.editPathBtn.disabled = !this.activeRealm;
  }

  private beginPathEdit(): void {
    if (!this.activeRealm) return;
    this.pathEditing = true;
    this.breadcrumb.hidden = true;
    this.editPathBtn.hidden = true;
    this.pathForm.hidden = false;
    const suffix = this.activeLine
      ? (this.activeEndLine && this.activeEndLine > this.activeLine
        ? `#L${this.activeLine}-L${this.activeEndLine}`
        : `:${this.activeLine}`)
      : "";
    this.pathInput.value = `${this.activePath}${suffix}`;
    this.pathInput.focus();
    this.pathInput.select();
  }

  private endPathEdit(): void {
    if (!this.pathEditing) return;
    this.pathEditing = false;
    this.pathForm.hidden = true;
    this.breadcrumb.hidden = false;
    this.editPathBtn.hidden = false;
  }

  private openFindBar(): void {
    if (this.findBtn.hidden) return;
    if (this.activeFileKind === "markdown" && this.activeViewMode === "rendered") {
      this.activeViewMode = "plain";
      this.renderCurrentText();
    } else if ((this.activeFileKind === "csv" || this.activeFileKind === "tsv") && this.activeViewMode === "table") {
      this.activeViewMode = "plain";
      this.renderCurrentText();
    }
    this.findOpen = true;
    this.findBar.hidden = false;
    this.findBtn.setAttribute("aria-pressed", "true");
    this.findInput.focus();
    this.findInput.select();
    if (this.findInput.value) {
      this.applyFindQuery(this.findInput.value);
    }
  }

  private closeFindBar(clearInput = true): void {
    this.findOpen = false;
    this.findBar.hidden = true;
    this.findBtn.setAttribute("aria-pressed", "false");
    if (clearInput) this.findInput.value = "";
    this.clearFindHighlights();
  }

  private clearFindHighlights(): void {
    for (const row of this.activeCodeRowEls) {
      row.classList.remove("persea-fb__line--match", "persea-fb__line--match-active");
    }
    this.findMatches = [];
    this.findMatchCursor = -1;
    this.findCount.textContent = "";
    this.findPrevBtn.disabled = true;
    this.findNextBtn.disabled = true;
  }

  private applyFindQuery(rawQuery: string): void {
    this.clearFindHighlights();
    const q = rawQuery.trim().toLowerCase();
    if (!q) return;
    const matches: number[] = [];
    for (let i = 0; i < this.activeCodeLines.length; i++) {
      if (this.activeCodeLines[i]!.toLowerCase().includes(q)) {
        matches.push(i);
        this.activeCodeRowEls[i]?.classList.add("persea-fb__line--match");
      }
    }
    this.findMatches = matches;
    if (matches.length === 0) {
      this.findCount.textContent = "0 matches";
      return;
    }
    this.findMatchCursor = 0;
    this.findPrevBtn.disabled = false;
    this.findNextBtn.disabled = false;
    this.focusActiveFindMatch();
  }

  private stepFindMatch(delta: 1 | -1): void {
    if (this.findMatches.length === 0) return;
    this.findMatchCursor = (this.findMatchCursor + delta + this.findMatches.length) % this.findMatches.length;
    this.focusActiveFindMatch();
  }

  private focusActiveFindMatch(): void {
    for (const idx of this.findMatches) {
      this.activeCodeRowEls[idx]?.classList.remove("persea-fb__line--match-active");
    }
    const lineIdx = this.findMatches[this.findMatchCursor];
    if (lineIdx === undefined) return;
    const row = this.activeCodeRowEls[lineIdx];
    row?.classList.add("persea-fb__line--match-active");
    this.findCount.textContent = `${this.findMatchCursor + 1} / ${this.findMatches.length}`;
    row?.scrollIntoView({ block: "center" });
  }

  private isStale(seq: number): boolean {
    return this.disposed || seq !== this.requestSeq;
  }

  private announceStatus(message: string): void {
    if (this.disposed) return;
    if (this.srStatusEl.textContent === message) {
      this.srStatusEl.textContent = "";
      this.win.requestAnimationFrame(() => {
        if (!this.disposed) this.srStatusEl.textContent = message;
      });
    } else {
      this.srStatusEl.textContent = message;
    }
  }

  private flashCopyButton(btn: HTMLButtonElement, announcement: string): void {
    const prev = this.copyTimers.get(btn);
    if (prev !== undefined) clearTimeout(prev);
    btn.dataset.copied = "true";
    this.announceStatus(announcement);
    const timer = setTimeout(() => {
      this.copyTimers.delete(btn);
      if (!this.disposed) delete btn.dataset.copied;
    }, 1600);
    this.copyTimers.set(btn, timer);
  }

  private resetCopyFeedback(): void {
    for (const [btn, timer] of this.copyTimers) {
      clearTimeout(timer);
      delete btn.dataset.copied;
    }
    this.copyTimers.clear();
  }

  private hideToast(): void {
    if (this.toastTimer !== undefined) {
      clearTimeout(this.toastTimer);
      this.toastTimer = undefined;
    }
    if (this.toastNativePopover) {
      try {
        if (this.toastEl.matches(":popover-open")) {
          (this.toastEl as HTMLElement & { hidePopover(): void }).hidePopover();
        }
      } catch { /* ignore */ }
    } else {
      this.toastEl.hidden = true;
    }
    this.toastEl.textContent = "";
  }

  private notify(message: string): void {
    if (this.disposed) return;
    if (this.options.onToast) {
      this.options.onToast(message);
      return;
    }
    const seq = ++this.toastSeq;
    if (this.toastTimer !== undefined) {
      clearTimeout(this.toastTimer);
      this.toastTimer = undefined;
    }
    this.toastEl.textContent = message;
    if (this.toastNativePopover) {
      try {
        if (!this.toastEl.matches(":popover-open")) {
          (this.toastEl as HTMLElement & { showPopover(): void }).showPopover();
        }
      } catch {
        this.toastEl.hidden = false;
      }
    } else {
      this.toastEl.hidden = false;
    }
    this.toastTimer = setTimeout(() => {
      this.toastTimer = undefined;
      if (!this.disposed && this.toastSeq === seq) {
        this.hideToast();
      }
    }, 2400);
  }

  private resetFileButtons(): void {
    this.copyPathBtn.disabled = !this.activePath;
    this.copyContentBtn.hidden = true;
    this.copyContentBtn.disabled = true;
    this.copyContentBtn.title = "Copy full file contents to this device";
    this.downloadLink.hidden = true;
    this.viewToggleBtn.hidden = true;
    this.viewToggleBtn.setAttribute("aria-pressed", "false");
    this.findBtn.hidden = true;
    this.findBtn.setAttribute("aria-pressed", "false");
    this.addNoteBtn.hidden = true;
    delete this.addNoteBtn.dataset.selection;
    this.addNoteBtn.textContent = "Comment";
    this.notesToggleBtn.hidden = true;
    this.notesToggleBtn.setAttribute("aria-expanded", "false");
    this.langBadge.hidden = true;
    this.langBadge.textContent = "";
    this.stagedBadge.hidden = true;
    this.editBtn.hidden = true;
    delete this.element.dataset.staged;
  }

  private showStagedBadge(expiresAt: string): void {
    const left = formatStagedAttachmentTTL([expiresAt]);
    this.stagedBadge.textContent = left ? `Temporary, ${left} left` : "Temporary";
    this.stagedBadge.hidden = false;
    this.element.dataset.staged = "true";
  }

  // Only a staged text attachment offers Edit; a file under a browser root
  // never does. The reason it is off is stated in the banner, because a
  // disabled button cannot explain itself on a touch screen.
  private offerTextEdit(limit: number, totalBytes: number, content: Uint8Array | undefined): void {
    const tooLarge = content === undefined || totalBytes > limit;
    this.activeEditable = tooLarge ? undefined : decodeEditableText(content);
    this.editBtn.hidden = false;
    this.editBtn.disabled = this.activeEditable === undefined;
    this.editBtn.title = this.activeEditable ? "Edit this attachment" : "Read-only";
    if (this.activeEditable) return;
    const reason = tooLarge
      ? `Attachments over ${formatByteSize(limit)} can't be edited here.`
      : "Only UTF-8 text can be edited here.";
    this.activeTruncationBanner = [this.activeTruncationBanner, reason].filter(Boolean).join(" ");
    this.showBanner(this.activeTruncationBanner, this.activeTextTruncated ? "warn" : "info");
  }

  private beginTextEdit(): void {
    const limit = this.activeStaged?.edit_max_bytes;
    if (!limit || !this.activeEditable || !this.activeFileSha256 || this.textEditor.file) return;
    if (!this.guardReviewDraft(() => this.beginTextEdit())) return;
    this.closeFindBar(false);
    this.body.hidden = true;
    this.element.dataset.editing = "true";
    this.textEditor.begin({
      realm: this.activeRealm,
      path: this.activePath,
      name: this.activeFileName,
      sha256: this.activeFileSha256,
      content: this.activeEditable,
      maxBytes: limit,
    });
  }

  private handleEditorKeyDown(event: KeyboardEvent): void {
    // Escape and Ctrl+S that belong to an input method are not commands.
    if (event.isComposing || event.keyCode === 229) return;
    const saves = (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "s";
    if (!saves && event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    if (saves) void this.textEditor.save();
    else this.textEditor.escape();
  }

  private showLangBadge(label: string): void {
    this.langBadge.textContent = label;
    this.langBadge.hidden = false;
  }

  private showBanner(text: string, tone: "info" | "warn" | "error" = "warn"): void {
    this.statusBanner.textContent = text;
    this.statusBanner.dataset.tone = tone;
    this.statusBanner.hidden = false;
  }

  private hideBanner(): void {
    this.statusBanner.hidden = true;
    this.statusBanner.textContent = "";
    delete this.statusBanner.dataset.tone;
    this.lineNoticeBannerActive = false;
  }

  private clearLineNoticeBanner(): void {
    if (!this.lineNoticeBannerActive) return;
    this.lineNoticeBannerActive = false;
    if (this.activeTruncationBanner) {
      this.showBanner(this.activeTruncationBanner, "warn");
    } else {
      this.hideBanner();
    }
  }

  private renderEmpty(message: string): void {
    this.showDocSurface();
    this.breadcrumb.replaceChildren();
    this.docContent.replaceChildren(el("p", "persea-fb__empty", message, this.doc));
  }

  private getTreeState(realm: string): RealmTreeState {
    let st = this.treeStates.get(realm);
    if (!st) {
      st = {
        expanded: new Set(),
        filterCollapsed: new Set(),
        discoveredChildren: new Map(),
        entries: new Map(),
        loading: new Set(),
        errors: new Map(),
        aborts: new Map(),
        filterQuery: "",
        scrollTop: 0,
      };
      this.treeStates.set(realm, st);
    }
    return st;
  }

  private showTreeSurface(realm: string): void {
    const activeEl = this.doc.activeElement;
    const focusWasInDoc = activeEl instanceof Node && this.docStage.contains(activeEl);
    if (!this.treePanel.hidden && this.treeRenderedRealm && this.treeRenderedRealm !== realm) {
      this.getTreeState(this.treeRenderedRealm).scrollTop = this.body.scrollTop;
    }
    if (this.treeRenderedRealm !== realm) {
      // Clear outgoing realm's rows immediately before exposing the new realm so
      // stale items from realm A can never be clicked while realm B loads.
      this.treeListEl.replaceChildren();
    }
    const st = this.getTreeState(realm);
    this.treeRenderedRealm = realm;
    this.docStage.hidden = true;
    this.treePanel.hidden = false;
    this.dirFilterInput = this.treeFilterInput;
    if (this.treeFilterInput.value !== st.filterQuery) {
      this.treeFilterInput.value = st.filterQuery;
    }
    this.rootsBtn.textContent = "Files";
    this.rootsBtn.title = "Show file tree";
    this.body.scrollTop = st.scrollTop;
    if (focusWasInDoc) {
      this.pendingTreeFocusRestore = true;
      const restoreBtn = this.treeListEl.querySelector<HTMLButtonElement>('button[role="treeitem"][tabindex="0"]')
        ?? this.treeListEl.querySelector<HTMLButtonElement>('button[role="treeitem"]');
      if (restoreBtn) {
        this.pendingTreeFocusRestore = false;
        restoreBtn.focus({ preventScroll: true });
      }
    }
  }

  private showDocSurface(): void {
    const activeEl = this.doc.activeElement;
    const focusWasInTree = activeEl instanceof Node && this.treePanel.contains(activeEl);
    if (!this.treePanel.hidden && this.treeRenderedRealm) {
      this.getTreeState(this.treeRenderedRealm).scrollTop = this.body.scrollTop;
    }
    this.treeRenderedRealm = "";
    this.treePanel.hidden = true;
    this.docStage.hidden = false;
    this.body.scrollTop = 0;
    this.dirFilterInput = undefined;
    this.rootsBtn.textContent = "\u2039 Files";
    this.rootsBtn.title = "Back to file tree";
    if (focusWasInTree) {
      this.body.focus({ preventScroll: true });
    }
  }

  private renderSingleBreadcrumb(label: string): void {
    const ol = el("ol", "persea-fb__crumb-list", undefined, this.doc);
    const li = el("li", "persea-fb__crumb-item", undefined, this.doc);
    const cur = el("span", "persea-fb__crumb-current", label, this.doc);
    cur.setAttribute("aria-current", "page");
    li.append(cur);
    ol.append(li);
    this.breadcrumb.replaceChildren(ol);
    this.breadcrumb.scrollLeft = this.breadcrumb.scrollWidth;
  }

  private renderBreadcrumbs(rootLabel: string, rootPath: string, currentPath: string): void {
    const segs = breadcrumbSegments(rootLabel, rootPath, currentPath);
    const ol = el("ol", "persea-fb__crumb-list", undefined, this.doc);
    segs.forEach((seg, idx) => {
      const li = el("li", "persea-fb__crumb-item", undefined, this.doc);
      if (idx === segs.length - 1) {
        const cur = el("span", "persea-fb__crumb-current", seg.label, this.doc);
        cur.setAttribute("aria-current", "page");
        li.append(cur);
      } else {
        const btn = el("button", "persea-fb__crumb-btn", seg.label, this.doc);
        btn.type = "button";
        btn.addEventListener("click", () => {
          void this.open({ realm: this.activeRealm, path: seg.path });
        });
        li.append(btn);
      }
      ol.append(li);
    });
    this.breadcrumb.replaceChildren(ol);
    this.breadcrumb.scrollLeft = this.breadcrumb.scrollWidth;
  }

  private async fetchRoots(realm: string, signal: AbortSignal): Promise<readonly FileRoot[]> {
    const cached = this.rootsCache.get(realm);
    if (cached) return cached;
    const resp = await this.fetchImpl(`/api/files/roots?realm=${encodeURIComponent(realm)}`, {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      signal,
    });
    if (!resp.ok) return [];
    const data = (await resp.json()) as { roots?: FileRoot[] };
    const list = Array.isArray(data.roots) ? Object.freeze(data.roots) : Object.freeze([]);
    this.rootsCache.set(realm, list);
    return list;
  }

  private async loadAndRenderRoots(realm: string, seq: number, signal: AbortSignal): Promise<void> {
    this.renderSingleBreadcrumb("Files");
    if (!this.rootsCache.has(realm)) {
      this.treeListEl.replaceChildren(el("li", "persea-fb__tree-status", "Loading\u2026", this.doc));
    }
    try {
      const roots = await this.fetchRoots(realm, signal);
      if (this.isStale(seq)) return;
      if (roots.length === 0) {
        this.renderEmpty(`No browsable roots configured for realm "${realm}".`);
        return;
      }
      const st = this.getTreeState(realm);
      const scrollEpochAtStart = this.treeScrollEpoch;
      const restoreSelectedTreeFocusIfRequested = (): void => {
        const cur = this.doc.activeElement;
        const canRestore = cur === this.rootsBtn || cur === this.body || cur === this.doc.body || cur === null;
        if ((this.pendingTreeFocusRestore && canRestore) || cur === this.doc.body || cur === this.body) {
          this.pendingTreeFocusRestore = false;
          const btn = this.treeListEl.querySelector<HTMLButtonElement>('button[role="treeitem"][tabindex="0"]')
            ?? this.treeListEl.querySelector<HTMLButtonElement>('button[role="treeitem"]');
          btn?.focus({ preventScroll: true });
        } else if (this.pendingTreeFocusRestore) {
          this.pendingTreeFocusRestore = false;
        }
      };
      if (roots.length === 1 && st.expanded.size === 0) {
        const only = roots[0]!;
        this.activePath = only.path;
        this.activeParentPath = undefined;
        this.copyPathBtn.disabled = false;
        st.selectedPath = only.path;
        this.replaceCurrentHistoryEntry(this.currentLocation);
        this.syncNavButtons();
        this.renderBreadcrumbs(only.label, only.path, only.path);
        this.options.onLocationChanged?.(this.currentLocation);
        st.expanded.add(only.path);
        this.renderTree(realm);
        restoreSelectedTreeFocusIfRequested();
        await this.loadTreeDir(realm, only.path);
        if (!this.isStale(seq) && !this.treePanel.hidden && this.treeRenderedRealm === realm && this.treeScrollEpoch === scrollEpochAtStart) {
          this.body.scrollTop = st.scrollTop;
        }
        return;
      }
      this.renderTree(realm);
      if (this.treeScrollEpoch === scrollEpochAtStart) {
        this.body.scrollTop = st.scrollTop;
      }
      restoreSelectedTreeFocusIfRequested();
    } catch (err) {
      if (this.isStale(seq) || (err instanceof DOMException && err.name === "AbortError")) return;
      this.renderEmpty("Could not load configured roots.");
    }
  }

  private evictTreeSubtree(st: RealmTreeState, rootDir: string, preserveRootControl = false): void {
    const clean = rootDir.replace(/\/+$/, "") || "/";
    const prefix = clean === "/" ? "/" : `${clean}/`;
    const matches = (p: string): boolean => p === clean || p.startsWith(prefix);
    // Abort and clear in-flight subtree controllers FIRST so delayed responses
    // can never repopulate evicted cache entries.
    for (const [k, ctrl] of Array.from(st.aborts.entries())) {
      if (k !== clean && matches(k)) {
        st.aborts.delete(k);
        st.loading.delete(k);
        ctrl.abort();
      } else if (k === clean && !preserveRootControl) {
        st.aborts.delete(k);
        st.loading.delete(k);
        ctrl.abort();
      }
    }
    for (const k of Array.from(st.loading)) {
      if (k !== clean && matches(k)) st.loading.delete(k);
      else if (k === clean && !preserveRootControl) st.loading.delete(k);
    }
    for (const k of Array.from(st.entries.keys())) {
      if (matches(k)) st.entries.delete(k);
    }
    for (const k of Array.from(st.discoveredChildren.keys())) {
      if (matches(k)) st.discoveredChildren.delete(k);
    }
    for (const [parent, kids] of Array.from(st.discoveredChildren.entries())) {
      for (const child of Array.from(kids)) {
        if (matches(child)) kids.delete(child);
      }
      if (kids.size === 0) st.discoveredChildren.delete(parent);
    }
    for (const k of Array.from(st.expanded)) {
      if (k !== clean && matches(k)) st.expanded.delete(k);
      else if (k === clean && !preserveRootControl) st.expanded.delete(k);
    }
    for (const k of Array.from(st.filterCollapsed)) {
      if (matches(k)) st.filterCollapsed.delete(k);
    }
    for (const k of Array.from(st.errors.keys())) {
      if (k !== clean && matches(k)) st.errors.delete(k);
      else if (k === clean && !preserveRootControl) st.errors.delete(k);
    }
  }

  private async openDirectoryInTree(realm: string, stat: FileStat, seq: number, signal: AbortSignal): Promise<void> {
    this.showTreeSurface(realm);
    const scrollEpochAtStart = this.treeScrollEpoch;
    const roots = await this.fetchRoots(realm, signal);
    if (this.isStale(seq)) return;
    if (roots.length === 0) {
      this.renderEmpty(`No browsable roots configured for realm "${realm}".`);
      return;
    }
    const st = this.getTreeState(realm);
    st.selectedPath = stat.path;
    const chain = breadcrumbSegments(stat.root_label, stat.root_path, stat.path).map((s) => s.path);
    const toFetch: Array<{ dirPath: string; force: boolean }> = [];
    for (let i = 0; i < chain.length; i += 1) {
      const dirPath = chain[i]!;
      st.expanded.add(dirPath);
      st.filterCollapsed.delete(dirPath);
      if (i > 0) {
        const parentPath = chain[i - 1]!;
        let kids = st.discoveredChildren.get(parentPath);
        if (!kids) {
          kids = new Set();
          st.discoveredChildren.set(parentPath, kids);
        }
        kids.add(dirPath);
        const parentPayload = st.entries.get(parentPath);
        const explicitlyNonDir = Boolean(parentPayload?.entries.some((e) => e.kind !== "dir" && e.path === dirPath));
        if (
          parentPayload
          && (explicitlyNonDir || (!parentPayload.truncated && !parentPayload.entries.some((e) => e.kind === "dir" && e.path === dirPath)))
        ) {
          toFetch.push({ dirPath: parentPath, force: true });
        }
      }
      if (!st.entries.has(dirPath)) {
        toFetch.push({ dirPath, force: false });
      }
    }
    this.renderTree(realm);
    if (toFetch.length > 0) {
      await Promise.all(toFetch.map(({ dirPath, force }) => this.loadTreeDir(realm, dirPath, force, false, force, true)));
      if (this.isStale(seq)) {
        // Navigation was superseded while batch was in flight: schedule ONE
        // repaint so completed folders never stay stuck on "Loading…".
        if (!this.disposed && !this.treePanel.hidden && this.treeRenderedRealm === realm) {
          this.scheduleTreeRender(realm);
        }
        return;
      }
    } else if (this.isStale(seq)) {
      return;
    }
    const targetPayload = st.entries.get(stat.path);
    if (targetPayload?.truncated) {
      this.showBanner(`Showing first ${targetPayload.entries.length} entries (directory truncated).`, "warn");
    }
    if (toFetch.length > 0) {
      this.renderTree(realm);
    }
    if (this.pendingTreeFocusRestore) {
      this.pendingTreeFocusRestore = false;
      const cur = this.doc.activeElement;
      if (cur === this.rootsBtn || cur === this.body || cur === this.doc.body || cur === null) {
        const focusTarget = this.treeListEl.querySelector<HTMLButtonElement>('.persea-fb__tree-row[data-selected="true"]')
          ?? this.treeListEl.querySelector<HTMLButtonElement>('button[role="treeitem"][tabindex="0"]');
        focusTarget?.focus({ preventScroll: true });
      }
    }
    if (this.treeScrollEpoch === scrollEpochAtStart) {
      const sel = this.treeListEl.querySelector<HTMLElement>('.persea-fb__tree-row[data-selected="true"]');
      sel?.scrollIntoView({ block: "nearest" });
    }
  }

  private scheduleTreeRender(realm: string): void {
    if (this.disposed || this.activeRealm !== realm || this.treePanel.hidden) return;
    this.treeRenderPendingRealm = realm;
    if (this.treeRenderRafId !== undefined) return;
    const flush = () => {
      this.treeRenderRafId = undefined;
      const target = this.treeRenderPendingRealm;
      this.treeRenderPendingRealm = undefined;
      if (target && !this.disposed && this.activeRealm === target && !this.treePanel.hidden) {
        this.renderTree(target);
      }
    };
    if (typeof this.win.requestAnimationFrame === "function") {
      this.treeRenderRafId = this.win.requestAnimationFrame(flush);
    } else {
      this.treeRenderRafId = this.win.setTimeout(flush, 16) as unknown as number;
    }
  }

  private async loadTreeDir(
    realm: string,
    dirPath: string,
    force = false,
    silent = false,
    keepExisting = false,
    suppressRender = false,
  ): Promise<void> {
    const st = this.getTreeState(realm);
    if (!force && (st.entries.has(dirPath) || st.loading.has(dirPath))) return;
    st.aborts.get(dirPath)?.abort();
    const ctrl = new AbortController();
    st.aborts.set(dirPath, ctrl);
    if (!silent && !(keepExisting && st.entries.has(dirPath))) {
      st.loading.add(dirPath);
    }
    if (!silent) {
      st.errors.delete(dirPath);
      if (!suppressRender) this.scheduleTreeRender(realm);
    }
    try {
      const resp = await this.fetchImpl(
        `/api/files/list?realm=${encodeURIComponent(realm)}&path=${encodeURIComponent(dirPath)}`,
        { method: "GET", cache: "no-store", credentials: "same-origin", signal: ctrl.signal },
      );
      if (this.disposed || ctrl.signal.aborted || st.aborts.get(dirPath) !== ctrl) return;
      if (!resp.ok) {
        const errInfo = await this.readErrorBody(resp);
        if (this.disposed || ctrl.signal.aborted || st.aborts.get(dirPath) !== ctrl) return;
        if (resp.status === 404) {
          // Definitive disappearance: drop stale cached children/subtrees so
          // re-expanding a deleted folder never serves obsolete entries.
          this.evictTreeSubtree(st, dirPath, true);
          st.errors.set(dirPath, errInfo.error);
          return;
        }
        if (!silent || !st.entries.has(dirPath)) {
          st.errors.set(dirPath, errInfo.error);
        }
        return;
      }
      const payload = (await resp.json()) as FileListPayload;
      if (this.disposed || ctrl.signal.aborted || st.aborts.get(dirPath) !== ctrl) return;
      st.errors.delete(dirPath);
      st.entries.set(dirPath, payload);
      // Even in truncated listings, any path explicitly reported as non-dir
      // proves a previously cached directory at that path was replaced.
      for (const entry of payload.entries) {
        if (entry.kind === "dir") continue;
        if (
          st.entries.has(entry.path)
          || st.aborts.has(entry.path)
          || st.expanded.has(entry.path)
          || st.discoveredChildren.get(dirPath)?.has(entry.path)
        ) {
          this.evictTreeSubtree(st, entry.path, false);
        }
      }
      if (!payload.truncated) {
        // Authoritative complete listing: reconcile discoveredChildren AND all
        // cached/in-flight/expanded direct child directories strictly against
        // live `kind === "dir"` entries so deleted OR file-replaced directories
        // and their stale subtrees can never survive or repopulate after refresh.
        const presentDirs = new Set(payload.entries.filter((e) => e.kind === "dir").map((e) => e.path));
        const cleanParent = dirPath.replace(/\/+$/, "") || "/";
        const childPrefix = cleanParent === "/" ? "/" : `${cleanParent}/`;
        const isDirectChild = (p: string): boolean => {
          if (!p.startsWith(childPrefix)) return false;
          const rest = p.slice(childPrefix.length);
          return rest.length > 0 && !rest.includes("/");
        };
        const staleDirectChildren = new Set<string>();
        const kids = st.discoveredChildren.get(dirPath);
        if (kids) {
          for (const childPath of Array.from(kids)) {
            if (!presentDirs.has(childPath)) {
              kids.delete(childPath);
              staleDirectChildren.add(childPath);
            }
          }
          if (kids.size === 0) st.discoveredChildren.delete(dirPath);
        }
        for (const cachedDir of st.entries.keys()) {
          if (isDirectChild(cachedDir) && !presentDirs.has(cachedDir)) staleDirectChildren.add(cachedDir);
        }
        for (const inflightDir of st.aborts.keys()) {
          if (isDirectChild(inflightDir) && !presentDirs.has(inflightDir)) staleDirectChildren.add(inflightDir);
        }
        for (const expandedDir of st.expanded) {
          if (isDirectChild(expandedDir) && !presentDirs.has(expandedDir)) staleDirectChildren.add(expandedDir);
        }
        for (const staleChild of staleDirectChildren) {
          this.evictTreeSubtree(st, staleChild, false);
        }
      }
      if (payload.truncated && this.activeRealm === realm && this.activePath === dirPath) {
        this.showBanner(`Showing first ${payload.entries.length} entries (directory truncated).`, "warn");
      }
    } catch (err) {
      if (this.disposed || ctrl.signal.aborted || st.aborts.get(dirPath) !== ctrl || (err instanceof DOMException && err.name === "AbortError")) return;
      if (!silent || !st.entries.has(dirPath)) {
        st.errors.set(dirPath, "Failed to load folder.");
      }
    } finally {
      if (st.aborts.get(dirPath) === ctrl) {
        st.aborts.delete(dirPath);
        st.loading.delete(dirPath);
        if (!suppressRender) this.scheduleTreeRender(realm);
      }
    }
  }

  private toggleTreeDir(realm: string, dirPath: string, root: FileRoot): void {
    if (this.treePanel.hidden || (this.treeRenderedRealm && this.treeRenderedRealm !== realm)) return;
    // Invalidate any slower in-flight `open()` stat and fully re-initialize
    // directory navigation state for `realm` so mixed-realm/stale-line state is impossible.
    this.requestSeq += 1;
    this.abortController?.abort();
    this.abortController = undefined;
    this.activeRealm = realm;
    if (this.realmSelect) this.realmSelect.value = realm;
    if (this.realmBadge) this.realmBadge.textContent = realm;
    this.activeFileKind = "dir";
    this.activeLine = undefined;
    this.activeEndLine = undefined;
    this.gutterAnchorLine = undefined;
    this.dirFilterInput = this.treeFilterInput;

    const st = this.getTreeState(realm);
    st.selectedPath = dirPath;
    const q = st.filterQuery.trim().toLowerCase();
    const currentlyExpanded = q
      ? (!st.filterCollapsed.has(dirPath) && (st.expanded.has(dirPath) || this.treeHasMatchingLoadedDescendant(st, dirPath, q)))
      : st.expanded.has(dirPath);
    if (currentlyExpanded) {
      if (q) {
        // Keep filtered collapse overrides separate from persistent expanded state
        // AND keep any in-flight first listing alive so clearing the filter does
        // not strand an expanded folder without data.
        st.filterCollapsed.add(dirPath);
      } else {
        st.expanded.delete(dirPath);
        st.aborts.get(dirPath)?.abort();
        st.aborts.delete(dirPath);
        st.loading.delete(dirPath);
      }
    } else {
      st.filterCollapsed.delete(dirPath);
      st.expanded.add(dirPath);
    }
    this.activePath = dirPath;
    this.activeParentPath = computeParentWithinRoot(root.path, dirPath);
    this.copyPathBtn.disabled = false;
    this.recordHistory(this.currentLocation, "push");
    this.syncNavButtons();
    this.renderBreadcrumbs(root.label, root.path, dirPath);
    this.options.onLocationChanged?.(this.currentLocation);
    this.renderTree(realm);
    if (!currentlyExpanded) {
      if (!st.entries.has(dirPath)) {
        void this.loadTreeDir(realm, dirPath);
      } else {
        // Stale-while-revalidate: keep cached rows visible and refresh quietly.
        void this.loadTreeDir(realm, dirPath, true, true, true);
      }
    }
  }

  private async refreshTree(realm: string): Promise<void> {
    const st = this.getTreeState(realm);
    const expandedDirs = Array.from(st.expanded);
    st.errors.clear();
    // Batch all expanded-folder fetches with suppressRender=true so refreshing
    // N directories triggers a SINGLE tree rebuild instead of N full renders.
    await Promise.all(expandedDirs.map((dirPath) => this.loadTreeDir(realm, dirPath, true, false, true, true)));
    if (!this.disposed && this.activeRealm === realm && !this.treePanel.hidden && this.treeRenderedRealm === realm) {
      // Read live scrollTop right before rendering so user scrolling during a
      // slow refresh is preserved instead of snapping back.
      const currentScroll = this.body.scrollTop;
      this.renderTree(realm);
      this.body.scrollTop = currentScroll;
    }
  }

  private treeHasMatchingLoadedDescendant(st: RealmTreeState, dirPath: string, q: string): boolean {
    const seen = new Set<string>();
    const payload = st.entries.get(dirPath);
    if (payload) {
      for (const entry of payload.entries) {
        seen.add(entry.path);
        if (entry.name.toLowerCase().includes(q)) return true;
        if (entry.kind === "dir" && this.treeHasMatchingLoadedDescendant(st, entry.path, q)) {
          return true;
        }
      }
    }
    const discovered = st.discoveredChildren.get(dirPath);
    if (discovered) {
      for (const childPath of discovered) {
        if (seen.has(childPath)) continue;
        const slash = childPath.lastIndexOf("/");
        const name = slash >= 0 ? childPath.slice(slash + 1) : childPath;
        if (name.toLowerCase().includes(q)) return true;
        if (this.treeHasMatchingLoadedDescendant(st, childPath, q)) return true;
      }
    }
    return false;
  }

  private treeSubtreeMatchesFilter(st: RealmTreeState, dirPath: string, label: string, q: string): boolean {
    if (label.toLowerCase().includes(q)) return true;
    return this.treeHasMatchingLoadedDescendant(st, dirPath, q);
  }

  private renderTree(realm: string): void {
    const roots = this.rootsCache.get(realm) ?? [];
    const st = this.getTreeState(realm);
    const q = st.filterQuery.trim().toLowerCase();
    const activeEl = this.doc.activeElement;
    const focusedPath = activeEl instanceof HTMLElement && this.treeListEl.contains(activeEl)
      ? activeEl.dataset.path
      : undefined;

    this.treeListEl.replaceChildren();
    let renderedCount = 0;

    const buildFolderNode = (
      label: string,
      dirPath: string,
      root: FileRoot,
      isRoot: boolean,
      level: number,
      metaText?: string,
    ): HTMLLIElement | undefined => {
      if (q && !this.treeSubtreeMatchesFilter(st, dirPath, label, q)) {
        return undefined;
      }
      const isExpanded = q
        ? (!st.filterCollapsed.has(dirPath) && (st.expanded.has(dirPath) || this.treeHasMatchingLoadedDescendant(st, dirPath, q)))
        : st.expanded.has(dirPath);
      const li = el("li", "persea-fb__tree-node", undefined, this.doc);
      li.setAttribute("role", "none");

      const row = el(
        "button",
        `persea-fb__dir-row persea-fb__dir-row--dir persea-fb__tree-row${isRoot ? " persea-fb__tree-row--root" : ""}`,
        undefined,
        this.doc,
      );
      row.type = "button";
      row.setAttribute("role", "treeitem");
      row.setAttribute("aria-level", String(level));
      row.setAttribute("aria-expanded", String(isExpanded));
      row.setAttribute("aria-selected", String(st.selectedPath === dirPath));
      row.dataset.path = dirPath;
      row.dataset.kind = "dir";
      if (isRoot) row.dataset.root = "true";
      if (st.selectedPath === dirPath) row.dataset.selected = "true";
      row.title = dirPath;

      const nameWrap = el("span", "persea-fb__dir-name persea-fb__tree-label", undefined, this.doc);
      nameWrap.append(
        chevronIcon("persea-fb__tree-chevron", this.doc),
        workspaceFolderIcon(isExpanded ? "open" : "closed", "persea-fb__tree-icon", this.doc),
        el("span", "persea-fb__tree-name", label, this.doc),
      );

      const meta = el("span", "persea-fb__dir-meta", undefined, this.doc);
      if (isRoot) {
        meta.textContent = dirPath;
      } else {
        const cached = st.entries.get(dirPath);
        meta.textContent = cached ? `${cached.entries.length}` : (metaText ?? "");
      }

      row.append(nameWrap, meta);
      row.addEventListener("click", () => {
        this.toggleTreeDir(realm, dirPath, root);
      });
      li.append(row);
      renderedCount += 1;

      if (isExpanded) {
        const group = this.doc.createElement("ul");
        group.className = "persea-fb__tree-group";
        group.setAttribute("role", "group");

        if (st.loading.has(dirPath)) {
          const loadingLi = el("li", "persea-fb__tree-status", "Loading\u2026", this.doc);
          loadingLi.setAttribute("role", "none");
          group.append(loadingLi);
        } else if (st.errors.has(dirPath)) {
          const errLi = el("li", "persea-fb__tree-status persea-fb__tree-status--error", undefined, this.doc);
          errLi.setAttribute("role", "none");
          const retryBtn = el("button", "persea-fb__btn", "Retry", this.doc);
          retryBtn.type = "button";
          retryBtn.addEventListener("click", () => {
            void this.loadTreeDir(realm, dirPath, true);
          });
          errLi.append(el("span", undefined, st.errors.get(dirPath)!, this.doc), retryBtn);
          group.append(errLi);
        } else {
          const payload = st.entries.get(dirPath);
          if (!payload) {
            const loadingLi = el("li", "persea-fb__tree-status", "Loading\u2026", this.doc);
            loadingLi.setAttribute("role", "none");
            group.append(loadingLi);
          } else if (payload.entries.length === 0) {
            const emptyLi = el("li", "persea-fb__tree-status", "Empty folder", this.doc);
            emptyLi.setAttribute("role", "none");
            group.append(emptyLi);
          } else {
            const dirLabelMatches = q !== "" && label.toLowerCase().includes(q);
            const renderedChildPaths = new Set<string>();
            for (const entry of payload.entries) {
              renderedChildPaths.add(entry.path);
              if (entry.kind === "dir") {
                if (q && !dirLabelMatches && !this.treeSubtreeMatchesFilter(st, entry.path, entry.name, q)) {
                  continue;
                }
                const age = formatModTime(entry.mod_time);
                const child = buildFolderNode(entry.name, entry.path, root, false, level + 1, age);
                if (child) group.append(child);
                continue;
              }
              if (q && !dirLabelMatches && !entry.name.toLowerCase().includes(q)) {
                continue;
              }
              const childLi = el("li", "persea-fb__tree-node", undefined, this.doc);
              childLi.setAttribute("role", "none");
              if (entry.kind === "other") {
                const otherRow = el("div", "persea-fb__dir-row persea-fb__dir-row--other persea-fb__tree-row", undefined, this.doc);
                otherRow.dataset.path = entry.path;
                const otherName = el("span", "persea-fb__dir-name persea-fb__tree-label", undefined, this.doc);
                const spacer = el("span", "persea-fb__tree-spacer", undefined, this.doc);
                spacer.setAttribute("aria-hidden", "true");
                otherName.append(spacer, fileDocIcon("persea-fb__tree-icon", this.doc), el("span", "persea-fb__tree-name", entry.name, this.doc));
                otherRow.append(otherName, el("span", "persea-fb__dir-meta", "unreadable", this.doc));
                childLi.append(otherRow);
              } else {
                const fileRow = el("button", "persea-fb__dir-row persea-fb__dir-row--file persea-fb__tree-row", undefined, this.doc);
                fileRow.type = "button";
                fileRow.setAttribute("role", "treeitem");
                fileRow.setAttribute("aria-level", String(level + 1));
                fileRow.setAttribute("aria-selected", String(st.selectedPath === entry.path));
                fileRow.dataset.path = entry.path;
                fileRow.dataset.kind = "file";
                if (st.selectedPath === entry.path) fileRow.dataset.selected = "true";
                fileRow.title = entry.path;
                const fileName = el("span", "persea-fb__dir-name persea-fb__tree-label", undefined, this.doc);
                const spacer = el("span", "persea-fb__tree-spacer", undefined, this.doc);
                spacer.setAttribute("aria-hidden", "true");
                fileName.append(spacer, fileDocIcon("persea-fb__tree-icon", this.doc), el("span", "persea-fb__tree-name", entry.name, this.doc));
                const metaParts = [formatByteSize(entry.size)];
                const age = formatModTime(entry.mod_time);
                if (age) metaParts.push(age);
                fileRow.append(fileName, el("span", "persea-fb__dir-meta", metaParts.join(" \u00b7 "), this.doc));
                fileRow.addEventListener("click", () => {
                  if (this.treePanel.hidden || this.treeRenderedRealm !== realm) return;
                  st.selectedPath = entry.path;
                  void this.open({ realm, path: entry.path });
                });
                childLi.append(fileRow);
              }
              group.append(childLi);
              renderedCount += 1;
            }
            // Render any explicitly discovered direct children (e.g. deep-linked
            // folders past a truncation cap or created after parent was cached)
            // independently of whether the child is currently expanded.
            const discovered = st.discoveredChildren.get(dirPath);
            if (discovered) {
              for (const childPath of discovered) {
                if (renderedChildPaths.has(childPath)) continue;
                const slash = childPath.lastIndexOf("/");
                const childName = slash >= 0 ? childPath.slice(slash + 1) : childPath;
                if (q && !dirLabelMatches && !this.treeSubtreeMatchesFilter(st, childPath, childName, q)) {
                  continue;
                }
                renderedChildPaths.add(childPath);
                const child = buildFolderNode(childName, childPath, root, false, level + 1);
                if (child) group.append(child);
              }
            }
            if (payload.truncated) {
              const truncLi = el(
                "li",
                "persea-fb__tree-status persea-fb__tree-status--warn",
                `Showing first ${payload.entries.length} entries (truncated)`,
                this.doc,
              );
              truncLi.setAttribute("role", "none");
              group.append(truncLi);
            }
          }
        }
        li.append(group);
      }
      return li;
    };

    for (const root of roots) {
      const node = buildFolderNode(root.label, root.path, root, true, 1);
      if (node) this.treeListEl.append(node);
    }

    if (renderedCount === 0) {
      const emptyLi = el(
        "li",
        "persea-fb__tree-status",
        q ? "No matches in loaded folders." : "No configured roots.",
        this.doc,
      );
      emptyLi.setAttribute("role", "none");
      this.treeListEl.append(emptyLi);
    }

    // Roving tabindex per WAI-ARIA tree pattern so Tab enters/exits cleanly.
    const treeItems = Array.from(this.treeListEl.querySelectorAll<HTMLButtonElement>('button[role="treeitem"]'));
    const tabStop = (focusedPath ? treeItems.find((b) => b.dataset.path === focusedPath) : undefined)
      ?? treeItems.find((b) => b.dataset.selected === "true")
      ?? treeItems[0];
    for (const item of treeItems) {
      item.tabIndex = item === tabStop ? 0 : -1;
    }

    if (focusedPath) {
      const sameBtn = treeItems.find((b) => b.dataset.path === focusedPath);
      sameBtn?.focus({ preventScroll: true });
    }
  }

  private handleTreeKeyDown(event: KeyboardEvent): void {
    const target = event.target;
    if (!(target instanceof HTMLButtonElement) || target.getAttribute("role") !== "treeitem") return;
    const items = Array.from(this.treeListEl.querySelectorAll<HTMLButtonElement>('button[role="treeitem"]'));
    const idx = items.indexOf(target);
    if (idx < 0) return;

    const moveFocus = (next: HTMLButtonElement | undefined): void => {
      if (!next || next === target) return;
      target.tabIndex = -1;
      next.tabIndex = 0;
      next.focus();
    };

    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveFocus(items[Math.min(items.length - 1, idx + 1)]);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      moveFocus(items[Math.max(0, idx - 1)]);
    } else if (event.key === "ArrowRight") {
      if (target.dataset.kind !== "dir") return;
      event.preventDefault();
      if (target.getAttribute("aria-expanded") !== "true") {
        target.click();
      } else {
        const firstChild = target.parentElement?.querySelector<HTMLButtonElement>(':scope > ul[role="group"] button[role="treeitem"]');
        moveFocus(firstChild ?? undefined);
      }
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      if (target.dataset.kind === "dir" && target.getAttribute("aria-expanded") === "true") {
        target.click();
      } else {
        const parentGroup = target.closest('ul[role="group"]');
        const parentItem = parentGroup?.parentElement?.querySelector<HTMLButtonElement>(':scope > button[role="treeitem"]');
        moveFocus(parentItem ?? undefined);
      }
    }
  }

  private async readErrorBody(resp: Response): Promise<{ code: string; error: string }> {
    try {
      const body = (await resp.json()) as { code?: string; error?: string };
      return { code: body.code || "error", error: body.error || `Request failed (${resp.status})` };
    } catch {
      return { code: "error", error: `Request failed (${resp.status})` };
    }
  }

  private async renderErrorWithRoots(
    realm: string,
    code: string,
    message: string,
    seq: number,
    signal: AbortSignal,
  ): Promise<void> {
    if (this.isStale(seq) || signal.aborted) return;
    this.showDocSurface();
    if (this.isExpiredAttachment(code)) {
      this.renderExpiredAttachment();
      return;
    }
    this.renderSingleBreadcrumb(this.activePath || "Unavailable");
    const box = el("div", "persea-fb__notice", undefined, this.doc);
    const title = code === "outside_roots"
      ? "Path is outside configured file-browser roots"
      : code === "not_found"
        ? "File or directory not found"
        : message;
    box.append(el("p", "persea-fb__notice-title", title, this.doc));
    if (this.activePath) {
      box.append(el("code", "persea-fb__notice-path", this.activePath, this.doc));
    }
    try {
      const roots = await this.fetchRoots(realm, signal);
      if (this.isStale(seq) || signal.aborted) return;
      if (roots.length > 0) {
        box.append(el("p", "persea-fb__notice-sub", "Configured roots for this realm:", this.doc));
        const chips = el("div", "persea-fb__root-chips", undefined, this.doc);
        for (const r of roots) {
          const btn = el("button", "persea-fb__btn", `${r.label} (${r.path})`, this.doc);
          btn.type = "button";
          btn.addEventListener("click", () => {
            void this.open({ realm, path: r.path });
          });
          chips.append(btn);
        }
        box.append(chips);
      }
    } catch {
      // keep error notice clean even if roots probe failed
    }
    if (this.isStale(seq) || signal.aborted) return;
    this.docContent.replaceChildren(box);
  }

  private isExpiredAttachment(errorCode: string): boolean {
    return errorCode === "not_found" && isStagedAttachmentPath(this.activePath, this.activeRealm);
  }

  private renderExpiredAttachment(): void {
    // The server may drop a file before its time to make room, so a composer
    // can still hold this path and offer to insert it.
    publishStagedFileMissing(this.activePath);
    this.activeStaged = undefined;
    this.resetFileButtons();
    const name = stagedFileName(this.activePath) ?? this.activePath.slice(this.activePath.lastIndexOf("/") + 1);
    this.renderSingleBreadcrumb(name);
    const box = el("div", "persea-fb__notice", undefined, this.doc);
    box.append(
      el("p", "persea-fb__notice-title", "This attachment has expired", this.doc),
      el("p", "persea-fb__notice-sub", `${name} is no longer on the server. Attached files are temporary; attach it again if you still need it.`, this.doc),
    );
    this.docContent.replaceChildren(box);
  }

  private renderImagePreview(realm: string, stat: FileStat, mime: string, totalBytes: number): void {
    this.activeFileKind = "image";
    this.activeViewMode = "fit";
    this.showLangBadge(imageSubtypeLabel(mime));

    if (stat.max_inline_bytes && totalBytes > stat.max_inline_bytes) {
      this.renderOversizeMediaNotice(
        realm,
        stat,
        `Image exceeds the inline preview limit (${formatByteSize(stat.max_inline_bytes)})`,
        totalBytes,
      );
      return;
    }

    const wrap = el("div", "persea-fb__image-wrap", undefined, this.doc);
    const img = this.doc.createElement("img");
    img.className = "persea-fb__image";
    img.alt = stat.name;
    const meta = el("p", "persea-fb__image-meta", `${stat.name} \u00b7 ${formatByteSize(totalBytes)}`, this.doc);

    const updateDims = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        meta.textContent = `${stat.name} \u00b7 ${img.naturalWidth} \u00d7 ${img.naturalHeight} \u00b7 ${formatByteSize(totalBytes)}`;
      }
    };
    img.addEventListener("load", updateDims);
    img.addEventListener("error", () => {
      if (this.disposed) return;
      meta.textContent = `${stat.name} \u00b7 preview unavailable in this browser (use Download)`;
    });
    img.src = buildFileRawUrl(realm, stat.path);
    if (img.complete) updateDims();

    this.activeImageEl = img;
    this.activeImageWrapEl = wrap;
    this.viewToggleBtn.hidden = false;
    this.syncViewToggleButton();

    wrap.append(img, meta);
    this.docContent.replaceChildren(wrap);
  }

  private isCoarseMobileViewport(): boolean {
    try {
      return Boolean(this.win.matchMedia?.("(pointer: coarse)").matches && this.win.innerWidth < 720);
    } catch {
      return false;
    }
  }

  private renderPdfPreview(realm: string, stat: FileStat, totalBytes: number): void {
    this.activeFileKind = "pdf";
    this.showLangBadge("PDF");

    if (stat.max_inline_bytes && totalBytes > stat.max_inline_bytes) {
      this.renderOversizeMediaNotice(
        realm,
        stat,
        `PDF exceeds the inline preview limit (${formatByteSize(stat.max_inline_bytes)})`,
        totalBytes,
      );
      return;
    }

    const coarseMobile = this.isCoarseMobileViewport();
    this.activePdfState = Object.freeze({ realm, stat, totalBytes, coarseMobile });
    const pdfUrl = buildFileRawUrl(realm, stat.path, { inlinePdf: true });
    const wrap = el("div", "persea-fb__pdf-wrap", undefined, this.doc);
    const bar = el("div", "persea-fb__pdf-bar", undefined, this.doc);
    bar.append(el("span", "persea-fb__pdf-meta", `${stat.name} \u00b7 ${formatByteSize(totalBytes)}`, this.doc));
    const openPdfLink = el("a", "persea-fb__btn persea-fb__pdf-open", "Open PDF \u2197", this.doc);
    openPdfLink.href = pdfUrl;
    openPdfLink.target = "_blank";
    openPdfLink.rel = "noopener noreferrer";
    bar.append(openPdfLink);
    wrap.append(bar);

    if (coarseMobile) {
      const card = el("div", "persea-fb__notice", undefined, this.doc);
      card.append(
        el("p", "persea-fb__notice-title", "PDF document ready", this.doc),
        el(
          "p",
          "persea-fb__notice-sub",
          "Mobile browsers scroll multi-page PDFs best in their native viewer. Tap Open PDF to view with full pinch-zoom, or download a copy.",
          this.doc,
        ),
      );
      const actions = el("div", "persea-fb__root-chips", undefined, this.doc);
      const nativeOpen = el("a", "persea-fb__btn persea-fb__pdf-open", "Open PDF \u2197", this.doc);
      nativeOpen.href = pdfUrl;
      nativeOpen.target = "_blank";
      nativeOpen.rel = "noopener noreferrer";
      actions.append(nativeOpen);
      if (!stat.max_download_bytes || totalBytes <= stat.max_download_bytes) {
        const dl = el("a", "persea-fb__btn persea-fb__download", "Download PDF", this.doc);
        dl.href = buildFileRawUrl(realm, stat.path, { download: true });
        dl.setAttribute("download", stat.name);
        actions.append(dl);
      }
      card.append(actions);
      wrap.append(card);
    } else {
      const frame = this.doc.createElement("iframe");
      frame.className = "persea-fb__pdf";
      frame.title = stat.name;
      frame.src = pdfUrl;
      wrap.append(frame);
    }

    this.docContent.replaceChildren(wrap);
  }

  private renderOversizeMediaNotice(realm: string, stat: FileStat, title: string, totalBytes: number): void {
    const box = el("div", "persea-fb__notice", undefined, this.doc);
    box.append(
      el("p", "persea-fb__notice-title", title, this.doc),
      el("p", "persea-fb__notice-sub", `${stat.name} \u00b7 ${formatByteSize(totalBytes)}`, this.doc),
    );
    if (stat.max_download_bytes && totalBytes > stat.max_download_bytes) {
      box.append(
        el(
          "p",
          "persea-fb__notice-sub",
          `File also exceeds the configured download limit (${formatByteSize(stat.max_download_bytes)}).`,
          this.doc,
        ),
      );
    } else {
      const dl = el("a", "persea-fb__btn persea-fb__download", "Download file", this.doc);
      dl.href = buildFileRawUrl(realm, stat.path, { download: true });
      dl.setAttribute("download", stat.name);
      box.append(dl);
    }
    this.docContent.replaceChildren(box);
  }

  private renderBinaryNotice(realm: string, stat: FileStat, totalBytes: number): void {
    this.activeFileKind = "binary";
    const box = el("div", "persea-fb__notice", undefined, this.doc);
    box.append(
      el("p", "persea-fb__notice-title", "Binary file \u2014 inline preview is disabled", this.doc),
      el("p", "persea-fb__notice-sub", `${stat.name} \u00b7 ${formatByteSize(totalBytes)}`, this.doc),
    );
    if (stat.max_download_bytes && totalBytes > stat.max_download_bytes) {
      box.append(
        el(
          "p",
          "persea-fb__notice-sub",
          `File exceeds the configured download limit (${formatByteSize(stat.max_download_bytes)}).`,
          this.doc,
        ),
      );
    } else {
      const dl = el("a", "persea-fb__btn persea-fb__download", "Download file", this.doc);
      dl.href = buildFileRawUrl(realm, stat.path, { download: true });
      dl.setAttribute("download", stat.name);
      box.append(dl);
    }
    this.docContent.replaceChildren(box);
  }

  private async loadFile(realm: string, stat: FileStat, seq: number, signal: AbortSignal): Promise<void> {
    const canDownload = !stat.max_download_bytes || stat.size <= stat.max_download_bytes;
    this.downloadLink.href = buildFileRawUrl(realm, stat.path, { download: true });
    this.downloadLink.setAttribute("download", stat.name);
    this.downloadLink.hidden = !canDownload;

    // Fast single-fetch path using server-side 512-byte magic sniff from /api/files/stat.
    const sniffed = (stat.sniffed_mime ?? "").toLowerCase();
    if (sniffed.startsWith("image/")) {
      this.renderImagePreview(realm, stat, sniffed, stat.size);
      return;
    }
    if (sniffed === "application/pdf") {
      this.renderPdfPreview(realm, stat, stat.size);
      return;
    }
    if (stat.is_binary === true) {
      this.renderBinaryNotice(realm, stat, stat.size);
      return;
    }

    const rawResp = await this.fetchImpl(buildFileRawUrl(realm, stat.path, { inlineText: true }), {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      signal,
    });
    if (this.isStale(seq) || signal.aborted) return;
    if (!rawResp.ok) {
      const errInfo = await this.readErrorBody(rawResp);
      if (this.isStale(seq) || signal.aborted) return;
      if (this.isExpiredAttachment(errInfo.code)) this.renderExpiredAttachment();
      else this.renderEmpty(errInfo.error);
      return;
    }

    const contentType = (rawResp.headers.get("Content-Type") || "").toLowerCase();
    const truncated = rawResp.headers.get("X-Persea-File-Truncated") === "true";
    const isBinary = rawResp.headers.get("X-Persea-File-Binary") === "true";
    const totalBytes = Number(rawResp.headers.get("X-Persea-File-Total-Bytes") || stat.size);

    // Compatibility fallback if a broker/fixture omitted sniffed_mime on stat.
    if (/^image\/(?:png|jpeg|gif|webp|bmp|x-icon|avif)\b/.test(contentType)) {
      void rawResp.body?.cancel();
      if (this.isStale(seq)) return;
      this.renderImagePreview(realm, stat, contentType, totalBytes);
      return;
    }
    if (contentType.startsWith("application/pdf")) {
      void rawResp.body?.cancel();
      if (this.isStale(seq)) return;
      this.renderPdfPreview(realm, stat, totalBytes);
      return;
    }
    if (isBinary) {
      this.renderBinaryNotice(realm, stat, totalBytes);
      return;
    }

    const rawBuf = await rawResp.arrayBuffer();
    if (this.isStale(seq)) return;
    const rawBytes = new Uint8Array(rawBuf);
    const hasBom = rawBytes.length >= 3 && rawBytes[0] === 0xef && rawBytes[1] === 0xbb && rawBytes[2] === 0xbf;
    this.activeFileBomBytes = hasBom ? 3 : 0;
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(hasBom ? rawBytes.subarray(3) : rawBytes);
    if (!truncated) {
      this.activeFileSha256 = await sha256HexBytes(rawBytes);
      if (this.isStale(seq)) return;
    } else {
      this.activeFileSha256 = undefined;
    }

    this.activePreviewText = text;
    this.activeTextTruncated = truncated;
    this.activeFileName = stat.name;
    if (truncated) {
      this.activeTruncationBanner = `Preview truncated at ${formatByteSize(rawBytes.length)} of ${formatByteSize(totalBytes)}. Use Download for the full file.`;
      this.showBanner(this.activeTruncationBanner, "warn");
      this.copyContentBtn.hidden = false;
      this.copyContentBtn.disabled = true;
      this.copyContentBtn.title = "Copy contents is disabled for truncated previews \u2014 use Download";
    } else {
      this.copyContentBtn.hidden = false;
      this.copyContentBtn.disabled = false;
      this.copyContentBtn.title = "Copy full file contents to this device";
    }

    const editLimit = stat.staged?.edit_max_bytes;
    if (editLimit) this.offerTextEdit(editLimit, totalBytes, truncated ? undefined : rawBytes);

    const serverSyntaxLang = rawResp.headers.get("X-Persea-File-Syntax-Lang") || undefined;
    const detectAvailable = rawResp.headers.get("X-Persea-File-Detect-Available") === "true";
    this.activeHighlightLang = detectHighlightLanguage(stat.name, text.slice(0, 512), serverSyntaxLang);
    if (this.activeHighlightLang) {
      this.showLangBadge(highlightLanguageLabel(this.activeHighlightLang, stat.name));
    }

    const csvKind = isCsvOrTsvFilename(stat.name);
    if (isMarkdownFilename(stat.name)) {
      this.activeFileKind = "markdown";
      this.activeViewMode = this.activeLine ? "plain" : "rendered";
      this.viewToggleBtn.hidden = false;
    } else if (csvKind) {
      this.activeFileKind = csvKind;
      this.showLangBadge(csvKind.toUpperCase());
      this.activeViewMode = this.activeLine ? "plain" : "table";
      this.viewToggleBtn.hidden = false;
    } else if (isJsonFilename(stat.name) && !truncated && text.length <= MAX_PRETTY_JSON_CHARS) {
      this.activeFileKind = "json";
      const pretty = formatJsonPreservingTokens(text, MAX_PRETTY_JSON_LINES, MAX_PRETTY_JSON_CHARS);
      if (pretty && pretty !== text.trim()) {
        this.activePrettyJsonText = pretty;
        const lineCount = text.split("\n").length;
        this.activeViewMode = !this.activeLine && lineCount <= 2 && text.length > 120 ? "pretty" : "plain";
        this.viewToggleBtn.hidden = false;
      } else {
        this.activeViewMode = "plain";
      }
    } else {
      this.activeFileKind = "text";
      this.activeViewMode = "plain";
    }

    this.findBtn.hidden = false;
    this.addNoteBtn.hidden = !this.isReviewableTextFile();
    this.syncViewToggleButton();
    this.renderCurrentText(text);
    if (this.isReviewableTextFile()) this.loadReviewNotesForActiveFile(seq, signal);

    if (!this.activeHighlightLang && detectAvailable && this.activeFileKind === "text") {
      void this.detectLanguageAsync(realm, stat.path, stat.name, seq, signal);
    }
  }

  private async detectLanguageAsync(
    realm: string,
    filePath: string,
    fileName: string,
    seq: number,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      const resp = await this.fetchImpl(
        `/api/files/detect?realm=${encodeURIComponent(realm)}&path=${encodeURIComponent(filePath)}`,
        { method: "GET", cache: "no-store", credentials: "same-origin", signal },
      );
      if (this.isStale(seq) || !resp.ok) return;
      const data = (await resp.json()) as { syntax_language?: string };
      if (this.isStale(seq)) return;
      const detected = detectHighlightLanguage("", undefined, data.syntax_language);
      if (!detected || this.activeHighlightLang) return;
      this.activeHighlightLang = detected;
      this.showLangBadge(highlightLanguageLabel(detected, fileName));
      if (this.activeCodeLines.length > 0 && this.activeCodeChunkEls.length > 0) {
        this.startProgressiveCodeHighlighting(this.activeCodeLines, detected);
      }
    } catch {
      // Optional content detection is strictly best-effort.
    }
  }

  private toggleViewMode(): void {
    if (this.activeFileKind === "image") {
      this.activeViewMode = this.activeViewMode === "actual" ? "fit" : "actual";
      const actual = this.activeViewMode === "actual";
      this.activeImageEl?.classList.toggle("persea-fb__image--actual", actual);
      this.activeImageWrapEl?.classList.toggle("persea-fb__image-wrap--actual", actual);
      this.syncViewToggleButton();
      return;
    }
    if (this.activeFileKind === "markdown"
      || this.activeFileKind === "csv"
      || this.activeFileKind === "tsv"
      || (this.activeFileKind === "json" && this.activePrettyJsonText !== undefined)) {
      if (!this.guardReviewDraft(() => this.toggleViewMode())) return;
    }
    if (this.activeFileKind === "markdown") {
      this.activeViewMode = this.activeViewMode === "rendered" ? "plain" : "rendered";
    } else if (this.activeFileKind === "csv" || this.activeFileKind === "tsv") {
      this.activeViewMode = this.activeViewMode === "table" ? "plain" : "table";
    } else if (this.activeFileKind === "json" && this.activePrettyJsonText !== undefined) {
      this.activeViewMode = this.activeViewMode === "pretty" ? "plain" : "pretty";
    } else {
      return;
    }
    if (this.activeViewMode === "rendered" || this.activeViewMode === "table") {
      this.closeFindBar(false);
    }
    this.syncViewToggleButton();
    this.renderCurrentText();
  }

  private syncViewToggleButton(): void {
    if (this.activeFileKind === "markdown"
      || this.activeFileKind === "csv"
      || this.activeFileKind === "tsv"
      || (this.activeFileKind === "json" && this.activePrettyJsonText !== undefined)) {
      if (!this.guardReviewDraft(() => this.toggleViewMode())) return;
    }
    if (this.activeFileKind === "markdown") {
      const rendered = this.activeViewMode === "rendered";
      this.viewToggleBtn.textContent = rendered ? "Raw" : "Rendered";
      this.viewToggleBtn.setAttribute("aria-pressed", String(rendered));
    } else if (this.activeFileKind === "csv" || this.activeFileKind === "tsv") {
      const table = this.activeViewMode === "table";
      this.viewToggleBtn.textContent = table ? "Raw" : "Table";
      this.viewToggleBtn.setAttribute("aria-pressed", String(table));
    } else if (this.activeFileKind === "json" && this.activePrettyJsonText !== undefined) {
      const pretty = this.activeViewMode === "pretty";
      this.viewToggleBtn.textContent = pretty ? "Raw" : "Pretty";
      this.viewToggleBtn.setAttribute("aria-pressed", String(pretty));
    } else if (this.activeFileKind === "image") {
      const actual = this.activeViewMode === "actual";
      this.viewToggleBtn.textContent = actual ? "Fit" : "100%";
      this.viewToggleBtn.setAttribute("aria-pressed", String(actual));
    }
  }

  private openRelativeLink(href: string): void {
    if (!this.activeRealm || !this.activePath) return;
    const resolved = resolveMarkdownLocalHref(this.activePath, href);
    if (!resolved) return;
    // Classify unnormalized `rawPath` first so encoded/raw traversal targeting
    // the Notes store (e.g. `<notesRoot>/other/%2e%2e/local/a.md`) fails closed.
    if (this.options.notesRoot) {
      const classified = classifyNotesPath(resolved.rawPath, this.activeRealm, {
        notesRoot: this.options.notesRoot,
        ...(this.options.noteRealms ? { noteRealms: this.options.noteRealms } : {}),
      });
      if (classified.kind === "restricted") {
        this.notify(restrictedNotesMessage(classified.reason));
        return;
      }
    }
    void this.open({
      realm: this.activeRealm,
      path: resolved.path,
      ...(resolved.line !== undefined ? { line: resolved.line } : {}),
      ...(resolved.endLine !== undefined ? { endLine: resolved.endLine } : {}),
    });
  }

  private renderCsvTable(text: string, kind: "csv" | "tsv"): void {
    const parsed = parseDelimitedTable(text, kind === "tsv" ? "\t" : ",", MAX_CSV_TABLE_ROWS);
    const wrap = el("div", "persea-fb__csv-wrap", undefined, this.doc);
    if (parsed.headers.length === 0) {
      wrap.append(el("p", "persea-fb__empty", "Empty table.", this.doc));
      this.docContent.replaceChildren(wrap);
      return;
    }
    const table = el("table", "persea-fb__csv-table", undefined, this.doc);
    const thead = this.doc.createElement("thead");
    const hr = this.doc.createElement("tr");
    for (const h of parsed.headers) {
      hr.append(el("th", undefined, h, this.doc));
    }
    thead.append(hr);
    table.append(thead);

    const tbody = this.doc.createElement("tbody");
    for (const r of parsed.rows) {
      const tr = this.doc.createElement("tr");
      for (const cell of r) {
        tr.append(el("td", undefined, cell, this.doc));
      }
      tbody.append(tr);
    }
    table.append(tbody);
    wrap.append(table);
    if (parsed.truncated) {
      const limits: string[] = [];
      if (parsed.truncatedRows) limits.push(`first ${MAX_CSV_TABLE_ROWS} data rows`);
      if (parsed.truncatedCols) limits.push(`first ${MAX_CSV_TABLE_COLS} columns`);
      wrap.append(el("p", "persea-fb__csv-note", `Showing ${limits.join(" and ")}. Switch to Raw or Download for the full file.`, this.doc));
    }
    this.activeCodeLines = [];
    this.activeCodeRowEls = [];
    this.docContent.replaceChildren(wrap);
    this.refreshReviewSurfaceAndHighlights();
  }

  private renderCurrentText(explicitText?: string): void {
    const rawText = explicitText ?? this.activePreviewText;
    if (rawText === undefined) return;
    this.clearLineNoticeBanner();
    this.syncViewToggleButton();

    if (this.activeFileKind === "markdown" && this.activeViewMode === "rendered") {
      this.resetCodeHighlightState();
      const article = el("article", "persea-fb__markdown persea-md", undefined, this.doc);
      article.append(renderSafeMarkdown(rawText, {
        doc: this.doc,
        onRelativeLink: (href) => this.openRelativeLink(href),
      }));
      this.activeCodeLines = [];
      this.activeCodeRowEls = [];
      this.activeCodeContentEls = [];
      this.activeCodeChunkEls = [];
      this.docContent.replaceChildren(article);
      this.refreshReviewSurfaceAndHighlights();
      const previewAbort = new AbortController();
      this.highlightAbort = previewAbort;
      const enhancement = {
        signal: previewAbort.signal,
        onEnhanced: () => {
          if (!this.disposed && this.docContent.contains(article)) {
            this.refreshReviewSurfaceAndHighlights();
          }
        },
      };
      this.mermaidHandle.client.enhanceContainer(this.docContent, enhancement);
      this.mathHandle.client.enhanceContainer(this.docContent, { ...enhancement, fitInline: true });
      return;
    }

    if ((this.activeFileKind === "csv" || this.activeFileKind === "tsv") && this.activeViewMode === "table") {
      this.resetCodeHighlightState();
      this.activeCodeContentEls = [];
      this.activeCodeChunkEls = [];
      this.renderCsvTable(rawText, this.activeFileKind);
      return;
    }

    this.resetCodeHighlightState();
    const displayText = this.activeFileKind === "json" && this.activeViewMode === "pretty" && this.activePrettyJsonText !== undefined
      ? this.activePrettyJsonText
      : rawText;

    const lines = displayText.replace(/\r\n?/g, "\n").split("\n");
    if (lines.length > 1 && lines[lines.length - 1] === "") {
      lines.pop();
    }

    const startLine = this.activeViewMode === "pretty" ? undefined : this.activeLine;
    const endLine = this.activeViewMode === "pretty" ? undefined : (this.activeEndLine ?? this.activeLine);

    const pre = el("div", "persea-fb__code", undefined, this.doc);
    const rowEls: HTMLElement[] = new Array(lines.length);
    const contentEls: HTMLElement[] = new Array(lines.length);
    const chunkEls: HTMLElement[] = [];
    let scrollTarget: HTMLElement | undefined;
    let scrollTargetChunkIdx = -1;

    for (let chunkIdx = 0, startIdx = 0; startIdx < lines.length; chunkIdx++, startIdx += CODE_CHUNK_LINES) {
      const endIdx = Math.min(lines.length, startIdx + CODE_CHUNK_LINES);
      const chunkEl = el(
        "div",
        chunkIdx >= 2 ? "persea-fb__code-chunk persea-fb__code-chunk--deferred" : "persea-fb__code-chunk",
        undefined,
        this.doc,
      );
      chunkEl.dataset.chunkIdx = String(chunkIdx);

      for (let idx = startIdx; idx < endIdx; idx++) {
        const lineNum = idx + 1;
        const lineText = lines[idx] ?? "";
        const row = el("div", "persea-fb__line", undefined, this.doc);
        row.dataset.line = String(lineNum);
        if (startLine !== undefined && endLine !== undefined && lineNum >= startLine && lineNum <= endLine) {
          row.classList.add("persea-fb__line--target");
          if (!scrollTarget) {
            scrollTarget = row;
            scrollTargetChunkIdx = chunkIdx;
          }
        }
        const gutter = el("button", "persea-fb__gutter", String(lineNum), this.doc);
        gutter.type = "button";
        gutter.setAttribute("aria-label", `Highlight line ${lineNum}`);
        gutter.addEventListener("click", (event) => {
          const anchor = event.shiftKey && this.gutterAnchorLine !== undefined
            ? this.gutterAnchorLine
            : lineNum;
          if (!event.shiftKey || this.gutterAnchorLine === undefined) {
            this.gutterAnchorLine = lineNum;
          }
          const rangeStart = Math.min(anchor, lineNum);
          const rangeEnd = Math.max(anchor, lineNum);
          for (const elRow of pre.querySelectorAll<HTMLElement>(".persea-fb__line--target")) {
            elRow.classList.remove("persea-fb__line--target");
          }
          for (const elRow of rowEls) {
            const n = Number(elRow.dataset.line);
            if (n >= rangeStart && n <= rangeEnd) elRow.classList.add("persea-fb__line--target");
          }
          // Pretty-printed JSON line numbers do not map to raw disk lines; keep highlight visual-only.
          if (this.activeViewMode !== "pretty") {
            this.clearLineNoticeBanner();
            this.activeLine = rangeStart;
            this.activeEndLine = rangeEnd;
            this.replaceCurrentHistoryEntry(this.currentLocation);
            this.options.onLocationChanged?.(this.currentLocation);
            this.syncSelectionNoteAffordance();
            if (!this.isDesktopInlineLayout() && this.isReviewableTextFile()) {
              this.showMobileLineActionBar(rangeStart, rangeEnd, row);
            }
          }
        });
        const content = el("span", "persea-fb__code-text", lineText || " ", this.doc);
        row.append(gutter, content);
        chunkEl.append(row);
        rowEls[idx] = row;
        contentEls[idx] = content;
      }
      pre.append(chunkEl);
      chunkEls.push(chunkEl);
    }

    this.activeCodeLines = lines;
    this.activeCodeRowEls = rowEls;
    this.activeCodeContentEls = contentEls;
    this.activeCodeChunkEls = chunkEls;
    if (scrollTargetChunkIdx >= 0) {
      for (let i = Math.max(0, scrollTargetChunkIdx - 1); i <= Math.min(chunkEls.length - 1, scrollTargetChunkIdx + 1); i++) {
        chunkEls[i]?.classList.remove("persea-fb__code-chunk--deferred");
      }
    }
    this.docContent.replaceChildren(pre);

    if (startLine !== undefined && !scrollTarget && lines.length > 0) {
      this.lineNoticeBannerActive = true;
      if (this.activeTextTruncated) {
        this.showBanner(
          `Line ${startLine} is beyond the preview limit (${lines.length.toLocaleString()} lines shown). Use Download for the full file.`,
          "warn",
        );
      } else {
        this.showBanner(
          `Line ${startLine} is past the end of this file (${lines.length.toLocaleString()} ${lines.length === 1 ? "line" : "lines"}).`,
          "info",
        );
      }
    }

    if (this.activeHighlightLang) {
      this.startProgressiveCodeHighlighting(lines, this.activeHighlightLang, startLine);
    }
    this.refreshReviewSurfaceAndHighlights();

    if (this.findOpen && this.findInput.value) {
      this.applyFindQuery(this.findInput.value);
    } else if (scrollTarget) {
      this.win.requestAnimationFrame(() => {
        scrollTarget?.scrollIntoView({ block: "center" });
      });
    }
  }

  private resetCodeHighlightState(): void {
    this.highlightGen += 1;
    this.highlightAbort?.abort();
    this.highlightAbort = undefined;
    this.mermaidHandle.client.cleanupContainer(this.docContent);
    this.mathHandle.client.cleanupContainer(this.docContent);
    this.chunkObserver?.disconnect();
    this.chunkObserver = undefined;
    if (this.reviewRefreshRafId !== undefined) {
      this.win.cancelAnimationFrame?.(this.reviewRefreshRafId);
      this.reviewRefreshRafId = undefined;
    }
    this.chunkFastPainted.clear();
    this.chunkWorkerPainted.clear();
    this.visibleCodeChunks.clear();
    this.deferredSelectionRows.clear();
    this.fastChunkStates = [];
    this.activeFastLang = undefined;
    this.activeWorkerTokens = undefined;
  }

  private isRowIntersectingSelection(row: HTMLElement): boolean {
    const sel = this.win.getSelection?.();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return false;
    try {
      const range = sel.getRangeAt(0);
      return range.intersectsNode(row);
    } catch {
      return false;
    }
  }

  private paintSingleCodeRow(idx: number, workerSpans?: readonly WorkerLineSpan[] | null, fastLang?: SyntaxLanguage, fastState?: HighlightState): HighlightState | undefined {
    const row = this.activeCodeRowEls[idx];
    const content = this.activeCodeContentEls[idx];
    const lineText = this.activeCodeLines[idx] ?? "";
    if (!row || !content) return fastState;

    if (this.isRowIntersectingSelection(row)) {
      this.deferredSelectionRows.add(idx);
      if (fastLang && fastState) {
        return lineText.length <= MAX_HIGHLIGHT_LINE_CHARS
          ? renderHighlightedLine(this.doc.createElement("span"), lineText, fastLang, fastState, this.doc)
          : fastState;
      }
      return fastState;
    }
    this.deferredSelectionRows.delete(idx);

    if (workerSpans !== undefined) {
      renderWorkerLineSpans(content, lineText, workerSpans, this.doc);
      return fastState;
    }
    if (fastLang && fastState) {
      if (lineText.length > MAX_HIGHLIGHT_LINE_CHARS) {
        content.textContent = lineText || " ";
        return fastState;
      }
      content.replaceChildren();
      return renderHighlightedLine(content, lineText, fastLang, fastState, this.doc);
    }
    return fastState;
  }

  private paintCodeChunk(chunkIdx: number): void {
    const startIdx = chunkIdx * CODE_CHUNK_LINES;
    const endIdx = Math.min(this.activeCodeLines.length, startIdx + CODE_CHUNK_LINES);
    if (startIdx >= endIdx) return;

    let mutated = false;
    if (this.activeWorkerTokens) {
      if (this.chunkWorkerPainted.has(chunkIdx)) return;
      this.chunkWorkerPainted.add(chunkIdx);
      for (let idx = startIdx; idx < endIdx; idx++) {
        this.paintSingleCodeRow(idx, this.activeWorkerTokens[idx] ?? null);
      }
      mutated = true;
    } else if (this.activeFastLang) {
      if (this.chunkFastPainted.has(chunkIdx)) return;
      this.chunkFastPainted.add(chunkIdx);
      let state = this.fastChunkStates[chunkIdx] ?? INITIAL_HIGHLIGHT_STATE;
      for (let idx = startIdx; idx < endIdx; idx++) {
        state = this.paintSingleCodeRow(idx, undefined, this.activeFastLang, state) ?? state;
      }
      mutated = true;
    }
    if (mutated) {
      // Always invalidate cached text-node index when DOM spans change so even
      // the first selection in a newly highlighted chunk never hits detached nodes.
      this.indexedSurface = undefined;
      if (this.activeReviewNotes.length > 0) {
        this.scheduleReviewHighlightRefresh();
      }
    }
  }

  private flushDeferredSelectionRows(): void {
    if (this.deferredSelectionRows.size === 0) return;
    let mutated = false;
    for (const idx of [...this.deferredSelectionRows]) {
      const row = this.activeCodeRowEls[idx];
      if (!row || !row.isConnected) {
        this.deferredSelectionRows.delete(idx);
        continue;
      }
      if (this.isRowIntersectingSelection(row)) continue;
      if (this.activeWorkerTokens) {
        this.paintSingleCodeRow(idx, this.activeWorkerTokens[idx] ?? null);
        mutated = true;
      } else if (this.activeFastLang) {
        const chunkIdx = Math.floor(idx / CODE_CHUNK_LINES);
        this.chunkFastPainted.delete(chunkIdx);
        this.paintCodeChunk(chunkIdx);
        mutated = true;
      }
    }
    if (mutated) {
      this.indexedSurface = undefined;
      if (this.activeReviewNotes.length > 0) {
        this.scheduleReviewHighlightRefresh();
      }
    }
  }

  private scheduleReviewHighlightRefresh(): void {
    if (this.reviewRefreshRafId !== undefined) return;
    this.reviewRefreshRafId = this.win.requestAnimationFrame(() => {
      this.reviewRefreshRafId = undefined;
      if (!this.disposed && this.activeReviewNotes.length > 0) {
        this.refreshReviewSurfaceAndHighlights();
      }
    });
  }

  private startProgressiveCodeHighlighting(lines: readonly string[], hljsLang: string, focusLine?: number): void {
    const gen = ++this.highlightGen;
    this.highlightAbort?.abort();
    const hlAbort = new AbortController();
    this.highlightAbort = hlAbort;
    this.chunkObserver?.disconnect();
    this.chunkObserver = undefined;
    this.chunkFastPainted.clear();
    this.chunkWorkerPainted.clear();
    this.visibleCodeChunks.clear();
    this.deferredSelectionRows.clear();
    this.activeWorkerTokens = undefined;

    const fastLang = toFastSyntaxLanguage(hljsLang);
    this.activeFastLang = fastLang;
    this.fastChunkStates = fastLang ? computeChunkHighlightStates(lines, fastLang, CODE_CHUNK_LINES) : [];

    // Paint initial fold (and target line chunk when deep-linked) immediately.
    const initialChunks = new Set<number>([0, 1]);
    if (focusLine && focusLine >= 1) {
      const focusChunk = Math.floor((focusLine - 1) / CODE_CHUNK_LINES);
      initialChunks.add(Math.max(0, focusChunk - 1));
      initialChunks.add(focusChunk);
      initialChunks.add(focusChunk + 1);
    }
    for (const c of initialChunks) {
      if (c >= 0 && c < this.activeCodeChunkEls.length) {
        this.visibleCodeChunks.add(c);
        if (fastLang) this.paintCodeChunk(c);
      }
    }

    const IO = (this.win as Window & typeof globalThis).IntersectionObserver;
    if (typeof IO === "function") {
      const observer = new IO(
        (entries: IntersectionObserverEntry[]) => {
          if (this.disposed || this.highlightGen !== gen) return;
          for (const entry of entries) {
            const idx = Number((entry.target as HTMLElement).dataset.chunkIdx);
            if (!Number.isSafeInteger(idx)) continue;
            if (entry.isIntersecting) {
              this.visibleCodeChunks.add(idx);
              this.paintCodeChunk(idx);
            } else {
              this.visibleCodeChunks.delete(idx);
            }
          }
        },
        { root: this.body, rootMargin: "350px 0px" },
      );
      for (const chunkEl of this.activeCodeChunkEls) {
        observer.observe(chunkEl);
      }
      this.chunkObserver = observer;
    } else if (fastLang) {
      for (let c = 0; c < this.activeCodeChunkEls.length; c++) {
        this.paintCodeChunk(c);
      }
    }

    void this.syntaxWorker.highlightLines(hljsLang, lines, hlAbort.signal).then((tokens) => {
      if (this.disposed || this.highlightGen !== gen || !tokens) return;
      this.activeWorkerTokens = tokens;
      // Upgrade currently visible chunks first; offscreen chunks upgrade on scroll.
      const toUpgrade = this.visibleCodeChunks.size > 0
        ? [...this.visibleCodeChunks]
        : [0, 1].filter((c) => c < this.activeCodeChunkEls.length);
      for (const c of toUpgrade) {
        this.paintCodeChunk(c);
      }
      if (!this.chunkObserver) {
        for (let c = 0; c < this.activeCodeChunkEls.length; c++) {
          this.paintCodeChunk(c);
        }
      }
    });
  }

  // --- Review System v2 (Host-Synced + In-Document Inline UX + Local Fallback) ---

  // A staged attachment has no place for a review file beside it, and its text
  // can simply be edited.
  private isReviewableTextFile(): boolean {
    if (this.activeStaged) return false;
    return this.activeFileKind === "markdown"
      || this.activeFileKind === "text"
      || this.activeFileKind === "json"
      || this.activeFileKind === "csv"
      || this.activeFileKind === "tsv";
  }

  private isHostReviewConfiguredForRealm(realm: string): boolean {
    return Boolean(realm && this.reviewRealms.includes(realm));
  }

  private isDesktopInlineLayout(): boolean {
    try {
      if (this.win.matchMedia?.("(pointer: coarse)").matches) return false;
    } catch {
      // ignore
    }
    return (this.win.innerWidth || 1024) >= 720;
  }

  private syncVisualViewport(): void {
    const vv = this.win.visualViewport;
    const innerW = Math.max(240, Math.round(this.win.innerWidth || 1024));
    const innerH = Math.max(160, Math.round(this.win.innerHeight || 768));
    const scale = vv?.scale ?? 1;
    const pinchZoomed = scale > 1.05;
    const top = vv ? Math.max(0, Math.round(vv.offsetTop)) : 0;
    const left = vv ? Math.max(0, Math.round(vv.offsetLeft)) : 0;
    const width = vv ? Math.max(240, Math.round(vv.width)) : innerW;
    const height = vv ? Math.max(160, Math.round(vv.height)) : innerH;
    const kbInset = vv && !pinchZoomed
      ? Math.max(0, Math.round(innerH - (vv.offsetTop + vv.height)))
      : 0;
    const next = Object.freeze({ top, left, width, height, kbInset });
    const prev = this.vvRect;
    if (
      prev
      && prev.top === next.top
      && prev.left === next.left
      && prev.width === next.width
      && prev.height === next.height
      && prev.kbInset === next.kbInset
    ) {
      return;
    }
    this.vvRect = next;
    const kbOpen = kbInset > 60;
    if (kbOpen) this.element.dataset.keyboardOpen = "true";
    else delete this.element.dataset.keyboardOpen;
    this.syncDynamicOverlayCSS();
  }

  private syncDynamicOverlayCSS(): void {
    const scope = `.persea-fb[data-fb-id="${this.viewerId}"]`;
    const rules: string[] = [];
    if (this.vvRect) {
      const vars = `--fb-vv-top: ${this.vvRect.top}px; --fb-vv-left: ${this.vvRect.left}px; --fb-vv-width: ${this.vvRect.width}px; --fb-vv-height: ${this.vvRect.height}px; --fb-kb-inset: ${this.vvRect.kbInset}px;`;
      rules.push(`${scope} { ${vars} }`);
      if (this.vvRect.kbInset > 60 && !this.isDesktopInlineLayout()) {
        rules.push(`.persea-file-drawer:has(${scope}) { top: ${this.vvRect.top}px; height: ${this.vvRect.height}px; bottom: auto; }`);
      }
    }
    if (this.selPillPos) {
      const top = Math.max(0, Math.round(this.selPillPos.top));
      const left = Math.max(0, Math.round(this.selPillPos.left));
      rules.push(`${scope} .persea-fb__sel-pill { top: ${top}px; left: ${left}px; }`);
    }
    if (this.inlineDockMode !== "none" && this.inlineDockHost === "inline") {
      const dockTop = Math.max(8, Math.round(this.inlineDockTopPx));
      rules.push(`${scope} .persea-fb__inline-dock { top: ${dockTop}px; }`);
    }
    for (const [id, topPx] of this.inlineMarkerTops) {
      if (/^[a-zA-Z0-9_-]{1,32}$/.test(id)) {
        rules.push(`${scope} .persea-fb__inline-marker[data-thread-id="${id}"] { top: ${Math.max(0, Math.round(topPx))}px; }`);
      }
    }
    this.dynamicStyleEl.textContent = rules.join("\n");
  }

  private hideSelectionPill(): void {
    this.selPillPos = undefined;
    this.selPillCapture = undefined;
    this.selPill.hidden = true;
    this.syncDynamicOverlayCSS();
  }

  private hideMobileSelectionBar(): void {
    this.mobileActionTarget = undefined;
    this.mobileSelBar.hidden = true;
  }

  private buildMobileSelectionTarget(capture: SelectionCaptureResult): NonNullable<FileBrowserView["mobileActionTarget"]> {
    const loc = formatAnchorLocation(capture.anchor);
    const snippet = capture.anchor.exact
      ? capture.anchor.exact.replace(/\s+/g, " ").trim()
      : "";
    const shortSnippet = snippet.length > 36 ? `${snippet.slice(0, 35)}\u2026` : snippet;
    const label = shortSnippet ? `${loc} \u00b7 \u201c${shortSnippet}\u201d` : loc;
    return Object.freeze({
      source: "selection" as const,
      anchor: capture.anchor,
      ...(capture.rawLineCharStart !== undefined ? { rawLineCharStart: capture.rawLineCharStart } : {}),
      hasReplaceable: Boolean(capture.anchor.exact && !capture.oversizedSelection),
      label,
      topPx: 32,
    });
  }

  private showMobileLineActionBar(startLine: number, endLine: number, rowEl: HTMLElement): void {
    if (!this.isReviewableTextFile() || this.inlineDockMode !== "none") return;
    const lineText = this.activeCodeLines.slice(startLine - 1, endLine).join("\n");
    const loc = endLine > startLine ? `L${startLine}\u2013L${endLine}` : `L${startLine}`;
    const trimmed = lineText.replace(/\s+/g, " ").trim();
    const shortSnippet = trimmed.length > 36 ? `${trimmed.slice(0, 35)}\u2026` : trimmed;
    const stageRect = this.docStage.getBoundingClientRect();
    const rowRect = rowEl.getBoundingClientRect();
    const topPx = Math.max(8, rowRect.top - stageRect.top);
    const anchor: ReviewAnchor = Object.freeze({
      kind: "lines" as const,
      startLine,
      endLine,
    });
    const hasReplaceable = lineText.length > 0 && lineText.length <= MAX_REVIEW_SUGGESTION_CHARS;
    this.mobileActionTarget = Object.freeze({
      source: "line" as const,
      anchor,
      hasReplaceable,
      label: shortSnippet ? `${loc} \u00b7 ${shortSnippet}` : loc,
      topPx,
    });
    this.mobileSelMeta.textContent = this.mobileActionTarget.label;
    this.mobileSelSuggestBtn.hidden = !hasReplaceable;
    this.mobileSelBar.hidden = false;
  }

  private openSheetModal(panelEl: HTMLElement): void {
    this.syncVisualViewport();
    this.reviewSheet.replaceChildren(panelEl);
    if (!this.reviewSheet.open) {
      if (typeof this.reviewSheet.showModal === "function") {
        try {
          this.reviewSheet.showModal();
        } catch {
          this.reviewSheet.setAttribute("open", "");
        }
      } else {
        this.reviewSheet.setAttribute("open", "");
      }
    }
  }

  private closeSheetModal(): void {
    if (this.reviewSheet.open) {
      if (typeof this.reviewSheet.close === "function") {
        try {
          this.reviewSheet.close();
        } catch {
          this.reviewSheet.removeAttribute("open");
        }
      } else {
        this.reviewSheet.removeAttribute("open");
      }
    }
    this.reviewSheet.replaceChildren();
  }

  private requestDismissInlineDock(): boolean {
    if (this.inlineDockMode === "none") return true;
    if (this.composerClearLeavePrompt?.(true)) {
      return false;
    }
    if (this.composerHasUnsavedText?.()) {
      if (this.inlineDockHost === "sheet") {
        // On iOS/Android, tapping outside or pressing Escape hides the
        // software keyboard without silently destroying the typed draft.
        const active = this.doc.activeElement;
        if (active instanceof HTMLElement && this.reviewSheet.contains(active)) {
          active.blur();
        }
        this.composerShowAlert?.(`Draft kept \u2014 tap ${this.composerDiscardActionLabel} to discard.`);
      } else {
        this.composerShowAlert?.(`Draft kept \u2014 click ${this.composerDiscardActionLabel} to discard.`);
      }
      return false;
    }
    this.closeInlineDock();
    return true;
  }

  private closeInlineDock(): void {
    this.inlineDockToken += 1;
    this.inlineDockMode = "none";
    this.inlineDockThreadId = undefined;
    this.composerHasUnsavedText = undefined;
    this.composerShowAlert = undefined;
    this.composerShowLeavePrompt = undefined;
    this.composerClearLeavePrompt = undefined;
    this.composerDiscardActionLabel = "Cancel";
    this.inlineDock.hidden = true;
    this.inlineDock.replaceChildren();
    this.closeSheetModal();
    this.syncDynamicOverlayCSS();
    this.options.insertEditors?.notifyChanged();
  }

  private resetReviewState(): void {
    this.activeFileSha256 = undefined;
    this.activeFileBomBytes = 0;
    this.hostLatestDiskSha256 = undefined;
    this.hostReviewEnabled = false;
    this.hostReviewUnavailable = false;
    this.hostReviewDoc = undefined;
    this.hostReviewReadToken += 1;
    this.hostReviewMdPath = undefined;
    this.hostReviewMd = undefined;
    this.reviewFilter = "open";
    this.reviewMutating = false;
    this.inlineDockToken += 1;
    this.trayReplyDrafts.clear();
    this.activeReviewNotes = [];
    this.resolvedReviewAnchors.clear();
    this.activeReviewNoteId = undefined;
    this.pendingPointerSelection = undefined;
    this.selectedComposerTargetId = undefined;
    this.hasBodySelection = false;
    this.inlineMarkerTops.clear();
    this.inlineMarkers.replaceChildren();
    this.hideSelectionPill();
    this.hideMobileSelectionBar();
    this.closeInlineDock();
    this.reviewTrayOpen = false;
    this.reviewTray.hidden = true;
    clearCustomReviewHighlights(this.win, this);
  }

  private allHostThreads(): readonly HostReviewThread[] {
    return this.hostReviewDoc?.threads ?? [];
  }

  private visibleHostThreads(): readonly HostReviewThread[] {
    const all = this.allHostThreads();
    if (this.reviewFilter === "open") return all.filter((t) => t.status !== "resolved");
    if (this.reviewFilter === "resolved") return all.filter((t) => t.status === "resolved");
    return all;
  }

  private syncActiveReviewNotesFromHost(): void {
    const all = this.allHostThreads();
    const openCount = all.filter((t) => t.status !== "resolved").length;
    if (this.reviewFilter === "open" && openCount === 0 && all.length > 0) {
      this.reviewFilter = "all";
    }
    this.activeReviewNotes = this.visibleHostThreads().map(hostThreadToReviewNote);
  }

  private loadReviewNotesForActiveFile(seq?: number, signal?: AbortSignal): void {
    if (!this.activeRealm || !this.activePath || !this.isReviewableTextFile()) {
      this.resetReviewState();
      return;
    }
    const localNotes = this.reviewStore.list(this.activeRealm, this.activePath);
    const expectHost = this.isHostReviewConfiguredForRealm(this.activeRealm);
    this.hostReviewEnabled = expectHost;
    if (!expectHost) {
      this.activeReviewNotes = localNotes;
      this.refreshReviewSurfaceAndHighlights();
      this.syncSelectionNoteAffordance();
      this.renderReviewTray();
      return;
    }

    // Ensure exact preview bytes SHA-256 is populated even if called after a view toggle.
    if (!this.activeFileSha256 && this.activePreviewText !== undefined && !this.activeTextTruncated) {
      void sha256HexUtf8(this.activePreviewText).then((hash) => {
        if (this.disposed || (seq !== undefined && this.isStale(seq))) return;
        this.activeFileSha256 = hash;
      });
    }

    this.activeReviewNotes = [];
    this.hostReviewUnavailable = false;
    this.refreshReviewSurfaceAndHighlights();
    this.syncSelectionNoteAffordance();
    this.renderReviewTray();
    void this.refreshHostReviews(false, seq, signal);
  }

  private async refreshHostReviews(notifyOnSuccess: boolean, seq?: number, signal?: AbortSignal): Promise<void> {
    if (!this.activeRealm || !this.activePath || !this.isReviewableTextFile()) return;
    const activeSeq = seq ?? this.requestSeq;
    const readToken = ++this.hostReviewReadToken;
    const targetRealm = this.activeRealm;
    const targetPath = this.activePath;
    const res = await this.hostReviewClient.getDoc(targetRealm, targetPath, { signal });
    if (
      this.disposed
      || this.isStale(activeSeq)
      || readToken !== this.hostReviewReadToken
      || this.activeRealm !== targetRealm
      || this.activePath !== targetPath
    ) return;
    if (!res.ok) {
      // Distinguish transient unavailability from explicit `enabled: false`:
      // keep hostReviewEnabled=true (preserving drafts & last known doc) and surface status!
      this.hostReviewUnavailable = true;
      this.renderReviewTray();
      if (notifyOnSuccess) this.notify(`Reviews unavailable (${res.error}) \u2014 click Refresh to retry.`);
      return;
    }
    if (
      res.data.enabled
      && res.data.document !== undefined
      && this.hostReviewDoc !== undefined
      && res.data.document.revision < this.hostReviewDoc.revision
    ) {
      return;
    }
    this.hostReviewUnavailable = false;
    if (!res.data.enabled) {
      this.hostReviewEnabled = false;
      this.hostReviewDoc = undefined;
      this.hostLatestDiskSha256 = undefined;
      this.activeReviewNotes = this.reviewStore.list(targetRealm, targetPath);
      this.refreshReviewSurfaceAndHighlights();
      this.renderReviewTray();
      return;
    }
    this.hostReviewEnabled = true;
    this.hostReviewDoc = res.data.document;
    this.hostReviewMdPath = res.data.review_md_path;
    this.hostReviewMd = res.data.review_md;
    // Keep current on-disk SHA strictly separate from activeFileSha256 (which
    // represents the exact bytes rendered in the preview viewport).
    this.hostLatestDiskSha256 = res.data.current_sha256;
    this.syncActiveReviewNotesFromHost();
    this.refreshReviewSurfaceAndHighlights();
    this.renderReviewTray();
    if (this.inlineDockMode === "thread" && this.inlineDockThreadId) {
      const hostContainer = this.inlineDockHost === "sheet" ? this.reviewSheet : this.inlineDock;
      const existingInput = hostContainer.querySelector<HTMLTextAreaElement>(".persea-fb__reply-input");
      if (!existingInput || existingInput.value.trim() === "") {
        this.openInlineThreadCard(this.inlineDockThreadId, this.inlineDockTopPx);
      }
    }
    if (notifyOnSuccess) this.notify("Refreshed review threads");
  }

  private refreshReviewSurfaceAndHighlights(): void {
    if (!this.isReviewableTextFile()) {
      this.indexedSurface = undefined;
      this.resolvedReviewAnchors.clear();
      this.inlineMarkerTops.clear();
      this.inlineMarkers.replaceChildren();
      this.syncDynamicOverlayCSS();
      clearCustomReviewHighlights(this.win, this);
      return;
    }
    const syntheticLines = this.activeViewMode === "pretty";
    const surface = buildIndexedTextSurface(this.docContent, syntheticLines);
    this.indexedSurface = surface;
    this.resolvedReviewAnchors.clear();
    for (const note of this.activeReviewNotes) {
      this.resolvedReviewAnchors.set(
        note.id,
        resolveAnchorOnSurface(this.docContent, note.anchor, surface, syntheticLines),
      );
    }
    applyCustomReviewHighlights(this.win, this, this.docContent, this.resolvedReviewAnchors, this.activeReviewNoteId);
    this.renderInlineMarkers();
    if (this.reviewTrayOpen) {
      const focused = this.doc.activeElement;
      const typingInTray = Boolean(
        focused instanceof HTMLElement
        && this.reviewList.contains(focused)
        && (focused.tagName === "INPUT" || focused.tagName === "TEXTAREA"),
      );
      if (!typingInTray) this.renderReviewList();
    }
  }

  private anchorTopOffsetInStage(resolved: ResolvedAnchor | undefined): number | undefined {
    if (!resolved || resolved.status === "file" || resolved.status === "unanchored") return undefined;
    const stageRect = this.docStage.getBoundingClientRect();
    if (resolved.status === "exact") {
      const rects = resolved.range.getClientRects();
      const rect = rects.length > 0 ? rects[0] : resolved.range.getBoundingClientRect();
      if (rect && (rect.height > 0 || rect.width > 0)) {
        return Math.max(0, rect.top - stageRect.top);
      }
      let el: HTMLElement | null = resolved.range.startContainer instanceof HTMLElement
        ? resolved.range.startContainer
        : resolved.range.startContainer.parentElement;
      while (el && el !== this.docContent) {
        const er = el.getBoundingClientRect();
        if (er.height > 0 || er.width > 0) {
          return Math.max(0, er.top - stageRect.top);
        }
        el = el.parentElement;
      }
      return undefined;
    }
    let targetEl: HTMLElement | null = resolved.scrollTarget;
    while (targetEl && targetEl !== this.docContent) {
      const rect = targetEl.getBoundingClientRect();
      if (rect.height > 0 || rect.width > 0) {
        return Math.max(0, rect.top - stageRect.top);
      }
      targetEl = targetEl.parentElement;
    }
    return undefined;
  }

  private renderInlineMarkers(): void {
    this.inlineMarkerTops.clear();
    if (!this.isReviewableTextFile() || this.activeReviewNotes.length === 0) {
      this.inlineMarkers.replaceChildren();
      this.syncDynamicOverlayCSS();
      return;
    }
    const buttons: HTMLElement[] = [];
    const usedTops: number[] = [];
    const hostMap = new Map<string, HostReviewThread>();
    for (const th of this.allHostThreads()) hostMap.set(th.id, th);

    for (const note of this.activeReviewNotes) {
      const resolved = this.resolvedReviewAnchors.get(note.id);
      let top = this.anchorTopOffsetInStage(resolved);
      if (top === undefined) continue;
      // Avoid overlapping pills when multiple threads anchor near the same line.
      for (const prev of usedTops) {
        if (Math.abs(top - prev) < 26) top = prev + 26;
      }
      usedTops.push(top);
      this.inlineMarkerTops.set(note.id, top);

      const hostTh = hostMap.get(note.id);
      const isResolved = hostTh?.status === "resolved";
      const replyCount = hostTh?.replies.length ?? 0;
      const onDisk = hostTh?.disk_state === "applied_exact" || hostTh?.disk_state === "likely_applied";

      const btn = el(
        "button",
        `persea-fb__inline-marker persea-fb__inline-marker--${note.kind}${isResolved ? " persea-fb__inline-marker--resolved" : ""}${this.activeReviewNoteId === note.id ? " persea-fb__inline-marker--active" : ""}`,
        undefined,
        this.doc,
      );
      btn.type = "button";
      btn.dataset.threadId = note.id;
      const icon = note.kind === "suggestion" ? "\u270e" : "\uD83D\uDCAC";
      const label = replyCount > 0 ? `${icon} ${replyCount + 1}` : icon;
      btn.textContent = onDisk ? `${label} \u2713` : label;
      btn.title = `${note.kind === "suggestion" ? "Suggested edit" : "Comment"} ${note.id}${onDisk ? " (seen on disk)" : ""}`;
      btn.setAttribute("aria-label", `Open review thread ${note.id}`);
      const capturedTop = top;
      btn.addEventListener("click", (event) => {
        event.stopPropagation();
        if (!this.guardReviewDraft(() => this.openInlineThreadCard(note.id, capturedTop))) return;
        this.openInlineThreadCard(note.id, capturedTop);
      });
      buttons.push(btn);
    }
    this.inlineMarkers.replaceChildren(...buttons);
    this.syncDynamicOverlayCSS();
  }

  private updateSelectionPill(): void {
    if (!this.isReviewableTextFile() || this.inlineDockMode === "compose") {
      if (this.selPillPos) this.hideSelectionPill();
      if (this.mobileActionTarget?.source === "selection") this.hideMobileSelectionBar();
      return;
    }
    const sel = this.win.getSelection?.();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
      if (this.selPillPos) this.hideSelectionPill();
      if (this.mobileActionTarget?.source === "selection" && !this.mobileBarPressing) {
        this.hideMobileSelectionBar();
      }
      return;
    }
    const range = sel.getRangeAt(0);
    if (!this.docContent.contains(range.commonAncestorContainer)) {
      if (this.selPillPos) this.hideSelectionPill();
      if (this.mobileActionTarget?.source === "selection") this.hideMobileSelectionBar();
      return;
    }
    const capture = this.captureLiveBodySelection();
    if (!capture || capture.anchor.kind !== "quote" || capture.oversizedSelection) {
      if (this.selPillPos) this.hideSelectionPill();
      if (this.mobileActionTarget?.source === "selection") this.hideMobileSelectionBar();
      return;
    }
    if (!this.isDesktopInlineLayout()) {
      if (this.selPillPos) this.hideSelectionPill();
      this.mobileActionTarget = this.buildMobileSelectionTarget(capture);
      this.mobileSelMeta.textContent = this.mobileActionTarget.label;
      this.mobileSelSuggestBtn.hidden = !this.mobileActionTarget.hasReplaceable;
      this.mobileSelBar.hidden = false;
      return;
    }
    if (this.mobileActionTarget) this.hideMobileSelectionBar();
    const rects = range.getClientRects();
    const firstRect = rects.length > 0 ? rects[0]! : range.getBoundingClientRect();
    if (!firstRect || (firstRect.width === 0 && firstRect.height === 0)) {
      if (this.selPillPos) this.hideSelectionPill();
      return;
    }
    const stageRect = this.docStage.getBoundingClientRect();
    const bodyRect = this.body.getBoundingClientRect();
    const pillW = 196;
    const pillH = 34;
    // The symbols of a formula sit at several heights. Next to the first one, the
    // pill would cover the others and end up under the pointer during a drag.
    const formula = atomicBlockAt(range.startContainer);
    const line = formula?.getBoundingClientRect() ?? firstRect;
    let top = line.top - stageRect.top - pillH - 6;
    const visibleMinTop = this.body.scrollTop + 4;
    if (top < visibleMinTop) {
      top = line.bottom - stageRect.top + 6;
    }
    const maxLeft = Math.max(8, bodyRect.width - pillW - 12);
    const rawLeft = firstRect.left - stageRect.left;
    const left = Math.max(8, Math.min(maxLeft, rawLeft));
    this.selPillCapture = capture;
    this.selPillPos = Object.freeze({ top, left });
    this.selPill.hidden = false;
    this.syncDynamicOverlayCSS();
  }

  private computeDraftSourceSpan(anchor: ReviewAnchor, rawLineCharStart?: number): Readonly<{ span?: HostReviewSourceSpan; rawNote?: string }> {
    if (!this.activePreviewText || this.activeTextTruncated || !this.activeFileSha256) return {};
    const mode = this.activeFileKind === "markdown" && this.activeViewMode === "rendered"
      ? "markdown"
      : (this.activeCodeLines.length > 0 && this.activeViewMode !== "pretty" ? "code" : "other");
    const extracted = extractRawSourceSpan(
      this.activePreviewText,
      anchor,
      this.activeFileSha256,
      mode,
      this.activeFileBomBytes,
      rawLineCharStart,
    );
    if (!extracted) return {};
    return {
      span: extracted.span,
      ...(extracted.expandedToRawLines && extracted.label ? { rawNote: extracted.label } : {}),
    };
  }

  private openReviewComposer(opts: Readonly<{
    anchor: ReviewAnchor;
    startWithSuggestion: boolean;
    anchorTopPx?: number;
    rawLineCharStart?: number;
    editingNote?: ReviewNote;
  }>): void {
    if (!this.activeRealm || !this.activePath || !this.isReviewableTextFile()) return;
    if (!this.guardReviewDraft(() => this.openReviewComposer(opts))) return;
    this.hideSelectionPill();
    this.hideMobileSelectionBar();

    const editing = opts.editingNote;
    const hostTh = editing ? this.allHostThreads().find((t) => t.id === editing.id) : undefined;
    let anchor = editing ? editing.anchor : opts.anchor;
    const computed = editing
      ? { span: hostTh?.source_span, rawNote: undefined }
      : this.computeDraftSourceSpan(anchor, opts.rawLineCharStart);
    const span = computed.span;
    const rawNote = computed.rawNote;

    // For gutter line selections in code/raw view, provide the exact line text so
    // Suggest edit works directly in both host-synced and local-only review modes.
    let lineTextFallback = "";
    if (!editing && anchor.kind === "lines" && anchor.startLine !== undefined && this.activeCodeLines.length > 0) {
      const endLine = anchor.endLine ?? anchor.startLine;
      lineTextFallback = this.activeCodeLines.slice(anchor.startLine - 1, endLine).join("\n");
    }
    const origText = span?.original_text ?? anchor.exact ?? lineTextFallback;
    const canSuggest = Boolean(origText && origText.length <= MAX_REVIEW_SUGGESTION_CHARS);

    let inlineSuggestEnabled = editing
      ? editing.kind === "suggestion" && editing.suggestion !== undefined && canSuggest
      : Boolean(opts.startWithSuggestion && canSuggest);
    let inlineDeletePassage = editing
      ? editing.kind === "suggestion" && editing.suggestion === ""
      : false;
    let inlineBaseRev = this.hostReviewDoc?.revision;
    let inlineOpId = "";
    let inlineOpFp = "";
    const myDockToken = ++this.inlineDockToken;
    const targetRealm = this.activeRealm;
    const targetPath = this.activePath;
    const targetSeq = this.requestSeq;
    const useSheet = !this.isDesktopInlineLayout();

    const anchorTopPx = opts.anchorTopPx
      ?? (editing ? this.inlineMarkerTops.get(editing.id) : undefined)
      ?? Math.max(16, this.body.scrollTop + 24);

    this.inlineDockMode = "compose";
    this.inlineDockHost = useSheet ? "sheet" : "inline";
    this.inlineDockThreadId = editing?.id;
    this.inlineDockTopPx = anchorTopPx;

    const card = el(
      "div",
      useSheet ? "persea-fb__sheet-panel persea-fb__inline-card" : "persea-fb__inline-card",
      undefined,
      this.doc,
    );
    const resolvedForLoc = editing ? this.resolvedReviewAnchors.get(editing.id) : undefined;
    const loc = formatAnchorLocation(anchor, resolvedForLoc);

    // Segmented mode switcher ([ Comment | Suggest edit ]) right in the header!
    const seg = el("div", "persea-fb__seg", undefined, this.doc);
    seg.setAttribute("role", "group");
    seg.setAttribute("aria-label", "Review type");
    const segCommentBtn = el("button", "persea-fb__seg-btn persea-fb__seg-comment", "Comment", this.doc);
    segCommentBtn.type = "button";
    const segSuggestBtn = el("button", "persea-fb__seg-btn persea-fb__seg-suggest", "Suggest edit", this.doc);
    segSuggestBtn.type = "button";
    seg.append(segCommentBtn, segSuggestBtn);
    seg.hidden = !canSuggest;

    const head = el("div", useSheet ? "persea-fb__sheet-head" : "persea-fb__inline-card-head", undefined, this.doc);
    const titleEl = el(
      "span",
      "persea-fb__inline-card-title",
      editing ? `Edit ${editing.id} \u00b7 ${loc}` : (inlineSuggestEnabled ? `Suggest edit \u00b7 ${loc}` : `Comment \u00b7 ${loc}`),
      this.doc,
    );

    const dismissComposer = () => {
      // Explicit Cancel / Back button is the operator's intentional discard.
      this.composerHasUnsavedText = undefined;
      if (editing) {
        this.openInlineThreadCard(editing.id, anchorTopPx);
      } else {
        this.closeInlineDock();
      }
    };
    const cancelBtn = el("button", "persea-fb__btn persea-fb__review-mini-btn persea-fb__inline-cancel", editing ? "Back" : "Cancel", this.doc);
    cancelBtn.type = "button";
    cancelBtn.addEventListener("click", dismissComposer);

    const saveBtn = el(
      "button",
      "persea-fb__btn persea-fb__btn--primary persea-fb__review-mini-btn persea-fb__inline-save",
      editing ? "Update" : (useSheet ? "Save" : (inlineSuggestEnabled ? "Save suggestion" : "Save comment")),
      this.doc,
    );
    saveBtn.type = "button";

    if (useSheet) {
      // Roomy 44px top header even at 320–360px: Cancel/Back | Title | Save.
      // Segmented [Comment | Suggest edit] switch sits full-width at the top of the body.
      head.append(cancelBtn, titleEl, saveBtn);
    } else {
      const closeBtn = el("button", "persea-fb__btn persea-fb__review-mini-btn", "\u00d7", this.doc);
      closeBtn.type = "button";
      closeBtn.setAttribute("aria-label", "Close review composer");
      closeBtn.addEventListener("click", dismissComposer);
      const headLeft = el("div", "persea-fb__review-head-left", undefined, this.doc);
      if (canSuggest) headLeft.append(seg);
      else headLeft.append(titleEl);
      head.append(headLeft, closeBtn);
    }
    card.append(head);

    const bodyWrap = el("div", useSheet ? "persea-fb__sheet-body" : "persea-fb__inline-body", undefined, this.doc);
    if (useSheet && canSuggest) {
      seg.classList.add("persea-fb__seg--sheet");
      bodyWrap.append(seg);
    }

    const inlineErrEl = el("div", "persea-fb__inline-error", "", this.doc);
    inlineErrEl.setAttribute("role", "alert");
    inlineErrEl.hidden = true;

    const leavePromptEl = el("div", "persea-fb__inline-leave-prompt", undefined, this.doc);
    leavePromptEl.setAttribute("role", "group");
    leavePromptEl.setAttribute("aria-label", "Unsaved review draft");
    leavePromptEl.hidden = true;
    const leavePromptMsg = el("span", "persea-fb__inline-leave-msg", "Unsaved review draft \u2014 discard and leave?", this.doc);
    const leavePromptBtns = el("div", "persea-fb__inline-leave-btns", undefined, this.doc);
    const leaveKeepBtn = el("button", "persea-fb__btn persea-fb__review-mini-btn persea-fb__inline-leave-keep", "Keep editing", this.doc);
    leaveKeepBtn.type = "button";
    const leaveDiscardBtn = el("button", "persea-fb__btn persea-fb__btn--danger persea-fb__review-mini-btn persea-fb__inline-leave-discard", "Discard", this.doc);
    leaveDiscardBtn.type = "button";
    leavePromptBtns.append(leaveKeepBtn, leaveDiscardBtn);
    leavePromptEl.append(leavePromptMsg, leavePromptBtns);

    let pendingLeaveProceed: (() => void) | undefined;
    const focusComposerEditor = (): void => {
      if (inlineSuggestEnabled) suggestInput.focus({ preventScroll: !useSheet });
      else commentInput.focus({ preventScroll: !useSheet });
    };
    const clearLeavePrompt = (restoreFocus = false): boolean => {
      if (leavePromptEl.hidden && !pendingLeaveProceed) return false;
      pendingLeaveProceed = undefined;
      leavePromptEl.hidden = true;
      if (restoreFocus) focusComposerEditor();
      return true;
    };
    const showInlineAlert = (msg: string) => {
      clearLeavePrompt(false);
      inlineErrEl.textContent = msg;
      inlineErrEl.hidden = !msg;
    };
    this.composerShowAlert = showInlineAlert;
    this.composerClearLeavePrompt = clearLeavePrompt;
    this.composerDiscardActionLabel = editing ? "Back" : "Cancel";
    this.composerShowLeavePrompt = (proceed: () => void) => {
      pendingLeaveProceed = proceed;
      inlineErrEl.hidden = true;
      inlineErrEl.textContent = "";
      leavePromptEl.hidden = false;
      if (!useSheet) card.scrollIntoView?.({ block: "nearest" });
      leaveKeepBtn.focus({ preventScroll: true });
    };
    leaveKeepBtn.addEventListener("click", () => {
      clearLeavePrompt(true);
    });
    leaveDiscardBtn.addEventListener("click", () => {
      const proceed = pendingLeaveProceed;
      pendingLeaveProceed = undefined;
      this.closeInlineDock();
      proceed?.();
    });

    // Compact location + quoted snippet strip
    const targetStrip = el("div", "persea-fb__review-target", undefined, this.doc);
    targetStrip.append(
      el("span", "persea-fb__review-target-loc", editing ? `Editing ${editing.id} \u00b7 ${loc}` : loc, this.doc),
    );
    if (rawNote) {
      targetStrip.append(el("span", "persea-fb__inline-raw-badge", rawNote, this.doc));
    }
    const quoteSnippetEl = el("span", "persea-fb__review-target-quote", "", this.doc);
    if (origText) {
      const compact = origText.replace(/\s+/g, " ").trim();
      quoteSnippetEl.textContent = `\u201c${compact.length > 96 ? `${compact.slice(0, 95)}\u2026` : compact}\u201d`;
    }
    quoteSnippetEl.hidden = !origText || inlineSuggestEnabled;
    targetStrip.append(quoteSnippetEl);
    bodyWrap.append(targetStrip);

    // Redline Suggest-Edit panel
    const suggestWrap = el("div", "persea-fb__inline-suggest-box", undefined, this.doc);
    suggestWrap.hidden = !inlineSuggestEnabled;
    const delPreview = el("div", "persea-fb__inline-orig", undefined, this.doc);
    delPreview.append(
      el("span", "persea-fb__inline-diff-tag persea-fb__inline-diff-tag--del", "\u2212", this.doc),
      el("del", "persea-fb__inline-orig-text", origText, this.doc),
    );
    const suggestHeader = el("div", "persea-fb__inline-suggest-head", undefined, this.doc);
    suggestHeader.append(el("span", "persea-fb__inline-diff-tag persea-fb__inline-diff-tag--ins", "+ Replacement", this.doc));
    const deleteToggle = el(
      "button",
      "persea-fb__btn persea-fb__review-mini-btn persea-fb__review-delete-passage",
      inlineDeletePassage ? "Restore text" : "Delete passage",
      this.doc,
    );
    deleteToggle.type = "button";
    deleteToggle.setAttribute("aria-pressed", String(inlineDeletePassage));
    const suggestCounter = el("span", "persea-fb__review-counter", "", this.doc);
    suggestCounter.hidden = true;
    const suggestTools = el("div", "persea-fb__review-suggest-tools", undefined, this.doc);
    suggestTools.append(deleteToggle, suggestCounter);
    suggestHeader.append(suggestTools);

    const suggestInput = this.doc.createElement("textarea");
    suggestInput.className = "persea-fb__review-textarea persea-fb__inline-suggest-input";
    suggestInput.rows = useSheet ? Math.min(5, Math.max(3, origText.split("\n").length)) : Math.min(8, Math.max(2, origText.split("\n").length));
    suggestInput.maxLength = MAX_REVIEW_SUGGESTION_CHARS;
    suggestInput.value = editing && editing.suggestion !== undefined ? editing.suggestion : origText;
    suggestInput.spellcheck = false;
    suggestInput.setAttribute("autocapitalize", "off");
    suggestInput.setAttribute("autocorrect", "off");
    suggestInput.setAttribute("aria-label", "Suggested replacement text");

    const delNotice = el("div", "persea-fb__inline-del-notice", "Will suggest deleting this passage.", this.doc);
    delNotice.hidden = !inlineDeletePassage;

    suggestWrap.append(delPreview, suggestHeader, delNotice, suggestInput);

    // Comment / Rationale textarea
    const commentInput = this.doc.createElement("textarea");
    commentInput.className = "persea-fb__review-textarea persea-fb__inline-comment-input";
    commentInput.rows = inlineSuggestEnabled ? 2 : (useSheet ? 4 : 3);
    commentInput.maxLength = MAX_REVIEW_COMMENT_CHARS;
    commentInput.value = editing ? editing.comment : "";
    commentInput.setAttribute("aria-label", "Review comment");
    const commentCounter = el("span", "persea-fb__review-counter", "", this.doc);
    commentCounter.hidden = true;

    const syncCounters = () => {
      const cLen = commentInput.value.length;
      const showC = cLen >= Math.floor(MAX_REVIEW_COMMENT_CHARS * 0.85);
      commentCounter.hidden = !showC;
      if (showC) {
        commentCounter.textContent = `${cLen.toLocaleString()} / ${MAX_REVIEW_COMMENT_CHARS.toLocaleString()}`;
        commentCounter.dataset.over = cLen > MAX_REVIEW_COMMENT_CHARS ? "true" : "false";
      }
      const sLen = suggestInput.value.length;
      const showS = inlineSuggestEnabled && sLen >= Math.floor(MAX_REVIEW_SUGGESTION_CHARS * 0.85);
      suggestCounter.hidden = !showS;
      if (showS) {
        suggestCounter.textContent = `${sLen.toLocaleString()} / ${MAX_REVIEW_SUGGESTION_CHARS.toLocaleString()}`;
        suggestCounter.dataset.over = sLen > MAX_REVIEW_SUGGESTION_CHARS ? "true" : "false";
      }
    };

    const syncModeUI = (focusTarget: boolean) => {
      segCommentBtn.setAttribute("aria-pressed", String(!inlineSuggestEnabled));
      segSuggestBtn.setAttribute("aria-pressed", String(inlineSuggestEnabled));
      suggestWrap.hidden = !inlineSuggestEnabled;
      quoteSnippetEl.hidden = !origText || inlineSuggestEnabled;
      commentInput.rows = inlineSuggestEnabled ? 2 : (useSheet ? 4 : 3);
      commentInput.placeholder = inlineSuggestEnabled
        ? (useSheet ? "Optional rationale\u2026" : "Optional rationale for this edit\u2026 (Ctrl/Cmd+Enter to save)")
        : (useSheet ? "Write review comment\u2026" : "Write review comment\u2026 (Ctrl/Cmd+Enter to save)");
      titleEl.textContent = editing
        ? `Edit ${editing.id} \u00b7 ${loc}`
        : (inlineSuggestEnabled ? `Suggest edit \u00b7 ${loc}` : `Comment \u00b7 ${loc}`);
      saveBtn.textContent = editing
        ? "Update"
        : (useSheet ? "Save" : (inlineSuggestEnabled ? "Save suggestion" : "Save comment"));
      syncCounters();
      if (focusTarget) {
        if (inlineSuggestEnabled) {
          if (!suggestInput.value && !inlineDeletePassage) suggestInput.value = origText;
          suggestInput.focus({ preventScroll: !useSheet });
          if (!useSheet) suggestInput.select();
        } else {
          commentInput.focus({ preventScroll: !useSheet });
        }
      }
    };

    segCommentBtn.addEventListener("click", () => {
      if (!inlineSuggestEnabled) return;
      inlineSuggestEnabled = false;
      inlineOpId = newReviewOpId();
      syncModeUI(true);
    });
    segSuggestBtn.addEventListener("click", () => {
      if (!canSuggest || inlineSuggestEnabled) return;
      inlineSuggestEnabled = true;
      inlineOpId = newReviewOpId();
      syncModeUI(true);
    });

    deleteToggle.addEventListener("click", () => {
      inlineDeletePassage = !inlineDeletePassage;
      inlineOpId = newReviewOpId();
      deleteToggle.setAttribute("aria-pressed", String(inlineDeletePassage));
      deleteToggle.textContent = inlineDeletePassage ? "Restore text" : "Delete passage";
      delNotice.hidden = !inlineDeletePassage;
      suggestInput.value = inlineDeletePassage ? "" : origText;
      syncCounters();
    });
    const initialCommentVal = editing ? editing.comment : "";
    const initialSuggestVal = editing && editing.suggestion !== undefined ? editing.suggestion : origText;
    this.composerHasUnsavedText = () => {
      if (commentInput.value !== initialCommentVal && (Boolean(editing) || commentInput.value.trim() !== "")) return true;
      if (inlineSuggestEnabled && (inlineDeletePassage || suggestInput.value !== initialSuggestVal)) return true;
      return false;
    };

    suggestInput.addEventListener("input", () => {
      inlineOpId = newReviewOpId();
      showInlineAlert("");
      if (inlineDeletePassage && suggestInput.value !== "") {
        inlineDeletePassage = false;
        deleteToggle.setAttribute("aria-pressed", "false");
        deleteToggle.textContent = "Delete passage";
        delNotice.hidden = true;
      }
      syncCounters();
    });
    commentInput.addEventListener("input", () => {
      inlineOpId = newReviewOpId();
      showInlineAlert("");
      syncCounters();
    });

    const submitInline = async () => {
      if (this.activeRealm !== targetRealm || this.activePath !== targetPath || this.requestSeq !== targetSeq) return;
      const comment = commentInput.value.trim();
      if (comment.length > MAX_REVIEW_COMMENT_CHARS) {
        syncCounters();
        showInlineAlert(`Comment exceeds ${MAX_REVIEW_COMMENT_CHARS.toLocaleString()} characters \u2014 shorten it before saving.`);
        return;
      }
      const wantSug = inlineSuggestEnabled && canSuggest;
      const normOrig = origText.replace(/\r\n/g, "\n");
      const rawSug = wantSug ? suggestInput.value : undefined;
      if (rawSug !== undefined && rawSug.length > MAX_REVIEW_SUGGESTION_CHARS) {
        syncCounters();
        showInlineAlert(`Suggested replacement exceeds ${MAX_REVIEW_SUGGESTION_CHARS.toLocaleString()} characters \u2014 shorten it before saving.`);
        return;
      }
      const changedSug = rawSug !== undefined && (inlineDeletePassage || rawSug.replace(/\r\n/g, "\n") !== normOrig);
      const effectiveSug = changedSug
        ? (origText.includes("\r\n") && !rawSug!.includes("\r\n") ? rawSug!.replace(/\n/g, "\r\n") : rawSug!)
        : undefined;
      if (!comment && effectiveSug === undefined) {
        showInlineAlert("Enter a comment or edit the suggested replacement first.");
        return;
      }
      showInlineAlert("");

      // If creating a local-only suggestion from a gutter line selection, promote
      // to a quote anchor on the exact line text so FileReviewNoteStore persists it cleanly.
      let saveAnchor = anchor;
      if (!editing && !this.hostReviewEnabled && effectiveSug !== undefined && anchor.kind === "lines" && lineTextFallback && lineTextFallback.length <= MAX_REVIEW_EXACT_CHARS) {
        saveAnchor = Object.freeze({
          kind: "quote" as const,
          exact: lineTextFallback,
          ...(anchor.startLine !== undefined ? { startLine: anchor.startLine } : {}),
          ...(anchor.endLine !== undefined ? { endLine: anchor.endLine } : {}),
        });
      }

      const clearSuggestion = Boolean(editing && effectiveSug === undefined);
      const fp = JSON.stringify({
        editingId: editing?.id ?? "",
        anchor: saveAnchor,
        span: span ?? null,
        comment,
        suggestion: effectiveSug ?? null,
        clearSuggestion,
      });
      if (!inlineOpId || inlineOpFp !== fp) {
        inlineOpId = newReviewOpId();
        inlineOpFp = fp;
      }
      saveBtn.disabled = true;
      const ok = await this.saveReviewText([commentInput, suggestInput], () => this.persistNewOrUpdatedNote({
        ...(editing ? { editingId: editing.id } : {}),
        anchor: saveAnchor,
        ...(span ? { sourceSpan: span } : {}),
        comment,
        ...(effectiveSug !== undefined ? { suggestion: effectiveSug } : {}),
        ...(clearSuggestion ? { clearSuggestion: true } : {}),
        expectedRevision: inlineBaseRev,
        opId: inlineOpId,
      }));
      saveBtn.disabled = false;
      if (ok && this.activeRealm === targetRealm && this.activePath === targetPath && this.requestSeq === targetSeq && this.inlineDockToken === myDockToken) {
        this.closeInlineDock();
        this.win.getSelection?.()?.removeAllRanges();
        this.syncSelectionNoteAffordance();
      } else if (!ok && this.activeRealm === targetRealm && this.activePath === targetPath && this.hostReviewDoc?.revision !== undefined) {
        inlineBaseRev = this.hostReviewDoc.revision;
      }
    };
    saveBtn.addEventListener("click", () => { void submitInline(); });
    const onKey = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter") {
        ev.preventDefault();
        ev.stopPropagation();
        void submitInline();
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        this.requestDismissInlineDock();
      }
    };
    commentInput.addEventListener("keydown", onKey);
    suggestInput.addEventListener("keydown", onKey);

    bodyWrap.append(inlineErrEl, leavePromptEl, suggestWrap, commentInput, commentCounter);
    card.append(bodyWrap);

    if (!useSheet) {
      const bar = el("div", "persea-fb__inline-card-bar", undefined, this.doc);
      const actions = el("div", "persea-fb__review-editor-btns", undefined, this.doc);
      actions.append(cancelBtn, saveBtn);
      bar.append(actions);
      card.append(bar);
    }

    syncModeUI(false);

    if (useSheet) {
      this.inlineDock.hidden = true;
      this.inlineDock.replaceChildren();
      this.openSheetModal(card);
    } else {
      this.closeSheetModal();
      this.inlineDock.replaceChildren(card);
      this.inlineDock.hidden = false;
      this.syncDynamicOverlayCSS();
      if (editing && opts.anchorTopPx === undefined) {
        card.scrollIntoView({ block: "nearest" });
      }
    }

    if (inlineSuggestEnabled) {
      suggestInput.focus({ preventScroll: !useSheet });
      if (!useSheet) suggestInput.select();
    } else {
      commentInput.focus({ preventScroll: !useSheet });
    }
  }

  private openInlineThreadCard(threadId: string, anchorTopPx?: number): void {
    const note = this.activeReviewNotes.find((n) => n.id === threadId);
    const hostTh = this.allHostThreads().find((t) => t.id === threadId);
    if (!note && !hostTh) {
      this.closeInlineDock();
      return;
    }
    if (!this.guardReviewDraft(() => this.openInlineThreadCard(threadId, anchorTopPx))) return;
    const viewNote = note ?? hostThreadToReviewNote(hostTh!);
    this.activeReviewNoteId = viewNote.id;
    applyCustomReviewHighlights(this.win, this, this.docContent, this.resolvedReviewAnchors, this.activeReviewNoteId);
    const useSheet = !this.isDesktopInlineLayout();
    const resolvedTop = anchorTopPx ?? this.inlineMarkerTops.get(viewNote.id) ?? 24;
    this.inlineDockMode = "thread";
    this.inlineDockHost = useSheet ? "sheet" : "inline";
    this.inlineDockThreadId = viewNote.id;
    this.inlineDockTopPx = resolvedTop;
    this.inlineDockToken += 1;

    const card = el(
      "div",
      useSheet ? "persea-fb__sheet-panel persea-fb__inline-card persea-fb__inline-thread" : "persea-fb__inline-card persea-fb__inline-thread",
      undefined,
      this.doc,
    );
    const head = el("div", useSheet ? "persea-fb__sheet-head" : "persea-fb__inline-card-head", undefined, this.doc);
    const headLeft = el("div", "persea-fb__review-head-left", undefined, this.doc);
    headLeft.append(
      el("span", `persea-fb__review-id persea-fb__review-id--${viewNote.kind}`, viewNote.id, this.doc),
      el("span", "persea-fb__review-loc", formatAnchorLocation(viewNote.anchor, this.resolvedReviewAnchors.get(viewNote.id)), this.doc),
    );
    const diskBadge = formatDiskStateBadge(hostTh?.disk_state);
    if (diskBadge) {
      headLeft.append(el("span", `persea-fb__disk-badge persea-fb__disk-badge--${diskBadge.tone}`, diskBadge.label, this.doc));
    }
    const closeBtn = el("button", "persea-fb__btn persea-fb__review-mini-btn", "\u00d7", this.doc);
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "Close thread");
    closeBtn.addEventListener("click", () => this.closeInlineDock());
    head.append(headLeft, closeBtn);
    card.append(head);

    const bodyWrap = el("div", useSheet ? "persea-fb__sheet-body" : "persea-fb__inline-body", undefined, this.doc);

    const orig = hostTh?.source_span?.original_text ?? viewNote.anchor.exact;
    if (orig) {
      if (viewNote.kind === "suggestion" && viewNote.suggestion !== undefined) {
        const diffEl = el("div", "persea-fb__review-diff", undefined, this.doc);
        diffEl.append(
          el("del", "persea-fb__review-del", orig, this.doc),
          el("span", "persea-fb__review-arrow", " \u2192 ", this.doc),
          el("ins", "persea-fb__review-ins", viewNote.suggestion === "" ? "(delete)" : viewNote.suggestion, this.doc),
        );
        bodyWrap.append(diffEl);
      } else {
        bodyWrap.append(el("blockquote", "persea-fb__review-quote", orig.length > 220 ? `${orig.slice(0, 219)}\u2026` : orig, this.doc));
      }
    }
    if (viewNote.comment) {
      bodyWrap.append(el("p", "persea-fb__review-comment", viewNote.comment, this.doc));
    }

    if (hostTh && hostTh.replies.length > 0) {
      const repliesBox = el("div", "persea-fb__replies", undefined, this.doc);
      for (const rep of hostTh.replies) {
        const row = el("div", `persea-fb__reply persea-fb__reply--${rep.author.actor_type}`, undefined, this.doc);
        row.append(
          el("span", "persea-fb__reply-author", formatActorDisplay(rep.author), this.doc),
          el("span", "persea-fb__reply-body", rep.body, this.doc),
        );
        repliesBox.append(row);
      }
      bodyWrap.append(repliesBox);
    }

    const actions = el("div", "persea-fb__inline-card-bar", undefined, this.doc);
    const leftActs = el("div", "persea-fb__review-card-btns", undefined, this.doc);
    if (this.hostReviewEnabled && hostTh) {
      const resolveBtn = el("button", "persea-fb__btn persea-fb__review-mini-btn", hostTh.status === "resolved" ? "Reopen" : "Resolve", this.doc);
      resolveBtn.type = "button";
      resolveBtn.addEventListener("click", () => {
        void this.mutateHostAction(hostTh.status === "resolved" ? "reopen" : "resolve", { thread_id: hostTh.id }).then((res) => {
          if (res.ok) this.openInlineThreadCard(hostTh.id, resolvedTop);
        });
      });
      const handoffBtn = el("button", "persea-fb__btn persea-fb__review-mini-btn", "Copy handoff", this.doc);
      handoffBtn.type = "button";
      handoffBtn.addEventListener("click", () => {
        const md = formatAgentHandoffMarkdown(this.activePath, this.activeRealm, this.allHostThreads(), {
          reviewMdPath: this.hostReviewMdPath,
          resolvedMap: this.resolvedReviewAnchors,
          singleThreadId: hostTh.id,
        });
        void copyTextDeviceLocal(md).then((ok) => {
          if (!this.disposed) this.notify(ok ? `Copied agent handoff for ${hostTh.id}` : "Copy unavailable");
        });
      });
      leftActs.append(resolveBtn, handoffBtn);
    }
    const rightActs = el("div", "persea-fb__review-card-btns", undefined, this.doc);
    const editBtn = el("button", "persea-fb__btn persea-fb__review-mini-btn persea-fb__thread-edit-btn", "Edit", this.doc);
    editBtn.type = "button";
    editBtn.addEventListener("click", () => {
      this.openReviewComposer({
        anchor: viewNote.anchor,
        startWithSuggestion: viewNote.kind === "suggestion",
        anchorTopPx: resolvedTop,
        editingNote: viewNote,
      });
    });
    const delBtn = el("button", "persea-fb__btn persea-fb__review-mini-btn", "Delete", this.doc);
    delBtn.type = "button";
    let confirmDel = false;
    let confirmDelTimer: ReturnType<typeof setTimeout> | undefined;
    const resetConfirmDel = () => {
      confirmDel = false;
      if (confirmDelTimer !== undefined) {
        clearTimeout(confirmDelTimer);
        confirmDelTimer = undefined;
      }
      delBtn.textContent = "Delete";
      delBtn.classList.remove("persea-fb__btn--danger");
    };
    delBtn.addEventListener("click", () => {
      if (!confirmDel) {
        confirmDel = true;
        delBtn.textContent = "Confirm delete?";
        delBtn.classList.add("persea-fb__btn--danger");
        confirmDelTimer = setTimeout(resetConfirmDel, 4000);
        return;
      }
      resetConfirmDel();
      this.closeInlineDock();
      void this.deleteReviewNote(viewNote.id);
    });
    delBtn.addEventListener("blur", resetConfirmDel);
    rightActs.append(editBtn, delBtn);
    actions.append(leftActs, rightActs);
    const threadErrEl = el("div", "persea-fb__inline-error", "", this.doc);
    threadErrEl.setAttribute("role", "alert");
    threadErrEl.hidden = true;
    const threadLeavePromptEl = el("div", "persea-fb__inline-leave-prompt", undefined, this.doc);
    threadLeavePromptEl.setAttribute("role", "group");
    threadLeavePromptEl.setAttribute("aria-label", "Unsaved reply draft");
    threadLeavePromptEl.hidden = true;
    const threadLeaveMsg = el("span", "persea-fb__inline-leave-msg", "Unsaved reply draft \u2014 discard and leave?", this.doc);
    const threadLeaveBtns = el("div", "persea-fb__inline-leave-btns", undefined, this.doc);
    const threadKeepBtn = el("button", "persea-fb__btn persea-fb__review-mini-btn persea-fb__inline-leave-keep", "Keep editing", this.doc);
    threadKeepBtn.type = "button";
    const threadDiscardBtn = el("button", "persea-fb__btn persea-fb__btn--danger persea-fb__review-mini-btn persea-fb__inline-leave-discard", "Discard", this.doc);
    threadDiscardBtn.type = "button";
    threadLeaveBtns.append(threadKeepBtn, threadDiscardBtn);
    threadLeavePromptEl.append(threadLeaveMsg, threadLeaveBtns);

    let pendingThreadLeaveProceed: (() => void) | undefined;
    let focusThreadReply: (() => void) | undefined;
    const clearThreadLeavePrompt = (restoreFocus = false): boolean => {
      if (threadLeavePromptEl.hidden && !pendingThreadLeaveProceed) return false;
      pendingThreadLeaveProceed = undefined;
      threadLeavePromptEl.hidden = true;
      if (restoreFocus) focusThreadReply?.();
      return true;
    };
    this.composerHasUnsavedText = undefined;
    this.composerDiscardActionLabel = "\u00d7";
    this.composerClearLeavePrompt = clearThreadLeavePrompt;
    this.composerShowAlert = (msg: string) => {
      clearThreadLeavePrompt(false);
      threadErrEl.textContent = msg;
      threadErrEl.hidden = !msg;
    };
    this.composerShowLeavePrompt = (proceed: () => void) => {
      pendingThreadLeaveProceed = proceed;
      threadErrEl.hidden = true;
      threadErrEl.textContent = "";
      threadLeavePromptEl.hidden = false;
      if (!useSheet) card.scrollIntoView?.({ block: "nearest" });
      threadKeepBtn.focus({ preventScroll: true });
    };
    threadKeepBtn.addEventListener("click", () => {
      clearThreadLeavePrompt(true);
    });
    threadDiscardBtn.addEventListener("click", () => {
      const proceed = pendingThreadLeaveProceed;
      pendingThreadLeaveProceed = undefined;
      this.closeInlineDock();
      proceed?.();
    });
    bodyWrap.append(threadErrEl, threadLeavePromptEl, actions);
    card.append(bodyWrap);

    if (this.hostReviewEnabled && hostTh) {
      const replyRow = el("div", useSheet ? "persea-fb__sheet-foot persea-fb__reply-compose" : "persea-fb__reply-compose", undefined, this.doc);
      const replyInput = this.doc.createElement("textarea");
      replyInput.className = "persea-fb__review-textarea persea-fb__reply-input";
      replyInput.rows = 1;
      replyInput.placeholder = useSheet ? "Reply\u2026" : "Reply\u2026 (Ctrl/Cmd+Enter)";
      replyInput.setAttribute("aria-label", `Reply to thread ${hostTh.id}`);
      const replySendBtn = el("button", "persea-fb__btn persea-fb__btn--primary persea-fb__review-mini-btn", "Reply", this.doc);
      replySendBtn.type = "button";
      let replyOpId = newReviewOpId();
      focusThreadReply = () => { replyInput.focus({ preventScroll: !useSheet }); };
      this.composerHasUnsavedText = () => replyInput.value.trim() !== "";
      replyInput.addEventListener("input", () => {
        replyOpId = newReviewOpId();
        clearThreadLeavePrompt(false);
        threadErrEl.hidden = true;
        threadErrEl.textContent = "";
      });
      const sendReply = async () => {
        const body = replyInput.value.trim();
        if (!body) return;
        replySendBtn.disabled = true;
        const res = await this.saveReviewText([replyInput], () => this.mutateHostAction("reply", { thread_id: hostTh.id, body }, { opId: replyOpId }));
        replySendBtn.disabled = false;
        if (res.ok) {
          replyInput.value = "";
          replyOpId = newReviewOpId();
          this.openInlineThreadCard(hostTh.id, resolvedTop);
        }
      };
      replySendBtn.addEventListener("click", () => { void sendReply(); });
      replyInput.addEventListener("keydown", (ev) => {
        if (ev.isComposing || ev.keyCode === 229) return;
        if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter") {
          ev.preventDefault();
          ev.stopPropagation();
          void sendReply();
        } else if (ev.key === "Escape") {
          ev.preventDefault();
          ev.stopPropagation();
          this.requestDismissInlineDock();
        }
      });
      replyRow.append(replyInput, replySendBtn);
      card.append(replyRow);
    }

    if (useSheet) {
      this.inlineDock.hidden = true;
      this.inlineDock.replaceChildren();
      this.openSheetModal(card);
    } else {
      this.closeSheetModal();
      this.inlineDock.replaceChildren(card);
      this.inlineDock.hidden = false;
      this.syncDynamicOverlayCSS();
    }
    // The reply box of before is gone, and Insert with it.
    this.options.insertEditors?.notifyChanged();
  }

  private captureLiveBodySelection(): SelectionCaptureResult | undefined {
    if (!this.isReviewableTextFile()) return undefined;
    const sel = this.win.getSelection?.();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return undefined;
    const range = sel.getRangeAt(0);
    return captureSelectionAnchor(this.docContent, range, {
      syntheticLines: this.activeViewMode === "pretty",
      ...(this.indexedSurface ? { surface: this.indexedSurface } : {}),
    });
  }

  private openNoteComposerFromCapture(capture: SelectionCaptureResult | undefined): void {
    if (capture?.oversizedSelection) {
      const span = formatAnchorLocation(capture.anchor);
      this.notify(`Selection exceeds ${MAX_REVIEW_EXACT_CHARS.toLocaleString()} characters \u2014 anchored to ${span} instead.`);
    }
    const anchor = capture?.anchor ?? this.fallbackContextAnchor();
    let anchorTopPx: number | undefined;
    if (this.selPillPos) {
      anchorTopPx = this.selPillPos.top + 38;
    } else if (anchor.kind === "lines" && anchor.startLine !== undefined) {
      const row = this.activeCodeRowEls[anchor.startLine - 1];
      if (row) {
        anchorTopPx = Math.max(8, row.getBoundingClientRect().top - this.docStage.getBoundingClientRect().top);
      }
    }
    this.openReviewComposer({
      anchor,
      startWithSuggestion: false,
      anchorTopPx,
      rawLineCharStart: capture?.rawLineCharStart,
    });
  }

  private fallbackContextAnchor(): ReviewAnchor {
    if (this.activeViewMode !== "pretty" && this.activeLine !== undefined) {
      return Object.freeze({
        kind: "lines" as const,
        startLine: this.activeLine,
        endLine: this.activeEndLine ?? this.activeLine,
      });
    }
    return Object.freeze({ kind: "file" as const });
  }

  private syncSelectionNoteAffordance(): void {
    if (!this.isReviewableTextFile()) return;
    const selCapture = this.captureLiveBodySelection();
    this.hasBodySelection = Boolean(selCapture);
    const nextLabel = selCapture ? "+ Comment" : "Comment";
    if (selCapture) {
      this.addNoteBtn.dataset.selection = "ready";
      if (!this.addNoteBtnPressing && this.addNoteBtn.textContent !== nextLabel) {
        this.addNoteBtn.textContent = nextLabel;
      }
      this.addNoteBtn.title = selCapture.oversizedSelection
        ? `Selection exceeds ${MAX_REVIEW_EXACT_CHARS.toLocaleString()} chars \u2014 adds line-range comment (Alt+Shift+N)`
        : "Add comment on selection (Alt+Shift+N)";
    } else {
      delete this.addNoteBtn.dataset.selection;
      if (!this.addNoteBtnPressing && this.addNoteBtn.textContent !== nextLabel) {
        this.addNoteBtn.textContent = nextLabel;
      }
      if (this.activeViewMode !== "pretty" && this.activeLine !== undefined) {
        const span = this.activeEndLine && this.activeEndLine > this.activeLine
          ? `L${this.activeLine}\u2013L${this.activeEndLine}`
          : `L${this.activeLine}`;
        this.addNoteBtn.title = `Add comment on ${span} (Alt+Shift+N)`;
      } else {
        this.addNoteBtn.title = "Add file comment (Alt+Shift+N)";
      }
    }
  }

  private setReviewTrayOpen(open: boolean): void {
    this.reviewTrayOpen = open;
    this.reviewTray.hidden = !open;
    this.renderReviewTray();
  }

  private describeStoreError(error: ReviewStoreError | undefined): string {
    if (error === "storage_full") {
      return "Could not save comment \u2014 browser storage is full. Clear old comments or copy your text.";
    }
    if (error === "storage_unavailable") {
      return "Could not save comment \u2014 browser localStorage is unavailable.";
    }
    if (error === "limit_reached") {
      return "Could not save comment \u2014 maximum comments per file reached.";
    }
    if (error === "too_long") {
      return `Comment exceeds character limit (comment max ${MAX_REVIEW_COMMENT_CHARS.toLocaleString()}, replacement max ${MAX_REVIEW_SUGGESTION_CHARS.toLocaleString()}).`;
    }
    return "Could not save comment.";
  }

  /**
   * The boxes take nothing until the save answers: it closes them with the text
   * that was sent, and what came in meanwhile would be lost.
   */
  private async saveReviewText<T>(boxes: readonly HTMLTextAreaElement[], save: () => Promise<T>): Promise<T> {
    const lock = (locked: boolean): void => {
      for (const box of boxes) box.readOnly = locked;
      this.options.insertEditors?.notifyChanged();
    };
    lock(true);
    try {
      return await save();
    } finally {
      lock(false);
    }
  }

  private async mutateHostAction(
    action: string,
    extra: Record<string, unknown>,
    opts?: Readonly<{ expectedRevision?: number; opId?: string }>,
  ): Promise<Readonly<{ ok: boolean; status: number; data?: HostReviewMutateResponse }>> {
    if (!this.activeRealm || !this.activePath) {
      return Object.freeze({ ok: false, status: 0 });
    }
    if (this.reviewMutating) {
      const busyMsg = "Another review update is still saving \u2014 try again in a moment.";
      this.composerShowAlert?.(busyMsg);
      this.notify(busyMsg);
      return Object.freeze({ ok: false, status: 0 });
    }
    const targetRealm = this.activeRealm;
    const targetPath = this.activePath;
    const targetSeq = this.requestSeq;
    this.reviewMutating = true;
    // Only send If-Match on destructive/overwrite actions (revise, delete).
    // Additive/idempotent actions (create, reply, resolve, reopen) never
    // conflict with concurrent agent replies!
    const needsIfMatch = action === "revise" || action === "delete";
    const expectedRev = needsIfMatch
      ? (opts?.expectedRevision !== undefined ? opts.expectedRevision : this.hostReviewDoc?.revision)
      : undefined;
    const res = await this.hostReviewClient.mutate(
      {
        realm: targetRealm,
        path: targetPath,
        action,
        op_id: opts?.opId || newReviewOpId(),
        ...extra,
      },
      expectedRev,
    );
    this.reviewMutating = false;
    // Bind async completion strictly to the originating file & load generation!
    if (this.disposed || this.activeRealm !== targetRealm || this.activePath !== targetPath || this.requestSeq !== targetSeq) {
      return Object.freeze({ ok: res.ok, status: res.status, ...(res.data ? { data: res.data } : {}) });
    }
    if (!res.ok) {
      if (res.status === 412 && res.data?.document) {
        // Refresh background hostDoc & markers while PRESERVING any typed draft/reply text!
        this.hostReviewReadToken += 1;
        this.hostReviewDoc = res.data.document;
        this.syncActiveReviewNotesFromHost();
        this.refreshReviewSurfaceAndHighlights();
        this.renderReviewTray();
        const msg = "Review updated elsewhere \u2014 latest threads loaded. Your draft was kept; tap Save to retry.";
        this.composerShowAlert?.(msg);
        this.notify(msg);
        return Object.freeze({ ok: false, status: res.status, data: res.data });
      }
      if (res.status === 409) {
        const msg = "File changed on disk since opened \u2014 reload file before saving a source edit.";
        this.composerShowAlert?.(msg);
        this.notify(msg);
        return Object.freeze({ ok: false, status: res.status, ...(res.data ? { data: res.data } : {}) });
      }
      const errMsg = res.error || "Could not save review update";
      this.composerShowAlert?.(errMsg);
      this.notify(errMsg);
      return Object.freeze({ ok: false, status: res.status, ...(res.data ? { data: res.data } : {}) });
    }
    if (res.data?.document) {
      this.hostReviewReadToken += 1;
      this.hostReviewDoc = res.data.document;
      if (res.data.review_md_path) this.hostReviewMdPath = res.data.review_md_path;
      if (res.data.review_md !== undefined) this.hostReviewMd = res.data.review_md;
      if (res.data.thread_id) this.activeReviewNoteId = res.data.thread_id;
      this.syncActiveReviewNotesFromHost();
      this.refreshReviewSurfaceAndHighlights();
      this.renderReviewTray();
    }
    return Object.freeze({ ok: true, status: res.status, ...(res.data ? { data: res.data } : {}) });
  }

  private async persistNewOrUpdatedNote(opts: Readonly<{
    editingId?: string;
    anchor: ReviewAnchor;
    sourceSpan?: HostReviewSourceSpan;
    comment: string;
    suggestion?: string;
    clearSuggestion?: boolean;
    expectedRevision?: number;
    opId?: string;
  }>): Promise<boolean> {
    if (!this.activeRealm || !this.activePath) return false;
    if (this.hostReviewEnabled) {
      if (opts.editingId) {
        const r = await this.mutateHostAction("revise", {
          thread_id: opts.editingId,
          comment: opts.comment,
          ...(opts.suggestion !== undefined ? { suggestion: opts.suggestion } : {}),
          ...(opts.clearSuggestion ? { clear_suggestion: true } : {}),
        }, { expectedRevision: opts.expectedRevision, opId: opts.opId });
        return r.ok;
      }
      const r = await this.mutateHostAction("create", {
        anchor: toWireAnchor(opts.anchor),
        ...(opts.sourceSpan ? { source_span: opts.sourceSpan } : {}),
        comment: opts.comment,
        ...(opts.suggestion !== undefined ? { suggestion: opts.suggestion } : {}),
      }, { expectedRevision: opts.expectedRevision, opId: opts.opId });
      return r.ok;
    }

    if (opts.editingId) {
      const res = this.reviewStore.update(this.activeRealm, this.activePath, opts.editingId, {
        comment: opts.comment,
        ...(opts.suggestion !== undefined ? { suggestion: opts.suggestion } : {}),
      });
      if (!res.persisted || !res.note) {
        const msg = this.describeStoreError(res.error);
        this.composerShowAlert?.(msg);
        this.notify(msg);
        return false;
      }
      this.activeReviewNotes = res.notes;
      this.activeReviewNoteId = res.note.id;
    } else {
      const res = this.reviewStore.add(this.activeRealm, this.activePath, {
        anchor: opts.anchor,
        comment: opts.comment,
        ...(opts.suggestion !== undefined ? { suggestion: opts.suggestion } : {}),
      });
      if (!res.persisted || !res.note) {
        const msg = this.describeStoreError(res.error);
        this.composerShowAlert?.(msg);
        this.notify(msg);
        return false;
      }
      this.activeReviewNotes = res.notes;
      this.activeReviewNoteId = res.note.id;
    }
    this.refreshReviewSurfaceAndHighlights();
    this.renderReviewTray();
    return true;
  }

  private async deleteReviewNote(id: string): Promise<void> {
    if (!this.activeRealm || !this.activePath) return;
    if (this.hostReviewEnabled) {
      const targetRealm = this.activeRealm;
      const targetPath = this.activePath;
      const targetSeq = this.requestSeq;
      const res = await this.mutateHostAction("delete", { thread_id: id });
      if (!res.ok) return;
      if (this.activeRealm !== targetRealm || this.activePath !== targetPath || this.requestSeq !== targetSeq) return;
      if (this.activeReviewNoteId === id) this.activeReviewNoteId = undefined;
      if (this.inlineDockThreadId === id) this.closeInlineDock();
      if (this.allHostThreads().length === 0) {
        this.reviewTrayOpen = false;
        this.reviewTray.hidden = true;
      }
      this.renderReviewTray();
      return;
    }
    const res = this.reviewStore.remove(this.activeRealm, this.activePath, id);
    if (!res.persisted) {
      this.notify(this.describeStoreError(res.error));
      return;
    }
    this.activeReviewNotes = res.notes;
    if (this.activeReviewNoteId === id) this.activeReviewNoteId = undefined;
    if (this.inlineDockThreadId === id) this.closeInlineDock();
    if (this.activeReviewNotes.length === 0) {
      this.reviewTrayOpen = false;
      this.reviewTray.hidden = true;
    }
    this.refreshReviewSurfaceAndHighlights();
    this.renderReviewTray();
  }

  private clearAllReviewNotes(): void {
    if (!this.activeRealm || !this.activePath || this.hostReviewEnabled) return;
    const res = this.reviewStore.clear(this.activeRealm, this.activePath);
    if (!res.persisted) {
      this.notify(this.describeStoreError(res.error));
      return;
    }
    this.activeReviewNotes = [];
    this.activeReviewNoteId = undefined;
    this.closeInlineDock();
    this.reviewTrayOpen = false;
    this.reviewTray.hidden = true;
    this.refreshReviewSurfaceAndHighlights();
    this.renderReviewTray();
    this.notify("Cleared comments for this file");
  }

  private async importLocalDraftsToHost(): Promise<void> {
    if (!this.activeRealm || !this.activePath || !this.hostReviewEnabled) return;
    const targetRealm = this.activeRealm;
    const targetPath = this.activePath;
    const localNotes = this.reviewStore.list(targetRealm, targetPath);
    if (localNotes.length === 0) return;
    const tagged = localNotes.map((n) => ({
      note: n,
      sourceId: `pt-v1:${n.id}:${n.updatedAt}`,
    }));
    const items = tagged.map(({ note: n, sourceId }) => ({
      source_id: sourceId,
      anchor: toWireAnchor(n.anchor),
      comment: n.comment,
      ...(n.kind === "suggestion" && n.suggestion !== undefined ? { suggestion: n.suggestion } : {}),
      created_at: n.createdAt,
    }));
    const res = await this.mutateHostAction("import_v1", { import_items: items });
    if (!res.ok) return;
    // Remove ONLY notes explicitly acknowledged by server receipts, scoped strictly
    // to the originally requested (targetRealm, targetPath).
    const acked = new Set(res.data?.imported_source_ids ?? []);
    const ackedSnap = tagged
      .filter((t) => acked.has(t.sourceId))
      .map((t) => Object.freeze({ id: t.note.id, updatedAt: t.note.updatedAt }));
    if (ackedSnap.length > 0) {
      this.reviewStore.removeSnapshot(targetRealm, targetPath, ackedSnap);
    }
    const skipped = res.data?.skipped_count ?? (localNotes.length - ackedSnap.length);
    if (!this.disposed && this.activeRealm === targetRealm && this.activePath === targetPath) {
      this.renderReviewTray();
      if (skipped > 0) {
        this.notify(`Synced ${ackedSnap.length} comment(s); ${skipped} remained local (limit or validation).`);
      } else {
        this.notify(ackedSnap.length === 1 ? "Synced 1 local comment to host" : `Synced ${ackedSnap.length} local comments to host`);
      }
    }
  }

  private jumpToReviewNote(note: ReviewNote): void {
    this.activeReviewNoteId = note.id;
    applyCustomReviewHighlights(this.win, this, this.docContent, this.resolvedReviewAnchors, this.activeReviewNoteId);
    this.renderInlineMarkers();
    this.renderReviewList();
    const resolved = this.resolvedReviewAnchors.get(note.id);
    if (!resolved || resolved.status === "file" || resolved.status === "unanchored") return;
    if (resolved.status === "exact") {
      const quoted = resolved.range.startContainer.parentElement ?? this.docContent;
      // The source of a rendered formula or diagram is hidden; its wrapper is on screen.
      const targetEl = atomicBlockAt(quoted) ?? quoted.closest("[hidden]")?.parentElement ?? quoted;
      targetEl.scrollIntoView({ block: "center", behavior: "smooth" });
    } else if (resolved.status === "lines") {
      resolved.scrollTarget.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }

  private renderReviewTray(): void {
    const allHost = this.allHostThreads();
    const openHostCount = allHost.filter((t) => t.status !== "resolved").length;
    const totalCount = this.hostReviewEnabled ? allHost.length : this.activeReviewNotes.length;
    const badgeCount = this.hostReviewEnabled ? (openHostCount > 0 ? openHostCount : totalCount) : totalCount;
    const localLegacy = this.hostReviewEnabled && this.activeRealm && this.activePath
      ? this.reviewStore.list(this.activeRealm, this.activePath)
      : [];

    const showBadge = this.isReviewableTextFile()
      && (totalCount > 0 || localLegacy.length > 0 || this.reviewTrayOpen);
    this.notesToggleBtn.hidden = !showBadge;
    this.notesToggleBtn.textContent = badgeCount > 0 ? `Comments (${badgeCount})` : "Comments";
    this.notesToggleBtn.setAttribute("aria-expanded", String(this.reviewTrayOpen));
    this.notesToggleBtn.setAttribute("aria-pressed", String(this.reviewTrayOpen));

    this.reviewTrayTitle.textContent = totalCount > 0 ? `Comments (${totalCount})` : "Comments";
    this.reviewModeBadge.textContent = this.hostReviewEnabled
      ? (this.hostReviewUnavailable
        ? "Host unavailable"
        : (this.hostReviewDoc && this.hostReviewDoc.revision > 0 ? `Host synced \u00b7 r${this.hostReviewDoc.revision}` : "Host synced"))
      : "Local only";
    this.reviewModeBadge.dataset.mode = this.hostReviewEnabled ? "host" : "local";
    this.reviewRefreshBtn.hidden = !this.hostReviewEnabled;
    this.reviewClearBtn.hidden = this.hostReviewEnabled || totalCount === 0;

    if (localLegacy.length > 0) {
      this.reviewImportBar.hidden = false;
      const syncBtn = el("button", "persea-fb__btn persea-fb__btn--primary persea-fb__review-mini-btn", "Sync to host", this.doc);
      syncBtn.type = "button";
      syncBtn.addEventListener("click", () => { void this.importLocalDraftsToHost(); });
      this.reviewImportBar.replaceChildren(
        el("span", "persea-fb__review-import-text", `${localLegacy.length} browser-local draft${localLegacy.length === 1 ? "" : "s"} found for this file.`, this.doc),
        syncBtn,
      );
    } else {
      this.reviewImportBar.hidden = true;
      this.reviewImportBar.replaceChildren();
    }

    if (this.hostReviewEnabled && allHost.length > 0) {
      const resolvedCount = allHost.length - openHostCount;
      this.reviewFilterBar.hidden = false;
      const makeFilterBtn = (mode: "open" | "resolved" | "all", label: string) => {
        const b = el("button", "persea-fb__btn persea-fb__review-mini-btn", label, this.doc);
        b.type = "button";
        b.setAttribute("aria-pressed", String(this.reviewFilter === mode));
        b.addEventListener("click", () => {
          this.reviewFilter = mode;
          this.syncActiveReviewNotesFromHost();
          this.refreshReviewSurfaceAndHighlights();
          this.renderReviewTray();
        });
        return b;
      };
      this.reviewFilterBar.replaceChildren(
        makeFilterBtn("open", `Open (${openHostCount})`),
        makeFilterBtn("resolved", `Resolved (${resolvedCount})`),
        makeFilterBtn("all", `All (${allHost.length})`),
      );
    } else {
      this.reviewFilterBar.hidden = true;
      this.reviewFilterBar.replaceChildren();
    }

    this.renderReviewList();
    this.renderReviewFooter();
  }

  private renderReviewList(): void {
    if (this.activeReviewNotes.length === 0) {
      this.reviewList.replaceChildren();
      return;
    }
    const hostMap = new Map<string, HostReviewThread>();
    for (const th of this.allHostThreads()) hostMap.set(th.id, th);

    const cards: HTMLElement[] = [];
    for (const note of this.activeReviewNotes) {
      const hostTh = hostMap.get(note.id);
      const resolved = this.resolvedReviewAnchors.get(note.id);
      const isActive = note.id === this.activeReviewNoteId;
      const isResolved = hostTh?.status === "resolved";
      const card = el(
        "div",
        `persea-fb__review-card${isActive ? " persea-fb__review-card--active" : ""}${isResolved ? " persea-fb__review-card--resolved" : ""}`,
        undefined,
        this.doc,
      );
      card.dataset.noteId = note.id;

      const cardTop = el("div", "persea-fb__review-card-top", undefined, this.doc);
      const jumpBtn = el("button", "persea-fb__review-jump", undefined, this.doc);
      jumpBtn.type = "button";
      const badge = el("span", `persea-fb__review-id persea-fb__review-id--${note.kind}`, note.anchor.kind === "file" ? "overall" : note.id, this.doc);
      const loc = el("span", "persea-fb__review-loc", formatAnchorLocation(note.anchor, resolved), this.doc);
      jumpBtn.append(badge, loc);
      const diskBadge = formatDiskStateBadge(hostTh?.disk_state);
      if (diskBadge) {
        jumpBtn.append(el("span", `persea-fb__disk-badge persea-fb__disk-badge--${diskBadge.tone}`, diskBadge.label, this.doc));
      } else if (note.anchor.kind === "quote" && resolved?.status === "lines") {
        jumpBtn.append(el("span", "persea-fb__review-state", "lines", this.doc));
      } else if (resolved?.status === "exact" && resolved.ambiguous) {
        jumpBtn.append(el("span", "persea-fb__review-state persea-fb__review-state--warn", "ambiguous", this.doc));
      } else if (resolved?.status === "unanchored") {
        jumpBtn.append(el("span", "persea-fb__review-state persea-fb__review-state--warn", "unanchored", this.doc));
      }
      jumpBtn.addEventListener("click", () => this.jumpToReviewNote(note));

      const cardBtns = el("div", "persea-fb__review-card-btns", undefined, this.doc);
      if (this.hostReviewEnabled && hostTh) {
        const resBtn = el("button", "persea-fb__btn persea-fb__review-mini-btn", isResolved ? "Reopen" : "Resolve", this.doc);
        resBtn.type = "button";
        resBtn.addEventListener("click", () => {
          void this.mutateHostAction(isResolved ? "reopen" : "resolve", { thread_id: hostTh.id });
        });
        cardBtns.append(resBtn);
      }
      const editBtn = el("button", "persea-fb__btn persea-fb__review-mini-btn", "Edit", this.doc);
      editBtn.type = "button";
      editBtn.addEventListener("click", () => {
        this.openReviewComposer({
          anchor: note.anchor,
          startWithSuggestion: note.kind === "suggestion",
          editingNote: note,
        });
      });
      const delBtn = el("button", "persea-fb__btn persea-fb__review-mini-btn", "Delete", this.doc);
      delBtn.type = "button";
      delBtn.title = "Delete comment";
      delBtn.setAttribute("aria-label", `Delete comment ${note.id}`);
      let confirmTrayDel = false;
      let confirmTrayTimer: ReturnType<typeof setTimeout> | undefined;
      const resetTrayDel = () => {
        confirmTrayDel = false;
        if (confirmTrayTimer !== undefined) {
          clearTimeout(confirmTrayTimer);
          confirmTrayTimer = undefined;
        }
        delBtn.textContent = "Delete";
        delBtn.classList.remove("persea-fb__btn--danger");
      };
      delBtn.addEventListener("click", () => {
        if (!confirmTrayDel) {
          confirmTrayDel = true;
          delBtn.textContent = "Confirm?";
          delBtn.classList.add("persea-fb__btn--danger");
          confirmTrayTimer = setTimeout(resetTrayDel, 4000);
          return;
        }
        resetTrayDel();
        void this.deleteReviewNote(note.id);
      });
      delBtn.addEventListener("blur", resetTrayDel);
      cardBtns.append(editBtn, delBtn);
      cardTop.append(jumpBtn, cardBtns);
      card.append(cardTop);

      const orig = hostTh?.source_span?.original_text ?? note.anchor.exact;
      if (orig) {
        const compact = orig.replace(/\s+/g, " ").trim();
        const snippet = compact.length > 140 ? `${compact.slice(0, 139)}\u2026` : compact;
        if (note.kind === "suggestion" && note.suggestion !== undefined) {
          const compactSug = note.suggestion.replace(/\s+/g, " ").trim();
          const sugSnippet = compactSug.length > 140 ? `${compactSug.slice(0, 139)}\u2026` : (compactSug || "(delete)");
          const diffEl = el("div", "persea-fb__review-diff", undefined, this.doc);
          diffEl.append(
            el("del", "persea-fb__review-del", snippet, this.doc),
            el("span", "persea-fb__review-arrow", " \u2192 ", this.doc),
            el("ins", "persea-fb__review-ins", sugSnippet, this.doc),
          );
          card.append(diffEl);
        } else {
          card.append(el("blockquote", "persea-fb__review-quote", snippet, this.doc));
        }
      }
      if (note.comment) {
        card.append(el("p", "persea-fb__review-comment", note.comment, this.doc));
      }

      if (hostTh && hostTh.replies.length > 0) {
        const repliesBox = el("div", "persea-fb__replies", undefined, this.doc);
        for (const rep of hostTh.replies) {
          const row = el("div", `persea-fb__reply persea-fb__reply--${rep.author.actor_type}`, undefined, this.doc);
          row.append(
            el("span", "persea-fb__reply-author", formatActorDisplay(rep.author), this.doc),
            el("span", "persea-fb__reply-body", rep.body, this.doc),
          );
          repliesBox.append(row);
        }
        card.append(repliesBox);
      }

      if (this.hostReviewEnabled && hostTh) {
        const replyRow = el("div", "persea-fb__reply-compose", undefined, this.doc);
        const replyInput = this.doc.createElement("input");
        replyInput.type = "text";
        replyInput.className = "persea-fb__reply-line-input";
        replyInput.placeholder = "Reply\u2026";
        replyInput.setAttribute("aria-label", `Reply to thread ${hostTh.id}`);
        const savedDraft = this.trayReplyDrafts.get(hostTh.id);
        if (savedDraft) replyInput.value = savedDraft.text;
        const replySend = el("button", "persea-fb__btn persea-fb__review-mini-btn", "Reply", this.doc);
        replySend.type = "button";
        replyInput.addEventListener("input", () => {
          const cur = this.trayReplyDrafts.get(hostTh.id);
          const trimmed = replyInput.value.trim();
          if (!replyInput.value) {
            this.trayReplyDrafts.delete(hostTh.id);
          } else {
            this.trayReplyDrafts.set(hostTh.id, {
              text: replyInput.value,
              opId: cur && cur.fp === trimmed ? cur.opId : "",
              fp: trimmed,
            });
          }
        });
        const send = async () => {
          const body = replyInput.value.trim();
          if (!body) return;
          const cur = this.trayReplyDrafts.get(hostTh.id);
          const opId = cur && cur.fp === body && cur.opId ? cur.opId : newReviewOpId();
          this.trayReplyDrafts.set(hostTh.id, { text: replyInput.value, opId, fp: body });
          replySend.disabled = true;
          const res = await this.mutateHostAction("reply", { thread_id: hostTh.id, body }, { opId });
          replySend.disabled = false;
          if (res.ok) {
            this.trayReplyDrafts.delete(hostTh.id);
            replyInput.value = "";
            this.renderReviewTray();
          }
        };
        replySend.addEventListener("click", () => { void send(); });
        replyInput.addEventListener("keydown", (ev) => {
          if (ev.isComposing || ev.keyCode === 229) return;
          if (ev.key === "Enter") {
            ev.preventDefault();
            void send();
          }
        });
        replyRow.append(replyInput, replySend);
        card.append(replyRow);
      }
      cards.push(card);
    }
    this.reviewList.replaceChildren(...cards);
  }

  private renderReviewFooter(): void {
    const count = this.hostReviewEnabled ? this.allHostThreads().length : this.activeReviewNotes.length;
    this.reviewFooter.hidden = count === 0;
    if (count === 0) return;

    const targets = this.options.composerBridge?.listTargets() ?? [];
    const hasComposer = targets.length > 0;
    this.reviewInsertBtn.hidden = !hasComposer;
    this.reviewCopyBtn.classList.toggle("persea-fb__btn--primary", !hasComposer);
    this.reviewCopyBtn.textContent = this.hostReviewEnabled
      ? "Copy agent handoff"
      : (hasComposer ? "Copy Markdown" : "Copy review Markdown");
    this.reviewCriticBtn.hidden = !(this.hostReviewEnabled && this.activeFileKind === "markdown");
    const clearLabel = this.reviewClearAfterInput.parentElement;
    // Never auto-clear durable host-synced threads on composer insert!
    if (clearLabel) clearLabel.hidden = !hasComposer || this.hostReviewEnabled;

    if (!hasComposer) {
      this.selectedComposerTargetId = undefined;
      this.reviewTargetSelect.hidden = true;
      this.reviewTargetSelect.replaceChildren();
      return;
    }

    const defaultId = this.options.composerBridge?.getDefaultTargetId?.();
    const realmMatch = targets.find((t) => t.realm === this.activeRealm)?.id;
    const prev = this.selectedComposerTargetId;
    const chosen = (prev && targets.some((t) => t.id === prev))
      ? prev
      : (defaultId && targets.some((t) => t.id === defaultId) ? defaultId : (realmMatch ?? targets[0]!.id));
    this.selectedComposerTargetId = chosen;

    if (targets.length > 1) {
      this.reviewTargetSelect.replaceChildren(
        ...targets.map((t) => {
          const opt = this.doc.createElement("option");
          opt.value = t.id;
          opt.textContent = t.label;
          return opt;
        }),
      );
      this.reviewTargetSelect.value = chosen;
      this.reviewTargetSelect.hidden = false;
    } else {
      this.reviewTargetSelect.hidden = true;
      this.reviewTargetSelect.replaceChildren();
    }
  }

  private buildExportMarkdown(): string {
    if (this.hostReviewEnabled) {
      return formatAgentHandoffMarkdown(this.activePath, this.activeRealm, this.allHostThreads(), {
        reviewMdPath: this.hostReviewMdPath,
        resolvedMap: this.resolvedReviewAnchors,
      });
    }
    return formatReviewNotesMarkdown(this.activePath, this.activeReviewNotes, this.resolvedReviewAnchors);
  }

  private insertReviewNotesIntoComposer(): void {
    if (!this.options.composerBridge || !this.activePath) return;
    const exportCount = this.hostReviewEnabled ? this.allHostThreads().length : this.activeReviewNotes.length;
    if (exportCount === 0) return;
    const liveTargets = this.options.composerBridge.listTargets();
    const boundId = this.selectedComposerTargetId;
    if (!boundId || !liveTargets.some((t) => t.id === boundId)) {
      this.selectedComposerTargetId = undefined;
      this.renderReviewFooter();
      this.notify(
        liveTargets.length > 0
          ? "Target session changed or closed \u2014 confirm the target pane and click Insert again."
          : "Target Composer is unavailable \u2014 use Copy Markdown instead.",
      );
      return;
    }

    const exportedNotes = [...this.activeReviewNotes];
    const markdown = this.buildExportMarkdown();
    const stageResult = this.options.composerBridge.insertIntoComposer(markdown, boundId);
    if (stageResult === "too_large") {
      this.notify("Combined draft exceeds the 256 KiB terminal paste limit \u2014 use Copy Markdown instead.");
      return;
    }
    if (stageResult === "recovery_pending") {
      this.notify("Composer has a pending Insert or Restore notice \u2014 resolve it first or use Copy Markdown.");
      return;
    }
    if (stageResult === "unavailable") {
      this.selectedComposerTargetId = undefined;
      this.renderReviewFooter();
      this.notify("Target Composer is unavailable \u2014 use Copy Markdown instead.");
      return;
    }

    const n = exportCount;
    if (!this.hostReviewEnabled && this.reviewClearAfterInput.checked) {
      if (stageResult === "staged_ephemeral") {
        this.notify(
          n === 1
            ? "Inserted 1 comment (tab-only draft) \u2014 kept saved comment as durable backup."
            : `Inserted ${n} comments (tab-only draft) \u2014 kept saved comments as durable backup.`,
        );
        return;
      }
      const snapshot = exportedNotes.map((note) => Object.freeze({ id: note.id, updatedAt: note.updatedAt }));
      const removed = this.reviewStore.removeSnapshot(this.activeRealm, this.activePath, snapshot);
      if (removed.persisted) {
        this.activeReviewNotes = removed.notes;
        if (this.activeReviewNoteId && !removed.notes.some((note) => note.id === this.activeReviewNoteId)) {
          this.activeReviewNoteId = undefined;
        }
        if (removed.notes.length === 0) {
          this.reviewTrayOpen = false;
          this.reviewTray.hidden = true;
        }
        this.refreshReviewSurfaceAndHighlights();
        this.renderReviewTray();
      }
    }
    this.notify(n === 1 ? "Inserted 1 comment into Composer" : `Inserted ${n} comments into Composer`);
  }

  private copyReviewNotesMarkdown(): void {
    if (!this.activePath) return;
    const markdown = this.buildExportMarkdown();
    if (!markdown) return;
    const n = this.hostReviewEnabled ? this.allHostThreads().length : this.activeReviewNotes.length;
    void copyTextDeviceLocal(markdown).then((ok) => {
      if (this.disposed) return;
      this.notify(
        ok
          ? (this.hostReviewEnabled
            ? "Copied agent review handoff"
            : (n === 1 ? "Copied 1 comment as Markdown" : `Copied ${n} comments as Markdown`))
          : "Copy unavailable",
      );
    });
  }

  private async copyCriticMarkupExport(): Promise<void> {
    if (!this.activeRealm || !this.activePath || !this.hostReviewEnabled) return;
    const res = await this.hostReviewClient.getDoc(this.activeRealm, this.activePath, { critic: true });
    if (this.disposed) return;
    if (res.ok && res.data.critic_md && !res.data.critic_reason) {
      const ok = await copyTextDeviceLocal(res.data.critic_md);
      this.notify(ok ? "Copied read-only CriticMarkup export" : "Copy unavailable");
      return;
    }
    const reason = res.ok ? res.data.critic_reason : res.error;
    const fallback = this.buildExportMarkdown();
    if (fallback) {
      const copied = await copyTextDeviceLocal(fallback);
      if (this.disposed) return;
      if (!copied) {
        this.notify(reason ? `CriticMarkup unavailable (${reason}) \u2014 clipboard copy unavailable.` : "Copy unavailable");
        return;
      }
    }
    this.notify(reason ? `CriticMarkup unavailable (${reason}) \u2014 copied structured handoff instead.` : "CriticMarkup unavailable \u2014 copied structured handoff.");
  }
}

function safeBrowserStorage(win: Window): Storage | undefined {
  try {
    return win.localStorage;
  } catch {
    return undefined;
  }
}
