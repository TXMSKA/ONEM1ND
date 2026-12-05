import './relay-local-state.mjs';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs, { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { runCli } from '../cli/index.mjs';
import { clientConfigPaths, configureRelayClient, relayEntryPointsAt, unconfigureRelayClient } from '../engine/relay/config.mjs';
import { createRelay, createRelayWakePersistence } from '../engine/relay/store.mjs';
import { createRelayWakeController } from '../engine/relay/wake.mjs';
import { makeRelayMind } from './relay-test-fixture.mjs';

function steppedClock() {
  let now = Date.now();
  let resume;
  async function waitForPoll(ended) {
    const deadline = Date.now() + 5000;
    while (!resume && !ended() && Date.now() < deadline) await setTimeout(5);
    assert.ok(resume || ended(), 'the worker reached its next poll or ended');
  }
  return {
    now: () => now,
    sleep: (_ms, signal) => new Promise(resolve => {
      if (signal.aborted) { resolve(); return; }
      const wake = () => { resume = undefined; signal.removeEventListener('abort', wake); resolve(); };
      resume = wake;
      signal.addEventListener('abort', wake, { once: true });
    }),
    async step(ms, ended = () => false) {
      await waitForPoll(ended);
      if (!resume) return;
      now += ms;
      resume();
      await waitForPoll(ended);
    },
  };
}

async function fixtureDirectory() {
  return mkdtemp(path.join(os.tmpdir(), 'close2-relay-'));
}

async function wakeFixture(t, sink) {
  const directory = await fixtureDirectory();
  let wake;
  t.after(async () => {
    try { await wake?.stopAll(); }
    finally { await rm(directory, { recursive: true, force: true }); }
  });
  const mindPath = await makeRelayMind(directory);
  const hostname = 'RELAYTEST', nativeSessionId = 'close2-relay', client = 'claude';
  const relay = await createRelay({ mindPath, hostname, sessionId: nativeSessionId, client });
  const { unitId } = await relay.register({ unit: 'overseer', nativeSessionId, client });
  const binding = { unit: 'overseer', unitId, nativeSessionId, client, machine: hostname };
  const clock = steppedClock();
  wake = await createRelayWakeController({ mindPath, hostname, clock, sink, pollIntervalMs: 250 });
  const persistence = await createRelayWakePersistence({ mindPath, hostname });
  return { mindPath, binding, clock, wake, persistence };
}

test('189 every verified live actor run has its inbox polled', async t => {
  const submitted = [];
  const { binding, clock, wake } = await wakeFixture(t, async delivery => {
    submitted.push([delivery.binding.runId, delivery.binding.sessionId, delivery.messageIds]);
    return { status: 'submitted' };
  });
  const first = { actorId: 'builder-1', role: 'builder', runId: randomUUID(), sessionId: 'first', hostSessionId: 'first' };
  const second = { ...first, runId: randomUUID(), sessionId: 'second', hostSessionId: 'second' };
  const pointer = { deliveryId: randomUUID(), messageId: randomUUID(), text: 'A pending message.' };
  const polls = [0, 0], acknowledged = [];
  await wake.maintainActor(binding, first, {
    verify: async () => true,
    inbox: async () => { polls[0]++; return []; },
  });
  await wake.maintainActor(binding, second, {
    verify: async () => true,
    inbox: async () => { polls[1]++; return acknowledged.length ? [] : [pointer]; },
    acknowledge: async (row, state) => { acknowledged.push([row.deliveryId, state]); },
  });
  for (let poll = 0; poll < 3; poll++) await clock.step(250);
  assert.deepEqual(polls, [3, 3]);
  assert.deepEqual(submitted, [[second.runId, second.sessionId, [pointer.messageId]]]);
  assert.deepEqual(acknowledged, [[pointer.deliveryId, 'submitted']]);
});

test('190 a linked policy is refused while the worker keeps its lease', async t => {
  const { mindPath, binding, clock, wake, persistence } = await wakeFixture(t, async () => ({ status: 'submitted' }));
  await wake.enable(binding);
  const key = createHash('sha256').update(JSON.stringify([binding.unitId, binding.nativeSessionId, binding.client, binding.machine])).digest('hex');
  const file = path.join(mindPath, 'user', 'relay', 'wake', 'policies', key + '.json');
  const worker = wake.start(binding);
  let reason;
  worker.done.then(result => { reason = result.reason; });
  assert.equal((await worker.ready).ownsLease, true);
  await clock.step(250);
  const lease = await persistence.read('workers', key, true);
  const policy = await readFile(file);
  const { lstat, open } = fs;
  let linkChecks = 0, opens = 0;
  const statMock = t.mock.method(fs, 'lstat', async (target, ...args) => {
    if (target !== file) return lstat(target, ...args);
    linkChecks++;
    return { isSymbolicLink: () => true };
  });
  const openMock = t.mock.method(fs, 'open', async (target, ...args) => {
    if (target === file) opens++;
    return open(target, ...args);
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(persistence.read('policies', key, true), { code: 'UNSAFE_SYMLINK' });
    for (let poll = 0; poll < 4; poll++) await clock.step(5000, () => reason !== undefined);
    assert.ok(linkChecks > 1);
    assert.equal(opens, 0);
    assert.equal(reason, undefined);
    const current = await persistence.read('workers', key, true);
    assert.equal(current?.ownerId, lease.ownerId);
    assert.ok(current?.expiresAt > clock.now());
  } finally {
    statMock.mock.restore();
    openMock.mock.restore();
    syncBuiltinESMExports();
  }
  await clock.step(250, () => reason !== undefined);
  assert.equal(reason, undefined);
  assert.deepEqual(await readFile(file), policy);
});

async function configureOpenCode(t) {
  const homeDir = await fixtureDirectory();
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const options = { client: 'opencode', homeDir, mindPath: path.join(homeDir, 'mind'),
    kitPath: path.join(homeDir, 'kit'), protectFile: async () => {} };
  await configureRelayClient(options);
  const file = clientConfigPaths(options).mcp;
  return { options, file, fallback: path.join(path.dirname(file), 'opencode.json') };
}

test('191 an active fallback created at commit blocks OpenCode removal', async t => {
  const { options, file, fallback } = await configureOpenCode(t);
  const before = await readFile(file);
  const ownership = `${file}.relay-owned.json`;
  const beforeOwnership = await readFile(ownership);
  let copied = false;
  const outcome = await unconfigureRelayClient({ ...options, beforeWrite: async (_change, index) => {
    if (index === 0) { await copyFile(file, fallback); copied = true; }
  } }).catch(error => error);
  assert.equal(copied, true);
  assert.equal(await relayEntryPointsAt(options), true);
  assert.equal(outcome.code, 'configuration_changed');
  assert.deepEqual(await readFile(file), before);
  assert.deepEqual(await readFile(fallback), before);
  assert.deepEqual(await readFile(ownership), beforeOwnership);
});

test('192 disappearance after OpenCode selection blocks removal with an active fallback', async t => {
  const { options, file, fallback } = await configureOpenCode(t);
  await copyFile(file, fallback);
  const before = await readFile(fallback);
  const { lstat } = fs;
  let removed = false;
  const statMock = t.mock.method(fs, 'lstat', async (target, ...args) => {
    if (target === file && !removed) { await rm(file); removed = true; }
    return lstat(target, ...args);
  });
  syncBuiltinESMExports();
  let outcome;
  try { outcome = await unconfigureRelayClient(options).catch(error => error); }
  finally { statMock.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(removed, true);
  assert.equal(await relayEntryPointsAt(options), true);
  assert.equal(outcome.code, 'configuration_changed');
  assert.deepEqual(await readFile(fallback), before);
});

test('207 CLI removal without a mind path refuses an active OpenCode fallback', async t => {
  const { options, file, fallback } = await configureOpenCode(t);
  const before = await readFile(file), ownership = await readFile(file + '.relay-owned.json');
  await copyFile(file, fallback);
  let stderr = '';
  const code = await runCli(['relay', 'unconfigure', '--client', 'opencode', '--home-dir', options.homeDir],
    { stdout: { write() {} }, stderr: { write(message) { stderr += message; } } });
  assert.equal(code, 1);
  assert.match(stderr, /configuration changed/i);
  assert.deepEqual(await readFile(file), before);
  assert.deepEqual(await readFile(fallback), before);
  assert.deepEqual(await readFile(file + '.relay-owned.json'), ownership);
});

for (const scoped of [true, false]) {
  test(`402 OpenCode removal ${scoped ? 'with' : 'without'} a mind path checks precedence without a sidecar`, async t => {
    const { options, file, fallback } = await configureOpenCode(t);
    const before = await readFile(file);
    await fs.rename(file, fallback);
    await rm(file + '.relay-owned.json');
    await assert.rejects(unconfigureRelayClient({ ...options, mindPath: scoped ? options.mindPath : undefined,
      beforeWrite: () => copyFile(fallback, file) }), { code: 'configuration_changed' });
    assert.deepEqual(await readFile(fallback), before);
    assert.deepEqual(await readFile(file), before);
    assert.equal(await relayEntryPointsAt(options), true);
  });
}

test('402 unscoped removal preserves a newly preferred configuration for another mind', async t => {
  const { options, file, fallback } = await configureOpenCode(t);
  await fs.rename(file, fallback);
  await rm(file + '.relay-owned.json');
  const other = { ...options, homeDir: path.join(options.homeDir, 'other-home'), mindPath: path.join(options.homeDir, 'other-mind') };
  await configureRelayClient(other);
  const otherConfig = clientConfigPaths(other).mcp;
  const before = await readFile(otherConfig);
  const result = await unconfigureRelayClient({ ...options, mindPath: undefined, beforeWrite: () => copyFile(otherConfig, file) });
  assert.deepEqual(result.changed, [fallback]);
  assert.equal(JSON.parse(await readFile(fallback, 'utf8')).mcp?.['onem1nd-relay'], undefined);
  assert.deepEqual(await readFile(file), before);
  assert.equal(await relayEntryPointsAt({ ...options, mindPath: other.mindPath }), true);
});
