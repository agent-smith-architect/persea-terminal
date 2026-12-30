"use strict";
// Agents that run in quick shells: they count and sort like every other agent,
// and opening one goes to the page it belongs to instead of moving it silently.
// Insert puts a reference into the quick shell if the operator worked there last.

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
    await page.waitForFunction((selector) => document.querySelector(selector)?.contains(document.activeElement), DRAWER);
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

// The cards can come before the list of workspaces that names their places.
const betaCard = (page) => page.locator(".agent-card", { hasText: "Agent 6" }).filter({ hasText: "Beta" });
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
    await betaCard(page).waitFor();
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
    await betaCard(page).waitFor();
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
    await betaCard(page).waitFor();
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
    const named = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/workspaces");
    await openAgentsMenu(page, "button.persea-unified-agents");
    await page.locator(".persea-agent-row__place", { hasText: "Workspace unknown" }).nth(2).waitFor();
    await named;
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

// --- Insert puts a reference into the Composer that the operator worked in last.

const REF = '[tmux=s1 agent=claude name="Agent 1" handle=ag_k7v2aaab]';
const PAUSED = "Attach this quick shell or focus a live pane to insert";
const TEXTAREA = ".attachment-page__composer-textarea";
const SHELL_PANES = `${DRAWER} .persea-quick-shell__pane:not([hidden])`;
const cell = (page, name) => page.locator(`.ws-cell[data-ws-session="${name}"]`);

// As seed(), with two shells in Alpha and two in the standalone terminal.
async function seedInsert(fixture) {
  const id = await seed(fixture);
  await postControl(fixture.origin, { ephemeralScopes: { [BETA]: `ws:${id.Alpha}` } });
  return id;
}

// Answers the requests for a reference. `hold` keeps the next answer back until
// the returned function is called.
async function answerRefs(page) {
  const sources = [];
  let gate; let asked;
  await page.route("**/api/agent-sessions/*/ref", async (route) => {
    sources.push(route.request().postDataJSON().destination_source);
    const wait = gate;
    gate = undefined;
    asked?.();
    await wait;
    const handle = new URL(route.request().url()).pathname.split("/").at(-2);
    await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ handle, destination_realm: "local", file_staged: true, path: "/srv/ref.json", text: REF, descriptor: { handle } }) });
  });
  return {
    sources,
    hold() {
      let release;
      gate = new Promise((done) => { release = done; });
      const sent = new Promise((done) => { asked = done; });
      return { sent, release: async () => { release(); await page.waitForTimeout(250); } };
    },
  };
}

// Every Composer with text in it: a pane by its session, a quick shell by its tab.
const drafts = (page) => page.evaluate((selector) => {
  const tabs = [...document.querySelectorAll('.persea-quick-shell button.persea-quick-shell__tab[role="tab"]')]
    .sort((a, b) => Number(a.closest(".persea-quick-shell__tab-item")?.dataset.tabIndex ?? 0) - Number(b.closest(".persea-quick-shell__tab-item")?.dataset.tabIndex ?? 0))
    .map((tab) => tab.getAttribute("aria-controls"));
  return Object.fromEntries([...document.querySelectorAll(selector)].filter((node) => node.value !== "").map((node) => {
    const shell = node.closest(".persea-quick-shell__pane");
    return [shell ? `tab ${tabs.indexOf(shell.id) + 1}` : node.closest(".ws-cell")?.dataset.wsSession ?? "terminal", node.value];
  }));
}, TEXTAREA);

// Writes a draft and leaves the cursor inside it.
async function write(pane, text, at) {
  const area = pane.locator(TEXTAREA);
  if (!await area.isVisible()) await pane.getByRole("button", { name: "Open composer" }).first().click();
  await area.fill(text);
  await area.evaluate((node, place) => { node.focus(); node.setSelectionRange(place, place); }, at);
}
async function clearDrafts(page) {
  for (const area of await page.locator(TEXTAREA).all()) if (await area.isVisible()) await area.fill("");
}

const insertButton = (page) => row(page, "Agent 1").locator('[data-ref-action="insert"]');
async function insertFromMenu(page, button) {
  await openAgentsMenu(page, button);
  await row(page, "Agent 1").hover();
  await insertButton(page).click();
}
// The reference is in one place only, and that Composer has the focus again.
async function expectInserted(page, where, text, label) {
  await page.waitForFunction(([selector, ref]) => [...document.querySelectorAll(selector)].some((node) => node.value.includes(ref)), [TEXTAREA, REF]).catch(() => {});
  assert.deepEqual(await drafts(page), { [where]: text }, `${label}: inserted there and nowhere else`);
  await page.locator(".persea-agents-menu").waitFor({ state: "hidden" });
  assert.deepEqual(await page.evaluate((ref) => {
    const node = document.activeElement;
    return { text: node.value, cursor: node.value?.slice(0, node.selectionStart).trimEnd().endsWith(ref) };
  }, REF), { text, cursor: true }, `${label}: that Composer has the focus, with the cursor after the reference`);
}

// Holds what is asked of the list of quick shells, or a new one, until the
// returned function is called. `drawerOpen` lets through what comes before the drawer.
async function holdShells(page, method = "GET", drawerOpen = false) {
  let open;
  const gate = new Promise((done) => { open = done; });
  const path = (url) => url.pathname === "/api/ephemeral-shells";
  const answer = async (route) => {
    if (route.request().method() === method && (!drawerOpen || await page.locator(DRAWER).isVisible())) await gate;
    await route.continue().catch(() => {});
  };
  await page.route(path, answer);
  return async () => { open(); await page.unroute(path, answer); };
}
const state = (button) => button.evaluate((node) => [node.getAttribute("aria-disabled"), node.title]);
const agentCard = (page) => page.locator(".agent-card", { hasText: "Agent 1" }).locator('[data-ref-action="insert"]');

const openDrawerFrom = async (page, button) => {
  await page.locator(button).click();
  await page.locator(`${SHELL_PANES} .xterm-rows`, { hasText: "persea-ephem" }).waitFor();
};

async function insertInWorkspace(browser, fixture, watched) {
  const { origin } = fixture;
  await seedInsert(fixture);
  const { context, page } = await openPage(browser, { viewport: { width: 1400, height: 900 } }, watched);
  try {
    const refs = await answerRefs(page);
    await openWorkspace(page, origin);
    await openDrawerFrom(page, "button.ws-workspace-quick-shell");
    const tabs = page.locator(`${DRAWER} button.persea-quick-shell__tab[role="tab"]`);
    const shell = async (n) => page.locator(`#${await page.locator(`${DRAWER} .persea-quick-shell__tab-item[data-tab-index="${n}"] > button[role="tab"]`).getAttribute("aria-controls")}`);

    // A draft with the cursor in its middle, and a click on the header in between.
    await write(page.locator(SHELL_PANES), "ask  about it", 4);
    await insertFromMenu(page);
    await expectInserted(page, "tab 1", `ask ${REF} about it`, "one quick shell");

    // Two side by side: the one that was worked in, and not its neighbour.
    await tabs.nth(1).click();
    await page.locator(`${SHELL_PANES} .xterm-rows`, { hasText: BETA }).waitFor();
    await page.locator(`${DRAWER} .persea-quick-shell__btn--split`).click();
    await (await shell(1)).locator(".xterm-screen").waitFor();
    assert.equal(await page.locator(SHELL_PANES).count(), 2);
    await clearDrafts(page);
    await write(await shell(2), "second  shell", 7);
    await insertFromMenu(page);
    await expectInserted(page, "tab 2", `second ${REF} shell`, "the second of two");
    await clearDrafts(page);
    await write(await shell(1), "first  shell", 6);
    await insertFromMenu(page);
    await expectInserted(page, "tab 1", `first ${REF} shell`, "the first of two");

    // The same from the Dashboard, which covers the drawer.
    await clearDrafts(page);
    await write(await shell(2), "from  above", 5);
    await openAgentsMenu(page);
    await page.locator("button.persea-agents-menu__all-link:visible").click();
    const card = agentCard(page);
    await card.waitFor();
    assert.equal(await card.getAttribute("title"), "Insert reference into active Composer");
    await card.click();
    await expectInserted(page, "tab 2", `from ${REF} above`, "from the Dashboard");
    assert.equal(await page.locator(".agent-card").first().isVisible().catch(() => false), false, "the Dashboard closes");
    assert.equal(await page.locator(DRAWER).isVisible(), true, "the drawer stays");
    assert.equal(new Set(refs.sources).size, 2, "each quick shell is asked for as itself");

    // Back in a pane of the workspace, with the drawer still open.
    await clearDrafts(page);
    await cell(page, "s1").locator(".xterm-screen").click({ position: { x: 30, y: 30 } });
    await insertFromMenu(page);
    await expectInserted(page, "s1", REF, "a pane of the workspace");
    assert.equal(refs.sources.slice(0, -1).includes(refs.sources.at(-1)), false, "the file goes to that pane");
    assert.equal(await page.locator(DRAWER).isVisible(), true, "the drawer stays");

    // In the quick shell again, and then without it.
    await clearDrafts(page);
    await (await shell(1)).locator(".xterm-screen").click();
    await page.locator(`${DRAWER} .persea-quick-shell__btn--minimize`).click();
    await page.locator(DRAWER).waitFor({ state: "hidden" });
    await insertFromMenu(page);
    await expectInserted(page, "s1", REF, "minimized");
  } finally {
    await context.close();
  }

  // A panel that takes the drawer's place closes it, and moves no focus to a pane.
  const beside = await openPage(browser, { viewport: { width: 1400, height: 900 } }, watched);
  try {
    const { page: other } = beside;
    await answerRefs(other);
    await postControl(origin, { noteRealms: ["local"] });
    await other.addInitScript(() => localStorage.setItem("persea-quick-shell-prefs-v1", JSON.stringify({ dock: "right", rightPct: 45 })));
    await openWorkspace(other, origin);
    await openDrawerFrom(other, "button.ws-workspace-quick-shell");
    await other.locator(`${SHELL_PANES} .xterm-screen`).click();
    await other.locator("button.ws-workspace-notes").click();
    await other.locator(DRAWER).waitFor({ state: "hidden" });
    assert.equal(await other.evaluate(() => document.activeElement.closest(".ws-cell") === null), true, "no pane has the focus");
    await insertFromMenu(other);
    await other.waitForFunction(([selector, ref]) => [...document.querySelectorAll(selector)].some((node) => node.value.includes(ref)), [TEXTAREA, REF]);
    assert.deepEqual(await drafts(other), { s1: REF }, "closed by another panel");
  } finally {
    await beside.context.close();
  }
}

// Only what a case had refused on purpose, such as the handles of a connection that it dropped.
function expectRefused(watched, status, ...paths) {
  assert.deepEqual(watched.splice(0).filter((line) => !paths.some((path) => line === `${status} ${path}`) && !line.includes(`status of ${status}`)), []);
}

// A quick shell that takes no text gives no target. The pane behind it is none either.
async function insertWithoutTarget(browser, fixture, watched) {
  const { origin } = fixture;
  await seedInsert(fixture);
  const { context, page } = await openPage(browser, { viewport: { width: 1400, height: 900 } }, watched);
  try {
    const refs = await answerRefs(page);
    await openWorkspace(page, origin);
    await openDrawerFrom(page, "button.ws-workspace-quick-shell");
    const tabs = page.locator(`${DRAWER} .persea-quick-shell__tablist [role="tab"]`);
    await tabs.nth(0).focus();
    await page.keyboard.press("ArrowRight");
    const attach = page.locator(`${SHELL_PANES} .persea-quick-shell__btn--attach`);
    await attach.waitFor();

    const refused = async (label) => {
      await openAgentsMenu(page);
      await row(page, "Agent 1").hover();
      assert.deepEqual(await state(insertButton(page)), ["true", PAUSED], label);
      await insertButton(page).evaluate((node) => node.click());
      await page.waitForTimeout(150);
      assert.deepEqual([await drafts(page), refs.sources], [{}, []], `${label}: nothing inserted, nothing asked for`);
    };
    await refused("paused");
    await page.locator("button.persea-agents-menu__all-link:visible").click();
    const card = agentCard(page);
    await card.waitFor();
    assert.deepEqual(await state(card), ["true", PAUSED], "paused, in the Dashboard");
    await card.evaluate((node) => node.click());
    await page.locator(".agent-card", { hasText: "Agent 1" }).getByText(PAUSED).or(page.getByText(PAUSED)).first().waitFor({ state: "attached" });
    assert.deepEqual([await drafts(page), refs.sources], [{}, []], "the Dashboard inserts nothing either");
    await page.keyboard.press("Escape");
    await page.locator(".agent-card").first().waitFor({ state: "hidden" });

    // While it connects Insert is off, and an open menu turns it on when it is live.
    const turns = async (off, label) => {
      await page.waitForFunction((want) => (document.querySelector('.persea-agents-menu .persea-agent-row [data-ref-action="insert"]').getAttribute("aria-disabled") === "true") === want, off);
      assert.equal(await page.locator(".persea-agents-menu").isVisible(), true, `${label}: the menu is still open`);
    };
    let release = await holdShells(page);
    await attach.click();
    await refused("connecting");
    await release();
    await turns(false, "live");
    // The same while a live one lost its connection.
    release = await holdShells(page);
    await postControl(origin, { dropEphemeralSocket: true });
    await turns(true, "connection lost");
    assert.deepEqual(await state(insertButton(page)), ["true", PAUSED]);
    await release();
    await turns(false, "live again");
    await row(page, "Agent 1").hover();
    await insertButton(page).click();
    await expectInserted(page, "tab 2", REF, "live again");
  } finally {
    await context.close();
    // Drain 410 handle refusals after close so a sibling tab's late reconnect
    // after dropEphemeralSocket does not land after the check.
    expectRefused(watched, 410, "/api/attachment-handles");
  }
}

// The operator goes elsewhere while the reference is on its way.
async function insertTargetChanged(browser, fixture, watched) {
  const { origin } = fixture;
  await seedInsert(fixture);
  const { context, page } = await openPage(browser, { viewport: { width: 1400, height: 900 } }, watched);
  try {
    const refs = await answerRefs(page);
    await openWorkspace(page, origin);
    await openDrawerFrom(page, "button.ws-workspace-quick-shell");
    const tabs = page.locator(`${DRAWER} .persea-quick-shell__tablist [role="tab"]`);
    await tabs.nth(1).click();
    await page.locator(`${SHELL_PANES} .xterm-rows`, { hasText: BETA }).waitFor();
    for (const [label, leave] of [
      ["another tab", () => tabs.nth(0).click()],
      ["a pane of the workspace", () => cell(page, "s1").locator(".xterm-screen").click({ position: { x: 30, y: 30 } })],
      ["minimized", () => page.locator(`${DRAWER} .persea-quick-shell__btn--minimize`).click()],
    ]) {
      await tabs.nth(1).click();
      await page.locator(`${SHELL_PANES} .xterm-screen`).click();
      const held = refs.hold();
      await insertFromMenu(page);
      await held.sent;
      await leave();
      await held.release();
      assert.deepEqual(await drafts(page), {}, `${label}: the reference goes nowhere`);
    }
    // Back in time, it still arrives.
    await openDrawerFrom(page, "button.ws-workspace-quick-shell");
    await page.locator(`${SHELL_PANES} .xterm-screen`).click();
    const held = refs.hold();
    await insertFromMenu(page);
    await held.sent;
    await held.release();
    await expectInserted(page, "tab 2", REF, "undisturbed");
  } finally {
    await context.close();
  }
}

// Alt+Shift+F6 leads through the header, and still from the quick shell.
async function insertByKeys(browser, fixture, watched) {
  await seedInsert(fixture);
  const { context, page } = await openPage(browser, { viewport: { width: 1400, height: 900 } }, watched);
  const chord = async (key) => { await page.keyboard.press("Alt+Shift+F6"); await page.keyboard.press(key); };
  const openCard = async () => {
    await chord("d");
    await page.locator('.ws-dashboard-overlay .dashboard-navigation button[aria-controls="dashboard-agents"]').click();
    await agentCard(page).waitFor();
  };
  try {
    await answerRefs(page);
    await openWorkspace(page, fixture.origin);
    await cell(page, "s1").locator(".xterm-screen").click({ position: { x: 30, y: 30 } });
    await openDrawerFrom(page, "button.ws-workspace-quick-shell");
    const terminal = page.locator(`${SHELL_PANES} .xterm-screen`);
    await terminal.click();
    await chord("a");
    await row(page, "Agent 1").hover();
    await insertButton(page).click();
    await expectInserted(page, "tab 1", REF, "A, live");
    await clearDrafts(page);
    await terminal.click();
    await openCard();
    await agentCard(page).click();
    await expectInserted(page, "tab 1", REF, "D, live");

    await clearDrafts(page);
    const tabs = page.locator(`${DRAWER} .persea-quick-shell__tablist [role="tab"]`);
    await tabs.nth(0).focus();
    await page.keyboard.press("ArrowRight");
    await page.locator(`${SHELL_PANES} .persea-quick-shell__btn--attach`).waitFor();
    await chord("a");
    assert.deepEqual(await state(insertButton(page)), ["true", PAUSED], "A, paused");
    await page.keyboard.press("Escape");
    await tabs.nth(1).focus();
    await openCard();
    assert.deepEqual(await state(agentCard(page)), ["true", PAUSED], "D, paused");
    await page.keyboard.press("Escape");
    await page.locator(".agent-card").first().waitFor({ state: "hidden" });

    // T goes from a pane to the paused shell, which has no terminal to focus.
    await cell(page, "s1").locator(".xterm-screen").click({ position: { x: 30, y: 30 } });
    await chord("t");
    assert.equal(await page.evaluate(() => document.activeElement.className), "persea-quick-shell__pane-state", "T focuses the notice");
    assert.equal(await page.locator(DRAWER).isVisible(), true);
    await openAgentsMenu(page);
    assert.deepEqual(await state(insertButton(page)), ["true", PAUSED], "T, paused");
    await page.keyboard.press("Escape");
    // Escape in the picker still leads back to the pane.
    await cell(page, "s1").locator(".xterm-screen").click({ position: { x: 30, y: 30 } });
    await chord("Escape");
    assert.equal(await page.evaluate(() => document.activeElement.closest(".ws-cell")?.dataset.wsSession), "s1");
  } finally {
    await context.close();
  }
}

// A quick shell that arrives late does not take the focus from where the operator went.
const LATE = [["an attachment", "GET", true], ["a list and a new shell", "GET", false], ["a new shell", "POST", false]];
// Chosen in the Agents menu, from the other view. The workspace asks for a list before it opens the drawer, and again after.
const LATE_MOVES = [["a moved shell", "GET", true, "main"], ["a moved shell, drawer open", "GET", true, "main"], ["a moved shell to keep", "GET", true, "keep"]];
const lateShells = (list) => async (browser, fixture, watched) => {
  const { origin } = fixture;
  for (const [label, method, running, choice] of list) {
    for (const view of ["workspace", "terminal"]) {
      const drawerOpen = label.endsWith("drawer open");
      if (drawerOpen && view === "terminal") continue;
      const name = `${label}, ${view}`;
      await seedInsert(fixture);
      if (!running) await postControl(origin, { killEphemeral: true });
      const { context, page } = await openPage(browser, { viewport: { width: 1400, height: 900 } }, watched);
      try {
        await answerRefs(page);
        const [opener, agents, pane, where] = view === "workspace"
          ? ["button.ws-workspace-quick-shell", "button.ws-workspace-agents", cell(page, "s1"), "s1"]
          : ["button.persea-unified-quick-shell", "button.persea-unified-agents", page.locator("#app"), "terminal"];
        await page.addInitScript(() => localStorage.setItem("persea-quick-shell-prefs-v1", JSON.stringify({ dock: "right", rightPct: 45 })));
        await (view === "workspace" ? openWorkspace : openStandalone)(page, origin);
        await page.locator(opener).waitFor();
        const [mover, shown] = !choice ? [undefined, "persea-ephem"] : view === "workspace" ? ["Agent 7", SOLO] : ["Agent 5", HERE];
        if (mover) {
          await openAgentsMenu(page, agents);
          await row(page, mover).locator(".persea-agent-row__place", { hasText: "Moves here" }).waitFor();
          await row(page, mover).hover();
        }
        const release = await holdShells(page, method, drawerOpen);
        await (mover ? row(page, mover).locator(choice === "keep" ? '[data-ref-action="keep"]' : ".persea-agent-row__main") : page.locator(opener)).click();
        if (!mover || drawerOpen) await page.locator(DRAWER).waitFor();
        if (method === "POST") await page.locator(DRAWER).getByText("Starting quick shell").first().waitFor();
        await pane.locator(".xterm-screen").first().click({ position: { x: 30, y: 30 } });
        await write(pane, "ask  about it", 4);
        await openAgentsMenu(page, agents);
        await release();
        await page.locator(`${SHELL_PANES} .xterm-rows`, { hasText: shown }).waitFor();
        if (choice === "keep") await page.locator(`${DRAWER} form.persea-quick-shell__keep`).waitFor();
        await page.waitForTimeout(300);
        assert.equal(await page.evaluate(() => document.activeElement.className), "persea-agents-menu__search", `${name}: the search keeps the focus`);
        await row(page, "Agent 1").hover();
        await insertButton(page).click();
        await expectInserted(page, where, `ask ${REF} about it`, name);
      } finally {
        await context.close();
      }
    }
  }
};

// Alpha and Gamma show the same sessions in the same panes.
async function insertAcrossWorkspaces(browser, fixture, watched) {
  const { origin } = fixture;
  await seedInsert(fixture);
  await postControl(origin, { workspace: { name: "Gamma", tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("s1"), leaf("s2")] } } });
  const { context, page } = await openPage(browser, { viewport: { width: 1400, height: 900 } }, watched);
  const go = async (name) => {
    await page.locator(`.ws-workspace-tab[data-ws-workspace="${name}"]`).click();
    await page.waitForFunction((want) => new URLSearchParams(location.hash.slice(1)).get("name") === want, name);
    await page.locator('.ws-cell[data-ws-session="s1"][data-ws-state="live"] .xterm-screen').click({ position: { x: 30, y: 30 } });
  };
  try {
    const refs = await answerRefs(page);
    await openWorkspace(page, origin);
    await go("Alpha");
    const held = refs.hold();
    await insertFromMenu(page);
    await held.sent;
    await go("Gamma");
    await held.release();
    assert.deepEqual(await drafts(page), {}, "the reference was meant for the other workspace");
    await insertFromMenu(page);
    await expectInserted(page, "s1", REF, "in Gamma itself");

    // A quick shell can go along to the other workspace, with its draft.
    await clearDrafts(page);
    await go("Alpha");
    await openDrawerFrom(page, "button.ws-workspace-quick-shell");
    await expectShown(page, HERE, "in Alpha");
    const shell = page.locator(SHELL_PANES);
    await write(shell, "ask  about it", 4);
    const late = refs.hold();
    await insertFromMenu(page);
    await late.sent;
    await go("Gamma");
    await openDrawerFrom(page, "button.ws-workspace-quick-shell");
    await page.locator(".persea-quick-shell__btn--new-menu").click();
    await page.locator(".persea-quick-shell__realm-menu .persea-quick-shell__other-row", { hasText: "Agent 5" }).getByText("Move here").click();
    await expectShown(page, HERE, "moved to Gamma");
    const tab = Object.keys(await drafts(page));
    assert.equal(tab.length, 1, "with its draft");
    await late.release();
    assert.deepEqual(await drafts(page), { [tab]: "ask  about it" }, "the reference was meant for the shell in Alpha");
    await insertFromMenu(page);
    await expectInserted(page, tab[0], `ask ${REF} about it`, "in the moved shell itself");
  } finally {
    await context.close();
  }
}

// Every other place with an Insert button tells the same as the Agents menu.
async function insertAvailability(browser, fixture, watched) {
  const { origin } = fixture;
  await seedInsert(fixture);
  const workspace = await openPage(browser, { viewport: { width: 1400, height: 900 } }, watched);
  try {
    const { page } = workspace;
    const refs = await answerRefs(page);
    await openWorkspace(page, origin);
    await openDrawerFrom(page, "button.ws-workspace-quick-shell");
    await page.locator(`${SHELL_PANES} .xterm-screen`).click();
    await page.locator("a.ws-workspace-dashboard").click();
    const overlay = page.locator(".ws-dashboard-overlay");
    const session = overlay.locator("#dashboard-sessions .session-card", { hasText: "s1" }).first();
    await session.locator(".session-disclosure").click();
    const details = session.locator('[data-ref-action="insert"]');
    const both = async (expected, label) => {
      await page.waitForFunction((off) => [...document.querySelectorAll('.ws-dashboard-overlay [data-ref-action="insert"]')].every((node) => node.hasAttribute("aria-disabled") === off), expected[0] === "true");
      assert.deepEqual([await state(details), await state(agentCard(page))], [expected, expected], label);
    };
    const session0 = await state(details);
    assert.deepEqual([session0[0], session0[1] === PAUSED], [null, false], "session details, live");
    await overlay.locator('.dashboard-navigation button[aria-controls="dashboard-agents"]').click();
    await agentCard(page).waitFor();

    // The connection goes while a reference is on its way.
    const held = refs.hold();
    await agentCard(page).click();
    await held.sent;
    const release = await holdShells(page);
    await postControl(origin, { dropEphemeralSocket: true });
    await both(["true", PAUSED], "connection lost");
    await held.release();
    await both(["true", PAUSED], "still off when the reference is there");
    assert.deepEqual(await drafts(page), {}, "which goes nowhere");
    await release();
    await page.waitForFunction(() => !document.querySelector('.agent-card [data-ref-action="insert"]').hasAttribute("aria-disabled"));
    assert.deepEqual([await state(details), await state(agentCard(page))], [session0, [null, "Insert reference into active Composer"]], "live again");
    expectRefused(watched, 410, "/api/attachment-handles");
  } finally {
    await workspace.context.close();
  }

  await postControl(origin, { quickShells: [{ name: "persea-ephem-dddddddddddddddd", workspaceScope: "standalone" }] });
  const terminal = await openPage(browser, { viewport: { width: 1400, height: 900 } }, watched);
  try {
    const { page } = terminal;
    const refs = await answerRefs(page);
    await openStandalone(page, origin);
    await openDrawerFrom(page, "button.persea-unified-quick-shell");
    await page.locator(`${DRAWER} .persea-quick-shell__tablist [role="tab"][aria-selected="true"]`).focus();
    await page.keyboard.press("ArrowRight");
    const attach = page.locator(`${SHELL_PANES} .persea-quick-shell__btn--attach`);
    await attach.waitFor();
    await page.locator("#app .persea-unified-tag").click();
    await page.locator(".persea-session-switcher:visible").getByRole("tab", { name: /^Agents/ }).click();
    const insert = page.locator(".persea-session-switcher:visible .persea-agent-row", { hasText: "Agent 1" }).locator('[data-ref-action="insert"]');
    await insert.waitFor();
    assert.deepEqual(await state(insert), ["true", PAUSED], "the switcher of the terminal, paused");
    await insert.evaluate((node) => node.click());
    await page.waitForTimeout(150);
    assert.deepEqual([await drafts(page), refs.sources], [{}, []], "it inserts nothing");
    // The open list follows the quick shell.
    await attach.evaluate((node) => node.click());
    await page.waitForFunction(() => !document.querySelector('.persea-session-switcher .persea-agent-row [data-ref-action="insert"]').hasAttribute("aria-disabled"));
  } finally {
    await terminal.context.close();
  }
}

async function insertInTerminal(browser, fixture, watched) {
  const { origin } = fixture;
  await seedInsert(fixture);
  const agents = "button.persea-unified-agents";
  const { context, page } = await openPage(browser, { viewport: { width: 1400, height: 900 } }, watched);
  try {
    const refs = await answerRefs(page);
    await openStandalone(page, origin);
    await openDrawerFrom(page, "button.persea-unified-quick-shell");
    await write(page.locator(SHELL_PANES), "ask  about it", 4);
    await insertFromMenu(page, agents);
    await expectInserted(page, "tab 1", `ask ${REF} about it`, "the quick shell");

    await clearDrafts(page);
    const terminal = page.locator(".persea-unified-stage").filter({ hasNot: page.locator(".persea-quick-shell__pane") }).first();
    await terminal.locator(".xterm-screen").click({ position: { x: 30, y: 30 } });
    await insertFromMenu(page, agents);
    await expectInserted(page, "terminal", REF, "back in the terminal");
    assert.equal(await page.locator(DRAWER).isVisible(), true, "the drawer stays");
    assert.equal(new Set(refs.sources).size, 2, "each is asked for as itself");

    await clearDrafts(page);
    await page.locator(`${SHELL_PANES} .xterm-screen`).click();
    let held = refs.hold();
    await insertFromMenu(page, agents);
    await held.sent;
    await page.locator(`${DRAWER} .persea-quick-shell__btn--minimize`).click();
    await held.release();
    assert.deepEqual(await drafts(page), {}, "minimized on the way: it goes nowhere");
    await page.keyboard.press("Escape");
    await insertFromMenu(page, agents);
    await expectInserted(page, "terminal", REF, "minimized");
  } finally {
    await context.close();
  }

  // Paused, after a reload that opens nothing by itself.
  const again = await openPage(browser, { viewport: { width: 1400, height: 900 } }, watched);
  try {
    const { page: second } = again;
    await answerRefs(second);
    await postControl(origin, { quickShells: [{ name: "persea-ephem-dddddddddddddddd", workspaceScope: "standalone" }] });
    await openStandalone(second, origin);
    await openDrawerFrom(second, "button.persea-unified-quick-shell");
    await second.locator(`${DRAWER} .persea-quick-shell__tablist [role="tab"][aria-selected="true"]`).focus();
    await second.keyboard.press("ArrowRight");
    await second.locator(`${SHELL_PANES} .persea-quick-shell__btn--attach`).waitFor();
    await openAgentsMenu(second, agents);
    await row(second, "Agent 1").hover();
    assert.deepEqual(await insertButton(second).evaluate((node) => [node.getAttribute("aria-disabled"), node.title]), ["true", PAUSED], "paused, in the terminal view");
  } finally {
    await again.context.close();
  }
}

// --- Insert also goes to a note or a file that is being edited beside the terminals.

const VIEWS = {
  workspace: { open: openWorkspace, button: (name) => `button.ws-workspace-${name}`, pane: (page) => cell(page, "s1"), composer: "s1" },
  terminal: { open: openStandalone, button: (name) => `button.persea-unified-${name}`, pane: (page) => page.locator("#app"), composer: "terminal" },
};
const EDITOR_BUSY = "Finish saving or answer the question in the editor to insert";
const NOTE = ".persea-notes__editor";
const STAGED = ".persea-fb__edit-text";
const FILE = "/srv/repo/guide.txt";
const FILE_TEXT = "first line\nsecond line\n";
const FILE_STAT = { root_label: "repo", root_path: "/srv/repo", mod_time: "2026-01-01T00:00:00Z" };
const FILES = { local: {
  roots: [{ label: "repo", path: "/srv/repo" }],
  entries: {
    "/srv/repo": {
      stat: { ...FILE_STAT, path: "/srv/repo", rel_path: ".", name: "repo", kind: "dir", size: 0 },
      list: { ...FILE_STAT, path: "/srv/repo", truncated: false, entries: [{ name: "guide.txt", path: FILE, kind: "file", size: FILE_TEXT.length, mod_time: FILE_STAT.mod_time }] },
    },
    [FILE]: { stat: { ...FILE_STAT, path: FILE, rel_path: "guide.txt", name: "guide.txt", kind: "file", size: FILE_TEXT.length, sniffed_mime: "text/plain; charset=utf-8", is_binary: false }, content: FILE_TEXT },
  },
} };

async function openView(browser, fixture, watched, view, control) {
  const id = await seedInsert(fixture);
  await postControl(fixture.origin, typeof control === "function" ? control(id) : control);
  const { context, page } = await openPage(browser, { viewport: { width: 1500, height: 900 } }, watched);
  const refs = await answerRefs(page);
  await view.open(page, fixture.origin);
  return { context, page, refs };
}
const select = (area, from, to = from) => area.evaluate((node, [start, end]) => { node.focus(); node.setSelectionRange(start, end); }, [from, to]);
// Clicks a terminal where no drawer covers it.
async function clickTerminal(screen) {
  const position = await screen.evaluate((node) => {
    const box = node.getBoundingClientRect();
    for (let x = 30; x < box.width; x += 60) if (node.contains(document.elementFromPoint(box.left + x, box.top + 30))) return { x, y: 30 };
    return undefined;
  });
  await screen.click({ position });
}
// Presses a button of a drawer that the open menu can cover, and leaves the menu open.
const press = (button) => button.evaluate((node) => node.click());
const clickPane = (view, page) => clickTerminal(view.pane(page).locator(".xterm-screen").first());

// The reference is in that editor only, which has the focus again with the cursor after it.
async function expectInEditor(page, selector, text, label) {
  await page.waitForFunction(([target, ref]) => document.querySelector(target)?.value.includes(ref), [selector, REF]).catch(() => {});
  await page.locator(".persea-agents-menu").waitFor({ state: "hidden" });
  assert.deepEqual(await page.locator(selector).evaluate((node, ref) => ({
    text: node.value, focus: document.activeElement === node, cursor: node.value.slice(0, node.selectionStart).endsWith(ref) && node.selectionStart === node.selectionEnd,
  }), REF), { text, focus: true, cursor: true }, label);
  assert.deepEqual(await drafts(page), {}, `${label}: no Composer gets it`);
}
async function expectInComposer(view, page, label) {
  await insertFromMenu(page, view.button("agents"));
  await expectInserted(page, view.composer, REF, label);
  await clearDrafts(page);
}
// Lines that have room for the reference by their length in characters, but not in bytes.
const fillBytes = (area, lines, rest) => area.evaluate((node, [count, more]) => {
  node.value = `${"\u00e9".repeat(63)}\n`.repeat(count) + "x".repeat(more);
  node.focus();
  node.setSelectionRange(0, 0);
}, [lines, rest]);
async function expectTooLong(page, agents, area, label) {
  const before = await area.inputValue();
  await insertFromMenu(page, agents);
  await page.locator(".persea-agents-menu").getByText("Not inserted: too long for this editor").first().waitFor({ state: "attached" });
  assert.equal(await area.inputValue() === before, true, `${label}: the text stays as it is`);
  await page.keyboard.press("Escape");
}
async function expectBusy(page, agents, label) {
  await openAgentsMenu(page, agents);
  await row(page, "Agent 1").hover();
  assert.deepEqual(await state(insertButton(page)), ["true", EDITOR_BUSY], label);
}
// The open menu shows at once where Insert goes now, before its next refresh.
async function expectMenuTurns(page, place, label) {
  await page.waitForFunction((want) => {
    const button = document.querySelector('.persea-agents-menu .persea-agent-row [data-ref-action="insert"]');
    return !button.hasAttribute("aria-disabled") && button.title.includes(`into ${want} `);
  }, place, { timeout: 1500 }).catch(() => assert.fail(`${label}: Insert goes into ${place}`));
  assert.equal(await page.locator(".persea-agents-menu").isVisible(), true, `${label}: the menu is still open`);
  await page.keyboard.press("Escape");
}
// Holds the next such request, and then answers it with `status`, or lets it through without one.
async function holdNext(page, method, path, status) {
  let open; let sent;
  const gate = new Promise((done) => { open = done; });
  const asked = new Promise((done) => { sent = done; });
  const match = (url) => url.pathname === path;
  const answer = async (route) => {
    if (route.request().method() !== method) { await route.fallback(); return; }
    sent();
    await gate;
    await page.unroute(match, answer);
    await (status ? route.fulfill({ status, contentType: "application/json", body: JSON.stringify({ code: "io", error: "refused" }) }) : route.continue());
  };
  await page.route(match, answer);
  return { asked, release: open };
}

const insertInNote = (view) => async (browser, fixture, watched) => {
  const { context, page, refs } = await openView(browser, fixture, watched, view, {
    clearNotes: true, noteRealms: ["local"], seedNote: { realm: "local", name: "plan.md", title: "Plan", content: "before  after" },
  });
  const agents = view.button("agents");
  const note = page.locator(NOTE);
  const preview = page.locator(".persea-notes__preview-toggle");
  const saved = (text) => page.waitForFunction(async (want) => (await (await fetch("/api/notes/doc?realm=local&name=plan.md")).json()).content === want, text);
  try {
    // An open note that the operator only looks at does not take the reference.
    await clickPane(view, page);
    await page.locator(view.button("notes")).click();
    await page.locator(".persea-notes__list-item", { hasText: "Plan" }).waitFor();
    await expectInComposer(view, page, "a list of notes");

    await page.locator(".persea-notes__list-item", { hasText: "Plan" }).click();
    await note.click();
    await select(note, 7);
    await openAgentsMenu(page, agents);
    await row(page, "Agent 1").hover();
    assert.deepEqual(await state(insertButton(page)), [null, "Insert reference to Agent 1 into the note (Shift+Enter)"]);
    await insertButton(page).click();
    await expectInEditor(page, NOTE, `before ${REF} after`, "at the cursor");
    await saved(`before ${REF} after`);
    await page.keyboard.press("ControlOrMeta+z");
    assert.equal(await note.inputValue(), "before  after", "one Undo takes it back");
    await select(note, 0, 6);
    await insertFromMenu(page, agents);
    await expectInEditor(page, NOTE, `${REF}  after`, "over the selection");

    await preview.click();
    await page.locator(".persea-notes__preview").click();
    await expectInComposer(view, page, "the note as a preview");
    await preview.click();
    await note.click();

    // The operator leaves the note while the reference is on its way.
    for (const [label, leave] of [
      ["a preview", () => press(preview)],
      ["the terminal", () => clickPane(view, page)],
      ["another note", () => press(page.locator(".persea-notes__new"))],
      ["closed", () => press(page.locator(".persea-notes__close"))],
    ]) {
      if (!await note.isVisible()) await preview.click();
      await note.fill("mine");
      const held = refs.hold();
      await insertFromMenu(page, agents);
      await held.sent;
      await leave();
      await held.release();
      assert.equal(await note.inputValue(), label === "another note" ? "" : "mine", `${label}: the reference goes nowhere`);
      assert.deepEqual(await drafts(page), {}, `${label}: nor to a Composer`);
      if (await page.locator(".persea-agents-menu").isVisible()) await page.keyboard.press("Escape");
    }
    await saved("mine");
    await expectInComposer(view, page, "after the notes closed");

    // A new note gets its name with the first save, and stays the same note.
    await page.locator(view.button("notes")).click();
    await page.locator(".persea-notes__new").click();
    await note.fill("fresh ");
    const held = refs.hold();
    await insertFromMenu(page, agents);
    await held.sent;
    await page.locator(".persea-notes__status", { hasText: "Saved" }).waitFor();
    await held.release();
    await expectInEditor(page, NOTE, `fresh ${REF}`, "saved on the way");

    // A note holds 1 MiB. This text and the reference are twelve bytes more.
    await fillBytes(note, 8256, 20);
    await expectTooLong(page, agents, note, "a full note");
  } finally {
    await context.close();
  }
};

const insertInFile = (view) => async (browser, fixture, watched) => {
  const { context, page, refs } = await openView(browser, fixture, watched, view, {
    imageStaging: true, fileBrowserRealms: ["local"], reviewRealms: ["local"], clearReviews: true, fileBrowserData: FILES, stagedSaveHoldMs: 0,
  });
  const agents = view.button("agents");
  const drawer = page.locator(".persea-file-drawer");
  const comment = ".persea-fb__inline-comment-input";
  const reply = ".persea-fb__inline-thread .persea-fb__reply-input";
  try {
    await clickPane(view, page);
    await page.locator(view.button("files")).click();
    await drawer.getByText("guide.txt").first().click();
    await drawer.locator(".persea-fb__code", { hasText: "second line" }).click();
    await expectInComposer(view, page, "a file that is only read");

    // A comment on a word, and the reply to it.
    await drawer.locator('.persea-fb__line[data-line="2"] .persea-fb__code-text').dblclick({ position: { x: 15, y: 8 } });
    await drawer.locator('.persea-fb__note-add-btn[data-selection="ready"]').click();
    await drawer.locator(comment).fill("see  first");
    await select(drawer.locator(comment), 4);
    await openAgentsMenu(page, agents);
    await row(page, "Agent 1").hover();
    assert.deepEqual(await state(insertButton(page)), [null, "Insert reference to Agent 1 into the file review (Shift+Enter)"]);
    await insertButton(page).click();
    await expectInEditor(page, comment, `see ${REF} first`, "a comment");
    // A comment holds 8,000 characters. The reference goes in whole or not at all.
    await drawer.locator(comment).fill("x".repeat(7990));
    await expectTooLong(page, agents, drawer.locator(comment), "a full comment");
    await drawer.locator(comment).fill(`see ${REF} first`);
    await drawer.locator(".persea-fb__inline-save").click();
    await expectInComposer(view, page, "the comment is saved");
    await drawer.locator(".persea-fb__inline-marker").first().click();
    await drawer.locator(".persea-fb__inline-thread", { hasText: REF }).waitFor();
    await drawer.locator(reply).fill("as  says");
    await select(drawer.locator(reply), 3);
    await insertFromMenu(page, agents);
    await expectInEditor(page, reply, `as ${REF} says`, "a reply");
    await drawer.locator(".persea-fb__inline-thread button", { hasText: "Reply" }).click();
    await drawer.locator(".persea-fb__inline-thread .persea-fb__reply-body", { hasText: `as ${REF} says` }).waitFor();
    await expectInComposer(view, page, "the reply is sent");
    await drawer.locator(".persea-fb__note-add-btn").click();
    await drawer.locator(comment).click();
    let held = refs.hold();
    await insertFromMenu(page, agents);
    await held.sent;
    await drawer.locator(".persea-fb__inline-cancel").evaluate((node) => node.click());
    await held.release();
    assert.deepEqual([await drawer.getByText(REF).count() > 2, await drafts(page)], [false, {}], "a comment given up: the reference goes nowhere");
    if (await page.locator(".persea-agents-menu").isVisible()) await page.keyboard.press("Escape");

    // A file attached to the Composer can be edited.
    const pane = view.pane(page);
    await write(pane, "", 0);
    await pane.locator('.attachment-page__composer input[type="file"]').first().setInputFiles({ name: "log.txt", mimeType: "text/plain", buffer: Buffer.from("one\ntwo\n") });
    const chip = pane.locator('.attachment-page__composer-chip[data-status="staged"]');
    await chip.waitFor();
    await chip.locator(".attachment-page__composer-chip-open").click();
    await drawer.locator(".persea-fb__code", { hasText: "two" }).click();
    await expectInComposer(view, page, "an attached file that is only read");
    const editStaged = async () => {
      await drawer.locator(".persea-fb__edit-btn").click();
      await drawer.locator(STAGED).click();
      await select(drawer.locator(STAGED), 4, 7);
    };
    const save = drawer.locator(".persea-fb__edit-save");
    await editStaged();
    assert.equal(await save.isEnabled(), false, "nothing to save yet");
    await insertFromMenu(page, agents);
    await expectInEditor(page, STAGED, `one\n${REF}\n`, "an attached file");
    assert.equal(await save.isEnabled(), true, "Save is on");
    await drawer.locator(".persea-fb__edit-status", { hasText: "Unsaved changes" }).waitFor();

    // While it saves the text cannot change. If that fails it can again, and else the editor closes.
    for (const [status, place] of [[503, "the file"], [undefined, "Composer"]]) {
      const saving = await holdNext(page, "PUT", "/api/session-files", status);
      await save.click();
      await saving.asked;
      await expectBusy(page, agents, "during a save");
      saving.release();
      await expectMenuTurns(page, place, `answered with ${status ?? "a new version"}`);
    }
    expectRefused(watched, 503, "/api/session-files");
    await expectInComposer(view, page, "the file is saved");

    await editStaged();
    held = refs.hold();
    await insertFromMenu(page, agents);
    await held.sent;
    await drawer.locator(".persea-fb__edit-cancel").evaluate((node) => node.click());
    await held.release();
    if (await page.locator(".persea-agents-menu").isVisible()) await page.keyboard.press("Escape");
    await editStaged();
    assert.deepEqual([await drawer.locator(STAGED).inputValue(), await drafts(page)], [`one\n${REF}\n`, {}], "an edit given up: the reference goes nowhere");
    await drawer.locator(STAGED).press("End");
    await page.keyboard.type("!");
    await drawer.locator(".persea-fb__edit-cancel").click();
    await drawer.locator(".persea-fb__edit-prompt").waitFor();
    await expectBusy(page, agents, "a question about unsaved changes");
  } finally {
    await context.close();
  }
};

// A save takes the text of its start. The boxes of a review take nothing until it
// answers, and the menu that is open follows.
const insertAroundSave = (view) => async (browser, fixture, watched) => {
  const { context, page } = await openView(browser, fixture, watched, view, {
    imageStaging: true, fileBrowserRealms: ["local"], reviewRealms: ["local"], clearReviews: true, fileBrowserData: FILES, stagedSaveHoldMs: 0,
  });
  const agents = view.button("agents");
  const drawer = page.locator(".persea-file-drawer");
  const comment = ".persea-fb__inline-comment-input";
  const reply = ".persea-fb__inline-thread .persea-fb__reply-input";
  const saves = async (box, button, status, place) => {
    const saving = await holdNext(page, "POST", "/api/files/reviews/mutate", status);
    await button.click();
    await saving.asked;
    assert.equal(await box.isEditable(), false, "nothing that would be lost can be typed");
    await expectBusy(page, agents, "while a review is saved");
    saving.release();
    await expectMenuTurns(page, place, `answered with ${status ?? "a new version"}`);
  };
  try {
    await clickPane(view, page);
    await page.locator(view.button("files")).click();
    await drawer.getByText("guide.txt").first().click();
    await drawer.locator('.persea-fb__line[data-line="2"] .persea-fb__code-text').dblclick({ position: { x: 15, y: 8 } });
    await drawer.locator('.persea-fb__note-add-btn[data-selection="ready"]').click();
    const text = drawer.locator(comment);
    await text.fill("look  here");
    await saves(text, drawer.locator(".persea-fb__inline-save"), 503, "the file review");
    await select(text, 5);
    await insertFromMenu(page, agents);
    await expectInEditor(page, comment, `look ${REF} here`, "after a save that failed");
    await saves(text, drawer.locator(".persea-fb__inline-save"), undefined, "Composer");

    await drawer.locator(".persea-fb__inline-marker").first().click();
    await drawer.locator(".persea-fb__inline-thread", { hasText: REF }).waitFor();
    const answer = drawer.locator(reply);
    await answer.fill("x".repeat(3990));
    await expectTooLong(page, agents, answer, "a full reply");
    await answer.fill("seen");
    const send = drawer.locator(".persea-fb__inline-thread button", { hasText: "Reply" });
    await saves(answer, send, 503, "the file review");
    await saves(answer, send, undefined, "Composer");
    expectRefused(watched, 503, "/api/files/reviews/mutate");

    // An attached file holds 2 MiB, and its two bytes for each line end count.
    const pane = view.pane(page);
    await write(pane, "", 0);
    await pane.locator('.attachment-page__composer input[type="file"]').first().setInputFiles({ name: "log.txt", mimeType: "text/plain", buffer: Buffer.from("one\r\ntwo\r\n") });
    await pane.locator('.attachment-page__composer-chip[data-status="staged"] .attachment-page__composer-chip-open').click();
    await drawer.locator(".persea-fb__edit-btn").click();
    await fillBytes(drawer.locator(STAGED), 16383, 100);
    await expectTooLong(page, agents, drawer.locator(STAGED), "a full attached file");
  } finally {
    await context.close();
  }
};

// Whatever the operator does while the reference is on its way ends the request,
// also when they come back to the same text: the cursor is another one by then.
const insertSuperseded = (view) => async (browser, fixture, watched) => {
  const { context, page, refs } = await openView(browser, fixture, watched, view, {
    clearNotes: true, noteRealms: ["local"], seedNote: { realm: "local", name: "plan.md", title: "Plan", content: "mine to keep" },
  });
  const agents = view.button("agents");
  const note = page.locator(NOTE);
  const menu = page.locator(".persea-agents-menu");
  const again = async () => { await note.click(); await select(note, 0, 4); };
  const during = async (label, leave, ask = () => insertFromMenu(page, agents)) => {
    const held = refs.hold();
    await ask();
    await held.sent;
    await leave();
    await held.release();
    assert.equal(await note.inputValue(), "mine to keep", `${label}: the note stays as it is`);
    assert.deepEqual(await drafts(page), {}, `${label}: nor does a Composer get it`);
  };
  try {
    await clickPane(view, page);
    await page.locator(view.button("notes")).click();
    await page.locator(".persea-notes__list-item", { hasText: "Plan" }).click();
    await again();
    await during("closed and opened again", async () => {
      await press(page.locator(".persea-notes__close"));
      await page.locator(view.button("notes")).click();
      await again();
    });
    await during("back in the note", async () => {
      await page.keyboard.press("Escape");
      await again();
    });
    await during("the menu opened again", async () => {
      await page.keyboard.press("Escape");
      await openAgentsMenu(page, agents);
      await page.keyboard.type("find");
    });
    assert.equal(await page.locator(".persea-agents-menu__search").inputValue(), "find", "the search keeps the keyboard");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    await again();

    if (view === VIEWS.terminal) {
      // The list behind the name of the terminal is another way to ask.
      const ask = async () => {
        await page.locator("#app .persea-unified-tag").click();
        await page.locator(".persea-session-switcher:visible").getByRole("tab", { name: /^Agents/ }).click();
        await page.locator(".persea-session-switcher:visible .persea-agent-row", { hasText: "Agent 1" }).locator('[data-ref-action="insert"]').click();
      };
      await during("back from the switcher", again, ask);
      await during("the switcher closed", () => page.keyboard.press("Escape"), ask);
      await again();
      await ask();
      await expectInEditor(page, NOTE, `${REF} to keep`, "from the switcher, undisturbed");
      return;
    }

    const go = async (name) => {
      await page.locator(".ws-workspace-switcher__trigger").click();
      await page.locator(".ws-workspace-switcher__item", { hasText: name }).click();
      await page.waitForFunction((want) => new URLSearchParams(location.hash.slice(1)).get("name") === want, name);
      await page.locator('.ws-cell[data-ws-state="live"] .xterm-screen').first().waitFor();
    };
    await during("another workspace and back", async () => {
      await go("Beta");
      await go("Alpha");
      await note.waitFor();
      await again();
    });

    // The Dashboard covers the note, or the pane, and has the keyboard.
    const overlay = page.locator(".ws-dashboard-overlay");
    const search = overlay.locator('.dashboard-agent-toolbar input[type="search"]');
    const openDashboard = async () => {
      await page.locator("button.persea-agents-menu__all-link:visible").click();
      await agentCard(page).waitFor();
    };
    const closeDashboard = async () => {
      await page.keyboard.press("Escape");
      await overlay.locator(".agent-card").first().waitFor({ state: "hidden" });
    };
    const intoSearch = async () => {
      await openDashboard();
      await search.click();
    };
    for (const [label, engage] of [["from the note", again], ["from a pane", () => clickPane(view, page)]]) {
      await engage();
      await during(`the Dashboard, ${label}`, intoSearch);
      await page.keyboard.type("Agent");
      assert.deepEqual([await search.inputValue(), await note.inputValue()], ["Agent", "mine to keep"], `${label}: the keys go to the search`);
      await search.fill("");
      await closeDashboard();
    }
    await again();
    await openAgentsMenu(page);
    await openDashboard();
    await during("the Dashboard closed", closeDashboard, () => agentCard(page).click());
    assert.equal(await note.evaluate((node) => document.activeElement === node), false, "the keyboard stays where Escape took it");
    // A dialog over the Dashboard keeps it open.
    await openAgentsMenu(page);
    await openDashboard();
    await during("a dialog", async () => {
      await page.locator(".agent-card", { hasText: "Agent 1" }).locator(".agent-card__edit").click();
      await page.locator("dialog:modal").waitFor();
    }, () => agentCard(page).click());
    assert.equal(await page.locator("dialog:modal").isVisible(), true, "the dialog stays open");
  } finally {
    await context.close();
  }
};

// The quick shell, a note and a pane at the same time: the one worked in last, then the one before.
const insertBetween = (view) => async (browser, fixture, watched) => {
  const { context, page } = await openView(browser, fixture, watched, view, {
    clearNotes: true, noteRealms: ["local"], seedNote: { realm: "local", name: "plan.md", title: "Plan", content: "" },
  });
  const agents = view.button("agents");
  const note = page.locator(NOTE);
  const intoShell = async (label) => {
    await insertFromMenu(page, agents);
    await expectInserted(page, "tab 1", REF, label);
    await clearDrafts(page);
  };
  try {
    await openDrawerFrom(page, view.button("quick-shell"));
    const shell = page.locator(`${SHELL_PANES} .xterm-screen`);
    await clickTerminal(shell);
    await page.locator(view.button("notes")).click();
    await page.locator(".persea-notes__list-item", { hasText: "Plan" }).waitFor();
    await intoShell("the notes are open");
    await page.locator(".persea-notes__list-item", { hasText: "Plan" }).click();
    await note.click();
    await insertFromMenu(page, agents);
    await expectInEditor(page, NOTE, REF, "in the note");
    await note.fill("");
    await clickTerminal(shell);
    await intoShell("back in the quick shell");
    await note.click();
    await page.locator(".persea-notes__close").click();
    await intoShell("the notes closed");
    // To minimize the quick shell takes the focus to the terminal, and Insert with it.
    await page.locator(view.button("notes")).click();
    await note.click();
    await page.locator(view.button("quick-shell")).click();
    await page.locator(DRAWER).waitFor({ state: "hidden" });
    await expectInComposer(view, page, "minimized from the note");
    await note.click();
    await insertFromMenu(page, agents);
    await expectInEditor(page, NOTE, REF, "in the note again");
    await note.fill("");
    await page.locator(".persea-notes__close").click();
    await expectInComposer(view, page, "both closed");
  } finally {
    await context.close();
  }
};

// A note takes a reference in a workspace that has no live pane, also from the Dashboard.
async function insertWithoutPane(browser, fixture, watched) {
  const { origin } = fixture;
  await seedInsert(fixture);
  await postControl(origin, {
    clearNotes: true, noteRealms: ["local"], seedNote: { realm: "local", name: "plan.md", title: "Plan", content: "" },
    workspace: { name: "Gone", tree: leaf("ended") },
  });
  const { context, page } = await openPage(browser, { viewport: { width: 1400, height: 900 } }, watched);
  try {
    await answerRefs(page);
    await page.goto(`${origin}/workspace?engine=unified-dev#name=Gone`);
    await page.locator(".ws-landing__open, button.ws-workspace-agents").first().waitFor();
    if (await page.locator(".ws-landing__open").isVisible()) await page.locator(".ws-landing__open").click();
    await openAgentsMenu(page);
    await row(page, "Agent 1").hover();
    assert.deepEqual(await state(insertButton(page)), ["true", "Focus a live control pane to insert"]);
    await page.keyboard.press("Escape");
    await page.locator("button.ws-workspace-notes").click();
    await page.locator(".persea-notes__list-item", { hasText: "Plan" }).click();
    await page.locator(NOTE).click();
    await insertFromMenu(page);
    await expectInEditor(page, NOTE, REF, "from the menu");
    await page.locator(NOTE).fill("");
    await openAgentsMenu(page);
    await page.locator("button.persea-agents-menu__all-link:visible").click();
    await agentCard(page).waitFor();
    assert.deepEqual(await state(agentCard(page)), [null, "Insert reference into the note"]);
    await agentCard(page).click();
    await expectInEditor(page, NOTE, REF, "from the Dashboard");
    assert.equal(await page.locator(".agent-card").first().isVisible(), false, "the Dashboard closes");
  } finally {
    await context.close();
  }
}

// --- The Agents menu shows where the quick shell of an agent is.

const marks = (page) => page.evaluate(() => {
  const on = (selector) => [...document.querySelectorAll(selector)];
  const tabs = on(".persea-quick-shell__tab-item");
  const numOf = (tab) => Number(tab.dataset.tabIndex ?? 0);
  const paneNum = (pane) => {
    const tab = tabs.find((item) => item.querySelector('[role="tab"]')?.getAttribute("aria-controls") === pane.id);
    return tab ? numOf(tab) : 0;
  };
  return {
    tabs: tabs.filter((tab) => tab.dataset.qsAgentPreview === "true").map(numOf).sort((a, b) => a - b),
    panes: on('.persea-quick-shell__pane[data-qs-agent-preview="true"]').map(paneNum).sort((a, b) => a - b),
    button: on('button[data-qs-agent-preview="true"]').length,
    workspaces: on('.ws-workspace-header [data-ws-agent-preview="true"]').map((node) => (node.matches(".ws-workspace-tab") ? node.textContent.trim() : "switcher")),
    unseen: on("[data-qs-agent-preview], [data-ws-agent-preview]").filter((node) => { const { width, height } = node.getBoundingClientRect(); return !(width > 0 && height > 0); }).length,
  };
});
async function expectMarks(page, expected, label) {
  const all = { tabs: [], panes: [], button: 0, workspaces: [], unseen: 0, ...expected };
  for (let tries = 0; tries < 100 && JSON.stringify(await marks(page)) !== JSON.stringify(all); tries += 1) await page.waitForTimeout(50);
  assert.deepEqual(await marks(page), all, label);
}

const hoverMarks = (view) => async (browser, fixture, watched) => {
  const workspace = view === VIEWS.workspace;
  const { context, page } = await openView(browser, fixture, watched, view, (id) => ({ holdEphemeralDiscoverMs: 2500, quickShells: [
    { name: "persea-ephem-dddddddddddddddd", workspaceScope: "standalone", agent: agent(4, "idle") },
    { name: "persea-ephem-eeeeeeeeeeeeeeee", workspaceScope: `ws:${id.Beta}`, agent: agent(3, "idle") },
  ] }));
  const agents = view.button("agents");
  // The agents in the first and the second quick shell of this page.
  const [first, second] = workspace ? ["Agent 5", "Agent 6"] : ["Agent 7", "Agent 4"];
  const point = async (name, expected, label) => {
    await row(page, name).hover();
    await expectMarks(page, expected, label);
  };
  const boxes = () => page.evaluate(() => [...document.querySelectorAll(".persea-quick-shell__tab-item, .persea-quick-shell__pane, .persea-quick-shell__pane .xterm-screen, .ws-workspace-header button, .persea-unified-toolbar button")]
    .map((node) => { const { x, y, width, height } = node.getBoundingClientRect(); return [x, y, width, height].join(); }));
  try {
    // No drawer on screen: its button stands for it, once the page has the list of quick shells.
    await openAgentsMenu(page, agents);
    await point(first, { button: 1 }, "not opened yet");
    await postControl(fixture.origin, { holdEphemeralDiscoverMs: 0 });
    const marked = await boxes();
    await point("Agent 1", {}, "an agent in a pane");
    assert.deepEqual(await boxes(), marked, "the mark on the button moves nothing");
    await page.keyboard.press("Escape");

    await openDrawerFrom(page, view.button("quick-shell"));
    await openAgentsMenu(page, agents);
    await point(first, { tabs: [1], panes: [1] }, "the shell on screen");
    await point(second, { tabs: [2] }, "a shell behind it");
    await point("Agent 3", workspace ? { workspaces: ["Beta"] } : {}, "a shell of another workspace");
    await point("Agent 1", {}, "an agent in a pane again");
    await page.keyboard.press("Escape");

    const tabs = page.locator(`${DRAWER} .persea-quick-shell__tablist [role="tab"]`);
    await tabs.nth(1).click();
    await page.locator(`${SHELL_PANES} .xterm-rows`, { hasText: "persea-ephem" }).waitFor();
    await page.locator(`${DRAWER} .persea-quick-shell__btn--split`).click();
    await page.waitForFunction((selector) => document.querySelectorAll(selector).length === 2, `${SHELL_PANES} .xterm-screen`);
    await openAgentsMenu(page, agents);
    const still = await boxes();
    await point(second, { tabs: [2], panes: [2] }, "the second of two side by side");
    assert.deepEqual(await boxes(), still, "the marks in the drawer move nothing");
    await point(first, { tabs: [1], panes: [1] }, "the first of two side by side");
    await page.mouse.move(5, 890);
    await page.waitForFunction(() => !document.querySelector("[data-qs-agent-preview]"));

    // The arrow keys show the same, and closing the menu ends it.
    const search = page.locator(".persea-agents-menu__search");
    await search.fill(second);
    await search.press("ArrowDown");
    await expectMarks(page, { tabs: [2], panes: [2] }, "by the keyboard");
    await page.keyboard.press("Escape");
    if (await page.locator(".persea-agents-menu").isVisible()) await page.keyboard.press("Escape");
    await page.locator(".persea-agents-menu").waitFor({ state: "hidden" });
    await expectMarks(page, {}, "the menu closed");

    if (workspace) {
      // Beside a drawer at the right the header has no room for the tab, which goes and comes back while it is marked.
      await openAgentsMenu(page);
      await search.fill("Agent 3");
      await search.press("ArrowDown");
      await expectMarks(page, { workspaces: ["Beta"] }, "with room for the tab");
      const dock = (side) => page.locator(`${DRAWER} .persea-quick-shell__btn--dock[data-dock-target="${side}"]`).first().evaluate((node) => node.click());
      await dock("right");
      await expectMarks(page, { workspaces: ["switcher"] }, "without room for the tab");
      await dock("bottom");
      await expectMarks(page, { workspaces: ["Beta"] }, "with room again");
      await page.setViewportSize({ width: 520, height: 900 });
      await expectMarks(page, { workspaces: ["switcher"] }, "in a narrower window");
      await page.keyboard.press("Escape");
      if (await page.locator(".persea-agents-menu").isVisible()) await page.keyboard.press("Escape");
      await expectMarks(page, {}, "the menu closed over the switcher");
      await page.setViewportSize({ width: 1500, height: 900 });
    }

    await page.locator(`${DRAWER} .persea-quick-shell__btn--minimize`).click();
    await openAgentsMenu(page, agents);
    await point(second, { button: 1 }, "minimized");
    // The shell ends while it is marked.
    await postControl(fixture.origin, { killEphemeral: workspace ? BETA : "persea-ephem-dddddddddddddddd" });
    await page.waitForFunction(() => !document.querySelector("[data-qs-agent-preview]"), undefined, { timeout: 15000 });
    assert.equal(await page.locator(".persea-quick-shell__tab-item").count(), 1);
  } finally {
    await context.close();
  }
};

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
    "insert in a workspace": insertInWorkspace,
    "insert without a target": insertWithoutTarget,
    "insert on its way": insertTargetChanged,
    "insert in the terminal view": insertInTerminal,
    "insert by keys": insertByKeys,
    "insert after a late shell": lateShells(LATE),
    "insert after a late move": lateShells(LATE_MOVES),
    "insert across workspaces": insertAcrossWorkspaces,
    "insert availability": insertAvailability,
    "insert in a note, workspace": insertInNote(VIEWS.workspace),
    "insert in a note, terminal": insertInNote(VIEWS.terminal),
    "insert in a file, workspace": insertInFile(VIEWS.workspace),
    "insert in a file, terminal": insertInFile(VIEWS.terminal),
    "insert around a save, workspace": insertAroundSave(VIEWS.workspace),
    "insert around a save, terminal": insertAroundSave(VIEWS.terminal),
    "insert superseded, workspace": insertSuperseded(VIEWS.workspace),
    "insert superseded, terminal": insertSuperseded(VIEWS.terminal),
    "insert between them, workspace": insertBetween(VIEWS.workspace),
    "insert between them, terminal": insertBetween(VIEWS.terminal),
    "insert without a live pane": insertWithoutPane,
    "point at a quick shell, workspace": hoverMarks(VIEWS.workspace),
    "point at a quick shell, terminal": hoverMarks(VIEWS.terminal),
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
