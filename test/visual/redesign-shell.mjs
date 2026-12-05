import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createGuiFixture } from '../gui-fixture.mjs';
import { deterministicUuid } from '../gui-data.mjs';
import { Browser } from './chrome.mjs';
import { desktopScene, jsonReply, pauseResponse } from './desktop-cover-helpers.mjs';
import { captureWorkspaceStates } from './workspace-cover-helpers.mjs';
import { captureRecovery } from './recovery-cover-helpers.mjs';
import { devicesView } from '../../engine/service/devices.mjs';

async function settle(page) {
  await page.eval(async () => {
    await document.fonts.ready;
    await new Promise(resolve => setTimeout(resolve, 50));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.all(document.getAnimations().filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity)
      .map(animation => animation.finished.catch(() => undefined)));
  });
}

async function assertBounds(page) {
  assert.equal(await page.eval(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal(await page.eval(() => [...document.querySelectorAll('[data-conversation-workspace] > .o-panel')].every(node => {
    const rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.right <= innerWidth;
  })), true);
  assert.equal(await page.eval(() => {
    const composer = document.querySelector('.composer-row');
    if (!composer) return true;
    const rect = composer.getBoundingClientRect(), panel = document.querySelector('[data-conversation-panel]').getBoundingClientRect();
    return rect.left >= panel.left && rect.right <= panel.right && rect.top >= panel.top && rect.bottom <= panel.bottom;
  }), true);
}

// The desktop reads the same status payloads that the local Relay+ control route
// returns. Browser sign-in, approval and recovery are reached through the card.
function settingsBoardRoute(scene, language) {
  const data = value => jsonReply({ contract: 'hivem1nd-gui-v3', data: value, meta: {
    requestId: 'settings-board', readAt: new Date().toISOString(), eventCursor: 'visual:1', sync: 'local',
  } });
  const origin = 'https://cosmic.example';
  const pages = Object.fromEntries(['en', 'es'].map(lang => {
    const base = origin + (lang === 'es' ? '/es/' : '/');
    return [lang, { acceptance: base, recovery: base + 'security/' }];
  }));
  const count = scene === 'signed-in-8' ? 8 : scene === 'signed-in-3' ? 3 : 1;
  const computers = count === 8 ? ['DESKTOP', 'LAPTOP', 'OFFICE', 'STUDIO', 'WORKSHOP', 'TRAVEL'] : ['DESKTOP', 'LAPTOP'].slice(0, count);
  const minutesAgo = minutes => new Date(Date.now() - minutes * 60000).toISOString();
  const phone = (name, browser, connected, age) => ({ id: name.toLowerCase(), name, browser, connected, pairedAt: minutesAgo(age),
    expiresAt: minutesAgo(connected ? -60 : 22), endedAt: connected ? null : minutesAgo(22) });
  const devices = devicesView({ self: 'DESKTOP', machines: computers.map(id => ({ id,
    answers: !['LAPTOP', 'STUDIO'].includes(id), heartbeatAt: minutesAgo(id === 'STUDIO' ? 117 : 32) })),
    joined: count === 8 ? Object.fromEntries(computers.map((id, i) => [id, minutesAgo(480 - i * 60)])) : {},
    phones: [phone('Pixel', 'Chrome', true, 450), phone('iPhone', 'Safari', false, 270)].slice(0, count === 8 ? 2 : count === 3 ? 1 : 0),
    sessions: [{ id: 'office-session', machine: 'OFFICE', state: 'running' }] });
  const ready = { state: 'ready', account: { displayName: 'Ana Ríos', email: 'ana@example.com' }, entitled: true,
    plans: [{ key: 'insider', product: 'cosmic', tier: 'insider', label: 'Insider' }], usage: { usedBytes: 38 * 1024 ** 2, poolBytes: 1024 ** 3 },
    devices: [], sync: { state: 'ready' }, keyReady: true, lastSync: minutesAgo(1), signInPending: false };
  const locked = { ...ready, keyReady: false, lastSync: null, pages,
    sync: { state: 'key-required', methods: { password: true, approval: true, phrase: true } } };
  const signedOut = { state: 'signed-out', sync: { state: 'signed-out' }, signInPending: false };
  const policies = [{ id: 'terms', version: '2', path: '/terms/' }, { id: 'privacy', version: '2', path: '/privacy/' }];
  const consent = { state: 'acceptance-required', account: ready.account, policies, pages, sync: { state: 'acceptance-required', policies } };
  let pending = false;
  const approval = { state: 'approval-code', outcome: 'revealed', code: 'K4TN 7QJX 2PSD MV6A', expiresAt: Date.now() + 9 * 60_000 };
  const waiting = scene === 'signed-in-3' ? [
    { id: 'board-review', unitId: 'root:overseer', kind: 'review', shape: 'review' },
    { id: 'board-question', unitId: 'root:adjutant', kind: 'question', shape: 'type' },
  ].map(item => ({ ...item, state: 'pending', position: 1, count: 1, behind: 0 })) : [];
  return async (request, url) => {
    if (request.method === 'GET' && url.pathname === '/api/v1/asks') return data({
      items: waiting, total: waiting.length, conversations: waiting.length, byUnit: Object.fromEntries(waiting.map(item => [item.unitId, 1])), recent: [],
    });
    if (request.method === 'GET' && ['/api/v1/view', '/api/v1/units', '/api/v1/machines', '/api/v1/sync'].includes(url.pathname)) {
      const response = await fetch(url, { headers: request.headers });
      const payload = await response.json();
      if (response.ok) {
        const result = payload.data;
        const units = url.pathname.endsWith('/units') ? result.items : result.units;
        for (const unit of units ?? []) if (unit.id === 'root:overseer') unit.runsIn = { ...unit.runsIn, client: 'claude' };
        if (url.pathname.endsWith('/view')) {
          result.waiting = waiting;
          result.counts.waiting = waiting.length;
          result.machines = result.machines.filter(machine => machine.id === 'DESKTOP');
        } else if (url.pathname.endsWith('/machines')) {
          result.items = result.items.filter(machine => machine.id === 'DESKTOP');
          result.total = result.items.length;
        } else if (url.pathname.endsWith('/sync')) result.pendingChanges = 2;
      }
      return jsonReply(payload, response.status);
    }
    if (request.method === 'GET' && url.pathname === '/api/v1/devices') return data(devices);
    if (request.method === 'GET' && url.pathname === '/api/v1/settings/agents') return data({ items: [
      { id: 'claude', name: 'Claude Code', found: true, cli: { state: 'connected' } },
      { id: 'codex', name: 'Codex', found: true, cli: { state: 'connected' } },
      { id: 'cursor', name: 'Cursor', found: true, cli: { state: 'missing' } },
      { id: 'lyra', name: 'Lyra', found: true },
    ] });
    if (request.method === 'GET' && url.pathname === '/api/v1/settings/accounts') return data({
      clients: { claude: [{ id: 'default', label: 'alex', default: true }], codex: [{ id: 'default', label: 'alex', default: true }] },
    });
    if (request.method !== 'POST' || url.pathname !== '/api/v1/relay-plus') return;
    const { action } = JSON.parse(request.body);
    if (action === 'sign-in') {
      if (scene === 'error') return jsonReply({ error: { code: 'sign_in_failed', message: 'Sign-in did not finish.' } }, 409);
      pending = true;
      return data({ state: 'sign-in-pending', attemptId: deterministicUuid('settings-board-attempt'),
        url: origin + (language === 'es' ? '/es' : '') + '/account/sign-in?device=9f3a' });
    }
    if (action === 'inspect' || action === 'request-approval') return data(approval);
    if (action === 'check-acceptance') return data({ ...consent, resumed: false });
    assert.equal(action, 'status');
    if (['signed-out', 'waiting-browser', 'error'].includes(scene)) return data({ ...signedOut, signInPending: pending });
    if (scene === 'consent') return data(consent);
    if (['password', 'forgot', 'phrase', 'approval'].includes(scene)) return data(locked);
    if (scene === 'read-only') return data({ ...ready, state: 'read-only', entitled: false, sync: { state: 'read-only' } });
    if (scene === 'offline') return data({ ...ready, sync: { state: 'offline' } });
    return data(ready);
  };
}

test('Settings and Relay+ board, each state in both languages and desktop widths', { timeout: 1800000 }, async t => {
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  const browser = await Browser.launch(); t.after(() => browser.close());
  const output = path.resolve('.work/redesign-shell'); await mkdir(output, { recursive: true });
  const scenes = ['signed-out', 'waiting-browser', 'consent', 'password', 'forgot', 'approval', 'phrase', 'signed-in-1',
    'signed-in-3', 'moved-to-appearance', 'signed-in-8', 'read-only', 'offline', 'error'];
  for (const language of ['en', 'es']) for (const width of [1440, 1024]) for (const scene of scenes) {
    await t.test(`${scene} ${width} ${language}`, async context => {
      const view = await desktopScene(context, browser, fixture, language, output, {
        width, route: settingsBoardRoute(scene, language), bridge: 'window.open = () => null;',
      });
      await view.visible('.shell[data-boot="ready"] [data-action="new-conversation"]');
      await view.settings();
      const activeTab = section => `[data-settings-tab="${section}"][aria-current="location"]`;
      await view.visible(activeTab('account'));
      await view.page.waitFor(() => document.querySelector('[data-settings-section="devices"] [data-devices]') &&
        document.querySelectorAll('[data-settings-section="agents"] .settings-summary-row').length >= 4 &&
        !document.querySelector('[data-settings-list] > [role="status"]'));
      const action = { 'waiting-browser': 'sign-in', error: 'sign-in', forgot: 'forgot', approval: 'request-approval', phrase: 'phrase' }[scene];
      if (action) await view.click(`[data-relay-action="${action}"]`);
      const connected = scene.startsWith('signed-in-') || scene === 'moved-to-appearance';
      const state = connected ? 'signed-in' : scene;
      const { page } = view;
      await page.waitFor(expected => document.querySelector('[data-relay-state]')?.dataset.relayState === expected, { args: [state] });
      if (scene === 'password') await page.fill('[data-relay-state="password"] input[type="password"]', 'visual-only');
      if (scene === 'phrase') {
        const fields = '[data-relay-state="phrase"] input[type="password"]';
        assert.equal(await page.eval(sel => document.querySelectorAll(sel).length, fields), 24);
        for (let i = 0; i < 9; i++) {
          await page.eval((sel, index) => document.querySelectorAll(sel)[index].focus(), fields, i);
          await page.type('sample');
        }
        await page.eval(sel => document.querySelectorAll(sel)[9].focus(), fields);
      }
      const section = scene === 'moved-to-appearance' ? 'appearance' : scene === 'signed-in-8' ? 'devices' : 'account';
      if (section !== 'account') await view.click(`[data-settings-tab="${section}"]`);
      if (scene.startsWith('signed-in-')) {
        const count = Number(scene.split('-').at(-1));
        await page.waitFor(n => document.querySelectorAll('[data-settings-section="devices"] [data-device]').length === n, { args: [count] });
        // Settings shows one section at a time (settings tabs): the status and action columns line up inside each section, so each is read
        // in the Account and in the Devices section, then the scene goes back to the section it captures.
        const alignedColumns = async () => {
          const columns = await page.eval(() => {
            const offsets = selector => [...document.querySelectorAll(selector)].filter(node => node.offsetWidth)
              .map(node => Math.round(node.getBoundingClientRect().left));
            return [offsets('.relay-account-row .relay-account-status, .dv-list .dv-row > .dv-state'),
              offsets('.relay-account-row .relay-account-actions, .dv-list .dv-row > .dv-act')];
          });
          for (const offsets of columns) assert.ok(offsets.length >= 1 && Math.max(...offsets) - Math.min(...offsets) <= 1,
            `Settings columns at ${width}px: ${JSON.stringify(offsets)}`);
        };
        const other = section === 'account' ? 'devices' : 'account';
        await alignedColumns();
        await view.click(`[data-settings-tab="${other}"]`); await view.visible(activeTab(other));
        await alignedColumns();
        if (count === 1) {
          await view.click('[data-device-more="DESKTOP"]');
          // The menu and a note beside it never overlap (the DESKTOP row of this computer carries no note now).
          assert.equal(await page.eval(() => {
            const menu = document.querySelector('.dv-menu').getBoundingClientRect(), note = document.querySelector('.dv-note')?.getBoundingClientRect();
            return !note || note.right <= menu.left || note.top >= menu.bottom;
          }), true);
          await view.shot('s4-signed-in-1-menu', activeTab('devices'));
        }
        await view.click(`[data-settings-tab="${section}"]`); await view.visible(activeTab(section));
      }
      if (section === 'appearance') await view.visible('[data-settings-section="appearance"] .look-preview');
      await page.mouseEvent('mouseMoved', width - 2, 2);
      await settle(page);
      assert.equal(await page.eval(() => document.querySelector('.foot-machine[data-answers="false"]') === null), true);
      // Provider names: the board draws the provider as "Claude" (dev-model.mjs:12, the setup card's Provider field; start-copy clientClaude).
      assert.equal(await page.eval(() => document.querySelector('[data-action="change-runs-in"]').textContent.trim()), 'Claude');
      // In Settings the bar is the phone, the pressed Settings icon and the menu, with no count (board dv-kit.mjs bar, main.mjs:1239); the two waiting asks are not drawn there.
      if (scene === 'signed-in-3') assert.equal(await page.eval(() => [document.querySelector('.bar .pill-count'), Boolean(document.querySelector('.bar [data-action="bar-more"]'))]).then(([count, more]) => count === null && more), true);
      if (scene === 'signed-in-8') assert.deepEqual(await page.eval(() => Array.from(document.querySelectorAll('.dv-row'), row => row.dataset.device)),
        ['DESKTOP', 'pixel', 'LAPTOP', 'OFFICE', 'STUDIO', 'iphone', 'WORKSHOP', 'TRAVEL']);
      if (scene === 'consent') assert.equal(await page.eval(() => {
        const reason = document.querySelector('.relay-account-identity span');
        return reason.scrollWidth <= reason.clientWidth && reason.scrollHeight <= reason.clientHeight;
      }), true);
      if (scene === 'phrase') assert.equal(await page.eval(() => Array.from(document.querySelectorAll('.relay-account-words input')).every(input =>
        getComputedStyle(input).borderTopWidth === '0px' && input.getBoundingClientRect().right <= input.parentElement.getBoundingClientRect().right)), true);
      await view.shot('s4-' + scene, activeTab(section));
      assert.equal(await page.eval(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.deepEqual(page.errors, []);
    });
  }
});

// The desktop bar of the Map holds the modes, the phone and the menu; the search has the width of New conversation; the canvas lies on dots;
// the zoom bar is one bordered panel with bare buttons.
async function assertShellParts(page) {
  // Approved row 13 (frame 13.21, B21c) overrides B06's quiet Map bar: the waiting count shows on the Map while something waits, and the
  // fixture's view has five waiting items (gui/app/main.mjs:1050). Notifications and Add stay off the Map bar.
  assert.deepEqual(await page.eval(() => ['[data-action="waiting"]', '[data-action="open-notifications"]', '.add-button'].map(selector => Boolean(document.querySelector(`.bar ${selector}`)))), [true, false, false]);
  assert.equal(await page.eval(() => Boolean(document.querySelector('.bar [data-action="open-phone"]')) && document.querySelector('.bar [data-action="bar-more"]').getBoundingClientRect().width > 0), true);
  assert.deepEqual(await page.eval(() => {
    const button = document.querySelector('[data-action="new-conversation"]').getBoundingClientRect(), search = document.querySelector('.o-search').getBoundingClientRect();
    return [Math.round(button.left - search.left), Math.round(button.right - search.right), Math.round(search.height), Boolean(document.querySelector('.o-search .icon'))];
  }), [0, 0, 36, true]);
  assert.deepEqual(await page.eval(() => {
    const map = document.querySelector('.map');
    return [map.getAttribute('data-canvas'), getComputedStyle(map).backgroundImage.includes('radial-gradient'), getComputedStyle(map, '::before').display];
  }), ['free', true, 'none']);
  assert.deepEqual(await page.eval(() => {
    const bar = document.querySelector('.map-zoom'), buttons = [...bar.querySelectorAll('.map-zoom-button')];
    return [getComputedStyle(bar).borderTopWidth, buttons.length, buttons.every(button => getComputedStyle(button).backgroundColor === 'rgba(0, 0, 0, 0)')];
  }), ['1px', 4, true]);
}

// The empty canvas is the board's one centred block: a 52px mark and one 13px line (dv.css .nx-empty, frame 3-2a "Conversations and notes
// appear here."), no longer two 14px lines at a fixed top.
async function assertEmptyCanvas(page) {
  assert.deepEqual(await page.eval(() => {
    const map = document.querySelector('.map').getBoundingClientRect(), mark = document.querySelector('.canvas-empty-mark').getBoundingClientRect();
    const lines = [...document.querySelectorAll('.canvas-empty p')];
    const bottom = lines.at(-1).getBoundingClientRect().bottom, block = bottom - mark.top;
    return { centred: Math.abs((mark.top - map.top) - (map.height - block) / 2) <= 1, size: [Math.round(mark.width), Math.round(mark.height)], sizes: lines.map(line => getComputedStyle(line).fontSize), icon: Boolean(document.querySelector('.canvas-empty-mark .icon')) };
  }), { centred: true, size: [52, 52], sizes: ['13px'], icon: true });
}

// With saved positions the shell's Map draws near cards: 196x88, one for each agent, at 100%, apart from each other.
async function assertNearCards(page) {
  await page.click('[data-action="zoom-reset"]'); await settle(page);
  const near = await page.eval(() => {
    const cards = [...document.querySelectorAll('.map .canvas-card[data-kind="agent"]')];
    const boxes = cards.map(card => card.getBoundingClientRect());
    const gaps = boxes.flatMap((a, index) => boxes.slice(index + 1).map(b => Math.max(b.left - a.right, a.left - b.right, b.top - a.bottom, a.top - b.bottom)));
    return { zoom: document.querySelector('[data-action="zoom-reset"]').textContent, far: document.querySelectorAll('.canvas-card[data-far="true"]').length, count: cards.length,
      sizes: boxes.map(box => [Math.round(box.width), Math.round(box.height)]), gap: Math.min(...gaps), at: cards.map((card, index) => [card.dataset.unitId, Math.round(boxes[index].left), Math.round(boxes[index].top)]),
      parts: cards.map(card => [Boolean(card.querySelector('.canvas-avatar .icon')), Boolean(card.querySelector('.canvas-title strong')?.textContent), Boolean(card.querySelector('.canvas-title small')), Boolean(card.querySelector('.canvas-activity span'))]) };
  });
  assert.equal(near.zoom, '100%'); assert.equal(near.far, 0); assert.ok(near.count >= 6);
  assert.ok(near.sizes.every(([width, height]) => width === 196 && height === 88), JSON.stringify(near.sizes));
  assert.ok(near.gap >= 16, `cards are ${near.gap}px apart ${JSON.stringify(near.at)}`);
  assert.ok(near.parts.every(part => part.every(Boolean)), 'every near card has its mark, name, runtime line and activity line');
}

async function shellPage(browser, fixture, { language = 'en', count = 'several', width = 1440, phone = false } = {}) {
  const page = await browser.newPage();
  await page.setViewport(width, 900, { language });
  await page.route(() => true, async request => {
    if (![fixture.origin, new URL(fixture.phoneUrl).origin].includes(new URL(request.url).origin)) return 'fail';
    const pathname = new URL(request.url).pathname;
    const messages = /^\/api\/v1\/chats\/[^/]+\/messages$/.test(pathname);
    if (phone || request.method !== 'GET' || !messages && !['/api/v1/view', '/api/v1/layout', '/api/v1/units', '/api/v1/chats', '/api/v1/clusters', '/api/v1/settings', '/api/v1/viewer'].includes(pathname)) return 'continue';
    const response = await fetch(request.url, { headers: request.headers });
    if (!response.ok) return 'continue';
    const payload = await response.json();
    const units = items => count === 0 ? items.filter(unit => unit.role === 'master') : count === 1 ? items.filter(unit => ['master', 'overseer'].includes(unit.role)) : items;
    const chats = items => count === 0 ? [] : count === 1 ? items.filter(chat => chat.kind === 'direct' && chat.members.includes('root:overseer')) : count === 1200
      ? items.concat(Array.from({ length: 1200 }, (_, index) => ({ id: deterministicUuid(`b06-visual-${index}`), kind: 'group', title: `Conversation ${String(index).padStart(4, '0')}`, members: ['root:master', 'root:overseer'], listed: true }))) : items;
    // The Map draws projects (board 6-01): an agent card stands only inside a project, so the fixture's agents are held by one project record, as the
    // sessions scene does. With none or one conversation the Map has no project.
    const project = items => count === 0 || count === 1 ? [] : [{ id: 'cluster-shop', title: 'shop', parentId: null, deleted: false, revision: 'c1', chatId: null, link: { kind: 'repository', projectId: 'shop' },
      members: items.filter(unit => !['master', 'overseer'].includes(unit.role)).map(unit => unit.id), createdAt: '2026-11-10T09:00:00.000Z', updatedAt: '2026-11-10T09:00:00.000Z' }];
    // Every agent card has a saved place: three columns of 196x88 cards with room between them.
    const placed = items => Object.fromEntries(items.filter(unit => !['master', 'overseer'].includes(unit.role)).sort((a, b) => a.id.localeCompare(b.id))
      .map((unit, index) => [unit.id, { x: 40 + index % 3 * 232, y: 40 + Math.floor(index / 3) * 140 }]));
    if (messages) {
      payload.data.items = Array.from({ length: 80 }, (_, index) => ({ id: deterministicUuid(`b06-message-${index}`), channel: 'message',
        ...(index % 3 === 2 ? { authorId: 'root:master', fromId: 'root:master', body: `Is the cart total ready for step ${index}?` } : { authorId: 'root:overseer', fromId: 'root:overseer', body: `Recorded message ${index}. The cart team has a lead and two developers.` }), timestamp: new Date(Date.UTC(2026, 10, 10, 9, index)).toISOString(), read: true }));
      payload.data.total = 80; payload.data.nextCursor = null;
    } else if (pathname.endsWith('/view')) {
      payload.data.units = units(payload.data.units ?? []);
      payload.data.chats = chats(payload.data.chats ?? []);
      payload.data.groups = payload.data.clusters = project(payload.data.units);
      payload.data.layout = { ...payload.data.layout, nodes: placed(payload.data.units) };
    } else if (pathname.endsWith('/layout')) {
      const view = await (await fetch(new URL('/api/v1/view', request.url), { headers: request.headers })).json();
      payload.data.layout = { ...payload.data.layout, nodes: placed(units(view.data.units ?? [])) };
    } else if (pathname.endsWith('/clusters')) {
      const view = await (await fetch(new URL('/api/v1/view', request.url), { headers: request.headers })).json();
      payload.data.items = project(units(view.data.units ?? [])); payload.data.total = payload.data.items.length; payload.data.nextCursor = null;
    } else if (pathname.endsWith('/units') || pathname.endsWith('/chats')) {
      payload.data.items = pathname.endsWith('/units') ? units(payload.data.items ?? []) : chats(payload.data.items ?? []);
      payload.data.total = payload.data.items.length; payload.data.nextCursor = null;
    } else if (pathname.endsWith('/viewer')) payload.data.language = language;
    else if (payload.data.settings) payload.data.settings.language = language;
    return { fulfill: { status: response.status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) } };
  });
  await page.navigate(phone ? fixture.phoneUrl : fixture.desktopUrl);
  await page.waitFor(() => Boolean(document.querySelector('.shell[data-boot="ready"]')));
  await settle(page);
  return page;
}

test('B06 approved conversation shell, responsive columns, long list, locale, retention and reconnect', { timeout: 180000 }, async t => {
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  const browser = await Browser.launch(); t.after(() => browser.close());
  const output = path.resolve('.work/redesign-shell'); await mkdir(output, { recursive: true });
  for (const language of ['en', 'es']) for (const count of [0, 1, 'several', 1200]) await t.test(`${language} ${count}`, async context => {
    const page = await shellPage(browser, fixture, { language, count }); context.after(() => page.close());
    assert.equal(await page.eval(() => Boolean(document.querySelector('[data-conversation-workspace]'))), true);
    assert.equal(await page.eval(() => Boolean(document.querySelector('.inspector'))), false);
    assert.equal(await page.eval(() => Boolean(document.querySelector('[data-unit-id="root:overseer"]'))), false);
    assert.ok(await page.eval(() => document.querySelectorAll('[data-conversation]').length < 50));
    if (count === 1200) {
      await page.focus('[data-conversation-rows]'); await page.press('End');
      assert.equal(await page.eval(() => document.activeElement.getAttribute('aria-posinset') === document.activeElement.getAttribute('aria-setsize')), true);
    }
    await assertShellParts(page);
    if (count === 0) await assertEmptyCanvas(page);
    if (count === 'several') await assertNearCards(page);
    await assertBounds(page);
    await page.screenshot(path.join(output, `${language}-${count}.png`), [1440, 900]);
    assert.deepEqual(page.errors, []); assert.deepEqual(page.failedRequests, []);
  });
  for (const language of ['en', 'es']) await t.test('far view draws circles with their names below at a constant size ' + language, async context => {
    const page = await shellPage(browser, fixture, { language }); context.after(() => page.close());
    await page.click('[data-action="zoom-reset"]');
    for (let step = 0; step < 6 && !(await page.eval(() => document.querySelector('.canvas-card[data-far="true"]'))); step += 1) { await page.click('[data-action="zoom-out"]'); await settle(page); }
    // The cards morph from near to far over a few frames; measure once the morph has ended.
    await page.waitFor(() => [...document.querySelectorAll('.map .canvas-card[data-far="true"]')].every(card => { const box = card.getBoundingClientRect(); return Math.abs(box.width - box.height) < 1; }), { timeout: 5000 });
    await settle(page);
    const far = await page.eval(() => {
      const cards = [...document.querySelectorAll('.map .canvas-card[data-far="true"]')];
      return { count: cards.length, round: cards.every(card => { const box = card.getBoundingClientRect(); return Math.abs(box.width - box.height) < 1 && getComputedStyle(card).borderRadius === '50%'; }),
        below: cards.every(card => card.querySelector('.canvas-far-label').getBoundingClientRect().top >= card.getBoundingClientRect().bottom - 1),
        zoom: Number.parseInt(document.querySelector('[data-action="zoom-reset"]').textContent, 10), width: Math.round(cards[0].getBoundingClientRect().width), label: getComputedStyle(cards[0].querySelector('.canvas-far-label')).fontSize };
    });
    assert.ok(far.count >= 6 && far.round && far.below, JSON.stringify(far)); assert.ok(far.zoom < 70);
    assert.ok(far.width >= 30 && far.width <= 46, `a far circle is ${far.width}px`);
    await page.screenshot(path.join(output, language === 'en' ? 'far.png' : 'far-es.png'), [1440, 900]);
  });
  for (const [width, language] of [[1024, 'en'], [1024, 'es'], [800, 'en'], [800, 'es']]) await t.test(`narrow desktop ${width} ${language}`, async context => {
    const page = await shellPage(browser, fixture, { width, language }); context.after(() => page.close());
    await assertBounds(page); await page.screenshot(path.join(output, `desktop-${width}${language === 'en' ? '' : `-${language}`}.png`), [width, 900]);
  });
  await t.test('phone stays restricted even when wide', async context => {
    const page = await shellPage(browser, fixture, { phone: true, width: 1200 }); context.after(() => page.close());
    assert.equal(await page.eval(() => Boolean(document.querySelector('[data-conversation-workspace]'))), false);
    assert.equal(await page.eval(() => Boolean(document.querySelector('[data-action="new-conversation"]'))), false);
    await page.screenshot(path.join(output, 'phone-wide.png'), [1200, 900]);
  });
  await t.test('draft, selection and scroll survive switching and stream reconnect', async context => {
    const page = await shellPage(browser, fixture); context.after(() => page.close());
    await page.waitFor(() => Boolean(document.querySelector('[data-composer][data-chat]')));
    // The place is kept once the messages are drawn: before that the list cannot be scrolled.
    await page.waitFor(() => { const host = document.querySelector('.transcript'); return host && host.scrollHeight - host.clientHeight > 400; });
    await page.fill('[data-composer]', 'Retain this draft');
    await page.eval(() => {
      const input = document.querySelector('[data-composer]'); input.setSelectionRange(2, 7);
      const host = document.querySelector('.transcript');
      host.scrollTop = 180; host.dispatchEvent(new Event('scroll'));
    });
    await page.click('[data-conversation="project:shop:executor-shop"]');
    await page.waitFor(() => document.querySelector('[data-conversation-header]')?.dataset.conversationHeader === 'project:shop:executor-shop');
    await page.click('[data-conversation="root:overseer"]');
    await page.waitFor(() => document.querySelector('[data-composer]')?.value === 'Retain this draft');
    assert.deepEqual(await page.eval(() => { const input = document.querySelector('[data-composer]'); return [input.selectionStart, input.selectionEnd]; }), [2, 7]);
    assert.equal(await page.eval(() => document.querySelector('.transcript').scrollTop), 180);
    fixture.control.disconnectStreams();
    await page.waitFor(() => Boolean(document.querySelector('[data-service-banner]')));
    await page.waitFor(() => !document.querySelector('[data-service-banner]'), { timeout: 30000 });
    assert.equal(await page.eval(() => document.querySelector('[data-composer]').value), 'Retain this draft');
    await settle(page); await assertBounds(page);
    await page.screenshot(path.join(output, 'retained-reconnected.png'), [1440, 900]);
  });
  await t.test('wide phone and retained draft in Spanish', async context => {
    const wide = await desktopScene(context, browser, fixture, 'es', output, { phone: true, width: 1200 });
    await wide.shot('phone-wide', '.shell[data-layout="phone"] [data-phone-list]');
    const page = await shellPage(browser, fixture, { language: 'es' }); context.after(() => page.close());
    const draft = 'Conservar este borrador';
    await page.waitFor(() => Boolean(document.querySelector('[data-composer][data-chat]')));
    await page.fill('[data-composer]', draft);
    await page.click('[data-conversation="project:shop:executor-shop"]');
    await page.waitFor(() => document.querySelector('[data-conversation-header]')?.dataset.conversationHeader === 'project:shop:executor-shop');
    await page.click('[data-conversation="root:overseer"]');
    await page.waitFor(value => document.querySelector('[data-composer]')?.value === value, { args: [draft] });
    fixture.control.disconnectStreams();
    await page.waitFor(() => Boolean(document.querySelector('[data-service-banner]')));
    await page.waitFor(() => !document.querySelector('[data-service-banner]'), { timeout: 30000 });
    await page.waitFor(value => document.documentElement.lang === 'es' && document.querySelector('[data-composer]')?.value === value, { args: [draft] });
    await settle(page); await assertBounds(page);
    await page.screenshot(path.join(output, 'retained-reconnected-es.png'), [1440, 900]);
  });
});

test('desktop entry, embedded host, search and Settings states', { timeout: 600000 }, async t => {
  const browser = await Browser.launch(); t.after(() => browser.close());
  const output = path.resolve('.work/redesign-shell'); await mkdir(output, { recursive: true });
  for (const language of ['en', 'es']) {
    const fixture = await createGuiFixture(); t.after(() => fixture.close());
    const open = (context, options) => desktopScene(context, browser, fixture, language, output, options);
    await t.test('reading and failed read ' + language, async context => {
      const read = pauseResponse();
      const { shot } = await open(context, { route: async (request, url) => {
        if (url.pathname !== '/api/v1/view') return;
        await read.promise;
        return jsonReply({ error: { code: 'service_unavailable', message: language === 'es' ? 'No se pudo leer la carpeta.' : 'The folder could not be read.' } }, 503);
      } });
      try { await shot('boot-reading', '.opening-stage[aria-busy="true"]'); } finally { read.release(); }
      await shot('boot-failed', '.opening-failure [data-action="retry-boot"]');
    });
    await t.test('session link required ' + language, async context => {
      const { shot } = await open(context, { signedOut: true });
      await shot('desktop-session-ended', '[data-desktop-signed-out]');
    });
    await t.test('embedded shell ' + language, async context => {
      // The host reports status through its normal desktop preload contract. The
      // two external products themselves run outside this shell.
      const { action, page, shot } = await open(context, { bridge: `window.hivem1nd = {
        embeddedUpdate() {}, onEmbeddedStatus(handler) {
          const notify = event => handler(event.detail);
          window.addEventListener('fixture-embedded-status', notify);
          return () => window.removeEventListener('fixture-embedded-status', notify);
        }
      };` });
      for (const [mode, app] of [['blueprint', 'blueprint'], ['document', 'void']]) {
        await action('mode-' + mode);
        await shot(app + '-opening', '[data-embedded-app="' + app + '"][data-embedded-state="loading"]');
        await page.eval(app => window.dispatchEvent(new CustomEvent('fixture-embedded-status', { detail: { app, state: 'unavailable' } })), app);
        await shot(app + '-unavailable', '[data-embedded-app="' + app + '"] [data-action="retry-embedded-app"]');
      }
    });
    await t.test('conversation list ' + language, async context => {
      // Archived is offered only when something is archived (board 3-1), so the archived read answers with one archived conversation.
      const { page, action, shot, visible } = await open(context, { route: async (request, url) => {
        if (request.method !== 'GET' || url.pathname !== '/api/v1/chats' || url.searchParams.get('archived') !== 'true') return;
        const base = await (await fetch(new URL('/api/v1/chats', url), { headers: request.headers })).json();
        base.data.items = base.data.items.slice(0, 1).map(chat => ({ ...chat, archived: true, listed: false })); base.data.total = 1; base.data.nextCursor = null;
        return jsonReply(base);
      } });
      await visible('[data-conversation="root:overseer"]');
      // A search with no result says only "No matches." and has no button; Archived goes while a search is typed (board 4-13a, 3-1).
      await page.fill('[data-conversation-search]', 'zzzzmissing');
      await shot('conversation-no-match', '[data-empty="conversations"].o-nomatch');
      await page.fill('[data-conversation-search]', '');
      await action('archived-chats');
      await shot('conversation-archive', '[data-action="archived-chats"][aria-pressed="true"]');
    });
    await t.test('settings read, recover, browse and review ' + language, async context => {
      const read = pauseResponse();
      let first = true;
      const { settings, page, shot, click, action, visible } = await open(context, {
        route: async (request, url) => {
          if (request.method !== 'GET') return;
          if (url.pathname === '/api/v1/settings/content' && first) {
            await read.promise; first = false;
            return jsonReply({ error: { code: 'service_unavailable', message: 'Unavailable' } }, 503);
          }
          if (url.pathname === '/api/v1/settings/accounts') return jsonReply({ data: { clients: { claude: [], codex: [
            { id: 'default', label: 'Codex', home: 'C:/Users/example/.codex', default: true },
            { id: 'work', label: 'Studio', home: 'C:/Projects/Studio', default: false },
          ] }, setup: { codex: { default: { state: 'connected' }, work: { state: 'missing' } } } },
            contract: 'hivem1nd-gui-v3', meta: { requestId: 'visual', readAt: new Date().toISOString(), eventCursor: 'visual:1', sync: 'local' } });
          if (!['/api/v1/view', '/api/v1/settings/agents', '/api/v1/settings/projects'].includes(url.pathname)) return;
          const response = await fetch(url, { headers: request.headers }), data = await response.json();
          if (!response.ok) return jsonReply(data, response.status);
          if (url.pathname.endsWith('/view')) data.data.issues = [{ code: 'corrupt_resource', path: 'shop/tasks/cart.md', message: 'The task could not be projected.' }];
          if (url.pathname.endsWith('/agents')) data.data.items = [
            { id: 'cursor', name: 'Cursor', found: true, mode: 'auto', cli: { state: 'changes-needed', changes: 2 }, app: { state: 'missing' } },
            { id: 'codex', name: 'Codex', found: true, cli: { state: 'connected' }, app: { state: 'connected', name: 'Codex' } },
            { id: 'copilot', name: 'Copilot', found: false },
          ];
          if (url.pathname.endsWith('/projects')) data.data.clusterLinks = [
            { clusterId: 'shop', title: 'Shop', kind: 'folder', available: true, localPath: 'C:/Projects/Shop' },
            { clusterId: 'design', title: 'Design', kind: 'repository', available: false },
            { clusterId: 'work', title: 'Studio', kind: 'none' },
          ];
          return jsonReply(data);
        }
      });
      await settings();
      try { await shot('settings-loading', '[data-settings-list] > [role="status"]'); } finally { read.release(); }
      await shot('settings-error', '[data-settings-list] > [role="alert"]');
      await action('retry-settings');
      await click('[data-settings-tab="advanced"]');
      await visible('[data-action="settings-startup"]:enabled');
      await shot('settings-advanced', '[data-settings-section="advanced"] h2');
      await action('settings-issues-toggle'); await shot('settings-issue-files', '[data-issue-files]:not([hidden]) li');
      await shot('settings-locations', '[data-settings-group="locations"] [data-mind-folder]');
      await click('[data-settings-tab="account"]');
      await shot('settings-relay-plus', '[data-settings-section="account"] [data-relay-state]');
      await click('[data-settings-tab="advanced"]');
      await action('settings-restart'); await shot('service-details', 'dialog[open][data-service-details]'); await page.press('Escape');
      await action('settings-machine'); await shot('settings-machines', '.settings-machine-menu [aria-checked="true"]');
      await page.press('Escape');
      await action('settings-tab-agents');
      await click('[data-disclosure="settings-agents"] > summary');
      await shot('settings-agents', '[data-agent="copilot"]');
      assert.equal(await page.eval(() => Array.from(document.querySelectorAll('.settings-agent-row')).every(row => {
        const bounds = row.getBoundingClientRect();
        return Array.from(row.children).every(child => child.getBoundingClientRect().right <= bounds.right);
      })), true);
      await shot('settings-accounts', '[data-account="codex:work"]');
      for (const [button, name, selector] of [
        ['settings-account-add-codex', 'account-add', '[data-form="settings-account"] input'],
        ['settings-account-remove-codex-work', 'account-remove', '[data-settings-account-remove]'],
        ['settings-find-copilot', 'agent-find', '[data-form="settings-find"] input'],
        ['settings-disconnect-codex', 'agent-disconnect', '[data-settings-disconnect]'],
      ]) {
        await action(button);
        await shot(name, selector);
        await page.press('Escape');
      }
      await action('settings-review-cursor'); await shot('settings-review', 'dialog[open][data-settings-review] [data-review-change]');
      await click('dialog[open] details summary'); await shot('settings-review-details', 'dialog[open] details[open] pre');
      await action('settings-review-cancel'); await action('settings-review-all');
      await shot('settings-review-all', 'dialog[open][data-settings-review-all] [data-review-agent][open]');
      await action('settings-review-cancel');
      // Projects left Settings, Advanced (settings.mjs renderAdvanced: "Advanced: Locations, Service, then Content. Projects left Advanced."): the project
      // link list, the link form, its menu and its search are no longer drawn here, so those four captures (settings-projects, project-link,
      // settings-project-menu, settings-project-no-match) are not taken; the folder of a project is a field of the project panel (board 6.8).
      await click('[data-settings-tab="advanced"]');
      await click('[data-disclosure="settings-content"] > summary'); await shot('settings-content', '[data-preference-instructions]');
      await page.fill('[data-preference-instructions]', language === 'es' ? 'Revisar las pruebas.' : 'Review the tests.');
      await shot('settings-content-unsaved', '[data-action="settings-save-content"]:enabled');
    });
    await captureWorkspaceStates(t, open, language, fixture.root);
    await captureRecovery(t, browser, fixture, output, language);
  }
});
