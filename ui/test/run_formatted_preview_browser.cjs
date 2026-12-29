"use strict";

// Formatted preview of terminal text, in Chromium and WebKit over TLS: a mouse
// selection, touch Select on a phone, Reader Split, an Alt-drag rectangle, and
// the answer on screen when nothing is selected; what the dialog shows and
// copies; that it owns Escape and gives focus and selection back; that it goes
// when its pane does; when and where View formulas appears. None of it may send
// the terminal a byte or a resize, publish to the shared clipboard, or leave a
// console message, CSP violation or worker behind.

const assert = require("node:assert/strict");
const path = require("node:path");
const playwright = require("playwright");
const { startFixture } = require("./unified_reopen_fixture.cjs");
const { startWorkspaceFixture } = require("./workspace_fixture.cjs");
const { postControl } = require("./workspace_browser_helpers.cjs");
const { expectNoResize, openDrawer, seed, shellName, THEMES } = require("./quick_shell_browser_helpers.cjs");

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
/** An answer with formulas in sentences, in a list and on lines of their own, wrapped at 72 columns. */
const FORMULAS = [
  "• The model for one response is",
  "",
  "  \\[",
  "  \\mathbb E[Y_{ij}] = a_i\\left[c_j D_{ij}+f_{ij}\\right].",
  "  \\]",
  "",
  "  The noise \\(\\varepsilon_{ij} \\sim \\mathcal N(0, \\sigma^2)\\) is shared by all of",
  "  them. Run find . \\( -name a \\) next. Each term then changes:",
  "",
  "  • first \\(\\mathbb E[Y_{ij} \\mid a_i] = a_i c_j D_{ij} + a_i f_{ij} +",
  "    \\operatorname{Cov}(a_i, f_{ij}) + \\operatorname{Var}(Z_{ij})\\) as a whole",
  "  • then",
  "",
  "      \\[",
  "      g_j \\quad\\longrightarrow\\quad g_j(t_i,\\text{first},\\text{second})",
  "      \\]",
  "",
  "           a + b",
  "  f(x)  =  ─────",
  "             c",
];
/** What a shell shows that only resembles a formula. */
const SHELL = [
  "$ find . \\( -name a -o -name b \\) -print",
  "$ sed 's/\\(a\\)/\\1/; s/\\(\\bfoo\\)/x/' notes",
  "$ grep '\\[[A-Z]+\\]' notes",
  "\\[[A-Z]+\\]",
  "$ if [ -f x ]; then echo $$; fi; echo \\$5",
  "4242",
];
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

const chipOf = (scope) => scope.locator(".persea-unified-formula-chip");
/** Longer than the pause after which the terminal looks for formulas again. */
const chipSettles = (page) => page.waitForTimeout(600);

/** Where the chip is, in what it belongs to, and what a click on its middle would hit. */
const chipPlace = (chip) => chip.evaluate((el) => {
  const box = el.getBoundingClientRect();
  const area = el.closest(".persea-unified-stage").querySelector(".persea-unified-scroll").getBoundingClientRect();
  const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  return {
    top: box.top - area.top, right: area.right - box.right, inside: box.left >= area.left && box.bottom <= area.bottom,
    height: box.height, bottom: box.bottom, clear: hit === el,
  };
});

/** Everything that must stay as it is when the chip comes and goes. */
const terminalLayout = (page) => page.evaluate(() => {
  const box = (selector) => { const { left, top, width, height } = document.querySelector(selector).getBoundingClientRect(); return [left, top, width, height]; };
  const rows = document.querySelector(".xterm-rows");
  const viewport = document.querySelector(".persea-unified-scroll");
  return JSON.stringify([
    ...[".persea-unified-toolbar", ".persea-unified-stage", ".persea-unified-scroll", ".xterm-screen"].map(box),
    getComputedStyle(rows).fontSize, rows.childElementCount, viewport.scrollTop, viewport.scrollHeight, viewport.scrollWidth,
  ]);
});

/** What the dialog must make of FORMULAS. */
async function assertFormulas(page, label) {
  await mathDrawn(page);
  const seen = await dialogOf(page).evaluate((dialog) => {
    const doc = dialog.querySelector("article");
    const body = dialog.querySelector(".persea-formatted__body");
    const formulas = [...doc.querySelectorAll("[data-math]")];
    const line = [...doc.querySelectorAll("p")].find((el) => el.textContent.includes("The noise"));
    return {
      drawn: formulas.map((el) => `${el.localName} ${el.dataset.mathState} ${el.querySelector("math")?.namespaceURI === "http://www.w3.org/1998/Math/MathML"}`),
      // Only the formula wider than a phone may leave its line.
      wide: formulas.map((el) => el.hasAttribute("data-math-wide")),
      cut: formulas.filter((el) => { const { left, right } = el.getBoundingClientRect(); const area = body.getBoundingClientRect(); return left < area.left || right > area.right; }).length,
      sentence: line.textContent.includes("Run find . \\( -name a \\) next."),
      inLine: line.querySelector("[data-math-inline]").getBoundingClientRect().height < 40,
      items: [...doc.querySelectorAll("li")].map((el) => el.textContent.split(" ")[0]),
      drawing: [...doc.querySelectorAll(".persea-md-code pre")].map((el) => el.textContent),
      sideways: body.scrollWidth - body.clientWidth,
      inlineStyles: dialog.querySelectorAll("[style]").length,
    };
  });
  assert.deepEqual(seen.drawn, ["div rendered true", "span rendered true", "span rendered true", "div rendered true"], `${label}: formulas in sentences and on their own lines are drawn`);
  assert.deepEqual([seen.cut, seen.sideways], [0, 0], `${label}: nothing is cut, and the page does not scroll sideways`);
  assert.ok(seen.sentence && seen.inLine, `${label}: a formula stays in its sentence, and a shell command stays text`);
  assert.deepEqual(seen.items.slice(-2), ["first", "then"], `${label}: bullets are a list`);
  assert.equal(seen.drawing.length, 1, label);
  assert.match(seen.drawing[0], /^ *a \+ b\n *f\(x\) {2}= {2}─────\n *c$/, `${label}: a fraction drawn over three rows keeps them`);
  assert.equal(seen.inlineStyles, 0, `${label}: no inline styles`);
  return seen.wide;
}

async function answerCase({ browser, fixture, api, control: set, snapshot }) {
  const label = "the answer on screen";
  await set({ reset: true, geometryA: { columns: 100, rows: 34 }, preferences: { font_size: 14, terminal_position: "top-left" } });
  const { page, requests, finish } = await openPage(browser, DESKTOP);
  await openTerminal(page, fixture, api);
  const chip = chipOf(page);
  await set({ writeLive: screen(SHELL) });
  await page.getByText("screen-ready").first().waitFor();
  await page.locator(".xterm-helper-textarea").focus();
  const before = await snapshot();
  requests.length = 0;
  await chipSettles(page);
  assert.equal(await chip.isVisible(), false, "a shell shows no formulas");

  await set({ writeLive: screen(FORMULAS) });
  await page.waitForFunction(() => document.querySelector(".xterm-rows").textContent.includes("The model"));
  const layout = await terminalLayout(page);
  assert.equal(await chip.isVisible(), false, "the chip takes a moment, so the layout was read without it");
  await chip.waitFor();
  assert.equal(await terminalLayout(page), layout, "the chip moves nothing");
  assert.ok(await page.evaluate(() => document.activeElement.matches(".xterm-helper-textarea")), "and leaves the focus in the terminal");
  const place = await chipPlace(chip);
  assert.ok(place.inside && place.clear && place.top >= 0 && place.top < 24 && place.right >= 0 && place.right < 32, `it is in the top right corner: ${JSON.stringify(place)}`);
  assert.ok(place.bottom < (await pointAt(page, ".xterm-rows > div", ["screen-ready", "s"])).y, "far from the last row");

  // Menus open above it.
  await page.locator(".persea-unified-geometry").click();
  await page.locator(".persea-unified-view-popover").waitFor();
  assert.equal((await chipPlace(chip)).clear, false, "a menu of the header covers it");
  await page.keyboard.press("Escape");
  await page.locator(".persea-unified-view-popover").waitFor({ state: "hidden" });
  await quickActions(page).click();
  await page.locator(".persea-unified-sheet__tile", { hasText: "Help" }).click();
  const help = page.locator(".persea-unified-explainer");
  await help.locator("dt", { hasText: "Preview formatted" }).waitFor();
  assert.match(await help.innerText(), /View formulas/, "Help explains both ways to open it");
  await page.keyboard.press("Escape");
  await help.waitFor({ state: "hidden" });
  await quickActions(page).click();
  await page.locator(".persea-unified-sheet__tile", { hasText: "Find" }).click();
  await page.locator(".persea-unified-search").waitFor();
  assert.equal(await chip.isVisible(), false, "it makes way for Find, which opens in the same corner");
  await page.keyboard.press("Escape");
  await page.locator(".persea-unified-search").waitFor({ state: "hidden" });
  assert.equal(await chip.isVisible(), true, "and comes back");

  await page.locator(".xterm-helper-textarea").focus();
  await chip.click();
  await dialogOf(page).waitFor();
  assert.deepEqual(await assertFormulas(page, "View formulas"), [false, false, false, false], "all of them have room");
  await control(page, "Raw").click();
  assert.equal(await rawText(page), [...FORMULAS, "", "screen-ready"].join("\n"), "Raw is what the terminal shows");
  await holdEscape(page);
  await dialogOf(page).waitFor({ state: "detached" });
  assert.ok(await page.evaluate(() => document.activeElement.matches(".xterm-helper-textarea")), "the terminal has its keyboard back");

  await openFromSheet(page);
  await assertFormulas(page, "Preview formatted");
  await page.keyboard.press("Escape");
  await dialogOf(page).waitFor({ state: "detached" });
  await assertQuiet(before, await snapshot(), requests, label);

  // With words selected, the chip is still about the formulas, and the menu about the selection.
  await drag(page, await pointAt(page, ".xterm-rows > div", ["The model", "The model"]), await pointAt(page, ".xterm-rows > div", ["The model", "The model"], true));
  await openFromSheet(page);
  assert.equal(await dialogOf(page).locator("article").textContent(), "The model");
  await page.keyboard.press("Escape");
  await dialogOf(page).waitFor({ state: "detached" });
  await chip.click();
  await assertFormulas(page, "with a selection");
  await page.keyboard.press("Escape");
  await dialogOf(page).waitFor({ state: "detached" });

  await set({ writeLive: screen([]) });
  await chip.waitFor({ state: "hidden" });
  await finish(label);
}

/** In a long answer, the preview opens where the reader is, also once formulas above have grown. */
async function readingSpotCase({ browser, fixture, api, control: set, snapshot }) {
  const label = "a long answer";
  await set({ reset: true, geometryA: { columns: 100, rows: 34 }, preferences: { font_size: 14, terminal_position: "top-left" } });
  const { page, requests, finish } = await openPage(browser, DESKTOP);
  await openTerminal(page, fixture, api);
  const steps = Array.from({ length: 80 }, (_, i) => [`  Step ${i} is`, "", "  \\[", `  s_{${i}} = \\frac{\\sum_{k=1}^{n} \\alpha_k}{1 + \\frac{\\beta_{${i}}}{2}}`, "  \\]", ""]).flat();
  const plain = Array.from({ length: 60 }, (_, i) => `row ${i} of a shell`);
  await set({ writeLive: Buffer.from(["", "› question", "", "• All steps:", "", ...steps, "› next", ...plain, "screen-ready"].join("\r\n"), "utf8").toString("latin1") });
  await page.getByText("screen-ready").first().waitFor();
  const before = await snapshot();
  requests.length = 0;
  const chip = chipOf(page);
  await chipSettles(page);
  assert.equal(await chip.isVisible(), false, "formulas that have scrolled away do not count");

  // The history is drawn in rows of its own.
  const topStep = async () => {
    await page.waitForFunction(() => document.querySelector(".persea-unified-history")?.textContent.includes("Step"));
    return page.evaluate(() => {
      const { top, bottom } = document.querySelector(".persea-unified-scroll").getBoundingClientRect();
      const rows = [...document.querySelectorAll(".persea-unified-scroll .persea-unified-history__row")].filter((row) => { const box = row.getBoundingClientRect(); return box.top >= top - 1 && box.bottom <= bottom + 1; });
      return Number(/Step (\d+)/.exec(rows.map((row) => row.textContent).join("\n"))[1]);
    });
  };
  // At once: a wheel scrolls smoothly in WebKit, and would still be moving when the preview opens.
  await page.locator(".persea-unified-scroll").evaluate((el) => { el.scrollTop -= 3_600; });
  await chip.waitFor();
  for (const how of ["menu", "chip"]) {
    if (how === "chip") await chip.click();
    else await openFromSheet(page);
    await mathDrawn(page);
    await page.waitForTimeout(150);
    const step = await topStep();
    assert.ok(step > 5 && step < 75, `the reader is in the middle, at step ${step}`);
    const seen = await dialogOf(page).evaluate((dialog) => {
      const area = dialog.querySelector(".persea-formatted__body").getBoundingClientRect();
      const steps = [...dialog.querySelectorAll("article > p")].filter((el) => el.getBoundingClientRect().top >= area.top - 1);
      const formula = [...dialog.querySelectorAll("[data-math]")].some((el) => { const { top, bottom } = el.getBoundingClientRect(); return top >= area.top && bottom <= area.bottom; });
      return { first: steps[0].textContent, formula, count: dialog.querySelectorAll('[data-math-state="rendered"]').length, last: dialog.querySelector("article").lastElementChild.dataset.math };
    });
    assert.ok([`Step ${step} is`, `Step ${step + 1} is`].includes(seen.first), `${how}: the preview opens at step ${step}, not at "${seen.first}"`);
    assert.deepEqual([seen.formula, seen.count, /^s_\{79\}/.test(seen.last)], [true, 80, true], `${how}: with a formula in view, and the whole answer around it`);
    await page.keyboard.press("Escape");
    await dialogOf(page).waitFor({ state: "detached" });
  }

  // Select freezes the screen, and scrolls by itself.
  assert.equal(await chip.isVisible(), true);
  // Runs right after the task that opens or closes Select, before any timer can.
  await page.evaluate(() => {
    const [select, chip] = [".persea-unified-select", ".persea-unified-formula-chip"].map((selector) => document.querySelector(selector));
    window.__select = [];
    new MutationObserver(() => window.__select.push(`${select.hidden ? "closed" : "open"}, ${chip.hidden ? "no chip" : "chip"}`)).observe(select, { attributes: true, attributeFilter: ["hidden"] });
  });
  const selectLog = () => page.evaluate(() => window.__select.splice(0));
  await page.locator(".persea-unified-select-context").click();
  await page.locator(".persea-unified-select").waitFor();
  assert.deepEqual(await selectLog(), ["open, no chip"], "Select hides the chip in the moment it opens");
  await chipSettles(page);
  assert.equal(await chip.isVisible(), false, "and it stays away");
  await page.locator(".persea-unified-select__body").evaluate((el) => { el.scrollTop = 0; });
  await openFromSheet(page);
  await mathDrawn(page);
  const text = await rawTextAfterToggle(page);
  assert.ok(text.includes("› question\n\n• All steps:"), "nothing selected there: the frozen screen is shown");
  await page.keyboard.press("Escape");
  await dialogOf(page).waitFor({ state: "detached" });
  await page.locator(".persea-unified-scroll").evaluate((el) => { el.scrollTop = 0; });
  // Without a formula on the live screen, it does not come back.
  await page.locator(".persea-unified-select__body").evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await page.keyboard.press("Escape");
  await page.locator(".persea-unified-select").waitFor({ state: "hidden" });
  await chipSettles(page);
  assert.equal(await chip.isVisible(), false, "Select was left at the end, where a shell is");
  await page.locator(".persea-unified-scroll").evaluate((el) => { el.scrollTop -= 3_600; });
  await chip.waitFor();
  await selectLog();
  await page.locator(".persea-unified-select-context").click();
  await page.locator(".persea-unified-select").waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".persea-unified-select").waitFor({ state: "hidden" });
  assert.deepEqual(await selectLog(), ["open, no chip", "closed, chip"], "beside a formula, the chip is back in the moment Select closes");
  await assertQuiet(before, await snapshot(), requests, label);
  await finish(label);
}

/** One paragraph, one block of code and one formula, each much taller than the screen. */
async function passageCase({ browser, fixture, api, control: set, snapshot }) {
  const label = "inside one long passage";
  await set({ reset: true, geometryA: { columns: 100, rows: 34 }, preferences: { font_size: 14, terminal_position: "top-left" } });
  const { page, requests, finish } = await openPage(browser, DESKTOP);
  await openTerminal(page, fixture, api);
  const name = (kind, i) => `${kind}${String(i).padStart(4, "0")}`;
  // The first half is full of formulas, which take much less room once drawn. The second has one, near its end.
  const words = Array.from({ length: 1_400 }, (_, i) => `${name("w", i)}${(i < 500 && i % 8 === 0) || i === 1_300 ? " \\(\\mathbb E[Y_{ij} \\mid a_i] = \\operatorname{Var}(Z_{ij})\\)" : ""}`).join(" ").split(" ");
  const paragraph = [""];
  for (const word of words) {
    if (paragraph.at(-1).length + word.length > 94) paragraph.push("");
    paragraph[paragraph.length - 1] += `${paragraph.at(-1) ? " " : "  "}${word}`;
  }
  const code = ["  ```", ...Array.from({ length: 90 }, (_, i) => (i % 10 === 3 ? "  \\[ x_1 = 2 \\]" : `  ${name("c", i)}`)), "  ```"];
  const formula = ["  \\[", "  \\begin{aligned}", ...Array.from({ length: 64 }, (_, i) => `  x_{${i}} &= a_{${i}} + 1 \\\\`), "  \\end{aligned}", "  \\]"];
  const lines = ["$ agent", "", "• The passage:", "", ...paragraph, "", ...code, "", ...formula, "", "  The end", "", "› next", ...Array.from({ length: 50 }, (_, i) => `row ${i} of a shell`), "screen-ready"];
  await set({ writeLive: Buffer.from(`\x1b[2J\x1b[H${lines.join("\r\n")}`, "utf8").toString("latin1") });
  await page.getByText("screen-ready").first().waitFor();
  const before = await snapshot();
  requests.length = 0;
  const chip = chipOf(page);

  const scrollTo = async (line) => {
    await page.locator(".persea-unified-scroll").evaluate((el, row) => {
      el.scrollTop = row * document.querySelector(".xterm-rows > div").getBoundingClientRect().height;
    }, line);
    await page.waitForFunction((text) => {
      const { top } = document.querySelector(".persea-unified-scroll").getBoundingClientRect();
      const row = [...document.querySelectorAll(".persea-unified-history__row")].find((el) => el.textContent.trimEnd() === text);
      return row !== undefined && Math.abs(row.getBoundingClientRect().top - top) < 40;
    }, lines[line]);
    await chipSettles(page);
  };
  /** How far below the top of the preview it shows `needle`, or row `needle` of its formula. */
  const offsetOf = (needle) => dialogOf(page).evaluate((dialog, sought) => {
    const range = document.createRange();
    if (typeof sought === "number") {
      range.selectNode([...dialog.querySelectorAll("article > [data-math]")].at(-1).querySelectorAll("mtr")[sought]);
    } else {
      const walker = document.createTreeWalker(dialog.querySelector("article"), NodeFilter.SHOW_TEXT);
      while (walker.nextNode() && !walker.currentNode.data.includes(sought));
      const at = walker.currentNode.data.indexOf(sought);
      range.setStart(walker.currentNode, at);
      range.setEnd(walker.currentNode, at + sought.length);
    }
    return range.getBoundingClientRect().top - dialog.querySelector(".persea-formatted__body").getBoundingClientRect().top;
  }, needle);

  const start = lines.indexOf(paragraph[0]);
  const codeStart = lines.indexOf(code[1]);
  const mathStart = lines.indexOf(formula[2]);
  const last = lines.findIndex((line) => line.includes("w1300"));
  for (const [where, line, needle, hasFormula] of [
    ["among the formulas of a paragraph", start + 20, undefined, true],
    ["further down among them", start + 53, undefined, true],
    ["above the last formula of a paragraph", last - 12, undefined, true],
    ["in the middle of code", codeStart + 45, name("c", 45), false],
    ["in the middle of a formula", mathStart + 25, 25, true],
    ["near the end of a formula", mathStart + 45, 45, true],
  ]) {
    await scrollTo(line);
    assert.equal(await chip.isVisible(), hasFormula, `${where}: ${hasFormula ? "the chip is there" : "no chip"}`);
    for (const how of hasFormula ? ["menu", "chip"] : ["menu"]) {
      if (how === "chip") await chip.click();
      else await openFromSheet(page);
      await mathDrawn(page);
      await page.waitForFunction(() => [...document.querySelectorAll(".persea-formatted [data-math]")].every((el) => el.dataset.mathState === "rendered"));
      await page.waitForTimeout(150);
      const offset = await offsetOf(needle ?? /w\d{4}/.exec(lines[line])[0]);
      assert.ok(offset > -50 && offset < 90, `${where}, ${how}: what was on top is ${offset} px from the top`);
      if (how === "chip") {
        assert.ok(await dialogOf(page).evaluate((dialog) => {
          const area = dialog.querySelector(".persea-formatted__body").getBoundingClientRect();
          return [...dialog.querySelectorAll("[data-math]")].some((el) => { const { top, bottom } = el.getBoundingClientRect(); return bottom > area.top + 20 && top < area.bottom - 20; });
        }), `${where}: a formula is in view`);
      }
      await page.keyboard.press("Escape");
      await dialogOf(page).waitFor({ state: "detached" });
    }
  }
  await assertQuiet(before, await snapshot(), requests, label);
  await finish(label);
}

/** The search for formulas runs while output streams in, so it must cost next to nothing. */
async function streamCase({ browser, fixture, api, control: set }) {
  const label = "output below a large table";
  await set({ reset: true, geometryA: { columns: 160, rows: 34 }, preferences: { font_size: 14, terminal_position: "top-left" } });
  const { page, finish } = await openPage(browser, DESKTOP);
  await openTerminal(page, fixture, api);
  const table = Array.from({ length: 485 }, (_, row) => `  | ${Array.from({ length: 20 }, (_, column) => `${row}.${column}`.padEnd(5)).join("| ")}|`);
  table.splice(1, 0, `  |${"---|".repeat(20)}`);
  await set({ writeLive: Buffer.from(["", "• The values:", "", ...table, "", "  \\[", "  x^2 = 1", "  \\]", "", "  stream-ready"].join("\r\n"), "utf8").toString("latin1") });
  await page.getByText("stream-ready").first().waitFor();
  const chip = chipOf(page);
  await chip.waitFor();

  // Times every look at the terminal, and counts the elements that it creates.
  await page.evaluate(() => {
    window.__looks = [];
    let created = 0;
    for (const name of ["createElement", "createElementNS", "createTextNode", "createDocumentFragment"]) {
      const create = Document.prototype[name];
      Document.prototype[name] = function (...args) { created += 1; return create.apply(this, args); };
    }
    const chip = document.querySelector(".persea-unified-formula-chip");
    window.__chipGone = 0;
    new MutationObserver(() => { if (chip.hidden) window.__chipGone += 1; }).observe(chip, { attributes: true, attributeFilter: ["hidden"] });
    const setTimer = window.setTimeout;
    window.setTimeout = (run, delay, ...args) => setTimer(delay !== 250 || typeof run !== "function" ? run : () => {
      const [start, before] = [performance.now(), created];
      run(...args);
      window.__looks.push([performance.now() - start, created - before]);
    }, delay, ...args);
  });
  const measure = async (write, count) => {
    await page.evaluate(() => { window.__looks.length = 0; });
    for (let i = 0; i < count; i += 1) {
      await write(i);
      await page.waitForTimeout(100);
    }
    await chipSettles(page);
    const looks = await page.evaluate(() => window.__looks);
    assert.ok(looks.length >= 4, `it looked ${looks.length} times`);
    assert.deepEqual(looks.filter(([, created]) => created > 0), [], "a look creates no elements");
    return looks.map(([ms]) => ms).sort((a, b) => a - b);
  };
  const streamed = await measure((i) => set({ writeLive: `\r\x1b[2K  Working ${".".repeat(i)}` }), 30);
  const median = streamed[Math.floor(streamed.length / 2)];
  // About half a millisecond. It took 17 to 48 when the table was drawn for it. WebKit only counts whole milliseconds.
  assert.ok(median <= 3, `a look took ${median} ms`);
  console.log(`formatted preview ${ENGINE}: ${streamed.length} looks at 495 rows, median ${median.toFixed(2)} ms, longest ${streamed.at(-1).toFixed(2)} ms`);
  assert.deepEqual([await chip.isVisible(), await page.evaluate(() => window.__chipGone)], [true, 0], "the chip stays, and does not flicker");

  // Many openings share one end.
  const openings = Array.from({ length: 480 }, () => `  ${"\\( a ".repeat(31)}`);
  await set({ writeLive: Buffer.from(["", "• These never open a formula:", "", ...openings, "  \\)", "", "  stream-ready"].join("\r\n"), "utf8").toString("latin1") });
  await page.waitForFunction(() => document.querySelector(".xterm-rows").textContent.includes("\\)"));
  const hostile = await measure((i) => set({ writeLive: `\r\x1b[2K  Working ${".".repeat(i)}` }), 15);
  assert.ok(hostile.at(-1) < 100, `15,000 openings before one end took ${hostile.at(-1)} ms`);
  assert.equal(await chip.isVisible(), false, "and are no formula");
  await finish(label);
}

/** What cut-off selections, lists and code do to the recognition of formulas. */
async function recognitionCase({ browser, fixture, api, control: set, snapshot }) {
  const label = "formulas between code, lists and links";
  await set({ reset: true, geometryA: { columns: 100, rows: 34 }, preferences: { font_size: 14, terminal_position: "top-left" } });
  const { page, requests, finish } = await openPage(browser, DESKTOP);
  await openTerminal(page, fixture, api);
  const chip = chipOf(page);
  const before = await snapshot();
  requests.length = 0;
  const show = async (lines) => {
    await set({ writeLive: screen(lines) });
    await page.waitForFunction((text) => [...document.querySelectorAll(".xterm-rows > div")].some((row) => row.textContent.trimEnd() === text), lines[0]);
    await chipSettles(page);
    const hasChip = await chip.isVisible();
    await openFromSheet(page);
    if (hasChip) await mathDrawn(page);
    const seen = await dialogOf(page).locator("article").evaluate((article) => ({
      blocks: [...article.children].map((el) => el.localName),
      math: [...article.querySelectorAll('[data-math][data-math-state="rendered"]')].map((el) => el.dataset.math),
      code: [...article.querySelectorAll(".persea-md-code pre")].map((el) => el.textContent),
      items: [...article.querySelectorAll("li")].map((el) => el.textContent),
      text: [...article.querySelectorAll("p")].map((el) => el.textContent),
    }));
    await page.keyboard.press("Escape");
    await dialogOf(page).waitFor({ state: "detached" });
    return { hasChip, ...seen };
  };

  const fence = ["  1. Write this:", "", "      ```latex", "      \\[", "      x_1 = 2", "      \\]", "      ```"];
  const written = await show(["• In LaTeX:", "", ...fence]);
  assert.deepEqual([written.hasChip, written.math, written.code], [false, [], ["\\[\nx_1 = 2\n\\]"]], "code below a list item is code");
  const mixed = await show(["• These hold:", "", ...fence, "", "  \\[E[n](x)\\]", "", "  \\[E[n](x/2) = 2\\]", "", "  \\[E[n](0.5) = y\\]"]);
  assert.deepEqual([mixed.hasChip, mixed.math], [true, ["E[n](x)", "E[n](x/2) = 2", "E[n](0.5) = y"]], "a function of a function is no link");
  const cut = await show(["x^2", "$$", "", "Next:", "", "$$", "y^2", "$$"]);
  assert.deepEqual([cut.hasChip, cut.math, cut.text.slice(0, 2)], [true, ["y^2"], ["x^2\n$$", "Next:"]], "the end of a formula is not the start of one");
  const list = await show(["• one item that", "  goes on", "• two, which", "  does too", "", "```", "• three", "    deeper", "```"]);
  assert.deepEqual([list.blocks.slice(0, 2), list.items.map((item) => item.replace(/\s+/g, " ")), list.code[0]], [["ul", "div"], ["one item that goes on", "two, which does too"], "• three\n    deeper"], "a list keeps its first bullet, and code its bullets and depth");
  await assertQuiet(before, await snapshot(), requests, label);
  await finish(label);
}

async function phoneAnswerCase({ browser, fixture, api, control: set, snapshot }) {
  const label = "the answer on a phone";
  await set({ reset: true, geometryA: { columns: 72, rows: 34 }, preferences: { font_size: 12, terminal_position: "top-left" } });
  const { page, requests, finish } = await openPage(browser, PHONE, true);
  await openTerminal(page, fixture, api);
  const chip = chipOf(page);
  await set({ writeLive: screen(SHELL) });
  await page.getByText("screen-ready").first().waitFor();
  const before = await snapshot();
  requests.length = 0;
  await chipSettles(page);
  assert.equal(await chip.isVisible(), false, "a shell shows no formulas");
  await openFromSheetByTap(page);
  assert.equal(await dialogOf(page).locator("[data-math]").count(), 0, "it can still be read formatted, without a formula");
  await page.locator(".persea-formatted__close").tap();
  await dialogOf(page).waitFor({ state: "detached" });

  await set({ writeLive: screen(FORMULAS) });
  await page.waitForFunction(() => document.querySelector(".xterm-rows").textContent.includes("The model"));
  const layout = await terminalLayout(page);
  await chip.waitFor();
  assert.equal(await terminalLayout(page), layout, "the chip moves nothing");
  for (const [width, height] of [[PHONE.width, PHONE.height], [320, 568], [844, 390]]) {
    await page.setViewportSize({ width, height });
    await chipSettles(page);
    const place = await chipPlace(chip);
    assert.ok(place.inside && place.clear && place.top >= 0 && place.top < 24 && place.right >= 0 && place.right < 24 && place.height >= 44, `${width}×${height}: a thumb-sized chip in the top right corner: ${JSON.stringify(place)}`);
  }
  await page.setViewportSize(PHONE);
  await chipSettles(page);

  await chip.tap();
  await dialogOf(page).waitFor();
  assert.deepEqual(await assertFormulas(page, "View formulas"), [false, false, true, false], "the long formula scrolls by itself");
  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForFunction(() => !document.querySelector("[data-math-wide]"));
  await page.setViewportSize(PHONE);
  await page.waitForFunction(() => document.querySelectorAll("[data-math-wide]").length === 1);
  await page.locator(".persea-formatted__close").tap();
  await dialogOf(page).waitFor({ state: "detached" });
  await openFromSheetByTap(page);
  await assertFormulas(page, "Preview formatted");
  await page.locator(".persea-formatted__close").tap();
  await dialogOf(page).waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => document.activeElement.matches("textarea, input")), false, "no keyboard was asked for");
  await assertQuiet(before, await snapshot(), requests, label);
  await finish(label);
}

async function openFromSheetByTap(page) {
  await quickActions(page).tap();
  await previewTile(page).tap();
  await dialogOf(page).waitFor();
}

async function themesCase({ browser, fixture, api, control: set }) {
  const label = "View formulas in every theme";
  await set({ reset: true, geometryA: { columns: 100, rows: 34 } });
  const { page, finish } = await openPage(browser, DESKTOP);
  const looks = new Set();
  for (const theme of THEMES) {
    await set({ preferences: { font_size: 14, theme } });
    await page.goto("about:blank");
    await openTerminal(page, fixture, api);
    await set({ writeLive: screen(FORMULAS) });
    await chipOf(page).waitFor();
    const seen = await chipOf(page).evaluate((el) => {
      const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      const terminal = getComputedStyle(el.closest(".persea-unified-terminal"));
      // Colours as painted, on top of the terminal: each layer may be translucent.
      const paint = (...layers) => {
        for (const layer of layers) { canvas.fillStyle = layer; canvas.fillRect(0, 0, 1, 1); }
        return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3);
      };
      const light = (rgb) => { const [r, g, b] = rgb.map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const contrast = (a, b) => { const [low, high] = [light(a), light(b)].sort((x, y) => x - y); return (high + 0.05) / (low + 0.05); };
      const style = getComputedStyle(el);
      const ground = terminal.getPropertyValue("--persea-terminal-bg").trim() || terminal.backgroundColor;
      const back = paint(ground, style.backgroundColor);
      return { theme: el.closest("[data-theme]").dataset.theme, text: contrast(paint(ground, style.color), back), edge: contrast(paint(ground, style.borderTopColor), paint(ground)), back: back.join() };
    });
    assert.equal(seen.theme, theme, "the theme is on");
    assert.ok(seen.text >= 4.5, `${theme}: its text can be read, ${seen.text.toFixed(1)}`);
    assert.ok(seen.edge >= 1.5, `${theme}: its edge can be seen, ${seen.edge.toFixed(1)}`);
    looks.add(seen.back);
  }
  assert.ok(looks.size > 5, "the chip takes its colours from the theme");
  await finish(label);
}

async function quickShellCase(browser) {
  const label = "Quick Shell";
  const fixture = await startWorkspaceFixture(UI, { tls: true });
  try {
    await seed(fixture, 2);
    const watched = [];
    const { page, context } = await openDrawer(browser, watched, fixture.origin, { attach: [2, 1], context: { viewport: DESKTOP, ignoreHTTPSErrors: true, reducedMotion: "reduce" } });
    await postControl(fixture.origin, { session: shellName(1), writeLive: screen(FORMULAS) });
    const pane = page.locator(".persea-quick-shell__pane:not([hidden])");
    const chip = chipOf(pane);
    await chip.waitFor();
    const place = await chipPlace(chip);
    assert.ok(place.inside && place.clear && place.top < 24 && place.right < 32, `in the shell's own corner: ${JSON.stringify(place)}`);
    assert.equal(await page.locator(".persea-unified-formula-chip:visible").count(), 1, "the workspace behind it has none");
    await chip.click();
    await dialogOf(page).waitFor();
    await assertFormulas(page, label);
    await page.keyboard.press("Escape");
    await dialogOf(page).waitFor({ state: "detached" });
    assert.equal(await pane.isVisible(), true, "Escape leaves the shell open");
    await expectNoResize(fixture.origin, label);
    assert.deepEqual(watched.filter((line) => !/task queue exceeded allotted deadline/.test(line)), [], `${label}: the console stays clean`);
    await context.close();
    console.log(`formatted preview ${ENGINE}: ${label} PASS`);
  } finally {
    await fixture.close();
  }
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
    const settled = await snapshot();
    requests.length = 0;
    const rows = '.ws-cell[data-ws-session="ws01"] .persea-unified-reader .persea-unified-history__row';
    await pane.locator(".persea-unified-reader__scroll").evaluate((el) => { el.scrollTop = 0; });
    await page.locator(rows, { hasText: "● left" }).waitFor();
    await readerPreview.click();
    await dialogOf(page).waitFor();
    await assertAnswer(page, "without a selection, the answer in the reader");
    await page.keyboard.press("Escape");
    await dialogOf(page).waitFor({ state: "detached" });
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
    assert.equal(await readerPreview.isVisible(), true, "Preview stays beside Open link");
    await readerPreview.click();
    await dialogOf(page).waitFor();
    assert.equal(await dialogOf(page).locator("article").textContent(), "https://example.test/a", "and shows the link that is selected");
    await page.keyboard.press("Escape");
    await dialogOf(page).waitFor({ state: "detached" });
    assert.equal(await pane.locator(".persea-unified-reader__open-link").isVisible(), true);
    await assertQuiet(settled, await snapshot(), requests, "Reader Split");
    await pane.locator(".persea-unified-reader__close").click();

    // View formulas belongs to the live terminal of its own pane, wherever the reader is.
    await set({ session: "ws02", writeLive: screen(SHELL) });
    // Near the end, so that it also shows in the smaller terminal below the reader.
    await set({ session: "ws01", writeLive: "\r\n\\[\r\nx_1 = 2\r\n\\]" });
    const chip = chipOf(pane);
    const inCorner = async (where) => {
      await chip.waitFor();
      await chipSettles(page);
      const place = await chipPlace(chip);
      assert.ok(place.inside && place.clear && place.top >= 0 && place.top < 24 && place.right >= 0 && place.right < 32, `${where}: ${JSON.stringify(place)}`);
    };
    await inCorner("in the corner of its pane");
    assert.equal(await page.locator(".persea-unified-formula-chip:visible").count(), 1, "the pane next to it has none");
    for (const orientation of ["first", "other"]) {
      if (orientation === "first") {
        await quickActions(pane).click();
        await pane.locator(".persea-unified-sheet__tile", { hasText: "Reader split" }).click();
        await pane.locator(".persea-unified-reader").waitFor();
      } else await pane.locator(".persea-unified-reader__orient").click();
      await inCorner(`beside Reader Split, ${await pane.locator(".persea-unified-stage").getAttribute("data-reader-split")}`);
    }
    await pane.locator(".persea-unified-reader__close").click();
    const quiet = await snapshot();
    assert.deepEqual(quiet.attachments.map((attachment) => attachment.resizeRequests), settled.attachments.map((attachment) => attachment.resizeRequests), "no pane was resized");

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
    // Each case has a fixture of its own; run in bounded lanes so WebKit on
    // two-core CI runners does not starve click-stability waits.
    const tasks = [mouseCase, phoneCase, answerCase, readingSpotCase, passageCase, streamCase, recognitionCase, phoneAnswerCase, themesCase, limitsCase, rectangleCase, replacedCase]
      .filter((run) => !only || run.name === only)
      .map((run) => async () => {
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
      })
      .concat([workspaceCase, quickShellCase].filter((run) => !only || run.name === only).map((run) => () => run(browser)));
    const lanes = Math.min(4, tasks.length);
    await Promise.all(Array.from({ length: lanes }, async () => {
      for (let task = tasks.shift(); task; task = tasks.shift()) await task();
    }));
    console.log(`FORMATTED_PREVIEW_BROWSER_PASS engine=${ENGINE}`);
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error?.stack || error);
  process.exit(1);
});
