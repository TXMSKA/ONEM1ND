import './relay-local-state.mjs';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import fs, { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { clientConfigPaths, configureRelayClient, relayEntryPointsAt, unconfigureRelayClient } from '../engine/relay/config.mjs';
import { createRelay } from '../engine/relay/store.mjs';
import { createRelayWakeController } from '../engine/relay/wake.mjs';
import { makeRelayMind } from './relay-test-fixture.mjs';

async function fixtureDirectory(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'close3-relay-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

async function wakeFixture(t) {
  const directory = await fixtureDirectory(t);
  const mindPath = await makeRelayMind(directory);
  const hostname = 'RELAYTEST', nativeSessionId = 'close3-relay', client = 'claude';
  const relay = await createRelay({ mindPath, hostname, sessionId: nativeSessionId, client });
  const { unitId } = await relay.register({ unit: 'overseer', nativeSessionId, client });
  return { directory, mindPath, hostname, binding: { unit: 'overseer', unitId, nativeSessionId, client, machine: hostname } };
}

test('201 manual disable survives an activity update from another local state root', async t => {
  const { directory, mindPath, hostname, binding } = await wakeFixture(t);
  const options = { mindPath, hostname, sink: async () => ({ status: 'submitted' }) };
  const localRoot = process.env.RELAY_LOCAL_STATE_DIR;
  let activityWake, disableWake;
  try {
    process.env.RELAY_LOCAL_STATE_DIR = path.join(directory, 'activity-state');
    activityWake = await createRelayWakeController(options);
    process.env.RELAY_LOCAL_STATE_DIR = path.join(directory, 'disable-state');
    disableWake = await createRelayWakeController(options);
  } finally {
    process.env.RELAY_LOCAL_STATE_DIR = localRoot;
  }
  assert.equal((await activityWake.enable(binding)).enabled, true);
  const key = createHash('sha256').update(JSON.stringify([binding.unitId, binding.nativeSessionId, binding.client, binding.machine])).digest('hex');
  const lock = createHash('sha256').update(`record-policies-${key}`).digest('hex');
  const lockPath = path.join(mindPath, 'user', 'relay', '.record-locks', `${lock}.json`);
  const activityScope = new AsyncLocalStorage();
  const reached = Promise.withResolvers(), resume = Promise.withResolvers();
  const { open } = fs;
  let paused = false;
  const mock = t.mock.method(fs, 'open', async (file, flags, ...args) => {
    if (!paused && activityScope.getStore() && file === lockPath && flags === 'wx') {
      paused = true;
      reached.resolve();
      await resume.promise;
    }
    return open(file, flags, ...args);
  });
  syncBuiltinESMExports();
  const activity = activityScope.run(true, () => activityWake.observeActivity(binding, { activity: 'idle' })).catch(error => error);
  try {
    await Promise.race([reached.promise, activity]);
    assert.equal(paused, true, 'activity reached the shared lock');
    assert.equal((await disableWake.disable(binding)).enabled, false);
  } finally {
    resume.resolve();
    await activity;
    mock.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal((await disableWake.status(binding)).enabled, false, 'activity must preserve the manual disable');
  assert.equal((await activity).code, 'WAKE_NOT_ENABLED');
});

test('202 acknowledgement retries keep both actor inboxes polling without resubmission', async t => {
  const { mindPath, hostname, binding } = await wakeFixture(t);
  let resume, now = Date.now();
  const clock = {
    now: () => now,
    sleep: (_ms, signal) => new Promise(resolve => {
      if (signal.aborted) { resolve(); return; }
      const wake = () => { resume = undefined; signal.removeEventListener('abort', wake); resolve(); };
      resume = wake;
      signal.addEventListener('abort', wake, { once: true });
    }),
  };
  const submitted = [], polls = [0, 0], acknowledged = [];
  const wake = await createRelayWakeController({ mindPath, hostname, clock, pollIntervalMs: 250,
    sink: async delivery => { submitted.push(delivery.binding.runId); return { status: 'submitted' }; } });
  const first = { actorId: 'builder-1', role: 'builder', runId: randomUUID(), sessionId: 'first', hostSessionId: 'first' };
  const second = { ...first, runId: randomUUID(), sessionId: 'second', hostSessionId: 'second' };
  const pointer = { deliveryId: randomUUID(), messageId: randomUUID(), text: 'A pending message.' };
  let attempts = 0;
  try {
    await wake.maintainActor(binding, first, {
      verify: async () => true,
      inbox: async () => { polls[0]++; return acknowledged.length ? [] : [pointer]; },
      acknowledge: async (row, state) => {
        if (++attempts < 3) throw Object.assign(new Error('Inbox write busy'), { code: 'EBUSY' });
        acknowledged.push([row.deliveryId, state]);
      },
    });
    await wake.maintainActor(binding, second, {
      verify: async () => true,
      inbox: async () => { polls[1]++; return []; },
    });
    for (let poll = 1; poll <= 3; poll++) {
      assert.ok(resume, 'the actor worker is waiting to poll');
      now += 250;
      resume();
      const deadline = Date.now() + 5000;
      while (!resume && Date.now() < deadline) await setTimeout(5);
      assert.equal(attempts, poll, 'the first inbox reached its acknowledgement');
      assert.deepEqual(polls, [poll, poll]);
    }
    assert.equal(attempts, 3);
    assert.deepEqual(submitted, [first.runId]);
    assert.deepEqual(acknowledged, [[pointer.deliveryId, 'submitted']]);
  } finally {
    await wake.stopRunActors();
  }
});

async function openCodeFixture(t) {
  const homeDir = await fixtureDirectory(t);
  return { client: 'opencode', homeDir, mindPath: path.join(homeDir, 'mind'),
    kitPath: path.join(homeDir, 'kit'), protectFile: async () => {} };
}

function configurationChanged(error) {
  return (error instanceof AggregateError ? error.errors[0] : error)?.code === 'configuration_changed';
}

test('203 a restored OpenCode config aborts removal and preserves ownership', async t => {
  const options = await openCodeFixture(t);
  await configureRelayClient(options);
  const { mcp } = clientConfigPaths(options);
  const state = `${mcp}.relay-owned.json`;
  const before = await readFile(mcp), ownership = await readFile(state);
  let restored = false;
  const outcome = await unconfigureRelayClient({ ...options, beforeWrite: async (_change, index) => {
    if (index !== 1) return;
    await assert.rejects(readFile(mcp), { code: 'ENOENT' });
    await writeFile(mcp, before, { flag: 'wx' });
    restored = true;
  } }).catch(error => error);
  assert.ok(restored);
  assert.ok(configurationChanged(outcome), 'removal must refuse the restored effective config');
  assert.equal(await relayEntryPointsAt(options), true);
  assert.deepEqual(await readFile(mcp), before);
  assert.deepEqual(await readFile(state), ownership);
});

test('204 a new preferred OpenCode config aborts removal from a retained file', async t => {
  const options = await openCodeFixture(t);
  const { mcpRoot } = clientConfigPaths(options);
  const original = path.join(mcpRoot, 'opencode.json');
  const preferred = path.join(mcpRoot, 'opencode.jsonc');
  await mkdir(mcpRoot, { recursive: true });
  await writeFile(original, '{}');
  await configureRelayClient(options);
  const before = await readFile(original), state = `${original}.relay-owned.json`;
  const ownership = await readFile(state);
  const saved = path.join(options.homeDir, 'saved-config.json');
  await copyFile(original, saved);
  let published = false;
  const outcome = await unconfigureRelayClient({ ...options, beforeWrite: async (_change, index) => {
    if (index !== 1) return;
    assert.equal(await readFile(original, 'utf8'), '{}');
    await copyFile(saved, preferred);
    published = true;
  } }).catch(error => error);
  assert.ok(published);
  assert.ok(configurationChanged(outcome), 'removal must refuse the newly preferred effective config');
  assert.equal(await relayEntryPointsAt(options), true);
  assert.deepEqual(await readFile(original), before);
  assert.deepEqual(await readFile(preferred), before);
  assert.deepEqual(await readFile(state), ownership);
});
