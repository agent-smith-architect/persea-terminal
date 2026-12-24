"use strict";

// Staged attachments in the file preview (Chromium + WebKit over TLS):
//   1. A staged chip previews its file without disturbing the draft; a click on
//      the inserted path in the terminal opens the same file.
//   2. Edit / Save / Cancel, with byte order mark and CRLF kept, and the chip
//      following the text as last saved, in whatever order the tabs hear of it.
//   3. Typed text is never dropped without an explicit Discard: Escape, close,
//      navigation, conflict, expiry, and a failed save all keep it.
//   4. Over-limit text stays previewable and says why it cannot be edited.
//   5. No file browser for the realm: the chip is a plain label.
//   6. Phone, workspace, and standalone /file behave the same way.
//   7. A file the server dropped before its time cannot be inserted any more,
//      and is attached again only with the latest text.

const assert = require("node:assert/strict");
const path = require("node:path");
const playwright = require(process.env.PERSEA_PLAYWRIGHT_MODULE || "playwright");
const { startWorkspaceFixture } = require("./workspace_fixture.cjs");

const UI = process.env.PERSEA_STAGED_UI || path.resolve(__dirname, "..");
const ENGINE = process.env.PERSEA_STAGED_ENGINE || "chromium";
const ONLY = process.env.PERSEA_STAGED_CASE || "";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const WINDOWS_TEXT = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("first line\r\nAPI_KEY=secret\r\nlast line\r\n")]);

const now = new Date().toISOString();
const README = "# Repo guide\n";
const FILES = {
  local: {
    roots: [{ label: "repo", path: "/srv/repo" }],
    entries: {
      "/srv/repo": {
        stat: { root_label: "repo", root_path: "/srv/repo", path: "/srv/repo", rel_path: ".", name: "repo", kind: "dir", size: 0, mod_time: now },
        list: { root_label: "repo", root_path: "/srv/repo", path: "/srv/repo", truncated: false, entries: [{ name: "notes.txt", path: "/srv/repo/notes.txt", kind: "file", size: README.length, mod_time: now }] },
      },
      "/srv/repo/notes.txt": {
        stat: { root_label: "repo", root_path: "/srv/repo", path: "/srv/repo/notes.txt", rel_path: "notes.txt", name: "notes.txt", kind: "file", size: README.length, mod_time: now, sniffed_mime: "text/plain; charset=utf-8", is_binary: false },
        content: README,
      },
    },
  },
};

const chipOpen = ".attachment-page__composer-chip-open";
const failedChip = '.attachment-page__composer-chip[data-status="failed"]';
const drawerSel = ".persea-file-drawer";
const editor = ".persea-fb__edit-text";

async function main() {
  const fixture = await startWorkspaceFixture(UI, { tls: true, sessions: ["ws01", "ws02"] });
  const browser = await playwright[ENGINE].launch({
    headless: true,
    ...(ENGINE === "chromium" ? { executablePath: require("./browser_path.cjs")(), args: ["--no-sandbox"] } : {}),
  });
  const api = await playwright.request.newContext({ baseURL: fixture.origin, ignoreHTTPSErrors: true });
  const control = async (body) => (await api.post("/__fixture/control", { data: body })).json();
  const snap = async () => (await api.get("/__fixture/control")).json();
  const staged = async () => (await snap()).staged;
  const content = (file) => Buffer.from(file.base64, "base64");
  const inputs = async () => (await snap()).attachments.flatMap((a) => a.inputs);

  // Every page must end with a clean console; a case that provokes a refusal
  // names the statuses it expects.
  const openPage = async (contextOptions, expectedStatuses = []) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: true, ...contextOptions });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    const watch = (target) => {
      target.on("pageerror", (e) => errors.push(`pageerror: ${e}`));
      target.on("console", (m) => {
        if (m.type() !== "error" && m.type() !== "warning") return;
        if (/Failed to load resource/.test(m.text()) && expectedStatuses.some((status) => m.text().includes(String(status)))) return;
        errors.push(`console.${m.type()}: ${m.text()}`);
      });
      target.on("response", (r) => { if (r.status() >= 400 && !expectedStatuses.includes(r.status())) errors.push(`HTTP ${r.status()} ${r.url()}`); });
    };
    watch(page);
    return { context, page, watch, finish: async () => { assert.deepEqual(errors, [], `${ENGINE} console`); await context.close(); } };
  };
  const setup = async (extra = {}) => control({ reset: true, sessions: ["ws01", "ws02"], imageStaging: true, fileBrowserRealms: ["local"], fileBrowserData: FILES, ...extra });
  const terminalURL = async () => {
    const session = (await (await api.get("/api/inventory")).json()).realms[0].servers[0].sessions[0];
    const hash = new URLSearchParams({
      handle: session.handles.control, mode: "control", history: "1000", name: session.name,
      draft_scope: (await snap()).sessions[0].draftScope, engine: "unified-dev", image_realm: "local",
    });
    return `${fixture.origin}/terminal?engine=unified-dev#${hash}`;
  };
  const openTerminal = async (page) => {
    await page.goto(await terminalURL());
    await page.waitForSelector(".xterm-rows");
    await page.waitForFunction(() => document.querySelector(".persea-unified-composer-toggle")?.disabled === false);
    await page.locator(".persea-unified-composer-toggle").click();
    await page.locator(".attachment-page__composer-textarea").waitFor({ state: "visible" });
  };
  const attach = async (scope, name, buffer, mimeType = "text/plain") => {
    const before = await scope.locator(".attachment-page__composer-chip").count();
    await scope.locator('.attachment-page__composer input[type="file"]').setInputFiles({ name, mimeType, buffer });
    await scope.locator('.attachment-page__composer-chip[data-status="staged"]').nth(before).waitFor();
  };
  const activeIs = (page, selector) => page.evaluate((s) => document.activeElement?.matches(s) === true, selector);
  const waitActive = (page, selector) => page.waitForFunction((s) => document.activeElement?.matches(s) === true, selector);
  const waitText = (page, selector, text) => page.waitForFunction(([s, t]) => document.querySelector(s)?.textContent?.includes(t) === true, [selector, text]);
  const waitChip = (page, name) => page.waitForFunction(([s, n]) => document.querySelector(s)?.getAttribute("aria-label") === n, [chipOpen, name]);
  // Before this the fixture has nobody to send live output to.
  const waitLive = (page) => waitText(page, ".xterm-rows", "fixture-live");
  // The staged file in a tab of its own, with its editor open.
  const editInTab = async ({ context, watch }, filePath, text) => {
    const tab = await context.newPage();
    tab.setDefaultTimeout(8000);
    watch(tab);
    await tab.goto(`${fixture.origin}/file?realm=local&path=${encodeURIComponent(filePath)}`);
    await waitText(tab, ".persea-fb__code", text);
    await tab.locator(".persea-fb__edit-btn").click();
    return tab;
  };
  // The server takes the next matching request from `page`, but its answer waits.
  const holdAnswer = async (page, url) => {
    let release, took;
    const released = new Promise((resolve) => { release = resolve; });
    const answer = { release, taken: new Promise((resolve) => { took = resolve; }) };
    await page.route(url, async (route) => {
      const response = await route.fetch();
      // Delivered, or given up by the page.
      answer.over = new Promise((resolve) => {
        for (const event of ["requestfinished", "requestfailed"]) page.on(event, (request) => { if (request === route.request()) resolve(); });
      });
      took();
      await released;
      await route.fulfill({ response }).catch(() => undefined);
    }, { times: 1 });
    return answer;
  };
  const chipNote = (page) => page.locator(`${failedChip} .attachment-page__composer-chip-note`).textContent();
  const retry = async (page) => {
    await page.getByRole("button", { name: "Retry file 1 of 1" }).click();
    await page.locator(chipOpen).waitFor();
    return content((await staged()).files.at(-1)).toString();
  };
  const clickTerminalPath = async (page, filePath) => {
    await page.waitForFunction((p) => document.querySelector(".xterm-rows")?.textContent?.includes(p), filePath);
    const point = await page.evaluate((p) => {
      const row = [...document.querySelectorAll(".xterm-rows > div")].findLast((el) => (el.textContent || "").includes(p));
      const rect = row.getBoundingClientRect();
      const cell = document.querySelector(".xterm-screen").getBoundingClientRect().width / 80;
      return { x: rect.left + ((row.textContent || "").indexOf(p) + 8) * cell, y: rect.top + rect.height / 2 };
    }, filePath);
    await page.keyboard.down("Control");
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.mouse.up();
    await page.keyboard.up("Control");
  };

  const failed = [];
  const run = async (name, body) => {
    if (ONLY && !name.includes(ONLY)) return;
    try {
      await body();
      console.log(`ok ${ENGINE} ${name}`);
    } catch (error) {
      failed.push(name);
      console.error(`FAIL ${ENGINE} ${name}\n${error.stack}`);
      if (process.env.PERSEA_STAGED_SHOT) await browser.contexts()[0]?.pages()[0]?.screenshot({ path: process.env.PERSEA_STAGED_SHOT }).catch(() => undefined);
      for (const context of browser.contexts()) await context.close();
    }
  };

  try {
    await run("chip previews without disturbing the draft", async () => {
      await setup();
      const { page, finish } = await openPage();
      await openTerminal(page);
      await attach(page, "clipboard.txt", WINDOWS_TEXT);
      const draft = page.locator(".attachment-page__composer-textarea");
      await draft.fill("look at this");
      await draft.evaluate((el) => { el.focus(); el.setSelectionRange(2, 6); });
      const chip = page.locator(chipOpen);
      assert.equal(await chip.getAttribute("aria-label"), "Preview clipboard.txt, 1 KB");
      await chip.click();
      const drawer = page.locator(drawerSel);
      await drawer.waitFor({ state: "visible" });
      await waitText(page, `${drawerSel} .persea-fb__code`, "API_KEY=secret");
      assert.equal(await page.locator(`${drawerSel} .persea-fb__crumbs`).textContent(), "clipboard.txt", "the attachment goes by its own name");
      assert.match(await page.locator(`${drawerSel} .persea-fb__staged-badge`).textContent(), /^Temporary, ~6h left$/);
      assert.equal(await page.locator(`${drawerSel} .persea-fb__note-add-btn`).isVisible(), false, "comments belong to files under a root");
      assert.deepEqual(await draft.evaluate((el) => [document.activeElement === el, el.selectionStart, el.selectionEnd]), [true, 2, 6], "the draft keeps focus and selection");
      assert.deepEqual(await inputs(), [], "a preview sends nothing to the terminal");
      await finish();
    });

    await run("save keeps BOM and CRLF, updates the chip, and Retry uploads the edit", async () => {
      await setup({ stagedTTLMs: 6000 });
      const { page, finish } = await openPage();
      await openTerminal(page);
      const attachedAt = Date.now();
      await attach(page, "clipboard.txt", WINDOWS_TEXT);
      await page.locator(chipOpen).click();
      await page.locator(`${drawerSel} .persea-fb__edit-btn`).click();
      await waitActive(page, editor);
      const text = page.locator(editor);
      assert.equal(await text.inputValue(), "first line\nAPI_KEY=secret\nlast line\n");
      assert.equal(await page.locator(".persea-fb__edit-save").isDisabled(), true, "nothing to save yet");
      const added = "x".repeat(3000);
      await text.fill(`first line\nAPI_KEY=***\nlast line\n${added}\n`);
      assert.equal(await page.locator(".persea-fb__edit-status").textContent(), "Unsaved changes");
      await page.keyboard.press("Control+s");
      await waitText(page, `${drawerSel} .persea-fb__code`, "API_KEY=***");
      assert.equal(await page.locator(".persea-fb__toast").textContent(), "Saved clipboard.txt");
      const saved = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(`first line\r\nAPI_KEY=***\r\nlast line\r\n${added}\r\n`)]);
      const [file] = (await staged()).files;
      assert.ok(content(file).equals(saved), "BOM and CRLF survive the edit");
      await waitChip(page, "Preview clipboard.txt, 3 KB");
      assert.equal(await activeIs(page, `${drawerSel} .persea-fb__body`), true, "focus stays in the preview");
      await page.keyboard.press("Escape");
      await page.locator(drawerSel).waitFor({ state: "hidden" });

      // The Date header has whole seconds, so the browser may count one more.
      await page.waitForTimeout(Math.max(0, attachedAt + 7200 - Date.now()));
      await page.locator(".attachment-page__composer-send").click();
      await page.locator(failedChip).waitFor();
      assert.deepEqual(await inputs(), [], "an expired path is not inserted");
      await page.getByRole("button", { name: "Retry file 1 of 1" }).click();
      await page.locator(chipOpen).waitFor();
      const files = (await staged()).files;
      assert.equal(files.length, 2);
      assert.ok(content(files[1]).equals(saved), "Retry uploads the edited text, never the original");
      await finish();
    });

    await run("typed text survives Escape and close; only Discard drops it", async () => {
      await setup();
      const { page, finish } = await openPage();
      await openTerminal(page);
      await attach(page, "clipboard.txt", Buffer.from("one\ntwo\n"));
      await page.locator(chipOpen).click();
      await page.locator(`${drawerSel} .persea-fb__edit-btn`).click();
      // A clean editor closes on Escape, and the preview stays.
      await waitActive(page, editor);
      await page.keyboard.press("Escape");
      await page.locator(`${drawerSel} .persea-fb__edit-btn`).click();
      const text = page.locator(editor);
      await text.fill("one\nTWO\n");
      await page.keyboard.press("Escape");
      await waitText(page, ".persea-fb__edit-prompt", "clipboard.txt has unsaved changes.");
      assert.equal(await activeIs(page, ".persea-fb__edit-confirm"), true, "the question takes the keyboard");
      await page.keyboard.press("Escape");
      assert.equal(await page.locator(".persea-fb__edit-prompt").isVisible(), false);
      assert.equal(await activeIs(page, editor), true, "Escape on the question goes on editing");
      await page.locator(".persea-file-drawer__close").click();
      await page.locator(".persea-fb__edit-prompt").waitFor({ state: "visible" });
      assert.equal(await page.locator(drawerSel).isVisible(), true, "closing asks first");
      await page.locator(".persea-fb__edit-keep").click();
      assert.equal(await text.inputValue(), "one\nTWO\n");
      // The same chip again: the edit on screen is what was asked for.
      await page.locator(chipOpen).click();
      assert.equal(await text.inputValue(), "one\nTWO\n");
      await page.locator(".persea-file-drawer__close").click();
      await page.locator(".persea-fb__edit-discard").click();
      await page.locator(drawerSel).waitFor({ state: "hidden" });
      assert.deepEqual((await staged()).saves, [], "Discard writes nothing");
      await page.locator(chipOpen).click();
      await waitText(page, `${drawerSel} .persea-fb__code`, "two");
      await finish();
    });

    await run("keyboard opens from the chip and returns to it", async () => {
      await setup();
      const { page, finish } = await openPage();
      await openTerminal(page);
      await attach(page, "first.txt", Buffer.from("first"));
      await attach(page, "clipboard.txt", Buffer.from("small"));
      await page.locator(chipOpen).nth(1).focus();
      await page.keyboard.press("Enter");
      await waitActive(page, `${drawerSel} .persea-fb__body`);
      await waitText(page, `${drawerSel} .persea-fb__code`, "small");
      await page.locator(`${drawerSel} .persea-fb__edit-btn`).press("Enter");
      await page.locator(editor).fill("y".repeat(5000));
      await page.locator(".persea-fb__edit-save").press("Enter");
      await waitText(page, `${drawerSel} .persea-fb__code`, "yyyy");
      await page.keyboard.press("Escape");
      await page.locator(drawerSel).waitFor({ state: "hidden" });
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Preview clipboard.txt, 5 KB", "focus returns to the chip that opened it");
      await page.getByRole("button", { name: "Remove file 1 of 2" }).click();
      assert.equal(await page.getByRole("button", { name: "Remove file 1 of 1" }).count(), 1, "names follow the remaining order");
      assert.equal(await page.locator(chipOpen).count(), 1);
      await finish();
    });

    await run("conflict, failure, and expiry keep the text and say what happened", async () => {
      await setup();
      const { page, finish } = await openPage({}, [404, 412, 503]);
      await openTerminal(page);
      await attach(page, "clipboard.txt", Buffer.from("base\n"));
      const [{ path: stagedPath }] = (await staged()).files;
      const edit = async (value) => {
        await page.locator(chipOpen).click();
        await page.locator(`${drawerSel} .persea-fb__edit-btn`).click();
        await page.locator(editor).fill(value);
      };
      const onDisk = async () => content((await staged()).files[0]).toString();
      await edit("mine\n");
      await control({ stagedSaveFault: 503 });
      await page.locator(".persea-fb__edit-save").click();
      await waitText(page, ".persea-fb__edit-prompt", "Not saved");
      assert.equal(await page.locator(editor).inputValue(), "mine\n");
      await control({ stagedSaveFault: 0, stagedRewrite: { path: stagedPath, base64: Buffer.from("theirs\n").toString("base64") } });
      await page.locator(".persea-fb__edit-save").click();
      await waitText(page, ".persea-fb__edit-prompt", "changed after you opened it");
      assert.equal(await onDisk(), "theirs\n", "a newer text is never replaced silently");
      // Discard shows that newer text, and the next edit starts from it.
      await page.locator(".persea-fb__edit-discard", { hasText: "Discard my changes" }).click();
      await waitText(page, `${drawerSel} .persea-fb__code`, "theirs");
      await edit("mine\n");
      await page.locator(".persea-fb__edit-save").click();
      await waitText(page, `${drawerSel} .persea-fb__code`, "mine");
      await edit("mine again\n");
      await control({ stagedRewrite: { path: stagedPath, base64: Buffer.from("theirs again\n").toString("base64") } });
      await page.locator(".persea-fb__edit-save").click();
      await page.locator(".persea-fb__edit-confirm", { hasText: "Replace it" }).click();
      await waitText(page, `${drawerSel} .persea-fb__code`, "mine again");
      assert.equal(await onDisk(), "mine again\n");
      await edit("late\n");
      await control({ stagedExpire: stagedPath });
      await page.locator(".persea-fb__edit-save").click();
      await waitText(page, ".persea-fb__edit-prompt", "has expired and cannot be saved");
      assert.equal(await page.locator(editor).inputValue(), "late\n");
      assert.equal(await page.locator(".persea-fb__edit-confirm").textContent(), "Copy text");
      await page.locator(failedChip).waitFor();
      await page.locator(".persea-fb__edit-discard").click();
      await waitText(page, `${drawerSel} .persea-fb__notice-title`, "This attachment has expired");
      assert.equal(await retry(page), "mine again\n", "Retry uploads the last text that was saved");
      await finish();
    });

    for (const vanishes of [false, true]) {
      await run(`saves heard of out of order, ${vanishes ? "file gone" : "file still there"}: Retry uploads the last one`, async () => {
        await setup();
        const terminal = await openPage({}, [404]);
        const { page, finish } = terminal;
        await openTerminal(page);
        await attach(page, "clipboard.txt", Buffer.from("base\n"));
        const [{ path: stagedPath }] = (await staged()).files;
        // The server takes the first tab's save, but its answer is slow.
        const first = await editInTab(terminal, stagedPath, "base");
        await first.locator(editor).fill("first save\n");
        const saving = await holdAnswer(first, "**/api/session-files?*");
        await first.keyboard.press("Control+s");
        await saving.taken;
        const second = await editInTab(terminal, stagedPath, "first save");
        const last = `${"second save ".repeat(300)}\n`;
        await second.locator(editor).fill(last);
        await second.keyboard.press("Control+s");
        // This tab must be done with the file, or it is the one to find it gone.
        await waitText(second, ".persea-fb__code", "second save");
        await waitChip(page, "Preview clipboard.txt, 4 KB");

        if (vanishes) await control({ stagedExpire: stagedPath });
        const readBack = page.waitForResponse(/\/api\/files\/raw\?/);
        saving.release();
        await (await readBack).finished();
        if (!vanishes) {
          await waitText(first, ".persea-fb__code", "second save");
          assert.equal(await page.locator(chipOpen).getAttribute("aria-label"), "Preview clipboard.txt, 4 KB", "the late news of an older save changes nothing");
          await control({ stagedExpire: stagedPath });
          await page.locator(chipOpen).click();
        }
        await page.locator(failedChip).waitFor();
        assert.equal(await retry(page), last);
        await finish();
      });
    }

    await run("a save counts even if the file is gone before it can be read back", async () => {
      await setup();
      const { page, finish } = await openPage({}, [404]);
      await openTerminal(page);
      await attach(page, "clipboard.txt", Buffer.from("base\n"));
      const [{ path: stagedPath }] = (await staged()).files;
      await page.locator(chipOpen).click();
      await page.locator(`${drawerSel} .persea-fb__edit-btn`).click();
      await page.locator(editor).fill("saved in time\n");
      await page.route("**/api/files/raw?*", async (route) => {
        await control({ stagedExpire: stagedPath });
        await route.continue();
      });
      await page.keyboard.press("Control+s");
      await page.locator(failedChip).waitFor();
      assert.equal(await retry(page), "saved in time\n");
      await finish();
    });

    await run("a slow answer about an older save does not come back once the file is gone", async () => {
      await setup();
      const terminal = await openPage({}, [404]);
      const { page, finish } = terminal;
      await openTerminal(page);
      await attach(page, "clipboard.txt", Buffer.from("base\n"));
      const [{ path: stagedPath }] = (await staged()).files;
      const tab = await editInTab(terminal, stagedPath, "base");
      const older = await holdAnswer(page, "**/api/files/raw?*");
      await tab.locator(editor).fill("a".repeat(1500));
      await tab.keyboard.press("Control+s");
      await older.taken;
      await waitChip(page, "Preview clipboard.txt, 2 KB");
      await waitText(tab, ".persea-fb__code", "aaa");
      await tab.locator(".persea-fb__edit-btn").click();
      await tab.locator(editor).fill("b".repeat(4000));
      await page.route("**/api/files/raw?*", async (route) => {
        await control({ stagedExpire: stagedPath });
        await route.continue();
      });
      await tab.keyboard.press("Control+s");
      await page.locator(failedChip).waitFor();
      older.release();
      await older.over;
      await page.waitForTimeout(100);
      assert.equal(await page.locator(`${failedChip} .attachment-page__composer-chip-size`).textContent(), "4 KB");
      assert.equal(await retry(page), "b".repeat(4000));
      await finish();
    });

    await run("without the save before it, the latest text is not certain and Retry waits", async () => {
      await setup();
      const terminal = await openPage({}, [404]);
      const { page, finish } = terminal;
      await openTerminal(page);
      await attach(page, "clipboard.txt", Buffer.from("initial"));
      const [{ path: stagedPath }] = (await staged()).files;
      const first = await editInTab(terminal, stagedPath, "initial");
      await first.locator(editor).fill("first save\n");
      const saving = await holdAnswer(first, "**/api/session-files?*");
      await first.keyboard.press("Control+s");
      await saving.taken;
      const second = await editInTab(terminal, stagedPath, "first save");
      const last = "last".repeat(1000);
      await second.locator(editor).fill(last);
      // The composer hears of the second save only, and cannot read the file any more.
      await page.route("**/api/files/raw?*", async (route) => {
        await control({ stagedExpire: stagedPath });
        await route.continue();
      });
      await second.keyboard.press("Control+s");
      await page.locator(failedChip).waitFor();
      assert.equal(await chipNote(page), "Staged file expired \u2014 re-attach to upload latest text");
      assert.deepEqual(await page.locator(`${failedChip} button`).evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label"))), ["Remove file 1 of 1"]);
      saving.release();
      await page.getByRole("button", { name: "Retry file 1 of 1" }).waitFor();
      assert.equal(await chipNote(page), "Staged file expired \u2014 Retry");

      // More news of the old file does not touch the new upload.
      let send;
      const held = new Promise((resolve) => { send = resolve; });
      await page.route("**/api/session-files?*", async (route) => { await held; await route.continue(); }, { times: 1 });
      await page.getByRole("button", { name: "Retry file 1 of 1" }).click();
      const uploading = page.locator('.attachment-page__composer-chip[data-status="uploading"]');
      await uploading.waitFor();
      await second.evaluate((path) => new BroadcastChannel("persea-staged-text-v1").postMessage(
        { realm: "local", path, baseSha256: "0".repeat(64), content: new TextEncoder().encode("old") }), stagedPath);
      await page.waitForTimeout(100);
      assert.equal(await uploading.count(), 1);
      send();
      await page.locator(chipOpen).waitFor();
      assert.equal(content((await staged()).files.at(-1)).toString(), last);
      await finish();
    });

    await run("a file the server dropped early leaves the composer", async () => {
      await setup();
      const terminal = await openPage({}, [404]);
      const { page, finish } = terminal;
      await openTerminal(page);
      for (const name of ["one", "two", "three"]) await attach(page, `${name}.txt`, Buffer.from(name));
      const paths = (await staged()).files.map((file) => file.path);
      const statuses = () => page.locator(".attachment-page__composer-chip").evaluateAll((chips) => chips.map((chip) => chip.dataset.status));
      const failedCount = (count) => page.waitForFunction(([s, n]) => document.querySelectorAll(s).length === n, [failedChip, count]);

      await control({ stagedExpire: paths[0] });
      await page.locator(chipOpen).nth(0).click();
      await waitText(page, `${drawerSel} .persea-fb__notice-title`, "This attachment has expired");
      await failedCount(1);
      assert.deepEqual(await statuses(), ["failed", "staged", "staged"]);
      assert.equal(await chipNote(page), "Staged file expired \u2014 Retry");

      // Gone between the two requests of one preview.
      await page.route("**/api/files/stat?*", async (route) => {
        const response = await route.fetch();
        await control({ stagedExpire: paths[1] });
        await route.fulfill({ response });
      }, { times: 1 });
      await page.locator(chipOpen).nth(0).click();
      await waitText(page, `${drawerSel} .persea-fb__notice-sub`, "two.txt is no longer on the server");
      await failedCount(2);
      for (const part of ["staged-badge", "download", "edit-btn"]) {
        assert.equal(await page.locator(`${drawerSel} .persea-fb__${part}`).isVisible(), false, `${part} belongs to a file that is there`);
      }

      // Found out in another tab. The composer gives up what it was still reading.
      const tab = await editInTab(terminal, paths[2], "three");
      const reading = await holdAnswer(page, "**/api/files/raw?*");
      await tab.locator(editor).fill("three again");
      await tab.keyboard.press("Control+s");
      await reading.taken;
      await waitText(tab, ".persea-fb__code", "three again");
      const givenUp = page.waitForEvent("requestfailed", (request) => request.url().includes("/api/files/raw"));
      await control({ stagedExpire: paths[2] });
      await tab.reload();
      await waitText(tab, ".persea-fb__notice-title", "This attachment has expired");
      await failedCount(3);
      await givenUp;
      reading.release();

      // Retry gives the file a path that works, and only that one is inserted.
      await page.locator(".persea-file-drawer__close").click();
      await page.getByRole("button", { name: "Retry file 1 of 3" }).click();
      await page.locator(chipOpen).waitFor();
      const again = (await staged()).files.at(-1);
      assert.equal(content(again).toString(), "one");
      await page.locator(".attachment-page__composer-textarea").fill("read this");
      await page.locator(".attachment-page__composer-send").click();
      await page.locator(".attachment-page__composer-chip").first().waitFor({ state: "detached" });
      const typed = (await inputs()).join("");
      assert.ok(typed.includes("read this") && typed.includes(again.path), JSON.stringify(typed));
      for (const lost of paths) assert.ok(!typed.includes(lost), "a lost path is not inserted");
      await finish();
    });

    await run("long names are told apart in the preview", async () => {
      await setup();
      const { page, finish } = await openPage({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });
      await openTerminal(page);
      const names = ["north", "south"].map((middle) => `quarterly-report-for-the-${middle}-region-${"x".repeat(140)}-final-version.txt`);
      for (const name of names) await attach(page, name, Buffer.from(name));
      for (const [index, name] of names.entries()) {
        const label = page.locator(".attachment-page__composer-chip-label").nth(index);
        assert.deepEqual([(await label.textContent()).length, await label.getAttribute("title")], [32, name], "the chip stays short");
        await page.locator(chipOpen).nth(index).click();
        await waitText(page, `${drawerSel} .persea-fb__code`, name);
        assert.equal(await page.locator(`${drawerSel} .persea-fb__crumbs`).textContent(), name);
        const wide = await page.evaluate((s) => [document.documentElement, document.querySelector(s)].map((el) => el.scrollWidth - el.clientWidth), drawerSel);
        assert.deepEqual(wide, [0, 0], "a long name does not push the page sideways");
        await page.locator(".persea-file-drawer__close").click();
        await page.locator(drawerSel).waitFor({ state: "hidden" });
      }
      await finish();
    });

    await run("inserted path opens and edits the same file; other files stay read-only", async () => {
      await setup();
      const { page, finish } = await openPage();
      await openTerminal(page);
      await attach(page, "clipboard.txt", Buffer.from("pasted log\n"));
      const [{ path: stagedPath }] = (await staged()).files;
      await page.locator(".attachment-page__composer-send").click();
      await page.waitForFunction(() => document.querySelectorAll(".attachment-page__composer-chip").length === 0);
      assert.ok((await inputs()).join("").includes(stagedPath), "the path went to the terminal");
      // A reload forgets the page's memory; the tab still knows the name.
      await page.reload();
      await waitLive(page);
      await control({ session: "ws01", writeLive: `\r\n${stagedPath}\r\n/srv/repo/notes.txt\r\n` });
      await clickTerminalPath(page, stagedPath);
      await waitText(page, `${drawerSel} .persea-fb__code`, "pasted log");
      assert.equal(await page.locator(`${drawerSel} .persea-fb__crumbs`).textContent(), "clipboard.txt");
      await page.locator(`${drawerSel} .persea-fb__edit-btn`).click();
      await page.locator(editor).fill("edited log\n");
      // Another link while an edit is open: ask, without taking the keyboard
      // from the terminal, and go on to that file once saved.
      await page.locator(".xterm-helper-textarea").focus();
      await clickTerminalPath(page, "/srv/repo/notes.txt");
      await page.locator(".persea-fb__edit-prompt").waitFor({ state: "visible" });
      assert.equal(await page.evaluate((s) => document.querySelector(s).contains(document.activeElement), drawerSel), false, "the question does not take the terminal's keyboard");
      await page.locator(".persea-fb__edit-confirm").click();
      await waitText(page, `${drawerSel} .persea-fb__code`, "Repo guide");
      assert.equal(content((await staged()).files[0]).toString(), "edited log\n");
      assert.equal(await page.locator(`${drawerSel} .persea-fb__edit-btn`).isVisible(), false, "a file under a browser root offers no Edit");
      assert.equal(await page.locator(`${drawerSel} .persea-fb__staged-badge`).isVisible(), false);
      // Back and Forward ask as well, and do not lose their place.
      await page.locator(`${drawerSel} .persea-fb__nav-back`).click();
      await waitText(page, `${drawerSel} .persea-fb__code`, "edited log");
      await page.locator(`${drawerSel} .persea-fb__edit-btn`).click();
      await page.locator(editor).fill("again\n");
      await page.locator(`${drawerSel} .persea-fb__nav-fwd`).click();
      await page.locator(".persea-fb__edit-keep").click();
      await page.locator(`${drawerSel} .persea-fb__nav-fwd`).click();
      await page.locator(".persea-fb__edit-discard").click();
      await waitText(page, `${drawerSel} .persea-fb__code`, "Repo guide");
      assert.equal(await page.locator(`${drawerSel} .persea-fb__nav-fwd`).isDisabled(), true);
      await finish();
    });

    await run("over-limit text previews, downloads, and explains why it is read-only", async () => {
      await setup();
      const { page, finish } = await openPage();
      await openTerminal(page);
      await attach(page, "huge.log", Buffer.from("0123456789abcde\n".repeat(3 * 65536)));
      await page.locator(chipOpen).click();
      await waitText(page, `${drawerSel} .persea-fb__banner`, "Attachments over 2.0 MiB can't be edited here.");
      assert.match(await page.locator(`${drawerSel} .persea-fb__banner`).textContent(), /^Preview truncated at 2\.0 MiB of 3\.0 MiB\. Use Download for the full file\./);
      assert.equal(await page.locator(`${drawerSel} .persea-fb__edit-btn`).isDisabled(), true);
      assert.equal(await page.locator(`${drawerSel} .persea-fb__download`).isVisible(), true);
      // Text that would not survive a round trip is read-only too.
      await attach(page, "latin1.txt", Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
      await page.locator(chipOpen).nth(1).click();
      await waitText(page, `${drawerSel} .persea-fb__banner`, "Only UTF-8 text can be edited here.");
      // At the limit: editing works, and nothing can be typed far past it.
      const limit = 2 * 1024 * 1024;
      await attach(page, "full.txt", Buffer.from(`${"z".repeat(127)}\n`.repeat(limit / 128)));
      await page.locator(chipOpen).nth(2).click();
      await page.waitForFunction((s) => { const b = document.querySelector(s); return b && !b.hidden && !b.disabled; }, `${drawerSel} .persea-fb__edit-btn`);
      const started = Date.now();
      await page.locator(`${drawerSel} .persea-fb__edit-btn`).click();
      await waitActive(page, editor);
      const opened = Date.now() - started;
      assert.ok(opened < 5000, `opening a 2 MiB file took ${opened} ms`);
      await page.keyboard.insertText("!!");
      await page.locator(".persea-fb__edit-prompt").waitFor({ state: "visible" });
      assert.match(await page.locator(".persea-fb__edit-prompt").textContent(), /^Not inserted: .*2\.0 MiB edit limit/);
      assert.equal(await page.locator(editor).evaluate((el) => el.value.length), limit);
      // One character is two bytes here, so only the save can tell.
      await page.locator(editor).evaluate((el) => el.setSelectionRange(0, 1));
      await page.keyboard.insertText("\u00e9");
      await page.locator(".persea-fb__edit-save").click();
      await waitText(page, ".persea-fb__edit-prompt", "over the 2.0 MiB edit limit");
      assert.deepEqual((await staged()).saves, []);
      console.log(`   ${ENGINE} 2 MiB editor opened in ${opened} ms`);
      await finish();
    });

    await run("an image previews and has no Edit", async () => {
      await setup();
      const { page, finish } = await openPage();
      await openTerminal(page);
      await attach(page, "shot.png", PNG, "image/png");
      await page.locator(chipOpen).click();
      await page.locator(`${drawerSel} .persea-fb__image`).waitFor({ state: "visible" });
      assert.match(await page.locator(`${drawerSel} .persea-fb__image-meta`).textContent(), /^shot\.png/);
      assert.equal(await page.locator(`${drawerSel} .persea-fb__edit-btn`).isVisible(), false);
      await finish();
    });

    await run("without a file browser the chip is a label", async () => {
      await setup({ fileBrowserRealms: [] });
      const { page, finish } = await openPage();
      await openTerminal(page);
      await attach(page, "clipboard.txt", Buffer.from("text"));
      const chip = page.locator(".attachment-page__composer-chip");
      assert.equal(await chip.locator("button").count(), 1, "only Remove is a button");
      await chip.locator(".attachment-page__composer-chip-label").click();
      assert.equal(await page.locator(drawerSel).count(), 0);
      await finish();
    });

    await run("phone: tap previews, controls fit and are large enough", async () => {
      await setup();
      const { page, finish } = await openPage({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });
      await openTerminal(page);
      await attach(page, "a-rather-long-clipboard-name-here.txt", Buffer.from("phone text\n"));
      await page.locator(".attachment-page__composer-textarea").focus();
      const sizes = await page.evaluate((s) => [s, ".attachment-page__composer-chip-button"].map((q) => document.querySelector(q).getBoundingClientRect().height), chipOpen);
      assert.ok(sizes[0] >= sizes[1] && sizes[0] >= 28, `chip target ${sizes}`);
      // Playwright's WebKit gives a tap's click the mouse's pointer ID, which
      // the shared press fence rightly refuses; its mouse click is accepted.
      if (ENGINE === "webkit") await page.locator(chipOpen).click();
      else await page.locator(chipOpen).tap();
      await waitText(page, `${drawerSel} .persea-fb__code`, "phone text");
      assert.equal(await activeIs(page, ".attachment-page__composer-textarea"), false, "the draft's keyboard does not cover the preview");
      await page.locator(`${drawerSel} .persea-fb__edit-btn`).tap();
      await page.locator(editor).fill("phone edit\n");
      await page.locator(".persea-file-drawer__close").tap();
      await page.locator(".persea-fb__edit-prompt").waitFor({ state: "visible" });
      const layout = await page.evaluate((s) => {
        const visible = [...document.querySelectorAll(`${s} .persea-fb__edit-prompt button, ${s} .persea-fb__edit-actions button`)]
          .filter((button) => getComputedStyle(button).visibility === "visible");
        return {
          font: Number.parseFloat(getComputedStyle(document.querySelector(`${s} .persea-fb__edit-text`)).fontSize),
          overflow: document.documentElement.scrollWidth > window.innerWidth,
          buttons: visible.map((b) => { const r = b.getBoundingClientRect(); return { text: b.textContent, h: r.height, left: r.left, right: r.right }; }),
        };
      }, drawerSel);
      assert.ok(layout.font >= 16, `16px text avoids iOS zoom, got ${layout.font}`);
      assert.equal(layout.overflow, false);
      assert.deepEqual(layout.buttons.map((button) => button.text), ["Save", "Discard", "Keep editing"], "the question replaces the header's Save and Cancel");
      for (const button of layout.buttons) {
        assert.ok(button.h >= 43.5 && button.left >= 0 && button.right <= 320.5, `control must fit and be 44px tall: ${JSON.stringify(button)}`);
      }
      await page.locator(".persea-fb__edit-confirm").tap();
      await page.locator(drawerSel).waitFor({ state: "hidden" });
      assert.equal(content((await staged()).files[0]).toString(), "phone edit\n", "Save goes on to close");
      await finish();
    });

    await run("workspace docks the preview away from the chip's pane", async () => {
      await setup({
        workspace: {
          name: "Pair",
          tree: {
            kind: "split", direction: "row", weights: [50, 50],
            children: ["ws01", "ws02"].map((name) => ({ kind: "leaf", session: { realm: "local", server: "private", name }, on_missing: "offer" })),
          },
        },
      });
      const { page, finish } = await openPage({ viewport: { width: 1440, height: 900 } });
      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=Pair`);
      await page.locator(".ws-landing__open").click();
      await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
      const panes = page.locator(".ws-cell");
      const boxes = await Promise.all([0, 1].map((i) => panes.nth(i).boundingBox()));
      for (const [index, side] of [[0, "right"], [1, "left"]]) {
        const pane = panes.nth(boxes[0].x < boxes[1].x ? index : 1 - index);
        await pane.locator(".persea-unified-composer-toggle").click();
        await attach(pane, `pane-${index}.txt`, Buffer.from(`pane ${index}`));
        await pane.locator(chipOpen).click();
        await waitText(page, `${drawerSel} .persea-fb__code`, `pane ${index}`);
        assert.equal(await page.locator(drawerSel).getAttribute("data-side"), side);
        await page.locator(".persea-file-drawer__close").click();
        await page.locator(drawerSel).waitFor({ state: "hidden" });
      }
      await finish();
    });

    await run("unsaved edits outlive in-page navigation, each for its own file", async () => {
      const leaf = (name) => ({ kind: "leaf", session: { realm: "local", server: "private", name }, on_missing: "offer" });
      await setup({ workspace: { name: "Solo", tree: leaf("ws01") } });
      await control({ workspace: { name: "Other", tree: leaf("ws02") } });
      const { page, finish } = await openPage();
      const enter = async (name) => {
        await page.locator(".ws-landing__open").click();
        await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 1);
        assert.match(page.url(), new RegExp(`name=${name}`));
      };
      await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=Solo`);
      await enter("Solo");
      await page.locator(".persea-unified-composer-toggle").click();
      for (const name of ["one", "two"]) await attach(page, `${name}.txt`, Buffer.from(`before ${name}\n`));
      const [one, two] = (await staged()).files.map((file) => file.path);
      const leave = async (name) => {
        await page.evaluate((to) => { window.location.hash = `#name=${to}`; }, name);
        await page.locator(drawerSel).waitFor({ state: "detached" });
        await enter(name);
      };
      const edit = async (filePath, shown) => {
        await clickTerminalPath(page, filePath);
        await waitText(page, `${drawerSel} .persea-fb__code`, shown);
        await page.locator(`${drawerSel} .persea-fb__edit-btn`).click();
        return page.locator(editor);
      };
      await page.locator(chipOpen).nth(0).click();
      await page.locator(`${drawerSel} .persea-fb__edit-btn`).click();
      await page.locator(editor).fill("half done one\n");
      await leave("Other");
      await control({ session: "ws02", writeLive: `\r\n${one}\r\n${two}\r\n` });
      await (await edit(two, "before two")).fill("half done two\n");
      await leave("Solo");
      await control({ session: "ws01", writeLive: `\r\n${one}\r\n${two}\r\n` });
      for (const [filePath, name] of [[one, "one"], [two, "two"]]) {
        const text = await edit(filePath, `before ${name}`);
        assert.equal(await text.inputValue(), `half done ${name}\n`);
        await waitText(page, ".persea-fb__edit-prompt", "Your unsaved changes from before were restored.");
        await page.keyboard.press("Control+s");
        await waitText(page, `${drawerSel} .persea-fb__code`, `half done ${name}`);
      }

      // Somebody saves the very same text before the operator comes back, and
      // then a newer one: the old edit must not return on top of that.
      const rewrite = (text) => control({ stagedRewrite: { path: one, base64: Buffer.from(text).toString("base64") } });
      await (await edit(one, "half done one")).fill("same idea\n");
      await leave("Other");
      await rewrite("same idea\n");
      const settled = await edit(one, "same idea");
      assert.equal(await page.locator(".persea-fb__edit-prompt").isVisible(), false);
      await settled.press("Escape");
      await rewrite("a better idea\n");
      const better = await edit(one, "a better idea");
      assert.equal(await better.inputValue(), "a better idea\n");

      // A save is still waiting for its answer when its view goes away. The
      // operator finds newer text, and types the same words again over that:
      // the late answer is about the first edit, not about this one.
      await better.fill("preferred text\n");
      const saving = await holdAnswer(page, "**/api/session-files?*");
      await page.keyboard.press("Control+s");
      await saving.taken;
      await leave("Solo");
      await rewrite("other version\n");
      const restored = await edit(one, "other version");
      assert.equal(await restored.inputValue(), "preferred text\n");
      await restored.press("Escape");
      await page.locator(".persea-fb__edit-discard").click();
      await waitText(page, `${drawerSel} .persea-fb__code`, "other version");
      await page.locator(`${drawerSel} .persea-fb__edit-btn`).click();
      await page.locator(editor).fill("preferred text\n");
      await leave("Other");
      const heard = page.evaluate(() => new Promise((resolve) => {
        new BroadcastChannel("persea-staged-text-v1").addEventListener("message", () => resolve());
      }));
      saving.release();
      await heard;
      assert.equal(await (await edit(one, "other version")).inputValue(), "preferred text\n");
      await finish();
    });

    await run("standalone /file edits, warns before unload, and updates the chip in the other tab", async () => {
      await setup();
      const terminal = await openPage();
      const { page, finish } = terminal;
      await openTerminal(page);
      await attach(page, "clipboard.txt", Buffer.from("tab one"));
      const [{ path: stagedPath }] = (await staged()).files;
      const tab = await editInTab(terminal, stagedPath, "tab one");
      await tab.locator(editor).pressSequentially("t".repeat(20));
      const warned = tab.waitForEvent("dialog");
      await tab.close({ runBeforeUnload: true });
      const dialog = await warned;
      assert.equal(dialog.type(), "beforeunload");
      await dialog.dismiss();
      await tab.locator(editor).fill("w".repeat(4000));
      await tab.keyboard.press("Control+s");
      await waitText(tab, ".persea-fb__code", "wwww");
      await waitChip(page, "Preview clipboard.txt, 4 KB");
      await tab.close({ runBeforeUnload: true });
      await finish();
    });
  } finally {
    await browser.close();
    await api.dispose();
    await fixture.close();
  }
  if (failed.length > 0) throw new Error(`${failed.length} failed: ${failed.join("; ")}`);
  console.log(`STAGED_ATTACHMENT_BROWSER_PASS ${ENGINE}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
