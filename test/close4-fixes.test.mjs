import './relay-local-state.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRelay } from '../engine/relay/store.mjs';
import { createRelayWakeController } from '../engine/relay/wake.mjs';
import { makeRelayMind } from './relay-test-fixture.mjs';

for (const cap of ['maxHandoffs', 'maxDailyHandoffs']) {
  test(`403 the last receipt retries after reaching ${cap} without spending another handoff`, async t => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'close4-wake-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const mindPath = await makeRelayMind(directory);
    const hostname = 'RELAYTEST', client = 'claude', nativeSessionId = 'last-receipt';
    const relay = await createRelay({ mindPath, hostname, client, sessionId: nativeSessionId });
    const { unitId } = await relay.register({ unit: 'overseer', nativeSessionId, client });
    const binding = { unit: 'overseer', unitId, machine: hostname, client, nativeSessionId };
    let tick, waiting = Promise.withResolvers();
    const clock = {
      now: Date.now,
      sleep: (_ms, signal) => new Promise(resolve => {
        tick = () => { signal.removeEventListener('abort', tick); resolve(); };
        signal.addEventListener('abort', tick, { once: true });
        waiting.resolve();
      }),
    };
    const pointer = { deliveryId: randomUUID(), messageId: randomUUID(), text: 'First handoff.' };
    const other = { deliveryId: randomUUID(), messageId: randomUUID(), text: 'Next handoff.' };
    const submissions = [], receipts = [];
    const wake = await createRelayWakeController({ mindPath, hostname, clock,
      sink: async delivery => { submissions.push(delivery.text); return { status: 'submitted' }; } });
    try {
      await wake.enable({ ...binding, [cap]: 1 });
      const actor = { actorId: 'builder-1', role: 'builder', runId: randomUUID(), sessionId: 'one', hostSessionId: 'one' };
      await wake.maintainActor(binding, actor, {
        verify: async () => true,
        inbox: async () => [pointer, other],
        acknowledge: async (row, state) => {
          receipts.push([row.deliveryId, state]);
          if (receipts.length === 1) throw new Error('Receipt store busy');
        },
      });
      for (let i = 0; i < 2; i++) {
        await waiting.promise;
        waiting = Promise.withResolvers();
        tick();
      }
      await waiting.promise;
      assert.deepEqual(submissions, [pointer.text]);
      assert.deepEqual(receipts, Array(2).fill([pointer.deliveryId, 'submitted']));
    } finally { await wake.stopRunActors(); }
  });
}
