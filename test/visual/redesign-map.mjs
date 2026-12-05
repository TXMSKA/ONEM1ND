import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createCanvasCard } from '../../engine/service/canvas.mjs';
import { createGroup } from '../../engine/service/groups.mjs';
import { createCanvasConnection } from '../../engine/service/canvas-connections.mjs';
import { postMailbox } from '../../engine/service/chats.mjs';
import { readProjection } from '../../engine/service/projection.mjs';
import { patchLayout } from '../../engine/service/units.mjs';
import { openLedger } from '../../engine/sync/limits.mjs';
import { dispose, makeCoreFixture } from '../core-fixture.mjs';
import { Browser } from './chrome.mjs';
import { captureRequestedTeam } from './team-helpers.mjs';

async function settle(page) {
  await page.eval(async () => {
    await document.fonts.ready;
    await new Promise(resolve => setTimeout(resolve, 50));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.all(document.getAnimations().filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity)
      .map(animation => animation.finished.catch(() => undefined)));
  });
}

async function world(t) {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  await mkdir(path.join(fixture.root, 'shop'), { recursive: true });
  const context = { store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now, projects: [{ name: 'shop', localPath: path.join(fixture.root, 'shop') }],
    principal: { audience: 'desktop', unitId: 'root:master' } };
  // The Map draws projects (groups) with their agents inside, and notes; a repository or a board has no card on it (board 6-10, 6-11).
  context.ledger = openLedger({ ...context, machine: fixture.machine });
  const state = path.join(fixture.paths.mind, 'user/state'), gui = path.join(fixture.paths.mind, 'user/gui');
  await mkdir(state, { recursive: true }); await mkdir(gui, { recursive: true });
  for (const [name, role, lead] of [['lead', 'overlord', ''], ['one', 'executor', 'root:lead'], ['two', 'executor', 'root:lead'], ['overseer', 'overseer', '']])
    await writeFile(path.join(state, `${name}.md`), `unit: ${name}\nunit-id: root:${name}\nrole: ${role}\nstate: in\nmachine: ${fixture.machine}\n${lead ? `lead-id: ${lead}\n` : ''}\nRecorded activity for ${name}.\n`);
  const boardId = randomUUID();
  await writeFile(path.join(gui, 'resources.json'), JSON.stringify({ format: 'hivem1nd-resources-v1', resources: [
    { id: boardId, kind: 'blueprint', title: 'Cart flow', project: 'shop', path: 'docs/flows/cart.json' },
  ] }));
  const note = await createCanvasCard(context, { kind: 'note', title: 'Shipping', text: 'Free shipping over 50 waits for the next version.' });
  for (const [from, to] of [['root:one', 'root:two'], ['root:two', 'root:one']])
    await createCanvasConnection(context, { from: `agent:${from}`, to: `agent:${to}`, kind: 'handoff' });
  await createCanvasConnection(context, { from: 'agent:root:two', to: note.ref, kind: 'context' });
  await patchLayout(context, { expectedRevision: null, nodes: { 'root:lead': { x: 28, y: 150 }, 'root:one': { x: 330, y: 64 }, 'root:two': { x: 372, y: 256 } },
    cards: { [note.ref]: { x: 36, y: 300 } } });
  await createGroup(context, { title: 'Shop team', members: ['root:lead', 'root:one', 'root:two'] });
  const root = path.resolve('gui/app'), files = new Set(await readdir(root));
  let snapshot = await readProjection(context);
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://127.0.0.1');
      if (url.pathname === '/api/v1/view') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ contract: 'hivem1nd-gui-v3', data: snapshot, meta: { requestId: randomUUID(), readAt: new Date().toISOString(), eventCursor: 'fixture:1', sync: 'local' } }));
        return;
      }
      if (url.pathname === '/') {
        response.writeHead(200, { 'content-type': 'text/html' });
        response.end(`<!doctype html><html data-look="modern"><head><link rel="stylesheet" href="/app/styles.css"></head><body>
          <main class="shell" data-layout="desktop" style="display:block;padding:16px"><section class="map" style="width:100%;height:calc(100vh - 32px)"></section></main>
          <script type="module">
          import { createMap, renderMap, applyCanvasEvent } from '/app/map.mjs';
          import { createStore, loadSnapshot } from '/app/state.mjs';
          import { createApi } from '/app/api.mjs';
          const store=createStore(), api=createApi({location,fetch:window.fetch.bind(window)});api.token='isolated-fixture';
          await loadSnapshot(store,api);const map=createMap({store}), host=document.querySelector('.map');
          window.canvasTest={map,store,render:()=>renderMap(document,host,map),reload:async()=>{await loadSnapshot(store,api);store.view.settings.language=document.documentElement.lang;},event:event=>applyCanvasEvent(map,event)};
          window.canvasTest.render();
          </script></body></html>`);
        return;
      }
      const name = url.pathname.slice('/app/'.length);
      if (!url.pathname.startsWith('/app/') || !files.has(name)) { response.writeHead(404); response.end(); return; }
      response.writeHead(200, { 'content-type': name.endsWith('.mjs') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'font/woff2' });
      response.end(await readFile(path.join(root, name)));
    } catch { response.writeHead(500); response.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { origin: `http://127.0.0.1:${server.address().port}`, async send() {
    const start = fixture.events.length;
    await postMailbox({ ...context, principal: { audience: 'agent', unitId: 'root:one' } }, 'root:two', { body: 'The cart total is ready.' });
    snapshot = await readProjection(context);
    return fixture.events.slice(start).filter(event => ['message.created', 'notification.changed'].includes(event.name))
      .map(event => ({ name: event.name, envelope: { data: event.data } }));
  } };
}

test('B09 renderer shows typed free cards, actual service delivery, permission badges, far geometry and reduced motion', { timeout: 180000 }, async t => {
  const fixture = await world(t), browser = await Browser.launch();
  t.after(() => browser.close());
  const output = path.resolve('.work/redesign-map'); await mkdir(output, { recursive: true });
  for (const language of ['en', 'es']) for (const reduced of [false, true]) await t.test(`${language} reduced motion ${reduced}`, async context => {
    const page = await browser.newPage(); context.after(() => page.close());
    await page.route(() => true, request => new URL(request.url).origin === fixture.origin ? 'continue' : 'fail');
    await page.setViewport(1440, 900, { language });
    await page.setMedia([{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }]);
    await page.navigate(fixture.origin);
    await page.waitFor(() => Boolean(window.canvasTest));
    await page.eval(lang => { document.documentElement.lang = lang; window.canvasTest.store.view.settings.language = lang; window.canvasTest.render(); }, language);
    assert.equal(await page.eval(() => document.querySelectorAll('[data-card-ref]').length), 4, 'three agents and one note');
    assert.equal(await page.eval(() => Boolean(document.querySelector('[data-unit-id="root:overseer"]'))), false);
    await settle(page);
    const before = await page.eval(() => getComputedStyle(document.querySelector('[data-unit-id="root:one"]')).borderColor);
    await page.hover('[data-unit-id="root:one"]'); await settle(page);
    // The colour moves with a transition; the first page of a run may not have finished it yet.
    await page.waitFor(before => getComputedStyle(document.querySelector('[data-unit-id="root:one"]')).borderColor !== before, { args: [before], message: 'the hovered card changes its border' });
    await page.screenshot(path.join(output, `${language}-${reduced}-near.png`), [1440, 900]);
    const events = await fixture.send();
    assert.ok(events.some(event => event.name === 'message.created'));
    await page.eval(async records => { await window.canvasTest.reload(); for (const event of records) window.canvasTest.event(event); window.canvasTest.render(); }, events);
    assert.ok(await page.eval(() => Boolean(document.querySelector('[data-message-id]'))));
    if (reduced) assert.equal(await page.eval(() => document.querySelector('[data-message-id]').dataset.motion), 'static');
    await page.eval(() => { window.canvasTest.map.positions['root:two'] = { x: 372, y: 500 }; window.canvasTest.render(); });
    await page.screenshot(path.join(output, `${language}-${reduced}-delivery-moved.png`), [1440, 900]);
    await page.eval(() => {
      window.canvasTest.store.view.waiting = [{ id: 'visual-permission', state: 'pending', kind: 'approval', approvalId: 'visual-permission', unitId: 'root:two' }];
      window.canvasTest.store.indexes.units.get('root:two').unread = 2; window.canvasTest.render();
    });
    assert.equal(await page.eval(() => document.querySelector('[data-unit-id="root:two"] [data-badge="pending"]').textContent), '1');
    await settle(page); await page.screenshot(path.join(output, `${language}-${reduced}-permission.png`), [1440, 900]);
    await page.eval(() => { window.canvasTest.map.view.zoom = 0.64; window.canvasTest.render(); });
    await page.waitFor(() => window.canvasTest.map.canvasFar.value === 1); await settle(page);
    assert.equal(await page.eval(() => document.querySelector('[data-unit-id="root:one"]').dataset.far), 'true');
    assert.equal(await page.eval(() => document.querySelector('.canvas-wire').getAttribute('d').includes('C')), false);
    await page.hover('[data-unit-id="root:one"]');
    await page.waitFor(() => Boolean(document.querySelector('[data-tools-for="agent:root:one"]')));
    assert.ok(await page.eval(() => {
      const name = document.querySelector('[data-unit-id="root:one"] .canvas-far-label').getBoundingClientRect();
      const tools = document.querySelector('[data-tools-for="agent:root:one"]').getBoundingClientRect();
      return tools.bottom <= name.top || tools.top >= name.bottom;
    }), 'the toolbar leaves the selected name visible');
    const labelSize = await page.eval(() => getComputedStyle(document.querySelector('.canvas-far-label')).fontSize);
    await page.screenshot(path.join(output, `${language}-${reduced}-far.png`), [1440, 900]);
    await page.eval(() => { window.canvasTest.map.view.zoom = 0.5; window.canvasTest.render(); }); await settle(page);
    assert.equal(await page.eval(() => getComputedStyle(document.querySelector('.canvas-far-label')).fontSize), labelSize);
    await page.eval(() => { window.canvasTest.map.view.zoom = 0.79; window.canvasTest.render(); });
    await page.waitFor(() => window.canvasTest.map.canvasFar.value === 0); await settle(page);
    assert.equal(await page.eval(() => document.querySelector('[data-unit-id="root:one"]').dataset.far), 'false');
    assert.deepEqual(page.errors, []);
    assert.deepEqual(page.failedRequests, []);
  });
});

test('desktop creation menus and Pending badge in English and Spanish', { timeout: 180000 }, async t => {
  const fixture = await world(t), browser = await Browser.launch();
  t.after(() => browser.close());
  const output = path.resolve('.work/redesign-map');
  await mkdir(output, { recursive: true });
  for (const language of ['en', 'es']) {
    const page = await browser.newPage();
    try {
      await page.setViewport(1440, 900, { language });
      await page.navigate(fixture.origin);
      await page.waitFor(() => Boolean(window.canvasTest));
      await page.eval(async language => {
        const { mount, renderShell, dispose } = await import('/app/main.mjs');
        const { createPagedList } = await import('/app/lists.mjs');
        const root = document.createElement('main');
        root.id = 'app';
        document.body.replaceChildren(root);
        const app = await mount(root, { location: new URL('/gui/menu-scene', location.href), history: { replaceState() {} },
          fetch: async () => { throw new Error('Offline menu scene'); } });
        Object.assign(app, { layout: 'desktop', language, store: window.canvasTest.store });
        app.api.token = 'isolated-fixture';
        app.store.audience = 'desktop';
        app.store.capabilities = ['unit.create', 'chat.manage', 'unit.connect', 'layout.write'];
        const units = app.store.view.units.filter(unit => unit.role !== 'overseer');
        app.store.view = { ...app.store.view, units, allUnits: units, settings: { ...app.store.view.settings, language } };
        app.unitList = Object.assign(createPagedList({ api: app.api, store: app.store, name: 'units', route: '/units' }),
          { catalog: units, items: units, status: 'ready', total: units.length });
        for (const [id, unit] of app.store.indexes.units) if (unit.role === 'overseer') app.store.indexes.units.delete(id);
        const cluster = { id: 'shop-team', title: 'Shop', members: ['root:one'], revision: 'scene' };
        app.asks = { total: 1, items: [{ id: 'review', unitId: 'root:one', position: 1, state: 'pending', kind: 'review' }] };
        window.prepareMenuScene = name => {
          app.store.indexes.groups.clear();
          if (name !== 'drop-empty') app.store.indexes.groups.set(cluster.id, cluster);
          app.mode = 'map';
          renderShell(app);
        };
        window.showMenuScene = name => {
          const map = app.mapState, box = root.querySelector('.map').getBoundingClientRect();
          const point = { x: box.left + box.width / 2, y: box.top + box.height / 3 };
          if (name === 'more') root.querySelector('[data-action="bar-more"]').click();
          else if (name === 'canvas') map.controller.canvasMenu({ x: 0, y: 0 }, point);
          else if (name.startsWith('card-')) {
            const card = map.canvasModel.cards.find(card => card.kind === name.slice(5));
            map.controller.cardMenu(card, point);
          } else if (name.startsWith('drop-')) map.onConnectDrop({ source: 'root:one', ...point });
          else if (name === 'unit') map.onContextMenu({ kind: 'unit', id: 'root:one', ...point });
          else if (name === 'cluster') map.onContextMenu({ kind: 'cluster', id: cluster.id, ...point });
          else map.onContextMenu({ kind: 'map', ...point });
        };
        window.addEventListener('pagehide', () => dispose(app), { once: true });
      }, language);
      for (const [name, selector] of Object.entries({
        map: 'context-create-overseer', unit: 'context-new-report', cluster: 'context-add-agent', canvas: 'context-new-note',
        'drop-agent': 'context-new-executor', 'drop-empty': 'context-new-cluster',
        'card-note': 'context-remove', 'card-agent': 'context-open', more: 'context-waiting', // a repository or a board has no card on the Map (board 6-11); the agent card's menu is board 6-05a
      })) {
        await page.eval(name => window.prepareMenuScene(name), name);
        // An agent outside every project has no card on the Map (board 6-10), so the empty-drop scene waits for the Map only.
        await page.waitFor(name => Boolean(document.querySelector('.shell[data-mode="map"][data-boot="ready"] .map[data-canvas="free"]' +
          (name === 'drop-empty' ? '' : ' [data-unit-id="root:one"]'))), { args: [name] });
        await page.eval(name => window.showMenuScene(name), name);
        await page.waitFor(action => Boolean(document.querySelector('[data-action="' + action + '"]')), { args: [selector] });
        if (name === 'more') assert.equal(await page.eval(() => document.querySelector('.context-badge').textContent), '1');
        await page.screenshot(path.join(output, language + '-menu-' + name + '.png'), [1440, 900]);
        await page.press('Escape');
      }
    } finally { await page.close(); }
  }
});

test("board 2.2 shows the team created from the person's request", { timeout: 240000 }, captureRequestedTeam);
