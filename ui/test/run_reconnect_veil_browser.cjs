"use strict";

// Reconnect freeze-frame veil & pre-paint color-scheme regression suite.
// Verifies that non-resumed same-session re-admissions (generation_rotated,
// broker restart) hold a frozen DOM copy of the previous terminal viewport
// across terminal.reset() + replay + progressive post-COMMIT backlog so zero
// blank frames occur, while alignment, opacity, scroll offset, search-overlay
// masking, quiet-pill suppression + expiry, and every guard (hard cap, observe
// mode, second drop, synchronized output, user input, resize, manual zoom,
// failure notice, refit, history reload, session switch) behave strictly and
// cleanly in both Chromium and WebKit.

const assert = require("node:assert/strict");
const http = require("node:http");
const https = require("node:https");
const path = require("node:path");
const { startWorkspaceFixture } = require("./workspace_fixture.cjs");
const { launchBrowser } = require("./workspace_browser_helpers.cjs");

const UI = path.resolve(__dirname, "..");
const ENGINE = process.env.PERSEA_VEIL_ENGINE || "chromium";
const DESKTOP = { viewport: { width: 1280, height: 840 }, reducedMotion: "reduce" };

function requestJSON(origin, method, route, body) {
  return new Promise((resolve, reject) => {
    const target = new URL(route, origin);
    const payload = body === undefined ? "" : JSON.stringify(body);
    const req = (target.protocol === "https:" ? https : http).request(target, {
      method,
      rejectUnauthorized: false,
      headers: payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {},
    }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { text += chunk; });
      res.on("end", () => {
        if (res.statusCode !== 200) {
          reject(new Error(`${method} ${route} failed (${res.statusCode}): ${text}`));
          return;
        }
        try { resolve(JSON.parse(text)); } catch (err) { reject(err); }
      });
    });
    req.on("error", reject);
    req.end(payload);
  });
}

const postControl = (origin, body) => requestJSON(origin, "POST", "/__fixture/control", body);

async function mintStandaloneUrl(origin, sessionName, mode = "control") {
  const inv = await requestJSON(origin, "GET", "/api/inventory");
  let target;
  for (const realm of inv.realms || []) {
    for (const server of realm.servers || []) {
      for (const s of server.sessions || []) {
        if (s.name === sessionName) target = s;
      }
    }
  }
  assert.ok(target, `session ${sessionName} not found in inventory`);
  const handle = target.handles?.[mode];
  assert.ok(handle, `missing ${mode} handle for ${sessionName}`);
  const params = new URLSearchParams({
    handle,
    mode,
    engine: "unified-dev",
    name: sessionName,
  });
  if (target.draft_scope) params.set("draft_scope", target.draft_scope);
  return `${origin}/terminal?engine=unified-dev#${params.toString()}`;
}

async function openContext(browser) {
  const context = await browser.newContext({ ...DESKTOP, ignoreHTTPSErrors: true });
  await context.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (e) => {
      window.__cspViolations.push(`${e.violatedDirective}:${e.blockedURI}`);
    });
  });
  const page = await context.newPage();
  const errors = [];
  let allowAttachmentHandle410 = false;
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") {
      const url = m.location()?.url || "";
      if (allowAttachmentHandle410 && m.text().includes("410") && url.includes("/api/attachment-handles")) return;
      errors.push(`console.error: ${m.text()}`);
    }
  });
  const finish = async (label) => {
    const csp = await page.evaluate(() => window.__cspViolations || []);
    assert.deepEqual(csp, [], `${ENGINE} ${label}: CSP violations: ${csp.join(", ")}`);
    assert.deepEqual(errors, [], `${ENGINE} ${label}: console/page errors: ${errors.join(", ")}`);
    await context.close();
  };
  return { context, page, finish, setAllowAttachmentHandle410: (v) => { allowAttachmentHandle410 = v; } };
}

function waitVeilActive(page) {
  return page.waitForFunction(
    () => Boolean(document.querySelector('.persea-unified-veil[data-persea-veil="active"]')),
    undefined,
    { timeout: 8_000 },
  );
}

async function waitLiveStandalone(page, expectedText) {
  await page.waitForFunction((tok) => {
    const dot = document.querySelector('.persea-unified-tag__dot[data-state="live"]');
    const rows = document.querySelector(".persea-unified-scroll .xterm-rows");
    return Boolean(dot && rows && (rows.textContent || "").includes(tok));
  }, expectedText, { timeout: 12_000 });
}

async function readVeilGeometry(page) {
  return page.evaluate(() => {
    const veil = document.querySelector('.persea-unified-veil[data-persea-veil="active"]');
    const vp = document.querySelector(".persea-unified-scroll");
    if (!veil || !vp) return null;
    const vr = veil.getBoundingClientRect();
    const pr = vp.getBoundingClientRect();
    const cs = getComputedStyle(veil);
    const liveSearch = vp.querySelector(".persea-unified-live-search");
    const liveLinks = vp.querySelector(".persea-unified-live-links");
    return {
      opacity: cs.opacity,
      veilRect: { left: vr.left, top: vr.top, width: vr.width, height: vr.height },
      vpClientRect: {
        left: pr.left + vp.clientLeft,
        top: pr.top + vp.clientTop,
        width: vp.clientWidth,
        height: vp.clientHeight,
      },
      veilScrollTop: veil.scrollTop,
      vpScrollTop: vp.scrollTop,
      liveSearchVisibility: liveSearch ? getComputedStyle(liveSearch).visibility : null,
      liveLinksVisibility: liveLinks ? getComputedStyle(liveLinks).visibility : null,
    };
  });
}

function assertVeilAligned(geom, expectedScrollTop, label) {
  assert.ok(geom, `${label}: veil geometry unavailable`);
  assert.equal(geom.opacity, "1", `${label}: veil opacity must be 1`);
  assert.ok(Math.abs(geom.veilRect.left - geom.vpClientRect.left) <= 1.5, `${label}: left mismatch ${JSON.stringify(geom)}`);
  assert.ok(Math.abs(geom.veilRect.top - geom.vpClientRect.top) <= 1.5, `${label}: top mismatch ${JSON.stringify(geom)}`);
  assert.ok(Math.abs(geom.veilRect.width - geom.vpClientRect.width) <= 1.5, `${label}: width mismatch ${JSON.stringify(geom)}`);
  assert.ok(Math.abs(geom.veilRect.height - geom.vpClientRect.height) <= 1.5, `${label}: height mismatch ${JSON.stringify(geom)}`);
  if (expectedScrollTop !== null) {
    assert.ok(Math.abs(geom.veilScrollTop - expectedScrollTop) <= 1.5, `${label}: scrollTop mismatch (${geom.veilScrollTop} vs ${expectedScrollTop})`);
  }
}

async function main() {
  const fixture = await startWorkspaceFixture(UI, { tls: ENGINE === "webkit" });
  const browser = await launchBrowser(ENGINE);
  const origin = fixture.origin;
  try {
    // 1. Pre-paint dark color-scheme meta + zero-blank-frame rotation + aligned veil
    //    + verified quiet pill (.persea-unified-connection) on fast (<750 ms) rotation.
    {
      await postControl(origin, {
        reset: true,
        sessions: ["s01", "s02"],
        preferences: { theme: "persea-midnight" },
      });
      await postControl(origin, { session: "s01", resumeSupported: true });
      const { page, finish } = await openContext(browser);
      const url = await mintStandaloneUrl(origin, "s01", "control");
      await page.goto(url, { waitUntil: "domcontentloaded" });
      assert.equal(await page.locator(".persea-unified-veil").count(), 0, "first open must not engage veil");
      await waitLiveStandalone(page, "fixture-replay s01");

      const schemeInfo = await page.evaluate(() => ({
        meta: document.querySelector('meta[name="color-scheme"]')?.getAttribute("content") ?? null,
        darkScheme: getComputedStyle(document.body).colorScheme,
      }));
      assert.equal(schemeInfo.meta, "dark", "index.html must declare dark pre-paint color-scheme");
      assert.match(schemeInfo.darkScheme, /dark/);

      await postControl(origin, { session: "s01", writeLive: "VEIL_MARKER_LINE_ONE\r\nVEIL_MARKER_LINE_TWO" });
      await waitLiveStandalone(page, "VEIL_MARKER_LINE_TWO");

      await page.evaluate(() => {
        window.__veilSamples = [];
        window.__veilStop = false;
        const sample = () => {
          const veil = document.querySelector(".persea-unified-veil");
          const liveRows = document.querySelector(".persea-unified-scroll .xterm-rows");
          const firstRows = document.querySelector(".xterm-rows");
          const veilRows = veil?.querySelector(".xterm-rows");
          const liveText = (liveRows?.textContent || "").trim();
          const veilText = (veilRows?.textContent || "").trim();
          const statusText = (document.querySelector(".persea-unified-connection")?.textContent || "").trim();
          window.__veilSamples.push({
            hasVeil: Boolean(veil),
            veilOpacity: veil ? getComputedStyle(veil).opacity : null,
            veilTextNonEmpty: veilText.length > 0,
            liveTextNonEmpty: liveText.length > 0,
            firstQueryIsLive: firstRows === liveRows,
            statusText,
          });
          if (!window.__veilStop) requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      });

      const waitVeil = waitVeilActive(page);
      await postControl(origin, {
        session: "s01",
        holdModeMs: 380,
        rotateStream: true,
        closeLive: "generation_rotated",
      });
      await waitVeil;
      const tailGeom = await readVeilGeometry(page);
      assertVeilAligned(tailGeom, null, "tail-rotation");

      await page.waitForFunction(() => (
        document.querySelector('.persea-unified-tag__dot[data-state="live"]') !== null
        && document.querySelector(".persea-unified-veil") === null
        && (document.querySelector(".persea-unified-scroll .xterm-rows")?.textContent || "").includes("VEIL_MARKER_LINE_TWO")
      ), undefined, { timeout: 12_000 });
      await page.waitForTimeout(250);
      const samples = await page.evaluate(() => {
        window.__veilStop = true;
        return window.__veilSamples;
      });

      assert.ok(samples.length > 5, `expected multiple sampled frames, got ${samples.length}`);
      assert.ok(samples.some((s) => s.hasVeil && s.veilOpacity === "1"), "veil must engage visibly during non-resumed generation_rotated replay");
      const blankFrames = samples.filter((s) => !s.hasVeil && !s.liveTextNonEmpty);
      assert.equal(blankFrames.length, 0, `detected ${blankFrames.length} blank frames during rotated reconnect!`);
      assert.ok(samples.filter((s) => s.hasVeil).every((s) => s.veilTextNonEmpty), "veil must always carry cloned non-empty rows");
      assert.ok(samples.every((s) => s.firstQueryIsLive), "querySelector('.xterm-rows') must always hit live viewport first");
      assert.ok(
        samples.every((s) => !s.statusText.includes("Reconnecting")),
        `unexpected reconnecting strip during fast (<750ms) rotation: ${samples.map((s) => s.statusText).filter(Boolean).join(" | ")}`,
      );

      await postControl(origin, { session: "s01", holdModeMs: 0 });
      await finish("rotation-zero-blank");
      console.log(`PASS (${ENGINE}) generation_rotated zero-blank-frame veil + alignment + quiet pill`);
    }

    // 1b. Scrolled-up alignment + Find search-overlay masking + progressive post-COMMIT backlog
    //     (LIVE chunks arriving AFTER COMMIT and BEFORE MODE must stay behind the veil).
    {
      await postControl(origin, { reset: true, sessions: ["s01"] });
      await postControl(origin, { session: "s01", resumeSupported: true });
      const { page, finish } = await openContext(browser);
      await page.goto(await mintStandaloneUrl(origin, "s01", "control"), { waitUntil: "domcontentloaded" });
      await waitLiveStandalone(page, "fixture-replay s01");

      const lines = Array.from({ length: 60 }, (_, i) => `SCROLL_ROW_${String(i + 1).padStart(2, "0")}_MATCH`).join("\r\n");
      await postControl(origin, { session: "s01", writeLive: lines });
      await waitLiveStandalone(page, "SCROLL_ROW_60_MATCH");

      // Open Find and match SCROLL_ROW_ so live search overlay is populated, then
      // scroll up to an interior scrollback position before triggering rotation.
      await page.getByRole("button", { name: "Quick actions", exact: true }).click();
      await page.getByRole("button", { name: "Find in terminal (Ctrl+Shift+F)" }).click();
      await page.locator(".persea-unified-search__input").fill("SCROLL_ROW_");
      await page.waitForFunction(() => document.querySelectorAll(".persea-unified-live-search .persea-unified-search-mark").length > 0);
      const scrollInfo = await page.evaluate(async () => {
        const vp = document.querySelector(".persea-unified-scroll");
        const maxTop = vp.scrollHeight - vp.clientHeight;
        vp.scrollTop = Math.max(20, Math.floor(maxTop / 2));
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        return { top: vp.scrollTop, maxTop };
      });
      assert.ok(scrollInfo.top > 0 && scrollInfo.top < scrollInfo.maxTop - 10, `expected interior scrollTop, got ${JSON.stringify(scrollInfo)}`);
      const preScrollTop = scrollInfo.top;

      const waitVeil = waitVeilActive(page);
      await postControl(origin, {
        session: "s01",
        holdModeMs: 680,
        rotateStream: true,
        closeLive: "generation_rotated",
      });
      await waitVeil;

      const scrolledGeom = await readVeilGeometry(page);
      assertVeilAligned(scrolledGeom, preScrollTop, "scrolled-up-rotation");
      assert.equal(scrolledGeom.liveSearchVisibility, "hidden", "live search highlights must stay hidden beneath active veil");
      assert.equal(scrolledGeom.liveLinksVisibility, "hidden", "live link underlines must stay hidden beneath active veil");

      // Wait until COMMIT is processed (readiness dot is pending & replaying finished) and push
      // progressive post-COMMIT LIVE chunks BEFORE MODE arrives.
      await page.waitForTimeout(100);
      await postControl(origin, { session: "s01", writeLive: "POST_COMMIT_CHUNK_ONE" });
      await page.waitForTimeout(100);
      assert.equal(await page.locator(".persea-unified-veil").count(), 1, "veil must hold across post-COMMIT chunk 1");
      await postControl(origin, { session: "s01", writeLive: "POST_COMMIT_CHUNK_TWO" });
      await page.waitForTimeout(80);
      assert.equal(await page.locator(".persea-unified-veil").count(), 1, "veil must hold across post-COMMIT chunk 2 before MODE");

      // Wait for MODE + 2 rAF veil release and verify live terminal received both progressive chunks
      // and live search visibility returned.
      await page.waitForFunction(() => (
        document.querySelector('.persea-unified-tag__dot[data-state="live"]') !== null
        && document.querySelector(".persea-unified-veil") === null
        && (document.querySelector(".persea-unified-scroll .xterm-rows")?.textContent || "").includes("POST_COMMIT_CHUNK_TWO")
      ), undefined, { timeout: 12_000 });
      const searchVisibleAfter = await page.evaluate(() => getComputedStyle(document.querySelector(".persea-unified-live-search")).visibility);
      assert.equal(searchVisibleAfter, "visible", "live search highlights must return visible after veil drops");

      await postControl(origin, { session: "s01", holdModeMs: 0 });
      await finish("scrolled-search-progressive");
      console.log(`PASS (${ENGINE}) scrolled-up alignment + live search masking + progressive post-COMMIT backlog`);
    }

    // 2. Rose Pine Dawn light theme overrides color-scheme to light.
    {
      await postControl(origin, { reset: true, sessions: ["s01"], preferences: { theme: "rose-pine-dawn" } });
      const { page, finish } = await openContext(browser);
      await page.goto(await mintStandaloneUrl(origin, "s01", "control"), { waitUntil: "domcontentloaded" });
      await waitLiveStandalone(page, "fixture-replay s01");
      const lightScheme = await page.evaluate(() => getComputedStyle(document.body).colorScheme);
      assert.equal(lightScheme, "light", "rose-pine-dawn must switch color-scheme to light");
      await finish("rose-pine-dawn-scheme");
      console.log(`PASS (${ENGINE}) rose-pine-dawn color-scheme: light`);
    }

    // 3. Hard cap (2.5 s) drops veil before a long-held MODE (3.6 s), slow rotation (>750 ms)
    //    surfaces honest Reconnecting status in .persea-unified-connection, AND second drop
    //    while veiled retains the original veil node without cloning a half-replayed screen.
    {
      await postControl(origin, { reset: true, sessions: ["s01"] });
      await postControl(origin, { session: "s01", resumeSupported: true });
      const { page, finish } = await openContext(browser);
      await page.goto(await mintStandaloneUrl(origin, "s01", "control"), { waitUntil: "domcontentloaded" });
      await waitLiveStandalone(page, "fixture-replay s01");
      await postControl(origin, { session: "s01", writeLive: "CAP_AND_DOUBLE_DROP_MARKER" });
      await waitLiveStandalone(page, "CAP_AND_DOUBLE_DROP_MARKER");

      // Second drop while veiled: original veil node must survive intact.
      const waitFirstVeil = waitVeilActive(page);
      await postControl(origin, { session: "s01", holdModeMs: 1_200, rotateStream: true, closeLive: "generation_rotated" });
      await waitFirstVeil;
      await page.evaluate(() => { window.__firstVeil = document.querySelector(".persea-unified-veil"); });
      await postControl(origin, { session: "s01", holdModeMs: 500, rotateStream: true, closeLive: "generation_rotated" });
      await page.waitForTimeout(120);
      const sameVeil = await page.evaluate(() => document.querySelector(".persea-unified-veil") === window.__firstVeil);
      assert.equal(sameVeil, true, "second disconnect while veiled must retain the original veil node");
      await page.waitForFunction(() => (
        document.querySelector('.persea-unified-tag__dot[data-state="live"]') !== null
        && document.querySelector(".persea-unified-veil") === null
      ), undefined, { timeout: 10_000 });

      // Quiet-window suppression + expiry on slow pre-PREPARE rotation:
      // holdPrepareMs=1100 keeps !committed across the 750 ms quiet window, so
      // .persea-unified-connection stays empty at 200 ms and surfaces "Reconnecting" after 750 ms.
      await postControl(origin, { session: "s01", holdPrepareMs: 1_100, rotateStream: true, closeLive: "generation_rotated" });
      await page.waitForTimeout(200);
      const earlyStatus = await page.evaluate(() => (document.querySelector(".persea-unified-connection")?.textContent || "").trim());
      assert.equal(earlyStatus, "", `expected quiet pill at 200 ms during generation_rotated, got ${JSON.stringify(earlyStatus)}`);
      await page.waitForFunction(() => (
        (document.querySelector(".persea-unified-connection")?.textContent || "").includes("Reconnecting")
      ), undefined, { timeout: 2_000 });
      await postControl(origin, { session: "s01", holdPrepareMs: 0 });
      await waitLiveStandalone(page, "CAP_AND_DOUBLE_DROP_MARKER");

      // Hard cap: hold MODE for 3.6 s -> veil must drop by ~2.5 s while MODE is still pending!
      const t0 = Date.now();
      const waitCapVeil = waitVeilActive(page);
      await postControl(origin, { session: "s01", holdModeMs: 3_600, rotateStream: true, closeLive: "generation_rotated" });
      await waitCapVeil;
      await page.waitForFunction(() => document.querySelector(".persea-unified-veil") === null, undefined, { timeout: 3_200 });
      const elapsed = Date.now() - t0;
      const stillPending = await page.evaluate(() => document.querySelector('.persea-unified-tag__dot[data-state="live"]') === null);
      assert.equal(stillPending, true, `veil should drop via 2.5s hard cap before 3.6s MODE arrives (dropped at ${elapsed}ms)`);
      await waitLiveStandalone(page, "CAP_AND_DOUBLE_DROP_MARKER");
      await postControl(origin, { session: "s01", holdModeMs: 0 });
      await finish("hard-cap-and-second-drop");
      console.log(`PASS (${ENGINE}) hard cap (2.5s) + quiet-pill expiry + second-drop preservation`);
    }

    // 4. Observe mode + synchronized output (DEC 2026) open at MODE.
    {
      await postControl(origin, { reset: true, sessions: ["s01"] });
      await postControl(origin, { session: "s01", resumeSupported: true });
      const { page, finish } = await openContext(browser);
      await page.goto(await mintStandaloneUrl(origin, "s01", "observe"), { waitUntil: "domcontentloaded" });
      await waitLiveStandalone(page, "fixture-replay s01");
      await postControl(origin, { session: "s01", writeLive: "OBSERVE_VEIL_MARKER" });
      await waitLiveStandalone(page, "OBSERVE_VEIL_MARKER");

      const waitObsVeil = waitVeilActive(page);
      await postControl(origin, { session: "s01", holdModeMs: 550, rotateStream: true, closeLive: "generation_rotated" });
      await waitObsVeil;
      await page.waitForFunction(() => (
        document.querySelector('.persea-unified-tag__dot[data-state="live"]') !== null
        && document.querySelector(".persea-unified-veil") === null
      ), undefined, { timeout: 10_000 });

      await postControl(origin, { session: "s01", writeLive: "\x1b[?2026hSYNC_PENDING_LINE" });
      await page.waitForTimeout(80);
      const waitSyncVeil = waitVeilActive(page);
      await postControl(origin, { session: "s01", holdModeMs: 0, rotateStream: true, closeLive: "generation_rotated" });
      await waitSyncVeil;
      await page.waitForSelector('.persea-unified-tag__dot[data-state="live"]', { timeout: 8_000 });
      await page.waitForTimeout(180);
      assert.equal(await page.locator(".persea-unified-veil").count(), 1, "veil must remain up while DEC 2026 synchronized output is still open at MODE");
      await postControl(origin, { session: "s01", writeLive: "SYNC_DONE_LINE\x1b[?2026l" });
      await page.waitForFunction(() => (
        document.querySelector(".persea-unified-veil") === null
        && (document.querySelector(".persea-unified-scroll .xterm-rows")?.textContent || "").includes("SYNC_DONE_LINE")
      ), undefined, { timeout: 8_000 });

      await finish("observe-and-sync-output");
      console.log(`PASS (${ENGINE}) observe mode + DEC 2026 synchronized-output release`);
    }

    // 5. Guards that drop an active veil (wheel, resize, manual zoom, failure notice)
    //    + transitions that must NEVER engage a veil (history reload, generation_refit, session switch).
    {
      await postControl(origin, { reset: true, sessions: ["s01", "s02"] });
      await postControl(origin, { session: "s01", resumeSupported: true });
      const { page, finish, setAllowAttachmentHandle410 } = await openContext(browser);
      await page.goto(await mintStandaloneUrl(origin, "s01", "control"), { waitUntil: "domcontentloaded" });
      await waitLiveStandalone(page, "fixture-replay s01");
      await postControl(origin, { session: "s01", writeLive: "GUARD_TEST_MARKER" });
      await waitLiveStandalone(page, "GUARD_TEST_MARKER");

      // 5a. Wheel in viewport drops veil immediately
      const waitWheelVeil = waitVeilActive(page);
      await postControl(origin, { session: "s01", holdModeMs: 1_400, rotateStream: true, closeLive: "generation_rotated" });
      await waitWheelVeil;
      const vpBox = await page.locator(".persea-unified-scroll").boundingBox();
      await page.mouse.move(vpBox.x + vpBox.width / 2, vpBox.y + vpBox.height / 2);
      await page.mouse.wheel(0, -120);
      await page.waitForFunction(() => document.querySelector(".persea-unified-veil") === null, undefined, { timeout: 2_000 });
      await postControl(origin, { session: "s01", holdModeMs: 0 });
      await waitLiveStandalone(page, "GUARD_TEST_MARKER");

      // 5b. Stage resize drops veil immediately
      const waitResizeVeil = waitVeilActive(page);
      await postControl(origin, { session: "s01", holdModeMs: 1_400, rotateStream: true, closeLive: "generation_rotated" });
      await waitResizeVeil;
      await page.setViewportSize({ width: 1020, height: 760 });
      await page.waitForFunction(() => document.querySelector(".persea-unified-veil") === null, undefined, { timeout: 2_000 });
      await page.setViewportSize(DESKTOP.viewport);
      await postControl(origin, { session: "s01", holdModeMs: 0 });
      await waitLiveStandalone(page, "GUARD_TEST_MARKER");

      // 5c. Manual font zoom drops veil immediately
      const waitZoomVeil = waitVeilActive(page);
      await postControl(origin, { session: "s01", holdModeMs: 1_400, rotateStream: true, closeLive: "generation_rotated" });
      await waitZoomVeil;
      await page.locator(".persea-unified-view-disclosure").click();
      await page.locator(".persea-unified-view-popover__zoom-in").click();
      await page.waitForFunction(() => document.querySelector(".persea-unified-veil") === null, undefined, { timeout: 2_000 });
      await page.locator(".persea-unified-view-disclosure").click();
      await postControl(origin, { session: "s01", holdModeMs: 0 });
      await waitLiveStandalone(page, "GUARD_TEST_MARKER");

      // 5d. History reload (forgetResumePoint) must NOT engage veil
      await page.evaluate(() => {
        window.__reloadVeilSeen = false;
        const obs = new MutationObserver(() => {
          if (document.querySelector(".persea-unified-veil")) window.__reloadVeilSeen = true;
        });
        obs.observe(document.body, { childList: true, subtree: true });
        window.__reloadObs = obs;
      });
      await postControl(origin, { session: "s01", holdModeMs: 250 });
      await page.getByRole("button", { name: "Quick actions", exact: true }).click();
      await page.getByRole("button", { name: "Reload available recorded history" }).click();
      await page.waitForTimeout(350);
      await waitLiveStandalone(page, "GUARD_TEST_MARKER");
      const sawVeilOnReload = await page.evaluate(() => {
        window.__reloadObs?.disconnect();
        return window.__reloadVeilSeen;
      });
      assert.equal(sawVeilOnReload, false, "history reload must never engage the freeze-frame veil");
      await postControl(origin, { session: "s01", holdModeMs: 0 });

      // 5e. generation_refit must NOT engage veil
      await page.evaluate(() => {
        window.__refitVeilSeen = false;
        const obs = new MutationObserver(() => {
          if (document.querySelector(".persea-unified-veil")) window.__refitVeilSeen = true;
        });
        obs.observe(document.body, { childList: true, subtree: true });
        window.__refitObs = obs;
      });
      await postControl(origin, { session: "s01", holdModeMs: 250, rotateStream: true, closeLive: "generation_refit" });
      await page.waitForTimeout(350);
      await waitLiveStandalone(page, "GUARD_TEST_MARKER");
      const sawVeilOnRefit = await page.evaluate(() => {
        window.__refitObs?.disconnect();
        return window.__refitVeilSeen;
      });
      assert.equal(sawVeilOnRefit, false, "generation_refit must never engage the freeze-frame veil");

      // 5f. Session switch must NOT engage veil
      await page.evaluate(() => {
        window.__switchVeilSeen = false;
        const obs = new MutationObserver(() => {
          if (document.querySelector(".persea-unified-veil")) window.__switchVeilSeen = true;
        });
        obs.observe(document.body, { childList: true, subtree: true });
        window.__switchObs = obs;
      });
      await page.locator(".persea-unified-tag").click();
      await page.locator('.persea-session-switcher__row[aria-label="Switch to s02"]').click();
      await waitLiveStandalone(page, "fixture-replay s02");
      const sawVeilOnSwitch = await page.evaluate(() => {
        window.__switchObs?.disconnect();
        return window.__switchVeilSeen;
      });
      assert.equal(sawVeilOnSwitch, false, "session switch must never engage the freeze-frame veil");

      // 5g. Terminal failure while veiled drops veil and shows honest failure notice
      await postControl(origin, { session: "s02", resumeSupported: true, writeLive: "FAIL_DROP_MARKER" });
      await waitLiveStandalone(page, "FAIL_DROP_MARKER");
      const waitFailVeil = waitVeilActive(page);
      await postControl(origin, { session: "s02", holdModeMs: 1_400, rotateStream: true, closeLive: "generation_rotated" });
      await waitFailVeil;
      setAllowAttachmentHandle410(true);
      await postControl(origin, { session: "s02", kill: true, killReason: "session_gone" });
      await page.waitForFunction(() => (
        document.querySelector(".persea-unified-veil") === null
        && document.querySelector(".persea-unified-notice:not([hidden])") !== null
      ), undefined, { timeout: 8_000 });

      await finish("guards-and-exclusions");
      console.log(`PASS (${ENGINE}) guards (wheel, resize, zoom, failure) + exclusions (history reload, refit, switch)`);
    }

    console.log(`RECONNECT_VEIL_BROWSER_PASS engine=${ENGINE}`);
  } finally {
    await browser.close();
    await fixture.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
