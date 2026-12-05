import assert from 'node:assert/strict';
import test from 'node:test';
import { dom, tick } from './widgets-dom.mjs';
import { createWidgetLayer, STORAGE_KEY } from '../gui/app/widget-windows.mjs';
import { createWidgetPage } from '../gui/app/widget-window.mjs';
import { inlineWidget, disposeWidget } from '../gui/app/widgets.mjs';
import { reconcileAccess } from '../gui/app/widget-access.mjs';
import { text } from '../gui/app/i18n.mjs';

const hash = 'e'.repeat(64);
const site = 'https://forecast.example';
const key = 'chat:clock';
const asset = n => String(n).padStart(8, '0') + '-0000-4000-8000-000000000000.m1w';
const part = n => ({ id: 'clock', assetId: asset(n), label: 'Clock', hash, widget: { display: 'floating', detachable: true } });
const minted = (n, granted = [], decided = false) => ({
  url: 'https://example.invalid/widget-frame/' + String(n).padStart(64, '0') + '/index.html',
  package: true, hash, permissions: { network: [site], networkReason: 'To read the forecast.' }, granted, decided,
});
const settle = async () => { for (let i = 0; i < 6; i++) await tick(); };
const sync = network => reconcileAccess(async () => ({ grants: network === null ? [] : [{ hash, network }] }), [hash]);

function floating(t, mint, bridge) {
  const { document, win, storage } = dom();
  const layer = createWidgetLayer(document, { window: win, storage: () => storage, desktop: () => bridge, mint, t: k => text('en', k) });
  document.body.append(layer.element);
  t.after(() => layer.dispose());
  const entry = () => layer.entry(key);
  return { layer, entry, storage, document, arrive: n => layer.arrive('chat', [part(n)]),
    detach: () => entry().node.querySelector('[data-widget-action="detach"]').click(),
    ready: () => win.emit(entry().iframe.contentWindow, { onem1nd: 1, type: 'ready' }) };
}

test('a second detach after two failed closes must actually deliver the current version', async t => {
  let native = null;
  const w = floating(t, async (_a, _c, id) => minted(id === asset(1) ? 1 : 2), {
    async close() { throw Error('close unavailable'); },
    async detach(spec) {
      if (native) return { ok: true, existing: true };
      native = spec;
      return { ok: true, existing: false };
    },
  });
  w.arrive(1); await settle(); w.ready(); w.detach(); await settle();
  w.arrive(2); await settle(); w.ready();
  assert.equal(w.entry().detached, false);
  assert.equal(native.assetId, asset(1));
  w.detach(); await settle();
  assert.ok(!w.entry().detached || native.assetId === asset(2), 'app hides version 2 while the desktop still shows version 1');
});

test('existing:true during replacement returns the current widget to the layer', async t => {
  let opens = 0, closes = 0;
  const w = floating(t, async (_a, _c, id) => minted(id === asset(1) ? 1 : 2), {
    async close() { closes++; return true; },
    async detach() { opens++; return { ok: true, existing: opens > 1 }; },
  });
  w.arrive(1); await settle(); w.ready(); w.detach(); await settle();
  w.arrive(2); await settle();
  assert.deepEqual([opens, closes, w.entry().detached, !!w.entry().iframe], [2, 2, false, true]);
});

test('a failed first detach keeps the layer grant tied to its mounted frame', async t => {
  let calls = 0;
  const w = floating(t, async () => ++calls === 1 ? minted(1) : minted(calls, [site], true), {
    async detach() { throw Error('window unavailable'); },
  });
  w.arrive(1); await settle(); w.ready();
  const original = w.entry().iframe;
  w.detach(); await settle();
  await sync([site]); await settle();
  assert.equal(w.entry().detached, false);
  assert.ok(calls >= 3 && w.entry().iframe !== original, 'reconciliation leaves the original frame on its old grant');
});

test('a refusal during startup restore is visible after the saved window learns its hash', async t => {
  const pending = Promise.withResolvers();
  const w = floating(t, () => pending.promise, null);
  w.storage.setItem(STORAGE_KEY, JSON.stringify({ v: 1, items: [{ ...part(1), hash: undefined, chatId: 'chat', x: 0, y: 0 }] }));
  w.layer.restore();
  assert.ok(w.entry());
  await sync([]);
  pending.resolve(minted(1)); await settle(); w.ready();
  assert.equal(w.entry().state, 'ready');
  assert.ok(w.document.querySelector('[data-action="widget-change"]') || w.document.querySelector('[data-action="widget-allow"]'));
  assert.ok(w.document.querySelector('[data-action="widget-change"]'), 'restored window shows the old question');
});

function inline(t, mint) {
  const { document, win } = dom();
  const entries = new Map();
  const host = { entries, window: win, chatId: 'chat', language: 'en', pass: 1, mint, t: k => text('en', k) };
  const node = inlineWidget(document, host, { id: 'msg' }, part(1));
  document.body.append(node);
  const entry = () => entries.get('msg:clock');
  t.after(() => disposeWidget(entry()));
  return { document, entry, ready: () => win.emit(entry().iframe.contentWindow, { onem1nd: 1, type: 'ready' }) };
}

for (const view of ['floating', 'inline']) {
  test(view + ' keeps the newer refusal during a subsequent remint', async t => {
    let calls = 0;
    const pending = Promise.withResolvers();
    const mint = async () => ++calls === 1 ? minted(1, [site], true) : pending.promise;
    const w = view === 'floating' ? floating(t, mint, null) : inline(t, mint);
    w.arrive?.(1); await settle(); w.ready();
    await sync(null); await settle();
    assert.equal(calls, 2);
    await sync([]);
    assert.equal(w.entry().access.decided, true);
    pending.resolve(minted(2)); await settle(); w.ready();
    assert.equal(w.entry().state, 'ready');
    assert.ok(w.document.querySelector('[data-action="widget-change"]') || w.document.querySelector('[data-action="widget-allow"]'));
    assert.ok(w.document.querySelector('[data-action="widget-change"]'), 'refusal was replaced by the old undecided answer');
  });
}

test('inline applies a refusal heard during its first mint', async t => {
  const pending = Promise.withResolvers();
  const w = inline(t, () => pending.promise);
  await sync([]);
  pending.resolve(minted(1)); await settle(); w.ready();
  assert.ok(w.document.querySelector('[data-action="widget-change"]'));
});

test('Escape on the focused native host container also minimizes an own-design widget', async t => {
  const { document, win } = dom();
  const root = document.createElement('div');
  document.body.append(root); document.ids.set('widget-root', root);
  const page = createWidgetPage(document, { spec: async () => ({ ...part(1), chatId: 'chat', chrome: 'own', width: 420, height: 300, frameUrl: minted(1).url }),
    resize() {}, hit() {}, minimize() {} });
  t.after(() => page.dispose());
  const { entry, node } = await page.start();
  win.emit(entry.iframe.contentWindow, { onem1nd: 1, type: 'ready' });
  node.focus(); node.fire('keydown', { key: 'Escape' });
  assert.equal(entry.minimized, true, 'focused own-design host stayed expanded');
});

test('the first detach completes, each desktop open uses the current file, and the newest version keeps its address and access', async t => {
  let calls = 0, native = null;
  const held = [];
  const opens = [];
  const w = floating(t, async (_api, _chat, id) => {
    const version = Number(id.slice(0, 8));
    const answer = minted(version, version === 4 ? [site] : [], version === 4);
    if (++calls % 2) return answer;
    const pending = Promise.withResolvers();
    held.push(() => pending.resolve(answer));
    return pending.promise;
  }, {
    async detach(spec) {
      opens.push([spec.assetId, w.entry().assetId]);
      native = spec;
      return { ok: true, existing: false };
    },
    async close() { native = null; return true; },
  });
  w.arrive(1); await settle(); w.ready(); w.detach(); await settle();
  for (let n = 2; n <= 4; n++) {
    w.arrive(n); await settle();
    held.shift()?.(); await settle();
    if (n === 2) assert.deepEqual([w.entry().detached, native?.assetId], [true, asset(2)]);
  }
  for (const [opened, current] of opens) assert.equal(opened, current);
  assert.deepEqual([w.entry().detached, w.entry().assetId, native?.assetId, native?.frameUrl], [true, asset(4), asset(4), minted(4).url]);
  assert.deepEqual([w.entry().access.decided, w.entry().minted], [true, [site]]);
});

test('one transient close failure restores the app and the second close removes the old native window', async t => {
  let native = null, closes = 0;
  const w = floating(t, async (_a, _c, id) => minted(id === asset(1) ? 1 : 2), {
    async detach(spec) { native = spec; return { ok: true, existing: false }; },
    async close() { if (++closes === 1) throw Error('busy'); native = null; return true; },
  });
  w.arrive(1); await settle(); w.ready(); w.detach(); await settle();
  w.arrive(2); await settle(); w.ready();
  assert.deepEqual([closes, native, w.entry().detached, w.entry().assetId], [2, null, false, asset(2)]);
});

test('a site added while the native bridge opens the first window reloads that same version', async t => {
  const opening = Promise.withResolvers();
  let sites = [], opens = 0, reloads = 0, mints = 0;
  const w = floating(t, async () => minted(++mints, [...sites], true), {
    async detach() { opens++; await opening.promise; return { ok: true, existing: false }; },
    async reload() { reloads++; return true; },
  });
  w.arrive(1); await settle(); w.ready(); w.detach(); await settle();
  assert.equal(opens, 1);
  sites = [site]; await sync(sites); await settle();
  opening.resolve(); await settle();
  assert.deepEqual([w.entry().detached, w.entry().minted, opens, reloads], [true, [site], 1, 1]);
});

test('three file changes during successive detach mints leave version 4 ready in the app', async t => {
  const pending = [];
  let moving = false, opens = 0, native = null;
  const w = floating(t, (_api, _chat, id) => {
    const version = Number(id.slice(0, 8));
    if (!moving || version === 4) return minted(version);
    const gate = Promise.withResolvers();
    pending.push({ id, release: () => gate.resolve(minted(version)) });
    return gate.promise;
  }, {
    async detach(spec) { opens++; native = spec; return { ok: true, existing: false }; },
    async close() { native = null; return true; },
  });

  w.arrive(1); await settle(); w.ready();
  moving = true;
  w.detach();
  for (let version = 1; version <= 3; version++) {
    await settle();
    assert.deepEqual(pending.map(request => request.id), [asset(version)]);
    w.arrive(version + 1);
    pending.shift().release();
  }
  await settle();
  assert.equal(opens, 0);
  assert.equal(native, null);
  assert.deepEqual(w.layer.windows().map(entry => entry.assetId), [asset(4)]);
  assert.equal(w.entry().iframe.getAttribute('src'), minted(4).url);
  w.ready();
  assert.equal(w.entry().state, 'ready');
});
