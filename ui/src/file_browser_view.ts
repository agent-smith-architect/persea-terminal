import { boundedFetch } from "./bounded_fetch";
import {
  applyCustomReviewHighlights,
  buildIndexedTextSurface,
  captureSelectionAnchor,
  clearCustomReviewHighlights,
  FileReviewNoteStore,
  formatAnchorLocation,
  formatReviewNotesMarkdown,
  MAX_REVIEW_COMMENT_CHARS,
  MAX_REVIEW_EXACT_CHARS,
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
import { renderSafeMarkdown } from "./markdown_render";
import {
  detectSyntaxLanguage,
  INITIAL_HIGHLIGHT_STATE,
  renderHighlightedLine,
  syntaxLanguageLabel,
  type SyntaxLanguage,
} from "./syntax_highlight";
import { copyTextDeviceLocal } from "./terminal_links_ui";
import "./file_browser.css";

const REALM_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const MAX_HISTORY_ENTRIES = 64;
const MAX_HIGHLIGHT_LINES = 4000;
const MAX_HIGHLIGHT_CHARS = 262_144;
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
  mode: "page" | "drawer";
  initial?: FileLocation;
  win?: Window;
  fetch?: typeof boundedFetch;
  onLocationChanged?: (loc: FileLocation) => void;
  onToast?: (message: string) => void;
  composerBridge?: ReviewComposerBridge;
}>;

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
  const href = rawHref.trim();
  if (!href || href.length > 1024) return undefined;
  if (/[\u0000-\u0020\u007f\\]/.test(href)) return undefined;
  if (href.startsWith("//") || href.startsWith("#")) return undefined;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(href)) return undefined;

  let pathPart = href;
  let lineRange: Readonly<{ start: number; end: number }> | undefined;
  const hashIdx = pathPart.indexOf("#");
  if (hashIdx >= 0) {
    lineRange = parseFileLineHash(pathPart.slice(hashIdx));
    pathPart = pathPart.slice(0, hashIdx);
  }
  const queryIdx = pathPart.indexOf("?");
  if (queryIdx >= 0) {
    pathPart = pathPart.slice(0, queryIdx);
  }
  if (!pathPart) return undefined;

  let decoded = pathPart;
  try {
    decoded = decodeURIComponent(pathPart);
  } catch {
    return undefined;
  }
  if (/[\u0000\r\n\\]/.test(decoded)) return undefined;

  const baseDir = currentFilePath.includes("/")
    ? currentFilePath.slice(0, currentFilePath.lastIndexOf("/")) || "/"
    : "/";
  const rawJoined = decoded.startsWith("/") ? decoded : `${baseDir === "/" ? "" : baseDir}/${decoded}`;
  const outParts: string[] = [];
  for (const seg of rawJoined.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (outParts.length > 0) outParts.pop();
      continue;
    }
    outParts.push(seg);
  }
  const normalized = `/${outParts.join("/")}`;
  return Object.freeze({
    path: normalized,
    ...(lineRange ? { line: lineRange.start, endLine: lineRange.end } : {}),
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
  maxLines = MAX_HIGHLIGHT_LINES,
  maxChars = MAX_HIGHLIGHT_CHARS,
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
  private readonly backBtn: HTMLButtonElement;
  private readonly fwdBtn: HTMLButtonElement;
  private readonly upBtn: HTMLButtonElement;
  private readonly realmSelect?: HTMLSelectElement;
  private readonly realmBadge?: HTMLSpanElement;
  private readonly breadcrumb: HTMLElement;
  private readonly editPathBtn: HTMLButtonElement;
  private readonly pathForm: HTMLFormElement;
  private readonly pathInput: HTMLInputElement;
  private readonly langBadge: HTMLSpanElement;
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
  private readonly body: HTMLDivElement;
  private readonly reviewTray: HTMLElement;
  private readonly reviewTrayTitle: HTMLSpanElement;
  private readonly reviewClearBtn: HTMLButtonElement;
  private readonly reviewEditor: HTMLFormElement;
  private readonly reviewEditorTarget: HTMLDivElement;
  private readonly reviewCommentInput: HTMLTextAreaElement;
  private readonly reviewCommentCounter: HTMLSpanElement;
  private readonly reviewSuggestToggle: HTMLButtonElement;
  private readonly reviewSuggestWrap: HTMLDivElement;
  private readonly reviewSuggestInput: HTMLTextAreaElement;
  private readonly reviewSuggestCounter: HTMLSpanElement;
  private readonly reviewSaveBtn: HTMLButtonElement;
  private readonly reviewList: HTMLDivElement;
  private readonly reviewFooter: HTMLDivElement;
  private readonly reviewTargetSelect: HTMLSelectElement;
  private readonly reviewInsertBtn: HTMLButtonElement;
  private readonly reviewCopyBtn: HTMLButtonElement;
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
  private activeFileKind: "none" | "dir" | "text" | "markdown" | "csv" | "tsv" | "json" | "image" | "pdf" | "binary" = "none";
  private activeSyntaxLang?: SyntaxLanguage;
  private activeViewMode: ActiveViewMode = "plain";
  private activeImageEl?: HTMLImageElement;
  private activeImageWrapEl?: HTMLDivElement;
  private activePdfState?: Readonly<{ realm: string; stat: FileStat; totalBytes: number; coarseMobile: boolean }>;
  private activeCodeLines: string[] = [];
  private activeCodeRowEls: HTMLElement[] = [];
  private indexedSurface?: IndexedTextSurface;
  private activeReviewNotes: readonly ReviewNote[] = [];
  private resolvedReviewAnchors = new Map<string, ResolvedAnchor>();
  private activeReviewNoteId?: string;
  private reviewTrayOpen = false;
  private reviewEditorOpen = false;
  private reviewEditingId?: string;
  private reviewDraftAnchor?: ReviewAnchor;
  private reviewSuggestEnabled = false;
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
  private requestSeq = 0;
  private abortController?: AbortController;
  private readonly cleanup: Array<() => void> = [];
  private disposed = false;

  constructor(private readonly options: FileBrowserViewOptions) {
    this.win = options.win ?? window;
    this.doc = this.win.document;
    this.fetchImpl = options.fetch ?? boundedFetch;
    this.realms = options.realms.filter((r) => REALM_RE.test(r));
    this.reviewStore = new FileReviewNoteStore(safeBrowserStorage(this.win));
    this.activeRealm = options.initial?.realm && this.realms.includes(options.initial.realm)
      ? options.initial.realm
      : (this.realms[0] ?? "");

    const rootEl = el("div", `persea-fb persea-fb--${options.mode}`, undefined, this.doc);

    // Top bar: Back/Forward/Up + realm picker + Roots + custom drawer slot
    const topBar = el("header", "persea-fb__top", undefined, this.doc);
    const leftGroup = el("div", "persea-fb__left", undefined, this.doc);
    if (options.mode === "page") {
      const home = el("a", "persea-fb__home", "\u2190 Dashboard", this.doc);
      home.href = "/";
      leftGroup.append(home);
    }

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

    const rootsBtn = el("button", "persea-fb__btn", "Roots", this.doc);
    rootsBtn.type = "button";
    rootsBtn.title = "Show configured root directories";
    rootsBtn.addEventListener("click", () => {
      if (this.activeRealm) void this.open({ realm: this.activeRealm });
    });
    leftGroup.append(rootsBtn);

    const headerActionsSlot = el("div", "persea-fb__slot", undefined, this.doc);
    topBar.append(leftGroup, headerActionsSlot);

    // Secondary path & actions bar
    const subBar = el("div", "persea-fb__sub", undefined, this.doc);
    const pathZone = el("div", "persea-fb__path-zone", undefined, this.doc);
    const breadcrumb = el("nav", "persea-fb__crumbs", undefined, this.doc);
    breadcrumb.setAttribute("aria-label", "File path");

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

    const addNoteBtn = el("button", "persea-fb__btn persea-fb__note-add-btn", "Note", this.doc);
    addNoteBtn.type = "button";
    addNoteBtn.hidden = true;
    addNoteBtn.title = "Add review note (Alt+Shift+N)";
    addNoteBtn.addEventListener("pointerdown", (event) => {
      const captured = this.captureLiveBodySelection();
      this.pendingPointerSelection = captured;
      // Preserve selection visually on click so clicking + Note does not wipe
      // the live browser range before the click handler opens the composer.
      if (captured) event.preventDefault();
    });
    addNoteBtn.addEventListener("click", () => {
      const snapped = this.pendingPointerSelection;
      this.pendingPointerSelection = undefined;
      this.openNoteComposerFromCapture(snapped ?? this.captureLiveBodySelection());
    });

    const notesToggleBtn = el("button", "persea-fb__btn persea-fb__notes-toggle-btn", "Notes", this.doc);
    notesToggleBtn.type = "button";
    notesToggleBtn.hidden = true;
    notesToggleBtn.title = "Toggle review notes tray";
    notesToggleBtn.setAttribute("aria-expanded", "false");
    notesToggleBtn.addEventListener("click", () => {
      this.setReviewTrayOpen(!this.reviewTrayOpen);
    });

    const copyPathBtn = el("button", "persea-fb__btn", "Copy path", this.doc);
    copyPathBtn.type = "button";
    copyPathBtn.disabled = true;
    copyPathBtn.addEventListener("click", () => {
      if (!this.activePath) return;
      void copyTextDeviceLocal(this.activePath).then((ok) => {
        this.notify(ok ? "Path copied to this device" : "Copy unavailable");
      });
    });

    const copyContentBtn = el("button", "persea-fb__btn", "Copy contents", this.doc);
    copyContentBtn.type = "button";
    copyContentBtn.hidden = true;
    copyContentBtn.addEventListener("click", () => {
      if (this.activeTextTruncated || this.activePreviewText === undefined) return;
      void copyTextDeviceLocal(this.activePreviewText).then((ok) => {
        this.notify(ok ? "File contents copied" : "Copy unavailable");
      });
    });

    const downloadLink = el("a", "persea-fb__btn persea-fb__download", "Download", this.doc);
    downloadLink.hidden = true;
    downloadLink.setAttribute("download", "");

    fileActions.append(langBadge, viewToggleBtn, findBtn, addNoteBtn, notesToggleBtn, copyPathBtn, copyContentBtn, downloadLink);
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

    const body = el("div", "persea-fb__body", undefined, this.doc);
    body.tabIndex = 0;

    // Collapsible selection-based Review Notes tray (zero footprint when hidden)
    const reviewTray = el("section", "persea-fb__review-tray", undefined, this.doc);
    reviewTray.hidden = true;
    reviewTray.setAttribute("aria-label", "Review notes");

    const reviewHead = el("div", "persea-fb__review-head", undefined, this.doc);
    const reviewTrayTitle = el("span", "persea-fb__review-title", "Review notes", this.doc);
    const reviewHeadActions = el("div", "persea-fb__review-head-actions", undefined, this.doc);
    const reviewClearBtn = el("button", "persea-fb__btn persea-fb__review-clear", "Clear all", this.doc);
    reviewClearBtn.type = "button";
    reviewClearBtn.hidden = true;
    reviewClearBtn.addEventListener("click", () => this.clearAllReviewNotes());
    const reviewCloseBtn = el("button", "persea-fb__btn persea-fb__review-close", "\u00d7", this.doc);
    reviewCloseBtn.type = "button";
    reviewCloseBtn.title = "Close review notes";
    reviewCloseBtn.setAttribute("aria-label", "Close review notes");
    reviewCloseBtn.addEventListener("click", () => this.setReviewTrayOpen(false));
    reviewHeadActions.append(reviewClearBtn, reviewCloseBtn);
    reviewHead.append(reviewTrayTitle, reviewHeadActions);

    const reviewEditor = el("form", "persea-fb__review-editor", undefined, this.doc);
    reviewEditor.hidden = true;
    const reviewEditorTarget = el("div", "persea-fb__review-target", undefined, this.doc);
    const reviewCommentInput = this.doc.createElement("textarea");
    reviewCommentInput.className = "persea-fb__review-textarea";
    reviewCommentInput.rows = 2;
    reviewCommentInput.maxLength = MAX_REVIEW_COMMENT_CHARS;
    reviewCommentInput.placeholder = "Add review comment\u2026 (Ctrl/Cmd+Enter to save)";
    reviewCommentInput.setAttribute("aria-label", "Review comment");
    const reviewCommentCounter = el("span", "persea-fb__review-counter", "", this.doc);
    reviewCommentCounter.hidden = true;

    const reviewSuggestWrap = el("div", "persea-fb__review-suggest-wrap", undefined, this.doc);
    reviewSuggestWrap.hidden = true;
    const reviewSuggestHeader = el("div", "persea-fb__review-suggest-head", undefined, this.doc);
    const reviewSuggestLabel = el("label", "persea-fb__review-suggest-label", "Suggested replacement:", this.doc);
    const reviewSuggestCounter = el("span", "persea-fb__review-counter", "", this.doc);
    reviewSuggestCounter.hidden = true;
    reviewSuggestHeader.append(reviewSuggestLabel, reviewSuggestCounter);
    const reviewSuggestInput = this.doc.createElement("textarea");
    reviewSuggestInput.className = "persea-fb__review-textarea persea-fb__review-suggest-input";
    reviewSuggestInput.rows = 2;
    reviewSuggestInput.maxLength = MAX_REVIEW_SUGGESTION_CHARS;
    reviewSuggestInput.setAttribute("aria-label", "Suggested replacement text");
    reviewSuggestWrap.append(reviewSuggestHeader, reviewSuggestInput);

    const reviewEditorBar = el("div", "persea-fb__review-editor-bar", undefined, this.doc);
    const reviewSuggestToggle = el("button", "persea-fb__btn persea-fb__review-suggest-toggle", "+ Suggest edit", this.doc);
    reviewSuggestToggle.type = "button";
    reviewSuggestToggle.hidden = true;
    reviewSuggestToggle.setAttribute("aria-pressed", "false");
    reviewSuggestToggle.addEventListener("click", () => this.toggleReviewSuggestionField());

    const reviewEditorButtons = el("div", "persea-fb__review-editor-btns", undefined, this.doc);
    const reviewCancelBtn = el("button", "persea-fb__btn persea-fb__review-cancel", "Cancel", this.doc);
    reviewCancelBtn.type = "button";
    reviewCancelBtn.addEventListener("click", () => this.cancelReviewEditor());
    const reviewSaveBtn = el("button", "persea-fb__btn persea-fb__btn--primary persea-fb__review-save", "Save note", this.doc);
    reviewSaveBtn.type = "submit";
    reviewEditorButtons.append(reviewCancelBtn, reviewSaveBtn);
    reviewEditorBar.append(reviewSuggestToggle, reviewCommentCounter, reviewEditorButtons);

    const onEditorKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        this.saveReviewEditor();
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        this.cancelReviewEditor();
      }
    };
    reviewCommentInput.addEventListener("keydown", onEditorKeyDown);
    reviewCommentInput.addEventListener("input", () => this.syncEditorCharCounters());
    reviewSuggestInput.addEventListener("keydown", onEditorKeyDown);
    reviewSuggestInput.addEventListener("input", () => this.syncEditorCharCounters());
    reviewEditor.addEventListener("submit", (event) => {
      event.preventDefault();
      this.saveReviewEditor();
    });
    reviewEditor.append(reviewEditorTarget, reviewCommentInput, reviewSuggestWrap, reviewEditorBar);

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
    const reviewClearAfterLabel = el("label", "persea-fb__review-clear-after", undefined, this.doc);
    const reviewClearAfterInput = this.doc.createElement("input");
    reviewClearAfterInput.type = "checkbox";
    reviewClearAfterLabel.append(reviewClearAfterInput, this.doc.createTextNode("Clear after insert"));
    reviewFooter.append(reviewTargetSelect, reviewInsertBtn, reviewCopyBtn, reviewClearAfterLabel);

    const reviewScroll = el("div", "persea-fb__review-scroll", undefined, this.doc);
    reviewScroll.append(reviewEditor, reviewList, reviewFooter);
    reviewTray.append(reviewHead, reviewScroll);

    rootEl.append(topBar, subBar, findBar, statusBanner, body, reviewTray);

    // Keyboard shortcuts: standalone `/file` binds at document scope so Ctrl/Cmd+F
    // works right after load even when focus is on body; drawer stays rootEl-scoped
    // so terminal shortcuts beside the drawer are never hijacked.
    const onShortcutKeyDown = (event: KeyboardEvent) => {
      if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === "n") {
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
        if (this.reviewEditorOpen) {
          event.preventDefault();
          event.stopPropagation();
          this.cancelReviewEditor();
          this.body.focus({ preventScroll: true });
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
      if (this.disposed || this.addNoteBtn.hidden) return;
      this.syncSelectionNoteAffordance();
    };
    const onStorageChange = (event: StorageEvent) => {
      if (this.disposed || (event.key !== null && event.key !== REVIEW_STORAGE_KEY)) return;
      if (this.activeRealm && this.activePath && this.isReviewableTextFile()) {
        this.activeReviewNotes = this.reviewStore.list(this.activeRealm, this.activePath);
        this.refreshReviewSurfaceAndHighlights();
        this.renderReviewTray();
      }
    };
    this.doc.addEventListener("selectionchange", onSelectionChange);
    this.win.addEventListener("storage", onStorageChange);
    this.cleanup.push(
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
    this.breadcrumb = breadcrumb;
    this.editPathBtn = editPathBtn;
    this.pathForm = pathForm;
    this.pathInput = pathInput;
    this.langBadge = langBadge;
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
    this.body = body;
    this.reviewTray = reviewTray;
    this.reviewTrayTitle = reviewTrayTitle;
    this.reviewClearBtn = reviewClearBtn;
    this.reviewEditor = reviewEditor;
    this.reviewEditorTarget = reviewEditorTarget;
    this.reviewCommentInput = reviewCommentInput;
    this.reviewCommentCounter = reviewCommentCounter;
    this.reviewSuggestToggle = reviewSuggestToggle;
    this.reviewSuggestWrap = reviewSuggestWrap;
    this.reviewSuggestInput = reviewSuggestInput;
    this.reviewSuggestCounter = reviewSuggestCounter;
    this.reviewSaveBtn = reviewSaveBtn;
    this.reviewList = reviewList;
    this.reviewFooter = reviewFooter;
    this.reviewTargetSelect = reviewTargetSelect;
    this.reviewInsertBtn = reviewInsertBtn;
    this.reviewCopyBtn = reviewCopyBtn;
    this.reviewClearAfterInput = reviewClearAfterInput;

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

  async open(target: FileLocation, navOpts?: OpenNavOptions): Promise<void> {
    if (this.disposed) return;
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
    this.activeFileKind = "none";
    this.activeSyntaxLang = undefined;
    this.activeViewMode = "plain";
    this.activeImageEl = undefined;
    this.activeImageWrapEl = undefined;
    this.activePdfState = undefined;
    this.activeCodeLines = [];
    this.activeCodeRowEls = [];
    this.indexedSurface = undefined;
    this.resetReviewState();
    this.resetFileButtons();
    this.hideBanner();

    if (!realm) {
      this.syncNavButtons();
      this.renderEmpty("File browser is not enabled on any configured realm.");
      return;
    }

    this.recordHistory(this.currentLocation, navOpts?.historyMode ?? "push");
    this.syncNavButtons();
    this.options.onLocationChanged?.(this.currentLocation);

    if (!this.activePath) {
      this.renderRootsLoading();
      await this.loadAndRenderRoots(realm, seq, controller.signal);
      return;
    }

    this.copyPathBtn.disabled = false;
    this.body.replaceChildren(el("p", "persea-fb__loading", "Loading\u2026", this.doc));

    try {
      const statResp = await this.fetchImpl(
        `/api/files/stat?realm=${encodeURIComponent(realm)}&path=${encodeURIComponent(this.activePath)}`,
        { method: "GET", cache: "no-store", credentials: "same-origin", signal: controller.signal },
      );
      if (this.isStale(seq)) return;
      if (!statResp.ok) {
        const errInfo = await this.readErrorBody(statResp);
        await this.renderErrorWithRoots(realm, errInfo.code, errInfo.error, seq, controller.signal);
        return;
      }
      const stat = (await statResp.json()) as FileStat;
      if (this.isStale(seq)) return;
      this.activePath = stat.path;
      this.activeParentPath = computeParentWithinRoot(stat.root_path, stat.path);
      this.replaceCurrentHistoryEntry(this.currentLocation);
      this.syncNavButtons();
      this.renderBreadcrumbs(stat.root_label, stat.root_path, stat.path);
      this.options.onLocationChanged?.(this.currentLocation);

      if (stat.kind === "dir") {
        this.activeFileKind = "dir";
        await this.loadDirectory(realm, stat.path, seq, controller.signal);
      } else {
        await this.loadFile(realm, stat, seq, controller.signal);
      }
    } catch (err) {
      if (this.isStale(seq) || (err instanceof DOMException && err.name === "AbortError")) return;
      this.renderEmpty("Could not load file metadata.");
    }
  }

  goBack(): void {
    if (this.historyIdx <= 0) return;
    this.historyIdx--;
    const target = this.history[this.historyIdx];
    if (target) void this.open(target, { historyMode: "none" });
  }

  goForward(): void {
    if (this.historyIdx < 0 || this.historyIdx >= this.history.length - 1) return;
    this.historyIdx++;
    const target = this.history[this.historyIdx];
    if (target) void this.open(target, { historyMode: "none" });
  }

  goUp(): void {
    if (!this.activeRealm || !this.activeParentPath) return;
    void this.open({ realm: this.activeRealm, path: this.activeParentPath });
  }

  dispose(): void {
    this.disposed = true;
    this.dirFilterInput = undefined;
    this.abortController?.abort();
    clearCustomReviewHighlights(this.win, this);
    for (const fn of this.cleanup.splice(0)) fn();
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

  private notify(message: string): void {
    if (this.options.onToast) {
      this.options.onToast(message);
    } else {
      this.showBanner(message, "info");
      this.win.setTimeout(() => {
        if (!this.disposed && this.statusBanner.textContent === message) this.hideBanner();
      }, 2200);
    }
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
    this.addNoteBtn.textContent = "Note";
    this.notesToggleBtn.hidden = true;
    this.notesToggleBtn.setAttribute("aria-expanded", "false");
    this.langBadge.hidden = true;
    this.langBadge.textContent = "";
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
  }

  private renderEmpty(message: string): void {
    this.breadcrumb.replaceChildren();
    this.body.replaceChildren(el("p", "persea-fb__empty", message, this.doc));
  }

  private renderRootsLoading(): void {
    this.breadcrumb.replaceChildren(el("span", "persea-fb__crumb-current", "Configured roots", this.doc));
    this.body.replaceChildren(el("p", "persea-fb__loading", "Loading roots\u2026", this.doc));
  }

  private renderBreadcrumbs(rootLabel: string, rootPath: string, currentPath: string): void {
    const segs = breadcrumbSegments(rootLabel, rootPath, currentPath);
    const nodes: Node[] = [];
    segs.forEach((seg, idx) => {
      if (idx > 0) nodes.push(el("span", "persea-fb__crumb-sep", "/", this.doc));
      if (idx === segs.length - 1) {
        nodes.push(el("span", "persea-fb__crumb-current", seg.label, this.doc));
      } else {
        const btn = el("button", "persea-fb__crumb-btn", seg.label, this.doc);
        btn.type = "button";
        btn.addEventListener("click", () => {
          void this.open({ realm: this.activeRealm, path: seg.path });
        });
        nodes.push(btn);
      }
    });
    this.breadcrumb.replaceChildren(...nodes);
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
    try {
      const roots = await this.fetchRoots(realm, signal);
      if (this.isStale(seq)) return;
      if (roots.length === 0) {
        this.renderEmpty(`No browsable roots configured for realm "${realm}".`);
        return;
      }
      if (roots.length === 1) {
        await this.open({ realm, path: roots[0]!.path }, { historyMode: "replace" });
        return;
      }
      const list = el("div", "persea-fb__roots", undefined, this.doc);
      for (const r of roots) {
        const card = el("button", "persea-fb__root-card", undefined, this.doc);
        card.type = "button";
        card.append(
          el("strong", "persea-fb__root-label", r.label, this.doc),
          el("span", "persea-fb__root-path", r.path, this.doc),
        );
        card.addEventListener("click", () => {
          void this.open({ realm, path: r.path });
        });
        list.append(card);
      }
      this.body.replaceChildren(list);
    } catch (err) {
      if (this.isStale(seq) || (err instanceof DOMException && err.name === "AbortError")) return;
      this.renderEmpty("Could not load configured roots.");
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
    this.breadcrumb.replaceChildren(el("span", "persea-fb__crumb-current", this.activePath || "Unavailable", this.doc));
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
      if (this.isStale(seq)) return;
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
    this.body.replaceChildren(box);
  }

  private async loadDirectory(realm: string, dirPath: string, seq: number, signal: AbortSignal): Promise<void> {
    const resp = await this.fetchImpl(
      `/api/files/list?realm=${encodeURIComponent(realm)}&path=${encodeURIComponent(dirPath)}`,
      { method: "GET", cache: "no-store", credentials: "same-origin", signal },
    );
    if (this.isStale(seq)) return;
    if (!resp.ok) {
      const errInfo = await this.readErrorBody(resp);
      this.renderEmpty(errInfo.error);
      return;
    }
    const payload = (await resp.json()) as FileListPayload;
    if (this.isStale(seq)) return;
    if (payload.truncated) {
      this.showBanner(`Showing first ${payload.entries.length} entries (directory truncated).`, "warn");
    }

    const wrap = el("div", "persea-fb__dir", undefined, this.doc);
    const filterInput = this.doc.createElement("input");
    filterInput.type = "search";
    filterInput.className = "persea-fb__filter";
    filterInput.placeholder = `Filter ${payload.entries.length} items\u2026`;
    filterInput.setAttribute("aria-label", "Filter directory entries");
    wrap.append(filterInput);

    const listEl = el("div", "persea-fb__dir-list", undefined, this.doc);
    wrap.append(listEl);

    const renderEntries = (query: string) => {
      const q = query.trim().toLowerCase();
      const rows: HTMLElement[] = [];
      if (payload.parent_path && !q) {
        const up = el("button", "persea-fb__dir-row persea-fb__dir-row--dir", undefined, this.doc);
        up.type = "button";
        up.append(
          el("span", "persea-fb__dir-name", "\uD83D\uDCC1 ..", this.doc),
          el("span", "persea-fb__dir-meta", "parent", this.doc),
        );
        up.addEventListener("click", () => {
          void this.open({ realm, path: payload.parent_path! });
        });
        rows.push(up);
      }
      for (const entry of payload.entries) {
        if (q && !entry.name.toLowerCase().includes(q)) continue;
        if (entry.kind === "other") {
          const row = el("div", "persea-fb__dir-row persea-fb__dir-row--other", undefined, this.doc);
          row.append(
            el("span", "persea-fb__dir-name", entry.name, this.doc),
            el("span", "persea-fb__dir-meta", "unreadable", this.doc),
          );
          rows.push(row);
          continue;
        }
        const row = el("button", `persea-fb__dir-row persea-fb__dir-row--${entry.kind}`, undefined, this.doc);
        row.type = "button";
        const icon = entry.kind === "dir" ? "\uD83D\uDCC1 " : "\uD83D\uDCC4 ";
        const metaParts: string[] = [];
        if (entry.kind === "file") metaParts.push(formatByteSize(entry.size));
        const age = formatModTime(entry.mod_time);
        if (age) metaParts.push(age);
        row.append(
          el("span", "persea-fb__dir-name", `${icon}${entry.name}`, this.doc),
          el("span", "persea-fb__dir-meta", metaParts.join(" \u00b7 "), this.doc),
        );
        row.addEventListener("click", () => {
          void this.open({ realm, path: entry.path });
        });
        rows.push(row);
      }
      if (rows.length === 0) {
        listEl.replaceChildren(el("p", "persea-fb__empty", q ? "No matching entries." : "Empty directory.", this.doc));
      } else {
        listEl.replaceChildren(...rows);
      }
    };

    filterInput.addEventListener("input", () => renderEntries(filterInput.value));
    filterInput.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (filterInput.value) {
          filterInput.value = "";
          renderEntries("");
        } else {
          this.body.focus({ preventScroll: true });
        }
      }
    });
    this.dirFilterInput = filterInput;
    renderEntries("");
    this.body.replaceChildren(wrap);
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
    this.body.replaceChildren(wrap);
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

    this.body.replaceChildren(wrap);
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
    this.body.replaceChildren(box);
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
    this.body.replaceChildren(box);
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
    if (this.isStale(seq)) return;
    if (!rawResp.ok) {
      const errInfo = await this.readErrorBody(rawResp);
      this.renderEmpty(errInfo.error);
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

    const text = await rawResp.text();
    if (this.isStale(seq)) return;

    this.activePreviewText = text;
    this.activeTextTruncated = truncated;
    if (truncated) {
      this.showBanner(
        `Preview truncated at ${formatByteSize(text.length)} of ${formatByteSize(totalBytes)}. Use Download for the full file.`,
        "warn",
      );
      this.copyContentBtn.hidden = false;
      this.copyContentBtn.disabled = true;
      this.copyContentBtn.title = "Copy contents is disabled for truncated previews \u2014 use Download";
    } else {
      this.copyContentBtn.hidden = false;
      this.copyContentBtn.disabled = false;
      this.copyContentBtn.title = "Copy full file contents to this device";
    }

    this.activeSyntaxLang = detectSyntaxLanguage(stat.name);
    if (this.activeSyntaxLang) {
      this.showLangBadge(syntaxLanguageLabel(this.activeSyntaxLang));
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
    } else if (isJsonFilename(stat.name) && !truncated && text.length <= MAX_HIGHLIGHT_CHARS) {
      this.activeFileKind = "json";
      const pretty = formatJsonPreservingTokens(text, MAX_HIGHLIGHT_LINES, MAX_HIGHLIGHT_CHARS);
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
    this.addNoteBtn.hidden = false;
    this.syncViewToggleButton();
    this.renderCurrentText(text);
    this.loadReviewNotesForActiveFile();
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
    const resolved = resolveRelativeFilePath(this.activePath, href);
    if (!resolved) return;
    void this.open({
      realm: this.activeRealm,
      path: resolved.path,
      ...(resolved.line ? { line: resolved.line } : {}),
      ...(resolved.endLine ? { endLine: resolved.endLine } : {}),
    });
  }

  private renderCsvTable(text: string, kind: "csv" | "tsv"): void {
    const parsed = parseDelimitedTable(text, kind === "tsv" ? "\t" : ",", MAX_CSV_TABLE_ROWS);
    const wrap = el("div", "persea-fb__csv-wrap", undefined, this.doc);
    if (parsed.headers.length === 0) {
      wrap.append(el("p", "persea-fb__empty", "Empty table.", this.doc));
      this.body.replaceChildren(wrap);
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
    this.body.replaceChildren(wrap);
    this.refreshReviewSurfaceAndHighlights();
  }

  private renderCurrentText(explicitText?: string): void {
    const rawText = explicitText ?? this.activePreviewText;
    if (rawText === undefined) return;
    this.syncViewToggleButton();

    if (this.activeFileKind === "markdown" && this.activeViewMode === "rendered") {
      const article = el("article", "persea-fb__markdown", undefined, this.doc);
      article.append(renderSafeMarkdown(rawText, {
        doc: this.doc,
        onRelativeLink: (href) => this.openRelativeLink(href),
      }));
      this.activeCodeLines = [];
      this.activeCodeRowEls = [];
      this.body.replaceChildren(article);
      this.refreshReviewSurfaceAndHighlights();
      return;
    }

    if ((this.activeFileKind === "csv" || this.activeFileKind === "tsv") && this.activeViewMode === "table") {
      this.renderCsvTable(rawText, this.activeFileKind);
      return;
    }

    const displayText = this.activeFileKind === "json" && this.activeViewMode === "pretty" && this.activePrettyJsonText !== undefined
      ? this.activePrettyJsonText
      : rawText;

    const lines = displayText.replace(/\r\n?/g, "\n").split("\n");
    if (lines.length > 1 && lines[lines.length - 1] === "") {
      lines.pop();
    }

    const startLine = this.activeViewMode === "pretty" ? undefined : this.activeLine;
    const endLine = this.activeViewMode === "pretty" ? undefined : (this.activeEndLine ?? this.activeLine);
    const useHighlight = Boolean(
      this.activeSyntaxLang
      && lines.length <= MAX_HIGHLIGHT_LINES
      && displayText.length <= MAX_HIGHLIGHT_CHARS,
    );
    const lang = this.activeSyntaxLang;
    let hlState = INITIAL_HIGHLIGHT_STATE;

    const pre = el("div", "persea-fb__code", undefined, this.doc);
    const rowEls: HTMLElement[] = [];
    let scrollTarget: HTMLElement | undefined;

    for (let idx = 0; idx < lines.length; idx++) {
      const lineNum = idx + 1;
      const lineText = lines[idx] ?? "";
      const row = el("div", "persea-fb__line", undefined, this.doc);
      row.dataset.line = String(lineNum);
      if (startLine !== undefined && endLine !== undefined && lineNum >= startLine && lineNum <= endLine) {
        row.classList.add("persea-fb__line--target");
        if (!scrollTarget) scrollTarget = row;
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
          this.activeLine = rangeStart;
          this.activeEndLine = rangeEnd;
          this.replaceCurrentHistoryEntry(this.currentLocation);
          this.options.onLocationChanged?.(this.currentLocation);
          this.syncSelectionNoteAffordance();
        }
      });
      const content = el("span", "persea-fb__code-text", undefined, this.doc);
      if (useHighlight && lang) {
        hlState = renderHighlightedLine(content, lineText, lang, hlState, this.doc);
      } else {
        content.textContent = lineText || " ";
      }
      row.append(gutter, content);
      pre.append(row);
      rowEls.push(row);
    }

    this.activeCodeLines = lines;
    this.activeCodeRowEls = rowEls;
    this.body.replaceChildren(pre);
    this.refreshReviewSurfaceAndHighlights();

    if (this.findOpen && this.findInput.value) {
      this.applyFindQuery(this.findInput.value);
    } else if (scrollTarget) {
      this.win.requestAnimationFrame(() => {
        scrollTarget?.scrollIntoView({ block: "center" });
      });
    }
  }

  // --- Selection-Based Review Notes ------------------------------------------

  private isReviewableTextFile(): boolean {
    return this.activeFileKind === "markdown"
      || this.activeFileKind === "text"
      || this.activeFileKind === "json"
      || this.activeFileKind === "csv"
      || this.activeFileKind === "tsv";
  }

  private resetReviewState(): void {
    this.activeReviewNotes = [];
    this.resolvedReviewAnchors.clear();
    this.activeReviewNoteId = undefined;
    this.reviewEditorOpen = false;
    this.reviewEditingId = undefined;
    this.reviewDraftAnchor = undefined;
    this.reviewSuggestEnabled = false;
    this.pendingPointerSelection = undefined;
    this.selectedComposerTargetId = undefined;
    this.hasBodySelection = false;
    this.reviewEditor.hidden = true;
    this.reviewTrayOpen = false;
    this.reviewTray.hidden = true;
    delete this.reviewTray.dataset.editing;
    clearCustomReviewHighlights(this.win, this);
  }

  private loadReviewNotesForActiveFile(): void {
    if (!this.activeRealm || !this.activePath || !this.isReviewableTextFile()) {
      this.resetReviewState();
      return;
    }
    this.activeReviewNotes = this.reviewStore.list(this.activeRealm, this.activePath);
    this.refreshReviewSurfaceAndHighlights();
    this.syncSelectionNoteAffordance();
    this.renderReviewTray();
  }

  private refreshReviewSurfaceAndHighlights(): void {
    if (!this.isReviewableTextFile()) {
      this.indexedSurface = undefined;
      this.resolvedReviewAnchors.clear();
      clearCustomReviewHighlights(this.win, this);
      return;
    }
    const syntheticLines = this.activeViewMode === "pretty";
    const surface = buildIndexedTextSurface(this.body, syntheticLines);
    this.indexedSurface = surface;
    this.resolvedReviewAnchors.clear();
    for (const note of this.activeReviewNotes) {
      this.resolvedReviewAnchors.set(
        note.id,
        resolveAnchorOnSurface(this.body, note.anchor, surface, syntheticLines),
      );
    }
    applyCustomReviewHighlights(this.win, this, this.body, this.resolvedReviewAnchors, this.activeReviewNoteId);
    if (this.reviewTrayOpen) this.renderReviewList();
  }

  private captureLiveBodySelection(): SelectionCaptureResult | undefined {
    if (!this.isReviewableTextFile()) return undefined;
    const sel = this.win.getSelection?.();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return undefined;
    const range = sel.getRangeAt(0);
    return captureSelectionAnchor(this.body, range, {
      syntheticLines: this.activeViewMode === "pretty",
      ...(this.indexedSurface ? { surface: this.indexedSurface } : {}),
    });
  }

  private openNoteComposerFromCapture(capture: SelectionCaptureResult | undefined): void {
    // If an unfinished draft was merely collapsed inside the tray and there is
    // no fresh selection, reopen the tray with the preserved draft intact.
    if (!capture && this.reviewEditorOpen && !this.reviewTrayOpen) {
      this.setReviewTrayOpen(true);
      this.reviewCommentInput.focus({ preventScroll: true });
      return;
    }
    if (capture?.oversizedSelection) {
      const span = formatAnchorLocation(capture.anchor);
      this.notify(`Selection exceeds ${MAX_REVIEW_EXACT_CHARS.toLocaleString()} characters \u2014 anchored to ${span} instead.`);
    }
    this.beginNewNote(capture?.anchor ?? this.fallbackContextAnchor());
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
    if (selCapture) {
      this.addNoteBtn.dataset.selection = "ready";
      this.addNoteBtn.textContent = "+ Note";
      this.addNoteBtn.title = selCapture.oversizedSelection
        ? `Selection exceeds ${MAX_REVIEW_EXACT_CHARS.toLocaleString()} chars \u2014 adds line-range note (Alt+Shift+N)`
        : "Add review note on selection (Alt+Shift+N)";
    } else {
      delete this.addNoteBtn.dataset.selection;
      this.addNoteBtn.textContent = "Note";
      if (this.activeViewMode !== "pretty" && this.activeLine !== undefined) {
        const span = this.activeEndLine && this.activeEndLine > this.activeLine
          ? `L${this.activeLine}\u2013L${this.activeEndLine}`
          : `L${this.activeLine}`;
        this.addNoteBtn.title = `Add review note on ${span} (Alt+Shift+N)`;
      } else {
        this.addNoteBtn.title = "Add file review note (Alt+Shift+N)";
      }
    }
  }

  private setReviewTrayOpen(open: boolean): void {
    this.reviewTrayOpen = open;
    this.reviewTray.hidden = !open;
    // Preserve any unfinished editor draft across tray collapse so operators
    // can re-read the document and reopen the tray without losing text.
    this.renderReviewTray();
  }

  private syncEditorCharCounters(): void {
    const cLen = this.reviewCommentInput.value.length;
    const showC = cLen >= Math.floor(MAX_REVIEW_COMMENT_CHARS * 0.85);
    this.reviewCommentCounter.hidden = !showC;
    if (showC) {
      this.reviewCommentCounter.textContent = `${cLen.toLocaleString()} / ${MAX_REVIEW_COMMENT_CHARS.toLocaleString()}`;
      this.reviewCommentCounter.dataset.over = cLen > MAX_REVIEW_COMMENT_CHARS ? "true" : "false";
    }
    const sLen = this.reviewSuggestInput.value.length;
    const showS = this.reviewSuggestEnabled && sLen >= Math.floor(MAX_REVIEW_SUGGESTION_CHARS * 0.85);
    this.reviewSuggestCounter.hidden = !showS;
    if (showS) {
      this.reviewSuggestCounter.textContent = `${sLen.toLocaleString()} / ${MAX_REVIEW_SUGGESTION_CHARS.toLocaleString()}`;
      this.reviewSuggestCounter.dataset.over = sLen > MAX_REVIEW_SUGGESTION_CHARS ? "true" : "false";
    }
  }

  private beginNewNote(anchor: ReviewAnchor): void {
    if (!this.activeRealm || !this.activePath || !this.isReviewableTextFile()) return;
    this.reviewEditingId = undefined;
    this.reviewDraftAnchor = anchor;
    this.reviewEditorOpen = true;
    this.reviewSuggestEnabled = false;
    this.reviewCommentInput.value = "";
    this.reviewSuggestInput.value = anchor.exact ?? "";
    this.reviewSaveBtn.textContent = "Save note";
    this.reviewTrayOpen = true;
    this.reviewTray.hidden = false;
    this.syncEditorCharCounters();
    this.renderReviewEditorHeader();
    this.renderReviewTray();
    this.reviewCommentInput.focus({ preventScroll: true });
  }

  private beginEditNote(note: ReviewNote): void {
    this.reviewEditingId = note.id;
    this.reviewDraftAnchor = note.anchor;
    this.reviewEditorOpen = true;
    this.reviewSuggestEnabled = note.kind === "suggestion" && note.suggestion !== undefined;
    this.reviewCommentInput.value = note.comment;
    this.reviewSuggestInput.value = note.suggestion ?? note.anchor.exact ?? "";
    this.reviewSaveBtn.textContent = "Update note";
    this.reviewTrayOpen = true;
    this.reviewTray.hidden = false;
    this.syncEditorCharCounters();
    this.renderReviewEditorHeader();
    this.renderReviewTray();
    this.reviewCommentInput.focus({ preventScroll: true });
  }

  private toggleReviewSuggestionField(): void {
    if (!this.reviewDraftAnchor || this.reviewDraftAnchor.kind !== "quote") return;
    this.reviewSuggestEnabled = !this.reviewSuggestEnabled;
    if (this.reviewSuggestEnabled && !this.reviewSuggestInput.value && this.reviewDraftAnchor.exact) {
      this.reviewSuggestInput.value = this.reviewDraftAnchor.exact;
    }
    this.syncEditorCharCounters();
    this.renderReviewEditorHeader();
    if (this.reviewSuggestEnabled) {
      this.reviewSuggestInput.focus({ preventScroll: true });
      this.reviewSuggestInput.select();
    } else {
      this.reviewCommentInput.focus({ preventScroll: true });
    }
  }

  private renderReviewEditorHeader(): void {
    const anchor = this.reviewDraftAnchor;
    const active = this.reviewEditorOpen && Boolean(anchor);
    this.reviewEditor.hidden = !active;
    if (active) this.reviewTray.dataset.editing = "true";
    else delete this.reviewTray.dataset.editing;
    if (!active || !anchor) return;
    const resolved = this.reviewEditingId ? this.resolvedReviewAnchors.get(this.reviewEditingId) : undefined;
    const loc = formatAnchorLocation(anchor, resolved);
    const nodes: Node[] = [
      el("span", "persea-fb__review-target-loc", this.reviewEditingId ? `Editing ${this.reviewEditingId} \u00b7 ${loc}` : loc, this.doc),
    ];
    if (anchor.exact) {
      const compact = anchor.exact.replace(/\s+/g, " ").trim();
      const snippet = compact.length > 96 ? `${compact.slice(0, 95)}\u2026` : compact;
      nodes.push(el("span", "persea-fb__review-target-quote", `\u201c${snippet}\u201d`, this.doc));
    }
    this.reviewEditorTarget.replaceChildren(...nodes);
    const canSuggest = anchor.kind === "quote" && Boolean(anchor.exact);
    this.reviewSuggestToggle.hidden = !canSuggest;
    this.reviewSuggestToggle.setAttribute("aria-pressed", String(canSuggest && this.reviewSuggestEnabled));
    this.reviewSuggestToggle.textContent = canSuggest && this.reviewSuggestEnabled ? "Remove suggestion" : "+ Suggest edit";
    this.reviewSuggestWrap.hidden = !(canSuggest && this.reviewSuggestEnabled);
  }

  private cancelReviewEditor(): void {
    this.reviewEditorOpen = false;
    this.reviewEditingId = undefined;
    this.reviewDraftAnchor = undefined;
    this.reviewSuggestEnabled = false;
    this.reviewEditor.hidden = true;
    delete this.reviewTray.dataset.editing;
    if (this.activeReviewNotes.length === 0) {
      this.reviewTrayOpen = false;
      this.reviewTray.hidden = true;
    }
    this.renderReviewTray();
  }

  private describeStoreError(error: ReviewStoreError | undefined): string {
    if (error === "storage_full") {
      return "Could not save note \u2014 browser storage is full. Clear old review notes or copy your text.";
    }
    if (error === "storage_unavailable") {
      return "Could not save note \u2014 browser localStorage is unavailable.";
    }
    if (error === "limit_reached") {
      return "Could not save note \u2014 maximum notes per file reached.";
    }
    if (error === "too_long") {
      return `Note exceeds character limit (comment max ${MAX_REVIEW_COMMENT_CHARS.toLocaleString()}, replacement max ${MAX_REVIEW_SUGGESTION_CHARS.toLocaleString()}).`;
    }
    return "Could not save note.";
  }

  private saveReviewEditor(): void {
    if (!this.activeRealm || !this.activePath || !this.reviewDraftAnchor) return;
    const comment = this.reviewCommentInput.value.trim();
    const suggestion = this.reviewSuggestEnabled && this.reviewDraftAnchor.kind === "quote"
      ? this.reviewSuggestInput.value
      : undefined;
    if (comment.length > MAX_REVIEW_COMMENT_CHARS) {
      this.syncEditorCharCounters();
      this.notify(`Comment exceeds ${MAX_REVIEW_COMMENT_CHARS.toLocaleString()} characters \u2014 shorten it before saving.`);
      this.reviewCommentInput.focus({ preventScroll: true });
      return;
    }
    if (suggestion !== undefined && suggestion.length > MAX_REVIEW_SUGGESTION_CHARS) {
      this.syncEditorCharCounters();
      this.notify(`Suggested replacement exceeds ${MAX_REVIEW_SUGGESTION_CHARS.toLocaleString()} characters \u2014 shorten it before saving.`);
      this.reviewSuggestInput.focus({ preventScroll: true });
      return;
    }
    const isEffectiveSuggestion = suggestion !== undefined && suggestion !== this.reviewDraftAnchor.exact;
    if (!comment && !isEffectiveSuggestion) {
      this.notify("Enter a comment or edit the suggested replacement first.");
      this.reviewCommentInput.focus({ preventScroll: true });
      return;
    }
    if (this.reviewEditingId) {
      const res = this.reviewStore.update(this.activeRealm, this.activePath, this.reviewEditingId, {
        comment,
        ...(isEffectiveSuggestion ? { suggestion } : {}),
      });
      if (!res.persisted || !res.note) {
        this.notify(this.describeStoreError(res.error));
        return;
      }
      this.activeReviewNotes = res.notes;
      this.activeReviewNoteId = res.note.id;
    } else {
      const res = this.reviewStore.add(this.activeRealm, this.activePath, {
        anchor: this.reviewDraftAnchor,
        comment,
        ...(isEffectiveSuggestion ? { suggestion } : {}),
      });
      if (!res.persisted || !res.note) {
        this.notify(this.describeStoreError(res.error));
        return;
      }
      this.activeReviewNotes = res.notes;
      this.activeReviewNoteId = res.note.id;
    }
    this.reviewEditorOpen = false;
    this.reviewEditingId = undefined;
    this.reviewDraftAnchor = undefined;
    this.reviewSuggestEnabled = false;
    this.reviewEditor.hidden = true;
    delete this.reviewTray.dataset.editing;
    this.refreshReviewSurfaceAndHighlights();
    this.renderReviewTray();
    this.win.getSelection?.()?.removeAllRanges();
    this.syncSelectionNoteAffordance();
  }

  private deleteReviewNote(id: string): void {
    if (!this.activeRealm || !this.activePath) return;
    const res = this.reviewStore.remove(this.activeRealm, this.activePath, id);
    if (!res.persisted) {
      this.notify(this.describeStoreError(res.error));
      return;
    }
    this.activeReviewNotes = res.notes;
    if (this.activeReviewNoteId === id) this.activeReviewNoteId = undefined;
    if (this.reviewEditingId === id) this.cancelReviewEditor();
    if (this.activeReviewNotes.length === 0 && !this.reviewEditorOpen) {
      this.reviewTrayOpen = false;
      this.reviewTray.hidden = true;
    }
    this.refreshReviewSurfaceAndHighlights();
    this.renderReviewTray();
  }

  private clearAllReviewNotes(): void {
    if (!this.activeRealm || !this.activePath) return;
    const res = this.reviewStore.clear(this.activeRealm, this.activePath);
    if (!res.persisted) {
      this.notify(this.describeStoreError(res.error));
      return;
    }
    this.activeReviewNotes = [];
    this.activeReviewNoteId = undefined;
    this.reviewEditorOpen = false;
    this.reviewEditingId = undefined;
    this.reviewDraftAnchor = undefined;
    this.reviewEditor.hidden = true;
    delete this.reviewTray.dataset.editing;
    this.reviewTrayOpen = false;
    this.reviewTray.hidden = true;
    this.refreshReviewSurfaceAndHighlights();
    this.renderReviewTray();
    this.notify("Cleared review notes for this file");
  }

  private jumpToReviewNote(note: ReviewNote): void {
    this.activeReviewNoteId = note.id;
    applyCustomReviewHighlights(this.win, this, this.body, this.resolvedReviewAnchors, this.activeReviewNoteId);
    this.renderReviewList();
    const resolved = this.resolvedReviewAnchors.get(note.id);
    if (!resolved || resolved.status === "file" || resolved.status === "unanchored") return;
    if (resolved.status === "exact") {
      const targetEl = resolved.range.startContainer.parentElement ?? this.body;
      targetEl.scrollIntoView({ block: "center", behavior: "smooth" });
    } else if (resolved.status === "lines") {
      resolved.scrollTarget.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }

  private renderReviewTray(): void {
    const count = this.activeReviewNotes.length;
    const showBadge = this.isReviewableTextFile() && (count > 0 || this.reviewTrayOpen || this.reviewEditorOpen);
    this.notesToggleBtn.hidden = !showBadge;
    this.notesToggleBtn.textContent = count > 0
      ? (this.reviewEditorOpen && !this.reviewTrayOpen ? `Notes (${count}\u2022)` : `Notes (${count})`)
      : (this.reviewEditorOpen && !this.reviewTrayOpen ? "Notes (\u2022)" : "Notes");
    this.notesToggleBtn.setAttribute("aria-expanded", String(this.reviewTrayOpen));
    this.notesToggleBtn.setAttribute("aria-pressed", String(this.reviewTrayOpen));

    this.reviewTrayTitle.textContent = count > 0 ? `Review notes (${count})` : "New review note";
    this.reviewClearBtn.hidden = count === 0;
    this.renderReviewEditorHeader();
    this.renderReviewList();
    this.renderReviewFooter();
  }

  private renderReviewList(): void {
    if (this.activeReviewNotes.length === 0) {
      this.reviewList.replaceChildren();
      return;
    }
    const cards: HTMLElement[] = [];
    for (const note of this.activeReviewNotes) {
      const resolved = this.resolvedReviewAnchors.get(note.id);
      const isActive = note.id === this.activeReviewNoteId;
      const card = el("div", `persea-fb__review-card${isActive ? " persea-fb__review-card--active" : ""}`, undefined, this.doc);
      card.dataset.noteId = note.id;

      const cardTop = el("div", "persea-fb__review-card-top", undefined, this.doc);
      const jumpBtn = el("button", "persea-fb__review-jump", undefined, this.doc);
      jumpBtn.type = "button";
      const badge = el("span", `persea-fb__review-id persea-fb__review-id--${note.kind}`, note.anchor.kind === "file" ? "overall" : note.id, this.doc);
      const loc = el("span", "persea-fb__review-loc", formatAnchorLocation(note.anchor, resolved), this.doc);
      jumpBtn.append(badge, loc);
      if (note.anchor.kind === "quote" && resolved?.status === "lines") {
        jumpBtn.append(el("span", "persea-fb__review-state", "lines", this.doc));
      } else if (resolved?.status === "exact" && resolved.ambiguous) {
        jumpBtn.append(el("span", "persea-fb__review-state persea-fb__review-state--warn", "ambiguous", this.doc));
      } else if (resolved?.status === "unanchored") {
        jumpBtn.append(el("span", "persea-fb__review-state persea-fb__review-state--warn", "unanchored", this.doc));
      }
      jumpBtn.addEventListener("click", () => this.jumpToReviewNote(note));

      const cardBtns = el("div", "persea-fb__review-card-btns", undefined, this.doc);
      const editBtn = el("button", "persea-fb__btn persea-fb__review-mini-btn", "Edit", this.doc);
      editBtn.type = "button";
      editBtn.addEventListener("click", () => this.beginEditNote(note));
      const delBtn = el("button", "persea-fb__btn persea-fb__review-mini-btn", "\u00d7", this.doc);
      delBtn.type = "button";
      delBtn.title = "Delete note";
      delBtn.setAttribute("aria-label", `Delete note ${note.id}`);
      delBtn.addEventListener("click", () => this.deleteReviewNote(note.id));
      cardBtns.append(editBtn, delBtn);
      cardTop.append(jumpBtn, cardBtns);
      card.append(cardTop);

      if (note.anchor.exact) {
        const compact = note.anchor.exact.replace(/\s+/g, " ").trim();
        const snippet = compact.length > 140 ? `${compact.slice(0, 139)}\u2026` : compact;
        if (note.kind === "suggestion" && note.suggestion !== undefined) {
          const compactSug = note.suggestion.replace(/\s+/g, " ").trim();
          const sugSnippet = compactSug.length > 140 ? `${compactSug.slice(0, 139)}\u2026` : compactSug;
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
      cards.push(card);
    }
    this.reviewList.replaceChildren(...cards);
  }

  private renderReviewFooter(): void {
    const count = this.activeReviewNotes.length;
    this.reviewFooter.hidden = count === 0;
    if (count === 0) return;

    const targets = this.options.composerBridge?.listTargets() ?? [];
    const hasComposer = targets.length > 0;
    this.reviewInsertBtn.hidden = !hasComposer;
    this.reviewCopyBtn.classList.toggle("persea-fb__btn--primary", !hasComposer);
    this.reviewCopyBtn.textContent = hasComposer ? "Copy Markdown" : "Copy review Markdown";
    const clearLabel = this.reviewClearAfterInput.parentElement;
    if (clearLabel) clearLabel.hidden = !hasComposer;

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

  private insertReviewNotesIntoComposer(): void {
    if (!this.options.composerBridge || !this.activePath || this.activeReviewNotes.length === 0) return;
    const liveTargets = this.options.composerBridge.listTargets();
    const boundId = this.selectedComposerTargetId;
    // Never silently redirect a draft to a different session if the previously
    // shown pane/incarnation closed or switched in-place since render.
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
    const markdown = formatReviewNotesMarkdown(this.activePath, exportedNotes, this.resolvedReviewAnchors);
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

    const n = exportedNotes.length;
    if (this.reviewClearAfterInput.checked) {
      if (stageResult === "staged_ephemeral") {
        this.notify(
          n === 1
            ? "Inserted 1 review note (tab-only draft) \u2014 kept saved review note as durable backup."
            : `Inserted ${n} review notes (tab-only draft) \u2014 kept saved review notes as durable backup.`,
        );
        return;
      }
      // Clear ONLY the exact `(id, updatedAt)` notes exported in this snapshot,
      // preserving concurrent additions or edits saved in another tab/drawer.
      const snapshot = exportedNotes.map((note) => Object.freeze({ id: note.id, updatedAt: note.updatedAt }));
      const removed = this.reviewStore.removeSnapshot(this.activeRealm, this.activePath, snapshot);
      if (removed.persisted) {
        this.activeReviewNotes = removed.notes;
        if (this.activeReviewNoteId && !removed.notes.some((note) => note.id === this.activeReviewNoteId)) {
          this.activeReviewNoteId = undefined;
        }
        if (removed.notes.length === 0 && !this.reviewEditorOpen) {
          this.reviewTrayOpen = false;
          this.reviewTray.hidden = true;
        }
        this.refreshReviewSurfaceAndHighlights();
        this.renderReviewTray();
      }
    }
    this.notify(n === 1 ? "Inserted 1 review note into Composer" : `Inserted ${n} review notes into Composer`);
  }

  private copyReviewNotesMarkdown(): void {
    if (!this.activePath || this.activeReviewNotes.length === 0) return;
    const markdown = formatReviewNotesMarkdown(this.activePath, this.activeReviewNotes, this.resolvedReviewAnchors);
    const n = this.activeReviewNotes.length;
    void copyTextDeviceLocal(markdown).then((ok) => {
      if (this.disposed) return;
      this.notify(
        ok
          ? (n === 1 ? "Copied 1 review note as Markdown" : `Copied ${n} review notes as Markdown`)
          : "Copy unavailable",
      );
    });
  }
}

function safeBrowserStorage(win: Window): Storage | undefined {
  try {
    return win.localStorage;
  } catch {
    return undefined;
  }
}
