'use strict';
const fs = require('fs'), path = require('path');
const { startCohesionFixture, session } = require('./dashboard_cohesion_fixture.cjs');
const playwright = require(process.env.PERSEA_PLAYWRIGHT_MODULE || require.resolve('playwright'));
const ENGINE = process.env.PERSEA_DASHBOARD_ENGINE || 'chromium';
const OUT = process.env.PERSEA_DASHBOARD_EVIDENCE || path.join(require('os').tmpdir(), 'persea-terminal-tests', 'run_dashboard_recent_browser');
const assert = (value, message) => { if (!value) throw Error(message); };

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const fixture = await startCohesionFixture();
  const browser = await playwright[ENGINE].launch({ headless: true, ...(ENGINE === 'chromium' ? { executablePath: require('./browser_path.cjs')(), args: ['--no-sandbox'] } : {}) });
  const evidence = { engine: ENGINE, viewports: [], console: [], pageErrors: [] }; let phase = 'setup';
  try {
    fixture.state.sessions = [1, 2, 3, 4, 5, 6].map(n => session('local', n, { name: `tm${n + 1}`, height: 24 }));
    fixture.state.others = [];
    fixture.state.aliases = fixture.state.sessions.slice(0, 3).map((s, i) => ({ alias_id: `recent-${i}`, display_alias: ['Build', 'Shell', 'Tasks'][i], revision: 1, state: 'active', realm: s.realm, server: s.server, session_name: s.name, session_incarnation: s.authority }));
    for (const shape of [{ name: 'small', width: 320, height: 568 }, { name: 'phone', width: 390, height: 844 }, { name: 'large', width: 430, height: 932 }, { name: 'landscape', width: 844, height: 390 }, { name: 'desktop', width: 1280, height: 800 }]) {
      phase = `${shape.name}:setup`;
      const context = await browser.newContext({ viewport: { width: shape.width, height: shape.height }, hasTouch: shape.name !== 'desktop', isMobile: shape.name !== 'desktop', ignoreHTTPSErrors: true });
      const original = fixture.state.sessions.slice();
      await context.addInitScript(({ sessions }) => {
        const key = s => { const a = s.authority; return JSON.stringify([a.realm, a.server, a.selector_kind, a.selector_value, a.boot_id, a.session_id, a.uid, a.server_pid, a.server_start, a.session_created]); };
        const at = Date.now();
        localStorage.setItem('persea-terminal.session-discovery.v1', JSON.stringify({ pinned: [], recent: sessions.map((s, i) => ({ scope: key(s), name: s.name, at: at - i * 1000 })) }));
        localStorage.setItem('persea-terminal.last-session.v1', JSON.stringify({ draftScope: key(sessions[0]), name: sessions[0].name, realm: sessions[0].realm, server: sessions[0].server, at }));
      }, { sessions: original });
      const page = await context.newPage();
      page.on('console', m => evidence.console.push({ phase, type: m.type(), text: m.text(), location: m.location() }));
      page.on('pageerror', e => evidence.pageErrors.push({ phase, message: String(e) }));
      await page.goto(`${fixture.origin}/?resume=1`);
      const visibleCards = page.locator('#dashboard-sessions .dashboard-content .session-card:not([hidden])');
      await page.waitForFunction(() => document.querySelectorAll('#dashboard-sessions .dashboard-content .session-card').length === 6);

      // Duplicate top Recent pane is removed; ?resume=1 opens Sessions in Recent mode and focuses first Open once.
      assert(await page.locator('.dashboard-recent').count() === 0, `${shape.name}: duplicate Recent landing pane must be removed`);
      assert(await page.locator('#dashboard-sessions .dashboard-list-modes button[data-mode="recent"]').getAttribute('aria-pressed') === 'true', `${shape.name}: ?resume=1 did not select Recent mode`);
      assert(await visibleCards.count() === 6, `${shape.name}: Recent mode must list all 6 recent sessions`);
      assert(await visibleCards.locator('.session-recreated-badge:visible').count() === 0, `${shape.name}: exact recent sessions must not show Recreated badge`);
      const titles = await visibleCards.locator('.session-name').allTextContents();
      assert(titles.slice(0, 3).join(',') === 'Build,Shell,Tasks', `${shape.name}: Recent order or alias titles changed: ${titles}`);
      assert(await visibleCards.first().locator('.session-open-action').evaluate(el => document.activeElement === el), `${shape.name}: resume launch did not focus the first Recent Open action`);
      assert(!fixture.state.requests.some(r => r.method === 'POST' && /session-adoptions|sessions$/.test(r.path)), `${shape.name}: passive Recent performed an authority action`);

      for (const mode of ['Favorites', 'Recent', 'All']) {
        await page.locator('#dashboard-sessions .dashboard-list-modes').getByRole('button', { name: mode, exact: true }).click();
        assert(await page.locator('#dashboard-sessions .dashboard-toolbar').evaluate(el => el.getBoundingClientRect().right <= innerWidth && document.documentElement.scrollWidth <= innerWidth), `${shape.name}: ${mode} toolbar overflows`);
      }

      phase = `${shape.name}:output-default`;
      const listed = () => page.locator('#dashboard-sessions .dashboard-content .session-card:not([hidden])').evaluateAll(cards => cards.map(card => card.querySelector('.session-tmux-name')?.textContent || card.querySelector('.session-name')?.textContent));
      const refreshed = async () => {
        const from = fixture.state.requests.length;
        await page.evaluate(() => document.querySelector('.dashboard-refresh').click());
        await page.waitForFunction(() => !document.querySelector('.dashboard-refresh').hasAttribute('aria-busy'), undefined, { timeout: 10_000 });
        for (const deadline = Date.now() + 5_000; !fixture.state.requests.slice(from).some(r => r.path === '/api/workspaces');) {
          assert(Date.now() < deadline, `${shape.name}: manual refresh did not read workspaces`); await page.waitForTimeout(25);
        }
      };
      const now = Math.floor(Date.now() / 1000);
      [60, 5, -3600, 60, undefined, 30].forEach((ago, i) => { if (ago === undefined) delete fixture.state.sessions[i].output_activity; else fixture.state.sessions[i].output_activity = now - ago; });
      await refreshed();
      assert((await page.locator('.dashboard-sort-toggle').textContent()) === 'Output', `${shape.name}: default sort must be Output`);
      assert((await listed()).join(',') === 'tm3,tm7,tm2,tm5,tm4,tm6', `${shape.name}: default All order is not latest output first: ${await listed()}`);
      assert(await page.locator('#dashboard-sessions .dashboard-results').textContent() === '6 live sessions', `${shape.name}: All is not a full list`);
      for (const [index, name, ago, order] of [[4, 'tm6', 0, 'tm6,tm3,tm7,tm2,tm5,tm4'], [0, 'tm2', 100, 'tm6,tm3,tm7,tm5,tm2,tm4']]) {
        phase = `${shape.name}:output-alias-${name}`;
        fixture.state.inventoryDelay = 800;
        fixture.state.sessions[index].output_activity = now - ago;
        const moved = refreshed();
        const row = page.locator('#dashboard-sessions .dashboard-content .session-card').filter({ has: page.getByRole('button', { name: `Edit alias for ${name}`, exact: true }) });
        await row.getByRole('button', { name: `Edit alias for ${name}`, exact: true }).click();
        const draft = row.getByRole('textbox', { name: `Alias for ${name}`, exact: true });
        await draft.fill('Moving draft');
        await moved;
        fixture.state.inventoryDelay = 0;
        assert((await listed()).join(',') === order, `${shape.name}: Output sort did not re-sort after a refresh: ${await listed()}`);
        assert(await row.locator('.session-alias-dialog').evaluate(el => el.open && el.matches(':modal')), `${shape.name}: moving ${name} ended the alias editor's modal state`);
        assert(await draft.inputValue() === 'Moving draft' && await draft.evaluate(el => document.activeElement === el), `${shape.name}: moving ${name} lost the alias draft or its focus`);
        await page.keyboard.press('Escape');
        assert(!await row.locator('.session-alias-dialog').evaluate(el => el.open), `${shape.name}: Escape did not close the moved alias editor of ${name}`);
      }
      const reads = () => fixture.state.requests.filter(r => r.path !== '/api/session-previews').length, beforeSwitch = reads();
      await page.locator('.dashboard-sort-toggle').click();
      assert(reads() === beforeSwitch, `${shape.name}: sort toggle made a request of its own`);
      assert((await page.locator('.dashboard-sort-toggle').textContent()) === 'Name', `${shape.name}: sort toggle did not switch to Name`);
      assert((await listed()).join(',') === 'tm2,tm3,tm4,tm5,tm6,tm7', `${shape.name}: Name sort lost alphabetical order: ${await listed()}`);
      await page.locator('.dashboard-sort-toggle').click();
      assert((await page.locator('.dashboard-sort-toggle').textContent()) === 'Output', `${shape.name}: sort toggle did not return to Output`);

      phase = `${shape.name}:main-pagination`;
      const extraSessions = [7, 8, 9, 10, 11, 12].map(n => session('local', n, { name: `tm${n + 1}`, height: 24, output_activity: now - 120 - n }));
      fixture.state.sessions = [...fixture.state.sessions, ...extraSessions];
      await refreshed();
      const serverPager = page.locator('.server-card .dashboard-pager').first();
      assert(await serverPager.isVisible(), `${shape.name}: server pager must appear when > 10 sessions exist`);
      assert((await listed()).length === 10, `${shape.name}: page 1 of server list must show 10 sessions`);
      assert(await page.locator('#dashboard-sessions .dashboard-results').textContent() === '12 live sessions', `${shape.name}: total count must reflect all 12 sessions across pages`);
      await serverPager.getByRole('button', { name: /Next page of/, exact: false }).click();
      assert((await listed()).length === 2, `${shape.name}: page 2 of server list must show remaining 2 sessions`);
      await serverPager.getByRole('button', { name: /Previous page of/, exact: false }).click();
      assert((await listed()).length === 10, `${shape.name}: returning to page 1 must show 10 sessions`);
      fixture.state.sessions = original;
      fixture.state.sessions.forEach(s => { s.output_activity = now - 70; });
      await refreshed();
      assert(await serverPager.isHidden(), `${shape.name}: server pager must hide when <= 10 sessions`);

      phase = `${shape.name}:previews-and-alias`;
      const mainRow = page.locator('#dashboard-sessions .dashboard-content .session-card').filter({ has: page.locator('.session-tmux-name', { hasText: /^tm2$/ }) });
      const favorite = mainRow.locator('.session-pin');
      await favorite.click();
      await page.waitForFunction(() => [...document.querySelectorAll('.session-card')].filter(card => card.querySelector('.session-tmux-name')?.textContent === 'tm2').every(card => card.querySelector('.session-pin')?.getAttribute('aria-pressed') === 'true'));
      await favorite.click();
      await page.waitForFunction(() => [...document.querySelectorAll('.session-card')].filter(card => card.querySelector('.session-tmux-name')?.textContent === 'tm2').every(card => card.querySelector('.session-pin')?.getAttribute('aria-pressed') === 'false'));
      await mainRow.getByRole('button', { name: 'Session information for tm2', exact: true }).click();
      await page.waitForFunction(() => [...document.querySelectorAll('.session-card[data-session-scope]')].some(el => el.querySelector('.session-tmux-name')?.textContent === 'tm2' && !el.querySelector('.session-detail').hidden && el.querySelector('.session-preview-screen').textContent.includes('Snapshot')));
      const modalTrigger = mainRow.locator('.session-preview-row-button');
      await modalTrigger.click();
      await page.getByRole('button', { name: 'Close output preview', exact: true }).click();
      assert(await modalTrigger.evaluate(el => document.activeElement === el), `${shape.name}: preview lost focus return`);
      const edit = mainRow.getByRole('button', { name: 'Edit alias for tm2', exact: true });
      await edit.click();
      const aliasDialog = mainRow.locator('.session-alias-dialog');
      await aliasDialog.getByRole('textbox', { name: 'Alias for tm2', exact: true }).fill('Build changed');
      await aliasDialog.getByRole('button', { name: 'Save alias for tm2', exact: true }).click();
      await page.waitForFunction(() => [...document.querySelectorAll('.session-card')].filter(card => card.querySelector('.session-tmux-name')?.textContent === 'tm2').every(card => card.querySelector('.session-name')?.textContent === 'Build changed'));
      assert(!await aliasDialog.isVisible() && await edit.evaluate(el => document.activeElement === el), `${shape.name}: alias save did not close dialog and return focus`);
      await edit.click(); await aliasDialog.getByRole('textbox', { name: 'Alias for tm2', exact: true }).fill('Build');
      await aliasDialog.getByRole('button', { name: 'Save alias for tm2', exact: true }).click();
      await page.waitForFunction(() => [...document.querySelectorAll('.session-card')].filter(card => card.querySelector('.session-tmux-name')?.textContent === 'tm2').every(card => card.querySelector('.session-name')?.textContent === 'Build'));
      await mainRow.getByRole('button', { name: 'Session information for tm2', exact: true }).click();

      phase = `${shape.name}:settings`;
      await page.locator('.dashboard-navigation').getByRole('button', { name: 'Settings', exact: true }).click();
      assert(await page.getByRole('combobox', { name: 'Recent sessions on the Sessions tab', exact: true }).count() === 0, `${shape.name}: separate Recent max-items menu should be removed`);
      assert(await page.locator('#dashboard-sessions .dashboard-toolbar .scrollback-control').count() === 0, `${shape.name}: default scrollback stayed in the session toolbar`);
      await page.locator('.dashboard-navigation').getByRole('button', { name: 'Sessions', exact: true }).click();

      phase = `${shape.name}:restart`;
      await page.locator('#dashboard-sessions .dashboard-list-modes').getByRole('button', { name: 'Recent', exact: true }).click();
      fixture.state.sessions = original.map(s => ({ ...s, authority: { ...s.authority, boot_id: 'restarted', server_pid: 99, server_start: 999, session_created: s.authority.session_created + 1000 } }));
      fixture.state.aliases = [];
      await page.getByRole('button', { name: 'Refresh sessions', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('#dashboard-sessions .dashboard-content .session-card:not([hidden]) .session-name')?.textContent === 'tm2');
      assert(await visibleCards.count() === 6, `${shape.name}: restart lost uniquely named Recent sessions`);
      assert(await visibleCards.locator('.session-recreated-badge:visible').count() === 6, `${shape.name}: restarted Recent sessions must display Recreated badges`);

      const duplicate = { ...fixture.state.sessions[0], authority: { ...fixture.state.sessions[0].authority, session_id: '$99', session_created: 9090 }, session_id: '$99' };
      fixture.state.sessions.push(duplicate);
      await page.getByRole('button', { name: 'Refresh sessions', exact: true }).click();
      await page.waitForFunction(() => document.querySelectorAll('#dashboard-sessions .dashboard-content .session-card').length === 7);
      assert(!((await visibleCards.locator('.session-name').allTextContents()).includes('tm2')), `${shape.name}: ambiguous same-name Recent guessed a successor`);

      if (shape.name === 'desktop') {
        phase = `${shape.name}:search-keyboard-nav`;
        await page.locator('#dashboard-sessions .dashboard-list-modes').getByRole('button', { name: 'All', exact: true }).click();
        const search = page.locator('#dashboard-sessions .dashboard-search-input');
        await search.focus();
        await page.keyboard.press('ArrowDown');
        const firstActive = await page.evaluate(() => {
          const input = document.querySelector('#dashboard-sessions .dashboard-search-input');
          const active = document.querySelector('#dashboard-sessions .dashboard-content .session-card[data-keyboard-active="true"]');
          return { activeId: active?.id ?? '', descendant: input?.getAttribute('aria-activedescendant') ?? '' };
        });
        assert(firstActive.activeId !== '' && firstActive.activeId === firstActive.descendant, `Dashboard search ArrowDown must highlight first card and set aria-activedescendant (${JSON.stringify(firstActive)})`);
        await page.keyboard.press('End');
        const lastActive = await page.evaluate(() => {
          const cards = [...document.querySelectorAll('#dashboard-sessions .dashboard-content .session-card:not([hidden])')];
          const active = document.querySelector('#dashboard-sessions .dashboard-content .session-card[data-keyboard-active="true"]');
          return active === cards.at(-1);
        });
        assert(lastActive, 'Dashboard search End must jump to last visible card');
        await page.keyboard.press('Home');
        const homeActive = await page.evaluate(() => {
          const cards = [...document.querySelectorAll('#dashboard-sessions .dashboard-content .session-card:not([hidden])')];
          const active = document.querySelector('#dashboard-sessions .dashboard-content .session-card[data-keyboard-active="true"]');
          return active === cards[0];
        });
        assert(homeActive, 'Dashboard search Home must jump to first visible card');
        await page.keyboard.press('Escape');
        assert(await page.locator('#dashboard-sessions .dashboard-content .session-card[data-keyboard-active="true"]').count() === 0, 'Escape must clear keyboard-active highlight on Dashboard search');

        phase = `${shape.name}:inline-favorite-error`;
        fixture.state.favoritesStatus = 503;
        const firstMainCard = page.locator('#dashboard-sessions .dashboard-content .session-card').first();
        await firstMainCard.locator('.session-pin').click();
        await page.waitForFunction(() => document.querySelector('#dashboard-sessions .dashboard-content .session-card .session-unified-status[data-favorite-error="true"]') !== null, undefined, { timeout: 5_000 });
        fixture.state.favoritesStatus = 200;
        await page.getByRole('button', { name: 'Refresh sessions', exact: true }).click();
        await page.waitForFunction(() => document.querySelector('#dashboard-sessions .dashboard-content .session-card .session-unified-status[data-favorite-error="true"]') === null, undefined, { timeout: 5_000 });
      }

      // Verify 4-tab navigation (Sessions · Agents · Workspaces · Settings) across EVERY selected state at every viewport down to 320px!
      phase = `${shape.name}:tabs`;
      const tabWidthsBaseline = [];
      for (const tabName of ['Sessions', 'Agents', 'Workspaces', 'Settings']) {
        await page.locator('.dashboard-navigation').getByRole('button', { name: tabName, exact: true }).click();
        const layout = await page.locator('.dashboard-navigation').evaluate(nav => [...nav.children].map(el => {
          const span = el.querySelector('span') || el;
          const range = document.createRange();
          range.selectNodeContents(span);
          const box = el.getBoundingClientRect();
          const tRect = range.getBoundingClientRect();
          return { text: el.textContent.trim(), box: box.width, height: box.height, textWidth: tRect.width, textHeight: tRect.height, lineHeight: parseFloat(getComputedStyle(el).lineHeight), wrap: getComputedStyle(el).whiteSpace };
        }));
        assert(layout.length === 4, `${shape.name}: expected 4 top-level nav tabs, got ${layout.length}`);
        assert(layout.every(t => t.textWidth <= t.box + 0.5 && t.wrap === 'nowrap' && t.textHeight < t.lineHeight * 1.5 && t.height >= 43.9), `${shape.name} (${tabName}): dashboard tabs wrap, clip, or shrink: ${JSON.stringify(layout)}`);
        if (tabWidthsBaseline.length === 0) tabWidthsBaseline.push(...layout.map(t => t.box));
        else assert(layout.every((t, i) => Math.abs(t.box - tabWidthsBaseline[i]) <= 1.0), `${shape.name} (${tabName}): tab width shifted on selection: ${JSON.stringify(layout.map(t => t.box))} vs ${JSON.stringify(tabWidthsBaseline)}`);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
        assert(!overflow, `${shape.name} (${tabName}): dashboard overflowed the viewport`);
      }
      evidence.viewports.push({ ...shape, tabWidths: tabWidthsBaseline });
      fixture.state.sessions = original;
      fixture.state.aliases = original.slice(0, 3).map((s, i) => ({ alias_id: `recent-${i}`, display_alias: ['Build', 'Shell', 'Tasks'][i], revision: 1, state: 'active', realm: s.realm, server: s.server, session_name: s.name, session_incarnation: s.authority }));
      await context.close();
    }
    assert(evidence.pageErrors.length === 0, `Page errors: ${JSON.stringify(evidence.pageErrors)}`);
    const unexpectedConsole = evidence.console.filter(item => !(item.phase.endsWith(':inline-favorite-error') && /\b503\b/.test(item.text)));
    assert(unexpectedConsole.length === 0, `Console findings: ${JSON.stringify(unexpectedConsole)}`);
    fs.writeFileSync(path.join(OUT, `recent-${ENGINE}.json`), JSON.stringify(evidence, null, 2));
    console.log(`Recent & 4-tab Nav ${ENGINE}: PASS (${evidence.viewports.length} viewports, default output sort, pagination, restart resolution, zero nav shift/overflow down to 320px)`);
  } finally { await browser.close(); await fixture.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
