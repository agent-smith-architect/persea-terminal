"use strict";

// Terminal position, proven in a real engine. A grid smaller than its space
// sits where the operator's choice puts it; a grid larger on an axis starts at
// that axis's edge and keeps its whole scroll range. With Center, everything
// that reads the projection — history scrolling, follow-tail, anchors, wheel
// and touch scrolling, taps, long-press and the frozen Select surface — still
// maps to the right rows and columns. The choice is made in the real Settings
// control and must reach an open terminal and workspace panes without a reload.
//
// One engine per process: PERSEA_POSITION_ENGINE=chromium|webkit|firefox. All
// run over TLS because WebKit refuses the fixture's Secure cookies on plain http.
// Firefox runs desktop coverage (Playwright Firefox does not support mobile touch
// emulation), keeping the exact strict console and CSP gates intact.

const fs = require("node:fs");
const path = require("node:path");
const playwright = require(process.env.PERSEA_PLAYWRIGHT_MODULE || "playwright");
const { startFixture } = require("./unified_reopen_fixture.cjs");
const { startWorkspaceFixture } = require("./workspace_fixture.cjs");

const UI = path.resolve(process.env.PERSEA_POSITION_UI || path.join(__dirname, ".."));
const ENGINE = process.env.PERSEA_POSITION_ENGINE || "chromium";
const CASE = process.env.PERSEA_POSITION_CASE || "all";
const SHOTS = process.env.PERSEA_POSITION_SCREENSHOTS || "";
const CASES = ["placement", "history", "select", "loading", "live", "workspace", "screenshots"];
if (CASE !== "all" && !CASES.includes(CASE)) throw new Error(`unknown terminal position case: ${CASE}`);
if (CASE === "screenshots" && !SHOTS) throw new Error("the screenshots case needs PERSEA_POSITION_SCREENSHOTS");
// Screenshots are review evidence, not a gate: they run only when asked for.
const enabled = (name) => CASE === name || (CASE === "all" && (name !== "screenshots" || SHOTS !== ""));

const POSITIONS = ["top-center", "top-left", "center"];
const LABELS = { "top-center": "Top center", "top-left": "Top left", center: "Center" };
const VIEWPORTS = ENGINE === "firefox"
  ? [{ name: "desktop", width: 1280, height: 800, touch: false }]
  : [
      { name: "desktop", width: 1280, height: 800, touch: false },
      { name: "phone", width: 390, height: 844, touch: true },
    ];
// At the fixed 14px font: smaller than both viewports, wider, taller, and
// larger on both axes.
const GRIDS = [
  { name: "small", columns: 36, rows: 10 },
  { name: "wide", columns: 200, rows: 10 },
  { name: "tall", columns: 36, rows: 80 },
  { name: "large", columns: 200, rows: 80 },
];
const TOLERANCE = 1;

class PositionFailure extends Error {}
function check(condition, message, detail) {
  if (!condition) throw new PositionFailure(`TERMINAL_POSITION ${message}${detail === undefined ? "" : `: ${JSON.stringify(detail)}`}`);
}
const near = (actual, expected, tolerance = TOLERANCE) => Math.abs(actual - expected) <= tolerance;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Reverse as soon as the wheel has moved a few rows. A compositor can
// coalesce opposite inputs sent in one task or keep moving after this.
async function wheelUntilMoved(page, selector, deltaY) {
  const { before, room } = await page.locator(selector).evaluate((s, delta) => ({
    before: s.scrollTop,
    room: delta < 0 ? s.scrollTop : s.scrollHeight - s.clientHeight - s.scrollTop,
  }), deltaY);
  check(room > 0, "wheel has no room to move", { selector, before, room, deltaY });
  await page.mouse.wheel(0, deltaY);
  await page.waitForFunction(({ selector, before, sign, distance }) =>
    (document.querySelector(selector).scrollTop - before) * sign >= distance,
    { selector, before, sign: Math.sign(deltaY), distance: Math.min(48, room) }, { timeout: 3_000 });
}

// Retries an assertion block until it holds or the deadline passes: placement
// is settled by a reconcile frame after layout, and only the settled state is
// the product's answer. The last failure is the one reported.
async function eventually(block, timeoutMs = 3_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await block();
    } catch (error) {
      if (!(error instanceof PositionFailure) || Date.now() > deadline) throw error;
      await delay(40);
    }
  }
}

const consoleMessages = [];
function watch(page, label) {
  page.on("console", (message) => consoleMessages.push(`${label} ${message.type()}: ${message.text()}`));
  page.on("pageerror", (error) => consoleMessages.push(`${label} pageerror: ${error}`));
  page.on("response", (response) => { if (response.status() >= 400) consoleMessages.push(`${label} HTTP ${response.status()} ${response.url()}`); });
}
function checkConsole(stage) {
  check(consoleMessages.length === 0, `${stage}: console was not clean`, consoleMessages.splice(0));
}

// Everything relative to the scroller's content box: the space the grid has.
function placement() {
  const shell = document.querySelector(".persea-unified-terminal");
  const scroller = shell.querySelector(".persea-unified-scroll");
  const host = shell.querySelector(".persea-unified-xterm");
  const screen = host.querySelector(".xterm-screen");
  const history = scroller.querySelector(".persea-unified-history");
  const box = scroller.getBoundingClientRect();
  const originX = box.left + scroller.clientLeft;
  const originY = box.top + scroller.clientTop;
  const hostBox = host.getBoundingClientRect();
  const screenBox = screen.getBoundingClientRect();
  const padY = Number.parseFloat(getComputedStyle(host).paddingLeft) || 8;
  const historyVisible = Boolean(history && !history.hidden);
  const historyRows = historyVisible
    ? [...history.querySelectorAll(".persea-unified-history__row")].map((row) => {
      const r = row.getBoundingClientRect();
      return {
        row: Number(row.dataset.row ?? -1),
        top: r.top - originY,
        bottom: r.bottom - originY,
        left: r.left - originX,
        x: r.left,
        y: r.top,
        width: r.width,
        height: r.height,
        text: (row.textContent || "").replace(/\u00a0/g, " ").trimEnd(),
      };
    }).sort((a, b) => a.row - b.row)
    : [];
  const liveRows = [...screen.querySelectorAll(".xterm-rows > div")].map((row) => (row.textContent || "").replace(/\u00a0/g, " ").trimEnd());
  const topVisibleHistory = historyRows.find((r) => r.top >= -1) ?? historyRows.find((r) => r.bottom > 1);
  return {
    position: shell.dataset.terminalPosition,
    clientWidth: scroller.clientWidth,
    clientHeight: scroller.clientHeight,
    scrollWidth: scroller.scrollWidth,
    scrollHeight: scroller.scrollHeight,
    scrollLeft: scroller.scrollLeft,
    scrollTop: scroller.scrollTop,
    padY,
    historyVisible,
    historyRows,
    topVisibleHistory,
    host: { left: hostBox.left - originX, top: hostBox.top - originY, width: hostBox.width, height: hostBox.height },
    screen: { x: screenBox.left, y: screenBox.top, width: screenBox.width, height: screenBox.height },
    rows: liveRows,
  };
}
const measure = (page) => page.evaluate(placement);
const scrollTo = (page, { top, left }) => page.evaluate(({ top, left }) => {
  const scroller = document.querySelector(".persea-unified-scroll");
  if (top !== undefined) scroller.scrollTop = top;
  if (left !== undefined) scroller.scrollLeft = left;
}, { top, left });

// Where the grid belongs with the scroller at rest on the tail (no scrollback history).
// Outer transcript vertical padding (padY = 8px) sits outside host above the first row
// and below the last row so history rows meet live row 0 with zero gap.
function expectedRest(m, position) {
  const padY = m.padY ?? 8;
  const freeX = m.clientWidth - m.host.width;
  const outerHeight = m.host.height + 2 * padY;
  const freeY = m.clientHeight - outerHeight;
  return {
    left: freeX > 0 ? (position === "top-left" ? 0 : freeX / 2) : -m.scrollLeft,
    // A grid taller than the space rests on the tail when filled, with its bottom row
    // padY above the bottom edge; scrolling to the top brings its first row padY below the top.
    top: freeY > 0 ? (position === "center" ? Math.floor(freeY / 2) : 0) + padY : m.clientHeight - padY - m.host.height,
  };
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
  const hash = new URLSearchParams({ handle: session.handles.control, mode: "control", history: "1000",
    name: session.name, draft_scope: fixture.draftScope, engine: "unified-dev" });
  // A URL that differs only in its fragment would not load a new document.
  await page.goto("about:blank");
  await page.goto(`${fixture.origin}/terminal?engine=unified-dev#${hash}`);
  await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent?.includes("fixture-live"));
}

async function shot(page, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${ENGINE}-${name}.png`) });
}

// ---------------------------------------------------------------------------
// Placement: every choice, viewport and grid shape, at rest and at both ends
// of each scrollable axis.
async function placementCase(browser, fixture, api, control) {
  for (const viewport of VIEWPORTS) {
    const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height },
      isMobile: viewport.touch, hasTouch: viewport.touch, ignoreHTTPSErrors: true });
    const page = await context.newPage();
    watch(page, `${viewport.name}`);
    try {
      for (const grid of GRIDS) {
        for (const position of POSITIONS) {
          const label = `${viewport.name} ${grid.name} ${grid.columns}x${grid.rows} ${position}`;
          await control({ reset: true, geometryA: { columns: grid.columns, rows: grid.rows }, preferences: { font_size: 14, terminal_position: position } });
          await openTerminal(page, fixture, api);
          const initialMeasure = await measure(page);
          if (initialMeasure.host.height + 2 * initialMeasure.padY > initialMeasure.clientHeight) {
            // A freshly opened taller-than-viewport grid whose cursor sits near row 0 keeps
            // the prompt visible at the top instead of scrolling down into blank trailing rows;
            // filling the screen then advances the tail flush to the bottom row.
            await eventually(async () => {
              const initial = await measure(page);
              check(initial.scrollTop <= 2, `${label}: fresh tall grid scrolled past top cursor into blank rows`, { scrollTop: initial.scrollTop, host: initial.host });
            });
            const fillLines = Array.from({ length: grid.rows }, (_, i) => `tall-row-${String(i + 1).padStart(2, "0")}`).join("\r\n");
            await control({ writeLive: `\x1b[H${fillLines}` });
            await page.waitForFunction((last) => document.querySelector(".xterm-rows")?.textContent?.includes(last), `tall-row-${String(grid.rows).padStart(2, "0")}`);
          }
          const rest = await eventually(async () => {
            const m = await measure(page);
            const want = expectedRest(m, position);
            check(m.position === position, `${label}: shell does not carry the choice`, m.position);
            check(near(m.host.left, want.left), `${label}: grid is not placed horizontally as chosen`, { want, host: m.host, clientWidth: m.clientWidth });
            check(near(m.host.top, want.top), `${label}: grid is not placed vertically as chosen`, { want, host: m.host, clientHeight: m.clientHeight, scrollTop: m.scrollTop });
            return m;
          });
          const narrow = rest.host.width < rest.clientWidth;
          const short = rest.host.height + 2 * rest.padY <= rest.clientHeight;
          if (narrow) check(rest.scrollWidth <= rest.clientWidth, `${label}: a narrower grid made the scroller scroll sideways`, rest);
          if (short) check(rest.scrollHeight <= rest.clientHeight, `${label}: a shorter grid made the scroller scroll`, rest);
          if (!narrow) {
            // A wider grid starts at the left edge and every column is reachable.
            await scrollTo(page, { left: 0 });
            await eventually(async () => {
              const m = await measure(page);
              check(near(m.host.left, 0), `${label}: wider grid does not start at the left edge`, m.host);
            });
            await scrollTo(page, { left: 1e6 });
            await eventually(async () => {
              const m = await measure(page);
              check(m.scrollLeft > 0 && near(m.host.left + m.host.width, m.clientWidth), `${label}: wider grid's last column is out of reach`, { host: m.host, clientWidth: m.clientWidth, scrollLeft: m.scrollLeft, scrollWidth: m.scrollWidth });
            });
            await scrollTo(page, { left: 0 });
          }
          if (!short) {
            // A taller grid starts at the top outer margin and every row is reachable.
            await scrollTo(page, { top: 0 });
            await eventually(async () => {
              const m = await measure(page);
              check(near(m.host.top, m.padY), `${label}: taller grid does not start at the top edge`, { host: m.host, padY: m.padY, scrollTop: m.scrollTop });
            });
            await scrollTo(page, { top: 1e6 });
            await eventually(async () => {
              const m = await measure(page);
              check(m.scrollTop > 0 && near(m.host.top + m.host.height, m.clientHeight - m.padY), `${label}: taller grid's last row is out of reach`, { host: m.host, padY: m.padY, clientHeight: m.clientHeight, scrollTop: m.scrollTop, scrollHeight: m.scrollHeight });
            });
          }
        }
      }
      checkConsole(`placement ${viewport.name}`);
    } finally {
      await context.close();
    }
  }
}

// ---------------------------------------------------------------------------
// Review screenshots, taken only on request: a session with some output on a
// desktop and a phone, and a narrow session in a wide window, for each choice.
// Placement is asserted before each capture.
const SAMPLE = [
  "$ uname -sr", "Linux 6.8.0-146-generic",
  "$ ls", "README.md  deploy  go.mod  internal  ui",
  "$ git log --oneline -3",
  "f17c7aa Put the dashboard first in the session list",
  "11d70fb Check terminal aliases against session inventory",
  "75c8a13 Preserve aliases in seeds and conflict responses",
  "$ ",
].join("\r\n");

async function screenshotCase(browser, fixture, api, control) {
  const shapes = [
    { name: "desktop", width: 1280, height: 800, touch: false, columns: 80, rows: 24 },
    { name: "phone", width: 390, height: 844, touch: true, columns: 40, rows: 20 },
    { name: "wide-window", width: 1920, height: 1080, touch: false, columns: 100, rows: 30 },
  ];
  for (const shape of shapes) {
    const context = await browser.newContext({ viewport: { width: shape.width, height: shape.height },
      isMobile: shape.touch, hasTouch: shape.touch, ignoreHTTPSErrors: true });
    const page = await context.newPage();
    watch(page, `screenshot ${shape.name}`);
    try {
      for (const position of POSITIONS) {
        await control({ reset: true, geometryA: { columns: shape.columns, rows: shape.rows }, preferences: { font_size: 14, terminal_position: position } });
        await openTerminal(page, fixture, api);
        await control({ writeLive: SAMPLE });
        await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent?.includes("75c8a13"));
        await eventually(async () => {
          const m = await measure(page);
          const want = expectedRest(m, position);
          check(near(m.host.left, want.left) && near(m.host.top, want.top), `screenshot ${shape.name} ${position}: grid misplaced`, { want, host: m.host });
        });
        await shot(page, `${shape.name}-${position}`);
      }
      checkConsole(`screenshots ${shape.name}`);
    } finally {
      await context.close();
    }
  }
}

// ---------------------------------------------------------------------------
// History under Center. The transcript is known line by line, so the row the
// projection shows can be checked against the scroll offset exactly.
function transcriptLine(index) {
  if (index === 0) return "fixture-replay";
  if (index === 1) return "fixture-live";
  return `line-${String(index - 1).padStart(3, "0")} abcdefghijklmnopqrstuvwxyz`;
}

async function historyCase(browser, fixture, api, control, snapshot) {
  const ROWS = 12;
  const facts = [];
  for (const viewport of VIEWPORTS) {
    const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height },
      isMobile: viewport.touch, hasTouch: viewport.touch, ignoreHTTPSErrors: true });
    const page = await context.newPage();
    watch(page, `history ${viewport.name}`);
    try {
      await control({ reset: true, geometryA: { columns: 36, rows: ROWS }, preferences: { font_size: 14, terminal_position: "center" } });
      await openTerminal(page, fixture, api);
      let written = 150;
      await control({ writeLive: Array.from({ length: written }, (_, index) => transcriptLine(index + 2)).join("\r\n") + "\r\n" });
      await page.waitForFunction((needle) => document.querySelector(".xterm-rows")?.textContent?.includes(needle), transcriptLine(written + 1).slice(0, 8));
      // Lines 0..written+1 hold text; the cursor waits on the empty line after.
      const baseY = () => written + 3 - ROWS;
      const lineAt = (index) => (index === written + 2 ? "" : transcriptLine(index));

      // The pinned-host full-height projection contract for one scroll offset:
      // xterm stays pinned at baseY, history rows fill the taller screen directly
      // above host with zero gap, and scrolling moves smoothly through history.
      const mapping = async (label) => eventually(async () => {
        const m = await measure(page);
        const cell = m.screen.height / ROWS;
        const historyCount = baseY();
        const historyHeight = historyCount * cell;
        const restY = Math.floor(Math.max(0, m.clientHeight - (m.host.height + 2 * m.padY)) / 2);
        const topPad = Math.max(0, restY - historyHeight);
        const rowZeroY = topPad + m.padY;
        check(restY > cell, `${label}: Center left no extra height to fill with history`, { restY, cell });
        const tail = m.scrollTop >= m.scrollHeight - m.clientHeight - 1;
        const wantHostTop = rowZeroY + historyHeight - m.scrollTop;
        check(near(m.host.top, wantHostTop),
          `${label}: grid is not where the projection puts it`, { hostTop: m.host.top, want: wantHostTop, rowZeroY, historyHeight, scrollTop: m.scrollTop });
        // Live xterm stays pinned at baseY at every scroll offset.
        check(m.rows[0] === lineAt(historyCount) && m.rows[ROWS - 1] === lineAt(historyCount + ROWS - 1),
          `${label}: live xterm rows drifted from baseY`, { historyCount, want: [lineAt(historyCount), lineAt(historyCount + ROWS - 1)], got: [m.rows[0], m.rows[ROWS - 1]] });
        const topRow = Math.max(0, Math.min(historyCount, Math.floor((Math.max(0, m.scrollTop - rowZeroY) + 0.001) / cell)));
        if (topRow < historyCount) {
          check(m.historyVisible && m.historyRows.length > 0, `${label}: scrollback history backdrop is empty`, { topRow, historyCount, m });
          const rendered = m.historyRows.find((r) => r.row === topRow);
          check(rendered && rendered.text === lineAt(topRow),
            `${label}: painted history row does not match the scroll offset`, { scrollTop: m.scrollTop, cell, topRow, want: lineAt(topRow), got: rendered });
          check(near(rendered.top, rowZeroY + topRow * cell - m.scrollTop),
            `${label}: history row is not positioned at its exact pixel coordinate`, { rendered, wantTop: rowZeroY + topRow * cell - m.scrollTop });
        }
        if (tail) {
          // At the tail, history fills directly above the live grid with zero seam gap.
          check(near(m.host.top + m.host.height, m.clientHeight - m.padY),
            `${label}: tail does not sit flush at the bottom padding edge`, { host: m.host, clientHeight: m.clientHeight, padY: m.padY });
          const seamRow = m.historyRows.find((r) => r.row === historyCount - 1);
          check(seamRow && seamRow.text === lineAt(historyCount - 1) && near(seamRow.bottom, m.host.top),
            `${label}: history row baseY-1 does not meet live row 0 seamlessly`, { seamRow, hostTop: m.host.top, wantText: lineAt(historyCount - 1) });
          check(m.topVisibleHistory && m.topVisibleHistory.top <= cell + 2,
            `${label}: taller viewport left empty space above scrollback history`, { topVisibleHistory: m.topVisibleHistory, cell });
        }
        return { ...m, cell, rowZeroY, topPad, historyCount, row: topRow, tail };
      });
      const scrollSettled = async () => {
        let last = "";
        for (let attempt = 0; attempt < 80; attempt++) {
          const now = await page.evaluate(() => { const s = document.querySelector(".persea-unified-scroll"); return `${s.scrollTop}/${s.scrollHeight}`; });
          if (now === last) return;
          last = now;
          await delay(60);
        }
        throw new PositionFailure("TERMINAL_POSITION scroll did not settle");
      };
      const wheel = async (deltaY) => {
        const m = await measure(page);
        await page.mouse.move(m.screen.x + m.screen.width / 2, m.clientHeight / 2);
        await page.mouse.wheel(0, deltaY);
        await scrollSettled();
      };
      // WebKit caps how far one wheel event scrolls; an edge takes several.
      const wheelToEdge = async (direction) => {
        for (let turn = 0; turn < 40; turn++) {
          const m = await measure(page);
          if (direction < 0 ? m.scrollTop <= 0 : m.scrollTop >= m.scrollHeight - m.clientHeight - 1) return;
          await wheel(direction * 2_000);
        }
        throw new PositionFailure("TERMINAL_POSITION wheel never reached the edge");
      };

      let state = await mapping(`${viewport.name} tail`);
      check(state.tail && state.historyRows.length > 0, `${viewport.name}: tail did not fill the taller viewport with scrollback history`, state);

      // Wheel through history, landing between rows as well as on them.
      if (!viewport.touch) {
        for (const step of ["top", 37, 211, 1000, -523, "end"]) {
          if (step === "top" || step === "end") await wheelToEdge(step === "top" ? -1 : 1);
          else await wheel(step);
          state = await mapping(`${viewport.name} wheel ${step}`);
          if (step === "top") check(state.row === 0 && near(state.historyRows[0].top, state.rowZeroY), `${viewport.name}: top of history does not start at rowZeroY`, state);
        }
        check(state.tail, `${viewport.name}: wheel to the end did not reach the tail`, state);
      } else {
        await scrollTo(page, { top: 0 });
        await scrollSettled();
        state = await mapping(`${viewport.name} top of history`);
        check(state.row === 0 && near(state.historyRows[0].top, state.rowZeroY), `${viewport.name}: top of history does not start at rowZeroY`, state);
        await scrollTo(page, { top: 1e6 });
        await scrollSettled();
        state = await mapping(`${viewport.name} back to tail`);
      }

      // Inside one row, subpixel scroll moves smoothly without host jitter.
      for (const within of [1, state.cell - 2]) {
        await scrollTo(page, { top: Math.round(state.rowZeroY + 30 * state.cell + within) });
        await scrollSettled();
        const inside = await mapping(`${viewport.name} within row 30 (+${within})`);
        check(inside.row === 30, `${viewport.name}: a scroll inside row 30 painted another row`, { row: inside.row, scrollTop: inside.scrollTop });
      }
      await scrollTo(page, { top: 1e6 });
      await scrollSettled();
      state = await mapping(`${viewport.name} tail again`);

      // Follow-tail: new output keeps the tail flush at bottom with history above.
      written += 1;
      await control({ writeLive: `${transcriptLine(written + 1)}\r\n` });
      await page.waitForFunction((needle) => document.querySelector(".xterm-rows")?.textContent?.includes(needle), transcriptLine(written + 1).slice(0, 8));
      state = await mapping(`${viewport.name} follow-tail`);
      check(state.tail, `${viewport.name}: new output did not keep the tail in view`, state);

      // Away from the tail, new output leaves the visible history rows alone.
      await scrollTo(page, { top: Math.round(state.rowZeroY + state.cell * 40.4) });
      await scrollSettled();
      const reading = await mapping(`${viewport.name} reading history`);
      written += 1;
      await control({ writeLive: `${transcriptLine(written + 1)}\r\n` });
      await page.waitForFunction((height) => document.querySelector(".persea-unified-scroll").scrollHeight > height, reading.scrollHeight);
      state = await mapping(`${viewport.name} output while reading`);
      check(state.row === reading.row && near(state.scrollTop, reading.scrollTop), `${viewport.name}: output while reading moved the rows in view`, { before: reading.row, after: state.row });

      // The anchor holds across a viewport resize.
      await page.setViewportSize({ width: viewport.width, height: viewport.height - 140 });
      state = await eventually(async () => {
        const m = await mapping(`${viewport.name} shorter window`);
        check(m.clientHeight < reading.clientHeight - 100, `${viewport.name}: the shorter window did not resize`, { before: reading.clientHeight, after: m.clientHeight });
        return m;
      });
      check(state.row === reading.row, `${viewport.name}: a resize moved the anchored row`, { before: reading.row, after: state.row });
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      state = await mapping(`${viewport.name} window restored`);
      check(state.row === reading.row, `${viewport.name}: restoring the window moved the anchored row`, { before: reading.row, after: state.row });

      if (viewport.touch) {
        // Touch scrolling natively from both the history backdrop and the live grid.
        await scrollTo(page, { top: 1e6 });
        await scrollSettled();
        const session = ENGINE === "chromium" ? await context.newCDPSession(page) : undefined;
        for (const origin of ["grid", "history"]) {
          const before = await mapping(`${viewport.name} before ${origin} drag`);
          if (session) {
            const x = before.screen.x + before.screen.width / 2;
            const visibleHist = before.historyRows.find((r) => r.top > 60 && r.bottom < before.clientHeight - 180);
            const y = origin === "grid"
              ? before.screen.y + before.screen.height * 0.3
              : (visibleHist ? visibleHist.y + visibleHist.height / 2 : 200);
            await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, radiusX: 1, radiusY: 1, force: 1 }] });
            for (const step of [20, 50, 90, 130]) {
              await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + step, radiusX: 1, radiusY: 1, force: 1 }] });
              await delay(30);
            }
            await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
          } else {
            await page.evaluate(() => document.querySelector(".persea-unified-scroll").scrollBy(0, -130));
          }
          await scrollSettled();
          const after = await mapping(`${viewport.name} after ${origin} drag`);
          check(after.scrollTop < before.scrollTop - before.cell, `${viewport.name}: a drag from the ${origin} did not scroll history`, { before: before.scrollTop, after: after.scrollTop });
          facts.push(`${viewport.name} ${origin} drag via ${session ? "trusted touch" : "scripted scroll"}: ${before.scrollTop}->${after.scrollTop}`);
        }

        // Long-press selects exactly the cell under the finger in history rows.
        if (await page.evaluate(() => matchMedia("(pointer: coarse)").matches)) {
          await scrollTo(page, { top: Math.round(state.rowZeroY + state.cell * 40) });
          await scrollSettled();
          state = await mapping(`${viewport.name} before long-press`);
          for (const [offsetRow, column] of [[3, 7], [8, 6], [5, 14]]) {
            const targetRow = state.historyRows.find((r) => r.row === state.row + offsetRow);
            check(targetRow, `${viewport.name}: target history row ${state.row + offsetRow} not rendered`);
            const expected = lineAt(targetRow.row)[column];
            const x = state.screen.x + (column + 0.5) * state.screen.width / 36;
            const y = targetRow.y + targetRow.height / 2;
            await page.mouse.move(x, y);
            await page.mouse.down();
            try {
              await page.locator(".persea-unified-select").waitFor({ state: "visible", timeout: 2_000 });
            } finally {
              await page.mouse.up();
            }
            const selected = await page.evaluate(() => String(getSelection()));
            check(selected === expected, `${viewport.name}: long-press on history row selected the wrong cell`, { targetRow: targetRow.row, column, selected, expected });
            await page.keyboard.press("Escape");
            await page.locator(".persea-unified-select").waitFor({ state: "hidden" });
            facts.push(`${viewport.name} long-press history row ${targetRow.row} column ${column}: ${JSON.stringify(selected)}`);
          }
        } else {
          facts.push(`${viewport.name} long-press: no coarse pointer in this engine`);
        }
      } else {
        // Desktop cross-boundary drag selection (history -> live and live -> history)
        // plus double-click word and triple-click line selection in history backdrop.
        await scrollTo(page, { top: 1e6 });
        await scrollSettled();
        const atTail = await mapping(`${viewport.name} before cross-boundary drag`);
        const histRow = atTail.historyRows.find((r) => r.row === atTail.historyCount - 2);
        check(histRow, `${viewport.name}: history row above seam missing for drag`);
        const cellW = atTail.screen.width / 36;
        // Drag from history row baseY-2 down into live row 1.
        await page.mouse.move(atTail.screen.x + cellW * 0.5, histRow.y + histRow.height / 2);
        await page.mouse.down();
        await page.mouse.move(atTail.screen.x + cellW * 12.5, atTail.screen.y + atTail.cell * 1.5, { steps: 6 });
        await page.mouse.up();
        await eventually(async () => {
          const sel = await page.evaluate(() => document.querySelectorAll(".persea-unified-history__sel").length);
          check(sel >= 2, `${viewport.name}: cross-boundary history->live drag did not paint history selection highlight`, sel);
        });
        // Drag UP from live row 1 across the seam into history row baseY-2.
        await page.mouse.move(atTail.screen.x + cellW * 12.5, atTail.screen.y + atTail.cell * 1.5);
        await page.mouse.down();
        await page.mouse.move(atTail.screen.x + cellW * 0.5, histRow.y + histRow.height / 2, { steps: 6 });
        await page.mouse.up();
        await eventually(async () => {
          const sel = await page.evaluate(() => document.querySelectorAll(".persea-unified-history__sel").length);
          check(sel >= 2, `${viewport.name}: cross-boundary live->history drag did not paint history selection highlight`, sel);
        });
        // A committed RESIZE while a history drag is active must cancel the drag so
        // subsequent pointer moves cannot extend a stale selection across geometry.
        await page.mouse.click(atTail.screen.x + cellW * 0.5, histRow.y + histRow.height / 2);
        await page.mouse.move(atTail.screen.x + cellW * 0.5, histRow.y + histRow.height / 2);
        await page.mouse.down();
        await page.mouse.move(atTail.screen.x + cellW * 4.5, histRow.y + histRow.height / 2, { steps: 3 });
        await control({ emitResize: { columns: 36, rows: ROWS + 2 } });
        await page.waitForFunction((want) => document.querySelector(".persea-unified-geometry")?.textContent?.includes(want), `36×${ROWS + 2}`);
        await page.evaluate(() => { window.getSelection()?.removeAllRanges(); });
        await page.mouse.move(atTail.screen.x + cellW * 20.5, atTail.screen.y + atTail.cell * 1.5, { steps: 5 });
        await page.mouse.up();
        const staleSelAfterResize = await page.evaluate(() => document.querySelectorAll(".persea-unified-history__sel").length);
        check(staleSelAfterResize === 0, `${viewport.name}: pointer move after mid-drag RESIZE must NOT paint stale history selection`, { staleSelAfterResize });
        await control({ emitResize: { columns: 36, rows: ROWS } });
        await page.waitForFunction((want) => document.querySelector(".persea-unified-geometry")?.textContent?.includes(want), `36×${ROWS}`);
        await scrollTo(page, { top: 1e6 });
        await scrollSettled();
        const atTailAfterResize = await mapping(`${viewport.name} after mid-drag resize restore`);
        const histRowAfterResize = atTailAfterResize.historyRows.find((r) => r.row === atTailAfterResize.historyCount - 2);
        check(histRowAfterResize, `${viewport.name}: history row missing after resize restore`);
        // Double-clicking the right half of the final letter of a word ("line-NNN")
        // selects the word (not the following space) without jumping scroll.
        const scrollBeforeDbl = atTailAfterResize.scrollTop;
        await page.mouse.dblclick(atTailAfterResize.screen.x + cellW * 7.8, histRowAfterResize.y + histRowAfterResize.height / 2);
        await eventually(async () => {
          const rect = await page.evaluate(() => {
            const nodes = [...document.querySelectorAll(".persea-unified-history__sel")];
            if (nodes.length !== 1) return null;
            const r = nodes[0].getBoundingClientRect();
            return { width: r.width };
          });
          check(rect && rect.width >= cellW * 6.5, `${viewport.name}: double-click on right half of word end selected space instead of word`, { rect, cellW });
        });
        const afterDbl = await measure(page);
        check(near(afterDbl.scrollTop, scrollBeforeDbl), `${viewport.name}: clicking history backdrop jumped scrollTop`, { before: scrollBeforeDbl, after: afterDbl.scrollTop });
        // Shift+Click selection extension across all four quadrants (history->history
        // forward & backward, history->live, live->history) plus mouse-reporting bypass.
        const hRow5 = atTailAfterResize.historyRows.find((r) => r.row === atTailAfterResize.historyCount - 5);
        const hRow4 = atTailAfterResize.historyRows.find((r) => r.row === atTailAfterResize.historyCount - 4);
        const hRow2 = histRowAfterResize;
        check(hRow5 && hRow4 && hRow2, `${viewport.name}: history rows missing for Shift+Click test`);
        const scrollBeforeShift = atTailAfterResize.scrollTop;
        // 1. History -> History forward, then backward around persistent anchor.
        await page.mouse.click(atTailAfterResize.screen.x + cellW * 2.5, hRow4.y + hRow4.height / 2);
        await page.keyboard.down("Shift");
        await page.mouse.click(atTailAfterResize.screen.x + cellW * 10.5, hRow2.y + hRow2.height / 2);
        await page.keyboard.up("Shift");
        await eventually(async () => {
          const sel = await page.evaluate(() => document.querySelectorAll(".persea-unified-history__sel").length);
          check(sel === 3, `${viewport.name}: history->history Shift+Click must highlight 3 rows`, { sel });
        });
        await page.keyboard.down("Shift");
        await page.mouse.click(atTailAfterResize.screen.x + cellW * 1.5, hRow5.y + hRow5.height / 2);
        await page.keyboard.up("Shift");
        await eventually(async () => {
          const sel = await page.evaluate(() => document.querySelectorAll(".persea-unified-history__sel").length);
          check(sel === 2, `${viewport.name}: backward history Shift+Click must pivot around original anchor (2 rows)`, { sel });
        });
        const afterShiftHist = await measure(page);
        check(near(afterShiftHist.scrollTop, scrollBeforeShift), `${viewport.name}: Shift+Click in history jumped scrollTop`, { before: scrollBeforeShift, after: afterShiftHist.scrollTop });
        // 2. History -> Live cross-boundary Shift+Click.
        await page.mouse.click(atTailAfterResize.screen.x + cellW * 1.5, hRow2.y + hRow2.height / 2);
        await page.keyboard.down("Shift");
        await page.mouse.click(atTailAfterResize.screen.x + cellW * 10.5, atTailAfterResize.screen.y + atTailAfterResize.cell * 1.5);
        await page.keyboard.up("Shift");
        await eventually(async () => {
          const info = await page.evaluate(() => ({
            histSel: document.querySelectorAll(".persea-unified-history__sel").length,
            pasteState: document.querySelector(".persea-unified-toolbar-paste")?.dataset.pasteState,
          }));
          check(info.histSel === 2 && info.pasteState === "copy", `${viewport.name}: history->live Shift+Click did not span both regions`, info);
        });
        // 3. Live -> History cross-boundary Shift+Click.
        await page.mouse.click(atTailAfterResize.screen.x + cellW * 10.5, atTailAfterResize.screen.y + atTailAfterResize.cell * 1.5);
        await page.keyboard.down("Shift");
        await page.mouse.click(atTailAfterResize.screen.x + cellW * 1.5, hRow2.y + hRow2.height / 2);
        await page.keyboard.up("Shift");
        await eventually(async () => {
          const info = await page.evaluate(() => ({
            histSel: document.querySelectorAll(".persea-unified-history__sel").length,
            pasteState: document.querySelector(".persea-unified-toolbar-paste")?.dataset.pasteState,
          }));
          check(info.histSel === 2 && info.pasteState === "copy", `${viewport.name}: live->history Shift+Click did not span both regions`, info);
        });
        // 4. Mouse-reporting bypass: history->live Shift+Click sends ZERO bytes to tmux.
        await control({ writeLive: "\u001b[?1000h\u001b[?1006h" });
        await delay(80);
        const shiftInputsBefore = (await snapshot()).attachments.at(-1).inputs.length;
        await page.mouse.click(atTailAfterResize.screen.x + cellW * 1.5, hRow2.y + hRow2.height / 2);
        await page.keyboard.down("Shift");
        await page.mouse.click(atTailAfterResize.screen.x + cellW * 10.5, atTailAfterResize.screen.y + atTailAfterResize.cell * 1.5);
        await page.keyboard.up("Shift");
        await delay(80);
        const shiftInputsAfter = (await snapshot()).attachments.at(-1).inputs.slice(shiftInputsBefore).join("");
        check(shiftInputsAfter === "", `${viewport.name}: history->live Shift+Click leaked mouse-reporting bytes`, { shiftInputsAfter });
        await control({ writeLive: "\u001b[?1000l\u001b[?1006l" });
        await delay(60);

        // Click clears selection and focuses without jumping scroll, then
        // Shift+PageUp and Shift+PageDown both page the outer viewport cleanly.
        await page.mouse.click(atTail.screen.x + cellW * 1, histRow.y + histRow.height / 2);
        await page.keyboard.press("Shift+PageUp");
        await scrollSettled();
        const afterPageUp = await measure(page);
        check(afterPageUp.scrollTop < scrollBeforeDbl - atTail.cell * 3, `${viewport.name}: Shift+PageUp did not scroll history up`, { before: scrollBeforeDbl, after: afterPageUp.scrollTop });
        await page.keyboard.press("Shift+PageDown");
        await scrollSettled();
        const afterPageDown = await measure(page);
        check(afterPageDown.scrollTop > afterPageUp.scrollTop + atTail.cell * 3, `${viewport.name}: Shift+PageDown did not scroll back toward live output`, { up: afterPageUp.scrollTop, down: afterPageDown.scrollTop });
        facts.push(`${viewport.name} desktop cross-boundary drag, 4-quadrant Shift+Click, word-edge double-click & Shift+PageUp/PageDown PASS`);
      }

      // Entering Select freezes the exact scrolled pixels (tail, row boundary, AND mid-row).
      for (const [where, topValue] of [
        ["tail", 1e6],
        ["row 40", Math.round(state.rowZeroY + 40 * state.cell)],
        ["row 40.4", Math.round(state.rowZeroY + 40.4 * state.cell)],
      ]) {
        await scrollTo(page, { top: topValue });
        await scrollSettled();
        const live = await mapping(`${viewport.name} before Select at ${where}`);
        const probeRow = where === "tail"
          ? { needle: lineAt(live.historyCount + 4).slice(0, 8), x: live.screen.x, y: live.screen.y + 4 * live.cell }
          : (() => {
            const h = live.historyRows.find((r) => r.row === live.row + 4);
            check(h, `${viewport.name}: probe history row missing at ${where}`);
            return { needle: lineAt(h.row).slice(0, 8), x: live.screen.x, y: h.y };
          })();
        await page.locator(".persea-unified-select-context").click();
        await page.locator(".persea-unified-select").waitFor({ state: "visible" });
        const frozen = await page.evaluate((needle) => {
          const row = [...document.querySelectorAll(".persea-unified-select__row")].find((node) => node.textContent.startsWith(needle));
          const node = row && document.createTreeWalker(row, NodeFilter.SHOW_TEXT).nextNode();
          if (!node) return undefined;
          const range = document.createRange();
          range.setStart(node, 0);
          range.setEnd(node, 1);
          return { x: range.getBoundingClientRect().left, y: row.getBoundingClientRect().top };
        }, probeRow.needle);
        check(frozen && near(frozen.x, probeRow.x, 1.5) && near(frozen.y, probeRow.y, 1.5), `${viewport.name}: entering Select at ${where} moved the text`, { live: probeRow, frozen });
        await page.keyboard.press("Escape");
        await page.locator(".persea-unified-select").waitFor({ state: "hidden" });
      }

      // Mouse reporting invariant: clicking a history backdrop row sends ZERO bytes
      // to tmux; clicking a live grid row reports the exact live grid cell.
      await scrollTo(page, { top: 1e6 });
      await scrollSettled();
      state = await mapping(`${viewport.name} before click`);
      await control({ writeLive: "\u001b[?1000h\u001b[?1006h" });
      await delay(100);
      const inputsBeforeHistory = (await snapshot()).attachments.at(-1).inputs.length;
      const historyTarget = state.historyRows.find((r) => r.row === state.historyCount - 3);
      check(historyTarget, `${viewport.name}: history row missing for mouse-isolation check`);
      const histClickX = state.screen.x + state.screen.width / 2;
      const histClickY = historyTarget.y + historyTarget.height / 2;
      if (viewport.touch) await page.touchscreen.tap(histClickX, histClickY);
      else await page.mouse.click(histClickX, histClickY);
      await delay(120);
      const inputsAfterHistory = (await snapshot()).attachments.at(-1).inputs.slice(inputsBeforeHistory).join("");
      check(inputsAfterHistory === "", `${viewport.name}: clicking history backdrop leaked mouse bytes into tmux`, { inputsAfterHistory });

      const inputsBefore = (await snapshot()).attachments.at(-1).inputs.length;
      const cellWidth = state.screen.width / 36;
      const target = { column: 9, row: 4 };
      const point = { x: state.screen.x + (target.column + 0.5) * cellWidth, y: state.screen.y + (target.row + 0.5) * state.cell };
      if (viewport.touch) await page.touchscreen.tap(point.x, point.y);
      else await page.mouse.click(point.x, point.y);
      const report = `\u001b[<0;${target.column + 1};${target.row + 1}M`;
      await eventually(async () => {
        const inputs = (await snapshot()).attachments.at(-1).inputs.slice(inputsBefore).join("");
        check(inputs.includes(report), `${viewport.name}: a click on the live grid reported the wrong cell`, { inputs, report });
      });
      facts.push(`${viewport.name} ${viewport.touch ? "tap" : "click"} history=0 bytes, live=${JSON.stringify(report)}`);
      await control({ writeLive: "\u001b[?1000l\u001b[?1006l" });

      // Alternate screen isolation: full-screen apps hide history completely and stay
      // boxed at Center with zero scrollback bleed-through; exiting restores history.
      await control({ writeLive: "\u001b[?1049h\u001b[2J\u001b[HALT-FULLSCREEN-APP" });
      await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent?.includes("ALT-FULLSCREEN-APP"));
      await eventually(async () => {
        const alt = await measure(page);
        const want = expectedRest(alt, "center");
        check(!alt.historyVisible && alt.historyRows.length === 0, `${viewport.name}: alternate screen leaked scrollback history`, alt);
        check(near(alt.host.top, want.top) && alt.scrollHeight <= alt.clientHeight, `${viewport.name}: alternate screen did not box at Center`, { want, alt });
      });
      await control({ writeLive: "\u001b[?1049l" });
      await eventually(async () => {
        const restored = await mapping(`${viewport.name} after leaving alt screen`);
        check(restored.historyVisible && restored.historyRows.length > 0, `${viewport.name}: leaving alternate screen did not restore scrollback history`, restored);
      });

      if (!viewport.touch) {
        // Desktop scrollback resilience & lifecycle gate (especially Firefox):
        // rapid wheel reversals + large scrollbar jumps past overscan during
        // streamed output, intervening synchronous refresh while a scroll rAF
        // is pending, search + hover + folded Reader Split scrolling, tab
        // hide/show with live streaming, and transient reconnect — all with
        // zero blank viewport gaps after paint, zero console/scroll-linked
        // warnings, and zero extra WS/resize/input side effects.
        const snapBeforeStress = await snapshot();
        const attCountBeforeStress = snapBeforeStress.attachments.length;
        const resizesBeforeStress = (snapBeforeStress.attachments.at(-1).resizeRequests || []).length;
        const inputsBeforeStress = snapBeforeStress.attachments.at(-1).inputs.length;

        // 1. Add a short single-row URL line and push it cleanly into the visible
        //    scrollback band above the live seam.
        const urlToken = "https://ex.io/ff-scroll";
        await control({ writeLive: `${urlToken}\r\n` });
        await page.waitForFunction((needle) => document.querySelector(".xterm-rows")?.textContent?.includes(needle), urlToken);
        const extraPush = 14;
        const extraLines = Array.from({ length: extraPush }, (_, i) => `stress-row-${String(i).padStart(3, "0")} abcdef`);
        await control({ writeLive: extraLines.join("\r\n") + "\r\n" });
        await page.waitForFunction((needle) => document.querySelector(".xterm-rows")?.textContent?.includes(needle), "stress-row-013");

        // Strict non-vacuous single-frame gap inspector installed on the page:
        // requires history to be visible and non-empty, and verifies every
        // visible row in [scrollTop, scrollTop+clientHeight] is mounted at its
        // exact pixel coordinate with zero retry masking.
        await page.evaluate(() => {
          window.__inspectHistoryGapNow = () => {
            const scroller = document.querySelector(".persea-unified-scroll");
            const history = scroller?.querySelector(".persea-unified-history");
            if (!scroller || !history || history.hidden) {
              return { ok: false, reason: "history-missing-or-hidden" };
            }
            const rowH = parseFloat(history.style.getPropertyValue("--persea-history-row-height")) || 0;
            const rowZeroY = parseFloat(history.style.top) || 0;
            const totalRows = rowH > 0 ? Math.round((parseFloat(history.style.height) || 0) / rowH) : 0;
            if (!(rowH > 0) || totalRows <= 0) {
              return { ok: false, reason: "history-empty", rowH, totalRows };
            }
            const firstNeed = Math.max(0, Math.floor((scroller.scrollTop - rowZeroY) / rowH));
            const lastNeed = Math.min(totalRows - 1, Math.ceil((scroller.scrollTop + scroller.clientHeight - rowZeroY) / rowH) - 1);
            if (lastNeed < firstNeed) {
              return { ok: false, reason: "no-visible-history-range", firstNeed, lastNeed, scrollTop: scroller.scrollTop };
            }
            const scrollerBox = scroller.getBoundingClientRect();
            const originY = scrollerBox.top + scroller.clientTop;
            const byRow = new Map();
            for (const el of history.querySelectorAll(".persea-unified-history__row")) {
              byRow.set(Number(el.dataset.row), el.getBoundingClientRect().top - originY);
            }
            const missing = [];
            let misaligned = null;
            for (let r = firstNeed; r <= lastNeed; r += 1) {
              if (!byRow.has(r)) {
                missing.push(r);
              } else if (misaligned === null) {
                const wantTop = rowZeroY + r * rowH - scroller.scrollTop;
                const gotTop = byRow.get(r);
                if (Math.abs(gotTop - wantTop) > 1.5) misaligned = { row: r, wantTop, gotTop };
              }
            }
            return {
              ok: missing.length === 0 && misaligned === null,
              firstNeed,
              lastNeed,
              missing: missing.slice(0, 5),
              misaligned,
              scrollTop: scroller.scrollTop,
            };
          };
        });
        const checkNoBlankGap = async (label) => {
          const gap = await page.evaluate(() => new Promise((resolve) => {
            requestAnimationFrame(() => resolve(window.__inspectHistoryGapNow()));
          }));
          check(gap.ok, `${label}: visible history viewport had blank or misaligned rows on first painted frame`, gap);
        };

        // 2. Large scrollbar jumps past the overscan margin (0 -> 80% -> 10% -> 95% -> 40%):
        //    inspect on the VERY FIRST animation frame after the scroll event
        //    (same frame right before paint) so even a 1-frame transient gap fails!
        for (const frac of [0, 0.8, 0.1, 0.95, 0.4]) {
          const gap = await page.evaluate((f) => new Promise((resolve) => {
            const s = document.querySelector(".persea-unified-scroll");
            const target = Math.round((s.scrollHeight - s.clientHeight) * f);
            if (Math.abs(s.scrollTop - target) < 1) {
              requestAnimationFrame(() => resolve(window.__inspectHistoryGapNow()));
              return;
            }
            const onScroll = () => {
              s.removeEventListener("scroll", onScroll);
              requestAnimationFrame(() => resolve(window.__inspectHistoryGapNow()));
            };
            s.addEventListener("scroll", onScroll, { passive: true });
            s.scrollTop = target;
          }), frac);
          check(gap.ok, `${viewport.name} jump ${frac}: transient blank or misaligned row on scroll's first painted frame`, gap);
        }
        // Rapid wheel reversals while live output streams in, recording any
        // single-frame gap inside every scroll event's own pre-paint rAF.
        const mainScroller = ".persea-unified-scroll";
        await page.locator(mainScroller).hover();
        await page.evaluate(selector => {
          const s = document.querySelector(selector);
          const stats = { distance: 0, reversals: 0, events: 0, frames: 0, inspected: 0, gaps: [] };
          let previous = s.scrollTop, direction = 0, lastFrame;
          const onScroll = () => {
            const delta = s.scrollTop - previous;
            if (!delta) return;
            previous = s.scrollTop;
            stats.distance += Math.abs(delta);
            stats.events++;
            if (direction && direction !== Math.sign(delta)) stats.reversals++;
            direction = Math.sign(delta);
            requestAnimationFrame(time => {
              const g = window.__inspectHistoryGapNow();
              if (!g.ok) stats.gaps.push(g);
              stats.inspected++;
              if (lastFrame !== time) stats.frames++;
              lastFrame = time;
            });
          };
          s.addEventListener("scroll", onScroll, { passive: true });
          window.__finishReversals = async () => {
            // Include the last scroll event and its queued pre-paint inspection.
            await new Promise(requestAnimationFrame);
            for (let i = 0; stats.events !== stats.inspected && i < 10; i++) await new Promise(requestAnimationFrame);
            s.removeEventListener("scroll", onScroll);
            delete window.__finishReversals;
            return stats;
          };
        }, mainScroller);
        let stats;
        try {
          for (let burst = 0; burst < 3; burst++) {
            written += 1;
            await control({ writeLive: `${transcriptLine(written + 1)}\r\n` });
            for (const delta of [-240, 240, -240, 240]) await wheelUntilMoved(page, mainScroller, delta);
          }
          await scrollSettled();
        } finally {
          stats = await page.evaluate(() => window.__finishReversals());
        }
        check(stats.distance > 0 && stats.reversals >= 5 && stats.frames >= 6 && stats.events === stats.inspected,
          "rapid reversals did not exercise enough distinct scroll frames", stats);
        check(stats.gaps.length === 0, "rapid wheel reversals exposed transient blank frame(s)", stats.gaps.slice(0, 3));
        await checkNoBlankGap("settled after rapid reversals");

        // 3. Intervening synchronous refresh while a scroll-deferred rAF is pending,
        //    AND Shift+PageUp scroll-echo deduplication: scrolling arms a frame,
        //    immediate Shift+PageUp cancels that frame and paints synchronously,
        //    and the subsequent async scroll echo (even with 100ms nativeInput="key")
        //    schedules ZERO duplicate rAFs and causes ZERO post-sync DOM mutations.
        const dupCheck = await page.evaluate(async () => {
          const s = document.querySelector(".persea-unified-scroll");
          const history = document.querySelector(".persea-unified-history");
          const origRaf = window.requestAnimationFrame.bind(window);
          const origCancel = window.cancelAnimationFrame.bind(window);
          const scheduled = [];
          const cancelled = [];
          let phase = "arm";
          let postSyncRafScheduled = 0;
          window.requestAnimationFrame = (cb) => {
            const id = origRaf(cb);
            if (phase === "arm") scheduled.push(id);
            else if (phase === "afterSync") postSyncRafScheduled += 1;
            return id;
          };
          window.cancelAnimationFrame = (id) => {
            cancelled.push(id);
            return origCancel(id);
          };
          let postSyncMutations = 0;
          const mo = new MutationObserver((recs) => {
            postSyncMutations += recs.length;
          });
          try {
            s.scrollTop = Math.max(0, Math.round((s.scrollHeight - s.clientHeight) * 0.6));
            s.dispatchEvent(new Event("scroll"));
            const armedIds = scheduled.slice();
            const ta = document.querySelector(".xterm-helper-textarea");
            // Exercise capture-phase onViewportKeyDown (which sets nativeInput="key"
            // for 100ms) followed by Shift+PageUp's synchronous scroll + render.
            ta?.dispatchEvent(new KeyboardEvent("keydown", { key: "PageUp", code: "PageUp", shiftKey: true, bubbles: true, cancelable: true }));
            const cancelledAtSync = armedIds.filter((id) => cancelled.includes(id));
            phase = "afterSync";
            mo.observe(history, { childList: true, attributes: true, subtree: true });
            // Deliver the async scroll echo at the exact same scrollTop while
            // nativeInput="key" is still active.
            s.dispatchEvent(new Event("scroll"));
            await new Promise((r) => origRaf(() => origRaf(r)));
            return {
              armedCount: armedIds.length,
              cancelledCount: cancelledAtSync.length,
              postSyncRafScheduled,
              postSyncMutations,
            };
          } finally {
            mo.disconnect();
            window.requestAnimationFrame = origRaf;
            window.cancelAnimationFrame = origCancel;
          }
        });
        check(
          dupCheck.armedCount >= 1
          && dupCheck.cancelledCount === dupCheck.armedCount
          && dupCheck.postSyncRafScheduled === 0
          && dupCheck.postSyncMutations === 0,
          `${viewport.name}: intervening synchronous refresh failed to cancel pending scroll rAF or duplicated render on scroll echo`,
          dupCheck,
        );
        await scrollSettled();
        await checkNoBlankGap(`${viewport.name} scroll + intervening sync Shift+PageUp`);

        // 4. Ctrl-hover over URL in scrollback, assert link underline renders,
        //    then scroll away while Control is still held and assert the hover
        //    underline clears cleanly (using scrollTop instead of Ctrl+wheel so
        //    the browser does not interpret Ctrl+wheel as page zoom).
        await scrollTo(page, { top: 1e6 });
        await scrollSettled();
        const urlState = await eventually(async () => {
          const hit = await page.evaluate((needle) => {
            const row = [...document.querySelectorAll(".persea-unified-history__row")].find((el) => (el.textContent || "").includes(needle));
            if (!row) return null;
            const r = row.getBoundingClientRect();
            return { x: r.left + Math.min(r.width * 0.5, 90), y: r.top + r.height / 2 };
          }, urlToken);
          check(hit !== null, `${viewport.name}: URL history row not mounted for hover check`);
          return hit;
        });
        await page.mouse.move(urlState.x, urlState.y);
        await page.keyboard.down("Control");
        try {
          await eventually(async () => {
            const linkBars = await page.evaluate(() => document.querySelectorAll(".persea-unified-history__link-bar").length);
            check(linkBars >= 1, `${viewport.name}: Ctrl-hovering URL in scrollback did not render link underline`, { linkBars });
          });
          await page.evaluate(() => {
            const s = document.querySelector(".persea-unified-scroll");
            s.scrollTop = Math.max(0, s.scrollTop - 320);
          });
          await eventually(async () => {
            const linkBars = await page.evaluate(() => document.querySelectorAll(".persea-unified-history__link-bar").length);
            check(linkBars === 0, `${viewport.name}: scrolling away did not clear scrollback hover underline`, { linkBars });
          });
        } finally {
          await page.keyboard.up("Control");
        }
        await checkNoBlankGap(`${viewport.name} post-hover scroll`);

        // 5. Search across scrollback while scrolling, assert marks stay aligned
        //    with the matched row, then close cleanly.
        await page.keyboard.press("Control+Shift+F");
        await page.locator(".persea-unified-search__input").waitFor({ state: "visible" });
        await page.locator(".persea-unified-search__input").fill("line-040");
        await eventually(async () => {
          const aligned = await page.evaluate(() => {
            const mark = document.querySelector(".persea-unified-history__search .persea-unified-search-mark");
            const row = [...document.querySelectorAll(".persea-unified-history__row")].find((el) => (el.textContent || "").includes("line-040"));
            if (!mark || !row) return null;
            const mr = mark.getBoundingClientRect();
            const rr = row.getBoundingClientRect();
            return { dy: Math.abs(mr.top - rr.top), width: mr.width };
          });
          check(aligned && aligned.dy <= 1.5 && aligned.width > 10, `${viewport.name}: search highlight misaligned before scroll`, aligned);
        });
        await wheel(120);
        await checkNoBlankGap(`${viewport.name} scroll with search active`);
        await eventually(async () => {
          const aligned = await page.evaluate(() => {
            const mark = document.querySelector(".persea-unified-history__search .persea-unified-search-mark");
            const row = [...document.querySelectorAll(".persea-unified-history__row")].find((el) => (el.textContent || "").includes("line-040"));
            if (!mark || !row) return null;
            const mr = mark.getBoundingClientRect();
            const rr = row.getBoundingClientRect();
            return { dy: Math.abs(mr.top - rr.top), width: mr.width };
          });
          check(aligned && aligned.dy <= 1.5 && aligned.width > 10, `${viewport.name}: search highlight drifted after scrolling`, aligned);
        });
        await page.keyboard.press("Escape");
        await page.locator(".persea-unified-search").waitFor({ state: "hidden" });

        // 6. Reader Split scrolling (including Compact toggle on a real foldable
        //    call): write a foldable Codex call right near the tail so it is
        //    visible at the bottom of Reader Split, verify the reader actually
        //    scrolled, toggle Compact, verify fold chip appears, and verify zero
        //    warnings or extra WS/resize/input.
        const foldableCall = Buffer.from([
          "\x1b[1;32m\u2022\x1b[0m \x1b[1mCalled\x1b[0m",
          "\x1b[2m  \u2514 \x1b[0m\x1b[38;2;120;180;255mcontext-mode.ctx_execute\x1b[0m(\x1b[2m{\"code\x1b[0m",
          "        \x1b[2m\":\"echo hi\",\"lang\x1b[0m",
          "        \x1b[2m\":\"sh\"}\x1b[0m)",
          "\x1b[2m    \u2514 fold-result-line\x1b[0m",
        ].join("\r\n"), "utf8").toString("latin1");
        await control({ writeLive: `${foldableCall}\r\n` });
        await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent?.includes("fold-result-line"));
        await page.locator(".persea-unified-quick-actions").click();
        await page.locator(".persea-unified-sheet__tile", { hasText: "Reader split" }).click();
        await page.locator(".persea-unified-reader").waitFor({ state: "visible" });
        const compactBtn = page.locator(".persea-unified-reader__compact");
        if ((await compactBtn.getAttribute("aria-pressed")) !== "true") {
          await compactBtn.click();
        }
        await eventually(async () => {
          check((await compactBtn.getAttribute("aria-pressed")) === "true", `${viewport.name}: Reader Compact toggle did not activate`);
        });
        const readerBox = await page.locator(".persea-unified-reader__scroll").boundingBox();
        check(readerBox && readerBox.height > 40, `${viewport.name}: reader split scroll surface missing`);
        await page.mouse.move(readerBox.x + readerBox.width / 2, readerBox.y + readerBox.height / 2);
        await wheelUntilMoved(page, ".persea-unified-reader__scroll", -480);
        await wheelUntilMoved(page, ".persea-unified-reader__scroll", 640);
        await eventually(async () => {
          await page.evaluate(() => {
            const s = document.querySelector(".persea-unified-reader__scroll");
            s.scrollTop = Math.max(0, s.scrollHeight - s.clientHeight);
          });
          const chips = await page.locator(".persea-unified-reader__fold-chip").count();
          check(chips >= 1, `${viewport.name}: Reader Split Compact mode did not render fold chip`, { chips });
        });
        await compactBtn.click();
        check(await compactBtn.getAttribute("aria-pressed") === "false", "expected unfolded Reader for eviction test");

        // 7. Tab hide/show while streaming output (simulating real background-tab
        //    rAF suspension):
        //    (a) Fill the 1000-row scrollback ring so new output triggers real
        //        evictions, hide the tab with rAF paused, stream evicting lines
        //        AND dispatch an intervening theme preference change (verifying
        //        preserved absolute anchor across eviction!), confirm flow ACKs
        //        advance with zero LIVE history mutations before the theme
        //        publication, then check both viewports and the selected text.
        const ringFillCount = 920;
        for (let off = 0; off < ringFillCount; off += 230) {
          const chunk = Array.from({ length: Math.min(230, ringFillCount - off) }, (_, i) => `ring-${String(off + i).padStart(4, "0")} abcdef`).join("\r\n") + "\r\n";
          await control({ writeLive: chunk });
        }
        await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent?.includes("ring-0919"));
        const ringGeom = await measure(page);
        const ringCell = ringGeom.screen.height / ROWS;
        await scrollTo(page, { top: Math.round(ringGeom.padY + ringCell * 220.3) });
        await page.evaluate(() => {
          Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
            writeText: async text => { window.__readerCopy = text; },
          } });
          const s = document.querySelector(".persea-unified-reader__scroll");
          s.scrollTop = Math.floor(s.scrollHeight / 2);
        });
        await scrollSettled();
        // Track the row under the selection by its screen position, independently
        // of both the backdrop's row keys and the buffer used by Copy.
        const readerRow = () => page.evaluate(() => {
          const s = document.querySelector(".persea-unified-reader__scroll");
          const box = s.getBoundingClientRect();
          return [...s.querySelectorAll(".persea-unified-history__row")].map(el => {
            const r = el.getBoundingClientRect();
            return { row: Number(el.dataset.row), text: el.textContent.trimEnd(), x: r.left + 12, y: r.top + r.height / 2 };
          }).filter(row => row.y > box.top && row.y < box.bottom).sort((a, b) => a.y - b.y)[3];
        });
        const selected = await readerRow();
        check(selected?.text.startsWith("ring-"), "expected a numbered Reader history row", selected);
        await page.mouse.click(selected.x, selected.y, { clickCount: 3 });
        const verifyReader = async (label, evictions) => {
          const row = await readerRow();
          const copy = page.locator(".persea-unified-reader__copy");
          check(await copy.isEnabled(), label + " lost the selection");
          await page.evaluate(() => { window.__readerCopy = undefined; });
          await copy.click();
          const copied = await page.evaluate(() => window.__readerCopy?.trimEnd());
          check(row?.row === selected.row - evictions && row.text === selected.text && copied === row.text,
            label + " Reader text, selected row and Copy must agree", { selected, row, copied, evictions });
        };
        await verifyReader("before hide", 0);
        const beforeHide = await measure(page);
        check(beforeHide.topVisibleHistory && beforeHide.topVisibleHistory.text.length > 0, `${viewport.name}: missing anchored row before hide`, beforeHide.topVisibleHistory);
        const acksBeforeHide = (await snapshot()).attachments.at(-1).flowAcked;
        await page.evaluate(() => {
          const history = document.querySelector(".persea-unified-scroll .persea-unified-history");
          const origRaf = window.requestAnimationFrame.bind(window);
          const origCancel = window.cancelAnimationFrame.bind(window);
          const queued = new Map();
          let nextId = 900_000;
          window.__hiddenTest = {
            origRaf,
            origCancel,
            queued,
            hiddenMutations: 0,
            activeTagBefore: document.activeElement?.className || "",
            mo: new MutationObserver((recs) => {
              window.__hiddenTest.hiddenMutations += recs.length;
            }),
          };
          window.__hiddenTest.mo.observe(history, { childList: true, attributes: true, subtree: true });
          window.requestAnimationFrame = (cb) => {
            const id = ++nextId;
            queued.set(id, cb);
            return id;
          };
          window.cancelAnimationFrame = (id) => {
            if (!queued.delete(id)) origCancel(id);
          };
          Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
          Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
          document.dispatchEvent(new Event("visibilitychange"));
        });
        for (let k = 0; k < 12; k += 1) {
          await control({ writeLive: `hidden-evict-${String(k).padStart(2, "0")} payload\r\n` });
          await delay(20);
        }
        await eventually(async () => {
          const curAtt = (await snapshot()).attachments.at(-1);
          check(curAtt.flowAcked >= acksBeforeHide + 12 && curAtt.flowAcked === curAtt.flowSent,
            `${viewport.name}: hidden tab failed to acknowledge streamed evicting output`, { acksBeforeHide, flowSent: curAtt.flowSent, flowAcked: curAtt.flowAcked });
        });
        await page.evaluate(() => window.__hiddenTest.mo.disconnect());
        // A genuine cross-tab storage signal triggers an authoritative refresh.
        // The receiving page must apply it before any queued rAF can run.
        const publisher = await context.newPage();
        watch(publisher, "preference publisher");
        try {
          await publisher.goto(fixture.origin + "/api/preferences");
          await control({ preferences: { theme: "dracula", revision: 1, stored: true } });
          await publisher.evaluate(() => localStorage.removeItem("persea-terminal.operator-preferences-hint.v1"));
          await eventually(async () => check(await page.evaluate(() =>
            document.hidden && document.querySelector(".persea-unified-terminal").dataset.theme === "dracula"),
            "hidden terminal did not receive external theme"));
        } finally {
          await publisher.close();
        }
        const hiddenReport = await page.evaluate(() => {
          const h = window.__hiddenTest;
          const hiddenMutations = h.hiddenMutations;
          const queuedCount = h.queued.size;
          window.requestAnimationFrame = h.origRaf;
          window.cancelAnimationFrame = h.origCancel;
          delete document.hidden;
          delete document.visibilityState;
          document.dispatchEvent(new Event("visibilitychange"));
          const cbs = [...h.queued.values()];
          h.queued.clear();
          const now = performance.now();
          for (const cb of cbs) cb(now);
          const activeTagAfter = document.activeElement?.className || "";
          delete window.__hiddenTest;
          return { hiddenMutations, queuedCount, activeTagBefore: h.activeTagBefore, activeTagAfter };
        });
        check(hiddenReport.queuedCount >= 1, `${viewport.name}: hidden tab did not defer live scroll sync onto rAF`, hiddenReport);
        check(hiddenReport.hiddenMutations === 0, `${viewport.name}: hidden tab performed history DOM churn while rAF was paused`, hiddenReport);
        check(hiddenReport.activeTagAfter === hiddenReport.activeTagBefore, `${viewport.name}: tab hide/show changed focus`, hiddenReport);
        await eventually(async () => {
          const afterShow = await measure(page);
          check(
            afterShow.topVisibleHistory && afterShow.topVisibleHistory.text === beforeHide.topVisibleHistory.text,
            `${viewport.name}: tab hide/show during evicting streamed output moved the anchored row`,
            { before: beforeHide.topVisibleHistory, after: afterShow.topVisibleHistory },
          );
          check(
            afterShow.rows.some((r) => r.includes("hidden-evict-11")),
            `${viewport.name}: output streamed while hidden was not present on tab show`,
            { rows: afterShow.rows },
          );
        });
        await checkNoBlankGap(`${viewport.name} after tab hide/show anchored eviction`);
        await verifyReader("after wake", 12);
        await control({ writeLive: "after-wake-append\r\n" });
        await page.waitForFunction(() => document.querySelector(".xterm-rows").textContent.includes("after-wake-append"));
        await scrollSettled();
        await verifyReader("after another append", 13);
        const afterAppend = await measure(page);
        check(afterAppend.topVisibleHistory?.text === beforeHide.topVisibleHistory.text,
          "post-wake LIVE moved main viewport anchor", { before: beforeHide.topVisibleHistory, after: afterAppend.topVisibleHistory });
        await page.locator(".persea-unified-reader__close").click();
        await page.locator(".persea-unified-reader").waitFor({ state: "hidden" });

        // (b) Follow-tail across tab hide/show with suspended rAF: zero hidden
        //     DOM churn, full flow ACKs, and settles flush at bottom on show.
        await scrollTo(page, { top: 1e6 });
        await scrollSettled();
        const acksBeforeTailHide = (await snapshot()).attachments.at(-1).flowAcked;
        await page.evaluate(() => {
          const history = document.querySelector(".persea-unified-history");
          const origRaf = window.requestAnimationFrame.bind(window);
          const origCancel = window.cancelAnimationFrame.bind(window);
          const queued = new Map();
          let nextId = 950_000;
          window.__hiddenTailTest = {
            origRaf,
            origCancel,
            queued,
            hiddenMutations: 0,
            mo: new MutationObserver((recs) => { window.__hiddenTailTest.hiddenMutations += recs.length; }),
          };
          window.__hiddenTailTest.mo.observe(history, { childList: true, attributes: true, subtree: true });
          window.requestAnimationFrame = (cb) => {
            const id = ++nextId;
            queued.set(id, cb);
            return id;
          };
          window.cancelAnimationFrame = (id) => {
            if (!queued.delete(id)) origCancel(id);
          };
          Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
          Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
          document.dispatchEvent(new Event("visibilitychange"));
        });
        for (let k = 0; k < 5; k += 1) {
          await control({ writeLive: `hidden-tail-${String(k).padStart(2, "0")} payload\r\n` });
          await delay(20);
        }
        await eventually(async () => {
          const curAtt = (await snapshot()).attachments.at(-1);
          check(curAtt.flowAcked >= acksBeforeTailHide + 5 && curAtt.flowAcked === curAtt.flowSent,
            `${viewport.name}: hidden follow-tail tab failed to acknowledge streamed output`, { acksBeforeTailHide, flowSent: curAtt.flowSent, flowAcked: curAtt.flowAcked });
        });
        const tailHiddenReport = await page.evaluate(() => {
          const h = window.__hiddenTailTest;
          const hiddenMutations = h.hiddenMutations;
          const queuedCount = h.queued.size;
          h.mo.disconnect();
          window.requestAnimationFrame = h.origRaf;
          window.cancelAnimationFrame = h.origCancel;
          delete document.hidden;
          delete document.visibilityState;
          document.dispatchEvent(new Event("visibilitychange"));
          const cbs = [...h.queued.values()];
          h.queued.clear();
          const now = performance.now();
          for (const cb of cbs) cb(now);
          delete window.__hiddenTailTest;
          return { hiddenMutations, queuedCount };
        });
        check(tailHiddenReport.queuedCount >= 1 && tailHiddenReport.hiddenMutations === 0,
          `${viewport.name}: hidden follow-tail deferral failed`, tailHiddenReport);
        await eventually(async () => {
          const afterTailShow = await measure(page);
          check(
            afterTailShow.scrollTop >= afterTailShow.scrollHeight - afterTailShow.clientHeight - 2
            && afterTailShow.rows.some((r) => r.includes("hidden-tail-04")),
            `${viewport.name}: follow-tail did not settle flush at bottom after tab hide/show`,
            { scrollTop: afterTailShow.scrollTop, scrollHeight: afterTailShow.scrollHeight, clientHeight: afterTailShow.clientHeight },
          );
        });
        await checkNoBlankGap(`${viewport.name} after hidden follow-tail restore`);

        // Verify zero extra WS attachments, RESIZE_REQUESTs, or leaked inputs
        // across all scroll/hover/search/reader/hide-show operations.
        const snapAfterStress = await snapshot();
        check(snapAfterStress.attachments.length === attCountBeforeStress, `${viewport.name}: scrollback operations opened extra WebSocket attachment`, { before: attCountBeforeStress, after: snapAfterStress.attachments.length });
        check((snapAfterStress.attachments.at(-1).resizeRequests || []).length === resizesBeforeStress, `${viewport.name}: scrollback operations emitted RESIZE_REQUEST`, { before: resizesBeforeStress, after: (snapAfterStress.attachments.at(-1).resizeRequests || []).length });
        check(snapAfterStress.attachments.at(-1).inputs.length === inputsBeforeStress, `${viewport.name}: scrollback operations leaked terminal input bytes`, { before: inputsBeforeStress, after: snapAfterStress.attachments.at(-1).inputs.length });

        // 8. Transient reconnect while scrolled in history: reattaches cleanly,
        //    receives fresh scrollback history, and scrolling to top/tail renders
        //    every row cleanly on the first frame with zero warnings.
        await scrollTo(page, { top: 0 });
        await scrollSettled();
        await control({ closeLive: "websocket_read" });
        await eventually(async () => {
          const curSnap = await snapshot();
          check(curSnap.attachments.length > attCountBeforeStress && curSnap.attachments.at(-1).mode === "CONTROL", `${viewport.name}: transient reconnect did not admit successor attachment`);
        }, 5_000);
        const postReconnLines = Array.from({ length: 80 }, (_, i) => `reconn-${String(i).padStart(3, "0")} abcdef`).join("\r\n") + "\r\n";
        await control({ writeLive: postReconnLines });
        await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent?.includes("reconn-079"));
        const reconnTopGap = await page.evaluate(() => new Promise((resolve) => {
          const s = document.querySelector(".persea-unified-scroll");
          if (s.scrollTop < 1) {
            requestAnimationFrame(() => resolve(window.__inspectHistoryGapNow()));
            return;
          }
          const onScroll = () => {
            s.removeEventListener("scroll", onScroll);
            requestAnimationFrame(() => resolve(window.__inspectHistoryGapNow()));
          };
          s.addEventListener("scroll", onScroll, { passive: true });
          s.scrollTop = 0;
        }));
        check(reconnTopGap.ok, `${viewport.name} scroll to top after reconnect: blank or misaligned row on first painted frame`, reconnTopGap);
        const reconnTop = await measure(page);
        check(reconnTop.historyVisible && reconnTop.historyRows.length > 0 && reconnTop.topVisibleHistory?.text === "fixture-replay",
          `${viewport.name}: post-reconnect scroll to top did not render fresh history row 0`, reconnTop.topVisibleHistory);
        await scrollTo(page, { top: 1e6 });
        await scrollSettled();
        await checkNoBlankGap(`${viewport.name} scroll to tail after reconnect`);
        facts.push(`${viewport.name} rapid scroll/jumps/sync-intervene/hover/search/reader/hide-show-evict/reconnect PASS`);
      }
      checkConsole(`history ${viewport.name}`);
    } finally {
      await context.close();
    }
  }
  for (const fact of facts) console.log(`terminal position ${ENGINE}: ${fact}`);
}

// ---------------------------------------------------------------------------
// Select freezes the screen where it is: entering it moves no text, on any
// choice, for a grid smaller than its space and one wider.
async function selectCase(browser, fixture, api, control) {
  for (const viewport of VIEWPORTS) {
    const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height },
      isMobile: viewport.touch, hasTouch: viewport.touch, ignoreHTTPSErrors: true });
    const page = await context.newPage();
    watch(page, `select ${viewport.name}`);
    try {
      for (const grid of [{ columns: 36, rows: 10 }, { columns: 200, rows: 10 }]) {
        for (const position of POSITIONS) {
          const label = `${viewport.name} ${grid.columns}x${grid.rows} ${position}`;
          await control({ reset: true, geometryA: grid, preferences: { font_size: 14, terminal_position: position } });
          await openTerminal(page, fixture, api);
          await control({ writeLive: "\r\nfirst MARK-SELECT row\r\n$ " });
          await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent?.includes("MARK-SELECT"));
          const live = await eventually(async () => {
            const m = await measure(page);
            const want = expectedRest(m, position);
            check(near(m.host.left, want.left) && near(m.host.top, want.top), `${label}: grid misplaced before Select`, { want, host: m.host });
            return page.evaluate(() => {
              const rows = [...document.querySelectorAll(".xterm-rows > div")];
              const index = rows.findIndex((row) => row.textContent.includes("MARK-SELECT"));
              const screen = document.querySelector(".xterm-screen").getBoundingClientRect();
              const columns = Number.parseInt(document.querySelector(".persea-unified-view-disclosure")?.textContent || "", 10);
              const column = rows[index].textContent.indexOf("MARK-SELECT");
              return { x: screen.left + column * screen.width / columns, y: rows[index].getBoundingClientRect().top };
            });
          });
          await page.locator(".persea-unified-select-context").click();
          await page.locator(".persea-unified-select").waitFor({ state: "visible" });
          const frozen = await page.evaluate(() => {
            const row = [...document.querySelectorAll(".persea-unified-select__row")].find((node) => node.textContent.includes("MARK-SELECT"));
            const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
              const index = node.data.indexOf("MARK-SELECT");
              if (index < 0) continue;
              const range = document.createRange();
              range.setStart(node, index);
              range.setEnd(node, index + 1);
              const box = range.getBoundingClientRect();
              return { x: box.left, y: row.getBoundingClientRect().top };
            }
            return undefined;
          });
          check(frozen && near(frozen.x, live.x) && near(frozen.y, live.y), `${label}: entering Select moved the text`, { live, frozen });
          await page.keyboard.press("Escape");
          await page.locator(".persea-unified-select").waitFor({ state: "hidden" });
        }
      }
      checkConsole(`select ${viewport.name}`);
    } finally {
      await context.close();
    }
  }
}

// ---------------------------------------------------------------------------
// The replay notice sits where the terminal will appear.
async function loadingCase(browser, fixture, api, control) {
  for (const viewport of VIEWPORTS) {
    const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height },
      isMobile: viewport.touch, hasTouch: viewport.touch, ignoreHTTPSErrors: true });
    const page = await context.newPage();
    watch(page, `loading ${viewport.name}`);
    try {
      for (const position of POSITIONS) {
        const label = `${viewport.name} ${position}`;
        // Unload the prior terminal document before resetting fixture handles so
        // an in-flight WebSocket upgrade from the previous position cannot race
        // with reset and draw an HTTP 410 console error.
        await page.goto("about:blank");
        // The hold outlasts the bounded retry below, so a misplaced notice is
        // reported as misplaced rather than as gone.
        await control({ reset: true, holdPrepareMs: 4_000, preferences: { font_size: 14, terminal_position: position } });
        const inventory = await (await api.get("/api/inventory")).json();
        const session = inventory.realms[0].servers[0].sessions[0];
        const hash = new URLSearchParams({ handle: session.handles.control, mode: "control", history: "1000",
          name: session.name, draft_scope: fixture.draftScope, engine: "unified-dev" });
        await page.goto(`${fixture.origin}/terminal?engine=unified-dev#${hash}`);
        await page.locator(".persea-unified-loading").waitFor({ state: "visible" });
        const box = await eventually(async () => {
          const m = await page.evaluate(() => {
            const panel = document.querySelector(".persea-unified-loading");
            const stage = panel.getBoundingClientRect();
            const identity = panel.querySelector(".persea-unified-loading__identity").getBoundingClientRect();
            const detail = panel.querySelector(".persea-unified-loading__detail").getBoundingClientRect();
            return {
              position: document.querySelector(".persea-unified-terminal").dataset.terminalPosition,
              visible: !panel.hidden,
              stage: { left: stage.left, top: stage.top, width: stage.width, height: stage.height },
              content: { left: Math.min(identity.left, detail.left), right: Math.max(identity.right, detail.right), top: identity.top, bottom: detail.bottom },
            };
          });
          const padding = 16;
          const centreX = (m.content.left + m.content.right) / 2;
          const centreY = (m.content.top + m.content.bottom) / 2;
          check(m.visible && m.position === position, `${label}: replay notice not showing the choice`, m);
          if (position === "top-left") check(near(m.content.left, m.stage.left + padding) && near(m.content.top, m.stage.top + padding), `${label}: replay notice is not top left`, m);
          if (position === "top-center") check(near(centreX, m.stage.left + m.stage.width / 2) && near(m.content.top, m.stage.top + padding), `${label}: replay notice is not top center`, m);
          if (position === "center") check(near(centreX, m.stage.left + m.stage.width / 2) && near(centreY, m.stage.top + m.stage.height / 2), `${label}: replay notice is not centred`, m);
          return m;
        }, 1_500);
        if (SHOTS && position === "center") await shot(page, `${viewport.name}-loading-center`);
        check(await page.locator(".persea-unified-loading").isVisible(), `${label}: replay notice was gone before it was measured`, box);
      }
      checkConsole(`loading ${viewport.name}`);
    } finally {
      await context.close();
    }
  }
}

// ---------------------------------------------------------------------------
// Settings → Appearance → Terminal position reaches an open terminal live:
// same document, rows in view kept.
async function liveCase(browser, fixture, api, control, snapshot) {
  for (const viewport of VIEWPORTS) {
    const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height },
      isMobile: viewport.touch, hasTouch: viewport.touch, ignoreHTTPSErrors: true });
    const terminal = await context.newPage();
    watch(terminal, `live ${viewport.name} terminal`);
    try {
      await control({ reset: true, geometryA: { columns: 36, rows: 10 }, preferences: { font_size: 14, terminal_position: "top-center" } });
      await openTerminal(terminal, fixture, api);
      await control({ writeLive: Array.from({ length: 80 }, (_, index) => transcriptLine(index + 2)).join("\r\n") + "\r\n" });
      await terminal.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent?.includes("line-080"));
      await terminal.evaluate(() => { window.__positionDocument = "kept"; });
      // Read history while the setting changes: the rows in view must stay.
      const beforeScroll = await measure(terminal);
      const cell = beforeScroll.screen.height / 10;
      await scrollTo(terminal, { top: Math.round(beforeScroll.padY + cell * 20) });
      const anchored = await eventually(async () => {
        const m = await measure(terminal);
        check(m.topVisibleHistory && m.topVisibleHistory.text === transcriptLine(20), `live ${viewport.name}: could not park on history row 20`, m.topVisibleHistory);
        return m;
      });

      const dashboard = await context.newPage();
      watch(dashboard, `live ${viewport.name} dashboard`);
      await dashboard.goto(`${fixture.origin}/`);
      await dashboard.getByRole("button", { name: "Settings" }).click();
      await dashboard.locator(".dashboard-appearance__position").waitFor();
      check(await dashboard.getByLabel("Top center", { exact: true }).isChecked(), `live ${viewport.name}: Settings does not show the stored choice`);
      if (viewport.name === "desktop") {
        if (SHOTS) await dashboard.locator(".dashboard-appearance").first().screenshot({ path: path.join(SHOTS, `${ENGINE}-settings-desktop.png`) });
      } else if (SHOTS) {
        await dashboard.locator(".dashboard-appearance").first().screenshot({ path: path.join(SHOTS, `${ENGINE}-settings-phone.png`) });
      }

      for (const position of ["center", "top-left", "top-center"]) {
        await dashboard.getByLabel(LABELS[position], { exact: true }).check();
        await eventually(async () => {
          const operation = (await snapshot()).preferenceOperations.at(-1);
          check(operation?.terminal_position === position, `live ${viewport.name}: Settings did not save ${position}`, operation);
        });
        await eventually(async () => {
          const m = await measure(terminal);
          const want = expectedRest(m, position);
          check(m.position === position, `live ${viewport.name}: the open terminal did not take ${position}`, m.position);
          check(near(m.host.left, want.left), `live ${viewport.name}: the open terminal is not placed horizontally for ${position}`, { want, host: m.host, clientWidth: m.clientWidth });
          check(m.topVisibleHistory && m.topVisibleHistory.text === anchored.topVisibleHistory.text, `live ${viewport.name}: changing the position moved the rows in view`, { before: anchored.topVisibleHistory, after: m.topVisibleHistory });
          check(near(m.topVisibleHistory.left, want.left + m.padY), `live ${viewport.name}: history rows did not align horizontally with ${position}`, { wantLeft: want.left + m.padY, historyLeft: m.topVisibleHistory.left });
        }, 5_000);
        check(await terminal.evaluate(() => window.__positionDocument === "kept"), `live ${viewport.name}: the terminal reloaded to apply ${position}`);
        if (SHOTS && viewport.name === "desktop" && position === "center") {
          await dashboard.locator(".dashboard-appearance").first().screenshot({ path: path.join(SHOTS, `${ENGINE}-settings-desktop-center.png`) });
        }
      }
      checkConsole(`live ${viewport.name}`);
    } finally {
      await context.close();
    }
  }
}

// ---------------------------------------------------------------------------
// Workspace panes follow the setting like the single terminal does.
async function workspaceCase(browser) {
  const fixture = await startWorkspaceFixture(UI, { tls: true, playwrightScreenshotStyle: SHOTS !== "" });
  const api = await playwright.request.newContext({ baseURL: fixture.origin, ignoreHTTPSErrors: true });
  const control = async (data) => (await api.post("/__fixture/control", { data })).json();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: true });
  try {
    const names = ["ws01", "ws02"];
    const tree = { kind: "split", direction: "row", weights: [1, 1],
      children: names.map((name) => ({ kind: "leaf", session: { realm: "local", server: "private", name }, on_missing: "offer" })) };
    await control({ reset: true, sessions: names, workspace: { name: "ops", tree }, preferences: { font_size: 14, terminal_position: "top-center" } });
    for (const name of names) await control({ session: name, columns: 30, rows: 8 });
    const workspace = await context.newPage();
    watch(workspace, "workspace");
    await workspace.goto(`${fixture.origin}/workspace?engine=unified-dev#name=ops`);
    await workspace.getByRole("button", { name: /^Open workspace/ }).click();
    await workspace.waitForFunction((count) => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === count, names.length);
    await workspace.evaluate(() => { window.__positionDocument = "kept"; });
    const panes = () => workspace.evaluate(() => [...document.querySelectorAll(".ws-cell .persea-unified-terminal")].map((shell) => {
      const scroller = shell.querySelector(".persea-unified-scroll");
      const box = scroller.getBoundingClientRect();
      const host = shell.querySelector(".persea-unified-xterm").getBoundingClientRect();
      return { position: shell.dataset.terminalPosition, clientWidth: scroller.clientWidth, clientHeight: scroller.clientHeight, scrollLeft: scroller.scrollLeft,
        host: { left: host.left - box.left - scroller.clientLeft, top: host.top - box.top - scroller.clientTop, width: host.width, height: host.height } };
    }));
    const expectPanes = (position) => eventually(async () => {
      const all = await panes();
      check(all.length === names.length, "workspace: panes missing", all);
      for (const [index, pane] of all.entries()) {
        const want = expectedRest(pane, position);
        check(pane.position === position && near(pane.host.left, want.left) && near(pane.host.top, want.top),
          `workspace pane ${index}: not placed for ${position}`, { want, pane });
        check(pane.host.width < pane.clientWidth && pane.host.height < pane.clientHeight, `workspace pane ${index}: grid is not smaller than its pane`, pane);
      }
    }, 5_000);
    await expectPanes("top-center");

    const dashboard = await context.newPage();
    watch(dashboard, "workspace dashboard");
    await dashboard.goto(`${fixture.origin}/`);
    await dashboard.getByRole("button", { name: "Settings" }).click();
    for (const position of ["center", "top-left", "top-center"]) {
      await dashboard.getByLabel(LABELS[position], { exact: true }).check();
      await expectPanes(position);
      if (position === "center") await shot(workspace, "workspace-center");
    }
    check(await workspace.evaluate(() => window.__positionDocument === "kept"), "workspace: the workspace reloaded to apply the position");

    // Multi-pane scrollback + pane hide/show (maximize/restore) lifecycle:
    // scrolling history inside workspace panes and hiding/restoring a sibling
    // pane with streamed output must emit zero scroll-linked warnings and
    // zero extra WebSocket connections or RESIZE_REQUESTs.
    const wsSnapBefore = await (await api.get("/__fixture/control")).json();
    const wsSeed = Array.from({ length: 80 }, (_, i) => `ws-hist-${String(i).padStart(3, "0")} abcdef`).join("\r\n") + "\r\n";
    for (const name of names) await control({ session: name, writeLive: wsSeed });
    await workspace.waitForFunction(() => [...document.querySelectorAll(".ws-cell .xterm-rows")].every((el) => el.textContent.includes("ws-hist-079")));
    const paneScroller = name => `.ws-cell[data-ws-session="${name}"] .persea-unified-scroll`;
    for (const name of names) {
      await workspace.locator(paneScroller(name)).hover();
      await wheelUntilMoved(workspace, paneScroller(name), -320);
      await wheelUntilMoved(workspace, paneScroller(name), 320);
    }
    // Maximize pane 2 (hiding pane 1 via setPresented(false)), stream output
    // to hidden pane 1, then restore grid (setPresented(true)) and scroll pane 1.
    await workspace.locator('.ws-cell[data-ws-session="ws02"] .ws-cell__zoom').click();
    await workspace.locator(".ws-workspace-zoom").waitFor({ state: "visible" });
    await control({ session: "ws01", writeLive: "ws01-while-hidden-line\r\n" });
    await delay(100);
    await workspace.locator(".ws-workspace-zoom").click();
    await workspace.locator(".ws-workspace-zoom").waitFor({ state: "hidden" });
    await workspace.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws01"] .xterm-rows')?.textContent?.includes("ws01-while-hidden-line"));
    await workspace.locator(paneScroller("ws01")).hover();
    await wheelUntilMoved(workspace, paneScroller("ws01"), -280);
    const wsSnapAfter = await (await api.get("/__fixture/control")).json();
    check(wsSnapAfter.attachments.length === wsSnapBefore.attachments.length, "workspace: scroll and maximize/restore opened extra WebSocket", { before: wsSnapBefore.attachments.length, after: wsSnapAfter.attachments.length });
    check(wsSnapAfter.attachments.every((a) => (a.resizes || 0) === 0), "workspace: scroll and maximize/restore emitted RESIZE_REQUEST", wsSnapAfter.attachments.map((a) => a.resizes));
    checkConsole("workspace");
  } finally {
    await context.close();
    await api.dispose();
    await fixture.close();
  }
}

async function main() {
  if (!playwright[ENGINE]) throw new Error(`Playwright has no ${ENGINE} engine`);
  const browser = await launch();
  // The gate runs under the exact document policy; only a screenshot run
  // authorizes Playwright's no-op capture style.
  const fixture = await startFixture(UI, { tls: true, playwrightScreenshotStyle: SHOTS !== "" });
  const api = await playwright.request.newContext({ baseURL: fixture.origin, ignoreHTTPSErrors: true });
  const control = async (data) => (await api.post("/__fixture/control", { data })).json();
  const snapshot = async () => (await api.get("/__fixture/control")).json();
  try {
    if (enabled("placement")) { await placementCase(browser, fixture, api, control); console.log(`terminal position ${ENGINE}: placement PASS`); }
    if (enabled("history")) { await historyCase(browser, fixture, api, control, snapshot); console.log(`terminal position ${ENGINE}: history, touch and tap PASS`); }
    if (enabled("select")) { await selectCase(browser, fixture, api, control); console.log(`terminal position ${ENGINE}: select PASS`); }
    if (enabled("loading")) { await loadingCase(browser, fixture, api, control); console.log(`terminal position ${ENGINE}: loading PASS`); }
    if (enabled("live")) { await liveCase(browser, fixture, api, control, snapshot); console.log(`terminal position ${ENGINE}: live Settings PASS`); }
    if (enabled("workspace")) { await workspaceCase(browser); console.log(`terminal position ${ENGINE}: workspace PASS`); }
    if (enabled("screenshots")) { await screenshotCase(browser, fixture, api, control); console.log(`terminal position ${ENGINE}: screenshots written to ${SHOTS}`); }
    console.log(`terminal position browser ${ENGINE}: PASS`);
  } finally {
    await api.dispose();
    await browser.close();
    await fixture.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : error);
  process.exitCode = 1;
});
