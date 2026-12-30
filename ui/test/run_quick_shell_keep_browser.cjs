"use strict";
// Keep: a quick shell becomes an ordinary session, goes where the form says, and
// takes its alias and its agent's note with it. Each of these can fail alone, and
// the session stays kept.

const assert = require("node:assert/strict");
const path = require("node:path");
const { startWorkspaceFixture } = require("./workspace_fixture.cjs");
const { agent, launchBrowser, leaf, openPage, openQuickShell, openStandalone, openWorkspace, postControl, readState } = require("./workspace_browser_helpers.cjs");

const UI = process.env.PERSEA_UI_DIR || path.resolve(__dirname, "..");
const ENGINE = process.env.PERSEA_QUICK_SHELL_KEEP_ENGINE || "chromium";
const DESKTOP = { viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" };
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: ENGINE !== "firefox", deviceScaleFactor: 2, reducedMotion: "reduce" };
const THEMES = ["default", "persea-midnight", "rose-pine", "rose-pine-dawn", "solarized-dark", "gruvbox-dark", "one-dark", "dracula", "catppuccin-mocha"];
const PREFS = "persea-quick-shell-prefs-v1";
const OPENER = "button.ws-workspace-quick-shell";
const STANDALONE_OPENER = "button.persea-unified-quick-shell";
const DRAWER = '.persea-quick-shell[data-open="true"]';
const KEEP = `${DRAWER} .persea-quick-shell__btn--keep`;
const FORM = `${DRAWER} form.persea-quick-shell__keep`;
const TABS = `${DRAWER} .persea-quick-shell__tablist button[role="tab"]`;
const field = (name) => `${FORM} [name="${name}"]`;
const shellName = (n) => `persea-ephem-${String(n).repeat(16)}`;
const row = (...names) => (names.length === 1 ? leaf(names[0])
  : { kind: "split", direction: "row", weights: names.map(() => 1), children: names.map((name) => leaf(name)) });
// What Chromium says about a request without an answer. WebKit says nothing.
const LOST = /^error: Failed to load resource/;
const SIX = { kind: "split", direction: "column", weights: [1, 1], children: [row("s1", "s2", "s3"), row("s4", "s5", "s6")] };

async function until(check, label, timeout = 7000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value === true) return;
    if (Date.now() > end) throw new Error(`${label}: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
}

// Alpha is open, with `alpha` as its layout. Quick shells belong to it.
async function seed(fixture, { alpha = leaf("s1"), others = { Beta: leaf("s2") }, shells = 1, agents = {}, scope } = {}) {
  const { origin } = fixture;
  await postControl(origin, { reset: true, sessions: ["s1", "s2", "s3", "s4", "s5", "s6"], canCreateEphemeral: true });
  for (const [name, tree] of Object.entries({ ...others, Alpha: alpha })) await postControl(origin, { workspace: { name, tree, description: `About ${name}`, tags: ["team"] } });
  const id = Object.fromEntries((await readState(origin)).workspaces.map((record) => [record.name, record.workspace_id]));
  await postControl(origin, {
    agents: { s1: agent(1, "working") },
    quickShells: Array.from({ length: shells }, (_, index) => ({ name: shellName(index + 1), workspaceScope: scope ?? `ws:${id.Alpha}`, ...(agents[index + 1] ? { agent: agents[index + 1] } : {}) })),
  });
  return id;
}

async function openAlpha(browser, watched, origin, { panes = 1, prefs = {}, context: options = DESKTOP } = {}) {
  const opened = await openPage(browser, options, watched);
  const { page } = opened;
  await page.addInitScript(([key, value]) => { if (localStorage.getItem(key) === null) localStorage.setItem(key, value); },
    [PREFS, JSON.stringify({ dock: "bottom", bottomPct: 60, rightPct: 60, ...prefs })]);
  await openWorkspace(page, origin, panes);
  await openQuickShell(page, OPENER);
  return opened;
}

async function openForm(page) {
  await page.locator(KEEP).click();
  await page.locator(FORM).waitFor({ state: "visible" });
}
const options = (page) => page.locator(field("destination")).evaluate((select) => [...select.options].map((option) => `${option.disabled ? "x " : ""}${option.selected ? "> " : ""}${option.label}`));
const names = (tree) => (tree.kind === "leaf" ? [tree.session.name] : tree.children.flatMap(names));
const saved = async (origin, name) => (await readState(origin)).workspaces.find((record) => record.name === name);
const kept = async (origin, name) => (await readState(origin)).sessions.find((session) => session.name === name);
const live = (page, name) => page.locator(`.ws-cell[data-ws-session="${name}"][data-ws-state="live"]`);
const toastText = (page) => page.evaluate(() => [...document.querySelectorAll(".persea-unified-toast, .persea-quick-shell__toast, .ws-workspace-notice")]
  .filter((node) => node.getClientRects().length > 0 && node.textContent.trim() !== "").map((node) => node.textContent.trim()));
const expectToast = (page, text) => until(async () => { const shown = await toastText(page); return shown.includes(text) || shown; }, `notice "${text}"`);
// A notice about something that is left to do stays for six seconds, others for about three.
async function expectLongToast(page, text) {
  await expectToast(page, text);
  await page.waitForTimeout(4500);
  assert.ok((await toastText(page)).includes(text), `"${text}" stays longer`);
}
// Takes the lines about answers that a case provoked on purpose off the list.
function expectRefused(watched, ...own) {
  for (const line of own) assert.ok(watched.some((entry) => entry.startsWith(line)), `${line} was provoked (${watched.join("; ")})`);
  assert.deepEqual(watched.splice(0).filter((line) => !own.some((start) => line.startsWith(start)) && !/Failed to load resource/.test(line)), []);
}

// The same for answers that a case let get lost.
function expectLost(watched) {
  const lost = watched.splice(0);
  if (ENGINE === "chromium") assert.ok(lost.length > 0, "the lost answer was noted");
  assert.deepEqual(lost.filter((line) => !LOST.test(line)), []);
}

// A change of the open layout that is not saved.
async function swapPanes(page, from, to) {
  const centre = async (selector) => { const box = await page.locator(selector).boundingBox(); return [box.x + box.width / 2, box.y + box.height / 2]; };
  const [x, y] = await centre(`.ws-cell[data-ws-session="${from}"] .ws-cell__drag-grip`);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 12, y + 4, { steps: 3 });
  await page.mouse.move(...await centre(`.ws-cell[data-ws-session="${to}"]`), { steps: 6 });
  await page.mouse.up();
  await page.locator(".ws-workspace-save-layout").waitFor({ state: "visible" });
}

// A size of this device for the divider between the first two panes.
async function dragDivider(page, id) {
  const box = await page.locator('.ws-grid [role="separator"], .ws-divider').first().boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + 60);
  await page.mouse.down();
  await page.mouse.move(box.x + 320, box.y + 60, { steps: 6 });
  await page.mouse.up();
  await until(() => page.evaluate((key) => localStorage.getItem(key) !== null, `persea-ws-weights-v1:${id}`), "the size is stored on this device");
}
const paneWidths = (page) => page.evaluate(() => Object.fromEntries([...document.querySelectorAll(".ws-cell")].map((cell) => [cell.dataset.wsSession, Math.round(cell.getBoundingClientRect().width)])));
const isEven = (weights) => Math.max(...weights) - Math.min(...weights) <= 1;

// The server keeps the session, and its answer does not arrive.
const loseAnswer = (page) => page.route((url) => url.pathname === "/api/ephemeral-shells/promote", async (route) => { await route.fetch(); await route.abort(); }, { times: 1 });

async function enterKeeps(browser, fixture, watched) {
  const { origin } = fixture;
  const id = await seed(fixture, { alpha: row("s1", "s2") });
  const { context, page } = await openAlpha(browser, watched, origin, { panes: 2 });
  try {
    // This device has divider sizes of its own.
    await page.evaluate((key) => localStorage.setItem(key, JSON.stringify({ marker: [1, 1] })), `persea-ws-weights-v1:${id.Alpha}`);
    await openForm(page);
    assert.equal(await page.locator(".persea-quick-shell__keep-title").textContent(), "Keep 1 \u00b7 project");
    assert.deepEqual(
      await page.locator(`${FORM} .persea-quick-shell__label`).evaluateAll((els) => els.filter((el) => !el.closest("[hidden]") && !el.closest("details:not([open])")).map((el) => el.textContent.trim())),
      ["Tmux session name", "Add to"],
      "primary Keep labels explicitly distinguish the tmux session name",
    );
    assert.equal(await page.locator(`${FORM} summary`).textContent(), "Optional: tmux session alias", "plain shell Keep summary names tmux session alias only");
    assert.deepEqual(await page.evaluate(() => { const { activeElement: input } = document; return [input.name, input.value, input.selectionStart, input.selectionEnd]; }),
      ["session_name", "project", 0, 7], "the suggested name is there, and selected");
    assert.deepEqual(await options(page), ["> This workspace \u2014 Alpha (2/6)", "Permanent session only", "Beta (1/6)"]);
    await page.keyboard.press("Enter");
    await live(page, "project").waitFor();
    await expectToast(page, "Kept as project and added to Alpha");
    const record = await saved(origin, "Alpha");
    assert.deepEqual(names(record.tree), ["s1", "project", "s2"], "the layout is saved with the new pane");
    assert.deepEqual([record.description, record.tags], ["About Alpha", ["team"]]);
    assert.deepEqual((await readState(origin)).promoteLog.map((entry) => entry.name), ["project"]);
    assert.equal(await page.locator(".ws-workspace-save-layout").isVisible(), false, "nothing is left to save");
    // A short notice.
    await until(async () => (await toastText(page)).length === 0, "the notice goes", 4500);

    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"]').length === 3);
  } finally {
    await context.close();
  }
}

async function ownDividerSizes(browser, fixture, watched) {
  const { origin } = fixture;
  const id = await seed(fixture, { alpha: row("s1", "s2") });
  const { context, page } = await openAlpha(browser, watched, origin, { panes: 2, prefs: { bottomPct: 30 } });
  try {
    await dragDivider(page, id.Alpha);
    await openForm(page);
    await page.keyboard.press("Enter");
    await live(page, "project").waitFor();
    await expectToast(page, "Kept as project and added to Alpha");
    const { tree } = await saved(origin, "Alpha");
    assert.ok(isEven(tree.weights), `the saved sizes are still even (${tree.weights})`);
    const before = await paneWidths(page);
    assert.ok(before.s1 > before.s2 * 1.8, `the dragged size is still on screen (${JSON.stringify(before)})`);
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('.ws-cell[data-ws-state="live"]').length === 3);
    // Stored sizes are whole percentages.
    const after = await paneWidths(page);
    for (const name of Object.keys(before)) assert.ok(Math.abs(after[name] - before[name]) < 0.015 * DESKTOP.viewport.width, `and after a reload (${JSON.stringify([before, after])})`);
  } finally {
    await context.close();
  }
}

async function unsavedLayout(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, { shells: 2 });
  const { context, page } = await openAlpha(browser, watched, origin);
  try {
    await openForm(page);
    await page.keyboard.press("Enter");
    await live(page, "project").waitFor();
    await until(async () => names((await saved(origin, "Alpha")).tree).length === 2, "saved");
    await swapPanes(page, "project", "s1");
    const { revision } = await saved(origin, "Alpha");

    await openQuickShell(page, OPENER);
    await openForm(page);
    assert.equal(await page.locator(field("session_name")).inputValue(), "project-2", "the first name is taken");
    await page.keyboard.press("Enter");
    await live(page, "project-2").waitFor();
    await expectLongToast(page, "Kept as project-2 and added to Alpha. Save layout to keep it there.");
    const record = await saved(origin, "Alpha");
    assert.deepEqual([record.revision, names(record.tree)], [revision, ["s1", "project"]], "the unsaved change is not saved behind the operator's back");
    await page.locator(".ws-workspace-save-layout").click();
    await until(async () => names((await saved(origin, "Alpha")).tree).length === 3 || names((await saved(origin, "Alpha")).tree), "Save layout");
  } finally {
    await context.close();
  }
}

// Edit workspace saves its changes by itself. Keep is none of them: it follows the
// same rules as with the editor closed.
async function editorOpen(browser, fixture, watched) {
  const { origin } = fixture;
  const closeEditor = async (page) => {
    await page.locator(".ws-editor__done").click();
    await page.locator(".ws-editor__done").waitFor({ state: "hidden" });
    // Longer than the editor waits before it saves.
    await page.waitForTimeout(500);
  };
  const id = await seed(fixture, { alpha: row("s1", "s2") });
  let { context, page } = await openAlpha(browser, watched, origin, { panes: 2, prefs: { bottomPct: 30 } });
  try {
    await dragDivider(page, id.Alpha);
    const sizes = () => page.evaluate((key) => localStorage.getItem(key), `persea-ws-weights-v1:${id.Alpha}`);
    await page.locator(".ws-workspace-edit").click();
    await page.locator(".ws-editor__done").waitFor();
    await openForm(page);
    await page.keyboard.press("Enter");
    await live(page, "project").waitFor();
    await expectToast(page, "Kept as project and added to Alpha");
    const stored = await sizes();
    await closeEditor(page);
    const { tree, revision } = await saved(origin, "Alpha");
    assert.deepEqual([names(tree), revision], [["s1", "project", "s2"], 2], "one update adds the pane");
    assert.ok(isEven(tree.weights), `the saved sizes are still even (${tree.weights})`);
    assert.ok(stored !== null && await sizes() === stored, "the sizes of this device stay on it");
    const widths = await paneWidths(page);
    assert.ok(widths.s1 > widths.s2 * 1.8, `and on screen (${JSON.stringify(widths)})`);
  } finally {
    await context.close();
  }

  await seed(fixture, { alpha: row("s1", "s2"), shells: 2 });
  ({ context, page } = await openAlpha(browser, watched, origin, { panes: 2, prefs: { bottomPct: 30 } }));
  try {
    await swapPanes(page, "s2", "s1");
    await page.locator(".ws-workspace-edit").click();
    await page.locator(".ws-editor__unsaved-banner").waitFor();
    await openForm(page);
    await page.keyboard.press("Enter");
    await live(page, "project").waitFor();
    await expectToast(page, "Kept as project and added to Alpha. Save layout to keep it there.");
    await closeEditor(page);
    assert.deepEqual((await readState(origin)).workspaceWriteLog, [], "the unsaved change is not saved behind the operator's back");
    await page.locator(".ws-workspace-save-layout").click();
    await until(async () => names((await saved(origin, "Alpha")).tree).length === 3, "Save layout");

    // A pane label that is typed while the promotion runs is an edit of the editor's own.
    await openQuickShell(page, OPENER);
    await page.locator(".ws-workspace-edit").click();
    await postControl(origin, { holdPromote: true });
    await openForm(page);
    await page.keyboard.press("Enter");
    await until(async () => (await readState(origin)).heldPromotes === 1, "the promotion waits");
    await page.locator('.ws-editor__pane[data-ws-pane-key*="s1"] .ws-editor__alias input').fill("First");
    await postControl(origin, { releasePromote: true });
    await live(page, "project-2").waitFor();
    await expectToast(page, "Kept as project-2 and added to Alpha");
    const { tree } = await saved(origin, "Alpha");
    const leaves = (node) => (node.kind === "leaf" ? [node] : node.children.flatMap(leaves));
    assert.deepEqual([names(tree).length, leaves(tree).find((item) => item.session.name === "s1").alias_hint], [4, "First"], "both are saved");
  } finally {
    await context.close();
  }
}

// The new pane would be behind the maximized one, and the notice with it.
async function maximizedPane(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, { alpha: row("s1", "s2") });
  const { context, page } = await openAlpha(browser, watched, origin, { panes: 2, prefs: { bottomPct: 30 } });
  try {
    await page.locator('.ws-cell[data-ws-session="s1"] .ws-cell__zoom').click();
    await page.locator('.ws-cell[data-ws-session="s2"]').waitFor({ state: "hidden" });
    await openForm(page);
    await page.keyboard.press("Enter");
    await live(page, "project").waitFor({ state: "visible" });
    await expectToast(page, "Kept as project and added to Alpha");
    assert.equal(await page.locator(".ws-cell:visible").count(), 3, "the grid is back");
  } finally {
    await context.close();
  }
}

async function saveConflict(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, { shells: 2 });
  const { context, page } = await openAlpha(browser, watched, origin);
  try {
    // Alpha changes elsewhere while the promotion runs.
    await postControl(origin, { holdPromote: true });
    await openForm(page);
    await page.keyboard.press("Enter");
    await until(async () => (await readState(origin)).heldPromotes === 1, "the promotion waits");
    await postControl(origin, { workspace: { name: "Alpha", tree: row("s1", "s3") } });
    await postControl(origin, { releasePromote: true });
    await live(page, "project").waitFor();
    await expectToast(page, "Kept as project and added to Alpha. The layout isn't saved: Alpha changed elsewhere. Resolve that to keep it there.");
    assert.equal(await page.locator(".ws-workspace-save-layout").isVisible(), false, "Save layout would not help");
    assert.deepEqual(names((await saved(origin, "Alpha")).tree), ["s1", "s3"], "the other change stands");
    expectRefused(watched, "409 /api/workspaces/");

    // Until that is resolved, no pane can be added.
    await openQuickShell(page, OPENER);
    await openForm(page);
    assert.deepEqual((await options(page)).slice(0, 2), ["x This workspace \u2014 Alpha (2/6, changed elsewhere)", "> Permanent session only"]);
    await page.locator(`${FORM} button`, { hasText: "Cancel" }).click();
    await page.locator(".ws-workspace-save-state__action", { hasText: "Resolve" }).click();
    await page.locator(".ws-editor__conflict button", { hasText: /mine/i }).click();
    await until(async () => names((await saved(origin, "Alpha")).tree).join() === "s1,project" || names((await saved(origin, "Alpha")).tree), "resolving it keeps the pane");
    await openForm(page);
    await until(async () => (await options(page))[0] === "> This workspace \u2014 Alpha (2/6)" || await options(page), "and frees the workspace");
  } finally {
    await context.close();
  }
}

async function otherPlaces(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, { others: { Beta: leaf("s2"), Edited: row("s2", "s3"), Full: SIX, Saving: row("s4", "s5") }, shells: 3 });
  const { context, page } = await openPage(browser, DESKTOP, watched);
  try {
    // Edited gets an unsaved change, and stays that way in the background.
    await page.goto(`${origin}/workspace?engine=unified-dev#name=Edited`);
    await page.locator(".ws-landing__open, .ws-workspace-header").first().waitFor();
    if (await page.locator(".ws-landing__open").isVisible()) await page.locator(".ws-landing__open").click();
    await live(page, "s3").waitFor();
    await swapPanes(page, "s3", "s2");
    // The save of another one does not get its answer yet.
    await page.locator('.ws-workspace-tab[data-ws-workspace="Saving"]').click();
    await live(page, "s5").waitFor();
    await swapPanes(page, "s5", "s4");
    await postControl(origin, { holdWorkspaceWrite: true });
    await page.locator(".ws-workspace-save-layout").click();
    await until(async () => (await readState(origin)).heldWorkspaceWrites === 1, "the save waits");
    await page.locator('.ws-workspace-tab[data-ws-workspace="Alpha"]').click();
    await live(page, "s1").waitFor();
    await openQuickShell(page, OPENER);
    await openForm(page);
    assert.deepEqual(await options(page), [
      "> This workspace \u2014 Alpha (1/6)", "Permanent session only", "Beta (1/6)", "x Edited (2/6, unsaved changes)", "x Full (6/6, full)", "x Saving (2/6, saving)",
    ]);
    await page.locator(KEEP).click();
    await postControl(origin, { releaseWorkspaceWrite: true });
    await until(async () => (await saved(origin, "Saving")).revision === 2, "it is saved");
    await postControl(origin, { clearWorkspaceWriteLog: true });
    await openForm(page);
    await until(async () => (await options(page)).includes("Saving (2/6)") || await options(page), "it can be chosen again");

    // Another saved workspace.
    await page.locator(field("session_name")).fill("to-beta");
    await page.locator(field("destination")).selectOption({ label: "Beta (1/6)" });
    await page.locator(field("session_name")).press("Enter");
    await expectToast(page, "Kept as to-beta and added to Beta");
    let state = await readState(origin);
    const beta = state.workspaces.find((record) => record.name === "Beta");
    assert.deepEqual([names(beta.tree), beta.description, beta.tags], [["s2", "to-beta"], "About Beta", ["team"]]);
    assert.deepEqual(state.workspaceWriteLog.map((entry) => [entry.name, entry.ifMatch, entry.status]), [["Beta", '"1"', 200]]);
    assert.equal(await page.locator(DRAWER).isVisible(), true, "the other quick shells stay on screen");
    assert.equal(await page.locator(".ws-cell").count(), 1, "the open workspace does not change");

    // Permanent session only.
    await openForm(page);
    await page.locator(field("session_name")).fill("alone");
    await page.locator(field("destination")).selectOption({ label: "Permanent session only" });
    await page.locator(`${FORM} button[type="submit"]`).click();
    await expectToast(page, "Kept as alone");
    state = await readState(origin);
    assert.ok(state.sessions.some((session) => session.name === "alone"));
    assert.equal(state.workspaceWriteLog.length, 1, "no workspace is written");

    // A list that arrives while the form is open: Beta filled up elsewhere.
    await postControl(origin, { workspace: { name: "Beta", tree: SIX } });
    await postControl(origin, { holdWorkspaceList: true });
    await openForm(page);
    await page.locator(field("destination")).selectOption({ label: "Beta (2/6)" });
    await until(async () => (await readState(origin)).heldWorkspaceLists === 1, "the list is asked for");
    await postControl(origin, { releaseWorkspaceList: true });
    await until(async () => (await options(page)).includes("x > Beta (6/6, full)") || await options(page), "the choice stays, and shows that it is full");
    await page.locator(field("session_name")).press("Enter");
    await page.locator(`${FORM} .persea-quick-shell__bar-err`, { hasText: "Not possible now: Beta (6/6, full). Choose another." }).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.name), "destination");
    assert.equal((await readState(origin)).promoteLog.length, 2, "nothing was sent");
  } finally {
    await context.close();
  }
}

async function deletedElsewhere(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, { others: { Beta: leaf("s2") } });
  // Beta is chosen while the list is on its way that no longer has it.
  const choose = async (page) => {
    await postControl(origin, { dropWorkspace: "Beta", holdWorkspaceList: true });
    await openForm(page);
    await page.locator(field("destination")).selectOption({ label: "Beta (1/6)" });
    await until(async () => (await readState(origin)).heldWorkspaceLists === 1, "the list is asked for");
    await postControl(origin, { releaseWorkspaceList: true });
    await until(async () => (await options(page)).includes("x > Beta (no longer available)") || await options(page), "the choice stays in sight");
    await page.locator(field("session_name")).press("Enter");
    await page.locator(`${FORM} .persea-quick-shell__bar-err`, { hasText: "Not possible now: Beta (no longer available). Choose another." }).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.name), "destination");
    const state = await readState(origin);
    assert.deepEqual([state.promoteLog, state.workspaceWriteLog], [[], []], "nothing was sent");
  };
  const { context, page } = await openAlpha(browser, watched, origin);
  try {
    await choose(page);
    await page.locator(field("destination")).selectOption({ label: "Permanent session only" });
    await page.locator(field("session_name")).press("Enter");
    await expectToast(page, "Kept as project");
    assert.deepEqual(names((await saved(origin, "Alpha")).tree), ["s1"], "Alpha was not asked for");
  } finally {
    await context.close();
  }

  await seed(fixture, { scope: "standalone" });
  const alone = await openPage(browser, DESKTOP, watched);
  try {
    await openStandalone(alone.page, origin);
    await openQuickShell(alone.page, STANDALONE_OPENER);
    // The first list that this page reads still has Beta.
    await openForm(alone.page);
    await until(async () => (await options(alone.page)).includes("Beta (1/6)") || await options(alone.page), "Beta is listed");
    await alone.page.locator(KEEP).click();
    await choose(alone.page);
  } finally {
    await alone.context.close();
  }
}

async function fullWorkspace(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, { alpha: SIX });
  const { context, page } = await openAlpha(browser, watched, origin, { panes: 6 });
  try {
    await openForm(page);
    assert.deepEqual(await options(page), ["x This workspace \u2014 Alpha (6/6, full)", "> Permanent session only", "Beta (1/6)"]);
    await page.keyboard.press("Enter");
    await expectToast(page, "Kept as project");
    assert.equal(await page.locator(".ws-cell").count(), 6);
  } finally {
    await context.close();
  }
}

async function standalone(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, { shells: 3, scope: "standalone" });
  await postControl(origin, { session: "s1", panePath: "/srv/project" });
  const { context, page } = await openPage(browser, DESKTOP, watched);
  try {
    await openStandalone(page, origin);
    await openQuickShell(page, STANDALONE_OPENER);
    await openForm(page);
    await until(async () => (await options(page)).length === 4 || await options(page), "saved workspaces are listed");
    assert.deepEqual(await options(page), ["> Permanent session only", "Split with this terminal", "Beta (1/6)", "Alpha (1/6)"]);
    await page.keyboard.press("Enter");
    await expectToast(page, "Kept as project");
    assert.equal(new URL(page.url()).pathname, "/terminal");

    await openForm(page);
    await page.locator(field("session_name")).fill("to-beta");
    await until(async () => (await options(page)).includes("Beta (1/6)") || await options(page), "Beta is listed");
    await page.locator(field("destination")).selectOption({ label: "Beta (1/6)" });
    await page.locator(field("session_name")).press("Enter");
    await expectToast(page, "Kept as to-beta and added to Beta");
    assert.deepEqual(names((await saved(origin, "Beta")).tree), ["s2", "to-beta"]);

    await openForm(page);
    await page.locator(field("session_name")).fill("beside");
    await page.locator(field("destination")).selectOption({ label: "Split with this terminal" });
    await page.locator(`${FORM} summary`).click();
    await page.locator(field("alias")).fill("Beside me");
    await page.locator(field("alias")).press("Enter");
    await live(page, "beside").waitFor();
    await live(page, "s1").waitFor();
    await expectToast(page, "Kept as beside and split with this terminal");
    assert.equal(new URL(page.url()).pathname, "/workspace");
    assert.deepEqual((await kept(origin, "beside")).aliases.map((alias) => alias.display_alias), ["Beside me"]);
  } finally {
    await context.close();
  }
}

async function anotherTerminal(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, { scope: "standalone" });
  const { context, page } = await openPage(browser, DESKTOP, watched);
  try {
    await openStandalone(page, origin);
    await openQuickShell(page, STANDALONE_OPENER);
    await postControl(origin, { holdPromote: true });
    await openForm(page);
    await page.locator(field("destination")).selectOption({ label: "Split with this terminal" });
    await page.locator(field("session_name")).press("Enter");
    await until(async () => (await readState(origin)).heldPromotes === 1, "the promotion waits");
    await page.locator(".persea-unified-tag").first().click();
    await page.locator('.persea-session-switcher__row[aria-label="Switch to s2"]').click();
    await page.waitForFunction(() => new URLSearchParams(location.hash.slice(1)).get("name") === "s2");
    await postControl(origin, { releasePromote: true });
    await expectToast(page, "Kept as project. Not split: this terminal shows another session now. Finish from the Dashboard.");
    assert.equal(new URL(page.url()).pathname, "/terminal", "no workspace is opened");
    assert.ok(await kept(origin, "project"));
  } finally {
    await context.close();
  }
}

async function details(browser, fixture, watched) {
  const { origin } = fixture;
  const running = { ...agent(5, "working"), description: "Old note" };
  await seed(fixture, { shells: 3, agents: { 1: running, 2: agent(6, "working"), 3: agent(7, "working") } });
  const { context, page } = await openAlpha(browser, watched, origin);
  try {
    await openForm(page);
    const summary = page.locator(`${FORM} summary`);
    assert.equal(await page.locator(field("alias")).isVisible(), false, "Details are closed at first");
    await summary.click();
    await page.locator(field("agent_note")).waitFor({ state: "visible" });
    assert.equal(await summary.textContent(), "Optional: session alias & agent", "agent shell Keep summary mentions session alias & agent");
    assert.deepEqual(
      await page.locator(`${FORM} .persea-quick-shell__keep-details .persea-quick-shell__label`).evaluateAll((els) => els.filter((el) => !el.closest("[hidden]")).map((el) => el.textContent.trim())),
      ["Tmux session alias", "Agent name", "Agent description"],
      "Keep details clearly distinguish tmux session alias from agent name and description",
    );
    assert.deepEqual([await page.locator(field("agent_name")).inputValue(), await page.locator(field("agent_note")).inputValue()], ["Agent 5", "Old note"], "the text that is there now");
    await page.locator(field("alias")).fill("The API");
    await page.locator(field("agent_note")).fill("New note");
    await page.locator(field("agent_note")).press("Enter");
    await live(page, "Agent-5").waitFor();
    await expectToast(page, "Kept as Agent-5 and added to Alpha");
    let state = await readState(origin);
    assert.deepEqual(state.agentPatchLog, [{ handle: running.handle, ifMatch: '"1"', body: { description: "New note" }, status: 200 }], "only the changed field, with the revision that was read");
    assert.deepEqual(state.aliasLog, [{ method: "POST", alias: "The API", ifMatch: "", status: 201 }]);

    // The agent cannot be read: its fields stay hidden, and nothing is sent. The alias is taken.
    await postControl(origin, { agentDetailFault: true });
    await openQuickShell(page, OPENER);
    await openForm(page);
    await summary.click();
    await until(() => watched.some((line) => line.startsWith(`404 /api/agent-sessions/`)), "the agent was asked for");
    assert.deepEqual([await page.locator(field("agent_name")).isVisible(), await page.locator(field("agent_note")).isVisible(), await page.locator(field("alias")).isVisible()], [false, false, true]);
    await page.locator(field("session_name")).fill("second");
    await page.locator(field("destination")).selectOption({ label: "Permanent session only" });
    await page.locator(field("alias")).fill("The API");
    await page.locator(field("alias")).press("Enter");
    const failure = "Kept as second. Alias not set: another session uses it. Finish from the Dashboard.";
    await expectLongToast(page, failure);
    state = await readState(origin);
    assert.equal(state.agentPatchLog.length, 1);
    assert.deepEqual((await kept(origin, "second")).aliases, [], "the session is kept without it");
    assert.equal(state.ephemeralShells.length, 1);
    await until(async () => !(await toastText(page)).includes(failure), "and goes", 3000);
    expectRefused(watched, "404 /api/agent-sessions/", "409 /api/aliases");

    // The note was edited elsewhere while the form was open.
    await postControl(origin, { agentDetailFault: false, agentPatchFaults: ["edited"] });
    await openForm(page);
    await summary.click();
    await page.locator(field("agent_name")).fill("Mine");
    await page.locator(field("session_name")).fill("third");
    await page.locator(field("destination")).selectOption({ label: "Permanent session only" });
    await page.locator(`${FORM} button[type="submit"]`).click();
    await expectToast(page, "Kept as third. Agent details not saved: they were edited elsewhere. Finish from the Dashboard.");
    const { agent: now } = await kept(origin, "third");
    assert.deepEqual([now.alias, now.description], ["Agent 7", "Edited elsewhere"], "the other edit wins");
    expectRefused(watched, "409 /api/agent-sessions/");
  } finally {
    await context.close();
  }
}

async function refusals(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture);
  const { context, page } = await openAlpha(browser, watched, origin);
  const error = page.locator(`${FORM} .persea-quick-shell__bar-err`);
  const values = () => page.evaluate((form) => Object.fromEntries(new FormData(document.querySelector(form))), FORM);
  try {
    await openForm(page);
    await page.locator(`${FORM} summary`).click();
    await page.locator(field("alias")).fill("The API");
    await page.locator(field("destination")).selectOption({ label: "Permanent session only" });
    await page.locator(field("session_name")).fill("not a name");
    await page.keyboard.press("Enter");
    await until(async () => (await error.textContent()) !== "", "a name that is not valid");
    assert.equal(await page.locator(field("session_name")).evaluate((input) => document.getElementById(input.getAttribute("aria-describedby"))?.textContent !== "" && input.getAttribute("aria-invalid") === "true" && input === document.activeElement), true);
    assert.equal((await readState(origin)).promoteLog.length, 0, "nothing is sent");

    // Refused by the server.
    await page.locator(field("session_name")).fill("s2");
    await page.keyboard.press("Enter");
    await until(async () => /already|use|taken/i.test(await error.textContent()) || await error.textContent(), "a name that is taken");
    const entered = { session_name: "s2", destination: "none", alias: "The API" };
    assert.deepEqual({ ...await values(), agent_name: undefined, agent_note: undefined }, { ...entered, agent_name: undefined, agent_note: undefined }, "the form keeps what was typed");
    assert.equal(await page.evaluate(() => document.activeElement.name), "session_name");
    assert.equal((await readState(origin)).aliasLog.length, 0, "and no other step runs");
    expectRefused(watched, "409 /api/ephemeral-shells/promote");

    // The answer gets lost, and so does the list that would tell.
    await page.locator(field("session_name")).fill("kept-once");
    // Hold the answer until inventory is offline. Background refreshes can
    // otherwise consume a one-shot failure ahead of Keep's recovery lookup.
    const release = Promise.withResolvers();
    let response;
    let failedLookups = 0;
    const inventory = (url) => url.pathname === "/api/inventory";
    const offline = (route) => { failedLookups++; return route.abort(); };
    await page.route((url) => url.pathname === "/api/ephemeral-shells/promote", async (route) => {
      response = await route.fetch();
      await release.promise;
      await route.abort();
    }, { times: 1 });
    try {
      await page.keyboard.press("Enter");
      await until(() => Boolean(response), "promotion completed");
      assert.ok(response.ok(), "the server accepted the promotion");
      assert.ok(await kept(origin, "kept-once"), "the session exists before the answer is lost");
      await page.route(inventory, offline);
      release.resolve();
      const notice = "The server did not answer, so the session may be kept already. Try again to check.";
      await until(async () => (await error.textContent()) === notice, "no answer");
      assert.ok(failedLookups > 0, "inventory failed during recovery");
    } finally {
      release.resolve();
      await page.unroute(inventory, offline);
    }
    const preserved = await values();
    assert.equal(preserved.session_name, "kept-once");
    assert.equal(preserved.alias, entered.alias);
    assert.equal(preserved.destination, entered.destination);
    expectLost(watched);
    // It took the last free place, so the server would refuse any other request.
    await postControl(origin, { promoteFull: true });
    // Trying again finds the session that the first request kept.
    await page.locator(`${FORM} button[type="submit"]`).click();
    await expectToast(page, "Kept as kept-once");
    assert.deepEqual((await kept(origin, "kept-once")).aliases.map((alias) => alias.display_alias), ["The API"], "with the steps that were left");
    const state = await readState(origin);
    assert.deepEqual([state.ephemeralShells.length, state.promoteLog.map((entry) => entry.name)], [0, ["s2", "kept-once"]], "without another request");
  } finally {
    await context.close();
  }
}

async function lostAnswer(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture);
  const { context, page } = await openAlpha(browser, watched, origin);
  try {
    await loseAnswer(page);
    await openForm(page);
    await page.keyboard.press("Enter");
    await live(page, "project").waitFor();
    await expectToast(page, "Kept as project and added to Alpha");
    assert.equal((await readState(origin)).promoteLog.length, 1, "the promotion is not repeated");
    expectLost(watched);
  } finally {
    await context.close();
  }
}

// The session is kept, and a new list of quick shells arrives before the answer does.
async function listBeforeAnswer(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture);
  const { context, page } = await openAlpha(browser, watched, origin);
  const fonts = () => page.evaluate(() => ["quickshell", "workspaces"].map((place) => JSON.parse(localStorage.getItem(`persea-terminal.font.${place}.v1`) || "[]").map((entry) => entry[1])));
  try {
    await page.locator(`${DRAWER} .persea-quick-shell__pane:not([hidden]) button.persea-unified-geometry`).click();
    await page.locator(`${DRAWER} .persea-unified-view-popover__zoom-in`).click();
    await page.keyboard.press("Escape");
    const [[font]] = await fonts();
    assert.ok(font, "the shell has a font size of its own");

    let release; let answered;
    const held = new Promise((done) => { answered = done; });
    const released = new Promise((done) => { release = done; });
    await page.route((url) => url.pathname === "/api/ephemeral-shells/promote", async (route) => {
      const response = await route.fetch();
      answered();
      await released;
      await route.fulfill({ response });
    }, { times: 1 });
    await openForm(page);
    await page.keyboard.press("Enter");
    await held;
    const listed = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/ephemeral-shells");
    await page.evaluate(() => new BroadcastChannel("persea-quick-shell-sync-v1").postMessage({ type: "changed", senderId: "another-tab" }));
    assert.deepEqual((await (await listed).json()).realms.flatMap((realm) => realm.servers.flatMap((server) => server.shells ?? [])), [], "the shell has left the list");
    await page.waitForTimeout(100);
    assert.deepEqual([await page.locator(TABS).count(), await page.locator(FORM).isVisible(), await fonts()], [1, true, [[font], []]], "its tab, its form and its font wait for the answer");
    release();
    await live(page, "project").waitFor();
    await expectToast(page, "Kept as project and added to Alpha");
    assert.deepEqual(await fonts(), [[], [font]], "the font goes with it");
    assert.equal(await page.locator(DRAWER).count(), 0, "the empty drawer closes");
  } finally {
    await context.close();
  }

  // The answer is a refusal, and the shell has ended by then.
  await seed(fixture, { shells: 2 });
  const second = await openAlpha(browser, watched, origin);
  try {
    await postControl(origin, { holdPromote: true, promoteFull: true });
    await openForm(second.page);
    await second.page.keyboard.press("Enter");
    await until(async () => (await readState(origin)).heldPromotes === 1, "the promotion waits");
    await postControl(origin, { killEphemeral: shellName(1) });
    await postControl(origin, { releasePromote: true });
    await until(async () => (await second.page.locator(TABS).count()) === 1, "its tab goes after all");
    expectRefused(watched, "409 /api/ephemeral-shells/promote");
  } finally {
    await second.context.close();
  }
}

// Without a terminal that can show a notice, the drawer does, or the header. Both
// for as long as a terminal would.
async function noticeTimes(browser, fixture, watched) {
  const { origin } = fixture;
  for (const [aliasError, more, time] of [["", "", 3000], ["alias_in_use", ". Alias not set: another session uses it. Finish from the Dashboard.", 6000]]) {
    await seed(fixture, { alpha: leaf("not-there"), shells: 2 });
    const { context, page } = await openAlpha(browser, watched, origin, { panes: 0 });
    try {
      await postControl(origin, { aliasError });
      // The first timer after a notice has got its text is the one that removes it.
      await page.evaluate(() => {
        const { setTimeout: wait } = window;
        window.noticeTimes = {};
        window.setTimeout = (run, delay, ...rest) => {
          for (const node of document.querySelectorAll(".persea-quick-shell__toast, .ws-workspace-notice")) window.noticeTimes[`${node.classList[0]}: ${node.textContent}`] ??= delay;
          return wait.call(window, run, delay, ...rest);
        };
      });
      for (const [name, place] of [["one", "persea-quick-shell__toast"], ["two", "ws-workspace-notice"]]) {
        await openForm(page);
        await page.locator(field("session_name")).fill(name);
        await page.locator(field("destination")).selectOption({ label: "Permanent session only" });
        await page.locator(`${FORM} summary`).click();
        await page.locator(field("alias")).fill(`Alias ${name}`);
        await page.locator(field("alias")).press("Enter");
        await expectToast(page, `Kept as ${name}${more}`);
        assert.equal(await page.evaluate((key) => window.noticeTimes[key], `${place}: Kept as ${name}${more}`), time, `${place}, ${time} ms`);
      }
      if (aliasError) expectRefused(watched, "409 /api/aliases");
    } finally {
      await context.close();
    }
  }
}

async function switchedAway(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, { shells: 2 });
  const { context, page } = await openAlpha(browser, watched, origin);
  try {
    await postControl(origin, { holdPromote: true });
    await openForm(page);
    await page.keyboard.press("Enter");
    await until(async () => (await readState(origin)).heldPromotes === 1, "the promotion waits");
    await page.locator('.ws-workspace-tab[data-ws-workspace="Beta"]').click();
    await live(page, "s2").waitFor();
    await page.locator("button.ws-workspace-edit").click();
    const betaAlias = page.locator('.ws-editor__pane[data-ws-pane-key*="s2"] .ws-editor__alias');
    await betaAlias.waitFor({ state: "visible" });
    await betaAlias.fill("Par");
    await postControl(origin, { releasePromote: true });
    await expectToast(page, "Kept as project. Not added to Alpha: you switched workspaces. Finish from the Dashboard.");
    await page.waitForTimeout(350);
    const state = await readState(origin);
    assert.deepEqual(state.workspaces.map((record) => [record.name, record.revision]).sort(), [["Alpha", 1], ["Beta", 1]], "no workspace is written");
    assert.equal(await betaAlias.inputValue(), "Par", "Beta's unfinished pane label stays local");
    await betaAlias.fill("");
    await page.locator(".ws-editor__done").click();
    await page.locator(".ws-editor").waitFor({ state: "hidden" });
    assert.deepEqual(await page.locator(".ws-cell").evaluateAll((cells) => cells.map((cell) => cell.dataset.wsSession)), ["s2"], "Beta stays as it was");
    assert.ok(await kept(origin, "project"));

    // The workspace that the session goes to is opened while it is being saved.
    await page.locator('.ws-workspace-tab[data-ws-workspace="Alpha"]').click();
    await live(page, "s1").waitFor();
    await page.locator(DRAWER).waitFor({ state: "visible" });
    await openForm(page);
    await page.locator(field("session_name")).fill("to-beta");
    await page.locator(field("destination")).selectOption({ label: "Beta (1/6)" });
    await postControl(origin, { holdWorkspaceWrite: true });
    await page.locator(field("session_name")).press("Enter");
    await until(async () => (await readState(origin)).heldWorkspaceWrites === 1, "the update waits");
    await page.locator('.ws-workspace-tab[data-ws-workspace="Beta"]').click();
    await live(page, "s2").waitFor();
    await postControl(origin, { releaseWorkspaceWrite: true });
    await live(page, "to-beta").waitFor();
    await expectToast(page, "Kept as to-beta and added to Beta");
    assert.equal(await page.locator(".ws-workspace-save-layout").isVisible(), false);
  } finally {
    await context.close();
  }
}

// The form, its scroller and its buttons, against the drawer's body.
const layout = (page) => page.evaluate((selector) => {
  const form = document.querySelector(selector);
  const box = (node) => node.getBoundingClientRect();
  const body = box(form.closest(".persea-quick-shell__body"));
  const scroller = form.querySelector(".persea-quick-shell__keep-scroll");
  const inside = (node, area) => { const at = box(node); return at.top >= area.top - 0.5 && at.bottom <= area.bottom + 0.5 && at.left >= area.left - 0.5 && at.right <= area.right + 0.5; };
  return {
    body: Math.round(body.height), width: Math.round(box(form).width), bodyWidth: Math.round(body.width),
    form: inside(form, body), buttons: [...form.querySelectorAll("button")].every((button) => inside(button, body)),
    scrolls: scroller.scrollHeight > scroller.clientHeight, wide: scroller.scrollWidth > scroller.clientWidth,
    focused: inside(document.activeElement, box(scroller)),
  };
}, FORM);

async function shortAndSplit(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, { shells: 2, agents: { 1: agent(5, "working") } });
  // 180 px, the least that a dock can have.
  let opened = await openAlpha(browser, watched, origin, { context: { ...DESKTOP, viewport: { width: 1280, height: 600 } }, prefs: { bottomPct: 25 } });
  let { page } = opened;
  try {
    assert.equal(await page.locator(DRAWER).evaluate((drawer) => Math.round(drawer.getBoundingClientRect().height)), 180);
    const rows = await page.locator(`${DRAWER} .persea-quick-shell__pane:not([hidden]) .xterm-rows > div`).count();
    await openForm(page);
    let at = await layout(page);
    assert.deepEqual([at.form, at.buttons, at.wide, at.focused], [true, true, false, true], `closed (${JSON.stringify(at)})`);
    await page.locator(`${FORM} summary`).click();
    await page.locator(field("agent_note")).waitFor({ state: "visible" });
    await page.locator(field("agent_note")).focus();
    await until(async () => { at = await layout(page); return (at.form && at.buttons && at.scrolls && !at.wide && at.focused) || at; }, "with Details");
    assert.equal(await page.locator(`${DRAWER} .persea-quick-shell__pane:not([hidden]) .xterm-rows > div`).count(), rows, "the terminal keeps its rows");
    await page.keyboard.press("Escape");
    await page.locator(FORM).waitFor({ state: "hidden" });
    assert.equal(await page.locator(DRAWER).isVisible(), true, "Escape closes the form, not the drawer");
    assert.equal(await page.evaluate(() => Boolean(document.activeElement.closest(".persea-quick-shell__pane"))), true, "and the terminal has the focus");
  } finally {
    await opened.context.close();
  }

  opened = await openAlpha(browser, watched, origin);
  ({ page } = opened);
  try {
    for (const n of [0, 1]) {
      await page.locator(TABS).nth(n).click();
      await page.locator(`${DRAWER} .persea-quick-shell__pane:not([hidden]) .xterm-rows`, { hasText: shellName(n + 1) }).waitFor();
    }
    await page.locator(`${DRAWER} .persea-quick-shell__btn--split`).click();
    const panes = page.locator(`${DRAWER} .persea-quick-shell__pane:visible`);
    await until(async () => (await panes.count()) === 2 || await panes.count(), "two shells");
    await page.locator(TABS).nth(1).click();
    await page.locator(`${TABS}[aria-selected="true"]`, { hasText: "2" }).waitFor();
    await openForm(page);
    assert.equal(await page.locator(".persea-quick-shell__keep-title").textContent(), "Keep 2 \u00b7 project");
    const at = await layout(page);
    assert.ok(at.form && at.buttons && at.width === at.bodyWidth, `the form is over both shells (${JSON.stringify(at)})`);
    await page.locator(field("destination")).selectOption({ label: "Permanent session only" });
    await page.locator(`${FORM} summary`).click();
    await page.locator(field("alias")).fill("The API");
    await postControl(origin, { aliasError: "alias_in_use" });
    await page.locator(field("session_name")).press("Enter");
    await expectLongToast(page, "Kept as project. Alias not set: another session uses it. Finish from the Dashboard.");
    expectRefused(watched, "409 /api/aliases");
    await until(async () => (await panes.count()) === 1 || await panes.count(), "the other shell has the drawer");
    assert.equal(await panes.locator(".xterm-rows", { hasText: shellName(1) }).count(), 1);
    assert.equal(await page.locator(TABS).count(), 1);
    assert.equal((await readState(origin)).counters.refits, 0, "tmux keeps its size");
  } finally {
    await opened.context.close();
  }
}

async function escape(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture);
  const { context, page } = await openAlpha(browser, watched, origin);
  try {
    // From every control of the form.
    for (const name of ["session_name", "destination", "alias"]) {
      await openForm(page);
      await page.locator(`${FORM} summary`).click();
      await page.locator(field(name)).focus();
      await page.keyboard.press("Escape");
      await page.locator(FORM).waitFor({ state: "hidden" });
      assert.equal(await page.locator(DRAWER).isVisible(), true, `Escape on ${name}`);
    }
    // The open list of destinations takes its own Escape.
    if (ENGINE === "chromium") {
      await openForm(page);
      await page.locator(field("destination")).focus();
      await page.keyboard.press("Alt+ArrowDown");
      await until(() => page.locator(field("destination")).evaluate((select) => select.matches(":open")), "the list opens");
      // Some systems tell the page about that key, too.
      assert.equal(await page.locator(field("destination")).evaluate((select) => select.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))), true, "the key is left to the list");
      assert.equal(await page.locator(FORM).isVisible(), true, "and does not close the form");
      await page.keyboard.press("Escape");
      await until(() => page.locator(field("destination")).evaluate((select) => !select.matches(":open")), "the list closes");
      assert.equal(await page.locator(FORM).isVisible(), true, "the form stays");
      await page.keyboard.press("Escape");
      await page.locator(FORM).waitFor({ state: "hidden" });
      assert.equal(await page.locator(DRAWER).isVisible(), true);
    }
    // Escape that ends a composition is not for the form.
    await openForm(page);
    await page.locator(field("session_name")).evaluate((input) => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, isComposing: true })));
    assert.equal(await page.locator(FORM).isVisible(), true, "composing");
    await page.locator(`${FORM} button`, { hasText: "Cancel" }).click();
    await page.locator(FORM).waitFor({ state: "hidden" });
    assert.equal((await readState(origin)).promoteLog.length, 0);
  } finally {
    await context.close();
  }
}

async function phone(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, { agents: { 1: agent(5, "working") }, scope: "standalone" });
  const { context, page } = await openPage(browser, PHONE, watched);
  try {
    await openStandalone(page, origin);
    await page.locator("button.persea-unified-quick-actions").click();
    await page.locator(".persea-unified-sheet__quick-shell").click();
    await page.locator(`${DRAWER} .persea-quick-shell__pane:not([hidden]) .xterm-rows`).waitFor();
    await openForm(page);
    assert.ok(!(await options(page)).some((label) => label.includes("Split")), "a phone has no split");
    await page.locator(`${FORM} summary`).click();
    await page.locator(field("agent_note")).waitFor({ state: "visible" });
    // Upright, with a keyboard over the lower half, and on its side.
    for (const viewport of [{ width: 320, height: 568 }, PHONE.viewport, { width: 390, height: 420 }, { width: 844, height: 390 }]) {
      await page.setViewportSize(viewport);
      const label = `${viewport.width}x${viewport.height}`;
      await page.locator(field("agent_note")).focus();
      await until(async () => { const at = await layout(page); return (at.form && at.buttons && !at.wide && at.focused) || at; }, label);
      const sizes = await page.locator(`${FORM} :is(input, select)`).evaluateAll((nodes) => nodes.map((node) => Number.parseFloat(getComputedStyle(node).fontSize)));
      assert.ok(sizes.length === 5 && sizes.every((size) => size >= 16), `${label}: text of 16 px keeps iOS from zooming in (${sizes})`);
    }
  } finally {
    await context.close();
  }
}

async function contrast(browser, fixture, watched) {
  const { origin } = fixture;
  await seed(fixture, { others: { Beta: leaf("s2"), Full: SIX }, agents: { 1: agent(5, "working") } });
  const { context, page } = await openAlpha(browser, watched, origin);
  try {
    await openForm(page);
    await page.locator(`${FORM} summary`).click();
    await page.locator(field("agent_note")).waitFor({ state: "visible" });
    await page.locator(field("session_name")).fill("not a name");
    await page.keyboard.press("Enter");
    const measured = await page.evaluate(([selector, themes]) => {
      const parse = (value) => {
        const parts = (value.match(/-?[\d.]+(?:e-?\d+)?/g) || []).map(Number);
        return { rgb: parts.slice(0, 3).map((part) => part * (value.startsWith("color(srgb") ? 255 : 1)), alpha: parts[3] ?? 1 };
      };
      const over = (top, under) => top.rgb.map((part, index) => part * top.alpha + under[index] * (1 - top.alpha));
      const luminance = (rgb) => {
        const [r, g, b] = rgb.map((part) => { const s = part / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const ratio = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
      const backdrop = (node) => {
        const chain = [];
        for (let at = node; at; at = at.parentElement) chain.push(parse(getComputedStyle(at).backgroundColor));
        return chain.reverse().reduce((under, layer) => over(layer, under), [255, 255, 255]);
      };
      const form = document.querySelector(selector);
      const low = [];
      const seen = new Set();
      for (const theme of themes) {
        document.body.dataset.wsTheme = document.body.dataset.perseaTheme = theme;
        for (const node of form.querySelectorAll("*")) {
          const text = [...node.childNodes].some((child) => child.nodeType === 3 && child.textContent.trim() !== "");
          const control = node.matches("input, select");
          if (!text && !control || !node.matches("option, optgroup") && node.getClientRects().length === 0) continue;
          const under = backdrop(node);
          const name = `${node.tagName.toLowerCase()}${node.disabled ? " (disabled)" : ""} ${node.className}`.trim();
          seen.add(name);
          const got = ratio(over(parse(getComputedStyle(node).color), under), under);
          if (got < 4.5) low.push(`${theme}: ${name} ${got.toFixed(2)}`);
          if (control) {
            const edge = ratio(over(parse(getComputedStyle(node).borderTopColor), backdrop(node.parentElement)), backdrop(node.parentElement));
            if (edge < 3) low.push(`${theme}: edge of ${name} ${edge.toFixed(2)}`);
          }
        }
      }
      return { low, seen: [...seen] };
    }, [FORM, THEMES]);
    assert.deepEqual(measured.low, []);
    for (const part of ["summary", "strong", "bar-err", "label", "btn--primary", "input", "select", "option", "option (disabled)"]) {
      assert.ok(measured.seen.some((name) => name.includes(part)), `${part} was measured (${measured.seen.join(", ")})`);
    }
    // Every stop of the Tab key shows a ring.
    await page.locator(field("session_name")).focus();
    const stops = [];
    for (let n = 0; n < 8; n += 1) {
      await page.keyboard.press("Tab");
      const stop = await page.evaluate((selector) => {
        const node = document.activeElement;
        const css = getComputedStyle(node);
        return node.closest(selector) ? { name: node.name || node.tagName, ring: css.outlineStyle !== "none" && Number.parseFloat(css.outlineWidth) >= 2 } : null;
      }, FORM);
      if (!stop) break;
      stops.push(stop);
    }
    assert.ok(stops.length >= (ENGINE === "webkit" ? 4 : 7), `tab stops ${JSON.stringify(stops)}`);
    assert.deepEqual(stops.filter((stop) => !stop.ring), []);
  } finally {
    await context.close();
  }
}

(async () => {
  const browser = await launchBrowser(ENGINE);
  const only = process.env.PERSEA_ONLY_CASE;
  const cases = Object.entries({
    "details": details,
    "other places": otherPlaces,
    "standalone": standalone,
    "short and split": shortAndSplit,
    "enter keeps": enterKeeps,
    "own divider sizes": ownDividerSizes,
    "unsaved layout": unsavedLayout,
    "editor open": editorOpen,
    "maximized pane": maximizedPane,
    "save conflict": saveConflict,
    "deleted elsewhere": deletedElsewhere,
    "another terminal": anotherTerminal,
    "refusals": refusals,
    "lost answer": lostAnswer,
    "list before answer": listBeforeAnswer,
    "notice times": noticeTimes,
    "switched away": switchedAway,
    "full workspace": fullWorkspace,
    "escape": escape,
    "phone": phone,
    "contrast": contrast,
  }).filter(([name]) => !only || name.includes(only));
  // Each lane has a fixture of its own and takes the next case when it is free.
  const lane = async () => {
    const fixture = await startWorkspaceFixture(UI, { tls: ENGINE === "webkit", playwrightScreenshotStyle: true });
    try {
      for (let next = cases.shift(); next; next = cases.shift()) {
        const [name, run] = next;
        const watched = [];
        await run(browser, fixture, watched).catch((error) => { throw new Error(`${name}: ${error.message}`, { cause: error }); });
        // xterm.js notes slow frames of a loaded machine, as in other suites.
        const reported = watched.filter((line) => !line.startsWith("warning: task queue exceeded allotted deadline"));
        assert.deepEqual(reported, [], `${name}: console, page errors and failed requests`);
        console.log(`ok - ${name}`);
      }
    } finally {
      await fixture.close();
    }
  };
  const laneCount = Math.max(1, Math.min(4, Number(process.env.PERSEA_QUICK_SHELL_LANES) || 4));
  try {
    await Promise.all(Array.from({ length: laneCount }, () => lane()));
  } finally {
    await browser.close();
  }
  console.log(`quick-shell keep passed (${ENGINE})`);
})().catch((error) => { console.error(error); process.exit(1); });
