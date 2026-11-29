import {
  ALLOWED_IMAGE_TYPES,
  ImageStagingError,
  extractStagedFileExtension,
  type ComposerStagedImage,
  type ImageStagingFailureKind,
} from "./composer_attachments";
import { boundedTransfer } from "./bounded_fetch";
import { csrfToken, refreshCSRFToken } from "./csrf_refresh";

// Browser client for POST /api/session-images and POST /api/session-files.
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

async function postStagedPayload(
  url: string,
  contentType: string,
  file: File,
  signal: AbortSignal,
  fetcher: ImageStagingFetch,
  csrf: CSRFSource,
  parse: (value: unknown) => ComposerStagedImage,
): Promise<ComposerStagedImage> {
  const post = (token: string): Promise<ImageStagingResponse> => fetcher(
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
  );
  let response: ImageStagingResponse;
  try {
    let refreshed = false;
    let token: string;
    try {
      token = csrf.token();
    } catch {
      refreshed = true;
      token = await csrf.refresh(signal);
    }
    response = await post(token);
    if (response.status === 403 && !refreshed) {
      response = await post(await csrf.refresh(signal));
    }
  } catch (error) {
    // A removal-driven abort propagates untranslated so the caller can tell
    // it apart from a failure worth a chip.
    if (signal.aborted) throw error;
    throw new ImageStagingError("network");
  }
  if (response.status !== 201) {
    throw new ImageStagingError(refusalKind(response.status), response.status === 413 ? parseMaxUploadBytes(response) : undefined);
  }
  if (response.headers.get("Cache-Control") !== "no-store"
    || response.headers.get("Content-Type")?.split(";", 1)[0]?.trim() !== "application/json") {
    throw new ImageStagingError("network");
  }
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    throw new ImageStagingError("network");
  }
  const staged = parse(parsed);
  // Anchor server-relative remaining TTL onto the browser clock via the HTTP
  // Date header when present so a skewed client clock neither overstates the
  // TTL nor trips the pre-Insert expiry guard early.
  const dateHeader = response.headers.get("Date");
  if (typeof dateHeader === "string" && dateHeader.trim() !== "") {
    const serverNowMs = Date.parse(dateHeader);
    const serverExpiryMs = Date.parse(staged.expiresAt);
    if (Number.isFinite(serverNowMs) && Number.isFinite(serverExpiryMs)) {
      const remainingMs = Math.max(0, serverExpiryMs - serverNowMs);
      return Object.freeze({
        ...staged,
        expiresAt: new Date(Date.now() + remainingMs).toISOString(),
      });
    }
  }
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
