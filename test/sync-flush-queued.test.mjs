import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composeCore } from '../engine/service/service.mjs';
import { openLedger } from '../engine/sync/limits.mjs';
import { openOrigin, publishPack, readHead, readOriginPack } from '../engine/sync/origin.mjs';
import { decodePack } from '../engine/sync/pack.mjs';
import { listStaged, openSync, stageTransaction } from '../engine/sync/store.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

// F3b: a caller's flush means "everything staged before this call is published". A flush asked while another one runs, after that
// one took its changes, waits for it and then runs one more.
const { createPulse } = await import(process.env.F3B_PULSE ?? '../engine/sync/pulse.mjs');

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

async function stageNote(sync, name) {
  return stageTransaction(sync, [{ target: { kind: 'mind', path: `user/${name}` }, bytes: Buffer.from(name) }]);
}

async function packIds(origin, machine) {
  const head = await readHead(origin, machine);
  const packs = [];
  for (const entry of head?.packs ?? []) {
    packs.push(decodePack(await readOriginPack(origin, machine, entry.sequence), { keyProvider: origin.keyProvider }).changes.map((change) => change.id));
  }
  return packs;
}

test('F3b: a flush asked while another runs publishes the change queued after that one took its changes', async (t) => {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  fixture.paths.origin = path.join(fixture.root, 'origin');
  await mkdir(fixture.paths.origin, { recursive: true });
  const now = () => fixture.clock.now;
  const sync = openSync({ store: fixture.store, paths: fixture.paths, now });
  const origin = openOrigin({ store: fixture.store, paths: fixture.paths, now, machine: fixture.machine });
  const ledger = openLedger({ store: fixture.store, paths: fixture.paths, now, machine: fixture.machine });
  // No timer ever fires here: only the flushes the test asks for publish.
  const pulse = createPulse({ sync, origin, ledger, now, setTimeout: () => 0, clearTimeout: () => {} });
  let packs = 0;
  let late = null;
  let asked = null;
  origin.publishPack = async (bytes) => {
    packs += 1;
    if (!asked) {
      // The first flush has taken its changes and is publishing them: a change is staged now, and a caller asks for a flush.
      late = (await stageNote(sync, 'late.txt'))[0].id;
      await pulse.changed([late]);
      asked = pulse.flush();
    }
    return publishPack(origin, bytes);
  };
  const early = (await stageNote(sync, 'early.txt'))[0].id;
  await pulse.changed([early]);
  const first = await pulse.flush();
  assert.deepEqual(first.ids, [early]);
  const second = await asked;
  assert.equal(second.published, true);
  assert.deepEqual(second.ids, [late], 'the flush asked during the first one published the change queued after it');
  assert.equal(packs, 2);
  assert.deepEqual(await packIds(origin, fixture.machine), [[early], [late]]);
  assert.deepEqual(await listStaged(sync), []);
  // A flush asked before the running one took its changes still shares it: nothing is queued after the batch.
  const again = (await stageNote(sync, 'again.txt'))[0].id;
  await pulse.changed([again]);
  const one = pulse.flush();
  assert.equal(pulse.flush(), one);
  assert.deepEqual((await one).ids, [again]);
});

test('F3b: leave publishes a change staged while a flush was running before it leaves the network', async (t) => {
  const fixture = await makeCoreFixture({ machine: 'LEAVE' });
  const core = await composeCore({ store: fixture.store, paths: fixture.paths, projects: [], interfaces: () => [] });
  t.after(async () => { await core.http.close(); await dispose(fixture); });
  const { runtime } = core;
  let left = null;
  runtime.relan = {
    status: () => ({}),
    async close() {},
    async leave() {
      left = { staged: (await listStaged(runtime.sync)).map((change) => change.id), packs: await packIds(runtime.origin, fixture.machine) };
      return { left: true };
    },
  };
  const leaveAsked = deferred();
  const flush = runtime.pulse.flush;
  let late = null;
  let leaving = null;
  const token = core.credentials.issue({ audience: 'desktop' }).token;
  runtime.origin.publishPack = async (bytes) => {
    if (!leaving) {
      late = (await stageNote(runtime.sync, 'before-leave.txt'))[0].id;
      await runtime.pulse.changed([late]);
      // The leave handler's flush is seen as it is asked, so the running flush stays open until then.
      runtime.pulse.flush = (...args) => { leaveAsked.resolve(); return flush(...args); };
      leaving = fetch(`http://127.0.0.1:${core.http.port}/api/v1/relan`, { method: 'POST', body: JSON.stringify({ action: 'leave' }),
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', origin: `http://127.0.0.1:${core.http.port}`, 'idempotency-key': randomUUID() } });
      await leaveAsked.promise;
    }
    return publishPack(runtime.origin, bytes);
  };
  const early = (await stageNote(runtime.sync, 'early.txt'))[0].id;
  await runtime.pulse.changed([early]);
  // The service may have staged records of its own before: the running flush carries them with the early change.
  const running = (await runtime.pulse.flush()).ids;
  assert.ok(running.includes(early) && !running.includes(late));
  const answer = await leaving;
  assert.equal(answer.status, 200, await answer.clone().text());
  assert.deepEqual(left.staged, [], 'nothing staged before the leave was left behind');
  assert.deepEqual(left.packs.at(-1), [late], 'the change staged during the running flush went out before the leave');
  assert.ok(left.packs.at(-2).includes(early));
});
