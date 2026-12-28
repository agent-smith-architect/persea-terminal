"use strict";
// The operator's agent commands: every "Configure…" action opens the panel, a
// command saved on one device reaches the others, and "All agents" keeps the
// search text.

const assert = require("node:assert/strict");
const path = require("node:path");
const { startWorkspaceFixture } = require("./workspace_fixture.cjs");
const { agent, launchBrowser, leaf, openPage, openQuickShell, openStandalone, openWorkspace, postControl, readState } = require("./workspace_browser_helpers.cjs");

const UI = process.env.PERSEA_UI_DIR || path.resolve(__dirname, "..");
const ENGINE = process.env.PERSEA_AGENT_COMMANDS_ENGINE || "chromium";
const DESKTOP = { viewport: { width: 1200, height: 760 } };
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: ENGINE !== "firefox", deviceScaleFactor: 2 };
const PANEL = "#dashboard-agent-commands";
const input = (page, group, provider) => page.locator(`${PANEL} input[data-${group}-provider="${provider}"]`);

async function seed(fixture) {
  await postControl(fixture.origin, {
    reset: true, sessions: ["s1", "s2"], canCreateEphemeral: true,
    workspace: { name: "Alpha", tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("s1"), leaf("s2")] } },
  });
  await postControl(fixture.origin, { agents: { s1: agent(1, "working"), s2: agent(2, "idle") } });
}

async function expectPanel(page, label, { focus }) {
  await page.locator(PANEL).waitFor({ state: "visible" });
  await page.waitForTimeout(250);
  const state = await page.evaluate((selector) => {
    const panel = document.querySelector(selector);
    const rect = panel.getBoundingClientRect();
    const field = panel.querySelector('input[data-launch-provider="claude"]');
    const f = field.getBoundingClientRect();
    const hit = document.elementFromPoint(f.left + f.width / 2, f.top + f.height / 2);
    const active = document.activeElement;
    return {
      open: panel.closest("details").open,
      section: document.querySelector('.dashboard-navigation button[aria-current="page"]')?.dataset.section,
      topVisible: rect.top >= -1 && rect.top < innerHeight / 2,
      fieldReachable: hit === field,
      focus: active === field ? "field" : active === panel ? "panel" : active?.className || active?.tagName,
      overflow: document.documentElement.scrollWidth > innerWidth || panel.scrollWidth > panel.clientWidth + 1,
    };
  }, PANEL);
  assert.deepEqual(state, { open: true, section: "settings", topVisible: true, fieldReachable: true, focus, overflow: false }, label);
}

async function save(page, group, provider, value, message) {
  const field = input(page, group, provider);
  await field.fill(value);
  await field.press("Tab");
  await page.locator(`.dashboard-agents-settings__status`, { hasText: message }).waitFor();
}

const openLaunchMenu = async (page) => {
  await page.locator(".persea-quick-shell__btn--new-menu").click();
  await page.locator(".persea-quick-shell__realm-menu").waitFor({ state: "visible" });
};
const launchCommands = (page) => page.locator(".persea-quick-shell__realm-menu button[data-launch-provider]").evaluateAll(
  (nodes) => Object.fromEntries(nodes.map((node) => [node.dataset.launchProvider, node.querySelector(".persea-quick-shell__menu-item-meta").textContent])));

async function runWorkspace(browser, watched) {
  const fixture = await startWorkspaceFixture(UI, { tls: ENGINE === "webkit" });
  try {
    await seed(fixture);
    const laptop = await openPage(browser, DESKTOP, watched);
    await openWorkspace(laptop.page, fixture.origin);
    assert.equal((await readState(fixture.origin)).preferences.agent_commands, null, "opening a workspace must not write commands");

    // Quick Shell "New agent" menu -> Configure…
    await openQuickShell(laptop.page, "button.ws-workspace-quick-shell");
    await openLaunchMenu(laptop.page);
    assert.deepEqual(await launchCommands(laptop.page), { claude: "claude", codex: "codex", antigravity: "agy" });
    await laptop.page.locator(".persea-quick-shell__realm-menu").getByRole("menuitem", { name: "Configure…" }).click();
    await laptop.page.locator('.ws-dashboard-overlay[data-open="true"]').waitFor();
    await expectPanel(laptop.page, "workspace, New agent menu", { focus: "field" });

    await save(laptop.page, "launch", "claude", "claude --verbose", "single command word");
    assert.equal(await input(laptop.page, "launch", "claude").getAttribute("aria-invalid"), "true");
    await save(laptop.page, "launch", "claude", "my-claude", "Saved Claude Code launch command.");
    assert.equal(await input(laptop.page, "launch", "claude").getAttribute("aria-invalid"), null);
    assert.equal(await input(laptop.page, "fork", "claude").getAttribute("placeholder"), "my-claude", "Fork follows Launch when empty");
    await save(laptop.page, "fork", "codex", "codex --profile review", "Saved Codex fork command.");
    await save(laptop.page, "launch", "cursor", "cursor-agent", "Saved Cursor launch command.");
    assert.deepEqual((await readState(fixture.origin)).preferences.agent_commands,
      { launch: { claude: "my-claude", cursor: "cursor-agent" }, fork: { codex: "codex --profile review" } });
    await laptop.page.keyboard.press("Escape");
    await laptop.page.locator('.ws-dashboard-overlay[data-open="true"]').waitFor({ state: "hidden" });

    // A second device, which still holds a command of its own.
    const tablet = await openPage(browser, DESKTOP, watched);
    await tablet.context.addInitScript(() => {
      if (!localStorage.getItem("persea-terminal.agent-prefs.v1")) localStorage.setItem("persea-terminal.agent-prefs.v1", JSON.stringify({ launchCommand: { claude: "old-claude" } }));
    });
    await openWorkspace(tablet.page, fixture.origin);
    await openQuickShell(tablet.page, "button.ws-workspace-quick-shell");
    await openLaunchMenu(tablet.page);
    assert.deepEqual(await launchCommands(tablet.page), { claude: "my-claude", codex: "codex", antigravity: "agy", cursor: "cursor-agent" });
    await tablet.page.keyboard.press("Escape");

    // Agents menu -> Configure…, then an edit that reaches the first device
    // when its window is used again.
    await tablet.page.locator("button.ws-workspace-agents").click();
    await tablet.page.locator(".persea-agents-menu__configure").click();
    await expectPanel(tablet.page, "workspace, Agents menu", { focus: "field" });
    assert.equal(await input(tablet.page, "launch", "claude").inputValue(), "my-claude");
    await save(tablet.page, "launch", "codex", "codex-fast", "Saved Codex launch command.");
    await save(tablet.page, "launch", "claude", "", "Reset Claude Code launch command to the default.");
    await laptop.page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await openLaunchMenu(laptop.page);
    await laptop.page.waitForFunction(() => document.querySelector('.persea-quick-shell__realm-menu button[data-launch-provider="codex"]')?.textContent.includes("codex-fast"));
    assert.deepEqual(await launchCommands(laptop.page), { claude: "claude", codex: "codex-fast", antigravity: "agy", cursor: "cursor-agent" });
    await laptop.context.close();
    await tablet.context.close();
  } finally {
    await fixture.close();
  }
}

async function runUpload(browser, watched) {
  const fixture = await startWorkspaceFixture(UI, { tls: ENGINE === "webkit" });
  try {
    await seed(fixture);
    const { context, page } = await openPage(browser, DESKTOP, watched);
    await context.addInitScript(() => {
      if (!localStorage.getItem("persea-terminal.agent-prefs.v1")) localStorage.setItem("persea-terminal.agent-prefs.v1", JSON.stringify({ launchCommand: { claude: "my-claude" }, forkCommandPrefix: { codex: "codex --profile review" } }));
    });
    await page.goto(`${fixture.origin}/#section=settings&panel=agent-commands`);
    await expectPanel(page, "Dashboard link", { focus: "field" });
    const expected = { launch: { claude: "my-claude" }, fork: { codex: "codex --profile review" } };
    for (let i = 0; i < 40 && (await readState(fixture.origin)).preferences.agent_commands === null; i += 1) await page.waitForTimeout(50);
    assert.deepEqual((await readState(fixture.origin)).preferences.agent_commands, expected, "commands kept by an earlier release must be uploaded");
    assert.equal(await input(page, "launch", "claude").inputValue(), "my-claude");
    await page.reload();
    await page.locator("#dashboard-settings").waitFor({ state: "visible" });
    assert.equal((await readState(fixture.origin)).preferences.revision, 1, "a reload must not write again");
    await context.close();
  } finally {
    await fixture.close();
  }
}

// Storage that is full: every write of this device's agent settings fails.
async function runFullStorage(browser, watched) {
  const fixture = await startWorkspaceFixture(UI, { tls: ENGINE === "webkit" });
  try {
    await seed(fixture);
    await postControl(fixture.origin, { preferences: { agent_commands: { launch: { claude: "my-claude" }, fork: {} }, revision: 4, stored: true, available: true } });
    for (const [name, open, button] of [
      ["workspace", openWorkspace, "button.ws-workspace-quick-shell"],
      ["terminal", openStandalone, "button.persea-unified-quick-shell"],
    ]) {
      const { context, page } = await openPage(browser, DESKTOP, watched);
      await context.addInitScript(() => {
        const key = "persea-terminal.agent-prefs.v1";
        const write = Storage.prototype.setItem;
        if (localStorage.getItem(key) === null) write.call(localStorage, key, JSON.stringify({ launchCommand: { claude: "old-claude" } }));
        Storage.prototype.setItem = function setItem(name, value) {
          if (name === key) throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
          write.call(this, name, value);
        };
      });
      await open(page, fixture.origin);
      await openQuickShell(page, button);
      await openLaunchMenu(page);
      assert.equal((await launchCommands(page)).claude, "my-claude", `${name}: the menu names the server's command`);
      await page.locator('.persea-quick-shell__realm-menu button[data-launch-provider="claude"]').click();
      // The fixture's shell does not start in the folder of the terminal, so the
      // command waits in Composer. Without that difference it would run at once.
      await page.waitForFunction(() => /claude/.test(document.querySelector(".persea-quick-shell__pane:not([hidden]) .attachment-page__composer-textarea")?.value ?? ""));
      const command = await page.locator(".persea-quick-shell__pane:not([hidden]) .attachment-page__composer-textarea").inputValue();
      const typed = (await readState(fixture.origin)).attachments.flatMap((attachment) => attachment.inputs).join("");
      assert.deepEqual({ command: command.trim(), typed }, { command: "my-claude", typed: "" }, `${name}: the shell gets the server's command`);
      assert.match(await page.evaluate(() => localStorage.getItem("persea-terminal.agent-prefs.v1")), /old-claude/, `${name}: the write did fail`);

      // An edit on this device counts at once too.
      if (name === "workspace") {
        await page.locator("button.ws-workspace-agents").click();
        await page.locator(".persea-agents-menu__configure").click();
        await page.locator(PANEL).waitFor({ state: "visible" });
        await save(page, "launch", "claude", "newer-claude", "Saved Claude Code launch command.");
        await page.keyboard.press("Escape");
        await openLaunchMenu(page);
        assert.equal((await launchCommands(page)).claude, "newer-claude");
        await postControl(fixture.origin, { preferences: { agent_commands: { launch: { claude: "my-claude" }, fork: {} }, revision: 9 }, killEphemeral: true });
      }
      await context.close();
    }
  } finally {
    await fixture.close();
  }
}

// The first save is slow, another device writes, and the operator edits the
// same command again. The slow save then fails its revision check. Whatever it
// does next, the newest edit stays.
async function runSlowSave(browser, watched) {
  const fixture = await startWorkspaceFixture(UI, { tls: ENGINE === "webkit" });
  try {
    await seed(fixture);
    const seen = [];
    const { context, page } = await openPage(browser, DESKTOP, seen);
    await page.goto(`${fixture.origin}/#section=settings&panel=agent-commands`);
    await expectPanel(page, "Dashboard link", { focus: "field" });

    let release; let reached;
    const opened = new Promise((done) => { release = done; });
    const sent = new Promise((done) => { reached = done; });
    const statuses = [];
    page.on("response", (response) => {
      if (response.request().method() === "PUT") statuses.push(response.status());
    });
    await page.route((url) => url.pathname === "/api/preferences", async (route) => {
      if (route.request().method() === "PUT") {
        reached();
        await opened;
      }
      await route.continue();
    }, { times: 1 });
    const field = input(page, "launch", "claude");
    await field.fill("first-claude");
    await field.press("Tab");
    await sent;
    const { preferences } = await readState(fixture.origin);
    await postControl(fixture.origin, { preferences: { revision: preferences.revision + 1, stored: true, agent_commands: { launch: { codex: "codex-fast" }, fork: {} } } });
    await field.fill("second-claude");
    await field.press("Tab");
    await page.waitForTimeout(150);
    release();
    const saved = async () => (await readState(fixture.origin)).preferences.agent_commands;
    for (let i = 0; i < 80 && (await saved()).launch.claude !== "second-claude"; i += 1) await page.waitForTimeout(50);
    await page.waitForTimeout(400);
    assert.deepEqual(await saved(), { launch: { claude: "second-claude", codex: "codex-fast" }, fork: {} }, "the newest edit, and the other device's command");
    assert.equal(await field.inputValue(), "second-claude");
    assert.equal(statuses.includes(412), true, `the slow save must have failed its check: ${statuses}`);
    assert.equal(await page.locator(".dashboard-agents-settings__status", { hasText: "Saved Claude Code launch command." }).count(), 1);
    // The 412 is the point of this case. Nothing else may be reported.
    watched.push(...seen.filter((line) => !/412/.test(line)));
    await context.close();
  } finally {
    await fixture.close();
  }
}

async function runStandalone(browser, watched) {
  const fixture = await startWorkspaceFixture(UI, { tls: ENGINE === "webkit" });
  try {
    await seed(fixture);
    for (const [name, options, focus] of [["desktop", DESKTOP, "field"], ["phone", PHONE, "panel"]]) {
      const { context, page } = await openPage(browser, options, watched);
      await openStandalone(page, fixture.origin);
      if (name === "phone") await page.locator("button.persea-unified-quick-actions").click();
      await openQuickShell(page, name === "phone" ? ".persea-unified-sheet__quick-shell" : "button.persea-unified-quick-shell");
      await openLaunchMenu(page);
      await page.locator(".persea-quick-shell__realm-menu").getByRole("menuitem", { name: "Configure…" }).click();
      await page.waitForFunction(() => location.pathname === "/");
      await expectPanel(page, `standalone ${name}, New agent menu`, { focus });
      if (name === "phone") {
        for (const width of [320, 390, 430]) {
          await page.setViewportSize({ width, height: 740 });
          const sizes = await page.locator(`${PANEL} input`).evaluateAll((nodes) => nodes.map((node) => ({
            height: node.getBoundingClientRect().height, width: node.getBoundingClientRect().width, font: parseFloat(getComputedStyle(node).fontSize),
          })));
          assert.ok(sizes.every((size) => size.height >= 44 && size.width >= 100 && size.font >= 16), `phone ${width}: ${JSON.stringify(sizes)}`);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `phone ${width}: the page scrolls sideways`);
        }
      }

      await openStandalone(page, fixture.origin);
      if (name === "desktop") {
        await page.locator("button.persea-unified-agents").click();
        await page.locator(".persea-agents-menu__configure").click();
        await page.waitForFunction(() => location.pathname === "/");
        await expectPanel(page, "standalone, Agents menu", { focus });

        await openStandalone(page, fixture.origin);
        await page.locator("button.persea-unified-agents").click();
        await page.locator(".persea-agents-menu input[type=search], .persea-agents-menu__search").first().fill("no such agent");
        await page.locator(".persea-agents-menu").getByRole("button", { name: /history/i }).first().click();
        await page.waitForFunction(() => location.pathname === "/");
        await page.locator("#dashboard-agents").waitFor({ state: "visible" });
        assert.equal(await page.locator("#dashboard-agents input[type=search]").inputValue(), "no such agent", "All agents must keep the search text");
      }
      await context.close();
    }
  } finally {
    await fixture.close();
  }
}

async function main() {
  const browser = await launchBrowser(ENGINE);
  const watched = [];
  try {
    await Promise.all([runWorkspace(browser, watched), runUpload(browser, watched), runFullStorage(browser, watched), runSlowSave(browser, watched), runStandalone(browser, watched)]);
    assert.deepEqual(watched, [], "the console must stay clean");
    console.log(`run_agent_commands_browser (${ENGINE}): PASS`);
  } finally {
    await browser.close();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
