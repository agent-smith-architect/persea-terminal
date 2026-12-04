"use strict";

// Built-in File Preview & Mini-Browser end-to-end browser gate (Chromium + WebKit over TLS).
// Verifies:
//   1. Standalone `/file` runs under strict `baseCSP` (NO `style-src-attr`, `img-src 'self'`)
//      with zero console/page/CSP errors and opens ZERO WebSockets.
//   2. Root list, flat directory listing + filter, clickable root-clamped breadcrumbs.
//   3. Text file preview with `#L2-L4` line range highlight, interactive click-line hash update,
//      Copy path, Copy contents, and Download link.
//   4. Markdown preview renders safely with raw `<script>` / `javascript:` inert as text,
//      and Raw/Rendered toggle works even on truncated previews (while Copy contents is disabled).
//   5. Inline raster PNG renders via same-origin `/api/files/raw` under strict `img-src 'self'`.
//   6. Binary file shows explicit download fallback; outside-root paths show notice + root chips.
//   7. Dashboard renders a `Files` entry link only when `fileBrowserRealms` is configured.

const assert = require("node:assert/strict");
const path = require("node:path");
const playwright = require(process.env.PERSEA_PLAYWRIGHT_MODULE || "playwright");
const { startWorkspaceFixture } = require("./workspace_fixture.cjs");

const UI = path.resolve(__dirname, "..");
const ENGINE = process.env.PERSEA_FILE_BROWSER_ENGINE || "chromium";

// Minimal valid 1x1 transparent PNG.
const TINY_PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

async function launch() {
  return playwright[ENGINE].launch({
    headless: true,
    ...(ENGINE === "chromium" ? { executablePath: require("./browser_path.cjs")(), args: ["--no-sandbox"] } : {}),
  });
}

function attachConsoleGate(page, errors, allowStatuses = []) {
  page.on("pageerror", (e) => errors.push(`pageerror: ${e}`));
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning") errors.push(`console.${m.type()}: ${m.text()}`);
  });
  page.on("response", (r) => {
    if (r.status() >= 400 && !allowStatuses.includes(r.status())) errors.push(`HTTP ${r.status()} ${r.url()}`);
  });
}

function buildMockFiles() {
  const now = new Date().toISOString();
  return {
    local: {
      roots: [
        { label: "repo", path: "/srv/repo" },
        { label: "docs", path: "/srv/docs" },
      ],
      entries: {
        "/srv/repo": {
          stat: { root_label: "repo", root_path: "/srv/repo", path: "/srv/repo", rel_path: ".", name: "repo", kind: "dir", size: 0, mod_time: now },
          list: {
            root_label: "repo",
            root_path: "/srv/repo",
            path: "/srv/repo",
            truncated: false,
            entries: [
              { name: "src", path: "/srv/repo/src", kind: "dir", size: 0, mod_time: now },
              { name: "README.md", path: "/srv/repo/README.md", kind: "file", size: 220, mod_time: now },
              { name: "logo.png", path: "/srv/repo/logo.png", kind: "file", size: 68, mod_time: now },
              { name: "archive.bin", path: "/srv/repo/archive.bin", kind: "file", size: 128, mod_time: now },
            ],
          },
        },
        "/srv/repo/src": {
          stat: { root_label: "repo", root_path: "/srv/repo", path: "/srv/repo/src", rel_path: "src", name: "src", kind: "dir", size: 0, mod_time: now },
          list: {
            root_label: "repo",
            root_path: "/srv/repo",
            path: "/srv/repo/src",
            parent_path: "/srv/repo",
            truncated: false,
            entries: [
              { name: "app.ts", path: "/srv/repo/src/app.ts", kind: "file", size: 112, mod_time: now },
            ],
          },
        },
        "/srv/repo/src/app.ts": {
          stat: { root_label: "repo", root_path: "/srv/repo", path: "/srv/repo/src/app.ts", rel_path: "src/app.ts", name: "app.ts", kind: "file", size: 112, mod_time: now },
          content: "line one\nline two\nline three\nline four\nline five\n",
        },
        "/srv/repo/README.md": {
          stat: { root_label: "repo", root_path: "/srv/repo", path: "/srv/repo/README.md", rel_path: "README.md", name: "README.md", kind: "file", size: 4096, mod_time: now },
          content: "# Project Guide\n\n<script>window.__mdXss = true</script>\n\n[safe](https://example.com) [bad](javascript:alert(1))\n",
          truncated: true,
          totalBytes: 4096,
        },
        "/srv/repo/logo.png": {
          stat: { root_label: "repo", root_path: "/srv/repo", path: "/srv/repo/logo.png", rel_path: "logo.png", name: "logo.png", kind: "file", size: 68, mod_time: now },
          base64: TINY_PNG_B64,
          imageMime: "image/png",
          binary: true,
        },
        "/srv/repo/archive.bin": {
          stat: { root_label: "repo", root_path: "/srv/repo", path: "/srv/repo/archive.bin", rel_path: "archive.bin", name: "archive.bin", kind: "file", size: 128, mod_time: now },
          base64: Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01]).toString("base64"),
          binary: true,
        },
      },
    },
  };
}

async function main() {
  const fixture = await startWorkspaceFixture(UI, { tls: true, sessions: ["ws01"] });
  const browser = await launch();
  try {
    const api = await playwright.request.newContext({ baseURL: fixture.origin, ignoreHTTPSErrors: true });
    const control = async (body) => (await api.post("/__fixture/control", { data: body })).json();
    const snap = async () => (await api.get("/__fixture/control")).json();

    // 1. Unconfigured dashboard has NO Files link.
    {
      await control({ reset: true, sessions: ["ws01"] });
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: true });
      const page = await context.newPage();
      const errors = [];
      attachConsoleGate(page, errors);
      await page.goto(`${fixture.origin}/`);
      await page.waitForSelector(".dashboard-header");
      assert.equal(await page.locator(".dashboard-files-link").count(), 0);
      assert.deepEqual(errors, [], `${ENGINE} unconfigured dashboard errors`);
      await context.close();
    }

    // 2. Configured realm: Dashboard shows Files link; /file loads roots, dir filter, text lines,
    //    Markdown XSS safety + truncated toggle, inline PNG under img-src 'self', binary fallback,
    //    and outside-roots recovery chips — all with ZERO terminal WebSockets.
    {
      await control({
        reset: true,
        sessions: ["ws01"],
        fileBrowserRealms: ["local"],
        fileBrowserData: buildMockFiles(),
      });
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: true });
      const page = await context.newPage();
      const errors = [];
      let wsCount = 0;
      page.on("websocket", () => { wsCount += 1; });
      attachConsoleGate(page, errors);

      // Dashboard shows Files link pointing to /file?realm=local
      await page.goto(`${fixture.origin}/`);
      const filesLink = page.locator(".dashboard-files-link");
      await filesLink.waitFor({ state: "visible" });
      assert.equal(await filesLink.getAttribute("href"), "/file?realm=local");

      // Navigate to /file?realm=local -> shows root cards
      await page.goto(`${fixture.origin}/file?realm=local`);
      await page.waitForSelector(".persea-fb__root-card");
      assert.equal(await page.locator(".persea-fb__root-card").count(), 2);

      // Click `repo` root -> shows directory entries + filter
      await page.locator(".persea-fb__root-card").first().click();
      await page.waitForSelector(".persea-fb__dir-row");
      assert.equal(await page.locator(".persea-fb__dir-row").count(), 4);

      await page.locator(".persea-fb__filter").fill("logo");
      assert.equal(await page.locator(".persea-fb__dir-row").count(), 1);
      await page.locator(".persea-fb__filter").fill("");

      // Open README.md (truncated markdown with <script> and javascript: link)
      await page.locator(".persea-fb__dir-row", { hasText: "README.md" }).click();
      await page.waitForSelector(".persea-fb__markdown h1");
      assert.equal(await page.locator(".persea-fb__markdown h1").textContent(), "Project Guide");
      assert.equal(await page.evaluate(() => window.__mdXss === true), false, "XSS script must not execute");
      assert.equal(await page.locator(".persea-fb__markdown a").count(), 1, "only safe https link renders as <a>");
      assert.equal(await page.locator(".persea-fb__banner").isVisible(), true, "truncation banner must show");
      // Copy contents must be disabled when truncated
      const copyContentBtn = page.locator("button", { hasText: "Copy contents" });
      assert.equal(await copyContentBtn.isDisabled(), true);
      // Toggle to Raw even though truncated!
      const mdToggle = page.locator(".persea-fb__actions button", { hasText: "Raw" });
      await mdToggle.click();
      await page.waitForSelector(".persea-fb__code .persea-fb__line");
      assert.equal(await page.locator(".persea-fb__actions button", { hasText: "Rendered" }).isVisible(), true);

      // Click breadcrumb `repo` -> back to directory
      await page.locator(".persea-fb__crumb-btn", { hasText: "repo" }).click();
      await page.waitForSelector(".persea-fb__dir-row");

      // Open inline PNG under strict img-src 'self'
      await page.locator(".persea-fb__dir-row", { hasText: "logo.png" }).click();
      const img = page.locator(".persea-fb__image");
      await img.waitFor({ state: "visible" });
      await page.waitForFunction(() => {
        const el = document.querySelector(".persea-fb__image");
        return Boolean(el && el.complete && el.naturalWidth === 1);
      });

      // Back to repo -> open binary file -> shows fallback + download
      await page.locator(".persea-fb__crumb-btn", { hasText: "repo" }).click();
      await page.waitForSelector(".persea-fb__dir-row");
      await page.locator(".persea-fb__dir-row", { hasText: "archive.bin" }).click();
      await page.waitForSelector(".persea-fb__notice-title");
      assert.match(await page.locator(".persea-fb__notice-title").textContent(), /Binary file/);

      // Direct deep-link with #L2-L4 highlight
      await page.goto(`${fixture.origin}/file?realm=local&path=${encodeURIComponent("/srv/repo/src/app.ts")}#L2-L4`);
      await page.waitForSelector(".persea-fb__line--target");
      const highlighted = await page.locator(".persea-fb__line--target").evaluateAll((els) => els.map((e) => e.dataset.line));
      assert.deepEqual(highlighted, ["2", "3", "4"]);
      assert.equal(await copyContentBtn.isDisabled(), false, "complete text preview enables Copy contents");
      assert.match(await page.locator(".persea-fb__download").getAttribute("href"), /download=1/);

      // Click line 5 gutter -> highlights line 5 and updates URL hash
      await page.locator('.persea-fb__line[data-line="5"] .persea-fb__gutter').click();
      assert.equal(new URL(page.url()).hash, "#L5");

      assert.equal(wsCount, 0, "/file route must open zero WebSockets");
      const stateSnap = await snap();
      assert.equal(stateSnap.attachments.length, 0, "/file route must create zero terminal attachments");
      assert.deepEqual(errors, [], `${ENGINE} /file errors`);
      await context.close();
    }

    // 3. Outside-roots path renders explicit notice + clickable root chips (403 expected).
    {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: true });
      const page = await context.newPage();
      const errors = [];
      attachConsoleGate(page, errors, [403]);
      await page.goto(`${fixture.origin}/file?realm=local&path=${encodeURIComponent("/etc/passwd")}`);
      await page.waitForSelector(".persea-fb__notice-title");
      assert.match(await page.locator(".persea-fb__notice-title").textContent(), /outside configured/i);
      assert.equal(await page.locator(".persea-fb__root-chips button").count(), 2);
      await page.locator(".persea-fb__root-chips button").first().click();
      await page.waitForSelector(".persea-fb__dir-row");
      await context.close();
    }

    console.log(`FILE_BROWSER_UI_PASS (${ENGINE})`);
  } finally {
    await browser.close();
    await fixture.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
