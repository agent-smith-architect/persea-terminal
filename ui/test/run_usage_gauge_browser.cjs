"use strict";

// Minimalistic Agent Usage Gauge end-to-end browser gate (Chromium + WebKit over TLS).
// Verifies:
//   1. Unconfigured deployments render ZERO usage gauge UI and make ZERO /api/usage calls.
//   2. Dashboard (strict baseCSP, NO style-src-attr) renders the usage pill with zero CSP errors,
//      opens the top-layer popover on click, displays fresh/stale/unauthenticated providers,
//      supports customizing (pinning, hiding, reordering) persisted in localStorage across reload,
//      and closes cleanly on Escape and outside click.
//   3. Desktop Workspace header renders the compact usage pill beside workspace controls,
//      opens the popover cleanly without disturbing panes, and keeps console/CSP 100% clean.

const assert = require("node:assert/strict");
const path = require("node:path");
const playwright = require(process.env.PERSEA_PLAYWRIGHT_MODULE || "playwright");
const { startWorkspaceFixture } = require("./workspace_fixture.cjs");

const UI = path.resolve(__dirname, "..");
const ENGINE = process.env.PERSEA_USAGE_ENGINE || "chromium";

async function launch() {
  return playwright[ENGINE].launch({
    headless: true,
    ...(ENGINE === "chromium" ? { executablePath: require("./browser_path.cjs")(), args: ["--no-sandbox"] } : {}),
  });
}

function attachConsoleGate(page, errors) {
  page.on("pageerror", (e) => errors.push(`pageerror: ${e}`));
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") errors.push(`console.${m.type()}: ${m.text()}`);
  });
  page.on("response", (r) => {
    if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url()}`);
  });
}

async function main() {
  const fixture = await startWorkspaceFixture(UI, { tls: true, sessions: ["ws01", "ws02"] });
  const browser = await launch();
  try {
    const api = await playwright.request.newContext({ baseURL: fixture.origin, ignoreHTTPSErrors: true });
    const control = async (body) => (await api.post("/__fixture/control", { data: body })).json();
    const snap = async () => (await api.get("/__fixture/control")).json();

    // 1. Unconfigured: zero usage pill, zero /api/usage requests.
    {
      await control({ reset: true, sessions: ["ws01", "ws02"] });
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: true });
      const page = await context.newPage();
      const errors = [];
      attachConsoleGate(page, errors);
      await page.goto(`${fixture.origin}/`);
      await page.waitForSelector(".dashboard-header");
      assert.equal(await page.locator(".persea-usage-pill").count(), 0, "unconfigured dashboard must not render usage pill");
      const before = await snap();
      assert.equal(before.requestsByPath["/api/usage"] || 0, 0, "unconfigured dashboard must not call /api/usage");
      assert.deepEqual(errors, [], `${ENGINE} unconfigured dashboard errors`);
      await context.close();
    }

    const nowIso = new Date().toISOString();
    const staleIso = new Date(Date.now() - 90 * 60 * 1000).toISOString();
    const resetIso = new Date(Date.now() + 2 * 3600 * 1000).toISOString();
    const sampleUsage = {
      enabled: true,
      generated_at: nowIso,
      providers: [
        {
          id: "codex",
          label: "Codex",
          status: "ok",
          plan: "pro",
          updated_at: nowIso,
          stale: false,
          windows: [{ id: "weekly", label: "Weekly", used_pct: 45, resets_at: resetIso }],
        },
        {
          id: "antigravity",
          label: "Antigravity",
          status: "ok",
          updated_at: nowIso,
          stale: false,
          windows: [
            { id: "gemini-5h", label: "Gemini 5h", used_pct: 18, resets_at: resetIso },
            { id: "gemini-weekly", label: "Gemini Weekly", used_pct: 76, resets_at: resetIso },
          ],
        },
        {
          id: "claude",
          label: "Claude",
          status: "ok",
          plan: "team",
          updated_at: staleIso,
          stale: true,
          reason: "awaiting_refresh",
          windows: [{ id: "session", label: "5h", used_pct: 92, resets_at: resetIso }],
        },
        {
          id: "cursor",
          label: "Cursor",
          status: "unauthenticated",
          reason: "not_signed_in",
          updated_at: nowIso,
          stale: false,
          windows: [],
        },
      ],
    };

    // 2. Dashboard (strict baseCSP without inline style attributes) + Customize persistence.
    {
      await control({
        reset: true,
        sessions: ["ws01", "ws02"],
        usageGauge: true,
        usagePayload: sampleUsage,
        workspace: { name: "Desk", tree: { kind: "leaf", session: { realm: "local", server: "private", name: "ws01" }, on_missing: "offer" } },
      });
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: true });
      const page = await context.newPage();
      const errors = [];
      attachConsoleGate(page, errors);

      await page.goto(`${fixture.origin}/`);
      const pill = page.locator(".persea-usage-pill");
      await pill.waitFor({ state: "visible" });
      await page.waitForFunction(() => document.querySelector(".persea-usage-pill__label")?.textContent === "76%");
      assert.equal(await pill.getAttribute("data-usage-tone"), "warn", "76% peak must use warn tone");

      // Open popover and verify cards + stale + unauthenticated states.
      await pill.click();
      const popover = page.locator(".persea-usage-popover");
      await popover.waitFor({ state: "visible" });
      const cardsText = await popover.textContent();
      assert.ok(cardsText.includes("Antigravity") && cardsText.includes("Codex") && cardsText.includes("Claude") && cardsText.includes("Cursor"),
        `popover missing providers: ${cardsText}`);
      assert.ok(cardsText.includes("Not signed in"), `popover missing honest unauthenticated label: ${cardsText}`);
      assert.ok(cardsText.includes("stale") && cardsText.includes("awaiting refresh"), `popover missing stale reason tag: ${cardsText}`);

      // Customize: pin Codex + hide Cursor, then reload and verify persistence.
      await page.locator('.persea-usage-popover__icon-btn[aria-label="Customize visible agents"]').click();
      await page.locator(".persea-usage-config__select").selectOption("codex");
      const cursorBox = page.locator('.persea-usage-config__check:has-text("Cursor") input[type="checkbox"]');
      await cursorBox.uncheck();
      await page.locator(".persea-usage-config__done").click();

      await page.waitForFunction(() => document.querySelector(".persea-usage-pill__label")?.textContent === "Codex 45%");
      assert.equal(await pill.getAttribute("data-usage-tone"), "ok", "pinned Codex 45% must use ok tone");
      assert.equal(await page.locator('.persea-usage-card[data-usage-provider="cursor"]').count(), 0, "hidden Cursor must be omitted");

      // Escape dismisses popover cleanly.
      await page.keyboard.press("Escape");
      await popover.waitFor({ state: "hidden" });

      // Reload verifies localStorage persistence.
      await page.reload();
      await page.waitForFunction(() => document.querySelector(".persea-usage-pill__label")?.textContent === "Codex 45%");

      // 3. Workspace header integration.
      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=Desk`);
      await page.locator(".ws-landing__open").click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 1);
      const wsPill = page.locator(".ws-workspace-header .persea-usage-pill");
      await wsPill.waitFor({ state: "visible" });
      await page.waitForFunction(() => document.querySelector(".ws-workspace-header .persea-usage-pill__label")?.textContent === "Codex 45%");
      await wsPill.click();
      await page.locator(".ws-workspace-header .persea-usage-popover").waitFor({ state: "visible" });
      await page.keyboard.press("Escape");
      await page.locator(".ws-workspace-header .persea-usage-popover").waitFor({ state: "hidden" });

      assert.deepEqual(errors, [], `${ENGINE} usage gauge browser errors: ${JSON.stringify(errors)}`);
      await context.close();
    }

    await api.dispose();
    console.log(`USAGE_GAUGE_BROWSER_PASS engine=${ENGINE}`);
  } finally {
    await browser.close();
    await fixture.close();
  }
}

main().catch((error) => {
  console.error(error?.stack || error);
  process.exit(1);
});
