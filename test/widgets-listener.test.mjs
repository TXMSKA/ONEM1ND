import assert from 'node:assert/strict';
import test from 'node:test';
import { reconcileAccess } from '../gui/app/widget-access.mjs';
import { createWidgetLayer } from '../gui/app/widget-windows.mjs';
import { dom, tick } from './widgets-dom.mjs';

const first = 'a'.repeat(64);
const second = 'b'.repeat(64);
const key = 'chat:clock';
const sites = ['https://clock.example'];

function fixture(t) {
  const { document, win } = dom();
  const mints = [];
  const layer = createWidgetLayer(document, {
    window: win, t: name => name,
    mint() {
      const pending = Promise.withResolvers();
      mints.push(pending);
      return pending.promise;
    },
  });
  t.after(() => layer.dispose());
  const part = (n, hash) => ({
    id: 'clock', hash, assetId: String(n).padStart(8, '0') + '-0000-4000-8000-000000000000.m1w',
  });
  return {
    layer, mints,
    arrive: (n, hash) => layer.arrive('chat', [part(n, hash)]),
    know: (n, hash) => layer.know('chat', [part(n, hash)]),
    async resolveMint(index, hash) {
      mints[index].resolve({
        url: 'https://example.invalid/widget-frame/' + index, package: true,
        hash, decided: false, granted: [], permissions: { network: sites },
      });
      await tick();
    },
    strip() {
      const entry = layer.entry(key);
      win.emit(entry.iframe.contentWindow, { onem1nd: 1, type: 'ready' });
      return entry.node.querySelector('[data-widget-access]').getAttribute('data-widget-access');
    },
  };
}

function pendingRead(t, target) {
  const pending = Promise.withResolvers();
  const request = t.mock.fn(() => pending.promise);
  const done = reconcileAccess(request, [target]);
  t.after(async () => {
    pending.resolve({ grants: [] });
    await done;
  });
  assert.equal(request.mock.callCount(), 1);
  return async grants => {
    pending.resolve({ grants });
    await done;
    await tick();
    assert.equal(request.mock.callCount(), 1);
  };
}

test('a read sent for the previous file uses the record for the file the entry now holds', async t => {
  const w = fixture(t);
  w.arrive(1, first);
  await w.resolveMint(0, first);
  const answer = pendingRead(t, first);
  w.arrive(2, second);
  await w.resolveMint(1, second);
  await answer([{ hash: first, network: sites }, { hash: second, network: [] }]);
  assert.equal(w.strip(), 'refused');
  assert.equal(w.mints.length, 2);
});

test('an overtaking hashless mint keeps the original read and resolves it for its own file', async t => {
  const w = fixture(t);
  w.arrive(1);
  const answer = pendingRead(t, first);
  w.arrive(2);
  await tick();
  await answer([{ hash: second, network: [] }]);
  await w.resolveMint(1, second);
  await w.resolveMint(0, first);
  assert.equal(w.strip(), 'refused');
  assert.equal(w.mints.length, 2);
});

test('an idle hashless entry skips the pending answer and causes no GET', async t => {
  const w = fixture(t);
  w.arrive(1);
  const answer = pendingRead(t, first);
  await w.resolveMint(0);
  await answer([{ hash: first, network: [] }]);
  const idle = t.mock.fn(() => ({ grants: [] }));
  await reconcileAccess(idle);
  await reconcileAccess(idle, [first]);
  assert.equal(idle.mock.callCount(), 0);
  w.know(1, first);
  assert.equal(w.strip(), 'ask');
});

test('history turns the same entry back on after a failed mint while its GET is pending', async t => {
  const w = fixture(t);
  w.arrive(1);
  const entry = w.layer.entry(key);
  const answer = pendingRead(t, first);
  w.mints[0].reject(new Error('no address'));
  await tick();
  w.know(1, first);
  await answer([{ hash: first, network: [] }]);
  assert.equal(entry.owed.mark, 0);
  assert.deepEqual(entry.owed.answer, [{ hash: first, network: [] }]);
});

test('a successor under the same key and hash does not inherit a pending read', async t => {
  const w = fixture(t);
  w.arrive(1, first);
  const answer = pendingRead(t, first);
  w.layer.close(key);
  w.arrive(1, first);
  await w.resolveMint(1, first);
  await answer([{ hash: first, network: [] }]);
  await w.resolveMint(0, first);
  assert.equal(w.strip(), 'ask');
});
