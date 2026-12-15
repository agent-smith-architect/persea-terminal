import { boundedFetch, boundedTransfer } from "./bounded_fetch";
import { csrfToken, csrfTokenOrRefresh, refreshCSRFToken } from "./csrf_refresh";

export const NOTE_MAX_BYTES = 1 << 20; // 1 MiB
export const NOTE_KEEPALIVE_MAX_BYTES = 60 * 1024; // 60 KiB browser keepalive ceiling
export const NOTE_INSERT_TEXT_MAX_BYTES = 256 * 1024; // 256 KiB cap for Composer text insert
export const NOTE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}\.md$/;
export const NOTE_ASSET_NAME_RE = /^[0-9a-f]{32}\.(?:png|jpg|gif|webp)$/;
export const NOTE_ASSET_REL_RE = /^assets\/([0-9a-f]{32}\.(?:png|jpg|gif|webp))$/;

export const ALLOWED_NOTE_IMAGE_MIMES: ReadonlyMap<string, string> = new Map([
  ["image/png", ".png"],
  ["image/jpeg", ".jpg"],
  ["image/gif", ".gif"],
  ["image/webp", ".webp"],
]);

export type NoteSummary = Readonly<{
  name: string;
  path: string;
  title?: string;
  derived_title: string;
  display_title: string;
  size: number;
  mtime_ms: number;
}>;

export type NoteListResponse = Readonly<{
  realm?: string;
  notes_dir: string;
  items: readonly NoteSummary[];
  truncated?: boolean;
}>;

export type NoteDocument = Readonly<{
  realm?: string;
  name: string;
  path: string;
  title?: string;
  derived_title: string;
  display_title: string;
  sha256: string;
  etag?: string;
  size: number;
  mtime_ms: number;
  content: string;
}>;

export type NoteGetResult =
  | Readonly<{ status: "ok"; doc: NoteDocument }>
  | Readonly<{ status: "not_modified" }>
  | Readonly<{ status: "not_found" }>
  | Readonly<{ status: "error"; code: string; message: string }>;

export type NotePutCondition =
  | Readonly<{ kind: "create" }>
  | Readonly<{ kind: "replace"; expectedSha: string }>;

export type NotePutResult =
  | Readonly<{ status: "saved"; doc: NoteDocument }>
  | Readonly<{ status: "conflict"; current?: NoteDocument; code: string }>
  | Readonly<{ status: "not_found" }>
  | Readonly<{ status: "error"; code: string; message: string }>;

export type NoteMutateResult =
  | Readonly<{
      status: "ok";
      name?: string;
      path?: string;
      title?: string;
      derivedTitle?: string;
      displayTitle?: string;
      etag?: string;
      trashId?: string;
      previousTitle?: string;
      doc?: NoteDocument;
    }>
  | Readonly<{
      status: "conflict";
      currentTitle?: string;
      displayTitle?: string;
      current?: NoteDocument;
      code: string;
    }>
  | Readonly<{ status: "not_found" }>
  | Readonly<{ status: "error"; code: string; message: string }>;

export type NotesFetchOptions = Readonly<{
  fetch?: typeof boundedFetch;
  signal?: AbortSignal;
  keepalive?: boolean;
  /** When true, reads current CSRF cookie synchronously (required for keepalive unload flushes). */
  syncCsrfOnly?: boolean;
}>;

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

const NOTE_ORIGIN_RE = /^([a-z0-9][a-z0-9-]{0,23})-\d{8}-\d{6}-[0-9a-f]{4}\.md$/i;

export function sanitizeNotePrefix(raw?: string): string {
  if (!raw) return "note";
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24)
    .replace(/-+$/g, "");
  if (!slug || slug === "note" || slug === "scratch-workspace") return "note";
  return slug;
}

export function extractNoteOriginPrefix(name: string): string | undefined {
  const m = NOTE_ORIGIN_RE.exec(name);
  if (!m) return undefined;
  const prefix = m[1]!.toLowerCase();
  return prefix === "note" ? undefined : prefix;
}

export function generateNoteFilename(now = new Date(), prefix?: string): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  const stamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  const bytes = new Uint8Array(2);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    bytes[0] = Math.floor(Math.random() * 256);
    bytes[1] = Math.floor(Math.random() * 256);
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${sanitizeNotePrefix(prefix)}-${stamp}-${hex}.md`;
}

export type AppendMergeResult =
  | Readonly<{ ok: true; merged: string; kind: "identical" | "remote_only" | "local_only" | "append_merge" }>
  | Readonly<{ ok: false }>;

/**
 * Conservative, provably lossless append-only conflict merge.
 * Only merges automatically when there is zero ambiguity:
 * - identical: `local === remote`
 * - remote_only: `local === base` OR (`base.length > 0`, both retain `base` as an
 *   exact prefix, and `local` is already a strict prefix of `remote`)
 * - local_only: `remote === base` OR (`base.length > 0`, both retain `base` as an
 *   exact prefix, and `remote` is already a strict prefix of `local`)
 * - append_merge: `base.length > 0` and BOTH `local` and `remote` preserved `base`
 *   as an exact prefix and appended disjoint tails (never merging two unrelated
 *   documents when `base === ""` and never silently reverting deletions).
 * Any overlapping, deletion, or mid-document divergence returns `{ ok: false }` so
 * the user chooses [Keep both], [Overwrite], or [Reload disk] explicitly.
 */
export function strictAppendOnlyMerge(base: string, local: string, remote: string): AppendMergeResult {
  if (local === remote) {
    return Object.freeze({ ok: true, merged: remote, kind: "identical" });
  }
  if (local === base) {
    return Object.freeze({ ok: true, merged: remote, kind: "remote_only" });
  }
  if (remote === base) {
    return Object.freeze({ ok: true, merged: local, kind: "local_only" });
  }
  if (base.length === 0 || !remote.startsWith(base) || !local.startsWith(base)) {
    return Object.freeze({ ok: false });
  }
  if (local.startsWith(remote)) {
    return Object.freeze({ ok: true, merged: local, kind: "local_only" });
  }
  if (remote.startsWith(local)) {
    return Object.freeze({ ok: true, merged: remote, kind: "remote_only" });
  }
  const localTail = local.slice(base.length);
  const needNewline = !remote.endsWith("\n") && !localTail.startsWith("\n");
  const merged = needNewline ? `${remote}\n${localTail}` : `${remote}${localTail}`;
  return Object.freeze({ ok: true, merged, kind: "append_merge" });
}

async function readErrorPayload(resp: Response): Promise<Readonly<{ code: string; message: string }>> {
  try {
    const data = (await resp.json()) as Record<string, unknown>;
    const code = typeof data.code === "string" && data.code ? data.code : `http_${resp.status}`;
    const message = typeof data.error === "string" && data.error ? data.error : `Request failed (${resp.status})`;
    return Object.freeze({ code, message });
  } catch {
    return Object.freeze({ code: `http_${resp.status}`, message: `Request failed (${resp.status})` });
  }
}

async function fetchWithCsrfRetry(
  url: string,
  buildInit: (token: string) => RequestInit,
  opts?: NotesFetchOptions,
): Promise<Response> {
  const fetcher = opts?.fetch ?? boundedFetch;
  if (opts?.syncCsrfOnly) {
    const token = csrfToken();
    return fetcher(url, buildInit(token));
  }
  const initial = csrfTokenOrRefresh(opts?.signal, fetcher);
  const token = typeof initial === "string" ? initial : await initial;
  let resp = await fetcher(url, buildInit(token));
  if (resp.status === 403 && !opts?.keepalive) {
    const refreshed = await refreshCSRFToken(opts?.signal, fetcher);
    resp = await fetcher(url, buildInit(refreshed));
  }
  return resp;
}

export async function listNotes(
  realm: string,
  opts?: NotesFetchOptions,
): Promise<Readonly<{ ok: true; data: NoteListResponse }> | Readonly<{ ok: false; code: string; message: string }>> {
  const fetcher = opts?.fetch ?? boundedFetch;
  const qs = new URLSearchParams({ realm });
  const resp = await fetcher(`/api/notes?${qs.toString()}`, {
    method: "GET",
    credentials: "same-origin",
    ...(opts?.signal ? { signal: opts.signal } : {}),
  });
  if (!resp.ok) {
    const err = await readErrorPayload(resp);
    return Object.freeze({ ok: false, code: err.code, message: err.message });
  }
  const data = (await resp.json()) as NoteListResponse;
  return Object.freeze({ ok: true, data });
}

export async function getNoteDoc(
  realm: string,
  name: string,
  opts?: NotesFetchOptions & Readonly<{ etag?: string }>,
): Promise<NoteGetResult> {
  const fetcher = opts?.fetch ?? boundedFetch;
  const qs = new URLSearchParams({ realm, name });
  const headers: Record<string, string> = {};
  if (opts?.etag) {
    headers["If-None-Match"] = `"${opts.etag.replace(/^"+|"+$/g, "")}"`;
  }
  const resp = await fetcher(`/api/notes/doc?${qs.toString()}`, {
    method: "GET",
    credentials: "same-origin",
    headers,
    ...(opts?.signal ? { signal: opts.signal } : {}),
  });
  if (resp.status === 304) {
    return Object.freeze({ status: "not_modified" });
  }
  if (resp.status === 404) {
    const err = await readErrorPayload(resp);
    if (err.code === "note_not_found" || err.code === "http_404") {
      return Object.freeze({ status: "not_found" });
    }
    return Object.freeze({ status: "error", code: err.code, message: err.message });
  }
  if (!resp.ok) {
    const err = await readErrorPayload(resp);
    return Object.freeze({ status: "error", code: err.code, message: err.message });
  }
  const doc = (await resp.json()) as NoteDocument;
  return Object.freeze({ status: "ok", doc });
}

export async function putNoteDoc(
  realm: string,
  name: string,
  content: string,
  condition: NotePutCondition,
  opts?: NotesFetchOptions,
): Promise<NotePutResult> {
  const qs = new URLSearchParams({ realm, name });
  const condHeaders: Record<string, string> = condition.kind === "create"
    ? { "If-None-Match": "*" }
    : { "If-Match": `"${condition.expectedSha}"` };

  const resp = await fetchWithCsrfRetry(
    `/api/notes/doc?${qs.toString()}`,
    (token) => ({
      method: "PUT",
      credentials: "same-origin",
      ...(opts?.keepalive ? { keepalive: true } : {}),
      ...(opts?.signal ? { signal: opts.signal } : {}),
      headers: {
        "Content-Type": "text/markdown; charset=utf-8",
        "X-Persea-CSRF": token,
        ...condHeaders,
      },
      body: content,
    }),
    opts,
  );
  if (resp.status === 412) {
    try {
      const data = (await resp.json()) as { current?: NoteDocument; code?: string };
      return Object.freeze({
        status: "conflict",
        ...(data.current ? { current: data.current } : {}),
        code: typeof data.code === "string" && data.code ? data.code : "note_conflict",
      });
    } catch {
      return Object.freeze({ status: "conflict", code: "note_conflict" });
    }
  }
  if (resp.status === 404) {
    const err = await readErrorPayload(resp);
    if (err.code === "note_not_found" || err.code === "http_404") {
      return Object.freeze({ status: "not_found" });
    }
    return Object.freeze({ status: "error", code: err.code, message: err.message });
  }
  if (!resp.ok) {
    const err = await readErrorPayload(resp);
    return Object.freeze({ status: "error", code: err.code, message: err.message });
  }
  const doc = (await resp.json()) as NoteDocument;
  return Object.freeze({ status: "saved", doc });
}

export type NoteMutatePayload =
  | Readonly<{ action: "set_title"; name: string; title: string; expected_title: string }>
  | Readonly<{ action: "delete"; name: string; expected_sha: string }>
  | Readonly<{ action: "restore"; trash_id: string }>;

export async function mutateNote(
  realm: string,
  payload: NoteMutatePayload,
  opts?: NotesFetchOptions,
): Promise<NoteMutateResult> {
  const qs = new URLSearchParams({ realm });
  const body = JSON.stringify(payload);
  const resp = await fetchWithCsrfRetry(
    `/api/notes/mutate?${qs.toString()}`,
    (token) => ({
      method: "POST",
      credentials: "same-origin",
      ...(opts?.signal ? { signal: opts.signal } : {}),
      headers: {
        "Content-Type": "application/json",
        "X-Persea-CSRF": token,
      },
      body,
    }),
    opts,
  );
  if (resp.status === 412) {
    try {
      const data = (await resp.json()) as {
        current_title?: string;
        display_title?: string;
        current?: NoteDocument;
        code?: string;
      };
      return Object.freeze({
        status: "conflict",
        ...(data.current_title !== undefined ? { currentTitle: data.current_title } : {}),
        ...(data.display_title !== undefined ? { displayTitle: data.display_title } : {}),
        ...(data.current ? { current: data.current } : {}),
        code: typeof data.code === "string" && data.code ? data.code : "note_conflict",
      });
    } catch {
      return Object.freeze({ status: "conflict", code: "note_conflict" });
    }
  }
  if (resp.status === 404) {
    const err = await readErrorPayload(resp);
    if (err.code === "note_not_found" || err.code === "http_404") {
      return Object.freeze({ status: "not_found" });
    }
    return Object.freeze({ status: "error", code: err.code, message: err.message });
  }
  if (!resp.ok) {
    const err = await readErrorPayload(resp);
    return Object.freeze({ status: "error", code: err.code, message: err.message });
  }
  const data = (await resp.json()) as {
    name?: string;
    path?: string;
    title?: string;
    derived_title?: string;
    display_title?: string;
    etag?: string;
    trash_id?: string;
    previous_title?: string;
    document?: NoteDocument;
  };
  return Object.freeze({
    status: "ok",
    ...(data.name !== undefined ? { name: data.name } : {}),
    ...(data.path !== undefined ? { path: data.path } : {}),
    ...(data.title !== undefined ? { title: data.title } : {}),
    ...(data.derived_title !== undefined ? { derivedTitle: data.derived_title } : {}),
    ...(data.display_title !== undefined ? { displayTitle: data.display_title } : {}),
    ...(data.etag !== undefined ? { etag: data.etag } : {}),
    ...(data.trash_id !== undefined ? { trashId: data.trash_id } : {}),
    ...(data.previous_title !== undefined ? { previousTitle: data.previous_title } : {}),
    ...(data.document ? { doc: data.document } : {}),
  });
}

// --- Content-addressed Notes image assets ---

export type NoteAssetInfo = Readonly<{
  name: string;
  rel_path: string;
  path: string;
  mime: string;
  size: number;
  deduplicated?: boolean;
}>;

export type NoteAssetUploadResult =
  | Readonly<{ status: "ok"; asset: NoteAssetInfo }>
  | Readonly<{ status: "error"; code: string; message: string }>;

/**
 * Sniffs raw image magic bytes against the strict raster allowlist
 * (PNG, JPEG, GIF, WebP) matching the broker's `sniffImage()`.
 */
export function sniffImageBytes(bytes: Uint8Array): Readonly<{ ext: string; mime: string }> | undefined {
  if (bytes.length < 12) return undefined;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return Object.freeze({ ext: ".png", mime: "image/png" });
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return Object.freeze({ ext: ".jpg", mime: "image/jpeg" });
  }
  // GIF87a or GIF89a
  if (
    bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38
    && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61
  ) {
    return Object.freeze({ ext: ".gif", mime: "image/gif" });
  }
  // RIFF....WEBP
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return Object.freeze({ ext: ".webp", mime: "image/webp" });
  }
  return undefined;
}

/**
 * Computes the deterministic broker asset filename (`<sha256[:32]><ext>`)
 * client-side in a few milliseconds so the Markdown link can be inserted at
 * the exact caret immediately without waiting on network upload latency.
 */
export async function computeNoteAssetName(
  bytes: Uint8Array,
): Promise<Readonly<{ name: string; relPath: string; mime: string }> | undefined> {
  const sniffed = sniffImageBytes(bytes);
  if (!sniffed) return undefined;
  if (typeof crypto === "undefined" || !crypto.subtle || typeof crypto.subtle.digest !== "function") {
    return undefined;
  }
  try {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", copy.buffer));
    let hex = "";
    for (let i = 0; i < 16; i++) {
      hex += digest[i]!.toString(16).padStart(2, "0");
    }
    const name = `${hex}${sniffed.ext}`;
    return Object.freeze({ name, relPath: `assets/${name}`, mime: sniffed.mime });
  } catch {
    return undefined;
  }
}

export function buildNoteAssetUrl(realm: string, assetName: string): string | undefined {
  if (!realm || !NOTE_ASSET_NAME_RE.test(assetName)) return undefined;
  const params = new URLSearchParams({ realm, name: assetName });
  return `/api/notes/asset?${params.toString()}`;
}

const NOTE_ASSET_LINK_RE = /(\]\()assets\/([0-9a-f]{32}\.(?:png|jpg|gif|webp))(\))/g;

function rewriteOutsideInlineCode(chunk: string, trimmedDir: string): string {
  const replaceSegment = (seg: string): string =>
    seg.replace(NOTE_ASSET_LINK_RE, (_m, open: string, name: string, close: string) => `${open}${trimmedDir}/assets/${name}${close}`);

  let out = "";
  let plainStart = 0;
  let i = 0;
  while (i < chunk.length) {
    if (chunk[i] !== "`") {
      i += 1;
      continue;
    }
    let runEnd = i;
    while (runEnd < chunk.length && chunk[runEnd] === "`") runEnd += 1;
    const tickLen = runEnd - i;

    // Find a matching closing run of exact length `tickLen`.
    let j = runEnd;
    let closeStart = -1;
    while (j < chunk.length) {
      if (chunk[j] !== "`") {
        j += 1;
        continue;
      }
      let k = j;
      while (k < chunk.length && chunk[k] === "`") k += 1;
      if (k - j === tickLen) {
        closeStart = j;
        break;
      }
      j = k;
    }
    if (closeStart >= 0) {
      out += replaceSegment(chunk.slice(plainStart, i));
      out += chunk.slice(i, closeStart + tickLen);
      i = closeStart + tickLen;
      plainStart = i;
    } else {
      // Unmatched backtick run is literal text per CommonMark.
      i = runEnd;
    }
  }
  if (plainStart < chunk.length) {
    out += replaceSegment(chunk.slice(plainStart));
  }
  return out;
}

function stripBlockquotePrefix(lineBody: string): Readonly<{ quoteDepth: number; rest: string }> {
  let pos = 0;
  let depth = 0;
  while (pos < lineBody.length) {
    const m = /^ {0,3}>[ \t]?/.exec(lineBody.slice(pos));
    if (!m) break;
    depth += 1;
    pos += m[0].length;
  }
  return { quoteDepth: depth, rest: lineBody.slice(pos) };
}

/**
 * Rewrites relative `assets/<32hex>.<ext>` Markdown links to absolute
 * `<notesDir>/assets/<32hex>.<ext>` paths when sending Note text to a terminal
 * Composer so agents running in arbitrary working directories can open them.
 * Preserves literal examples inside top-level or blockquoted fenced code
 * blocks, 4-space/tab indented code blocks, and inline code spans.
 */
export function rewriteNoteAssetLinksToAbsolute(markdown: string, notesDir: string): string {
  const trimmed = notesDir.replace(/\/+$/, "");
  if (!trimmed || !trimmed.startsWith("/")) return markdown;
  if (!markdown.includes("assets/")) return markdown;

  const lines = markdown.match(/[^\r\n]*(?:\r\n|\r|\n)?/g) ?? [markdown];
  let out = "";
  let proseBuf = "";
  let fenceChar: "`" | "~" | "" = "";
  let fenceLen = 0;
  let fenceQuoteDepth = 0;
  let canStartIndentedCode = true;

  const flushProse = (): void => {
    if (!proseBuf) return;
    out += rewriteOutsideInlineCode(proseBuf, trimmed);
    proseBuf = "";
  };

  for (const rawLine of lines) {
    if (!rawLine) continue;
    const lineBody = rawLine.replace(/(?:\r\n|\r|\n)$/, "");
    const { quoteDepth, rest } = stripBlockquotePrefix(lineBody);

    if (fenceChar) {
      if (quoteDepth < fenceQuoteDepth) {
        // Blockquote ended; close the blockquoted fence and process this line normally.
        fenceChar = "";
        fenceLen = 0;
        fenceQuoteDepth = 0;
        canStartIndentedCode = true;
      } else {
        out += rawLine;
        const closeMatch = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(rest);
        if (quoteDepth === fenceQuoteDepth && closeMatch && closeMatch[1]![0] === fenceChar && closeMatch[1]!.length >= fenceLen) {
          fenceChar = "";
          fenceLen = 0;
          fenceQuoteDepth = 0;
          canStartIndentedCode = true;
        }
        continue;
      }
    }

    const openMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(rest);
    if (openMatch) {
      const marker = openMatch[1]!;
      const info = openMatch[2] ?? "";
      // CommonMark: backtick fence info strings cannot contain backticks.
      if (marker[0] === "~" || !info.includes("`")) {
        flushProse();
        fenceChar = marker[0] as "`" | "~";
        fenceLen = marker.length;
        fenceQuoteDepth = quoteDepth;
        canStartIndentedCode = true;
        out += rawLine;
        continue;
      }
    }
    if (/^[ \t]*$/.test(rest)) {
      flushProse();
      canStartIndentedCode = true;
      out += rawLine;
      continue;
    }
    if (canStartIndentedCode && /^(?: {4}|\t)/.test(rest)) {
      flushProse();
      out += rawLine;
      continue;
    }
    // Single-line CommonMark block boundaries (ATX headings, thematic breaks)
    // terminate paragraphs, so a 4-space indented code block may start right
    // on the next line without an intervening blank line.
    if (
      /^ {0,3}#{1,6}(?:[ \t]|$)/.test(rest)
      || /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(rest)
    ) {
      canStartIndentedCode = true;
      proseBuf += rawLine;
      flushProse();
      continue;
    }
    canStartIndentedCode = false;
    proseBuf += rawLine;
  }
  flushProse();
  return out;
}

export async function uploadNoteAsset(
  realm: string,
  payload: Blob | Uint8Array,
  mime: string,
  opts?: NotesFetchOptions,
): Promise<NoteAssetUploadResult> {
  const fetcher = opts?.fetch ?? boundedTransfer;
  const url = `/api/notes/assets?${new URLSearchParams({ realm }).toString()}`;
  let body: Blob;
  if (payload instanceof Blob) {
    body = payload;
  } else {
    const blobCopy = new Uint8Array(payload.byteLength);
    blobCopy.set(payload);
    body = new Blob([blobCopy.buffer], { type: mime });
  }
  const run = async (token: string | undefined): Promise<Response> => {
    const headers: Record<string, string> = { "Content-Type": mime };
    if (token) headers["X-Persea-CSRF"] = token;
    return fetcher(url, {
      method: "POST",
      credentials: "same-origin",
      headers,
      body,
      ...(opts?.signal ? { signal: opts.signal } : {}),
    });
  };
  let token = await csrfTokenOrRefresh(opts?.signal, fetcher);
  let resp = await run(token);
  if (resp.status === 403) {
    token = await refreshCSRFToken(opts?.signal, fetcher);
    if (token) resp = await run(token);
  }
  if (!resp.ok) {
    if (resp.status === 413) {
      return Object.freeze({ status: "error", code: "too_large", message: "Image exceeds upload size limit" });
    }
    if (resp.status === 415) {
      return Object.freeze({ status: "error", code: "unsupported", message: "Unsupported or oversized-dimension image" });
    }
    if (resp.status === 429) {
      return Object.freeze({ status: "error", code: "rate_limited", message: "Too many concurrent uploads" });
    }
    if (resp.status === 507) {
      return Object.freeze({ status: "error", code: "note_quota", message: "Note image storage limit reached" });
    }
    if (resp.status === 404) {
      return Object.freeze({ status: "error", code: "disabled", message: "Note image uploads are disabled" });
    }
    const err = await readErrorPayload(resp);
    return Object.freeze({ status: "error", code: err.code, message: err.message });
  }
  const data = (await resp.json()) as NoteAssetInfo;
  if (!data || !NOTE_ASSET_NAME_RE.test(data.name)) {
    return Object.freeze({ status: "error", code: "invalid", message: "Invalid image upload response" });
  }
  return Object.freeze({ status: "ok", asset: Object.freeze(data) });
}
