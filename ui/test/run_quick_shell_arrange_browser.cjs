"use strict";
// Arranging up to four quick shells: dragging tabs and labels, the label's menu
// and keys, dividers, and one shell alone. A pane never moves in the document,
// and nothing here resizes tmux or attaches a paused shell.

const assert = require("node:assert/strict");
const { openPage, openQuickShell, openWorkspace, postControl, readState, agent } = require("./workspace_browser_helpers.cjs");
const {
  ATTACH, DIVIDER, DRAWER, DROP, FULL, KEEP, MINIMIZE, NEW, OPENER, PANE_MENU, PREFS, SPLIT, TABLET, TABS, THEMES, WIDE,
  arrange, attachments, dockTo, dragOver, drop, expectLayout, expectLive, expectNoDrop, expectNoResize, expectPopoverInside, expectRefused, expectSamePanes,
  freeBar, ghost, installColours, labelOf, layout, middle, openDrawer, paneOf, reading, refused, runCases, scrap, seed, settle, shellName, shellState,
  slotBar, slotLabel, slotPane, slotTabs, tab, until, watchPanes,
} = require("./quick_shell_browser_helpers.cjs");

async function dragging(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 5);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [5, 4, 3, 2, 1], prefs: FULL, context: WIDE });
  try {
    await watchPanes(page);
    // From one pane to four, with a column in a row.
    await drop(page, tab(page, 2), 1, "right");
    await expectLayout(page, "row(1 2*)", "a tab to the right of the only pane");
    await drop(page, tab(page, 3), 2, "bottom");
    await expectLayout(page, "row(1 column(2 3*))", "three");
    await drop(page, tab(page, 4), 1, "top");
    await expectLayout(page, "row(column(4* 1) column(2 3))", "four");
    assert.equal(await page.locator(DIVIDER).count(), 3, "a divider for every seam");

    // No fifth slot: every edge says so, and the center joins that slot's tabs.
    for (const edge of ["left", "right", "top", "bottom"]) await expectNoDrop(page, tab(page, 5), 3, edge, "Four panes is the most");
    await dragOver(page, tab(page, 5), 3, "bottom");
    assert.equal(await page.locator(DROP).getAttribute("data-legal"), "center", "only the center takes a fifth shell");
    await page.mouse.up();
    await drop(page, tab(page, 5), 3, "center");
    await expectLayout(page, "row(column(4 1) column(2 5*))", "the fifth shell joins slot 3 as active tab");
    assert.equal((await shellState(origin, 3)).liveAttachments, 1, "sibling tab 3 keeps running in that slot");

    // Panes by their slot menu handles: edges move the whole slot, center combines slots, Swap lives in menu.
    await drop(page, await labelOf(page, 4), 5, "right");
    await expectLayout(page, "row(1 column(2 row(5* 4)))", "a pane beside a nested one");
    await arrange(page, 0, "Swap with 2 · project");
    await expectLayout(page, "row(2 column(1 row(5* 4)))", "Swap via slot menu");
    await drop(page, await labelOf(page, 5), 2, "bottom");
    await expectLayout(page, "row(column(2 5*) column(1 4))", "a grid again");
    // The sole tab of a 1-tab slot moves the slot too.
    await drop(page, tab(page, 1), 4, "bottom");
    await expectLayout(page, "row(column(2 5*) column(4 1))", "dragging the tab of a 1-tab slot");
    // Dragging a whole slot onto center of another combines both slots' tabs into one slot.
    await drop(page, await labelOf(page, 1), 4, "center");
    await expectLayout(page, "row(column(2 5*) 4)", "combining whole slot into neighbour");
    // Splitting tab 1 back out of slot [1, 4] restores the 4-slot grid!
    await drop(page, tab(page, 1), 4, "bottom");
    await expectLayout(page, "row(column(2 5) column(4 1*))", "splitting tab out of multi-tab slot");
    await tab(page, 5).click();
    await expectLayout(page, "row(column(2 5*) column(4 1))", "back to grid");

    // A short press stays a click, a release elsewhere does nothing, and so does
    // a release on the pane itself.
    const [x, y] = await middle(tab(page, 2));
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 3, y + 2);
    await page.mouse.up();
    await expectLayout(page, "row(column(2* 5) column(4 1))", "a click on a tab selects");
    await dragOver(page, await labelOf(page, 4), 4, "center");
    assert.equal(await page.locator(DROP).isVisible(), false, "no zone on the pane itself");
    await page.mouse.up();
    assert.equal(await page.locator(PANE_MENU).count(), 0, "a drag that ends on its label is no click");
    await page.mouse.move(...await middle(await labelOf(page, 4)));
    await page.mouse.down();
    await page.mouse.move(20, 600, { steps: 5 });
    await page.mouse.up();
    await expectLayout(page, "row(column(2* 5) column(4 1))", "released outside");

    await page.locator(MINIMIZE).click();
    await page.locator(DRAWER).waitFor({ state: "hidden" });
    await page.locator(OPENER).click();
    await expectLayout(page, "row(column(2* 5) column(4 1))", "minimized and back");
    await dockTo(page, "bottom");
    await expectLayout(page, "row(column(2* 5) column(4 1))", "an arranged layout keeps its form at another edge");
    await dockTo(page, "right");
    await expectSamePanes(page, "arranging");
    for (const n of [1, 2, 3, 4, 5]) assert.equal(await attachments(origin, n), 1, `shell ${n} never reattached`);
    await expectNoResize(origin, "arranging");
  } finally {
    await context.close();
  }
}

const EDGES = { left: "row(1* 2)", right: "row(2 1*)", top: "column(1* 2)", bottom: "column(2 1*)" };

// The tab of the only shell on screen splits the drawer as well. The shell goes
// to the edge, and what Split would show gets the rest.
async function activeTab(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 4);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [2, 1], prefs: FULL, context: WIDE });
  try {
    await watchPanes(page);
    for (const [edge, expected] of Object.entries(EDGES)) {
      await dragOver(page, tab(page, 1), 1, edge);
      assert.deepEqual([await refused(page), await ghost(page)], [false, ["1 \u00b7 project", `${{ left: "Left of", right: "Right of", top: "Above", bottom: "Below" }[edge]} 2`]], `what ${edge} does`);
      await page.mouse.up();
      await expectLayout(page, expected, `the only shell to the ${edge}`);
      assert.equal(await (await paneOf(page, 1)).evaluate((node) => node.contains(document.activeElement)), true, "the keys stay with it");
      await arrange(page, expected.indexOf("1") > expected.indexOf("2") ? 0 : 1, "Merge into single view");
      await expectLayout(page, "1*", "alone again");
    }
    await expectNoDrop(page, tab(page, 1), 1, "center", "Drop at an edge to split");

    // Shown alone, it goes beside the rest of its arrangement, which comes back as it was.
    await drop(page, tab(page, 1), 1, "left");
    await drop(page, tab(page, 3), 2, "bottom");
    await expectLayout(page, "row(1 column(2 3*))", "three, one of them paused");
    await arrange(page, 0, "Only this shell");
    await expectLayout(page, "1*", "one of them");
    await dragOver(page, tab(page, 1), 1, "right");
    assert.equal((await ghost(page))[1], "Right of the others");
    await page.mouse.up();
    await expectLayout(page, "row(column(2 3) 1*)", "the others are back, on the other side");
    await arrange(page, 2, "Only this shell");
    await drop(page, tab(page, 1), 1, "top");
    await expectLayout(page, "column(1* 2 3)", "or below");
    for (const n of [1, 2]) assert.equal(await attachments(origin, n), 1, `shell ${n} never reattached`);
    assert.equal(await attachments(origin, 3), 0, "the paused one stays paused");
    await expectSamePanes(page, "splitting by the active tab");
    await expectNoResize(origin, "the active tab");
  } finally {
    await context.close();
  }

  // A paused partner shows its Attach button, and nothing takes its session over.
  await seed(fixture, 2);
  const paused = await openDrawer(browser, watched, origin, { attach: [1], prefs: FULL, context: WIDE });
  try {
    await drop(paused.page, tab(paused.page, 1), 1, "left");
    await expectLayout(paused.page, "row(1* 2)", "beside a paused shell");
    assert.equal(await paused.page.locator(ATTACH).isVisible(), true, "it offers Attach");
    await paused.page.waitForTimeout(300);
    assert.deepEqual([await attachments(origin, 2), (await shellState(origin, 2)).liveAttachments], [0, 0], "and stays paused");
    await paused.page.keyboard.type("k");
    await until(async () => (await readState(origin)).attachments.some((item) => item.session === shellName(1) && item.inputs.length > 0), "the active shell has the keys");
    await paused.page.locator(ATTACH).click();
    await expectLive(paused.page, origin, 2);
    await expectLayout(paused.page, "row(1 2*)", "attached where it is");
  } finally {
    await paused.context.close();
  }

  // Without another shell there is nothing to split.
  await seed(fixture, 1);
  const only = await openDrawer(browser, watched, origin, { attach: [1], prefs: FULL, context: WIDE });
  try {
    for (const zone of ["left", "bottom", "center"]) await expectNoDrop(only.page, tab(only.page, 1), 1, zone, "Open another shell to split");
    assert.equal(await only.page.locator("[data-drop-ok]").count(), 0);
  } finally {
    await only.context.close();
  }
}

// A release does what the preview said or nothing: not something else because a
// shell ended or the window changed its size in the meantime.
async function outdatedDrag(browser, fixture, watched) {
  const { origin } = fixture;
  const idle = (page) => page.evaluate(() => document.querySelectorAll("[data-pane-drag], [data-drag-source], [data-drop-ok], [data-park]").length === 0
    && document.querySelector(".persea-quick-shell__drop").hidden && document.querySelector(".persea-quick-shell__ghost").hidden);
  await seed(fixture, 4);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [3, 1], prefs: FULL, context: WIDE });
  try {
    // The shell that would show beside the active one ends.
    await dragOver(page, tab(page, 1), 1, "left");
    assert.deepEqual(await ghost(page), ["1 \u00b7 project", "Left of 3"], "beside the attached one");
    await postControl(origin, { killEphemeral: shellName(3) });
    await until(async () => (await page.locator(TABS).count()) === 3, "shell 3 ended");
    assert.equal(await idle(page), true, "the drag ends with it");
    await page.mouse.up();
    await settle(page);
    await expectLayout(page, "1*", "no other shell takes its part");
    assert.equal(await page.locator(ATTACH).count(), 0);
    // The next drag says who it is now.
    await dragOver(page, tab(page, 1), 1, "left");
    assert.equal((await ghost(page))[1], "Left of 2");
    await page.mouse.up();
    await expectLayout(page, "row(1* 2)", "the next one");
    assert.equal(await attachments(origin, 2), 0, "a paused shell is never claimed");
  } finally {
    await context.close();
  }

  // One of the others ends that the dragged shell would return to.
  await seed(fixture, 3);
  const others = await openDrawer(browser, watched, origin, { attach: [3, 2, 1], prefs: FULL, context: WIDE });
  try {
    await drop(others.page, tab(others.page, 2), 1, "right");
    await drop(others.page, tab(others.page, 3), 2, "bottom");
    await arrange(others.page, 0, "Only this shell");
    await expectLayout(others.page, "1*", "alone");
    await dragOver(others.page, tab(others.page, 1), 1, "top");
    assert.equal((await ghost(others.page))[1], "Above the others");
    await postControl(origin, { killEphemeral: shellName(3) });
    await until(async () => (await others.page.locator(TABS).count()) === 2, "shell 3 ended");
    assert.equal(await idle(others.page), true, "the others are not the same any more");
    await others.page.mouse.up();
    await expectLayout(others.page, "1*", "nothing dropped");
  } finally {
    await others.context.close();
  }

  // The window gets smaller, and the pill would be outside of it. It gets larger,
  // and the pointer is over another zone.
  for (const [width, label] of [[980, "smaller"], [1720, "larger"]]) {
    await seed(fixture, 2);
    const resized = await openDrawer(browser, watched, origin, { attach: [2, 1], prefs: { dock: "bottom" }, context: { viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" } });
    try {
      await dragOver(resized.page, tab(resized.page, 2), 1, "right");
      assert.equal((await ghost(resized.page))[1], "Right of 1");
      await resized.page.setViewportSize({ width, height: 900 });
      await until(() => idle(resized.page), `${label}: the drag ends`);
      await resized.page.mouse.up();
      await settle(resized.page);
      await expectLayout(resized.page, "1*", `${label}: nothing dropped`);
      await tab(resized.page, 2).click();
      await expectLayout(resized.page, "2*", `${label}: the next click counts`);
      await drop(resized.page, tab(resized.page, 1), 2, "right");
      await expectLayout(resized.page, "row(2 1*)", `${label}: and so does the next drag`);
    } finally {
      await resized.context.close();
    }
  }
  await expectNoResize(origin, "drags that ended early");
}

// A drawer of the size it opens with takes a second shell at every edge.
async function defaultDocks(browser, fixture, watched) {
  const { origin } = fixture;
  for (const [dock, viewport] of [["right", { width: 1024, height: 768 }], ["left", { width: 1024, height: 768 }], ["bottom", { width: 1280, height: 680 }], ["top", { width: 1280, height: 680 }]]) {
    await seed(fixture, 2);
    const { context, page } = await openPage(browser, { viewport, reducedMotion: "reduce" }, watched);
    try {
      // Only the edge is stored: the size is the drawer's own.
      await page.addInitScript(([key, value]) => { if (localStorage.getItem(key) === null) localStorage.setItem(key, value); }, [PREFS, JSON.stringify({ dock })]);
      await openWorkspace(page, origin, 1);
      await openQuickShell(page, OPENER);
      for (const n of [2, 1]) {
        await tab(page, n).click();
        await expectLive(page, origin, n);
      }
      const label = `${dock} dock at ${viewport.width} x ${viewport.height}`;
      for (const [edge, expected] of Object.entries(EDGES)) {
        await dragOver(page, tab(page, 1), 1, edge);
        assert.deepEqual([await refused(page), await page.locator(DROP).getAttribute("data-legal")], [false, "left right top bottom"], `${label}: ${edge}`);
        await page.mouse.up();
        await expectLayout(page, expected, `${label}: ${edge}`);
        const panes = await page.locator(`${DRAWER} .persea-quick-shell__pane:not([hidden])`).evaluateAll((nodes) => nodes.map((node) => {
          const { width, height } = node.getBoundingClientRect();
          const row = node.querySelector(".xterm-rows > div").getBoundingClientRect().height;
          return { width, height, row, rows: node.querySelector(".persea-unified-scroll").clientHeight / row };
        }));
        for (const pane of panes) {
          assert.ok(pane.width >= 259.5 && pane.height >= 119.5, `${label}: ${edge} ${JSON.stringify(pane)}`);
          assert.ok(pane.row >= 9 && pane.rows >= 4, `${label}: rows that can be read ${JSON.stringify(pane)}`);
        }
        for (const slot of [0, 1]) await expectPopoverInside(page, slot, `${label}: ${edge}`);
        await arrange(page, expected.indexOf("1") > expected.indexOf("2") ? 0 : 1, "Merge into single view");
        await expectLayout(page, "1*", `${label}: alone again`);
      }
      await expectNoResize(origin, label);
    } finally {
      await context.close();
    }
  }
}

// The free part of a pane's bar: a click makes the pane the active one, a drag
// moves it, and a release on the tabs takes it off the screen.
async function paneBar(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 4);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [3, 2, 1], prefs: FULL, context: WIDE });
  try {
    await drop(page, tab(page, 2), 1, "right");
    await drop(page, tab(page, 3), 2, "bottom");
    await expectLayout(page, "row(1 column(2 3*))", "three");
    const clickBar = async (n) => page.mouse.click(...await freeBar(page, n));
    const typed = async (n) => (await readState(origin)).attachments.filter((item) => item.session === shellName(n)).flatMap((item) => item.inputs).join("");
    const hasFocus = async (n) => (await paneOf(page, n)).evaluate((node) => node.contains(document.activeElement));

    // The keys go where the mark is.
    await clickBar(1);
    await expectLayout(page, "row(1* column(2 3))", "a click on the bar");
    await page.keyboard.type("m");
    await until(async () => (await typed(1)).includes("m") || await typed(1), "the keys follow");
    assert.equal(await page.locator(PANE_MENU).count(), 0, "and no menu opens");
    // A few pixels are no drag yet.
    const [x, y] = await freeBar(page, 2);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 3, y + 1);
    assert.equal(await page.locator(".persea-quick-shell[data-pane-drag]").count(), 0);
    await page.mouse.up();
    await expectLayout(page, "row(1 column(2* 3))", "a shaky click");

    // What is written and selected stays: in the pane itself, and on the page.
    const two = await paneOf(page, 2);
    await two.getByRole("button", { name: "Open composer" }).first().click();
    const composer = two.locator(".attachment-page__composer-textarea");
    await composer.fill("a draft with a selection");
    await composer.evaluate((node) => node.setSelectionRange(2, 7));
    await clickBar(2);
    assert.deepEqual(await composer.evaluate((node) => [document.activeElement === node, node.selectionStart, node.selectionEnd]), [true, 2, 7], "the Composer of the same pane");
    await clickBar(1);
    assert.deepEqual([await hasFocus(1), await composer.inputValue()], [true, "a draft with a selection"], "another pane");
    await page.keyboard.type("n");
    await until(async () => (await typed(1)).includes("n") || await typed(1), "a selection in the Composer keeps no keys from it");
    await clickBar(2);
    assert.deepEqual([await hasFocus(2), await composer.evaluate((node) => [node.value, node.selectionStart, node.selectionEnd])], [true, ["a draft with a selection", 2, 7]], "and back");
    const one = await paneOf(page, 1);
    await one.locator("button.persea-unified-copy").click();
    await one.locator(".persea-unified-select__row").first().waitFor();
    const text = await one.locator(".persea-unified-select__row").evaluateAll((rows) => {
      const range = document.createRange();
      range.selectNodeContents(rows.find((row) => row.textContent.trim() !== ""));
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      return getSelection().toString();
    });
    for (const n of [3, 1]) {
      await clickBar(n);
      await expectLayout(page, n === 3 ? "row(1 column(2 3*))" : "row(1* column(2 3))", `pane ${n} is active`);
      assert.equal(await hasFocus(n), true, "so are the keys");
      assert.equal(await page.evaluate(() => getSelection().toString()), text, `the selection outlives a click on the bar of ${n}`);
    }
    await one.locator("button.persea-unified-copy").click();
    // A selection without a range, as a browser can report it, is none.
    await page.evaluate(() => { document.getSelection = () => ({ isCollapsed: false, rangeCount: 0, getRangeAt() { throw new DOMException("no range", "IndexSizeError"); } }); });
    await clickBar(3);
    assert.equal(await (await paneOf(page, 3)).evaluate((node) => node.contains(document.activeElement) && document.activeElement.matches("textarea")), true, "the terminal has the keys");
    await page.evaluate(() => { delete document.getSelection; });
    await clickBar(1);

    // The buttons on the bar keep their own clicks.
    await two.locator("button.persea-unified-view-disclosure").click();
    await two.locator(".persea-unified-view-popover").waitFor({ state: "visible" });
    const inside = await two.locator(".persea-unified-view-popover").boundingBox();
    await page.mouse.move(inside.x + 3, inside.y + 3);
    await page.mouse.down();
    await page.mouse.move(inside.x - 60, inside.y + 60, { steps: 4 });
    assert.equal(await page.locator(".persea-quick-shell[data-pane-drag]").count(), 0, "the popover drags nothing");
    await page.mouse.up();
    assert.equal(await two.locator(".persea-unified-view-popover").isVisible(), true);
    await page.keyboard.press("Escape");

    // A drag by the bar, and what it shows on the way.
    const dragBar = async (n, onto, zone) => {
      await page.mouse.move(...await freeBar(page, n));
      await page.mouse.down();
      const box = await (await paneOf(page, onto)).boundingBox();
      const [rx, ry] = { left: [0.08, 0.5], bottom: [0.5, 0.92], center: [0.5, 0.5] }[zone];
      await page.mouse.move(box.x + box.width * rx, box.y + box.height * ry, { steps: 6 });
      return [box.x + box.width * rx, box.y + box.height * ry];
    };
    const [px, py] = await dragBar(3, 1, "left");
    assert.deepEqual(await ghost(page), ["3 \u00b7 project", "Left of 1"]);
    const pill = await page.locator(`${DRAWER} .persea-quick-shell__ghost`).boundingBox();
    assert.ok(Math.abs(pill.x - px - 12) <= 1 && Math.abs(pill.y - py - 14) <= 1, `it follows the pointer ${JSON.stringify(pill)}`);
    const marks = await page.locator(`${DRAWER} .persea-quick-shell__pane:not([hidden])`).evaluateAll((nodes) => nodes.map((node) => [getComputedStyle(node).opacity, getComputedStyle(node, "::before").borderTopStyle]));
    assert.deepEqual(marks.map(([opacity]) => Number(opacity)).sort(), [0.62, 1, 1], "the pane that moves is dimmed");
    assert.deepEqual(marks.map(([, line]) => line === "dashed"), marks.map(([opacity]) => Number(opacity) === 1), "the others can take it");
    // At the corner of the window the pill stays inside.
    await page.mouse.move(1597, 997);
    const corner = await page.locator(`${DRAWER} .persea-quick-shell__ghost`).boundingBox();
    assert.ok(corner.x + corner.width <= 1600 && corner.y + corner.height <= 1000, JSON.stringify(corner));
    // In a window smaller than the pill, its beginning shows.
    await page.evaluate(() => { for (const side of ["innerWidth", "innerHeight"]) Object.defineProperty(window, side, { configurable: true, get: () => 20 }); });
    await page.mouse.move(1500, 900);
    const tiny = await page.locator(`${DRAWER} .persea-quick-shell__ghost`).boundingBox();
    assert.deepEqual([tiny.x, tiny.y], [6, 6], "never off the start of the window");
    await page.evaluate(() => { delete window.innerWidth; delete window.innerHeight; });
    await page.mouse.move(px, py);
    await page.mouse.up();
    assert.equal(await ghost(page), null, "nothing is left of it");
    await expectLayout(page, "row(3 1* 2)", "moved by its bar, which selects nothing");
    await dragBar(3, 2, "center");
    assert.equal((await ghost(page))[1], "Combine tabs with 2");
    await page.mouse.up();
    await expectLayout(page, "row(1* 2)", "combined slot 3 into slot 2");
    assert.equal((await shellState(origin, 3)).liveAttachments, 1, "shell 3 keeps running inside slot 2");

    // Selected tabs in each slot have a non-color underline; only the drawer-active tab has its fill.
    const strip = () => page.locator(TABS).evaluateAll((nodes) => nodes
      .sort((a, b) => Number(a.closest(".persea-quick-shell__tab-item").dataset.tabIndex) - Number(b.closest(".persea-quick-shell__tab-item").dataset.tabIndex))
      .map((node) => {
        const line = getComputedStyle(node, "::after");
        return [line.content !== "none" && line.borderBottomWidth === "2px" && line.borderBottomStyle === "solid", node.parentElement.dataset.active === "true"].map(Number).join("");
      }));
    assert.deepEqual(await strip(), ["11", "10", "00", "00"], "underlines for slot-selected 1 and 2; fill on active 1");
    const fill = await page.locator(TABS).evaluateAll((nodes) => nodes
      .sort((a, b) => Number(a.closest(".persea-quick-shell__tab-item").dataset.tabIndex) - Number(b.closest(".persea-quick-shell__tab-item").dataset.tabIndex))
      .map((node) => getComputedStyle(node.parentElement).backgroundColor));
    assert.ok(fill[0] !== fill[1], `only the drawer-active one is filled ${fill}`);

    // Dragging slot 1 onto slot 2's center merges all remaining slots into single-slot view.
    await dragBar(1, 2, "center");
    assert.equal((await ghost(page))[1], "Combine tabs with 2");
    await page.mouse.up();
    await expectLayout(page, "1*", "merged back to single view keeping active shell 1");
    assert.equal((await shellState(origin, 1)).liveAttachments, 1, "shell 1 keeps running");
    assert.deepEqual(await strip(), ["11", "00", "00", "00"], "one line is left");
    for (const n of [1, 2, 3]) assert.equal(await attachments(origin, n), 1, `shell ${n} never reattached`);
    await expectNoResize(origin, "the bar");
  } finally {
    await context.close();
  }
}

// Only zones with room are offered, and Escape ends a drag but not the drawer.
async function zonesAndEscape(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 3);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [3, 2, 1], prefs: { dock: "right", rightPct: 40 } });
  try {
    // 512px wide: no room for two side by side; center displays another tab in place.
    await dragOver(page, tab(page, 2), 1, "left");
    assert.deepEqual(await page.locator(DROP).evaluate((node) => [node.dataset.zone, node.dataset.legal]), ["left", "top bottom center"], "side by side is not offered");
    assert.deepEqual(await page.locator(`${DROP} .persea-quick-shell__drop-guide`).evaluateAll((nodes) => nodes.filter((node) => node.getClientRects().length > 0).map((node) => node.dataset.dockZone)), ["top", "bottom", "center"]);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    for (const edge of ["left", "right"]) await expectNoDrop(page, tab(page, 2), 1, edge, "Too narrow \u2014 widen the drawer");
    await expectNoDrop(page, tab(page, 1), 1, "center", "Drop at an edge to split");
    await drop(page, tab(page, 2), 1, "center");
    await expectLayout(page, "2*", "the center shows the shell instead");
    await tab(page, 1).click();
    await drop(page, tab(page, 2), 1, "top");
    await expectLayout(page, "column(2* 1)", "above");

    // In split mode, slot 0 owns [2] and slot 1 owns [1, 3]. Dragging tab 3 (from slot 1) or slot 1 onto 2's center is legal.
    for (const source of [tab(page, 3), await labelOf(page, 1)]) {
      await page.locator(`${slotPane(0)} .xterm-screen`).click();
      const typed = async () => (await readState(origin)).attachments.flatMap((item) => item.inputs).length;
      const before = await typed();
      await dragOver(page, source, 2, "center");
      await page.locator(DROP).waitFor({ state: "visible" });
      await page.keyboard.press("Escape");
      assert.equal(await page.locator(DROP).isVisible(), false, "Escape ends the drag");
      assert.equal(await page.locator(".persea-quick-shell[data-pane-drag]").count(), 0);
      await page.mouse.move(...await middle(source));
      await page.mouse.up();
      await settle(page);
      assert.equal(await page.locator(DRAWER).isVisible(), true, "the drawer stays open");
      assert.equal(await page.locator(PANE_MENU).count(), 0, "the release is no click");
      await expectLayout(page, "column(2* 1)", "nothing moved");
      assert.equal(await typed(), before, "the shell heard no Escape");
    }
    // Leaving the page ends a drag there and then: its release would be missed.
    const over = () => page.evaluate(() => [document.querySelector(".persea-quick-shell__drop").hidden, document.querySelectorAll("[data-pane-drag], [data-drag-source]").length]);
    for (const leave of [
      () => window.dispatchEvent(new Event("blur")),
      () => {
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
        document.dispatchEvent(new Event("visibilitychange"));
        delete document.visibilityState;
      },
    ]) {
      await dragOver(page, tab(page, 3), 2, "center");
      assert.deepEqual(await over(), [false, 2]);
      await page.evaluate(leave);
      assert.deepEqual(await over(), [true, 0], "nothing is left of the drag");
      await page.mouse.move(...await middle(await paneOf(page, 1)));
      await page.mouse.up();
      await expectLayout(page, "column(2* 1)", "and its release drops nothing");
    }
    // Released outside of the page, the drag takes no later click along.
    await page.evaluate(() => window.addEventListener("pointerup", (event) => event.stopImmediatePropagation(), { capture: true, once: true }));
    await dragOver(page, tab(page, 3), 2, "center");
    await page.evaluate(() => { window.dispatchEvent(new Event("blur")); });
    await page.mouse.up();
    await tab(page, 1).click();
    await expectLayout(page, "column(2 1*)", "the next click counts");

    // So does the end of the shell below the pointer, or of the dragged one,
    // before the pointer moves again.
    await dragOver(page, tab(page, 3), 2, "center");
    await postControl(origin, { killEphemeral: shellName(2) });
    await until(async () => (await page.locator(TABS).count()) === 2, "shell 2 ended");
    assert.deepEqual(await over(), [true, 0], "the target is gone");
    await page.mouse.up();
    await expectLayout(page, "1*", "nothing dropped");
    await dragOver(page, tab(page, 2), 1, "top");
    await postControl(origin, { killEphemeral: shellName(3) });
    await until(async () => (await page.locator(TABS).count()) === 1, "shell 3 ended");
    assert.deepEqual(await over(), [true, 0], "the dragged shell is gone");
    await page.mouse.up();
    await expectLayout(page, "1*", "nothing dropped");
    await expectNoResize(origin, "zones");
  } finally {
    await context.close();
  }
}

// What is being read and written stays as it is while panes move.
async function undisturbed(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 3);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [3, 2, 1], prefs: FULL, context: WIDE });
  try {
    const lines = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => `line ${from + index}`).join("\r\n");
    for (const n of [1, 2]) await postControl(origin, { session: shellName(n), writeLive: lines(1, 300) });
    await drop(page, tab(page, 2), 1, "bottom");
    await drop(page, tab(page, 3), 2, "right");
    await expectLayout(page, "column(1 row(2 3*))", "three");
    const one = await paneOf(page, 1);
    await one.getByRole("button", { name: "Open composer" }).first().click();
    const composer = one.locator(".attachment-page__composer-textarea");
    await composer.fill(Array.from({ length: 60 }, (_, index) => `note ${index}`).join("\n"));
    await until(async () => (await reading(page, 1)).tail && (await reading(page, 2)).tail, "both follow their output");
    await one.locator(".persea-unified-scroll").evaluate((node) => { node.scrollTop = node.scrollHeight * 0.4; });
    await settle(page);
    const { row } = await reading(page, 1);
    assert.ok(row > 40 && row < 220, `shell 1 is scrolled back (${row})`);
    const area = await composer.evaluate((node) => {
      node.focus();
      node.setSelectionRange(200, 210);
      node.scrollTop = 90;
      window.focusMoves = 0;
      node.addEventListener("blur", () => { window.focusMoves += 1; });
      return node.scrollTop;
    });
    assert.ok(area > 0, "the Composer is scrolled too");
    await watchPanes(page);
    let last = 300;
    const steady = async (label, { tabPressed = false } = {}) => {
      await settle(page);
      assert.deepEqual(await composer.evaluate((node) => ({ focused: document.activeElement === node, top: node.scrollTop, selected: [node.selectionStart, node.selectionEnd] })),
        { focused: true, top: area, selected: [200, 210] }, `${label}: the Composer keeps its focus, place and selection`);
      if (!tabPressed) assert.equal(await page.evaluate(() => window.focusMoves), 0, `${label}: the focus never left`);
      await until(async () => { const now = await reading(page, 1); return Math.abs(now.row - row) <= 1 && !now.tail ? true : { now, row }; }, `${label}: the row being read stays`);
      last += 1;
      await postControl(origin, { session: shellName(2), writeLive: `\r\nline ${last}` });
      await until(async () => { const now = await reading(page, 2); return now.tail || now; }, `${label}: shell 2 follows its output`);
    };
    await arrange(page, 0, "Swap with 3 · project");
    await expectLayout(page, "column(3 row(2 1*))", "swapped");
    await steady("swap");
    await drop(page, await labelOf(page, 1), 2, "left");
    await expectLayout(page, "column(3 row(1* 2))", "to an edge");
    await steady("edge");
    await drop(page, await labelOf(page, 2), 3, "right");
    await expectLayout(page, "column(row(3 2) 1*)", "a sibling moves");
    await steady("sibling");
    await arrange(page, 2, "Move left");
    await expectLayout(page, "row(1* 3 2)", "Move left");
    await steady("menu");
    await arrange(page, 0, "Swap with 2 · project");
    await expectLayout(page, "row(2 3 1*)", "Swap with");
    await steady("menu swap");
    await drop(page, tab(page, 1), 3, "top");
    await expectLayout(page, "row(2 column(1* 3))", "by its tab");
    await steady("tab", { tabPressed: true });
    await expectSamePanes(page, "moving");
    for (const n of [1, 2, 3]) assert.equal(await attachments(origin, n), 1, `shell ${n} never reattached`);
    await expectNoResize(origin, "moving");
  } finally {
    await context.close();
  }
}

const MENU_ITEMS = `${PANE_MENU} [role="menuitem"], ${PANE_MENU} [role="menuitemradio"]`;
const menuItems = (page) => page.locator(MENU_ITEMS).locator(".persea-quick-shell__menu-item-name").allTextContents();

async function labelMenu(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 4);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [4, 3, 2, 1], prefs: FULL, context: WIDE });
  try {
    const labels = page.locator(`${DRAWER} .persea-quick-shell__pane-label:visible`);
    assert.equal(await labels.count(), 0, "a single shell has no label");
    await page.locator(SPLIT).click();
    await expectLayout(page, "column(1 2*)", "a pair follows the dock");
    assert.equal(await labels.count(), 2);
    const label = page.locator(slotLabel(1));
    assert.deepEqual(await label.evaluate((node) => [node.tagName, node.getAttribute("aria-haspopup"), node.getAttribute("aria-expanded"), node.getAttribute("aria-label")]), ["BUTTON", "menu", "false", "Arrange quick shell pane 2 · project"]);
    await label.click();
    assert.equal(await label.getAttribute("aria-expanded"), "true");
    // Monotonic pair split: slot 0 owns [1], slot 1 owns [2, 3, 4].
    assert.deepEqual(await menuItems(page), [
      "2 · project", "3 · project", "4 · project",
      "Move left", "Move right", "Move up", "Swap",
      "Split 2 · project out", "Move 2 · project to 1 · project",
      "New shell in this pane", "Only this pane", "Merge into single view",
    ]);
    // On top of everything, and closed by its own button, Escape or a press elsewhere.
    assert.equal(await page.locator(PANE_MENU).evaluate((menu) => [...menu.querySelectorAll("button")].every((button) => {
      const { left, top, width, height } = button.getBoundingClientRect();
      return left >= 0 && top >= 0 && top + height <= innerHeight && button.contains(document.elementFromPoint(left + width / 2, top + height / 2));
    })), true, "the whole menu is in reach");
    await label.click();
    await until(async () => await page.locator(PANE_MENU).count() === 0, "the label closes it");
    assert.equal(await label.getAttribute("aria-expanded"), "false");
    await page.locator(`${slotPane(1)} .xterm-screen`).click();
    const heard = async () => (await readState(origin)).attachments.flatMap((item) => item.inputs).length;
    const before = await heard();
    await label.click();
    await page.keyboard.press("Escape");
    await until(async () => await page.locator(PANE_MENU).count() === 0, "Escape closes it");
    assert.equal(await page.locator(DRAWER).isVisible(), true);
    assert.equal(await heard(), before, "the terminal with the focus heard no Escape");
    await label.click();
    await page.locator(`${slotPane(0)} .xterm-screen`).click();
    await until(async () => await page.locator(PANE_MENU).count() === 0, "a press elsewhere closes it");

    await arrange(page, 0, "Swap");
    await expectLayout(page, "column(2 1*)", "Swap");
    await dockTo(page, "bottom");
    await expectLayout(page, "row(2 1*)", "a swapped pair still follows the dock");
    await dockTo(page, "right");
    await arrange(page, 1, "Move left");
    await expectLayout(page, "row(1* 2)", "Move left turns the pair");
    await dockTo(page, "bottom");
    await dockTo(page, "right");
    await expectLayout(page, "row(1* 2)", "a layout of the operator's own stays");
    // Slot 1 holds [2, 3, 4]. Switch to tab 3 in slot 1 and split it out via the slot menu.
    await arrange(page, 1, "3 · project");
    await expectLayout(page, "row(1 3*)", "switched to sibling tab 3 via slot menu");
    await arrange(page, 1, "Split 3 · project out");
    assert.match(await layout(page), /3\*/, "the split-out shell is active");
    assert.equal((await layout(page)).replace(/[^1-4]/g, "").length, 3);

    // Without a pointer: the keys on the slot menu button, and the menu.
    const third = await labelOf(page, 3);
    await third.focus();
    const seen = new Set();
    for (const key of ["ArrowUp", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowDown", "ArrowRight"]) {
      await page.keyboard.press(`Shift+${key}`);
      await settle(page);
      assert.equal(await third.evaluate((node) => document.activeElement === node), true, `${key}: the slot button keeps the focus`);
      seen.add(await layout(page));
    }
    assert.ok(seen.size >= 4 && [...seen].every((text) => /3\*/.test(text)), `the keys move the pane (${[...seen].join(", ")})`);
    assert.match(await page.locator(".persea-quick-shell__sr-status").textContent(), /^Moved 3 · project right$/);
    const still = await layout(page);
    await page.keyboard.press("ArrowLeft");
    assert.equal(await layout(page), still, "an arrow alone moves nothing");
    await page.keyboard.press("Enter");
    await page.locator(PANE_MENU).waitFor({ state: "visible" });
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute("role")), "menuitem", "a menu opened by key takes the focus");
    await page.keyboard.press("End");
    assert.equal(await page.evaluate(() => document.activeElement.textContent), "Close pane");
    await page.keyboard.press("Escape");
    assert.equal(await third.evaluate((node) => document.activeElement === node), true, "Escape gives it back to the slot button");
    await page.keyboard.press("Enter");
    const [first] = await menuItems(page);
    await page.keyboard.press("Enter");
    await until(async () => await layout(page) !== still, first);
    assert.equal(await third.evaluate((node) => document.activeElement === node), true, "a move by key keeps the focus on the slot button");

    // Closing a pane folds its tabs into its neighbour without stopping any shell.
    await arrange(page, (await layout(page)).replace(/[^1-4]/g, "").indexOf("3"), "Close pane");
    assert.equal((await layout(page)).replace(/[^1-4]/g, "").length, 2, "two slots left");
    assert.equal(/3/.test(await layout(page)), false);
    assert.equal(await page.locator(TABS).count(), 4, "its tab moved into neighbour slot");
    assert.equal((await shellState(origin, 3)).liveAttachments, 1, "and it keeps running");
    await page.waitForFunction((selector) => document.querySelector(selector).contains(document.activeElement), `${DRAWER} .persea-quick-shell__pane[data-slot-active]`);
    await arrange(page, 0, "Merge into single view");
    await until(async () => /^\d\*$/.test(await layout(page)), "one is left");
    assert.equal(await page.locator(".persea-quick-shell[data-split]").count(), 0);
    assert.equal(await page.locator(DIVIDER).count(), 0);
    await expectNoResize(origin, "menu");
  } finally {
    await context.close();
  }
}

async function alone(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 4);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [4, 3, 2, 1], prefs: FULL, context: WIDE });
  try {
    await watchPanes(page);
    await drop(page, tab(page, 2), 1, "right");
    await drop(page, tab(page, 3), 2, "bottom");
    await expectLayout(page, "row(1 column(2 3*))", "three");
    await page.locator(DIVIDER).last().focus();
    await page.keyboard.press("ArrowLeft");
    const width = async () => (await (await paneOf(page, 1)).boundingBox()).width;
    const chosen = await width();
    await arrange(page, 1, "Only this shell");
    await expectLayout(page, "2*", "one shell alone");
    const split = page.locator(SPLIT);
    assert.deepEqual(await split.evaluate((node) => [node.textContent, node.getAttribute("aria-pressed"), node.title, node.disabled]), ["1/3", "false", "Show all 3 quick shells again", false]);
    await page.waitForFunction((selector) => document.querySelector(selector).contains(document.activeElement), `${DRAWER} .persea-quick-shell__pane:not([hidden])`);
    // The toolbar folds into the header, as for any single shell, and unfolds again.
    const folded = () => page.locator(`${DRAWER} .persea-quick-shell__pane:not([hidden]) .persea-unified-toolbar`).first().evaluate((bar) => getComputedStyle(bar).position === "absolute");
    assert.equal(await folded(), true);
    await split.click();
    await expectLayout(page, "row(1 column(2* 3))", "all of them again");
    assert.equal(await folded(), false);
    assert.equal(await width(), chosen, "with the sizes from before");
    assert.equal(await split.getAttribute("aria-pressed"), "true");

    // The button turns a layout of the operator's own off and on.
    await split.click();
    await expectLayout(page, "2*", "Split shows one shell");
    await split.click();
    await expectLayout(page, "row(1 column(2* 3))", "and the layout again");

    // Alone, everything goes on as with one shell, and the layout waits.
    await arrange(page, 2, "Only this shell");
    await expectLayout(page, "3*", "alone");
    await tab(page, 1).click();
    await expectLayout(page, "1*", "another shell of the layout");
    await tab(page, 1).focus();
    await page.keyboard.press("ArrowLeft");
    await expectLayout(page, "1*", "arrow keys change no layout that is out of sight");
    await tab(page, 4).click();
    await expectLayout(page, "4*", "a shell from outside takes the active place");
    await page.locator(MINIMIZE).click();
    await page.locator(OPENER).click();
    await expectLayout(page, "4*", "minimized and back");
    await page.locator('.ws-workspace-tab[data-ws-workspace="Beta"]').click();
    await page.locator('.ws-cell[data-ws-session="s2"][data-ws-state="live"]').waitFor();
    assert.equal(await page.locator(DRAWER).count(), 0);
    await page.locator('.ws-workspace-tab[data-ws-workspace="Alpha"]').click();
    await expectLayout(page, "4*", "another workspace and back");
    await split.click();
    await expectLayout(page, "row(4* column(2 3))", "the layout returns");
    assert.equal(await width().catch(() => chosen), chosen);
    await page.locator('.ws-workspace-tab[data-ws-workspace="Beta"]').click();
    await page.locator('.ws-cell[data-ws-session="s2"][data-ws-state="live"]').waitFor();
    await page.locator('.ws-workspace-tab[data-ws-workspace="Alpha"]').click();
    await expectLayout(page, "row(4* column(2 3))", "and comes along with its workspace");

    // A drag onto the shell that is alone brings the layout back with it.
    await arrange(page, 0, "Only this pane");
    await drop(page, tab(page, 1), 4, "bottom");
    await expectLayout(page, "row(column(4 1*) column(2 3))", "a fourth shell joins");
    // The shell that is alone ends: the others show.
    await arrange(page, 1, "Only this shell");
    await expectLayout(page, "1*", "alone again");
    await postControl(origin, { killEphemeral: shellName(1) });
    await expectLayout(page, "row(3* column(1 2))", "the rest of the layout");
    for (const n of [2, 3, 4]) assert.equal(await attachments(origin, n), 1, `shell ${n} never reattached`);
    await expectNoResize(origin, "alone");
  } finally {
    await context.close();
  }
}

async function dividers(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 4);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [4, 3, 2, 1], prefs: FULL, context: WIDE });
  try {
    await drop(page, tab(page, 2), 1, "right");
    await drop(page, tab(page, 3), 2, "bottom");
    await drop(page, tab(page, 4), 3, "bottom");
    await expectLayout(page, "row(1 column(2 3 4*))", "four");
    const box = async (n) => (await paneOf(page, n)).boundingBox();
    const seams = await page.locator(DIVIDER).evaluateAll((nodes) => nodes.map((node) => {
      const { width, height } = node.getBoundingClientRect();
      return [node.getAttribute("aria-label"), node.getAttribute("aria-orientation"), node.getAttribute("aria-valuenow"), Math.round(Math.min(width, height)), node.getAttribute("role"), node.tabIndex];
    }));
    assert.deepEqual(seams.sort(), [
      ["Resize quick shells 1 and 2, 3, 4", "vertical", "50", 8, "separator", 0],
      ["Resize quick shells 2 and 3", "horizontal", "50", 8, "separator", 0],
      ["Resize quick shells 3 and 4", "horizontal", "50", 8, "separator", 0],
    ]);
    const seam = (name) => page.locator(`${DIVIDER}[aria-label="Resize quick shells ${name}"]`);
    const pull = async (name, dx, dy) => {
      const [x, y] = await middle(seam(name));
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y + dy, { steps: 5 });
      return async () => { await page.mouse.up(); };
    };
    const heights = async () => Promise.all([2, 3, 4].map(async (n) => (await box(n)).height));
    const start = await heights();
    let release = await pull("2 and 3", 0, 60);
    const pulled = await heights();
    assert.ok(Math.abs(pulled[0] - start[0] - 60) <= 1 && Math.abs(pulled[1] - start[1] + 60) <= 1 && Math.abs(pulled[2] - start[2]) <= 0.5, `a divider moves its two neighbours only ${JSON.stringify({ start, pulled })}`);
    // Every pane's View popover fits during the drag as well.
    assert.deepEqual(await page.locator(`${DRAWER} .persea-quick-shell__pane[data-slot]`).evaluateAll((panes) => panes.map((pane) => Math.abs(parseFloat(getComputedStyle(pane).getPropertyValue("--qs-pane-h")) - pane.getBoundingClientRect().height) <= 1)), [true, true, true, true]);
    await release();
    release = await pull("2 and 3", 0, 900);
    await release();
    const [, squeezed] = await heights();
    assert.ok(squeezed >= 119.5 && squeezed <= 130, `it stops at the smallest pane (${squeezed})`);
    release = await pull("1 and 2, 3, 4", -2000, 0);
    await release();
    assert.ok((await box(1)).width >= 259.5 && (await box(1)).width <= 270, "and at the narrowest");
    for (const slot of [0, 1, 2, 3]) await expectPopoverInside(page, slot, "nested");
    await page.mouse.dblclick(...await middle(seam("2 and 3")));
    const [two, three] = await heights();
    assert.ok(Math.abs(two - three) <= 1, "a double-click makes the neighbours equal");
    await seam("1 and 2, 3, 4").focus();
    await page.keyboard.press("Home");
    const least = Number(await seam("1 and 2, 3, 4").getAttribute("aria-valuemin"));
    assert.equal(Number(await seam("1 and 2, 3, 4").getAttribute("aria-valuenow")), least);
    await page.keyboard.press("ArrowRight");
    assert.ok(Math.abs(Number(await seam("1 and 2, 3, 4").getAttribute("aria-valuenow")) - least - 5) <= 1, "an arrow key moves by 5");
    assert.equal(await page.evaluate((key) => JSON.parse(localStorage.getItem(key)).splitPct ?? null, PREFS), null, "only a plain pair stores its share");

    // Escape during a drag puts the sizes back, and neither the terminal nor the
    // drawer hears it. Leaving the page does the same.
    const typed = async () => (await readState(origin)).attachments.flatMap((item) => item.inputs).length;
    const wasHeights = await heights();
    const breakOff = async (label, off) => {
      const heard = await typed();
      release = await pull("2 and 3", 0, 70);
      assert.ok(Math.abs((await heights())[0] - wasHeights[0]) > 20, `${label}: it moves`);
      await off();
      await settle(page);
      assert.deepEqual(await heights(), wasHeights, `${label}: the sizes from before`);
      assert.equal(await page.locator(`${DIVIDER}[data-dragging]`).count(), 0, `${label}: the drag is over`);
      await page.mouse.move(700, 300);
      await release();
      await settle(page);
      assert.deepEqual(await heights(), wasHeights, `${label}: and stays over`);
      assert.equal(await page.locator(DRAWER).isVisible(), true, `${label}: the drawer stays open`);
      assert.equal(await typed(), heard, `${label}: the shell hears nothing`);
    };
    const escape = () => page.keyboard.press("Escape");
    await (await paneOf(page, 1)).locator(".xterm-screen").click();
    await breakOff("Escape, terminal", escape);
    await seam("2 and 3").focus();
    await breakOff("Escape, divider", escape);
    await breakOff("blur", () => page.evaluate(() => { window.dispatchEvent(new Event("blur")); }));
    // Without a drag, Escape is the shell's again.
    await (await paneOf(page, 4)).locator(".xterm-screen").click();
    const heardBefore = await typed();
    await escape();
    await until(async () => await typed() === heardBefore + 1, "Escape reaches the shell");

    // A smaller drawer: its panes keep their minimum, then the layout turns, then
    // the active shell is alone. It comes back as it was.
    const before = await box(1);
    const viewport = async (width, height) => { await page.setViewportSize({ width, height }); await settle(page); };
    await viewport(1600, 430);
    await expectLayout(page, "column(1 row(2 3 4*))", "turned: no room for three in a column");
    await viewport(800, 430);
    await expectLayout(page, "4*", "alone: no room either way");
    assert.equal(await page.locator(SPLIT).getAttribute("title"), "Not enough room for four quick shells \u2014 make the drawer larger");
    await viewport(WIDE.viewport.width, WIDE.viewport.height);
    await expectLayout(page, "row(1 column(2 3 4*))", "as it was");
    assert.deepEqual(await box(1), before, "with the sizes from before");
    await expectNoResize(origin, "dividers");
  } finally {
    await context.close();
  }
}

// A layout without room for its panes offers no edge, not even its own.
async function collapsed(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 2);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [2, 1], prefs: FULL, context: WIDE });
  try {
    await drop(page, tab(page, 2), 1, "right");
    await expectLayout(page, "row(1 2*)", "a pair");
    await page.setViewportSize({ width: 600, height: 300 });
    await expectLayout(page, "2*", "no room for two");
    await expectNoDrop(page, tab(page, 1), 2, "left", "Too narrow \u2014 widen the drawer");
    await expectNoDrop(page, tab(page, 1), 2, "bottom", "Too low \u2014 make the drawer taller");
    // Nor for the shell on screen beside the other one of the pair.
    await expectNoDrop(page, tab(page, 2), 2, "right", "Too narrow \u2014 widen the drawer");
    await tab(page, 1).click();
    await expectLayout(page, "1*", "clicking the other tab selects it");
    await page.setViewportSize(WIDE.viewport);
    await expectLayout(page, "row(1* 2)", "the pair is kept");
    await expectNoResize(origin, "collapsed");
  } finally {
    await context.close();
  }
}

async function shellsLeave(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 5);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [4, 3, 2, 1], prefs: FULL, context: WIDE });
  try {
    await drop(page, tab(page, 2), 1, "right");
    await drop(page, tab(page, 3), 2, "bottom");
    await drop(page, tab(page, 4), 1, "bottom");
    await expectLayout(page, "row(column(1 4*) column(2 3))", "four");
    // The Keep form lies over all panes and stays while they move.
    await page.locator(KEEP).click();
    const form = page.locator(".persea-quick-shell__keep");
    await form.waitFor({ state: "visible" });
    const [outer, inner] = [await page.locator(`${DRAWER} .persea-quick-shell__body`).boundingBox(), await form.boundingBox()];
    assert.ok(Math.abs(inner.width - outer.width) <= 1, `the form is as wide as the drawer ${JSON.stringify({ outer, inner })}`);
    await drop(page, tab(page, 3), 4, "right");
    assert.equal(await form.isVisible(), true, "moving another pane below the form leaves it open");
    await expectLayout(page, "row(column(1 row(4* 3)) 2)", "moved below the form");
    await form.locator('[name="destination"]').selectOption({ label: "Permanent session only" });
    await form.locator('[name="session_name"]').fill("kept");
    await page.keyboard.press("Enter");
    await expectLayout(page, "row(column(1 3*) 2)", "Keep: the other three stay arranged");
    // Shells 1, 2, 3 and the paused 5 are left, numbered 1 to 4 (slot 0 holds [1, 4], others hold [3], [2]).
    await scrap(page, 3).click();
    await expectLayout(page, "row(1* 2)", "Scrap: two stay");
    assert.equal((await readState(origin)).ephemeralShells.length, 3);

    // A paused tab (old shell 5, now numbered 3 inside slot 0 [1, 3]) waits for its button, wherever it is dropped and whatever comes.
    const claims = () => attachments(origin, 5);
    await drop(page, tab(page, 3), 1, "right");
    await expectLayout(page, "row(1 3* 2)", "a paused shell on screen");
    const waits = async (label) => {
      await page.locator(ATTACH).waitFor({ state: "visible" });
      await page.waitForTimeout(250);
      assert.equal(await claims(), 0, `${label}: the paused shell is not taken over`);
    };
    await waits("dropped");
    await arrange(page, 1, "Swap with 2 · project");
    await expectLayout(page, "row(1 2 3*)", "a paused pane has a slot bar and menu too");
    await arrange(page, 2, "Only this shell");
    await waits("alone");
    await page.locator(MINIMIZE).click();
    await page.locator(OPENER).click();
    await waits("open again");
    await page.locator('.ws-workspace-tab[data-ws-workspace="Beta"]').click();
    await page.locator('.ws-cell[data-ws-session="s2"][data-ws-state="live"]').waitFor();
    await page.locator('.ws-workspace-tab[data-ws-workspace="Alpha"]').click();
    await waits("another workspace");
    await page.locator(SPLIT).click();
    await expectLayout(page, "row(1 2 3*)", "all of them");
    await page.setViewportSize({ width: 600, height: 300 });
    await expectLayout(page, "3*", "too small");
    await waits("too small");
    await page.setViewportSize(WIDE.viewport);
    await expectLayout(page, "row(1 2 3*)", "room again");
    await waits("room again");
    await page.locator(ATTACH).click();
    await expectLive(page, origin, 5);
    await expectLayout(page, "row(1 2 3*)", "attached in place");
    // An exit of a pane that is not active leaves the active one as it is.
    await postControl(origin, { killEphemeral: shellName(1) });
    await expectLayout(page, "row(1 2*)", "an exit");
    await expectNoResize(origin, "leaving");
  } finally {
    await context.close();
  }
}

async function launches(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 3);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [3, 2, 1], prefs: FULL, context: WIDE });
  try {
    await drop(page, tab(page, 2), 1, "right");
    await drop(page, tab(page, 3), 2, "bottom");
    await expectLayout(page, "row(1 column(2 3*))", "three");
    // A launch that fails gives its place back, wherever that is by then.
    await postControl(origin, { ephemeralCreateError: "unavailable", holdEphemeralCreate: true });
    await page.locator(NEW).click();
    await expectLayout(page, "row(1 column(2 4*))", "starting");
    await drop(page, await labelOf(page, 2), 1, "bottom");
    await expectLayout(page, "row(column(1 2) 4*)", "moved while it starts");
    await postControl(origin, { releaseEphemeralCreate: true });
    await expectLayout(page, "row(column(1 2) 3*)", "the launch failed");

    // One that works opens in the active place, at the size of that place, and
    // leaves the operator where they went meanwhile.
    await postControl(origin, { ephemeralCreateError: "", holdEphemeralCreate: true });
    await (await paneOf(page, 2)).locator(".xterm-screen").click();
    await expectLayout(page, "row(column(1 2*) 3)", "shell 2 is active");
    await page.locator(NEW).click();
    await expectLayout(page, "row(column(1 4*) 3)", "starting again");
    await drop(page, await labelOf(page, 3), 4, "right");
    await expectLayout(page, "column(1 row(4* 3))", "moved again");
    await (await paneOf(page, 1)).locator(".xterm-screen").click();
    await postControl(origin, { releaseEphemeralCreate: true });
    await until(async () => { const { ephemeralShells } = await readState(origin); return ephemeralShells.length === 4 && ephemeralShells.every((shell) => shell.liveAttachments === 1); }, "launched and attached");
    await expectLayout(page, "column(1* row(4 3))", "a finished launch leaves the operator where they are");
    const birth = (await readState(origin)).ephemeralCreateLog.at(-1);
    const { height } = await (await paneOf(page, 4)).boundingBox();
    assert.ok(height < 500 && birth.rows * 10 < height, `${birth.rows} rows for a pane of ${height}px`);
    expectRefused(watched, 503);
    await expectNoResize(origin, "launches");
  } finally {
    await context.close();
  }
}

// Another workspace is opened before a launch is through: the shell that made
// room for it has its place again on the way back.
async function launchLeft(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 3);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [3, 2, 1], prefs: FULL, context: WIDE });
  try {
    await drop(page, tab(page, 2), 1, "right");
    await drop(page, tab(page, 3), 2, "bottom");
    await postControl(origin, { ephemeralCreateError: "unavailable", holdEphemeralCreateMs: 600 });
    // Back before the launch has failed, and after.
    for (const wait of [0, 800]) {
      await page.locator(NEW).click();
      await expectLayout(page, "row(1 column(2 4*))", "starting");
      await page.locator('.ws-workspace-tab[data-ws-workspace="Beta"]').click();
      await page.locator('.ws-cell[data-ws-session="s2"][data-ws-state="live"]').waitFor();
      await page.waitForTimeout(wait);
      await page.locator('.ws-workspace-tab[data-ws-workspace="Alpha"]').click();
      await expectLayout(page, "row(1 column(2 3*))", `back after ${wait} ms`);
      await page.waitForTimeout(700);
      await expectLayout(page, "row(1 column(2 3*))", "and it stays");
      assert.equal(await page.locator(TABS).count(), 3);
    }
    assert.deepEqual(watched.splice(0).filter((line) => !/^503 \/api\/ephemeral-shells|Failed to load resource|warning: task queue exceeded allotted deadline/.test(line)), []);
    await expectNoResize(origin, "launch left");
  } finally {
    await context.close();
  }
}

// The ringed shell is paused: what is typed next reaches no shell and does not
// attach it either.
async function pausedTakesNoKeys(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 3);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [2, 1], prefs: FULL, context: WIDE });
  try {
    const heard = async () => (await readState(origin)).attachments.flatMap((item) => item.inputs).length;
    const terminal = async (n) => (await paneOf(page, n)).locator(".xterm-screen").click();
    const composer = (await paneOf(page, 1)).locator(".attachment-page__composer-textarea");
    const quiet = async (label) => {
      const before = await heard();
      await page.keyboard.type("abc ");
      await page.keyboard.press("Enter");
      await page.waitForTimeout(150);
      assert.equal(await heard(), before, `${label}: no shell hears the keys`);
      assert.equal(await attachments(origin, 3), 0, `${label}: and they attach nothing`);
      assert.equal(await page.locator(ATTACH).isVisible(), true, label);
      assert.equal(await (await paneOf(page, 3)).evaluate((pane) => pane.contains(document.activeElement)), true, `${label}: the ringed shell has the focus`);
    };
    const start = async () => {
      await terminal(1);
      const before = await heard();
      await page.keyboard.type("x");
      await until(async () => await heard() === before + 1, "shell 1 has the keys");
    };
    await start();
    await drop(page, tab(page, 3), 1, "right");
    await expectLayout(page, "row(1 3*)", "dropped at an edge");
    await quiet("edge");
    await terminal(1);
    await arrange(page, 1, "Merge into single view");
    await expectLayout(page, "1*", "one shell");

    await drop(page, tab(page, 2), 1, "right");
    for (const byKey of [false, true]) {
      // Bring paused tab 3 into the other slot via center drop (stays paused!), then focus the live sibling.
      const ownerOf3 = await tab(page, 3).evaluate((btn) => Number(btn.closest(".persea-quick-shell__slot-bar")?.dataset.slot ?? 0));
      const targetNum = ownerOf3 === 0 ? 2 : 1;
      const liveSibling = targetNum === 2 ? 1 : 2;
      await drop(page, tab(page, 3), targetNum, "center");
      await expectLayout(page, targetNum === 2 ? "row(1 3*)" : "row(3* 2)", "paused tab 3 joined target slot without attaching");
      await (await paneOf(page, liveSibling)).locator(".xterm-screen").click();
      const beforeStart = await heard();
      await page.keyboard.type("x");
      await until(async () => await heard() === beforeStart + 1, "live sibling has the keys");
      const slotOf3Before = Number(await (await paneOf(page, 3)).getAttribute("data-slot"));
      if (byKey) {
        await (await labelOf(page, 3)).focus();
        await page.keyboard.press("Enter");
        await page.locator(PANE_MENU).waitFor({ state: "visible" });
        await page.locator(`${PANE_MENU} [role="menuitem"]`, { hasText: "Split 3" }).focus();
        await page.keyboard.press("Enter");
      } else await arrange(page, slotOf3Before, "Split 3 \u00b7 project out");
      await quiet(`Split paused out, by ${byKey ? "key" : "pointer"}`);
      await terminal(1);
      const slotOf3 = await (await paneOf(page, 3)).getAttribute("data-slot");
      await arrange(page, Number(slotOf3), "Close pane");
      await expectLayout(page, "row(1* 2)", "two again");
    }
    // Out of a Composer as well.
    await (await paneOf(page, 1)).getByRole("button", { name: "Open composer" }).first().click();
    await composer.fill("draft");
    await drop(page, tab(page, 3), 1, "bottom");
    await quiet("Composer");
    assert.equal(await composer.inputValue(), "draft");
    await terminal(1);
    const slot3AfterComposer = await (await paneOf(page, 3)).getAttribute("data-slot");
    await arrange(page, Number(slot3AfterComposer), "Close pane");
    await expectLayout(page, "row(1* 2)", "two before tab-focus drag");

    // Dragging a paused tab that already had keyboard focus must not leave Space/Enter on its tab button.
    await tab(page, 3).focus();
    assert.equal(await tab(page, 3).evaluate((el) => document.activeElement === el), true, "paused tab has keyboard focus");
    await drop(page, tab(page, 3), 1, "bottom");
    await quiet("focused paused tab");
    await terminal(1);
    const slot3AfterTabFocus = await (await paneOf(page, 3)).getAttribute("data-slot");
    await arrange(page, Number(slot3AfterTabFocus), "Close pane");
    await expectLayout(page, "row(1* 2)", "two before workspace-focus drag");

    // Focus in the underlying workspace terminal must also yield to the paused notice panel.
    await page.locator('.ws-cell[data-ws-session="s1"] .xterm-screen').click({ position: { x: 24, y: 24 } });
    const beforeWs = await heard();
    await page.keyboard.type("w");
    await until(async () => await heard() === beforeWs + 1, "workspace s1 has the keys");
    await drop(page, tab(page, 3), 1, "bottom");
    await quiet("workspace terminal");

    // The button still attaches.
    await page.locator(ATTACH).click();
    await expectLive(page, origin, 3);
    assert.equal(await attachments(origin, 3), 1, "attached on request");
    await expectNoResize(origin, "paused");
  } finally {
    await context.close();
  }
}

// A menu that is open while shells end or the drawer shrinks offers nothing
// from before, and a click that was under way changes nothing.
async function staleMenu(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 4);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [4, 3, 2, 1], prefs: FULL, context: WIDE });
  try {
    const items = (...names) => Promise.all(names.map((name) => page.locator(MENU_ITEMS, { hasText: name }).first().elementHandle()));
    const stale = async (handles, expected, label) => {
      await until(async () => await page.locator(PANE_MENU).count() === 0, `${label}: the menu closes`);
      await expectLayout(page, expected, label);
      const slots = expected.match(/\d/g).length;
      for (const handle of handles) {
        await handle.evaluate((node) => node.click());
        await settle(page);
        await expectLayout(page, expected, `${label}, ${await handle.textContent()}`);
        assert.deepEqual([await page.locator(`${DRAWER} .persea-quick-shell__pane[data-slot]`).count(), await page.locator(DIVIDER).count()], [slots, slots - 1], `${label}: every pane keeps its slot and divider`);
      }
    };
    await drop(page, tab(page, 2), 1, "right");
    await drop(page, tab(page, 3), 2, "bottom");
    await expectLayout(page, "row(1 column(2 3*))", "three");
    await page.locator(slotLabel(0)).click();
    let handles = await items("Swap with 2", "4 · project");
    await postControl(origin, { killEphemeral: shellName(4) });
    await stale(handles.slice(1), "row(1 column(2 3*))", "a sibling tab ended");
    await page.locator(slotLabel(0)).click();
    handles = await items("Swap with 2");
    await postControl(origin, { killEphemeral: shellName(2) });
    await stale(handles, "row(1 2*)", "a sibling slot ended");

    // The pane whose menu it is.
    await page.locator(slotLabel(1)).click();
    handles = await items("Move left", "Swap", "Only this shell", "Merge into single view");
    await postControl(origin, { killEphemeral: shellName(3) });
    await until(async () => await page.locator(PANE_MENU).count() === 0, "its own shell ended: the menu closes");
    for (const handle of handles) await handle.evaluate((node) => node.click());
    await expectLayout(page, "1*", "its own shell ended");
  } finally {
    await context.close();
  }
  await seed(fixture, 3);
  const small = await openDrawer(browser, watched, origin, { attach: [3, 2, 1], prefs: { dock: "bottom", bottomPct: 80 }, context: WIDE });
  try {
    const { page: view } = small;
    await drop(view, tab(view, 2), 1, "right");
    await view.locator(slotLabel(0)).click();
    const splitOut = await view.locator(MENU_ITEMS, { hasText: "Split 1" }).elementHandle();
    await view.setViewportSize({ width: 780, height: 340 });
    await until(async () => await view.locator(PANE_MENU).count() === 0, "less room: the menu closes");
    await expectLayout(view, "row(1 2*)", "two still fit");
    await splitOut.evaluate((node) => node.click());
    await settle(view);
    await expectLayout(view, "row(1 2*)", "a third does not");
    await expectNoResize(origin, "stale menu");
  } finally {
    await small.context.close();
  }
}

// Parked workspaces forget their panes after a while, but not the arrangement.
async function evicted(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 3);
  const { context, page } = await openPage(browser, WIDE, watched);
  try {
    await page.addInitScript(([key, value]) => {
      localStorage.setItem(key, value);
      const real = window.setTimeout.bind(window);
      window.setTimeout = (fn, delay, ...args) => real(fn, typeof delay === "number" && delay >= 60000 ? 25 : delay, ...args);
    }, [PREFS, JSON.stringify({ dock: "right", ...FULL })]);
    await openWorkspace(page, origin, 1);
    await openQuickShell(page, OPENER);
    await expectLive(page, origin, 1);
    await drop(page, tab(page, 2), 1, "right");
    await drop(page, tab(page, 3), 2, "bottom");
    await expectLayout(page, "row(1 column(2 3*))", "two of them paused");
    await page.locator('.ws-workspace-tab[data-ws-workspace="Beta"]').click();
    await page.locator('.ws-cell[data-ws-session="s2"][data-ws-state="live"]').waitFor();
    await until(async () => (await shellState(origin, 1)).liveAttachments === 0, "evicted");
    await page.locator('.ws-workspace-tab[data-ws-workspace="Alpha"]').click();
    await page.locator('.ws-cell[data-ws-session="s1"][data-ws-state="live"]').waitFor();
    if (!await page.locator(DRAWER).count()) await page.locator(OPENER).click();
    await expectLayout(page, "row(1 column(2 3*))", "the arrangement outlives the panes");
    await page.waitForTimeout(400);
    for (const n of [2, 3]) assert.equal(await attachments(origin, n), 0, `paused shell ${n} is never claimed`);
  } finally {
    await context.close();
  }
}

// A tablet has no drag: the menu does all of it, with targets for fingers.
async function touch(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 4);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [4, 3, 2, 1], prefs: { dock: "bottom", bottomPct: 80 }, context: TABLET });
  try {
    assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), true);
    await page.locator(SPLIT).click();
    await expectLayout(page, "row(1 2*)", "a pair");
    const choose = async (n, choice) => {
      await (await labelOf(page, n)).tap();
      await page.locator(PANE_MENU).waitFor({ state: "visible" });
      const items = await page.locator(MENU_ITEMS).evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height));
      assert.ok(items.every((height) => height >= 44), `menu targets ${items}`);
      await page.locator(MENU_ITEMS, { hasText: choice }).first().tap();
    };
    const target = await page.locator(slotLabel(0)).boundingBox();
    assert.ok(target.height >= 44 && target.width >= 40, `label target ${JSON.stringify(target)}`);
    await choose(2, "Move left");
    await expectLayout(page, "row(2* 1)", "Move left");
    await choose(1, "Move up");
    await expectLayout(page, "column(1 2*)", "Move up");
    // Switch to tab 3 in slot 1 ([2, 3, 4]) and split it out via touch menu.
    await choose(2, "3 · project");
    await expectLayout(page, "column(1 3*)", "switched to tab 3");
    await choose(3, "Split 3 · project out");
    await expectLayout(page, "column(1 row(4 3*))", "split out 3 selects right neighbour 4 in source slot");
    await choose(1, "Swap with 3");
    await expectLayout(page, "column(3* row(4 1))", "swapped slot 1 with slot 3");
    await choose(4, "Only this pane");
    await expectLayout(page, "4*", "alone");
    await page.locator(SPLIT).tap();
    await expectLayout(page, "column(3 row(4* 1))", "all again");
    await choose(4, "Close pane");
    await expectLayout(page, "column(3 1*)", "closed pane folds into neighbour");

    // A tap in the menu leaves the keyboard up for what is being typed.
    const active = await paneOf(page, 1);
    await active.locator(".xterm-screen").tap();
    await active.getByRole("button", { name: "Open composer" }).first().tap();
    const composer = active.locator(".attachment-page__composer-textarea");
    await composer.tap();
    await composer.evaluate((node) => { window.blurs = 0; node.addEventListener("blur", () => { window.blurs += 1; }); });
    const other = (await layout(page)).replace(/[^1-4]/g, "").replace("1", "");
    const past = await layout(page);
    await choose(Number(other), "Swap");
    await until(async () => await layout(page) !== past, "swapped");
    assert.deepEqual(await composer.evaluate((node) => [document.activeElement === node, window.blurs]), [true, 0], "the Composer never loses the focus");
    assert.match(await layout(page), /1\*/);

    // A finger on a tab, slot menu or free bar scrolls or taps, and drags nothing.
    const started = () => page.evaluate(() => [
      ".persea-quick-shell__slot-bar[data-slot] .persea-quick-shell__slot-menu",
      ".persea-quick-shell__slot-bar[data-slot] .persea-quick-shell__slot-strip",
      ".persea-quick-shell__pane[data-slot] .persea-unified-toolbar__controls",
    ].map((selector) => {
      const node = document.querySelector(selector);
      const { left, top } = node.getBoundingClientRect();
      const send = (type, to, x, y) => to.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, isPrimary: true, pointerId: 9, pointerType: "touch", button: type === "pointermove" ? -1 : 0, buttons: 1, clientX: x, clientY: y }));
      send("pointerdown", node, left + 5, top + 5);
      send("pointermove", window, left + 100, top + 200);
      const dragging = document.querySelector(".persea-quick-shell").hasAttribute("data-pane-drag");
      send("pointercancel", window, left + 100, top + 200);
      return dragging;
    }));
    assert.deepEqual(await started(), [false, false, false]);
    await page.evaluate(() => document.activeElement.blur());
    const [idle] = (await layout(page)).match(/[1-4](?!\*)(?=[ )])/);
    await page.touchscreen.tap(...await freeBar(page, Number(idle)));
    await until(async () => (await layout(page)).includes(`${idle}*`) || await layout(page), "a tap on the bar");
    assert.equal(await page.evaluate(() => document.activeElement.matches("textarea, input")), false, "and no keyboard comes up");
    await expectNoResize(origin, "touch");
  } finally {
    await context.close();
  }
}

// Zones, their preview, the gap for a tab, labels and menu in every theme.
async function themes(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 3);
  const { context, page } = await openPage(browser, WIDE, watched);
  try {
    await installColours(page);
    await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [PREFS, JSON.stringify({ dock: "right", ...FULL })]);
    await openWorkspace(page, origin, 1);
    await openQuickShell(page, OPENER);
    await drop(page, tab(page, 2), 1, "right");
    const low = (parts) => page.evaluate(([names, list]) => {
      const out = [];
      for (const theme of names) {
        document.body.dataset.wsTheme = document.body.dataset.perseaTheme = theme;
        for (const pane of document.querySelectorAll(".persea-unified-terminal")) pane.dataset.theme = theme;
        for (const [selector, least, property, behind] of list) {
          const nodes = [...document.querySelectorAll(`.persea-quick-shell ${selector}`)].filter((node) => node.getClientRects().length > 0);
          if (nodes.length === 0) out.push(`${selector} is missing`);
          for (const node of nodes) {
            // Against the terminal below, or against the part itself for text.
            const ratio = window.contrastOf(node, property, behind ? document.querySelector(`.persea-quick-shell ${behind}`) : node);
            if (ratio < least) out.push(`${selector} ${property} in ${theme}: ${ratio.toFixed(2)}`);
          }
        }
      }
      return out;
    }, [THEMES, parts]);
    const [surface, chrome] = [".persea-quick-shell__surface", ".persea-quick-shell__header"];
    for (const zone of ["left", "center"]) {
      await dragOver(page, tab(page, 3), 1, zone);
      assert.deepEqual(await low([
        [".persea-quick-shell__drop-preview", 3, "borderTopColor", surface],
        [".persea-quick-shell__drop-preview", 3, "borderTopColor", undefined],
        [".persea-quick-shell__drop-guide", 3, "backgroundColor", surface],
        [".persea-quick-shell__drop-guide", 3, "backgroundColor", chrome],
        [".persea-quick-shell__ghost > span", 4.5, "color", undefined],
      ]), [], `drop zone ${zone}`);
      await page.keyboard.press("Escape");
      await page.mouse.up();
    }
    // The line between two tabs, against the header around it.
    await page.mouse.move(...await middle(tab(page, 1)));
    await page.mouse.down();
    const last = await tab(page, 3).boundingBox();
    await page.mouse.move(last.x + last.width * 0.8, last.y + last.height / 2, { steps: 4 });
    assert.deepEqual(await low([[".persea-quick-shell__tab-gap", 3, "backgroundColor", chrome]]), [], "the gap for a tab");
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await page.locator(slotLabel(0)).click();
    assert.deepEqual(await low([
      [".persea-quick-shell__slot-tablist .persea-quick-shell__tab-label", 4.5, "color", undefined],
      [".persea-quick-shell__slot-menu", 3, "color", undefined],
      [".persea-quick-shell__pane-menu .persea-quick-shell__menu-item-name", 4.5, "color", undefined],
      [".persea-quick-shell__pane-menu .persea-quick-shell__menu-item-meta", 4.5, "color", undefined],
    ]), [], "slot bar and menu");
    await page.keyboard.press("Escape");
    await arrange(page, 0, "Only this pane");
    assert.deepEqual(await low([[".persea-quick-shell__btn--split", 4.5, "color", undefined], [".persea-quick-shell__btn--split", 3, "borderTopColor", chrome]]), [], "the way back");
  } finally {
    await context.close();
  }
}

// Per-slot horizontal tab strips: symmetry in row & column splits, splitting a tab
// out of a multi-tab slot onto its own edge, + opening inside the active slot,
// and narrow slot collapse to active tab + "+N ▾" with urgent agent tone dot.
async function slotTabsAndNarrowCollapse(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 4);
  await postControl(origin, {
    agents: {
      [shellName(3)]: agent(3, "attention"),
      [shellName(4)]: agent(4, "working"),
    },
  });
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [4, 3, 2, 1], prefs: FULL, context: WIDE });
  try {
    await watchPanes(page);
    await page.locator(SPLIT).click();
    await expectLayout(page, "column(1 2*)", "vertical split from dock right");
    // Monotonic pair split: slot 0 owns [1], slot 1 owns [2, 3, 4]; both top & bottom slots share identical 32px horizontal strips.
    assert.equal(await page.locator(slotTabs(0)).count(), 1, "top slot holds tab 1");
    assert.equal(await page.locator(slotTabs(1)).count(), 3, "bottom slot holds tabs 2, 3, 4");
    const [topBar, bottomBar] = [await page.locator(slotBar(0)).boundingBox(), await page.locator(slotBar(1)).boundingBox()];
    assert.deepEqual([Math.round(topBar.height), Math.round(bottomBar.height)], [32, 32], "top and bottom slot bars are identical 32px");

    // Drag tab 3 out of multi-tab slot 1 onto slot 1's OWN right edge -> splits into a 3rd slot!
    await drop(page, tab(page, 3), 2, "right");
    await expectLayout(page, "column(1 row(2 3*))", "tab split out onto its own slot's right edge");
    assert.equal(await page.locator(slotTabs(1)).count(), 2, "slot 1 keeps [2, 4]");
    assert.equal(await page.locator(slotTabs(2)).count(), 1, "new slot owns [3]");

    // Drag tab 3 back into slot 1 via center drop -> joins slot 1's tabs ([2, 3, 4]).
    await drop(page, tab(page, 3), 2, "center");
    await expectLayout(page, "column(1 3*)", "rejoined slot 1 via center drop");
    assert.equal(await page.locator(slotTabs(1)).count(), 3, "slot 1 has [2, 3, 4] again");
    await tab(page, 2).click();
    await expectLayout(page, "column(1 2*)", "switched back to tab 2 inside slot 1");

    // Shrink slot 1 horizontally (side-by-side in a tight drawer) -> collapses to active tab + "+2 ▾" + urgent attention dot!
    await arrange(page, 0, "Move left");
    await expectLayout(page, "row(1 2*)", "side by side");
    await page.setViewportSize({ width: 820, height: 900 });
    await settle(page);
    await until(async () => await page.locator(slotBar(1)).getAttribute("data-slot-compact") === "true" || await page.locator(slotBar(1)).getAttribute("data-slot-compact"), "narrow slot collapses to compact");
    assert.equal(await page.locator(`${slotBar(1)} .persea-quick-shell__slot-overflow`).textContent(), "+2", "overflow badge counts hidden sibling tabs");
    assert.equal(await page.locator(`${slotBar(1)} .persea-quick-shell__slot-overflow-dot`).getAttribute("data-agent-tone"), "attention", "urgent attention tone bubbles onto +N dot");
    // Accessibility: urgent hidden-tab state is announced in button aria-label, and menu tab items use menuitemradio + aria-checked.
    assert.match(await page.locator(slotLabel(1)).getAttribute("aria-label"), /waiting for input/, "overflow trigger aria-label announces waiting state");
    await page.locator(slotLabel(1)).click();
    await page.locator(PANE_MENU).waitFor({ state: "visible" });
    const radioRoles = await page.locator(`${PANE_MENU} [role="menuitemradio"]`).evaluateAll((nodes) =>
      nodes.map((node) => ({
        checked: node.getAttribute("aria-checked"),
        metaHidden: node.querySelector(".persea-quick-shell__menu-item-meta")?.getAttribute("aria-hidden"),
        text: node.textContent,
      })),
    );
    assert.equal(radioRoles.length, 3, "slot menu lists all 3 tabs as menuitemradio");
    assert.equal(radioRoles.filter((r) => r.checked === "true").length, 1, "exactly one tab is aria-checked=true");
    assert.ok(radioRoles.every((r) => r.metaHidden === null), "status hints in tab radio items are not aria-hidden");
    await page.locator(`${PANE_MENU} [role="menuitemradio"]`, { hasText: "3 · Agent 3" }).click();
    await expectLayout(page, "row(1 3*)", "jumped to hidden attention tab via +2 menu");

    // Restore width -> full horizontal strip returns cleanly.
    await page.setViewportSize(WIDE.viewport);
    await settle(page);
    await until(async () => (await page.locator(slotBar(1)).getAttribute("data-slot-compact")) === null, "wide slot expands strip again");
    await expectSamePanes(page, "slot tabs and narrow collapse");
    for (const n of [1, 2, 3, 4]) assert.equal(await attachments(origin, n), 1, `shell ${n} never reattached`);
    await expectNoResize(origin, "slot tabs and narrow collapse");
  } finally {
    await context.close();
  }
}

// Regressions pinned from Stage 1 review:
// 1) Closing a pane's only tab keeps the surviving slot's active shell (not a paused sibling).
// 2) Picking a clipped last tab from ▾ scrolls it into view and keeps +N accurate.
// 3) Small-drawer waiting layout refuses drops ("Too narrow") instead of discarding it.
// 4) Switching workspace during an in-flight launch restores the pre-launch active tab.
// 5) 5 tabs in a ~600px slot stay readable (>= 80px) with unselected × hidden and +N shown.
// 6) Collapsing split while a slot tab has focus preserves focus on the header tab.
// 7) Swapping slots updates slot-bar DOM reading order for Tab navigation.
async function reviewRegressions(browser, fixture, watched) {
  const { origin } = fixture;
  // (A) Closing sole tab of slot 1 in [1, 2*, 3] | [4*] keeps shell 2 on screen (not paused shell 3),
  // and focus on a slot tab survives collapse to single view.
  await seed(fixture, 4);
  const a = await openDrawer(browser, watched, origin, { attach: [4, 2, 1], prefs: FULL, context: WIDE });
  try {
    const { page } = a;
    await drop(page, tab(page, 4), 1, "right");
    await tab(page, 2).click();
    await expectLayout(page, "row(2* 4)", "slot 0=[1,2*,3], slot 1=[4]");
    // Move focus to tab 2 inside slot 0's bar, then kill shell 4 from server -> single view keeps shell 2 & focus!
    await tab(page, 2).focus();
    await postControl(origin, { killEphemeral: shellName(4) });
    await expectLayout(page, "2*", "closing sole tab of slot 1 keeps surviving active shell 2");
    assert.equal(await tab(page, 2).evaluate((el) => document.activeElement === el), true, "focus moves to header tab 2 on collapse instead of dropping to body");
  } finally {
    await a.context.close();
  }

  // (B) 6 tabs in a ~596px slot: tabs stay >= 80px (no 8px crushed labels), unselected × hidden,
  // picking tab 6 from ▾ scrolls tab 6 visibly inside the strip, and +N updates accurately.
  await seed(fixture, 6);
  const b = await openDrawer(browser, watched, origin, { attach: [6, 5, 4, 3, 2, 1], prefs: { dock: "bottom", bottomPct: 70 }, context: { viewport: { width: 1200, height: 800 } } });
  try {
    const { page } = b;
    await page.locator(SPLIT).click();
    await expectLayout(page, "row(1 2*)", "slot 0=[1], slot 1=[2,3,4,5,6]");
    // Verify slot 1 tab widths stay >= 84px, unselected × is hidden, and +N appears.
    const metrics = await page.evaluate(() => {
      const bar = document.querySelector('.persea-quick-shell__slot-bar[data-slot="1"]');
      const items = [...bar.querySelectorAll(".persea-quick-shell__tab-item")];
      const unselectedScrapVisible = items
        .filter((el) => el.dataset.slotSelected !== "true")
        .some((el) => getComputedStyle(el.querySelector(".persea-quick-shell__tab-scrap")).display !== "none");
      return {
        minTabW: Math.min(...items.map((el) => el.getBoundingClientRect().width)),
        unselectedScrapVisible,
        overflow: bar.querySelector(".persea-quick-shell__slot-overflow")?.textContent ?? "",
      };
    });
    assert.ok(metrics.minTabW >= 84, `tabs in 5-tab slot must stay readable >= 84px (got ${JSON.stringify(metrics)})`);
    assert.equal(metrics.unselectedScrapVisible, false, "unselected tabs hide × in slot strip");
    assert.match(metrics.overflow, /^\+\d+$/, `overflow badge must appear when 5 tabs exceed strip width (${JSON.stringify(metrics)})`);

    // Pick tab 6 from ▾ menu -> tab 6 must scroll visibly inside slot 1's strip!
    await arrange(page, 1, "6 · project");
    await expectLayout(page, "row(1 6*)", "picked clipped tab 6 from slot menu");
    await until(async () => page.evaluate(() => {
      const bar = document.querySelector('.persea-quick-shell__slot-bar[data-slot="1"]');
      const list = bar.querySelector(".persea-quick-shell__slot-tablist").getBoundingClientRect();
      const active = bar.querySelector('.persea-quick-shell__tab-item[data-slot-selected="true"]').getBoundingClientRect();
      return active.left >= list.left - 2 && active.right <= list.right + 2;
    }), "picked tab 6 scrolled cleanly into view inside slot strip");

    // Verify +N matches exact number of clipped tabs after scroll.
    const overflowCheck = await page.evaluate(() => {
      const bar = document.querySelector('.persea-quick-shell__slot-bar[data-slot="1"]');
      const list = bar.querySelector(".persea-quick-shell__slot-tablist").getBoundingClientRect();
      const hidden = [...bar.querySelectorAll(".persea-quick-shell__tab-item")].filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width === 0 || r.left < list.left - 2 || r.right > list.right + 2;
      }).length;
      return { hidden, badge: bar.querySelector(".persea-quick-shell__slot-overflow")?.textContent ?? "" };
    });
    assert.equal(overflowCheck.badge, overflowCheck.hidden > 0 ? `+${overflowCheck.hidden}` : "", `overflow badge must match clipped count (${JSON.stringify(overflowCheck)})`);

    // Swap slots -> slot-bar DOM order must match visual reading order (slot 0 before slot 1).
    await arrange(page, 0, "Swap");
    await expectLayout(page, "row(6* 1)", "swapped slots");
    const barOrder = await page.evaluate(() =>
      [...document.querySelectorAll(".persea-quick-shell__slot-bar")].map((el) => Number(el.dataset.slot)),
    );
    assert.deepEqual(barOrder, [0, 1], "slot bar DOM order follows visual reading order after swap");
  } finally {
    await b.context.close();
  }

  // (C) Small drawer with a waiting 3-pane layout refuses edge drop ("Too narrow") without discarding the 3-pane layout,
  // AND switching workspace during an in-flight launch restores the pre-launch active tab.
  await seed(fixture, 3);
  const c = await openDrawer(browser, watched, origin, { attach: [3, 2, 1], prefs: FULL, context: WIDE });
  try {
    const { page } = c;
    await drop(page, tab(page, 2), 1, "right");
    await drop(page, tab(page, 3), 2, "bottom");
    await expectLayout(page, "row(1 column(2 3*))", "three panes");
    await page.setViewportSize({ width: 520, height: 700 });
    await expectLayout(page, "3*", "shrank to fit=single with waiting 3-pane layout");
    await expectNoDrop(page, tab(page, 1), 3, "right", "Too narrow \u2014 widen the drawer");
    await page.setViewportSize(WIDE.viewport);
    await expectLayout(page, "row(1 column(2 3*))", "waiting 3-pane layout preserved after refused small-drawer drop");

    // Switch workspace while a launch is in flight in slot 0 ([1*]): returning restores active tab 1.
    await tab(page, 1).click();
    await expectLayout(page, "row(1* column(2 3))", "slot 0 active with tab 1");
    await page.route("**/api/ephemeral-shells", async (route) => {
      if (route.request().method() === "POST") {
        await new Promise((resolve) => setTimeout(resolve, 600));
      }
      await route.continue().catch(() => undefined);
    });
    await page.locator(`${DRAWER} .persea-quick-shell__btn--new`).click();
    await page.locator('.ws-workspace-tab[data-ws-workspace="Beta"]').click();
    await page.locator('.ws-cell[data-ws-session="s2"][data-ws-state="live"]').waitFor();
    await page.unroute("**/api/ephemeral-shells");
    await page.locator('.ws-workspace-tab[data-ws-workspace="Alpha"]').click();
    await page.locator('.ws-cell[data-ws-session="s1"][data-ws-state="live"]').waitFor();
    await expectLayout(page, "row(1* column(2 3))", "switching workspace mid-launch restores pre-launch active tab 1");
  } finally {
    await c.context.close();
  }
}

// Regressions pinned from Codex Astra review:
// 1) Scrap confirmation updates after cross-strip drag renumbers tabs; Keep closes when active shell changes.
// 2) Arranging paused shells (Solo + minimize/reopen, or exposing a paused sibling) never causes unsolicited attachment.
// 3) Cancelling a divider drag after a shell exits restores geometry without clobbering live slot membership.
// 4) Single-slot center drop displays a paused shell in place without attaching it.
// 5) Narrow divider minimums keep selected tab and Scrap control reachable without clipping (desktop & touch).
// 6) Shrinking viewport keeps selected tab scrolled in view; entering compact mode transfers focus off hidden unselected tab.
// 7) Slot menu disables "New shell in this pane" when server capacity is reached.
async function astraReviewRegressions(browser, fixture, watched) {
  const { origin } = fixture;

  // (1) Scrap label updates on cross-strip renumbering, and Keep closes when Split or drag switches active shell.
  await seed(fixture, 4);
  const r1 = await openDrawer(browser, watched, origin, { attach: [4, 3, 2, 1], prefs: FULL, context: WIDE });
  try {
    const { page } = r1;
    await page.locator(KEEP).click();
    await page.locator(`${DRAWER} form.persea-quick-shell__keep:not([hidden])`).waitFor();
    await page.locator(SPLIT).click();
    await expectLayout(page, "column(1 2*)", "Split switches active shell to 2");
    assert.equal(await page.locator(`${DRAWER} form.persea-quick-shell__keep`).isVisible(), false, "Keep closes when Split changes active shell");

    // Create column(1 row(2 3*)) so the two lower strips are unobstructed below the Scrap overlay bar:
    // slot 0=[1], slot 1=[2], slot 2=[3*, 4]. Open Scrap for tab 3, drag tab 4 across strips before tab 2 ->
    // tab 3 renumbers to tab 4 and confirmation must reflect "4 · project" (NOT stale "3 · project").
    await drop(page, tab(page, 3), 2, "right");
    await expectLayout(page, "column(1 row(2 3*))", "three slots with lower row unobstructed");
    await tab(page, 3).focus();
    await page.keyboard.press("Delete");
    const confirmMsg = page.locator(`${DRAWER} .persea-quick-shell__bar--warn .persea-quick-shell__bar-msg`);
    await confirmMsg.waitFor({ state: "visible" });
    assert.match(await confirmMsg.textContent(), /3 · project/, "Scrap confirmation initially names tab 3");
    const box2 = await page.locator(`${DRAWER} .persea-quick-shell__tab-item[data-tab-index="2"]`).boundingBox();
    const box4 = await page.locator(`${DRAWER} .persea-quick-shell__tab-item[data-tab-index="4"]`).boundingBox();
    await page.mouse.move(box4.x + box4.width / 2, box4.y + box4.height / 2);
    await page.mouse.down();
    await page.mouse.move(box2.x + box2.width * 0.15, box2.y + box2.height / 2, { steps: 6 });
    await page.mouse.up();
    await settle(page);
    assert.match(await confirmMsg.textContent(), /4 · project/, "Scrap confirmation relabels to tab 4 after cross-strip drag renumbers");
    await page.locator(`${DRAWER} .persea-quick-shell__bar--warn button`, { hasText: "Cancel" }).click();

    // Capacity check (4/4 shells): when max_sessions is reached, "New shell in this pane" matches "+" disabled state.
    const plusDisabled = await page.locator(NEW).isDisabled();
    await page.locator(slotLabel(0)).click();
    await page.locator(PANE_MENU).waitFor({ state: "visible" });
    const newInPaneBtn = page.locator(`${PANE_MENU} [role="menuitem"]`, { hasText: "New shell in this pane" });
    assert.equal(await newInPaneBtn.isDisabled(), plusDisabled, "New shell in this pane matches + capacity disabled state");
    await page.keyboard.press("Escape");
  } finally {
    await r1.context.close();
  }

  // (2) Paused shells stay unattached across arrangement, Solo + minimize/reopen, and single-slot center drop.
  await seed(fixture, 3);
  const r2 = await openDrawer(browser, watched, origin, { attach: [1], prefs: FULL, context: WIDE });
  try {
    const { page } = r2;
    assert.equal(await attachments(origin, 2), 0, "shell 2 starts paused");
    assert.equal(await attachments(origin, 3), 0, "shell 3 starts paused");
    // Single-slot center drop of paused shell 3 previews it in place without attaching.
    await drop(page, tab(page, 3), 1, "center");
    await expectLayout(page, "3*", "center drop previews paused shell 3");
    assert.equal(await attachments(origin, 3), 0, "center drop does not attach paused shell 3");
    await tab(page, 1).click();
    await expectLive(page, origin, 1);

    // Drag attached shell 1 to an edge beside paused partner 2 -> choose Only this shell on paused pane 2 ->
    // minimize and reopen -> shell 2 must STILL have 0 attachments!
    await drop(page, tab(page, 1), 1, "right");
    await expectLayout(page, "row(2 1*)", "attached 1 beside paused partner 2");
    assert.equal(await attachments(origin, 2), 0, "paused partner 2 stayed unattached");
    await arrange(page, 0, "Only this pane");
    await expectLayout(page, "2*", "solo paused shell 2");
    await page.locator(MINIMIZE).click();
    await page.locator(OPENER).click();
    await expectLayout(page, "2*", "reopened drawer keeps paused shell 2 previewed");
    await page.waitForTimeout(250);
    assert.equal(await attachments(origin, 2), 0, "reopening minimized solo paused shell causes zero unsolicited attachment");
  } finally {
    await r2.context.close();
  }

  // (3) Cancelling a divider drag after a shell exits restores geometry without restoring stale slot membership.
  await seed(fixture, 3);
  const r3 = await openDrawer(browser, watched, origin, { attach: [3, 2, 1], prefs: { dock: "bottom", bottomPct: 70 }, context: WIDE });
  try {
    const { page } = r3;
    await page.locator(SPLIT).click();
    await expectLayout(page, "row(1 2*)", "slot 0=[1], slot 1=[2*, 3]");
    const beforeW = (await (await paneOf(page, 1)).boundingBox()).width;
    const divBox = await page.locator(DIVIDER).first().boundingBox();
    await page.mouse.move(divBox.x + divBox.width / 2, divBox.y + divBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(divBox.x + divBox.width / 2 + 120, divBox.y + divBox.height / 2, { steps: 4 });
    await settle(page);
    // Kill shell 2 while divider drag is in progress; slot 1 becomes [3*], same tree shape!
    await postControl(origin, { killEphemeral: shellName(2) });
    await expectLayout(page, "row(1 2*)", "shell 3 promoted to active in slot 1 (renumbered 2*)");
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await settle(page);
    await expectLayout(page, "row(1 2*)", "Escape keeps shell 3's slot membership and active ring");
    const afterW = (await (await paneOf(page, 1)).boundingBox()).width;
    assert.ok(Math.abs(afterW - beforeW) <= 4, `Escape restored divider width (${beforeW} -> ${afterW})`);
  } finally {
    await r3.context.close();
  }

  // (4) Narrowest desktop pane (~260px) keeps selected tab & inline × unclipped;
  // narrowest touch pane (~320px) keeps selected tab unclipped & moves Scrap to ▾ menu.
  await seed(fixture, 4);
  const r4 = await openDrawer(browser, watched, origin, { attach: [4, 3, 2, 1], prefs: { dock: "bottom", bottomPct: 70 }, context: { viewport: { width: 1200, height: 800 } } });
  try {
    const { page } = r4;
    await page.locator(SPLIT).click();
    await expectLayout(page, "row(1 2*)", "split");
    await page.locator(DIVIDER).first().focus();
    await page.keyboard.press("Home");
    await settle(page);
    const desktopFit = await page.evaluate(() => {
      const bar = document.querySelector('.persea-quick-shell__slot-bar[data-slot="0"]');
      const listRect = bar.querySelector(".persea-quick-shell__slot-tablist").getBoundingClientRect();
      const tabRect = bar.querySelector('.persea-quick-shell__tab-item[data-slot-selected="true"] > button[role="tab"]').getBoundingClientRect();
      const scrapRect = bar.querySelector('.persea-quick-shell__tab-item[data-slot-selected="true"] > .persea-quick-shell__tab-scrap').getBoundingClientRect();
      const paneRect = document.querySelector('.persea-quick-shell__pane[data-slot="0"]').getBoundingClientRect();
      return {
        paneW: Math.round(paneRect.width),
        tabVisW: Math.round(Math.min(tabRect.right, listRect.right) - Math.max(tabRect.left, listRect.left)),
        scrapVisW: Math.round(Math.min(scrapRect.right, listRect.right) - Math.max(scrapRect.left, listRect.left)),
      };
    });
    assert.ok(desktopFit.paneW >= 259 && desktopFit.paneW <= 270, `narrowest desktop pane (${JSON.stringify(desktopFit)})`);
    assert.ok(desktopFit.tabVisW >= 32, `desktop narrow pane keeps selected tab legible (${JSON.stringify(desktopFit)})`);
    assert.ok(desktopFit.scrapVisW >= 16, `desktop narrow pane keeps inline × unclipped (${JSON.stringify(desktopFit)})`);

    // (5) Viewport shrink keeps selected last tab visible; entering compact mode transfers focus off hidden unselected tab.
    await page.setViewportSize({ width: 1400, height: 800 });
    await page.locator(DIVIDER).first().dblclick();
    await settle(page);
    await tab(page, 4).click();
    await expectLayout(page, "row(1 4*)", "selected last tab 4");
    await page.setViewportSize({ width: 980, height: 800 });
    await settle(page);
    await until(async () => page.evaluate(() => {
      const bar = document.querySelector('.persea-quick-shell__slot-bar[data-slot="1"]');
      const list = bar.querySelector(".persea-quick-shell__slot-tablist").getBoundingClientRect();
      const active = bar.querySelector('.persea-quick-shell__tab-item[data-slot-selected="true"]').getBoundingClientRect();
      return active.left >= list.left - 2 && active.right <= list.right + 2;
    }), "shrinking viewport keeps selected last tab 4 scrolled inside strip");

    // Focus unselected tab 2, then shrink into compact mode -> focus must stay inside drawer (on active tab 4), NOT body.
    await tab(page, 2).focus();
    assert.equal(await tab(page, 2).evaluate((el) => document.activeElement === el), true, "focused unselected tab 2");
    await page.setViewportSize({ width: 760, height: 800 });
    await settle(page);
    await until(async () => (await page.locator(slotBar(1)).getAttribute("data-slot-compact")) === "true", "entered compact mode");
    const focusAfterCompact = await page.evaluate(() => document.activeElement?.getAttribute("data-shell-id") ?? document.activeElement?.tagName);
    assert.notEqual(focusAfterCompact, "BODY", "entering compact mode never drops keyboard focus to body");
  } finally {
    await r4.context.close();
  }

  // Touch narrowest (~320px): selected tab stays >= 44px unclipped, inline × hidden, Scrap reachable via ▾ menu.
  await seed(fixture, 3);
  const r5 = await openDrawer(browser, watched, origin, { attach: [3, 2, 1], prefs: { dock: "bottom", bottomPct: 80 }, context: TABLET });
  try {
    const { page } = r5;
    await page.locator(SPLIT).tap();
    await expectLayout(page, "row(1 2*)", "touch split");
    await page.locator(DIVIDER).first().focus();
    await page.keyboard.press("Home");
    await settle(page);
    const touchFit = await page.evaluate(() => {
      const bar = document.querySelector('.persea-quick-shell__slot-bar[data-slot="0"]');
      const listRect = bar.querySelector(".persea-quick-shell__slot-tablist").getBoundingClientRect();
      const tabRect = bar.querySelector('.persea-quick-shell__tab-item[data-slot-selected="true"] > button[role="tab"]').getBoundingClientRect();
      const scrapEl = bar.querySelector('.persea-quick-shell__tab-item[data-slot-selected="true"] > .persea-quick-shell__tab-scrap');
      return {
        hideScrap: bar.dataset.slotHideScrap,
        scrapDisplay: getComputedStyle(scrapEl).display,
        tabVisW: Math.round(Math.min(tabRect.right, listRect.right) - Math.max(tabRect.left, listRect.left)),
      };
    });
    assert.equal(touchFit.hideScrap, "true", `narrowest touch pane sets slotHideScrap (${JSON.stringify(touchFit)})`);
    assert.equal(touchFit.scrapDisplay, "none", `narrowest touch pane hides cramped inline × (${JSON.stringify(touchFit)})`);
    assert.ok(touchFit.tabVisW >= 44, `narrowest touch pane keeps selected tab >= 44px (${JSON.stringify(touchFit)})`);
    await page.locator(slotLabel(0)).tap();
    await page.locator(PANE_MENU).waitFor({ state: "visible" });
    assert.equal(await page.locator(`${PANE_MENU} [role="menuitem"]`, { hasText: "Scrap 1 · project" }).count(), 1, "Scrap stays reachable in narrow touch slot menu");
  } finally {
    await r5.context.close();
  }
}

runCases("quick-shell arrange", {
  "dragging": dragging,
  "active tab": activeTab,
  "default docks": defaultDocks,
  "pane bar": paneBar,
  "outdated drag": outdatedDrag,
  "undisturbed": undisturbed,
  "label menu": labelMenu,
  "alone": alone,
  "shells leave": shellsLeave,
  "dividers": dividers,
  "zones and escape": zonesAndEscape,
  "launches": launches,
  "launch left": launchLeft,
  "keys and paused": pausedTakesNoKeys,
  "stale menu": staleMenu,
  "collapsed": collapsed,
  "evicted": evicted,
  "touch": touch,
  "themes": themes,
  "slot tabs and narrow collapse": slotTabsAndNarrowCollapse,
  "review regressions": reviewRegressions,
  "astra review regressions": astraReviewRegressions,
}).catch((error) => {
  console.error(error);
  process.exit(1);
});
