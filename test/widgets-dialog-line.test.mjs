import assert from 'node:assert/strict';
import test from 'node:test';
import { createApi } from '../gui/app/api.mjs';
import { createLine } from '../gui/app/widget-queue.mjs';
import { createWidgetLayer } from '../gui/app/widget-windows.mjs';
import { disposeWidgets, inlineWidget } from '../gui/app/widgets.mjs';
import { byAction, dom, tick } from './widgets-dom.mjs';

const key = 'chat:clock';
const part = n => ({
  id: 'clock', label: 'Revision ' + n, hash: String(n).padStart(64, '0'),
  assetId: String(n).padStart(8, '0') + '-0000-4000-8000-000000000000.m1w', widget: { detachable: true },
});
const site = n => 'https://site' + n + '.example';

function fixture() {
  const { document, win, Node } = dom();
  const calls = [], writes = [];
  const api = createApi({
    location: { origin: 'https://example.invalid', hash: '#session=fixture' },
    history: { replaceState() {} },
    fetch: async (url, request) => {
      writes.push([request.method, new URL(url).pathname, request.body ? JSON.parse(request.body) : null]);
      return { status: 204 };
    },
  });
  const host = {
    window: win, t: name => name, api, now: () => win.now,
    mint(_api, _chat, assetId) {
      const gate = Promise.withResolvers();
      calls.push({ assetId, ...gate });
      return gate.promise;
    },
  };
  return {
    document, host, calls, writes, Node,
    dialogs: () => document.querySelectorAll('[data-widget-permissions]'),
    answer(index, n, granted = []) {
      assert.equal(calls[index]?.assetId, part(n).assetId);
      calls[index].resolve({
        url: 'https://example.invalid/widget-frame/' + index, hash: part(n).hash, package: true, decided: true,
        permissions: { network: [site(n)], networkReason: 'From answer ' + index }, granted,
      });
      return tick();
    },
    permissions(entry) {
      const frame = entry.iframe;
      frame.rect = { left: 0, top: 0, width: 300, height: 200 };
      frame.focus();
      win.advance(1100);
      win.emit(frame.contentWindow, { onem1nd: 1, type: 'menu', x: 5, y: 5, items: [] });
      document.querySelector('[data-context-menu]').children.find(node => node.textContent === 'Permissions').click();
    },
  };
}

function board(t, w, desktop = null) {
  const layer = createWidgetLayer(w.document, { ...w.host, desktop: () => desktop });
  w.document.body.append(layer.element);
  t.after(() => layer.dispose());
  return { entry: () => layer.entry(key), arrive: n => layer.arrive('chat', [part(n)]) };
}

test('a dialog waits for an access mint and the latest queued dialog keeps its place in arrival order', async () => {
  const line = createLine();
  const gate = Promise.withResolvers();
  const turns = [];
  line.push('access', op => op.wait(gate.promise));
  line.push('dialog', () => turns.push('first dialog'));
  line.push('access', () => turns.push('access'));
  const done = line.push('dialog', () => turns.push('last dialog'));
  assert.deepEqual(turns, []);
  gate.resolve();
  await done;
  assert.deepEqual(turns, ['access', 'last dialog']);
});

test('a board dialog follows the new file before the old answer arrives, and Done keeps the displayed hash', async t => {
  const w = fixture();
  const b = board(t, w);
  b.arrive(1); await w.answer(0, 1);
  w.permissions(b.entry());
  assert.equal(b.entry().line.has('dialog'), true);
  b.arrive(2); await w.answer(2, 2);
  assert.equal(w.dialogs().length, 0);
  await w.answer(3, 2, [site(2)]);
  const [dialog] = w.dialogs();
  assert.equal(dialog.querySelector('h2').textContent, 'Revision 2 permissions');
  assert.match(dialog.querySelector('p').textContent, /from answer 3$/);
  const switches = dialog.querySelectorAll('[role="switch"]');
  assert.deepEqual(switches.map(node => [node.getAttribute('data-site'), node.getAttribute('aria-checked')]), [[site(2), 'true']]);
  b.arrive(3); await w.answer(4, 3);
  await w.answer(1, 1);
  assert.deepEqual(w.dialogs(), [dialog]);
  switches[0].click();
  dialog.querySelector('[data-action="widget-done"]').click(); await tick();
  assert.deepEqual(w.writes, [['PUT', '/api/v1/widgets/grants/' + part(2).hash, { network: [] }]]);
  assert.equal(w.calls.length, 5);
});

test('queued Permissions requests share one turn after the new version settles, including a refused dialog mint', async t => {
  const w = fixture();
  const open = Promise.withResolvers();
  const b = board(t, w, { detach: () => open.promise, close: () => true });
  b.arrive(1); await w.answer(0, 1);
  byAction(b.entry().node, 'detach').click(); await w.answer(1, 1);
  w.permissions(b.entry());
  w.permissions(b.entry());
  b.arrive(2);
  assert.equal(w.calls.length, 2);
  open.resolve({ existing: false }); await tick();
  await w.answer(2, 2, [site(2)]);
  assert.equal(w.dialogs().length, 0);
  assert.equal(b.entry().shown, part(2).assetId);
  assert.equal(w.calls[3].assetId, part(2).assetId);
  w.calls[3].reject(new Error('frame unavailable')); await tick();
  assert.equal(w.calls.length, 4);
  assert.equal(w.dialogs().length, 1);
  const [dialog] = w.dialogs();
  assert.match(dialog.querySelector('p').textContent, /from answer 2$/);
  assert.equal(dialog.querySelector('[role="switch"]').getAttribute('aria-checked'), 'true');
});

for (const change of ['redraw', 'dispose and reuse the key']) {
  test('an inline dialog revalidates its entry and file after ' + change, async t => {
    const w = fixture();
    w.Node.prototype.moveBefore = function (node) { this.append(node); };
    const entries = new Map();
    const host = { ...w.host, entries, chatId: 'chat', language: 'en' };
    const draw = n => w.document.body.append(inlineWidget(w.document, host, { id: 'message' }, part(n)));
    t.after(() => disposeWidgets([entries]));
    draw(1); await w.answer(0, 1);
    const entry = entries.get('message:clock');
    w.permissions(entry);
    assert.ok(entry.line.has('dialog'));
    if (change !== 'redraw') disposeWidgets([entries]);
    draw(2);
    await w.answer(1, 1);
    assert.equal(w.dialogs().length, 0);
    await w.answer(2, 2);
    if (change === 'redraw') {
      assert.equal(w.dialogs().length, 1);
      assert.equal(w.dialogs()[0].querySelector('h2').textContent, 'Revision 2 permissions');
      assert.equal(w.dialogs()[0].querySelector('[role="switch"]').getAttribute('data-site'), site(2));
    } else {
      assert.notEqual(entries.get('message:clock'), entry);
      assert.equal(w.dialogs().length, 0);
    }
    assert.equal(w.calls.length, 3);
  });
}

test('a dialog whose mint fails with no answer for the held file is asked again when the entry takes its next answer', async t => {
  const w = fixture();
  const b = board(t, w);
  b.arrive(1); await w.answer(0, 1);
  w.permissions(b.entry());
  b.arrive(2);
  w.calls[2].reject(new Error('frame unavailable')); await tick();
  w.calls[3].reject(new Error('dialog unavailable')); await tick();
  assert.equal(w.calls[3].assetId, part(2).assetId);
  assert.equal(w.dialogs().length, 0);
  b.arrive(3);
  await w.answer(4, 3); await tick();
  await w.answer(5, 3, [site(3)]);
  const [dialog] = w.dialogs();
  assert.equal(dialog.querySelector('h2').textContent, 'Revision 3 permissions');
  assert.match(dialog.querySelector('p').textContent, /from answer 5$/);
  assert.equal(w.calls.length, 6);
});

test('an inline dialog whose mint fails with no answer for the held file is asked again when the entry takes its next answer', async t => {
  const w = fixture();
  w.Node.prototype.moveBefore = function (node) { this.append(node); };
  const entries = new Map();
  const host = { ...w.host, entries, chatId: 'chat', language: 'en' };
  const draw = n => w.document.body.append(inlineWidget(w.document, host, { id: 'message' }, part(n)));
  t.after(() => disposeWidgets([entries]));
  draw(1); await w.answer(0, 1);
  w.permissions(entries.get('message:clock'));
  draw(2);
  await w.answer(1, 1);
  assert.equal(w.calls[2].assetId, part(2).assetId);
  w.calls[2].reject(new Error('dialog unavailable')); await tick();
  assert.equal(w.dialogs().length, 0);
  assert.equal(w.calls.length, 3);
  delete w.Node.prototype.moveBefore;
  draw(2);
  await w.answer(3, 2); await tick();
  await w.answer(4, 2, [site(2)]);
  const [dialog] = w.dialogs();
  assert.equal(w.dialogs().length, 1);
  assert.equal(dialog.querySelector('h2').textContent, 'Revision 2 permissions');
  assert.match(dialog.querySelector('p').textContent, /from answer 4$/);
  assert.equal(w.calls.length, 5);
  await tick();
  assert.equal(w.dialogs().length, 1);
});
