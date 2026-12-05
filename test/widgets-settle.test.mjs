import assert from 'node:assert/strict';
import test from 'node:test';
import { reconcileAccess } from '../gui/app/widget-access.mjs';
import { createWidgetLayer } from '../gui/app/widget-windows.mjs';
import { byAction, dom, tick } from './widgets-dom.mjs';

const site = 'https://clock.example';
const part = n => ({
  id: 'clock', hash: String(n).padStart(64, '0'), widget: { detachable: true },
  assetId: String(n).padStart(8, '0') + '-0000-4000-8000-000000000000.m1w',
});

function fixture(t) {
  const { document, win } = dom();
  const grants = new Map();
  const mints = [];
  const gates = new Map();
  let displayed;
  function answer(kind, result) {
    const gate = gates.get(kind);
    gates.delete(kind);
    return gate ? gate.promise.then(() => result) : result;
  }
  const bridge = {
    detach(spec) { displayed = spec.frameUrl; return answer('open', { existing: false }); },
    reload({ frameUrl }) { displayed = frameUrl; return answer('reload', true); },
    close() { displayed = null; return true; },
  };
  const layer = createWidgetLayer(document, {
    window: win, t: key => key, desktop: () => bridge,
    mint(_api, _chat, assetId) {
      const hash = part(Number(assetId.slice(0, 8))).hash;
      const result = {
        url: 'https://example.invalid/widget-frame/' + (mints.length + 1), package: true, hash,
        permissions: { network: [site] }, decided: grants.has(hash), granted: [...(grants.get(hash) ?? [])],
      };
      mints.push({ assetId, result });
      return answer('mint', result);
    },
  });
  const entry = () => layer.entry('chat:clock');
  t.after(() => layer.dispose());
  return {
    layer, mints, entry, arrive: n => layer.arrive('chat', [part(n)]),
    detach: () => byAction(entry().node, 'detach').click(),
    ready: () => win.emit(entry().iframe.contentWindow, { onem1nd: 1, type: 'ready' }),
    store: (n, sites) => grants.set(part(n).hash, sites),
    read: () => reconcileAccess(() => ({ grants: Array.from(grants, ([hash, network]) => ({ hash, network })) })),
    hold(kind) {
      const gate = Promise.withResolvers();
      gates.set(kind, gate);
      return gate;
    },
    checkDesktop(n, sites) {
      const latest = mints.at(-1);
      assert.equal(entry().detached, true);
      assert.equal(entry().shown, part(n).assetId);
      assert.equal(entry().assetId, part(n).assetId);
      assert.equal(latest.assetId, part(n).assetId);
      assert.equal(displayed, latest.result.url);
      assert.deepEqual(latest.result.granted, sites);
      assert.deepEqual(entry().minted, sites);
      assert.deepEqual(entry().access.granted, sites);
      assert.equal(entry().access.hash, part(n).hash);
      assert.equal(entry().access.decided, grants.has(part(n).hash));
      assert.equal(entry().owed, null);
    },
  };
}

test('a return finishes the interrupted access refresh before another read', async t => {
  const w = fixture(t);
  w.arrive(1); await tick();
  w.detach(); await tick();
  w.store(1, [site]);
  const oldAccess = w.hold('mint');
  await w.read();
  const other = w.hold('mint');
  w.arrive(2);
  w.arrive(1);
  await tick();
  w.checkDesktop(1, [site]);
  oldAccess.resolve(); other.resolve(); await tick();
  w.layer.restore(); await tick();
  assert.deepEqual(w.mints.map(m => m.assetId), [1, 1, 1, 2, 1].map(n => part(n).assetId));
  w.checkDesktop(1, [site]);
});

test('a detach answer for a returned file predates the refusal stored while away', async t => {
  const w = fixture(t);
  w.arrive(1); await tick();
  const opening = w.hold('open');
  w.detach(); await tick();
  w.arrive(2);
  w.store(1, []);
  w.arrive(1);
  opening.resolve(); await tick();
  assert.equal(w.mints.length, 3);
  w.checkDesktop(1, []);
});

test('a refused detach leaves the returned board frame and strip on the new decision', async t => {
  const w = fixture(t);
  w.arrive(1); await tick();
  const opening = w.hold('open');
  w.detach(); await tick();
  w.arrive(2);
  w.store(1, []);
  w.arrive(1);
  opening.reject(new Error('window unavailable')); await tick();
  w.ready();
  const entry = w.entry();
  assert.equal(entry.detached, false);
  assert.equal(entry.node.getAttribute('data-widget-asset'), part(1).assetId);
  assert.equal(entry.iframe.getAttribute('src'), w.mints.at(-1).result.url);
  assert.equal(entry.node.querySelector('[data-widget-access]').getAttribute('data-widget-access'), 'refused');
  assert.equal(w.mints.length, 3);
});

test('a restore ahead of the return mints once for the held file', async t => {
  const w = fixture(t);
  w.arrive(1); await tick();
  w.detach(); await tick();
  w.store(1, [site]);
  const reloading = w.hold('reload');
  await w.read(); await tick();
  w.arrive(2);
  w.layer.restore();
  w.store(1, []);
  w.arrive(1);
  const refreshing = w.hold('mint');
  reloading.resolve(); await tick();
  assert.ok(w.entry().line.has('restore'));
  assert.ok(w.entry().line.has('version'));
  refreshing.resolve(); await tick();
  assert.equal(w.mints.length, 4);
  w.checkDesktop(1, []);
});

test('a queued version keeps the owed read until its mint starts', async t => {
  const w = fixture(t);
  const initial = w.hold('mint');
  w.arrive(1);
  initial.reject(new Error('address unavailable')); await tick();
  w.store(1, []);
  await w.read();
  const owed = w.entry().owed;
  assert.ok(owed);
  const opening = w.hold('open');
  w.detach(); await tick();
  w.arrive(2);
  assert.equal(w.entry().owed, owed);
  const replacement = w.hold('mint');
  opening.resolve(); await tick();
  assert.equal(w.mints.at(-1).assetId, part(2).assetId);
  assert.equal(w.entry().owed, null);
  replacement.resolve(); await tick();
  w.checkDesktop(2, []);
});

test('an unchanged grant read leaves a failed board frame alone', async t => {
  const w = fixture(t);
  w.arrive(1); await tick();
  w.entry().iframe.fire('error');
  await w.read(); await tick();
  assert.equal(w.entry().state, 'failed');
  assert.equal(w.entry().iframe, null);
  assert.equal(w.mints.length, 1);
});
