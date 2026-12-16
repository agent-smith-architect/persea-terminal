"use strict";

// Unified tab reopen gate.
//
// The operator's contract: a unified terminal tab that was closed — same tab
// restored, a new tab on the same device, or another device — reopens into
// live control without a hand. Input waits for the control grant, and a
// consumed or expired fragment handle is re-minted from the session identity.
// Operational refusals leave the attachment live; subscriber closes rebuild
// the view from the same session.
//
// Every scenario drives the REAL bundled page in real Chromium against the
// fixture's one-time handles, control lease, takeover offers, source bindings,
// and broker automaton (see unified_reopen_fixture.cjs). The console is
// captured on every document; the only tolerated entry is Chromium's own
// report of the 410 WebSocket refusal a consumed handle MUST produce.

const fs = require("fs");
const os = require("os");
const path = require("path");
const childProcess = require("child_process");
const { startFixture } = require("./unified_reopen_fixture.cjs");
const { assert, browserBinary, delay, freePort, requestJSON, Tab: BaseTab } = require("./unified_browser_lib.cjs");

const UI = path.resolve(__dirname, "..");

// The page facts this gate's scenarios judge.
const STATE = `(() => {
      const notice = document.querySelector(".persea-unified-notice");
      const take = document.querySelector(".persea-unified-notice__take-control");
      const rows = document.querySelector(".xterm-rows");
      const takeRect = take && !take.hidden ? take.getBoundingClientRect() : null;
      const refusal = document.querySelector(".persea-unified-refusal");
      const view = document.querySelector(".persea-unified-view-disclosure");
      const viewRect = view ? view.getBoundingClientRect() : null;
      const fit = document.querySelector('.persea-unified-view-popover .persea-unified-size__fit');
      const fitRect = fit ? fit.getBoundingClientRect() : null;
      return {
        href: location.href,
        ready: document.readyState,
        navigationType: performance.getEntriesByType("navigation")[0]?.type ?? null,
        fatal: document.querySelector(".persea-terminal-fatal")?.textContent ?? null,
        bodyText: (document.body.textContent ?? "").trim().length,
        screen: rows ? rows.textContent ?? "" : "",
        connection: document.querySelector(".persea-unified-connection")?.textContent ?? "",
        phase: document.querySelector(".persea-unified-tag__dot")?.dataset.state ?? null,
        noticeHidden: notice ? notice.hidden : true,
        headline: document.querySelector(".persea-unified-notice__headline")?.textContent ?? "",
        detail: document.querySelector(".persea-unified-notice__detail")?.textContent ?? "",
        code: document.querySelector(".persea-unified-notice__code")?.textContent ?? "",
        dashboardHref: document.querySelector(".persea-unified-notice__dashboard")?.getAttribute("href") ?? "",
        takeHidden: take ? take.hidden : true,
        takeDisabled: take ? take.disabled : true,
        takeText: take?.textContent ?? "",
        takePoint: takeRect ? { x: takeRect.x + takeRect.width / 2, y: takeRect.y + takeRect.height / 2 } : null,
        reloadHandle: (() => { try { return sessionStorage.getItem("persea-unified-terminal-reload-handle-v1") !== null; } catch { return false; } })(),
        refusal: refusal && !refusal.hidden ? refusal.textContent ?? "" : "",
        viewExpanded: view?.getAttribute("aria-expanded") === "true",
        viewPoint: viewRect && viewRect.width > 0 ? { x: viewRect.x + viewRect.width / 2, y: viewRect.y + viewRect.height / 2 } : null,
        fitDisabled: fit ? fit.disabled : true,
        fitPoint: fitRect && fitRect.width > 0 ? { x: fitRect.x + fitRect.width / 2, y: fitRect.y + fitRect.height / 2 } : null,
        terminalRows: (() => { const host = document.querySelector(".xterm"); return host ? Number(host.querySelector(".xterm-rows")?.children.length ?? 0) : 0; })(),
      };
    })()`;

class Tab extends BaseTab {
  static open(name, debugPort, origin) {
    return super.open(name, debugPort, origin, STATE);
  }
}

const isLive = (state) => state.screen.includes("fixture-live") && state.noticeHidden && state.connection === "";
const hasNotice = (state) => !state.noticeHidden;
// no typed failure state may render a blank page.
const nonBlank = (state) => !state.noticeHidden && state.headline.length > 0 && state.detail.length > 0 && state.code.length > 0 && state.dashboardHref === "/";

async function main() {
  const fixture = await startFixture(UI);
  const origin = fixture.origin;
  const control = (input) => requestJSON(`${origin}/__fixture/control`, "POST", input);
  const snapshot = () => requestJSON(`${origin}/__fixture/control`);
  const freshControlHandle = async () => {
    const inventory = await requestJSON(`${origin}/api/inventory`);
    return inventory.realms[0].servers[0].sessions[0].handles.control;
  };
  const unifiedURL = (handle) => `${origin}/terminal?engine=unified-dev#${new URLSearchParams({
    handle, mode: "control", history: "1000", name: "alpha", draft_scope: fixture.draftScope, engine: "unified-dev",
  }).toString()}`;
  const lastAttachment = async () => {
    const current = await snapshot();
    return current.attachments[current.attachments.length - 1];
  };
  // Keys go to whatever has the focus, exactly as an operator's would.
  const typeNatural = async (tab, text) => {
    for (const character of text) {
      const isEnter = character === "\r";
      await tab.cdp.send("Input.dispatchKeyEvent", {
        type: "keyDown",
        text: character,
        key: isEnter ? "Enter" : character,
        unmodifiedText: character,
      });
      await tab.cdp.send("Input.dispatchKeyEvent", {
        type: "keyUp",
        key: isEnter ? "Enter" : character,
      });
    }
  };
  const firstInputIndex = (frames) => frames.findIndex((frame) => frame.startsWith("INPUT:"));

  const debugPort = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "persea-terminal-unified-reopen-"));
  const chrome = childProcess.spawn(browserBinary(), [
    "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
    `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`,
    "--no-first-run", "--no-default-browser-check", "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  const chromeStderr = [];
  let chromeExit = null;
  chrome.stderr.on("data", (chunk) => { if (chromeStderr.length < 64) chromeStderr.push(String(chunk)); });
  chrome.on("exit", (code, signal) => { chromeExit = { code, signal }; });
  const tabs = [];
  const failures = [];
  const evidence = {};
  const fail = (scenario, message, detail) => failures.push(`${scenario}: ${message} ${JSON.stringify(detail)}`);
  try {
    for (let attempt = 0; attempt < 300 && !chromeExit; attempt += 1) {
      try { await requestJSON(`http://127.0.0.1:${debugPort}/json/version`); break; } catch { await delay(100); }
    }
    assert(!chromeExit, `Chrome exited early: ${JSON.stringify({ chromeExit, stderr: chromeStderr.join("").slice(-2_000) })}`);
    const tabA = await Tab.open("A", debugPort, origin);
    tabs.push(tabA);

    // Retired deep links must fail before creating any attachment WebSocket.
    const retiredRoutes = [];
    for (const width of [1280, 390]) {
      await control({ reset: true });
      await tabA.cdp.send("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 1, mobile: width < 500 });
      let socketRequests = 0;
      const countSocket = () => { socketRequests += 1; };
      tabA.cdp.on("Network.webSocketCreated", countSocket);
      const before = await snapshot();
      const retiredURL = origin + "/terminal#" + new URLSearchParams({ handle: await freshControlHandle(), mode: "control", history: "1000" });
      await tabA.navigate(retiredURL);
      const refused = await tabA.waitUntil(state => state.fatal?.includes("engine must be unified-dev"));
      assert(refused.state, "retired terminal deep link did not use existing fatal handling");
      const after = await snapshot();
      assert(socketRequests === 0 && after.counters.websockets === before.counters.websockets, "retired URL created an attachment WebSocket");
      await tabA.navigate(origin + "/terminal");
      assert(await tabA.evaluate('document.querySelector(".dashboard") !== null'), "handleless terminal landing lost Dashboard");
      await tabA.navigate(unifiedURL(await freshControlHandle()));
      assert((await tabA.waitUntil(isLive)).state, "current Unified attachment failed after retired URL refusal");
      assert(await tabA.evaluate('Array.from(document.querySelectorAll("button,a,summary")).every(node => !/legacy/i.test(node.textContent || ""))'), "current menu exposes a Legacy action");
      retiredRoutes.push({ width, refused: true, zeroSockets: true, dashboard: true, unified: true, noLegacyMenu: true });
    }
    evidence.retiredRoutes = retiredRoutes;
    await tabA.cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 844, deviceScaleFactor: 1, mobile: false });

    // --- Precondition: a fresh inventory handle opens into live control ----
    await control({ reset: true });
    const firstURL = unifiedURL(await freshControlHandle());
    await tabA.navigate(firstURL);
    const s0 = await tabA.waitUntil(isLive);
    assert(s0.state, `S0 precondition: a fresh handle did not reach live control: ${JSON.stringify(s0.last)}`);
    await tabA.type("x");
    await delay(150);
    const s0Attachment = await lastAttachment();
    assert(s0Attachment.frames[0] === "READY" && s0Attachment.frames[1] === "MODE_REQUEST" && s0Attachment.inputs.includes("x"),
      `S0 precondition: the live attachment did not carry READY, MODE_REQUEST, then input: ${JSON.stringify(s0Attachment)}`);
    assert(s0.state.reloadHandle, "S0 precondition: the page did not remember a reload handle");
    evidence.s0 = { frames: s0Attachment.frames, navigationType: s0.state.navigationType };

    // --- input-before-control no INPUT before the control grant (the production trigger) ---------
    // The broker refuses INPUT while its automaton is still in observe mode.
    // The page must never emit INPUT — a keystroke OR xterm's focus-in report,
    // which the replayed journal's DECSET 1004 arms — before the MODE grant.
    // Holding the grant opens exactly that window deterministically.
    await control({ reset: true, replayFocusReporting: true, holdModeGrant: true });
    const focusURL = unifiedURL(await freshControlHandle());
    await tabA.navigate(focusURL);
    // The page is committed but ungranted: wait for the request to be recorded.
    const r1Windowed = await tabA.waitUntil((state) => state.screen.includes("fixture-live") || hasNotice(state));
    await delay(150);
    await tabA.type("k"); // a keystroke in the ungranted window
    await delay(200);
    let r1Attachment = await lastAttachment();
    const r1Mode = r1Attachment.frames.indexOf("MODE_REQUEST");
    const r1EarlyInput = r1Attachment.frames.slice(0, r1Mode < 0 ? undefined : r1Mode + 1).some((frame) => frame.startsWith("INPUT:"));
    const r1PreGrantInput = r1Attachment.frames.filter((frame, index) => frame.startsWith("INPUT:") && (r1Attachment.mode !== "CONTROL"));
    evidence.r1 = { frames: r1Attachment.frames, closeReason: r1Attachment.closeReason, refusals: r1Attachment.refusals, windowed: r1Windowed.state ?? r1Windowed.last };
    if (r1EarlyInput || r1PreGrantInput.length > 0 || r1Attachment.closeReason !== null || r1Attachment.refusals !== 0) {
      fail("input-before-control", "the page sent INPUT to the broker before the control grant, so the broker refused it (input_refused)", evidence.r1);
    }
    // Release the grant: the page must now be live and typed input must land.
    await control({ releaseMode: true });
    const r1Live = await tabA.waitUntil(isLive);
    if (!r1Live.state) {
      fail("input-before-control", "after the control grant the page did not reach live control", { evidence: evidence.r1, state: r1Live.last });
    } else {
      // The early "k" was dropped, so typing stays paused until the operator
      // resumes it: the rest of a half-lost command must not reach the shell.
      const resumeRect = `(() => { const b = document.querySelector(".persea-unified-paused:not([hidden]) .persea-unified-paused__resume"); if (!b) return null; const r = b.getBoundingClientRect(); return r.width > 0 ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`;
      const printable = (inputs) => inputs.filter((input) => !/^\x1b\[[IO]$/.test(input));
      await tabA.type("j");
      await delay(150);
      r1Attachment = await lastAttachment();
      const resumePoint = await tabA.evaluate(resumeRect);
      if (printable(r1Attachment.inputs).length > 0 || !resumePoint) {
        fail("input-before-control", "a keystroke dropped before the grant did not pause typing", { resumePoint, inputs: r1Attachment.inputs });
      } else {
        await tabA.trustedClick(resumePoint);
        for (let attempt = 0; attempt < 40 && await tabA.evaluate(resumeRect); attempt += 1) await delay(50);
        await tabA.type("j");
        await delay(150);
        r1Attachment = await lastAttachment();
        if (printable(r1Attachment.inputs).join("") !== "j") fail("input-before-control", "typed input after Resume typing was not delivered exactly once", r1Attachment);
      }
    }

    // --- consumed-handle-reopen consumed handle, fresh document (tab restored / URL reopened) ------
    await control({ replayFocusReporting: true });
    // The fragment still carries the consumed handle; /ws answers 410 before the
    // upgrade. The page must re-mint from the identity in the fragment and land
    // in live control by itself, showing a reconnecting strip on the way.
    const beforeR2 = await snapshot();
    await tabA.navigate(focusURL);
    const r2 = await tabA.waitUntil((state) => isLive(state) || hasNotice(state));
    const afterR2 = await snapshot();
    const r2Attachment = afterR2.attachments[afterR2.attachments.length - 1];
    evidence.r2 = {
      navigationType: (r2.state ?? r2.last)?.navigationType, strips: r2.strips, state: r2.state ?? r2.last,
      inventoryFetches: afterR2.counters.inventory - beforeR2.counters.inventory,
      websockets: afterR2.counters.websockets - beforeR2.counters.websockets,
      frames: r2Attachment?.frames,
    };
    if (!r2.state || !isLive(r2.state)) {
      fail("consumed-handle-reopen", "reopening the unified page with its consumed handle dead-ended instead of re-minting", evidence.r2);
    } else {
      if (!r2.strips.some((text) => text.includes("Reconnecting to alpha"))) fail("consumed-handle-reopen", "no 'Reconnecting to alpha…' strip was shown while re-minting", evidence.r2);
      if (evidence.r2.inventoryFetches < 1) fail("consumed-handle-reopen", "the page re-attached without resolving its identity through the inventory", evidence.r2);
      const r2Mode = r2Attachment.frames.indexOf("MODE_REQUEST");
      const r2Input = firstInputIndex(r2Attachment.frames);
      if (r2Mode < 0 || (r2Input >= 0 && r2Input < r2Mode)) fail("consumed-handle-reopen", "the re-minted attachment sent input before its control grant", evidence.r2);
      await tabA.type("m");
      await delay(150);
      const typed = await lastAttachment();
      if (!typed.inputs.includes("m")) fail("consumed-handle-reopen", "typed input after the silent re-attach was not delivered", typed);
    }

    // --- reload-reopen control: a document reload still reopens into live control --------
    // (The remembered reload handle carries the reload; a fresh navigate is the
    // re-mint path proven by consumed-handle-reopen. This is the regression guard that the reload
    // path was not disturbed.)
    const beforeR3 = await snapshot();
    await tabA.reload();
    const r3 = await tabA.waitUntil((state) => state.navigationType === "reload" && (isLive(state) || hasNotice(state)));
    const afterR3 = await snapshot();
    evidence.r3 = { state: r3.state ?? r3.last, websockets: afterR3.counters.websockets - beforeR3.counters.websockets };
    if (!r3.state || !isLive(r3.state)) fail("reload-reopen", "a document reload did not reopen into live control", evidence.r3);

    // --- cross-device-takeover cross-device: another tab reopens the same URL while this one holds
    // control. Reopening is explicit intent: the newcomer takes control by
    // itself; the displaced tab shows the displacement with a working manual
    // claim, so the operator can take it back from either side.
    const tabB = await Tab.open("B", debugPort, origin);
    tabs.push(tabB);
    const beforeR4 = await snapshot();
    await tabB.navigate(focusURL);
    const r4B = await tabB.waitUntil((state) => isLive(state) || hasNotice(state));
    const r4A = await tabA.waitUntil((state) => hasNotice(state) || !state.screen.includes("fixture-live"), 4_000);
    const afterR4 = await snapshot();
    evidence.r4 = { tabB: r4B.state ?? r4B.last, stripsB: r4B.strips, tabA: r4A.state ?? r4A.last, takeovers: afterR4.counters.takeovers - beforeR4.counters.takeovers, lease: afterR4.leaseAttachment, attachments: afterR4.attachments.slice(-3).map((item) => ({ id: item.id, takeover: item.takeover, closeReason: item.closeReason, live: item.live })) };
    if (!r4B.state || !isLive(r4B.state)) {
      fail("cross-device-takeover", "a second device reopening the session did not take control automatically", evidence.r4);
    } else {
      if (evidence.r4.takeovers !== 1) fail("cross-device-takeover", "the newcomer did not claim control through exactly one takeover", evidence.r4);
      if (!r4A.state || !nonBlank(r4A.state) || !r4A.state.code.includes("control_displaced") || r4A.state.takeHidden) {
        fail("cross-device-takeover", "the displaced tab did not show control_displaced with a manual take-control claim", evidence.r4);
      } else {
        // Reclaim from the displaced tab. Liveness here is proven FUNCTIONALLY
        // by input delivery, not by scraped DOM text: after a displace→reclaim
        // on an already-mounted terminal, xterm's committed buffer is correct
        // and control is granted, but its DOM repaint is not guaranteed to have
        // flushed at any given poll under headless CDP. Input only flows when
        // the page is committed AND control-granted, so a delivered keystroke is
        // the honest proof that the reclaim restored live control.
        const beforeBack = await snapshot();
        await tabA.trustedClick(r4A.state.takePoint);
        // The claim resolves and re-attaches; the displacement notice clears.
        // PREPARE clears the notice before replay, COMMIT, and MODE(CONTROL).
        // The session phase and enabled Fit reflect completed admission.
        const reclaimed = await tabA.waitUntil((state) => state.noticeHidden && state.phase === "live" && !state.fitDisabled, 8_000);
        const afterBack = await snapshot();
        evidence.r4.back = {
          tabA: reclaimed.state ?? reclaimed.last,
          takeovers: afterBack.counters.takeovers - beforeBack.counters.takeovers,
          attachments: afterBack.attachments.slice(-3).map((item) => ({ id: item.id, takeover: item.takeover, frames: item.frames, closeReason: item.closeReason, live: item.live, mode: item.mode })),
        };
        if (!reclaimed.state) {
          fail("cross-device-takeover", "the manual claim from the displaced tab did not clear the displacement notice", evidence.r4.back);
        } else if (evidence.r4.back.takeovers !== 1) {
          fail("cross-device-takeover", "the manual reclaim did not issue exactly one takeover", evidence.r4.back);
        } else {
          await tabA.type("a");
          const inputDeadline = Date.now() + 8_000;
          let typed = await lastAttachment();
          while (!typed.inputs.includes("a") && Date.now() < inputDeadline) {
            await delay(15);
            typed = await lastAttachment();
          }
          evidence.r4.back.reclaimInputs = typed.inputs.slice();
          if (!typed.inputs.includes("a")) fail("cross-device-takeover", "the reclaimed tab did not deliver input to the session (not live)", evidence.r4.back);
          const bDisplaced = await tabB.waitUntil((state) => hasNotice(state) && state.code.includes("control_displaced"), 4_000);
          evidence.r4.back.tabB = bDisplaced.state ?? bDisplaced.last;
          if (!bDisplaced.state || !nonBlank(bDisplaced.state)) fail("cross-device-takeover", "the newcomer was not shown its displacement non-blank", evidence.r4.back);
        }
      }
    }
    await tabB.close(debugPort);
    tabs.pop();

    // --- session-gone-notice genuinely unresolvable: the session is gone ------------------------
    await control({ reset: true });
    const goneURL = unifiedURL(await freshControlHandle());
    await tabA.navigate(goneURL);
    assert((await tabA.waitUntil(isLive)).state, "R7 precondition: fresh open did not reach live control");
    await control({ sessionState: "missing", closeLive: "websocket_read" });
    await tabA.navigate(goneURL);
    const r7 = await tabA.waitUntil(hasNotice);
    evidence.r7 = { state: r7.state ?? r7.last, strips: r7.strips };
    if (!r7.state || !nonBlank(r7.state) || !r7.state.code.includes("session_gone")) {
      fail("session-gone-notice", "a vanished session did not land on the session_gone dead end with a dashboard way out", evidence.r7);
    }

    // --- adoptable-session-reopen adoptable session (broker restarted since): adopt, then attach ---
    // The realistic reopen: the tab was live, the tab closed, and the session
    // fell back to adoptable (its journal lost). The fragment handle is now
    // consumed, so the reopen re-mints from identity, which adopts the idle
    // session and attaches it.
    await control({ reset: true });
    const r8URL = unifiedURL(await freshControlHandle());
    await tabA.navigate(r8URL);
    assert((await tabA.waitUntil(isLive)).state, "R8 precondition: fresh open did not reach live control");
    await control({ sessionState: "adoptable", closeLive: "websocket_read" });
    const beforeR8 = await snapshot();
    await tabA.navigate(r8URL); // the fragment handle is consumed now
    const r8 = await tabA.waitUntil((state) => isLive(state) || hasNotice(state));
    const afterR8 = await snapshot();
    evidence.r8 = { state: r8.state ?? r8.last, adoptions: afterR8.counters.adoptions - beforeR8.counters.adoptions, strips: r8.strips };
    if (!r8.state || !isLive(r8.state) || evidence.r8.adoptions !== 1) {
      fail("adoptable-session-reopen", "an adoptable session was not adopted and attached on reopen", evidence.r8);
    }

    // --- broker-restart-live-tab-reattach broker restarted while tab stayed open ---
    // Frontdoor keeps the old source binding while the restarted broker drops
    // the session back to adoptable. The live tab drops with broker_read, mints
    // a source handle that hits unified_unavailable, then drops the stale
    // source binding, re-verifies via identity inventory, re-adopts, and
    // returns to live CONTROL with no dead-end notice or manual click.
    await control({ reset: true });
    await tabA.navigate(unifiedURL(await freshControlHandle()));
    assert((await tabA.waitUntil(isLive)).state, "R8b precondition: fresh open did not reach live control");
    const beforeR8b = await snapshot();
    await control({ sessionState: "adoptable", closeLive: "broker_read" });
    await tabA.waitUntil((state) => !isLive(state) || state.connection !== "" || hasNotice(state), 5_000);
    const r8b = await tabA.waitUntil((state) => isLive(state) || hasNotice(state), 10_000);
    await delay(150);
    const afterR8b = await snapshot();
    evidence.r8b = {
      state: r8b.state ?? r8b.last,
      adoptions: afterR8b.counters.adoptions - beforeR8b.counters.adoptions,
      websockets: afterR8b.counters.websockets - beforeR8b.counters.websockets,
      authority: afterR8b.lastAdoptAuthority,
      strips: r8b.strips,
    };
    if (
      !r8b.state
      || !isLive(r8b.state)
      || evidence.r8b.adoptions !== 1
      || !evidence.r8b.authority
      || evidence.r8b.authority.session_id !== "$7"
      || evidence.r8b.authority.realm !== "local"
    ) {
      fail("broker-restart-live-tab-reattach", "a live tab failed to re-adopt automatically with incarnation authority after a broker restart", evidence.r8b);
    } else {
      await tabA.type("b");
      await delay(150);
      const typed = await lastAttachment();
      if (!typed.inputs.includes("b")) {
        fail("broker-restart-live-tab-reattach", "input was not delivered after broker-restart re-adoption", typed);
      }
    }

    // --- unified-unavailable-blocked-then-reconnect genuinely blocked session stops, then Reconnect recovers ---
    await control({ sessionState: "blocked_alt_screen", closeLive: "broker_read" });
    const r8c = await tabA.waitUntil(hasNotice, 10_000);
    await delay(300);
    const blockedSnap = await snapshot();
    const reconnectVisible = await tabA.evaluate(`(() => { const b = document.querySelector(".persea-unified-notice__reconnect"); return Boolean(b && !b.hidden); })()`);
    evidence.r8c = { state: r8c.state ?? r8c.last, reconnectVisible, websockets: blockedSnap.counters.websockets };
    if (!r8c.state || !nonBlank(r8c.state) || !r8c.state.code.includes("unified_unavailable") || !reconnectVisible) {
      fail("unified-unavailable-reconnect", "a genuinely blocked session did not land on unified_unavailable with Reconnect", evidence.r8c);
    } else {
      await control({ sessionState: "adoptable" });
      const reconnectPt = await tabA.evaluate(`(() => { const r = document.querySelector(".persea-unified-notice__reconnect").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      await tabA.trustedClick(reconnectPt);
      const r8cRecovered = await tabA.waitUntil((state) => isLive(state) || (hasNotice(state) && !state.code.includes("unified_unavailable")), 10_000);
      evidence.r8c.recovered = r8cRecovered.state ?? r8cRecovered.last;
      if (!r8cRecovered.state || !isLive(r8cRecovered.state)) {
        fail("unified-unavailable-reconnect", "clicking Reconnect after clearing unified_unavailable did not adopt and recover", evidence.r8c);
      }
    }

    // --- resize-refusal-notice an in-band resize_failed is a passing notice, never a close -------
    // The operator's iPhone report: the explicit Fit on an adopted session
    // failed and the page showed "This terminal is unavailable ·
    // code: resize_failed". A current front door relays an operational
    // refusal in-band; the page must show it, open the Fit control again,
    // keep the SAME attachment, and keep delivering input.
    await control({ reset: true, refuseResize: "resize_failed" });
    // A taller viewport than the fixture's 24-row birth geometry, so the
    // explicit Fit has something to ask for (a measurement equal to the
    // committed height is a deliberate no-op).
    await tabA.cdp.send("Emulation.setDeviceMetricsOverride", { width: 900, height: 1100, deviceScaleFactor: 1, mobile: false });
    await tabA.navigate(unifiedURL(await freshControlHandle()));
    const r9View = await tabA.waitUntil((state) => isLive(state) && state.viewPoint !== null);
    assert(r9View.state, `R9 precondition: fresh open did not expose View & appearance: ${JSON.stringify(r9View.last)}`);
    await tabA.trustedClick(r9View.state.viewPoint);
    const r9Live = await tabA.waitUntil((state) => isLive(state) && !state.fitDisabled && state.fitPoint !== null);
    assert(r9Live.state, `R9 precondition: fresh open did not reach live control with an enabled Fit: ${JSON.stringify(r9Live.last)}`);
    const beforeR9 = await snapshot();
    await tabA.trustedClick(r9Live.state.fitPoint);
    const r9 = await tabA.waitUntil((state) => state.refusal.includes("resize_failed") || hasNotice(state) || state.connection !== "", 8_000);
    const r9Settled = await tabA.waitUntil((state) => state.refusal.includes("resize_failed") && !state.fitDisabled, 4_000);
    const afterR9 = await snapshot();
    const r9Attachment = afterR9.attachments[afterR9.attachments.length - 1];
    evidence.r9 = {
      state: r9.state ?? r9.last, settled: r9Settled.state ?? r9Settled.last,
      websockets: afterR9.counters.websockets - beforeR9.counters.websockets,
      resizes: r9Attachment?.resizes, refusals: r9Attachment?.refusals, live: r9Attachment?.live, closeReason: r9Attachment?.closeReason,
    };
    if (!r9.state || !r9.state.refusal.includes("resize_failed") || hasNotice(r9.state) || r9.state.connection !== "") {
      fail("resize-refusal-notice", "an in-band resize_failed did not render as a passing refusal notice on a live page", evidence.r9);
    } else {
      if (evidence.r9.resizes !== 1 || evidence.r9.refusals !== 1) fail("resize-refusal-notice", "the Fit click did not produce exactly one RESIZE_REQUEST and one refusal", evidence.r9);
      if (evidence.r9.websockets !== 0 || !evidence.r9.live) fail("resize-refusal-notice", "the refusal cost the page its attachment (reconnect or close)", evidence.r9);
      if (!r9Settled.state) fail("resize-refusal-notice", "the Fit control was not restored after the refusal", evidence.r9);
      await tabA.type("f");
      await delay(150);
      const typed = await lastAttachment();
      if (!typed.inputs.includes("f")) fail("resize-refusal-notice", "input after the refused Fit was not delivered on the same attachment", typed);
      // The notice is passing: it leaves by itself.
      const gone = await tabA.waitUntil((state) => state.refusal === "" && state.noticeHidden, 8_000);
      if (!gone.state) fail("resize-refusal-notice", "the refusal notice did not dismiss itself", gone.last);
      // Once the cause is gone the same attachment fits.
      await control({ refuseResize: "" });
      const r9Again = await tabA.waitUntil((state) => !state.fitDisabled && state.fitPoint !== null, 4_000);
      if (!r9Again.state) fail("resize-refusal-notice", "the Fit control did not re-enable for a second attempt", r9Again.last);
      else {
        const rowsBefore = r9Again.state.terminalRows;
        await tabA.trustedClick(r9Again.state.fitPoint);
        const fitted = await tabA.waitUntil((state) => state.terminalRows !== rowsBefore && !state.fitDisabled, 8_000);
        const afterFit = await lastAttachment();
        evidence.r9.secondFit = { rowsBefore, state: fitted.state ?? fitted.last, resizes: afterFit.resizes, live: afterFit.live };
        if (!fitted.state || afterFit.resizes !== 2 || !afterFit.live) fail("resize-refusal-notice", "a Fit after the refused one did not apply on the same attachment", evidence.r9.secondFit);
      }
    }

    await tabA.cdp.send("Emulation.clearDeviceMetricsOverride");

    // --- input-refusal-notice an in-band input_refused is a passing notice, never a re-attach ---
    await control({ reset: true });
    await tabA.navigate(unifiedURL(await freshControlHandle()));
    assert((await tabA.waitUntil(isLive)).state, "R10 precondition: fresh open did not reach live control");
    await control({ refuseInputsInBand: 1 });
    const beforeR10 = await snapshot();
    await tabA.type("y");
    const r10 = await tabA.waitUntil((state) => state.refusal.includes("input_refused") || hasNotice(state) || state.connection !== "", 8_000);
    await tabA.type("z");
    await delay(200);
    const afterR10 = await snapshot();
    const r10Attachment = afterR10.attachments[afterR10.attachments.length - 1];
    evidence.r10 = { state: r10.state ?? r10.last, websockets: afterR10.counters.websockets - beforeR10.counters.websockets, inputs: r10Attachment?.inputs, refusals: r10Attachment?.refusals, live: r10Attachment?.live };
    if (!r10.state || !r10.state.refusal.includes("input_refused") || hasNotice(r10.state) || r10.state.connection !== "") {
      fail("input-refusal-notice", "an in-band input_refused did not render as a passing refusal notice on a live page", evidence.r10);
    } else if (evidence.r10.websockets !== 0 || !evidence.r10.live || !r10Attachment.inputs.includes("z") || r10Attachment.inputs.includes("y")) {
      fail("input-refusal-notice", "the in-band refusal was not the end of it: the page reconnected, or the next keystroke was lost", evidence.r10);
    }

    // --- fatal-resize-notice a fatal post-mutation resize closes; the reopen re-mints into live
    // The broker's verdict on a Fit whose transaction failed AFTER tmux was
    // mutated (witness recheck, attachment PTY resize, or durable commit) is
    // attachment_failed: never an in-band refusal that would leave a dead
    // attachment open at the old geometry. The page must render the close as a
    // terminal notice with the code and a dashboard way out — no reconnect
    // loop on a typed verdict — and reopening the same URL must re-mint from
    // identity into live control, where a Fit applies on the NEW attachment.
    await control({ reset: true, closeResize: "attachment_failed" });
    await tabA.cdp.send("Emulation.setDeviceMetricsOverride", { width: 900, height: 1100, deviceScaleFactor: 1, mobile: false });
    const r11URL = unifiedURL(await freshControlHandle());
    await tabA.navigate(r11URL);
    const r11View = await tabA.waitUntil((state) => isLive(state) && state.viewPoint !== null);
    assert(r11View.state, `R11 precondition: fresh open did not expose View & appearance: ${JSON.stringify(r11View.last)}`);
    await tabA.trustedClick(r11View.state.viewPoint);
    const r11Live = await tabA.waitUntil((state) => isLive(state) && !state.fitDisabled && state.fitPoint !== null);
    assert(r11Live.state, `R11 precondition: fresh open did not reach live control with an enabled Fit: ${JSON.stringify(r11Live.last)}`);
    const beforeR11 = await snapshot();
    await tabA.trustedClick(r11Live.state.fitPoint);
    const r11 = await tabA.waitUntil(hasNotice, 8_000);
    await delay(500);
    const afterR11 = await snapshot();
    const r11Attachment = afterR11.attachments[afterR11.attachments.length - 1];
    evidence.r11 = {
      state: r11.state ?? r11.last, strips: r11.strips,
      websockets: afterR11.counters.websockets - beforeR11.counters.websockets,
      resizes: r11Attachment?.resizes, closeReason: r11Attachment?.closeReason, live: r11Attachment?.live,
    };
    if (!r11.state || !nonBlank(r11.state) || !r11.state.code.includes("attachment_failed")) {
      fail("fatal-resize-notice", "a fatal post-mutation resize close did not land on a terminal notice carrying attachment_failed", evidence.r11);
    } else {
      if (evidence.r11.websockets !== 0 || evidence.r11.live) fail("fatal-resize-notice", "the page retried a typed fatal verdict instead of stopping", evidence.r11);
      if (evidence.r11.resizes !== 1 || evidence.r11.closeReason !== "attachment_failed") fail("fatal-resize-notice", "the Fit did not produce exactly one RESIZE_REQUEST closed with attachment_failed", evidence.r11);
      // The reopen: the fragment handle is consumed, so the page re-mints from
      // identity and lands in live control on a fresh attachment.
      const beforeReopen = await snapshot();
      await tabA.navigate(r11URL);
      const reopenView = await tabA.waitUntil((state) => (isLive(state) && state.viewPoint !== null) || hasNotice(state));
      if (reopenView.state && isLive(reopenView.state)) await tabA.trustedClick(reopenView.state.viewPoint);
      const reopened = await tabA.waitUntil((state) => (isLive(state) && !state.fitDisabled && state.fitPoint !== null) || hasNotice(state));
      const afterReopen = await snapshot();
      evidence.r11.reopen = {
        state: reopened.state ?? reopened.last, strips: reopened.strips,
        handleRequests: afterReopen.counters.handleRequests - beforeReopen.counters.handleRequests,
        websockets: afterReopen.counters.websockets - beforeReopen.counters.websockets,
      };
      if (!reopened.state || !isLive(reopened.state)) {
        fail("fatal-resize-notice", "reopening after a fatal resize close did not re-mint into live control", evidence.r11.reopen);
      } else {
        if (evidence.r11.reopen.handleRequests < 1) fail("fatal-resize-notice", "the reopen reused a consumed handle instead of re-minting", evidence.r11.reopen);
        const rowsBefore = reopened.state.terminalRows;
        await tabA.trustedClick(reopened.state.fitPoint);
        const fitted = await tabA.waitUntil((state) => state.terminalRows !== rowsBefore && !state.fitDisabled, 8_000);
        const afterFit = await lastAttachment();
        evidence.r11.reopen.fit = { rowsBefore, state: fitted.state ?? fitted.last, resizes: afterFit.resizes, live: afterFit.live };
        if (!fitted.state || afterFit.resizes !== 1 || !afterFit.live) fail("fatal-resize-notice", "a Fit on the re-minted attachment did not apply", evidence.r11.reopen.fit);
      }
    }
    await tabA.cdp.send("Emulation.clearDeviceMetricsOverride");

    // --- subscriber-lag-reconnect subscriber_lagged: a typed subscriber close re-attaches, never a dead end
    // The broker evicts a journal subscriber that fell behind the committed
    // stream and ends that attachment with the typed reason subscriber_lagged
    // and the front door closes the socket with it. The page must
    // classify it reconnectable: re-mint once on the same session, land back
    // in live CONTROL with no operator action, show the reconnecting strip
    // meanwhile, and deliver input on the new attachment. A terminal notice
    // here is exactly the silently-dead-pane class B1 killed, inverted.
    await control({ reset: true });
    await tabA.navigate(unifiedURL(await freshControlHandle()));
    const r12Live = await tabA.waitUntil(isLive);
    assert(r12Live.state, `R12 precondition: fresh open did not reach live control: ${JSON.stringify(r12Live.last)}`);
    const beforeR12 = await snapshot();
    await control({ closeLive: "subscriber_lagged" });
    const r12 = await tabA.waitUntil((state) => hasNotice(state), 50);
    const r12Recovered = await tabA.waitUntil((state) => isLive(state) || hasNotice(state), 8_000);
    await delay(200);
    const afterR12 = await snapshot();
    const r12Old = afterR12.attachments[beforeR12.attachments.length - 1];
    const r12New = afterR12.attachments[afterR12.attachments.length - 1];
    evidence.r12 = {
      strips: [...new Set([...r12.strips, ...r12Recovered.strips])], state: r12Recovered.state ?? r12Recovered.last,
      attachments: afterR12.attachments.length - beforeR12.attachments.length,
      websockets: afterR12.counters.websockets - beforeR12.counters.websockets,
      handleRequests: afterR12.counters.handleRequests - beforeR12.counters.handleRequests,
      oldCloseReason: r12Old?.closeReason, oldLive: r12Old?.live,
      newMode: r12New?.mode, newLive: r12New?.live, newCloseReason: r12New?.closeReason,
    };
    if (!r12Recovered.state || !isLive(r12Recovered.state)) {
      fail("subscriber-lag-reconnect", "a subscriber_lagged close stranded the page instead of re-attaching", evidence.r12);
    } else {
      if (evidence.r12.oldCloseReason !== "subscriber_lagged" || evidence.r12.oldLive) fail("subscriber-lag-reconnect", "the evicted attachment was not closed with subscriber_lagged", evidence.r12);
      if (evidence.r12.attachments !== 1 || evidence.r12.websockets !== 1 || evidence.r12.handleRequests < 1) fail("subscriber-lag-reconnect", "the page did not re-mint and re-attach exactly once", evidence.r12);
      if (evidence.r12.newMode !== "CONTROL" || !evidence.r12.newLive || evidence.r12.newCloseReason) fail("subscriber-lag-reconnect", "the re-attached session is not live in control mode", evidence.r12);
      if (!evidence.r12.strips.some((text) => text.includes("Reconnecting to alpha"))) fail("subscriber-lag-reconnect", "no reconnecting strip was shown during the re-attach", evidence.r12);
      await tabA.type("w");
      await delay(150);
      const typed = await lastAttachment();
      evidence.r12.inputs = typed.inputs.slice();
      if (!typed.inputs.includes("w")) fail("subscriber-lag-reconnect", "input after the re-attach was not delivered", evidence.r12);
    }

    // --- R13: P1-1 uncertain width refit (both lost-HTTP-only recovery and lost-HTTP + generation_refit) ---
    {
      const waitSnapshotUntil = async (predicate, timeoutMs = 8_000) => {
        const deadline = Date.now() + timeoutMs;
        let last = await snapshot();
        while (Date.now() < deadline) {
          if (predicate(last)) return { ok: true, snap: last };
          await delay(50);
          last = await snapshot();
        }
        return { ok: false, snap: last };
      };
      const triggerWidthRefit = async (cols) => {
        const st = await tabA.state();
        if (!st.viewExpanded) {
          assert(st.viewPoint, "R13: missing View disclosure point");
          await tabA.trustedClick(st.viewPoint);
          await delay(60);
        }
        const applyPoint = await tabA.evaluate(`(() => {
          const form = document.querySelector('.persea-unified-size[data-surface="view"]');
          if (!form) return null;
          const input = form.querySelector('input[aria-label="Columns"]');
          if (!input) return null;
          input.focus();
          input.value = ${JSON.stringify(String(cols))};
          input.dispatchEvent(new Event("input", { bubbles: true }));
          const btn = [...form.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "Apply");
          if (!btn) return null;
          const r = btn.getBoundingClientRect();
          return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
        })()`);
        assert(applyPoint, "R13: missing Apply button in View size form");
        await tabA.trustedClick(applyPoint);
      };

      await control({ reset: true });
      await tabA.navigate(unifiedURL(await freshControlHandle()));
      const r13Live = await tabA.waitUntil(isLive);
      assert(r13Live.state, `R13 precondition: fresh open did not reach live control: ${JSON.stringify(r13Live.last)}`);

      // (a) HTTP response is ambiguous while the original socket stays open:
      //     input stays sealed while uncertain, dropping "q" pauses typing so follow-up
      //     keystrokes cannot form a truncated command, bounded watchdog recovers, and
      //     Resume typing restores delivery.
      await control({ dropRefitHttp: "no_refit" });
      const beforeR13a = await snapshot();
      await triggerWidthRefit(100);
      const refitSentA = await waitSnapshotUntil((s) => s.counters.refits > beforeR13a.counters.refits, 3_000);
      assert(refitSentA.ok, "R13a: width refit HTTP request was not issued");
      await delay(120);
      await tabA.evaluate(`document.querySelector(".xterm-helper-textarea")?.focus({ preventScroll: true })`);
      await tabA.type("q");
      const r13aReattached = await waitSnapshotUntil((s) => {
        const latest = s.attachments[s.attachments.length - 1];
        return s.attachments.length > beforeR13a.attachments.length && latest?.live && latest?.mode === "CONTROL";
      }, 6_000);
      assert(r13aReattached.ok, `R13a: uncertain width refit did not auto-recover within deadline: ${JSON.stringify(r13aReattached.snap.counters)}`);
      await tabA.waitUntil(isLive, 4_000);
      const r13aResumeRect = `(() => { const b = document.querySelector(".persea-unified-paused:not([hidden]) .persea-unified-paused__resume"); if (!b) return null; const r = b.getBoundingClientRect(); return r.width > 0 ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`;
      await tabA.evaluate(`document.querySelector(".xterm-helper-textarea")?.focus({ preventScroll: true })`);
      await tabA.type("z");
      await delay(150);
      const pausedR13a = await snapshot();
      const pausedInputsR13a = (pausedR13a.attachments[pausedR13a.attachments.length - 1]?.inputs ?? []).filter((input) => !/^\x1b\[[IO]$/.test(input));
      const r13aResumePoint = await tabA.evaluate(r13aResumeRect);
      if (pausedInputsR13a.includes("z") || !r13aResumePoint) {
        fail("uncertain-refit-pause", "dropping input during uncertain refit did not hold typing paused until Resume", { pausedInputsR13a, r13aResumePoint });
      } else {
        await tabA.trustedClick(r13aResumePoint);
        for (let attempt = 0; attempt < 40 && await tabA.evaluate(r13aResumeRect); attempt += 1) await delay(50);
        await tabA.type("z");
        await delay(150);
      }
      const afterR13a = await snapshot();
      const r13aNew = afterR13a.attachments[afterR13a.attachments.length - 1];
      evidence.r13a = {
        refitsDelta: afterR13a.counters.refits - beforeR13a.counters.refits,
        newAttachments: afterR13a.attachments.length - beforeR13a.attachments.length,
        newInputs: r13aNew?.inputs ?? [],
        oldInputs: afterR13a.attachments[beforeR13a.attachments.length - 1]?.inputs ?? [],
      };
      if (evidence.r13a.oldInputs.includes("q")) fail("uncertain-refit-seal", "input typed during uncertain refit leaked to ambiguous socket", evidence.r13a);
      if (!evidence.r13a.newInputs.includes("z")) fail("uncertain-refit-recover", "typing remained permanently disabled after uncertain refit recovery and Resume", evidence.r13a);

      // (b) HTTP response is ambiguous AFTER broker already closed with generation_refit and rotated source:
      //     successor PREPARE with new source must be accepted without ACTIVE_TUPLE_MISMATCH!
      await control({ dropRefitHttp: "after_refit" });
      const beforeR13b = await snapshot();
      await triggerWidthRefit(112);
      const r13bRecovered = await waitSnapshotUntil((s) => {
        const latest = s.attachments[s.attachments.length - 1];
        return s.counters.refits > beforeR13b.counters.refits && s.attachments.length > beforeR13b.attachments.length && latest?.live && latest?.mode === "CONTROL";
      }, 6_000);
      const r13bLive = await tabA.waitUntil(isLive, 4_000);
      const r13bUi = await tabA.state();
      evidence.r13b = { recovered: r13bRecovered.ok && Boolean(r13bLive.state), noticeHidden: r13bUi.noticeHidden, code: r13bUi.code };
      if (!evidence.r13b.recovered || hasNotice(r13bUi)) {
        fail("uncertain-refit-successor", "lost HTTP + generation_refit faulted instead of accepting successor source", evidence.r13b);
      }
      await tabA.evaluate(`document.querySelector(".xterm-helper-textarea")?.focus({ preventScroll: true })`);
      await tabA.type("k");
      await delay(150);
      const r13bLast = await lastAttachment();
      if (!r13bLast.inputs.includes("k")) fail("uncertain-refit-successor-input", "input after uncertain refit successor did not deliver", { inputs: r13bLast.inputs });

      // (c) Width refit with NATURAL focus (no manual .focus() on xterm):
      //     Apply closes View popover and leaves focus on <body> while the
      //     predecessor still holds CONTROL. Typing "ab" before successor
      //     attaches must pause typing so post-CONTROL "cd\r" never executes.
      await control({ dropRefitHttp: "no_refit" });
      const beforeR13c = await snapshot();
      await triggerWidthRefit(104);
      const refitSentC = await waitSnapshotUntil((s) => s.counters.refits > beforeR13c.counters.refits, 3_000);
      assert(refitSentC.ok, "R13c: width refit HTTP request was not issued");
      await delay(80);
      const focusAfterApply = await tabA.evaluate(`document.activeElement?.tagName ?? ""`);
      assert(focusAfterApply === "BODY", `R13c precondition: expected natural BODY focus after Apply, got ${focusAfterApply}`);
      await typeNatural(tabA, "ab");
      const r13cReattached = await waitSnapshotUntil((s) => {
        const latest = s.attachments[s.attachments.length - 1];
        return s.attachments.length > beforeR13c.attachments.length && latest?.live && latest?.mode === "CONTROL";
      }, 6_000);
      assert(r13cReattached.ok, `R13c: natural-focus width refit did not recover: ${JSON.stringify(r13cReattached.snap.counters)}`);
      await tabA.waitUntil(isLive, 4_000);
      await typeNatural(tabA, "cd\r");
      await delay(150);
      const r13cResumeRect = `(() => { const b = document.querySelector(".persea-unified-paused:not([hidden]) .persea-unified-paused__resume"); if (!b) return null; const r = b.getBoundingClientRect(); return r.width > 0 ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`;
      const r13cResumePoint = await tabA.evaluate(r13cResumeRect);
      const r13cSnap = await snapshot();
      const r13cOldInputs = (r13cSnap.attachments[beforeR13c.attachments.length - 1]?.inputs ?? []).filter((input) => !/^\x1b\[[IO]$/.test(input));
      const r13cNewInputs = (r13cSnap.attachments[r13cSnap.attachments.length - 1]?.inputs ?? []).filter((input) => !/^\x1b\[[IO]$/.test(input));
      evidence.r13c = { focusAfterApply, r13cResumePoint, r13cOldInputs, r13cNewInputs };
      if (!r13cResumePoint || r13cNewInputs.length > 0 || r13cOldInputs.includes("a")) {
        fail("width-refit-natural-focus", "typing on <body> after Apply during width refit did not pause typing before successor CONTROL", evidence.r13c);
      } else {
        await tabA.trustedClick(r13cResumePoint);
        for (let attempt = 0; attempt < 40 && await tabA.evaluate(r13cResumeRect); attempt += 1) await delay(50);
        await typeNatural(tabA, "ok");
        await delay(150);
        const r13cFinal = (await lastAttachment()).inputs.filter((input) => !/^\x1b\[[IO]$/.test(input)).join("");
        if (r13cFinal !== "ok") fail("width-refit-natural-focus-resume", "input after Resume typing did not deliver cleanly", { r13cFinal });
      }
    }

    // --- R14: P1-2 generation_recovering auto-recovers while generation_failed stays terminal ---
    {
      await control({ reset: true });
      await tabA.navigate(unifiedURL(await freshControlHandle()));
      const r14Live = await tabA.waitUntil(isLive);
      assert(r14Live.state, `R14 precondition: fresh open did not reach live control: ${JSON.stringify(r14Live.last)}`);
      const beforeR14 = await snapshot();
      await control({ sessionState: "recovering", closeLive: "generation_recovering" });
      await delay(350);
      const duringRecovery = await tabA.state();
      if (hasNotice(duringRecovery)) fail("generation-recovering-premature-terminal", "generation_recovering terminated instead of retrying", duringRecovery);
      await control({ sessionState: "open" });
      const r14Recovered = await tabA.waitUntil((state) => isLive(state) || hasNotice(state), 10_000);
      const afterR14 = await snapshot();
      evidence.r14 = {
        recovered: Boolean(r14Recovered.state && isLive(r14Recovered.state)),
        state: r14Recovered.state ?? r14Recovered.last,
        attachmentsDelta: afterR14.attachments.length - beforeR14.attachments.length,
      };
      if (!evidence.r14.recovered) fail("generation-recovering-resume", "page failed to auto-recover once session returned to open", evidence.r14);
      // Genuine generation_failed remains terminal!
      await control({ closeLive: "generation_failed" });
      const r14Failed = await tabA.waitUntil(hasNotice, 5_000);
      if (!r14Failed.state || !r14Failed.state.code.includes("generation_failed")) {
        fail("generation-failed-terminal", "genuine generation_failed did not stay terminal", r14Failed.state ?? r14Failed.last);
      }
    }

    // --- R15: P1-6 passive reconnect refuses to displace a foreign lease owner ---
    {
      await control({ reset: true });
      await tabA.navigate(unifiedURL(await freshControlHandle()));
      const r15Live = await tabA.waitUntil(isLive);
      assert(r15Live.state, `R15 precondition: fresh open did not reach live control: ${JSON.stringify(r15Live.last)}`);
      // Drop live socket with passive browser_liveness loss AND install a foreign control holder in the gap!
      await control({ closeLive: "browser_liveness", holdLeaseA: true });
      const r15Notice = await tabA.waitUntil(hasNotice, 8_000);
      const afterR15Refusal = await snapshot();
      const foreignHolder = afterR15Refusal.attachments.find((a) => a.handlePurpose === "foreign-control");
      evidence.r15 = {
        notice: r15Notice.state ?? r15Notice.last,
        foreignLive: Boolean(foreignHolder?.live),
        foreignCloseReason: foreignHolder?.closeReason ?? null,
        takeoverClaims: afterR15Refusal.takeoverClaims.slice(-2),
      };
      if (!r15Notice.state || !r15Notice.state.code.includes("lease_held")) {
        fail("passive-reclaim-fence", "passive reconnect did not stop with lease_held when foreign owner held lease", evidence.r15);
      }
      if (!evidence.r15.foreignLive || evidence.r15.foreignCloseReason !== null) {
        fail("passive-reclaim-displaced-foreign", "passive reconnect displaced a foreign control owner", evidence.r15);
      }
      if (!evidence.r15.takeoverClaims.some((c) => typeof c.reclaimHandle === "string" && c.reclaimHandle.length > 0)) {
        fail("passive-reclaim-missing-handle", "passive reconnect did not send reclaim_handle", evidence.r15);
      }
      // Explicit operator Take control click MUST still displace the foreign holder and recover!
      assert(r15Notice.state?.takePoint, "R15: missing Take control button point");
      await tabA.trustedClick(r15Notice.state.takePoint);
      const r15Claimed = await tabA.waitUntil((state) => state.noticeHidden && state.phase === "live", 8_000);
      const afterR15Claim = await snapshot();
      const foreignAfter = afterR15Claim.attachments.find((a) => a.handlePurpose === "foreign-control");
      if (!r15Claimed.state || foreignAfter?.closeReason !== "control_displaced") {
        fail("explicit-takeover-after-refusal", "explicit Take control after passive reclaim refusal did not claim lease", { claimed: Boolean(r15Claimed.state), foreignAfter });
      }
    }

    // --- R16: Standalone initial mount with slow font loading captures early <body> typing ---
    {
      await control({ reset: true, holdFontsMs: 1_100 });
      await tabA.cdp.send("Network.clearBrowserCache");
      const r16Handle = await freshControlHandle();
      const beforeR16 = await snapshot();
      await tabA.cdp.send("Page.navigate", { url: "about:blank" });
      await delay(80);
      await tabA.cdp.send("Page.navigate", { url: unifiedURL(r16Handle) });
      // Wait until mountUnifiedTerminal() has actually started (/api/preferences
      // requested) while fonts are still held so .persea-unified-terminal has NOT
      // mounted yet.
      let readyBeforeMount = false;
      for (let attempt = 0; attempt < 80; attempt += 1) {
        const snapNow = await snapshot();
        if (snapNow.counters.preferencesGet > beforeR16.counters.preferencesGet) {
          readyBeforeMount = true;
          break;
        }
        await delay(20);
      }
      assert(readyBeforeMount, "R16 precondition: mountUnifiedTerminal never started preferences fetch");
      const stillUnmountedBeforeType = await tabA.evaluate(`!document.querySelector(".persea-unified-terminal")`);
      assert(stillUnmountedBeforeType, "R16 precondition: terminal mounted before typing started");
      await typeNatural(tabA, "ab");
      const r16Live = await tabA.waitUntil(isLive, 8_000);
      assert(r16Live.state, `R16: standalone terminal did not reach live control after delayed fonts: ${JSON.stringify(r16Live.last)}`);
      await typeNatural(tabA, "cd\r");
      await delay(150);
      const r16ResumeRect = `(() => { const b = document.querySelector(".persea-unified-paused:not([hidden]) .persea-unified-paused__resume"); if (!b) return null; const r = b.getBoundingClientRect(); return r.width > 0 ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`;
      const r16ResumePoint = await tabA.evaluate(r16ResumeRect);
      const r16Inputs = (await lastAttachment()).inputs.filter((input) => !/^\x1b\[[IO]$/.test(input));
      evidence.r16 = { stillUnmountedBeforeType, r16ResumePoint, r16Inputs };
      if (!r16ResumePoint || r16Inputs.length > 0) {
        fail("standalone-premount-early-typing", "keystrokes typed during delayed font/preference startup did not pause typing before CONTROL", evidence.r16);
      } else {
        await tabA.trustedClick(r16ResumePoint);
        for (let attempt = 0; attempt < 40 && await tabA.evaluate(r16ResumeRect); attempt += 1) await delay(50);
        await typeNatural(tabA, "ok");
        await delay(150);
        const r16After = (await lastAttachment()).inputs.filter((input) => !/^\x1b\[[IO]$/.test(input)).join("");
        if (r16After !== "ok") fail("standalone-premount-early-typing-resume", "input after Resume typing did not deliver cleanly", { r16After });
      }
    }

    // --- R17: a key typed while any route to Control still waits for the server
    // is lost, so typing pauses; a key held down since the page was opened is not typing ---
    {
      const adoptURL = (mode) => `${origin}/terminal?engine=unified-dev#${new URLSearchParams({
        engine: "unified-dev", adopt: "1", ...(mode === "observe" ? { mode } : {}), history: "1000", name: "alpha", draft_scope: fixture.draftScope,
      }).toString()}`;
      const visiblePoint = (selector, text = "") => `(() => {
        const node = [...document.querySelectorAll(${JSON.stringify(selector)})].find((item) => item.getClientRects().length > 0 && item.textContent.includes(${JSON.stringify(text)}));
        if (!node) return null;
        const r = node.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      })()`;
      const resume = visiblePoint(".persea-unified-paused__resume");
      const waitPoint = async (expression) => {
        for (let attempt = 0; attempt < 120; attempt += 1) {
          const point = await tabA.evaluate(expression);
          if (point) return point;
          await delay(25);
        }
        return null;
      };
      const open = async (url) => {
        await tabA.cdp.send("Page.navigate", { url: "about:blank" });
        await delay(80);
        await tabA.cdp.send("Page.navigate", { url });
      };
      const routes = {
        adopt_link: async () => {
          await control({ reset: true, holdInventoryMs: 900 });
          await open(adoptURL("control"));
          assert(await waitPoint(visiblePoint(".adopt-launch")), "R17: the session check never showed");
        },
        read_only_take_control: async () => {
          await control({ reset: true });
          await open(adoptURL("observe"));
          const take = await waitPoint(visiblePoint("a", "Take control"));
          assert(take, "R17: the read-only page offered no Take control");
          await delay(300);
          await control({ holdInventoryMs: 600 });
          await tabA.trustedClick(take);
        },
        read_only_take_control_inventory_fallback: async () => {
          await control({ reset: true });
          await open(adoptURL("observe"));
          const take = await waitPoint(visiblePoint("a", "Take control"));
          assert(take, "R17: the read-only page offered no Take control for fallback");
          await delay(300);
          await control({ holdInventoryMs: 500, recoveringInventoryOnce: true });
          await tabA.trustedClick(take);
        },
        failure_card_take_control: async () => {
          await control({ reset: true });
          await open(unifiedURL(await freshControlHandle()));
          assert((await tabA.waitUntil(isLive)).state, "R17: the terminal never went live");
          await control({ closeLive: "browser_liveness", holdLeaseA: true });
          const card = await tabA.waitUntil((state) => hasNotice(state) && Boolean(state.takePoint), 8_000);
          assert(card.state, "R17: the failure card offered no Take control");
          await control({ holdTakeoverMs: 600 });
          await tabA.trustedClick(card.state.takePoint);
        },
        failure_card_take_control_xterm_click: async () => {
          await control({ reset: true });
          await open(unifiedURL(await freshControlHandle()));
          assert((await tabA.waitUntil(isLive)).state, "R17: the terminal never went live");
          await control({ closeLive: "browser_liveness", holdLeaseA: true });
          const card = await tabA.waitUntil((state) => hasNotice(state) && Boolean(state.takePoint), 8_000);
          assert(card.state, "R17: the failure card offered no Take control");
          await control({ holdTakeoverMs: 600 });
          await tabA.trustedClick(card.state.takePoint);
          // Clicking xterm during the in-flight takeover focuses .xterm-helper-textarea;
          // typing into xterm directly must still pause typing before Control arrives.
          const xtermPt = await tabA.evaluate(`(() => {
            const el = document.querySelector(".persea-unified-xterm");
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { x: r.x + r.width / 2, y: r.y + r.height - 20 };
          })()`);
          assert(xtermPt, "R17: missing xterm target for takeover click");
          await tabA.trustedClick(xtermPt);
        },
      };
      const humanInput = async () => (await snapshot()).attachments.flatMap((a) => a.inputs).filter((input) => !/^\x1b\[[IO]$/.test(input)).join("");
      evidence.r17 = {};
      for (const [route, start] of Object.entries(routes)) {
        await start();
        await typeNatural(tabA, "ab");
        const live = await tabA.waitUntil((state) => isLive(state) && state.phase === "live", 8_000);
        assert(live.state, `R17 ${route}: did not reach live control: ${JSON.stringify(live.last)}`);
        for (let attempt = 0; attempt < 80 && (await lastAttachment()).mode !== "CONTROL"; attempt += 1) await delay(25);
        await delay(100);
        await typeNatural(tabA, "cd\r");
        await delay(150);
        const point = await tabA.evaluate(resume);
        evidence.r17[route] = { paused: Boolean(point), inputs: await humanInput() };
        if (!point || evidence.r17[route].inputs !== "") {
          fail(`early-typing-${route}`, "the rest of a command reached the shell without its beginning", evidence.r17[route]);
          continue;
        }
        await tabA.trustedClick(point);
        for (let attempt = 0; attempt < 40 && await tabA.evaluate(resume); attempt += 1) await delay(50);
        await typeNatural(tabA, "ok");
        await delay(150);
        if (await humanInput() !== "ok") fail(`early-typing-${route}-resume`, "input after Resume typing was not delivered", { inputs: await humanInput() });
      }
      const heldKeyRoutes = {
        adopt_link: routes.adopt_link,
        direct_link: async () => {
          await control({ reset: true, holdPrepareMs: 700 });
          await open(unifiedURL(await freshControlHandle()));
          assert(await waitPoint(visiblePoint(".persea-unified-terminal")), "R17: the terminal never mounted");
        },
      };
      for (const [route, start] of Object.entries(heldKeyRoutes)) {
        await start();
        for (let repeat = 0; repeat < 4; repeat += 1) {
          await tabA.cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", text: "\r", unmodifiedText: "\r", autoRepeat: true });
          await delay(30);
        }
        await tabA.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter" });
        assert((await tabA.waitUntil((state) => isLive(state) && state.phase === "live", 8_000)).state, `R17 ${route}: the held-key open never went live`);
        await delay(150);
        const paused = Boolean(await tabA.evaluate(resume));
        evidence.r17[`${route}_held_key_paused`] = paused;
        if (paused) fail(`early-typing-held-key-${route}`, "a key held down since before the page opened paused typing", evidence.r17);
      }
    }

    // --- R18: Abandoned asynchronous terminal mount on Back navigation never acquires Control ---
    {
      await control({ reset: true });
      await tabA.cdp.send("Network.clearBrowserCache");
      await tabA.cdp.send("Page.navigate", { url: "about:blank" });
      await delay(80);
      await tabA.navigate(`${origin}/terminal?engine=unified-dev`);
      let dashReady = false;
      for (let attempt = 0; attempt < 80; attempt += 1) {
        if (await tabA.evaluate(`document.querySelector(".dashboard") !== null`)) { dashReady = true; break; }
        await delay(25);
      }
      assert(dashReady, "R18 precondition: Dashboard did not mount at /terminal?engine=unified-dev");
      await control({ holdFontsMs: 1_000 });
      const r18Handle = await freshControlHandle();
      const beforeR18 = await snapshot();
      const targetHash = new URLSearchParams({
        handle: r18Handle, mode: "control", history: "1000", name: "alpha", draft_scope: fixture.draftScope, engine: "unified-dev",
      }).toString();
      await tabA.evaluate(`location.hash = ${JSON.stringify(targetHash)}`);
      let mountStarted = false;
      for (let attempt = 0; attempt < 80; attempt += 1) {
        if ((await snapshot()).counters.preferencesGet > beforeR18.counters.preferencesGet) { mountStarted = true; break; }
        await delay(20);
      }
      assert(mountStarted, "R18 precondition: in-flight mountUnifiedTerminal did not start");
      const unmountedBeforeBack = await tabA.evaluate(`document.querySelector(".persea-unified-terminal") === null`);
      assert(unmountedBeforeBack, "R18 precondition: terminal mounted before Back navigation");
      await tabA.evaluate(`history.back()`);
      let returnedToDash = false;
      for (let attempt = 0; attempt < 80; attempt += 1) {
        if (await tabA.evaluate(`document.querySelector(".dashboard") !== null`)) { returnedToDash = true; break; }
        await delay(25);
      }
      assert(returnedToDash, "R18: Back navigation did not return to Dashboard");
      await delay(1_300);
      const afterR18 = await snapshot();
      const stillDashboard = await tabA.evaluate(`document.querySelector(".dashboard") !== null && document.querySelector(".persea-unified-terminal") === null`);
      evidence.r18 = {
        stillDashboard,
        websocketsDelta: afterR18.counters.websockets - beforeR18.counters.websockets,
        attachmentsDelta: afterR18.attachments.length - beforeR18.attachments.length,
      };
      if (!stillDashboard || evidence.r18.websocketsDelta !== 0 || evidence.r18.attachmentsDelta !== 0) {
        fail("abandoned-async-mount-back-navigation", "abandoned async mount after Back navigation opened a WebSocket or replaced the active route", evidence.r18);
      }
    }

    // --- console triage ---------------------------------------------------------
    const tolerated = (entry) => (/WebSocket connection to .*\/ws.*failed/.test(entry.text) && /410|Error during WebSocket handshake|Unexpected response code/.test(entry.text))
      || (/\/api\/control-takeovers/.test(entry.url ?? "") && /\b409\b/.test(entry.text));
    const consoleFindings = tabs.flatMap((tab) => tab.console).filter((entry) => !tolerated(entry));
    if (consoleFindings.length !== 0) fail("console", "unexpected console entries", consoleFindings);

    if (failures.length !== 0) {
      process.stdout.write(JSON.stringify({ status: "FAIL", failures, evidence }, null, 2) + "\n");
      throw new Error(`unified reopen gate RED:\n${failures.join("\n")}`);
    }
    process.stdout.write(JSON.stringify({ status: "PASS", evidence }) + "\n");
  } finally {
    for (const tab of tabs) { try { tab.cdp.close(); } catch { /* gone */ } }
    const waitForChromeExit = (timeoutMs) => new Promise((resolve) => {
      if (chromeExit !== null) { resolve(true); return; }
      const timer = setTimeout(() => resolve(false), timeoutMs);
      chrome.once("exit", () => { clearTimeout(timer); resolve(true); });
    });
    chrome.kill("SIGTERM");
    if (!(await waitForChromeExit(5_000))) {
      chrome.kill("SIGKILL");
      await waitForChromeExit(5_000);
    }
    await fixture.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

main().catch((error) => {
  console.error(error.stack || String(error));
  process.exitCode = 1;
});
