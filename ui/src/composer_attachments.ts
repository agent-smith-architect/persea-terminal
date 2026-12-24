import type { ComposerSegment } from "./composer";
import type { StagedTextFollower } from "./staged_text_follower";

// Pure attachment-domain logic for the composer's image staging: the
// attachment model, clipboard triage, serialization inputs, and the closed
// operator copy. No DOM and no transport live here, so every rule the design
// packet names is unit-testable under plain node.

export type ComposerStagedImage = Readonly<{
  id: string;
  path: string;
  bytes: number;
  mediaType: string;
  expiresAt: string;
}>;

// The closed refusal vocabulary the upload client maps HTTP status onto. The
// server's message body is never echoed into the page; these kinds are the
// entire surface the UI renders from.
export type ImageStagingFailureKind =
  | "too_large"
  | "unsupported_type"
  | "rate_limited"
  | "capacity"
  | "unavailable"
  | "network";

export class ImageStagingError extends Error {
  constructor(
    readonly kind: ImageStagingFailureKind,
    readonly maxBytes?: number,
  ) {
    super(kind);
    this.name = "ImageStagingError";
  }
}

export type ComposerAttachmentStatus = "uploading" | "staged" | "failed";

export type ComposerAttachment = {
  readonly localId: string;
  // Held for Retry; released with the attachment. A clipboard item whose
  // File was not obtainable still renders a visible failed chip without one.
  // Saving an edit of the staged text replaces both, so Retry never uploads
  // the text as it was before the edit.
  file: File | undefined;
  bytes: number;
  // Display only, derived in the browser, never transmitted.
  readonly label: string;
  status: ComposerAttachmentStatus;
  path?: string;
  serverId?: string;
  expiresAt?: string;
  error?: string;
  abort?: AbortController;
  // Follows the edits of the staged file, and news of earlier ones after it
  // has expired. A new upload gets a new one.
  follower?: StagedTextFollower;
};

// The four image types that route through POST /api/session-images (with
// server-side magic-byte and dimension validation, producing img-<id>.<ext>).
// All other file and document types route through POST /api/session-files.
export const ALLOWED_IMAGE_TYPES: readonly string[] = Object.freeze([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);
export const IMAGE_ACCEPT_ATTRIBUTE = ALLOWED_IMAGE_TYPES.join(",");

const STAGED_FILE_SINGLE_EXT = /^\.[a-z0-9]{1,12}$/;
const STAGED_FILE_TAR_EXT = /\.tar\.(gz|bz2|xz|zst|lz4)$/;
const MIME_EXTENSION_FALLBACK: Readonly<Record<string, string>> = Object.freeze({
  "application/pdf": ".pdf",
  "application/json": ".json",
  "application/zip": ".zip",
  "application/gzip": ".gz",
  "application/xml": ".xml",
  "application/rtf": ".rtf",
  "application/msword": ".doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.ms-excel": ".xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  "application/vnd.ms-powerpoint": ".ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
  "text/plain": ".txt",
  "text/markdown": ".md",
  "text/csv": ".csv",
  "text/html": ".html",
  "text/css": ".css",
  "text/javascript": ".js",
  "text/xml": ".xml",
  "text/yaml": ".yaml",
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/heic": ".heic",
  "image/heif": ".heif",
  "image/svg+xml": ".svg",
  "image/avif": ".avif",
  "image/tiff": ".tiff",
  "image/bmp": ".bmp",
  "audio/mpeg": ".mp3",
  "audio/wav": ".wav",
  "audio/mp4": ".m4a",
  "video/mp4": ".mp4",
  "video/quicktime": ".mov",
  "video/webm": ".webm",
});

// Derives a strictly safe lowercase ASCII extension (e.g. ".pdf", ".docx",
// ".tar.gz", or "" for extensionless files) without ever transmitting the
// client's filename. Matches proto.ValidStagedFileExtension on the server.
export function extractStagedFileExtension(name: string | undefined, mimeType?: string): string {
  const trimmed = (name ?? "").trim();
  if (trimmed !== "") {
    const base = trimmed.slice(Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1).toLowerCase();
    // Dotfiles (e.g. ".env", ".env.local", ".gitignore") stay extensionless so
    // no part of a hidden filename leaves the browser.
    if (base.startsWith(".")) return "";
    const tarMatch = STAGED_FILE_TAR_EXT.exec(base);
    if (tarMatch && base.length > tarMatch[0].length) return tarMatch[0];
    const dot = base.lastIndexOf(".");
    if (dot > 0) {
      const candidate = base.slice(dot);
      if (STAGED_FILE_SINGLE_EXT.test(candidate)) return candidate;
    }
    return "";
  }
  const cleanMime = (mimeType ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return MIME_EXTENSION_FALLBACK[cleanMime] ?? "";
}

// A UX bound, not a security bound (the server owns those): a paste of more
// paths than this is not a usable prompt.
export const MAX_COMPOSER_ATTACHMENTS = 8;
export const ATTACHMENT_LIMIT_REASON = "8 files is the limit for one insertion";

// A pasted file whose File handle could not be read from the clipboard becomes
// a visible refusal rather than a silent drop.
export const PASTED_IMAGE_REFUSAL_COPY =
  "Could not read that pasted file — try Attach";

export function imageStagingFailureCopy(kind: ImageStagingFailureKind, maxBytes?: number): string {
  switch (kind) {
    case "too_large":
      if (typeof maxBytes === "number" && Number.isFinite(maxBytes) && maxBytes >= 1024 * 1024) {
        return `File is larger than the ${Math.round(maxBytes / (1024 * 1024))} MB limit`;
      }
      return "File is larger than the upload limit";
    case "unsupported_type": return "Unsupported file type";
    case "rate_limited": return "Too many uploads at once — try again";
    case "capacity": return "The server's file staging space is full";
    case "unavailable": return "File staging is unavailable";
    case "network": return "Upload failed — Retry";
  }
}

// Compact remaining-TTL label for staged attachments inserted into a terminal
// prompt (e.g. "~6h", "~45m", "under 1m"), using the earliest expiry in the
// batch so coding agents know the staged path is temporary and should be copied
// if they need it permanently.
export function formatStagedAttachmentTTL(
  expiresAtList: readonly (string | undefined)[],
  nowMs = Date.now(),
): string | undefined {
  let minExpiryMs = Number.POSITIVE_INFINITY;
  for (const value of expiresAtList) {
    if (typeof value !== "string" || value.trim() === "") continue;
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed < minExpiryMs) {
      minExpiryMs = parsed;
    }
  }
  if (!Number.isFinite(minExpiryMs)) return undefined;
  const remainingMs = minExpiryMs - nowMs;
  if (remainingMs < 60_000) return "under 1m";
  if (remainingMs < 55 * 60_000) return `~${Math.max(1, Math.round(remainingMs / 60_000))}m`;
  return `~${Math.max(1, Math.round(remainingMs / 3_600_000))}h`;
}

// segments derivation: only STAGED attachments become artifact segments, so a
// failed or uploading chip structurally cannot contribute to a paste.
export function stagedArtifactSegments(attachments: readonly ComposerAttachment[]): ComposerSegment[] {
  return attachments
    .filter((attachment) => attachment.status === "staged" && typeof attachment.path === "string")
    .map((attachment) => Object.freeze({
      kind: "artifact" as const,
      id: attachment.localId,
      label: attachment.label,
      ...(attachment.expiresAt === undefined ? {} : { expiresAt: attachment.expiresAt }),
      resolve: () => attachment.path ?? "",
    }));
}

export function uploadingCount(attachments: readonly ComposerAttachment[]): number {
  return attachments.filter((attachment) => attachment.status === "uploading").length;
}

export function stagedCount(attachments: readonly ComposerAttachment[]): number {
  return attachments.filter((attachment) => attachment.status === "staged").length;
}

export function failedCount(attachments: readonly ComposerAttachment[]): number {
  return attachments.filter((attachment) => attachment.status === "failed").length;
}

// Retry must not bring back an older text than the last one saved.
export function canRetryAttachment({ file, follower }: ComposerAttachment): boolean {
  return file !== undefined && follower?.isCertain !== false;
}

// Insert is disabled while any upload is in flight, with a persistent reason
// exposed before the press, never after.
export function attachmentUploadBlockReason(attachments: readonly ComposerAttachment[]): string | undefined {
  const uploading = uploadingCount(attachments);
  if (uploading === 0) return undefined;
  return `Waiting for ${uploading.toLocaleString()} file upload${uploading === 1 ? "" : "s"}`;
}

// The aggregate failure line that joins the footer status chain when any chip
// failed; the chip itself carries the per-file reason.
export function attachmentFailureStatus(attachments: readonly ComposerAttachment[]): string {
  const failed = failedCount(attachments);
  if (failed === 0) return "";
  return `${failed.toLocaleString()} of ${attachments.length.toLocaleString()} file${attachments.length === 1 ? "" : "s"} failed to upload`;
}

// Display-only name from File.name, without any folders in front; a clipboard
// file with no name reads "pasted file". Never transmitted anywhere.
export function attachmentFileName(name: string | undefined): string {
  const trimmed = (name ?? "").trim();
  return trimmed.slice(Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1).trim() || "pasted file";
}

// The same name for a chip, truncated to 32 graphemes with a middle ellipsis.
export function attachmentDisplayLabel(name: string | undefined): string {
  const full = attachmentFileName(name);
  const graphemes = splitGraphemes(full);
  if (graphemes.length <= 32) return full;
  return `${graphemes.slice(0, 15).join("")}…${graphemes.slice(-16).join("")}`;
}

function splitGraphemes(value: string): string[] {
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    return Array.from(new Intl.Segmenter().segment(value), (segment) => segment.segment);
  }
  return Array.from(value);
}

export function attachmentSizeLabel(bytes: number): string {
  if (bytes === 0) return "0 B";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.ceil(bytes / 1024)).toLocaleString()} KB`;
}

export type ClipboardImageTriage = Readonly<{
  // Whether at least one file item was present, which is the ONLY condition
  // under which the paste event is captured: a plain text paste must proceed
  // natively.
  captured: boolean;
  allowed: readonly File[];
  refused: ReadonlyArray<File | undefined>;
}>;

type ClipboardItemLike = Readonly<{ kind: string; type: string; getAsFile(): File | null }>;

// Captures the paste event when at least one clipboard file item is present
// (images, documents, archives, etc.), while leaving plain-text pastes native.
// Mixed clipboards keep both halves: capture never discards text/plain.
export function triageClipboardItems(items: readonly ClipboardItemLike[]): ClipboardImageTriage {
  const allowed: File[] = [];
  const refused: Array<File | undefined> = [];
  for (const item of items) {
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (file) allowed.push(file);
    else refused.push(undefined);
  }
  return Object.freeze({
    captured: allowed.length > 0 || refused.length > 0,
    allowed: Object.freeze(allowed),
    refused: Object.freeze(refused),
  });
}
