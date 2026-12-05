import './relay-local-state.mjs';
import assert from 'node:assert/strict';
import fsSync from 'node:fs';
import fs, { mkdir, mkdtemp, readFile, rm, unlink, utimes, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { hashContent } from '../engine/records.mjs';
import { configureRelayClient, clientConfigPaths, relayEntryPointsAt, unconfigureRelayClient } from '../engine/relay/config.mjs';
import { createRelay, createRelayWakePersistence, relayLocalStatePath } from '../engine/relay/store.mjs';
import { createRelayWakeController } from '../engine/relay/wake.mjs';
import { durableFileFailure } from '../engine/relan/durable-files.mjs';
import { createStore, recoverTransactions, revisionOf } from '../engine/service/store.mjs';
import { createSetupSession } from '../engine/setup.mjs';
import { makeRelayMind } from './relay-test-fixture.mjs';

const HOST = 'RELAYTEST';
const hash = text => createHash('sha256').update(text).digest('hex');
const keyOf = binding => hash(JSON.stringify([binding.unitId ?? binding.unit, binding.nativeSessionId, binding.client, binding.machine]));
const busy = (code = 'EBUSY') => Object.assign(new Error('Injected shared file read failure'), { code });
const put = async (file, bytes) => { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, bytes); };

async function root(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-decision-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

async function patch(object, method, replacement, operation) {
  const original = object[method];
  object[method] = (...args) => replacement(original, ...args);
  syncBuiltinESMExports();
  try { return await operation(); }
  finally { object[method] = original; syncBuiltinESMExports(); }
}

async function world(t, options = {}) {
  const mind = await makeRelayMind(await root(t));
  const add = async (nativeSessionId, extra = {}) => {
    const relay = await createRelay({ mindPath: mind, hostname: HOST, sessionId: nativeSessionId, client: extra.client ?? 'claude' });
    const record = await relay.register({ unit: 'overseer', nativeSessionId, ...extra });
    return { relay, record, binding: { unit: 'overseer', unitId: record.unitId, nativeSessionId, client: extra.client ?? 'claude', machine: HOST } };
  };
  const { record, binding, relay } = await add('first', options.registration);
  const persistence = await createRelayWakePersistence({ mindPath: mind, hostname: HOST });
  const base = path.join(mind, 'user', 'relay');
  const local = path.join(relayLocalStatePath(mind), 'wake');
  const file = (bucket, key) => path.join(bucket === 'policies' ? path.join(base, 'wake') : local, bucket, key + '.json');
  const registration = item => path.join(base, 'sessions', item.registrationId + '.json');
  const controller = async (extra = {}) => {
    const wake = await createRelayWakeController({ mindPath: mind, hostname: HOST, sink: async () => ({ status: 'submitted' }), pollIntervalMs: 250, ...extra });
    t.after(() => wake.stopAll());
    return wake;
  };
  return { mind, add, relay, record, binding, persistence, base, local, file, registration, controller };
}

for (const [site, method] of [[493, 'open'], [506, 'stat'], [514, 'read']]) {
  test(`store:${site} does not publish a partial index after descriptor ${method} fails`, async t => {
    const w = await world(t), index = w.file('index', hash('registration-index'));
    await w.persistence.resolveBinding(w.binding);
    const before = await readFile(index);
    const skipped = path.join(path.dirname(w.registration(w.record)), randomUUID() + '.json');
    await put(skipped, await readFile(w.registration(w.record)));
    const newcomer = await w.add('newcomer', { client: 'codex' });
    // Registering may build the cache on its own instance. Restore the earlier index for this pass.
    await writeFile(index, before);
    const fresh = await createRelayWakePersistence({ mindPath: w.mind, hostname: HOST });
    let faults = 0;
    const found = await patch(fs, 'open', async (original, file, ...args) => {
      if (file !== skipped) return original(file, ...args);
      const fail = () => { faults++; throw busy(); };
      if (method === 'open') return fail();
      const handle = await original(file, ...args);
      handle[method] = fail;
      return handle;
    }, () => fresh.resolveBinding(newcomer.binding));
    assert.ok(faults > 0);
    assert.equal(found.nativeSessionId, 'newcomer');
    assert.deepEqual(await readFile(index), before);
  });
}

test('store:714 leaves a malformed link-attempt record intact when a new attempt is made', async t => {
  const w = await world(t);
  const file = path.join(w.base, 'links', 'attempts.json');
  await put(file, 'null');
  await assert.rejects(w.relay.link({ code: 'AAAAAA' }));
  assert.equal(await readFile(file, 'utf8'), 'null');
});

test('store:790 keeps a zero-byte archive and the complete source', async t => {
  const w = await world(t);
  await w.relay.send({ to: 'overseer', subject: 'Archived only when complete', body: 'Body' });
  const inbox = path.join(w.mind, 'user', 'inbox', 'overseer');
  const [name] = await fs.readdir(inbox);
  const source = path.join(inbox, name);
  const archive = path.join(w.base, 'archive', 'overseer', name);
  const original = await readFile(source);
  await put(archive, '');
  assert.equal((await w.relay.read()).messages.length, 0);
  assert.equal(await readFile(archive, 'utf8'), '');
  assert.deepEqual(await readFile(source), original);
});

test('store:1257 leaves a malformed index byte for byte', async t => {
  const w = await world(t), index = w.file('index', hash('registration-index'));
  await put(index, '{');
  assert.equal((await w.persistence.resolveBinding(w.binding)).nativeSessionId, 'first');
  assert.equal(await readFile(index, 'utf8'), '{');
});

test('store:1282 postpones pruning on a skipped registration', async t => {
  const w = await world(t), key = keyOf(w.binding), file = w.file('policies', key);
  await put(w.registration(w.record), '{');
  const policy = JSON.stringify({ kind: 'relay-wake-policy', binding: w.binding, enabled: false });
  await put(file, policy);
  for (let i = 0; i < 256; i++) await writeFile(w.file('policies', hash(String(i))), '{}');
  await w.persistence.list('policies');
  assert.equal(await readFile(file, 'utf8').catch(() => null), policy);
});

for (const operation of ['rename', 'unlink']) test(`store:1350 does not ${operation} a malformed exclusive lock`, async t => {
  const w = await world(t), file = w.file('locks', hash('partial-lock'));
  await put(file, '{');
  const old = new Date(Date.now() - 15_000);
  await utimes(file, old, old);
  let called = false;
  await patch(fs, operation, async (original, source, ...args) => {
    if (source === file || source.startsWith(file + '.')) called = true;
    return original(source, ...args);
  }, () => w.persistence.withLock('partial-lock', () => {}).catch(() => {}));
  assert.equal(called, false);
  assert.equal(await readFile(file, 'utf8'), '{');
});

test('148 a delayed stale-lock reclaimer leaves the successor in control', async t => {
  const w = await world(t), key = 'reclaim-race', file = w.file('locks', hash(key));
  const deadPid = process.pid + 1;
  await put(file, JSON.stringify({ kind: 'wake-lock', pid: deadPid, token: 'dead-owner', createdAt: '2000-01-01T00:00:00Z' }));
  const paused = Promise.withResolvers(), resume = Promise.withResolvers();
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let intercept = false, probed = false;
  await patch(process, 'kill', (kill, pid, signal) => {
    if (pid !== deadPid) return kill(pid, signal);
    assert.equal(signal, 0);
    if (!probed) { probed = true; intercept = true; }
    throw busy('ESRCH');
  }, () => patch(fs, 'lstat', async (stat, target, ...args) => {
    if (!intercept) return stat(target, ...args);
    intercept = false;
    const state = await stat(target, ...args);
    paused.resolve();
    await resume.promise;
    return state;
  }, async () => {
    const delayed = w.persistence.withLock(key, () => 'overlapped').catch(error => error);
    const reached = await Promise.race([paused.promise.then(() => true), delayed.then(() => false)]);
    assert.ok(reached, 'the first contender reached the stale-owner decision');
    const successor = w.persistence.withLock(key, async () => { entered.resolve(); await release.promise; });
    try {
      await Promise.race([entered.promise, successor]);
      const owner = await readFile(file);
      resume.resolve();
      assert.equal((await delayed)?.code, 'WAKE_STORE_BUSY');
      assert.deepEqual(await readFile(file), owner);
    } finally {
      resume.resolve();
      release.resolve();
      await Promise.allSettled([delayed, successor]);
    }
  }));
});

test('149 failure writing an exclusive lock lets the next acquisition run', async t => {
  const w = await world(t), key = 'failed-lock-write', file = w.file('locks', hash(key));
  await patch(fs, 'open', async (open, target, flags, ...args) => {
    const handle = await open(target, flags, ...args);
    if (target === file && flags === 'wx') handle.writeFile = async () => { throw busy('ENOSPC'); };
    return handle;
  }, () => assert.rejects(w.persistence.withLock(key, () => assert.fail('operation ran')), { code: 'ENOSPC' }));
  assert.equal(await w.persistence.withLock(key, () => 'retried'), 'retried');
  await assert.rejects(readFile(file), { code: 'ENOENT' });
});

test('152 diagnostic pruning preserves an incomplete or renewed orphan policy', async t => {
  const w = await world(t), wake = await w.controller();
  await wake.enable(w.binding);
  const active = w.file('policies', keyOf(w.binding));
  const original = JSON.parse(await readFile(active));
  const orphan = (nativeSessionId) => {
    const binding = { ...w.binding, nativeSessionId }, key = keyOf(binding);
    return { ...original, binding, key };
  };
  const partial = orphan('partial'), renewed = orphan('renewed'), expired = orphan('expired');
  const files = [partial, renewed, expired].map(({ key }) => w.file('policies', key));
  const incomplete = JSON.stringify({ kind: partial.kind, binding: partial.binding });
  const current = JSON.stringify(renewed);
  await put(files[0], incomplete);
  await put(files[1], JSON.stringify({ ...renewed, enabled: false }));
  await put(files[2], JSON.stringify({ ...expired, enabled: false }));
  for (let i = 0; i < 253; i++) await writeFile(w.file('policies', hash(`partial-${i}`)), '{}');
  let reads = 0;
  await patch(fs, 'open', async (open, target, flags, ...args) => {
    if (target === files[1] && typeof flags === 'number' && ++reads === 2) await writeFile(target, current);
    return open(target, flags, ...args);
  }, () => w.persistence.list('policies'));
  const [incompleteAfter, renewedAfter, expiredAfter] = await Promise.all(files.map(file => readFile(file, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  })));
  assert.deepEqual([incompleteAfter, renewedAfter, expiredAfter], [incomplete, current, null]);
});

test('153 retirement keeps a registration when its holder is incomplete', async t => {
  const w = await world(t), registration = w.registration(w.record);
  const old = JSON.stringify({ ...JSON.parse(await readFile(registration)), registeredAt: '2000-01-01T00:00:00Z' });
  const holder = w.file('holders', hash(JSON.stringify(['relay-session-holder', HOST, w.binding.client, w.binding.nativeSessionId])));
  await put(registration, old);
  await put(holder, '{}');
  await w.add('newcomer');
  assert.equal(await readFile(registration, 'utf8'), old);
  assert.equal(await readFile(holder, 'utf8'), '{}');
  await assert.rejects(readFile(path.join(path.dirname(registration), 'retired', path.basename(registration))), { code: 'ENOENT' });
});

test('154 a strict binding lookup rebuilds an index missing a named registration', async t => {
  const w = await world(t), index = w.file('index', hash('registration-index'));
  await put(index, JSON.stringify({ kind: 'relay-registration-index', version: 1, names: [path.basename(w.registration(w.record))], latest: {} }));
  const fresh = await createRelayWakePersistence({ mindPath: w.mind, hostname: HOST });
  assert.equal((await fresh.resolveBinding(w.binding, { requireComplete: true }))?.registrationId, w.record.registrationId);
  const cached = JSON.parse(await readFile(index));
  assert.equal(Object.values(cached.latest).flat()[0].registrationId, w.record.registrationId);
});

test('155 legacy cleanup leaves incomplete owners and removes complete legacy records', async t => {
  const w = await world(t);
  const legacy = (bucket, label) => path.join(w.base, 'wake', bucket, hash(label) + '.json');
  const lock = legacy('locks', 'partial'), worker = legacy('workers', 'partial');
  const oldLock = legacy('locks', 'complete'), ownWorker = legacy('workers', 'complete');
  const date = new Date(0), partialLock = '{"kind":"wake-lock"}', partialWorker = JSON.stringify({ machine: HOST });
  await put(lock, partialLock);
  await put(worker, partialWorker);
  await put(oldLock, JSON.stringify({ kind: 'wake-lock', pid: process.pid, token: 'old', createdAt: date.toISOString() }));
  await put(ownWorker, JSON.stringify({ kind: 'relay-wake-worker', machine: HOST, key: hash('complete'), ownerId: 'old',
    pid: process.pid, generation: null, heartbeatAt: date.toISOString(), expiresAt: 1 }));
  await utimes(lock, date, date);
  await utimes(oldLock, date, date);
  await w.persistence.removeLegacy();
  assert.equal(await readFile(lock, 'utf8'), partialLock);
  assert.equal(await readFile(worker, 'utf8'), partialWorker);
  await assert.rejects(readFile(oldLock), { code: 'ENOENT' });
  await assert.rejects(readFile(ownWorker), { code: 'ENOENT' });
});

test('160 an old lock owned by a live process still excludes a contender', async t => {
  const w = await world(t), key = 'live-old-lock', file = w.file('locks', hash(key));
  const owner = JSON.stringify({ kind: 'wake-lock', pid: process.pid, token: 'live-owner', createdAt: '2000-01-01T00:00:00Z' });
  await put(file, owner);
  await assert.rejects(w.persistence.withLock(key, () => 'overlapped'), { code: 'WAKE_STORE_BUSY' });
  assert.equal(await readFile(file, 'utf8'), owner);
});

function configOptions(directory, extra = {}) {
  return { client: 'opencode', homeDir: directory, kitPath: path.join(directory, 'kit'), mindPath: path.join(directory, 'mind'), protectFile: async () => {}, ...extra };
}

test('config:455 does not select a lower-priority config after a failed lookup', async t => {
  const options = configOptions(await root(t));
  const preferred = clientConfigPaths(options).mcp, fallback = preferred.slice(0, -1);
  await put(preferred, '{}');
  await put(fallback, '{"model":"keep-me"}');
  const failProbe = (read, file, ...args) => {
    if (file === preferred) throw busy();
    return read(file, ...args);
  };
  await patch(fsSync, 'existsSync', (exists, file) => file === preferred ? false : exists(file),
    () => patch(fsSync, 'lstatSync', failProbe, () => configureRelayClient(options).catch(() => {})));
  assert.equal(await readFile(preferred, 'utf8'), '{}');
  assert.equal(await readFile(fallback, 'utf8'), '{"model":"keep-me"}');
});

test('config:471 preserves ownership when a previously present config cannot be read', async t => {
  const options = configOptions(await root(t));
  await configureRelayClient(options);
  const target = clientConfigPaths(options).mcp, state = target + '.relay-owned.json';
  const before = await readFile(state);
  const original = await readFile(target);
  let reads = 0;
  await patch(fs, 'readFile', (read, file, ...args) => {
    if (file === target && ++reads === 2) throw busy('ENOENT');
    return read(file, ...args);
  }, () => configureRelayClient({ ...options, kitPath: path.join(options.homeDir, 'moved-kit') }).catch(() => {}));
  assert.equal(reads, 2);
  assert.deepEqual(await readFile(target), original);
  assert.deepEqual(await readFile(state), before);
});

test('config:527 preserves a present zero-byte config', async t => {
  const options = configOptions(await root(t));
  const target = clientConfigPaths(options).mcp;
  await put(target, '');
  await configureRelayClient(options).catch(() => {});
  assert.equal((await readFile(target)).length, 0);
});

function steppedClock() {
  let now = Date.now(), resume;
  return {
    now: () => now,
    sleep: (_ms, signal) => new Promise(resolve => {
      if (signal?.aborted) { resolve(); return; }
      const wake = () => { resume = undefined; signal?.removeEventListener('abort', wake); resolve(); };
      resume = wake;
      signal?.addEventListener('abort', wake, { once: true });
    }),
    async step(ms, until = () => false) {
      const wait = async () => {
        const deadline = Date.now() + 5000;
        while (!resume && !until() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
        assert.ok(resume || until(), 'worker reached its next poll or ended');
      };
      await wait();
      if (!resume) return;
      now += ms;
      resume();
      await wait();
    },
  };
}

test('wake:430 does not disable a fallback legacy binding after a skipped canonical policy', async t => {
  const w = await world(t), local = await w.controller();
  await local.enable(w.binding);
  const canonical = w.file('policies', keyOf(w.binding));
  const { unitId, ...legacyBinding } = { ...w.binding, nativeSessionId: 'orphaned' };
  const key = keyOf(legacyBinding), legacy = w.file('policies', key);
  const legacyBytes = JSON.stringify({ ...JSON.parse(await readFile(canonical)), binding: legacyBinding, key });
  await put(legacy, legacyBytes);
  const blocked = w.file('policies', keyOf({ ...legacyBinding, unitId }));
  await put(blocked, '{');
  await local.disable(legacyBinding).catch(() => {});
  assert.equal(await readFile(legacy, 'utf8'), legacyBytes);
  assert.equal(await readFile(blocked, 'utf8'), '{');
});

test('wake:458 does not adopt counters after a skipped run policy', async t => {
  const w = await world(t), wake = await w.controller();
  await wake.enable(w.binding);
  const canonical = w.file('policies', keyOf(w.binding)), original = JSON.parse(await readFile(canonical));
  const legacyKey = keyOf({ ...w.binding, unitId: undefined }), legacy = w.file('policies', legacyKey);
  const legacyBytes = JSON.stringify({ ...original, key: legacyKey, wakeCount: original.wakeCount + 1 });
  await put(legacy, legacyBytes);
  const before = await readFile(canonical);
  await put(w.file('run-policies', hash('partial')), '{');
  await wake.adopt(w.binding).catch(() => {});
  assert.deepEqual(await readFile(canonical), before);
  assert.equal(await readFile(legacy, 'utf8'), legacyBytes);
});

test('wake:600 does not replace consent after a skipped policy', async t => {
  const w = await world(t), wake = await w.controller();
  await wake.enable(w.binding);
  const file = w.file('policies', keyOf(w.binding)), before = await readFile(file);
  await put(w.file('policies', hash('partial')), '{');
  await wake.enable(w.binding).catch(() => {});
  assert.deepEqual(await readFile(file), before);
});

test('wake:641 does not transfer consent from a partial enumeration', async t => {
  const w = await world(t), wake = await w.controller();
  await wake.enable(w.binding);
  const file = w.file('policies', keyOf(w.binding)), before = await readFile(file);
  const nextRecord = { ...JSON.parse(await readFile(w.registration(w.record))),
    registrationId: randomUUID(), nativeSessionId: 'newest', registeredAt: '2099-01-01T00:00:00Z' };
  await put(w.registration(nextRecord), JSON.stringify(nextRecord));
  await put(w.file('policies', hash('partial')), '{');
  await wake.takeOver({ ...w.binding, nativeSessionId: 'newest' }).catch(() => {});
  assert.deepEqual(await readFile(file), before);
});

test('wake:1149 keeps the worker and lease through persistent skipped registration reads', async t => {
  const w = await world(t), clock = steppedClock(), wake = await w.controller({ clock });
  await wake.enable(w.binding);
  const worker = wake.start(w.binding);
  let ended = false;
  worker.done.then(() => { ended = true; });
  assert.equal((await worker.ready).ownsLease, true);
  await clock.step(250);
  const registration = w.registration(w.record), bytes = await readFile(registration);
  const replacement = w.registration({ registrationId: randomUUID() });
  await put(replacement, '{');
  await unlink(registration);
  for (let i = 0; i < 12; i++) await clock.step(5000, () => ended);
  assert.equal(ended, false);
  assert.equal(await readFile(replacement, 'utf8'), '{');
  assert.ok(JSON.parse(await readFile(w.file('workers', keyOf(w.binding)))).expiresAt > clock.now());
  await put(registration, bytes);
  await unlink(replacement);
  await clock.step(250, () => ended);
  assert.equal(ended, false);
});

const hostSessionId = 'approved-conversation';
const lease = (runId = randomUUID()) => ({ runId, role: 'coordinator', hostSessionId });

test('wake:1303 leaves a malformed destination lease and does not move the source', async t => {
  const w = await world(t, { registration: { hostSessionId } }), wake = await w.controller();
  await wake.enable(w.binding);
  const run = lease();
  await wake.renewRunLease(w.binding, run);
  const source = w.file('run-leases', keyOf(w.binding)), before = await readFile(source);
  const next = { ...w.binding, nativeSessionId: 'newest' };
  const record = { ...JSON.parse(await readFile(w.registration(w.record))),
    registrationId: randomUUID(), nativeSessionId: 'newest', registeredAt: '2099-01-01T00:00:00Z' };
  await put(w.registration(record), JSON.stringify(record));
  const destination = w.file('run-leases', keyOf(next));
  await put(destination, 'null');
  await wake.renewRunLease(w.binding, run).catch(() => {});
  assert.equal(await readFile(destination, 'utf8'), 'null');
  assert.deepEqual(await readFile(source), before);
  await assert.rejects(readFile(w.file('run-policies', keyOf(next))), { code: 'ENOENT' });
});

for (const bucket of ['policies', 'run-policies']) {
  test(`wake:1316 postpones creating a run policy when ${bucket} is incomplete`, async t => {
    const w = await world(t), wake = await w.controller();
    const blocker = w.file(bucket, hash('partial'));
    await put(blocker, '{');
    await wake.renewRunLease(w.binding, lease()).catch(() => {});
    assert.equal(await readFile(blocker, 'utf8'), '{');
    await assert.rejects(readFile(w.file('run-policies', keyOf(w.binding))), { code: 'ENOENT' });
    await assert.rejects(readFile(w.file('run-leases', keyOf(w.binding))), { code: 'ENOENT' });
  });

  test(`wake:1357 postpones actor submission when ${bucket} is incomplete`, async t => {
    const w = await world(t), clock = steppedClock();
    let submitted = 0;
    const wake = await w.controller({ clock, sink: async () => { submitted++; return { status: 'submitted' }; } });
    const actor = { role: 'builder', actorId: 'builder-1', sessionId: 'actor', hostSessionId: 'actor', runId: randomUUID() };
    const blocker = w.file(bucket, hash('partial'));
    let first = true;
    const io = { verify: async () => true, inbox: async () => first ? [{ deliveryId: 'delivery', text: 'Work' }] : [],
      acknowledge: async () => { first = false; } };
    await wake.maintainActor(w.binding, actor, io);
    t.after(() => wake.stopRunActors());
    const own = w.file('run-policies', hash(JSON.stringify([actor.actorId, actor.role, w.binding.nativeSessionId, w.binding.client, HOST])));
    const before = await readFile(own);
    await put(blocker, '{');
    await clock.step(250);
    assert.equal(submitted, 0);
    assert.deepEqual(await readFile(own), before);
    assert.equal(await readFile(blocker, 'utf8'), '{');
    await unlink(blocker);
    await clock.step(250);
    assert.equal(submitted, 1);
  });
}

async function setup(t, extra = {}) {
  const directory = await root(t);
  const options = { kitPath: path.resolve(import.meta.dirname, '..'), mindPath: path.join(directory, 'mind'),
    cosmicPath: path.join(directory, 'cosmic'), homeDir: directory, hostname: HOST, env: { PATH: '' }, serviceProtect: false, ...extra };
  return { directory, options, session: await createSetupSession(options) };
}

test('setup:554 refuses to recreate a persisted null draft or checkpoint', async t => {
  const { session, options } = await setup(t);
  for (const name of ['setup-draft.json', 'setup.json']) {
    const file = path.join(session.localDirectory(), name);
    await put(file, 'null\n');
    const reopened = await createSetupSession(options).catch(() => null);
    if (reopened) {
      if (name === 'setup-draft.json') await reopened.persistDraft();
      else await reopened.writeLocal(name, { replacement: true });
    }
    assert.equal(await readFile(file, 'utf8'), 'null\n');
    await unlink(file);
  }
});

test('setup:1412 keeps an owned shortcut when the preferred launcher lookup fails', async t => {
  const directory = await root(t), desktop = path.join(directory, 'desktop');
  const { session } = await setup(t, { shortcuts: true, serviceDryRun: false, folderIconPlatform: 'win32',
    shortcutFolders: { desktop, startMenu: null }, shortcutRunner: async item => writeFile(item.file, 'replacement') });
  const preferred = path.join(directory, 'kit');
  session.kitPath = preferred;
  for (const folder of [preferred, session.mindPath]) {
    await put(path.join(folder, 'gui', 'launch.vbs'), 'launcher');
    await put(path.join(folder, 'cli', 'index.mjs'), 'cli');
  }
  const shortcut = path.join(desktop, 'ONEM1ND.lnk');
  await put(shortcut, 'original');
  session.machineRecord = { managedFiles: { [shortcut]: hashContent('original') } };
  await patch(fs, 'lstat', async (stat, file, ...args) => {
    if (file === path.join(preferred, 'gui', 'launch.vbs')) throw busy();
    return stat(file, ...args);
  }, () => session.writeShortcuts());
  assert.equal(await readFile(shortcut, 'utf8'), 'original');
});

test('143 service journal recovery rejects malformed revocation bytes matching the saved revision', async t => {
  const directory = await root(t), mindPath = path.join(directory, 'mind'), localDirectory = path.join(directory, 'local');
  const store = createStore({ root: directory, mindPath, localDirectory });
  const target = path.join(localDirectory, 'grant-tombstones.json');
  const format = 'hivem1nd-grant-tombstones-v1';
  const malformed = Buffer.from(JSON.stringify({ format, ids: {} }));
  const next = Buffer.from(JSON.stringify({ format, ids: ['revoked-grant'] }));
  const id = randomUUID(), journal = path.join(localDirectory, 'transactions', id + '.json');
  const bytes = JSON.stringify({ id, phase: 'prepared', emitted: false, events: [], entries: [{
    resource: 'grants:revocations', recordPath: target, beforeRevision: revisionOf(malformed),
    afterRevision: revisionOf(next), afterBytesBase64: next.toString('base64'),
  }] });
  await put(target, malformed);
  await put(journal, bytes);
  const failure = await recoverTransactions(store).catch(error => error);
  assert.deepEqual(await readFile(target), malformed);
  assert.equal(await readFile(journal, 'utf8'), bytes);
  assert.ok(durableFileFailure(failure));
});

test('150 a worker keeps its lease through persistent unreadable policy', async t => {
  const w = await world(t), clock = steppedClock(), wake = await w.controller({ clock });
  await wake.enable(w.binding);
  const key = keyOf(w.binding), file = w.file('policies', key), leaseFile = w.file('workers', key);
  const worker = wake.start(w.binding);
  let ended = false;
  worker.done.then(() => { ended = true; });
  assert.equal((await worker.ready).ownsLease, true);
  await clock.step(250);
  const policy = await readFile(file), owner = JSON.parse(await readFile(leaseFile)).ownerId;
  await put(file, '{');
  try {
    for (let i = 0; i < 12; i++) await clock.step(5000, () => ended);
    assert.equal(ended, false, 'the worker waits for a conclusive policy read');
    assert.equal(await readFile(file, 'utf8'), '{');
    const current = JSON.parse(await readFile(leaseFile));
    assert.equal(current.ownerId, owner);
    assert.ok(current.expiresAt > clock.now());
  } finally {
    await put(file, policy);
  }
  await clock.step(250, () => ended);
  assert.equal(ended, false);
});

test('151 two workers racing for an incomplete lease leave it intact', async t => {
  const w = await world(t), first = await w.controller(), second = await w.controller();
  await first.enable(w.binding);
  const key = keyOf(w.binding), file = w.file('workers', key);
  const aliases = [key, keyOf({ ...w.binding, unitId: undefined })].sort();
  const lock = w.file('locks', hash(`worker-${aliases[0]}`));
  const reading = Promise.withResolvers(), contended = Promise.withResolvers();
  await put(file, '{}\n');
  let lockOpens = 0;
  const states = await patch(fs, 'open', async (open, target, flags, ...args) => {
    if (target === lock && flags === 'wx' && ++lockOpens === 2) contended.resolve();
    if (target === file && typeof flags === 'number') {
      reading.resolve();
      await contended.promise;
    }
    return open(target, flags, ...args);
  }, async () => {
    const a = first.start(w.binding);
    assert.equal(await Promise.race([reading.promise.then(() => true), a.ready.then(() => false)]), true);
    const b = second.start(w.binding);
    b.ready.then(() => contended.resolve());
    const results = await Promise.all([a.ready, b.ready]);
    if (results.every(result => !result.ownsLease)) await Promise.all([a.done, b.done]);
    return results;
  });
  assert.ok(lockOpens >= 2);
  assert.deepEqual(states.map(state => state.ownsLease), [false, false]);
  assert.equal(await readFile(file, 'utf8'), '{}\n');
  await unlink(file);
  assert.equal((await first.start(w.binding).ready).ownsLease, true);
});

test('158 an inconclusive closure lookup blocks worker startup', async t => {
  const { EventEmitter } = await import('node:events');
  const { spawnLocalWakeWorker } = await import('../engine/relay/local-wake.mjs');
  const mindPath = await root(t), machine = os.hostname();
  const file = path.join(mindPath, '.migration', 'legacy-closure.json');
  const binding = { machine, client: 'cursor', unit: 'overseer', nativeSessionId: 'first' };
  const before = JSON.stringify({ format: 'hivem1nd-legacy-closure-v1', sessions: [{ binding, status: 'required' }] });
  await put(file, before);
  let spawns = 0;
  const start = () => spawnLocalWakeWorker({ cliPath: 'fixture-cli', mindPath, binding, forkProcess() {
    spawns++;
    const child = new EventEmitter();
    queueMicrotask(() => child.emit('message', { type: 'relay-wake-ready', state: 'running', ownsLease: true }));
    return child;
  } });
  await patch(fsSync, 'existsSync', (exists, target) => target === file ? false : exists(target),
    () => patch(fsSync, 'lstatSync', (stat, target, ...args) => {
      if (target === file) throw busy();
      return stat(target, ...args);
    }, () => assert.throws(start, { code: 'EBUSY' })));
  assert.equal(spawns, 0);
  assert.equal(await readFile(file, 'utf8'), before);
  await unlink(file);
  assert.equal((await start().ready).ownsLease, true);
});

test('161 closing an actor run preserves a renewal after enumeration', async t => {
  const w = await world(t), clock = steppedClock(), wake = await w.controller({ clock });
  const closing = { role: 'builder', actorId: 'builder-1', sessionId: 'actor', hostSessionId: 'actor', runId: randomUUID() };
  const renewed = { ...closing, runId: randomUUID() };
  let polls = 0;
  const io = { verify: async () => true, inbox: async () => { polls++; return []; } };
  await wake.maintainActor(w.binding, closing, io);
  const key = hash(JSON.stringify([closing.actorId, closing.role, w.binding.nativeSessionId, w.binding.client, HOST]));
  const file = w.file('run-policies', key);
  const listed = Promise.withResolvers(), resume = Promise.withResolvers();
  let pause = true;
  await patch(fs, 'open', async (open, target, flags, ...args) => {
    const handle = await open(target, flags, ...args);
    if (pause && target === file && typeof flags === 'number') {
      pause = false;
      const close = handle.close.bind(handle);
      handle.close = async () => { await close(); listed.resolve(); await resume.promise; };
    }
    return handle;
  }, async () => {
    const release = wake.releaseRunLease(closing.runId);
    let expected;
    try {
      assert.equal(await Promise.race([listed.promise.then(() => true), release.then(() => false)]), true);
      await wake.maintainActor(w.binding, renewed, io);
      expected = JSON.parse(await readFile(file));
      delete expected.runs[closing.runId];
      assert.ok(expected.runs[renewed.runId]);
    } finally {
      resume.resolve();
      await release;
    }
    assert.deepEqual(JSON.parse(await readFile(file)), expected);
  });
  await clock.step(250);
  assert.equal(polls, 1);
});

test('162 uninstall ownership refuses a failed read after a positive lookup', async t => {
  const options = configOptions(await root(t));
  await configureRelayClient(options);
  const file = clientConfigPaths(options).mcp, state = file + '.relay-owned.json';
  const [original, ownership] = await Promise.all([readFile(file), readFile(state)]);
  assert.equal(await relayEntryPointsAt(options), true);
  await patch(fs, 'readFile', async (read, target, ...args) => {
    if (target === file) throw busy('ENOENT');
    return read(target, ...args);
  }, () => assert.rejects(unconfigureRelayClient(options), { code: 'ENOENT' }));
  assert.deepEqual(await readFile(file), original);
  assert.deepEqual(await readFile(state), ownership);
  assert.deepEqual((await unconfigureRelayClient(options)).changed, [file]);
  assert.equal(await relayEntryPointsAt(options), false);

  const codex = { ...options, client: 'codex' };
  await configureRelayClient(codex);
  const { mcp: codexFile, hooks: codexHooks } = clientConfigPaths(codex);
  await unlink(codexFile + '.relay-owned.json');
  const marked = await readFile(codexFile, 'utf8');
  const unmarked = marked.replace('# ONEM1ND Relay managed server\n', '');
  await put(codexFile, unmarked);
  assert.equal(await relayEntryPointsAt(codex), true);
  await assert.rejects(unconfigureRelayClient(codex), { code: 'configuration_changed' });
  assert.equal(await readFile(codexFile, 'utf8'), unmarked);
  await put(codexFile, marked);
  assert.deepEqual((await unconfigureRelayClient(codex)).changed, [codexFile, codexHooks]);
  assert.equal(await relayEntryPointsAt(codex), false);
});
