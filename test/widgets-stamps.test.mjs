import assert from 'node:assert/strict';
import test from 'node:test';
import { reconcileAccess } from '../gui/app/widget-access.mjs';
import { createWidgetLayer } from '../gui/app/widget-windows.mjs';
import { byAction, dom, tick } from './widgets-dom.mjs';

const asset = n => String(n).padStart(8, '0') + '-0000-4000-8000-000000000000.m1w';
const url = n => 'https://example.invalid/widget-frame/' + String(n).padStart(64, '0') + '/index.html';
const hash = 'a'.repeat(64);
const site = 'https://forecast.example';
const key = 'chat:clock';
const at = (file, grant, address) => ({ file, grant, address });

function fixture(t, { held = true, initialGrant = [] } = {}) {
  const { document, win, storage } = dom();
  const opens = [], reloads = [], notices = [];
  let nextMint, nextOpen, mints = 0, grant = initialGrant;
  const bridge = {
    detach(spec) {
      opens.push(spec);
      const gate = nextOpen;
      nextOpen = null;
      return gate?.promise ?? { ok: true };
    },
    reload(message) { reloads.push(message); return true; },
    close() { return true; },
    ...(held ? { held(message) { notices.push(message); } } : {}),
  };
  const layer = createWidgetLayer(document, {
    window: win, storage: () => storage, desktop: () => bridge, t: name => name, timeout: null,
    mint() {
      const answer = { url: url(++mints), package: true, hash, permissions: { network: [site] }, granted: grant ?? [], decided: grant !== null };
      const gate = nextMint;
      nextMint = null;
      return gate ? gate.promise.then(() => answer) : answer;
    },
  });
  document.body.append(layer.element);
  t.after(() => layer.dispose());
  return {
    opens, reloads, notices, layer,
    arrive(n, id = 'clock') { layer.arrive('chat', [{ id, assetId: asset(n), hash, widget: { detachable: true } }]); },
    detach(id = 'clock') { byAction(layer.entry('chat:' + id).node, 'detach').click(); },
    holdMint() { return nextMint = Promise.withResolvers(); },
    holdOpen() { return nextOpen = Promise.withResolvers(); },
    sync(network) {
      grant = network;
      return reconcileAccess(() => ({ grants: grant === null ? [] : [{ hash, network: grant }] }), [hash]);
    },
  };
}

for (const held of [true, false]) {
  test('exact detach, reload and version notices through a bridge ' + (held ? 'with' : 'without') + ' held', async t => {
    const f = fixture(t, { held });
    f.arrive(1); await tick(); f.detach(); await tick();
    const token = f.layer.entry(key).token;
    assert.match(token, /^[A-Za-z0-9_-]{8,64}$/);
    assert.deepEqual(f.opens, [{
      id: 'clock', chatId: 'chat', assetId: asset(1), label: 'clock', width: 420, height: 300, chrome: 'default', controls: [],
      barText: '', minimized: false, barWidth: 330, barHeight: 48, x: 1004, y: 16, size: { width: 420, height: 300 },
      permissions: true, frameUrl: url(2), look: { bg: '#191c19' }, language: 'en', token, ...(held ? { at: at(1, 0, 3) } : {}),
    }]);
    await f.sync([]); await tick();
    assert.deepEqual(f.reloads, []);
    await f.sync([site]); await tick();
    assert.deepEqual(f.reloads, [{ key, token, frameUrl: url(3), ...(held ? { at: at(1, 4, 5) } : {}) }]);
    await f.sync([site]); await tick();
    f.arrive(2);
    assert.deepEqual(f.notices, held ? [
      { key, token, assetId: asset(1), at: at(1, 4, 3) },
      { key, token, assetId: asset(2), at: at(6, 4, 5) },
    ] : []);
    await tick();
  });
}

test('detach keeps the mint send stamp when two file versions arrive before its answer', async t => {
  const f = fixture(t);
  f.arrive(1); await tick();
  const mint = f.holdMint();
  f.detach();
  f.arrive(2); f.arrive(1);
  mint.resolve(); await tick();
  assert.deepEqual(f.opens.map(spec => [spec.assetId, spec.frameUrl, spec.at]), [[asset(1), url(2), at(5, 0, 3)]]);
  assert.deepEqual(f.reloads, [{ key, token: f.opens[0].token, frameUrl: url(3), at: at(5, 0, 6) }]);
});

test('a held notice carries the accepted grant and the last address sent while the next mint is pending', async t => {
  const f = fixture(t);
  f.arrive(1); await tick(); f.detach(); await tick();
  const token = f.opens[0].token;
  const pending = f.holdMint();
  await f.sync([site]);
  f.arrive(2);
  assert.deepEqual(f.notices, [
    { key, token, assetId: asset(1), at: at(1, 4, 3) },
    { key, token, assetId: asset(2), at: at(6, 4, 3) },
  ]);
  await tick();
  pending.resolve(); await tick();
  assert.deepEqual(f.reloads, []);
  assert.equal(f.opens.length, 2);
  assert.equal(f.opens[1].at.grant, 4);
  assert.equal(f.opens[1].at.address, 7);
  assert.deepEqual(f.opens[0].at, at(1, 0, 3));
});

test('a missing grant that requires a remint also advances the grant stamp', async t => {
  const f = fixture(t, { initialGrant: [site] });
  f.arrive(1); await tick(); f.detach(); await tick();
  await f.sync(null); await tick();
  assert.deepEqual(f.reloads, [{ key, token: f.opens[0].token, frameUrl: url(3), at: at(1, 4, 5), dropBefore: 4 }]);
});

test('reopening a key continues its clock and late cleanup repeats the original closing stamps', async t => {
  const f = fixture(t);
  f.arrive(1); await tick();
  const opening = f.holdOpen();
  f.detach(); await tick();
  const oldToken = f.opens[0].token;
  f.layer.close(key);
  const closed = { key, token: oldToken, assetId: null, at: at(4, 0, 3) };
  assert.deepEqual(f.notices, [closed]);
  f.arrive(2); await tick();
  const reopening = f.holdOpen();
  f.detach(); await tick();
  assert.deepEqual(f.opens[1].at, at(5, 0, 7));
  opening.resolve({ ok: true }); await tick();
  assert.deepEqual(f.notices, [closed, closed]);
  reopening.resolve({ ok: true }); await tick();
  f.arrive(1, 'timer'); await tick(); f.detach('timer'); await tick();
  assert.deepEqual(f.opens[2].at, at(1, 0, 3));
  f.arrive(3);
  assert.deepEqual(f.notices.at(-1), { key, token: f.opens[1].token, assetId: asset(3), at: at(8, 0, 7) });
  await tick();
});
