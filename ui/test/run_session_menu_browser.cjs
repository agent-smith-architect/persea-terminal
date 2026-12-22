'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { startFixture } = require('./unified_reopen_fixture.cjs');
const https = require('https');
const requestJSON = (url, method = 'GET', value) => new Promise((resolve, reject) => {
  const payload = value === undefined ? undefined : JSON.stringify(value);
  const request = https.request(url, { method, rejectUnauthorized: false, headers: payload ? { 'Content-Type': 'application/json' } : {} }, response => {
    let data = ''; response.setEncoding('utf8'); response.on('data', chunk => data += chunk);
    response.on('end', () => { try { if (response.statusCode !== 200) throw Error('Fixture HTTP ' + response.statusCode); resolve(JSON.parse(data)); } catch(error) { reject(error); } });
  }); request.on('error', reject); request.end(payload);
});
const pw = require(process.env.PERSEA_PLAYWRIGHT_MODULE || require.resolve("playwright"));
const UI = path.resolve(__dirname, '..');
const ENGINE = process.env.PERSEA_DASHBOARD_ENGINE || 'chromium';
const OUT = process.env.PERSEA_DASHBOARD_EVIDENCE || '/tmp/agent_logs/session-menu';
const assert = (value, message) => { if (!value) throw Error(message); };
async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const extraSessions = prefix => Array.from({ length: 20 }, (_, i) => ({
    handles: { alias: crypto.randomBytes(32).toString('base64url'), observe: crypto.randomBytes(32).toString('base64url'), control: crypto.randomBytes(32).toString('base64url') },
    realm: 'local', server: 'private', server_status: 'ok', session_id: '$' + (i + 100), name: prefix + (i + 1), width: 127, height: 30, attached: 1, activity: 1, output_activity: Math.floor(Date.now()/1000) - 70,
    authority: { realm: 'local', server: 'private', uid: 1000, selector_kind: 'socket_path', selector_value: '/tmp/private.sock', boot_id: 'menu-fixture', server_pid: 42, server_start: 100, session_id: '$' + (i + 100), session_created: 200 + i },
    unified: { state: 'open', origin: 'reconstructed' },
  }));
  const fixture = await startFixture(UI, { tls: true, playwrightScreenshotStyle: true, extraInventorySessions: extraSessions('qt') });
  const control = input => requestJSON(fixture.origin + '/__fixture/control', 'POST', input);
  const browser = await pw[ENGINE].launch({ headless: true, ...(ENGINE === 'chromium' ? { executablePath: require("./browser_path.cjs")(), args: ['--no-sandbox'] } : {}) });
  const result = { engine: ENGINE, checks: [], console: [], errors: [] }; let phase = 'setup';
  try {
    // The existing toolbar omits its identity chip below 320 content pixels;
    // that compact fallback remains covered by the full toolbar/quick-sheet gate.
    for (const [width, height] of [[360,780],[390,844],[430,932],[844,390],[1440,1000]]) {
      phase = `${width}x${height}`;
      await control({ reset: true, switchSessions: true, terminal_touchSwitcherMetadata: true });
      const context = await browser.newContext({ viewport: { width, height }, screen: { width, height }, isMobile: width < 1000, hasTouch: width < 1000, ignoreHTTPSErrors: true });
      const page = await context.newPage(); page.setDefaultTimeout(7000);
      page.on('console', message => result.console.push({ phase, text: message.text().slice(0,500), type: message.type() })); page.on('pageerror', error => result.errors.push({ phase, text: error.message }));
      const inventory = await requestJSON(fixture.origin + '/api/inventory'); const session = inventory.realms[0].servers[0].sessions[0];
      await page.goto(`${fixture.origin}/terminal?engine=unified-dev#${new URLSearchParams({ handle: session.handles.control, mode: 'control', history: '1000', name: session.name, draft_scope: fixture.draftScope, engine: 'unified-dev' })}`);
      await page.waitForFunction(() => document.querySelector('.xterm-rows')?.textContent.includes('fixture-live'));
      const before = await requestJSON(fixture.origin + '/__fixture/control');
      if (!await page.locator('.persea-unified-tag').isVisible()) {
        result.visibility = await page.evaluate(() => { const nodes = []; for (let node = document.querySelector('.persea-unified-tag'); node; node = node.parentElement) { const rect = node.getBoundingClientRect(); nodes.push({ tag: node.tagName, class: node.className, hidden: node.hidden, display: getComputedStyle(node).display, width: rect.width, height: rect.height }); } return nodes; });
      }
      let previewRequests = 0;
      let inventoryRequests = 0;
      let agentHistoryRequests = 0;
      page.on('request', req => {
        if (req.url().includes('/api/session-previews')) previewRequests += 1;
        if (req.url().endsWith('/api/inventory')) inventoryRequests += 1;
        if (req.url().includes('/api/agent-sessions')) agentHistoryRequests += 1;
      });
      await page.locator('.persea-unified-tag').click();
      const menu = page.locator('.persea-unified-identity__details'); await menu.locator('.persea-session-switcher__row').last().waitFor();
      assert(agentHistoryRequests === 0, `Opening the identity menu with Info collapsed must not fetch /api/agent-sessions (got ${agentHistoryRequests})`);
      // Topbar SVG icon parity: Quick actions and Compose match Paste's 20x20 SVG icon box.
      const topbarIcons = await page.evaluate(() => {
        const measure = (sel) => {
          const btn = document.querySelector(sel);
          const svg = btn?.querySelector('svg');
          if (!btn || !svg) return null;
          const r = svg.getBoundingClientRect();
          return { width: Math.round(r.width), height: Math.round(r.height), ariaHidden: svg.getAttribute('aria-hidden') };
        };
        return {
          paste: measure('.persea-unified-toolbar-paste'),
          quickActions: measure('.persea-unified-quick-actions'),
          composer: measure('.persea-unified-composer-toggle'),
        };
      });
      assert(topbarIcons.quickActions && topbarIcons.composer
        && topbarIcons.quickActions.width === 20 && topbarIcons.quickActions.height === 20 && topbarIcons.quickActions.ariaHidden === 'true'
        && topbarIcons.composer.width === 20 && topbarIcons.composer.height === 20 && topbarIcons.composer.ariaHidden === 'true'
        && (!topbarIcons.paste || (topbarIcons.paste.width === topbarIcons.quickActions.width && topbarIcons.paste.height === topbarIcons.quickActions.height)),
      `Topbar SVG icon parity broken at ${width}: ${JSON.stringify(topbarIcons)}`);
      const infoToggle = menu.getByRole('button', { name: 'Session info', exact: true });
      assert(await infoToggle.isVisible(), 'Session info disclosure missing');
      assert(await menu.locator('.persea-unified-identity__facts').isHidden(), 'Identity facts crowd the switcher before expansion');
      const sortBtn = menu.locator('.persea-session-switcher__sort');
      assert(await sortBtn.getAttribute('aria-pressed') === 'true' && (await sortBtn.innerText()).includes('Output'), 'Menu must default to Output sort');
      const names = await menu.locator('.persea-session-switcher__session-name').allTextContents();
      assert(names.indexOf('qt2') < names.indexOf('qt10'), 'Menu must sort equal-output ties naturally');
      assert((await menu.locator('.persea-session-switcher__row').evaluateAll(rows => rows.map(r => r.title))).some(text => text.includes('127×30 · 1 attached · Output 1m ago')), 'Menu lost the shared output metadata');
      assert((await menu.locator('.persea-session-switcher__activity:visible').allTextContents()).some(text => text.trim() === '1m'), 'Menu lost compact output time');
      assert((await menu.locator('.persea-session-switcher__meta:visible').count()) === 0, 'Selectable rows must stay compact single-line');
      assert(await menu.locator('.persea-session-switcher__item:has(.persea-session-switcher__row[aria-current="true"]) .persea-session-switcher__preview-btn').isHidden(), 'Current session row must hide the preview eye button');
      assert(previewRequests === 0, 'Opening the switcher must not passively prefetch previews');
      const minTargetPx = width < 1000 ? 43.9 : 23.9;
      const geometry = await menu.evaluate((node, minPx) => {
        const box = el => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height }; };
        const list = node.querySelector('.persea-session-switcher__list'), search = node.querySelector('.persea-session-switcher__search');
        const before = box(search); list.scrollTop = list.scrollHeight; const after = box(search);
        const targets = [...node.querySelectorAll('button,input,summary')].filter(el => el.getClientRects().length && !el.closest('[hidden]'));
        return { menu: box(node), list: box(list), searchBefore: before, searchAfter: after, scroll: list.scrollTop, scrollRange: list.scrollHeight - list.clientHeight, viewport: { width: innerWidth, height: innerHeight }, small: targets.filter(el => { const r = box(el); return r.width < minPx || r.height < minPx; }).map(el => el.getAttribute('aria-label') || el.textContent) };
      }, minTargetPx);
      assert(geometry.menu.left >= 0 && geometry.menu.right <= width + 1 && geometry.menu.bottom <= height + 1, `Menu escaped viewport at ${width}: ${JSON.stringify(geometry)}`);
      // A list longer than the page fills the page: the menu stops only a
      // small margin above the bottom edge, not at a fixed height.
      assert(geometry.scrollRange > 0 && height - geometry.menu.bottom <= 40, `Menu leaves the page height unused at ${width}x${height}: ${JSON.stringify(geometry.menu)}`);
      assert(geometry.scroll > 0 && geometry.searchBefore.top === geometry.searchAfter.top, `Search scrolled out of reach at ${width}`);
      assert(geometry.small.length === 0, `Menu targets too small at ${width}: ${geometry.small.join(', ')}`);
      const list = menu.locator('.persea-session-switcher__list'); await list.evaluate(node => node.scrollTop = 0);
      // On-demand eye preview: expands inline, fetches strictly once on click,
      // swaps cleanly as a single-open accordion, and preserves 44px targets.
      const previewQt1 = menu.getByRole('button', { name: 'Preview output of qt1', exact: true });
      const previewReply1 = page.waitForResponse(response => response.url().includes('/api/session-previews') && response.url().includes('session_id=%24100'));
      await previewQt1.click();
      await previewReply1;
      await menu.locator('.persea-session-switcher__preview:visible .persea-session-switcher__preview-screen', { hasText: 'Fixture session preview.' }).waitFor();
      assert(previewRequests === 1, `Expected 1 on-demand preview request, got ${previewRequests}`);
      assert(await menu.locator('.persea-session-switcher__preview:visible').count() === 1, 'Expected exactly one expanded inline preview');
      const previewTargets = await menu.evaluate(node => [...node.querySelectorAll('.persea-session-switcher__preview:not([hidden]) button')].map(el => { const r = el.getBoundingClientRect(); return { label: el.getAttribute('aria-label'), w: r.width, h: r.height }; }));
      assert(previewTargets.every(t => t.w >= minTargetPx && t.h >= minTargetPx), `Preview controls below ${Math.round(minTargetPx)}px at ${width}: ${JSON.stringify(previewTargets)}`);
      const previewQt2 = menu.getByRole('button', { name: 'Preview output of qt2', exact: true });
      const previewReply2 = page.waitForResponse(response => response.url().includes('/api/session-previews') && response.url().includes('session_id=%24101'));
      await previewQt2.click();
      await previewReply2;
      assert(await menu.locator('.persea-session-switcher__preview:visible').count() === 1, 'Opening a second preview must collapse the first');
      assert(await menu.locator('.persea-session-switcher__preview[hidden] .persea-session-switcher__preview-screen').evaluateAll(nodes => nodes.every(n => n.textContent === '')), 'Collapsing a preview must clear its rendered DOM text');
      assert(previewRequests === 2, `Expected 2 preview requests across two peeks, got ${previewRequests}`);
      // Explicit preview refresh via keyboard Enter issues one fresh GET without
      // touching inventory and keeps focus on the Refresh button.
      const inventoryBeforePreviewRefresh = inventoryRequests;
      const previewRefreshBtn = menu.getByRole('button', { name: 'Refresh preview of qt2', exact: true });
      await previewRefreshBtn.focus();
      const previewReplyRefresh = page.waitForResponse(response => response.url().includes('/api/session-previews') && response.url().includes('session_id=%24101'));
      await previewRefreshBtn.press('Enter');
      await previewReplyRefresh;
      await page.waitForTimeout(50);
      assert(previewRequests === 3, `Expected 3 preview requests after explicit refresh, got ${previewRequests}`);
      assert(inventoryRequests === inventoryBeforePreviewRefresh, 'Refreshing a preview must not issue an inventory GET');
      assert(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Refresh preview of qt2'), 'Keyboard preview refresh must retain focus on the Refresh button');
      if (width === 390 || width === 1440) { phase = 'screenshot'; await page.screenshot({ path: path.join(OUT, `${ENGINE}-menu-preview-${width}.png`), caret: 'initial', animations: 'allow' }); }
      // Escape closes the open preview first while keeping the switcher open,
      // restoring focus to the eye button and clearing preview DOM content.
      await page.keyboard.press('Escape');
      assert(await menu.isVisible() && await menu.locator('.persea-session-switcher__preview:visible').count() === 0, 'Escape must collapse the open preview before closing the switcher');
      assert(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Preview output of qt2'), 'Escape from preview drawer must restore focus to the eye button');
      assert(await menu.locator('.persea-session-switcher__preview-screen').evaluateAll(nodes => nodes.every(n => n.textContent === '')), 'Closing preview must clear rendered terminal output from hidden DOM');
      // Stale-reply race: delay qt3 preview and immediately switch to qt4 before
      // qt3 settles; qt3's late response must never overwrite qt4's preview.
      if (width === 1440) {
        let releaseStale;
        const staleGate = new Promise(resolve => { releaseStale = resolve; });
        await page.route('**/api/session-previews*session_id=%24102*', async route => {
          await staleGate;
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ realm: 'local', server: 'private', session_id: '$102', rows: ['STALE_QT3_OUTPUT'], ansi_rows: ['STALE_QT3_OUTPUT'], width: 127, height: 30, captured_at: Date.now(), truncated: false }),
          });
        });
        await menu.getByRole('button', { name: 'Preview output of qt3', exact: true }).click();
        const qt4Reply = page.waitForResponse(response => response.url().includes('/api/session-previews') && response.url().includes('session_id=%24103'));
        await menu.getByRole('button', { name: 'Preview output of qt4', exact: true }).click();
        await qt4Reply;
        releaseStale();
        await page.waitForTimeout(100);
        const visibleText = await menu.locator('.persea-session-switcher__preview:visible .persea-session-switcher__preview-screen').innerText();
        assert(visibleText.includes('Fixture session preview.') && !visibleText.includes('STALE_QT3_OUTPUT'), `Stale preview response overwrote active preview: ${visibleText}`);
        await page.unroute('**/api/session-previews*session_id=%24102*');
        await menu.getByRole('button', { name: 'Hide preview of qt4', exact: true }).click();
      }
      const previewCountAfterRace = previewRequests;
      const switchButton = menu.getByRole('link', { name: 'Switch to qt1', exact: true });
      await control({ holdInventoryMs: 250 });
      const refreshed = page.waitForResponse(response => response.url().endsWith('/api/inventory'));
      await menu.getByRole('button', { name: 'Refresh sessions', exact: true }).click();
      await switchButton.focus();
      await page.evaluate(() => { window.menuFocusWitness = document.activeElement; });
      await refreshed; await page.waitForTimeout(100); await control({ holdInventoryMs: 0 });
      assert(previewRequests === previewCountAfterRace, 'Refreshing session inventory must not re-fetch previews');
      assert(await page.evaluate(() => document.activeElement === window.menuFocusWitness && window.menuFocusWitness.isConnected), 'Inventory refresh replaced the focused session button');
      await menu.locator('.persea-session-switcher__search').fill('qt20'); assert(await menu.locator('.persea-session-switcher__row').count() === 1, 'Menu search failed');
      // Innermost-first Escape: clears non-empty search before closing the switcher.
      await menu.locator('.persea-session-switcher__search').focus();
      await page.keyboard.press('Escape');
      assert(await menu.isVisible() && await menu.locator('.persea-session-switcher__search').inputValue() === '', 'Escape in non-empty search must clear query first without closing switcher');
      assert(await menu.locator('.persea-session-switcher__row').count() > 1, 'Clearing search via Escape must restore full session list');
      const after = await requestJSON(fixture.origin + '/__fixture/control');
      assert(after.counters.adoptions === before.counters.adoptions && after.counters.refits === before.counters.refits, 'Menu interaction adopted or resized a session');
      assert(after.attachments.flatMap(item => item.inputs).length === before.attachments.flatMap(item => item.inputs).length, 'Menu interaction dispatched terminal input');
      if (width === 390 || width === 1440) { phase = 'screenshot'; await page.screenshot({ path: path.join(OUT, `${ENGINE}-menu-${width}.png`), caret: 'initial', animations: 'allow' }); }
      result.checks.push({ width, height, pass: true, geometry }); await context.close();
    }
    // In Output order (default), recently active sessions lead at scrollTop=0.
    // Switching to Name order restores revealCurrent: opening brings alpha into
    // view inside the list; refresh keeps the operator's scroll; reopening brings
    // alpha back even while the network fails, and never scrolls outside the panel.
    phase = 'reveal-current';
    const revealFixture = await startFixture(UI, { tls: true, extraInventorySessions: extraSessions('aa') });
    try {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, screen: { width: 390, height: 844 }, isMobile: true, hasTouch: true, ignoreHTTPSErrors: true });
      const page = await context.newPage(); page.setDefaultTimeout(7000);
      page.on('console', message => result.console.push({ phase, text: message.text().slice(0,500), type: message.type() })); page.on('pageerror', error => result.errors.push({ phase, text: error.message }));
      const session = (await requestJSON(revealFixture.origin + '/api/inventory')).realms[0].servers[0].sessions[0];
      assert(session.name === 'alpha', 'Reveal fixture changed its current session');
      await page.goto(`${revealFixture.origin}/terminal?engine=unified-dev#${new URLSearchParams({ handle: session.handles.control, mode: 'control', history: '1000', name: session.name, draft_scope: revealFixture.draftScope, engine: 'unified-dev' })}`);
      await page.waitForFunction(() => document.querySelector('.xterm-rows')?.textContent.includes('fixture-live'));
      const menu = page.locator('.persea-unified-identity__details');
      const currentInView = () => menu.evaluate(node => {
        const list = node.querySelector('.persea-session-switcher__list'), row = node.querySelector('.persea-session-switcher__row[aria-current="true"]');
        if (!list || !row) return { scroll: -1, visible: false };
        const a = list.getBoundingClientRect(), b = row.getBoundingClientRect();
        // Rows sit at fractional positions; a sub-pixel overlap is still in view.
        return { scroll: list.scrollTop, visible: b.top >= a.top - 1 && b.bottom <= a.bottom + 1 };
      });
      await page.locator('.persea-unified-tag').click();
      await menu.locator('.persea-session-switcher__row[aria-current="true"]').waitFor();
      await page.waitForTimeout(150);
      let state = await currentInView();
      assert(state.scroll === 0, `Opening in default Output sort must stay at top for latest-output sessions: ${JSON.stringify(state)}`);
      // Toggle Output -> Name sort inside the session switcher without leaving the panel.
      const sortBtn = menu.getByRole('button', { name: 'Sort by latest output', exact: true });
      assert(await sortBtn.getAttribute('aria-pressed') === 'true' && (await sortBtn.innerText()).includes('Output'), 'Sort toggle must start in Output order');
      await sortBtn.click();
      assert(await sortBtn.getAttribute('aria-pressed') === 'false' && (await sortBtn.innerText()).includes('Name'), 'Sort toggle did not switch to Name order');
      await page.locator('.persea-unified-tag').click();
      await page.locator('.persea-unified-tag').click();
      await page.waitForTimeout(150);
      state = await currentInView();
      assert(state.visible && state.scroll > 0, `Opening the panel in Name order did not show the current session: ${JSON.stringify(state)}`);
      await menu.locator('.persea-session-switcher__list').evaluate(node => { node.scrollTop = 0; });
      const refreshed = page.waitForResponse(response => response.url().endsWith('/api/inventory'));
      await menu.getByRole('button', { name: 'Refresh sessions', exact: true }).click(); await refreshed; await page.waitForTimeout(150);
      state = await currentInView();
      assert(state.scroll === 0, `A refresh undid the operator's scroll: ${JSON.stringify(state)}`);
      await page.locator('.persea-unified-tag').click();
      await page.locator('.persea-unified-tag').click();
      await page.waitForTimeout(300);
      state = await currentInView();
      assert(state.visible && state.scroll > 0, `Reopening the panel did not show the current session: ${JSON.stringify(state)}`);
      // The rows the panel already holds are shown at once: the reveal does
      // not wait for a session list read, here one that fails.
      await menu.locator('.persea-session-switcher__list').evaluate(node => { node.scrollTop = 0; });
      await page.locator('.persea-unified-tag').click();
      await page.route('**/api/inventory', route => route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
      await page.locator('.persea-unified-tag').click();
      await page.waitForTimeout(300);
      state = await currentInView();
      assert(state.visible && state.scroll > 0, `A reopened panel waited for the network to show the current session: ${JSON.stringify(state)}`);
      await page.unroute('**/api/inventory');
      await page.locator('.persea-unified-tag').click();
      // Quick actions no longer duplicates the session switcher; it stays concise.
      await page.getByRole('button', { name: 'Quick actions', exact: true }).click();
      assert(await page.getByRole('button', { name: 'Choose another session', exact: true }).count() === 0, 'Quick actions must not duplicate the session switcher');
      await page.getByRole('button', { name: 'Close terminal menu', exact: true }).click();
      await context.close();
      // On a phone in landscape the tag panel scrolls as well as its list:
      // reopening it in Name mode, from held rows while the read fails, shows
      // the whole current row inside the panel; nothing outside the panel moves.
      const landscape = await browser.newContext({ viewport: { width: 844, height: 390 }, screen: { width: 844, height: 390 }, isMobile: true, hasTouch: true, ignoreHTTPSErrors: true });
      const wide = await landscape.newPage(); wide.setDefaultTimeout(7000);
      wide.on('console', message => result.console.push({ phase, text: message.text().slice(0,500), type: message.type() })); wide.on('pageerror', error => result.errors.push({ phase, text: error.message }));
      // A handle opens one page; this page reads a fresh one.
      const fresh = (await requestJSON(revealFixture.origin + '/api/inventory')).realms[0].servers[0].sessions[0];
      await wide.goto(`${revealFixture.origin}/terminal?engine=unified-dev#${new URLSearchParams({ handle: fresh.handles.control, mode: 'control', history: '1000', name: fresh.name, draft_scope: revealFixture.draftScope, engine: 'unified-dev' })}`);
      await wide.waitForFunction(() => document.querySelector('.xterm-rows')?.textContent.includes('fixture-live'));
      const panel = wide.locator('.persea-unified-identity__details');
      const shownInPanel = () => panel.evaluate(node => {
        const list = node.querySelector('.persea-session-switcher__list'), row = node.querySelector('.persea-session-switcher__row[aria-current="true"]');
        const a = list.getBoundingClientRect(), p = node.getBoundingClientRect(), b = row.getBoundingClientRect();
        const top = Math.max(a.top, p.top, 0), bottom = Math.min(a.bottom, p.bottom, innerHeight);
        return { visible: b.top >= top - 1 && b.bottom <= bottom + 1, row: [b.top, b.bottom], shown: [top, bottom] };
      });
      const outsidePanel = () => wide.evaluate(() => [...document.querySelectorAll('*')].filter(node => (node.scrollTop !== 0 || node.scrollLeft !== 0) && !node.closest('.persea-unified-identity__details')).map(node => [node.className, node.scrollTop, node.scrollLeft]).concat([['page', scrollX, scrollY]]));
      await wide.locator('.persea-unified-tag').click();
      await panel.locator('.persea-session-switcher__row[aria-current="true"]').waitFor();
      await panel.getByRole('button', { name: 'Sort by latest output', exact: true }).click();
      await panel.evaluate(node => { node.scrollTop = 0; node.querySelector('.persea-session-switcher__list').scrollTop = 0; });
      await wide.locator('.persea-unified-tag').click();
      await wide.route('**/api/inventory', route => route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
      const still = await outsidePanel();
      await wide.locator('.persea-unified-tag').click();
      await wide.waitForTimeout(300);
      const shown = await shownInPanel();
      assert(shown.visible, `In landscape the reopened panel did not show the whole current row: ${JSON.stringify(shown)}`);
      const moved = await outsidePanel();
      assert(JSON.stringify(moved) === JSON.stringify(still), `Showing the current session scrolled something outside the panel: ${JSON.stringify({ still, moved })}`);
      await landscape.close();
      result.checks.push({ reveal: true, pass: true });
    } finally { await revealFixture.close(); }
    result.unexpectedConsole = result.console.filter(item => !(item.phase === 'screenshot' && /Content Security Policy|CSP|style-src/.test(item.text)));
    assert(result.errors.length === 0 && result.unexpectedConsole.length === 0, 'Menu browser console must be clean'); result.pass = true;
  } catch(error) { result.pass = false; result.failure = String(error); throw error; }
  finally { fs.writeFileSync(path.join(OUT, ENGINE + '-menu.json'), JSON.stringify(result, null, 2) + '\n'); await browser.close(); await fixture.close(); }
  console.log(JSON.stringify({ engine: ENGINE, pass: true, sizes: result.checks.length }));
}
main().catch(error => { console.error(String(error)); process.exitCode = 1; });
