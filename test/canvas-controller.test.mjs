import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createApi } from '../gui/app/api.mjs';
import { applyRemoteLayout, createMap, renderMap, setCanvasSnapshot } from '../gui/app/map.mjs';
import { CLIP_FORMAT, DRAG_PX, HOVER_MS, parseClipboard } from '../gui/app/canvas-controller.mjs';
import { createStore } from '../gui/app/state.mjs';
import { createDom, fakeTimers } from './canvas-dom-fixture.mjs';

const unit = (id, name, role, extra = {}) => ({ id, unit: name, role, status: 'idle', revision: `${name}-rev`, ...extra });

// A service that answers the canvas routes from memory, records every request and fails the ones the test asks it to.
function fakeService() {
  const state = { layout: { format: 'hivem1nd-layout-v1', nodes: { 'root:lead': { x: 28, y: 150 }, 'root:worker': { x: 330, y: 64 } },
    cards: { 'repository:repo': { x: 612, y: 196 }, 'board:board': { x: 560, y: 400 }, 'note:note': { x: 36, y: 300 } }, frames: {}, groups: {} }, revision: 'layout-r1', serial: 1 };
  state.cards = [{ id: 'repo', kind: 'repository', resourceId: 'shop', revision: 'repo-r1' }, { id: 'board', kind: 'board', resourceId: 'cart', revision: 'board-r1' },
    { id: 'note', kind: 'note', title: 'Shipping', text: 'Free shipping waits.', revision: 'note-r1' }];
  state.groups = []; state.connections = [{ id: 'hand', from: 'agent:root:worker', to: 'agent:root:lead', kind: 'handoff', revision: 'hand-r1' },
    { id: 'lead-worker', from: 'agent:root:lead', to: 'agent:root:worker', kind: 'lead', derived: true, revision: 'worker-rev' }];
  const calls = [], failing = new Map();
  const reply = (data, status = 200) => new Response(JSON.stringify({ contract: 'hivem1nd-gui-v3', data, meta: { requestId: 'fixture', readAt: '2026-11-11T10:00:00.000Z', eventCursor: 'fixture:1', sync: 'local' } }),
    { status, headers: { 'content-type': 'application/json' } });
  const fail = (code, message, status = 409) => new Response(JSON.stringify({ contract: 'hivem1nd-gui-v3', error: { code, message } }), { status, headers: { 'content-type': 'application/json' } });
  const next = prefix => `${prefix}${++state.serial}`;
  const api = createApi({ location: { origin: 'http://127.0.0.1', hash: '' }, fetch: async (url, init = {}) => {
    const path = new URL(url).pathname.replace('/api/v1', ''), method = init.method ?? 'GET', body = init.body ? JSON.parse(init.body) : undefined;
    const call = { method, path, body, key: init.headers?.['Idempotency-Key'] ?? null };
    calls.push(call);
    const left = failing.get(`${method} ${path}`);
    if (left > 0) { failing.set(`${method} ${path}`, left - 1); throw new TypeError('network down'); }
    const find = (list, id) => list.find(item => item.id === id);
    if (method === 'PATCH' && path === '/layout') {
      if (body.expectedRevision !== state.revision) return fail('revision_conflict', 'The record changed since it was read.');
      for (const slot of ['nodes', 'cards', 'frames']) Object.assign(state.layout[slot], body[slot] ?? {});
      state.revision = `layout-r${++state.serial}`;
      return reply({ layout: structuredClone(state.layout), revision: state.revision });
    }
    if (method === 'GET' && path === '/layout') return reply({ layout: structuredClone(state.layout), revision: state.revision });
    if (method === 'GET' && path === '/canvas') return reply({ cards: structuredClone(state.cards), groups: structuredClone(state.groups), connections: structuredClone(state.connections) });
    if (method === 'GET' && /^\/editors\/[^/]+\/attachments$/.test(path)) return reply({ attached: [], revision: 'attachments-r1' });
    if (method === 'POST' && path === '/canvas/cards') {
      const id = next('card'), record = { id, kind: body.kind, ...(body.kind === 'note' ? { title: body.title, text: body.text } : { resourceId: body.resourceId }), revision: `${id}-r1`, deleted: false };
      state.cards.push(record);
      if (body.position) state.layout.cards[`${body.kind}:${id}`] = body.position;
      return reply(record, 201);
    }
    if (method === 'PATCH' && path.startsWith('/canvas/cards/')) {
      const card = find(state.cards, path.split('/').pop());
      if (body.expectedRevision !== card.revision) return fail('revision_conflict', 'The record changed since it was read.');
      Object.assign(card, { text: body.text ?? card.text, revision: `${card.id}-r${++state.serial}` });
      return reply(structuredClone(card));
    }
    if (method === 'DELETE' && path.startsWith('/canvas/cards/')) {
      const card = find(state.cards, path.split('/').pop());
      Object.assign(card, { deleted: true, revision: `${card.id}-r${++state.serial}` });
      return reply(structuredClone(card));
    }
    if (method === 'POST' && path === '/canvas/groups') {
      const id = next('group'), record = { id, title: body.title, members: body.members, revision: `${id}-r1`, deleted: false };
      state.groups.push(record);
      if (body.position) state.layout.frames[id] = body.position;
      return reply(record, 201);
    }
    if (method === 'PATCH' && path.startsWith('/canvas/groups/')) {
      const group = find(state.groups, path.split('/').pop());
      Object.assign(group, { title: body.title ?? group.title, revision: `${group.id}-r${++state.serial}` });
      return reply(structuredClone(group));
    }
    if (method === 'POST' && path === '/canvas/connections') {
      const id = next('wire'), record = { id, from: body.from, to: body.to, kind: body.kind, revision: `${id}-r1`, deleted: false };
      state.connections.push(record);
      return reply(record, 201);
    }
    if (method === 'DELETE' && path.startsWith('/canvas/connections/')) {
      const wire = find(state.connections, path.split('/').pop());
      Object.assign(wire, { deleted: true, revision: `${wire.id}-r${++state.serial}` });
      return reply(structuredClone(wire));
    }
    return fail('not_found', `No route for ${method} ${path}`, 404);
  } });
  api.token = 'fixture';
  return { api, calls, state, failing, of: (method, pattern) => calls.filter(call => call.method === method && pattern.test(call.path)) };
}

function world({ reduced = false, view = null, extra = {} } = {}) {
  const { document, host } = createDom({ reduced }), timers = fakeTimers(), service = fakeService();
  const store = createStore();
  const units = [unit('root:overseer', 'overseer', 'overseer'), unit('root:lead', 'lead', 'overlord', { status: 'working', runsIn: { client: 'codex', account: 'team', model: 'local' } }),
    unit('root:worker', 'worker', 'executor', { leadId: 'root:lead' })];
  store.view = { settings: { language: 'en' }, waiting: [], sessions: [], units, projects: [{ id: 'shop', title: 'shop', available: true }, { id: 'docs', title: 'docs', available: true }, { id: 'gone', title: 'gone', available: false }],
    editors: [{ id: 'cart', kind: 'blueprint', title: 'Cart flow' }, { id: 'home', kind: 'blueprint', title: 'Home page' }], ...extra };
  for (const item of units) store.indexes.units.set(item.id, item);
  store.indexes.groups.set('shop-cluster', { id: 'shop-cluster', title: 'Shop', members: ['root:lead', 'root:worker'], link: { kind: 'repository', projectId: 'shop' }, revision: 'cluster-r1' });
  for (const [kind, list] of [['canvasCards', service.state.cards], ['canvasGroups', service.state.groups], ['canvasConnections', service.state.connections]]) for (const item of list) store.indexes[kind].set(item.id, item);
  store.layout = { layout: service.state.layout, revision: service.state.revision };
  store.capabilities = ['layout.write', 'unit.connect', 'unit.create', 'chat.manage'];
  const map = createMap({ store });
  Object.assign(map, { api: service.api, persist: true, timers, retryDelays: [1, 1] });
  if (view) map.view = { ...view };
  const log = { menus: [], opened: [], selected: [], messages: [], conversations: [], deleted: [], deletedResources: [], groupMessages: [] };
  Object.assign(map, {
    openMenu: spec => log.menus.push(spec), onOpen: id => log.opened.push(id), onSelect: id => log.selected.push(id), onMessage: id => log.messages.push(id),
    onNewConversation: input => log.conversations.push(input), onDelete: input => log.deleted.push(input), onDeleteResource: input => log.deletedResources.push(input),
    onGroupMessage: ids => log.groupMessages.push(ids), confirm: async () => true,
  });
  renderMap(document, host, map);
  const send = (type, x, y, extra = {}) => host.dispatch(type, { clientX: x, clientY: y, pointerId: 1, button: 0, pointerType: 'mouse', ...extra });
  const wait = async condition => { for (let step = 0; step < 200; step += 1) { if (condition()) return; await new Promise(resolve => setTimeout(resolve, 5)); } assert.fail('the condition was never met'); };
  const card = ref => host.querySelector(`[data-card-ref="${ref}"]`);
  const box = ref => map.canvasModel.byRef.get(ref).box;
  const centre = ref => { const b = box(ref); return [(b.x + b.w / 2) * map.view.zoom + map.view.x, (b.y + b.h / 2) * map.view.zoom + map.view.y]; };
  return { document, host, timers, service, store, map, log, send, wait, card, box, centre, controller: () => map.controller,
    drag(ref, dx, dy, steps = 3) { const [x, y] = centre(ref); send('pointerdown', x, y); for (let step = 1; step <= steps; step += 1) send('pointermove', x + dx * step / steps, y + dy * step / steps); send('pointerup', x + dx, y + dy); } };
}

test('a card shows Open, Message and More after 150 ms, no Pause, and the tools are the next stop for the keyboard', () => {
  const w = world(), [x, y] = w.centre('agent:root:lead');
  assert.equal(HOVER_MS, 150);
  w.send('pointermove', x, y);
  w.timers.advance(HOVER_MS - 1);
  assert.equal(w.host.querySelector('[data-tools-for]'), null);
  w.timers.advance(1);
  const tools = w.host.querySelector('[data-tools-for="agent:root:lead"]');
  assert.deepEqual(w.host.querySelectorAll('[data-tool]').map(button => button.getAttribute('data-tool')), ['open', 'message', 'more']);
  assert.equal(/pause|resume/i.test(JSON.stringify(w.host.querySelectorAll('button').map(button => [button.getAttribute('aria-label'), button.getAttribute('data-tool'), button.textContent]))), false);
  const buttons = w.host.querySelectorAll('button'), at = buttons.indexOf(w.card('agent:root:lead'));
  assert.equal(buttons[at + 1].getAttribute('data-tool'), 'open', 'the first tool follows its card in the tab order');
  assert.equal(tools.getAttribute('role'), 'toolbar');
  w.send('pointermove', 900, 650);
  w.timers.advance(199);
  assert.ok(w.host.querySelector('[data-tools-for]'));
  w.timers.advance(1);
  assert.equal(w.host.querySelector('[data-tools-for]'), null);
});

test('the tools appear at once for the keyboard, More opens the card menu and Escape puts them away', () => {
  const w = world();
  w.card('agent:root:worker').dispatch('focusin', {});
  assert.ok(w.host.querySelector('[data-tools-for="agent:root:worker"]'), 'no wait for the keyboard');
  w.host.querySelector('[data-tool="more"]').fire('click', { detail: 1 });
  assert.equal(w.log.menus.length, 1);
  const ids = w.log.menus[0].items.map(item => item.id);
  assert.equal(ids[0], 'open');
  assert.ok(ids.includes('lead') && ids.includes('disconnect') && ids.includes('delete'));
  assert.equal(ids.some(id => /pause|resume/.test(id)), false);
  w.controller().hideTools(true);
  assert.equal(w.host.querySelector('[data-tools-for]'), null);
});

test('Open selects the conversation and keeps the pick and the draft', () => {
  const w = world();
  w.store.drafts.set('chat:worker', 'half a sentence');
  w.map.selection = new Set(['root:lead', 'root:worker']);
  const [x, y] = w.centre('agent:root:lead');
  w.send('pointermove', x, y); w.timers.advance(HOVER_MS);
  w.host.querySelector('[data-tool="open"]').fire('click', { detail: 1 });
  assert.deepEqual(w.log.opened, ['root:lead']);
  assert.deepEqual([...w.map.selection].sort(), ['root:lead', 'root:worker']);
  assert.equal(w.store.drafts.get('chat:worker'), 'half a sentence');
  w.host.querySelector('[data-tool="message"]').fire('click', { detail: 1 });
  assert.deepEqual(w.log.messages, ['root:lead']);
});

test('a click picks and opens the card; a Shift click toggles it in the pick without opening', () => {
  const w = world(), [x, y] = w.centre('agent:root:worker'), [lx, ly] = w.centre('agent:root:lead');
  w.send('pointerdown', x, y); w.send('pointerup', x, y);
  assert.deepEqual([...w.map.selection], ['root:worker']);
  assert.deepEqual(w.log.selected, ['root:worker']);
  w.send('pointerdown', lx, ly, { shiftKey: true }); w.send('pointerup', lx, ly, { shiftKey: true });
  assert.deepEqual([...w.map.selection].sort(), ['root:lead', 'root:worker']);
  assert.deepEqual(w.log.selected, ['root:worker']);
  w.send('pointerdown', lx, ly, { shiftKey: true }); w.send('pointerup', lx, ly, { shiftKey: true });
  assert.deepEqual([...w.map.selection], ['root:worker']);
});

test('a card presses, then lifts only past four pixels, leaving a dashed ghost where it was', () => {
  const w = world(), [x, y] = w.centre('agent:root:lead'), before = { ...w.map.positions['root:lead'] };
  assert.equal(DRAG_PX, 4);
  w.send('pointerdown', x, y);
  assert.equal(w.card('agent:root:lead').getAttribute('data-state'), 'press');
  w.send('pointermove', x + 3, y);
  assert.deepEqual(w.map.positions['root:lead'], before, 'three pixels do not move it');
  assert.equal(w.card('agent:root:lead').getAttribute('data-state'), 'press');
  w.send('pointermove', x + 5, y);
  assert.equal(w.card('agent:root:lead').getAttribute('data-state'), 'lift');
  assert.ok(w.host.querySelector('[data-ghost="agent:root:lead"]'));
  assert.deepEqual(w.map.positions['root:lead'], { x: before.x + 5, y: before.y });
  w.send('pointerup', x + 5, y);
  assert.equal(w.host.querySelector('[data-ghost]'), null);
});

test('a drop lands exactly where it was made in world coordinates, at any zoom and pan, and is saved once with the layout revision', async () => {
  const w = world({ view: { x: 40, y: -20, zoom: 0.5 } }), [x, y] = w.centre('agent:root:lead');
  assert.deepEqual([x, y], [40 + 126 * 0.5, -20 + 194 * 0.5]);
  w.drag('agent:root:lead', 200, 230, 4);
  assert.deepEqual(w.map.positions['root:lead'], { x: 28 + 400, y: 150 + 460 });
  await w.wait(() => w.service.of('PATCH', /^\/layout$/).length === 1 && w.map.persistState === 'saved');
  const [patch] = w.service.of('PATCH', /^\/layout$/);
  assert.deepEqual(patch.body, { expectedRevision: 'layout-r1', nodes: { 'root:lead': { x: 428, y: 610 } } });
  assert.deepEqual(w.service.state.layout.nodes['root:lead'], { x: 428, y: 610 });
});

test('connections follow the card on every frame of the move', () => {
  const w = world(), [x, y] = w.centre('agent:root:worker');
  const routes = [];
  const wire = () => w.host.querySelector('[data-connection-id="hand"]').getAttribute('d');
  routes.push(wire());
  w.send('pointerdown', x, y);
  for (let step = 1; step <= 4; step += 1) { w.send('pointermove', x + step * 40, y + step * 30); routes.push(wire()); }
  assert.equal(new Set(routes).size, 5, 'every frame drew a different route');
  assert.equal(routes.at(-1), w.map.canvasModel.connections.find(edge => edge.id === 'hand').route.d, 'the drawn route is the model route for the held card');
  w.send('pointerup', x + 160, y + 120);
});

test('pointercancel and Escape put the card back and write nothing', async () => {
  const w = world(), [x, y] = w.centre('agent:root:lead'), before = { ...w.map.positions['root:lead'] };
  w.send('pointerdown', x, y); w.send('pointermove', x + 120, y + 80);
  assert.notDeepEqual(w.map.positions['root:lead'], before);
  w.send('pointercancel', x + 120, y + 80);
  assert.deepEqual(w.map.positions['root:lead'], before);
  assert.equal(w.map.gesture, null);
  assert.equal(w.card('agent:root:lead').getAttribute('data-state'), null);
  w.send('pointerdown', x, y); w.send('pointermove', x + 90, y);
  w.host.dispatch('keydown', { key: 'Escape' });
  assert.deepEqual(w.map.positions['root:lead'], before);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(w.service.of('PATCH', /layout/).length, 0);
});

test('a drag that leaves the stage keeps following the pointer and is kept inside the coordinates the service accepts', async () => {
  const w = world(), [x, y] = w.centre('agent:root:lead'), start = { ...w.map.positions['root:lead'] };
  w.send('pointerdown', x, y); w.send('pointermove', x + 5, y);
  w.send('pointermove', 5000, -3000);
  assert.deepEqual(w.map.positions['root:lead'], { x: start.x + 5000 - x, y: start.y - 3000 - y });
  w.send('pointermove', 900000, -900000);
  assert.deepEqual(w.map.positions['root:lead'], { x: 100000, y: -100000 });
  w.send('pointerup', 900000, -900000);
  await w.wait(() => w.service.of('PATCH', /layout/).length === 1);
  assert.deepEqual(w.service.of('PATCH', /layout/)[0].body.nodes['root:lead'], { x: 100000, y: -100000 });
  await w.wait(() => w.map.persistState === 'saved');
});

test('a layout that arrives while a card is held waits for the drop and never moves the held card', async () => {
  const w = world(), [x, y] = w.centre('agent:root:lead');
  w.send('pointerdown', x, y); w.send('pointermove', x + 60, y + 60);
  const held = { ...w.map.positions['root:lead'] };
  const cursor = '00000000-0000-4000-8000-000000000001:1';
  assert.equal(applyRemoteLayout(w.map, { id: cursor, envelope: { data: { revision: 'layout-r9', layout: { ...w.service.state.layout, nodes: { 'root:lead': { x: 900, y: 900 }, 'root:worker': { x: 700, y: 10 } } } } } }), true);
  assert.deepEqual(w.map.positions['root:lead'], held, 'the held card stays under the pointer');
  assert.deepEqual(w.map.positions['root:worker'], { x: 700, y: 10 }, 'the others follow the remote layout');
  setCanvasSnapshot(w.map, { ...w.map.canvasInput, units: [...w.store.indexes.units.values()], layout: { ...w.service.state.layout, nodes: { 'root:lead': { x: 5, y: 5 } } }, layoutRevision: 'layout-r10' });
  assert.deepEqual(w.map.positions['root:lead'], held);
  w.send('pointerup', x + 60, y + 60);
  assert.deepEqual(w.map.positions['root:lead'], held, 'the drop is the one the person made');
});

test('a dropped write is sent again as the very same request and reaches the service', async () => {
  const w = world();
  w.service.failing.set('PATCH /layout', 1);
  w.drag('agent:root:lead', 100, 40);
  await w.wait(() => w.service.of('PATCH', /layout/).length === 2 && w.map.persistState === 'saved');
  const [first, second] = w.service.of('PATCH', /layout/);
  assert.equal(second.key, first.key, 'the same idempotency key');
  assert.deepEqual(second.body, first.body);
  assert.deepEqual(w.service.state.layout.nodes['root:lead'], { x: 128, y: 190 });
});

test('after a move the layout the service holds draws the card in the same place when the canvas is opened again', async () => {
  const w = world();
  w.drag('agent:root:lead', 120, -60);
  w.drag('note:note', 80, 25);
  await w.wait(() => w.service.of('PATCH', /layout/).length >= 1 && w.map.persistState === 'saved' && !w.map.pending.size);
  const { document, host } = createDom(), store = createStore();
  store.view = w.store.view;
  for (const group of w.store.indexes.groups.values()) store.indexes.groups.set(group.id, group);
  for (const [kind, list] of [['units', [...w.store.indexes.units.values()]], ['canvasCards', w.service.state.cards]]) for (const item of list) store.indexes[kind].set(item.id, item);
  store.layout = { layout: structuredClone(w.service.state.layout), revision: w.service.state.revision };
  const again = createMap({ store });
  renderMap(document, host, again);
  assert.deepEqual(again.canvasModel.byRef.get('agent:root:lead').box, { ...w.box('agent:root:lead') });
  assert.deepEqual(again.canvasModel.byRef.get('note:note').box, { ...w.box('note:note') });
  assert.deepEqual(w.service.state.layout.cards['note:note'], { x: 116, y: 325 });
});

test('reduced motion drops the lift, the scale and the spring; full motion settles for about 220 ms', () => {
  for (const reduced of [true, false]) {
    const w = world({ reduced }), [x, y] = w.centre('agent:root:lead');
    assert.equal(w.host.getAttribute('data-motion'), reduced ? 'reduced' : 'full');
    w.send('pointerdown', x, y); w.send('pointermove', x + 30, y); w.send('pointerup', x + 30, y);
    if (reduced) { assert.equal(w.controller().state.settling.size, 0); assert.equal(w.card('agent:root:lead').getAttribute('data-state'), null); }
    else {
      assert.equal(w.card('agent:root:lead').getAttribute('data-state'), 'settle');
      w.timers.advance(219); assert.equal(w.controller().state.settling.size, 1);
      w.timers.advance(1); assert.equal(w.controller().state.settling.size, 0);
    }
  }
});

test('the stylesheet gives the card its press, lift and spring, and takes all three away under reduced motion', async () => {
  const css = await readFile(new URL('../gui/app/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.canvas-card\[data-state="press"\] \{ transform: scale\(\.97\)/);
  assert.match(css, /\.canvas-card\[data-state="lift"\] \{[^}]*transform: scale\(1\.03\)/);
  assert.match(css, /canvas-settle 220ms cubic-bezier\(\.34, 1\.56, \.64, 1\)/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\.map\[data-canvas="free"\] \.canvas-card, \.map\[data-canvas="free"\] \.canvas-card\[data-state\] \{ transform: none !important; animation: none !important;/);
});

test('a marquee on empty canvas picks the cards it touches, Shift adds to the pick and the pick moves in one write', async () => {
  const w = world();
  w.send('pointerdown', 10, 40); w.send('pointermove', 300, 330); w.send('pointermove', 420, 340);
  assert.ok(w.host.querySelector('[data-marquee]'), 'the marquee is drawn while it is dragged');
  w.send('pointerup', 420, 340);
  assert.deepEqual([...w.map.selection].sort(), ['note:note', 'root:lead', 'root:worker']);
  assert.equal(w.host.querySelector('[data-marquee]'), null);
  w.send('pointerdown', 900, 640); w.send('pointermove', 960, 690); w.send('pointerup', 960, 690);
  assert.deepEqual([...w.map.selection], [], 'a second marquee that touches nothing replaces the pick with nothing');
  w.send('pointerdown', 10, 40, { shiftKey: true }); w.send('pointermove', 300, 330); w.send('pointermove', 420, 340); w.send('pointerup', 420, 340, { shiftKey: true });
  assert.deepEqual([...w.map.selection].sort(), ['note:note', 'root:lead', 'root:worker'], 'Shift adds what the new marquee touches');
  const [x, y] = w.centre('agent:root:lead');
  w.send('pointerdown', x, y); w.send('pointermove', x + 30, y + 20); w.send('pointermove', x + 60, y + 40); w.send('pointerup', x + 60, y + 40);
  await w.wait(() => w.service.of('PATCH', /layout/).length === 1);
  const body = w.service.of('PATCH', /layout/)[0].body;
  assert.equal(Object.keys(body.nodes).length + Object.keys(body.cards).length, 3);
  assert.deepEqual(body.nodes['root:lead'], { x: 88, y: 190 });
  assert.deepEqual(body.cards['note:note'], { x: 96, y: 340 });
});

test('the bar of a pick says how many and offers Message, Move and Delete, and no Group', async () => {
  const w = world();
  w.map.selection = new Set(['root:lead', 'root:worker']);
  renderMap(w.document, w.host, w.map);
  const bar = w.host.querySelector('[data-canvas-ui="selection"]');
  assert.equal(bar.getAttribute('data-selection-count'), '2');
  assert.equal(bar.children[0].textContent, '2 selected');
  assert.deepEqual(bar.querySelectorAll('button').map(button => [button.getAttribute('data-action'), button.children[1].textContent]),
    [['canvas-message', 'Message'], ['canvas-move', 'Move'], ['canvas-delete', 'Delete']]);
  assert.equal(w.host.querySelector('[data-action="canvas-group"]'), null);
  const moved = []; w.map.onMoveAgents = ids => moved.push(ids);
  w.host.querySelector('[data-action="canvas-move"]').fire('click', { detail: 1 });
  assert.deepEqual(moved, [['root:lead', 'root:worker']]);
  w.host.querySelector('[data-action="canvas-delete"]').fire('click', { detail: 1 });
  assert.deepEqual(w.log.deleted, [{ units: ['root:lead', 'root:worker'], cluster: null }], 'the app asks first, as it does for one agent');
  assert.equal(w.service.of('POST', /canvas\/groups/).length, 0, 'nothing is grouped');
});

test('Message reaches the distinct agents of the pick through the group message route', () => {
  const w = world();
  w.map.selection = new Set(['root:lead', 'root:worker']);
  renderMap(w.document, w.host, w.map);
  w.host.querySelector('[data-action="canvas-message"]').fire('click', { detail: 1 });
  assert.deepEqual(w.log.groupMessages, [['root:lead', 'root:worker']]);
  w.map.selection = new Set(['root:lead']);
  renderMap(w.document, w.host, w.map);
  assert.equal(w.host.querySelector('[data-canvas-ui="selection"]'), null, 'one card is no pick');
});

// A ring is grabbed on a card that is picked; the wire follows the pointer and the target says whether it can take the wire.
function ring(w, ref, side = 'R') {
  const b = w.box(ref), at = { R: [b.x + b.w, b.y + b.h / 2], L: [b.x, b.y + b.h / 2], T: [b.x + b.w / 2, b.y], B: [b.x + b.w / 2, b.y + b.h] }[side];
  return [at[0] * w.map.view.zoom + w.map.view.x, at[1] * w.map.view.zoom + w.map.view.y];
}
function wire(w, from, to, side = 'R') {
  w.map.selection = new Set([from.startsWith('agent:') ? from.slice(6) : from]);
  const [x, y] = ring(w, from, side), [tx, ty] = w.centre(to);
  w.send('pointerdown', x, y);
  assert.equal(w.map.gesture?.kind, 'connect', 'the ring starts a wire');
  w.send('pointermove', x + 40, y); w.send('pointermove', tx, ty);
  return { drop: () => w.send('pointerup', tx, ty), target: w.card(to) };
}

test('a wire from a ring is drawn live, lights a target that can take it and writes a handoff between agents', async () => {
  const w = world(), pending = wire(w, 'agent:root:lead', 'agent:root:worker');
  assert.ok(w.host.querySelector('[data-connection-live]'), 'the temporary wire is drawn');
  assert.equal(pending.target.getAttribute('data-target'), 'valid');
  assert.equal(w.card('agent:root:lead').getAttribute('data-source'), 'true');
  pending.drop();
  await w.wait(() => w.service.of('POST', /canvas\/connections/).length === 1);
  assert.deepEqual(w.service.of('POST', /canvas\/connections/)[0].body, { from: 'agent:root:lead', to: 'agent:root:worker', kind: 'handoff' });
  assert.equal(w.host.querySelector('[data-connection-live]'), null);
  assert.equal(w.card('agent:root:worker').getAttribute('data-target'), null);
});

test('connections are typed before any write: a handoff between agents and context to a note; a repository and a board are not on the Map', async () => {
  const w = world();
  wire(w, 'agent:root:worker', 'note:note').drop();
  await w.wait(() => w.service.of('POST', /canvas\/connections/).length === 1);
  assert.deepEqual(w.service.of('POST', /canvas\/connections/)[0].body, { from: 'agent:root:worker', to: 'note:note', kind: 'context' });
  wire(w, 'agent:root:lead', 'agent:root:worker').drop();
  await w.wait(() => w.service.of('POST', /canvas\/connections/).length === 2);
  assert.deepEqual(w.service.of('POST', /canvas\/connections/)[1].body, { from: 'agent:root:lead', to: 'agent:root:worker', kind: 'handoff' });
  assert.equal(w.service.of('GET', /attachments/).length, 0, 'there is no board to read');
  for (const ref of ['repository:repo', 'board:board']) assert.equal(w.card(ref), null, ref);
});

test('a wire that cannot be valid shows it and writes nothing: a repeat of a handoff', async () => {
  const w = world();
  const handoff = wire(w, 'agent:root:worker', 'agent:root:lead');
  assert.equal(handoff.target.getAttribute('data-target'), 'invalid', 'worker to lead already has a handoff');
  handoff.drop();
  const [x, y] = ring(w, 'agent:root:lead');
  w.map.selection = new Set(['root:lead']);
  w.send('pointerdown', x, y); w.send('pointermove', x + 30, y); w.send('pointerup', x + 30, y);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual(w.service.of('POST', /canvas\/connections/), []);
  assert.deepEqual(w.service.of('GET', /attachments/), []);
});

test('a wire that starts on a resource and ends on an agent is the same wire turned round', async () => {
  const w = world();
  wire(w, 'note:note', 'agent:root:worker', 'T').drop();
  await w.wait(() => w.service.of('POST', /canvas\/connections/).length === 1);
  assert.deepEqual(w.service.of('POST', /canvas\/connections/)[0].body, { from: 'agent:root:worker', to: 'note:note', kind: 'context' });
});

test('a tap on a ring asks for the lead through the existing operation instead of drawing a wire', () => {
  const w = world(), asked = [];
  w.map.onGroupConnect = (pending, point) => asked.push([pending.source, point]);
  w.map.selection = new Set(['root:worker']);
  const [x, y] = ring(w, 'agent:root:worker', 'L');
  w.send('pointerdown', x, y); w.send('pointerup', x, y);
  assert.equal(asked.length, 1);
  assert.equal(asked[0][0], 'root:worker');
  assert.equal(w.service.of('POST', /connections/).length, 0);
});

test('the canvas menu opens at the pointer with the entries of the board and an insertion point that stays where the person clicked', async () => {
  const w = world({ view: { x: 30, y: 10, zoom: 0.5 } });
  w.send('contextmenu', 500, 420, { button: 2 });
  assert.equal(w.log.menus.length, 1);
  const menu = w.log.menus[0];
  assert.deepEqual(menu.items.map(item => item.id), ['new-conversation', 'new-note', 'paste', 'fit']);
  assert.deepEqual(menu.items.map(item => item.label), ['Conversation', 'Note', 'Paste', 'Fit']);
  assert.deepEqual(menu.items.slice(0, 2).map(item => item.accessibleLabel), ['New conversation', 'New note']);
  assert.deepEqual([menu.x, menu.y], [500, 420]);
  assert.deepEqual(menu.world, { x: 940, y: 820 });
  menu.x = 8; menu.y = 8; // the menu moved to stay on screen; the point where things are inserted did not
  menu.items[0].run();
  assert.deepEqual(w.log.conversations, [{ position: { x: 842, y: 776 } }]);
  menu.items[1].run();
  await w.wait(() => w.service.of('POST', /canvas\/cards/).length === 1);
  assert.deepEqual(w.service.of('POST', /canvas\/cards/)[0].body, { kind: 'note', title: 'New note', text: 'New note', position: { x: 852, y: 792 }, expectedLayoutRevision: 'layout-r1' });
});

test('the menu offers no Group, Repository or Board: the Map shows projects only', () => {
  const w = world();
  w.send('contextmenu', 100, 100, { button: 2 });
  const ids = w.log.menus[0].items.map(item => item.id);
  for (const id of ['new-group', 'add-repository', 'add-board']) assert.equal(ids.includes(id), false, id);
});

test('the menu speaks Spanish with the same entries', () => {
  const w = world({ extra: { settings: { language: 'es' } } });
  w.send('contextmenu', 500, 420, { button: 2 });
  assert.deepEqual(w.log.menus[0].items.map(item => item.label), ['Conversación', 'Nota', 'Pegar', 'Ajustar']);
  assert.deepEqual(w.log.menus[0].items.slice(0, 2).map(item => item.accessibleLabel), ['Nueva conversación', 'Nueva nota']);
});

test('Paste takes only known card data or plain text, and refuses markup, files and oversized text', async () => {
  const clip = cards => JSON.stringify({ format: CLIP_FORMAT, cards });
  assert.deepEqual(parseClipboard('Remember the discount'), [{ kind: 'note', text: 'Remember the discount' }]);
  assert.equal(parseClipboard(clip([{ kind: 'note', text: 'One' }, { kind: 'repository', resourceId: 'docs' }, { kind: 'board', resourceId: 'cart' }])).length, 3);
  for (const bad of ['<script>alert(1)</script>', '<b>bold</b>', '', '   ', 'x'.repeat(8001), 'bell\u0007', clip([{ kind: 'agent', id: 'root:lead' }]), clip([]), clip(Array.from({ length: 21 }, () => ({ kind: 'note', text: 'n' }))),
    JSON.stringify({ format: 'other', cards: [] }), clip([{ kind: 'note', text: '<i>x</i>' }]), '{not json', null, 42]) assert.equal(parseClipboard(bad), null, String(bad).slice(0, 20));
  const w = world();
  w.map.readClipboard = async () => '<p>html</p>';
  w.send('contextmenu', 200, 500, { button: 2 });
  w.log.menus[0].items.find(item => item.id === 'paste').run();
  await w.wait(() => w.controller().state.notice);
  assert.equal(w.service.of('POST', /canvas\/cards/).length, 0);
  w.map.readClipboard = async () => clip([{ kind: 'note', text: 'Pasted' }, { kind: 'repository', resourceId: 'docs' }]);
  w.log.menus[0].items.find(item => item.id === 'paste').run();
  await w.wait(() => w.service.of('POST', /canvas\/cards/).length === 2);
  assert.deepEqual(w.service.of('POST', /canvas\/cards/).map(call => call.body.position), [{ x: 112, y: 472 }, { x: 169, y: 506 }]);
});

test('a note is edited in place: double click, commit on blur, Escape cancels, an unchanged or empty note writes nothing', async () => {
  const w = world(), [x, y] = w.centre('note:note');
  const edit = () => w.card('note:note').dispatch('dblclick', { clientX: x, clientY: y, target: w.card('note:note') });
  edit();
  const editor = w.host.querySelector('[data-canvas-editor="note:note"]');
  assert.ok(editor, 'the note became a text field');
  assert.equal(editor.value, 'Free shipping waits.');
  assert.equal(w.card('note:note').tagName, 'DIV', 'a field cannot live inside a button');
  editor.value = 'Free shipping over 50'; editor.fire('input', {});
  assert.equal(w.store.drafts.get('note:note'), 'Free shipping over 50', 'the text is a draft until it is committed');
  renderMap(w.document, w.host, w.map);
  assert.equal(w.host.querySelector('[data-canvas-editor="note:note"]').value, 'Free shipping over 50', 'a redraw keeps what was typed');
  w.host.querySelector('[data-canvas-editor="note:note"]').fire('blur', {});
  await w.wait(() => w.service.of('PATCH', /canvas\/cards/).length === 1);
  assert.deepEqual(w.service.of('PATCH', /canvas\/cards/)[0].body, { expectedRevision: 'note-r1', text: 'Free shipping over 50' });
  assert.equal(w.store.drafts.has('note:note'), false);
  await w.wait(() => w.card('note:note').textContent.includes('over 50'));
  edit();
  const again = w.host.querySelector('[data-canvas-editor="note:note"]');
  again.value = 'Dropped idea'; again.fire('input', {});
  again.fire('keydown', { key: 'Escape' });
  assert.equal(w.host.querySelector('[data-canvas-editor]'), null);
  assert.ok(w.card('note:note').textContent.includes('over 50'), 'Escape restores the note');
  again.fire('blur', {});
  edit();
  w.host.querySelector('[data-canvas-editor]').fire('blur', {});
  edit();
  const empty = w.host.querySelector('[data-canvas-editor]'); empty.value = '   '; empty.fire('input', {}); empty.fire('blur', {});
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(w.service.of('PATCH', /canvas\/cards/).length, 1);
});

test('More disconnects an agent, and Delete or Backspace delete it after the app asks', async () => {
  const w = world();
  const open = ref => { w.map.selection = new Set([ref]); return w.controller().cardMenu(w.map.canvasModel.byRef.get(ref), { x: 5, y: 5 }); };
  const kinds = spec => spec.items.map(item => item.id).filter(id => ['disconnect', 'remove', 'delete'].includes(id));
  const spec = open('agent:root:worker');
  assert.deepEqual(kinds(spec), ['disconnect', 'delete']);
  spec.items.find(item => item.id === 'disconnect').run();
  await w.wait(() => w.service.of('DELETE', /canvas\/connections/).length === 2);
  const bodies = w.service.of('DELETE', /canvas\/connections/).map(call => [call.path.split('/').pop(), call.body]);
  assert.deepEqual(bodies.find(([id]) => id === 'hand')[1], { expectedRevision: 'hand-r1' });
  assert.deepEqual(bodies.find(([id]) => id === 'lead-worker')[1], { expectedRevision: 'worker-rev', confirmed: true });
  const note = open('note:note');
  assert.deepEqual(kinds(note), ['remove']);
  note.items.find(item => item.id === 'remove').run();
  await w.wait(() => w.service.of('DELETE', /canvas\/cards/).length === 1);
  assert.deepEqual(w.service.of('DELETE', /canvas\/cards/)[0].body, { expectedRevision: 'note-r1', expectedLayoutRevision: 'layout-r1' });
  await w.wait(() => !w.card('note:note'));
  w.map.selection = new Set(['root:worker']);
  w.host.dispatch('keydown', { key: 'Delete', target: w.host });
  assert.deepEqual(w.log.deleted, [{ units: ['root:worker'], cluster: null }], 'an agent is deleted through the existing confirmation and Undo');
});

test('keys act on the canvas, but never while typing in a field, a note or a menu', async () => {
  const w = world();
  w.map.selection = new Set(['note:note', 'root:worker']);
  w.host.dispatch('keydown', { key: 'ArrowRight', target: w.card('agent:root:worker') });
  assert.deepEqual(w.map.positions['root:worker'], { x: 338, y: 64 }, 'on the canvas the same key moves the pick');
  await w.wait(() => w.map.persistState === 'saved' && !w.map.pending.size);
  const writes = w.service.calls.filter(call => call.method !== 'GET').length;
  const input = w.document.createElement('input'), menu = w.document.createElement('div');
  menu.setAttribute('role', 'menu'); const item = w.document.createElement('button'); menu.append(item);
  for (const target of [input, item]) for (const key of ['Delete', 'Backspace', 'ArrowRight', ' ', 'f']) w.host.dispatch('keydown', { key, target });
  const editable = w.document.createElement('div'); editable.isContentEditable = true;
  w.host.dispatch('keydown', { key: 'Delete', target: editable });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(w.service.calls.filter(call => call.method !== 'GET').length, writes, 'nothing was written');
  assert.deepEqual(w.log.deleted, []);
  assert.equal(w.host.getAttribute('data-pan'), null);
  assert.deepEqual(w.map.positions['root:worker'], { x: 338, y: 64 });
});

test('the wheel zooms about the pointer between 40% and 200%, and the world point under the pointer does not move', () => {
  const w = world({ view: { x: 120, y: 60, zoom: 1 } }), under = point => ({ x: (point.x - w.map.view.x) / w.map.view.zoom, y: (point.y - w.map.view.y) / w.map.view.zoom });
  const pointer = { x: 410, y: 275 }, before = under(pointer);
  w.host.dispatch('wheel', { clientX: pointer.x, clientY: pointer.y, deltaY: -240, deltaMode: 0 });
  assert.ok(w.map.view.zoom > 1);
  const after = under(pointer);
  assert.ok(Math.abs(after.x - before.x) < 1e-9 && Math.abs(after.y - before.y) < 1e-9);
  for (let step = 0; step < 40; step += 1) w.host.dispatch('wheel', { clientX: 600, clientY: 300, deltaY: -400, deltaMode: 0 });
  assert.equal(w.map.view.zoom, 2);
  for (let step = 0; step < 80; step += 1) w.host.dispatch('wheel', { clientX: 600, clientY: 300, deltaY: 400, deltaMode: 0 });
  assert.equal(w.map.view.zoom, 0.4);
  assert.equal(w.host.querySelector('[data-action="zoom-reset"]').textContent, '40%');
});

test('the middle button and Space held pan the view and move no card', async () => {
  const w = world();
  w.send('pointerdown', 400, 500, { button: 1 }); w.send('pointermove', 460, 540); w.send('pointerup', 460, 540, { button: 1 });
  assert.deepEqual([w.map.view.x, w.map.view.y], [60, 40]);
  w.host.dispatch('keydown', { key: ' ', target: w.host });
  assert.equal(w.host.getAttribute('data-pan'), 'true');
  const [x, y] = w.centre('agent:root:lead');
  w.send('pointerdown', x, y); w.send('pointermove', x - 30, y + 10); w.send('pointerup', x - 30, y + 10);
  assert.deepEqual([w.map.view.x, w.map.view.y], [30, 50]);
  assert.deepEqual(w.map.positions['root:lead'], { x: 28, y: 150 }, 'the card under the pointer stayed');
  w.host.dispatch('keyup', { key: ' ' });
  assert.equal(w.host.getAttribute('data-pan'), 'false');
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(w.service.of('PATCH', /layout/).length, 0);
});

test('arrow keys move a pick by 8, with Shift by 32, and save it', async () => {
  const w = world();
  w.map.selection = new Set(['root:lead', 'note:note']);
  w.host.dispatch('keydown', { key: 'ArrowRight', target: w.card('agent:root:lead') });
  assert.deepEqual(w.map.positions['root:lead'], { x: 36, y: 150 });
  w.host.dispatch('keydown', { key: 'ArrowDown', shiftKey: true, target: w.card('agent:root:lead') });
  assert.deepEqual(w.map.positions['root:lead'], { x: 36, y: 182 });
  assert.deepEqual(w.map.positions['note:note'], { x: 44, y: 332 });
  w.host.dispatch('keydown', { key: 'ArrowLeft', target: w.card('agent:root:lead') });
  w.host.dispatch('keydown', { key: 'ArrowUp', target: w.card('agent:root:lead') });
  assert.deepEqual(w.map.positions['root:lead'], { x: 28, y: 174 });
  await w.wait(() => w.map.persistState === 'saved' && !w.map.pending.size);
  assert.deepEqual(w.service.state.layout.nodes['root:lead'], { x: 28, y: 174 });
  assert.deepEqual(w.service.state.layout.cards['note:note'], { x: 36, y: 324 });
});

test('Fit frames exactly the cards drawn with a margin, and the Fit button does the same', () => {
  const w = world();
  const all = [...w.map.canvasModel.cards.map(card => card.box), ...w.map.canvasModel.projects.map(project => project.bounds)];
  const bounds = { x1: Math.min(...all.map(i => i.x)), y1: Math.min(...all.map(i => i.y)), x2: Math.max(...all.map(i => i.x + i.w)), y2: Math.max(...all.map(i => i.y + i.h)) };
  w.host.querySelector('[data-action="fit-map"]').fire('click', { detail: 1 });
  const view = w.map.view, shown = { x1: bounds.x1 * view.zoom + view.x, y1: bounds.y1 * view.zoom + view.y, x2: bounds.x2 * view.zoom + view.x, y2: bounds.y2 * view.zoom + view.y };
  assert.ok(view.zoom > 0.4 && view.zoom <= 1.15);
  assert.ok(shown.x1 >= 47.5 && shown.y1 >= 47.5 && shown.x2 <= 952.5 && shown.y2 <= 652.5, JSON.stringify(shown));
  assert.ok(view.zoom === 1.15 || Math.abs(shown.x1 - 48) < 0.5 || Math.abs(1000 - shown.x2 - 48) < 0.5 || Math.abs(shown.y1 - 48) < 0.5 || Math.abs(700 - shown.y2 - 48) < 0.5, 'a close view, or one axis touches the margin');
  assert.ok(Math.abs((shown.x1 + shown.x2) / 2 - 500) < 0.5 && Math.abs((shown.y1 + shown.y2) / 2 - 350) < 0.5, 'centred in the stage');
  const stage = world();
  stage.host.box = { left: 0, top: 0, width: 1024, height: 768 };
  stage.controller().fit();
  assert.ok(stage.map.view.zoom > 0.6, `Fit at 1024 x 768 left the cards at ${Math.round(stage.map.view.zoom * 100)}%`);
});

test('a touch pointer never opens hover tools, and the focus a press gives its card does not redraw the card under the finger or the pointer', () => {
  const w = world(), [x, y] = w.centre('agent:root:lead'), [wx, wy] = w.centre('agent:root:worker');
  w.send('pointermove', x, y);
  w.timers.advance(HOVER_MS);
  assert.ok(w.host.querySelector('[data-tools-for="agent:root:lead"]'), 'a mouse pointer opens the tools');
  w.controller().hideTools(true); w.controller().hover(null);
  w.send('pointermove', wx, wy, { pointerType: 'touch' });
  w.timers.advance(HOVER_MS * 3);
  assert.equal(w.host.querySelector('[data-tools-for]'), null, 'a touch pointer does not');
  w.card('agent:root:worker').dispatch('focusin', {});
  assert.ok(w.host.querySelector('[data-tools-for="agent:root:worker"]'), 'the keyboard arriving on a card does');
  w.controller().hideTools(true);
  w.send('pointerdown', x, y);
  const pressed = w.card('agent:root:lead');
  w.card('agent:root:lead').dispatch('focusin', {});
  assert.equal(w.host.querySelector('[data-tools-for]'), null, 'a press is not the keyboard');
  assert.equal(w.card('agent:root:lead'), pressed, 'the pressed card is the same element, so its transition keeps running');
  w.send('pointerup', x, y);
});

test('a drop settles without drawing the canvas again on every frame, so the spring is not restarted', () => {
  const w = world(), frames = [];
  w.document.defaultView.requestAnimationFrame = callback => { frames.push(callback); return frames.length; };
  const [x, y] = w.centre('agent:root:lead');
  w.send('pointerdown', x, y); w.send('pointermove', x + 40, y); w.send('pointerup', x + 40, y);
  assert.equal(w.controller().state.settling.size, 1);
  assert.equal(w.map.canvasFrame ?? null, null, 'no frame is queued to draw the whole canvas again while the card settles');
  assert.equal(w.card('agent:root:lead').getAttribute('data-state'), 'settle');
});

test('a project is held by its name: a press on it never starts a gesture of the canvas', () => {
  const w = world();
  const title = w.host.querySelector('[data-project-title="shop-cluster"]');
  assert.ok(title, 'the project has its name as a handle');
  assert.equal(title.textContent, 'Shop');
  title.dispatch('pointerdown', { clientX: 120, clientY: 100, pointerId: 1, button: 0, target: title });
  assert.equal(w.map.gesture, null);
});


// ---- B10 correction: the bar of a pick, the new frame in view, the canvas menu and the card tools
const canvasModule = await import('../gui/app/canvas-controller.mjs');
const mapModule = await import('../gui/app/map.mjs');
const overlaps = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;

test('correction 1: the bar of a pick goes above what it selects, with a gap, and below only when there is no room', () => {
  const { placeSelectionBar } = canvasModule, stage = { left: 0, top: 0, right: 1000, bottom: 700 }, size = { w: 200, h: 38 };
  const above = placeSelectionBar({ size, anchor: { left: 400, top: 300, right: 600, bottom: 380 }, stage });
  assert.deepEqual(above, { left: 400, top: 248, below: false }, 'centred above the pick, 14 px clear of it');
  const flipped = placeSelectionBar({ size, anchor: { left: 400, top: 40, right: 600, bottom: 140 }, stage });
  assert.deepEqual(flipped, { left: 400, top: 154, below: true }, 'no room above: 14 px under the pick');
});

test('correction 1: the bar never covers a card, the name of a frame or the zoom bar, and keeps inside the stage', () => {
  const { placeSelectionBar } = canvasModule, stage = { left: 0, top: 0, right: 1000, bottom: 700 }, size = { w: 200, h: 38 };
  const anchor = { left: 400, top: 300, right: 600, bottom: 380 };
  const name = { left: 380, top: 240, right: 520, bottom: 270 }, card = { left: 560, top: 236, right: 700, bottom: 290 }, zoom = { left: 14, top: 640, right: 190, bottom: 686 };
  for (const obstacles of [[name], [name, card], [{ left: 380, top: 240, right: 620, bottom: 290 }], [zoom]]) {
    const spot = placeSelectionBar({ size, anchor, obstacles, stage }), box = { left: spot.left, top: spot.top, right: spot.left + size.w, bottom: spot.top + size.h };
    assert.equal(obstacles.some(item => overlaps(box, item)), false, `${JSON.stringify(spot)} covers an obstacle`);
    assert.ok(box.left >= 8 && box.right <= 992 && box.top >= 8 && box.bottom <= 692, JSON.stringify(spot));
    assert.equal(overlaps(box, anchor), false, 'and it never sits on what it selects');
  }
  const low = placeSelectionBar({ size, anchor: { left: 20, top: 560, right: 180, bottom: 620 }, obstacles: [zoom], stage });
  assert.equal(overlaps({ left: low.left, top: low.top, right: low.left + 200, bottom: low.top + 38 }, zoom), false, 'a pick beside the zoom bar keeps clear of it');
});

test('correction 1: the drawn bar of a pick is clear of the cards, the names of the projects and the zoom bar', () => {
  const w = world();
  w.map.selection = new Set(['root:lead', 'root:worker']);
  renderMap(w.document, w.host, w.map);
  const bar = w.host.querySelector('.canvas-selbar');
  assert.ok(bar, 'the bar is drawn');
  // The fake stage has no layout: give the bar and the cards boxes and draw the placement again.
  bar.box = { left: 0, top: 0, width: 220, height: 38 };
  for (const element of w.host.querySelectorAll('.canvas-card')) { const b = w.map.canvasModel.byRef.get(element.getAttribute('data-card-ref')).box; element.box = { left: b.x, top: b.y, width: b.w, height: b.h }; }
  mapModule.placeCanvasFloating(w.map, w.host);
  const left = Number.parseFloat(bar.style.left), top = Number.parseFloat(bar.style.top), spot = { left, top, right: left + 220, bottom: top + 38 };
  for (const card of w.map.canvasModel.cards) {
    const b = card.box;
    assert.equal(overlaps(spot, { left: b.x, top: b.y, right: b.x + b.w, bottom: b.y + b.h }), false, `the bar ${JSON.stringify(spot)} is on ${card.ref}`);
  }
  assert.equal(bar.getAttribute('data-placed'), 'true');
});

test('correction 2: a frame is brought into view by the least pan, with the margin Fit uses, and the zoom stays', () => {
  const { revealBox, FIT_MARGIN } = canvasModule, rect = { width: 1000, height: 700 }, view = { x: 0, y: 0, zoom: 1 };
  assert.equal(FIT_MARGIN, 48);
  assert.deepEqual(revealBox(view, rect, { x: -20, y: -34, w: 300, h: 200 }), { x: 68, y: 82, zoom: 1 }, 'past the top and the left: pushed in to the margin');
  assert.deepEqual(revealBox(view, rect, { x: 800, y: 300, w: 300, h: 100 }), { x: -148, y: 0, zoom: 1 }, 'past the right: pulled back by the least');
  assert.deepEqual(revealBox(view, rect, { x: 100, y: 100, w: 300, h: 200 }), view, 'a frame already inside moves nothing');
  assert.deepEqual(revealBox({ x: 10, y: 20, zoom: 0.5 }, rect, { x: -200, y: -200, w: 100, h: 100 }), { x: 148, y: 148, zoom: 0.5 }, 'at any zoom');
  assert.deepEqual(revealBox(view, rect, { x: -50, y: -50, w: 4000, h: 4000 }), { x: 98, y: 98, zoom: 1 }, 'a frame larger than the stage keeps its name, at the top left, in view');
});

test('correction 2: the Map has no Group to bring into view: the menu and the bar offer none', () => {
  const w = world({ view: { x: 0, y: 0, zoom: 1 } });
  w.map.selection = new Set(['root:lead', 'root:worker']);
  renderMap(w.document, w.host, w.map);
  assert.equal(w.host.querySelector('[data-action="canvas-group"]'), null);
  assert.equal(w.map.canvasModel.frames.length, 0);
});

test('correction 3: the canvas menu opens with every entry plain, and stays inside the stage while the insertion point stays put', async () => {
  const w = world({ view: { x: 30, y: 10, zoom: 0.5 } }), menu = w.document.createElement('div');
  const entries = {};
  for (const id of ['new-conversation', 'new-note', 'paste']) {
    const entry = w.document.createElement('button'), svg = w.document.createElement('svg'), path = w.document.createElement('path');
    entry.setAttribute('data-action', `context-${id}`); entry.className = 'context-item is-primary'; path.setAttribute('d', 'M0 0'); svg.append(path); entry.append(svg); menu.append(entry); entries[id] = path;
  }
  menu.box = { left: 900, top: 650, width: 224, height: 300 }; menu.style = {};
  w.map.openMenu = spec => { w.log.menus.push(spec); return { menu }; };
  w.send('contextmenu', 900, 650, { button: 2 });
  const spec = w.log.menus[0];
  assert.equal(spec.items.some(item => item.primary), false, 'no entry opens filled');
  assert.equal(menu.getAttribute('data-canvas-menu'), 'true');
  const stage = w.host.getBoundingClientRect();
  assert.ok(Number.parseFloat(menu.style.left) + 224 <= stage.right - 8 + 0.5 && Number.parseFloat(menu.style.top) + 300 <= stage.bottom - 8 + 0.5, `the menu is at ${menu.style.left}, ${menu.style.top}`);
  assert.deepEqual([spec.x, spec.y], [900, 650], 'the menu was asked for at the pointer');
  assert.deepEqual(spec.world, { x: 1740, y: 1280 }, 'the insertion point is where the person clicked');
  assert.deepEqual(spec.items.map(item => item.glyph), ['chats', 'document', 'document', 'focus']);
  assert.equal(entries['new-note'].getAttribute('d'), canvasModule.MENU_PATHS['new-note'], 'the note has the page of the board');
  assert.equal(entries.paste.getAttribute('d'), canvasModule.MENU_PATHS.paste);
  assert.equal(entries['new-conversation'].getAttribute('d'), canvasModule.MENU_PATHS['new-conversation'], 'each entry has the mark of the board');
  spec.items.find(item => item.id === 'new-note').run();
  await w.wait(() => w.service.of('POST', /canvas\/cards/).length === 1);
  assert.deepEqual(w.service.of('POST', /canvas\/cards/)[0].body.position, { x: 1740 - 88, y: 1280 - 28 }, 'a note is placed at the click, not where the menu moved to');
});

test('correction 3: the card menu and the resource menu rest plain too', () => {
  const w = world();
  w.map.selection = new Set(['agent:root:lead']);
  const spec = w.controller().cardMenu(w.map.canvasModel.byRef.get('agent:root:lead'), { x: 5, y: 5 });
  assert.equal(spec.items.some(item => item.primary), false);
  assert.equal(w.log.menus[0].items.some(item => item.primary), false);
  w.send('contextmenu', 500, 420, { button: 2 });
  assert.equal(w.log.menus.at(-1).items.some(item => item.primary), false, 'the canvas menu has no filled first entry');
});

test('correction 4: Open carries the open mark, Message the chat mark, and More is three dots with a name', () => {
  const w = world(), [x, y] = w.centre('agent:root:lead');
  w.send('pointermove', x, y);
  w.timers.advance(HOVER_MS);
  const tool = name => w.host.querySelector(`[data-tool="${name}"]`), mark = name => tool(name).querySelector('path')?.getAttribute('d');
  assert.equal(mark('open'), mapModule.TOOL_PATHS.open);
  assert.equal(mark('message'), 'M5 6h14v9H8l-3 3z', 'the chat bubble the icon set draws');
  assert.equal(mark('more'), mapModule.TOOL_PATHS.more);
  assert.deepEqual(['open', 'message', 'more'].map(name => tool(name).querySelectorAll('span').map(span => span.textContent)), [['Open'], ['Message'], []], 'More has no word');
  assert.equal(tool('more').getAttribute('aria-label'), 'More, Lead');
  assert.equal(tool('more').getAttribute('title'), 'More');
  assert.equal(tool('open').getAttribute('aria-label'), 'Open, Lead');
});
