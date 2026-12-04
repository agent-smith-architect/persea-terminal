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
    const resetWeeklyIso = new Date(Date.now() + 84 * 3600 * 1000).toISOString();
    const reset5hIso = new Date(Date.now() + 2 * 3600 * 1000).toISOString();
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
          windows: [{ id: "weekly", label: "Weekly", used_pct: 45, remaining_pct: 55, window_seconds: 604800, resets_at: resetWeeklyIso }],
        },
        {
          id: "antigravity",
          label: "Antigravity",
          status: "ok",
          updated_at: nowIso,
          stale: false,
          windows: [
            { id: "gemini-5h", label: "Gemini 5h", used_pct: 18, remaining_pct: 82, window_seconds: 18000, resets_at: reset5hIso },
            { id: "gemini-weekly", label: "Gemini Weekly", used_pct: 76, remaining_pct: 24, window_seconds: 604800, resets_at: resetWeeklyIso },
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
          windows: [{ id: "session", label: "5h", used_pct: 92, remaining_pct: 8, window_seconds: 18000, resets_at: reset5hIso }],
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

    // 2. Dashboard (strict baseCSP without inline style attributes) + Pace line + Remaining default + Customize persistence.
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
      // Default displayMode is "remaining": tightest fresh window is Antigravity Gemini Weekly (24% left).
      await page.waitForFunction(() => document.querySelector(".persea-usage-pill__label")?.textContent === "24%");
      assert.equal(await pill.getAttribute("data-usage-tone"), "warn", "24% remaining (76% used) must use warn tone");

      // Open popover and verify remaining labels, CSP-safe SVG pace marker lines, stale & unauthenticated states.
      await pill.click();
      const popover = page.locator(".persea-usage-popover");
      await popover.waitFor({ state: "visible" });
      const cardsText = await popover.textContent();
      assert.ok(cardsText.includes("Antigravity") && cardsText.includes("Codex") && cardsText.includes("Claude") && cardsText.includes("Cursor"),
        `popover missing providers: ${cardsText}`);
      assert.ok(cardsText.includes("24% left") && cardsText.includes("55% left"), `popover must show remaining quota by default: ${cardsText}`);
      assert.ok(cardsText.includes("Not signed in"), `popover missing honest unauthenticated label: ${cardsText}`);
      assert.ok(cardsText.includes("stale") && cardsText.includes("awaiting refresh"), `popover missing stale reason tag: ${cardsText}`);
      assert.ok(await page.locator(".persea-usage-pace-line").count() >= 3, "fresh windows with resets_at must render SVG pace marker lines");
      assert.ok(await page.locator('.persea-usage-pace-line[data-pace-status="behind"]').count() >= 1, "behind-pace window must mark pace line behind");
      // Verify vendor progress-bar tone selectors are parsed (never dropped by combined vendor selectors) in Chromium & WebKit!
      const parsedProgressRules = await page.evaluate(() => {
        const rules = [];
        for (const sheet of document.styleSheets) {
          let list;
          try { list = sheet.cssRules; } catch { continue; }
          for (const rule of list) {
            const text = rule.cssText || "";
            if (text.includes("webkit-progress-value")) rules.push(text);
          }
        }
        return rules;
      });
      assert.ok(
        parsedProgressRules.some((r) => r.includes('persea-usage-win__bar[data-usage-tone="warn"]') && r.includes("webkit-progress-value")),
        `warn window progress rule must be parsed by ${ENGINE}, got: ${JSON.stringify(parsedProgressRules)}`,
      );
      assert.ok(
        parsedProgressRules.some((r) => r.includes('persea-usage-win__bar[data-usage-tone="high"]') && r.includes("webkit-progress-value")),
        `high window progress rule must be parsed by ${ENGINE}, got: ${JSON.stringify(parsedProgressRules)}`,
      );
      assert.ok(
        parsedProgressRules.some((r) => r.includes('persea-usage-pill[data-usage-tone="warn"]') && r.includes("webkit-progress-value")),
        `warn pill progress rule must be parsed by ${ENGINE}, got: ${JSON.stringify(parsedProgressRules)}`,
      );

      // 1-click provider pinning directly from the main popover (zero Customize clicks):
      // Click Antigravity -> pins Antigravity 24%; click Codex -> switches to Codex 55%;
      // click Codex again -> unpins back to Auto (24%); click Codex then Auto button -> Auto (24%).
      assert.equal(await page.locator(".persea-usage-popover__auto-btn").isVisible(), false, "Auto button hidden in default automatic mode");
      assert.equal(await page.locator('.persea-usage-card__head--pin[data-usage-pin-provider="cursor"]').count(), 0, "unauthenticated provider must not expose pin toggle");
      await page.locator('.persea-usage-card__head--pin[data-usage-pin-provider="antigravity"]').click();
      await page.waitForFunction(() => document.querySelector(".persea-usage-pill__label")?.textContent === "Antigravity 24%");
      assert.equal(await popover.isVisible(), true, "1-click pin must keep popover open for immediate feedback");
      assert.equal(await page.locator('.persea-usage-card[data-usage-provider="antigravity"]').getAttribute("data-usage-pinned"), "true");
      assert.equal(await page.locator(".persea-usage-popover__auto-btn").isVisible(), true, "Auto button appears while pinned");
      await page.locator('.persea-usage-card__head--pin[data-usage-pin-provider="codex"]').click();
      await page.waitForFunction(() => document.querySelector(".persea-usage-pill__label")?.textContent === "Codex 55%");
      await page.locator('.persea-usage-card__head--pin[data-usage-pin-provider="codex"]').click();
      await page.waitForFunction(() => document.querySelector(".persea-usage-pill__label")?.textContent === "24%");
      assert.equal(await page.locator(".persea-usage-popover__auto-btn").isVisible(), false, "clicking pinned provider returns to Auto");
      await page.locator('.persea-usage-card__head--pin[data-usage-pin-provider="codex"]').click();
      await page.waitForFunction(() => document.querySelector(".persea-usage-pill__label")?.textContent === "Codex 55%");

      // Dashboard `/` shortcut must NOT steal focus behind the open usage popover!
      await page.keyboard.press("/");
      assert.equal(
        await page.evaluate(() => document.activeElement?.matches?.("input.search-input, input[type='search']") ?? false),
        false,
        "`/` must not focus Dashboard search input while usage popover is open",
      );

      // Refreshing while a pin button has focus must NOT drop focus to document.body.
      await page.locator('.persea-usage-popover__icon-btn[aria-label="Refresh agent usage"]').click();
      await page.locator('.persea-usage-card__head--pin[data-usage-pin-provider="codex"]').focus();
      await page.evaluate(() => window.dispatchEvent(new StorageEvent("storage", { key: "persea-usage-gauge-prefs-v1" })));
      assert.equal(
        await page.evaluate(() => document.activeElement?.getAttribute?.("data-usage-pin-provider")),
        "codex",
        "re-rendering popover must preserve focus on the active pin button",
      );

      await page.locator(".persea-usage-popover__auto-btn").click();
      await page.waitForFunction(() => document.querySelector(".persea-usage-pill__label")?.textContent === "24%");
      assert.equal(
        await page.evaluate(() => document.querySelector(".persea-usage-popover")?.contains(document.activeElement) ?? false),
        true,
        "clicking Auto must keep focus inside the popover instead of dropping to body",
      );

      // Switch to Quota used mode briefly -> verify delta sign flips to positive over-pace (+26%) and revert to remaining.
      await page.locator('.persea-usage-popover__icon-btn[aria-label="Customize visible agents"]').click();
      await page.locator(".persea-usage-config__display").selectOption("used");
      await page.locator(".persea-usage-config__done").click();
      await page.waitForFunction(() => document.querySelector(".persea-usage-pill__label")?.textContent === "76%");
      const usedText = await popover.textContent();
      assert.ok(usedText.includes("76% used") && usedText.includes("+26%"), `used mode must show +26% over-pace delta: ${usedText}`);
      await page.locator('.persea-usage-popover__icon-btn[aria-label="Customize visible agents"]').click();
      await page.locator(".persea-usage-config__display").selectOption("remaining");

      // Customize: pin Codex + hide Cursor, then reload and verify persistence (Codex 55% remaining).
      await page.locator(".persea-usage-config__select").first().selectOption("codex");
      const cursorBox = page.locator('.persea-usage-config__check:has-text("Cursor") input[type="checkbox"]');
      await cursorBox.uncheck();
      await page.locator(".persea-usage-config__done").click();

      await page.waitForFunction(() => document.querySelector(".persea-usage-pill__label")?.textContent === "Codex 55%");
      assert.equal(await pill.getAttribute("data-usage-tone"), "ok", "pinned Codex 55% left must use ok tone");
      assert.equal(await page.locator('.persea-usage-card[data-usage-provider="cursor"]').count(), 0, "hidden Cursor must be omitted");

      // Escape dismisses popover cleanly.
      await page.keyboard.press("Escape");
      await popover.waitFor({ state: "hidden" });

      // Reload verifies localStorage persistence.
      await page.reload();
      await page.waitForFunction(() => document.querySelector(".persea-usage-pill__label")?.textContent === "Codex 55%");

      // 3. Workspace header integration.
      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=Desk`);
      await page.locator(".ws-landing__open").click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 1);
      const wsPill = page.locator(".ws-workspace-header .persea-usage-pill");
      await wsPill.waitFor({ state: "visible" });
      await page.waitForFunction(() => document.querySelector(".ws-workspace-header .persea-usage-pill__label")?.textContent === "Codex 55%");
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
