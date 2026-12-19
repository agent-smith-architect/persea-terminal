"use strict";

// Durable Markdown Notes drawer end-to-end browser gate (Chromium + WebKit).
// Verifies:
//   1. Workspace Notes button & Alt+Shift+F6 -> N shortcut (including while
//      focus is inside the Notes textarea) open the left-docked drawer with
//      zero console/page/CSP errors and zero terminal RESIZE_REQUEST churn.
//   2. SSD-friendly debounced save: burst typing collapses to a SINGLE PUT,
//      saving pure Markdown with selectable path and "Saved" status.
//   3. Custom title inline rename via set_title CAS updates tab without
//      changing disk filename, and Edit <-> Preview renders XSS-safe Markdown.
//   4. External agent append on disk auto-merges cleanly (strict append-only);
//      conflicting mid-document edit triggers the non-destructive conflict bar
//      with [Keep both] preserving both versions.
//   5. Delete moves note to trash and 10s Undo banner restores the exact note.
//   6. Send -> Insert path saves and stages exact absolute path into Composer;
//      cross-realm note refuses cleanly without leaking into another realm.
//   7. Scope-bound tabs isolate workspace tabs, migrate on scratch save, and
//      standalone phone viewport accesses Notes cleanly via the ≡ sheet with
//      >= 16px editor font (no iOS auto-zoom).

const assert = require("node:assert/strict");
const path = require("node:path");
const playwright = require(process.env.PERSEA_PLAYWRIGHT_MODULE || "playwright");
const { startWorkspaceFixture } = require("./workspace_fixture.cjs");

const UI = path.resolve(__dirname, "..");
const ENGINE = process.env.PERSEA_NOTES_ENGINE || "chromium";

async function launch() {
  return playwright[ENGINE].launch({
    headless: true,
    ...(ENGINE === "chromium" ? { executablePath: require("./browser_path.cjs")(), args: ["--no-sandbox"] } : {}),
  });
}

async function main() {
  const fixture = await startWorkspaceFixture(UI, { tls: true, sessions: ["ws01", "ws02"] });
  const browser = await launch();
  const api = await playwright.request.newContext({ baseURL: fixture.origin, ignoreHTTPSErrors: true });
  const controlFixture = async (payload) => {
    const res = await api.post("/__fixture/control", { data: payload });
    assert.equal(res.status(), 200, `fixture control failed: ${res.status()}`);
    return res.json();
  };
  const readFixtureState = async () => {
    const res = await api.get("/__fixture/control");
    assert.equal(res.status(), 200);
    return res.json();
  };
  try {
    await controlFixture({
      reset: true,
      sessions: ["ws01", "ws02"],
      noteRealms: ["local", "other"],
      clearNotes: true,
      seedNote: {
        realm: "local",
        name: "existing.md",
        title: "Initial Plan",
        content: "# Existing\n\nSeeded body.",
      },
      workspace: {
        name: "NotesWS",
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
    await controlFixture({
      seedNote: {
        realm: "other",
        name: "secret.md",
        title: "Other Realm Note",
        content: "# Other Realm\n\nDo not leak path across realms.",
      },
    });

    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      ignoreHTTPSErrors: true,
    });
    const page = await context.newPage();
    const errors = [];
    const cspViolations = [];
    page.on("pageerror", (e) => errors.push(`pageerror: ${e}`));
    page.on("console", (m) => {
      if (m.type() !== "error") return;
      // Steps 5 & 6 intentionally trigger HTTP 412 Precondition Failed CAS conflicts.
      if (/Failed to load resource:.*412\b/.test(m.text())) return;
      errors.push(`console.error: ${m.text()}`);
    });
    await page.addInitScript(() => {
      window.__cspViolations = [];
      document.addEventListener("securitypolicyviolation", (e) => {
        window.__cspViolations.push(`${e.violatedDirective}:${e.blockedURI}`);
      });
    });

    // Open saved workspace cleanly via landing action.
    await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=NotesWS`, { waitUntil: "domcontentloaded" });
    await page.locator(".ws-landing__open").click();
    await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
    await page.waitForSelector(".ws-workspace-notes");

    const beforeState = await readFixtureState();
    const refitsBefore = beforeState.counters.refits;

    // 1. Open Notes drawer via header button while left pane (ws01) is focused:
    //    verify smart opposite-pane auto-dock (RIGHT side!), zero inline [style],
    //    and All Notes library landing (no silent newest-note auto-open!).
    await page.click(".ws-workspace-notes");
    await page.waitForSelector('.persea-notes-drawer[data-open="true"]');
    const drawerSide = await page.getAttribute(".persea-notes-drawer", "data-side");
    assert.equal(drawerSide, "right", "Notes drawer auto-docks on RIGHT when LHS pane is focused");
    const hasInlineStyle = await page.evaluate(() => {
      const aside = document.querySelector(".persea-notes-drawer");
      return aside?.hasAttribute("style") ?? false;
    });
    assert.equal(hasInlineStyle, false, "Notes drawer writes zero inline [style] attributes");

    // Lands on All Notes library view with seeded note immediately selectable.
    await page.waitForSelector('.persea-notes__library:not([hidden])');
    assert.equal(await page.locator(".persea-notes__tab").count(), 0, "Empty scope must not silently auto-open newest note");
    await page.click('.persea-notes__list-item:has-text("Initial Plan")');
    await page.waitForFunction(() => document.querySelector(".persea-notes__tab-label")?.textContent === "Initial Plan");
    assert.equal(await page.inputValue(".persea-notes__editor"), "# Existing\n\nSeeded body.");

    // 1b. Close Notes, focus RHS pane (ws02), reopen Notes -> auto-docks on LEFT!
    //     Then open Files while RHS pane focused -> Files also auto-docks on LEFT and closes same-side Notes!
    await page.click(".persea-notes__close");
    await page.waitForFunction(() => !document.querySelector('.persea-notes-drawer[data-open="true"]'));
    await page.locator(".ws-cell").nth(1).click();
    await page.click(".ws-workspace-notes");
    await page.waitForSelector('.persea-notes-drawer[data-open="true"]');
    assert.equal(await page.getAttribute(".persea-notes-drawer", "data-side"), "left", "Notes drawer auto-docks on LEFT when RHS pane is focused");
    if (await page.locator(".ws-workspace-files").count() > 0) {
      await page.click(".ws-workspace-files");
      await page.waitForSelector('.persea-file-drawer[data-open="true"]');
      assert.equal(await page.getAttribute(".persea-file-drawer", "data-side"), "left", "Files drawer auto-docks on LEFT when RHS pane is focused");
      assert.equal(await page.locator('.persea-notes-drawer[data-open="true"]').count(), 0, "Opening Files on same side closes Notes cleanly");
      await page.click(".persea-file-drawer__close");
      await page.waitForFunction(() => !document.querySelector('.persea-file-drawer[data-open="true"]'));
      await page.click(".ws-workspace-notes");
      await page.waitForSelector('.persea-notes-drawer[data-open="true"]');
    }

    // 2. Burst typing collapses to ONE debounced PUT (SSD wear discipline).
    const stateBeforeBurst = await readFixtureState();
    const putsBefore = stateBeforeBurst.counters.notePuts;
    await page.click(".persea-notes__new");
    await page.waitForFunction(() => document.querySelectorAll(".persea-notes__tab").length === 2);
    const editor = page.locator(".persea-notes__editor");
    await editor.fill("# Architecture\n\nFirst line");
    await page.waitForTimeout(150);
    await editor.fill("# Architecture\n\nFirst line\nSecond line\n<script>window.__xss=1</script>\n\n```mermaid\ngraph TD\n  N1[Notes] --> N2[Mermaid]\n```");
    // Blur triggers immediate save (1 single PUT, not 2!).
    await editor.blur();
    await page.waitForFunction(() => document.querySelector(".persea-notes__status")?.textContent === "Saved");
    const stateAfterBurst = await readFixtureState();
    assert.equal(stateAfterBurst.counters.notePuts - putsBefore, 1, "burst edits collapsed to 1 PUT");

    const newNotePath = (await page.textContent(".persea-notes__path"))?.trim() || "";
    assert.match(newNotePath, /^\/var\/lib\/persea-terminal-notes\/local\/notesws-.*\.md$/);
    const newNoteName = newNotePath.split("/").pop();

    // 3. Inline rename via Overflow -> Rename title updates tab without changing path.
    await page.click(".persea-notes__overflow");
    await page.click('.persea-notes__overflow-popover button:has-text("Rename title")');
    await page.fill(".persea-notes__rename-input", "Sprint Design");
    await page.press(".persea-notes__rename-input", "Enter");
    await page.waitForFunction(() => document.querySelector('.persea-notes__tab[data-active="true"] .persea-notes__tab-label')?.textContent === "Sprint Design");
    assert.equal((await page.textContent(".persea-notes__path"))?.trim(), newNotePath, "rename preserves path");

    // 4. Preview renders Markdown safely with <script> inert as text AND renders Mermaid diagrams via blob: img!
    await page.click(".persea-notes__preview-toggle");
    await page.waitForSelector(".persea-notes__preview:not([hidden])");
    await page.waitForSelector(".persea-notes__preview .persea-mermaid .persea-mermaid__img", { timeout: 15_000 });
    const previewHtmlCheck = await page.evaluate(async () => {
      const img = document.querySelector(".persea-notes__preview .persea-mermaid__img");
      if (img && !img.complete) {
        await new Promise((res) => { img.onload = res; img.onerror = res; });
      }
      return {
        h1: document.querySelector(".persea-notes__preview h1")?.textContent,
        scriptCount: document.querySelectorAll(".persea-notes__preview script").length,
        xss: Boolean(window.__xss),
        mermaidOk: Boolean(img && img.src.startsWith("blob:") && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0),
      };
    });
    assert.equal(previewHtmlCheck.h1, "Architecture");
    assert.equal(previewHtmlCheck.scriptCount, 0);
    assert.equal(previewHtmlCheck.xss, false);
    assert.equal(previewHtmlCheck.mermaidOk, true, "Notes Preview must render Mermaid diagram via blob: img");
    await page.click(".persea-notes__preview-toggle");

    // 5. Strict append-only merge when agent appends to disk while user appends locally.
    const currentText = await editor.inputValue();
    await controlFixture({
      seedNote: {
        realm: "local",
        name: newNoteName,
        title: "Sprint Design",
        content: `${currentText}\n- Agent finding 1`,
      },
    });
    await editor.fill(`${currentText}\n- Operator note 2`);
    await editor.blur();
    await page.waitForFunction(() => document.querySelector(".persea-notes__status")?.textContent === "Merged remote append");
    const mergedVal = await editor.inputValue();
    assert.ok(mergedVal.includes("- Agent finding 1") && mergedVal.includes("- Operator note 2"), `merged missing lines: ${mergedVal}`);

    // 6. Conflicting mid-document edit triggers conflict bar, and [Keep both] preserves both!
    await controlFixture({
      seedNote: {
        realm: "local",
        name: newNoteName,
        title: "Sprint Design",
        content: "# Completely Rewritten By Agent\n\nAgent version.",
      },
    });
    await editor.fill("# Operator Divergent Rewrite\n\nOperator version.");
    await editor.blur();
    await page.waitForSelector(".persea-notes__conflict:not([hidden])");
    await page.click('.persea-notes__conflict button:has-text("Keep both")');
    await page.waitForFunction(() => document.querySelectorAll(".persea-notes__tab").length === 3);
    assert.equal(await editor.inputValue(), "# Operator Divergent Rewrite\n\nOperator version.");

    // 7. Send -> Insert path stages absolute path into terminal Composer!
    await page.click(".persea-notes__send");
    await page.click('.persea-notes__send-popover button:has-text("Insert path into Composer")');
    await page.waitForSelector(".ws-cell .attachment-page__composer:not([hidden]) textarea");
    const composerVal = await page.inputValue(".ws-cell .attachment-page__composer:not([hidden]) textarea");
    assert.match(composerVal, /^\/var\/lib\/persea-terminal-notes\/local\/notesws-.*\.md$/);

    // 7b. Cross-realm Send -> Insert path refuses cleanly without leaking into "local" Composer.
    await page.click(".persea-notes__all");
    await page.waitForSelector(".persea-notes__realm-select");
    await page.selectOption(".persea-notes__realm-select", "other");
    await page.waitForSelector('.persea-notes__list-item:has-text("Other Realm Note")');
    await page.click('.persea-notes__list-item:has-text("Other Realm Note")');
    await page.waitForFunction(() => (document.querySelector(".persea-notes__path")?.textContent || "").includes("/other/secret.md"));
    await page.click(".persea-notes__send");
    await page.click('.persea-notes__send-popover button:has-text("Insert path into Composer")');
    await page.waitForFunction(() => document.querySelector(".persea-notes__status")?.textContent === "Cross-realm send blocked");
    assert.equal(await page.inputValue(".ws-cell .attachment-page__composer:not([hidden]) textarea"), composerVal, "cross-realm send must not modify local Composer");
    // Switch back to the local note tab for subsequent tests.
    await page.click('.persea-notes__tab:has-text("Sprint Design")');
    await page.waitForFunction(() => (document.querySelector(".persea-notes__path")?.textContent || "").includes("/local/"));

    // 7c. Keepalive visibilitychange hidden/visible round-trip: zero duplication on subsequent edit!
    await page.click(".persea-notes__new");
    const putsBeforeHide = (await readFixtureState()).counters.notePuts;
    await editor.fill("hello world");
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.waitForFunction(() => document.querySelector(".persea-notes__status")?.textContent === "Saved");
    assert.equal((await readFixtureState()).counters.notePuts - putsBeforeHide, 1, "visibilitychange hidden triggers keepalive PUT");
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await editor.fill("hello world more");
    await editor.blur();
    await page.waitForFunction(() => document.querySelector(".persea-notes__status")?.textContent === "Saved");
    assert.equal(await editor.inputValue(), "hello world more", "post-keepalive edit must not duplicate text");

    // 7d. Notes Image Attach & Preview: attach PNG via hidden file input, verify
    //     deterministic `![image](assets/<32hex>.png)` inserted immediately,
    //     Preview renders `<img class="persea-md-img" src="/api/notes/asset?...">`
    //     with zero CSP errors, click toggles fit/full zoom, second identical attach
    //     deduplicates cleanly, and Send -> Insert text rewrites assets/ to absolute path!
    {
      const tinyPng = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      );
      await page.click(".persea-notes__new");
      await page.setInputFiles(".persea-notes__file-input", {
        name: "screenshot.png",
        mimeType: "image/png",
        buffer: tinyPng,
      });
      await page.waitForFunction(() => (document.querySelector(".persea-notes__status")?.textContent || "").includes("Image attached"));
      const mdWithImg = await editor.inputValue();
      const relMatch = mdWithImg.match(/!\[image\]\((assets\/[0-9a-f]{32}\.png)\)/);
      assert.ok(relMatch, `expected deterministic Markdown image link, got: ${mdWithImg}`);

      // Preview renders `<img class="persea-md-img">` with naturalWidth > 0 & click zoom toggle.
      await page.click(".persea-notes__preview-toggle");
      await page.waitForSelector(".persea-notes__preview .persea-md-img");
      const imgCheck = await page.evaluate(async () => {
        const img = document.querySelector(".persea-notes__preview .persea-md-img");
        if (img && !img.complete) {
          await new Promise((res) => { img.onload = res; img.onerror = res; });
        }
        return {
          src: img?.getAttribute("src") || "",
          complete: Boolean(img?.complete),
          w: img?.naturalWidth || 0,
          h: img?.naturalHeight || 0,
        };
      });
      assert.ok(imgCheck.src.startsWith("/api/notes/asset?realm=local&name="), `unexpected img src: ${imgCheck.src}`);
      assert.equal(imgCheck.complete && imgCheck.w === 1 && imgCheck.h === 1, true, `image failed to load: ${JSON.stringify(imgCheck)}`);
      await page.click(".persea-notes__preview .persea-md-img");
      assert.equal(await page.getAttribute(".persea-notes__preview .persea-md-img", "data-zoom"), "full");
      await page.click(".persea-notes__preview .persea-md-img");
      assert.equal(await page.getAttribute(".persea-notes__preview .persea-md-img", "data-zoom"), "");
      await page.click(".persea-notes__preview-toggle");

      // Send -> Insert text into Composer rewrites relative assets/ to absolute notes_dir path!
      await page.click(".persea-notes__send");
      await page.click('.persea-notes__send-popover button:has-text("Insert text into Composer")');
      await page.waitForFunction((assetRel) => {
        const val = document.querySelector(".ws-cell .attachment-page__composer:not([hidden]) textarea")?.value || "";
        return val.includes(`/var/lib/persea-terminal-notes/local/${assetRel}`);
      }, relMatch[1]);

      // 7e. Regression (P1 #2): attach 3 images, close drawer immediately, focus terminal ->
      //     ZERO text is ever typed into the terminal, and reopening Notes shows all 3 links!
      const png2 = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mP8z8BQzwAEjDAGACdaAz/t0y5kAAAAAElFTkSuQmCC",
        "base64",
      );
      const png3 = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "base64",
      );
      await page.click(".persea-notes__new");
      const composerBeforeClose = await page.inputValue(".ws-cell .attachment-page__composer:not([hidden]) textarea");
      await page.setInputFiles(".persea-notes__file-input", [
        { name: "one.png", mimeType: "image/png", buffer: tinyPng },
        { name: "two.png", mimeType: "image/png", buffer: png2 },
        { name: "three.png", mimeType: "image/png", buffer: png3 },
      ]);
      // Close drawer immediately and focus Composer textarea to simulate user typing in terminal/composer!
      await page.click(".persea-notes__close");
      await page.locator(".ws-cell .attachment-page__composer:not([hidden]) textarea").first().focus();
      await page.waitForTimeout(300);
      assert.equal(
        await page.inputValue(".ws-cell .attachment-page__composer:not([hidden]) textarea"),
        composerBeforeClose,
        "delayed image insert must NEVER leak text into a focused terminal/composer textarea",
      );
      await page.click(".ws-workspace-notes");
      await page.waitForSelector('.persea-notes-drawer[data-open="true"]');
      await page.waitForFunction(() => {
        const val = document.querySelector(".persea-notes__editor")?.value || "";
        return (val.match(/!\[image\]\(assets\/[0-9a-f]{32}\.png\)/g) || []).length === 3;
      });
    }

    // 8. Editor typography controls (Mono <-> Prose, A+, Wrap) update cleanly via nonced stylesheet.
    await page.click(".persea-notes__overflow");
    await page.click('.persea-notes__overflow-popover button:has-text("Prose")');
    await page.click('.persea-notes__overflow-popover button:has-text("A+")');
    const editorPrefsCheck = await page.evaluate(() => {
      const ed = document.querySelector(".persea-notes__editor");
      return {
        font: ed?.dataset.font,
        spellcheck: ed?.spellcheck,
        size: ed ? Number.parseFloat(getComputedStyle(ed).fontSize) : 0,
        hasInlineStyle: ed?.hasAttribute("style") ?? false,
      };
    });
    assert.equal(editorPrefsCheck.font, "prose");
    assert.equal(editorPrefsCheck.spellcheck, true);
    assert.equal(editorPrefsCheck.size, 15);
    assert.equal(editorPrefsCheck.hasInlineStyle, false);
    await page.click(".persea-notes__overflow");

    // 9. Delete + 10s Undo restores the note cleanly!
    const countBeforeDel = await page.locator(".persea-notes__tab").count();
    await page.click(".persea-notes__overflow");
    await page.click('.persea-notes__overflow-popover button:has-text("Delete note")');
    await page.waitForSelector(".persea-notes__undo:not([hidden])");
    assert.equal(await page.locator(".persea-notes__tab").count(), countBeforeDel - 1);
    await page.click('.persea-notes__undo button:has-text("Undo")');
    await page.waitForFunction((expected) => document.querySelectorAll(".persea-notes__tab").length === expected, countBeforeDel);

    // 9. Alt+Shift+F6 then N toggles Notes closed even while focus is inside the Notes textarea!
    await editor.focus();
    await page.keyboard.press("Alt+Shift+F6");
    await page.keyboard.press("n");
    await page.waitForFunction(() => !document.querySelector('.persea-notes-drawer[data-open="true"]'));

    // Terminal layout geometry stayed completely undisturbed (zero RESIZE_REQUEST churn).
    const afterState = await readFixtureState();
    assert.equal(afterState.counters.refits, refitsBefore, "Notes drawer never disturbed terminal refits");

    // 10. Standalone mobile phone viewport: Notes accessible from ≡ sheet with >=16px editor font,
    //     zero console/page errors, and zero CSP violations.
    const phoneCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      ignoreHTTPSErrors: true,
    });
    const phonePage = await phoneCtx.newPage();
    phonePage.on("pageerror", (e) => errors.push(`phone pageerror: ${e}`));
    phonePage.on("console", (m) => {
      if (m.type() !== "error") return;
      errors.push(`phone console.error: ${m.text()}`);
    });
    await phonePage.addInitScript(() => {
      window.__cspViolations = [];
      document.addEventListener("securitypolicyviolation", (e) => {
        window.__cspViolations.push(`phone:${e.violatedDirective}:${e.blockedURI}`);
      });
    });
    await phonePage.goto(`${fixture.origin}/`, { waitUntil: "domcontentloaded" });
    await phonePage.locator(".session-open-action").first().waitFor({ state: "visible" });
    await phonePage.locator(".session-open-action").first().click();
    await phonePage.waitForFunction(() =>
      window.location.pathname === "/terminal"
      && (document.querySelector(".xterm-rows")?.textContent ?? "").includes("fixture"),
    );
    await phonePage.waitForSelector(".persea-unified-toolbar .persea-unified-quick-actions");
    await phonePage.click(".persea-unified-toolbar .persea-unified-quick-actions");
    await phonePage.locator(".persea-unified-sheet:not([hidden]) .persea-unified-sheet__notes").waitFor({ state: "visible" });
    await phonePage.locator(".persea-unified-sheet__notes").click();
    await phonePage.waitForSelector('.persea-notes-drawer[data-open="true"]');
    // Phone opens cleanly on All Notes library showing desktop notes without popping the keyboard!
    await phonePage.waitForSelector('.persea-notes__library:not([hidden])');
    await phonePage.waitForSelector('.persea-notes__list-item:has-text("Sprint Design")');
    const phoneActiveTag = await phonePage.evaluate(() => document.activeElement?.tagName || "");
    assert.notEqual(phoneActiveTag, "TEXTAREA", "Phone library landing must not auto-focus editor textarea (prevents unwanted keyboard pop)");
    await phonePage.click('.persea-notes__list-item:has-text("Sprint Design")');
    await phonePage.waitForSelector('.persea-notes__editor:not([hidden])');
    const phoneFontPx = await phonePage.evaluate(() => {
      const ed = document.querySelector(".persea-notes__editor");
      return ed ? Number.parseFloat(getComputedStyle(ed).fontSize) : 0;
    });
    assert.ok(phoneFontPx >= 16, `phone editor font must be >=16px to prevent iOS zoom, got ${phoneFontPx}`);
    const phoneViolations = await phonePage.evaluate(() => window.__cspViolations || []);
    cspViolations.push(...phoneViolations);
    await phoneCtx.close();

    const violations = await page.evaluate(() => window.__cspViolations || []);
    cspViolations.push(...violations);
    assert.deepEqual(cspViolations, [], `CSP violations: ${cspViolations.join(", ")}`);
    assert.deepEqual(errors, [], `Console/page errors: ${errors.join("\n")}`);

    await context.close();

    await verifyPanelAutoShift(browser, fixture, controlFixture, readFixtureState, errors, cspViolations);

    assert.deepEqual(cspViolations, [], `CSP violations: ${cspViolations.join(", ")}`);
    assert.deepEqual(errors, [], `Console/page errors: ${errors.join("\n")}`);

    console.log(`Notes browser gate (${ENGINE}): PASS`);
  } finally {
    await api.dispose();
    await browser.close();
    await fixture.close();
  }
}

async function waitPanelSettled(page, selector) {
  await page.waitForFunction((sel) => {
    const el = document.querySelector(sel);
    if (!el) return false;
    return getComputedStyle(el).transform === "none" && el.getAnimations().length === 0;
  }, selector, { timeout: 5000 });
}

async function verifyPanelAutoShift(browser, fixture, controlFixture, readFixtureState, errors, cspViolations) {
  const now = new Date().toISOString();
  const sampleTs = "export function greet(name: string): string {\n  return `hi ${name}`;\n}\n";
  await controlFixture({
    reset: true,
    sessions: ["ws01", "ws02"],
    fileBrowserRealms: ["local"],
    noteRealms: ["local"],
    canCreateEphemeral: true,
    clearNotes: true,
    seedNote: {
      realm: "local",
      name: "shift.md",
      title: "Shift Note",
      content: "# Shift Note\n\nBody.",
    },
    fileBrowserData: {
      local: {
        roots: [{ label: "repo", path: "/srv/repo" }],
        entries: {
          "/srv/repo": {
            stat: { root_label: "repo", root_path: "/srv/repo", path: "/srv/repo", rel_path: "", name: "repo", kind: "dir", size: 0, mod_time: now },
            list: {
              root_label: "repo",
              root_path: "/srv/repo",
              path: "/srv/repo",
              parent_path: "",
              truncated: false,
              entries: [
                { name: "src", path: "/srv/repo/src", kind: "dir", size: 0, mod_time: now },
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
                { name: "app.ts", path: "/srv/repo/src/app.ts", kind: "file", size: sampleTs.length, mod_time: now },
              ],
            },
          },
          "/srv/repo/src/app.ts": {
            stat: { root_label: "repo", root_path: "/srv/repo", path: "/srv/repo/src/app.ts", rel_path: "src/app.ts", name: "app.ts", kind: "file", size: sampleTs.length, mod_time: now, sniffed_mime: "text/plain; charset=utf-8", is_binary: false },
            content: sampleTs,
          },
        },
      },
    },
    workspace: {
      name: "ShiftWS",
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

  // --- Context A: reducedMotion: "no-preference" ---
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    reducedMotion: "no-preference",
    ignoreHTTPSErrors: true,
  });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`autoshift pageerror: ${e}`));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`autoshift console.error: ${m.text()}`);
  });
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (e) => {
      window.__cspViolations.push(`autoshift:${e.violatedDirective}:${e.blockedURI}`);
    });
  });

  await page.goto(`${fixture.origin}/workspace?engine=unified-dev#name=ShiftWS`, { waitUntil: "domcontentloaded" });
  await page.evaluate(() => {
    localStorage.setItem("persea-file-drawer-prefs-v1", JSON.stringify({ widthPct: 50, side: "right", userChoseSide: false }));
    localStorage.setItem("persea-notes-drawer-prefs-v1", JSON.stringify({ widthPct: 45, side: "right", userChoseSide: false }));
    localStorage.setItem("persea-quick-shell-prefs-v1", JSON.stringify({ dock: "right", rightPct: 52, bottomPct: 42 }));
  });
  await page.locator(".ws-landing__open").click();
  await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
  await page.waitForSelector(".ws-workspace-files");
  await page.waitForSelector(".ws-workspace-notes");
  await page.waitForSelector(".ws-workspace-quick-shell");

  const paneResizes = (s) => (s.attachments || [])
    .filter((a) => a.session === "ws01" || a.session === "ws02")
    .reduce((n, a) => n + (a.resizes || 0), 0);

  const headerHeightBaseline = await page.evaluate(() => Math.round(document.querySelector(".ws-workspace-header")?.getBoundingClientRect().height ?? 0));
  assert.equal(headerHeightBaseline, 36, `Expected 36px baseline header height, got ${headerHeightBaseline}`);
  const stateAtStart = await readFixtureState();
  const refitsAtStart = stateAtStart.counters.refits;
  const paneResizesAtStart = paneResizes(stateAtStart);

  // Helper to click Quick Shell dock button whether inline or inside Layout popover.
  const clickQsDock = async (dock) => {
    const inlineBtn = page.locator(`.persea-quick-shell__docks .persea-quick-shell__btn--dock[data-dock-target="${dock}"]`);
    if (await inlineBtn.isVisible().catch(() => false)) {
      await inlineBtn.click();
      return;
    }
    await page.locator(".persea-quick-shell__btn--layout").click();
    const menuBtn = page.locator(`.persea-quick-shell__layout-menu .persea-quick-shell__btn--dock[data-dock-target="${dock}"]`);
    await menuBtn.waitFor({ state: "visible", timeout: 3000 });
    await menuBtn.click();
  };

  // Focus left pane (ws01) so opening Files lands on right.
  await page.locator(".ws-cell").nth(0).click();
  await page.waitForFunction(() => document.querySelectorAll(".ws-cell")[0]?.dataset.wsDesignated === "true");

  // Scenario 10: Alt+Shift+F6, F opens Files; inline pane pills appear with constant 36px header height.
  await page.keyboard.press("Alt+Shift+F6");
  await page.keyboard.press("f");
  await page.waitForSelector('.persea-file-drawer[data-open="true"]');
  assert.equal(await page.getAttribute(".persea-file-drawer", "data-side"), "right", "Files opens on right when left pane is designated");
  // Scenario 8a: With no-preference, opening animation runs and settles to transform: none.
  const openAnimCount = await page.evaluate(() => document.querySelector(".persea-file-drawer")?.getAnimations().length ?? 0);
  assert.ok(openAnimCount >= 1, `Expected slide-in animation with reducedMotion=no-preference, got ${openAnimCount}`);
  await waitPanelSettled(page, ".persea-file-drawer");

  // Regression guard: ending a resize drag must NOT restart the slide-in animation (no opacity blink).
  const handleBox = await page.locator(".persea-file-drawer .persea-docked-drawer__resize").boundingBox();
  assert.ok(handleBox, "Expected visible resize handle on Files drawer");
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(handleBox.x - 40, handleBox.y + handleBox.height / 2);
  await page.mouse.up();
  const animsAfterDrag = await page.evaluate(() => document.querySelector(".persea-file-drawer")?.getAnimations().length ?? 0);
  assert.equal(animsAfterDrag, 0, `Ending a resize drag must not restart slide-in animation, got ${animsAfterDrag}`);

  const inlineStateOpen = await page.evaluate(() => ({
    mode: document.querySelector(".ws-pane-picker")?.getAttribute("data-ws-picker-mode"),
    panelPills: document.querySelector(".ws-workspace-header")?.dataset.wsPanelPills,
    height: Math.round(document.querySelector(".ws-workspace-header")?.getBoundingClientRect().height ?? 0),
  }));
  assert.equal(inlineStateOpen.mode, "inline", "Inline pane pills must appear while Files side panel is open");
  assert.equal(inlineStateOpen.panelPills, "true", "Header must mark data-ws-panel-pills=true");
  assert.equal(inlineStateOpen.height, headerHeightBaseline, "Header height must stay unchanged with inline pills");

  // Scenario 1: Click right pane pill -> Files shifts to left; stored side stays "right".
  await page.locator(".ws-pane-picker button.ws-pane-pill").nth(1).click();
  assert.equal(await page.getAttribute(".persea-file-drawer", "data-side"), "left", "Selecting right pane pill must shift Files to left");
  const storedFilesAfterShift = await page.evaluate(() => JSON.parse(localStorage.getItem("persea-file-drawer-prefs-v1") || "{}").side);
  assert.equal(storedFilesAfterShift, "right", "Auto-shift must not overwrite stored Files side");
  await waitPanelSettled(page, ".persea-file-drawer");

  // Scenario 9: Escape from drawer after switching panes lands on LAST pane used (ws02, index 1).
  await page.locator(".persea-file-drawer .persea-fb__body").focus();
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector('.persea-file-drawer[data-open="true"]'));
  const focusedPaneAfterEsc = await page.evaluate(() => {
    const active = document.activeElement;
    const cells = Array.from(document.querySelectorAll(".ws-cell"));
    return cells.findIndex((c) => active && c.contains(active));
  });
  assert.equal(focusedPaneAfterEsc, 1, `Escape from drawer after switching panes must restore focus to last pane used (1), got ${focusedPaneAfterEsc}`);
  const headerAfterClose = await page.evaluate(() => ({
    mode: document.querySelector(".ws-pane-picker")?.getAttribute("data-ws-picker-mode"),
    panelPills: document.querySelector(".ws-workspace-header")?.dataset.wsPanelPills,
    height: Math.round(document.querySelector(".ws-workspace-header")?.getBoundingClientRect().height ?? 0),
  }));
  assert.equal(headerAfterClose.mode, null, "Inline pane pills must hide after closing last covering panel");
  assert.equal(headerAfterClose.panelPills, undefined, "data-ws-panel-pills must clear after closing panel");
  assert.equal(headerAfterClose.height, headerHeightBaseline, "Header height must stay unchanged after closing panel");

  // Scenario 10b: Alt+Shift+F6, F opens Files (now on left since ws02 is designated), then toggles it closed.
  await page.keyboard.press("Alt+Shift+F6");
  await page.keyboard.press("f");
  await page.waitForSelector('.persea-file-drawer[data-open="true"]');
  await page.locator(".persea-file-drawer .persea-fb__body").focus();
  await page.keyboard.press("Alt+Shift+F6");
  await page.keyboard.press("f");
  await page.waitForFunction(() => !document.querySelector('.persea-file-drawer[data-open="true"]'));

  // Scenario 3: Explicit ⇄ onto designated pane stays on click-in; pick other pane then pick back -> moves.
  await page.locator(".ws-cell").nth(0).click();
  await page.waitForFunction(() => document.querySelectorAll(".ws-cell")[0]?.dataset.wsDesignated === "true");
  await page.click(".ws-workspace-files");
  await page.waitForSelector('.persea-file-drawer[data-open="true"]');
  assert.equal(await page.getAttribute(".persea-file-drawer", "data-side"), "right");
  await page.click(".persea-file-drawer__flip");
  assert.equal(await page.getAttribute(".persea-file-drawer", "data-side"), "left", "Explicit flip puts Files on left over designated ws01");
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("persea-file-drawer-prefs-v1") || "{}").side), "left");
  await waitPanelSettled(page, ".persea-file-drawer");
  // Scenario 2a: Focusing back into already-designated left terminal (covered by Files) must NOT move Files.
  await page.locator(".ws-cell").nth(0).locator(".xterm-helper-textarea").focus();
  assert.equal(await page.evaluate(() => document.querySelectorAll(".ws-cell")[0]?.contains(document.activeElement) ?? false), true);
  assert.equal(await page.getAttribute(".persea-file-drawer", "data-side"), "left", "Focusing already-designated pane must not shift Files");
  // Scenario 2b: Escape from header must NOT move Files.
  await page.keyboard.press("Alt+Shift+F6");
  await page.keyboard.press("Escape");
  assert.equal(await page.getAttribute(".persea-file-drawer", "data-side"), "left", "Escape from header must not shift Files");
  // Pick other pane (right, ws02), then pick back (left, ws01) -> moves to right while stored stays "left".
  await page.locator(".ws-pane-picker button.ws-pane-pill").nth(1).click();
  assert.equal(await page.getAttribute(".persea-file-drawer", "data-side"), "left");
  await page.locator(".ws-pane-picker button.ws-pane-pill").nth(0).click();
  assert.equal(await page.getAttribute(".persea-file-drawer", "data-side"), "right", "Picking back ws01 after ws02 shifts Files to right");
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("persea-file-drawer-prefs-v1") || "{}").side), "left", "Stored Files side remains explicit 'left'");
  await waitPanelSettled(page, ".persea-file-drawer");

  // Scenario 4: Files left + Notes right -> picking covered pane moves nothing; ⇄ swaps them and BOTH stay open!
  await page.click(".persea-file-drawer__flip");
  await page.waitForFunction(() => document.querySelector(".persea-file-drawer")?.getAttribute("data-side") === "left");
  await waitPanelSettled(page, ".persea-file-drawer");
  await page.click(".ws-workspace-notes");
  await page.waitForSelector('.persea-notes-drawer[data-open="true"]');
  assert.equal(await page.getAttribute(".persea-notes-drawer", "data-side"), "right", "Notes opens on free right edge beside Files");
  await waitPanelSettled(page, ".persea-notes-drawer");
  await page.locator(".ws-pane-picker button.ws-pane-pill").nth(1).click();
  assert.equal(await page.getAttribute(".persea-file-drawer", "data-side"), "left", "With 2 side panels open, picking covered pane moves nothing (Files)");
  assert.equal(await page.getAttribute(".persea-notes-drawer", "data-side"), "right", "With 2 side panels open, picking covered pane moves nothing (Notes)");
  await page.click(".persea-file-drawer__flip");
  assert.equal(await page.getAttribute(".persea-file-drawer", "data-side"), "right", "Files flip moves Files right");
  assert.equal(await page.getAttribute(".persea-notes-drawer", "data-side"), "left", "Files flip swaps Notes left");
  assert.equal(await page.locator('.persea-file-drawer[data-open="true"]').count(), 1, "Files stays open after swap");
  assert.equal(await page.locator('.persea-notes-drawer[data-open="true"]').count(), 1, "Notes stays open after swap");
  await waitPanelSettled(page, ".persea-file-drawer");
  await waitPanelSettled(page, ".persea-notes-drawer");
  await page.click(".persea-notes__flip");
  assert.equal(await page.getAttribute(".persea-notes-drawer", "data-side"), "right", "Notes flip moves Notes right");
  assert.equal(await page.getAttribute(".persea-file-drawer", "data-side"), "left", "Notes flip swaps Files left");
  assert.equal(await page.locator('.persea-file-drawer[data-open="true"]').count(), 1, "Files stays open after Notes swap");
  assert.equal(await page.locator('.persea-notes-drawer[data-open="true"]').count(), 1, "Notes stays open after Notes swap");
  await page.click(".persea-notes__close");
  await page.waitForFunction(() => !document.querySelector('.persea-notes-drawer[data-open="true"]'));

  // Scenario 7a: Zero RESIZE_REQUEST frames and zero refits across Files/Notes shifts, swaps, and inline pills.
  const stateAfterDrawers = await readFixtureState();
  assert.equal(stateAfterDrawers.counters.refits, refitsAtStart, "Shifts, swaps, and inline pills must emit zero refits");
  assert.equal(paneResizes(stateAfterDrawers), paneResizesAtStart, "Shifts, swaps, and inline pills must emit zero pane RESIZE_REQUEST frames");

  // Scenario 2c: With Files on left (sole side panel) and ws01 (left) designated,
  // opening Quick Shell places it on right (opposite ws01); closing Quick Shell must NOT shift Files.
  await page.locator(".ws-pane-picker button.ws-pane-pill").nth(0).click();
  assert.equal(await page.getAttribute(".persea-file-drawer", "data-side"), "right", "Selecting ws01 shifts Files to right");
  await page.click(".persea-file-drawer__flip");
  await page.waitForFunction(() => document.querySelector(".persea-file-drawer")?.getAttribute("data-side") === "left");
  await waitPanelSettled(page, ".persea-file-drawer");
  await page.click(".ws-workspace-quick-shell");
  await page.waitForSelector('.persea-quick-shell[data-open="true"]');
  await page.waitForFunction(() => document.querySelector(".persea-quick-shell .xterm-rows")?.textContent?.includes("quick-shell"));
  assert.equal(await page.getAttribute(".persea-quick-shell", "data-dock"), "right", "Quick Shell opens on right opposite ws01 and beside Files");
  assert.equal(await page.getAttribute(".persea-file-drawer", "data-open"), "true", "Files stays open on left when Quick Shell opens on right");
  assert.equal(await page.getAttribute(".persea-file-drawer", "data-side"), "left");
  await page.locator(".ws-workspace-quick-shell").click();
  await page.waitForFunction(() => !document.querySelector('.persea-quick-shell[data-open="true"]'));
  assert.equal(await page.getAttribute(".persea-file-drawer", "data-open"), "true", "Files remains open after closing Quick Shell");
  assert.equal(await page.getAttribute(".persea-file-drawer", "data-side"), "left", "Closing Quick Shell must not shift Files");
  await page.click(".persea-file-drawer__close");
  await page.waitForFunction(() => !document.querySelector('.persea-file-drawer[data-open="true"]'));

  // Record refits and pane RESIZE_REQUEST frames after Quick Shell has been created and attached once.
  const stateAfterQsInit = await readFixtureState();
  const refitsAfterQsInit = stateAfterQsInit.counters.refits;
  const paneResizesAfterQsInit = paneResizes(stateAfterQsInit);

  // Scenario 5: Quick Shell right -> pick right pane -> shifts left, stored dock stays "right". Bottom never moves.
  assert.equal(await page.evaluate(() => document.querySelector(".ws-workspace-header")?.dataset.wsPanelPills), undefined, "data-ws-panel-pills must be absent when no covering panel is open");
  await page.locator(".ws-cell").nth(0).click();
  await page.waitForFunction(() => document.querySelectorAll(".ws-cell")[0]?.dataset.wsDesignated === "true");
  await page.click(".ws-workspace-quick-shell");
  await page.waitForSelector('.persea-quick-shell[data-open="true"]');
  await clickQsDock("right");
  assert.equal(await page.getAttribute(".persea-quick-shell", "data-dock"), "right");
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("persea-quick-shell-prefs-v1") || "{}").dock), "right");
  await waitPanelSettled(page, ".persea-quick-shell");
  await page.locator(".ws-pane-picker button.ws-pane-pill").nth(1).click();
  assert.equal(await page.getAttribute(".persea-quick-shell", "data-dock"), "left", "Picking right pane shifts Quick Shell left");
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("persea-quick-shell-prefs-v1") || "{}").dock), "right", "Auto-shift must not overwrite stored Quick Shell dock");
  await waitPanelSettled(page, ".persea-quick-shell");
  await clickQsDock("bottom");
  assert.equal(await page.getAttribute(".persea-quick-shell", "data-dock"), "bottom");
  assert.equal(await page.evaluate(() => document.querySelector(".ws-workspace-header")?.dataset.wsPanelPills), undefined, "Bottom Quick Shell must not trigger inline pane pills");
  await page.locator(".ws-cell").nth(0).click();
  await page.locator(".ws-cell").nth(1).click();
  assert.equal(await page.getAttribute(".persea-quick-shell", "data-dock"), "bottom", "Bottom Quick Shell must never shift when switching panes");

  // Scenario 6: Quick Shell right (while left pane ws01 designated) -> open file link inside Quick Shell
  // opens Files on LEFT and keeps Quick Shell open on RIGHT.
  await page.locator(".ws-cell").nth(0).click();
  await page.waitForFunction(() => document.querySelectorAll(".ws-cell")[0]?.dataset.wsDesignated === "true");
  await clickQsDock("right");
  await waitPanelSettled(page, ".persea-quick-shell");
  const ephemName = (await readFixtureState()).ephemeralShells[0].name;
  await controlFixture({ session: ephemName, writeLive: "open /srv/repo/src/app.ts:2 now\r\n" });
  await page.waitForFunction(() => document.querySelector(".persea-quick-shell .xterm-rows")?.textContent?.includes("/srv/repo/src/app.ts:2"));
  const qsLinkPt = await page.evaluate(() => {
    const rows = [...document.querySelectorAll(".persea-quick-shell .xterm-rows > div")];
    const rowEl = rows.find((el) => (el.textContent || "").includes("/srv/repo/src/app.ts:2"));
    if (!rowEl) return null;
    const target = "/srv/repo/src/app.ts:2";
    const walker = document.createTreeWalker(rowEl, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const idx = (node.nodeValue || "").indexOf(target);
      if (idx >= 0) {
        const range = document.createRange();
        range.setStart(node, idx + 4);
        range.setEnd(node, idx + 8);
        const rect = range.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        }
      }
    }
    const geo = document.querySelector(".persea-quick-shell .persea-unified-geometry")?.textContent || "";
    const m = geo.match(/(\d+)[x×](\d+)/);
    const cols = m ? Number(m[1]) : 80;
    const screen = document.querySelector(".persea-quick-shell .xterm-screen")?.getBoundingClientRect() ?? rowEl.getBoundingClientRect();
    const cellW = screen.width / cols;
    const r = rowEl.getBoundingClientRect();
    const idx = (rowEl.textContent || "").indexOf(target);
    return { x: r.left + (idx + 6) * cellW, y: r.top + r.height / 2 };
  });
  assert.ok(qsLinkPt, "Expected printed Unix path inside Quick Shell xterm");
  await page.keyboard.down("Control");
  await page.mouse.move(qsLinkPt.x, qsLinkPt.y);
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up("Control");
  await page.waitForSelector('.persea-file-drawer[data-open="true"]');
  assert.equal(await page.getAttribute(".persea-file-drawer", "data-side"), "left", "File opened from right-docked Quick Shell must open on left");
  assert.equal(await page.getAttribute(".persea-quick-shell", "data-open"), "true", "Right-docked Quick Shell must stay open when Files opens on left");
  assert.equal(await page.getAttribute(".persea-quick-shell", "data-dock"), "right", "Quick Shell stays on right");

  // Scenario 7b: Zero RESIZE_REQUEST frames and zero refits on workspace panes across Quick Shell auto-shift and file open.
  const stateAfterQsShift = await readFixtureState();
  assert.equal(stateAfterQsShift.counters.refits, refitsAfterQsInit, "Quick Shell shift/dock changes and Files open must emit zero refits");
  assert.equal(paneResizes(stateAfterQsShift), paneResizesAfterQsInit, "Quick Shell shift/dock changes and Files open must emit zero pane RESIZE_REQUEST frames");

  const aViolations = await page.evaluate(() => window.__cspViolations || []);
  cspViolations.push(...aViolations);
  await ctx.close();

  // --- Context B: reducedMotion: "reduce" -> zero animations ---
  const rmCtx = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    reducedMotion: "reduce",
    ignoreHTTPSErrors: true,
  });
  const rmPage = await rmCtx.newPage();
  rmPage.on("pageerror", (e) => errors.push(`reduced-motion pageerror: ${e}`));
  rmPage.on("console", (m) => {
    if (m.type() === "error") errors.push(`reduced-motion console.error: ${m.text()}`);
  });
  await rmPage.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (e) => {
      window.__cspViolations.push(`rm:${e.violatedDirective}:${e.blockedURI}`);
    });
  });
  await rmPage.goto(`${fixture.origin}/workspace?engine=unified-dev#name=ShiftWS`, { waitUntil: "domcontentloaded" });
  await rmPage.locator(".ws-landing__open").click();
  await rmPage.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"] .xterm-rows').length === 2);
  await rmPage.waitForSelector(".ws-workspace-files");
  await rmPage.click(".ws-workspace-files");
  await rmPage.waitForSelector('.persea-file-drawer[data-open="true"]');
  const rmOpenAnims = await rmPage.evaluate(() => document.querySelector(".persea-file-drawer")?.getAnimations().length ?? 0);
  assert.equal(rmOpenAnims, 0, `Expected zero animations under reducedMotion=reduce, got ${rmOpenAnims}`);
  await rmPage.click(".persea-file-drawer__flip");
  const rmFlipAnims = await rmPage.evaluate(() => document.querySelector(".persea-file-drawer")?.getAnimations().length ?? 0);
  assert.equal(rmFlipAnims, 0, `Expected zero animations on flip under reducedMotion=reduce, got ${rmFlipAnims}`);

  const rmViolations = await rmPage.evaluate(() => window.__cspViolations || []);
  cspViolations.push(...rmViolations);
  await rmCtx.close();

  // --- Context C: standalone /terminal with Quick Shell right -> Browse files opens left, Quick Shell stays open ---
  const stCtx = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    ignoreHTTPSErrors: true,
  });
  const stPage = await stCtx.newPage();
  stPage.on("pageerror", (e) => errors.push(`standalone pageerror: ${e}`));
  stPage.on("console", (m) => {
    if (m.type() === "error") errors.push(`standalone console.error: ${m.text()}`);
  });
  await stPage.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (e) => {
      window.__cspViolations.push(`st:${e.violatedDirective}:${e.blockedURI}`);
    });
  });
  await stPage.goto(`${fixture.origin}/`, { waitUntil: "domcontentloaded" });
  await stPage.evaluate(() => {
    localStorage.setItem("persea-quick-shell-prefs-v1", JSON.stringify({ dock: "right", rightPct: 52, bottomPct: 42 }));
    localStorage.setItem("persea-file-drawer-prefs-v1", JSON.stringify({ widthPct: 45, side: "right", userChoseSide: false }));
  });
  await stPage.locator(".session-open-action").first().waitFor({ state: "visible" });
  await stPage.locator(".session-open-action").first().click();
  await stPage.waitForFunction(() =>
    window.location.pathname === "/terminal"
    && (document.querySelector(".xterm-rows")?.textContent ?? "").includes("fixture"),
  );
  await stPage.waitForSelector(".persea-unified-quick-shell");
  await stPage.click(".persea-unified-quick-shell");
  await stPage.waitForSelector('.persea-quick-shell[data-open="true"]');
  assert.equal(await stPage.getAttribute(".persea-quick-shell", "data-dock"), "right");
  await waitPanelSettled(stPage, ".persea-quick-shell");
  await stPage.click(".persea-unified-files");
  await stPage.waitForSelector('.persea-file-drawer[data-open="true"]');
  assert.equal(await stPage.getAttribute(".persea-file-drawer", "data-side"), "left", "Standalone Browse files with Quick Shell right opens left");
  assert.equal(await stPage.getAttribute(".persea-quick-shell", "data-open"), "true", "Standalone Quick Shell stays open");
  const stViolations = await stPage.evaluate(() => window.__cspViolations || []);
  cspViolations.push(...stViolations);
  await stCtx.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
