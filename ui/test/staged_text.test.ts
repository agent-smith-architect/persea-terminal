import { attachmentDisplayLabel, attachmentFileName } from "../src/composer_attachments";
import { sha256HexUtf8 } from "../src/file_review_host";
import { isStagedAttachmentPath, saveStagedText, StagedTextSaveError, type CSRFSource, type ImageStagingFetch, type ImageStagingResponse } from "../src/image_staging_client";
import { publishStagedFileChanged, publishStagedFileMissing, rememberStagedFileName, stagedFileName, subscribeStagedFiles } from "../src/staged_files";
import { decodeEditableText, encodeEditableText, StagedTextEditor, type StagedTextFile } from "../src/staged_text_editor";
import { fakeDoc, type FakeNode } from "./fake_dom";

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
    assert.equal(isStagedAttachmentPath(path, path.split("/").at(-2)!), true, path);
    assert.equal(isStagedAttachmentPath(path, "other"), false, "another realm not having the file says nothing about it");
  }
  for (const path of ["/srv/repo/file-notes.txt", `/srv/file-${ID.slice(1)}.txt`, `/srv/../file-${ID}.txt`, `file-${ID}.txt`, `/srv/img-${ID}.svg`, ""]) {
    assert.equal(isStagedAttachmentPath(path, path.split("/").at(-2) ?? ""), false, path);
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

/** Two attachments that differ only in the middle must not end up with one name in the preview. */
function testLongNames(): void {
  const long = (middle: string): string => `quarterly-report-for-the-${middle}-region-final-version.txt`;
  const labels = ["north", "south"].map((middle) => attachmentDisplayLabel(long(middle)));
  assert.equal(labels[0], labels[1], "a chip has no room for the difference");
  assert.ok(labels[0]!.length <= 33, labels[0]);
  assert.deepEqual(["north", "south"].map((middle) => attachmentFileName(` ${long(middle)} `)), [long("north"), long("south")]);
  assert.deepEqual(["/home/me/a.txt", "C:\\Users\\me\\a.txt", "dir/", " ", undefined].map(attachmentFileName), ["a.txt", "a.txt", "pasted file", "pasted file", "pasted file"]);
}

/** Runs `body` with a tab in the same browser: Node's own BroadcastChannel stands in for the browser's. */
async function withOtherTab(body: (post: (data: unknown) => Promise<void>) => Promise<void>): Promise<void> {
  Object.defineProperty(globalThis, "window", { configurable: true, value: {} });
  const tab = new BroadcastChannel("persea-staged-text-v1");
  try {
    await body(async (data) => { tab.postMessage(data); await new Promise((resolve) => setTimeout(resolve, 20)); });
  } finally {
    tab.close();
    Reflect.deleteProperty(globalThis, "window");
  }
}

async function testEvents(): Promise<void> {
  const seen: string[] = [];
  const listener = {
    changed: ({ realm, path, content, baseSha256 }: Parameters<typeof publishStagedFileChanged>[0]) => { seen.push(`${realm} ${path} ${content?.length} ${baseSha256}`); },
    missing: (path: string) => { seen.push(`gone ${path}`); },
  };
  const change = { realm: "local", path: PATH, baseSha256: BASE, content: bytes("abc") };
  let stop = subscribeStagedFiles(listener);
  publishStagedFileChanged(change);
  publishStagedFileMissing(PATH);
  stop();
  publishStagedFileChanged(change);
  publishStagedFileMissing(PATH);
  assert.deepEqual(seen.splice(0), [`local ${PATH} 3 ${BASE}`, `gone ${PATH}`]);

  await withOtherTab(async (post) => {
    stop = subscribeStagedFiles(listener);
    await post(change);
    await post({ path: PATH, missing: true });
    await post({ realm: "local", path: PATH });
    // Older versions of the page said neither the realm nor what was replaced.
    for (const other of [{ path: PATH, content: bytes("abc") }, { realm: "local" }, { path: 7, missing: true }, null, "x"]) await post(other);
    stop();
    assert.deepEqual(seen.splice(0), [`local ${PATH} 3 ${BASE}`, `gone ${PATH}`, `local ${PATH} undefined undefined`], "news from another tab");
  });
}

/** One preview with an editor on a server that holds `disk`. */
function makeEditor(disk: Map<string, string | undefined>) {
  const log: string[] = [];
  let release: (() => void) | undefined;
  const server = { hold: false, release: () => release?.() };
  const fetcher: ImageStagingFetch = async (url, init) => {
    const path = new URL(url, "https://terminal.example").searchParams.get("path")!;
    const text = disk.get(path);
    if (text === undefined) return reply(404, { code: "not_found" });
    if (init.method === "GET") return { ...reply(200, undefined), ok: true, arrayBuffer: async () => bytes(text).buffer } as unknown as ImageStagingResponse;
    if ((init.headers as Record<string, string>)["If-Match"] !== `"${await sha256HexUtf8(text)}"`) return reply(412, { code: "conflict" });
    const body = init.body as Uint8Array;
    disk.set(path, new TextDecoder().decode(body));
    if (server.hold) await new Promise<void>((resolve) => { release = resolve; });
    return reply(200, record({ path, bytes: body.length }));
  };
  const win = { document: fakeDoc, addEventListener: () => undefined, removeEventListener: () => undefined } as unknown as Window;
  const editor = new StagedTextEditor({
    win, fetch: fetcher, formatSize: String, announce: () => undefined, notify: () => undefined,
    hostHasFocus: () => false, focusHost: () => undefined, onFinish: () => undefined,
    reload: (file) => { log.push(`reload ${file.name}`); },
  });
  const root = editor.element as unknown as FakeNode;
  const area = root.querySelector("textarea")!;
  const file = async (path: string, realm = "local"): Promise<StagedTextFile> => {
    const text = disk.get(path) ?? "";
    return { realm, path, name: path.slice(-5), sha256: await sha256HexUtf8(text), content: decodeEditableText(bytes(text))!, maxBytes: 1024 };
  };
  return {
    editor, server, log,
    begin: async (path: string, realm?: string) => { editor.begin(await file(path, realm)); return area.value; },
    type: (text: string) => { area.value = text; area.dispatch("input"); },
    /** What the prompt says, or undefined when there is none. */
    prompt: () => (root.querySelector(".persea-fb__edit-prompt")!.hidden ? undefined : root.querySelector(".persea-fb__edit-prompt-text")!.textContent),
    press: (name: "discard" | "keep" | "confirm") => root.querySelector(`.persea-fb__edit-${name}`)!.click(),
  };
}

const pathOf = (n: number): string => PATH.replace(ID, n.toString(16).padStart(32, "0"));

async function testInterruptedEdits(): Promise<void> {
  const RESTORED = "Your unsaved changes from before were restored.";
  const disk = new Map<string, string | undefined>([1, 2].map((n) => [pathOf(n), `text ${n}`]));
  /** Types into a preview that navigation then tears down. */
  const interrupt = async (path: string, text: string): Promise<void> => {
    const view = makeEditor(disk);
    await view.begin(path);
    view.type(text);
    view.editor.dispose();
  };

  await interrupt(pathOf(1), "mine 1");
  await interrupt(pathOf(2), "mine 2");
  disk.set(pathOf(1), "theirs 1");
  for (const [n, after] of [[1, "theirs 1"], [2, "mine 2"]] as const) {
    const view = makeEditor(disk);
    assert.equal(await view.begin(pathOf(n)), `mine ${n}`, "each unsaved edit comes back to its own file");
    assert.equal(view.prompt(), RESTORED);
    await view.editor.save();
    assert.equal(disk.get(pathOf(n)), after, "a restored edit still only replaces the text it was made to");
    assert.equal(await makeEditor(disk).begin(pathOf(n)), after, "and it comes back once");
  }

  await interrupt(pathOf(1), "same");
  disk.set(pathOf(1), "same");
  const settled = makeEditor(disk);
  assert.equal(await settled.begin(pathOf(1)), "same");
  assert.equal(settled.prompt(), undefined, "the file already holds it, so nothing was restored");
  settled.editor.requestClose(() => undefined);
  disk.set(pathOf(1), "newer");
  assert.equal(await makeEditor(disk).begin(pathOf(1)), "newer", "nor does it come back over a later edit");

  const realms = makeEditor(disk);
  await realms.begin(pathOf(1), "one");
  realms.type("for one");
  realms.editor.dispose();
  assert.equal(await makeEditor(disk).begin(pathOf(1), "two"), "newer", "another realm's file is another file");
  assert.equal(await makeEditor(disk).begin(pathOf(1), "one"), "for one");

  // The save goes through after its view is gone, and somebody edits on.
  const leaving = makeEditor(disk);
  leaving.server.hold = true;
  await leaving.begin(pathOf(1));
  leaving.type("saved late");
  const saving = leaving.editor.save();
  while (disk.get(pathOf(1)) !== "saved late") await new Promise((resolve) => setTimeout(resolve, 1));
  leaving.editor.dispose();
  leaving.server.release();
  await saving;
  disk.set(pathOf(1), "edited on");
  assert.equal(await makeEditor(disk).begin(pathOf(1)), "edited on", "a saved text is no unsaved edit");

  for (let n = 1; n <= 17; n += 1) {
    disk.set(pathOf(n), "old");
    await interrupt(pathOf(n), `draft ${n}`);
  }
  for (const [n, text] of [[1, "old"], [2, "draft 2"], [17, "draft 17"]] as const) {
    assert.equal(await makeEditor(disk).begin(pathOf(n)), text, "the oldest of too many edits makes room");
  }
}

async function testDiscardShowsTheFile(): Promise<void> {
  const disk = new Map<string, string | undefined>();
  const gone: string[] = [];
  const changed: string[] = [];
  const stop = subscribeStagedFiles({ missing: (path) => gone.push(path), changed: ({ content }) => changed.push(content ? "saved" : "unsure") });
  const failSave = async (after: string | undefined): Promise<ReturnType<typeof makeEditor>> => {
    disk.set(PATH, "old");
    const view = makeEditor(disk);
    await view.begin(PATH);
    view.type("mine");
    disk.set(PATH, after);
    await view.editor.save();
    return view;
  };

  const conflict = await failSave("theirs");
  assert.ok(conflict.prompt()!.includes("changed after you opened it"));
  conflict.press("discard");
  assert.deepEqual([conflict.log, changed.splice(0), gone], [[`reload ${PATH.slice(-5)}`], ["unsure"], []], "Discard after a conflict shows the newer text");

  const undone = await failSave("theirs");
  undone.press("keep");
  undone.type("old");
  await undone.editor.save();
  assert.equal(undone.log.length, 1, "so does leaving a conflict with nothing left to save");

  const expired = await failSave(undefined);
  assert.ok(expired.prompt()!.includes("has expired and cannot be saved"));
  assert.deepEqual(gone, [PATH], "the composer hears of it at once");
  expired.press("discard");
  assert.equal(expired.log.length, 1, "Discard after expiry says that the file is gone");

  const leaving = await failSave("theirs");
  let left = 0;
  assert.equal(leaving.editor.requestClose(() => { left += 1; }), false);
  leaving.press("discard");
  assert.deepEqual([left, leaving.log], [1, []], "on the way to another file nothing is loaded in between");

  const clean = await failSave("theirs");
  clean.press("keep");
  clean.type("old");
  assert.equal(clean.editor.requestClose(() => undefined), true, "nothing would be lost");
  assert.deepEqual(clean.log, [], "nor is it when there was nothing to discard");

  const plain = makeEditor(disk);
  disk.set(PATH, "old");
  await plain.begin(PATH);
  plain.type("mine");
  plain.editor.escape();
  plain.press("discard");
  assert.deepEqual(plain.log, [], "an ordinary Discard keeps the preview as it is");
  stop();
}

async function main(): Promise<void> {
  testRoundTrip();
  await testSaveRequest();
  await testSaveRefusals();
  testStagedPaths();
  testNames();
  testLongNames();
  await testEvents();
  // The editor sends the page's own CSRF token with a save.
  Object.assign(fakeDoc, { cookie: `__Host-persea-terminal-csrf=${"t".repeat(43)}` });
  Object.defineProperty(globalThis, "document", { configurable: true, value: fakeDoc });
  await testInterruptedEdits();
  await testDiscardShowsTheFile();
  console.log("STAGED_TEXT_PASS");
}

void main();
