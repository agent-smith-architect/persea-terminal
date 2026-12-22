"use strict";
// Browser gate for:
// 1. Workspace-grouped Agents dropdown (Shell · Notes · Files · Agents · Usage · Dashboard),
//    Recently ended section, clean file-ref insertion (ZERO base64 persea:v1:),
//    ARIA/keyboard focus across live + past rows, and All agents & history overlay jump.
// 2. Top-level Dashboard Agents section (#dashboard-agents) across 1440px, 390px, 320px:
//    4-tab non-wrapping nav, CC monogram, Live/Past/All filtering, Edit alias/description
//    (200 + 409 conflict), Remove from history (204 + focus hand-off), deep linking,
//    and per-terminal agent history on expanded Session cards.

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const http = require("node:http");
const https = require("node:https");
const path = require("node:path");
const playwright = require(process.env.PERSEA_PLAYWRIGHT_MODULE || require.resolve("playwright"));
const chromiumPath = require("./browser_path.cjs");
const { startFixture } = require("./unified_reopen_fixture.cjs");
const { startWorkspaceFixture } = require("./workspace_fixture.cjs");

const UI = process.env.PERSEA_UI_DIR || path.resolve(__dirname, "..");
const ENGINE = process.env.PERSEA_AGENTS_MENU_ENGINE || process.env.PERSEA_ENGINE || "chromium";

const token = () => crypto.randomBytes(32).toString("base64url");

function postControlJSON(rawURL, payload) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(rawURL);
    const body = JSON.stringify(payload);
    const mod = parsed.protocol === "https:" ? https : http;
    const req = mod.request(parsed, {
      method: "POST",
      rejectUnauthorized: false,
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body),
      },
    }, (res) => {
      let data = "";
      res.on("data", (chunk) => { data += chunk; });
      res.on("end", () => {
        if (res.statusCode >= 200 && res.statusCode < 300) resolve(data);
        else reject(new Error(`control POST ${parsed.pathname} failed: ${res.statusCode} ${data}`));
      });
    });
    req.on("error", reject);
    req.end(body);
  });
}

function makeAuthority(n) {
  return {
    realm: "local",
    server: "default",
    uid: 1000,
    selector_kind: "socket_name",
    selector_value: "default",
    boot_id: "agents-menu-boot",
    server_pid: 4242,
    server_start: 1000,
    session_id: `$${n}`,
    session_created: 1790000000 + n,
  };
}

async function runWorkspaceAgentsGate(browser) {
  const useTLS = ENGINE === "webkit";
  const fixture = await startWorkspaceFixture(UI, { tls: useTLS, playwrightScreenshotStyle: true });
  const control = (body) => postControlJSON(`${fixture.origin}/__fixture/control`, body);
  const leaf = (name) => ({ kind: "leaf", session: { realm: "local", server: "private", name }, on_missing: "offer" });
  const nowSec = Math.floor(Date.now() / 1000);
  let injectAgents = false;
  const pastAgents = [
    {
      handle: "ag_k7v2aaae",
      realm: "local",
      provider: { kind: "claude", label: "Claude Code", monogram: "CC" },
      agent_id: "past-claude-1",
      alias: "Migration Cleanup",
      description: "Cleaned up stale schema migrations",
      status: "past",
      first_seen_at: nowSec - 7200,
      last_active_at: nowSec - 1800,
      ended_at: nowSec - 1800,
      revision: "2",
      terminals: [{ realm: "local", server: "private", name: "s2", alias: "Auth Reviewer", visits: 1, first_seen_at: nowSec - 7200, last_seen_at: nowSec - 1800, alive: true }],
      workspaces: [{ id: "ws-backend", name: "Backend", visits: 1 }],
      current_workspaces: [],
      visit_count: 1,
      commands: { describe: "persea-terminal agent describe ag_k7v2aaae --json" },
    },
    {
      handle: "ag_k7v2aaaf",
      realm: "local",
      provider: { kind: "codex", label: "Codex", monogram: "CX" },
      agent_id: "past-codex-closed",
      alias: "Old Closed Shell",
      status: "past",
      first_seen_at: nowSec - 36000,
      last_active_at: nowSec - 7200,
      ended_at: nowSec - 7200,
      revision: "1",
      terminals: [{ realm: "local", server: "private", name: "dead99", visits: 1, first_seen_at: nowSec - 36000, last_seen_at: nowSec - 7200, alive: false }],
      workspaces: [],
      current_workspaces: [],
      visit_count: 1,
      commands: { describe: "persea-terminal agent describe ag_k7v2aaaf --json" },
    },
  ];
  const agentsByName = {
    s1: { kind: "antigravity", id: "11111111-2222-3333-4444-555555555555", handle: "ag_k7v2aaab", alias: "API Lead", first_seen_at: nowSec - 1800, last_active_at: nowSec - 10, revision: 1, state: "working", presence: "reported", launch_cwd: "/workspace/team/backend-api", reported_at: nowSec - 10 },
    s2: { kind: "claude", id: "22222222-3333-4444-5555-666666666666", handle: "ag_k7v2aaac", alias: "Auth Reviewer", first_seen_at: nowSec - 1200, last_active_at: nowSec - 20, revision: 1, state: "idle", presence: "reported", launch_cwd: "/workspace/team/backend-api", reported_at: nowSec - 20 },
    s3: { kind: "codex", id: "33333333-4444-5555-6666-777777777777", handle: "ag_k7v2aaad", alias: "Frontend Build", first_seen_at: nowSec - 900, last_active_at: nowSec - 15, revision: 1, state: "attention", presence: "reported", launch_cwd: "/workspace/team/web-app", reported_at: nowSec - 15 },
    s4: { kind: "opencode", id: "44444444-5555-6666-7777-888888888888", handle: "ag_k7v2aaag", role: "subagent", first_seen_at: nowSec - 600, last_active_at: nowSec - 25, revision: 1, state: "working", presence: "reported", launch_cwd: "/workspace/team/scratch", reported_at: nowSec - 25 },
  };
  const aliasesByName = { s1: "API Lead", s2: "Auth Reviewer", s3: "Frontend Build", s4: "Subagent Worker", s5: "Standalone Sandbox" };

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
    page.on("pageerror", (e) => errors.push(String(e)));

    await page.route("**/api/inventory", async (route) => {
      const resp = await route.fetch();
      const body = await resp.json();
      for (const realm of body.realms || []) {
        for (const srv of realm.servers || []) {
          srv.can_create_ephemeral = true;
          for (const sess of srv.sessions || []) {
            if (injectAgents && agentsByName[sess.name]) {
              sess.agent = agentsByName[sess.name];
            } else {
              delete sess.agent;
            }
            sess.pane_command = injectAgents && sess.agent ? sess.agent.kind : "bash";
            sess.pane_path = sess.agent?.launch_cwd || "/workspace/team/backend-api";
          }
        }
      }
      body.aliases = Object.entries(aliasesByName).map(([name, display], idx) => {
        const match = body.realms[0].servers[0].sessions.find((s) => s.name === name);
        return { alias_id: `a${idx}`, display_alias: display, revision: 1, realm: "local", server: "private", session_name: name, state: "active", session_incarnation: match.authority };
      });
      await route.fulfill({ response: resp, body: JSON.stringify(body) });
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

    await page.route("**/api/agent-sessions**", async (route) => {
      const u = new URL(route.request().url());
      if (u.pathname.endsWith("/ref") && route.request().method() === "POST") {
        const handle = decodeURIComponent(u.pathname.slice("/api/agent-sessions/".length, -4));
        const stagedPath = `/var/lib/persea-terminal-staging/local/file-${"a".repeat(32)}.json`;
        const text = `persea-agent handle=${handle} realm=local kind=antigravity name="API Lead" tmux=s1 sid=11111111-2222-3333-4444-555555555555 describe="persea-terminal agent describe ${handle} --json" metadata_json=${stagedPath}`;
        await route.fulfill({
          status: 201,
          contentType: "application/json",
          body: JSON.stringify({ handle, destination_realm: "local", file_staged: true, path: stagedPath, text, descriptor: { schema: "persea.agent-session/v1", handle } }),
        });
        return;
      }
      if (u.pathname === "/api/agent-sessions") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ items: pastAgents, counts: { live: injectAgents ? 4 : 0, past: pastAgents.length, subagents: 1 } }),
        });
        return;
      }
      const handle = decodeURIComponent(u.pathname.slice("/api/agent-sessions/".length));
      if (route.request().method() === "PATCH") {
        const body = route.request().postDataJSON() || {};
        const liveEntry = Object.values(agentsByName).find((a) => a.handle === handle);
        const pastEntry = pastAgents.find((p) => p.handle === handle);
        if (liveEntry) {
          if (body.alias !== undefined) liveEntry.alias = body.alias;
          liveEntry.revision = (liveEntry.revision || 1) + 1;
          if (body.parent_handle !== undefined) {
            liveEntry.lineage = body.parent_handle
              ? { parent_handle: body.parent_handle, parent_label: "Auth Reviewer", kind: body.lineage_kind || "fork", source: "manual" }
              : undefined;
          }
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              handle,
              realm: "local",
              provider: { kind: liveEntry.kind, label: liveEntry.kind === "antigravity" ? "Antigravity" : "Claude Code", monogram: liveEntry.kind === "antigravity" ? "AG" : "CC" },
              agent_id: liveEntry.id,
              alias: liveEntry.alias,
              description: body.description || "",
              status: "live",
              first_seen_at: liveEntry.first_seen_at,
              last_active_at: liveEntry.last_active_at,
              revision: String(liveEntry.revision),
              ...(liveEntry.lineage ? { lineage: liveEntry.lineage } : {}),
              terminals: [],
              workspaces: [],
              current_workspaces: [],
              visit_count: 1,
              commands: { describe: `persea-terminal agent describe ${handle} --json` },
            }),
          });
          return;
        }
        if (pastEntry) {
          if (body.alias !== undefined) pastEntry.alias = body.alias;
          if (body.description !== undefined) pastEntry.description = body.description;
          pastEntry.revision = String(Number(pastEntry.revision || "1") + 1);
          await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(pastEntry) });
          return;
        }
      }
      const liveEntry = Object.values(agentsByName).find((a) => a.handle === handle);
      if (liveEntry) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            handle,
            realm: "local",
            provider: { kind: liveEntry.kind, label: liveEntry.kind === "antigravity" ? "Antigravity" : "Claude Code", monogram: liveEntry.kind === "antigravity" ? "AG" : "CC" },
            agent_id: liveEntry.id,
            alias: liveEntry.alias,
            description: "Initial note",
            status: "live",
            first_seen_at: liveEntry.first_seen_at,
            last_active_at: liveEntry.last_active_at,
            revision: String(liveEntry.revision || 1),
            ...(liveEntry.lineage ? { lineage: liveEntry.lineage } : {}),
            terminals: [],
            workspaces: [],
            current_workspaces: [],
            visit_count: 1,
            commands: { describe: `persea-terminal agent describe ${handle} --json` },
          }),
        });
        return;
      }
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(pastAgents.find((p) => p.handle === handle) || pastAgents[0]) });
    });

    await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=Backend`);
    await page.locator(".ws-landing__open").waitFor();
    await page.locator(".ws-landing__open").click();
    await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);

    // 1. At 0 live agents, header Agents button is hidden.
    assert.equal(await page.locator(".ws-workspace-agents").isVisible(), false, "Agents trigger must stay hidden at 0 agents");

    // 2. Inject agents, refresh -> canonical order Shell · Notes · Files · Agents · Usage · Dashboard, uniform 28px height.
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
      const items = Array.from(document.querySelectorAll(".ws-workspace-header__actions button, .ws-workspace-header__actions a"))
        .filter((el) => el.getClientRects().length > 0 && !el.hidden);
      return {
        order: items.map((el) => el.dataset.tool || el.className.split(" ")[0]),
        heights: items.map((el) => Math.round(el.getBoundingClientRect().height)),
      };
    });
    assert.deepEqual(headerCheck.order, ["shell", "notes", "files", "agents", "persea-usage-pill", "ws-workspace-dashboard"], `wrong header tool order: ${JSON.stringify(headerCheck.order)}`);
    assert.ok(headerCheck.heights.every((h) => h === 28), `expected all header controls 28px: ${JSON.stringify(headerCheck.heights)}`);

    // 3. Open dropdown: check live workspace grouping, CC monogram, Recently ended section, and All agents & history link.
    await page.locator(".ws-workspace-agents").click();
    const menu = page.locator(".persea-agents-menu");
    await menu.waitFor({ state: "visible" });
    await menu.locator('.persea-agent-row--past').first().waitFor({ state: "visible" });

    const menuAudit = await menu.evaluate((el) => {
      const list = el.querySelector(".persea-agents-menu__list");
      const search = el.querySelector(".persea-agents-menu__search");
      const liveRows = Array.from(el.querySelectorAll(".persea-agent-row:not(.persea-agent-row--past)"));
      const pastRows = Array.from(el.querySelectorAll(".persea-agent-row--past"));
      const widths = liveRows.map((r) => Math.round(r.querySelector(".persea-agent-row__line1").getBoundingClientRect().width));
      const monos = liveRows.map((r) => r.querySelector(".persea-agent-mono")?.textContent);
      const pastClosed = el.querySelector('.persea-agent-row--past[data-agent-handle="ag_k7v2aaaf"] .persea-agent-row__main');
      return {
        listRole: list.getAttribute("role"),
        searchActiveDesc: search.getAttribute("aria-activedescendant"),
        menuActiveDesc: el.getAttribute("aria-activedescendant"),
        groups: Array.from(el.querySelectorAll(".persea-agent-group:not([data-group-kind=\"past\"]) .persea-agent-group__name")).map((n) => n.textContent),
        liveRowHeights: liveRows.map((r) => Math.round(r.getBoundingClientRect().height)),
        pastRowCount: pastRows.length,
        monos,
        widthsAllEqual: new Set(widths).size === 1,
        unassignedTarget: el.querySelector('.persea-agent-group[data-group-kind="none"] a.persea-agent-row__main')?.getAttribute("target"),
        pastClosedDisabled: pastClosed?.getAttribute("aria-disabled"),
        allLinkText: el.querySelector(".persea-agents-menu__all-link")?.textContent?.trim(),
      };
    });
    assert.equal(menuAudit.listRole, null, "Agents menu list must not use invalid role=listbox");
    assert.equal(menuAudit.searchActiveDesc, null, "Agents menu must not set aria-activedescendant on search");
    assert.equal(menuAudit.menuActiveDesc, null, "Agents menu must not set aria-activedescendant on dialog");
    assert.deepEqual(menuAudit.groups, ["Backend", "Frontend", "Not in a workspace"]);
    assert.ok(menuAudit.monos.includes("CC"), `Claude Code monogram must be CC, got ${JSON.stringify(menuAudit.monos)}`);
    assert.ok(menuAudit.liveRowHeights.every((h) => h <= 46), `rows exceeded 46px on desktop: ${JSON.stringify(menuAudit.liveRowHeights)}`);
    assert.equal(menuAudit.widthsAllEqual, true, "row title widths must align identically");
    assert.equal(menuAudit.unassignedTarget, "_blank", "unassigned agent in workspace must open in new tab");
    assert.equal(menuAudit.pastRowCount, 2, "Recently ended must show recent past agents");
    assert.equal(menuAudit.pastClosedDisabled, "true", "Past agent with closed terminal must be non-navigable");
    assert.ok(menuAudit.allLinkText && menuAudit.allLinkText.includes("All agents"), `expected All agents footer link, got ${menuAudit.allLinkText}`);

    // 4. Collapse toggle on Recently ended persists across close/reopen.
    const pastToggle = menu.locator(".persea-agent-group__toggle");
    assert.equal(await pastToggle.getAttribute("aria-expanded"), "true");
    await pastToggle.click();
    assert.equal(await pastToggle.getAttribute("aria-expanded"), "false");
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    await page.locator(".ws-workspace-agents").click();
    await menu.waitFor({ state: "visible" });
    assert.equal(await pastToggle.getAttribute("aria-expanded"), "false", "Recently ended collapsed state must persist");

    // 5. Search matches past agents and temporarily auto-expands without mutating saved state.
    const search = menu.locator(".persea-agents-menu__search");
    await search.fill("Migration");
    assert.equal(await menu.locator(".persea-agent-row--past").count(), 1, "Search must find matching past agent");
    assert.equal(await pastToggle.getAttribute("aria-expanded"), "true", "Search must auto-expand matching past agents");
    await search.evaluate((el) => el.setSelectionRange(0, 5));
    await page.keyboard.press("Control+c");
    assert.equal(await menu.locator(".persea-agents-menu__live").textContent(), "", "Ctrl+C with selected search text must not hijack copy");
    await page.keyboard.press("Escape");
    assert.equal(await search.inputValue(), "", "First Escape must clear search query");
    assert.equal(await pastToggle.getAttribute("aria-expanded"), "false", "Clearing search restores saved collapsed state");
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    const returnedFocus = await page.evaluate(() => document.activeElement?.classList.contains("ws-workspace-agents"));
    assert.equal(returnedFocus, true, "Closing with Escape must return focus to Agents trigger");

    // 6. Shift+Enter inserts crisp file-ref / short handle (ZERO base64 persea:v1:!).
    await page.locator(".ws-workspace-agents").click();
    await menu.waitFor({ state: "visible" });
    await page.keyboard.press("ArrowDown"); // s1 (ag_k7v2aaab)
    await page.keyboard.press("Shift+Enter");
    await menu.waitFor({ state: "hidden" });
    await page.waitForFunction(() => (document.querySelector('.ws-cell[data-ws-designated="true"] .attachment-page__composer-textarea')?.value || "").includes("ag_k7v2aaab"));
    const insertedVal = await page.locator('.ws-cell[data-ws-designated="true"] .attachment-page__composer-textarea').inputValue();
    assert.ok(insertedVal.includes("metadata_json=/var/lib/persea-terminal-staging/local/file-"), `Expected 1-line materialized metadata_json ref path, got: ${insertedVal}`);
    assert.ok(insertedVal.includes("realm=local"), `Expected realm= in materialized ref: ${insertedVal}`);
    assert.ok(!insertedVal.includes("\n") && !insertedVal.includes("\r"), `Composer ref must be strictly 1 line: ${JSON.stringify(insertedVal)}`);
    assert.ok(!insertedVal.includes("persea:v1:"), `Composer ref must NEVER contain base64 persea:v1 blobs: ${insertedVal}`);

    // 6a. Agents button visibly shows amber attention count ("1") for s3 needing attention.
    const attnBadge = await page.evaluate(() => {
      const el = document.querySelector(".ws-workspace-agents .persea-tool__count");
      return { hidden: el?.hidden ?? true, text: el?.textContent ?? "" };
    });
    assert.deepEqual(attnBadge, { hidden: false, text: "1" }, `Expected visible attention count 1 on Agents button, got: ${JSON.stringify(attnBadge)}`);

    // 6b. Inline editing directly inside Agents ▾: Escape closes ONLY editor, draft restores, Save patches alias + fork parent with zero inline styles!
    await page.locator(".ws-workspace-agents").click();
    await menu.waitFor({ state: "visible" });
    const apiRow = menu.locator(".persea-agent-row", { hasText: "API Lead" });
    await apiRow.locator('button[data-ref-action="edit"]').click();
    const inlineForm = menu.locator("form.persea-agent-edit");
    await inlineForm.waitFor({ state: "visible" });
    await inlineForm.locator('input[name="alias"]').fill("API Architect");
    // Pressing Escape inside editor closes ONLY editor, leaving Agents ▾ open!
    await page.keyboard.press("Escape");
    await inlineForm.waitFor({ state: "hidden" });
    assert.equal(await menu.isVisible(), true, "First Escape inside inline editor must keep Agents menu open");
    // Reopen editor -> draft must be restored!
    await apiRow.locator('button[data-ref-action="edit"]').click();
    await inlineForm.waitFor({ state: "visible" });
    assert.equal(await inlineForm.locator('input[name="alias"]').inputValue(), "API Architect", "Inline edit draft must restore on reopen");
    await inlineForm.locator('select[name="parent_handle"]').waitFor({ state: "visible" });
    await page.waitForFunction(() => !document.querySelector('form.persea-agent-edit select[name="parent_handle"]')?.disabled);
    await inlineForm.locator('select[name="parent_handle"]').selectOption("ag_k7v2aaac");
    await inlineForm.locator('button[type="submit"]').click();
    await inlineForm.waitFor({ state: "hidden" });
    await page.waitForFunction(() => (document.querySelector(".persea-agents-menu .persea-agent-row__name")?.textContent || "") === "API Architect");
    const zeroInlineStylesMenu = await menu.evaluate((el) => el.querySelectorAll("[style]").length);
    assert.equal(zeroInlineStylesMenu, 0, "Agents menu and inline editor must have ZERO inline style attributes");
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });

    // 7. Clicking "All agents & history" opens the Dashboard overlay directly on #dashboard-agents!
    await page.locator(".ws-workspace-agents").click();
    await menu.waitFor({ state: "visible" });
    await menu.locator(".persea-agents-menu__all-link").click();
    await menu.waitFor({ state: "hidden" });
    await page.locator(".ws-dashboard-overlay #dashboard-agents:not([hidden])").waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.querySelector(".ws-dashboard-overlay")?.dataset.open === "false");

    // 7b. Sleeping a pane with a live agent MUST keep it in its Current workspace
    // group (never evicted to "Not in a workspace") in both Agents ▾ and
    // Dashboard overlay → Agents, and clicking it wakes the sleeping pane in-place.
    await page.locator('.ws-cell[data-ws-session="s2"] .persea-unified-tag').click();
    const s2SleepBtn = page.locator('.ws-cell[data-ws-session="s2"] .persea-unified-identity__sleep-btn');
    await s2SleepBtn.waitFor({ state: "visible", timeout: 5000 });
    await s2SleepBtn.click();
    await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="s2"]')?.dataset.wsState === "sleeping");

    await page.locator(".ws-workspace-agents").click();
    await menu.waitFor({ state: "visible" });
    const sleepGrouping = await menu.evaluate((el) => {
      const currentRows = Array.from(el.querySelectorAll('.persea-agent-group[data-group-kind="current"] .persea-agent-row__name')).map((n) => n.textContent);
      const unassignedRows = Array.from(el.querySelectorAll('.persea-agent-group[data-group-kind="none"] .persea-agent-row__name')).map((n) => n.textContent);
      const authLink = el.querySelector('.persea-agent-group[data-group-kind="current"] .persea-agent-row[data-session-scope] a.persea-agent-row__main[target="_blank"]');
      const sleepPills = Array.from(el.querySelectorAll('.persea-agent-group[data-group-kind="current"] .persea-pill--sleep')).map((n) => n.textContent?.trim());
      return { currentRows, unassignedRows, hasBlankTargetInCurrent: Boolean(authLink), sleepPills };
    });
    assert.ok(sleepGrouping.currentRows.includes("Auth Reviewer"), `Sleeping pane agent must remain in Current workspace group: ${JSON.stringify(sleepGrouping)}`);
    assert.ok(!sleepGrouping.unassignedRows.includes("Auth Reviewer"), `Sleeping pane agent must not be evicted to Not in a workspace: ${JSON.stringify(sleepGrouping)}`);
    assert.equal(sleepGrouping.hasBlankTargetInCurrent, false, "Sleeping pane agent in Current workspace must stay in-place (not target=_blank)");
    assert.ok(sleepGrouping.sleepPills.includes("Asleep"), `Sleeping pane agent must display Asleep pill: ${JSON.stringify(sleepGrouping)}`);

    // Open Dashboard overlay → Agents while s2 is sleeping: must also stay in Current group!
    await menu.locator(".persea-agents-menu__all-link").click();
    await menu.waitFor({ state: "hidden" });
    await page.locator(".ws-dashboard-overlay #dashboard-agents:not([hidden])").waitFor({ state: "visible" });
    const overlaySleepGrouping = await page.evaluate(() => {
      const overlay = document.querySelector(".ws-dashboard-overlay #dashboard-agents");
      const currentTitles = Array.from(overlay.querySelectorAll('.agent-group[data-group-kind="current"] .agent-card__title')).map((n) => n.textContent);
      const noneTitles = Array.from(overlay.querySelectorAll('.agent-group[data-group-kind="none"] .agent-card__title')).map((n) => n.textContent);
      return { currentTitles, noneTitles };
    });
    assert.ok(overlaySleepGrouping.currentTitles.includes("Auth Reviewer"), `Overlay must keep sleeping pane agent in Current workspace: ${JSON.stringify(overlaySleepGrouping)}`);
    assert.ok(!overlaySleepGrouping.noneTitles.includes("Auth Reviewer"), `Overlay must not evict sleeping pane agent to Not in a workspace: ${JSON.stringify(overlaySleepGrouping)}`);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.querySelector(".ws-dashboard-overlay")?.dataset.open === "false");

    // Clicking the sleeping pane agent in Agents ▾ focuses AND wakes s2 in-place!
    await page.locator(".ws-workspace-agents").click();
    await menu.waitFor({ state: "visible" });
    await menu.locator('.persea-agent-group[data-group-kind="current"] .persea-agent-row', { has: page.locator(".persea-agent-row__name", { hasText: "Auth Reviewer" }) }).locator(".persea-agent-row__main").click();
    await menu.waitFor({ state: "hidden" });
    await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="s2"]')?.dataset.wsState === "live", undefined, { timeout: 10000 });
    await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-designated="true"]')?.dataset.wsSession === "s2");

    // 7c. P1-1 regression: if a sleeping pane's session is killed & replaced by a
    // brand-new incarnation under the same name BEFORE clicking it in Agents ▾,
    // wakePane MUST refuse to attach to the replacement incarnation!
    await page.locator('.ws-cell[data-ws-session="s2"] .persea-unified-tag').click();
    await page.locator('.ws-cell[data-ws-session="s2"] .persea-unified-identity__sleep-btn').click();
    await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="s2"]')?.dataset.wsState === "sleeping");
    await page.locator(".ws-workspace-agents").click();
    await menu.waitFor({ state: "visible" });
    // Replace s2 on the server while the menu holds the stale incarnation!
    await control({ replaceSession: "s2" });
    await menu.locator('.persea-agent-group[data-group-kind="current"] .persea-agent-row', { has: page.locator(".persea-agent-row__name", { hasText: "Auth Reviewer" }) }).locator(".persea-agent-row__main").click();
    await menu.waitFor({ state: "hidden" });
    await page.waitForFunction(() => (document.querySelector(".ws-workspace-notice")?.textContent || "").includes("Session changed before waking"), undefined, { timeout: 8000 });
    const s2StateAfterMismatch = await page.evaluate(() => document.querySelector('.ws-cell[data-ws-session="s2"]')?.dataset.wsState);
    assert.equal(s2StateAfterMismatch, "sleeping", `Mismatched replacement incarnation must keep s2 asleep, got: ${s2StateAfterMismatch}`);

    // 8. Enter on saved-workspace row switches to Frontend workspace and focuses s3.
    await page.locator(".ws-workspace-agents").click();
    await menu.waitFor({ state: "visible" });
    const frontendRow = menu.locator(".persea-agent-row", { hasText: "Frontend Build" }).locator(".persea-agent-row__main");
    await frontendRow.focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelector('.ws-workspace-tab[data-ws-current="true"]')?.textContent?.includes("Frontend"));
    await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-designated="true"]')?.dataset.wsSession === "s3");

    assert.deepEqual(errors, [], `unexpected workspace pageerrors: ${errors.join("; ")}`);
    await ctx.close();
  } finally {
    await fixture.close();
  }
}

async function runStandaloneInsertScopeRaceGate(browser) {
  const useTLS = ENGINE === "webkit";
  const fixture = await startWorkspaceFixture(UI, { tls: useTLS });
  const nowSec = Math.floor(Date.now() / 1000);
  try {
    const control = (body) => postControlJSON(`${fixture.origin}/__fixture/control`, body);
    await control({ reset: true, sessions: ["s1", "s2"] });
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: true });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.message));

    let holdRefResolve = null;
    let holdNextRef = false;
    await page.route("**/api/inventory", async (route) => {
      const resp = await route.fetch();
      const body = await resp.json();
      for (const realm of body.realms || []) {
        for (const srv of realm.servers || []) {
          for (const sess of srv.sessions || []) {
            if (sess.name === "s1") {
              sess.agent = { kind: "claude", id: "conv-s1", handle: "ag_k7v2aaab", alias: "Session One", first_seen_at: nowSec - 600, last_active_at: nowSec - 5, revision: 1, state: "working", presence: "reported", reported_at: nowSec - 5 };
            } else if (sess.name === "s2") {
              sess.agent = { kind: "codex", id: "conv-s2", handle: "ag_k7v2aaac", alias: "Session Two", first_seen_at: nowSec - 300, last_active_at: nowSec - 10, revision: 1, state: "idle", presence: "reported", reported_at: nowSec - 10 };
            }
          }
        }
      }
      await route.fulfill({ response: resp, body: JSON.stringify(body) });
    });
    await page.route("**/api/agent-sessions**", async (route) => {
      const u = new URL(route.request().url());
      if (u.pathname.endsWith("/ref") && route.request().method() === "POST") {
        if (holdNextRef) {
          holdNextRef = false;
          await new Promise((resolve) => { holdRefResolve = resolve; });
        }
        const handle = decodeURIComponent(u.pathname.slice("/api/agent-sessions/".length, -4));
        const stagedPath = `/var/lib/persea-terminal-staging/local/file-${"b".repeat(32)}.json`;
        const text = `persea-agent handle=${handle} realm=local kind=claude name="Session One" tmux=s1 sid=conv-s1 describe="persea-terminal agent describe ${handle} --json" metadata_json=${stagedPath}`;
        await route.fulfill({
          status: 201,
          contentType: "application/json",
          body: JSON.stringify({ handle, destination_realm: "local", file_staged: true, path: stagedPath, text, descriptor: { schema: "persea.agent-session/v1", handle } }),
        });
        return;
      }
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: [], counts: { live: 2, past: 0, subagents: 0 } }) });
    });

    // Open standalone terminal on s1 via Dashboard.
    await page.goto(fixture.origin);
    await page.locator("#dashboard-sessions .session-card").first().waitFor();
    const s1Open = page.locator("#dashboard-sessions .session-card", { hasText: "s1" }).locator("a.session-open-action");
    await s1Open.click();
    await page.waitForFunction(() => window.location.pathname === "/terminal");
    await page.locator(".xterm-rows").first().waitFor();
    await page.locator(".persea-unified-agents").waitFor({ state: "visible" });

    // Hold async ref materialization for ag_k7v2aaab while we switch standalone page from s1 -> s2.
    holdNextRef = true;
    await page.locator(".persea-unified-agents").click();
    const menu = page.locator(".persea-agents-menu");
    await menu.waitFor({ state: "visible" });
    await menu.locator(".persea-agent-row", { hasText: "Session One" }).locator('button[data-ref-action="insert"]').click();
    await page.waitForTimeout(50);
    // Switch session to s2 via session switcher while materialization is in-flight!
    await page.keyboard.press("Escape");
    await page.locator(".persea-unified-tag").click();
    const switcher = page.locator(".persea-session-switcher:visible");
    await switcher.locator('.persea-session-switcher__row[aria-label="Switch to s2"]').waitFor({ state: "visible" });
    await switcher.locator('.persea-session-switcher__row[aria-label="Switch to s2"]').click();
    await page.waitForFunction(() => (document.querySelector(".persea-unified-tag")?.textContent || "").includes("s2"));

    // Release the delayed materialization from s1 — must NOT land in s2's Composer!
    assert.ok(holdRefResolve, "Expected held ref materialization request");
    holdRefResolve();
    await page.waitForTimeout(250);
    const s2Draft = await page.evaluate(() => document.querySelector(".attachment-page__composer-textarea")?.value || "");
    assert.equal(s2Draft, "", `Delayed s1 ref materialization leaked into s2 Composer: ${JSON.stringify(s2Draft)}`);

    // Now trigger a fresh insert while settled on s2 — MUST succeed!
    await page.locator(".persea-unified-agents").click();
    await menu.waitFor({ state: "visible" });
    await menu.locator(".persea-agent-row", { hasText: "Session One" }).locator('button[data-ref-action="insert"]').click();
    await page.waitForFunction(() => (document.querySelector(".attachment-page__composer-textarea")?.value || "").includes("ag_k7v2aaab"));
    assert.deepEqual(errors, [], `unexpected standalone pageerrors: ${errors.join("; ")}`);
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
      pane_command: "claude", pane_path: "/workspace/team/backend-api", authority: makeAuthority(1),
      unified: { state: "open", origin: "reconstructed" },
      agent: { kind: "claude", id: "11111111-2222-3333-4444-555555555555", handle: "ag_k7v2aaab", alias: "API Lead", first_seen_at: nowSec - 3600, last_active_at: nowSec - 10, revision: 1, state: "working", presence: "reported", launch_cwd: "/workspace/team/backend-api", reported_at: nowSec - 10 },
    },
    {
      handles: { alias: token(), observe: token(), control: token() },
      realm: "local", server: "default", server_status: "ok", session_id: "$2", name: "s2",
      width: 120, height: 36, attached: 0, activity: nowSec - 120, output_activity: nowSec - 40,
      pane_command: "codex", pane_path: "/workspace/team/web-app", authority: makeAuthority(2),
      unified: { state: "adoptable" },
      agent: { kind: "codex", id: "77777777-6666-5555-4444-333333333333", handle: "ag_k7v2aaac", state: "attention", role: "subagent", first_seen_at: nowSec - 1200, last_active_at: nowSec - 15, revision: 1, presence: "reported", launch_cwd: "/workspace/team/web-app", reported_at: nowSec - 15 },
    },
  ];
  const aliases = [
    { alias_id: "a1", display_alias: "API Shell", revision: 1, realm: "local", server: "default", session_name: "s1", state: "active", session_incarnation: makeAuthority(1) },
  ];
  const workspaces = [
    { workspace_id: "1".repeat(32), name: "Backend", normalized_name: "backend", revision: 1, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", tree: { kind: "leaf", session: { realm: "local", server: "default", name: "s1" }, on_missing: "offer" } },
  ];
  let agentRecords = [
    {
      handle: "ag_k7v2aaab", realm: "local", provider: { kind: "claude", label: "Claude Code", monogram: "CC" },
      agent_id: "11111111-2222-3333-4444-555555555555", alias: "API Lead", description: "Owns REST and registry APIs",
      status: "live", first_seen_at: nowSec - 3600, last_active_at: nowSec - 10, revision: "1",
      live: { state: "working", presence: "reported", server: "default", terminal: "s1", visit: 2 },
      terminals: [{ realm: "local", server: "default", name: "s1", alias: "API Shell", visits: 2, first_seen_at: nowSec - 3600, last_seen_at: nowSec - 10, alive: true }],
      workspaces: [{ id: "1".repeat(32), name: "Backend", visits: 2 }],
      current_workspaces: [{ id: "1".repeat(32), name: "Backend" }],
      visit_count: 2,
      commands: { describe: "persea-terminal agent describe ag_k7v2aaab --json", read: "persea-terminal agent read ag_k7v2aaab --lines 80" },
    },
    {
      handle: "ag_k7v2aaac", realm: "local", provider: { kind: "codex", label: "Codex", monogram: "CX" },
      agent_id: "77777777-6666-5555-4444-333333333333", role: "subagent",
      status: "live", first_seen_at: nowSec - 1200, last_active_at: nowSec - 15, revision: "1",
      live: { state: "attention", presence: "reported", server: "default", terminal: "s2", visit: 1 },
      lineage: { parent_handle: "ag_k7v2aaab", kind: "fork", source: "auto", root_handle: "ag_k7v2aaab", parent: { handle: "ag_k7v2aaab", label: "API Lead", provider: { kind: "claude", label: "Claude Code", monogram: "CC" } } },
      terminals: [{ realm: "local", server: "default", name: "s2", visits: 1, first_seen_at: nowSec - 1200, last_seen_at: nowSec - 15, alive: true }],
      workspaces: [],
      current_workspaces: [],
      visit_count: 1,
      commands: { describe: "persea-terminal agent describe ag_k7v2aaac --json", read: "persea-terminal agent read ag_k7v2aaac --lines 80" },
    },
    {
      handle: "ag_k7v2aaad", realm: "local", provider: { kind: "antigravity", label: "Antigravity", monogram: "AG" },
      agent_id: "99999999-8888-7777-6666-555555555555", alias: "Past Release", description: "Deployed prior tag",
      status: "past", first_seen_at: nowSec - 7200, last_active_at: nowSec - 2400, ended_at: nowSec - 2400, revision: "1",
      terminals: [{ realm: "local", server: "default", name: "s1", alias: "API Shell", visits: 1, first_seen_at: nowSec - 7200, last_seen_at: nowSec - 2400, alive: true }],
      workspaces: [{ id: "1".repeat(32), name: "Backend", visits: 1 }],
      current_workspaces: [],
      visit_count: 1,
      commands: { describe: "persea-terminal agent describe ag_k7v2aaad --json" },
    },
    {
      handle: "ag_k7v2aaae", realm: "local", provider: { kind: "claude", label: "Claude Code", monogram: "CC" },
      agent_id: "88888888-7777-6666-5555-444444444444", alias: "Closed Term Agent",
      status: "past", first_seen_at: nowSec - 10800, last_active_at: nowSec - 5400, ended_at: nowSec - 5400, revision: "1",
      terminals: [{ realm: "local", server: "default", name: "gone1", visits: 1, first_seen_at: nowSec - 10800, last_seen_at: nowSec - 5400, alive: false }],
      workspaces: [],
      current_workspaces: [],
      visit_count: 1,
      commands: { describe: "persea-terminal agent describe ag_k7v2aaae --json" },
    },
  ];
  let simulateConflictOnce = false;

  const json = (res, code, val) => {
    res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(val));
  };
  const readBody = async (req) => { let b = ""; for await (const c of req) b += c; return b ? JSON.parse(b) : {}; };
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
      if (url.pathname === "/api/session-previews") {
        json(res, 200, { rows: ["$ ok"], ansi_rows: ["$ ok"], width: 120, height: 36, captured_at: Date.now(), truncated: false });
        return true;
      }
      if (url.pathname === "/api/agent-sessions") {
        const term = url.searchParams.get("terminal") || "";
        const lineageOnly = url.searchParams.get("lineage") === "1";
        let items = agentRecords.filter((r) => !term || r.terminals.some((t) => `${t.realm}/${t.server}/${t.name}` === term || t.name === term));
        let standalone = 0;
        if (lineageOnly) {
          const linked = new Set();
          for (const r of items) {
            if (r.lineage?.parent_handle) { linked.add(r.handle); linked.add(r.lineage.parent_handle); }
          }
          standalone = items.filter((r) => !linked.has(r.handle)).length;
          items = items.filter((r) => linked.has(r.handle));
        }
        json(res, 200, {
          items,
          counts: { live: agentRecords.filter((r) => r.status === "live").length, past: agentRecords.filter((r) => r.status !== "live").length, subagents: 1, ...(lineageOnly ? { standalone } : {}) },
        });
        return true;
      }
      if (url.pathname.startsWith("/api/agent-sessions/")) {
        const rest = url.pathname.slice("/api/agent-sessions/".length);
        const isRef = rest.endsWith("/ref");
        const handle = decodeURIComponent(isRef ? rest.slice(0, -4) : rest);
        const rec = agentRecords.find((r) => r.handle === handle);
        if (!rec) { json(res, 404, { error: "agent_not_found" }); return true; }
        if (isRef && req.method === "POST") {
          const stagedPath = `/var/lib/persea-terminal-staging/local/file-${"b".repeat(32)}.json`;
          json(res, 201, { handle, destination_realm: "local", file_staged: true, path: stagedPath, text: `persea-agent handle=${handle} realm=${rec.realm} kind=${rec.provider.kind} describe="persea-terminal agent describe ${handle} --json" metadata_json=${stagedPath}`, descriptor: { schema: "persea.agent-session/v1", ...rec } });
          return true;
        }
        if (req.method === "GET") { json(res, 200, rec); return true; }
        if (req.method === "PATCH") {
          const body = await readBody(req);
          if (simulateConflictOnce) {
            simulateConflictOnce = false;
            rec.alias = "Remote Edit";
            rec.revision = String(Number(rec.revision) + 1);
            json(res, 409, { error: "revision_conflict", record: rec });
            return true;
          }
          if (body.alias !== undefined) rec.alias = body.alias;
          if (body.description !== undefined) rec.description = body.description;
          if (body.parent_handle !== undefined) {
            rec.lineage = body.parent_handle
              ? { parent_handle: body.parent_handle, kind: body.lineage_kind || "fork", source: "manual" }
              : undefined;
          }
          rec.revision = String(Number(rec.revision) + 1);
          if (handle === "ag_k7v2aaab") sessions[0].agent.alias = rec.alias;
          json(res, 200, rec);
          return true;
        }
        if (req.method === "DELETE") {
          if (rec.status === "live") { json(res, 409, { error: "agent_live" }); return true; }
          agentRecords = agentRecords.filter((r) => r.handle !== handle);
          res.writeHead(204); res.end();
          return true;
        }
      }
      return false;
    },
  });

  try {
    for (const vp of [{ width: 1440, height: 1000, touch: false }, { width: 390, height: 844, touch: true }, { width: 320, height: 568, touch: true }]) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, hasTouch: vp.touch, isMobile: vp.touch, ignoreHTTPSErrors: true });
      const page = await ctx.newPage();
      page.setDefaultTimeout(7000);
      await page.goto(server.origin);
      await page.locator("#dashboard-sessions .session-card").first().waitFor();

      // Attention dot on top-level Agents tab (because ag_k7v2aaac is in attention state).
      const agentsTab = page.locator('.dashboard-navigation button[aria-controls="dashboard-agents"]');
      assert.equal(await agentsTab.getAttribute("data-attention"), "true", `Agents tab should display attention dot at ${vp.width}px`);

      await agentsTab.click();
      await page.locator("#dashboard-agents .agent-card").first().waitFor();

      const liveStats = await page.evaluate(() => {
        const wsSelect = document.querySelector("#dashboard-agents select.dashboard-workspace-filter");
        const cards = Array.from(document.querySelectorAll("#dashboard-agents .agent-card"));
        return {
          wsSelectW: wsSelect ? Math.round(wsSelect.getBoundingClientRect().width) : 0,
          docOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
          groups: Array.from(document.querySelectorAll("#dashboard-agents .agent-group__name")).map((n) => n.textContent),
          monos: cards.map((c) => c.querySelector(".persea-agent-mono")?.textContent),
          handles: cards.map((c) => c.querySelector(".agent-card__code")?.textContent),
        };
      });
      assert.equal(liveStats.docOverflow, false, `horizontal overflow in Agents at ${vp.width}px`);
      assert.ok(liveStats.wsSelectW <= 290, `workspace select too wide (${liveStats.wsSelectW}px) at ${vp.width}px`);
      assert.deepEqual(liveStats.groups, ["Backend", "Not in a workspace"]);
      assert.ok(liveStats.monos.includes("CC"), `expected CC monogram in Dashboard Agents at ${vp.width}px: ${JSON.stringify(liveStats.monos)}`);
      assert.ok(liveStats.handles.includes("ag_k7v2aaab"), `expected ag_ handle on card: ${JSON.stringify(liveStats.handles)}`);
      const lineageLinkHeight = await page.evaluate(() => {
        const btn = document.querySelector("#dashboard-agents button.agent-card__lineage-link");
        return btn ? Math.round(btn.getBoundingClientRect().height) : 0;
      });
      assert.ok(lineageLinkHeight > 0 && lineageLinkHeight <= 28, `Inline parent link button must not inflate to 44px button chrome at ${vp.width}px (got ${lineageLinkHeight}px)`);

      // Switch to Past -> verify ended cards & closed terminal alignment.
      await page.locator('#dashboard-agents .dashboard-segmented button[data-status-mode="past"]').click();
      await page.waitForFunction(() => document.querySelectorAll('#dashboard-agents .agent-card[data-agent-status="past"]').length >= 1);
      if (vp.width >= 1000) {
        const pastAlign = await page.evaluate(() => {
          const pastCards = Array.from(document.querySelectorAll('#dashboard-agents .agent-card[data-agent-status="past"]'));
          const infoRights = pastCards.map((c) => Math.round(c.querySelector('.agent-card__disclosure')?.getBoundingClientRect().right || 0));
          return { count: pastCards.length, infoRights, aligned: pastCards.length < 2 || Math.abs(infoRights[0] - infoRights[1]) <= 2 };
        });
        assert.equal(pastAlign.aligned, true, `Past card info buttons misaligned: ${JSON.stringify(pastAlign)}`);
      }

      if (vp.width === 1440) {
        // Test Lineage view: toggle [Lineage], verify pure-CSS tree-rail forest, collapse, standalone count, and ZERO inline style attributes!
        await page.locator('#dashboard-agents .dashboard-agent-view-toggle button[data-agent-view="lineage"]').click();
        await page.locator("#dashboard-agents ul.agent-lineage .lineage-node").first().waitFor({ state: "visible" });
        const lineageAudit = await page.evaluate(() => {
          const nodes = Array.from(document.querySelectorAll("#dashboard-agents .lineage-node"));
          const inlineStyleCount = document.querySelector("#dashboard-agents").querySelectorAll("[style]").length;
          // Verify P1-3 fix: action buttons must stay strictly inside the action slot (no overlap with line1!).
          const overlaps = nodes.filter((n) => {
            const l1 = n.querySelector(".persea-agent-row__line1")?.getBoundingClientRect();
            const acts = n.querySelector(".persea-agent-row__actions")?.getBoundingClientRect();
            return Boolean(l1 && acts && acts.left < l1.right - 1);
          }).length;
          return {
            nodeKeys: nodes.map((n) => n.dataset.nodeKey),
            inlineStyleCount,
            overlaps,
            footText: document.querySelector("#dashboard-agents .agent-lineage__foot")?.textContent || "",
            docOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
          };
        });
        assert.deepEqual(lineageAudit.nodeKeys, ["ag_k7v2aaab", "ag_k7v2aaac"], `expected parent -> fork lineage forest: ${JSON.stringify(lineageAudit)}`);
        assert.equal(lineageAudit.inlineStyleCount, 0, "Dashboard Agents Lineage view must have ZERO inline style attributes");
        assert.equal(lineageAudit.overlaps, 0, `Dashboard Lineage action buttons overlapped text column: ${JSON.stringify(lineageAudit)}`);
        assert.equal(lineageAudit.docOverflow, false, "Lineage view must not overflow horizontally");
        assert.ok(lineageAudit.footText.includes("2 standalone"), `expected standalone footer count, got: ${lineageAudit.footText}`);
        // Collapse root -> hides child AND preserves keyboard focus on the toggle button (Opus P1-1)!
        const rootToggle = page.locator('#dashboard-agents .lineage-node[data-node-key="ag_k7v2aaab"] button.lineage-toggle');
        await rootToggle.focus();
        await page.keyboard.press("Enter");
        assert.equal(await page.locator("#dashboard-agents .lineage-node").count(), 1, "Collapsing lineage root must hide its fork child");
        const toggleStillFocused = await page.evaluate(() => {
          const el = document.activeElement;
          return Boolean(el && el.classList.contains("lineage-toggle") && el.closest(".lineage-node")?.dataset.nodeKey === "ag_k7v2aaab");
        });
        assert.equal(toggleStillFocused, true, "Collapsing a Lineage node must keep keyboard focus on its toggle button");
        await page.keyboard.press("Enter");
        assert.equal(await page.locator("#dashboard-agents .lineage-node").count(), 2, "Expanding lineage root must restore its fork child");
        // Switch back to List view for edit/delete checks.
        await page.locator('#dashboard-agents .dashboard-agent-view-toggle button[data-agent-view="list"]').click();
        await page.locator("#dashboard-agents .agent-card").first().waitFor({ state: "visible" });

        // Test Edit dialog: 409 conflict preserves draft, then Save succeeds (200), includes Fork of selector.
        await page.locator('#dashboard-agents .dashboard-segmented button[data-status-mode="live"]').click();
        await page.locator('#dashboard-agents .agent-card[data-agent-handle="ag_k7v2aaab"] .agent-card__edit').click();
        const editDialog = page.locator("dialog.agent-edit-dialog");
        await editDialog.waitFor({ state: "visible" });
        assert.equal(await editDialog.locator('select[name="parent_handle"]').isVisible(), true, "Dashboard Edit dialog must include Fork of parent selector");
        const aliasInput = editDialog.locator('input[name="alias"]');
        const descInput = editDialog.locator('textarea[name="description"]');
        await aliasInput.fill("Registry Lead");
        await descInput.fill("Owns durable registry & file refs");
        simulateConflictOnce = true;
        await editDialog.locator('button[type="submit"]').click();
        await page.waitForFunction(() => (document.querySelector("dialog.agent-edit-dialog .agent-edit-dialog__status")?.textContent || "").includes("Changed elsewhere"));
        assert.equal(await aliasInput.inputValue(), "Registry Lead", "409 conflict must preserve operator alias draft");
        // Second submit succeeds with updated revision.
        await editDialog.locator('button[type="submit"]').click();
        await editDialog.waitFor({ state: "hidden" });
        await page.waitForFunction(() => (document.querySelector('#dashboard-agents .agent-card[data-agent-handle="ag_k7v2aaab"] .agent-card__title')?.textContent || "") === "Registry Lead");

        // Test Remove from history on a Past agent (Cancel focused first, then Confirm removes card).
        await page.locator('#dashboard-agents .dashboard-segmented button[data-status-mode="past"]').click();
        const pastCard = page.locator('#dashboard-agents .agent-card[data-agent-handle="ag_k7v2aaae"]');
        await pastCard.locator('.agent-card__disclosure').click();
        await pastCard.locator(".agent-card__details").waitFor({ state: "visible" });
        await pastCard.getByRole("button", { name: /Remove from history/ }).click();
        const confirmCancel = pastCard.getByRole("button", { name: "Cancel", exact: true });
        await confirmCancel.waitFor({ state: "visible" });
        assert.equal(await confirmCancel.evaluate((el) => document.activeElement === el), true, "Cancel must receive initial focus in Remove confirmation");
        await pastCard.getByRole("button", { name: /^Remove /, exact: false }).click();
        await page.waitForFunction(() => !document.querySelector('#dashboard-agents .agent-card[data-agent-handle="ag_k7v2aaae"]'));

        // Test per-terminal agent history on Sessions tab -> clicking agent link jumps to #section=agents&agent=...
        await page.locator('.dashboard-navigation button[aria-controls="dashboard-sessions"]').click();
        const s1Card = page.locator("#dashboard-sessions .session-card").first();
        await s1Card.locator(".session-disclosure").click();
        const termHistoryLink = s1Card.locator('.session-agents a[href*="ag_k7v2aaad"]');
        await termHistoryLink.waitFor({ state: "visible" });
        await termHistoryLink.click();
        await page.locator('#dashboard-agents .agent-card[data-agent-handle="ag_k7v2aaad"] .agent-card__details:not([hidden])').waitFor({ state: "visible" });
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
    await runStandaloneInsertScopeRaceGate(browser);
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
