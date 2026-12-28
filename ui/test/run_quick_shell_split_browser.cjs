"use strict";
// Quick Shell chrome, Minimize and Split view. The drawer looks like the
// workspace header around it, and showing two shells never resizes tmux.

const assert = require("node:assert/strict");
const path = require("node:path");
const { startWorkspaceFixture } = require("./workspace_fixture.cjs");
const { agent, launchBrowser, leaf, openPage, openQuickShell, openStandalone, openWorkspace, postControl, readState } = require("./workspace_browser_helpers.cjs");

const UI = process.env.PERSEA_UI_DIR || path.resolve(__dirname, "..");
const ENGINE = process.env.PERSEA_QUICK_SHELL_SPLIT_ENGINE || "chromium";
const DESKTOP = { viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" };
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
const SWAP = `${DRAWER} .persea-quick-shell__swap`;
const ATTACH = `${DRAWER} .persea-quick-shell__btn--attach`;
const shellName = (n) => `persea-ephem-${String(n).repeat(16)}`;
const TABS = `${DRAWER} .persea-quick-shell__tablist button[role="tab"]`;
const slotPane = (slot) => `${DRAWER} .persea-quick-shell__pane[data-slot="${slot}"]`;
const tab = (page, n) => page.locator(TABS).nth(n - 1);
const scrap = (page, n) => page.locator(`${DRAWER} .persea-quick-shell__tab-scrap`).nth(n - 1);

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
  const tabs = [...drawer.querySelectorAll('.persea-quick-shell__tablist button[role="tab"]')];
  const number = (pane) => tabs.findIndex((button) => button.getAttribute("aria-controls") === pane.id) + 1;
  const panes = [...drawer.querySelectorAll(".persea-quick-shell__pane")].filter((pane) => pane.getClientRects().length > 0);
  const place = (pane) => { const box = pane.getBoundingClientRect(); return box.top + box.left; };
  return {
    shown: panes.sort((a, b) => place(a) - place(b)).map(number),
    active: tabs.findIndex((button) => button.getAttribute("aria-selected") === "true") + 1,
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

// Takes the lines about answers that a case provoked on purpose off the list.
function expectRefused(watched, status) {
  const own = (line) => line.startsWith(`${status} /api/ephemeral-shells`) || /Failed to load resource/.test(line);
  assert.ok(watched.some(own), `a ${status} answer was provoked`);
  assert.deepEqual(watched.splice(0).filter((line) => !own(line)), []);
}

const touchTargets = (page) => page.locator(`${HEADER} button.persea-tool`).evaluateAll((nodes) => nodes.filter((node) => node.getClientRects().length > 0)
  .map((node) => ({ name: node.className.split("--").pop(), width: node.getBoundingClientRect().width, height: node.getBoundingClientRect().height })));
const savedSplit = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)).splitPct ?? null, PREFS);
const valueNow = async (page) => Number(await page.locator(DIVIDER).getAttribute("aria-valuenow"));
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
    assert.ok(measured.folded.length >= 3 && measured.folded.every((height) => height === 28), `folded pane tools ${measured.folded}`);
    assert.deepEqual(measured.glyphs, [], "icons are drawn, not typed");
    assert.deepEqual(measured.minimize, { last: true, colour: true, icon: 14 });
    await expectNoResize(origin, "opening");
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
      "persea-quick-shell__tab-label", "icon of persea-quick-shell__btn--minimize", "icon of persea-quick-shell__tab-lineage", "divider at rest"]) {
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
      .concat(["divider", "swap", "input", "tab-scrap", "tab-lineage", "other-btn--scrap"].map((name) => `persea-quick-shell__${name}`))) {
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
    for (const leave of ["button", "Escape on Swap"]) {
      if (leave === "button") await page.locator(MINIMIZE).click();
      else { await page.locator(SWAP).focus(); await page.keyboard.press("Escape"); }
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
      const layout = await page.evaluate(([first, second, divider, swap, header]) => {
        const box = (selector) => { const { left, top, right, bottom, width, height } = document.querySelector(selector).getBoundingClientRect(); return { left, top, right, bottom, width, height }; };
        const inside = (inner, outer) => inner.left >= outer.left - 0.5 && inner.right <= outer.right + 0.5 && inner.top >= outer.top - 0.5 && inner.bottom <= outer.bottom + 0.5;
        const separator = document.querySelector(divider);
        const slots = [first, second].map((selector) => ({
          box: box(selector), toolbar: box(`${selector} .persea-unified-toolbar`),
          ring: getComputedStyle(document.querySelector(selector), "::after").boxShadow !== "none" || getComputedStyle(document.querySelector(selector), "::after").borderStyle === "solid",
          label: getComputedStyle(document.querySelector(`${selector} .persea-unified-toolbar`), "::before").content,
          tools: [...document.querySelectorAll(`${selector} .persea-unified-toolbar__controls > button`)].filter((node) => node.getClientRects().length > 0).map((node) => node.getBoundingClientRect().toJSON()),
        }));
        return {
          axis: document.querySelector(".persea-quick-shell").dataset.split, slots, divider: box(divider), swap: box(swap), header: box(header),
          orientation: separator.getAttribute("aria-orientation"), now: separator.getAttribute("aria-valuenow"),
          contained: slots.every((slot) => inside(slot.toolbar, slot.box) && slot.tools.every((tool) => inside(tool, slot.toolbar))),
          swapInside: inside(box(swap), slots[1].box),
        };
      }, [slotPane(0), slotPane(1), DIVIDER, SWAP, HEADER]);
      const [one, two] = layout.slots;
      assert.equal(layout.axis, axis, dock);
      assert.equal(layout.orientation, axis === "column" ? "horizontal" : "vertical", dock);
      assert.equal(layout.now, "50", dock);
      const [start, end, size] = axis === "column" ? ["top", "bottom", "height"] : ["left", "right", "width"];
      assert.ok(Math.abs(one.box[size] - two.box[size]) <= 1, `${dock}: equal slots ${JSON.stringify(layout)}`);
      assert.ok(Math.abs(layout.divider[start] - one.box[end]) <= 0.5 && Math.abs(two.box[start] - layout.divider[end]) <= 0.5 && Math.abs(layout.divider[size] - 8) <= 0.5, `${dock}: 8px divider between the slots`);
      assert.ok(layout.contained && layout.swapInside, `${dock}: each toolbar stays in its slot ${JSON.stringify(layout)}`);
      assert.ok(one.tools.length >= 3 && two.tools.length >= 3, `${dock}: both slots have their tools`);
      assert.ok([one, two].every((slot) => slot.toolbar.top >= layout.header.bottom - 0.5), `${dock}: no toolbar over the tabs`);
      assert.deepEqual([one.ring, two.ring], [false, true], `${dock}: the active slot has the ring`);
      assert.match(one.label, /^"1 · /, dock);
      assert.match(two.label, /^"2 · /, dock);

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
    await tab(page, 3).click();
    await expectView(page, [3, 2], 3, "another tab takes the active slot");
    // Focus in the other slot makes it active, a pointer over it does not.
    await page.locator(`${slotPane(1)} .xterm-screen`).hover();
    await page.mouse.wheel(0, -40);
    await expectView(page, [3, 2], 3, "scrolling the other slot");
    await page.locator(`${slotPane(1)} .xterm-screen`).click();
    await expectView(page, [3, 2], 2, "a click into the other slot");
    await page.keyboard.type("x");
    await until(async () => (await readState(origin)).attachments.find((item) => item.live && item.session === shellName(2)).inputs.length > 0, "typing reaches the active slot");

    // Arrow keys walk the tabs without replacing a slot; Enter and Space select.
    await tab(page, 2).focus();
    await page.keyboard.press("ArrowLeft");
    assert.equal(await tab(page, 1).evaluate((node) => node === document.activeElement), true);
    await expectView(page, [3, 2], 2, "ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    assert.equal(await tab(page, 3).evaluate((node) => node === document.activeElement), true);
    await expectView(page, [3, 2], 2, "ArrowLeft wraps");
    await page.keyboard.press("Home");
    await page.keyboard.press("Enter");
    await expectView(page, [3, 1], 1, "Enter");
    await tab(page, 1).focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Space");
    await expectView(page, [3, 2], 2, "Space");

    await page.locator(SWAP).click();
    await expectView(page, [2, 3], 2, "Swap changes the order only");
    assert.deepEqual(await order(), before, "no pane moves in the document");
    await page.locator(SWAP).click();

    // A new shell takes the active slot and starts at that slot's size.
    await page.locator(NEW).click();
    await expectView(page, [3, 4], 4, "New");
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
      assert.ok(Math.min(await height(0), await height(1)) >= 179.5, `${key} leaves both slots usable`);
    }
    await drag(0, 400);
    await page.mouse.up();
    assert.ok(await height(1) >= 179.5, "a drag stops at the smallest slot");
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

// The first text row that is fully visible in a shell, and whether the shell
// shows its last row.
const reading = (page, n) => page.evaluate((number) => {
  const button = document.querySelectorAll('.persea-quick-shell__tablist button[role="tab"]')[number - 1];
  const scroller = document.getElementById(button.getAttribute("aria-controls")).querySelector(".persea-unified-scroll");
  const top = scroller.getBoundingClientRect().top;
  const rows = [...scroller.querySelectorAll(".xterm-rows > div, .persea-unified-history__row")]
    .map((row) => ({ at: row.getBoundingClientRect().top, text: row.textContent.trim() }))
    .filter((row) => row.at >= top - 1 && /^line \d+$/.test(row.text)).sort((a, b) => a.at - b.at);
  return { row: Number(rows[0]?.text.slice(5) ?? -1), tail: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 4 };
}, n);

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
    await page.locator(SWAP).click();
    await steady("swap");

    // Shell 3 takes the slot of shell 1. A hidden scroller can lose its position,
    // so the shell brings back the row, not the pixels.
    await expectView(page, [2, 1], 2, "swapped");
    await tab(page, 1).click();
    await tab(page, 3).click();
    await expectView(page, [2, 3], 3, "a third shell in the slot");
    await postControl(origin, { session: shellName(1), writeLive: lines(301, 340) });
    await settle(page);
    const lost = await tab(page, 1).evaluate((button) => {
      const pane = document.getElementById(button.getAttribute("aria-controls"));
      const scroller = pane.querySelector(".persea-unified-scroll");
      const hidden = pane.hidden;
      pane.hidden = false;
      const before = scroller.scrollTop;
      scroller.scrollTop = 0;
      const after = scroller.scrollTop;
      pane.hidden = hidden;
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
    // Scrap the shell in the other slot. The active one keeps focus and place.
    await page.locator(`${slotPane(1)} .xterm-screen`).click();
    await scrap(page, 1).click();
    await expectView(page, [1], 1, "Scrap the other shell");
    await page.waitForFunction((selector) => document.querySelector(selector)?.contains(document.activeElement), `${DRAWER} .persea-quick-shell__pane:not([hidden])`);
    assert.equal((await readState(origin)).ephemeralShells.length, 3);

    // Shells 2, 3, 4 are left and numbered 1, 2, 3.
    await again();
    await expectView(page, [1, 2], 2, "three shells");
    await scrap(page, 2).click();
    await expectView(page, [1], 1, "Scrap the active shell");

    await again();
    await expectView(page, [1, 2], 2, "two shells");
    await page.locator(KEEP).click();
    await page.locator('.persea-quick-shell__keep [name="destination"]').selectOption({ label: "Permanent session only" });
    await page.locator('.persea-quick-shell__keep [name="session_name"]').fill("kept");
    await page.keyboard.press("Enter");
    await expectView(page, [1], 1, "Keep the active shell");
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
    await postControl(origin, { killEphemeral: shellName(2) });
    await expectView(second.page, [1], 1, "the other shell exits");
    await second.page.keyboard.type("ught");
    assert.equal(await second.page.locator(`${DRAWER} .persea-quick-shell__pane:not([hidden]) .attachment-page__composer-textarea`).inputValue(), "half a thought", "writing goes on");

    await second.page.locator(SPLIT).click();
    await expectView(second.page, [1, 2], 2, "a paused partner");
    await postControl(origin, { killEphemeral: shellName(3) });
    await second.page.evaluate(() => new BroadcastChannel("persea-quick-shell-sync-v1").postMessage({ type: "changed", senderId: "another-tab" }));
    await expectView(second.page, [1], 1, "removed from another tab");
    assert.equal(await second.page.locator(SPLIT).isDisabled(), true);
  } finally {
    await second.context.close();
  }

  // A launch that fails gives the slot back to the shell it replaced.
  await seed(fixture, 3);
  await postControl(origin, { ephemeralCreateError: "unavailable", holdEphemeralCreateMs: 300 });
  const third = await openDrawer(browser, watched, origin, { attach: [3, 2, 1] });
  try {
    await third.page.locator(SPLIT).click();
    await expectView(third.page, [1, 2], 2, "split");
    await third.page.locator(NEW).click();
    await expectView(third.page, [1, 4], 4, "starting");
    await expectView(third.page, [1, 2], 2, "the launch failed");
    // The same while the operator moves to the other slot during the launch.
    await third.page.locator(NEW).click();
    await expectView(third.page, [1, 4], 4, "starting again");
    await tab(third.page, 1).click();
    await until(async () => (await third.page.locator(TABS).count()) === 3, "failed again");
    await expectView(third.page, [1, 2], 1, "the launch failed behind the operator");
    expectRefused(watched, 503);
    await postControl(origin, { ephemeralCreateError: "", holdEphemeralCreateMs: 300 });
    await tab(third.page, 2).click();
    await third.page.locator(NEW).click();
    await expectView(third.page, [1, 4], 4, "starting well");
    await tab(third.page, 1).click();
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
      await postControl(origin, { ephemeralCreateError, holdEphemeralCreateMs: 900 });
      await busy.locator(NEW).click();
      await expectView(busy, [1, 4], 4, "starting");
    };
    await busy.locator(SPLIT).click();
    await expectView(busy, [1, 2], 2, "split");

    // In the other slot: the launch still holds its own, which goes back.
    await launch("unavailable");
    await tab(busy, 1).click();
    await tab(busy, 3).click();
    await expectView(busy, [3, 4], 3, "a third shell in the other slot");
    await until(async () => (await busy.locator(TABS).count()) === 3, "failed");
    await expectView(busy, [3, 2], 3, "only the launch's slot goes back");
    // In the launch's slot: nothing is left to give back.
    await tab(busy, 1).click();
    await expectView(busy, [1, 2], 1, "the first pair");
    await tab(busy, 2).click();
    await launch("unavailable");
    await tab(busy, 3).click();
    await expectView(busy, [1, 3], 3, "a third shell in the launch's slot");
    await until(async () => (await busy.locator(TABS).count()) === 3, "failed again");
    await expectView(busy, [1, 3], 3, "a failed launch changes nothing on screen");
    expectRefused(watched, 503);

    // The same with a launch that works. The new shell waits in its tab.
    await tab(busy, 2).click();
    await expectView(busy, [1, 2], 2, "the first pair again");
    await launch("");
    await tab(busy, 3).click();
    await busy.locator(`${slotPane(1)} .xterm-screen`).click();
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
    await postControl(origin, { holdEphemeralCreateMs: 900 });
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
    const need = 2 * 180 + 8;
    await room(need + 6);
    await expectView(page, [1, 2], 2, "just enough");
    await room(need - 6);
    await expectView(page, [2], 2, "too low: the active shell stays");
    assert.equal(await page.locator(SPLIT).isDisabled(), true);
    assert.equal(await page.locator(SPLIT).getAttribute("title"), "Not enough room for two quick shells \u2014 make the drawer taller");
    assert.equal(await page.locator(DIVIDER).isVisible(), false);
    await room(need + 10);
    await expectView(page, [2], 2, "a few pixels more do not bring it back");
    await room(need + 30);
    await expectView(page, [1, 2], 2, "enough again");
    await page.setViewportSize({ width: 600, height: 900 });
    await dockTo(page, "bottom");
    await expectView(page, [2], 2, "too narrow for side by side");
    assert.equal(await page.locator(SPLIT).getAttribute("title"), "Not enough room for two quick shells \u2014 make the drawer wider");
    await page.setViewportSize(DESKTOP.viewport);
    await expectView(page, [1, 2], 2, "wide again");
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
    await page.locator(SWAP).click();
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
      if (alone === "too low") await single.setViewportSize({ width: 1280, height: 400 });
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
    assert.equal(await page.locator(SPLIT).isVisible(), false, "a phone has no room for two");
    const targets = await touchTargets(page);
    assert.ok(targets.some((target) => target.name === "minimize"));
    for (const target of targets) assert.ok(target.height >= 44 && target.width >= 40, `touch target ${JSON.stringify(target)}`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  } finally {
    await context.close();
  }
}

(async () => {
  const browser = await launchBrowser(ENGINE);
  const only = process.env.PERSEA_ONLY_CASE;
  const cases = Object.entries({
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
    "dawn without a pane": dawnWithoutPane,
    "phone": phone,
  }).filter(([name]) => !only || name.includes(only));
  // Each lane has a fixture of its own and takes the next case when it is free.
  const lane = async () => {
    const fixture = await startWorkspaceFixture(UI, { tls: ENGINE === "webkit", playwrightScreenshotStyle: true });
    try {
      for (let next = cases.shift(); next; next = cases.shift()) {
        const [name, run] = next;
        const watched = [];
        await run(browser, fixture, watched).catch((error) => { throw new Error(`${name}: ${error.message}`, { cause: error }); });
        // xterm.js notes slow frames of a loaded machine, as in other suites.
        const reported = watched.filter((line) => !line.startsWith("warning: task queue exceeded allotted deadline"));
        assert.deepEqual(reported, [], `${name}: console, page errors and failed requests`);
        console.log(`ok - ${name}`);
      }
    } finally {
      await fixture.close();
    }
  };
  try {
    await Promise.all([lane(), lane(), lane(), lane()]);
  } finally {
    await browser.close();
  }
  console.log(`quick-shell split passed (${ENGINE})`);
})().catch((error) => { console.error(error); process.exit(1); });
