"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { startClipboardFixture, installClipboardMock } = require("./clipboard_fixture.cjs");
const playwright = require("playwright");

const engine = process.env.PERSEA_SELECTION_ENGINE || "chromium";
const shapes = [
  { name: "desktop", width: 1180, height: 820, touch: false },
  { name: "small-phone", width: 360, height: 780, touch: true },
  { name: "phone", width: 390, height: 844, touch: true },
  { name: "large-phone", width: 430, height: 932, touch: true },
  { name: "landscape", width: 844, height: 390, touch: true },
].filter(shape => !process.env.PERSEA_SELECTION_SHAPE || shape.name === process.env.PERSEA_SELECTION_SHAPE);

async function main() {
  const browser = await playwright[engine].launch({ headless: true,
    ...(engine === "chromium" ? { executablePath: require("./browser_path.cjs")(), args: ["--no-sandbox"] } : {}),
  });
  const fixture = await startClipboardFixture(path.resolve(__dirname, ".."), { tls: true });
  const api = await playwright.request.newContext({ baseURL: fixture.origin, ignoreHTTPSErrors: true });
  const control = async data => (await api.post("/__fixture/control", { data })).json();
  const snapshot = async () => (await api.get("/__fixture/control")).json();
  try {
    for (const shape of shapes) {
      await control({ reset: true });
      const inventory = await (await api.get("/api/inventory")).json();
      const session = inventory.realms[0].servers[0].sessions[0];
      const context = await browser.newContext({ viewport: { width: shape.width, height: shape.height },
        isMobile: shape.touch, hasTouch: shape.touch, ignoreHTTPSErrors: true });
      if (!shape.touch) await context.addInitScript(installClipboardMock);
      const page = await context.newPage();
      const consoleMessages = [];
      page.on("console", message => consoleMessages.push(`${message.type()}: ${message.text()}`));
      page.on("pageerror", error => consoleMessages.push(String(error)));
      try {
        const hash = new URLSearchParams({ handle: session.handles.control, mode: "control", history: "1000",
          name: session.name, draft_scope: fixture.draftScope, engine: "unified-dev" });
        await page.goto(`${fixture.origin}/terminal?engine=unified-dev#${hash}`);
        await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent?.includes("fixture-live"));
        // Mouse reporting makes any click leaking into xterm visible on the wire.
        await control({ writeLive: "\u001b[?1000h\u001b[?1006h\r\nSelect these words\r\n\r\n\r\n$ " });
        await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent?.includes("Select these words"));
        const select = page.locator(".persea-unified-select-context");
        const overlay = page.locator(".persea-unified-select");
        const enter = async () => { await select.click(); await overlay.waitFor({ state: "visible" }); };
        const tap = async point => shape.touch ? page.touchscreen.tap(point.x, point.y) : page.mouse.click(point.x, point.y);
        const focused = () => page.evaluate(() => document.activeElement?.classList.contains("xterm-helper-textarea") === true);
        const wire = async () => (await snapshot()).attachments.map(a => ({ inputs: a.inputs, resizes: a.resizes }));
        const before = await wire();
        await page.evaluate(() => document.activeElement?.blur());
        await enter();
        await page.evaluate(() => {
          window.__selectionInputEvents = [];
          for (const type of ["pointerdown", "pointerup", "touchend", "click", "focusin", "focusout"]) {
            document.addEventListener(type, event => {
              window.__selectionInputEvents.push({ type, target: event.target?.className,
                active: document.activeElement?.className, prevented: event.defaultPrevented });
              if (window.__selectionInputEvents.length > 30) window.__selectionInputEvents.shift();
            });
          }
        });

        // Pick actual rendered coordinates: no guessed font/cell dimensions.
        const points = async () => page.evaluate(() => {
          const body = document.querySelector(".persea-unified-select__body");
          const row = [...body.querySelectorAll(".persea-unified-select__row")]
            .find(node => node.textContent.startsWith("Select these words"));
          if (!row) throw new Error("missing selection fixture row");
          const range = document.createRange();
          range.setStart(row.firstChild.firstChild || row.firstChild, 0);
          range.setEnd(row.firstChild.firstChild || row.firstChild, 6);
          const rect = range.getBoundingClientRect();
          const bounds = body.getBoundingClientRect();
          const empty = row.nextElementSibling.nextElementSibling.getBoundingClientRect();
          return { text: { x: rect.left + 3, y: rect.top + rect.height / 2 },
            blank: { x: bounds.right - 35, y: empty.top + empty.height / 2 },
            handle: { x: rect.right + 8, y: rect.bottom + 5 } };
        });
        let point = await points();
        await tap(point.blank);
        await overlay.waitFor({ state: "hidden", timeout: 1500 });
        assert.equal(await select.getAttribute("aria-pressed"), "false", "tap did not clear Select state");
        assert.equal(await focused(), true, `input tap did not keep terminal focus: ${JSON.stringify(await page.evaluate(() => window.__selectionInputEvents))}`);
        assert.deepEqual(await wire(), before, "input tap emitted terminal input or resized");
        await page.keyboard.type("typed-after-selection");
        // Keyboard dispatch completes before the WebSocket receiver records all
        // bytes. Wait for the exact wire condition, retaining the equality check.
        let afterInput;
        const inputDeadline = Date.now() + 10_000;
        do {
          afterInput = await wire();
          if (afterInput.at(-1).inputs.slice(before.at(-1).inputs.length).join("") === "typed-after-selection") break;
          await page.waitForTimeout(20);
        } while (Date.now() < inputDeadline);
        assert.equal(afterInput.at(-1).inputs.slice(before.at(-1).inputs.length).join(""), "typed-after-selection");

        await enter();
        point = await points();
        await tap(point.text);
        assert.equal(await overlay.isVisible(), true, "text tap stole native selection gestures");
        assert.equal(await focused(), false, "text tap opened input while selecting");
        await page.mouse.dblclick(point.text.x, point.text.y);
        assert.equal(await overlay.isVisible(), true, "double-click selection resumed input");
        assert.equal(await page.evaluate(() => String(getSelection()).trim()), "Select", "native word selection stopped working");

        // Synthetic activations cannot dismiss selection. Cancellation and a
        // changed snapshot also invalidate an otherwise completed tap.
        await overlay.evaluate(node => {
          const row = node.querySelector(".persea-unified-select__row");
          row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        assert.equal(await overlay.isVisible(), true, "synthetic click resumed input");
        await page.mouse.move(point.blank.x, point.blank.y);
        await page.mouse.down();
        await page.evaluate(() => window.dispatchEvent(new PointerEvent("pointercancel")));
        await page.mouse.up();
        assert.equal(await overlay.isVisible(), true, "cancelled pointer resumed input");
        await page.mouse.down();
        await page.evaluate(() => document.querySelector(".persea-unified-select__body").dispatchEvent(new Event("scroll")));
        await page.mouse.up();
        assert.equal(await overlay.isVisible(), true, "scrolling resumed input");
        await page.mouse.down();
        await page.keyboard.press("Escape");
        await select.press("Enter");
        await overlay.waitFor({ state: "visible" });
        await page.mouse.up();
        assert.equal(await overlay.isVisible(), true, "old pointer dismissed a new selection snapshot");

        // The same real mouse sequence exercises drag/hold in both engine families.
        // Actual iOS selection handles and software keyboard require device testing.
        await page.mouse.move(point.blank.x, point.blank.y);
        await page.mouse.down();
        await page.mouse.move(point.blank.x - 40, point.blank.y + 20, { steps: 4 });
        await page.mouse.move(point.blank.x, point.blank.y, { steps: 4 });
        await page.mouse.up();
        assert.equal(await overlay.isVisible(), true, "drag returning to its origin resumed input");
        await page.mouse.move(point.blank.x, point.blank.y);
        await page.mouse.down();
        await page.waitForTimeout(650);
        await page.mouse.up();
        assert.equal(await overlay.isVisible(), true, "long press resumed input");

        // Keep native copy-menu taps and the area around range handles selectable.
        await page.evaluate(() => {
          const row = [...document.querySelectorAll(".persea-unified-select__row")]
            .find(node => node.textContent.startsWith("Select these words"));
          const node = row.firstChild.firstChild || row.firstChild;
          const range = document.createRange(); range.setStart(node, 0); range.setEnd(node, 6);
          getSelection().removeAllRanges(); getSelection().addRange(range);
        });
        await tap(point.handle);
        assert.equal(await overlay.isVisible(), true, "tap near selection handle resumed input");
        await tap(point.blank);
        await overlay.waitFor({ state: "hidden" });
        assert.equal(await focused(), true);
        assert.deepEqual(await wire(), afterInput, "selection gestures emitted input or resized");

        // The release that created selection must not also dismiss it.
        if (shape.touch) {
          const live = await page.locator(".xterm-screen").boundingBox();
          await page.mouse.move(live.x + 15, live.y + 10);
          await page.mouse.down(); await page.waitForTimeout(650); await page.mouse.up();
          assert.equal(await overlay.isVisible(), true, "long-press release dismissed its new selection");
          await select.click(); await overlay.waitFor({ state: "hidden" });
        }

        // Scroll-stability on copy, DECSET 1004 focus/blur, DSR query, mouse
        // tracking, Ctrl+Shift+C, and Select-mode exit (zero silent resize).
        if (!shape.touch) {
          const historyLines = [];
          for (let i = 1; i <= 140; i++) {
            historyLines.push(`SCROLL_GUARD_${String(i).padStart(3, "0")} alpha beta gamma delta`);
          }
          await control({ writeLive: `\u001b[?1004h\u001b[?1000h\u001b[?1006h\r\n${historyLines.join("\r\n")}\r\n` });
          await page.waitForFunction(() => {
            const vp = document.querySelector(".persea-unified-scroll");
            return vp && vp.scrollHeight - vp.clientHeight > 1000;
          });
          await page.waitForTimeout(150);

          const scrollState = () => page.evaluate(() => {
            const vp = document.querySelector(".persea-unified-scroll");
            return {
              top: Math.round(vp.scrollTop),
              max: Math.round(vp.scrollHeight - vp.clientHeight),
              height: Math.round(vp.scrollHeight),
            };
          });
          const wireSummary = async () => {
            const att = (await snapshot()).attachments.at(-1);
            return { inputs: att.inputs.join(""), inputCount: att.inputs.length, resizes: att.resizes };
          };
          const resizesBefore = (await wireSummary()).resizes;

          // Scroll up into history.
          await page.evaluate(() => { document.querySelector(".persea-unified-scroll").scrollTop = 260; });
          await page.waitForTimeout(120);
          assert.ok(Math.abs((await scrollState()).top - 260) <= 4, "viewport scrolled into history");

          // 1. DECSET 1004 blur (\x1b[O]) must NOT snap back to bottom.
          const beforeBlur = await wireSummary();
          await page.evaluate(() => document.querySelector(".xterm-helper-textarea")?.blur());
          await page.waitForTimeout(120);
          const afterBlur = await wireSummary();
          assert.ok(afterBlur.inputs.slice(beforeBlur.inputs.length).includes("\u001b[O"), "DECSET 1004 blur sent focus-out");
          assert.ok(Math.abs((await scrollState()).top - 260) <= 4, `DECSET 1004 blur must not scroll to bottom: ${JSON.stringify(await scrollState())}`);

          // 2. Selecting a history row while unfocused triggers DECSET 1004 focus-in (\x1b[I]);
          // must NOT snap back to bottom.
          const selectVisibleHistory = async () => {
            const pt = await page.evaluate(() => {
              const vp = document.querySelector(".persea-unified-scroll").getBoundingClientRect();
              for (const row of document.querySelectorAll(".persea-unified-history__row")) {
                const b = row.getBoundingClientRect();
                if (b.height > 0 && b.top >= vp.top + 60 && b.bottom <= vp.bottom - 60) {
                  return { x: b.left + 16, y: b.top + b.height / 2 };
                }
              }
              return null;
            });
            assert.ok(pt, "visible history row exists");
            await page.mouse.move(pt.x, pt.y);
            await page.mouse.down();
            await page.mouse.move(pt.x + 240, pt.y, { steps: 5 });
            await page.mouse.up();
            await page.waitForTimeout(120);
          };
          const beforeFocusIn = await wireSummary();
          await selectVisibleHistory();
          const afterFocusIn = await wireSummary();
          assert.ok(afterFocusIn.inputs.slice(beforeFocusIn.inputs.length).includes("\u001b[I"), "history select focused terminal (DECSET 1004 focus-in)");
          assert.ok(Math.abs((await scrollState()).top - 260) <= 4, `DECSET 1004 focus-in must not scroll to bottom: ${JSON.stringify(await scrollState())}`);

          // 3. Toolbar Copy button copies plain + rich HTML, shows toast, and keeps scroll at 260.
          const writesBefore = await page.evaluate(() => window.__clipboardMock.writes.length);
          await page.locator('[data-paste-state="copy"]').click();
          await page.waitForFunction((n) => window.__clipboardMock.writes.length > n, writesBefore);
          await page.waitForTimeout(150);
          assert.ok(Math.abs((await scrollState()).top - 260) <= 4, `toolbar Copy must not scroll to bottom: ${JSON.stringify(await scrollState())}`);

          // 4. Ctrl+Shift+C copies selected history text with zero terminal input and zero scroll jump.
          await selectVisibleHistory();
          const beforeCtrlShiftC = await wireSummary();
          const writesBeforeKey = await page.evaluate(() => window.__clipboardMock.writes.length);
          await page.keyboard.press("Control+Shift+C");
          await page.waitForFunction((n) => window.__clipboardMock.writes.length > n, writesBeforeKey);
          await page.waitForTimeout(120);
          const afterCtrlShiftC = await wireSummary();
          assert.equal(afterCtrlShiftC.inputs, beforeCtrlShiftC.inputs, "Ctrl+Shift+C must not send terminal input");
          assert.ok(Math.abs((await scrollState()).top - 260) <= 4, `Ctrl+Shift+C must not scroll to bottom: ${JSON.stringify(await scrollState())}`);

          // 5. Leaking VT queries (\x1b[6n, DA1/DA2, DECRQM, OSC 12) must NOT emit
          // duplicate replies over INPUT and must NOT scroll to bottom.
          const beforeDSR = await wireSummary();
          await control({ writeLive: "\u001b[6n\u001b[c\u001b[>c\u001b[?2004$p\u001b]12;?\u0007QUERY_DONE\r\n" });
          await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent?.includes("QUERY_DONE"));
          await page.waitForTimeout(180);
          const afterDSR = await wireSummary();
          assert.equal(afterDSR.inputs.slice(beforeDSR.inputs.length), "", `leaking VT queries must not emit replies: ${JSON.stringify(afterDSR.inputs.slice(beforeDSR.inputs.length))}`);
          assert.ok(Math.abs((await scrollState()).top - 260) <= 4, `VT queries must not scroll to bottom: ${JSON.stringify(await scrollState())}`);

          // 5b. OSC 11 background color query IS forwarded to tmux (which consumes
          // it on the shadow client PTY without leaking) and must NOT scroll to bottom.
          const beforeOSC11 = await wireSummary();
          await control({ writeLive: "\u001b]11;?\u0007" });
          const osc11Deadline = Date.now() + 5000;
          let afterOSC11 = beforeOSC11;
          while (Date.now() < osc11Deadline) {
            afterOSC11 = await wireSummary();
            if (/\u001b\]11;rgb:/.test(afterOSC11.inputs.slice(beforeOSC11.inputs.length))) break;
            await page.waitForTimeout(25);
          }
          assert.match(afterOSC11.inputs.slice(beforeOSC11.inputs.length), /\u001b\]11;rgb:/, "OSC 11 reply must still reach tmux");
          assert.ok(Math.abs((await scrollState()).top - 260) <= 4, `OSC 11 reply must not scroll to bottom: ${JSON.stringify(await scrollState())}`);

          // 5c. Genuine Shift+F3 (\x1b[1;2R) collides syntactically with CPR
          // (\x1b[r;cR) and must STILL pass through via synchronous onKey marking.
          const beforeShiftF3 = await wireSummary();
          await page.locator(".xterm-helper-textarea").focus();
          await page.keyboard.press("Shift+F3");
          const f3Deadline = Date.now() + 5000;
          let afterShiftF3 = beforeShiftF3;
          while (Date.now() < f3Deadline) {
            afterShiftF3 = await wireSummary();
            if (afterShiftF3.inputs.slice(beforeShiftF3.inputs.length).includes("\u001b[1;2R")) break;
            await page.waitForTimeout(25);
          }
          assert.ok(afterShiftF3.inputs.slice(beforeShiftF3.inputs.length).includes("\u001b[1;2R"),
            `Shift+F3 must not be suppressed by the CPR filter: ${JSON.stringify(afterShiftF3.inputs.slice(beforeShiftF3.inputs.length))}`);
          // Restore scrolled-up position at 260 for step 6.
          await page.evaluate(() => {
            const vp = document.querySelector(".persea-unified-scroll");
            vp.scrollTop = 260;
          });
          await page.waitForTimeout(80);

          // 6. Mouse tracking click on partially visible live screen while scrolled up must NOT jump to bottom.
          const scrolledNearTail = await page.evaluate(() => {
            const vp = document.querySelector(".persea-unified-scroll");
            const target = Math.max(0, Math.round(vp.scrollHeight - vp.clientHeight - 240));
            vp.scrollTop = target;
            return target;
          });
          await page.waitForTimeout(120);
          const hostBox = await page.locator(".persea-unified-xterm").boundingBox();
          const beforeMouse = await wireSummary();
          await page.mouse.click(hostBox.x + 50, hostBox.y + 30);
          await page.waitForTimeout(120);
          const afterMouse = await wireSummary();
          assert.match(afterMouse.inputs.slice(beforeMouse.inputs.length), /\u001b\[<\d+;\d+;\d+[Mm]/, "SGR mouse click emitted");
          assert.ok(Math.abs((await scrollState()).top - scrolledNearTail) <= 4, `mouse tracking click must not scroll to bottom: ${JSON.stringify(await scrollState())}`);

          // 7. Scrolling up inside Select overlay and clicking Copy preserves the scrolled position on exit.
          await page.evaluate(() => {
            const vp = document.querySelector(".persea-unified-scroll");
            vp.scrollTop = vp.scrollHeight;
          });
          await page.waitForTimeout(120);
          await enter();
          await page.evaluate(() => {
            const sb = document.querySelector(".persea-unified-select__body");
            sb.scrollTop = 240;
            const rows = [...sb.querySelectorAll(".persea-unified-select__row")];
            const visibleRow = rows.find((r) => {
              const b = r.getBoundingClientRect();
              const s = sb.getBoundingClientRect();
              return b.top >= s.top + 20 && b.bottom <= s.bottom - 20 && r.textContent.trim().length > 0;
            }) || rows[0];
            const range = document.createRange();
            range.selectNodeContents(visibleRow);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
            document.dispatchEvent(new Event("selectionchange"));
          });
          await page.waitForTimeout(120);
          await page.locator('[data-paste-state="copy"]').click();
          await overlay.waitFor({ state: "hidden" });
          await page.waitForTimeout(150);
          assert.ok(Math.abs((await scrollState()).top - 240) <= 6, `Select-mode Copy must preserve scrolled position: ${JSON.stringify(await scrollState())}`);

          // 8. Genuine keyboard typing while scrolled up still snaps back to the live prompt.
          const beforeKey = await wireSummary();
          await page.locator(".xterm-helper-textarea").focus();
          await page.keyboard.type("z");
          const keyDeadline = Date.now() + 5000;
          while (Date.now() < keyDeadline) {
            if ((await wireSummary()).inputs.slice(beforeKey.inputs.length).includes("z")) break;
            await page.waitForTimeout(25);
          }
          await page.waitForTimeout(120);
          const afterTypeState = await scrollState();
          assert.ok(afterTypeState.max - afterTypeState.top <= 4, `genuine typing must snap to live tail: ${JSON.stringify(afterTypeState)}`);

          // 9. DECRQM ($p) queries forwarded over tmux -CC %output must NEVER trigger
          // duplicate/late DECRPM ($y) replies through xterm.js onData -> INPUT.
          const beforeDecrqm = await wireSummary();
          await control({ writeLive: "\u001b[?2026$p\u001b[?2027$p\u001b[20$p" });
          await page.waitForTimeout(150);
          const afterDecrqm = await wireSummary();
          assert.equal(
            afterDecrqm.inputs.slice(beforeDecrqm.inputs.length),
            "",
            `DECRQM queries must emit zero browser-side $y replies: ${JSON.stringify(afterDecrqm.inputs.slice(beforeDecrqm.inputs.length))}`,
          );

          // 10. DEC Mode 2026 (CSI ? 2026 h ... CSI ? 2026 l): scroll-backdrop sync
          // stays deferred while synchronizedOutputMode is active and catches up cleanly on exit.
          const beforeSync = await scrollState();
          assert.ok(beforeSync.height > 1000, `expected valid scrollHeight before Mode 2026 check: ${JSON.stringify(beforeSync)}`);
          const syncLines = Array.from({ length: 30 }, (_, idx) => `SYNC_2026_LINE_${String(idx + 1).padStart(2, "0")}`).join("\r\n") + "\r\n";
          await control({ writeLive: `\u001b[?2026h${syncLines}` });
          await page.waitForTimeout(140);
          const duringSync = await scrollState();
          assert.equal(
            duringSync.height,
            beforeSync.height,
            `Mode 2026 must defer history-backdrop scrollHeight growth until CSI ? 2026 l (before=${beforeSync.height}, during=${duringSync.height})`,
          );
          await control({ writeLive: "\u001b[?2026l" });
          await page.waitForFunction(
            (prevH) => Math.round(document.querySelector(".persea-unified-scroll")?.scrollHeight ?? 0) > prevH,
            beforeSync.height,
            { timeout: 5000 },
          );
          await page.waitForTimeout(80);
          const afterSync = await scrollState();
          assert.ok(afterSync.height > beforeSync.height, `Mode 2026 exit must flush deferred scroll sync: ${JSON.stringify(afterSync)}`);
          assert.ok(afterSync.max - afterSync.top <= 4, `Mode 2026 exit must keep live tail pinned: ${JSON.stringify(afterSync)}`);

          assert.equal((await wireSummary()).resizes, resizesBefore, "copy/focus/select/sync scroll checks emitted zero RESIZE_REQUEST");
        }

        assert.deepEqual(consoleMessages, [], "browser console was not clean");
        console.log(`PASS selection input ${engine}/${shape.name}`);
      } finally { await context.close(); }
    }
  } finally { await api.dispose(); await browser.close(); await fixture.close(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
