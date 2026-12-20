"use strict";

// Browser gate for the workspace-grouped Agents dropdown, canonical header bar
// order (Shell · Notes · Files · Agents · Usage · Dashboard), ARIA/keyboard
// focus contract, cross-workspace jump, and Dashboard Agents mode cohesion.

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const http = require("node:http");
const https = require("node:https");
const path = require("node:path");
const { startFixture } = require("./unified_reopen_fixture.cjs");
const { startWorkspaceFixture } = require("./workspace_fixture.cjs");
const playwright = require(process.env.PERSEA_PLAYWRIGHT_MODULE || require.resolve("playwright"));
const chromiumPath = require("./browser_path.cjs");

const UI = path.resolve(__dirname, "..");
const ENGINE = process.env.PERSEA_AGENTS_MENU_ENGINE || "chromium";

function token() {
  return crypto.randomBytes(32).toString("base64url");
}

function makeAuthority(n) {
  return {
    realm: "local",
    server: "default",
    uid: 1000,
    selector_kind: "socket_name",
    selector_value: "default",
    boot_id: "agents-menu-gate",
    server_pid: 42,
    server_start: 100,
    session_id: `$${n}`,
    session_created: 200 + n,
  };
}

function postControlJSON(url, body) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const payload = JSON.stringify(body);
    const transport = parsed.protocol === "https:" ? https : http;
    const req = transport.request(parsed, {
      method: "POST",
      rejectUnauthorized: false,
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) },
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        if (res.statusCode !== 200) {
          reject(new Error(`fixture control returned ${res.statusCode}: ${Buffer.concat(chunks).toString("utf8")}`));
          return;
        }
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      });
    });
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

async function runWorkspaceAgentsGate(browser) {
  const useTLS = ENGINE === "webkit";
  const fixture = await startWorkspaceFixture(UI, { tls: useTLS, playwrightScreenshotStyle: true });
  const control = (body) => postControlJSON(`${fixture.origin}/__fixture/control`, body);
  const leaf = (name) => ({ kind: "leaf", session: { realm: "local", server: "private", name }, on_missing: "offer" });
  const nowSec = Math.floor(Date.now() / 1000);

  let injectAgents = false;
  const agentsByName = {
    s1: { kind: "antigravity", id: "11111111-2222-3333-4444-555555555555", state: "working", presence: "reported", launch_cwd: "/workspace/team/backend-api", reported_at: nowSec - 10 },
    s2: { kind: "claude", id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", state: "attention", presence: "reported", launch_cwd: "/workspace/team/backend-api", title: "Review auth middleware", reported_at: nowSec - 25 },
    s3: { kind: "codex", id: "99999999-8888-7777-6666-555555555555", state: "idle", presence: "reported", launch_cwd: "/workspace/team/web-app", reported_at: nowSec - 180 },
    s4: { kind: "codex", id: "77777777-6666-5555-4444-333333333333", state: "working", role: "subagent", presence: "reported", launch_cwd: "/workspace/team/web-app", reported_at: nowSec - 12 },
    s5: { kind: "cursor", id: "33333333-4444-5555-6666-777777777777", state: "unknown", presence: "reported", launch_cwd: "/workspace/scratch", reported_at: nowSec - 400 },
  };
  const aliasesByName = { s1: "API Lead", s2: "Auth Reviewer", s3: "Frontend Build", s4: "Codex Sub-agent", s5: "Standalone Sandbox" };

  try {
    await control({
      reset: true,
      sessions: ["s1", "s2", "s3", "s4", "s5"],
      usageGauge: true,
      fileBrowserRealms: ["local"],
      noteRealms: ["local"],
      canCreateEphemeral: true,
      preferences: { theme: "default", revision: 1, stored: true, available: true },
      workspace: {
        name: "Backend",
        tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("s1"), leaf("s2")] },
      },
    });
    await control({
      workspace: { name: "Frontend", tree: leaf("s3") },
    });

    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: true });
    const page = await ctx.newPage();
    page.setDefaultTimeout(7000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));

    await page.route("**/api/inventory", async (route) => {
      const resp = await route.fetch();
      const data = await resp.json();
      for (const realm of data.realms || []) {
        for (const srv of realm.servers || []) {
          srv.can_create_ephemeral = true;
          for (const sess of srv.sessions || []) {
            if (injectAgents && agentsByName[sess.name]) {
              sess.agent = agentsByName[sess.name];
            }
            sess.pane_path = agentsByName[sess.name]?.launch_cwd || "/workspace";
            sess.pane_command = injectAgents && sess.agent ? sess.agent.kind : "bash";
          }
        }
      }
      data.aliases = Object.entries(aliasesByName).map(([name, display], idx) => {
        const match = data.realms[0].servers[0].sessions.find((s) => s.name === name);
        return { alias_id: `a${idx}`, display_alias: display, revision: 1, realm: "local", server: "private", session_name: name, state: "active", session_incarnation: match.authority };
      });
      await route.fulfill({ response: resp, body: JSON.stringify(data) });
    });
    await page.route("**/api/usage", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          generated_at: new Date().toISOString(),
          stale: false,
          providers: {
            claude: { provider: "claude", status: "ok", display_name: "Claude", windows: [{ id: "weekly", label: "Weekly", used_percent: 40, resets_at: new Date(Date.now() + 86400_000).toISOString() }] },
          },
        }),
      });
    });

    // 1. Trigger stays hidden when 0 agents are present.
    await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=Backend`);
    await page.locator(".ws-landing__open").waitFor();
    await page.locator(".ws-landing__open").click();
    await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
    assert.equal(await page.locator(".ws-workspace-agents").isVisible(), false, "Agents trigger must stay hidden at 0 agents");

    // 2. Enable agents, reload into workspace, verify canonical order + 36px bar + 28px controls.
    injectAgents = true;
    await page.reload();
    await page.locator(".ws-landing__open, .ws-workspace-header").first().waitFor();
    if (await page.locator(".ws-landing__open").isVisible()) {
      await page.locator(".ws-landing__open").click();
    }
    await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
    await page.locator(".ws-workspace-agents").waitFor({ state: "visible" });
    await page.waitForFunction(() => document.querySelector(".persea-usage-pill")?.getBoundingClientRect().width > 0);

    const headerCheck = await page.evaluate(() => {
      const header = document.querySelector(".ws-workspace-header");
      const items = Array.from(document.querySelectorAll(".ws-workspace-header__actions button, .ws-workspace-header__actions a"))
        .filter((el) => el.getClientRects().length > 0 && !el.hidden);
      return {
        headerH: Math.round(header.getBoundingClientRect().height),
        order: items.map((el) => el.dataset.tool || el.className.split(" ")[0]),
        heights: items.map((el) => Math.round(el.getBoundingClientRect().height)),
      };
    });
    assert.ok(headerCheck.headerH <= 37, `header exceeded 36px: ${headerCheck.headerH}`);
    assert.deepEqual(headerCheck.order, ["shell", "notes", "files", "agents", "persea-usage-pill", "ws-workspace-dashboard"], `wrong header tool order: ${JSON.stringify(headerCheck.order)}`);
    assert.ok(headerCheck.heights.every((h) => h === 28), `expected all header controls 28px: ${JSON.stringify(headerCheck.heights)}`);

    // 3. Open via click, check ARIA contract (no listbox/activedescendant), workspace grouping, uniform rows.
    await page.locator(".ws-workspace-agents").click();
    const menu = page.locator(".persea-agents-menu");
    await menu.waitFor({ state: "visible" });
    const menuAudit = await menu.evaluate((el) => {
      const list = el.querySelector(".persea-agents-menu__list");
      const search = el.querySelector(".persea-agents-menu__search");
      const rows = Array.from(el.querySelectorAll(".persea-agent-row"));
      const widths = rows.map((r) => Math.round(r.querySelector(".persea-agent-row__line1").getBoundingClientRect().width));
      return {
        listRole: list.getAttribute("role"),
        searchActiveDesc: search.getAttribute("aria-activedescendant"),
        menuActiveDesc: el.getAttribute("aria-activedescendant"),
        groups: Array.from(el.querySelectorAll(".persea-agent-group__name")).map((n) => n.textContent),
        rowHeights: rows.map((r) => Math.round(r.getBoundingClientRect().height)),
        widthsAllEqual: new Set(widths).size === 1,
        unassignedTarget: el.querySelector('.persea-agent-group[data-group-kind="none"] a.persea-agent-row__main')?.getAttribute("target"),
      };
    });
    assert.equal(menuAudit.listRole, null, "Agents menu list must not use invalid role=listbox");
    assert.equal(menuAudit.searchActiveDesc, null, "Agents menu must not set aria-activedescendant on search");
    assert.equal(menuAudit.menuActiveDesc, null, "Agents menu must not set aria-activedescendant on dialog");
    assert.deepEqual(menuAudit.groups, ["Backend", "Frontend", "Not in a workspace"]);
    assert.ok(menuAudit.rowHeights.every((h) => h <= 46), `rows exceeded 46px on desktop: ${JSON.stringify(menuAudit.rowHeights)}`);
    assert.equal(menuAudit.widthsAllEqual, true, "row title widths must align identically");
    assert.equal(menuAudit.unassignedTarget, "_blank", "unassigned agent in workspace must open in new tab");

    // 4. ArrowDown moves real DOM focus; Ctrl+C does NOT hijack text selection in search; Esc clears then closes & restores focus.
    const search = menu.locator(".persea-agents-menu__search");
    await search.fill("Frontend");
    await search.evaluate((el) => el.setSelectionRange(0, 5));
    await page.keyboard.press("Control+c");
    assert.equal(await menu.locator(".persea-agents-menu__live").textContent(), "", "Ctrl+C with selected search text must not hijack copy");
    await page.keyboard.press("Escape");
    assert.equal(await search.inputValue(), "", "First Escape must clear search query");
    assert.equal(await menu.isVisible(), true, "First Escape must keep menu open");
    await page.keyboard.press("ArrowDown");
    const focusedLink = await page.evaluate(() => document.activeElement?.className || "");
    assert.ok(focusedLink.includes("persea-agent-row__main"), `ArrowDown must move real focus to row link, got: ${focusedLink}`);
    await page.keyboard.press("Escape");
    assert.equal(await menu.isVisible(), false, "Second Escape must close menu");
    const returnedFocus = await page.evaluate(() => document.activeElement?.classList.contains("ws-workspace-agents"));
    assert.equal(returnedFocus, true, "Closing with Escape must return focus to Agents trigger");

    // 5. Open with Alt+Shift+F6 then A; outside click closes.
    await page.keyboard.press("Alt+Shift+F6");
    await page.keyboard.press("a");
    await menu.waitFor({ state: "visible" });
    await page.mouse.click(20, 400);
    await menu.waitFor({ state: "hidden" });

    // 6. Enter on current-group sibling focuses pane; Shift+Enter inserts ref into Composer.
    await page.locator(".ws-workspace-agents").click();
    await menu.waitFor({ state: "visible" });
    await page.keyboard.press("ArrowDown"); // s1
    await page.keyboard.press("ArrowDown"); // s2 (Auth Reviewer)
    await page.keyboard.press("Enter");
    await menu.waitFor({ state: "hidden" });
    await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-designated="true"]')?.dataset.wsSession === "s2");

    await page.locator(".ws-workspace-agents").click();
    await menu.waitFor({ state: "visible" });
    await page.keyboard.press("ArrowDown"); // s1
    await page.keyboard.press("Shift+Enter");
    await menu.waitFor({ state: "hidden" });
    await page.waitForFunction(() => (document.querySelector('.ws-cell[data-ws-designated="true"] .attachment-page__composer-textarea')?.value || "").includes("persea:v1:"));

    // 7. Enter on saved-workspace row switches to Frontend workspace and focuses s3!
    await page.locator(".ws-workspace-agents").click();
    await menu.waitFor({ state: "visible" });
    const frontendRow = menu.locator(".persea-agent-row", { hasText: "Frontend Build" }).locator(".persea-agent-row__main");
    await frontendRow.focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelector('.ws-workspace-tab[data-ws-current="true"]')?.textContent?.includes("Frontend"));
    await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-designated="true"]')?.dataset.wsSession === "s3");

    // 8. Sleep the sole pane in Frontend -> Shift+Enter insert must be blocked (aria-disabled).
    await page.locator('.ws-cell[data-ws-designated="true"] .persea-unified-tag').click();
    await page.locator(".persea-unified-identity__sleep-btn").click();
    await page.waitForFunction(() => document.querySelector(".ws-cell")?.dataset.wsState === "sleeping");
    await page.locator(".ws-workspace-agents").click();
    await menu.waitFor({ state: "visible" });
    const insertDisabled = await menu.locator('.persea-agent-row__act[data-ref-action="insert"]').first().getAttribute("aria-disabled");
    assert.equal(insertDisabled, "true", "Insert ref must be aria-disabled when no live pane can accept it");

    assert.deepEqual(errors, [], `unexpected workspace pageerrors: ${errors.join("; ")}`);
    await ctx.close();
  } finally {
    await fixture.close();
  }
}

async function runDashboardAgentsGate(browser) {
  const nowSec = Math.floor(Date.now() / 1000);
  const sessions = [
    {
      handles: { alias: token(), observe: token(), control: token() },
      realm: "local", server: "default", server_status: "ok", session_id: "$1", name: "s1",
      width: 140, height: 42, attached: 1, activity: nowSec - 60, output_activity: nowSec - 10,
      pane_command: "agy", pane_path: "/workspace/team/backend-api", authority: makeAuthority(1),
      unified: { state: "open", origin: "reconstructed" },
      agent: { kind: "antigravity", id: "11111111-2222-3333-4444-555555555555", state: "working", presence: "reported", launch_cwd: "/workspace/team/backend-api", reported_at: nowSec - 10 },
    },
    {
      handles: { alias: token(), observe: token(), control: token() },
      realm: "local", server: "default", server_status: "ok", session_id: "$2", name: "s2",
      width: 120, height: 36, attached: 0, activity: nowSec - 120, output_activity: nowSec - 40,
      pane_command: "codex", pane_path: "/workspace/team/web-app", authority: makeAuthority(2),
      unified: { state: "adoptable" },
      agent: { kind: "codex", id: "77777777-6666-5555-4444-333333333333", state: "attention", role: "subagent", presence: "reported", launch_cwd: "/workspace/team/web-app", reported_at: nowSec - 15 },
    },
  ];
  const aliases = [
    { alias_id: "a1", display_alias: "API Lead", revision: 1, realm: "local", server: "default", session_name: "s1", state: "active", session_incarnation: makeAuthority(1) },
    { alias_id: "a2", display_alias: "Codex Sub-agent", revision: 1, realm: "local", server: "default", session_name: "s2", state: "active", session_incarnation: makeAuthority(2) },
  ];
  const workspaces = [
    { workspace_id: "1".repeat(32), name: "Backend", normalized_name: "backend", revision: 1, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", tree: { kind: "leaf", session: { realm: "local", server: "default", name: "s1" }, on_missing: "offer" } },
  ];
  const json = (res, code, val) => {
    res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(val));
  };
  const server = await startFixture(UI, {
    tls: true,
    playwrightScreenshotStyle: true,
    clipboardHTTP: async (req, res, url) => {
      if (url.pathname === "/api/inventory") {
        json(res, 200, { realms: [{ name: "local", display_name: "dev", servers: [{ label: "default", status: "ok", can_create: true, sessions }] }], aliases });
        return true;
      }
      if (url.pathname === "/api/workspaces") {
        json(res, 200, { version: 1, items: workspaces });
        return true;
      }
      if (url.pathname === "/api/preferences") {
        res.setHeader("ETag", '"1"');
        json(res, 200, { version: 1, theme: "default", font_size: null, composer_font_size: 13, terminal_position: "top-center", default_session: null, revision: 1, stored: true, available: true });
        return true;
      }
      return false;
    },
  });

  try {
    for (const vp of [{ width: 1440, height: 900, touch: false }, { width: 390, height: 844, touch: true }, { width: 320, height: 568, touch: true }]) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, hasTouch: vp.touch, isMobile: vp.touch, ignoreHTTPSErrors: true });
      const page = await ctx.newPage();
      page.setDefaultTimeout(7000);
      await page.goto(server.origin);
      await page.locator(".session-card").first().waitFor();
      await page.locator('.dashboard-list-modes button[data-mode="agents"]').click();
      await page.locator(".agent-groups-card .session-card").first().waitFor();

      const stats = await page.evaluate(() => {
        const wsSelect = document.querySelector("select.dashboard-workspace-filter");
        const cards = Array.from(document.querySelectorAll(".agent-groups-card .session-card:not([hidden])"));
        return {
          wsSelectW: wsSelect ? Math.round(wsSelect.getBoundingClientRect().width) : 0,
          docOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
          groups: Array.from(document.querySelectorAll(".agent-group__name")).map((n) => n.textContent),
          cards: cards.map((c) => {
            const nameR = c.querySelector(".session-name").getBoundingClientRect();
            const editR = c.querySelector(".session-alias-edit").getBoundingClientRect();
            return {
              h: Math.round(c.getBoundingClientRect().height),
              sameLineEdit: Math.abs((nameR.top + nameR.bottom) / 2 - (editR.top + editR.bottom) / 2) <= 6,
            };
          }),
        };
      });
      assert.equal(stats.docOverflow, false, `horizontal overflow at ${vp.width}px`);
      assert.ok(stats.wsSelectW <= 290, `workspace select exceeded 18rem (${stats.wsSelectW}px) at ${vp.width}px`);
      assert.deepEqual(stats.groups, ["Backend", "Not in a workspace"]);
      const maxH = vp.width >= 1000 ? 86 : 120;
      for (const card of stats.cards) {
        assert.ok(card.h <= maxH, `Agents card too tall (${card.h}px > ${maxH}px) at ${vp.width}px`);
        assert.equal(card.sameLineEdit, true, `Edit alias pencil wrapped off name line at ${vp.width}px`);
      }
      await ctx.close();
    }
  } finally {
    await server.close();
  }
}

async function main() {
  const browser = ENGINE === "webkit"
    ? await playwright.webkit.launch({ headless: true })
    : await playwright.chromium.launch({ executablePath: chromiumPath(), headless: true, args: ["--no-sandbox"] });
  try {
    await runWorkspaceAgentsGate(browser);
    await runDashboardAgentsGate(browser);
    console.log(`run_agents_menu_browser (${ENGINE}): PASS`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
