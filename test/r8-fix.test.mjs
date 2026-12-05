import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createAddController, retryAdd } from '../gui/app/add-controller.mjs';
import { renderAdd } from '../gui/app/add-view.mjs';
import { createApi } from '../gui/app/api.mjs';
import { createThread } from '../gui/app/chats.mjs';
import { renderConversationList } from '../gui/app/conversation-list.mjs';
import { renderDevicesPage } from '../gui/app/devices-view.mjs';
import { text } from '../gui/app/i18n.mjs';
import { createPagedList, loadAll } from '../gui/app/lists.mjs';
import { dispose, mount, renderBar, renderShell } from '../gui/app/main.mjs';
import { openWidgetMenu } from '../gui/app/widget-access.mjs';
import { applyEvent, createStore } from '../gui/app/state.mjs';
import { createDom } from './canvas-dom-fixture.mjs';
import { Page } from './visual/chrome.mjs';

test('a scene clicks the enabled replacement when the visible row is redrawn', async () => {
  const { document, host } = createDom();
  const selector = '[data-action="add-continue"]';
  const row = () => {
    const button = document.createElement('button');
    button.setAttribute('data-action', 'add-continue');
    button.box = { left: 10, top: 20, width: 80, height: 20 };
    button.getBoundingClientRect = () => ({ ...button.box, x: button.box.left, y: button.box.top });
    button.scrollIntoView = () => {};
    button.matches = css => css === ':disabled' && button.disabled;
    host.replaceChildren(button);
    return button;
  };
  let current = row(), frames = 0;
  document.querySelectorAll = css => host.querySelectorAll(css);
  document.elementFromPoint = () => current;
  const page = new Page({}, 'target', 'session');
  page.eval = (fn, ...args) => runInNewContext('(' + fn + ')(...args)', { args, document, setTimeout, clearTimeout, requestAnimationFrame: callback => {
    frames++;
    if (frames === 1) { current = row(); current.disabled = true; current.box.top = 40; }
    if (frames === 5) current.disabled = false;
    callback();
  } });
  const presses = [];
  page.mouseEvent = (type, x, y) => { if (type === 'mousePressed') presses.push([x, y, current.disabled]); };
  await page.click(selector);
  assert.deepEqual(presses, [[50, 50, false]]);
});

for (const kind of ['widget', 'agent']) test('a transcript redraw preserves the ' + kind + ' menu until the person scrolls', async t => {
  const { document, host } = createDom();
  document.documentElement.dataset = {};
  document.body = document.createElement('body');
  document.body.append(host);
  const create = document.createElement.bind(document);
  document.createElement = tag => {
    const node = create(tag), append = node.append.bind(node);
    node.append = (...children) => append(...children.map(child => typeof child === 'string' ? document.createTextNode(child) : child));
    return node;
  };
  const listeners = new Map();
  document.addEventListener = (type, fn) => listeners.set(type, fn);
  document.removeEventListener = type => listeners.delete(type);
  const app = await mount(host, { location: new URL('https://example.invalid/gui/test'), history: { replaceState() {} },
    fetch: async () => { throw new Error('Offline fixture'); } });
  t.after(() => dispose(app));
  const worker = { id: 'root:one', unit: 'one', role: 'executor' };
  Object.assign(app, { layout: 'desktop', language: 'en' });
  app.api.token = 'fixture';
  app.store.view = { mind: { machine: 'Desk' }, units: [worker], settings: {}, counts: {} };
  app.store.indexes.units.set(worker.id, worker);
  app.store.capabilities = ['unit.create', 'chat.manage'];
  app.store.selected.unitId = worker.id;
  app.thread = createThread({ id: 'chat', title: 'One', kind: 'direct', members: ['root:master', worker.id] });
  app.thread.nearBottom = false;
  app.thread.scrollTop = 120;
  renderShell(app);
  if (kind === 'widget') openWidgetMenu(document, { x: 40, y: 40, language: 'en', permissions: true });
  else app.mapState.onConnectDrop({ source: worker.id, x: 40, y: 40 });
  const menu = document.body.querySelector('[data-context-menu]');
  assert.ok(menu.querySelector(kind === 'widget' ? '[data-action="context-widget-permissions"]' : '[data-action="context-new-cluster"]'));
  renderShell(app);
  const transcript = host.querySelector('.transcript');
  assert.equal(transcript.scrollTop, 120);
  listeners.get('scroll')({ target: transcript });
  assert.ok(document.body.contains(menu), 'the queued scroll from restoring the transcript keeps the menu open');
  transcript.fire('scroll');
  transcript.scrollTop = 90;
  listeners.get('scroll')({ target: transcript });
  assert.equal(menu.parent, null);
});

test('More offers Resume after the last local session stops on the live stream', async () => {
  const { document, host } = createDom();
  document.body = host;
  const store = createStore();
  const worker = { id: 'root:worker', machine: 'Desk', revision: 'one', live: { kind: 'working' } };
  const remote = { ...worker, id: 'root:remote', machine: 'Studio' };
  store.view = { mind: { machine: 'Desk' }, units: [worker, remote] };
  for (const unit of store.view.units) store.indexes.units.set(unit.id, unit);
  store.capabilities = ['session.stop'];
  const app = { root: host, layout: 'desktop', mode: 'map', language: 'en', store };
  const bar = renderBar(app, (key, values) => text('en', key, values), { waiting: 0 });
  const more = bar.querySelector('[data-action="bar-more"]');
  more.fire('click');
  assert.ok(host.querySelector('[data-action="context-stop-all"]'));
  app.stopAll = { stoppedAt: '2026-11-20T10:00:00Z', sessions: [{ unitId: worker.id, state: 'stopped' }] };
  await applyEvent(store, null, { name: 'unit.changed', envelope: { data: { unit: { ...worker, live: { kind: 'stopped' } } } } });
  more.fire('click');
  assert.ok(host.querySelector('[data-action="context-resume-all"]'));
  assert.equal(host.querySelector('[data-action="context-stop-all"]'), null);
});

test('a failed phone list read shows Retry as soon as the response arrives', async () => {
  const { document, host } = createDom();
  const list = createPagedList({ store: createStore(), name: 'units', route: '/units' });
  let fail;
  list.request = () => new Promise((resolve, reject) => { fail = reject; });
  list.onUpdate = () => host.replaceChildren(renderConversationList(document, { rows: [], state: { query: 'missing' },
    language: 'en', phone: true, status: list.status }));
  const read = loadAll(list);
  list.onUpdate();
  assert.equal(host.querySelector('[data-empty="conversations"]').textContent, 'Loading the list.');
  fail(new Error('List unavailable.'));
  const result = await read;
  assert.equal(result.error.message, 'List unavailable.');
  assert.ok(host.querySelector('[data-action="retry-conversations"]'));
});

test('the host computer has a disabled Remove with no note, and a disabled item with a note keeps it on a separate wrapping line', () => {
  const { document } = createDom({ width: 1024, language: 'es' });
  const page = renderDevicesPage(document, { language: 'es', canManage: true, menu: 'studio',
    counts: { computers: 1 }, items: [{ kind: 'computer', id: 'studio', name: 'Studio', host: true, state: 'online' }] });
  const action = page.querySelector('[data-action="device-put-out"]');
  assert.equal(action.getAttribute('aria-disabled'), 'true');
  assert.equal(action.querySelector('.dv-ml').textContent, 'Quitar');
  assert.equal(action.querySelector('.dv-mn'), null);
  // a computer that is not the host: its "host on it" entry is disabled and names where it is done
  const other = renderDevicesPage(document, { language: 'es', canManage: true, menu: 'desk',
    counts: { computers: 1 }, items: [{ kind: 'computer', id: 'desk', name: 'Desk', state: 'online' }] });
  const noted = other.querySelector('[data-action="device-host"]');
  assert.equal(noted.getAttribute('aria-disabled'), 'true');
  assert.equal(noted.querySelector('.dv-mn').textContent, 'Desde Desk');
  const css = readFileSync(new URL('../gui/app/styles.css', import.meta.url), 'utf8');
  assert.match(css.match(/\.dv-mi\s*\{([^}]+)}/)[1], /grid-template-columns:\s*\S+ minmax\(0, 1fr\)/);
  assert.match(css.match(/\.dv-mn\s*\{([^}]+)}/)[1], /grid-column:\s*2\b[^}]*overflow-wrap:\s*anywhere/);
});

test('scope changes keep the reviewed selection through an empty inspection response', async () => {
  const { document } = createDom();
  const source = { kind: 'link', url: 'https://example.invalid/sample' };
  const candidate = { id: 'pdf', name: 'pdf', title: 'PDF', kind: 'skill', supported: true, check: { eligible: true } };
  const ready = { id: '22222222-2222-4222-8222-222222222222', state: 'ready', sourceDisplay: source.url,
    candidates: [candidate], choices: { units: [{ id: 'one' }], groups: [] } };
  const api = createApi({ location: { origin: 'https://example.invalid' }, fetch: async (_url, { method }) =>
    Response.json({ contract: 'hivem1nd-gui-v3', data: method === 'POST' ? { ...ready, state: 'inspecting', candidates: [] } : ready,
      meta: { requestId: 'fixture', readAt: '2026-11-20T10:00:00Z', eventCursor: '', sync: 'local' } }) });
  api.token = 'fixture';
  let poll;
  const controller = createAddController(api, { state: { machine: 'Desk', source, pending: 'accept' },
    schedule: action => { poll = action; return 1; }, cancel() {} });
  Object.assign(controller.model, { stage: 'check', errorCode: 'scope_changed',
    preview: { ...ready, id: '11111111-1111-4111-8111-111111111111' }, selected: [candidate.id],
    scopes: { pdf: { everyUnit: false, units: ['one'], groups: ['removed'] } } });
  await retryAdd(controller);
  assert.equal(controller.model.busy, true);
  await poll();
  const dialog = renderAdd(document, controller.model, {});
  assert.equal(dialog.querySelector('[data-candidate-id="pdf"]').querySelector('input').checked, true);
  assert.equal(dialog.querySelector('[data-action="add-continue"]').getAttribute('disabled'), null);
  assert.deepEqual(controller.model.scopes.pdf, { everyUnit: false, units: ['one'], groups: [] });
});
