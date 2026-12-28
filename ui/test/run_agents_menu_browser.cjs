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

function getControlJSON(rawURL) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(rawURL);
    const mod = parsed.protocol === "https:" ? https : http;
    const req = mod.request(parsed, {
      method: "GET",
      rejectUnauthorized: false,
    }, (res) => {
      let data = "";
      res.on("data", (chunk) => { data += chunk; });
      res.on("end", () => {
        if (res.statusCode && res.statusCode >= 400) {
          reject(new Error(`GET ${rawURL} failed (${res.statusCode}): ${data}`));
          return;
        }
        try {
          resolve(data ? JSON.parse(data) : {});
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on("error", reject);
    req.end();
  });
}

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

    let backendWorkspaceId = "";
    await page.route("**/api/workspaces", async (route) => {
      const resp = await route.fetch();
      const body = await resp.json();
      const be = (body.items || []).find((w) => w.name === "Backend");
      if (be?.workspace_id) backendWorkspaceId = be.workspace_id;
      await route.fulfill({ response: resp, body: JSON.stringify(body) });
    });
    await page.route("**/api/agent-sessions**", async (route) => {
      const u = new URL(route.request().url());
      if (u.pathname.endsWith("/ref") && route.request().method() === "POST") {
        const handle = decodeURIComponent(u.pathname.slice("/api/agent-sessions/".length, -4));
        const stagedPath = `/var/lib/persea-terminal-staging/local/file-${"a".repeat(32)}.json`;
        const text = `[tmux=s1 agent=antigravity name="API Lead" sid=11111111-2222-3333-4444-555555555555 handle=${handle} metadata_json=${stagedPath}]`;
        await route.fulfill({
          status: 201,
          contentType: "application/json",
          body: JSON.stringify({ handle, destination_realm: "local", file_staged: true, path: stagedPath, text, descriptor: { schema: "persea.agent-session/v1", handle } }),
        });
        return;
      }
      if (u.pathname === "/api/agent-sessions") {
        const items = backendWorkspaceId
          ? [
            ...pastAgents,
            {
              handle: "ag_k7v2aaah",
              realm: "local",
              provider: { kind: "codex", label: "Codex", monogram: "CX" },
              agent_id: "55555555-6666-7777-8888-999999999999",
              alias: "Backend Ended Worker",
              status: "past",
              first_seen_at: nowSec - 5400,
              last_active_at: nowSec - 900,
              ended_at: nowSec - 900,
              revision: "1",
              terminals: [{ realm: "local", server: "private", name: "s1", visits: 1, first_seen_at: nowSec - 5400, last_seen_at: nowSec - 900, alive: true }],
              workspaces: [{ id: backendWorkspaceId, name: "Backend", visits: 1 }],
              current_workspaces: [],
              last_workspace: { id: backendWorkspaceId, name: "Backend" },
              visit_count: 1,
              commands: { describe: "persea-terminal agent describe ag_k7v2aaah --json" },
            },
          ]
          : pastAgents;
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            items,
            counts: {
              live: injectAgents ? 4 : 0,
              past: items.length,
              subagents: 1,
              ...(backendWorkspaceId ? { past_by_workspace: { [backendWorkspaceId]: 1, __none__: pastAgents.length } } : {}),
            },
          }),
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
    assert.deepEqual(headerCheck.order, ["shell", "notes", "files", "agents", "next-attention", "persea-usage-pill", "ws-workspace-dashboard"], `wrong header tool order: ${JSON.stringify(headerCheck.order)}`);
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
    assert.equal(menuAudit.pastRowCount, 3, "Past rows must include inline Backend ended row + 2 Recently ended rows");
    const inlineEndedCheck = await menu.evaluate((el) => {
      const currentGroup = el.querySelector('.persea-agent-group[data-group-kind="current"]');
      return {
        hasDivider: Boolean(currentGroup?.querySelector(".persea-agent-group__subdivider")),
        inlinePastHandles: Array.from(currentGroup?.querySelectorAll(".persea-agent-row--past") || []).map((r) => r.dataset.agentHandle),
        trailingPastHandles: Array.from(el.querySelectorAll('.persea-agent-group--past .persea-agent-row--past')).map((r) => r.dataset.agentHandle),
      };
    });
    assert.equal(inlineEndedCheck.hasDivider, true, "Live workspace with matching last_workspace past agent must render Ended divider");
    assert.deepEqual(inlineEndedCheck.inlinePastHandles, ["ag_k7v2aaah"], `Expected ag_k7v2aaah inside Current workspace group: ${JSON.stringify(inlineEndedCheck)}`);
    assert.deepEqual(inlineEndedCheck.trailingPastHandles, ["ag_k7v2aaae", "ag_k7v2aaaf"], `Expected remaining past agents in Recently ended: ${JSON.stringify(inlineEndedCheck)}`);
    assert.equal(menuAudit.pastClosedDisabled, "true", "Past agent with closed terminal must be non-navigable");
    assert.ok(menuAudit.allLinkText && menuAudit.allLinkText.includes("All agents"), `expected All agents footer link, got ${menuAudit.allLinkText}`);

    // 3b. Spatial hover & keyboard preview highlight on workspace panes + saved workspace tabs!
    // Hovering a live agent in Backend highlights s2's pane with data-ws-agent-preview="true";
    // hovering an agent in Frontend highlights the Frontend workspace tab (never both at once);
    // Arrow keys preview immediately; touch pointerover is ignored; close & switch leave zero marks!
    const s2RowBox = await menu.locator('.persea-agent-group[data-group-kind="current"] .persea-agent-row', { hasText: "Auth Reviewer" }).boundingBox();
    assert.ok(s2RowBox, "expected bounding box for Auth Reviewer row");
    await page.mouse.move(s2RowBox.x + s2RowBox.width / 2, s2RowBox.y + s2RowBox.height / 2);
    await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="s2"]')?.dataset.wsAgentPreview === "true", undefined, { timeout: 2000 });
    const hoverPaneState = await page.evaluate(() => ({
      s1Preview: document.querySelector('.ws-cell[data-ws-session="s1"]')?.dataset.wsAgentPreview || "",
      s2Preview: document.querySelector('.ws-cell[data-ws-session="s2"]')?.dataset.wsAgentPreview || "",
      anyTabPreview: document.querySelectorAll('.ws-workspace-tab[data-ws-agent-preview="true"]').length,
      afterBorderWidth: getComputedStyle(document.querySelector('.ws-cell[data-ws-session="s2"]'), "::after").borderTopWidth,
    }));
    assert.equal(hoverPaneState.s1Preview, "", "only hovered pane should be previewed");
    assert.equal(hoverPaneState.s2Preview, "true", "hovered current-workspace agent must highlight its pane");
    assert.equal(hoverPaneState.anyTabPreview, 0, "pane and workspace tab must never both be highlighted");
    assert.equal(hoverPaneState.afterBorderWidth, "3px", "preview ring ::after must render 3px border");

    // Hovering an agent in another saved workspace (Frontend) clears pane preview and highlights the Frontend tab!
    const s3RowBox = await menu.locator('.persea-agent-group[data-group-kind="saved"] .persea-agent-row', { hasText: "Frontend Build" }).boundingBox();
    assert.ok(s3RowBox, "expected bounding box for Frontend Build row");
    await page.mouse.move(s3RowBox.x + s3RowBox.width / 2, s3RowBox.y + s3RowBox.height / 2);
    await page.waitForFunction(() => document.querySelector('.ws-workspace-tab[data-ws-workspace="Frontend"]')?.dataset.wsAgentPreview === "true", undefined, { timeout: 2000 });
    const hoverTabState = await page.evaluate(() => ({
      anyPanePreview: document.querySelectorAll('.ws-cell[data-ws-agent-preview="true"]').length,
      frontendTabPreview: document.querySelector('.ws-workspace-tab[data-ws-workspace="Frontend"]')?.dataset.wsAgentPreview || "",
    }));
    assert.equal(hoverTabState.anyPanePreview, 0, "hovering saved-workspace agent must clear current pane preview");
    assert.equal(hoverTabState.frontendTabPreview, "true", "hovering saved-workspace agent must highlight its workspace tab");

    // Hovering a past agent WITHOUT exact draft_scope (ag_k7v2aaah only carries name="s1") must NOT guess by name!
    const pastNameOnlyBox = await menu.locator('.persea-agent-row--past[data-agent-handle="ag_k7v2aaah"]').boundingBox();
    assert.ok(pastNameOnlyBox, "expected bounding box for past row");
    await page.mouse.move(pastNameOnlyBox.x + pastNameOnlyBox.width / 2, pastNameOnlyBox.y + pastNameOnlyBox.height / 2);
    await page.waitForTimeout(120);
    const pastNoScopePreview = await page.evaluate(() => document.querySelectorAll('[data-ws-agent-preview="true"]').length);
    assert.equal(pastNoScopePreview, 0, "past agent without exact draft_scope must not highlight a pane by mutable name");

    // Move mouse away from menu & verify keyboard ArrowDown previews s1 immediately and stays focused across manual Refresh (P1-6)!
    await page.mouse.move(5, 5);
    await page.waitForFunction(() => document.querySelectorAll('[data-ws-agent-preview="true"]').length === 0);
    await menu.locator(".persea-agents-menu__search").focus();
    await page.keyboard.press("ArrowDown");
    await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="s1"]')?.dataset.wsAgentPreview === "true", undefined, { timeout: 2000 });
    const rowFocusedBeforeRefresh = await page.evaluate(() => document.activeElement?.closest(".persea-agent-row")?.dataset.sessionScope || "");
    assert.ok(rowFocusedBeforeRefresh.length > 0, "ArrowDown must focus the first agent row");
    // Trigger an inventory refresh while row is focused -> DOM identity preserved, focus & preview never drop!
    await page.evaluate(() => {
      document.querySelector(".persea-agents-menu__refresh")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await page.waitForTimeout(200);
    const afterRefreshState = await page.evaluate(() => ({
      s1Preview: document.querySelector('.ws-cell[data-ws-session="s1"]')?.dataset.wsAgentPreview || "",
      stillFocused: document.activeElement?.closest(".persea-agent-row")?.dataset.sessionScope || "",
    }));
    assert.equal(afterRefreshState.s1Preview, "true", "refresh during keyboard preview must not drop preview mark");
    assert.equal(afterRefreshState.stillFocused, rowFocusedBeforeRefresh, "refresh must preserve DOM identity & focus on active row (P1-6)");

    // Synthetic touch pointerover must be ignored completely!
    await menu.locator('.persea-agent-row', { hasText: "Auth Reviewer" }).evaluate((el) => {
      el.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "touch", clientX: 200, clientY: 200 }));
    });
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => document.querySelector('.ws-cell[data-ws-session="s2"]')?.dataset.wsAgentPreview || ""), "", "touch pointerover must be ignored");

    // 4. Collapse toggle on Recently ended persists across close/reopen, AND closing clears all preview marks!
    const pastToggle = menu.locator(".persea-agent-group__toggle");
    assert.equal(await pastToggle.getAttribute("aria-expanded"), "true");
    await pastToggle.click();
    assert.equal(await pastToggle.getAttribute("aria-expanded"), "false");
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => document.querySelectorAll('[data-ws-agent-preview="true"]').length), 0, "closing Agents menu must leave zero preview marks");
    await page.locator(".ws-workspace-agents").click();
    await menu.waitFor({ state: "visible" });
    assert.equal(await pastToggle.getAttribute("aria-expanded"), "false", "Recently ended collapsed state must persist");

    // 5. Search matches past agents and temporarily auto-expands without mutating saved state.
    const search = menu.locator(".persea-agents-menu__search");
    await search.fill("Migration");
    assert.equal(await menu.locator(".persea-agent-row--past").count(), 1, "Search must find matching past agent");
    assert.equal(await menu.locator(".persea-agents-menu__history-link").isVisible(), true, "Search must surface 'Search all history' link");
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
    assert.ok(insertedVal.startsWith("[tmux=s1 agent=antigravity ") && insertedVal.endsWith("]"), `Expected bracketed ref starting with tmux=s1 agent=antigravity, got: ${insertedVal}`);
    assert.ok(insertedVal.includes("handle=ag_k7v2aaab metadata_json=/var/lib/persea-terminal-staging/local/file-"), `Expected handle before metadata_json ref path, got: ${insertedVal}`);
    assert.ok(!insertedVal.includes("realm=local") && !insertedVal.includes("describe="), `Expected compact ref without redundant realm=local or describe=: ${insertedVal}`);
    assert.ok(!insertedVal.includes("\n") && !insertedVal.includes("\r"), `Composer ref must be strictly 1 line: ${JSON.stringify(insertedVal)}`);
    assert.ok(!insertedVal.includes("persea:v1:"), `Composer ref must NEVER contain base64 persea:v1 blobs: ${insertedVal}`);

    // 6z. Inline cursor-position insertion: insert at caret in the middle of an existing draft
    //     without newlines, place caret immediately after the ref, handle consecutive inserts,
    //     and never erase selected text (inserts at selectionEnd).
    {
      const composerTa = page.locator('.ws-cell[data-ws-designated="true"] .attachment-page__composer-textarea');
      await composerTa.fill("check please");
      await composerTa.evaluate((el) => { el.focus(); el.setSelectionRange(6, 6); });
      await page.locator(".ws-workspace-agents").click();
      await menu.waitFor({ state: "visible" });
      await menu.locator(".persea-agent-row", { hasText: "API Lead" }).locator('button[data-ref-action="insert"]').click();
      await menu.waitFor({ state: "hidden" });
      await page.waitForFunction(() => (document.querySelector('.ws-cell[data-ws-designated="true"] .attachment-page__composer-textarea')?.value || "").includes("ag_k7v2aaab"));
      const midState = await composerTa.evaluate((el) => ({
        value: el.value,
        start: el.selectionStart,
        end: el.selectionEnd,
      }));
      assert.ok(midState.value.startsWith("check [tmux=s1 agent=antigravity ") && midState.value.endsWith("] please"), `Inline insert must land at caret with single-space boundaries: ${JSON.stringify(midState.value)}`);
      assert.ok(!midState.value.includes("\n") && !midState.value.includes("\r"), `Inline insert must not add newlines: ${JSON.stringify(midState.value)}`);
      assert.equal(midState.start, midState.end, "Caret must be collapsed after inline insert");
      assert.equal(midState.value.slice(midState.end), " please", `Caret must sit immediately after inserted ref before trailing space: ${JSON.stringify(midState)}`);

      // Consecutive insert at the updated caret separates the two refs by one space.
      await page.locator(".ws-workspace-agents").click();
      await menu.waitFor({ state: "visible" });
      await menu.locator(".persea-agent-row", { hasText: "Auth Reviewer" }).locator('button[data-ref-action="insert"]').click();
      await menu.waitFor({ state: "hidden" });
      await page.waitForFunction(() => (document.querySelector('.ws-cell[data-ws-designated="true"] .attachment-page__composer-textarea')?.value || "").includes("ag_k7v2aaac"));
      const twoState = await composerTa.evaluate((el) => ({ value: el.value, end: el.selectionEnd }));
      assert.ok(twoState.value.includes("ag_k7v2aaab") && twoState.value.includes("ag_k7v2aaac") && twoState.value.endsWith(" please"), `Consecutive inline insert must keep both refs and trailing text: ${JSON.stringify(twoState.value)}`);
      assert.ok(!twoState.value.includes("  "), `Consecutive inline insert must not double-space: ${JSON.stringify(twoState.value)}`);
      assert.equal(twoState.value.slice(twoState.end), " please", `Caret after consecutive insert must stay before trailing space: ${JSON.stringify(twoState)}`);

      // Non-destructive insert with selected text: selecting "please" must NOT erase it.
      await composerTa.fill("keep selected");
      await composerTa.evaluate((el) => { el.focus(); el.setSelectionRange(5, 13); });
      await page.locator(".ws-workspace-agents").click();
      await menu.waitFor({ state: "visible" });
      await menu.locator(".persea-agent-row", { hasText: "API Lead" }).locator('button[data-ref-action="insert"]').click();
      await menu.waitFor({ state: "hidden" });
      await page.waitForFunction(() => (document.querySelector('.ws-cell[data-ws-designated="true"] .attachment-page__composer-textarea')?.value || "").includes("ag_k7v2aaab"));
      const selVal = await composerTa.inputValue();
      assert.ok(selVal.startsWith("keep selected [tmux=s1 agent=antigravity ") && selVal.endsWith("]"), `Inline insert with active selection must insert at selectionEnd without deleting selection: ${JSON.stringify(selVal)}`);
      await composerTa.fill("");
    }

    // 6y. Finding #4 regression: Clearing a composer draft (and restoring a cleared
    //     draft) MUST NOT block subsequent agent reference insertions or falsely
    //     report "Target pane changed".
    {
      const cell = page.locator('.ws-cell[data-ws-designated="true"]');
      const composerTa = cell.locator(".attachment-page__composer-textarea");
      const clearBtn = cell.locator(".attachment-page__composer-clear");
      const restoreBtn = cell.locator(".attachment-page__composer-restore");
      await composerTa.fill("old prompt to clear");
      await clearBtn.waitFor({ state: "visible" });
      await clearBtn.click();
      await restoreBtn.waitFor({ state: "visible" });
      await composerTa.fill("fresh prompt");
      await page.locator(".ws-workspace-agents").click();
      await menu.waitFor({ state: "visible" });
      await menu.locator(".persea-agent-row", { hasText: "API Lead" }).locator('button[data-ref-action="insert"]').click();
      await menu.waitFor({ state: "hidden" });
      await page.waitForFunction(() => {
        const val = document.querySelector('.ws-cell[data-ws-designated="true"] .attachment-page__composer-textarea')?.value || "";
        return val.startsWith("fresh prompt ") && val.includes("ag_k7v2aaab");
      }, undefined, { timeout: 5000 });

      // Explicit Restore consumes recovery state so subsequent reference insertion succeeds!
      await clearBtn.click();
      await restoreBtn.waitFor({ state: "visible" });
      await restoreBtn.click();
      await page.waitForFunction(() => (document.querySelector('.ws-cell[data-ws-designated="true"] .attachment-page__composer-textarea')?.value || "").startsWith("fresh prompt "));
      await page.locator(".ws-workspace-agents").click();
      await menu.waitFor({ state: "visible" });
      await menu.locator(".persea-agent-row", { hasText: "Auth Reviewer" }).locator('button[data-ref-action="insert"]').click();
      await menu.waitFor({ state: "hidden" });
      await page.waitForFunction(() => (document.querySelector('.ws-cell[data-ws-designated="true"] .attachment-page__composer-textarea')?.value || "").includes("ag_k7v2aaac"), undefined, { timeout: 5000 });
      await clearBtn.click();
    }

    // 6x. Finding #2 regression: ArrowDown + Tab to another agent's Edit button + Enter
    //     MUST activate Edit (native button activation), NOT switch to that agent's terminal!
    {
      const designatedBefore = await page.evaluate(() => document.querySelector('.ws-cell[data-ws-designated="true"]')?.dataset.wsSession || "");
      await page.locator(".ws-workspace-agents").click();
      await menu.waitFor({ state: "visible" });
      await page.keyboard.press("ArrowDown"); // row 1 (API Lead / s1)
      const authEditBtn = menu.locator(".persea-agent-row", { hasText: "Auth Reviewer" }).locator('button[data-ref-action="edit"]');
      await authEditBtn.focus();
      await page.keyboard.press("Enter");
      const inlineFormForAuth = menu.locator("form.persea-agent-edit");
      await inlineFormForAuth.waitFor({ state: "visible", timeout: 4000 });
      assert.equal(await menu.isVisible(), true, "Enter on focused Edit button must keep Agents menu open and show editor");
      const designatedAfter = await page.evaluate(() => document.querySelector('.ws-cell[data-ws-designated="true"]')?.dataset.wsSession || "");
      assert.equal(designatedAfter, designatedBefore, "Enter on focused Edit button must NEVER switch active terminal pane");
      await page.keyboard.press("Escape"); // close inline editor
      await inlineFormForAuth.waitFor({ state: "hidden" });
      await page.keyboard.press("Escape"); // close Agents menu
      await menu.waitFor({ state: "hidden" });
    }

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

    // 7. Clicking "All agents & history" opens the Dashboard overlay directly on #dashboard-agents,
    //    and clicking "Fork…" on a Claude Code agent stages the fork command into Quick Shell Composer!
    await page.locator(".ws-workspace-agents").click();
    await menu.waitFor({ state: "visible" });
    await menu.locator(".persea-agents-menu__all-link").click();
    await menu.waitFor({ state: "hidden" });
    await page.locator(".ws-dashboard-overlay #dashboard-agents:not([hidden])").waitFor({ state: "visible" });
    const authCard = page.locator('.ws-dashboard-overlay #dashboard-agents .agent-card[data-agent-handle="ag_k7v2aaac"]');
    await authCard.locator(".agent-card__disclosure").click();
    const forkBtn = authCard.locator("button.agent-card__fork-btn");
    await forkBtn.waitFor({ state: "visible" });
    await forkBtn.click();
    await page.waitForFunction(() => document.querySelector(".ws-dashboard-overlay")?.dataset.open === "false");
    await page.waitForFunction(() => (document.querySelector(".persea-quick-shell .attachment-page__composer-textarea")?.value || "").includes("--resume 22222222-3333-4444-5555-666666666666 --fork-session"), undefined, { timeout: 10000 });
    // P1-1 verification: wait for Quick Shell live xterm connection to settle and verify xterm did NOT steal focus from Composer!
    await page.waitForFunction(() => document.querySelector(".persea-quick-shell .xterm-rows") !== null, undefined, { timeout: 10000 });
    await page.waitForTimeout(300);
    const composerKeptFocus = await page.evaluate(() => document.activeElement?.classList.contains("attachment-page__composer-textarea") === true);
    assert.equal(composerKeptFocus, true, "Quick Shell MODE(CONTROL) must NOT steal focus from staged fork Composer (P1-1)");
    const stagedForkCmd = await page.locator(".persea-quick-shell .attachment-page__composer-textarea").inputValue();
    assert.equal(stagedForkCmd, "cd -- '/workspace/team/backend-api' && claude --resume 22222222-3333-4444-5555-666666666666 --fork-session");
    // Minimize Quick Shell before continuing workspace checks.
    await page.locator(".persea-quick-shell__btn--minimize").click();
    await page.waitForFunction(() => document.querySelector(".persea-quick-shell")?.dataset.open !== "true");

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

    // Hovering a sleeping pane agent in Agents ▾ must highlight the sleeping pane cleanly!
    const sleepingAuthBox = await menu.locator('.persea-agent-group[data-group-kind="current"] .persea-agent-row[data-agent-handle="ag_k7v2aaac"]').boundingBox();
    assert.ok(sleepingAuthBox, "expected sleeping Auth Reviewer row box");
    await page.mouse.move(sleepingAuthBox.x + sleepingAuthBox.width / 2, sleepingAuthBox.y + sleepingAuthBox.height / 2);
    await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="s2"]')?.dataset.wsAgentPreview === "true", undefined, { timeout: 2000 });
    assert.equal(await page.evaluate(() => document.querySelector('.ws-cell[data-ws-session="s2"]')?.dataset.wsState), "sleeping", "hover preview must never wake a sleeping pane");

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

    // 8. Wave 2 checks: pane-header badges (live + sleeping), workspace-tab amber agent attention pill
    //    (decoupled from red connection attention), (1) document title prefix, "Done" finished badge
    //    on unviewed working -> idle transition, and Next waiting agent jump button!
    const wave2WorkspaceSignals = await page.evaluate(() => {
      const s1Badge = document.querySelector('.ws-cell[data-ws-session="s1"] .persea-unified-tag__agent');
      const s2SleepBadge = document.querySelector('.ws-cell[data-ws-session="s2"] .ws-cell__agent');
      const frontendTab = document.querySelector('.ws-workspace-tab[data-ws-workspace="Frontend"]');
      const nextBtn = document.querySelector(".ws-workspace-next-attn");
      return {
        s1Mono: s1Badge?.textContent || "",
        s1Tone: s1Badge?.dataset.agentTone || "",
        s1Visible: Boolean(s1Badge && !s1Badge.hidden),
        s1TagAria: document.querySelector('.ws-cell[data-ws-session="s1"] .persea-unified-tag')?.getAttribute("aria-label") || "",
        s2SleepMono: s2SleepBadge?.textContent || "",
        s2SleepVisible: Boolean(s2SleepBadge && !s2SleepBadge.hidden),
        frontendAgentAttn: frontendTab?.dataset.wsAgentAttention || "",
        frontendConnAttn: frontendTab?.dataset.wsAttention || "",
        frontendAttnCount: frontendTab?.querySelector(".ws-workspace-tab__agent-attn")?.textContent || "",
        nextBtnHidden: nextBtn ? nextBtn.hidden : true,
        nextBtnText: nextBtn?.textContent || "",
        title: document.title,
      };
    });
    assert.equal(wave2WorkspaceSignals.s1Mono, "AG", `Live s1 pane must show AG badge: ${JSON.stringify(wave2WorkspaceSignals)}`);
    assert.equal(wave2WorkspaceSignals.s1Tone, "working", `Live s1 pane badge must show working tone: ${JSON.stringify(wave2WorkspaceSignals)}`);
    assert.equal(wave2WorkspaceSignals.s1Visible, true, "Live s1 pane badge must be visible");
    assert.ok(wave2WorkspaceSignals.s1TagAria.includes("Antigravity Working"), `Live s1 pane tag aria-label must announce agent state: ${wave2WorkspaceSignals.s1TagAria}`);
    assert.equal(wave2WorkspaceSignals.s2SleepMono, "CC", `Sleeping s2 pane must show CC badge: ${JSON.stringify(wave2WorkspaceSignals)}`);
    assert.equal(wave2WorkspaceSignals.s2SleepVisible, true, "Sleeping s2 pane badge must be visible");
    assert.equal(wave2WorkspaceSignals.frontendAgentAttn, "true", `Frontend tab must show amber agent-attention pill: ${JSON.stringify(wave2WorkspaceSignals)}`);
    assert.equal(wave2WorkspaceSignals.frontendConnAttn, "", `Frontend tab connection attention must stay decoupled: ${JSON.stringify(wave2WorkspaceSignals)}`);
    assert.equal(wave2WorkspaceSignals.frontendAttnCount, "1", `Frontend tab agent-attention count must be 1: ${JSON.stringify(wave2WorkspaceSignals)}`);
    assert.equal(wave2WorkspaceSignals.nextBtnHidden, false, `Header Next waiting button must be visible: ${JSON.stringify(wave2WorkspaceSignals)}`);
    assert.equal(wave2WorkspaceSignals.nextBtnText, "1 waiting", `Header waiting button label for 1 waiting: ${JSON.stringify(wave2WorkspaceSignals)}`);
    assert.ok(wave2WorkspaceSignals.title.startsWith("(1) Backend"), `Document title must carry (1) waiting count: ${wave2WorkspaceSignals.title}`);

    // Clicking the compact header "1 waiting" button jumps straight across workspaces to waiting Frontend Build (s3)!
    await page.locator(".ws-workspace-next-attn").click();
    await page.waitForFunction(() => document.querySelector('.ws-workspace-tab[data-ws-current="true"]')?.textContent?.includes("Frontend"));
    await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-designated="true"]')?.dataset.wsSession === "s3");
    // Once focused on the ONLY waiting agent (s3), the header jump button hides cleanly (P2-5)!
    await page.waitForFunction(() => document.querySelector(".ws-workspace-next-attn")?.hidden === true);

    // P1 regression: simulate a hidden tab with opted-in browser notifications granted.
    // While hidden, s1 transitions from working -> attention; the 30s background poll must run,
    // update document.title to (2), AND dispatch a tagged Notification!
    await page.evaluate(() => {
      window.__testNotifs = [];
      class FakeNotif {
        static permission = "granted";
        constructor(title, opts) { window.__testNotifs.push({ title, tag: opts?.tag, body: opts?.body }); }
        close() {}
      }
      window.Notification = FakeNotif;
      const raw = JSON.parse(localStorage.getItem("persea-terminal.agent-prefs.v1") || "{}");
      raw.enabled = true;
      raw.browserNotifications = true;
      localStorage.setItem("persea-terminal.agent-prefs.v1", JSON.stringify(raw));
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      document.hasFocus = () => false;
    });
    agentsByName.s1 = { ...agentsByName.s1, state: "attention", reported_at: Math.floor(Date.now() / 1000) };
    // Wait for the hidden presentation poll (max ~31s) or trigger fast verification if already polled.
    await page.waitForFunction(() => Array.isArray(window.__testNotifs) && window.__testNotifs.length >= 1, undefined, { timeout: 36000 });
    const hiddenNotifResult = await page.evaluate(() => ({
      notifs: window.__testNotifs,
      title: document.title,
    }));
    assert.ok(hiddenNotifResult.notifs.some((n) => n.tag === "persea-agent:ag_k7v2aaab"), `Hidden tab must dispatch notification for newly waiting agent: ${JSON.stringify(hiddenNotifResult)}`);
    assert.ok(hiddenNotifResult.title.startsWith("(2) Frontend"), `Hidden tab must update document.title count: ${hiddenNotifResult.title}`);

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
    let s1AgentState = "working";
    let s1AgentAlias = "Session One";
    let s1AgentRev = 1;
    await page.route("**/api/inventory", async (route) => {
      const resp = await route.fetch();
      const body = await resp.json();
      for (const realm of body.realms || []) {
        for (const srv of realm.servers || []) {
          for (const sess of srv.sessions || []) {
            if (sess.name === "s1") {
              sess.agent = { kind: "claude", id: "conv-s1", handle: "ag_k7v2aaab", alias: s1AgentAlias, first_seen_at: nowSec - 600, last_active_at: nowSec - 5, revision: s1AgentRev, state: s1AgentState, presence: "reported", reported_at: nowSec - 5 };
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
        const text = `[tmux=s1 agent=claude name="Session One" sid=conv-s1 handle=${handle} metadata_json=${stagedPath}]`;
        await route.fulfill({
          status: 201,
          contentType: "application/json",
          body: JSON.stringify({ handle, destination_realm: "local", file_staged: true, path: stagedPath, text, descriptor: { schema: "persea.agent-session/v1", handle } }),
        });
        return;
      }
      if (route.request().method() === "PATCH") {
        const handle = decodeURIComponent(u.pathname.slice("/api/agent-sessions/".length));
        const body = route.request().postDataJSON() || {};
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            handle,
            realm: "local",
            provider: { kind: "claude", label: "Claude Code", monogram: "CC" },
            agent_id: "conv-s1",
            alias: body.alias || "Session One",
            description: body.description || "",
            status: "live",
            first_seen_at: nowSec - 600,
            last_active_at: nowSec - 5,
            revision: "2",
            terminals: [{ realm: "local", server: "private", name: "s1", visits: 1, first_seen_at: nowSec - 600, last_active_at: nowSec - 5, alive: true }],
            workspaces: [],
            current_workspaces: [],
            visit_count: 1,
            commands: { describe: `persea-terminal agent describe ${handle} --json` },
          }),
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
    await switcher.locator('.persea-session-switcher__row[aria-label="Switch to s2 · Session Two"]').waitFor({ state: "visible" });
    await switcher.locator('.persea-session-switcher__row[aria-label="Switch to s2 · Session Two"]').click();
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

    // Standalone inline cursor insertion from SessionSwitcher Agents tab inside delimiters "compare ()".
    {
      const ta = page.locator(".attachment-page__composer-textarea");
      await ta.fill("compare ()");
      await ta.evaluate((el) => { el.focus(); el.setSelectionRange(9, 9); });
      await page.locator(".persea-unified-tag").click();
      await switcher.waitFor({ state: "visible" });
      await switcher.getByRole("tab", { name: /^Agents/ }).click();
      await switcher.locator(".persea-agent-row", { hasText: "Session One" }).locator('button[data-ref-action="insert"]').click();
      await switcher.waitFor({ state: "hidden" });
      await page.waitForFunction(() => (document.querySelector(".attachment-page__composer-textarea")?.value || "").includes("compare ([tmux=s1 "));
      const inlineParens = await ta.inputValue();
      assert.ok(inlineParens.startsWith("compare ([tmux=s1 agent=claude ") && inlineParens.endsWith("])"), `Switcher Agents tab inline insert must respect delimiter boundaries with no extra spaces/newlines: ${JSON.stringify(inlineParens)}`);
      assert.ok(!inlineParens.includes("\n"), `Switcher inline insert must stay on one line: ${JSON.stringify(inlineParens)}`);
    }

    // Wave 2 mobile/standalone switcher parity: alias-first Sessions row + inline Edit inside SessionSwitcherView Agents tab!
    await page.locator(".persea-unified-tag").click();
    await switcher.waitFor({ state: "visible" });
    const s1RowAlias = await switcher.locator('.persea-session-switcher__row[aria-label="Switch to s1 · Session One"] .persea-session-switcher__alias').textContent();
    const s1RowTmux = await switcher.locator('.persea-session-switcher__row[aria-label="Switch to s1 · Session One"] .persea-session-switcher__session-name').textContent();
    assert.equal(s1RowAlias, "Session One", `Switcher Sessions tab must lead with agent alias: got ${JSON.stringify(s1RowAlias)}`);
    assert.equal(s1RowTmux, "s1", `Switcher Sessions tab must keep tmux name secondary: got ${JSON.stringify(s1RowTmux)}`);
    await switcher.getByRole("tab", { name: /^Agents/ }).click();
    const editBtn = switcher.locator('.persea-agent-row', { hasText: "Session One" }).locator('button[data-ref-action="edit"]');
    await editBtn.waitFor({ state: "visible" });
    await editBtn.click();
    const inlineForm = switcher.locator("form.persea-agent-edit");
    await inlineForm.waitFor({ state: "visible" });
    await inlineForm.locator('input[name="alias"]').fill("Renamed In Switcher");
    await inlineForm.locator('button[type="submit"]').click();
    await inlineForm.waitFor({ state: "hidden" });
    await page.waitForFunction(() => (document.querySelector(".persea-session-switcher")?.textContent || "").includes("Renamed In Switcher"));

    // P2-1 + P2-3 regressions: remote rename (rev 3) + s1 entering attention -> Refresh must show remote alias AND unclipped "Next waiting" inline with Refresh!
    s1AgentAlias = "Remote Renamed";
    s1AgentRev = 3;
    s1AgentState = "attention";
    await switcher.locator(".persea-session-switcher__refresh").click();
    await page.waitForFunction(() => (document.querySelector(".persea-session-switcher")?.textContent || "").includes("Remote Renamed"));
    const switcherControlsAudit = await page.evaluate(() => {
      const nextBtn = document.querySelector(".persea-session-switcher:not([hidden]) .persea-agents-menu__next-attn");
      const refreshBtn = document.querySelector(".persea-session-switcher:not([hidden]) .persea-session-switcher__refresh");
      const nr = nextBtn?.getBoundingClientRect();
      const rr = refreshBtn?.getBoundingClientRect();
      return {
        nextHidden: nextBtn ? nextBtn.hidden : true,
        nextW: nr ? Math.round(nr.width) : 0,
        nextScrollW: nextBtn ? nextBtn.scrollWidth : 0,
        sameRow: Boolean(nr && rr && Math.abs(nr.top - rr.top) <= 4),
      };
    });
    assert.equal(switcherControlsAudit.nextHidden, false, `Switcher Next waiting button must appear: ${JSON.stringify(switcherControlsAudit)}`);
    assert.ok(switcherControlsAudit.nextW >= switcherControlsAudit.nextScrollW - 2 && switcherControlsAudit.nextW >= 50, `Switcher Next waiting must not clip: ${JSON.stringify(switcherControlsAudit)}`);
    assert.equal(switcherControlsAudit.sameRow, true, `Switcher Refresh must stay on same row as Next waiting: ${JSON.stringify(switcherControlsAudit)}`);
    await page.keyboard.press("Escape");

    // P2-2 regression: at narrow viewport (<=420px, e.g. 390px desktop & 320px phone), standalone tag hides badge + narrow toolbar hides next-attn so session name stays readable!
    await page.setViewportSize({ width: 390, height: 844 });
    const narrowTagAudit = await page.evaluate(() => {
      const nameEl = document.querySelector(".persea-unified-tag__name");
      const badgeEl = document.querySelector(".persea-unified-tag__agent");
      const nextBtn = document.querySelector(".persea-unified-next-attn");
      const nameRect = nameEl?.getBoundingClientRect();
      return {
        nameWidth: nameRect ? Math.round(nameRect.width) : 0,
        badgeDisplay: badgeEl ? getComputedStyle(badgeEl).display : "",
        nextBtnDisplay: nextBtn ? getComputedStyle(nextBtn).display : "",
      };
    });
    assert.equal(narrowTagAudit.badgeDisplay, "none", `narrow standalone tag must hide badge: ${JSON.stringify(narrowTagAudit)}`);
    assert.equal(narrowTagAudit.nextBtnDisplay, "none", `narrow standalone toolbar must hide next-attn button: ${JSON.stringify(narrowTagAudit)}`);
    assert.ok(narrowTagAudit.nameWidth >= 12, `narrow standalone session name must remain readable: ${JSON.stringify(narrowTagAudit)}`);

    // Also verify real 320px coarse-pointer phone viewport directly!
    const phoneCtx = await browser.newContext({ viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true, ignoreHTTPSErrors: true });
    try {
      const phonePage = await phoneCtx.newPage();
      await phonePage.route("**/api/inventory", async (route) => {
        try {
          const resp = await route.fetch();
          const body = await resp.json();
          for (const realm of body.realms || []) {
            for (const srv of realm.servers || []) {
              for (const sess of srv.sessions || []) {
                if (sess.name === "s1") {
                  sess.agent = { kind: "claude", id: "conv-s1", handle: "ag_k7v2aaab", alias: "Session One", first_seen_at: nowSec - 600, last_active_at: nowSec - 5, revision: 1, state: "attention", presence: "reported", reported_at: nowSec - 5 };
                }
              }
            }
          }
          await route.fulfill({ response: resp, body: JSON.stringify(body) });
        } catch {
          // Context may close while a background inventory poll is in flight.
        }
      });
      await phonePage.goto(fixture.origin);
      await phonePage.locator("#dashboard-sessions .session-card").first().waitFor();
      await phonePage.getByRole("link", { name: "Open s1" }).click();
      await phonePage.waitForFunction(() => window.location.pathname === "/terminal");
      await phonePage.locator(".xterm-rows").first().waitFor();
      const phone320Audit = await phonePage.evaluate(() => {
        const nameEl = document.querySelector(".persea-unified-tag__name");
        const badgeEl = document.querySelector(".persea-unified-tag__agent");
        const nextBtn = document.querySelector(".persea-unified-next-attn");
        const nameRect = nameEl?.getBoundingClientRect();
        return {
          nameWidth: nameRect ? Math.round(nameRect.width) : 0,
          badgeDisplay: badgeEl ? getComputedStyle(badgeEl).display : "",
          nextBtnDisplay: nextBtn ? getComputedStyle(nextBtn).display : "",
        };
      });
      assert.equal(phone320Audit.badgeDisplay, "none", `320px phone tag must hide badge: ${JSON.stringify(phone320Audit)}`);
      assert.equal(phone320Audit.nextBtnDisplay, "none", `320px phone toolbar must hide next-attn: ${JSON.stringify(phone320Audit)}`);
      assert.ok(phone320Audit.nameWidth >= 12, `320px phone session name must remain readable: ${JSON.stringify(phone320Audit)}`);
    } finally {
      await phoneCtx.close();
    }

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
  const s1DraftScope = JSON.stringify(["local", "default", "socket_name", "default", "agents-menu-boot", "$1", 1000, 4242, 1000, 1790000001]);
  let agentRecords = [
    {
      handle: "ag_k7v2aaab", realm: "local", provider: { kind: "claude", label: "Claude Code", monogram: "CC" },
      agent_id: "11111111-2222-3333-4444-555555555555", alias: "API Lead", description: "Owns REST and registry APIs",
      launch_cwd: "/workspace/team/backend-api",
      status: "live", first_seen_at: nowSec - 3600, last_active_at: nowSec - 10, revision: "1",
      live: { state: "working", presence: "reported", draft_scope: s1DraftScope, server: "default", terminal: "s1", visit: 2 },
      lineage: { child_handles: ["ag_k7v2aaac"], root_handle: "ag_k7v2aaab" },
      terminals: [{ realm: "local", server: "default", name: "s1", alias: "API Shell", draft_scope: s1DraftScope, visits: 2, first_seen_at: nowSec - 3600, last_seen_at: nowSec - 10, alive: true }],
      workspaces: [{ id: "1".repeat(32), name: "Backend", visits: 2 }],
      current_workspaces: [{ id: "1".repeat(32), name: "Backend" }],
      last_workspace: { id: "1".repeat(32), name: "Backend" },
      visit_count: 2,
      commands: { describe: "persea-terminal agent describe ag_k7v2aaab --json", read: "persea-terminal agent read ag_k7v2aaab --lines 80" },
    },
    {
      handle: "ag_k7v2aaac", realm: "local", provider: { kind: "codex", label: "Codex", monogram: "CX" },
      agent_id: "77777777-6666-5555-4444-333333333333", role: "subagent",
      launch_cwd: "/workspace/team/web-app",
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
      launch_cwd: "/workspace/team/backend-api",
      status: "past", first_seen_at: nowSec - 7200, last_active_at: nowSec - 2400, ended_at: nowSec - 2400, revision: "1",
      terminals: [{ realm: "local", server: "default", name: "s1", alias: "API Shell", draft_scope: s1DraftScope, visits: 1, first_seen_at: nowSec - 7200, last_seen_at: nowSec - 2400, alive: true }],
      workspaces: [{ id: "1".repeat(32), name: "Backend", visits: 1 }],
      current_workspaces: [],
      last_workspace: { id: "1".repeat(32), name: "Backend" },
      visit_count: 1,
      commands: { describe: "persea-terminal agent describe ag_k7v2aaad --json" },
    },
    {
      handle: "ag_k7v2aaae", realm: "local", provider: { kind: "claude", label: "Claude Code", monogram: "CC" },
      agent_id: "88888888-7777-6666-5555-444444444444", alias: "Closed Term Agent",
      launch_cwd: "/workspace/team/legacy",
      status: "past", first_seen_at: nowSec - 10800, last_active_at: nowSec - 5400, ended_at: nowSec - 5400, revision: "1",
      terminals: [{ realm: "local", server: "default", name: "gone1", visits: 1, first_seen_at: nowSec - 10800, last_seen_at: nowSec - 5400, alive: false }],
      workspaces: [],
      current_workspaces: [],
      last_workspace: { id: "9".repeat(32), name: "Legacy App", deleted: true },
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
        const termInc = url.searchParams.get("terminal_incarnation") || "";
        const lastWs = url.searchParams.get("last_workspace") || "";
        const statusParam = url.searchParams.get("status") || "all";
        const lineageOnly = url.searchParams.get("lineage") === "1";
        let items = agentRecords.filter((r) => {
          if (statusParam === "past" && r.status === "live") return false;
          if (statusParam === "live" && r.status !== "live") return false;
          if (term && !r.terminals.some((t) => `${t.realm}/${t.server}/${t.name}` === term || t.name === term)) return false;
          if (termInc && !r.terminals.some((t) => t.draft_scope === termInc)) return false;
          if (lastWs) {
            const key = r.last_workspace && !r.last_workspace.deleted ? r.last_workspace.id : "__none__";
            if (key !== lastWs) return false;
          }
          return true;
        });
        let standalone = 0;
        if (lineageOnly) {
          const linked = new Set();
          for (const r of items) {
            if (r.lineage?.parent_handle) { linked.add(r.handle); linked.add(r.lineage.parent_handle); }
          }
          standalone = items.filter((r) => !linked.has(r.handle)).length;
          items = items.filter((r) => linked.has(r.handle));
        }
        const pastByWs = {};
        for (const r of agentRecords) {
          if (r.status === "live") continue;
          const key = r.last_workspace && !r.last_workspace.deleted ? r.last_workspace.id : "__none__";
          pastByWs[key] = (pastByWs[key] || 0) + 1;
        }
        json(res, 200, {
          items,
          counts: {
            live: agentRecords.filter((r) => r.status === "live").length,
            past: agentRecords.filter((r) => r.status !== "live").length,
            subagents: 1,
            past_by_workspace: pastByWs,
            ...(lineageOnly ? { standalone } : {}),
          },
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
          json(res, 201, { handle, destination_realm: "local", file_staged: true, path: stagedPath, text: `[tmux=${rec.terminals?.[0]?.name || "s1"} agent=${rec.provider.kind} handle=${handle} metadata_json=${stagedPath}]`, descriptor: { schema: "persea.agent-session/v1", ...rec } });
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

      // Attention dot on top-level Agents tab (because ag_k7v2aaac is in attention state) + (1) document title prefix + alias-first Sessions card!
      const agentsTab = page.locator('.dashboard-navigation button[aria-controls="dashboard-agents"]');
      assert.equal(await agentsTab.getAttribute("data-attention"), "true", `Agents tab should display attention dot at ${vp.width}px`);
      const dashWave2 = await page.evaluate(() => ({
        title: document.title,
        firstSessionName: document.querySelector("#dashboard-sessions .session-card .session-name")?.textContent || "",
        firstSessionTmux: document.querySelector("#dashboard-sessions .session-card .session-tmux-name")?.textContent || "",
      }));
      assert.ok(dashWave2.title.startsWith("(1) "), `Dashboard title must carry (1) waiting count at ${vp.width}px: ${dashWave2.title}`);
      const expectedLeadingAlias = vp.width === 1440 ? "API Lead" : "Registry Lead";
      assert.equal(dashWave2.firstSessionName, expectedLeadingAlias, `Sessions card must lead with agent alias at ${vp.width}px: ${JSON.stringify(dashWave2)}`);
      assert.ok(dashWave2.firstSessionTmux.includes("API Shell") && dashWave2.firstSessionTmux.includes("s1"), `Sessions card must keep terminal alias & tmux name visible at ${vp.width}px: ${JSON.stringify(dashWave2)}`);

      await agentsTab.click();
      await page.locator("#dashboard-agents .agent-group__name", { hasText: "Backend" }).waitFor({ state: "visible" });
      const childCard = page.locator("#dashboard-agents .agent-card", {
        has: page.locator(".agent-card__code", { hasText: "ag_k7v2aaac" }),
      });
      const childLineageLink = childCard.locator("button.agent-card__lineage-link");
      await childLineageLink.waitFor({ state: "visible" });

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
      const lineageLinkHeight = await childLineageLink.evaluate((btn) => Math.round(btn.getBoundingClientRect().height));
      assert.ok(lineageLinkHeight > 0 && lineageLinkHeight <= 28, `Inline parent link button must not inflate to 44px button chrome at ${vp.width}px (got ${lineageLinkHeight}px)`);

      // Switch to Past -> verify ended cards are grouped by last-seen workspace + deleted workspace cue ("was: Legacy App")!
      await page.locator('#dashboard-agents .dashboard-segmented button[data-status-mode="past"]').click();
      await page.waitForFunction(() => document.querySelectorAll('#dashboard-agents .agent-card[data-agent-status="past"]').length >= 1);
      const pastGroupedAudit = await page.evaluate(() => ({
        groups: Array.from(document.querySelectorAll("#dashboard-agents .agent-group__name")).map((n) => n.textContent),
        backendHandles: Array.from(document.querySelectorAll('#dashboard-agents .agent-group[data-group-kind="saved"] .agent-card')).map((c) => c.dataset.agentHandle),
        noneHandles: Array.from(document.querySelectorAll('#dashboard-agents .agent-group[data-group-kind="none"] .agent-card')).map((c) => c.dataset.agentHandle),
        wasWsTexts: Array.from(document.querySelectorAll("#dashboard-agents .agent-card__was-ws")).map((el) => el.textContent),
      }));
      assert.ok(pastGroupedAudit.groups.includes("Backend"), `Past mode must group under last-seen Backend workspace: ${JSON.stringify(pastGroupedAudit)}`);
      assert.ok(pastGroupedAudit.backendHandles.includes("ag_k7v2aaad"), `ag_k7v2aaad must appear under Backend group: ${JSON.stringify(pastGroupedAudit)}`);
      if (vp.width === 1440) {
        assert.ok(pastGroupedAudit.noneHandles.includes("ag_k7v2aaae"), `Deleted workspace past agent must land in Not in a workspace: ${JSON.stringify(pastGroupedAudit)}`);
        assert.ok(pastGroupedAudit.wasWsTexts.includes("was: Legacy App"), `Deleted workspace must show 'was: Legacy App' cue: ${JSON.stringify(pastGroupedAudit)}`);
      }
      if (vp.width >= 1000) {
        const pastAlign = await page.evaluate(() => {
          const pastCards = Array.from(document.querySelectorAll('#dashboard-agents .agent-card[data-agent-status="past"]'));
          const infoRights = pastCards.map((c) => Math.round(c.querySelector('.agent-card__disclosure')?.getBoundingClientRect().right || 0));
          return { count: pastCards.length, infoRights, aligned: pastCards.length < 2 || Math.abs(infoRights[0] - infoRights[1]) <= 2 };
        });
        assert.equal(pastAlign.aligned, true, `Past card info buttons misaligned: ${JSON.stringify(pastAlign)}`);
      }

      if (vp.width === 1440) {
        // Wave 3B All mode: Backend shows live card + collapsed inner "Past 1" drawer; expanding opens ag_k7v2aaad and keeps focus!
        await page.locator('#dashboard-agents .dashboard-segmented button[data-status-mode="all"]').click();
        const backendDrawerBtn = page.locator(`#dashboard-agents .agent-past-drawer__toggle[data-workspace-key="${"1".repeat(32)}"]`);
        await backendDrawerBtn.waitFor({ state: "visible" });
        assert.equal(await backendDrawerBtn.getAttribute("aria-expanded"), "false", "All mode workspace past drawer must start collapsed");
        assert.ok((await backendDrawerBtn.textContent() || "").includes("Past 1"), "Past drawer must show accurate count");
        await backendDrawerBtn.focus();
        await page.keyboard.press("Enter");
        assert.equal(await backendDrawerBtn.getAttribute("aria-expanded"), "true", "Expanding inner past drawer must show ended agents");
        assert.equal(await backendDrawerBtn.evaluate((el) => document.activeElement === el), true, "Expanding past drawer must preserve focus");
        await page.locator('#dashboard-agents .agent-past-drawer__body .agent-card[data-agent-handle="ag_k7v2aaad"]').waitFor({ state: "visible" });

        // Wave 3B "1 earlier" chip -> activates flat newest-first terminal timeline (no workspace wrappers) & clears cleanly!
        const earlierChip = page.locator('#dashboard-agents .agent-card[data-agent-handle="ag_k7v2aaab"] button.agent-card__chip--earlier');
        await earlierChip.waitFor({ state: "visible" });
        assert.equal(await earlierChip.textContent(), "1 earlier");
        await earlierChip.click();
        await page.locator("#dashboard-agents .agent-timeline").waitFor({ state: "visible" });
        const timelineAudit = await page.evaluate(() => ({
          groups: document.querySelectorAll("#dashboard-agents .agent-group").length,
          handles: Array.from(document.querySelectorAll("#dashboard-agents .agent-timeline .agent-card")).map((c) => c.dataset.agentHandle),
          chipVisible: !document.querySelector("#dashboard-agents .dashboard-filter-chip")?.hidden,
        }));
        assert.equal(timelineAudit.groups, 0, "Terminal incarnation timeline must render flat without workspace cards");
        assert.deepEqual(timelineAudit.handles, ["ag_k7v2aaab", "ag_k7v2aaad"], `Flat timeline must list live then earlier ended agents for that incarnation: ${JSON.stringify(timelineAudit)}`);
        assert.equal(timelineAudit.chipVisible, true, "Terminal filter chip must appear in toolbar");
        await page.locator("#dashboard-agents .dashboard-filter-chip__clear").click();
        await page.locator("#dashboard-agents .agent-group").first().waitFor({ state: "visible" });

        // Wave 3B parent fork-count chip (⑂ 1) -> jumps straight to Lineage & highlights ag_k7v2aaab!
        const forksChip = page.locator('#dashboard-agents .agent-card[data-agent-handle="ag_k7v2aaab"] button.agent-card__chip--forks');
        await forksChip.waitFor({ state: "visible" });
        await forksChip.click();
        await page.locator('#dashboard-agents ul.agent-lineage .lineage-node[data-node-key="ag_k7v2aaab"]').waitFor({ state: "visible" });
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
            highlighted: document.querySelector('#dashboard-agents .lineage-node[data-node-key="ag_k7v2aaab"]')?.dataset.highlighted || "",
            wsLabel: document.querySelector('#dashboard-agents .lineage-node[data-node-key="ag_k7v2aaab"] .persea-agent-row__workspace')?.textContent || "",
            footText: document.querySelector("#dashboard-agents .agent-lineage__foot")?.textContent || "",
            docOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
          };
        });
        assert.deepEqual(lineageAudit.nodeKeys, ["ag_k7v2aaab", "ag_k7v2aaac"], `expected parent -> fork lineage forest: ${JSON.stringify(lineageAudit)}`);
        assert.equal(lineageAudit.highlighted, "true", "Jumping via fork-count chip must highlight target node in Lineage");
        assert.equal(lineageAudit.wsLabel, "Backend", "Lineage node must show muted last workspace label");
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

        // Wave 3B full-page Fork command button: shown on Claude Code, hidden on Antigravity!
        await page.locator('#dashboard-agents .dashboard-segmented button[data-status-mode="live"]').click();
        const claudeCard = page.locator('#dashboard-agents .agent-card[data-agent-handle="ag_k7v2aaab"]');
        await claudeCard.locator(".agent-card__disclosure").click();
        await claudeCard.locator("button.agent-card__fork-btn").waitFor({ state: "visible" });
        assert.ok((await claudeCard.locator("button.agent-card__fork-btn").getAttribute("title") || "").includes("claude --resume 11111111-2222-3333-4444-555555555555 --fork-session"));
        await claudeCard.locator(".agent-card__disclosure").click();

        // Test Edit dialog: 409 conflict preserves draft, then Save succeeds (200), includes Fork of selector.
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

        // Wave 2 + Wave 3B Settings check: Browser notifications opt-in toggle + Fork command prefix sanitization!
        await page.locator('.dashboard-navigation button[aria-controls="dashboard-settings"]').click();
        await page.locator('#dashboard-settings details.dashboard-agents-settings summary').click();
        const notifyToggle = page.locator('#dashboard-settings details.dashboard-agents-settings').getByLabel("Browser notifications (waiting & finished)");
        await notifyToggle.waitFor({ state: "visible" });
        assert.equal(await notifyToggle.isChecked(), false, "Browser notifications toggle must default to unchecked (opt-in)");
        const codexPrefixInput = page.locator('#dashboard-settings input[data-fork-provider="codex"]');
        await codexPrefixInput.fill("codex; rm -rf /");
        await codexPrefixInput.dispatchEvent("change");
        assert.equal(await codexPrefixInput.getAttribute("aria-invalid"), "true", "Unsafe fork prefix must fail validation");
        await codexPrefixInput.fill("codex --profile review");
        await codexPrefixInput.dispatchEvent("change");
        assert.equal(await codexPrefixInput.getAttribute("aria-invalid"), null, "Valid fork prefix must pass validation");
      }
      await ctx.close();
    }

    // Delayed registry + delayed workspaces timing verification: waiting for
    // the Backend workspace group and child agent's visible lineage button must
    // survive late /api/agent-sessions and /api/workspaces responses without 0px flake.
    {
      const delayedCtx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, ignoreHTTPSErrors: true });
      const delayedPage = await delayedCtx.newPage();
      delayedPage.setDefaultTimeout(7000);
      await delayedPage.route("**/api/agent-sessions*", async (route) => {
        await new Promise((r) => setTimeout(r, 220));
        await route.continue();
      });
      await delayedPage.route("**/api/workspaces*", async (route) => {
        await new Promise((r) => setTimeout(r, 160));
        await route.continue();
      });
      await delayedPage.goto(server.origin);
      await delayedPage.locator("#dashboard-sessions .session-card").first().waitFor();
      await delayedPage.locator('.dashboard-navigation button[aria-controls="dashboard-agents"]').click();
      await delayedPage.locator("#dashboard-agents .agent-group__name", { hasText: "Backend" }).waitFor({ state: "visible" });
      const delayedChildCard = delayedPage.locator("#dashboard-agents .agent-card", {
        has: delayedPage.locator(".agent-card__code", { hasText: "ag_k7v2aaac" }),
      });
      const delayedLineageBtn = delayedChildCard.locator("button.agent-card__lineage-link");
      await delayedLineageBtn.waitFor({ state: "visible" });
      const delayedStats = await delayedPage.evaluate(() => ({
        groups: Array.from(document.querySelectorAll("#dashboard-agents .agent-group__name")).map((n) => n.textContent),
      }));
      assert.deepEqual(delayedStats.groups, ["Backend", "Not in a workspace"]);
      const delayedHeight = await delayedLineageBtn.evaluate((btn) => Math.round(btn.getBoundingClientRect().height));
      assert.ok(delayedHeight > 0 && delayedHeight <= 28, `Delayed registry lineage button height out of bounds: ${delayedHeight}px`);
      await delayedCtx.close();
    }
  } finally {
    await server.close();
  }
}

async function runTerminalIdentityAgentsGate(browser) {
  const useTLS = ENGINE === "webkit";
  const fixture = await startWorkspaceFixture(UI, { tls: useTLS, playwrightScreenshotStyle: true });
  const control = (body) => postControlJSON(`${fixture.origin}/__fixture/control`, body);
  const leaf = (name) => ({ kind: "leaf", session: { realm: "local", server: "private", name }, on_missing: "offer" });
  const nowSec = Math.floor(Date.now() / 1000);
  const s1Id = "0199b3f2-7c1e-7000-8000-abcdef1a9f3e";
  const s1ReplacedId = "0199b3f2-9999-7000-8000-fedcba987654";
  const s2Id = "0199b3f2-7c1e-7000-8000-000000999999";
  const pastEndedId = "7c1e0000-1111-4000-8000-abcdef223344";
  const movedAgentId = "bf2d0000-2222-4000-8000-abcdef556677";
  let s1Alias = "Fix reconnect race";
  let s1Revision = 1;
  let replaceS1WithClaude = false;
  let movedTerminalName = "s2";
  let holdS1History = false;
  let releaseS1History = null;
  let historyRequests = [];

  try {
    await control({
      reset: true,
      sessions: ["s1", "s2"],
      workspace: {
        name: "Backend",
        tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("s1"), leaf("s2")] },
      },
    });

    const installClipboardSpy = async (ctx) => {
      await ctx.addInitScript(() => {
        window.__copiedTexts = [];
        const recordText = (text) => { window.__copiedTexts.push(String(text)); };
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            writeText: async (text) => { recordText(text); },
            write: async (items) => {
              for (const item of items) {
                if (item && typeof item.getType === "function") {
                  const blob = await item.getType("text/plain");
                  recordText(await blob.text());
                }
              }
            },
          },
        });
      });
    };

    const installRoutes = async (page) => {
      const scopesByName = {};
      await page.route("**/api/inventory", async (route) => {
        try {
          const resp = await route.fetch();
          const body = await resp.json();
          for (const realm of body.realms || []) {
            for (const srv of realm.servers || []) {
              for (const sess of srv.sessions || []) {
                const auth = sess.authority;
                const scope = auth
                  ? JSON.stringify([auth.realm, auth.server, auth.selector_kind, auth.selector_value, auth.boot_id, auth.session_id, auth.uid, auth.server_pid, auth.server_start, auth.session_created])
                  : "";
                scopesByName[sess.name] = scope;
                if (sess.name === "s1") {
                  sess.agent = replaceS1WithClaude
                    ? {
                      kind: "claude",
                      id: s1ReplacedId,
                      handle: "ag_k7v2aaaz",
                      alias: "Replacement Claude",
                      state: "working",
                      presence: "reported",
                      launch_cwd: "/workspace/team/persea_terminal",
                      first_seen_at: nowSec - 30,
                      last_active_at: nowSec - 5,
                      reported_at: nowSec - 5,
                      revision: 1,
                    }
                    : {
                      kind: "codex",
                      id: s1Id,
                      handle: "ag_k7v2aaab",
                      alias: s1Alias,
                      state: "working",
                      presence: "reported",
                      launch_cwd: "/workspace/team/persea_terminal",
                      first_seen_at: nowSec - 1800,
                      last_active_at: nowSec - 120,
                      reported_at: nowSec - 120,
                      revision: s1Revision,
                      lineage: { parent_handle: "ag_k7v2aaaa", parent_label: "Root Planner", kind: "fork", source: "auto" },
                    };
                } else if (sess.name === "s2") {
                  sess.agent = {
                    kind: "antigravity",
                    id: s2Id,
                    handle: "ag_k7v2aaac",
                    alias: "Migration check",
                    state: "idle",
                    presence: "reported",
                    launch_cwd: "/workspace/team/persea_terminal",
                    first_seen_at: nowSec - 900,
                    last_active_at: nowSec - 60,
                    reported_at: nowSec - 60,
                    revision: 1,
                  };
                }
              }
            }
          }
          await route.fulfill({ response: resp, body: JSON.stringify(body) });
        } catch {
          // Context may close while a background inventory poll is in flight.
        }
      });

      await page.route("**/api/agent-sessions**", async (route) => {
        const u = new URL(route.request().url());
        if (u.pathname.endsWith("/ref") && route.request().method() === "POST") {
          const handle = decodeURIComponent(u.pathname.slice("/api/agent-sessions/".length, -4));
          const stagedPath = `/var/lib/persea-terminal-staging/local/file-${"c".repeat(32)}.json`;
          const text = `[tmux=s1 agent=codex name="${s1Alias}" sid=${s1Id} handle=${handle} metadata_json=${stagedPath}]`;
          await route.fulfill({
            status: 201,
            contentType: "application/json",
            body: JSON.stringify({ handle, destination_realm: "local", file_staged: true, path: stagedPath, text, descriptor: { schema: "persea.agent-session/v1", handle } }),
          });
          return;
        }
        const singleHandleMatch = /^\/api\/agent-sessions\/([^/]+)$/.exec(u.pathname);
        if (singleHandleMatch) {
          const handle = decodeURIComponent(singleHandleMatch[1]);
          if (route.request().method() === "PATCH") {
            const patchBody = JSON.parse(route.request().postData() || "{}");
            if (handle === "ag_k7v2aaab") {
              if (typeof patchBody.alias === "string") s1Alias = patchBody.alias;
              s1Revision += 1;
            }
            const updated = {
              handle,
              realm: "local",
              provider: { kind: "codex", label: "Codex", monogram: "CX" },
              agent_id: s1Id,
              alias: s1Alias,
              description: typeof patchBody.description === "string" ? patchBody.description : "",
              status: "live",
              first_seen_at: nowSec - 1800,
              last_active_at: nowSec - 120,
              revision: String(s1Revision),
              launch_cwd: "/workspace/team/persea_terminal",
              live: { state: "working", presence: "reported", draft_scope: scopesByName.s1, server: "private", terminal: "s1" },
              terminals: [{ realm: "local", server: "private", name: "s1", draft_scope: scopesByName.s1, visits: 1, first_seen_at: nowSec - 1800, last_active_at: nowSec - 120, alive: true }],
              workspaces: [],
              current_workspaces: [],
              visit_count: 1,
              commands: { describe: `persea-terminal agent describe ${handle} --json` },
            };
            await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(updated) });
            return;
          }
          if (route.request().method() === "GET") {
            const detail = {
              handle,
              realm: "local",
              provider: { kind: "codex", label: "Codex", monogram: "CX" },
              agent_id: s1Id,
              alias: s1Alias,
              description: "Initial note",
              status: "live",
              first_seen_at: nowSec - 1800,
              last_active_at: nowSec - 120,
              revision: String(s1Revision),
              launch_cwd: "/workspace/team/persea_terminal",
              live: { state: "working", presence: "reported", draft_scope: scopesByName.s1, server: "private", terminal: "s1" },
              terminals: [{ realm: "local", server: "private", name: "s1", draft_scope: scopesByName.s1, visits: 1, first_seen_at: nowSec - 1800, last_active_at: nowSec - 120, alive: true }],
              workspaces: [],
              current_workspaces: [],
              visit_count: 1,
              commands: { describe: `persea-terminal agent describe ${handle} --json` },
            };
            await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(detail) });
            return;
          }
        }
        const inc = u.searchParams.get("terminal_incarnation") || "";
        const refreshParam = u.searchParams.get("refresh");
        historyRequests.push({ inc, refreshParam, url: route.request().url() });
        if (inc && inc === scopesByName.s1 && holdS1History) {
          holdS1History = false;
          await new Promise((resolve) => { releaseS1History = resolve; });
        }
        if (inc && inc === scopesByName.s1) {
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              items: [
                {
                  handle: "ag_k7v2aaab",
                  realm: "local",
                  provider: { kind: "codex", label: "Codex", monogram: "CX" },
                  agent_id: s1Id,
                  alias: s1Alias,
                  status: "live",
                  first_seen_at: nowSec - 1800,
                  last_active_at: nowSec - 120,
                  revision: "1",
                  live: { state: "working", presence: "reported", draft_scope: scopesByName.s1, server: "private", terminal: "s1" },
                  terminals: [{ realm: "local", server: "private", name: "s1", draft_scope: scopesByName.s1, visits: 1, first_seen_at: nowSec - 1800, last_active_at: nowSec - 120, alive: true }],
                  workspaces: [],
                  current_workspaces: [],
                  visit_count: 1,
                  commands: { describe: "persea-terminal agent describe ag_k7v2aaab --json" },
                },
                {
                  handle: "ag_k7v2aaad",
                  realm: "local",
                  provider: { kind: "claude", label: "Claude Code", monogram: "CC" },
                  agent_id: pastEndedId,
                  alias: "Schema review",
                  status: "past",
                  first_seen_at: nowSec - 9000,
                  last_active_at: nowSec - 7200,
                  ended_at: nowSec - 7200,
                  revision: "1",
                  terminals: [{ realm: "local", server: "private", name: "s1", draft_scope: scopesByName.s1, visits: 1, first_seen_at: nowSec - 9000, last_active_at: nowSec - 7200, alive: true }],
                  workspaces: [],
                  current_workspaces: [],
                  visit_count: 1,
                  commands: { describe: "persea-terminal agent describe ag_k7v2aaad --json" },
                },
                {
                  handle: "ag_k7v2aaae",
                  realm: "local",
                  provider: { kind: "antigravity", label: "Antigravity", monogram: "AG" },
                  agent_id: movedAgentId,
                  alias: "Moved runner",
                  status: "live",
                  first_seen_at: nowSec - 12000,
                  last_active_at: nowSec - 60,
                  revision: "1",
                  live: { state: "working", presence: "reported", draft_scope: scopesByName.s2, server: "private", terminal: movedTerminalName },
                  terminals: [
                    { realm: "local", server: "private", name: movedTerminalName, draft_scope: scopesByName.s2, visits: 1, first_seen_at: nowSec - 600, last_active_at: nowSec - 60, alive: true },
                    { realm: "local", server: "private", name: "s1", draft_scope: scopesByName.s1, visits: 1, first_seen_at: nowSec - 12000, last_active_at: nowSec - 8000, alive: true },
                  ],
                  workspaces: [],
                  current_workspaces: [],
                  visit_count: 2,
                  commands: { describe: "persea-terminal agent describe ag_k7v2aaae --json" },
                },
              ],
              counts: { live: 2, past: 1, subagents: 0 },
            }),
          });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ items: [], counts: { live: 2, past: 0, subagents: 0 } }),
        });
      });
    };

    // Part A: Standalone terminal (desktop + 320px coarse phone), exact clipboard copies,
    // in-place refresh stability, lazy Info history fetch, and scope-race abort on switch.
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: true });
      await installClipboardSpy(ctx);
      const page = await ctx.newPage();
      page.setDefaultTimeout(7000);
      await installRoutes(page);

      await page.goto(fixture.origin);
      await page.locator("#dashboard-sessions .session-card").first().waitFor();
      await page.locator("#dashboard-sessions .session-card", { hasText: "s1" }).locator("a.session-open-action").click();
      await page.waitForFunction(() => window.location.pathname === "/terminal");
      await page.locator(".xterm-rows").first().waitFor();

      historyRequests = [];
      await page.locator(".persea-unified-tag").click();
      const strip = page.locator(".persea-unified-identity__agent-strip");
      await strip.waitFor({ state: "visible" });
      assert.equal(historyRequests.length, 0, "Opening popover with Info closed must not fetch /api/agent-sessions");

      const stripIdBtn = strip.locator(".persea-unified-identity__agent-id-btn");
      const stripRefBtn = strip.locator(".persea-unified-identity__agent-ref-btn");
      assert.ok((await stripIdBtn.textContent()).includes("0199b3f2\u20261a9f3e"), "Strip ID button must show first8…last6");

      // Refresh stability: capture DOM node reference, force inventory refresh, verify identical node (updated in place!).
      await page.evaluate(() => {
        window.__stripIdNode = document.querySelector(".persea-unified-identity__agent-id-btn");
        window.__stripRefNode = document.querySelector(".persea-unified-identity__agent-ref-btn");
      });
      const invDone = page.waitForResponse((r) => r.url().endsWith("/api/inventory"));
      await page.locator(".persea-session-switcher__refresh").click();
      await invDone;
      await page.waitForTimeout(60);
      const sameNodes = await page.evaluate(() => (
        document.querySelector(".persea-unified-identity__agent-id-btn") === window.__stripIdNode
        && document.querySelector(".persea-unified-identity__agent-ref-btn") === window.__stripRefNode
      ));
      assert.equal(sameNodes, true, "Inventory refresh must update strip buttons in place rather than rebuilding them");

      // Copy exact raw UUID from ID button and materialized ref from Copy ref button.
      await stripIdBtn.click();
      await page.waitForFunction(() => window.__copiedTexts.length === 1);
      assert.equal(await page.evaluate(() => window.__copiedTexts[0]), s1Id, "ID button must copy exact raw agent session ID");
      assert.equal(await stripIdBtn.getAttribute("data-copy-state"), "done", "ID button must show Copied feedback");

      await stripRefBtn.click();
      await page.waitForFunction(() => window.__copiedTexts.length === 2);
      const copiedRef = await page.evaluate(() => window.__copiedTexts[1]);
      assert.ok(copiedRef.startsWith("[tmux=s1 agent=codex ") && copiedRef.includes("handle=ag_k7v2aaab metadata_json=") && copiedRef.endsWith("]"), `Copy ref must copy materialized 1-line bracketed handoff ref: ${copiedRef}`);

      // Expand Info -> triggers single lazy history fetch with refresh=0 and renders Agent facts + Earlier agents.
      const infoToggle = page.getByRole("button", { name: "Session info", exact: true });
      const histReply = page.waitForResponse((r) => r.url().includes("/api/agent-sessions") && r.url().includes("terminal_incarnation="));
      await infoToggle.click();
      await histReply;
      assert.equal(historyRequests.length, 1, "Expanding Info must issue exactly one earlier-agents fetch");
      assert.equal(historyRequests[0].refreshParam, "0", "Earlier-agents fetch must pass refresh=0");

      const infoDrawer = page.locator(".persea-unified-identity__drawer");
      await infoDrawer.locator(".persea-unified-identity__earlier-row").first().waitFor({ state: "visible" });
      const infoText = await infoDrawer.innerText();
      assert.ok(infoText.includes("tmux ID"), `Info facts must rename Session id to tmux ID: ${infoText}`);
      assert.ok(infoText.includes(s1Id), `Info agent facts must show full selectable Session ID: ${infoText}`);
      assert.ok(infoText.includes("Root Planner"), `Info agent facts must show Forked from lineage: ${infoText}`);
      assert.ok(infoText.includes("Schema review"), `Info must show ended earlier agent: ${infoText}`);
      assert.ok(infoText.includes("Moved runner") && infoText.includes("Now in s2"), `Info must show moved-elsewhere agent as Now in s2: ${infoText}`);

      // Copy ID on earlier agent row copies exact past UUID AND survives inventory refresh in place (P1-2).
      const earlierIdBtn = infoDrawer.locator(".persea-unified-identity__earlier-row", { hasText: "Schema review" }).locator(".persea-unified-identity__earlier-id-btn");
      await earlierIdBtn.focus();
      await page.evaluate(() => {
        window.__earlierIdNode = document.querySelector('.persea-unified-identity__earlier-row[data-agent-handle="ag_k7v2aaad"] .persea-unified-identity__earlier-id-btn');
      });
      await earlierIdBtn.click();
      await page.waitForFunction(() => window.__copiedTexts.length === 3);
      assert.equal(await page.evaluate(() => window.__copiedTexts[2]), pastEndedId, "Earlier agent ID button must copy exact past session ID");
      const invAgain = page.waitForResponse((r) => r.url().endsWith("/api/inventory"));
      await page.locator(".persea-session-switcher__refresh").click();
      await invAgain;
      await page.waitForTimeout(60);
      const earlierPreserved = await page.evaluate(() => {
        const node = document.querySelector('.persea-unified-identity__earlier-row[data-agent-handle="ag_k7v2aaad"] .persea-unified-identity__earlier-id-btn');
        return {
          sameNode: node === window.__earlierIdNode && Boolean(node?.isConnected),
          copyState: node?.getAttribute("data-copy-state") || "",
        };
      });
      assert.equal(earlierPreserved.sameNode, true, "Inventory refresh must preserve earlier-agent row DOM nodes in place");
      assert.equal(earlierPreserved.copyState, "done", "Inventory refresh must preserve earlier-agent Copied feedback");

      // Live 9-theme WCAG AA contrast audit (>=4.5:1) on real visible strip, Info, earlier rows, attention, Copied, and Failed states (P2-5).
      const themeContrastAudit = await page.evaluate(() => {
        const root = document.querySelector(".persea-unified-terminal");
        const themes = ["default", "persea-midnight", "rose-pine", "rose-pine-dawn", "solarized-dark", "gruvbox-dark", "one-dark", "dracula", "catppuccin-mocha"];
        const srgb = (value) => {
          const text = String(value);
          const nums = (text.match(/[\d.]+(?:e[-+]?\d+)?/gi) ?? []).map(Number);
          if (/^rgba?\(/i.test(text)) return nums.slice(0, 3);
          if (/^color\(\s*srgb/i.test(text)) return nums.slice(0, 3).map((c) => c * 255);
          return [];
        };
        const alphaOf = (value) => {
          const text = String(value);
          if (text === "transparent") return 0;
          const nums = (text.match(/[\d.]+(?:e[-+]?\d+)?/gi) ?? []).map(Number);
          return nums.length > 3 ? nums[3] : 1;
        };
        const lum = (value) => {
          const rgb = srgb(value).map((c) => c / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
          return rgb.length === 3 ? 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2] : NaN;
        };
        const ratio = (fg, bg) => {
          const l1 = lum(fg);
          const l2 = lum(bg);
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        };
        const effBg = (node) => {
          for (let el = node; el; el = el.parentElement) {
            const st = getComputedStyle(el);
            if (st.display === "contents") continue;
            if (alphaOf(st.backgroundColor) > 0) return st.backgroundColor;
          }
          return getComputedStyle(document.documentElement).backgroundColor;
        };
        const selectors = [
          ".persea-unified-identity__agent-title",
          ".persea-unified-identity__agent-state",
          ".persea-unified-identity__agent-id-btn",
          ".persea-unified-identity__agent-ref-btn",
          ".persea-unified-identity__agent-edit-btn",
          ".persea-unified-identity__agents-link",
          ".persea-unified-identity__agent-full-id",
          ".persea-unified-identity__earlier-title",
          ".persea-unified-identity__earlier-meta",
          ".persea-unified-identity__earlier-id-btn",
        ];
        const origTheme = root.dataset.theme || "";
        const stateEl = document.querySelector(".persea-unified-identity__agent-state");
        const idBtn = document.querySelector(".persea-unified-identity__agent-id-btn");
        const origTone = stateEl.dataset.agentTone || "";
        const origCopyState = idBtn.dataset.copyState || "";
        const failures = [];
        for (const theme of themes) {
          root.dataset.theme = theme;
          for (const sel of selectors) {
            const el = document.querySelector(sel);
            if (!el || el.hidden || el.closest("[hidden]")) {
              failures.push({ theme, sel, reason: "not_visible" });
              continue;
            }
            const r = ratio(getComputedStyle(el).color, effBg(el));
            if (!(r >= 4.5)) failures.push({ theme, sel, ratio: r, fg: getComputedStyle(el).color, bg: effBg(el) });
          }
          stateEl.dataset.agentTone = "attention";
          const attnRatio = ratio(getComputedStyle(stateEl).color, effBg(stateEl));
          if (!(attnRatio >= 4.5)) failures.push({ theme, sel: "agent-state[attention]", ratio: attnRatio, fg: getComputedStyle(stateEl).color, bg: effBg(stateEl) });
          stateEl.dataset.agentTone = origTone;
          for (const st of ["done", "failed"]) {
            idBtn.dataset.copyState = st;
            const stRatio = ratio(getComputedStyle(idBtn).color, effBg(idBtn));
            if (!(stRatio >= 4.5)) failures.push({ theme, sel: `agent-id-btn[${st}]`, ratio: stRatio, fg: getComputedStyle(idBtn).color, bg: effBg(idBtn) });
          }
          idBtn.dataset.copyState = origCopyState;
        }
        root.dataset.theme = origTheme;
        return failures;
      });
      assert.deepEqual(themeContrastAudit, [], `9-theme live identity-agents contrast failures: ${JSON.stringify(themeContrastAudit)}`);

      // Inline agent editing directly from the strip in the terminal session-name dropdown:
      // Escape stashes draft without closing popover, shared draft carries to Switcher Agents tab
      // (mutually closing strip editor), Cancel discards draft, Save patches alias & updates strip immediately!
      {
        const stripEditBtn = strip.locator(".persea-unified-identity__agent-edit-btn");
        await stripEditBtn.waitFor({ state: "visible" });
        await stripEditBtn.click();
        const stripForm = strip.locator("form.persea-agent-edit");
        await stripForm.waitFor({ state: "visible" });
        assert.equal(await stripEditBtn.getAttribute("aria-expanded"), "true");
        assert.equal(await stripForm.locator("label").first().textContent(), "Agent alias", "Strip editor must label alias input as Agent alias");
        await stripForm.locator('input[name="alias"]').fill("Strip Draft Alias");

        // Escape keeps dirty draft, closes ONLY inline form, keeps popover open, returns focus to Edit button.
        await page.keyboard.press("Escape");
        await stripForm.waitFor({ state: "hidden" });
        assert.equal(await strip.isVisible(), true, "Escape in strip editor must keep identity popover open");
        assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("persea-unified-identity__agent-edit-btn")), true, "Escape in strip editor must return focus to strip Edit button");

        // Reopen strip editor -> dirty draft restored; then open Switcher Agents tab editor for the SAME handle ->
        // strip editor closes automatically and shared draft appears in Switcher editor!
        await stripEditBtn.click();
        await stripForm.waitFor({ state: "visible" });
        assert.equal(await stripForm.locator('input[name="alias"]').inputValue(), "Strip Draft Alias", "Reopening strip editor must restore Escape-stashed draft");

        const popoverSwitcher = page.locator(".persea-session-switcher");
        await popoverSwitcher.getByRole("tab", { name: /^Agents/ }).click();
        const switcherEditBtn = popoverSwitcher.locator(".persea-agent-row", { hasText: "Fix reconnect race" }).locator('button[data-ref-action="edit"]');
        await switcherEditBtn.click();
        await stripForm.waitFor({ state: "hidden" });
        const switcherForm = popoverSwitcher.locator("form.persea-agent-edit");
        await switcherForm.waitFor({ state: "visible" });
        assert.equal(await switcherForm.locator('input[name="alias"]').inputValue(), "Strip Draft Alias", "Shared draft must carry between strip editor and Switcher Agents tab");

        // Cancel must DISCARD draft (not re-stash it!).
        await switcherForm.locator('button[data-edit-action="cancel"]').click();
        await switcherForm.waitFor({ state: "hidden" });
        await popoverSwitcher.getByRole("tab", { name: /^Sessions/ }).click();
        await stripEditBtn.click();
        await stripForm.waitFor({ state: "visible" });
        assert.equal(await stripForm.locator('input[name="alias"]').inputValue(), "Fix reconnect race", "Cancel must discard dirty draft cleanly");

        // Save in strip editor updates alias in place immediately.
        await stripForm.locator('input[name="alias"]').fill("Strip Saved Alias");
        const patchDone = page.waitForResponse((r) => r.url().endsWith("/api/agent-sessions/ag_k7v2aaab") && r.request().method() === "PATCH");
        await stripForm.locator('button[type="submit"]').click();
        await patchDone;
        await stripForm.waitFor({ state: "hidden" });
        await page.waitForFunction(() => (document.querySelector(".persea-unified-identity__agent-title")?.textContent || "") === "Strip Saved Alias");
        assert.equal(await stripEditBtn.getAttribute("aria-expanded"), "false");
        // Reset mock alias back to original before Parts B & C.
        s1Alias = "Fix reconnect race";
        s1Revision = 1;
      }

      // Scope-race abort + immediate standalone badge sync on switch:
      // Reset cache by switching s1 -> s2 while a slow s1 history response is in flight!
      await infoToggle.click(); // close Info
      // Switch to s2, verify badge immediately reflects AG (not stale CX), then switch back to s1 -> open Info (held) -> switch to s2 -> release s1!
      await page.locator('.persea-session-switcher__row', { hasText: "s2" }).click();
      await page.waitForFunction(() => (document.querySelector(".persea-unified-tag")?.textContent || "").includes("s2"));
      await page.waitForFunction(() => (document.querySelector(".persea-unified-tag__agent")?.textContent || "") === "AG");

      // Open popover on s2, switch back to s1 with held s1 history, expand Info, switch to s2 before s1 settles.
      await page.locator(".persea-unified-tag").click();
      await page.locator('.persea-session-switcher__row', { hasText: "s1" }).click();
      await page.waitForFunction(() => (document.querySelector(".persea-unified-tag")?.textContent || "").includes("s1"));
      holdS1History = true;
      releaseS1History = null;
      await page.locator(".persea-unified-tag").click();
      await infoToggle.click();
      await page.waitForTimeout(80);
      await page.locator('.persea-session-switcher__row', { hasText: "s2" }).click();
      await page.waitForFunction(() => (document.querySelector(".persea-unified-tag")?.textContent || "").includes("s2"));
      if (releaseS1History) releaseS1History();
      await page.waitForTimeout(150);
      await page.locator(".persea-unified-tag").click();
      await infoToggle.click();
      await page.waitForTimeout(150);
      const s2InfoText = await infoDrawer.innerText();
      assert.ok(!s2InfoText.includes("Schema review"), `Delayed s1 earlier-agents response must never leak into s2 Info: ${s2InfoText}`);
      await ctx.close();
    }

    // Part B: 320px narrow coarse-pointer phone geometry (strip + Info with long "Now in ..." row: >=44px targets, 0 clipping/overflow).
    {
      movedTerminalName = "backend-worker-main";
      const phoneCtx = await browser.newContext({
        viewport: { width: 320, height: 640 },
        screen: { width: 320, height: 640 },
        isMobile: true,
        hasTouch: true,
        ignoreHTTPSErrors: true,
      });
      await installClipboardSpy(phoneCtx);
      const page = await phoneCtx.newPage();
      page.setDefaultTimeout(7000);
      await installRoutes(page);

      await page.goto(fixture.origin);
      await page.locator("#dashboard-sessions .session-card").first().waitFor();
      const termInv = page.waitForResponse((r) => r.url().endsWith("/api/inventory"));
      await page.locator("#dashboard-sessions .session-card", { hasText: "s1" }).locator("a.session-open-action").click();
      await page.waitForFunction(() => window.location.pathname === "/terminal");
      await page.locator(".xterm-rows").first().waitFor();
      await page.waitForFunction(() => document.querySelector(".persea-unified-tag [data-state='live']") !== null);
      await termInv;

      await page.locator(".persea-unified-tag").click();
      const strip = page.locator(".persea-unified-identity__agent-strip");
      await strip.waitFor({ state: "visible" });
      const phoneMetrics = await strip.evaluate((el) => {
        const idBtn = el.querySelector(".persea-unified-identity__agent-id-btn");
        const refBtn = el.querySelector(".persea-unified-identity__agent-ref-btn");
        const editBtn = el.querySelector(".persea-unified-identity__agent-edit-btn");
        const ir = idBtn.getBoundingClientRect();
        const rr = refBtn.getBoundingClientRect();
        const er = editBtn.getBoundingClientRect();
        const sr = el.getBoundingClientRect();
        return {
          idH: ir.height,
          refH: rr.height,
          editW: er.width,
          editH: er.height,
          sameRow: Math.abs(ir.top - rr.top) <= 2 && Math.abs(rr.top - er.top) <= 2,
          noOverlap: ir.right <= rr.left + 1 && rr.right <= er.left + 1,
          fitsViewport: sr.left >= 0 && sr.right <= window.innerWidth + 1 && er.right <= sr.right + 1,
          docOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        };
      });
      assert.equal(phoneMetrics.sameRow, true, `320px strip buttons must stay on one row: ${JSON.stringify(phoneMetrics)}`);
      assert.equal(phoneMetrics.noOverlap, true, `320px strip buttons must not overlap: ${JSON.stringify(phoneMetrics)}`);
      assert.equal(phoneMetrics.fitsViewport, true, `320px strip must fit inside viewport: ${JSON.stringify(phoneMetrics)}`);
      assert.equal(phoneMetrics.docOverflow, false, `320px strip must not cause horizontal overflow: ${JSON.stringify(phoneMetrics)}`);
      assert.ok(phoneMetrics.idH >= 43.9 && phoneMetrics.refH >= 43.9 && phoneMetrics.editH >= 43.9 && phoneMetrics.editW >= 43.9, `320px coarse targets must be >=44px: ${JSON.stringify(phoneMetrics)}`);

      // Tap Edit at 320px and verify inline editor fits popover with zero horizontal overflow.
      await strip.locator(".persea-unified-identity__agent-edit-btn").click();
      await strip.locator("form.persea-agent-edit").waitFor({ state: "visible" });
      const phoneEditOverflow = await page.evaluate(() => {
        const popover = document.querySelector(".persea-unified-identity__details");
        return {
          popoverOverflowX: popover.scrollWidth > popover.clientWidth + 1,
          docOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        };
      });
      assert.equal(phoneEditOverflow.popoverOverflowX, false, `320px strip editor overflowed popover: ${JSON.stringify(phoneEditOverflow)}`);
      assert.equal(phoneEditOverflow.docOverflow, false, `320px strip editor overflowed viewport: ${JSON.stringify(phoneEditOverflow)}`);
      await page.keyboard.press("Escape");
      await strip.locator("form.persea-agent-edit").waitFor({ state: "hidden" });

      // Expand Info at 320px and verify earlier rows (including long "Now in backend-worker-main") stay >=44px and never clip/overflow (P1-3).
      await page.getByRole("button", { name: "Session info", exact: true }).click();
      await page.locator('.persea-unified-identity__earlier-row[data-agent-handle="ag_k7v2aaae"]').waitFor({ state: "visible" });
      const earlierPhoneMetrics = await page.evaluate(() => {
        const popover = document.querySelector(".persea-unified-identity__details");
        const pr = popover.getBoundingClientRect();
        const rows = Array.from(popover.querySelectorAll(".persea-unified-identity__earlier-row")).map((row) => {
          const title = row.querySelector(".persea-unified-identity__earlier-title").getBoundingClientRect();
          const btn = row.querySelector(".persea-unified-identity__earlier-id-btn").getBoundingClientRect();
          return {
            titleW: title.width,
            titleH: title.height,
            btnW: btn.width,
            btnH: btn.height,
            btnRightOk: btn.right <= pr.right + 1,
            titleRightOk: title.right <= pr.right + 1,
          };
        });
        return {
          rows,
          popoverOverflowX: popover.scrollWidth > popover.clientWidth + 1,
          docOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        };
      });
      assert.equal(earlierPhoneMetrics.popoverOverflowX, false, `320px Info earlier rows overflowed popover: ${JSON.stringify(earlierPhoneMetrics)}`);
      assert.equal(earlierPhoneMetrics.docOverflow, false, `320px Info earlier rows overflowed viewport: ${JSON.stringify(earlierPhoneMetrics)}`);
      for (const r of earlierPhoneMetrics.rows) {
        assert.ok(r.titleW >= 43.9 && r.titleH >= 43.9, `320px earlier title below 44px: ${JSON.stringify(r)}`);
        assert.ok(r.btnW >= 43.9 && r.btnH >= 43.9 && r.btnRightOk, `320px earlier ID button below 44px or clipped: ${JSON.stringify(r)}`);
      }
      movedTerminalName = "s2";
      await phoneCtx.close();
    }

    // Part C: Workspace pane strip + occupant replacement via poll (P1-1) + AGENT_PATCHED_EVENT + Open in Agents overlay jump.
    {
      replaceS1WithClaude = false;
      const wsCtx = await browser.newContext({ viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: true });
      await installClipboardSpy(wsCtx);
      const page = await wsCtx.newPage();
      page.setDefaultTimeout(7000);
      await installRoutes(page);

      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=Backend`);
      await page.locator(".ws-landing__open, .ws-workspace-header").first().waitFor();
      if (await page.locator(".ws-landing__open").isVisible()) {
        await page.locator(".ws-landing__open").click();
      }
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      await page.locator('.ws-cell[data-ws-session="s1"] .persea-unified-tag').click();
      const s1Popover = page.locator('.ws-cell[data-ws-session="s1"] .persea-unified-identity__details');
      const s1Strip = s1Popover.locator(".persea-unified-identity__agent-strip");
      await s1Strip.waitFor({ state: "visible" });
      assert.ok((await s1Strip.locator(".persea-unified-identity__agent-title").textContent()).includes("Fix reconnect race"));

      // Dispatch AGENT_PATCHED_EVENT in workspace pane -> strip updates alias in place immediately!
      s1Alias = "Patched Workspace Alias";
      s1Revision = 2;
      await page.evaluate(() => {
        window.dispatchEvent(new CustomEvent("persea:agent-patched", {
          detail: {
            handle: "ag_k7v2aaab",
            realm: "local",
            provider: { kind: "codex", label: "Codex", monogram: "CX" },
            agentId: "0199b3f2-7c1e-7000-8000-abcdef1a9f3e",
            alias: "Patched Workspace Alias",
            status: "live",
            firstSeenAt: Math.floor(Date.now() / 1000) - 1800,
            lastActiveAt: Math.floor(Date.now() / 1000) - 10,
            revision: "2",
            terminals: [],
            workspaces: [],
            currentWorkspaces: [],
            visitCount: 1,
            historyTruncated: false,
            commands: { describe: "persea-terminal agent describe ag_k7v2aaab --json" },
          },
        }));
      });
      await page.waitForFunction(() => (document.querySelector('.ws-cell[data-ws-session="s1"] .persea-unified-identity__agent-title')?.textContent || "") === "Patched Workspace Alias");

      // P1-1 regression: replace s1 occupant from Codex -> Claude and trigger workspace inventory refresh
      // (via Agents dropdown refresh, which runs workspace syncAgentAttentionAndBadges loop!).
      replaceS1WithClaude = true;
      await page.keyboard.press("Escape");
      await page.locator(".ws-workspace-agents").click();
      const invSwap = page.waitForResponse((r) => r.url().endsWith("/api/inventory"));
      await page.locator(".persea-agents-menu__refresh").click();
      await invSwap;
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => (document.querySelector('.ws-cell[data-ws-session="s1"] .persea-unified-tag__agent')?.textContent || "") === "CC");
      await page.locator('.ws-cell[data-ws-session="s1"] .persea-unified-tag').click();
      await s1Strip.waitFor({ state: "visible" });
      assert.equal(await s1Strip.locator(".persea-unified-identity__agent-title").textContent(), "Replacement Claude", "Workspace syncAgentAttentionAndBadges loop must update strip occupant");
      await s1Strip.locator(".persea-unified-identity__agent-id-btn").click();
      await page.waitForFunction(() => window.__copiedTexts.length === 1);
      assert.equal(await page.evaluate(() => window.__copiedTexts[0]), s1ReplacedId, "Workspace strip ID button must copy the replacement Claude ID, never stale Codex ID");

      // Expand Info -> click Open in Agents -> closes popover and opens Dashboard overlay to Agents!
      await s1Popover.getByRole("button", { name: "Session info", exact: true }).click();
      await s1Popover.locator(".persea-unified-identity__agent-section .persea-unified-identity__agents-link").click();
      await s1Popover.waitFor({ state: "hidden" });
      await page.locator(".ws-dashboard-overlay #dashboard-agents:not([hidden])").waitFor({ state: "visible" });
      replaceS1WithClaude = false;
      await wsCtx.close();
    }
  } finally {
    await fixture.close();
  }
}

async function runEphemeralAgentLaunchGate(browser) {
  const useTLS = ENGINE === "webkit";
  const fixture = await startWorkspaceFixture(UI, { tls: useTLS, playwrightScreenshotStyle: true });
  const control = (body) => postControlJSON(`${fixture.origin}/__fixture/control`, body);
  const snap = () => getControlJSON(`${fixture.origin}/__fixture/control`);
  const leaf = (name) => ({ kind: "leaf", session: { realm: "local", server: "private", name }, on_missing: "offer" });
  const nowSec = Math.floor(Date.now() / 1000);

  try {
    await control({
      reset: true,
      canCreateEphemeral: true,
      sessions: ["s1"],
      workspace: { name: "Alpha", tree: leaf("s1") },
    });

    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: true });
    const page = await ctx.newPage();
    page.setDefaultTimeout(7000);

    let nextCreateMode = "stale_source_applied";
    let discoverAgentVisible = false;
    let createPostCount = 0;

    // Enrich s1 with pane_path=/srv/old-cwd so Quick Shell based_on_live has expectedCwd.
    await page.route("**/api/inventory", async (route) => {
      const resp = await route.fetch();
      const body = await resp.json();
      for (const r of body.realms || []) {
        for (const srv of r.servers || []) {
          for (const sess of srv.sessions || []) {
            if (sess.name === "s1") {
              sess.pane_path = "/srv/old-cwd";
            }
          }
        }
      }
      await route.fulfill({ status: resp.status(), contentType: "application/json", body: JSON.stringify(body) });
    });

    // Intercept /api/ephemeral-shells to verify source_applied stale-dir guard, auto-send, and discover-only agent badge preservation.
    await page.route("**/api/ephemeral-shells", async (route) => {
      const req = route.request();
      if (req.method() === "POST") {
        createPostCount += 1;
        const resp = await route.fetch();
        const body = await resp.json();
        if (nextCreateMode === "stale_source_applied") {
          body.source_applied = true;
          body.pane_path = "/srv/moved-after-cd";
        } else if (nextCreateMode === "exact_match") {
          body.source_applied = true;
          body.pane_path = "/srv/old-cwd";
        }
        await route.fulfill({ status: resp.status(), contentType: "application/json", body: JSON.stringify(body) });
        return;
      }
      if (req.method() === "GET") {
        const resp = await route.fetch();
        const body = await resp.json();
        if (discoverAgentVisible && Array.isArray(body.shells)) {
          for (const sh of body.shells) {
            sh.agent = {
              kind: "claude",
              id: "11111111-2222-3333-4444-555555555555",
              state: "working",
              presence: "reported",
              handle: "ag_ephm2345",
              alias: "Quick Claude",
            };
          }
        }
        await route.fulfill({ status: resp.status(), contentType: "application/json", body: JSON.stringify(body) });
        return;
      }
      await route.continue();
    });

    // Serve a live ephemeral agent record whose Quick Shell has already ended on server (for focusShellByDraftScope no-stray-shell test)
    // plus a 2-node lineage chain for keyboard nav inside ⋯ menu.
    await page.route("**/api/agent-sessions**", async (route) => {
      const url = new URL(route.request().url());
      const goneScope = JSON.stringify(["local", "private", "socket_name", "private", "boot-gone", "$999", 1000, 1, 1, 1]);
      const items = [
        {
          handle: "ag_gone2345",
          realm: "local",
          provider: { kind: "claude", label: "Claude Code", monogram: "CC" },
          agent_id: "11111111-2222-3333-4444-555555555599",
          alias: "Ended Quick Agent",
          status: "live",
          first_seen_at: nowSec - 120,
          last_active_at: nowSec - 5,
          revision: "1",
          launch_cwd: "/srv/old-cwd",
          live: { server: "private", terminal: "persea-ephem-gone000000000001", ephemeral: true, draft_scope: goneScope, pane_path: "/srv/old-cwd" },
          terminals: [{ realm: "local", server: "private", name: "persea-ephem-gone000000000001", visits: 1, first_seen_at: nowSec - 120, last_seen_at: nowSec - 5, alive: true, ephemeral: true, draft_scope: goneScope }],
          workspaces: [],
          current_workspaces: [],
          visit_count: 1,
          history_truncated: false,
          commands: { describe: "persea-terminal agent describe ag_gone2345 --json" },
        },
        {
          handle: "ag_root2345",
          realm: "local",
          provider: { kind: "claude", label: "Claude Code", monogram: "CC" },
          agent_id: "11111111-2222-3333-4444-555555555501",
          alias: "Root Planner",
          status: "live",
          first_seen_at: nowSec - 300,
          last_active_at: nowSec - 10,
          revision: "1",
          launch_cwd: "/srv/old-cwd",
          terminals: [{ realm: "local", server: "private", name: "s1", visits: 1, first_seen_at: nowSec - 300, last_seen_at: nowSec - 10, alive: true }],
          workspaces: [],
          current_workspaces: [],
          visit_count: 1,
          history_truncated: false,
          commands: { describe: "persea-terminal agent describe ag_root2345 --json" },
        },
        {
          handle: "ag_chld2345",
          realm: "local",
          provider: { kind: "claude", label: "Claude Code", monogram: "CC" },
          agent_id: "11111111-2222-3333-4444-555555555502",
          alias: "Child Fork",
          status: "live",
          first_seen_at: nowSec - 100,
          last_active_at: nowSec - 2,
          revision: "1",
          launch_cwd: "/srv/old-cwd",
          lineage: { parent_handle: "ag_root2345", kind: "fork", source: "auto" },
          terminals: [{ realm: "local", server: "private", name: "s1", visits: 1, first_seen_at: nowSec - 100, last_seen_at: nowSec - 2, alive: true }],
          workspaces: [],
          current_workspaces: [],
          visit_count: 1,
          history_truncated: false,
          commands: { describe: "persea-terminal agent describe ag_chld2345 --json" },
        },
        {
          handle: "ag_past2345",
          realm: "local",
          provider: { kind: "claude", label: "Claude Code", monogram: "CC" },
          agent_id: "11111111-2222-3333-4444-555555555503",
          alias: "Past Builder",
          status: "past",
          first_seen_at: nowSec - 600,
          last_active_at: nowSec - 40,
          ended_at: nowSec - 30,
          revision: "1",
          launch_cwd: "/srv/past-repo",
          terminals: [{ realm: "local", server: "private", name: "old-s9", visits: 1, first_seen_at: nowSec - 600, last_seen_at: nowSec - 40, alive: false }],
          workspaces: [],
          current_workspaces: [],
          visit_count: 1,
          history_truncated: false,
          commands: { describe: "persea-terminal agent describe ag_past2345 --json" },
        },
      ];
      if (url.searchParams.get("lineage") === "1") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ items: items.slice(1, 3), standalone_count: 1, counts: { live: 3, past: 1, unknown: 0 } }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ items, counts: { live: 3, past: 1, unknown: 0 } }),
      });
    });

    await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=Alpha`);
    await page.locator(".ws-landing__open, .ws-workspace-header").first().waitFor();
    if (await page.locator(".ws-landing__open").isVisible()) {
      await page.locator(".ws-landing__open").click();
    }
    await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 1);

    // 1. Open Dashboard overlay -> Settings -> configure my-claude launch command, reject unsafe flags!
    await page.locator(".ws-workspace-dashboard").click();
    await page.locator(".ws-dashboard-overlay[data-open='true']").waitFor({ state: "visible" });
    await page.locator('.ws-dashboard-overlay .dashboard-navigation button[aria-controls="dashboard-settings"]').click();
    await page.locator(".ws-dashboard-overlay #dashboard-settings details.dashboard-agents-settings summary").click();
    const claudeLaunchInput = page.locator('.ws-dashboard-overlay input[data-launch-provider="claude"]');
    await claudeLaunchInput.waitFor({ state: "visible" });
    await claudeLaunchInput.fill("claude --dangerously-skip-permissions");
    await claudeLaunchInput.dispatchEvent("change");
    assert.equal(await claudeLaunchInput.getAttribute("aria-invalid"), "true", "Flags must be rejected in bare launch command");
    await claudeLaunchInput.fill("my-claude");
    await claudeLaunchInput.dispatchEvent("change");
    assert.equal(await claudeLaunchInput.getAttribute("aria-invalid"), null, "Bare alias my-claude must pass validation");

    // 2. Dashboard Agents Lineage -> ⋯ menu hit-test (z-index stacking over lower row + flip-up on bottom row),
    //    compact item styling, outside-click dismiss, live search while menu open, Same-folder Clear filter, and keyboard nav!
    await page.locator('.ws-dashboard-overlay .dashboard-navigation button[aria-controls="dashboard-agents"]').click();
    await page.locator('.ws-dashboard-overlay #dashboard-agents button[data-agent-view="lineage"]').click();
    // First test the TOP node (ag_root1234) whose menu drops downward directly across lower row ag_chld2345's actions!
    const rootMoreBtn = page.locator('.ws-dashboard-overlay .lineage-node[data-node-key="ag_root1234"] button.lineage-more-btn');
    if (await rootMoreBtn.count() > 0) {
      await rootMoreBtn.click();
      const rootMenu = page.locator('.ws-dashboard-overlay .lineage-node[data-node-key="ag_root1234"] .lineage-more-menu');
      await rootMenu.waitFor({ state: "visible" });
      const rootHitCheck = await page.evaluate(() => {
        const menu = document.querySelector('.ws-dashboard-overlay .lineage-node[data-node-key="ag_root1234"] .lineage-more-menu');
        const items = [...(menu?.querySelectorAll("button.lineage-more-menu__item") || [])];
        return items.map((item) => {
          const r = item.getBoundingClientRect();
          const hitRight = document.elementFromPoint(r.left + r.width * 0.8, r.top + r.height * 0.5);
          return {
            text: item.textContent?.trim(),
            height: r.height,
            hitsSelf: hitRight?.closest("button.lineage-more-menu__item") === item,
            hitClass: hitRight?.className || hitRight?.tagName || "null",
          };
        });
      });
      assert.ok(rootHitCheck.length >= 2, `expected >=2 root Lineage ⋯ menu items, got ${JSON.stringify(rootHitCheck)}`);
      for (const row of rootHitCheck) {
        assert.equal(row.hitsSelf, true, `Root Lineage ⋯ menu item ${JSON.stringify(row)} was occluded by lower row`);
        assert.ok(row.height <= 42, `Desktop Lineage ⋯ menu item inflated to Dashboard button height: ${JSON.stringify(row)}`);
      }
      await page.keyboard.press("Escape");
      await rootMenu.waitFor({ state: "hidden" });
    }
    // Next test the BOTTOM child node (ag_chld2345) whose menu auto-flips upward inside the overlay sheet!
    const childMoreBtn = page.locator('.ws-dashboard-overlay .lineage-node[data-node-key="ag_chld2345"] button.lineage-more-btn');
    await childMoreBtn.waitFor({ state: "visible" });
    await childMoreBtn.click();
    const childMenu = page.locator('.ws-dashboard-overlay .lineage-node[data-node-key="ag_chld2345"] .lineage-more-menu');
    await childMenu.waitFor({ state: "visible" });
    const hitCheck = await page.evaluate(() => {
      const menu = document.querySelector('.ws-dashboard-overlay .lineage-node[data-node-key="ag_chld2345"] .lineage-more-menu');
      const items = [...(menu?.querySelectorAll("button.lineage-more-menu__item") || [])];
      return items.map((item) => {
        const r = item.getBoundingClientRect();
        const hitRight = document.elementFromPoint(r.left + r.width * 0.8, r.top + r.height * 0.5);
        return {
          text: item.textContent?.trim(),
          height: r.height,
          hitsSelf: hitRight?.closest("button.lineage-more-menu__item") === item,
          hitClass: hitRight?.className || hitRight?.tagName || "null",
        };
      });
    });
    assert.ok(hitCheck.length >= 2, `expected >=2 Lineage ⋯ menu items, got ${JSON.stringify(hitCheck)}`);
    for (const row of hitCheck) {
      assert.equal(row.hitsSelf, true, `Child Lineage ⋯ menu item ${JSON.stringify(row)} was clipped or occluded`);
      assert.ok(row.height <= 42, `Desktop Lineage ⋯ menu item inflated to Dashboard button height: ${JSON.stringify(row)}`);
    }
    const firstFocused = await page.evaluate(() => document.activeElement?.textContent);
    await page.keyboard.press("ArrowDown");
    const secondFocused = await page.evaluate(() => document.activeElement?.textContent);
    assert.notEqual(secondFocused, firstFocused, "ArrowDown in Lineage ⋯ menu must move focus to next item");
    await page.keyboard.press("Escape");
    await childMenu.waitFor({ state: "hidden" });

    // Outside pointerdown closes Lineage ⋯ menu; user typing in Search while open still filters!
    await childMoreBtn.click();
    await childMenu.waitFor({ state: "visible" });
    const searchInput = page.locator('.ws-dashboard-overlay #dashboard-agents input[type="search"]');
    await searchInput.click();
    await childMenu.waitFor({ state: "hidden" });
    await childMoreBtn.click();
    await childMenu.waitFor({ state: "visible" });
    await page.evaluate(() => {
      const inp = document.querySelector('.ws-dashboard-overlay #dashboard-agents input[type="search"]');
      if (inp) {
        inp.value = "zz_no_agent_matches_zz";
        inp.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    await page.waitForFunction(() => document.querySelectorAll(".ws-dashboard-overlay .lineage-node").length === 0, undefined, { timeout: 3000 });
    await page.evaluate(() => {
      const inp = document.querySelector('.ws-dashboard-overlay #dashboard-agents input[type="search"]');
      if (inp) {
        inp.value = "";
        inp.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    await childMoreBtn.waitFor({ state: "visible" });

    // "Clear filter" in List view must also clear the Same-folder filter!
    await childMoreBtn.click();
    await childMenu.waitFor({ state: "visible" });
    const sameFolderItem = childMenu.locator("button.lineage-more-menu__item", { hasText: "Filter same folder" });
    if (await sameFolderItem.count() > 0) {
      await sameFolderItem.click();
      const folderChip = page.locator('.ws-dashboard-overlay #dashboard-agents [data-filter-kind="folder"]');
      await folderChip.waitFor({ state: "visible" });
      await page.locator('.ws-dashboard-overlay #dashboard-agents button[data-agent-view="list"]').click();
      await searchInput.fill("zz_no_agent_matches_zz");
      const clearFilterBtn = page.locator('.ws-dashboard-overlay #dashboard-agents button', { hasText: "Clear filter" });
      await clearFilterBtn.waitFor({ state: "visible" });
      await clearFilterBtn.click();
      await folderChip.waitFor({ state: "hidden" });
    }

    // 3. P1-3 regression: clicking Quick Shell jump for an already-ended ephemeral agent must NOT create a stray shell!
    await page.locator('.ws-dashboard-overlay #dashboard-agents button[data-agent-view="list"]').click();
    const goneCard = page.locator('.ws-dashboard-overlay #dashboard-agents .agent-card[data-agent-handle="ag_gone2345"]');
    await goneCard.waitFor({ state: "visible" });
    const createsBeforeGone = createPostCount;
    await goneCard.locator("button.agent-card__open-terminal").click();
    await page.waitForTimeout(250);
    assert.equal(createPostCount, createsBeforeGone, "focusShellByDraftScope on an ended ephemeral shell must NEVER auto-create a stray shell");

    // 4. Open Quick Shell -> open ▾ menu -> launch Claude with source_applied=true & moved pane_path!
    // Must stage ONLY bare "my-claude" in Composer (NOT "cd -- '/srv/old-cwd' && my-claude")!
    await page.locator(".ws-workspace-quick-shell").click();
    await page.locator(".persea-quick-shell__surface").waitFor({ state: "visible" });
    await page.waitForFunction(() => document.querySelectorAll('.persea-quick-shell__tablist button[role="tab"]').length === 1);
    const menuBtn = page.locator(".persea-quick-shell__btn--new-menu");
    await menuBtn.waitFor({ state: "visible" });
    await menuBtn.click();
    const claudeMenuItem = page.locator('.persea-quick-shell__realm-menu button[data-launch-provider="claude"]');
    await claudeMenuItem.waitFor({ state: "visible" });
    assert.ok((await claudeMenuItem.textContent()).includes("my-claude"), "New agent menu must show saved launch alias my-claude");
    nextCreateMode = "stale_source_applied";
    await claudeMenuItem.click();
    await page.waitForFunction(() => document.querySelectorAll('.persea-quick-shell__tablist button[role="tab"]').length === 2);
    await page.waitForFunction(() => {
      const ta = document.querySelector(".persea-quick-shell__pane:not([hidden]) .attachment-page__composer-textarea");
      return ta && ta.value.trim() === "my-claude";
    }, undefined, { timeout: 5000 });
    const stagedDraft = await page.evaluate(() => document.querySelector(".persea-quick-shell__pane:not([hidden]) .attachment-page__composer-textarea")?.value || "");
    assert.equal(stagedDraft.trim(), "my-claude", `source_applied stale CWD must stage bare my-claude without stale cd, got ${JSON.stringify(stagedDraft)}`);

    // 5. Launch Claude with exact_match -> auto-sends "my-claude\r" once MODE(CONTROL) settles,
    //    AND discover-only refresh preserves the [CC] monogram & alias!
    nextCreateMode = "exact_match";
    discoverAgentVisible = true;
    await menuBtn.click();
    await page.locator('.persea-quick-shell__realm-menu button[data-launch-provider="claude"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.persea-quick-shell__tablist button[role="tab"]').length === 3);
    const inputDeadline = Date.now() + 5000;
    let sawAutoSend = false;
    while (Date.now() < inputDeadline) {
      const st = await snap();
      if ((st.attachments || []).some((a) => Array.isArray(a.inputs) && a.inputs.includes("my-claude\r"))) {
        sawAutoSend = true;
        break;
      }
      await page.waitForTimeout(50);
    }
    assert.equal(sawAutoSend, true, "exact_match based_on_live must auto-send bare 'my-claude\\r' over WS once MODE(CONTROL) settles");
    await page.waitForFunction(() => {
      const mono = document.querySelector('.persea-quick-shell__tab-item[data-active="true"] .persea-quick-shell__tab-agent');
      return mono && !mono.hidden && mono.textContent === "CC";
    }, undefined, { timeout: 6000 });
    const tabText = await page.locator('.persea-quick-shell__tab-item[data-active="true"] .persea-quick-shell__tab-label').textContent();
    assert.equal(tabText, "Quick Claude", "Discover-only refresh must populate and preserve Quick Shell agent alias on tab");

    // 6. P2 #9 (Finding #10): Launch based_on_past from Dashboard overlay -> verify ACTUALLY
    //    RENDERED Quick Shell toast matches real Insert behavior, plain Insert delivers WITHOUT
    //    trailing Enter (\r), and Shift-click Insert delivers WITH trailing Enter (\r)!
    await page.locator(".persea-quick-shell__btn--minimize").click();
    await page.waitForFunction(() => document.querySelector(".persea-quick-shell")?.dataset.open !== "true");
    await page.locator(".ws-workspace-dashboard").click();
    await page.locator(".ws-dashboard-overlay #dashboard-agents:not([hidden])").waitFor({ state: "visible" });
    await page.locator('.ws-dashboard-overlay #dashboard-agents .dashboard-segmented button[data-status-mode="past"]').click();
    const pastCard = page.locator('.ws-dashboard-overlay #dashboard-agents .agent-card[data-agent-handle="ag_past2345"]');
    await pastCard.waitFor({ state: "visible" });
    await pastCard.locator(".agent-card__disclosure").click();
    const pastLaunchBtn = pastCard.locator('button[data-based-on-provider="claude"]');
    await pastLaunchBtn.waitFor({ state: "visible" });
    nextCreateMode = "default";
    await pastLaunchBtn.click();
    await page.locator(".persea-quick-shell__surface").waitFor({ state: "visible" });
    await page.waitForFunction(() => document.querySelectorAll('.persea-quick-shell__tablist button[role="tab"]').length === 4);
    const activeQsPane = page.locator(".persea-quick-shell__pane:not([hidden])");
    const toastEl = activeQsPane.locator(".persea-unified-toast");
    await toastEl.waitFor({ state: "visible", timeout: 5000 });
    assert.equal(
      (await toastEl.textContent() || "").trim(),
      "Command staged. Review, then Shift-click Insert to run, or Insert and press Enter.",
      "Rendered Quick Shell staged-command toast must accurately describe Shift-click Insert vs Insert + Enter",
    );
    const qsComposerTa = activeQsPane.locator(".attachment-page__composer-textarea");
    const qsSendBtn = activeQsPane.locator(".attachment-page__composer-send");
    const stagedPastCmd = (await qsComposerTa.inputValue()).trim();
    assert.equal(stagedPastCmd, "cd -- '/srv/past-repo' && my-claude", `unexpected staged past command: ${JSON.stringify(stagedPastCmd)}`);
    await page.waitForFunction(() => {
      const btn = document.querySelector(".persea-quick-shell__pane:not([hidden]) .attachment-page__composer-send");
      return Boolean(btn && !btn.disabled);
    }, undefined, { timeout: 6000 });

    const allInputs = (st) => (st.attachments || []).flatMap((a) => Array.isArray(a.inputs) ? a.inputs : []);
    const inputsBeforePlain = allInputs(await snap()).length;
    // Plain Insert (no Shift): delivers command WITHOUT trailing \r!
    await qsSendBtn.click();
    let plainDelivered = "";
    const plainDeadline = Date.now() + 5000;
    while (Date.now() < plainDeadline) {
      const inputs = allInputs(await snap()).slice(inputsBeforePlain);
      if (inputs.length > 0) { plainDelivered = inputs.join(""); break; }
      await page.waitForTimeout(40);
    }
    assert.ok(plainDelivered.includes("cd -- '/srv/past-repo' && my-claude"), `plain Insert must deliver staged command, got ${JSON.stringify(plainDelivered)}`);
    assert.equal(plainDelivered.endsWith("\r"), false, `plain Insert must NOT append trailing Enter (\\r), got ${JSON.stringify(plainDelivered)}`);

    // Shift-click Insert: delivers command WITH trailing \r!
    await activeQsPane.locator(".persea-unified-composer-toggle").click();
    await qsComposerTa.waitFor({ state: "visible" });
    await qsComposerTa.fill("cd -- '/srv/past-repo' && my-claude");
    await page.waitForFunction(() => {
      const btn = document.querySelector(".persea-quick-shell__pane:not([hidden]) .attachment-page__composer-send");
      return Boolean(btn && !btn.disabled);
    }, undefined, { timeout: 5000 });
    const inputsBeforeShift = allInputs(await snap()).length;
    await qsSendBtn.click({ modifiers: ["Shift"] });
    let shiftDelivered = "";
    const shiftDeadline = Date.now() + 5000;
    while (Date.now() < shiftDeadline) {
      const inputs = allInputs(await snap()).slice(inputsBeforeShift);
      if (inputs.length > 0) { shiftDelivered = inputs.join(""); break; }
      await page.waitForTimeout(40);
    }
    assert.ok(shiftDelivered.includes("cd -- '/srv/past-repo' && my-claude"), `Shift-click Insert must deliver staged command, got ${JSON.stringify(shiftDelivered)}`);
    assert.equal(shiftDelivered.endsWith("\r"), true, `Shift-click Insert MUST append trailing Enter (\\r), got ${JSON.stringify(shiftDelivered)}`);

    await ctx.close();
  } finally {
    await fixture.close();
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
    await runTerminalIdentityAgentsGate(browser);
    await runEphemeralAgentLaunchGate(browser);
    console.log(`run_agents_menu_browser (${ENGINE}): PASS`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
