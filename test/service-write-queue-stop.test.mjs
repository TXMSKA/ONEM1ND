import assert from 'node:assert/strict';
import { mkdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { until as untilWithin, wait, world } from './history-fixture.mjs';
import { callOffWait, endWrite, writerWaits } from '../engine/service/write-queue.mjs';

// G2 (QA2-B F2, F4), board 4-03h: Stop calls a wait off, and a wait called off is never released after. The service is the real one on a
// throwaway tree, the agent program is the fixture adapter, and Git is a fake that says it is there in a folder that is no repository (no copy
// can be made, nothing is installed, nothing is started).
const until = (read, what, options = {}) => untilWithin(read, what, { timeout: 120000, ...options });
const strong = { client: 'codex', model: 'strong', effort: 'high', mode: null };
const HAS_GIT = { run: async (file, args) => (file === 'git' && args[0] === '--version' ? { code: 0, stdout: 'git version 2.55.0.windows.3\n', stderr: '' } : { code: null, stdout: '', stderr: '', missing: true }) };
const live = items => items.filter(session => session.state !== 'stopped');

async function folderWorld(t) {
  const w = await world(t, { autoStart: true, extra: { gitSetup: HAS_GIT } });
  const folder = path.join(await realpath(w.fixture.root), 'plants');
  await mkdir(folder, { recursive: true });
  const units = {};
  for (const name of ['builder', 'designer']) {
    await w.unit(name);
    await w.chooseRunsIn(`root:${name}`, strong);
    const current = (await w.get(`/units/root:${name}`)).json.data;
    await w.data('PATCH', `/units/root:${name}/folders`, { folders: [folder], machine: w.machine, expectedRevision: current.revision });
    units[name] = await w.directChat(`root:${name}`);
  }
  return { w, units };
}
const liveOf = async (w, name) => (await w.get(`/units/root:${name}`)).json.data.live;
const deliveryOf = async (w, chatId, id) => (await w.data('GET', `/chats/${chatId}/messages`)).items.find(item => item.id === id).delivery.state;

// A paired phone's credential, as devices.mjs issues it: the person stops an agent from the phone as from the desktop (Executor, G2 follow-up).
const phoneOf = w => ({ as: w.core.credentials.issue({ audience: 'phone', unitId: 'root:master' }).token });

for (const from of ['desktop', 'phone']) test(`4-03h, ${from}: Stop on the open session of an agent that waits ends the session and calls the wait off; it does not start when the folder frees`, async t => {
  const { w, units } = await folderWorld(t);
  const as = from === 'phone' ? phoneOf(w) : {};
  await w.say(units.builder.id, 'Add the watering list.');
  await until(async () => live(await w.sessions('root:builder'))[0], 'the builder session');
  await w.settled();
  await w.turn('root:builder', w.captured[0]);
  await w.say(units.designer.id, 'First request.');
  const designerSession = await until(async () => live(await w.sessions('root:designer'))[0], 'the designer session');
  await w.settled();
  await w.turn('root:designer', w.captured[1]);
  await w.setActivity('root:builder', 'busy');
  const held = await w.say(units.designer.id, 'Second request.');
  const waiting = await until(async () => { const now = await liveOf(w, 'designer'); return now.kind === 'waiting-on' ? now : null; }, 'the designer to wait', { timeout: 20000 });
  assert.equal(waiting.why, 'session_open');
  const before = w.captured.length;
  assert.equal((await w.send('POST', `/sessions/${designerSession.id}/stop`, { confirmed: true }, as)).status, 202);
  await until(async () => (await liveOf(w, 'designer')).kind !== 'waiting-on' || null, 'the wait to be called off', { timeout: 20000 });
  // The folder frees: nothing starts, the message stays stored, and Stop waiting finds nothing to let go on.
  await w.turn('root:builder', w.captured[0]);
  await wait(2000);
  assert.equal(w.captured.length, before, 'the designer was not started again');
  assert.deepEqual(live(await w.sessions('root:designer')), []);
  assert.equal(await deliveryOf(w, units.designer.id, held.id), 'stored');
  assert.equal((await w.data('POST', '/units/root:designer/stop-waiting', {})).stopped, 0);
});

test('4-03h, phone: with no open session the phone\'s Stop calls the wait off; "Stop waiting" and the other queue actions stay the desktop\'s', async t => {
  const { w, units } = await folderWorld(t);
  const as = phoneOf(w);
  await w.say(units.builder.id, 'Add the watering list.');
  await until(async () => live(await w.sessions('root:builder'))[0], 'the builder session');
  await w.settled();
  await w.setActivity('root:builder', 'busy');
  const held = await w.say(units.designer.id, 'Change the header colour.');
  await until(async () => (await liveOf(w, 'designer')).kind === 'waiting-on' || null, 'the designer to wait');
  // Every other desktop-only rule stays: letting the message go on, the copies and Git are refused to the phone.
  assert.equal((await w.send('POST', '/units/root:designer/stop-waiting', {}, as)).status, 403);
  assert.equal((await w.send('GET', '/work-copies?unitId=root%3Adesigner', undefined, { ...as, key: false })).status, 403);
  assert.equal((await w.send('GET', '/git', undefined, { ...as, key: false })).status, 403);
  assert.equal((await liveOf(w, 'designer')).kind, 'waiting-on', 'the refused calls changed nothing');
  const called = await w.send('POST', '/units/root:designer/call-off-waiting', {}, as);
  assert.equal(called.status, 200);
  assert.equal(called.json.data.calledOff, 1);
  assert.notEqual((await liveOf(w, 'designer')).kind, 'waiting-on');
  await w.turn('root:builder', w.captured[0]);
  await wait(1500);
  assert.equal(w.captured.length, 1, 'the designer was not started');
  assert.deepEqual(live(await w.sessions('root:designer')), []);
  assert.equal(await deliveryOf(w, units.designer.id, held.id), 'stored');
});

test('a wait called off while the end of the writer\'s turn decides is not released: the held message has one owner', async t => {
  const { w, units } = await folderWorld(t);
  await w.say(units.builder.id, 'Add the watering list.');
  await until(async () => live(await w.sessions('root:builder'))[0], 'the builder session');
  await w.settled();
  await w.setActivity('root:builder', 'busy');
  const held = await w.say(units.designer.id, 'Change the header colour.');
  await until(async () => (await liveOf(w, 'designer')).kind === 'waiting-on' || null, 'the designer to wait');
  const context = { store: w.fixture.store, paths: w.fixture.paths, now: () => w.fixture.clock.now };
  assert.ok(writerWaits(context).has('root:designer'), 'the queue of the running service is reached');
  // The release holds the wait and awaits its look at the folder; Stop comes in that gap.
  const release = endWrite(context, 'root:builder');
  const calledOff = await callOffWait(context, 'root:designer');
  const released = await release;
  assert.deepEqual(calledOff, [held.id]);
  assert.deepEqual(released, [], 'the release does not hand over what was called off');
  assert.equal(writerWaits(context).has('root:designer'), false);
});
