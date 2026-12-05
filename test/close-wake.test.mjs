import './relay-local-state.mjs';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { createRelay, createRelayWakePersistence } from '../engine/relay/store.mjs';
import { createRelayWakeController } from '../engine/relay/wake.mjs';
import { makeRelayMind } from './relay-test-fixture.mjs';

const hostname = 'RELAYTEST';
const hash = values => createHash('sha256').update(JSON.stringify(values)).digest('hex');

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

async function fixture(t, sink = async () => ({ status: 'submitted' })) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-close-wake-'));
  let wake;
  t.after(async () => {
    try { await wake?.stopAll(); }
    finally { await rm(directory, { recursive: true, force: true }); }
  });
  const mind = await makeRelayMind(directory);
  const nativeSessionId = 'close-wake', client = 'claude';
  const relay = await createRelay({ mindPath: mind, hostname, sessionId: nativeSessionId, client });
  const { unitId } = await relay.register({ unit: 'overseer', nativeSessionId, client });
  const binding = { unit: 'overseer', unitId, nativeSessionId, client, machine: hostname };
  const clock = steppedClock();
  wake = await createRelayWakeController({ mindPath: mind, hostname, sink, clock, pollIntervalMs: 250 });
  const persistence = await createRelayWakePersistence({ mindPath: mind, hostname });
  return { mind, binding, clock, wake, persistence };
}

test('171 unreadable policy size and file type preserve the running lease', async t => {
  const outcomes = [];
  for (const problem of ['oversized', 'directory']) {
    const { mind, binding, clock, wake, persistence } = await fixture(t);
    await wake.enable(binding);
    const key = hash([binding.unitId, binding.nativeSessionId, binding.client, hostname]);
    const file = path.join(mind, 'user', 'relay', 'wake', 'policies', key + '.json');
    const worker = wake.start(binding);
    let reason;
    worker.done.then(result => { reason = result.reason; });
    assert.equal((await worker.ready).ownsLease, true);
    await clock.step(250);
    const policy = await readFile(file);
    const lease = await persistence.read('workers', key, true);
    await rm(file);
    if (problem === 'directory') await mkdir(file);
    else await writeFile(file, Buffer.alloc(1024 * 1024 + 1));
    try {
      for (let poll = 0; poll < 4; poll++) await clock.step(5000, () => reason !== undefined);
      const current = await persistence.read('workers', key, true);
      outcomes.push({ problem, reason, sameOwner: current?.ownerId === lease.ownerId, live: current?.expiresAt > clock.now() });
    } finally {
      await rm(file, { recursive: true, force: true });
      await writeFile(file, policy);
      await worker.stop();
    }
  }
  assert.deepEqual(outcomes, [
    { problem: 'oversized', reason: undefined, sameOwner: true, live: true },
    { problem: 'directory', reason: undefined, sameOwner: true, live: true },
  ]);
});

test('172 a surviving actor run keeps its own verifier, inbox and delivery', async t => {
  const submitted = [];
  const { binding, clock, wake, persistence } = await fixture(t, async delivery => {
    submitted.push([delivery.binding.runId, delivery.binding.sessionId, delivery.messageIds]);
    return { status: 'submitted' };
  });
  const closing = { actorId: 'builder-1', role: 'builder', runId: randomUUID(), sessionId: 'first', hostSessionId: 'first' };
  const surviving = { ...closing, runId: randomUUID(), sessionId: 'second', hostSessionId: 'second' };
  const pointer = { deliveryId: randomUUID(), messageId: randomUUID(), text: 'A pending message.' };
  let closed = false, checkedClosed = false, polls = 0;
  const acknowledged = [];
  await wake.maintainActor(binding, closing, {
    verify: async () => { checkedClosed = closed; return !closed; },
    inbox: async () => [],
  });
  await wake.maintainActor(binding, surviving, {
    verify: async () => true,
    inbox: async () => { polls++; return [pointer]; },
    acknowledge: async (row, state) => { acknowledged.push([row.deliveryId, state]); },
  });
  await wake.releaseRunLease(closing.runId);
  closed = true;
  const key = hash([surviving.actorId, surviving.role, binding.nativeSessionId, binding.client, hostname]);
  const { runs } = await persistence.read('run-policies', key, true);
  assert.deepEqual(Object.keys(runs), [surviving.runId]);
  await clock.step(250, () => checkedClosed);
  assert.equal(polls, 1, 'the surviving inbox is polled without another renewal');
  assert.equal(checkedClosed, false);
  assert.deepEqual(submitted, [[surviving.runId, surviving.sessionId, [pointer.messageId]]]);
  assert.deepEqual(acknowledged, [[pointer.deliveryId, 'submitted']]);
});
