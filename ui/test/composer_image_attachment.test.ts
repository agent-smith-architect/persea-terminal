import { normalizeComposedText, serializeComposerSegments, type ComposerSegment } from "../src/composer";
import {
  ATTACHMENT_LIMIT_REASON,
  IMAGE_ACCEPT_ATTRIBUTE,
  ImageStagingError,
  MAX_COMPOSER_ATTACHMENTS,
  attachmentDisplayLabel,
  attachmentFailureStatus,
  attachmentSizeLabel,
  attachmentUploadBlockReason,
  canRetryAttachment,
  extractStagedFileExtension,
  formatStagedAttachmentTTL,
  imageStagingFailureCopy,
  stagedArtifactSegments,
  triageClipboardItems,
  type ComposerAttachment,
} from "../src/composer_attachments";
import {
  parseStagedFileResponse,
  parseStagedImageResponse,
  stageSessionAttachment,
  stageSessionFile,
  stageSessionImage,
  type ImageStagingResponse,
} from "../src/image_staging_client";

const assert = {
  equal(actual: unknown, expected: unknown, message = "values differ"): void {
    if (actual !== expected) throw new Error(`${message}: ${JSON.stringify(actual)} !== ${JSON.stringify(expected)}`);
  },
  ok(value: unknown, message: string): void {
    if (!value) throw new Error(message);
  },
  throws(fn: () => unknown, message: string): void {
    try {
      fn();
    } catch {
      return;
    }
    throw new Error(message);
  },
};

const STAGED_PATH = `/var/lib/persea-terminal-staging/desk-a7/img-${"a".repeat(32)}.png`;
const artifact = (path: string, id = "art", expiresAt?: string): ComposerSegment =>
  Object.freeze({
    kind: "artifact" as const,
    id,
    label: id,
    ...(expiresAt === undefined ? {} : { expiresAt }),
    resolve: () => path,
  });
const text = (value: string): ComposerSegment => Object.freeze({ kind: "text" as const, value });

// --- serialize(): the image serialization contract -----------------------------------

// Text-only serialization is the normalized text; artifacts-only has no
// leading space; text + artifacts joins each unit with exactly one space.
assert.equal(serializeComposerSegments([text("plain draft")]), "plain draft", "text-only serialization drifted");
assert.equal(serializeComposerSegments([artifact("/a.png"), artifact("/b.png")]), "/a.png /b.png", "artifacts-only grew a leading space");
assert.equal(
  serializeComposerSegments([text("review this"), artifact("/a.png"), artifact("/b.png")]),
  "review this /a.png /b.png",
  "text+artifacts spacing drifted",
);
// The trailing-newline hazard: normalization PRECEDES
// concatenation, so a dictation draft ending in newlines can never bury one
// mid-payload where xterm's \n-to-\r rewrite would submit the prompt.
const hazardous = serializeComposerSegments([text("look at this\n\n"), artifact("/path/a.png")]);
assert.equal(hazardous, "look at this /path/a.png", "trailing newlines were buried mid-payload");
assert.ok(!/[\r\n]/.test(hazardous), "serialized draft with images carries a newline");
// A trailing space on the text joins with exactly one space, never two.
assert.equal(serializeComposerSegments([text("before "), artifact("/staged/path")]), "before /staged/path", "trailing-space text double-spaced the join");
// Compact TTL hint: when staged attachments carry expiresAt, serialization
// appends `[temp, ~<ttl> TTL]` after a space using the earliest remaining
// expiry so agents know the file is temporary without breaking path splitting.
const FIXED_NOW = Date.parse("2026-11-29T10:00:00Z");
const plusMs = (ms: number): string => new Date(FIXED_NOW + ms).toISOString();
assert.equal(formatStagedAttachmentTTL([undefined], FIXED_NOW), undefined, "missing expiresAt produced a TTL");
assert.equal(formatStagedAttachmentTTL([plusMs(6 * 3_600_000)], FIXED_NOW), "~6h", "6h TTL drifted");
assert.equal(formatStagedAttachmentTTL([plusMs(6 * 3_600_000 + 25_000)], FIXED_NOW), "~6h", "small clock skew over-reported 7h");
assert.equal(formatStagedAttachmentTTL([plusMs(55 * 60_000)], FIXED_NOW), "~1h", "55m threshold did not round to ~1h");
assert.equal(formatStagedAttachmentTTL([plusMs(42 * 60_000)], FIXED_NOW), "~42m", "minute-range TTL drifted");
assert.equal(formatStagedAttachmentTTL([plusMs(30_000)], FIXED_NOW), "under 1m", "sub-minute TTL drifted");
assert.equal(
  serializeComposerSegments([artifact("/a.pdf", "a", plusMs(30_000))], FIXED_NOW),
  "/a.pdf [temp, under 1m TTL]",
  "sub-minute TTL must stay shell-inert without < redirection",
);
assert.equal(
  formatStagedAttachmentTTL([plusMs(6 * 3_600_000), plusMs(2 * 3_600_000)], FIXED_NOW),
  "~2h",
  "multi-attachment TTL did not choose the earliest expiry",
);
assert.equal(
  serializeComposerSegments([artifact("/a.pdf", "a", plusMs(6 * 3_600_000))], FIXED_NOW),
  "/a.pdf [temp, ~6h TTL]",
  "artifact-only TTL serialization drifted",
);
assert.equal(
  serializeComposerSegments(
    [text("review this\n\n"), artifact("/a.png", "a", plusMs(6 * 3_600_000)), artifact("/b.pdf", "b", plusMs(45 * 60_000))],
    FIXED_NOW,
  ),
  "review this /a.png /b.pdf [temp, ~45m TTL]",
  "text+multi-artifact TTL serialization drifted",
);
// The output is a fixed point of normalizeComposedText, so send()'s own
// normalization pass is a no-op rather than a second transformation.
for (const segments of [
  [text("a\nb\n\n"), artifact("/a.png", "a", plusMs(6 * 3_600_000))],
  [text(""), artifact("/a.png", "a", plusMs(45 * 60_000))],
  [text("plain\n")],
]) {
  const serialized = serializeComposerSegments(segments, FIXED_NOW);
  assert.equal(normalizeComposedText(serialized), serialized, "serialization is not a normalize fixed point");
}

// --- derived segments: only staged attachments contribute -------------------

const attachmentFixture = (status: ComposerAttachment["status"], path?: string, expiresAt?: string): ComposerAttachment => ({
  localId: `local-${status}-${path ?? "none"}`,
  file: undefined,
  label: "screenshot.png",
  bytes: 1024,
  status,
  ...(path === undefined ? {} : { path }),
  ...(expiresAt === undefined ? {} : { expiresAt }),
});
const derived = stagedArtifactSegments([
  attachmentFixture("uploading"),
  attachmentFixture("staged", "/a.png", plusMs(6 * 3_600_000)),
  attachmentFixture("failed"),
  attachmentFixture("staged", "/b.png", plusMs(3 * 3_600_000)),
]);
assert.equal(derived.length, 2, "non-staged attachments leaked into segments");
assert.equal(derived.map((segment) => segment.kind === "artifact" ? segment.resolve() : "?").join(" "), "/a.png /b.png", "staged paths or their order drifted");
assert.equal(
  serializeComposerSegments(derived, FIXED_NOW),
  "/a.png /b.png [temp, ~3h TTL]",
  "stagedArtifactSegments did not propagate expiresAt to serialization",
);

// --- Insert gating and aggregate failure copy -------------------------------

assert.equal(attachmentUploadBlockReason([]), undefined, "empty list blocks Insert");
assert.equal(attachmentUploadBlockReason([attachmentFixture("staged", "/a.png")]), undefined, "staged attachment blocks Insert");
assert.equal(attachmentUploadBlockReason([attachmentFixture("uploading")]), "Waiting for 1 file upload", "single-upload reason drifted");
assert.equal(
  attachmentUploadBlockReason([attachmentFixture("uploading"), attachmentFixture("uploading")]),
  "Waiting for 2 file uploads",
  "plural upload reason drifted",
);
assert.equal(canRetryAttachment({ ...attachmentFixture("failed"), file: new File(["x"], "x.txt") }), true, "a failed upload cannot be tried again");
assert.equal(canRetryAttachment(attachmentFixture("failed")), false, "Retry is offered with nothing to upload");
assert.equal(attachmentFailureStatus([attachmentFixture("staged", "/a.png")]), "", "failure aggregate appears without failures");
assert.equal(
  attachmentFailureStatus([attachmentFixture("failed"), attachmentFixture("staged", "/a.png"), attachmentFixture("staged", "/b.png")]),
  "1 of 3 files failed to upload",
  "failure aggregate copy drifted",
);
assert.equal(MAX_COMPOSER_ATTACHMENTS, 8, "chip cap drifted");
assert.equal(ATTACHMENT_LIMIT_REASON, "8 files is the limit for one insertion", "cap reason drifted");

// --- labels, sizes, extensions ----------------------------------------------

assert.equal(attachmentDisplayLabel(undefined), "pasted file", "unnamed clipboard file label drifted");
assert.equal(attachmentDisplayLabel("shot.png"), "shot.png", "short label was rewritten");
const longLabel = attachmentDisplayLabel("a-very-long-screenshot-file-name-from-the-camera-roll.png");
assert.ok(longLabel.includes("…") && longLabel.length <= 33, `long label was not middle-truncated: ${longLabel}`);
assert.equal(attachmentSizeLabel(0), "0 B", "0-byte size label drifted");
assert.equal(attachmentSizeLabel(421_337), "412 KB", "KB size label drifted");
assert.equal(attachmentSizeLabel(2 * 1024 * 1024), "2.0 MB", "MB size label drifted");
assert.equal(IMAGE_ACCEPT_ATTRIBUTE, "image/png,image/jpeg,image/gif,image/webp", "image allow-list drifted");

assert.equal(extractStagedFileExtension("report.PDF"), ".pdf", "PDF extension not lowercased");
assert.equal(extractStagedFileExtension("Q3_budget.xlsx"), ".xlsx", "xlsx extension drifted");
assert.equal(extractStagedFileExtension("backup.TAR.GZ"), ".tar.gz", "compound tar.gz extension drifted");
assert.equal(extractStagedFileExtension("dir/sub/notes.md"), ".md", "path prefix leaked into extension");
assert.equal(extractStagedFileExtension("Makefile"), "", "extensionless file gained an extension");
assert.equal(extractStagedFileExtension(".env"), "", "dotfile leaked its complete filename as extension");
assert.equal(extractStagedFileExtension(".tar.gz"), "", "bare .tar.gz dotfile leaked its filename");
assert.equal(extractStagedFileExtension("app.env"), ".env", "stemmed .env extension drifted");
assert.equal(extractStagedFileExtension("bad.ex$t"), "", "unsafe extension survived");
assert.equal(extractStagedFileExtension(undefined, "application/pdf"), ".pdf", "unnamed MIME fallback drifted");
assert.equal(extractStagedFileExtension(undefined, "application/octet-stream"), "", "unknown MIME fallback should be empty");

// --- clipboard triage: any file item captures -------------------------------

const item = (kind: string, type: string, file: File | null) => ({ kind, type, getAsFile: () => file });
const fakeFile = (type: string, name = "clip.bin", size = 8): File => ({ type, name, size } as unknown as File);
assert.equal(triageClipboardItems([]).captured, false, "empty clipboard was captured");
assert.equal(triageClipboardItems([item("string", "text/plain", null)]).captured, false, "text-only clipboard was captured");
const allowedTriage = triageClipboardItems([item("string", "text/plain", null), item("file", "image/png", fakeFile("image/png"))]);
assert.ok(allowedTriage.captured && allowedTriage.allowed.length === 1 && allowedTriage.refused.length === 0, "mixed clipboard triage drifted");
const docTriage = triageClipboardItems([item("file", "application/pdf", fakeFile("application/pdf", "contract.pdf"))]);
assert.ok(docTriage.captured && docTriage.allowed.length === 1 && docTriage.refused.length === 0, "PDF clipboard file was not allowed");
const heicTriage = triageClipboardItems([item("file", "image/heic", fakeFile("image/heic", "IMG_1.heic"))]);
assert.ok(heicTriage.captured && heicTriage.allowed.length === 1 && heicTriage.refused.length === 0, "HEIC clipboard file should now stage via session-files");
const unreadableTriage = triageClipboardItems([item("file", "application/pdf", null)]);
assert.ok(unreadableTriage.captured && unreadableTriage.allowed.length === 0 && unreadableTriage.refused.length === 1, "unreadable clipboard file was silently dropped");

// --- failure copy is a closed set -------------------------------------------

assert.equal(imageStagingFailureCopy("too_large"), "File is larger than the upload limit", "413 fallback copy drifted");
assert.equal(imageStagingFailureCopy("too_large", 32 * 1024 * 1024), "File is larger than the 32 MB limit", "413 dynamic copy drifted");
assert.equal(imageStagingFailureCopy("unsupported_type"), "Unsupported file type", "415 copy drifted");
assert.equal(imageStagingFailureCopy("rate_limited"), "Too many uploads at once — try again", "429 copy drifted");
assert.equal(imageStagingFailureCopy("capacity"), "The server's file staging space is full", "507 copy drifted");
assert.equal(imageStagingFailureCopy("unavailable"), "File staging is unavailable", "503 copy drifted");
assert.equal(imageStagingFailureCopy("network"), "Upload failed — Retry", "network copy drifted");

// --- staged-image response shape --------------------------------------------

const validResponseBody = Object.freeze({
  id: "a".repeat(32),
  path: STAGED_PATH,
  bytes: 421_337,
  media_type: "image/png",
  expires_at: "2026-08-20T18:00:00.000000001Z",
});
const parsed = parseStagedImageResponse({ ...validResponseBody });
assert.equal(parsed.path, STAGED_PATH, "valid response path drifted");
assert.equal(parsed.mediaType, "image/png", "valid response media type drifted");
for (const [key, mutated] of Object.entries({
  id: "not-hex",
  path: "/etc/passwd",
  bytes: -1,
  media_type: "image/heic",
  expires_at: "",
})) {
  assert.throws(() => parseStagedImageResponse({ ...validResponseBody, [key]: mutated }), `parser accepted mutated ${key}`);
}
assert.throws(() => parseStagedImageResponse({ ...validResponseBody, filename: "x.png" }), "parser accepted an extra field");
assert.throws(() => parseStagedImageResponse({ ...validResponseBody, path: "/var/lib/persea-terminal-staging/desk-a7/../escape.png" }), "parser accepted a traversal path");

// The staging root is host-configurable (manifest front.staging_root): a
// non-default root with the same structural shape parses — the front door
// remains the confinement authority — while relative, dot-segment, empty-
// segment, unsafe-charset, and unbounded shapes never do.
const overriddenRootPath = `/srv/persea-staging/desk-a7/img-${"a".repeat(32)}.png`;
assert.equal(
  parseStagedImageResponse({ ...validResponseBody, path: overriddenRootPath }).path,
  overriddenRootPath,
  "an overridden staging root was refused",
);
for (const hostile of [
  `img-${"a".repeat(32)}.png`,
  `/desk-a7/./img-${"a".repeat(32)}.png`,
  `//desk-a7/img-${"a".repeat(32)}.png`,
  `/has space/desk-a7/img-${"a".repeat(32)}.png`,
  `/srv/persea-staging/desk-a7/img-${"a".repeat(32)}.png\n`,
  `/${"a/".repeat(300)}img-${"a".repeat(32)}.png`,
]) {
  assert.throws(() => parseStagedImageResponse({ ...validResponseBody, path: hostile }), `parser accepted hostile path ${JSON.stringify(hostile)}`);
}

// --- upload client contract ---------------------------------------------------

type RecordedRequest = { input: string; init: RequestInit };
function respond(status: number, headers: Record<string, string>, body: unknown): ImageStagingResponse {
  return {
    status,
    headers: { get: (name: string) => headers[name] ?? null },
    json: async () => body,
  };
}
const goodHeaders = { "Cache-Control": "no-store", "Content-Type": "application/json" };
function client(responses: ImageStagingResponse[]): { requests: RecordedRequest[]; refreshes: number; csrf: { token(): string; refresh(signal: AbortSignal): Promise<string> }; fetcher: (input: string, init: RequestInit) => Promise<ImageStagingResponse> } {
  const requests: RecordedRequest[] = [];
  const state = {
    requests,
    refreshes: 0,
    csrf: {
      token: () => "token-original",
      refresh: async () => {
        state.refreshes += 1;
        return "token-refreshed";
      },
    },
    fetcher: async (input: string, init: RequestInit) => {
      requests.push({ input, init });
      const next = responses.shift();
      if (!next) throw new Error("unexpected request");
      return next;
    },
  };
  return state;
}
const uploadFile = fakeFile("image/png", "IMG_4821.png");

async function main(): Promise<void> {
  // Success: raw body is the File itself — no multipart, no filename field —
  // and the realm travels only as the query parameter.
  {
    const c = client([respond(201, goodHeaders, { ...validResponseBody })]);
    const staged = await stageSessionImage("desk-a7", uploadFile, new AbortController().signal, c.fetcher, c.csrf);
    assert.equal(staged.path, STAGED_PATH, "upload did not yield the staged path");
    assert.equal(c.requests.length, 1, "success needed more than one request");
    assert.equal(c.requests[0].input, "/api/session-images?realm=desk-a7", "upload URL drifted");
    assert.ok(c.requests[0].init.body === uploadFile, "request body is not the raw File");
    const headers = c.requests[0].init.headers as Record<string, string>;
    assert.equal(headers["Content-Type"], "image/png", "declared media type drifted");
    assert.equal(headers["X-Persea-CSRF"], "token-original", "CSRF token was not attached");
    assert.equal(Object.keys(headers).sort().join(","), "Content-Type,X-Persea-CSRF", "request grew an extra header (filename surface?)");
    assert.equal(c.refreshes, 0, "success path refreshed CSRF");
  }
  // 403 triggers exactly one refresh-and-retry.
  {
    const c = client([respond(403, {}, null), respond(201, goodHeaders, { ...validResponseBody })]);
    await stageSessionImage("desk-a7", uploadFile, new AbortController().signal, c.fetcher, c.csrf);
    assert.equal(c.refreshes, 1, "403 did not refresh exactly once");
    assert.equal(c.requests.length, 2, "403 did not retry exactly once");
    assert.equal((c.requests[1].init.headers as Record<string, string>)["X-Persea-CSRF"], "token-refreshed", "retry reused the stale token");
  }
  // Expired CSRF cookie (token() throws) triggers one pre-POST refresh and succeeds.
  {
    const c = client([respond(201, goodHeaders, { ...validResponseBody })]);
    const expiredCSRF = {
      token: () => { throw new Error("CSRF cookie unavailable"); },
      refresh: c.csrf.refresh,
    };
    const staged = await stageSessionImage("desk-a7", uploadFile, new AbortController().signal, c.fetcher, expiredCSRF);
    assert.equal(staged.path, STAGED_PATH, "expired-cookie upload did not yield the staged path");
    assert.equal(c.refreshes, 1, "expired-cookie upload did not refresh CSRF once");
    assert.equal(c.requests.length, 1, "expired-cookie upload sent an extra request");
    assert.equal((c.requests[0].init.headers as Record<string, string>)["X-Persea-CSRF"], "token-refreshed", "expired-cookie upload did not attach refreshed token");
  }
  // A 403 after an already-refreshed expired cookie does not loop or re-refresh.
  {
    const c = client([respond(403, {}, null)]);
    const expiredCSRF = {
      token: () => { throw new Error("CSRF cookie unavailable"); },
      refresh: c.csrf.refresh,
    };
    const error = await stageSessionImage("desk-a7", uploadFile, new AbortController().signal, c.fetcher, expiredCSRF).then(() => undefined, (e: unknown) => e);
    assert.ok(error instanceof ImageStagingError && error.kind === "unavailable", "post-refresh 403 did not refuse closed");
    assert.equal(c.refreshes, 1, "post-refresh 403 refreshed more than once");
    assert.equal(c.requests.length, 1, "post-refresh 403 retried unexpectedly");
  }
  // A second 403 is a refusal, never a loop.
  {
    const c = client([respond(403, {}, null), respond(403, {}, null)]);
    const error = await stageSessionImage("desk-a7", uploadFile, new AbortController().signal, c.fetcher, c.csrf).then(() => undefined, (e: unknown) => e);
    assert.ok(error instanceof ImageStagingError && error.kind === "unavailable", "double 403 did not refuse closed");
    assert.equal(c.refreshes, 1, "double 403 refreshed more than once");
  }
  // Status mapping is the closed set.
  for (const [status, kind] of [[413, "too_large"], [415, "unsupported_type"], [429, "rate_limited"], [507, "capacity"], [503, "unavailable"], [500, "unavailable"]] as const) {
    const c = client([respond(status, {}, null)]);
    const error = await stageSessionImage("desk-a7", uploadFile, new AbortController().signal, c.fetcher, c.csrf).then(() => undefined, (e: unknown) => e);
    assert.ok(error instanceof ImageStagingError && error.kind === kind, `status ${status} did not map to ${kind}`);
  }
  // Response headers and body shape are validated before the path is trusted.
  for (const bad of [
    respond(201, { "Content-Type": "application/json" }, { ...validResponseBody }),
    respond(201, { "Cache-Control": "no-store", "Content-Type": "text/html" }, { ...validResponseBody }),
    respond(201, goodHeaders, { ...validResponseBody, path: "/tmp/evil.png" }),
    respond(201, goodHeaders, "not-an-object"),
  ]) {
    const c = client([bad]);
    const error = await stageSessionImage("desk-a7", uploadFile, new AbortController().signal, c.fetcher, c.csrf).then(() => undefined, (e: unknown) => e);
    assert.ok(error instanceof ImageStagingError && error.kind === "network", "malformed 201 was trusted");
  }

  // --- general file staging client & response contract ----------------------
  const stagedPdfPath = `/var/lib/persea-terminal-staging/desk-a7/file-${"b".repeat(32)}.pdf`;
  const validPdfResponse = Object.freeze({
    id: "b".repeat(32),
    path: stagedPdfPath,
    bytes: 4096,
    media_type: "application/pdf",
    expires_at: "2026-08-20T18:00:00Z",
  });
  assert.equal(parseStagedFileResponse(validPdfResponse).path, stagedPdfPath, "valid PDF file response rejected");
  assert.equal(
    parseStagedFileResponse({ ...validPdfResponse, path: `/var/lib/persea-terminal-staging/desk-a7/file-${"b".repeat(32)}`, bytes: 0, media_type: "application/octet-stream" }).bytes,
    0,
    "0-byte extensionless file response rejected",
  );
  assert.equal(
    parseStagedFileResponse({ ...validPdfResponse, path: `/var/lib/persea-terminal-staging/desk-a7/file-${"b".repeat(32)}.tar.gz` }).path.endsWith(".tar.gz"),
    true,
    "compound .tar.gz file response rejected",
  );
  for (const hostile of [
    `/var/lib/persea-terminal-staging/desk-a7/img-${"b".repeat(32)}.pdf`,
    `/var/lib/persea-terminal-staging/desk-a7/../file-${"b".repeat(32)}.pdf`,
    `/var/lib/persea-terminal-staging/desk-a7/file-${"b".repeat(32)}.PDF`,
    `/var/lib/persea-terminal-staging/desk-a7/file-${"b".repeat(32)}.pdf;rm`,
  ]) {
    assert.throws(() => parseStagedFileResponse({ ...validPdfResponse, path: hostile }), `file parser accepted hostile path ${hostile}`);
  }
  {
    const pdfFile = fakeFile("application/pdf", "Confidential_Contract.PDF", 4096);
    const c = client([respond(201, goodHeaders, validPdfResponse)]);
    const staged = await stageSessionFile("desk-a7", pdfFile, new AbortController().signal, c.fetcher, c.csrf);
    assert.equal(staged.path, stagedPdfPath, "stageSessionFile path drifted");
    assert.equal(c.requests[0].input, "/api/session-files?realm=desk-a7&ext=.pdf", "file upload URL leaked filename or drifted");
    const headers = c.requests[0].init.headers as Record<string, string>;
    assert.equal(headers["Content-Type"], "application/octet-stream", "file upload Content-Type must be application/octet-stream");
    assert.equal(Object.keys(headers).sort().join(","), "Content-Type,X-Persea-CSRF", "file upload grew an extra header");
  }
  {
    // Dotfiles like ".env" never transmit their name in the query string.
    const dotEnv = fakeFile("text/plain", ".env", 12);
    const c = client([respond(201, goodHeaders, { ...validPdfResponse, path: `/var/lib/persea-terminal-staging/desk-a7/file-${"b".repeat(32)}`, bytes: 12, media_type: "text/plain" })]);
    await stageSessionFile("desk-a7", dotEnv, new AbortController().signal, c.fetcher, c.csrf);
    assert.equal(c.requests[0].input, "/api/session-files?realm=desk-a7", "dotfile name leaked into ext query param");
  }
  {
    // 413 propagates X-Persea-Max-Upload-Bytes into ImageStagingError.maxBytes.
    const bigPdf = fakeFile("application/pdf", "huge.pdf", 40 * 1024 * 1024);
    const c = client([respond(413, { "X-Persea-Max-Upload-Bytes": String(32 * 1024 * 1024) }, null)]);
    const error = await stageSessionFile("desk-a7", bigPdf, new AbortController().signal, c.fetcher, c.csrf).then(() => undefined, (e: unknown) => e);
    assert.ok(error instanceof ImageStagingError && error.kind === "too_large" && error.maxBytes === 32 * 1024 * 1024, "413 maxBytes was not preserved");
  }
  {
    // stageSessionAttachment routes normal images -> /api/session-images and
    // documents / >10 MiB images / 0-byte files -> /api/session-files.
    const c = client([
      respond(201, goodHeaders, { ...validResponseBody }),
      respond(201, goodHeaders, validPdfResponse),
      respond(201, goodHeaders, { ...validPdfResponse, path: `/var/lib/persea-terminal-staging/desk-a7/file-${"b".repeat(32)}.png`, media_type: "image/png" }),
    ]);
    await stageSessionAttachment("desk-a7", uploadFile, new AbortController().signal, c.fetcher, c.csrf);
    await stageSessionAttachment("desk-a7", fakeFile("application/pdf", "brief.pdf", 2048), new AbortController().signal, c.fetcher, c.csrf);
    await stageSessionAttachment("desk-a7", fakeFile("image/png", "large.png", 15 * 1024 * 1024), new AbortController().signal, c.fetcher, c.csrf);
    assert.equal(c.requests[0].input, "/api/session-images?realm=desk-a7", "standard PNG did not route to /api/session-images");
    assert.equal(c.requests[1].input, "/api/session-files?realm=desk-a7&ext=.pdf", "PDF did not route to /api/session-files");
    assert.equal(c.requests[2].input, "/api/session-files?realm=desk-a7&ext=.png", ">10 MiB PNG did not route to /api/session-files");
  }
  {
    // Server Date header anchors remaining TTL onto the browser clock so a
    // device clock skewed hours behind or ahead still computes ~6h TTL.
    const serverNow = Date.parse("2026-08-20T12:00:00Z");
    const serverExpires = new Date(serverNow + 6 * 3_600_000).toISOString();
    const c = client([respond(201, { ...goodHeaders, Date: new Date(serverNow).toUTCString() }, { ...validPdfResponse, expires_at: serverExpires })]);
    const before = Date.now();
    const staged = await stageSessionFile("desk-a7", fakeFile("application/pdf", "skew.pdf", 128), new AbortController().signal, c.fetcher, c.csrf);
    const after = Date.now();
    const anchoredMs = Date.parse(staged.expiresAt);
    assert.ok(anchoredMs >= before + 6 * 3_600_000 - 2_000 && anchoredMs <= after + 6 * 3_600_000 + 2_000, `Date-anchored expiry drifted: ${staged.expiresAt}`);
    assert.equal(formatStagedAttachmentTTL([staged.expiresAt], after), "~6h", "Date-anchored TTL did not stay ~6h");
  }
  console.log("composer image attachment tests PASS");
}

main().catch((error: unknown) => {
  // Re-throw outside the promise chain so node exits nonzero.
  setTimeout(() => {
    throw error;
  });
});
