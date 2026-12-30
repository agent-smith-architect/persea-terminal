"use strict";
// Quick Shell chrome, Minimize and Split view. The drawer looks like the
// workspace header around it, and showing two shells never resizes tmux.

const assert = require("node:assert/strict");
const { startWorkspaceFixture } = require("./workspace_fixture.cjs");
const { agent, leaf, openPage, openQuickShell, openStandalone, openWorkspace, postControl, readState } = require("./workspace_browser_helpers.cjs");
const {
  ATTACH, DESKTOP, DIVIDER, DOCKS, DRAWER, ENGINE, HEADER, KEEP, MINIMIZE, NEW, OPENER, PANE_MENU, PHONE, PREFS, SPLIT, TABLET, TABS, THEMES, UI,
  arrange, centre, dockTo, drop, expectLive, expectNoResize, expectPopoverInside, expectRefused, expectView, installColours, openDrawer, paneOf, reading, runCases,
  scrap, seed, settle, shellName, shellState, slotLabel, slotPane, tab, until, view,
} = require("./quick_shell_browser_helpers.cjs");

const touchTargets = (page) => page.locator(`${HEADER} button.persea-tool`).evaluateAll((nodes) => nodes.filter((node) => node.getClientRects().length > 0)
  .map((node) => ({ name: node.className.split("--").pop(), width: node.getBoundingClientRect().width, height: node.getBoundingClientRect().height })));
const savedSplit = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)).splitPct ?? null, PREFS);
const valueNow = async (page) => Number(await page.locator(DIVIDER).getAttribute("aria-valuenow"));
async function chromeMatchesWorkspace(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 2);
  const { context, page } = await openDrawer(browser, watched, origin, { prefs: { dock: "bottom" } });
  try {
    const measured = await page.evaluate(() => {
      const box = (node) => node.getBoundingClientRect();
      const shown = (node) => node.getClientRects().length > 0;
      const style = (node) => {
        const css = getComputedStyle(node);
        return { height: box(node).height, radius: css.borderRadius, font: `${css.fontWeight} ${css.fontSize} ${css.fontFamily}` };
      };
      const drawer = document.querySelector(".persea-quick-shell");
      const header = drawer.querySelector(".persea-quick-shell__header");
      const tools = [...header.querySelectorAll("button.persea-tool")].filter(shown);
      const folded = [...drawer.querySelectorAll(".persea-quick-shell__pane:not([hidden]) .persea-unified-toolbar__controls > button")].filter(shown);
      const reference = document.querySelector(".ws-workspace-header button.ws-workspace-agents");
      const minimize = header.querySelector(".persea-quick-shell__btn--minimize");
      const amber = document.createElement("i");
      amber.style.color = "var(--qs-ephem-accent)";
      header.append(amber);
      const accent = getComputedStyle(amber).color;
      amber.remove();
      const last = Math.max(...[...tools, ...folded].map((button) => box(button).right));
      return {
        reference: style(reference), tools: tools.map(style), count: tools.length,
        header: box(header).height,
        gap: box(drawer.querySelector(".persea-quick-shell__body")).top - box(header).bottom,
        clipped: tools.filter((button) => box(button).top < box(header).top || box(button).bottom > box(header).bottom).length,
        folded: folded.map((button) => box(button).height),
        glyphs: [...header.querySelectorAll("button")].filter(shown)
          .filter((button) => !button.querySelector("svg") && /^[^\w]*$/.test(button.textContent)).map((button) => button.className),
        minimize: { last: box(minimize).right === last, colour: getComputedStyle(minimize).color === accent, icon: Math.round(box(minimize.querySelector("svg")).width) },
      };
    });
    assert.equal(measured.reference.height, 28);
    assert.ok(measured.count >= 10, `every header control is measured (${measured.count})`);
    for (const tool of measured.tools) assert.deepEqual(tool, measured.reference, "a drawer button looks like a workspace button");
    assert.deepEqual([measured.header, measured.gap, measured.clipped], [34, 0, 0], "the header keeps its height, so the terminal keeps its rows");
    assert.ok(measured.folded.length >= 3 && measured.folded.every((height) => height === 24), `folded pane tools ${measured.folded}`);
    assert.deepEqual(measured.glyphs, [], "icons are drawn, not typed");
    assert.deepEqual(measured.minimize, { last: true, colour: true, icon: 14 });
    await expectNoResize(origin, "opening");
  } finally {
    await context.close();
  }
}

// The buttons of a pane's toolbar as painted, by what they do.
const paneTools = (page, scope) => page.locator(scope).evaluateAll((roots) => roots.filter((root) => root.getClientRects().length > 0).map((root) => {
  const controls = root.querySelector(".persea-unified-toolbar__controls");
  const edge = controls.getBoundingClientRect();
  // The tools of a folded header are in the header instead of the pane.
  const own = root.closest(".persea-quick-shell__pane, .ws-cell").getBoundingClientRect();
  const pane = edge.top < own.top ? root.closest(".persea-quick-shell").querySelector(".persea-quick-shell__header").getBoundingClientRect() : own;
  return Object.fromEntries(["copy", "toolbar-paste", "view-disclosure", "quick-actions", "composer-toggle"].flatMap((name) => {
    const button = controls.querySelector(`button.persea-unified-${name}`);
    if (button.getClientRects().length === 0) return [];
    const [box, css, icon] = [button.getBoundingClientRect(), getComputedStyle(button), button.querySelector("svg")];
    return [[name, {
      width: Math.round(box.width * 10) / 10, height: box.height, icon: icon && icon.getBoundingClientRect().width,
      border: `${css.borderTopWidth} ${css.borderTopStyle} ${css.borderTopColor}`, radius: css.borderRadius, background: css.backgroundColor, color: css.color,
      font: `${css.fontWeight} ${css.fontSize} ${css.fontFamily}`, padding: `${css.paddingTop} ${css.paddingLeft}`, gap: getComputedStyle(controls).columnGap,
      cut: box.left < edge.left - 0.6 || box.right > edge.right + 0.6 || button.scrollWidth > button.clientWidth + 1,
      inPane: box.left >= pane.left && box.right <= pane.right && box.top >= pane.top && box.bottom <= pane.bottom,
    }]];
  }));
}));
const CELL = ".ws-cell .persea-unified-toolbar";
const PANES = `${DRAWER} .persea-quick-shell__pane:not([hidden]) .persea-unified-toolbar`;
const ALL_TOOLS = ["copy", "toolbar-paste", "view-disclosure", "quick-actions", "composer-toggle"];
const CLEAR = /rgba\(0, 0, 0, 0\)|transparent/;

// A pane's toolbar is the one of a workspace pane, wherever it is shown.
async function toolbarMatchesWorkspace(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 2);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [2, 1], prefs: { dock: "bottom" } });
  try {
    const same = async (label, names = ALL_TOOLS) => {
      await page.mouse.move(2, 2);
      for (const theme of THEMES) {
        await page.evaluate((name) => {
          document.body.dataset.wsTheme = document.body.dataset.perseaTheme = name;
          for (const pane of document.querySelectorAll(".persea-unified-terminal")) pane.dataset.theme = name;
        }, theme);
        const [[cell], panes] = [await paneTools(page, CELL), await paneTools(page, PANES)];
        assert.deepEqual(Object.keys(cell), ALL_TOOLS);
        assert.ok(panes.length > 0, label);
        for (const pane of panes) {
          assert.deepEqual(Object.keys(pane), names, `${label}: the buttons`);
          for (const name of names) assert.deepEqual(pane[name], cell[name], `${label} in ${theme}: ${name} looks like the one of a workspace pane`);
        }
      }
      return (await paneTools(page, PANES))[0];
    };
    // The controls inside the View popover, which the toolbar's sizes leave alone.
    const popover = async (scope) => {
      const at = page.locator(scope).first();
      await at.locator("button.persea-unified-view-disclosure").click();
      await at.locator(".persea-unified-view-popover").waitFor({ state: "visible" });
      await page.mouse.move(2, 2);
      const controls = await at.locator(".persea-unified-view-popover").evaluate((node) => [...node.querySelectorAll("button, label")].filter((part) => part.getClientRects().length > 0).map((part) => {
        const css = getComputedStyle(part);
        return { name: part.textContent.replace(/ ?[\d=\u2192].*/, ""), height: part.getBoundingClientRect().height, font: `${css.fontWeight} ${css.fontSize} ${css.fontFamily}`, padding: css.padding, border: `${css.borderTopWidth} ${css.borderTopStyle}`, radius: css.borderRadius, cursor: getComputedStyle(node).cursor };
      }));
      await page.keyboard.press("Escape");
      await at.locator(".persea-unified-view-popover").waitFor({ state: "hidden" });
      return controls;
    };
    const inCell = await popover(CELL);
    assert.ok(inCell.length >= 8, `the popover has its controls (${inCell.length})`);
    assert.ok(inCell.every(({ height }) => height === 32), `popover controls ${JSON.stringify(inCell.map(({ height }) => height))}`);

    const wide = await same("wide");
    assert.deepEqual(await popover(PANES), inCell, "wide: the View popover");
    assert.deepEqual(Object.values(wide).map(({ height, icon, cut }) => [height, icon, cut]), [[24, null, false], [24, 15, false], [24, null, false], [24, 15, false], [24, 15, false]]);
    for (const name of ["view-disclosure", "quick-actions", "composer-toggle"]) assert.match(`${wide[name].border} ${wide[name].background}`, new RegExp(`(${CLEAR.source}).*(${CLEAR.source})`), `${name} has no box of its own`);
    // Between the two, only Select is left out.
    await page.setViewportSize({ width: 900, height: 900 });
    await same("folded without Select", ALL_TOOLS.slice(1));
    await page.setViewportSize({ width: 1200, height: 900 });
    await dockTo(page, "right");
    await same("narrow");
    await page.locator(SPLIT).click();
    await expectView(page, [1, 2], 2, "split");
    assert.deepEqual((await paneTools(page, PANES)).length, 2);
    await same("split");
    assert.deepEqual(await popover(PANES), inCell, "split: the View popover");
    await expectNoResize(origin, "the toolbar");
  } finally {
    await context.close();
  }
}

// No button moves or is cut off: not by a selection, nor by a wide tmux window.
async function toolbarKeepsItsPlaces(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 2, { columns: 204, rows: 100 });
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [2, 1], prefs: { dock: "bottom", rightPct: 50 } });
  try {
    const places = (pane) => pane.locator(".persea-unified-toolbar__controls > button:visible").evaluateAll((nodes) => nodes.map((node) => { const { left, width } = node.getBoundingClientRect(); return [node.getAttribute("class").split(" ")[0], Math.round(left * 10) / 10, Math.round(width * 10) / 10]; }));
    const state = (pane) => pane.locator(".persea-unified-toolbar-paste").getAttribute("data-paste-state");
    const select = async (label) => {
      const pane = await paneOf(page, 1);
      await until(async () => { const size = await pane.locator("button.persea-unified-view-disclosure").textContent(); return size === "204\u00d7100" || size; }, `${label}: a wide tmux window`);
      for (const tools of await paneTools(page, PANES)) for (const [name, { cut }] of Object.entries(tools)) assert.equal(cut, false, `${label}: ${name} is whole beside 204\u00d7100`);
      await pane.locator("button.persea-unified-copy").click();
      await pane.locator(".persea-unified-select__row").first().waitFor();
      const before = await places(pane);
      assert.equal(await state(pane), "paste");
      await pane.locator(".persea-unified-select__row").evaluateAll((rows) => {
        const range = document.createRange();
        range.selectNodeContents(rows.find((row) => row.textContent.trim() !== ""));
        getSelection().removeAllRanges();
        getSelection().addRange(range);
      });
      await until(async () => await state(pane) === "copy" || await state(pane), `${label}: Paste is Copy now`);
      assert.deepEqual(await places(pane), before, `${label}: no button moves`);
      await pane.locator("button.persea-unified-copy").click();
      await until(async () => await state(pane) === "paste" || await state(pane), `${label}: and Paste again`);
      assert.deepEqual(await places(pane), before, `${label}: nor back`);
    };
    await select("wide");
    await dockTo(page, "right");
    await select("narrow");
    await page.locator(SPLIT).click();
    await expectView(page, [1, 2], 2, "split");
    await select("split");

    // The smallest pane has no room for Select. View gives way to one that is on.
    await page.setViewportSize({ width: 1100, height: 900 });
    await arrange(page, 1, "Move left");
    const slot = page.locator(slotPane(0));
    const { width } = await slot.boundingBox();
    assert.ok(width >= 260 && width < 340, `a narrow pane (${width})`);
    const names = async () => Object.keys((await paneTools(page, `${slotPane(0)} .persea-unified-toolbar`))[0]);
    assert.deepEqual(await names(), ALL_TOOLS.slice(1));
    await arrange(page, 0, "Move up");
    await slot.locator("button.persea-unified-copy").click();
    await slot.locator(".persea-unified-select__row").first().waitFor();
    await arrange(page, 0, "Move left");
    assert.deepEqual(await names(), ["copy", "toolbar-paste", "quick-actions", "composer-toggle"]);
    const last = await slot.locator("button.persea-unified-composer-toggle").boundingBox();
    const pane = await slot.boundingBox();
    assert.ok(last.x + last.width <= pane.x + pane.width, "Composer stays in the pane");
    await expectNoResize(origin, "selecting");
  } finally {
    await context.close();
  }
}

// Parts of a pane that a press reaches: whole inside of the pane, and on top at
// the middle and near every corner.
const outOfReach = (pane, selectors) => pane.evaluate((node, list) => {
  const outer = node.getBoundingClientRect();
  return list.flatMap((selector) => {
    const part = [...node.querySelectorAll(selector)].find((found) => found.getClientRects().length > 0);
    if (!part) return [`${selector} is not shown`];
    const { left, top, right, bottom } = part.getBoundingClientRect();
    if (left < outer.left || right > outer.right || top < outer.top - 0.1 || bottom > outer.bottom + 0.1) return [`${selector} leaves the pane: ${JSON.stringify({ left, top, right, bottom, outer })}`];
    return [[0.5, 0.5], [0.15, 0.2], [0.85, 0.2], [0.15, 0.8], [0.85, 0.8]].flatMap(([x, y]) => {
      const hit = document.elementFromPoint(left + (right - left) * x, top + (bottom - top) * y);
      return hit && (part === hit || part.contains(hit)) ? [] : [`${selector} is covered at ${x}, ${y} by ${hit?.className}`];
    });
  });
}, selectors);
const EDITOR = ".attachment-page__composer-textarea";
const INSERT = ".attachment-page__composer-send";
const WIPE = ".attachment-page__composer-clear";
const PANEL = ".attachment-page__composer";
const SPEECH = { enabled: true, mode: "utterance", streaming: false, max_bytes: 8388608, max_duration_seconds: 300, remote: false, media_types: ["audio/webm", "audio/ogg", "audio/mp4", "audio/wav"] };

// The Composer of the lowest pane that a drawer offers, with everything in reach.
async function lowComposer(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 2);
  const { context, page } = await openPage(browser, { viewport: { width: 1280, height: 680 }, reducedMotion: "reduce" }, watched);
  try {
    // The dock as it opens, without a size of the operator's own.
    await page.addInitScript(([key, value]) => { if (localStorage.getItem(key) === null) localStorage.setItem(key, value); }, [PREFS, JSON.stringify({ dock: "bottom" })]);
    await openWorkspace(page, origin, 1);
    await openQuickShell(page, OPENER);
    for (const n of [2, 1]) {
      await tab(page, n).click();
      await expectLive(page, origin, n);
    }
    await drop(page, tab(page, 1), 1, "bottom");
    const pane = await paneOf(page, 1);
    const { height } = await pane.boundingBox();
    assert.ok(height >= 119.5 && height < 125, `the lowest pane (${height})`);
    await pane.locator("button.persea-unified-composer-toggle").click();
    const editor = pane.locator(EDITOR);
    await editor.waitFor({ state: "visible" });
    const typed = async () => (await readState(origin)).attachments.filter((item) => item.session === shellName(1)).flatMap((item) => item.inputs).join("");
    await editor.fill("one\ntwo\nthree\nfour");
    await settle(page);
    assert.deepEqual(await outOfReach(pane, [EDITOR, WIPE, INSERT, ".attachment-page__composer-close"]), []);
    assert.ok(await editor.evaluate((node) => node.clientHeight / parseFloat(getComputedStyle(node).lineHeight)) >= 2, "two lines of the draft show");
    assert.ok(await pane.locator(".persea-unified-scroll").evaluate((node) => node.clientHeight) >= 36, "and the terminal keeps some rows");
    await pane.locator(WIPE).click();
    assert.equal(await editor.inputValue(), "", "Clear works");

    // A question about line breaks shows above, and its other answer by scrolling.
    await editor.fill("first\nsecond");
    await pane.locator(INSERT).click();
    const status = pane.locator(".attachment-page__composer-status");
    await until(async () => await status.textContent() === "Line breaks may act as Enter here." || await status.textContent(), "the guard asks");
    await settle(page);
    const [outer, message, panel] = [await pane.boundingBox(), await status.boundingBox(), await pane.locator(PANEL).boundingBox()];
    assert.ok(message.y >= outer.y && message.y + message.height <= panel.y + 1 && message.x >= outer.x && message.x + message.width <= outer.x + outer.width, `the message is in the pane ${JSON.stringify({ outer, message, panel })}`);
    assert.deepEqual(await outOfReach(pane, [EDITOR, WIPE, INSERT]), [], "while it asks");
    const join = ".attachment-page__composer-guard-actions button";
    await pane.locator(join).scrollIntoViewIfNeeded();
    assert.deepEqual(await outOfReach(pane, [join]), [], "its button can be scrolled to");
    await pane.locator(PANEL).evaluate((node) => { node.scrollTop = 0; });
    assert.equal(await typed(), "", "nothing is sent yet");
    await editor.fill("single line");
    await pane.locator(INSERT).click();
    await until(async () => (await typed()).includes("single line") || await typed(), "Insert works");

    // With more room the panel has its rows and its grip again.
    if (!await editor.isVisible()) await pane.locator("button.persea-unified-composer-toggle").click();
    await until(async () => await pane.locator(`${PANEL}[data-tight="wide"]`).isVisible(), "one row again");
    await page.setViewportSize({ width: 1280, height: 1100 });
    await until(async () => await pane.locator(`${PANEL}[data-tight]`).count() === 0, "rows of its own");
    assert.equal(await pane.locator(".attachment-page__composer-grip").isVisible(), true);
    const [upper, lower] = [await editor.boundingBox(), await pane.locator(INSERT).boundingBox()];
    assert.ok(upper.y + upper.height <= lower.y, "the buttons are below the editor");

    // As low and as narrow as a pane gets.
    await dockTo(page, "right");
    await page.setViewportSize({ width: 1100, height: 1100 });
    await arrange(page, 1, "Move left");
    await page.setViewportSize({ width: 1100, height: 205 });
    await expectView(page, [1, 2], 1, "side by side");
    await until(async () => await pane.locator(`${PANEL}[data-tight="narrowest"]`).count() === 1, "low and narrow");
    await editor.fill("one\ntwo");
    await settle(page);
    assert.deepEqual(await outOfReach(pane, [EDITOR, WIPE, INSERT, "button.persea-unified-composer-toggle"]), [], "low and narrow");
    // Also in panes a bit wider, and while it asks, which makes Insert longer.
    for (const [width, tight] of [[1100, "narrowest"], [1200, "narrowest"], [1260, "narrow"], [1360, "narrow"], [1600, "narrow"], [1720, "wide"]]) {
      await page.setViewportSize({ width, height: 205 });
      await until(async () => await pane.locator(PANEL).getAttribute("data-tight") === tight || await pane.locator(PANEL).getAttribute("data-tight"), `${width}px: ${tight}`);
      const close = tight === "narrowest" ? [] : [".attachment-page__composer-close"];
      for (const content of ["draft", "guard"]) {
        await editor.fill("first\nsecond");
        if (content === "guard") await pane.locator(INSERT).click();
        await settle(page);
        const label = `${width}px, ${content}`;
        assert.equal(await pane.locator(PANEL).getAttribute("data-content"), content, label);
        assert.deepEqual(await outOfReach(pane, [EDITOR, WIPE, INSERT, ...close]), [], label);
        const room = (await editor.boundingBox()).width;
        assert.ok(room >= 96, `${label}: the editor has ${room}px`);
      }
    }
    await expectNoResize(origin, "a low Composer");
  } finally {
    await context.close();
  }

  // Dictation gives the panel another structure.
  const speaking = await startWorkspaceFixture(UI, { tls: ENGINE === "webkit", playwrightScreenshotStyle: true, speechToText: SPEECH });
  try {
    await seed(speaking, 2);
    const second = await openDrawer(browser, watched, speaking.origin, { attach: [2, 1], prefs: { dock: "bottom", bottomPct: 44 }, context: { viewport: { width: 1280, height: 680 }, reducedMotion: "reduce" } });
    try {
      await drop(second.page, tab(second.page, 1), 1, "bottom");
      const pane = await paneOf(second.page, 1);
      await pane.locator("button.persea-unified-composer-toggle").click();
      await pane.locator(EDITOR).fill("one\ntwo\nthree");
      await settle(second.page);
      assert.equal(await pane.locator(`${PANEL}[data-dictation][data-tight]`).count(), 1);
      assert.deepEqual(await outOfReach(pane, [EDITOR, WIPE, INSERT, ".dictation-mic"]), [], "with dictation");
      await pane.locator(WIPE).click();
      await pane.locator(EDITOR).fill("spoken");
      await pane.locator(INSERT).click();
      await until(async () => (await readState(speaking.origin)).attachments.some((item) => item.session === shellName(1) && item.inputs.join("").includes("spoken")), "Insert works with dictation");
    } finally {
      await second.context.close();
    }
  } finally {
    await speaking.close();
  }
}

// The folded header keeps its tabs, at every width and also while something is
// selected, when Select joins the tools.
async function foldedTabs(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 3, { columns: 204, rows: 100 });
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [2, 1], prefs: { dock: "bottom", bottomPct: 30 } });
  try {
    const pane = await paneOf(page, 1);
    const check = async (width, selecting) => {
      const label = `${width}px${selecting ? ", selecting" : ""}`;
      await page.setViewportSize({ width, height: 700 });
      await settle(page);
      const { strip, active, header, tools } = await page.evaluate(() => {
        const drawer = document.querySelector(".persea-quick-shell");
        const of = (selector) => drawer.querySelector(selector).getBoundingClientRect();
        const item = drawer.querySelector('.persea-quick-shell__tab-item[data-active="true"] .persea-quick-shell__tab');
        const { left, top, height } = item.getBoundingClientRect();
        return {
          strip: of(".persea-quick-shell__tablist").width, header: of(".persea-quick-shell__header").height,
          active: item.contains(document.elementFromPoint(left + 14, top + height / 2)),
          tools: [...drawer.querySelectorAll(".persea-quick-shell__pane:not([hidden]) .persea-unified-toolbar__controls > button")].filter((button) => button.getClientRects().length > 0).map((button) => {
            const box = button.getBoundingClientRect();
            return `${button.className.match(/unified-(copy|toolbar-paste|view-disclosure|quick-actions|composer-toggle)/)[1]}${button.contains(document.elementFromPoint(box.left + 3, box.top + box.height / 2)) && button.contains(document.elementFromPoint(box.right - 3, box.top + box.height / 2)) ? "" : " is covered"}`;
          }),
        };
      });
      assert.ok(strip >= 84 && active, `${label}: the tabs have ${strip}px${active ? "" : ", and the active one is covered"}`);
      assert.equal(header, 34, `${label}: one row`);
      const shown = width >= 1000 && selecting ? ALL_TOOLS : width < 560 ? undefined : ALL_TOOLS.filter((name) => name !== (selecting ? "view-disclosure" : "copy"));
      if (shown) assert.deepEqual(tools, shown, `${label}: the tools`);
    };
    const widths = [1280, 1000, 999, 900, 860, 780, 740, 640, 584, 560, 540];
    for (const width of widths) await check(width, false);
    // A drawer this low has no Select. It is on from before.
    await page.setViewportSize({ width: 1280, height: 1200 });
    await pane.locator("button.persea-unified-copy").click();
    await pane.locator(".persea-unified-select__row").first().waitFor();
    for (const width of widths) await check(width, true);
    await expectNoResize(origin, "folding");
  } finally {
    await context.close();
  }
}

// A tablet gets targets for fingers in every pane.
async function tabletTargets(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 2, { columns: 204, rows: 100 });
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [2, 1], prefs: { dock: "bottom" }, context: TABLET });
  try {
    const check = async (label, panes, names = () => ALL_TOOLS) => {
      const all = await paneTools(page, PANES);
      assert.equal(all.length, panes, label);
      for (const [index, tools] of all.entries()) {
        assert.deepEqual(Object.keys(tools), names(index), label);
        for (const [name, { width, height, cut, inPane }] of Object.entries(tools)) assert.ok(width >= 44 && height >= 44 && !cut && inPane, `${label}: ${name} is ${width} x ${height}${cut ? ", cut off" : ""}${inPane ? "" : ", outside of its pane"}`);
      }
      for (const label of await page.locator(`${DRAWER} .persea-quick-shell__slot-bar:not([hidden]) .persea-quick-shell__slot-menu:visible`).all()) {
        const { width, height } = await label.boundingBox();
        assert.ok(width >= 44 && height >= 44, `the slot menu target is ${width} x ${height}`);
      }
    };
    await check("one shell", 1);
    await page.locator(SPLIT).tap();
    await expectView(page, [1, 2], 2, "split");
    await check("split", 2);
    await page.setViewportSize({ width: 820, height: 1180 });
    await expectView(page, [1, 2], 2, "upright");
    await check("split, upright", 2);

    // The divider stops where every target still fits, with a wide tmux window too.
    await page.setViewportSize(TABLET.viewport);
    const small = page.locator(slotPane(0));
    const first = await paneOf(page, 1);
    await page.locator(DIVIDER).focus();
    await page.keyboard.press("Home");
    await settle(page);
    const { width } = await small.boundingBox();
    assert.ok(width >= 319.5 && width < 330, `the narrowest pane for fingers (${width})`);
    const inOrder = await page.locator(PANES).evaluateAll((nodes) => nodes.map((node) => node.closest("[data-slot]").dataset.slot));
    const narrow = (names) => (index) => (inOrder[index] === "0" ? names : ALL_TOOLS);
    await check("narrowest", 2, narrow(ALL_TOOLS.slice(1)));
    await page.locator(DIVIDER).focus();
    for (const key of ["ArrowRight", "ArrowRight", "ArrowRight"]) {
      await page.keyboard.press(key);
      await settle(page);
      const tools = await paneTools(page, `${slotPane(0)} .persea-unified-toolbar`);
      for (const [name, { cut, inPane }] of Object.entries(tools[0])) assert.ok(!cut && inPane, `${(await small.boundingBox()).width}px: ${name} is in the pane`);
    }
    // Selecting comes from a wider pane, or from a long press.
    await page.keyboard.press("End");
    await first.locator("button.persea-unified-copy").tap();
    await first.locator(".persea-unified-select__row").first().waitFor();
    await page.locator(DIVIDER).focus();
    await page.keyboard.press("Home");
    await settle(page);
    await check("narrowest, selecting", 2, narrow(["copy", "toolbar-paste", "quick-actions", "composer-toggle"]));
    await first.locator("button.persea-unified-copy").tap();

    // The lowest pane has room for the Composer.
    await page.setViewportSize({ width: 1024, height: 768 });
    await dockTo(page, "right");
    await expectView(page, [1, 2], 2, "one above the other");
    await page.locator(DIVIDER).focus();
    await page.keyboard.press("Home");
    await settle(page);
    const { height } = await small.boundingBox();
    assert.ok(height >= 179.5 && height < 190, `the lowest pane for fingers (${height})`);
    await first.locator("button.persea-unified-composer-toggle").tap();
    await first.locator(EDITOR).fill("one\ntwo\nthree");
    await settle(page);
    assert.deepEqual(await outOfReach(first, [EDITOR, WIPE, INSERT]), [], "the Composer of the lowest pane");
    for (const part of [EDITOR, WIPE, INSERT]) {
      const box = await first.locator(part).boundingBox();
      assert.ok(box.width >= 44 && box.height >= 44, `${part} is ${box.width} x ${box.height}`);
    }
    await expectNoResize(origin, "a tablet");
  } finally {
    await context.close();
  }
}

// Every state of the drawer with text or buttons of its own. `visit` runs in each.
async function walkStates(page, visit) {
  await page.locator(KEEP).click();
  await page.locator(".persea-quick-shell__keep summary").click();
  await page.locator('.persea-quick-shell__keep [name="session_name"]').fill("not a name");
  await page.locator(".persea-quick-shell__bar .persea-quick-shell__btn--primary").first().click();
  await page.locator(".persea-quick-shell__bar-err").waitFor({ state: "visible" });
  await visit("keep form");
  await page.locator(KEEP).click();
  await scrap(page, 1).click();
  await page.locator(".persea-quick-shell__bar--warn").waitFor({ state: "visible" });
  await visit("scrap question");
  await page.locator(".persea-quick-shell__bar--warn .persea-quick-shell__btn", { hasText: "Cancel" }).click();
  await page.locator(`${HEADER} .persea-quick-shell__btn--new-menu`).click();
  await page.locator(".persea-quick-shell__other-btn--scrap").first().waitFor({ state: "visible" });
  await visit("realm menu");
  await page.locator(`${HEADER} .persea-quick-shell__btn--new-menu`).click();
  await page.locator(SPLIT).click();
  await page.locator(ATTACH).waitFor({ state: "visible" });
  await visit("split");
  await page.locator(slotLabel(1)).click();
  await page.locator(PANE_MENU).waitFor({ state: "visible" });
  await visit("pane menu");
  await page.keyboard.press("Escape");
  await page.locator(SPLIT).click();
  await page.setViewportSize({ width: 900, height: 900 });
  await page.locator(`${HEADER} .persea-quick-shell__btn--layout`).click();
  await visit("layout menu");
}

async function seedStates(fixture) {
  const { origin } = fixture;
  const id = await seed(fixture, 2);
  await postControl(origin, {
    quickShells: [{ name: shellName(8), workspaceScope: `ws:${id.Beta}` }],
    agents: { [shellName(1)]: { ...agent(5, "working"), lineage: { parent_handle: agent(1, "working").handle, parent_label: "Agent 1", kind: "spawn" } } },
    ephemeralBusyCommand: "sleep", ephemeralBusySession: shellName(1),
  });
}

async function contrast(browser, fixture, watched) {
  const { origin } = fixture;
  await seedStates(fixture);
  const { context, page } = await openPage(browser, DESKTOP, watched);
  try {
    await installColours(page);
    await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [PREFS, JSON.stringify({ dock: "right", bottomPct: 60, rightPct: 60 })]);
    await openWorkspace(page, origin, 1);
    await openQuickShell(page, OPENER);
    const seen = new Set();
    await walkStates(page, async (state) => {
      for (const theme of THEMES) {
        const low = await page.evaluate(([name]) => {
          document.body.dataset.wsTheme = document.body.dataset.perseaTheme = name;
          const drawer = document.querySelector(".persea-quick-shell");
          const out = { low: [], labels: [] };
          const check = (node, least, label, ...rest) => {
            const ratio = window.contrastOf(node, ...rest);
            out.labels.push(label);
            if (ratio < least) out.low.push(`${label} ${ratio.toFixed(2)}`);
          };
          for (const node of drawer.querySelectorAll("*")) {
            if (node.closest(".persea-unified-terminal, :disabled") || node.getClientRects().length === 0) continue;
            const text = [...node.childNodes].some((child) => child.nodeType === 3 && child.textContent.trim() !== "");
            const kind = window.partOf(node);
            if (text || node.matches("input, select")) check(node, 4.5, kind);
            else if (node.matches("svg")) check(node, 3, `icon of ${window.partOf(node.closest("button"))}`);
            else if (node.matches("[role=separator]") && kind.endsWith("__divider")) check(node, 3, "divider at rest", "backgroundColor", node, "::before");
          }
          return out;
        }, [theme]);
        assert.deepEqual(low.low, [], `${state} in ${theme}`);
        for (const label of low.labels) seen.add(label);
      }
    });
    for (const part of ["persea-quick-shell__bar-err", "persea-quick-shell__other-meta", "persea-quick-shell__btn--danger", "persea-quick-shell__btn--attach",
      "persea-quick-shell__tab-label", "icon of persea-quick-shell__pane-label", "persea-quick-shell__menu-item-meta", "icon of persea-quick-shell__btn--minimize", "icon of persea-quick-shell__tab-lineage", "divider at rest"]) {
      assert.ok(seen.has(part), `${part} was measured (${[...seen].join(", ")})`);
    }
    // The question about a running command follows a refusal.
    expectRefused(watched, 409);
    // Minimize fills with amber under the pointer.
    await page.setViewportSize(DESKTOP.viewport);
    await page.locator(MINIMIZE).hover();
    for (const theme of THEMES) {
      const hover = await page.evaluate(([name, selector]) => {
        document.body.dataset.wsTheme = document.body.dataset.perseaTheme = name;
        const button = document.querySelector(selector);
        return { ratio: window.contrastOf(button), filled: getComputedStyle(button).backgroundColor !== "rgba(0, 0, 0, 0)" };
      }, [theme, MINIMIZE]);
      assert.ok(hover.filled && hover.ratio >= 4, `Minimize under the pointer in ${theme} (${JSON.stringify(hover)})`);
    }
    // The number of a selected tab whose shell cannot be reached.
    await page.mouse.move(5, 5);
    await page.locator(ATTACH).waitFor({ state: "visible" });
    await postControl(origin, { ephemeralListFault: true });
    await page.evaluate(() => new BroadcastChannel("persea-quick-shell-sync-v1").postMessage({ type: "changed", senderId: "another-tab" }));
    const broken = ".persea-quick-shell__tab-item[data-active=\"true\"][data-state=\"unreachable\"] .persea-quick-shell__tab-index";
    await page.locator(broken).waitFor();
    for (const theme of THEMES) {
      const ratio = await page.evaluate(([name, selector]) => {
        document.body.dataset.wsTheme = document.body.dataset.perseaTheme = name;
        const number = document.querySelector(selector);
        // The number has the colour of errors, not that of other numbers.
        const usual = document.querySelector('.persea-quick-shell__tab-item[data-state="live"] .persea-quick-shell__tab-index');
        return getComputedStyle(number).color === getComputedStyle(usual).color ? 0 : window.contrastOf(number);
      }, [theme, broken]);
      assert.ok(ratio >= 4.5, `number of a selected, unreachable tab in ${theme} (${ratio.toFixed(2)})`);
    }
  } finally {
    await context.close();
  }
}

async function dawnWithoutPane(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 0);
  // The only session of this workspace is gone, so no terminal sets the theme.
  await postControl(origin, { workspace: { name: "Gone", tree: leaf("ghost") }, preferences: { theme: "rose-pine-dawn" }, holdEphemeralCreateMs: 1500 });
  const { context, page } = await openPage(browser, DESKTOP, watched);
  try {
    await page.goto(`${origin}/workspace?engine=unified-dev#name=Gone`);
    await page.locator(`.ws-landing__open, ${OPENER}`).first().waitFor();
    if (await page.locator(".ws-landing__open").isVisible()) await page.locator(".ws-landing__open").click();
    await page.locator(OPENER).click();
    await page.locator(HEADER).waitFor({ state: "visible" });
    const early = await page.evaluate((selector) => ({
      terminals: document.querySelectorAll(".persea-unified-terminal").length,
      themes: [document.body.dataset.wsTheme, document.body.dataset.perseaTheme],
      drawer: getComputedStyle(document.querySelector(selector)).backgroundColor,
    }), HEADER);
    assert.equal(early.terminals, 0, "no terminal has opened yet");
    assert.deepEqual(early.themes, ["rose-pine-dawn", "rose-pine-dawn"]);
    assert.equal(early.drawer, "rgb(255, 250, 243)", "the drawer has Dawn's light header");
    await page.locator(`${DRAWER} .xterm-rows`).waitFor();
  } finally {
    await context.close();
  }
}

async function focusRings(browser, fixture, watched) {
  const { origin } = fixture;
  await seedStates(fixture);
  const { context, page } = await openPage(browser, DESKTOP, watched);
  try {
    await installColours(page);
    await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [PREFS, JSON.stringify({ dock: "right", bottomPct: 60, rightPct: 60 })]);
    await openWorkspace(page, origin, 1);
    await openQuickShell(page, OPENER);
    const seen = new Set();
    await walkStates(page, async (state) => {
      // So that focus set from here on counts as keyboard focus: a key press for
      // Chromium, the option for WebKit.
      await page.keyboard.press("Shift");
      const result = await page.evaluate((themes) => {
        const drawer = document.querySelector(".persea-quick-shell");
        const before = document.activeElement;
        const out = { bad: [], names: [] };
        for (const node of drawer.querySelectorAll("button, input, select, summary, [role=separator][tabindex]")) {
          if (node.closest(".persea-unified-terminal") || node.disabled || node.getClientRects().length === 0) continue;
          node.focus({ preventScroll: true, focusVisible: true });
          const name = window.partOf(node);
          out.names.push(name);
          const css = getComputedStyle(node);
          // A ring inside its button lies on the button's own fill.
          const behind = parseFloat(css.outlineOffset) < 0 ? node : node.parentElement;
          for (const theme of themes) {
            document.body.dataset.wsTheme = document.body.dataset.perseaTheme = theme;
            const ring = window.contrastOf(node, "outlineColor", behind);
            if (document.activeElement !== node || css.outlineStyle !== "solid" || css.outlineWidth !== "2px" || ring < 3) {
              out.bad.push(`${name} in ${theme}: ${css.outline} (${ring.toFixed(2)})`);
            }
          }
        }
        before?.focus?.({ preventScroll: true });
        return out;
      }, THEMES);
      assert.deepEqual(result.bad, [], `focus rings: ${state}`);
      for (const name of result.names) seen.add(name);
    });
    for (const part of ["minimize", "split", "keep", "new", "new-menu", "preset", "dock", "layout", "attach", "danger"].map((name) => `persea-quick-shell__btn--${name}`)
      .concat(["divider", "pane-label", "menu-item", "input", "tab-scrap", "tab-lineage", "other-btn--scrap"].map((name) => `persea-quick-shell__${name}`))) {
      assert.ok(seen.has(part), `${part} took the focus (${[...seen].join(", ")})`);
    }
    expectRefused(watched, 409);
  } finally {
    await context.close();
  }
}

async function minimize(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 2);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [1, 2] });
  try {
    assert.equal(await page.locator(MINIMIZE).getAttribute("aria-label"), "Minimize quick shell");
    assert.equal(await page.locator(MINIMIZE).getAttribute("title"), "Minimize quick shell (keeps shells running)");
    await page.locator(SPLIT).click();
    await expectView(page, [2, 1], 1, "split");
    const inWorkspace = () => page.waitForFunction(() => document.activeElement?.closest(".ws-cell") !== null, undefined, { timeout: 4000 });
    for (const leave of ["button", "Escape on a pane's label"]) {
      if (leave === "button") await page.locator(MINIMIZE).click();
      else { await page.locator(slotLabel(1)).focus(); await page.keyboard.press("Escape"); }
      await page.locator(DRAWER).waitFor({ state: "hidden" });
      await inWorkspace();
      for (const n of [1, 2]) assert.equal((await shellState(origin, n)).liveAttachments, 1, `${leave}: shell ${n} keeps running`);
      await page.locator(OPENER).click();
      await expectView(page, [2, 1], 1, `${leave}: both shells return`);
    }
    await expectNoResize(origin, "minimize");
    assert.equal((await readState(origin)).ephemeralScrapLog.length, 0);

    // With nothing to keep running, the button says what it does.
    await postControl(origin, { ephemeralCreateError: "unavailable", killEphemeral: true });
    await page.locator(DRAWER).waitFor({ state: "hidden" });
    await page.locator(OPENER).click();
    await page.locator(".persea-quick-shell__empty button").first().waitFor({ state: "visible" });
    await until(async () => { const label = await page.locator(MINIMIZE).getAttribute("aria-label"); return label === "Close quick shell drawer" || label; }, "label without shells");
    assert.equal(await page.locator(SPLIT).isDisabled(), true);
    assert.equal(await page.locator(SPLIT).getAttribute("title"), "Split view needs two quick shells");
    await page.locator(MINIMIZE).click();
    await page.locator(DRAWER).waitFor({ state: "hidden" });
    await inWorkspace();
    expectRefused(watched, 503);
  } finally {
    await context.close();
  }
}

async function everyDock(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 2);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [2, 1] });
  try {
    await page.locator(SPLIT).click();
    await expectView(page, [1, 2], 2, "the partner opens second and is active");
    assert.equal(await page.locator(SPLIT).getAttribute("aria-pressed"), "true");
    assert.equal(await tab(page, 1).getAttribute("aria-label").then((label) => label.endsWith("(also on screen)")), true);
    for (const [dock, axis] of Object.entries(DOCKS)) {
      await dockTo(page, dock);
      await settle(page);
      await expectView(page, [1, 2], 2, dock);
      const layout = await page.evaluate(([first, second, divider, header]) => {
        const box = (selector) => { const { left, top, right, bottom, width, height } = document.querySelector(selector).getBoundingClientRect(); return { left, top, right, bottom, width, height }; };
        const inside = (inner, outer) => inner.left >= outer.left - 0.5 && inner.right <= outer.right + 0.5 && inner.top >= outer.top - 0.5 && inner.bottom <= outer.bottom + 0.5;
        const separator = document.querySelector(divider);
        const slots = [first, second].map((selector, idx) => {
          const barSel = `.persea-quick-shell__slot-bar[data-slot="${idx}"]`;
          return {
            box: box(selector), toolbar: box(`${selector} .persea-unified-toolbar`),
            barBox: box(barSel),
            menuBox: box(`${barSel} .persea-quick-shell__slot-menu`),
            ring: getComputedStyle(document.querySelector(selector), "::after").boxShadow !== "none" || getComputedStyle(document.querySelector(selector), "::after").borderStyle === "solid",
            tabs: [...document.querySelectorAll(`${barSel} .persea-quick-shell__slot-tablist button[role="tab"]`)].map((btn) => btn.textContent.trim()),
            tools: [...document.querySelectorAll(`${selector} .persea-unified-toolbar__controls > button`)].filter((node) => node.getClientRects().length > 0).map((node) => node.getBoundingClientRect().toJSON()),
          };
        });
        return {
          axis: document.querySelector(".persea-quick-shell").dataset.split, slots, divider: box(divider), header: box(header),
          headerTabsHidden: document.querySelectorAll('.persea-quick-shell__header .persea-quick-shell__tablist button[role="tab"]').length === 0,
          orientation: separator.getAttribute("aria-orientation"), now: separator.getAttribute("aria-valuenow"),
          contained: slots.every((slot) => inside(slot.toolbar, slot.box) && inside(slot.barBox, slot.toolbar) && slot.tools.every((tool) => inside(tool, slot.toolbar) && tool.left >= slot.menuBox.right - 0.5)),
          labelled: slots.every((slot) => inside(slot.menuBox, slot.barBox) && slot.tabs.length >= 1),
        };
      }, [slotPane(0), slotPane(1), DIVIDER, HEADER]);
      const [one, two] = layout.slots;
      assert.equal(layout.axis, axis, dock);
      assert.equal(layout.headerTabsHidden, true, `${dock}: header drops duplicate tabs when split`);
      assert.equal(layout.orientation, axis === "column" ? "horizontal" : "vertical", dock);
      assert.equal(layout.now, "50", dock);
      const [start, end, size] = axis === "column" ? ["top", "bottom", "height"] : ["left", "right", "width"];
      assert.ok(Math.abs(one.box[size] - two.box[size]) <= 1, `${dock}: equal slots ${JSON.stringify(layout)}`);
      assert.ok(Math.abs(layout.divider[start] - one.box[end]) <= 0.5 && Math.abs(two.box[start] - layout.divider[end]) <= 0.5 && Math.abs(layout.divider[size] - 8) <= 0.5, `${dock}: 8px divider between the slots`);
      assert.ok(layout.contained && layout.labelled, `${dock}: each slot strip & toolbar stay in its slot ${JSON.stringify(layout)}`);
      assert.ok(Math.abs(one.barBox.height - two.barBox.height) <= 0.5 && one.barBox.height === 32, `${dock}: symmetrical 32px slot strips`);
      assert.ok(one.tools.length >= 3 && two.tools.length >= 3, `${dock}: both slots have their tools`);
      assert.ok([one, two].every((slot) => slot.toolbar.top >= layout.header.bottom - 0.5), `${dock}: no toolbar over the header`);
      assert.deepEqual([one.ring, two.ring], [false, true], `${dock}: the active slot has the ring`);
      assert.match(one.tabs[0], /^1/, dock);
      assert.match(two.tabs[0], /^2/, dock);

      // The View popover of each slot opens inside it.
      for (const slot of [0, 1]) await expectPopoverInside(page, slot, dock);
      await tab(page, 2).click();
      await expectView(page, [1, 2], 2, `${dock}: again`);
    }
    await page.locator(SPLIT).click();
    await expectView(page, [2], 2, "one shell again");
    assert.equal(await page.locator(DIVIDER).isVisible(), false);
    assert.equal((await shellState(origin, 1)).liveAttachments, 1, "the other shell stays attached");
    await expectNoResize(origin, "docks");
  } finally {
    await context.close();
  }
}

async function tabs(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 3);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [3, 2, 1] });
  try {
    await page.locator(SPLIT).click();
    await expectView(page, [1, 2], 2, "split");
    const order = () => page.locator(".persea-quick-shell__terminal-host").evaluate((host) => [...host.children].map((node) => node.id || node.classList[0]));
    const before = await order();
    await tab(page, 1).click();
    await expectView(page, [1, 2], 1, "the tab of a shown shell moves the focus there");
    // Monotonic pair split: slot 0 owns [1], slot 1 owns [2, 3]. Clicking tab 3 switches slot 1.
    await tab(page, 3).click();
    await expectView(page, [1, 3], 3, "clicking sibling tab 3 switches slot 1");
    // Focus in the other slot makes it active, a pointer over it does not.
    await page.locator(`${slotPane(0)} .xterm-screen`).hover();
    await page.mouse.wheel(0, -40);
    await expectView(page, [1, 3], 3, "scrolling the other slot");
    await page.locator(`${slotPane(0)} .xterm-screen`).click();
    await expectView(page, [1, 3], 1, "a click into the other slot");
    await page.keyboard.type("x");
    await until(async () => (await readState(origin)).attachments.find((item) => item.live && item.session === shellName(1)).inputs.length > 0, "typing reaches the active slot");

    // Arrow keys walk the tabs within slot 1's tablist ([2, 3]) without switching panes; Enter and Space select.
    await tab(page, 3).focus();
    await page.keyboard.press("ArrowLeft");
    assert.equal(await tab(page, 2).evaluate((node) => node === document.activeElement), true);
    await expectView(page, [1, 3], 1, "ArrowLeft inside slot 1");
    await page.keyboard.press("ArrowLeft");
    assert.equal(await tab(page, 3).evaluate((node) => node === document.activeElement), true);
    await expectView(page, [1, 3], 1, "ArrowLeft wraps inside slot 1");
    await page.keyboard.press("Home");
    await page.keyboard.press("Enter");
    await expectView(page, [1, 2], 2, "Enter selects tab 2 in slot 1");
    await tab(page, 2).focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Space");
    await expectView(page, [1, 3], 3, "Space selects tab 3 in slot 1");

    await arrange(page, 1, "Swap");
    await expectView(page, [3, 1], 3, "Swap changes the order only");
    assert.deepEqual(await order(), before, "no pane moves in the document");
    await arrange(page, 0, "Swap");
    await expectView(page, [1, 3], 3, "Swap back");

    // A new shell opens inside the active slot (slot 1: [2, 3, 4]) and starts at that slot's size.
    await page.locator(NEW).click();
    await expectView(page, [1, 4], 4, "New");
    await until(async () => (await readState(origin)).ephemeralCreateLog.length === 1, "launched");
    const [birth] = (await readState(origin)).ephemeralCreateLog;
    const slotHeight = (await page.locator(slotPane(1)).boundingBox()).height;
    assert.ok(birth.rows * 10 < slotHeight, `${birth.rows} rows fit a slot of ${slotHeight}px`);
    await expectNoResize(origin, "tabs");

    await page.locator(SPLIT).click();
    await expectView(page, [4], 4, "one shell");
    await tab(page, 4).focus();
    await page.keyboard.press("ArrowLeft");
    await expectView(page, [3], 3, "with one shell the arrows still select");
  } finally {
    await context.close();
  }
}

async function divider(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 2);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [2, 1] });
  try {
    await page.locator(SPLIT).click();
    await expectView(page, [1, 2], 2, "split");
    const height = async (slot) => (await page.locator(slotPane(slot)).boundingBox()).height;
    const drag = async (dx, dy) => {
      const [x, y] = await centre(page, DIVIDER);
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 });
      await page.mouse.move(x + dx, y + dy, { steps: 4 });
    };
    const start = await height(0);
    await drag(0, 100);
    assert.ok(Math.abs(await height(0) - start - 100) <= 1, "the divider follows the pointer");
    // The popover limit of a slot follows the drag, not its end.
    assert.equal(await page.locator(slotPane(0)).evaluate((pane) => {
      const height = parseFloat(getComputedStyle(pane).getPropertyValue("--qs-pane-h"));
      return Math.abs(height - pane.getBoundingClientRect().height) <= 1;
    }), true);
    assert.equal(await savedSplit(page), null, "nothing is saved during the drag");
    await page.mouse.up();
    const dragged = await savedSplit(page);
    assert.ok(dragged > 55 && Math.round(dragged) === await valueNow(page), `saved ${dragged}`);

    await page.locator(DIVIDER).focus();
    const now = await valueNow(page);
    await page.keyboard.press("ArrowUp");
    assert.ok(Math.abs(await valueNow(page) - (now - 5)) <= 1, "ArrowUp moves by 5");
    await page.keyboard.press("ArrowDown");
    assert.ok(Math.abs(await valueNow(page) - now) <= 1, "ArrowDown moves back");
    await page.keyboard.press("ArrowRight");
    assert.ok(Math.abs(await valueNow(page) - now) <= 1, "the other axis does nothing");
    for (const [key, name] of [["Home", "min"], ["End", "max"]]) {
      await page.keyboard.press(key);
      assert.equal(await page.locator(DIVIDER).getAttribute("aria-valuenow"), await page.locator(DIVIDER).getAttribute(`aria-value${name}`));
      assert.ok(Math.min(await height(0), await height(1)) >= 119.5, `${key} leaves both slots usable`);
    }
    await drag(0, 400);
    await page.mouse.up();
    assert.ok(await height(1) >= 119.5, "a drag stops at the smallest slot");
    // The View popover fits even there.
    await expectPopoverInside(page, 1, "smallest slot");

    // Saved for the next visit, which opens one shell and claims no other.
    await page.locator(DIVIDER).focus();
    await page.keyboard.press("ArrowUp");
    const kept = await savedSplit(page);
    await page.reload();
    await page.locator(`.ws-landing__open, ${OPENER}`).first().waitFor();
    if (await page.locator(".ws-landing__open").isVisible()) await page.locator(".ws-landing__open").click();
    await page.locator('.ws-cell[data-ws-state="live"]').waitFor();
    if (!await page.locator(DRAWER).isVisible()) await openQuickShell(page, OPENER);
    await until(async () => (await view(page)).shown.length === 1, "one shell after a reload");
    await page.locator(SPLIT).click();
    await until(async () => (await view(page)).shown.length === 2, "split again");
    assert.equal(await savedSplit(page), kept);
    assert.equal(await valueNow(page), Math.round(kept));

    await page.mouse.dblclick(...await centre(page, DIVIDER));
    assert.equal(await valueNow(page), 50);
    assert.equal(await savedSplit(page), null, "equal slots need no saved ratio");
    assert.ok(Math.abs(await height(0) - await height(1)) <= 1);

    // Side by side, the same divider moves left and right.
    await dockTo(page, "bottom");
    await page.locator(DIVIDER).focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(await valueNow(page), 55);
    await drag(-120, 0);
    await page.mouse.up();
    assert.ok(await valueNow(page) < 50);

    // The split can end while the divider is held. It must not follow the
    // pointer afterwards.
    await drag(40, 0);
    await postControl(origin, { killEphemeral: shellName(2) });
    await expectView(page, [1], 1, "the other shell ended");
    await page.mouse.up();
    await page.locator(NEW).click();
    await expectView(page, [2], 2, "a new second shell");
    await page.locator(SPLIT).click();
    await until(async () => (await view(page)).shown.length === 2, "split once more");
    const share = () => page.locator(slotPane(0)).evaluate((pane) => pane.getBoundingClientRect().width);
    const held = await share();
    const [x, y] = await centre(page, DIVIDER);
    await page.mouse.move(x - 3, y);
    await page.mouse.move(x + 3, y);
    assert.equal(await share(), held, "no button is down");
    await expectNoResize(origin, "divider");
  } finally {
    await context.close();
  }
}

async function scrolling(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 3);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [3, 2, 1] });
  try {
    const lines = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => `line ${from + index}`).join("\r\n");
    for (const n of [1, 2]) await postControl(origin, { session: shellName(n), writeLive: lines(1, 300) });
    await until(async () => (await reading(page, 1)).tail && (await reading(page, 1)).row > 200, "shell 1 at its tail");
    await page.locator(`${DRAWER} .persea-quick-shell__pane:not([hidden]) .persea-unified-scroll`).evaluate((node) => { node.scrollTop = node.scrollHeight * 0.4; });
    await settle(page);
    const { row } = await reading(page, 1);
    assert.ok(row > 60 && row < 200, `shell 1 is scrolled back (${row})`);
    let last = 300;
    const steady = async (label, second = true) => {
      await settle(page);
      await until(async () => { const now = await reading(page, 1); return Math.abs(now.row - row) <= 1 && !now.tail ? true : { now, row }; }, `${label}: the row being read stays`);
      if (!second) return;
      last += 1;
      await postControl(origin, { session: shellName(2), writeLive: `line ${last}` });
      await until(async () => { const now = await reading(page, 2); return now.tail ? true : now; }, `${label}: the other shell follows its output`);
    };
    await page.locator(SPLIT).click();
    await expectView(page, [1, 2], 2, "split");
    await steady("split");
    const [x, y] = await centre(page, DIVIDER);
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (const dy of [60, 130, -90, -130, 40]) { await page.mouse.move(x, y + dy, { steps: 3 }); await settle(page); }
    // Two moves in one frame: the browser lowers the scroll position for the
    // larger slot, and says so when the slot is small again.
    await page.locator(DIVIDER).evaluate((node, at) => {
      for (const clientY of [at - 120, at + 20]) {
        node.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, isPrimary: true, pointerId: 1, pointerType: "mouse", buttons: 1, clientX: node.getBoundingClientRect().left + 20, clientY }));
      }
    }, y);
    await page.mouse.up();
    await steady("drag");
    await arrange(page, 1, "Swap");
    await steady("swap");

    // Shell 3 joins shell 1's slot via center drop so shell 1 is hidden behind it.
    // A hidden scroller can lose its position, so the shell brings back the row, not the pixels.
    await expectView(page, [2, 1], 2, "swapped");
    await drop(page, tab(page, 3), 1, "center");
    await expectView(page, [2, 3], 3, "a third shell in slot 1 hides shell 1");
    await postControl(origin, { session: shellName(1), writeLive: lines(301, 340) });
    await settle(page);
    const lost = await tab(page, 1).evaluate((button) => {
      const pane = document.getElementById(button.getAttribute("aria-controls"));
      const scroller = pane.querySelector(".persea-unified-scroll");
      const hidden = pane.hidden;
      pane.style.inset = "0";
      pane.hidden = false;
      const before = scroller.scrollTop;
      scroller.scrollTop = 0;
      const after = scroller.scrollTop;
      pane.hidden = hidden;
      pane.style.inset = "";
      return { hidden, before, after };
    });
    assert.ok(lost.hidden && lost.before > 0 && lost.after === 0, `the position is lost ${JSON.stringify(lost)}`);
    await tab(page, 1).click();
    await expectView(page, [2, 1], 1, "back in its slot");
    await steady("replaced and back");
    await tab(page, 2).click();
    await expectView(page, [2, 1], 2, "the pair as before");
    await page.locator(MINIMIZE).click();
    await page.locator(DRAWER).waitFor({ state: "hidden" });
    await page.locator(OPENER).click();
    await expectView(page, [2, 1], 2, "open again");
    await steady("minimize");
    await page.locator('.ws-workspace-tab[data-ws-workspace="Beta"]').click();
    await page.locator('.ws-cell[data-ws-session="s2"][data-ws-state="live"]').waitFor();
    await page.locator('.ws-workspace-tab[data-ws-workspace="Alpha"]').click();
    await expectView(page, [2, 1], 2, "the pair returns with its workspace");
    await steady("workspace switch");
    await dockTo(page, "bottom");
    await steady("dock");
    await page.locator(SPLIT).click();
    await tab(page, 1).click();
    await expectView(page, [1], 1, "one shell");
    await steady("unsplit", false);
    await expectNoResize(origin, "scrolling");
    for (const n of [1, 2]) assert.equal((await readState(origin)).attachments.filter((item) => item.session === shellName(n)).length, 1, `shell ${n} never reattached`);
  } finally {
    await context.close();
  }
}

// Whatever ends a shell of the pair, the other one keeps the screen and a third
// one stays where it was.
async function shellsLeave(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 4);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [4, 3, 2, 1] });
  const again = async () => {
    await page.locator(SPLIT).click();
    await until(async () => (await view(page)).shown.length === 2, "split");
  };
  try {
    await again();
    await expectView(page, [1, 2], 2, "four shells");
    // Monotonic pair split: slot 0 owns [1], slot 1 owns [2, 3, 4].
    // Scrapping tab 2 inside multi-tab slot 1 falls back to sibling tab 3 (now 2) without collapsing.
    await page.locator(`${slotPane(0)} .xterm-screen`).click();
    await scrap(page, 2).click();
    await expectView(page, [1, 2], 1, "Scrap tab 2 in multi-tab slot 1 keeps split via sibling tab");
    await page.waitForFunction((selector) => document.querySelector(selector)?.contains(document.activeElement), `${DRAWER} .persea-quick-shell__pane[data-slot-active]`);
    assert.equal((await readState(origin)).ephemeralShells.length, 3);

    // Shells 1, 3, 4 are left and numbered 1, 2, 3 (slot 0: [1], slot 1: [2, 3]).
    // Scrapping sole tab 1 of slot 0 collapses the split cleanly to single view.
    await scrap(page, 1).click();
    await expectView(page, [1], 1, "Scrap sole tab of slot 0 collapses split");

    await again();
    await expectView(page, [1, 2], 2, "two shells");
    await page.locator(KEEP).click();
    await page.locator('.persea-quick-shell__keep [name="destination"]').selectOption({ label: "Permanent session only" });
    await page.locator('.persea-quick-shell__keep [name="session_name"]').fill("kept");
    await page.keyboard.press("Enter");
    await expectView(page, [1], 1, "Keep the sole tab of active slot collapses split");
    assert.ok((await readState(origin)).sessions.some((session) => session.name === "kept"));
    await expectNoResize(origin, "leaving");
  } finally {
    await context.close();
  }

  // Ended by its own process, and removed from another tab while paused here.
  await seed(fixture, 3);
  const second = await openDrawer(browser, watched, origin, { attach: [2, 1] });
  try {
    await second.page.locator(SPLIT).click();
    await expectView(second.page, [1, 2], 2, "split");
    const composer = `${slotPane(0)} .attachment-page__composer-textarea`;
    await second.page.locator(`${slotPane(0)} .persea-unified-composer-toggle`).click();
    await second.page.locator(composer).fill("half a tho");
    await expectView(second.page, [1, 2], 1, "writing in the first slot");
    // Slot 1 holds [2, 3]: shell 2 exiting falls back to sibling 3 (now 2) without interrupting Composer in slot 0.
    await postControl(origin, { killEphemeral: shellName(2) });
    await expectView(second.page, [1, 2], 1, "sibling 3 takes slot 1 when shell 2 exits");
    await second.page.keyboard.type("ught");
    assert.equal(await second.page.locator(`${DRAWER} .persea-quick-shell__pane[data-slot-active] .attachment-page__composer-textarea`).inputValue(), "half a thought", "writing goes on");

    // Removing the last tab (shell 3) of slot 1 from another tab collapses back to single view.
    await postControl(origin, { killEphemeral: shellName(3) });
    await second.page.evaluate(() => new BroadcastChannel("persea-quick-shell-sync-v1").postMessage({ type: "changed", senderId: "another-tab" }));
    await expectView(second.page, [1], 1, "removed from another tab");
    assert.equal(await second.page.locator(SPLIT).isDisabled(), true);
  } finally {
    await second.context.close();
  }

  // A launch that fails gives the slot back to the shell it replaced.
  await seed(fixture, 3);
  const third = await openDrawer(browser, watched, origin, { attach: [3, 2, 1] });
  try {
    await third.page.locator(SPLIT).click();
    await expectView(third.page, [1, 2], 2, "split");
    await postControl(origin, { ephemeralCreateError: "unavailable", holdEphemeralCreate: true });
    await third.page.locator(NEW).click();
    await expectView(third.page, [1, 4], 4, "starting");
    await postControl(origin, { releaseEphemeralCreate: true });
    await expectView(third.page, [1, 2], 2, "the launch failed");
    // The same while the operator moves to the other slot during the launch.
    await postControl(origin, { ephemeralCreateError: "unavailable", holdEphemeralCreate: true });
    await third.page.locator(NEW).click();
    await expectView(third.page, [1, 4], 4, "starting again");
    await tab(third.page, 1).click();
    await postControl(origin, { releaseEphemeralCreate: true });
    await until(async () => (await third.page.locator(TABS).count()) === 3, "failed again");
    await expectView(third.page, [1, 2], 1, "the launch failed behind the operator");
    expectRefused(watched, 503);
    await postControl(origin, { ephemeralCreateError: "", holdEphemeralCreate: true });
    await tab(third.page, 2).click();
    await third.page.locator(NEW).click();
    await expectView(third.page, [1, 4], 4, "starting well");
    await tab(third.page, 1).click();
    await postControl(origin, { releaseEphemeralCreate: true });
    await until(async () => (await readState(origin)).ephemeralShells.length === 4, "launched");
    await until(async () => (await readState(origin)).ephemeralShells.every((shell) => shell.liveAttachments === 1), "attached");
    await expectView(third.page, [1, 4], 1, "a finished launch leaves the operator where they are");
    await expectNoResize(origin, "launches");
  } finally {
    await third.context.close();
  }

  // The operator opens a third shell while a launch is on its way.
  await seed(fixture, 3);
  const fourth = await openDrawer(browser, watched, origin, { attach: [3, 2, 1] });
  try {
    const { page: busy } = fourth;
    const launch = async (ephemeralCreateError) => {
      await postControl(origin, { ephemeralCreateError, holdEphemeralCreate: true });
      await busy.locator(NEW).click();
      await expectView(busy, [1, 4], 4, "starting");
    };
    await busy.locator(SPLIT).click();
    await expectView(busy, [1, 2], 2, "split");

    // Monotonic pair split: slot 0 owns [1], slot 1 owns [2, 3].
    // Launching shell 4 adds it to active slot 1 ([2, 3, 4]). Switching to slot 0 while it fails restores slot 1 to 2.
    await launch("unavailable");
    await tab(busy, 1).click();
    await expectView(busy, [1, 4], 1, "switched to slot 0 while slot 1 launches");
    await postControl(origin, { releaseEphemeralCreate: true });
    await until(async () => (await busy.locator(TABS).count()) === 3, "failed");
    await expectView(busy, [1, 2], 1, "only the launch's slot goes back");
    // Switching to sibling tab 3 in slot 1 while launch 4 is in flight keeps 3 visible when launch 4 fails.
    await tab(busy, 2).click();
    await launch("unavailable");
    await tab(busy, 3).click();
    await expectView(busy, [1, 3], 3, "switched to sibling tab 3 in launch's slot");
    await postControl(origin, { releaseEphemeralCreate: true });
    await until(async () => (await busy.locator(TABS).count()) === 3, "failed again");
    await expectView(busy, [1, 3], 3, "a failed launch changes nothing on screen");
    expectRefused(watched, 503);

    // The same with a launch that works. The new shell waits in slot 1's tab strip.
    await tab(busy, 2).click();
    await expectView(busy, [1, 2], 2, "the first pair again");
    await launch("");
    await tab(busy, 3).click();
    await busy.locator(`${slotPane(1)} .xterm-screen`).click();
    await postControl(origin, { releaseEphemeralCreate: true });
    await until(async () => (await readState(origin)).ephemeralShells.length === 4, "launched");
    await until(async () => (await readState(origin)).ephemeralShells.every((shell) => shell.liveAttachments === 1), "attached");
    await settle(busy);
    await expectView(busy, [1, 3], 3, "a finished launch replaces nothing");
    assert.equal(await busy.evaluate((selector) => document.querySelector(selector).contains(document.activeElement), slotPane(1)), true, "and takes no focus");
    await tab(busy, 4).click();
    await expectView(busy, [1, 4], 4, "the new shell opens from its tab");
    await expectNoResize(origin, "launches behind a third shell");
  } finally {
    await fourth.context.close();
  }

  // Dashboard Fork creating a new quick shell must not override a newer shell selection.
  await seed(fixture, 3);
  const forkCase = await openDrawer(browser, watched, origin, { attach: [3, 2, 1] });
  try {
    const { page: forkPage } = forkCase;
    // Mark all 3 shells busy with non-empty Composer drafts so Fork creates shell #4.
    for (const n of [1, 2, 3]) {
      await tab(forkPage, n).click();
      await forkPage.locator(`${DRAWER} .persea-quick-shell__pane:not([hidden])`).getByRole("button", { name: "Open composer" }).first().click();
      await forkPage.locator(`${DRAWER} .persea-quick-shell__pane:not([hidden]) .attachment-page__composer-textarea`).fill(`draft ${n}`);
    }
    await tab(forkPage, 1).click();
    await forkPage.locator(SPLIT).click();
    await expectView(forkPage, [1, 2], 2, "split before fork");
    await postControl(origin, { holdEphemeralCreate: true });
    await forkPage.locator(".ws-workspace-agents").click();
    await forkPage.locator(".persea-agents-menu .persea-agents-menu__all-link").first().click();
    await forkPage.locator(".ws-dashboard-overlay #dashboard-agents:not([hidden])").waitFor({ state: "visible" });
    const card = forkPage.locator(".ws-dashboard-overlay #dashboard-agents .agent-card").first();
    await card.locator(".agent-card__disclosure").click();
    const forkBtn = card.locator("button.agent-card__fork-btn");
    await forkBtn.waitFor({ state: "visible" });
    await forkBtn.click();
    await expectView(forkPage, [1, 4], 4, "fork starting in slot 2");
    await tab(forkPage, 3).click();
    await forkPage.locator(`${slotPane(1)} .xterm-screen`).click();
    await postControl(origin, { releaseEphemeralCreate: true });
    await until(async () => (await readState(origin)).ephemeralShells.length === 4, "fork created");
    await until(async () => (await readState(origin)).ephemeralShells.every((shell) => shell.liveAttachments === 1), "fork attached");
    await settle(forkPage);
    await expectView(forkPage, [1, 3], 3, "fork completion does not override newer shell selection");
    assert.equal(await forkPage.evaluate((selector) => document.querySelector(selector).contains(document.activeElement), slotPane(1)), true, "fork does not steal focus from shell 3");
    await tab(forkPage, 4).click();
    await expectView(forkPage, [1, 4], 4, "fork shell opens from its tab");
    await forkPage.waitForFunction((selector) => {
      const ta = document.querySelector(`${selector} .attachment-page__composer-textarea`);
      return ta && /--fork-session/.test(ta.value);
    }, slotPane(1));
    await expectNoResize(origin, "fork behind newer shell");
  } finally {
    await forkCase.context.close();
  }

  // One of the pair ends while another workspace is on screen.
  await seed(fixture, 3);
  const fifth = await openDrawer(browser, watched, origin, { attach: [1, 3, 2] });
  try {
    await fifth.page.locator(SPLIT).click();
    await expectView(fifth.page, [2, 3], 3, "split");
    await fifth.page.locator('.ws-workspace-tab[data-ws-workspace="Beta"]').click();
    await fifth.page.locator('.ws-cell[data-ws-session="s2"][data-ws-state="live"]').waitFor();
    await postControl(origin, { killEphemeral: shellName(3) });
    const discoveries = async () => (await readState(origin)).counters.ephemeralDiscoveries;
    const known = await discoveries();
    await fifth.page.evaluate(() => new BroadcastChannel("persea-quick-shell-sync-v1").postMessage({ type: "changed", senderId: "another-tab" }));
    await until(async () => await discoveries() > known, "the page learns about it");
    await settle(fifth.page);
    await fifth.page.locator('.ws-workspace-tab[data-ws-workspace="Alpha"]').click();
    await expectView(fifth.page, [2], 2, "the other half of the pair returns");
    assert.equal(await fifth.page.locator(TABS).count(), 2);
  } finally {
    await fifth.context.close();
  }
}

// The lowest drawer has less room than the View popover would like.
async function shortDrawer(browser, fixture, watched) {
  const { origin } = fixture;
  for (const [label, options] of [["mouse", DESKTOP], ["touch", TABLET]]) {
    await seed(fixture, 2);
    const { context, page } = await openDrawer(browser, watched, origin, { attach: [2, 1], prefs: { dock: "bottom", bottomPct: 25 }, context: options });
    try {
      assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), label === "touch");
      const height = async () => Math.round((await page.locator(DRAWER).boundingBox()).height);
      const small = async (least) => {
        const targets = await touchTargets(page);
        assert.ok(targets.some((target) => target.name === "new-menu"));
        return targets.filter((target) => target.width < 40 || target.height < least);
      };
      if (label === "touch") assert.deepEqual(await small(40), [], "touch targets of a wide drawer");
      await page.setViewportSize({ width: options.viewport.width, height: 700 });
      await settle(page);
      assert.equal(await height(), 180, label);
      // A low drawer keeps its rows for the terminal, but its buttons stay wide.
      if (label === "touch") assert.deepEqual(await small(28), [], "touch targets of a low drawer");
      await page.locator(SPLIT).click();
      await expectView(page, [1, 2], 2, `${label}: split`);
      assert.equal(await height(), 180, label);
      for (const slot of [0, 1]) await expectPopoverInside(page, slot, `${label}, 180px`);
      await expectNoResize(origin, `${label}: short drawer`);
    } finally {
      await context.close();
    }
  }
}

async function tooSmall(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 2);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [2, 1] });
  try {
    await page.locator(SPLIT).click();
    await expectView(page, [1, 2], 2, "split");
    const chrome = 900 - (await page.locator(".persea-quick-shell__terminal-host").boundingBox()).height;
    const room = async (height) => { await page.setViewportSize({ width: 1280, height: Math.round(chrome + height) }); await settle(page); };
    const need = 2 * 120 + 8;
    const axis = () => page.locator(DRAWER).getAttribute("data-split");
    // Wide enough for the pair side by side: a drawer that gets too low turns it.
    await room(need + 6);
    await expectView(page, [1, 2], 2, "just enough");
    assert.equal(await axis(), "column");
    await room(need - 6);
    await expectView(page, [1, 2], 2, "too low: side by side");
    assert.equal(await axis(), "row");
    await room(need + 10);
    assert.equal(await axis(), "row", "a few pixels more do not turn it back");
    await room(need + 30);
    assert.equal(await axis(), "column", "enough again");
    // Too low and too narrow: the active shell alone.
    const width = async (px) => { const { height } = page.viewportSize(); await page.setViewportSize({ width: px, height }); await settle(page); };
    await width(840);
    await expectView(page, [1, 2], 2, "narrow, but high enough");
    await page.setViewportSize({ width: 840, height: Math.round(chrome + need - 6) });
    await expectView(page, [2], 2, "no room for two: the active shell stays");
    assert.equal(await page.locator(SPLIT).isDisabled(), true);
    assert.equal(await page.locator(SPLIT).getAttribute("title"), "Not enough room for two quick shells \u2014 make the drawer taller");
    assert.equal(await page.locator(DIVIDER).count(), 0);
    await page.setViewportSize({ width: 840, height: Math.round(chrome + need + 10) });
    await settle(page);
    await expectView(page, [2], 2, "a few pixels more do not bring it back");
    await page.setViewportSize({ width: 840, height: Math.round(chrome + need + 30) });
    await expectView(page, [1, 2], 2, "enough again");
    await page.setViewportSize({ width: 500, height: 700 });
    await dockTo(page, "bottom");
    await expectView(page, [1, 2], 2, "too narrow for side by side: stacked");
    assert.equal(await axis(), "column");
    await page.setViewportSize({ width: 500, height: 460 });
    await expectView(page, [2], 2, "neither");
    assert.equal(await page.locator(SPLIT).getAttribute("title"), "Not enough room for two quick shells \u2014 make the drawer wider");
    await page.setViewportSize(DESKTOP.viewport);
    await expectView(page, [1, 2], 2, "wide again");
    assert.equal(await axis(), "row");
    for (const n of [1, 2]) assert.equal((await shellState(origin, n)).liveAttachments, 1);
    await expectNoResize(origin, "small windows");
  } finally {
    await context.close();
  }
}

async function pausedPartner(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 3);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [1] });
  try {
    const claims = async (n) => (await readState(origin)).attachments.filter((item) => item.session === shellName(n)).length;
    await page.locator(SPLIT).click();
    await expectView(page, [1, 2], 2, "a paused partner");
    await page.locator(ATTACH).waitFor({ state: "visible" });
    await page.waitForTimeout(500);
    // Neither does going away and coming back claim it.
    await arrange(page, 1, "Swap");
    await page.locator(MINIMIZE).click();
    await page.locator(OPENER).click();
    await expectView(page, [2, 1], 2, "open again");
    await page.locator('.ws-workspace-tab[data-ws-workspace="Beta"]').click();
    await page.locator('.ws-cell[data-ws-session="s2"][data-ws-state="live"]').waitFor();
    await page.locator('.ws-workspace-tab[data-ws-workspace="Alpha"]').click();
    await expectView(page, [2, 1], 2, "workspace switch");
    await page.waitForTimeout(500);
    assert.equal(await claims(2), 0, "a shown but paused shell is not taken over");
    await page.locator(ATTACH).click();
    await expectLive(page, origin, 2);
    await expectView(page, [2, 1], 2, "attached in place");
    await page.locator(SPLIT).click();
    await tab(page, 3).click();
    await expectLive(page, origin, 3);
    await tab(page, 1).click();
    await postControl(origin, { quickShells: [] });
    await page.locator(SPLIT).click();
    await expectView(page, [1, 2], 2, "the next attached tab is the partner");
  } finally {
    await context.close();
  }

  // Alone on screen, a paused shell is not taken over either: with no room for
  // two, after unsplitting, or on the next visit.
  for (const alone of ["too low", "unsplit"]) {
    await seed(fixture, 2);
    const { context: own, page: single } = await openDrawer(browser, watched, origin, { attach: [1] });
    try {
      const claims = async () => (await readState(origin)).attachments.filter((item) => item.session === shellName(2)).length;
      const paused = async (label) => {
        await expectView(single, [2], 2, `${alone}: ${label}`);
        await single.locator(ATTACH).waitFor({ state: "visible" });
        await single.waitForTimeout(400);
        assert.equal(await claims(), 0, `${alone}: ${label} does not take the paused shell over`);
      };
      const visitAgain = async () => {
        await single.reload();
        await single.locator(`.ws-landing__open, ${OPENER}`).first().waitFor();
        if (await single.locator(".ws-landing__open").isVisible()) await single.locator(".ws-landing__open").click();
        await single.locator('.ws-cell[data-ws-state="live"]').waitFor();
        if (!await single.locator(DRAWER).isVisible()) await openQuickShell(single, OPENER);
      };
      await single.locator(SPLIT).click();
      await expectView(single, [1, 2], 2, "a paused partner");
      if (alone === "unsplit") await single.locator(SPLIT).click();
      await single.locator(MINIMIZE).click();
      await single.locator(DRAWER).waitFor({ state: "hidden" });
      if (alone === "too low") await single.setViewportSize({ width: 840, height: 280 });
      await single.locator(OPENER).click();
      await paused("open again");
      await single.locator('.ws-workspace-tab[data-ws-workspace="Beta"]').click();
      await single.locator('.ws-cell[data-ws-session="s2"][data-ws-state="live"]').waitFor();
      await single.locator('.ws-workspace-tab[data-ws-workspace="Alpha"]').click();
      await paused("workspace switch");

      // The next visit attaches the shell that was attached, as before the split.
      await visitAgain();
      await expectLive(single, origin, 1);
      assert.equal(await claims(), 0, `${alone}: a reload does not take the paused shell over`);

      // Attach is the way in, and it lasts.
      await single.setViewportSize(DESKTOP.viewport);
      await single.locator(SPLIT).click();
      await expectView(single, [1, 2], 2, "split again");
      await single.locator(ATTACH).click();
      await expectLive(single, origin, 2);
      await single.locator(SPLIT).click();
      await single.locator(MINIMIZE).click();
      await single.locator(OPENER).click();
      await expectView(single, [2], 2, "attached for good");
      await expectLive(single, origin, 2);
      assert.equal(await claims(), 1);
      await visitAgain();
      await expectLive(single, origin, 2);
    } finally {
      await own.close();
    }
  }

  // Nor when it is all that is left of the shells on the next opening.
  await seed(fixture, 3);
  const left = await openDrawer(browser, watched, origin, { attach: [1] });
  try {
    await left.page.locator(SPLIT).click();
    await expectView(left.page, [1, 2], 2, "a paused partner");
    await left.page.locator(SPLIT).click();
    await postControl(origin, { ephemeralListFault: true });
    await tab(left.page, 3).click();
    await left.page.locator(`${DRAWER} .persea-quick-shell__pane:not([hidden]) button`, { hasText: "Retry" }).waitFor();
    await left.page.locator(MINIMIZE).click();
    for (const n of [1, 3]) await postControl(origin, { killEphemeral: shellName(n), ephemeralListFault: false });
    await left.page.locator(OPENER).click();
    await until(async () => (await left.page.locator(TABS).count()) === 1, "one shell left");
    await left.page.locator(ATTACH).waitFor({ state: "visible" });
    await left.page.waitForTimeout(400);
    assert.equal((await shellState(origin, 2)).liveAttachments, 0, "the last shell waits for Attach");
  } finally {
    await left.context.close();
  }

  // Nor after parked-workspace eviction destroys the dormant entry between visits.
  await seed(fixture, 2);
  const evicted = await openPage(browser, DESKTOP, watched);
  try {
    const { page: evPage } = evicted;
    await evPage.addInitScript(([key, value]) => {
      if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
      const realSetTimeout = window.setTimeout.bind(window);
      window.setTimeout = (fn, delay, ...args) => realSetTimeout(fn, typeof delay === "number" && delay >= 60000 ? 25 : delay, ...args);
    }, [PREFS, JSON.stringify({ dock: "right", bottomPct: 60, rightPct: 60 })]);
    await openWorkspace(evPage, origin, 1);
    await openQuickShell(evPage, OPENER);
    await expectLive(evPage, origin, 1);
    await evPage.locator(SPLIT).click();
    await expectView(evPage, [1, 2], 2, "eviction: paused partner");
    await evPage.locator(MINIMIZE).click();
    await evPage.locator(DRAWER).waitFor({ state: "hidden" });
    await evPage.locator('.ws-workspace-tab[data-ws-workspace="Beta"]').click();
    await evPage.locator('.ws-cell[data-ws-session="s2"][data-ws-state="live"]').waitFor();
    await until(async () => (await shellState(origin, 1)).liveAttachments === 0, "parked scope evicted");
    await evPage.locator('.ws-workspace-tab[data-ws-workspace="Alpha"]').click();
    await evPage.locator('.ws-cell[data-ws-session="s1"][data-ws-state="live"]').waitFor();
    await evPage.locator(OPENER).click();
    await evPage.locator(ATTACH).first().waitFor({ state: "visible" });
    await evPage.waitForTimeout(400);
    assert.equal((await readState(origin)).attachments.filter((item) => item.session === shellName(2)).length, 0, "evicted paused shell is never auto-claimed");
  } finally {
    await evicted.context.close();
  }

  // An attached tab goes before a nearer paused one.
  await seed(fixture, 3);
  const other = await openDrawer(browser, watched, origin, { attach: [3, 1] });
  try {
    await other.page.locator(SPLIT).click();
    await expectView(other.page, [1, 3], 3, "the attached tab is the partner");
    assert.equal((await shellState(origin, 2)).liveAttachments, 0);
  } finally {
    await other.context.close();
  }
}

async function phone(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 2);
  const { context, page } = await openPage(browser, PHONE, watched);
  try {
    await openStandalone(page, origin);
    // The two shells belong to a workspace; this page starts its own.
    await page.locator("button.persea-unified-quick-actions").click();
    await page.locator(".persea-unified-sheet__quick-shell").click();
    await page.locator(`${DRAWER} .xterm-rows`).first().waitFor();
    await page.locator(NEW).click();
    await until(async () => (await page.locator(TABS).count()) === 2, "two shells");
    await until(async () => (await readState(origin)).ephemeralShells.filter((shell) => shell.liveAttachments === 1).length >= 2, "second shell attached");
    assert.equal(await page.locator(SPLIT).isVisible(), false, "a phone has no room for two");
    const targets = await touchTargets(page);
    assert.ok(targets.some((target) => target.name === "minimize"));
    for (const target of targets) assert.ok(target.height >= 44 && target.width >= 40, `touch target ${JSON.stringify(target)}`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  } finally {
    await context.close();
  }
}

runCases("quick-shell split", {
  "scrolling": scrolling,
  "shells leave": shellsLeave,
  "every dock": everyDock,
  "tabs": tabs,
  "divider": divider,
  "contrast": contrast,
  "focus rings": focusRings,
  "minimize": minimize,
  "paused partner": pausedPartner,
  "short drawer": shortDrawer,
  "too small": tooSmall,
  "chrome matches the workspace": chromeMatchesWorkspace,
  "toolbar matches the workspace": toolbarMatchesWorkspace,
  "toolbar keeps its places": toolbarKeepsItsPlaces,
  "tablet targets": tabletTargets,
  "low composer": lowComposer,
  "folded tabs": foldedTabs,
  "dawn without a pane": dawnWithoutPane,
  "phone": phone,
}).catch((error) => {
  console.error(error);
  process.exit(1);
});
