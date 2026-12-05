import './relay-local-state.mjs';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs, { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { createRelay, createRelayWakePersistence, relayLocalStatePath } from '../engine/relay/store.mjs';
import { makeRelayMind } from './relay-test-fixture.mjs';

const machine = 'RELAYTEST';
const client = 'claude';
const hash = text => createHash('sha256').update(text).digest('hex');

async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-close2-store-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const mind = await makeRelayMind(directory);
  const options = { mindPath: mind, hostname: machine, client };
  const local = path.join(relayLocalStatePath(await realpath(mind)), 'wake');
  const policies = path.join(mind, 'user', 'relay', 'wake', 'policies');
  return { directory, options, local, policies, persistence: await createRelayWakePersistence(options) };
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

async function raceAtUnlink(file, mutate, compete) {
  const waiting = Promise.withResolvers();
  let competing;
  let waited = false;
  await patchFs('open', async (open, target, flags, ...args) => {
    try { return await open(target, flags, ...args); }
    catch (error) {
      if (competing && flags === 'wx' && error.code === 'EEXIST') { waited = true; waiting.resolve(); }
      throw error;
    }
  }, () => patchFs('unlink', async (unlink, target, ...args) => {
    if (target === file && !competing) {
      competing = compete();
      await Promise.race([competing, waiting.promise]);
    }
    return unlink(target, ...args);
  }, async () => {
    try { await mutate(); }
    finally { await competing; }
  }));
  assert.ok(competing, 'reached the final policy unlink');
  return { waited, result: await competing };
}

test('185 diagnostic pruning keeps an orphan missing its error counter', async t => {
  const { policies, persistence } = await fixture(t);
  const incomplete = orphanPolicy('incomplete-counter');
  delete incomplete.consecutiveErrors;
  const complete = orphanPolicy('complete-counter');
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

test('186 pruning and renewal share a lock across local state roots', async t => {
  const { directory, options, policies, persistence } = await fixture(t);
  const original = process.env.RELAY_LOCAL_STATE_DIR;
  let publisher;
  try {
    process.env.RELAY_LOCAL_STATE_DIR = path.join(directory, 'other-local');
    publisher = await createRelayWakePersistence(options);
  } finally { process.env.RELAY_LOCAL_STATE_DIR = original; }
  const policy = orphanPolicy('shared-renewal');
  const now = Date.now();
  const renewed = { ...policy, enabled: true, startedAt: new Date(now).toISOString(),
    deadlineAt: new Date(now + 4 * 3600_000).toISOString(), durationHours: 4 };
  const file = path.join(policies, `${policy.key}.json`);
  await fillPolicies(policies, 256);
  await writeFile(file, JSON.stringify(policy));

  const { waited } = await raceAtUnlink(file, () => persistence.list('policies'), () => publisher.write('policies', policy.key, renewed));

  assert.equal(await bytesOrMissing(file), `${JSON.stringify(renewed)}\n`);
  assert.equal(waited, true);
});

test('187 pruning rechecks registrations under the publication lock', async t => {
  const { options, local, policies, persistence } = await fixture(t);
  const relay = await createRelay(options);
  const policy = orphanPolicy('registered-before-locked-read');
  const late = orphanPolicy('registered-at-unlink');
  const file = path.join(policies, `${policy.key}.json`);
  const lateFile = path.join(policies, `${late.key}.json`);
  const lock = path.join(local, 'locks', `${hash(`record-policies-${policy.key}`)}.json`);
  const before = JSON.stringify(policy);
  await fillPolicies(policies, 256);
  await writeFile(file, before);
  await writeFile(lateFile, JSON.stringify(late));

  const register = policy => relay.register({ unit: policy.binding.unit, nativeSessionId: policy.binding.nativeSessionId });
  let registration;
  const { waited, result } = await raceAtUnlink(lateFile, () => patchFs('open', async (open, target, flags, ...args) => {
    if (target === lock && flags === 'wx' && !registration) registration = await register(policy);
    return open(target, flags, ...args);
  }, () => persistence.list('policies')), () => register(late));

  assert.ok(registration?.registrationId, 'published a registration after the initial orphan scan');
  assert.equal(await bytesOrMissing(file), before);
  assert.ok(result.registrationId);
  assert.equal(waited, true, 'registration cannot publish during the final unlink');
});

test('188 a later acquisition recovers a finished owner after release retries fail', async t => {
  const { options, local, persistence } = await fixture(t);
  const key = 'exhausted-release';
  const file = path.join(local, 'locks', `${hash(key)}.json`);
  let failures = 0;
  const initial = await patchFs('unlink', async (unlink, target, ...args) => {
    if (target === file && failures < 4) {
      failures++;
      throw Object.assign(new Error('Injected busy unlink'), { code: 'EBUSY' });
    }
    return unlink(target, ...args);
  }, () => persistence.withLock(key, () => 'first'));

  assert.equal(initial, 'first');
  assert.equal(failures, 4);
  const store = new URL('../engine/relay/store.mjs', import.meta.url);
  const script = `
    import { createRelayWakePersistence } from ${JSON.stringify(store.href)};
    const next = await createRelayWakePersistence(JSON.parse(process.argv[1]));
    console.log(await next.withLock(process.argv[2], () => 'second'));
  `;
  const { stdout } = await promisify(execFile)(process.execPath,
    ['--input-type=module', '-e', script, JSON.stringify(options), key]);
  assert.equal(stdout.trim(), 'second');
  assert.equal(await bytesOrMissing(file), null);
});
