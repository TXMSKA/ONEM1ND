import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createCanvasCard, createCanvasGroup, patchCanvasCard, patchCanvasGroup, readCanvas, removeCanvasRecord } from '../../engine/service/canvas.mjs';
import { createGroup } from '../../engine/service/groups.mjs';
import { createCanvasConnection, removeCanvasConnection } from '../../engine/service/canvas-connections.mjs';
import { readAttachments } from '../../engine/service/editors.mjs';
import { CoreError } from '../../engine/service/identity.mjs';
import { readDetail, readProjection } from '../../engine/service/projection.mjs';
import { patchLayout } from '../../engine/service/units.mjs';
import { openLedger } from '../../engine/sync/limits.mjs';
import { dispose, makeCoreFixture } from '../core-fixture.mjs';
import { createGuiFixture } from '../gui-fixture.mjs';
import * as canvasController from '../../gui/app/canvas-controller.mjs';
import * as mapModule from '../../gui/app/map.mjs';
import { Browser, until } from './chrome.mjs';

// B10: the gestures of the free canvas in a real browser against the real canvas domain: the hover tools, the menu, a held card, a wire,
// a marquee and its group, a note being edited, the far view with its connections, and Fit. Chrome is headless and every request stays on
// the fixture's origin. Captures go to .work/redesign-gestures at 1440x900 and 1024x768 in English and Spanish.

const META = () => ({ requestId: randomUUID(), readAt: new Date().toISOString(), eventCursor: 'fixture:1', sync: 'local' });
const WORDS = {
  // The canvas menu of board 6-02a: Conversation, Note, Project, Paste, Fit. The selection bar of a pick: Message, Move, Delete (start-copy.mjs mapMessage, mapMove, mapDelete).
  en: { tools: ['Open', 'Message', 'More'], menu: ['Conversation', 'Note', 'Project', 'Paste', 'Fit'], bar: ['Message', 'Move', 'Delete'], selected: '3 selected' },
  es: { tools: ['Abrir', 'Enviar mensaje', 'Más'], menu: ['Conversación', 'Nota', 'Proyecto', 'Pegar', 'Ajustar'], bar: ['Mensaje', 'Mover', 'Eliminar'], selected: '3 seleccionados' },
};

async function settle(page) {
  await page.eval(async () => {
    await document.fonts.ready;
    await new Promise(resolve => setTimeout(resolve, 60));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

async function world(t) {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  await mkdir(path.join(fixture.root, 'shop'), { recursive: true });
  await mkdir(path.join(fixture.root, 'docs'), { recursive: true });
  const context = { store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now, projects: [{ name: 'shop', localPath: path.join(fixture.root, 'shop') }, { name: 'docs', localPath: path.join(fixture.root, 'docs') }],
    principal: { audience: 'desktop', unitId: 'root:master' } };
  context.ledger = openLedger({ ...context, machine: fixture.machine });
  const state = path.join(fixture.paths.mind, 'user/state'), gui = path.join(fixture.paths.mind, 'user/gui');
  await mkdir(state, { recursive: true }); await mkdir(gui, { recursive: true });
  for (const [name, role, lead] of [['lead', 'overlord', ''], ['one', 'executor', 'root:lead'], ['two', 'executor', 'root:lead'], ['overseer', 'overseer', '']])
    await writeFile(path.join(state, `${name}.md`), `unit: ${name}\nunit-id: root:${name}\nrole: ${role}\nstate: in\nmachine: ${fixture.machine}\n${lead ? `lead-id: ${lead}\n` : ''}\nRecorded activity for ${name}.\n`);
  const boardId = randomUUID();
  await writeFile(path.join(gui, 'resources.json'), JSON.stringify({ format: 'hivem1nd-resources-v1', resources: [{ id: boardId, kind: 'blueprint', title: 'Cart flow', project: 'shop', path: 'docs/flows/cart.json' },
    { id: randomUUID(), kind: 'blueprint', title: 'Home page', project: 'shop', path: 'docs/flows/home.json' }] }));
  // The Map draws projects (groups) with their agents inside, and notes; a repository or a board has no card on it (board 6-10, 6-11), so the agents
  // stand in one project and the pick of a marquee is moved or deleted, not grouped (the selection bar of board 6-05b).
  const note = await createCanvasCard(context, { kind: 'note', title: 'Shipping', text: 'Free shipping over 50 waits for the next version.' });
  await createGroup(context, { title: 'Shop team', members: ['root:lead', 'root:one', 'root:two'] });
  await createCanvasConnection(context, { from: 'agent:root:one', to: 'agent:root:two', kind: 'handoff' });
  await patchLayout(context, { expectedRevision: null, nodes: { 'root:lead': { x: 28, y: 150 }, 'root:one': { x: 330, y: 64 }, 'root:two': { x: 372, y: 256 } },
    cards: { [note.ref]: { x: 36, y: 300 } } });
  const root = path.resolve('gui/app'), files = new Set(await readdir(root));
  const writes = [];
  const reply = (response, status, data) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify({ contract: 'hivem1nd-gui-v3', data, meta: META() })); };
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://127.0.0.1');
      if (url.pathname.startsWith('/api/v1/')) {
        const route = url.pathname.slice('/api/v1'.length), method = request.method;
        const chunks = []; for await (const chunk of request) chunks.push(chunk);
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
        try {
          if (method !== 'GET') writes.push({ method, route, body });
          let result;
          if (route === '/view') result = await readProjection(context);
          else if (route === '/canvas') result = await readCanvas(context);
          else if (route === '/layout') result = method === 'PATCH' ? (await patchLayout(context, body), await readDetail(context, 'layout')) : await readDetail(context, 'layout');
          else if (route === '/canvas/cards') result = await createCanvasCard(context, body);
          else if (route === '/canvas/groups') result = await createCanvasGroup(context, body);
          else if (route === '/canvas/connections') result = await createCanvasConnection(context, body);
          else if (route.startsWith('/canvas/cards/')) result = method === 'PATCH' ? await patchCanvasCard(context, route.split('/').pop(), body) : await removeCanvasRecord(context, 'cards', route.split('/').pop(), body);
          else if (route.startsWith('/canvas/groups/')) result = method === 'PATCH' ? await patchCanvasGroup(context, route.split('/').pop(), body) : await removeCanvasRecord(context, 'groups', route.split('/').pop(), body);
          else if (route.startsWith('/canvas/connections/')) result = await removeCanvasConnection(context, route.split('/').pop(), body);
          else if (/^\/editors\/[^/]+\/attachments$/.test(route)) result = await readAttachments(context, route.split('/')[2]);
          else { reply(response, 404, null); return; }
          reply(response, method === 'POST' ? 201 : 200, result);
        } catch (error) {
          const status = error instanceof CoreError ? error.status : 500;
          response.writeHead(status, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ contract: 'hivem1nd-gui-v3', error: { code: error.code ?? 'failed', message: error.message }, meta: META() }));
        }
        return;
      }
      if (url.pathname === '/') {
        response.writeHead(200, { 'content-type': 'text/html' });
        response.end(`<!doctype html><html data-look="modern"><head><link rel="stylesheet" href="/app/styles.css"></head><body>
          <main class="shell" data-layout="desktop" style="display:block;padding:16px"><section class="map" style="width:100%;height:calc(100vh - 32px)"></section></main>
          <script type="module">
          import { createMap, renderMap } from '/app/map.mjs';
          import { createStore, loadSnapshot } from '/app/state.mjs';
          import { createApi } from '/app/api.mjs';
          import { openContextMenu } from '/app/hierarchy.mjs';
          import { startText } from '/app/start-copy.mjs';
          const store = createStore(), api = createApi({ location, fetch: window.fetch.bind(window) }); api.token = 'isolated-fixture';
          await loadSnapshot(store, api);
          store.capabilities = ['layout.write', 'unit.connect', 'unit.create', 'chat.manage'];
          const map = createMap({ store }), host = document.querySelector('.map'), log = [];
          // The app adds the New project entry (main.mjs extraCanvasItems): the same label, the same id.
          Object.assign(map, { api, persist: true, openMenu: spec => openContextMenu(document, spec), confirm: async () => true,
            extraCanvasItems: () => [{ id: 'new-cluster', glyph: 'plus', accessibleLabel: startText(document.documentElement.lang, 'menuNewClusterFull'), label: startText(document.documentElement.lang, 'menuNewCluster'), run: () => log.push(['new-project']) }],
            onNewConversation: input => log.push(['conversation', input]), onOpen: id => log.push(['open', id]), onSelect: id => log.push(['select', id]), onMessage: id => log.push(['message', id]),
            onGroupMessage: ids => log.push(['group-message', ids]), onDelete: input => log.push(['delete', input]) });
          const at = (ref, fx = 0.5, fy = 0.5) => { const box = map.canvasModel.byRef.get(ref).box, rect = host.getBoundingClientRect();
            return { x: rect.left + map.view.x + (box.x + box.w * fx) * map.view.zoom, y: rect.top + map.view.y + (box.y + box.h * fy) * map.view.zoom }; };
          const stage = (wx, wy) => { const rect = host.getBoundingClientRect(); return { x: rect.left + map.view.x + wx * map.view.zoom, y: rect.top + map.view.y + wy * map.view.zoom }; };
          window.canvasTest = { map, store, host, log, at, stage, render: () => renderMap(document, host, map) };
          renderMap(document, host, map);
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
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); }));
  return { origin: `http://127.0.0.1:${server.address().port}`, context, writes, note };
}

async function openCanvas(browser, fixture, { width, height, language, reduced = false }) {
  const page = await browser.newPage();
  await page.route(() => true, request => new URL(request.url).origin === fixture.origin ? 'continue' : 'fail');
  await page.setViewport(width, height, { language });
  await page.setMedia([{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }]);
  await page.navigate(fixture.origin);
  await page.waitFor(() => Boolean(window.canvasTest));
  await page.eval(lang => { document.documentElement.lang = lang; window.canvasTest.store.view.settings = { ...(window.canvasTest.store.view.settings ?? {}), language: lang }; window.canvasTest.render(); }, language);
  await settle(page);
  return page;
}

const at = (page, ref, fx = 0.5, fy = 0.5) => page.eval((r, a, b) => window.canvasTest.at(r, a, b), ref, fx, fy);
const text = (page, selector) => page.eval(sel => [...document.querySelectorAll(sel)].map(node => node.textContent.trim()), selector);
// What the bar of a pick covers, measured on screen: frames (their whole area), frame names, cards and the zoom bar; and whether it is inside the stage.
const barReport = page => page.eval(() => {
  const box = node => { const b = node.getBoundingClientRect(); return { left: b.left, top: b.top, right: b.right, bottom: b.bottom }; };
  const hit = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
  const bar = document.querySelector('.canvas-selbar'), stage = box(document.querySelector('.map'));
  if (!bar) return null;
  const mine = box(bar), parts = { frame: [...document.querySelectorAll('.canvas-frame')].map(box), name: [...document.querySelectorAll('.canvas-frame-title')].map(box),
    card: [...document.querySelectorAll('.canvas-card')].map(box), zoom: [...document.querySelectorAll('.map-zoom')].map(box) };
  return { inside: mine.left >= stage.left && mine.right <= stage.right && mine.top >= stage.top && mine.bottom <= stage.bottom, over: Object.entries(parts).filter(([, list]) => list.some(item => hit(mine, item))).map(([name]) => name) };
});
// The marquee over the cards at the top left: the pick and its bar. There is no Group on the bar any more (a group is a project, board 6-02a).
async function pickCards(page) {
  const a = await page.eval(() => window.canvasTest.stage(8, 24)), b = await page.eval(() => window.canvasTest.stage(560, 330));
  await page.drag([a.x, a.y], [b.x, b.y], { hold: true });
  await page.release();
  await page.waitFor(() => Boolean(document.querySelector('[data-canvas-ui="selection"]')));
  await settle(page);
}
const layoutOf = fixture => readDetail(fixture.context, 'layout').then(detail => detail.layout);

test('B10 gestures of the free canvas: tools, menu, a held card, a wire, a marquee and its group, notes, far and Fit', { timeout: 900000 }, async t => {
  const browser = await Browser.launch();
  t.after(() => browser.close());
  const output = path.resolve('.work/redesign-gestures'); await mkdir(output, { recursive: true });
  for (const [width, height] of [[1440, 900], [1024, 768]]) for (const language of ['en', 'es']) await t.test(`${width}x${height} ${language}`, async context => {
    const fixture = await world(context), words = WORDS[language], size = `${width}-${language}`;
    const page = await openCanvas(browser, fixture, { width, height, language }); context.after(() => page.close());
    const shot = name => page.screenshot(path.join(output, `${size}-${name}.png`), [width, height]);

    // The hover tools: Open, Message and More after about 150 ms, above the card and inside the stage, no Pause.
    const lead = await at(page, 'agent:root:lead');
    await page.mouseEvent('mouseMoved', lead.x, lead.y);
    await page.waitFor(() => Boolean(document.querySelector('[data-tools-for="agent:root:lead"]')), { message: 'hover tools' });
    await settle(page);
    assert.deepEqual(await text(page, '[data-tools-for] .canvas-tool'), [words.tools[0], words.tools[1], ''], 'Open and Message carry a word; More is the dots alone');
    assert.deepEqual(await page.eval(() => [...document.querySelectorAll('[data-tools-for] .canvas-tool')].map(node => node.getAttribute('aria-label').split(',')[0])), words.tools, 'and every tool has its name');
    const geometry = await page.eval(() => { const tools = document.querySelector('[data-tools-for]').getBoundingClientRect(), card = document.querySelector('[data-card-ref="agent:root:lead"]').getBoundingClientRect(), stage = document.querySelector('.map').getBoundingClientRect();
      return { above: tools.bottom <= card.top + 1, inside: tools.left >= stage.left && tools.right <= stage.right && tools.top >= stage.top, pause: /pause|resume|paus|reanud/i.test(document.querySelector('[data-tools-for]').textContent) }; });
    assert.deepEqual(geometry, { above: true, inside: true, pause: false });
    await shot('hover-toolbar');

    // The canvas menu opens at the pointer, with every entry, and New note puts a note at the clicked point, ready to type in.
    const empty = await page.eval(() => window.canvasTest.stage(820, 520));
    await page.mouseEvent('mouseMoved', empty.x, empty.y);
    await page.mouseEvent('mousePressed', empty.x, empty.y, { button: 'right', buttons: 2, clickCount: 1 });
    await page.mouseEvent('mouseReleased', empty.x, empty.y, { button: 'right', buttons: 0, clickCount: 1 });
    await page.waitFor(() => Boolean(document.querySelector('[data-context-menu]')));
    assert.deepEqual(await text(page, '[data-context-menu] .context-item'), words.menu);
    const menuBox = await page.eval(() => { const box = document.querySelector('[data-context-menu]').getBoundingClientRect(); return { left: box.left, top: box.top, inside: box.right <= innerWidth && box.bottom <= innerHeight }; });
    assert.ok(Math.abs(menuBox.left - empty.x) <= 1 && Math.abs(menuBox.top - empty.y) <= 1 || menuBox.inside, 'the menu opens at the pointer or is clamped inside the window');
    await shot('menu');
    await page.click('[data-action="context-new-note"]');
    await page.waitFor(() => Boolean(document.querySelector('[data-canvas-editor^="note:"]')), { message: 'note editor' });
    assert.equal(await page.eval(() => document.activeElement?.hasAttribute('data-canvas-editor')), true, 'the note field has the focus');
    await page.insertText(language === 'en' ? 'Check the discount' : 'Revisar el descuento');
    await shot('note-edit');
    const clickAway = await page.eval(() => window.canvasTest.stage(900, 60));
    await page.mouseEvent('mouseMoved', clickAway.x, clickAway.y);
    await page.mouseEvent('mousePressed', clickAway.x, clickAway.y, { button: 'left', buttons: 1, clickCount: 1 });
    await page.mouseEvent('mouseReleased', clickAway.x, clickAway.y, { button: 'left', buttons: 0, clickCount: 1 });
    await page.waitFor(() => !document.querySelector('[data-canvas-editor]'));
    const saved = (await readCanvas(fixture.context)).cards.find(card => card.kind === 'note' && card.text.startsWith(language === 'en' ? 'Check' : 'Revisar'));
    assert.ok(saved, 'the note was saved when the field lost the focus');
    assert.deepEqual((await layoutOf(fixture)).cards[saved.ref], { x: 820 - 88, y: 520 - 28 }, 'the note is where the menu was opened');

    // A held card: lifted, with its place dashed behind it and its wires following; dropped, saved once, and still there after a reload.
    const one = await at(page, 'agent:root:one');
    const before = (await layoutOf(fixture)).nodes['root:one'];
    const writesBefore = fixture.writes.filter(write => write.route === '/layout').length;
    await page.drag([one.x, one.y], [one.x + 40, one.y - 24], { hold: true });
    const lifted = () => getComputedStyle(document.querySelector('[data-card-ref="agent:root:one"]')).transform.startsWith('matrix(1.03');
    try { await page.waitFor(lifted, { timeout: 4000, message: 'the lift reached 103%' }); } catch (error) {
      const seen = await page.eval(() => { const card = document.querySelector('[data-card-ref="agent:root:one"]'), g = window.canvasTest.map.gesture;
        return { state: card.getAttribute('data-state'), transform: getComputedStyle(card).transform, gesture: g && { kind: g.kind, dragging: g.dragging }, view: window.canvasTest.map.view, position: window.canvasTest.map.positions['root:one'] }; });
      throw new Error(`${error.message}: ${JSON.stringify(seen)}`);
    }
    const held = await page.eval(() => { const card = document.querySelector('[data-card-ref="agent:root:one"]'), style = getComputedStyle(card);
      return { state: card.getAttribute('data-state'), ghost: Boolean(document.querySelector('[data-ghost="agent:root:one"]')), transform: style.transform, shadow: style.boxShadow !== 'none' }; });
    assert.equal(held.state, 'lift'); assert.equal(held.ghost, true); assert.equal(held.shadow, true);
    assert.match(held.transform, /^matrix\(1\.03/);
    await shot('drag');
    await page.release();
    await page.waitFor(() => window.canvasTest.map.persistState === 'saved' && !window.canvasTest.map.pending.size);
    assert.deepEqual((await layoutOf(fixture)).nodes['root:one'], { x: before.x + 40, y: before.y - 24 });
    assert.equal(fixture.writes.filter(write => write.route === '/layout').length - writesBefore, 1, 'one layout write for the whole move');
    await page.navigate(fixture.origin); await page.waitFor(() => Boolean(window.canvasTest));
    await page.eval(lang => { document.documentElement.lang = lang; window.canvasTest.store.view.settings = { ...(window.canvasTest.store.view.settings ?? {}), language: lang }; window.canvasTest.render(); }, language);
    assert.deepEqual(await page.eval(() => window.canvasTest.map.positions['root:one']), { x: before.x + 40, y: before.y - 24 }, 'the card is where it was dropped after a reload');

    // A wire from a ring to another agent: live while it is held, a handoff once it is dropped.
    const from = await at(page, 'agent:root:lead');
    await page.mouseEvent('mouseMoved', from.x, from.y);
    await page.waitFor(() => Boolean(document.querySelector('[data-tools-for="agent:root:lead"]')));
    const ring = await at(page, 'agent:root:lead', 1, 0.5), target = await at(page, 'agent:root:two');
    await page.drag([ring.x, ring.y], [target.x, target.y], { hold: true });
    const live = await page.eval(() => ({ wire: Boolean(document.querySelector('[data-connection-live]')), target: document.querySelector('[data-card-ref="agent:root:two"]').getAttribute('data-target') }));
    assert.deepEqual(live, { wire: true, target: 'valid' });
    await shot('connect');
    await page.release();
    await page.waitFor(async () => (await fetch('/api/v1/canvas').then(r => r.json())).data.connections.some(wire => wire.kind === 'handoff' && wire.from === 'agent:root:lead' && wire.to === 'agent:root:two'), { message: 'the handoff' });

    // A marquee over several cards: a bar of what can be done with the pick (Message, Move, Delete; board 6-05b), clear of the cards and frames.
    // There is no Group on it: a group is a project now, made from the canvas menu (board 6-02a).
    const a = await page.eval(() => window.canvasTest.stage(8, 24)), b = await page.eval(() => window.canvasTest.stage(560, 330));
    await page.drag([a.x, a.y], [b.x, b.y], { hold: true });
    assert.equal(await page.eval(() => Boolean(document.querySelector('[data-marquee]'))), true);
    await shot('marquee');
    await page.release();
    await page.waitFor(() => Boolean(document.querySelector('[data-canvas-ui="selection"]')));
    await settle(page);
    assert.deepEqual(await barReport(page), { inside: true, over: [] }, 'the bar of the pick covers nothing');
    assert.equal((await text(page, '[data-canvas-ui="selection"] > span'))[0], words.selected.replace(/^\d+/, String(await page.eval(() => window.canvasTest.map.selection.size))));
    assert.deepEqual(await text(page, '[data-canvas-ui="selection"] .canvas-tool'), words.bar);
    await shot('selection-toolbar');

    // Far: zoomed out past 70% the cards are circles that keep their connections, and the names keep their size.
    const centre = await page.eval(() => { const box = document.querySelector('.map').getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; });
    for (let step = 0; step < 6; step += 1) await page.wheel(centre.x, centre.y, 0, 300);
    await page.waitFor(() => window.canvasTest.map.canvasFar.value === 1 && window.canvasTest.map.view.zoom < 0.7);
    await settle(page);
    const far = await page.eval(() => ({ zoom: window.canvasTest.map.view.zoom, wires: [...document.querySelectorAll('.canvas-wire')].filter(node => node.getAttribute('d')).length, circles: [...document.querySelectorAll('.canvas-card[data-kind="agent"]')].map(node => getComputedStyle(node).borderRadius) }));
    assert.ok(far.zoom >= 0.4 && far.zoom < 0.7);
    assert.ok(far.wires >= 3, 'connections stay drawn when far');
    assert.ok(far.circles.every(radius => radius.includes('50%') || Number.parseFloat(radius) >= 20));
    assert.deepEqual(await barReport(page), { inside: true, over: [] }, 'far, the bar covers neither the frame nor its name');
    await shot('far');

    // Fit: every card and frame inside the stage with a margin, the view centred.
    await page.click('[data-action="fit-map"]');
    await settle(page);
    const fit = await page.eval(() => { const rect = document.querySelector('.map').getBoundingClientRect(), boxes = [...document.querySelectorAll('.canvas-card, .canvas-frame-title')].map(node => node.getBoundingClientRect());
      return { zoom: window.canvasTest.map.view.zoom, left: Math.min(...boxes.map(box => box.left)) - rect.left, top: Math.min(...boxes.map(box => box.top)) - rect.top,
        right: rect.right - Math.max(...boxes.map(box => box.right)), bottom: rect.bottom - Math.max(...boxes.map(box => box.bottom)) }; });
    assert.ok(fit.zoom > 0.5, `Fit left the cards at ${Math.round(fit.zoom * 100)}%`);
    assert.ok(fit.left >= 16 && fit.top >= 16 && fit.right >= 16 && fit.bottom >= 16, JSON.stringify(fit));
    await shot('fit');
    assert.deepEqual(page.errors, []);
    assert.deepEqual(page.failedRequests, []);
  });

  for (const language of ['en', 'es']) await t.test('reduced motion: a held card keeps its size and its colour change, and nothing springs ' + language, async context => {
    const fixture = await world(context), page = await openCanvas(browser, fixture, { width: 1440, height: 900, language, reduced: true });
    context.after(() => page.close());
    const one = await at(page, 'agent:root:one');
    await page.drag([one.x, one.y], [one.x + 30, one.y + 20], { hold: true });
    const held = await page.eval(() => { const card = document.querySelector('[data-card-ref="agent:root:one"]'), style = getComputedStyle(card); return { state: card.getAttribute('data-state'), transform: style.transform, animation: style.animationName }; });
    assert.equal(held.state, 'lift');
    assert.equal(held.transform, 'none');
    await page.screenshot(path.join(output, '1440-' + language + '-reduced-drag.png'), [1440, 900]);
    await page.release();
    await page.waitFor(() => window.canvasTest.map.persistState === 'saved');
    assert.equal(await page.eval(() => document.querySelector('[data-card-ref="agent:root:one"]').getAttribute('data-state')), null, 'no spring after the drop');
    assert.equal(await page.eval(() => document.querySelector('.map').getAttribute('data-motion')), 'reduced');
  });

  // The app the B08 dialogs were captured in: Fit frames the cards that are drawn, close to the margin, not a small group in the middle.
  await t.test('Fit in the full app at 1024x768 fills the stage instead of leaving the cards small in the middle', async context => {
    const app = await createGuiFixture(); context.after(() => app.close());
    const page = await browser.newPage(); context.after(() => page.close());
    // The Map draws projects with their agents (board 6-10): the fixture has none, so the view answers one project that holds the agents it lists.
    let project;
    await page.route(() => true, async request => {
      const url = new URL(request.url);
      if (url.origin !== app.origin) return 'fail';
      if (request.method !== 'GET' || !['/api/v1/view', '/api/v1/clusters', '/api/v1/groups'].includes(url.pathname)) return 'continue';
      const response = await fetch(request.url, { headers: request.headers });
      if (!response.ok) return 'continue';
      const payload = await response.json();
      if (!project) {
        const view = url.pathname === '/api/v1/view' ? payload : await (await fetch(new URL('/api/v1/view', app.origin), { headers: request.headers })).json();
        const members = (view.data.units ?? []).filter(unit => !['master', 'overseer'].includes(unit.role) && !unit.removed).slice(0, 4).map(unit => unit.id);
        project = { id: 'cluster-shop', title: 'shop', parentId: null, deleted: false, revision: 'c1', members, chatId: null, link: { kind: 'none' }, createdAt: '2026-11-11T09:00:00.000Z', updatedAt: '2026-11-11T09:00:00.000Z' };
      }
      if (url.pathname === '/api/v1/view') payload.data.groups = payload.data.clusters = [project];
      else { payload.data.items = [project]; payload.data.total = 1; payload.data.nextCursor = null; }
      return { fulfill: { status: response.status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) } };
    });
    await page.setViewport(1024, 768, { language: 'en' });
    await page.navigate(app.desktopUrl);
    await page.waitFor(() => Boolean(document.querySelector('.shell[data-boot="ready"]')));
    await page.waitFor(() => document.querySelectorAll('.map [data-card-ref]').length > 0, { message: 'cards on the canvas' });
    await settle(page);
    await page.click('.map [data-action="fit-map"]');
    await page.waitFor(() => document.querySelector('.map [data-action="zoom-reset"]'));
    await settle(page);
    const fit = await page.eval(() => {
      const rect = document.querySelector('.map').getBoundingClientRect(), boxes = [...document.querySelectorAll('.map .canvas-card, .map .canvas-frame-title')].map(node => node.getBoundingClientRect());
      const left = Math.min(...boxes.map(box => box.left)) - rect.left, top = Math.min(...boxes.map(box => box.top)) - rect.top, right = rect.right - Math.max(...boxes.map(box => box.right)), bottom = rect.bottom - Math.max(...boxes.map(box => box.bottom));
      return { cards: boxes.length, zoom: document.querySelector('.map [data-action="zoom-reset"]').textContent, left, top, right, bottom, width: rect.width, height: rect.height };
    });
    process.stderr.write(`[fit] ${JSON.stringify(fit)}
`);
    await page.screenshot(path.join(output, '1024-en-fit-full-app.png'), [1024, 768]);
    const slackX = Math.min(fit.left, fit.right), slackY = Math.min(fit.top, fit.bottom);
    assert.ok(slackX >= 0 && slackY >= 0, 'every card inside the stage');
    assert.ok(Math.min(slackX / fit.width, slackY / fit.height) < 0.2, 'one axis is filled up to the margin');
  });
});

// The correction of B10 against the review of its captures: the bar of a pick, the new frame in view, the canvas menu and the card tools,
// measured on the real page. The captures of the whole run are the ones the main test above writes.
test('B10 correction: bar clear of frames, new frame in view, plain menu inside the stage, card tools', { timeout: 900000 }, async t => {
  const browser = await Browser.launch();
  t.after(() => browser.close());
  const output = path.resolve('.work/redesign-gestures'); await mkdir(output, { recursive: true });
  await t.test('correction 1: the bar of a pick is clear of the frame, its name and the cards, near and far', async context => {
    const fixture = await world(context), page = await openCanvas(browser, fixture, { width: 1440, height: 900, language: 'en' }); context.after(() => page.close());
    await pickCards(page);
    assert.equal((await text(page, '[data-canvas-ui="selection"] > span'))[0], `${await page.eval(() => window.canvasTest.map.selection.size)} selected`);
    assert.deepEqual(await barReport(page), { inside: true, over: [] }, 'near');
    const centre = await page.eval(() => { const box = document.querySelector('.map').getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; });
    for (let step = 0; step < 6; step += 1) await page.wheel(centre.x, centre.y, 0, 300);
    await page.waitFor(() => window.canvasTest.map.canvasFar.value === 1 && window.canvasTest.map.view.zoom < 0.7);
    await settle(page);
    assert.deepEqual(await barReport(page), { inside: true, over: [] }, 'far');
  });

  await t.test('correction 2: the project frame is whole in view with the margin Fit uses', async context => {
    // A group is a project now (board 6-02a, 6-02d): there is no new frame made by a pick, so the frame measured is the project's, after Fit.
    const fixture = await world(context), page = await openCanvas(browser, fixture, { width: 1440, height: 900, language: 'en' }); context.after(() => page.close());
    await page.click('[data-action="fit-map"]');
    await settle(page);
    const seen = await page.eval(() => { const box = node => { const b = node.getBoundingClientRect(); return { left: b.left, top: b.top, right: b.right, bottom: b.bottom }; };
      return { zoom: window.canvasTest.map.view.zoom, stage: box(document.querySelector('.map')), frame: box(document.querySelector('.canvas-project')), name: box(document.querySelector('.canvas-project-title')) }; });
    for (const part of ['frame', 'name']) {
      const b = seen[part];
      assert.ok(b.left - seen.stage.left >= 47.5 && b.top - seen.stage.top >= 47.5 && seen.stage.right - b.right >= 47.5 && seen.stage.bottom - b.bottom >= 47.5, `${part} is not inside the margin: ${JSON.stringify(seen)}`);
    }
  });

  for (const [width, height, language, words] of [[1440, 900, 'en', WORDS.en], [1024, 768, 'es', WORDS.es]]) await t.test(`correction 3: the canvas menu rests plain and stays inside the stage at ${width}x${height} ${language}`, async context => {
    const fixture = await world(context), page = await openCanvas(browser, fixture, { width, height, language }); context.after(() => page.close());
    const point = await page.eval(() => { const rect = document.querySelector('.map').getBoundingClientRect(), view = window.canvasTest.map.view, client = { x: rect.right - 24, y: rect.bottom - 24 };
      return { client, world: { x: (client.x - rect.left - view.x) / view.zoom, y: (client.y - rect.top - view.y) / view.zoom } }; });
    await page.mouseEvent('mouseMoved', point.client.x, point.client.y);
    await page.mouseEvent('mousePressed', point.client.x, point.client.y, { button: 'right', buttons: 2, clickCount: 1 });
    await page.mouseEvent('mouseReleased', point.client.x, point.client.y, { button: 'right', buttons: 0, clickCount: 1 });
    await page.waitFor(() => Boolean(document.querySelector('[data-context-menu]')));
    await settle(page);
    assert.deepEqual(await text(page, '[data-context-menu] .context-item'), words.menu);
    const menu = await page.eval(() => {
      const probe = document.createElement('i'); probe.style.color = 'var(--accent)'; document.body.append(probe);
      const accent = getComputedStyle(probe).color; probe.remove();
      const box = document.querySelector('[data-context-menu]').getBoundingClientRect(), stage = document.querySelector('.map').getBoundingClientRect();
      const items = [...document.querySelectorAll('[data-context-menu] .context-item')];
      const mark = id => document.querySelector(`[data-action="context-${id}"] path`)?.getAttribute('d');
      return { inside: box.left >= stage.left && box.right <= stage.right && box.top >= stage.top && box.bottom <= stage.bottom, box: { left: box.left, top: box.top, right: box.right, bottom: box.bottom }, stage: { left: stage.left, top: stage.top, right: stage.right, bottom: stage.bottom },
        filled: items.filter(item => getComputedStyle(item).backgroundColor === accent).length, primary: items.filter(item => item.classList.contains('is-primary')).length,
        firstVisible: items[0].matches(':focus-visible'), firstBackground: getComputedStyle(items[0]).backgroundColor, marks: { note: mark('new-note'), project: mark('new-cluster'), paste: mark('paste') }, accent };
    });
    assert.equal(menu.inside, true, `the menu runs past the stage: ${JSON.stringify(menu)}`);
    assert.equal(menu.filled, 0, 'no entry is filled with the accent');
    assert.equal(menu.primary, 0);
    assert.deepEqual(menu.marks, { note: canvasController.MENU_PATHS['new-note'], project: canvasController.MENU_PATHS['new-cluster'], paste: canvasController.MENU_PATHS.paste }, 'the document mark of Note, the folder mark of Project and the clipboard (board 6-02a)');
    await page.screenshot(path.join(output, `${width}-${language}-menu-plain.png`), [width, height]);
    await page.press('ArrowDown');
    const ring = await page.eval(() => { const item = document.activeElement, style = getComputedStyle(item);
      return { focused: item.classList.contains('context-item'), visible: item.matches(':focus-visible'), outline: style.outlineStyle, width: style.outlineWidth, background: style.backgroundColor }; });
    assert.deepEqual([ring.focused, ring.visible, ring.outline, ring.width], [true, true, 'solid', '2px'], `the keyboard gets the usual focus ring: ${JSON.stringify(ring)}`);
    await page.screenshot(path.join(output, `${width}-${language}-menu-keyboard.png`), [width, height]);
    await page.click('[data-action="context-new-note"]');
    await page.waitFor(() => Boolean(document.querySelector('[data-canvas-editor^="note:"]')), { message: 'note editor' });
    const placed = (await layoutOf(fixture)).cards;
    const note = Object.entries(placed).find(([ref]) => ref.startsWith('note:') && ref !== fixture.note.ref);
    assert.ok(note, 'the new note is saved');
    assert.ok(Math.abs(note[1].x - (point.world.x - 88)) < 0.02 && Math.abs(note[1].y - (point.world.y - 28)) < 0.02, `the note is at the click, not where the menu moved: ${JSON.stringify([note[1], point.world])}`);
  });

  for (const [width, height, language, words] of [[1440, 900, 'en', WORDS.en], [1024, 768, 'es', WORDS.es]]) await t.test(`correction 4: Open, Message and More as the approved frame at ${width}x${height} ${language}`, async context => {
    const fixture = await world(context), page = await openCanvas(browser, fixture, { width, height, language }); context.after(() => page.close());
    const lead = await at(page, 'agent:root:lead');
    await page.mouseEvent('mouseMoved', lead.x, lead.y);
    await page.waitFor(() => Boolean(document.querySelector('[data-tools-for="agent:root:lead"]')), { message: 'hover tools' });
    await settle(page);
    const tools = await page.eval(() => [...document.querySelectorAll('[data-tools-for] .canvas-tool')].map(node => { const b = node.getBoundingClientRect();
      return { tool: node.getAttribute('data-tool'), word: node.textContent.trim(), name: node.getAttribute('aria-label'), mark: node.querySelector('path')?.getAttribute('d'), width: b.width, height: b.height, clipped: node.scrollWidth > node.clientWidth + 1 }; }));
    assert.deepEqual(tools.map(tool => [tool.tool, tool.word]), [['open', words.tools[0]], ['message', words.tools[1]], ['more', '']]);
    assert.deepEqual(tools.map(tool => tool.mark), [mapModule.TOOL_PATHS.open, 'M5 6h14v9H8l-3 3z', mapModule.TOOL_PATHS.more], 'the open mark, the chat mark and the dots');
    assert.equal(tools[2].name.split(',')[0], words.tools[2], 'More has an accessible name');
    assert.ok(tools[2].width <= 32 && Math.abs(tools[2].width - tools[2].height) <= 4, `More is an icon button: ${JSON.stringify(tools[2])}`);
    assert.equal(tools.some(tool => tool.clipped), false);
    await page.screenshot(path.join(output, `${width}-${language}-tools-correct.png`), [width, height]);
  });
});
