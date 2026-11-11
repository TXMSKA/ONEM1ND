import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createCanvasCard, createCanvasGroup } from '../../engine/service/canvas.mjs';
import { createCanvasConnection } from '../../engine/service/canvas-connections.mjs';
import { postMailbox } from '../../engine/service/chats.mjs';
import { readProjection } from '../../engine/service/projection.mjs';
import { patchLayout } from '../../engine/service/units.mjs';
import { openLedger } from '../../engine/sync/limits.mjs';
import { dispose, makeCoreFixture } from '../core-fixture.mjs';
import { Browser } from './chrome.mjs';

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
  context.ledger = openLedger({ ...context, machine: fixture.machine });
  const state = path.join(fixture.paths.mind, 'user/state'), gui = path.join(fixture.paths.mind, 'user/gui');
  await mkdir(state, { recursive: true }); await mkdir(gui, { recursive: true });
  for (const [name, role, lead] of [['lead', 'overlord', ''], ['one', 'executor', 'root:lead'], ['two', 'executor', 'root:lead'], ['overseer', 'overseer', '']])
    await writeFile(path.join(state, `${name}.md`), `unit: ${name}\nunit-id: root:${name}\nrole: ${role}\nstate: in\nmachine: ${fixture.machine}\n${lead ? `lead-id: ${lead}\n` : ''}\nRecorded activity for ${name}.\n`);
  const boardId = randomUUID();
  await writeFile(path.join(gui, 'resources.json'), JSON.stringify({ format: 'hivem1nd-resources-v1', resources: [
    { id: boardId, kind: 'blueprint', title: 'Cart flow', project: 'shop', path: 'docs/flows/cart.json' },
  ] }));
  const repo = await createCanvasCard(context, { kind: 'repository', resourceId: 'shop' });
  const board = await createCanvasCard(context, { kind: 'board', resourceId: boardId });
  const note = await createCanvasCard(context, { kind: 'note', title: 'Shipping', text: 'Free shipping over 50 waits for the next version.' });
  for (const [from, to] of [['root:one', 'root:two'], ['root:two', 'root:one']])
    await createCanvasConnection(context, { from: `agent:${from}`, to: `agent:${to}`, kind: 'handoff' });
  await createCanvasConnection(context, { from: 'agent:root:two', to: note.ref, kind: 'context' });
  await patchLayout(context, { expectedRevision: null, nodes: { 'root:lead': { x: 28, y: 150 }, 'root:one': { x: 330, y: 64 }, 'root:two': { x: 372, y: 256 } },
    cards: { [repo.ref]: { x: 612, y: 196 }, [board.ref]: { x: 560, y: 400 }, [note.ref]: { x: 36, y: 300 } } });
  await createCanvasGroup(context, { title: 'Shop team', members: ['agent:root:lead', 'agent:root:one', 'agent:root:two', repo.ref, board.ref, note.ref] });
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
    assert.equal(await page.eval(() => document.querySelectorAll('[data-card-ref]').length), 6);
    assert.equal(await page.eval(() => Boolean(document.querySelector('[data-unit-id="root:overseer"]'))), false);
    await settle(page);
    const before = await page.eval(() => getComputedStyle(document.querySelector('[data-unit-id="root:one"]')).borderColor);
    await page.hover('[data-unit-id="root:one"]'); await settle(page);
    assert.notEqual(await page.eval(() => getComputedStyle(document.querySelector('[data-unit-id="root:one"]')).borderColor), before);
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
