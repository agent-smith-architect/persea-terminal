"use strict";

// Built-in File Preview & Mini-Browser end-to-end browser gate (Chromium + WebKit over TLS).
// Verifies:
//   1. Standalone `/file` runs under strict `baseCSP` (NO `style-src-attr`, `img-src 'self'`)
//      with zero console/page/CSP errors and opens ZERO WebSockets.
//   2. Root list, flat directory listing + filter, clickable root-clamped breadcrumbs,
//      Back / Forward / Up navigation, and editable path bar jump (`:line`).
//   3. Syntax-highlighted code preview with `#L2-L4` range highlight, click-line hash update,
//      in-file Find (`Find`, Prev/Next, Escape without closing drawer), Copy path/contents, Download.
//   4. Markdown preview renders safely with raw `<script>` / `javascript:` inert as text,
//      syntax-highlighted fenced code blocks, clickable relative file links, and Raw/Rendered toggle.
//   5. CSV table toggle (`Table` / `Raw`), minified JSON `Pretty` / `Raw` toggle.
//   6. Inline raster PNG renders via same-origin `/api/files/raw` with dimensions + 100%/Fit zoom,
//      and inline PDF renders via `/api/files/raw?inline_pdf=1` + `Open PDF ↗` with zero CSP errors.
//   7. Binary file shows explicit download fallback immediately from `/api/files/stat` (zero raw fetch);
//      outside-root paths show notice + root chips.
//   8. Single Terminal & Desktop Workspace drawer isolation (zero RESIZE_REQUEST, zero lease drop,
//      focus/Escape discipline, opposite-half auto-docking) plus mobile touch targets (`>= 44px`),
//      16px inputs, Quick Actions `Browse files` tile, and 320px phone toolbar non-overflow.

const assert = require("node:assert/strict");
const path = require("node:path");
const playwright = require(process.env.PERSEA_PLAYWRIGHT_MODULE || "playwright");
const { startWorkspaceFixture } = require("./workspace_fixture.cjs");

const UI = path.resolve(__dirname, "..");
const ENGINE = process.env.PERSEA_FILE_BROWSER_ENGINE || "chromium";

// Minimal valid 1x1 transparent PNG.
const TINY_PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

// Minimal valid single-page PDF (%PDF-1.4).
const TINY_PDF_B64 = Buffer.from(
  "%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \ntrailer << /Size 4 /Root 1 0 R >>\nstartxref\n190\n%%EOF\n",
  "utf8",
).toString("base64");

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
  const tsCode = [
    "// Greeting helper",
    'export function greet(name: string): string {',
    '  const count = 42;',
    '  return `Hello ${name} (${count})`;',
    "}",
    "",
  ].join("\n");
  const largeLines = [
    "export const header = true;",
    "/* multi-line",
    "   block comment body",
    "*/",
  ];
  for (let i = 5; i <= 5000; i += 1) {
    if (i === 4995) {
      largeLines.push("export const marker4995 = 4995;");
    } else {
      largeLines.push(`export function fn${i}(x: number): number { return x + ${i}; }`);
    }
  }
  const largeTs = largeLines.join("\n") + "\n";
  const toolPy = "#!/usr/bin/env python3\ndef run_tool(x):\n    return x + 1\n";
  const rubyCode = "class Greeter\n  def greet(name)\n    \"Hello #{name}\"\n  end\nend\n";
  const csvData = 'name,role,score\n"Alice, A.",engineer,98\nBob,reviewer,91\n';
  const jsonData = '{"service":"preview","id":9007199254740993,"enabled":true,"limits":{"maxBytes":2097152,"formats":["png","webp","pdf","csv","json"]},"tags":["fast","safe","lightweight"]}';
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
              { name: "README.md", path: "/srv/repo/README.md", kind: "file", size: 280, mod_time: now },
              { name: "metrics.csv", path: "/srv/repo/metrics.csv", kind: "file", size: csvData.length, mod_time: now },
              { name: "config.json", path: "/srv/repo/config.json", kind: "file", size: jsonData.length, mod_time: now },
              { name: "logo.png", path: "/srv/repo/logo.png", kind: "file", size: 68, mod_time: now },
              { name: "spec.pdf", path: "/srv/repo/spec.pdf", kind: "file", size: 280, mod_time: now },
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
              { name: "app.ts", path: "/srv/repo/src/app.ts", kind: "file", size: tsCode.length, mod_time: now },
            ],
          },
        },
        "/srv/repo/src/app.ts": {
          stat: { root_label: "repo", root_path: "/srv/repo", path: "/srv/repo/src/app.ts", rel_path: "src/app.ts", name: "app.ts", kind: "file", size: tsCode.length, mod_time: now, sniffed_mime: "text/plain; charset=utf-8", is_binary: false },
          content: tsCode,
        },
        "/srv/repo/src/large.ts": {
          stat: { root_label: "repo", root_path: "/srv/repo", path: "/srv/repo/src/large.ts", rel_path: "src/large.ts", name: "large.ts", kind: "file", size: largeTs.length, mod_time: now, sniffed_mime: "text/plain; charset=utf-8", is_binary: false },
          content: largeTs,
        },
        "/srv/repo/tool": {
          stat: { root_label: "repo", root_path: "/srv/repo", path: "/srv/repo/tool", rel_path: "tool", name: "tool", kind: "file", size: toolPy.length, mod_time: now, sniffed_mime: "text/plain; charset=utf-8", is_binary: false },
          content: toolPy,
          syntaxLang: "python",
        },
        "/srv/repo/greeter.rb": {
          stat: { root_label: "repo", root_path: "/srv/repo", path: "/srv/repo/greeter.rb", rel_path: "greeter.rb", name: "greeter.rb", kind: "file", size: rubyCode.length, mod_time: now, sniffed_mime: "text/plain; charset=utf-8", is_binary: false },
          content: rubyCode,
        },
        "/srv/repo/README.md": {
          stat: { root_label: "repo", root_path: "/srv/repo", path: "/srv/repo/README.md", rel_path: "README.md", name: "README.md", kind: "file", size: 4096, mod_time: now, sniffed_mime: "text/plain; charset=utf-8", is_binary: false },
          content: "# Project Guide\n\nSee [app source](./src/app.ts#L3) for details.\n\n<script>window.__mdXss = true</script>\n\n[safe](https://example.com) [bad](javascript:alert(1))\n\n```ts\nconst ok = true;\n```\n",
          truncated: true,
          totalBytes: 4096,
        },
        "/srv/repo/metrics.csv": {
          stat: { root_label: "repo", root_path: "/srv/repo", path: "/srv/repo/metrics.csv", rel_path: "metrics.csv", name: "metrics.csv", kind: "file", size: csvData.length, mod_time: now, sniffed_mime: "text/plain; charset=utf-8", is_binary: false },
          content: csvData,
        },
        "/srv/repo/config.json": {
          stat: { root_label: "repo", root_path: "/srv/repo", path: "/srv/repo/config.json", rel_path: "config.json", name: "config.json", kind: "file", size: jsonData.length, mod_time: now, sniffed_mime: "text/plain; charset=utf-8", is_binary: false },
          content: jsonData,
        },
        "/srv/repo/logo.png": {
          stat: { root_label: "repo", root_path: "/srv/repo", path: "/srv/repo/logo.png", rel_path: "logo.png", name: "logo.png", kind: "file", size: 68, mod_time: now, sniffed_mime: "image/png", is_binary: true, max_inline_bytes: 25 * 1024 * 1024 },
          base64: TINY_PNG_B64,
          imageMime: "image/png",
          binary: true,
        },
        "/srv/repo/spec.pdf": {
          stat: { root_label: "repo", root_path: "/srv/repo", path: "/srv/repo/spec.pdf", rel_path: "spec.pdf", name: "spec.pdf", kind: "file", size: 280, mod_time: now, sniffed_mime: "application/pdf", is_binary: true, max_inline_bytes: 25 * 1024 * 1024 },
          base64: TINY_PDF_B64,
          pdfMime: "application/pdf",
          binary: true,
        },
        "/srv/repo/archive.bin": {
          stat: { root_label: "repo", root_path: "/srv/repo", path: "/srv/repo/archive.bin", rel_path: "archive.bin", name: "archive.bin", kind: "file", size: 128, mod_time: now, sniffed_mime: "application/octet-stream", is_binary: true },
          base64: Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01]).toString("base64"),
          binary: true,
        },
        "/srv/docs": {
          stat: { root_label: "docs", root_path: "/srv/docs", path: "/srv/docs", rel_path: ".", name: "docs", kind: "dir", size: 0, mod_time: now },
          list: {
            root_label: "docs",
            root_path: "/srv/docs",
            path: "/srv/docs",
            truncated: false,
            entries: [
              { name: "README.md", path: "/srv/docs/README.md", kind: "file", size: 64, mod_time: now },
            ],
          },
        },
        "/srv/docs/README.md": {
          stat: { root_label: "docs", root_path: "/srv/docs", path: "/srv/docs/README.md", rel_path: "README.md", name: "README.md", kind: "file", size: 64, mod_time: now, sniffed_mime: "text/plain; charset=utf-8", is_binary: false },
          content: "# Second Directory Guide\n\nLoaded after cd.\n",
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

    // 2. Configured realm: rich previews (syntax highlighting, Markdown relative links, CSV table,
    //    JSON pretty toggle, PNG dimensions + zoom, PDF inline + Open PDF, single-fetch binary),
    //    navigation (Back / Forward / Up / editable path jump), and in-file Find — ZERO WebSockets.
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

      // Dashboard shows Files link pointing to /file?realm=local with crisp stroke SVG icon
      await page.goto(`${fixture.origin}/`);
      const filesLink = page.locator(".dashboard-files-link");
      await filesLink.waitFor({ state: "visible" });
      assert.equal(await filesLink.getAttribute("href"), "/file?realm=local");
      assert.equal(await filesLink.locator("svg.persea-ui-icon--files").count(), 1, "Dashboard Files link should include shared stroke SVG icon");

      // Navigate to /file?realm=local -> shows collapsible explorer tree (no pastille root cards!)
      await page.goto(`${fixture.origin}/file?realm=local`);
      await page.waitForSelector('.persea-fb__tree[role="tree"] .persea-fb__tree-row[data-root="true"]');
      assert.equal(await page.locator(".persea-fb__root-card").count(), 0, "legacy root pastille cards should be replaced by expandable tree");
      assert.equal(await page.locator('.persea-fb__tree-row[data-root="true"]').count(), 2);
      assert.equal(await page.locator('.persea-fb__tree-row[data-root="true"]').first().getAttribute("aria-expanded"), "false");

      // Expand `repo` root inline -> shows 7 child rows + 2 root rows = 9 total tree rows; Up disabled at root.
      await page.locator('.persea-fb__tree-row[data-root="true"]').first().click();
      await page.waitForSelector('.persea-fb__tree-row[data-root="true"][aria-expanded="true"]');
      await page.waitForFunction(() => document.querySelectorAll(".persea-fb__dir-row").length === 9);
      assert.equal(await page.locator(".persea-fb__nav-up").isDisabled(), true, "Up disabled at root");
      assert.equal(await page.locator("nav.persea-fb__crumbs ol.persea-fb__crumb-list li").count(), 1, "breadcrumbs use semantic <nav><ol><li>");
      assert.equal(await page.locator('.persea-fb__tree-row[data-root="true"]').first().getAttribute("aria-level"), "1", "root treeitem has aria-level=1");
      assert.equal(await page.locator('.persea-fb__dir-row--file').first().getAttribute("aria-level"), "2", "child file treeitem has aria-level=2");

      // Refresh keeps expanded rows visible in place without blanking the tree.
      await page.locator(".persea-fb__tree-refresh").click();
      assert.equal(await page.locator(".persea-fb__dir-row").count(), 9, "tree refresh preserves visible expanded rows");

      // Expand second root `docs` concurrently -> both roots stay expanded together!
      await page.locator('.persea-fb__tree-row[data-root="true"]').nth(1).click();
      await page.waitForFunction(() => document.querySelectorAll('.persea-fb__tree-row[data-root="true"][aria-expanded="true"]').length === 2);
      await page.locator('.persea-fb__tree-row[data-root="true"]').nth(1).click();
      await page.waitForFunction(() => document.querySelectorAll(".persea-fb__dir-row").length === 9);

      // Ctrl+F in explorer tree focuses the filter; filtering keeps ancestor `repo` + `logo.png`; Escape clears it.
      await page.locator(".persea-fb__body").focus();
      await page.keyboard.press("Control+f");
      assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("persea-fb__filter")), true, "Ctrl+F in tree view should focus filter input");
      await page.locator(".persea-fb__filter").fill("logo");
      assert.equal(await page.locator(".persea-fb__dir-row").count(), 2, "filter keeps ancestor root + matching file");
      await page.keyboard.press("Escape");
      assert.equal(await page.locator(".persea-fb__filter").inputValue(), "", "Escape should clear non-empty tree filter");
      assert.equal(await page.locator(".persea-fb__dir-row").count(), 9);

      // Open README.md -> XSS safety, highlighted code fence, and ‹ Files restores expanded tree with zero list refetch!
      await page.locator(".persea-fb__dir-row", { hasText: "README.md" }).click();
      await page.waitForSelector(".persea-fb__markdown h1");
      assert.equal(await page.locator(".persea-fb__roots-btn").textContent(), "‹ Files");
      const listCallsBeforeBackToTree = (await snap()).requestsByPath["/api/files/list"] || 0;
      await page.locator(".persea-fb__roots-btn").click();
      await page.waitForSelector(".persea-fb__tree-panel:not([hidden])");
      assert.equal(await page.locator('.persea-fb__tree-row[data-root="true"]').first().getAttribute("aria-expanded"), "true", "‹ Files preserves expanded tree state");
      assert.equal((await snap()).requestsByPath["/api/files/list"] || 0, listCallsBeforeBackToTree, "‹ Files reuses cached tree without refetching");
      await page.locator(".persea-fb__dir-row", { hasText: "README.md" }).click();
      await page.waitForSelector(".persea-fb__markdown h1");
      assert.equal(await page.locator(".persea-fb__markdown h1").textContent(), "Project Guide");
      assert.equal(await page.evaluate(() => window.__mdXss === true), false, "XSS script must not execute");
      assert.equal(await page.locator(".persea-fb__markdown a").count(), 1, "only safe https link renders as <a>");
      assert.ok(await page.locator(".persea-md-pre .persea-tok-kw").count() >= 1, "fenced ts block should be syntax-highlighted");
      assert.equal(await page.locator(".persea-fb__banner").isVisible(), true, "truncation banner must show");
      const copyContentBtn = page.locator("button", { hasText: "Copy contents" });
      assert.equal(await copyContentBtn.isDisabled(), true);

      // Toggle Raw / Rendered on truncated markdown
      await page.locator(".persea-fb__view-toggle", { hasText: "Raw" }).click();
      await page.waitForSelector(".persea-fb__code .persea-fb__line");
      await page.locator(".persea-fb__view-toggle", { hasText: "Rendered" }).click();
      await page.waitForSelector(".persea-md-rel-link");

      // Click relative link `./src/app.ts#L3` -> navigates to app.ts with syntax highlighting + L3 highlighted!
      await page.locator(".persea-md-rel-link", { hasText: "app source" }).click();
      await page.waitForSelector('.persea-fb__line--target[data-line="3"]');
      assert.equal(await page.locator(".persea-fb__lang-badge").textContent(), "TypeScript");
      assert.ok(await page.locator(".persea-fb__code .persea-tok-kw").count() >= 3, "TypeScript keywords must highlight");
      assert.ok(await page.locator(".persea-fb__code .persea-tok-cmt").count() >= 1, "TypeScript comment must highlight");
      assert.ok(await page.locator(".persea-fb__code .persea-tok-num").count() >= 1, "TypeScript number must highlight");

      // Back -> README.md, Forward -> app.ts, Up -> /srv/repo/src
      await page.locator(".persea-fb__nav-back").click();
      await page.waitForSelector(".persea-fb__markdown h1");
      await page.locator(".persea-fb__nav-fwd").click();
      await page.waitForSelector('.persea-fb__line--target[data-line="3"]');
      await page.locator(".persea-fb__nav-up").click();
      await page.waitForSelector(".persea-fb__dir-row");
      assert.equal(await page.locator(".persea-fb__crumb-current").textContent(), "src");

      // Editable path jump bar: jump to /srv/repo/src/app.ts:4
      await page.locator(".persea-fb__edit-path-btn").click();
      const pathInput = page.locator(".persea-fb__path-input");
      await pathInput.waitFor({ state: "visible" });
      await pathInput.fill("/srv/repo/src/app.ts:4");
      await pathInput.press("Enter");
      await page.waitForSelector('.persea-fb__line--target[data-line="4"]');

      // In-file Find bar: search "count" -> finds 2 matches, Next steps to 2 / 2, Escape closes bar
      await page.locator(".persea-fb__find-btn").click();
      const findInput = page.locator(".persea-fb__find-input");
      await findInput.waitFor({ state: "visible" });
      await findInput.fill("count");
      assert.equal(await page.locator(".persea-fb__find-count").textContent(), "1 / 2");
      await page.locator(".persea-fb__find-next").click();
      assert.equal(await page.locator(".persea-fb__find-count").textContent(), "2 / 2");
      await findInput.press("Escape");
      assert.equal(await page.locator(".persea-fb__findbar").isVisible(), false);

      // CSV Table preview + Raw toggle
      await page.locator(".persea-fb__crumb-btn", { hasText: "repo" }).click();
      await page.waitForSelector(".persea-fb__dir-row");
      await page.locator(".persea-fb__dir-row", { hasText: "metrics.csv" }).click();
      await page.waitForSelector(".persea-fb__csv-table");
      assert.equal(await page.locator(".persea-fb__csv-table tbody tr").count(), 2);
      assert.equal(await page.locator(".persea-fb__csv-table tbody td").first().textContent(), "Alice, A.");
      await page.locator(".persea-fb__view-toggle", { hasText: "Raw" }).click();
      await page.waitForSelector(".persea-fb__code .persea-fb__line");

      // Minified JSON auto-pretty + lossless 64-bit ID + no bogus #L hash in Pretty + Raw toggle
      await page.locator(".persea-fb__crumb-btn", { hasText: "repo" }).click();
      await page.waitForSelector(".persea-fb__dir-row");
      await page.locator(".persea-fb__dir-row", { hasText: "config.json" }).click();
      await page.waitForSelector(".persea-fb__code .persea-tok-prop");
      assert.ok(await page.locator(".persea-fb__code .persea-fb__line").count() > 5, "minified JSON should open pretty-printed");
      assert.ok((await page.locator(".persea-fb__code").textContent()).includes("9007199254740993"), "Pretty JSON must preserve 64-bit IDs verbatim");
      await page.locator('.persea-fb__line[data-line="3"] .persea-fb__gutter').click();
      assert.equal(new URL(page.url()).hash, "", "clicking a Pretty JSON line must not emit a bogus raw #L hash");
      await page.locator(".persea-fb__view-toggle", { hasText: "Raw" }).click();
      assert.equal(await page.locator(".persea-fb__code .persea-fb__line").count(), 1, "Raw toggle should show single-line JSON");

      // Inline PNG: natural dimensions readout + 100% / Fit zoom toggle under strict img-src 'self'
      await page.locator(".persea-fb__crumb-btn", { hasText: "repo" }).click();
      await page.waitForSelector(".persea-fb__dir-row");
      await page.locator(".persea-fb__dir-row", { hasText: "logo.png" }).click();
      const img = page.locator(".persea-fb__image");
      await img.waitFor({ state: "visible" });
      await page.waitForFunction(() => {
        const el = document.querySelector(".persea-fb__image");
        return Boolean(el && el.complete && el.naturalWidth === 1);
      });
      assert.match(await page.locator(".persea-fb__image-meta").textContent(), /1 × 1/);
      await page.locator(".persea-fb__view-toggle", { hasText: "100%" }).click();
      assert.equal(await img.evaluate((el) => el.classList.contains("persea-fb__image--actual")), true);
      await page.locator(".persea-fb__view-toggle", { hasText: "Fit" }).click();
      assert.equal(await img.evaluate((el) => el.classList.contains("persea-fb__image--actual")), false);

      // Inline PDF: desktop mounts <iframe> + Open PDF ↗ with inline_pdf=1 and zero CSP errors
      await page.locator(".persea-fb__crumb-btn", { hasText: "repo" }).click();
      await page.waitForSelector(".persea-fb__dir-row");
      await page.locator(".persea-fb__dir-row", { hasText: "spec.pdf" }).click();
      await page.waitForSelector(".persea-fb__pdf-open");
      assert.match(await page.locator(".persea-fb__pdf-open").getAttribute("href"), /inline_pdf=1/);
      assert.equal(await page.locator(".persea-fb__pdf").count(), 1, "desktop PDF preview must mount inline iframe");
      assert.match(await page.locator(".persea-fb__pdf").getAttribute("src"), /inline_pdf=1/);

      // Single-fetch binary: archive.bin renders Binary notice without hitting /api/files/raw!
      await page.locator(".persea-fb__crumb-btn", { hasText: "repo" }).click();
      await page.waitForSelector(".persea-fb__dir-row");
      const rawCallsBeforeBin = (await snap()).requestsByPath["/api/files/raw"] || 0;
      await page.locator(".persea-fb__dir-row", { hasText: "archive.bin" }).click();
      await page.waitForSelector(".persea-fb__notice-title");
      assert.match(await page.locator(".persea-fb__notice-title").textContent(), /Binary file/);
      const rawCallsAfterBin = (await snap()).requestsByPath["/api/files/raw"] || 0;
      assert.equal(rawCallsAfterBin, rawCallsBeforeBin, "binary file stat must skip wasted /api/files/raw fetch");

      // Direct deep-link with #L2-L4 highlight + document-level Ctrl+F + click line 5 gutter + Up -> Back restores L5!
      await page.goto(`${fixture.origin}/file?realm=local&path=${encodeURIComponent("/srv/repo/src/app.ts")}#L2-L4`);
      await page.waitForSelector(".persea-fb__line--target");
      const highlighted = await page.locator(".persea-fb__line--target").evaluateAll((els) => els.map((e) => e.dataset.line));
      assert.deepEqual(highlighted, ["2", "3", "4"]);
      assert.equal(await copyContentBtn.isDisabled(), false, "complete text preview enables Copy contents");
      assert.match(await page.locator(".persea-fb__download").getAttribute("href"), /download=1/);
      await page.keyboard.press("Control+f");
      assert.equal(await page.locator(".persea-fb__findbar").isVisible(), true, "Ctrl+F on standalone /file must open Find even when focus is on body");
      await page.keyboard.press("Escape");
      assert.equal(await page.locator(".persea-fb__findbar").isVisible(), false);
      await page.locator('.persea-fb__line[data-line="5"] .persea-fb__gutter').click();
      assert.equal(new URL(page.url()).hash, "#L5");
      await page.locator(".persea-fb__nav-up").click();
      await page.waitForSelector(".persea-fb__dir-row");
      await page.locator(".persea-fb__nav-back").click();
      await page.waitForSelector('.persea-fb__line--target[data-line="5"]');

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

    // 4. Single Terminal in-place resizable file preview drawer + Find Escape isolation.
    {
      await control({
        reset: true,
        sessions: ["ws01", "ws02"],
        fileBrowserRealms: ["local"],
        fileBrowserData: buildMockFiles(),
      });
      const inv = await (await api.get("/api/inventory")).json();
      const s0 = inv.realms[0].servers[0].sessions[0];
      const snap0 = await snap();
      const termHash = new URLSearchParams({
        handle: s0.handles.control,
        mode: "control",
        history: "1000",
        name: s0.name,
        draft_scope: snap0.sessions[0].draftScope,
        engine: "unified-dev",
      });

      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: true });
      const page = await context.newPage();
      const errors = [];
      let popups = 0;
      page.on("popup", () => { popups += 1; });
      attachConsoleGate(page, errors);

      await page.goto(`${fixture.origin}/terminal?engine=unified-dev#${termHash}`);
      await page.waitForSelector(".xterm-rows");
      await page.locator(".persea-unified-files").waitFor({ state: "visible" });
      // Output written before the terminal is live reaches nobody.
      await page.waitForSelector(".persea-unified-tag [data-state='live']", { state: "attached" });

      await control({ session: "ws01", writeLive: "open /srv/repo/src/app.ts:2 now\r\n" });
      await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent?.includes("/srv/repo/src/app.ts:2"));

      const beforeSnap = await snap();
      const beforeResizes = beforeSnap.attachments.reduce((acc, a) => acc + a.resizes, 0);
      const beforeRect = await page.locator(".xterm-screen").boundingBox();

      const clickPt = await page.evaluate(() => {
        const rows = [...document.querySelectorAll(".xterm-rows > div")];
        const rowEl = rows.find((el) => (el.textContent || "").includes("/srv/repo/src/app.ts:2"));
        if (!rowEl) return null;
        const r = rowEl.getBoundingClientRect();
        const screen = document.querySelector(".xterm-screen").getBoundingClientRect();
        const cellW = screen.width / 80;
        const idx = (rowEl.textContent || "").indexOf("/srv/repo/src/app.ts:2");
        return { x: r.left + (idx + 6) * cellW, y: r.top + r.height / 2 };
      });
      assert.ok(clickPt, "expected printed Unix path row in xterm");

      await page.keyboard.down("Control");
      await page.mouse.move(clickPt.x, clickPt.y);
      await page.mouse.down();
      await page.mouse.up();
      await page.keyboard.up("Control");

      const drawer = page.locator(".persea-file-drawer");
      await drawer.waitFor({ state: "visible" });
      await page.waitForSelector('.persea-file-drawer .persea-fb__line--target[data-line="2"]');
      assert.equal(popups, 0, "built-in realm path must open in-place drawer, not a popup");
      assert.equal(
        await page.locator(".persea-file-drawer__ext").getAttribute("href"),
        "/file?realm=local&path=%2Fsrv%2Frepo%2Fsrc%2Fapp.ts#L2",
      );

      const afterOpenRect = await page.locator(".xterm-screen").boundingBox();
      assert.equal(Math.round(afterOpenRect.width), Math.round(beforeRect.width), "terminal width must not change when drawer opens");
      assert.equal(Math.round(afterOpenRect.height), Math.round(beforeRect.height), "terminal height must not change when drawer opens");
      assert.equal(
        await page.evaluate(() => Boolean(document.querySelector(".persea-file-drawer")?.parentElement === document.body)),
        true,
        "drawer must mount on document.body, never inside terminal shell",
      );

      // Escape while Find bar is open closes ONLY the Find bar, keeping drawer open!
      await page.locator(".persea-file-drawer .persea-fb__find-btn").click();
      await page.locator(".persea-file-drawer .persea-fb__find-input").fill("greet");
      await page.keyboard.press("Escape");
      assert.equal(await page.locator(".persea-file-drawer .persea-fb__findbar").isVisible(), false, "first Escape closes Find bar");
      assert.equal(await drawer.isVisible(), true, "drawer stays open when Escape dismisses Find bar");

      // Escape while terminal focused reaches terminal and keeps drawer open!
      await page.locator(".xterm-helper-textarea").focus();
      const inputsBeforeEsc = (await snap()).attachments[0].inputs.length;
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.querySelector(".persea-file-drawer")?.dataset.open === "true");
      await page.waitForTimeout(100);
      const afterEscSnap = await snap();
      assert.equal(await drawer.isVisible(), true, "Escape while terminal focused must NOT close drawer");
      assert.ok(afterEscSnap.attachments[0].inputs.length > inputsBeforeEsc, "Escape must reach terminal when terminal focused");

      // Width presets (70%) & Flip side (right -> left) & Drag resize
      await page.locator('.persea-file-drawer__preset[data-width-pct="70"]').click();
      const box70 = await drawer.boundingBox();
      assert.ok(Math.abs(box70.width - 1280 * 0.7) <= 6, `70% width preset expected ~896px, got ${box70.width}`);

      await page.locator(".persea-file-drawer__flip").click();
      assert.equal(await drawer.getAttribute("data-side"), "left");
      await page.waitForFunction(() => {
        const el = document.querySelector(".persea-file-drawer");
        return Boolean(el && getComputedStyle(el).transform === "none" && el.getAnimations().length === 0);
      });
      const boxLeft = await drawer.boundingBox();
      assert.ok(boxLeft.x <= 2, `flipped left drawer should dock at x=0, got ${boxLeft.x}`);

      const handleBox = await page.locator(".persea-file-drawer__resize").boundingBox();
      await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + 120);
      await page.mouse.down();
      await page.mouse.move(640, handleBox.y + 120, { steps: 4 });
      await page.mouse.up();
      const boxDragged = await drawer.boundingBox();
      assert.ok(Math.abs(boxDragged.width - 640) <= 24, `dragged drawer width expected ~640px, got ${boxDragged.width}`);

      // Breadcrumb browsing inside drawer updates Open ↗ link dynamically
      await page.locator(".persea-file-drawer .persea-fb__crumb-btn", { hasText: "repo" }).click();
      await page.waitForSelector(".persea-file-drawer .persea-fb__dir-row");
      await page.locator(".persea-file-drawer .persea-fb__dir-row", { hasText: "README.md" }).click();
      await page.waitForSelector(".persea-file-drawer .persea-fb__markdown h1");
      assert.equal(
        await page.locator(".persea-file-drawer__ext").getAttribute("href"),
        "/file?realm=local&path=%2Fsrv%2Frepo%2FREADME.md",
      );

      // Escape while focused INSIDE drawer (with Find closed) closes drawer cleanly
      await page.locator(".persea-file-drawer .persea-fb__body").focus();
      await page.keyboard.press("Escape");
      await drawer.waitFor({ state: "hidden" });

      const finalSnap = await snap();
      const afterResizes = finalSnap.attachments.reduce((acc, a) => acc + a.resizes, 0);
      assert.equal(afterResizes, beforeResizes, "drawer must cause ZERO RESIZE_REQUEST frames");
      assert.equal(finalSnap.attachments.filter((a) => a.live).length, 1, "terminal attachment must stay live");
      assert.deepEqual(errors, [], `${ENGINE} single-terminal drawer errors`);
      await context.close();
    }

    // 5. Mobile phone ergonomics (320px toolbar non-overflow + Quick Actions Browse files tile +
    //    >= 44px touch targets + 16px input font-size preventing iOS Safari zoom).
    {
      await control({
        reset: true,
        sessions: ["ws01"],
        fileBrowserRealms: ["local"],
        fileBrowserData: buildMockFiles(),
      });
      const inv = await (await api.get("/api/inventory")).json();
      const s0 = inv.realms[0].servers[0].sessions[0];
      const snap0 = await snap();
      const termHash = new URLSearchParams({
        handle: s0.handles.control,
        mode: "control",
        history: "1000",
        name: s0.name,
        draft_scope: snap0.sessions[0].draftScope,
        engine: "unified-dev",
      });

      const context = await browser.newContext({
        viewport: { width: 320, height: 640 },
        hasTouch: true,
        isMobile: true,
        ignoreHTTPSErrors: true,
      });
      const page = await context.newPage();
      const errors = [];
      attachConsoleGate(page, errors);

      await page.goto(`${fixture.origin}/terminal?engine=unified-dev#${termHash}`);
      await page.waitForSelector(".xterm-rows");

      // At 320px coarse phone width, toolbar must NOT overflow horizontally!
      const overflow320 = await page.evaluate(() => {
        const tb = document.querySelector(".persea-unified-toolbar");
        return {
          docOverflow: document.documentElement.scrollWidth > window.innerWidth,
          tbOverflow: tb ? tb.scrollWidth > tb.clientWidth + 1 : false,
        };
      });
      assert.equal(overflow320.docOverflow, false, "320px phone terminal page must not overflow horizontally");
      assert.equal(overflow320.tbOverflow, false, "320px phone toolbar must stay within budget");

      // Open Quick Actions (⋯) -> Browse files tile opens full-screen drawer!
      await page.locator(".persea-unified-quick-actions").click();
      const browseTile = page.locator(".persea-unified-sheet__browse-files");
      await browseTile.waitFor({ state: "visible" });
      await browseTile.click();

      const drawer = page.locator(".persea-file-drawer");
      await drawer.waitFor({ state: "visible" });
      await page.waitForSelector('.persea-file-drawer .persea-fb__tree-row[data-root="true"]');
      await page.locator('.persea-file-drawer .persea-fb__tree-row[data-root="true"]').first().click();
      await page.waitForSelector('.persea-file-drawer .persea-fb__tree-row[data-root="true"][aria-expanded="true"]');
      await page.waitForSelector(".persea-file-drawer .persea-fb__dir-row--file");

      // Verify full-width mobile sheet, >= 44px touch targets, and 16px filter input (no iOS zoom).
      const mobileMetrics = await page.evaluate(() => {
        const drawerBox = document.querySelector(".persea-file-drawer").getBoundingClientRect();
        const closeBox = document.querySelector(".persea-file-drawer__close").getBoundingClientRect();
        const rowBox = document.querySelector(".persea-file-drawer .persea-fb__dir-row").getBoundingClientRect();
        const filterEl = document.querySelector(".persea-file-drawer .persea-fb__filter");
        const filterFontPx = Number.parseFloat(getComputedStyle(filterEl).fontSize);
        return {
          drawerW: Math.round(drawerBox.width),
          closeH: closeBox.height,
          closeW: closeBox.width,
          closeLeft: closeBox.left,
          closeRight: closeBox.right,
          rowH: rowBox.height,
          filterFontPx,
        };
      });
      assert.equal(mobileMetrics.drawerW, 320, "mobile drawer must fill phone width");
      assert.ok(mobileMetrics.closeH >= 43.5 && mobileMetrics.closeW >= 43.5, `mobile close button must be >=44px, got ${mobileMetrics.closeW}x${mobileMetrics.closeH}`);
      assert.ok(mobileMetrics.closeLeft >= 0 && mobileMetrics.closeRight <= 320.5, `mobile close button must stay visible inside 320px viewport, got [${mobileMetrics.closeLeft}, ${mobileMetrics.closeRight}]`);
      assert.ok(mobileMetrics.rowH >= 43.5, `mobile dir row must be >=44px tall, got ${mobileMetrics.rowH}`);
      assert.ok(mobileMetrics.filterFontPx >= 16, `mobile filter input must be >=16px to prevent iOS zoom, got ${mobileMetrics.filterFontPx}`);

      // Open README.md on mobile -> verify ‹ Files button stays visible inside 320px topbar AND action strip never clips/overlaps!
      await page.locator(".persea-file-drawer .persea-fb__dir-row", { hasText: "README.md" }).click();
      await page.waitForSelector(".persea-file-drawer .persea-fb__markdown h1");
      const rootsBtn320 = await page.evaluate(() => {
        const btn = document.querySelector(".persea-file-drawer .persea-fb__roots-btn");
        if (!btn) return null;
        const r = btn.getBoundingClientRect();
        return { text: btn.textContent, left: r.left, right: r.right, width: r.width, height: r.height };
      });
      assert.ok(rootsBtn320 && rootsBtn320.text === "‹ Files", `expected ‹ Files button on mobile doc view, got ${JSON.stringify(rootsBtn320)}`);
      assert.ok(rootsBtn320.left >= 0 && rootsBtn320.right <= 320.5, `‹ Files button must not clip at 320px, got ${JSON.stringify(rootsBtn320)}`);
      const actionLayout = await page.evaluate(() => {
        const items = [...document.querySelectorAll(".persea-file-drawer .persea-fb__actions > *")]
          .filter((el) => getComputedStyle(el).display !== "none");
        const clipped = [];
        const overlaps = [];
        let prevRight = -Infinity;
        for (const el of items) {
          const r = el.getBoundingClientRect();
          if (el.scrollWidth > el.clientWidth + 2) {
            clipped.push({ text: el.textContent, scrollW: el.scrollWidth, clientW: el.clientWidth });
          }
          if (r.left < prevRight - 1) {
            overlaps.push({ text: el.textContent, left: r.left, prevRight });
          }
          prevRight = r.right;
        }
        return { count: items.length, clipped, overlaps };
      });
      assert.ok(actionLayout.count >= 5, `expected file action buttons on mobile, got ${actionLayout.count}`);
      assert.deepEqual(actionLayout.clipped, [], `mobile action strip buttons must not clip text: ${JSON.stringify(actionLayout.clipped)}`);
      assert.deepEqual(actionLayout.overlaps, [], `mobile action strip buttons must not overlap: ${JSON.stringify(actionLayout.overlaps)}`);
      assert.deepEqual(errors, [], `${ENGINE} mobile drawer errors`);
      await context.close();
    }

    // 6. 2-pane Desktop Workspace auto-docking opposite clicked pane + header Files toggle + phone full-screen sheet.
    {
      await control({
        reset: true,
        sessions: ["ws01", "ws02"],
        fileBrowserRealms: ["local"],
        fileBrowserData: buildMockFiles(),
        workspace: {
          name: "Pair",
          tree: {
            kind: "split",
            direction: "row",
            weights: [50, 50],
            children: [
              { kind: "leaf", session: { realm: "local", server: "private", name: "ws01" }, on_missing: "offer" },
              { kind: "leaf", session: { realm: "local", server: "private", name: "ws02" }, on_missing: "offer" },
            ],
          },
        },
      });
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: true });
      const page = await context.newPage();
      const errors = [];
      attachConsoleGate(page, errors);

      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=Pair`);
      await page.locator(".ws-landing__open").click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      await page.locator(".ws-workspace-files").waitFor({ state: "visible" });

      await control({ session: "ws01", writeLive: "left /srv/repo/src/app.ts:3\r\n" });
      await control({ session: "ws02", writeLive: "right /srv/repo/README.md\r\n" });
      await page.waitForFunction(() => {
        const rows = [...document.querySelectorAll(".ws-cell .xterm-rows")].map((el) => el.textContent || "");
        return rows.some((t) => t.includes("/srv/repo/src/app.ts:3")) && rows.some((t) => t.includes("/srv/repo/README.md"));
      });

      const beforeWsResizes = (await snap()).attachments.reduce((acc, a) => acc + a.resizes, 0);

      const leftPt = await page.evaluate(() => {
        const cell = document.querySelectorAll(".ws-cell")[0];
        const rowEl = [...cell.querySelectorAll(".xterm-rows > div")].find((el) => (el.textContent || "").includes("/srv/repo/src/app.ts:3"));
        if (!rowEl) return null;
        const r = rowEl.getBoundingClientRect();
        const screen = cell.querySelector(".xterm-screen").getBoundingClientRect();
        const cellW = screen.width / 80;
        const idx = (rowEl.textContent || "").indexOf("/srv/repo/src/app.ts:3");
        return { x: r.left + (idx + 6) * cellW, y: r.top + r.height / 2 };
      });
      assert.ok(leftPt, "expected path in left workspace pane");
      await page.keyboard.down("Control");
      await page.mouse.move(leftPt.x, leftPt.y);
      await page.mouse.down();
      await page.mouse.up();
      await page.keyboard.up("Control");

      const drawer = page.locator(".persea-file-drawer");
      await drawer.waitFor({ state: "visible" });
      assert.equal(await drawer.getAttribute("data-side"), "right", "clicking left pane should auto-dock drawer on right");
      assert.equal(await page.locator(".ws-workspace-files").getAttribute("aria-pressed"), "true");
      assert.equal(await page.locator(".ws-cell .persea-file-drawer").count(), 0, "drawer must NEVER mount inside .ws-cell");
      assert.equal(await page.locator(".ws-cell .persea-unified-files").count(), 0, "workspace cells must not duplicate per-pane Files button");

      await page.locator(".ws-workspace-files").click();
      await drawer.waitFor({ state: "hidden" });

      const rightPt = await page.evaluate(() => {
        const cell = document.querySelectorAll(".ws-cell")[1];
        const rowEl = [...cell.querySelectorAll(".xterm-rows > div")].find((el) => (el.textContent || "").includes("/srv/repo/README.md"));
        if (!rowEl) return null;
        const r = rowEl.getBoundingClientRect();
        const screen = cell.querySelector(".xterm-screen").getBoundingClientRect();
        const cellW = screen.width / 80;
        const idx = (rowEl.textContent || "").indexOf("/srv/repo/README.md");
        return { x: r.left + (idx + 6) * cellW, y: r.top + r.height / 2 };
      });
      assert.ok(rightPt, "expected path in right workspace pane");
      await page.keyboard.down("Control");
      await page.mouse.move(rightPt.x, rightPt.y);
      await page.mouse.down();
      await page.mouse.up();
      await page.keyboard.up("Control");

      await drawer.waitFor({ state: "visible" });
      assert.equal(await drawer.getAttribute("data-side"), "left", "clicking right pane should auto-dock drawer on left");

      await page.setViewportSize({ width: 390, height: 844 });
      const phoneBox = await drawer.boundingBox();
      assert.equal(Math.round(phoneBox.width), 390, "mobile viewport must render full-width drawer sheet");

      const afterWsResizes = (await snap()).attachments.reduce((acc, a) => acc + a.resizes, 0);
      assert.equal(afterWsResizes, beforeWsResizes, "workspace drawer must cause ZERO RESIZE_REQUEST frames");
      assert.deepEqual(errors, [], `${ENGINE} workspace drawer errors`);
      await context.close();
    }

    // 7. Stat-verified relative file paths in terminal output:
    //    - Unverified direct `/terminal` fragment CANNOT install a relative-link base;
    //    - Verified Dashboard -> `/terminal` arrival resolves relative paths (src/app.ts:2, README.md) via /api/files/stat;
    //    - Missing relative paths (src/missing.ts) stay unhighlighted after 404 and cache the miss;
    //    - Prose/domain false positives (example.io, and/or, HTTP/1.1, yes/no/maybe) make ZERO /api/files/stat requests;
    //    - Explicit click after `cd` (/srv/repo -> /srv/docs) refreshes aged panePath even when README.md exists in both directories;
    //    - Explicit OSC 8 hyperlink labelled `README.md` wins over relative-path matching.
    {
      await control({
        reset: true,
        sessions: ["ws01"],
        fileBrowserRealms: ["local"],
        fileBrowserData: buildMockFiles(),
      });
      await control({ session: "ws01", panePath: "/srv/repo" });
      const inv = await (await api.get("/api/inventory")).json();
      const s0 = inv.realms[0].servers[0].sessions[0];
      const snap0 = await snap();
      const modifier = process.platform === "darwin" ? "Meta" : "Control";

      // 7.0 Unverified direct /terminal fragment must NOT install relative-link base from draft_scope.
      {
        const unverifiedHash = new URLSearchParams({
          handle: s0.handles.control,
          mode: "control",
          history: "1000",
          name: s0.name,
          draft_scope: snap0.sessions[0].draftScope,
          engine: "unified-dev",
        });
        const ctxUnv = await browser.newContext({ viewport: { width: 1280, height: 820 }, ignoreHTTPSErrors: true });
        const pageUnv = await ctxUnv.newPage();
        const unvStats = [];
        pageUnv.on("request", (req) => { if (req.url().includes("/api/files/stat")) unvStats.push(req.url()); });
        await pageUnv.goto(`${fixture.origin}/terminal?engine=unified-dev#${unverifiedHash}`);
        await pageUnv.waitForSelector(".persea-unified-tag [data-state='live']", { state: "attached" });
        await control({ session: "ws01", writeLive: "\r\nUnverified README.md check\r\n" });
        await pageUnv.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent || "").includes("Unverified README.md"));
        await pageUnv.waitForTimeout(200);
        const pt = await pageUnv.evaluate(() => {
          const rows = [...document.querySelectorAll(".xterm-rows > div")];
          const rowEl = rows.find((el) => (el.textContent || "").includes("Unverified README.md"));
          if (!rowEl) return null;
          const r = rowEl.getBoundingClientRect();
          const screen = document.querySelector(".xterm-screen").getBoundingClientRect();
          const cellW = screen.width / 80;
          const idx = (rowEl.textContent || "").indexOf("README.md");
          return { x: r.left + (idx + 4) * cellW, y: r.top + r.height / 2 };
        });
        assert.ok(pt, "missing unverified README.md");
        await pageUnv.mouse.move(pt.x, pt.y);
        await pageUnv.keyboard.down(modifier);
        await pageUnv.waitForTimeout(200);
        assert.equal(await pageUnv.locator(".persea-unified-link-status").isHidden(), true, "unverified fragment must not resolve relative links");
        assert.equal(unvStats.length, 0, "unverified fragment must issue 0 /api/files/stat calls");
        await pageUnv.keyboard.up(modifier);
        await ctxUnv.close();
      }

      // Open verified /terminal via real Dashboard click so handle <-> incarnation is verified.
      await control({
        reset: true,
        sessions: ["ws01"],
        fileBrowserRealms: ["local"],
        fileBrowserData: buildMockFiles(),
      });
      await control({ session: "ws01", panePath: "/srv/repo" });
      const context = await browser.newContext({ viewport: { width: 1280, height: 820 }, ignoreHTTPSErrors: true });
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(`pageerror: ${e}`));
      page.on("console", (m) => {
        if (m.type() !== "error" && m.type() !== "warning") return;
        const text = m.text();
        // Probing `src/missing.ts` intentionally returns HTTP 404 from /api/files/stat.
        if (m.type() === "error" && /Failed to load resource:.*404\b/.test(text)) return;
        errors.push(`console.${m.type()}: ${text}`);
      });
      page.on("response", (r) => {
        if (r.status() >= 400 && !(r.status() === 404 && r.url().includes("/api/files/stat") && r.url().includes("missing.ts"))) {
          errors.push(`HTTP ${r.status()} ${r.url()}`);
        }
      });

      const statCalls = [];
      page.on("request", (req) => {
        if (req.url().includes("/api/files/stat")) {
          const u = new URL(req.url());
          statCalls.push(u.searchParams.get("path") || "");
        }
      });

      await page.goto(`${fixture.origin}/`);
      const openBtn = page.locator(".session-open-action").first();
      await openBtn.waitFor({ state: "visible" });
      await openBtn.click();
      await page.waitForSelector(".persea-unified-xterm .xterm-rows");
      await page.waitForFunction(() => document.querySelector(".persea-unified-tag")?.querySelector("[data-state='live']") !== null);
      await control({
        session: "ws01",
        writeLive: "\r\nCheck (src/app.ts:2, README.md) vs src/missing.ts\r\nProse example.io and/or HTTP/1.1 yes/no/maybe\r\n",
      });
      await page.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent || "").includes("yes/no/maybe"));
      await page.waitForTimeout(200);

      const pointForNeedle = (needle) => page.evaluate((text) => {
        const rows = [...document.querySelectorAll(".xterm-rows > div")];
        const rowEl = rows.find((el) => (el.textContent || "").includes(text));
        if (!rowEl) return null;
        const r = rowEl.getBoundingClientRect();
        const screen = document.querySelector(".xterm-screen").getBoundingClientRect();
        const cellW = screen.width / 80;
        const idx = (rowEl.textContent || "").indexOf(text);
        return { x: r.left + (idx + Math.floor(text.length / 2)) * cellW, y: r.top + r.height / 2 };
      }, needle);

      // 7a. Non-file tokens trigger ZERO stat requests & zero highlights.
      for (const nonFile of ["example.io", "and/or", "HTTP/1.1", "yes/no/maybe"]) {
        const pt = await pointForNeedle(nonFile);
        assert.ok(pt, `missing non-file token ${nonFile}`);
        await page.mouse.move(pt.x, pt.y);
        await page.keyboard.down(modifier);
        await page.waitForTimeout(160);
        assert.equal(await page.locator(".persea-unified-link-status").isHidden(), true, `${nonFile} must stay unhighlighted`);
        await page.keyboard.up(modifier);
      }
      assert.equal(statCalls.length, 0, `false-positive prose/domains must trigger 0 stat calls (got ${JSON.stringify(statCalls)})`);

      // 7b. Missing relative file calls stat once (404), stays unhighlighted, and caches the miss for hover.
      const missingPt = await pointForNeedle("src/missing.ts");
      assert.ok(missingPt, "missing src/missing.ts token");
      await page.mouse.move(missingPt.x, missingPt.y);
      await page.keyboard.down(modifier);
      await page.waitForTimeout(220);
      assert.equal(await page.locator(".persea-unified-link-status").isHidden(), true, "missing relative file must stay unhighlighted");
      await page.keyboard.up(modifier);
      const missingCount1 = statCalls.filter((p) => p === "/srv/repo/src/missing.ts").length;
      assert.equal(missingCount1, 1, `missing relative file should stat once (got ${missingCount1})`);
      await page.mouse.move(missingPt.x + 2, missingPt.y);
      await page.keyboard.down(modifier);
      await page.waitForTimeout(180);
      await page.keyboard.up(modifier);
      const missingCount2 = statCalls.filter((p) => p === "/srv/repo/src/missing.ts").length;
      assert.equal(missingCount2, 1, `cached miss should not re-stat immediately on hover (got ${missingCount2})`);

      // 7c. Existing relative file with line anchor highlights with resolved absolute path and opens drawer at line 2!
      const appPt = await pointForNeedle("src/app.ts:2");
      assert.ok(appPt, "missing src/app.ts:2 token");
      await page.mouse.move(appPt.x, appPt.y);
      await page.keyboard.down(modifier);
      await page.locator(".persea-unified-link-status:not([hidden])").waitFor({ state: "visible", timeout: 2_500 });
      const statusTarget = await page.locator(".persea-unified-link-status").getAttribute("data-link-target");
      assert.equal(statusTarget, "/srv/repo/src/app.ts:2", `relative hover must display resolved absolute path (got ${statusTarget})`);
      await page.mouse.down();
      await page.mouse.up();
      await page.keyboard.up(modifier);

      const drawer = page.locator(".persea-file-drawer");
      await drawer.waitFor({ state: "visible" });
      await page.waitForSelector('.persea-file-drawer .persea-fb__line--target[data-line="2"]');
      assert.equal(
        await page.locator(".persea-file-drawer__ext").getAttribute("href"),
        "/file?realm=local&path=%2Fsrv%2Frepo%2Fsrc%2Fapp.ts#L2",
      );

      // 7d. Single-segment README.md verifies and opens cleanly, AND after `cd /srv/docs`
      // + aged base, clicking README.md refreshes panePath and opens /srv/docs/README.md!
      await page.locator('.persea-file-drawer button[aria-label="Close file preview"]').click();
      await drawer.waitFor({ state: "hidden" });
      const readmePt = await pointForNeedle("README.md");
      assert.ok(readmePt, "missing README.md token");
      await page.mouse.move(readmePt.x, readmePt.y);
      await page.keyboard.down(modifier);
      await page.locator(".persea-unified-link-status:not([hidden])").waitFor({ state: "visible", timeout: 2_500 });
      await page.mouse.down();
      await page.mouse.up();
      await page.keyboard.up(modifier);
      await drawer.waitFor({ state: "visible" });
      assert.equal(
        await page.locator(".persea-file-drawer__ext").getAttribute("href"),
        "/file?realm=local&path=%2Fsrv%2Frepo%2FREADME.md",
      );
      await page.locator('.persea-file-drawer button[aria-label="Close file preview"]').click();
      await drawer.waitFor({ state: "hidden" });

      // Simulate `cd /srv/docs` where README.md ALSO exists, wait >5.1s so activation
      // refreshes the aged working directory before accepting a positive stat.
      await control({ session: "ws01", panePath: "/srv/docs" });
      await page.waitForTimeout(5_200);
      await page.mouse.move(readmePt.x, readmePt.y);
      await page.keyboard.down(modifier);
      await page.mouse.down();
      await page.mouse.up();
      await page.keyboard.up(modifier);
      await drawer.waitFor({ state: "visible" });
      await page.waitForFunction(() => (document.querySelector(".persea-file-drawer .persea-fb__markdown h1")?.textContent || "").includes("Second Directory Guide"));
      assert.equal(
        await page.locator(".persea-file-drawer__ext").getAttribute("href"),
        "/file?realm=local&path=%2Fsrv%2Fdocs%2FREADME.md",
      );
      await page.locator('.persea-file-drawer button[aria-label="Close file preview"]').click();
      await drawer.waitFor({ state: "hidden" });

      // 7e. Explicit OSC 8 hyperlink labelled `README.md` wins over relative-path matching!
      await control({
        session: "ws01",
        writeLive: "\r\nOSC8: \x1b]8;;https://example.org/docs\x07README.md\x1b]8;;\x07 end\r\n",
      });
      await page.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent || "").includes("OSC8: README.md"));
      const oscPt = await page.evaluate(() => {
        const rows = [...document.querySelectorAll(".xterm-rows > div")];
        const rowEl = rows.find((el) => (el.textContent || "").includes("OSC8: README.md"));
        if (!rowEl) return null;
        const r = rowEl.getBoundingClientRect();
        const screen = document.querySelector(".xterm-screen").getBoundingClientRect();
        const cellW = screen.width / 80;
        const idx = (rowEl.textContent || "").indexOf("README.md");
        return { x: r.left + (idx + 4) * cellW, y: r.top + r.height / 2 };
      });
      assert.ok(oscPt, "missing OSC 8 README.md");
      await page.mouse.move(oscPt.x, oscPt.y);
      await page.keyboard.down(modifier);
      await page.locator(".persea-unified-link-status:not([hidden])").waitFor({ state: "visible", timeout: 2_500 });
      const oscTarget = await page.locator(".persea-unified-link-status").getAttribute("data-link-target");
      assert.equal(oscTarget, "https://example.org/docs", `explicit OSC 8 must win over relative README.md (got ${oscTarget})`);
      await page.keyboard.up(modifier);

      assert.deepEqual(errors, [], `${ENGINE} relative file links errors`);
      await context.close();
    }

    // 8. Selection-based Review Notes: exact text selection in Rendered Markdown +
    //    Roughdraft-style suggested edit + CSS Custom Highlight API + Raw toggle
    //    persistence + Shift-click gutter line-range + Composer draft handoff (zero PTY send!)
    //    + standalone `/file` Copy Markdown.
    {
      await control({ session: "ws01", panePath: "/srv/repo" });
      const context = await browser.newContext({ viewport: { width: 1280, height: 820 }, ignoreHTTPSErrors: true });
      await context.addInitScript(() => {
        window.__copiedReview = [];
        const mockClip = { writeText: async (text) => { window.__copiedReview.push(String(text)); } };
        try { Object.defineProperty(navigator, "clipboard", { configurable: true, value: mockClip }); } catch {}
      });
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(`pageerror: ${e}`));
      page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") errors.push(`console.${m.type()}: ${m.text()}`); });
      page.on("response", (r) => { if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url()}`); });

      await page.goto(`${fixture.origin}/`);
      await page.locator(".session-open-action").first().click();
      await page.waitForSelector(".persea-unified-xterm .xterm-rows");
      await page.waitForFunction(() => document.querySelector(".persea-unified-tag")?.querySelector("[data-state='live']") !== null);
      await control({ session: "ws01", writeLive: "\r\nOpen /srv/repo/README.md now\r\n" });
      await page.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent || "").includes("/srv/repo/README.md"));

      // Open README.md in the in-place FilePreviewDrawer via Cmd/Ctrl+Click.
      const reviewModifier = process.platform === "darwin" ? "Meta" : "Control";
      const mdLinkPt = await page.evaluate(() => {
        const rows = [...document.querySelectorAll(".xterm-rows > div")];
        const rowEl = rows.find((el) => (el.textContent || "").includes("/srv/repo/README.md"));
        if (!rowEl) return null;
        const r = rowEl.getBoundingClientRect();
        const screen = document.querySelector(".xterm-screen").getBoundingClientRect();
        const cellW = screen.width / 80;
        const idx = (rowEl.textContent || "").indexOf("/srv/repo/README.md");
        return { x: r.left + (idx + 6) * cellW, y: r.top + r.height / 2 };
      });
      assert.ok(mdLinkPt, "missing /srv/repo/README.md in terminal");
      await page.mouse.move(mdLinkPt.x, mdLinkPt.y);
      await page.keyboard.down(reviewModifier);
      await page.mouse.click(mdLinkPt.x, mdLinkPt.y);
      await page.keyboard.up(reviewModifier);

      const drawer = page.locator(".persea-file-drawer");
      await drawer.waitFor({ state: "visible" });
      await drawer.locator(".persea-fb__markdown h1").waitFor({ state: "visible" });

      // Notes badge stays hidden at 0 notes (zero chrome bloat).
      assert.equal(await drawer.locator(".persea-fb__notes-toggle-btn").isHidden(), true, "Notes badge must stay hidden when 0 notes");

      // Select an exact phrase ("for details") inside Rendered Markdown.
      const selectedOk = await page.evaluate(() => {
        const md = document.querySelector(".persea-file-drawer .persea-fb__markdown");
        const walker = document.createTreeWalker(md, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const idx = (n.nodeValue || "").indexOf("for details");
          if (idx >= 0) {
            const range = document.createRange();
            range.setStart(n, idx);
            range.setEnd(n, idx + "for details".length);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
            document.dispatchEvent(new Event("selectionchange"));
            return true;
          }
        }
        return false;
      });
      assert.equal(selectedOk, true, "failed to select phrase in Rendered Markdown");
      await page.waitForFunction(() => document.querySelector(".persea-file-drawer .persea-fb__note-add-btn")?.dataset.selection === "ready");

      // Click + Note -> direct inline composer opens anchored to "for details" + heading "Project Guide" + line 3.
      await drawer.locator(".persea-fb__note-add-btn").click();
      await drawer.locator(".persea-fb__inline-dock .persea-fb__inline-card").waitFor({ state: "visible" });
      const targetText = await drawer.locator(".persea-fb__inline-dock .persea-fb__review-target").textContent();
      assert.ok(targetText.includes("L3") && targetText.includes("Project Guide") && targetText.includes("for details"),
        `unexpected review target header: ${targetText}`);

      // Switch directly to Suggest edit tab in the inline header + fill comment & replacement.
      await drawer.locator(".persea-fb__inline-dock .persea-fb__inline-comment-input").fill("Make this link text more specific.");
      await drawer.locator(".persea-fb__inline-dock .persea-fb__seg-suggest").click();
      await drawer.locator(".persea-fb__inline-dock .persea-fb__inline-suggest-input").fill("for implementation details");
      await drawer.locator(".persea-fb__inline-dock .persea-fb__inline-save").click();

      // Badge reads Comments (1) and CSS Custom Highlight API registered the range without mutating DOM.
      await page.waitForFunction(() => document.querySelector(".persea-file-drawer .persea-fb__notes-toggle-btn")?.textContent === "Comments (1)");
      const highlightCheck = await page.evaluate(() => ({
        supported: Boolean(window.CSS && CSS.highlights),
        hasHighlight: Boolean(window.CSS && CSS.highlights && (CSS.highlights.has("persea-review-note") || CSS.highlights.has("persea-review-note-active"))),
        markTags: document.querySelectorAll(".persea-file-drawer .persea-fb__markdown mark").length,
      }));
      assert.equal(highlightCheck.markTags, 0, "CSS Custom Highlight must not mutate rendered Markdown DOM with <mark> tags");
      if (highlightCheck.supported) {
        assert.equal(highlightCheck.hasHighlight, true, "expected active CSS Custom Highlight range");
      }

      // Toggle Raw view -> note stays anchored, repeated Shift+click gutter preserves anchor,
      // and clicking + Note opens the direct inline composer anchored to L2-L3.
      await drawer.locator(".persea-fb__view-toggle").click();
      await drawer.locator('.persea-fb__line[data-line="3"]').waitFor({ state: "visible" });
      await drawer.locator('.persea-fb__line[data-line="3"] .persea-fb__gutter').click();
      await drawer.locator('.persea-fb__line[data-line="1"] .persea-fb__gutter').click({ modifiers: ["Shift"] });
      await drawer.locator('.persea-fb__line[data-line="2"] .persea-fb__gutter').click({ modifiers: ["Shift"] });
      // Original anchor was line 3, so second Shift-click on line 2 selects L2-L3 (not L1-L2)!
      await drawer.locator(".persea-fb__note-add-btn").click();
      await drawer.locator(".persea-fb__inline-dock .persea-fb__inline-comment-input").waitFor({ state: "visible" });
      await drawer.locator(".persea-fb__inline-dock .persea-fb__inline-comment-input").fill("Tighten this intro block.");
      await drawer.locator(".persea-fb__inline-dock .persea-fb__inline-save").click();
      await page.waitForFunction(() => document.querySelector(".persea-file-drawer .persea-fb__notes-toggle-btn")?.textContent === "Comments (2)");

      // Open Comments (2) overview drawer -> Insert into Composer populates Composer draft without sending any PTY bytes!
      await drawer.locator(".persea-fb__notes-toggle-btn").click();
      await drawer.locator(".persea-fb__review-tray").waitFor({ state: "visible" });
      const beforeInputs = (await snap()).attachments.at(-1).inputs.length;
      await drawer.locator(".persea-fb__review-insert").click();
      await page.locator('.persea-unified-composer-dock[data-composer="open"] textarea').waitFor({ state: "visible" });
      const draftVal = await page.locator('.persea-unified-composer-dock[data-composer="open"] textarea').inputValue();
      assert.ok(draftVal.includes("Review comments for `/srv/repo/README.md`:"), `missing header in composer draft: ${draftVal}`);
      assert.ok(draftVal.includes("{~~for details~>for implementation details~~}"), `missing suggested edit in composer draft: ${draftVal}`);
      assert.ok(draftVal.includes("Make this link text more specific."), "missing first comment in composer draft");
      assert.ok(draftVal.includes("`L2-L3`") && draftVal.includes("Tighten this intro block."), `missing L2-L3 line-range note in composer draft: ${draftVal}`);
      await page.waitForTimeout(120);
      const afterInputs = (await snap()).attachments.at(-1).inputs.length;
      assert.equal(afterInputs, beforeInputs, "Insert into Composer must NEVER auto-send bytes to the terminal PTY");

      // Standalone `/file` page persists the same notes from localStorage, hides Clear after insert, and exposes Copy review Markdown.
      await page.goto(`${fixture.origin}/file?realm=local&path=%2Fsrv%2Frepo%2FREADME.md`);
      await page.locator(".persea-fb__notes-toggle-btn").waitFor({ state: "visible" });
      assert.equal(await page.locator(".persea-fb__notes-toggle-btn").textContent(), "Comments (2)");
      await page.locator(".persea-fb__notes-toggle-btn").click();
      assert.equal(await page.locator(".persea-fb__review-insert").isHidden(), true, "standalone /file must not show Insert into Composer");
      assert.equal(await page.locator(".persea-fb__review-clear-after").isHidden(), true, "standalone /file must hide Clear after insert");
      await page.locator(".persea-fb__review-copy").click();
      await page.waitForFunction(() => window.__copiedReview.length === 1);
      const copiedText = await page.evaluate(() => window.__copiedReview[0]);
      assert.ok(copiedText.includes("{~~for details~>for implementation details~~}"), "standalone copy must contain formatted review");

      assert.deepEqual(errors, [], `${ENGINE} review notes errors`);
      await context.close();
    }

    // 9. Mobile touch tap on relative file path under SGR mouse tracking:
    //    tapping `src/app.ts:2` inside a mouse-tracking TUI (Claude Code / Codex /
    //    Antigravity / tmux mouse mode) verifies via /api/files/stat, reveals the
    //    touch action pill with ZERO leaked SGR mouse bytes and ZERO keyboard focus,
    //    and tapping Preview opens the in-place FilePreviewDrawer at line 2.
    {
      await control({ session: "ws01", panePath: "/srv/repo" });
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        ignoreHTTPSErrors: true,
      });
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(`pageerror: ${e}`));
      page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") errors.push(`console.${m.type()}: ${m.text()}`); });
      page.on("response", (r) => { if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url()}`); });

      await page.goto(`${fixture.origin}/`);
      await page.locator(".session-open-action").first().click();
      await page.waitForSelector(".persea-unified-xterm .xterm-rows");
      await page.waitForFunction(() => document.querySelector(".persea-unified-tag")?.querySelector("[data-state='live']") !== null);
      await control({
        session: "ws01",
        writeLive: "\u001b[?1000h\u001b[?1006h\r\nEdit src/app.ts:2 next\r\n",
      });
      await page.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent || "").includes("src/app.ts:2"));
      await page.waitForTimeout(120);
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });

      const relTapPt = await page.evaluate(() => {
        const rows = [...document.querySelectorAll(".xterm-rows > div")];
        const rowEl = rows.find((el) => (el.textContent || "").includes("src/app.ts:2"));
        if (!rowEl) return null;
        const geomText = document.querySelector(".persea-unified-geometry")?.textContent || "";
        const m = /(\d+)\s*[×x]\s*(\d+)/.exec(geomText);
        const cols = m ? Number(m[1]) : 80;
        const r = rowEl.getBoundingClientRect();
        const screen = document.querySelector(".xterm-screen").getBoundingClientRect();
        const cellW = screen.width / cols;
        const idx = (rowEl.textContent || "").indexOf("src/app.ts:2");
        return { x: r.left + (idx + 5) * cellW, y: r.top + r.height / 2 };
      });
      assert.ok(relTapPt, `${ENGINE}: missing mobile relative path row`);

      // First tap verifies via /api/files/stat and opens the pill; dismiss & tap again
      // (cached verified hit under SGR mouse tracking) to confirm ZERO leaked SGR bytes
      // and ZERO keyboard focus when tapping a verified relative path in a TUI.
      await page.touchscreen.tap(relTapPt.x, relTapPt.y);
      await page.locator(".persea-unified-link-pill").waitFor({ state: "visible", timeout: 3_000 });
      await page.locator(".persea-unified-link-pill__dismiss").click();
      await page.locator(".persea-unified-link-pill").waitFor({ state: "hidden" });
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });

      const inputsBefore = (await snap()).attachments.at(-1).inputs.length;
      await page.touchscreen.tap(relTapPt.x, relTapPt.y);
      await page.locator(".persea-unified-link-pill").waitFor({ state: "visible", timeout: 3_000 });
      await page.waitForTimeout(100);

      const tapState = await page.evaluate(() => ({
        pillLabel: document.querySelector(".persea-unified-link-pill__url")?.textContent || "",
        openText: document.querySelector(".persea-unified-link-pill__open")?.textContent || "",
        focusedHelper: Boolean(document.activeElement?.classList.contains("xterm-helper-textarea")),
      }));
      const sent = (await snap()).attachments.at(-1).inputs.slice(inputsBefore).join("");
      assert.equal(tapState.pillLabel, "/srv/repo/src/app.ts:2", `${ENGINE}: mobile relative pill label mismatch`);
      assert.equal(tapState.openText, "Preview", `${ENGINE}: mobile relative pill should offer in-place Preview`);
      assert.equal(tapState.focusedHelper, false, `${ENGINE}: mobile relative tap must not spawn keyboard`);
      assert.equal(sent.includes("\u001b[<"), false, `${ENGINE}: mobile relative tap under mouse tracking leaked SGR bytes`);

      await page.locator(".persea-unified-link-pill__open").click();
      await page.locator(".persea-file-drawer").waitFor({ state: "visible" });
      await page.waitForSelector('.persea-file-drawer .persea-fb__line--target[data-line="2"]');

      // Mobile handoff: composing via the VisualViewport sheet + inserting from Notes closes the covering drawer before focusing Composer!
      await page.locator(".persea-file-drawer .persea-fb__note-add-btn").click();
      await page.locator(".persea-fb__review-sheet[open] .persea-fb__inline-comment-input").waitFor({ state: "visible" });
      await page.locator(".persea-fb__review-sheet[open] .persea-fb__inline-comment-input").fill("Mobile note");
      await page.locator(".persea-fb__review-sheet[open] .persea-fb__inline-save").click();
      await page.locator(".persea-fb__review-sheet[open]").waitFor({ state: "hidden" });
      await page.locator(".persea-file-drawer .persea-fb__notes-toggle-btn").click();
      await page.locator(".persea-file-drawer .persea-fb__review-insert").click();
      await page.locator(".persea-file-drawer").waitFor({ state: "hidden" });
      await page.locator('.persea-unified-composer-dock[data-composer="open"] textarea').waitFor({ state: "visible" });
      const mobileActive = await page.evaluate(() => document.activeElement?.tagName === "TEXTAREA" && document.activeElement.closest(".persea-unified-composer-dock") !== null);
      assert.equal(mobileActive, true, `${ENGINE}: mobile Insert should close drawer and focus visible Composer`);

      await control({ session: "ws01", writeLive: "\u001b[?1000l\u001b[?1006l" });
      assert.deepEqual(errors, [], `${ENGINE} mobile relative file path errors`);
      await context.close();
    }

    // 10. Zero-CLS Copy path + persistent truncation banner separation.
    {
      await control({
        reset: true,
        sessions: ["ws01"],
        fileBrowserRealms: ["local"],
        fileBrowserData: buildMockFiles(),
      });
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: true });
      await context.addInitScript(() => {
        window.__copiedZeroCls = [];
        const mockClip = { writeText: async (text) => { window.__copiedZeroCls.push(String(text)); } };
        try { Object.defineProperty(navigator, "clipboard", { configurable: true, value: mockClip }); } catch {}
      });
      const page = await context.newPage();
      const errors = [];
      attachConsoleGate(page, errors);

      await page.goto(`${fixture.origin}/file?realm=local&path=%2Fsrv%2Frepo%2FREADME.md`);
      await page.locator(".persea-fb__banner").waitFor({ state: "visible" });
      await page.locator(".persea-fb__view-toggle", { hasText: "Raw" }).click();
      await page.locator('.persea-fb__line[data-line="1"]').waitFor({ state: "visible" });

      const before = await page.evaluate(() => {
        const btn = document.querySelector(".persea-fb__copy-btn");
        const line1 = document.querySelector('.persea-fb__line[data-line="1"]');
        const banner = document.querySelector(".persea-fb__banner");
        return {
          btnW: btn.getBoundingClientRect().width,
          lineTop: line1.getBoundingClientRect().top,
          bannerText: banner.textContent || "",
        };
      });

      await page.locator(".persea-fb__copy-btn").first().click();
      await page.waitForFunction(() => document.querySelector(".persea-fb__copy-btn")?.dataset.copied === "true");

      const after = await page.evaluate(() => {
        const btn = document.querySelector(".persea-fb__copy-btn");
        const line1 = document.querySelector('.persea-fb__line[data-line="1"]');
        const banner = document.querySelector(".persea-fb__banner");
        return {
          btnW: btn.getBoundingClientRect().width,
          lineTop: line1.getBoundingClientRect().top,
          bannerVisible: !banner.hidden,
          bannerText: banner.textContent || "",
          copied: window.__copiedZeroCls.slice(),
        };
      });

      assert.equal(Math.abs(after.lineTop - before.lineTop), 0, `${ENGINE}: Copy path shifted code line vertically (${before.lineTop} -> ${after.lineTop})`);
      assert.equal(Math.abs(after.btnW - before.btnW), 0, `${ENGINE}: Copy path button changed width (${before.btnW} -> ${after.btnW})`);
      assert.equal(after.bannerVisible, true, `${ENGINE}: Copy path clobbered persistent truncation banner`);
      assert.equal(after.bannerText, before.bannerText, `${ENGINE}: persistent truncation banner text was overwritten`);
      assert.deepEqual(after.copied, ["/srv/repo/README.md"]);
      assert.equal(await page.locator(".persea-fb__copy-btn").first().getAttribute("aria-label"), "Copy path", `${ENGINE}: Copy path button must keep permanent aria-label`);
      // Also exercise clipboard rejection fallback under strict `/file` CSP (zero style-src-attr violations!).
      await page.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: { writeText: async () => { throw new Error("denied"); } },
        });
      });
      await page.locator(".persea-fb__copy-btn").first().click();
      await page.waitForTimeout(80);
      assert.deepEqual(errors, [], `${ENGINE} zero-CLS copy errors`);
      await context.close();
    }

    // 11. Large-file progressive syntax highlighting (5,000-line TS file, no 4k cliff)
    //     + server-hinted extensionless shebang file + zero syntax-worker.js fetch on `/`.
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
      attachConsoleGate(page, errors);

      await page.goto(`${fixture.origin}/`);
      await page.waitForSelector(".dashboard-header");
      assert.equal((await snap()).requestsByPath["/syntax-worker.js"] || 0, 0, `${ENGINE}: dashboard must not load syntax-worker.js`);

      await page.goto(`${fixture.origin}/file?realm=local&path=%2Fsrv%2Frepo%2Fsrc%2Flarge.ts`);
      await page.waitForSelector('.persea-fb__line[data-line="1"] .persea-tok-kw');
      assert.equal(await page.locator(".persea-fb__lang-badge").textContent(), "TypeScript");
      await page.waitForSelector('.persea-fb__line[data-line="3"] .persea-tok-cmt');

      // Jump via Find to line 4,995 and confirm progressive highlighting paints deep lines.
      await page.locator(".persea-fb__find-btn").click();
      await page.locator(".persea-fb__find-input").fill("marker4995");
      await page.waitForSelector('.persea-fb__line[data-line="4995"] .persea-tok-kw');
      await page.waitForSelector('.persea-fb__line[data-line="4995"] .persea-tok-num');

      // Extensionless file using server X-Persea-File-Syntax-Lang: python header.
      await page.goto(`${fixture.origin}/file?realm=local&path=%2Fsrv%2Frepo%2Ftool`);
      await page.waitForSelector('.persea-fb__line[data-line="2"] .persea-tok-kw');
      assert.equal(await page.locator(".persea-fb__lang-badge").textContent(), "Python");

      // Worker-only grammar (Ruby — NOT in the 17-lang fast tokenizer!) MUST highlight via syntax-worker.js!
      await page.goto(`${fixture.origin}/file?realm=local&path=%2Fsrv%2Frepo%2Fgreeter.rb`);
      await page.waitForSelector('.persea-fb__line[data-line="1"] .persea-tok-kw', { timeout: 5_000 });
      await page.waitForSelector('.persea-fb__line[data-line="2"] .persea-tok-kw', { timeout: 5_000 });
      assert.equal(await page.locator(".persea-fb__lang-badge").textContent(), "Ruby");
      assert.ok(((await snap()).requestsByPath["/syntax-worker.js"] || 0) >= 1, `${ENGINE}: worker-only Ruby must load syntax-worker.js`);

      assert.deepEqual(errors, [], `${ENGINE} progressive syntax highlighting errors`);
      await context.close();
    }

    // 12. Durable Host Review v2: desktop floating selection pill (Comment | Suggest edit),
    //     in-document anchored redline editor, host persistence, inline thread replies,
    //     live disk-state badge (`Matches disk`) separate from `open`/`resolved` status,
    //     all under strict `/file` CSP with zero DOM corruption inside `.persea-fb__doc-content`.
    {
      await control({
        reset: true,
        sessions: ["ws01"],
        fileBrowserRealms: ["local"],
        reviewRealms: ["local"],
        fileBrowserData: buildMockFiles(),
      });
      const context = await browser.newContext({ viewport: { width: 1280, height: 840 }, ignoreHTTPSErrors: true });
      const page = await context.newPage();
      const errors = [];
      attachConsoleGate(page, errors);

      await page.goto(`${fixture.origin}/file?realm=local&path=%2Fsrv%2Frepo%2Fsrc%2Fapp.ts`);
      await page.waitForSelector('.persea-fb__line[data-line="3"] .persea-tok-num');

      // Select `count = 42` in line 3 inside `.persea-fb__doc-content`.
      const selected = await page.evaluate(() => {
        const line = document.querySelector('.persea-fb__line[data-line="3"] .persea-fb__code-text');
        if (!line) return false;
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        const nodes = [];
        let acc = "";
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const text = n.nodeValue || "";
          nodes.push({ node: n, start: acc.length, end: acc.length + text.length });
          acc += text;
        }
        const idx = acc.indexOf("count = 42");
        if (idx < 0) return false;
        const endIdx = idx + "count = 42".length;
        const startEntry = nodes.find((e) => idx >= e.start && idx < e.end);
        const endEntry = nodes.find((e) => endIdx > e.start && endIdx <= e.end);
        if (!startEntry || !endEntry) return false;
        const range = document.createRange();
        range.setStart(startEntry.node, idx - startEntry.start);
        range.setEnd(endEntry.node, endIdx - endEntry.start);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
        return true;
      });
      assert.equal(selected, true, `${ENGINE}: failed to select "count = 42" in app.ts`);

      // Floating selection pill appears with Comment | Suggest edit.
      await page.locator(".persea-fb__sel-pill").waitFor({ state: "visible" });
      await page.locator(".persea-fb__sel-pill-suggest").click();

      // In-document anchored redline editor opens in sibling `.persea-fb__review-layer`.
      await page.locator(".persea-fb__inline-dock .persea-fb__inline-card").waitFor({ state: "visible" });
      assert.equal(await page.locator(".persea-fb__doc-content .persea-fb__inline-card").count(), 0, `${ENGINE}: inline editor must live in sibling overlay, not mutate docContent`);
      assert.equal(await page.locator(".persea-fb__inline-orig-text").textContent(), "count = 42");
      assert.equal(await page.locator(".persea-fb__inline-suggest-input").inputValue(), "count = 42");

      // Finding #3 (desktop): Escape and back-to-tree ("Files") MUST protect in-progress
      // review comments instead of silently discarding them!
      await page.locator(".persea-fb__inline-comment-input").fill("Keep this unsaved desktop draft");
      await page.locator(".persea-fb__inline-comment-input").press("Escape");
      assert.equal(await page.locator(".persea-fb__inline-dock .persea-fb__inline-card").isVisible(), true,
        `${ENGINE}: Escape must NOT discard an unsaved desktop review comment`);
      assert.equal(await page.locator(".persea-fb__inline-comment-input").inputValue(), "Keep this unsaved desktop draft");
      assert.ok((await page.locator(".persea-fb__inline-dock .persea-fb__inline-error").textContent() || "").includes("Draft kept"),
        `${ENGINE}: Escape on dirty desktop review comment must show Draft kept alert`);
      // Clicking back-to-tree ("Files") must pause with Keep editing / Discard instead of losing the draft!
      await page.locator(".persea-fb__roots-btn").click();
      await page.locator(".persea-fb__inline-leave-prompt").waitFor({ state: "visible" });
      assert.equal(await page.locator(".persea-fb__inline-comment-input").inputValue(), "Keep this unsaved desktop draft",
        `${ENGINE}: back-to-tree must preserve unsaved desktop review comment`);
      // P2 #8: Pressing Escape from "Keep editing" must restore focus to the review editor textarea (not document.body)!
      assert.equal(
        await page.evaluate(() => document.activeElement?.classList.contains("persea-fb__inline-leave-keep") === true),
        true,
        `${ENGINE}: leave prompt must focus Keep editing by default`,
      );
      await page.keyboard.press("Escape");
      await page.locator(".persea-fb__inline-leave-prompt").waitFor({ state: "hidden" });
      assert.equal(
        await page.evaluate(() => {
          const el = document.activeElement;
          return el?.classList.contains("persea-fb__inline-suggest-input") === true
            || el?.classList.contains("persea-fb__inline-comment-input") === true;
        }),
        true,
        `${ENGINE}: Escape from Keep editing must return focus to the review editor textarea, not body`,
      );
      assert.equal(await page.locator(".persea-fb__inline-comment-input").inputValue(), "Keep this unsaved desktop draft");

      // P1 #3a: Re-clicking the Comment button while an unsaved draft exists MUST guard instead of replacing it!
      await page.locator(".persea-fb__note-add-btn").click();
      await page.locator(".persea-fb__inline-leave-prompt").waitFor({ state: "visible" });
      assert.equal(await page.locator(".persea-fb__inline-comment-input").inputValue(), "Keep this unsaved desktop draft",
        `${ENGINE}: re-clicking Comment must not silently discard unsaved review draft`);
      await page.locator(".persea-fb__inline-leave-keep").click();
      await page.locator(".persea-fb__inline-leave-prompt").waitFor({ state: "hidden" });

      // P1 #3b: Same-file line jump (e.g. /srv/repo/src/app.ts:2) MUST also guard instead of calling resetReviewState()!
      await page.locator(".persea-fb__edit-path-btn").click();
      const jumpPathInput = page.locator(".persea-fb__path-input");
      await jumpPathInput.waitFor({ state: "visible" });
      await jumpPathInput.fill("/srv/repo/src/app.ts:2");
      await jumpPathInput.press("Enter");
      await page.locator(".persea-fb__inline-leave-prompt").waitFor({ state: "visible" });
      assert.equal(await page.locator(".persea-fb__inline-comment-input").inputValue(), "Keep this unsaved desktop draft",
        `${ENGINE}: same-file line jump must not silently discard unsaved review draft`);
      await page.locator(".persea-fb__inline-leave-keep").click();
      await page.locator(".persea-fb__inline-leave-prompt").waitFor({ state: "hidden" });
      assert.equal(await page.locator(".persea-fb__inline-comment-input").inputValue(), "Keep this unsaved desktop draft");

      await page.locator(".persea-fb__inline-suggest-input").fill("count = 99");
      await page.locator(".persea-fb__inline-comment-input").fill("Bump default count");
      await page.locator(".persea-fb__inline-save").click();

      // Inline marker & Comments (1) badge appear.
      await page.locator(".persea-fb__inline-marker").waitFor({ state: "visible" });
      await page.waitForFunction(() => document.querySelector(".persea-fb__notes-toggle-btn")?.textContent === "Comments (1)");

      // Click inline marker -> anchored thread popover opens with red/green diff & reply box.
      await page.locator(".persea-fb__inline-marker").first().click();
      await page.locator(".persea-fb__inline-thread").waitFor({ state: "visible" });
      assert.equal(await page.locator(".persea-fb__inline-thread .persea-fb__review-del").textContent(), "count = 42");
      assert.equal(await page.locator(".persea-fb__inline-thread .persea-fb__review-ins").textContent(), "count = 99");

      await page.locator(".persea-fb__inline-thread .persea-fb__reply-input").fill("Checking perf impact");
      await page.locator(".persea-fb__inline-thread button", { hasText: "Reply" }).click();
      await page.locator(".persea-fb__inline-thread .persea-fb__reply-body", { hasText: "Checking perf impact" }).waitFor({ state: "visible" });

      // Simulate agent applying the exact edit to disk -> Refresh -> `Matches disk` badge shows while thread stays `open`.
      const updatedTs = [
        "// Greeting helper",
        'export function greet(name: string): string {',
        '  const count = 99;',
        '  return `Hello ${name} (${count})`;',
        "}",
        "",
      ].join("\n");
      await control({ updateFileContent: { realm: "local", path: "/srv/repo/src/app.ts", content: updatedTs } });
      await page.locator(".persea-fb__notes-toggle-btn").click();
      await page.locator(".persea-fb__review-refresh").click();
      await page.locator(".persea-fb__disk-badge", { hasText: "Matches disk" }).first().waitFor({ state: "visible" });

      // Explicit Resolve -> Reopen works cleanly, and clicking Edit edits in-place inside .persea-fb__inline-dock!
      await page.locator(".persea-fb__inline-thread button", { hasText: "Resolve" }).click();
      await page.locator(".persea-fb__inline-thread button", { hasText: "Reopen" }).waitFor({ state: "visible" });
      await page.locator(".persea-fb__inline-thread .persea-fb__thread-edit-btn").click();
      await page.locator(".persea-fb__inline-dock .persea-fb__seg-suggest[aria-pressed='true']").waitFor({ state: "visible" });
      assert.equal(await page.locator(".persea-fb__inline-dock .persea-fb__inline-suggest-input").inputValue(), "count = 99");
      await page.locator(".persea-fb__inline-dock .persea-fb__inline-comment-input").fill("Updated rationale inline");
      await page.locator(".persea-fb__inline-dock .persea-fb__inline-save").click();
      await page.locator(".persea-fb__inline-dock .persea-fb__inline-card").waitFor({ state: "hidden" });
      await page.locator(".persea-fb__inline-marker").first().click();
      await page.locator(".persea-fb__inline-thread .persea-fb__review-comment", { hasText: "Updated rationale inline" }).waitFor({ state: "visible" });

      // Regression guard: Rosé Pine Dawn light theme must keep .persea-fb visible on-screen
      // (never accidentally inheriting .persea-copy-offscreen's left:-9999px/opacity:0),
      // while default dark theme keeps dark color-scheme.
      const themeChecks = await page.evaluate(() => {
        const fb = document.querySelector(".persea-fb");
        const darkCS = getComputedStyle(fb).colorScheme;
        document.body.dataset.wsTheme = "rose-pine-dawn";
        const dawnStyle = getComputedStyle(fb);
        const dawnRect = fb.getBoundingClientRect();
        return {
          darkCS,
          dawnCS: dawnStyle.colorScheme,
          dawnOpacity: Number(dawnStyle.opacity),
          dawnLeft: dawnRect.left,
          dawnWidth: dawnRect.width,
          dawnPointer: dawnStyle.pointerEvents,
        };
      });
      assert.equal(themeChecks.darkCS, "dark", `${ENGINE}: default theme must stay dark`);
      assert.equal(themeChecks.dawnCS, "light", `${ENGINE}: rose-pine-dawn must apply light color-scheme`);
      assert.equal(themeChecks.dawnOpacity, 1, `${ENGINE}: rose-pine-dawn must not hide .persea-fb`);
      assert.ok(themeChecks.dawnLeft >= -1 && themeChecks.dawnWidth > 300, `${ENGINE}: rose-pine-dawn .persea-fb must remain on-screen, got ${JSON.stringify(themeChecks)}`);
      assert.notEqual(themeChecks.dawnPointer, "none", `${ENGINE}: rose-pine-dawn .persea-fb must keep pointer events`);

      // Finding #3 (desktop): explicit Discard on leave prompt navigates to file tree cleanly!
      await page.locator(".persea-fb__inline-thread .persea-fb__thread-edit-btn").click();
      await page.locator(".persea-fb__inline-comment-input").waitFor({ state: "visible" });
      await page.locator(".persea-fb__inline-comment-input").fill("Discardable draft");
      await page.locator(".persea-fb__roots-btn").click();
      await page.locator(".persea-fb__inline-leave-discard").waitFor({ state: "visible" });
      await page.locator(".persea-fb__inline-leave-discard").click();
      await page.locator(".persea-fb__tree:not([hidden])").waitFor({ state: "visible" });

      assert.deepEqual(errors, [], `${ENGINE} Review v2 host inline UX errors`);
      await context.close();
    }

    // 13. Mobile iPhone Ergonomics & Keyboard-Safe Review Sheet:
    //     - Selecting text OR tapping a line gutter surfaces the bottom [Comment | Suggest edit] bar.
    //     - Tapping Suggest edit opens a top-layer VisualViewport-pinned <dialog> sheet directly in
    //       redline Suggest-edit mode (no Notes menu detour).
    //     - Simulating an iPhone 336px software keyboard (visualViewport.height = 508 while innerHeight = 844)
    //       keeps the sheet, editable replacement textarea, and sticky Save button 100% visible above the keyboard!
    //     - Saved threads render tappable mobile inline markers opening a Thread Sheet with in-place Edit.
    {
      await control({
        reset: true,
        sessions: ["ws01"],
        fileBrowserRealms: ["local"],
        reviewRealms: ["local"],
        fileBrowserData: buildMockFiles(),
      });
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        ignoreHTTPSErrors: true,
      });
      await context.addInitScript(() => {
        // Injectable VisualViewport double for deterministic iPhone keyboard height simulation.
        const listeners = { resize: new Set(), scroll: new Set() };
        let mockKbPx = 0;
        let mockOffsetTop = 0;
        const vv = {
          get width() { return window.innerWidth; },
          get height() { return Math.max(180, window.innerHeight - mockKbPx); },
          get offsetTop() { return mockOffsetTop; },
          offsetLeft: 0,
          get pageTop() { return mockOffsetTop; },
          pageLeft: 0,
          scale: 1,
          addEventListener(type, fn) { if (listeners[type]) listeners[type].add(fn); },
          removeEventListener(type, fn) { if (listeners[type]) listeners[type].delete(fn); },
        };
        window.__setMockKeyboardHeight = (kbPx, offsetTop = 0) => {
          mockKbPx = kbPx;
          mockOffsetTop = offsetTop;
          for (const fn of listeners.resize) fn();
          for (const fn of listeners.scroll) fn();
        };
        try {
          Object.defineProperty(window, "visualViewport", { configurable: true, value: vv });
        } catch { /* ignore if non-configurable */ }
      });
      const page = await context.newPage();
      const errors = [];
      attachConsoleGate(page, errors);

      await page.goto(`${fixture.origin}/file?realm=local&path=%2Fsrv%2Frepo%2Fsrc%2Fapp.ts`);
      await page.locator('.persea-fb__line[data-line="3"]').waitFor({ state: "visible" });

      // 13a. Select `count = 42` on mobile -> bottom floating bar shows Comment | Suggest edit directly!
      const selOk = await page.evaluate(() => {
        const line = document.querySelector('.persea-fb__line[data-line="3"] .persea-fb__code-text');
        if (!line) return false;
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        let n;
        let full = "";
        const runs = [];
        while ((n = walker.nextNode())) {
          runs.push({ node: n, start: full.length, end: full.length + n.data.length });
          full += n.data;
        }
        const idx = full.indexOf("count = 42");
        if (idx < 0) return false;
        const end = idx + "count = 42".length;
        const sr = runs.find((r) => idx >= r.start && idx < r.end);
        const er = runs.find((r) => end > r.start && end <= r.end);
        if (!sr || !er) return false;
        const range = document.createRange();
        range.setStart(sr.node, idx - sr.start);
        range.setEnd(er.node, end - er.start);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
        return true;
      });
      assert.equal(selOk, true, `${ENGINE}: failed to select phrase on mobile`);
      await page.locator(".persea-fb__mobile-sel-bar").waitFor({ state: "visible" });
      assert.equal(await page.locator(".persea-fb__mobile-sel-suggest").isVisible(), true);

      // 13b. Simulate real iOS Safari selection collapse BETWEEN pointerdown and click!
      // The press-scoped snapshot MUST still open the top-layer <dialog> sheet in Suggest-edit mode!
      const iosTapRaceOk = await page.evaluate(() => {
        const btn = document.querySelector(".persea-fb__mobile-sel-suggest");
        if (!(btn instanceof HTMLElement)) return false;
        btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, pointerType: "touch" }));
        // iOS collapses selection and fires selectionchange before click!
        window.getSelection()?.removeAllRanges();
        document.dispatchEvent(new Event("selectionchange"));
        btn.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true, pointerType: "touch" }));
        btn.click();
        return true;
      });
      assert.equal(iosTapRaceOk, true, `${ENGINE}: iOS selection-collapse race simulation failed`);
      await page.locator(".persea-fb__review-sheet[open] .persea-fb__inline-suggest-input").waitFor({ state: "visible" });
      assert.equal(await page.locator(".persea-fb__review-sheet[open] .persea-fb__seg-suggest").getAttribute("aria-pressed"), "true");
      assert.equal(await page.locator(".persea-fb__review-sheet[open] .persea-fb__inline-suggest-input").inputValue(), "count = 42");

      // 13b2. Validation alert renders INSIDE the <dialog> sheet (visible above keyboard + VoiceOver)!
      await page.locator(".persea-fb__review-sheet[open] .persea-fb__inline-save").click();
      await page.locator('.persea-fb__review-sheet[open] .persea-fb__inline-error[role="alert"]').waitFor({ state: "visible" });
      assert.ok(
        (await page.locator(".persea-fb__review-sheet[open] .persea-fb__inline-error").textContent()).includes("Enter a comment"),
        `${ENGINE}: expected inline validation alert inside sheet`,
      );

      // 13c. Simulate iPhone 336px keyboard sliding up -> sheet, textarea, and Save button ALL stay strictly above y=508!
      await page.evaluate(() => window.__setMockKeyboardHeight(336, 0));
      await page.waitForTimeout(80);
      const kbBounds = await page.evaluate(() => {
        const sheet = document.querySelector(".persea-fb__review-sheet[open]")?.getBoundingClientRect();
        const saveBtn = document.querySelector(".persea-fb__review-sheet[open] .persea-fb__inline-save")?.getBoundingClientRect();
        const sugInput = document.querySelector(".persea-fb__review-sheet[open] .persea-fb__inline-suggest-input")?.getBoundingClientRect();
        const kbAttr = document.querySelector(".persea-fb")?.dataset.keyboardOpen;
        return {
          kbAttr,
          sheet: sheet ? { top: sheet.top, bottom: sheet.bottom, height: sheet.height } : null,
          saveBtn: saveBtn ? { top: saveBtn.top, bottom: saveBtn.bottom } : null,
          sugInput: sugInput ? { top: sugInput.top, bottom: sugInput.bottom } : null,
        };
      });
      assert.equal(kbBounds.kbAttr, "true", `${ENGINE}: expected keyboardOpen=true`);
      assert.ok(kbBounds.sheet && kbBounds.sheet.bottom <= 509 && kbBounds.sheet.height <= 509,
        `${ENGINE}: mobile sheet overflowed under iPhone keyboard: ${JSON.stringify(kbBounds)}`);
      assert.ok(kbBounds.saveBtn && kbBounds.saveBtn.top >= 0 && kbBounds.saveBtn.bottom <= 509,
        `${ENGINE}: Save button hidden under iPhone keyboard: ${JSON.stringify(kbBounds)}`);
      assert.ok(kbBounds.sugInput && kbBounds.sugInput.top >= 0 && kbBounds.sugInput.bottom <= 509,
        `${ENGINE}: Suggest edit textarea hidden under iPhone keyboard: ${JSON.stringify(kbBounds)}`);

      // 13c2. Dirty backdrop tap AND Escape protect typed mobile draft instead of silently destroying it!
      await page.locator(".persea-fb__review-sheet[open] .persea-fb__inline-suggest-input").fill("count = 77");
      await page.locator(".persea-fb__review-sheet[open] .persea-fb__inline-suggest-input").press("Escape");
      assert.equal(await page.locator(".persea-fb__review-sheet[open]").isVisible(), true,
        `${ENGINE}: Escape destroyed a dirty mobile review draft`);
      assert.equal(await page.locator(".persea-fb__review-sheet[open] .persea-fb__inline-suggest-input").inputValue(), "count = 77");
      assert.ok((await page.locator(".persea-fb__review-sheet[open] .persea-fb__inline-error").textContent()).includes("Draft kept"));
      await page.evaluate(() => {
        const sheet = document.querySelector(".persea-fb__review-sheet[open]");
        if (!sheet) return;
        sheet.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 5, clientY: 5 }));
        sheet.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX: 5, clientY: 5 }));
      });
      assert.equal(await page.locator(".persea-fb__review-sheet[open]").isVisible(), true,
        `${ENGINE}: backdrop tap destroyed a dirty mobile draft`);
      assert.equal(await page.locator(".persea-fb__review-sheet[open] .persea-fb__inline-suggest-input").inputValue(), "count = 77");
      assert.ok((await page.locator(".persea-fb__review-sheet[open] .persea-fb__inline-error").textContent()).includes("Draft kept"));

      // Save directly above the keyboard -> mobile inline marker appears!
      await page.locator(".persea-fb__review-sheet[open] .persea-fb__inline-save").click();
      await page.locator(".persea-fb__review-sheet[open]").waitFor({ state: "hidden" });
      await page.evaluate(() => window.__setMockKeyboardHeight(0, 0));
      await page.locator(".persea-fb__inline-marker").waitFor({ state: "visible" });

      // 13d. Tap mobile inline marker -> opens Thread Sheet; tap Edit -> Back returns to Thread Sheet!
      await page.locator(".persea-fb__inline-marker").first().click();
      await page.locator(".persea-fb__review-sheet[open] .persea-fb__inline-thread").waitFor({ state: "visible" });
      assert.equal(await page.locator(".persea-fb__review-sheet[open] .persea-fb__review-ins").textContent(), "count = 77");
      await page.locator(".persea-fb__review-sheet[open] .persea-fb__thread-edit-btn").click();
      await page.locator(".persea-fb__review-sheet[open] .persea-fb__inline-suggest-input").waitFor({ state: "visible" });
      assert.equal(await page.locator(".persea-fb__review-sheet[open] .persea-fb__inline-cancel").textContent(), "Back");
      await page.locator(".persea-fb__review-sheet[open] .persea-fb__inline-cancel").click();
      await page.locator(".persea-fb__review-sheet[open] .persea-fb__inline-thread").waitFor({ state: "visible" });
      await page.locator('.persea-fb__review-sheet[open] button[aria-label="Close thread"]').click();
      await page.locator(".persea-fb__review-sheet[open]").waitFor({ state: "hidden" });

      // 13e. Tap line gutter 2 on mobile -> bottom bar offers direct 2-tap Suggest edit prefilled with line 2!
      await page.locator('.persea-fb__line[data-line="2"] .persea-fb__gutter').click();
      await page.locator(".persea-fb__mobile-sel-bar").waitFor({ state: "visible" });
      const lineBarText = await page.locator(".persea-fb__mobile-sel-meta").textContent();
      assert.ok(lineBarText.includes("L2"), `${ENGINE}: expected L2 in mobile gutter bar, got ${lineBarText}`);
      await page.locator(".persea-fb__mobile-sel-suggest").click();
      await page.locator(".persea-fb__review-sheet[open] .persea-fb__inline-suggest-input").waitFor({ state: "visible" });
      const linePrefill = await page.locator(".persea-fb__review-sheet[open] .persea-fb__inline-suggest-input").inputValue();
      assert.ok(linePrefill.includes("export function greet"), `${ENGINE}: expected line 2 text prefilled, got ${linePrefill}`);
      await page.locator(".persea-fb__review-sheet[open] .persea-fb__inline-cancel").click();

      // 13f. Landscape touch phone (844x390) STILL routes to top-layer <dialog> sheet (NOT desktop dock)!
      await page.setViewportSize({ width: 844, height: 390 });
      await page.locator('.persea-fb__line[data-line="2"] .persea-fb__gutter').click();
      await page.locator(".persea-fb__mobile-sel-bar").waitFor({ state: "visible" });
      await page.locator(".persea-fb__mobile-sel-suggest").click();
      await page.locator(".persea-fb__review-sheet[open] .persea-fb__inline-suggest-input").waitFor({ state: "visible" });
      assert.equal(await page.locator(".persea-fb__inline-dock").isHidden(), true,
        `${ENGINE}: landscape touch phone must use <dialog> sheet, not desktop inline dock`);
      await page.locator(".persea-fb__review-sheet[open] .persea-fb__inline-cancel").click();

      assert.deepEqual(errors, [], `${ENGINE} mobile review ergonomics errors`);
      await context.close();
    }

    // 14. Mermaid Preview in File Browser Markdown under strict `/file` CSP (`img-src 'self' blob:`):
    //     lazy worker load, 2 consecutive ELK-backed flowcharts + sequence + ER in the SAME worker,
    //     invalid Mermaid graceful fallback, Diagram <-> Source toggle, Comments highlight preservation,
    //     and ZERO console/page/CSP errors.
    {
      const mermaidMd = [
        "# Architecture Diagrams",
        "",
        "Intro paragraph before diagrams.",
        "",
        "```mermaid",
        "graph TD",
        "  A[Client] --> B[Frontdoor]",
        "  B --> C[Broker]",
        "```",
        "",
        "```mermaid",
        "flowchart LR",
        "  X[Metadata: v2] --> Y[GET data: json]",
        "  Y --> Z[Store]",
        "```",
        "",
        "```mermaid",
        "sequenceDiagram",
        "  Browser->>Server: GET /api/notes",
        "  Server-->>Browser: 200 OK",
        "```",
        "",
        "```mermaid",
        "erDiagram",
        "  USER ||--o{ NOTE : writes",
        "```",
        "",
        "```mermaid",
        "this is definitely not valid mermaid syntax $$$",
        "```",
        "",
        "Trailing paragraph with reviewable phrase alpha beta gamma.",
        "",
      ].join("\n");
      const files = buildMockFiles();
      files.local.entries["/srv/repo/diagrams.md"] = {
        stat: {
          root_label: "repo",
          root_path: "/srv/repo",
          path: "/srv/repo/diagrams.md",
          rel_path: "diagrams.md",
          name: "diagrams.md",
          kind: "file",
          size: mermaidMd.length,
          mod_time: Math.floor(Date.now() / 1000),
          sniffed_mime: "text/plain; charset=utf-8",
          is_binary: false,
        },
        content: mermaidMd,
      };
      await control({
        reset: true,
        sessions: ["ws01"],
        fileBrowserRealms: ["local"],
        reviewRealms: ["local"],
        fileBrowserData: files,
      });
      const context = await browser.newContext({ viewport: { width: 1280, height: 840 }, ignoreHTTPSErrors: true });
      const page = await context.newPage();
      const errors = [];
      const cspViolations = [];
      attachConsoleGate(page, errors);
      await page.addInitScript(() => {
        window.__cspViolations = [];
        document.addEventListener("securitypolicyviolation", (e) => {
          window.__cspViolations.push(`${e.violatedDirective}:${e.blockedURI}`);
        });
      });

      // Plain non-Mermaid Markdown must NOT fetch mermaid-worker.js!
      await page.goto(`${fixture.origin}/file?realm=local&path=%2Fsrv%2Frepo%2FREADME.md`);
      await page.waitForSelector(".persea-fb__markdown h1");
      assert.equal((await snap()).requestsByPath["/mermaid-worker.js"] || 0, 0,
        `${ENGINE}: non-Mermaid Markdown must not fetch mermaid-worker.js`);

      // Navigate to Mermaid Markdown: worker loads lazily and renders all 4 valid diagrams (incl. 2 consecutive ELK flowcharts).
      await page.goto(`${fixture.origin}/file?realm=local&path=%2Fsrv%2Frepo%2Fdiagrams.md`);
      await page.waitForFunction(() => document.querySelectorAll(".persea-mermaid .persea-mermaid__img").length === 4, null, { timeout: 15_000 });
      await page.waitForSelector('pre[data-fence="mermaid"][data-mermaid-state="fallback"]', { timeout: 10_000 });

      const mermaidCheck = await page.evaluate(async () => {
        const imgs = Array.from(document.querySelectorAll(".persea-mermaid__img"));
        await Promise.all(imgs.map((img) => img.complete ? Promise.resolve() : new Promise((res) => { img.onload = res; img.onerror = res; })));
        return imgs.map((img) => ({
          isBlob: img.src.startsWith("blob:"),
          complete: img.complete,
          w: img.naturalWidth,
          h: img.naturalHeight,
        }));
      });
      assert.equal(mermaidCheck.length, 4, `${ENGINE}: expected 4 rendered Mermaid diagrams`);
      for (const [idx, item] of mermaidCheck.entries()) {
        assert.equal(item.isBlob, true, `${ENGINE}: diagram #${idx} must render via blob: URL`);
        assert.equal(item.complete && item.w > 0 && item.h > 0, true, `${ENGINE}: diagram #${idx} failed to decode (${JSON.stringify(item)})`);
      }
      assert.ok(((await snap()).requestsByPath["/mermaid-worker.js"] || 0) >= 1,
        `${ENGINE}: Mermaid document must lazily load /mermaid-worker.js`);

      // Toggle Diagram -> Source -> Diagram on first block.
      const firstBlock = page.locator(".persea-mermaid").first();
      await firstBlock.locator(".persea-mermaid__toggle").click();
      assert.equal(await firstBlock.getAttribute("data-mermaid-mode"), "source");
      assert.equal(await firstBlock.locator(".persea-mermaid__toggle").textContent(), "Diagram");
      assert.equal(await firstBlock.locator("pre").isVisible(), true);
      await firstBlock.locator(".persea-mermaid__toggle").click();
      assert.equal(await firstBlock.getAttribute("data-mermaid-mode"), "diagram");
      assert.equal(await firstBlock.locator(".persea-mermaid__toggle").textContent(), "Source");

      // Add a Comment on trailing paragraph after diagrams & verify highlight stays intact across Mermaid toggle.
      const selected = await page.evaluate(() => {
        const paras = Array.from(document.querySelectorAll(".persea-fb__markdown p"));
        const p = paras.find((el) => (el.textContent || "").includes("alpha beta gamma"));
        if (!p || !p.firstChild) return false;
        const text = p.firstChild.nodeValue || "";
        const idx = text.indexOf("alpha beta gamma");
        if (idx < 0) return false;
        const range = document.createRange();
        range.setStart(p.firstChild, idx);
        range.setEnd(p.firstChild, idx + "alpha beta gamma".length);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
        return true;
      });
      assert.equal(selected, true, `${ENGINE}: failed to select phrase after Mermaid diagrams`);
      await page.locator(".persea-fb__sel-pill-comment").click();
      await page.locator(".persea-fb__inline-comment-input").fill("Verify diagram alignment");
      await page.locator(".persea-fb__inline-save").click();
      await page.locator(".persea-fb__inline-marker").waitFor({ state: "visible" });
      await firstBlock.locator(".persea-mermaid__toggle").click();
      assert.equal(await page.locator(".persea-fb__inline-marker").count(), 1, `${ENGINE}: comment marker must survive Mermaid Source toggle`);

      // Comment anchored inside Mermaid source stays anchored on the `.persea-mermaid` wrapper in Diagram mode (not top=0!).
      const selectedSource = await page.evaluate(() => {
        const code = document.querySelector(".persea-mermaid pre code");
        if (!code) return false;
        const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const text = n.nodeValue || "";
          const idx = text.indexOf("Frontdoor");
          if (idx >= 0) {
            const range = document.createRange();
            range.setStart(n, idx);
            range.setEnd(n, idx + "Frontdoor".length);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
            document.dispatchEvent(new Event("selectionchange"));
            return true;
          }
        }
        return false;
      });
      assert.equal(selectedSource, true, `${ENGINE}: failed to select "Frontdoor" in Mermaid source`);
      await page.locator(".persea-fb__sel-pill-comment").click();
      await page.locator(".persea-fb__inline-comment-input").fill("Check frontdoor node");
      await page.locator(".persea-fb__inline-save").click();
      await page.waitForFunction(() => document.querySelectorAll(".persea-fb__inline-marker").length === 2);
      // Toggle back to Diagram mode: the source-anchored marker must align with the `.persea-mermaid` wrapper (> 20px), not 0!
      await firstBlock.locator(".persea-mermaid__toggle").click();
      const markerTopCheck = await page.evaluate(() => {
        const wrapper = document.querySelector(".persea-mermaid");
        const stage = document.querySelector(".persea-fb__doc-stage");
        const markers = Array.from(document.querySelectorAll(".persea-fb__inline-marker"));
        if (!wrapper || !stage || markers.length < 2) return null;
        const wrapperTop = Math.max(0, wrapper.getBoundingClientRect().top - stage.getBoundingClientRect().top);
        const tops = markers.map((m) => m.getBoundingClientRect().top - stage.getBoundingClientRect().top);
        return { wrapperTop, tops };
      });
      assert.ok(markerTopCheck, `${ENGINE}: missing marker geometry check`);
      assert.ok(
        markerTopCheck.tops.some((t) => Math.abs(t - markerTopCheck.wrapperTop) <= 16),
        `${ENGINE}: Mermaid source comment marker must stay near wrapper top (${markerTopCheck.wrapperTop}), got ${JSON.stringify(markerTopCheck.tops)}`,
      );
      assert.match(await firstBlock.getAttribute("class"), /persea-fb__note-block/, `${ENGINE}: a comment on hidden Mermaid source must mark its diagram`);
      const diagramInView = () => {
        const { top, bottom } = document.querySelector(".persea-mermaid").getBoundingClientRect();
        return top >= 0 && bottom <= innerHeight;
      };
      await page.locator(".persea-fb__markdown p").last().scrollIntoViewIfNeeded();
      assert.equal(await page.evaluate(diagramInView), false, `${ENGINE}: the commented diagram must start out of view`);
      await page.locator(".persea-fb__notes-toggle-btn").click();
      await page.locator(".persea-fb__review-card", { hasText: "Check frontdoor node" }).locator(".persea-fb__review-jump").click();
      await page.waitForFunction(diagramInView);

      cspViolations.push(...(await page.evaluate(() => window.__cspViolations || [])));
      assert.deepEqual(cspViolations, [], `${ENGINE} Mermaid CSP violations: ${cspViolations.join(", ")}`);
      assert.deepEqual(errors, [], `${ENGINE} Mermaid preview errors`);
      await context.close();
    }

    // 13. Home-relative `~/...` links, `:start-end` range highlighting, 404/403 suppression,
    //     home link immunity to pane `cd`, touch tap pill, deep-line chunk jump, and past-EOF banner.
    {
      const nowIso = new Date().toISOString();
      const homeFiles = buildMockFiles();
      const homeAgents = [
        "# Agent Rules",
        "Always check tests first.",
        "Keep previews responsive.",
        "End of rules.",
        "",
      ].join("\n");
      homeFiles.local.home_dir = "/home/demo";
      homeFiles.local.roots.push({ label: "home-agent", path: "/home/demo/.agent" });
      homeFiles.local.entries["/home/demo/.agent"] = {
        stat: { root_label: "home-agent", root_path: "/home/demo/.agent", path: "/home/demo/.agent", rel_path: ".", name: ".agent", kind: "dir", size: 0, mod_time: nowIso },
        list: {
          root_label: "home-agent",
          root_path: "/home/demo/.agent",
          path: "/home/demo/.agent",
          truncated: false,
          entries: [
            { name: "AGENTS.md", path: "/home/demo/.agent/AGENTS.md", kind: "file", size: homeAgents.length, mod_time: nowIso },
          ],
        },
      };
      homeFiles.local.entries["/home/demo/.agent/AGENTS.md"] = {
        stat: { root_label: "home-agent", root_path: "/home/demo/.agent", path: "/home/demo/.agent/AGENTS.md", rel_path: "AGENTS.md", name: "AGENTS.md", kind: "file", size: homeAgents.length, mod_time: nowIso, sniffed_mime: "text/plain; charset=utf-8", is_binary: false },
        content: homeAgents,
      };

      await control({
        reset: true,
        sessions: ["ws01"],
        fileBrowserRealms: ["local"],
        fileBrowserData: homeFiles,
      });
      await control({ session: "ws01", panePath: "/srv/repo" });
      const modifier = process.platform === "darwin" ? "Meta" : "Control";
      const context = await browser.newContext({ viewport: { width: 1280, height: 820 }, ignoreHTTPSErrors: true });
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(`pageerror: ${e}`));
      page.on("console", (m) => {
        if (m.type() !== "error" && m.type() !== "warning") return;
        const text = m.text();
        if (m.type() === "error" && /Failed to load resource:.*(?:404|403)\b/.test(text)) return;
        errors.push(`console.${m.type()}: ${text}`);
      });
      page.on("response", (r) => {
        if (r.status() >= 400) {
          const expectedMissing = r.status() === 404 && r.url().includes("/api/files/stat") && r.url().includes("missing.md");
          const expectedForbidden = r.status() === 403 && r.url().includes("/api/files/stat") && r.url().includes("outside.md");
          if (!expectedMissing && !expectedForbidden) errors.push(`HTTP ${r.status()} ${r.url()}`);
        }
      });

      await page.goto(`${fixture.origin}/`);
      await page.locator(".session-open-action").first().click();
      await page.waitForSelector(".persea-unified-xterm .xterm-rows");
      await page.waitForFunction(() => document.querySelector(".persea-unified-tag")?.querySelector("[data-state='live']") !== null);
      await control({
        session: "ws01",
        writeLive: [
          "",
          "Home ~/.agent/AGENTS.md:2-3 and range src/app.ts:2-4",
          "Bad ~/.agent/missing.md and ~/outside.md",
          "Deep /srv/repo/src/large.ts:4995 and eof /srv/repo/src/app.ts:9999",
          "",
        ].join("\r\n"),
      });
      await page.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent || "").includes("app.ts:9999"));
      await page.waitForTimeout(200);

      const pointForNeedle = (needle) => page.evaluate((text) => {
        const rows = [...document.querySelectorAll(".xterm-rows > div")];
        const rowEl = rows.find((el) => (el.textContent || "").includes(text));
        if (!rowEl) return null;
        const r = rowEl.getBoundingClientRect();
        const screen = document.querySelector(".xterm-screen").getBoundingClientRect();
        const cellW = screen.width / 80;
        const idx = (rowEl.textContent || "").indexOf(text);
        return { x: r.left + (idx + Math.floor(text.length / 2)) * cellW, y: r.top + r.height / 2 };
      }, needle);

      // 13a. Missing ~/... (404) and outside-roots ~/... (403) stay unhighlighted.
      for (const badNeedle of ["~/.agent/missing.md", "~/outside.md"]) {
        const badPt = await pointForNeedle(badNeedle);
        assert.ok(badPt, `missing token ${badNeedle}`);
        await page.mouse.move(badPt.x, badPt.y);
        await page.keyboard.down(modifier);
        await page.waitForTimeout(240);
        assert.equal(await page.locator(".persea-unified-link-status").isHidden(), true, `${badNeedle} must stay unhighlighted`);
        await page.keyboard.up(modifier);
      }

      // 13b. ~/.agent/AGENTS.md:2-3 highlights with expanded path and opens drawer highlighting lines 2-3.
      const homePt = await pointForNeedle("~/.agent/AGENTS.md:2-3");
      assert.ok(homePt, "missing ~/.agent/AGENTS.md:2-3");
      await page.mouse.move(homePt.x, homePt.y);
      await page.keyboard.down(modifier);
      await page.locator(".persea-unified-link-status:not([hidden])").waitFor({ state: "visible", timeout: 2_500 });
      assert.equal(
        await page.locator(".persea-unified-link-status").getAttribute("data-link-target"),
        "/home/demo/.agent/AGENTS.md#L2-L3",
      );
      await page.mouse.down();
      await page.mouse.up();
      await page.keyboard.up(modifier);

      const drawer = page.locator(".persea-file-drawer");
      await drawer.waitFor({ state: "visible" });
      await page.waitForSelector('.persea-file-drawer .persea-fb__line--target[data-line="2"]');
      await page.waitForSelector('.persea-file-drawer .persea-fb__line--target[data-line="3"]');
      assert.equal(
        await page.locator(".persea-file-drawer__ext").getAttribute("href"),
        "/file?realm=local&path=%2Fhome%2Fdemo%2F.agent%2FAGENTS.md#L2-L3",
      );
      await page.locator('.persea-file-drawer button[aria-label="Close file preview"]').click();
      await drawer.waitFor({ state: "hidden" });

      // 13c. Home link survives pane `cd /srv/docs` (never rebased onto panePath).
      await control({ session: "ws01", panePath: "/srv/docs" });
      await page.waitForTimeout(5_200);
      await page.mouse.move(homePt.x, homePt.y);
      await page.keyboard.down(modifier);
      await page.mouse.down();
      await page.mouse.up();
      await page.keyboard.up(modifier);
      await drawer.waitFor({ state: "visible" });
      assert.equal(
        await page.locator(".persea-file-drawer__ext").getAttribute("href"),
        "/file?realm=local&path=%2Fhome%2Fdemo%2F.agent%2FAGENTS.md#L2-L3",
      );
      await page.locator('.persea-file-drawer button[aria-label="Close file preview"]').click();
      await drawer.waitFor({ state: "hidden" });

      // 13d. Relative `:2-4` range highlights lines 2, 3, and 4 after returning panePath to /srv/repo.
      await control({ session: "ws01", panePath: "/srv/repo" });
      const rangePt = await pointForNeedle("src/app.ts:2-4");
      assert.ok(rangePt, "missing src/app.ts:2-4");
      await page.mouse.move(rangePt.x, rangePt.y);
      await page.keyboard.down(modifier);
      await page.mouse.down();
      await page.mouse.up();
      await page.keyboard.up(modifier);
      await drawer.waitFor({ state: "visible" });
      await page.waitForSelector('.persea-file-drawer .persea-fb__line--target[data-line="2"]');
      await page.waitForSelector('.persea-file-drawer .persea-fb__line--target[data-line="3"]');
      await page.waitForSelector('.persea-file-drawer .persea-fb__line--target[data-line="4"]');
      assert.equal(
        await page.locator(".persea-file-drawer__ext").getAttribute("href"),
        "/file?realm=local&path=%2Fsrv%2Frepo%2Fsrc%2Fapp.ts#L2-L4",
      );
      await page.locator('.persea-file-drawer button[aria-label="Close file preview"]').click();
      await drawer.waitFor({ state: "hidden" });

      // 13e. Deep line jump (line 4995 in 5000-line file) un-defers target chunk & scrolls into view.
      const deepPt = await pointForNeedle("/srv/repo/src/large.ts:4995");
      assert.ok(deepPt, "missing large.ts:4995");
      await page.mouse.move(deepPt.x, deepPt.y);
      await page.keyboard.down(modifier);
      await page.mouse.down();
      await page.mouse.up();
      await page.keyboard.up(modifier);
      await drawer.waitFor({ state: "visible" });
      await page.waitForSelector('.persea-file-drawer .persea-fb__line--target[data-line="4995"]');
      const deepCheck = await page.evaluate(async () => {
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const row = document.querySelector('.persea-file-drawer .persea-fb__line--target[data-line="4995"]');
        const chunk = row?.closest(".persea-fb__code-chunk");
        const body = document.querySelector(".persea-file-drawer .persea-fb__body");
        if (!row || !chunk || !body) return null;
        const rr = row.getBoundingClientRect();
        const br = body.getBoundingClientRect();
        return {
          deferred: chunk.classList.contains("persea-fb__code-chunk--deferred"),
          visible: rr.bottom > br.top && rr.top < br.bottom,
          text: row.textContent || "",
        };
      });
      assert.ok(deepCheck && !deepCheck.deferred && deepCheck.visible && deepCheck.text.includes("marker4995"),
        `${ENGINE}: deep line 4995 must un-defer target chunk and scroll into view: ${JSON.stringify(deepCheck)}`);
      await page.locator('.persea-file-drawer button[aria-label="Close file preview"]').click();
      await drawer.waitFor({ state: "hidden" });

      // 13f. Past-EOF line anchor shows explicit info banner without error, and clicking
      //      a valid line number clears the stale banner cleanly.
      const eofPt = await pointForNeedle("/srv/repo/src/app.ts:9999");
      assert.ok(eofPt, "missing app.ts:9999");
      await page.mouse.move(eofPt.x, eofPt.y);
      await page.keyboard.down(modifier);
      await page.mouse.down();
      await page.mouse.up();
      await page.keyboard.up(modifier);
      await drawer.waitFor({ state: "visible" });
      await page.waitForFunction(() => (document.querySelector(".persea-file-drawer .persea-fb__banner")?.textContent || "").includes("Line 9999 is past the end of this file"));
      assert.equal(await page.locator(".persea-file-drawer .persea-fb__banner").getAttribute("data-tone"), "info");
      await page.locator('.persea-file-drawer .persea-fb__line[data-line="2"] .persea-fb__gutter').click();
      assert.equal(await page.locator(".persea-file-drawer .persea-fb__banner").isHidden(), true, "clicking a valid line must clear stale past-EOF banner");
      await page.locator('.persea-file-drawer button[aria-label="Close file preview"]').click();
      await drawer.waitFor({ state: "hidden" });

      assert.deepEqual(errors, [], `${ENGINE} home/range/deep-line desktop errors`);
      await context.close();

      // 13g. Mobile touch tap on ~/.agent/AGENTS.md:2-3 opens action pill & previews file.
      const touchCtx = await browser.newContext({
        viewport: { width: 390, height: 664 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 2,
        ignoreHTTPSErrors: true,
      });
      const touchPage = await touchCtx.newPage();
      const touchErrors = [];
      attachConsoleGate(touchPage, touchErrors);
      await touchPage.goto(`${fixture.origin}/`);
      await touchPage.locator(".session-open-action").first().click();
      await touchPage.waitForSelector(".persea-unified-xterm .xterm-rows");
      await touchPage.waitForFunction(() => document.querySelector(".persea-unified-tag")?.querySelector("[data-state='live']") !== null);
      await control({
        session: "ws01",
        writeLive: "\r\nTap ~/.agent/AGENTS.md:2-3 here\r\nline-below-1\r\nline-below-2\r\nline-below-3\r\nline-below-4\r\nprompt $ ",
      });
      await touchPage.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent || "").includes("prompt $"));
      await touchPage.waitForTimeout(200);
      await touchPage.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });
      const touchPt = await touchPage.evaluate(() => {
        const rows = [...document.querySelectorAll(".xterm-rows > div")];
        const rowEl = rows.find((el) => (el.textContent || "").includes("Tap ~/.agent/AGENTS.md:2-3"));
        if (!rowEl) return null;
        const geomText = document.querySelector(".persea-unified-geometry")?.textContent || "";
        const m = /(\d+)\s*[×x]\s*(\d+)/.exec(geomText);
        const cols = m ? Number(m[1]) : 80;
        const r = rowEl.getBoundingClientRect();
        const screen = document.querySelector(".xterm-screen").getBoundingClientRect();
        const cellW = screen.width / cols;
        const idx = (rowEl.textContent || "").indexOf("~/.agent/AGENTS.md:2-3");
        return { x: r.left + (idx + 8) * cellW, y: r.top + r.height / 2 };
      });
      assert.ok(touchPt, `${ENGINE}: missing touch home link coords`);
      await touchPage.touchscreen.tap(touchPt.x, touchPt.y);
      await touchPage.locator(".persea-unified-link-pill").waitFor({ state: "visible", timeout: 2_500 });
      const pillLabel = await touchPage.locator(".persea-unified-link-pill__url").textContent();
      assert.equal(pillLabel, "/home/demo/.agent/AGENTS.md#L2-L3");
      await touchPage.locator(".persea-unified-link-pill__open").click();
      await touchPage.locator(".persea-file-drawer").waitFor({ state: "visible" });
      await touchPage.waitForSelector('.persea-file-drawer .persea-fb__line--target[data-line="2"]');
      await touchPage.waitForSelector('.persea-file-drawer .persea-fb__line--target[data-line="3"]');
      assert.deepEqual(touchErrors, [], `${ENGINE} touch home link errors`);
      await touchCtx.close();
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
