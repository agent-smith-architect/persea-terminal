"use strict";
// Composer text outlives reloads, crashes, session changes and other tabs, and
// text that may have been sent never returns to the draft by itself. Most cases
// run the Composer alone on a plain page; the last ones run the product.

const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { startWorkspaceFixture } = require("./workspace_fixture.cjs");
const { agent, launchBrowser, leaf, openPage, openQuickShell, openStandalone, openWorkspace, postControl, readState } = require("./workspace_browser_helpers.cjs");

const UI = process.env.PERSEA_UI_DIR || path.resolve(__dirname, "..");
const ENGINE = process.env.PERSEA_COMPOSER_DURABILITY_ENGINE || "chromium";
const SHOTS = process.env.PERSEA_COMPOSER_DURABILITY_SHOTS;
const DRAFT = "persea-terminal.composer.draft.v2.";
const PENDING = "persea-terminal.composer.pending.v2.";
const HISTORY = "persea-terminal.composer.history.v2.";
const V1_DRAFT = "persea-terminal.composer.draft.v1.";
const INDEX = "persea-terminal.composer.draft.index.v2";
const V1_HISTORY = "persea-terminal.composer.history.v1";
const UNKNOWN = "Delivery unknown \u2014 check terminal";
const BOX = ".attachment-page__composer-textarea";
const RECENT = ".attachment-page__composer-history-toggle";
const LOAD = ".attachment-page__composer-history-load";
const ROWS = ".attachment-page__composer-history-item";
const BADGES = ".attachment-page__composer-history-badge";
const DESKTOP = { viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" };
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, reducedMotion: "reduce" };

async function until(check, label, timeout = 5000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value === true) return;
    if (Date.now() > end) throw new Error(`${label}: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function buildComposer() {
  const result = await require("esbuild").build({
    stdin: {
      contents: `import { Composer } from "./src/composer";
        import { DEFAULT_PREFERENCES } from "./src/preferences";
        import { saveComposerDraft } from "./src/composer_draft_store";
        import { clearComposerHistory, countComposerHistory, pruneComposerHistory, recordComposerHistory, removeComposerHistoryEntry, subscribeComposerHistory } from "./src/composer_history";
        const scope = new URLSearchParams(location.search).get("scope") ?? undefined;
        window.sent = [];
        window.composer = new Composer({
          page: document.body, dock: document.querySelector("#dock"), storageScope: scope,
          interactionGeneration: () => 0,
          availability: () => ({ canInject: true, reason: "", bracketedPasteMode: window.bracketed !== false }),
          inject: (text, _event, onDelivery) => { sent.push(text); window.atHandoff = { ...localStorage }; window.deliver = onDelivery; return "SENT"; },
          refocusTerminal() {}, insetBudget: () => 400, commitOverlayInset: async () => true,
          revealLiveEdgeForOverlay() {}, cancelPendingOverlayReveal() {},
          preferences: () => DEFAULT_PREFERENCES, updatePreferences() {}, onInsertConfirmed() {},
        });
        window.otherSessions = (count) => {
          for (let i = 0; i < count; i += 1) {
            const savedAt = Date.now() + i;
            saveComposerDraft("other" + i, { text: "draft " + i, mode: "code", size: "compact", savedAt });
          }
        };
        window.prompts = { clear: clearComposerHistory, count: countComposerHistory, subscribe: subscribeComposerHistory, prune: pruneComposerHistory, record: recordComposerHistory, remove: removeComposerHistoryEntry };`,
      resolveDir: UI,
    },
    bundle: true, write: false, metafile: true, format: "iife", platform: "browser", outfile: "composer.js", logLevel: "silent",
  });
  // The standalone Composer has no styles of its own: an import of any would
  // break every page that bundles it without a stylesheet.
  assert.deepEqual(result.outputFiles.map((file) => path.basename(file.path)), ["composer.js"], "the standalone bundle is one script");
  assert.deepEqual(Object.keys(result.metafile.inputs).filter((file) => file.endsWith(".css")), [], "and reads no stylesheet");
  return result.outputFiles[0].text;
}

const serve = (script) => new Promise((resolve) => {
  const server = http.createServer((request, response) => {
    const isScript = request.url === "/composer.js";
    response.writeHead(200, { "Content-Type": isScript ? "text/javascript; charset=utf-8" : "text/html; charset=utf-8" });
    response.end(isScript ? script : '<!doctype html><title>Composer</title><link rel="icon" href="data:,"><body><div id="dock"></div><script src="/composer.js"></script>');
  });
  server.listen(0, "127.0.0.1", () => resolve({ origin: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }));
});

const box = (page) => page.locator(BOX).inputValue();
const record = (page, scope) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), DRAFT + scope);
// As stored: the values under a prefix, oldest first.
const values = (page, prefix) => page.evaluate((start) => Object.entries(localStorage).filter(([key]) => key.startsWith(start)).map(([, value]) => JSON.parse(value))
  .map((value) => [value.insertedAt ?? value.startedAt ?? value.deletedAt, value]).sort((a, b) => a[0] - b[0]).map(([, value]) => value), prefix);
const history = async (page) => (await values(page, HISTORY)).filter((entry) => entry.text !== undefined).map((entry) => [entry.scope, entry.text, entry.state]);
const held = async (page) => (await values(page, PENDING)).map((entry) => [entry.scope, entry.text]);
const saved = (page, scope, text) => until(async () => { const stored = await record(page, scope); return stored?.text === text || stored; }, `"${text}" is stored`);
async function insert(page) {
  await page.locator(BOX).focus();
  await page.keyboard.press("Control+Enter");
}
async function write(page, text) {
  await page.evaluate(() => composer.showWithoutFocus());
  await page.locator(BOX).fill(text);
}
async function recent(page) {
  await page.evaluate(() => window.composer?.showWithoutFocus());
  await page.locator(RECENT).click();
  await page.locator(ROWS).first().waitFor();
  return page.locator(ROWS).evaluateAll((rows, selector) => rows.map((row) => [
    row.querySelector(".attachment-page__composer-history-preview").textContent,
    ...[...row.querySelectorAll(selector)].map((badge) => badge.textContent),
  ]), BADGES);
}

// A second tab in the same browser, and the wait for what it announced to
// arrive: its marker is written last, so its event is the last one too.
async function sync(from, to) {
  const marker = String(Math.random());
  const seen = to.evaluate((value) => new Promise((resolve) => {
    if (localStorage.getItem("marker") === value) setTimeout(resolve, 300);
    addEventListener("storage", (event) => { if (event.key === "marker" && event.newValue === value) resolve(); });
  }), marker);
  await from.evaluate((value) => localStorage.setItem("marker", value), marker);
  await seen;
}

async function reloadAfterInsert({ open }) {
  const page = await open("reload");
  await write(page, "important prompt");
  await insert(page);
  assert.deepEqual(await page.evaluate(() => sent), ["important prompt"]);
  assert.deepEqual([await box(page), await held(page), await history(page)], ["", [["reload", "important prompt"]], []], "it waits for the terminal");
  await page.reload();
  assert.equal(await box(page), "", "text that may have been sent is not in the draft");
  assert.deepEqual([await history(page), await held(page)], [[["reload", "important prompt", "uncertain"]], []]);
  await page.evaluate(() => composer.showWithoutFocus());
  await page.locator(BOX).focus();
  await page.keyboard.press("ArrowUp");
  assert.equal(await box(page), "", "Arrow-Up passes over it");

  // One click brings it back; it is sent only by another Insert.
  assert.deepEqual(await recent(page), [["important prompt", UNKNOWN]]);
  assert.match(await page.locator(".attachment-page__composer-history-load").getAttribute("aria-label"), /^Load prompt \(delivery unknown, check the terminal\): important prompt$/);
  await page.locator(".attachment-page__composer-history-load").click();
  assert.deepEqual([await box(page), await page.evaluate(() => sent)], ["important prompt", []]);
  await insert(page);
  await page.evaluate(() => deliver("written"));
  assert.deepEqual(await history(page), [["reload", "important prompt", "sent"]], "a confirmed Insert is listed once, as sent");
  assert.deepEqual(await recent(page), [["important prompt"]], "without a badge");
}

async function insertThenType({ open }) {
  const page = await open("both");
  await write(page, "first, inserted");
  await insert(page);
  // Reloaded before the pause that saves it.
  await page.locator(BOX).fill("second, typed since");
  await page.reload();
  assert.equal(await box(page), "second, typed since", "the new draft stays");
  assert.deepEqual(await recent(page), [["first, inserted", UNKNOWN]], "and the Insert is listed");

  // The same with an answer: nothing reached the terminal.
  await insert(page);
  await page.locator(BOX).fill("third");
  await page.evaluate(() => deliver("not_written"));
  assert.deepEqual([await box(page), await recent(page)], ["third", [["second, typed since", "Not sent"], ["first, inserted", UNKNOWN]]]);
}

async function clearedText({ open }) {
  const page = await open("clear");
  const clear = page.locator(".attachment-page__composer-clear");
  await write(page, "thrown away");
  await saved(page, "clear", "thrown away");
  await clear.click();
  await page.evaluate(() => { composer.rescope("next"); composer.rescope("clear"); });
  await page.reload();
  assert.deepEqual([await box(page), await history(page)], ["", []], "cleared text is not listed");
  assert.equal(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]).includes("thrown away")), false, "nor stored anywhere");

  // A draft that a loaded prompt replaced was not cleared.
  await page.evaluate(() => prompts.record("an old prompt", "clear"));
  await write(page, "my own draft");
  await page.locator(RECENT).click();
  await page.locator(".attachment-page__composer-history-load").click();
  await clear.click();
  await page.evaluate(() => composer.rescope("next"));
  assert.deepEqual((await history(page)).slice(1), [["clear", "my own draft", "not_sent"]]);
}

async function tabGoneAfterInsert({ open, context }) {
  const page = await open("gone");
  await write(page, "the last thing it did");
  await insert(page);
  await page.close();
  // Another tab has none of the first one's session storage.
  const next = await context.newPage();
  await open("gone", next);
  assert.deepEqual([await box(next), await history(next)], ["", [["gone", "the last thing it did", "uncertain"]]]);
}

async function sessionSwitch({ open }) {
  const page = await open("first");
  await write(page, "open insert");
  await insert(page);
  await page.evaluate(() => composer.rescope("second"));
  assert.deepEqual([await box(page), await history(page), await held(page)], ["", [["first", "open insert", "uncertain"]], []]);
  await page.evaluate(() => deliver("written"));
  assert.deepEqual([await box(page), await history(page)], ["", [["first", "open insert", "sent"]]], "a late answer corrects the entry and changes nothing in the next session");

  await write(page, "partly arrived");
  await insert(page);
  await page.evaluate(() => deliver("partial"));
  await write(page, "typed since");
  assert.deepEqual(await recent(page), [["partly arrived", UNKNOWN]], "each session lists its own");
  await page.locator(".attachment-page__composer-history-delete").click();
  await page.evaluate(() => composer.rescope("first"));
  assert.deepEqual((await history(page)).map((entry) => entry[1]), ["open insert"], "Restore does not bring back what was deleted");
}

async function otherTab({ open, context }) {
  const page = await open("shared");
  await write(page, "my visible draft");
  await saved(page, "shared", "my visible draft");
  const other = await context.newPage();
  await open("shared", other);
  assert.equal(await box(other), "my visible draft");

  // More drafts than storage keeps: this one makes room.
  await other.evaluate(() => otherSessions(70));
  assert.equal(await record(other, "shared"), null, "the draft was evicted");
  await sync(other, page);
  assert.equal(await box(page), "my visible draft", "an eviction does not blank it");
  await page.locator(BOX).focus();
  await page.locator(BOX).blur();
  assert.equal((await record(page, "shared"))?.text, "my visible draft", "leaving the box stores it again");
  await other.evaluate(() => otherSessions(70));
  await page.reload();
  assert.equal(await box(page), "my visible draft", "nor does a reload lose it");

  // Clear in the other tab is meant.
  await other.reload();
  assert.equal(await box(other), "my visible draft");
  await other.locator(".attachment-page__composer-clear").click();
  await until(async () => (await box(page)) === "" || box(page), "an explicit clear empties it here too");
  await page.reload();
  assert.equal(await box(page), "", "for good");

  // So is an Insert.
  await write(page, "sent elsewhere");
  await until(async () => (await box(other)) === "sent elsewhere" || box(other), "a newer draft is followed");
  await insert(other);
  await until(async () => (await box(page)) === "" || box(page), "sent text leaves the other tab");
  assert.equal((await held(page)).length, 1);
}

// A full disk left this tab an older copy in its own storage.
async function staleTabCopy({ open, context }) {
  const page = await open("copy");
  const old = { text: "an older copy", mode: "code", size: "compact" };
  const keep = () => page.evaluate(([key, value]) => sessionStorage.setItem(key, JSON.stringify({ ...value, savedAt: Date.now() - 60_000 })), [`${DRAFT}copy`, old]);
  const other = await context.newPage();
  await open("copy", other);
  await write(other, "the latest");
  await saved(other, "copy", "the latest");
  await other.locator(".attachment-page__composer-clear").click();
  await other.close();
  const rest = await context.newPage();
  await open("rest", rest);
  await rest.evaluate(() => otherSessions(70));
  assert.equal(await record(rest, "copy"), null, "the record of the clear made room");
  await keep();
  await page.reload();
  assert.equal(await box(page), "", "the older copy does not come back after a clear");

  await write(page, "typed and evicted");
  await saved(page, "copy", "typed and evicted");
  await rest.evaluate(() => otherSessions(70));
  await sync(rest, page);
  // The visible draft is stored again on the way out, over the copy.
  await keep();
  await page.reload();
  assert.equal(await box(page), "typed and evicted");
}

async function historyRace({ open, context }) {
  const pages = [await open("race"), await open("race", await context.newPage())];
  await pages[0].evaluate(() => { for (let i = 0; i < 20; i += 1) prompts.record(`old ${i}`, "race", { id: `old${i}` }); });
  await sync(pages[0], pages[1]);
  // Each tab adds its own and deletes its half of the old ones, at the same time.
  await Promise.all(pages.map((page, tab) => page.evaluate(async (own) => {
    for (let i = 0; i < 20; i += 1) {
      prompts.record(`tab ${own} ${i}`, "race");
      if (i % 2 === own) prompts.remove(`old${i}`);
      if (i % 5 === 0) prompts.prune();
      await new Promise((resolve) => setTimeout(resolve, i % 3));
    }
  }, tab)));
  await sync(pages[0], pages[1]);
  await sync(pages[1], pages[0]);
  const wanted = [0, 1].flatMap((tab) => Array.from({ length: 20 }, (_, i) => `tab ${tab} ${i}`)).sort();
  for (const page of pages) {
    assert.deepEqual((await history(page)).map((entry) => entry[1]).sort(), wanted, "nothing is lost, and nothing deleted comes back");
    assert.equal((await recent(page)).length, 40, "both tabs show it");
  }
}

async function previousVersion({ open, context }) {
  const page = await context.newPage();
  await open("empty", page);
  // What a tab of the previous version does: it knows no state, and keeps 20 entries.
  const v1Writes = (entries) => page.evaluate(([key, list]) => localStorage.setItem(key, JSON.stringify(list.map((entry) => ({ scope: "old", insertedAt: Date.now(), ...entry })))), [V1_HISTORY, entries]);
  await v1Writes([{ id: "p1", text: "sent before the update" }]);
  await page.evaluate((key) => localStorage.setItem(key, JSON.stringify({ text: "drafted before the update", mode: "code", size: "compact", savedAt: Date.now() - 1000 })), `${V1_DRAFT}old`);
  const next = await open("old");
  assert.equal(await box(next), "drafted before the update");
  assert.deepEqual(await recent(next), [["sent before the update"]]);
  assert.equal(await next.evaluate((key) => localStorage.getItem(key), V1_HISTORY), null, "the list was moved");
  await next.keyboard.press("Escape");
  await insert(next);
  await next.reload();
  for (let i = 0; i < 22; i += 1) await next.evaluate((text) => prompts.record(text, "old"), `prompt ${i}`);
  await v1Writes([{ id: "p1", text: "sent before the update" }, { id: "p2", text: "sent from the old tab" }]);
  await sync(page, next);
  const entries = await history(next);
  assert.equal(entries.length, 25, "an old tab does not shorten the list");
  assert.deepEqual(entries.filter((entry) => entry[2] !== "sent"), [["old", "drafted before the update", "uncertain"]], "or lose what is known of an entry");
  assert.ok(entries.some((entry) => entry[1] === "sent from the old tab"), "what it adds is moved in");
  assert.equal(await box(next), "", "the old draft was inserted, and does not come back");
}

// Another tab's newer draft waits while the text here is in use.
async function inUse({ open, context }) {
  const page = await open("busy");
  const other = await context.newPage();
  await open("busy", other);
  const event = (type) => page.evaluate((name) => composer.textarea.dispatchEvent(new CompositionEvent(name, { bubbles: true })), type);
  await write(page, "mine");
  await saved(page, "busy", "mine");
  const theirs = async (text) => {
    await write(other, text);
    await saved(other, "busy", text);
    await sync(other, page);
  };
  await event("compositionstart");
  await theirs("newer 1");
  assert.equal(await box(page), "mine", "an open composition is not interrupted");
  await event("compositionend");
  assert.equal(await box(page), "newer 1", "the newer draft arrives when it ends");

  await page.evaluate(() => { window.bracketed = false; });
  await write(page, "one\ntwo");
  await saved(page, "busy", "one\ntwo");
  await insert(page);
  assert.equal(await page.evaluate(() => composer.isGuardActive()), true);
  await theirs("newer 2");
  assert.equal(await box(page), "one\ntwo", "text under an armed guard is what the next press inserts");
  await page.waitForTimeout(450);
  await insert(page);
  assert.deepEqual(await page.evaluate(() => sent), ["one\ntwo"]);
  await sync(page, other);
  assert.equal(await box(other), "newer 2", "that Insert does not clear the newer draft");
  await page.evaluate(() => deliver("written"));
  assert.equal(await box(page), "newer 2", "which arrives when the Insert is confirmed");
  assert.deepEqual(await history(page), [["busy", "one\ntwo", "sent"]]);
}

async function steadyTyping({ open }) {
  const page = await open("typing");
  await page.evaluate(() => composer.showWithoutFocus());
  await page.locator(BOX).focus();
  await page.evaluate((key) => {
    window.savedWhileTyping = [];
    window.historyReads = 0;
    const { getItem, setItem } = Storage.prototype;
    Storage.prototype.getItem = function (name) { if (name.startsWith(key.history)) window.historyReads += 1; return getItem.call(this, name); };
    Storage.prototype.setItem = function (name, value) { if (name === key.draft) savedWhileTyping.push(JSON.parse(value).text.length); return setItem.call(this, name, value); };
  }, { draft: `${DRAFT}typing`, history: HISTORY });
  // Paced in the page, so that a slow test machine makes no pause of its own.
  const gap = await page.evaluate(async () => {
    const area = composer.textarea;
    let last = performance.now();
    let longest = 0;
    for (const start = last; performance.now() - start < 3300;) {
      area.value += "x";
      area.dispatchEvent(new InputEvent("input", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 60));
      longest = Math.max(longest, performance.now() - last);
      last = performance.now();
    }
    window.whileTyping = savedWhileTyping.length;
    return longest;
  });
  const result = await page.evaluate(() => ({ saves: whileTyping, reads: historyReads, first: savedWhileTyping[0], typed: composer.textarea.value.length }));
  assert.ok(result.saves >= 2 && result.first < result.typed, `saved while typing, longest pause ${Math.round(gap)} ms: ${JSON.stringify(result)}`);
  if (gap < 180) assert.ok(result.saves <= 4, `about once a second: ${JSON.stringify(result)}`);
  assert.equal(result.reads, 0, "keystrokes do not read the prompt history");
}

async function openState({ open }) {
  const page = await open("open");
  assert.equal(await page.locator(BOX).isVisible(), false, "a new session starts closed");
  await page.evaluate(() => composer.showWithoutFocus());
  await page.reload();
  assert.deepEqual([await page.locator(BOX).isVisible(), await box(page)], [true, ""], "it reopens without a draft");
  assert.equal(await page.evaluate(() => document.activeElement === document.body), true, "and takes no focus");
  await page.locator(".attachment-page__composer-close").click();
  await page.reload();
  assert.equal(await page.locator(BOX).isVisible(), false, "closed stays closed");
}

async function firstScope({ open }) {
  const page = await open();
  await write(page, "typed before the session was known");
  await page.locator(BOX).focus();
  await page.evaluate(() => composer.textarea.setSelectionRange(6, 12));
  await page.evaluate(() => composer.rescope("known"));
  assert.deepEqual(await page.evaluate(() => { const { value, selectionStart, selectionEnd } = composer.textarea; return [value, selectionStart, selectionEnd, document.activeElement === composer.textarea]; }),
    ["typed before the session was known", 6, 12, true], "text, selection and focus stay");
  assert.equal((await record(page, "known")).text, "typed before the session was known");
  await page.evaluate(() => composer.rescope("next"));
  assert.equal(await box(page), "", "a change between two sessions still switches the draft");
}

// The browser refuses every write: both of its storages are really full.
async function fullStorage({ open }) {
  const page = await open("full");
  const text = "a prompt that nothing else has. ".repeat(100).trim();
  await write(page, text);
  await saved(page, "full", text);
  await page.evaluate(() => {
    for (const store of [localStorage, sessionStorage]) {
      for (let size = 2 ** 22, i = 0; size >= 1; i += 1) {
        try { store.setItem(`filler ${i}`, "f".repeat(size)); } catch { size = Math.floor(size / 2); }
      }
    }
  });
  await insert(page);
  assert.deepEqual(await page.evaluate(() => sent), [text]);
  assert.deepEqual([await box(page), await held(page), await page.evaluate(() => composer.volatileContentKind())], ["", [], "text"], "no copy was stored, and that is reported");
  assert.match(await page.locator(".attachment-page__composer-status").evaluate((node) => node.value), /held in this tab only/);
  assert.equal((await record(page, "full"))?.text, text, "the stored draft stays");
  await page.evaluate(() => deliver("uncertain"));
  await write(page, "x");
  assert.deepEqual((await recent(page)).map(([, badge]) => badge), [UNKNOWN], "Recent prompts shows the text");
  await page.keyboard.press("Escape");
  await write(page, "");
  await page.evaluate(() => { for (const store of [localStorage, sessionStorage]) for (const key of Object.keys(store)) if (key.startsWith("filler")) store.removeItem(key); });
  assert.equal(await page.evaluate(() => composer.volatileContentKind()), "none", "it is stored once there is room");
  await page.reload();
  assert.deepEqual([await box(page), await history(page)], ["", [["full", text, "uncertain"]]]);
}

// The page dies between the terminal getting the Insert and the draft going.
async function crashAtHandoff({ open }) {
  const page = await open("handoff");
  await write(page, "drop the table");
  await saved(page, "handoff", "drop the table");
  await insert(page);
  await page.evaluate(() => { localStorage.clear(); for (const [key, value] of Object.entries(atHandoff)) localStorage.setItem(key, value); });
  assert.deepEqual([(await record(page, "handoff")).text, await held(page)], ["drop the table", [["handoff", "drop the table"]]]);
  await page.reload();
  assert.deepEqual([await box(page), await history(page), await held(page)], ["", [["handoff", "drop the table", "uncertain"]], []]);
  assert.deepEqual(await recent(page), [["drop the table", UNKNOWN]]);
}

async function replacedDraft({ open }) {
  const page = await open("replaced");
  await page.evaluate(() => prompts.record("an old prompt", "replaced"));
  await write(page, "my own draft");
  await saved(page, "replaced", "my own draft");
  await recent(page);
  await page.locator(LOAD).click();
  assert.deepEqual(await history(page), [["replaced", "an old prompt", "sent"], ["replaced", "my own draft", "not_sent"]], "it is listed at once");
  await saved(page, "replaced", "an old prompt");
  await page.reload();
  assert.equal(await box(page), "an old prompt");
  assert.deepEqual(await recent(page), [["my own draft", "Not sent"], ["an old prompt"]]);

  // Undo takes it off the list.
  await page.locator(RECENT).click();
  await write(page, "another draft");
  await recent(page);
  await page.locator(LOAD, { hasText: "an old prompt" }).click();
  await page.locator(".attachment-page__composer-restore").click();
  assert.equal(await box(page), "another draft");
  assert.equal((await record(page, "replaced")).text, "another draft");
  assert.deepEqual((await history(page)).map((entry) => entry[1]), ["an old prompt", "my own draft"]);
}

// Both tabs save at once, before either has heard of the other.
async function twoTabsAtOnce({ open, context }) {
  const pages = [await open("at once"), await open("at once", await context.newPage())];
  const settled = async () => {
    await sync(pages[0], pages[1]);
    await sync(pages[1], pages[0]);
  };
  for (let round = 0; round < 12; round += 1) {
    const start = Date.now() + 60;
    await Promise.all(pages.map((page, tab) => page.evaluate(({ at, text }) => new Promise((resolve) => {
      const type = () => {
        composer.showWithoutFocus();
        composer.textarea.value = text;
        composer.textarea.dispatchEvent(new InputEvent("input", { bubbles: true }));
        // Stores at once, as leaving the page does.
        dispatchEvent(new Event("pagehide"));
        resolve();
      };
      while (Date.now() < at);
      type();
    }), { at: start + (round % 4) * tab, text: `round ${round} tab ${tab}` })));
    await settled();
    const [one, two] = await Promise.all(pages.map(box));
    assert.equal(one, two, `both show one draft: round ${round}`);
    assert.equal((await record(pages[0], "at once")).text, one, "the stored one");
    const kept = new Set([one, ...(await history(pages[0])).map((entry) => entry[1])]);
    for (const tab of [0, 1]) assert.ok(kept.has(`round ${round} tab ${tab}`), `round ${round}: the text of tab ${tab} is kept: ${JSON.stringify([...kept])}`);
  }
  assert.ok((await history(pages[0])).every((entry) => entry[2] === "not_sent"));
}

// This tab could not store what it knew. Meanwhile another one knew better.
async function lateRetry({ open, context }) {
  const page = await open("retry");
  const other = await context.newPage();
  await open("elsewhere", other);
  await page.evaluate((prefix) => {
    const { setItem } = Storage.prototype;
    Storage.prototype.setItem = function (key, value) {
      if (window.refuse && key.startsWith(prefix)) throw new DOMException("full", "QuotaExceededError");
      return setItem.call(this, key, value);
    };
  }, HISTORY);
  for (const text of ["deleted elsewhere", "confirmed elsewhere"]) {
    await page.evaluate(() => { window.refuse = true; });
    await write(page, text);
    await insert(page);
    const [{ id }] = await values(page, PENDING);
    await page.evaluate(() => deliver("uncertain"));
    assert.deepEqual(await history(page), [], "it is not stored");
    await other.evaluate(([entry, own]) => {
      prompts.record(own, "retry", { id: entry });
      if (own === "deleted elsewhere") prompts.remove(entry);
    }, [id, text]);
    // Tried again before the event arrives, and after it.
    await page.evaluate(() => { window.refuse = false; prompts.prune(); });
    await sync(other, page);
    await page.evaluate(() => prompts.prune());
    assert.deepEqual(await history(page), text === "deleted elsewhere" ? [] : [["retry", "confirmed elsewhere", "sent"]], text);
    await other.evaluate(() => prompts.clear());
    await sync(other, page);
  }
}

// The list of stored drafts is older than one of them, which is being edited.
async function staleIndex({ open, context }) {
  const page = await open("newest");
  await page.evaluate(() => otherSessions(64));
  const index = await page.evaluate((key) => localStorage.getItem(key), INDEX);
  const other = await open("other0", await context.newPage());
  await write(other, "edited just now");
  await saved(other, "other0", "edited just now");
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [INDEX, index]);
  await write(page, "one more draft");
  await saved(page, "newest", "one more draft");
  assert.equal((await record(page, "other0"))?.text, "edited just now", "it is not the oldest any more");
  assert.equal(await record(page, "other1"), null, "the oldest makes room");

  // Cleared, then written again: losing that record is an eviction, not a clear.
  await write(page, "");
  await page.locator(BOX).blur();
  await write(page, "after the clear");
  await saved(page, "newest", "after the clear");
  await other.evaluate((key) => localStorage.removeItem(key), `${DRAFT}newest`);
  await sync(other, page);
  assert.equal(await box(page), "after the clear");
  await page.locator(BOX).focus();
  await page.locator(BOX).blur();
  assert.equal((await record(page, "newest"))?.text, "after the clear", "so it is stored again");
}

// An open tab of the previous version writes while its data is moved.
async function movedWhileWritten({ open }) {
  const page = await open("moved");
  await page.evaluate(([v1, prefix]) => {
    const list = [{ id: "a", scope: "moved", text: "listed before", insertedAt: Date.now() - 1000 }];
    localStorage.setItem(v1, JSON.stringify(list));
    const { setItem } = Storage.prototype;
    Storage.prototype.setItem = function (key, value) {
      setItem.call(this, key, value);
      if (!key.startsWith(prefix) || list.length > 1) return;
      list.push({ id: "b", scope: "moved", text: "added meanwhile", insertedAt: Date.now() });
      setItem.call(this, v1, JSON.stringify(list));
    };
    prompts.prune();
  }, [V1_HISTORY, HISTORY]);
  assert.deepEqual(await history(page), [["moved", "listed before", "sent"], ["moved", "added meanwhile", "sent"]]);
  assert.equal(await page.evaluate((key) => localStorage.getItem(key), V1_HISTORY), null);

  // Its newer draft is read. It was never meant for a server, so it takes over
  // nothing that says it was.
  const sync = { recordId: "r1", baseRev: 3, seenRev: 4, storeGen: "g1", opId: "o1", unacked: ["o0"], dirty: true };
  await page.evaluate(([v2, v1, fields]) => {
    const draft = { mode: "code", size: "compact" };
    localStorage.setItem(v2, JSON.stringify({ ...draft, ...fields, text: "from this version", savedAt: Date.now() - 2000 }));
    localStorage.setItem(v1, JSON.stringify({ ...draft, text: "from the old tab", savedAt: Date.now() - 1000 }));
  }, [`${DRAFT}moved`, `${V1_DRAFT}moved`, sync]);
  await page.reload();
  assert.equal(await box(page), "from the old tab");
  const { text, mode, size, savedAt, seenAt, ...rest } = await record(page, "moved");
  assert.deepEqual([text, rest], ["from the old tab", {}], "without the marks of the other");
  assert.deepEqual((await history(page)).at(-1), ["moved", "from this version", "not_sent"], "the replaced draft is listed");
  await page.evaluate((key) => localStorage.setItem(`${key}odd`, JSON.stringify({ id: "odd", scope: "moved", text: "odd", insertedAt: Date.now(), state: "sent", seenRev: -1 })), HISTORY);
  assert.equal(await page.evaluate(() => { prompts.prune(); return prompts.count("moved").session; }), 4, "an entry with a bad revision is still a prompt");
}

// 256 KiB that JSON doubles.
async function longestInsert({ open, context }) {
  const page = await open("longest");
  const quotes = 262_120;
  await page.evaluate((count) => {
    composer.showWithoutFocus();
    composer.textarea.value = "\"".repeat(count);
    composer.textarea.dispatchEvent(new InputEvent("input", { bubbles: true }));
  }, quotes);
  await insert(page);
  assert.equal(await page.evaluate(() => sent[0]?.length), quotes, "the terminal gets it");
  await page.close();
  const next = await open("longest", await context.newPage());
  assert.deepEqual([await box(next), (await history(next)).map(([, text, state]) => [text.length, state]), await held(next)], ["", [[quotes, "uncertain"]], []]);
  assert.deepEqual((await recent(next)).map(([, badge]) => badge), [UNKNOWN]);
}

// Clear All in one tab is one event per prompt in the others.
async function clearedElsewhere({ open, context }) {
  const page = await open("many");
  const other = await open("many", await context.newPage());
  await other.evaluate(() => { for (let i = 0; i < 200; i += 1) prompts.record(`prompt ${i}`, "many"); });
  await sync(other, page);
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => prompts.count("many").session), 200);
  await page.evaluate((prefix) => {
    window.reads = 0;
    window.told = 0;
    const { getItem } = Storage.prototype;
    Storage.prototype.getItem = function (key) { if (key.startsWith(prefix)) window.reads += 1; return getItem.call(this, key); };
    prompts.subscribe(() => { window.told += 1; });
  }, HISTORY);
  await other.evaluate(() => prompts.clear());
  await until(() => page.evaluate(() => prompts.count("many").session === 0 || prompts.count("many")), "the other tab hears of it");
  await page.waitForTimeout(150);
  const { reads, told } = await page.evaluate(() => ({ reads: window.reads, told: window.told }));
  assert.ok(reads <= 200, `one read for each event: ${reads}`);
  assert.ok(told >= 1 && told <= 20, `the list is drawn a few times, not 200: ${told}`);
}

async function browsingEnds({ open, context }) {
  const page = await open("browse");
  await page.evaluate(() => prompts.record("an old prompt", "browse"));
  const other = await open("browse", await context.newPage());
  for (const [text, end] of [["written meanwhile", () => page.keyboard.press("ArrowLeft")], ["and again", () => page.locator(BOX).click()]]) {
    await write(page, "");
    await page.locator(BOX).focus();
    await page.keyboard.press("ArrowUp");
    assert.equal(await box(page), "an old prompt");
    await saved(page, "browse", "an old prompt");
    await sync(page, other);
    await write(other, text);
    await saved(other, "browse", text);
    await sync(other, page);
    assert.equal(await box(page), "an old prompt", "browsing is not interrupted");
    await end();
    assert.equal(await box(page), text, "the newer draft arrives when it ends");
  }
  assert.deepEqual(await history(page), [["browse", "an old prompt", "sent"]]);
}

async function closedWithDraft({ open }) {
  const page = await open("closed");
  const close = page.locator(".attachment-page__composer-close");
  const state = async () => [await page.locator(BOX).isVisible(), await box(page)];
  await write(page, "for later");
  await close.click();
  await page.reload();
  assert.deepEqual(await state(), [false, "for later"], "closed stays closed, and keeps the draft");
  await page.evaluate(() => { composer.rescope("next"); composer.rescope("closed"); });
  assert.deepEqual(await state(), [false, "for later"], "also after a session change");
  await page.evaluate(() => composer.showWithoutFocus());
  await page.reload();
  assert.deepEqual(await state(), [true, "for later"], "opened stays open");
}

// ---- The product -----------------------------------------------------------

async function seed(origin) {
  await postControl(origin, { reset: true, sessions: ["s1"], canCreateEphemeral: true });
  await postControl(origin, { workspace: { name: "Alpha", tree: leaf("s1") }, agents: { s1: agent(1, "working") } });
}

async function productReload(browser, fixture, watched, contextOptions, name, open) {
  const { origin } = fixture;
  await seed(origin);
  const { context, page } = await openPage(browser, contextOptions, watched);
  try {
    // The terminal gets the Insert, and its answer is lost.
    let hold = false;
    await page.routeWebSocket(() => true, (client) => {
      const server = client.connectToServer();
      server.onMessage((message) => { if (!hold || !String(message).startsWith("PERSEA-INPUT/1")) client.send(message); });
    });
    await open(page, origin);
    await page.locator('.persea-unified-tag__dot[data-state="live"], .ws-cell[data-ws-state="live"]').first().waitFor();
    await page.getByRole("button", { name: "Open composer" }).first().click();
    await page.locator(BOX).fill("rm -r ./build && make");
    hold = true;
    await page.locator(".attachment-page__composer-send").click();
    await until(async () => (await readState(origin)).attachments?.some((entry) => entry.inputs?.join("").includes("make")) || (await box(page)) === "", "the Insert left");
    await until(async () => (await held(page)).length === 1 || held(page), "it is held");
    hold = false;
    await page.reload();
    await page.locator(BOX).waitFor({ state: "visible" });
    assert.equal(await box(page), "", "the Composer reopens empty");
    if (!await page.locator(RECENT).isVisible()) await page.locator(".composer-more").click();
    assert.deepEqual(await recent(page), [["rm -r ./build && make", UNKNOWN]]);
    const shape = await page.locator(BADGES).evaluate((badge) => {
      const [own, list] = [badge, badge.closest(".attachment-page__composer-history")].map((node) => node.getBoundingClientRect());
      return { lines: Math.round(own.height / parseFloat(getComputedStyle(badge).lineHeight)), inside: own.left >= list.left && own.right <= list.right && own.bottom <= list.bottom };
    });
    assert.deepEqual(shape, { lines: 1, inside: true }, "the badge is one line, inside the list");
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `unknown-${name}-${ENGINE}.png`) });
  } finally {
    await context.close();
  }
}

// More prompts than a phone draws at once.
async function longList(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(origin);
  const { context, page } = await openPage(browser, PHONE, watched);
  try {
    await context.addInitScript((prefix) => {
      for (let i = 0; i < 150; i += 1) {
        const entry = { id: `p${i}`, scope: "another session", text: `prompt ${i}`, insertedAt: Date.now() - i * 1_000, state: "sent" };
        localStorage.setItem(prefix + entry.id, JSON.stringify(entry));
      }
    }, HISTORY);
    await openStandalone(page, origin);
    await page.getByRole("button", { name: "Open composer" }).first().click();
    await page.locator(BOX).waitFor({ state: "visible" });
    if (!await page.locator(RECENT).isVisible()) await page.locator(".composer-more").click();
    await page.locator(RECENT).click();
    const more = page.locator(".attachment-page__composer-history-more > button");
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await more.scrollIntoViewIfNeeded();
      const shape = await more.evaluate((button) => {
        const list = button.closest("ul");
        const [own, around, clear, close] = [button, list, ...list.parentElement.querySelectorAll(".attachment-page__composer-history-header-actions > button")].map((node) => node.getBoundingClientRect());
        return {
          text: button.textContent, tall: own.height >= 44, wide: own.width > around.width - 24, inside: own.left >= around.left && own.right <= around.right && own.bottom <= around.bottom,
          fits: button.scrollWidth <= button.clientWidth && list.scrollWidth <= list.clientWidth, header: clear.top === close.top && close.right <= around.right,
          lines: list.parentElement.querySelector(".attachment-page__composer-history-tabs").getBoundingClientRect().top === close.top ? 1 : 2,
        };
      });
      assert.deepEqual(shape, { text: "Show more (50 older)", tall: true, wide: true, inside: true, fits: true, header: true, lines: width === 390 ? 1 : 2 }, `${width} px wide`);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `more-${width}-${ENGINE}.png`) });
    }
    const list = page.locator(".attachment-page__composer-history-list");
    const beforeScroll = await list.evaluate((el) => el.scrollTop);
    assert.ok(beforeScroll > 0, `styled list must be scrolled before Show more (got ${beforeScroll})`);
    await more.click();
    const afterScroll = await list.evaluate((el) => el.scrollTop);
    assert.ok(Math.abs(afterScroll - beforeScroll) < 60, `scroll offset must stay near ${beforeScroll} (got ${afterScroll})`);
    assert.deepEqual([await page.locator(ROWS).count(), await more.count()], [150, 0], "the rest is shown");
  } finally {
    await context.close();
  }
}

async function keepWithDraft(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(origin);
  const [{ workspace_id: id }] = (await readState(origin)).workspaces;
  await postControl(origin, { quickShells: [{ name: `persea-ephem-${"1".repeat(16)}`, workspaceScope: `ws:${id}` }] });
  const { context, page } = await openPage(browser, DESKTOP, watched);
  try {
    await openWorkspace(page, origin, 1);
    await openQuickShell(page, "button.ws-workspace-quick-shell");
    const shell = page.locator(".persea-quick-shell__pane:not([hidden])");
    await shell.getByRole("button", { name: "Open composer" }).first().click();
    await shell.locator(BOX).fill("a draft from the quick shell");
    // Straight on, before the pause that saves it.
    await page.locator('.persea-quick-shell[data-open="true"] .persea-quick-shell__btn--keep').click();
    await page.locator("form.persea-quick-shell__keep").waitFor();
    await page.keyboard.press("Enter");
    const pane = page.locator('.ws-cell[data-ws-session="project"][data-ws-state="live"]');
    await pane.waitFor();
    await until(async () => (await pane.locator(BOX).inputValue()) === "a draft from the quick shell" || pane.locator(BOX).inputValue(), "the kept session has the draft");
    assert.equal(await pane.locator(BOX).isVisible(), true);
    assert.deepEqual(await history(page), [], "and nothing is listed");
    await page.reload();
    await pane.waitFor();
    assert.equal(await pane.locator(BOX).inputValue(), "a draft from the quick shell", "also after a reload");
  } finally {
    await context.close();
  }
}

const alone = {
  reloadAfterInsert, insertThenType, clearedText, tabGoneAfterInsert, sessionSwitch, otherTab, staleTabCopy, historyRace, previousVersion, inUse, openState, firstScope,
  fullStorage, crashAtHandoff, replacedDraft, twoTabsAtOnce, lateRetry, staleIndex, movedWhileWritten, longestInsert, clearedElsewhere, browsingEnds, closedWithDraft,
};
const product = {
  productReload: (...args) => productReload(...args, DESKTOP, "workspace", (page, origin) => openWorkspace(page, origin, 1)),
  productReloadPhone: (...args) => productReload(...args, PHONE, "phone", openStandalone),
  keepWithDraft, longList,
};

(async () => {
  const only = process.env.PERSEA_COMPOSER_DURABILITY_CASE;
  const wanted = ([name]) => !only || only.split(",").includes(name);
  const site = await serve(await buildComposer());
  const browser = await launchBrowser(ENGINE);
  const aloneCase = async ([name, run]) => {
    const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
    const watched = [];
    context.on("weberror", (error) => watched.push(String(error.error())));
    context.on("console", (message) => watched.push(message.text()));
    const open = async (scope, page) => {
      const target = page ?? await context.newPage();
      await target.goto(`${site.origin}/${scope === undefined ? "" : `?scope=${scope}`}`);
      return target;
    };
    try {
      await run({ context, open });
      assert.deepEqual(watched, [], "console and page errors");
    } catch (error) {
      throw new Error(`${name}: ${error.message}`, { cause: error });
    } finally {
      await context.close();
    }
    console.log(`ok - ${name}`);
  };
  const productCase = async ([name, run]) => {
    const fixture = await startWorkspaceFixture(UI, { tls: ENGINE === "webkit", playwrightScreenshotStyle: true });
    const watched = [];
    try {
      await run(browser, fixture, watched);
      // xterm.js notes slow frames of a loaded machine, as in other suites.
      assert.deepEqual(watched.filter((line) => !line.startsWith("warning: task queue exceeded allotted deadline")), [], "console, page errors and failed requests");
    } catch (error) {
      throw new Error(`${name}: ${error.message}`, { cause: error });
    } finally {
      await fixture.close();
    }
    console.log(`ok - ${name}`);
  };
  const failed = [];
  const lane = async (cases, runCase) => {
    for (const item of cases) await runCase(item).catch((error) => { failed.push(error); console.log(`not ok - ${error.message}`); });
  };
  const cases = Object.entries(alone).filter(wanted);
  try {
    // First, and by itself: it depends on time.
    await lane(Object.entries({ steadyTyping }).filter(wanted), aloneCase);
    await Promise.all([
      lane(cases.filter((_, index) => index % 2 === 0), aloneCase),
      lane(cases.filter((_, index) => index % 2 === 1), aloneCase),
      lane(Object.entries(product).filter(wanted), productCase),
    ]);
  } finally {
    await browser.close();
    site.close();
  }
  if (failed.length > 0) throw failed[0];
  console.log(`composer durability passed (${ENGINE})`);
})().catch((error) => { console.error(error); process.exit(1); });
