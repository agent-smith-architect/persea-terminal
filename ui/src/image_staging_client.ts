import {
  ALLOWED_IMAGE_TYPES,
  ImageStagingError,
  extractStagedFileExtension,
  type ComposerStagedImage,
  type ImageStagingFailureKind,
} from "./composer_attachments";
import { boundedTransfer } from "./bounded_fetch";
import { csrfToken, refreshCSRFToken } from "./csrf_refresh";

// Browser client for POST /api/session-images, POST /api/session-files, and
// PUT /api/session-files (saving an edited text attachment in place).
// Raw body (no multipart, no filename field — the client filename never leaves
// the browser; only an optional sanitized ASCII extension accompanies general
// file uploads), current CSRF token with exactly one refresh-and-retry on 403,
// and full validation of status, headers, and parsed shape before the returned
// path is trusted.

export type ImageStagingResponse = Readonly<{
  status: number;
  headers: Readonly<{ get(name: string): string | null }>;
  json(): Promise<unknown>;
}>;

export type ImageStagingFetch = (input: string, init: RequestInit) => Promise<ImageStagingResponse>;

export type CSRFSource = Readonly<{
  token(): string;
  refresh(signal: AbortSignal): Promise<string>;
}>;

const defaultCSRF: CSRFSource = Object.freeze({
  token: () => csrfToken(),
  refresh: (signal: AbortSignal) => refreshCSRFToken(signal),
});

// The 201 path is validated against the staging-path shape the server chain
// guarantees: staging root + realm label + server-chosen basename. The root
// itself is host-level configuration (deployment manifest front.staging_root,
// default /var/lib/persea-terminal-staging), so the browser checks the
// structural shape — absolute, bounded, safe path charset, every segment
// starting alphanumeric (which excludes "." and "..") — while the front door
// remains the authority that confines the path to the exact configured root.
// Anything else is treated as a malformed response, never inserted.
const STAGED_IMAGE_PATH = /^(?:\/[A-Za-z0-9][A-Za-z0-9_.-]{0,63})+\/img-[0-9a-f]{32}\.(png|jpg|gif|webp)$/;
const STAGED_FILE_PATH = /^(?:\/[A-Za-z0-9][A-Za-z0-9_.-]{0,63})+\/file-[0-9a-f]{32}(?:\.[a-z0-9]{1,12}|\.tar\.(?:gz|bz2|xz|zst|lz4))?$/;
const STAGED_IMAGE_PATH_MAX = 512;
const STAGED_IMAGE_ID = /^[0-9a-f]{32}$/;
const STAGED_MEDIA_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const STAGED_FILE_MEDIA_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,127}$/;
const IMAGE_ROUTE_MAX_BYTES = 10 * 1024 * 1024;

/** True for a path the server would have chosen for an attachment in `realm`, which has a directory of its own. */
export function isStagedAttachmentPath(path: string, realm: string): boolean {
  return path.length <= STAGED_IMAGE_PATH_MAX && path.includes(`/${realm}/`)
    && (STAGED_FILE_PATH.test(path) || STAGED_IMAGE_PATH.test(path));
}

function refusalKind(status: number): ImageStagingFailureKind {
  switch (status) {
    case 413: return "too_large";
    case 415: return "unsupported_type";
    case 429: return "rate_limited";
    case 507: return "capacity";
    default: return "unavailable";
  }
}

function parseMaxUploadBytes(response: ImageStagingResponse): number | undefined {
  const raw = response.headers.get("X-Persea-Max-Upload-Bytes");
  if (!raw || !/^\d+$/.test(raw)) return undefined;
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

export function parseStagedImageResponse(value: unknown): ComposerStagedImage {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new ImageStagingError("network");
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort().join(",");
  if (keys !== "bytes,expires_at,id,media_type,path"
    || typeof record.id !== "string" || !STAGED_IMAGE_ID.test(record.id)
    || typeof record.path !== "string" || record.path.length > STAGED_IMAGE_PATH_MAX || !STAGED_IMAGE_PATH.test(record.path)
    || typeof record.bytes !== "number" || !Number.isSafeInteger(record.bytes) || record.bytes <= 0
    || typeof record.media_type !== "string" || !STAGED_MEDIA_TYPES.has(record.media_type)
    || typeof record.expires_at !== "string" || record.expires_at === "") {
    throw new ImageStagingError("network");
  }
  return Object.freeze({
    id: record.id,
    path: record.path,
    bytes: record.bytes,
    mediaType: record.media_type,
    expiresAt: record.expires_at,
  });
}

export function parseStagedFileResponse(value: unknown): ComposerStagedImage {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new ImageStagingError("network");
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort().join(",");
  if (keys !== "bytes,expires_at,id,media_type,path"
    || typeof record.id !== "string" || !STAGED_IMAGE_ID.test(record.id)
    || typeof record.path !== "string" || record.path.length > STAGED_IMAGE_PATH_MAX || !STAGED_FILE_PATH.test(record.path)
    || typeof record.bytes !== "number" || !Number.isSafeInteger(record.bytes) || record.bytes < 0
    || typeof record.media_type !== "string" || !STAGED_FILE_MEDIA_TYPE.test(record.media_type)
    || typeof record.expires_at !== "string" || record.expires_at === "") {
    throw new ImageStagingError("network");
  }
  return Object.freeze({
    id: record.id,
    path: record.path,
    bytes: record.bytes,
    mediaType: record.media_type,
    expiresAt: record.expires_at,
  });
}

// Moves a server expiry onto the browser clock via the HTTP Date header, so a
// skewed client clock neither overstates the remaining life nor trips the
// pre-Insert expiry guard early.
export function browserClockExpiry(expiresAt: string, dateHeader: string | null): string {
  if (typeof dateHeader !== "string" || dateHeader.trim() === "") return expiresAt;
  const serverNowMs = Date.parse(dateHeader);
  const serverExpiryMs = Date.parse(expiresAt);
  if (!Number.isFinite(serverNowMs) || !Number.isFinite(serverExpiryMs)) return expiresAt;
  return new Date(Date.now() + Math.max(0, serverExpiryMs - serverNowMs)).toISOString();
}

// One mutation with the current CSRF token and exactly one refresh-and-retry
// on 403. Transport failures propagate untranslated.
async function sendWithCSRF(
  send: (token: string) => Promise<ImageStagingResponse>,
  signal: AbortSignal,
  csrf: CSRFSource,
): Promise<ImageStagingResponse> {
  let refreshed = false;
  let token: string;
  try {
    token = csrf.token();
  } catch {
    refreshed = true;
    token = await csrf.refresh(signal);
  }
  const response = await send(token);
  if (response.status !== 403 || refreshed) return response;
  return send(await csrf.refresh(signal));
}

// The staged-file record from a success response, or undefined when its
// headers or shape are not what the server sends.
async function readStagedResponse(
  response: ImageStagingResponse,
  parse: (value: unknown) => ComposerStagedImage,
): Promise<ComposerStagedImage | undefined> {
  if (response.headers.get("Cache-Control") !== "no-store"
    || response.headers.get("Content-Type")?.split(";", 1)[0]?.trim() !== "application/json") {
    return undefined;
  }
  try {
    const staged = parse(await response.json());
    return Object.freeze({ ...staged, expiresAt: browserClockExpiry(staged.expiresAt, response.headers.get("Date")) });
  } catch {
    return undefined;
  }
}

async function postStagedPayload(
  url: string,
  contentType: string,
  file: File,
  signal: AbortSignal,
  fetcher: ImageStagingFetch,
  csrf: CSRFSource,
  parse: (value: unknown) => ComposerStagedImage,
): Promise<ComposerStagedImage> {
  let response: ImageStagingResponse;
  try {
    response = await sendWithCSRF((token) => fetcher(
      url,
      {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        signal,
        headers: { "Content-Type": contentType, "X-Persea-CSRF": token },
        // The raw bytes and nothing else: no multipart wrapper, no filename.
        body: file,
      },
    ), signal, csrf);
  } catch (error) {
    // A removal-driven abort propagates untranslated so the caller can tell
    // it apart from a failure worth a chip.
    if (signal.aborted) throw error;
    throw new ImageStagingError("network");
  }
  if (response.status !== 201) {
    throw new ImageStagingError(refusalKind(response.status), response.status === 413 ? parseMaxUploadBytes(response) : undefined);
  }
  const staged = await readStagedResponse(response, parse);
  if (!staged) throw new ImageStagingError("network");
  return staged;
}

export async function stageSessionImage(
  realm: string,
  file: File,
  signal: AbortSignal,
  fetcher: ImageStagingFetch = boundedTransfer,
  csrf: CSRFSource = defaultCSRF,
): Promise<ComposerStagedImage> {
  return postStagedPayload(
    `/api/session-images?realm=${encodeURIComponent(realm)}`,
    file.type,
    file,
    signal,
    fetcher,
    csrf,
    parseStagedImageResponse,
  );
}

export async function stageSessionFile(
  realm: string,
  file: File,
  signal: AbortSignal,
  fetcher: ImageStagingFetch = boundedTransfer,
  csrf: CSRFSource = defaultCSRF,
): Promise<ComposerStagedImage> {
  const ext = extractStagedFileExtension(file.name, file.type);
  const query = ext
    ? `realm=${encodeURIComponent(realm)}&ext=${encodeURIComponent(ext)}`
    : `realm=${encodeURIComponent(realm)}`;
  return postStagedPayload(
    `/api/session-files?${query}`,
    "application/octet-stream",
    file,
    signal,
    fetcher,
    csrf,
    parseStagedFileResponse,
  );
}

export async function stageSessionAttachment(
  realm: string,
  file: File,
  signal: AbortSignal,
  fetcher: ImageStagingFetch = boundedTransfer,
  csrf: CSRFSource = defaultCSRF,
): Promise<ComposerStagedImage> {
  if (ALLOWED_IMAGE_TYPES.includes(file.type) && file.size > 0 && file.size <= IMAGE_ROUTE_MAX_BYTES) {
    return stageSessionImage(realm, file, signal, fetcher, csrf);
  }
  return stageSessionFile(realm, file, signal, fetcher, csrf);
}

// Why a save was refused. Closed, like ImageStagingFailureKind: the server's
// message is never shown.
export type StagedTextSaveFailure =
  | "conflict"
  | "expired"
  | "too_large"
  | "not_text"
  | "busy"
  | "capacity"
  | "unavailable"
  | "network";

export class StagedTextSaveError extends Error {
  constructor(readonly kind: StagedTextSaveFailure) {
    super(kind);
    this.name = "StagedTextSaveError";
  }
}

async function stagedTextFailure(response: ImageStagingResponse): Promise<StagedTextSaveFailure> {
  switch (response.status) {
    case 412: return "conflict";
    case 413: return "too_large";
    case 415: return "not_text";
    case 429: return "busy";
    case 507: return "capacity";
    case 404: {
      // 404 also means "no file browser for this realm"; only not_found says
      // that the attachment itself is gone.
      const body = await response.json().catch(() => undefined) as Readonly<{ code?: unknown }> | null | undefined;
      return body?.code === "not_found" ? "expired" : "unavailable";
    }
    default: return "unavailable";
  }
}

/** Reads what a staged text attachment holds now. Fails like a save does. */
export async function readStagedText(
  realm: string,
  path: string,
  signal?: AbortSignal,
  fetcher: ImageStagingFetch = boundedTransfer,
): Promise<Uint8Array> {
  let response: Response;
  try {
    response = await fetcher(`/api/files/raw?${new URLSearchParams({ realm, path })}`, {
      method: "GET", cache: "no-store", credentials: "same-origin", ...(signal ? { signal } : {}),
    }) as Response;
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new StagedTextSaveError("network");
  }
  if (!response.ok) throw new StagedTextSaveError(await stagedTextFailure(response));
  if (response.headers.get("X-Persea-File-Truncated") === "true") throw new StagedTextSaveError("unavailable");
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * Replaces the text of a staged attachment. `baseSHA256` is the hash of the
 * bytes the editor started from: the server refuses the save if the file holds
 * anything else by now, except the very text being saved, so repeating a save
 * whose answer was lost succeeds.
 */
export async function saveStagedText(
  realm: string,
  path: string,
  baseSHA256: string,
  content: Uint8Array,
  signal: AbortSignal,
  fetcher: ImageStagingFetch = boundedTransfer,
  csrf: CSRFSource = defaultCSRF,
): Promise<ComposerStagedImage> {
  let response: ImageStagingResponse;
  try {
    response = await sendWithCSRF((token) => fetcher(
      `/api/session-files?realm=${encodeURIComponent(realm)}&path=${encodeURIComponent(path)}`,
      {
        method: "PUT",
        cache: "no-store",
        credentials: "same-origin",
        signal,
        headers: {
          "Content-Type": "application/octet-stream",
          "If-Match": `"${baseSHA256}"`,
          "X-Persea-CSRF": token,
        },
        body: content as BufferSource,
      },
    ), signal, csrf);
  } catch (error) {
    if (signal.aborted) throw error;
    throw new StagedTextSaveError("network");
  }
  if (response.status !== 200) throw new StagedTextSaveError(await stagedTextFailure(response));
  const staged = await readStagedResponse(response, parseStagedFileResponse);
  if (!staged || staged.path !== path || staged.bytes !== content.byteLength) throw new StagedTextSaveError("network");
  return staged;
}
