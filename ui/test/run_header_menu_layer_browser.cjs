"use strict";
// Every header menu must paint above, and take input before, an open Quick
// Shell, Notes or Files drawer: in a workspace, in a standalone terminal, on
// touch and at phone sizes. Dismissal, focus and placement must not change.

const assert = require("node:assert/strict");
const path = require("node:path");
const { startWorkspaceFixture } = require("./workspace_fixture.cjs");
const { agent, launchBrowser, leaf, openPage, openQuickShell, openStandalone, openWorkspace, postControl } = require("./workspace_browser_helpers.cjs");

const UI = process.env.PERSEA_UI_DIR || path.resolve(__dirname, "..");
const ENGINE = process.env.PERSEA_HEADER_MENU_ENGINE || "chromium";
const QUICK_SHELL_PREFS = "persea-quick-shell-prefs-v1";

async function seed(fixture) {
  await postControl(fixture.origin, {
    reset: true,
    sessions: ["s1", "s2", "s3"],
    usageGauge: true,
    fileBrowserRealms: ["local"],
    fileBrowserData: { local: { roots: [{ label: "project", path: "/srv/project" }], entries: { "/srv/project": {
      stat: { root_label: "project", root_path: "/srv/project", path: "/srv/project", rel_path: "", name: "project", kind: "dir", size: 0, mod_time: "2026-01-01T00:00:00Z" },
      list: { root_label: "project", root_path: "/srv/project", path: "/srv/project", parent_path: "", truncated: false, entries: [] },
    } } } },
    noteRealms: ["local"],
    canCreateEphemeral: true,
    preferences: { theme: "default", revision: 1, stored: true, available: true },
    workspace: { name: "Alpha", tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("s1"), leaf("s2")] } },
  });
  await postControl(fixture.origin, { workspace: { name: "Beta", tree: leaf("s3") } });
  await postControl(fixture.origin, { agents: { s1: agent(1, "working"), s2: agent(2, "attention"), s3: agent(3, "idle") } });
}

// Samples a grid across the menu. Each point must hit the menu itself, which
// proves both paint order and input order.
async function inspectMenu(page, selector) {
  return page.evaluate((sel) => {
    const menu = document.querySelector(sel);
    if (!(menu instanceof HTMLElement) || menu.hidden) return { open: false };
    const rect = menu.getBoundingClientRect();
    const misses = [];
    // Start inside the rounded corners, which belong to whatever is behind.
    const [insetX, insetY] = [10, 3];
    for (const fx of [0, 0.25, 0.5, 0.75, 1]) {
      for (const fy of [0, 0.25, 0.5, 0.75, 1]) {
        const x = rect.left + insetX + (rect.width - 2 * insetX) * fx;
        const y = rect.top + insetY + (rect.height - 2 * insetY) * fy;
        const hit = document.elementFromPoint(x, y);
        if (!hit || !menu.contains(hit)) misses.push(`${Math.round(x)},${Math.round(y)} -> ${hit ? hit.className || hit.tagName : "nothing"}`);
      }
    }
    const overlaps = [...document.querySelectorAll('.persea-quick-shell[data-open="true"], .persea-docked-drawer[data-open="true"]')].some((drawer) => {
      const d = drawer.getBoundingClientRect();
      return Math.min(d.right, rect.right) - Math.max(d.left, rect.left) > 4 && Math.min(d.bottom, rect.bottom) - Math.max(d.top, rect.top) > 4;
    });
    const style = getComputedStyle(menu);
    return {
      open: true, misses, overlaps,
      rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height },
      inViewport: rect.left >= -0.5 && rect.top >= -0.5 && rect.right <= innerWidth + 0.5 && rect.bottom <= innerHeight + 0.5,
      topLayer: menu.matches(":popover-open"),
      background: style.backgroundColor, color: style.color, borderTop: style.borderTopWidth,
    };
  }, selector);
}

function assertOnTop(state, label) {
  assert.equal(state.open, true, `${label}: menu did not open`);
  assert.deepEqual(state.misses, [], `${label}: something paints above the menu`);
  assert.equal(state.inViewport, true, `${label}: menu leaves the viewport ${JSON.stringify(state.rect)}`);
  assert.ok(state.rect.width >= 120 && state.rect.height >= 24, `${label}: menu collapsed ${JSON.stringify(state.rect)}`);
  assert.doesNotMatch(state.background, /^(transparent|rgba\(.*, 0\))$/, `${label}: menu lost its background`);
  assert.notEqual(state.background, state.color, `${label}: menu text has no contrast`);
}

// The first match a pointer can actually reach: a left dock covers pane 1.
async function clickReachable(page, selector) {
  const index = await page.evaluate((sel) => [...document.querySelectorAll(sel)].findIndex((node) => {
    const r = node.getBoundingClientRect();
    if (r.width === 0) return false;
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return hit !== null && (node === hit || node.contains(hit));
  }), selector);
  if (index < 0) return undefined;
  const node = page.locator(selector).nth(index);
  await node.click();
  return node;
}

const PANE_MENUS = [
  { name: "view", trigger: "button.persea-unified-view-disclosure", menu: ".persea-unified-view-popover:not([hidden])", restores: false },
  { name: "identity", trigger: "button.persea-unified-tag", menu: ".persea-unified-identity__details:not([hidden])", restores: true },
  { name: "sheet", trigger: "button.persea-unified-quick-actions", menu: ".persea-unified-sheet:not([hidden])", restores: false },
];
const WORKSPACE_MENUS = [
  { name: "agents", trigger: "button.ws-workspace-agents", menu: ".persea-agents-menu:not([hidden])", restores: true },
  { name: "switcher", trigger: "button.ws-workspace-switcher__trigger", menu: ".ws-workspace-switcher__menu:not([hidden])", restores: true },
  { name: "editor", trigger: "button.ws-workspace-edit", menu: ".ws-editor:not([hidden])", restores: true },
  ...PANE_MENUS.map((entry) => ({ ...entry, trigger: `.ws-cell ${entry.trigger}` })),
];
const STANDALONE_MENUS = [
  { name: "agents", trigger: "button.persea-unified-agents", menu: ".persea-agents-menu:not([hidden])", restores: true },
  ...PANE_MENUS,
];

async function exerciseMenus(page, menus, label, overlapped) {
  for (const entry of menus) {
    const where = `${label} ${entry.name}`;
    const trigger = await clickReachable(page, entry.trigger);
    if (!trigger) continue;
    await page.locator(entry.menu).first().waitFor({ state: "visible" });
    await page.waitForTimeout(60);
    const state = await inspectMenu(page, entry.menu);
    assertOnTop(state, where);
    if (state.overlaps) overlapped.add(entry.name);
    if (entry.name === "editor") await page.locator(".ws-editor").focus();
    await page.keyboard.press("Escape");
    await page.waitForFunction((sel) => document.querySelector(sel) === null, entry.menu);
    if (entry.restores) {
      assert.equal(await trigger.evaluate((node) => node === document.activeElement || node.contains(document.activeElement)), true,
        `${where}: Escape must return focus to its trigger`);
    }
    const leftover = await page.evaluate((sel) => {
      const menu = document.querySelector(sel.replace(":not([hidden])", ""));
      return { style: menu?.getAttribute("style") ?? null, popover: menu?.getAttribute("popover") ?? null };
    }, entry.menu);
    assert.deepEqual(leftover, { style: null, popover: null }, `${where}: a closed menu must keep no placement state`);
  }
}

const setDock = (page, dock) => page.evaluate(([key, value]) => localStorage.setItem(key, value),
  [QUICK_SHELL_PREFS, JSON.stringify({ dock, rightPct: 60, bottomPct: 70 })]);

async function runWorkspace(browser, watched) {
  const fixture = await startWorkspaceFixture(UI, { tls: ENGINE === "webkit" });
  try {
    await seed(fixture);
    const { context, page } = await openPage(browser, { viewport: { width: 1100, height: 720 } }, watched);
    const overlapped = new Set();
    await openWorkspace(page, fixture.origin);
    for (const dock of ["right", "bottom", "left", "top"]) {
      await setDock(page, dock);
      await openWorkspace(page, fixture.origin);
      // A side dock opens away from the pane in use.
      await page.locator(`.ws-cell[data-ws-session="${dock === "left" ? "s2" : "s1"}"] .xterm-screen`).click();
      await openQuickShell(page, "button.ws-workspace-quick-shell");
      assert.equal(await page.locator(".persea-quick-shell").getAttribute("data-dock"), dock);
      await exerciseMenus(page, WORKSPACE_MENUS, `workspace, Quick Shell ${dock},`, overlapped);
      await page.locator("button.ws-workspace-quick-shell").click();
      await page.locator('.persea-quick-shell[data-open="true"]').waitFor({ state: "hidden" });
    }
    for (const [name, button] of [["Notes", "button.ws-workspace-notes"], ["Files", "button.ws-workspace-files"]]) {
      await page.locator(button).click();
      await page.locator('.persea-docked-drawer[data-open="true"]').waitFor({ state: "visible" });
      await exerciseMenus(page, WORKSPACE_MENUS, `workspace, ${name},`, overlapped);
      await page.locator(button).click();
      await page.locator('.persea-docked-drawer[data-open="true"]').waitFor({ state: "hidden" });
    }
    for (const { name } of WORKSPACE_MENUS) assert.ok(overlapped.has(name), `${name} never overlapped a drawer, so its stacking was not tested`);

    // The stylesheet still decides where a menu goes.
    await page.locator("button.ws-workspace-agents").click();
    const placed = await inspectMenu(page, ".persea-agents-menu");
    const header = await page.locator(".ws-workspace-header").boundingBox();
    assert.ok(Math.abs(placed.rect.top - (header.y + header.height)) <= 8, `Agents menu must hang from the header: ${JSON.stringify({ placed: placed.rect, header })}`);
    assert.ok(Math.abs(placed.rect.right - (header.x + header.width - 8.8)) <= 1.5, "Agents menu must keep its right inset");
    // It follows the window, and never leaves it.
    await page.setViewportSize({ width: 760, height: 420 });
    await page.waitForTimeout(120);
    assertOnTop(await inspectMenu(page, ".persea-agents-menu"), "Agents menu after a window resize");
    await page.setViewportSize({ width: 1100, height: 720 });
    // Escape clears the filter before it closes the menu.
    await page.locator(".persea-agents-menu__search").fill("agent");
    await page.keyboard.press("Escape");
    assert.equal(await page.locator(".persea-agents-menu").isVisible(), true, "the first Escape must only clear the filter");
    await page.keyboard.press("Escape");
    assert.equal(await page.locator(".persea-agents-menu").isVisible(), false);

    // A click in the drawer below dismisses the menu and leaves the drawer open.
    await setDock(page, "right");
    await openWorkspace(page, fixture.origin);
    await openQuickShell(page, "button.ws-workspace-quick-shell");
    await page.locator("button.ws-workspace-agents").click();
    await page.locator(".persea-agents-menu").waitFor({ state: "visible" });
    const drawer = await page.locator(".persea-quick-shell").boundingBox();
    await page.mouse.click(drawer.x + drawer.width / 2, drawer.y + drawer.height - 60);
    await page.locator(".persea-agents-menu").waitFor({ state: "hidden" });
    assert.equal(await page.locator(".persea-quick-shell").getAttribute("data-open"), "true");
    await page.locator("button.ws-workspace-quick-shell").click();

    // A drawer opened by shortcut closes the menu it would otherwise cover.
    await page.locator("button.ws-workspace-switcher__trigger").click();
    await page.locator(".ws-workspace-switcher__refresh").focus();
    await page.keyboard.press("Alt+Shift+F6");
    await page.locator('.ws-pane-picker[data-ws-picker-mode="overlay"]').waitFor({ state: "visible" });
    assertOnTop(await inspectMenu(page, ".ws-pane-picker"), "pane picker");
    await page.keyboard.press("t");
    await page.locator('.persea-quick-shell[data-open="true"]').waitFor({ state: "visible" });
    assert.equal(await page.locator(".ws-workspace-switcher__menu").isVisible(), false, "a drawer opened by shortcut must close the workspace switcher");
    await page.locator("button.ws-workspace-quick-shell").click();

    // The editor may hold unsaved text: it stays, on top of the new drawer.
    await setDock(page, "left");
    await openWorkspace(page, fixture.origin);
    await page.locator('.ws-cell[data-ws-session="s2"] .xterm-screen').click();
    await page.locator("button.ws-workspace-edit").click();
    await page.locator('.ws-editor input[name="workspace-name"], .ws-editor input').first().fill("Alpha draft");
    await openQuickShell(page, "button.ws-workspace-quick-shell");
    const editor = await inspectMenu(page, ".ws-editor");
    assert.equal(editor.overlaps, true, "the left dock must reach under the editor");
    assertOnTop(editor, "editor after Quick Shell opened");
    assert.equal(await page.locator(".ws-editor input").first().inputValue(), "Alpha draft");
    await context.close();
  } finally {
    await fixture.close();
  }
}

// A tablet docks Quick Shell beside the panes, as a desktop does. Only a window
// too narrow for that keeps the editor in the page.
async function runTabletWorkspace(browser, watched) {
  const fixture = await startWorkspaceFixture(UI, { tls: ENGINE === "webkit" });
  const touch = { hasTouch: true, ...(ENGINE === "firefox" ? {} : { isMobile: true }) };
  try {
    await seed(fixture);
    const { context, page } = await openPage(browser, { viewport: { width: 1024, height: 768 }, ...touch }, watched);
    await openWorkspace(page, fixture.origin);
    assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), true);
    const overlapped = new Set();
    for (const dock of ["left", "right"]) {
      await page.evaluate(([key, value]) => localStorage.setItem(key, value), [QUICK_SHELL_PREFS, JSON.stringify({ dock, rightPct: 55, bottomPct: 70 })]);
      await openWorkspace(page, fixture.origin);
      await page.locator(`.ws-cell[data-ws-session="${dock === "left" ? "s2" : "s1"}"] .xterm-screen`).click();
      await openQuickShell(page, "button.ws-workspace-quick-shell");
      assert.equal(await page.locator(".persea-quick-shell").getAttribute("data-dock"), dock);
      await exerciseMenus(page, WORKSPACE_MENUS.slice(0, 3), `tablet workspace, Quick Shell ${dock},`, overlapped);
      await page.locator("button.ws-workspace-quick-shell").click();
      await page.locator('.persea-quick-shell[data-open="true"]').waitFor({ state: "hidden" });
    }
    assert.ok(overlapped.has("editor"), "the editor never overlapped Quick Shell, so its stacking was not tested");
    const small = async () => page.locator(".ws-editor__done, .ws-editor__move, .ws-editor__remove, .ws-editor__input").evaluateAll((nodes) => nodes.filter((node) => node.offsetWidth > 0 && node.offsetHeight < 44).length);
    await page.locator("button.ws-workspace-edit").click();
    assert.equal(await small(), 0, "touch targets in the floating editor");
    await page.keyboard.press("Escape");
    await context.close();

    const narrow = await openPage(browser, { viewport: { width: 700, height: 900 }, ...touch }, watched);
    await narrow.page.addInitScript(([key, value]) => localStorage.setItem(key, value), [QUICK_SHELL_PREFS, JSON.stringify({ dock: "left", rightPct: 55, bottomPct: 70 })]);
    await openWorkspace(narrow.page, fixture.origin);
    await openQuickShell(narrow.page, "button.ws-workspace-quick-shell");
    await narrow.page.locator("button.ws-workspace-edit").click();
    await narrow.page.locator(".ws-editor").waitFor({ state: "visible" });
    const editor = await inspectMenu(narrow.page, ".ws-editor");
    assert.equal(editor.topLayer, true, "narrow touch window keeps the editor above docked Quick Shell");
    assert.deepEqual(editor.misses, [], "Quick Shell does not cover narrow touch editor");
    // Resizing across the 720px threshold while editing keeps the editor on top.
    await narrow.page.setViewportSize({ width: 1024, height: 768 });
    await narrow.page.waitForTimeout(100);
    const resized = await inspectMenu(narrow.page, ".ws-editor");
    assert.equal(resized.topLayer, true, "editor stays in top layer after resize");
    assert.deepEqual(resized.misses, [], "Quick Shell does not cover editor after resize");
    await narrow.context.close();
  } finally {
    await fixture.close();
  }
}

// The browser gives a popover its own colours; none may show through.
async function runLightTheme(browser, watched) {
  const fixture = await startWorkspaceFixture(UI, { tls: ENGINE === "webkit" });
  try {
    await seed(fixture);
    await postControl(fixture.origin, { preferences: { theme: "rose-pine-dawn", revision: 2, stored: true, available: true } });
    const { context, page } = await openPage(browser, { viewport: { width: 1100, height: 720 }, colorScheme: "light" }, watched);
    await openWorkspace(page, fixture.origin);
    await openQuickShell(page, "button.ws-workspace-quick-shell");
    await exerciseMenus(page, WORKSPACE_MENUS, "workspace, light theme,", new Set());
    await context.close();
  } finally {
    await fixture.close();
  }
}

async function runStandalone(browser, watched) {
  const fixture = await startWorkspaceFixture(UI, { tls: ENGINE === "webkit" });
  try {
    await seed(fixture);
    const { context, page } = await openPage(browser, { viewport: { width: 1100, height: 720 } }, watched);
    const overlapped = new Set();
    await page.goto(fixture.origin);
    await page.locator("#dashboard-sessions .session-card").first().waitFor();
    for (const dock of ["right", "bottom", "left", "top"]) {
      await setDock(page, dock);
      await openStandalone(page, fixture.origin);
      await openQuickShell(page, "button.persea-unified-quick-shell");
      await exerciseMenus(page, STANDALONE_MENUS, `terminal, Quick Shell ${dock},`, overlapped);
      await page.locator("button.persea-unified-quick-shell").click();
      await page.waitForFunction(() => /running/.test(document.querySelector("button.persea-unified-agents")?.getAttribute("aria-label") || ""));
    }
    for (const { name } of STANDALONE_MENUS) assert.ok(overlapped.has(name), `${name} never overlapped a drawer in the terminal view`);
    await context.close();

    // A tablet docks Quick Shell too, and there the sheet is the main menu.
    const touch = { hasTouch: true, ...(ENGINE === "firefox" ? {} : { isMobile: true }) };
    const tablet = await openPage(browser, { viewport: { width: 1024, height: 768 }, ...touch }, watched);
    await tablet.page.goto(fixture.origin);
    await tablet.page.locator("#dashboard-sessions .session-card").first().waitFor();
    await setDock(tablet.page, "bottom");
    await openStandalone(tablet.page, fixture.origin);
    if (await tablet.page.locator("button.persea-unified-quick-shell").isVisible()) {
      await openQuickShell(tablet.page, "button.persea-unified-quick-shell");
      await exerciseMenus(tablet.page, STANDALONE_MENUS, "tablet terminal, Quick Shell bottom,", new Set());
    }
    await tablet.page.waitForFunction(() => /running/.test(document.querySelector("button.persea-unified-agents")?.getAttribute("aria-label") || ""));
    await tablet.context.close();

    for (const [width, height] of [[320, 640], [390, 844], [430, 932], [844, 390]]) {
      const phone = await openPage(browser, { viewport: { width, height }, ...touch }, watched);
      await openStandalone(phone.page, fixture.origin);
      for (const entry of PANE_MENUS) {
        const trigger = await clickReachable(phone.page, entry.trigger);
        if (!trigger) continue;
        await phone.page.locator(entry.menu).waitFor({ state: "visible" });
        assertOnTop(await inspectMenu(phone.page, entry.menu), `phone ${width}x${height} ${entry.name}`);
        await phone.page.keyboard.press("Escape");
        await phone.page.waitForFunction((sel) => document.querySelector(sel) === null, entry.menu);
      }
      await phone.context.close();
    }
  } finally {
    await fixture.close();
  }
}

async function main() {
  const browser = await launchBrowser(ENGINE);
  const watched = [];
  try {
    await Promise.all([runWorkspace(browser, watched), runTabletWorkspace(browser, watched), runLightTheme(browser, watched), runStandalone(browser, watched)]);
    assert.deepEqual(watched, [], "the console must stay clean");
    console.log(`run_header_menu_layer_browser (${ENGINE}): PASS`);
  } finally {
    await browser.close();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
