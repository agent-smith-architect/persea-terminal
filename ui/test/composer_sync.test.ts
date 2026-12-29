// When Composer text is sent, and what one request holds: the sync module on a
// clock and a server that the test moves. What the real server makes of it is
// tested in run_composer_sync_browser.cjs.
import { composerDraftKey, holdComposerInsert, readComposerDraft, saveComposerDraft, updateComposerDraftSync } from "../src/composer_draft_store";
import { COMPOSER_HISTORY_MAX_ENTRIES, COMPOSER_HISTORY_PREFIX, clearComposerHistory, countComposerHistory, finishComposerInsert, listComposerHistory, recordComposerHistory, removeComposerHistoryEntry } from "../src/composer_history";
import { isLargeComposerBody, startComposerSync } from "../src/composer_sync";
import { composerSync, connectComposerSync, type ComposerSyncPort } from "../src/composer_sync_port";

function equal(actual: unknown, expected: unknown, message: string): void {
  const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (a !== b) throw new Error(`${message}: expected ${b}, got ${a}`);
}

let now = 1_790_000_000_000;
Date.now = () => now;
const timers = new Map<number, { at: number; run: () => void }>();
let serial = 0;
const settle = async (): Promise<void> => { for (let i = 0; i < 60; i += 1) await Promise.resolve(); };
async function advance(ms: number): Promise<void> {
  const end = now + ms;
  await settle();
  for (;;) {
    const next = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
    if (!next) break;
    timers.delete(next[0]);
    now = Math.max(now, next[1].at);
    next[1].run();
    await settle();
  }
  now = end;
}

class Target {
  listeners: [string, (event: unknown) => void][] = [];
  addEventListener(type: string, listener: (event: unknown) => void): void { this.listeners.push([type, listener]); }
  emit(type: string, fields: object = {}): void { for (const [name, listener] of [...this.listeners]) if (name === type) listener({ type, ...fields }); }
}
class Storage {
  map = new Map<string, string>();
  getItem(key: string): string | null { return this.map.get(key) ?? null; }
  setItem(key: string, value: string): void { this.map.set(key, value); }
  removeItem(key: string): void { this.map.delete(key); }
  key(index: number): string | null { return [...this.map.keys()][index] ?? null; }
  get length(): number { return this.map.size; }
}
const local = new Storage();
const page = Object.assign(new Target(), {
  localStorage: local, sessionStorage: new Storage(),
  setTimeout: (run: () => void, ms = 0) => { timers.set(serial += 1, { at: now + ms, run }); return serial; },
  clearTimeout: (id: number) => { timers.delete(id); },
});
const doc = Object.assign(new Target(), { visibilityState: "visible", cookie: "" });
Object.assign(globalThis, { window: page, document: doc });
const COOKIE = `__Host-persea-terminal-csrf=${"c".repeat(43)}`;

type Op = Record<string, unknown> & { op_id: string; kind: string; text?: string; scope?: string };
type Sent = { at: number; method: string; etag?: string; token?: string; keepalive: boolean; bytes: number; ops: Op[]; known?: number };
type Answer = { status: number; body?: unknown };

class Server {
  sent: Sent[] = [];
  gen = "g1";
  rev = 0;
  records: object[] = [];
  history: object[] = [];
  // An answer other than the usual one, or none at all.
  answer: ((request: Sent) => Answer | "lost" | undefined | Promise<Answer>) = () => undefined;
  results: (op: Op, index: number) => object = (op) => ({ op_id: op.op_id, status: "applied", ...(op.kind === "delete" ? {} : { record_id: "r1", draft_rev: this.rev }) });
  refresh = false;
  readonly fetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const headers = (init.headers ?? {}) as Record<string, string>;
    const body = typeof init.body === "string" ? init.body : "";
    const parsed = body ? JSON.parse(body) as { ops: Op[]; known_rev: number } : undefined;
    const sent: Sent = {
      at: now - start, method: init.method ?? "GET", etag: headers["If-None-Match"], token: headers["X-Persea-CSRF"], keepalive: init.keepalive === true,
      bytes: new TextEncoder().encode(body).length, ops: parsed?.ops ?? [], known: parsed?.known_rev,
    };
    if (String(input) !== "/api/composer-state") throw new Error(`unexpected request: ${String(input)}`);
    this.sent.push(sent);
    const special = await this.answer(sent);
    if (special === "lost") throw new TypeError("network");
    if (special) return reply(special);
    if (sent.method === "GET") {
      if (sent.etag === `W/"${this.gen}.${this.rev}"` || sent.etag === `"${this.gen}.${this.rev}"`) return reply({ status: 304 });
      return reply({ status: 200, body: { store_gen: this.gen, rev: this.rev, records: this.records, history: this.history } });
    }
    this.rev += 1;
    return reply({ status: 200, body: { store_gen: this.gen, rev: this.rev, refresh: this.refresh, results: sent.ops.map((op, index) => this.results(op, index)) } });
  };
  posts(): Sent[] {
    const posts = this.sent.filter(({ method }) => method === "POST");
    for (const { supersedes } of posts.flatMap(({ ops }) => ops)) {
      if (Array.isArray(supersedes)) equal(new Set(supersedes).size, supersedes.length, "an operation is named once");
    }
    return posts;
  }
  gets(): number[] { return this.sent.filter(({ method }) => method === "GET").map(({ at }) => at); }
}
const reply = ({ status, body }: Answer) => ({ status, ok: status >= 200 && status < 300, json: async () => body }) as unknown as Response;

let start = 0;
const box = (scope: string, state = { free: true, focused: false, follows: 0 }) => ({
  state,
  port: { scope: () => scope, mayReplace: () => state.free, follow: () => { state.follows += 1; }, focused: () => state.focused },
});
function open(server: Server, keep = false): ComposerSyncPort {
  if (!keep) for (const store of [local, page.sessionStorage]) store.map.clear();
  // The history module follows its own document; as after a load, it reads again.
  timers.clear();
  page.listeners = page.listeners.filter(([type]) => type !== "visibilitychange");
  doc.visibilityState = "visible";
  doc.cookie = COOKIE;
  start = now;
  connectComposerSync(undefined);
  page.emit("pageshow");
  startComposerSync({ days: 30, etag: `${server.gen}.${server.rev}`, fetcher: server.fetch });
  return composerSync()!;
}
const type = (scope: string, text: string): void => {
  const { draft } = readComposerDraft(scope);
  saveComposerDraft(scope, { text, mode: "code", size: "compact", savedAt: Math.max(now, (draft?.savedAt ?? 0) + 1) });
};
const hide = async (): Promise<void> => { doc.visibilityState = "hidden"; page.emit("visibilitychange"); await settle(); };
const show = async (): Promise<void> => { doc.visibilityState = "visible"; page.emit("visibilitychange"); await advance(0); };
// As many as the server keeps, a second apart.
const serverPrompts = (state = "sent", rest = "") => Array.from({ length: 1_000 }, (_, id) => ({ history_id: `h${id}`, record_id: "r1", text: `prompt ${id}${rest}`, state, at: now - 1_000 * (id + 1) }));
const kinds = (sent: Sent | undefined): string[] => (sent?.ops ?? []).map((op) => `${op.kind}:${op.text ?? ""}`);

const tests: Record<string, () => Promise<void>> = {
  // One read, and nothing else until somebody writes.
  async "a page that nobody writes on"() {
    const server = new Server();
    open(server);
    await advance(10 * 60_000);
    equal([server.gets(), server.posts().length], [[0], 0], "it reads once");
  },

  async "drafts wait for a pause, not for ever, and keep their distance"() {
    const server = new Server();
    open(server);
    await advance(10_000);
    type("s", "a");
    await advance(4_999);
    equal(server.posts().length, 0, "not within 5 s");
    await advance(1);
    equal(server.posts().map(({ at, ops }) => [at, ops[0]!.text]), [[15_000, "a"]], "5 s after the last change");
    type("s", "ab");
    await advance(14_999);
    equal(server.posts().length, 1, "at least 15 s apart");
    await advance(1);
    equal(server.posts().at(-1)!.at, 30_000, "15 s after the last one");
    await advance(60_000);

    // Steady typing never pauses.
    const from = now - start;
    for (let i = 0; i < 40; i += 1) { type("s", `typing ${i}`); await advance(1_000); }
    equal(server.posts().slice(2).map(({ at }) => at - from), [30_000], "30 s at the latest");
  },

  async "an Insert or a deletion goes at once, with the drafts, once the panes had their time"() {
    const server = new Server();
    open(server).attach(box("s").port);
    await advance(1_000);
    type("s", "draft");
    recordComposerHistory("prompt", "s");
    await advance(3_999);
    equal(server.posts().length, 0, "nothing in the first 5 s");
    await advance(1);
    equal(server.posts().map((sent) => [sent.at, kinds(sent)]), [[5_000, ["insert:prompt", "draft:draft"]]], "then the prompt first");
    await advance(1_000);
    equal(server.posts().length, 1, "once");
    const [entry] = listComposerHistory({ scope: "s" });
    equal(entry!.synced, true, "it is noted as saved");
    removeComposerHistoryEntry(entry!.id);
    type("s", "draft, longer");
    await advance(249);
    equal(server.posts().length, 1, "250 ms");
    await advance(1);
    equal(server.posts().at(-1)!.ops.map((op) => [op.kind, op.history_ids]), [["delete", [entry!.id]], ["draft", undefined]], "a deletion as well");
    await advance(1_000);
    equal([...local.map.keys()].filter((key) => key.startsWith(COMPOSER_HISTORY_PREFIX)).map((key) => Object.keys(JSON.parse(local.map.get(key)!) as object)), [["deletedAt"]], "and is not sent again");
  },

  // An answer is for the text that it was asked about.
  async "an old answer leaves newer text unsent"() {
    const server = new Server();
    open(server);
    await advance(10_000);
    let release: (answer: Answer) => void = () => undefined;
    server.answer = ({ method }) => (method === "POST" ? new Promise<Answer>((resolve) => { release = resolve; }) : undefined);
    type("s", "first");
    await advance(5_000);
    const [{ ops: [first] }] = server.posts() as [Sent];
    equal(readComposerDraft("s").draft!.opId, first!.op_id, "the operation is stored before its answer");
    type("s", "first, and more");
    equal([readComposerDraft("s").draft!.opId, readComposerDraft("s").draft!.unacked], [undefined, [first!.op_id]], "other text is another one");
    server.answer = () => undefined;
    release({ status: 200, body: { store_gen: "g1", rev: 1, refresh: false, results: [{ op_id: first!.op_id, status: "applied", record_id: "r1", draft_rev: 1 }] } });
    await settle();
    const { dirty, baseRev, recordId, unacked } = readComposerDraft("s").draft!;
    equal([dirty, baseRev, recordId, unacked], [true, 1, "r1", []], "it follows the one that arrived");
    server.rev = 1;
    await advance(20_000);
    const { text, base_rev, op_id } = server.posts().at(-1)!.ops[0]!;
    equal([text, base_rev, op_id !== first!.op_id, readComposerDraft("s").draft!.dirty], ["first, and more", 1, true, false], "and is sent");
  },

  async "after a failure it waits longer each time, and only while somebody looks"() {
    const server = new Server();
    const sync = open(server);
    await advance(10_000);
    server.answer = ({ method }) => (method === "POST" ? { status: 429 } : undefined);
    type("s", "text");
    await advance(200_000);
    const times = server.posts().map(({ at }) => at);
    equal(times.slice(1).map((at, index) => at - times[index]!), [5_000, 10_000, 20_000, 40_000, 60_000, 60_000], "5 s, doubled up to 60 s");
    equal(new Set(server.posts().map(({ ops }) => ops[0]!.op_id)).size, 1, "always the same operation");
    equal(sync.status(), { days: 30, failing: true }, "it says so");
    await hide();
    const count = server.sent.length;
    await advance(600_000);
    equal(server.sent.length, count, "a hidden page does not try");
    server.answer = () => undefined;
    await show();
    equal(server.sent.slice(count).map(({ method }) => method), ["GET", "POST"], "it goes on at once when it is shown");
    equal(sync.status().failing, false, "and is well again");
  },

  async "a refused cookie is replaced once"() {
    const server = new Server();
    open(server);
    await advance(10_000);
    const fresh = "f".repeat(43);
    const { fetch } = globalThis;
    globalThis.fetch = async (input) => {
      equal(String(input), "/api/csrf", "a new cookie");
      doc.cookie = COOKIE.replace(/c{43}/, fresh);
      return new Response(null, { status: 204 });
    };
    server.answer = ({ token }) => (token === fresh || token === undefined ? undefined : { status: 403 });
    recordComposerHistory("prompt", "s");
    await advance(1_000);
    globalThis.fetch = fetch;
    equal(server.posts().map(({ token, ops }) => [token === fresh, ops[0]!.op_id]), [false, true].map((isFresh) => [isFresh, server.posts()[0]!.ops[0]!.op_id]), "the same operation goes again");
    equal(listComposerHistory({ scope: "s" })[0]!.synced, true, "and is saved");
  },

  // The Insert clears the server's draft: text written meanwhile follows that.
  async "a draft written after an Insert follows it"() {
    const server = new Server();
    open(server).attach(box("s").port);
    await advance(10_000);
    let release: (answer: Answer) => void = () => undefined;
    server.answer = ({ method }) => (method === "POST" ? new Promise<Answer>((resolve) => { release = resolve; }) : undefined);
    recordComposerHistory("prompt", "s");
    await advance(1_000);
    type("s", "the next one");
    server.answer = () => undefined;
    server.rev = 7;
    release({ status: 200, body: { store_gen: "g1", rev: 7, refresh: false, results: [{ op_id: server.posts()[0]!.ops[0]!.op_id, status: "applied", record_id: "r1", draft_rev: 7 }] } });
    await advance(30_000);
    const { record_id, base_rev, seen_rev, text } = server.posts()[1]!.ops[0]!;
    equal([record_id, base_rev, seen_rev, text], ["r1", 7, 7, "the next one"], "in the same record");
  },

  // The server tells a late repeat by what the page had seen when it first sent it.
  async "an operation without an answer keeps the revision that it was sent with"() {
    const server = new Server();
    open(server).attach(box("s").port);
    await advance(10_000);
    server.answer = ({ method }) => (method === "POST" ? "lost" : undefined);
    const held = { id: "open", scope: "s", text: "open Insert", startedAt: now - 1, storeGen: "g1", seenRev: 0 };
    type("s", "answer lost");
    await advance(5_000);
    const [{ ops: [first] }] = server.posts() as [Sent];
    server.answer = () => undefined;
    server.rev = 7;
    // The draft waits for this Insert, and a prompt goes ahead of it.
    holdComposerInsert(held);
    recordComposerHistory("prompt", "s");
    await advance(20_000);
    equal(kinds(server.posts()[1]), ["insert:prompt"], "the prompt alone");
    finishComposerInsert(held, "not_sent");
    await advance(20_000);
    const repeats = server.posts().slice(1).flatMap(({ ops }) => ops).filter(({ op_id }) => op_id === first!.op_id);
    equal(repeats.map(({ text, seen_rev }) => [text, seen_rev]), [["answer lost", first!.seen_rev]], "the repeat says the same");
    type("s", "written now");
    await advance(20_000);
    equal(server.posts().at(-1)!.ops[0]!.seen_rev, server.rev - 1, "other text is of now");
  },

  async "a draft that another tab has sent is not sent again"() {
    const server = new Server();
    open(server);
    await advance(10_000);
    type("s", "text");
    updateComposerDraftSync("s", { dirty: false, baseRev: 1, recordId: "r1" });
    await advance(60_000);
    equal(server.posts(), [], "it is not marked any more");
  },

  async "a listed draft that is removed goes at once"() {
    const server = new Server();
    server.rev = 4;
    server.records = [{ record_id: "r1", scope: "gone", name: "main", draft: "left over", draft_rev: 4, touched_at: now }];
    const sync = open(server);
    await advance(10_000);
    const listed = () => listComposerHistory({ filter: "all" });
    equal(listed().map(({ text }) => text), ["left over"], "it is listed");
    sync.removeDraft(listed()[0]!.draft!, "gone");
    equal(listed(), [], "before the server knows");
    await advance(1_000);
    equal(server.posts().map(({ ops }) => ops.map(({ kind, record_id, base_rev, text }) => [kind, record_id, base_rev, text])), [[["draft", "r1", 4, ""]]], "which clears just that one");
    equal(listed(), [], "and after");
  },

  async "it reads again when somebody comes back, looks, or another device wrote"() {
    const server = new Server();
    server.rev = 41;
    const sync = open(server);
    await advance(20_000);
    sync.opened();
    sync.hint("g1.41");
    sync.hint("g1.7");
    sync.hint("nonsense");
    await advance(1_000);
    equal(server.gets(), [0], "not for what it has, or an older list");
    await advance(10_000);
    sync.opened();
    await advance(0);
    equal(server.gets(), [0, 31_000], "opening the Composer after 30 s");
    sync.hint("g1.42");
    await advance(0);
    equal(server.gets().length, 3, "a list with a newer revision");
    await hide();
    sync.hint("g1.43");
    await advance(1_000);
    equal(server.gets().length, 3, "not while it is hidden");
    await show();
    equal([server.gets().length, server.sent.at(-1)!.etag], [4, 'W/"g1.41"'], "and in front again, asking what is new");
  },

  async "only text of this store is sent"() {
    local.map.clear();
    // From before there was a store, and marked for another one.
    connectComposerSync(undefined);
    type("before", "legacy draft");
    recordComposerHistory("legacy prompt", "before");
    holdComposerInsert({ id: "open", scope: "before", text: "legacy Insert", startedAt: now });
    type("other", "draft of another store");
    updateComposerDraftSync("other", { storeGen: "g0", seenRev: 3, dirty: true, recordId: "r9", baseRev: 2 });
    const server = new Server();
    const sync = open(server, true);
    finishComposerInsert({ id: "open", scope: "before", text: "legacy Insert", startedAt: now }, "uncertain");
    await advance(120_000);
    await hide();
    await show();
    await advance(60_000);
    equal(server.posts(), [], "nothing is sent by itself");
    equal(listComposerHistory({ scope: "before" }).map((entry) => sync.promptOnlyHere(entry)), [true, true], "the prompts are only here");

    // Somebody writes on: that text is of this store, without the other's names.
    type("other", "written on");
    await advance(5_000);
    const [{ ops: [op] }] = server.posts() as [Sent];
    equal([op!.text, op!.record_id, op!.base_rev, op!.supersedes], ["written on", undefined, 0, []], "now it is sent");
  },

  async "a new store takes away what only the old one had confirmed"() {
    const server = new Server();
    open(server).attach(box("s").port);
    await advance(6_000);
    recordComposerHistory("confirmed", "s");
    type("s", "a draft");
    await advance(1_000);
    recordComposerHistory("not yet sent", "s");
    type("other", "written for the old one");
    Object.assign(server, { gen: "g2", rev: 0 });
    server.answer = ({ method, ops }) => (method === "POST" && ops.length > 0 ? { status: 409 } : undefined);
    await advance(60_000);
    equal(listComposerHistory({ scope: "s" }).map(({ text }) => text), ["not yet sent"], "the prompt that was only waiting stays");
    equal([server.posts().length, readComposerDraft("s").draft!.text], [2, "a draft"], "and nothing goes to the new one");
    equal(readComposerDraft("other").draft!.text, "written for the old one", "but stays here");
  },

  async "what the server refuses is not sent again before it changes"() {
    const server = new Server();
    const sync = open(server);
    await advance(10_000);
    const shown = box("s");
    sync.attach(shown.port);
    server.results = ({ op_id }) => ({ op_id, status: "full" });
    server.refresh = true;
    type("s", "no room");
    recordComposerHistory("no room either", "s");
    await advance(300_000);
    equal([server.posts().length, sync.draftOnlyHere("s"), sync.promptOnlyHere(listComposerHistory({ scope: "s" })[0]!), sync.status().failing], [1, true, true, false], "once, and it says where it is");
    server.results = ({ op_id }) => ({ op_id, status: "applied", record_id: "r1", draft_rev: server.rev });
    server.refresh = false;
    type("s", "shorter");
    equal(sync.draftOnlyHere("s"), false, "an edit is another try");
    await advance(5_000);
    equal([server.posts().length, kinds(server.posts()[1])], [2, ["draft:shorter"]], "of the draft");

    // One that is malformed must not hold up the others.
    server.answer = ({ method, ops }) => (method === "POST" && ops.some(({ scope }) => scope === "bad") ? { status: 400 } : undefined);
    recordComposerHistory("bad", "bad");
    recordComposerHistory("good", "s");
    await advance(60_000);
    equal(server.posts().slice(2).map((sent) => kinds(sent)), [["insert:bad", "insert:good"], ["insert:bad"], ["insert:good"]], "each by itself");
    equal(sync.status().failing, false, "and that is no failure");
  },

  async "a page that goes sends what fits, whole, with the cookie it has"() {
    const server = new Server();
    open(server);
    await advance(10_000);
    const big = "x".repeat(17_000);
    type("big", "short");
    type("s", "small");
    await advance(5_000);
    const before = server.posts().length;
    // The outcome of this one is still open.
    holdComposerInsert({ id: "open", scope: "s", text: "open Insert", startedAt: now, storeGen: "g1", seenRev: 1, baseRev: 1, unacked: ["o0"] });
    type("s", "after the Insert");
    type("big", big);
    recordComposerHistory(big, "other");
    type("other", "after the big Insert");
    recordComposerHistory("fits", "s");
    const request = server.fetch("/api/composer-state", { method: "GET" });
    await hide();
    await request;
    const [sent, ...more] = server.posts().slice(before) as [Sent];
    equal([more.length, sent.keepalive, sent.bytes <= 16 * 1024], [0, true, true], "one request of at most 16 KiB");
    equal(sent.ops.map(({ kind, text, state, op_id, base_rev, supersedes }) => [kind, text, state, kind === "insert" ? op_id.endsWith(`-${String(state)[0]!}`) : undefined, base_rev, (supersedes as unknown[]).length]), [
      ["insert", "fits", "sent", true, 0, 0],
      ["insert", "open Insert", "uncertain", true, 1, 2],
      ["draft", "after the Insert", undefined, undefined, 1, 2],
    ], "prompts first, no text is cut, and no draft goes before its Insert");
    equal(readComposerDraft("big").draft!.dirty, true, "the rest is still marked unsent");

    // It was only a look at another tab: the answer counts, and the Insert is known after all.
    await show();
    finishComposerInsert({ id: "open", scope: "s", text: "open Insert", startedAt: now, storeGen: "g1", seenRev: 1, baseRev: 1, unacked: ["o0"] }, "sent");
    await advance(500);
    equal(server.posts().slice(before + 1).flatMap(({ ops }) => ops).some(({ op_id, state }) => op_id === "open-s" && state === "sent"), true, "with its outcome");

    // Without a cookie nothing can be sent in time, and nothing is lost.
    await advance(60_000);
    const count = server.sent.length;
    type("s", "without a cookie");
    doc.cookie = "";
    await hide();
    equal([server.sent.length, readComposerDraft("s").draft!.dirty], [count, true], "nothing leaves");
  },

  async "a repeat after a lost answer names each operation once"() {
    const server = new Server();
    open(server);
    await advance(10_000);
    server.answer = ({ method }) => (method === "POST" ? "lost" : undefined);
    recordComposerHistory("an Insert", "s");
    type("s", "typed after it");
    await hide();
    server.answer = () => undefined;
    await show();
    await advance(60_000);
    const [first, repeat] = server.posts();
    equal(repeat!.ops.map(({ op_id }) => op_id), first!.ops.map(({ op_id }) => op_id), "the same operations");
    equal(repeat!.ops[1]!.supersedes, [first!.ops[0]!.op_id], "the Insert");
  },

  // The page came back, and nothing had reached the terminal.
  async "an open Insert that returned to the draft is taken off the server's list"() {
    const server = new Server();
    open(server);
    await advance(10_000);
    holdComposerInsert({ id: "open", scope: "s", text: "text", startedAt: now, storeGen: "g1", seenRev: 0 });
    type("s", "");
    await hide();
    equal(kinds(server.posts()[0]).includes("insert:text"), true, "it went as unknown");
    await show();
    local.removeItem("persea-terminal.composer.pending.v2.open");
    type("s", "text");
    await advance(30_000);
    const later = server.posts().slice(1).flatMap(({ ops }) => ops);
    equal(later.filter(({ kind }) => kind === "delete").map(({ history_ids }) => history_ids), [["open"]], "once");
    equal(later.at(-1)!.text, "text", "and the draft has it");
  },

  async "a box follows the server only when nothing in it is unsent or in use"() {
    const server = new Server();
    server.rev = 5;
    const record = (draft: string, rev: number) => ({ record_id: "r1", scope: "s", name: "main", draft, draft_rev: rev, touched_at: now });
    server.records = [record("theirs", 5)];
    const sync = open(server);
    const shown = box("s");
    sync.attach(shown.port);
    await advance(0);
    equal([shown.state.follows, readComposerDraft("s").draft!.text, readComposerDraft("s").draft!.baseRev], [1, "theirs", 5], "a first look");
    const { savedAt } = readComposerDraft("s").draft!;
    shown.state.free = false;
    Object.assign(server, { rev: 6, records: [record("newer", 6)] });
    sync.hint("g1.6");
    await advance(0);
    const stored = readComposerDraft("s").draft!;
    equal([shown.state.follows, stored.text, stored.baseRev, sync.waiting], [1, "theirs", 5, true], "in use: neither the text nor what it follows changes");
    shown.state.free = true;
    sync.settle();
    equal([shown.state.follows, readComposerDraft("s").draft!.text, sync.waiting], [2, "newer", false], "then it does");
    equal(readComposerDraft("s").draft!.savedAt > savedAt, true, "as a later draft than the one it replaces");

    // Unsent text stays, and says what it was written on.
    type("s", "newer, and mine");
    Object.assign(server, { rev: 7, records: [record("newer, and theirs", 7)] });
    sync.hint("g1.7");
    await advance(0);
    equal(readComposerDraft("s").draft!.text, "newer, and mine", "unsent text is not replaced");
    shown.state.focused = true;
    await advance(5_000);
    equal(server.posts()[0]!.ops.map(({ base_rev, active }) => [base_rev, active]), [[6, true]], "being written: it wins");
    type("s", "newer, and mine again");
    await advance(15_000);
    equal(server.posts()[1]!.ops[0]!.active, false, "a while ago: it does not");

    // The record expired there. The text stays here, unmarked.
    Object.assign(server, { rev: 20, records: [] });
    sync.hint("g1.20");
    await advance(0);
    const left = readComposerDraft("s").draft!;
    equal([left.text, left.recordId, left.storeGen, sync.draftOnlyHere("s")], ["newer, and mine again", undefined, undefined, true], "nothing is lost");
    const posts = server.posts().length;
    await advance(120_000);
    equal(server.posts().length, posts, "nor sent back");
  },

  // A tab of the previous version writes a newer draft without a mark.
  async "text of the previous version stays here until somebody edits it"() {
    const server = new Server();
    open(server);
    await advance(10_000);
    type("s", "written here");
    await advance(5_000);
    equal([server.posts().length, readComposerDraft("s").draft!.dirty], [1, false], "this one is saved");
    local.setItem("persea-terminal.composer.draft.v1.s", JSON.stringify({ text: "legacy", mode: "code", size: "compact", savedAt: now + 1 }));
    now += 2;
    const sync = open(server, true);
    sync.attach(box("s").port);
    equal([readComposerDraft("s").draft!.text, sync.draftOnlyHere("s")], ["legacy", true], "the reload shows it, and where it is");
    await advance(120_000);
    await hide();
    await show();
    await advance(60_000);
    equal([server.posts().length, sync.draftOnlyHere("s")], [1, true], "it is not sent");
    type("s", "legacy, edited");
    await advance(5_000);
    equal([kinds(server.posts()[1]), sync.draftOnlyHere("s")], [["draft:legacy, edited"], false], "the edit is");
  },

  // The file was put back from a backup while no page was open.
  async "a restored server gets nothing that was written for the later state"() {
    const server = new Server();
    server.rev = 9;
    server.results = ({ op_id, scope }) => ({ op_id, status: "applied", record_id: `r-${scope}`, draft_rev: server.rev });
    open(server);
    await advance(10_000);
    type("clean", "confirmed since");
    await advance(5_000);
    recordComposerHistory("confirmed prompt", "s");
    await advance(1_000);
    const [confirmed] = listComposerHistory({ scope: "s" });
    server.answer = ({ method }) => (method === "POST" ? { status: 503 } : undefined);
    type("s", "never sent");
    recordComposerHistory("pending prompt", "s");
    holdComposerInsert({ id: "open", scope: "s", text: "open Insert", startedAt: now, storeGen: "g1", seenRev: 11 });
    await advance(1_000);
    const posts = server.posts().length;

    server.answer = () => undefined;
    Object.assign(server, { rev: 3, records: [{ record_id: "r-s", scope: "s", name: "main", draft: "", draft_rev: 1, touched_at: now }], history: [{ history_id: confirmed!.id, record_id: "r-s", text: "confirmed prompt", state: "sent", at: now }] });
    const sync = open(server, true);
    for (const scope of ["s", "clean"]) sync.attach(box(scope).port);
    await advance(120_000);
    await hide();
    await show();
    await advance(60_000);
    equal(server.posts().length, posts, "nothing is sent by itself");
    equal([sync.draftOnlyHere("s"), sync.draftOnlyHere("clean"), readComposerDraft("s").draft!.text], [true, true, "never sent"], "the drafts are only here");
    equal(listComposerHistory({ scope: "s" }).map((entry) => [entry.text, sync.promptOnlyHere(entry)]).sort(), [["confirmed prompt", false], ["pending prompt", true]], "and so is the prompt that it does not have");

    // It is noticed once: what is written from now on is sent, also later.
    for (const text of ["written on", "and on"]) {
      type("s", text);
      // It is read once more before the edit goes out.
      doc.cookie = "";
      await hide();
      doc.cookie = COOKIE;
      await show();
      await advance(20_000);
      equal([kinds(server.posts().at(-1)), readComposerDraft("s").draft!.dirty], [[`draft:${text}`], false], "an edit is sent");
    }
    equal(server.posts().length, posts + 2, "and nothing else");

    // A browser that cannot rewrite its marks must not ask again and again.
    type("clean", "of a later state");
    updateComposerDraftSync("clean", { seenRev: 99, dirty: false });
    const { setItem } = local;
    local.setItem = () => { throw new Error("no room"); };
    const gets = server.gets().length;
    await hide();
    await show();
    await advance(1_000);
    local.setItem = setItem;
    equal(server.gets().length <= gets + 1, true, "one read says it");
  },

  // It happened while this page was open, and the page writes first.
  async "a page that knows a later state than the server reads again"() {
    const server = new Server();
    server.rev = 9;
    const sync = open(server);
    sync.attach(box("s").port);
    await advance(10_000);
    type("s", "written before it heard");
    server.rev = 3;
    server.answer = ({ method, known }) => (method === "POST" && known! > server.rev ? { status: 409 } : undefined);
    await advance(60_000);
    equal([server.posts().length, sync.draftOnlyHere("s"), sync.status().failing], [1, true, false], "once");
    // And once more, before anything was saved.
    type("s", "written since");
    server.rev = 2;
    await advance(60_000);
    equal([server.posts().length, sync.draftOnlyHere("s")], [2, true], "the same again");
    type("s", "written last");
    await advance(20_000);
    equal([server.posts().length, server.posts()[2]!.known, readComposerDraft("s").draft!.dirty], [3, 2, false], "then it goes on");
  },

  // The server lists far more than this browser's storage takes, and longer texts.
  async "the server's whole list is shown, whatever fits in storage"() {
    const server = new Server();
    server.rev = 5;
    server.records = [{ record_id: "r1", scope: "s", name: "main", draft: "", draft_rev: 1, touched_at: now }];
    server.history = serverPrompts("sent", "x".repeat(2_000));
    open(server);
    await advance(10_000);
    equal(countComposerHistory("s"), { session: 1_000, all: 1_000 }, "2 MB of prompts");
    for (let id = 0; id < COMPOSER_HISTORY_MAX_ENTRIES + 20; id += 1) recordComposerHistory(`written here ${id}`, "s", { nowMs: now - id });
    const shown = listComposerHistory({ scope: "s", filter: "session" });
    equal([shown.length, shown[0]!.text, shown.at(-1)!.id], [1_000 + COMPOSER_HISTORY_MAX_ENTRIES, "written here 0", "h999"], "those of this browser do not take the place of any");
    const stored = [...local.map].filter(([key]) => key.startsWith(COMPOSER_HISTORY_PREFIX));
    equal([stored.length, stored.some(([, value]) => value.includes("xxx"))], [COMPOSER_HISTORY_MAX_ENTRIES, false], "storage has its own limit, and none of the server's");
    await advance(3_000);
    equal(server.posts().flatMap(({ ops }) => ops).length, COMPOSER_HISTORY_MAX_ENTRIES, "all that is stored is sent");
  },

  async "Clear deletes what it was asked about, and nothing else"() {
    const server = new Server();
    server.rev = 5;
    server.records = [{ record_id: "r1", scope: "s", name: "main", draft: "", draft_rev: 1, touched_at: now }];
    server.history = serverPrompts();
    open(server);
    await advance(10_000);
    recordComposerHistory("written here", "s");
    const deletions = () => server.posts().flatMap(({ ops }) => ops).filter(({ kind }) => kind === "delete").map(({ history_ids }) => history_ids as string[]);
    const page = listComposerHistory({ scope: "s", filter: "session" }).slice(0, 100);
    equal(clearComposerHistory({ scope: "s", filter: "session", only: new Set(page.map(({ id }) => id)) }), 100, "one page");
    const rest = listComposerHistory({ scope: "s", filter: "session" });
    equal([rest.length, rest[0]!.id], [901, "h99"], "the older ones stay, and are next");
    await advance(1_000);
    equal([deletions().length, [...deletions()[0]!].sort()], [1, page.map(({ id }) => id).sort()], "the server hears of the same ones");

    // All of them, with others that were written here, while the server does not answer.
    server.answer = ({ method }) => (method === "POST" ? "lost" : undefined);
    for (let id = 0; id < COMPOSER_HISTORY_MAX_ENTRIES; id += 1) recordComposerHistory(`more ${id}`, "s", { nowMs: now - id });
    equal(clearComposerHistory({ scope: "s", filter: "session" }), 901 + COMPOSER_HISTORY_MAX_ENTRIES, "more than one deletion holds");
    equal(listComposerHistory({ filter: "all" }), [], "nothing is listed");
    // The page goes: what fits is a part.
    const before = server.posts().length;
    await hide();
    const leaving = server.posts()[before]!;
    equal([leaving.keepalive, leaving.bytes <= 16 * 1024, (leaving.ops[0]!.history_ids as string[]).length], [true, true, 200], "some go with it");
    server.answer = () => undefined;
    open(server, true);
    await advance(10_000);
    equal(listComposerHistory({ filter: "all" }), [], "nor after a reload");
    const sent = deletions().slice(-2);
    equal([sent.map(({ length }) => length), new Set(sent.flat()).size, sent.flat().includes("h999")], [[1_000, 101], 1_101, true], "no deletion is forgotten");
  },

  async "a long prompt that was sent is listed and saved"() {
    const server = new Server();
    open(server).attach(box("s").port);
    await advance(10_000);
    const longest = "\"".repeat(262_144);
    for (const text of ["x".repeat(131_073), longest]) {
      holdComposerInsert({ id: `long-${text.length}`, scope: "s", text, startedAt: now, storeGen: "g1", seenRev: 0 });
      finishComposerInsert({ id: `long-${text.length}`, scope: "s", text, startedAt: now, storeGen: "g1", seenRev: 0 }, "sent");
      await advance(1_000);
    }
    equal(listComposerHistory({ scope: "s" }).map(({ text, state }) => [text.length, state]), [[262_144, "sent"], [131_073, "sent"]], "here");
    equal(server.posts().map(({ ops }) => ops.map(({ kind, text }) => [kind, text!.length])), [[["insert", 131_073]], [["insert", 262_144]]], "and there");
    server.history = [{ history_id: "far", record_id: "", text: `${longest.slice(1)}y`, state: "sent", at: now + 1 }];
    server.rev += 1;
    composerSync()!.hint(`g1.${server.rev}`);
    await advance(0);
    equal(listComposerHistory({ filter: "all" })[0]!.id, "far", "one from another device is listed too");
  },

  async "what the server refused is not sent again after a reload"() {
    const server = new Server();
    open(server);
    await advance(10_000);
    server.results = ({ op_id }) => ({ op_id, status: "full" });
    type("s", "no room");
    recordComposerHistory("no room either", "s");
    await advance(1_000);
    equal(kinds(server.posts()[0]).length, 2, "both were tried");
    server.results = ({ op_id }) => ({ op_id, status: "applied", record_id: "r1", draft_rev: server.rev });
    const sync = open(server, true);
    sync.attach(box("s").port);
    await advance(120_000);
    await hide();
    await show();
    await advance(60_000);
    equal([server.posts().length, sync.draftOnlyHere("s"), sync.promptOnlyHere(listComposerHistory({ scope: "s" })[0]!)], [1, true, true], "it stays here, and says so");
    type("s", "no room");
    await advance(20_000);
    equal(server.posts().length, 1, "the same text is no edit");
    type("s", "shorter");
    await advance(20_000);
    equal([server.posts().slice(1).map((sent) => kinds(sent)), sync.draftOnlyHere("s")], [[["draft:shorter"]], false], "an edit is");
  },

  // The cookie had expired, and the page went before it could ask for another.
  async "removing another session's draft outlives the page"() {
    const server = new Server();
    server.rev = 4;
    server.records = [{ record_id: "r1", scope: "gone", name: "main", draft: "left over", draft_rev: 4, touched_at: now }];
    const listed = () => listComposerHistory({ filter: "all" }).map(({ text }) => text);
    const sync = open(server);
    await advance(10_000);
    sync.removeDraft(listComposerHistory({ filter: "all" })[0]!.draft!, "gone");
    doc.cookie = "";
    await hide();
    equal(server.posts().length, 0, "nothing could be sent");

    open(server, true);
    await advance(0);
    equal(listed(), [], "the reload does not list it again");
    server.answer = ({ method }) => (method === "POST" ? "lost" : undefined);
    await advance(5_000);
    const [first] = server.posts();
    equal(first!.ops.map(({ kind, record_id, base_rev, text }) => [kind, record_id, base_rev, text]), [["draft", "r1", 4, ""]], "it is sent then");
    server.answer = () => undefined;
    open(server, true);
    await advance(10_000);
    equal([server.posts().length, server.posts()[1]!.ops[0]!.op_id], [2, first!.ops[0]!.op_id], "without an answer, again, as the same operation");
    server.records = [];
    open(server, true);
    await advance(60_000);
    equal([server.posts().length, [...local.map.keys()].filter((key) => key.includes("removal"))], [2, []], "and not once it is known");
  },

  async "a draft of a session that is gone is listed below 1,000 newer prompts"() {
    const server = new Server();
    server.rev = 5;
    server.records = [
      { record_id: "r1", scope: "s", name: "main", draft: "", draft_rev: 1, touched_at: now },
      { record_id: "r2", scope: "gone", name: "old", draft: "stranded", draft_rev: 2, touched_at: now - 3_600_000 },
    ];
    server.history = serverPrompts("not_sent");
    open(server);
    await advance(1_000);
    const all = listComposerHistory({ filter: "all" });
    equal([all.length, all.at(-1)!.text, all.at(-1)!.draft?.name], [1_001, "stranded", "old"], "it takes no place from them");
  },

  // Neither had seen a draft of the session when it was written.
  async "after a conflict between two first drafts the box shows the one that stayed"() {
    const server = new Server();
    const sync = open(server);
    const shown = box("s");
    sync.attach(shown.port);
    await advance(1_000);
    for (const [text, status] of [["mine", "conflict"], ["mine again", "applied"]] as const) {
      const theirs = `theirs, not ${text}`;
      server.results = ({ op_id }) => ({ op_id, status, record_id: "r1" });
      server.refresh = true;
      server.answer = ({ method }) => {
        if (method === "POST") server.records = [{ record_id: "r1", scope: "s", name: "main", draft: theirs, draft_rev: server.rev + 1, touched_at: now }];
        return undefined;
      };
      // As written in a page that had no draft yet.
      local.removeItem(composerDraftKey("s"));
      type("s", text);
      shown.state.free = false;
      await advance(20_000);
      equal([readComposerDraft("s").draft!.text, sync.waiting], [text, true], "not while the box is in use");
      shown.state.free = true;
      sync.settle();
      const { text: stored, baseRev, dirty } = readComposerDraft("s").draft!;
      equal([stored, baseRev, dirty, sync.draftOnlyHere("s")], [theirs, server.rev, false, false], "then both devices have the same");
      const posts = server.posts().length;
      await advance(60_000);
      equal(server.posts().length, posts, "and are done");
    }
  },

  // Another tab saved while this one read.
  async "an answer to another tab is newer than what this one read"() {
    const server = new Server();
    server.rev = 5;
    server.records = [{ record_id: "r1", scope: "s", name: "", draft: "old", draft_rev: 5, touched_at: now }];
    const sync = open(server);
    const shown = box("s");
    sync.attach(shown.port);
    await advance(0);
    const { draft } = readComposerDraft("s");
    local.setItem(composerDraftKey("s"), JSON.stringify({ ...draft, text: "from the other tab", savedAt: now + 1, baseRev: 6, seenRev: 6 }));
    sync.settle();
    sync.settle();
    equal(readComposerDraft("s").draft!.text, "from the other tab", "the older one does not replace it");
    Object.assign(server, { rev: 6, records: [{ record_id: "r1", scope: "s", name: "", draft: "from the other tab", draft_rev: 6, touched_at: now }] });
    await advance(0);
    equal([readComposerDraft("s").draft!.text, server.gets().length], ["from the other tab", 2], "it reads again, once");

    // From a backup: the server knows nothing of what it said since.
    Object.assign(server, { rev: 3, records: [{ record_id: "r1", scope: "s", name: "", draft: "from the backup", draft_rev: 3, touched_at: now }] });
    await hide();
    await show();
    await advance(120_000);
    equal([readComposerDraft("s").draft!.text, sync.draftOnlyHere("s"), server.posts().length], ["from the other tab", true, 0], "the text stays here until somebody writes on");
    equal(listComposerHistory({ scope: "s" }).map(({ text, draft: listed }) => [text, listed?.name !== undefined]), [["from the backup", true]], "and the other one is listed");
  },

  async "multibyte POST bodies use UTF-8 bytes for the large-upload timeout"() {
    equal(isLargeComposerBody("a".repeat(256 * 1024)), false, "256 KiB ASCII stays within the small budget");
    equal(isLargeComposerBody("a".repeat(256 * 1024 + 1)), true, "above 256 KiB ASCII takes the large budget");
    // 100,000 CJK chars: 100,000 UTF-16 units (< 256 KiB) but 300,000 UTF-8 bytes (> 256 KiB).
    equal(isLargeComposerBody("\u6f22".repeat(100_000)), true, "multibyte UTF-8 above 256 KiB takes the large budget");
    equal(isLargeComposerBody("\u6f22".repeat(80_000)), false, "240,000 UTF-8 bytes stays within the small budget");
  },

  async "Clear preserves server deletion stamps under storage quota pressure"() {
    const server = new Server();
    server.rev = 5;
    server.records = [{ record_id: "r1", scope: "s", name: "main", draft: "", draft_rev: 1, touched_at: now }];
    server.history = Array.from({ length: 100 }, (_, id) => ({ history_id: `q${id}`, record_id: "r1", text: `quota ${id}`, state: "sent", at: now - 1_000 * (id + 1) }));
    open(server);
    await advance(10_000);
    let quotaWrites = 0;
    const origSetItem = local.setItem.bind(local);
    local.setItem = (key: string, value: string): void => {
      quotaWrites += 1;
      if (quotaWrites > 2 && quotaWrites <= 200) throw new Error("QuotaExceededError");
      origSetItem(key, value);
    };
    try {
      equal(clearComposerHistory({ scope: "s", filter: "session" }), 100, "all 100 cleared despite quota errors");
    } finally {
      local.setItem = origSetItem;
    }
    await advance(1_000);
    const sent = server.posts().flatMap(({ ops }) => ops).filter(({ kind }) => kind === "delete").flatMap(({ history_ids }) => history_ids as string[]);
    equal([sent.length, [...new Set(sent)].sort().length], [100, 100], "every cleared server prompt is still sent for deletion");
  },
};

void (async () => {
  for (const [name, test] of Object.entries(tests)) {
    try { await test(); } catch (error) { throw new Error(`${name}: ${(error as Error).message}`, { cause: error }); }
  }
  console.log("composer sync unit tests: PASS");
})().catch((error: unknown) => { setTimeout(() => { throw error; }); });
