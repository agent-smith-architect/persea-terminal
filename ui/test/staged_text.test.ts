import { isStagedAttachmentPath, saveStagedText, StagedTextSaveError, type CSRFSource, type ImageStagingResponse } from "../src/image_staging_client";
import { publishStagedTextEdit, rememberStagedFileName, stagedFileName, subscribeStagedTextEdits } from "../src/staged_files";
import { decodeEditableText, encodeEditableText } from "../src/staged_text_editor";

const assert = {
  ok(value: unknown, message = "expected a truthy value"): void { if (!value) throw new Error(message); },
  equal(actual: unknown, expected: unknown, message = "values differ"): void {
    if (!Object.is(actual, expected)) throw new Error(`${message}: expected ${String(expected)}, got ${String(actual)}`);
  },
  deepEqual(actual: unknown, expected: unknown, message?: string): void { this.equal(JSON.stringify(actual), JSON.stringify(expected), message); },
};
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const ID = "0123456789abcdef0123456789abcdef";
const PATH = `/var/lib/persea-terminal-staging/local/file-${ID}.txt`;
const BASE = "a".repeat(64);

function testRoundTrip(): void {
  const bom = "\ufeff";
  for (const original of ["", "plain", "a\nb\n", "a\r\nb\r\n", "a\rb\r", `${bom}a\r\nb`, `${bom}${bom}x`, "tab\tand \u{1f600} \u00e9\n"]) {
    const editable = decodeEditableText(bytes(original))!;
    assert.ok(editable, JSON.stringify(original));
    assert.ok(!editable.text.includes("\r"), "a text area never holds CR");
    assert.equal(editable.mixedEol, false);
    assert.deepEqual(encodeEditableText(editable.text, editable), bytes(original), `unchanged text saves unchanged bytes: ${JSON.stringify(original)}`);
  }
  const windows = decodeEditableText(bytes(`${bom}one\r\ntwo`))!;
  assert.deepEqual(encodeEditableText("one\nTWO\n", windows), bytes(`${bom}one\r\nTWO\r\n`));

  const mixed = decodeEditableText(bytes("a\r\nb\nc\rd"))!;
  assert.deepEqual([mixed.text, mixed.mixedEol, mixed.eol], ["a\nb\nc\nd", true, "\n"]);

  assert.equal(decodeEditableText(new Uint8Array([0x63, 0xe9])), undefined, "invalid UTF-8 would be rewritten on save");
  assert.equal(decodeEditableText(bytes("a\0b")), undefined, "NUL is not text");
}

type Call = Readonly<{ url: string; init: RequestInit }>;

function reply(status: number, body: unknown, headers: Record<string, string> = {}): ImageStagingResponse {
  const all = new Headers({ "Content-Type": "application/json", "Cache-Control": "no-store", ...headers });
  return { status, headers: all, json: async () => { if (body === undefined) throw new Error("no body"); return body; } };
}

const record = (over: Record<string, unknown> = {}) => ({ id: ID, path: PATH, bytes: 3, media_type: "text/plain", expires_at: "2030-01-01T06:00:00Z", ...over });
const csrf: CSRFSource = { token: () => "stale", refresh: async () => "fresh" };

async function save(responses: ReadonlyArray<ImageStagingResponse | Error>, signal = new AbortController().signal) {
  const calls: Call[] = [];
  const queue = [...responses];
  const fetcher = async (url: string, init: RequestInit): Promise<ImageStagingResponse> => {
    calls.push({ url, init });
    const next = queue.shift();
    if (!next || next instanceof Error) throw next ?? new Error("unexpected request");
    return next;
  };
  const outcome = await saveStagedText("local", PATH, BASE, bytes("new"), signal, fetcher, csrf).then((value) => ({ value }), (error: unknown) => ({ error }));
  return { calls, ...outcome } as { calls: Call[]; value?: Awaited<ReturnType<typeof saveStagedText>>; error?: unknown };
}

async function testSaveRequest(): Promise<void> {
  const serverNow = new Date(Date.parse("2030-01-01T00:00:00Z")).toUTCString();
  const { calls, value } = await save([reply(200, record(), { Date: serverNow })]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, `/api/session-files?realm=local&path=${encodeURIComponent(PATH)}`);
  assert.equal(calls[0]!.init.method, "PUT");
  assert.deepEqual(calls[0]!.init.headers, { "Content-Type": "application/octet-stream", "If-Match": `"${BASE}"`, "X-Persea-CSRF": "stale" });
  assert.deepEqual(calls[0]!.init.body, bytes("new"));
  const remaining = Date.parse(value!.expiresAt) - Date.now();
  assert.ok(Math.abs(remaining - 6 * 3600_000) < 5_000, "expiry is counted on this browser's clock");

  const refreshed = await save([reply(403, undefined), reply(200, record())]);
  assert.deepEqual(refreshed.calls.map((call) => (call.init.headers as Record<string, string>)["X-Persea-CSRF"]), ["stale", "fresh"]);
  assert.equal(refreshed.value?.path, PATH);
}

async function testSaveRefusals(): Promise<void> {
  const cases: ReadonlyArray<readonly [ReadonlyArray<ImageStagingResponse | Error>, string]> = [
    [[reply(412, { code: "conflict" })], "conflict"],
    [[reply(404, { code: "not_found" })], "expired"],
    [[reply(404, { code: "disabled" })], "unavailable"],
    [[reply(404, undefined)], "unavailable"],
    [[reply(413, { code: "too_large" })], "too_large"],
    [[reply(415, { code: "not_text" })], "not_text"],
    [[reply(429, undefined)], "busy"],
    [[reply(507, { code: "capacity" })], "capacity"],
    [[reply(502, { code: "io" })], "unavailable"],
    [[reply(403, undefined), reply(403, undefined)], "unavailable"],
    [[new TypeError("offline")], "network"],
    // An answer about some other file, or a different size, is no confirmation.
    [[reply(200, record({ path: PATH.replace("file-0", "file-1") }))], "network"],
    [[reply(200, record({ bytes: 4 }))], "network"],
    [[reply(200, record(), { "Cache-Control": "public" })], "network"],
  ];
  for (const [responses, kind] of cases) {
    const { error } = await save(responses);
    assert.ok(error instanceof StagedTextSaveError, kind);
    assert.equal((error as StagedTextSaveError).kind, kind);
  }
  const controller = new AbortController();
  controller.abort();
  const aborted = new DOMException("aborted", "AbortError");
  assert.equal((await save([aborted], controller.signal)).error, aborted, "an abort is not a failure");
}

function testStagedPaths(): void {
  for (const path of [PATH, PATH.replace(".txt", ""), PATH.replace(".txt", ".tar.gz"), `/srv/staging/work/img-${ID}.png`]) {
    assert.equal(isStagedAttachmentPath(path), true, path);
  }
  for (const path of ["/srv/repo/file-notes.txt", `/srv/file-${ID.slice(1)}.txt`, `/srv/../file-${ID}.txt`, `file-${ID}.txt`, `/srv/img-${ID}.svg`, ""]) {
    assert.equal(isStagedAttachmentPath(path), false, path);
  }
}

function testNames(): void {
  assert.equal(stagedFileName(PATH), undefined, "no session storage: no name, no error");
  rememberStagedFileName(PATH, "clipboard.txt");
  const store = new Map<string, string>();
  const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); } };
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: storage });
  try {
    rememberStagedFileName(PATH, "clipboard.txt");
    assert.equal(stagedFileName(PATH), "clipboard.txt");
    for (let i = 0; i < 64; i += 1) rememberStagedFileName(`/s/${i}`, `n${i}`);
    assert.equal(stagedFileName(PATH), undefined, "the oldest name makes room");
    assert.equal(stagedFileName("/s/63"), "n63");
    store.forEach((_value, key) => store.set(key, '[1,["/a"],["/b","ok"]]'));
    assert.equal(stagedFileName("/b"), "ok");
    store.forEach((_value, key) => store.set(key, "{"));
    assert.equal(stagedFileName("/b"), undefined, "damaged storage is ignored");
  } finally {
    Reflect.deleteProperty(globalThis, "sessionStorage");
  }
}

function testEditEvents(): void {
  const seen: string[] = [];
  const stop = subscribeStagedTextEdits((edit) => seen.push(`${edit.path}:${edit.content.length}`));
  publishStagedTextEdit({ path: PATH, content: bytes("abc") });
  stop();
  publishStagedTextEdit({ path: PATH, content: bytes("abcd") });
  assert.deepEqual(seen, [`${PATH}:3`]);
}

async function main(): Promise<void> {
  testRoundTrip();
  await testSaveRequest();
  await testSaveRefusals();
  testStagedPaths();
  testNames();
  testEditEvents();
  console.log("STAGED_TEXT_PASS");
}

void main();
