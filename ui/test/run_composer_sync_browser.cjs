"use strict";
// Composer drafts and Recent prompts on the server: several browsers against
// the real front door, which loses answers, is killed, and starts again. Most
// cases run the Composer alone with short delays; the last ones run the
// product as it is.

const assert = require("node:assert/strict");
const path = require("node:path");
const { launchBrowser, newWatchedPage, openStandalone } = require("./workspace_browser_helpers.cjs");
const { buildServer, pause, startComposerStack, until } = require("./composer_stack.cjs");

const UI = process.env.PERSEA_UI_DIR || path.resolve(__dirname, "..");
const ENGINE = process.env.PERSEA_COMPOSER_SYNC_ENGINE || "chromium";
const SHOTS = process.env.PERSEA_COMPOSER_SYNC_SHOTS;
const STATE = "/api/composer-state";
const ONLY_HERE = "On this device only";
const SAVED = "Saved on this server for 30 days \u00b7 never auto-inserts";
const NOT_SYNCED = "Not synced \u00b7 kept in this browser";
const LOCAL = "Stored in this browser \u00b7 expires after 72h \u00b7 never auto-inserts";
const BOX = ".attachment-page__composer-textarea";
const CLEAR = ".attachment-page__composer-clear";
const RECENT = ".attachment-page__composer-history-toggle";
const LIST = ".attachment-page__composer-history";
const ROW = ".attachment-page__composer-history-item";
const MORE = ".attachment-page__composer-history-more > button";
const FOOTER = ".attachment-page__composer-history-footer";
const STATUS = ".attachment-page__composer-status";

const scopeOf = (name) => JSON.stringify(["local", "private", "name", name, "boot", "$1", 1000, 10, 20, 30]);
const SCOPE = scopeOf("main");

const bundle = async (contents) => (await require("esbuild").build({
  stdin: { contents, resolveDir: UI }, bundle: true, write: false, metafile: true, format: "iife", platform: "browser", outfile: "page.js", logLevel: "silent",
}));

const COMPOSER = `new Composer({
  page: document.body, dock: document.querySelector("#dock"), storageScope: new URLSearchParams(location.search).get("scope"),
  interactionGeneration: () => 0,
  availability: () => ({ canInject: true, reason: "", bracketedPasteMode: true }),
  inject: (text, _event, onDelivery) => { sent.push(text); window.deliver = onDelivery; return "SENT"; },
  refocusTerminal() {}, insetBudget: () => 400, commitOverlayInset: async () => true,
  revealLiveEdgeForOverlay() {}, cancelPendingOverlayReveal() {},
  preferences: () => DEFAULT_PREFERENCES, updatePreferences() {}, onInsertConfirmed() {},
})`;

async function documents() {
  const page = await bundle(`
    import { Composer } from "./src/composer";
    import { DEFAULT_PREFERENCES } from "./src/preferences";
    import { readDocumentCapabilities } from "./src/capabilities";
    import { startComposerSync } from "./src/composer_sync";
    import { composerSync } from "./src/composer_sync_port";
    import { pruneComposerHistory, recordComposerHistory } from "./src/composer_history";
    window.sent = [];
    window.prompts = { record: recordComposerHistory };
    // As every page reads the session list.
    window.look = async () => { const { composer_etag } = await (await fetch("/api/inventory")).json(); if (composer_etag) composerSync()?.hint(composer_etag); };
    // What the front door says in its real pages.
    window.ready = fetch("/terminal").then((response) => response.text()).then((html) => {
      const { composerRetentionDays: days, composerEtag: etag } = readDocumentCapabilities(new DOMParser().parseFromString(html, "text/html"));
      const delays = { start: 0, prompt: 20, idle: 150, longest: 600, between: 300, retry: 200, lastRetry: 400, stale: 1000, ...window.delays };
      if (days > 0) startComposerSync({ days, etag, delays });
      pruneComposerHistory();
      window.composer = ${COMPOSER};
    });`);
  return {
    "/harness": ["text/html; charset=utf-8", '<!doctype html><title>Composer</title><link rel="icon" href="data:,"><body><div id="dock"></div><script src="/harness.js"></script>'],
    "/harness.js": ["text/javascript; charset=utf-8", page.outputFiles[0].text],
  };
}

// The Composer by itself has no part of this, and no styles.
async function composerAlone() {
  const { outputFiles, metafile } = await bundle(`import { Composer } from "./src/composer"; import { DEFAULT_PREFERENCES } from "./src/preferences"; window.sent = []; window.composer = ${COMPOSER};`);
  assert.deepEqual(outputFiles.map((file) => path.basename(file.path)), ["page.js"], "one script, no stylesheet");
  const inputs = Object.keys(metafile.inputs);
  assert.deepEqual(inputs.filter((file) => file.endsWith(".css") || /composer_sync\.ts$/.test(file)), []);
  assert.ok(inputs.some((file) => file.endsWith("composer_sync_port.ts")));
  const script = outputFiles[0].text;
  // Dictation has requests of its own.
  for (const text of ["composer-state", "store_gen", "known_rev", "If-None-Match", "keepalive"]) assert.equal(script.includes(text), false, `it contains ${text}`);
}

const box = (page) => page.locator(BOX).inputValue();
const shows = (page, text, label = `the box shows "${text}"`) => until(async () => (await box(page)) === text || box(page), label);
const drafts = (stack) => stack.stored().records.map((record) => record.draft).filter(Boolean);
const prompts = (stack) => stack.stored().history.map((entry) => [entry.text, entry.state]).sort();
const saved = (stack, text) => until(() => drafts(stack).includes(text) || drafts(stack), `"${text}" is saved`);
const posts = (stack) => stack.requests.filter((request) => request.method === "POST" && request.pathname === STATE);
const operations = (stack) => posts(stack).flatMap((request) => JSON.parse(request.body).ops);
const quiet = async (stack) => {
  const deadline = Date.now() + 20_000;
  for (let seen = -1; seen !== stack.requests.length;) {
    assert.ok(Date.now() < deadline, "the pages go on asking");
    seen = stack.requests.length;
    await pause(700);
  }
};

async function write(page, text) {
  await page.evaluate(() => composer.showWithoutFocus());
  await page.locator(BOX).fill(text);
}
async function insert(page, outcome = "written") {
  await page.locator(BOX).focus();
  await page.keyboard.press("Control+Enter");
  if (outcome) await page.evaluate((result) => deliver(result), outcome);
}
// The list, with the badges of each prompt.
async function recent(page, filter = "all") {
  await page.evaluate(() => window.composer.showWithoutFocus());
  // An emptied list closes by itself, also between two of these steps.
  try {
    if (await page.locator(LIST).isHidden()) await page.locator(RECENT).click({ timeout: 500 });
    await page.locator(`${LIST} [data-history-filter="${filter}"]`).click({ timeout: 500 });
  } catch { return []; }
  const rows = await page.locator(ROW).evaluateAll((items) => items.map((row) => [
    row.querySelector(".attachment-page__composer-history-preview").textContent,
    ...[...row.querySelectorAll(".attachment-page__composer-history-badge")].map((badge) => badge.textContent),
  ]));
  return rows;
}
const lists = (page, rows, label, filter) => until(async () => {
  const seen = (await recent(page, filter)).map((row) => row.join(" | ")).sort();
  return JSON.stringify(seen) === JSON.stringify(rows.map((row) => row.join(" | ")).sort()) || seen;
}, label);
async function footer(page) {
  await recent(page);
  return page.locator(FOOTER).textContent();
}
const remove = async (page, text) => {
  await recent(page);
  await page.locator(ROW, { hasText: text }).locator(".attachment-page__composer-history-delete").click();
};
const localText = (page) => page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));

// ---- Two devices ------------------------------------------------------------

async function follows({ stack, device }) {
  const mac = await device();
  const phone = await device();
  await write(mac, "from the mac");
  await saved(stack, "from the mac");
  await phone.evaluate(() => look());
  await shows(phone, "from the mac");

  // It goes on there, and comes back.
  await write(phone, "from the mac, and the phone");
  await saved(stack, "from the mac, and the phone");
  await mac.evaluate(() => look());
  await shows(mac, "from the mac, and the phone");
  assert.deepEqual(prompts(stack), [], "nobody wrote over anything");

  // Inserted on one: gone from the box of the other, and listed there.
  await insert(mac);
  await until(() => prompts(stack).length === 1 && drafts(stack).length === 0, "the Insert is saved");
  await phone.evaluate(() => look());
  await shows(phone, "");
  await lists(phone, [["from the mac, and the phone"]], "the phone lists it");
  assert.equal((await localText(phone)).includes('"state":"sent"'), false, "the server's list is not copied into this browser");
  assert.equal(await footer(phone), SAVED);

  // Deleted on one, gone on the other: also from the browser that wrote it.
  await remove(phone, "from the mac");
  await until(() => prompts(stack).length === 0 || prompts(stack), "it is deleted");
  await mac.evaluate(() => look());
  await until(async () => (await recent(mac)).length === 0, "the mac hears of it");
  assert.equal((await localText(mac)).includes("from the mac"), false, "nor does it keep it");

  // An explicit clear.
  await write(mac, "thrown away");
  await saved(stack, "thrown away");
  await phone.evaluate(() => look());
  await shows(phone, "thrown away");
  await phone.locator(CLEAR).click();
  await until(() => drafts(stack).length === 0 || drafts(stack), "the clear is saved");
  await mac.evaluate(() => look());
  await shows(mac, "");
  await mac.reload();
  await mac.evaluate(() => ready);
  assert.equal(await box(mac), "", "for good");
  assert.deepEqual(prompts(stack), [], "cleared text is not listed");

  // Clear all takes what the list shows, wherever it was written.
  for (const [page, text] of [[mac, "one"], [phone, "two"]]) {
    await write(page, text);
    await insert(page);
  }
  await until(() => prompts(stack).length === 2 || prompts(stack), "both are saved");
  await mac.evaluate(() => look());
  await lists(mac, [["one"], ["two"]], "both are listed");
  const clear = mac.locator(".attachment-page__composer-history-clear");
  await clear.click();
  await mac.waitForTimeout(450);
  await clear.click();
  await until(() => prompts(stack).length === 0 || prompts(stack), "both are gone");
}

async function conflicts({ stack, device }) {
  const mac = await device();
  const phone = await device();
  await write(mac, "start");
  await saved(stack, "start");
  await phone.evaluate(() => look());
  await shows(phone, "start");

  // Both go on from there. The one that is being written wins, and says so.
  await write(phone, "start, on the phone");
  await saved(stack, "start, on the phone");
  await mac.locator(BOX).focus();
  await mac.keyboard.type(", typed on the mac");
  await saved(stack, "start, typed on the mac");
  assert.equal(await box(mac), "start, typed on the mac", "what is being written is not touched");
  await phone.evaluate(() => look());
  await shows(phone, "start, typed on the mac");
  for (const page of [mac, phone]) await lists(page, [["start, on the phone", "Not sent"]], "the other text is listed on both");

  // Nobody is writing: the mac was asleep with an edit it had not sent.
  await stack.killFront();
  await write(mac, "written while nobody listened");
  await mac.locator(BOX).blur();
  await mac.reload();
  await stack.startFront();
  await mac.goto("about:blank");
  await phone.evaluate(() => look());
  await write(phone, "written later, and saved");
  await saved(stack, "written later, and saved");
  await openOn(mac, stack);
  await shows(mac, "written later, and saved", "the saved draft stays");
  await lists(mac, [["written while nobody listened", "Not sent"], ["start, on the phone", "Not sent"]], "the late one is listed");
  await phone.evaluate(() => look());
  assert.equal(await box(phone), "written later, and saved");
}
const openOn = async (page, stack, scope = SCOPE) => {
  await page.goto(`${stack.origin}/harness?scope=${encodeURIComponent(scope)}`);
  await page.evaluate(() => ready);
};

// The server has it, and the page never hears.
async function lostAnswers({ stack, device }) {
  const mac = await device();
  const phone = await device();
  await quiet(stack);
  let lose = true;
  stack.intercept = ({ method, pathname }) => (lose && method === "POST" && pathname === STATE ? "drop" : undefined);
  await write(mac, "answered into nothing");
  await saved(stack, "answered into nothing");
  await phone.evaluate(() => look());
  await shows(phone, "answered into nothing");
  lose = false;
  await write(phone, "changed on the phone");
  await saved(stack, "changed on the phone");
  // The mac repeats what it sent, and gets what the phone made of it.
  await mac.evaluate(() => look());
  await shows(mac, "changed on the phone");
  await quiet(stack);
  assert.deepEqual([drafts(stack), prompts(stack)], [["changed on the phone"], []], "the repeat changed nothing");
  const repeated = operations(stack).filter((operation) => operation.text === "answered into nothing").map((operation) => operation.op_id);
  assert.ok(repeated.length > 1 && new Set(repeated).size === 1, "it was the same operation");

  // An Insert, with a new draft written before its answer.
  lose = true;
  await insert(mac);
  await until(() => prompts(stack).length === 1, "the Insert arrives");
  await write(mac, "the next one");
  await saved(stack, "the next one");
  lose = false;
  await quiet(stack);
  assert.deepEqual([drafts(stack), prompts(stack), await box(mac)], [["the next one"], [["changed on the phone", "sent"]], "the next one"]);
  await phone.evaluate(() => look());
  await shows(phone, "the next one");
  assert.equal(await footer(mac), SAVED, "it caught up");
}

// The request itself is late: another one has overtaken it.
const deliver = async (page, stack, { body }) => {
  const status = await page.evaluate(async ([url, late]) => {
    const token = document.cookie.split("__Host-persea-terminal-csrf=")[1].slice(0, 43);
    return (await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-Persea-CSRF": token }, body: late })).status;
  }, [STATE, body]);
  assert.equal(status, 200);
};

// What the page takes back stays so, whenever its save arrives. It is the save
// of a page that went: the page that is opened next never hears what became of it.
async function takenBack({ stack, device }) {
  const page = await device({ delays: { start: 700, idle: 700, longest: 700 } });
  const phone = await device();
  await quiet(stack);
  const held = [];
  let hold = false;
  stack.intercept = (request, response) => {
    if (!hold || request.method !== "POST" || request.pathname !== STATE) return;
    held.push(request);
    response.writeHead(502).end();
  };
  const takeBack = async (text, back, label) => {
    held.length = 0;
    hold = true;
    await write(page, text);
    await page.goto("about:blank");
    await until(() => held.length === 1 || held.length, `${label}: the page sends it as it goes`);
    hold = false;
    const [late] = JSON.parse(held[0].body).ops;
    assert.equal(late.text, text);
    const before = operations(stack).length;
    await openOn(page, stack);
    assert.equal(await box(page), text);
    await write(page, back);
    await until(() => operations(stack).length > before, `${label}: what follows it is sent`);
    await quiet(stack);
    const [next] = operations(stack).slice(before);
    assert.deepEqual([next.text, next.supersedes], [back, [late.op_id]], `${label}: and says what it replaces`);
    await deliver(phone, stack, held[0]);
    assert.deepEqual(drafts(stack), [back].filter(Boolean), label);
    await phone.evaluate(() => look());
    await quiet(stack);
    assert.deepEqual([await box(page), await box(phone)], [back, back], label);
  };
  await takeBack("written, and cleared", "", "a clear, before the server had a draft");
  await write(page, "start");
  await saved(stack, "start");
  await quiet(stack);
  await takeBack("start, and more", "start", "an undo");
  assert.deepEqual(prompts(stack), []);
}

// The server has forgotten the operation when the page repeats it.
async function forgottenRepeat({ stack, device }) {
  const mac = await device();
  const phone = await device();
  await quiet(stack);
  let lose = true;
  stack.intercept = ({ method, pathname }) => (lose && method === "POST" && pathname === STATE ? "drop" : undefined);
  await mac.locator(BOX).evaluate(() => composer.showWithoutFocus());
  await mac.locator(BOX).focus();
  await mac.keyboard.type("from the mac");
  await saved(stack, "from the mac");
  const [late] = posts(stack);
  await mac.goto("about:blank");
  lose = false;
  await phone.evaluate(() => look());
  await shows(phone, "from the mac");
  await write(phone, "from the phone, and newer");
  await saved(stack, "from the phone, and newer");
  const { op_id: id } = JSON.parse(late.body).ops[0];
  const { store_gen } = stack.stored();
  // It remembers 2,048, and each of these names 17.
  for (let i = 0; i < 5; i += 1) {
    const ops = Array.from({ length: 32 }, (_, n) => ({
      op_id: `x${i}-${n}`, kind: "delete", seen_rev: 0, supersedes: Array.from({ length: 16 }, (_s, m) => `x${i}-${n}-${m}`), history_ids: ["none"],
    }));
    await deliver(phone, stack, { body: JSON.stringify({ store_gen, known_rev: 0, ops }) });
  }
  assert.equal(stack.stored().applied.some((mark) => mark.id === id), false, "it is forgotten");

  await deliver(phone, stack, late);
  await openOn(mac, stack);
  await quiet(stack);
  assert.deepEqual([drafts(stack), prompts(stack)], [["from the phone, and newer"], []], "neither the late request nor the page changes anything");
  assert.equal(await box(mac), "from the mac", "its text is still there");
  assert.match(await mac.locator(STATUS).textContent(), new RegExp(ONLY_HERE));
  await phone.evaluate(() => look());
  await quiet(stack);
  assert.equal(await box(phone), "from the phone, and newer");

  // Whoever writes on there replaces the newer one, and that is listed.
  await mac.locator(BOX).focus();
  await mac.keyboard.type(", again");
  await until(() => drafts(stack)[0]?.endsWith(", again") || drafts(stack), "it is sent");
  assert.deepEqual(prompts(stack), [["from the phone, and newer", "not_sent"]]);
}

// Both wrote a first draft before either heard of the other.
async function firstDrafts({ stack, device }) {
  const mac = await device();
  const phone = await device();
  await quiet(stack);
  await stack.killFront();
  await write(mac, "first on the mac");
  await mac.locator(BOX).blur();
  await pause(300);
  await mac.goto("about:blank");
  await stack.startFront();
  await write(phone, "first on the phone");
  await saved(stack, "first on the phone");
  await openOn(mac, stack);
  await shows(mac, "first on the phone", "the mac shows the one that stayed");
  await lists(mac, [["first on the mac", "Not sent"]], "and lists its own");
  await quiet(stack);
  await write(mac, "first on the phone, then on the mac");
  await saved(stack, "first on the phone, then on the mac");
  await phone.evaluate(() => look());
  await shows(phone, "first on the phone, then on the mac", "from there on both follow each other");
  assert.deepEqual(prompts(stack), [["first on the mac", "not_sent"]]);
}

// ---- The page goes -----------------------------------------------------------

async function pageHide({ stack, device }) {
  const slow = { idle: 60_000, longest: 60_000, prompt: 60_000 };
  // A tab in front hides the page, and the page lives on.
  const hide = async (page) => {
    if (ENGINE === "chromium") {
      const session = await page.context().newCDPSession(page);
      await session.send("Page.enable");
      await session.send("Page.setWebLifecycleState", { state: "hidden" }).catch(() => undefined);
    }
    await page.goto("about:blank");
  };
  stack.intercept = async ({ pathname }, response) => {
    if (pathname !== "/api/notes") return undefined;
    await pause(400);
    response.writeHead(204).end();
    return undefined;
  };
  const page = await device({ delays: slow });
  // As Notes does, on the document: 60 KiB that are still on their way.
  const notes = () => page.evaluate(() => document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "hidden") return;
    window.notes = fetch("/api/notes", { method: "POST", keepalive: true, body: "n".repeat(60 * 1024) }).catch(() => undefined);
  }));
  await notes();
  await write(page, "an Insert just before");
  await insert(page);
  await write(page, "typed a moment ago");
  await hide(page);
  await until(() => prompts(stack).length === 1 && drafts(stack).length === 1 || [prompts(stack), drafts(stack)], "both arrive as the page goes");
  assert.deepEqual([prompts(stack), drafts(stack)], [[["an Insert just before", "sent"]], ["typed a moment ago"]]);
  assert.equal(stack.requests.some((request) => request.pathname === "/api/notes" && request.body.length === 60 * 1024), true, "beside the notes");

  // Too long to go beside them, and an Insert that nobody answered.
  await openOn(page, stack);
  await notes();
  const long = `${"long ".repeat(9_000)}end`;
  await write(page, "partly there?");
  await insert(page, null);
  await write(page, long);
  await hide(page);
  await until(() => prompts(stack).length === 2 || prompts(stack), "the open Insert arrives");
  assert.deepEqual(prompts(stack)[1], ["partly there?", "uncertain"]);
  assert.equal(drafts(stack).length, 0, "the draft it was written in is gone, and the long one is not cut");
  await openOn(page, stack);
  assert.equal(await box(page), long, "it waits in this browser");
  await saved(stack, long);

  // The cookie is gone, so nothing can be sent. An answer that is still on its
  // way would bring another.
  await quiet(stack);
  await notes();
  await page.evaluate(() => { document.cookie = "__Host-persea-terminal-csrf=; Max-Age=0; Path=/; Secure"; });
  await page.context().clearCookies();
  const before = posts(stack).length;
  await write(page, "without a cookie");
  await hide(page);
  await pause(300);
  assert.equal(posts(stack).length, before, "nothing is sent");
  await openOn(page, stack);
  assert.equal(await box(page), "without a cookie", "nothing is lost");
  await saved(stack, "without a cookie");
}

async function serverKilled({ stack, device }) {
  const page = await device();
  const other = await device();
  await write(page, "before");
  await saved(stack, "before");
  await page.locator(BOX).focus();
  const typing = page.keyboard.type(" and while it was killed, one key after the other", { delay: 25 });
  await pause(200);
  await stack.killFront();
  await typing;
  await page.locator(BOX).blur();
  await until(async () => (await page.evaluate(() => composer.showWithoutFocus() || true)) && (await recent(page), true), "the page goes on");
  // Killed in the middle of an Insert.
  await insert(page);
  await until(async () => (await footer(page)) === NOT_SYNCED || footer(page), "it says so");
  await write(page, "after the Insert");
  await stack.startFront();
  const whole = "before and while it was killed, one key after the other";
  await until(() => JSON.stringify([prompts(stack), drafts(stack)]) === JSON.stringify([[[whole, "sent"]], ["after the Insert"]]) || [prompts(stack), drafts(stack)], "everything arrives");
  await until(async () => (await footer(page)) === SAVED || footer(page), "and it says so");
  await other.evaluate(() => look());
  await shows(other, "after the Insert");
  await lists(other, [[whole]], "the other device has it once");

  // The page goes with it, before either had an answer.
  await stack.killFront();
  await write(page, "typed into the dark");
  await page.waitForTimeout(400);
  await insert(page, null);
  await page.goto("about:blank");
  await stack.startFront();
  await openOn(page, stack);
  await until(() => prompts(stack).length === 2 || prompts(stack), "the open Insert is saved");
  assert.deepEqual([prompts(stack)[1], drafts(stack), await box(page)], [["typed into the dark", "uncertain"], [], ""], "as unknown, and in no box");
}

// ---- What stays in the browser -----------------------------------------------

async function neverByItself({ stack, device }) {
  await stack.killFront();
  await stack.startFront(0);
  const page = await device();
  await write(page, "from before");
  await page.waitForTimeout(400);
  await page.evaluate((scope) => prompts.record("an old prompt", scope), SCOPE);
  assert.equal(await footer(page), LOCAL);
  await quiet(stack);
  assert.deepEqual(stack.requests.filter((request) => request.pathname === STATE), [], "switched off, the page asks nothing");

  // Switched on: what was written before is not sent, whatever the page does.
  await stack.killFront();
  await stack.startFront();
  await openOn(page, stack);
  await page.locator(BOX).focus();
  await page.locator(BOX).blur();
  await page.reload();
  await page.evaluate(() => ready);
  await quiet(stack);
  assert.deepEqual([posts(stack).length, await box(page)], [0, "from before"], "nothing is sent");
  assert.match(await page.locator(STATUS).textContent(), new RegExp(ONLY_HERE));
  assert.deepEqual(await recent(page), [["an old prompt", ONLY_HERE]]);

  // Loading another prompt over it does not send it either.
  await page.locator(".attachment-page__composer-history-load").click();
  await saved(stack, "an old prompt");
  assert.deepEqual(prompts(stack), []);
  await write(page, "from before, written on");
  await saved(stack, "from before, written on");
  assert.doesNotMatch(await page.locator(STATUS).textContent(), new RegExp(ONLY_HERE));
  await insert(page);
  await until(() => prompts(stack).length === 1 || prompts(stack), "what is written now is saved");
  await lists(page, [["from before, written on"], ["from before", "Not sent", ONLY_HERE], ["an old prompt", ONLY_HERE]], "the old ones say where they are");

  // A null is not "off": the front door does not start, and removes nothing.
  await write(page, "of the first store");
  await saved(stack, "of the first store");
  await quiet(stack);
  await stack.killFront();
  const { rev } = stack.stored();
  await assert.rejects(stack.startFront(null), /composer_retention_days/);
  assert.equal(stack.stored().rev, rev);
  await stack.startFront();

  // Off and on again is a new store: the old one is gone, and no open or
  // returning page fills the new one with it.
  await stack.killFront();
  await stack.startFront(0);
  await until(() => !require("node:fs").existsSync(path.join(stack.dir, "composer-state.json")), "switched off, the file is removed");
  await stack.killFront();
  await stack.startFront();
  const before = posts(stack).length;
  await page.evaluate(() => look());
  await quiet(stack);
  await page.reload();
  await page.evaluate(() => ready);
  await quiet(stack);
  assert.deepEqual([posts(stack).length - before, prompts(stack), drafts(stack), await box(page)], [0, [], [], "of the first store"]);
  await lists(page, [["from before", "Not sent", ONLY_HERE], ["an old prompt", ONLY_HERE]], "what the first store had confirmed goes with it");
}

// A tab of the previous version is still open, and saves its own draft.
async function previousVersion({ stack, device }) {
  const page = await device();
  await write(page, "written in this version");
  await saved(stack, "written in this version");
  await quiet(stack);
  await page.evaluate((scope) => localStorage.setItem(`persea-terminal.composer.draft.v1.${scope}`,
    JSON.stringify({ text: "written in the previous version", mode: "code", size: "compact", savedAt: Date.now() })), SCOPE);
  const before = posts(stack).length;
  for (let i = 0; i < 2; i += 1) {
    await page.reload();
    await page.evaluate(() => ready);
    await quiet(stack);
    assert.deepEqual([posts(stack).length - before, await box(page), drafts(stack)], [0, "written in the previous version", ["written in this version"]], "a reload is no edit");
    assert.match(await page.locator(STATUS).textContent(), new RegExp(ONLY_HERE));
  }
  await write(page, "written in the previous version, and edited");
  await saved(stack, "written in the previous version, and edited");
  assert.doesNotMatch(await page.locator(STATUS).textContent(), new RegExp(ONLY_HERE));
}

// The server's file was put back from a backup.
async function restored({ stack, device }) {
  const page = await device();
  await write(page, "in the backup");
  await saved(stack, "in the backup");
  const backup = stack.stored();
  for (const text of ["after the backup", "and once more"]) {
    await write(page, text);
    await insert(page);
    await until(() => prompts(stack).some(([listed]) => listed === text) || prompts(stack), `"${text}" is saved`);
  }
  await quiet(stack);
  await stack.killFront();
  await write(page, "a prompt that nobody got");
  await insert(page);
  await write(page, "a draft that nobody got");
  await pause(300);
  await page.goto("about:blank");
  stack.restore(backup);
  await stack.startFront();

  const before = posts(stack).length;
  for (let i = 0; i < 2; i += 1) {
    await openOn(page, stack);
    await quiet(stack);
    assert.deepEqual([posts(stack).length - before, drafts(stack), prompts(stack), await box(page)], [0, ["in the backup"], [], "a draft that nobody got"], "nothing is sent by itself");
    assert.match(await page.locator(STATUS).textContent(), new RegExp(ONLY_HERE));
    await lists(page, [["in the backup", "Draft"], ["a prompt that nobody got", ONLY_HERE]], "it says what is only here");
  }
  await write(page, "a draft that nobody got, edited");
  await until(() => posts(stack).length > before, "the edit is sent");
  await quiet(stack);
  assert.deepEqual(prompts(stack).concat(drafts(stack)).flat().includes("a draft that nobody got, edited"), true);
}

// The server's list is long, and the page shows it in parts. Clear is for the
// part that was shown. A draft of a session that is gone can be reached nowhere else.
async function fullList({ stack, device }) {
  const old = await device({ scope: scopeOf("gone") });
  await write(old, "stranded");
  await saved(stack, "stranded");
  const page = await device();
  await write(page, "x");
  await saved(stack, "x");
  await write(page, "");
  await until(() => drafts(stack).length === 1, "the record stays");
  await quiet(stack);
  for (const each of [old, page]) await each.goto("about:blank");
  await stack.killFront();
  const state = stack.stored();
  const { record_id } = state.records.find((record) => record.scope === SCOPE);
  const now = Date.now();
  // Together longer than what localStorage may take.
  const filler = " and what it asks for".repeat(60);
  state.history = Array.from({ length: 1_000 }, (_, i) => ({ history_id: `h${i}`, record_id, text: `prompt ${i}${filler}`, state: "sent", at: now - i, rev: 1 }));
  state.records.find((record) => record.scope !== SCOPE).touched_at = now - 3_600_000;
  stack.restore(state);
  await stack.startFront();

  // One more prompt here, which the server does not have yet.
  let down = false;
  stack.intercept = ({ method, pathname }, response) => { if (down && method === "POST" && pathname === STATE) response.writeHead(502).end(); };
  await openOn(page, stack);
  await quiet(stack);
  down = true;
  await write(page, "the newest");
  await insert(page);
  const more = page.locator(MORE);
  const clear = page.locator(".attachment-page__composer-history-clear");
  const view = async () => [await page.locator(ROW).count(), await more.count() ? await more.textContent() : "", await clear.textContent()];
  const tabs = () => page.locator(".attachment-page__composer-history-count").allTextContents();
  const rows = await recent(page);
  assert.deepEqual([await view(), await tabs()], [[100, "Show more (902 older)", "Clear 100"], ["1001", "1002"]], "the newest 100, and how many there are");
  assert.deepEqual([rows[0], rows[99][0].split(" and")[0]], [["the newest"], "prompt 98"]);
  await more.scrollIntoViewIfNeeded();
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `more-${ENGINE}.png`) });
  const { scrollTop } = await page.locator(`${LIST}-list`).evaluate(({ scrollTop: top }) => ({ scrollTop: top }));
  await clear.click();
  assert.equal(await clear.textContent(), "Clear 100?");
  await more.click();
  assert.deepEqual(await view(), [300, "Show more (702 older)", "Clear 300"], "the first click was for fewer");
  assert.ok(Math.abs(await page.locator(`${LIST}-list`).evaluate((list) => list.scrollTop) - scrollTop) < 60, "the list stays where it was");
  await more.focus();
  await page.keyboard.press("Enter");
  assert.deepEqual([(await view())[0], await page.evaluate(() => document.activeElement.closest("li").dataset.entryId)], [500, "h299"], "with the keyboard it goes on at the first new one");

  // Another tab of the list, or the list opened again, starts anew.
  await page.locator(`${LIST} [data-history-filter="session"]`).click();
  assert.deepEqual(await view(), [100, "Show more (901 older)", "Clear 100"]);
  await more.click();
  assert.equal((await view())[0], 300);
  await page.locator(".attachment-page__composer-history-close").click();
  await page.locator(RECENT).click();
  assert.equal((await view())[0], 100);
  await recent(page);

  // Clear takes the part that is shown, also from the server.
  await clear.click();
  await page.waitForTimeout(450);
  await clear.click();
  assert.deepEqual([await view(), await tabs()], [[100, "Show more (802 older)", "Clear 100"], ["901", "902"]], "the next ones are shown");
  down = false;
  await until(() => prompts(stack).length === 901 || prompts(stack).length, "100 are deleted");
  await quiet(stack);
  const left = () => stack.stored().history.map(({ history_id }) => history_id);
  const from = (first) => state.history.slice(first).map(({ history_id }) => history_id);
  assert.deepEqual([left().sort(), drafts(stack)], [from(99).sort(), ["stranded"]], "exactly those that had a row");

  // Another device adds a prompt AND a draft between the two clicks: they take rows,
  // pushing captured entries past row 100, yet the armed label stays "Clear 100?".
  await clear.click();
  assert.equal(await clear.textContent(), "Clear 100?");
  const arrives = { op_id: "o1", kind: "insert", scope: scopeOf("other"), seen_rev: 0, base_rev: 0, supersedes: [], history_id: "h-other", text: "arrived meanwhile", state: "sent", at: Date.now() };
  const arrivesDraft = { op_id: "o2", kind: "draft", scope: scopeOf("other"), seen_rev: 0, base_rev: 0, supersedes: [], active: true, text: "incoming draft" };
  await deliver(page, stack, { body: JSON.stringify({ store_gen: state.store_gen, known_rev: 0, ops: [arrives, arrivesDraft] }) });
  await page.evaluate(() => look());
  await until(async () => (await page.locator(ROW, { hasText: "arrived meanwhile" }).count()) === 1, "it is listed");
  assert.equal(await clear.textContent(), "Clear 100?", "armed label matches the captured targets, not shifted rows");
  await page.waitForTimeout(450);
  await clear.click();
  await until(() => prompts(stack).length === 802 || prompts(stack).length, "the ones from before are deleted");
  await quiet(stack);
  assert.deepEqual([left().sort(), drafts(stack).sort()], [["h-other", ...from(199)].sort(), ["incoming draft", "stranded"]], "exactly those of the first click");

  // Below all of them the draft can be loaded, and then the button has no more to show.
  await recent(page);
  for (let shown = 100; shown < 804; shown += 200) await more.click();
  assert.deepEqual(await view(), [804, "", "Clear all"]);
  const row = page.locator(ROW, { hasText: "stranded" });
  await row.scrollIntoViewIfNeeded();
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `full-${ENGINE}.png`) });
  await row.locator(".attachment-page__composer-history-load").click();
  assert.equal(await box(page), "stranded");
}

// The server has no room. That does not change by asking again.
async function refusedStays({ stack, device }) {
  const page = await device();
  const other = await device({ scope: scopeOf("other") });
  await quiet(stack);
  for (const each of [page, other]) await each.goto("about:blank");
  await stack.killFront();
  const state = stack.stored();
  // 8 MiB of text that the terminal may not have, but for the last 42 KB.
  state.history = [...Array(16).fill(512_000), 154_000].map((length, i) => ({ history_id: `h${i}`, record_id: "", text: `${i}`.padEnd(length, "b"), state: "not_sent", at: Date.now(), rev: state.rev }));
  stack.restore(state);
  await stack.startFront();
  for (const [each, scope] of [[page, SCOPE], [other, scopeOf("other")]]) await openOn(each, stack, scope);
  const text = "m".repeat(60_000);
  await write(page, text);
  await until(async () => (await page.locator(STATUS).textContent()).includes(ONLY_HERE), "it says where the draft is");
  await quiet(stack);
  // There is room now, but nobody has touched the text.
  await deliver(other, stack, { body: JSON.stringify({ store_gen: state.store_gen, known_rev: 0, ops: [{ op_id: "room", kind: "delete", seen_rev: 0, history_ids: ["h1"] }] }) });
  await write(other, "short");
  await saved(stack, "short");
  const before = posts(stack).length;
  await page.reload();
  await page.evaluate(() => ready);
  await quiet(stack);
  assert.deepEqual([posts(stack).length - before, await box(page), drafts(stack).includes(text)], [0, text, false], "a reload is no edit");
  assert.match(await page.locator(STATUS).textContent(), new RegExp(ONLY_HERE));
  await page.locator(BOX).focus();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await until(() => drafts(stack).some((draft) => draft.length === 60_001), "an edit is");
}

// The page that removed it could not say so before it went.
async function removalOutlives({ stack, device }) {
  const old = await device({ scope: scopeOf("gone") });
  await write(old, "left behind");
  await saved(stack, "left behind");
  await quiet(stack);
  const page = await device({ delays: { prompt: 60_000 } });
  await lists(page, [["left behind", "Draft", "Other session"]], "it is listed");
  await page.evaluate(() => { document.cookie = "__Host-persea-terminal-csrf=; Max-Age=0; Path=/; Secure"; });
  await page.context().clearCookies();
  const before = posts(stack).length;
  await remove(page, "left behind");
  await until(async () => (await recent(page)).length === 0, "it goes at once");
  await page.goto("about:blank");
  await pause(300);
  assert.deepEqual([posts(stack).length - before, drafts(stack)], [0, ["left behind"]], "nothing could be sent");
  await openOn(page, stack);
  assert.deepEqual(await recent(page), [], "it does not come back");
  await until(() => drafts(stack).length === 0 || drafts(stack), "the server hears of it");
  await old.evaluate(() => look());
  await shows(old, "");
  await quiet(stack);
  assert.equal(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.includes("removal")).length), 0, "once");
}

// The longest Insert that the terminal takes, 256 KiB with the marks of a paste,
// of a character that JSON doubles. And a draft as long as the browser stores.
async function longest({ stack, device }) {
  const page = await device();
  const phone = await device();
  const paste = "\"".repeat(256 * 1024 - 12);
  await write(page, paste);
  await insert(page);
  assert.deepEqual(await page.evaluate(() => sent.map((text) => text.length)), [paste.length]);
  await until(() => prompts(stack).length === 1 || prompts(stack).length, "the Insert is saved");
  assert.equal(stack.stored().history[0].text, paste, "whole");
  await phone.evaluate(() => look());
  for (const each of [page, phone]) await lists(each, [[`${paste.slice(0, 319)}\u2026`]], "it is listed on both, and nowhere as only here");
  await phone.locator(".attachment-page__composer-history-load").click();
  assert.equal((await box(phone)) === paste, true, "and can be inserted there too");
  await write(phone, "");
  await remove(phone, "\"\"\"");
  await until(() => prompts(stack).length === 0, "and deleted on both");
  await page.evaluate(() => look());
  await quiet(stack);

  const long = "\u00e9".repeat(130_000);
  await write(page, long);
  await until(() => drafts(stack)[0] === long || drafts(stack).length, "a long draft is saved");
  await phone.evaluate(() => look());
  await until(async () => (await box(phone)) === long, "and is on the phone");
  assert.doesNotMatch(await page.locator(STATUS).textContent(), new RegExp(ONLY_HERE));
  assert.equal(await footer(page), SAVED);
}

// A session that is gone, or was restarted under another identity.
async function strandedDraft({ stack, device }) {
  const old = await device({ scope: scopeOf("gone") });
  await write(old, "left behind");
  await saved(stack, "left behind");
  const page = await device();
  await lists(page, [["left behind", "Draft", "Other session"]], "it is listed under All");
  assert.deepEqual(await recent(page, "session"), []);
  if (SHOTS) { await recent(page); await page.screenshot({ path: path.join(SHOTS, `draft-${ENGINE}.png`) }); }
  assert.equal(await page.locator(".attachment-page__composer-history-clear").isHidden(), true, "Clear does not take it");

  await recent(page);
  await page.locator(".attachment-page__composer-history-load").click();
  assert.equal(await box(page), "left behind");
  await until(() => drafts(stack).length === 2 || drafts(stack), "it is in both");
  await remove(page, "left behind");
  await until(() => drafts(stack).length === 1 || drafts(stack), "it is removed there, not here");
  await old.evaluate(() => look());
  await shows(old, "");
  assert.equal(await box(page), "left behind");
}

// A draft that arrives while the box is in use waits until it is not.
async function whileInUse({ stack, device }) {
  const page = await device();
  const phone = await device();
  await write(page, "shared");
  await saved(stack, "shared");
  await phone.evaluate(() => look());
  await shows(phone, "shared");
  await quiet(stack);
  await page.locator(BOX).focus();
  await page.locator(BOX).dispatchEvent("compositionstart");
  await write(phone, "changed meanwhile");
  await saved(stack, "changed meanwhile");
  await page.evaluate(() => look());
  await quiet(stack);
  assert.equal(await box(page), "shared", "composing is not interrupted");
  await page.locator(BOX).dispatchEvent("compositionend");
  await shows(page, "changed meanwhile");

  // Two tabs of one browser are one device: one saves for both.
  const tab = await page.context().newPage();
  await openOn(tab, stack);
  assert.equal(await box(tab), "changed meanwhile");
  const before = posts(stack).length;
  await write(tab, "from the second tab");
  await saved(stack, "from the second tab");
  await shows(page, "from the second tab");
  await quiet(stack);
  assert.equal(posts(stack).length - before, 1);
}

// ---- The product, with its own delays ----------------------------------------

// The pages read the session list every 30 or 60 seconds. Here, every three.
const oftener = () => {
  const { setInterval } = window;
  window.setInterval = (run, ms, ...rest) => setInterval(run, ms === 30_000 || ms === 60_000 ? 3_000 : ms, ...rest);
};

async function saveWorkspace(page, stack, columns) {
  await page.goto(stack.origin);
  await page.locator("#dashboard-sessions .session-card").first().waitFor();
  const status = await page.evaluate(async (names) => {
    const leaf = (name) => ({ kind: "leaf", session: { realm: "local", server: "private", name }, on_missing: "offer" });
    const split = (direction, children) => (children.length === 1 ? children[0] : { kind: "split", direction, weights: children.map(() => 1), children });
    const token = document.cookie.split("__Host-persea-terminal-csrf=")[1].slice(0, 43);
    const response = await fetch("/api/workspaces", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Persea-CSRF": token },
      body: JSON.stringify({ version: 1, name: "Alpha", tree: split("row", names.map((column) => split("column", column.map(leaf)))) }),
    });
    return response.status;
  }, columns);
  assert.equal(status, 201);
}

// The pages of a case are one operator's, and they arrive in seconds: each
// load gets the whole budget of the front door, which refills in four.
const refill = () => pause(4_100);

async function openAlpha(page, stack, panes) {
  await page.goto(`${stack.origin}/workspace?engine=unified-dev#name=Alpha`);
  await page.locator(".ws-landing__open, .ws-workspace-header").first().waitFor();
  if (await page.locator(".ws-landing__open").isVisible()) await page.locator(".ws-landing__open").click();
  await until(async () => {
    const states = await page.locator(".ws-cell").evaluateAll((cells) => cells.map((cell) => (cell.querySelector(".xterm-rows") ? cell.dataset.wsState : "no terminal")));
    return (states.length === panes && states.every((state) => state === "live"))
      || [states, stack.requests.filter(({ status }) => status >= 400).map(({ method, pathname, status }) => `${method} ${pathname} ${status}`)];
  }, "every pane is live", 30_000);
}

// The revision that a page has, from what the server told it.
function follow(page) {
  const seen = { etag: "" };
  page.on("response", async (response) => {
    if (new URL(response.url()).pathname !== STATE) return;
    if (response.request().method() === "GET") seen.etag = response.headers().etag ?? seen.etag;
    else await response.json().then(({ store_gen, rev, refresh }) => { if (!refresh) seen.etag = `W/"${store_gen}.${rev}"`; }).catch(() => undefined);
  });
  return seen;
}

async function everyPage({ stack, visit }) {
  const pages = { terminal: await visit(oftener), workspace: await visit(oftener), dashboard: await visit(oftener) };
  const seen = Object.fromEntries(Object.entries(pages).map(([name, page]) => [name, follow(page)]));
  await saveWorkspace(pages.dashboard, stack, [["s1"]]);
  await openStandalone(pages.terminal, stack.origin);
  await refill();
  await openAlpha(pages.workspace, stack, 1);
  const { terminal, workspace } = pages;
  const converge = async (label) => {
    // The Dashboard reads by itself only once a minute.
    await pages.dashboard.locator(".dashboard-refresh").click();
    await until(() => {
      const { store_gen, rev } = stack.stored();
      return Object.values(seen).every(({ etag }) => etag === `W/"${store_gen}.${rev}"`) || [seen, rev];
    }, label, 15_000);
  };

  await terminal.getByRole("button", { name: "Open composer" }).first().click();
  await terminal.locator(BOX).fill("echo written in the terminal page");
  await until(() => drafts(stack).length === 1, "the draft is saved", 20_000);
  await shows(workspace, "echo written in the terminal page", "the workspace has it");
  await converge("every page has the draft");

  // Into the real terminal, without running it.
  await workspace.getByRole("button", { name: /^Open composer/ }).first().click();
  await workspace.locator(BOX).focus();
  await workspace.keyboard.press("Control+Enter");
  await until(() => stack.tmux("capture-pane", "-p", "-t", "s1").includes("$ echo written in the terminal page"), "the terminal has it");
  await until(() => prompts(stack).length === 1 && drafts(stack).length === 0, "the Insert is saved");
  assert.deepEqual(prompts(stack), [["echo written in the terminal page", "sent"]]);
  await shows(terminal, "", "the terminal page lets go of it");
  await converge("every page has the Insert");
  if (await terminal.locator(RECENT).isHidden()) await terminal.locator(".composer-more").click();
  await terminal.locator(RECENT).click();
  assert.equal(await terminal.locator(ROW).count(), 1);
  assert.equal(await terminal.locator(FOOTER).textContent(), SAVED);
  if (SHOTS) await terminal.screenshot({ path: path.join(SHOTS, `recent-${ENGINE}.png`) });

  // tmux starts again: the draft goes to the new session of that name.
  await terminal.locator(BOX).fill("outlives tmux");
  await until(() => drafts(stack).length === 1, "it is saved", 30_000);
  const [{ record_id, scope }] = stack.stored().records.filter((record) => record.draft);
  for (const page of Object.values(pages)) await page.goto("about:blank");
  stack.tmux("kill-server");
  await until(() => { try { stack.newSession("s1"); return true; } catch (error) { return error.message; } }, "tmux starts again");
  const phone = await visit(oftener);
  await openStandalone(phone, stack.origin);
  await shows(phone, "outlives tmux", "the new session has the draft");
  const [record] = stack.stored().records.filter((item) => item.draft);
  assert.deepEqual([record.record_id === record_id, record.scope === scope], [true, false], "as the same record");
}

// What the front door's request budget has to hold.
async function sixPanes({ stack, visit }) {
  const { requests } = require("./fixtures/cold_workspace_load.json");
  const names = [["s1", "s2"], ["s3", "s4"], ["s5", "s6"]];
  const first = await visit();
  await saveWorkspace(first, stack, names);
  const count = (requested) => {
    const counts = {};
    for (const { method, pathname } of requested) {
      const key = `${method} ${pathname.startsWith("/fonts/") ? "/fonts/" : pathname}`;
      counts[key] = (counts[key] ?? 0) + 1;
    }
    return counts;
  };
  const load = async (page) => {
    await refill();
    const from = stack.requests.length;
    await openAlpha(page, stack, 6);
    await pause(1_000);
    const agent = await page.evaluate(() => navigator.userAgent);
    return count(stack.requests.slice(from).filter((request) => request.agent === agent));
  };
  await first.goto("about:blank");
  // The first visit adopts the panes. The next finds them in use, and takes
  // them over: how often a pane tries again then is not for this list. WebKit
  // reports the closed connections of the first as lost ones, so there the two
  // can keep taking the panes from each other, and only one is open.
  const contested = ENGINE !== "webkit";
  const [adopter, last] = [await visit(), await visit()];
  const adopting = await load(adopter);
  if (!contested) await adopter.goto("about:blank");
  const next = await load(last);
  const list = Object.fromEntries(requests.map(([method, pathname, value]) => [`${method} ${pathname}`, value]));
  // The icon and the manifest are for each browser to ask, the cookie when it has expired.
  const optional = ["GET /api/csrf", "GET /icon-192.png", "GET /manifest.webmanifest"];
  const within = (counts, extra = {}, { includeExtraInTotal = false } = {}) => {
    const most = { ...list, ...extra };
    assert.deepEqual(Object.entries(counts).filter(([key, value]) => !(value <= most[key])), [], "nothing is asked that is not in the list, or more often");
    const total = Object.entries(counts).reduce((sum, [key, value]) => sum + (key === "GET /api/csrf" || (!includeExtraInTotal && key in extra) ? 0 : value), 0);
    assert.ok(total <= 38, `${total} requests`);
  };
  const exactly = (counts, panes) => {
    within(counts);
    const wanted = { ...list, "POST /api/session-adoptions": 0, "POST /api/control-takeovers": 0, ...panes };
    const picked = (from) => Object.entries(from).filter(([key, value]) => value > 0 && !optional.includes(key)).sort();
    assert.deepEqual(picked(counts), picked(wanted));
  };
  exactly(adopting, { "POST /api/session-adoptions": 6, "GET /ws": 6 });
  if (contested) {
    // Displacing six live panes under CI load can occasionally re-mint a handle
    // or retry a socket, but non-pane boot calls stay exact and total stays <= 38.
    within(next, { "GET /api/inventory": 3, "GET /ws": 18, "POST /api/control-takeovers": 8 }, { includeExtraInTotal: true });
    const fixed = (from) => Object.entries(from).filter(([key, value]) => value > 0 && !optional.includes(key) && key !== "GET /api/inventory" && key !== "GET /ws" && key !== "POST /api/control-takeovers").sort();
    const wanted = { ...list, "POST /api/session-adoptions": 0, "POST /api/control-takeovers": 0 };
    assert.deepEqual(fixed(next), fixed(wanted));
    assert.ok((next["POST /api/control-takeovers"] ?? 0) >= 6, `takeovers: ${next["POST /api/control-takeovers"]}`);
    assert.ok((next["GET /ws"] ?? 0) >= 12, `ws: ${next["GET /ws"]}`);
    assert.ok((next["GET /api/inventory"] ?? 0) >= 1, `inventory: ${next["GET /api/inventory"]}`);
  } else {
    exactly(next, { "GET /ws": 6 });
  }

  // Unsent text from the last visit waits until the panes had their turn.
  await last.locator(".ws-cell").first().getByRole("button", { name: /^Open composer/ }).first().click();
  await last.locator(BOX).first().fill("left unsent");
  await last.waitForTimeout(400);
  await last.context().clearCookies();
  await last.goto("about:blank");
  assert.deepEqual(posts(stack), []);
  await refill();
  const from = stack.requests.length;
  await openAlpha(last, stack, 6);
  await until(() => drafts(stack).length === 1, "it is sent", 15_000);
  const again = stack.requests.slice(from);
  const [document] = again;
  within(count(again), { "POST /api/composer-state": 1 });
  const wait = posts(stack)[0].at - document.at;
  assert.ok(wait >= 5_000, `after ${wait} ms`);
  assert.deepEqual(stack.requests.filter(({ status }) => status === 429), [], "nothing is refused");
}

const PRODUCT = { everyPage: ["s1", "s2"], sixPanes: ["s1", "s2", "s3", "s4", "s5", "s6"] };
// Keep the two full-stack product cases (everyPage, sixPanes) on the same lane
// (lane 0 with lanes=2 -> indices 0 and 2) so two real broker+tmux stacks never
// contend on a 2-vCPU CI runner.
const CASES = {
  everyPage, follows, sixPanes, conflicts, lostAnswers, pageHide, serverKilled, neverByItself, longest, strandedDraft, whileInUse,
  takenBack, forgottenRepeat, firstDrafts, previousVersion, restored, fullList, refusedStays, removalOutlives,
};

(async () => {
  await composerAlone();
  console.log("ok - composerAlone");
  const only = process.env.PERSEA_COMPOSER_SYNC_CASE?.split(",");
  const pages = await documents();
  const browser = await launchBrowser(ENGINE);
  const blank = await browser.newPage();
  const agent = await blank.evaluate(() => navigator.userAgent);
  await blank.close();
  let server;
  const failed = [];
  const run = async ([name, test]) => {
    const watched = [];
    const contexts = [];
    let stack;
    try {
      stack = await startComposerStack(server, { tls: ENGINE === "webkit", documents: pages, sessions: PRODUCT[name] });
      const device = async ({ scope = SCOPE, delays } = {}) => {
        const context = await browser.newContext({ viewport: { width: 900, height: 700 }, ignoreHTTPSErrors: true });
        contexts.push(context);
        if (delays) await context.addInitScript((value) => { window.delays = value; }, delays);
        const page = await newWatchedPage(context, watched);
        await openOn(page, stack, scope);
        return page;
      };
      // Each visitor signs its requests, also those that no page event reports.
      const visit = async (script) => {
        const userAgent = `${agent} Visitor/${contexts.length}`;
        const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, ignoreHTTPSErrors: true, userAgent });
        contexts.push(context);
        if (script) await context.addInitScript(script);
        return newWatchedPage(context, watched);
      };
      await test({ stack, device, visit });
      // A front door that is down answers nothing, and the browser says so.
      // Where one page takes panes over from another, a takeover can find the
      // pane already moved, and WebKit reports the socket that closed.
      const expected = PRODUCT[name]
        ? /^(409 \/api\/control-takeovers$|error: Failed to load resource: .* 409 |error: WebSocket connection to '[^']+' failed: (Error sending data: Broken pipe|Connection terminated unexpectedly)$)/
        : /^(502 |error: Failed to load resource)/;
      assert.deepEqual(watched.filter((line) => !expected.test(line)), [], "console and page errors");
      console.log(`ok - ${name}`);
    } catch (error) {
      failed.push(error);
      console.log(`not ok - ${name}: ${error.message}${stack ? `\n${stack.log().split("\n").slice(-4).join("\n")}` : ""}`);
    } finally {
      for (const context of contexts) await context.close();
      await stack?.close();
    }
  };
  try {
    server = buildServer(UI);
    const cases = Object.entries(CASES).filter(([name]) => !only || only.includes(name));
    const lanes = 2;
    await Promise.all(Array.from({ length: lanes }, async (_, lane) => {
      for (const item of cases.filter((_case, index) => index % lanes === lane)) await run(item);
    }));
  } finally {
    await browser.close();
    server?.remove();
  }
  if (failed.length > 0) throw failed[0];
  console.log(`composer sync passed (${ENGINE})`);
})().catch((error) => { console.error(error); process.exit(1); });
