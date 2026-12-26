"use strict";

// Clickable terminal URLs end-to-end browser gate (Chromium + WebKit over TLS).
// Verifies:
//   1. Desktop (Chromium): seam-wrapped literal URL across history/live boundary
//      (hover underline + tooltip + Ctrl-click on both halves), OSC 8 spoofed-label
//      precedence & single-tab activation, null opener + empty referrer + unchanged
//      terminal URL, SGR mouse-reporting preservation (plain click sends mouse bytes,
//      Ctrl-click sends zero bytes), double-click + Shift-drag selection preservation,
//      rewrite-between-down-and-up safety (zero opens), and Escape tooltip dismissal.
//   2. Two-pane Workspace + Reader Split + Frozen Select (Chromium): distinct URLs at
//      the same coordinates across panes, Reader Split resolving normal buffer while
//      live screen is alternate, padding/divider non-activation, Frozen Select
//      resolving the captured snapshot after live output rewrites the row, Escape
//      layering, sibling focus isolation, and zero extra WS/resize/refit mutations.
//   3. Touch flow over TLS (Chromium + WebKit): single-finger tap reveals one action
//      pill inside phone portrait & landscape bounds with zero immediate tab opens,
//      device-local Copy writes exact URL, Open launches one tab with null opener &
//      empty referrer, drag scrolls without pill/tab, long-press enters Select without
//      pill, and zero console/page/CSP errors on every page including opened tabs.
//   4. Claude Code tool output (Chromium + WebKit): quoted path words, `grep -n` rows and
//      rows cut at the wrap column resolve alike live, in scrollback, Reader Split and Select.

const path = require("node:path");
const playwright = require(process.env.PERSEA_PLAYWRIGHT_MODULE || "playwright");
const { startFixture } = require("./unified_reopen_fixture.cjs");
const { startWorkspaceFixture } = require("./workspace_fixture.cjs");

const UI = path.resolve(__dirname, "..");
const ENGINE = process.env.PERSEA_LINKS_ENGINE || "chromium";
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class LinkFailure extends Error {}
function check(condition, message, detail) {
  if (!condition) throw new LinkFailure(`TERMINAL_LINKS ${message}${detail === undefined ? "" : `: ${JSON.stringify(detail)}`}`);
}

async function eventually(block, timeoutMs = 4_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await block();
    } catch (error) {
      if (!(error instanceof LinkFailure) || Date.now() > deadline) throw error;
      await delay(40);
    }
  }
}

const consoleMessages = [];
function watch(page, label) {
  page.on("console", (message) => consoleMessages.push(`${label} ${message.type()}: ${message.text()}`));
  page.on("pageerror", (error) => consoleMessages.push(`${label} pageerror: ${error}`));
  page.on("response", (response) => {
    if (response.status() >= 400) consoleMessages.push(`${label} HTTP ${response.status()} ${response.url()}`);
  });
}
function checkConsole(stage) {
  check(consoleMessages.length === 0, `${stage}: console/CSP was not clean`, consoleMessages.splice(0));
}

async function launch() {
  return playwright[ENGINE].launch({
    headless: true,
    ...(ENGINE === "chromium" ? { executablePath: require("./browser_path.cjs")(), args: ["--no-sandbox"] } : {}),
  });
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
  await page.goto("about:blank");
  await page.goto(`${fixture.origin}/terminal?engine=unified-dev#${hash}`);
  await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent?.includes("fixture-live"));
}

async function measureTerminalGrid(page, cols, rows) {
  return page.evaluate(({ cols, rows }) => {
    const scroller = document.querySelector(".persea-unified-scroll");
    const screen = document.querySelector(".xterm-screen");
    const history = document.querySelector(".persea-unified-history");
    const screenRect = screen.getBoundingClientRect();
    const scrollerRect = scroller.getBoundingClientRect();
    const cellW = screenRect.width / cols;
    const cellH = screenRect.height / rows;
    const historyRows = [...document.querySelectorAll(".persea-unified-history__row")].map((el) => {
      const r = el.getBoundingClientRect();
      return { row: Number(el.dataset.row), text: el.textContent || "", top: r.top, height: r.height, left: r.left };
    });
    const liveRows = [...document.querySelectorAll(".xterm-rows > div")].map((el, idx) => {
      const r = el.getBoundingClientRect();
      return { idx, text: el.textContent || "", top: r.top, height: r.height };
    });
    return {
      screen: { left: screenRect.left, top: screenRect.top, width: screenRect.width, height: screenRect.height },
      scroller: { left: scrollerRect.left, top: scrollerRect.top, width: scrollerRect.width, height: scrollerRect.height, scrollTop: scroller.scrollTop },
      historyHidden: history ? history.hidden : true,
      cellW,
      cellH,
      historyRows,
      liveRows,
    };
  }, { cols, rows });
}

async function verifyOpenedTab(popup, expectedUrl, terminalPage, originalTerminalUrl, label) {
  watch(popup, `${label} popup`);
  await popup.waitForLoadState("domcontentloaded");
  const info = await popup.evaluate(() => ({
    href: window.location.href,
    openerIsNull: window.opener === null,
    referrer: document.referrer,
    title: document.title,
  }));
  check(info.href === expectedUrl, `${label}: opened wrong url`, { expectedUrl, info });
  check(info.openerIsNull, `${label}: window.opener must be null`, info);
  check(info.referrer === "", `${label}: document.referrer must be empty`, info);
  check(terminalPage.url() === originalTerminalUrl, `${label}: terminal tab navigated away`, {
    before: originalTerminalUrl,
    after: terminalPage.url(),
  });
  await popup.close();
}

async function desktopSingleTerminalCase(browser, fixture, api, control, snapshot) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: true });
  const page = await context.newPage();
  watch(page, "desktop");
  try {
    const cols = 64;
    const rows = 10;
    await control({ reset: true, geometryA: { columns: cols, rows }, preferences: { font_size: 14, terminal_position: "top-left" } });
    await openTerminal(page, fixture, api);
    const originalUrl = page.url();

    const seamTarget = `${fixture.origin}/__fixture/link-target?case=seam-very-long-path-segment-0123456789abcdef`;
    const oscTarget = `${fixture.origin}/__fixture/link-target?case=osc-real`;
    const oscFakeVisible = `${fixture.origin}/__fixture/link-target?case=spoofed-visible`;
    const rewriteBefore = `${fixture.origin}/__fixture/link-target?case=before`;
    const rewriteAfter = `${fixture.origin}/__fixture/link-target?case=after`;

    // cols=64, rows=10: seamTarget (~95 chars) occupies 2 physical rows.
    // Following it with 9 single-row lines places seamTarget's first row at baseY-1
    // (history backdrop) and its second row at baseY (live row 0).
    const filler = Array.from({ length: 12 }, (_, i) => `pad-${String(i).padStart(2, "0")}`).join("\r\n");
    const oscLine = `\u001b]8;;${oscTarget}\u0007${oscFakeVisible}\u001b]8;;\u0007`;
    const tail = [
      "after-1",
      "after-2",
      "after-3",
      "after-4",
      "after-5",
      oscLine,
      rewriteBefore,
      "wordalpha wordbeta",
    ].join("\r\n");
    await control({ writeLive: `\r\n${filler}\r\n${seamTarget}\r\n${tail}` });
    await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent?.includes("wordbeta"));

    // Scroll slightly up so both halves of the seam URL (history row & live row 0) are visible simultaneously.
    await page.evaluate(() => {
      const s = document.querySelector(".persea-unified-scroll");
      s.scrollTop = Math.max(0, s.scrollTop - 40);
    });
    await delay(120);

    const grid = await measureTerminalGrid(page, cols, rows);
    const seamTop = grid.historyRows.find((r) => r.text.includes("link-target?case=seam") || r.text.startsWith("https://127.0.0.1"));
    const seamBottomIdx = grid.liveRows.findIndex((r) => r.text.includes("0123456789abcdef"));
    check(seamTop && seamBottomIdx >= 0, "seam URL did not straddle history/live boundary", {
      historyTail: grid.historyRows.slice(-4),
      liveHead: grid.liveRows.slice(0, 4),
    });

    const topPoint = { x: grid.screen.left + grid.cellW * 10, y: seamTop.top + seamTop.height / 2 };
    const bottomPoint = { x: grid.screen.left + grid.cellW * 6, y: grid.liveRows[seamBottomIdx].top + grid.liveRows[seamBottomIdx].height / 2 };

    // Plain hover without modifier shows ZERO popup/tooltip, zero underline bars,
    // and leaves Escape completely unobstructed for terminal apps (e.g. Vim).
    await page.mouse.move(topPoint.x, topPoint.y);
    await delay(80);
    const plainHoverState = await page.evaluate(() => ({
      tooltipExists: document.querySelector(".persea-unified-link-tooltip") !== null,
      statusVisible: !document.querySelector(".persea-unified-link-status")?.hidden,
      linkHover: document.querySelector(".persea-unified-terminal")?.dataset.linkHover || "",
      histBars: document.querySelectorAll(".persea-unified-history__link-bar").length,
      liveBars: document.querySelectorAll(".persea-unified-live-links .persea-unified-link-bar").length,
    }));
    check(
      !plainHoverState.tooltipExists
      && !plainHoverState.statusVisible
      && plainHoverState.linkHover === ""
      && plainHoverState.histBars === 0
      && plainHoverState.liveBars === 0,
      "plain hover without modifier must stay completely quiet",
      plainHoverState,
    );

    // Holding Control while pointing at the link immediately reveals both halves'
    // underlines and the non-obstructive toolbar destination readout; releasing clears it.
    await page.keyboard.down("Control");
    try {
      await eventually(async () => {
        const state = await page.evaluate(() => ({
          statusVisible: !document.querySelector(".persea-unified-link-status")?.hidden,
          statusTarget: document.querySelector(".persea-unified-link-status")?.dataset.linkTarget || "",
          linkHover: document.querySelector(".persea-unified-terminal")?.dataset.linkHover || "",
          histBars: document.querySelectorAll(".persea-unified-history__link-bar").length,
          liveBars: document.querySelectorAll(".persea-unified-live-links .persea-unified-link-bar").length,
        }));
        check(
          state.statusVisible && state.statusTarget === seamTarget && state.linkHover === "true" && state.histBars >= 1 && state.liveBars >= 1,
          "holding Control over seam top half did not highlight both halves with toolbar readout",
          state,
        );
      });
    } finally {
      await page.keyboard.up("Control");
    }
    await eventually(async () => {
      const hidden = await page.evaluate(() => document.querySelector(".persea-unified-link-status")?.hidden === true);
      check(hidden, "releasing Control did not hide link toolbar readout");
    });

    // Ctrl+Click top half (history) — including releasing Ctrl right before mouseup!
    const popups1 = [];
    const onPage1 = (p) => popups1.push(p);
    context.on("page", onPage1);
    await page.keyboard.down("Control");
    await page.mouse.move(topPoint.x, topPoint.y);
    await page.mouse.down();
    await page.keyboard.up("Control");
    await page.mouse.up();
    await eventually(() => check(popups1.length === 1, "Ctrl+mousedown -> release Ctrl -> mouseup seam top half should open 1 tab", { count: popups1.length }));
    context.off("page", onPage1);
    await verifyOpenedTab(popups1[0], seamTarget, page, originalUrl, "seam top");

    // Ctrl+Click bottom half (live) -> opens exactly 1 tab to seamTarget.
    const popups2 = [];
    const onPage2 = (p) => popups2.push(p);
    context.on("page", onPage2);
    await page.keyboard.down("Control");
    await page.mouse.click(bottomPoint.x, bottomPoint.y);
    await page.keyboard.up("Control");
    await eventually(() => check(popups2.length === 1, "Ctrl+Click seam bottom half should open 1 tab", { count: popups2.length }));
    context.off("page", onPage2);
    await verifyOpenedTab(popups2[0], seamTarget, page, originalUrl, "seam bottom");

    // Scroll back to tail for OSC 8, mouse reporting, selection, and down->up rewrite checks.
    await page.evaluate(() => {
      const s = document.querySelector(".persea-unified-scroll");
      s.scrollTop = s.scrollHeight;
    });
    await delay(100);
    const tailGrid = await measureTerminalGrid(page, cols, rows);

    // OSC 8 spoofed-label check: visible text says spoofed-visible, destination is osc-real!
    const oscRowIdx = tailGrid.liveRows.findIndex((r) => r.text.includes("spoofed-vi"));
    check(oscRowIdx >= 0, "OSC 8 row not visible", tailGrid.liveRows);
    const oscPoint = { x: tailGrid.screen.left + tailGrid.cellW * 12, y: tailGrid.liveRows[oscRowIdx].top + tailGrid.liveRows[oscRowIdx].height / 2 };
    await page.mouse.move(oscPoint.x, oscPoint.y);
    await page.keyboard.down("Control");
    try {
      await eventually(async () => {
        const statusTarget = await page.evaluate(() => document.querySelector(".persea-unified-link-status")?.dataset.linkTarget || "");
        check(statusTarget === oscTarget, "OSC 8 toolbar readout must display real target URI, not spoofed label", { statusTarget, oscTarget });
      });
    } finally {
      await page.keyboard.up("Control");
    }
    const oscPopups = [];
    const onOscPage = (p) => oscPopups.push(p);
    context.on("page", onOscPage);
    await page.keyboard.down("Control");
    await page.mouse.click(oscPoint.x, oscPoint.y);
    await page.keyboard.up("Control");
    await delay(150);
    check(oscPopups.length === 1, "OSC 8 Ctrl+Click must open exactly 1 tab (no double-open)", { count: oscPopups.length });
    context.off("page", onOscPage);
    await verifyOpenedTab(oscPopups[0], oscTarget, page, originalUrl, "osc8");

    // Mouse-reporting check on literal rewriteBefore row:
    const rwRowIdx = tailGrid.liveRows.findIndex((r) => r.text.includes("case=before"));
    check(rwRowIdx >= 0, "rewriteBefore row not visible", tailGrid.liveRows);
    const rwPoint = { x: tailGrid.screen.left + tailGrid.cellW * 10, y: tailGrid.liveRows[rwRowIdx].top + tailGrid.liveRows[rwRowIdx].height / 2 };

    await control({ writeLive: "\u001b[?1000h\u001b[?1006h" });
    await delay(80);
    const inputsBeforePlain = (await snapshot()).attachments.at(-1).inputs.length;
    const mousePopups = [];
    const onMousePage = (p) => mousePopups.push(p);
    context.on("page", onMousePage);
    // Plain click -> SGR mouse report sent, 0 tabs opened.
    await page.mouse.click(rwPoint.x, rwPoint.y);
    await eventually(async () => {
      const sent = (await snapshot()).attachments.at(-1).inputs.slice(inputsBeforePlain).join("");
      check(sent.includes("\u001b[<0;"), "plain click under mouse tracking did not send SGR report", { sent });
    });
    check(mousePopups.length === 0, "plain click opened a tab", { count: mousePopups.length });

    // Ctrl+Click -> 1 tab opened, ZERO mouse-reporting bytes leaked!
    const inputsBeforeChord = (await snapshot()).attachments.at(-1).inputs.length;
    await page.keyboard.down("Control");
    await page.mouse.click(rwPoint.x, rwPoint.y);
    await page.keyboard.up("Control");
    await eventually(() => check(mousePopups.length === 1, "Ctrl+Click under mouse tracking did not open tab"));
    await delay(80);
    const chordSent = (await snapshot()).attachments.at(-1).inputs.slice(inputsBeforeChord).join("");
    check(chordSent === "", "Ctrl+Click link chord leaked mouse-reporting bytes", { chordSent });
    context.off("page", onMousePage);
    await verifyOpenedTab(mousePopups[0], rewriteBefore, page, originalUrl, "mouse-chord");
    await control({ writeLive: "\u001b[?1000l\u001b[?1006l" });
    await delay(60);

    // Double-click word selection still works!
    const wordRowIdx = tailGrid.liveRows.findIndex((r) => r.text.includes("wordalpha"));
    check(wordRowIdx >= 0, "word row not visible");
    await page.mouse.dblclick(tailGrid.screen.left + tailGrid.cellW * 3, tailGrid.liveRows[wordRowIdx].top + tailGrid.liveRows[wordRowIdx].height / 2);
    await eventually(async () => {
      const pasteState = await page.evaluate(() => document.querySelector(".persea-unified-toolbar-paste")?.dataset.pasteState);
      check(pasteState === "copy", "double-click word selection regressed", { pasteState });
    });

    // Rewrite URL between mousedown and mouseup -> ZERO opens!
    const rwPopups = [];
    const onRwPage = (p) => rwPopups.push(p);
    context.on("page", onRwPage);
    await page.mouse.move(rwPoint.x, rwPoint.y);
    await page.keyboard.down("Control");
    await page.mouse.down();
    // Overwrite that exact live row (1-based row rwRowIdx + 1) with rewriteAfter before mouseup!
    await control({ writeLive: `\u001b[${rwRowIdx + 1};1H\u001b[2K${rewriteAfter}` });
    await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent?.includes("case=after"));
    await page.mouse.up();
    await page.keyboard.up("Control");
    await delay(150);
    context.off("page", onRwPage);
    check(rwPopups.length === 0, "rewriting URL between down and up must open zero tabs", { count: rwPopups.length });

    // TUI hard-wrapped underlined URL across two hard-newline rows (e.g. CLI agent output):
    // Both rows must highlight together on Ctrl-hover, Ctrl+Click on the continuation row
    // must open the complete unbroken URL, and copying both rows must unwrap cleanly.
    const tuiPrefix = `${fixture.origin}/__fixture/link-target?case=tw-`;
    const tuiSuffix = "continued-part";
    const tuiFullTarget = `${tuiPrefix}${tuiSuffix}`;
    await control({
      writeLive: `\r\n\r\n  - \u001b[4m${tuiPrefix}\u001b[0m\r\n  \u001b[4m${tuiSuffix}\u001b[0m\r\n`,
    });
    await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent?.includes("continued-part"));
    await delay(80);
    const tuiGrid = await measureTerminalGrid(page, cols, rows);
    const tuiTopIdx = tuiGrid.liveRows.findIndex((r) => r.text.includes("case=tw-"));
    const tuiBotIdx = tuiGrid.liveRows.findIndex((r) => r.text.includes("continued-part"));
    check(tuiTopIdx >= 0 && tuiBotIdx === tuiTopIdx + 1, "TUI hard-wrapped rows not aligned", tuiGrid.liveRows);

    const tuiTopPoint = {
      x: tuiGrid.screen.left + tuiGrid.cellW * 12,
      y: tuiGrid.liveRows[tuiTopIdx].top + tuiGrid.liveRows[tuiTopIdx].height / 2,
    };
    const tuiBotPoint = {
      x: tuiGrid.screen.left + tuiGrid.cellW * 5,
      y: tuiGrid.liveRows[tuiBotIdx].top + tuiGrid.liveRows[tuiBotIdx].height / 2,
    };

    await page.mouse.move(tuiBotPoint.x, tuiBotPoint.y);
    await page.keyboard.down("Control");
    try {
      await eventually(async () => {
        const state = await page.evaluate(() => ({
          statusVisible: !document.querySelector(".persea-unified-link-status")?.hidden,
          statusTarget: document.querySelector(".persea-unified-link-status")?.dataset.linkTarget || "",
          liveBars: document.querySelectorAll(".persea-unified-live-links .persea-unified-link-bar").length,
        }));
        check(
          state.statusVisible && state.statusTarget === tuiFullTarget && state.liveBars === 2,
          "Ctrl-hover on TUI hard-wrapped continuation row must highlight both rows and show full URL",
          { state, tuiFullTarget },
        );
      });
    } finally {
      await page.keyboard.up("Control");
    }

    const tuiPopups = [];
    const onTuiPage = (p) => tuiPopups.push(p);
    context.on("page", onTuiPage);
    await page.keyboard.down("Control");
    await page.mouse.click(tuiBotPoint.x, tuiBotPoint.y);
    await page.keyboard.up("Control");
    await eventually(() => check(tuiPopups.length === 1, "Ctrl+Click on TUI hard-wrapped continuation row must open 1 tab", { count: tuiPopups.length }));
    context.off("page", onTuiPage);
    await verifyOpenedTab(tuiPopups[0], tuiFullTarget, page, originalUrl, "tui-hard-wrap");

    // Drag across both TUI hard-wrapped rows and verify toolbar Copy unwraps the URL cleanly!
    const dragStart = {
      x: tuiGrid.screen.left + tuiGrid.cellW * 2,
      y: tuiGrid.liveRows[tuiTopIdx].top + tuiGrid.liveRows[tuiTopIdx].height / 2,
    };
    const dragEnd = {
      x: tuiGrid.screen.left + tuiGrid.cellW * 20,
      y: tuiGrid.liveRows[tuiBotIdx].top + tuiGrid.liveRows[tuiBotIdx].height / 2,
    };
    await page.evaluate(() => {
      window.__copiedPayload = null;
      const clip = navigator.clipboard;
      if (clip) {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            writeText: async (text) => { window.__copiedPayload = { plain: text }; },
            write: async (items) => {
              const out = {};
              for (const item of items) {
                for (const type of item.types) {
                  out[type] = await (await item.getType(type)).text();
                }
              }
              window.__copiedPayload = out;
            },
          },
        });
      }
    });
    await page.mouse.move(dragStart.x, dragStart.y);
    await page.mouse.down();
    await page.mouse.move(dragEnd.x, dragEnd.y, { steps: 6 });
    await page.mouse.up();
    await eventually(async () => {
      const pasteState = await page.evaluate(() => document.querySelector(".persea-unified-toolbar-paste")?.dataset.pasteState);
      check(pasteState === "copy", "dragging across TUI hard-wrapped rows must enter Copy state", { pasteState });
    });
    await page.locator(".persea-unified-toolbar-paste").click();
    await eventually(async () => {
      const copied = await page.evaluate(() => window.__copiedPayload);
      const plain = copied?.["text/plain"] ?? copied?.plain ?? "";
      check(
        plain.includes(tuiFullTarget) && !plain.includes(`${tuiPrefix}\n`),
        "copying TUI hard-wrapped bullet rows must unwrap the URL cleanly without newline or indent spaces",
        { copied, tuiFullTarget },
      );
    });

    // Underlined URLs ending near the right margin (cols - 3) followed by unstyled
    // em-dash or lowercase prose on the next hard-wrapped line must NOT swallow them.
    const marginPadPrefix = `${fixture.origin}/__fixture/link-target?c=`;
    const fillLen = Math.max(1, cols - 3 - 2 - marginPadPrefix.length);
    const marginCleanUrl = `${marginPadPrefix}${"a".repeat(fillLen)}`;
    const marginCleanUrl2 = `${marginPadPrefix}${"b".repeat(fillLen)}`;
    const utf8Live = (s) => Buffer.from(s, "utf8").toString("binary");
    await control({
      writeLive: utf8Live(
        `\r\n  \u001b[4m${marginCleanUrl}\u001b[0m   \r\n  \u2014 Section 3 overview\r\n`
        + `  \u001b[4m${marginCleanUrl2}\u001b[0m   \r\n  and clarified metrics\r\n`,
      ),
    });
    await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent?.includes("and clarified metrics"));
    await delay(80);
    const marginGrid = await measureTerminalGrid(page, cols, rows);
    const marginUrlIdx = marginGrid.liveRows.findIndex((r) => r.text.includes(marginCleanUrl));
    const marginDashIdx = marginGrid.liveRows.findIndex((r) => r.text.includes("Section 3 overview"));
    const marginUrl2Idx = marginGrid.liveRows.findIndex((r) => r.text.includes(marginCleanUrl2));
    const marginAndIdx = marginGrid.liveRows.findIndex((r) => r.text.includes("and clarified metrics"));
    check(
      marginUrlIdx >= 0 && marginDashIdx === marginUrlIdx + 1
      && marginUrl2Idx === marginDashIdx + 1 && marginAndIdx === marginUrl2Idx + 1,
      "margin URL, em-dash, and prose rows not aligned",
      marginGrid.liveRows,
    );

    const marginUrlPoint = {
      x: marginGrid.screen.left + marginGrid.cellW * 12,
      y: marginGrid.liveRows[marginUrlIdx].top + marginGrid.liveRows[marginUrlIdx].height / 2,
    };
    const marginDashPoint = {
      x: marginGrid.screen.left + marginGrid.cellW * 2.5,
      y: marginGrid.liveRows[marginDashIdx].top + marginGrid.liveRows[marginDashIdx].height / 2,
    };
    const marginUrl2Point = {
      x: marginGrid.screen.left + marginGrid.cellW * 12,
      y: marginGrid.liveRows[marginUrl2Idx].top + marginGrid.liveRows[marginUrl2Idx].height / 2,
    };
    const marginAndPoint = {
      x: marginGrid.screen.left + marginGrid.cellW * 3,
      y: marginGrid.liveRows[marginAndIdx].top + marginGrid.liveRows[marginAndIdx].height / 2,
    };

    await page.mouse.move(marginUrlPoint.x, marginUrlPoint.y);
    await page.keyboard.down("Control");
    try {
      await eventually(async () => {
        const state = await page.evaluate(() => ({
          statusVisible: !document.querySelector(".persea-unified-link-status")?.hidden,
          statusTarget: document.querySelector(".persea-unified-link-status")?.dataset.linkTarget || "",
          liveBars: document.querySelectorAll(".persea-unified-live-links .persea-unified-link-bar").length,
        }));
        check(
          state.statusVisible && state.statusTarget === marginCleanUrl && state.liveBars === 1,
          "underlined margin URL followed by unstyled em-dash must highlight only 1 row with exact URL",
          { state, marginCleanUrl },
        );
      });
      await page.mouse.move(marginDashPoint.x, marginDashPoint.y);
      await eventually(async () => {
        const state = await page.evaluate(() => ({
          statusVisible: !document.querySelector(".persea-unified-link-status")?.hidden,
          liveBars: document.querySelectorAll(".persea-unified-live-links .persea-unified-link-bar").length,
        }));
        check(
          !state.statusVisible && state.liveBars === 0,
          "Ctrl-hover on unstyled em-dash below underlined margin URL must not resolve a link",
          { state },
        );
      });
      await page.mouse.move(marginUrl2Point.x, marginUrl2Point.y);
      await eventually(async () => {
        const state = await page.evaluate(() => ({
          statusVisible: !document.querySelector(".persea-unified-link-status")?.hidden,
          statusTarget: document.querySelector(".persea-unified-link-status")?.dataset.linkTarget || "",
          liveBars: document.querySelectorAll(".persea-unified-live-links .persea-unified-link-bar").length,
        }));
        check(
          state.statusVisible && state.statusTarget === marginCleanUrl2 && state.liveBars === 1,
          "underlined margin URL followed by unstyled `and` must highlight only 1 row with exact URL",
          { state, marginCleanUrl2 },
        );
      });
      await page.mouse.move(marginAndPoint.x, marginAndPoint.y);
      await eventually(async () => {
        const state = await page.evaluate(() => ({
          statusVisible: !document.querySelector(".persea-unified-link-status")?.hidden,
          liveBars: document.querySelectorAll(".persea-unified-live-links .persea-unified-link-bar").length,
        }));
        check(
          !state.statusVisible && state.liveBars === 0,
          "Ctrl-hover on unstyled `and` below underlined margin URL must not resolve a link",
          { state },
        );
      });
    } finally {
      await page.keyboard.up("Control");
    }

    const marginPopups = [];
    const onMarginPage = (p) => marginPopups.push(p);
    context.on("page", onMarginPage);
    await page.keyboard.down("Control");
    await page.mouse.click(marginUrlPoint.x, marginUrlPoint.y);
    await page.keyboard.up("Control");
    await eventually(() => check(marginPopups.length === 1, "Ctrl+Click on underlined margin URL must open 1 tab", { count: marginPopups.length }));
    context.off("page", onMarginPage);
    await verifyOpenedTab(marginPopups[0], marginCleanUrl, page, originalUrl, "margin-em-dash-guard");

    checkConsole("desktop single terminal");
    console.log("terminal links chromium: desktop single-terminal PASS");
  } finally {
    await context.close();
  }
}

async function workspaceReaderAndFrozenSelectCase(browser) {
  const wsFixture = await startWorkspaceFixture(UI, { tls: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: true });
  const page = await context.newPage();
  watch(page, "workspace");
  try {
    const control = async (body) => (await context.request.post(`${wsFixture.origin}/__fixture/control`, { data: body })).json();
    const state = async () => (await context.request.get(`${wsFixture.origin}/__fixture/control`)).json();

    const tree = {
      kind: "split",
      direction: "row",
      weights: [1, 1],
      children: [
        { kind: "leaf", session: { realm: "local", server: "private", name: "ws01" }, on_missing: "offer" },
        { kind: "leaf", session: { realm: "local", server: "private", name: "ws02" }, on_missing: "offer" },
      ],
    };
    await control({ reset: true, sessions: ["ws01", "ws02"], workspace: { name: "links", tree }, preferences: { font_size: 14, terminal_position: "top-left" } });
    for (const name of ["ws01", "ws02"]) await control({ session: name, columns: 48, rows: 10 });

    await page.goto(`${wsFixture.origin}/workspace?engine=unified-dev#name=links`);
    await page.getByRole("button", { name: /^Open workspace/ }).click();
    await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);

    const url1 = `${wsFixture.origin}/__fixture/link-target?pane=ws01`;
    const url2 = `${wsFixture.origin}/__fixture/link-target?pane=ws02`;
    const url1Replaced = `${wsFixture.origin}/__fixture/link-target?pane=ws01-live-replaced`;

    await control({ session: "ws01", writeLive: `\r\n${url1}\r\nws01-ready\r\n` });
    await control({ session: "ws02", writeLive: `\r\n${url2}\r\nws02-ready\r\n` });
    await page.waitForFunction(() => {
      const shells = [...document.querySelectorAll(".persea-unified-terminal")];
      return shells[0]?.querySelector(".xterm-rows")?.textContent?.includes("ws01-ready")
        && shells[1]?.querySelector(".xterm-rows")?.textContent?.includes("ws02-ready");
    });

    // Focus ws02 first so we can prove Reader/link actions in ws01 don't disturb ws02 focus unexpectedly or cross-wire URLs.
    const panes = page.locator(".persea-unified-terminal");
    await panes.nth(1).locator(".persea-unified-xterm").click();
    await delay(60);

    // Open Reader Split in ws01 via menu tile.
    await panes.nth(0).locator(".persea-unified-quick-actions").click();
    await panes.nth(0).locator(".persea-unified-sheet__tile", { hasText: "Reader split" }).click();
    await panes.nth(0).locator(".persea-unified-reader").waitFor({ state: "visible" });

    // Switch ws01 live screen to ALTERNATE SCREEN — Reader Split must still resolve normal buffer URL!
    await control({ session: "ws01", writeLive: "\u001b[?1049h\u001b[2J\u001b[HALT-SCREEN-ONLY" });
    await page.waitForFunction(() => document.querySelectorAll(".persea-unified-terminal")[0]?.querySelector(".xterm-rows")?.textContent?.includes("ALT-SCREEN-ONLY"));

    const beforeCounts = await state();
    const wsBefore = beforeCounts.attachments?.length ?? 0;
    const resizeBefore = (beforeCounts.attachments || []).reduce((n, a) => n + (a.resizeRequests?.length || 0), 0);

    // Locate url1 inside ws01 Reader Split backdrop and verify divider/padding doesn't activate edge URL.
    const readerCoords = await page.evaluate(() => {
      const shell = document.querySelectorAll(".persea-unified-terminal")[0];
      const reader = shell.querySelector(".persea-unified-reader");
      const divider = shell.querySelector(".persea-unified-reader__divider").getBoundingClientRect();
      const rows = [...reader.querySelectorAll(".persea-unified-history__row")];
      const target = rows.find((r) => (r.textContent || "").includes("link-target?"));
      if (!target) return null;
      const box = target.getBoundingClientRect();
      return {
        linkX: box.left + 80,
        linkY: box.top + box.height / 2,
        dividerX: divider.left + divider.width / 2,
        dividerY: divider.top + divider.height / 2,
      };
    });
    check(readerCoords, "ws01 Reader Split did not display normal-buffer URL while live is alternate");

    // Ctrl+Click divider -> 0 tabs!
    const popups = [];
    const onPopup = (p) => popups.push(p);
    context.on("page", onPopup);
    await page.keyboard.down("Control");
    await page.mouse.click(readerCoords.dividerX, readerCoords.dividerY);
    await page.keyboard.up("Control");
    await delay(100);
    check(popups.length === 0, "Ctrl+Click on Reader divider must open zero tabs", { count: popups.length });

    // Ctrl+Click url1 in ws01 Reader Split -> opens url1 (NOT url2!)
    await page.keyboard.down("Control");
    await page.mouse.click(readerCoords.linkX, readerCoords.linkY);
    await page.keyboard.up("Control");
    await eventually(() => check(popups.length === 1, "Ctrl+Click in Reader Split did not open tab"));
    await verifyOpenedTab(popups.pop(), url1, page, page.url(), "reader-alt-screen");

    // Close Reader Split, exit alt screen, enter Frozen Select in ws01.
    await panes.nth(0).locator(".persea-unified-reader__close").click();
    await panes.nth(0).locator(".persea-unified-reader").waitFor({ state: "hidden" });
    await control({ session: "ws01", writeLive: "\u001b[?1049l" });
    await page.waitForFunction(() => document.querySelectorAll(".persea-unified-terminal")[0]?.querySelector(".xterm-rows")?.textContent?.includes("ws01-ready"));

    await panes.nth(0).locator(".persea-unified-select-context").click();
    await panes.nth(0).locator(".persea-unified-select").waitFor({ state: "visible" });

    // Mutate ws01 live output WHILE Frozen Select is open — frozen URL must still win!
    await control({ session: "ws01", writeLive: `\u001b[2J\u001b[H${url1Replaced}\r\n` });
    await delay(120);

    const frozenPoint = await page.evaluate(() => {
      const shell = document.querySelectorAll(".persea-unified-terminal")[0];
      const rows = [...shell.querySelectorAll(".persea-unified-select__row")];
      const target = rows.find((r) => (r.textContent || "").includes("link-target?") && !(r.textContent || "").includes("replaced"));
      if (!target) return null;
      const box = target.getBoundingClientRect();
      return { x: box.left + 80, y: box.top + box.height / 2 };
    });
    check(frozenPoint, "Frozen Select row with original ws01 URL missing");

    // Modifier-hover frozen link -> toolbar readout shows captured snapshot URL; releasing hides it.
    await page.mouse.move(frozenPoint.x, frozenPoint.y);
    await page.keyboard.down("Control");
    try {
      await eventually(async () => {
        const target = await panes.nth(0).locator(".persea-unified-link-status").getAttribute("data-link-target");
        check(target === url1, "Frozen Select toolbar readout did not show captured snapshot URL", { target, url1 });
      });
    } finally {
      await page.keyboard.up("Control");
    }
    await eventually(async () => {
      const statusHidden = await panes.nth(0).locator(".persea-unified-link-status").isHidden();
      const selectStillOpen = await panes.nth(0).locator(".persea-unified-select").isVisible();
      check(statusHidden && selectStillOpen, "releasing Control on Frozen Select link should keep Select open", { statusHidden, selectStillOpen });
    });

    // Ctrl+Click frozen URL -> opens original captured url1 (NOT url1Replaced)!
    await page.keyboard.down("Control");
    await page.mouse.click(frozenPoint.x, frozenPoint.y);
    await page.keyboard.up("Control");
    await eventually(() => check(popups.length === 1, "Ctrl+Click in Frozen Select did not open tab"));
    await verifyOpenedTab(popups.pop(), url1, page, page.url(), "frozen-select");

    // Ctrl+Click ws02 URL -> opens url2 (pane isolation!).
    const ws2Point = await page.evaluate(() => {
      const shell = document.querySelectorAll(".persea-unified-terminal")[1];
      const rows = [...shell.querySelectorAll(".xterm-rows > div")];
      const target = rows.find((r) => (r.textContent || "").includes("link-target?"));
      if (!target) return null;
      const box = target.getBoundingClientRect();
      return { x: box.left + 80, y: box.top + box.height / 2 };
    });
    check(ws2Point, "ws02 URL row not found");
    await page.keyboard.down("Control");
    await page.mouse.click(ws2Point.x, ws2Point.y);
    await page.keyboard.up("Control");
    await eventually(() => check(popups.length === 1, "Ctrl+Click in ws02 did not open tab"));
    await verifyOpenedTab(popups.pop(), url2, page, page.url(), "ws02-pane");
    context.off("page", onPopup);

    // Zero extra WebSockets or resize requests caused by link interactions!
    const afterCounts = await state();
    const wsAfter = afterCounts.attachments?.length ?? 0;
    const resizeAfter = (afterCounts.attachments || []).reduce((n, a) => n + (a.resizeRequests?.length || 0), 0);
    check(wsAfter === wsBefore && resizeAfter === resizeBefore, "link interactions triggered unexpected WS or resize", {
      wsBefore, wsAfter, resizeBefore, resizeAfter,
    });

    checkConsole("workspace reader and frozen select");
    console.log("terminal links chromium: workspace + reader + frozen-select PASS");
  } finally {
    await context.close();
    await wsFixture.close();
  }
}

async function touchFlowCase(browser, fixture, api, control, snapshot) {
  const shapes = [
    { name: "phone-portrait", width: 390, height: 844 },
    { name: "phone-landscape", width: 844, height: 390 },
  ];
  for (const shape of shapes) {
    const context = await browser.newContext({
      viewport: { width: shape.width, height: shape.height },
      isMobile: true,
      hasTouch: true,
      ignoreHTTPSErrors: true,
    });
    // Instrument device-local clipboard writeText so Copy can be verified deterministically in both Chromium & WebKit.
    await context.addInitScript(() => {
      window.__perseaCopiedUrls = [];
      const mockClipboard = {
        writeText: async (text) => {
          window.__perseaCopiedUrls.push(String(text));
        },
      };
      try {
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: mockClipboard });
      } catch {
        // Fallback if non-configurable.
      }
    });
    const page = await context.newPage();
    watch(page, `touch ${ENGINE} ${shape.name}`);
    try {
      const cols = 44;
      const rows = 12;
      await control({ reset: true, geometryA: { columns: cols, rows }, preferences: { font_size: 14, terminal_position: "top-left" } });
      await openTerminal(page, fixture, api);
      const originalUrl = page.url();
      const targetUrl = `${fixture.origin}/__fixture/link-target?touch=${shape.name}`;
      const filler = Array.from({ length: 100 }, (_, i) => `scroll-line-${String(i).padStart(3, "0")}`).join("\r\n");
      await control({ writeLive: `\r\n${filler}\r\n${targetUrl}\r\ntouch-tail-ready` });
      await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent?.includes("touch-tail-ready"));

      const linkPoint = await page.evaluate(() => {
        const rows = [...document.querySelectorAll(".xterm-rows > div")];
        const target = rows.find((r) => (r.textContent || "").includes("__fixture/"));
        if (!target) return null;
        const box = target.getBoundingClientRect();
        return { x: box.left + Math.min(80, box.width * 0.4), y: box.top + box.height / 2 };
      });
      check(linkPoint, `${ENGINE} ${shape.name}: touch URL row missing`);

      // 1. Single-finger tap reveals one action pill inside viewport bounds,
      //    opens ZERO tabs, highlights the tapped link, and does NOT focus
      //    xterm's helper textarea (so the mobile keyboard never spawns).
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });
      const popups = [];
      const onPopup = (p) => popups.push(p);
      context.on("page", onPopup);
      await page.touchscreen.tap(linkPoint.x, linkPoint.y);
      await page.locator(".persea-unified-link-pill").waitFor({ state: "visible" });
      await delay(100);
      check(popups.length === 0, `${ENGINE} ${shape.name}: tap itself must open 0 tabs`, { count: popups.length });

      const pillInfo = await page.evaluate(() => {
        const pills = [...document.querySelectorAll(".persea-unified-link-pill")].filter((el) => !el.hidden);
        const box = pills[0]?.getBoundingClientRect();
        const active = document.activeElement;
        return {
          count: pills.length,
          url: pills[0]?.querySelector(".persea-unified-link-pill__url")?.textContent || "",
          box: box ? { left: box.left, top: box.top, right: box.right, bottom: box.bottom } : null,
          vw: window.innerWidth,
          vh: window.innerHeight,
          focusedHelper: Boolean(active && active.classList.contains("xterm-helper-textarea")),
          liveBars: document.querySelectorAll(".persea-unified-live-links .persea-unified-link-bar").length,
        };
      });
      check(pillInfo.count === 1 && pillInfo.url === targetUrl, `${ENGINE} ${shape.name}: wrong pill state`, pillInfo);
      check(!pillInfo.focusedHelper, `${ENGINE} ${shape.name}: tapping a link must not focus xterm textarea / spawn keyboard`, pillInfo);
      check(pillInfo.liveBars >= 1, `${ENGINE} ${shape.name}: tapped link should stay highlighted while pill is open`, pillInfo);
      check(pillInfo.box && pillInfo.box.left >= 0 && pillInfo.box.right <= pillInfo.vw + 1 && pillInfo.box.top >= 0 && pillInfo.box.bottom <= pillInfo.vh + 1,
        `${ENGINE} ${shape.name}: pill outside viewport bounds`, pillInfo);

      // 2. Copy writes the exact previewed URL to device-local clipboard, dismisses pill, and clears link underline.
      await page.locator(".persea-unified-link-pill__copy").click();
      await eventually(async () => {
        const copied = await page.evaluate(() => window.__perseaCopiedUrls);
        const hidden = await page.locator(".persea-unified-link-pill").isHidden();
        const liveBars = await page.evaluate(() => document.querySelectorAll(".persea-unified-live-links .persea-unified-link-bar").length);
        check(copied.length === 1 && copied[0] === targetUrl && hidden && liveBars === 0,
          `${ENGINE} ${shape.name}: Copy did not write exact URL locally and clear highlight`, { copied, hidden, liveBars });
      });

      // 2b. Under SGR button tracking (1000+1006) AND any-motion tracking (1003+1006),
      //     tapping directly on a literal URL or OSC 8 link reveals the action pill with
      //     ZERO leaked SGR mouse bytes (including code 35 motion) and ZERO keyboard focus,
      //     while tapping non-link text continues delivering SGR mouse clicks to the TUI.
      const oscTouchUrl = `${fixture.origin}/__fixture/link-target?osc-touch=${shape.name}`;
      await control({ writeLive: `\r\n\u001b]8;;${oscTouchUrl}\u0007osc-link-label\u001b]8;;\u0007\r\ntouch-tail-ready` });
      await page.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent || "").includes("osc-link-label"));
      const touchTargets = await page.evaluate(() => {
        const rows = [...document.querySelectorAll(".xterm-rows > div")];
        const findPt = (needle) => {
          const target = rows.find((r) => (r.textContent || "").includes(needle));
          if (!target) return null;
          const box = target.getBoundingClientRect();
          return { x: box.left + Math.min(60, box.width * 0.35), y: box.top + box.height / 2 };
        };
        return {
          literal: findPt("__fixture/"),
          osc: findPt("osc-link-label"),
          plain: findPt("touch-tail-ready"),
        };
      });
      check(touchTargets.literal && touchTargets.osc && touchTargets.plain, `${ENGINE} ${shape.name}: touch tracking targets missing`, touchTargets);

      for (const modeSeq of ["\u001b[?1000h\u001b[?1006h", "\u001b[?1003h\u001b[?1006h"]) {
        await control({ writeLive: modeSeq });
        await delay(80);
        for (const [label, pt] of [["literal", touchTargets.literal], ["osc8", touchTargets.osc]]) {
          await page.evaluate(() => {
            if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
          });
          const inputsBefore = (await snapshot()).attachments.at(-1).inputs.length;
          await page.touchscreen.tap(pt.x, pt.y);
          await page.locator(".persea-unified-link-pill").waitFor({ state: "visible" });
          await delay(100);
          const sent = (await snapshot()).attachments.at(-1).inputs.slice(inputsBefore).join("");
          const focusedHelper = await page.evaluate(() => Boolean(document.activeElement?.classList.contains("xterm-helper-textarea")));
          check(sent === "", `${ENGINE} ${shape.name}: ${label} touch tap under tracking leaked PTY bytes`, { modeSeq, sent });
          check(!focusedHelper, `${ENGINE} ${shape.name}: ${label} touch tap under tracking focused xterm textarea`);
          await page.locator(".persea-unified-link-pill__dismiss").click();
          await page.locator(".persea-unified-link-pill").waitFor({ state: "hidden" });
        }

        const inputsBeforePlainTap = (await snapshot()).attachments.at(-1).inputs.length;
        await page.touchscreen.tap(touchTargets.plain.x, touchTargets.plain.y);
        await eventually(async () => {
          const sent = (await snapshot()).attachments.at(-1).inputs.slice(inputsBeforePlainTap).join("");
          check(sent.includes("\u001b[<0;"), `${ENGINE} ${shape.name}: tapping non-link cell under tracking did not forward SGR report`, { modeSeq, sent });
        });
        await control({ writeLive: "\u001b[?1000l\u001b[?1003l\u001b[?1006l" });
        await delay(60);
      }
      // Refresh linkPoint after writing the OSC line above.
      const refreshedLinkPt = touchTargets.literal;
      linkPoint.x = refreshedLinkPt.x;
      linkPoint.y = refreshedLinkPt.y;

      // 3. Tap again -> Open launches exactly 1 tab with null opener & empty referrer!
      await page.touchscreen.tap(linkPoint.x, linkPoint.y);
      await page.locator(".persea-unified-link-pill").waitFor({ state: "visible" });
      await page.locator(".persea-unified-link-pill__open").click();
      await eventually(() => check(popups.length === 1, `${ENGINE} ${shape.name}: Open did not launch 1 tab`, { count: popups.length }));
      context.off("page", onPopup);
      await verifyOpenedTab(popups.pop(), targetUrl, page, originalUrl, `touch-${ENGINE}-${shape.name}`);

      // 3b. Mobile tap ergonomics: forgiving link hit-slop + input-zone keyboard gating.
      //     Write a full 12-row live screen with read-only output at top, a short OSC 8
      //     link in the middle, and the cursor/prompt at the bottom row.
      const slopUrl = `${fixture.origin}/__fixture/link-target?slop=${shape.name}`;
      await control({
        writeLive: [
          "",
          "upper-output-row-01",
          "upper-output-row-02",
          "upper-output-row-03",
          "upper-output-row-04",
          "plain-above-slop-link",
          `\u001b]8;;${slopUrl}\u0007short-link\u001b]8;;\u0007`,
          "plain-below-slop-link",
          "lower-output-row-08",
          "lower-output-row-09",
          "lower-output-row-10",
          "prompt-input-row $ ",
        ].join("\r\n"),
      });
      await page.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent || "").includes("prompt-input-row"));
      await delay(80);

      const tapZones = await page.evaluate(() => {
        const rows = [...document.querySelectorAll(".xterm-rows > div")];
        const findRow = (needle) => {
          const el = rows.find((r) => (r.textContent || "").includes(needle));
          if (!el) return null;
          const b = el.getBoundingClientRect();
          return { left: b.left, top: b.top, right: b.right, bottom: b.bottom, width: b.width, height: b.height };
        };
        const upper = findRow("upper-output-row-02");
        const link = findRow("short-link");
        const prompt = findRow("prompt-input-row");
        const charWidth = link ? link.width / 44 : 8;
        return {
          upperPt: upper ? { x: upper.left + 40, y: upper.top + upper.height / 2 } : null,
          // Tap 3px above the top edge of the link row (inside fingertip slop, well below
          // the center of the plain row above).
          linkTopMarginPt: link ? { x: link.left + charWidth * 4, y: link.top - 3 } : null,
          // Tap 5px past the horizontal end of "short-link" (10 chars) on the same row.
          linkRightMarginPt: link ? { x: link.left + charWidth * 10 + 5, y: link.top + link.height / 2 } : null,
          promptPt: prompt ? { x: prompt.left + 40, y: prompt.top + prompt.height / 2 } : null,
        };
      });
      check(
        tapZones.upperPt && tapZones.linkTopMarginPt && tapZones.linkRightMarginPt && tapZones.promptPt,
        `${ENGINE} ${shape.name}: mobile tap zones missing`,
        tapZones,
      );

      // 3b-i. Fingertip hit-slop catches edge-of-link taps (top margin + right edge) with 0 keyboard focus.
      for (const [edgeName, edgePt] of [["top-margin", tapZones.linkTopMarginPt], ["right-margin", tapZones.linkRightMarginPt]]) {
        await page.evaluate(() => {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        });
        await page.touchscreen.tap(edgePt.x, edgePt.y);
        await page.locator(".persea-unified-link-pill").waitFor({ state: "visible" });
        const edgeState = await page.evaluate(() => ({
          url: document.querySelector(".persea-unified-link-pill__url")?.textContent || "",
          focusedHelper: Boolean(document.activeElement?.classList.contains("xterm-helper-textarea")),
        }));
        check(edgeState.url === slopUrl, `${ENGINE} ${shape.name}: ${edgeName} hit-slop opened wrong link`, edgeState);
        check(!edgeState.focusedHelper, `${ENGINE} ${shape.name}: ${edgeName} hit-slop must not focus xterm textarea`, edgeState);
        await page.locator(".persea-unified-link-pill__dismiss").click();
        await page.locator(".persea-unified-link-pill").waitFor({ state: "hidden" });
      }

      // 3b-ii. Single tap in upper read-only output does NOT summon keyboard.
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });
      await page.touchscreen.tap(tapZones.upperPt.x, tapZones.upperPt.y);
      await delay(120);
      const focusedAfterUpperTap = await page.evaluate(() => Boolean(document.activeElement?.classList.contains("xterm-helper-textarea")));
      check(!focusedAfterUpperTap, `${ENGINE} ${shape.name}: single tap on upper read-only output must not focus xterm textarea`);

      // 3b-iii. Quick double-tap on upper live screen acts as escape hatch and summons keyboard.
      await page.touchscreen.tap(tapZones.upperPt.x, tapZones.upperPt.y);
      await delay(80);
      await page.touchscreen.tap(tapZones.upperPt.x + 2, tapZones.upperPt.y + 1);
      await eventually(async () => {
        const focused = await page.evaluate(() => Boolean(document.activeElement?.classList.contains("xterm-helper-textarea")));
        check(focused, `${ENGINE} ${shape.name}: double-tap escape hatch on live output did not focus xterm textarea`);
      });

      // 3b-iv. Single tap in the bottom/cursor prompt input zone DOES summon keyboard.
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });
      await delay(60);
      await page.touchscreen.tap(tapZones.promptPt.x, tapZones.promptPt.y);
      await eventually(async () => {
        const focused = await page.evaluate(() => Boolean(document.activeElement?.classList.contains("xterm-helper-textarea")));
        check(focused, `${ENGINE} ${shape.name}: single tap on bottom prompt input zone did not focus xterm textarea`);
      });

      // 3b-v. Single tap while scrolled up in scrollback history does NOT summon keyboard.
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        const scroller = document.querySelector(".persea-unified-scroll");
        if (scroller) scroller.scrollTop = 120;
      });
      await delay(120);
      const historyPt = await page.evaluate(() => {
        const scroller = document.querySelector(".persea-unified-scroll");
        const box = scroller?.getBoundingClientRect();
        return box ? { x: box.left + 40, y: box.top + Math.min(120, box.height * 0.4) } : null;
      });
      check(historyPt, `${ENGINE} ${shape.name}: history viewport missing`);
      await page.touchscreen.tap(historyPt.x, historyPt.y);
      await delay(120);
      const focusedAfterHistoryTap = await page.evaluate(() => Boolean(document.activeElement?.classList.contains("xterm-helper-textarea")));
      check(!focusedAfterHistoryTap, `${ENGINE} ${shape.name}: tapping scrollback history must not focus xterm textarea`);
      await page.evaluate(() => {
        const scroller = document.querySelector(".persea-unified-scroll");
        if (scroller) scroller.scrollTop = scroller.scrollHeight;
      });
      await delay(100);

      // Refresh linkPoint to the live OSC link row for drag & long-press checks below.
      const refreshedSlopPt = await page.evaluate(() => {
        const rows = [...document.querySelectorAll(".xterm-rows > div")];
        const el = rows.find((r) => (r.textContent || "").includes("short-link"));
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return { x: b.left + 20, y: b.top + b.height / 2 };
      });
      check(refreshedSlopPt, `${ENGINE} ${shape.name}: refreshed live link point missing`);
      linkPoint.x = refreshedSlopPt.x;
      linkPoint.y = refreshedSlopPt.y;

      // 4. Touch drag scrolls without opening pill (Chromium CDP touch gesture).
      if (ENGINE === "chromium" && shape.name === "phone-portrait") {
        const beforeScroll = await page.evaluate(() => document.querySelector(".persea-unified-scroll").scrollTop);
        const cdp = await context.newCDPSession(page);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: linkPoint.x, y: linkPoint.y, radiusX: 1, radiusY: 1, force: 1 }] });
        for (const dy of [20, 55, 95, 130]) {
          await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: linkPoint.x, y: linkPoint.y + dy, radiusX: 1, radiusY: 1, force: 1 }] });
          await delay(25);
        }
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await delay(120);
        const afterDrag = await page.evaluate(() => ({
          scrollTop: document.querySelector(".persea-unified-scroll").scrollTop,
          pillHidden: document.querySelector(".persea-unified-link-pill").hidden,
        }));
        check(afterDrag.scrollTop < beforeScroll && afterDrag.pillHidden, "touch drag should scroll without revealing link pill", { beforeScroll, afterDrag });
        // Return to tail for long-press check.
        await page.evaluate(() => { const s = document.querySelector(".persea-unified-scroll"); s.scrollTop = s.scrollHeight; });
        await delay(80);
      }

      // 5. Long press enters Frozen Select without revealing link pill!
      if (shape.name === "phone-portrait") {
        await page.mouse.move(linkPoint.x, linkPoint.y);
        await page.mouse.down();
        try {
          await page.locator(".persea-unified-select").waitFor({ state: "visible", timeout: 1_500 });
        } finally {
          await page.mouse.up();
        }
        const pillHidden = await page.locator(".persea-unified-link-pill").isHidden();
        check(pillHidden, `${ENGINE}: long press into Select must not also reveal link pill`);
      }

      checkConsole(`touch ${ENGINE} ${shape.name}`);
      console.log(`terminal links ${ENGINE}: touch ${shape.name} PASS`);
    } finally {
      await context.close();
    }
  }
}

async function fileLinksCase(browser, fixture, api, control) {
  const previewBase = `${fixture.origin}/__fixture/file-preview`;
  const cols = 64;
  const rows = 14;
  await control({ reset: true, adopted: true, sessionState: "open", geometryA: { columns: cols, rows }, filePreviewUrl: previewBase });
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 }, ignoreHTTPSErrors: true });
  const page = await context.newPage();
  watch(page, `file-links-${ENGINE}`);
  const modifier = process.platform === "darwin" ? "Meta" : "Control";
  try {
    await openTerminal(page, fixture, api);
    const originalUrl = page.url();

    const wrappedPath = "/srv/workspace/packages/core/src/long_module_name_for_wrap_test.ts:42:7";
    const oscFileUri = "file:///srv/workspace/docs/notes.md#L10-L20";
    const boxUrl = `${fixture.origin}/__fixture/link-target?kind=boxed`;
    const payload = [
      `path │${wrappedPath}│`,
      `osc \x1b]8;;${oscFileUri}\x1b\\notes.md\x1b]8;;\x1b\\`,
      `box │${boxUrl}│`,
    ].join("\r\n") + "\r\n";
    await control({ writeLive: payload });
    await page.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent || "").includes("kind=boxed"));
    await delay(100);

    const grid = await measureTerminalGrid(page, cols, rows);
    const pointForText = (needle) => {
      const hit = grid.liveRows.find((r) => r.text.includes(needle));
      if (!hit) return null;
      const colIdx = hit.text.indexOf(needle) + Math.floor(needle.length / 2);
      return {
        x: grid.screen.left + (colIdx + 0.5) * grid.cellW,
        y: grid.screen.top + (hit.idx + 0.5) * grid.cellH,
      };
    };

    // 1. Soft-wrapped Unix path opens configured file previewer with path/line/col params.
    const pathPt = pointForText("long_module_name");
    check(pathPt, `${ENGINE}: could not locate wrapped Unix path`, grid.liveRows);
    await page.mouse.move(pathPt.x, pathPt.y);
    // Plain hover must NOT show status or tooltip.
    await delay(60);
    check(await page.locator(".persea-unified-link-status").isHidden(), `${ENGINE}: plain hover must stay hidden on file path`);
    await page.keyboard.down(modifier);
    try {
      await page.locator(".persea-unified-link-status:not([hidden])").waitFor({ state: "visible", timeout: 2_000 });
      const statusTarget = await page.locator(".persea-unified-link-status").getAttribute("data-link-target");
      const statusKind = await page.locator(".persea-unified-link-status").getAttribute("data-link-kind");
      check(statusTarget === wrappedPath && statusKind === "file", `${ENGINE}: file link toolbar readout mismatch`, { statusTarget, statusKind });
    } finally {
      await page.keyboard.up(modifier);
    }

    const expectedPathPreview = `${previewBase}?path=%2Fsrv%2Fworkspace%2Fpackages%2Fcore%2Fsrc%2Flong_module_name_for_wrap_test.ts&line=42&col=7`;
    const [previewTab] = await Promise.all([
      context.waitForEvent("page", { timeout: 5_000 }),
      (async () => {
        await page.keyboard.down(modifier);
        try {
          await page.mouse.click(pathPt.x, pathPt.y);
        } finally {
          await page.keyboard.up(modifier);
        }
      })(),
    ]);
    await verifyOpenedTab(previewTab, expectedPathPreview, page, originalUrl, `${ENGINE} wrapped Unix path`);

    // 2. OSC 8 file:// hyperlink opens previewer with path + line + end_line.
    const oscPt = pointForText("notes.md");
    check(oscPt, `${ENGINE}: could not locate OSC 8 file link`, grid.liveRows);
    await page.mouse.move(oscPt.x, oscPt.y);
    await page.keyboard.down(modifier);
    try {
      await page.locator(".persea-unified-link-status:not([hidden])").waitFor({ state: "visible", timeout: 2_000 });
    } finally {
      await page.keyboard.up(modifier);
    }
    const expectedOscPreview = `${previewBase}?path=%2Fsrv%2Fworkspace%2Fdocs%2Fnotes.md&line=10&end_line=20`;
    const [oscTab] = await Promise.all([
      context.waitForEvent("page", { timeout: 5_000 }),
      (async () => {
        await page.keyboard.down(modifier);
        try {
          await page.mouse.click(oscPt.x, oscPt.y);
        } finally {
          await page.keyboard.up(modifier);
        }
      })(),
    ]);
    await verifyOpenedTab(oscTab, expectedOscPreview, page, originalUrl, `${ENGINE} OSC 8 file://`);

    // 3. Box-bordered URL opens cleanly without swallowing '│'.
    const boxPt = pointForText("kind=boxed");
    check(boxPt, `${ENGINE}: could not locate box-bordered URL`, grid.liveRows);
    await page.mouse.move(boxPt.x, boxPt.y);
    await page.keyboard.down(modifier);
    try {
      await page.locator(".persea-unified-link-status:not([hidden])").waitFor({ state: "visible", timeout: 2_000 });
    } finally {
      await page.keyboard.up(modifier);
    }
    const [boxTab] = await Promise.all([
      context.waitForEvent("page", { timeout: 5_000 }),
      (async () => {
        await page.keyboard.down(modifier);
        try {
          await page.mouse.click(boxPt.x, boxPt.y);
        } finally {
          await page.keyboard.up(modifier);
        }
      })(),
    ]);
    await verifyOpenedTab(boxTab, boxUrl, page, originalUrl, `${ENGINE} box-bordered URL`);

    checkConsole(`file links ${ENGINE}`);
    console.log(`terminal links ${ENGINE}: file links PASS`);
  } finally {
    await context.close();
  }
}

// Claude Code tool calls and `grep -n` output, byte-for-byte in the layout it draws:
// calls wrap at the pane width with a 6-column indent, output is cut 5 columns short of
// it with a 5-column indent. The same rows must resolve on all four surfaces.
async function agentToolOutputCase(browser, fixture, api, control) {
  const previewBase = `${fixture.origin}/__fixture/file-preview`;
  const cols = 64;
  const rows = 14;
  await control({ reset: true, adopted: true, sessionState: "open", geometryA: { columns: cols, rows }, filePreviewUrl: previewBase });
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 }, ignoreHTTPSErrors: true });
  const page = await context.newPage();
  watch(page, `agent-tool-output-${ENGINE}`);
  const modifier = process.platform === "darwin" ? "Meta" : "Control";
  try {
    await openTerminal(page, fixture, api);
    const originalUrl = page.url();

    const longFile = "/srv/proj/app/packages/analysis/src/pkg/nested/long_module.py";
    const longMatch = `${longFile}:1328:`;
    const longQuoted = `'/srv/proj/app/packages/analysis/src'${longFile.slice("/srv/proj/app/packages/analysis/src".length)}`;
    const callRoom = cols - "● Bash(cat ".length;
    const outputRoom = cols - 10;
    const lines = [
      `● Bash(grep -rn "ucount" '/srv/proj/app'/src/pkg --include=*.py`,
      `      | head -12; cat '/srv/proj/app…)`,
      `  \x1b[38;5;248m⎿ \xa0\x1b[39m/srv/proj/app/src/pkg/module.py:243:            ["Start"`,
      `     /srv/proj/app/src/pkg/module.py:287:["Start", "ucount"],`,
      `     ${longMatch.slice(0, outputRoom)}`,
      `     ${longMatch.slice(outputRoom)}    # col_count = "count"`,
      `● Bash(cat ${longQuoted.slice(0, callRoom)}`,
      `      ${longQuoted.slice(callRoom)})`,
      `  \x1b[38;5;248m⎿ \xa0\x1b[39m/srv/proj/app/config.py-244-    return x`,
      `     /srv/logs/server.log-2026-12-24.gz`,
      `● Bash(cat '/srv/proj/app/release notes/spring version`,
      `      second/final plan.md')`,
    ];
    // The fixture sends one byte per character, so hand it the UTF-8 bytes of the TUI glyphs.
    const block = `\x1b[2J\x1b[H${lines.join("\r\n")}\r\nagent-block-end\r\n`;
    await control({ writeLive: Buffer.from(block, "utf8").toString("latin1") });
    await page.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent || "").includes("agent-block-end"));
    await delay(100);
    const cellW = (await measureTerminalGrid(page, cols, rows)).cellW;

    // [row text to find, text whose first cell is probed, offset, expected readout or null]
    const probes = [
      ["grep -rn", "'/srv/proj/app'", 0, "/srv/proj/app/src/pkg"],
      ["grep -rn", "/srv/proj/app", 6, "/srv/proj/app/src/pkg"],
      ["grep -rn", "'/src/pkg", 0, "/srv/proj/app/src/pkg"],
      ["grep -rn", "/src/pkg", 5, "/srv/proj/app/src/pkg"],
      ["grep -rn", "--include", 3, null],
      ["head -12", "/srv/proj", 4, null],
      [":243:", "/srv/proj", 0, "/srv/proj/app/src/pkg/module.py:243"],
      [":243:", ":243:", 3, "/srv/proj/app/src/pkg/module.py:243"],
      [":243:", ":243:", 4, null],
      [":287:", "module.py", 2, "/srv/proj/app/src/pkg/module.py:287"],
      [":287:", "Start", 2, null],
      [longMatch.slice(0, outputRoom), "/packages", 3, `${longFile}:1328`],
      ["# col_count", longMatch.slice(outputRoom), 1, `${longFile}:1328`],
      ["● Bash(cat", "'/srv", 0, longFile],
      [`${longQuoted.slice(callRoom)})`, longQuoted.slice(callRoom), 2, longFile],
      ["config.py-244-", "/srv/proj", 2, "/srv/proj/app/config.py:244"],
      ["config.py-244-", "-244-", 2, "/srv/proj/app/config.py:244"],
      ["config.py-244-", "return", 1, null],
      ["server.log", "server.log", 1, "/srv/logs/server.log-2026-12-24.gz"],
      ["server.log", "-12-24.gz", 2, "/srv/logs/server.log-2026-12-24.gz"],
      ["release notes", "/srv/proj", 1, "/srv/proj/app/release notes/spring version second/final plan.md"],
      ["release notes", "version", 6, "/srv/proj/app/release notes/spring version second/final plan.md"],
      ["second/final", "second", 0, "/srv/proj/app/release notes/spring version second/final plan.md"],
      ["second/final", "plan.md", 3, "/srv/proj/app/release notes/spring version second/final plan.md"],
    ];
    const probeSurface = async (surface, rowSelector) => {
      // Points at the drawn glyph itself, since each surface lays its rows out at its own size.
      const locate = (rowText, needle, offset, scroll) => page.evaluate(({ rowSelector, rowText, needle, offset, scroll }) => {
        const row = [...document.querySelectorAll(rowSelector)].find((el) => (el.textContent || "").replace(/\u00a0/g, " ").includes(rowText));
        if (!row) return null;
        if (scroll) row.scrollIntoView({ block: "center" });
        let rest = row.textContent.indexOf(needle) + offset;
        const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (rest < node.nodeValue.length) {
            const range = document.createRange();
            range.setStart(node, rest);
            range.setEnd(node, rest + 1);
            const box = range.getBoundingClientRect();
            return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
          }
          rest -= node.nodeValue.length;
        }
        return null;
      }, { rowSelector, rowText, needle, offset, scroll });
      check(await locate(...probes[0].slice(0, 3), true), `${ENGINE} ${surface}: agent output missing`);
      await delay(150);
      for (const [rowText, needle, offset, expected] of probes) {
        const point = await locate(rowText, needle, offset, false);
        check(point, `${ENGINE} ${surface}: row missing`, { rowText });
        await page.mouse.move(point.x, point.y);
        await page.keyboard.down(modifier);
        try {
          await delay(30);
          await eventually(async () => {
            const target = await page.evaluate(() => {
              const status = document.querySelector(".persea-unified-link-status");
              return !status || status.hidden ? null : status.dataset.linkTarget || "";
            });
            check(target === expected, `${ENGINE} ${surface}: wrong link readout`, { rowText, needle, offset, target, expected });
          }, 1_500);
        } finally {
          await page.keyboard.up(modifier);
        }
      }
    };

    await probeSurface("live", ".xterm-rows > div");

    // The underline covers the whole shell word, quotes included, as one unbroken bar.
    const callRow = await page.evaluate(() => {
      const row = [...document.querySelectorAll(".xterm-rows > div")].find((el) => (el.textContent || "").includes("grep -rn"));
      const box = row.getBoundingClientRect();
      return { left: box.left, y: box.top + box.height / 2 };
    });
    const wordCol = lines[0].indexOf("'/srv");
    await page.mouse.move(callRow.left + (wordCol + 3.5) * cellW, callRow.y);
    await page.keyboard.down(modifier);
    try {
      await eventually(async () => {
        const bars = await page.evaluate(() => [...document.querySelectorAll(".persea-unified-live-links .persea-unified-link-bar")]
          .map((el) => el.getBoundingClientRect()).map((r) => ({ left: r.left, width: r.width })));
        const expectedLeft = callRow.left + wordCol * cellW;
        const expectedWidth = "'/srv/proj/app'/src/pkg".length * cellW;
        check(
          bars.length === 1 && Math.abs(bars[0].left - expectedLeft) <= 1.5 && Math.abs(bars[0].width - expectedWidth) <= 1.5,
          `${ENGINE}: quoted path underline must cover the whole word once`,
          { bars, expectedLeft, expectedWidth },
        );
      });
    } finally {
      await page.keyboard.up(modifier);
    }

    await control({ writeLive: `${Array.from({ length: rows + 1 }, (_, i) => `agent-pad-${i}`).join("\r\n")}\r\n` });
    await page.waitForFunction((last) => (document.querySelector(".xterm-rows")?.textContent || "").includes(last), `agent-pad-${rows}`);
    await delay(120);
    await probeSurface("scrollback", ".persea-unified-scroll .persea-unified-history__row");

    // Activating the second half of a cut row opens the whole path at its line.
    const cutPoint = await page.evaluate(({ needle, cellW }) => {
      const row = [...document.querySelectorAll(".persea-unified-scroll .persea-unified-history__row")].find((el) => (el.textContent || "").includes("# col_count"));
      const box = row.getBoundingClientRect();
      return { x: box.left + (row.textContent.indexOf(needle) + 1.5) * cellW, y: box.top + box.height / 2 };
    }, { needle: longMatch.slice(outputRoom), cellW });
    const [cutTab] = await Promise.all([
      context.waitForEvent("page", { timeout: 5_000 }),
      (async () => {
        await page.keyboard.down(modifier);
        try {
          await page.mouse.click(cutPoint.x, cutPoint.y);
        } finally {
          await page.keyboard.up(modifier);
        }
      })(),
    ]);
    await verifyOpenedTab(cutTab, `${previewBase}?path=${encodeURIComponent(longFile)}&line=1328`, page, originalUrl, `${ENGINE} cut grep row`);

    await page.locator(".persea-unified-quick-actions").click();
    await page.locator(".persea-unified-sheet__tile", { hasText: "Reader split" }).click();
    await page.locator(".persea-unified-reader").waitFor({ state: "visible" });
    await delay(120);
    await probeSurface("reader split", ".persea-unified-reader .persea-unified-history__row");
    await page.locator(".persea-unified-reader__close").click();
    await page.locator(".persea-unified-reader").waitFor({ state: "hidden" });

    await page.locator(".persea-unified-select-context").click();
    await page.locator(".persea-unified-select").waitFor({ state: "visible" });
    await delay(120);
    await probeSurface("frozen select", ".persea-unified-select__row");

    checkConsole(`agent tool output ${ENGINE}`);
    console.log(`terminal links ${ENGINE}: agent tool output PASS`);
  } finally {
    await context.close();
  }
}

async function tallAgentMobileTapAndTailCase(browser, fixture, api, control) {
  const cols = 64;
  const rows = 60;
  await control({
    reset: true,
    adopted: true,
    sessionState: "open",
    geometryA: { columns: cols, rows },
    holdModeGrant: true,
    filePreviewUrl: `${fixture.origin}/__fixture/file-preview`,
  });
  const context = await browser.newContext({
    viewport: { width: 390, height: 664 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
    ignoreHTTPSErrors: true,
  });
  const page = await context.newPage();
  watch(page, `tall-agent-mobile-${ENGINE}`);
  try {
    // Seed a 14px explicit terminal font preference for this session scope so the
    // 60-row live grid is genuinely taller than the phone viewport (~1020px > ~610px),
    // plus a testable visualViewport keyboard inset double for real iOS dismiss transitions.
    await page.addInitScript((scope) => {
      try {
        window.localStorage.setItem("persea-terminal.font.sessions.v1", JSON.stringify([[scope, 14]]));
      } catch { /* ignore */ }
      const real = window.visualViewport;
      if (real) {
        let inset = 0;
        const view = {
          get width() { return real.width; },
          get height() { return Math.max(0, real.height - inset); },
          get offsetLeft() { return real.offsetLeft; },
          get offsetTop() { return real.offsetTop; },
          get pageLeft() { return real.pageLeft; },
          get pageTop() { return real.pageTop; },
          get scale() { return real.scale; },
          addEventListener: (t, l, o) => real.addEventListener(t, l, o),
          removeEventListener: (t, l, o) => real.removeEventListener(t, l, o),
          dispatchEvent: (e) => real.dispatchEvent(e),
        };
        Object.defineProperty(window, "visualViewport", { configurable: true, get: () => view });
        window.__setTestKeyboardInset = (px) => {
          inset = Math.max(0, Number(px) || 0);
          real.dispatchEvent(new Event("resize"));
          window.dispatchEvent(new Event("resize"));
          return view.height;
        };
      }
    }, fixture.draftScope);
    // Build 120 lines of scrollback + a full 60-row TUI screen with input cursor on 1-based row 58
    // (0-based row 57, inside the input box above 2 footer rows: bottom border + status bar).
    const historyLines = Array.from({ length: 120 }, (_, i) => `history-line-${String(i + 1).padStart(3, "0")}`);
    const screenLines = Array.from({ length: rows - 4 }, (_, i) => `agent-output-row-${String(i + 1).padStart(2, "0")}`);
    screenLines.push(
      "╭──────────────────────────────────────────────────────────────╮",
      "│ > ask-agent-input-zone                                       │",
      "╰──────────────────────────────────────────────────────────────╯",
      "  /srv/workspace/packages/core/src/app.ts  ·  model: opus",
    );
    // Move cursor to row 58 (1-based: 0-based row 57, inside the input box above footer rows).
    const payload = `${historyLines.join("\r\n")}\r\n${screenLines.join("\r\n")}\u001b[58;5H`;
    // Stream backlog BEFORE MODE grant so applyFontSize + backlog coalescing + applyMode sync are exercised.
    await openTerminal(page, fixture, api);
    await control({ writeLive: payload });
    await page.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent || "").includes("ask-agent-input-zone"));
    await control({ releaseMode: true });
    await delay(160);

    // 1. Session load MUST land all the way at maximumTop so the input box + footer are visible
    //    without manual scrolling, and the "↓ Bottom" pill stays hidden.
    const loadMetrics = await page.evaluate(() => {
      const scroller = document.querySelector(".persea-unified-scroll");
      const screen = document.querySelector(".xterm-screen");
      const jumpBtn = document.querySelector(".persea-unified-scroll-bottom");
      const rowsEls = [...document.querySelectorAll(".xterm-rows > div")];
      const inputEl = rowsEls.find((r) => (r.textContent || "").includes("ask-agent-input-zone"));
      const footerEl = rowsEls.find((r) => (r.textContent || "").includes("model: opus"));
      const sr = scroller?.getBoundingClientRect();
      const ir = inputEl?.getBoundingClientRect();
      const fr = footerEl?.getBoundingClientRect();
      const maxTop = scroller ? Math.max(0, scroller.scrollHeight - scroller.clientHeight) : 0;
      return {
        scrollTop: scroller ? Math.round(scroller.scrollTop) : -1,
        maxTop: Math.round(maxTop),
        gridTallerThanViewport: Boolean(screen && scroller && screen.getBoundingClientRect().height > scroller.clientHeight + 20),
        inputVisible: Boolean(sr && ir && ir.top >= sr.top && ir.bottom <= sr.bottom + 2),
        footerVisible: Boolean(sr && fr && fr.top >= sr.top && fr.bottom <= sr.bottom + 2),
        jumpHidden: Boolean(jumpBtn && jumpBtn.hidden),
        inputPt: ir ? { x: ir.left + 80, y: ir.top + ir.height / 2 } : null,
      };
    });
    check(loadMetrics.gridTallerThanViewport, `${ENGINE} tall-agent: expected 60-row grid taller than phone viewport`, loadMetrics);
    check(loadMetrics.scrollTop >= loadMetrics.maxTop - 2, `${ENGINE} tall-agent: initial backlog load stopped short of bottom`, loadMetrics);
    check(loadMetrics.inputVisible && loadMetrics.footerVisible, `${ENGINE} tall-agent: input box and footer must be visible on load`, loadMetrics);
    check(loadMetrics.jumpHidden, `${ENGINE} tall-agent: Jump to bottom pill must stay hidden at tail`, loadMetrics);
    check(loadMetrics.inputPt, `${ENGINE} tall-agent: missing input zone coordinates`, loadMetrics);

    // 2. Single tap on the input zone immediately summons keyboard (focuses xterm textarea).
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    await delay(50);
    await page.touchscreen.tap(loadMetrics.inputPt.x, loadMetrics.inputPt.y);
    await eventually(async () => {
      const focused = await page.evaluate(() => Boolean(document.activeElement?.classList.contains("xterm-helper-textarea")));
      check(focused, `${ENGINE} tall-agent: single tap on input zone did not focus xterm textarea`);
    });

    // 3a. Hardware-keyboard / no-prior-dismissal guard: tapping while textarea is focused
    //     without an observed software keyboard close must NOT bounce blur+focus.
    await delay(850);
    await page.evaluate(() => {
      const ta = document.querySelector(".xterm-helper-textarea");
      window.__staleFocusEvents = [];
      if (ta) {
        ta.addEventListener("blur", () => window.__staleFocusEvents.push("blur"));
        ta.addEventListener("focus", () => window.__staleFocusEvents.push("focus"));
      }
    });
    await page.touchscreen.tap(loadMetrics.inputPt.x, loadMetrics.inputPt.y);
    await delay(80);
    const noSpuriousCycle = await page.evaluate(() => ({
      events: window.__staleFocusEvents || [],
      focused: Boolean(document.activeElement?.classList.contains("xterm-helper-textarea")),
    }));
    check(
      noSpuriousCycle.focused && noSpuriousCycle.events.length === 0,
      `${ENGINE} tall-agent: tapping focused textarea without prior keyboard close must not spuriously blur+focus`,
      noSpuriousCycle,
    );

    // 3b. Stale-focus iOS Safari recovery: software keyboard opens then closes while textarea
    //     keeps focus -> next tap on input zone cycles blur+focus synchronously.
    await page.evaluate(() => { window.__setTestKeyboardInset?.(280); });
    await delay(60);
    await page.evaluate(() => {
      window.__setTestKeyboardInset?.(0);
      window.__staleFocusEvents = [];
    });
    await delay(850);
    await page.touchscreen.tap(loadMetrics.inputPt.x, loadMetrics.inputPt.y);
    await eventually(async () => {
      const ev = await page.evaluate(() => ({
        events: window.__staleFocusEvents || [],
        focused: Boolean(document.activeElement?.classList.contains("xterm-helper-textarea")),
      }));
      check(
        ev.focused && ev.events.includes("blur") && ev.events.includes("focus"),
        `${ENGINE} tall-agent: stale-focused textarea after keyboard dismissal did not cycle blur+focus`,
        ev,
      );
    });

    // 4a. Tap immediately after a scroll (arresting a momentum fling) must NOT pop keyboard.
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      const scroller = document.querySelector(".persea-unified-scroll");
      if (scroller) scroller.scrollTop = Math.max(0, scroller.scrollTop - 24);
    });
    await delay(30);
    const shiftedInputPt = await page.evaluate(() => {
      const scroller = document.querySelector(".persea-unified-scroll");
      const sr = scroller?.getBoundingClientRect();
      const rowsEls = [...document.querySelectorAll(".xterm-rows > div")];
      const inputEl = rowsEls.find((r) => (r.textContent || "").includes("ask-agent-input-zone"));
      const ir = inputEl?.getBoundingClientRect();
      return ir && sr ? { x: ir.left + 80, y: ir.top + ir.height / 2, irTop: ir.top, irBottom: ir.bottom, srBottom: sr.bottom } : null;
    });
    check(shiftedInputPt && shiftedInputPt.irBottom <= shiftedInputPt.srBottom, `${ENGINE} tall-agent: shifted input zone must stay inside viewport`, shiftedInputPt);
    await page.touchscreen.tap(shiftedInputPt.x, shiftedInputPt.y);
    await delay(60);
    const focusedDuringFlingStop = await page.evaluate(() => Boolean(document.activeElement?.classList.contains("xterm-helper-textarea")));
    check(!focusedDuringFlingStop, `${ENGINE} tall-agent: immediate fling-arrest tap must not summon keyboard`);

    // 4b. After scroll settles (>250ms), tapping the visible input zone while slightly scrolled up
    //     STILL summons keyboard cleanly.
    await delay(270);
    await page.touchscreen.tap(shiftedInputPt.x, shiftedInputPt.y);
    await eventually(async () => {
      const focused = await page.evaluate(() => Boolean(document.activeElement?.classList.contains("xterm-helper-textarea")));
      check(focused, `${ENGINE} tall-agent: tapping visible input zone after slight scroll settled must summon keyboard`, shiftedInputPt);
    });

    // 5. Scrolled deep into scrollback history -> tapping history does NOT summon keyboard,
    //    "↓ Bottom" pill appears, touch tap jumps to bottom without keyboard, and keyboard
    //    activation restores terminal focus.
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      const scroller = document.querySelector(".persea-unified-scroll");
      if (scroller) scroller.scrollTop = 120;
    });
    await page.locator(".persea-unified-scroll-bottom:not([hidden])").waitFor({ state: "visible", timeout: 2_000 });
    await delay(270);
    const histTapPt = await page.evaluate(() => {
      const scroller = document.querySelector(".persea-unified-scroll");
      const box = scroller?.getBoundingClientRect();
      return box ? { x: box.left + 60, y: box.top + 140 } : null;
    });
    await page.touchscreen.tap(histTapPt.x, histTapPt.y);
    await delay(100);
    const focusedOnHistory = await page.evaluate(() => Boolean(document.activeElement?.classList.contains("xterm-helper-textarea")));
    check(!focusedOnHistory, `${ENGINE} tall-agent: tapping scrollback history must not summon keyboard`);

    const jumpBox = await page.locator(".persea-unified-scroll-bottom").boundingBox();
    check(jumpBox && jumpBox.width >= 44 && jumpBox.height >= 40, `${ENGINE} tall-agent: Jump to bottom pill must have touch-friendly size`, jumpBox);
    await page.touchscreen.tap(jumpBox.x + jumpBox.width / 2, jumpBox.y + jumpBox.height / 2);
    await page.locator(".persea-unified-scroll-bottom").waitFor({ state: "hidden", timeout: 2_000 });
    const afterJump = await page.evaluate(() => {
      const scroller = document.querySelector(".persea-unified-scroll");
      const maxTop = scroller ? Math.max(0, scroller.scrollHeight - scroller.clientHeight) : 0;
      return {
        scrollTop: scroller ? Math.round(scroller.scrollTop) : -1,
        maxTop: Math.round(maxTop),
        focused: Boolean(document.activeElement?.classList.contains("xterm-helper-textarea")),
      };
    });
    check(afterJump.scrollTop >= afterJump.maxTop - 2, `${ENGINE} tall-agent: Jump to bottom pill did not scroll to bottom`, afterJump);
    check(!afterJump.focused, `${ENGINE} tall-agent: touch tap on Jump to bottom pill must not unexpectedly raise keyboard`, afterJump);

    // Keyboard activation of focused "↓ Bottom" pill must restore focus to terminal instead of <body>.
    await page.evaluate(() => {
      const scroller = document.querySelector(".persea-unified-scroll");
      if (scroller) scroller.scrollTop = 120;
    });
    await page.locator(".persea-unified-scroll-bottom:not([hidden])").waitFor({ state: "visible", timeout: 2_000 });
    await page.locator(".persea-unified-scroll-bottom").focus();
    await page.keyboard.press("Enter");
    await page.locator(".persea-unified-scroll-bottom").waitFor({ state: "hidden", timeout: 2_000 });
    const focusedAfterKeyJump = await page.evaluate(() => Boolean(document.activeElement?.classList.contains("xterm-helper-textarea")));
    check(focusedAfterKeyJump, `${ENGINE} tall-agent: keyboard activation of Jump to bottom pill must restore focus to terminal`);

    // 6. Probe A: after `clear` with prompt at row 0 on a 60-row grid, tapping the blank area
    //    near the visible bottom must summon the keyboard.
    await control({ writeLive: "\u001b[2J\u001b[Hprompt-after-clear$ " });
    await page.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent || "").includes("prompt-after-clear$"));
    await delay(270);
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    const probeAPt = await page.evaluate(() => {
      const scroller = document.querySelector(".persea-unified-scroll");
      const sr = scroller?.getBoundingClientRect();
      return sr ? { x: sr.left + 80, y: sr.bottom - 60 } : null;
    });
    await page.touchscreen.tap(probeAPt.x, probeAPt.y);
    await eventually(async () => {
      const focused = await page.evaluate(() => Boolean(document.activeElement?.classList.contains("xterm-helper-textarea")));
      check(focused, `${ENGINE} tall-agent Probe A: tapping blank area below top prompt after clear must summon keyboard`);
    });

    // 7. Probe B: entering an alt-screen app when normal prompt was at bottom must open at TOP,
    //    never scrolled down to the bottom of the alt screen.
    const bottomPrompt = `${Array.from({ length: rows }, (_, i) => `fill-row-${i + 1}`).join("\r\n")}\u001b[${rows};1H`;
    await control({ writeLive: bottomPrompt });
    await page.waitForFunction((r) => (document.querySelector(".xterm-rows")?.textContent || "").includes(`fill-row-${r}`), rows);
    await delay(100);
    await control({ writeLive: "\u001b[?1049h\u001b[2J\u001b[HALT-SCREEN-TOP-BAR\r\nalt-body-line\u001b[1;1H" });
    await page.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent || "").includes("ALT-SCREEN-TOP-BAR"));
    await delay(120);
    const probeB = await page.evaluate(() => {
      const scroller = document.querySelector(".persea-unified-scroll");
      const topRow = [...document.querySelectorAll(".xterm-rows > div")].find((r) => (r.textContent || "").includes("ALT-SCREEN-TOP-BAR"));
      const sr = scroller?.getBoundingClientRect();
      const tr = topRow?.getBoundingClientRect();
      return {
        scrollTop: scroller ? Math.round(scroller.scrollTop) : -1,
        topVisible: Boolean(sr && tr && tr.top >= sr.top - 1 && tr.bottom <= sr.bottom + 1),
      };
    });
    check(probeB.scrollTop <= 2 && probeB.topVisible, `${ENGINE} tall-agent Probe B: alt-screen app must open at top`, probeB);
    await control({ writeLive: "\u001b[?1049l" });
    await page.waitForFunction(() => !(document.querySelector(".xterm-rows")?.textContent || "").includes("ALT-SCREEN-TOP-BAR"));
    await delay(80);

    // 8. Probe C: hidden cursor (CSI ? 25 l) parked at row 0 on a populated screen must NOT
    //    turn read-only row 2 into an input zone.
    const probeCLines = Array.from({ length: 24 }, (_, i) => `probe-c-output-${String(i + 1).padStart(2, "0")}`);
    await control({ writeLive: `\u001b[2J\u001b[H${probeCLines.join("\r\n")}\u001b[?25l\u001b[1;1H` });
    await page.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent || "").includes("probe-c-output-24"));
    await delay(270);
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    const probeCPt = await page.evaluate(() => {
      const el = [...document.querySelectorAll(".xterm-rows > div")].find((r) => (r.textContent || "").includes("probe-c-output-03"));
      const rect = el?.getBoundingClientRect();
      return rect ? { x: rect.left + 60, y: rect.top + rect.height / 2 } : null;
    });
    check(probeCPt, `${ENGINE} tall-agent Probe C: missing row 3 coords`);
    await page.touchscreen.tap(probeCPt.x, probeCPt.y);
    await delay(80);
    const probeCFocused = await page.evaluate(() => Boolean(document.activeElement?.classList.contains("xterm-helper-textarea")));
    check(!probeCFocused, `${ENGINE} tall-agent Probe C: tapping read-only row 2 near hidden cursor parked at row 0 must not summon keyboard`);

    // 9. Probe E: fresh mid-screen agent layout with hidden cursor and blank rows below;
    //    tapping the input row above the footer must summon the keyboard.
    const probeELines = [
      ...Array.from({ length: 14 }, (_, i) => `probe-e-banner-${String(i + 1).padStart(2, "0")}`),
      "╭──────────────────────────────────────────────╮",
      "│ > probe-e-fresh-input                        │",
      "╰──────────────────────────────────────────────╯",
      "  status: ready · model: opus",
    ];
    await control({ writeLive: `\u001b[2J\u001b[H${probeELines.join("\r\n")}\u001b[?25l\u001b[20;1H` });
    await page.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent || "").includes("probe-e-fresh-input"));
    await delay(270);
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    const probeEPt = await page.evaluate(() => {
      const el = [...document.querySelectorAll(".xterm-rows > div")].find((r) => (r.textContent || "").includes("probe-e-fresh-input"));
      const rect = el?.getBoundingClientRect();
      return rect ? { x: rect.left + 60, y: rect.top + rect.height / 2 } : null;
    });
    check(probeEPt, `${ENGINE} tall-agent Probe E: missing input row coords`);
    await page.touchscreen.tap(probeEPt.x, probeEPt.y);
    await eventually(async () => {
      const focused = await page.evaluate(() => Boolean(document.activeElement?.classList.contains("xterm-helper-textarea")));
      check(focused, `${ENGINE} tall-agent Probe E: tapping input row in mid-screen agent layout must summon keyboard`);
    });
    await control({ writeLive: "\u001b[?25h" });

    // 10. Tight horizontal bounds: when rendered terminal width fits inside viewport with < 16px
    //     horizontal slack, side padding compresses cleanly and no phantom horizontal scrollbar appears.
    const screenWidth = await page.evaluate(() => {
      const screen = document.querySelector(".xterm-screen");
      return screen ? screen.getBoundingClientRect().width : 0;
    });
    check(screenWidth > 100, `${ENGINE} tall-agent horizontal: invalid screenWidth`, { screenWidth });
    const tightViewportW = Math.ceil(screenWidth) + 4;
    await page.setViewportSize({ width: tightViewportW, height: 664 });
    await delay(160);
    const horizMetrics = await page.evaluate(() => {
      const scroller = document.querySelector(".persea-unified-scroll");
      const host = document.querySelector(".persea-unified-xterm");
      const style = host ? getComputedStyle(host) : null;
      return {
        clientWidth: scroller ? scroller.clientWidth : 0,
        scrollWidth: scroller ? scroller.scrollWidth : 0,
        scrollLeft: scroller ? scroller.scrollLeft : -1,
        padLeft: style ? Number.parseFloat(style.paddingLeft) : -1,
      };
    });
    check(
      horizMetrics.scrollWidth <= horizMetrics.clientWidth && horizMetrics.scrollLeft === 0,
      `${ENGINE} tall-agent horizontal: fitting terminal grid must not trigger phantom horizontal scrollbar`,
      { tightViewportW, screenWidth, horizMetrics },
    );
    check(
      horizMetrics.padLeft >= 0 && horizMetrics.padLeft < 8,
      `${ENGINE} tall-agent horizontal: tight fit should compress horizontal padding below 8px`,
      { tightViewportW, screenWidth, horizMetrics },
    );

    // 10b. Reader Split padding alignment: opening Reader Split while horizontal padding is
    //      compressed must carry the same --persea-unified-pad-x onto the Reader backdrop so
    //      the final columns are never clipped by stale 8px fallback padding.
    await page.locator(".persea-unified-quick-actions").click();
    await page.locator(".persea-unified-sheet__tile", { hasText: "Reader split" }).click();
    await page.locator(".persea-unified-reader").waitFor({ state: "visible" });
    await delay(100);
    const readerAlign = await page.evaluate(() => {
      const readerHistory = document.querySelector(".persea-unified-reader .persea-unified-history");
      const readerRows = document.querySelector(".persea-unified-reader .persea-unified-history__rows");
      const screen = document.querySelector(".xterm-screen");
      const style = readerHistory ? getComputedStyle(readerHistory) : null;
      return {
        readerPadLeft: style ? Number.parseFloat(style.paddingLeft) : -1,
        readerRowsWidth: readerRows ? readerRows.getBoundingClientRect().width : 0,
        screenWidth: screen ? screen.getBoundingClientRect().width : 0,
      };
    });
    check(
      readerAlign.readerPadLeft === horizMetrics.padLeft
      && readerAlign.readerRowsWidth >= readerAlign.screenWidth - 1.5,
      `${ENGINE} tall-agent reader alignment: Reader Split must inherit compressed padX without clipping final columns`,
      { horizMetrics, readerAlign },
    );
    await page.locator(".persea-unified-reader__close").click();
    await page.locator(".persea-unified-reader").waitFor({ state: "hidden" });

    // 10c. CSS zoom equal-extent horizontal bounds: at zoom=1.1 where screen and viewport
    //      measure identical quantized widths, independent floor/ceil rounding must not
    //      create phantom horizontal overflow.
    const exactZoomW = Math.ceil(screenWidth * 1.1);
    await page.setViewportSize({ width: exactZoomW, height: 664 });
    await page.evaluate(() => { document.documentElement.style.zoom = "1.1"; });
    await delay(180);
    const zoomHoriz = await page.evaluate(() => {
      const scroller = document.querySelector(".persea-unified-scroll");
      const screen = document.querySelector(".xterm-screen");
      const sr = scroller?.getBoundingClientRect();
      const xr = screen?.getBoundingClientRect();
      return {
        clientWidth: scroller ? scroller.clientWidth : 0,
        scrollWidth: scroller ? scroller.scrollWidth : 0,
        scrollerRectW: sr ? sr.width : 0,
        screenRectW: xr ? xr.width : 0,
      };
    });
    await page.evaluate(() => { document.documentElement.style.zoom = ""; });
    await page.setViewportSize({ width: 390, height: 664 });
    await delay(120);
    check(
      zoomHoriz.scrollWidth <= zoomHoriz.clientWidth,
      `${ENGINE} tall-agent CSS zoom horizontal: equal zoomed extents must not trigger phantom horizontal scroll`,
      zoomHoriz,
    );

    // 11. Backlog scroll-up preservation: if the operator scrolls up while history backlog is
    //     streaming before MODE grant, releasing MODE must preserve their scrolled-up position.
    // Close page 1 before resetting the fixture so page 1 does not receive a 410 on reset.
    await page.close();
    await control({
      reset: true,
      adopted: true,
      sessionState: "open",
      geometryA: { columns: cols, rows },
      holdModeGrant: true,
      filePreviewUrl: `${fixture.origin}/__fixture/file-preview`,
    });
    const page2 = await context.newPage();
    watch(page2, `tall-agent-backlog-scroll-${ENGINE}`);
    try {
      await openTerminal(page2, fixture, api);
      const chunk1 = `${Array.from({ length: 140 }, (_, i) => `backlog-scroll-a-${String(i + 1).padStart(3, "0")}`).join("\r\n")}\r\n`;
      await control({ writeLive: chunk1 });
      await page2.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent || "").includes("backlog-scroll-a-140"));
      await delay(120);
      await page2.evaluate(() => {
        const scroller = document.querySelector(".persea-unified-scroll");
        if (scroller) scroller.scrollTop = 90;
      });
      await delay(80);
      await control({ writeLive: "backlog-tail-after-scroll\r\n" });
      await control({ releaseMode: true });
      await page2.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent || "").includes("backlog-tail-after-scroll"));
      await delay(150);
      const preserved = await page2.evaluate(() => {
        const scroller = document.querySelector(".persea-unified-scroll");
        const maxTop = scroller ? Math.max(0, scroller.scrollHeight - scroller.clientHeight) : 0;
        return { scrollTop: scroller ? Math.round(scroller.scrollTop) : -1, maxTop: Math.round(maxTop) };
      });
      check(
        preserved.scrollTop < preserved.maxTop - 200 && Math.abs(preserved.scrollTop - 90) <= 60,
        `${ENGINE} tall-agent backlog: user scroll up during backlog must be preserved on MODE`,
        preserved,
      );
    } finally {
      await page2.close();
    }

    checkConsole(`tall-agent-mobile ${ENGINE}`);
    console.log(`terminal links ${ENGINE}: tall-agent-mobile PASS`);
  } finally {
    await context.close();
  }
}

async function hardeningRegressionsCase(browser, fixture, api, control, snapshot) {
  const cols = 64;
  const rows = 60;
  await control({
    reset: true,
    adopted: true,
    sessionState: "open",
    geometryA: { columns: cols, rows },
    filePreviewUrl: `${fixture.origin}/__fixture/file-preview`,
    fileBrowserRealms: "local",
    panePathA: "/srv/workspace",
    fileStatEntries: { "/srv/workspace": "dir", "/srv/workspace/src/app.ts": "file" },
  });
  const context = await browser.newContext({
    viewport: { width: 390, height: 664 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
    ignoreHTTPSErrors: true,
  });
  const page = await context.newPage();
  watch(page, `hardening-regressions-${ENGINE}`);
  try {
    await page.addInitScript((scope) => {
      try {
        window.localStorage.setItem("persea-terminal.font.sessions.v1", JSON.stringify([[scope, 14]]));
      } catch { /* ignore */ }
      const real = window.visualViewport;
      if (real) {
        let inset = 0;
        const view = {
          get width() { return real.width; },
          get height() { return Math.max(0, real.height - inset); },
          get offsetLeft() { return real.offsetLeft; },
          get offsetTop() { return real.offsetTop; },
          get pageLeft() { return real.pageLeft; },
          get pageTop() { return real.pageTop; },
          get scale() { return real.scale; },
          addEventListener: (t, l, o) => real.addEventListener(t, l, o),
          removeEventListener: (t, l, o) => real.removeEventListener(t, l, o),
          dispatchEvent: (e) => real.dispatchEvent(e),
        };
        Object.defineProperty(window, "visualViewport", { configurable: true, get: () => view });
        window.__setTestKeyboardInset = (px) => {
          inset = Math.max(0, Number(px) || 0);
          real.dispatchEvent(new Event("resize"));
          window.dispatchEvent(new Event("resize"));
          return view.height;
        };
      }
    }, fixture.draftScope);

    // Open through Dashboard so the session arrives with verified identity and pane_path.
    await page.goto(`${fixture.origin}/`);
    const openBtn = page.locator(".session-open-action").first();
    await openBtn.waitFor({ state: "visible" });
    await openBtn.click();
    await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent?.includes("fixture-live"));

    // 1. P1 #5: Hidden cursor parked BELOW populated content (18 populated rows, cursor at row 60)
    //    must keep populated rows 0..17 visible rather than scrolling down into blank rows.
    const partialLines = Array.from({ length: 18 }, (_, i) => `hidden-below-row-${String(i + 1).padStart(2, "0")}`);
    await control({ writeLive: `\u001b[2J\u001b[H${partialLines.join("\r\n")}\u001b[?25l\u001b[60;1H` });
    await page.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent || "").includes("hidden-below-row-18"));
    await delay(140);
    const hiddenBelow = await page.evaluate(() => {
      const scroller = document.querySelector(".persea-unified-scroll");
      const sr = scroller?.getBoundingClientRect();
      const rowsEls = [...document.querySelectorAll(".xterm-rows > div")];
      const r1 = rowsEls.find((r) => (r.textContent || "").includes("hidden-below-row-01"))?.getBoundingClientRect();
      const r18 = rowsEls.find((r) => (r.textContent || "").includes("hidden-below-row-18"))?.getBoundingClientRect();
      return {
        scrollTop: scroller ? Math.round(scroller.scrollTop) : -1,
        r1Visible: Boolean(sr && r1 && r1.top >= sr.top - 2 && r1.bottom <= sr.bottom + 2),
        r18Visible: Boolean(sr && r18 && r18.top >= sr.top - 2 && r18.bottom <= sr.bottom + 2),
      };
    });
    check(
      hiddenBelow.r1Visible && hiddenBelow.r18Visible,
      `${ENGINE} hardening P1#5: hidden cursor parked at row 60 must not scroll past 18 populated rows into blank tail`,
      hiddenBelow,
    );

    // 2. P2 #16: CSI ? 25 l followed by ESC c (RIS) leaves cursor hidden in xterm 6.0.0;
    //    tracker must NOT flip cursor visibility back to true and misclassify row 2 as an input zone.
    const risLines = Array.from({ length: 24 }, (_, i) => `ris-row-${String(i + 1).padStart(2, "0")}`);
    await control({ writeLive: `\u001b[?25l\u001bc${risLines.join("\r\n")}\u001b[1;1H` });
    await page.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent || "").includes("ris-row-24"));
    await delay(270);
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    const risRow3Pt = await page.evaluate(() => {
      const el = [...document.querySelectorAll(".xterm-rows > div")].find((r) => (r.textContent || "").includes("ris-row-03"));
      const r = el?.getBoundingClientRect();
      return r ? { x: r.left + 60, y: r.top + r.height / 2 } : null;
    });
    check(risRow3Pt, `${ENGINE} hardening P2#16: missing ris-row-03 coords`);
    await page.touchscreen.tap(risRow3Pt.x, risRow3Pt.y);
    await delay(80);
    const risFocused = await page.evaluate(() => Boolean(document.activeElement?.classList.contains("xterm-helper-textarea")));
    check(!risFocused, `${ENGINE} hardening P2#16: ESC c after CSI ?25l must preserve hidden cursor state`);
    await control({ writeLive: "\u001b[?25h" });

    // Populate scrollback + full 60-row screen with prompt containing a valid relative path `src/app.ts:2`.
    const histLines = Array.from({ length: 80 }, (_, i) => `hardening-hist-${String(i + 1).padStart(3, "0")}`);
    const bodyLines = Array.from({ length: rows - 3 }, (_, i) => `hardening-body-${String(i + 1).padStart(2, "0")}`);
    bodyLines.push(
      "plain-live-mouse-target-row",
      "> edit src/app.ts:2 now",
      "  status: ready",
    );
    await control({ writeLive: `\u001b[2J\u001b[H${histLines.join("\r\n")}\r\n${bodyLines.join("\r\n")}\u001b[59;4H` });
    await page.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent || "").includes("src/app.ts:2"));
    await delay(140);

    // 3. P1 #4: Under DECSET 1000+1006, scrolling 24px and tapping 45ms later (inside 250ms fling window)
    //    must STILL deliver SGR mouse press/release bytes to the TUI!
    await control({ writeLive: "\u001b[?1000h\u001b[?1006h" });
    await delay(60);
    await page.evaluate(() => {
      const scroller = document.querySelector(".persea-unified-scroll");
      if (scroller) scroller.scrollTop = Math.max(0, scroller.scrollTop - 24);
    });
    await delay(45);
    const mousePt = await page.evaluate(() => {
      const el = [...document.querySelectorAll(".xterm-rows > div")].find((r) => (r.textContent || "").includes("plain-live-mouse-target-row"));
      const r = el?.getBoundingClientRect();
      return r ? { x: r.left + 40, y: r.top + r.height / 2 } : null;
    });
    check(mousePt, `${ENGINE} hardening P1#4: missing mouse target row`);
    const inputsBeforeMouse = (await snapshot()).attachments.at(-1).inputs.length;
    await page.touchscreen.tap(mousePt.x, mousePt.y);
    await eventually(async () => {
      const sent = (await snapshot()).attachments.at(-1).inputs.slice(inputsBeforeMouse).join("");
      check(sent.includes("\u001b[<0;"), `${ENGINE} hardening P1#4: 250ms fling guard must not swallow live SGR mouse clicks`, { sent });
    });
    await control({ writeLive: "\u001b[?1000l\u001b[?1006l" });
    await delay(60);
    await page.evaluate(() => {
      const scroller = document.querySelector(".persea-unified-scroll");
      if (scroller) scroller.scrollTop = scroller.scrollHeight;
    });
    await delay(270);

    // 4. P2 #12: Rapid taps spaced 300ms apart after keyboard dismissal must NOT push out
    //    the 800ms stale-focus recovery window indefinitely.
    const promptPt = await page.evaluate(() => {
      const el = [...document.querySelectorAll(".xterm-rows > div")].find((r) => (r.textContent || "").includes("plain-live-mouse-target-row"));
      const r = el?.getBoundingClientRect();
      return r ? { x: r.left + 40, y: r.top + r.height / 2 } : null;
    });
    check(promptPt, `${ENGINE} hardening P2#12: missing prompt point`);
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    await page.touchscreen.tap(promptPt.x, promptPt.y);
    await eventually(async () => {
      const f = await page.evaluate(() => Boolean(document.activeElement?.classList.contains("xterm-helper-textarea")));
      check(f, `${ENGINE} hardening P2#12: initial summon failed`);
    });
    await page.evaluate(() => { window.__setTestKeyboardInset?.(280); });
    await delay(50);
    await page.evaluate(() => {
      window.__setTestKeyboardInset?.(0);
      const ta = document.querySelector(".xterm-helper-textarea");
      window.__p212Events = [];
      if (ta) {
        ta.addEventListener("blur", () => window.__p212Events.push("blur"));
        ta.addEventListener("focus", () => window.__p212Events.push("focus"));
      }
    });
    // Two throttled taps inside 800ms window (~250ms and ~500ms since initial summon).
    await delay(250);
    await page.touchscreen.tap(promptPt.x, promptPt.y);
    await delay(250);
    await page.touchscreen.tap(promptPt.x, promptPt.y);
    await delay(50);
    const earlyEvents = await page.evaluate(() => window.__p212Events || []);
    check(earlyEvents.length === 0, `${ENGINE} hardening P2#12: taps within 800ms must stay debounced`, earlyEvents);
    // One more 350ms wait puts elapsed > 900ms since initial summon (only 400ms since last throttled tap!):
    // recovery MUST fire now instead of being indefinitely postponed!
    await delay(350);
    await page.touchscreen.tap(promptPt.x, promptPt.y);
    await eventually(async () => {
      const ev = await page.evaluate(() => ({
        events: window.__p212Events || [],
        focused: Boolean(document.activeElement?.classList.contains("xterm-helper-textarea")),
      }));
      check(
        ev.focused && ev.events.includes("blur") && ev.events.includes("focus"),
        `${ENGINE} hardening P2#12: throttled taps must not postpone 800ms stale-focus recovery indefinitely`,
        ev,
      );
    });

    // 5. P2 #13: (a) Horizontal scroll updates fling suppression; (b) scroll arriving while a
    //    touch is held down suppresses release focus instead of leaking compat mousedown.
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      const scroller = document.querySelector(".persea-unified-scroll");
      if (scroller && scroller.scrollWidth > scroller.clientWidth + 10) {
        scroller.scrollLeft = 18;
      }
    });
    await delay(40);
    const canHorizScroll = await page.evaluate(() => {
      const s = document.querySelector(".persea-unified-scroll");
      return Boolean(s && s.scrollLeft >= 10);
    });
    if (canHorizScroll) {
      await page.touchscreen.tap(promptPt.x, promptPt.y);
      await delay(60);
      const focusedAfterHorizScroll = await page.evaluate(() => Boolean(document.activeElement?.classList.contains("xterm-helper-textarea")));
      check(!focusedAfterHorizScroll, `${ENGINE} hardening P2#13: horizontal scroll must engage 250ms fling suppression`);
      await page.evaluate(() => {
        const s = document.querySelector(".persea-unified-scroll");
        if (s) s.scrollLeft = 0;
      });
    }
    await delay(270);
    if (ENGINE === "chromium") {
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });
      const cdp = await context.newCDPSession(page);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: promptPt.x, y: promptPt.y, radiusX: 1, radiusY: 1, force: 1 }] });
      await delay(20);
      await page.evaluate(() => {
        const s = document.querySelector(".persea-unified-scroll");
        if (s) s.scrollTop = Math.max(0, s.scrollTop - 6);
      });
      await delay(20);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await delay(100);
      const focusedAfterHeldScroll = await page.evaluate(() => Boolean(document.activeElement?.classList.contains("xterm-helper-textarea")));
      check(!focusedAfterHeldScroll, `${ENGINE} hardening P2#13: scroll during a held touch must suppress release focus`);
      await page.evaluate(() => {
        const s = document.querySelector(".persea-unified-scroll");
        if (s) s.scrollTop = s.scrollHeight;
      });
      await delay(270);
    }

    // 6. P2 #15: Overlapping font update + immediate user scroll preserves newer reading position.
    await page.locator(".persea-unified-quick-actions").click();
    await page.locator(".persea-unified-sheet").waitFor({ state: "visible" });
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll(".persea-unified-sheet button")].find((b) => (b.textContent || "").trim() === "A+");
      const scroller = document.querySelector(".persea-unified-scroll");
      if (btn) btn.click();
      if (scroller) scroller.scrollTop = 160;
    });
    await delay(180);
    const afterFontScroll = await page.evaluate(() => {
      const scroller = document.querySelector(".persea-unified-scroll");
      const maxTop = scroller ? Math.max(0, scroller.scrollHeight - scroller.clientHeight) : 0;
      return { scrollTop: scroller ? Math.round(scroller.scrollTop) : -1, maxTop: Math.round(maxTop) };
    });
    check(
      afterFontScroll.scrollTop < afterFontScroll.maxTop - 200 && Math.abs(afterFontScroll.scrollTop - 160) <= 90,
      `${ENGINE} hardening P2#15: immediate user scroll after font update must not snap back to tail`,
      afterFontScroll,
    );
    // Restore 14px font, close sheet, and scroll back to tail.
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll(".persea-unified-sheet button")].find((b) => (b.textContent || "").trim() === "A-");
      if (btn) btn.click();
    });
    await page.keyboard.press("Escape");
    await page.evaluate(() => {
      const scroller = document.querySelector(".persea-unified-scroll");
      if (scroller) scroller.scrollTop = scroller.scrollHeight;
    });
    await delay(270);

    // 7. P1 #2: Valid relative file link near prompt remains reachable after >3s pane-path aging.
    //    Wait past PANE_PATH_ACTIVATION_MAX_AGE_MS (3000ms), then tap `src/app.ts:2`:
    //    first tap warms background pane-path + /api/files/stat while summoning keyboard;
    //    subsequent tap opens the action pill cleanly!
    await delay(3_150);
    const statBefore = (await snapshot()).counters.fileStat || 0;
    const relPt = await page.evaluate(() => {
      const el = [...document.querySelectorAll(".xterm-rows > div")].find((r) => (r.textContent || "").includes("src/app.ts:2"));
      if (!el) return null;
      const text = el.textContent || "";
      const idx = text.indexOf("src/app.ts:2");
      const r = el.getBoundingClientRect();
      const colW = r.width / 64;
      return { x: r.left + (idx + 5) * colW, y: r.top + r.height / 2 };
    });
    check(relPt, `${ENGINE} hardening P1#2: missing relative file link coords`);
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    await page.touchscreen.tap(relPt.x, relPt.y);
    await eventually(async () => {
      const statNow = (await snapshot()).counters.fileStat || 0;
      check(statNow > statBefore, `${ENGINE} hardening P1#2: tapping aged relative link near prompt must initiate background stat verification`, { statBefore, statNow });
    });
    await delay(120);
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    await page.touchscreen.tap(relPt.x, relPt.y);
    await page.locator(".persea-unified-link-pill").waitFor({ state: "visible", timeout: 2_500 });
    const pillUrl = await page.locator(".persea-unified-link-pill__url").textContent();
    check(
      (pillUrl || "").includes("src/app.ts"),
      `${ENGINE} hardening P1#2: subsequent tap on warmed relative link near prompt must open action pill`,
      { pillUrl },
    );
    await page.locator(".persea-unified-link-pill__dismiss").click();
    await page.locator(".persea-unified-link-pill").waitFor({ state: "hidden" });

    checkConsole(`hardening-regressions ${ENGINE}`);
  } finally {
    await context.close();
  }

  // 8. Part 1 P2: Native scrollbar + fractional CSS zoom (1.1x / 1.25x / 1.5x) must reconcile
  //    horizontal overflow against actual scroll-container layout with zero spurious scrollbars.
  {
    const zoomCtx = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 1024, height: 768 },
      deviceScaleFactor: 1,
    });
    const zoomPage = await zoomCtx.newPage();
    watch(zoomPage, `hardening-zoom-${ENGINE}`);
    try {
      await control({ reset: true, geometryA: { columns: 80, rows: 30 } });
      await zoomPage.goto(fixture.origin, { waitUntil: "load" });
      await zoomPage.locator(".session-open-action").first().click();
      await zoomPage.waitForSelector(".persea-unified-xterm .xterm-rows", { timeout: 10_000 });
      for (const zoomFactor of [1.1, 1.25, 1.5]) {
        const res = await zoomPage.evaluate(async (z) => {
          document.documentElement.style.zoom = String(z);
          window.dispatchEvent(new Event("resize"));
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const vp = document.querySelector(".persea-unified-scroll");
          const stage = document.querySelector(".persea-unified-stage");
          const xterm = document.querySelector(".persea-unified-xterm");
          return {
            zoom: z,
            clientWidth: vp?.clientWidth ?? 0,
            scrollWidth: vp?.scrollWidth ?? 0,
            overflowX: stage?.dataset.overflowX ?? "",
            xtermWidth: xterm?.getBoundingClientRect().width ?? 0,
          };
        }, zoomFactor);
        if (res.xtermWidth <= res.clientWidth + 0.5) {
          check(
            res.scrollWidth <= res.clientWidth,
            `${ENGINE} hardening zoom ${zoomFactor}x: spurious horizontal scrollbar when grid fits viewport`,
            res,
          );
        }
      }
      await zoomPage.evaluate(() => { document.documentElement.style.zoom = ""; });
      // 9. P2 Open-link sheet action style-aware veto: selecting a flush-margin
      //    underlined URL followed by unstyled `passed.` must NOT enable Open
      //    link for `…/pull/137passed`, whereas a genuinely continuous wrapped
      //    underlined URL across two rows DOES enable Open link.
      const prUrl = "https://github.com/example-org/example-terminal-repo-demo/pull/137";
      const wrapPrefix = "https://example.com/wrapped-link-prefix-for-open-link-tile/";
      const wrapTail = "tail-segment-42";
      const cols = await zoomPage.evaluate(() => document.querySelectorAll(".xterm-rows > div")[0]?.textContent?.length || 80);
      const padPr = " ".repeat(Math.max(0, cols - prUrl.length - 1));
      const padWrap = " ".repeat(Math.max(0, cols - wrapPrefix.length));
      await control({
        writeLive: `\r\n${padWrap}\u001b[4m${wrapPrefix}\r\n${wrapTail}\u001b[24m\r\n${padPr}\u001b[4m${prUrl}\u001b[24m\r\n  passed.\r\n`,
      });
      await zoomPage.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent || "").includes("passed."));
      await zoomPage.locator(".persea-unified-select-context").click();
      await zoomPage.locator(".persea-unified-select").waitFor({ state: "visible" });
      const selectRangeBetween = async (startNeedle, endNeedle) => {
        await zoomPage.evaluate(([s, e]) => {
          const rows = [...document.querySelectorAll(".persea-unified-select__row")];
          const first = rows.find((el) => (el.textContent || "").includes(s));
          const second = rows.find((el) => (el.textContent || "").includes(e));
          if (!first || !second) throw new Error(`select rows missing for ${s} -> ${e}`);
          const range = document.createRange();
          const firstStart = Math.max(0, (first.textContent || "").indexOf(s));
          const firstText = first.firstChild?.nodeType === Node.TEXT_NODE ? first.firstChild : first;
          const findTextNode = (node, offset) => {
            const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
            let rem = offset;
            let cur = walker.nextNode();
            while (cur) {
              const len = cur.nodeValue?.length ?? 0;
              if (rem <= len) return { node: cur, offset: rem };
              rem -= len;
              cur = walker.nextNode();
            }
            return { node, offset: 0 };
          };
          const startPos = firstText === first ? findTextNode(first, firstStart) : { node: firstText, offset: firstStart };
          range.setStart(startPos.node, startPos.offset);
          range.setEnd(second, second.childNodes.length);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
          document.dispatchEvent(new Event("selectionchange"));
        }, [startNeedle, endNeedle]);
      };
      // Positive control: continuous underlined wrap enables Open link with full URL
      await selectRangeBetween("https://example.com/wrapped-link-prefix", "tail-segment-42");
      await zoomPage.locator('[aria-label="Quick actions"]').click();
      await zoomPage.locator(".persea-unified-sheet").waitFor({ state: "visible" });
      const genuineOpenLink = await zoomPage.evaluate(() => {
        const tiles = [...document.querySelectorAll(".persea-unified-sheet__tile")];
        const tile = tiles.find((el) => (el.textContent || "").includes("Open link"));
        return {
          visible: Boolean(tile && !tile.hidden && getComputedStyle(tile).display !== "none"),
          title: tile?.title ?? "",
        };
      });
      check(
        genuineOpenLink.visible && genuineOpenLink.title.includes(`${wrapPrefix}${wrapTail}`),
        `${ENGINE} Open-link sheet tile must enable for genuinely continuous wrapped URL`,
        genuineOpenLink,
      );
      await zoomPage.locator('[aria-label="Quick actions"]').click();
      await zoomPage.locator(".persea-unified-sheet").waitFor({ state: "hidden" });
      if (!(await zoomPage.locator(".persea-unified-select").isVisible())) {
        await zoomPage.locator(".persea-unified-select-context").click();
        await zoomPage.locator(".persea-unified-select").waitFor({ state: "visible" });
      }
      // Negative check: style-discontinuous URL + unstyled `passed.` must veto Open link
      await selectRangeBetween("https://github.com/example-org/", "passed.");
      await zoomPage.locator('[aria-label="Quick actions"]').click();
      await zoomPage.locator(".persea-unified-sheet").waitFor({ state: "visible" });
      const vetoedOpenLink = await zoomPage.evaluate(() => {
        const tiles = [...document.querySelectorAll(".persea-unified-sheet__tile")];
        const tile = tiles.find((el) => (el.textContent || "").includes("Open link"));
        return {
          visible: Boolean(tile && !tile.hidden && getComputedStyle(tile).display !== "none"),
          title: tile?.title ?? "",
        };
      });
      check(
        !vetoedOpenLink.visible,
        `${ENGINE} Open-link sheet tile must veto style-discontinuous multi-line selection`,
        vetoedOpenLink,
      );
      // A triple click on a URL row takes the line break with it: still one link.
      await zoomPage.locator('[aria-label="Quick actions"]').click();
      await zoomPage.locator(".persea-unified-sheet").waitFor({ state: "hidden" });
      if (await zoomPage.locator(".persea-unified-select").isVisible()) {
        await zoomPage.locator(".persea-unified-select-context").click();
        await zoomPage.locator(".persea-unified-select").waitFor({ state: "hidden" });
      }
      const tripleUrl = "https://example.com/triple-click-row";
      await control({ writeLive: `\r\n${tripleUrl}\r\nnext line\r\n` });
      await zoomPage.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent || "").includes("triple-click-row"));
      await zoomPage.locator(".persea-unified-select-context").click();
      await zoomPage.locator(".persea-unified-select").waitFor({ state: "visible" });
      await selectRangeBetween(tripleUrl, "triple-click-row");
      await zoomPage.evaluate(() => {
        const range = window.getSelection().getRangeAt(0).cloneRange();
        const row = range.startContainer.parentElement.closest(".persea-unified-select__row");
        range.setEnd(row.nextElementSibling, 0);
        window.getSelection().removeAllRanges();
        window.getSelection().addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
      });
      await zoomPage.locator('[aria-label="Quick actions"]').click();
      await zoomPage.locator(".persea-unified-sheet").waitFor({ state: "visible" });
      const tripleOpenLink = await zoomPage.evaluate(() => {
        const tile = [...document.querySelectorAll(".persea-unified-sheet__tile")].find((el) => (el.textContent || "").includes("Open link"));
        return { visible: Boolean(tile && !tile.hidden && getComputedStyle(tile).display !== "none"), title: tile?.title ?? "", selection: window.getSelection()?.toString() ?? "" };
      });
      check(
        tripleOpenLink.visible && tripleOpenLink.title.includes(tripleUrl),
        `${ENGINE} Open-link sheet tile must stay available when the selection includes the line break`,
        tripleOpenLink,
      );
      checkConsole(`hardening-zoom ${ENGINE}`);
    } finally {
      await zoomCtx.close();
    }
  }

  // Finding #9: Empty highlights avoid layout geometry reads on ordinary mouse
  // moves, and modifier-hover coalesces per rAF and reuses cached cell results
  // across repeated moves over the same cell while invalidating on cell move,
  // scroll, and new terminal output.
  if (ENGINE === "chromium") {
    await control({ reset: true, switchSessions: false });
    const perfCtx = await browser.newContext({ viewport: { width: 1200, height: 760 }, ignoreHTTPSErrors: true });
    try {
      const perfPage = await perfCtx.newPage();
      watch(perfPage, "hover-perf");
      await openTerminal(perfPage, fixture, api);
      const urlA = "https://example.com/cache-alpha";
      const urlB = "https://example.com/cache-beta";
      await control({ writeLive: `\x1b[2J\x1b[H${urlA}   ${urlB}\r\n` });
      await perfPage.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent || "").includes("cache-beta"));

      // Measure cell coordinates for urlA and urlB on row 0.
      const pts = await perfPage.evaluate(() => {
        const screen = document.querySelector(".xterm-screen");
        const rect = screen.getBoundingClientRect();
        const cols = 80;
        const rows = 24;
        const cellW = rect.width / cols;
        const cellH = rect.height / rows;
        return {
          a: { x: rect.left + cellW * 10 + cellW * 0.3, y: rect.top + cellH * 0.5 },
          b: { x: rect.left + cellW * 42 + cellW * 0.3, y: rect.top + cellH * 0.5 },
        };
      });

      // 1. Plain mousemove (no modifier, empty highlights) must do 0 scrollRange geometry reads.
      await perfPage.evaluate(() => {
        const range = document.querySelector(".persea-unified-scroll-range");
        const orig = range.getBoundingClientRect.bind(range);
        window.__rangeRectReads = 0;
        range.getBoundingClientRect = () => {
          window.__rangeRectReads += 1;
          return orig();
        };
        const liveLinks = document.querySelector(".persea-unified-live-links");
        const origReplace = liveLinks.replaceChildren.bind(liveLinks);
        window.__liveLinkRebuilds = 0;
        liveLinks.replaceChildren = (...nodes) => {
          window.__liveLinkRebuilds += 1;
          return origReplace(...nodes);
        };
      });
      for (let i = 0; i < 20; i += 1) {
        await perfPage.mouse.move(pts.a.x + (i % 3) * 0.5, pts.a.y);
      }
      await perfPage.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const plainReads = await perfPage.evaluate(() => window.__rangeRectReads);
      check(plainReads === 0, "plain mousemove with empty highlights must perform 0 scrollRange geometry reads", { plainReads });

      // 2. Ctrl-hover over urlA: first move resolves & highlights once, then 15
      //    sub-cell mousemoves across frames reuse the cached cell result with 0
      //    additional live-link rebuilds or scrollRange geometry reads.
      await perfPage.keyboard.down("Control");
      try {
        await perfPage.mouse.move(pts.a.x, pts.a.y);
        await eventually(async () => {
          const st = await perfPage.evaluate(() => ({
            hover: document.querySelector(".persea-unified-terminal")?.dataset.linkHover ?? "",
            target: document.querySelector(".persea-unified-link-status")?.dataset.linkTarget ?? "",
          }));
          check(st.hover === "true" && st.target === urlA, "initial Ctrl-hover resolves urlA", st);
        });
        await perfPage.evaluate(() => {
          window.__rangeRectReads = 0;
          window.__liveLinkRebuilds = 0;
        });
        // Same cell with sub-pixel jitter across multiple frames -> cache hits every time!
        for (let i = 0; i < 12; i += 1) {
          await perfPage.mouse.move(pts.a.x + (i % 2) * 0.25, pts.a.y + (i % 2) * 0.25);
          if (i % 4 === 3) {
            await perfPage.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
          }
        }
        await perfPage.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        const sameCell = await perfPage.evaluate(() => ({
          reads: window.__rangeRectReads,
          rebuilds: window.__liveLinkRebuilds,
          target: document.querySelector(".persea-unified-link-status")?.dataset.linkTarget ?? "",
        }));
        check(
          sameCell.reads === 0 && sameCell.rebuilds === 0 && sameCell.target === urlA,
          "repeated Ctrl-hover over unchanged cell must reuse cache with 0 geometry reads and 0 highlight rebuilds",
          sameCell,
        );

        // 3. Moving to a different cell (urlB) invalidates and resolves urlB.
        await perfPage.mouse.move(pts.b.x, pts.b.y);
        await eventually(async () => {
          const target = await perfPage.evaluate(() => document.querySelector(".persea-unified-link-status")?.dataset.linkTarget ?? "");
          check(target === urlB, "moving to a different cell must invalidate hover cache and resolve urlB", { target });
        });

        // 4. Terminal output overwriting row 0 invalidates hover cache ON THE
        //    EXACT SAME CELL (pts.b, without moving to a different cell)!
        const urlC = "https://example.com/cache-gamma";
        await control({ writeLive: `\x1b[H\x1b[2K${urlC}   ${urlC}` });
        await perfPage.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent || "").includes("cache-gamma"));
        await perfPage.mouse.move(pts.b.x + 0.25, pts.b.y);
        await eventually(async () => {
          const target = await perfPage.evaluate(() => document.querySelector(".persea-unified-link-status")?.dataset.linkTarget ?? "");
          check(target === urlC, "new terminal output must invalidate hover cache on the exact same cell and resolve urlC", { target });
        });

        // 5. Scrolling history into view invalidates hover cache cleanly!
        const fillerLines = Array.from({ length: 30 }, (_, i) => `scroll-pad-${i}`).join("\r\n");
        const urlHist = "https://example.com/cache-scrolled";
        await control({ writeLive: `\x1b[2J\x1b[H${urlHist}\r\n${fillerLines}\r\n` });
        await perfPage.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent || "").includes("scroll-pad-29"));
        await perfPage.evaluate(() => {
          const scroller = document.querySelector(".persea-unified-scroll");
          if (scroller) scroller.scrollTop = 0;
        });
        await delay(80);
        await perfPage.mouse.move(pts.a.x, pts.a.y);
        await eventually(async () => {
          const target = await perfPage.evaluate(() => document.querySelector(".persea-unified-link-status")?.dataset.linkTarget ?? "");
          check(target === urlHist, "scrolling to top must invalidate hover cache and resolve history urlHist", { target });
        });
      } finally {
        await perfPage.keyboard.up("Control");
      }
      checkConsole("hover-perf");
    } finally {
      await perfCtx.close();
    }
  }
  console.log(`terminal links ${ENGINE}: hardening-regressions PASS`);
}

async function main() {
  const fixture = await startFixture(UI, { tls: true });
  const browser = await launch();
  try {
    const api = await playwright.request.newContext({ baseURL: fixture.origin, ignoreHTTPSErrors: true });
    const control = async (body) => (await api.post("/__fixture/control", { data: body })).json();
    const snapshot = async () => (await api.get("/__fixture/control")).json();
    try {
      if (ENGINE === "chromium") {
        await desktopSingleTerminalCase(browser, fixture, api, control, snapshot);
        await workspaceReaderAndFrozenSelectCase(browser);
      }
      await fileLinksCase(browser, fixture, api, control);
      await agentToolOutputCase(browser, fixture, api, control);
      await touchFlowCase(browser, fixture, api, control, snapshot);
      await tallAgentMobileTapAndTailCase(browser, fixture, api, control);
      await hardeningRegressionsCase(browser, fixture, api, control, snapshot);
      console.log(`TERMINAL_LINKS_BROWSER_PASS engine=${ENGINE}`);
    } finally {
      await api.dispose();
    }
  } finally {
    await browser.close();
    await fixture.close();
  }
}

main().catch((error) => {
  console.error(error?.stack || error);
  process.exit(1);
});
