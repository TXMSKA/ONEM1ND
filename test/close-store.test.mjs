import './relay-local-state.mjs';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs, { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRelay, createRelayWakePersistence, relayLocalStatePath } from '../engine/relay/store.mjs';
import { makeRelayMind } from './relay-test-fixture.mjs';

const machine = 'RELAYTEST';
const client = 'claude';
const hash = text => createHash('sha256').update(text).digest('hex');
const injectedBusy = () => Object.assign(new Error('Injected busy unlink'), { code: 'EBUSY' });

async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-close-store-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const mind = await makeRelayMind(directory);
  const options = { mindPath: mind, hostname: machine, client };
  const local = path.join(relayLocalStatePath(await realpath(mind)), 'wake');
  const shared = path.join(mind, 'user', 'relay');
  const policies = path.join(shared, 'wake', 'policies');
  const sessions = path.join(shared, 'sessions');
  return { options, local, policies, sessions, persistence: await createRelayWakePersistence(options) };
}

async function patchFs(method, replacement, operation) {
  const original = fs[method];
  fs[method] = (...args) => replacement(original, ...args);
  syncBuiltinESMExports();
  try { return await operation(); }
  finally { fs[method] = original; syncBuiltinESMExports(); }
}

function orphanPolicy(nativeSessionId) {
  const binding = { unit: 'overseer', unitId: 'root:overseer', machine, client, nativeSessionId };
  const key = hash(JSON.stringify([binding.unitId, nativeSessionId, client, machine]));
  return { kind: 'relay-wake-policy', version: 1, binding, key, generation: randomUUID(), enabled: false,
    unlimited: false, extended: false, manualConsent: false, startedAt: null, deadlineAt: null, durationHours: null,
    wakeCount: 0, maxHandoffs: 20, deliveries: {}, pausedReason: null, activity: { value: null, observedAt: null },
    lastError: null, consecutiveErrors: 0 };
}

async function fillPolicies(directory, count) {
  await mkdir(directory, { recursive: true });
  for (let i = 0; i < count; i++) await writeFile(path.join(directory, `${hash(String(i))}.json`), '{}');
}

async function bytesOrMissing(file) {
  try { return await readFile(file, 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
}

// Pause the destructive call until the competing writer either finishes or meets an exclusive lock.
async function raceAtMutation({ local, method, file, mutate, compete }) {
  const waiting = Promise.withResolvers();
  let competing;
  await patchFs('open', async (open, target, flags, ...args) => {
    try { return await open(target, flags, ...args); }
    catch (error) {
      if (competing && flags === 'wx' && path.dirname(target) === path.join(local, 'locks') && error.code === 'EEXIST') waiting.resolve();
      throw error;
    }
  }, () => patchFs(method, async (operation, target, ...args) => {
    if (target === file && !competing) {
      competing = compete();
      await Promise.race([competing, waiting.promise]);
    }
    return operation(target, ...args);
  }, async () => {
    try { await mutate(); }
    finally { await competing; }
  }));
  assert.ok(competing, `reached the final ${method}`);
  return competing;
}

test('166 diagnostic pruning keeps a disabled orphan missing its activity', async t => {
  const { policies, persistence } = await fixture(t);
  const incomplete = orphanPolicy('incomplete');
  delete incomplete.activity;
  const complete = orphanPolicy('complete');
  const file = path.join(policies, `${incomplete.key}.json`);
  const control = path.join(policies, `${complete.key}.json`);
  const before = JSON.stringify(incomplete);
  await fillPolicies(policies, 255);
  await writeFile(file, before);
  await writeFile(control, JSON.stringify(complete));

  await persistence.list('policies');

  assert.equal(await bytesOrMissing(control), null);
  assert.equal(await bytesOrMissing(file), before);
});

test('167 pruning and replacement serialize at the final policy unlink', async t => {
  const { options, local, policies, persistence } = await fixture(t);
  const publisher = await createRelayWakePersistence(options);
  const policy = orphanPolicy('renewed');
  const now = Date.now();
  const renewed = { ...policy, enabled: true, startedAt: new Date(now).toISOString(),
    deadlineAt: new Date(now + 4 * 3600_000).toISOString(), durationHours: 4 };
  const file = path.join(policies, `${policy.key}.json`);
  await fillPolicies(policies, 256);
  await writeFile(file, JSON.stringify(policy));

  await raceAtMutation({ local, method: 'unlink', file, mutate: () => persistence.list('policies'),
    compete: () => publisher.write('policies', policy.key, renewed) });

  assert.equal(await bytesOrMissing(file), `${JSON.stringify(renewed)}\n`);
});

test('168 one busy release unlink does not strand a completed lock owner', async t => {
  const { local, persistence } = await fixture(t);
  const key = 'busy-release';
  const file = path.join(local, 'locks', `${hash(key)}.json`);
  let failures = 0;
  const initial = await patchFs('unlink', async (unlink, target, ...args) => {
    if (target === file && failures === 0) { failures++; throw injectedBusy(); }
    return unlink(target, ...args);
  }, () => persistence.withLock(key, () => 'first'));

  assert.equal(initial, 'first');
  assert.equal(failures, 1);
  assert.equal(await persistence.withLock(key, () => 'second'), 'second');
  assert.equal(await bytesOrMissing(file), null);
});

test('169 strict lookup rebuilds an empty names index with a misplaced session row', async t => {
  const { options, local, sessions, persistence } = await fixture(t);
  const relay = await createRelay(options);
  const registration = await relay.register({ unit: 'overseer', nativeSessionId: 'actual' });
  const name = `${registration.registrationId}.json`;
  const row = JSON.parse(await readFile(path.join(sessions, name), 'utf8'));
  const index = path.join(local, 'index', `${hash('registration-index')}.json`);
  await mkdir(path.dirname(index), { recursive: true });
  const absent = JSON.stringify([machine, client, 'absent']);
  await writeFile(index, JSON.stringify({ kind: 'relay-registration-index', version: 1, names: [], latest: { [absent]: [row] } }));
  const binding = { unit: row.unit, unitId: row.unitId, machine, client, nativeSessionId: 'absent' };

  assert.equal(await persistence.resolveBinding(binding, { requireComplete: true }), null);
  assert.equal((await persistence.resolveBinding({ ...binding, nativeSessionId: 'actual' }, { requireComplete: true })).registrationId,
    registration.registrationId);
  const rebuilt = JSON.parse(await readFile(index, 'utf8'));
  assert.deepEqual(rebuilt.names, [name]);
  assert.deepEqual(Object.keys(rebuilt.latest), [JSON.stringify([machine, client, 'actual'])]);
});

test('170 retirement and holder renewal serialize at the final registration move', async t => {
  const { options, local, sessions } = await fixture(t);
  const holder = await createRelay({ ...options, proveBinding: async () => true });
  const registration = await holder.register({ unit: 'overseer', nativeSessionId: 'older' });
  const name = `${registration.registrationId}.json`;
  const file = path.join(sessions, name);
  const retired = path.join(sessions, 'retired', name);
  const old = { ...JSON.parse(await readFile(file, 'utf8')), registeredAt: '2000-01-01T00:00:00Z' };
  const before = JSON.stringify(old);
  const key = hash(JSON.stringify(['relay-session-holder', machine, client, 'older']));
  const holderFile = path.join(local, 'holders', `${key}.json`);
  await writeFile(file, before);
  assert.equal(await holder.hold(), true);
  await writeFile(holderFile, JSON.stringify({ ...JSON.parse(await readFile(holderFile, 'utf8')), at: old.registeredAt }));
  const newcomer = await createRelay({ ...options, sessionLive: async () => null });

  const renewed = await raceAtMutation({ local, method: 'rename', file, compete: () => holder.hold(),
    mutate: () => newcomer.register({ unit: 'overseer', nativeSessionId: 'newer' }) });

  if (renewed) {
    assert.equal(await bytesOrMissing(file), before, 'a successful renewal keeps the registration active');
    assert.equal(await bytesOrMissing(retired), null);
    assert.equal(JSON.parse(await readFile(holderFile, 'utf8')).sessionId, registration.sessionId);
  } else {
    assert.equal(await bytesOrMissing(file), null);
    assert.equal(await bytesOrMissing(retired), before);
    assert.equal(await bytesOrMissing(holderFile), null);
  }
});
