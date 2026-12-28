"use strict";

// The typing pause, in a real browser. After an input_paused refusal the page
// must send nothing — no keystroke, paste or composer Insert — until the
// operator presses Resume typing; the notice must outlast a passing refusal;
// the press must restore sending without replaying anything; and the pause
// must survive a reconnect of the same session but not a session switch.
const fs = require("fs");
const http = require("http");
const path = require("path");

const UI = path.resolve(__dirname, "..");
const ENGINE = process.env.PERSEA_TYPING_PAUSE_ENGINE || "chromium";
const MODULE = process.env.PERSEA_PLAYWRIGHT_MODULE || require.resolve("playwright");
const EVIDENCE = path.resolve(process.env.PERSEA_TYPING_PAUSE_EVIDENCE_DIR || path.join(process.env.TMPDIR || "/tmp", `persea-typing_pause-${ENGINE}`));
const NONCE = "AAAAAAAAAAAAAAAAAAAAAA";
const CSP = `default-src 'self'; script-src 'self' 'nonce-${NONCE}'; style-src 'self' 'nonce-${NONCE}'; connect-src 'self'; img-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`;
const PAUSED_MESSAGE = "Typing paused — what you typed was not sent";
const PAUSED_UNCERTAIN_MESSAGE = "Typing paused — check that your last input arrived";
const PAUSED_REASON = "Typing is paused. Press Resume typing first.";
// The passing-notice lifetime, read from the source so the check cannot drift.
const REFUSAL_NOTICE_MS = Number(fs.readFileSync(path.join(UI, "src/unified_refusal_notice.ts"), "utf8").match(/REFUSAL_NOTICE_MS = ([\d_]+);/)[1].replaceAll("_", ""));
const MAX_INPUT_BYTES = Number(fs.readFileSync(path.join(UI, "src/attachment_protocol.ts"), "utf8").match(/MAX_INPUT_BYTES = ([\d_]+);/)?.[1].replaceAll("_", ""));
const SHAPES = Object.freeze([
  { name: "desktop-1100", width: 1100, height: 760, touch: false },
  { name: "phone-390", width: 390, height: 844, touch: true },
  { name: "phone-320", width: 320, height: 568, touch: true },
]);

function assert(value, message) { if (!value) throw new Error(`TYPING_PAUSE_ASSERTION: ${message}`); }

function colorChannels(value) {
  const numbers = String(value).match(/[\d.]+/g)?.map(Number) || [];
  if (String(value).startsWith("color(srgb") && numbers.length >= 3) return numbers.slice(0, 3).map((part) => part * 255);
  return numbers.slice(0, 3);
}
function contrast(a, b) {
  const luminance = (value) => {
    const channels = colorChannels(value);
    assert(channels.length === 3, `unreadable computed color ${value}`);
    const linear = channels.map((part) => {
      const unit = part / 255;
      return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  };
  const [bright, dark] = [luminance(a), luminance(b)].sort((left, right) => right - left);
  return (bright + 0.05) / (dark + 0.05);
}

async function until(label, read, timeout = 5_000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    last = await read();
    if (last) return last;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`TYPING_PAUSE_ASSERTION: ${label} timed out`);
}

async function main() {
  assert(MODULE && path.isAbsolute(MODULE), "PERSEA_PLAYWRIGHT_MODULE must name the installed Playwright module");
  assert(REFUSAL_NOTICE_MS > 0, "could not read REFUSAL_NOTICE_MS");
  assert(MAX_INPUT_BYTES > 0, "could not read MAX_INPUT_BYTES");
  const playwright = require(MODULE);
  assert(playwright[ENGINE], `Playwright has no ${ENGINE} engine`);
  fs.mkdirSync(EVIDENCE, { recursive: true });
  const html = fs.readFileSync(path.join(UI, "test/typing_pause_browser_harness.html"), "utf8").replaceAll("__PERSEA_STYLE_NONCE__", NONCE);
  const files = new Map([
    ["/app.css", [path.join(UI, "dist/app.css"), "text/css"]],
    ["/typing_pause_browser_harness.css", [path.join(UI, "test/typing_pause_browser_harness.css"), "text/css"]],
    ["/typing_pause_browser_harness.js", [path.join(UI, "dist/test/typing_pause_browser_harness.js"), "text/javascript"]],
  ]);
  const fontsDir = path.join(UI, "dist/fonts");
  if (fs.existsSync(fontsDir)) {
    for (const entry of fs.readdirSync(fontsDir)) {
      if (entry.endsWith(".woff2")) files.set(`/fonts/${entry}`, [path.join(fontsDir, entry), "font/woff2"]);
    }
  }
  const server = http.createServer((request, response) => {
    response.setHeader("Content-Security-Policy", CSP);
    if (request.url === "/") { response.setHeader("Content-Type", "text/html"); response.end(html); return; }
    if (request.url === "/favicon.ico") { response.writeHead(204); response.end(); return; }
    if (request.method === "GET" && request.url === "/api/keyboard-preferences") {
      response.setHeader("Content-Type", "application/json");
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("ETag", '"0"');
      response.end(JSON.stringify({
        version: 1,
        layout: {
          bar: ["key:escape:0", "key:tab:0", "modifier:ctrl", "key:arrow-left:0", "key:arrow-down:0", "key:arrow-up:0", "key:arrow-right:0"],
          favorites: ["key:c:1", "key:d:1", "key:enter:0", "key:home:0", "key:end:0", "key:page-up:0", "key:page-down:0", "key:f1:0"],
        },
        prefixes: { tmux: "key:b:1", screen: "key:a:1" },
        revision: 0, stored: false, available: true,
      }));
      return;
    }
    const entry = files.get(request.url);
    if (!entry) { response.writeHead(404); response.end("not found"); return; }
    response.setHeader("Content-Type", entry[1]); response.end(fs.readFileSync(entry[0]));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let browser;
  const evidence = { engine: ENGINE, refusalNoticeMs: REFUSAL_NOTICE_MS, shapes: [] };
  try {
    browser = await playwright[ENGINE].launch({
      headless: true,
      ...(ENGINE === "chromium" ? { executablePath: require("./browser_path.cjs")(), args: ["--no-sandbox"] } : {}),
    });
    for (const shape of SHAPES) {
      const context = await browser.newContext({ viewport: { width: shape.width, height: shape.height }, hasTouch: shape.touch, isMobile: shape.touch, deviceScaleFactor: shape.touch ? 2 : 1 });
      const page = await context.newPage();
      const pageErrors = []; const consoleErrors = [];
      page.on("pageerror", (error) => pageErrors.push(String(error)));
      page.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text()); });
      await page.goto(origin, { waitUntil: "load" });
      await page.waitForFunction(() => document.body?.dataset.typingPauseReady === "true");
      const state = () => page.evaluate(() => window.__typing_pause.snapshot());
      const inputs = async () => (await state()).inputs;
      const focusTerminal = () => page.locator("#typing-host .xterm-helper-textarea").focus();
      // Screenshots are Chromium evidence only: WebKit's capture applies a
      // stylesheet this page's style policy refuses, which would surface as a
      // console error the gate rightly fails on.
      const shot = async (name) => {
        if (ENGINE === "chromium") await page.screenshot({ path: path.join(EVIDENCE, `${shape.name}-${name}.png`), caret: "initial" });
      };
      // Trusted activation as the shape's pointer makes it.
      const press = (locator, options = {}) => shape.touch ? locator.tap(options) : locator.click(options);
      const caseEvidence = { shape: shape.name };
      const expectPaused = (value, label, message = PAUSED_MESSAGE) => {
        assert(value.paused.shown && value.paused.hidden === false, `${shape.name}: ${label}: the paused notice is not shown: ${JSON.stringify(value.paused)}`);
        assert(value.paused.message === message, `${shape.name}: ${label}: paused message ${JSON.stringify(value.paused.message)}`);
        assert(value.paused.refusalCode === "input_paused", `${shape.name}: ${label}: refusalCode ${JSON.stringify(value.paused.refusalCode)}`);
        assert(value.paused.buttonText === "Resume typing" && value.paused.buttonType === "button", `${shape.name}: ${label}: Resume button ${JSON.stringify(value.paused.buttonText)}`);
      };
      // A passing notice shown while paused lands below the paused notice and
      // inside the page, so it never covers the Resume button.
      const expectStacked = async (label) => {
        const stacked = await until(`${shape.name}: ${label}: passing notice below the paused notice`, async () => {
          const value = await state();
          return value.strip.shown && value.paused.shown && value.strip.box.top >= value.paused.box.bottom ? value : undefined;
        });
        assert(stacked.strip.box.left >= 0 && stacked.strip.box.right <= shape.width, `${shape.name}: ${label}: passing notice outside the page: ${JSON.stringify(stacked.strip.box)}`);
        return stacked;
      };

      await page.evaluate(() => window.__typing_pause.reset());
      await page.evaluate(() => window.__typing_pause.admit());
      const slotTop = await page.evaluate(() => {
        const shell = document.querySelector("#typing-host .persea-unified-terminal");
        const stage = document.querySelector("#typing-host .persea-unified-stage");
        const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
        return (stage.getBoundingClientRect().top - shell.getBoundingClientRect().top) + 0.5 * rem;
      });
      await focusTerminal();
      await page.keyboard.type("aw");
      assert(JSON.stringify(await inputs()) === '["a","w"]', `${shape.name}: an admitted page did not send keystrokes: ${JSON.stringify(await inputs())}`);

      // A refusal for an earlier generation belongs to a socket that is gone.
      const stale = await page.evaluate(() => window.__typing_pause.refuse("input_paused", -1));
      assert(!stale.paused.shown && stale.paused.hidden === true, `${shape.name}: a stale-generation refusal paused typing`);

      const pausedAt = Date.now();
      const paused = await page.evaluate(() => window.__typing_pause.refuse("input_paused"));
      expectPaused(paused, "after input_paused");
      assert(paused.paused.text === `${PAUSED_MESSAGE}Resume typing` && paused.paused.messageRole === "status" && paused.paused.messageLive === "polite",
        `${shape.name}: the paused notice's message and button are not separate: ${JSON.stringify(paused.paused)}`);
      assert(!paused.strip.shown, `${shape.name}: input_paused also showed the passing strip: ${JSON.stringify(paused.strip)}`);
      const availability = await page.evaluate(() => window.__typing_pause.composerAvailability());
      assert(availability.canInject === false && availability.reason === PAUSED_REASON, `${shape.name}: composer availability while paused: ${JSON.stringify(availability)}`);
      // Layout: the strip's slot, inside the page, a full touch target, and a
      // message that wraps rather than clips.
      assert(Math.abs(paused.paused.box.top - paused.shell.top - slotTop) < 1, `${shape.name}: the paused notice left the strip's slot: ${JSON.stringify({ box: paused.paused.box, shell: paused.shell, slotTop })}`);
      assert(paused.paused.box.left >= 0 && paused.paused.box.right <= shape.width, `${shape.name}: the paused notice leaves the page: ${JSON.stringify(paused.paused.box)}`);
      if (shape.touch) {
        assert(paused.paused.buttonBox.width >= 44 && paused.paused.buttonBox.height >= 44, `${shape.name}: Resume typing is below a 44 px touch target: ${JSON.stringify(paused.paused.buttonBox)}`);
      } else {
        assert(paused.paused.buttonBox.width >= 44 && paused.paused.buttonBox.height >= 28 && paused.paused.buttonBox.height <= 42, `${shape.name}: desktop Resume typing height out of compact range: ${JSON.stringify(paused.paused.buttonBox)}`);
      }
      assert(paused.paused.messageClipped === false, `${shape.name}: the paused message is clipped`);
      assert(paused.paused.colors.pointerEvents !== "none", `${shape.name}: the paused notice does not take pointer events`);
      caseEvidence.pausedLayout = { box: paused.paused.box, buttonBox: paused.paused.buttonBox, slotTop };
      await shot("paused");

      // While paused nothing leaves the page: keys, a paste, the shared insert
      // path, and the composer — through its hook and its Insert button.
      await focusTerminal();
      await page.keyboard.type("xyz");
      await page.keyboard.press("Enter");
      await page.evaluate(() => window.__typing_pause.paste("PASTED-WHILE-PAUSED"));
      const inserted = await page.evaluate(() => window.__typing_pause.insertText("INSERTED-WHILE-PAUSED"));
      assert(inserted.result === "REFUSED_NO_CONTROL", `${shape.name}: insert while paused returned ${inserted.result}`);
      const injected = await page.evaluate(() => window.__typing_pause.injectComposer("COMPOSED-WHILE-PAUSED"));
      assert(injected.result === "REFUSED_NO_CONTROL", `${shape.name}: composer hook while paused returned ${injected.result}`);
      await press(page.locator(".persea-unified-composer-toggle"));
      await page.locator(".attachment-page__composer-textarea").fill("DRAFT-WHILE-PAUSED");
      const composerPaused = await until(`${shape.name}: composer refuses Insert while paused`, async () => {
        const value = await state();
        return value.composer.sendDisabled === true && value.composer.status.includes(PAUSED_REASON) ? value : undefined;
      });
      caseEvidence.composerWhilePaused = composerPaused.composer;
      await press(page.locator(".attachment-page__composer-send"), { force: true });
      const afterAttempts = await state();
      assert(JSON.stringify(afterAttempts.inputs) === '["a","w"]', `${shape.name}: input left the page while paused: ${JSON.stringify(afterAttempts.inputs)}`);
      expectPaused(afterAttempts, "after typing, paste and Insert while paused");

      // Refusals for keys already in flight (the second key) land while paused
      // and change nothing.
      const again = await page.evaluate(() => window.__typing_pause.refuse("input_paused"));
      expectPaused(again, "after an in-flight refusal");
      assert(!again.strip.shown, `${shape.name}: an in-flight input_paused showed the passing strip`);

      // Another code still passes: it shows below the paused notice and leaves
      // by itself, and the paused notice outlasts it.
      const failedFit = await page.evaluate(() => window.__typing_pause.refuse("resize_failed"));
      assert(failedFit.strip.text === "Fit didn't apply (resize_failed)", `${shape.name}: resize_failed while paused: ${JSON.stringify(failedFit.strip)}`);
      caseEvidence.stacked = (await expectStacked("resize_failed while paused")).strip.box;
      await shot("paused-with-passing-notice");
      await until(`${shape.name}: the passing notice left by itself`, async () => !(await state()).strip.shown, REFUSAL_NOTICE_MS + 3_000);
      const outlasted = await state();
      assert(Date.now() - pausedAt > REFUSAL_NOTICE_MS, `${shape.name}: checked the pause before ${REFUSAL_NOTICE_MS} ms had passed`);
      expectPaused(outlasted, `${REFUSAL_NOTICE_MS} ms later`);
      await focusTerminal();
      await page.keyboard.type("q");
      assert(JSON.stringify(await inputs()) === '["a","w"]', `${shape.name}: a keystroke left the page after the passing notice expired`);

      // Only the operator's own press resumes typing.
      await page.evaluate(() => document.querySelector("#typing-host .persea-unified-paused__resume").click());
      expectPaused(await state(), "after a synthetic click");
      // Playwright's WebKit turns a touch tap into a mouse-identified click,
      // which a generation-fenced button rightly refuses (the native click
      // activation gate records the same limit), so WebKit presses it with
      // the mouse; Chromium taps it.
      const resume = page.getByRole("button", { name: "Resume typing", exact: true });
      await (shape.touch && ENGINE === "webkit" ? resume.click() : press(resume));
      const resumed = await until(`${shape.name}: Resume typing cleared the pause`, async () => {
        const value = await state();
        return !value.paused.shown && value.paused.hidden === true ? value : undefined;
      });
      assert(resumed.paused.message === "", `${shape.name}: the paused message stayed after Resume typing`);
      assert(resumed.activeIsTerminal, `${shape.name}: Resume typing did not return focus to the terminal: ${resumed.activeClass}`);
      const ready = await page.evaluate(() => window.__typing_pause.composerAvailability());
      assert(ready.canInject === true, `${shape.name}: the composer still refuses after Resume typing: ${JSON.stringify(ready)}`);
      await page.keyboard.type("b");
      assert(JSON.stringify(await inputs()) === '["a","w","b"]', `${shape.name}: Resume typing did not restore sending, or replayed input: ${JSON.stringify(await inputs())}`);
      const composerResumed = await until(`${shape.name}: composer Insert available after Resume typing`, async () => {
        const value = await state();
        return value.composer.sendDisabled === false && !value.composer.status.includes(PAUSED_REASON) ? value : undefined;
      });
      caseEvidence.composerAfterResume = composerResumed.composer;
      await press(page.locator(".attachment-page__composer-send"));
      await until(`${shape.name}: composer Insert sent after Resume typing`, async () => (await inputs()).at(-1) === "DRAFT-WHILE-PAUSED");
      await page.evaluate(() => window.__typing_pause.paste("PASTED-AFTER-RESUME"));
      assert((await inputs()).at(-1) === "PASTED-AFTER-RESUME", `${shape.name}: a paste after Resume typing was not sent: ${JSON.stringify(await inputs())}`);
      // Exactly what was typed outside the pause, in order: nothing typed while
      // paused was queued or replayed.
      const sentAfterResume = await inputs();
      const expected = ["a", "w", "b", "DRAFT-WHILE-PAUSED", "PASTED-AFTER-RESUME"];
      assert(JSON.stringify(sentAfterResume) === JSON.stringify(expected), `${shape.name}: input typed while paused was replayed: ${JSON.stringify(sentAfterResume)}`);

      // Another refusal pauses again.
      const repaused = await page.evaluate(() => window.__typing_pause.refuse("input_paused"));
      expectPaused(repaused, "after a second pause");
      await focusTerminal();
      await page.keyboard.type("c");
      assert(JSON.stringify(await inputs()) === JSON.stringify(sentAfterResume), `${shape.name}: a keystroke left the page after the second pause`);

      if (!shape.touch) {
        // A reconnect of the same session keeps the pause. Its notice stands
        // aside while the reconnect strip is up and returns with the new
        // attachment, and typing on that attachment is still dropped.
        const reconnecting = await page.evaluate(() => window.__typing_pause.closeTransport("transport_error"));
        assert(reconnecting.connection !== "" && !reconnecting.paused.shown && reconnecting.paused.hidden === false,
          `${shape.name}: the paused notice did not stand aside for the reconnect strip: ${JSON.stringify({ connection: reconnecting.connection, paused: reconnecting.paused })}`);
        const readmitted = await page.evaluate(() => window.__typing_pause.readmit());
        assert(readmitted.connection === "", `${shape.name}: reconnect strip left after readmission`);
        expectPaused(readmitted, "after a reconnect of the same session", PAUSED_UNCERTAIN_MESSAGE);
        await focusTerminal();
        await page.keyboard.type("d");
        assert(JSON.stringify(await inputs()) === JSON.stringify(sentAfterResume), `${shape.name}: a reconnect cleared the pause`);
        await page.getByRole("button", { name: "Resume typing", exact: true }).click();
        await until(`${shape.name}: resumed after the reconnect`, async () => !(await state()).paused.shown);
        await page.keyboard.type("e");
        assert((await inputs()).at(-1) === "e", `${shape.name}: typing did not resume after the reconnect`);

        // Other codes keep the passing strip and never pause typing.
        const refused = await page.evaluate(() => window.__typing_pause.refuse("input_refused"));
        assert(refused.strip.shown && refused.strip.text === "Input was refused — try again (input_refused)" && !refused.paused.shown,
          `${shape.name}: input_refused did not stay a passing notice: ${JSON.stringify({ strip: refused.strip, paused: refused.paused })}`);
        await until(`${shape.name}: input_refused left by itself`, async () => !(await state()).strip.shown, REFUSAL_NOTICE_MS + 3_000);
        await focusTerminal();
        await page.keyboard.type("f");
        assert((await inputs()).at(-1) === "f", `${shape.name}: input_refused paused typing`);

        // A session switch clears the pause: it reported typing lost in the
        // previous session.
        expectPaused(await page.evaluate(() => window.__typing_pause.refuse("input_paused")), "before a session switch");
        const switched = await page.evaluate(() => window.__typing_pause.switchSession("pause-two"));
        assert(!switched.between.paused.shown && switched.between.paused.hidden === true && switched.between.paused.message === "", `${shape.name}: a session switch kept the pause`);
        assert(!switched.after.paused.shown, `${shape.name}: the switched session admitted paused`);
        await focusTerminal();
        await page.keyboard.type("g");
        assert((await inputs()).at(-1) === "g", `${shape.name}: typing did not work on the switched session`);

        // Light and dark themes: the notice is a fixed pair, readable on both.
        caseEvidence.themes = {};
        for (const theme of ["default", "rose-pine-dawn"]) {
          await page.evaluate((id) => window.__typing_pause.setTheme(id), theme);
          await focusTerminal();
          await page.keyboard.type("t");
          const themed = await page.evaluate(() => window.__typing_pause.refuse("input_paused"));
          expectPaused(themed, `on ${theme}`);
          const colors = themed.paused.colors;
          const measured = {
            text: contrast(colors.color, colors.background),
            button: contrast(colors.buttonColor, colors.buttonBackground),
            buttonEdge: contrast(colors.buttonBorder, colors.background),
          };
          assert(measured.text >= 4.5 && measured.button >= 4.5 && measured.buttonEdge >= 3, `${shape.name}: ${theme}: paused notice contrast ${JSON.stringify({ measured, colors })}`);
          caseEvidence.themes[theme] = { colors, measured };
          await shot(`paused-${theme}`);
          await page.getByRole("button", { name: "Resume typing", exact: true }).click();
          await until(`${shape.name}: resumed on ${theme}`, async () => !(await state()).paused.shown);
        }

        // Closing the page clears the pause.
        await focusTerminal();
        await page.keyboard.type("h");
        expectPaused(await page.evaluate(() => window.__typing_pause.refuse("input_paused")), "before closing");
        const closed = await page.evaluate(() => window.__typing_pause.destroy());
        assert(closed.paused.hidden === true && !closed.paused.shown, `${shape.name}: closing the page kept the paused notice`);
      }
      assert(pageErrors.length === 0 && consoleErrors.length === 0, `${shape.name}: browser errors: ${JSON.stringify({ pageErrors, consoleErrors })}`);
      caseEvidence.inputs = sentAfterResume;
      evidence.shapes.push(caseEvidence);
      await context.close();
    }
    evidence.inputResults = await inputResults(browser, origin);
    evidence.composerHistory = await composerHistory(browser, origin);
    evidence.insertAndEnter = await insertAndEnter(browser, origin);
    fs.writeFileSync(path.join(EVIDENCE, "typing-pause.json"), JSON.stringify(evidence, null, 2));
    console.log(`typing pause ${ENGINE}: PASS (${evidence.shapes.length} layouts; keys, paste, insert and composer dropped while paused; notice outlasts ${REFUSAL_NOTICE_MS} ms; Resume, re-pause, reconnect, switch, close, themes; input results: ${evidence.inputResults.join(", ")}; composer history: ${evidence.composerHistory.join(", ")}; Insert and Enter: ${evidence.insertAndEnter.join(", ")})`);
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

// Input results (ui/src/input_results.ts), on one desktop page: what the
// page and its composer do with each result, and with input that has none
// when its socket ends.
const UNCERTAIN = "The connection dropped before the terminal confirmed your last input — check that it arrived";
async function inputResults(browser, origin) {
  const checked = [];
  const progress = (step) => { if (process.env.PERSEA_INPUT_RESULTS_TRACE) console.error(`input results: ${step}`); };
  const context = await browser.newContext({ viewport: { width: 1100, height: 760 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  await page.goto(origin, { waitUntil: "load" });
  await page.waitForFunction(() => document.body?.dataset.typingPauseReady === "true");
  const call = (name, ...args) => page.evaluate(([method, values]) => window.__typing_pause[method](...values), [name, args]);
  const state = () => call("snapshot");
  const focusTerminal = () => page.locator("#typing-host .xterm-helper-textarea").focus();
  const composer = page.locator(".attachment-page__composer-textarea");
  const insert = () => page.locator(".attachment-page__composer-send").click();
  const status = async () => (await state()).composer.status;
  // After an Insert the composer shows its receipt; the operator reopens it
  // with the composer toggle to write the next draft.
  const draft = async (text) => {
    const toggle = page.locator(".persea-unified-composer-toggle");
    if (!(await composer.isVisible())) await toggle.click();
    if (!(await composer.isVisible())) await toggle.click();
    await composer.fill(text);
  };
  await call("reset", "results-one");
  await call("admit");

  // Keys with results: nothing to say when the socket then ends.
  await focusTerminal();
  await page.keyboard.type("k1");
  await call("answer");
  let value = await call("closeTransport", "transport_error");
  assert(!value.strip.shown, `answered keys drew a notice at close: ${JSON.stringify(value.strip)}`);
  checked.push("answered keys"); progress(checked.at(-1));

  // A key without a result when its socket ends may not have arrived: one
  // notice. Closing again says nothing more, and a late result for that
  // socket is ignored, not a protocol fault.
  await call("readmit");
  await focusTerminal();
  await page.keyboard.type("u");
  value = await call("closeTransport", "transport_error");
  assert(value.strip.shown && value.strip.text === UNCERTAIN, `unanswered key at close: ${JSON.stringify(value.strip)}`);
  await call("closeTransport", "transport_error");
  value = await call("rawResult", 1);
  assert(value.finalized.length === 0, `a late result after close was judged: ${JSON.stringify(value.finalized)}`);
  checked.push("unanswered key at close"); progress(checked.at(-1));

  // Results arrive in order and never pass what was sent.
  for (const [label, through] of [["ahead of what was sent", 9], ["not advancing", 1]]) {
    await call("readmit");
    await focusTerminal();
    await page.keyboard.type("x");
    if (through === 1) await call("answer");
    value = await call("rawResult", through);
    assert(JSON.stringify(value.finalized.slice(-1)) === '["MALFORMED_FRAME"]', `result ${label}: ${JSON.stringify(value.finalized)}`);
  }
  checked.push("result order"); progress(checked.at(-1));

  // Composer: Inserting until the result, then closes to reclaim terminal
  // height and confirms via the floating receipt toast with a New quick action.
  // A confirmed Insert never offers Restore (which would reload already-inserted
  // text and duplicate it on the next Insert); New opens a fresh empty draft so
  // follow-up text appends cleanly.
  await call("readmit");
  await draft("HELLO");
  await insert();
  await until("Insert pending", async () => (await status()) === "Inserting 5 chars\u2026");
  await call("answer");
  await until("Insert confirmed toast", async () => {
    const s = await state();
    return !s.composer.open && s.toast.shown && s.toast.text === "\u2713 Inserted 5 chars";
  });
  value = await state();
  assert(!value.composer.open && !value.composer.restoreShown && value.toast.actionShown && value.toast.actionText === "New",
    `confirmed Insert must close composer and show floating New toast without Restore: ${JSON.stringify({ composer: value.composer, toast: value.toast })}`);
  const inputsBeforeMore = value.inputs.length;
  await page.locator(".persea-unified-toast__action").click();
  value = await state();
  assert(value.composer.open && value.composer.draft === "" && !value.toast.shown && !value.composer.restoreShown
    && value.activeClass.includes("attachment-page__composer-textarea"),
    `New did not open a focused empty draft: ${JSON.stringify({ composer: value.composer, toast: value.toast, activeClass: value.activeClass })}`);
  await composer.fill(" MORE");
  await insert();
  await until("follow-up Insert pending", async () => (await status()) === "Inserting 5 chars\u2026");
  await call("answer");
  await until("follow-up Insert confirmed", async () => {
    const s = await state();
    return !s.composer.open && s.toast.shown && s.toast.text === "\u2713 Inserted 5 chars";
  });
  value = await state();
  assert(value.inputs.length === inputsBeforeMore + 1 && value.inputs.at(-1) === " MORE",
    `follow-up Insert duplicated prior text: ${JSON.stringify(value.inputs.slice(inputsBeforeMore))}`);
  // Clear (never sent) still populates Restore so an accidental Clear can be undone.
  await page.locator(".persea-unified-toast__action").click();
  await composer.fill("UNDO-ME");
  await page.locator(".attachment-page__composer-clear").click();
  value = await state();
  assert(value.composer.draft === "" && value.composer.restoreShown, `Clear did not offer Restore: ${JSON.stringify(value.composer)}`);
  await page.locator(".attachment-page__composer-restore").click();
  assert((await state()).composer.draft === "UNDO-ME", "Restore did not undo Clear");
  await composer.fill("");
  checked.push("Insert written"); progress(checked.at(-1));

  // While an Insert waits, a second Insert and Restore are held back.
  await draft("FIRST");
  await insert();
  await until("Insert pending", async () => (await status()).startsWith("Inserting"));
  await draft("SECOND");
  const sentWhileWaiting = (await state()).inputs.length;
  await composer.press("Control+Enter");
  value = await state();
  assert(value.composer.sendDisabled === true && value.composer.status.includes("Waiting for the last Insert to reach the terminal")
    && value.inputs.length === sentWhileWaiting && value.composer.draft === "SECOND",
    `second Insert while the first waits: ${JSON.stringify({ ...value.composer, sent: value.inputs.length - sentWhileWaiting })}`);
  await draft("");
  value = await state();
  assert(!value.composer.restoreShown, `Restore offered the waiting Insert: ${JSON.stringify(value.composer)}`);
  await call("answer");
  await draft("SECOND");
  assert((await state()).composer.sendDisabled === false, "Insert stayed held after the result");
  await draft("");
  checked.push("one Insert at a time"); progress(checked.at(-1));

  // Clear is held too: the waiting Insert may need the restore slot, and a
  // late refusal must not cost the newer draft.
  await draft("FIRST-INSERT");
  await insert();
  await until("Insert pending", async () => (await status()).startsWith("Inserting"));
  await draft("SECOND-DRAFT");
  assert(await page.locator(".attachment-page__composer-clear").isDisabled(), "Clear was offered while an Insert waits");
  value = await call("refuse", "input_refused");
  assert(value.composer.draft === "SECOND-DRAFT" && value.composer.status.includes("Restore brings the text back"),
    `newer draft at a late refusal: ${JSON.stringify(value.composer)}`);
  await draft("");
  await page.locator(".attachment-page__composer-restore").click();
  assert((await state()).composer.draft === "FIRST-INSERT", "Restore lost the refused Insert");
  await draft("");
  checked.push("Clear held"); progress(checked.at(-1));

  // A held Ctrl+Enter on the reopened empty composer changes nothing: the
  // waiting Insert is still confirmed (keeping the reopened composer open),
  // or still comes back when refused.
  for (const [code, check] of [["", (s) => s.composer.open && s.toast.shown && s.toast.text === "\u2713 Inserted 9 chars"], ["input_refused", (s) => s.composer.draft === "UNTOUCHED" && s.composer.status.includes("Your text is back")]]) {
    await draft("UNTOUCHED");
    await insert();
    await until("Insert pending", async () => (await status()).startsWith("Inserting"));
    await draft("");
    await composer.press("Control+Enter");
    value = code === "" ? (await call("answer"), await state()) : await call("refuse", code);
    assert(check(value), `held Ctrl+Enter then ${code || "written"}: ${JSON.stringify({ composer: value.composer, toast: value.toast })}`);
    await draft("");
  }
  checked.push("held Ctrl+Enter"); progress(checked.at(-1));

  // Nothing of it reached the terminal: the text is back in the empty draft.
  await draft("AGAIN");
  await insert();
  await until("Insert pending", async () => (await status()).startsWith("Inserting"));
  value = await call("refuse", "input_refused");
  assert(value.composer.draft === "AGAIN" && value.composer.status.includes("Not inserted — nothing reached the terminal. Your text is back."),
    `refused Insert: ${JSON.stringify(value.composer)}`);
  checked.push("Insert refused"); progress(checked.at(-1));

  // Unknown: the socket ended first. The text stays out of the draft, in
  // Restore, and the operator is told to check.
  await insert();
  await until("Insert pending", async () => (await status()).startsWith("Inserting"));
  value = await call("closeTransport", "transport_error");
  assert(value.composer.draft === "" && value.composer.restoreShown && value.composer.status.includes("The connection dropped before the terminal confirmed this Insert"),
    `uncertain Insert: ${JSON.stringify(value.composer)}`);
  assert(value.strip.text !== UNCERTAIN, `an uncertain Insert also drew the keystroke notice: ${JSON.stringify(value.strip)}`);
  await page.locator(".attachment-page__composer-restore").click();
  assert((await state()).composer.draft === "AGAIN", "Restore did not bring the uncertain Insert back");
  checked.push("Insert uncertain"); progress(checked.at(-1));

  // Part of it reached the terminal.
  await call("readmit");
  await insert();
  await until("Insert pending", async () => (await status()).startsWith("Inserting"));
  value = await call("refuse", "input_partial");
  assert(value.composer.draft === "" && value.composer.status.includes("Only part of this Insert reached the terminal"), `partial Insert: ${JSON.stringify(value.composer)}`);
  checked.push("Insert partial"); progress(checked.at(-1));

  // The focus report the Insert's own focus sends is not the Insert: only the
  // paste's result decides.
  await call("live", "\x1b[?1004h");
  await draft("FOCUSED");
  await composer.focus();
  const before = (await state()).inputs.length;
  await insert();
  await until("Insert pending", async () => (await status()).startsWith("Inserting"));
  const sent = (await state()).inputs.slice(before);
  assert(sent.length === 2 && sent[0] === "\x1b[I" && sent[1].includes("FOCUSED"), `focus report and paste: ${JSON.stringify(sent)}`);
  // Everything before the paste (the reports reopening the composer and
  // the Insert's focus sent) was written; the paste was refused.
  await call("answer", "", 1);
  value = await call("refuse", "input_refused");
  assert(value.composer.draft === "FOCUSED" && value.composer.status.includes("Not inserted"), `Insert after a focus report: ${JSON.stringify(value.composer)}`);
  await call("live", "\x1b[?1004l");
  checked.push("focus report"); progress(checked.at(-1));

  // Not sent at all, or too large for one frame: the draft stays.
  await call("setPortResult", "SATURATED");
  await insert();
  value = await state();
  assert(value.composer.draft === "FOCUSED" && value.composer.status.includes("Not sent — the connection is not ready. Your text is kept."),
    `saturated Insert: ${JSON.stringify(value.composer)}`);
  await call("setPortResult", "ACCEPTED");
  const large = "x".repeat(262_145);
  await draft(large);
  const sentBefore = (await state()).inputs.length;
  await insert();
  value = await state();
  assert(value.composer.draft.length === large.length && value.composer.status.includes("Too long to insert at once") && value.inputs.length === sentBefore,
    `oversized Insert: ${JSON.stringify({ ...value.composer, draft: value.composer.draft.length })}`);
  await draft("");
  checked.push("not sent", "too large"); progress(checked.at(-1));

  // A session switch settles the old session's input before the composer
  // changes session: the waiting Insert does not reach the new session.
  await draft("SWITCHED-AWAY");
  await insert();
  await until("Insert pending", async () => (await status()).startsWith("Inserting"));
  value = (await call("switchSession", "results-two")).after;
  assert(value.composer.draft === "" && !value.composer.restoreShown && !value.composer.status.includes("connection dropped"),
    `Insert pending across a session switch: ${JSON.stringify(value.composer)}`);
  checked.push("session switch"); progress(checked.at(-1));

  // Background-tab timer clamping: WriteBuffer must parse and fire
  // afterConsumed promptly via MessageChannel even if window.setTimeout is
  // clamped to 60 s (Chrome/Safari Intensive Wake Up Throttling).
  await call("reset", "results-throttled", { resumeGate: true });
  await call("admit");
  const clamped = await call("testLiveUnderClampedSetTimeout", "BACKGROUND-OUTPUT-OK\r\n");
  assert(clamped.acked === true && clamped.elapsedMs < 1_000,
    `WriteBuffer stalled under clamped setTimeout: ${JSON.stringify(clamped)}`);
  checked.push("clamped setTimeout write"); progress(checked.at(-1));

  // COMMIT -> backlog -> MODE(CONTROL): historical queries (including OSC 11,
  // which IS forwarded during live mode, as well as CPR) inside the backlog
  // must NOT emit replies onto the live prompt, and backlog + MODE flow ACKs
  // must run before control is granted (caught_up).
  await call("reset", "results-backlog", { resumeGate: true });
  value = await call("admitWithBacklog", "BACKLOG-LINE\x1b[6n\x1b]11;?\x07\r\n");
  assert(value.inputs.length === 0, `historical backlog query leaked input: ${JSON.stringify(value.inputs)}`);
  const ackCommitIdx = value.timeline.indexOf("ack:commit");
  const ackBacklogIdx = value.timeline.indexOf("ack:backlog");
  const ackModeIdx = value.timeline.indexOf("ack:mode");
  const caughtUpIdx = value.timeline.indexOf("caught_up");
  const modeAppliedIdx = value.timeline.indexOf("mode_applied:control");
  assert(ackCommitIdx >= 0 && ackBacklogIdx > ackCommitIdx && ackModeIdx > ackBacklogIdx && caughtUpIdx > ackModeIdx && modeAppliedIdx > ackModeIdx,
    `backlog/MODE ACK did not precede control grant and onModeApplied: ${JSON.stringify(value.timeline)}`);
  checked.push("backlog CPR suppression & MODE ACK / onModeApplied order"); progress(checked.at(-1));

  // Live VT queries (\x1b[6n, DA1/DA2, etc.) are already answered by tmux in
  // control mode (-CC) and must NOT emit duplicate replies over INPUT.
  // Meanwhile, a live DECSET 1004 focus report (\x1b[?1004h -> \x1b[I or \x1b[O)
  // emitted synchronously inside xterm WriteBuffer must be deferred until after
  // its chunk's afterConsumed ACK fires, and an input_paused answer to ONLY
  // non-user protocol frames must never pause operator typing or show the
  // paused banner — instead quietly sending requestInputResume. Moreover, an
  // in-flight silent resume reply must NEVER clear a subsequent real human
  // typing pause.
  await call("clearTimeline");
  await call("live", "\x1b[6n\x1b[c\x1b[>c", "vt-query-chunk");
  await until("vt query chunk acked", async () => (await state()).timeline.includes("ack:vt-query-chunk"));
  await page.waitForTimeout(80);
  value = await state();
  assert(value.inputs.length === 0, `live VT query emitted duplicate reply: ${JSON.stringify(value.inputs)}`);
  await call("clearTimeline");
  await call("live", "\x1b[?1004h", "focus-chunk");
  await until("deferred live focus report sent", async () => (await state()).inputs.some((item) => item === "\x1b[I" || item === "\x1b[O"));
  value = await state();
  const focusAckIdx = value.timeline.indexOf("ack:focus-chunk");
  const focusInputIdx = value.timeline.findIndex((item) => item === "input:\x1b[I" || item === "input:\x1b[O");
  assert(focusAckIdx >= 0 && focusInputIdx > focusAckIdx,
    `live focus reply jumped ahead of chunk ACK: ${JSON.stringify(value.timeline)}`);
  value = await call("refuse", "input_paused");
  assert(!value.paused.shown && value.paused.hidden === true,
    `non-user focus input_paused locked out the operator: ${JSON.stringify(value.paused)}`);
  assert(value.resumeRequests === 1,
    `non-user input_paused did not quietly send requestInputResume: ${JSON.stringify({ resumeRequests: value.resumeRequests, timeline: value.timeline })}`);
  // Before the silent resume reply arrives, real human typing gets refused
  // with input_paused: the human pause MUST stay latched even when the stale
  // silent "resumed" reply arrives immediately afterward.
  await call("live", "\x1b[?1004l", "focus-off");
  await until("focus-off acked", async () => (await state()).timeline.includes("ack:focus-off"));
  await focusTerminal();
  await page.keyboard.type("z");
  value = await call("refuse", "input_paused");
  assert(value.paused.shown && value.paused.hidden === false,
    `human input_paused did not pause typing: ${JSON.stringify(value.paused)}`);
  value = await call("sendInputResumeResult", "resumed");
  assert(value.paused.shown && value.paused.hidden === false,
    `stale silent resume cleared a real human typing pause: ${JSON.stringify(value.paused)}`);
  // Only an explicit operator Resume click clears it.
  await page.getByRole("button", { name: "Resume typing", exact: true }).click();
  value = await call("sendInputResumeResult", "resumed");
  assert(!value.paused.shown && value.paused.hidden === true,
    `explicit Resume typing did not clear the pause: ${JSON.stringify(value.paused)}`);
  checked.push("VT query suppression & automated focus deferral/silent resume"); progress(checked.at(-1));

  // Unanswered non-user focus report at socket close must NOT show the
  // uncertain-input notice (only unanswered human input should).
  await call("reset", "results-nonuser-close", { resumeGate: true });
  await call("admit");
  await call("live", "\x1b[?1004h");
  await focusTerminal();
  await until("focus-in sent", async () => (await state()).inputs.includes("\x1b[I"));
  value = await call("closeTransport", "transport_error");
  assert(!value.strip.shown, `unanswered non-user focus-in drew uncertain-input notice: ${JSON.stringify(value.strip)}`);
  checked.push("non-user close silent"); progress(checked.at(-1));

  // P1 #2a: Silent resume MUST NOT fire while a human input ordinal is still
  // unsettled (`focus -> human A -> focus refused(through=1)`), and once human
  // A is refused, typing pauses cleanly.
  await call("reset", "results-silent-race", { resumeGate: true });
  await call("admit");
  await call("live", "\x1b[?1004h", "focus-race");
  await focusTerminal();
  await until("focus-in ordinal 1 sent", async () => (await state()).inputs.some((item) => item === "\x1b[I" || item === "\x1b[O"));
  await call("live", "\x1b[?1004l", "focus-race-off");
  await until("focus-race-off acked", async () => (await state()).timeline.includes("ack:focus-race-off"));
  const countBeforeHumanA = (await state()).inputs.length;
  await focusTerminal();
  await page.keyboard.type("A");
  await until("human A sent", async () => (await state()).inputs.includes("A"));
  for (let idx = 0; idx < countBeforeHumanA; idx += 1) {
    value = await call("refuse", "input_paused");
    assert(value.resumeRequests === 0 && !value.paused.shown,
      `silent resume fired while human input ordinal was still unsettled: ${JSON.stringify({ idx, inputs: value.inputs, resumeRequests: value.resumeRequests, paused: value.paused })}`);
  }
  value = await call("refuse", "input_paused");
  assert(value.paused.shown && value.paused.hidden === false,
    `subsequent human refusal did not pause typing: ${JSON.stringify(value.paused)}`);
  checked.push("silent resume blocked with unsettled human input"); progress(checked.at(-1));

  // P1 #2b: Resume serialization — if a silent resume is already in flight when
  // human typing pauses AND the operator clicks Resume typing before the silent
  // reply arrives, the stale silent "resumed" reply must NOT clear the pause
  // and must trigger the serialized manual requestInputResume instead.
  await call("reset", "results-resume-serial", { resumeGate: true });
  await call("admit");
  await call("live", "\x1b[?1004h", "serial-focus");
  await until("serial focus-in sent", async () => (await state()).inputs.some((item) => item === "\x1b[I" || item === "\x1b[O"));
  value = await call("answer", "input_paused");
  assert(value.resumeRequests === 1, `expected 1 silent resume in flight: ${JSON.stringify(value)}`);
  await call("live", "\x1b[?1004l", "serial-focus-off");
  await until("serial focus-off acked", async () => (await state()).timeline.includes("ack:serial-focus-off"));
  await focusTerminal();
  await page.keyboard.type("z");
  await until("human z sent", async () => (await state()).inputs.includes("z"));
  value = await call("answer", "input_paused");
  assert(value.paused.shown, `human refusal did not pause typing: ${JSON.stringify(value)}`);
  await page.getByRole("button", { name: "Resume typing", exact: true }).click();
  value = await state();
  assert(value.resumeRequests === 1 && value.paused.buttonText === "Resuming…",
    `manual Resume did not serialize behind in-flight silent resume: ${JSON.stringify(value)}`);
  value = await call("sendInputResumeResult", "resumed");
  assert(value.paused.shown && value.resumeRequests === 2,
    `stale silent reply cleared pause or failed to dispatch serialized manual resume: ${JSON.stringify(value)}`);
  // Typing a key withdraws manual #2; clicking Resume again serializes #3 behind #2's cancelled reply.
  await focusTerminal();
  await page.keyboard.type("k");
  value = await state();
  assert(value.paused.shown && value.paused.buttonText === "Resume typing", "key during Resuming did not withdraw manual resume");
  await page.getByRole("button", { name: "Resume typing", exact: true }).click();
  value = await state();
  assert(value.resumeRequests === 2 && value.paused.buttonText === "Resuming…", "second manual Resume did not wait for cancelled reply");
  value = await call("sendInputResumeResult", "resumed");
  assert(value.paused.shown && value.resumeRequests === 3,
    `cancelled manual reply cleared pause instead of dispatching fresh manual resume: ${JSON.stringify(value)}`);
  value = await call("sendInputResumeResult", "resumed");
  assert(!value.paused.shown && value.paused.hidden === true,
    `fresh manual reply did not clear pause: ${JSON.stringify(value)}`);
  checked.push("resume request serialization & cancellation"); progress(checked.at(-1));

  // P1 #1a: Standalone natural-focus early typing BEFORE CONTROL (focus sits on
  // <body>, NO manual focusTerminal()!) must pause typing so a post-CONTROL tail
  // never reaches the shell, and Tab from xterm reaches Resume typing.
  await call("reset", "results-body-early-drop", { resumeGate: false });
  await call("admitCommitOnly");
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
      document.activeElement.blur();
    }
  });
  await page.keyboard.type("ab");
  value = await state();
  assert(value.paused.shown && value.inputs.length === 0,
    `early typing on <body> before CONTROL did not pause typing: ${JSON.stringify(value)}`);
  await call("grantMode", "CONTROL");
  await focusTerminal();
  await page.keyboard.type("cd");
  value = await state();
  assert(value.paused.shown && value.inputs.length === 0,
    `post-CONTROL tail escaped after early <body> drop: ${JSON.stringify(value)}`);
  // Keyboard accessibility: Tab inside xterm while paused focuses Resume typing.
  await page.keyboard.press("Tab");
  const tabFocusedResume = await page.evaluate(() => document.activeElement?.classList.contains("persea-unified-paused__resume") === true);
  assert(tabFocusedResume, "Tab inside xterm while typingPaused did not focus Resume typing");
  await page.keyboard.press("Enter");
  value = await state();
  assert(!value.paused.shown, `Enter on focused Resume typing did not clear pause: ${JSON.stringify(value)}`);

  // P1 #1b: Direct human typing dropped while focused pre-CONTROL OR on
  // transport SATURATED must pause typing so later tail bytes cannot execute.
  await call("reset", "results-initial-drop", { resumeGate: false });
  await call("admitCommitOnly");
  await focusTerminal();
  await page.keyboard.type("ab");
  value = await state();
  assert(value.paused.shown && value.inputs.length === 0,
    `pre-CONTROL initial drop did not pause typing: ${JSON.stringify(value)}`);
  await call("grantMode", "CONTROL");
  await page.keyboard.type("cd");
  value = await state();
  assert(value.paused.shown && value.inputs.length === 0,
    `post-CONTROL tail escaped while paused after initial drop: ${JSON.stringify(value)}`);
  await page.getByRole("button", { name: "Resume typing", exact: true }).click();
  await page.keyboard.type("ok");
  value = await state();
  assert(value.inputs.join("") === "ok", `typing after Resume did not deliver: ${JSON.stringify(value.inputs)}`);

  await call("setPortResult", "SATURATED");
  await page.keyboard.type("x");
  value = await state();
  assert(value.paused.shown, `direct human typing on SATURATED did not pause typing: ${JSON.stringify(value)}`);
  await call("setPortResult", "ACCEPTED");
  await page.keyboard.type("y");
  value = await state();
  assert(value.inputs.join("") === "ok", `tail keystroke escaped after SATURATED drop: ${JSON.stringify(value.inputs)}`);
  checked.push("dropped human input safety (body-early, Tab-resume, initial & SATURATED)"); progress(checked.at(-1));

  // P1 #2: Vertical resize drop settles on applyCommittedGeometry, pauses typing,
  // and MUST NOT leave stale dropped bytes that overwrite INPUT_UNCERTAIN_NOTICE
  // on a subsequent disconnect.
  await call("reset", "results-resize-uncertainty", { resumeGate: false });
  await call("admit");
  await call("beginVerticalResizeSeal");
  await focusTerminal();
  await page.keyboard.type("ab");
  value = await call("applyCommittedResize", 80, 30);
  await until("vertical resize settled notice", async () => (await state()).strip.text === "2 input bytes were not sent during terminal resize", 2_000);
  value = await state();
  assert(value.paused.shown, `resize drop did not pause typing: ${JSON.stringify(value)}`);
  await page.keyboard.type("cd");
  assert((await state()).inputs.length === 0, "post-resize tail escaped while paused");
  await page.getByRole("button", { name: "Resume typing", exact: true }).click();
  await page.keyboard.type("u");
  await until("unanswered input sent", async () => (await state()).inputs.join("") === "u");
  await call("closeTransport", "transport_error");
  value = await state();
  assert(value.strip.shown && value.strip.text.includes("check that it arrived"),
    `subsequent disconnect uncertainty was overwritten by stale resize notice: ${JSON.stringify(value.strip)}`);
  checked.push("resize seal settlement & uncertainty preservation"); progress(checked.at(-1));

  // A resize that dropped only xterm's own focus report lost nothing the
  // operator typed: no drop count, no pause.
  await call("reset", "results-resize-focus-report", { resumeGate: false });
  await call("admit");
  await call("live", "\x1b[?1004h");
  await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
  await call("beginVerticalResizeSeal");
  await focusTerminal();
  await call("applyCommittedResize", 80, 31);
  await page.waitForTimeout(250);
  value = await state();
  assert(!value.strip.shown && !value.paused.shown,
    `a focus report dropped during resize was reported as lost typing: ${JSON.stringify({ strip: value.strip, paused: value.paused.shown })}`);
  checked.push("resize ignores automatic replies"); progress(checked.at(-1));

  // P2: Sticky uncertainty dismissal pauses while unpresented (parked) and only
  // counts down once re-presented, and the unified notice column carries its
  // region landmark without overlapping Find or shifting terminal stage geometry.
  await call("reset", "results-sticky-park", { resumeGate: false });
  await call("admit");
  const stageBeforeNotices = await page.evaluate(() => document.querySelector(".persea-unified-stage")?.getBoundingClientRect().toJSON());
  const noticesLandmark = await page.evaluate(() => {
    const el = document.querySelector(".persea-unified-notices");
    return { role: el?.getAttribute("role"), label: el?.getAttribute("aria-label") };
  });
  assert(noticesLandmark.role === "group" && noticesLandmark.label === "Terminal notifications",
    `notices column missing region landmark: ${JSON.stringify(noticesLandmark)}`);
  await focusTerminal();
  await page.keyboard.type("q");
  await call("closeTransport", "transport_error");
  await call("readmit");
  value = await state();
  assert(value.strip.shown && value.strip.text.includes("check that it arrived"),
    `sticky uncertainty notice did not appear after unanswered disconnect: ${JSON.stringify(value.strip)}`);
  await call("setPresented", false);
  await page.waitForTimeout(REFUSAL_NOTICE_MS + 200);
  await call("setPresented", true);
  value = await state();
  assert(value.strip.shown && value.strip.text.includes("check that it arrived"),
    `sticky uncertainty notice expired while unpresented/parked: ${JSON.stringify(value.strip)}`);
  await until("sticky notice dismisses after visible dwell", async () => !(await state()).strip.shown, REFUSAL_NOTICE_MS + 1_500);
  // Find + Resume typing simultaneously open: zero bounding-box overlap & zero stage shift.
  await focusTerminal();
  await page.keyboard.type("w");
  await call("refuse", "input_paused");
  await page.evaluate(() => {
    const btn = document.querySelector('.persea-unified-toolbar [aria-label="Find in terminal"]');
    if (btn instanceof HTMLElement) btn.click();
  });
  const stackGeom = await page.evaluate(() => {
    const search = document.querySelector(".persea-unified-search")?.getBoundingClientRect().toJSON();
    const paused = document.querySelector(".persea-unified-paused")?.getBoundingClientRect().toJSON();
    const stage = document.querySelector(".persea-unified-stage")?.getBoundingClientRect().toJSON();
    return { search, paused, stage };
  });
  assert(stackGeom.search && stackGeom.paused && stackGeom.paused.top >= stackGeom.search.bottom - 0.5,
    `Find and Resume typing overlapped in unified notice stack: ${JSON.stringify(stackGeom)}`);
  assert(JSON.stringify(stackGeom.stage) === JSON.stringify(stageBeforeNotices),
    `Unified notice stack shifted terminal stage geometry: ${JSON.stringify({ before: stageBeforeNotices, after: stackGeom.stage })}`);
  checked.push("sticky visible-time dismissal & notice stack geometry"); progress(checked.at(-1));

  assert(errors.length === 0, `browser errors: ${JSON.stringify(errors)}`);
  await context.close();
  return checked;
}

// Device-local Composer recent history: recording only confirmed writes,
// floating popover with zero terminal reflow, session vs all scoping, draft
// replacement Undo, per-row Copy, single delete, 2-tap Clear confirmation,
// progressive Escape dismissal, desktop ↑/↓ cycling, phone-320 44px touch
// targets, and 8-theme contrast.
async function composerHistory(browser, origin) {
  const checked = [];
  const context = await browser.newContext({ viewport: { width: 1100, height: 760 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  await page.goto(origin, { waitUntil: "load" });
  await page.waitForFunction(() => document.body?.dataset.typingPauseReady === "true");
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });

  const call = (name, ...args) => page.evaluate(([method, values]) => window.__typing_pause[method](...values), [name, args]);
  const state = () => call("snapshot");
  const composer = page.locator(".attachment-page__composer-textarea");
  const toggle = page.locator(".persea-unified-composer-toggle");
  const insert = () => page.locator(".attachment-page__composer-send").click();
  const historyBtn = page.locator(".attachment-page__composer-history-toggle");
  const popover = page.locator(".attachment-page__composer-history");

  const openComposer = async () => {
    if (!(await composer.isVisible())) await toggle.click();
    await composer.waitFor({ state: "visible" });
  };
  const insertConfirmed = async (text) => {
    await openComposer();
    await composer.fill(text);
    await insert();
    await until("history Insert pending", async () => (await state()).composer.status.startsWith("Inserting"));
    await call("answer");
    await until("history Insert confirmed", async () => !(await state()).composer.open);
  };

  await call("reset", "history-one");
  await call("admit");
  // Enable bracketed paste so multiline prompts insert directly without guard.
  await call("live", "\x1b[?2004h");

  // 1. Empty history hides the toggle completely (0 px idle clutter).
  await openComposer();
  assert(!(await historyBtn.isVisible()), "empty history must hide toggle button");
  assert(!(await popover.isVisible()), "empty history must hide popover");

  // 2. Refused Insert does NOT pollute history; confirmed Inserts do.
  await composer.fill("refused-prompt");
  await insert();
  await until("refused Insert pending", async () => (await state()).composer.status.startsWith("Inserting"));
  await call("refuse", "input_refused");
  assert(!(await historyBtn.isVisible()), "refused Insert must not populate history");

  await insertConfirmed("first prompt");
  await insertConfirmed("line one\nline two\nline three");
  await openComposer();
  assert(await historyBtn.isVisible(), "confirmed Inserts must reveal history toggle button");
  checked.push("record confirmed only");

  // 3. Opening popover floats above Composer with zero terminal/panel reflow.
  const boxesBefore = await page.evaluate(() => {
    const r = (sel) => {
      const b = document.querySelector(sel).getBoundingClientRect();
      return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, width: b.width, height: b.height };
    };
    return { stage: r(".persea-unified-stage"), panel: r(".attachment-page__composer"), toolbar: r(".persea-unified-toolbar") };
  });
  await historyBtn.click();
  await popover.waitFor({ state: "visible" });
  const popGeom = await page.evaluate(() => {
    const r = (sel) => {
      const b = document.querySelector(sel).getBoundingClientRect();
      return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, width: b.width, height: b.height };
    };
    const previews = Array.from(document.querySelectorAll(".attachment-page__composer-history-preview"), (n) => n.textContent);
    const metas = Array.from(document.querySelectorAll(".attachment-page__composer-history-meta"), (n) => n.textContent);
    const tabs = Array.from(document.querySelectorAll(".attachment-page__composer-history-tab"), (n) => ({
      filter: n.dataset.historyFilter,
      pressed: n.getAttribute("aria-pressed"),
      count: n.querySelector(".attachment-page__composer-history-count")?.textContent,
    }));
    return {
      stage: r(".persea-unified-stage"),
      panel: r(".attachment-page__composer"),
      popover: r(".attachment-page__composer-history"),
      expanded: document.querySelector(".attachment-page__composer-history-toggle")?.getAttribute("aria-expanded"),
      previews,
      metas,
      tabs,
    };
  });
  assert(popGeom.expanded === "true", "history toggle aria-expanded must be true when open");
  assert(Math.abs(popGeom.stage.height - boxesBefore.stage.height) < 0.5 && Math.abs(popGeom.panel.height - boxesBefore.panel.height) < 0.5,
    `opening history popover caused reflow: before=${JSON.stringify(boxesBefore)} after=${JSON.stringify(popGeom)}`);
  assert(popGeom.popover.bottom <= popGeom.panel.top + 1 && popGeom.popover.top >= boxesBefore.toolbar.bottom - 1
    && popGeom.popover.left >= 0 && popGeom.popover.right <= 1100,
  `popover geometry out of bounds: ${JSON.stringify({ popover: popGeom.popover, panel: popGeom.panel, toolbar: boxesBefore.toolbar })}`);
  assert(popGeom.previews.length === 2 && popGeom.previews[0] === "line one\nline two\nline three" && popGeom.previews[1] === "first prompt",
    `unexpected newest-first previews: ${JSON.stringify(popGeom.previews)}`);
  assert(popGeom.metas[0].includes("3 lines"), `multiline entry missing line count: ${JSON.stringify(popGeom.metas)}`);
  assert(popGeom.tabs[0].pressed === "true" && popGeom.tabs[0].count === "2" && popGeom.tabs[1].count === "2",
    `unexpected tab state: ${JSON.stringify(popGeom.tabs)}`);
  checked.push("zero-reflow popover");

  // 4. Loading an entry into empty Composer is draft-only (zero INPUT emitted).
  const inputsBeforeLoad = (await state()).inputs.length;
  await page.locator(".attachment-page__composer-history-load").nth(1).click();
  assert(!(await popover.isVisible()), "loading an entry must close the popover");
  let value = await state();
  assert(value.composer.draft === "first prompt" && value.inputs.length === inputsBeforeLoad && !value.composer.restoreShown,
    `loading into empty composer failed draft-only contract: ${JSON.stringify({ draft: value.composer.draft, sentDelta: value.inputs.length - inputsBeforeLoad, restoreShown: value.composer.restoreShown })}`);
  checked.push("draft-only load");

  // 5. Loading over an unsent draft stashes replaced draft for 1-tap Undo even
  // across two loads, across edits, AND across inserting the recalled prompt.
  await composer.fill("my unsent draft");
  await historyBtn.click();
  await popover.waitFor({ state: "visible" });
  await page.locator(".attachment-page__composer-history-load").nth(0).click();
  value = await state();
  assert(value.composer.draft === "line one\nline two\nline three"
    && value.composer.restoreShown
    && (await page.locator(".attachment-page__composer-restore").textContent()) === "Undo"
    && value.composer.status.includes("Replaced draft"),
  `loading over unsent draft did not offer Undo: ${JSON.stringify(value.composer)}`);
  await historyBtn.click();
  await popover.waitFor({ state: "visible" });
  // The replaced draft is on the list now.
  await page.locator(".attachment-page__composer-history-load", { hasText: "first prompt" }).click();
  await composer.type(" --edited");
  assert((await state()).composer.draft === "first prompt --edited" && (await page.locator(".attachment-page__composer-restore").isVisible()),
    "editing a history-loaded prompt lost Undo for original unsent draft");
  // If inserting the recalled prompt fails (input_refused), BOTH the recalled
  // text AND Undo for the original unsent draft must survive.
  await insert();
  await until("recalled refused Insert pending", async () => (await state()).composer.status.startsWith("Inserting"));
  await call("refuse", "input_refused");
  assert((await state()).composer.draft === "first prompt --edited"
    && (await page.locator(".attachment-page__composer-restore").isVisible())
    && (await page.locator(".attachment-page__composer-restore").textContent()) === "Undo",
  "refused Insert of recalled prompt lost Undo for original unsent draft");
  // Insert the edited recalled prompt; once confirmed written, reopening
  // Composer must still offer Restore for the never-inserted original draft!
  await insert();
  await until("recalled Insert pending", async () => (await state()).composer.status.startsWith("Inserting"));
  await call("answer");
  await until("recalled Insert confirmed", async () => !(await state()).composer.open);
  await openComposer();
  assert((await page.locator(".attachment-page__composer-restore").isVisible())
    && (await page.locator(".attachment-page__composer-restore").textContent()) === "Restore",
  "confirmed Insert of recalled prompt lost Restore for never-inserted stashed draft");
  await page.locator(".attachment-page__composer-restore").click();
  value = await state();
  assert(value.composer.draft === "my unsent draft" && !value.composer.restoreShown && value.composer.status === "",
    `Restore did not bring back original unsent draft: ${JSON.stringify(value.composer)}`);
  // Remove the extra "first prompt --edited" entry so subsequent counts stay exact.
  await historyBtn.click();
  await popover.waitFor({ state: "visible" });
  await page.locator(".attachment-page__composer-history-delete").nth(0).click();
  await page.locator(".attachment-page__composer-history-close").click();
  checked.push("draft replace Undo & post-insert Restore");

  // 6. Per-row Copy writes clipboard without modifying draft or closing popover.
  await page.evaluate(() => {
    window.__copiedHistoryTexts = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text) => { window.__copiedHistoryTexts.push(text); },
      },
    });
  });
  await historyBtn.click();
  await popover.waitFor({ state: "visible" });
  await page.locator(".attachment-page__composer-history-copy").nth(0).click();
  await until("copy feedback shown", async () => (await page.locator(".attachment-page__composer-history-copy").nth(0).getAttribute("data-copied")) === "true");
  const copiedTexts = await page.evaluate(() => window.__copiedHistoryTexts);
  assert(copiedTexts.length === 1 && copiedTexts[0] === "line one\nline two\nline three", `copy wrote wrong text: ${JSON.stringify(copiedTexts)}`);
  assert((await popover.isVisible()) && (await state()).composer.draft === "my unsent draft",
    "copy must leave popover open and draft untouched");
  checked.push("per-row copy");

  // 7. Escape isolation & progressive dismissal:
  // When terminal holds focus while popover is open, Escape reaches the terminal (\x1b).
  // When composer holds focus, first Escape closes only the popover; second closes Composer.
  const inputsBeforeTermEsc = (await state()).inputs.length;
  await page.locator("#typing-host .xterm-helper-textarea").focus();
  await page.keyboard.press("Escape");
  await until("terminal Escape sent while popover open", async () => (await state()).inputs.length > inputsBeforeTermEsc);
  assert((await state()).inputs.at(-1) === "\x1b" && (await popover.isVisible()),
    "Escape while terminal was focused was swallowed by history popover");
  await composer.focus();
  await page.keyboard.press("Escape");
  assert(!(await popover.isVisible()) && (await state()).composer.open, "first Escape must close only the popover");
  await page.keyboard.press("Escape");
  assert(!(await state()).composer.open, "second Escape must close Composer");
  checked.push("Escape isolation & progressive dismiss");

  // 8. Session switch: smart default to All when new session has 0 entries, Other session badge, then This session once populated.
  await call("switchSession", "history-two");
  await call("live", "\x1b[?2004h");
  await openComposer();
  assert(await historyBtn.isVisible(), "history toggle must appear in new session when All has entries");
  await historyBtn.click();
  await popover.waitFor({ state: "visible" });
  const smartDefault = await page.evaluate(() => ({
    sessionPressed: document.querySelector('[data-history-filter="session"]')?.getAttribute("aria-pressed"),
    allPressed: document.querySelector('[data-history-filter="all"]')?.getAttribute("aria-pressed"),
    sessionCount: document.querySelector('[data-history-filter="session"] .attachment-page__composer-history-count')?.textContent,
    allCount: document.querySelector('[data-history-filter="all"] .attachment-page__composer-history-count')?.textContent,
    badges: Array.from(document.querySelectorAll(".attachment-page__composer-history-badge"), (n) => n.textContent),
  }));
  assert(smartDefault.allPressed === "true" && smartDefault.sessionCount === "0" && smartDefault.allCount === "2"
    && smartDefault.badges.length === 2 && smartDefault.badges.every((b) => b === "Other session"),
  `smart default to All failed: ${JSON.stringify(smartDefault)}`);
  await page.locator('[data-history-filter="session"]').click();
  assert(await page.locator(".attachment-page__composer-history-empty").isVisible(), "empty session tab must show empty message");
  assert(!(await page.locator(".attachment-page__composer-history-clear").isVisible()), "empty session tab must hide Clear");
  await page.locator(".attachment-page__composer-history-close").click();

  await insertConfirmed("session two prompt");
  await openComposer();
  await historyBtn.click();
  await popover.waitFor({ state: "visible" });
  assert((await page.locator('[data-history-filter="session"]').getAttribute("aria-pressed")) === "true"
    && (await page.locator('[data-history-filter="session"] .attachment-page__composer-history-count').textContent()) === "1"
    && (await page.locator('[data-history-filter="all"] .attachment-page__composer-history-count').textContent()) === "3",
  "populated session must default back to This session tab");
  checked.push("session/all scoping");

  // 9. Keyboard focus retention on Delete & Close, double-click Clear guard, and 2-tap Clear -> Confirm?.
  await page.locator('[data-history-filter="all"]').click();
  // Keyboard Enter on Delete must keep focus on a remaining delete button (never document.body).
  await page.locator(".attachment-page__composer-history-delete").nth(2).focus();
  await page.keyboard.press("Enter");
  assert((await page.locator('[data-history-filter="all"] .attachment-page__composer-history-count').textContent()) === "2",
    "single-entry keyboard delete did not decrement All count");
  const focusAfterDelete = await page.evaluate(() => document.activeElement?.className ?? "");
  assert(focusAfterDelete.includes("attachment-page__composer-history-delete"),
    `keyboard Delete lost focus to ${JSON.stringify(focusAfterDelete)}`);
  // Keyboard Enter on Close × must return focus to the history toggle button.
  await page.locator(".attachment-page__composer-history-close").focus();
  await page.keyboard.press("Enter");
  assert(!(await popover.isVisible()), "keyboard Enter on Close did not close popover");
  const focusAfterClose = await page.evaluate(() => document.activeElement?.className ?? "");
  assert(focusAfterClose.includes("attachment-page__composer-history-toggle"),
    `keyboard Close lost focus to ${JSON.stringify(focusAfterClose)}`);
  // Reopen via keyboard Enter on toggle -> focus moves into popover!
  await page.keyboard.press("Enter");
  await popover.waitFor({ state: "visible" });
  const focusAfterKbOpen = await page.evaluate(() => document.activeElement?.className ?? "");
  assert(focusAfterKbOpen.includes("attachment-page__composer-history-tab"),
    `keyboard toggle open did not move focus into popover: ${JSON.stringify(focusAfterKbOpen)}`);

  // Rapid double-click on Clear must arm Confirm? WITHOUT immediately deleting!
  const clearBtn = page.locator(".attachment-page__composer-history-clear");
  await clearBtn.click();
  await clearBtn.click();
  assert((await clearBtn.getAttribute("data-confirm")) === "true" && (await clearBtn.textContent()) === "Confirm?"
    && (await page.locator(".attachment-page__composer-history-item").count()) === 1,
  "rapid double-click on Clear must not immediately delete history");
  await page.waitForTimeout(430);
  await clearBtn.click();
  assert((await page.locator('[data-history-filter="session"] .attachment-page__composer-history-count').textContent()) === "0"
    && (await page.locator('[data-history-filter="all"] .attachment-page__composer-history-count').textContent()) === "1",
  "scoped Clear must remove only this session's prompts");

  await page.locator('[data-history-filter="all"]').click();
  assert((await clearBtn.textContent()) === "Clear all", "All tab clear button must be labeled Clear all");
  await clearBtn.focus();
  await page.keyboard.press("Enter");
  assert((await clearBtn.getAttribute("data-confirm")) === "true" && (await clearBtn.textContent()) === "Clear all?",
    "All tab armed clear button must ask Clear all?");
  await page.waitForTimeout(430);
  await page.keyboard.press("Enter");
  assert(!(await popover.isVisible()) && !(await historyBtn.isVisible()),
    "clearing all history must close popover and hide toggle button");
  const focusAfterClearAll = await page.evaluate(() => document.activeElement?.className ?? "");
  assert(focusAfterClearAll.includes("attachment-page__composer-textarea"),
    `keyboard Clear all? left focus off textarea: ${JSON.stringify(focusAfterClearAll)}`);
  checked.push("keyboard focus, dblclick guard & 2-tap clear");

  // 10. Desktop ↑/↓ cycling through session history (including multiline) and exiting on edit / ArrowLeft.
  await insertConfirmed("cmd-one");
  await insertConfirmed("multi-a\nmulti-b");
  await insertConfirmed("cmd-three");
  await openComposer();
  await composer.focus();
  await page.keyboard.press("ArrowUp");
  assert((await composer.inputValue()) === "cmd-three", "first ArrowUp must load newest session prompt");
  await page.keyboard.press("ArrowUp");
  assert((await composer.inputValue()) === "multi-a\nmulti-b", "second ArrowUp must load multiline prompt");
  await page.keyboard.press("ArrowUp");
  assert((await composer.inputValue()) === "cmd-one", "third ArrowUp must load oldest prompt");
  await page.keyboard.press("ArrowDown");
  assert((await composer.inputValue()) === "multi-a\nmulti-b", "ArrowDown must step forward to multiline prompt");
  await page.keyboard.press("ArrowDown");
  assert((await composer.inputValue()) === "cmd-three", "ArrowDown must step past multiline prompt cleanly");
  await page.keyboard.press("ArrowDown");
  assert((await composer.inputValue()) === "", "ArrowDown past newest must return to empty draft");

  // Typing exits browse mode so ArrowUp does not overwrite edits.
  await page.keyboard.press("ArrowUp");
  await page.keyboard.type(" --flag");
  await page.keyboard.press("ArrowUp");
  assert((await composer.inputValue()) === "cmd-three --flag", "ArrowUp after typing must not overwrite edited draft");

  // ArrowLeft on a multiline recalled entry exits browse mode cleanly.
  await composer.fill("");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  assert((await composer.inputValue()) === "multi-a\nmulti-b", "recalled multiline entry before ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowUp");
  assert((await composer.inputValue()) === "multi-a\nmulti-b", "ArrowLeft must exit history browse mode for multiline editing");

  // External storage clear resets arrow-browse cache so stale entries cannot load.
  await composer.fill("");
  await page.keyboard.press("ArrowUp");
  assert((await composer.inputValue()) === "cmd-three", "entered browse mode before external clear");
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage)) if (key.startsWith("persea-terminal.composer.history.v2.")) localStorage.removeItem(key);
    window.dispatchEvent(new StorageEvent("storage", { key: null, newValue: null }));
  });
  await composer.fill("");
  await page.keyboard.press("ArrowUp");
  assert((await composer.inputValue()) === "", "ArrowUp loaded stale entry after external storage clear");
  checked.push("desktop arrow cycling");

  // 10b. 20-entry scroll test: flex: none keeps full row heights and scrollable list.
  await page.evaluate(() => {
    const now = Date.now();
    const entries = Array.from({ length: 20 }, (_, i) => ({
      id: `bulk-${i}`,
      scope: "typing-pause-history-two",
      text: `prompt number ${i + 1}\nsecond line for row ${i + 1}`,
      insertedAt: now - i * 1_000,
    }));
    localStorage.setItem("persea-terminal.composer.history.v1", JSON.stringify(entries));
    window.dispatchEvent(new StorageEvent("storage", { key: "persea-terminal.composer.history.v1", newValue: localStorage.getItem("persea-terminal.composer.history.v1") }));
  });
  await historyBtn.click();
  await popover.waitFor({ state: "visible" });
  const scrollMetrics = await page.evaluate(() => {
    const list = document.querySelector(".attachment-page__composer-history-list");
    const items = Array.from(document.querySelectorAll(".attachment-page__composer-history-item"), (n) => n.getBoundingClientRect().height);
    return {
      count: items.length,
      minRowHeight: Math.min(...items),
      scrollHeight: list.scrollHeight,
      clientHeight: list.clientHeight,
    };
  });
  assert(scrollMetrics.count === 20 && scrollMetrics.minRowHeight >= 44 && scrollMetrics.scrollHeight > scrollMetrics.clientHeight + 200,
    `20-entry history list collapsed instead of scrolling: ${JSON.stringify(scrollMetrics)}`);
  checked.push("20-entry scroll");

  // 10b. Multiline paste guard UX (bracketed paste OFF -> ON, 400ms confirm delay,
  // held-key protection on textarea AND focused button, non-destructive one-line,
  // focus retention on guard trip, blocked status visibility, and live clear).
  await call("reset", "paste-guard");
  await call("admit");
  await openComposer();
  await composer.fill("  alpha\n    beta");
  const inputsBeforeGuard = (await state()).inputs.length;
  await composer.focus();
  await insert();
  let guardVal = await state();
  assert(guardVal.inputs.length === inputsBeforeGuard, "first multiline press with bracketed paste off must not send");
  assert(guardVal.composer.status.includes("Line breaks may act as Enter here."),
    `unexpected guard status: ${guardVal.composer.status}`);
  assert((await page.locator(".attachment-page__composer-send").textContent()) === "Insert anyway",
    "guard must relabel primary button to Insert anyway");
  assert(await page.locator(".attachment-page__composer-guard-actions button").isVisible(),
    "Insert as one line button must appear in guard state");
  // Clicking Insert to trip the guard MUST NOT move focus into the terminal!
  const focusAfterGuardTrip = await page.evaluate(() => document.activeElement?.className ?? "");
  assert(!focusAfterGuardTrip.includes("xterm-helper-textarea"),
    `tripping guard stole focus to terminal: ${focusAfterGuardTrip}`);

  // Immediate second press (<400 ms) AND sustained held Ctrl+Enter (>500 ms repeat)
  // MUST NOT bypass the guard!
  await insert();
  assert((await state()).inputs.length === inputsBeforeGuard, "immediate second press within 400ms bypassed guard");
  await composer.focus();
  await page.keyboard.down("Control");
  await page.keyboard.down("Enter");
  await page.waitForTimeout(550);
  await page.keyboard.up("Enter");
  await page.keyboard.up("Control");
  assert((await state()).inputs.length === inputsBeforeGuard, "sustained held Ctrl+Enter (>500ms) bypassed guard");

  // Sustained held Enter (>550 ms) on the focused Insert button MUST NOT bypass the guard!
  await composer.fill("alpha\nbeta");
  await page.locator(".attachment-page__composer-send").focus();
  await page.keyboard.down("Enter");
  await page.waitForTimeout(550);
  await page.keyboard.up("Enter");
  assert((await state()).inputs.length === inputsBeforeGuard, "sustained held Enter on focused Insert button bypassed guard");
  assert((await page.locator(".attachment-page__composer").getAttribute("data-content")) === "guard",
    "held Enter on focused Insert button did not leave guard armed");

  // "Insert as one line" flattens whitespace around line breaks in ONE click; if refused,
  // the original multiline draft remains completely untouched!
  await composer.fill("\n  alpha\n    beta");
  await insert();
  await page.locator(".attachment-page__composer-guard-actions button").click();
  await until("one-line insert emitted", async () => (await state()).inputs.length === inputsBeforeGuard + 1);
  guardVal = await state();
  assert(guardVal.inputs[guardVal.inputs.length - 1] === "alpha beta",
    `Insert as one line sent wrong payload: ${JSON.stringify(guardVal.inputs)}`);
  await call("refuse", "input_refused");
  guardVal = await state();
  assert(guardVal.composer.draft === "\n  alpha\n    beta",
    `Insert as one line flattened original draft on failure: ${JSON.stringify(guardVal.composer.draft)}`);

  // Re-arm guard, wait >400 ms, then confirm via "Insert anyway" -> framed with \x1b[200~...\x1b[201~!
  await composer.fill("alpha\nbeta");
  const inputsBeforeConfirm = (await state()).inputs.length;
  await insert();
  await page.waitForTimeout(450);
  await insert();
  await until("forced multiline insert emitted", async () => (await state()).inputs.length === inputsBeforeConfirm + 1);
  guardVal = await state();
  assert(guardVal.inputs[guardVal.inputs.length - 1] === "\x1b[200~alpha\rbeta\x1b[201~",
    `forced multiline insert was not bracketed-paste framed: ${JSON.stringify(guardVal.inputs[guardVal.inputs.length - 1])}`);
  await call("answer");
  await until("forced insert confirmed", async () => !(await state()).composer.open);

  // Handoff into an ALREADY-OPEN composer arms guard visually on screen,
  // and losing typing control surfaces the refusal reason instead of hiding it.
  await openComposer();
  const handoffResult = await page.evaluate(() => window.__typing_pause.insertText("one\ntwo"));
  assert(handoffResult.result === "COMPOSER", `expected COMPOSER handoff, got ${JSON.stringify(handoffResult)}`);
  assert((await page.locator(".attachment-page__composer").getAttribute("data-content")) === "guard",
    "handoff into already-open composer did not render guard state");
  await call("grantMode", "OBSERVE");
  const observeAvail = await call("composerAvailability");
  assert(!observeAvail.canInject && observeAvail.reason.length > 0, `expected unavailable reason in OBSERVE, got ${JSON.stringify(observeAvail)}`);
  await until("blocked status shown when control lost during guard", async () => {
    const snap = await state();
    return snap.composer.sendDisabled === true && snap.composer.status === observeAvail.reason;
  });
  await call("grantMode", "CONTROL");
  await until("guard status restored when control returns", async () => {
    const snap = await state();
    return snap.composer.sendDisabled === false && snap.composer.status.includes("Line breaks");
  });

  // Stale guard auto-clears live the instant the terminal emits \x1b[?2004h!
  await call("live", "\x1b[?2004h");
  await until("stale guard auto-cleared by live ?2004h", async () =>
    (await page.locator(".attachment-page__composer").getAttribute("data-content")) === "draft",
  );
  assert((await page.locator(".attachment-page__composer-send").textContent()) !== "Insert anyway",
    "send button label did not restore after stale guard cleared");
  checked.push("multiline paste guard UX & framed forced insert");

  assert(errors.length === 0, `composer history desktop errors: ${JSON.stringify(errors)}`);
  await context.close();

  // 11. Phone-320 (coarse touch) containment, 44px touch targets, and 8-theme contrast.
  const phoneContext = await browser.newContext({ viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const phonePage = await phoneContext.newPage();
  const phoneErrors = [];
  phonePage.on("pageerror", (error) => phoneErrors.push(String(error)));
  phonePage.on("console", (message) => { if (message.type() === "error") phoneErrors.push(message.text()); });
  await phonePage.goto(origin, { waitUntil: "load" });
  await phonePage.waitForFunction(() => document.body?.dataset.typingPauseReady === "true");
  await phonePage.evaluate(() => {
    const now = Date.now();
    localStorage.setItem("persea-terminal.composer.history.v1", JSON.stringify([
      { id: "p1", scope: "typing-pause-history-phone", text: "deploy staging --verify\ncheck health endpoint", insertedAt: now - 15_000 },
      { id: "p2", scope: "typing-pause-other", text: "git status --short", insertedAt: now - 120_000 },
    ]));
  });
  await phonePage.evaluate(() => window.__typing_pause.reset("history-phone"));
  await phonePage.evaluate(() => window.__typing_pause.admit());
  await phonePage.locator(".persea-unified-composer-toggle").tap();
  const phoneTextarea = phonePage.locator(".attachment-page__composer-textarea");
  const phoneComposerFocused = () => phonePage.evaluate(() => document.activeElement?.classList.contains("attachment-page__composer-textarea") === true);
  // Keyboard-open focus neutrality: opening History & switching tabs preserves textarea focus.
  await phoneTextarea.focus();
  assert(await phoneComposerFocused(), "phone composer textarea did not take focus");
  await phonePage.locator(".attachment-page__composer-history-toggle").tap();
  await phonePage.locator(".attachment-page__composer-history").waitFor({ state: "visible" });
  assert(await phoneComposerFocused(), "opening History dropped coarse-pointer keyboard focus");
  // Switch to All and arm Clear -> Confirm? so every button state is measured at 320px!
  await phonePage.locator('[data-history-filter="all"]').tap();
  assert(await phoneComposerFocused(), "switching History tab dropped coarse-pointer keyboard focus");
  await phonePage.locator(".attachment-page__composer-history-clear").tap();
  assert(await phoneComposerFocused(), "arming Clear dropped coarse-pointer keyboard focus");

  const phoneMetrics = await phonePage.evaluate(() => {
    const pop = document.querySelector(".attachment-page__composer-history").getBoundingClientRect();
    const panel = document.querySelector(".attachment-page__composer").getBoundingClientRect();
    const toolbar = document.querySelector(".persea-unified-toolbar").getBoundingClientRect();
    const buttons = Array.from(document.querySelectorAll(
      ".attachment-page__composer-history button, .attachment-page__composer-history-toggle",
    )).filter((node) => !node.hidden && getComputedStyle(node).display !== "none" && node.getClientRects().length > 0).map((node) => {
      const r = node.getBoundingClientRect();
      return {
        label: node.getAttribute("aria-label") || node.textContent?.trim(),
        width: r.width,
        height: r.height,
        left: r.left,
        right: r.right,
      };
    });
    return { pop: { top: pop.top, bottom: pop.bottom, left: pop.left, right: pop.right }, panelTop: panel.top, toolbarBottom: toolbar.bottom, buttons };
  });
  assert(phoneMetrics.pop.left >= 0 && phoneMetrics.pop.right <= 320.5
    && phoneMetrics.pop.top >= phoneMetrics.toolbarBottom - 1 && phoneMetrics.pop.bottom <= phoneMetrics.panelTop + 1,
  `phone-320 popover out of bounds: ${JSON.stringify(phoneMetrics)}`);
  const undersized = phoneMetrics.buttons.filter((b) => b.width < 43.5 || b.height < 43.5);
  assert(undersized.length === 0, `phone-320 undersized history touch targets: ${JSON.stringify(undersized)}`);
  const clipped = phoneMetrics.buttons.filter((b) => b.left < -0.5 || b.right > 320.5);
  assert(clipped.length === 0, `phone-320 clipped history controls: ${JSON.stringify(clipped)}`);

  const themes = ["default", "persea-midnight", "rose-pine", "rose-pine-dawn", "solarized-dark", "gruvbox-dark", "one-dark", "dracula", "catppuccin-mocha"];
  for (const theme of themes) {
    await phonePage.evaluate((id) => window.__typing_pause.setTheme(id), theme);
    const samples = await phonePage.evaluate(() => {
      const alphaOf = (val) => {
        if (val === "transparent") return 0;
        const m = String(val).match(/[\d.]+(?:e[-+]?\d+)?/gi);
        if (!m) return 1;
        return (/^rgba\(|^color\(/i.test(String(val)) && m.length > 3) ? Number(m[3]) : 1;
      };
      const effBg = (el) => {
        for (let node = el; node; node = node.parentElement) {
          const bg = getComputedStyle(node).backgroundColor;
          if (alphaOf(bg) > 0.5) return bg;
        }
        return getComputedStyle(document.documentElement).backgroundColor;
      };
      const read = (sel) => {
        const node = document.querySelector(sel);
        if (!node) return null;
        return { sel, fg: getComputedStyle(node).color, bg: effBg(node) };
      };
      return [
        read(".attachment-page__composer-history-preview"),
        read(".attachment-page__composer-history-meta"),
        read('.attachment-page__composer-history-tab[aria-pressed="true"]'),
        read('.attachment-page__composer-history-clear[data-confirm="true"]'),
        read(".attachment-page__composer-history-footer"),
      ].filter(Boolean);
    });
    for (const sample of samples) {
      const ratio = contrast(sample.fg, sample.bg);
      assert(ratio >= 4.5, `${theme} ${sample.sel} contrast ${ratio.toFixed(2)} < 4.5 (${sample.fg} on ${sample.bg})`);
    }
  }
  assert(phoneErrors.length === 0, `composer history phone errors: ${JSON.stringify(phoneErrors)}`);
  await phoneContext.close();
  checked.push("phone-320 targets & 8-theme contrast");

  // 12. Short viewports (320×260 keyboard-up portrait & 568×210 landscape):
  // compact mode engages, never covers toolbar or escapes shell top, and rows remain usable.
  for (const [label, vw, vh] of [["phone-320x260", 320, 260], ["landscape-568x210", 568, 210]]) {
    const shortCtx = await browser.newContext({ viewport: { width: vw, height: vh }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    const shortPage = await shortCtx.newPage();
    const shortErrors = [];
    shortPage.on("pageerror", (error) => shortErrors.push(String(error)));
    shortPage.on("console", (message) => { if (message.type() === "error") shortErrors.push(message.text()); });
    await shortPage.goto(origin, { waitUntil: "load" });
    await shortPage.waitForFunction(() => document.body?.dataset.typingPauseReady === "true");
    await shortPage.evaluate(() => {
      const now = Date.now();
      localStorage.setItem("persea-terminal.composer.history.v1", JSON.stringify(
        Array.from({ length: 8 }, (_, i) => ({
          id: `short-${i}`,
          scope: "typing-pause-history-short",
          text: `short viewport prompt ${i + 1}`,
          insertedAt: now - i * 1_000,
        })),
      ));
    });
    await shortPage.evaluate(() => window.__typing_pause.reset("history-short"));
    await shortPage.evaluate(() => window.__typing_pause.admit());
    await shortPage.locator(".persea-unified-composer-toggle").tap();
    await shortPage.locator(".attachment-page__composer-history-toggle").tap();
    await shortPage.locator(".attachment-page__composer-history").waitFor({ state: "visible" });
    const shortGeom = await shortPage.evaluate(() => {
      const popEl = document.querySelector(".attachment-page__composer-history");
      const pop = popEl.getBoundingClientRect();
      const toolbar = document.querySelector(".persea-unified-toolbar").getBoundingClientRect();
      const list = document.querySelector(".attachment-page__composer-history-list");
      const listRect = list.getBoundingClientRect();
      const firstRow = document.querySelector(".attachment-page__composer-history-item")?.getBoundingClientRect();
      return {
        compact: popEl.dataset.compact,
        pop: { top: pop.top, bottom: pop.bottom, left: pop.left, right: pop.right, height: pop.height },
        toolbarBottom: toolbar.bottom,
        listHeight: listRect.height,
        listScrollHeight: list.scrollHeight,
        firstRowHeight: firstRow?.height ?? 0,
      };
    });
    assert(shortGeom.compact === "true", `${label}: compact mode did not engage: ${JSON.stringify(shortGeom)}`);
    assert(shortGeom.pop.top >= shortGeom.toolbarBottom - 0.5 && shortGeom.pop.top >= 0 && shortGeom.pop.bottom <= vh + 0.5,
      `${label}: compact popover overlapped toolbar or escaped viewport: ${JSON.stringify(shortGeom)}`);
    assert(shortGeom.listHeight >= 48 && shortGeom.firstRowHeight >= 44 && shortGeom.listScrollHeight > shortGeom.listHeight,
      `${label}: compact list has unusable row height or no scroll: ${JSON.stringify(shortGeom)}`);
    assert(shortErrors.length === 0, `${label}: errors ${JSON.stringify(shortErrors)}`);
    await shortCtx.close();
  }
  checked.push("short-viewport compact mode");

  return checked;
}

// Shift with Insert inserts and presses Enter, as one input frame; without
// Shift nothing runs. Also the presses that must never act: key repeats that
// reach the terminal after focus moved to it, and any but the primary button.
async function insertAndEnter(browser, origin) {
  const checked = [];
  const context = await browser.newContext({ viewport: { width: 1100, height: 760 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  await page.goto(origin, { waitUntil: "load" });
  await page.waitForFunction(() => document.body?.dataset.typingPauseReady === "true");
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });

  const call = (name, ...args) => page.evaluate(([method, values]) => window.__typing_pause[method](...values), [name, args]);
  const state = () => call("snapshot");
  const keyboard = page.keyboard;
  const composer = page.locator(".attachment-page__composer-textarea");
  const button = page.locator(".attachment-page__composer-send");
  const oneLine = page.locator(".attachment-page__composer-guard-actions button");
  const REST = "Insert into terminal without running it";
  const ENTER = "Insert into terminal and press Enter";
  const pasted = (text) => `\x1b[200~${text}\x1b[201~`;
  const entered = (text) => `${pasted(text)}\r`;

  // A fresh session with this draft. Bracketed paste is on unless a case is
  // about the multiline guard. The pointer starts away from Insert.
  let serial = 0;
  let before = 0;
  const fresh = async (text, bracketed = true) => {
    await page.mouse.move(5, 400);
    serial += 1;
    await call("reset", `insert-enter-${serial}`);
    await call("admit");
    if (bracketed) {
      await call("live", "\x1b[?2004h");
      await until("bracketed paste on", async () => (await call("bracketedPaste")) === true);
    }
    if (!(await composer.isVisible())) await page.locator(".persea-unified-composer-toggle").click();
    await composer.waitFor({ state: "visible" });
    await composer.fill(text);
    before = (await state()).inputs.length;
  };
  const frames = async () => (await state()).inputs.slice(before);
  // Frames are sent in the press's own task, so what a press sent is already
  // there; the pause gives anything extra time to show up.
  const expectFrames = async (label, expected) => {
    await page.waitForTimeout(60);
    const actual = await frames();
    assert(JSON.stringify(actual) === JSON.stringify(expected),
      `${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  };
  const look = () => button.evaluate((node) => ({
    text: node.textContent, label: node.getAttribute("aria-label"), title: node.title,
    background: getComputedStyle(node).backgroundColor, color: getComputedStyle(node).color,
  }));
  const expectPreview = async (label, on) => {
    const seen = await look();
    assert(seen.text === (on ? "\u21b5" : "\u27a4") && seen.label === (on ? ENTER : REST),
      `${label}: preview must be ${on ? "on" : "off"}: ${JSON.stringify(seen)}`);
    return seen;
  };

  // 1. A plain Insert never presses Enter; Shift does, in the same frame.
  await fresh("hello");
  await button.click();
  await expectFrames("plain click", [pasted("hello")]);
  await call("answer");
  let value = await state();
  assert(value.toast.text === "\u2713 Inserted 5 chars", `plain receipt: ${JSON.stringify(value.toast)}`);
  await fresh("hello");
  await button.click({ modifiers: ["Shift"] });
  await expectFrames("Shift+click", [entered("hello")]);
  value = await state();
  assert(value.composer.status === "Inserting 5 chars\u2026", `Enter claimed before the result: ${JSON.stringify(value.composer)}`);
  await call("answer");
  value = await state();
  assert(!value.composer.open && value.toast.shown && value.toast.text === "\u2713 Inserted 5 chars \u00b7 Enter pressed",
    `Shift+click receipt: ${JSON.stringify(value.toast)}`);
  // One line, before the terminal has seen the program turn bracketed paste
  // on: the paste is still bracketed, so Enter cannot be taken for its text.
  await fresh("hello", false);
  await button.click({ modifiers: ["Shift"] });
  await expectFrames("Shift+click before the mode is known", [entered("hello")]);
  checked.push("Shift+click");

  // 2. Keyboard: from the draft, and on the focused button.
  for (const [chord, expected] of [
    ["Control+Enter", pasted("hello")], ["Meta+Enter", pasted("hello")],
    ["Control+Shift+Enter", entered("hello")], ["Meta+Shift+Enter", entered("hello")],
  ]) {
    await fresh("hello");
    await composer.press(chord);
    await expectFrames(`${chord} in the draft`, [expected]);
  }
  await fresh("hello");
  await composer.press("Shift+Enter");
  assert((await composer.inputValue()) === "hello\n", "Shift+Enter in the draft must stay a line break");
  await expectFrames("Shift+Enter in the draft", []);
  for (const [chord, expected] of [
    ["Enter", pasted("hello")], ["Space", pasted("hello")],
    ["Shift+Enter", entered("hello")], ["Shift+Space", entered("hello")],
  ]) {
    await fresh("hello");
    await button.press(chord);
    await expectFrames(`${chord} on Insert`, [expected]);
  }
  checked.push("keyboard parity");

  // 3. A held key acts once. Insert moves focus to the terminal while Enter is
  // still down; its repeats must not run what was inserted, and the next real
  // press must still work, as must holding Enter in the terminal itself.
  const hold = async (modifiers = []) => {
    for (const key of modifiers) await keyboard.down(key);
    for (let index = 0; index < 6; index += 1) { await keyboard.down("Enter"); await page.waitForTimeout(20); }
    await keyboard.up("Enter");
    for (const key of modifiers) await keyboard.up(key);
  };
  for (const [label, target, modifiers, expected] of [
    ["held Ctrl+Enter", composer, ["Control"], pasted("hello")],
    ["held Ctrl+Shift+Enter", composer, ["Control", "Shift"], entered("hello")],
    ["held Enter on Insert", button, [], pasted("hello")],
    ["held Shift+Enter on Insert", button, ["Shift"], entered("hello")],
  ]) {
    await fresh("hello");
    await target.focus();
    await hold(modifiers);
    await expectFrames(label, [expected]);
    assert((await state()).activeIsTerminal, `${label}: the terminal must have focus`);
    await keyboard.press("Enter");
    await expectFrames(`${label}, then a new Enter`, [expected, "\r"]);
  }
  before = (await state()).inputs.length;
  await hold();
  await expectFrames("Enter held in the terminal", Array(6).fill("\r"));
  // An Enter pressed in the terminal but released elsewhere is over: it does
  // not make a later held Insert's repeats the terminal's own.
  await fresh("hello");
  await page.locator(".xterm-helper-textarea").focus();
  await keyboard.down("Enter");
  await composer.focus();
  await keyboard.up("Enter");
  await hold(["Control"]);
  await expectFrames("Enter released outside the terminal, then held Ctrl+Enter", ["\r", pasted("hello")]);
  // Resume typing hands focus over the same way.
  await fresh("");
  await page.locator(".xterm-helper-textarea").focus();
  await keyboard.type("h");
  await call("refuse", "input_paused");
  before = (await state()).inputs.length;
  await page.locator(".persea-unified-paused__resume").focus();
  await hold();
  await expectFrames("held Enter on Resume typing", []);
  assert((await state()).activeIsTerminal, "Resume typing must focus the terminal");
  checked.push("held keys act once");

  // 4. Only the primary button inserts.
  for (const other of ["right", "middle"]) {
    await fresh("hello");
    await button.click({ button: other });
    await expectFrames(`${other} click`, []);
    await button.click({ button: other, modifiers: ["Shift"] });
    await expectFrames(`Shift+${other} click`, []);
    assert((await state()).composer.draft === "hello", `${other} click changed the draft`);
  }
  await keyboard.press("Escape");
  checked.push("primary button only");

  // 5. The preview: Shift while Insert is pointed at or focused, nothing else.
  await fresh("hello");
  const rest = await expectPreview("at rest", false);
  assert(rest.title.startsWith(REST) && rest.title.includes("Shift"), `resting tooltip must mention Shift: ${rest.title}`);
  const box = await button.boundingBox();
  await composer.focus();
  await keyboard.down("Shift");
  await expectPreview("Shift while typing", false);
  await button.hover();
  const shown = await expectPreview("Shift, then hover", true);
  assert(shown.background !== rest.background, `the preview must change colour: ${JSON.stringify(shown)}`);
  assert(JSON.stringify(await button.boundingBox()) === JSON.stringify(box), "the preview moved or resized Insert");
  await page.mouse.move(5, 400);
  await expectPreview("pointer left", false);
  await button.hover();
  await expectPreview("pointer back", true);
  await keyboard.up("Shift");
  await expectPreview("Shift released", false);
  await keyboard.down("Shift");
  await expectPreview("hover, then Shift", true);
  for (const theme of ["default", "persea-midnight", "rose-pine", "rose-pine-dawn", "solarized-dark", "gruvbox-dark", "one-dark", "dracula", "catppuccin-mocha"]) {
    await call("setTheme", theme);
    const themed = await look();
    const ratio = contrast(themed.color, themed.background);
    assert(themed.background !== rest.background && ratio >= 4.5, `${theme} preview contrast ${ratio.toFixed(2)} < 4.5: ${JSON.stringify(themed)}`);
  }
  await call("setTheme", "default");
  // Events that can swallow the keyup clear it, with Shift still down.
  for (const [label, type, target] of [["window blur", "blur", "window"], ["tab hidden", "visibilitychange", "document"]]) {
    await keyboard.up("Shift");
    await keyboard.down("Shift");
    await expectPreview(`before ${label}`, true);
    await page.evaluate(([name, where]) => (where === "window" ? window : document).dispatchEvent(new Event(name)), [type, target]);
    await expectPreview(label, false);
  }
  await keyboard.up("Shift");
  await page.mouse.move(5, 400);
  await button.focus();
  await keyboard.down("Shift");
  await expectPreview("Shift on focused Insert", true);
  await composer.focus();
  await expectPreview("focus left Insert", false);
  await button.focus();
  await expectPreview("focused with Shift already down", true);
  await composer.fill("");
  await button.hover({ force: true });
  await expectPreview("nothing to insert", false);
  await keyboard.up("Shift");
  // A session switch under a held Shift lands on the other session's draft.
  await fresh("first draft");
  const first = `insert-enter-${serial}`;
  await call("switchSession", "insert-enter-other");
  if (!(await composer.isVisible())) await page.locator(".persea-unified-composer-toggle").click();
  await composer.fill("other draft");
  await button.hover();
  await keyboard.down("Shift");
  await expectPreview("before the switch", true);
  await call("switchSession", first);
  await until("first draft is back", async () => {
    const snap = await state();
    return snap.composer.draft === "first draft" && snap.composer.sendDisabled === false;
  });
  await expectPreview("after the switch", false);
  await keyboard.up("Shift");
  checked.push("Shift preview & 9-theme contrast");

  // 6. The multiline guard is confirmed as before, and only the confirming
  // press decides about Enter.
  await fresh("a\nb", false);
  await button.click({ modifiers: ["Shift"] });
  await expectFrames("Shift+click arms the guard", []);
  assert((await button.textContent()) === "Insert anyway", "Shift+click must arm the guard");
  await button.click({ modifiers: ["Shift"] });
  await expectFrames("Shift+click again at once", []);
  await page.waitForTimeout(450);
  await button.click({ modifiers: ["Shift"] });
  await expectFrames("Shift+click on Insert anyway", [entered("a\rb")]);
  await fresh("a\nb", false);
  await button.click({ modifiers: ["Shift"] });
  await page.waitForTimeout(450);
  await button.click();
  await expectFrames("armed with Shift, confirmed without", [pasted("a\rb")]);
  // Real key repeats, held past the confirm delay, never confirm it.
  for (const modifiers of [["Control"], ["Control", "Shift"]]) {
    await fresh("a\nb", false);
    await composer.focus();
    for (const key of modifiers) await keyboard.down(key);
    for (let index = 0; index < 12; index += 1) { await keyboard.down("Enter"); await page.waitForTimeout(50); }
    await keyboard.up("Enter");
    for (const key of modifiers) await keyboard.up(key);
    await expectFrames(`${modifiers.join("+")}+Enter held on the guard`, []);
  }
  await fresh("a\n  b", false);
  await button.click();
  await oneLine.click({ modifiers: ["Shift"] });
  await expectFrames("Shift+click on Insert as one line", [entered("a b")]);
  checked.push("multiline guard");

  // 7. Shift never sends a bare Enter: spaces alone are refused and kept.
  await fresh("   ");
  await button.click({ modifiers: ["Shift"] });
  await composer.press("Control+Shift+Enter");
  await expectFrames("spaces only", []);
  value = await state();
  assert(value.composer.draft === "   " && value.composer.status.includes("only spaces"), `spaces only: ${JSON.stringify(value.composer)}`);
  await fresh("");
  await composer.press("Control+Shift+Enter");
  await expectFrames("empty draft", []);
  checked.push("no bare Enter");

  // The paste markers and Enter count towards the one-frame limit, so a draft
  // that would lose its Enter is refused whole.
  const longest = MAX_INPUT_BYTES - 13;
  await fresh("x".repeat(longest + 1), false);
  await button.click({ modifiers: ["Shift"] });
  value = await state();
  assert(value.inputs.length === before && value.composer.draft.length === longest + 1 && value.composer.status.includes("Too long"),
    `one byte too long: ${JSON.stringify({ sent: value.inputs.length - before, draft: value.composer.draft.length, status: value.composer.status })}`);
  await composer.fill("x".repeat(longest));
  await button.click({ modifiers: ["Shift"] });
  const [whole, ...extra] = await frames();
  assert(whole?.length === MAX_INPUT_BYTES && whole.endsWith("x\x1b[201~\r") && extra.length === 0,
    `longest draft with Enter: ${JSON.stringify({ length: whole?.length, tail: whole?.slice(-12), extra: extra.length })}`);
  checked.push("one-frame limit");

  // 8. When it does not arrive: not accepted or refused, the draft is back and
  // Enter was not pressed. A dropped connection cannot tell, so the text goes
  // to Restore and the notice says it may have run.
  await fresh("hello");
  await call("setPortResult", "SATURATED");
  await button.click({ modifiers: ["Shift"] });
  await expectFrames("connection not ready", []);
  assert((await state()).composer.draft === "hello", "a send that was not accepted must keep the draft");
  await call("setPortResult", "ACCEPTED");
  await fresh("hello");
  await button.click({ modifiers: ["Shift"] });
  value = await call("refuse", "input_refused");
  assert(value.composer.draft === "hello" && value.composer.status.includes("Your text is back"), `refused: ${JSON.stringify(value.composer)}`);
  await expectFrames("refused", [entered("hello")]);
  for (const [modifiers, mayHaveRun] of [[["Shift"], true], [[], false]]) {
    await fresh("hello");
    await button.click({ modifiers });
    value = await call("closeTransport", "transport_error");
    assert(value.composer.draft === "" && value.composer.restoreShown
      && value.composer.status.includes("Check before inserting again") === mayHaveRun
      && value.composer.status.includes("may already have run") === mayHaveRun,
      `dropped connection, Shift ${mayHaveRun}: ${JSON.stringify(value.composer)}`);
  }
  await page.locator(".attachment-page__composer-restore").click();
  assert((await state()).composer.draft === "hello", "Restore lost the unconfirmed text");
  checked.push("refused and dropped Inserts");

  assert(errors.length === 0, `Insert and Enter errors: ${JSON.stringify(errors)}`);
  await context.close();

  // 9. A tap is a primary press, and never presses Enter.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const phonePage = await phone.newPage();
  await phonePage.goto(origin, { waitUntil: "load" });
  await phonePage.waitForFunction(() => document.body?.dataset.typingPauseReady === "true");
  await phonePage.evaluate(async () => { window.__typing_pause.reset("insert-enter-phone"); await window.__typing_pause.admit(); });
  await phonePage.locator(".persea-unified-composer-toggle").tap();
  await phonePage.locator(".attachment-page__composer-textarea").fill("hello");
  const tapBefore = await phonePage.evaluate(() => window.__typing_pause.snapshot().inputs.length);
  await phonePage.locator(".attachment-page__composer-send").tap();
  await phonePage.waitForTimeout(60);
  const tapped = await phonePage.evaluate((from) => window.__typing_pause.snapshot().inputs.slice(from), tapBefore);
  assert(JSON.stringify(tapped) === JSON.stringify(["hello"]), `tap on Insert: ${JSON.stringify(tapped)}`);
  await phone.close();
  checked.push("touch");

  return checked;
}

main().catch((error) => { console.error(error && error.stack || error); process.exitCode = 1; });
