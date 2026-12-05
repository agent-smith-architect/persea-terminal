"use strict";

// Terminal output search end-to-end browser gate (Chromium + WebKit over TLS).
// Verifies:
//   1. Plain Ctrl+F passes straight through to the PTY (\x06) and NEVER opens Find.
//   2. Ctrl+Shift+F opens the floating Find capsule with zero layout/viewport shift
//      and zero tmux resize frames.
//   3. Matches span scrollback history + live screen + soft-wrapped lines, step
//      backward/forward (Shift+Enter / Enter), jump native scroll cleanly into
//      scrollback, and render virtualized highlights in both TerminalHistoryBackdrop
//      and liveSearchLayer (distinguishing active vs inactive matches).
//   4. Case-sensitive (Aa) and regex (.*) toggles work live, including graceful
//      invalid-regex reporting without console/page errors.
//   5. Escape closes Find, clears all highlights, and returns focus to xterm.
//   6. Light theme (Rosé Pine Dawn) & phone touch layout (Quick Actions -> Find,
//      >= 44 px touch targets, >= 16 px input font size, stays within viewport).

const path = require("node:path");
const playwright = require(process.env.PERSEA_PLAYWRIGHT_MODULE || "playwright");
const { startFixture } = require("./unified_reopen_fixture.cjs");

const UI = path.resolve(__dirname, "..");
const ENGINE = process.env.PERSEA_SEARCH_ENGINE || "chromium";
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class SearchFailure extends Error {}
function check(condition, message, detail) {
  if (!condition) {
    throw new SearchFailure(`TERMINAL_SEARCH[${ENGINE}] ${message}${detail === undefined ? "" : `: ${JSON.stringify(detail)}`}`);
  }
}

async function eventually(block, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await block();
    } catch (error) {
      if (!(error instanceof SearchFailure) || Date.now() > deadline) throw error;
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
  check(consoleMessages.length === 0, `${stage}: console/CSP errors`, consoleMessages.splice(0));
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

async function main() {
  const fixture = await startFixture(UI, { tls: true });
  const browser = await launch();
  try {
    const api = await playwright.request.newContext({ baseURL: fixture.origin, ignoreHTTPSErrors: true });
    const control = async (body) => (await api.post("/__fixture/control", { data: body })).json();
    const snapshot = async () => (await api.get("/__fixture/control")).json();
    try {
    // --- 1. Desktop flow -----------------------------------------------------
    {
      const context = await browser.newContext({
        viewport: { width: 1180, height: 760 },
        ignoreHTTPSErrors: true,
      });
      const page = await context.newPage();
      watch(page, "desktop");
      await openTerminal(page, fixture, api);

      // Push 65 lines so early lines live deep in scrollback history, plus a
      // soft-wrapped line spanning two 80-col rows, plus case-variant matches.
      const lines = ["\r\n"];
      lines.push("HIST-NEEDLE-UPPER needle-alpha line-00\r\n");
      for (let i = 1; i <= 55; i += 1) {
        if (i === 12) lines.push("scrollback-mid NEEDLE-ALPHA case-test\r\n");
        else if (i === 25) lines.push(`${"x".repeat(74)}wrappedneedle_tail\r\n`);
        else lines.push(`filler-scrollback-row-${String(i).padStart(2, "0")}\r\n`);
      }
      lines.push("live-bottom needle-alpha end-marker\r\n");
      lines.push("regex-code status=503 ready\r\n");
      await control({ writeLive: lines.join("") });
      await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent?.includes("regex-code status=503"));

      const baseline = await page.evaluate(() => {
        const scroller = document.querySelector(".persea-unified-scroll");
        return {
          height: scroller.getBoundingClientRect().height,
          scrollTop: scroller.scrollTop,
          scrollHeight: scroller.scrollHeight,
        };
      });
      const resizesBefore = (await snapshot()).attachments.at(-1).resizes.length;

      // Focus terminal and press plain Ctrl+F -> MUST send \x06 to PTY, NOT open Find!
      await page.locator(".xterm-helper-textarea").focus();
      const inputsBeforeCtrlF = (await snapshot()).attachments.at(-1).inputs.length;
      await page.keyboard.press("Control+f");
      await eventually(async () => {
        const inputs = (await snapshot()).attachments.at(-1).inputs.slice(inputsBeforeCtrlF);
        check(inputs.includes("\x06"), "plain Ctrl+F did not reach PTY as 0x06", inputs);
      });
      check(await page.locator(".persea-unified-search").isHidden(), "plain Ctrl+F wrongly opened Find bar");

      // Ctrl+Shift+F opens Find bar without resizing viewport or tmux.
      await page.keyboard.press("Control+Shift+F");
      const searchBar = page.locator(".persea-unified-search");
      const searchInput = page.locator(".persea-unified-search__input");
      const searchCount = page.locator(".persea-unified-search__count");
      await searchBar.waitFor({ state: "visible" });
      check(await page.evaluate(() => document.activeElement?.classList.contains("persea-unified-search__input")), "Ctrl+Shift+F did not focus search input");

      const afterOpenHeight = await page.evaluate(() => document.querySelector(".persea-unified-scroll").getBoundingClientRect().height);
      check(Math.abs(afterOpenHeight - baseline.height) < 1, "Find bar shifted viewport height", { baseline: baseline.height, afterOpenHeight });
      check((await snapshot()).attachments.at(-1).resizes.length === resizesBefore, "Find bar triggered tmux resize", { resizesBefore, after: (await snapshot()).attachments.at(-1).resizes.length });

      // Type "needle-alpha" -> 3 matches (2 in scrollback, 1 on live screen).
      // Initial match prefers the visible live match (3 / 3).
      await searchInput.fill("needle-alpha");
      await eventually(async () => {
        const count = (await searchCount.textContent())?.trim();
        check(count === "3 / 3", "expected 3 / 3 initial match", count);
      });
      await eventually(async () => {
        const liveMarks = await page.locator(".persea-unified-live-search .persea-unified-search-mark--active").count();
        check(liveMarks === 1, "expected 1 active highlight on live screen", liveMarks);
      });

      // Shift+Enter steps backward into scrollback history (2 / 3), scrolls up,
      // and paints the active highlight inside TerminalHistoryBackdrop.
      await searchInput.press("Shift+Enter");
      await eventually(async () => {
        const count = (await searchCount.textContent())?.trim();
        check(count === "2 / 3", "Shift+Enter did not step to 2 / 3", count);
      });
      await eventually(async () => {
        const metrics = await page.evaluate(() => ({
          scrollTop: document.querySelector(".persea-unified-scroll").scrollTop,
          historyActive: document.querySelectorAll(".persea-unified-history__search .persea-unified-search-mark--active").length,
        }));
        check(metrics.scrollTop < baseline.scrollTop - 50, "Shift+Enter did not scroll into history", { metrics, baseline });
        check(metrics.historyActive === 1, "active match highlight missing in history backdrop", metrics);
      });

      // Another Shift+Enter jumps to match 1 / 3 at top of scrollback.
      await searchInput.press("Shift+Enter");
      await eventually(async () => {
        check((await searchCount.textContent())?.trim() === "1 / 3", "expected 1 / 3");
      });

      // Case-sensitive toggle (Aa): "needle-alpha" matches 2 of 3 (row 0 and live bottom, skipping NEEDLE-ALPHA).
      await page.locator('.persea-unified-search__toggle[title="Match case"]').click();
      await eventually(async () => {
        const count = (await searchCount.textContent())?.trim();
        check(count === "1 / 2" || count === "2 / 2", "case-sensitive toggle did not narrow to 2 matches", count);
      });
      await page.locator('.persea-unified-search__toggle[title="Match case"]').click();

      // Soft-wrapped match spanning 2 rows paints 2 active segments.
      await searchInput.fill("wrappedneedle_tail");
      await eventually(async () => {
        check((await searchCount.textContent())?.trim() === "1 / 1", "wrapped match not found");
        const activeSegs = await page.locator(".persea-unified-history__search .persea-unified-search-mark--active").count();
        check(activeSegs === 2, "soft-wrapped match should paint 2 row segments", activeSegs);
      });

      // Regex toggle (.*): valid regex matches status=503, invalid regex fails gracefully.
      await page.locator('.persea-unified-search__toggle[title="Use regular expression"]').click();
      await searchInput.fill("status=[45]\\d{2}");
      await eventually(async () => {
        check((await searchCount.textContent())?.trim() === "1 / 1", "regex match failed");
      });
      await searchInput.fill("[unclosed");
      await eventually(async () => {
        check((await searchCount.textContent())?.trim() === "Invalid regex", "invalid regex notice missing");
        check((await searchBar.getAttribute("data-search-invalid")) === "true", "data-search-invalid missing");
      });
      await page.locator('.persea-unified-search__toggle[title="Use regular expression"]').click();

      // Light theme (Rosé Pine Dawn): Find capsule renders cleanly inside viewport.
      await searchInput.fill("needle-alpha");
      await page.evaluate(() => {
        const shell = document.querySelector(".persea-unified-terminal");
        if (shell) shell.dataset.theme = "rose-pine-dawn";
      });
      const lightBox = await searchBar.boundingBox();
      check(lightBox && lightBox.x >= 0 && lightBox.x + lightBox.width <= 1180, "Find bar overflowed desktop viewport", lightBox);

      // Escape closes Find, clears all highlights, and returns focus to xterm.
      await searchInput.focus();
      await searchInput.press("Escape");
      await eventually(async () => {
        check(await searchBar.isHidden(), "Escape did not hide Find bar");
        const totalMarks = await page.locator(".persea-unified-search-mark").count();
        check(totalMarks === 0, "Escape left stale highlight marks", totalMarks);
        const focusedTerminal = await page.evaluate(() => document.activeElement?.classList.contains("xterm-helper-textarea"));
        check(focusedTerminal === true, "Escape did not return focus to terminal");
      });

      checkConsole("desktop");
      await context.close();
    }

    // --- 2. Touch / phone flow (Quick Actions -> Find) -----------------------
    {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
        deviceScaleFactor: 2,
        ignoreHTTPSErrors: true,
      });
      const page = await context.newPage();
      watch(page, "phone");
      await openTerminal(page, fixture, api);

      await page.locator(".persea-unified-quick-actions").click();
      const findTile = page.locator(".persea-unified-sheet__tile").filter({ has: page.locator(".persea-unified-sheet__label", { hasText: "Find" }) });
      await findTile.waitFor({ state: "visible" });
      await findTile.click();

      const searchBar = page.locator(".persea-unified-search");
      await searchBar.waitFor({ state: "visible" });
      const metrics = await page.evaluate(() => {
        const bar = document.querySelector(".persea-unified-search").getBoundingClientRect();
        const input = document.querySelector(".persea-unified-search__input");
        const buttons = Array.from(document.querySelectorAll(".persea-unified-search__btn")).map((b) => b.getBoundingClientRect());
        return {
          bar,
          inputFontPx: Number.parseFloat(getComputedStyle(input).fontSize),
          minBtnW: Math.min(...buttons.map((b) => b.width)),
          minBtnH: Math.min(...buttons.map((b) => b.height)),
        };
      });
      check(metrics.bar.left >= 0 && metrics.bar.right <= 390, "Find bar overflowed 390px phone width", metrics.bar);
      check(metrics.inputFontPx >= 16, "phone Find input < 16px (causes iOS zoom)", metrics.inputFontPx);
      check(metrics.minBtnW >= 44 && metrics.minBtnH >= 44, "phone Find buttons < 44px touch target", metrics);

      await page.locator('.persea-unified-search__close').click();
      await eventually(async () => check(await searchBar.isHidden(), "phone Close button did not hide Find bar"));

      checkConsole("phone");
      await context.close();
    }

    // --- 3. Composer scroll-lock while reading history (desktop) -------------
    {
      const context = await browser.newContext({
        viewport: { width: 1180, height: 760 },
        ignoreHTTPSErrors: true,
      });
      const page = await context.newPage();
      watch(page, "composer-scroll-lock");
      await openTerminal(page, fixture, api);

      const lines = ["\r\n"];
      for (let i = 1; i <= 90; i += 1) {
        lines.push(`history-anchor-line-${String(i).padStart(3, "0")} payload-sample\r\n`);
      }
      await control({ writeLive: lines.join("") });
      await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent?.includes("history-anchor-line-090"));

      const readMetrics = () => page.evaluate(() => {
        const scroller = document.querySelector(".persea-unified-scroll");
        const rows = document.querySelector(".xterm-rows");
        const textarea = document.querySelector(".attachment-page__composer-textarea");
        return {
          scrollTop: scroller.scrollTop,
          maximumTop: Math.max(0, scroller.scrollHeight - scroller.clientHeight),
          clientHeight: scroller.clientHeight,
          fontSize: rows ? Number.parseFloat(getComputedStyle(rows).fontSize) : 0,
          textareaHeight: textarea ? textarea.getBoundingClientRect().height : 0,
        };
      });

      // Scroll up deep into history (`followingTail === false`).
      await eventually(async () => {
        const m = await readMetrics();
        check(m.maximumTop > 400, "expected ample scrollback history", m);
      });
      await page.evaluate(() => {
        const scroller = document.querySelector(".persea-unified-scroll");
        scroller.scrollTop = 180;
      });
      await delay(150);
      const before = await readMetrics();
      check(Math.abs(before.scrollTop - 180) <= 2, "precondition: failed to scroll into history", before);

      // Open composer from toolbar: must NOT yank scroll to bottom or refit font.
      const toggle = page.locator(".persea-unified-composer-toggle");
      const textarea = page.locator(".attachment-page__composer-textarea");
      await toggle.click();
      await textarea.waitFor({ state: "visible" });
      await delay(250);
      const afterOpen = await readMetrics();
      check(Math.abs(afterOpen.scrollTop - before.scrollTop) <= 2, "opening composer moved scrolled-up terminal view", { before, afterOpen });
      check(Math.abs(afterOpen.fontSize - before.fontSize) <= 0.05, "opening composer refit desktop terminal font", { before, afterOpen });

      // Blur and re-click composer textarea: focus reveal must NOT yank to bottom.
      await page.evaluate(() => { document.activeElement?.blur?.(); });
      await delay(100);
      await textarea.click();
      await delay(250);
      const afterRefocus = await readMetrics();
      check(Math.abs(afterRefocus.scrollTop - before.scrollTop) <= 2, "focusing composer moved scrolled-up terminal view", { before, afterRefocus });

      // Type 6 lines so composer auto-grows taller in-flow: must NOT move scroll or font.
      const initialTextareaHeight = afterRefocus.textareaHeight;
      await page.keyboard.type("draft line 1");
      for (let n = 2; n <= 6; n += 1) {
        await page.keyboard.press("Enter");
        await page.keyboard.type(`draft line ${n}`);
      }
      await delay(250);
      const afterGrow = await readMetrics();
      check(afterGrow.textareaHeight > initialTextareaHeight + 20, "composer textarea did not auto-grow", { initialTextareaHeight, afterGrow });
      check(Math.abs(afterGrow.scrollTop - before.scrollTop) <= 2, "auto-growing composer moved scrolled-up terminal view", { before, afterGrow });
      check(Math.abs(afterGrow.fontSize - before.fontSize) <= 0.05, "auto-growing composer refit desktop terminal font", { before, afterGrow });

      // Stream live output while scrolled up and typing more characters on line 6.
      await control({ writeLive: "streaming-bg-1\r\nstreaming-bg-2\r\nstreaming-bg-3\r\n" });
      await page.keyboard.type(" more-text");
      await delay(250);
      const afterStreamAndType = await readMetrics();
      check(Math.abs(afterStreamAndType.scrollTop - before.scrollTop) <= 2, "typing during live output moved scrolled-up terminal view", { before, afterStreamAndType });

      // Shrink composer back to a single line: must NOT move scroll or font.
      await textarea.fill("short single line");
      await delay(250);
      const afterShrink = await readMetrics();
      check(afterShrink.textareaHeight < afterGrow.textareaHeight - 20, "composer textarea did not shrink", { afterGrow, afterShrink });
      check(Math.abs(afterShrink.scrollTop - before.scrollTop) <= 2, "shrinking composer moved scrolled-up terminal view", { before, afterShrink });
      check(Math.abs(afterShrink.fontSize - before.fontSize) <= 0.05, "shrinking composer refit desktop terminal font", { before, afterShrink });

      // Close composer: must still preserve the scrolled-up history view.
      await toggle.click();
      await textarea.waitFor({ state: "hidden" });
      await delay(250);
      const afterClose = await readMetrics();
      check(Math.abs(afterClose.scrollTop - before.scrollTop) <= 2, "closing composer moved scrolled-up terminal view", { before, afterClose });
      check(Math.abs(afterClose.fontSize - before.fontSize) <= 0.05, "closing composer refit desktop terminal font", { before, afterClose });

      // Near-bottom scrolled-up position with a multi-line draft: typing on the last
      // line must NOT momentarily shrink dock height and clamp scrollTop upward.
      await toggle.click();
      await textarea.waitFor({ state: "visible" });
      await textarea.fill("line 1\nline 2\nline 3\nline 4\nline 5");
      await delay(250);
      const nearBottomTarget = await page.evaluate(() => {
        const scroller = document.querySelector(".persea-unified-scroll");
        const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        const target = Math.max(0, maxTop - 40);
        scroller.scrollTop = target;
        return target;
      });
      await delay(150);
      await textarea.click();
      await page.keyboard.type(" typing-without-clamp");
      await delay(250);
      const afterNearBottomType = await readMetrics();
      check(Math.abs(afterNearBottomType.scrollTop - nearBottomTarget) <= 2, "typing in multi-line composer clamped near-bottom scrollTop", { nearBottomTarget, afterNearBottomType });

      // At-the-bottom tail-following invariant: when already following the live
      // tail, growing the composer keeps the bottom prompt visible and typing on
      // a multi-line draft never clamps scrollTop off the bottom.
      await page.evaluate(() => {
        const scroller = document.querySelector(".persea-unified-scroll");
        scroller.scrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      });
      await delay(150);
      await textarea.click();
      await page.keyboard.press("Enter");
      await page.keyboard.type("line 6");
      await page.keyboard.press("Enter");
      await page.keyboard.type("line 7");
      await delay(250);
      const afterTailGrow = await readMetrics();
      check(afterTailGrow.scrollTop >= afterTailGrow.maximumTop - 2, "growing composer while following tail lost bottom live prompt", afterTailGrow);
      await page.keyboard.type(" tail-stay");
      await delay(250);
      const afterTailType = await readMetrics();
      check(afterTailType.scrollTop >= afterTailType.maximumTop - 2, "typing in multi-line composer while following tail lost bottom live prompt", afterTailType);

      checkConsole("composer-scroll-lock");
      await context.close();
    }

    console.log(`terminal search (${ENGINE}): PASS`);
    } finally {
      await api.dispose();
    }
  } finally {
    await browser.close();
    await fixture.close();
  }
}

main().catch((error) => {
  console.error(error && error.stack || error);
  process.exitCode = 1;
});
