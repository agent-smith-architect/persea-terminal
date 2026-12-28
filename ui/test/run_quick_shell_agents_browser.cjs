"use strict";
// Agents that run in quick shells: they count and sort like every other agent,
// and opening one goes to the page it belongs to instead of moving it silently.

const assert = require("node:assert/strict");
const path = require("node:path");
const { startWorkspaceFixture } = require("./workspace_fixture.cjs");
const { agent, holdNextInventory, launchBrowser, leaf, openPage, openStandalone, openWorkspace, postControl, readState } = require("./workspace_browser_helpers.cjs");

const UI = process.env.PERSEA_UI_DIR || path.resolve(__dirname, "..");
const ENGINE = process.env.PERSEA_QUICK_SHELL_AGENTS_ENGINE || "chromium";
const DESKTOP = { viewport: { width: 1200, height: 760 } };
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: ENGINE !== "firefox", deviceScaleFactor: 2 };
const HERE = "persea-ephem-aaaaaaaaaaaaaaaa";
const BETA = "persea-ephem-bbbbbbbbbbbbbbbb";
const SOLO = "persea-ephem-cccccccccccccccc";
const SHELLS = '.persea-agents-menu .persea-agent-group[data-group-kind="ephemeral"]';
const DRAWER = '.persea-quick-shell[data-open="true"]';

// Alpha holds s1 and s2, Beta holds s3. One quick shell runs an agent in each
// of Alpha, Beta and the standalone terminal, and the one in Beta is waiting.
async function seed(fixture) {
  const { origin } = fixture;
  await postControl(origin, { reset: true, sessions: ["s1", "s2", "s3"], canCreateEphemeral: true });
  await postControl(origin, { workspace: { name: "Beta", tree: leaf("s3") } });
  await postControl(origin, { workspace: { name: "Alpha", tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("s1"), leaf("s2")] } } });
  const id = Object.fromEntries((await readState(origin)).workspaces.map((record) => [record.name, record.workspace_id]));
  await postControl(origin, {
    agents: { s1: agent(1, "working"), s2: agent(2, "idle") },
    quickShells: [
      { name: HERE, workspaceScope: `ws:${id.Alpha}`, agent: agent(5, "working") },
      { name: BETA, workspaceScope: `ws:${id.Beta}`, agent: agent(6, "attention") },
      { name: SOLO, workspaceScope: "standalone", agent: agent(7, "idle") },
    ],
  });
  return id;
}

const waiting = (n, age) => ({ ...agent(n, "attention"), reported_at: Math.floor(Date.now() / 1000) - age });
const agentsLabel = (page, label) => page.waitForFunction(
  (expected) => document.querySelector("button.ws-workspace-agents")?.getAttribute("aria-label") === expected, label, { timeout: 5000 });

const shellState = async (origin, name) => (await readState(origin)).ephemeralShells.find((shell) => shell.name === name);
const row = (page, name) => page.locator(".persea-agents-menu .persea-agent-row", { hasText: name });
const rowsIn = (page, selector) => page.locator(`${selector} .persea-agent-row`).evaluateAll((nodes) => nodes.map((node) => ({
  name: node.querySelector(".persea-agent-row__name").textContent,
  place: node.querySelector(".persea-agent-row__place")?.textContent ?? "",
  keep: !(node.querySelector('[data-ref-action="keep"]')?.hidden ?? true),
})));

async function openAgentsMenu(page, button = "button.ws-workspace-agents") {
  await page.locator(button).click();
  await page.locator(".persea-agents-menu").waitFor({ state: "visible" });
}

// Each action has room beside the text of its row, and the bar's buttons fit on
// one line inside the menu.
async function expectTidyMenu(page, name) {
  await row(page, name).hover();
  assert.deepEqual(await page.evaluate((selector) => {
    const box = (node) => node.getBoundingClientRect();
    const shown = (node) => box(node).width > 0;
    const menu = box(document.querySelector(".persea-agents-menu"));
    const overlaps = [...document.querySelectorAll(selector)].filter((row) => {
      const actions = [...row.querySelectorAll(".persea-agent-row__actions button")].filter(shown).map((button) => box(button).left);
      const text = [...row.querySelectorAll(".persea-agent-row__line1, .persea-agent-row__line2")].filter(shown).map((line) => box(line).right);
      return actions.length > 0 && Math.max(...text) > Math.min(...actions) + 0.5;
    }).map((row) => row.querySelector(".persea-agent-row__name").textContent);
    const bar = [...document.querySelectorAll(".persea-agents-menu__bar > button")].filter(shown);
    const middles = bar.map((button) => Math.round((box(button).top + box(button).bottom) / 2));
    return {
      overlaps,
      bar: bar.length >= 2 && Math.max(...middles) - Math.min(...middles) <= 1,
      spill: bar.filter((button) => button.scrollWidth > button.clientWidth + 1 || box(button).right > menu.right || box(button).left < menu.left).length,
    };
  }, `${SHELLS} .persea-agent-row`), { overlaps: [], bar: true, spill: 0 });
}

async function expectShown(page, name, label) {
  await page.locator(DRAWER).waitFor({ state: "visible" });
  await page.locator(".persea-quick-shell__pane:not([hidden]) .xterm-rows", { hasText: name }).waitFor();
  assert.equal(await page.locator(".persea-agents-menu").isVisible(), false, `${label}: the menu closes`);
}

async function closeShownShell(page) {
  await page.locator(`${DRAWER} .persea-quick-shell__tab-scrap`).first().click();
  const confirm = page.locator(`${DRAWER} button`, { hasText: /^(Close|Scrap|End)/ });
  if (await confirm.first().isVisible().catch(() => false)) await confirm.first().click();
}

const workspaceName = (page) => page.evaluate(() => new URLSearchParams(location.hash.slice(1)).get("name"));

async function menuInWorkspace(browser, fixture, watched) {
  const { origin } = fixture;
  const id = await seed(fixture);
  const { context, page } = await openPage(browser, DESKTOP, watched);
  try {
    await openWorkspace(page, origin);

    // The waiting agent in Beta's quick shell reaches every count.
    assert.equal(await page.locator("button.ws-workspace-agents").getAttribute("aria-label"), "Agents, 5 running, 1 need attention");
    assert.equal(await page.title(), "(1) Alpha \u00b7 Persea Terminal");
    assert.equal(await page.locator(".ws-workspace-tab", { hasText: "Beta" }).evaluate((tab) => tab.outerHTML.includes("attention")), true, "Beta's tab shows that an agent waits there");

    await openAgentsMenu(page);
    assert.deepEqual(await page.locator(".persea-agents-menu .persea-agent-group").evaluateAll((nodes) => nodes.map((node) => node.dataset.groupKind)), ["current", "ephemeral"]);
    assert.deepEqual(await rowsIn(page, SHELLS), [
      { name: "Agent 6", place: "Beta", keep: true },
      { name: "Agent 5", place: "", keep: true },
      { name: "Agent 7", place: "Moves here from the standalone terminal", keep: true },
    ]);
    assert.deepEqual((await rowsIn(page, '.persea-agent-group[data-group-kind="current"]')).map((item) => item.keep), [false, false], "ordinary sessions have nothing to keep");

    await expectTidyMenu(page, "Agent 7");

    const search = page.locator(".persea-agents-menu__search");
    await search.fill("quick shell");
    assert.deepEqual(await page.locator(".persea-agents-menu .persea-agent-row__name").allTextContents(), ["Agent 6", "Agent 5", "Agent 7"]);
    await search.fill("beta");
    assert.deepEqual(await page.locator(".persea-agents-menu .persea-agent-row__name").allTextContents(), ["Agent 6"]);

    // A quick shell of another saved workspace: go there, and leave it there.
    await search.press("Enter");
    await expectShown(page, BETA, "Beta's shell");
    assert.equal(await workspaceName(page), "Beta");
    assert.equal((await shellState(origin, BETA)).workspaceScope, `ws:${id.Beta}`, "the shell still belongs to Beta");
    assert.equal(await page.getByText("Moved quick shell here").count(), 0);
    await page.waitForFunction((selector) => document.querySelector(selector)?.contains(document.activeElement), DRAWER);

    await openAgentsMenu(page);
    assert.equal(await row(page, "Agent 6").locator(".persea-pill", { hasText: "Open" }).count(), 1, "the shell on screen says so");
    // One without a workspace of its own moves here, and the page says so.
    await row(page, "Agent 7").locator(".persea-agent-row__main").click();
    await expectShown(page, SOLO, "the standalone shell");
    await page.getByText("Moved quick shell here").first().waitFor();
    assert.equal(await workspaceName(page), "Beta");
    assert.equal((await shellState(origin, SOLO)).workspaceScope, `ws:${id.Beta}`);
  } finally {
    await context.close();
  }
}

async function keepAndClose(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture);
  const { context, page } = await openPage(browser, DESKTOP, watched);
  try {
    await openWorkspace(page, origin);
    await openAgentsMenu(page);
    await row(page, "Agent 5").locator('[data-ref-action="keep"]').click();
    await expectShown(page, HERE, "Keep");
    const keepBar = page.locator(`${DRAWER} form.persea-quick-shell__keep`);
    await keepBar.waitFor({ state: "visible" });
    await keepBar.locator('[name="session_name"]').fill("kept-agent");
    await keepBar.locator('[name="destination"]').selectOption({ label: "Permanent session only" });
    await keepBar.locator('button[type="submit"]').click();
    await page.waitForFunction(() => /Kept as kept-agent/.test(document.body.textContent));

    // Now an ordinary session: listed once, with the others, and nothing to keep.
    await openAgentsMenu(page);
    await page.waitForFunction((selector) => !document.querySelector(selector)?.textContent.includes("Agent 5"), SHELLS);
    assert.equal(await row(page, "Agent 5").count(), 1);
    assert.equal(await row(page, "Agent 5").locator('[data-ref-action="keep"]').isVisible(), false);
    await page.keyboard.press("Escape");

    // "Next waiting" reaches a quick shell in another workspace.
    await page.locator("button", { hasText: /^1 waiting$/ }).click();
    await expectShown(page, BETA, "Next waiting");
    assert.equal(await workspaceName(page), "Beta");

    // Closing the shell takes its agent out of the list without a poll.
    await closeShownShell(page);
    await agentsLabel(page, "Agents, 4 running");
    assert.equal(await page.title(), "Beta \u00b7 Persea Terminal");
  } finally {
    await context.close();
  }
}

async function standalone(browser, fixture, watched, viewport) {
  const { origin } = fixture;
  await seed(fixture);
  const reused = JSON.stringify(["local", "private", "socket", "gone", "boot", "$1", 1, 1, 1, 1]);
  const now = Math.floor(Date.now() / 1000);
  await postControl(origin, { agentRecords: [{
    handle: "ag_k7v2pasa", realm: "local", provider: { kind: "codex", label: "Codex", monogram: "CX" }, agent_id: "past-1", alias: "Older agent",
    status: "past", first_seen_at: now - 900, last_active_at: now - 600, ended_at: now - 600, revision: "1",
    terminals: [{ realm: "local", server: "private", name: "s2", visits: 1, first_seen_at: now - 900, last_seen_at: now - 600, alive: true, ephemeral: true, draft_scope: reused }],
    workspaces: [], current_workspaces: [], visit_count: 1, commands: {},
  }] });
  const phone = viewport === PHONE;
  const { context, page } = await openPage(browser, viewport, watched);
  const openMenu = async () => {
    if (!phone) { await openAgentsMenu(page, "button.persea-unified-agents"); return; }
    await page.locator("button.persea-unified-quick-actions").click();
    await openAgentsMenu(page, ".persea-unified-sheet__agents");
  };
  try {
    await openStandalone(page, origin);
    await page.waitForFunction(() => document.title.startsWith("(1)"));
    await openMenu();
    await page.locator(`${SHELLS} .persea-agent-row`).nth(2).waitFor();
    await page.locator(".persea-agent-row__place", { hasText: "Alpha" }).waitFor();
    assert.deepEqual(await rowsIn(page, SHELLS), [
      { name: "Agent 6", place: "Moves here from Beta", keep: true },
      { name: "Agent 7", place: "", keep: true },
      { name: "Agent 5", place: "Moves here from Alpha", keep: true },
    ]);
    const layout = await page.evaluate(() => {
      const menu = document.querySelector(".persea-agents-menu").getBoundingClientRect();
      const small = [...document.querySelectorAll(".persea-agents-menu .persea-agent-row button")]
        .filter((button) => button.offsetWidth > 0 && (button.offsetWidth < 44 || button.offsetHeight < 44)).length;
      return { inside: menu.left >= 0 && menu.right <= innerWidth + 1 && menu.bottom <= innerHeight + 1, small, overflow: document.documentElement.scrollWidth > innerWidth };
    });
    assert.deepEqual(layout, { inside: true, small: phone ? 0 : layout.small, overflow: false });

    await expectTidyMenu(page, "Agent 6");

    // The sheet that led to the menu is closed, so its toggle gets the focus back.
    await page.keyboard.press("Escape");
    await page.locator(".persea-agents-menu").waitFor({ state: "hidden" });
    assert.equal(await page.evaluate((selector) => document.activeElement === document.querySelector(selector),
      phone ? "button.persea-unified-quick-actions" : "button.persea-unified-agents"), true, "Escape returns the focus");
    await openMenu();

    // The past agent's quick shell is gone. Another terminal reuses the name,
    // and must not open in its place.
    const past = page.locator(".persea-agent-row--past", { hasText: "Older agent" });
    await past.waitFor();
    assert.equal(await past.locator(".persea-pill", { hasText: "Quick shell" }).count(), 1);
    assert.equal(await past.locator(".persea-agent-row__main").getAttribute("aria-disabled"), "true");

    await row(page, "Agent 7").locator(".persea-agent-row__main").click();
    await expectShown(page, SOLO, "the shell of this page");
    assert.equal(await page.getByText("Moved quick shell here").count(), 0);
    assert.equal(new URL(page.url()).pathname, "/terminal");
  } finally {
    await context.close();
  }
}

const dashboardGroups = (page) => page.locator(".agent-group").evaluateAll((nodes) => nodes.map((node) => ({
  name: node.querySelector(".agent-group__name").textContent,
  count: node.querySelector(".agent-group__count").textContent,
  cards: [...node.querySelectorAll(".agent-card")].map((card) => {
    const home = card.querySelector(".agent-card__home");
    return card.querySelector(".agent-card__title").textContent + (home ? ` @ ${home.textContent}` : "");
  }),
})));

// The workspace badge stays inside its card, down to the narrowest phone.
async function expectHomesReadable(page) {
  const { width, height } = page.viewportSize();
  for (const size of [width, 390, 320]) {
    await page.setViewportSize({ width: size, height });
    assert.deepEqual(await page.locator(".agent-card__home").evaluateAll((nodes) => nodes.filter((node) => {
      const badge = node.getBoundingClientRect();
      const card = node.closest(".agent-card").getBoundingClientRect();
      return badge.width < 20 || badge.left < card.left || badge.right > card.right;
    }).length), 0, `${size}px: a workspace badge is cut off`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${size}px: the page scrolls sideways`);
  }
  await page.setViewportSize({ width, height });
}

async function dashboardPage(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture);
  const now = Math.floor(Date.now() / 1000);
  const scope = (await shellState(origin, BETA)).draftScope;
  const past = (handle, alias, terminal) => ({
    handle, realm: "local", provider: { kind: "codex", label: "Codex", monogram: "CX" }, agent_id: `past-${handle}`, alias,
    status: "past", first_seen_at: now - 900, last_active_at: now - 600, ended_at: now - 600, revision: "1",
    terminals: [{ realm: "local", server: "private", visits: 1, first_seen_at: now - 900, last_seen_at: now - 600, ...terminal }],
    workspaces: [], current_workspaces: [], visit_count: 1, commands: {},
  });
  await postControl(origin, { agentRecords: [past("ag_k7v2pasb", "Earlier in this shell", { name: BETA, alive: true, ephemeral: true, draft_scope: scope })] });
  const { context, page } = await openPage(browser, DESKTOP, watched);
  try {
    await page.goto(`${origin}/#section=agents`);
    const card = (name) => page.locator(".agent-card", { hasText: name });
    await card("Agent 6").waitFor();
    const groups = await dashboardGroups(page);
    assert.deepEqual(groups.map((group) => group.name), ["Quick shells", "Alpha"], "one group for the quick shells, before the workspaces");
    assert.deepEqual([groups[0].cards[0], ...groups[0].cards.slice(1).sort()], ["Agent 6 @ Beta", "Agent 5 @ Alpha", "Agent 7 @ Standalone terminal"], "the waiting one first, each with its workspace");
    assert.deepEqual(groups[1].cards.sort(), ["Agent 1", "Agent 2"], "sessions carry no such badge");
    assert.equal(groups[0].count, "3");
    await expectHomesReadable(page);
    assert.equal(await page.title(), "(1) Persea Terminal");

    // This page has no drawer, so the card leads to the shell's workspace.
    const open = card("Agent 6").locator("a.agent-card__open-terminal");
    assert.equal(await open.getAttribute("aria-label"), "Open workspace Beta for Agent 6");
    assert.equal(await card("Agent 7").locator("a.agent-card__open-terminal").count(), 0, "the standalone shell has no workspace to open");

    // "N earlier" lists the running agent together with the ended one.
    await card("Agent 6").locator(".agent-card__chip--earlier").click();
    await card("Earlier in this shell").waitFor();
    assert.deepEqual(await page.locator(".agent-timeline .agent-card__title").allTextContents(), ["Agent 6", "Earlier in this shell"]);
    assert.equal(await card("Earlier in this shell").locator(".persea-pill", { hasText: "Quick shell" }).count(), 1);

    await open.click();
    await page.waitForFunction(() => location.pathname === "/workspace");
    await page.locator(".ws-workspace-header").waitFor();
    await page.locator('.ws-cell[data-ws-state="live"] .xterm-rows').waitFor();
    assert.equal(await workspaceName(page), "Beta");
  } finally {
    await context.close();
  }
}

async function dashboardOverlay(browser, fixture, watched) {
  const { origin } = fixture;
  const id = await seed(fixture);
  const { context, page } = await openPage(browser, DESKTOP, watched);
  try {
    await openWorkspace(page, origin);
    await openAgentsMenu(page);
    await page.locator("button.persea-agents-menu__all-link:visible").click();
    const card = page.locator(".agent-card", { hasText: "Agent 6" });
    await card.waitFor();
    const groups = await dashboardGroups(page);
    assert.deepEqual(groups.slice(0, 2), [
      { name: "Alpha", count: "2", cards: ["Agent 1", "Agent 2"] },
      { name: "Quick shells", count: "3", cards: ["Agent 6 @ Beta", "Agent 5 @ Alpha", "Agent 7 @ Standalone terminal"] },
    ], "the same place and order as in the header menu");
    const open = card.locator("button.agent-card__open-terminal");
    assert.equal(await open.getAttribute("title"), "Open in Beta");
    assert.equal(await page.locator(".agent-card", { hasText: "Agent 7" }).locator("button.agent-card__open-terminal").getAttribute("title"), "Move here from the standalone terminal");
    await open.click();
    await expectShown(page, BETA, "from the Dashboard");
    assert.equal(await page.locator(".agent-card").first().isVisible().catch(() => false), false, "the Dashboard closes");
    assert.equal(await workspaceName(page), "Beta");
    assert.equal((await shellState(origin, BETA)).workspaceScope, `ws:${id.Beta}`);
  } finally {
    await context.close();
  }
}

// Next waiting: every waiting agent in turn, oldest first, and then again.
async function nextWaiting(browser, fixture, watched) {
  const { origin } = fixture;
  // Where the last jump put the operator: a quick shell, or a pane or terminal.
  const place = (page) => page.evaluate((drawer) => {
    const input = document.activeElement;
    if (!input?.matches(".xterm-helper-textarea")) return "";
    if (input.closest(drawer)) return "shell";
    return input.closest(".ws-cell")?.dataset.wsSession ?? document.querySelector(".persea-unified-tag").textContent.match(/s\d/)[0];
  }, DRAWER);
  const cycle = async (page, expected, label) => {
    for (const [index, target] of expected.entries()) {
      await page.locator("button:visible", { hasText: /^\d waiting$/ }).click();
      const until = Date.now() + 7000;
      while (await place(page) !== target && Date.now() < until) await page.waitForTimeout(40);
      assert.equal(await place(page), target, `${label}: jump ${index + 1} of ${expected.join(", ")}`);
      await page.waitForTimeout(150);
    }
  };

  const id = await seed(fixture);
  await postControl(origin, { agents: { s1: waiting(1, 300), [HERE]: waiting(5, 200), s2: waiting(2, 100), [BETA]: agent(6, "idle") } });
  const workspace = async (expected, label) => {
    const { context, page } = await openPage(browser, DESKTOP, watched);
    try {
      await openWorkspace(page, origin);
      await page.locator('.ws-cell[data-ws-session="s1"] .xterm-screen').click();
      await cycle(page, expected, label);
    } finally {
      await context.close();
    }
  };
  await workspace(["shell", "s2", "s1", "shell", "s2", "s1"], "workspace");
  // The next one can wait in another workspace, beside a pane that also waits.
  await postControl(origin, { agents: { s1: waiting(1, 400), [HERE]: agent(5, "idle"), [BETA]: waiting(6, 300), s2: waiting(2, 200), s3: waiting(3, 100) } });
  await workspace(["shell", "s2", "s3", "s1", "shell"], "two workspaces");
  assert.equal((await shellState(origin, BETA)).workspaceScope, `ws:${id.Beta}`);

  await postControl(origin, { agents: { s1: waiting(1, 300), [SOLO]: waiting(7, 200), s2: waiting(2, 100), [BETA]: agent(6, "idle"), s3: null } });
  const terminal = await openPage(browser, DESKTOP, watched);
  try {
    await openStandalone(terminal.page, origin);
    await terminal.page.waitForFunction(() => document.title.startsWith("(3)"));
    // Six consecutive clicks without reopening Agents must refresh consumed
    // one-time handles automatically with zero 410 reconnect errors.
    await cycle(terminal.page, ["shell", "s2", "s1", "shell", "s2", "s1"], "terminal continuous");
    // The operator opens the waiting shell without the button: go on after it.
    await openAgentsMenu(terminal.page, "button.persea-unified-agents");
    await terminal.page.waitForResponse((response) => new URL(response.url()).pathname === "/api/inventory");
    await row(terminal.page, "Agent 7").locator(".persea-agent-row__main").click();
    await expectShown(terminal.page, SOLO, "the waiting shell");
    await cycle(terminal.page, ["s2"], "terminal, after a shell opened from the menu");
  } finally {
    await terminal.context.close();
  }
}

// A broker of an earlier release lists the agents of quick shells, but not the
// workspace of each shell. No page may take that for "belongs nowhere".
async function earlierBroker(browser, fixture, watched) {
  const { origin } = fixture;
  const id = await seed(fixture);
  // The pages cannot fill the gap from their own list of quick shells yet.
  await postControl(origin, { inventoryScopes: false, ephemeralListFault: true });
  const workspace = await openPage(browser, DESKTOP, watched);
  try {
    const { page } = workspace;
    await openWorkspace(page, origin);
    await openAgentsMenu(page);
    await page.locator(`${SHELLS} .persea-agent-row`).nth(2).waitFor();
    assert.deepEqual((await rowsIn(page, SHELLS)).map((item) => item.place), ["Workspace unknown", "Workspace unknown", "Workspace unknown"]);
    await postControl(origin, { ephemeralListFault: false });
    await row(page, "Agent 6").locator(".persea-agent-row__main").click();
    await expectShown(page, BETA, "Beta's shell");
    assert.equal(await workspaceName(page), "Beta", "the page asked where the shell belongs, and went there");
    assert.equal((await shellState(origin, BETA)).workspaceScope, `ws:${id.Beta}`);
    assert.equal(await page.getByText("Moved quick shell here").count(), 0);

    // With a list of its own, the page names each workspace again.
    await openAgentsMenu(page);
    await page.locator(".persea-agent-row__place", { hasText: "Alpha" }).waitFor();
    assert.deepEqual((await rowsIn(page, SHELLS)).map((item) => [item.name, item.place]), [
      ["Agent 6", ""], ["Agent 5", "Alpha"], ["Agent 7", "Moves here from the standalone terminal"],
    ]);
    await page.locator("button.persea-agents-menu__all-link:visible").click();
    await page.locator(".agent-card", { hasText: "Agent 6" }).waitFor();
    assert.deepEqual((await dashboardGroups(page)).find((group) => group.name === "Quick shells").cards,
      ["Agent 6 @ Beta", "Agent 5 @ Alpha", "Agent 7 @ Standalone terminal"]);
  } finally {
    await workspace.context.close();
  }

  // The Dashboard page has no list of its own, and says that it does not know.
  const dashboard = await openPage(browser, DESKTOP, watched);
  try {
    await dashboard.page.goto(`${origin}/#section=agents`);
    await dashboard.page.locator(".agent-card", { hasText: "Agent 6" }).waitFor();
    const cards = (await dashboardGroups(dashboard.page)).find((group) => group.name === "Quick shells").cards;
    assert.deepEqual(cards.map((card) => card.split(" @ ")[1]), ["Workspace unknown", "Workspace unknown", "Workspace unknown"]);
  } finally {
    await dashboard.context.close();
  }

  // The terminal view cannot go to a workspace. The shell stays where it is
  // until the operator, now told where that is, chooses it again.
  await postControl(origin, { ephemeralListFault: true });
  const terminal = await openPage(browser, DESKTOP, watched);
  try {
    const { page } = terminal;
    await openStandalone(page, origin);
    await openAgentsMenu(page, "button.persea-unified-agents");
    await page.locator(".persea-agent-row__place", { hasText: "Workspace unknown" }).nth(2).waitFor();
    await postControl(origin, { ephemeralListFault: false });
    await row(page, "Agent 6").locator(".persea-agent-row__main").click();
    await page.getByText("That quick shell belongs to Beta. Choose it again to move it here.").first().waitFor();
    assert.equal((await shellState(origin, BETA)).workspaceScope, `ws:${id.Beta}`, "nothing moved");
    await openAgentsMenu(page, "button.persea-unified-agents");
    await row(page, "Agent 6").locator(".persea-agent-row__main").click();
    await expectShown(page, BETA, "after the second choice");
    assert.equal((await shellState(origin, BETA)).workspaceScope, "standalone");
  } finally {
    await terminal.context.close();
  }

  // Standalone Next waiting must not move another workspace's shell on the first click,
  // even after shell discovery succeeded on a v2 broker.
  const id2 = await seed(fixture);
  await postControl(origin, {
    inventoryScopes: false,
    ephemeralListFault: false,
    agents: { s1: agent(1, "idle"), s2: agent(2, "idle"), [BETA]: waiting(6, 300), [SOLO]: agent(7, "idle") },
  });
  const nextTerm = await openPage(browser, DESKTOP, watched);
  try {
    const { page } = nextTerm;
    await openStandalone(page, origin);
    await page.locator("button.persea-unified-next-attn").waitFor({ state: "visible" });
    await page.locator("button.persea-unified-next-attn").click();
    await page.getByText("That quick shell belongs to another workspace. Choose it again to move it here.").first().waitFor();
    assert.equal((await shellState(origin, BETA)).workspaceScope, `ws:${id2.Beta}`, "Next waiting did not steal Beta's shell");
  } finally {
    await nextTerm.context.close();
  }

  // Two-device stale scope: Device A (Alpha, with HERE already attached) sees SOLO in
  // standalone while Device B moves SOLO into Beta. Selecting the stale row on Device A
  // must refresh scope and switch to Beta rather than pulling SOLO into Alpha.
  const id3 = await seed(fixture);
  const staleWs = await openPage(browser, DESKTOP, watched);
  try {
    const { page } = staleWs;
    await openWorkspace(page, origin);
    await page.locator("button.ws-workspace-quick-shell").click();
    await expectShown(page, HERE, "Alpha's shell attached");
    await page.locator("button.ws-workspace-quick-shell").click();
    await openAgentsMenu(page);
    await row(page, "Agent 7").waitFor();
    // Simulate Device B moving SOLO to Beta while Device A's menu stays open.
    await postControl(origin, { ephemeralScopes: { [SOLO]: `ws:${id3.Beta}` } });
    await row(page, "Agent 7").locator(".persea-agent-row__main").click();
    await expectShown(page, SOLO, "SOLO opened in Beta");
    assert.equal(await workspaceName(page), "Beta", "switched to Beta instead of stealing SOLO into Alpha");
    assert.equal((await shellState(origin, SOLO)).workspaceScope, `ws:${id3.Beta}`, "SOLO remained in Beta");
  } finally {
    await staleWs.context.close();
  }
}

// An inventory answer from before a change must not undo it or stand in for it.
async function lateInventory(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture);
  const workspace = await openPage(browser, DESKTOP, watched);
  try {
    const { page } = workspace;
    await openWorkspace(page, origin);
    let held = await holdNextInventory(page);
    await openAgentsMenu(page);
    await held.asked;
    await row(page, "Agent 5").locator('[data-ref-action="keep"]').click();
    await expectShown(page, HERE, "Keep");
    const keepBar = page.locator(`${DRAWER} form.persea-quick-shell__keep`);
    await keepBar.locator('[name="session_name"]').fill("kept-agent");
    await keepBar.getByRole("button", { name: "Keep", exact: true }).click();
    const pane = page.locator('.ws-cell[data-ws-session="kept-agent"][data-ws-state="live"]');
    await pane.waitFor();
    await held.release();
    assert.equal(await pane.count(), 1, "the new pane stays");
    await openAgentsMenu(page);
    assert.deepEqual((await rowsIn(page, SHELLS)).map((item) => item.name), ["Agent 6", "Agent 7"], "a session now, and not a quick shell");
    assert.equal(await row(page, "Agent 5").count(), 1);

    // A waiting shell that closes leaves the counts at once, and for good.
    await row(page, "Agent 6").locator(".persea-agent-row__main").click();
    await expectShown(page, BETA, "Beta's shell");
    await agentsLabel(page, "Agents, 5 running, 1 need attention");
    held = await holdNextInventory(page);
    await openAgentsMenu(page);
    await held.asked;
    await page.keyboard.press("Escape");
    await closeShownShell(page);
    await agentsLabel(page, "Agents, 4 running");
    await held.release();
    assert.equal(await page.locator("button.ws-workspace-agents").getAttribute("aria-label"), "Agents, 4 running", "the late answer brings nothing back");
    assert.equal(await page.title(), "Beta \u00b7 Persea Terminal");
  } finally {
    await workspace.context.close();
  }

  await postControl(origin, { agents: { [SOLO]: agent(7, "attention") } });
  const terminal = await openPage(browser, DESKTOP, watched);
  try {
    const { page } = terminal;
    await openStandalone(page, origin);
    await page.waitForFunction(() => document.title.startsWith("(1)"));
    await openAgentsMenu(page, "button.persea-unified-agents");
    await row(page, "Agent 7").locator(".persea-agent-row__main").click();
    await expectShown(page, SOLO, "the shell of this page");
    const held = await holdNextInventory(page);
    await openAgentsMenu(page, "button.persea-unified-agents");
    await held.asked;
    await page.keyboard.press("Escape");
    await closeShownShell(page);
    await page.waitForFunction(() => !document.title.startsWith("("), undefined, { timeout: 5000 });
    await held.release();
    assert.equal(/^\(/.test(await page.title()), false, "the late answer brings nothing back");
  } finally {
    await terminal.context.close();
  }
}

(async () => {
  const browser = await launchBrowser(ENGINE);
  const only = process.env.PERSEA_ONLY_CASE;
  const cases = Object.entries({
    "workspace menu": menuInWorkspace,
    "keep, next waiting and close": keepAndClose,
    "standalone desktop": (...args) => standalone(...args, DESKTOP),
    "standalone phone": (...args) => standalone(...args, PHONE),
    "dashboard page": dashboardPage,
    "dashboard overlay": dashboardOverlay,
    "next waiting in turn": nextWaiting,
    "earlier broker": earlierBroker,
    "late inventory answer": lateInventory,
  }).filter(([name]) => !only || name.includes(only));
  // Each lane has a fixture of its own and takes the next case when it is free.
  const lane = async () => {
    const fixture = await startWorkspaceFixture(UI, { tls: ENGINE === "webkit", playwrightScreenshotStyle: true });
    try {
      for (let next = cases.shift(); next; next = cases.shift()) {
        const [name, run] = next;
        const watched = [];
        await run(browser, fixture, watched);
        assert.deepEqual(watched, [], `${name}: console, page errors and failed requests`);
        console.log(`ok - ${name}`);
      }
    } finally {
      await fixture.close();
    }
  };
  try {
    await Promise.all([lane(), lane(), lane()]);
  } finally {
    await browser.close();
  }
  console.log(`quick-shell agents passed (${ENGINE})`);
})().catch((error) => { console.error(error); process.exit(1); });
