"use strict";

// The terminal's ordered renderer and resume point, in a real browser. A
// geometry applies between the output around it, a new admission's reset
// follows the output queued before it, the page offers only a position its
// terminal has parsed, and a resumed admission is accepted only when it
// continues exactly what the terminal shows.
const fs = require("fs");
const http = require("http");
const path = require("path");

const UI = path.resolve(__dirname, "..");
const ENGINE = process.env.PERSEA_RESUME_ENGINE || "chromium";
const MODULE = process.env.PERSEA_PLAYWRIGHT_MODULE || require.resolve("playwright");
const NONCE = "AAAAAAAAAAAAAAAAAAAAAA";
const CSP = `default-src 'self'; script-src 'self' 'nonce-${NONCE}'; style-src 'self' 'nonce-${NONCE}'; connect-src 'self'; img-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`;
const STREAM = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="persea-style-nonce" content="${NONCE}"><link rel="stylesheet" href="/app.css"><title>Resume order harness</title></head>
<body><main id="resume-host"></main><script nonce="${NONCE}" src="/resume_order_browser_harness.js"></script></body></html>`;

function assert(value, message) { if (!value) throw new Error(`RESUME_ORDER_ASSERTION: ${message}`); }
const same = (actual, expected, label) => assert(JSON.stringify(actual) === JSON.stringify(expected), `${label}: ${JSON.stringify(actual)}, want ${JSON.stringify(expected)}`);

async function main() {
  const playwright = require(MODULE);
  const files = new Map([
    ["/app.css", [path.join(UI, "dist/app.css"), "text/css"]],
    ["/resume_order_browser_harness.js", [path.join(UI, "dist/test/resume_order_browser_harness.js"), "text/javascript"]],
  ]);
  const fontsDir = path.join(UI, "dist/fonts");
  if (fs.existsSync(fontsDir)) {
    for (const entry of fs.readdirSync(fontsDir)) {
      if (entry.endsWith(".woff2")) files.set(`/fonts/${entry}`, [path.join(fontsDir, entry), "font/woff2"]);
    }
  }
  const server = http.createServer((request, response) => {
    response.setHeader("Content-Security-Policy", CSP);
    if (request.url === "/") { response.setHeader("Content-Type", "text/html"); response.end(HTML); return; }
    if (request.url === "/favicon.ico") { response.writeHead(204); response.end(); return; }
    if (request.method === "GET" && request.url === "/api/keyboard-preferences") {
      response.setHeader("Content-Type", "application/json");
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("ETag", '"0"');
      response.end(JSON.stringify({ version: 1, layout: { bar: ["key:escape:0"], favorites: ["key:enter:0"] }, prefixes: { tmux: "key:b:1" }, revision: 0, stored: false, available: true }));
      return;
    }
    const entry = files.get(request.url);
    if (!entry) { response.writeHead(404); response.end("not found"); return; }
    response.setHeader("Content-Type", entry[1]); response.end(fs.readFileSync(entry[0]));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    browser = await playwright[ENGINE].launch({ headless: true, ...(ENGINE === "chromium" ? { executablePath: require("./browser_path.cjs")(), args: ["--no-sandbox"] } : {}) });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
    await page.goto(`http://127.0.0.1:${server.address().port}`, { waitUntil: "load" });
    await page.waitForFunction(() => document.body?.dataset.resumeReady === "true");
    const run = (name, ...args) => page.evaluate(([method, values]) => window.__resume[method](...values), [name, args]);

    const order = await run("geometryBetweenOutput");
    same(order.lines, ["first", `${" ".repeat(79)}X`, `${" ".repeat(119)}Y`], "geometry between output");
    assert(order.columns === 120 && order.queued === null && order.offer === `persea-resume.${STREAM}.4.23`, `geometry between output: ${JSON.stringify(order)}`);

    same((await run("resetAfterQueuedOutput")).lines, ["NEW"], "reset after queued output");

    const resumed = await run("resumeContinues");
    assert(resumed.offer === `persea-resume.${STREAM}.2.12`, `offer ${resumed.offer}`);
    same(resumed.resumed.lines, ["first-second-third"], "resumed admission");
    assert(resumed.resumed.finalized.length === 0 && resumed.resumed.ready === 1, `resumed admission: ${JSON.stringify(resumed.resumed)}`);
    same(resumed.after.lines, ["first-second-third-fourth"], "output after a resumed admission");
    assert(resumed.after.offer === `persea-resume.${STREAM}.3.25`, `point after a resumed admission: ${resumed.after.offer}`);

    for (const variant of ["never offered", "point moved", "output queued", "other stream", "other geometry", "position behind", "replay does not follow"]) {
      const refused = await run("resumeRefused", variant);
      same(refused.finalized.map((entry) => entry.cause), ["ADMISSION_INVARIANT"], variant);
      assert(refused.offer === null && refused.ready === 0, `${variant}: ${JSON.stringify(refused)}`);
    }

    const superseded = await run("supersededGeometry");
    assert(superseded.offer === `persea-resume.${STREAM}.3.8`, `superseded geometry offer ${superseded.offer}`);
    assert(superseded.resumed.finalized.length === 0 && superseded.resumed.ready === 1 && superseded.resumed.columns === 120, `superseded geometry: ${JSON.stringify(superseded.resumed)}`);

    const replay = await run("resumedReplaySuperseded");
    assert(replay.accepted && replay.offer === null, `a resumed replay parsed after its connection ended: ${JSON.stringify(replay)}`);
    same(replay.lines, ["first-a-b"], "a resumed replay parsed after its connection ended");

    for (const cut of ["csi", "osc", "utf-8"]) same((await run("cutShortThenWholeStream", cut)).lines, ["HELLO", "WORLD"], `whole stream after a connection lost inside ${cut}`);

    const offer = await run("offerWaitsForTheRenderer");
    assert(offer.queued === null && offer.drained === `persea-resume.${STREAM}.2.10`, `offer while output is queued: ${JSON.stringify(offer)}`);

    const fit = await run("fitWhileGeometryQueued");
    assert(fit.whileQueued.requests === 0 && !fit.whileQueued.fitPending && fit.requests === 1 && fit.fitPending && fit.inputsWhileSealed === 0 && fit.rows === 30,
      `Fit while a geometry is queued: ${JSON.stringify(fit)}`);

    const gap = await run("positionGap");
    same(gap.lines, ["first-more"], "position gap");
    assert(gap.offer === null && gap.finalized.length === 0, `position gap: ${JSON.stringify(gap)}`);

    const multiCp = await run("multiChunkCheckpointResume");
    same(multiCp.afterBacklog.lines, ["CP1-CP2-CP3-DELTA"], "multi-chunk checkpoint lines");
    assert(multiCp.acks === 3 && multiCp.offer === `persea-resume.${STREAM}.51.800006`, `multi-chunk checkpoint offer/acks: ${JSON.stringify(multiCp)}`);
    same(multiCp.resumed.lines, ["CP1-CP2-CP3-DELTA-NEXT"], "resumed after multi-chunk checkpoint");
    assert(multiCp.resumed.finalized.length === 0 && multiCp.resumed.ready === 1, `resumed after multi-chunk checkpoint: ${JSON.stringify(multiCp.resumed)}`);

    const singleCp = await run("singleChunkCheckpointResume");
    assert(singleCp.admitted.offer === `persea-resume.${STREAM}.40.500000`, `single-chunk checkpoint offer: ${JSON.stringify(singleCp.admitted)}`);
    same(singleCp.after.lines, ["COMPACT-TAIL"], "single-chunk checkpoint tail");
    assert(singleCp.after.offer === `persea-resume.${STREAM}.41.500005`, `single-chunk checkpoint after: ${JSON.stringify(singleCp.after)}`);

    const nonCompacted = await run("nonCompactedPrepareRejectsGapAnchor");
    assert(nonCompacted.shortGapOffer === null && nonCompacted.noPosOffer === null, `non-compacted prepare must reject gap/positionless anchor: ${JSON.stringify(nonCompacted)}`);

    const coalesce = await run("backlogCoalesceOrderingAndGap");
    same(coalesce.ordered.lines, ["H0-A-B", `${" ".repeat(99)}Z`], "coalesced backlog with geometry");
    assert(coalesce.acks === 3 && coalesce.syncAcks === 2 && coalesce.ordered.columns === 100 && coalesce.ordered.offer === `persea-resume.${STREAM}.5.15`, `coalesced backlog state: ${JSON.stringify(coalesce)}`);
    same(coalesce.gapped.lines, ["G0-ok-gap"], "coalesced backlog position gap lines");
    assert(coalesce.gapped.offer === null && coalesce.gapped.finalized.length === 0, `coalesced backlog position gap: ${JSON.stringify(coalesce.gapped)}`);

    assert(errors.length === 0, `browser errors: ${JSON.stringify(errors)}`);
    await context.close();
    console.log(`resume order ${ENGINE}: PASS (geometry between output, ordered reset, resumed admission, 7 refused resumes, superseded geometry and replay, cut-short sequences, offer timing, Fit while geometry queued, position gap, single/multi-chunk checkpoints, backlog coalescing)`);
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => { console.error(error && error.stack || error); process.exitCode = 1; });
