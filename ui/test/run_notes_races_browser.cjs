"use strict";

// Real-browser (Chromium + WebKit) delayed-response race regression gate for
// NotesDrawer: verifies P1-1..P1-6, P2-1, P2-2, and P3-1 deterministically.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const playwright = require(process.env.PERSEA_PLAYWRIGHT_MODULE || "playwright");

const UI = path.resolve(__dirname, "..");
const ENGINE = process.env.PERSEA_NOTES_ENGINE || "chromium";
const NONCE = "NOTESRACETESTNONCE123456";
const CSP = `default-src 'self'; script-src 'self' 'nonce-${NONCE}'; style-src 'self' 'nonce-${NONCE}'; connect-src 'self'; img-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`;

const HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="persea-csrf" content="test-csrf-token">
  <meta name="persea-style-nonce" content="${NONCE}">
  <link rel="stylesheet" href="/app.css">
</head>
<body>
  <script src="/notes_races_browser_harness.js" nonce="${NONCE}"></script>
</body>
</html>`;

async function main() {
  const bundlePath = path.join(UI, "dist/test/notes_races_browser_harness.js");
  const cssPath = path.join(UI, "dist/app.css");
  assert(fs.existsSync(bundlePath), `missing bundle: ${bundlePath}`);
  assert(fs.existsSync(cssPath), `missing css: ${cssPath}`);

  const server = http.createServer((req, res) => {
    res.setHeader("Content-Security-Policy", CSP);
    if (req.url === "/") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(HTML);
      return;
    }
    if (req.url === "/app.css") {
      res.setHeader("Content-Type", "text/css; charset=utf-8");
      res.end(fs.readFileSync(cssPath));
      return;
    }
    if (req.url === "/notes_races_browser_harness.js") {
      res.setHeader("Content-Type", "text/javascript; charset=utf-8");
      res.end(fs.readFileSync(bundlePath));
      return;
    }
    // The editor uses the bundled font.
    if (/^\/fonts\/[\w-]+\.woff2$/.test(req.url)) {
      res.setHeader("Content-Type", "font/woff2");
      res.end(fs.readFileSync(path.join(UI, "dist", req.url)));
      return;
    }
    if (req.url === "/favicon.ico") {
      res.statusCode = 204;
      res.end();
      return;
    }
    res.statusCode = 404;
    res.end("not found");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const origin = `http://127.0.0.1:${addr.port}`;

  const browser = await playwright[ENGINE].launch({
    headless: true,
    ...(ENGINE === "chromium" ? { executablePath: require("./browser_path.cjs")(), args: ["--no-sandbox"] } : {}),
  });

  try {
    const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(`pageerror: ${e}`));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(`console.error: ${m.text()}`);
    });
    await page.addInitScript(() => {
      window.__cspViolations = [];
      document.addEventListener("securitypolicyviolation", (e) => {
        window.__cspViolations.push(`${e.violatedDirective}:${e.blockedURI}`);
      });
    });

    await page.goto(origin, { waitUntil: "load" });
    const result = await page.evaluate(() => window.__runNotesRaceSuite());
    const csp = await page.evaluate(() => window.__cspViolations);
    assert.deepEqual(csp, [], `unexpected CSP violations: ${JSON.stringify(csp)}`);
    assert.deepEqual(errors, [], `unexpected browser errors: ${JSON.stringify(errors)}`);
    assert.deepEqual(result.failures, [], `notes race failures: ${JSON.stringify(result.failures)}`);
    assert(result.passed.length === 73, `expected 73 race cases to pass, got ${result.passed.length}`);
    console.log(`Notes race regression gate (${ENGINE}): PASS (${result.passed.length} cases)`);
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
