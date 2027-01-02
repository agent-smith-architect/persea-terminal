"use strict";
// Shared steps for browser suites that drive the workspace fixture.

const http = require("node:http");
const https = require("node:https");
const playwright = require(process.env.PERSEA_PLAYWRIGHT_MODULE || "playwright");
const chromiumPath = require("./browser_path.cjs");

const launchBrowser = (engine) => playwright[engine].launch(engine === "chromium"
  ? { executablePath: chromiumPath(), headless: true, args: ["--no-sandbox"] } : { headless: true });

function call(origin, method, route, payload) {
  return new Promise((resolve, reject) => {
    const target = new URL(route, origin);
    const body = payload === undefined ? "" : JSON.stringify(payload);
    const request = (target.protocol === "https:" ? https : http).request(target, {
      method, rejectUnauthorized: false,
      headers: body ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } : {},
    }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { text += chunk; });
      response.on("end", () => (response.statusCode < 300 ? resolve(text) : reject(new Error(`${route} ${response.statusCode}`))));
    });
    request.on("error", reject);
    request.end(body);
  });
}
const postControl = (origin, payload) => call(origin, "POST", "/__fixture/control", payload);
const readState = async (origin) => JSON.parse(await call(origin, "GET", "/__fixture/control"));

const leaf = (name) => ({ kind: "leaf", session: { realm: "local", server: "private", name }, on_missing: "offer" });
const agent = (n, state) => ({
  kind: n % 2 ? "claude" : "codex", id: `${String(n).repeat(8)}-2222-4333-8444-555555555555`, handle: `ag_k7v2aaa${"abcdefgh"[n]}`,
  alias: `Agent ${n}`, state, presence: "reported", revision: 1, launch_cwd: "/srv/project",
  first_seen_at: Math.floor(Date.now() / 1000) - 600, last_active_at: Math.floor(Date.now() / 1000) - 5, reported_at: Math.floor(Date.now() / 1000) - 5,
});

// Every message, page error and failed request goes to `watched`.
// xterm.js notes slow frames of a loaded machine. That one line says nothing about the page.
const slowFrame = (message) => message.text().startsWith("task queue exceeded allotted deadline");

async function newWatchedPage(context, watched) {
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  page.on("response", (response) => { if (response.status() >= 400) watched.push(`${response.status()} ${new URL(response.url()).pathname}`); });
  page.on("pageerror", (error) => watched.push(`pageerror: ${error.message}`));
  page.on("console", (message) => { if (["error", "warning"].includes(message.type()) && !slowFrame(message)) watched.push(`${message.type()}: ${message.text()}`); });
  return page;
}

async function openPage(browser, contextOptions, watched) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, ...contextOptions });
  return { context, page: await newWatchedPage(context, watched) };
}

// Opens the saved workspace "Alpha" and waits for its live panes.
async function openWorkspace(page, origin, panes = 2) {
  await page.goto(`${origin}/workspace?engine=unified-dev#name=Alpha`);
  await page.locator(".ws-landing__open, .ws-workspace-header").first().waitFor();
  if (await page.locator(".ws-landing__open").isVisible()) await page.locator(".ws-landing__open").click();
  await page.waitForFunction((count) => document.querySelectorAll('.ws-cell[data-ws-state="live"] .persea-unified-scroll .xterm-rows').length === count, panes);
  await page.locator("button.ws-workspace-agents").waitFor({ state: "visible" });
}

async function openStandalone(page, origin) {
  await page.goto(origin);
  await page.locator("#dashboard-sessions .session-card", { hasText: "s1" }).locator("a.session-open-action").first().click();
  await page.waitForFunction(() => location.pathname === "/terminal");
  await page.locator(".xterm-rows").first().waitFor();
  await page.waitForFunction(() => /Live/i.test(document.querySelector(".persea-unified-connection")?.textContent || "")
    || document.querySelector(".persea-unified-tag__dot")?.dataset.state === "live"
    || document.querySelector(".persea-unified-quick-actions") !== null);
}

async function openQuickShell(page, button) {
  await page.locator(button).click();
  await page.locator('.persea-quick-shell[data-open="true"]').waitFor({ state: "visible" });
  await page.locator(".persea-quick-shell__pane:not([hidden]) .xterm-rows").waitFor();
}

// Holds the next answer from a path. It holds what was true when the request
// left, and arrives when the returned `release` is called.
async function holdNextAnswer(page, pathname) {
  let open; let sent; let arrived;
  const opened = new Promise((done) => { open = done; });
  const asked = new Promise((done) => { sent = done; });
  const delivered = new Promise((done) => { arrived = done; });
  await page.route((url) => url.pathname === pathname, async (route) => {
    const response = await route.fetch();
    sent();
    await opened;
    await route.fulfill({ response }).catch(() => {});
    arrived();
  }, { times: 1 });
  return { asked, release: async () => { open(); await delivered; await page.waitForTimeout(300); } };
}

const holdNextInventory = (page) => holdNextAnswer(page, "/api/inventory");

module.exports = { agent, holdNextAnswer, holdNextInventory, launchBrowser, leaf, newWatchedPage, openPage, openQuickShell, openStandalone, openWorkspace, postControl, readState };
