/**
 * Selection-based Review Notes engine for Persea Terminal's built-in File Browser.
 *
 * Pure frontend, read-only overlay (never mutates files on disk):
 * - W3C TextQuoteSelector anchoring (`exact` + `prefix` + `suffix`) paired with
 *   source-line spans (`startLine`..`endLine`) and nearest Markdown heading.
 * - Supports arbitrary text selections (words, phrases, code tokens, passages),
 *   gutter line-range notes, and file-level overall notes.
 * - Incorporates Roughdraft's best review semantics: Comment vs. Suggested Edit
 *   (`suggestion`), stable document-local IDs (`c1`, `s2`, `overall`), and
 *   unambiguous LLM-ready Markdown formatting (with safe inline code quoting,
 *   CriticMarkup inline substitutions when delimiter-free, and dynamic fences).
 * - Non-destructive rendering via the CSS Custom Highlight API (`CSS.highlights`)
 *   with a per-viewer union registry and block/line class fallback so multiple
 *   viewers, syntax-highlight spans, and Find all coexist cleanly.
 */

export type ReviewAnchorKind = "quote" | "lines" | "file";
export type ReviewNoteKind = "comment" | "suggestion";

export type ReviewAnchor = Readonly<{
  kind: ReviewAnchorKind;
  exact?: string;
  prefix?: string;
  suffix?: string;
  startLine?: number;
  endLine?: number;
  sectionHeading?: string;
}>;

export type ReviewNote = Readonly<{
  id: string;
  kind: ReviewNoteKind;
  anchor: ReviewAnchor;
  comment: string;
  suggestion?: string;
  createdAt: string;
  updatedAt: string;
}>;

export type ReviewComposerTarget = Readonly<{
  id: string;
  label: string;
  realm?: string;
}>;

export type ReviewComposerStageResult =
  | "staged_durable"
  | "staged_ephemeral"
  | "too_large"
  | "recovery_pending"
  | "unavailable";

export type ComposerInsertPlacement = "block" | "inline";

export type ReviewComposerBridge = Readonly<{
  listTargets: () => readonly ReviewComposerTarget[];
  getDefaultTargetId?: () => string | undefined;
  insertIntoComposer: (
    text: string,
    targetId?: string,
    opts?: Readonly<{ beforeFocus?: () => void; placement?: ComposerInsertPlacement }>,
  ) => ReviewComposerStageResult;
}>;

export type ResolvedAnchor =
  | Readonly<{
    status: "exact";
    range: Range;
    scrollTarget: Element | Range;
    lineStart?: number;
    lineEnd?: number;
    ambiguous?: true;
  }>
  | Readonly<{
    status: "lines";
    elements: readonly HTMLElement[];
    scrollTarget: HTMLElement;
    lineStart?: number;
    lineEnd?: number;
  }>
  | Readonly<{ status: "file" }>
  | Readonly<{ status: "unanchored" }>;

export type SelectionCaptureResult = Readonly<{
  anchor: ReviewAnchor;
  oversizedSelection?: true;
  rawLineCharStart?: number;
}>;

export type ReviewStoreError =
  | "storage_unavailable"
  | "storage_full"
  | "limit_reached"
  | "too_long"
  | "invalid";

export const REVIEW_STORAGE_KEY = "persea-file-review-notes-v1";
const STORAGE_VERSION = 1;
export const MAX_NOTES_PER_FILE = 100;
export const MAX_FILES_STORED = 40;
const CONTEXT_CHARS = 36;
export const MAX_REVIEW_EXACT_CHARS = 2000;
export const MAX_REVIEW_COMMENT_CHARS = 8000;
export const MAX_REVIEW_SUGGESTION_CHARS = 4000;
export const MAX_REVIEW_REPLY_CHARS = 4000;
const MAX_HEADING_CHARS = 120;
const MAX_SEARCH_CANDIDATES = 4096;

export const REVIEW_HIGHLIGHT_NAME = "persea-review-note";
export const REVIEW_HIGHLIGHT_ACTIVE_NAME = "persea-review-note-active";

type StoredFileBucket = {
  updatedAt: string;
  nextSeq: number;
  notes: ReviewNote[];
};

type StoredReviewPayload = {
  version: number;
  files: Record<string, StoredFileBucket>;
};

export function reviewFileKey(realm: string, path: string): string {
  return `${realm}\0${path}`;
}

function safeSliceUtf16(raw: string, start: number, end: number): string {
  let s = Math.max(0, Math.min(raw.length, start));
  let e = Math.max(s, Math.min(raw.length, end));
  if (s > 0 && s < raw.length) {
    const c = raw.charCodeAt(s);
    if (c >= 0xdc00 && c <= 0xdfff) s += 1;
  }
  if (e > s && e < raw.length) {
    const prev = raw.charCodeAt(e - 1);
    if (prev >= 0xd800 && prev <= 0xdbff) e -= 1;
  }
  return raw.slice(s, e);
}

function clampString(raw: unknown, maxLen: number): string | undefined {
  if (typeof raw !== "string") return undefined;
  return raw.length > maxLen ? safeSliceUtf16(raw, 0, maxLen) : raw;
}

function normalizePositiveLine(raw: unknown): number | undefined {
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 1) return undefined;
  return raw;
}

function sanitizeAnchor(raw: unknown): ReviewAnchor | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const kind: ReviewAnchorKind = obj.kind === "quote" || obj.kind === "lines" || obj.kind === "file"
    ? obj.kind
    : "file";
  const exact = clampString(obj.exact, MAX_REVIEW_EXACT_CHARS);
  const prefix = clampString(obj.prefix, CONTEXT_CHARS);
  const suffix = clampString(obj.suffix, CONTEXT_CHARS);
  const startLine = normalizePositiveLine(obj.startLine);
  const rawEnd = normalizePositiveLine(obj.endLine);
  const endLine = startLine !== undefined ? Math.max(startLine, rawEnd ?? startLine) : undefined;
  const sectionHeading = clampString(obj.sectionHeading, MAX_HEADING_CHARS)?.trim() || undefined;
  if (kind === "quote" && (!exact || exact.trim() === "")) {
    if (startLine !== undefined) {
      return Object.freeze({
        kind: "lines" as const,
        startLine,
        ...(endLine !== undefined ? { endLine } : {}),
        ...(sectionHeading ? { sectionHeading } : {}),
      });
    }
    return Object.freeze({ kind: "file" as const });
  }
  if (kind === "lines" && startLine === undefined) {
    return Object.freeze({ kind: "file" as const });
  }
  return Object.freeze({
    kind,
    ...(exact !== undefined ? { exact } : {}),
    ...(prefix !== undefined && prefix !== "" ? { prefix } : {}),
    ...(suffix !== undefined && suffix !== "" ? { suffix } : {}),
    ...(startLine !== undefined ? { startLine } : {}),
    ...(endLine !== undefined ? { endLine } : {}),
    ...(sectionHeading ? { sectionHeading } : {}),
  });
}

function sanitizeNote(raw: unknown): ReviewNote | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" && /^[a-z][a-z0-9_-]{0,15}$/i.test(obj.id) ? obj.id : undefined;
  if (!id) return undefined;
  const anchor = sanitizeAnchor(obj.anchor);
  if (!anchor) return undefined;
  const comment = clampString(obj.comment, MAX_REVIEW_COMMENT_CHARS) ?? "";
  const suggestion = clampString(obj.suggestion, MAX_REVIEW_SUGGESTION_CHARS);
  const kind: ReviewNoteKind = obj.kind === "suggestion" && suggestion !== undefined ? "suggestion" : "comment";
  if (comment.trim() === "" && (kind !== "suggestion" || suggestion === undefined)) return undefined;
  const createdAt = typeof obj.createdAt === "string" && obj.createdAt ? obj.createdAt : new Date(0).toISOString();
  const updatedAt = typeof obj.updatedAt === "string" && obj.updatedAt ? obj.updatedAt : createdAt;
  return Object.freeze({
    id,
    kind,
    anchor,
    comment,
    ...(kind === "suggestion" && suggestion !== undefined ? { suggestion } : {}),
    createdAt,
    updatedAt,
  });
}

function readPayload(storage: Storage | undefined): StoredReviewPayload {
  if (!storage) return { version: STORAGE_VERSION, files: {} };
  try {
    const raw = storage.getItem(REVIEW_STORAGE_KEY);
    if (!raw) return { version: STORAGE_VERSION, files: {} };
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || parsed.version !== STORAGE_VERSION) {
      return { version: STORAGE_VERSION, files: {} };
    }
    const rawFiles = parsed.files;
    if (!rawFiles || typeof rawFiles !== "object" || Array.isArray(rawFiles)) {
      return { version: STORAGE_VERSION, files: {} };
    }
    const files: Record<string, StoredFileBucket> = {};
    for (const [k, v] of Object.entries(rawFiles as Record<string, unknown>)) {
      if (!v || typeof v !== "object" || Array.isArray(v)) continue;
      const b = v as Record<string, unknown>;
      const rawNotes = Array.isArray(b.notes) ? b.notes : [];
      const notes: ReviewNote[] = [];
      const seen = new Set<string>();
      for (const item of rawNotes) {
        const clean = sanitizeNote(item);
        if (!clean || seen.has(clean.id)) continue;
        seen.add(clean.id);
        notes.push(clean);
        if (notes.length >= MAX_NOTES_PER_FILE) break;
      }
      if (notes.length === 0) continue;
      const maxIdNum = notes.reduce((acc, n) => {
        const m = /^[cs](\d+)$/.exec(n.id);
        return m ? Math.max(acc, Number(m[1])) : acc;
      }, 0);
      const nextSeq = typeof b.nextSeq === "number" && Number.isSafeInteger(b.nextSeq) && b.nextSeq > maxIdNum
        ? b.nextSeq
        : maxIdNum + 1;
      const updatedAt = typeof b.updatedAt === "string" && b.updatedAt ? b.updatedAt : new Date(0).toISOString();
      files[k] = { updatedAt, nextSeq, notes };
    }
    return { version: STORAGE_VERSION, files };
  } catch {
    return { version: STORAGE_VERSION, files: {} };
  }
}

/**
 * Persists review notes without EVER silently evicting another file's authored
 * review notes. Returns an explicit error when storage is unavailable or full.
 */
function writePayload(
  storage: Storage | undefined,
  payload: StoredReviewPayload,
): Readonly<{ ok: true } | { ok: false; error: "storage_unavailable" | "storage_full" }> {
  if (!storage) return Object.freeze({ ok: false as const, error: "storage_unavailable" as const });
  const cleaned: Record<string, StoredFileBucket> = {};
  for (const [k, b] of Object.entries(payload.files)) {
    if (b.notes.length > 0) cleaned[k] = b;
  }
  const serialized = JSON.stringify({ version: STORAGE_VERSION, files: cleaned });
  try {
    if (Object.keys(cleaned).length === 0) {
      storage.removeItem(REVIEW_STORAGE_KEY);
    } else {
      storage.setItem(REVIEW_STORAGE_KEY, serialized);
    }
    return Object.freeze({ ok: true as const });
  } catch {
    return Object.freeze({ ok: false as const, error: "storage_full" as const });
  }
}

export class FileReviewNoteStore {
  constructor(private readonly storage: Storage | undefined) {}

  list(realm: string, path: string): readonly ReviewNote[] {
    if (!realm || !path) return [];
    const payload = readPayload(this.storage);
    return Object.freeze([...(payload.files[reviewFileKey(realm, path)]?.notes ?? [])]);
  }

  add(
    realm: string,
    path: string,
    input: Readonly<{
      anchor: ReviewAnchor;
      comment: string;
      suggestion?: string;
    }>,
    nowIso = new Date().toISOString(),
  ): Readonly<{ note?: ReviewNote; notes: readonly ReviewNote[]; persisted: boolean; error?: ReviewStoreError }> {
    const key = reviewFileKey(realm, path);
    const payload = readPayload(this.storage);
    const existingBucket = payload.files[key];
    const currentNotes = Object.freeze([...(existingBucket?.notes ?? [])]);
    if (!existingBucket && Object.keys(payload.files).length >= MAX_FILES_STORED) {
      return Object.freeze({ notes: currentNotes, persisted: false, error: "storage_full" as const });
    }
    const bucket = existingBucket
      ? { ...existingBucket, notes: [...existingBucket.notes] }
      : { updatedAt: nowIso, nextSeq: 1, notes: [] as ReviewNote[] };
    if (bucket.notes.length >= MAX_NOTES_PER_FILE) {
      return Object.freeze({ notes: currentNotes, persisted: false, error: "limit_reached" as const });
    }
    const trimmedComment = input.comment.trim();
    if (trimmedComment.length > MAX_REVIEW_COMMENT_CHARS) {
      return Object.freeze({ notes: currentNotes, persisted: false, error: "too_long" as const });
    }
    if (input.suggestion !== undefined && input.suggestion.length > MAX_REVIEW_SUGGESTION_CHARS) {
      return Object.freeze({ notes: currentNotes, persisted: false, error: "too_long" as const });
    }
    if (input.anchor.kind === "quote" && input.anchor.exact !== undefined && input.anchor.exact.length > MAX_REVIEW_EXACT_CHARS) {
      return Object.freeze({ notes: currentNotes, persisted: false, error: "too_long" as const });
    }
    const cleanAnchor = sanitizeAnchor(input.anchor) ?? Object.freeze({ kind: "file" as const });
    const hasSuggestion = input.suggestion !== undefined && cleanAnchor.kind === "quote";
    const suggestion = hasSuggestion ? input.suggestion : undefined;
    const kind: ReviewNoteKind = hasSuggestion && suggestion !== undefined && suggestion !== cleanAnchor.exact
      ? "suggestion"
      : "comment";
    if (!trimmedComment && kind !== "suggestion") {
      return Object.freeze({ notes: currentNotes, persisted: false, error: "invalid" as const });
    }
    const seq = Math.max(1, bucket.nextSeq);
    const id = `${kind === "suggestion" ? "s" : "c"}${seq}`;
    const note: ReviewNote = Object.freeze({
      id,
      kind,
      anchor: cleanAnchor,
      comment: trimmedComment,
      ...(kind === "suggestion" && suggestion !== undefined ? { suggestion } : {}),
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    bucket.notes.push(note);
    bucket.nextSeq = seq + 1;
    bucket.updatedAt = nowIso;
    payload.files[key] = bucket;
    const saved = writePayload(this.storage, payload);
    if (!saved.ok) {
      return Object.freeze({ notes: currentNotes, persisted: false, error: saved.error });
    }
    return Object.freeze({ note, notes: Object.freeze([...bucket.notes]), persisted: true });
  }

  update(
    realm: string,
    path: string,
    id: string,
    patch: Readonly<{ comment: string; suggestion?: string }>,
    nowIso = new Date().toISOString(),
  ): Readonly<{ note?: ReviewNote; notes: readonly ReviewNote[]; persisted: boolean; error?: ReviewStoreError }> {
    const key = reviewFileKey(realm, path);
    const payload = readPayload(this.storage);
    const existingBucket = payload.files[key];
    if (!existingBucket) return Object.freeze({ notes: [], persisted: false, error: "invalid" as const });
    const currentNotes = Object.freeze([...existingBucket.notes]);
    const idx = existingBucket.notes.findIndex((n) => n.id === id);
    if (idx < 0) return Object.freeze({ notes: currentNotes, persisted: false, error: "invalid" as const });
    const existing = existingBucket.notes[idx]!;
    const trimmedComment = patch.comment.trim();
    if (trimmedComment.length > MAX_REVIEW_COMMENT_CHARS) {
      return Object.freeze({ notes: currentNotes, persisted: false, error: "too_long" as const });
    }
    if (patch.suggestion !== undefined && patch.suggestion.length > MAX_REVIEW_SUGGESTION_CHARS) {
      return Object.freeze({ notes: currentNotes, persisted: false, error: "too_long" as const });
    }
    const hasSuggestion = patch.suggestion !== undefined && existing.anchor.kind === "quote";
    const suggestion = hasSuggestion ? patch.suggestion : undefined;
    const kind: ReviewNoteKind = hasSuggestion && suggestion !== undefined && suggestion !== existing.anchor.exact
      ? "suggestion"
      : "comment";
    if (!trimmedComment && kind !== "suggestion") {
      return Object.freeze({ notes: currentNotes, persisted: false, error: "invalid" as const });
    }
    const updated: ReviewNote = Object.freeze({
      id: existing.id,
      kind,
      anchor: existing.anchor,
      comment: trimmedComment,
      ...(kind === "suggestion" && suggestion !== undefined ? { suggestion } : {}),
      createdAt: existing.createdAt,
      updatedAt: nowIso,
    });
    const nextNotes = [...existingBucket.notes];
    nextNotes[idx] = updated;
    payload.files[key] = { ...existingBucket, updatedAt: nowIso, notes: nextNotes };
    const saved = writePayload(this.storage, payload);
    if (!saved.ok) {
      return Object.freeze({ notes: currentNotes, persisted: false, error: saved.error });
    }
    return Object.freeze({ note: updated, notes: Object.freeze([...nextNotes]), persisted: true });
  }

  remove(
    realm: string,
    path: string,
    id: string,
  ): Readonly<{ notes: readonly ReviewNote[]; persisted: boolean; error?: ReviewStoreError }> {
    const key = reviewFileKey(realm, path);
    const payload = readPayload(this.storage);
    const existingBucket = payload.files[key];
    if (!existingBucket) return Object.freeze({ notes: [], persisted: true });
    const currentNotes = Object.freeze([...existingBucket.notes]);
    const nextNotes = existingBucket.notes.filter((n) => n.id !== id);
    if (nextNotes.length === 0) {
      delete payload.files[key];
    } else {
      payload.files[key] = { ...existingBucket, updatedAt: new Date().toISOString(), notes: nextNotes };
    }
    const saved = writePayload(this.storage, payload);
    if (!saved.ok) {
      return Object.freeze({ notes: currentNotes, persisted: false, error: saved.error });
    }
    return Object.freeze({ notes: Object.freeze([...nextNotes]), persisted: true });
  }

  /**
   * Removes ONLY notes matching the exact `(id, updatedAt)` snapshot that was
   * exported — preserving any concurrent additions or edits saved in another
   * tab or drawer since the snapshot was read.
   */
  removeSnapshot(
    realm: string,
    path: string,
    snapshot: ReadonlyArray<Readonly<{ id: string; updatedAt: string }>>,
  ): Readonly<{ notes: readonly ReviewNote[]; persisted: boolean; removedCount: number; error?: ReviewStoreError }> {
    const key = reviewFileKey(realm, path);
    const payload = readPayload(this.storage);
    const existingBucket = payload.files[key];
    if (!existingBucket) return Object.freeze({ notes: [], persisted: true, removedCount: 0 });
    const currentNotes = Object.freeze([...existingBucket.notes]);
    const exactPairs = new Map<string, string>();
    for (const item of snapshot) exactPairs.set(item.id, item.updatedAt);
    const nextNotes = existingBucket.notes.filter((n) => exactPairs.get(n.id) !== n.updatedAt);
    const removedCount = existingBucket.notes.length - nextNotes.length;
    if (removedCount === 0) {
      return Object.freeze({ notes: currentNotes, persisted: true, removedCount: 0 });
    }
    if (nextNotes.length === 0) {
      delete payload.files[key];
    } else {
      payload.files[key] = { ...existingBucket, updatedAt: new Date().toISOString(), notes: nextNotes };
    }
    const saved = writePayload(this.storage, payload);
    if (!saved.ok) {
      return Object.freeze({ notes: currentNotes, persisted: false, removedCount: 0, error: saved.error });
    }
    return Object.freeze({ notes: Object.freeze([...nextNotes]), persisted: true, removedCount });
  }

  clear(realm: string, path: string): Readonly<{ persisted: boolean; error?: ReviewStoreError }> {
    const key = reviewFileKey(realm, path);
    const payload = readPayload(this.storage);
    if (!(key in payload.files)) return Object.freeze({ persisted: true });
    delete payload.files[key];
    const saved = writePayload(this.storage, payload);
    return saved.ok
      ? Object.freeze({ persisted: true })
      : Object.freeze({ persisted: false, error: saved.error });
  }
}

// --- Pure DOM Text Index & W3C TextQuoteSelector Anchoring -------------------

export type TextRun = Readonly<{
  node: Text;
  start: number;
  end: number;
  lineStart?: number;
  lineEnd?: number;
}>;

export type IndexedTextSurface = Readonly<{
  text: string;
  runs: readonly TextRun[];
}>;

function isExcludedTextNode(node: Node): boolean {
  const parent = node.parentElement;
  if (!parent) return true;
  if (parent.closest(".persea-fb__gutter, .persea-fb__review-layer, script, style, [aria-hidden='true'], [data-review-ignore='true']")) return true;
  return false;
}

function sourceLinesForElement(el: Element | null, syntheticLines: boolean): Readonly<{ start?: number; end?: number }> {
  if (!el) return {};
  const codeLine = el.closest<HTMLElement>(".persea-fb__line[data-line]");
  if (codeLine) {
    if (syntheticLines) return {};
    const n = Number(codeLine.dataset.line);
    return Number.isSafeInteger(n) && n >= 1 ? { start: n, end: n } : {};
  }
  const srcBlock = el.closest<HTMLElement>("[data-src-line-start]");
  if (srcBlock) {
    const start = Number(srcBlock.dataset.srcLineStart);
    const rawEnd = Number(srcBlock.dataset.srcLineEnd || srcBlock.dataset.srcLineStart);
    if (Number.isSafeInteger(start) && start >= 1) {
      return { start, end: Number.isSafeInteger(rawEnd) && rawEnd >= start ? rawEnd : start };
    }
  }
  return {};
}

function rowBlockKey(el: Element | null): Element | null {
  if (!el) return null;
  return el.closest(".persea-fb__line, [data-src-line-start], tr, p, li, h1, h2, h3, h4, h5, h6, pre, blockquote");
}

/**
 * Walks all selectable Text nodes inside `container` (skipping gutter line numbers
 * and hidden chrome) and builds a linear character index with logical newline
 * separators between distinct code lines / Markdown blocks.
 */
export function buildIndexedTextSurface(container: HTMLElement, syntheticLines = false): IndexedTextSurface {
  const doc = container.ownerDocument;
  const walker = doc.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const runs: TextRun[] = [];
  const parts: string[] = [];
  let offset = 0;
  let prevBlock: Element | null = null;
  let current = walker.nextNode();
  while (current) {
    if (current.nodeType === Node.TEXT_NODE && !isExcludedTextNode(current)) {
      const textNode = current as Text;
      const value = textNode.nodeValue ?? "";
      if (value.length > 0) {
        const block = rowBlockKey(textNode.parentElement);
        if (prevBlock && block && block !== prevBlock && parts.length > 0) {
          parts.push("\n");
          offset += 1;
        }
        const lines = sourceLinesForElement(textNode.parentElement, syntheticLines);
        const start = offset;
        parts.push(value);
        offset += value.length;
        runs.push(Object.freeze({
          node: textNode,
          start,
          end: offset,
          ...(lines.start !== undefined ? { lineStart: lines.start } : {}),
          ...(lines.end !== undefined ? { lineEnd: lines.end } : {}),
        }));
        prevBlock = block;
      }
    }
    current = walker.nextNode();
  }
  return Object.freeze({ text: parts.join(""), runs: Object.freeze(runs) });
}

/** What a heading says in the document: LaTeX, not also the drawing of it. */
function headingText(heading: HTMLElement): string {
  if (!heading.querySelector("[data-review-ignore='true']")) return heading.textContent ?? "";
  return buildIndexedTextSurface(heading).text;
}

function findNearestHeading(container: HTMLElement, targetNode: Node): string | undefined {
  const headings = container.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6");
  if (headings.length === 0) return undefined;
  let best: string | undefined;
  for (const h of headings) {
    const rel = h.compareDocumentPosition(targetNode);
    if ((rel & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 || (rel & Node.DOCUMENT_POSITION_CONTAINED_BY) !== 0 || h === targetNode) {
      const text = headingText(h).replace(/\s+/g, " ").trim();
      if (text) best = text.slice(0, MAX_HEADING_CHARS);
    } else {
      break;
    }
  }
  return best;
}

/** The rendered formula around `node`: `data-review-atomic` holds the drawing, then its hidden LaTeX. */
export function atomicBlockAt(node: Node): Element | null | undefined {
  const el = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement;
  return el?.closest("[data-review-atomic='true']");
}

/**
 * Quotes a rendered formula whole or not at all, because no part of the drawing
 * maps back to a part of the LaTeX. A boundary that only reaches its edge, as
 * the end of a triple click on the paragraph above does, leaves it out.
 */
function snapToAtomicBlocks(range: Range): void {
  const raw = range.cloneRange();
  const isTouched = (block: Element): boolean => {
    const drawn = raw.cloneRange();
    drawn.selectNodeContents(block.firstElementChild ?? block);
    if (raw.compareBoundaryPoints(Range.START_TO_START, drawn) > 0) drawn.setStart(raw.startContainer, raw.startOffset);
    if (raw.compareBoundaryPoints(Range.END_TO_END, drawn) < 0) drawn.setEnd(raw.endContainer, raw.endOffset);
    return drawn.toString().trim() !== "";
  };
  const first = atomicBlockAt(raw.startContainer);
  if (first) {
    if (isTouched(first)) range.setStartBefore(first);
    else range.setStartAfter(first);
  }
  const last = atomicBlockAt(raw.endContainer);
  if (last) {
    if (isTouched(last)) range.setEndAfter(last);
    else range.setEndBefore(last);
  }
}

/**
 * Clips a browser Selection Range to `container` (handling triple-click ranges
 * whose endContainer lands at offset 0 of the following sibling block) and
 * extracts a W3C TextQuoteSelector + source-line + section-heading anchor.
 *
 * Selections exceeding `MAX_REVIEW_EXACT_CHARS` are NEVER silently truncated
 * with a mismatched suffix; instead they cleanly degrade to a line-range (or
 * file-level) anchor flagged with `oversizedSelection: true`.
 */
export function captureSelectionAnchor(
  container: HTMLElement,
  rawRange: Range,
  opts?: Readonly<{ syntheticLines?: boolean; surface?: IndexedTextSurface }>,
): SelectionCaptureResult | undefined {
  if (rawRange.collapsed) return undefined;
  const doc = container.ownerDocument;
  const bounds = doc.createRange();
  bounds.selectNodeContents(container);
  // WHATWG DOM Range.compareBoundaryPoints(how, source):
  // - START_TO_END compares this.end to source.start (<= 0 => this is before source)
  // - END_TO_START compares this.start to source.end (>= 0 => this is after source)
  if (
    rawRange.compareBoundaryPoints(Range.START_TO_END, bounds) <= 0
    || rawRange.compareBoundaryPoints(Range.END_TO_START, bounds) >= 0
  ) {
    return undefined;
  }
  const clipped = rawRange.cloneRange();
  if (clipped.compareBoundaryPoints(Range.START_TO_START, bounds) < 0) {
    clipped.setStart(bounds.startContainer, bounds.startOffset);
  }
  if (clipped.compareBoundaryPoints(Range.END_TO_END, bounds) > 0) {
    clipped.setEnd(bounds.endContainer, bounds.endOffset);
  }
  snapToAtomicBlocks(clipped);
  if (clipped.collapsed) return undefined;

  const surface = opts?.surface ?? buildIndexedTextSurface(container, opts?.syntheticLines === true);
  if (surface.runs.length === 0) return undefined;

  let startOffset: number | undefined;
  let endOffset: number | undefined;
  let minLine: number | undefined;
  let maxLine: number | undefined;
  let firstRunNode: Text | undefined;

  for (const run of surface.runs) {
    const nodeRange = doc.createRange();
    nodeRange.selectNodeContents(run.node);
    if (nodeRange.compareBoundaryPoints(Range.START_TO_END, clipped) <= 0) continue;
    if (nodeRange.compareBoundaryPoints(Range.END_TO_START, clipped) >= 0) break;

    const localStart = clipped.startContainer === run.node
      ? Math.max(0, Math.min(run.node.length, clipped.startOffset))
      : clipped.compareBoundaryPoints(Range.START_TO_START, nodeRange) <= 0
        ? 0
        : run.node.length;
    const localEnd = clipped.endContainer === run.node
      ? Math.max(0, Math.min(run.node.length, clipped.endOffset))
      : clipped.compareBoundaryPoints(Range.END_TO_END, nodeRange) >= 0
        ? run.node.length
        : 0;
    if (localEnd <= localStart) continue;

    if (startOffset === undefined) {
      startOffset = run.start + localStart;
      firstRunNode = run.node;
    }
    endOffset = run.start + localEnd;
    if (run.lineStart !== undefined) {
      minLine = minLine === undefined ? run.lineStart : Math.min(minLine, run.lineStart);
      const runEnd = run.lineEnd ?? run.lineStart;
      maxLine = maxLine === undefined ? runEnd : Math.max(maxLine, runEnd);
    }
  }

  if (startOffset === undefined || endOffset === undefined || endOffset <= startOffset) {
    return undefined;
  }
  const rawExact = surface.text.slice(startOffset, endOffset);
  const leadTrim = rawExact.length - rawExact.trimStart().length;
  const trailTrim = rawExact.length - rawExact.trimEnd().length;
  const adjStart = startOffset + leadTrim;
  const adjEnd = endOffset - trailTrim;
  if (adjEnd <= adjStart) return undefined;

  const heading = firstRunNode ? findNearestHeading(container, firstRunNode) : undefined;
  const exactLen = adjEnd - adjStart;
  if (exactLen > MAX_REVIEW_EXACT_CHARS) {
    const anchor: ReviewAnchor = minLine !== undefined
      ? Object.freeze({
        kind: "lines" as const,
        startLine: minLine,
        endLine: maxLine ?? minLine,
        ...(heading ? { sectionHeading: heading } : {}),
      })
      : Object.freeze({
        kind: "file" as const,
        ...(heading ? { sectionHeading: heading } : {}),
      });
    return Object.freeze({ anchor, oversizedSelection: true as const });
  }

  const exact = safeSliceUtf16(surface.text, adjStart, adjEnd);
  if (!exact) return undefined;
  const prefix = safeSliceUtf16(surface.text, Math.max(0, adjStart - CONTEXT_CHARS), adjStart);
  const suffix = safeSliceUtf16(surface.text, adjEnd, Math.min(surface.text.length, adjEnd + CONTEXT_CHARS));

  // For literal code/text views where each line has an exact 1:1 DOM mapping,
  // record the exact start offset within startLine so repeated tokens on the
  // same line never rely on substring search.
  let rawLineCharStart: number | undefined;
  if (minLine !== undefined && firstRunNode) {
    const codeLineEl = firstRunNode.parentElement?.closest<HTMLElement>(".persea-fb__code-line[data-line]");
    if (codeLineEl && container.contains(codeLineEl)) {
      const firstRunOfLine = surface.runs.find((r) => r.lineStart === minLine);
      if (firstRunOfLine && adjStart >= firstRunOfLine.start) {
        rawLineCharStart = adjStart - firstRunOfLine.start;
      }
    }
  }

  return Object.freeze({
    anchor: Object.freeze({
      kind: "quote" as const,
      exact,
      ...(prefix ? { prefix } : {}),
      ...(suffix ? { suffix } : {}),
      ...(minLine !== undefined ? { startLine: minLine } : {}),
      ...(maxLine !== undefined ? { endLine: maxLine } : {}),
      ...(heading ? { sectionHeading: heading } : {}),
    }),
    ...(rawLineCharStart !== undefined ? { rawLineCharStart } : {}),
  });
}

function commonSuffixLength(a: string, b: string): number {
  let i = a.length - 1;
  let j = b.length - 1;
  let n = 0;
  while (i >= 0 && j >= 0 && a.charCodeAt(i) === b.charCodeAt(j)) {
    n += 1;
    i -= 1;
    j -= 1;
  }
  return n;
}

function commonPrefixLength(a: string, b: string): number {
  const limit = Math.min(a.length, b.length);
  let n = 0;
  while (n < limit && a.charCodeAt(n) === b.charCodeAt(n)) {
    n += 1;
  }
  return n;
}

function findExactMatchesInWindow(
  haystack: string,
  needle: string,
  windowStart: number,
  windowEnd: number,
  limit: number,
): Array<Readonly<{ start: number; end: number }>> {
  const out: Array<Readonly<{ start: number; end: number }>> = [];
  const start = Math.max(0, windowStart);
  const stop = Math.min(haystack.length, windowEnd) - needle.length;
  let from = start;
  while (from <= stop) {
    const idx = haystack.indexOf(needle, from);
    if (idx < 0 || idx > stop) break;
    out.push(Object.freeze({ start: idx, end: idx + needle.length }));
    from = idx + 1;
    if (out.length >= limit) break;
  }
  return out;
}

function findWhitespaceNormalizedMatches(
  haystack: string,
  needle: string,
  limit = MAX_SEARCH_CANDIDATES,
): Array<Readonly<{ start: number; end: number }>> {
  const normNeedle = needle.replace(/\s+/g, " ").trim();
  if (!normNeedle) return [];
  const normChars: string[] = [];
  const mapToRaw: number[] = [];
  let inSpace = false;
  for (let i = 0; i < haystack.length; i++) {
    const ch = haystack[i]!;
    if (/\s/.test(ch)) {
      if (!inSpace && normChars.length > 0) {
        normChars.push(" ");
        mapToRaw.push(i);
      }
      inSpace = true;
    } else {
      normChars.push(ch);
      mapToRaw.push(i);
      inSpace = false;
    }
  }
  const normHay = normChars.join("");
  const out: Array<Readonly<{ start: number; end: number }>> = [];
  let from = 0;
  while (from <= normHay.length - normNeedle.length) {
    const idx = normHay.indexOf(normNeedle, from);
    if (idx < 0) break;
    const rawStart = mapToRaw[idx]!;
    const rawEnd = mapToRaw[idx + normNeedle.length - 1]! + 1;
    out.push(Object.freeze({ start: rawStart, end: rawEnd }));
    from = idx + 1;
    if (out.length >= limit) break;
  }
  return out;
}

function locateLineSpanForOffsets(
  surface: IndexedTextSurface,
  start: number,
  end: number,
): Readonly<{ start?: number; end?: number }> {
  let minLine: number | undefined;
  let maxLine: number | undefined;
  for (const run of surface.runs) {
    if (run.end <= start) continue;
    if (run.start >= end) break;
    if (run.lineStart !== undefined) {
      minLine = minLine === undefined ? run.lineStart : Math.min(minLine, run.lineStart);
      const runEnd = run.lineEnd ?? run.lineStart;
      maxLine = maxLine === undefined ? runEnd : Math.max(maxLine, runEnd);
    }
  }
  return minLine !== undefined ? { start: minLine, end: maxLine ?? minLine } : {};
}

function offsetBoundsForLineWindow(
  surface: IndexedTextSurface,
  lineStart: number,
  lineEnd: number,
  padLines = 4,
): Readonly<{ start: number; end: number }> | undefined {
  const minWanted = Math.max(1, lineStart - padLines);
  const maxWanted = lineEnd + padLines;
  let start: number | undefined;
  let end: number | undefined;
  for (const run of surface.runs) {
    if (run.lineStart === undefined) continue;
    const rEnd = run.lineEnd ?? run.lineStart;
    if (rEnd < minWanted) continue;
    if (run.lineStart > maxWanted) break;
    if (start === undefined) start = run.start;
    end = run.end;
  }
  return start !== undefined && end !== undefined ? { start, end } : undefined;
}

function rangeForTextSpan(doc: Document, surface: IndexedTextSurface, start: number, end: number): Range | undefined {
  let startNode: Text | undefined;
  let startOff = 0;
  let endNode: Text | undefined;
  let endOff = 0;
  for (const run of surface.runs) {
    if (run.end <= start) continue;
    if (run.start >= end) break;
    if (!startNode) {
      startNode = run.node;
      startOff = Math.max(0, start - run.start);
    }
    endNode = run.node;
    endOff = Math.min(run.node.length, end - run.start);
  }
  if (!startNode || !endNode) return undefined;
  const range = doc.createRange();
  try {
    range.setStart(startNode, startOff);
    range.setEnd(endNode, endOff);
  } catch {
    return undefined;
  }
  return range.collapsed ? undefined : range;
}

function resolveLineElements(container: HTMLElement, startLine: number, endLine: number): HTMLElement[] {
  const codeRows = container.querySelectorAll<HTMLElement>(".persea-fb__line[data-line]");
  if (codeRows.length > 0) {
    const matched: HTMLElement[] = [];
    for (const row of codeRows) {
      const n = Number(row.dataset.line);
      if (n >= startLine && n <= endLine) matched.push(row);
    }
    return matched;
  }
  const mdBlocks = container.querySelectorAll<HTMLElement>("[data-src-line-start]");
  const matched: HTMLElement[] = [];
  for (const block of mdBlocks) {
    const bStart = Number(block.dataset.srcLineStart);
    const bEnd = Number(block.dataset.srcLineEnd || block.dataset.srcLineStart);
    if (Number.isSafeInteger(bStart) && bEnd >= startLine && bStart <= endLine) {
      matched.push(block);
    }
  }
  return matched;
}

/**
 * Re-anchors a saved ReviewAnchor onto the current rendered DOM:
 * 1. Searches around the saved source-line window first so repetitive files
 *    with hundreds of identical tokens find the exact line immediately.
 * 2. Scans the full document (up to 4,096 occurrences) and scores candidates by
 *    prefix/suffix context + line proximity, flagging true ties as `ambiguous`.
 * 3. Reports verified current lines (`lineStart`/`lineEnd`) from the live DOM
 *    so moved lines stay truthful on cards and in exports.
 * 4. Falls back to source-line elements when raw Markdown syntax breaks exact
 *    substring matching across view toggles.
 */
export function resolveAnchorOnSurface(
  container: HTMLElement,
  anchor: ReviewAnchor,
  surface: IndexedTextSurface,
  syntheticLines = false,
): ResolvedAnchor {
  if (anchor.kind === "file") return Object.freeze({ status: "file" as const });

  if (anchor.kind === "quote" && anchor.exact) {
    const dedup = new Map<string, Readonly<{ start: number; end: number }>>();
    const addCands = (list: readonly Readonly<{ start: number; end: number }>[]) => {
      for (const c of list) dedup.set(`${c.start}:${c.end}`, c);
    };

    // 1. Search saved source-line window first so line 100 in a repetitive file is always included.
    if (!syntheticLines && anchor.startLine !== undefined) {
      const winBounds = offsetBoundsForLineWindow(surface, anchor.startLine, anchor.endLine ?? anchor.startLine, 6);
      if (winBounds) {
        addCands(findExactMatchesInWindow(surface.text, anchor.exact, winBounds.start, winBounds.end, 256));
      }
    }
    // 2. Scan full document up to generous bound.
    addCands(findExactMatchesInWindow(surface.text, anchor.exact, 0, surface.text.length, MAX_SEARCH_CANDIDATES));

    const candidates = dedup.size > 0
      ? [...dedup.values()]
      : findWhitespaceNormalizedMatches(surface.text, anchor.exact, MAX_SEARCH_CANDIDATES);

    if (candidates.length > 0) {
      let best = candidates[0]!;
      let bestScore = -Infinity;
      let tieCount = 0;
      const wantPrefix = anchor.prefix ?? "";
      const wantSuffix = anchor.suffix ?? "";
      for (const cand of candidates) {
        let score = 0;
        if (wantPrefix) {
          const actualPre = surface.text.slice(Math.max(0, cand.start - wantPrefix.length), cand.start);
          score += commonSuffixLength(actualPre, wantPrefix) * 3;
        }
        if (wantSuffix) {
          const actualSuf = surface.text.slice(cand.end, Math.min(surface.text.length, cand.end + wantSuffix.length));
          score += commonPrefixLength(actualSuf, wantSuffix) * 3;
        }
        if (!syntheticLines && anchor.startLine !== undefined) {
          const candLines = locateLineSpanForOffsets(surface, cand.start, cand.end);
          if (candLines.start !== undefined) {
            const endL = anchor.endLine ?? anchor.startLine;
            if (candLines.start >= anchor.startLine && candLines.start <= endL) {
              score += 50;
            } else {
              const dist = Math.min(Math.abs(candLines.start - anchor.startLine), Math.abs(candLines.start - endL));
              score -= Math.min(30, dist);
            }
          }
        }
        if (score > bestScore) {
          bestScore = score;
          best = cand;
          tieCount = 1;
        } else if (score === bestScore) {
          tieCount += 1;
        }
      }
      const range = rangeForTextSpan(container.ownerDocument, surface, best.start, best.end);
      if (range) {
        const scrollEl = range.startContainer.parentElement ?? container;
        const verifiedLines = syntheticLines ? {} : locateLineSpanForOffsets(surface, best.start, best.end);
        return Object.freeze({
          status: "exact" as const,
          range,
          scrollTarget: scrollEl,
          ...(verifiedLines.start !== undefined ? { lineStart: verifiedLines.start } : {}),
          ...(verifiedLines.end !== undefined ? { lineEnd: verifiedLines.end } : {}),
          ...(tieCount > 1 ? { ambiguous: true as const } : {}),
        });
      }
    }
  }

  if (!syntheticLines && anchor.startLine !== undefined) {
    const endLine = anchor.endLine ?? anchor.startLine;
    const elements = resolveLineElements(container, anchor.startLine, endLine);
    if (elements.length > 0) {
      return Object.freeze({
        status: "lines" as const,
        elements: Object.freeze(elements),
        scrollTarget: elements[0]!,
        lineStart: anchor.startLine,
        lineEnd: endLine,
      });
    }
  }

  return Object.freeze({ status: "unanchored" as const });
}

// --- Per-Viewer CSS Custom Highlight Union Registry --------------------------

type HighlightOwnerBucket = Readonly<{
  base: readonly Range[];
  active: readonly Range[];
}>;

const windowHighlightOwners = new WeakMap<Window, Map<object, HighlightOwnerBucket>>();

function publishWindowHighlights(win: Window): void {
  if (!supportsCustomHighlights(win)) return;
  const g = win as Window & {
    CSS: { highlights: Map<string, unknown> };
    Highlight: new (...ranges: AbstractRange[]) => { priority: number };
  };
  const owners = windowHighlightOwners.get(win);
  const allBase: Range[] = [];
  const allActive: Range[] = [];
  if (owners) {
    for (const bucket of owners.values()) {
      for (const r of bucket.base) {
        if (r.startContainer.isConnected && r.endContainer.isConnected) allBase.push(r);
      }
      for (const r of bucket.active) {
        if (r.startContainer.isConnected && r.endContainer.isConnected) allActive.push(r);
      }
    }
  }
  if (allBase.length > 0) {
    const h = new g.Highlight(...allBase);
    h.priority = 1;
    g.CSS.highlights.set(REVIEW_HIGHLIGHT_NAME, h);
  } else {
    g.CSS.highlights.delete(REVIEW_HIGHLIGHT_NAME);
  }
  if (allActive.length > 0) {
    const h = new g.Highlight(...allActive);
    h.priority = 2;
    g.CSS.highlights.set(REVIEW_HIGHLIGHT_ACTIVE_NAME, h);
  } else {
    g.CSS.highlights.delete(REVIEW_HIGHLIGHT_ACTIVE_NAME);
  }
}

export function supportsCustomHighlights(win: Window): boolean {
  const g = win as Window & { CSS?: { highlights?: Map<string, unknown> }; Highlight?: new (...ranges: AbstractRange[]) => { priority?: number } };
  return Boolean(g.CSS?.highlights && typeof g.Highlight === "function");
}

export function clearCustomReviewHighlights(win: Window, owner: object): void {
  try {
    const owners = windowHighlightOwners.get(win);
    if (owners) {
      owners.delete(owner);
      if (owners.size === 0) windowHighlightOwners.delete(win);
    }
    publishWindowHighlights(win);
  } catch {
    // ignore unsupported environments
  }
}

export function applyCustomReviewHighlights(
  win: Window,
  owner: object,
  container: HTMLElement,
  resolved: ReadonlyMap<string, ResolvedAnchor>,
  activeNoteId?: string,
): void {
  for (const el of container.querySelectorAll(".persea-fb__note-block, .persea-fb__note-block--active")) {
    el.classList.remove("persea-fb__note-block", "persea-fb__note-block--active");
  }

  const useCustom = supportsCustomHighlights(win);
  const baseRanges: Range[] = [];
  const activeRanges: Range[] = [];
  // The source of a rendered formula or diagram: quoted, but not on screen.
  const hiddenSources = container.querySelectorAll<HTMLElement>("pre[hidden], [data-review-atomic='true'] > .persea-md-math__source");

  for (const [id, res] of resolved) {
    const isActive = id === activeNoteId;
    if (res.status === "exact") {
      if (useCustom) {
        if (isActive) activeRanges.push(res.range);
        else baseRanges.push(res.range);
      } else {
        const block = rowBlockKey(res.range.startContainer.parentElement);
        if (block instanceof HTMLElement) {
          block.classList.add(isActive ? "persea-fb__note-block--active" : "persea-fb__note-block");
        }
      }
      for (const source of hiddenSources) {
        if (!res.range.intersectsNode(source)) continue;
        source.parentElement?.classList.add(isActive ? "persea-fb__note-block--active" : "persea-fb__note-block");
      }
    } else if (res.status === "lines") {
      for (const el of res.elements) {
        el.classList.add(isActive ? "persea-fb__note-block--active" : "persea-fb__note-block");
      }
    }
  }

  if (useCustom) {
    let owners = windowHighlightOwners.get(win);
    if (!owners) {
      owners = new Map();
      windowHighlightOwners.set(win, owners);
    }
    if (baseRanges.length > 0 || activeRanges.length > 0) {
      owners.set(owner, Object.freeze({ base: baseRanges, active: activeRanges }));
    } else {
      owners.delete(owner);
    }
    publishWindowHighlights(win);
  }
}

// --- Roughdraft-Inspired Safe Structured Markdown Formatting -----------------

function safeInlineCode(text: string): string {
  const matches = text.match(/`+/g);
  const maxRun = matches ? Math.max(...matches.map((m) => m.length)) : 0;
  const fence = "`".repeat(maxRun + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

function safeBlockFence(text: string): string {
  const matches = text.match(/`{3,}/g);
  const maxRun = matches ? Math.max(...matches.map((m) => m.length)) : 2;
  return "`".repeat(maxRun + 1);
}

function indentLines(text: string, prefix: string): string {
  return text.split("\n").map((line) => `${prefix}${line}`).join("\n");
}

function compactContextSnippet(anchor: ReviewAnchor): string | undefined {
  if (!anchor.exact || anchor.exact.includes("\n") || anchor.exact.length > 16) return undefined;
  const pre = (anchor.prefix ?? "").replace(/\s+/g, " ").trimStart();
  const suf = (anchor.suffix ?? "").replace(/\s+/g, " ").trimEnd();
  if (!pre && !suf) return undefined;
  const preTrim = pre.length > 24 ? `\u2026${pre.slice(-24)}` : pre;
  const sufTrim = suf.length > 24 ? `${suf.slice(0, 24)}\u2026` : suf;
  return `${preTrim}[${anchor.exact}]${sufTrim}`;
}

function hasCriticMarkupDelimiters(text: string): boolean {
  return text.includes("~>") || text.includes("{~~") || text.includes("~~}");
}

function effectiveLineSpan(
  anchor: ReviewAnchor,
  resolved?: ResolvedAnchor,
): Readonly<{ start?: number; end?: number; unverified?: true }> {
  if (resolved?.status === "exact" && resolved.lineStart !== undefined) {
    return { start: resolved.lineStart, end: resolved.lineEnd ?? resolved.lineStart };
  }
  if (resolved?.status === "lines" && resolved.lineStart !== undefined) {
    return { start: resolved.lineStart, end: resolved.lineEnd ?? resolved.lineStart };
  }
  if (anchor.startLine !== undefined) {
    return {
      start: anchor.startLine,
      end: anchor.endLine ?? anchor.startLine,
      ...(resolved?.status === "unanchored" ? { unverified: true as const } : {}),
    };
  }
  return {};
}

export function formatAnchorLocation(anchor: ReviewAnchor, resolved?: ResolvedAnchor): string {
  if (anchor.kind === "file") return "File";
  const parts: string[] = [];
  const span = effectiveLineSpan(anchor, resolved);
  if (span.start !== undefined) {
    const end = span.end && span.end > span.start ? `\u2013L${span.end}` : "";
    parts.push(span.unverified ? `captured L${span.start}${end}` : `L${span.start}${end}`);
  }
  if (anchor.sectionHeading) {
    parts.push(`\u00a7 ${anchor.sectionHeading}`);
  }
  return parts.join(" \u00b7 ") || (anchor.kind === "quote" ? "Selection" : "File");
}

/**
 * Formats review notes for a file into a concise, unambiguous Markdown review
 * handoff block suitable for AI coding agents:
 * - Source-derived headings and quotes are always code-encoded so literal HTML
 *   or Markdown links inside reviewed files never alter downstream rendering.
 * - Uses verified current line spans from `resolvedMap` when available, and
 *   marks unanchored notes explicitly as captured locations.
 * - Uses CriticMarkup `{~~old~>new~~}` for single-line edits only when free of
 *   delimiters (`~>`, `{~~`, `~~}`), falling back to fenced Original/Suggested
 *   blocks otherwise.
 */
export function formatReviewNotesMarkdown(
  filePath: string,
  notes: readonly ReviewNote[],
  resolvedMap?: ReadonlyMap<string, ResolvedAnchor>,
): string {
  if (notes.length === 0) return "";
  const lines: string[] = [`Review comments for ${safeInlineCode(filePath)}:`, ""];

  const anchored = notes.filter((n) => n.anchor.kind !== "file");
  const overall = notes.filter((n) => n.anchor.kind === "file");

  for (const note of anchored) {
    const resolved = resolvedMap?.get(note.id);
    const span = effectiveLineSpan(note.anchor, resolved);
    const locParts: string[] = [];
    if (span.start !== undefined) {
      const textSpan = span.end && span.end > span.start
        ? `L${span.start}-L${span.end}`
        : `L${span.start}`;
      locParts.push(span.unverified ? `(captured ${safeInlineCode(textSpan)}; unanchored)` : safeInlineCode(textSpan));
    } else if (resolved?.status === "unanchored") {
      locParts.push("(unanchored)");
    }
    if (note.anchor.sectionHeading) {
      locParts.push(`(\u00a7 ${safeInlineCode(note.anchor.sectionHeading)})`);
    }
    const headerSuffix = locParts.length > 0 ? ` ${locParts.join(" ")}` : "";
    lines.push(`- **[${note.id}]**${headerSuffix}`);

    if (note.kind === "suggestion" && note.anchor.exact !== undefined && note.suggestion !== undefined) {
      const singleLine = !note.anchor.exact.includes("\n") && !note.suggestion.includes("\n");
      const safeForInlineCritic = singleLine
        && !hasCriticMarkupDelimiters(note.anchor.exact)
        && !hasCriticMarkupDelimiters(note.suggestion);
      if (safeForInlineCritic) {
        const sub = `{~~${note.anchor.exact}~>${note.suggestion}~~}`;
        lines.push(`  > Suggested edit: ${safeInlineCode(sub)}`);
      } else {
        const fence = safeBlockFence(`${note.anchor.exact}\n${note.suggestion}`);
        lines.push(`  Original:`);
        lines.push(`  ${fence}text`);
        lines.push(indentLines(note.anchor.exact, "  "));
        lines.push(`  ${fence}`);
        lines.push(`  Suggested replacement:`);
        lines.push(`  ${fence}text`);
        lines.push(indentLines(note.suggestion, "  "));
        lines.push(`  ${fence}`);
      }
      const ctx = compactContextSnippet(note.anchor);
      if (ctx) lines.push(`  Context: ${safeInlineCode(ctx)}`);
    } else if (note.anchor.exact !== undefined) {
      if (!note.anchor.exact.includes("\n") && note.anchor.exact.length <= 220) {
        lines.push(`  > ${safeInlineCode(note.anchor.exact)}`);
        const ctx = compactContextSnippet(note.anchor);
        if (ctx) lines.push(`  Context: ${safeInlineCode(ctx)}`);
      } else {
        const fence = safeBlockFence(note.anchor.exact);
        lines.push(`  ${fence}text`);
        lines.push(indentLines(note.anchor.exact, "  "));
        lines.push(`  ${fence}`);
      }
    }

    if (note.comment.trim()) {
      const commentLines = note.comment.trim().split("\n");
      lines.push(`  Comment: ${commentLines[0]}`);
      for (const extra of commentLines.slice(1)) {
        lines.push(`  ${extra}`);
      }
    }
    lines.push("");
  }

  for (const note of overall) {
    const label = overall.length === 1 ? "overall" : `${note.id} \u00b7 overall`;
    lines.push(`- **[${label}]**`);
    const commentLines = note.comment.trim().split("\n");
    for (const c of commentLines) {
      lines.push(`  ${c}`);
    }
    lines.push("");
  }

  return lines.join("\n").trimEnd();
}
