import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { applyClientConfigChanges } from '../engine/relay/config.mjs';
import { createRelay, relayLocalStatePath } from '../engine/relay/store.mjs';
import { createRelayWakeController } from '../engine/relay/wake.mjs';
import { makeRelayMind } from './relay-test-fixture.mjs';

const fixtures = fileURLToPath(new URL('../.tmp/qa-candidate/sweep-tests/', import.meta.url));
const hostname = 'RELAYTEST';

async function fixture(t) {
  await fs.mkdir(fixtures, { recursive: true });
  const root = await fs.mkdtemp(path.join(fixtures, 'relay-'));
  const previous = process.env.RELAY_LOCAL_STATE_DIR;
  process.env.RELAY_LOCAL_STATE_DIR = path.join(root, 'local');
  t.after(async () => {
    if (previous === undefined) delete process.env.RELAY_LOCAL_STATE_DIR;
    else process.env.RELAY_LOCAL_STATE_DIR = previous;
    await fs.rm(root, { recursive: true, force: true });
  });
  const mind = await makeRelayMind(root);
  const register = async (nativeSessionId, fields = {}) => {
    const relay = await createRelay({ mindPath: mind, hostname, sessionId: nativeSessionId, client: 'claude' });
    const registration = await relay.register({ unit: 'overseer', nativeSessionId, ...fields });
    const binding = { unit: registration.unit, unitId: registration.unitId, nativeSessionId, client: 'claude', machine: hostname };
    return { relay, binding, registration };
  };
  const wake = () => createRelayWakeController({ mindPath: mind, hostname, sink: async () => ({ status: 'not_submitted' }) });
  return { root, mind, register, wake };
}

// Let an independent client finish its operation at one ordinary filesystem await.
async function duringAccess(method, selected, concurrent, operation) {
  const original = fs[method];
  let triggered = false;
  let result;
  fs[method] = async (...args) => {
    if (!triggered && args[0] === selected) {
      triggered = true;
      result = concurrent();
      await result;
    }
    return original(...args);
  };
  syncBuiltinESMExports();
  try {
    await operation();
    await result;
    assert.ok(triggered, 'the scheduled filesystem operation was reached');
  } finally {
    fs[method] = original;
    syncBuiltinESMExports();
  }
}

test('270 client settings retain an edit made during publication', async t => {
  const { root } = await fixture(t);
  const file = path.join(root, 'settings.json');
  const before = '{"theme":"light"}\n';
  const after = '{"theme":"light","relay":true}\n';
  const edit = '{"theme":"dark"}\n';
  await fs.writeFile(file, before);
  let edited = false;
  try {
    await applyClientConfigChanges([{ path: file, root, before, after }], {
      protectFile: async temporary => {
        if (/^settings\.json\.relay-[0-9a-f-]{36}\.tmp$/i.test(path.basename(temporary))) {
          await fs.writeFile(file, edit);
          edited = true;
        }
      },
    });
  } catch (error) { if (error.code !== 'configuration_changed') throw error; }
  assert.ok(edited);
  assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).theme, 'dark');
});

test('276 a resumed chat keeps its registration during retirement', async t => {
  const { mind, register, wake } = await fixture(t);
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: now - 24 * 3600_000 });
  const old = await register('quiet-chat');
  t.mock.timers.setTime(now);
  const controller = await wake();
  const retired = path.join(mind, 'user', 'relay', 'sessions', 'retired');
  await duringAccess('mkdir', retired,
    () => controller.enable(old.binding),
    () => register('new-chat'));
  const status = await controller.status(old.binding);
  assert.ok(status.enabled, 'the resumed chat saved its wake window');
  assert.ok(status.registered, 'the resumed chat still has its registration');
});

test('277 archiving a direct inbox message preserves the final write', async t => {
  const { mind, register } = await fixture(t);
  const { relay, registration } = await register('reader');
  const inbox = path.join(mind, 'user', 'inbox', 'overseer');
  await fs.mkdir(inbox, { recursive: true });
  const scoped = await createRelay({ mindPath: mind, hostname, scopeLock: true, pinnedRegistration: registration,
    commitFile: (destination, bytes) => fs.writeFile(destination, bytes, { flag: 'wx' }),
  });
  for (const [mode, reader] of [['hard link', relay], ['scoped commit', scoped]]) {
    const id = randomUUID();
    const name = '20261124-101000-LAPTOP-' + id + '.md';
    const source = path.join(inbox, name);
    const archive = path.join(mind, 'user', 'relay', 'archive', 'overseer', name);
    const prefix = [
      'id: ' + id, 'from: executor', 'to: overseer', 'machine: LAPTOP', 'timestamp: 2026-11-24T13:10:00.000Z',
      'date: 2026-11-24 10:10', 'priority: normal', 'subject: Handoff', 'thread-id: ' + id, 'reply-to:',
      'reply-requested: false', 'attachments: []', '', 'First line.',
    ].join('\n');
    const suffix = '\nFinal line.\n';
    // The documented /msg fallback writes directly, without Relay's body-bytes header.
    const writer = await fs.open(source, 'wx');
    try {
      await writer.writeFile(prefix);
      await duringAccess('unlink', source, async () => {
        await writer.writeFile(suffix);
        await writer.close();
      }, async () => {
        try { await reader.read({ ids: [id] }); }
        catch (error) { if (error.code !== 'ARCHIVE_COLLISION') throw error; }
      });
    } finally { await writer.close(); }
    const copies = await Promise.all([source, archive].map(file => fs.readFile(file, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    })));
    assert.ok(copies.includes(prefix + suffix), mode + ' must retain the complete message');
  }
});

test('280 an older registration leaves the newest chat enabled', async t => {
  const { register, wake } = await fixture(t);
  const first = await register('first-chat');
  const second = await register('second-chat');
  const controller = await wake();
  await controller.enable(second.binding);
  const [older] = await Promise.all([controller.takeOver(first.binding), controller.enable(second.binding)]);
  assert.equal(older, null);
  assert.ok((await controller.status(second.binding)).enabled);
  assert.equal((await controller.status(first.binding)).enabled, false);
});

test('281 lease migration retains a concurrent busy observation', async t => {
  const { mind, register, wake } = await fixture(t);
  const hostSessionId = 'same-conversation';
  const first = await register('first-coordinator', { hostSessionId });
  const controller = await wake();
  const lease = { runId: randomUUID(), role: 'coordinator', hostSessionId };
  await controller.enable(first.binding);
  await controller.renewRunLease(first.binding, lease);
  const { binding } = await register('resumed-coordinator', { hostSessionId });
  await controller.enable(binding);
  const client = await wake();
  const id = createHash('sha256').update(JSON.stringify([binding.unitId, binding.nativeSessionId, binding.client, binding.machine])).digest('hex');
  const local = relayLocalStatePath(await fs.realpath(mind));
  const auxiliary = path.join(local, 'wake', 'run-policies', id + '.json');
  let moved;
  await duringAccess('lstat', auxiliary,
    () => client.observeActivity(binding, { activity: 'busy' }),
    async () => { moved = await controller.renewRunLease(first.binding, lease); });
  assert.equal(moved.binding.nativeSessionId, binding.nativeSessionId);
  assert.equal((await client.status(binding)).activity.value, 'busy');
});
