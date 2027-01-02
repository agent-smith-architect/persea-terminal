"use strict";

// Focused browser regression suite for Workspaces & Dashboard UX upgrades:
// 1. Divider nudge/drag never erases staged editor drafts; diverged live seams lock.
// 2. Normalized-name 409 collision never retargets this.record or reconciles another workspace.
// 3. Locked dividers outside Edit mode are presentation-only with no grip or Tab stop.
// 4. Presentation-only Maximize + Restore + header pane picker + capture Alt+Shift+F6
//    (zero INPUT leaked to xterm, zero RESIZE_REQUEST, zero inline [style] on workspace chrome,
//     hidden sibling output preserved on Restore).
// 5. Focused durable Landing card (member leaves only, mini diagram, theme parity including Dawn).
// 6. Dashboard multi-session builder + presets + passive availability updates + Duplicate +
//    left-aligned mini previews + scoped nav Left/Right focus + phone hides Duplicate.

const assert = require("node:assert/strict");
const http = require("node:http");
const https = require("node:https");
const path = require("node:path");
const playwright = require(process.env.PERSEA_PLAYWRIGHT_MODULE || "playwright");
const chromiumPath = require("./browser_path.cjs");
const { startWorkspaceFixture } = require("./workspace_fixture.cjs");

const UI = path.resolve(__dirname, "..");
const ENGINE = process.env.PERSEA_WORKSPACE_UX_ENGINE || "chromium";
if (ENGINE !== "chromium" && ENGINE !== "webkit") {
  throw new Error(`Unsupported PERSEA_WORKSPACE_UX_ENGINE: ${ENGINE}`);
}

function leaf(name) {
  return { kind: "leaf", session: { realm: "local", server: "private", name }, on_missing: "offer" };
}

function requestJSON(url, method, body) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const mod = parsed.protocol === "https:" ? https : http;
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const req = mod.request(parsed, {
      method,
      rejectUnauthorized: false,
      headers: payload ? { "Content-Type": "application/json", "Content-Length": payload.length } : {},
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        if (res.statusCode !== 200) {
          reject(new Error(`fixture control ${url} returned ${res.statusCode}: ${text}`));
          return;
        }
        resolve(JSON.parse(text));
      });
    });
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const postJSON = (url, body) => requestJSON(url, "POST", body);
const getJSON = (url) => requestJSON(url, "GET");

async function main() {
  const useTLS = ENGINE === "webkit";
  const fixture = await startWorkspaceFixture(UI, { tls: useTLS });
  const browser = ENGINE === "webkit"
    ? await playwright.webkit.launch({ headless: true })
    : await playwright.chromium.launch({
      executablePath: chromiumPath(),
      headless: true,
      args: ["--no-sandbox"],
    });
  const contextOptions = (extra = {}) => ({ ...(useTLS ? { ignoreHTTPSErrors: true } : {}), ...extra });
  const control = (body) => postJSON(`${fixture.origin}/__fixture/control`, body);
  const snap = () => getJSON(`${fixture.origin}/__fixture/control`);
  const waitFixture = async (label, predicate, timeoutMs = 8000) => {
    const deadline = Date.now() + timeoutMs;
    let last;
    while (Date.now() < deadline) {
      last = await snap();
      if (predicate(last)) return last;
      await new Promise((r) => setTimeout(r, 30));
    }
    throw new Error(`waitFixture timeout (${timeoutMs}ms): ${label}; counters=${JSON.stringify(last?.counters)}`);
  };

  const ONLY_FILTER = process.env.PERSEA_WORKSPACE_UX_ONLY || "";
  const ONLY_OVERLAY = ONLY_FILTER === "overlay";
  const ONLY_SIZING = ONLY_FILTER === "sizing";
  const ONLY_SLEEP = ONLY_FILTER === "sleep";
  try {
    if (!ONLY_OVERLAY && !ONLY_SIZING && !ONLY_SLEEP) {
    // --- 1 & 2 & 3 & 4 & 5: Workspace runtime UX, editor safety, zoom, capture shortcut, landing & theme ---
    {
      await control({
        reset: true,
        sessions: ["ws01", "ws02", "ws03", "ws04"],
        preferences: { theme: "rose-pine-dawn", revision: 1, stored: true, available: true },
        workspace: {
          name: "Ops",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws01"), leaf("ws02")] },
        },
      });
      await control({
        workspace: {
          name: "Other",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws03"), leaf("ws04")] },
        },
      });
      const initialSnap = await snap();
      const opsRecord = initialSnap.workspaces.find((w) => w.name === "Ops");
      assert.ok(opsRecord, "Ops record must exist");

      const context = await browser.newContext(contextOptions({ viewport: { width: 1280, height: 800 } }));
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
      page.on("console", (m) => { if (m.type() === "error" && !/409/.test(m.text())) errors.push(`console: ${m.text()}`); });

      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=Ops`);
      await page.locator(".ws-landing__open").waitFor();

      // 5. Focused durable landing: ONLY the 2 member panes (not ws03/ws04), mini diagram, Dawn theme, zero inline styles
      const landingCheck = await page.evaluate(() => ({
        theme: document.body.dataset.wsTheme,
        colorScheme: getComputedStyle(document.body).colorScheme,
        hasDiagram: !!document.querySelector(".ws-landing__diagram .ws-mini"),
        hasFilter: !!document.querySelector(".ws-landing__filter"),
        sessions: [...document.querySelectorAll(".ws-landing__session")].map((n) => n.dataset.wsSession),
        boxes: [...document.querySelectorAll(".ws-landing__session-box")].map((b) => ({ checked: b.checked, disabled: b.disabled })),
        notice: document.querySelector(".ws-landing__notice")?.textContent ?? "",
        stateTexts: [...document.querySelectorAll(".ws-landing__session-state")].map((n) => n.textContent),
        inlineStyles: document.querySelectorAll(".ws-landing [style]").length,
      }));
      assert.equal(landingCheck.theme, "rose-pine-dawn", "landing must apply saved Dawn theme");
      assert.equal(landingCheck.colorScheme, "light", "Dawn theme must set light color-scheme");
      assert.equal(landingCheck.hasDiagram, true, "durable landing must show miniature layout diagram");
      assert.equal(landingCheck.hasFilter, false, "durable landing must omit dead filter input");
      assert.deepEqual(landingCheck.sessions, ["ws01", "ws02"], "durable landing must list only member panes");
      assert.equal(landingCheck.boxes.length, 2);
      assert.ok(landingCheck.boxes.every((b) => b.checked && b.disabled));
      assert.ok(landingCheck.stateTexts.every((t) => t === "ready to open"), `unexpected state copy: ${JSON.stringify(landingCheck.stateTexts)}`);
      assert.equal(landingCheck.inlineStyles, 0, "landing must use zero inline style attributes");

      // Open workspace via trusted click
      await page.locator(".ws-landing__open").click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);

      // Workspace header overlap regression gate: folded toolbar must stay transparent,
      // clear the left designated-pane dot, and match peer button height (36px).
      const headerOverlap = await page.evaluate(() => [...document.querySelectorAll(".ws-cell")].map((cell) => {
        const hdr = cell.querySelector(".ws-cell__header");
        const tb = cell.querySelector(".persea-unified-toolbar");
        const tag = cell.querySelector(".persea-unified-tag");
        const ctrl = cell.querySelector(".persea-unified-toolbar__controls > button");
        const hr = hdr.getBoundingClientRect();
        const tr = tb.getBoundingClientRect();
        const gr = tag.getBoundingClientRect();
        const cr = ctrl.getBoundingClientRect();
        return {
          session: cell.dataset.wsSession,
          toolbarBg: getComputedStyle(tb).backgroundColor,
          leftGutter: tr.left - hr.left,
          tagHeight: gr.height,
          ctrlHeight: cr.height,
          tagTop: gr.top,
          ctrlTop: cr.top,
          tagBottom: gr.bottom,
          headerBottom: hr.bottom,
        };
      }));
      for (const h of headerOverlap) {
        assert.equal(h.toolbarBg, "rgba(0, 0, 0, 0)", `${h.session}: workspace toolbar painted an opaque background over the cell header`);
        assert.ok(h.leftGutter >= 20, `${h.session}: workspace toolbar overlapped left designated dot gutter (${h.leftGutter}px)`);
        assert.ok(Math.abs(h.tagHeight - h.ctrlHeight) <= 1, `${h.session}: session tag height (${h.tagHeight}) disagreed with peer buttons (${h.ctrlHeight})`);
        assert.ok(Math.abs(h.tagTop - h.ctrlTop) <= 1 && h.tagBottom <= h.headerBottom + 0.5, `${h.session}: session tag vertically misaligned or overflowed header`);
      }

      // 3. Desktop dividers are unlocked outside Edit mode with per-device
      //    localStorage persistence, zero PUT, zero RESIZE_REQUEST, and quiet
      //    Reset sizes inside Edit mode.
      const unlockedDivider = await page.evaluate(() => {
        const d = document.querySelector(".ws-divider");
        const grip = d?.querySelector(".ws-divider__grip");
        return {
          editing: document.querySelector(".ws-root")?.dataset.wsEditing,
          dividers: document.querySelector(".ws-root")?.dataset.wsDividers,
          role: d?.getAttribute("role"),
          disabled: d?.dataset.wsDisabled,
          tabIndex: d?.tabIndex,
          gripDisplay: grip ? getComputedStyle(grip).display : null,
          cursor: d ? getComputedStyle(d).cursor : null,
        };
      });
      assert.equal(unlockedDivider.editing, "false");
      assert.equal(unlockedDivider.dividers, "interactive");
      assert.equal(unlockedDivider.role, "separator");
      assert.equal(unlockedDivider.disabled, "false");
      assert.equal(unlockedDivider.tabIndex, 0);
      assert.notEqual(unlockedDivider.gripDisplay, "none");
      assert.equal(unlockedDivider.cursor, "col-resize");

      const writesBeforeDeviceResize = (await snap()).counters.workspaceWrites;
      const dividerLoc = page.locator(".ws-divider").first();
      await dividerLoc.focus();
      await page.keyboard.press("ArrowRight");
      await page.waitForFunction(() => Number(document.querySelector(".ws-divider")?.getAttribute("aria-valuenow")) === 55);
      const afterDeviceResize = await page.evaluate((wsId) => ({
        stored: localStorage.getItem(`persea-ws-weights-v1:${wsId}`),
        saveStateHidden: document.querySelector(".ws-workspace-save-state")?.hidden,
      }), opsRecord.workspace_id);
      assert.ok(afterDeviceResize.stored && afterDeviceResize.stored.includes("[55,45]"),
        `desktop divider commit must persist per-device weights in localStorage (got ${afterDeviceResize.stored})`);
      assert.equal(afterDeviceResize.saveStateHidden, true,
        "local divider weight adjustment must stay quiet with no server save state");
      const snapAfterDeviceResize = await snap();
      assert.equal(snapAfterDeviceResize.counters.workspaceWrites, writesBeforeDeviceResize,
        "desktop divider adjustment outside Edit mode must issue zero PUT");
      assert.ok(snapAfterDeviceResize.attachments.every((a) => a.resizes === 0) && snapAfterDeviceResize.counters.refits === 0,
        "desktop divider adjustment must emit zero RESIZE_REQUEST and zero refits");

      // Reload live saved workspace -> Option C direct reopen restores panes
      // automatically without stopping at .ws-landing, preserving per-device weight.
      await page.reload();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      assert.equal(await page.locator(".ws-landing").count(), 0, "same-tab reload of live saved workspace must open directly without landing card");
      const restoredWeight = await page.locator(".ws-divider").first().getAttribute("aria-valuenow");
      assert.equal(restoredWeight, "55", "reloading workspace must restore per-device divider weight");

      // Reset sizes in Edit clears localStorage and restores saved 50/50 cleanly with zero PUT across Done.
      const writesBeforeReset = (await snap()).counters.workspaceWrites;
      await page.locator(".ws-workspace-edit").click();
      await page.locator(".ws-editor__reset-weights").click();
      await page.waitForFunction(() => Number(document.querySelector(".ws-divider")?.getAttribute("aria-valuenow")) === 50);
      await page.locator(".ws-editor__done").click();
      await page.waitForFunction(() => document.querySelector(".ws-editor")?.hidden === true);
      assert.equal((await snap()).counters.workspaceWrites, writesBeforeReset,
        "Reset sizes + Done when matching saved weights must issue zero PUT");
      assert.equal(await page.locator(".ws-divider").first().getAttribute("aria-valuenow"), "50",
        "Reset sizes + Done must keep saved 50/50 weights");
      assert.equal(await page.evaluate((wsId) => localStorage.getItem(`persea-ws-weights-v1:${wsId}`), opsRecord.workspace_id), null,
        "Reset sizes must clear per-device localStorage entry");

      // 4. Capture shortcut Alt+Shift+F6 from active xterm -> zero INPUT leaked, switches panes & maximizes cleanly
      await page.locator('.ws-cell[data-ws-session="ws01"] .xterm-screen').click();
      const beforeInputs = await snap();
      const countInput = (s, name) => s.attachments.filter((a) => a.session === name).reduce((acc, a) => acc + a.inputs.length, 0);
      const ws01In0 = countInput(beforeInputs, "ws01");
      const ws02In0 = countInput(beforeInputs, "ws02");

      await page.keyboard.press("Alt+Shift+F6");
      const inPicker = await page.evaluate(() => document.activeElement?.classList.contains("ws-pane-pill") && document.activeElement?.dataset.wsSession);
      assert.equal(inPicker, "ws01", "Alt+Shift+F6 must focus active pane pill");
      await page.waitForTimeout(80);
      const afterShortcut = await snap();
      assert.equal(countInput(afterShortcut, "ws01"), ws01In0, "Alt+Shift+F6 must send zero INPUT to ws01");
      assert.equal(countInput(afterShortcut, "ws02"), ws02In0, "Alt+Shift+F6 must send zero INPUT to ws02");

      // ArrowRight + Enter switches to ws02; typing goes only to ws02; unreserved Alt+Shift+ArrowLeft still reaches xterm
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("Enter");
      const focusedAfterPick = await page.evaluate(() => document.activeElement?.closest(".ws-cell")?.dataset.wsSession);
      assert.equal(focusedAfterPick, "ws02", "ArrowRight+Enter in pane picker must focus ws02");
      await page.keyboard.type("hello-ws02");
      await page.keyboard.press("Alt+Shift+ArrowLeft");
      await page.waitForTimeout(120);
      const afterTyping = await snap();
      assert.equal(countInput(afterTyping, "ws01"), ws01In0, "typing in ws02 must not reach ws01");
      const ws02Combined = afterTyping.attachments.filter((a) => a.session === "ws02").flatMap((a) => a.inputs).join("");
      assert.ok(ws02Combined.includes("hello-ws02"), `ws02 did not receive typed text: ${JSON.stringify(ws02Combined)}`);
      assert.ok(ws02Combined.includes("\x1b[1;4D"), "unreserved Alt+Shift+ArrowLeft must still reach terminal");

      // Maximize ws02 via its per-pane .ws-cell__zoom button -> ws01 hidden, top-bar Restore grid appears contextually, zero RESIZE_REQUEST, zero workspace chrome [style]
      const beforeZoomAtts = afterTyping.attachments.filter((a) => a.live).map((a) => [a.session, a.id]);
      assert.equal(await page.locator(".ws-workspace-zoom").isHidden(), true, "desktop top-bar Maximize must be hidden when unzoomed");
      await page.locator('.ws-cell[data-ws-session="ws02"] .ws-cell__zoom').click();
      const zoomedState = await page.evaluate(() => ({
        rootZoomed: document.querySelector(".ws-root")?.dataset.wsZoomed,
        btnHidden: document.querySelector(".ws-workspace-zoom")?.hidden,
        btnText: document.querySelector(".ws-workspace-zoom")?.textContent,
        btnPressed: document.querySelector(".ws-workspace-zoom")?.getAttribute("aria-pressed"),
        cellBtnPressed: document.querySelector('.ws-cell[data-ws-session="ws02"] .ws-cell__zoom')?.getAttribute("aria-pressed"),
        pillZoomed: document.querySelector('.ws-pane-pill[data-ws-session="ws02"]')?.dataset.wsZoomed,
        ws01Display: getComputedStyle(document.querySelector('.ws-cell[data-ws-session="ws01"]')).display,
        ws02Display: getComputedStyle(document.querySelector('.ws-cell[data-ws-session="ws02"]')).display,
        wsChromeStyles: [...document.querySelectorAll(".ws-workspace-header, .ws-workspace-header *, .ws-root > .ws-split, .ws-divider, .ws-cell, .ws-cell__header, .ws-cell__zoom")].filter((n) => n.hasAttribute("style")).length,
      }));
      assert.equal(zoomedState.rootZoomed, "true");
      assert.equal(zoomedState.btnHidden, false);
      assert.equal(zoomedState.btnText, "Restore grid");
      assert.equal(zoomedState.btnPressed, "true");
      assert.equal(zoomedState.cellBtnPressed, "true");
      assert.equal(zoomedState.pillZoomed, "true");
      assert.equal(zoomedState.ws01Display, "none");
      assert.notEqual(zoomedState.ws02Display, "none");
      assert.equal(zoomedState.wsChromeStyles, 0);

      // Push output to hidden ws01 while zoomed on ws02, then Restore grid
      await control({ session: "ws01", writeLive: "HIDDEN_SIBLING_MARKER_0125\r\n" });
      await page.waitForTimeout(120);
      await page.locator(".ws-workspace-zoom").click();
      await page.waitForFunction(() => (document.querySelector('.ws-cell[data-ws-session="ws01"]')?.textContent ?? "").includes("HIDDEN_SIBLING_MARKER_0125"));
      assert.equal(await page.locator(".ws-workspace-zoom").isHidden(), true, "desktop top-bar Restore grid must hide again after restoring");
      const afterRestore = await snap();
      assert.ok(afterRestore.attachments.every((a) => a.resizes === 0), "Maximize/Restore must emit zero RESIZE_REQUEST");
      const afterZoomAtts = afterRestore.attachments.filter((a) => a.live).map((a) => [a.session, a.id]);
      assert.deepEqual(afterZoomAtts, beforeZoomAtts, "Maximize/Restore must preserve every live socket");

      // 1. Blocker 1 regression: alias label + divider nudge -> auto-save + Done -> BOTH survive, <= 2 PUT, zero 409!
      await control({ clearWorkspaceWriteLog: true });
      await page.locator(".ws-workspace-edit").click();
      await page.locator(".ws-editor:not([hidden])").waitFor();
      assert.equal(await page.locator(".ws-editor__save").count(), 0, "Edit drawer must not render a manual Save button");
      const ws01Row = page.locator('.ws-editor__pane[data-ws-session="ws01"]');
      await ws01Row.locator(".ws-editor__alias input").fill("Primary shell");
      // Now nudge live divider while alias is pending
      await page.locator(".ws-divider").first().hover();
      await page.locator('.ws-divider__nudge[data-ws-nudge="1"]').first().click();
      await page.locator(".ws-editor__done").click();
      await page.waitForFunction(() => document.querySelector(".ws-editor")?.hidden === true);
      const afterAliasNudge = await waitFixture("alias + nudge auto-saved", (d) => {
        const w = d.workspaces.find((x) => x.workspace_id === opsRecord.workspace_id);
        return w?.tree?.children?.[0]?.alias_hint === "Primary shell" && w?.tree?.weights?.[0] === 55;
      });
      assert.ok(afterAliasNudge.workspaceWriteLog.length >= 1 && afterAliasNudge.workspaceWriteLog.length <= 2,
        `alias + nudge + Done must coalesce into at most 2 PUTs (got ${JSON.stringify(afterAliasNudge.workspaceWriteLog)})`);
      assert.ok(afterAliasNudge.workspaceWriteLog.every((e) => e.status === 200),
        `alias + nudge + Done must have zero 409s (got ${JSON.stringify(afterAliasNudge.workspaceWriteLog)})`);

      // One live working tree: 1-click keyboard Space add opens ws03 live without
      // locking dividers, focus stays on the toggled checkbox, 1-click reorder works
      // live, Escape KEEPS & saves ws03 (ws01/ws02 sockets untouched), and reopening
      // Edit -> Revert restores the 2-pane state at Edit open cleanly!
      const socketsBeforeEditEscape = (await snap()).attachments.filter((a) => a.live).map((a) => [a.session, a.id]);
      await page.locator(".ws-workspace-edit").click();
      const ws03Box = page.locator('.ws-editor__session-chip[data-ws-session="ws03"] input');
      await ws03Box.focus();
      await page.keyboard.press("Space");
      await page.waitForFunction(() => document.querySelectorAll(".ws-editor__pane").length === 3
        && document.querySelectorAll(".ws-cell").length === 3);
      const focusAfterSpace = await page.evaluate(() => ({
        tag: document.activeElement?.tagName,
        session: document.activeElement?.closest(".ws-editor__session-chip")?.dataset.wsSession,
      }));
      assert.equal(focusAfterSpace.tag, "INPUT", "Space-toggling live session checkbox must preserve focus on checkbox");
      assert.equal(focusAfterSpace.session, "ws03", "focus must stay on ws03 checkbox after re-render");
      const liveDividerAfterAdd = await page.evaluate(() => {
        const d = document.querySelector(".ws-divider");
        return { role: d?.getAttribute("role"), disabled: d?.dataset.wsDisabled, tabIndex: d?.tabIndex };
      });
      assert.equal(liveDividerAfterAdd.disabled, "false", "one live working tree must keep dividers active after adding a pane");
      assert.equal(liveDividerAfterAdd.role, "separator");
      assert.equal(liveDividerAfterAdd.tabIndex, 0);
      // 1-click move earlier reorders ws03 ahead of ws02 in the live tree and keeps focus inside editor.
      await page.locator('.ws-editor__pane[data-ws-session="ws03"] .ws-editor__move').first().click();
      const reordered = await page.locator(".ws-editor__pane").evaluateAll((nodes) => nodes.map((n) => n.dataset.wsSession));
      assert.deepEqual(reordered, ["ws01", "ws03", "ws02"], "1-click Move earlier must swap adjacent pane order");
      // Immediate Escape closes Edit while KEEPING and SAVING ws03 (never discarding work!).
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.querySelector(".ws-editor")?.hidden === true
        && document.querySelectorAll(".ws-cell").length === 3);
      const afterEditEscape = await waitFixture("Escape kept & saved 3 panes", (d) => {
        const w = d.workspaces.find((x) => x.workspace_id === opsRecord.workspace_id);
        return w?.tree?.children?.length === 3 && w.tree.children[1]?.session?.name === "ws03";
      });
      const survivingAfterEscape = afterEditEscape.attachments.filter((a) => a.live && (a.session === "ws01" || a.session === "ws02")).map((a) => [a.session, a.id]);
      assert.deepEqual(survivingAfterEscape, socketsBeforeEditEscape,
        "Escape auto-save must keep surviving ws01 & ws02 sockets intact with zero reconnect");
      // Remove ws03 -> verify 2 panes saved, then reopen Edit, add ws03, and click Revert -> back to 2 panes!
      await page.locator(".ws-workspace-edit").click();
      await page.locator('.ws-editor__session-chip[data-ws-session="ws03"] input').uncheck();
      await page.waitForFunction(() => document.querySelectorAll(".ws-cell").length === 2);
      await waitFixture("ws03 unchecked & auto-saved", (d) => {
        const w = d.workspaces.find((x) => x.workspace_id === opsRecord.workspace_id);
        return w?.tree?.children?.length === 2;
      });
      await page.locator(".ws-editor__done").click();
      await page.waitForFunction(() => document.querySelector(".ws-editor")?.hidden === true);
      await page.locator(".ws-workspace-edit").click();
      await page.locator('.ws-editor__session-chip[data-ws-session="ws03"] input').check();
      await page.waitForFunction(() => document.querySelectorAll(".ws-cell").length === 3);
      await waitFixture("ws03 added before Revert", (d) => {
        const w = d.workspaces.find((x) => x.workspace_id === opsRecord.workspace_id);
        return w?.tree?.children?.length === 3;
      });
      await page.locator(".ws-editor__revert").click();
      await page.waitForFunction(() => document.querySelectorAll(".ws-cell").length === 2
        && /✓ Saved/.test(document.querySelector(".ws-editor__save-state")?.textContent ?? ""));
      const afterRevertSnap = await waitFixture("Revert saved 2-pane entry state", (d) => {
        const w = d.workspaces.find((x) => x.workspace_id === opsRecord.workspace_id);
        return w?.tree?.children?.length === 2;
      });
      await page.locator(".ws-editor__done").click();
      await page.waitForFunction(() => document.querySelector(".ws-editor")?.hidden === true);
      assert.deepEqual(
        afterRevertSnap.attachments.filter((a) => a.live && (a.session === "ws01" || a.session === "ws02")).map((a) => [a.session, a.id]),
        socketsBeforeEditEscape,
        "Revert must keep surviving ws01 & ws02 sockets intact with zero reconnect",
      );

      // 2. Blocker 2 regression: local name collision hint catches before sending (0 PUT),
      //    AND stale-client-list server 409 name collision reverts name to Ops while STILL saving layout!
      await control({ clearWorkspaceWriteLog: true });
      await page.locator(".ws-workspace-edit").click();
      const nameInput = page.locator('input[name="workspace_name"]');
      await nameInput.fill("other");
      await nameInput.press("Enter");
      await page.waitForFunction(() => /already used by another workspace/i.test(document.querySelector(".ws-editor__field-error:not([hidden])")?.textContent ?? ""));
      const collisionState = await page.evaluate(() => ({
        hasReload: !!document.querySelector(".ws-editor__reload"),
        title: document.querySelector(".ws-workspace-title")?.textContent,
        sessions: [...document.querySelectorAll(".ws-cell")].map((c) => c.dataset.wsSession),
        hash: location.hash,
      }));
      assert.equal((await snap()).workspaceWriteLog.length, 0, "known name collision must be caught locally with zero PUT");
      assert.equal(collisionState.hasReload, false, "name collision must NOT show cross-workspace Reload button");
      assert.equal(collisionState.title, "Ops");
      assert.deepEqual(collisionState.sessions, ["ws01", "ws02"]);
      assert.equal(collisionState.hash, "#name=Ops");

      // Stale client list case: create "StaleOther" on server after load so client attempts PUT with "StaleOther" + Stacked layout ->
      // server returns 409 for StaleOther, queue reverts name to Ops and STILL saves Stacked layout!
      await control({
        workspace: {
          name: "StaleOther",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws03"), leaf("ws04")] },
        },
      });
      await nameInput.fill("StaleOther");
      await page.locator(".ws-editor__preset", { hasText: "Stacked" }).click();
      await page.waitForFunction(() => /StaleOther.*already used/i.test(document.querySelector(".ws-editor__field-error:not([hidden])")?.textContent ?? ""));
      const afterStaleCollision = await waitFixture("layout still saved despite 409 name collision", (d) => {
        const w = d.workspaces.find((x) => x.workspace_id === opsRecord.workspace_id);
        return w?.name === "Ops" && w?.tree?.direction === "column";
      });
      assert.ok(afterStaleCollision.workspaceWriteLog.some((e) => e.status === 409 && e.name === "StaleOther"),
        `expected server 409 for stale name collision (got ${JSON.stringify(afterStaleCollision.workspaceWriteLog)})`);
      assert.ok(afterStaleCollision.workspaceWriteLog.some((e) => e.status === 200 && e.name === "Ops"),
        `expected follow-up 200 saving layout under Ops (got ${JSON.stringify(afterStaleCollision.workspaceWriteLog)})`);
      // Restore Side by side before next check
      await page.locator(".ws-editor__preset", { hasText: "Side by side" }).click();
      await waitFixture("restored Side by side", (d) => d.workspaces.find((x) => x.workspace_id === opsRecord.workspace_id)?.tree?.direction === "row");

      // Next valid rename on Enter MUST still target Ops's own workspace_id (not Other's!) and keep drawer open.
      await nameInput.fill("Ops Final");
      await nameInput.press("Enter");
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "Ops Final" && location.hash === "#name=Ops+Final");
      assert.equal(await page.locator(".ws-editor").isHidden(), false, "Enter in workspace name must keep Edit drawer open");
      await page.locator(".ws-editor__done").click();
      await page.waitForFunction(() => document.querySelector(".ws-editor")?.hidden === true);
      const finalSnap = await snap();
      const renamedOps = finalSnap.workspaces.find((w) => w.workspace_id === opsRecord.workspace_id);
      const intactOther = finalSnap.workspaces.find((w) => w.name === "Other");
      const intactStale = finalSnap.workspaces.find((w) => w.name === "StaleOther");
      assert.equal(renamedOps?.name, "Ops Final", "Ops itself must be renamed");
      assert.ok(intactOther && intactOther.tree.children[0].session.name === "ws03", "Other workspace must remain completely untouched");
      assert.ok(intactStale && intactStale.tree.children[0].session.name === "ws03", "StaleOther workspace must remain completely untouched");

      // 7. Pending pane Display label without clicking any Save button: survives preset + Done, keeps focus live
      await page.locator(".ws-workspace-edit").click();
      await page.locator(".ws-editor:not([hidden])").waitFor();
      const ws01Input = page.locator('.ws-editor__pane[data-ws-session="ws01"] .ws-editor__alias input');
      await ws01Input.click();
      await ws01Input.fill("Live typed label");
      const liveAliasCheck = await page.evaluate(() => ({
        focusedStill: document.activeElement?.closest(".ws-editor__pane")?.dataset.wsSession === "ws01"
          && document.activeElement?.closest(".ws-editor__alias") !== null,
        diagramText: document.querySelector(".ws-editor__diagram-frame")?.textContent ?? "",
      }));
      assert.equal(liveAliasCheck.focusedStill, true, "typing Display label must keep focus on that input");
      assert.ok(liveAliasCheck.diagramText.includes("Live typed label"), `draft diagram must reflect typed label live (got ${JSON.stringify(liveAliasCheck.diagramText)})`);
      await page.locator(".ws-editor__preset", { hasText: "Stacked" }).click();
      const afterPresetVal = await page.locator('.ws-editor__pane[data-ws-session="ws01"] .ws-editor__alias input').inputValue();
      assert.equal(afterPresetVal, "Live typed label", "typed label must survive preset layout change");
      await page.locator(".ws-editor__done").click();
      await page.waitForFunction(() => document.querySelector(".ws-editor")?.hidden === true);
      const savedLiveLabelSnap = await waitFixture("Stacked + typed label persisted", (d) => {
        const w = d.workspaces.find((x) => x.workspace_id === opsRecord.workspace_id);
        return w?.tree?.direction === "column" && w?.tree?.children?.[0]?.alias_hint === "Live typed label";
      });
      const savedLiveLabel = savedLiveLabelSnap.workspaces.find((w) => w.workspace_id === opsRecord.workspace_id);
      assert.equal(savedLiveLabel.tree.direction, "column", "Stacked preset must persist");
      assert.equal(savedLiveLabel.tree.children[0].alias_hint, "Live typed label", "typed label must persist automatically on Done");

      // Invalid typed label (leading/trailing spaces): zero PUT; Done refuses & focuses input; Esc drops it and closes with header notice
      await page.locator(".ws-workspace-edit").click();
      await page.locator(".ws-editor:not([hidden])").waitFor();
      const writesBeforeInvalid = (await snap()).counters.workspaceWrites;
      const ws02AliasInput = page.locator('.ws-editor__pane[data-ws-session="ws02"] .ws-editor__alias input');
      await ws02AliasInput.fill("  padded  ");
      await page.locator(".ws-editor__done").click();
      await page.waitForFunction(() => /Fix the highlighted field/i.test(document.querySelector(".ws-editor__status")?.textContent ?? ""));
      assert.equal(await page.locator(".ws-editor").isHidden(), false, "Done with invalid field must refuse close");
      const invalidFocused = await page.evaluate(() => document.activeElement?.closest(".ws-editor__pane")?.dataset.wsSession === "ws02"
        && document.activeElement?.closest(".ws-editor__alias") !== null);
      assert.equal(invalidFocused, true, "Done refusal must focus the invalid input");
      assert.equal((await snap()).counters.workspaceWrites, writesBeforeInvalid, "invalid pending label must send zero PUT");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.querySelector(".ws-editor")?.hidden === true);
      assert.equal((await snap()).counters.workspaceWrites, writesBeforeInvalid, "Esc discarding invalid label must send zero PUT");
      const noticeAfterEsc = await page.locator(".ws-workspace-notice").textContent();
      assert.ok(/discarded/i.test(noticeAfterEsc ?? ""), `Esc dropping invalid field must show header notice (got ${JSON.stringify(noticeAfterEsc)})`);

      // 8. Non-blocking coalescing during in-flight PUT: controls stay ENABLED,
      //    5 rapid edits coalesce into <= 2 PUTs with zero 409, Done closes while saving, ✎ stays enabled!
      await control({ clearWorkspaceWriteLog: true });
      await page.locator(".ws-workspace-edit").click();
      await page.locator(".ws-editor:not([hidden])").waitFor();
      await control({ holdWorkspaceWrite: true });
      await page.locator(".ws-editor__preset", { hasText: "Side by side" }).click();
      // Deterministically wait until PUT #1 reaches the server and is held in flight
      await waitFixture("PUT #1 held in flight", (d) => d.heldWorkspaceWrites === 1);
      const midSave = await page.evaluate(() => ({
        saveState: document.querySelector(".ws-editor__save-state")?.textContent ?? "",
        doneDisabled: document.querySelector(".ws-editor__done")?.disabled,
        editDisabled: document.querySelector(".ws-workspace-edit")?.disabled,
        nameDisabled: document.querySelector('.ws-editor input[name="workspace_name"]')?.disabled,
        descDisabled: document.querySelector('.ws-editor input[name="workspace_description"]')?.disabled,
        checkboxDisabled: document.querySelector('.ws-editor__session-chip[data-ws-session="ws03"] input')?.disabled,
      }));
      assert.equal(midSave.saveState, "Saving…", `expected Saving… while PUT #1 is held (got ${JSON.stringify(midSave.saveState)})`);
      assert.equal(midSave.doneDisabled, false, "Done must stay enabled while PUT is in flight");
      assert.equal(midSave.editDisabled, false, "header Edit button must stay enabled while PUT is in flight");
      assert.equal(midSave.nameDisabled, false, "name input must stay enabled while PUT is in flight");
      assert.equal(midSave.descDisabled, false, "description input must stay enabled while PUT is in flight");
      assert.equal(midSave.checkboxDisabled, false, "session checkboxes must stay enabled while PUT is in flight");
      // Make 5 rapid edits while PUT #1 is held in flight, ending cleanly on ws01 + ws02 with alias "Secondary" on ws02
      await page.locator('.ws-editor__session-chip[data-ws-session="ws03"] input').check();
      await page.locator('.ws-editor__session-chip[data-ws-session="ws04"] input').check();
      await page.locator('.ws-editor__session-chip[data-ws-session="ws04"] input').uncheck();
      await page.locator('.ws-editor__session-chip[data-ws-session="ws03"] input').uncheck();
      const ws02MidAlias = page.locator('.ws-editor__pane[data-ws-session="ws02"] .ws-editor__alias input');
      await ws02MidAlias.fill("Secondary");
      // Click Done while PUT #1 is STILL held in flight -> closes drawer immediately and shows header Saving…!
      await page.locator(".ws-editor__done").click();
      await page.waitForFunction(() => document.querySelector(".ws-editor")?.hidden === true);
      assert.equal(await page.locator(".ws-workspace-edit").isDisabled(), false, "✎ must remain enabled after closing while saving");
      assert.equal(await page.locator(".ws-workspace-save-layout").count(), 0, "manual Save layout button is absent under autosave");
      assert.equal(await page.locator(".ws-workspace-save-state").textContent(), "Saving…", "header save state must show Saving… while background PUT is held");
      // Now release PUT #1 -> queue coalesces all 5 mid-flight edits into exactly ONE follow-up PUT #2!
      await control({ releaseWorkspaceWrite: true });
      const coalescedSnap = await waitFixture("coalesced follow-up PUT saved", (d) => {
        const w = d.workspaces.find((x) => x.workspace_id === opsRecord.workspace_id);
        return w?.tree?.direction === "row" && w?.tree?.children?.length === 2 && w?.tree?.children?.[1]?.alias_hint === "Secondary";
      });
      assert.equal(coalescedSnap.workspaceWriteLog.length, 2,
        `1 held PUT + 5 rapid edits must coalesce into exactly 2 PUTs (got ${JSON.stringify(coalescedSnap.workspaceWriteLog)})`);
      assert.ok(coalescedSnap.workspaceWriteLog.every((e) => e.status === 200),
        `coalesced PUTs must have zero 409s (got ${JSON.stringify(coalescedSnap.workspaceWriteLog)})`);
      const afterMidSave = await page.evaluate(() => ({
        editDisabled: document.querySelector(".ws-workspace-edit")?.disabled,
        hiddenHeaderDisplays: [...document.querySelectorAll(".ws-workspace-header [hidden]")].map((el) => getComputedStyle(el).display),
      }));
      assert.equal(afterMidSave.editDisabled, false, "header Edit button must stay enabled after Save finishes");
      assert.ok(afterMidSave.hiddenHeaderDisplays.every((d) => d === "none"), `hidden header controls must compute display:none (got ${JSON.stringify(afterMidSave.hiddenHeaderDisplays)})`);

      // 9. Key-reconciled in-place pane switch -> one-click "Save switch" keeps live socket & zero RESIZE_REQUEST
      const switchPane = async (paneSession, targetSession) => {
        await page.locator(`.ws-cell[data-ws-session="${paneSession}"] .persea-unified-tag`).click();
        const row = page.locator(`.ws-cell[data-ws-session="${paneSession}"] .persea-unified-identity__details:not([hidden]) .persea-session-switcher__row[aria-label="Switch to ${targetSession}"]`);
        await row.waitFor({ state: "visible" });
        await row.click();
        await page.waitForFunction(
          ([p, t]) => (document.querySelector(`.ws-cell[data-ws-session="${p}"]`)?.textContent ?? "").includes(`fixture-live ${t}`),
          [paneSession, targetSession],
        );
      };
      await switchPane("ws01", "ws03");
      const beforeSaveSwitch = await snap();
      const ws03LiveBefore = beforeSaveSwitch.attachments.find((a) => a.session === "ws03" && a.live);
      assert.ok(ws03LiveBefore, "ws03 must have a live attachment after in-place switch");
      const switchHeaderState = await page.evaluate(() => {
        const btn = document.querySelector(".ws-workspace-save-switch");
        const pillTag = document.querySelector('.ws-pane-pill[data-ws-session="ws01"] .ws-pane-pill__tag');
        const cellTag = document.querySelector('.ws-cell[data-ws-session="ws01"] .ws-cell__switched');
        return {
          pillTag: pillTag?.textContent ?? "",
          cellTag: cellTag?.textContent ?? "",
          cellTagHidden: cellTag?.hidden ?? true,
          btnHidden: btn?.hidden,
          btnDisabled: btn?.disabled,
          btnLabel: btn?.getAttribute("aria-label") ?? "",
          btnDisplay: btn ? getComputedStyle(btn).display : null,
        };
      });
      assert.equal(switchHeaderState.pillTag, "Switched");
      assert.equal(switchHeaderState.cellTag, "Switched", "switched pane must show Switched badge right in its pane header");
      assert.equal(switchHeaderState.cellTagHidden, false, "pane header Switched badge must be visible when switched");
      assert.equal(switchHeaderState.btnHidden, false, "Save switch button must appear when designated pane is switched");
      assert.equal(switchHeaderState.btnDisabled, false, "Save switch must be enabled for a non-duplicate target");
      assert.ok(switchHeaderState.btnLabel.includes("ws03"), `Save switch aria-label must name ws03 (got ${switchHeaderState.btnLabel})`);

      await page.locator(".ws-workspace-save-switch").click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-save-switch")?.hidden === true
        && !!document.querySelector('.ws-cell[data-ws-session="ws03"]'));
      const afterSaveSwitch = await snap();
      const ws03LiveAfter = afterSaveSwitch.attachments.find((a) => a.session === "ws03" && a.live);
      assert.equal(ws03LiveAfter?.id, ws03LiveBefore.id, "Save switch must keep the EXACT same live WebSocket attachment (zero reconnect/remount)");
      assert.ok(afterSaveSwitch.attachments.every((a) => a.resizes === 0), "Save switch must emit zero RESIZE_REQUEST");
      const savedSwitchWs = afterSaveSwitch.workspaces.find((w) => w.workspace_id === opsRecord.workspace_id);
      assert.equal(savedSwitchWs.tree.children[0].session.name, "ws03", "durable workspace must now reference ws03");
      assert.equal(savedSwitchWs.tree.children[0].alias_hint, "Live typed label", "Save switch must preserve pane label");

      // Sibling-live target (ws02 is already live in pane 2) -> switcher link
      // carries a read-only observe mirror href and plain click focuses pane 2
      // without displacing its control lease or opening another socket.
      const beforeSiblingFocus = await snap();
      await page.locator('.ws-cell[data-ws-session="ws03"] .persea-unified-tag').click();
      const siblingRow = page.locator('.ws-cell[data-ws-session="ws03"] .persea-unified-identity__details:not([hidden]) .persea-session-switcher__row[aria-label="Focus pane ws02"]');
      await siblingRow.waitFor({ state: "visible" });
      const siblingHref = await siblingRow.getAttribute("href");
      assert.ok(siblingHref && siblingHref.includes("mode=observe") && siblingHref.includes("adopt=1") && !siblingHref.includes("handle="),
        `sibling-live switcher link must target a handle-free observe mirror (got ${siblingHref})`);
      await siblingRow.click();
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws02"]')?.dataset.wsDesignated === "true");
      const afterSiblingFocus = await snap();
      assert.equal(afterSiblingFocus.attachments.length, beforeSiblingFocus.attachments.length,
        "clicking a sibling-live session in the switcher must focus that pane without creating or displacing attachments");

      // Switch pane 1 to ws04 -> open Edit -> "Use current" auto-saves ws04 & keeps live ws04 socket!
      await switchPane("ws03", "ws04");
      const ws04LiveBefore = (await snap()).attachments.find((a) => a.session === "ws04" && a.live);
      assert.ok(ws04LiveBefore, "ws04 must be live after in-place switch");
      await page.locator(".ws-workspace-edit").click();
      await page.locator(".ws-editor:not([hidden])").waitFor();
      const useCurrentBtn = page.locator('.ws-editor__pane[data-ws-session="ws03"] .ws-editor__use-current');
      await useCurrentBtn.waitFor({ state: "visible" });
      await useCurrentBtn.click();
      await page.locator(".ws-editor__done").click();
      await page.waitForFunction(() => document.querySelector(".ws-editor")?.hidden === true
        && !!document.querySelector('.ws-cell[data-ws-session="ws04"]'));
      const afterEditorSwitch = await waitFixture("Use current auto-saved ws04", (d) =>
        d.workspaces.find((w) => w.workspace_id === opsRecord.workspace_id)?.tree?.children?.[0]?.session?.name === "ws04");
      const ws04LiveAfter = afterEditorSwitch.attachments.find((a) => a.session === "ws04" && a.live);
      assert.equal(ws04LiveAfter?.id, ws04LiveBefore.id, "Editor Use current + Done must preserve live ws04 WebSocket without reconnect");
      assert.ok(afterEditorSwitch.attachments.every((a) => a.resizes === 0), "Editor Use current + Done must emit zero RESIZE_REQUEST");

      assert.deepEqual(errors, [], `Workspace UX browser errors: ${JSON.stringify(errors)}`);
      await context.close();
    }

    // --- 5b: 3-column workspace at 1024px keeps leftmost pane's session switcher inside viewport ---
    {
      await control({
        reset: true,
        sessions: ["ws01", "ws02", "ws03"],
        preferences: { theme: "rose-pine-dawn", revision: 1, stored: true, available: true },
        workspace: {
          name: "Trio",
          tree: { kind: "split", direction: "row", weights: [34, 33, 33], children: [leaf("ws01"), leaf("ws02"), leaf("ws03")] },
        },
      });
      const context = await browser.newContext(contextOptions({ viewport: { width: 1024, height: 768 } }));
      const page = await context.newPage();
      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=Trio`);
      await page.locator(".ws-landing__open").click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 3);
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-tag').click();
      const switcherBox = await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-identity__details:not([hidden])').evaluate((node) => {
        const r = node.getBoundingClientRect();
        return { left: r.left, right: r.right, width: r.width, viewport: innerWidth };
      });
      assert.ok(switcherBox.left >= 0 && switcherBox.right <= switcherBox.viewport + 1,
        `leftmost 3-col workspace switcher escaped viewport: ${JSON.stringify(switcherBox)}`);
      await context.close();
    }

    // --- 6: Dashboard multi-session builder, passive availability, Duplicate, left-aligned previews, nav arrows, phone M5 ---
    {
      await control({ reset: true, sessions: ["ws01", "ws02", "ws03", "ws04"] });
      const context = await browser.newContext(contextOptions({ viewport: { width: 1280, height: 900 } }));
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
      page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });

      await page.goto(`${fixture.origin}/`);
      await page.locator(".session-card").first().waitFor();

      // Left-aligned mini-preview screen
      const previewAlign = await page.evaluate(() => getComputedStyle(document.querySelector(".session-preview-row-screen")).textAlign);
      assert.equal(previewAlign, "left", `dashboard mini-preview must be left-aligned (got ${previewAlign})`);

      // Keyboard navigation on tabs: ArrowRight moves focus to Agents then Workspaces WITHOUT firing /api/workspaces; Enter activates
      const readsBeforeArrow = (await snap()).counters.workspaceReads;
      await page.locator('.dashboard-navigation button').first().focus();
      await page.keyboard.press("ArrowRight");
      const focusedAgents = await page.evaluate(() => document.activeElement?.textContent);
      assert.equal(focusedAgents, "Agents");
      await page.keyboard.press("ArrowRight");
      const focusedTab = await page.evaluate(() => document.activeElement?.textContent);
      assert.equal(focusedTab, "Workspaces");
      await page.waitForTimeout(80);
      assert.equal((await snap()).counters.workspaceReads, readsBeforeArrow, "ArrowRight on nav must not eagerly fetch workspaces");
      await page.keyboard.press("Enter");
      await page.locator(".workspace-panel:not([hidden])").waitFor();

      // Checkbox-only multi-session builder (no dropdown): submit disabled until >= 1 checked,
      // check 3 sessions -> create 3-pane workspace with Main + stack preset in ONE POST.
      assert.equal(await page.locator('select[name="workspace_session"]').count(), 0, "workspace builder must not render a redundant first-session dropdown");
      assert.equal(await page.getByRole("button", { name: "New workspace", exact: true }).isDisabled(), true, "New workspace must stay disabled until at least one session is checked");
      await page.getByLabel("New workspace name", { exact: true }).fill("Dev Trio");
      const extraBoxes = page.locator(".workspace-panel__extra-chip input[type='checkbox']");
      await extraBoxes.nth(0).check();
      await extraBoxes.nth(1).check();
      await extraBoxes.nth(2).check();
      await page.locator(".workspace-panel__presets:not([hidden])").waitFor();
      await page.getByRole("button", { name: "Main + stack", exact: true }).click();
      await page.getByRole("button", { name: "New workspace", exact: true }).click();
      await page.locator(".workspace-panel__item").first().waitFor();

      const createdSnap = await snap();
      const trio = createdSnap.workspaces.find((w) => w.name === "Dev Trio");
      assert.ok(trio, "Dev Trio must be created");
      assert.equal(trio.tree.kind, "split");
      assert.deepEqual(trio.tree.weights, [55, 45], "Main + stack weights must persist");
      assert.equal(trio.tree.children[1].kind, "split");
      assert.equal(trio.tree.children[1].children.length, 2);

      // Inline Open link after creation + card diagram + "3 panes"
      const cardInfo = await page.evaluate(() => ({
        createdOpenHref: document.querySelector(".workspace-panel__created-open")?.getAttribute("href"),
        hasDiagram: !!document.querySelector(".workspace-panel__item .ws-mini"),
        summary: document.querySelector(".workspace-panel__summary")?.textContent,
      }));
      assert.ok(cardInfo.createdOpenHref && cardInfo.createdOpenHref.includes("#name=Dev+Trio"));
      assert.equal(cardInfo.hasDiagram, true);
      assert.equal(cardInfo.summary, "3 panes");

      // Drop ws02 from inventory and refresh -> cached card (same revision!) updates passive availability in-place to "3 panes · 1 missing"
      await control({ session: "ws02", kill: true });
      await page.locator(".dashboard-workspace-refresh").click();
      // Also refresh inventory via Sessions refresh or background; dashboard-workspace-refresh refreshes workspaces,
      // while inventory updates via Refresh on Sessions. Trigger Sessions refresh and verify availability updates passively!
      await page.getByRole("button", { name: "Sessions", exact: true }).click();
      await page.getByRole("button", { name: "Refresh sessions", exact: true }).click();
      await page.getByRole("button", { name: "Workspaces", exact: true }).click();
      await page.waitForFunction(() => document.querySelector(".workspace-panel__summary")?.textContent === "3 panes · 1 missing");

      // Inline Dashboard Edit: uncheck offline ws02, check ws04, switch layout, set description & tags, save in ONE PUT!
      await page.locator(".workspace-panel__manage > summary").first().click();
      const firstCard = page.locator(".workspace-panel__item").first();
      await firstCard.locator('.workspace-panel__card-sessions .workspace-panel__extra-chip', { hasText: "ws02" }).locator("input").uncheck();
      await firstCard.locator('.workspace-panel__card-sessions .workspace-panel__extra-chip', { hasText: "ws04" }).locator("input").check();
      const sideBySideBtn = firstCard.locator('.workspace-panel__card-sessions .workspace-panel__preset-btn', { hasText: "Side by side" });
      await sideBySideBtn.focus();
      await page.keyboard.press("Enter");
      const presetFocus = await page.evaluate(() => ({
        tag: document.activeElement?.tagName,
        preset: document.activeElement?.dataset?.preset,
      }));
      assert.equal(presetFocus.tag, "BUTTON", "activating Dashboard layout preset via keyboard must preserve focus on preset button");
      assert.equal(presetFocus.preset, "side-by-side", "focus must remain on Side by side preset button");
      await firstCard.locator('input[name="description"]').fill("Backend & logs");
      await firstCard.locator('input[name="tags"]').fill("backend, api");
      const writesBeforeCardEdit = (await snap()).counters.workspaceWrites;
      await control({ holdWorkspaceWriteMs: 350 });
      await firstCard.locator('.workspace-panel__save-btn').click();
      const midCardSave = await page.evaluate(() => ({
        boxDisabled: document.querySelector('.workspace-panel__card-sessions input[type="checkbox"]')?.disabled,
        nameDisabled: document.querySelector('.workspace-panel__edit-form input[name="name"]')?.disabled,
      }));
      assert.equal(midCardSave.boxDisabled, true, "Dashboard card checkboxes must lock while PUT is in flight");
      assert.equal(midCardSave.nameDisabled, true, "Dashboard card name input must lock while PUT is in flight");
      await page.waitForFunction(() => document.querySelector(".workspace-panel__summary")?.textContent === "3 panes"
        && document.querySelector(".workspace-panel__meta-line")?.textContent === "Backend & logs");
      const afterCardEdit = await snap();
      assert.equal(afterCardEdit.counters.workspaceWrites, writesBeforeCardEdit + 1, "Dashboard inline edit must save sessions, layout, description, and tags in 1 PUT");
      const editedTrio = afterCardEdit.workspaces.find((w) => w.name === "Dev Trio");
      assert.equal(editedTrio?.tree.kind, "split");
      assert.equal(editedTrio?.tree.direction, "row");
      assert.equal(editedTrio?.tree.children.length, 3, "Side by side 3-pane preset must persist");
      assert.equal(editedTrio?.description, "Backend & logs");
      assert.deepEqual(editedTrio?.tags, ["backend", "api"]);

      // Depth-limit refusal reverts live checkbox + 120-char unbroken session name does not overflow live editor horizontally.
      const longSessionName = "long-unbroken-session-name-" + "x".repeat(93);
      await control({
        createSession: longSessionName,
        workspace: {
          name: "DepthCap",
          tree: {
            kind: "split", direction: "column", weights: [50, 50], children: [
              leaf("ws01"),
              {
                kind: "split", direction: "row", weights: [50, 50], children: [
                  leaf("ws02"),
                  {
                    kind: "split", direction: "column", weights: [50, 50], children: [leaf("ws03"), leaf("ws04")],
                  },
                ],
              },
            ],
          },
        },
      });
      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=DepthCap`);
      await page.locator(".ws-landing__open").click();
      await page.locator(".ws-workspace-edit").waitFor();
      await page.locator(".ws-workspace-edit").click();
      await page.locator(".ws-editor:not([hidden])").waitFor();
      const longOverflow = await page.evaluate(() => {
        const ed = document.querySelector(".ws-editor");
        return { scrollWidth: ed.scrollWidth, clientWidth: ed.clientWidth };
      });
      assert.ok(longOverflow.scrollWidth <= longOverflow.clientWidth + 1, `120-char session name must not cause horizontal overflow in live editor (${JSON.stringify(longOverflow)})`);
      const writesBeforeDepthRefusal = (await snap()).counters.workspaceWrites;
      const fifthBox = page.locator(`.ws-editor__session-chip[data-ws-session="${longSessionName}"] input`);
      await fifthBox.click();
      await page.waitForFunction(() => /depth|deep|limit/i.test(document.querySelector(".ws-editor__status")?.textContent ?? ""));
      assert.equal(await fifthBox.isChecked(), false, "refused pane addition must revert live checkbox to unchecked");
      assert.equal((await snap()).counters.workspaceWrites, writesBeforeDepthRefusal, "depth-limit refusal must issue zero PUT");
      await page.goto(`${fixture.origin}/`);
      await page.locator(".session-card").first().waitFor();
      await page.getByRole("button", { name: "Workspaces", exact: true }).click();
      await page.locator(".workspace-panel__item").first().waitFor();
      await control({ dropWorkspace: "DepthCap" });
      await page.locator(".workspace-panel__heading button").first().click();
      await page.waitForFunction(() => document.querySelectorAll(".workspace-panel__item").length === 1);
      await page.locator(".workspace-panel__manage > summary").first().click();

      // Duplicate workspace under Edit -> creates "Dev Trio copy" with same 3-pane tree
      await page.locator(".workspace-panel__duplicate").first().click();
      await page.waitForFunction(() => document.querySelectorAll(".workspace-panel__item").length === 2);

      assert.deepEqual(errors, [], `Dashboard UX browser errors: ${JSON.stringify(errors)}`);
      await context.close();

      // Phone posture omits both Create form AND Duplicate button
      const phoneCtx = await browser.newContext(contextOptions({ viewport: { width: 390, height: 844 }, screen: { width: 390, height: 844 }, hasTouch: true }));
      const phonePage = await phoneCtx.newPage();
      await phonePage.emulateMedia({ reducedMotion: "no-preference" });
      await phonePage.goto(`${fixture.origin}/`);
      await phonePage.locator(".session-card").first().waitFor();
      await phonePage.getByRole("button", { name: "Workspaces", exact: true }).click();
      await phonePage.locator(".workspace-panel:not([hidden])").waitFor();
      const phoneCheck = await phonePage.evaluate(() => ({
        createForms: document.querySelectorAll("form.workspace-panel__create").length,
        duplicates: document.querySelectorAll(".workspace-panel__duplicate").length,
        items: document.querySelectorAll(".workspace-panel__item").length,
      }));
      assert.equal(phoneCheck.createForms, 0, "phone must omit workspace create form");
      assert.equal(phoneCheck.duplicates, 0, "phone must omit workspace duplicate button");
      assert.equal(phoneCheck.items, 2, "phone must still list saved workspaces");
      await phoneCtx.close();
    }

    // --- 10. Workspace Switcher, shared-socket reuse (including switched-pane),
    // generation-guarded switch race, Alt+Shift+F6 -> W, full adoption authority,
    // and bare hashchange honest landing card ---
    {
      await control({
        reset: true,
        sessions: ["ws01", "ws02", "ws03", "ws04", "ws05", "ws06"],
        preferences: { theme: "tokyo-night", revision: 1, stored: true, available: true },
        workspace: {
          name: "Alpha",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws01"), leaf("ws02")] },
        },
      });
      await control({
        workspace: {
          name: "Beta",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws03"), leaf("ws05")] },
        },
      });
      await control({
        workspace: {
          name: "Gamma",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws05"), leaf("ws06")] },
        },
      });
      await control({ session: "ws05", projection: "adoptable", adopted: false });

      const context = await browser.newContext(contextOptions({ viewport: { width: 1440, height: 900 } }));
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });

      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=Alpha`);
      await page.locator(".ws-landing__open").click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);

      // Switch pane 1 (ws01) in-place to ws03 so ws03 is live under ws01's cell key!
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-tag').click();
      const ws03Row = page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-identity__details:not([hidden]) .persea-session-switcher__row[aria-label="Switch to ws03"]');
      await ws03Row.waitFor({ state: "visible" });
      await ws03Row.click();
      await page.waitForFunction(() => (document.querySelector('.ws-cell[data-ws-session="ws01"]')?.textContent ?? "").includes("fixture-live ws03"));

      const beforeWsSwitch = await snap();
      const ws03AttBefore = beforeWsSwitch.attachments.find((a) => a.session === "ws03" && a.live);
      const ws02AttBefore = beforeWsSwitch.attachments.find((a) => a.session === "ws02" && a.live);
      assert.ok(ws03AttBefore && ws02AttBefore, "Alpha must have live ws03 (switched) and ws02 before switching workspace");

      // Alt+Shift+F6 -> W opens the Workspace Switcher and focuses its search box!
      await page.locator('.ws-cell[data-ws-session="ws02"] .xterm-helper-textarea').focus();
      await page.keyboard.press("Alt+Shift+F6");
      await page.keyboard.press("w");
      await page.locator(".ws-workspace-switcher__menu:not([hidden])").waitFor();
      const switcherState = await page.evaluate(() => ({
        searchFocused: document.activeElement?.classList.contains("ws-workspace-switcher__search"),
        items: [...document.querySelectorAll(".ws-workspace-switcher__item")].map((a) => ({
          name: a.dataset.wsWorkspace,
          href: a.getAttribute("href"),
          hasDiagram: !!a.querySelector(".ws-mini"),
        })),
      }));
      assert.equal(switcherState.searchFocused, true, "Alt+Shift+F6 then W must focus workspace switcher search");
      assert.equal(switcherState.items.length, 3, `switcher must list all 3 workspaces (${JSON.stringify(switcherState.items)})`);
      assert.ok(switcherState.items.every((item) => item.href && item.href.includes("/workspace?engine=unified-dev#name=") && item.hasDiagram),
        `every workspace item must be a real link with a miniature diagram (${JSON.stringify(switcherState.items)})`);

      // Switch Alpha -> Beta in-place: ws03 (previously switched under ws01!) MUST reuse its exact socket!
      await page.locator('.ws-workspace-switcher__item[data-ws-workspace="Beta"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "Beta"
        && document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      const afterWsSwitch = await snap();
      const ws03AttAfter = afterWsSwitch.attachments.find((a) => a.session === "ws03" && a.live);
      const ws02AttAfter = afterWsSwitch.attachments.find((a) => a.id === ws02AttBefore.id);
      const ws05AttAfter = afterWsSwitch.attachments.find((a) => a.session === "ws05" && a.live);
      assert.equal(ws03AttAfter?.id, ws03AttBefore.id, "switching Alpha -> Beta must reuse ws03's EXACT live socket even when it was switched under ws01");
      assert.equal(ws02AttAfter?.live, true, "departed live ws02 socket must stay live in Warm Pool for instant return");
      assert.ok(ws05AttAfter, "new adoptable session ws05 must attach live in Beta");
      const ws05Adoption = afterWsSwitch.adoptionBodies.find((b) => b.session_id === afterWsSwitch.sessions.find((s) => s.name === "ws05")?.sessionId);
      assert.ok(ws05Adoption?.authority && ws05Adoption.authority.session_id === ws05Adoption.session_id,
        `workspace adoption must carry full incarnation authority (${JSON.stringify(ws05Adoption)})`);
      assert.ok(afterWsSwitch.attachments.every((a) => a.resizes === 0), "workspace switch must emit zero RESIZE_REQUEST");
      assert.equal(afterWsSwitch.counters.refits, 0, "workspace switch must emit zero /api/session-refits");
      assert.ok(page.url().includes("#name=Beta"), `URL must update to Beta (${page.url()})`);

      // Generation-guarded non-blocking switch race: hold inventory for 450ms,
      // switch Beta -> Alpha (renders Alpha synchronously from Cool Pool without
      // waiting on the held inventory!), then immediately switch to Gamma:
      // Gamma wins cleanly, ws05 restores from Cool Pool with its exact .xterm
      // DOM node, and late superseded Alpha inventory never repaints or leaks sockets.
      await page.evaluate(() => {
        const x = document.querySelector('.ws-cell[data-ws-session="ws05"] .xterm');
        if (x) x.dataset.wsPoolStamp = "ws05-pool";
      });
      await control({ holdInventoryMs: 450, session: "ws01", holdPrepareMs: 500 });
      await page.locator(".ws-workspace-switcher__trigger").click();
      await page.locator('.ws-workspace-switcher__item[data-ws-workspace="Alpha"]').click();
      assert.equal(await page.locator(".ws-workspace-title").textContent(), "Alpha", "non-blocking switch must commit Alpha immediately without waiting for held inventory");
      await page.locator(".ws-workspace-switcher__trigger").click();
      await page.locator('.ws-workspace-switcher__item[data-ws-workspace="Gamma"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "Gamma"
        && document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      await page.waitForTimeout(600);
      await control({ holdInventoryMs: 0, session: "ws01", holdPrepareMs: 0 });
      const afterRace = await snap();
      assert.equal(await page.locator(".ws-workspace-title").textContent(), "Gamma", "late superseded Alpha switch must never repaint Gamma");
      assert.ok(page.url().includes("#name=Gamma"), `late superseded Alpha switch must never rewrite Gamma URL (${page.url()})`);
      const ws05PoolStamp = await page.evaluate(() => document.querySelector('.ws-cell[data-ws-session="ws05"] .xterm')?.dataset.wsPoolStamp ?? "");
      assert.equal(ws05PoolStamp, "ws05-pool", "Beta -> Alpha -> Gamma must restore ws05 from the Warm Pool with its exact xterm DOM");
      const gammaWs05Id = afterRace.attachments.find((a) => a.session === "ws05" && a.live)?.id;
      assert.equal(gammaWs05Id, ws05AttAfter.id, "Beta -> Alpha -> Gamma must restore ws05 with its EXACT live socket");
      assert.equal(afterRace.attachments.filter((a) => a.session === "ws01" && a.live).length, 0, "superseded Alpha attach must never leak a live ws01 socket");
      assert.ok(afterRace.attachments.every((a) => a.resizes === 0) && afterRace.counters.refits === 0, "raced workspace switch must emit zero resize/refit");

      // Direct overlapping switch Gamma -> Beta reuses ws05's EXACT live socket!
      await page.locator(".ws-workspace-switcher__trigger").click();
      await page.locator('.ws-workspace-switcher__item[data-ws-workspace="Beta"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "Beta"
        && document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      const afterDirectOverlap = await snap();
      assert.equal(afterDirectOverlap.attachments.find((a) => a.session === "ws05" && a.live)?.id, gammaWs05Id, "direct Gamma -> Beta switch must reuse ws05's exact live socket");

      // Multi-workspace Cool Pool (up to 4 workspaces) + quiet resume:
      // Stamp ws02 in Alpha, switch Alpha -> Beta -> Gamma -> Alpha; Alpha must
      // NOT be evicted after visiting Gamma, restores ws02's exact .xterm DOM
      // node, and suppresses any "Reconnecting… (attempt 1)" flash on restore.
      await page.locator('.ws-workspace-tab[data-ws-workspace="Alpha"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "Alpha"
        && document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      await page.evaluate(() => {
        const x = document.querySelector('.ws-cell[data-ws-session="ws02"] .xterm');
        if (x) x.dataset.wsMultiPoolStamp = "ws02-multi-pool";
      });
      await page.locator('.ws-workspace-tab[data-ws-workspace="Beta"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "Beta"
        && document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      await page.locator('.ws-workspace-tab[data-ws-workspace="Gamma"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "Gamma"
        && document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      await page.locator('.ws-workspace-tab[data-ws-workspace="Alpha"]').click();
      const immediateRestore = await page.evaluate(() => ({
        title: document.querySelector(".ws-workspace-title")?.textContent ?? "",
        ws02Stamp: document.querySelector('.ws-cell[data-ws-session="ws02"] .xterm')?.dataset.wsMultiPoolStamp ?? "",
        reconnectingTexts: [...document.querySelectorAll(".persea-unified-status")].map((el) => el.textContent?.trim() ?? "").filter(Boolean),
      }));
      assert.equal(immediateRestore.title, "Alpha", "multi-workspace return switch must paint Alpha synchronously");
      assert.equal(immediateRestore.ws02Stamp, "ws02-multi-pool", "Alpha -> Beta -> Gamma -> Alpha must keep Alpha pooled with its exact xterm DOM");
      assert.equal(
        immediateRestore.reconnectingTexts.some((t) => /reconnecting/i.test(t)),
        false,
        `quiet Cool Pool resume must not flash Reconnecting status (${JSON.stringify(immediateRestore.reconnectingTexts)})`,
      );
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      // Leave on Beta so the following bare hashchange to #name=Alpha actually changes the hash.
      await page.locator('.ws-workspace-tab[data-ws-workspace="Beta"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "Beta"
        && document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      // Wait for Beta's active panes to be live before snapshotting socketsBeforeBack.
      await waitFixture("Beta active panes live before hashchange", (data) =>
        data.attachments.some((a) => a.session === "ws03" && a.live)
        && data.attachments.some((a) => a.session === "ws05" && a.live), 5000);

      // Bare hashchange / browser Back tears down active panes and shows destination's honest landing card (zero auto-attach!).
      const socketsBeforeBack = (await snap()).counters.websockets;
      await page.evaluate(() => { window.location.hash = "name=Alpha"; });
      await page.locator(".ws-landing__open").waitFor({ state: "visible" });
      await page.waitForTimeout(250);
      const afterHashChange = await snap();
      assert.equal(afterHashChange.counters.websockets, socketsBeforeBack, "bare hashchange must NEVER auto-attach WebSockets");
      assert.equal(afterHashChange.attachments.filter((a) => a.live).length, 0, "bare hashchange must close all departed workspace panes");
      assert.equal(await page.locator(".ws-landing__title").textContent(), "Alpha", "bare hashchange must render destination workspace landing card");

      assert.deepEqual(errors, [], `Workspace switcher browser errors: ${JSON.stringify(errors)}`);
      await context.close();
    }

    // --- 11. Handle-free passive #adopt=1 arrival (claimIntent=false), mode=observe
    // read-only mirror (zero INPUT / RESIZE_REQUEST / MODE_REQUEST(CONTROL) /
    // INPUT_RESUME / refits + scroll stability), Watch read-only fresh handle,
    // Take control explicit promotion, invalid mode refusal, & Switcher Workspaces tab ---
    {
      await control({
        reset: true,
        sessions: ["ws01", "ws02"],
        preferences: { theme: "default", revision: 1, stored: true, available: true },
        workspace: {
          name: "Ops Desk",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws01"), leaf("ws02")] },
        },
      });
      await control({ session: "ws01", replayFocusReporting: true });
      const context = await browser.newContext(contextOptions({ viewport: { width: 1280, height: 800 } }));
      const controllerPage = await context.newPage();
      const mirrorPage = await context.newPage();
      const errors = [];
      for (const p of [controllerPage, mirrorPage]) {
        p.on("pageerror", (e) => errors.push(String(e)));
        p.on("console", (m) => { if (m.type() === "error" && !m.text().includes("404")) errors.push(m.text()); });
      }

      // 11a. Open ws01 via Dashboard plain click (inline control open -> incumbent controller).
      await controllerPage.goto(`${fixture.origin}/`);
      const ws01OpenLink = controllerPage.locator('.session-card', { hasText: 'ws01' }).locator('a.action-unified-open');
      await ws01OpenLink.waitFor({ state: "visible" });
      const dashHref = await ws01OpenLink.getAttribute("href");
      assert.ok(dashHref && dashHref.includes("adopt=1") && !dashHref.includes("handle="),
        `Dashboard Open link href must be handle-free (got ${dashHref})`);
      await ws01OpenLink.click();
      await controllerPage.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent?.includes("fixture-live ws01"));

      // Verify single-terminal Switcher Sessions | Workspaces tab lazily loads /api/workspaces only on click.
      const wsReadsBeforeMenu = (await snap()).counters.workspaceReads;
      await controllerPage.locator(".persea-unified-tag").click();
      await controllerPage.locator('.persea-session-switcher__row[aria-label="Switch to ws02"]').waitFor({ state: "visible" });
      assert.equal((await snap()).counters.workspaceReads, wsReadsBeforeMenu, "opening Session Switcher in Sessions tab must make zero /api/workspaces reads");
      await controllerPage.getByRole("tab", { name: "Workspaces", exact: true }).click();
      const wsLink = controllerPage.locator('.persea-session-switcher__workspace');
      await wsLink.first().waitFor({ state: "visible" });
      assert.ok((await wsLink.first().getAttribute("href"))?.includes("/workspace?engine=unified-dev#name=Ops"), "Workspaces tab must render real workspace links");
      await controllerPage.keyboard.press("Escape");

      const incumbentSnap = await snap();
      const incumbentAtt = incumbentSnap.attachments.find((a) => a.session === "ws01" && a.live && a.mode === "CONTROL");
      assert.ok(incumbentAtt, "controllerPage must hold live CONTROL lease on ws01");

      // 11b. Open the handle-free Dashboard link in a second tab (passive #adopt=1 arrival).
      // Because claimIntent === false, it must NOT auto-take control!
      const takeoversBefore = incumbentSnap.counters.takeovers;
      await mirrorPage.goto(new URL(dashHref, fixture.origin).toString());
      await mirrorPage.locator(".persea-unified-notice:not([hidden])").waitFor({ state: "visible" });
      await mirrorPage.waitForTimeout(200);
      const afterPassiveArrival = await snap();
      assert.equal(afterPassiveArrival.counters.takeovers, takeoversBefore, "passive #adopt=1 arrival must NOT auto-issue /api/control-takeovers");
      assert.equal(afterPassiveArrival.attachments.find((a) => a.id === incumbentAtt.id)?.live, true, "incumbent controller must stay live and undisplaced");
      assert.equal(await mirrorPage.locator(".persea-unified-notice__take-control").isVisible(), true, "lease_held notice must offer Take control here");
      assert.equal(await mirrorPage.locator(".persea-unified-notice__observe").isVisible(), true, "lease_held notice must offer Watch read-only");
      const losingControlHandle = afterPassiveArrival.attachments.find((a) => a.closeReason === "lease_held")?.offeredHandle;

      // 11c. Click "Watch read-only" -> mints a FRESH observe handle from inventory,
      // displays replay + live output while incumbent keeps Control, emits ZERO write frames!
      await mirrorPage.locator(".persea-unified-notice__observe").click();
      await mirrorPage.waitForFunction(() => document.querySelector(".persea-unified-mode-badge")?.textContent === "Read-only"
        && document.querySelector(".xterm-rows")?.textContent?.includes("fixture-live ws01"));
      await control({ session: "ws01", writeLive: "MIRROR_LIVE_LINE_1" });
      await mirrorPage.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent?.includes("MIRROR_LIVE_LINE_1"));

      // Scroll up with plenty of history, then type & trigger focus-in (DECSET 1004):
      // observe mode must emit ZERO INPUT/RESIZE/CONTROL/RESUME frames AND never jump scroll!
      const filler = Array.from({ length: 60 }, (_, i) => `mirror-scroll-${i}`).join("\r\n");
      await control({ session: "ws01", writeLive: filler });
      await mirrorPage.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent?.includes("mirror-scroll-59"));
      await mirrorPage.evaluate(() => { const s = document.querySelector(".persea-unified-scroll"); s.scrollTop = 20; });
      await mirrorPage.waitForTimeout(100);
      const scrollBeforeObserveInput = await mirrorPage.evaluate(() => document.querySelector(".persea-unified-scroll").scrollTop);
      await mirrorPage.locator(".xterm-helper-textarea").focus();
      await mirrorPage.keyboard.type("should-not-send-or-scroll");
      await mirrorPage.waitForTimeout(120);
      const scrollAfterObserveInput = await mirrorPage.evaluate(() => document.querySelector(".persea-unified-scroll").scrollTop);
      assert.ok(Math.abs(scrollAfterObserveInput - scrollBeforeObserveInput) <= 2,
        `observe mode must not jump scroll on keystrokes/queries (before=${scrollBeforeObserveInput}, after=${scrollAfterObserveInput})`);

      const observeSnap = await snap();
      const observeAtt = observeSnap.attachments.find((a) => a.session === "ws01" && a.live && a.handlePurpose === "observe");
      assert.ok(observeAtt, "mirrorPage must have a live observe attachment");
      assert.notEqual(observeAtt.offeredHandle, losingControlHandle, "Watch read-only must mint a FRESH observe handle, never reuse the consumed control handle");
      assert.equal(observeAtt.mode, "OBSERVE", "mirror attachment must receive MODE OBSERVE");
      assert.deepEqual(observeAtt.modeRequests, ["OBSERVE"], `observe attachment must only send MODE_REQUEST(OBSERVE), got ${JSON.stringify(observeAtt.modeRequests)}`);
      assert.equal(observeAtt.inputs.length, 0, "observe attachment must send ZERO INPUT frames");
      assert.ok(!observeAtt.frames.some((f) => f.startsWith("INPUT:") || f.startsWith("RESIZE_REQUEST:")),
        `observe attachment emitted forbidden frames: ${JSON.stringify(observeAtt.frames)}`);
      assert.equal(observeAtt.inputResumes, 0, "observe attachment must send ZERO PERSEA-INPUT-RESUME frames");
      assert.equal(observeSnap.counters.refits, 0, "observe flow must send ZERO /api/session-refits");
      assert.equal(observeSnap.attachments.find((a) => a.id === incumbentAtt.id)?.live, true, "incumbent controller must STILL hold Control uninterrupted");

      // 11d. Clicking explicit "Take control" from read-only toolbar opens fresh control with claimIntent=true!
      await mirrorPage.locator(".persea-unified-take-control-link").click();
      await mirrorPage.waitForFunction(() => document.querySelector(".persea-unified-terminal")?.dataset.capabilityMode === "control"
        && document.querySelector(".xterm-rows")?.textContent?.includes("fixture-live ws01"));
      const afterPromote = await snap();
      assert.equal(afterPromote.attachments.find((a) => a.id === incumbentAtt.id)?.live, false, "explicit Take control must displace the prior controller");
      assert.equal(afterPromote.attachments.find((a) => a.id === observeAtt.id)?.live, false, "prior observe socket must be closed cleanly on Take control");
      assert.ok(afterPromote.attachments.some((a) => a.session === "ws01" && a.live && a.mode === "CONTROL"), "promoted tab must hold live CONTROL");

      // 11e. Malformed mode in #adopt=1 fragment fails closed before entering adopt flow!
      const badPage = await context.newPage();
      const badUrl = new URL(dashHref, fixture.origin);
      const badFrag = new URLSearchParams(badUrl.hash.slice(1));
      badFrag.set("mode", "bogus");
      badUrl.hash = badFrag.toString();
      await badPage.goto(badUrl.toString());
      await badPage.locator(".persea-terminal-fatal").waitFor({ state: "visible" });
      assert.ok((await badPage.locator(".persea-terminal-fatal").textContent()).includes("mode must be observe or control"),
        "invalid mode on #adopt=1 must fail closed before mountAdoptEntry");
      await badPage.close();

      assert.deepEqual(errors, [], `Observe/arrival browser errors: ${JSON.stringify(errors)}`);
      await context.close();
    }

    // --- 12. Direct 5-zone pane docking (grip & header pill), depth-cap refusal,
    // Switcher Split Right/Below, Undo/Revert/Save layout, and bounded hidden
    // tombstones (zero-reconnect resurrection + <= PANE_CAP eviction) ---
    {
      await control({
        reset: true,
        sessions: ["ws01", "ws02", "ws03", "ws04", "ws05", "ws06", "ws07"],
        preferences: { theme: "tokyo-night", revision: 1, stored: true, available: true },
        workspace: {
          name: "DockDesk",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws01"), leaf("ws02")] },
        },
      });
      await control({
        workspace: {
          name: "LockedDeep",
          tree: {
            kind: "split", direction: "row", weights: [20, 20, 60], children: [
              leaf("ws01"),
              leaf("ws02"),
              {
                kind: "split", direction: "column", weights: [50, 50], children: [
                  leaf("ws03"),
                  { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws04"), leaf("ws05")] },
                ],
              },
            ],
          },
        },
      });

      const context = await browser.newContext(contextOptions({ viewport: { width: 1400, height: 860 } }));
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });

      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=DockDesk`);
      await page.locator(".ws-landing__open").click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);

      const liveIds = (s) => new Map(s.attachments.filter((a) => a.live).map((a) => [a.session, a.id]));
      const ids0 = liveIds(await snap());
      const writes0 = (await snap()).counters.workspaceWrites;

      // Helper: pointer-drag from source locator to a relative point inside target cell.
      const dragToZone = async (sourceLocator, targetSession, relX, relY, opts = {}) => {
        const srcBox = await sourceLocator.boundingBox();
        const dstBox = await page.locator(`.ws-cell[data-ws-session="${targetSession}"]`).boundingBox();
        assert.ok(srcBox && dstBox, "drag source and target cell must have bounding boxes");
        await page.mouse.move(srcBox.x + srcBox.width / 2, srcBox.y + srcBox.height / 2);
        await page.mouse.down();
        // Move past the 6px drag threshold first.
        await page.mouse.move(srcBox.x + srcBox.width / 2 + 12, srcBox.y + srcBox.height / 2 + 4, { steps: 3 });
        await page.mouse.move(dstBox.x + dstBox.width * relX, dstBox.y + dstBox.height * relY, { steps: 6 });
        if (opts.inspect) await opts.inspect();
        if (opts.cancelWithEscape) {
          await page.keyboard.press("Escape");
          await page.mouse.up();
          return;
        }
        await page.mouse.up();
      };

      // 12a. Drag ws01 cell grip to center of ws02 -> combines ws01 into ws02's slot as a tab with ZERO reconnect,
      //      Undo restores both panes with their EXACT original live sockets, and Swap (Shift+ArrowRight) swaps ws01 and ws02!
      await dragToZone(page.locator('.ws-cell[data-ws-session="ws01"] .ws-cell__drag-grip'), "ws02", 0.5, 0.5);
      await page.waitForFunction(() => document.querySelectorAll(".ws-cell").length === 1
        && document.querySelectorAll(".ws-cell .ws-cell__tab-item").length === 2
        && document.querySelector('.ws-cell .ws-cell__tab-item[data-ws-tab-active="true"]')?.textContent?.includes("ws01"));
      const afterCombineSnap = await waitFixture("center-drop combine auto-saved", (d) => {
        const w = d.workspaces.find((x) => x.name === "DockDesk");
        return w?.tree?.kind === "leaf" && w?.tree?.session?.name === "ws02";
      });
      assert.equal(liveIds(afterCombineSnap).get("ws01"), ids0.get("ws01"), "center-drop combine must preserve ws01 socket");
      assert.equal(liveIds(afterCombineSnap).get("ws02"), ids0.get("ws02"), "center-drop combine must keep ws02 warm in tab pool");
      assert.ok(afterCombineSnap.attachments.every((a) => a.resizes === 0) && afterCombineSnap.counters.refits === 0,
        "center-drop combine must emit zero RESIZE_REQUEST and zero refits");

      // Undo after combine restores row(ws01, ws02) with BOTH exact original live sockets!
      await page.locator(".ws-workspace-undo-layout").click();
      await page.waitForFunction(() => [...document.querySelectorAll(".ws-cell")].map((c) => c.dataset.wsSession).join(",") === "ws01,ws02");
      const afterCombineUndoSnap = await waitFixture("undo combine auto-saved", (d) => {
        const w = d.workspaces.find((x) => x.name === "DockDesk");
        return w?.tree?.children?.map((c) => c.session?.name).join(",") === "ws01,ws02";
      });
      assert.equal(liveIds(afterCombineUndoSnap).get("ws01"), ids0.get("ws01"), "undo after combine must preserve ws01 socket");
      assert.equal(liveIds(afterCombineUndoSnap).get("ws02"), ids0.get("ws02"), "undo after combine must preserve ws02 socket");

      // Swap panes via Alt+Shift+F6 -> Shift+ArrowRight (explicit Swap gesture) -> swaps ws01 and ws02 live with ZERO reconnect AND auto-saves!
      await page.locator('.ws-cell[data-ws-session="ws01"] .xterm-screen').click();
      await page.keyboard.press("Alt+Shift+F6");
      await page.locator('.ws-pane-picker[data-ws-picker-mode="overlay"]').waitFor({ state: "visible" });
      await page.keyboard.press("Shift+ArrowRight");
      await page.waitForFunction(() => [...document.querySelectorAll(".ws-cell")].map((c) => c.dataset.wsSession).join(",") === "ws02,ws01");
      await page.keyboard.press("Escape");
      const afterSwapSnap = await waitFixture("keyboard swap auto-saved", (d) => {
        const w = d.workspaces.find((x) => x.name === "DockDesk");
        return w?.tree?.children?.map((c) => c.session?.name).join(",") === "ws02,ws01";
      });
      assert.equal(liveIds(afterSwapSnap).get("ws01"), ids0.get("ws01"), "keyboard swap must preserve ws01 socket");
      assert.equal(liveIds(afterSwapSnap).get("ws02"), ids0.get("ws02"), "keyboard swap must preserve ws02 socket");
      assert.ok(afterSwapSnap.attachments.every((a) => a.resizes === 0) && afterSwapSnap.counters.refits === 0,
        "keyboard swap must emit zero RESIZE_REQUEST and zero refits");
      assert.equal(await page.locator(".ws-workspace-save-layout").count(), 0, "no manual Save layout button under autosave");
      assert.equal(await page.locator(".ws-workspace-undo-layout").isVisible(), true, "Undo stays visible after swap auto-saves");

      // 12b. Open transient Alt+Shift+F6 pane overlay and drag ws02 pill to bottom zone of ws01 -> stacks vertically (column) with ZERO reconnect!
      await page.locator('.ws-cell[data-ws-session="ws01"] .xterm-screen').click();
      await page.keyboard.press("Alt+Shift+F6");
      await page.locator('.ws-pane-picker[data-ws-picker-mode="overlay"]').waitFor({ state: "visible" });
      await dragToZone(page.locator('.ws-pane-pill[data-ws-session="ws02"]'), "ws01", 0.5, 0.88);
      await page.waitForFunction(() => document.querySelector(".ws-root > .ws-split")?.classList.contains("ws-split--column") === true);
      const afterPillDock = await waitFixture("pill dock column auto-saved", (d) =>
        d.workspaces.find((x) => x.name === "DockDesk")?.tree?.direction === "column");
      assert.equal(liveIds(afterPillDock).get("ws01"), ids0.get("ws01"), "header pill dock must preserve ws01 socket");
      assert.equal(liveIds(afterPillDock).get("ws02"), ids0.get("ws02"), "header pill dock must preserve ws02 socket");
      assert.ok(afterPillDock.attachments.every((a) => a.resizes === 0), "header pill dock must emit zero RESIZE_REQUEST");

      // 12c. Undo restores horizontal swapped row cleanly AND auto-saves the restored layout!
      await page.locator(".ws-workspace-undo-layout").click();
      await page.waitForFunction(() => document.querySelector(".ws-root > .ws-split")?.classList.contains("ws-split--row") === true
        && [...document.querySelectorAll(".ws-cell")].map((c) => c.dataset.wsSession).join(",") === "ws02,ws01");
      await waitFixture("Undo restored row auto-saved", (d) => {
        const w = d.workspaces.find((x) => x.name === "DockDesk");
        return w?.tree?.direction === "row" && w?.tree?.children?.map((c) => c.session?.name).join(",") === "ws02,ws01";
      });

      // 12d. Switcher Split Right + Split Below inside workspace pane auto-save cleanly!
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-tag').click();
      const splitRightBtn = page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-identity__details:not([hidden]) button[aria-label="Split right with ws03"]');
      await splitRightBtn.waitFor({ state: "visible" });
      await splitRightBtn.click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 3
        && !!document.querySelector('.ws-cell[data-ws-session="ws03"]'));

      await page.locator('.ws-cell[data-ws-session="ws03"] .persea-unified-tag').click();
      const splitBelowBtn = page.locator('.ws-cell[data-ws-session="ws03"] .persea-unified-identity__details:not([hidden]) button[aria-label="Split below with ws04"]');
      await splitBelowBtn.waitFor({ state: "visible" });
      await splitBelowBtn.click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 4
        && !!document.querySelector('.ws-cell[data-ws-session="ws04"]'));

      // 12e. Auto-save persists the 4-pane tree automatically with zero reconnect!
      const countTreeLeaves = (node) => (node.kind === "leaf" ? 1 : node.children.reduce((acc, c) => acc + countTreeLeaves(c), 0));
      const afterSaveSnap = await waitFixture("Switcher splits auto-saved 4 panes", (d) =>
        countTreeLeaves(d.workspaces.find((x) => x.name === "DockDesk").tree) === 4);
      assert.equal(liveIds(afterSaveSnap).get("ws01"), ids0.get("ws01"), "Switcher splits must preserve ws01 socket");
      assert.equal(liveIds(afterSaveSnap).get("ws02"), ids0.get("ws02"), "Switcher splits must preserve ws02 socket");
      assert.ok(afterSaveSnap.attachments.every((a) => a.resizes === 0) && afterSaveSnap.counters.refits === 0,
        "Switcher splits must emit zero RESIZE_REQUEST and zero refits");

      // 12f. Bounded hidden tombstones: uncheck ws04 in Edit -> socket stays parked AND auto-saves,
      //      Undo resurrects EXACT SAME ws04 socket (zero reconnect) AND auto-saves!
      //      Then uncheck ws04 + add ws05, ws06, ws07 -> total live sockets NEVER exceed PANE_CAP (6),
      //      burst coalesces to <= 2 PUTs, and Revert + Done restores 4 panes without exceeding 6 live sockets!
      const ws04IdBeforePark = liveIds(afterSaveSnap).get("ws04");
      await page.locator(".ws-workspace-edit").click();
      await page.locator(".ws-editor:not([hidden])").waitFor();
      await page.locator('.ws-editor__session-chip[data-ws-session="ws04"] input').uncheck();
      await page.waitForFunction(() => document.querySelectorAll(".ws-cell").length === 3);
      const parkedSnap = await waitFixture("uncheck ws04 auto-saved", (d) => countTreeLeaves(d.workspaces.find((w) => w.name === "DockDesk").tree) === 3);
      assert.equal(parkedSnap.attachments.find((a) => a.id === ws04IdBeforePark)?.live, true,
        "removing ws04 in live working tree must keep its socket parked even after auto-save confirms");

      await page.locator(".ws-editor__undo").click();
      await page.waitForFunction(() => document.querySelectorAll(".ws-cell").length === 4);
      const resurrectedSnap = await waitFixture("Undo ws04 auto-saved", (d) => countTreeLeaves(d.workspaces.find((w) => w.name === "DockDesk").tree) === 4);
      assert.equal(liveIds(resurrectedSnap).get("ws04"), ws04IdBeforePark,
        "Undo must resurrect parked ws04 with the EXACT same live WebSocket (zero reconnect)");

      // Uncheck ws04 again (1 parked + 3 visible = 4), then rapidly check ws05, ws06, ws07 -> reaches 6 visible!
      await control({ clearWorkspaceWriteLog: true, holdWorkspaceWrite: true });
      await page.locator('.ws-editor__session-chip[data-ws-session="ws04"] input').uncheck();
      await page.waitForFunction(() => document.querySelectorAll(".ws-cell").length === 3);
      for (const extra of ["ws05", "ws06", "ws07"]) {
        await page.locator(`.ws-editor__session-chip[data-ws-session="${extra}"] input`).check();
      }
      await control({ releaseWorkspaceWrite: true });
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 6);
      const capSnap = await waitFixture("6-pane burst auto-saved", (d) => countTreeLeaves(d.workspaces.find((w) => w.name === "DockDesk").tree) === 6);
      assert.equal(capSnap.attachments.find((a) => a.id === ws04IdBeforePark)?.live, false,
        "reaching PANE_CAP (6) must evict parked ws04 tombstone before exceeding 6 live sockets");
      assert.ok(capSnap.attachments.filter((a) => a.live).length <= 6,
        `live sockets must NEVER exceed PANE_CAP=6 (got ${capSnap.attachments.filter((a) => a.live).length})`);
      assert.ok(capSnap.workspaceWriteLog.length >= 1 && capSnap.workspaceWriteLog.length <= 2,
        `rapid 4-step pane burst must coalesce into <= 2 PUTs (got ${JSON.stringify(capSnap.workspaceWriteLog)})`);
      assert.ok(capSnap.workspaceWriteLog.every((e) => e.status === 200),
        `rapid 4-step pane burst must have zero 409s (got ${JSON.stringify(capSnap.workspaceWriteLog)})`);
      await page.locator(".ws-editor__revert").click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 4);
      const afterRevertCap = await waitFixture("Revert from 6 panes auto-saved 4 panes", (d) => countTreeLeaves(d.workspaces.find((w) => w.name === "DockDesk").tree) === 4);
      assert.ok(afterRevertCap.attachments.filter((a) => a.live).length <= 6,
        `Revert from 6 panes must NEVER exceed PANE_CAP=6 live sockets (got ${afterRevertCap.attachments.filter((a) => a.live).length})`);
      await page.locator(".ws-editor__done").click();
      await page.waitForFunction(() => document.querySelector(".ws-editor")?.hidden === true);
      assert.equal(await page.locator(".ws-workspace-undo-layout").isHidden(), true,
        "Done after Revert must keep header Undo hidden");

      // 12g. Depth-cap legal-zone-only overlay during drag + per-direction Switcher split buttons + Escape cancel!
      await page.locator(".ws-workspace-switcher__trigger").click();
      await page.locator('.ws-workspace-switcher__item[data-ws-workspace="LockedDeep"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "LockedDeep"
        && document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 5);

      // At max depth (ws04 sits inside depth-3 row), Split right is legal (arity 2->3) while Split below would exceed depth 3 and must be hidden!
      await page.locator('.ws-cell[data-ws-session="ws04"] .persea-unified-tag').click();
      const ws04Menu = page.locator('.ws-cell[data-ws-session="ws04"] .persea-unified-identity__details:not([hidden])');
      await ws04Menu.locator('button[aria-label="Split right with ws06"]').waitFor({ state: "visible" });
      assert.equal(await ws04Menu.locator('button[aria-label="Split below with ws06"]').isHidden(), true,
        "depth-limited pane switcher must hide impossible Split below direction while keeping legal Split right");
      await page.keyboard.press("Escape");

      let observedDrag;
      await dragToZone(
        page.locator('.ws-cell[data-ws-session="ws01"] .ws-cell__drag-grip'),
        "ws04",
        0.5,
        0.08,
        {
          cancelWithEscape: true,
          inspect: async () => {
            observedDrag = await page.evaluate(() => {
              const cell = document.querySelector('.ws-cell[data-ws-session="ws04"]');
              return {
                legalZones: (cell?.dataset.wsLegalZones ?? "").split(/\s+/).filter(Boolean).sort(),
                activeZone: cell?.dataset.wsDropZone ?? "",
              };
            });
          },
        },
      );
      assert.ok(observedDrag, "drop overlay must inspect zones during drag");
      assert.deepEqual(observedDrag.legalZones, ["center", "left", "right"],
        `depth-exceeding top/bottom zones must be excluded from legalZones (got ${JSON.stringify(observedDrag)})`);
      assert.equal(observedDrag.activeZone, "center",
        `hovering over depth-exceeding top edge must fall back to legal center swap instead of illegal top split (got ${JSON.stringify(observedDrag)})`);
      const writesBeforeCancelDrag = (await snap()).counters.workspaceWrites;
      assert.equal(await page.locator(".ws-workspace-save-layout").count(), 0);
      await page.waitForTimeout(300);
      assert.equal((await snap()).counters.workspaceWrites, writesBeforeCancelDrag, "Escape-cancelled drag must issue zero PUTs");
      assert.equal(await page.evaluate(() => [...document.querySelectorAll(".ws-root [style]")].filter((el) => !el.closest(".persea-unified-terminal")).length), 0,
        "workspace docking chrome must leave zero inline [style] attributes");

      assert.deepEqual(errors, [], `Docking/tombstones browser errors: ${JSON.stringify(errors)}`);
      await context.close();
    }

    // --- 13. In-pane Reader Split (full-buffer independent scroll, boundary-crossing
    // finalization, alt-screen normal-buffer readability, logical cell-range selection
    // + rich HTML copy, divider resize & orientation flip, Escape clear/close, zero WS/resize)
    // AND opt-in Fit width chip on clipped workspace cell ---
    {
      await control({
        reset: true,
        sessions: ["ws01", "ws02"],
        preferences: { theme: "tokyo-night", revision: 1, stored: true, available: true },
        workspace: {
          name: "ReaderDesk",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws01"), leaf("ws02")] },
        },
      });
      // Make ws02 wide (180 cols) so inside a 50% cell at 1024px it hits the 9px floor and clips horizontally.
      await control({ session: "ws02", columns: 180, rows: 24 });

      const context = await browser.newContext(contextOptions({ viewport: { width: 1024, height: 768 } }));
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("400")) errors.push(m.text()); });

      // Stub clipboard capture before page load so rich+plain Reader Copy works deterministically in Chromium & WebKit.
      await page.addInitScript(() => {
        window.__copiedItems = [];
        const stubClipboard = {
          write: async (items) => {
            const captured = [];
            for (const item of items) {
              const entry = {};
              for (const type of item.types) {
                const blob = await item.getType(type);
                entry[type] = await blob.text();
              }
              captured.push(entry);
            }
            window.__copiedItems.push(...captured);
          },
          writeText: async (text) => {
            window.__copiedItems.push({ "text/plain": text });
          },
        };
        try {
          Object.defineProperty(navigator, "clipboard", { value: stubClipboard, configurable: true });
        } catch {
          /* ignore */
        }
      });

      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=ReaderDesk`);
      await page.locator(".ws-landing__open").click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);

      // 13a. Opt-in Fit width chip appears on horizontally clipped ws02 with ZERO silent refit,
      //      and clicking it explicitly triggers POST /api/session-refits!
      const ws02FitChip = page.locator('.ws-cell[data-ws-session="ws02"] .persea-unified-fit-chip');
      await ws02FitChip.waitFor({ state: "visible" });
      const beforeFitClick = await snap();
      assert.equal(beforeFitClick.counters.refits, 0, "clipped narrow pane must NEVER auto-refit tmux width");
      assert.ok(beforeFitClick.attachments.every((a) => a.resizes === 0), "clipped narrow pane must emit zero RESIZE_REQUEST");
      await page.locator('.ws-cell[data-ws-session="ws02"] .persea-unified-fit-chip__action').click();
      await page.waitForFunction(() => true);
      await page.waitForTimeout(150);
      const afterFitClick = await snap();
      assert.equal(afterFitClick.counters.refits, 1, "explicit click on Fit width chip must trigger POST /api/session-refits");

      // 13b. Write 75 lines (with colored ANSI tokens) to ws01 so normal buffer has real scrollback.
      const lines = Array.from({ length: 75 }, (_, i) => `READER_LINE_${String(i).padStart(2, "0")} \x1b[31mRED_TOKEN_${String(i).padStart(2, "0")}\x1b[0m`);
      await control({ session: "ws01", writeLive: lines.join("\r\n") + "\r\n" });
      await page.waitForFunction(() => (document.querySelector('.ws-cell[data-ws-session="ws01"] .xterm-rows')?.textContent ?? "").includes("READER_LINE_74"));

      const wsBeforeReader = (await snap()).counters.websockets;
      const refitsBeforeReader = (await snap()).counters.refits;

      // Focus ws01 and open Reader Split via Alt+Shift+F6 -> R!
      await page.locator('.ws-cell[data-ws-session="ws01"] .xterm-screen').click();
      await page.keyboard.press("Alt+Shift+F6");
      await page.keyboard.press("r");
      const readerPanel = page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-reader');
      await readerPanel.waitFor({ state: "visible" });

      // Zero extra WebSocket and zero resize/refit!
      const afterReaderOpen = await snap();
      assert.equal(afterReaderOpen.counters.websockets, wsBeforeReader, "Reader Split must open zero additional WebSockets");
      assert.equal(afterReaderOpen.counters.refits, refitsBeforeReader, "Reader Split must trigger zero refits");
      assert.ok(afterReaderOpen.attachments.every((a) => a.resizes === 0), "Reader Split must emit zero RESIZE_REQUEST");

      // Scroll reader independently to top -> READER_LINE_00 visible in reader while live xterm keeps READER_LINE_74 pinned at tail!
      await page.evaluate(() => {
        const scroller = document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-reader__scroll');
        scroller.scrollTop = 0;
      });
      await page.waitForFunction(() => (document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-reader')?.textContent ?? "").includes("READER_LINE_00"));
      await page.waitForFunction(() => {
        const rows = document.querySelector('.ws-cell[data-ws-session="ws01"] .xterm-rows')?.textContent ?? "";
        const vp = document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-scroll');
        const maxTop = vp ? Math.max(0, vp.scrollHeight - vp.clientHeight) : 0;
        return rows.includes("READER_LINE_74") && vp && Math.abs(vp.scrollTop - maxTop) <= 4;
      });

      // Double-click colored token RED_TOKEN_00 inside reader -> Copy enables, selection bar renders,
      // and clicking Copy writes BOTH plain text AND styled rich HTML (<pre + monospace + color)!
      const tokenBox = await page.evaluate(() => {
        const rows = [...document.querySelectorAll('.ws-cell[data-ws-session="ws01"] .persea-unified-reader .persea-unified-history__row')];
        for (const row of rows) {
          for (const span of row.querySelectorAll("span")) {
            if (span.textContent && span.textContent.includes("RED_TOKEN_00")) {
              const r = span.getBoundingClientRect();
              return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
            }
          }
        }
        return null;
      });
      assert.ok(tokenBox, "RED_TOKEN_00 must be rendered in reader history");
      await page.mouse.dblclick(tokenBox.x, tokenBox.y);
      await page.waitForFunction(() => {
        const btn = document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-reader__copy');
        const sels = document.querySelectorAll('.ws-cell[data-ws-session="ws01"] .persea-unified-reader .persea-unified-history__sel');
        return btn && !btn.disabled && sels.length > 0;
      });
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-reader__copy').click();
      await page.waitForFunction(() => window.__copiedItems.length > 0);
      const copied = await page.evaluate(() => window.__copiedItems[window.__copiedItems.length - 1]);
      assert.ok((copied["text/plain"] ?? "").includes("RED_TOKEN_00"), `Reader Copy plain text must contain RED_TOKEN_00 (got ${JSON.stringify(copied)})`);
      assert.ok((copied["text/html"] ?? "").includes("<pre") && (copied["text/html"] ?? "").includes("color:"),
        `Reader Copy HTML must preserve rich ANSI color inside <pre> (got ${JSON.stringify(copied)})`);

      // Boundary-crossing finalization: jump reader to Live, write an updated line that scrolls across baseY,
      // then scroll back up to verify the finalized content is preserved cleanly.
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-reader__live').click();
      await control({ session: "ws01", writeLive: "BOUNDARY_BEFORE\rBOUNDARY_FINALIZED_OK\r\n" + Array.from({ length: 30 }, (_, i) => `PUSH_${i}`).join("\r\n") + "\r\n" });
      await page.waitForFunction(() => (document.querySelector('.ws-cell[data-ws-session="ws01"] .xterm-rows')?.textContent ?? "").includes("PUSH_29"));
      const finalizedFound = await page.evaluate(async () => {
        const scroller = document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-reader__scroll');
        const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        // Step upwards to scan the newly scrolled-off boundary region, yielding
        // one animation frame per step for frame-batched Reader Split rendering.
        for (let top = maxTop; top >= 0; top -= Math.max(80, Math.floor(scroller.clientHeight * 0.6))) {
          scroller.scrollTop = top;
          scroller.dispatchEvent(new Event("scroll"));
          await new Promise((r) => requestAnimationFrame(r));
          const text = document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-reader')?.textContent ?? "";
          if (text.includes("BOUNDARY_FINALIZED_OK") && !text.includes("BOUNDARY_BEFORE")) return true;
        }
        return false;
      });
      assert.equal(finalizedFound, true, "rows rewritten before scrolling across baseY must finalize cleanly in Reader Split");

      // Alt-screen normal-buffer readability: enter alt-screen -> reader shows "Reader · normal buffer"
      // and keeps normal-buffer lines readable while live xterm shows the alt-screen app!
      await control({ session: "ws01", writeLive: "\x1b[?1049hALT_APP_SCREEN_99" });
      await page.waitForFunction(() => (document.querySelector('.ws-cell[data-ws-session="ws01"] .xterm-rows')?.textContent ?? "").includes("ALT_APP_SCREEN_99")
        && document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-reader')?.dataset.altScreen === "true");
      assert.equal(
        await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-reader__title').textContent(),
        "Reader · normal buffer",
        "alt-screen must label reader as normal buffer",
      );
      await page.evaluate(() => {
        const scroller = document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-reader__scroll');
        scroller.scrollTop = 0;
        scroller.dispatchEvent(new Event("scroll"));
      });
      await page.waitForFunction(() => (document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-reader')?.textContent ?? "").includes("READER_LINE_00"));
      await control({ session: "ws01", writeLive: "\x1b[?1049l" });

      // Orientation flip + divider keyboard resize with ZERO RESIZE_REQUEST!
      const orientBefore = await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-stage').getAttribute("data-reader-split");
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-reader__orient').click();
      const orientAfter = await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-stage').getAttribute("data-reader-split");
      assert.notEqual(orientAfter, orientBefore, "orientation button must flip top <-> left");
      const readerDivider = page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-reader__divider');
      await readerDivider.focus();
      const shareBefore = Number(await readerDivider.getAttribute("aria-valuenow"));
      await page.keyboard.press(orientAfter === "left" ? "ArrowRight" : "ArrowDown");
      const shareAfter = Number(await readerDivider.getAttribute("aria-valuenow"));
      assert.equal(shareAfter, shareBefore + 5, "reader divider keyboard resize must adjust share by 5%");

      // Escape once clears selection; verify reader rows are accessible (no aria-hidden),
      // keyboard Shift+ArrowDown creates a selectable range, then Escape clears and closes cleanly!
      assert.equal(
        await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-reader .persea-unified-history').getAttribute("aria-hidden"),
        null,
        "Reader Split history rows must remain exposed to assistive technology",
      );
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-reader__scroll').focus();
      await page.keyboard.press("Escape");
      assert.equal(await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-reader__copy').isDisabled(), true,
        "first Escape must clear reader selection");
      assert.equal(await readerPanel.isVisible(), true, "first Escape with selection must keep reader open");
      await page.keyboard.press("Shift+ArrowDown");
      assert.equal(await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-reader__copy').isDisabled(), false,
        "keyboard Shift+ArrowDown in focused reader must create a copyable selection");
      await page.keyboard.press("Escape");
      assert.equal(await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-reader__copy').isDisabled(), true,
        "Escape must clear keyboard reader selection");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-reader')?.hidden === true);

      // Finding #7 regression: closing Reader via Escape OR × when Reader owns focus
      // MUST restore keyboard focus to its live terminal on desktop (not document.body)!
      const focusAfterEscape = await page.evaluate(() => {
        const active = document.activeElement;
        const cell = active?.closest?.(".ws-cell");
        return {
          session: cell?.dataset?.wsSession ?? "",
          isXtermTextarea: active?.classList?.contains("xterm-helper-textarea") === true,
          tag: active?.tagName ?? "",
        };
      });
      assert.equal(focusAfterEscape.session, "ws01", `Escape close of Reader must restore focus to ws01 terminal: ${JSON.stringify(focusAfterEscape)}`);
      assert.equal(focusAfterEscape.isXtermTextarea, true, `Escape close of Reader must focus xterm textarea, not ${JSON.stringify(focusAfterEscape)}`);

      // Reopen Reader, select text, focus the Copy button (P2 #6), press Escape -> selection
      // clears, which disables Copy, AND focus moves to Reader scroller (not body) so a second Escape closes Reader!
      // Also test P1 #5: holding Escape (repeat keydowns before keyup) MUST NOT leak ESC bytes
      // into the newly focused live terminal, whereas a subsequent fresh Escape DOES reach it.
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-quick-actions').click();
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-sheet__tile', { hasText: "Reader split" }).click();
      await readerPanel.waitFor({ state: "visible" });
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-reader__scroll').focus();
      await page.keyboard.press("Shift+ArrowDown");
      const readerCopyBtn = page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-reader__copy');
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-reader__copy:enabled').waitFor({ state: "visible" });
      await readerCopyBtn.focus();
      await page.keyboard.press("Escape");
      assert.equal(await readerCopyBtn.isDisabled(), true, "Escape while Copy is focused must clear selection and disable Copy");
      assert.equal(await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-reader__preview').isVisible(), true, "Preview needs no selection");
      const focusAfterCopyClear = await page.evaluate(() => ({
        isReaderScroll: document.activeElement?.classList?.contains("persea-unified-reader__scroll") === true,
        tag: document.activeElement?.tagName ?? "",
      }));
      assert.equal(focusAfterCopyClear.isReaderScroll, true,
        `clearing selection while Copy was focused must move focus to Reader scroller, not ${JSON.stringify(focusAfterCopyClear)}`);

      const snapBeforeHeldEsc = await snap();
      const ws01InputsBeforeEsc = (snapBeforeHeldEsc.attachments || [])
        .filter((a) => a.session === "ws01")
        .reduce((acc, a) => acc + (Array.isArray(a.inputs) ? a.inputs.length : 0), 0);
      // Hold Escape: initial press closes Reader + focuses xterm, followed by held repeats before keyup!
      await page.keyboard.down("Escape");
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-reader')?.hidden === true);
      await page.keyboard.down("Escape");
      await page.keyboard.down("Escape");
      await page.waitForTimeout(80);
      await page.keyboard.up("Escape");
      await page.waitForTimeout(80);
      const snapAfterHeldEsc = await snap();
      const ws01InputsAfterHeldEsc = (snapAfterHeldEsc.attachments || [])
        .filter((a) => a.session === "ws01")
        .reduce((acc, a) => acc + (Array.isArray(a.inputs) ? a.inputs.length : 0), 0);
      assert.equal(ws01InputsAfterHeldEsc, ws01InputsBeforeEsc,
        `held Escape while closing Reader leaked ESC bytes into ws01 terminal! before=${ws01InputsBeforeEsc} after=${ws01InputsAfterHeldEsc}`);

      // Reopen Reader, click inside Reader so it owns focus, then click × -> live terminal MUST regain focus!
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-quick-actions').click();
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-sheet__tile', { hasText: "Reader split" }).click();
      await readerPanel.waitFor({ state: "visible" });
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-reader__scroll').focus();
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-reader__close').click();
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-reader')?.hidden === true);
      const focusAfterCloseBtn = await page.evaluate(() => {
        const active = document.activeElement;
        const cell = active?.closest?.(".ws-cell");
        return {
          session: cell?.dataset?.wsSession ?? "",
          isXtermTextarea: active?.classList?.contains("xterm-helper-textarea") === true,
          tag: active?.tagName ?? "",
        };
      });
      assert.equal(focusAfterCloseBtn.session, "ws01", `× close of Reader must restore focus to ws01 terminal: ${JSON.stringify(focusAfterCloseBtn)}`);
      assert.equal(focusAfterCloseBtn.isXtermTextarea, true, `× close of Reader must focus xterm textarea, not ${JSON.stringify(focusAfterCloseBtn)}`);

      const finalReaderSnap = await snap();
      assert.equal(finalReaderSnap.counters.websockets, wsBeforeReader, "Reader Split lifecycle must never open extra sockets");
      assert.ok(finalReaderSnap.attachments.every((a) => a.resizes === 0), "Reader Split lifecycle must emit zero RESIZE_REQUEST");

      assert.deepEqual(errors, [], `Reader Split browser errors: ${JSON.stringify(errors)}`);
      await context.close();
    }

    // --- 14. Desktop /terminal → #scratch=<id> zero-reconnect promotion,
    // single pagehide/pageshow ownership, live docking/undo/storage,
    // honest scratch reload landing card, 1-click Save as workspace (zero
    // reconnect/resize), + New scratch, missing scratch refusal, Discard, and
    // phone posture gating ---
    {
      await control({
        reset: true,
        sessions: ["ws01", "ws02", "ws03"],
        preferences: { theme: "default", revision: 1, stored: true, available: true },
        workspace: {
          name: "ExistingDesk",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws01"), leaf("ws03")] },
        },
      });

      const context = await browser.newContext(contextOptions({ viewport: { width: 1280, height: 800 } }));
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      page.on("console", (m) => { if (m.type() === "error" && !/409 \(Conflict\)/.test(m.text())) errors.push(m.text()); });

      // 14a. Open ws01 on desktop /terminal via Dashboard click.
      await page.goto(`${fixture.origin}/`);
      await page.locator('#dashboard-sessions .session-card', { hasText: "ws01" }).locator("a.action-unified-open").click();
      await page.waitForFunction(() => window.location.pathname === "/terminal"
        && (document.querySelector(".xterm-rows")?.textContent ?? "").includes("fixture-live ws01"));

      // Write distinctive output into ws01 before promotion to confirm zero xterm recreate.
      await control({ session: "ws01", writeLive: "PROMOTED_ZERO_RECONNECT_OK\r\n" });
      await page.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent ?? "").includes("PROMOTED_ZERO_RECONNECT_OK"));

      const beforePromote = await snap();
      const ws01AttBefore = beforePromote.attachments.find((a) => a.session === "ws01" && a.live);
      assert.ok(ws01AttBefore, "ws01 must be live on /terminal before promotion");
      const wsCountBeforePromote = beforePromote.counters.websockets;
      const writesBeforePromote = beforePromote.counters.workspaceWrites;

      // Open single-terminal switcher: verify Dashboard link, Workspaces tab, and Split Right on ws02.
      await page.locator(".persea-unified-tag").click();
      await page.locator('.persea-unified-identity__details:not([hidden]) .persea-session-switcher__row[aria-label="Switch to ws02"]').waitFor({ state: "visible" });
      const prePromoteUI = await page.evaluate(() => ({
        hasDashboard: !!document.querySelector(".persea-unified-identity__dashboard"),
        hasModesBar: !!document.querySelector(".persea-session-switcher__modes:not([hidden])"),
        ws02SplitRowVisible: !document.querySelector('button[aria-label="Split right with ws02"]')?.hidden,
        ws01SplitRowVisible: !!document.querySelector('button[aria-label="Split right with ws01"]:not([hidden])'),
      }));
      assert.equal(prePromoteUI.hasDashboard, true, "standalone /terminal switcher must show Dashboard link");
      assert.equal(prePromoteUI.hasModesBar, true, "standalone /terminal switcher must show Sessions | Workspaces tabs");
      assert.equal(prePromoteUI.ws02SplitRowVisible, true, "desktop /terminal switcher must offer Split Right on other sessions");
      assert.equal(prePromoteUI.ws01SplitRowVisible, false, "desktop /terminal switcher must hide Split Right on the current session");

      // Click Split Right on ws02 -> promotes live into /workspace?engine=unified-dev#scratch=<id> with ZERO reconnect on ws01!
      await page.locator('button[aria-label="Split right with ws02"]').click();
      await page.waitForFunction(() => window.location.pathname === "/workspace"
        && window.location.hash.startsWith("#scratch=")
        && document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2
        && (document.querySelector('.ws-cell[data-ws-session="ws02"] .xterm-rows')?.textContent ?? "").includes("fixture-live ws02"));

      const scratchMatch = page.url().match(/#scratch=([a-z0-9]{8,32})$/);
      assert.ok(scratchMatch, `promoted URL must be strict #scratch=<id> (got ${page.url()})`);
      const scratchId = scratchMatch[1];

      const afterPromote = await snap();
      const ws01AttAfter = afterPromote.attachments.find((a) => a.session === "ws01" && a.live);
      const ws02AttAfter = afterPromote.attachments.find((a) => a.session === "ws02" && a.live);
      assert.equal(ws01AttAfter?.id, ws01AttBefore.id, "desktop /terminal → scratch promotion must preserve ws01's EXACT live WebSocket (zero reconnect)");
      assert.ok(ws02AttAfter, "promoted scratch workspace must attach ws02 live");
      assert.equal(afterPromote.counters.websockets, wsCountBeforePromote + 1, "promotion must open exactly 1 new WebSocket (ws02 only)");
      assert.equal(afterPromote.counters.workspaceWrites, writesBeforePromote, "scratch promotion must issue zero server workspace writes");
      assert.equal(afterPromote.counters.refits, 0, "scratch promotion must issue zero /api/session-refits");
      assert.ok(afterPromote.attachments.every((a) => a.resizes === 0), "scratch promotion must emit zero RESIZE_REQUEST");

      const promotedState = await page.evaluate((id) => ({
        ws01HasMarker: (document.querySelector('.ws-cell[data-ws-session="ws01"] .xterm-rows')?.textContent ?? "").includes("PROMOTED_ZERO_RECONNECT_OK"),
        title: document.querySelector(".ws-workspace-title")?.textContent,
        badgeVisible: !document.querySelector(".ws-workspace-scratch-badge")?.hidden,
        saveAsVisible: !document.querySelector(".ws-workspace-save-as")?.hidden,
        editHidden: document.querySelector(".ws-workspace-edit")?.hidden,
        storedScratch: sessionStorage.getItem(`persea-workspace-scratch-v1:${id}`),
        reloadHandleCleared: sessionStorage.getItem("persea-unified-terminal-reload-handle-v1"),
      }), scratchId);
      assert.equal(promotedState.ws01HasMarker, true, "ws01 terminal buffer must survive reparenting untouched");
      assert.equal(promotedState.title, "Scratch workspace");
      assert.equal(promotedState.badgeVisible, true, "scratch header must show Unsaved badge");
      assert.equal(promotedState.saveAsVisible, true, "scratch header must show Save as workspace action");
      assert.equal(promotedState.editHidden, true, "scratch header must hide Edit workspace until saved");
      assert.ok(promotedState.storedScratch && promotedState.storedScratch.includes("ws01") && promotedState.storedScratch.includes("ws02"),
        `scratch tree must be persisted in sessionStorage (${promotedState.storedScratch})`);
      assert.equal(promotedState.reloadHandleCleared, null, "promotion must clear single-terminal reload handle from sessionStorage");

      // Open ws01's per-pane switcher after promotion: Dashboard removed, Workspaces tab hidden, ws02 marked sibling-live!
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-identity__details:not([hidden]) .persea-session-switcher__row').first().waitFor({ state: "visible" });
      const postPromoteSwitcher = await page.evaluate(() => {
        const cell = document.querySelector('.ws-cell[data-ws-session="ws01"]');
        const rows = [...(cell?.querySelectorAll(".persea-session-switcher__row") ?? [])];
        const ws02Row = rows.find((r) => (r.getAttribute("aria-label") ?? "").includes("ws02"));
        return {
          hasDashboard: !!cell?.querySelector(".persea-unified-identity__dashboard"),
          modesHidden: cell?.querySelector(".persea-session-switcher__modes")?.hidden ?? true,
          ws02Aria: ws02Row?.getAttribute("aria-label") ?? "",
        };
      });
      assert.equal(postPromoteSwitcher.hasDashboard, false, "promoted workspace cell must remove single-terminal Dashboard button");
      assert.equal(postPromoteSwitcher.modesHidden, true, "promoted workspace cell must hide single-terminal Workspaces tab");
      assert.ok(postPromoteSwitcher.ws02Aria.includes("Focus pane ws02"), `promoted pane must recognize ws02 as a live sibling (${postPromoteSwitcher.ws02Aria})`);
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-tag').click();

      // Verify single pagehide/pageshow lifecycle owner: a persisted bfcache suspend+resume
      // detaches ws01 once and reattaches it cleanly (double suspend from stale app.ts listener
      // would overwrite resumeOnRestore=false and leave ws01 permanently detached!).
      const wsBeforeBfcache = (await snap()).counters.websockets;
      await page.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      });
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"]').length === 0);
      await page.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      });
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .persea-unified-scroll .xterm-rows').length === 2);
      const afterBfcache = await snap();
      assert.equal(afterBfcache.counters.websockets, wsBeforeBfcache + 2,
        "persisted pagehide/pageshow must suspend and resume each promoted/sibling pane cleanly once");

      // 14b. Live split + Undo inside #scratch=<id> updates sessionStorage with zero server writes,
      // and a delayed pane COMMIT never steals focus from an active Save as workspace input.
      await control({ holdInventoryMs: 400 });
      await page.locator('.ws-cell[data-ws-session="ws02"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws02"] button[aria-label="Split below with ws03"]').click();
      await page.locator(".ws-workspace-save-as").click();
      const delayedSaveInput = page.locator('.ws-editor input[name="workspace_name"]');
      await delayedSaveInput.waitFor({ state: "visible" });
      await delayedSaveInput.fill("Draft");
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 3);
      await page.keyboard.type("XYZ");
      await page.waitForTimeout(80);
      const focusAfterCommit = await page.evaluate(() => ({
        isNameInput: document.activeElement?.getAttribute("name") === "workspace_name",
        value: document.querySelector('.ws-editor input[name="workspace_name"]')?.value ?? "",
      }));
      const snapAfterDelayedCommit = await snap();
      const ws03Inputs = snapAfterDelayedCommit.attachments.filter((a) => a.session === "ws03").reduce((sum, a) => sum + a.inputs.length, 0);
      assert.equal(focusAfterCommit.isNameInput, true, "delayed sibling COMMIT must never steal focus from Save as workspace input");
      assert.equal(focusAfterCommit.value, "DraftXYZ", "keystrokes typed after delayed sibling COMMIT must stay in Save as workspace input");
      assert.equal(ws03Inputs, 0, "delayed sibling COMMIT must receive zero leaked keystrokes intended for workspace name");
      await page.locator(".ws-editor__cancel").click();
      await page.waitForFunction(() => document.querySelector(".ws-editor")?.hidden === true);
      const storedAfter3rd = await page.evaluate((id) => sessionStorage.getItem(`persea-workspace-scratch-v1:${id}`), scratchId);
      assert.ok(storedAfter3rd && storedAfter3rd.includes("ws03"), "adding a pane in scratch must update sessionStorage");
      await page.locator(".ws-workspace-undo-layout").click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      const storedAfterUndo = await page.evaluate((id) => sessionStorage.getItem(`persea-workspace-scratch-v1:${id}`), scratchId);
      assert.ok(storedAfterUndo && !storedAfterUndo.includes("ws03"), "Undo in scratch must persist reverted tree to sessionStorage");

      // 14c. Reload #scratch=<id> -> honest landing card with ZERO auto-attach, then Reopen works.
      const wsBeforeScratchReload = (await snap()).counters.websockets;
      await page.reload();
      await page.locator('.ws-landing[data-ws-landing="scratch"] .ws-landing__open').waitFor({ state: "visible" });
      await page.waitForTimeout(250);
      const afterScratchReload = await snap();
      assert.equal(afterScratchReload.counters.websockets, wsBeforeScratchReload, "reloading #scratch=<id> must NEVER auto-attach WebSockets");
      assert.equal(afterScratchReload.attachments.filter((a) => a.live).length, 0, "reloading #scratch=<id> must leave zero live attachments");
      const landingActions = await page.evaluate(() => ({
        reopen: document.querySelector(".ws-landing__open")?.textContent ?? "",
        saveAs: document.querySelector(".ws-landing__save-as")?.textContent ?? "",
        discard: document.querySelector(".ws-landing__discard")?.textContent ?? "",
      }));
      assert.ok(landingActions.reopen.includes("Reopen"), `scratch landing must offer Reopen (${JSON.stringify(landingActions)})`);
      assert.equal(landingActions.saveAs, "Save as workspace");
      assert.equal(landingActions.discard, "Discard");

      await page.locator(".ws-landing__open").click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);

      // 14d. 1-click live Save as workspace: conflict refusal keeps scratch, valid save transitions
      // to durable #name=... via 1 POST with ZERO reconnects and ZERO resize!
      const beforeSaveAs = await snap();
      const ws01LiveId = beforeSaveAs.attachments.find((a) => a.session === "ws01" && a.live)?.id;
      const ws02LiveId = beforeSaveAs.attachments.find((a) => a.session === "ws02" && a.live)?.id;
      assert.ok(ws01LiveId && ws02LiveId, "both panes must be live before Save as workspace");
      const wsCountBeforeSaveAs = beforeSaveAs.counters.websockets;
      const writesBeforeSaveAs = beforeSaveAs.counters.workspaceWrites;

      await page.locator(".ws-workspace-save-as").click();
      const saveAsInput = page.locator('.ws-editor input[name="workspace_name"]');
      await saveAsInput.waitFor({ state: "visible" });
      assert.ok((await saveAsInput.inputValue()).includes("ws01"), "Save as workspace must prefill suggested name");

      // Test duplicate-name 409 conflict stays on scratch cleanly.
      await saveAsInput.fill("ExistingDesk");
      await page.locator(".ws-editor__save").click();
      await page.waitForFunction(() => (document.querySelector(".ws-editor__status")?.textContent ?? "").includes("already in use"));
      assert.ok(page.url().includes(`#scratch=${scratchId}`), "409 conflict must keep scratch URL intact");
      const writesAfterConflict = (await snap()).counters.workspaceWrites;
      assert.equal(writesAfterConflict, writesBeforeSaveAs + 1, "409 conflict test must issue 1 rejected POST");

      // Now save under a unique name with Enter.
      await saveAsInput.fill("Promoted Desk");
      await saveAsInput.press("Enter");
      await page.waitForFunction(() => window.location.hash.includes("name=Promoted")
        && document.querySelector(".ws-workspace-title")?.textContent === "Promoted Desk");

      const afterSaveAs = await snap();
      assert.equal(afterSaveAs.counters.workspaceWrites, writesAfterConflict + 1, "Save as workspace must issue exactly 1 POST /api/workspaces");
      assert.equal(afterSaveAs.counters.websockets, wsCountBeforeSaveAs, "Save as workspace must preserve ALL live WebSockets with zero reconnect");
      assert.equal(afterSaveAs.attachments.find((a) => a.session === "ws01" && a.live)?.id, ws01LiveId, "ws01 socket ID must be unchanged after Save as workspace");
      assert.equal(afterSaveAs.attachments.find((a) => a.session === "ws02" && a.live)?.id, ws02LiveId, "ws02 socket ID must be unchanged after Save as workspace");
      assert.equal(afterSaveAs.counters.refits, 0, "Save as workspace must emit zero /api/session-refits");
      assert.ok(afterSaveAs.attachments.every((a) => a.resizes === 0), "Save as workspace must emit zero RESIZE_REQUEST");

      const durableAfterSaveAs = await page.evaluate((id) => ({
        scratchDeleted: sessionStorage.getItem(`persea-workspace-scratch-v1:${id}`) === null,
        badgeAbsent: document.querySelector(".ws-workspace-scratch-badge") === null,
        saveAsHidden: document.querySelector(".ws-workspace-save-as")?.hidden,
        editVisible: !document.querySelector(".ws-workspace-edit")?.hidden,
      }), scratchId);
      assert.equal(durableAfterSaveAs.scratchDeleted, true, "Save as workspace must delete the tab scratch entry");
      assert.equal(durableAfterSaveAs.badgeAbsent, true, "durable header must remove Unsaved scratch tab badge");
      assert.equal(durableAfterSaveAs.saveAsHidden, true, "durable header must hide Save as workspace button");
      assert.equal(durableAfterSaveAs.editVisible, true, "durable header must show Edit workspace button");

      // 14e. In-place switch inside scratch reconciles working tree, cell key &
      // sessionStorage; saving from scratch landing renders durable landing;
      // Back/Forward across saved -> /terminal -> saved preserves passive
      // arrival and disposes outgoing terminal cleanly; "+ New scratch",
      // QuotaExceededError handling, missing scratch ID, and Discard behave honestly.
      await page.locator('.ws-cell[data-ws-session="ws01"] .xterm-screen').click();
      await page.locator(".ws-workspace-switcher__trigger").click();
      await page.locator(".ws-workspace-switcher__new-scratch").click();
      await page.waitForFunction(() => window.location.hash.startsWith("#scratch=")
        && document.querySelector(".ws-workspace-title")?.textContent === "Scratch workspace"
        && document.querySelectorAll('.ws-cell[data-ws-state="live"]').length === 1);
      const newScratchId = page.url().match(/#scratch=([a-z0-9]{8,32})$/)?.[1];
      assert.ok(newScratchId && newScratchId !== scratchId, "+ New scratch must allocate a fresh scratch ID");
      const afterNewScratch = await snap();
      assert.equal(afterNewScratch.attachments.find((a) => a.session === "ws01" && a.live)?.id, ws01LiveId,
        "+ New scratch must keep the active pane's exact live socket with zero reconnect");
      assert.equal(afterNewScratch.attachments.find((a) => a.id === ws02LiveId)?.live, false,
        "+ New scratch must close non-active sibling sockets cleanly");

      // Split ws02 into this new scratch, then switch pane 1 in-place from ws01 -> ws03:
      // scratch sessionStorage AND live cell key must reconcile to ws03 + ws02!
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws01"] button[aria-label="Split right with ws02"]').click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-session-switcher__row[aria-label="Switch to ws03"]').click();
      await page.waitForFunction(() => !!document.querySelector('.ws-cell[data-ws-session="ws03"]')
        && (document.querySelector('.ws-cell[data-ws-session="ws03"] .xterm-rows')?.textContent ?? "").includes("fixture-live ws03"));
      const switchedScratchStored = await page.evaluate((id) => sessionStorage.getItem(`persea-workspace-scratch-v1:${id}`), newScratchId);
      assert.ok(switchedScratchStored && switchedScratchStored.includes("ws03") && switchedScratchStored.includes("ws02") && !switchedScratchStored.includes("ws01"),
        `switching pane in scratch must reconcile sessionStorage to live sessions (${switchedScratchStored})`);

      // Reload the switched scratch and save from the scratch landing card -> must render
      // focused durable landing card with the new name and only its 2 member panes.
      await page.reload();
      await page.locator('.ws-landing[data-ws-landing="scratch"] .ws-landing__save-as').waitFor({ state: "visible" });
      await page.locator(".ws-landing__save-as").click();
      const landingNameInput = page.locator(".ws-landing__save-input");
      await landingNameInput.fill("Landing Desk");
      await page.locator(".ws-landing__save-submit").click();
      await page.waitForFunction(() => window.location.hash.includes("name=Landing")
        && document.querySelector(".ws-landing__title")?.textContent === "Landing Desk");
      const savedLandingCheck = await page.evaluate(() => ({
        landingMode: document.querySelector(".ws-landing")?.dataset.wsLanding,
        hasFilter: !!document.querySelector(".ws-landing__filter"),
        sessions: [...document.querySelectorAll(".ws-landing__session")].map((n) => n.dataset.wsSession),
      }));
      assert.equal(savedLandingCheck.landingMode, "resume", "saving from scratch landing must transition to durable resume landing");
      assert.equal(savedLandingCheck.hasFilter, false, "durable landing after scratch save must not show all-sessions filter");
      assert.deepEqual(savedLandingCheck.sessions, ["ws03", "ws02"], "saved scratch must persist switched live sessions ws03 + ws02");

      // Missing/expired scratch ID shows honest unavailable state with zero sockets.
      const wsBeforeMissing = (await snap()).counters.websockets;
      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#scratch=deadbeef1234`);
      await page.locator(".ws-unavailable").waitFor({ state: "visible" });
      const missingText = await page.locator(".ws-unavailable").textContent();
      assert.ok(missingText.includes("scratch_unavailable"), `missing scratch must render scratch_unavailable (${missingText})`);
      assert.equal((await snap()).counters.websockets, wsBeforeMissing, "missing scratch ID must open zero WebSockets");

      // Create one more scratch via /terminal -> Split Right, verify Save -> Back -> Forward
      // (Back arrives passively via #adopt=1 without stealing control; Forward disposes
      // the live terminal and shows the saved workspace landing card).
      await page.goto(`${fixture.origin}/`);
      await page.locator('#dashboard-sessions .session-card', { hasText: "ws01" }).locator("a.action-unified-open").click();
      await page.waitForFunction(() => window.location.pathname === "/terminal"
        && (document.querySelector(".xterm-rows")?.textContent ?? "").includes("fixture-live ws01"));
      await page.locator(".persea-unified-tag").click();
      await page.locator('button[aria-label="Split right with ws02"]').click();
      await page.waitForFunction(() => window.location.pathname === "/workspace"
        && window.location.hash.startsWith("#scratch=")
        && document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      const backTestScratchId = page.url().match(/#scratch=([a-z0-9]{8,32})$/)?.[1];
      assert.ok(backTestScratchId, "back/forward test must produce a scratch URL");

      // Test QuotaExceededError on scratch update: warning shown & stale key invalidated.
      await page.evaluate(() => {
        const orig = Storage.prototype.setItem;
        window.__restoreSetItem = () => { Storage.prototype.setItem = orig; };
        Storage.prototype.setItem = function (k, v) {
          if (this === sessionStorage && String(k).startsWith("persea-workspace-scratch-v1:")) {
            throw new DOMException("quota exceeded", "QuotaExceededError");
          }
          return orig.call(this, k, v);
        };
      });
      await page.locator('.ws-cell[data-ws-session="ws02"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws02"] button[aria-label="Split below with ws03"]').click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 3);
      const quotaCheck = await page.evaluate((id) => {
        window.__restoreSetItem?.();
        return {
          notice: document.querySelector(".ws-workspace-notice")?.textContent ?? "",
          stored: sessionStorage.getItem(`persea-workspace-scratch-v1:${id}`),
        };
      }, backTestScratchId);
      assert.ok(quotaCheck.notice.includes("could not be saved in this tab"), `QuotaExceededError must surface header notice (${quotaCheck.notice})`);
      assert.equal(quotaCheck.stored, null, "QuotaExceededError must invalidate obsolete stored scratch arrangement");

      // Save as "History Desk", then Back -> passive /terminal (#adopt=1), then Forward -> clean landing card!
      await page.locator(".ws-workspace-save-as").click();
      await page.locator('.ws-editor input[name="workspace_name"]').fill("History Desk");
      await page.locator('.ws-editor input[name="workspace_name"]').press("Enter");
      await page.waitForFunction(() => window.location.hash.includes("name=History")
        && document.querySelector(".ws-workspace-title")?.textContent === "History Desk");

      await page.goBack();
      await page.waitForFunction(() => window.location.pathname === "/terminal"
        && window.location.hash.includes("adopt=1")
        && !window.location.hash.includes("handle=")
        && (document.querySelector(".xterm-rows")?.textContent ?? "").includes("fixture-live ws01"));

      const wsBeforeForward = (await snap()).counters.websockets;
      await page.goForward();
      await page.locator(".ws-landing__open").waitFor({ state: "visible" });
      await page.waitForTimeout(200);
      const afterForward = await snap();
      assert.equal(await page.locator(".ws-landing__title").textContent(), "History Desk",
        "Forward from /terminal into saved workspace must render the destination landing card");
      assert.equal(afterForward.counters.websockets, wsBeforeForward,
        "Forward into workspace must NEVER auto-attach WebSockets");
      assert.equal(afterForward.attachments.filter((a) => a.live).length, 0,
        "Forward from /terminal into /workspace must dispose the outgoing live terminal cleanly");

      // Test Discard on a fresh scratch landing card -> deletes storage and returns to Dashboard.
      await page.locator(".ws-landing__open").click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 3);
      await page.locator(".ws-workspace-switcher__trigger").click();
      await page.locator(".ws-workspace-switcher__new-scratch").click();
      await page.waitForFunction(() => window.location.hash.startsWith("#scratch="));
      const discardId = page.url().match(/#scratch=([a-z0-9]{8,32})$/)?.[1];
      assert.ok(discardId, "discard test scratch ID must exist");
      await page.reload();
      await page.locator(".ws-landing__discard").waitFor({ state: "visible" });
      await page.locator(".ws-landing__discard").click();
      await page.waitForFunction(() => window.location.pathname === "/");
      assert.equal(await page.evaluate((id) => sessionStorage.getItem(`persea-workspace-scratch-v1:${id}`), discardId), null,
        "Discard must remove scratch arrangement from sessionStorage");

      assert.deepEqual(errors, [], `Desktop scratch promotion errors: ${JSON.stringify(errors)}`);
      await context.close();

      // 14f. Phone posture on /terminal must NOT expose Split Right / Split Below promotion actions.
      const phoneContext = await browser.newContext(contextOptions({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: ENGINE === "chromium",
      }));
      const phonePage = await phoneContext.newPage();
      const phoneErrors = [];
      phonePage.on("pageerror", (e) => phoneErrors.push(String(e)));
      await phonePage.goto(`${fixture.origin}/`);
      await phonePage.locator('.session-card', { hasText: "ws01" }).locator("a.action-unified-open").click();
      await phonePage.waitForFunction(() => window.location.pathname === "/terminal"
        && (document.querySelector(".xterm-rows")?.textContent ?? "").includes("fixture-live ws01"));
      await phonePage.locator(".persea-unified-tag").click();
      await phonePage.locator('.persea-unified-identity__details:not([hidden]) .persea-session-switcher__row[aria-label="Switch to ws02"]').waitFor({ state: "visible" });
      const phoneSplits = await phonePage.evaluate(() => {
        const right = document.querySelector('button.persea-session-switcher__split-btn[aria-label="Split right with ws02"]');
        const below = document.querySelector('button.persea-session-switcher__split-btn[aria-label="Split below with ws02"]');
        const visibleCount = [...document.querySelectorAll(".persea-session-switcher__split-btn")].filter((btn) => !btn.hidden).length;
        return { hasRight: !!right, hasBelow: !!below, rightHidden: right?.hidden, belowHidden: below?.hidden, visibleCount };
      });
      assert.equal(phoneSplits.hasRight && phoneSplits.hasBelow, true, `phone switcher must still mount hidden split buttons to make assertion causal (${JSON.stringify(phoneSplits)})`);
      assert.equal(phoneSplits.rightHidden, true, "phone posture must hide Split right button");
      assert.equal(phoneSplits.belowHidden, true, "phone posture must hide Split below button");
      assert.equal(phoneSplits.visibleCount, 0, "phone posture on /terminal must show zero Split Right/Below promotion buttons");
      assert.deepEqual(phoneErrors, [], `Phone promotion gating errors: ${JSON.stringify(phoneErrors)}`);
      await phoneContext.close();
    }

    // --- 15. Desktop chrome tightening, LHS floating Edit (zero refit), per-pane
    // maximize + pill double-click + 1-pane/coarse gating, and non-blocking Cool
    // Pool workspace switching with real persea-resume. delta catch-up & scroll
    // anchor preservation ---
    {
      await control({
        reset: true,
        sessions: ["ws01", "ws02", "ws03", "ws04", "ws05"],
        preferences: { theme: "tokyo-night", revision: 1, stored: true, available: true },
        workspace: {
          name: "AlphaPool",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws01"), leaf("ws02")] },
        },
      });
      await control({
        workspace: {
          name: "BetaPool",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws03"), leaf("ws04")] },
        },
      });
      await control({
        workspace: {
          name: "SoloPool",
          tree: leaf("ws01"),
        },
      });
      await control({
        workspace: {
          name: "MixedPool",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws01"), leaf("ws05")] },
        },
      });
      for (const name of ["ws01", "ws02", "ws03", "ws04", "ws05"]) {
        await control({ session: name, resumeSupported: true });
      }
      // Seed 120 lines on ws01 so it has substantial scrollback history.
      const seedLines = Array.from({ length: 120 }, (_, i) => `ALPHA_HIST_LINE_${String(i + 1).padStart(3, "0")}`).join("\r\n");
      await control({ session: "ws01", writeLive: seedLines });

      const context = await browser.newContext(contextOptions({ viewport: { width: 1280, height: 800 } }));
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });

      // 15a. Standalone desktop toolbar height check (<= 42px)
      await page.goto(`${fixture.origin}/`);
      await page.locator('#dashboard-sessions .session-card', { hasText: "ws01" }).locator("a.action-unified-open").click();
      await page.waitForFunction(() => window.location.pathname === "/terminal"
        && (document.querySelector(".xterm-rows")?.textContent ?? "").includes("fixture-live ws01"));
      const standaloneBarH = await page.evaluate(() => document.querySelector(".persea-unified-toolbar")?.getBoundingClientRect().height ?? 999);
      assert.ok(standaloneBarH <= 42.5, `desktop standalone toolbar must be <= 42px (got ${standaloneBarH}px)`);

      // 15b. Open AlphaPool: check tightened header heights, LHS Edit placement, and non-refitting floating Edit overlay!
      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=AlphaPool`);
      await page.locator(".ws-landing__open").click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2
        && (document.querySelector('.ws-cell[data-ws-session="ws01"]')?.textContent ?? "").includes("fixture-live ws01"));

      const chromeMetrics = await page.evaluate(() => {
        const header = document.querySelector(".ws-workspace-header");
        const cellHeader = document.querySelector('.ws-cell[data-ws-state="live"] .ws-cell__header');
        const nav = document.querySelector(".ws-workspace-nav");
        const trigger = document.querySelector(".ws-workspace-switcher__trigger");
        const edit = document.querySelector(".ws-workspace-edit");
        const picker = document.querySelector(".ws-pane-picker");
        return {
          headerH: header?.getBoundingClientRect().height ?? 999,
          cellHeaderH: cellHeader?.getBoundingClientRect().height ?? 999,
          editInNav: Boolean(nav && edit && nav.contains(edit)),
          triggerRight: trigger?.getBoundingClientRect().right ?? 0,
          editLeft: edit?.getBoundingClientRect().left ?? 0,
          pickerHiddenUnzoomed: picker?.hidden ?? false,
        };
      });
      assert.ok(chromeMetrics.headerH <= 38.5, `desktop workspace header must be <= 38px (got ${chromeMetrics.headerH}px)`);
      assert.ok(chromeMetrics.cellHeaderH <= 34.5, `desktop pane header must be <= 34px (got ${chromeMetrics.cellHeaderH}px)`);
      assert.equal(chromeMetrics.editInNav, true, "Edit button must live inside LHS .ws-workspace-nav cluster");
      assert.ok(chromeMetrics.editLeft >= chromeMetrics.triggerRight - 1, `Edit button must sit beside switcher trigger on LHS (${JSON.stringify(chromeMetrics)})`);
      assert.equal(chromeMetrics.pickerHiddenUnzoomed, true, "unzoomed desktop must hide redundant top-bar pane picker");

      // Measure terminal viewport & font before opening floating Edit overlay.
      const beforeEditGeo = await page.evaluate(() => ({
        hostH: document.querySelector(".ws-layout-host")?.getBoundingClientRect().height ?? 0,
        ws01VpH: document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-scroll')?.clientHeight ?? 0,
        ws01Font: getComputedStyle(document.querySelector('.ws-cell[data-ws-session="ws01"] .xterm')).fontSize,
      }));
      await page.locator(".ws-workspace-edit").click();
      await page.locator(".ws-editor:not([hidden])").waitFor();
      await page.waitForTimeout(80);
      const duringEditGeo = await page.evaluate(() => ({
        editorPos: getComputedStyle(document.querySelector(".ws-editor")).position,
        hostH: document.querySelector(".ws-layout-host")?.getBoundingClientRect().height ?? 0,
        ws01VpH: document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-scroll')?.clientHeight ?? 0,
        ws01Font: getComputedStyle(document.querySelector('.ws-cell[data-ws-session="ws01"] .xterm')).fontSize,
        zoomHiddenInEdit: getComputedStyle(document.querySelector('.ws-cell[data-ws-session="ws01"] .ws-cell__zoom')).display === "none",
      }));
      assert.equal(duringEditGeo.editorPos, "fixed", "desktop Edit overlay must float above the panes, out of the page flow");
      assert.equal(duringEditGeo.hostH, beforeEditGeo.hostH, "floating Edit overlay must not shrink .ws-layout-host");
      assert.equal(duringEditGeo.ws01VpH, beforeEditGeo.ws01VpH, "floating Edit overlay must not change terminal scroll viewport height");
      assert.equal(duringEditGeo.ws01Font, beforeEditGeo.ws01Font, "floating Edit overlay must not trigger terminal font refit");
      assert.equal(duringEditGeo.zoomHiddenInEdit, true, "per-pane maximize icon must hide while Edit overlay is open");
      // Clicking outside Edit (on ws02 pane) must NOT close the non-modal Edit overlay, so live dividers stay usable!
      await page.locator('.ws-cell[data-ws-session="ws02"] .persea-unified-stage').click();
      assert.equal(await page.locator(".ws-editor").isHidden(), false, "clicking outside floating Edit must keep it open for live divider interaction");
      const writesBeforeFloatingDone = (await snap()).counters.workspaceWrites;
      await page.locator(".ws-editor__done").click();
      await page.waitForFunction(() => document.querySelector(".ws-editor")?.hidden === true);
      assert.equal((await snap()).counters.workspaceWrites, writesBeforeFloatingDone, "closing untouched Edit via Done must send zero PUT");

      // 15c. Per-pane maximize from UNFOCUSED pane (1 click focuses + maximizes,
      // reveals inline pane pills, collapses inactive workspace tabs), pane switch
      // via zoomed pill, and double-click zoomed pill to restore grid!
      await page.locator('.ws-cell[data-ws-session="ws02"] .xterm-screen').click();
      assert.equal(await page.evaluate(() => document.querySelector('.ws-cell[data-ws-designated="true"]')?.dataset.wsSession), "ws02");
      await page.locator('.ws-cell[data-ws-session="ws01"] .ws-cell__zoom').click();
      const unfocusedZoom = await page.evaluate(() => {
        const picker = document.querySelector(".ws-pane-picker");
        const pill = document.querySelector('.ws-pane-pill[data-ws-session="ws01"]');
        return {
          designated: document.querySelector('.ws-cell[data-ws-designated="true"]')?.dataset.wsSession,
          rootZoomed: document.querySelector(".ws-root")?.dataset.wsZoomed,
          ws02Display: getComputedStyle(document.querySelector('.ws-cell[data-ws-session="ws02"]')).display,
          topRestoreVisible: document.querySelector(".ws-workspace-zoom")?.hidden === false,
          pickerMode: picker?.dataset.wsPickerMode ?? "",
          pickerHidden: picker?.hidden ?? true,
          pillRadius: pill ? parseFloat(getComputedStyle(pill).borderTopLeftRadius) : 0,
          inactiveTabDisplays: [...document.querySelectorAll('.ws-workspace-tab:not([data-ws-current="true"])')].map((t) => getComputedStyle(t).display),
        };
      });
      assert.equal(unfocusedZoom.designated, "ws01", "clicking unfocused pane maximize must designate ws01");
      assert.equal(unfocusedZoom.rootZoomed, "true", "clicking unfocused pane maximize must zoom ws01");
      assert.equal(unfocusedZoom.ws02Display, "none", "sibling ws02 must be hidden when ws01 is maximized");
      assert.equal(unfocusedZoom.topRestoreVisible, true, "contextual top-bar Restore grid must appear while zoomed");
      assert.equal(unfocusedZoom.pickerMode, "inline", "zoomed mode must show pane capsules inline in top bar");
      assert.equal(unfocusedZoom.pickerHidden, false, "zoomed mode must unhide pane picker");
      assert.ok(unfocusedZoom.pillRadius >= 100, `pane pills must retain capsule border-radius (999px) over header button reset (got ${unfocusedZoom.pillRadius}px)`);
      assert.ok(unfocusedZoom.inactiveTabDisplays.length > 0 && unfocusedZoom.inactiveTabDisplays.every((d) => d === "none"),
        `zoomed mode must collapse inactive workspace tabs (${JSON.stringify(unfocusedZoom.inactiveTabDisplays)})`);
      await page.locator('.ws-pane-pill[data-ws-session="ws02"]').click();
      assert.equal(await page.evaluate(() => document.querySelector('.ws-cell[data-ws-designated="true"]')?.dataset.wsSession), "ws02",
        "clicking zoomed pane pill must switch the maximized pane to ws02");
      await page.locator('.ws-pane-pill[data-ws-session="ws02"]').dblclick();
      assert.equal(await page.evaluate(() => document.querySelector(".ws-root")?.dataset.wsZoomed ?? ""), "", "double-clicking zoomed pane pill must restore grid");
      assert.equal(await page.evaluate(() => document.querySelector(".ws-pane-picker")?.hidden), true, "restoring grid on desktop must hide pane picker again");

      // 15d. Scroll ws01 UP into history, stamp its .xterm DOM, swap panes (unsaved layout),
      // switch AlphaPool -> BetaPool -> AlphaPool via Cool Pool with real persea-resume. delta catch-up!
      await page.locator('.ws-cell[data-ws-session="ws01"] .xterm-screen').click();
      const scrollBeforePark = await page.evaluate(() => {
        const scroller = document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-scroll');
        const xterm = document.querySelector('.ws-cell[data-ws-session="ws01"] .xterm');
        if (!scroller || !xterm) return null;
        xterm.dataset.wsCoolStamp = "alpha-ws01-cool";
        const maxTop = scroller.scrollHeight - scroller.clientHeight;
        const targetTop = Math.floor(maxTop * 0.45);
        scroller.scrollTop = targetTop;
        scroller.dispatchEvent(new Event("scroll"));
        return { scrollTop: scroller.scrollTop, maxTop, targetTop };
      });
      assert.ok(scrollBeforePark && scrollBeforePark.maxTop > 200 && scrollBeforePark.scrollTop > 50,
        `ws01 must have scrollable history positioned mid-scrollback (${JSON.stringify(scrollBeforePark)})`);
      await page.waitForTimeout(80);

      // Swap panes in AlphaPool via Alt+Shift+F6 -> S so AlphaPool has an unsaved layout [ws02, ws01].
      await page.keyboard.press("Alt+Shift+F6");
      await page.keyboard.press("s");
      await page.waitForFunction(() => [...document.querySelectorAll(".ws-pane-pill")].map((p) => p.dataset.wsSession).join(",") === "ws02,ws01");

      // Switch AlphaPool -> BetaPool: healthy live AlphaPool panes park Warm
      // (detached DOM, live sockets stay open for 0 ms instant switch & typing!).
      const beforeWarmPeekSnap = await snap();
      const alphaWs01IdBeforeWarm = beforeWarmPeekSnap.attachments.find((a) => a.session === "ws01" && a.live)?.id;
      const alphaWs02IdBeforeWarm = beforeWarmPeekSnap.attachments.find((a) => a.session === "ws02" && a.live)?.id;
      assert.ok(alphaWs01IdBeforeWarm && alphaWs02IdBeforeWarm, "AlphaPool ws01/ws02 must be live before warm peek");

      await page.locator(".ws-workspace-switcher__trigger").click();
      await page.locator('.ws-workspace-switcher__item[data-ws-workspace="BetaPool"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "BetaPool"
        && document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);

      const onBetaWarmSnap = await snap();
      assert.equal(onBetaWarmSnap.attachments.find((a) => a.id === alphaWs01IdBeforeWarm)?.live, true, "departed ws01 must stay live in Warm Pool");
      assert.equal(onBetaWarmSnap.attachments.find((a) => a.id === alphaWs02IdBeforeWarm)?.live, true, "departed ws02 must stay live in Warm Pool");
      assert.equal(onBetaWarmSnap.attachments.filter((a) => a.live).length, 4, "active (2) + warm (2) live sockets must equal 4");

      // Stream live output into Warm-parked ws01 while viewing BetaPool.
      await control({ session: "ws01", writeLive: "\r\nWARM_POOL_LIVE_LINE_777\r\n" });

      // Workspace Switcher must advertise AlphaPool as Live (green warm pill) with release control.
      await page.locator(".ws-workspace-switcher__trigger").click();
      await page.locator(".ws-workspace-switcher__menu:not([hidden])").waitFor();
      const warmBadgeCheck = await page.evaluate(() => ({
        pooledAttr: document.querySelector('.ws-workspace-switcher__item[data-ws-workspace="AlphaPool"]')?.dataset.wsPooled ?? "",
        badgeText: document.querySelector('.ws-workspace-switcher__item[data-ws-workspace="AlphaPool"] .ws-workspace-switcher__warm-tag')?.textContent ?? "",
        badgeTier: document.querySelector('.ws-workspace-switcher__item[data-ws-workspace="AlphaPool"] .ws-workspace-switcher__warm-tag')?.dataset.wsPool ?? "",
        hasReleaseBtn: Boolean(document.querySelector('button.ws-workspace-switcher__sleep[aria-label="Release live panes for AlphaPool"]')),
      }));
      assert.equal(warmBadgeCheck.pooledAttr, "warm");
      assert.equal(warmBadgeCheck.badgeText, "Live");
      assert.equal(warmBadgeCheck.badgeTier, "warm");
      assert.equal(warmBadgeCheck.hasReleaseBtn, true);

      // Hold inventory for 2500ms and flip BetaPool -> AlphaPool: Warm Pool return
      // paints at 0 ms with ZERO new WebSockets, ZERO HTTP, ZERO reconnect pill,
      // preserved scroll anchor + unsaved layout + .xterm DOM, and IMMEDIATE t=0 typing!
      const beforeWarmReturnSnap = await snap();
      const ws01InputsBeforeWarmType = beforeWarmReturnSnap.attachments.filter((a) => a.session === "ws01").flatMap((a) => a.inputs).join("");
      await control({ holdInventoryMs: 2500 });
      await page.locator('.ws-workspace-switcher__item[data-ws-workspace="AlphaPool"]').click();
      // Capture synchronous 0 ms return state BEFORE typing (typing intentionally
      // scrolls xterm to the bottom on user input).
      const warmReturnState = await page.evaluate(() => {
        const scroller = document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-scroll');
        return {
          title: document.querySelector(".ws-workspace-title")?.textContent ?? "",
          stamp: document.querySelector('.ws-cell[data-ws-session="ws01"] .xterm')?.dataset.wsCoolStamp ?? "",
          pills: [...document.querySelectorAll(".ws-pane-pill")].map((p) => p.dataset.wsSession).join(","),
          loadingHidden: document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-loading')?.hidden ?? false,
          cellState: document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState ?? "",
          connText: [...document.querySelectorAll(".persea-unified-connection")].map((el) => el.textContent ?? "").join("|"),
          scrollTop: scroller?.scrollTop ?? -1,
        };
      });
      // Type IMMEDIATELY without waiting for any reconnect or held inventory!
      await page.keyboard.type("warm-ok");
      await page.waitForTimeout(120);
      const warmPausedVisible = await page.evaluate(() => {
        const paused = document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-paused');
        return Boolean(paused && !paused.hidden && getComputedStyle(paused).display !== "none");
      });
      const afterWarmReturnSnap = await snap();
      assert.equal(warmReturnState.title, "AlphaPool");
      assert.equal(warmReturnState.stamp, "alpha-ws01-cool", "Warm Pool return must reuse ws01's exact .xterm DOM");
      assert.equal(warmReturnState.pills, "ws02,ws01", "Warm Pool return must preserve unsaved working layout order");
      assert.equal(warmReturnState.loadingHidden, true, "Warm Pool return must never flash Attaching");
      assert.equal(warmReturnState.cellState, "live", "Warm Pool return must be immediately live at t=0");
      assert.equal(warmReturnState.connText, "|", `Warm Pool return must never show Reconnecting pill (got ${JSON.stringify(warmReturnState.connText)})`);
      assert.equal(warmPausedVisible, false, "Warm Pool return must never trigger Typing paused on immediate keystrokes");
      assert.ok(Math.abs(warmReturnState.scrollTop - scrollBeforePark.scrollTop) <= 60,
        `Warm Pool return must preserve mid-scrollback anchor near ${scrollBeforePark.scrollTop} (got ${warmReturnState.scrollTop})`);
      assert.equal(afterWarmReturnSnap.attachments.length, beforeWarmReturnSnap.attachments.length,
        "Warm Pool return must open ZERO new WebSockets");
      assert.equal(afterWarmReturnSnap.counters.handleRequests, beforeWarmReturnSnap.counters.handleRequests,
        "Warm Pool return must make ZERO /api/attachment-handles requests");
      const ws01InputsAfterWarmType = afterWarmReturnSnap.attachments.find((a) => a.id === alphaWs01IdBeforeWarm)?.inputs.join("") ?? "";
      assert.ok(ws01InputsAfterWarmType.length > ws01InputsBeforeWarmType.length && ws01InputsAfterWarmType.includes("warm-ok"),
        `immediate t=0 typing after Warm Pool return must land directly on the original live socket (got ${JSON.stringify(ws01InputsAfterWarmType)})`);

      // Scroll to bottom and verify live output streamed while Warm-parked is ALREADY painted!
      await page.evaluate(() => {
        const scroller = document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-scroll');
        if (scroller) scroller.scrollTop = scroller.scrollHeight;
      });
      await page.waitForFunction(() => (document.querySelector('.ws-cell[data-ws-session="ws01"]')?.textContent ?? "").includes("WARM_POOL_LIVE_LINE_777"));

      // Re-scroll ws01 mid-history before testing automatic Warm -> Cool demotion!
      await page.evaluate((targetTop) => {
        const scroller = document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-scroll');
        if (scroller) {
          scroller.scrollTop = targetTop;
          scroller.dispatchEvent(new Event("scroll"));
        }
      }, scrollBeforePark.targetTop);
      await page.waitForTimeout(80);
      await control({ holdInventoryMs: 0 });

      // Helper to switch to BetaPool and demote Warm-parked AlphaPool panes into
      // Cool Pool (via transient browser_liveness while parked), confirming zero
      // hidden background reconnect storm while on BetaPool.
      const coolAlphaWhileOnBeta = async () => {
        await page.locator('.ws-workspace-tab[data-ws-workspace="BetaPool"]').click();
        await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "BetaPool"
          && document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
        await control({ session: "ws01", closeLive: "browser_liveness" });
        await control({ session: "ws02", closeLive: "browser_liveness" });
        await waitFixture("AlphaPool warm->cool demotion", (data) =>
          data.attachments.filter((a) => (a.session === "ws01" || a.session === "ws02") && a.live).length === 0, 5000);
        await page.waitForTimeout(120);
      };

      // 15d-i. Automatic Warm -> Cool demotion on transient disconnect while parked:
      // must stop hidden retry loops, flip switcher badge Live -> Ready, preserve
      // DOM/scroll/layout on return with zero stale Reconnecting flash, and catch
      // up via persea-resume. delta streaming!
      await coolAlphaWhileOnBeta();
      const onBetaSnap = await snap();
      assert.equal(onBetaSnap.attachments.filter((a) => a.session === "ws01" && a.live).length, 0, "cooled ws01 must not reconnect while hidden");
      assert.equal(onBetaSnap.attachments.filter((a) => a.session === "ws02" && a.live).length, 0, "cooled ws02 must not reconnect while hidden");
      assert.equal(onBetaSnap.attachments.filter((a) => a.live).length, 2, "only active BetaPool sockets should remain live after AlphaPool cools");

      // Write delta output to ws01 while AlphaPool is cooled on BetaPool.
      await control({ session: "ws01", writeLive: "COOL_POOL_DELTA_LINE_999" });

      // Workspace Switcher must advertise cooled AlphaPool as Ready with release (×) control.
      await page.locator(".ws-workspace-switcher__trigger").click();
      await page.locator(".ws-workspace-switcher__menu:not([hidden])").waitFor();
      const poolBadgeCheck = await page.evaluate(() => ({
        pooledAttr: document.querySelector('.ws-workspace-switcher__item[data-ws-workspace="AlphaPool"]')?.dataset.wsPooled ?? "",
        badgeText: document.querySelector('.ws-workspace-switcher__item[data-ws-workspace="AlphaPool"] .ws-workspace-switcher__warm-tag')?.textContent ?? "",
        hasReleaseBtn: Boolean(document.querySelector('button.ws-workspace-switcher__sleep[aria-label="Release cached panes for AlphaPool"]')),
      }));
      assert.equal(poolBadgeCheck.pooledAttr, "cool");
      assert.equal(poolBadgeCheck.badgeText, "Ready");
      assert.equal(poolBadgeCheck.hasReleaseBtn, true);

      // Hold inventory for 2500ms and flip BetaPool -> AlphaPool: must paint SYNCHRONOUSLY
      // BEFORE held inventory returns, with zero "Attaching" loading overlay, zero stale
      // "Reconnecting…" pill flash, preserving xterm DOM, unsaved layout, and scroll anchor,
      // then resume via persea-resume.!
      await control({ holdInventoryMs: 2500 });
      await page.locator('.ws-workspace-switcher__item[data-ws-workspace="AlphaPool"]').click();
      const instantState = await page.evaluate(() => ({
        title: document.querySelector(".ws-workspace-title")?.textContent ?? "",
        stamp: document.querySelector('.ws-cell[data-ws-session="ws01"] .xterm')?.dataset.wsCoolStamp ?? "",
        pills: [...document.querySelectorAll(".ws-pane-pill")].map((p) => p.dataset.wsSession).join(","),
        loadingHidden: document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-loading')?.hidden ?? false,
        connText: [...document.querySelectorAll(".persea-unified-connection")].map((el) => el.textContent ?? "").join("|"),
      }));
      const midHoldSnap = await snap();
      assert.equal(instantState.title, "AlphaPool");
      assert.equal(instantState.stamp, "alpha-ws01-cool", "Cool Pool return must reuse ws01's exact .xterm DOM");
      assert.equal(instantState.pills, "ws02,ws01", "Cool Pool return must preserve unsaved working layout order");
      assert.equal(instantState.loadingHidden, true, "Cool Pool return must not flash the Attaching loading panel");
      assert.equal(instantState.connText, "|", `Cool Pool return after warm->cool demotion must not flash stale Reconnecting pill (got ${JSON.stringify(instantState.connText)})`);
      assert.equal(midHoldSnap.attachments.some((a) => a.session === "ws01" && a.live), false,
        "Cool Pool must paint destination buffer synchronously while held inventory is still pending");

      // Wait for persea-resume. delta reconnect to settle & verify real resumed=true + scroll position + delta line!
      await waitFixture("ws01 persea-resume live", (data) =>
        data.attachments.some((a) => a.session === "ws01" && a.live && a.committed && a.mode === "CONTROL" && a.resumed === true), 8000);
      await page.waitForTimeout(150);

      const afterResume = await page.evaluate(() => {
        const scroller = document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-scroll');
        const maxTop = scroller ? scroller.scrollHeight - scroller.clientHeight : 0;
        return {
          scrollTop: scroller?.scrollTop ?? -1,
          maxTop,
          stillAtTopZero: (scroller?.scrollTop ?? -1) <= 5,
          snappedToBottom: maxTop > 0 && Math.abs((scroller?.scrollTop ?? 0) - maxTop) <= 10,
        };
      });
      assert.equal(afterResume.stillAtTopZero, false, `Cool Pool resume must not reset scrollTop to 0 (${JSON.stringify(afterResume)})`);
      assert.equal(afterResume.snappedToBottom, false, `Cool Pool resume must preserve mid-history scroll anchor instead of snapping to bottom (${JSON.stringify(afterResume)})`);
      assert.ok(Math.abs(afterResume.scrollTop - scrollBeforePark.scrollTop) <= 60,
        `Cool Pool resume scrollTop must stay anchored near ${scrollBeforePark.scrollTop} (got ${afterResume.scrollTop})`);

      // Scroll to bottom and verify delta output written while away arrived seamlessly!
      await page.evaluate(() => {
        const scroller = document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-scroll');
        if (scroller) scroller.scrollTop = scroller.scrollHeight;
      });
      await page.waitForFunction(() => (document.querySelector('.ws-cell[data-ws-session="ws01"]')?.textContent ?? "").includes("COOL_POOL_DELTA_LINE_999"));

      // Typing goes directly to the active pane on AlphaPool without extra clicks.
      const ws01InputsBefore = (await snap()).attachments.filter((a) => a.session === "ws01").flatMap((a) => a.inputs).join("").length;
      await page.locator('.ws-cell[data-ws-session="ws01"] .xterm-helper-textarea').focus();
      await page.keyboard.type("cool-ok");
      await page.waitForTimeout(100);
      const afterTypeSnap = await snap();
      const ws01InputsAfter = afterTypeSnap.attachments.filter((a) => a.session === "ws01").flatMap((a) => a.inputs).join("");
      assert.ok(ws01InputsAfter.length > ws01InputsBefore && ws01InputsAfter.includes("cool-ok"), "resumed Cool Pool pane must accept keyboard input cleanly");
      assert.ok(afterTypeSnap.attachments.every((a) => a.resizes === 0) && afterTypeSnap.counters.refits === 0, "Warm/Cool Pool switching must emit zero resize/refit");

      // 15d-ia. Foreign takeover (control_displaced) while Warm-parked must NEVER
      // fight/auto-reconnect while hidden, and returning immediately shows honest
      // displaced state until operator explicitly clicks Take control!
      await control({ holdInventoryMs: 0 });
      await page.locator('.ws-workspace-tab[data-ws-workspace="BetaPool"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "BetaPool"
        && document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      const displacedBeforeWarmDisplace = (await snap()).sessions.find((s) => s.name === "ws01").displacedForeign;
      await control({ session: "ws01", foreignHolder: true, closeLive: "control_displaced" });
      await page.waitForTimeout(150);
      assert.equal((await snap()).attachments.filter((a) => a.session === "ws01" && a.live).length, 0,
        "control_displaced Warm-parked ws01 must stay detached without fighting");
      await page.locator('.ws-workspace-tab[data-ws-workspace="AlphaPool"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "AlphaPool"
        && document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "displaced", null, { timeout: 5000 });
      assert.equal((await snap()).sessions.find((s) => s.name === "ws01").displacedForeign, displacedBeforeWarmDisplace,
        "returning to a control_displaced Warm-parked pane must never auto-displace the other holder");
      await page.locator('.ws-cell[data-ws-session="ws01"] .ws-cell__action[data-ws-affordance="take_control"]').click();
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "live", null, { timeout: 8000 });
      await control({ session: "ws01", foreignHolder: false });
      errors.length = 0;

      // 15d-ii. Zero-reflow floating connection pill + non-blanking retained pane reconnect!
      // Inject a transient browser_liveness close with PREPARE held 350 ms so we
      // observe BOTH backoff ("reconnecting") AND retry socket admission ("connecting")
      // before COMMIT, verifying the opaque card NEVER flashes and stage moves 0 px.
      const stageBeforeDrop = await page.evaluate(() => {
        const cell = document.querySelector('.ws-cell[data-ws-session="ws01"]');
        const stage = cell?.querySelector(".persea-unified-stage");
        const r = stage?.getBoundingClientRect();
        return r ? { top: r.top, height: r.height, width: r.width } : null;
      });
      assert.ok(stageBeforeDrop && stageBeforeDrop.height > 100, `ws01 stage geometry missing: ${JSON.stringify(stageBeforeDrop)}`);
      await control({ session: "ws01", holdPrepareMs: 350 });
      await control({ session: "ws01", closeLive: "browser_liveness" });
      const midDrop = await page.waitForFunction(() => {
        const cell = document.querySelector('.ws-cell[data-ws-session="ws01"]');
        if (!cell || cell.dataset.wsState === "live") return null;
        const slot = cell.querySelector(".ws-cell__state");
        const conn = cell.querySelector(".persea-unified-connection");
        const toolbar = cell.querySelector(".persea-unified-toolbar");
        const stage = cell.querySelector(".persea-unified-stage")?.getBoundingClientRect();
        return {
          state: cell.dataset.wsState,
          surface: cell.dataset.wsSurface,
          retained: cell.dataset.wsRetained,
          slotHidden: slot ? slot.hidden : null,
          toolbarVis: toolbar ? getComputedStyle(toolbar).visibility : "",
          connText: conn?.textContent ?? "",
          connPos: conn ? getComputedStyle(conn.closest(".persea-unified-notices")).position : "",
          stage: stage ? { top: stage.top, height: stage.height, width: stage.width } : null,
        };
      }, { timeout: 5000 }).then((h) => h.jsonValue());
      assert.ok(midDrop.state === "reconnecting" || midDrop.state === "connecting",
        `expected reconnecting/connecting state after browser_liveness (${JSON.stringify(midDrop)})`);
      assert.equal(midDrop.surface, "live", "retained pane must keep live surface visible without blanking overlay during transient reconnect");
      assert.equal(midDrop.retained, "true", "committed pane must retain surface across transient reconnect");
      assert.equal(midDrop.slotHidden, true, "ws-cell__state curtain must stay hidden during transient reconnect of a retained pane");
      assert.equal(midDrop.toolbarVis, "visible", "toolbar must remain visible during transient reconnect of a retained pane");
      assert.equal(midDrop.connPos, "absolute", "the notice column must be out-of-flow (position: absolute)");
      assert.ok(
        midDrop.stage
          && Math.abs(midDrop.stage.top - stageBeforeDrop.top) <= 0.5
          && Math.abs(midDrop.stage.height - stageBeforeDrop.height) <= 0.5
          && Math.abs(midDrop.stage.width - stageBeforeDrop.width) <= 0.5,
        `reconnecting pill must never shift stage geometry (before=${JSON.stringify(stageBeforeDrop)} during=${JSON.stringify(midDrop.stage)})`,
      );
      // Wait for retry socket admission ("connecting" while PREPARE is held) and
      // confirm the opaque card STILL stays hidden and the toolbar STILL stays visible.
      const duringConnecting = await page.waitForFunction(() => {
        const cell = document.querySelector('.ws-cell[data-ws-session="ws01"]');
        if (!cell || cell.dataset.wsState !== "connecting") return null;
        const slot = cell.querySelector(".ws-cell__state");
        const toolbar = cell.querySelector(".persea-unified-toolbar");
        const stage = cell.querySelector(".persea-unified-stage")?.getBoundingClientRect();
        return {
          surface: cell.dataset.wsSurface,
          slotHidden: slot ? slot.hidden : null,
          toolbarVis: toolbar ? getComputedStyle(toolbar).visibility : "",
          stage: stage ? { top: stage.top, height: stage.height, width: stage.width } : null,
        };
      }, { timeout: 5000 }).then((h) => h.jsonValue());
      assert.equal(duringConnecting.surface, "live", "retry socket open (connecting) must NOT blank a retained committed pane");
      assert.equal(duringConnecting.slotHidden, true, "ws-cell__state curtain must stay hidden while retry socket awaits PREPARE/COMMIT");
      assert.equal(duringConnecting.toolbarVis, "visible", "toolbar must stay visible while retry socket awaits PREPARE/COMMIT");
      assert.ok(
        duringConnecting.stage
          && Math.abs(duringConnecting.stage.top - stageBeforeDrop.top) <= 0.5
          && Math.abs(duringConnecting.stage.height - stageBeforeDrop.height) <= 0.5,
        `stage shifted during retry admission: ${JSON.stringify(duringConnecting.stage)}`,
      );
      await control({ session: "ws01", holdPrepareMs: 0 });
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "live", { timeout: 8000 });

      const refreshPresentationAndWait = async () => {
        const responsePromise = page.waitForResponse(
          (res) => new URL(res.url()).pathname === "/api/inventory" && res.status() === 200,
          { timeout: 5000 },
        );
        await page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); });
        const res = await responsePromise;
        await res.finished();
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      };

      // 15d-iii. 0-HTTP-RTT cached-handle Cool Pool resume: flip to BetaPool, cool
      // AlphaPool, refresh presentation inventory (simulating the 30s background
      // refresh on visibilitychange), then click the AlphaPool workspace tab directly
      // -> must open resumed WebSockets through server-confirmed COMMIT + MODE(CONTROL)
      // with ZERO handle, inventory, or CSRF round trips and ZERO "Reconnecting" strip flash!
      await coolAlphaWhileOnBeta();
      await control({ holdInventoryMs: 0 });
      await refreshPresentationAndWait();
      const beforeCachedResume = await snap();
      await page.locator('.ws-workspace-tab[data-ws-workspace="AlphaPool"]').click();
      await waitFixture("cached-handle AlphaPool resume COMMIT+CONTROL", (data) =>
        data.attachments.length >= beforeCachedResume.attachments.length + 2
        && data.attachments.some((a) => a.session === "ws01" && a.live && a.committed && a.mode === "CONTROL" && a.resumed === true)
        && data.attachments.some((a) => a.session === "ws02" && a.live && a.committed && a.mode === "CONTROL" && a.resumed === true), 8000);
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"]').length === 2, { timeout: 5000 });
      const afterCachedResume = await snap();
      const connAfterCachedResume = await page.evaluate(() =>
        [...document.querySelectorAll(".persea-unified-connection")].map((el) => el.textContent ?? "").join("|"));
      assert.equal(
        afterCachedResume.counters.handleRequests,
        beforeCachedResume.counters.handleRequests,
        `cached-handle Cool Pool resume must make 0 /api/attachment-handles round trips (before=${beforeCachedResume.counters.handleRequests}, after=${afterCachedResume.counters.handleRequests})`,
      );
      assert.equal(
        afterCachedResume.counters.inventory,
        beforeCachedResume.counters.inventory,
        `cached-handle Cool Pool resume must make 0 /api/inventory round trips (before=${beforeCachedResume.counters.inventory}, after=${afterCachedResume.counters.inventory})`,
      );
      assert.equal(
        afterCachedResume.counters.csrf,
        beforeCachedResume.counters.csrf,
        `cached-handle Cool Pool resume must make 0 /api/csrf round trips when cookie is fresh (before=${beforeCachedResume.counters.csrf}, after=${afterCachedResume.counters.csrf})`,
      );
      assert.equal(connAfterCachedResume, "|", `cached-handle Cool Pool resume must not flash Reconnecting strip (got ${JSON.stringify(connAfterCachedResume)})`);

      // 15d-iv. Quiet restore partial-command guard (NATURAL FOCUS — no manual
      // xterm.focus() intervention!) + single-owner recovery notices + honest
      // pending phase & picker:
      // Flip to BetaPool, cool AlphaPool, delay ws01 PREPARE by 600 ms, flip back to AlphaPool.
      // Verify ws01 cell honestly reports state=connecting (while surface=live keeps
      // retained output visible), zero legacy `.ws-cell__recovery-pill` exists,
      // natural focus already lands on ws01's `.xterm-helper-textarea`, typing "ab"
      // pauses typing, typing "cd" after Control is still blocked, and clicking
      // "Resume typing" lets "abcd" go through cleanly.
      await coolAlphaWhileOnBeta();
      await control({ session: "ws01", holdPrepareMs: 600 });
      const ws01InputsBeforeGuard = (await snap()).attachments.filter((a) => a.session === "ws01").flatMap((a) => a.inputs).join("");
      await page.locator('.ws-workspace-tab[data-ws-workspace="AlphaPool"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "AlphaPool");
      const quietRestoreHonesty = await page.evaluate(() => ({
        tagDot: document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-tag__dot')?.dataset.state ?? "",
        cellState: document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState ?? "",
        cellSurface: document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsSurface ?? "",
        legacyRecoveryPills: document.querySelectorAll(".ws-cell__recovery-pill").length,
        activeIsWs01Xterm: document.activeElement === document.querySelector('.ws-cell[data-ws-session="ws01"] .xterm-helper-textarea'),
      }));
      assert.equal(quietRestoreHonesty.tagDot, "pending", `quiet restore must report session tag dot state=pending before MODE(CONTROL) (${JSON.stringify(quietRestoreHonesty)})`);
      assert.equal(quietRestoreHonesty.cellState, "connecting", `quiet restore must keep cell state=connecting (not fake live) before COMMIT (${JSON.stringify(quietRestoreHonesty)})`);
      assert.equal(quietRestoreHonesty.cellSurface, "live", `quiet restore must keep retained surface=live visible (${JSON.stringify(quietRestoreHonesty)})`);
      assert.equal(quietRestoreHonesty.legacyRecoveryPills, 0, `legacy duplicate .ws-cell__recovery-pill must not exist (${JSON.stringify(quietRestoreHonesty)})`);
      assert.equal(quietRestoreHonesty.activeIsWs01Xterm, true, `switching to retained-live Cool-restoring pane must focus xterm naturally without manual focus (${JSON.stringify(quietRestoreHonesty)})`);
      await page.keyboard.type("ab");
      await page.waitForFunction(() => {
        const paused = document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-paused');
        return Boolean(paused && !paused.hidden && getComputedStyle(paused).display !== "none");
      }, { timeout: 3000 });
      await control({ session: "ws01", holdPrepareMs: 0 });
      await page.waitForFunction(() =>
        document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-tag__dot')?.dataset.state === "live", { timeout: 8000 });
      await page.keyboard.type("cd");
      await page.waitForTimeout(120);
      const ws01InputsWhilePaused = (await snap()).attachments.filter((a) => a.session === "ws01").flatMap((a) => a.inputs).join("");
      assert.equal(ws01InputsWhilePaused, ws01InputsBeforeGuard,
        `neither pre-commit "ab" nor post-control "cd" may go over the wire while typing is paused (delta=${JSON.stringify(ws01InputsWhilePaused.slice(ws01InputsBeforeGuard.length))})`);
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-paused__resume').click();
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-paused')?.hidden === true, { timeout: 5000 });
      await page.keyboard.type("abcd");
      await page.waitForTimeout(120);
      const ws01InputsAfterResume = (await snap()).attachments.filter((a) => a.session === "ws01").flatMap((a) => a.inputs).join("");
      assert.equal(ws01InputsAfterResume.slice(ws01InputsBeforeGuard.length), "abcd",
        `retyped command after Resume typing did not arrive intact (got ${JSON.stringify(ws01InputsAfterResume.slice(ws01InputsBeforeGuard.length))})`);

      // 15d-iv-b. Staggered bfcache restore + immediate workspace switch race:
      // Focus ws02 in AlphaPool (ws01 + ws02) so pageshow resumes ws02 in wave 0
      // while ws01 remains suspended on wave 1's staggered timer; dispatch
      // pageshow + click SoloPool synchronously in one evaluate() so ws01 is
      // guaranteed still suspended when it enters activeMatches, and assert
      // it reaches live instead of staying stuck connecting.
      await page.locator('.ws-cell[data-ws-session="ws02"] .xterm-helper-textarea').focus();
      await page.waitForTimeout(40);
      await page.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      });
      await page.waitForTimeout(60);
      const ws01AttachBeforeBfcache = (await snap()).attachments.filter((a) => a.session === "ws01").length;
      const bfcachePreSwitch = await page.evaluate(() => {
        const origSetTimeout = window.setTimeout.bind(window);
        window.setTimeout = ((fn, delay, ...args) => {
          const ms = typeof delay === "number" && delay >= 50 && delay <= 250 ? delay + 2500 : delay;
          return origSetTimeout(fn, ms, ...args);
        });
        try {
          window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
        } finally {
          window.setTimeout = origSetTimeout;
        }
        return {
          ws01StateBeforeClick: document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState ?? "",
        };
      });
      assert.equal(bfcachePreSwitch.ws01StateBeforeClick, "connecting",
        `bfcache race precondition: ws01 must be in connecting/suspended state before tab switch (${JSON.stringify(bfcachePreSwitch)})`);
      assert.equal((await snap()).attachments.filter((a) => a.session === "ws01").length, ws01AttachBeforeBfcache,
        "bfcache race precondition: wave-1 must not have resumed ws01 before the trusted SoloPool click");
      await page.locator('.ws-workspace-tab[data-ws-workspace="SoloPool"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "SoloPool"
        && document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "live", null, { timeout: 8000 });
      await page.locator('.ws-workspace-tab[data-ws-workspace="AlphaPool"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "AlphaPool"
        && document.querySelectorAll('.ws-cell[data-ws-state="live"] .persea-unified-scroll .xterm-rows').length === 2, null, { timeout: 10000 });
      await page.locator('.ws-cell[data-ws-session="ws01"] .xterm-helper-textarea').focus();

      // 15d-v. Expired CSRF cookie during cached-handle Cool Pool switch via workspace
      // tab (without opening the switcher menu): must refresh /api/csrf and reach
      // server-confirmed COMMIT + MODE(CONTROL) on both panes with 0 handle POSTs.
      await coolAlphaWhileOnBeta();
      await refreshPresentationAndWait();
      const beforeCsrfResume = await snap();
      await context.clearCookies();
      await page.locator('.ws-workspace-tab[data-ws-workspace="AlphaPool"]').click();
      await waitFixture("expired-CSRF AlphaPool resume COMMIT+CONTROL", (data) =>
        data.attachments.length >= beforeCsrfResume.attachments.length + 2
        && data.attachments.some((a) => a.session === "ws01" && a.live && a.committed && a.mode === "CONTROL" && a.resumed === true)
        && data.attachments.some((a) => a.session === "ws02" && a.live && a.committed && a.mode === "CONTROL" && a.resumed === true), 8000);
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "AlphaPool"
        && document.title.startsWith("AlphaPool")
        && location.hash.includes("AlphaPool")
        && document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2, { timeout: 8000 });
      const afterCsrfResume = await snap();
      assert.ok(afterCsrfResume.counters.csrf > beforeCsrfResume.counters.csrf,
        `expired CSRF cookie switch must refresh /api/csrf (before=${beforeCsrfResume.counters.csrf}, after=${afterCsrfResume.counters.csrf})`);
      assert.equal(afterCsrfResume.counters.handleRequests, beforeCsrfResume.counters.handleRequests,
        `expired CSRF cached-handle resume must still reuse cached handles (before=${beforeCsrfResume.counters.handleRequests}, after=${afterCsrfResume.counters.handleRequests})`);

      // 15d-vi. Pre-PREPARE lease_held takeover on Cool Pool resume with expired
      // source binding + single workspace recovery owner (no duplicate Take control).
      assert.deepEqual(errors, [], `unexpected errors before 15d-vi: ${JSON.stringify(errors)}`);
      await coolAlphaWhileOnBeta();
      await control({ session: "ws01", expireBindings: true, foreignHolder: true });
      const claimsBefore = (await snap()).takeoverClaims.length;
      await page.locator('.ws-workspace-tab[data-ws-workspace="AlphaPool"]').click();
      await page.waitForFunction(() =>
        document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "takeover_pending", null, { timeout: 8000 });
      const displacedButtons = await page.evaluate(() => {
        const cell = document.querySelector('.ws-cell[data-ws-session="ws01"]');
        const isVisible = (el) => Boolean(el && !el.closest("[hidden]") && getComputedStyle(el).display !== "none" && el.getBoundingClientRect().width > 0);
        return {
          surface: cell?.dataset.wsSurface ?? "",
          cellTakeVisible: isVisible(cell?.querySelector('.ws-cell__action[data-ws-affordance="take_control"]')),
          pageNoticeVisible: isVisible(cell?.querySelector(".persea-unified-notice")),
          pageTakeVisible: isVisible(cell?.querySelector(".persea-unified-notice__take-control")),
        };
      });
      assert.equal(displacedButtons.surface, "state", "lease_held cell must switch to data-ws-surface=state");
      assert.equal(displacedButtons.cellTakeVisible, true, "lease_held cell must show workspace Take control action");
      assert.equal(displacedButtons.pageNoticeVisible, false, "lease_held cell must hide duplicate inner .persea-unified-notice");
      assert.equal(displacedButtons.pageTakeVisible, false, "lease_held cell must NOT expose two competing Take control buttons");
      await page.locator('.ws-cell[data-ws-session="ws01"] .ws-cell__action[data-ws-affordance="take_control"]').click();
      await page.waitForFunction(() =>
        document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "live", null, { timeout: 8000 });
      const afterTakeoverSnap = await snap();
      const newClaim = afterTakeoverSnap.takeoverClaims.slice(claimsBefore).at(-1);
      assert.equal(newClaim?.kind, "offer",
        `explicit Take control after pre-PREPARE lease_held on expired source must claim fresh offer (got ${JSON.stringify(newClaim)})`);
      await control({ session: "ws01", foreignHolder: false });
      const unexpectedTakeoverErrors = errors.filter((msg) => !/410/.test(msg));
      assert.deepEqual(unexpectedTakeoverErrors, [], `unexpected errors during 15d-vi: ${JSON.stringify(errors)}`);
      assert.ok(errors.length <= 1, `expected at most 1 HTTP 410 from expired source binding (takeover must NOT 410): ${JSON.stringify(errors)}`);
      errors.length = 0;

      // 15d-vii. Ordinary reconnect post-COMMIT / pre-MODE(CONTROL) typing guard:
      // holding MODE(CONTROL) after a transient disconnect, typing "ab" must pause
      // typing so "cd" after MODE(CONTROL) cannot execute as a truncated command.
      await control({ session: "ws01", holdModeMs: 700 });
      const ws01BeforeOrd = (await snap()).attachments.filter((a) => a.session === "ws01").flatMap((a) => a.inputs).join("");
      const ws01CountBeforeOrd = (await snap()).attachments.filter((a) => a.session === "ws01").length;
      await control({ session: "ws01", closeLive: "browser_liveness" });
      await waitFixture("ws01 ordinary reconnect COMMIT before MODE(CONTROL)", (data) => {
        const ws01 = data.attachments.filter((a) => a.session === "ws01");
        const latest = ws01.at(-1);
        return ws01.length > ws01CountBeforeOrd && Boolean(latest && latest.committed === true && latest.mode !== "CONTROL");
      }, 8000);
      await page.locator('.ws-cell[data-ws-session="ws01"] .xterm-helper-textarea').focus();
      await page.keyboard.type("ab");
      await page.waitForFunction(() => {
        const paused = document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-paused');
        return Boolean(paused && !paused.hidden);
      }, { timeout: 3000 });
      await page.waitForFunction(() =>
        document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-tag__dot')?.dataset.state === "live", { timeout: 8000 });
      await page.keyboard.type("cd");
      await page.waitForTimeout(120);
      const ws01AfterOrdTail = (await snap()).attachments.filter((a) => a.session === "ws01").flatMap((a) => a.inputs).join("");
      assert.equal(ws01AfterOrdTail, ws01BeforeOrd,
        `ordinary reconnect must pause on pre-CONTROL "ab" and block post-CONTROL "cd" (delta=${JSON.stringify(ws01AfterOrdTail.slice(ws01BeforeOrd.length))})`);
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-paused__resume').click();
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-paused')?.hidden === true, { timeout: 5000 });
      await page.keyboard.type("ef");
      await page.waitForTimeout(120);
      const ws01AfterOrdResume = (await snap()).attachments.filter((a) => a.session === "ws01").flatMap((a) => a.inputs).join("");
      assert.equal(ws01AfterOrdResume.slice(ws01BeforeOrd.length), "ef",
        `input after Resume typing on ordinary reconnect failed (got ${JSON.stringify(ws01AfterOrdResume.slice(ws01BeforeOrd.length))})`);

      // 15d-viii. Parking during reconnect backoff must clear stale controlLostAt:
      // disconnecting ws01, switching AlphaPool -> BetaPool during backoff, adding
      // a foreign holder, and returning within 30 s must NOT auto-displace the holder!
      await control({ session: "ws01", holdHandleMs: 2500 });
      await control({ session: "ws01", closeLive: "browser_liveness" });
      await page.waitForFunction(() => {
        const st = document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState;
        return st === "reconnecting" || st === "connecting";
      }, { timeout: 5000 });
      await page.locator('.ws-workspace-tab[data-ws-workspace="BetaPool"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "BetaPool"
        && document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      await control({ session: "ws01", holdHandleMs: 0, foreignHolder: true });
      const displacedBeforeBackoffReturn = (await snap()).sessions.find((s) => s.name === "ws01").displacedForeign;
      await page.locator('.ws-workspace-tab[data-ws-workspace="AlphaPool"]').click();
      await page.waitForFunction(() =>
        document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "takeover_pending", null, { timeout: 8000 });
      const displacedAfterBackoffReturn = (await snap()).sessions.find((s) => s.name === "ws01").displacedForeign;
      assert.equal(displacedAfterBackoffReturn, displacedBeforeBackoffReturn,
        "parking during reconnect backoff must clear stale controlLostAt and never auto-displace another holder on return");

      // 15d-ix. Workspace Take control pending + HTTP 429 feedback on cell button,
      // AND cancelling a pending Take control when parking AlphaPool -> BetaPool.
      await control({ rateLimit: { path: "/api/control-takeovers", session: "ws01", count: 1 } });
      await control({ session: "ws01", holdTakeoverMs: 350 });
      const takeBtn = page.locator('.ws-cell[data-ws-session="ws01"] .ws-cell__action[data-ws-affordance="take_control"]');
      await takeBtn.click();
      const pendingBtnState = await page.evaluate(() => {
        const b = document.querySelector('.ws-cell[data-ws-session="ws01"] .ws-cell__action[data-ws-affordance="take_control"]');
        return { disabled: Boolean(b?.disabled), text: b?.textContent ?? "", state: b?.dataset.wsTakeoverState ?? "" };
      });
      assert.equal(pendingBtnState.disabled, true, "workspace Take control button must disable while pending");
      assert.equal(pendingBtnState.text, "Taking control…", "workspace Take control button must show pending label");
      assert.equal(pendingBtnState.state, "pending");
      await page.waitForFunction(() => {
        const b = document.querySelector('.ws-cell[data-ws-session="ws01"] .ws-cell__action[data-ws-affordance="take_control"]');
        return Boolean(b && !b.disabled && b.dataset.wsTakeoverState === "failed");
      }, { timeout: 5000 });
      const failedBtnText = await takeBtn.textContent();
      assert.equal(failedBtnText, "Takeover unavailable · rate_limited",
        `workspace Take control button must surface 429 closed code (got ${JSON.stringify(failedBtnText)})`);
      // Pending takeover held 700 ms while switching AlphaPool -> BetaPool must NEVER reopen parked ws01!
      await control({ session: "ws01", holdTakeoverMs: 700 });
      await takeBtn.click();
      await page.locator('.ws-workspace-tab[data-ws-workspace="BetaPool"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "BetaPool");
      await page.waitForTimeout(900);
      const parkedAfterHeldTakeover = await snap();
      assert.equal(parkedAfterHeldTakeover.attachments.filter((a) => a.session === "ws01" && a.live).length, 0,
        "a delayed Take control response must never reopen a parked pane after switching workspaces");
      errors.length = 0;

      // 15d-x. Expired 410 takeover offer must automatically fall back ONCE to valid
      // same-incarnation source binding on a single Take control click!
      await control({ session: "ws01", foreignHolder: true, holdTakeoverMs: 0 });
      await page.locator('.ws-workspace-tab[data-ws-workspace="AlphaPool"]').click();
      await page.waitForFunction(() =>
        document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "takeover_pending", null, { timeout: 8000 });
      await control({ session: "ws01", expireOffers: true });
      const claimsBeforeFallback = (await snap()).takeoverClaims.length;
      await page.locator('.ws-cell[data-ws-session="ws01"] .ws-cell__action[data-ws-affordance="take_control"]').click();
      await page.waitForFunction(() =>
        document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "live", null, { timeout: 8000 });
      const fallbackClaims = (await snap()).takeoverClaims.slice(claimsBeforeFallback).map((c) => c.kind);
      assert.deepEqual(fallbackClaims, ["offer", "source"],
        `expired 410 offer must fall back once to valid same-incarnation source (got ${JSON.stringify(fallbackClaims)})`);
      await control({ session: "ws01", foreignHolder: false });
      errors.length = 0;

      // 15d-xi. Broker-restart unified_unavailable recovery must ignore stale
      // pre-restart cached inventory (open) and fetch post-trigger inventory (adoptable).
      await refreshPresentationAndWait();
      const beforeRestartSnap = await snap();
      const adoptionsBeforeRestart = beforeRestartSnap.counters.adoptions;
      const ws01AttachmentsBeforeRestart = beforeRestartSnap.attachments.filter((a) => a.session === "ws01").length;
      await control({ session: "ws01", projection: "adoptable", adopted: false, closeLive: "unified_unavailable" });
      await waitFixture("ws01 unified_unavailable recovery + adoption", (data) => {
        const ws01 = data.attachments.filter((a) => a.session === "ws01");
        const latest = ws01.at(-1);
        return data.counters.adoptions > adoptionsBeforeRestart
          && ws01.length > ws01AttachmentsBeforeRestart
          && Boolean(latest && latest.live && latest.committed && latest.mode === "CONTROL");
      }, 8000);
      await page.waitForFunction(() =>
        document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "live", null, { timeout: 5000 });
      const afterRestartSnap = await snap();
      assert.ok(afterRestartSnap.counters.adoptions > adoptionsBeforeRestart,
        `unified_unavailable recovery must fetch post-trigger inventory and adopt (before=${adoptionsBeforeRestart}, after=${afterRestartSnap.counters.adoptions})`);

      // 15d-xii. Mixed workspace switch (cooled ws01 + cold open ws05) with expired
      // CSRF cookie via workspace tab: both panes must refresh CSRF and reach live
      // (cold ws05 must never strand at Attaching!).
      await coolAlphaWhileOnBeta();
      await refreshPresentationAndWait();
      const beforeMixedSnap = await snap();
      await context.clearCookies();
      await page.locator('.ws-workspace-tab[data-ws-workspace="MixedPool"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "MixedPool"
        && document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "live"
        && document.querySelector('.ws-cell[data-ws-session="ws05"]')?.dataset.wsState === "live", null, { timeout: 8000 });
      const afterMixedSnap = await snap();
      assert.ok(afterMixedSnap.counters.csrf > beforeMixedSnap.counters.csrf,
        "mixed pooled+cold switch with expired CSRF cookie must refresh /api/csrf cleanly");
      assert.deepEqual(errors, [], `unexpected errors in 15d-xii: ${JSON.stringify(errors)}`);

      // Return to AlphaPool so 15e release test checks releasing a Warm workspace cleanly.
      await page.locator('.ws-workspace-tab[data-ws-workspace="AlphaPool"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "AlphaPool"
        && document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2, { timeout: 8000 });

      // 15e. Switch to BetaPool (AlphaPool parks Warm):
      //   (a) Splitting Warm-parked ws01 into BetaPool must resurrect ws01's EXACT
      //       same live socket (zero disconnect/reconnect!), then Undo returns to 2 panes.
      //   (b) Clicking AlphaPool's × release button immediately closes remaining live
      //       sockets & evicts AlphaPool from Warm Pool cleanly!
      await page.locator(".ws-workspace-switcher__trigger").click();
      await page.locator('.ws-workspace-switcher__item[data-ws-workspace="BetaPool"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "BetaPool");
      const warmBeforeSplitSnap = await snap();
      const warmWs01Id = warmBeforeSplitSnap.attachments.find((a) => a.session === "ws01" && a.live)?.id;
      assert.ok(warmWs01Id, "AlphaPool ws01 must be live in Warm Pool before split");
      assert.equal(warmBeforeSplitSnap.attachments.filter((a) => (a.session === "ws01" || a.session === "ws02") && a.live).length, 2,
        "AlphaPool panes must stay live in Warm Pool before split/release");
      await page.locator('.ws-cell[data-ws-session="ws03"] .persea-unified-tag').click();
      const splitWarmWs01Btn = page.locator('.ws-cell[data-ws-session="ws03"] .persea-unified-identity__details:not([hidden]) button[aria-label="Split right with ws01"]');
      await splitWarmWs01Btn.waitFor({ state: "visible" });
      await splitWarmWs01Btn.click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 3
        && Boolean(document.querySelector('.ws-cell[data-ws-session="ws01"]')));
      assert.equal((await snap()).attachments.find((a) => a.session === "ws01" && a.live)?.id, warmWs01Id,
        "splitting a Warm-parked session into another workspace must resurrect its EXACT live socket");
      await page.locator(".ws-workspace-undo-layout").click();
      await page.waitForFunction(() => document.querySelectorAll(".ws-cell").length === 2);

      // Revisit AlphaPool -> BetaPool so both ws01 & ws02 are Warm under AlphaPool before testing × release.
      await page.locator('.ws-workspace-tab[data-ws-workspace="AlphaPool"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "AlphaPool"
        && document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      await page.locator(".ws-workspace-switcher__trigger").click();
      await page.locator('.ws-workspace-switcher__item[data-ws-workspace="BetaPool"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "BetaPool");
      assert.equal((await snap()).attachments.filter((a) => (a.session === "ws01" || a.session === "ws02") && a.live).length, 2,
        "AlphaPool panes must stay live in Warm Pool before explicit × release");
      await page.locator(".ws-workspace-switcher__trigger").click();
      await page.locator('button.ws-workspace-switcher__sleep[aria-label="Release live panes for AlphaPool"]').click();
      await waitFixture("AlphaPool warm × release closes live sockets", (data) =>
        data.attachments.filter((a) => (a.session === "ws01" || a.session === "ws02") && a.live).length === 0, 5000);
      const afterRelease = await page.evaluate(() => ({
        pooledAttr: document.querySelector('.ws-workspace-switcher__item[data-ws-workspace="AlphaPool"]')?.dataset.wsPooled ?? "",
        hasReleaseBtn: Boolean(document.querySelector('button.ws-workspace-switcher__sleep[aria-label="Release live panes for AlphaPool"]')),
      }));
      assert.equal(afterRelease.pooledAttr, "", "clicking × release button must evict AlphaPool from Warm Pool");
      assert.equal(afterRelease.hasReleaseBtn, false, "× release button must disappear once AlphaPool is evicted");

      // 15f. Single-pane workspace hides per-pane maximize icon cleanly.
      await page.locator('.ws-workspace-switcher__item[data-ws-workspace="SoloPool"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "SoloPool"
        && document.querySelectorAll(".ws-cell").length === 1);
      const soloCheck = await page.evaluate(() => ({
        multiPaneAttr: document.querySelector(".ws-root")?.dataset.wsMultiPane ?? "",
        zoomDisplay: getComputedStyle(document.querySelector(".ws-cell__zoom")).display,
      }));
      assert.equal(soloCheck.multiPaneAttr, "false", "1-pane workspace must set data-ws-multi-pane=false");
      assert.equal(soloCheck.zoomDisplay, "none", "1-pane workspace must hide .ws-cell__zoom");

      assert.deepEqual(errors, [], `v0.1.39 desktop polish & Cool Pool errors: ${JSON.stringify(errors)}`);
      await context.close();

      // 15g. Coarse tablet posture (Chromium touch): hides .ws-cell__zoom, keeps top-bar Maximize (>= 44px), floats Edit as a desktop does.
      if (ENGINE === "chromium") {
        const tabletContext = await browser.newContext(contextOptions({
          viewport: { width: 1024, height: 768 },
          hasTouch: true,
          isMobile: true,
        }));
        const tabletPage = await tabletContext.newPage();
        const tabletErrors = [];
        tabletPage.on("pageerror", (e) => tabletErrors.push(String(e)));
        await tabletPage.goto(`${fixture.origin}/workspace?engine=unified-dev#name=AlphaPool`);
        await tabletPage.locator(".ws-landing__open").click();
        await tabletPage.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
        const tabletMetrics = await tabletPage.evaluate(() => ({
          coarse: matchMedia("(pointer: coarse)").matches,
          cellZoomDisplay: getComputedStyle(document.querySelector(".ws-cell__zoom")).display,
          topZoomHidden: document.querySelector(".ws-workspace-zoom")?.hidden ?? true,
          topZoomH: document.querySelector(".ws-workspace-zoom")?.getBoundingClientRect().height ?? 0,
          editH: document.querySelector(".ws-workspace-edit")?.getBoundingClientRect().height ?? 0,
        }));
        assert.equal(tabletMetrics.coarse, true, "tablet test context must evaluate pointer: coarse");
        assert.equal(tabletMetrics.cellZoomDisplay, "none", "coarse tablet must hide per-pane .ws-cell__zoom");
        assert.equal(tabletMetrics.topZoomHidden, false, "coarse tablet must keep top-bar Maximize visible");
        assert.ok(tabletMetrics.topZoomH >= 43.5 && tabletMetrics.editH >= 43.5, `coarse tablet header buttons must stay >= 44px (${JSON.stringify(tabletMetrics)})`);
        await tabletPage.locator(".ws-workspace-edit").click();
        await tabletPage.locator(".ws-editor:not([hidden])").waitFor();
        const tabletEditorPos = await tabletPage.evaluate(() => getComputedStyle(document.querySelector(".ws-editor")).position);
        assert.equal(tabletEditorPos, "fixed", "coarse tablet Edit must float, so that a docked Quick Shell cannot cover it");
        assert.deepEqual(tabletErrors, [], `Coarse tablet workspace errors: ${JSON.stringify(tabletErrors)}`);
        await tabletContext.close();
      }
    }

    // --- 16. Multi-workspace top tab strip (fit + +N overflow, visual distinction,
    // custom order + Reset), contextual F6 pane overlay (focused-pill Z, 1-pane W,
    // focus restoration), and Option C direct-open security/UX matrix ---
    {
      await control({
        reset: true,
        sessions: ["ws01", "ws02", "ws03", "ws04", "ws05", "ws06"],
        preferences: { theme: "tokyo-night", revision: 1, stored: true, available: true },
        workspace: {
          name: "AlphaNav",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws01"), leaf("ws02")] },
        },
      });
      for (const [name, a, b] of [
        ["BetaNav", "ws03", "ws04"],
        ["GammaNav", "ws01", "ws03"],
        ["DeltaNav", "ws02", "ws04"],
        ["EpsilonNav", "ws01", "ws04"],
        ["ZetaNav", "ws02", "ws03"],
      ]) {
        await control({
          workspace: {
            name,
            tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf(a), leaf(b)] },
          },
        });
      }
      await control({
        workspace: {
          name: "SoloNav",
          tree: leaf("ws01"),
        },
      });
      await control({
        workspace: {
          name: "AdoptGuardNav",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws01"), leaf("ws05")] },
        },
      });
      await control({ session: "ws05", projection: "adoptable", adopted: false });

      const context = await browser.newContext(contextOptions({ viewport: { width: 1440, height: 860 } }));
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });

      // 16a. Dashboard plain click opens BetaNav DIRECTLY (Option C, no landing card!).
      await page.goto(`${fixture.origin}/`);
      await page.locator(".session-card").first().waitFor();
      await page.getByRole("button", { name: "Workspaces", exact: true }).click();
      const betaCard = page.locator(".workspace-panel__item", { hasText: "BetaNav" });
      await betaCard.waitFor({ state: "visible" });
      await betaCard.locator("a.workspace-panel__open").click();
      await page.waitForFunction(() => window.location.pathname === "/workspace"
        && document.querySelector(".ws-workspace-title")?.textContent === "BetaNav"
        && document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      assert.equal(await page.locator(".ws-landing").count(), 0, "plain Dashboard workspace click must open directly without landing card");

      // 16b. Workspace tab strip: >2 workspaces visible in stable alphabetical order,
      // active highlighted in-place, miniature layout glyphs, zero session green dots,
      // and unzoomed pane picker hidden!
      const stripInfo = await page.evaluate(() => {
        const tabs = [...document.querySelectorAll(".ws-workspace-strip .ws-workspace-tab")];
        const visibleTabs = tabs.filter((t) => !t.hidden);
        const currentTab = document.querySelector('.ws-workspace-tab[data-ws-current="true"]');
        return {
          total: tabs.length,
          visibleNames: visibleTabs.map((t) => t.dataset.wsWorkspace),
          allNames: tabs.map((t) => t.dataset.wsWorkspace),
          currentName: currentTab?.dataset.wsWorkspace ?? "",
          ariaCurrent: currentTab?.getAttribute("aria-current") ?? "",
          allHaveFolderIcon: visibleTabs.every((t) => Boolean(t.querySelector(".ws-workspace-tab__glyph svg.ws-folder-icon"))),
          currentFolderVariant: currentTab?.querySelector(".ws-workspace-tab__glyph svg.ws-folder-icon")?.dataset.wsFolderVariant ?? "",
          inactiveAllClosed: visibleTabs
            .filter((t) => t !== currentTab)
            .every((t) => t.querySelector(".ws-workspace-tab__glyph svg.ws-folder-icon")?.dataset.wsFolderVariant === "closed"),
          dotCountInTabs: document.querySelectorAll(".ws-workspace-strip .ws-pane-pill__dot, .ws-workspace-strip .ws-workspace-quick-link__dot").length,
          pickerHidden: document.querySelector(".ws-pane-picker")?.hidden ?? false,
        };
      });
      assert.ok(stripInfo.visibleNames.length >= 4, `1440px top bar must show >2 workspaces directly (saw ${JSON.stringify(stripInfo.visibleNames)})`);
      assert.equal(stripInfo.currentName, "BetaNav");
      assert.equal(stripInfo.ariaCurrent, "page");
      assert.equal(stripInfo.allHaveFolderIcon, true, "workspace tabs must render modern folder SVG icons");
      assert.equal(stripInfo.currentFolderVariant, "open", "active workspace tab must display open folder variant");
      assert.equal(stripInfo.inactiveAllClosed, true, "inactive workspace tabs must display closed folder variant");
      assert.equal(stripInfo.dotCountInTabs, 0, "workspace tabs must not share green circular session dots");
      assert.equal(stripInfo.pickerHidden, true, "unzoomed desktop must hide redundant pane picker");

      // 16c. Responsive overflow (+N badge) when viewport narrows: active BetaNav stays visible!
      await page.setViewportSize({ width: 820, height: 860 });
      await page.waitForFunction(() => document.querySelector(".ws-workspace-switcher__overflow")?.hidden === false);
      const narrowInfo = await page.evaluate(() => {
        const tabs = [...document.querySelectorAll(".ws-workspace-strip .ws-workspace-tab")];
        const hiddenCount = tabs.filter((t) => t.hidden).length;
        const activeHidden = document.querySelector('.ws-workspace-tab[data-ws-current="true"]')?.hidden ?? true;
        const badgeText = document.querySelector(".ws-workspace-switcher__overflow")?.textContent ?? "";
        return { hiddenCount, activeHidden, badgeText };
      });
      assert.equal(narrowInfo.activeHidden, false, "active workspace tab must remain visible when strip overflows");
      assert.equal(narrowInfo.badgeText, `+${narrowInfo.hiddenCount}`, `overflow badge must match hidden count (${JSON.stringify(narrowInfo)})`);
      await page.setViewportSize({ width: 1440, height: 860 });

      // 16d. Custom ordering in switcher popover (↑ button) reorders live tab strip,
      // persists across reload in localStorage, and Reset order restores alphabetical!
      await page.locator(".ws-workspace-switcher__trigger").click();
      await page.locator(".ws-workspace-switcher__menu:not([hidden])").waitFor();
      const moveZetaUp = page.locator('button.ws-workspace-switcher__move[aria-label="Move ZetaNav earlier"]');
      await moveZetaUp.click();
      await moveZetaUp.click();
      const orderAfterMove = await page.evaluate(() => ({
        stored: localStorage.getItem("persea-ws-order-v1"),
        stripNames: [...document.querySelectorAll(".ws-workspace-strip .ws-workspace-tab")].map((t) => t.dataset.wsWorkspace),
        statusText: document.querySelector(".ws-workspace-switcher__status")?.textContent ?? "",
        resetVisible: document.querySelector(".ws-workspace-switcher__reset-order")?.hidden === false,
      }));
      assert.ok(orderAfterMove.stored && orderAfterMove.stored.startsWith("["), "custom workspace order must persist in localStorage");
      assert.ok(orderAfterMove.stripNames.indexOf("ZetaNav") < stripInfo.allNames.indexOf("ZetaNav"),
        `moving ZetaNav earlier must update strip order immediately (${JSON.stringify(orderAfterMove.stripNames)})`);
      assert.ok(orderAfterMove.statusText.includes("Moved ZetaNav"), `status live region must announce move (${orderAfterMove.statusText})`);
      assert.equal(orderAfterMove.resetVisible, true, "Reset order button must appear when custom order is active");

      // Reload BetaNav -> opens directly AND preserves custom workspace tab order!
      await page.reload();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "BetaNav"
        && document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      const orderAfterReload = await page.evaluate(() =>
        [...document.querySelectorAll(".ws-workspace-strip .ws-workspace-tab")].map((t) => t.dataset.wsWorkspace));
      assert.deepEqual(orderAfterReload, orderAfterMove.stripNames, "custom workspace order must survive reload");

      // Reset order clears localStorage and restores canonical alphabetical order.
      await page.locator(".ws-workspace-switcher__trigger").click();
      await page.locator(".ws-workspace-switcher__reset-order").click();
      const afterReset = await page.evaluate(() => ({
        stored: localStorage.getItem("persea-ws-order-v1"),
        stripNames: [...document.querySelectorAll(".ws-workspace-strip .ws-workspace-tab")].map((t) => t.dataset.wsWorkspace),
      }));
      assert.equal(afterReset.stored, null, "Reset order must clear localStorage");
      assert.deepEqual(afterReset.stripNames, stripInfo.allNames, "Reset order must restore alphabetical order");
      await page.keyboard.press("Escape");

      // 16e. Alt+Shift+F6 transient overlay: ArrowRight + Z zooms FOCUSED pill (ws04),
      // Escape/restore never drops focus to <body>, and single-pane W opens switcher!
      await page.locator('.ws-cell[data-ws-session="ws03"] .xterm-screen').click();
      await page.keyboard.press("Alt+Shift+F6");
      await page.locator('.ws-pane-picker[data-ws-picker-mode="overlay"]').waitFor({ state: "visible" });
      const overlayIndices = await page.evaluate(() => [...document.querySelectorAll(".ws-pane-pill__index")].map((n) => n.textContent));
      assert.deepEqual(overlayIndices, ["1", "2"], "F6 overlay pills must show 1-N index badges");
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("z");
      const zoomedFocusCheck = await page.evaluate(() => ({
        zoomedRoot: document.querySelector(".ws-root")?.dataset.wsZoomed ?? "",
        designated: document.querySelector('.ws-cell[data-ws-designated="true"]')?.dataset.wsSession ?? "",
        pickerMode: document.querySelector(".ws-pane-picker")?.dataset.wsPickerMode ?? "",
        activeTag: document.activeElement?.tagName ?? "",
      }));
      assert.equal(zoomedFocusCheck.zoomedRoot, "true", "Z in F6 overlay must zoom");
      assert.equal(zoomedFocusCheck.designated, "ws04", "Z in F6 overlay must zoom the FOCUSED pill (ws04), not previous designated ws03");
      assert.equal(zoomedFocusCheck.pickerMode, "inline", "zooming transitions F6 overlay into inline zoomed pane strip");
      assert.notEqual(zoomedFocusCheck.activeTag, "BODY", "focus must never drop to <body> on zoom");

      // Unzoom via Restore grid -> picker hides and focus stays off <body>.
      await page.locator(".ws-workspace-zoom").click();
      const unzoomedFocus = await page.evaluate(() => ({
        pickerHidden: document.querySelector(".ws-pane-picker")?.hidden ?? false,
        activeTag: document.activeElement?.tagName ?? "",
      }));
      assert.equal(unzoomedFocus.pickerHidden, true);
      assert.notEqual(unzoomedFocus.activeTag, "BODY", "restoring grid must restore focus instead of dropping to <body>");

      // Switch to SoloNav (1-pane) via tab strip click -> Alt+Shift+F6 then W opens switcher!
      await page.locator('.ws-workspace-tab[data-ws-workspace="SoloNav"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "SoloNav"
        && document.querySelectorAll(".ws-cell").length === 1);
      await page.locator('.ws-cell[data-ws-session="ws01"] .xterm-screen').click();
      await page.keyboard.press("Alt+Shift+F6");
      await page.keyboard.press("w");
      await page.locator(".ws-workspace-switcher__menu:not([hidden])").waitFor({ state: "visible" });
      await page.keyboard.press("Escape");

      // 16f. Direct-open reload with an adoptable pane (AdoptGuardNav):
      // MUST issue ZERO POST /api/session-adoptions on auto-open and offer explicit
      // in-pane "Enable session" button; clicking it adopts ws05 and attaches live!
      await page.locator('.ws-workspace-tab[data-ws-workspace="AdoptGuardNav"]').click();
      // First explicit switch from live tab adopts ws05; reset ws05 back to adoptable before reload!
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "AdoptGuardNav"
        && document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      await control({ session: "ws05", projection: "adoptable", adopted: false });
      const adoptionsBeforeReload = (await snap()).adoptionBodies.length;
      await page.reload();
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws01"][data-ws-state="live"] .xterm-rows') !== null
        && document.querySelector('.ws-cell[data-ws-session="ws05"][data-ws-state="adopt_required"]') !== null);
      await page.waitForTimeout(200);
      const afterAdoptGuardReload = await snap();
      assert.equal(afterAdoptGuardReload.adoptionBodies.length, adoptionsBeforeReload,
        "direct-open reload must NEVER silently POST /api/session-adoptions for adoptable panes");
      const enableBtn = page.locator('.ws-cell[data-ws-session="ws05"] button[data-ws-affordance="adopt"]');
      await enableBtn.waitFor({ state: "visible" });
      assert.equal(await enableBtn.textContent(), "Enable session");
      await enableBtn.click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      const afterManualEnable = await snap();
      assert.equal(afterManualEnable.adoptionBodies.length, adoptionsBeforeReload + 1,
        "explicit Enable session click must adopt ws05 exactly once");

      // 16g. Cold URL arrival in a fresh tab MUST still stop on .ws-landing with 0 WebSockets!
      const coldSocketsBefore = (await snap()).counters.websockets;
      const coldPage = await context.newPage();
      await coldPage.goto(`${fixture.origin}/workspace?engine=unified-dev#name=BetaNav`);
      await coldPage.locator(".ws-landing__open").waitFor({ state: "visible" });
      await coldPage.waitForTimeout(200);
      assert.equal((await snap()).counters.websockets, coldSocketsBefore, "cold URL in fresh tab must NEVER auto-attach WebSockets");
      await coldPage.close();

      assert.deepEqual(errors, [], `Workspace nav/reload UX errors: ${JSON.stringify(errors)}`);
      await context.close();
    }

    // --- 17. Workspace-switch scroll preservation, zoom siblings, detached WidthCache/HistoryBackdrop spacing, and FilePreviewDrawer focus ---
    {
      await control({
        reset: true,
        sessions: ["ws01", "ws02", "ws03", "ws04"],
        preferences: { theme: "one-dark", revision: 1, stored: true, available: true },
        fileBrowserRealms: ["local"],
        fileBrowserData: {
          local: {
            roots: [{ label: "workspace", path: "/srv/workspace" }],
            entries: {
              "/srv/workspace": {
                stat: { root_label: "workspace", root_path: "/srv/workspace", path: "/srv/workspace", rel_path: "", name: "workspace", kind: "dir", size: 0 },
                list: {
                  root_label: "workspace",
                  root_path: "/srv/workspace",
                  path: "/srv/workspace",
                  truncated: false,
                  entries: [{ name: "notes.md", path: "/srv/workspace/notes.md", kind: "file", size: 32 }],
                },
              },
              "/srv/workspace/notes.md": {
                stat: { root_label: "workspace", root_path: "/srv/workspace", path: "/srv/workspace/notes.md", rel_path: "notes.md", name: "notes.md", kind: "file", size: 32, sniffed_mime: "text/markdown; charset=utf-8", is_binary: false },
                content: "# Notes\n\nKeep drawer focus.\n",
              },
            },
          },
        },
        workspace: {
          name: "AlphaRel",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws01"), leaf("ws02")] },
        },
      });
      await control({
        workspace: {
          name: "BetaRel",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws03"), leaf("ws04")] },
        },
      });

      const context = await browser.newContext(contextOptions({ viewport: { width: 1440, height: 900 } }));
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
      page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });

      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=AlphaRel`);
      await page.locator(".ws-landing__open").click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);

      const bulk = Array.from({ length: 120 }, (_, i) => `REL_HISTORY_${String(i).padStart(3, "0")}_1234567890_ABCDEFGHIJ\r\n`).join("");
      await control({ session: "ws01", writeLive: bulk });
      await control({ session: "ws02", writeLive: bulk });
      await page.waitForTimeout(250);

      const readScroll = (session) => page.evaluate((name) => {
        const scroller = document.querySelector(`.ws-cell[data-ws-session="${name}"] .persea-unified-scroll`);
        if (!scroller) return null;
        return {
          scrollTop: Math.round(scroller.scrollTop),
          maxTop: Math.max(0, Math.round(scroller.scrollHeight - scroller.clientHeight)),
        };
      }, session);

      // 17a. Open Composer (both idle and active typing right before switch) must
      // never consume parkedAnchor while detached or jump terminal or composer scrollTop to 0!
      await page.locator('.ws-cell[data-ws-session="ws01"] button[aria-label="Open composer"]').first().click();
      const compTextarea = page.locator('.ws-cell[data-ws-session="ws01"] textarea:not(.xterm-helper-textarea)').first();
      const longDraft = Array.from({ length: 24 }, (_, i) => `draft line ${i + 1} with text`).join("\n");
      await compTextarea.fill(longDraft);
      await page.waitForTimeout(150);
      const ws01ComposerStatus = await page.evaluate(() => {
        const node = document.querySelector('.ws-cell[data-ws-session="ws01"] .attachment-page__composer-status');
        return { hidden: node?.hidden ?? true, text: node?.value ?? node?.textContent ?? "" };
      });
      assert.equal(ws01ComposerStatus.hidden, true, `workspace pane with sessionStorage must not show degraded storage status (${JSON.stringify(ws01ComposerStatus)})`);

      await page.evaluate(() => {
        const s1 = document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-scroll');
        if (s1) {
          s1.scrollTop = Math.floor((s1.scrollHeight - s1.clientHeight) * 0.5);
          s1.dispatchEvent(new Event("scroll"));
        }
        const ta = document.querySelector('.ws-cell[data-ws-session="ws01"] textarea:not(.xterm-helper-textarea)');
        if (ta && ta.scrollHeight > ta.clientHeight) {
          ta.scrollTop = Math.floor((ta.scrollHeight - ta.clientHeight) * 0.6);
        }
      });
      await page.waitForTimeout(120);
      const beforeComposerIdle = await readScroll("ws01");
      const beforeDraftScroll = await page.evaluate(() => {
        const ta = document.querySelector('.ws-cell[data-ws-session="ws01"] textarea:not(.xterm-helper-textarea)');
        return ta ? Math.round(ta.scrollTop) : 0;
      });
      assert.ok(beforeComposerIdle && beforeComposerIdle.scrollTop > 100, `ws01 must be mid-scrollback (${JSON.stringify(beforeComposerIdle)})`);
      assert.ok(beforeDraftScroll > 20, `composer textarea must be scrolled before switch (${beforeDraftScroll})`);

      // Switch AlphaRel -> BetaRel -> AlphaRel with IDLE open Composer.
      await page.locator('.ws-workspace-strip [data-ws-workspace="BetaRel"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "BetaRel"
        && document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      await page.waitForTimeout(200);
      await page.locator('.ws-workspace-strip [data-ws-workspace="AlphaRel"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "AlphaRel");
      await page.waitForTimeout(250);
      const afterComposerIdle = await readScroll("ws01");
      const afterDraftScroll = await page.evaluate(() => {
        const ta = document.querySelector('.ws-cell[data-ws-session="ws01"] textarea:not(.xterm-helper-textarea)');
        return ta ? Math.round(ta.scrollTop) : 0;
      });
      assert.ok(
        afterComposerIdle && Math.abs(afterComposerIdle.scrollTop - beforeComposerIdle.scrollTop) <= 40,
        `idle open Composer must preserve mid-history scrollTop across workspace switch (before=${JSON.stringify(beforeComposerIdle)}, after=${JSON.stringify(afterComposerIdle)})`,
      );
      assert.ok(
        Math.abs(afterDraftScroll - beforeDraftScroll) <= 10,
        `composer multiline textarea scrollTop must survive workspace switch (before=${beforeDraftScroll}, after=${afterDraftScroll})`,
      );

      // Active input in Composer immediately followed by workspace switch (at tail).
      await page.evaluate(() => {
        const s1 = document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-scroll');
        if (s1) {
          s1.scrollTop = s1.scrollHeight;
          s1.dispatchEvent(new Event("scroll"));
        }
      });
      await page.waitForTimeout(100);
      await page.evaluate(() => {
        const ta = document.querySelector('.ws-cell[data-ws-session="ws01"] textarea:not(.xterm-helper-textarea)');
        if (ta) {
          ta.focus();
          ta.value += "\ndraft line 4\ndraft line 5";
          ta.dispatchEvent(new Event("input", { bubbles: true }));
        }
      });
      await page.locator('.ws-workspace-strip [data-ws-workspace="BetaRel"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "BetaRel");
      await page.waitForTimeout(200);
      await page.locator('.ws-workspace-strip [data-ws-workspace="AlphaRel"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "AlphaRel");
      await page.waitForTimeout(250);
      const afterComposerTypedTail = await readScroll("ws01");
      assert.ok(
        afterComposerTypedTail && afterComposerTypedTail.maxTop > 100 && Math.abs(afterComposerTypedTail.scrollTop - afterComposerTypedTail.maxTop) <= 30,
        `typed open Composer must stay pinned at tail across workspace switch (${JSON.stringify(afterComposerTypedTail)})`,
      );

      // 17b. Zooming ws01 (hiding ws02 via display:none) then switching workspaces
      // must preserve ws02's scroll position instead of jumping to scrollTop=0!
      await page.evaluate(() => {
        const s2 = document.querySelector('.ws-cell[data-ws-session="ws02"] .persea-unified-scroll');
        if (s2) {
          s2.scrollTop = Math.floor((s2.scrollHeight - s2.clientHeight) * 0.55);
          s2.dispatchEvent(new Event("scroll"));
        }
      });
      await page.waitForTimeout(100);
      const ws02BeforeZoom = await readScroll("ws02");
      assert.ok(ws02BeforeZoom && ws02BeforeZoom.scrollTop > 100, `ws02 must be mid-scrollback before zoom (${JSON.stringify(ws02BeforeZoom)})`);
      await page.locator('.ws-cell[data-ws-session="ws01"] .ws-cell__zoom').click();
      await page.waitForTimeout(150);
      await page.locator(".ws-workspace-switcher__trigger").click();
      await page.locator('.ws-workspace-switcher__item[data-ws-workspace="BetaRel"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "BetaRel");
      await page.waitForTimeout(150);
      await page.locator(".ws-workspace-switcher__trigger").click();
      await page.locator('.ws-workspace-switcher__item[data-ws-workspace="AlphaRel"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "AlphaRel");
      await page.waitForTimeout(250);
      const ws02AfterZoomSwitch = await readScroll("ws02");
      assert.ok(
        ws02AfterZoomSwitch && Math.abs(ws02AfterZoomSwitch.scrollTop - ws02BeforeZoom.scrollTop) <= 40,
        `zoom-hidden sibling ws02 must preserve scrollTop across workspace switch (before=${JSON.stringify(ws02BeforeZoom)}, after=${JSON.stringify(ws02AfterZoomSwitch)})`,
      );

      // Zoom -> Edit -> Done must restore presented=true on ws02 so live output
      // immediately extends ws02's scroll range without needing another zoom toggle!
      await page.locator('.ws-cell[data-ws-session="ws01"] .ws-cell__zoom').click();
      await page.waitForTimeout(120);
      await page.locator('.ws-workspace-header button:has-text("Edit")').click();
      await page.locator('.ws-editor button:has-text("Done")').click();
      await page.waitForTimeout(150);
      const ws02RangeBefore = await readScroll("ws02");
      const extraLines = Array.from({ length: 40 }, (_, i) => `POST_EDIT_LINE_${String(i).padStart(2, "0")}`).join("\r\n") + "\r\n";
      await control({ session: "ws02", writeLive: extraLines });
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws02"] .xterm-rows')?.textContent?.includes("POST_EDIT_LINE_39"));
      await page.waitForTimeout(150);
      const ws02RangeAfter = await readScroll("ws02");
      assert.ok(
        ws02RangeBefore && ws02RangeAfter && ws02RangeAfter.maxTop > ws02RangeBefore.maxTop + 200,
        `Zoom->Edit->Cancel must restore ws02 presentation so scroll range grows (before=${JSON.stringify(ws02RangeBefore)}, after=${JSON.stringify(ws02RangeAfter)})`,
      );

      // 17c. Detached-DOM WidthCache / HistoryBackdrop stretched letter-spacing cure
      // MUST also preserve application-defined OSC 4 runtime palette colors!
      await control({ session: "ws01", writeLive: "\x1b]4;1;rgb:12/ab/34\x07\x1b[31mOSC4_COLOR_PROBE\x1b[0m\r\n" });
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws01"] .xterm-rows')?.textContent?.includes("OSC4_COLOR_PROBE"));
      await page.waitForTimeout(100);
      const osc4ColorBefore = await page.evaluate(() => {
        const spans = [...document.querySelectorAll('.ws-cell[data-ws-session="ws01"] .xterm-rows span')];
        const hit = spans.find((sp) => (sp.textContent || "").includes("OSC4_COLOR_PROBE"));
        return hit ? getComputedStyle(hit).color : "";
      });
      assert.equal(osc4ColorBefore, "rgb(18, 171, 52)", `OSC 4 color should apply before park (got ${osc4ColorBefore})`);

      // Change shared default fontSize while ws01 is Warm-parked on BetaRel
      // (and also verify local Zoom on ws03 does NOT affect ws01 or ws04!), then
      // return to AlphaRel, scroll into HistoryBackdrop, and verify normal letter-spacing + preserved OSC 4!
      await page.locator('.ws-workspace-strip [data-ws-workspace="BetaRel"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "BetaRel");
      // First zoom ws03 locally and assert it stays isolated to ws03.
      await page.locator('.ws-cell[data-ws-session="ws03"] .persea-unified-geometry').click();
      await page.locator('.ws-cell[data-ws-session="ws03"] button[aria-label="Zoom in"]').click();
      await page.waitForTimeout(200);
      const ws03LocalBeforeGlobal = await page.evaluate(() => document.querySelector('.ws-cell[data-ws-session="ws03"] .persea-unified-terminal')?.dataset.fontBaseline);
      const ws04BeforeGlobal = await page.evaluate(() => document.querySelector('.ws-cell[data-ws-session="ws04"] .persea-unified-terminal')?.dataset.fontBaseline);
      assert.ok(ws03LocalBeforeGlobal && ws03LocalBeforeGlobal !== "auto", `ws03 local Zoom in should set an explicit font size (got ${ws03LocalBeforeGlobal})`);
      assert.equal(ws04BeforeGlobal, "auto", `ws03 local Zoom in must not affect sibling ws04 (got ${ws04BeforeGlobal})`);
      // Verify workspace font persistence lives in the dedicated workspace bucket
      // separate from standalone per-terminal storage (key starts with @ctx:ws%3A,
      // readout says "This pane", and rendered .xterm-rows matches).
      const ws03FontStorageCheck = await page.evaluate(() => {
        const wsEntries = JSON.parse(localStorage.getItem("persea-terminal.font.workspaces.v1") || "[]");
        const standaloneEntries = JSON.parse(localStorage.getItem("persea-terminal.font.sessions.v1") || "[]");
        const scopedWsEntries = wsEntries.filter(([k]) => String(k).startsWith("@ctx:ws%3A"));
        const readout = document.querySelector('.ws-cell[data-ws-session="ws03"] .persea-unified-view-popover__font-readout')?.textContent || "";
        const rows = document.querySelector('.ws-cell[data-ws-session="ws03"] .xterm-rows');
        const renderedPx = rows ? Math.round(Number.parseFloat(getComputedStyle(rows).fontSize)) : null;
        return { scopedWsEntries, standaloneEntries, readout, renderedPx };
      });
      assert.ok(
        ws03FontStorageCheck.scopedWsEntries.length >= 1
        && ws03FontStorageCheck.standaloneEntries.length === 0
        && ws03FontStorageCheck.readout.includes("This pane")
        && String(ws03FontStorageCheck.renderedPx) === ws03LocalBeforeGlobal,
        `workspace pane zoom must persist under workspace bucket separate from standalone and render at that size: ${JSON.stringify(ws03FontStorageCheck)}`,
      );
      // Seed a distinct standalone override for ws03's bare session key in the
      // standalone bucket and prove BetaRel keeps its own workspace-scoped override across switches.
      await page.evaluate(() => {
        const wsEntries = JSON.parse(localStorage.getItem("persea-terminal.font.workspaces.v1") || "[]");
        const scoped = wsEntries.find(([k]) => String(k).startsWith("@ctx:ws%3A"));
        const scopedKey = String(scoped[0]);
        const bareSessionKey = scopedKey.slice(scopedKey.indexOf("::") + 2);
        localStorage.setItem("persea-terminal.font.sessions.v1", JSON.stringify([[bareSessionKey, 23]]));
      });
      // Now broadcast a global default font_size change (simulating Dashboard Appearance update)
      // so parked ws01 receives a real font-size refresh while unpresented, while ws03 keeps its local override!
      const globalTargetPx = ws03LocalBeforeGlobal === "16" ? 18 : 16;
      const prefSnap = await snap();
      await control({ preferences: { font_size: globalTargetPx, revision: prefSnap.preferences.revision + 1, stored: true } });
      await page.evaluate(() => {
        window.dispatchEvent(new StorageEvent("storage", { key: "persea-terminal.operator-preferences-hint.v1", newValue: "{}" }));
      });
      await page.waitForTimeout(350);
      const ws03LocalAfterGlobal = await page.evaluate(() => document.querySelector('.ws-cell[data-ws-session="ws03"] .persea-unified-terminal')?.dataset.fontBaseline);
      const ws04AfterGlobal = await page.evaluate(() => document.querySelector('.ws-cell[data-ws-session="ws04"] .persea-unified-terminal')?.dataset.fontBaseline);
      assert.equal(ws03LocalAfterGlobal, ws03LocalBeforeGlobal, `locally zoomed ws03 must keep its local font across global default change (got ${ws03LocalAfterGlobal})`);
      assert.equal(ws04AfterGlobal, String(globalTargetPx), `unzoomed sibling ws04 should follow global default font update (got ${ws04AfterGlobal})`);
      await page.locator('.ws-workspace-strip [data-ws-workspace="AlphaRel"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "AlphaRel");
      await page.waitForTimeout(250);
      const ws01FontAfterGlobal = await page.evaluate(() => document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-terminal')?.dataset.fontBaseline);
      assert.equal(ws01FontAfterGlobal, String(globalTargetPx), `parked ws01 should follow global default font update (got ${ws01FontAfterGlobal})`);
      const osc4ColorAfter = await page.evaluate(() => {
        const spans = [...document.querySelectorAll('.ws-cell[data-ws-session="ws01"] .xterm-rows span')];
        const hit = spans.find((sp) => (sp.textContent || "").includes("OSC4_COLOR_PROBE"));
        return hit ? getComputedStyle(hit).color : "";
      });
      assert.equal(osc4ColorAfter, "rgb(18, 171, 52)", `renderer refresh must preserve OSC 4 runtime color (got ${osc4ColorAfter})`);
      await control({ session: "ws01", writeLive: "FRESH_VISIBLE_POST_ZOOM_1234567890\r\n" });
      await page.waitForTimeout(150);
      await page.evaluate(() => {
        const s1 = document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-scroll');
        if (s1) {
          s1.scrollTop = Math.max(0, s1.scrollHeight - s1.clientHeight - 220);
          s1.dispatchEvent(new Event("scroll"));
        }
      });
      await page.waitForTimeout(200);
      const spacingCheck = await page.evaluate(() => {
        const cell = document.querySelector('.ws-cell[data-ws-session="ws01"]');
        const rowsEl = cell?.querySelector(".xterm-rows");
        const backdropEl = cell?.querySelector(".persea-unified-history");
        const parseLS = (el) => {
          if (!el) return 0;
          const v = Number.parseFloat(getComputedStyle(el).letterSpacing);
          return Number.isFinite(v) ? v : 0;
        };
        const inflatedSpans = rowsEl
          ? [...rowsEl.querySelectorAll("span")].filter((sp) => Math.abs(Number.parseFloat(sp.style.letterSpacing || "0") || 0) > 1.5).length
          : -1;
        return {
          rowsLS: parseLS(rowsEl),
          backdropLS: parseLS(backdropEl),
          inflatedSpans,
        };
      });
      assert.ok(Math.abs(spacingCheck.rowsLS) < 1.5, `returned .xterm-rows letterSpacing must be normal (${JSON.stringify(spacingCheck)})`);
      assert.ok(Math.abs(spacingCheck.backdropLS) < 1.5, `returned HistoryBackdrop letterSpacing must be normal (${JSON.stringify(spacingCheck)})`);
      assert.equal(spacingCheck.inflatedSpans, 0, `returned .xterm-rows must have zero inflated spans (${JSON.stringify(spacingCheck)})`);

      // 17d. Open FilePreviewDrawer holding focus must not have focus stolen when
      // a Cool Pool workspace switch finishes COMMIT while the operator is in the drawer!
      await page.locator('.ws-workspace-header button[aria-label="Files"], .ws-workspace-header button:has-text("Files")').first().click();
      await page.locator(".persea-file-drawer:not([hidden])").waitFor({ state: "visible" });
      await control({ session: "ws03", closeLive: "browser_liveness" });
      await waitFixture("BetaRel ws03 cooled", (data) =>
        data.attachments.filter((a) => a.session === "ws03" && a.live).length === 0, 5000);
      await control({ session: "ws03", holdPrepareMs: 300 });
      await page.locator(".ws-workspace-switcher__trigger").click();
      await page.locator('.ws-workspace-switcher__item[data-ws-workspace="BetaRel"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "BetaRel");
      await page.locator('.persea-file-drawer button[aria-label="Close file preview"]').focus();
      const focusedInDrawerBefore = await page.evaluate(() => {
        const drawer = document.querySelector(".persea-file-drawer");
        return Boolean(drawer && document.activeElement && drawer.contains(document.activeElement));
      });
      assert.equal(focusedInDrawerBefore, true, "drawer must hold focus before ws03 COMMIT");
      await waitFixture("BetaRel ws03 committed after drawer focus", (data) =>
        data.attachments.some((a) => a.session === "ws03" && a.live && a.committed), 8000);
      await page.waitForTimeout(150);
      const focusedInDrawerAfter = await page.evaluate(() => {
        const drawer = document.querySelector(".persea-file-drawer");
        return Boolean(drawer && document.activeElement && drawer.contains(document.activeElement));
      });
      assert.equal(focusedInDrawerAfter, true, "Cool Pool COMMIT must not steal keyboard focus from open FilePreviewDrawer");
      await control({ session: "ws03", holdPrepareMs: 0 });
      // After Cool Pool restore into BetaRel, ws03 must retain BetaRel's own
      // workspace-scoped font size rather than picking up the standalone 23px override.
      const ws03AfterPoolRestore = await page.evaluate(() => {
        const font = document.querySelector('.ws-cell[data-ws-session="ws03"] .persea-unified-terminal')?.dataset.fontBaseline;
        const rows = document.querySelector('.ws-cell[data-ws-session="ws03"] .xterm-rows');
        const renderedPx = rows ? Math.round(Number.parseFloat(getComputedStyle(rows).fontSize)) : null;
        const standaloneEntries = JSON.parse(localStorage.getItem("persea-terminal.font.sessions.v1") || "[]");
        const wsEntries = JSON.parse(localStorage.getItem("persea-terminal.font.workspaces.v1") || "[]");
        const standalone = standaloneEntries.find(([k]) => !String(k).startsWith("@ctx:"));
        const wsEntry = wsEntries.find(([k]) => String(k).startsWith("@ctx:ws%3A"));
        return { font, renderedPx, standalone, wsEntry };
      });
      assert.equal(ws03AfterPoolRestore.font, ws03LocalBeforeGlobal, `BetaRel ws03 must keep its workspace-scoped font across Cool Pool restore (${JSON.stringify(ws03AfterPoolRestore)})`);
      assert.equal(String(ws03AfterPoolRestore.renderedPx), ws03LocalBeforeGlobal, `BetaRel ws03 rendered .xterm-rows font must match workspace-scoped size (${JSON.stringify(ws03AfterPoolRestore)})`);
      assert.equal(ws03AfterPoolRestore.standalone?.[1], 23, `standalone font override must remain untouched by workspace zoom (${JSON.stringify(ws03AfterPoolRestore)})`);
      assert.ok(ws03AfterPoolRestore.wsEntry, `workspace font bucket must retain BetaRel entry (${JSON.stringify(ws03AfterPoolRestore)})`);

      assert.deepEqual(errors, [], `Workspace reliability regression errors: ${JSON.stringify(errors)}`);
      await context.close();
    }

    // 18. Workspace Quick Shell (ephemeral tmux overlay drawer):
    // non-disturbing overlay, source_binding CWD inheritance, Minimize keeps WS
    // live with visible header dot, Scrap destroys backend session with busy
    // 2-tap guard, natural shell exit auto-closes, and Keep promotes
    // into the workspace grid.
    {
      await control({
        reset: true,
        sessions: ["ws01", "ws02"],
        canCreateEphemeral: true,
        workspace: {
          name: "QuickLab",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws01"), leaf("ws02")] },
        },
      });
      await control({ session: "ws01", panePath: "/srv/active-repo" });
      const context = await browser.newContext(contextOptions({ viewport: { width: 1280, height: 800 } }));
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
      page.on("console", (msg) => {
        if (msg.type() === "error" && !/409 \(Conflict\)|status of 409|410 \(Gone\)|status of 410/.test(msg.text())) errors.push(`console.error: ${msg.text()}`);
      });

      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=QuickLab`, { waitUntil: "load" });
      await page.locator(".ws-landing__open").click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      const trigger = page.locator(".ws-workspace-quick-shell");
      await trigger.waitFor({ state: "visible" });

      // Wait for sibling pane initial font fit to settle (two equal consecutive reads)
      // before capturing baseline workspace geometry & font.
      await page.waitForFunction(() => {
        const el = document.querySelector('.ws-cell[data-ws-session="ws01"] .xterm-rows');
        if (!el) return false;
        const size = getComputedStyle(el).fontSize;
        const prev = window.__qsPrevFontSize;
        window.__qsPrevFontSize = size;
        return Boolean(size && prev === size);
      }, undefined, { polling: 150, timeout: 5000 });
      const beforeOpen = await page.evaluate(() => ({
        hostH: document.querySelector(".ws-layout-host")?.getBoundingClientRect().height ?? 0,
        ws01W: document.querySelector('.ws-cell[data-ws-session="ws01"]')?.getBoundingClientRect().width ?? 0,
        ws01Font: getComputedStyle(document.querySelector('.ws-cell[data-ws-session="ws01"] .xterm-rows')).fontSize,
        saveStateVisible: !document.querySelector(".ws-workspace-save-state")?.hidden,
      }));

      // Open Quick Shell via header button -> spawns ephemeral tmux session inheriting ws01 source_binding + path.
      await trigger.click();
      const drawer = page.locator(".persea-quick-shell");
      await drawer.waitFor({ state: "visible" });
      await page.waitForFunction(() => document.querySelector(".persea-quick-shell .xterm-rows")?.textContent?.includes("quick-shell"));

      const afterOpen = await page.evaluate(() => ({
        hostH: document.querySelector(".ws-layout-host")?.getBoundingClientRect().height ?? 0,
        ws01W: document.querySelector('.ws-cell[data-ws-session="ws01"]')?.getBoundingClientRect().width ?? 0,
        ws01Font: getComputedStyle(document.querySelector('.ws-cell[data-ws-session="ws01"] .xterm-rows')).fontSize,
        saveStateVisible: !document.querySelector(".ws-workspace-save-state")?.hidden,
        mountedInCell: document.querySelectorAll(".ws-cell .persea-quick-shell").length,
        tabLabelText: document.querySelector(".persea-quick-shell__tab-label")?.textContent || "",
        dock: document.querySelector(".persea-quick-shell")?.dataset.dock,
      }));
      assert.equal(afterOpen.hostH, beforeOpen.hostH, "Quick Shell overlay must not shrink workspace layout host");
      assert.equal(afterOpen.ws01W, beforeOpen.ws01W, "Quick Shell overlay must not resize workspace pane width");
      assert.equal(afterOpen.ws01Font, beforeOpen.ws01Font, "Quick Shell overlay must not refit sibling pane font");
      assert.equal(afterOpen.saveStateVisible, false, "Quick Shell must never dirty saved workspace layout");
      assert.equal(afterOpen.mountedInCell, 0, "Quick Shell drawer must mount top-layer on body, never inside .ws-cell");
      assert.equal(afterOpen.dock, "bottom", "Quick Shell should default to bottom dock");
      assert.ok(afterOpen.tabLabelText.includes("active-repo"), `Quick Shell tab should display inherited active-pane directory (got ${afterOpen.tabLabelText})`);

      const snap1 = await snap();
      assert.equal(snap1.ephemeralShells.length, 1, "fixture should hold 1 live ephemeral shell");
      assert.equal(snap1.ephemeralShells[0].liveAttachments, 1, "Quick Shell WebSocket must be live");
      assert.ok(snap1.ephemeralCreateLog[0].source_binding, "Quick Shell create must send active pane source_binding");

      // Minimize (_) keeps WebSocket live, hides drawer, and lights up live dot in header.
      await page.locator('.persea-quick-shell__btn--minimize').click();
      await drawer.waitFor({ state: "hidden" });
      const minimizedState = await page.evaluate(() => ({
        pressed: document.querySelector(".ws-workspace-quick-shell")?.getAttribute("aria-pressed"),
        liveAttr: document.querySelector(".ws-workspace-quick-shell")?.dataset.wsQuickShellLive,
        dotHidden: document.querySelector(".ws-workspace-quick-shell__dot")?.hidden,
      }));
      assert.equal(minimizedState.pressed, "false", "minimized trigger should report aria-pressed=false");
      assert.equal(minimizedState.liveAttr, "true", "minimized trigger must mark live shell");
      assert.equal(minimizedState.dotHidden, false, "minimized trigger must show visible amber live dot");
      const snapMin = await snap();
      assert.equal(snapMin.ephemeralShells.length, 1, "Minimize must never scrap the ephemeral shell");
      assert.equal(snapMin.ephemeralShells[0].liveAttachments, 1, "Minimize must keep ephemeral WebSocket live");

      // Clicking header trigger restores drawer at 0ms without creating a second shell.
      await trigger.click();
      await drawer.waitFor({ state: "visible" });
      assert.equal((await snap()).ephemeralCreateLog.length, 1, "Restoring minimized Quick Shell must not create a second shell");

      const clickDock = async (targetPage, targetDock) => {
        const inlineBtn = targetPage.locator(`.persea-quick-shell__docks .persea-quick-shell__btn--dock[data-dock-target="${targetDock}"]`);
        if (await inlineBtn.isVisible().catch(() => false)) {
          await inlineBtn.click();
          return;
        }
        await targetPage.locator(".persea-quick-shell__btn--layout").click();
        const menuBtn = targetPage.locator(`.persea-quick-shell__layout-menu .persea-quick-shell__btn--dock[data-dock-target="${targetDock}"]`);
        await menuBtn.waitFor({ state: "visible", timeout: 3000 });
        await menuBtn.click();
      };
      const clickPreset = async (targetPage, pct) => {
        const inlineBtn = targetPage.locator(`.persea-quick-shell__presets .persea-quick-shell__btn--preset[data-size-pct="${pct}"]`);
        if (await inlineBtn.isVisible().catch(() => false)) {
          await inlineBtn.click();
          return;
        }
        await targetPage.locator(".persea-quick-shell__btn--layout").click();
        const menuBtn = targetPage.locator(`.persea-quick-shell__layout-menu .persea-quick-shell__btn--preset[data-size-pct="${pct}"]`);
        await menuBtn.waitFor({ state: "visible", timeout: 3000 });
        await menuBtn.click();
      };

      // Symmetrical 4-side docking (left, top, right, bottom) persists preference and aligns cleanly.
      const headerBottom = await page.evaluate(() => Math.round(document.querySelector(".ws-workspace-header")?.getBoundingClientRect().bottom ?? 0));
      assert.ok(headerBottom > 0, `workspace header must have non-zero bottom (${headerBottom})`);
      for (const targetDock of ["top", "left", "right", "bottom"]) {
        await clickDock(page, targetDock);
        assert.equal(await drawer.getAttribute("data-dock"), targetDock, `dock button must dock Quick Shell to ${targetDock}`);
        await page.waitForFunction(() => {
          const el = document.querySelector(".persea-quick-shell");
          return Boolean(el && getComputedStyle(el).transform === "none" && el.getAnimations().length === 0);
        });
        const dockCheck = await page.evaluate((expected) => {
          const el = document.querySelector(".persea-quick-shell");
          const rect = el?.getBoundingClientRect();
          const buttons = Array.from(document.querySelectorAll(".persea-quick-shell__btn--dock")).map((b) => ({
            target: b.getAttribute("data-dock-target"),
            pressed: b.getAttribute("aria-pressed"),
          }));
          const prefs = JSON.parse(localStorage.getItem("persea-quick-shell-prefs-v1") || "{}");
          return {
            rect: rect ? { top: Math.round(rect.top), left: Math.round(rect.left), right: Math.round(rect.right), bottom: Math.round(rect.bottom) } : null,
            buttons,
            prefs,
          };
        }, targetDock);
        assert.equal(dockCheck.prefs.dock, targetDock, `dock ${targetDock} must persist in localStorage`);
        for (const b of dockCheck.buttons) {
          assert.equal(b.pressed, String(b.target === targetDock), `dock button ${b.target} aria-pressed when docked ${targetDock}`);
        }
        assert.ok(dockCheck.rect, `dock ${targetDock} must have non-null bounding rect`);
        if (targetDock === "top") {
          assert.ok(Math.abs(dockCheck.rect.top - headerBottom) <= 2, `top dock must anchor below workspace header (top=${dockCheck.rect.top}, headerBottom=${headerBottom})`);
        } else if (targetDock === "bottom") {
          assert.ok(Math.abs(dockCheck.rect.bottom - 800) <= 2, `bottom dock must anchor to viewport bottom (${JSON.stringify(dockCheck.rect)})`);
        } else if (targetDock === "left") {
          assert.ok(dockCheck.rect.left <= 1, `left dock must anchor to viewport left (${JSON.stringify(dockCheck.rect)})`);
        } else if (targetDock === "right") {
          assert.ok(Math.abs(dockCheck.rect.right - 1280) <= 2, `right dock must anchor to viewport right (${JSON.stringify(dockCheck.rect)})`);
        }
      }

      // Short-viewport cursor scroll regression: when Quick Shell is shrunk shorter than
      // tmux's live screen and the cursor is near the top, typing MUST keep the cursor in view
      // instead of jumping down to blank trailing rows at maximumTop.
      {
        const ephemName = (await snap()).ephemeralShells[0].name;
        await page.setViewportSize({ width: 1280, height: 500 });
        await clickPreset(page, 35);
        await page.waitForTimeout(160);
        const beforeTypeScroll = await page.evaluate(() => {
          const vp = document.querySelector(".persea-quick-shell .persea-unified-scroll");
          return vp ? {
            scrollTop: Math.round(vp.scrollTop),
            maxTop: Math.round(Math.max(0, vp.scrollHeight - vp.clientHeight)),
            clientHeight: Math.round(vp.clientHeight),
            scrollHeight: Math.round(vp.scrollHeight),
          } : null;
        });
        assert.ok(beforeTypeScroll && beforeTypeScroll.maxTop > 40, `shrunk Quick Shell should overflow vertically to test short-viewport scroll (${JSON.stringify(beforeTypeScroll)})`);
        assert.ok(beforeTypeScroll.scrollTop <= 2, `fresh short Quick Shell should show top prompt, not blank bottom rows (${JSON.stringify(beforeTypeScroll)})`);

        await page.locator(".persea-quick-shell .xterm-helper-textarea").focus();
        await page.keyboard.type("echo ok");
        await page.waitForTimeout(120);
        const afterTypeScroll = await page.evaluate(() => {
          const vp = document.querySelector(".persea-quick-shell .persea-unified-scroll");
          return vp ? { scrollTop: Math.round(vp.scrollTop), maxTop: Math.round(Math.max(0, vp.scrollHeight - vp.clientHeight)) } : null;
        });
        assert.ok(afterTypeScroll && afterTypeScroll.scrollTop <= 2, `typing while cursor is at top of short Quick Shell must NOT scroll cursor off top (${JSON.stringify(afterTypeScroll)})`);

        // Filling 40 lines advances cursor past viewport height -> tracks smoothly down to bottom.
        const fortyLines = Array.from({ length: 40 }, (_, i) => `qs-line-${i + 1}\r\n`).join("");
        await control({ session: ephemName, writeLive: fortyLines });
        await page.waitForFunction(() => {
          const vp = document.querySelector(".persea-quick-shell .persea-unified-scroll");
          if (!vp) return false;
          const maxTop = Math.max(0, vp.scrollHeight - vp.clientHeight);
          return maxTop > 100 && vp.scrollTop >= maxTop - 4;
        }, undefined, { timeout: 5000 });

        // Simulated `clear` with scrollback present: cursor returns to row 0 of live screen;
        // typing keeps scrollTop pinned at liveScreenTop (well above blank maximumTop).
        await control({ session: ephemName, writeLive: "\x1b[2J\x1b[Hprompt> " });
        await page.waitForTimeout(120);
        await page.keyboard.type("ls");
        await page.waitForTimeout(120);
        const afterClearScroll = await page.evaluate(() => {
          const vp = document.querySelector(".persea-quick-shell .persea-unified-scroll");
          return vp ? { scrollTop: Math.round(vp.scrollTop), maxTop: Math.round(Math.max(0, vp.scrollHeight - vp.clientHeight)) } : null;
        });
        assert.ok(
          afterClearScroll && afterClearScroll.scrollTop > 20 && afterClearScroll.scrollTop < afterClearScroll.maxTop - 30,
          `typing after clear in short Quick Shell with scrollback must anchor at liveScreenTop, not blank tail (${JSON.stringify(afterClearScroll)})`,
        );

        await page.setViewportSize({ width: 1280, height: 800 });
        await clickDock(page, "right");
        await page.waitForTimeout(100);
      }

      // Light theme (rose-pine-dawn) must style Quick Shell chrome in warm light tones,
      // not remain stuck on dark chrome.
      const themeColors = await page.evaluate(() => {
        const surface = document.querySelector(".persea-quick-shell__surface");
        const darkBg = surface ? getComputedStyle(surface).backgroundColor : "";
        const { wsTheme, perseaTheme } = document.body.dataset;
        document.body.dataset.wsTheme = "rose-pine-dawn";
        document.body.dataset.perseaTheme = "rose-pine-dawn";
        const lightBg = surface ? getComputedStyle(surface).backgroundColor : "";
        if (wsTheme === undefined) delete document.body.dataset.wsTheme;
        else document.body.dataset.wsTheme = wsTheme;
        if (perseaTheme === undefined) delete document.body.dataset.perseaTheme;
        else document.body.dataset.perseaTheme = perseaTheme;
        return { darkBg, lightBg };
      });
      assert.notEqual(themeColors.lightBg, themeColors.darkBg, `rose-pine-dawn must change Quick Shell surface color (${JSON.stringify(themeColors)})`);
      assert.equal(themeColors.lightBg, "rgb(250, 244, 237)", `rose-pine-dawn should render warm dawn background (${JSON.stringify(themeColors)})`);

      // Narrow viewport (320px) right-dock and left-dock must clamp to viewport without horizontal overflow,
      // switch to compact Layout popover, and keep every visible header button on one single row with zero clipping.
      await page.setViewportSize({ width: 320, height: 640 });
      await page.waitForTimeout(100);
      for (const sideDock of ["right", "left"]) {
        await clickDock(page, sideDock);
        await page.waitForTimeout(80);
        const narrowCheck = await page.evaluate(() => {
          const el = document.querySelector(".persea-quick-shell");
          const r = el?.getBoundingClientRect();
          const buttons = Array.from(document.querySelectorAll(".persea-quick-shell__header button"))
            .filter((b) => b.getClientRects().length > 0)
            .map((b) => {
              const br = b.getBoundingClientRect();
              return { label: b.getAttribute("aria-label") || b.textContent, left: Math.round(br.left), right: Math.round(br.right), top: Math.round(br.top), bottom: Math.round(br.bottom) };
            });
          return {
            rect: r ? { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width) } : null,
            layoutBtnVisible: (document.querySelector(".persea-quick-shell__btn--layout")?.getClientRects().length ?? 0) > 0,
            buttons,
          };
        });
        assert.equal(narrowCheck.layoutBtnVisible, true, `narrow 320px ${sideDock}-dock must use compact Layout popover button`);
        assert.ok(narrowCheck.rect && narrowCheck.rect.left >= 0 && narrowCheck.rect.right <= 321 && narrowCheck.rect.width <= 320, `narrow 320px ${sideDock}-dock must not overflow (${JSON.stringify(narrowCheck.rect)})`);
        const maxTop = Math.max(...narrowCheck.buttons.map((b) => b.top));
        const minBottom = Math.min(...narrowCheck.buttons.map((b) => b.bottom));
        assert.ok(maxTop < minBottom, `narrow 320px ${sideDock}-dock header must stay on one single row (${JSON.stringify(narrowCheck.buttons)})`);
        for (const btn of narrowCheck.buttons) {
          assert.ok(btn.left >= narrowCheck.rect.left - 1 && btn.right <= narrowCheck.rect.right + 1, `narrow 320px ${sideDock}-dock header button "${btn.label}" clipped (${JSON.stringify(btn)} vs ${JSON.stringify(narrowCheck.rect)})`);
        }
      }
      await clickDock(page, "bottom");
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.waitForTimeout(100);

      // P1-5: Open-but-unfocused Quick Shell MUST NOT steal focus from a workspace pane on reconnect,
      // and P1-1: transient /api/ephemeral-shells realm fault MUST NOT close the drawer as "Quick shell ended".
      await page.locator('.ws-cell[data-ws-session="ws01"] .xterm-helper-textarea').focus();
      await page.waitForTimeout(50);
      const ws01FocusedBeforeFault = await page.evaluate(() => Boolean(document.querySelector('.ws-cell[data-ws-session="ws01"]')?.contains(document.activeElement)));
      assert.equal(ws01FocusedBeforeFault, true, "ws01 must hold focus before Quick Shell transient fault");

      await control({ ephemeralListFault: true, dropEphemeralSocket: true });
      await page.waitForTimeout(450);
      assert.equal(await drawer.isVisible(), true, "transient broker fault must NEVER close the Quick Shell drawer");
      assert.equal((await snap()).ephemeralShells.length, 1, "transient broker fault must preserve ephemeral shell");

      await control({ ephemeralListFault: false });
      await waitFixture("Quick Shell reconnected after transient fault", (data) =>
        data.ephemeralShells.length === 1 && data.ephemeralShells[0].liveAttachments === 1, 8000);
      await page.waitForTimeout(150);
      const ws01StillFocusedAfterReconnect = await page.evaluate(() => Boolean(document.querySelector('.ws-cell[data-ws-session="ws01"]')?.contains(document.activeElement)));
      assert.equal(ws01StillFocusedAfterReconnect, true, "Quick Shell reconnect while unfocused must NOT steal focus from workspace pane ws01");

      // Chord Alt+Shift+F6 then T while Quick Shell is open-but-unfocused MUST focus it
      // instead of minimizing; pressing chord T again while focused minimizes it.
      await page.keyboard.press("Alt+Shift+F6");
      await page.keyboard.press("t");
      await page.waitForTimeout(80);
      assert.equal(await drawer.isVisible(), true, "chord T on open-but-unfocused Quick Shell should keep drawer open");
      const drawerFocusedByChord = await page.evaluate(() => Boolean(document.querySelector(".persea-quick-shell")?.contains(document.activeElement)));
      assert.equal(drawerFocusedByChord, true, "chord T on open-but-unfocused Quick Shell should focus the drawer");
      await page.keyboard.press("Alt+Shift+F6");
      await page.keyboard.press("t");
      await drawer.waitFor({ state: "hidden" });

      // Persistent server-truthful lazy discovery across reload AND brand-new browser contexts:
      // Reloading MUST discover live shells with ZERO minted handles and ZERO WebSocket attachments
      // on mount (preventing multi-tab/cross-device lease stealing), light up the amber dot immediately,
      // and attach lazily only when the operator opens the drawer!
      const mintedBeforeReload = (await snap()).counters.ephemeralHandlesMinted;
      await page.reload({ waitUntil: "load" });
      if (await page.locator(".ws-landing__open").isVisible().catch(() => false)) {
        await page.locator(".ws-landing__open").click();
      }
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      await page.waitForFunction(() => document.querySelector(".ws-workspace-quick-shell")?.dataset.wsQuickShellLive === "true", undefined, { timeout: 5000 });
      await page.waitForTimeout(150);
      const afterReloadSnap = await snap();
      assert.equal(afterReloadSnap.ephemeralShells.length, 1, "reloaded page must see surviving persistent shell");
      assert.equal(afterReloadSnap.ephemeralShells[0].liveAttachments, 0, "lazy discovery on reload must open ZERO Quick Shell WebSockets on mount");
      assert.equal(afterReloadSnap.counters.ephemeralHandlesMinted, mintedBeforeReload, "discovery header must mint ZERO handles on mount");
      assert.equal(await drawer.isVisible(), false, "reloaded Quick Shell should stay unobtrusively minimized until clicked");
      const reloadedTrigger = await page.evaluate(() => ({
        liveAttr: document.querySelector(".ws-workspace-quick-shell")?.dataset.wsQuickShellLive,
        dotHidden: document.querySelector(".ws-workspace-quick-shell__dot")?.hidden,
      }));
      assert.equal(reloadedTrigger.liveAttr, "true", "reloaded live Quick Shell must mark header trigger live");
      assert.equal(reloadedTrigger.dotHidden, false, "reloaded live Quick Shell must show live dot");

      // Clicking trigger lazily attaches the exact surviving shell (zero duplicate created).
      await trigger.click();
      await drawer.waitFor({ state: "visible" });
      await waitFixture("lazy attach on trigger click", (data) =>
        data.ephemeralShells.length === 1 && data.ephemeralShells[0].liveAttachments === 1, 8000);
      assert.equal((await snap()).ephemeralCreateLog.length, 1, "resuming discovered shell must not create a duplicate");

      // Cross-device / fresh browser context persistence + ZERO lease stealing:
      // Opening a brand-new context (empty sessionStorage & localStorage) while Tab A holds the
      // Quick Shell lease MUST immediately discover the shell (amber dot) with 0 extra WebSockets
      // and NEVER steal Tab A's active lease!
      {
        const freshCtx = await browser.newContext(contextOptions({ viewport: { width: 1280, height: 800 } }));
        const freshPage = await freshCtx.newPage();
        const freshMintedBefore = (await snap()).counters.ephemeralHandlesMinted;
        await freshPage.goto(`${fixture.origin}/workspace?engine=unified-dev#name=QuickLab`, { waitUntil: "load" });
        if (await freshPage.locator(".ws-landing__open").isVisible().catch(() => false)) {
          await freshPage.locator(".ws-landing__open").click();
        }
        await freshPage.waitForFunction(() => document.querySelector(".ws-workspace-quick-shell")?.dataset.wsQuickShellLive === "true", undefined, { timeout: 8000 });
        await freshPage.waitForTimeout(150);
        const freshSnap = await snap();
        assert.equal(freshSnap.ephemeralShells[0].liveAttachments, 1, "second fresh browser context must NOT open a background Quick Shell WebSocket or steal Tab A's lease");
        assert.equal(freshSnap.counters.ephemeralHandlesMinted, freshMintedBefore, "fresh context discovery must mint ZERO handles");
        await freshCtx.close();
      }

      // P1-A: Reloading during a transient list fault MUST NOT auto-create a duplicate when
      // opened during the fault, and MUST auto-discover the existing shell once the fault clears!
      await control({ ephemeralListFault: true });
      await page.reload({ waitUntil: "load" });
      if (await page.locator(".ws-landing__open").isVisible().catch(() => false)) {
        await page.locator(".ws-landing__open").click();
      }
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      await page.waitForTimeout(250);
      assert.equal((await snap()).ephemeralShells[0].liveAttachments, 0, "during reload list fault no Quick Shell attaches");
      await trigger.click();
      await drawer.waitFor({ state: "visible" });
      await page.locator(".persea-quick-shell__empty").waitFor({ state: "visible", timeout: 5000 });
      assert.equal((await snap()).ephemeralCreateLog.length, 1, "opening during a list fault must NEVER silently create a duplicate shell");
      await page.locator(".persea-quick-shell__btn--minimize").click();
      await drawer.waitFor({ state: "hidden" });
      await control({ ephemeralListFault: false });
      await page.waitForFunction(() => document.querySelector(".ws-workspace-quick-shell")?.dataset.wsQuickShellLive === "true", undefined, { timeout: 8000 });
      assert.equal((await snap()).ephemeralCreateLog.length, 1, "reload fault recovery must discover existing shell, never create a duplicate");
      await trigger.click();
      await drawer.waitFor({ state: "visible" });
      await waitFixture("reattached existing shell after fault cleared", (data) =>
        data.ephemeralShells.length === 1 && data.ephemeralShells[0].liveAttachments === 1, 8000);
      await page.waitForFunction(() => {
        const el = document.querySelector(".persea-quick-shell");
        return Boolean(el && getComputedStyle(el).transform === "none" && el.getAnimations().length === 0);
      });

      // Harmonized 1 -> 2 -> 1 chrome invariants & multi-shell lifecycle:
      // Single-shell and multi-shell states MUST share one always-present tab strip with ZERO
      // teleporting controls, ZERO header height jump, ZERO terminal reflow, and provisional tab reuse!
      {
        const singleChrome = await page.evaluate(() => {
          const header = document.querySelector(".persea-quick-shell__header");
          const body = document.querySelector(".persea-quick-shell__body");
          const tabs = Array.from(document.querySelectorAll('.persea-quick-shell__tablist button[role="tab"]'));
          const newBtn = document.querySelector(".persea-quick-shell__btn--new");
          const keepBtn = document.querySelector(".persea-quick-shell__btn--keep");
          const minBtn = document.querySelector(".persea-quick-shell__btn--minimize");
          const hr = header.getBoundingClientRect();
          const br = body.getBoundingClientRect();
          const nr = newBtn.getBoundingClientRect();
          const kr = keepBtn.getBoundingClientRect();
          const mr = minBtn.getBoundingClientRect();
          // Watch header for any hidden attribute flips outside __tablist across 1 -> 2!
          window.__qsHiddenMutations = [];
          const tablist = document.querySelector(".persea-quick-shell__tablist");
          window.__qsObserver = new MutationObserver((muts) => {
            for (const m of muts) {
              if (m.attributeName === "hidden" && !tablist.contains(m.target)) {
                window.__qsHiddenMutations.push(m.target.className || m.target.tagName);
              }
            }
          });
          window.__qsObserver.observe(header, { subtree: true, attributes: true, attributeFilter: ["hidden"] });
          return {
            hasOldTabsRow: Boolean(document.querySelector(".persea-quick-shell__tabs-row")),
            hasOldHeaderScrap: Boolean(document.querySelector(".persea-quick-shell__btn--scrap")),
            tabCount: tabs.length,
            tab1Label: document.querySelector(".persea-quick-shell__tab-label")?.textContent || "",
            controlsLinked: tabs.every((t) => {
              const id = t.getAttribute("aria-controls");
              const pane = id ? document.getElementById(id) : null;
              return Boolean(pane && pane.getAttribute("aria-labelledby") === t.id);
            }),
            countHidden: document.querySelector(".ws-workspace-quick-shell__count")?.hidden,
            headerHeight: Math.round(hr.height),
            bodyTop: Math.round(br.top),
            newTop: Math.round(nr.top),
            keepRect: { left: Math.round(kr.left), top: Math.round(kr.top), width: Math.round(kr.width) },
            minRect: { left: Math.round(mr.left), top: Math.round(mr.top), width: Math.round(mr.width) },
          };
        });
        assert.equal(singleChrome.hasOldTabsRow, false, "harmonized chrome must not render a separate pop-in tabs-row");
        assert.equal(singleChrome.hasOldHeaderScrap, false, "harmonized chrome must not render a duplicate header × button");
        assert.equal(singleChrome.tabCount, 1, "single Quick Shell must render in the always-present tablist at N=1");
        assert.equal(singleChrome.controlsLinked, true, "N=1 tab must wire aria-controls and aria-labelledby to its tabpanel");
        assert.equal(singleChrome.countHidden, true, "single Quick Shell must keep header count badge hidden");

        // Hold POST briefly so we can assert provisional Starting… tab appears and its exact DOM node is reused!
        await control({ holdEphemeralCreateMs: 140 });
        await page.locator(".persea-quick-shell__btn--new").click();
        await page.waitForFunction(() => {
          const items = document.querySelectorAll(".persea-quick-shell__tab-item");
          if (items.length === 2 && items[1].dataset.state === "starting") {
            window.__qsProvisionalTab = items[1];
            return true;
          }
          return false;
        }, undefined, { timeout: 5000 });
        await control({ holdEphemeralCreateMs: 0 });
        await waitFixture("second ephemeral shell attached", (data) =>
          data.ephemeralShells.length === 2 && data.ephemeralShells.every((s) => s.liveAttachments === 1), 8000);
        await page.waitForFunction(() => document.querySelectorAll('.persea-quick-shell__tab-item[data-state="live"]').length === 2, undefined, { timeout: 5000 });

        const multiSnap = await snap();
        const shell1 = multiSnap.ephemeralShells[0];
        const shell2 = multiSnap.ephemeralShells[1];
        await page.waitForFunction((name) => {
          const visiblePane = document.querySelector(".persea-quick-shell__pane:not([hidden])");
          return Boolean(visiblePane?.textContent?.includes(`fixture-live ${name}`));
        }, shell2.name, { timeout: 8000 });
        await control({ session: shell1.name, writeLive: "\r\nTAB_ONE_MARKER\r\n" });
        await control({ session: shell2.name, writeLive: "\r\nTAB_TWO_MARKER\r\n" });
        await page.waitForFunction(() => {
          const visiblePane = document.querySelector(".persea-quick-shell__pane:not([hidden])");
          return Boolean(visiblePane?.textContent?.includes("TAB_TWO_MARKER"));
        }, undefined, { timeout: 5000 });

        const multiChrome = await page.evaluate(() => {
          window.__qsObserver?.disconnect();
          const header = document.querySelector(".persea-quick-shell__header");
          const body = document.querySelector(".persea-quick-shell__body");
          const tabs = Array.from(document.querySelectorAll('.persea-quick-shell__tablist button[role="tab"]'));
          const items = Array.from(document.querySelectorAll(".persea-quick-shell__tab-item"));
          const newBtn = document.querySelector(".persea-quick-shell__btn--new");
          const keepBtn = document.querySelector(".persea-quick-shell__btn--keep");
          const minBtn = document.querySelector(".persea-quick-shell__btn--minimize");
          const hr = header.getBoundingClientRect();
          const br = body.getBoundingClientRect();
          const nr = newBtn.getBoundingClientRect();
          const kr = keepBtn.getBoundingClientRect();
          const mr = minBtn.getBoundingClientRect();
          return {
            provisionalReused: items[1] === window.__qsProvisionalTab,
            hiddenMutations: window.__qsHiddenMutations,
            tab1Label: items[0]?.querySelector(".persea-quick-shell__tab-label")?.textContent || "",
            headerHeight: Math.round(hr.height),
            bodyTop: Math.round(br.top),
            newTop: Math.round(nr.top),
            keepRect: { left: Math.round(kr.left), top: Math.round(kr.top), width: Math.round(kr.width) },
            minRect: { left: Math.round(mr.left), top: Math.round(mr.top), width: Math.round(mr.width) },
            countHidden: document.querySelector(".ws-workspace-quick-shell__count")?.hidden,
            countText: document.querySelector(".ws-workspace-quick-shell__count")?.textContent,
            selected: tabs.map((t) => t.getAttribute("aria-selected")),
            controlsLinked: tabs.every((t) => {
              const id = t.getAttribute("aria-controls");
              const pane = id ? document.getElementById(id) : null;
              return Boolean(pane && pane.getAttribute("aria-labelledby") === t.id);
            }),
          };
        });
        assert.equal(multiChrome.provisionalReused, true, "provisional Starting… tab DOM node must be reused in place when shell starts");
        assert.deepEqual(multiChrome.hiddenMutations, [], `1 -> 2 transition must NOT toggle hidden on any header control outside __tablist (${JSON.stringify(multiChrome.hiddenMutations)})`);
        assert.equal(multiChrome.headerHeight, singleChrome.headerHeight, `1 -> 2 transition must keep header height identical (${singleChrome.headerHeight} vs ${multiChrome.headerHeight})`);
        assert.equal(multiChrome.bodyTop, singleChrome.bodyTop, `1 -> 2 transition must keep body top edge identical (${singleChrome.bodyTop} vs ${multiChrome.bodyTop})`);
        assert.equal(multiChrome.newTop, singleChrome.newTop, "1 -> 2 transition must keep + on the exact same row");
        assert.deepEqual(multiChrome.keepRect, singleChrome.keepRect, "1 -> 2 transition must keep Keep button position identical");
        assert.deepEqual(multiChrome.minRect, singleChrome.minRect, "1 -> 2 transition must keep Minimize button position identical");
        assert.equal(multiChrome.tab1Label, singleChrome.tab1Label, "adding a 2nd shell must not change existing Tab 1 label");
        assert.equal(multiChrome.countHidden, false, "workspace header trigger must show shell count badge");
        assert.equal(multiChrome.countText, "2", "workspace header count badge must display 2");
        assert.deepEqual(multiChrome.selected, ["false", "true"], "newly created 2nd shell must be active tab");
        assert.equal(multiChrome.controlsLinked, true, "every tab must wire aria-controls and aria-labelledby to its tabpanel");

        // Overlay Keep bar names active shell index AND never shrinks/reflows the terminal viewport!
        const scrollHeightBeforeKeep = await page.evaluate(() =>
          Math.round(document.querySelector(".persea-quick-shell__pane:not([hidden]) .persea-unified-scroll")?.getBoundingClientRect().height ?? 0),
        );
        await page.locator(".persea-quick-shell__btn--keep").click();
        assert.match(await page.locator(".persea-quick-shell__keep-title").textContent(), /^Keep 2 \u00b7 /, "Keep bar must name active shell index");
        const scrollHeightWithKeep = await page.evaluate(() =>
          Math.round(document.querySelector(".persea-quick-shell__pane:not([hidden]) .persea-unified-scroll")?.getBoundingClientRect().height ?? 0),
        );
        assert.equal(scrollHeightWithKeep, scrollHeightBeforeKeep, "overlay Keep bar must NOT shrink or reflow live terminal");
        await page.locator('form.persea-quick-shell__bar button:has-text("Cancel")').click();

        // Top-layer toast renders inside open Quick Shell on at_capacity error.
        await control({ ephemeralCreateError: "at_capacity" });
        await page.locator(".persea-quick-shell__btn--new").click();
        await page.waitForFunction(() => {
          const toast = document.querySelector(".persea-quick-shell__pane:not([hidden]) .persea-unified-toast");
          return Boolean(toast && !toast.hidden && /limit/i.test(toast.textContent || ""));
        }, undefined, { timeout: 5000 });
        await control({ ephemeralCreateError: "" });
        await page.locator(".persea-quick-shell__btn--minimize").click();
        await drawer.waitFor({ state: "hidden" });
        await trigger.click();
        await drawer.waitFor({ state: "visible" });

        // Switch to Tab 1 by click, verify scrollback reading position survives BOTH tab switching AND Minimize/Restore!
        await page.locator('.persea-quick-shell__tablist button[role="tab"]').nth(0).click();
        await page.waitForFunction(() => {
          const visiblePane = document.querySelector(".persea-quick-shell__pane:not([hidden])");
          return Boolean(visiblePane?.textContent?.includes("TAB_ONE_MARKER"));
        }, undefined, { timeout: 5000 });
        const eightyLines = Array.from({ length: 80 }, (_, i) => `sb-row-${String(i + 1).padStart(2, "0")}\r\n`).join("");
        await control({ session: shell1.name, writeLive: eightyLines });
        await page.waitForFunction(() => {
          const vp = document.querySelector(".persea-quick-shell__pane:not([hidden]) .persea-unified-scroll");
          return Boolean(vp && (vp.scrollHeight - vp.clientHeight) > 250);
        }, undefined, { timeout: 5000 });
        const parkedScrollTop = await page.evaluate(() => {
          const vp = document.querySelector(".persea-quick-shell__pane:not([hidden]) .persea-unified-scroll");
          const target = Math.round((vp.scrollHeight - vp.clientHeight) * 0.45);
          vp.scrollTop = target;
          return Math.round(vp.scrollTop);
        });
        await page.waitForTimeout(100);
        // Scrollback history backdrop MUST NOT inherit poisoned ~cellWidth letter-spacing
        // from xterm DomRenderer opening inside display:none.
        const spacingBeforeReload = await page.evaluate(() => {
          const pane = document.querySelector(".persea-quick-shell__pane:not([hidden])");
          const rows = pane?.querySelector(".xterm-rows");
          const history = pane?.querySelector(".persea-unified-history");
          const parsePx = (v) => (!v || v === "normal" ? 0 : Number.parseFloat(v));
          return {
            rowsRaw: rows ? getComputedStyle(rows).letterSpacing : "",
            rowsPx: rows ? parsePx(getComputedStyle(rows).letterSpacing) : NaN,
            historyHidden: history ? history.hidden : true,
            historyRaw: history ? getComputedStyle(history).letterSpacing : "",
            historyPx: history ? parsePx(getComputedStyle(history).letterSpacing) : NaN,
          };
        });
        assert.equal(spacingBeforeReload.historyHidden, false, "scrollback history backdrop should be visible when scrolled up");
        assert.ok(Math.abs(spacingBeforeReload.rowsPx) < 2, `Quick Shell .xterm-rows must not carry poisoned letter-spacing (${JSON.stringify(spacingBeforeReload)})`);
        assert.ok(Math.abs(spacingBeforeReload.historyPx) < 2, `Quick Shell scrollback history must not carry poisoned letter-spacing (${JSON.stringify(spacingBeforeReload)})`);
        // Switch away to Tab 2 via ArrowRight, then back to Tab 1 -> Tab 1 scrollTop MUST be preserved!
        await page.locator('.persea-quick-shell__tablist button[role="tab"]').nth(0).focus();
        await page.keyboard.press("ArrowRight");
        const afterArrow = await page.evaluate(() => {
          const tabs = Array.from(document.querySelectorAll('.persea-quick-shell__tablist button[role="tab"]'));
          const visiblePane = document.querySelector(".persea-quick-shell__pane:not([hidden])");
          return {
            selected: tabs.map((t) => t.getAttribute("aria-selected")),
            activeElMatchesTab2: document.activeElement === tabs[1],
            visibleShellIdMatchesTab2: visiblePane?.getAttribute("data-shell-id") === tabs[1]?.getAttribute("data-shell-id"),
          };
        });
        assert.deepEqual(afterArrow.selected, ["false", "true"], "ArrowRight must select Tab 2");
        assert.equal(afterArrow.activeElMatchesTab2, true, "ArrowRight must keep keyboard focus on freshly selected Tab 2");
        assert.equal(afterArrow.visibleShellIdMatchesTab2, true, "Tab 2 panel must be shown after ArrowRight");
        await page.waitForFunction(() => {
          const visiblePane = document.querySelector(".persea-quick-shell__pane:not([hidden])");
          return Boolean(visiblePane?.textContent?.includes("TAB_TWO_MARKER"));
        }, undefined, { timeout: 5000 });
        await page.locator('.persea-quick-shell__tablist button[role="tab"]').nth(0).click();
        await page.waitForTimeout(120);
        const scrollAfterTabSwitch = await page.evaluate(() => {
          const vp = document.querySelector(".persea-quick-shell__pane:not([hidden]) .persea-unified-scroll");
          return vp ? Math.round(vp.scrollTop) : -1;
        });
        assert.ok(
          Math.abs(scrollAfterTabSwitch - parkedScrollTop) <= 6,
          `switching Quick Shell tabs must preserve scrollback reading position (parked=${parkedScrollTop}, after=${scrollAfterTabSwitch})`,
        );
        // Minimize & restore -> Tab 1 scrollTop MUST STILL be preserved!
        await page.locator(".persea-quick-shell__btn--minimize").click();
        await drawer.waitFor({ state: "hidden" });
        await trigger.click();
        await drawer.waitFor({ state: "visible" });
        await page.waitForTimeout(120);
        const scrollAfterMinimize = await page.evaluate(() => {
          const vp = document.querySelector(".persea-quick-shell__pane:not([hidden]) .persea-unified-scroll");
          return vp ? Math.round(vp.scrollTop) : -1;
        });
        assert.ok(
          Math.abs(scrollAfterMinimize - parkedScrollTop) <= 6,
          `Minimize/Restore Quick Shell must preserve scrollback reading position (parked=${parkedScrollTop}, after=${scrollAfterMinimize})`,
        );
        // Return to Tab 2 before reload check.
        await page.locator('.persea-quick-shell__tablist button[role="tab"]').nth(1).click();
        await page.waitForTimeout(80);

        // Reload while 2 shells are live -> BOTH discovered with ZERO mount WebSockets;
        // opening drawer lazily attaches ONLY active Tab 2, leaving Tab 1 dormant until selected!
        await page.reload({ waitUntil: "load" });
        if (await page.locator(".ws-landing__open").isVisible().catch(() => false)) {
          await page.locator(".ws-landing__open").click();
        }
        await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
        await page.waitForFunction(() => document.querySelector(".ws-workspace-quick-shell__count")?.textContent === "2", undefined, { timeout: 8000 });
        assert.equal(await drawer.isVisible(), false, "reloaded multi-shell drawer starts minimized");
        assert.equal((await snap()).ephemeralShells.every((s) => s.liveAttachments === 0), true, "reloaded multi-shell must open ZERO WebSockets before user opens drawer");
        await trigger.click();
        await drawer.waitFor({ state: "visible" });
        assert.equal(await page.locator('.persea-quick-shell__tablist button[role="tab"]').count(), 2, "both tabs restored after reload");
        await waitFixture("only active Tab 2 lazily attached on open", (data) => {
          const s1 = data.ephemeralShells.find((s) => s.name === shell1.name);
          const s2 = data.ephemeralShells.find((s) => s.name === shell2.name);
          return Boolean(s1 && s2 && s1.liveAttachments === 0 && s2.liveAttachments === 1);
        }, 8000);

        // v0.1.75 hardening checks:
        // (a) Backspace on focused tab is a complete no-op; Delete routes through inline confirm bar!
        await page.locator('.persea-quick-shell__tablist button[role="tab"]').nth(1).focus();
        await page.keyboard.press("Backspace");
        await page.waitForTimeout(100);
        assert.equal((await snap()).ephemeralShells.length, 2, "Backspace on focused tab must NEVER scrap a shell");
        assert.equal(await page.locator(".persea-quick-shell__bar--warn").isVisible(), false, "Backspace must not open scrap confirm bar");
        await page.keyboard.press("Delete");
        const deleteConfirmBar = page.locator(".persea-quick-shell__bar--warn");
        await deleteConfirmBar.waitFor({ state: "visible" });
        assert.equal((await snap()).ephemeralShells.length, 2, "Delete must confirm before scrapping even an idle shell");
        await deleteConfirmBar.locator('button:has-text("Cancel")').click();
        await deleteConfirmBar.waitFor({ state: "hidden" });

        // (b) ArrowLeft onto dormant Tab 1 previews its dormant "Attach shell" panel with ZERO WebSockets opened!
        await page.locator('.persea-quick-shell__tablist button[role="tab"]').nth(1).focus();
        await page.keyboard.press("ArrowLeft");
        await page.locator(".persea-quick-shell__btn--attach").waitFor({ state: "visible", timeout: 3000 });
        await page.waitForTimeout(120);
        assert.equal(
          (await snap()).ephemeralShells.find((s) => s.name === shell1.name)?.liveAttachments,
          0,
          "ArrowLeft onto dormant Tab 1 must NOT open a WebSocket until user clicks Attach or presses Enter",
        );
        // Return focus to live Tab 2 via ArrowRight.
        await page.locator('.persea-quick-shell__tablist button[role="tab"]').nth(0).focus();
        await page.keyboard.press("ArrowRight");
        await page.waitForFunction(() => document.querySelectorAll('.persea-quick-shell__tablist button[role="tab"]')[1]?.getAttribute("aria-selected") === "true");

        // (c) Desktop folded inner toolbar geometry: MUST NOT overlap — or docks even when Paste shows "Copied ✓" or Select enters "selecting"!
        const foldedDesktopCheck = await page.evaluate(() => {
          const toolbar = document.querySelector(".persea-quick-shell__pane:not([hidden]) .persea-unified-toolbar");
          const paste = toolbar?.querySelector(".persea-unified-toolbar-paste");
          const copy = toolbar?.querySelector(".persea-unified-copy");
          const docks = document.querySelector(".persea-quick-shell__docks");
          const minBtn = document.querySelector(".persea-quick-shell__btn--minimize");
          const measure = () => {
            const tr = toolbar.getBoundingClientRect();
            const dr = docks.getBoundingClientRect();
            const mr = minBtn.getBoundingClientRect();
            const btns = Array.from(toolbar.querySelectorAll("button")).filter((b) => b.getClientRects().length > 0);
            const minLeft = Math.min(...btns.map((b) => b.getBoundingClientRect().left));
            const maxRight = Math.max(...btns.map((b) => b.getBoundingClientRect().right));
            return {
              toolbarLeft: Math.round(tr.left),
              toolbarRight: Math.round(tr.right),
              docksRight: Math.round(dr.right),
              minLeft: Math.round(mr.left),
              minBtnLeft: Math.round(minLeft),
              maxBtnRight: Math.round(maxRight),
            };
          };
          const baseline = measure();
          const prevPasteState = paste?.dataset.pasteState;
          const prevWord = paste?.querySelector(".persea-unified-toolbar__word")?.textContent;
          if (paste) {
            paste.dataset.pasteState = "copied";
            const w = paste.querySelector(".persea-unified-toolbar__word");
            if (w) w.textContent = "Copied \u2713";
          }
          const withCopied = measure();
          if (paste) {
            if (prevPasteState) paste.dataset.pasteState = prevPasteState;
            const w = paste.querySelector(".persea-unified-toolbar__word");
            if (w && prevWord !== undefined) w.textContent = prevWord;
          }
          // Check rose-pine-dawn WCAG AA contrast of --qs-ephem-accent and --qs-muted vs --qs-chrome.
          const { wsTheme, perseaTheme } = document.body.dataset;
          document.body.dataset.wsTheme = "rose-pine-dawn";
          document.body.dataset.perseaTheme = "rose-pine-dawn";
          const qs = document.querySelector(".persea-quick-shell");
          // Read the painted colour: a token can hold a var() or color-mix() expression.
          const painted = (token) => {
            const probe = document.createElement("i");
            probe.style.color = `var(${token})`;
            qs.append(probe);
            const value = getComputedStyle(probe).color;
            probe.remove();
            const parts = (value.match(/-?[\d.]+(?:e-?\d+)?/g) || []).slice(0, 3).map(Number);
            return value.startsWith("color(srgb") ? parts.map((part) => part * 255) : parts;
          };
          const relLum = ([r, g, b]) => {
            const f = (c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
            return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
          };
          const contrast = (a, b) => {
            const l1 = relLum(a);
            const l2 = relLum(b);
            return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
          };
          const chromeRgb = painted("--qs-chrome");
          const dawnAccentContrast = contrast(painted("--qs-ephem-accent"), chromeRgb);
          const dawnMutedContrast = contrast(painted("--qs-muted"), chromeRgb);
          if (wsTheme !== undefined) document.body.dataset.wsTheme = wsTheme;
          else delete document.body.dataset.wsTheme;
          if (perseaTheme !== undefined) document.body.dataset.perseaTheme = perseaTheme;
          else delete document.body.dataset.perseaTheme;
          return { baseline, withCopied, dawnAccentContrast, dawnMutedContrast, hasCopyEl: Boolean(copy) };
        });
        assert.ok(foldedDesktopCheck.baseline.maxBtnRight <= foldedDesktopCheck.baseline.minLeft + 1, `folded desktop toolbar must not overlap — (${JSON.stringify(foldedDesktopCheck.baseline)})`);
        assert.ok(foldedDesktopCheck.baseline.minBtnLeft >= foldedDesktopCheck.baseline.docksRight - 1, `folded desktop toolbar must not overlap docks (${JSON.stringify(foldedDesktopCheck.baseline)})`);
        assert.ok(foldedDesktopCheck.withCopied.maxBtnRight <= foldedDesktopCheck.withCopied.minLeft + 1, `folded Paste="Copied ✓" must not overlap — (${JSON.stringify(foldedDesktopCheck.withCopied)})`);
        assert.ok(foldedDesktopCheck.withCopied.minBtnLeft >= foldedDesktopCheck.withCopied.docksRight - 1, `folded Paste="Copied ✓" must not overflow left onto docks (${JSON.stringify(foldedDesktopCheck.withCopied)})`);
        assert.ok(foldedDesktopCheck.dawnAccentContrast >= 4.5, `rose-pine-dawn --qs-ephem-accent must meet WCAG AA >= 4.5 (got ${foldedDesktopCheck.dawnAccentContrast.toFixed(2)})`);
        assert.ok(foldedDesktopCheck.dawnMutedContrast >= 4.5, `rose-pine-dawn --qs-muted must meet WCAG AA >= 4.5 (got ${foldedDesktopCheck.dawnMutedContrast.toFixed(2)})`);

        // (d) Out-of-order slow discovery snapshot returning after + POST must NOT drop the newly created shell!
        await control({ holdEphemeralDiscoverMs: 260, ephemeralDetachedTtlSeconds: 300 });
        await page.locator('.persea-quick-shell__tablist button[role="tab"]').nth(1).click();
        await page.waitForTimeout(30);
        await page.locator(".persea-quick-shell__btn--new").click();
        await waitFixture("3rd shell created during slow discovery", (data) => data.ephemeralShells.length === 3, 6000);
        await page.waitForTimeout(420);
        assert.equal(
          await page.locator('.persea-quick-shell__tablist button[role="tab"]').count(),
          3,
          "stale discovery snapshot returning after + POST must NOT drop newly created 3rd shell",
        );
        await control({ holdEphemeralDiscoverMs: 0 });
        // Wait for follow-up discovery so detachedTtlSeconds=300 is observed in mark tooltip.
        await page.waitForFunction(() => /5m/.test(document.querySelector(".persea-quick-shell__mark")?.getAttribute("title") || ""), undefined, { timeout: 5000 });
        // Scrap 3rd shell and reset TTL back to persistent (0).
        await control({ ephemeralDetachedTtlSeconds: 0 });
        await page.locator(".persea-quick-shell__tab-scrap").nth(2).click();
        await waitFixture("3rd shell scrapped back to 2", (data) => data.ephemeralShells.length === 2, 5000);
        await page.waitForFunction(() => document.querySelectorAll('.persea-quick-shell__tablist button[role="tab"]').length === 2, undefined, { timeout: 5000 });
        await page.locator('.persea-quick-shell__tablist button[role="tab"]').nth(1).click();

        // Busy per-tab scrap on DORMANT Tab 1 MUST NOT select or open a WebSocket on Tab 1!
        // It outlines Tab 1, keeps Tab 2 selected, and scraps ONLY Tab 1 on confirmation.
        await control({ ephemeralBusyCommand: "vim", ephemeralBusySession: shell1.name });
        await page.locator(".persea-quick-shell__tab-scrap").nth(0).click();
        const busyBar = page.locator(".persea-quick-shell__bar--warn");
        await busyBar.waitFor({ state: "visible" });
        assert.ok((await busyBar.textContent()).includes("vim"), "per-tab busy scrap must name running command on targeted tab");
        assert.equal(await page.locator('.persea-quick-shell__tablist button[role="tab"]').nth(1).getAttribute("aria-selected"), "true", "busy scrap of dormant Tab 1 must NOT switch active selection away from Tab 2");
        assert.equal(await page.locator(".persea-quick-shell__tab-item").nth(0).getAttribute("data-scrap-target"), "true", "busy scrap must outline targeted Tab 1");
        assert.equal((await snap()).ephemeralShells.find((s) => s.name === shell1.name)?.liveAttachments, 0, "busy scrap of dormant Tab 1 must NOT open a WebSocket on Tab 1");
        await busyBar.locator('button:has-text("Cancel")').click();
        await busyBar.waitFor({ state: "hidden" });

        // Selecting dormant Tab 1 lazily attaches it and keeps clean DomRenderer letter-spacing!
        await page.locator('.persea-quick-shell__tablist button[role="tab"]').nth(0).click();
        await waitFixture("dormant Tab 1 lazily attached on click", (data) =>
          data.ephemeralShells.find((s) => s.name === shell1.name)?.liveAttachments === 1, 8000);
        await page.waitForFunction(() => {
          const vp = document.querySelector(".persea-quick-shell__pane:not([hidden]) .persea-unified-scroll");
          return Boolean(vp && (vp.scrollHeight - vp.clientHeight) > 200);
        }, undefined, { timeout: 5000 });
        await page.evaluate(() => {
          const vp = document.querySelector(".persea-quick-shell__pane:not([hidden]) .persea-unified-scroll");
          vp.scrollTop = Math.round((vp.scrollHeight - vp.clientHeight) * 0.3);
        });
        await page.waitForTimeout(100);
        const spacingAfterReload = await page.evaluate(() => {
          const pane = document.querySelector(".persea-quick-shell__pane:not([hidden])");
          const rows = pane?.querySelector(".xterm-rows");
          const history = pane?.querySelector(".persea-unified-history");
          const parsePx = (v) => (!v || v === "normal" ? 0 : Number.parseFloat(v));
          return {
            rowsRaw: rows ? getComputedStyle(rows).letterSpacing : "",
            rowsPx: rows ? parsePx(getComputedStyle(rows).letterSpacing) : NaN,
            historyHidden: history ? history.hidden : true,
            historyRaw: history ? getComputedStyle(history).letterSpacing : "",
            historyPx: history ? parsePx(getComputedStyle(history).letterSpacing) : NaN,
          };
        });
        assert.equal(spacingAfterReload.historyHidden, false, "reloaded Tab 1 scrollback history should be visible when scrolled up");
        assert.ok(Math.abs(spacingAfterReload.rowsPx) < 2, `reloaded Quick Shell .xterm-rows must not carry poisoned letter-spacing (${JSON.stringify(spacingAfterReload)})`);
        assert.ok(Math.abs(spacingAfterReload.historyPx) < 2, `reloaded Quick Shell scrollback history must not carry poisoned letter-spacing (${JSON.stringify(spacingAfterReload)})`);
        await page.locator('.persea-quick-shell__tablist button[role="tab"]').nth(1).click();
        await page.waitForTimeout(80);

        // Now confirm busy scrap of Tab 1 -> transitions cleanly 2 -> 1 with identical chrome geometry!
        await page.locator(".persea-quick-shell__tab-scrap").nth(0).click();
        await busyBar.waitFor({ state: "visible" });
        await busyBar.locator('button:has-text("Scrap anyway")').click();
        await waitFixture("Tab 1 scrapped while Tab 2 stays live", (data) =>
          data.ephemeralShells.length === 1 && data.ephemeralShells[0].name === shell2.name && data.ephemeralShells[0].liveAttachments === 1, 5000);
        await page.waitForFunction(() => document.querySelectorAll('.persea-quick-shell__tablist button[role="tab"]').length === 1, undefined, { timeout: 5000 });
        const afterReturnToOne = await page.evaluate(() => {
          const hr = document.querySelector(".persea-quick-shell__header").getBoundingClientRect();
          const br = document.querySelector(".persea-quick-shell__body").getBoundingClientRect();
          const kr = document.querySelector(".persea-quick-shell__btn--keep").getBoundingClientRect();
          const mr = document.querySelector(".persea-quick-shell__btn--minimize").getBoundingClientRect();
          return {
            tabCount: document.querySelectorAll('.persea-quick-shell__tablist button[role="tab"]').length,
            countHidden: document.querySelector(".ws-workspace-quick-shell__count")?.hidden,
            headerHeight: Math.round(hr.height),
            bodyTop: Math.round(br.top),
            keepRect: { left: Math.round(kr.left), top: Math.round(kr.top), width: Math.round(kr.width) },
            minRect: { left: Math.round(mr.left), top: Math.round(mr.top), width: Math.round(mr.width) },
          };
        });
        assert.equal(await drawer.isVisible(), true, "scrapping one shell must keep drawer open on remaining shell");
        assert.equal(afterReturnToOne.tabCount, 1, "returning to 1 shell keeps single tab in harmonized tablist");
        assert.equal(afterReturnToOne.countHidden, true, "returning to 1 shell must hide count badge");
        assert.equal(afterReturnToOne.headerHeight, singleChrome.headerHeight, "2 -> 1 transition must keep header height identical");
        assert.equal(afterReturnToOne.bodyTop, singleChrome.bodyTop, "2 -> 1 transition must keep body top edge identical");
        assert.deepEqual(afterReturnToOne.keepRect, singleChrome.keepRect, "2 -> 1 transition must keep Keep button position identical");
        assert.deepEqual(afterReturnToOne.minRect, singleChrome.minRect, "2 -> 1 transition must keep Minimize button position identical");
      }

      // Busy-command Scrap guard: first click on tab × refuses with inline overlay confirmation; Cancel preserves shell; Scrap anyway destroys it!
      await control({ ephemeralBusyCommand: "python3" });
      await page.locator(".persea-quick-shell__tab-scrap").first().click();
      const confirmBar = page.locator(".persea-quick-shell__bar--warn");
      await confirmBar.waitFor({ state: "visible" });
      assert.ok((await confirmBar.textContent()).includes("python3"), "busy confirm bar must name running command");
      assert.equal((await snap()).ephemeralShells.length, 1, "busy Scrap must not destroy shell before confirmation");
      await confirmBar.locator('button:has-text("Cancel")').click();
      await confirmBar.waitFor({ state: "hidden" });
      assert.equal((await snap()).ephemeralShells.length, 1, "canceling busy Scrap must preserve shell");

      await page.locator(".persea-quick-shell__tab-scrap").first().click();
      await confirmBar.waitFor({ state: "visible" });
      await confirmBar.locator('button:has-text("Scrap anyway")').click();
      await drawer.waitFor({ state: "hidden" });
      await waitFixture("ephemeral shell scrapped", (data) => data.ephemeralShells.length === 0, 5000);
      const afterScrapTrigger = await page.evaluate(() => ({
        liveAttr: document.querySelector(".ws-workspace-quick-shell")?.dataset.wsQuickShellLive ?? null,
        dotHidden: document.querySelector(".ws-workspace-quick-shell__dot")?.hidden,
      }));
      assert.equal(afterScrapTrigger.liveAttr, null, "Scrap must clear live attribute on header button");
      assert.equal(afterScrapTrigger.dotHidden, true, "Scrap must hide amber live dot");

      // Error state (at_capacity) must keep — ("Close quick shell drawer") enabled so the operator can close cleanly.
      await control({ ephemeralCreateError: "at_capacity" });
      await trigger.click();
      await drawer.waitFor({ state: "visible" });
      await page.locator(".persea-quick-shell__empty button").waitFor({ state: "visible" });
      assert.equal(await page.locator(".persea-quick-shell__btn--minimize").isDisabled(), false, "— close button must stay enabled in empty/error state");
      assert.match((await page.locator(".persea-quick-shell__btn--minimize").getAttribute("aria-label")) || "", /close/i);
      await page.locator(".persea-quick-shell__btn--minimize").click();
      await drawer.waitFor({ state: "hidden" });
      await control({ ephemeralCreateError: "" });

      // Natural shell exit (exit / Ctrl-D -> stale_target + gone) auto-closes drawer cleanly.
      await trigger.click();
      await drawer.waitFor({ state: "visible" });
      await page.waitForFunction(() => document.querySelector(".persea-quick-shell .xterm-rows")?.textContent?.includes("quick-shell"));
      await control({ killEphemeral: true });
      await drawer.waitFor({ state: "hidden", timeout: 5000 });
      assert.equal((await snap()).ephemeralShells.length, 0);

      // Post-ship P2 #8 regression: clicking Attach on a dormant tab whose shell ended elsewhere
      // must NOT leave an open blank drawer — it must close the drawer cleanly!
      await trigger.click();
      await drawer.waitFor({ state: "visible" });
      await page.waitForFunction(() => document.querySelector(".persea-quick-shell .xterm-rows")?.textContent?.includes("quick-shell"));
      await page.locator(".persea-quick-shell__btn--new").click();
      await page.waitForFunction(() => document.querySelectorAll('.persea-quick-shell__tab-item[data-state="live"]').length === 2, undefined, { timeout: 5000 });
      await page.reload();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      await trigger.waitFor({ state: "visible" });
      await trigger.click();
      await drawer.waitFor({ state: "visible" });
      await page.waitForFunction(() => document.querySelectorAll('.persea-quick-shell__tablist button[role="tab"]').length === 2
        && document.querySelectorAll('.persea-quick-shell__tab-item[data-state="live"]').length === 1);
      // Preview the dormant sibling tab via ArrowLeft (never auto-attaches), kill all ephemeral shells on server, then click Attach shell!
      await page.locator('.persea-quick-shell__tab-item[data-active="true"] button[role="tab"]').focus();
      await page.keyboard.press("ArrowLeft");
      await page.locator(".persea-quick-shell__btn--attach", { hasText: "Attach shell" }).waitFor({ state: "visible" });
      await control({ killEphemeral: true });
      await page.locator(".persea-quick-shell__btn--attach", { hasText: "Attach shell" }).click();
      await drawer.waitFor({ state: "hidden", timeout: 5000 });
      assert.equal((await snap()).ephemeralShells.length, 0);

      // Keep promotes the ephemeral shell in-place to a permanent session and adds it to this workspace.
      // Also verify fresh tab index numbering restarts cleanly at 1, 2 after scrapping all previous shells.
      await trigger.click();
      await drawer.waitFor({ state: "visible" });
      await page.waitForFunction(() => document.querySelector(".persea-quick-shell .xterm-rows")?.textContent?.includes("quick-shell"));
      await page.locator(".persea-quick-shell__btn--new").click();
      await page.waitForFunction(() => document.querySelectorAll('.persea-quick-shell__tab-item[data-state="live"]').length === 2, undefined, { timeout: 5000 });
      const resetIndices = await page.evaluate(() =>
        Array.from(document.querySelectorAll(".persea-quick-shell__tab-index")).map((el) => el.textContent),
      );
      assert.deepEqual(resetIndices, ["1", "2"], "fresh Quick Shells after scrapping all must restart tab indices at 1, 2");
      await page.locator(".persea-quick-shell__tab-scrap").nth(1).click();
      await page.waitForFunction(() => document.querySelectorAll('.persea-quick-shell__tablist button[role="tab"]').length === 1, undefined, { timeout: 5000 });
      await page.locator(".persea-quick-shell__btn--keep").click();
      const keepInput = page.locator('.persea-quick-shell__keep [name="session_name"]');
      await keepInput.waitFor({ state: "visible" });
      await keepInput.fill("kept-debug");
      await page.locator('.persea-quick-shell__keep button[type="submit"]').click();
      await drawer.waitFor({ state: "hidden", timeout: 5000 });
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-session="kept-debug"]').length === 1, undefined, { timeout: 8000 });
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"]').length === 3, undefined, { timeout: 8000 });
      assert.equal((await snap()).ephemeralShells.length, 0, "promoted shell must leave ephemeral set");

      assert.deepEqual(errors, [], `Quick Shell UX regression errors: ${JSON.stringify(errors)}`);
      await context.close();

      // Coarse-pointer tablet (768x1024 iPad portrait) with fixed 14px font (matching xterm's
      // seed font size where applyFontSize is a no-op): Quick Shell header must wrap cleanly
      // with ZERO right-edge button clipping AND scrollback history must keep crisp spacing!
      await control({ preferences: { font_size: 14 } });
      const tabletContext = await browser.newContext(contextOptions({
        viewport: { width: 768, height: 1024 },
        screen: { width: 768, height: 1024 },
        isMobile: true,
        hasTouch: true,
      }));
      const tabletPage = await tabletContext.newPage();
      const tabletErrors = [];
      tabletPage.on("pageerror", (err) => tabletErrors.push(`pageerror: ${err.message}`));
      await tabletPage.goto(`${fixture.origin}/workspace?engine=unified-dev#name=QuickLab`, { waitUntil: "load" });
      if (await tabletPage.locator(".ws-landing__open").isVisible().catch(() => false)) {
        await tabletPage.locator(".ws-landing__open").click();
      }
      await tabletPage.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length >= 1);
      await tabletPage.locator(".ws-workspace-quick-shell").click();
      await tabletPage.locator(".persea-quick-shell").waitFor({ state: "visible" });
      await tabletPage.waitForFunction(() => document.querySelector(".persea-quick-shell .xterm-rows")?.textContent?.includes("fixture-live"));
      const tabletShellName = (await snap()).ephemeralShells[0].name;
      await control({
        session: tabletShellName,
        writeLive: Array.from({ length: 60 }, (_, i) => `Get:${i + 1} https://example.invalid/pkg-${i + 1}\r\n`).join(""),
      });
      await tabletPage.waitForFunction(() => {
        const vp = document.querySelector(".persea-quick-shell .persea-unified-scroll");
        return Boolean(vp && (vp.scrollHeight - vp.clientHeight) > 200);
      }, undefined, { timeout: 5000 });
      await tabletPage.evaluate(() => {
        const vp = document.querySelector(".persea-quick-shell .persea-unified-scroll");
        vp.scrollTop = 40;
      });
      await tabletPage.waitForTimeout(100);
      const fixed14Spacing = await tabletPage.evaluate(() => {
        const pane = document.querySelector(".persea-quick-shell__pane:not([hidden])");
        const rows = pane?.querySelector(".xterm-rows");
        const history = pane?.querySelector(".persea-unified-history");
        const parsePx = (v) => (!v || v === "normal" ? 0 : Number.parseFloat(v));
        return {
          rowsPx: rows ? parsePx(getComputedStyle(rows).letterSpacing) : NaN,
          historyHidden: history ? history.hidden : true,
          historyPx: history ? parsePx(getComputedStyle(history).letterSpacing) : NaN,
        };
      });
      assert.equal(fixed14Spacing.historyHidden, false, "fixed-14px Quick Shell scrollback history must be visible");
      assert.ok(Math.abs(fixed14Spacing.rowsPx) < 2, `fixed-14px Quick Shell .xterm-rows must not carry poisoned letter-spacing (${JSON.stringify(fixed14Spacing)})`);
      assert.ok(Math.abs(fixed14Spacing.historyPx) < 2, `fixed-14px Quick Shell scrollback history must not carry poisoned letter-spacing (${JSON.stringify(fixed14Spacing)})`);
      for (const tabletDock of ["bottom", "right", "left"]) {
        await clickDock(tabletPage, tabletDock);
        await tabletPage.waitForTimeout(80);
        const tabletHeaderCheck = await tabletPage.evaluate(() => {
          const drawerRect = document.querySelector(".persea-quick-shell")?.getBoundingClientRect();
          const buttons = Array.from(document.querySelectorAll(".persea-quick-shell__header button"))
            .filter((b) => b.getClientRects().length > 0)
            .map((b) => {
              const br = b.getBoundingClientRect();
              return {
                label: b.getAttribute("aria-label") || b.textContent,
                left: Math.round(br.left),
                right: Math.round(br.right),
                top: Math.round(br.top),
                bottom: Math.round(br.bottom),
                width: Math.round(br.width),
              };
            });
          return {
            drawer: drawerRect ? { left: Math.round(drawerRect.left), right: Math.round(drawerRect.right), width: Math.round(drawerRect.width) } : null,
            layoutBtnVisible: (document.querySelector(".persea-quick-shell__btn--layout")?.getClientRects().length ?? 0) > 0,
            buttons,
          };
        });
        assert.equal(tabletHeaderCheck.layoutBtnVisible, true, `tablet 768px ${tabletDock}-dock must use compact Layout popover button`);
        assert.ok(tabletHeaderCheck.drawer && tabletHeaderCheck.buttons.length >= 5, `tablet ${tabletDock}-dock header must show tab, ×, +, Keep, Layout, — (${JSON.stringify(tabletHeaderCheck)})`);
        const maxTop = Math.max(...tabletHeaderCheck.buttons.map((b) => b.top));
        const minBottom = Math.min(...tabletHeaderCheck.buttons.map((b) => b.bottom));
        assert.ok(maxTop < minBottom, `tablet 768px ${tabletDock}-dock header must stay on one single row (${JSON.stringify(tabletHeaderCheck.buttons)})`);
        for (const btn of tabletHeaderCheck.buttons) {
          assert.ok(
            btn.left >= tabletHeaderCheck.drawer.left - 1 && btn.right <= tabletHeaderCheck.drawer.right + 1,
            `tablet 768px ${tabletDock}-dock header button "${btn.label}" clipped (${JSON.stringify(btn)} vs ${JSON.stringify(tabletHeaderCheck.drawer)})`,
          );
        }
      }
      await tabletPage.locator(".persea-quick-shell__tab-scrap").first().click();
      await tabletPage.locator(".persea-quick-shell").waitFor({ state: "hidden", timeout: 5000 });
      assert.deepEqual(tabletErrors, [], `tablet Quick Shell UX errors: ${JSON.stringify(tabletErrors)}`);
      await tabletContext.close();
    }

    // 19. Standalone /terminal Quick Shell (phone full-screen visualViewport takeover +
    //     ||| amber dot indicator + CloseWatcher + no nested Quick Shell + desktop toolbar & Keep).
    {
      // 19a. Capability disabled: both desktop toolbar button and ||| tile stay hidden.
      await control({
        reset: true,
        sessions: ["ws01", "ws02"],
        canCreateEphemeral: false,
      });
      const disabledCtx = await browser.newContext(contextOptions({ viewport: { width: 1280, height: 800 } }));
      const disabledPage = await disabledCtx.newPage();
      const disabledErrors = [];
      disabledPage.on("pageerror", (err) => disabledErrors.push(`pageerror: ${err.message}`));
      disabledPage.on("console", (msg) => { if (msg.type() === "error") disabledErrors.push(`console: ${msg.text()}`); });
      await disabledPage.goto(`${fixture.origin}/`);
      await disabledPage.locator('.session-card', { hasText: "ws01" }).locator("a.action-unified-open").click();
      await disabledPage.waitForFunction(() => window.location.pathname === "/terminal"
        && (document.querySelector(".xterm-rows")?.textContent ?? "").includes("fixture-live ws01"));
      await disabledPage.waitForTimeout(150);
      await disabledPage.locator(".persea-unified-quick-actions").click();
      await disabledPage.locator(".persea-unified-sheet:not([hidden])").waitFor({ state: "visible" });
      const disabledState = await disabledPage.evaluate(() => ({
        toolbarBtnHidden: document.querySelector(".persea-unified-quick-shell")?.hidden ?? true,
        tileHidden: document.querySelector(".persea-unified-sheet__quick-shell")?.hidden ?? true,
      }));
      assert.equal(disabledState.toolbarBtnHidden, true, "disabled ephemeral capability must keep desktop toolbar Quick Shell button hidden");
      assert.equal(disabledState.tileHidden, true, "disabled ephemeral capability must keep ||| Quick Shell tile hidden");
      assert.deepEqual(disabledErrors, [], `standalone disabled Quick Shell errors: ${JSON.stringify(disabledErrors)}`);
      await disabledCtx.close();

      // 19b. Phone posture standalone /terminal (375x667 portrait + landscape keyboard + reload recovery).
      await control({
        reset: true,
        sessions: ["ws01", "ws02"],
        canCreateEphemeral: true,
      });
      const phoneCtx = await browser.newContext(contextOptions({
        viewport: { width: 375, height: 667 },
        screen: { width: 375, height: 667 },
        hasTouch: true,
        isMobile: ENGINE === "chromium",
      }));
      await phoneCtx.addInitScript(() => {
        // Testable visualViewport keyboard inset double (preserving real object listeners).
        const real = window.visualViewport;
        if (real) {
          let inset = 0;
          let offsetTop = 0;
          const view = {
            get width() { return real.width; },
            get height() { return Math.max(0, real.height - inset); },
            get offsetLeft() { return real.offsetLeft; },
            get offsetTop() { return offsetTop; },
            get pageLeft() { return real.pageLeft; },
            get pageTop() { return real.pageTop; },
            get scale() { return real.scale; },
            addEventListener: (t, l, o) => real.addEventListener(t, l, o),
            removeEventListener: (t, l, o) => real.removeEventListener(t, l, o),
            dispatchEvent: (e) => real.dispatchEvent(e),
          };
          Object.defineProperty(window, "visualViewport", { configurable: true, get: () => view });
          window.__setTestKeyboardInset = (px, top = 0) => {
            inset = Math.max(0, Number(px) || 0);
            offsetTop = Math.max(0, Number(top) || 0);
            real.dispatchEvent(new Event("resize"));
            window.dispatchEvent(new Event("resize"));
            return view.height;
          };
        }
        // Deterministic CloseWatcher spy so Android Back minimization is proven on every engine.
        const watchers = [];
        window.__testCloseWatchers = watchers;
        window.CloseWatcher = class TestCloseWatcher extends EventTarget {
          constructor() {
            super();
            this.destroyed = false;
            watchers.push(this);
          }
          destroy() { this.destroyed = true; }
        };
      });
      const phonePage = await phoneCtx.newPage();
      const phoneErrors = [];
      phonePage.on("pageerror", (err) => phoneErrors.push(`pageerror: ${err.message}`));
      phonePage.on("console", (msg) => { if (msg.type() === "error") phoneErrors.push(`console: ${msg.text()}`); });

      await phonePage.goto(`${fixture.origin}/`);
      await phonePage.locator('.session-card', { hasText: "ws01" }).locator("a.action-unified-open").click();
      await phonePage.waitForFunction(() => window.location.pathname === "/terminal"
        && (document.querySelector(".xterm-rows")?.textContent ?? "").includes("fixture-live ws01"));
      // Wait for standalone capability discovery to expose the ||| Quick shell tile.
      await phonePage.waitForFunction(() => document.querySelector(".persea-unified-sheet__quick-shell")?.hidden === false, undefined, { timeout: 5000 });

      const phoneInitial = await phonePage.evaluate(() => {
        const desktopBtn = document.querySelector(".persea-unified-quick-shell");
        const quickActions = document.querySelector(".persea-unified-quick-actions");
        return {
          desktopBtnRects: desktopBtn ? desktopBtn.getClientRects().length : 0,
          liveBadge: quickActions?.dataset.quickShellLive ?? null,
        };
      });
      assert.equal(phoneInitial.desktopBtnRects, 0, "phone posture must hide desktop >_ Shell toolbar button");
      assert.equal(phoneInitial.liveBadge, null, "phone ||| must not show amber dot before a quick shell is live");

      // Open ||| menu and tap >_ Quick shell tile.
      const mainQuickActions = phonePage.locator("#app .persea-unified-quick-actions");
      const qsTile = phonePage.locator("#app .persea-unified-sheet__quick-shell");
      await mainQuickActions.click();
      await qsTile.waitFor({ state: "visible" });
      assert.equal((await qsTile.locator(".persea-unified-sheet__label").textContent())?.trim(), "Quick shell");
      await qsTile.click();

      await phonePage.locator('.persea-quick-shell[data-phone="true"]').waitFor({ state: "visible", timeout: 5000 });
      await phonePage.waitForFunction(() => document.querySelector(".persea-quick-shell .xterm-rows")?.textContent?.includes("fixture-live"), undefined, { timeout: 5000 });

      // Full-screen takeover geometry, #app inert isolation, single-row harmonized strip, and zero nested Quick shell.
      const takeover = await phonePage.evaluate(() => {
        const drawer = document.querySelector(".persea-quick-shell");
        const dr = drawer.getBoundingClientRect();
        const markVisible = (drawer.querySelector(".persea-quick-shell__mark")?.getClientRects().length ?? 0) > 0;
        const docksRects = drawer.querySelector(".persea-quick-shell__docks")?.getClientRects().length ?? 0;
        const presetsRects = drawer.querySelector(".persea-quick-shell__presets")?.getClientRects().length ?? 0;
        const layoutRects = drawer.querySelector(".persea-quick-shell__btn--layout")?.getClientRects().length ?? 0;
        const resizeRects = drawer.querySelector(".persea-quick-shell__resize")?.getClientRects().length ?? 0;
        const buttons = Array.from(drawer.querySelectorAll(".persea-quick-shell__header button"))
          .filter((b) => b.getClientRects().length > 0)
          .map((b) => {
            const r = b.getBoundingClientRect();
            return { label: b.getAttribute("aria-label") || b.textContent, left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom) };
          });
        const innerTile = drawer.querySelector(".persea-unified-sheet__quick-shell");
        return {
          phoneAttr: drawer.dataset.phone,
          appInert: document.querySelector("#app")?.inert === true,
          rect: { top: Math.round(dr.top), bottom: Math.round(dr.bottom), width: Math.round(dr.width), height: Math.round(dr.height) },
          viewport: { w: window.innerWidth, h: window.innerHeight },
          markVisible,
          docksRects,
          presetsRects,
          layoutRects,
          resizeRects,
          buttons,
          innerQuickShellTileHidden: innerTile ? innerTile.hidden : true,
        };
      });
      assert.equal(takeover.phoneAttr, "true", "phone standalone Quick Shell must enable data-phone takeover");
      assert.equal(takeover.appInert, true, "phone Quick Shell takeover must mark #app inert");
      assert.ok(takeover.rect.top <= 1 && takeover.rect.bottom >= takeover.viewport.h - 1 && takeover.rect.width >= 374, `phone Quick Shell must cover full viewport including main toolbar (${JSON.stringify(takeover)})`);
      assert.equal(takeover.markVisible, true, "phone takeover header must show compact amber identity mark");
      assert.equal(takeover.docksRects, 0, "phone takeover must hide dock switcher");
      assert.equal(takeover.presetsRects, 0, "phone takeover must hide size presets");
      assert.equal(takeover.layoutRects, 0, "phone takeover must hide Layout popover button");
      assert.equal(takeover.resizeRects, 0, "phone takeover must hide drag resize handle");
      assert.equal(takeover.innerQuickShellTileHidden, true, "Quick Shell inner terminal must NEVER expose a nested Quick Shell tile");
      assert.ok(takeover.buttons.length >= 5, `phone header must show tab, ×, +, Keep, — (${JSON.stringify(takeover.buttons)})`);
      const maxTop = Math.max(...takeover.buttons.map((b) => b.top));
      const minBottom = Math.min(...takeover.buttons.map((b) => b.bottom));
      assert.ok(maxTop < minBottom, `phone Quick Shell header must stay on one single row (${JSON.stringify(takeover.buttons)})`);
      for (const b of takeover.buttons) {
        assert.ok(b.left >= 0 && b.right <= 376, `phone header button "${b.label}" clipped at 375px (${JSON.stringify(b)})`);
      }

      // Open Quick Shell's own ||| menu and confirm no nested Quick shell tile appears there either.
      await phonePage.locator(".persea-quick-shell .persea-unified-quick-actions").click();
      await phonePage.locator(".persea-quick-shell .persea-unified-sheet:not([hidden])").waitFor({ state: "visible" });
      assert.equal(await phonePage.locator(".persea-quick-shell .persea-unified-sheet__quick-shell:visible").count(), 0, "inner Quick Shell ||| menu must have zero nested Quick shell tiles");
      await phonePage.locator(".persea-quick-shell .persea-unified-quick-actions").click();

      // Portrait software keyboard open: inner .persea-unified-terminal MUST NOT get inline height=vv.height
      // that overflows .persea-quick-shell__pane and clips the keyBar off-screen.
      await phonePage.evaluate(() => {
        document.querySelector(".persea-quick-shell .xterm-helper-textarea")?.focus();
        window.__setTestKeyboardInset(280, 0);
      });
      await phonePage.waitForTimeout(100);
      const portraitKb = await phonePage.evaluate(() => {
        const drawer = document.querySelector(".persea-quick-shell");
        const term = drawer.querySelector(".persea-unified-terminal");
        const keybar = drawer.querySelector(".persea-unified-keybar");
        const mainKeybar = document.querySelector("#app .persea-unified-keybar");
        const dr = drawer.getBoundingClientRect();
        const tr = term.getBoundingClientRect();
        const kr = keybar?.getBoundingClientRect();
        return {
          drawerHeight: Math.round(dr.height),
          drawerBottom: Math.round(dr.bottom),
          termInlineHeight: term.style.height,
          termBottom: Math.round(tr.bottom),
          keybarHidden: keybar?.hidden ?? true,
          keybarBottom: kr ? Math.round(kr.bottom) : null,
          mainKeybarHidden: mainKeybar?.hidden ?? true,
        };
      });
      assert.ok(Math.abs(portraitKb.drawerHeight - 387) <= 3, `phone Quick Shell must track visualViewport height with keyboard up (${JSON.stringify(portraitKb)})`);
      assert.equal(portraitKb.termInlineHeight, "", `embedded Quick Shell terminal must not stamp inline height (${JSON.stringify(portraitKb)})`);
      assert.ok(portraitKb.termBottom <= portraitKb.drawerBottom + 1, `inner terminal must fit inside Quick Shell drawer (${JSON.stringify(portraitKb)})`);
      assert.equal(portraitKb.keybarHidden, false, "Quick Shell keybar must show when focused with keyboard open");
      assert.ok(portraitKb.keybarBottom <= portraitKb.drawerBottom + 1, `Quick Shell keybar must not be clipped below drawer (${JSON.stringify(portraitKb)})`);
      assert.equal(portraitKb.mainKeybarHidden, true, "parked main terminal must not display a duplicate keybar");

      // Landscape phone with short keyboard-reduced visualViewport (< 180px): min-height: 0 + data-short="true"
      // must keep chrome compact so >= 3 terminal rows fit cleanly!
      await phonePage.setViewportSize({ width: 667, height: 375 });
      await phonePage.evaluate(() => window.__setTestKeyboardInset(225, 0));
      await phonePage.waitForTimeout(120);
      const landscapeKb = await phonePage.evaluate(() => {
        const drawer = document.querySelector(".persea-quick-shell");
        const dr = drawer.getBoundingClientRect();
        const headerH = drawer.querySelector(".persea-quick-shell__header")?.getBoundingClientRect().height ?? 0;
        const innerBarH = drawer.querySelector(".persea-unified-toolbar")?.getBoundingClientRect().height ?? 0;
        const scrollH = drawer.querySelector(".persea-unified-scroll")?.getBoundingClientRect().height ?? 0;
        return {
          height: Math.round(dr.height),
          width: Math.round(dr.width),
          shortAttr: drawer.dataset.short ?? null,
          chromeTotal: Math.round(headerH + innerBarH),
          scrollH: Math.round(scrollH),
        };
      });
      assert.ok(landscapeKb.height <= 155, `landscape phone keyboard takeover must shrink below 180px via min-height:0 (${JSON.stringify(landscapeKb)})`);
      assert.equal(landscapeKb.shortAttr, "true", `short landscape drawer must enable data-short=true (${JSON.stringify(landscapeKb)})`);
      assert.ok(landscapeKb.scrollH >= 48, `short landscape drawer must preserve >= 3 terminal rows (${JSON.stringify(landscapeKb)})`);

      // Notched landscape phone (safe-area-inset-right simulated via header right padding):
      // dynamic --qs-slot-right must keep folded inner toolbar clear of — with zero overlap!
      await phonePage.evaluate(() => {
        const hdr = document.querySelector(".persea-quick-shell__header");
        if (hdr) hdr.style.paddingRight = "36px";
      });
      await phonePage.waitForTimeout(120);
      const notchedLandscape = await phonePage.evaluate(() => {
        const toolbar = document.querySelector(".persea-quick-shell__pane:not([hidden]) .persea-unified-toolbar");
        const keep = document.querySelector(".persea-quick-shell__btn--keep");
        const minBtn = document.querySelector(".persea-quick-shell__btn--minimize");
        const tr = toolbar.getBoundingClientRect();
        const kr = keep.getBoundingClientRect();
        const mr = minBtn.getBoundingClientRect();
        return {
          toolbarLeft: Math.round(tr.left),
          toolbarRight: Math.round(tr.right),
          keepRight: Math.round(kr.right),
          minLeft: Math.round(mr.left),
        };
      });
      assert.ok(notchedLandscape.toolbarRight <= notchedLandscape.minLeft + 1, `notched landscape folded toolbar must NOT overlap — (${JSON.stringify(notchedLandscape)})`);
      assert.ok(notchedLandscape.toolbarLeft >= notchedLandscape.keepRight - 1, `notched landscape folded toolbar must NOT overlap Keep (${JSON.stringify(notchedLandscape)})`);
      await phonePage.evaluate(() => {
        const hdr = document.querySelector(".persea-quick-shell__header");
        if (hdr) hdr.style.paddingRight = "";
      });

      // Narrow 320px phone: active tab × must stay visible inside viewport without clipping!
      await phonePage.setViewportSize({ width: 320, height: 568 });
      await phonePage.evaluate(() => window.__setTestKeyboardInset(0, 0));
      await phonePage.waitForTimeout(100);
      const narrow320 = await phonePage.evaluate(() => {
        const scrap = document.querySelector('.persea-quick-shell__tab-item[data-active="true"] .persea-quick-shell__tab-scrap');
        const minBtn = document.querySelector(".persea-quick-shell__btn--minimize");
        const sr = scrap?.getBoundingClientRect();
        const mr = minBtn?.getBoundingClientRect();
        return {
          scrapLeft: sr ? Math.round(sr.left) : -1,
          scrapRight: sr ? Math.round(sr.right) : -1,
          scrapWidth: sr ? Math.round(sr.width) : 0,
          minRight: mr ? Math.round(mr.right) : 999,
        };
      });
      assert.ok(narrow320.scrapWidth >= 24 && narrow320.scrapRight <= 320 && narrow320.minRight <= 321, `320px phone active tab × and — must fit cleanly (${JSON.stringify(narrow320)})`);

      // Restore portrait and dismiss keyboard.
      await phonePage.setViewportSize({ width: 375, height: 667 });
      await phonePage.evaluate(() => {
        document.activeElement?.blur?.();
        window.__setTestKeyboardInset(0, 0);
      });
      await phonePage.waitForTimeout(80);

      // Android Back (CloseWatcher close event) minimizes Quick Shell cleanly!
      await phonePage.evaluate(() => {
        const w = window.__testCloseWatchers.filter((x) => !x.destroyed).pop();
        if (!w) throw new Error("CloseWatcher was not armed when Quick Shell opened");
        w.dispatchEvent(new Event("close"));
      });
      await phonePage.locator(".persea-quick-shell").waitFor({ state: "hidden", timeout: 5000 });
      const afterMin = await phonePage.evaluate(() => {
        const qa = document.querySelector(".persea-unified-quick-actions");
        return {
          appInert: document.querySelector("#app")?.inert === true,
          liveBadge: qa?.dataset.quickShellLive ?? null,
          ariaLabel: qa?.getAttribute("aria-label") ?? "",
        };
      });
      assert.equal(afterMin.appInert, false, "minimizing phone Quick Shell must clear #app inert");
      assert.equal(afterMin.liveBadge, "true", "minimized Quick Shell must light up amber dot on ||| button");
      assert.match(afterMin.ariaLabel, /minimized/i, `||| aria-label must announce minimized Quick Shell (${afterMin.ariaLabel})`);
      assert.equal((await snap()).ephemeralShells[0].liveAttachments, 1, "minimized Quick Shell must keep WebSocket live");

      // Resume from ||| when NO text entry is focused -> must NOT surprise-focus textarea (no iOS keyboard pop!).
      await mainQuickActions.click();
      await qsTile.waitFor({ state: "visible" });
      assert.equal((await qsTile.locator(".persea-unified-sheet__label").textContent())?.trim(), "Resume quick shell");
      await qsTile.click();
      await phonePage.locator('.persea-quick-shell[data-phone="true"]').waitFor({ state: "visible", timeout: 5000 });
      await phonePage.waitForTimeout(100);
      const afterResumeFocus = await phonePage.evaluate(() => ({
        activeTag: document.activeElement?.tagName ?? "",
        activeClass: document.activeElement?.className ?? "",
      }));
      assert.notEqual(afterResumeFocus.activeTag, "TEXTAREA", `resuming minimized Quick Shell on coarse pointer without keyboard up must not surprise-focus textarea (${JSON.stringify(afterResumeFocus)})`);
      assert.equal((await snap()).ephemeralCreateLog.length, 1, "resuming minimized Quick Shell must not spawn a second shell");

      // Minimize, reload /terminal, and confirm surviving Quick Shell is discovered lazily
      // (amber dot lights up on ||| with ZERO mount WebSockets!) and attaches on tap!
      await phonePage.locator(".persea-quick-shell__btn--minimize").click();
      await phonePage.locator(".persea-quick-shell").waitFor({ state: "hidden", timeout: 5000 });
      await phonePage.reload({ waitUntil: "load" });
      await phonePage.waitForFunction(() => (document.querySelector(".xterm-rows")?.textContent ?? "").includes("fixture-live ws01"), undefined, { timeout: 8000 });
      await phonePage.waitForFunction(() => document.querySelector("#app .persea-unified-quick-actions")?.dataset.quickShellLive === "true", undefined, { timeout: 8000 });
      await phonePage.waitForTimeout(150);
      assert.equal((await snap()).ephemeralShells[0].liveAttachments, 0, "phone reload lazy discovery must open ZERO WebSockets before user opens drawer");

      // Multi-shell on phone: open (lazy attach!), spawn 2nd shell via +, verify harmonized single-row
      // strip with inactive tab collapsed to number pill (no mis-tap ×), verify 2-tab indicator on |||, then scrap both.
      await mainQuickActions.click();
      await qsTile.click();
      await phonePage.locator('.persea-quick-shell[data-phone="true"]').waitFor({ state: "visible", timeout: 5000 });
      await waitFixture("phone lazy attach on open", (d) => d.ephemeralShells.length === 1 && d.ephemeralShells[0].liveAttachments === 1, 8000);
      const phoneHeaderBeforeAdd = await phonePage.evaluate(() => Math.round(document.querySelector(".persea-quick-shell__header")?.getBoundingClientRect().height ?? 0));
      await phonePage.locator(".persea-quick-shell__btn--new").click();
      await waitFixture("second phone ephemeral shell attached", (d) => d.ephemeralShells.length === 2 && d.ephemeralShells.every((s) => s.liveAttachments === 1), 8000);
      const phoneHeaderAfterAdd = await phonePage.evaluate(() => ({
        height: Math.round(document.querySelector(".persea-quick-shell__header")?.getBoundingClientRect().height ?? 0),
        inactiveScrapRects: document.querySelector('.persea-quick-shell__tab-item:not([data-active="true"]) .persea-quick-shell__tab-scrap')?.getClientRects().length ?? -1,
        activeScrapRects: document.querySelector('.persea-quick-shell__tab-item[data-active="true"] .persea-quick-shell__tab-scrap')?.getClientRects().length ?? 0,
      }));
      assert.equal(phoneHeaderAfterAdd.height, phoneHeaderBeforeAdd, `phone 1 -> 2 transition must keep header height identical (${phoneHeaderBeforeAdd} vs ${phoneHeaderAfterAdd.height})`);
      assert.equal(phoneHeaderAfterAdd.inactiveScrapRects, 0, "phone narrow coarse inactive tab must hide × to prevent mis-taps");
      assert.ok(phoneHeaderAfterAdd.activeScrapRects > 0, "phone active tab must keep × visible");
      await phonePage.locator(".persea-quick-shell__btn--minimize").click();
      await phonePage.locator(".persea-quick-shell").waitFor({ state: "hidden", timeout: 5000 });
      const multiLabel = await mainQuickActions.getAttribute("aria-label");
      assert.match(multiLabel || "", /2 quick shells minimized/i, `||| label must reflect 2 minimized shells (${multiLabel})`);
      await mainQuickActions.click();
      assert.equal((await qsTile.locator(".persea-unified-sheet__label").textContent())?.trim(), "Resume quick shell (2)");
      await qsTile.click();
      await phonePage.locator('.persea-quick-shell[data-phone="true"]').waitFor({ state: "visible", timeout: 5000 });
      await phonePage.locator('.persea-quick-shell__tab-item[data-active="true"] .persea-quick-shell__tab-scrap').click();
      await waitFixture("one phone ephemeral shell remaining", (d) => d.ephemeralShells.length === 1, 8000);
      await phonePage.waitForFunction(() => document.querySelectorAll('.persea-quick-shell__tablist button[role="tab"]').length === 1, undefined, { timeout: 5000 });
      await phonePage.locator('.persea-quick-shell__tab-item[data-active="true"] .persea-quick-shell__tab-scrap').click();
      await phonePage.locator(".persea-quick-shell").waitFor({ state: "hidden", timeout: 5000 });
      await waitFixture("all phone ephemeral shells scrapped", (d) => d.ephemeralShells.length === 0, 8000);
      assert.equal(await phonePage.evaluate(() => document.querySelector("#app .persea-unified-quick-actions")?.dataset.quickShellLive ?? null), null, "scrapping last Quick Shell must clear ||| amber dot");
      assert.equal(await phonePage.evaluate(() => document.querySelector("#app")?.inert === true), false, "scrapping last Quick Shell must clear #app inert");
      assert.deepEqual(phoneErrors, [], `phone standalone Quick Shell errors: ${JSON.stringify(phoneErrors)}`);
      await phoneCtx.close();

      // 19c. Desktop standalone /terminal: >_ Shell toolbar button, 4-side drawer, focus isolation,
      //      and scratch-workspace promotion through Keep (with standalone Quick Shell button cleanly removed from cell).
      await control({
        reset: true,
        sessions: ["ws01", "ws02"],
        canCreateEphemeral: true,
        fileBrowserRealms: ["local"],
        fileBrowserData: {
          local: {
            roots: [{ label: "work", path: "/srv/work" }],
            entries: {
              "/srv/work": {
                stat: { path: "/srv/work", name: "work", kind: "dir", size: 0, mtime_unix_ms: Date.now() },
                list: { path: "/srv/work", parent: "", entries: [] },
              },
            },
          },
        },
      });
      const deskCtx = await browser.newContext(contextOptions({ viewport: { width: 1280, height: 800 } }));
      const deskPage = await deskCtx.newPage();
      const deskErrors = [];
      deskPage.on("pageerror", (err) => deskErrors.push(`pageerror: ${err.message}`));
      deskPage.on("response", (res) => { if (res.status() >= 400) deskErrors.push(`http ${res.status()}: ${res.url()}`); });
      deskPage.on("console", (msg) => { if (msg.type() === "error") deskErrors.push(`console: ${msg.text()}`); });

      await deskPage.goto(`${fixture.origin}/`);
      await deskPage.locator('.session-card', { hasText: "ws01" }).locator("a.action-unified-open").click();
      await deskPage.waitForFunction(() => window.location.pathname === "/terminal"
        && (document.querySelector(".xterm-rows")?.textContent ?? "").includes("fixture-live ws01"));

      const deskFilesBtn = deskPage.locator(".persea-unified-files");
      const deskQuickBtn = deskPage.locator(".persea-unified-quick-shell");
      await deskFilesBtn.waitFor({ state: "visible", timeout: 5000 });
      await deskQuickBtn.waitFor({ state: "visible", timeout: 5000 });
      await deskQuickBtn.click();
      await deskPage.locator(".persea-quick-shell").waitFor({ state: "visible", timeout: 5000 });
      await deskPage.waitForFunction(() => document.querySelector(".persea-quick-shell .xterm-rows")?.textContent?.includes("fixture-live"), undefined, { timeout: 5000 });

      const deskDrawerState = await deskPage.evaluate(() => ({
        phoneAttr: document.querySelector(".persea-quick-shell")?.dataset.phone ?? null,
        appInert: document.querySelector("#app")?.inert === true,
        quickShellFocused: Boolean(document.querySelector(".persea-quick-shell")?.contains(document.activeElement)),
      }));
      assert.equal(deskDrawerState.phoneAttr, null, "desktop standalone Quick Shell must use 4-side drawer, not phone takeover");
      assert.equal(deskDrawerState.appInert, false, "desktop standalone Quick Shell must not make #app inert");
      assert.equal(deskDrawerState.quickShellFocused, true, "desktop standalone Quick Shell must focus its xterm on open");
      assert.ok((await snap()).ephemeralCreateLog[0].source_binding, "standalone Quick Shell create must pass active terminal source_binding");

      // Reconnecting the underlying main terminal while Quick Shell is open must NOT steal focus!
      const wsBeforeDrop = (await snap()).counters.websockets;
      await control({ session: "ws01", closeLive: "browser_liveness" });
      await waitFixture("ws01 reconnected behind open Quick Shell", (d) => d.counters.websockets > wsBeforeDrop && (d.sessions.find((s) => s.name === "ws01")?.liveAttachments?.length ?? 0) === 1, 8000);
      await deskPage.waitForTimeout(120);
      assert.equal(
        await deskPage.evaluate(() => Boolean(document.querySelector(".persea-quick-shell")?.contains(document.activeElement))),
        true,
        "reconnecting underlying main terminal must NOT steal focus from open desktop Quick Shell",
      );

      // Keep with "Split with this terminal" makes the quick shell a permanent session and promotes /terminal to a 2-pane scratch workspace.
      await deskPage.locator(".persea-quick-shell__btn--keep").click();
      await deskPage.locator('.persea-quick-shell__keep [name="session_name"]').fill("promoted-split");
      await deskPage.locator('.persea-quick-shell__keep [name="destination"]').selectOption({ label: "Split with this terminal" });
      await deskPage.locator('.persea-quick-shell__keep button[type="submit"]').click();

      await deskPage.waitForFunction(() => window.location.pathname === "/workspace"
        && document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2, undefined, { timeout: 8000 });
      const promotedWs = await deskPage.evaluate(() => ({
        sessions: [...document.querySelectorAll(".ws-cell")].map((c) => c.dataset.wsSession).sort(),
        staleStandaloneButtons: document.querySelectorAll(".ws-cell .persea-unified-quick-shell").length,
        staleStandaloneTilesVisible: [...document.querySelectorAll(".ws-cell .persea-unified-sheet__quick-shell")].filter((el) => !el.hidden).length,
      }));
      assert.deepEqual(promotedWs.sessions, ["promoted-split", "ws01"], `Keep must open scratch workspace with original + promoted session (${JSON.stringify(promotedWs)})`);
      assert.equal(promotedWs.staleStandaloneButtons, 0, "reparentTo(workspaceCell=true) must remove standalone >_ Shell button from promoted cell");
      assert.equal(promotedWs.staleStandaloneTilesVisible, 0, "reparentTo(workspaceCell=true) must hide standalone Quick Shell tile in promoted cell");
      assert.deepEqual(deskErrors, [], `desktop standalone Quick Shell errors: ${JSON.stringify(deskErrors)}`);
      await deskCtx.close();
    }

    // --- 27. Auto-Save Workspace Edit comprehensive matrix (v0.1.76):
    //         All close paths keep & save, rename typing vs Enter, immediate reload keepalive flush,
    //         conflict Use theirs / Keep mine + switch block, stale api.list() no-409, unsaved banner. ---
    {
      const countLeaves = (node) => (node.kind === "leaf" ? 1 : node.children.reduce((acc, c) => acc + countLeaves(c), 0));
      const leafNames = (node) => (node.kind === "leaf" ? [node.session.name] : node.children.flatMap(leafNames));
      await control({
        reset: true,
        sessions: ["ws01", "ws02", "ws03", "ws04", "ws05", "ws06"],
        workspace: {
          name: "Alpha",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws01"), leaf("ws02")] },
        },
      });
      await control({
        workspace: {
          name: "Beta",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws05"), leaf("ws06")] },
        },
      });
      const seededSnap = await snap();
      const alphaId = seededSnap.workspaces.find((w) => w.name === "Alpha").workspace_id;
      const betaId = seededSnap.workspaces.find((w) => w.name === "Beta").workspace_id;

      const ctx = await browser.newContext(contextOptions({ viewport: { width: 1280, height: 800 } }));
      const page = await ctx.newPage();
      const autoErrors = [];
      page.on("pageerror", (err) => autoErrors.push(`pageerror: ${err.message}`));
      page.on("console", (msg) => { if (msg.type() === "error" && !/409/.test(msg.text())) autoErrors.push(`console: ${msg.text()}`); });

      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=Alpha`);
      await page.locator(".ws-landing__open").click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);

      // (a) All close paths keep an added pane and save it on the server:
      // 1. Done
      await page.locator(".ws-workspace-edit").click();
      await page.locator('.ws-editor__session-chip[data-ws-session="ws03"] input').check();
      await page.locator(".ws-editor__done").click();
      await page.waitForFunction(() => document.querySelector(".ws-editor")?.hidden === true);
      await waitFixture("close via Done saved ws03", (d) => leafNames(d.workspaces.find((w) => w.workspace_id === alphaId).tree).includes("ws03"));
      // 2. Header ✎ toggle
      await page.locator(".ws-workspace-edit").click();
      await page.locator('.ws-editor__session-chip[data-ws-session="ws04"] input').check();
      await page.locator(".ws-workspace-edit").click();
      await page.waitForFunction(() => document.querySelector(".ws-editor")?.hidden === true);
      await waitFixture("close via ✎ saved ws04", (d) => leafNames(d.workspaces.find((w) => w.workspace_id === alphaId).tree).includes("ws04"));
      // 3. Esc
      await page.locator(".ws-workspace-edit").click();
      await page.locator('.ws-editor__session-chip[data-ws-session="ws04"] input').uncheck();
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.querySelector(".ws-editor")?.hidden === true);
      await waitFixture("close via Esc saved removal of ws04", (d) => !leafNames(d.workspaces.find((w) => w.workspace_id === alphaId).tree).includes("ws04"));
      // 4. Switcher trigger click
      await page.locator(".ws-workspace-edit").click();
      await page.locator('.ws-editor__session-chip[data-ws-session="ws04"] input').check();
      await page.locator(".ws-workspace-switcher__trigger").click();
      await page.waitForFunction(() => document.querySelector(".ws-editor")?.hidden === true && document.querySelector(".ws-workspace-switcher__menu")?.hidden === false);
      await waitFixture("close via switcher open saved ws04", (d) => leafNames(d.workspaces.find((w) => w.workspace_id === alphaId).tree).includes("ws04"));
      await page.keyboard.press("Escape");
      // 5. Workspace tab switch (0ms switch while edit PUT flushes in background!)
      await page.locator(".ws-workspace-edit").click();
      await page.locator('.ws-editor__session-chip[data-ws-session="ws04"] input').uncheck();
      await page.locator('.ws-workspace-tab[data-ws-workspace="Beta"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "Beta" && document.querySelector(".ws-editor")?.hidden === true);
      await waitFixture("close via workspace tab switch saved removal of ws04 on Alpha", (d) => !leafNames(d.workspaces.find((w) => w.workspace_id === alphaId).tree).includes("ws04"));
      // 6. New scratch (via switcher on Beta after editing Beta)
      await page.locator(".ws-workspace-edit").click();
      await page.locator('.ws-editor__session-chip[data-ws-session="ws03"] input').check();
      await page.locator(".ws-workspace-switcher__trigger").click();
      await page.locator(".ws-workspace-switcher__new-scratch").click();
      await page.waitForFunction(() => location.hash.startsWith("#scratch=") && document.querySelector(".ws-editor")?.hidden === true);
      await waitFixture("close via New scratch saved ws03 on Beta", (d) => leafNames(d.workspaces.find((w) => w.workspace_id === betaId).tree).includes("ws03"));

      // Switch back to Alpha and restore clean 2 panes for remaining checks
      await page.locator('.ws-workspace-tab[data-ws-workspace="Alpha"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "Alpha");
      await page.locator(".ws-workspace-edit").click();
      await page.locator('.ws-editor__session-chip[data-ws-session="ws03"] input').uncheck();
      await page.locator(".ws-editor__done").click();
      await waitFixture("Alpha restored to 2 panes", (d) => countLeaves(d.workspaces.find((w) => w.workspace_id === alphaId).tree) === 2);

      // (b) Rename while typing sends ZERO PUT and does not change URL; Enter sends 1 PUT and changes URL once
      await control({ clearWorkspaceWriteLog: true });
      await page.locator(".ws-workspace-edit").click();
      const alphaNameInput = page.locator('input[name="workspace_name"]');
      await alphaNameInput.fill("Alpha Draft Typing");
      await page.waitForTimeout(950);
      assert.equal((await snap()).workspaceWriteLog.length, 0, "typing workspace name must send zero PUT");
      assert.equal(await page.evaluate(() => location.hash), "#name=Alpha", "typing workspace name must not change URL");
      await alphaNameInput.press("Enter");
      await page.waitForFunction(() => location.hash === "#name=Alpha+Draft+Typing");
      const afterEnterRename = await snap();
      assert.equal(afterEnterRename.workspaceWriteLog.length, 1, "Enter on workspace name must send exactly 1 PUT");
      assert.equal(await page.locator(".ws-editor").isHidden(), false, "Enter on workspace name must keep drawer open");
      // Rename back to Alpha
      await alphaNameInput.fill("Alpha");
      await alphaNameInput.press("Enter");
      await page.waitForFunction(() => location.hash === "#name=Alpha");
      await page.locator(".ws-editor__done").click();

      // (c) Immediate reload right after changing a pane label persists via pagehide keepalive flush!
      await page.locator(".ws-workspace-edit").click();
      const ws01LabelInput = page.locator('.ws-editor__pane[data-ws-session="ws01"] .ws-editor__alias input');
      await ws01LabelInput.click();
      await ws01LabelInput.fill("Keepalive Persisted");
      // Reload immediately BEFORE the 800ms label debounce fires and WITHOUT clicking Done!
      await page.reload();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      const afterKeepaliveReload = await waitFixture("immediate reload persisted label via keepalive", (d) =>
        d.workspaces.find((w) => w.workspace_id === alphaId)?.tree?.children?.[0]?.alias_hint === "Keepalive Persisted");
      assert.equal(
        await page.locator('.ws-cell[data-ws-session="ws01"] .ws-cell__hint').textContent(),
        "Keepalive Persisted",
        "immediate reload after changing label must display persisted label",
      );

      // (d) Conflict from another device: exactly 1 PUT (zero auto-retry), workspace switch blocked,
      //     Use theirs adopts remote, Keep mine overwrites cleanly with remote revision!
      await page.locator(".ws-workspace-edit").click();
      const alphaCurrent = afterKeepaliveReload.workspaces.find((w) => w.workspace_id === alphaId);
      const remoteTree = structuredClone(alphaCurrent.tree);
      remoteTree.children[0].alias_hint = "Remote Device Label";
      await control({ workspace: { name: "Alpha", tree: remoteTree } });
      await control({ clearWorkspaceWriteLog: true });
      await page.locator('.ws-editor__session-chip[data-ws-session="ws03"] input').check();
      await page.locator(".ws-editor__conflict").waitFor({ state: "visible" });
      await page.waitForTimeout(450);
      const conflictLog = (await snap()).workspaceWriteLog;
      assert.equal(conflictLog.length, 1, `conflict must send exactly 1 PUT with zero auto-retries (got ${JSON.stringify(conflictLog)})`);
      assert.equal(conflictLog[0].status, 409);
      // Workspace switch while in conflict must stay on Alpha and keep conflict visible
      await page.locator('.ws-workspace-tab[data-ws-workspace="Beta"]').click();
      await page.waitForTimeout(100);
      assert.equal(await page.locator(".ws-workspace-title").textContent(), "Alpha", "workspace switch must be blocked while in conflict");
      assert.equal(await page.locator(".ws-editor__conflict").isVisible(), true);
      // Resolve via Use theirs
      await page.locator(".ws-editor__reload", { hasText: "Use theirs" }).click();
      await page.waitForFunction(() => !document.querySelector(".ws-editor__conflict") && document.querySelectorAll(".ws-cell").length === 2);
      assert.equal(await page.locator('.ws-cell[data-ws-session="ws01"] .ws-cell__hint').textContent(), "Remote Device Label");
      // Trigger second conflict and resolve via Keep mine
      const alphaRevAfterTheirs = (await snap()).workspaces.find((w) => w.workspace_id === alphaId);
      await control({ workspace: { name: "Alpha", tree: alphaRevAfterTheirs.tree } });
      await control({ clearWorkspaceWriteLog: true });
      await page.locator('.ws-editor__session-chip[data-ws-session="ws03"] input').check();
      await page.locator(".ws-editor__conflict").waitFor({ state: "visible" });
      await page.locator(".ws-editor__keep-mine", { hasText: "Keep mine" }).click();
      await page.waitForFunction(() => !document.querySelector(".ws-editor__conflict"));
      const afterKeepMine = await waitFixture("Keep mine saved 3 panes", (d) =>
        leafNames(d.workspaces.find((w) => w.workspace_id === alphaId).tree).includes("ws03"));
      assert.equal(afterKeepMine.workspaceWriteLog.length, 2, `Keep mine must send 1 conflict PUT + 1 resolution PUT (got ${JSON.stringify(afterKeepMine.workspaceWriteLog)})`);
      assert.equal(afterKeepMine.workspaceWriteLog[1].status, 200);
      await page.locator(".ws-editor__done").click();
      await page.waitForFunction(() => document.querySelector(".ws-editor")?.hidden === true);

      // (e) Stale GET /api/workspaces arriving AFTER a save ack must NEVER regress revision or cause 409!
      await page.locator('.ws-workspace-tab[data-ws-workspace="Beta"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "Beta");
      await page.waitForTimeout(150);
      // Deterministically hold GET /api/workspaces (captured at pre-save revision) until AFTER our edit PUT acks!
      await control({ holdWorkspaceList: true, clearWorkspaceWriteLog: true });
      await page.locator('.ws-workspace-tab[data-ws-workspace="Alpha"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "Alpha");
      await waitFixture("stale GET /api/workspaces held in flight", (d) => d.heldWorkspaceLists === 1);
      await page.locator(".ws-workspace-edit").click();
      await page.locator('.ws-editor__session-chip[data-ws-session="ws03"] input').uncheck();
      const firstSaveSnap = await waitFixture("first edit saved before delayed api.list returns", (d) =>
        countLeaves(d.workspaces.find((w) => w.workspace_id === alphaId).tree) === 2);
      const revAfterFirstSave = firstSaveSnap.workspaces.find((w) => w.workspace_id === alphaId).revision;
      // Now release the stale GET /api/workspaces response (captured before revAfterFirstSave) and let it settle
      await control({ releaseWorkspaceList: true });
      await page.waitForTimeout(120);
      await control({ clearWorkspaceWriteLog: true });
      // Now make another edit -> must send If-Match with revAfterFirstSave and get 200 with ZERO 409!
      await page.locator('.ws-editor__session-chip[data-ws-session="ws04"] input').check();
      const afterStaleListSave = await waitFixture("post-stale-list edit saved with zero 409", (d) =>
        leafNames(d.workspaces.find((w) => w.workspace_id === alphaId).tree).includes("ws04"));
      assert.equal(afterStaleListSave.workspaceWriteLog.length, 1);
      assert.equal(afterStaleListSave.workspaceWriteLog[0].ifMatch, `"${revAfterFirstSave}"`,
        `stale api.list() must never regress revision (got ${JSON.stringify(afterStaleListSave.workspaceWriteLog)})`);
      assert.equal(afterStaleListSave.workspaceWriteLog[0].status, 200);
      await page.locator(".ws-editor__done").click();

      // (f) Outside-Edit split automatically persists to the server and survives reload;
      //     opening Edit and clicking Done with no edits sends ZERO extra PUTs!
      await control({ clearWorkspaceWriteLog: true });
      await page.locator('.ws-cell[data-ws-session="ws04"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws04"] .persea-unified-identity__details:not([hidden]) button[aria-label="Split below with ws05"]').click();
      await page.waitForFunction(() => document.querySelectorAll(".ws-cell").length === 4);
      await waitFixture("Outside-Edit split auto-saved 4-pane layout", (d) =>
        countLeaves(d.workspaces.find((w) => w.workspace_id === alphaId).tree) === 4);
      await control({ clearWorkspaceWriteLog: true });
      await page.locator(".ws-workspace-edit").click();
      await page.locator(".ws-editor__done").click();
      await page.waitForFunction(() => document.querySelector(".ws-editor")?.hidden === true);
      await page.waitForTimeout(300);
      assert.equal((await snap()).workspaceWriteLog.length, 0, "Done with no edits must send zero PUT");

      // (h) Post-ship P1 #1 + P2 #3 regressions:
      //     1. Opening the workspace switcher (passive api.list refresh) must NEVER advance
      //        queue.ack past this.record or suppress a 409 conflict on another device's edit!
      //     2. Clicking Revert during a conflict, then Keep mine, must save the REVERTED state!
      const alphaPreSwitcher = (await snap()).workspaces.find((w) => w.workspace_id === alphaId);
      const revBeforeRemote = alphaPreSwitcher.revision;
      const remoteSwitcherTree = structuredClone(alphaPreSwitcher.tree);
      remoteSwitcherTree.children[0].alias_hint = "Remote Before Switcher";
      await control({ workspace: { name: "Alpha", tree: remoteSwitcherTree } });
      // Open & close switcher so refreshWorkspaceList() fetches the newer remote revision!
      await page.locator(".ws-workspace-switcher__trigger").click();
      await page.locator(".ws-workspace-switcher__menu:not([hidden])").waitFor({ state: "visible" });
      await page.waitForTimeout(150);
      await page.keyboard.press("Escape");
      await control({ clearWorkspaceWriteLog: true });
      // Now edit Alpha -> must send If-Match = revBeforeRemote and surface 409 conflict!
      await page.locator(".ws-workspace-edit").click();
      await page.locator('.ws-editor__session-chip[data-ws-session="ws06"] input').check();
      await page.locator(".ws-editor__conflict").waitFor({ state: "visible" });
      const switcherConflictLog = (await snap()).workspaceWriteLog;
      assert.equal(switcherConflictLog.length, 1);
      assert.equal(switcherConflictLog[0].ifMatch, `"${revBeforeRemote}"`,
        `switcher refresh must NOT silently advance CAS revision (got ${JSON.stringify(switcherConflictLog)})`);
      assert.equal(switcherConflictLog[0].status, 409);
      // Click Revert while in conflict -> screen restores 4 panes; then Keep mine -> must save 4 panes (NOT 5)!
      await page.locator(".ws-editor__revert").click();
      await page.waitForFunction(() => document.querySelectorAll(".ws-cell").length === 4);
      await page.locator(".ws-editor__keep-mine").click();
      await page.waitForFunction(() => !document.querySelector(".ws-editor__conflict"));
      const afterRevertKeepMine = await waitFixture("Revert + Keep mine saved reverted 4-pane state", (d) => {
        const w = d.workspaces.find((x) => x.workspace_id === alphaId);
        return w?.revision === revBeforeRemote + 2 && countLeaves(w.tree) === 4;
      });
      assert.equal(leafNames(afterRevertKeepMine.workspaces.find((w) => w.workspace_id === alphaId).tree).includes("ws06"), false,
        "Revert during conflict followed by Keep mine must NOT save the reverted pane ws06");
      await page.locator(".ws-editor__done").click();

      // (i) Post-ship P1 #2 regression:
      //     Outside-Edit swap while an Edit rename is still in flight must build from
      //     queue.desiredSnapshot and auto-save both without reverting the rename!
      await control({ clearWorkspaceWriteLog: true, holdWorkspaceWrite: true });
      await page.locator(".ws-workspace-edit").click();
      const pendingRenameInput = page.locator('input[name="workspace_name"]');
      await pendingRenameInput.fill("Alpha Pending");
      await pendingRenameInput.press("Enter");
      await waitFixture("Edit rename PUT held in flight", (d) => d.heldWorkspaceWrites === 1);
      await page.locator(".ws-editor__done").click();
      await page.waitForFunction(() => document.querySelector(".ws-editor")?.hidden === true);
      // While the rename PUT is STILL held in flight, swap ws01 & ws02 outside Edit (Alt+Shift+F6 -> S)!
      const orderBeforeSwap = await page.evaluate(() => [...document.querySelectorAll(".ws-cell")].map((c) => c.dataset.wsSession));
      await page.locator('.ws-cell[data-ws-session="ws01"] .xterm-screen').click();
      await page.keyboard.press("Alt+Shift+F6");
      await page.keyboard.press("s");
      await page.waitForFunction(
        (prevFirst) => document.querySelector(".ws-cell")?.dataset.wsSession !== prevFirst,
        orderBeforeSwap[0],
      );
      const expectedFirstAfterSwap = await page.evaluate(() => document.querySelector(".ws-cell")?.dataset.wsSession);
      await control({ releaseWorkspaceWrite: true });
      const afterPendingSaveLayout = await waitFixture("Outside-Edit autosave preserved in-flight Edit rename + swapped layout", (d) => {
        const w = d.workspaces.find((x) => x.workspace_id === alphaId);
        return w?.name === "Alpha Pending" && leafNames(w.tree)[0] === expectedFirstAfterSwap;
      });
      assert.ok(afterPendingSaveLayout.workspaceWriteLog.every((e) => e.status === 200),
        `Autosave during in-flight Edit rename must finish with zero 409s (got ${JSON.stringify(afterPendingSaveLayout.workspaceWriteLog)})`);

      // (j) Pending PUT A + newer edit B + immediate reload -> sessionStorage recovery
      //     reconciles cleanly against the server and saves B!
      await control({ clearWorkspaceWriteLog: true, holdWorkspaceWrite: true });
      await page.locator(".ws-workspace-edit").click();
      await page.locator('input[name="workspace_name"]').fill("Alpha");
      await page.locator('input[name="workspace_name"]').press("Enter");
      await waitFixture("PUT A (rename back to Alpha) held in flight", (d) => d.heldWorkspaceWrites === 1);
      await page.locator(".ws-editor__done").click();
      await page.waitForFunction(() => document.querySelector(".ws-editor")?.hidden === true);
      // Queue newer structural edit B (split right with ws06) while PUT A is held, then reload immediately!
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-identity__details:not([hidden]) button[aria-label="Split right with ws06"]').click();
      await page.waitForFunction(() => document.querySelectorAll(".ws-cell").length === 5);
      // Release PUT A once the reloaded document starts its boot GET /api/workspaces:
      // by then, pagehide has deterministically written sessionStorage while PUT A
      // was still held, and releasing PUT A before fulfilling GET /api/workspaces
      // guarantees the server holds A when reload recovery reconciles and saves B!
      await page.route((url) => url.pathname === "/api/workspaces", async (route) => {
        if (route.request().method() === "GET") {
          await control({ releaseWorkspaceWrite: true });
          await waitFixture("PUT A committed before reload list", (d) => d.heldWorkspaceWrites === 0 && d.workspaces.find((x) => x.workspace_id === alphaId)?.name === "Alpha");
        }
        await route.continue();
      }, { times: 1 });
      await page.reload();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 5);
      await waitFixture("Unload recovery persisted edit B (5 panes) after reload", (d) => {
        const w = d.workspaces.find((x) => x.workspace_id === alphaId);
        return w?.name === "Alpha" && countLeaves(w.tree) === 5 && leafNames(w.tree).includes("ws06");
      });
      // Remove ws06 so downstream check (k) starts on clean 4-pane Alpha.
      await page.locator(".ws-workspace-edit").click();
      await page.locator('.ws-editor__session-chip[data-ws-session="ws06"] input').uncheck();
      await page.locator(".ws-editor__done").click();
      await waitFixture("Alpha restored to 4 panes", (d) => {
        const w = d.workspaces.find((x) => x.workspace_id === alphaId);
        return w?.name === "Alpha" && countLeaves(w.tree) === 4;
      });

      // (k) Save switch re-keys synchronously: splitting while the Save switch PUT is held
      //     must NEVER discard the new split when the switch ack lands!
      await control({ clearWorkspaceWriteLog: true, holdWorkspaceWrite: true });
      await page.locator('.ws-cell[data-ws-session="ws02"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws02"] .persea-session-switcher__row[aria-label="Switch to ws06"]').click();
      await page.locator(".ws-workspace-save-switch:not([hidden])").waitFor({ state: "visible" });
      await page.locator(".ws-workspace-save-switch").click();
      await waitFixture("Save switch PUT held in flight", (d) => d.heldWorkspaceWrites === 1);
      // Pane re-keyed synchronously to ws06 -> immediately split right with ws02 while switch PUT is held!
      await page.locator('.ws-cell[data-ws-session="ws06"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws06"] .persea-unified-identity__details:not([hidden]) button[aria-label="Split right with ws02"]').click();
      await page.waitForFunction(() => document.querySelectorAll(".ws-cell").length === 5);
      await control({ releaseWorkspaceWrite: true });
      await waitFixture("Save switch + concurrent split both persisted (5 panes)", (d) => {
        const w = d.workspaces.find((x) => x.workspace_id === alphaId);
        return w && countLeaves(w.tree) === 5 && leafNames(w.tree).includes("ws06") && leafNames(w.tree).includes("ws02");
      });
      assert.equal(await page.locator(".ws-cell").count(), 5, "delayed switch ack must never erase newer concurrent split");
      // Undo once to restore 4 panes cleanly; then adopt a remote edit via workspace tab round-trip
      // and verify Undo is cleared so Undo can never overwrite another device's pane!
      await page.locator(".ws-workspace-undo-layout").click();
      await waitFixture("Undo after concurrent split restored 4 panes", (d) => {
        const w = d.workspaces.find((x) => x.workspace_id === alphaId);
        return w && countLeaves(w.tree) === 4;
      });
      assert.equal(await page.locator(".ws-workspace-undo-layout").isVisible(), true, "Undo still has pre-switch step before remote adoption");
      const alphaBeforeRemoteAdopt = (await snap()).workspaces.find((w) => w.workspace_id === alphaId);
      const remoteAdoptTree = {
        kind: "split", direction: "row", weights: [25, 25, 25, 25],
        children: [leaf("ws01"), leaf("ws02"), leaf("ws04"), leaf("ws05")],
      };
      await control({ workspace: { name: "Alpha", tree: remoteAdoptTree } });
      await page.locator('.ws-workspace-tab[data-ws-workspace="Beta"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "Beta");
      await page.locator('.ws-workspace-tab[data-ws-workspace="Alpha"]').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "Alpha"
        && document.querySelectorAll('.ws-cell[data-ws-state="live"]').length === 4);
      assert.ok((await snap()).workspaces.find((w) => w.workspace_id === alphaId).revision > alphaBeforeRemoteAdopt.revision);
      assert.equal(await page.locator(".ws-workspace-undo-layout").isHidden(), true,
        "Adopting a remote layout must clear Undo so Undo cannot overwrite another device's panes");

      assert.deepEqual(autoErrors, [], `Auto-Save Workspace Edit errors: ${JSON.stringify(autoErrors)}`);
      await ctx.close();

      // (g) Sticky Edit bar + tablet Maximize close path #7: Maximize while editing closes Edit AND saves the added pane!
      if (ENGINE === "chromium") {
        const touchCtx = await browser.newContext(contextOptions({ viewport: { width: 1024, height: 768 }, hasTouch: true, isMobile: true }));
        const touchPage = await touchCtx.newPage();
        const touchErrors = [];
        touchPage.on("pageerror", (err) => touchErrors.push(`pageerror: ${err.message}`));
        touchPage.on("console", (msg) => { if (msg.type() === "error") touchErrors.push(`console: ${msg.text()}`); });
        await touchPage.goto(`${fixture.origin}/workspace?engine=unified-dev#name=Alpha`);
        await touchPage.locator(".ws-landing__open").click();
        await touchPage.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 4);
        await touchPage.locator(".ws-workspace-edit").click();
        await touchPage.locator(".ws-editor:not([hidden])").waitFor();
        const stickyBarPos = await touchPage.evaluate(() => getComputedStyle(document.querySelector(".ws-editor__bar")).position);
        assert.equal(stickyBarPos, "sticky", "Edit drawer bar must be sticky so Done stays reachable while scrolled");
        await touchPage.locator('.ws-editor__session-chip[data-ws-session="ws06"] input').check();
        await touchPage.locator(".ws-workspace-zoom").click();
        await touchPage.waitForFunction(() => document.querySelector(".ws-editor")?.hidden === true && document.querySelector(".ws-root")?.dataset.wsZoomed === "true");
        await waitFixture("close via Maximize on tablet saved ws06", (d) =>
          leafNames(d.workspaces.find((w) => w.workspace_id === alphaId).tree).includes("ws06"));
        assert.deepEqual(touchErrors, [], `Touch Maximize Edit auto-save errors: ${JSON.stringify(touchErrors)}`);
        await touchCtx.close();
      }
    }

    // 28. v0.1.78 Quick Shell upgrades & modern folder icon consistency:
    //   (a) Per-shell View & size (WxH) popover in Quick Shell (folded desktop + narrow),
    //       unclipped, per-shell font isolation & localStorage persistence across reload,
    //       and font override cleanup on scrap.
    //   (b) Workspace-scoped Quick Shells with per-workspace open/minimized state memory
    //       plus "Other workspaces (N)" escape hatch (Move here + Scrap).
    //   (c) Birth-fitted tmux geometry (columns/rows sent at birth) & wider 52vw side-dock default.
    //   (d) Modern folder SVG icon consistency across Dashboard, switcher dropdown, and workspace tabs.
    {
      await control({
        reset: true,
        canCreateEphemeral: true,
        sessions: ["ws01", "ws02", "ws05", "ws06"],
        workspace: {
          name: "Alpha",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws01"), leaf("ws02")] },
        },
      });
      await control({
        workspace: {
          name: "Beta",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws05"), leaf("ws06")] },
        },
      });
      const ctx = await browser.newContext(contextOptions({ viewport: { width: 1280, height: 800 } }));
      const page = await ctx.newPage();
      const qsErrors = [];
      page.on("pageerror", (err) => qsErrors.push(`pageerror: ${err.message}`));
      page.on("console", (msg) => { if (msg.type() === "error") qsErrors.push(`console: ${msg.text()}`); });

      // (d) Dashboard Workspaces section heading + cards carry consistent modern folder SVG icons.
      await page.goto(`${fixture.origin}/`, { waitUntil: "load" });
      await page.locator(".session-card").first().waitFor();
      await page.getByRole("button", { name: "Workspaces", exact: true }).click();
      await page.waitForSelector(".workspace-panel__item .workspace-panel__open");
      const dashIcons = await page.evaluate(() => ({
        headingFolder: Boolean(document.querySelector(".workspace-panel__heading svg.ws-folder-icon")),
        cardFolders: document.querySelectorAll(".workspace-panel__open svg.ws-folder-icon").length,
        cardCount: document.querySelectorAll(".workspace-panel__item").length,
      }));
      assert.equal(dashIcons.headingFolder, true, "Dashboard Workspaces heading must display modern folder icon");
      assert.equal(dashIcons.cardFolders, dashIcons.cardCount, "Every Dashboard workspace card link must display modern folder icon");

      // Open Workspace Alpha (2 panes) directly from Dashboard, and verify Beta exists for switching.
      const beforeWs = await snap();
      const alphaRec = beforeWs.workspaces.find((w) => w.name === "Alpha");
      const betaRec = beforeWs.workspaces.find((w) => w.name === "Beta");
      assert.ok(alphaRec && betaRec, "Alpha and Beta workspaces must exist");
      await page.locator('.workspace-panel__open', { hasText: "Alpha" }).click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);

      // Verify switcher dropdown items also render modern folder icons (open for Alpha, closed for Beta).
      await page.locator(".ws-workspace-switcher__trigger").click();
      await page.locator(".ws-workspace-switcher__menu:not([hidden])").waitFor();
      const switcherIcons = await page.evaluate(() => ({
        alphaVariant: document.querySelector('.ws-workspace-switcher__item[data-ws-workspace="Alpha"] svg.ws-folder-icon')?.dataset.wsFolderVariant ?? "",
        betaVariant: document.querySelector('.ws-workspace-switcher__item[data-ws-workspace="Beta"] svg.ws-folder-icon')?.dataset.wsFolderVariant ?? "",
      }));
      assert.equal(switcherIcons.alphaVariant, "open", "Current workspace in switcher must use open folder icon");
      assert.equal(switcherIcons.betaVariant, "closed", "Inactive workspace in switcher must use closed folder icon");
      await page.keyboard.press("Escape");

      // (a) & (c): Open Quick Shell in Alpha -> verify birth geometry & workspace_scope sent!
      const trigger = page.locator(".ws-workspace-quick-shell");
      await trigger.waitFor({ state: "visible" });
      await trigger.click();
      const drawer = page.locator(".persea-quick-shell");
      await drawer.waitFor({ state: "visible" });
      await page.waitForFunction(() => document.querySelector(".persea-quick-shell .xterm-rows")?.textContent?.includes("quick-shell"));

      const createSnap1 = await snap();
      assert.equal(createSnap1.ephemeralCreateLog.length, 1);
      const create1 = createSnap1.ephemeralCreateLog[0];
      assert.equal(create1.workspace_scope, `ws:${alphaRec.workspace_id}`, "Quick Shell must be tagged with Alpha's workspace_scope");
      assert.ok(create1.columns >= 80 && create1.columns <= 200, `Birth columns must be fitted in [80..200], got ${create1.columns}`);
      assert.ok(create1.rows >= 20 && create1.rows <= 60, `Birth rows must be fitted in [20..60], got ${create1.rows}`);

      // Verify wider default side-dock width (52vw -> ~666px at 1280px, min-width >= 460px).
      const dockRightBtn = page.locator('.persea-quick-shell__docks .persea-quick-shell__btn--dock[data-dock-target="right"]');
      if (await dockRightBtn.isVisible().catch(() => false)) {
        await dockRightBtn.click();
      } else {
        await page.locator(".persea-quick-shell__btn--layout").click();
        await page.locator('.persea-quick-shell__layout-menu .persea-quick-shell__btn--dock[data-dock-target="right"]').click();
      }
      await page.waitForTimeout(80);
      const rightDockWidth = await page.evaluate(() => Math.round(document.querySelector(".persea-quick-shell")?.getBoundingClientRect().width ?? 0));
      assert.ok(rightDockWidth >= 640 && rightDockWidth <= 700, `Default right side-dock must be ~52vw (~666px at 1280px), got ${rightDockWidth}px`);

      // Switch back to bottom dock (1280px wide -> folded header) and test View & size (WxH) popover!
      await page.locator(".persea-quick-shell__btn--layout").click();
      await page.locator('.persea-quick-shell__layout-menu .persea-quick-shell__btn--dock[data-dock-target="bottom"]').click();
      await page.waitForTimeout(80);

      const viewDisclosure = page.locator(".persea-quick-shell__pane:not([hidden]) button.persea-unified-geometry");
      await viewDisclosure.waitFor({ state: "visible" });
      await viewDisclosure.click();
      const viewPopover = page.locator(".persea-quick-shell__pane:not([hidden]) .persea-unified-view-popover");
      await viewPopover.waitFor({ state: "visible" });
      const popMetrics = await page.evaluate(() => {
        const pop = document.querySelector(".persea-quick-shell__pane:not([hidden]) .persea-unified-view-popover");
        const surf = document.querySelector(".persea-quick-shell__surface");
        const pr = pop?.getBoundingClientRect();
        const sr = surf?.getBoundingClientRect();
        return {
          width: Math.round(pr?.width ?? 0),
          height: Math.round(pr?.height ?? 0),
          insideDrawerX: Boolean(pr && sr && pr.left >= sr.left - 2 && pr.right <= sr.right + 2),
          insideDrawerBottom: Boolean(pr && sr && pr.bottom <= sr.bottom + 2),
          hasZoomIn: Boolean(pop?.querySelector(".persea-unified-view-popover__zoom-in")),
          hasSizeForm: Boolean(pop?.querySelector(".persea-unified-size")),
        };
      });
      assert.ok(popMetrics.width >= 220 && popMetrics.height >= 100, `Folded Quick Shell View popover must render unclipped (${JSON.stringify(popMetrics)})`);
      assert.equal(popMetrics.insideDrawerX, true, `View popover must stay inside drawer horizontally (${JSON.stringify(popMetrics)})`);
      assert.equal(popMetrics.insideDrawerBottom, true, `View popover must stay inside drawer vertically (${JSON.stringify(popMetrics)})`);
      assert.equal(popMetrics.hasZoomIn && popMetrics.hasSizeForm, true, "View popover must include both Font zoom and Tmux size controls");

      // Increase font on Quick Shell #1 -> isolated to Quick Shell #1, persisted in localStorage!
      await viewPopover.locator(".persea-unified-view-popover__zoom-in").click();
      await viewPopover.locator(".persea-unified-view-popover__zoom-in").click();
      await page.waitForTimeout(80);
      const fontAfterZoom = await page.evaluate(() => {
        const qsTerm = document.querySelector(".persea-quick-shell__pane:not([hidden]) .persea-unified-terminal");
        const wsTerm = document.querySelector(".ws-cell .persea-unified-terminal");
        const stored = JSON.parse(localStorage.getItem("persea-terminal.font.quickshell.v1") || "[]");
        return {
          qsFontSource: qsTerm?.dataset.fontSource ?? "",
          qsFontBaseline: qsTerm?.dataset.fontBaseline ?? "",
          wsFontSource: wsTerm?.dataset.fontSource ?? "",
          storedCount: stored.length,
        };
      });
      assert.equal(fontAfterZoom.qsFontSource, "terminal", "Zooming Quick Shell font must set terminal font override");
      assert.equal(fontAfterZoom.wsFontSource, "default", "Zooming Quick Shell font must never affect workspace panes");
      assert.equal(fontAfterZoom.storedCount, 1, "Quick Shell font override must persist in localStorage bucket");
      // Close popover via Escape before testing short-drawer folded mode and spawning tab 2.
      await page.keyboard.press("Escape");

      // Short-drawer folded mode (800x480 -> data-short="true"): WxH View & size popover and Paste must remain visible & unclipped!
      await page.setViewportSize({ width: 800, height: 480 });
      await page.waitForFunction(() => document.querySelector(".persea-quick-shell")?.dataset.short === "true");
      await viewDisclosure.waitFor({ state: "visible" });
      await viewDisclosure.click();
      await viewPopover.waitFor({ state: "visible" });
      const shortPopMetrics = await page.evaluate(() => {
        const pop = document.querySelector(".persea-quick-shell__pane:not([hidden]) .persea-unified-view-popover");
        const surf = document.querySelector(".persea-quick-shell__surface");
        const paste = document.querySelector(".persea-quick-shell__pane:not([hidden]) .persea-unified-toolbar-paste");
        const pr = pop?.getBoundingClientRect();
        const sr = surf?.getBoundingClientRect();
        const par = paste?.getBoundingClientRect();
        return {
          width: Math.round(pr?.width ?? 0),
          height: Math.round(pr?.height ?? 0),
          insideDrawerX: Boolean(pr && sr && pr.left >= sr.left - 2 && pr.right <= sr.right + 2),
          insideDrawerBottom: Boolean(pr && sr && pr.bottom <= sr.bottom + 2),
          pasteVisible: Boolean(par && par.width > 16 && par.height > 16),
        };
      });
      assert.ok(shortPopMetrics.width >= 220 && shortPopMetrics.height >= 100, `Short-drawer folded View popover must render unclipped (${JSON.stringify(shortPopMetrics)})`);
      assert.equal(shortPopMetrics.insideDrawerX && shortPopMetrics.insideDrawerBottom, true, `Short-drawer View popover must stay within drawer bounds (${JSON.stringify(shortPopMetrics)})`);
      assert.equal(shortPopMetrics.pasteVisible, true, `Short-drawer folded toolbar must keep Paste visible (${JSON.stringify(shortPopMetrics)})`);
      await page.keyboard.press("Escape");
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.waitForFunction(() => document.querySelector(".persea-quick-shell")?.dataset.short !== "true");

      // Spawn Quick Shell #2 in Alpha -> must NOT inherit Quick Shell #1's font override!
      await page.locator(".persea-quick-shell__btn--new").click();
      await page.waitForFunction(() => document.querySelectorAll('.persea-quick-shell__tab-item[data-state="live"]').length === 2, undefined, { timeout: 5000 });
      const qs2FontSource = await page.evaluate(() => document.querySelector(".persea-quick-shell__pane:not([hidden]) .persea-unified-terminal")?.dataset.fontSource ?? "");
      assert.equal(qs2FontSource, "default", "Second Quick Shell must keep default font independently of Quick Shell #1");

      // Reload Alpha -> open drawer -> switch back to Quick Shell #1 -> persisted font override survives reload!
      await page.reload({ waitUntil: "load" });
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      await trigger.waitFor({ state: "visible" });
      await trigger.click();
      await drawer.waitFor({ state: "visible" });
      await page.waitForFunction(() => document.querySelectorAll('.persea-quick-shell__tablist button[role="tab"]').length === 2);
      await page.locator('.persea-quick-shell__tablist button[role="tab"]').nth(0).click();
      await page.waitForFunction(() => {
        const activeTerm = document.querySelector(".persea-quick-shell__pane:not([hidden]) .persea-unified-terminal");
        return activeTerm?.dataset.fontSource === "terminal";
      }, undefined, { timeout: 5000 });

      // Scrap Quick Shell #1 -> its localStorage font override must be pruned cleanly!
      await page.locator(".persea-quick-shell__tab-scrap").nth(0).click();
      await page.waitForFunction(() => document.querySelectorAll('.persea-quick-shell__tablist button[role="tab"]').length === 1, undefined, { timeout: 5000 });
      const storedAfterScrap = await page.evaluate(() => JSON.parse(localStorage.getItem("persea-terminal.font.quickshell.v1") || "[]").length);
      assert.equal(storedAfterScrap, 0, "Scrapping Quick Shell must remove its per-shell font override from localStorage");

      // (b) Workspace scoping + per-workspace open/minimized state memory + "Other workspaces (N)" escape hatch!
      // Alpha currently has 1 Quick Shell and drawer is OPEN. Switch to Beta -> drawer must HIDE and Beta badge must show 0!
      await page.locator('.ws-workspace-tab[data-ws-workspace="Beta"]').click();
      await page.waitForFunction(() => document.querySelector('.ws-workspace-tab[data-ws-current="true"]')?.dataset.wsWorkspace === "Beta");
      await drawer.waitFor({ state: "hidden", timeout: 3000 });
      const betaBadge = await page.evaluate(() => ({
        liveAttr: document.querySelector(".ws-workspace-quick-shell")?.dataset.wsQuickShellLive ?? null,
        dotHidden: document.querySelector(".ws-workspace-quick-shell__dot")?.hidden,
      }));
      assert.equal(betaBadge.liveAttr, null, "Switching to Beta must show 0 live Quick Shells for Beta");
      assert.equal(betaBadge.dotHidden, true, "Beta must not show Alpha's Quick Shell dot");

      // Switch back to Alpha -> Alpha's Quick Shell drawer MUST automatically re-open (remembered open state)!
      await page.locator('.ws-workspace-tab[data-ws-workspace="Alpha"]').click();
      await page.waitForFunction(() => document.querySelector('.ws-workspace-tab[data-ws-current="true"]')?.dataset.wsWorkspace === "Alpha");
      await drawer.waitFor({ state: "visible", timeout: 3000 });
      assert.equal(await page.locator('.persea-quick-shell__tablist button[role="tab"]').count(), 1, "Returning to Alpha must restore Alpha's Quick Shell");

      // Now minimize Alpha's Quick Shell -> switch to Beta -> open Beta's own Quick Shell!
      await page.locator(".persea-quick-shell__btn--minimize").click();
      await drawer.waitFor({ state: "hidden" });
      await page.locator('.ws-workspace-tab[data-ws-workspace="Beta"]').click();
      await page.waitForFunction(() => document.querySelector('.ws-workspace-tab[data-ws-current="true"]')?.dataset.wsWorkspace === "Beta");
      await trigger.click();
      await drawer.waitFor({ state: "visible" });
      await page.waitForFunction(() => document.querySelector(".persea-quick-shell .xterm-rows")?.textContent?.includes("quick-shell"));
      assert.equal(await page.locator('.persea-quick-shell__tablist button[role="tab"]').count(), 1, "Beta must see only Beta's Quick Shell tab");

      // Open Beta's ▾ menu -> must expose "Other workspaces (1)" listing Alpha's shell with Move here & Scrap!
      const menuBtn = page.locator(".persea-quick-shell__btn--new-menu");
      await menuBtn.waitFor({ state: "visible" });
      await menuBtn.click();
      const otherSection = page.locator(".persea-quick-shell__realm-menu .persea-quick-shell__other-row");
      await otherSection.waitFor({ state: "visible" });
      const otherText = await page.locator(".persea-quick-shell__realm-menu").textContent();
      assert.ok(otherText.includes("Other workspaces (1)") && otherText.includes("Alpha"), `Other workspaces menu must list Alpha's shell (got ${JSON.stringify(otherText)})`);
      await page.keyboard.press("Escape");
      assert.equal(await drawer.isVisible(), true, "Pressing Escape on Other workspaces menu must close only the menu, not minimize the drawer");
      assert.equal(await page.locator(".persea-quick-shell__realm-menu").isHidden(), true, "Other workspaces menu must hide after Escape");

      // Switch back to Alpha -> Alpha was MINIMIZED, so drawer must stay HIDDEN (respecting minimized choice)!
      await page.locator('.ws-workspace-tab[data-ws-workspace="Alpha"]').click();
      await page.waitForFunction(() => document.querySelector('.ws-workspace-tab[data-ws-current="true"]')?.dataset.wsWorkspace === "Alpha");
      await page.waitForTimeout(150);
      assert.equal(await drawer.isVisible(), false, "Returning to Alpha after minimizing must keep drawer minimized");
      assert.equal(await page.evaluate(() => document.querySelector(".ws-workspace-quick-shell")?.dataset.wsQuickShellLive), "true", "Minimized Alpha must still show amber dot");

      // Switch back to Beta -> Beta was left OPEN, so Beta's drawer MUST automatically re-open!
      await page.locator('.ws-workspace-tab[data-ws-workspace="Beta"]').click();
      await page.waitForFunction(() => document.querySelector('.ws-workspace-tab[data-ws-current="true"]')?.dataset.wsWorkspace === "Beta");
      await drawer.waitFor({ state: "visible", timeout: 3000 });

      // Click "Move here" on Alpha's shell from Beta's Other workspaces menu -> moves it into Beta!
      await menuBtn.click();
      await page.locator(".persea-quick-shell__realm-menu .persea-quick-shell__other-btn--move").click();
      await page.waitForFunction(() => document.querySelectorAll('.persea-quick-shell__tablist button[role="tab"]').length === 2, undefined, { timeout: 5000 });
      const afterMove = await snap();
      assert.ok(afterMove.ephemeralShells.every((s) => s.workspaceScope === `ws:${betaRec.workspace_id}`), "Moved shell must update workspace_scope on server to Beta");

      // Legacy pre-v0.1.78 unscoped shell compatibility: clear scope on one shell, reload Alpha,
      // confirm it stays visible on Alpha's badge and gets claimed to Alpha on open without creating a duplicate.
      const legacyTarget = afterMove.ephemeralShells[0];
      await control({ clearEphemeralScope: legacyTarget.sessionId });
      await page.locator('.ws-workspace-tab[data-ws-workspace="Alpha"]').click();
      await page.waitForFunction(() => document.querySelector('.ws-workspace-tab[data-ws-current="true"]')?.dataset.wsWorkspace === "Alpha");
      await page.waitForFunction(() => document.querySelector(".ws-workspace-quick-shell")?.dataset.wsQuickShellLive === "true", undefined, { timeout: 5000 });
      await page.reload({ waitUntil: "load" });
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      await page.waitForFunction(() => document.querySelector(".ws-workspace-quick-shell")?.dataset.wsQuickShellLive === "true", undefined, { timeout: 5000 });
      const createsBeforeClaim = (await snap()).ephemeralCreateLog.length;
      await trigger.click();
      await drawer.waitFor({ state: "visible" });
      await page.waitForFunction(() => document.querySelectorAll('.persea-quick-shell__tablist button[role="tab"]').length === 1, undefined, { timeout: 5000 });
      const claimDeadline = Date.now() + 5000;
      let afterClaim = await snap();
      let claimedShell = afterClaim.ephemeralShells.find((s) => s.sessionId === legacyTarget.sessionId);
      while (claimedShell?.workspaceScope !== `ws:${alphaRec.workspace_id}` && Date.now() < claimDeadline) {
        await page.waitForTimeout(25);
        afterClaim = await snap();
        claimedShell = afterClaim.ephemeralShells.find((s) => s.sessionId === legacyTarget.sessionId);
      }
      assert.equal(afterClaim.ephemeralCreateLog.length, createsBeforeClaim, "Claiming a legacy unscoped shell must not spawn a duplicate");
      assert.equal(claimedShell?.workspaceScope, `ws:${alphaRec.workspace_id}`, "Opening Alpha with a legacy unscoped shell must claim it for Alpha");

      assert.deepEqual(qsErrors, [], `v0.1.78 Quick Shell & folder icon errors: ${JSON.stringify(qsErrors)}`);
      await ctx.close();
    }

    // =========================================================================
    // Test v0.1.81: P1-4 Browser Back drains queued rename + P1-5 Keep workspace fence
    // =========================================================================
    {
      await control({
        reset: true,
        canCreateEphemeral: true,
        sessions: ["ws01", "ws02", "ws05", "ws06"],
        workspace: {
          name: "Alpha",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws01"), leaf("ws02")] },
        },
      });
      await control({
        workspace: {
          name: "Beta",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws05"), leaf("ws06")] },
        },
      });

      const ctx = await browser.newContext(contextOptions({ viewport: { width: 1280, height: 800 } }));
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(String(e)));

      // Open Alpha, then navigate to Beta via workspace strip (creates history entry Alpha -> Beta).
      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=Alpha`, { waitUntil: "load" });
      await page.locator(".ws-landing__open").click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      await page.locator('.ws-workspace-tab[data-ws-workspace="Beta"]').click();
      await page.waitForFunction(() => document.querySelector('.ws-workspace-tab[data-ws-current="true"]')?.dataset.wsWorkspace === "Beta");
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      const betaId = (await snap()).workspaces.find((w) => w.name === "Beta")?.workspace_id;
      assert.ok(betaId, "P1-4: missing Beta workspace id");

      // P1-4: Hold Beta's first PUT, edit name -> "BetaOne" (in-flight), type "BetaTwo" (queued),
      // then hit Browser Back (popstate -> Alpha) BEFORE releasing PUT #1!
      await page.locator(".ws-workspace-edit").click();
      const nameInput = page.locator('.ws-editor input[name="workspace_name"]');
      await nameInput.waitFor({ state: "visible" });
      await control({ clearWorkspaceWriteLog: true, holdWorkspaceWrite: true });
      await nameInput.fill("BetaOne");
      await nameInput.press("Enter");
      const put1Deadline = Date.now() + 5000;
      while ((await snap()).heldWorkspaceWrites < 1 && Date.now() < put1Deadline) {
        await page.waitForTimeout(25);
      }
      assert.equal((await snap()).heldWorkspaceWrites, 1, "P1-4: first PUT must be held in flight");
      // Type second desired name while first PUT is held, then trigger Browser Back immediately!
      await nameInput.fill("BetaTwo");
      await page.goBack();
      await page.waitForFunction(() => window.location.hash.includes("Alpha"), undefined, { timeout: 5000 });
      // Release held PUT #1 -> detached save queue must finish BetaOne AND follow up with BetaTwo!
      await control({ releaseWorkspaceWrite: true });
      const drainDeadline = Date.now() + 5000;
      let latestSnap = await snap();
      while (latestSnap.workspaces.find((w) => w.workspace_id === betaId)?.name !== "BetaTwo" && Date.now() < drainDeadline) {
        await page.waitForTimeout(25);
        latestSnap = await snap();
      }
      assert.equal(
        latestSnap.workspaces.find((w) => w.workspace_id === betaId)?.name,
        "BetaTwo",
        `P1-4: Browser Back dropped queued rename (writes=${JSON.stringify(latestSnap.workspaceWriteLog)})`,
      );

      // P1-5: Open Alpha (from Back landing card), launch Quick Shell, trigger Keep with
      // delayed inventory, switch to BetaTwo mid-flight -> BetaTwo must NEVER receive Alpha's split!
      const openBtn = page.locator(".ws-landing__open");
      if (await openBtn.isVisible().catch(() => false)) {
        await openBtn.click();
      }
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2, undefined, { timeout: 5000 });
      await page.locator(".ws-workspace-quick-shell").click();
      await page.locator(".persea-quick-shell__surface").waitFor({ state: "visible", timeout: 5000 });
      await page.waitForFunction(() => document.querySelectorAll('.persea-quick-shell__tablist button[role="tab"]').length === 1, undefined, { timeout: 5000 });
      await page.locator(".persea-quick-shell__btn--keep").click();
      const keepInput = page.locator('.persea-quick-shell__keep [name="session_name"]');
      await keepInput.waitFor({ state: "visible" });
      await keepInput.fill("kept-from-alpha");
      // Hold post-promote inventory refresh so operator switches to BetaTwo while Keep is in flight!
      await control({ holdInventoryMs: 600 });
      await page.locator('.persea-quick-shell__keep button[type="submit"]').click();
      await page.waitForTimeout(80);
      await page.locator('.ws-workspace-tab[data-ws-workspace="BetaTwo"]').click();
      await page.waitForFunction(() => document.querySelector('.ws-workspace-tab[data-ws-current="true"]')?.dataset.wsWorkspace === "BetaTwo", undefined, { timeout: 5000 });
      await page.waitForTimeout(850);
      const betaPaneCount = await page.locator(".ws-cell").count();
      assert.equal(betaPaneCount, 2, `P1-5: Keep from Alpha leaked a split pane into BetaTwo (panes=${betaPaneCount})`);
      assert.deepEqual(errors, [], `v0.1.81 P1-4/P1-5 errors: ${JSON.stringify(errors)}`);
      await ctx.close();
    }

    // =========================================================================
    // Test v0.1.82: COMMIT->catching_up vs MODE->live, mixed readiness,
    // crowded tab attention, switcher keyboard nav, and background save/split notices
    // =========================================================================
    {
      await control({
        reset: true,
        canCreateEphemeral: true,
        sessions: ["ws01", "ws02", "ws03", "ws04", "ws05", "ws06"],
        workspace: {
          name: "AlphaReady",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws01"), leaf("ws02")] },
        },
      });
      await control({
        workspace: {
          name: "BetaReady",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws03"), leaf("ws04")] },
        },
      });
      for (const extraName of ["GammaExtra", "DeltaExtra", "EpsilonExtra", "ZetaExtra"]) {
        await control({
          workspace: {
            name: extraName,
            tree: leaf("ws05"),
          },
        });
      }

      // Hold MODE on ws01 so we observe COMMIT -> catching_up before MODE -> live (even on slower WebKit CI)!
      await control({ session: "ws01", holdModeMs: 2500 });

      const ctx = await browser.newContext(contextOptions({ viewport: { width: 1280, height: 800 } }));
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(String(e)));

      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=AlphaReady`, { waitUntil: "load" });
      await page.locator(".ws-landing__open").click();

      // ws01 holds in catching_up with recovery pill + readiness badge before MODE arrives!
      await page.waitForFunction(() => {
        const c1 = document.querySelector('.ws-cell[data-ws-session="ws01"]');
        return c1?.dataset.wsState === "catching_up";
      }, undefined, { timeout: 8000 });
      const catchingUpCheck = await page.evaluate(() => {
        const c1 = document.querySelector('.ws-cell[data-ws-session="ws01"]');
        const pills = c1?.querySelectorAll(".ws-cell__recovery-pill").length;
        const tag = c1?.querySelector(".persea-unified-tag");
        const readiness = c1?.querySelector(".persea-unified-tag__readiness");
        return {
          surface: c1?.dataset.wsSurface ?? "",
          pills,
          tagReadiness: tag?.dataset.readiness ?? "",
          badgeHidden: readiness?.hidden ?? true,
          badgeText: readiness?.textContent?.trim() ?? "",
        };
      });
      assert.equal(catchingUpCheck.surface, "live", `catching_up after COMMIT must retain live surface (${JSON.stringify(catchingUpCheck)})`);
      assert.equal(catchingUpCheck.pills, 0, `the cell must not add a second status pill (${JSON.stringify(catchingUpCheck)})`);
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-connection')?.textContent === "Loading history\u2026", undefined, { timeout: 2000 });
      assert.equal(catchingUpCheck.tagReadiness, "catching_up");
      assert.equal(catchingUpCheck.badgeHidden, false);
      assert.equal(catchingUpCheck.badgeText, "Catching up");

      // Once MODE arrives, ws01 flips cleanly to live + Control (badge hidden, pill hidden).
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2, undefined, { timeout: 10000 });
      const liveCheck = await page.evaluate(() => {
        const c1 = document.querySelector('.ws-cell[data-ws-session="ws01"]');
        const pills = c1?.querySelectorAll(".ws-cell__recovery-pill").length;
        const tag = c1?.querySelector(".persea-unified-tag");
        const readiness = c1?.querySelector(".persea-unified-tag__readiness");
        return {
          pills,
          tagReadiness: tag?.dataset.readiness ?? "",
          badgeHidden: readiness?.hidden ?? false,
        };
      });
      assert.equal(liveCheck.pills, 0);
      assert.equal(liveCheck.tagReadiness, "control");
      assert.equal(liveCheck.badgeHidden, true);

      // Workspace switcher keyboard navigation (ArrowDown + Enter) + mixed readiness summary!
      await page.locator(".ws-workspace-switcher__trigger").click();
      await page.locator(".ws-workspace-switcher__menu:not([hidden])").waitFor({ state: "visible" });
      const alphaReadiness = await page.locator('.ws-workspace-switcher__item[data-ws-workspace="AlphaReady"] .ws-workspace-switcher__readiness').textContent();
      assert.ok(alphaReadiness && alphaReadiness.includes("2 live"), `Current workspace readiness must show '2 live' (got ${JSON.stringify(alphaReadiness)})`);
      const wsSearch = page.locator(".ws-workspace-switcher__search");
      await wsSearch.fill("BetaReady");
      await wsSearch.press("ArrowDown");
      const wsActive = await page.evaluate(() => {
        const search = document.querySelector(".ws-workspace-switcher__search");
        const active = document.querySelector('.ws-workspace-switcher__item[data-keyboard-active="true"]');
        return { ws: active?.dataset.wsWorkspace ?? "", descendant: search?.getAttribute("aria-activedescendant") ?? "", id: active?.id ?? "" };
      });
      assert.equal(wsActive.ws, "BetaReady");
      assert.equal(wsActive.descendant, wsActive.id);
      await wsSearch.press("Enter");
      await page.waitForFunction(() => document.querySelector('.ws-workspace-tab[data-ws-current="true"]')?.dataset.wsWorkspace === "BetaReady"
        && document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2, undefined, { timeout: 5000 });

      // Close ws04 terminally (generation_failed) -> BetaReady tab gets data-ws-attention="true", switcher shows "1 live · 1 disconnected".
      await control({ session: "ws04", closeLive: "generation_failed" });
      await page.waitForFunction(() => document.querySelector('.ws-workspace-tab[data-ws-workspace="BetaReady"]')?.dataset.wsAttention === "true", undefined, { timeout: 5000 });
      await page.locator(".ws-workspace-switcher__trigger").click();
      await page.locator(".ws-workspace-switcher__menu:not([hidden])").waitFor({ state: "visible" });
      const mixedSummary = await page.evaluate(() => ({
        beta: document.querySelector('.ws-workspace-switcher__item[data-ws-workspace="BetaReady"] .ws-workspace-switcher__readiness')?.textContent ?? "",
        alpha: document.querySelector('.ws-workspace-switcher__item[data-ws-workspace="AlphaReady"] .ws-workspace-switcher__readiness')?.textContent ?? "",
        alphaWarmTag: document.querySelector('.ws-workspace-switcher__item[data-ws-workspace="AlphaReady"] .ws-workspace-switcher__warm-tag')?.textContent ?? "",
      }));
      assert.ok(mixedSummary.beta.includes("1 live") && mixedSummary.beta.includes("1 disconnected"), `BetaReady must show mixed readiness (${JSON.stringify(mixedSummary)})`);
      assert.ok(mixedSummary.alpha.includes("2 live"), `Warm AlphaReady must show '2 live' readiness (${JSON.stringify(mixedSummary)})`);
      assert.equal(mixedSummary.alphaWarmTag, "Live", "Existing Live warm-tag contract must remain intact");
      await page.keyboard.press("Escape");

      // Delayed background save feedback: hold PUT on BetaReady, switch to AlphaReady, release -> header shows "Saved changes to BetaRenamed"!
      await page.locator(".ws-workspace-edit").click();
      const editName = page.locator('.ws-editor input[name="workspace_name"]');
      await editName.waitFor({ state: "visible" });
      await control({ holdWorkspaceWrite: true });
      await editName.fill("BetaRenamed");
      await editName.press("Enter");
      const holdDeadline = Date.now() + 5000;
      while ((await snap()).heldWorkspaceWrites < 1 && Date.now() < holdDeadline) await page.waitForTimeout(25);
      await page.locator('.ws-workspace-tab[data-ws-workspace="AlphaReady"]').click();
      await page.waitForFunction(() => document.querySelector('.ws-workspace-tab[data-ws-current="true"]')?.dataset.wsWorkspace === "AlphaReady", undefined, { timeout: 5000 });
      // Also verify zoomed overflow badge preserves attention signal when BetaReady (with closed ws04) is hidden in overflow.
      await page.locator('.ws-cell[data-ws-session="ws01"] .ws-cell__zoom').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-header")?.dataset.wsZoomed === "true", undefined, { timeout: 5000 });
      const zoomedOverflow = await page.evaluate(() => ({
        hidden: document.querySelector(".ws-workspace-switcher__overflow")?.hidden ?? true,
        text: document.querySelector(".ws-workspace-switcher__overflow")?.textContent ?? "",
      }));
      assert.equal(zoomedOverflow.hidden, false, `Zoomed header must show overflow count (${JSON.stringify(zoomedOverflow)})`);
      await page.locator(".ws-workspace-zoom").click();
      await control({ releaseWorkspaceWrite: true });
      await page.waitForFunction(() => {
        const notice = document.querySelector(".ws-workspace-notice");
        return notice && !notice.hidden && notice.textContent?.includes("Saved changes to BetaRenamed");
      }, undefined, { timeout: 5000 });

      // Keep names the workspace that the session was added to.
      await page.locator(".ws-workspace-quick-shell").click();
      await page.locator(".persea-quick-shell__surface").waitFor({ state: "visible", timeout: 5000 });
      await page.waitForFunction(() => document.querySelectorAll('.persea-quick-shell__tablist button[role="tab"]').length === 1, undefined, { timeout: 5000 });
      await page.locator(".persea-quick-shell__btn--keep").click();
      const ksInput = page.locator('.persea-quick-shell__keep [name="session_name"]');
      await ksInput.waitFor({ state: "visible" });
      await ksInput.fill("kept-into-alpha");
      await page.locator('.persea-quick-shell__keep button[type="submit"]').click();
      await page.waitForFunction(() => document.querySelectorAll(".ws-cell").length === 3, undefined, { timeout: 5000 });
      await page.waitForFunction(() => [...document.querySelectorAll(".persea-unified-toast, .persea-quick-shell__toast, .ws-workspace-notice")]
        .some((el) => !el.hidden && el.textContent?.includes("Kept as kept-into-alpha and added to AlphaReady")), undefined, { timeout: 5000 });

      assert.deepEqual(errors, [], `v0.1.82 UX errors: ${JSON.stringify(errors)}`);
      await ctx.close();
    }
    } // end if (!ONLY_OVERLAY)

    // --- 29: Seamless Workspace Dashboard Overlay (v0.1.85) ---
    // Verifies top-layer popover="manual" positioned below .ws-workspace-header,
    // zero pane teardown/WebSocket churn/ResizeObserver callbacks across 20 cycles,
    // preserved composer draft & live output streaming behind scrim, <= 3 requests
    // per open, Escape hierarchy (nested dialog -> search/create -> overlay -> focus),
    // live Appearance theme repaint behind scrim, Focus pane / + Add pane / Open ↗,
    // Edit in workspace, and in-place workspace switching.
    if (!ONLY_SIZING && !ONLY_SLEEP) {
      await control({
        reset: true,
        sessions: ["ws01", "ws02", "ws03", "ws04", "ws05"],
        workspace: {
          name: "AlphaOverlay",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws01"), leaf("ws02")] },
        },
      });
      await control({
        workspace: {
          name: "BetaOverlay",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws03"), leaf("ws04")] },
        },
      });
      const ctx = await browser.newContext(contextOptions({ viewport: { width: 1440, height: 900 } }));
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });

      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=AlphaOverlay`);
      await page.locator(".ws-landing__open").click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2, undefined, { timeout: 10000 });

      // Seed composer draft on ws01 and install ResizeObserver witness on every pane cell & xterm screen.
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-composer-toggle').click();
      const draftBox = page.locator('.ws-cell[data-ws-session="ws01"] textarea.attachment-page__composer-textarea');
      await draftBox.waitFor({ state: "visible" });
      await draftBox.fill("unsaved-draft-ws01");

      await page.evaluate(() => {
        window.__overlayPaneResizes = 0;
        const ro = new ResizeObserver(() => { window.__overlayPaneResizes += 1; });
        for (const el of document.querySelectorAll(".ws-cell, .ws-cell .xterm-screen")) ro.observe(el);
        window.__overlayRO = ro;
      });
      await page.waitForTimeout(120);
      await page.evaluate(() => { window.__overlayPaneResizes = 0; });

      const baseline = await snap();
      const baselineSockets = baseline.attachments.filter((a) => a.live).map((a) => `${a.id}:${a.session}`).sort();
      assert.equal(baselineSockets.length, 2, `Expected 2 live attachments before overlay (${JSON.stringify(baselineSockets)})`);

      const dashBtn = page.locator(".ws-workspace-header a.ws-workspace-dashboard");
      assert.equal(await dashBtn.getAttribute("href"), "/", "Dashboard button must remain a real <a href='/'>");

      // First open: verify geometry below header, zero body.dashboard-mode, inert layout host, interactive header.
      const reqsBeforeFirst = (await snap()).counters.requests;
      await dashBtn.click();
      await page.locator(".ws-dashboard-overlay[data-open='true'] .dashboard--overlay .session-card").first().waitFor({ state: "visible", timeout: 8000 });
      await page.waitForTimeout(150);
      const reqsAfterFirst = (await snap()).counters.requests;
      assert.ok(reqsAfterFirst - reqsBeforeFirst <= 3, `First overlay open spent ${reqsAfterFirst - reqsBeforeFirst} requests, budget <= 3`);

      const openGeometry = await page.evaluate(() => {
        const header = document.querySelector(".ws-workspace-header");
        const overlay = document.querySelector(".ws-dashboard-overlay");
        const layoutHost = document.querySelector(".ws-layout-host");
        const headerRect = header.getBoundingClientRect();
        const overlayRect = overlay.getBoundingClientRect();
        return {
          bodyHasDashboardMode: document.body.classList.contains("dashboard-mode"),
          headerBottom: headerRect.bottom,
          overlayTop: overlayRect.top,
          overlayHasInlineStyle: overlay.hasAttribute("style"),
          layoutHostInert: layoutHost.hasAttribute("inert"),
          headerInert: header.hasAttribute("inert"),
          expanded: document.querySelector(".ws-workspace-dashboard")?.getAttribute("aria-expanded"),
          activeWsBadge: document.querySelector(".dashboard-overlay-workspace")?.textContent ?? "",
        };
      });
      assert.equal(openGeometry.bodyHasDashboardMode, false, "Overlay must never add body.dashboard-mode");
      assert.ok(openGeometry.overlayTop >= openGeometry.headerBottom - 1, `Overlay top (${openGeometry.overlayTop}) must sit below header bottom (${openGeometry.headerBottom})`);
      assert.equal(openGeometry.overlayHasInlineStyle, false, "Overlay must not use inline style attributes");
      assert.equal(openGeometry.layoutHostInert, true, "Underlying pane grid must be inert while overlay is open");
      assert.equal(openGeometry.headerInert, false, "Workspace header must remain interactive while overlay is open");
      assert.equal(openGeometry.expanded, "true", "Dashboard button aria-expanded must be true");
      assert.ok(openGeometry.activeWsBadge.includes("AlphaOverlay"), `Overlay header must show active workspace (${JSON.stringify(openGeometry)})`);

      // Live output continues flowing into ws01 while overlay is open.
      await control({ session: "ws01", writeLive: "stream-while-overlay-open\r\n" });
      await page.waitForFunction(() => (document.querySelector('.ws-cell[data-ws-session="ws01"] .xterm-rows')?.textContent ?? "").includes("stream-while-overlay-open"), undefined, { timeout: 5000 });

      // Close via clicking Dashboard toggle button.
      await dashBtn.click();
      await page.waitForFunction(() => document.querySelector(".ws-dashboard-overlay")?.dataset.open === "false", undefined, { timeout: 5000 });

      // 20 open/close cycles mixing toggle button, scrim click, Escape, and Alt+Shift+F6 -> D.
      const reqsBeforeCycles = (await snap()).counters.requests;
      for (let cycle = 0; cycle < 20; cycle += 1) {
        if (cycle % 4 === 3) {
          await page.locator('.ws-cell[data-ws-session="ws02"] .xterm-helper-textarea').focus();
          await page.keyboard.press("Alt+Shift+F6");
          await page.keyboard.press("d");
        } else {
          await dashBtn.click();
        }
        await page.waitForFunction(() => document.querySelector(".ws-dashboard-overlay")?.dataset.open === "true", undefined, { timeout: 5000 });
        if (cycle % 3 === 0) {
          await page.keyboard.press("Escape");
        } else if (cycle % 3 === 1) {
          await page.locator(".ws-dashboard-overlay__scrim").click({ position: { x: 8, y: 120 } });
        } else {
          await dashBtn.click();
        }
        await page.waitForFunction(() => document.querySelector(".ws-dashboard-overlay")?.dataset.open === "false", undefined, { timeout: 5000 });
      }
      const afterCycles = await snap();
      const afterSockets = afterCycles.attachments.filter((a) => a.live).map((a) => `${a.id}:${a.session}`).sort();
      assert.deepEqual(afterSockets, baselineSockets, `20 overlay cycles caused WebSocket churn: before=${JSON.stringify(baselineSockets)} after=${JSON.stringify(afterSockets)}`);
      assert.equal(afterCycles.counters.websockets, baseline.counters.websockets, "20 overlay cycles must create 0 new WebSockets");
      assert.ok(afterCycles.attachments.every((a) => a.resizes === 0), "20 overlay cycles must emit 0 RESIZE_REQUESTs");
      assert.ok((afterCycles.counters.requests - reqsBeforeCycles) <= 20 * 3, `20 overlay cycles exceeded request budget (${afterCycles.counters.requests - reqsBeforeCycles})`);
      const postCycleState = await page.evaluate(() => ({
        resizes: window.__overlayPaneResizes,
        draft: document.querySelector('.ws-cell[data-ws-session="ws01"] textarea.attachment-page__composer-textarea')?.value ?? "",
        ws01Text: document.querySelector('.ws-cell[data-ws-session="ws01"] .xterm-rows')?.textContent ?? "",
        layoutInert: document.querySelector(".ws-layout-host")?.hasAttribute("inert") ?? true,
      }));
      assert.equal(postCycleState.resizes, 0, `20 overlay cycles triggered ${postCycleState.resizes} pane ResizeObserver callbacks`);
      assert.equal(postCycleState.draft, "unsaved-draft-ws01", "Composer draft must survive 20 overlay cycles");
      assert.ok(postCycleState.ws01Text.includes("stream-while-overlay-open"), "Live terminal output must survive 20 overlay cycles");
      assert.equal(postCycleState.layoutInert, false, "Layout host must not remain inert after closing overlay");

      // Escape unwinding hierarchy: nested dialog -> inner Dashboard state -> overlay -> restore focus to Dashboard button.
      await dashBtn.click();
      await page.waitForFunction(() => document.querySelector(".ws-dashboard-overlay")?.dataset.open === "true");
      const searchInput = page.locator(".ws-dashboard-overlay #dashboard-sessions .dashboard-search-input");
      await searchInput.fill("ws05");
      assert.equal(await searchInput.inputValue(), "ws05");
      await page.keyboard.press("Escape");
      assert.equal(await searchInput.inputValue(), "", "First Escape must clear search filter");
      assert.equal(await page.evaluate(() => document.querySelector(".ws-dashboard-overlay")?.dataset.open), "true", "Clearing search must keep overlay open");

      await page.locator(".ws-dashboard-overlay .dashboard-clipboard").click();
      await page.locator("dialog.persea-clipboard[open]").waitFor({ state: "visible", timeout: 5000 });
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector("dialog.persea-clipboard[open]"), undefined, { timeout: 5000 });
      assert.equal(await page.evaluate(() => document.querySelector(".ws-dashboard-overlay")?.dataset.open), "true", "Escape on nested dialog must keep overlay open");

      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.querySelector(".ws-dashboard-overlay")?.dataset.open === "false", undefined, { timeout: 5000 });
      assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("ws-workspace-dashboard")), true, "Closing overlay via Escape must restore focus to Dashboard button");

      // Live Appearance theme update repaints both overlay and panes behind scrim without reconnecting.
      await dashBtn.click();
      await page.waitForFunction(() => document.querySelector(".ws-dashboard-overlay")?.dataset.open === "true");
      await page.locator(".ws-dashboard-overlay .dashboard-navigation").getByRole("button", { name: "Settings", exact: true }).click();
      const themeSelect = page.locator('.ws-dashboard-overlay select[aria-label="Terminal theme"]');
      await themeSelect.selectOption("dracula");
      await page.waitForFunction(() =>
        document.body.dataset.wsTheme === "dracula"
        && document.querySelector(".ws-dashboard-overlay")?.dataset.wsTheme === "dracula"
        && [...document.querySelectorAll(".ws-cell .persea-unified-terminal")].every((el) => el.dataset.theme === "dracula"),
      undefined, { timeout: 5000 });
      await themeSelect.selectOption("default");
      await page.waitForFunction(() => document.body.dataset.wsTheme === "default", undefined, { timeout: 5000 });

      // Session actions: Focus pane on active ws01; + Add pane on ws05; both keep Open ↗ and align columns!
      await page.locator(".ws-dashboard-overlay .dashboard-navigation").getByRole("button", { name: "Sessions", exact: true }).click();
      const ws01FocusBtn = page.locator('.ws-dashboard-overlay .session-card[data-in-active-workspace="true"] button[data-overlay-action="focus"]').first();
      await ws01FocusBtn.waitFor({ state: "visible", timeout: 5000 });
      const alignMetrics = await page.evaluate(() => {
        const cards = [...document.querySelectorAll(".ws-dashboard-overlay .session-card")];
        const activeCard = cards.find((c) => c.dataset.inActiveWorkspace === "true");
        const inactiveCard = cards.find((c) => c.dataset.inActiveWorkspace !== "true" && c.querySelector('button[data-overlay-action="add"]'));
        const measure = (card) => {
          if (!card) return null;
          const rectOf = (sel) => {
            const el = card.querySelector(sel);
            return el ? el.getBoundingClientRect().toJSON() : null;
          };
          return {
            preview: rectOf(".session-preview-toggle"),
            pin: rectOf(".session-pin"),
            info: rectOf(".session-disclosure"),
            wsBtn: rectOf(".session-overlay-ws-btn"),
            open: rectOf(".session-open > .session-open-action"),
          };
        };
        return { active: measure(activeCard), inactive: measure(inactiveCard) };
      });
      assert.ok(alignMetrics.active && alignMetrics.inactive, `missing overlay session rows: ${JSON.stringify(alignMetrics)}`);
      assert.ok(alignMetrics.active.open && alignMetrics.inactive.open, `both active and inactive overlay rows must keep Open ↗: ${JSON.stringify(alignMetrics)}`);
      for (const col of ["pin", "info", "wsBtn", "open"]) {
        const a = alignMetrics.active[col];
        const b = alignMetrics.inactive[col];
        assert.ok(a && b, `missing ${col} button in alignment check: ${JSON.stringify(alignMetrics)}`);
        assert.ok(
          Math.abs(a.left - b.left) <= 1.5 && Math.abs(a.right - b.right) <= 1.5,
          `overlay ${col} column misaligned between active (${a.left}..${a.right}) and inactive (${b.left}..${b.right}) rows`,
        );
      }
      await ws01FocusBtn.click();
      await page.waitForFunction(() => document.querySelector(".ws-dashboard-overlay")?.dataset.open === "false", undefined, { timeout: 5000 });

      // Finding #6 regression: Dashboard "Focus pane" MUST remove overlay inertness
      // BEFORE focusing the live terminal so keyboard focus lands on .xterm-helper-textarea
      // (NOT document.body) in both directions between live panes!
      const focusWs01 = await page.evaluate(() => {
        const active = document.activeElement;
        const cell = active?.closest?.(".ws-cell");
        return {
          session: cell?.dataset?.wsSession ?? "",
          isXtermTextarea: active?.classList?.contains("xterm-helper-textarea") === true,
          tag: active?.tagName ?? "",
        };
      });
      assert.equal(focusWs01.session, "ws01", `Dashboard Focus pane must focus ws01: ${JSON.stringify(focusWs01)}`);
      assert.equal(focusWs01.isXtermTextarea, true, `Dashboard Focus pane must give ws01 terminal keyboard focus, not ${JSON.stringify(focusWs01)}`);

      await dashBtn.click();
      await page.waitForFunction(() => document.querySelector(".ws-dashboard-overlay")?.dataset.open === "true");
      await page.locator(".ws-dashboard-overlay .dashboard-navigation").getByRole("button", { name: "Sessions", exact: true }).click();
      const ws02FocusBtn = page.locator('.ws-dashboard-overlay .session-card[data-in-active-workspace="true"]')
        .filter({ has: page.locator(".session-name", { hasText: /^ws02$/ }) })
        .locator('button[data-overlay-action="focus"]')
        .first();
      await ws02FocusBtn.waitFor({ state: "visible", timeout: 5000 });
      await ws02FocusBtn.click();
      await page.waitForFunction(() => document.querySelector(".ws-dashboard-overlay")?.dataset.open === "false", undefined, { timeout: 5000 });
      const focusWs02 = await page.evaluate(() => {
        const active = document.activeElement;
        const cell = active?.closest?.(".ws-cell");
        return {
          session: cell?.dataset?.wsSession ?? "",
          isXtermTextarea: active?.classList?.contains("xterm-helper-textarea") === true,
          tag: active?.tagName ?? "",
        };
      });
      assert.equal(focusWs02.session, "ws02", `Dashboard Focus pane must focus ws02: ${JSON.stringify(focusWs02)}`);
      assert.equal(focusWs02.isXtermTextarea, true, `Dashboard Focus pane must give ws02 terminal keyboard focus, not ${JSON.stringify(focusWs02)}`);

      await dashBtn.click();
      await page.waitForFunction(() => document.querySelector(".ws-dashboard-overlay")?.dataset.open === "true");
      const ws05Card = page.locator(".ws-dashboard-overlay .session-card").filter({ has: page.locator(".session-name", { hasText: /^ws05$/ }) }).first();
      await ws05Card.locator('button[data-overlay-action="add"]').click();
      await page.waitForFunction(() =>
        document.querySelector(".ws-dashboard-overlay")?.dataset.open === "false"
        && document.querySelectorAll('.ws-cell[data-ws-state="live"]').length === 3,
      undefined, { timeout: 8000 });

      // Workspaces tab: Active badge + Edit in workspace, then in-place switch to BetaOverlay.
      await dashBtn.click();
      await page.waitForFunction(() => document.querySelector(".ws-dashboard-overlay")?.dataset.open === "true");
      await page.locator(".ws-dashboard-overlay .dashboard-navigation").getByRole("button", { name: "Workspaces", exact: true }).click();
      const activeCard = page.locator('.ws-dashboard-overlay .workspace-panel__item[data-ws-active-in-overlay="true"]');
      await activeCard.waitFor({ state: "visible", timeout: 5000 });
      await activeCard.locator(".workspace-panel__edit-live").click();
      await page.waitForFunction(() =>
        document.querySelector(".ws-dashboard-overlay")?.dataset.open === "false"
        && !!document.querySelector(".ws-editor:not([hidden])"),
      undefined, { timeout: 5000 });
      await page.locator(".ws-workspace-edit").click();
      await page.waitForFunction(() => !document.querySelector(".ws-editor:not([hidden])"), undefined, { timeout: 5000 });

      await dashBtn.click();
      await page.waitForFunction(() => document.querySelector(".ws-dashboard-overlay")?.dataset.open === "true");
      const betaLink = page.locator(".ws-dashboard-overlay .workspace-panel__open").filter({ hasText: "BetaOverlay" }).first();
      await betaLink.click();
      await page.waitForFunction(() =>
        document.querySelector(".ws-dashboard-overlay")?.dataset.open === "false"
        && document.querySelector('.ws-workspace-tab[data-ws-current="true"]')?.dataset.wsWorkspace === "BetaOverlay",
      undefined, { timeout: 8000 });
      assert.ok(page.url().includes("BetaOverlay"), `In-place switch must update URL to BetaOverlay (got ${page.url()})`);

      assert.deepEqual(errors, [], `Workspace Dashboard overlay errors (${ENGINE}): ${JSON.stringify(errors)}`);
      await ctx.close();
    }

    // =========================================================================
    // 30. Default shell sizing (Quick Shell + New sessions) & "Start in" launch
    // =========================================================================
    if (!ONLY_OVERLAY && !ONLY_SLEEP) {
      await control({
        reset: true,
        canCreateEphemeral: true,
        sessions: ["ws01", "ws02", "ws05", "ws06"],
        workspace: {
          name: "AlphaStart",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws01"), leaf("ws02")] },
        },
      });
      await control({
        workspace: {
          name: "BetaStart",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws05"), leaf("ws06")] },
        },
      });
      const before = await snap();
      const alphaWs = before.workspaces.find((w) => w.name === "AlphaStart");
      assert.ok(alphaWs, "AlphaStart workspace must exist");

      const ctx = await browser.newContext(contextOptions({ viewport: { width: 1280, height: 800 } }));
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
      page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });

      await page.goto(`${fixture.origin}/`, { waitUntil: "load" });
      await page.locator(".session-card").first().waitFor({ timeout: 8000 });
      await page.locator(".dashboard-navigation").getByRole("button", { name: "Settings", exact: true }).click();
      const startupCard = page.locator(".dashboard-startup-settings");
      await startupCard.waitFor({ state: "visible" });
      await startupCard.locator(":scope > summary").click();

      // (a) New session default size: preset 160x48, invalid custom rejected, valid custom 140x42, then server default.
      const sizeSelect = page.locator('select[aria-label="New session default size"]');
      await sizeSelect.selectOption("160x48");
      await waitFixture("new_session_size 160x48 saved", (d) =>
        d.preferences?.new_session_size?.mode === "fixed"
        && d.preferences?.new_session_size?.columns === 160
        && d.preferences?.new_session_size?.rows === 48,
      );

      await page.locator(".dashboard-navigation").getByRole("button", { name: "Sessions", exact: true }).click();
      await page.getByRole("button", { name: "New session", exact: true }).click();
      await page.locator('.dashboard-create-panel input[name="name"]').fill("sized-preset");
      await page.locator('.dashboard-create-panel button[type="submit"]').click();
      await waitFixture("sized-preset created", (d) => d.sessionCreateLog.some((e) => e.name === "sized-preset"));
      const presetCreate = (await snap()).sessionCreateLog.find((e) => e.name === "sized-preset");
      assert.deepEqual(presetCreate, { name: "sized-preset", columns: 160, rows: 48 }, "160x48 preset must pass columns & rows on POST /api/sessions");

      await page.locator(".dashboard-navigation").getByRole("button", { name: "Settings", exact: true }).click();
      await sizeSelect.selectOption("custom");
      const colsInput = page.locator('input[aria-label="Custom columns"]');
      const rowsInput = page.locator('input[aria-label="Custom rows"]');
      const saveSizeBtn = page.locator(".dashboard-startup-custom button", { hasText: "Save size" });
      const putsBeforeBad = (await snap()).counters.preferencesPut;
      await colsInput.fill("10");
      await rowsInput.fill("24");
      await saveSizeBtn.click();
      await page.waitForFunction(() => /20.*300/.test(document.querySelector(".dashboard-startup-settings .dashboard-appearance__status")?.textContent ?? ""));
      assert.equal((await snap()).counters.preferencesPut, putsBeforeBad, "Out-of-bounds custom size must not PUT");

      await colsInput.fill("140");
      await rowsInput.fill("42");
      await saveSizeBtn.click();
      await waitFixture("custom 140x42 saved", (d) =>
        d.preferences?.new_session_size?.mode === "fixed"
        && d.preferences?.new_session_size?.columns === 140
        && d.preferences?.new_session_size?.rows === 42,
      );

      await page.locator(".dashboard-navigation").getByRole("button", { name: "Sessions", exact: true }).click();
      await page.getByRole("button", { name: "New session", exact: true }).click();
      await page.locator('.dashboard-create-panel input[name="name"]').fill("sized-custom");
      await page.locator('.dashboard-create-panel button[type="submit"]').click();
      await waitFixture("sized-custom created", (d) => d.sessionCreateLog.some((e) => e.name === "sized-custom"));
      const customCreate = (await snap()).sessionCreateLog.find((e) => e.name === "sized-custom");
      assert.deepEqual(customCreate, { name: "sized-custom", columns: 140, rows: 42 }, "Custom size must pass exact columns & rows");

      await page.locator(".dashboard-navigation").getByRole("button", { name: "Settings", exact: true }).click();
      await sizeSelect.selectOption("server");
      await waitFixture("server default saved", (d) => d.preferences?.new_session_size?.mode === "server");
      await page.locator(".dashboard-navigation").getByRole("button", { name: "Sessions", exact: true }).click();
      await page.getByRole("button", { name: "New session", exact: true }).click();
      await page.locator('.dashboard-create-panel input[name="name"]').fill("sized-server");
      await page.locator('.dashboard-create-panel button[type="submit"]').click();
      await waitFixture("sized-server created", (d) => d.sessionCreateLog.some((e) => e.name === "sized-server"));
      const serverCreate = (await snap()).sessionCreateLog.find((e) => e.name === "sized-server");
      assert.deepEqual(serverCreate, { name: "sized-server", columns: null, rows: null }, "Server default must omit columns & rows");

      // (b) Quick Shell birth size + Reset Quick Shell layout (device-local).
      await page.locator(".dashboard-navigation").getByRole("button", { name: "Settings", exact: true }).click();
      await page.evaluate(() => {
        localStorage.setItem("persea-quick-shell-prefs-v1", JSON.stringify({ dock: "right", bottomPct: 65, rightPct: 70, birthSize: "auto" }));
      });
      const qsSizeSelect = page.locator('select[aria-label="Quick Shell initial size"]');
      await qsSizeSelect.selectOption("160x48");
      await page.getByRole("button", { name: "Reset Quick Shell layout", exact: true }).click();
      const qsStored = await page.evaluate(() => JSON.parse(localStorage.getItem("persea-quick-shell-prefs-v1") || "{}"));
      assert.deepEqual(qsStored, { dock: "bottom", bottomPct: 42, rightPct: 52, birthSize: "160x48" }, "Reset Quick Shell layout must reset dock/sizes while preserving birthSize");

      // (c) "Start in" workspace launch setting: desktop /?resume=1 redirects, plain / stays Dashboard, phone /?resume=1 stays Dashboard.
      const startSelect = page.locator('select[aria-label="Start in"]');
      await page.waitForFunction((id) => Boolean(document.querySelector(`select[aria-label="Start in"] option[value="${id}"]`)), alphaWs.workspace_id);
      await startSelect.selectOption(alphaWs.workspace_id);
      await waitFixture("start_workspace_id saved", (d) => d.preferences?.start_workspace_id === alphaWs.workspace_id);

      // Plain / must NEVER redirect.
      await page.goto(`${fixture.origin}/`, { waitUntil: "load" });
      await page.locator(".session-card").first().waitFor({ timeout: 8000 });
      await page.waitForTimeout(300);
      assert.equal(new URL(page.url()).pathname, "/", `Plain / must stay on Dashboard (got ${page.url()})`);

      // Desktop /?resume=1 must redirect to AlphaStart workspace.
      await page.goto(`${fixture.origin}/?resume=1`, { waitUntil: "load" });
      await page.waitForFunction(() => window.location.pathname === "/workspace" && window.location.hash.includes("AlphaStart"), undefined, { timeout: 8000 });
      await page.waitForFunction(
        () => Boolean(document.querySelector(".ws-cell")) || Array.from(document.querySelectorAll("button")).some((b) => /Open workspace/i.test(b.textContent || "")),
        undefined,
        { timeout: 8000 },
      );
      const openWsBtn = page.locator("button", { hasText: /Open workspace/i });
      if (await openWsBtn.isVisible().catch(() => false)) {
        await openWsBtn.click();
      }
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2, undefined, { timeout: 8000 });
      await page.locator(".ws-workspace-quick-shell").click();
      await page.waitForFunction(() => document.querySelector(".persea-quick-shell .xterm-rows")?.textContent?.includes("quick-shell"), undefined, { timeout: 8000 });
      const qsCreate1 = (await snap()).ephemeralCreateLog.at(-1);
      assert.equal(qsCreate1.columns, 160, `Quick Shell birthSize 160x48 must send columns=160 (got ${JSON.stringify(qsCreate1)})`);
      assert.equal(qsCreate1.rows, 48, `Quick Shell birthSize 160x48 must send rows=48 (got ${JSON.stringify(qsCreate1)})`);

      // Switch Quick Shell birthSize to "auto" (v0.1.95 default: 110 cols x auto rows on desktop),
      // then "custom" (132 cols x auto rows), then "server" (omits cols/rows).
      await page.locator(".ws-workspace-dashboard").click();
      await page.waitForFunction(() => document.querySelector(".ws-dashboard-overlay")?.dataset.open === "true");
      await page.locator(".ws-dashboard-overlay .dashboard-navigation").getByRole("button", { name: "Settings", exact: true }).click();
      await page.locator('.ws-dashboard-overlay select[aria-label="Quick Shell initial size"]').selectOption("auto");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.querySelector(".ws-dashboard-overlay")?.dataset.open === "false");
      await page.locator('.ws-workspace-tab[data-ws-workspace="BetaStart"]').click();
      await page.waitForFunction(() => document.querySelector('.ws-workspace-tab[data-ws-current="true"]')?.dataset.wsWorkspace === "BetaStart");
      await page.locator(".ws-workspace-quick-shell").click();
      await page.waitForFunction(() => document.querySelector(".persea-quick-shell .xterm-rows")?.textContent?.includes("quick-shell"), undefined, { timeout: 8000 });
      const qsCreateDefault = (await snap()).ephemeralCreateLog.at(-1);
      assert.equal(qsCreateDefault.columns, 110, `Quick Shell desktop default ("auto") must send columns=110 (got ${JSON.stringify(qsCreateDefault)})`);
      assert.ok(qsCreateDefault.rows >= 20, `Quick Shell desktop default ("auto") must compute auto rows >= 20 (got ${JSON.stringify(qsCreateDefault)})`);

      // Switch to "custom" (132 cols) and spawn an extra shell in BetaStart.
      await page.locator(".ws-workspace-dashboard").click();
      await page.waitForFunction(() => document.querySelector(".ws-dashboard-overlay")?.dataset.open === "true");
      await page.locator(".ws-dashboard-overlay .dashboard-navigation").getByRole("button", { name: "Settings", exact: true }).click();
      await page.locator('.ws-dashboard-overlay select[aria-label="Quick Shell initial size"]').selectOption("custom");
      const customColsInput = page.locator('.ws-dashboard-overlay input[aria-label="Quick Shell custom columns"]');
      await customColsInput.waitFor({ state: "visible", timeout: 4000 });
      await customColsInput.fill("132");
      await page.locator(".ws-dashboard-overlay").getByRole("button", { name: "Save width", exact: true }).click();
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.querySelector(".ws-dashboard-overlay")?.dataset.open === "false");
      const createCountBeforeCustom = (await snap()).ephemeralCreateLog.length;
      await page.locator('.persea-quick-shell button[aria-label="New quick shell"]').click();
      await waitFixture("custom quick shell created", (d) => d.ephemeralCreateLog.length > createCountBeforeCustom);
      const qsCreateCustom = (await snap()).ephemeralCreateLog.at(-1);
      assert.equal(qsCreateCustom.columns, 132, `Quick Shell birthSize=custom(132) must send columns=132 (got ${JSON.stringify(qsCreateCustom)})`);
      assert.ok(qsCreateCustom.rows >= 20, `Quick Shell birthSize=custom must compute auto rows >= 20 (got ${JSON.stringify(qsCreateCustom)})`);

      // Switch Quick Shell birthSize to "server" and verify it omits cols/rows.
      await page.locator(".ws-workspace-dashboard").click();
      await page.waitForFunction(() => document.querySelector(".ws-dashboard-overlay")?.dataset.open === "true");
      await page.locator(".ws-dashboard-overlay .dashboard-navigation").getByRole("button", { name: "Settings", exact: true }).click();
      await page.locator('.ws-dashboard-overlay select[aria-label="Quick Shell initial size"]').selectOption("server");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.querySelector(".ws-dashboard-overlay")?.dataset.open === "false");
      const createCountBeforeServer = (await snap()).ephemeralCreateLog.length;
      await page.locator('.persea-quick-shell button[aria-label="New quick shell"]').click();
      await waitFixture("server quick shell created", (d) => d.ephemeralCreateLog.length > createCountBeforeServer);
      const qsCreate2 = (await snap()).ephemeralCreateLog.at(-1);
      assert.equal(qsCreate2.columns, null, `Quick Shell birthSize=server must omit columns (got ${JSON.stringify(qsCreate2)})`);
      assert.equal(qsCreate2.rows, null, `Quick Shell birthSize=server must omit rows (got ${JSON.stringify(qsCreate2)})`);

      assert.deepEqual(errors, [], `v0.1.86 sizing & Start-in desktop errors (${ENGINE}): ${JSON.stringify(errors)}`);
      await ctx.close();

      // Phone /?resume=1 must NEVER redirect to a desktop workspace.
      const phoneCtx = await browser.newContext(contextOptions({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: ENGINE !== "webkit" }));
      const phonePage = await phoneCtx.newPage();
      const phoneErrors = [];
      phonePage.on("pageerror", (e) => phoneErrors.push(`pageerror: ${e.message}`));
      phonePage.on("console", (m) => { if (m.type() === "error") phoneErrors.push(`console: ${m.text()}`); });
      await phonePage.goto(`${fixture.origin}/?resume=1`, { waitUntil: "load" });
      await phonePage.locator(".session-card").first().waitFor({ timeout: 8000 });
      await phonePage.waitForTimeout(300);
      assert.equal(new URL(phonePage.url()).pathname, "/", `Phone /?resume=1 must stay on Dashboard (got ${phonePage.url()})`);
      assert.deepEqual(phoneErrors, [], `v0.1.86 phone /?resume=1 errors (${ENGINE}): ${JSON.stringify(phoneErrors)}`);
      await phoneCtx.close();
    }

    // =========================================================================
    // 31. Sleeping Workspace Panes & Shared Preview Cache (v0.1.87 / v0.1.88)
    // =========================================================================
    if (!ONLY_OVERLAY && !ONLY_SIZING) {
      await control({
        reset: true,
        sessions: ["ws01", "ws02", "ws03", "ws04"],
        workspace: {
          name: "AlphaSleep",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws01"), leaf("ws02")] },
        },
      });
      await control({
        workspace: {
          name: "BetaSleep",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws01"), leaf("ws03")] },
        },
      });
      await control({
        session: "ws01",
        previewRows: ["ws01-frozen-line-1", "ws01-frozen-line-2"],
        previewAnsiRows: ["\x1b[1;36mws01-frozen-line-1\x1b[0m", "ws01-frozen-line-2"],
      });
      await control({
        session: "ws02",
        aliases: [{ alias_id: "al-ws02", display_alias: "Deploy Runner", revision: 1, state: "active", realm: "local", server: "private", session_name: "ws02" }],
        previewRows: ["ws02-snap-v1-bold", "ws02-snap-v1-plain"],
        previewAnsiRows: ["\x1b[1;32mws02-snap-v1-bold\x1b[0m", "ws02-snap-v1-plain"],
      });

      const ctx = await browser.newContext(contextOptions({ viewport: { width: 1280, height: 800 } }));
      const page = await ctx.newPage();
      const errors = [];
      let expectingPreview503 = false;
      page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
      page.on("console", (m) => {
        if (m.type() !== "error") return;
        const text = m.text();
        if (expectingPreview503 && /503|Service Unavailable/i.test(text)) return;
        errors.push(`console: ${text}`);
      });

      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=AlphaSleep`, { waitUntil: "load" });
      await page.locator(".ws-landing__open").click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2, undefined, { timeout: 10000 });

      // Emit rich ANSI (16-color bold, 24-bit RGB, dim cyan) into live ws02 and measure live metrics BEFORE sleeping.
      await control({
        session: "ws02",
        writeLive: "\x1b[1;32mlive-green-bold\x1b[0m \x1b[38;2;255;140;0mlive-rgb-orange\x1b[0m \x1b[2;36mlive-dim-cyan\x1b[0m",
      });
      await page.waitForFunction(() => (document.querySelector('.ws-cell[data-ws-session="ws02"] .xterm-rows')?.textContent ?? "").includes("live-rgb-orange"), undefined, { timeout: 8000 });

      const liveMetrics = await page.evaluate(() => {
        const cell = document.querySelector('.ws-cell[data-ws-session="ws02"]');
        const rows = cell?.querySelector(".xterm-rows");
        const firstRow = rows?.querySelector("div");
        const xtermHost = cell?.querySelector(".persea-unified-xterm");
        const cs = rows ? getComputedStyle(rows) : null;
        return {
          fontSize: cs ? Number.parseFloat(cs.fontSize) : 0,
          rowHeight: firstRow ? firstRow.getBoundingClientRect().height : 0,
          bg: xtermHost ? getComputedStyle(xtermHost).backgroundColor : "",
        };
      });
      assert.ok(liveMetrics.fontSize > 0 && liveMetrics.rowHeight > 0, `Expected measurable live xterm metrics (got ${JSON.stringify(liveMetrics)})`);

      // Put ws02 to sleep via its session identity popover (Path A: instant live capture, 0 preview fetches).
      const previewsBeforeSleep = (await snap()).counters.previews;
      await page.locator('.ws-cell[data-ws-session="ws02"] .persea-unified-tag').click();
      const sleepBtn = page.locator('.ws-cell[data-ws-session="ws02"] .persea-unified-identity__sleep-btn');
      await sleepBtn.waitFor({ state: "visible", timeout: 5000 });
      await sleepBtn.click();

      await page.waitForFunction(() => {
        const cell = document.querySelector('.ws-cell[data-ws-session="ws02"]');
        return cell?.dataset.wsState === "sleeping"
          && (cell.querySelector(".ws-cell__sleep-screen")?.textContent ?? "").includes("live-rgb-orange");
      }, undefined, { timeout: 8000 });
      assert.equal((await snap()).counters.previews, previewsBeforeSleep, "Live-to-sleep Path A must not fetch /api/session-previews");

      // Verify zero WS/lease on ws02, single 32px header with live alias & zero bottom bar, exact font/row/bg parity, and full ANSI fidelity.
      await waitFixture("ws02 disconnected and lease released", (d) => {
        const s = d.sessions.find((e) => e.name === "ws02");
        return Boolean(s && s.liveAttachments.length === 0 && !s.leaseHeld);
      });
      const sleepSurfaceCheck = await page.evaluate(() => {
        const cell = document.querySelector('.ws-cell[data-ws-session="ws02"]');
        const header = cell?.querySelector(".ws-cell__header");
        const screen = cell?.querySelector(".ws-cell__sleep-screen");
        const firstRow = screen?.querySelector(".ws-sleep-row");
        const spans = Array.from(screen?.querySelectorAll("span") ?? []);
        const boldSpan = spans.find((s) => (s.textContent ?? "").includes("live-green-bold"));
        const rgbSpan = spans.find((s) => (s.textContent ?? "").includes("live-rgb-orange"));
        const dimSpan = spans.find((s) => (s.textContent ?? "").includes("live-dim-cyan"));
        const hint = header?.querySelector(".ws-cell__hint");
        return {
          surface: cell?.dataset.wsSurface ?? "",
          headerHeight: header ? Math.round(header.getBoundingClientRect().height) : 0,
          hasBottomBar: Boolean(cell?.querySelector(".ws-cell__sleep-bar")),
          aliasText: hint?.textContent ?? "",
          aliasWidth: hint ? hint.getBoundingClientRect().width : 0,
          nameText: header?.querySelector(".ws-cell__name")?.textContent ?? "",
          wakeInHeader: Boolean(header?.querySelector('[data-ws-affordance="wake"]')),
          refreshInHeader: Boolean(header?.querySelector('[data-ws-affordance="refresh_preview"]')),
          inlineStylesInSleepCell: cell ? cell.querySelectorAll("[style]").length : -1,
          fontSize: screen ? Number.parseFloat(getComputedStyle(screen).fontSize) : 0,
          rowHeight: firstRow ? firstRow.getBoundingClientRect().height : 0,
          bg: screen ? getComputedStyle(screen).backgroundColor : "",
          boldBright: Boolean(boldSpan?.classList.contains("persea-preview-bold") && boldSpan?.classList.contains("wsf-10")),
          rgbColor: rgbSpan ? getComputedStyle(rgbSpan).color : "",
          dimClass: Boolean(dimSpan?.classList.contains("persea-preview-dim") && dimSpan?.classList.contains("wsf-6")),
          metaSrText: cell?.querySelector(".ws-cell__sleep-meta")?.textContent ?? "",
          styleRules: document.querySelector('style[data-ws-sleep-style="true"]')?.sheet?.cssRules?.length ?? 0,
        };
      });
      assert.equal(sleepSurfaceCheck.surface, "sleep");
      assert.equal(sleepSurfaceCheck.hasBottomBar, false, `Sleeping pane must not render a bottom bar (${JSON.stringify(sleepSurfaceCheck)})`);
      assert.ok(sleepSurfaceCheck.headerHeight > 0 && sleepSurfaceCheck.headerHeight <= 34, `Sleeping pane must stay single 32px bar (${JSON.stringify(sleepSurfaceCheck)})`);
      assert.equal(sleepSurfaceCheck.aliasText, "Deploy Runner", `Sleeping pane must keep live alias (${JSON.stringify(sleepSurfaceCheck)})`);
      assert.ok(sleepSurfaceCheck.aliasWidth > 20, `Sleeping alias must be visibly rendered (${JSON.stringify(sleepSurfaceCheck)})`);
      assert.equal(sleepSurfaceCheck.nameText, "ws02");
      assert.equal(sleepSurfaceCheck.wakeInHeader, true);
      assert.equal(sleepSurfaceCheck.refreshInHeader, true);
      assert.equal(sleepSurfaceCheck.inlineStylesInSleepCell, 0, `Sleeping surface must have zero inline styles (${JSON.stringify(sleepSurfaceCheck)})`);
      assert.ok(Math.abs(sleepSurfaceCheck.fontSize - liveMetrics.fontSize) <= 0.5,
        `Sleeping fontSize (${sleepSurfaceCheck.fontSize}) must match live xterm (${liveMetrics.fontSize})`);
      assert.ok(Math.abs(sleepSurfaceCheck.rowHeight - liveMetrics.rowHeight) <= 0.6,
        `Sleeping row pitch (${sleepSurfaceCheck.rowHeight}) must match live xterm (${liveMetrics.rowHeight})`);
      assert.equal(sleepSurfaceCheck.bg, liveMetrics.bg,
        `Sleeping background (${sleepSurfaceCheck.bg}) must match live theme background (${liveMetrics.bg})`);
      assert.equal(sleepSurfaceCheck.boldBright, true, `Bold ANSI 0..7 must promote to bright wsf-10 (${JSON.stringify(sleepSurfaceCheck)})`);
      assert.equal(sleepSurfaceCheck.rgbColor, "rgb(255, 140, 0)", `24-bit RGB color must survive live-to-sleep (${JSON.stringify(sleepSurfaceCheck)})`);
      assert.equal(sleepSurfaceCheck.dimClass, true, `Dim ANSI styling must survive live-to-sleep (${JSON.stringify(sleepSurfaceCheck)})`);
      assert.ok(sleepSurfaceCheck.metaSrText.includes("Captured"), `Sleep meta must include capture time (${JSON.stringify(sleepSurfaceCheck)})`);
      assert.ok(sleepSurfaceCheck.styleRules > 0, `Nonced sleeping stylesheet must have rules (${JSON.stringify(sleepSurfaceCheck)})`);

      // Live theme switch repaints sleeping pane live with 0 extra /api/session-previews requests.
      const previewsBeforeTheme = (await snap()).counters.previews;
      await page.locator(".ws-workspace-dashboard").click();
      await page.locator(".ws-dashboard-overlay[data-open='true'] .dashboard-navigation").waitFor({ state: "visible", timeout: 8000 });
      await page.locator(".ws-dashboard-overlay .dashboard-navigation").getByRole("button", { name: "Settings", exact: true }).click();
      const appearanceCard = page.locator(".ws-dashboard-overlay details.dashboard-appearance").filter({ hasText: "Appearance" }).first();
      await appearanceCard.waitFor({ state: "visible", timeout: 5000 });
      if (!(await appearanceCard.evaluate((el) => el.open))) {
        await appearanceCard.locator(":scope > summary").click();
      }
      await appearanceCard.locator('select[aria-label="Terminal theme"]').selectOption("rose-pine-dawn");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.querySelector(".ws-dashboard-overlay")?.dataset.open === "false", undefined, { timeout: 5000 });
      await page.waitForFunction((prevBg) => {
        const bg = getComputedStyle(document.querySelector('.ws-cell[data-ws-session="ws02"] .ws-cell__sleep-screen')).backgroundColor;
        return bg && bg !== prevBg;
      }, liveMetrics.bg, { timeout: 5000 });
      assert.equal((await snap()).counters.previews, previewsBeforeTheme, "Live theme change must repaint sleeping pane with 0 preview fetches");
      // Switch back to default theme and return Dashboard overlay to Sessions view.
      await page.locator(".ws-workspace-dashboard").click();
      await page.locator(".ws-dashboard-overlay[data-open='true'] .dashboard-navigation").waitFor({ state: "visible", timeout: 8000 });
      if (!(await appearanceCard.evaluate((el) => el.open))) {
        await appearanceCard.locator(":scope > summary").click();
      }
      await appearanceCard.locator('select[aria-label="Terminal theme"]').selectOption("default");
      await page.locator(".ws-dashboard-overlay .dashboard-navigation").getByRole("button", { name: "Sessions", exact: true }).click();
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => document.querySelector(".ws-dashboard-overlay")?.dataset.open === "false", undefined, { timeout: 5000 });
      await page.waitForFunction((origBg) => getComputedStyle(document.querySelector('.ws-cell[data-ws-session="ws02"] .ws-cell__sleep-screen')).backgroundColor === origBg, liveMetrics.bg, { timeout: 5000 });

      // Clicking the frozen snapshot must NOT wake ws02; Maximize & Restore must keep ws02 sleeping.
      await page.locator('.ws-cell[data-ws-session="ws02"] .ws-cell__sleep-screen').click();
      await page.waitForTimeout(150);
      assert.equal(await page.evaluate(() => document.querySelector('.ws-cell[data-ws-session="ws02"]')?.dataset.wsState), "sleeping", "Clicking frozen preview must not wake pane");

      await page.locator('.ws-cell[data-ws-session="ws02"] .ws-cell__zoom').click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-header")?.dataset.wsZoomed === "true", undefined, { timeout: 5000 });
      assert.equal(await page.evaluate(() => document.querySelector('.ws-cell[data-ws-session="ws02"]')?.dataset.wsState), "sleeping", "Maximizing sleeping pane must not wake it");
      await page.locator(".ws-workspace-zoom").click();
      await page.waitForFunction(() => document.querySelector(".ws-workspace-header")?.dataset.wsZoomed !== "true", undefined, { timeout: 5000 });

      // Switcher readiness distinguishes explicit sleeping panes cleanly.
      await page.locator(".ws-workspace-switcher__trigger").click();
      await page.locator(".ws-workspace-switcher__menu:not([hidden])").waitFor({ state: "visible" });
      const alphaReadinessText = await page.locator('.ws-workspace-switcher__item[data-ws-workspace="AlphaSleep"] .ws-workspace-switcher__readiness').textContent();
      assert.ok(alphaReadinessText && alphaReadinessText.includes("1 live") && alphaReadinessText.includes("1 sleeping"),
        `AlphaSleep readiness must show '1 live' and '1 sleeping' (got ${JSON.stringify(alphaReadinessText)})`);
      await page.keyboard.press("Escape");

      // Manual refresh (Path B) updates snapshot with full ANSI RGB + bold; preview error preserves prior snapshot with honest error message.
      await control({
        session: "ws02",
        previewRows: ["ws02-snap-v2-refreshed"],
        previewAnsiRows: ["\x1b[1;38;2;90;200;250mws02-snap-v2-refreshed\x1b[0m"],
      });
      await page.locator('.ws-cell[data-ws-session="ws02"] [data-ws-affordance="refresh_preview"]').click();
      await page.waitForFunction(() => (document.querySelector('.ws-cell[data-ws-session="ws02"] .ws-cell__sleep-screen')?.textContent ?? "").includes("ws02-snap-v2-refreshed"), undefined, { timeout: 5000 });
      const pathBRgb = await page.evaluate(() => {
        const span = document.querySelector('.ws-cell[data-ws-session="ws02"] .ws-cell__sleep-screen .persea-preview-bold');
        return span ? getComputedStyle(span).color : "";
      });
      assert.equal(pathBRgb, "rgb(90, 200, 250)", `Path B broker preview must preserve 24-bit RGB ANSI (got ${pathBRgb})`);

      expectingPreview503 = true;
      await control({ session: "ws02", previewError: { status: 503, code: "server_unavailable" } });
      await page.locator('.ws-cell[data-ws-session="ws02"] [data-ws-affordance="refresh_preview"]').click();
      await page.waitForFunction(() => (document.querySelector('.ws-cell[data-ws-session="ws02"] .ws-cell__sleep-meta')?.textContent ?? "").includes("tmux server is unavailable"), undefined, { timeout: 5000 });
      expectingPreview503 = false;
      const retainedOnError = await page.locator('.ws-cell[data-ws-session="ws02"] .ws-cell__sleep-screen').textContent();
      assert.ok(retainedOnError && retainedOnError.includes("ws02-snap-v2-refreshed"), `Preview failure must retain prior snapshot (got ${JSON.stringify(retainedOnError)})`);
      await control({ session: "ws02", previewError: null });

      // Shared preview cache coordination with Workspace Dashboard overlay:
      // 1) Opening overlay & expanding ws02 preview reuses sleeping pane's fresh cache with 0 extra /api/session-previews requests.
      const previewsBeforeOverlay = (await snap()).counters.previews;
      await page.locator(".ws-workspace-dashboard").click();
      await page.locator(".ws-dashboard-overlay[data-open='true'] .session-card").first().waitFor({ state: "visible", timeout: 8000 });
      const ws02DashCard = page.locator(".ws-dashboard-overlay .session-card").filter({ has: page.locator(".session-name", { hasText: "Deploy Runner" }) }).first();
      await ws02DashCard.locator(".session-preview-row-button").click();
      const previewDialog = page.locator("dialog.session-preview-dialog[open]");
      await previewDialog.waitFor({ state: "visible", timeout: 5000 });
      const modalText = await previewDialog.locator(".session-preview-screen").textContent();
      assert.ok(modalText && modalText.includes("ws02-snap-v2-refreshed"), `Dashboard preview dialog must reuse sleeping snapshot (got ${JSON.stringify(modalText)})`);
      assert.equal((await snap()).counters.previews, previewsBeforeOverlay, "Dashboard preview must reuse fresh shared cache with 0 extra /api/session-previews requests");

      // 2) Manual refresh inside Dashboard preview dialog updates the sleeping pane underneath in place!
      await control({ session: "ws02", previewRows: ["ws02-snap-v3-from-dashboard"], previewAnsiRows: ["ws02-snap-v3-from-dashboard"] });
      await previewDialog.locator("button.session-preview-refresh").click();
      await page.waitForFunction(() => (document.querySelector("dialog.session-preview-dialog[open] .session-preview-screen")?.textContent ?? "").includes("ws02-snap-v3-from-dashboard"), undefined, { timeout: 5000 });
      await page.keyboard.press("Escape"); // close preview dialog
      await page.waitForFunction(() => !document.querySelector("dialog.session-preview-dialog[open]"), undefined, { timeout: 5000 });
      await page.keyboard.press("Escape"); // close Dashboard overlay
      await page.waitForFunction(() => document.querySelector(".ws-dashboard-overlay")?.dataset.open === "false", undefined, { timeout: 5000 });
      const syncedSleepText = await page.locator('.ws-cell[data-ws-session="ws02"] .ws-cell__sleep-screen').textContent();
      assert.ok(syncedSleepText && syncedSleepText.includes("ws02-snap-v3-from-dashboard"), `Dashboard manual refresh must update sleeping pane in place (got ${JSON.stringify(syncedSleepText)})`);
      assert.equal((await snap()).counters.previews, previewsBeforeOverlay + 1, "Only the single explicit Dashboard refresh should hit /api/session-previews");

      // Re-sleep freshness (P1-1) & stylesheet teardown: wake ws02 -> style sheet removed -> write fresh output -> sleep again -> shows fresh output, NOT stale v3 cache!
      await page.locator('.ws-cell[data-ws-session="ws02"] [data-ws-affordance="wake"]').click();
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws02"]')?.dataset.wsState === "live", undefined, { timeout: 8000 });
      assert.equal(await page.evaluate(() => document.querySelector('style[data-ws-sleep-style="true"]') === null), true,
        "Sleeping stylesheet must tear down when zero panes remain sleeping");
      await control({ session: "ws02", writeLive: "ws02-after-wake-fresh-output" });
      await page.waitForFunction(() => (document.querySelector('.ws-cell[data-ws-session="ws02"] .xterm-rows')?.textContent ?? "").includes("ws02-after-wake-fresh-output"), undefined, { timeout: 8000 });
      await page.locator('.ws-cell[data-ws-session="ws02"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws02"] .persea-unified-identity__sleep-btn').click();
      await page.waitForFunction(() => {
        const cell = document.querySelector('.ws-cell[data-ws-session="ws02"]');
        return cell?.dataset.wsState === "sleeping"
          && (cell.querySelector(".ws-cell__sleep-screen")?.textContent ?? "").includes("ws02-after-wake-fresh-output");
      }, undefined, { timeout: 8000 });
      const resleepText = await page.locator('.ws-cell[data-ws-session="ws02"] .ws-cell__sleep-screen').textContent();
      assert.ok(resleepText && !resleepText.includes("ws02-snap-v3-from-dashboard"), `Re-sleeping must capture fresh output rather than stale cache (got ${JSON.stringify(resleepText)})`);

      // Cross-workspace sleep isolation: ws01 live in AlphaSleep, sleeping in BetaSleep.
      await page.locator('.ws-workspace-tab[data-ws-workspace="BetaSleep"]').click();
      await page.waitForFunction(() => document.querySelector('.ws-workspace-tab[data-ws-current="true"]')?.dataset.wsWorkspace === "BetaSleep"
        && document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2, undefined, { timeout: 8000 });
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-identity__sleep-btn').click();
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "sleeping", undefined, { timeout: 8000 });
      await waitFixture("ws01 retired with 0 live sockets in BetaSleep", (d) => {
        const s = d.sessions.find((e) => e.name === "ws01");
        return Boolean(s && s.liveAttachments.length === 0 && !s.leaseHeld);
      });

      // Switch back to AlphaSleep -> ws01 reconnects live while ws02 stays sleeping!
      await page.locator('.ws-workspace-tab[data-ws-workspace="AlphaSleep"]').click();
      await page.waitForFunction(() =>
        document.querySelector('.ws-workspace-tab[data-ws-current="true"]')?.dataset.wsWorkspace === "AlphaSleep"
        && document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "live"
        && document.querySelector('.ws-cell[data-ws-session="ws02"]')?.dataset.wsState === "sleeping",
      undefined, { timeout: 8000 });

      // Switch back to BetaSleep -> ws01's departing Warm controller MUST be retired immediately (0 live sockets) and Path B preview hydrates!
      await page.locator('.ws-workspace-tab[data-ws-workspace="BetaSleep"]').click();
      await page.waitForFunction(() =>
        document.querySelector('.ws-workspace-tab[data-ws-current="true"]')?.dataset.wsWorkspace === "BetaSleep"
        && document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "sleeping"
        && (document.querySelector('.ws-cell[data-ws-session="ws01"] .ws-cell__sleep-screen')?.textContent ?? "").includes("ws01-frozen-line-1")
        && document.querySelector('.ws-cell[data-ws-session="ws03"]')?.dataset.wsState === "live",
      undefined, { timeout: 8000 });
      await waitFixture("ws01 Warm controller retired on switch into sleeping BetaSleep", (d) => {
        const s = d.sessions.find((e) => e.name === "ws01");
        return Boolean(s && s.liveAttachments.length === 0 && !s.leaseHeld);
      });

      // Reload BetaSleep -> ws01 remains sleeping with 0 new WebSockets/handles and hydrates Path B preview; Wake commits live and clears sleep!
      const beforeBetaReload = await snap();
      const ws01ConsumedBefore = beforeBetaReload.sessions.find((s) => s.name === "ws01").handlesConsumed;
      await page.reload({ waitUntil: "load" });
      await page.waitForFunction(() =>
        document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "sleeping"
        && (document.querySelector('.ws-cell[data-ws-session="ws01"] .ws-cell__sleep-screen')?.textContent ?? "").includes("ws01-frozen-line-1")
        && document.querySelector('.ws-cell[data-ws-session="ws03"]')?.dataset.wsState === "live",
      undefined, { timeout: 10000 });
      const afterBetaReload = await snap();
      assert.equal(afterBetaReload.sessions.find((s) => s.name === "ws01").handlesConsumed, ws01ConsumedBefore, "Reloading sleeping ws01 must consume 0 handles");

      await page.locator('.ws-cell[data-ws-session="ws01"] [data-ws-affordance="wake"]').click();
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "live", undefined, { timeout: 8000 });
      await page.reload({ waitUntil: "load" });
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2, undefined, { timeout: 10000 });

      // Switched-pane guard in AlphaSleep: switch ws01 -> ws04 in place, attempt Sleep -> honest notice & stays live.
      await page.locator('.ws-workspace-tab[data-ws-workspace="AlphaSleep"]').click();
      await page.waitForFunction(() =>
        document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "live"
        && document.querySelector('.ws-cell[data-ws-session="ws02"]')?.dataset.wsState === "sleeping"
        && document.querySelector('.ws-cell[data-ws-session="ws02"] [data-ws-affordance="refresh_preview"]')?.getAttribute("aria-busy") !== "true",
      undefined, { timeout: 8000 });
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-tag').click();
      const switchWs04 = page.locator('.ws-cell[data-ws-session="ws01"] .persea-session-switcher__row[aria-label="Switch to ws04"]');
      await switchWs04.waitFor({ state: "visible", timeout: 5000 });
      await switchWs04.click();
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsSwitched === "true", undefined, { timeout: 8000 });
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-identity__sleep-btn').click();
      await page.waitForFunction(() => (document.querySelector(".ws-workspace-notice")?.textContent ?? "").includes("Save switch before putting this pane to sleep"), undefined, { timeout: 5000 });
      assert.equal(await page.evaluate(() => document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState), "live", "Switched pane must remain live when Sleep is refused");

      // P1-6: Creating a missing session inside a split workspace cell under "fit-window" uses the cell's dimensions, not full window width!
      await control({
        preferences: { new_session_size: { mode: "fit-window" } },
        workspace: {
          name: "CellBirthSize",
          tree: {
            kind: "split",
            direction: "row",
            weights: [50, 50],
            children: [
              leaf("ws01"),
              leaf("ws-fresh-cell"),
            ],
          },
        },
      });
      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=CellBirthSize`, { waitUntil: "load" });
      await page.locator(".ws-landing__open").click();
      await page.waitForFunction(() => Boolean(document.querySelector('.ws-cell[data-ws-session="ws-fresh-cell"] [data-ws-affordance="create"]')), undefined, { timeout: 8000 });
      await page.locator('.ws-cell[data-ws-session="ws-fresh-cell"] [data-ws-affordance="create"]').click();
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws-fresh-cell"]')?.dataset.wsState === "live", undefined, { timeout: 8000 });
      const birthSnap = await snap();
      const createdEntry = birthSnap.sessionCreateLog.find((e) => e.name === "ws-fresh-cell");
      assert.ok(createdEntry && typeof createdEntry.columns === "number" && createdEntry.columns >= 40 && createdEntry.columns < 110,
        `Split-cell fit-window creation must size to cell (~60-85 cols) rather than full 1280px window (~150 cols), got ${JSON.stringify(createdEntry)}`);

      assert.deepEqual(errors, [], `v0.1.88 sleeping panes UX errors (${ENGINE}): ${JSON.stringify(errors)}`);
      await ctx.close();

      // 31b. Sleeping-pane suspension/resume resilience (Finding #3) &
      //      staggered single-render stale refresh vs immediate manual refresh (Finding #8).
      await control({
        reset: true,
        sessions: ["ws01", "ws02", "ws03", "ws04"],
        workspace: {
          name: "SleepResilienceWS",
          tree: {
            kind: "split",
            direction: "row",
            weights: [50, 50],
            children: [
              { kind: "split", direction: "column", weights: [50, 50], children: [leaf("ws01"), leaf("ws02")] },
              { kind: "split", direction: "column", weights: [50, 50], children: [leaf("ws03"), leaf("ws04")] },
            ],
          },
        },
      });
      for (const name of ["ws02", "ws03", "ws04"]) {
        await control({
          session: name,
          previewRows: [`${name}-initial-snap`],
          previewAnsiRows: [`\x1b[1;32m${name}-initial-snap\x1b[0m`],
        });
      }

      const resCtx = await browser.newContext(contextOptions({ viewport: { width: 1280, height: 800 } }));
      await resCtx.addInitScript(() => {
        const RealDate = window.Date;
        window.__perseaDateOffsetMs = 0;
        const origNow = RealDate.now.bind(RealDate);
        RealDate.now = () => origNow() + (window.__perseaDateOffsetMs || 0);
      });
      const resPage = await resCtx.newPage();
      const resErrors = [];
      let allowRes503 = false;
      resPage.on("pageerror", (e) => resErrors.push(`pageerror: ${e.message}`));
      resPage.on("console", (m) => {
        if (m.type() !== "error") return;
        const text = m.text();
        if (allowRes503 && /503|Service Unavailable/i.test(text)) return;
        resErrors.push(`console: ${text}`);
      });

      await resPage.goto(`${fixture.origin}/workspace?engine=unified-dev#name=SleepResilienceWS`, { waitUntil: "load" });
      await resPage.locator(".ws-landing__open").click();
      await resPage.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 4, undefined, { timeout: 10000 });

      // Put ws02, ws03, ws04 to sleep so ws01 remains live and 3 panes are sleeping.
      for (const name of ["ws02", "ws03", "ws04"]) {
        await resPage.locator(`.ws-cell[data-ws-session="${name}"] .persea-unified-tag`).click();
        const sleepItem = resPage.locator(`.ws-cell[data-ws-session="${name}"] .persea-unified-identity__sleep-btn`);
        await sleepItem.waitFor({ state: "visible", timeout: 5000 });
        await sleepItem.click();
        await resPage.waitForFunction((n) => document.querySelector(`.ws-cell[data-ws-session="${n}"]`)?.dataset.wsState === "sleeping", name, { timeout: 8000 });
      }

      // Refresh ws02 once so it has a known Path B preview snapshot before testing suspension.
      await resPage.locator('.ws-cell[data-ws-session="ws02"] [data-ws-affordance="refresh_preview"]').click();
      await resPage.waitForFunction(() => (document.querySelector('.ws-cell[data-ws-session="ws02"] .ws-cell__sleep-screen')?.textContent ?? "").includes("ws02-initial-snap"), undefined, { timeout: 5000 });

      // (a) Finding #3: Persisted pagehide/pageshow during an in-flight sleeping-pane Refresh.
      let releaseBlockedPreview;
      const blockedPreviewHit = new Promise((resolve) => {
        resPage.route("**/api/session-previews*", async (route) => {
          if (route.request().url().includes("session_id=") && !releaseBlockedPreview) {
            resolve();
            await new Promise((done) => { releaseBlockedPreview = done; });
            await route.abort("aborted").catch(() => {});
            return;
          }
          await route.continue();
        });
      });
      await resPage.locator('.ws-cell[data-ws-session="ws02"] [data-ws-affordance="refresh_preview"]').click();
      await blockedPreviewHit;
      await resPage.waitForFunction(() => {
        const btn = document.querySelector('.ws-cell[data-ws-session="ws02"] [data-ws-affordance="refresh_preview"]');
        return Boolean(btn && btn.disabled && btn.getAttribute("aria-busy") === "true");
      }, undefined, { timeout: 5000 });

      await resPage.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      });
      await resPage.unroute("**/api/session-previews*");
      if (releaseBlockedPreview) releaseBlockedPreview();
      await resPage.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      });

      const afterRefreshSuspend = await resPage.evaluate(() => {
        const cell = document.querySelector('.ws-cell[data-ws-session="ws02"]');
        const refreshBtn = cell?.querySelector('[data-ws-affordance="refresh_preview"]');
        const wakeBtn = cell?.querySelector('[data-ws-affordance="wake"]');
        return {
          state: cell?.dataset.wsState ?? "",
          text: cell?.querySelector(".ws-cell__sleep-screen")?.textContent ?? "",
          refreshDisabled: Boolean(refreshBtn?.disabled),
          refreshBusy: refreshBtn?.getAttribute("aria-busy") ?? "",
          wakeDisabled: Boolean(wakeBtn?.disabled),
          wakeText: wakeBtn?.textContent ?? "",
        };
      });
      assert.equal(afterRefreshSuspend.state, "sleeping", `Interrupted Refresh must stay sleeping: ${JSON.stringify(afterRefreshSuspend)}`);
      assert.ok(afterRefreshSuspend.text.includes("ws02-initial-snap"), `Interrupted Refresh must preserve frozen frame: ${JSON.stringify(afterRefreshSuspend)}`);
      assert.equal(afterRefreshSuspend.refreshDisabled, false, `Refresh button must be re-enabled after pageshow: ${JSON.stringify(afterRefreshSuspend)}`);
      assert.equal(afterRefreshSuspend.refreshBusy, "false", `Refresh aria-busy must clear after pageshow: ${JSON.stringify(afterRefreshSuspend)}`);
      assert.equal(afterRefreshSuspend.wakeDisabled, false, `Wake button must stay enabled after pageshow: ${JSON.stringify(afterRefreshSuspend)}`);

      // Confirm manual Refresh actually works after restore.
      await control({ session: "ws02", previewRows: ["ws02-after-refresh-restore"], previewAnsiRows: ["ws02-after-refresh-restore"] });
      await resPage.locator('.ws-cell[data-ws-session="ws02"] [data-ws-affordance="refresh_preview"]').click();
      await resPage.waitForFunction(() => (document.querySelector('.ws-cell[data-ws-session="ws02"] .ws-cell__sleep-screen')?.textContent ?? "").includes("ws02-after-refresh-restore"), undefined, { timeout: 5000 });

      // (b) Finding #3 (P1): Persisted pagehide/pageshow during an in-flight
      //     sleeping-pane Wake whose pre-suspend /api/inventory request later
      //     rejects with HTTP 503 AFTER pageshow must NOT strand the cell on
      //     Failed/Retry; the pane must remain cleanly sleeping & wakeable!
      let releaseBlockedInv;
      let markBlockedInvDone;
      const blockedInvDone = new Promise((resolve) => { markBlockedInvDone = resolve; });
      const blockedInvHit = new Promise((resolve) => {
        resPage.route("**/api/inventory", async (route) => {
          if (!releaseBlockedInv) {
            resolve();
            await new Promise((done) => { releaseBlockedInv = done; });
            await route.fulfill({ status: 503, contentType: "text/plain", body: "inventory temporarily unavailable" });
            markBlockedInvDone();
            return;
          }
          await route.continue();
        });
      });
      await resPage.locator('.ws-cell[data-ws-session="ws02"] [data-ws-affordance="wake"]').click();
      await blockedInvHit;
      await resPage.waitForFunction(() => {
        const cell = document.querySelector('.ws-cell[data-ws-session="ws02"]');
        const wakeBtn = cell?.querySelector('[data-ws-affordance="wake"]');
        const refreshBtn = cell?.querySelector('[data-ws-affordance="refresh_preview"]');
        return Boolean(wakeBtn?.disabled && refreshBtn?.disabled && (wakeBtn?.textContent ?? "").includes("Waking"));
      }, undefined, { timeout: 5000 });

      await resPage.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      });
      await resPage.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      });

      // Now reject the stale pre-suspend /api/inventory with HTTP 503 AFTER restore!
      allowRes503 = true;
      const rejectedInvResp = resPage.waitForResponse((resp) => resp.url().includes("/api/inventory") && resp.status() === 503);
      releaseBlockedInv();
      await Promise.all([blockedInvDone, rejectedInvResp]);
      await resPage.unroute("**/api/inventory");
      await resPage.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      allowRes503 = false;

      const afterWakeSuspend = await resPage.evaluate(() => {
        const cell = document.querySelector('.ws-cell[data-ws-session="ws02"]');
        const refreshBtn = cell?.querySelector('[data-ws-affordance="refresh_preview"]');
        const wakeBtn = cell?.querySelector('[data-ws-affordance="wake"]');
        return {
          state: cell?.dataset.wsState ?? "",
          text: cell?.querySelector(".ws-cell__sleep-screen")?.textContent ?? "",
          refreshDisabled: Boolean(refreshBtn?.disabled),
          wakeDisabled: Boolean(wakeBtn?.disabled),
          wakeText: wakeBtn?.textContent ?? "",
        };
      });
      assert.equal(afterWakeSuspend.state, "sleeping", `Interrupted Wake with late 503 must stay sleeping, not Failed: ${JSON.stringify(afterWakeSuspend)}`);
      assert.ok(afterWakeSuspend.text.includes("ws02-after-refresh-restore"), `Interrupted Wake must preserve frozen frame: ${JSON.stringify(afterWakeSuspend)}`);
      assert.equal(afterWakeSuspend.refreshDisabled, false, `Refresh button must be usable after interrupted Wake restore: ${JSON.stringify(afterWakeSuspend)}`);
      assert.equal(afterWakeSuspend.wakeDisabled, false, `Wake button must be usable after interrupted Wake restore: ${JSON.stringify(afterWakeSuspend)}`);
      assert.equal(afterWakeSuspend.wakeText, "Wake", `Wake label must reset from Waking… after restore: ${JSON.stringify(afterWakeSuspend)}`);

      // (c) Finding #3: Shared preview-cache subscription is reinstalled after pageshow restore!
      await control({ session: "ws02", previewRows: ["ws02-cache-update-after-restore"], previewAnsiRows: ["ws02-cache-update-after-restore"] });
      await resPage.locator(".ws-workspace-dashboard").click();
      await resPage.locator(".ws-dashboard-overlay[data-open='true'] .session-card").first().waitFor({ state: "visible", timeout: 8000 });
      const ws02RestoreCard = resPage.locator(".ws-dashboard-overlay .session-card").filter({ has: resPage.locator(".session-name", { hasText: "ws02" }) }).first();
      await ws02RestoreCard.locator(".session-preview-row-button").click();
      const restorePreviewDialog = resPage.locator("dialog.session-preview-dialog[open]");
      await restorePreviewDialog.waitFor({ state: "visible", timeout: 5000 });
      await restorePreviewDialog.locator("button.session-preview-refresh").click();
      await resPage.waitForFunction(() => (document.querySelector("dialog.session-preview-dialog[open] .session-preview-screen")?.textContent ?? "").includes("ws02-cache-update-after-restore"), undefined, { timeout: 5000 });
      await resPage.keyboard.press("Escape");
      await resPage.waitForFunction(() => !document.querySelector("dialog.session-preview-dialog[open]"), undefined, { timeout: 5000 });
      await resPage.keyboard.press("Escape");
      await resPage.waitForFunction(() => document.querySelector(".ws-dashboard-overlay")?.dataset.open === "false", undefined, { timeout: 5000 });
      const cachedAfterRestoreText = await resPage.locator('.ws-cell[data-ws-session="ws02"] .ws-cell__sleep-screen').textContent();
      assert.ok(cachedAfterRestoreText && cachedAfterRestoreText.includes("ws02-cache-update-after-restore"),
        `Preview-cache subscription must keep delivering updates after pageshow restore (got ${JSON.stringify(cachedAfterRestoreText)})`);

      // (c2) Finding #8: Concurrent Dashboard shared-cache preview update while
      //      ws02's own Refresh is in flight (and later fails with HTTP 503) must
      //      NOT be discarded or overwritten by the failed pane fetch!
      let releasePendingPanePreview;
      let markPendingPanePreviewDone;
      const pendingPanePreviewDone = new Promise((resolve) => { markPendingPanePreviewDone = resolve; });
      let heldFirstWs02Preview = false;
      const pendingPanePreviewHit = new Promise((resolve) => {
        resPage.route("**/api/session-previews*", async (route) => {
          if (!heldFirstWs02Preview) {
            heldFirstWs02Preview = true;
            resolve();
            await new Promise((done) => { releasePendingPanePreview = done; });
            await route.fulfill({ status: 503, contentType: "text/plain", body: "server_unavailable" });
            markPendingPanePreviewDone();
            return;
          }
          await route.continue();
        });
      });
      await resPage.locator('.ws-cell[data-ws-session="ws02"] [data-ws-affordance="refresh_preview"]').click();
      await pendingPanePreviewHit;

      // While ws02's own Refresh is still pending, refresh ws02 from Dashboard overlay!
      await control({ session: "ws02", previewRows: ["ws02-concurrent-dashboard-fresh"], previewAnsiRows: ["ws02-concurrent-dashboard-fresh"] });
      await resPage.locator(".ws-workspace-dashboard").click();
      await resPage.locator(".ws-dashboard-overlay[data-open='true'] .session-card").first().waitFor({ state: "visible", timeout: 8000 });
      const ws02ConcurrentCard = resPage.locator(".ws-dashboard-overlay .session-card").filter({ has: resPage.locator(".session-name", { hasText: "ws02" }) }).first();
      await ws02ConcurrentCard.locator(".session-preview-row-button").click();
      const concurrentDialog = resPage.locator("dialog.session-preview-dialog[open]");
      await concurrentDialog.waitFor({ state: "visible", timeout: 5000 });
      await concurrentDialog.locator("button.session-preview-refresh").click();
      await resPage.waitForFunction(() => (document.querySelector("dialog.session-preview-dialog[open] .session-preview-screen")?.textContent ?? "").includes("ws02-concurrent-dashboard-fresh"), undefined, { timeout: 5000 });
      await resPage.keyboard.press("Escape");
      await resPage.waitForFunction(() => !document.querySelector("dialog.session-preview-dialog[open]"), undefined, { timeout: 5000 });
      await resPage.keyboard.press("Escape");
      await resPage.waitForFunction(() => document.querySelector(".ws-dashboard-overlay")?.dataset.open === "false", undefined, { timeout: 5000 });

      // ws02 must ALREADY show the concurrent Dashboard preview while its own fetch is pending.
      const beforeFailText = await resPage.locator('.ws-cell[data-ws-session="ws02"] .ws-cell__sleep-screen').textContent();
      assert.ok(beforeFailText && beforeFailText.includes("ws02-concurrent-dashboard-fresh"),
        `Concurrent Dashboard refresh must update sleeping pane even while its own fetch is pending (got ${JSON.stringify(beforeFailText)})`);

      // Now fail ws02's own held fetch with HTTP 503 and verify the newer
      // Dashboard frame is preserved cleanly with no stale error badge!
      allowRes503 = true;
      const failedPreviewResp = resPage.waitForResponse((resp) => resp.url().includes("/api/session-previews") && resp.status() === 503);
      releasePendingPanePreview();
      await Promise.all([pendingPanePreviewDone, failedPreviewResp]);
      await resPage.unroute("**/api/session-previews*");
      await resPage.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      allowRes503 = false;

      const afterConcurrentFail = await resPage.evaluate(() => {
        const cell = document.querySelector('.ws-cell[data-ws-session="ws02"]');
        const refreshBtn = cell?.querySelector('[data-ws-affordance="refresh_preview"]');
        return {
          text: cell?.querySelector(".ws-cell__sleep-screen")?.textContent ?? "",
          refreshDisabled: Boolean(refreshBtn?.disabled),
          sleepError: cell?.querySelector(".ws-cell__sleep-meta")?.dataset.wsSleepError ?? "",
        };
      });
      assert.ok(afterConcurrentFail.text.includes("ws02-concurrent-dashboard-fresh"),
        `Failed pane fetch must preserve concurrent Dashboard preview (got ${JSON.stringify(afterConcurrentFail)})`);
      assert.equal(afterConcurrentFail.refreshDisabled, false, `Refresh button must clear loading after failed fetch: ${JSON.stringify(afterConcurrentFail)}`);
      assert.equal(afterConcurrentFail.sleepError, "false", `Failed older fetch must not slap error badge over newer concurrent Dashboard preview: ${JSON.stringify(afterConcurrentFail)}`);

      // (d) Finding #8: Automatic stale sleeping-pane refresh staggers on the 550ms queue
      //     and performs strictly 1 frame render per pane (not 2); manual Refresh jumps
      //     ahead of an actively occupied stale-refresh queue and executes immediately!
      for (const name of ["ws02", "ws03", "ws04"]) {
        await control({
          session: name,
          previewRows: [`${name}-stale-refreshed`],
          previewAnsiRows: [`${name}-stale-refreshed`],
        });
      }
      const sessionIdByName = Object.fromEntries((await snap()).sessions.map((s) => [s.name, s.sessionId]));
      const nameBySessionId = Object.fromEntries(Object.entries(sessionIdByName).map(([n, id]) => [id, n]));
      const staleReqTimes = [];
      await resPage.route("**/api/session-previews*", async (route) => {
        const url = new URL(route.request().url());
        const sid = url.searchParams.get("session_id") || "";
        staleReqTimes.push({ name: nameBySessionId[sid] || sid, url: route.request().url(), at: Date.now() });
        await route.continue();
      });
      await resPage.evaluate(() => {
        window.__sleepGridRenders = { ws02: 0, ws03: 0, ws04: 0 };
        window.__sleepObservers = [];
        for (const name of ["ws02", "ws03", "ws04"]) {
          const screen = document.querySelector(`.ws-cell[data-ws-session="${name}"] .ws-cell__sleep-screen`);
          const obs = new MutationObserver((records) => {
            for (const rec of records) {
              for (const node of rec.addedNodes) {
                if (node instanceof Element && node.classList.contains("ws-sleep-grid")) {
                  window.__sleepGridRenders[name] += 1;
                }
              }
            }
          });
          obs.observe(screen, { childList: true });
          window.__sleepObservers.push(obs);
        }
        // Advance clock past SLEEP_PREVIEW_STALE_MS (5m) and trigger visibility presentation refresh.
        window.__perseaDateOffsetMs = 6 * 60 * 1000;
        document.dispatchEvent(new Event("visibilitychange"));
      });

      await resPage.waitForFunction(() => ["ws02", "ws03", "ws04"].every((name) =>
        (document.querySelector(`.ws-cell[data-ws-session="${name}"] .ws-cell__sleep-screen`)?.textContent ?? "").includes(`${name}-stale-refreshed`),
      ), undefined, { timeout: 10000 });
      const staleRenders = await resPage.evaluate(() => ({ ...window.__sleepGridRenders }));
      assert.equal(staleReqTimes.length, 3, `Expected 3 stale preview requests, got ${staleReqTimes.length}`);
      const gap1 = staleReqTimes[1].at - staleReqTimes[0].at;
      const gap2 = staleReqTimes[2].at - staleReqTimes[1].at;
      assert.ok(gap1 >= 400 && gap2 >= 400,
        `Automatic stale sleeping-pane refreshes must stagger (~550ms queue), got gaps ${gap1}ms, ${gap2}ms`);
      assert.deepEqual(staleRenders, { ws02: 1, ws03: 1, ws04: 1 },
        `Each successful sleeping-pane preview fetch must render strictly once (got ${JSON.stringify(staleRenders)})`);

      // Now test manual Refresh WHILE the stale-refresh queue is actively occupied:
      // refresh ws04 at +9m so at +12m ws02 & ws03 are stale (entering the 550ms
      // queue) while ws04 is fresh (Refresh enabled). Click ws04's Refresh right
      // after ws02 starts so ws04 must jump AHEAD of queued ws03!
      await control({ session: "ws04", previewRows: ["ws04-mid-fresh"], previewAnsiRows: ["ws04-mid-fresh"] });
      await resPage.evaluate(() => { window.__perseaDateOffsetMs = 9 * 60 * 1000; });
      await resPage.locator('.ws-cell[data-ws-session="ws04"] [data-ws-affordance="refresh_preview"]').click();
      await resPage.waitForFunction(() =>
        (document.querySelector('.ws-cell[data-ws-session="ws04"] .ws-cell__sleep-screen')?.textContent ?? "").includes("ws04-mid-fresh"),
      undefined, { timeout: 5000 });

      for (const name of ["ws02", "ws03", "ws04"]) {
        await control({ session: name, previewRows: [`${name}-wave2-done`], previewAnsiRows: [`${name}-wave2-done`] });
      }
      staleReqTimes.length = 0;
      await resPage.evaluate(() => {
        window.__sleepGridRenders = { ws02: 0, ws03: 0, ws04: 0 };
        window.__perseaDateOffsetMs = 12 * 60 * 1000;
        document.dispatchEvent(new Event("visibilitychange"));
      });
      // Wait for ws02 (1st queued stale pane) to fire while ws03 is still waiting 550ms.
      const waitWave2FirstDeadline = Date.now() + 5000;
      while (staleReqTimes.length < 1 && Date.now() < waitWave2FirstDeadline) {
        await new Promise((r) => setTimeout(r, 15));
      }
      assert.equal(staleReqTimes.length, 1, `Expected 1st queued stale pane to start (got ${JSON.stringify(staleReqTimes)})`);
      const manualClickAt = Date.now();
      await resPage.locator('.ws-cell[data-ws-session="ws04"] [data-ws-affordance="refresh_preview"]').click();
      await resPage.waitForFunction(() => ["ws02", "ws03", "ws04"].every((name) =>
        (document.querySelector(`.ws-cell[data-ws-session="${name}"] .ws-cell__sleep-screen`)?.textContent ?? "").includes(`${name}-wave2-done`),
      ), undefined, { timeout: 10000 });
      const wave2Names = staleReqTimes.map((r) => r.name);
      assert.deepEqual(wave2Names, ["ws02", "ws04", "ws03"],
        `Manual Refresh on ws04 must jump ahead of queued stale ws03 (got order ${JSON.stringify(wave2Names)})`);
      const manualLatency = staleReqTimes[1].at - manualClickAt;
      const queuedGapAfterManual = staleReqTimes[2].at - staleReqTimes[1].at;
      assert.ok(manualLatency < 400, `Manual Refresh must execute immediately while queue is occupied (latency=${manualLatency}ms)`);
      assert.ok(queuedGapAfterManual >= 400, `Queued stale ws03 must remain staggered after manual ws04 (gap=${queuedGapAfterManual}ms)`);
      const wave2Renders = await resPage.evaluate(() => {
        for (const obs of window.__sleepObservers || []) obs.disconnect();
        return { ...window.__sleepGridRenders };
      });
      assert.deepEqual(wave2Renders, { ws02: 1, ws03: 1, ws04: 1 },
        `Wave 2 occupied-queue refreshes must each render strictly once (got ${JSON.stringify(wave2Renders)})`);
      await resPage.unroute("**/api/session-previews*");

      // Final Finding #3 check: confirm ws02 (whose pre-suspend Wake hit late 503)
      // still wakes cleanly to live when clicked now!
      await resPage.locator('.ws-cell[data-ws-session="ws02"] [data-ws-affordance="wake"]').click();
      await resPage.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws02"]')?.dataset.wsState === "live", undefined, { timeout: 8000 });

      assert.deepEqual(resErrors, [], `Sleeping-pane resilience/stagger errors (${ENGINE}): ${JSON.stringify(resErrors)}`);
      await resCtx.close();
    }

    // =========================================================================
    // 32. Per-View Composer Resize Persistence (v0.1.89)
    // =========================================================================
    if (!ONLY_OVERLAY && !ONLY_SIZING) {
      await control({
        reset: true,
        sessions: ["ws01", "ws02"],
        workspace: {
          name: "ComposerHeightIso",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws01"), leaf("ws02")] },
        },
      });
      const ctx = await browser.newContext(contextOptions({ viewport: { width: 1280, height: 800 } }));
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
      page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });

      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=ComposerHeightIso`, { waitUntil: "load" });
      await page.locator(".ws-landing__open").click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2, undefined, { timeout: 10000 });

      // Open Composer in both panes.
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-composer-toggle').click();
      await page.locator('.ws-cell[data-ws-session="ws01"] .attachment-page__composer[data-open="true"]').waitFor({ state: "visible", timeout: 5000 });
      await page.locator('.ws-cell[data-ws-session="ws02"] .persea-unified-composer-toggle').click();
      await page.locator('.ws-cell[data-ws-session="ws02"] .attachment-page__composer[data-open="true"]').waitFor({ state: "visible", timeout: 5000 });

      const globalPrefsBefore = await page.evaluate(() => localStorage.getItem("persea-terminal.preferences.v1"));
      const ws02Before = await page.evaluate(() => {
        const panel = document.querySelector('.ws-cell[data-ws-session="ws02"] .attachment-page__composer');
        return {
          size: panel?.dataset.size ?? "",
          valuenow: panel?.querySelector(".attachment-page__composer-grip")?.getAttribute("aria-valuenow") ?? "",
        };
      });

      // Resize ws01's Composer via its keyboard-accessible grip (End -> 55% compact density max).
      const ws01Grip = page.locator('.ws-cell[data-ws-session="ws01"] .attachment-page__composer-grip');
      await ws01Grip.focus();
      await page.keyboard.press("End");
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws01"] .attachment-page__composer-grip')?.getAttribute("aria-valuenow") === "55", undefined, { timeout: 5000 });

      const afterResize = await page.evaluate(() => {
        const p1 = document.querySelector('.ws-cell[data-ws-session="ws01"] .attachment-page__composer');
        const p2 = document.querySelector('.ws-cell[data-ws-session="ws02"] .attachment-page__composer');
        return {
          ws01Size: p1?.dataset.size ?? "",
          ws01Now: p1?.querySelector(".attachment-page__composer-grip")?.getAttribute("aria-valuenow") ?? "",
          ws02Size: p2?.dataset.size ?? "",
          ws02Now: p2?.querySelector(".attachment-page__composer-grip")?.getAttribute("aria-valuenow") ?? "",
          globalPrefsAfter: localStorage.getItem("persea-terminal.preferences.v1"),
          wsHeightStore: localStorage.getItem("persea-terminal.composer-height.workspaces.v1") ?? "",
        };
      });
      assert.equal(afterResize.ws01Size, "expanded");
      assert.equal(afterResize.ws01Now, "55");
      assert.equal(afterResize.ws02Size, ws02Before.size, `Resizing ws01 Composer must NOT change ws02 size (${JSON.stringify(afterResize)})`);
      assert.equal(afterResize.ws02Now, ws02Before.valuenow, `Resizing ws01 Composer must NOT change ws02 height (${JSON.stringify(afterResize)})`);
      assert.equal(afterResize.globalPrefsAfter, globalPrefsBefore, "Resizing Composer must NOT mutate global PreferencesV1");
      assert.ok(afterResize.wsHeightStore.includes("55"), `Workspace composer height store must record 55% (${afterResize.wsHeightStore})`);

      // Send text in ws01 Composer and reopen -> custom height must survive Send -> Reopen!
      await page.locator('.ws-cell[data-ws-session="ws01"] .attachment-page__composer textarea').fill("echo composer-height-persists");
      await page.locator('.ws-cell[data-ws-session="ws01"] .attachment-page__composer-send').click();
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws01"] .attachment-page__composer')?.dataset.open === "false", undefined, { timeout: 5000 });
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-composer-toggle').click();
      await page.locator('.ws-cell[data-ws-session="ws01"] .attachment-page__composer[data-open="true"]').waitFor({ state: "visible", timeout: 5000 });
      const afterSendReopen = await page.evaluate(() => ({
        size: document.querySelector('.ws-cell[data-ws-session="ws01"] .attachment-page__composer')?.dataset.size ?? "",
        now: document.querySelector('.ws-cell[data-ws-session="ws01"] .attachment-page__composer-grip')?.getAttribute("aria-valuenow") ?? "",
      }));
      assert.deepEqual(afterSendReopen, { size: "expanded", now: "55" }, "Composer height must persist across Send -> Reopen");

      // Reload workspace -> ws01 restores 55% expanded while ws02 stays untouched compact.
      await page.reload({ waitUntil: "load" });
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2, undefined, { timeout: 10000 });
      const afterReload = await page.evaluate(() => ({
        ws01Size: document.querySelector('.ws-cell[data-ws-session="ws01"] .attachment-page__composer')?.dataset.size ?? "",
        ws01Now: document.querySelector('.ws-cell[data-ws-session="ws01"] .attachment-page__composer-grip')?.getAttribute("aria-valuenow") ?? "",
        ws02Size: document.querySelector('.ws-cell[data-ws-session="ws02"] .attachment-page__composer')?.dataset.size ?? "",
        ws02Now: document.querySelector('.ws-cell[data-ws-session="ws02"] .attachment-page__composer-grip')?.getAttribute("aria-valuenow") ?? "",
      }));
      assert.equal(afterReload.ws01Size, "expanded");
      assert.equal(afterReload.ws01Now, "55");
      assert.equal(afterReload.ws02Size, ws02Before.size);
      assert.equal(afterReload.ws02Now, ws02Before.valuenow);

      assert.deepEqual(errors, [], `v0.1.89 composer height isolation errors (${ENGINE}): ${JSON.stringify(errors)}`);
      await ctx.close();
    }

    // 25. v0.1.96 P1 natural-focus early typing on cold initial workspace open
    // AND explicit Wake: typing while PREPARE is held (with zero manual .focus()
    // intervention) must pause typing so a post-CONTROL tail never executes.
    if (!ONLY_OVERLAY && !ONLY_SIZING) {
      await control({
        reset: true,
        sessions: ["ws01"],
        preferences: { theme: "tokyo-night", revision: 1, stored: true, available: true },
        workspace: { name: "ColdEarly", tree: leaf("ws01") },
      });
      await control({ session: "ws01", resumeSupported: true, holdPrepareMs: 800 });
      const ctx = await browser.newContext(contextOptions({ viewport: { width: 1280, height: 800 } }));
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });

      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=ColdEarly`, { waitUntil: "load" });
      await page.locator(".ws-landing__open").click();
      await page.waitForSelector('.ws-cell[data-ws-session="ws01"]', { timeout: 5000 });
      await page.keyboard.type("ab");
      await control({ session: "ws01", holdPrepareMs: 0 });
      await page.waitForFunction(() =>
        document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "live", null, { timeout: 8000 });
      await page.keyboard.type("cd\r");
      await page.waitForTimeout(150);
      const afterColdInputs = (await snap()).attachments.filter((a) => a.session === "ws01").flatMap((a) => a.inputs).join("");
      const coldPaused = await page.evaluate(() => {
        const paused = document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-paused');
        return Boolean(paused && !paused.hidden && getComputedStyle(paused).display !== "none");
      });
      assert.equal(coldPaused, true, `cold-open early typing did not pause typing (${ENGINE})`);
      assert.equal(afterColdInputs, "", `cold-open early typing leaked truncated tail (${ENGINE}: ${JSON.stringify(afterColdInputs)})`);
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-paused__resume').click();
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-paused')?.hidden === true, null, { timeout: 5000 });

      // Sleep ws01, hold PREPARE, click Wake, and immediately type "ef" with
      // zero manual .focus() -> must pause typing before "gh\r" reaches shell.
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-tag').click();
      const sleepBtn = page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-identity__sleep-btn');
      await sleepBtn.waitFor({ state: "visible", timeout: 5000 });
      await sleepBtn.click();
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "sleeping", null, { timeout: 5000 });
      await control({ session: "ws01", holdPrepareMs: 800 });
      const beforeWakeInputs = (await snap()).attachments.filter((a) => a.session === "ws01").flatMap((a) => a.inputs).join("");
      await page.locator('.ws-cell[data-ws-session="ws01"] [data-ws-affordance="wake"]').click();
      await page.keyboard.type("ef");
      await control({ session: "ws01", holdPrepareMs: 0 });
      await page.waitForFunction(() =>
        document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "live", null, { timeout: 8000 });
      await page.keyboard.type("gh\r");
      await page.waitForTimeout(150);
      const afterWakeInputs = (await snap()).attachments.filter((a) => a.session === "ws01").flatMap((a) => a.inputs).join("");
      const wakePaused = await page.evaluate(() => {
        const paused = document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-paused');
        return Boolean(paused && !paused.hidden && getComputedStyle(paused).display !== "none");
      });
      assert.equal(wakePaused, true, `Wake early typing did not pause typing (${ENGINE})`);
      assert.equal(afterWakeInputs, beforeWakeInputs, `Wake early typing leaked truncated tail (${ENGINE}: ${JSON.stringify(afterWakeInputs.slice(beforeWakeInputs.length))})`);
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-paused__resume').click();
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-paused')?.hidden === true, null, { timeout: 5000 });

      // Workspace transient reconnect (browser_liveness -> reconnecting): focus
      // sits on pane header/tag chrome (not xterm) while reconnecting; typing
      // "ab" must pause typing so post-CONTROL "cd\r" never executes.
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-tag').click();
      await control({ session: "ws01", holdPrepareMs: 800 });
      const beforeReconnectInputs = (await snap()).attachments.filter((a) => a.session === "ws01").flatMap((a) => a.inputs).join("");
      await control({ session: "ws01", closeLive: "browser_liveness" });
      await page.waitForFunction(() => {
        const s = document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState;
        return s === "reconnecting" || s === "reattaching";
      }, null, { timeout: 5000 });
      await page.keyboard.type("ab");
      await control({ session: "ws01", holdPrepareMs: 0 });
      await page.waitForFunction(() =>
        document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "live", null, { timeout: 8000 });
      await page.keyboard.type("cd\r");
      await page.waitForTimeout(150);
      const afterReconnectInputs = (await snap()).attachments.filter((a) => a.session === "ws01").flatMap((a) => a.inputs).join("");
      const reconnectPaused = await page.evaluate(() => {
        const paused = document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-paused');
        return Boolean(paused && !paused.hidden && getComputedStyle(paused).display !== "none");
      });
      assert.equal(reconnectPaused, true, `workspace transient reconnect early typing did not pause typing (${ENGINE})`);
      assert.equal(afterReconnectInputs, beforeReconnectInputs,
        `workspace transient reconnect leaked truncated tail (${ENGINE}: ${JSON.stringify(afterReconnectInputs.slice(beforeReconnectInputs.length))})`);
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-paused__resume').click();
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-paused')?.hidden === true, null, { timeout: 5000 });

      // Take control on a displaced pane: the card stays up until the claim is
      // answered, and what is typed meanwhile is lost all the same.
      const beforeClaimInputs = (await snap()).attachments.filter((a) => a.session === "ws01").flatMap((a) => a.inputs).join("");
      await control({ session: "ws01", foreignHolder: true, closeLive: "control_displaced" });
      const claim = page.locator('.ws-cell[data-ws-session="ws01"] [data-ws-affordance="take_control"], .ws-cell[data-ws-session="ws01"] .persea-unified-notice__take-control').filter({ visible: true }).first();
      await claim.waitFor({ state: "visible", timeout: 5000 });
      await control({ session: "ws01", holdTakeoverMs: 600 });
      await claim.click();
      await page.keyboard.type("ab");
      await page.waitForFunction(() =>
        document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "live"
          && document.activeElement?.closest('.ws-cell[data-ws-session="ws01"] .persea-unified-terminal'), null, { timeout: 8000 });
      await page.keyboard.type("cd\r");
      await page.waitForTimeout(150);
      const afterClaimInputs = (await snap()).attachments.filter((a) => a.session === "ws01").flatMap((a) => a.inputs).join("");
      assert.equal(afterClaimInputs.slice(beforeClaimInputs.length).replace(/\x1b\[[IO]/g, ""), "",
        `Take control on a displaced pane leaked a cut command (${ENGINE})`);
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-paused__resume').click();
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-paused')?.hidden === true, null, { timeout: 5000 });

      // Workspace reattaching (generation_refit -> reattaching): natural focus
      // sits on pane chrome while reattaching; typing "xy" must pause typing so
      // post-CONTROL "zw\r" never executes.
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-tag').click();
      const beforeReattachInputs = (await snap()).attachments.filter((a) => a.session === "ws01").flatMap((a) => a.inputs).join("");
      await control({ session: "ws01", holdPrepareMs: 800 });
      await control({ session: "ws01", closeLive: "generation_refit" });
      await page.waitForFunction(() =>
        document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "reattaching", null, { timeout: 5000 });
      await page.keyboard.type("xy");
      await control({ session: "ws01", holdPrepareMs: 0 });
      await page.waitForFunction(() =>
        document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "live", null, { timeout: 8000 });
      await page.keyboard.type("zw\r");
      await page.waitForTimeout(150);
      const afterReattachInputs = (await snap()).attachments.filter((a) => a.session === "ws01").flatMap((a) => a.inputs).join("");
      const reattachPaused = await page.evaluate(() => {
        const paused = document.querySelector('.ws-cell[data-ws-session="ws01"] .persea-unified-paused');
        return Boolean(paused && !paused.hidden && getComputedStyle(paused).display !== "none");
      });
      assert.equal(reattachPaused, true, `workspace reattaching early typing did not pause typing (${ENGINE})`);
      assert.equal(afterReattachInputs, beforeReattachInputs,
        `workspace reattaching leaked truncated tail (${ENGINE}: ${JSON.stringify(afterReattachInputs.slice(beforeReattachInputs.length))})`);

      // Quick Shell: keys typed while the shell is being created must not press
      // the opener again (Space closes the drawer), reach the pane behind it, or
      // leave their tail in the new shell.
      await control({
        reset: true,
        sessions: ["ws01"],
        canCreateEphemeral: true,
        preferences: { theme: "tokyo-night", revision: 1, stored: true, available: true },
        workspace: { name: "ShellEarly", tree: leaf("ws01") },
      });
      await page.goto("about:blank");
      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=ShellEarly`, { waitUntil: "load" });
      await page.locator(".ws-landing__open").click();
      await page.waitForFunction(() =>
        document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "live", null, { timeout: 8000 });
      await control({ holdEphemeralCreateMs: 500 });
      await page.locator(".ws-workspace-quick-shell").click();
      await page.keyboard.type("echo truncated", { delay: 45 });
      await page.waitForFunction(() =>
        Boolean(document.activeElement?.closest(".persea-quick-shell .persea-unified-terminal")), null, { timeout: 8000 });
      await page.keyboard.type(" tail\r");
      await page.waitForTimeout(150);
      const shellInputs = (await snap()).attachments.flatMap((a) => a.inputs).join("");
      const shellPaused = await page.evaluate(() => {
        const paused = document.querySelector(".persea-quick-shell .persea-unified-paused");
        return Boolean(paused && !paused.hidden && paused.getClientRects().length > 0);
      });
      assert.equal(shellInputs, "", `Quick Shell early typing leaked (${ENGINE}: ${JSON.stringify(shellInputs)})`);
      assert.equal(shellPaused, true, `Quick Shell early typing did not pause typing (${ENGINE})`);

      assert.deepEqual(errors, [], `v0.1.96 cold-open/Wake early typing errors (${ENGINE}): ${JSON.stringify(errors)}`);
      await ctx.close();
    }

    // --- 25. Workspace Tabbed Slot Placements (device-local stacks, Warm pool reuse,
    // zero server writes on tab flip, reload cold inactive tabs, × anchor promotion,
    // narrow +N collapse + Next waiting jump, uniqueness, rename, scratch Save As, phone card) ---
    if (!ONLY_OVERLAY && !ONLY_SIZING && !ONLY_SLEEP) {
      await control({
        reset: true,
        sessions: ["ws01", "ws02", "ws03", "ws04", "ws05", "ws06"],
        preferences: { theme: "tokyo-night", revision: 1, stored: true, available: true },
        workspace: {
          name: "StackDesk",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws01"), leaf("ws02")] },
        },
      });
      await control({
        workspace: {
          name: "OtherStack",
          tree: leaf("ws05"),
        },
      });

      const ctx = await browser.newContext(contextOptions({ viewport: { width: 1400, height: 860 } }));
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });

      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=StackDesk`);
      await page.locator(".ws-landing__open").click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);

      // 25a. Single-tab slot hides tab bar completely (zero extra chrome) and leaves zero inline styles.
      assert.equal(await page.locator(".ws-cell__tabs-bar:not([hidden])").count(), 0,
        "1-tab workspace panes must keep .ws-cell__tabs-bar hidden");
      assert.equal(await page.evaluate(() => [...document.querySelectorAll(".ws-root [style]")].filter((el) => !el.closest(".persea-unified-terminal")).length), 0,
        "workspace chrome must have zero inline [style] attributes");

      const liveIds = (s) => new Map(s.attachments.filter((a) => a.live).map((a) => [a.session, a.id]));
      const idsBefore = liveIds(await snap());
      const writesBeforeTab = (await snap()).counters.workspaceWrites;
      const revBeforeTab = (await snap()).workspaces.find((w) => w.name === "StackDesk").revision;

      // 25b. Session Switcher "Open as tab here" opens ws03 as tab 2 in ws01's slot:
      // zero server writes, zero "Switched" banner, and ws01 stays warm in the shared pool!
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-tag').click();
      const openTabWs03 = page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-identity__details:not([hidden]) button[aria-label="Open ws03 as tab here"]');
      await openTabWs03.waitFor({ state: "visible" });
      await openTabWs03.click();
      await page.waitForFunction(() =>
        document.querySelectorAll('.ws-cell[data-ws-session="ws03"] .ws-cell__tab-item').length === 2
        && document.querySelector('.ws-cell[data-ws-session="ws03"] .ws-cell__tab-item[data-ws-tab-active="true"]')?.textContent?.includes("ws03")
        && document.querySelector('.ws-cell[data-ws-session="ws03"]')?.dataset.wsState === "live");
      await page.waitForTimeout(350);
      const afterTabOpenSnap = await snap();
      assert.equal(afterTabOpenSnap.counters.workspaceWrites, writesBeforeTab, "opening a tab must issue ZERO server workspace PUTs");
      assert.equal(afterTabOpenSnap.workspaces.find((w) => w.name === "StackDesk").revision, revBeforeTab, "server workspace revision must stay unchanged");
      assert.equal(await page.locator('.ws-cell[data-ws-session="ws03"][data-ws-switched="true"]').count(), 0,
        "opening a slot tab must NOT show Switched / Save switch state");
      assert.equal(liveIds(afterTabOpenSnap).get("ws01"), idsBefore.get("ws01"), "ws01 must stay warm in the shared tab pool");
      const ws03Id = liveIds(afterTabOpenSnap).get("ws03");
      assert.ok(ws03Id, "ws03 must attach live in the slot");
      assert.equal(await page.evaluate(() => [...document.querySelectorAll(".ws-root [style]")].filter((el) => !el.closest(".persea-unified-terminal")).length), 0,
        "visible tab bar must still have zero inline [style] attributes under strict CSP");

      // 25c. Global uniqueness: ws03 (already stacked in slot 1) cannot be opened as a duplicate tab in slot 2!
      await page.locator('.ws-cell[data-ws-session="ws02"] .persea-unified-tag').click();
      const ws02Menu = page.locator('.ws-cell[data-ws-session="ws02"] .persea-unified-identity__details:not([hidden])');
      await ws02Menu.waitFor({ state: "visible" });
      assert.equal(await ws02Menu.locator('button[aria-label="Open ws03 as tab here"]').isVisible(), false,
        "already-stacked session ws03 must not offer duplicate Open as tab here in another slot");
      await page.keyboard.press("Escape");

      // 25d. Flipping back and forth between ws01 and ws03 reuses exact Warm WebSockets (0 reconnect, 0 resize, 0 server writes)!
      await page.locator('.ws-cell[data-ws-session="ws03"] .ws-cell__tab', { hasText: "ws01" }).click();
      await page.waitForFunction(() =>
        document.querySelector('.ws-cell[data-ws-session="ws01"] .ws-cell__tab-item[data-ws-tab-active="true"]')?.textContent?.includes("ws01")
        && document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "live");
      await page.locator('.ws-cell[data-ws-session="ws01"] .ws-cell__tab', { hasText: "ws03" }).click();
      await page.waitForFunction(() =>
        document.querySelector('.ws-cell[data-ws-session="ws03"] .ws-cell__tab-item[data-ws-tab-active="true"]')?.textContent?.includes("ws03")
        && document.querySelector('.ws-cell[data-ws-session="ws03"]')?.dataset.wsState === "live");
      const afterFlipSnap = await snap();
      assert.equal(liveIds(afterFlipSnap).get("ws01"), idsBefore.get("ws01"), "flipping to ws01 must reuse exact warm WebSocket");
      assert.equal(liveIds(afterFlipSnap).get("ws03"), ws03Id, "flipping back to ws03 must reuse exact warm WebSocket");
      assert.ok(afterFlipSnap.attachments.every((a) => a.resizes === 0) && afterFlipSnap.counters.refits === 0,
        "tab flipping must emit zero RESIZE_REQUEST and zero refits");
      assert.equal(afterFlipSnap.counters.workspaceWrites, writesBeforeTab, "tab flipping must issue zero workspace PUTs");

      // 25e. Picking an unrelated session (ws04) via Session Switcher STILL triggers Switched / Save switch!
      await page.locator('.ws-cell[data-ws-session="ws02"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws02"] .persea-unified-identity__details:not([hidden]) .persea-session-switcher__row[aria-label="Switch to ws04"]').click();
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws02"]')?.dataset.wsSwitched === "true");
      // Return ws02 back to ws02.
      await page.locator('.ws-cell[data-ws-session="ws02"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws02"] .persea-unified-identity__details:not([hidden]) .persea-session-switcher__row[aria-label="Switch to ws02"]').click();
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws02"]')?.dataset.wsSwitched !== "true");

      // 25f. Browser reload attaches ONLY each slot's active tab (ws03 and ws02); inactive tab ws01 stays COLD!
      const ws01AttachCountBeforeReload = (await snap()).attachments.filter((a) => a.session === "ws01").length;
      await page.reload({ waitUntil: "load" });
      await page.waitForFunction(() =>
        document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2
        && document.querySelector('.ws-cell[data-ws-session="ws03"] .ws-cell__tab-item[data-ws-tab-active="true"]')?.textContent?.includes("ws03"));
      await page.waitForTimeout(250);
      const afterReloadSnap = await snap();
      const ws01AttachCountAfterReload = afterReloadSnap.attachments.filter((a) => a.session === "ws01").length;
      assert.equal(ws01AttachCountAfterReload, ws01AttachCountBeforeReload,
        "reload must keep inactive stacked tab ws01 cold (no new attachment until clicked)");

      // 25g. Narrow slot collapse +N with urgent agent dot & Next waiting jump to hidden stacked tab!
      await page.locator('.ws-cell[data-ws-session="ws03"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws03"] .persea-unified-identity__details:not([hidden]) button[aria-label="Open ws04 as tab here"]').click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-session="ws04"] .ws-cell__tab-item').length === 3);
      await control({
        agents: {
          ws01: {
            kind: "codex",
            id: "11111111-2222-4333-8444-555555555555",
            handle: "ag_k7v2aaaa",
            alias: "StackedWaiter",
            state: "attention",
            presence: "reported",
            revision: 1,
            launch_cwd: "/srv/project",
            first_seen_at: Math.floor(Date.now() / 1000) - 600,
            last_active_at: Math.floor(Date.now() / 1000) - 5,
            reported_at: Math.floor(Date.now() / 1000) - 5,
          },
        },
      });
      await page.setViewportSize({ width: 780, height: 860 });
      // Drag the split divider left so slot 1 shrinks below 210px and enters compact +N overflow mode.
      const divBox = await page.locator(".ws-divider").first().boundingBox();
      assert.ok(divBox, "split divider must be visible for narrow compact test");
      await page.mouse.move(divBox.x + divBox.width / 2, divBox.y + divBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(180, divBox.y + divBox.height / 2, { steps: 6 });
      await page.mouse.up();
      // Trigger an immediate inventory refresh via the Agents menu button so attention state reflects without waiting for the background poll interval.
      await page.locator("button.ws-workspace-agents").click();
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => {
        const bar = document.querySelector('.ws-cell[data-ws-session="ws04"] .ws-cell__tabs-bar');
        const dot = bar?.querySelector(".ws-cell__tabs-overflow-dot");
        const count = bar?.querySelector(".ws-cell__tabs-overflow");
        return Boolean(bar && !bar.hidden && bar.dataset.wsTabsCompact === "true"
          && count && count.textContent === "+2"
          && dot && !dot.hidden && dot.dataset.agentTone === "attention");
      }, null, { timeout: 6000 });
      // Verify accessible menuitemradio in slot popover AND Next waiting activates hidden stacked tab ws01!
      await page.locator('.ws-cell[data-ws-session="ws04"] .ws-cell__tabs-menu').click();
      const popover = page.locator('.ws-cell[data-ws-session="ws04"] .ws-cell__tabs-popover:not([hidden])');
      await popover.waitFor({ state: "visible" });
      assert.equal(await popover.locator('[role="menuitemradio"]').count(), 3, "slot popover lists all 3 tabs as menuitemradio");
      assert.equal(await popover.locator('[role="menuitemradio"][aria-checked="true"]').count(), 1, "exactly one tab is aria-checked=true");
      await page.keyboard.press("Escape");

      await page.locator("button.ws-workspace-next-attn").click();
      await page.waitForFunction(() =>
        document.querySelector('.ws-cell[data-ws-session="ws01"] .ws-cell__tab-item[data-ws-tab-active="true"]')?.textContent?.includes("ws01")
        && document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "live", null, { timeout: 6000 });

      await page.setViewportSize({ width: 1400, height: 860 });
      const resetDivBox = await page.locator(".ws-divider").first().boundingBox();
      if (resetDivBox) {
        await page.mouse.move(resetDivBox.x + resetDivBox.width / 2, resetDivBox.y + resetDivBox.height / 2);
        await page.mouse.down();
        await page.mouse.move(700, resetDivBox.y + resetDivBox.height / 2, { steps: 6 });
        await page.mouse.up();
      }
      await control({ agents: {} });

      // 25h. Removing the anchor tab (ws01) with × NEVER kills tmux ws01, promotes next tab (ws03) to anchor leaf, and autosaves!
      await page.locator('.ws-cell[data-ws-session="ws01"] .ws-cell__tab-item[data-ws-tab-active="true"] .ws-cell__tab-close').click();
      await page.waitForFunction(() =>
        document.querySelector('.ws-cell[data-ws-session="ws03"]') !== null
        && document.querySelectorAll('.ws-cell[data-ws-session="ws03"] .ws-cell__tab-item').length === 2);
      const afterPromoteSnap = await waitFixture("anchor removal promoted ws03 and auto-saved", (d) => {
        const w = d.workspaces.find((x) => x.name === "StackDesk");
        return w?.tree?.children?.map((c) => c.session?.name).join(",") === "ws03,ws02";
      });
      assert.ok(afterPromoteSnap.sessions.some((s) => s.name === "ws01"), "removing anchor tab with × must NEVER kill tmux session ws01");

      // 25i. Renaming a stacked tmux session (ws04 -> ws04-renamed) updates live & stored stack cleanly!
      await page.locator('.ws-cell[data-ws-session="ws03"] .ws-cell__tab', { hasText: "ws04" }).click();
      await page.waitForFunction(() =>
        document.querySelector('.ws-cell[data-ws-session="ws04"] .ws-cell__tab-item[data-ws-tab-active="true"]')?.textContent?.includes("ws04")
        && document.querySelector('.ws-cell[data-ws-session="ws04"]')?.dataset.wsState === "live");
      await page.locator('.ws-cell[data-ws-session="ws04"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws04"] .persea-unified-identity__bar-btn', { hasText: "Info" }).click();
      await page.locator('.ws-cell[data-ws-session="ws04"] button[aria-label="Rename current tmux session"]').click();
      await page.locator('.ws-cell[data-ws-session="ws04"] .persea-unified-identity__rename input[name="session_name"]').fill("ws04-renamed");
      await page.locator('.ws-cell[data-ws-session="ws04"] .persea-unified-identity__rename button[aria-label="Save tmux session name"]').click();
      await page.waitForFunction(() =>
        document.querySelector('.ws-cell[data-ws-session="ws04-renamed"] .ws-cell__tab-item[data-ws-tab-active="true"]')?.textContent?.includes("ws04-renamed"), null, { timeout: 6000 });
      const storedAfterRename = await page.evaluate(() => localStorage.getItem("persea-ws-stacks-v1") ?? "");
      assert.ok(storedAfterRename.includes("ws04-renamed") && !storedAfterRename.includes('"ws04"'),
        `localStorage stack must rewrite renamed stacked session (${storedAfterRename})`);

      // 25j. Phone workspace card lists stacked members as >= 44px links with zero terminal transports!
      const storedStacks = await page.evaluate(() => localStorage.getItem("persea-ws-stacks-v1"));
      const phoneCtx = await browser.newContext(contextOptions({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: ENGINE !== "firefox" }));
      const phonePage = await phoneCtx.newPage();
      const phoneErrors = [];
      phonePage.on("pageerror", (e) => phoneErrors.push(String(e)));
      phonePage.on("console", (m) => { if (m.type() === "error") phoneErrors.push(m.text()); });
      await phonePage.addInitScript((raw) => { if (raw) localStorage.setItem("persea-ws-stacks-v1", raw); }, storedStacks);
      await phonePage.goto(`${fixture.origin}/workspace?engine=unified-dev#name=StackDesk`);
      await phonePage.locator(".ws-phone__stack-member a").waitFor({ state: "visible", timeout: 6000 });
      const phoneCheck = await phonePage.evaluate(() => {
        const items = [...document.querySelectorAll(".ws-phone__stack-member")];
        const links = [...document.querySelectorAll(".ws-phone__stack-member a")];
        return {
          texts: items.map((li) => li.textContent?.trim() ?? ""),
          minHeight: Math.min(...links.map((a) => a.getBoundingClientRect().height)),
          xterms: document.querySelectorAll(".xterm").length,
        };
      });
      assert.ok(phoneCheck.texts.some((t) => t.includes("ws04-renamed")), `phone card must list stacked member (${JSON.stringify(phoneCheck)})`);
      assert.ok(phoneCheck.minHeight >= 44, `phone stacked member link must be >= 44px (${JSON.stringify(phoneCheck)})`);
      assert.equal(phoneCheck.xterms, 0, "phone workspace card must open zero terminal transports");
      assert.deepEqual(phoneErrors, [], `phone workspace stacked card errors: ${JSON.stringify(phoneErrors)}`);
      await phoneCtx.close();

      // 25k. Scratch workspace stacks persist in sessionStorage and migrate to localStorage on Save as workspace!
      await page.locator(".ws-workspace-switcher__trigger").click();
      await page.locator(".ws-workspace-switcher__new-scratch").click();
      await page.waitForFunction(() => location.hash.startsWith("#scratch=")
        && document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 1);
      await page.locator(".ws-cell .persea-unified-tag").first().click();
      await page.locator('.ws-cell .persea-unified-identity__details:not([hidden]) button[aria-label="Open ws05 as tab here"]').click();
      await page.waitForFunction(() => document.querySelectorAll(".ws-cell .ws-cell__tab-item").length === 2
        && document.querySelector('.ws-cell[data-ws-session="ws05"]')?.dataset.wsState === "live");
      const scratchRaw = await page.evaluate(() => sessionStorage.getItem("persea-ws-stacks-scratch-v1") ?? "");
      assert.ok(scratchRaw.includes("ws05"), `scratch stack must persist in sessionStorage (${scratchRaw})`);
      await page.locator(".ws-workspace-save-as").click();
      const saveAsName = page.locator('.ws-editor input[name="workspace_name"]');
      await saveAsName.waitFor({ state: "visible" });
      await saveAsName.fill("SavedFromScratch");
      await page.locator(".ws-editor__save").click();
      await waitFixture("Save as workspace created SavedFromScratch", (d) =>
        d.workspaces.some((w) => w.name === "SavedFromScratch"));
      await page.waitForFunction(() => document.querySelector(".ws-workspace-title")?.textContent === "SavedFromScratch");
      const migratedLocal = await page.evaluate(() => localStorage.getItem("persea-ws-stacks-v1") ?? "");
      assert.ok(migratedLocal.includes("ws05"), `Save as workspace must migrate scratch stack into localStorage (${migratedLocal})`);
      assert.equal(await page.locator(".ws-cell .ws-cell__tab-item").count(), 2,
        "Save as workspace must keep stacked tabs visible without dropping them");

      // 25l–25s. Opus review regression suite (H1, H2, H3, M1, M2, M3, M4, M5, M6, M7, M9, L1).
      await page.goto("about:blank");
      await control({
        reset: true,
        sessions: ["ws01", "ws02", "ws03", "ws04", "ws05", "ws06"],
        preferences: { theme: "tokyo-night", revision: 1, stored: true, available: true },
        workspace: {
          name: "OpusReg",
          tree: {
            kind: "split",
            direction: "row",
            weights: [50, 50],
            children: [{ ...leaf("ws01"), alias_hint: "PROD-DB" }, leaf("ws02")],
          },
        },
      });
      await control({
        workspace: {
          name: "OtherReg",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws01"), leaf("ws05")] },
        },
      });
      const regSnap0 = await snap();
      const otherRegId = regSnap0.workspaces.find((w) => w.name === "OtherReg").workspace_id;
      const sk = (name) => JSON.stringify(["local", "private", name]);
      const slotSel = (name) => `.ws-cell[data-ws-slot='${sk(name)}']`;
      const tabSel = (slotName, tabName) => `${slotSel(slotName)} .ws-cell__tab-item[data-ws-tab-key='${sk(tabName)}']`;

      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=OpusReg`);
      await page.evaluate(({ otherId, ws01Key }) => {
        localStorage.removeItem("persea-ws-stacks-v1");
        sessionStorage.removeItem("persea-ws-stacks-scratch-v1");
        // Seed OtherReg with ws01 sleeping so M1 checks single-workspace isolation.
        localStorage.setItem("persea-workspace-sleeping-panes-v1", JSON.stringify({
          [otherId]: [ws01Key],
        }));
      }, { otherId: otherRegId, ws01Key: sk("ws01") });
      await page.locator(".ws-landing__open").click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);

      // Open ws03 as tab 2 in ws01's slot ([ws01("PROD-DB"), ws03]), then activate anchor ws01.
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-identity__details:not([hidden]) button[aria-label="Open ws03 as tab here"]').click();
      await page.waitForFunction(() =>
        document.querySelectorAll('.ws-cell[data-ws-session="ws03"] .ws-cell__tab-item').length === 2
        && document.querySelector('.ws-cell[data-ws-session="ws03"]')?.dataset.wsState === "live");
      await page.locator('.ws-cell[data-ws-session="ws03"] .ws-cell__tab', { hasText: "PROD-DB" }).click();
      await page.waitForFunction(() =>
        document.querySelector('.ws-cell[data-ws-session="ws01"] .ws-cell__tab-item[data-ws-tab-active="true"]')?.textContent?.includes("PROD-DB")
        && document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "live");

      // 25l (H1 + M6 + H3): Split active ANCHOR tab (ws01 / PROD-DB) out right via slot tab menu!
      // Surviving pane (ws03) must stay live (NOT stuck on "Resolving"), split-out ws01 must stay
      // live and carry "PROD-DB", while promoted ws03 must NOT inherit "PROD-DB".
      await page.locator('.ws-cell[data-ws-session="ws01"] .ws-cell__tabs-menu').click();
      const splitAnchorRight = page.locator('.ws-cell[data-ws-session="ws01"] .ws-cell__tabs-popover:not([hidden]) button[data-ws-action="split-right"]');
      await splitAnchorRight.waitFor({ state: "visible" });
      await splitAnchorRight.click();
      await page.waitForFunction(() =>
        document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 3
        && document.querySelector('.ws-cell[data-ws-session="ws01"]') !== null
        && document.querySelector('.ws-cell[data-ws-session="ws03"]') !== null);
      const afterSplitAnchor = await page.evaluate(() => ({
        ws01Pill: document.querySelector('.ws-pane-pill[data-ws-session="ws01"]')?.textContent?.trim() ?? "",
        ws03Pill: document.querySelector('.ws-pane-pill[data-ws-session="ws03"]')?.textContent?.trim() ?? "",
        otherSleep: JSON.parse(localStorage.getItem("persea-workspace-sleeping-panes-v1") ?? "{}"),
      }));
      assert.ok(afterSplitAnchor.ws01Pill.includes("PROD-DB"), `split-out anchor ws01 must carry PROD-DB label (${JSON.stringify(afterSplitAnchor)})`);
      assert.equal(afterSplitAnchor.ws03Pill.includes("PROD-DB"), false, `promoted sibling ws03 must NOT inherit departing anchor aliasHint (${JSON.stringify(afterSplitAnchor)})`);
      assert.deepEqual(afterSplitAnchor.otherSleep[otherRegId], [sk("ws01")],
        `M1: anchor promotion in OpusReg must NOT rewrite OtherReg's sleep list (${JSON.stringify(afterSplitAnchor.otherSleep)})`);
      const findTreeLeaf = (node, name) => {
        if (!node) return undefined;
        if (node.kind === "leaf") return node.session?.name === name ? node : undefined;
        for (const child of node.children || []) {
          const hit = findTreeLeaf(child, name);
          if (hit) return hit;
        }
        return undefined;
      };
      const splitSavedSnap = await waitFixture("H3: split-out anchor saved with PROD-DB on ws01 and cleared on ws03", (d) => {
        const w = d.workspaces.find((x) => x.name === "OpusReg");
        return w && findTreeLeaf(w.tree, "ws01")?.alias_hint === "PROD-DB" && findTreeLeaf(w.tree, "ws03")?.alias_hint === undefined;
      });
      assert.ok(splitSavedSnap, "saved workspace tree must preserve PROD-DB on ws01 and clear it on promoted ws03");

      // Undo split-out restores [ws01("PROD-DB"), ws03] in slot 1 cleanly; verify M4 unrelated tab survives Undo!
      await page.locator('.ws-cell[data-ws-session="ws02"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws02"] .persea-unified-identity__details:not([hidden]) button[aria-label="Open ws05 as tab here"]').click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-session="ws05"] .ws-cell__tab-item').length === 2);
      await page.locator(".ws-workspace-undo-layout").click();
      await page.waitForFunction((ws01Slot) =>
        document.querySelectorAll('.ws-cell[data-ws-state="live"]').length === 2
        && document.querySelectorAll(`.ws-cell[data-ws-slot='${ws01Slot}'] .ws-cell__tab-item`).length === 2, sk("ws01"));
      assert.equal(await page.locator(`${slotSel("ws02")} .ws-cell__tab-item`).count(), 2,
        "M4: unrelated extra tab ws05 opened on surviving slot ws02 must survive Undo");

      // 25m (H3 + M1 + M5): While viewing ws03 in [ws01("PROD-DB"), ws03], removing inactive anchor ws01
      // clears alias_hint on promoted ws03, leaves OtherReg sleep untouched, AND Undo reuses ws03's exact
      // live WebSocket without control_displaced reconnect!
      await page.locator(`${slotSel("ws01")} .ws-cell__tab`, { hasText: "ws03" }).click();
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws03"]')?.dataset.wsState === "live");
      const ws03LiveIdBeforeRemove = liveIds(await snap()).get("ws03");
      assert.ok(ws03LiveIdBeforeRemove, "ws03 must have a live attachment before anchor removal");
      await page.locator(`${tabSel("ws01", "ws01")} .ws-cell__tab`).focus();
      await page.locator(`${tabSel("ws01", "ws01")} .ws-cell__tab-close`).click();
      await page.waitForFunction(({ ws01Slot, ws03Slot }) =>
        document.querySelector(`.ws-cell[data-ws-slot='${ws03Slot}']`)?.dataset.wsState === "live"
        && document.querySelector(`.ws-cell[data-ws-slot='${ws01Slot}']`) === null, { ws01Slot: sk("ws01"), ws03Slot: sk("ws03") });
      const afterRemoveAnchor = await page.evaluate((oid) => ({
        ws03Pill: document.querySelector('.ws-pane-pill[data-ws-session="ws03"]')?.textContent?.trim() ?? "",
        otherSleep: JSON.parse(localStorage.getItem("persea-workspace-sleeping-panes-v1") ?? "{}")[oid],
      }), otherRegId);
      assert.equal(afterRemoveAnchor.ws03Pill.includes("PROD-DB"), false, `H3: anchor removal must not leak PROD-DB onto promoted ws03 (${JSON.stringify(afterRemoveAnchor)})`);
      assert.deepEqual(afterRemoveAnchor.otherSleep, [sk("ws01")], `M1: anchor removal must not rewrite OtherReg sleep list`);
      await waitFixture("H3: anchor removal saved with cleared alias_hint on ws03", (d) => {
        const w = d.workspaces.find((x) => x.name === "OpusReg");
        return w && !findTreeLeaf(w.tree, "ws01") && findTreeLeaf(w.tree, "ws03")?.alias_hint === undefined;
      });
      await page.locator(".ws-workspace-undo-layout").click();
      await page.waitForFunction((ws01Slot) =>
        document.querySelector(`.ws-cell[data-ws-slot='${ws01Slot}'][data-ws-session="ws03"]`)?.dataset.wsState === "live"
        && document.querySelectorAll(`.ws-cell[data-ws-slot='${ws01Slot}'] .ws-cell__tab-item`).length === 2, sk("ws01"));
      assert.equal(liveIds(await snap()).get("ws03"), ws03LiveIdBeforeRemove,
        "M5: Undo after anchor removal must reuse ws03's exact live WebSocket without control_displaced reconnect");

      // 25n (M2): Sleep a stacked slot with both ws01 & ws03 visited -> BOTH sockets retire ->
      // Wake reattaches cleanly with zero "Take control" displaced conflict!
      await page.locator(`${slotSel("ws01")} .ws-cell__tab`, { hasText: "PROD-DB" }).click();
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "live");
      await page.locator(`${slotSel("ws01")} .ws-cell__tab`, { hasText: "ws03" }).click();
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws03"]')?.dataset.wsState === "live");
      await page.locator('.ws-cell[data-ws-session="ws03"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws03"] .persea-unified-identity__sleep-btn').click();
      await page.waitForFunction((ws01Slot) => document.querySelector(`.ws-cell[data-ws-slot='${ws01Slot}']`)?.dataset.wsState === "sleeping", sk("ws01"));
      await waitFixture("M2: sleeping stacked slot retires both ws01 and ws03 live attachments", (d) =>
        d.attachments.filter((a) => a.live && (a.session === "ws01" || a.session === "ws03")).length === 0, 5000);
      await page.locator(`${slotSel("ws01")} [data-ws-affordance="wake"]`).click();
      await page.waitForFunction((ws01Slot) =>
        document.querySelector(`.ws-cell[data-ws-slot='${ws01Slot}']`)?.dataset.wsState === "live", sk("ws01"), { timeout: 8000 });
      assert.equal(await page.locator(`${slotSel("ws01")}[data-ws-state="displaced"]`).count(), 0,
        "M2: waking a stacked slot must never trigger a displaced Take control conflict");

      // 25o (M3 + M4): Switch session on non-anchor tab ws03 -> ws04 + Save switch replaces ONLY
      // ws03 inside [ws01, ws04] (anchor ws01 intact, zero server PUTs); then anchor Save switch
      // on slot 2 (ws02 -> ws06) + Undo restores ws02 cleanly!
      const writesBeforeNonAnchorSaveSwitch = (await snap()).counters.workspaceWrites;
      await page.locator('.ws-cell[data-ws-session="ws03"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws03"] .persea-unified-identity__details:not([hidden]) .persea-session-switcher__row[aria-label="Switch to ws04"]').click();
      await page.waitForFunction((ws01Slot) => document.querySelector(`.ws-cell[data-ws-slot='${ws01Slot}']`)?.dataset.wsSwitched === "true", sk("ws01"));
      await page.locator(".ws-workspace-save-switch").click();
      await page.waitForFunction(({ ws01Slot, expectedKeys }) =>
        document.querySelector(`.ws-cell[data-ws-slot='${ws01Slot}']`)?.dataset.wsSwitched !== "true"
        && document.querySelector(`.ws-cell[data-ws-slot='${ws01Slot}'][data-ws-session="ws04"]`) !== null
        && [...document.querySelectorAll(`.ws-cell[data-ws-slot='${ws01Slot}'] .ws-cell__tab-item`)].map((el) => el.dataset.wsTabKey).join("|") === expectedKeys,
        { ws01Slot: sk("ws01"), expectedKeys: `${sk("ws01")}|${sk("ws04")}` });
      await page.waitForTimeout(250);
      assert.equal((await snap()).counters.workspaceWrites, writesBeforeNonAnchorSaveSwitch,
        "M3: Save switch on non-anchor stacked tab must update local stack without touching server workspace");

      // Anchor Save switch on slot 2 (ws02 -> ws06) -> Undo restores ws02 cleanly (M4).
      await page.locator(`${slotSel("ws02")} .ws-cell__tab`, { hasText: "ws02" }).click();
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws02"]')?.dataset.wsState === "live");
      await page.locator('.ws-cell[data-ws-session="ws02"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws02"] .persea-unified-identity__details:not([hidden]) .persea-session-switcher__row[aria-label="Switch to ws06"]').click();
      await page.waitForFunction((ws02Slot) => document.querySelector(`.ws-cell[data-ws-slot='${ws02Slot}']`)?.dataset.wsSwitched === "true", sk("ws02"));
      await page.locator(".ws-workspace-save-switch").click();
      await page.waitForFunction((ws06Slot) =>
        document.querySelector(`.ws-cell[data-ws-slot='${ws06Slot}']`)?.dataset.wsState === "live", sk("ws06"));
      await page.locator(".ws-workspace-undo-layout").click();
      await page.waitForFunction((ws02Slot) =>
        document.querySelector(`.ws-cell[data-ws-slot='${ws02Slot}'][data-ws-session="ws02"]`)?.dataset.wsState === "live", sk("ws02"));

      // 25q (M9): Delete on focused inactive tab keeps focus on neighbouring tab, never document.body!
      // Add ws03 as a 3rd tab so slot 1 has [ws01, ws04, ws03] (ws03 active), focus inactive ws04, press Delete.
      await page.locator('.ws-cell[data-ws-session="ws04"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws04"] .persea-unified-identity__details:not([hidden]) button[aria-label="Open ws03 as tab here"]').click();
      await page.waitForFunction((ws01Slot) => document.querySelectorAll(`.ws-cell[data-ws-slot='${ws01Slot}'] .ws-cell__tab-item`).length === 3, sk("ws01"));
      const ws04TabBtn = page.locator(`${tabSel("ws01", "ws04")} .ws-cell__tab`);
      await ws04TabBtn.focus();
      await page.keyboard.press("Delete");
      await page.waitForFunction((ws01Slot) => document.querySelectorAll(`.ws-cell[data-ws-slot='${ws01Slot}'] .ws-cell__tab-item`).length === 2, sk("ws01"));
      const focusAfterDeleteTab = await page.evaluate(() => ({
        tag: document.activeElement?.tagName ?? "",
        cls: document.activeElement?.className ?? "",
        isBody: document.activeElement === document.body,
      }));
      assert.equal(focusAfterDeleteTab.isBody, false, `M9: Delete on focused inactive tab must not drop focus to body (${JSON.stringify(focusAfterDeleteTab)})`);
      assert.ok(focusAfterDeleteTab.cls.includes("ws-cell__tab"), `M9: focus must transfer to neighbouring tab (${JSON.stringify(focusAfterDeleteTab)})`);

      // Delete the remaining extra tab (ws03) so tab bar hides (< 2 tabs) -> focus must move into pane, never body!
      const ws03TabBtn = page.locator(`${tabSel("ws01", "ws03")} .ws-cell__tab`);
      await ws03TabBtn.focus();
      await page.keyboard.press("Delete");
      await page.waitForFunction((ws01Slot) => document.querySelector(`.ws-cell[data-ws-slot='${ws01Slot}'] .ws-cell__tabs-bar`)?.hidden === true, sk("ws01"));
      const focusAfterStripHidden = await page.evaluate((ws01Slot) => ({
        tag: document.activeElement?.tagName ?? "",
        cls: document.activeElement?.className ?? "",
        inCell: Boolean(document.activeElement?.closest(`.ws-cell[data-ws-slot='${ws01Slot}']`)),
        isBody: document.activeElement === document.body,
      }), sk("ws01"));
      assert.equal(focusAfterStripHidden.isBody, false, `M9: hiding tab strip on Delete must not drop focus to body (${JSON.stringify(focusAfterStripHidden)})`);
      assert.equal(focusAfterStripHidden.inCell, true, `M9: focus must land inside the surviving pane (${JSON.stringify(focusAfterStripHidden)})`);

      // 25p (M7): Lower-row pane in a 2×2 grid at 1280×720 opens slot tab menu cleanly without
      // clipping the last item (`Remove … from pane`) and with zero inline [style] attributes!
      await page.goto("about:blank");
      await page.setViewportSize({ width: 1280, height: 720 });
      await control({
        reset: true,
        sessions: ["ws01", "ws02", "ws03", "ws04", "ws05", "ws06", "ws07"],
        preferences: { theme: "tokyo-night", revision: 1, stored: true, available: true },
        workspace: {
          name: "Grid2x2",
          tree: {
            kind: "split",
            direction: "column",
            weights: [50, 50],
            children: [
              { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws01"), leaf("ws02")] },
              { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws03"), leaf("ws04")] },
            ],
          },
        },
      });
      await control({
        workspace: {
          name: "LeaveScratch",
          tree: leaf("ws01"),
        },
      });
      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=Grid2x2`);
      await page.evaluate(() => localStorage.removeItem("persea-ws-stacks-v1"));
      await page.locator(".ws-landing__open").click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 4);
      await page.locator('.ws-cell[data-ws-session="ws03"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws03"] .persea-unified-identity__details:not([hidden]) button[aria-label="Open ws05 as tab here"]').click();
      await page.waitForFunction((ws03Slot) => document.querySelectorAll(`.ws-cell[data-ws-slot='${ws03Slot}'] .ws-cell__tab-item`).length === 2, sk("ws03"));
      await page.locator(`${slotSel("ws03")} .ws-cell__tabs-menu`).click();
      const lowerPopover = page.locator(`${slotSel("ws03")} .ws-cell__tabs-popover:not([hidden])`);
      await lowerPopover.waitFor({ state: "visible" });
      const removeAction = lowerPopover.locator('button[data-ws-action="remove-tab"]');
      await removeAction.scrollIntoViewIfNeeded();
      const lowerCheck = await page.evaluate((ws03Slot) => {
        const pop = document.querySelector(`.ws-cell[data-ws-slot='${ws03Slot}'] .ws-cell__tabs-popover`);
        const btn = pop?.querySelector('button[data-ws-action="remove-tab"]');
        const pr = pop?.getBoundingClientRect();
        const br = btn?.getBoundingClientRect();
        return {
          inCellDirectly: pop?.parentElement?.classList.contains("ws-cell") === true,
          popHeight: pr?.height ?? 0,
          popBottom: pr?.bottom ?? 0,
          btnBottom: br?.bottom ?? 0,
          viewportHeight: window.innerHeight,
          inlineStyles: [...document.querySelectorAll(".ws-root [style]")].filter((el) => !el.closest(".persea-unified-terminal")).length,
        };
      }, sk("ws03"));
      assert.equal(lowerCheck.inCellDirectly, true, `M7: tabs popover must mount directly inside .ws-cell (${JSON.stringify(lowerCheck)})`);
      assert.ok(lowerCheck.popHeight > 80 && lowerCheck.btnBottom <= lowerCheck.viewportHeight + 1,
        `M7: lower 2x2 pane tab menu Remove item must be reachable within viewport (${JSON.stringify(lowerCheck)})`);
      assert.equal(lowerCheck.inlineStyles, 0, "M7: popover must use pure CSS with zero inline [style] attributes");
      await page.keyboard.press("Escape");

      // 25r (H2): Rapid tab switching between two unvisited adoptable tabs under delayed PREPARE
      // must cancel superseded mount tokens so final terminal & typing hit ONLY the active tab!
      await page.locator(`${slotSel("ws03")} .persea-unified-tag`).click();
      await page.locator(`${slotSel("ws03")} .persea-unified-identity__details:not([hidden]) button[aria-label="Open ws06 as tab here"]`).click();
      await page.waitForFunction((ws03Slot) => document.querySelectorAll(`.ws-cell[data-ws-slot='${ws03Slot}'] .ws-cell__tab-item`).length === 3, sk("ws03"));
      // Reload so ws03 and ws05 are BOTH unvisited/cold while ws06 is active.
      await page.reload({ waitUntil: "load" });
      await page.waitForFunction((ws03Slot) =>
        document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 4
        && document.querySelector(`.ws-cell[data-ws-slot='${ws03Slot}']`)?.dataset.wsSession === "ws06", sk("ws03"));
      await control({ session: "ws03", holdPrepareMs: 450 });
      await control({ session: "ws05", holdPrepareMs: 120 });
      const ws03InputsBeforeRace = (await snap()).attachments.filter((a) => a.session === "ws03").flatMap((a) => a.inputs).join("");
      // Click ws03 (slow 450ms PREPARE) then immediately flip to ws05 (faster 120ms PREPARE).
      await page.locator(`${slotSel("ws03")} .ws-cell__tab`, { hasText: "ws03" }).click();
      await page.waitForTimeout(60);
      await page.locator(`${slotSel("ws03")} .ws-cell__tab`, { hasText: "ws05" }).click();
      await page.waitForFunction((ws03Slot) =>
        document.querySelector(`.ws-cell[data-ws-slot='${ws03Slot}']`)?.dataset.wsSession === "ws05"
        && document.querySelector(`.ws-cell[data-ws-slot='${ws03Slot}']`)?.dataset.wsState === "live", sk("ws03"), { timeout: 6000 });
      // Wait past ws03's delayed 450ms PREPARE so a stale attach would have raced in if unguarded!
      await page.waitForTimeout(600);
      assert.equal(await page.locator(slotSel("ws03")).getAttribute("data-ws-session"), "ws05",
        "H2: superseded ws03 mount must not overwrite active tab ws05");
      await page.locator(`${slotSel("ws03")} .xterm-helper-textarea`).focus();
      await page.keyboard.type("only-ws05");
      await page.waitForTimeout(150);
      const afterRaceSnap = await snap();
      const ws03InputsAfterRace = afterRaceSnap.attachments.filter((a) => a.session === "ws03").flatMap((a) => a.inputs).join("");
      const ws05InputsAfterRace = afterRaceSnap.attachments.filter((a) => a.session === "ws05").flatMap((a) => a.inputs).join("");
      assert.equal(ws03InputsAfterRace, ws03InputsBeforeRace, `H2: superseded tab ws03 must receive ZERO keystrokes (${JSON.stringify(ws03InputsAfterRace)})`);
      assert.ok(ws05InputsAfterRace.includes("only-ws05"), `H2: active tab ws05 must receive typed keystrokes (${JSON.stringify(ws05InputsAfterRace)})`);
      await control({ session: "ws03", holdPrepareMs: 0 });
      await control({ session: "ws05", holdPrepareMs: 0 });

      // 25s (L1): Leaving a scratch workspace evicts its parked scratch tabs cleanly!
      await page.locator(".ws-workspace-switcher__trigger").click();
      await page.locator(".ws-workspace-switcher__new-scratch").click();
      await page.waitForFunction(() => location.hash.startsWith("#scratch=")
        && document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 1);
      // Open ws07 (never opened in Grid2x2) as a tab in scratch, then flip back to anchor so ws07 is warm-parked under scratch:<id>.
      const scratchAnchorName = await page.locator(".ws-cell").first().getAttribute("data-ws-session");
      await page.locator(".ws-cell .persea-unified-tag").first().click();
      await page.locator('.ws-cell .persea-unified-identity__details:not([hidden]) button[aria-label="Open ws07 as tab here"]').click();
      await page.waitForFunction(() =>
        document.querySelectorAll(".ws-cell .ws-cell__tab-item").length === 2
        && document.querySelector('.ws-cell[data-ws-session="ws07"]')?.dataset.wsState === "live");
      await page.locator(".ws-cell .ws-cell__tab", { hasText: scratchAnchorName }).click();
      await page.waitForFunction((anchor) =>
        document.querySelector(`.ws-cell[data-ws-session="${anchor}"]`)?.dataset.wsState === "live", scratchAnchorName);
      assert.equal((await snap()).attachments.filter((a) => a.live && a.session === "ws07").length, 1,
        "ws07 must be warm-parked while still inside scratch workspace");
      // Switch away to saved workspace LeaveScratch -> must evict parked scratch tab ws07!
      await page.locator(".ws-workspace-switcher__trigger").click();
      await page.locator('.ws-workspace-switcher__item[data-ws-workspace="LeaveScratch"]').waitFor({ state: "visible", timeout: 6000 });
      await page.locator('.ws-workspace-switcher__item[data-ws-workspace="LeaveScratch"]').click();
      await page.waitForFunction(() =>
        document.querySelector(".ws-workspace-title")?.textContent === "LeaveScratch"
        && document.querySelector('.ws-cell[data-ws-session="ws01"]')?.dataset.wsState === "live");
      await waitFixture("L1: leaving scratch workspace evicts scratch-only parked tabs", (d) =>
        d.attachments.filter((a) => a.live && a.session === "ws07").length === 0, 5000);

      // 25t. Astra review regression suite (H1, H3, H4, H7, M1, M2, M3, M4, M7, M8, L1, L2).
      await page.goto("about:blank");
      await control({
        reset: true,
        sessions: ["ws01", "ws02", "ws03", "ws04", "ws05", "ws06", "ws07"],
        preferences: { theme: "tokyo-night", revision: 1, stored: true, available: true },
        workspace: {
          name: "AstraReg",
          tree: { kind: "split", direction: "row", weights: [50, 50], children: [leaf("ws01"), leaf("ws02")] },
        },
      });
      await control({
        session: "ws01",
        previewRows: ["WS01_SLEEP_ROW"],
        previewAnsiRows: ["WS01_SLEEP_ROW"],
      });
      await control({
        session: "ws03",
        previewRows: ["WS03_SLEEP_ROW"],
        previewAnsiRows: ["WS03_SLEEP_ROW"],
      });
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=AstraReg`);
      await page.evaluate(() => {
        localStorage.removeItem("persea-ws-stacks-v1");
        localStorage.removeItem("persea-workspace-sleeping-panes-v1");
        sessionStorage.removeItem("persea-ws-stacks-scratch-v1");
      });
      await page.locator(".ws-landing__open").click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);

      // Build [ws01, ws03, ws05] in slot 1 (ws05 active).
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws01"] .persea-unified-identity__details:not([hidden]) button[aria-label="Open ws03 as tab here"]').click();
      await page.waitForFunction((ws01Slot) => document.querySelectorAll(`.ws-cell[data-ws-slot='${ws01Slot}'] .ws-cell__tab-item`).length === 2, sk("ws01"));
      await page.locator('.ws-cell[data-ws-session="ws03"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws03"] .persea-unified-identity__details:not([hidden]) button[aria-label="Open ws05 as tab here"]').click();
      await page.waitForFunction((ws01Slot) =>
        document.querySelectorAll(`.ws-cell[data-ws-slot='${ws01Slot}'] .ws-cell__tab-item`).length === 3
        && document.querySelector(`.ws-cell[data-ws-slot='${ws01Slot}'][data-ws-session="ws05"]`)?.dataset.wsState === "live", sk("ws01"));

      // H7: Deleting the ACTIVE tab (ws05) via Delete key from a 3-tab stack keeps focus inside
      // the still-visible tablist so a following ArrowLeft moves tab focus and sends ZERO input to tmux!
      const inputsBeforeDel = (await snap()).attachments.flatMap((a) => a.inputs).join("");
      await page.locator(`${tabSel("ws01", "ws05")} .ws-cell__tab`).focus();
      await page.keyboard.press("Delete");
      await page.waitForFunction((ws01Slot) =>
        document.querySelectorAll(`.ws-cell[data-ws-slot='${ws01Slot}'] .ws-cell__tab-item`).length === 2
        && document.querySelector(`.ws-cell[data-ws-slot='${ws01Slot}'][data-ws-session="ws03"]`)?.dataset.wsState === "live", sk("ws01"));
      await page.keyboard.press("ArrowLeft");
      await page.waitForTimeout(120);
      const inputsAfterArrow = (await snap()).attachments.flatMap((a) => a.inputs).join("");
      const focusAfterArrow = await page.evaluate((ws01Slot) => ({
        inTabsBar: Boolean(document.activeElement?.closest(`.ws-cell[data-ws-slot='${ws01Slot}'] .ws-cell__tabs-bar`)),
        cls: document.activeElement?.className ?? "",
      }), sk("ws01"));
      assert.equal(inputsAfterArrow, inputsBeforeDel, `H7: ArrowLeft after Delete on active tab must send ZERO input to tmux (${JSON.stringify(inputsAfterArrow.slice(inputsBeforeDel.length))})`);
      assert.equal(focusAfterArrow.inTabsBar, true, `H7: focus must stay in visible tablist after Delete on active tab (${JSON.stringify(focusAfterArrow)})`);

      // H3 + H4 + M3 (Edit): Switch non-anchor ws03 -> ws04 without saving, open Edit ->
      // (a) ws04 checkbox is disabled (H4: cannot attach duplicate controller to switched session),
      // (b) Use current replaces ONLY ws03 -> ws04 keeping [ws01, ws04] intact (H3),
      // (c) Removing ws01 slot & clicking Revert restores [ws01, ws04] (M3)!
      await page.locator('.ws-cell[data-ws-session="ws03"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws03"] .persea-unified-identity__details:not([hidden]) .persea-session-switcher__row[aria-label="Switch to ws04"]').click();
      await page.waitForFunction((ws01Slot) => document.querySelector(`.ws-cell[data-ws-slot='${ws01Slot}']`)?.dataset.wsSwitched === "true", sk("ws01"));
      await page.locator(".ws-workspace-edit").click();
      await page.locator(".ws-editor:not([hidden])").waitFor({ state: "visible" });
      assert.equal(await page.locator('.ws-editor__session-chip[data-ws-session="ws04"] input[type="checkbox"]').isDisabled(), true,
        "H4: switched live session ws04 checkbox must be disabled in Edit");
      await page.locator(".ws-editor__use-current").click();
      await page.waitForFunction(({ ws01Slot, expected }) =>
        document.querySelector(`.ws-cell[data-ws-slot='${ws01Slot}']`)?.dataset.wsSwitched !== "true"
        && [...document.querySelectorAll(`.ws-cell[data-ws-slot='${ws01Slot}'] .ws-cell__tab-item`)].map((el) => el.dataset.wsTabKey).join("|") === expected,
        { ws01Slot: sk("ws01"), expected: `${sk("ws01")}|${sk("ws04")}` });
      await page.locator(".ws-workspace-edit").click();
      await page.waitForFunction(() => !document.querySelector(".ws-editor:not([hidden])"));

      // Re-open Edit (capturing [ws01, ws04] as entryStacks), remove ws01 slot, click Revert -> [ws01, ws04] restored!
      await page.locator(".ws-workspace-edit").click();
      await page.locator(".ws-editor:not([hidden])").waitFor({ state: "visible" });
      await page.locator('.ws-editor__session-chip[data-ws-session="ws01"] input[type="checkbox"]').uncheck();
      await page.waitForFunction(() => document.querySelectorAll(".ws-cell").length === 1);
      await page.locator(".ws-editor__revert").click();
      await page.waitForFunction((ws01Slot) =>
        document.querySelectorAll(".ws-cell").length === 2
        && document.querySelectorAll(`.ws-cell[data-ws-slot='${ws01Slot}'] .ws-cell__tab-item`).length === 2, sk("ws01"));
      await page.locator(".ws-workspace-edit").click();
      await page.waitForFunction(() => !document.querySelector(".ws-editor:not([hidden])"));

      // L2: Dashboard overlay offers "Focus pane" for hidden stacked tab ws01 and activates it!
      await page.locator(".ws-workspace-dashboard").click();
      await page.waitForFunction(() => document.querySelector(".ws-dashboard-overlay")?.dataset.open === "true");
      await page.locator(".ws-dashboard-overlay .dashboard-navigation").getByRole("button", { name: "Sessions", exact: true }).click();
      const ws01HiddenFocusBtn = page.locator('.ws-dashboard-overlay .session-card[data-in-active-workspace="true"]')
        .filter({ has: page.locator(".session-name", { hasText: /^ws01$/ }) })
        .locator('button[data-overlay-action="focus"]')
        .first();
      await ws01HiddenFocusBtn.waitFor({ state: "visible", timeout: 5000 });
      await ws01HiddenFocusBtn.click();
      await page.waitForFunction((ws01Slot) =>
        document.querySelector(".ws-dashboard-overlay")?.dataset.open === "false"
        && document.querySelector(`.ws-cell[data-ws-slot='${ws01Slot}']`)?.dataset.wsSession === "ws01"
        && document.querySelector(`.ws-cell[data-ws-slot='${ws01Slot}']`)?.dataset.wsState === "live", sk("ws01"));

      // M4: Split a new pane (ws06), replace non-anchor ws04 -> ws05 via Save switch,
      // then Undo the split -> ws04 must NOT be resurrected (slot 1 stays [ws01, ws05])!
      await page.locator('.ws-cell[data-ws-session="ws02"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws02"] .persea-unified-identity__details:not([hidden]) button[aria-label="Split right with ws06"]').click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"]').length === 3);
      await page.locator(`${slotSel("ws01")} .ws-cell__tab`, { hasText: "ws04" }).click();
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws04"]')?.dataset.wsState === "live");
      await page.locator('.ws-cell[data-ws-session="ws04"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws04"] .persea-unified-identity__details:not([hidden]) .persea-session-switcher__row[aria-label="Switch to ws05"]').click();
      await page.waitForFunction((ws01Slot) => document.querySelector(`.ws-cell[data-ws-slot='${ws01Slot}']`)?.dataset.wsSwitched === "true", sk("ws01"));
      await page.locator(".ws-workspace-save-switch").click();
      await page.waitForFunction((ws01Slot) => document.querySelector(`.ws-cell[data-ws-slot='${ws01Slot}']`)?.dataset.wsSwitched !== "true", sk("ws01"));
      await page.locator(".ws-workspace-undo-layout").click();
      await page.waitForFunction(({ ws01Slot, expected }) =>
        document.querySelectorAll(".ws-cell").length === 2
        && [...document.querySelectorAll(`.ws-cell[data-ws-slot='${ws01Slot}'] .ws-cell__tab-item`)].map((el) => el.dataset.wsTabKey).join("|") === expected,
        { ws01Slot: sk("ws01"), expected: `${sk("ws01")}|${sk("ws05")}` });

      // H1 + M2: Sleep [ws01, ws05] (activating ws05 first), remove anchor ws01 while sleeping,
      // mark ws05 with foreignHolder, click Undo -> H1 verifies restored slot ws01 STAYS sleeping
      // with ZERO foreign takeover/displacement!
      await page.locator(`${slotSel("ws01")} .ws-cell__tab`, { hasText: "ws05" }).click();
      await page.waitForFunction(() => document.querySelector('.ws-cell[data-ws-session="ws05"]')?.dataset.wsState === "live");
      await page.locator('.ws-cell[data-ws-session="ws05"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws05"] .persea-unified-identity__sleep-btn').click();
      await page.waitForFunction((ws01Slot) => document.querySelector(`.ws-cell[data-ws-slot='${ws01Slot}']`)?.dataset.wsState === "sleeping", sk("ws01"));
      await waitFixture("H1 setup: ws01 and ws05 detached while sleeping", (d) =>
        d.attachments.filter((a) => a.live && (a.session === "ws01" || a.session === "ws05")).length === 0, 5000);
      // Remove anchor ws01 while sleeping -> promotes ws05 while keeping slot sleeping!
      await page.locator(`${tabSel("ws01", "ws01")} .ws-cell__tab`).focus();
      await page.locator(`${tabSel("ws01", "ws01")} .ws-cell__tab-close`).click();
      await page.waitForFunction((ws05Slot) =>
        document.querySelector(`.ws-cell[data-ws-slot='${ws05Slot}']`)?.dataset.wsState === "sleeping", sk("ws05"));
      await control({ session: "ws05", foreignHolder: true });
      const displacedBeforeUndo = (await snap()).sessions.find((s) => s.name === "ws05").displacedForeign;
      await page.locator(".ws-workspace-undo-layout").click();
      await page.waitForFunction((ws01Slot) =>
        document.querySelector(`.ws-cell[data-ws-slot='${ws01Slot}']`)?.dataset.wsState === "sleeping"
        && document.querySelectorAll(`.ws-cell[data-ws-slot='${ws01Slot}'] .ws-cell__tab-item`).length === 2, sk("ws01"));
      await page.waitForTimeout(250);
      const afterSleepingUndo = await snap();
      assert.equal(afterSleepingUndo.sessions.find((s) => s.name === "ws05").displacedForeign, displacedBeforeUndo,
        "H1: Undo after removing anchor of a sleeping stack must NOT take over or displace a foreign holder");
      assert.equal(afterSleepingUndo.attachments.filter((a) => a.live && (a.session === "ws01" || a.session === "ws05")).length, 0,
        "H1: restored sleeping stacked slot must keep zero live attachments");
      await control({ session: "ws05", foreignHolder: false });

      // M1: Moving a live tab (ws07) into sleeping slot ws01 MUST retire ws07's live socket
      // immediately so clicking Wake on slot 1 attaches cleanly with zero lease_held conflict!
      await page.locator('.ws-cell[data-ws-session="ws02"] .persea-unified-tag').click();
      await page.locator('.ws-cell[data-ws-session="ws02"] .persea-unified-identity__details:not([hidden]) button[aria-label="Open ws07 as tab here"]').click();
      await page.waitForFunction((ws02Slot) =>
        document.querySelectorAll(`.ws-cell[data-ws-slot='${ws02Slot}'] .ws-cell__tab-item`).length === 2
        && document.querySelector(`.ws-cell[data-ws-slot='${ws02Slot}'][data-ws-session="ws07"]`)?.dataset.wsState === "live", sk("ws02"));
      await page.locator(`${slotSel("ws02")} .ws-cell__tabs-menu`).click();
      const moveWs07ToWs01 = page.locator(`${slotSel("ws02")} .ws-cell__tabs-popover:not([hidden]) button[data-ws-action='move-to:${sk("ws01")}']`);
      await moveWs07ToWs01.waitFor({ state: "visible" });
      await moveWs07ToWs01.click();
      await page.waitForFunction((ws01Slot) =>
        document.querySelectorAll(`.ws-cell[data-ws-slot='${ws01Slot}'] .ws-cell__tab-item`).length === 3
        && document.querySelector(`.ws-cell[data-ws-slot='${ws01Slot}']`)?.dataset.wsState === "sleeping", sk("ws01"));
      await waitFixture("M1: moving live tab ws07 into sleeping slot retires ws07 socket immediately", (d) =>
        d.attachments.filter((a) => a.live && a.session === "ws07").length === 0, 5000);
      await page.locator(`${slotSel("ws01")} [data-ws-affordance="wake"]`).click();
      await page.waitForFunction((ws01Slot) =>
        document.querySelector(`.ws-cell[data-ws-slot='${ws01Slot}'][data-ws-session="ws07"]`)?.dataset.wsState === "live", sk("ws01"), { timeout: 8000 });
      assert.equal(await page.locator(`${slotSel("ws01")}[data-ws-state="displaced"]`).count(), 0,
        "M1: waking moved tab in sleeping slot must never trigger displaced lease_held conflict");

      // L1 + M7: New scratch from a stacked pane clears stale tab chrome immediately,
      // and opening + dismissing the workspace switcher does NOT evict a Warm scratch tab!
      await page.locator(".ws-workspace-switcher__trigger").click();
      await page.locator(".ws-workspace-switcher__new-scratch").click();
      await page.waitForFunction(() => location.hash.startsWith("#scratch=") && document.querySelectorAll(".ws-cell").length === 1);
      assert.equal(await page.locator(".ws-cell__tabs-bar:not([hidden])").count(), 0,
        "L1: starting scratch from a stacked pane must immediately hide stale tab chrome");
      const scAnchor = await page.locator(".ws-cell").first().getAttribute("data-ws-session");
      const scExtra = scAnchor === "ws07" ? "ws06" : "ws07";
      await page.locator(".ws-cell .persea-unified-tag").first().click();
      await page.locator(`.ws-cell .persea-unified-identity__details:not([hidden]) button[aria-label="Open ${scExtra} as tab here"]`).click();
      await page.waitForFunction((extra) =>
        document.querySelectorAll(".ws-cell .ws-cell__tab-item").length === 2
        && document.querySelector(`.ws-cell[data-ws-session="${extra}"]`)?.dataset.wsState === "live", scExtra);
      const scExtraLiveId = liveIds(await snap()).get(scExtra);
      await page.locator(".ws-cell .ws-cell__tab", { hasText: scAnchor }).click();
      await page.waitForFunction((anchor) => document.querySelector(`.ws-cell[data-ws-session="${anchor}"]`)?.dataset.wsState === "live", scAnchor);
      // Open & dismiss workspace switcher (triggers refreshWorkspaceList -> evictDeletedWorkspaces).
      await page.locator(".ws-workspace-switcher__trigger").click();
      await page.locator(".ws-workspace-switcher__menu:not([hidden])").waitFor({ state: "visible" });
      await page.waitForTimeout(250);
      await page.keyboard.press("Escape");
      // Flip back to scExtra -> must reuse exact Warm WebSocket (NOT evicted by switcher refresh)!
      await page.locator(".ws-cell .ws-cell__tab", { hasText: scExtra }).click();
      await page.waitForFunction((extra) => document.querySelector(`.ws-cell[data-ws-session="${extra}"]`)?.dataset.wsState === "live", scExtra);
      assert.equal(liveIds(await snap()).get(scExtra), scExtraLiveId,
        "M7: opening and dismissing workspace switcher must NOT evict Warm scratch tabs");

      assert.deepEqual(errors, [], `Stage 2B workspace slot tabs errors (${ENGINE}): ${JSON.stringify(errors)}`);
      await ctx.close();
    }

    console.log(`workspace UX & dashboard polish browser tests (${ENGINE}): PASS`);
  } finally {
    await browser.close();
    await fixture.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
