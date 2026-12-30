"use strict";
// Shared by the Quick Shell split, arrange and tab order suites.

const assert = require("node:assert/strict");
const path = require("node:path");
const { startWorkspaceFixture } = require("./workspace_fixture.cjs");
const { agent, launchBrowser, leaf, openPage, openQuickShell, openWorkspace, postControl, readState } = require("./workspace_browser_helpers.cjs");

const UI = process.env.PERSEA_UI_DIR || path.resolve(__dirname, "..");
const ENGINE = process.env.PERSEA_QUICK_SHELL_SPLIT_ENGINE || process.env.PERSEA_QUICK_SHELL_ARRANGE_ENGINE || process.env.PERSEA_QUICK_SHELL_TAB_ORDER_ENGINE || "chromium";
const DESKTOP = { viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" };
const WIDE = { viewport: { width: 1600, height: 1000 }, reducedMotion: "reduce" };
const TABLET = { viewport: { width: 1180, height: 1100 }, hasTouch: true, isMobile: ENGINE !== "firefox", reducedMotion: "reduce" };
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: ENGINE !== "firefox", deviceScaleFactor: 2 };
const THEMES = ["default", "persea-midnight", "rose-pine", "rose-pine-dawn", "solarized-dark", "gruvbox-dark", "one-dark", "dracula", "catppuccin-mocha"];
const DOCKS = { left: "column", right: "column", top: "row", bottom: "row" };
const PREFS = "persea-quick-shell-prefs-v1";
const OPENER = "button.ws-workspace-quick-shell";
const DRAWER = '.persea-quick-shell[data-open="true"]';
const HEADER = `${DRAWER} .persea-quick-shell__header`;
const SPLIT = `${HEADER} .persea-quick-shell__btn--split`;
const MINIMIZE = `${HEADER} .persea-quick-shell__btn--minimize`;
const KEEP = `${HEADER} .persea-quick-shell__btn--keep`;
const NEW = `${HEADER} .persea-quick-shell__btn--new`;
const DIVIDER = `${DRAWER} .persea-quick-shell__divider`;
const PANE_MENU = ".persea-quick-shell__pane-menu:popover-open";
const ATTACH = `${DRAWER} .persea-quick-shell__btn--attach`;
const shellName = (n) => `persea-ephem-${String(n).repeat(16)}`;
const TABS = `${DRAWER} button.persea-quick-shell__tab[role="tab"]`;
const slotPane = (slot) => `${DRAWER} .persea-quick-shell__pane[data-slot="${slot}"]`;
const slotBar = (slot) => `${DRAWER} .persea-quick-shell__slot-bar[data-slot="${slot}"]`;
const slotLabel = (slot) => `${slotBar(slot)} .persea-quick-shell__slot-menu`;
const slotTabs = (slot) => `${slotBar(slot)} .persea-quick-shell__slot-tablist button[role="tab"]`;
const tab = (page, n) => page.locator(`${DRAWER} .persea-quick-shell__tab-item[data-tab-index="${n}"] > button[role="tab"]`);
const scrap = (page, n) => page.locator(`${DRAWER} .persea-quick-shell__tab-item[data-tab-index="${n}"] > .persea-quick-shell__tab-scrap`);

// Presses a pane's label and chooses from its menu.
async function arrange(page, slot, choice) {
  await page.locator(slotLabel(slot)).click();
  await page.locator(`${PANE_MENU} [role="menuitem"], ${PANE_MENU} [role="menuitemradio"]`, { has: page.locator(`text=${JSON.stringify(choice)}`) }).click();
  await page.locator(PANE_MENU).waitFor({ state: "detached" }).catch(() => undefined);
}

// Workspace Alpha holds s1 and `count` quick shells; Beta holds s2.
async function seed(fixture, count, patch = {}) {
  const { origin } = fixture;
  await postControl(origin, { reset: true, sessions: ["s1", "s2"], canCreateEphemeral: true });
  await postControl(origin, { workspace: { name: "Beta", tree: leaf("s2") } });
  await postControl(origin, { workspace: { name: "Alpha", tree: leaf("s1") } });
  const id = Object.fromEntries((await readState(origin)).workspaces.map((record) => [record.name, record.workspace_id]));
  await postControl(origin, {
    agents: { s1: agent(1, "working") },
    quickShells: Array.from({ length: count }, (_, index) => ({ name: shellName(index + 1), workspaceScope: `ws:${id.Alpha}`, ...patch })),
  });
  return id;
}

// Opens Alpha and its drawer. Every shell in `attach` is live afterwards, and
// the last one is active.
async function openDrawer(browser, watched, origin, { attach = [1], prefs = {}, context: options = DESKTOP } = {}) {
  const opened = await openPage(browser, options, watched);
  const { page } = opened;
  // Only for the first load, so that a reload shows what the product saved.
  await page.addInitScript(([key, value]) => { if (localStorage.getItem(key) === null) localStorage.setItem(key, value); },
    [PREFS, JSON.stringify({ dock: "right", bottomPct: 60, rightPct: 60, ...prefs })]);
  await openWorkspace(page, origin, 1);
  if (attach.length > 0) {
    await openQuickShell(page, OPENER);
    for (const n of attach) {
      await tab(page, n).click();
      await expectLive(page, origin, n);
    }
  }
  return opened;
}

// The dock buttons sit in the header, or in the Layout menu of a narrow one.
async function dockTo(page, dock) {
  const inHeader = page.locator(`${HEADER} [data-dock-target="${dock}"]`);
  if (await inHeader.isVisible()) await inHeader.click();
  else {
    await page.locator(`${HEADER} .persea-quick-shell__btn--layout`).click();
    await page.locator(`.persea-quick-shell [data-dock-target="${dock}"]:visible`).click();
  }
  await page.locator(`.persea-quick-shell[data-dock="${dock}"]`).waitFor({ state: "attached" });
}

const shellState = async (origin, n) => (await readState(origin)).ephemeralShells.find((shell) => shell.name === shellName(n));

async function until(check, label, timeout = 6000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value === true) return;
    if (Date.now() > end) throw new Error(`${label}: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
}

async function expectLive(page, origin, n) {
  await page.locator(`${DRAWER} .persea-quick-shell__pane:not([hidden]) .xterm-rows`, { hasText: shellName(n) }).waitFor();
  await until(async () => (await shellState(origin, n))?.liveAttachments === 1 || await shellState(origin, n), `shell ${n} attached`);
}

const settle = (page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 60)))));

// What is on screen: tab numbers in slot order, and which one is active.
const view = (page) => page.evaluate(() => {
  const drawer = document.querySelector(".persea-quick-shell");
  const tabs = [...drawer.querySelectorAll('button.persea-quick-shell__tab[role="tab"]')];
  const number = (pane) => {
    const button = tabs.find((candidate) => candidate.getAttribute("aria-controls") === pane.id);
    return Number(button?.closest(".persea-quick-shell__tab-item")?.dataset.tabIndex ?? 0);
  };
  const panes = [...drawer.querySelectorAll(".persea-quick-shell__pane")].filter((pane) => pane.getClientRects().length > 0);
  const place = (pane) => { const box = pane.getBoundingClientRect(); return box.top + box.left; };
  const activeItem = drawer.querySelector('.persea-quick-shell__tab-item[data-active="true"]');
  return {
    shown: panes.sort((a, b) => place(a) - place(b)).map(number),
    active: Number(activeItem?.dataset.tabIndex ?? 0),
  };
});
const expectView = (page, shown, active, label) => until(async () => {
  const now = await view(page);
  return JSON.stringify(now) === JSON.stringify({ shown, active }) || now;
}, `${label}: expected ${JSON.stringify({ shown, active })}`);

// No request to change a tmux size left the page.
async function expectNoResize(origin, label) {
  const state = await readState(origin);
  assert.equal(state.counters.refits, 0, `${label}: no refit`);
  assert.deepEqual(state.attachments.flatMap((item) => item.frames.filter((frame) => frame.startsWith("RESIZE"))), [], `${label}: no resize frame`);
  assert.ok(state.attachments.every((item) => !item.resizes), `${label}: tmux keeps its size`);
}

const isXtermQueueWarning = (line) => line.startsWith("warning: task queue exceeded allotted deadline");

// Takes the lines about answers that a case provoked on purpose off the list.
function expectRefused(watched, status) {
  const own = (line) => line.startsWith(`${status} /api/ephemeral-shells`) || /Failed to load resource/.test(line);
  assert.ok(watched.some(own), `a ${status} answer was provoked`);
  assert.deepEqual(watched.splice(0).filter((line) => !own(line) && !isXtermQueueWarning(line)), []);
}

const centre = async (page, selector) => {
  const box = await page.locator(selector).boundingBox();
  return [box.x + box.width / 2, box.y + box.height / 2];
};

// Contrast as painted: colours are composited over every ancestor's background.
const installColours = (page) => page.addInitScript(() => {
  const parse = (value) => {
    const parts = (value.match(/-?[\d.]+(?:e-?\d+)?/g) || []).map(Number);
    const scale = value.startsWith("color(srgb") ? 255 : 1;
    return { rgb: parts.slice(0, 3).map((part) => part * scale), alpha: parts[3] ?? 1 };
  };
  const over = (top, under) => top.rgb.map((part, index) => part * top.alpha + under[index] * (1 - top.alpha));
  const luminance = (rgb) => {
    const [r, g, b] = rgb.map((part) => { const s = part / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const backdrop = (node) => {
    const chain = [];
    for (let at = node; at; at = at.parentElement) chain.push(parse(getComputedStyle(at).backgroundColor));
    return chain.reverse().reduce((under, layer) => over(layer, under), [255, 255, 255]);
  };
  const ratio = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
  window.partOf = (node) => (node?.getAttribute("class") ?? "").split(" ").filter((name) => name.startsWith("persea-quick-shell__")).pop() ?? node?.tagName;
  window.contrastOf = (node, property = "color", behind = node, pseudo = null) => {
    const under = backdrop(behind);
    return ratio(over(parse(getComputedStyle(node, pseudo)[property]), under), under);
  };
});

async function expectPopoverInside(page, slot, label) {
  await page.locator(`${slotPane(slot)} .persea-unified-toolbar button[aria-controls^="persea-unified-view-"]`).click();
  const popover = page.locator(`${slotPane(slot)} .persea-unified-view-popover`);
  await popover.waitFor({ state: "visible" });
  const [outer, inner] = [await page.locator(slotPane(slot)).boundingBox(), await popover.boundingBox()];
  assert.ok(inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height,
    `${label}: View popover in slot ${slot} ${JSON.stringify({ outer, inner })}`);
  const bar = await page.locator(`${slotPane(slot)} .persea-unified-toolbar`).boundingBox();
  assert.ok(inner.y >= bar.y + bar.height - 2, `${label}: the toolbar of slot ${slot} stays visible ${JSON.stringify({ bar, inner })}`);
  // Nothing cuts it off, and what does not fit scrolls.
  assert.equal(await popover.evaluate((node) => {
    const { left, bottom, height } = node.getBoundingClientRect();
    const last = node.contains(document.elementFromPoint(left + 20, bottom - 4));
    return last && height >= 60 && (node.scrollHeight <= node.clientHeight + 1 || getComputedStyle(node).overflowY === "auto") || height;
  }), true, `${label}: View popover in slot ${slot} is usable`);
  await page.keyboard.press("Escape");
  await popover.waitFor({ state: "hidden" });
}

// The first text row that is fully visible in a shell, and whether the shell
// shows its last row.
const reading = (page, n) => page.evaluate((number) => {
  const button = document.querySelector(`.persea-quick-shell__tab-item[data-tab-index="${number}"] > button[role="tab"]`);
  const scroller = document.getElementById(button.getAttribute("aria-controls")).querySelector(".persea-unified-scroll");
  const top = scroller.getBoundingClientRect().top;
  const rows = [...scroller.querySelectorAll(".xterm-rows > div, .persea-unified-history__row")]
    .map((row) => ({ at: row.getBoundingClientRect().top, text: row.textContent.trim() }))
    .filter((row) => row.at >= top - 1 && /^line \d+$/.test(row.text)).sort((a, b) => a.at - b.at);
  return { row: Number(rows[0]?.text.slice(5) ?? -1), tail: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 4 };
}, n);

const DROP = `${DRAWER} .persea-quick-shell__drop`;
const FULL = { rightPct: 85, bottomPct: 80 };

// The arrangement as painted, as nested rows and columns of tab numbers, with
// the active shell marked. Fails where panes overlap or leave a gap.
const layout = (page) => page.evaluate(() => {
  const drawer = document.querySelector(".persea-quick-shell");
  const tabs = [...drawer.querySelectorAll('button.persea-quick-shell__tab[role="tab"]')];
  const panes = [...drawer.querySelectorAll(".persea-quick-shell__pane")].filter((pane) => pane.getClientRects().length > 0).map((pane) => {
    const { left, top, right, bottom } = pane.getBoundingClientRect();
    const button = tabs.find((candidate) => candidate.getAttribute("aria-controls") === pane.id);
    const item = button?.closest(".persea-quick-shell__tab-item");
    const index = Number(item?.dataset.tabIndex ?? 0);
    return { name: `${index}${item?.dataset.active === "true" ? "*" : ""}`, left, top, right, bottom };
  });
  const read = (group) => {
    if (group.length === 1) return group[0].name;
    for (const [word, start, end] of [["row", "left", "right"], ["column", "top", "bottom"]]) {
      const parts = [];
      let edge;
      for (const pane of [...group].sort((a, b) => a[start] - b[start])) {
        if (edge === undefined || pane[start] >= edge + 7) parts.push([pane]);
        else parts.at(-1).push(pane);
        if (parts.at(-1).length === 1 && edge !== undefined && Math.abs(pane[start] - edge - 8) > 0.6) return `gap of ${pane[start] - edge}px`;
        edge = Math.max(edge ?? 0, pane[end]);
      }
      if (parts.length > 1) return `${word}(${parts.map(read).join(" ")})`;
    }
    return "overlap";
  };
  return read(panes);
});
const expectLayout = (page, expected, label) => until(async () => {
  const now = await layout(page);
  return now === expected || now;
}, `${label}: expected ${expected}`);

const paneOf = (page, n) => tab(page, n).getAttribute("aria-controls").then((id) => page.locator(`#${id}`));
const labelOf = async (page, n) => {
  const slotId = await (await paneOf(page, n)).getAttribute("data-slot-id");
  return page.locator(`${DRAWER} .persea-quick-shell__slot-bar[data-slot-id="${slotId}"] .persea-quick-shell__slot-menu`);
};
const middle = async (locator) => { const box = await locator.boundingBox(); return [box.x + box.width / 2, box.y + box.height / 2]; };
const POINTS = { left: [0.08, 0.5], right: [0.92, 0.5], top: [0.5, 0.14], bottom: [0.5, 0.92], center: [0.5, 0.5] };

// Presses on a tab or a label and moves over a zone of shell `onto`. The caller
// releases.
async function dragOver(page, source, onto, zone) {
  await source.scrollIntoViewIfNeeded();
  await page.mouse.move(...await middle(source));
  await page.mouse.down();
  const box = await (await paneOf(page, onto)).boundingBox();
  const [rx, ry] = POINTS[zone];
  await page.mouse.move(box.x + box.width * rx, box.y + box.height * ry, { steps: 6 });
}
async function drop(page, source, onto, zone) {
  await dragOver(page, source, onto, zone);
  assert.equal(await page.locator(DROP).getAttribute("data-zone"), zone, `preview at ${zone} of ${onto}`);
  await page.mouse.up();
  assert.equal(await page.locator(DROP).isVisible(), false, "the preview goes with the release");
}

// The label beside the pointer: the shell, and what a release does or why nothing.
const ghost = (page) => page.locator(`${DRAWER} .persea-quick-shell__ghost`).evaluate((node) => (node.hidden ? null : [...node.children].map((line) => line.textContent)));
const refused = (page) => page.locator(DROP).evaluate((node) => node.hasAttribute("data-refused"));

// A drag that an edge does not take: it says why, and a release changes nothing.
async function expectNoDrop(page, source, onto, zone, reason) {
  const before = await layout(page);
  await dragOver(page, source, onto, zone);
  assert.equal(await page.locator(DROP).isVisible(), true, `${zone} of ${onto} shows drop overlay`);
  assert.deepEqual([await page.locator(DROP).getAttribute("data-zone"), await refused(page), (await ghost(page))?.[1]], [zone, true, reason], `${zone} of ${onto} is refused`);
  assert.equal(await page.locator(`${DROP} .persea-quick-shell__drop-preview`).evaluate((node) => getComputedStyle(node).borderTopStyle), "dashed", "the preview looks refused");
  await page.mouse.up();
  await settle(page);
  assert.equal(await layout(page), before, `${reason}: nothing changes`);
}

// A point of a slot's bar that belongs to no button.
const freeBar = (page, n) => paneOf(page, n).then((pane) => pane.evaluate((node) => {
  const slot = node.dataset.slot;
  const bar = document.querySelector(`.persea-quick-shell__slot-bar[data-slot="${slot}"]`);
  const strip = bar.querySelector(".persea-quick-shell__slot-strip").getBoundingClientRect();
  const menu = bar.querySelector(".persea-quick-shell__slot-menu").getBoundingClientRect();
  return [(menu.right + strip.right) / 2, strip.top + strip.height / 2];
}));

// Marks every pane and its place in the document, to find out later whether a
// pane was moved, or built again.
async function watchPanes(page) {
  await page.evaluate(() => {
    const host = document.querySelector(".persea-quick-shell__terminal-host");
    window.paneNodes = [...host.querySelectorAll(".persea-quick-shell__pane")];
    window.paneMoves = [];
    new MutationObserver((records) => {
      for (const record of records) for (const node of [...record.addedNodes, ...record.removedNodes]) {
        if (node.classList?.contains("persea-quick-shell__pane") || node.querySelector?.(".xterm")) window.paneMoves.push(node.id || node.className);
      }
    }).observe(host, { childList: true, subtree: true });
  });
}
async function expectSamePanes(page, label) {
  assert.deepEqual(await page.evaluate(() => {
    const now = [...document.querySelectorAll(".persea-quick-shell__terminal-host > .persea-quick-shell__pane")];
    return { same: now.length === window.paneNodes.length && now.every((node, index) => node === window.paneNodes[index]), moves: window.paneMoves };
  }), { same: true, moves: [] }, `${label}: every pane stays where it is in the document`);
}
const attachments = async (origin, n) => (await readState(origin)).attachments.filter((item) => item.session === shellName(n)).length;

// Runs the cases in lanes. Each lane has a fixture of its own and takes the next
// case when it is free.
async function runCases(title, all) {
  const browser = await launchBrowser(ENGINE);
  const only = process.env.PERSEA_ONLY_CASE;
  const cases = Object.entries(all).filter(([name]) => !only || name.includes(only));
  const lane = async () => {
    const fixture = await startWorkspaceFixture(UI, { tls: ENGINE === "webkit", playwrightScreenshotStyle: true });
    try {
      for (let next = cases.shift(); next; next = cases.shift()) {
        const [name, run] = next;
        const watched = [];
        await run(browser, fixture, watched).catch((error) => { throw new Error(`${name}: ${error.message}`, { cause: error }); });
        // xterm.js notes slow frames of a loaded machine, as in other suites.
        const reported = watched.filter((line) => !isXtermQueueWarning(line));
        assert.deepEqual(reported, [], `${name}: console, page errors and failed requests`);
        console.log(`ok - ${name}`);
      }
    } finally {
      await fixture.close();
    }
  };
  const laneCount = Math.max(1, Math.min(4, Number(process.env.PERSEA_QUICK_SHELL_LANES) || 4));
  try {
    await Promise.all(Array.from({ length: laneCount }, () => lane()));
  } finally {
    await browser.close();
  }
  console.log(`${title} passed (${ENGINE})`);
}

module.exports = {
  ATTACH, DESKTOP, DIVIDER, DOCKS, DRAWER, DROP, ENGINE, FULL, HEADER, KEEP, MINIMIZE, NEW, OPENER, PANE_MENU, PHONE, PREFS, SPLIT, TABLET, TABS, THEMES, UI, WIDE,
  arrange, attachments, centre, dockTo, dragOver, drop, expectLayout, expectLive, expectNoDrop, expectNoResize, expectPopoverInside, expectRefused, expectSamePanes,
  expectView, freeBar, ghost, installColours, labelOf, layout, middle, openDrawer, paneOf, reading, refused, runCases, scrap, seed, settle, shellName, shellState, slotBar, slotLabel,
  slotPane, slotTabs, tab, until, view, watchPanes,
};
