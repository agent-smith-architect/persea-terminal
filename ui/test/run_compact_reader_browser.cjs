"use strict";

// Compact Reader Split end-to-end browser gate (Chromium + WebKit over TLS).
// Verifies Stage 1 Compact Reader inside Reader Split:
//   1. Compact is off by default (stock Reader Split & main view untouched).
//   2. Toggling Compact ON switches side-by-side -> top orientation, holds ONLY
//      the Reader pane's font at its pre-split size while live xterm auto-fits
//      intact (including bottom approval prompt), and folds completed multi-line
//      context-mode.ctx_execute calls across BOTH history and live rows while
//      preserving dim results, failed calls, and running/unclosed calls.
//   3. Clicking `+N rows` expands a single call inline (without unfolding other
//      calls or losing focus/scroll), and clicking `−N rows` re-folds it.
//   4. Drag-selecting and copying across a collapsed fold copies all hidden
//      source rows verbatim (plain + rich HTML).
//   5. File links below a collapsed fold resolve and highlight at their exact
//      projected visible row while resolving to the original source row; fold
//      chips never interfere with link hit-testing.
//   6. Explicit manual +/- font adjustments work in Compact Reader (and Reset
//      restores the held pre-split font in auto-fit mode).
//   7. Turning Compact OFF restores forced `"left"` -> `"top"` layout back to
//      `"left"`, unless the user explicitly changed orientation while Compact
//      was on.
//   8. Entering alternate screen suspends Compact (hiding folds/chips while
//      preserving preference and expanded fold IDs) and exiting alternate
//      screen automatically restores Compact with expanded folds intact.
//   9. Scrollback eviction during an active selection drag rebases frozen folds
//      without hiding real output or exposing call arguments.
//  10. Toggling Compact OFF immediately disposes projection/chips, restores
//      normal Reader font/sync, and renders exact stock Reader Split.
//  11. Zero extra WebSockets, zero RESIZE_REQUEST/refits, zero console/CSP/page errors.

const assert = require("node:assert/strict");
const path = require("node:path");
const playwright = require(process.env.PERSEA_PLAYWRIGHT_MODULE || "playwright");
const { startFixture } = require("./unified_reopen_fixture.cjs");

const UI = path.resolve(__dirname, "..");
const ENGINE = process.env.PERSEA_COMPACT_ENGINE || "chromium";
const DESKTOP = { width: 1280, height: 820 };
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const GREEN_HEADER = "\x1b[1;32m\u2022\x1b[0m \x1b[1mCalled\x1b[0m";
const RED_HEADER = "\x1b[1;31m\u2022\x1b[0m \x1b[1mCalled\x1b[0m";

function codexCall(header, chunks) {
  const lines = [header];
  for (let i = 0; i < chunks.length; i += 1) {
    const isLast = i === chunks.length - 1;
    if (i === 0) {
      lines.push(`\x1b[2m  \u2514 \x1b[0m\x1b[38;2;120;180;255mcontext-mode.ctx_execute\x1b[0m(\x1b[2m${chunks[i]}\x1b[0m${isLast ? ")" : ""}`);
    } else {
      lines.push(`        \x1b[2m${chunks[i]}\x1b[0m${isLast ? ")" : ""}`);
    }
  }
  return lines.join("\r\n");
}

function utf8ToLatin1(text) {
  return Buffer.from(text, "utf8").toString("latin1");
}

async function launch() {
  return playwright[ENGINE].launch({
    headless: true,
    ...(ENGINE === "chromium" ? { executablePath: require("./browser_path.cjs")(), args: ["--no-sandbox"] } : {}),
    ...(ENGINE === "webkit" && process.env.WEBKIT_BIN ? { executablePath: process.env.WEBKIT_BIN } : {}),
  });
}

async function eventually(check, timeoutMs = 8_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await delay(40);
    }
  }
}

async function watchPage(page, label) {
  const problems = [];
  page.on("pageerror", error => problems.push(`pageerror: ${error}`));
  page.on("console", message => {
    // xterm logs this about its own redraws when the machine is busy.
    if (!message.text().startsWith("task queue exceeded allotted deadline")) {
      problems.push(`${message.type()}: ${message.text()}`);
    }
  });
  await page.addInitScript(() => {
    window.__csp = [];
    document.addEventListener("securitypolicyviolation", event => {
      window.__csp.push(`${event.violatedDirective} ${event.blockedURI || event.sample || "inline"}`);
    });
  });
  return async () => {
    const csp = await page.evaluate(() => window.__csp);
    assert.deepEqual([...problems, ...csp], [], label + " console, pageerror, and CSP must stay clean");
  };
}

async function openTerminal(page, fixture, api) {
  const inventory = await (await api.get("/api/inventory")).json();
  const session = inventory.realms[0].servers[0].sessions[0];
  const hash = new URLSearchParams({
    handle: session.handles.control,
    mode: "control",
    history: "1000",
    name: session.name,
    draft_scope: fixture.draftScope,
    engine: "unified-dev",
  });
  await page.goto(`${fixture.origin}/terminal?engine=unified-dev#${hash}`);
  await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent?.includes("fixture-live"));
}

async function pointOnReaderRow(page, needle, end = false) {
  const pt = await page.evaluate(({ needle, end }) => {
    const rows = [...document.querySelectorAll(".persea-unified-reader .persea-unified-history__row")];
    const row = rows.find((el) => (el.textContent || "").includes(needle));
    if (!row) return null;
    const text = row.textContent || "";
    const idx = text.indexOf(needle);
    if (idx < 0) return null;
    let rest = idx + (end ? needle.length - 1 : 0);
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (rest < node.data.length) {
        const range = document.createRange();
        range.setStart(node, rest);
        range.setEnd(node, rest + 1);
        const box = range.getBoundingClientRect();
        return {
          x: end ? box.right - 1 : box.left + 1,
          y: box.top + box.height / 2,
          top: box.top,
          bottom: box.bottom,
        };
      }
      rest -= node.data.length;
    }
    return null;
  }, { needle, end });
  assert.ok(pt, `reader row containing ${JSON.stringify(needle)} must be visible`);
  return pt;
}

async function drag(page, from, to) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
}

async function run() {
  const fixture = await startFixture(UI, { tls: true });
  const api = await playwright.request.newContext({ baseURL: fixture.origin, ignoreHTTPSErrors: true });
  const control = async (data) => (await api.post("/__fixture/control", { data })).json();
  const snapshot = async () => (await api.get("/__fixture/control")).json();
  const browser = await launch();

  try {
    await control({
      reset: true,
      geometryA: { columns: 100, rows: 32 },
      // Auto-fit font so opening side-by-side Reader Split shrinks live xterm,
      // letting us verify Compact holds ONLY Reader's font at pre-split size!
      preferences: { font_size: null, terminal_position: "top-left" },
      fileBrowserRealms: "local",
      panePathA: "/srv/demo",
      fileStatEntries: {
        "/srv/demo": "dir",
        "/srv/demo/src/report.py": "file",
      },
    });

    const context = await browser.newContext({ viewport: DESKTOP, ignoreHTTPSErrors: true });
    context.setDefaultTimeout(15_000);
    await context.addInitScript(() => {
      window.__copiedItems = [];
      class FakeClipboardItem {
        constructor(items) { this._items = items; }
      }
      window.ClipboardItem = FakeClipboardItem;
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          write: async (items) => {
            const record = {};
            for (const item of items) {
              for (const [type, blob] of Object.entries(item._items || {})) {
                record[type] = typeof blob === "string" ? blob : await blob.text();
              }
            }
            window.__copiedItems.push(record);
          },
          writeText: async (text) => {
            window.__copiedItems.push({ "text/plain": text });
          },
        },
      });
    });

    const page = await context.newPage();
    const checkDesktop = await watchPage(page, "desktop");
    const openedFileRequests = [];
    const sampleFileBody = Array.from({ length: 60 }, (_, i) => `line_${i + 1} = ${i + 1}`).join("\n");
    await page.route("**/api/files/stat*", async (route) => {
      const reqUrl = new URL(route.request().url());
      const reqPath = reqUrl.searchParams.get("path") || "";
      if (reqPath === "/srv/demo/src/report.py") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            root_label: "demo",
            root_path: "/srv/demo",
            path: "/srv/demo/src/report.py",
            rel_path: "src/report.py",
            name: "report.py",
            kind: "file",
            size: Buffer.byteLength(sampleFileBody, "utf8"),
            sniffed_mime: "text/plain; charset=utf-8",
            is_binary: false,
          }),
        });
        return;
      }
      await route.continue();
    });
    await page.route("**/api/files/raw*", async (route) => {
      const reqUrl = new URL(route.request().url());
      openedFileRequests.push(reqUrl.searchParams.get("path") || "");
      await route.fulfill({
        status: 200,
        contentType: "text/plain; charset=utf-8",
        body: sampleFileBody,
      });
    });
    await page.route("**/api/files/detect*", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ syntax_language: "python" }),
      });
    });
    await openTerminal(page, fixture, api);

    // Wait for auto-fit font to settle before writing transcript & opening Reader Split.
    await eventually(async () => {
      const fs = await page.evaluate(() => Number.parseFloat(getComputedStyle(document.querySelector(".xterm-rows")).fontSize));
      assert.ok(fs >= 11, `expected settled pre-split auto-fit font >= 11px, got ${fs}`);
    });

    // Build synthetic Codex transcript spanning BOTH history scrollback AND live viewport.
    const historyCall1 = codexCall(GREEN_HEADER, [
      '{"language":"python","code":"HIDDEN_CALL1_LINE_A = 1\\n',
      'HIDDEN_CALL1_LINE_B = 2\\n',
      'HIDDEN_CALL1_LINE_C = 3\\n',
      'HIDDEN_CALL1_LINE_D = 4\\n',
      'HIDDEN_CALL1_LINE_E = 5\\n',
      'print(15)"}',
    ]);
    const historyResult1 = [
      "\x1b[2m    \u2514 15\x1b[0m",
      "\x1b[2m        RESULT_CALL1_INDENTED\x1b[0m",
      "See report: /srv/demo/src/report.py:42",
    ].join("\r\n");

    const failedRedCall = codexCall(RED_HEADER, [
      '{"language":"python","code":"FAILED_CALL_VISIBLE_LINE_1\\n',
      'FAILED_CALL_VISIBLE_LINE_2"}',
    ]);
    const failedResult = "\x1b[2m    \u2514 Error: syntax failure\x1b[0m";

    const spacerLines = Array.from({ length: 24 }, (_, i) => `SPACER_ROW_${String(i).padStart(2, "0")}`).join("\r\n");

    const liveCall2 = codexCall(GREEN_HEADER, [
      '{"language":"shell","code":"echo HIDDEN_CALL2_LINE_A\\n',
      'echo HIDDEN_CALL2_LINE_B\\n',
      'echo HIDDEN_CALL2_LINE_C\\n',
      'echo done"}',
    ]);
    const liveResult2 = [
      "\x1b[2m    \u2514 RESULT_CALL2_OK\x1b[0m",
      "Live link: /srv/demo/src/report.py:99",
    ].join("\r\n");

    const streamingUnclosedCall = [
      GREEN_HEADER,
      '\x1b[2m  \u2514 \x1b[0mcontext-mode.ctx_execute(\x1b[2m{"language":"python","code":"RUNNING_UNCLOSED_A\\n',
      '        RUNNING_UNCLOSED_B',
    ].join("\r\n");

    const transcript = [
      "INTRO_TOP_ANCHOR",
      historyCall1,
      historyResult1,
      failedRedCall,
      failedResult,
      spacerLines,
      liveCall2,
      liveResult2,
      streamingUnclosedCall,
      "APPROVAL_PROMPT_CONFIRM [y/N]",
    ].join("\r\n");

    await control({ writeLive: utf8ToLatin1(`\x1b[2J\x1b[H${transcript}`) });
    await page.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent || "").includes("APPROVAL_PROMPT_CONFIRM"));
    await delay(120);

    const preSplitFontPx = await page.evaluate(() => Number.parseFloat(getComputedStyle(document.querySelector(".xterm-rows")).fontSize));
    const snapBefore = await snapshot();

    // 1. Open Reader Split via Quick Actions -> Compact MUST be ON by default when foldable calls exist!
    await page.locator(".persea-unified-quick-actions").click();
    await page.locator(".persea-unified-sheet__tile", { hasText: "Reader split" }).click();
    await page.locator(".persea-unified-reader").waitFor({ state: "visible" });

    // Scroll Reader to top and verify Compact folded call #1 immediately on open.
    await page.evaluate(() => {
      const scroller = document.querySelector(".persea-unified-reader__scroll");
      scroller.scrollTop = 0;
    });
    await eventually(async () => {
      const state = await page.evaluate(() => {
        const reader = document.querySelector(".persea-unified-reader");
        const stage = document.querySelector(".persea-unified-stage");
        const compactBtn = document.querySelector(".persea-unified-reader__compact");
        return {
          orient: stage?.dataset.readerSplit,
          compactPressed: compactBtn?.getAttribute("aria-pressed"),
          compactAttr: reader?.dataset.compact,
          chipCount: document.querySelectorAll(".persea-unified-reader__fold-chip").length,
          readerText: reader?.textContent || "",
        };
      });
      assert.equal(state.orient, "top", "default-ON Compact with foldable calls must open in top orientation");
      assert.equal(state.compactPressed, "true", "Compact must be ON by default");
      assert.equal(state.compactAttr, "true", "data-compact must be true by default");
      assert.ok(state.chipCount > 0, "fold chips must appear immediately when Compact defaults ON");
      assert.ok(!state.readerText.includes("HIDDEN_CALL1_LINE_B"), "call #1 hidden rows must fold by default");
    });

    // Toggle Compact OFF -> restores side-by-side orientation and raw call #1 lines!
    await page.locator(".persea-unified-reader__compact").click();
    await eventually(async () => {
      const state = await page.evaluate(() => {
        const reader = document.querySelector(".persea-unified-reader");
        const stage = document.querySelector(".persea-unified-stage");
        const compactBtn = document.querySelector(".persea-unified-reader__compact");
        const liveFont = Number.parseFloat(getComputedStyle(document.querySelector(".xterm-rows")).fontSize);
        return {
          orient: stage?.dataset.readerSplit,
          compactPressed: compactBtn?.getAttribute("aria-pressed"),
          compactAttr: reader?.dataset.compact,
          chipCount: document.querySelectorAll(".persea-unified-reader__fold-chip").length,
          liveFont,
        };
      });
      assert.equal(state.orient, "left", "toggling Compact OFF restores desktop side-by-side split");
      assert.equal(state.compactPressed, "false", "Compact must be OFF after toggling off");
      assert.equal(state.compactAttr, undefined, "data-compact must be absent when OFF");
      assert.equal(state.chipCount, 0, "zero fold chips when Compact is OFF");
      assert.ok(state.liveFont < preSplitFontPx - 0.5, `expected side-by-side live auto-fit (${state.liveFont}) < pre-split (${preSplitFontPx})`);
    });

    // Scroll Reader to top and verify raw call #1 lines ARE visible when Compact is OFF.
    await page.evaluate(() => {
      const scroller = document.querySelector(".persea-unified-reader__scroll");
      scroller.scrollTop = 0;
    });
    await page.waitForFunction(() => (document.querySelector(".persea-unified-reader")?.textContent || "").includes("HIDDEN_CALL1_LINE_B"));

    // 2. Toggle Compact back ON!
    await page.locator(".persea-unified-reader__compact").click();

    await eventually(async () => {
      const info = await page.evaluate(() => {
        const stage = document.querySelector(".persea-unified-stage");
        const reader = document.querySelector(".persea-unified-reader");
        const compactBtn = document.querySelector(".persea-unified-reader__compact");
        const readerHistory = document.querySelector(".persea-unified-reader .persea-unified-history");
        const readerFont = readerHistory ? Number.parseFloat(getComputedStyle(readerHistory).fontSize) : 0;
        const liveFont = Number.parseFloat(getComputedStyle(document.querySelector(".xterm-rows")).fontSize);
        const liveText = document.querySelector(".xterm-rows")?.textContent || "";
        const readerText = reader?.textContent || "";
        const chips = [...document.querySelectorAll(".persea-unified-reader__fold-chip")].map((el) => ({
          text: el.textContent,
          state: el.dataset.foldState,
          expanded: el.getAttribute("aria-expanded"),
          rect: el.getBoundingClientRect().toJSON(),
        }));
        return {
          orient: stage?.dataset.readerSplit,
          compactPressed: compactBtn?.getAttribute("aria-pressed"),
          compactAttr: reader?.dataset.compact,
          readerFont,
          liveFont,
          liveText,
          readerText,
          chips,
        };
      });
      assert.equal(info.orient, "top", "Compact ON must switch side-by-side Reader Split to top orientation");
      assert.equal(info.compactPressed, "true", "Compact button aria-pressed must be true");
      assert.equal(info.compactAttr, "true", "panel data-compact must be true");
      assert.ok(
        Math.abs(info.readerFont - preSplitFontPx) <= 0.2,
        `Reader font (${info.readerFont}) must hold at pre-split size (${preSplitFontPx})`,
      );
      assert.ok(info.liveText.includes("APPROVAL_PROMPT_CONFIRM"), "bottom approval prompt must remain visible in live pane");
      assert.ok(!info.readerText.includes("HIDDEN_CALL1_LINE_B"), "call #1 hidden rows must fold away");
      assert.ok(info.readerText.includes("RESULT_CALL1_INDENTED"), "dim 8-space indented result must stay visible");
      assert.ok(info.readerText.includes("FAILED_CALL_VISIBLE_LINE_2"), "failed red-bullet call must stay unfolded");
      assert.ok(info.chips.some((c) => c.text === "+5 rows" && c.state === "collapsed" && c.expanded === "false"), `expected +5 rows chip, got ${JSON.stringify(info.chips)}`);
    });

    // Verify the `+5 rows` chip sits to the right of the invocation text (zero text occlusion!).
    const chipOverlap = await page.evaluate(() => {
      const chip = [...document.querySelectorAll(".persea-unified-reader__fold-chip")]
        .find((el) => el.textContent === "+5 rows");
      const invRow = [...document.querySelectorAll(".persea-unified-reader .persea-unified-history__row")]
        .find((el) => (el.textContent || "").includes("HIDDEN_CALL1_LINE_A"));
      if (!chip || !invRow) return null;
      const chipRect = chip.getBoundingClientRect();
      const range = document.createRange();
      const text = invRow.textContent || "";
      const trimmedLen = text.replace(/\s+$/, "").length;
      let rest = Math.max(0, trimmedLen - 1);
      const walker = document.createTreeWalker(invRow, NodeFilter.SHOW_TEXT);
      let lastCharRight = 0;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (rest < node.data.length) {
          range.setStart(node, rest);
          range.setEnd(node, rest + 1);
          lastCharRight = range.getBoundingClientRect().right;
          break;
        }
        rest -= node.data.length;
      }
      return { chipLeft: chipRect.left, lastCharRight, docked: chip.dataset.docked || "" };
    });
    assert.ok(chipOverlap, "chip and invocation row must be measurable");
    assert.ok(
      chipOverlap.chipLeft >= chipOverlap.lastCharRight - 1,
      `+5 rows chip must not occlude invocation text (${JSON.stringify(chipOverlap)})`,
    );

    // Verify live xterm pane stayed horizontally unclipped (auto-fit intact!).
    const liveOverflowX = await page.evaluate(() => {
      const vp = document.querySelector(".persea-unified-scroll");
      return vp.scrollWidth - vp.clientWidth;
    });
    assert.ok(liveOverflowX <= 2, `live xterm must not clip horizontally (overflow=${liveOverflowX})`);

    // 3. Scroll Reader to bottom/live -> verify call #2 (live buffer) ALSO folds,
    //    while running/unclosed call and approval prompt stay raw!
    await page.locator(".persea-unified-reader__live").click();
    await eventually(async () => {
      const info = await page.evaluate(() => {
        const reader = document.querySelector(".persea-unified-reader");
        const text = reader?.textContent || "";
        const chips = [...document.querySelectorAll(".persea-unified-reader__fold-chip")].map((el) => el.textContent);
        return { text, chips };
      });
      assert.ok(info.chips.includes("+3 rows"), `live call #2 must show +3 rows chip, got ${JSON.stringify(info.chips)}`);
      assert.ok(!info.text.includes("HIDDEN_CALL2_LINE_B"), "live call #2 hidden arg lines must fold");
      assert.ok(info.text.includes("RESULT_CALL2_OK"), "live call #2 result must stay visible");
      assert.ok(info.text.includes("RUNNING_UNCLOSED_B"), "streaming unclosed call must stay unfolded");
      assert.ok(info.text.includes("APPROVAL_PROMPT_CONFIRM"), "approval prompt must stay visible in reader");
    });

    // 4. Scroll back to call #1 -> click `+5 rows` to expand ONLY call #1 inline, then click `−5 rows` to collapse!
    await page.evaluate(() => {
      const scroller = document.querySelector(".persea-unified-reader__scroll");
      scroller.scrollTop = 0;
    });
    const chip1 = page.locator(".persea-unified-reader__fold-chip", { hasText: "+5 rows" });
    await chip1.waitFor({ state: "visible" });
    await chip1.click();

    await eventually(async () => {
      const text = await page.locator(".persea-unified-reader").textContent();
      assert.ok(text.includes("HIDDEN_CALL1_LINE_B") && text.includes("HIDDEN_CALL1_LINE_E"), "clicking +5 rows must expand call #1 inline");
      const btnText = await page.locator(".persea-unified-reader__fold-chip").first().textContent();
      assert.equal(btnText, "\u22125 rows", "expanded chip shows collapse label");
    });

    // Verify call #2 at bottom is STILL collapsed (only call #1 expanded!).
    await page.locator(".persea-unified-reader__live").click();
    await eventually(async () => {
      const chips = await page.locator(".persea-unified-reader__fold-chip").allTextContents();
      assert.ok(chips.includes("+3 rows"), `call #2 must stay collapsed while call #1 is expanded: ${JSON.stringify(chips)}`);
    });

    // Re-fold call #1!
    await page.evaluate(() => {
      const scroller = document.querySelector(".persea-unified-reader__scroll");
      scroller.scrollTop = 0;
    });
    const collapse1 = page.locator(".persea-unified-reader__fold-chip", { hasText: "\u22125 rows" });
    await collapse1.waitFor({ state: "visible" });
    await collapse1.click();
    await eventually(async () => {
      const text = await page.locator(".persea-unified-reader").textContent();
      assert.ok(!text.includes("HIDDEN_CALL1_LINE_B"), "clicking collapse chip must re-fold call #1");
    });

    // 5. Selection & Copy across collapsed call #1 MUST include all 5 hidden source rows verbatim!
    const fromPt = await pointOnReaderRow(page, "INTRO_TOP_ANCHOR", false);
    const toPt = await pointOnReaderRow(page, "RESULT_CALL1_INDENTED", true);
    await drag(page, fromPt, toPt);
    await eventually(async () => {
      const disabled = await page.locator(".persea-unified-reader__copy").isDisabled();
      assert.equal(disabled, false, "dragging across folded call must enable Copy");
    });
    await page.evaluate(() => { window.__copiedItems.length = 0; });
    await page.locator(".persea-unified-reader__copy").click();
    await eventually(async () => {
      const count = await page.evaluate(() => window.__copiedItems.length);
      assert.ok(count > 0, "Copy must populate clipboard");
    });
    const copied = await page.evaluate(() => window.__copiedItems.at(-1));
    const plain = copied["text/plain"] || "";
    const html = copied["text/html"] || "";
    for (const marker of [
      "INTRO_TOP_ANCHOR",
      "HIDDEN_CALL1_LINE_A",
      "HIDDEN_CALL1_LINE_B",
      "HIDDEN_CALL1_LINE_C",
      "HIDDEN_CALL1_LINE_D",
      "HIDDEN_CALL1_LINE_E",
      "RESULT_CALL1_INDENTED",
    ]) {
      assert.ok(plain.includes(marker), `copied plain text across fold must contain ${marker}; got:\n${plain}`);
      assert.ok(html.includes(marker), `copied rich HTML across fold must contain ${marker}`);
    }
    // Clear selection via Escape (leaves Reader open)
    await page.locator(".persea-unified-reader__scroll").focus();
    await page.keyboard.press("Escape");
    await eventually(async () => {
      assert.equal(await page.locator(".persea-unified-reader__copy").isDisabled(), true, "Escape clears selection");
    });

    // 6. File link BELOW folded call #1 resolves to original source row & highlights at projected row!
    const linkPt = await pointOnReaderRow(page, "/srv/demo/src/report.py:42", false);
    await page.mouse.move(linkPt.x + 8, linkPt.y);
    await page.keyboard.down("Control");
    try {
      await eventually(async () => {
        const linkState = await page.evaluate(() => {
          const status = document.querySelector(".persea-unified-link-status");
          const bar = document.querySelector(".persea-unified-reader .persea-unified-history__link-bar");
          return {
            visible: status ? !status.hidden : false,
            kind: status?.dataset.linkKind || "",
            target: status?.dataset.linkTarget || "",
            barRect: bar ? bar.getBoundingClientRect().toJSON() : null,
          };
        });
        assert.equal(linkState.visible, true, "Ctrl-hover over file link below fold must show link readout");
        assert.equal(linkState.kind, "file", "file link kind must be file");
        assert.equal(
          linkState.target,
          "/srv/demo/src/report.py:42",
          `expected /srv/demo/src/report.py:42 link target, got ${JSON.stringify(linkState)}`,
        );
        assert.ok(linkState.barRect, "link highlight bar must render in Reader Split");
        assert.ok(
          Math.abs((linkState.barRect.top + linkState.barRect.bottom) / 2 - linkPt.y) <= 4,
          `link bar Y (${linkState.barRect.top}..${linkState.barRect.bottom}) must align with projected row Y (${linkPt.y})`,
        );
      });

      // Moving over the `+5 rows` chip while holding Control must NOT trigger any link hit!
      const chipBox = await page.locator(".persea-unified-reader__fold-chip", { hasText: "+5 rows" }).boundingBox();
      assert.ok(chipBox, "+5 rows chip bounding box must exist");
      await page.mouse.move(chipBox.x + chipBox.width / 2, chipBox.y + chipBox.height / 2);
      await eventually(async () => {
        const hidden = await page.evaluate(() => document.querySelector(".persea-unified-link-status")?.hidden === true);
        assert.equal(hidden, true, "hovering fold chip must clear link hover and never interfere with chip");
      });

      // Also verify Ctrl+Click on the file link below the fold opens the exact original source file in the file drawer!
      await page.mouse.move(linkPt.x + 8, linkPt.y);
      await page.mouse.click(linkPt.x + 8, linkPt.y);
      await eventually(() => {
        assert.ok(
          openedFileRequests.includes("/srv/demo/src/report.py"),
          `Ctrl+Click file link below fold must fetch /srv/demo/src/report.py, got ${JSON.stringify(openedFileRequests)}`,
        );
      });
    } finally {
      await page.keyboard.up("Control");
    }
    // Close the file drawer so subsequent assertions inspect full-width Reader Split cleanly.
    const closeDrawer = page.locator(".persea-file-drawer__close");
    await closeDrawer.waitFor({ state: "visible" });
    await closeDrawer.click();
    await closeDrawer.waitFor({ state: "hidden" });

    // 6b. Manual +/- font adjustments work in Compact Reader instead of staying stuck at pre-split snapshot,
    //     and Reset restores the held pre-split font in auto-fit mode!
    await page.locator(".persea-unified-view-disclosure").click();
    await page.locator(".persea-unified-view-popover__zoom-in").waitFor({ state: "visible" });
    await page.locator(".persea-unified-view-popover__zoom-in").click();
    let firstManualPx = 0;
    await eventually(async () => {
      const fonts = await page.evaluate(() => {
        const readerHistory = document.querySelector(".persea-unified-reader .persea-unified-history");
        return {
          readerFont: readerHistory ? Number.parseFloat(getComputedStyle(readerHistory).fontSize) : 0,
          liveFont: Number.parseFloat(getComputedStyle(document.querySelector(".xterm-rows")).fontSize),
        };
      });
      assert.ok(
        Math.abs(fonts.readerFont - fonts.liveFont) <= 0.2,
        `manual Zoom in must update Compact Reader font (${fonts.readerFont}) to live explicit font (${fonts.liveFont})`,
      );
      firstManualPx = fonts.readerFont;
    });
    await page.locator(".persea-unified-view-popover__zoom-in").click();
    await eventually(async () => {
      const readerFont = await page.evaluate(() => Number.parseFloat(getComputedStyle(document.querySelector(".persea-unified-reader .persea-unified-history")).fontSize));
      assert.ok(
        Math.abs(readerFont - (firstManualPx + 1)) <= 0.2,
        `second Zoom in must step Compact Reader font from ${firstManualPx} to ${firstManualPx + 1}, got ${readerFont}`,
      );
    });
    await page.locator(".persea-unified-view-popover__zoom-out").click();
    await eventually(async () => {
      const readerFont = await page.evaluate(() => Number.parseFloat(getComputedStyle(document.querySelector(".persea-unified-reader .persea-unified-history")).fontSize));
      assert.ok(
        Math.abs(readerFont - firstManualPx) <= 0.2,
        `Zoom out must step Compact Reader font back to ${firstManualPx}, got ${readerFont}`,
      );
    });
    await page.locator(".persea-unified-view-popover__font-reset").click();
    await eventually(async () => {
      const readerFont = await page.evaluate(() => Number.parseFloat(getComputedStyle(document.querySelector(".persea-unified-reader .persea-unified-history")).fontSize));
      assert.ok(
        Math.abs(readerFont - preSplitFontPx) <= 0.2,
        `Reset to auto-fit must restore Compact Reader held pre-split font (${preSplitFontPx}), got ${readerFont}`,
      );
    });
    await page.locator(".persea-unified-view-disclosure").click();

    // 6c. Turning Compact OFF restores forced "left" -> "top" layout back to "left"!
    assert.equal(
      await page.locator(".persea-unified-stage").getAttribute("data-reader-split"),
      "top",
      "Compact ON is still in auto-forced top layout before toggling off",
    );
    await page.locator(".persea-unified-reader__compact").click();
    await eventually(async () => {
      const orient = await page.locator(".persea-unified-stage").getAttribute("data-reader-split");
      assert.equal(orient, "left", "toggling Compact OFF must restore pre-Compact left layout");
    });
    // Turn Compact ON again (forces "left" -> "top" again).
    await page.locator(".persea-unified-reader__compact").click();
    await eventually(async () => {
      const orient = await page.locator(".persea-unified-stage").getAttribute("data-reader-split");
      assert.equal(orient, "top", "toggling Compact ON from left switches back to top");
    });
    await page.locator(".persea-unified-reader__fold-chip").first().waitFor({ state: "visible" });

    // 7. Entering alternate screen SUSPENDS Compact (preserving preference and expanded fold IDs)
    //    and exiting alternate screen automatically RESTORES Compact with expanded folds intact!
    await page.evaluate(() => {
      const scroller = document.querySelector(".persea-unified-reader__scroll");
      scroller.scrollTop = 0;
    });
    const expandBeforeAlt = page.locator(".persea-unified-reader__fold-chip", { hasText: "+5 rows" });
    await expandBeforeAlt.waitFor({ state: "visible" });
    await expandBeforeAlt.click();
    await eventually(async () => {
      const text = await page.locator(".persea-unified-reader").textContent();
      assert.ok(text.includes("HIDDEN_CALL1_LINE_B"), "call #1 expanded before entering alt-screen");
    });

    await control({ writeLive: utf8ToLatin1("\x1b[?1049hALT_SCREEN_ACTIVE_99") });
    await eventually(async () => {
      const altState = await page.evaluate(() => {
        const reader = document.querySelector(".persea-unified-reader");
        const compactBtn = document.querySelector(".persea-unified-reader__compact");
        return {
          alt: reader?.dataset.altScreen,
          compactAttr: reader?.dataset.compact,
          pressed: compactBtn?.getAttribute("aria-pressed"),
          disabled: compactBtn?.disabled,
          chips: document.querySelectorAll(".persea-unified-reader__fold-chip").length,
          sourceRowAttrs: document.querySelectorAll(".persea-unified-reader .persea-unified-history__row[data-source-row]").length,
        };
      });
      assert.equal(altState.alt, "true", "alt-screen detected");
      assert.equal(altState.compactAttr, "suspended", "alt-screen must suspend Compact rather than clearing it");
      assert.equal(altState.pressed, "true", "Compact aria-pressed must stay true while suspended in alt-screen");
      assert.equal(altState.disabled, true, "Compact button must disable on alt-screen");
      assert.equal(altState.chips, 0, "alt-screen must hide all fold chips");
      assert.equal(altState.sourceRowAttrs, 0, "alt-screen must bypass fold projection");
    });

    // Exit alternate screen -> Compact automatically restores with call #1 STILL expanded and call #2 STILL collapsed!
    await control({ writeLive: utf8ToLatin1("\x1b[?1049l") });
    await eventually(async () => {
      const restoredAlt = await page.evaluate(() => {
        const reader = document.querySelector(".persea-unified-reader");
        const compactBtn = document.querySelector(".persea-unified-reader__compact");
        const chips = [...document.querySelectorAll(".persea-unified-reader__fold-chip")].map((el) => el.textContent);
        return {
          alt: reader?.dataset.altScreen,
          compactAttr: reader?.dataset.compact,
          pressed: compactBtn?.getAttribute("aria-pressed"),
          disabled: compactBtn?.disabled,
          chips,
          text: reader?.textContent || "",
        };
      });
      assert.equal(restoredAlt.alt, "false", "exited alt-screen");
      assert.equal(restoredAlt.compactAttr, "true", "exiting alt-screen automatically restores Compact");
      assert.equal(restoredAlt.pressed, "true", "Compact aria-pressed remains true after alt-screen exit");
      assert.equal(restoredAlt.disabled, false, "exiting alt-screen re-enables Compact button");
      assert.ok(restoredAlt.chips.includes("\u22125 rows"), `call #1 must remain expanded across alt-screen, got ${JSON.stringify(restoredAlt.chips)}`);
      assert.ok(restoredAlt.text.includes("HIDDEN_CALL1_LINE_B"), "call #1 expanded body preserved across alt-screen");
    });
    // Verify call #2 at bottom is still collapsed after alt-screen restore.
    await page.locator(".persea-unified-reader__live").click();
    await eventually(async () => {
      const info = await page.evaluate(() => ({
        chips: [...document.querySelectorAll(".persea-unified-reader__fold-chip")].map((el) => el.textContent),
        text: document.querySelector(".persea-unified-reader")?.textContent || "",
      }));
      assert.ok(info.chips.includes("+3 rows"), `call #2 must remain collapsed after alt-screen restore, got ${JSON.stringify(info.chips)}`);
      assert.ok(!info.text.includes("HIDDEN_CALL2_LINE_B"), "call #2 hidden lines remain folded after alt-screen restore");
    });

    // 8. User explicit orientation toggle while Compact ON is respected and prevents auto-restore on toggle OFF!
    await page.locator(".persea-unified-reader__orient").click();
    assert.equal(
      await page.locator(".persea-unified-stage").getAttribute("data-reader-split"),
      "left",
      "explicit user Side click while Compact ON must switch to left",
    );
    await control({ writeLive: utf8ToLatin1("\r\nEXTRA_LIVE_TICK\r\n") });
    await page.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent || "").includes("EXTRA_LIVE_TICK"));
    assert.equal(
      await page.locator(".persea-unified-stage").getAttribute("data-reader-split"),
      "left",
      "subsequent live sync must NOT override explicit user orientation",
    );
    // Explicitly switch back to Top, then toggle Compact OFF -> must stay Top (user explicitly changed layout!).
    await page.locator(".persea-unified-reader__orient").click();
    assert.equal(
      await page.locator(".persea-unified-stage").getAttribute("data-reader-split"),
      "top",
      "explicit user Top click while Compact ON must switch to top",
    );
    await page.locator(".persea-unified-reader__compact").click();

    await eventually(async () => {
      await page.evaluate(() => {
        const scroller = document.querySelector(".persea-unified-reader__scroll");
        scroller.scrollTop = 0;
      });
      const restored = await page.evaluate(() => {
        const stage = document.querySelector(".persea-unified-stage");
        const reader = document.querySelector(".persea-unified-reader");
        const compactBtn = document.querySelector(".persea-unified-reader__compact");
        const readerHistory = document.querySelector(".persea-unified-reader .persea-unified-history");
        const readerFont = readerHistory ? Number.parseFloat(getComputedStyle(readerHistory).fontSize) : 0;
        const liveFont = Number.parseFloat(getComputedStyle(document.querySelector(".xterm-rows")).fontSize);
        const sourceRowAttrs = document.querySelectorAll(".persea-unified-reader .persea-unified-history__row[data-source-row]").length;
        return {
          orient: stage?.dataset.readerSplit,
          pressed: compactBtn?.getAttribute("aria-pressed"),
          compactAttr: reader?.dataset.compact,
          chips: document.querySelectorAll(".persea-unified-reader__fold-chip").length,
          sourceRowAttrs,
          readerFont,
          liveFont,
          text: reader?.textContent || "",
        };
      });
      assert.equal(restored.orient, "top", "Compact OFF must keep explicit user Top layout instead of forcing left");
      assert.equal(restored.pressed, "false", "Compact OFF aria-pressed=false");
      assert.equal(restored.compactAttr, undefined, "Compact OFF clears data-compact");
      assert.equal(restored.chips, 0, "Compact OFF clears all fold chips");
      assert.equal(restored.sourceRowAttrs, 0, "Compact OFF restores stock unprojected row DOM");
      assert.ok(
        Math.abs(restored.readerFont - restored.liveFont) <= 0.2,
        `Compact OFF must restore Reader font (${restored.readerFont}) to live font (${restored.liveFont})`,
      );
      assert.ok(restored.text.includes("HIDDEN_CALL1_LINE_B"), "Compact OFF restores exact raw lines");
    });

    // 9. Scrollback eviction during an active selection drag rebases frozen folds without hiding real output or leaking args!
    await page.locator(".persea-unified-reader__compact").click();
    const fillRows = Array.from({ length: 1005 }, (_, i) => `FILL_RING_${String(i).padStart(4, "0")}`).join("\r\n");
    const dragSurvivorCall = codexCall(GREEN_HEADER, [
      '{"language":"python","code":"DRAG_SURV_HEAD\\n',
      'DRAG_SURV_HIDDEN_1\\n',
      'DRAG_SURV_HIDDEN_2\\n',
      'DRAG_SURV_HIDDEN_3\\n',
      'print(77)"}',
    ]);
    await control({
      writeLive: utf8ToLatin1(`\x1b[0m\r\n${fillRows}\r\nDRAG_ANCHOR_ABOVE\r\n${dragSurvivorCall}\r\n\x1b[2m    \u2514 DRAG_SURV_RESULT_OK\x1b[0m\r\nDRAG_TAIL_BELOW\r\n`),
    });
    await page.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent || "").includes("DRAG_TAIL_BELOW"));
    await page.locator(".persea-unified-reader__live").click();
    await eventually(async () => {
      const info = await page.evaluate(() => {
        const reader = document.querySelector(".persea-unified-reader");
        const compactBtn = document.querySelector(".persea-unified-reader__compact");
        return {
          compactAttr: reader?.dataset.compact,
          pressed: compactBtn?.getAttribute("aria-pressed"),
          chips: [...document.querySelectorAll(".persea-unified-reader__fold-chip")].map((el) => el.textContent),
          text: reader?.textContent || "",
        };
      });
      assert.ok(info.text.includes("DRAG_SURV_RESULT_OK"), `survivor result visible before drag eviction: ${JSON.stringify({ compactAttr: info.compactAttr, pressed: info.pressed, chips: info.chips })}`);
      assert.ok(!info.text.includes("DRAG_SURV_HIDDEN_2"), `survivor call folded before drag eviction: ${JSON.stringify({ compactAttr: info.compactAttr, pressed: info.pressed, chips: info.chips })}`);
    });

    // Start an active selection drag (keep mouse button held down during eviction!).
    const dragStart = await pointOnReaderRow(page, "DRAG_ANCHOR_ABOVE", false);
    const dragMid = await pointOnReaderRow(page, "DRAG_SURV_RESULT_OK", true);
    await page.mouse.move(dragStart.x, dragStart.y);
    await page.mouse.down();
    await page.mouse.move(dragMid.x, dragMid.y, { steps: 4 });
    try {
      // Push 12 new lines to trigger genuine scrollback ring eviction mid-drag!
      const evictBurst = Array.from({ length: 12 }, (_, i) => `EVICT_MID_DRAG_${i}`).join("\r\n");
      await control({ writeLive: utf8ToLatin1(`${evictBurst}\r\n`) });
      await page.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent || "").includes("EVICT_MID_DRAG_11"));
      await delay(120);

      const midDragState = await page.evaluate(() => ({
        text: document.querySelector(".persea-unified-reader")?.textContent || "",
        chips: [...document.querySelectorAll(".persea-unified-reader__fold-chip")].map((el) => el.textContent),
      }));
      assert.ok(
        midDragState.text.includes("DRAG_SURV_RESULT_OK"),
        "scrollback eviction during drag must NEVER hide real output after a fold",
      );
      assert.ok(
        !midDragState.text.includes("DRAG_SURV_HIDDEN_1") && !midDragState.text.includes("DRAG_SURV_HIDDEN_2"),
        "scrollback eviction during drag must NEVER expose collapsed call arguments",
      );
      assert.ok(
        midDragState.chips.includes("+4 rows"),
        `collapsed fold chip must stay aligned across drag eviction, got ${JSON.stringify(midDragState.chips)}`,
      );
    } finally {
      await page.mouse.up();
    }

    // 9b. v0.1.117 regressions:
    // (a) Slow upward scroll (< 1 row, e.g. 8px) must leave Live and NOT snap back!
    await page.locator(".persea-unified-reader__live").click();
    await eventually(async () => {
      const pressed = await page.locator(".persea-unified-reader__live").getAttribute("aria-pressed");
      assert.equal(pressed, "true", "Live must be active before slow upward scroll");
    });
    const slowUpBefore = await page.evaluate(() => document.querySelector(".persea-unified-reader__scroll").scrollTop);
    assert.ok(slowUpBefore > 50, `expected non-trivial scrollTop before slow scroll, got ${slowUpBefore}`);
    for (let step = 0; step < 6; step += 1) {
      await page.evaluate(() => {
        const scroller = document.querySelector(".persea-unified-reader__scroll");
        scroller.scrollTop = Math.max(0, scroller.scrollTop - 8);
      });
      await delay(30);
    }
    const slowUpAfter = await page.evaluate(() => ({
      scrollTop: document.querySelector(".persea-unified-reader__scroll").scrollTop,
      livePressed: document.querySelector(".persea-unified-reader__live")?.getAttribute("aria-pressed"),
    }));
    assert.equal(slowUpAfter.livePressed, "false", "slow 8px upward scrolls must leave Live");
    assert.ok(
      slowUpAfter.scrollTop <= slowUpBefore - 36,
      `slow upward scroll lost distance: before=${slowUpBefore} after=${slowUpAfter.scrollTop}`,
    );

    // (b) Streaming new output while parked scrolled-up in Compact must NOT cancel scroll steps in WebKit!
    const streamScrollStart = slowUpAfter.scrollTop;
    for (let step = 0; step < 8; step += 1) {
      await control({ writeLive: utf8ToLatin1(`STREAM_TICK_${step}\r\n`) });
      await page.evaluate(() => {
        const scroller = document.querySelector(".persea-unified-reader__scroll");
        scroller.scrollTop = Math.max(0, scroller.scrollTop - 24);
      });
      await delay(35);
    }
    const streamScrollEnd = await page.evaluate(() => document.querySelector(".persea-unified-reader__scroll").scrollTop);
    assert.ok(
      streamScrollEnd <= Math.max(0, streamScrollStart - 160),
      `Compact Reader lost upward scroll while streaming: start=${streamScrollStart} end=${streamScrollEnd}`,
    );

    // (c) Finding #8 regression: at 320px narrow width, selecting text (showing Preview)
    //     MUST keep toolbar height and reading-surface top strictly stable (0px shift!)
    //     and keep Close (×) inside the viewport!
    await page.setViewportSize({ width: 320, height: 640 });
    await delay(80);
    await page.locator(".persea-unified-reader__live").click();
    await eventually(async () => {
      const t = await page.evaluate(() => document.querySelector(".persea-unified-reader")?.textContent || "");
      assert.ok(t.includes("STREAM_TICK_7"), "stream tail visible at 320px");
    });
    const beforeNarrowGeom = await page.evaluate(() => ({
      barHeight: document.querySelector(".persea-unified-reader__bar")?.getBoundingClientRect().height ?? 0,
      scrollerTop: document.querySelector(".persea-unified-reader__scroll")?.getBoundingClientRect().top ?? 0,
    }));
    const narrowPt = await pointOnReaderRow(page, "STREAM_TICK_7", false);
    await page.mouse.click(narrowPt.x, narrowPt.y, { clickCount: 3 });
    await eventually(async () => {
      const box = await page.evaluate(() => {
        const closeBtn = document.querySelector(".persea-unified-reader__close");
        const copyBtn = document.querySelector(".persea-unified-reader__copy");
        const previewBtn = document.querySelector(".persea-unified-reader__preview");
        const bar = document.querySelector(".persea-unified-reader__bar");
        const scroller = document.querySelector(".persea-unified-reader__scroll");
        return {
          closeRect: closeBtn?.getBoundingClientRect().toJSON(),
          copyDisabled: copyBtn?.disabled,
          previewHidden: previewBtn?.hidden,
          barHeight: bar?.getBoundingClientRect().height ?? 0,
          scrollerTop: scroller?.getBoundingClientRect().top ?? 0,
        };
      });
      assert.equal(box.copyDisabled, false, "selection must enable Copy at 320px");
      assert.equal(box.previewHidden, false, "selection must show Preview at 320px");
      assert.ok(box.closeRect && box.closeRect.right <= 320.5 && box.closeRect.left >= 0, `Close button clipped at 320px: ${JSON.stringify(box.closeRect)}`);
      assert.ok(Math.abs(box.barHeight - beforeNarrowGeom.barHeight) <= 0.5,
        `320px Reader bar height shifted on selection: before=${beforeNarrowGeom.barHeight} after=${box.barHeight}`);
      assert.ok(Math.abs(box.scrollerTop - beforeNarrowGeom.scrollerTop) <= 0.5,
        `320px Reader reading surface shifted on selection: before=${beforeNarrowGeom.scrollerTop} after=${box.scrollerTop}`);
    });
    await page.setViewportSize({ width: 1280, height: 820 });
    await delay(80);

    // (d) Disabling compactCodexCalls preference makes Reader Split reopen with Compact OFF!
    await page.locator(".persea-unified-reader__close").click();
    await page.locator(".persea-unified-reader").waitFor({ state: "hidden" });
    await page.evaluate(() => {
      localStorage.setItem("persea-terminal.agent-prefs.v1", JSON.stringify({ compactCodexCalls: false }));
    });
    await page.locator(".persea-unified-quick-actions").click();
    await page.locator(".persea-unified-sheet__tile", { hasText: "Reader split" }).click();
    await page.locator(".persea-unified-reader").waitFor({ state: "visible" });
    await eventually(async () => {
      const state = await page.evaluate(() => ({
        compactPressed: document.querySelector(".persea-unified-reader__compact")?.getAttribute("aria-pressed"),
        orient: document.querySelector(".persea-unified-stage")?.dataset.readerSplit,
      }));
      assert.equal(state.compactPressed, "false", "Compact must start OFF when compactCodexCalls=false");
      assert.equal(state.orient, "left", "desktop split stays side-by-side when Compact is OFF");
    });

    // 10. Zero extra WebSockets, zero RESIZE_REQUEST/refits, zero console/page/CSP errors!
    const snapAfter = await snapshot();
    assert.equal(snapAfter.attachments.length, snapBefore.attachments.length, "zero extra WebSocket attachments");
    assert.deepEqual(
      snapAfter.attachments.map((a) => [a.inputs, a.resizeRequests]),
      snapBefore.attachments.map((a) => [a.inputs, a.resizeRequests]),
      "zero terminal inputs or RESIZE_REQUEST emitted",
    );
    await checkDesktop();

    await context.close();

    // 11. Finding #8 & #7 coarse-pointer mobile verification at 320x568 and 390x844:
    //     selecting text causes ZERO vertical shift of the Reader toolbar/reading surface,
    //     and closing Reader on coarse pointer preserves mobile keyboard posture (does not focus xterm textarea).
    //     Playwright Firefox does not support mobile touch context emulation (`isMobile: true`),
    //     so run the mobile loop on Chromium and WebKit while keeping all desktop checks on Firefox.
    if (ENGINE !== "firefox") for (const vp of [{ width: 320, height: 568 }, { width: 390, height: 844 }]) {
      await control({ reset: true, switchSessions: false });
      const mCtx = await browser.newContext({
        viewport: vp,
        isMobile: true,
        hasTouch: true,
        ignoreHTTPSErrors: true,
      });
      mCtx.setDefaultTimeout(15_000);
      const mPage = await mCtx.newPage();
      const checkMobile = await watchPage(mPage, `mobile ${vp.width}x${vp.height}`);
      await openTerminal(mPage, fixture, api);
      await control({ writeLive: "\x1b[2J\x1b[HMOBILE_SELECT_WORD_ALPHA\r\nMOBILE_LINE_TWO\r\nhttps://example.test/a\r\n" });
      await eventually(async () => {
        const t = await mPage.evaluate(() => document.querySelector(".xterm-rows")?.textContent || "");
        assert.ok(t.includes("MOBILE_SELECT_WORD_ALPHA"), "mobile terminal received live output");
      });
      await mPage.locator(".persea-unified-quick-actions").click();
      await mPage.locator(".persea-unified-sheet__tile", { hasText: "Reader split" }).click();
      await mPage.locator(".persea-unified-reader").waitFor({ state: "visible" });
      await mPage.evaluate(() => {
        const scroller = document.querySelector(".persea-unified-reader__scroll");
        if (scroller) scroller.scrollTop = 0;
      });
      await delay(80);
      const beforeMob = await mPage.evaluate(() => ({
        barHeight: document.querySelector(".persea-unified-reader__bar")?.getBoundingClientRect().height ?? 0,
        scrollerTop: document.querySelector(".persea-unified-reader__scroll")?.getBoundingClientRect().top ?? 0,
      }));
      const mobPt = await pointOnReaderRow(mPage, "MOBILE_SELECT_WORD_ALPHA", false);
      assert.ok(mobPt && mobPt.y >= beforeMob.scrollerTop, `${vp.width}px mobile reader must render MOBILE_SELECT_WORD_ALPHA inside scroller: ${JSON.stringify({ mobPt, beforeMob })}`);
      await mPage.mouse.dblclick(mobPt.x + 8, mobPt.y);
      await eventually(async () => {
        const afterMob = await mPage.evaluate(() => ({
          previewHidden: document.querySelector(".persea-unified-reader__preview")?.hidden,
          barHeight: document.querySelector(".persea-unified-reader__bar")?.getBoundingClientRect().height ?? 0,
          scrollerTop: document.querySelector(".persea-unified-reader__scroll")?.getBoundingClientRect().top ?? 0,
          closeRect: document.querySelector(".persea-unified-reader__close")?.getBoundingClientRect().toJSON(),
        }));
        assert.equal(afterMob.previewHidden, false, `${vp.width}px mobile selection must show Preview`);
        assert.ok(Math.abs(afterMob.barHeight - beforeMob.barHeight) <= 0.5,
          `${vp.width}px coarse Reader bar shifted on selection: before=${beforeMob.barHeight} after=${afterMob.barHeight}`);
        assert.ok(Math.abs(afterMob.scrollerTop - beforeMob.scrollerTop) <= 0.5,
          `${vp.width}px coarse Reader surface shifted on selection: before=${beforeMob.scrollerTop} after=${afterMob.scrollerTop}`);
        assert.ok(afterMob.closeRect && afterMob.closeRect.right <= vp.width + 0.5,
          `${vp.width}px coarse Close button clipped: ${JSON.stringify(afterMob.closeRect)}`);
      });
      // A selected link brings Open link. Preview stays, and there is room for both.
      const linkPt = await pointOnReaderRow(mPage, "https://example.test/a", false);
      await mPage.mouse.click(linkPt.x + 8, linkPt.y, { clickCount: 3 });
      await mPage.locator(".persea-unified-reader__open-link").waitFor();
      const withLink = await mPage.evaluate(() => {
        const box = (selector) => document.querySelector(selector).getBoundingClientRect();
        const controls = box(".persea-unified-reader__controls");
        return {
          inView: [".persea-unified-reader__open-link", ".persea-unified-reader__preview"].map((selector) => box(selector).width > 0 && box(selector).left >= controls.left - 0.5 && box(selector).right <= controls.right + 0.5),
          barHeight: box(".persea-unified-reader__bar").height,
          closeRight: box(".persea-unified-reader__close").right,
        };
      });
      assert.deepEqual(withLink.inView, [true, true], `${vp.width}px: Open link and Preview are both in view: ${JSON.stringify(withLink)}`);
      assert.ok(Math.abs(withLink.barHeight - beforeMob.barHeight) <= 0.5 && withLink.closeRight <= vp.width + 0.5, `${vp.width}px: the bar keeps its height and its Close button: ${JSON.stringify(withLink)}`);
      if (process.env.PERSEA_SHOT) await mPage.screenshot({ path: `${process.env.PERSEA_SHOT}-${vp.width}.png` });
      await mPage.locator(".persea-unified-reader__close").click();
      await mPage.locator(".persea-unified-reader").waitFor({ state: "hidden" });
      const mobActiveIsXterm = await mPage.evaluate(() => document.activeElement?.classList?.contains("xterm-helper-textarea") === true);
      assert.equal(mobActiveIsXterm, false, `${vp.width}px coarse Reader close must NOT pop mobile virtual keyboard by focusing xterm textarea`);
      await checkMobile();
      await mCtx.close();
    }

    // 10. Finding #7: Scroll-only updates in Compact Reader reuse cached fold
    //     projection and skip redundant mutable-row DOM churn, while new output
    //     and fold toggles invalidate accurately.
    {
      await control({ reset: true, switchSessions: false });
      const perfCtx = await browser.newContext({ viewport: DESKTOP, ignoreHTTPSErrors: true });
      perfCtx.setDefaultTimeout(15_000);
      const perfPage = await perfCtx.newPage();
      const checkPerf = await watchPage(perfPage, "performance");
      await openTerminal(perfPage, fixture, api);
      const filler = Array.from({ length: 45 }, (_, i) => `PERF_SCROLL_ROW_${String(i).padStart(2, "0")}`).join("\r\n");
      const firstCall = codexCall(GREEN_HEADER, ['{"code":"perf_one_a', 'perf_one_b', 'perf_one_c"}']);
      await control({
        writeLive: utf8ToLatin1(`\x1b[2J\x1b[H${filler}\r\n${firstCall}\r\n\x1b[2m    \u2514 PERF_RESULT_ONE\x1b[0m\r\nPERF_LIVE_TAIL\r\n`),
      });
      await eventually(async () => {
        const text = await perfPage.evaluate(() => document.querySelector(".xterm-rows")?.textContent || "");
        assert.ok(text.includes("PERF_LIVE_TAIL"), "perf case received initial output");
      });
      await perfPage.locator(".persea-unified-quick-actions").click();
      await perfPage.locator(".persea-unified-sheet__tile", { hasText: "Reader split" }).click();
      await perfPage.locator(".persea-unified-reader").waitFor({ state: "visible" });
      if ((await perfPage.locator(".persea-unified-reader__compact").getAttribute("aria-pressed")) !== "true") {
        await perfPage.locator(".persea-unified-reader__compact").click();
      }
      await eventually(async () => {
        await perfPage.evaluate(() => {
          const scroller = document.querySelector(".persea-unified-reader__scroll");
          if (scroller) scroller.scrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        });
        const chipCount = await perfPage.locator(".persea-unified-reader__fold-chip").count();
        assert.equal(chipCount, 1, "expected 1 folded call chip in perf check");
      });
      // Perform 12 small scroll-only perturbations keeping the live rows mounted
      // and confirm zero fold rescans and zero mutable-row re-extractions.
      await delay(80);
      const beforeScroll = await perfPage.evaluate(() => {
        const reader = document.querySelector(".persea-unified-reader");
        return {
          scans: Number(reader?.dataset.foldScans ?? -1),
          mutableExtractions: Number(reader?.dataset.mutableExtractions ?? -1),
        };
      });
      assert.ok(beforeScroll.scans >= 1, `expected initial fold scan count >= 1, got ${JSON.stringify(beforeScroll)}`);
      await perfPage.evaluate(async () => {
        const scroller = document.querySelector(".persea-unified-reader__scroll");
        const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        for (let i = 0; i < 12; i += 1) {
          scroller.scrollTop = Math.max(0, maxTop - (i % 4) * 3);
          scroller.dispatchEvent(new Event("scroll"));
          await new Promise((r) => requestAnimationFrame(r));
        }
      });
      const afterScroll = await perfPage.evaluate(() => {
        const reader = document.querySelector(".persea-unified-reader");
        return {
          scans: Number(reader?.dataset.foldScans ?? -1),
          mutableExtractions: Number(reader?.dataset.mutableExtractions ?? -1),
        };
      });
      assert.equal(afterScroll.scans, beforeScroll.scans,
        `Scroll-only Compact Reader updates rescanned folds (${beforeScroll.scans} -> ${afterScroll.scans})`);
      assert.equal(afterScroll.mutableExtractions, beforeScroll.mutableExtractions,
        `Scroll-only Compact Reader updates re-extracted mutable rows (${beforeScroll.mutableExtractions} -> ${afterScroll.mutableExtractions})`);

      // New parsed output invalidates fold projection & mutable rows cleanly.
      const secondCall = codexCall(GREEN_HEADER, ['{"code":"perf_two_a', 'perf_two_b"}']);
      await control({ writeLive: utf8ToLatin1(`${secondCall}\r\n\x1b[2m    \u2514 PERF_RESULT_TWO\x1b[0m\r\n`) });
      await eventually(async () => {
        await perfPage.evaluate(() => {
          const scroller = document.querySelector(".persea-unified-reader__scroll");
          scroller.scrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        });
        const chipCount = await perfPage.locator(".persea-unified-reader__fold-chip").count();
        assert.equal(chipCount, 2, "new output must invalidate cached fold projection and show 2nd fold chip");
        const text = await perfPage.locator(".persea-unified-reader .persea-unified-history__rows").textContent();
        assert.ok(text && text.includes("PERF_RESULT_TWO"), "trailing output line must finish parsing before toggle assertion");
      });
      const afterOutput = await perfPage.evaluate(() => {
        const reader = document.querySelector(".persea-unified-reader");
        return {
          scans: Number(reader?.dataset.foldScans ?? -1),
          mutableExtractions: Number(reader?.dataset.mutableExtractions ?? -1),
        };
      });
      assert.ok(afterOutput.scans > afterScroll.scans,
        `New terminal output must invalidate fold cache and rescan (${afterScroll.scans} -> ${afterOutput.scans})`);
      assert.ok(afterOutput.mutableExtractions > afterScroll.mutableExtractions,
        `New terminal output must refresh mutable rows (${afterScroll.mutableExtractions} -> ${afterOutput.mutableExtractions})`);
      // Expanding the second fold chip invalidates projection directly without
      // rescanning buffer rows and reveals its hidden row.
      await perfPage.locator(".persea-unified-reader__fold-chip").last().click();
      await eventually(async () => {
        const text = await perfPage.locator(".persea-unified-reader .persea-unified-history__rows").textContent();
        assert.ok(text && text.includes("perf_two_b"), "fold toggle must reveal hidden continuation row");
      });
      const afterToggle = await perfPage.evaluate(() => Number(document.querySelector(".persea-unified-reader")?.dataset.foldScans ?? -1));
      assert.equal(afterToggle, afterOutput.scans, `Fold toggle should reuse cached folds without rescanning (${afterOutput.scans} -> ${afterToggle})`);
      await checkPerf();
      await perfCtx.close();
    }

    console.log(`COMPACT_READER_BROWSER_PASS engine=${ENGINE}`);
  } finally {
    await browser.close();
    await api.dispose();
    await fixture.close();
  }
}

run().catch((error) => {
  console.error(error?.stack || error);
  process.exit(1);
});
