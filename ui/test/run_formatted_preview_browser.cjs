"use strict";

// Formatted preview of a terminal selection, in Chromium and WebKit over TLS:
// a mouse selection, touch Select on a phone, Reader Split and an Alt-drag
// rectangle; what the dialog shows and copies; that it owns Escape and gives
// focus and selection back; that it goes when its pane does. None of it may send
// the terminal a byte or a resize, publish to the shared clipboard, or leave a
// console message, CSP violation or worker behind.

const assert = require("node:assert/strict");
const path = require("node:path");
const playwright = require("playwright");
const { startFixture } = require("./unified_reopen_fixture.cjs");
const { startWorkspaceFixture } = require("./workspace_fixture.cjs");

const UI = path.resolve(__dirname, "..");
const ENGINE = process.env.PERSEA_PREVIEW_ENGINE || "chromium";
const DESKTOP = { width: 1280, height: 860 };
const PHONE = { width: 390, height: 844 };

// An agent's answer: a bullet, and everything after it inside a margin.
const DIAGRAM = [
  "      ┌━━━━━━━━━┐",
  "      │ ★ start │",
  "      └────┬────┘",
  "           ▼",
  "┌─────────┐   ┌─────────┐",
  "│ ● left  │──▶│ ↑ right │",
  "└─────────┘   └─────────┘",
];
const CODE = "def f(x):\n    return x + 1  # keep";
// Two things that are wider than a phone.
const FILE = "./out/a_path_that_is_too_long_for_a_phone_to_show_on_one_line.txt";
const NAME = "a_name_that_leaves_a_phone_no_room_for_its_value";
const ANSWER = [
  "The estimate and its plan:",
  "",
  "  # Sampling result",
  `  ${FILE}`,
  "",
  "  \\[",
  "  \\mathbb E[X_{isr}] = 1 - \\frac{\\binom{N-x}{m}}{\\binom Nm}",
  "  \\]",
  "",
  ...DIAGRAM.map((line) => `  ${line}`),
  "",
  "  ```python",
  ...CODE.split("\n").map((line) => `  ${line}`),
  "  ```",
  "",
  "  | name | value |",
  "  |------|-------|",
  `  | ${NAME} | 1 |`,
  "",
  "  > quoted, see [notes](./notes.md) and ![pic](./pic.png)",
];
/** A link that an agent wrapped by itself, which the terminal's own Copy joins again. */
const WRAPPED_LINK = ["Docs:", "https://example.test/docs/formatted-", "preview/index.html"];
const FIRST = ["The estimate", "The estimate"];
const LAST = ["quoted, see", "pic.png)"];

/** The fixtures send one byte per character, so they get the UTF-8 bytes. */
const screen = (lines) => Buffer.from(`\x1b[2J\x1b[H${lines.join("\r\n")}\r\n\r\nscreen-ready`, "utf8").toString("latin1");

async function launch() {
  return playwright[ENGINE].launch({
    headless: true,
    ...(ENGINE === "chromium" ? { executablePath: require("./browser_path.cjs")(), args: ["--no-sandbox"] } : {}),
  });
}

/** A page that records everything the preview must not cause. */
async function openPage(browser, viewport, touch = false) {
  const context = await browser.newContext({ viewport, ignoreHTTPSErrors: true, ...(touch ? { hasTouch: true, isMobile: true } : {}) });
  context.setDefaultTimeout(15_000);
  await context.addInitScript(() => {
    window.__csp = [];
    document.addEventListener("securitypolicyviolation", (event) => window.__csp.push(`${event.violatedDirective} ${event.blockedURI}`));
    window.__copied = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text) => { window.__copied.push(text); } } });
  });
  const page = await context.newPage();
  const problems = [];
  const requests = [];
  page.on("pageerror", (error) => problems.push(`pageerror ${error}`));
  page.on("console", (message) => {
    // xterm says this about its own redraws when the machine is busy.
    if (!message.text().startsWith("task queue exceeded allotted deadline")) problems.push(`${message.type()} ${message.text()}`);
  });
  page.on("request", (request) => {
    if (!request.url().startsWith("blob:")) requests.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  const finish = async (label) => {
    assert.deepEqual([...problems, ...await page.evaluate(() => window.__csp)], [], `${label}: console and CSP stay clean`);
    await context.close();
    console.log(`formatted preview ${ENGINE}: ${label} PASS`);
  };
  return { page, requests, finish };
}

/** Client coordinates of the first or last character of `needle` on the row holding `rowText`. */
async function pointAt(page, rows, [rowText, needle], end = false) {
  const point = await page.evaluate(({ rows, rowText, needle, end }) => {
    const row = [...document.querySelectorAll(rows)].filter((el) => el.textContent.includes(rowText)).at(-1);
    if (!row) return undefined;
    let rest = row.textContent.indexOf(needle) + (end ? needle.length - 1 : 0);
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (rest < node.data.length) {
        const range = document.createRange();
        range.setStart(node, rest);
        range.setEnd(node, rest + 1);
        const box = range.getBoundingClientRect();
        return { x: end ? box.right - 1 : box.left + 1, y: box.top + box.height / 2 };
      }
      rest -= node.data.length;
    }
    return undefined;
  }, { rows, rowText, needle, end });
  assert.ok(point, `row on screen: ${rowText}`);
  return point;
}

async function drag(page, from, to) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
}

/** Stands in for the native selection handles, which no engine lets a test drag. */
async function selectFrozen(page, first, last) {
  await page.evaluate(({ first, last }) => {
    const point = ([rowText, needle], end) => {
      const row = [...document.querySelectorAll(".persea-unified-select__row")].find((el) => el.textContent.includes(rowText));
      let rest = row.textContent.indexOf(needle) + (end ? needle.length : 0);
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (rest <= node.data.length) return [node, rest];
        rest -= node.data.length;
      }
      return [row, 0];
    };
    getSelection().setBaseAndExtent(...point(first, false), ...point(last, true));
  }, { first, last });
  await page.locator('.persea-unified-toolbar-paste[data-paste-state="copy"]').waitFor();
}

const quickActions = (scope) => scope.locator(".persea-unified-quick-actions");
const previewTile = (scope) => scope.locator(".persea-unified-sheet__tile", { hasText: "Preview formatted" });
const dialogOf = (page) => page.locator("dialog.persea-formatted");
const control = (page, name) => dialogOf(page).locator(".persea-formatted__header button", { hasText: new RegExp(`^${name}$`) });

async function openFromSheet(page, scope = page) {
  await quickActions(scope).click();
  await previewTile(scope).click();
  await dialogOf(page).waitFor();
}

const mathDrawn = (page) => page.waitForFunction(() => document.querySelector(".persea-formatted [data-math]")?.dataset.mathState === "rendered");
const visibleText = (page, selector) => dialogOf(page).locator(selector).evaluate((el) => (el.hidden ? undefined : el.textContent));
const rawText = (page) => visibleText(page, ".persea-formatted__body > pre");

/** What the dialog must make of ANSWER, however it was selected. */
async function assertAnswer(page, label) {
  await mathDrawn(page);
  const seen = await dialogOf(page).evaluate((dialog) => {
    const doc = dialog.querySelector("article");
    const pre = [...doc.querySelectorAll(".persea-md-code")].find((card) => card.querySelector(".persea-md-code__label").textContent === "Diagram").querySelector("pre");
    // Where characters are drawn: the ones named must share a column.
    const drawn = (line, char) => {
      let rest = pre.textContent.split("\n").slice(0, line).join("\n").length + (line ? 1 : 0) + pre.textContent.split("\n")[line].indexOf(char);
      const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (rest < node.data.length) {
          const range = document.createRange();
          range.setStart(node, rest);
          range.setEnd(node, rest + 1);
          const box = range.getBoundingClientRect();
          return (box.left + box.right) / 2;
        }
        rest -= node.data.length;
      }
      return NaN;
    };
    const [numerator, denominator] = doc.querySelector("mfrac").children;
    return {
      headings: [...doc.querySelectorAll("h1")].map((el) => el.textContent),
      stacked: numerator.getBoundingClientRect().bottom <= denominator.getBoundingClientRect().top + 1,
      diagram: pre.textContent,
      columns: [drawn(0, "┐") - drawn(2, "┘"), drawn(2, "┬") - drawn(3, "▼"), drawn(4, "┐") - drawn(6, "┘")].map((gap) => Math.abs(gap)),
      code: [...doc.querySelectorAll(".persea-md-code")].map((card) => card.querySelector(".persea-md-code__label").textContent),
      file: doc.querySelector("h1 + p").textContent,
      cells: [...doc.querySelectorAll("th, td")].map((el) => el.textContent),
      quote: doc.querySelector("blockquote").textContent,
      reachable: doc.querySelectorAll("a, img, .persea-md-rel-link").length,
      inlineStyles: dialog.querySelectorAll("[style]").length,
      sideways: dialog.querySelector(".persea-formatted__body").scrollWidth - dialog.querySelector(".persea-formatted__body").clientWidth,
    };
  });
  assert.deepEqual(seen.headings, ["Sampling result"], `${label}: a heading inside the margin is a heading`);
  assert.ok(seen.stacked, `${label}: the formula is drawn`);
  assert.equal(seen.diagram, DIAGRAM.join("\n"), `${label}: the diagram loses the margin and keeps its shape`);
  assert.ok(Math.max(...seen.columns) < 1, `${label}: its symbols keep their columns, off by ${seen.columns.map((gap) => gap.toFixed(2))}`);
  assert.deepEqual(seen.code, ["Diagram", "Python"], label);
  assert.equal(seen.file, FILE, `${label}: a path in the text`);
  assert.deepEqual(seen.cells, ["name", "value", NAME, "1"], `${label}: the table`);
  assert.equal(seen.quote, "quoted, see [notes](./notes.md) and ![pic](./pic.png)", `${label}: the quote`);
  assert.equal(seen.reachable, 0, `${label}: a file link and an image stay text`);
  assert.equal(seen.inlineStyles, 0, `${label}: no inline styles`);
  assert.ok(seen.sideways <= 0, `${label}: the page does not scroll sideways, off by ${seen.sideways}`);
}

async function assertQuiet(before, after, requests, label) {
  const traffic = (snapshot) => snapshot.attachments.map((attachment) => [attachment.inputs, attachment.resizeRequests]);
  assert.deepEqual(traffic(after), traffic(before), `${label}: the terminal gets no input and no resize`);
  assert.equal(after.attachments.length, before.attachments.length, `${label}: no new connection`);
  assert.deepEqual(requests.filter((request) => !request.startsWith("GET ")), [], `${label}: nothing is sent, so nothing is shared`);
}

/** A native Escape press held long enough to repeat. */
async function holdEscape(page) {
  for (let i = 0; i < 4; i += 1) await page.keyboard.down("Escape");
  await page.keyboard.up("Escape");
}

async function mouseCase({ browser, fixture, api, control: set, snapshot }) {
  const label = "mouse selection";
  await set({ reset: true, geometryA: { columns: 100, rows: 34 }, preferences: { font_size: 14, terminal_position: "top-left" } });
  const { page, requests, finish } = await openPage(browser, DESKTOP);
  await openTerminal(page, fixture, api);
  await quickActions(page).click();
  assert.equal(await previewTile(page).isVisible(), false, "without a selection there is nothing to preview");
  await page.keyboard.press("Escape");
  await set({ writeLive: screen([`• ${ANSWER[0]}`, ...ANSWER.slice(1)]) });
  await page.getByText("screen-ready").first().waitFor();

  const rows = ".xterm-rows > div";
  await drag(page, await pointAt(page, rows, FIRST), await pointAt(page, rows, LAST, true));
  const before = await snapshot();
  requests.length = 0;
  await openFromSheet(page);
  await assertAnswer(page, label);
  assert.ok(await page.evaluate(() => document.activeElement.matches(".persea-formatted__body")), "the document has focus, so keys scroll it");
  assert.equal(await page.locator(".persea-unified-sheet").isVisible(), false, "the sheet has made way");

  const card = dialogOf(page).locator(".persea-md-code").filter({ hasText: "Python" });
  await card.locator(".persea-md-code__copy").click();
  await card.locator(".persea-md-code__status", { hasText: "Copied" }).waitFor();
  await control(page, "Raw").click();
  assert.equal(await rawText(page), ANSWER.join("\n"), "Raw is the selection as it stands");
  assert.equal(await visibleText(page, "article"), undefined, "one view at a time");
  await control(page, "Copy").click();
  await control(page, "Copied").waitFor();
  assert.deepEqual(await page.evaluate(() => window.__copied), [CODE, ANSWER.join("\n")], "both copies are exact");
  await control(page, "Formatted").click();
  assert.equal(await rawText(page), undefined, "and back");
  // With nothing selected in the dialog, the copy shortcut would find the terminal's selection.
  await page.keyboard.press("Control+c");
  await dialogOf(page).locator("h2").click();
  await page.keyboard.press("Control+c");
  await page.keyboard.type("ls \r");

  // Later output does not change what was captured.
  await set({ writeLive: screen(["replaced"]) });
  await page.waitForFunction(() => document.querySelector(".xterm-rows").textContent.includes("replaced"));
  await control(page, "Raw").click();
  assert.equal(await rawText(page), ANSWER.join("\n"), "the captured text is fixed");

  assert.deepEqual(page.workers().map((worker) => new URL(worker.url()).pathname).sort(), ["/liveness-worker.js", "/math-worker.js"], "one worker draws the formula");
  await holdEscape(page);
  await dialogOf(page).waitFor({ state: "detached" });
  await page.waitForFunction(() => document.activeElement.matches(".xterm-helper-textarea"));
  await new Promise((resolve) => setTimeout(resolve, 150));
  await assertQuiet(before, await snapshot(), requests, label);
  assert.deepEqual(requests, ["GET /math-worker.js"], "the formula needs its worker and nothing else");
  assert.deepEqual(page.workers().map((worker) => new URL(worker.url()).pathname), ["/liveness-worker.js"], "which stops with the preview");

  await page.keyboard.press("Escape");
  await page.keyboard.type("z");
  const typed = async () => assert.equal((await snapshot()).attachments.at(-1).inputs.join(""), "\x1bz", "the terminal has its keyboard back");
  await eventually(typed);

  // Without a mouse: focus returns to the button that opened the sheet, as the tile is gone.
  await drag(page, await pointAt(page, rows, ["replaced", "replaced"]), await pointAt(page, rows, ["replaced", "replaced"], true));
  for (const button of [quickActions(page), previewTile(page)]) {
    await button.focus();
    await page.keyboard.press("Enter");
  }
  assert.equal(await dialogOf(page).locator("article").textContent(), "replaced");
  await page.keyboard.press("Escape");
  await dialogOf(page).waitFor({ state: "detached" });
  assert.ok(await quickActions(page).evaluate((el) => el === document.activeElement), "focus is where the keyboard user left it");
  await typed();
  await finish(label);
}

async function phoneCase({ browser, fixture, api, control: set, snapshot }) {
  const label = "touch Select";
  await set({ reset: true, geometryA: { columns: 72, rows: 34 }, preferences: { font_size: 12, terminal_position: "top-left" } });
  const { page, requests, finish } = await openPage(browser, PHONE, true);
  await openTerminal(page, fixture, api);
  await set({ writeLive: screen([`• ${ANSWER[0]}`, ...ANSWER.slice(1)]) });
  await page.getByText("screen-ready").first().waitFor();
  const before = await snapshot();
  requests.length = 0;
  await page.locator(".persea-unified-select-context").tap();
  await page.locator(".persea-unified-select").waitFor();
  await selectFrozen(page, FIRST, LAST);

  const highlighted = () => page.evaluate(() => document.querySelector(".persea-unified-select__body").contains(getSelection().anchorNode) && !getSelection().isCollapsed);
  // iOS drops the highlight on a tap. Here the button does, and the page hears of it before the finger lifts.
  await page.evaluate(() => {
    document.querySelector(".persea-unified-quick-actions").addEventListener("pointerdown", () => {
      getSelection().removeAllRanges();
      document.dispatchEvent(new Event("selectionchange"));
    }, { once: true });
  });
  await quickActions(page).tap();
  await previewTile(page).waitFor();
  assert.equal(await highlighted(), false, "the highlight is gone");
  await page.locator(".persea-unified-sheet__tile", { hasText: "Close" }).first().tap();
  assert.equal(await highlighted(), true, "closing the sheet brings it back");

  // It may also go while the sheet is open.
  await quickActions(page).tap();
  await previewTile(page).waitFor();
  await page.evaluate(() => new Promise((resolve) => {
    document.addEventListener("selectionchange", () => setTimeout(resolve, 0), { once: true });
    getSelection().removeAllRanges();
  }));
  await previewTile(page).tap();
  await dialogOf(page).waitFor();
  await assertAnswer(page, label);
  const layout = () => dialogOf(page).evaluate((dialog) => {
    const { left, top, width, height } = dialog.getBoundingClientRect();
    const boxes = [...dialog.querySelectorAll(".persea-formatted__header button")].map((el) => el.getBoundingClientRect());
    return {
      dialog: [left, top, width, height],
      small: boxes.filter((box) => box.width < 44 || box.height < 44).length,
      outside: boxes.filter((box) => box.left < 0 || box.right > innerWidth + 0.5).length,
      overlapping: boxes.filter((box, i) => i > 0 && box.left < boxes[i - 1].right - 1.5).length,
    };
  });
  assert.deepEqual(await layout(), { dialog: [0, 0, PHONE.width, PHONE.height], small: 0, outside: 0, overlapping: 0 }, "it fills the phone, with thumb-sized buttons");
  for (const [width, height] of [[320, 568], [844, 390]]) {
    await page.setViewportSize({ width, height });
    await page.waitForFunction((width) => document.querySelector(".persea-formatted").getBoundingClientRect().width === width, width);
    assert.deepEqual(await layout(), { dialog: [0, 0, width, height], small: 0, outside: 0, overlapping: 0 }, `and ${width}×${height}`);
  }
  await page.setViewportSize(PHONE);

  await control(page, "Raw").tap();
  assert.equal(await rawText(page), ANSWER.join("\n"), "Raw is the selection as it stands");
  await holdEscape(page);
  await dialogOf(page).waitFor({ state: "detached" });
  const left = () => page.evaluate(() => ({
    select: !document.querySelector(".persea-unified-select").hidden,
    slot: document.querySelector(".persea-unified-toolbar-paste").textContent,
    keyboard: document.activeElement.matches("textarea, input"),
  }));
  assert.deepEqual(await left(), { select: true, slot: "Copy", keyboard: false }, "Escape closes the preview only: Select and its text remain, without a keyboard");
  assert.equal(await highlighted(), true, "with its highlight");

  await quickActions(page).tap();
  await previewTile(page).tap();
  await dialogOf(page).waitFor();
  // Just opened, the copy shortcut can still find the selection behind the dialog.
  await page.keyboard.press("Control+c");
  await page.locator(".persea-formatted__close").tap();
  await dialogOf(page).waitFor({ state: "detached" });
  assert.deepEqual([await left(), await highlighted()], [{ select: true, slot: "Copy", keyboard: false }, true], "closing with the button leaves the same behind");
  assert.deepEqual(await page.evaluate(() => window.__copied), [], "nothing was copied unasked");
  await assertQuiet(before, await snapshot(), requests, label);
  await page.keyboard.press("Escape");
  await page.locator(".persea-unified-select").waitFor({ state: "hidden" });
  await finish(label);
}

async function limitsCase({ browser, fixture, api, control: set, snapshot }) {
  const label = "size, workers and copying";
  await set({ reset: true, geometryA: { columns: 100, rows: 34 }, preferences: { font_size: 14, terminal_position: "top-left" } });
  const { page, requests, finish } = await openPage(browser, DESKTOP);
  await openTerminal(page, fixture, api);
  const plain = ["Plain words cost $5 to $10.", "", "```sh", "echo $$", "```", "", "┌───┐", "│ a │", "└───┘"];
  await set({ writeLive: screen([...plain, "", "```mermaid", "graph TD", '  A["persea-inert-style &lt;style&gt;"] --> B', "```", "", "\\[", "x^2 + y = 1", "\\]", "the end"]) });
  await page.getByText("screen-ready").first().waitFor();
  const before = await snapshot();
  requests.length = 0;
  await page.locator(".persea-unified-select-context").click();
  await page.locator(".persea-unified-select").waitFor();

  await selectFrozen(page, ["Plain words", "Plain"], ["└───┘", "└───┘"]);
  await openFromSheet(page);
  assert.equal(await dialogOf(page).locator(".persea-md-code").count(), 2, "code and drawing");
  await page.waitForTimeout(200);
  assert.deepEqual(requests, [], "a selection without formulas or diagrams loads nothing");
  await page.keyboard.press("Escape");
  await dialogOf(page).waitFor({ state: "detached" });

  await selectFrozen(page, ["Plain words", "Plain"], ["the end", "the end"]);
  await openFromSheet(page);
  await dialogOf(page).locator('.persea-mermaid img[src^="blob:"]').waitFor();
  await mathDrawn(page);
  assert.deepEqual(requests.splice(0).sort(), ["GET /math-worker.js", "GET /mermaid-worker.js"], "each worker comes with its first use");
  await page.locator(".persea-formatted__close").click();
  await dialogOf(page).waitFor({ state: "detached" });
  // Closed while both are still loading: neither may finish into a page that moved on.
  await openFromSheet(page);
  await page.locator(".persea-formatted__close").click();
  await eventually(async () => assert.deepEqual(page.workers().map((worker) => new URL(worker.url()).pathname), ["/liveness-worker.js"], "closing stops them at once"));

  // A browser without the clipboard API copies through a selected field, which
  // has to stand inside the dialog: the page behind it is inert.
  await openFromSheet(page);
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    window.__native = [];
    document.addEventListener("copy", () => { const field = document.activeElement; window.__native.push(field.value?.slice(field.selectionStart, field.selectionEnd)); });
  });
  await control(page, "Copy").click();
  await control(page, "Copied").waitFor();
  const wanted = await rawTextAfterToggle(page);
  assert.deepEqual(await page.evaluate(() => window.__native), [wanted], "the fallback copies the same text");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.locator(".persea-unified-select").waitFor({ state: "hidden" });

  // Over the limit, Raw shows the beginning and Copy takes everything.
  const long = Array.from({ length: 900 }, (_, i) => `${String(i).padStart(4, "0")} ${"─".repeat(60)}`);
  for (let i = 0; i < long.length; i += 300) await set({ writeLive: Buffer.from(`${long.slice(i, i + 300).join("\r\n")}\r\n`, "utf8").toString("latin1") });
  await page.waitForFunction(() => document.querySelector(".xterm-rows").textContent.includes("0899"));
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text) => { window.__copied.push(text); } } }));
  await page.locator(".persea-unified-select-context").click();
  await page.locator(".persea-unified-select").waitFor();
  await selectFrozen(page, ["0000 ─", "0000"], ["0899 ─", "0899"]);
  await openFromSheet(page);
  const [start, end] = [long.join("\n"), `\n${long.at(-1)}`];
  const all = start.slice(0, start.length - end.length + 5);
  assert.ok(Buffer.byteLength(all) > 128 * 1024, "the selection is over the limit");
  assert.equal(await control(page, "Formatted").isDisabled(), true, "it is not formatted");
  assert.match(await dialogOf(page).locator(".persea-formatted__notice").innerText(), /too large to format/, "and says why");
  const shown = await rawText(page);
  assert.ok(all.startsWith(`${shown}\n`) && Buffer.byteLength(shown) <= 128 * 1024 && Buffer.byteLength(shown) > 127 * 1024, "Raw shows the lines that fit");
  await control(page, "Copy").click();
  await control(page, "Copied").waitFor();
  assert.equal((await page.evaluate(() => window.__copied)).at(-1) === all, true, "Copy takes all of it");
  await page.keyboard.press("Escape");
  await assertQuiet(before, await snapshot(), requests, label);
  await finish(label);
}

async function rawTextAfterToggle(page) {
  await control(page, "Raw").click();
  return rawText(page);
}

async function rectangleCase({ browser, fixture, api, control: set }) {
  const label = "rectangle and mid-line selections";
  await set({ reset: true, geometryA: { columns: 100, rows: 34 }, preferences: { font_size: 14, terminal_position: "top-left" } });
  const { page, finish } = await openPage(browser, DESKTOP);
  await openTerminal(page, fixture, api);
  const box = ["┌─────┐", "│ one │", "└──┬──┘", "   ▼", "┌─────┐", "│ two │", "└─────┘"];
  await set({ writeLive: screen(["  As drawn here:", "", ...box.map((line, i) => `          ${line.padEnd(20)}note ${i}`), "", "  # Next"]) });
  await page.getByText("screen-ready").first().waitFor();
  const rows = ".xterm-rows > div";
  const diagram = () => dialogOf(page).locator(".persea-md-code pre").textContent();

  await page.keyboard.down("Alt");
  await drag(page, await pointAt(page, rows, ["note 0", "┌"]), await pointAt(page, rows, ["note 6", "┘"], true));
  await page.keyboard.up("Alt");
  await openFromSheet(page);
  assert.equal(await diagram(), box.map((line) => line.padEnd(7)).join("\n"), "a rectangle cuts every row alike, so its first line is not moved");
  await page.keyboard.press("Escape");
  await dialogOf(page).waitFor({ state: "detached" });

  await drag(page, await pointAt(page, rows, ["As drawn", "drawn"]), await pointAt(page, rows, ["# Next", "Next"], true));
  await openFromSheet(page);
  assert.equal(await dialogOf(page).locator("article p").first().textContent(), "drawn here:", "a selection may start inside a sentence");
  assert.equal(await dialogOf(page).locator("h1").textContent(), "Next", "the lines below it still lose their margin");
  assert.equal(await diagram(), box.map((line, i) => `        ${line.padEnd(20)}note ${i}`).join("\n"), "and keep their shape");
  await finish(label);
}

async function replacedCase({ browser, fixture, api, control: set, snapshot }) {
  const label = "session replaced";
  await set({ reset: true, switchSessions: true, geometryA: { columns: 100, rows: 34 } });
  const { page, finish } = await openPage(browser, DESKTOP);
  await openTerminal(page, fixture, api);
  await set({ writeLive: screen(ANSWER) });
  await page.getByText("screen-ready").first().waitFor();
  // While a switch waits for the server, the old terminal can still be used.
  let answer;
  const answered = new Promise((resolve) => { answer = resolve; });
  await page.route("**/api/session-adoptions", (route) => answered.then(() => route.continue()));
  await page.locator(".persea-unified-tag").click();
  await page.locator('.persea-session-switcher__row[aria-label="Switch to beta"]').click();
  await page.locator(".persea-unified-select-context").click();
  await page.locator(".persea-unified-select").waitFor();
  await selectFrozen(page, FIRST, LAST);
  await openFromSheet(page);
  answer();
  await dialogOf(page).waitFor({ state: "detached" });
  await eventually(async () => assert.equal((await snapshot()).attachments.at(-1).session, "B", "the other session is connected"));
  assert.equal(await page.locator(".persea-unified-select").isVisible(), false, "and nothing of the old one is left");
  await finish(label);
}

async function workspaceCase(browser) {
  const label = "workspace and Reader Split";
  const fixture = await startWorkspaceFixture(UI, { tls: true, sessions: ["ws01", "ws02", "ws03"] });
  const api = await playwright.request.newContext({ baseURL: fixture.origin, ignoreHTTPSErrors: true });
  const set = async (data) => (await api.post("/__fixture/control", { data })).json();
  const snapshot = async () => (await api.get("/__fixture/control")).json();
  try {
    const leaf = (name) => ({ kind: "leaf", session: { realm: "local", server: "private", name }, on_missing: "offer" });
    await set({
      reset: true, sessions: ["ws01", "ws02", "ws03"], preferences: { font_size: 13, terminal_position: "top-left" },
      workspace: { name: "Alpha", tree: { kind: "split", direction: "row", weights: [3, 1], children: [leaf("ws01"), leaf("ws02")] } },
    });
    await set({ workspace: { name: "Beta", tree: leaf("ws03") } });
    await set({ session: "ws01", columns: 90, rows: 34 });
    const { page, requests, finish } = await openPage(browser, DESKTOP);
    // The switcher only follows real clicks, and a real click cannot reach it
    // through a modal dialog: its handler is called the way a click would.
    await page.addInitScript(() => {
      const listen = EventTarget.prototype.addEventListener;
      EventTarget.prototype.addEventListener = function (type, handler, options) {
        if (type === "click" && this instanceof HTMLAnchorElement && this.matches(".ws-workspace-switcher__item")) this.__click = handler;
        return listen.call(this, type, handler, options);
      };
    });
    await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=Alpha`);
    await page.getByRole("button", { name: /^Open workspace/ }).click();
    await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
    const underlined = WRAPPED_LINK.slice(1).map((part) => `\x1b[4m${part}\x1b[24m`);
    await set({ session: "ws01", writeLive: screen([`• ${ANSWER[0]}`, ...ANSWER.slice(1), "", "https://example.test/a", WRAPPED_LINK[0], ...underlined]) });
    const pane = page.locator('.ws-cell[data-ws-session="ws01"]');
    await pane.getByText("screen-ready").first().waitFor();

    // Reader Split has its own selection, and the same dialog behind a button.
    await quickActions(pane).click();
    await pane.locator(".persea-unified-sheet__tile", { hasText: "Reader split" }).click();
    const readerPreview = pane.locator(".persea-unified-reader__preview");
    await pane.locator(".persea-unified-reader").waitFor();
    assert.equal(await readerPreview.isVisible(), false, "without a selection the reader offers no preview");
    const settled = await snapshot();
    requests.length = 0;
    const rows = '.ws-cell[data-ws-session="ws01"] .persea-unified-reader .persea-unified-history__row';
    await pane.locator(".persea-unified-reader__scroll").evaluate((el) => { el.scrollTop = 0; });
    await page.locator(rows, { hasText: "● left" }).waitFor();
    await drag(page, await pointAt(page, rows, ["● left", "┌"].map((text, i) => (i ? "│" : text))), await pointAt(page, rows, ["return x + 1", "keep"], true));
    await readerPreview.click();
    await dialogOf(page).waitFor();
    assert.equal(await dialogOf(page).locator(".persea-md-code pre").first().textContent(), DIAGRAM.slice(5).join("\n"), "the first row gets the margin back that the selection left out");
    assert.match(await rawTextAfterToggle(page), /^│ ● left {2}│──▶│ ↑ right │\n {2}└─+┘ {3}└─+┘\n\n {2}```python\n {2}def f\(x\):\n {6}return x \+ 1 {2}# keep$/, "it shows what is selected in the reader");
    await page.keyboard.press("Escape");
    await dialogOf(page).waitFor({ state: "detached" });
    assert.equal(await pane.locator(".persea-unified-reader").isVisible(), true, "Escape leaves the reader open");

    await pane.locator(".persea-unified-reader__scroll").evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await drag(page, await pointAt(page, rows, ["Docs:", "Docs:"]), await pointAt(page, rows, ["preview/index.html", "preview/index.html"], true));
    await readerPreview.click();
    await dialogOf(page).waitFor();
    assert.equal(await rawTextAfterToggle(page), WRAPPED_LINK.join("\n"), "Raw keeps the line break inside a wrapped link");
    await control(page, "Copy").click();
    await eventually(async () => assert.equal(await page.evaluate(() => window.__copied.at(-1)), WRAPPED_LINK.join("\n"), "and so does the preview's Copy"));
    await page.keyboard.press("Escape");
    await dialogOf(page).waitFor({ state: "detached" });

    const [linkStart, linkEnd] = [false, true].map((end) => pointAt(page, rows, ["test/a", "https://example.test/a"], end));
    await drag(page, await linkStart, await linkEnd);
    await pane.locator(".persea-unified-reader__open-link").waitFor();
    assert.equal(await readerPreview.isVisible(), false, "a link by itself is opened, not formatted");
    await assertQuiet(settled, await snapshot(), requests, "Reader Split");
    await pane.locator(".persea-unified-reader__close").click();

    const showPreview = async () => {
      if (!await pane.locator(".persea-unified-select").isVisible()) await pane.locator(".persea-unified-select-context").click();
      await pane.locator(".persea-unified-select").waitFor();
      await selectFrozen(page, FIRST, LAST);
      await openFromSheet(page, pane);
    };
    const title = (name) => page.waitForFunction((name) => document.querySelector(".ws-workspace-title")?.textContent === name, name);
    await showPreview();
    await assertAnswer(page, label);
    await page.keyboard.press("Escape");
    await dialogOf(page).waitFor({ state: "detached" });
    assert.equal(await pane.locator(".persea-unified-select").isVisible(), true, "Escape stops at the dialog in a workspace too");

    // The pane is parked: its preview is discarded, not brought back with it.
    await page.locator(".ws-workspace-switcher__trigger").click();
    await page.locator(".ws-workspace-switcher__menu:not([hidden])").waitFor();
    await page.keyboard.press("Escape");
    await showPreview();
    await page.evaluate(() => document.querySelector('.ws-workspace-switcher__item[data-ws-workspace="Beta"]').__click({ isTrusted: true, button: 0, preventDefault() {} }));
    await title("Beta");
    await dialogOf(page).waitFor({ state: "detached" });
    assert.deepEqual(page.workers().map((worker) => new URL(worker.url()).pathname).filter((name) => name.includes("math")), [], "with its worker");
    await page.locator(".ws-workspace-switcher__trigger").click();
    await page.locator('.ws-workspace-switcher__item[data-ws-workspace="Alpha"]').click();
    await title("Alpha");
    await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "live");
    assert.equal(await dialogOf(page).count(), 0, "coming back shows the terminal");

    // Browser navigation tears the panes down.
    await showPreview();
    await page.evaluate(() => { location.hash = "#name=Beta"; });
    await dialogOf(page).waitFor({ state: "detached" });
    await finish(label);
  } finally {
    await api.dispose();
    await fixture.close();
  }
}

async function openTerminal(page, fixture, api) {
  const inventory = await (await api.get("/api/inventory")).json();
  const session = inventory.realms[0].servers[0].sessions[0];
  const hash = new URLSearchParams({ handle: session.handles.control, mode: "control", history: "1000", name: session.name, draft_scope: fixture.draftScope, engine: "unified-dev" });
  await page.goto(`${fixture.origin}/terminal?engine=unified-dev#${hash}`);
  await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent?.includes("fixture-live"));
}

async function eventually(check, timeoutMs = 10_000) {
  for (const end = Date.now() + timeoutMs; ;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > end) throw error;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
  }
}

async function main() {
  const browser = await launch();
  const only = process.env.PERSEA_PREVIEW_CASE;
  try {
    // Each case has a fixture of its own, so they can run side by side.
    await Promise.all([mouseCase, phoneCase, limitsCase, rectangleCase, replacedCase].filter((run) => !only || run.name === only).map(async (run) => {
      const fixture = await startFixture(UI, { tls: true });
      const api = await playwright.request.newContext({ baseURL: fixture.origin, ignoreHTTPSErrors: true });
      try {
        await run({
          browser, fixture, api,
          control: async (data) => (await api.post("/__fixture/control", { data })).json(),
          snapshot: async () => (await api.get("/__fixture/control")).json(),
        });
      } finally {
        await api.dispose();
        await fixture.close();
      }
    }).concat(!only || only === "workspaceCase" ? [workspaceCase(browser)] : []));
    console.log(`FORMATTED_PREVIEW_BROWSER_PASS engine=${ENGINE}`);
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error?.stack || error);
  process.exit(1);
});
