"use strict";
// Sorting the quick shell tabs: along the strip with a mouse, with Shift+Arrow,
// and what is kept of the order. Only numbers change. No pane moves in the
// document, no shell reattaches and nothing resizes tmux.

const assert = require("node:assert/strict");
const { agent, holdNextAnswer, newWatchedPage, openQuickShell, openWorkspace, postControl, readState } = require("./workspace_browser_helpers.cjs");
const {
  DRAWER, DROP, FULL, KEEP, NEW, OPENER, PANE_MENU, SPLIT, TABLET, TABS, WIDE,
  attachments, dragOver, drop, expectLayout, expectLive, expectNoResize, expectSamePanes, labelOf, middle, openDrawer, paneOf,
  reading, runCases, scrap, seed, settle, shellName, shellState, tab, until, watchPanes,
} = require("./quick_shell_browser_helpers.cjs");

const GAP = `${DRAWER} .persea-quick-shell__tab-gap`;
const ORDER_KEY = "persea-quick-shell-tab-order-v1";

// What a case calls the shells: seeded ones by the digit in their name, and one
// that the page launched "n".
async function called(page) {
  const { ephemeralShells } = await readState(new URL(page.url()).origin);
  const names = new Map(ephemeralShells.map(({ name, draftScope }) => [draftScope, name.match(/-(\d)\1{15}$/)?.[1] ?? "n"]));
  return (id) => names.get(id) ?? "gone";
}
// The tabs in global tab order (1..N). One whose displayed number is not its place fails.
async function order(page) {
  const tabs = await page.locator(TABS).evaluateAll((nodes) => nodes
    .map((button) => [
      Number(button.closest(".persea-quick-shell__tab-item")?.dataset.tabIndex ?? 0),
      button.dataset.shellId,
      button.querySelector(".persea-quick-shell__tab-index").textContent.trim(),
    ])
    .sort((a, b) => a[0] - b[0]));
  const call = await called(page);
  return tabs.map(([tabIndex, id, number], index) => tabIndex === index + 1 && number === String(index + 1) ? call(id) : `number ${number}`).join(" ");
}
const expectOrder = (page, expected, label) => until(async () => {
  const now = await order(page);
  return now === expected || now;
}, `${label}: expected ${expected}`);
const status = (page) => page.locator(`${DRAWER} .persea-quick-shell__sr-status`).textContent();
const typed = async (origin) => (await readState(origin)).attachments.flatMap((item) => item.inputs).length;

// Presses on tab `n` and moves beside tab `beside`. The caller releases.
async function dragBeside(page, n, beside, side) {
  await page.mouse.move(...await middle(tab(page, n)));
  await page.mouse.down();
  await moveBeside(page, beside, side);
}
async function moveBeside(page, beside, side) {
  const box = await page.locator(`${DRAWER} .persea-quick-shell__tab-item[data-tab-index="${beside}"]`).boundingBox();
  await page.mouse.move(box.x + box.width * (side === "left" ? 0.2 : 0.8), box.y + box.height / 2, { steps: 6 });
}

// What a drag shows: the line between two tabs in the active strip, the zone over a pane, or nothing.
const shown = (page) => page.evaluate(([gap, drop]) => {
  const line = [...document.querySelectorAll(gap)].find((node) => node.getClientRects().length > 0);
  const zone = document.querySelector(drop);
  if (!line) return zone.getClientRects().length > 0 ? `zone ${zone.dataset.zone}` : "nothing";
  if (zone.getClientRects().length > 0) return "both";
  const { left, width, top, bottom } = line.getBoundingClientRect();
  const x = left + width / 2;
  const strip = line.parentElement;
  const tabs = [...strip.querySelectorAll(".persea-quick-shell__tab-item")]
    .filter((node) => node.getClientRects().length > 0)
    .map((node) => node.getBoundingClientRect());
  const over = document.elementFromPoint(x, (top + bottom) / 2);
  if (over === line) return "the line takes the pointer";
  if (width < 2 || top > tabs[0].top || bottom < tabs[0].bottom) return "the line is too small";
  // On the edge of a tab counts as beside it.
  const after = tabs.filter((box) => box.right - 3 <= x).length;
  return tabs.some((box) => x > box.left + 3 && x < box.right - 3) ? "the line crosses a tab" : `line after ${after}`;
}, [GAP, DROP]);

async function dragging(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 4);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [4, 3, 2, 1], prefs: FULL, context: WIDE });
  try {
    const lines = Array.from({ length: 300 }, (_, index) => `line ${index + 1}`).join("\r\n");
    for (const n of [1, 2]) await postControl(origin, { session: shellName(n), writeLive: lines });
    // Single-slot header strip reordering with scrolled terminal and active Composer.
    const one = await paneOf(page, 1);
    await one.getByRole("button", { name: "Open composer" }).first().click();
    const composer = one.locator(".attachment-page__composer-textarea");
    await composer.fill(Array.from({ length: 60 }, (_, index) => `note ${index}`).join("\n"));
    await until(async () => (await reading(page, 1)).tail, "shell 1 follows its output");
    await one.locator(".persea-unified-scroll").evaluate((node) => { node.scrollTop = node.scrollHeight * 0.4; });
    await settle(page);
    const { row } = await reading(page, 1);
    assert.ok(row > 40 && row < 220, `shell 1 is scrolled back (${row})`);
    let top = await composer.evaluate((node) => {
      node.focus();
      node.setSelectionRange(200, 210);
      node.scrollTop = 90;
      return node.scrollTop;
    });
    await watchPanes(page);
    const scrollers = () => page.evaluate(() => [...document.querySelectorAll(".persea-quick-shell__pane .persea-unified-scroll")]
      .filter((node) => node.getClientRects().length > 0).map((node) => { const { left, top: y, width, height } = node.getBoundingClientRect(); return [left, y, width, height, node.scrollTop]; }));
    let before = await scrollers();
    const steady = async (label) => {
      await settle(page);
      assert.deepEqual(await composer.evaluate((node) => ({ focused: document.activeElement === node, top: node.scrollTop, selected: [node.selectionStart, node.selectionEnd], text: node.value.length })),
        { focused: true, top, selected: [200, 210], text: 469 }, `${label}: the Composer keeps its text, focus, place and selection`);
      assert.deepEqual(await scrollers(), before, `${label}: visible terminals keep their box and place`);
    };

    // To the right, over a neighbour and to the end in single-slot header strip.
    await dragBeside(page, 1, 2, "right");
    assert.equal(await shown(page), "line after 2");
    await moveBeside(page, 4, "right");
    assert.equal(await shown(page), "line after 4");
    await page.mouse.up();
    assert.equal(await shown(page), "nothing", "the line goes with the release");
    await expectOrder(page, "2 3 4 1", "to the end");
    assert.match(await status(page), /^Moved .+ to position 4 of 4$/);
    await expectLayout(page, "4*", "the pane stays, under new number");
    await steady("to the right");

    // To the left, in front of a neighbour and to the start.
    await dragBeside(page, 3, 2, "left");
    assert.equal(await shown(page), "line after 1");
    await moveBeside(page, 1, "left");
    assert.equal(await shown(page), "line after 0");
    await page.mouse.up();
    await expectOrder(page, "4 2 3 1", "to the start");
    await expectLayout(page, "4*", "again under new numbers");
    await steady("to the left");

    // Where it would stay there is no line, and a release there is no click.
    await dragBeside(page, 3, 2, "right");
    assert.equal(await shown(page), "nothing");
    await moveBeside(page, 4, "left");
    assert.equal(await shown(page), "nothing");
    await page.mouse.up();
    await expectOrder(page, "4 2 3 1", "beside itself");
    await expectLayout(page, "4*", "nothing is selected");
    await steady("beside itself");

    // Off the strip to a pane edge and back: one drag, and only the last place counts.
    await dragBeside(page, 3, 1, "left");
    assert.equal(await shown(page), "line after 0");
    const [x, y] = await middle(await paneOf(page, 4));
    await page.mouse.move(x, y, { steps: 8 });
    assert.equal(await shown(page), "zone center");
    await moveBeside(page, 1, "left");
    assert.equal(await shown(page), "line after 0");
    // Just below the header the drag still sorts, and then the top edge of a pane counts.
    const header = await page.locator(`${DRAWER} .persea-quick-shell__header`).boundingBox();
    const first = await tab(page, 1).boundingBox();
    const below = (by) => page.mouse.move(first.x + 4, header.y + header.height + by);
    await below(10);
    assert.equal(await shown(page), "zone top");
    await below(-2);
    assert.equal(await shown(page), "line after 0");
    await below(3);
    assert.equal(await shown(page), "line after 0");
    await page.mouse.up();
    await expectOrder(page, "3 4 2 1", "back on the strip it sorts");
    await expectLayout(page, "4*", "and takes no pane");
    await steady("and back");

    // Now split: drop tab 1 onto the right edge of active pane 4.
    // Dragged tab 1 (shell 3) opens in slot 1 ([1]), while slot 0 holds [2, 3, 4] with active 4 (shell 1).
    await dragBeside(page, 1, 4, "right");
    assert.equal(await shown(page), "line after 4");
    await dragOverPane(page, 4, 0.92, 0.5);
    assert.equal(await shown(page), "zone right");
    await page.mouse.up();
    await expectOrder(page, "3 4 2 1", "over a pane it sorts nothing");
    await expectLayout(page, "row(4 1*)", "and takes the zone");

    // Reorder inside multi-tab slot 0's own horizontal strip (slot 0 holds tabs 2, 3, 4).
    await tab(page, 4).click();
    await composer.evaluate((node) => {
      node.focus();
      node.setSelectionRange(200, 210);
    });
    // WebKit scrolls a newly focused textarea to its selection asynchronously on the next frame.
    await settle(page);
    top = await composer.evaluate((node) => {
      node.scrollTop = 90;
      return node.scrollTop;
    });
    await settle(page);
    top = await composer.evaluate((node) => node.scrollTop);
    before = await scrollers();
    await dragBeside(page, 4, 2, "left");
    assert.equal(await shown(page), "line after 0");
    await page.mouse.up();
    await expectOrder(page, "3 1 4 2", "reordered inside slot 0's strip");
    await expectLayout(page, "row(2* 1)", "panes stay under updated numbers");
    await steady("reordering inside a split slot strip");

    // Drag tab 3 (shell 4) from slot 0's strip directly into slot 1's strip (beside tab 1).
    await dragBeside(page, 3, 1, "right");
    assert.equal(await shown(page), "line after 1");
    await page.mouse.up();
    await expectOrder(page, "3 4 1 2", "moved across slot strips");
    await expectLayout(page, "row(3 2*)", "tab joined slot 1 and became active there");

    // The slot menu handle never shows a tab gap; over another slot's top bar it offers the pane's top edge.
    await page.mouse.move(...await middle(await labelOf(page, 2)));
    await page.mouse.down();
    await moveBeside(page, 3, "left");
    assert.equal(await shown(page), "zone top");
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expectOrder(page, "3 4 1 2", "a slot menu handle sorts nothing");

    const [px, py] = await middle(tab(page, 1));
    await page.mouse.move(px, py);
    await page.mouse.down();
    await page.mouse.move(px + 3, py + 2);
    await page.mouse.up();
    await expectOrder(page, "3 4 1 2", "a short press");
    await expectLayout(page, "row(3 1*)", "is a click in slot 1");
    await tab(page, 3).click();
    await expectLayout(page, "row(3* 1)", "as is one without a move");

    await expectSamePanes(page, "sorting");
    for (const n of [1, 2, 3, 4]) assert.equal(await attachments(origin, n), 1, `shell ${n} never reattached`);
    await expectNoResize(origin, "sorting");
  } finally {
    await context.close();
  }
}
async function dragOverPane(page, onto, rx, ry) {
  const box = await (await paneOf(page, onto)).boundingBox();
  await page.mouse.move(box.x + box.width * rx, box.y + box.height * ry, { steps: 8 });
}

// Escape, a page that loses the operator, and shells that end during a drag.
async function cancelling(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 4);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [4, 3, 2, 1], prefs: FULL, context: WIDE });
  try {
    await (await paneOf(page, 1)).locator(".xterm-screen").click();
    const before = await typed(origin);
    const over = async (label) => {
      assert.equal(await shown(page), "nothing", `${label}: the line goes at once`);
      assert.equal(await page.evaluate(() => document.querySelectorAll("[data-pane-drag], [data-drag-source]").length), 0, `${label}: nothing is left of the drag`);
      assert.equal(await page.locator(DRAWER).isVisible(), true, `${label}: the drawer stays open`);
    };
    for (const [label, leave] of [
      ["Escape", () => page.keyboard.press("Escape")],
      ["blur", () => page.evaluate(() => { window.dispatchEvent(new Event("blur")); })],
      ["hidden", () => page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
        document.dispatchEvent(new Event("visibilitychange"));
        delete document.visibilityState;
      })],
    ]) {
      // Also a press that did not move far enough yet to be a drag.
      for (const far of [true, false]) {
        if (far) await dragBeside(page, 2, 4, "right");
        else {
          const [x, y] = await middle(tab(page, 2));
          await page.mouse.move(x, y);
          await page.mouse.down();
          await page.mouse.move(x + 2, y);
        }
        assert.equal(await shown(page), far ? "line after 4" : "nothing", label);
        await leave();
        await over(label);
        await moveBeside(page, 1, "left");
        assert.equal(await shown(page), "nothing", `${label}: the drag does not come back`);
        await page.mouse.up();
        await settle(page);
        await expectOrder(page, "1 2 3 4", label);
        await expectLayout(page, "1*", `${label}: the release is no click`);
      }
    }
    assert.equal(await typed(origin), before, "the shell heard no Escape");
    assert.equal(await page.evaluate((key) => localStorage.getItem(key), ORDER_KEY), null, "nothing is kept");

    // Another shell ends while the hand is still: the line finds the gap below it again.
    await dragBeside(page, 4, 2, "left");
    assert.equal(await shown(page), "line after 1");
    await postControl(origin, { killEphemeral: shellName(1) });
    await until(async () => (await page.locator(TABS).count()) === 3, "shell 1 ended");
    assert.equal(await shown(page), "line after 1");
    await page.mouse.up();
    await expectOrder(page, "2 4 3", "sorted where the line was");
    // The dragged one ends.
    await dragBeside(page, 2, 3, "right");
    assert.equal(await shown(page), "line after 3");
    await postControl(origin, { killEphemeral: shellName(4) });
    await until(async () => (await page.locator(TABS).count()) === 2, "shell 4 ended");
    await over("the dragged shell ended");
    await page.mouse.up();
    await expectOrder(page, "2 3", "nothing dropped");
    await expectNoResize(origin, "cancelling");
  } finally {
    await context.close();
  }
}

async function keyboard(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 4);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [2, 1], prefs: FULL, context: WIDE });
  try {
    await watchPanes(page);
    // The shell of the focused tab, or none if the focus is elsewhere.
    const focused = async () => (await called(page))(await page.evaluate(() => document.activeElement.dataset.shellId));
    const before = await typed(origin);
    await tab(page, 1).focus();
    assert.match(await tab(page, 1).getAttribute("aria-keyshortcuts"), /Shift\+ArrowLeft Shift\+ArrowRight/);
    await page.keyboard.press("Shift+ArrowRight");
    await expectOrder(page, "2 1 3 4", "one to the right");
    assert.equal(await focused(), "1", "the focus goes with the tab");
    assert.match(await status(page), /^Moved .+ to position 2 of 4$/);
    await expectLayout(page, "2*", "the shell on screen is the same");
    await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Shift+ArrowRight");
    await expectOrder(page, "2 3 4 1", "to the end");
    await page.keyboard.press("Shift+ArrowRight");
    await expectOrder(page, "2 3 4 1", "it does not wrap");
    assert.match(await status(page), /is already last$/);
    await page.keyboard.press("Shift+ArrowLeft");
    await expectOrder(page, "2 3 1 4", "one to the left");
    assert.equal(await focused(), "1");

    // Plain arrows go from tab to tab, in the new order.
    await page.keyboard.press("ArrowRight");
    assert.equal(await focused(), "4", "a plain arrow moves the focus");
    await page.keyboard.press("ArrowRight");
    assert.equal(await focused(), "2", "and wraps");
    await page.keyboard.press("Shift+ArrowLeft");
    assert.match(await status(page), /is already first$/);
    for (const other of ["Control+Shift+ArrowRight", "Alt+Shift+ArrowRight"]) {
      await page.keyboard.press(other);
      assert.equal(await order(page), "2 3 1 4", `${other} sorts nothing`);
    }

    // A paused shell goes by its number in its notice, and so do open questions.
    await tab(page, 1).focus();
    await page.keyboard.press("ArrowRight");
    const notice = page.locator(`${DRAWER} .persea-quick-shell__pane:not([hidden]) .persea-quick-shell__pane-state > p`);
    assert.match(await notice.textContent(), /^Quick shell #2 is running/);
    await page.keyboard.press("Shift+ArrowRight");
    await expectOrder(page, "2 1 3 4", "a paused shell moves");
    assert.match(await notice.textContent(), /^Quick shell #3 is running/);
    assert.equal((await shellState(origin, 3)).liveAttachments, 0, "and stays paused");
    await page.keyboard.press("Delete");
    const question = page.locator(`${DRAWER} .persea-quick-shell__bar--warn`);
    await question.waitFor({ state: "visible" });
    assert.match(await question.textContent(), /Scrap quick shell 3 /);
    await tab(page, 3).focus();
    await page.keyboard.press("Shift+ArrowLeft");
    assert.match(await question.textContent(), /Scrap quick shell 2 /);
    await question.getByRole("button", { name: "Cancel" }).click();
    await tab(page, 3).click();
    await page.locator(KEEP).click();
    const title = page.locator(`${DRAWER} .persea-quick-shell__keep-title`);
    assert.match(await title.textContent(), /^Keep 3 /);
    await tab(page, 3).focus();
    await page.keyboard.press("Shift+ArrowLeft");
    await expectOrder(page, "2 1 3 4", "sorted under the Keep form");
    assert.match(await title.textContent(), /^Keep 2 /);
    assert.equal(await typed(origin), before, "no shell heard a key");
    await expectSamePanes(page, "sorting with keys");
    await expectNoResize(origin, "sorting with keys");
  } finally {
    await context.close();
  }
}

// Per workspace, across reloads, for new shells and in a second window.
async function kept(browser, fixture, watched) {
  const { origin } = fixture;
  const id = await seed(fixture, 2);
  await postControl(origin, { quickShells: [8, 9].map((n) => ({ name: shellName(n), workspaceScope: `ws:${id.Beta}` })) });
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [1], prefs: FULL, context: WIDE });
  const visit = async (name) => {
    await page.locator(`.ws-workspace-tab[data-ws-workspace="${name}"]`).click();
    await page.locator(`.ws-cell[data-ws-session="${name === "Beta" ? "s2" : "s1"}"][data-ws-state="live"]`).waitFor();
    if (!await page.locator(DRAWER).count()) await openQuickShell(page, OPENER);
  };
  const reload = async () => {
    await page.reload();
    await page.locator('.ws-cell[data-ws-state="live"] .xterm-rows').waitFor();
    if (!await page.locator(DRAWER).count()) await openQuickShell(page, OPENER);
  };
  const stored = async () => {
    const [scopes, call] = [await page.evaluate((key) => JSON.parse(localStorage.getItem(key))?.byScope ?? {}, ORDER_KEY), await called(page)];
    return Object.fromEntries(Object.entries(scopes).map(([scope, ids]) => [scope, ids.map(call).join("")]));
  };
  const expectStored = (alpha, beta, label) => until(async () => {
    const now = await stored();
    return now[`ws:${id.Alpha}`] === alpha && now[`ws:${id.Beta}`] === beta && Object.keys(now).length === 2 || now;
  }, label);
  try {
    await expectOrder(page, "1 2", "without an order, by age");
    await dragBeside(page, 2, 1, "left");
    await page.mouse.up();
    await expectOrder(page, "2 1", "sorted");
    await visit("Beta");
    await expectOrder(page, "8 9", "Beta has an order of its own");
    await tab(page, 1).focus();
    await page.keyboard.press("Shift+ArrowRight");
    await expectOrder(page, "9 8", "sorted in Beta");
    await visit("Alpha");
    await expectOrder(page, "2 1", "Alpha keeps its order");
    await expectStored("21", "98", "one order per workspace");
    await reload();
    await expectOrder(page, "2 1", "after a reload");

    // Another window of the workspace shows a new order without a reload.
    const other = await newWatchedPage(context, watched);
    await openWorkspace(other, origin, 1);
    await openQuickShell(other, OPENER);
    await expectOrder(other, "2 1", "the second window");
    await other.locator(TABS).nth(0).focus();
    await other.keyboard.press("Shift+ArrowRight");
    await expectOrder(other, "1 2", "sorted there");
    await expectOrder(page, "1 2", "and here");
    await other.keyboard.press("Shift+ArrowLeft");
    await expectOrder(page, "2 1", "and back");
    await other.close();

    // The server takes four. One that ended makes room, and is forgotten.
    await postControl(origin, { killEphemeral: shellName(9) });
    await reload();
    await expectStored("21", "8", "the order forgets a shell that ended");
    // A new shell goes last, although the order does not name it.
    await page.locator(NEW).click();
    await until(async () => (await page.locator(TABS).count()) === 3, "a third tab");
    await expectOrder(page, "2 1 n", "the new shell is last");
    await tab(page, 3).focus();
    await page.keyboard.press("Shift+ArrowLeft");
    await expectOrder(page, "2 n 1", "and moves like the others");
    await expectStored("2n1", "8", "under its lasting name");
    await tab(page, 1).click();
    await expectLive(page, origin, 2);
    await postControl(origin, { killEphemeral: shellName(2) });
    await until(async () => (await page.locator(TABS).count()) === 2, "shell 2 ended");
    await expectOrder(page, "n 1", "the rest keeps its order");
    await reload();
    await expectOrder(page, "n 1", "after another reload too");
    await expectStored("n1", "8", "without the shell that ended");

    // Whatever else is in the storage does no harm.
    await page.evaluate((key) => localStorage.setItem(key, '{"byScope":{"ws:x":7,"":["a"]}}'), ORDER_KEY);
    await reload();
    await expectOrder(page, "1 n", "by age again");
    await expectNoResize(origin, "keeping");
  } finally {
    await context.close();
  }
}

// A list from before the newest shell must not take that shell out of the order.
async function lateList(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 2);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [1], prefs: FULL, context: WIDE });
  try {
    const other = await newWatchedPage(context, watched);
    await openWorkspace(other, origin, 1);
    await openQuickShell(other, OPENER);
    await expectOrder(other, "1 2", "the second window");
    await settle(other);
    const held = await holdNextAnswer(other, "/api/ephemeral-shells");
    await other.evaluate(() => { window.dispatchEvent(new Event("online")); });
    await held.asked;
    await page.locator(NEW).click();
    await expectOrder(page, "1 2 n", "a new shell");
    await tab(page, 3).focus();
    await page.keyboard.press("Shift+ArrowLeft");
    await expectOrder(page, "1 n 2", "sorted");
    await held.release();
    await expectOrder(other, "1 n 2", "the second window asks again");
    await settle(page);
    assert.equal(await order(page), "1 n 2", "and the first one keeps its order");
    const stored = () => page.evaluate((key) => Object.values(JSON.parse(localStorage.getItem(key)).byScope)[0].length, ORDER_KEY);
    assert.equal(await stored(), 3, "nothing was forgotten");

    // Sorted in this window meanwhile: the list cannot tell either, and the next one does.
    await other.close();
    await postControl(origin, { killEphemeral: shellName(2) });
    const own = await holdNextAnswer(page, "/api/ephemeral-shells");
    await page.evaluate(() => { window.dispatchEvent(new Event("online")); });
    await own.asked;
    await tab(page, 1).focus();
    await page.keyboard.press("Shift+ArrowRight");
    await expectOrder(page, "n 1 gone", "sorted while the list is on its way");
    await own.release();
    await expectOrder(page, "n 1", "without the shell that ended");
    await until(async () => await stored() === 2 || await stored(), "the next list forgets it");
  } finally {
    await context.close();
  }
}

// From right to left the first tab is the rightmost, for the hand and for the arrows.
async function rightToLeft(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 9);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [1], prefs: { dock: "right", rightPct: 45 } });
  try {
    await page.locator(DRAWER).evaluate((node) => { node.dir = "rtl"; });
    const box = (n) => page.locator(`${DRAWER} .persea-quick-shell__tab-item`).nth(n - 1).boundingBox();
    assert.ok((await box(1)).x > (await box(2)).x, "the strip runs from right to left");
    await dragBeside(page, 1, 2, "left");
    const [line, second, third] = [await page.locator(GAP).boundingBox(), await box(2), await box(3)];
    const x = line.x + line.width / 2;
    assert.ok(x <= second.x + 1 && x >= third.x + third.width - 1, `the line is between 2 and 3 (${x})`);
    await page.mouse.up();
    await expectOrder(page, "2 1 3 4 5 6 7 8 9", "behind its neighbour");
    // Beyond what the strip shows.
    const strip = page.locator(`${DRAWER} .persea-quick-shell__tablist`);
    const view = await strip.boundingBox();
    const left = () => strip.evaluate((node) => node.scrollWidth - node.clientWidth - Math.abs(node.scrollLeft));
    assert.ok(await left() > 100, "the strip scrolls");
    await page.mouse.move(...await middle(tab(page, 1)));
    await page.mouse.down();
    await page.mouse.move(view.x + 6, view.y + view.height / 2, { steps: 6 });
    await until(async () => await left() < 1 || await left(), "scrolled to the end");
    const end = await page.locator(GAP).boundingBox();
    assert.ok(Math.abs(end.x - (await box(9)).x) <= 6, "the line is at the far end");
    await page.mouse.up();
    await expectOrder(page, "1 3 4 5 6 7 8 9 2", "to the far end");

    await tab(page, 1).focus();
    await page.keyboard.press("Shift+ArrowLeft");
    await expectOrder(page, "3 1 4 5 6 7 8 9 2", "one to the left is one further");
    await page.keyboard.press("Shift+ArrowRight");
    await expectOrder(page, "1 3 4 5 6 7 8 9 2", "and back");
    await page.keyboard.press("ArrowLeft");
    assert.equal(await page.evaluate((selector) => [...document.querySelectorAll(selector)].indexOf(document.activeElement), TABS), 1, "a plain arrow goes the same way");
    await expectNoResize(origin, "right to left");
  } finally {
    await context.close();
  }
}

// More tabs than the strip shows: it scrolls below a drag, and below a finger.
async function longStrip(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 9);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [1], prefs: { dock: "right", rightPct: 45 } });
  try {
    const strip = page.locator(`${DRAWER} .persea-quick-shell__tablist`);
    const at = () => strip.evaluate((node) => [node.scrollLeft, node.scrollWidth - node.clientWidth]);
    const [start, most] = await at();
    assert.ok(start < 1 && most > 100, `the strip scrolls (${start} of ${most})`);
    const box = await strip.boundingBox();
    const y = box.y + box.height / 2;
    await page.mouse.move(...await middle(tab(page, 1)));
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 6, y, { steps: 6 });
    await until(async () => { const [now, end] = await at(); return end - now < 1 || now; }, "scrolled to the end");
    const line = await page.locator(GAP).boundingBox();
    assert.ok(line.x >= box.x - 6 && line.x + line.width <= box.x + box.width + 6, "the line stays in the strip");
    await page.mouse.up();
    await expectOrder(page, "2 3 4 5 6 7 8 9 1", "to the far end");
    const moved = await tab(page, 9).boundingBox();
    assert.ok(moved.x >= box.x - 1 && moved.x + moved.width <= box.x + box.width + 40, "the moved tab is in view");

    // The strip can move on its own while the hand is still.
    await page.mouse.move(...await middle(tab(page, 9)));
    await page.mouse.down();
    await page.mouse.move(box.x + 6, y, { steps: 6 });
    await until(async () => (await at())[0] < 1 || await at(), "scrolled back");
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expectOrder(page, "2 3 4 5 6 7 8 9 1", "ended while it scrolls");
  } finally {
    await context.close();
  }

  const touch = await openDrawer(browser, watched, origin, { attach: [1], prefs: { dock: "bottom", bottomPct: 60 }, context: TABLET });
  try {
    const page = touch.page;
    assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), true);
    const dragged = await tab(page, 2).evaluate((node) => {
      const { left, top } = node.getBoundingClientRect();
      const send = (type, on, x) => on.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, isPrimary: true, pointerId: 9, pointerType: "touch", button: type === "pointermove" ? -1 : 0, buttons: 1, clientX: x, clientY: top + 5 }));
      send("pointerdown", node, left + 5);
      const free = send("pointermove", window, left + 200);
      const marked = document.querySelector(".persea-quick-shell").hasAttribute("data-pane-drag") || !document.querySelector(".persea-quick-shell__tab-gap").hidden;
      send("pointerup", window, left + 200);
      return { free, marked, pans: getComputedStyle(node).touchAction };
    });
    assert.deepEqual([dragged.free, dragged.marked], [true, false], "a finger drags no tab");
    assert.notEqual(dragged.pans, "none", "and may scroll the strip");
    await tab(page, 2).tap();
    await expectLive(page, origin, 2);
    await until(async () => await tab(page, 2).getAttribute("aria-selected") === "true", "a tap still selects");
    await expectOrder(page, "1 2 3 4 5 6 7 8 9", "no order on this device");
    await expectNoResize(origin, "a long strip");
  } finally {
    await touch.context.close();
  }
}

// Split-view tab-order regressions (Findings #4 & #5):
// - Cross-window storage tab-order sync reconciles split slot strips immediately.
// - A refresh arriving while holding a tab over its own slot position never silently reorders.
async function splitOrderAndHeldDrag(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, 4);
  const { context, page } = await openDrawer(browser, watched, origin, { attach: [4, 3, 2, 1], prefs: FULL, context: WIDE });
  try {
    await page.locator(SPLIT).click();
    await expectLayout(page, "column(1 2*)", "split with slot 0=[1], slot 1=[2,3,4]");
    // Reorder tabs from a second window -> split window receives storage event and reconciles slot strips immediately.
    const page2 = await newWatchedPage(context, watched);
    try {
      await openWorkspace(page2, origin, 1);
      await openQuickShell(page2, OPENER);
      await dragBeside(page2, 4, 2, "left");
      await page2.mouse.up();
      await expectOrder(page2, "1 4 2 3", "second window reordered tabs");
    } finally {
      await page2.close();
    }
    await expectOrder(page, "1 4 2 3", "split window reconciled slot strip order from storage event");

    const stripOrder = async (slotIdx) => {
      const call = await called(page);
      const ids = await page.locator(`.persea-quick-shell__slot-bar[data-slot="${slotIdx}"] .persea-quick-shell__tab-item > button[role="tab"]`)
        .evaluateAll((nodes) => nodes.map((n) => n.dataset.shellId));
      return ids.map(call).join(" ");
    };
    assert.equal(await stripOrder(0), "1", "slot 0 DOM strip holds shell 1");
    assert.equal(await stripOrder(1), "4 2 3", "slot 1 DOM strip reconciled order 4 2 3");

    // Hold tab 2 (currently shell 4 in slot 1=[4,2,3]) over its OWN position while an explicit discovery refresh runs ->
    // wait for the refreshed agent label to appear while still held, then release: order & DOM strips must stay unchanged.
    const slot1Tabs = () => page.locator('.persea-quick-shell__slot-bar[data-slot="1"] .persea-quick-shell__tab-item');
    const firstInSlot1 = await slot1Tabs().first().boundingBox();
    await page.mouse.move(firstInSlot1.x + firstInSlot1.width / 2, firstInSlot1.y + firstInSlot1.height / 2);
    await page.mouse.down();
    await page.mouse.move(firstInSlot1.x + firstInSlot1.width / 2 + 8, firstInSlot1.y + firstInSlot1.height / 2, { steps: 4 });
    await postControl(origin, { agents: { [shellName(4)]: agent(4, "working") } });
    await page.evaluate(() => {
      const bc = new BroadcastChannel("persea-quick-shell-sync-v1");
      bc.postMessage({ type: "changed", senderId: "external-refresh-probe" });
      bc.close();
    });
    await until(async () => {
      const text = await slot1Tabs().first().textContent();
      return /Agent 4/.test(text || "") || text;
    }, "explicit discovery refresh updated shell 4 label while pointer was held");
    await page.mouse.up();
    await settle(page);
    await expectOrder(page, "1 4 2 3", "refresh while holding a tab over its own slot position never reorders");
    assert.equal(await stripOrder(0), "1", "slot 0 DOM strip unchanged after held refresh");
    assert.equal(await stripOrder(1), "4 2 3", "slot 1 DOM strip unchanged after held refresh");
    await expectNoResize(origin, "split order and held drag");
  } finally {
    await context.close();
  }
}

runCases("quick-shell tab order", {
  "dragging tabs": dragging,
  "cancelling": cancelling,
  "keyboard": keyboard,
  "kept": kept,
  "late list": lateList,
  "long strip": longStrip,
  "right to left": rightToLeft,
  "split order and held drag": splitOrderAndHeldDrag,
}).catch((error) => {
  console.error(error);
  process.exit(1);
});
