import assert from 'node:assert/strict';
import test from 'node:test';
import { onAccessChange, onUnknownPackage, reconcileAccess } from '../gui/app/widget-access.mjs';

const hash = 'a'.repeat(64);
const other = 'b'.repeat(64);
const grants = [{ hash, network: [] }, { hash: other, network: ['https://example.org'] }];

test('listeners added during a GET first hear the next read', async t => {
  const pending = Promise.withResolvers();
  const early = t.mock.fn();
  t.after(onAccessChange(hash, early));
  const first = reconcileAccess(() => pending.promise);
  const listener = t.mock.fn();
  const mark = t.mock.fn(() => 7);
  t.after(onAccessChange(hash, listener, mark));
  t.after(onAccessChange(other, listener, mark));
  t.after(onUnknownPackage(listener, mark));
  pending.resolve({ grants });
  await first;
  assert.equal(early.mock.callCount(), 1);
  assert.equal(mark.mock.callCount(), 0);
  assert.equal(listener.mock.callCount(), 0);
  await reconcileAccess(() => ({ grants }));
  assert.equal(mark.mock.callCount(), 3);
  assert.equal(listener.mock.callCount(), 3);
});

test('each GET returns the mark taken for that listener when the GET was sent', async t => {
  const pending = Promise.withResolvers();
  const events = [];
  let applied = 0;
  t.after(onAccessChange(hash, (change, mark) => events.push([change, mark]), () => {
    events.push('mark');
    return applied;
  }));
  const unrelated = t.mock.fn();
  t.after(onAccessChange(other, () => {}, unrelated));
  const request = (method, path) => {
    events.push([method, path]);
    return pending.promise;
  };
  const first = reconcileAccess(request, [hash]);
  const queued = reconcileAccess(request, [hash]);
  applied++;
  pending.resolve({ grants });
  await Promise.all([first, queued]);
  const get = ['GET', '/widgets/grants'];
  const change = { hash, network: [], decided: true };
  assert.deepEqual(events, ['mark', get, [change, 0], 'mark', get, [change, 1]]);
  assert.equal(unrelated.mock.callCount(), 0);
});

test('no GET is sent when nobody is concerned', async t => {
  const request = t.mock.fn(() => ({ grants }));
  await reconcileAccess(request);
  const stop = onAccessChange(other, () => {});
  t.after(stop);
  await reconcileAccess(request, [hash]);
  assert.equal(request.mock.callCount(), 0);
});

test('an unknown package receives the whole list and its mark on targeted and full reads', async t => {
  const listener = t.mock.fn();
  let applied = 4;
  t.after(onUnknownPackage(listener, () => applied));
  const request = t.mock.fn(() => ({ data: { grants } }));
  await reconcileAccess(request, [other]);
  applied++;
  await reconcileAccess(request);
  assert.equal(request.mock.callCount(), 2);
  assert.deepEqual(listener.mock.calls.map(call => call.arguments), [[grants, 4], [grants, 5]]);
});

test('unsubscribing before the answer suppresses delivery even if the same callback subscribes again', async t => {
  const listener = t.mock.fn();
  const stop = onAccessChange(hash, listener);
  const stopUnknown = onUnknownPackage(listener, () => 2);
  const pending = Promise.withResolvers();
  const first = reconcileAccess(() => pending.promise, [hash]);
  stop();
  stopUnknown();
  t.after(onAccessChange(hash, listener));
  t.after(onUnknownPackage(listener, () => 3));
  pending.resolve({ grants });
  await first;
  assert.equal(listener.mock.callCount(), 0);
});
