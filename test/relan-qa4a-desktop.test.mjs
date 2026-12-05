import './relay-local-state.mjs';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRelanKey } from '../engine/relan/keys.mjs';
import { createChat, postChat } from '../engine/service/chats.mjs';
import { bootstrapConfig } from '../engine/service/install.mjs';
import { runConfiguredService, stopService } from '../engine/service/service.mjs';
import { readHead, readOriginPack } from '../engine/sync/origin.mjs';
import { decodePack } from '../engine/sync/pack.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

const FAST = { initialMs: 60, announceMs: 50, hostLossMs: 400, tickMs: 20, retryMs: 50, mediumMs: 100 };

async function eventually(check, message, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.fail(message);
}

function start(fixture) {
  return runConfiguredService({ platform: fixture.platform, mindPath: fixture.paths.mind, cosmicPath: fixture.paths.cosmic,
    hostname: fixture.machine, store: fixture.store, env: fixture.env, aclRunner: fixture.store.aclRunner, now: Date.now,
    userKey: randomUUID(), guardPort: 0, projects: [], clients: [], deferSync: false,
    relan: { autoKey: false, addresses: ['127.0.0.1'], port: 0, allowLoopback: true,
      discovery: { port: 0, targets: [] }, timers: FAST } });
}

// QA 4a probe 6c: desktop messages have no agent session registration on either machine.
test('QA4a desktop chat reaches another service over encrypted loopback LAN promptly without an agent registration', { timeout: 30000 }, async t => {
  const fixtures = [await makeCoreFixture({ machine: 'PROMPT-A' }), await makeCoreFixture({ machine: 'PROMPT-B' })];
  const handles = [];
  t.after(async () => {
    await Promise.all(handles.map(handle => stopService(handle, { force: true })));
    for (const fixture of fixtures) await dispose(fixture);
  });
  await createRelanKey({ localDirectory: fixtures[0].paths.localDirectory, store: fixtures[0].store });
  await mkdir(path.join(fixtures[0].paths.mind, 'user', 'state'), { recursive: true });
  await writeFile(path.join(fixtures[0].paths.mind, 'user', 'state', 'qa.md'),
    'unit: qa\nunit-id: root:qa\nrole: qa\nstate: out\nmachine: PROMPT-A\n\nQA fixture.\n');
  for (const fixture of fixtures) {
    const config = bootstrapConfig({ mindPath: fixture.paths.mind, machine: fixture.machine, stagingPath: fixture.paths.staging,
      origin: { kind: 'relan', path: path.join(fixture.root, 'mirror') } });
    await writeFile(fixture.paths.configFile, JSON.stringify(config));
  }
  const first = await start(fixtures[0]); handles.push(first);
  const second = await start(fixtures[1]); handles.push(second);
  await first.runtime.relan.host();
  await second.runtime.relan.addPeer(`127.0.0.1:${first.runtime.relan.status().discovery[0].port}`);
  await first.runtime.relan.addPeer(`127.0.0.1:${second.runtime.relan.status().discovery[0].port}`);
  const listener = first.runtime.relan.status().listeners[0];
  await second.runtime.relan.requestJoin({ host: `${listener.address}:${listener.port}` });
  await eventually(() => first.runtime.relan.status().enrollments.length === 1, 'The host did not show the join request.');
  const [pending] = first.runtime.relan.status().enrollments;
  assert.equal(pending.verification, second.runtime.relan.status().join.verification);
  await first.runtime.relan.approveEnrollment({ id: pending.id, binding: pending.binding });
  await eventually(() => second.runtime.relan.status().join?.phase === 'complete' && second.runtime.relan.status().lease?.state === 'current',
    'The approved desktop peer did not finish importing with a current lease.');
  await eventually(() => first.runtime.relan.status().members.length && second.runtime.relan.status().members.length,
    'The encrypted peers did not discover each other.');
  for (const fixture of fixtures) {
    assert.deepEqual(await readdir(path.join(fixture.paths.mind, 'user', 'relay', 'registrations')).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    }), []);
  }
  const runtime = first.runtime;
  const context = { store: fixtures[0].store, paths: runtime.paths, now: Date.now, ledger: runtime.ledger,
    pulse: runtime.pulse, sync: runtime.sync, principal: { stableId: 'desktop', audience: 'desktop', unitId: 'root:master' } };
  const { chat } = await createChat(context, { members: ['root:qa'] });
  const committedAt = Date.now();
  const posted = await postChat(context, chat.id, { body: 'QA prompt delivery' });
  let carried;
  await eventually(async () => {
    const head = await readHead(second.runtime.origin, fixtures[0].machine);
    if (!head) return false;
    for (const entry of head.packs) {
      const packed = await readOriginPack(second.runtime.origin, fixtures[0].machine, entry.sequence);
      if (!packed) continue;
      const decoded = decodePack(packed, { keyProvider: second.runtime.relan.keyProvider });
      if ([...decoded.objects.values()].some(raw => raw.includes(Buffer.from('QA prompt delivery')))) {
        carried = { packed, sequence: entry.sequence };
        return true;
      }
    }
    return false;
  }, 'QA4A PROMPT_WIRE: message did not reach the encrypted peer mirror within two seconds', 2000);
  assert.throws(() => decodePack(carried.packed), { code: 'encryption_key_missing' });
  assert.equal(carried.packed.includes(Buffer.from('QA prompt delivery')), false);
  console.log(`QA4A PROMPT_WIRE encrypted=true elapsed_ms=${Date.now() - committedAt}`);
  const messagePath = path.join(fixtures[1].paths.mind, 'user', 'relay', 'chats', chat.id, `${posted.message.id}.md`);
  try {
    await eventually(async () => (await readFile(messagePath, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return '';
      throw error;
    })).includes('QA prompt delivery'),
    'QA4A PROMPT_DELIVERY: committed desktop chat did not reach the other member within two seconds', 2000);
  } catch (error) {
    const pendingPath = path.join(second.runtime.paths.localDirectory, 'received', 'pending', fixtures[0].machine, `${carried.sequence}.json`);
    const pending = JSON.parse(await readFile(pendingPath, 'utf8').catch(() => 'null'));
    console.log(`QA4A PROMPT_PENDING reason=${pending?.reason ?? 'none'}`);
    throw error;
  }
  console.log(`QA4A PROMPT_DELIVERY elapsed_ms=${Date.now() - committedAt}`);
});
