import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { hashBytes } from '../engine/service/identity.mjs';
import { applyPack, validateOwner } from '../engine/sync/apply.mjs';
import { encodePack } from '../engine/sync/pack.mjs';
import { openSync } from '../engine/sync/store.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

const TARGET = { kind: 'mind', path: 'user/relay/chats/room/message.md' };
const desktopHeaders = { id: 'message', kind: 'message', 'from-id': 'root:master', machine: 'PUBLISHER' };

function packet(machine, author, file, at) {
  const bytes = Buffer.from(`id: ${randomUUID()}\nfrom: ${author}\nfrom-id: ${author}\nmachine: ${machine}\nkind: message\n\nA replicated message.\n`);
  const change = { format: 'hivem1nd-change-v1', id: randomUUID(), machine, at, target: { kind: 'mind', path: file },
    operation: 'put', hash: hashBytes(bytes), size: bytes.length, baseHash: null, messageId: null, transactionId: null };
  return { bytes, pack: encodePack({ machine, sequence: 1, changes: [change], objects: [{ hash: change.hash, raw: bytes }], transactions: [] }) };
}

test('desktop root:master messages from each publishing machine apply without an agent registration', async t => {
  const fixture = await makeCoreFixture({ machine: 'RECEIVER' });
  t.after(() => dispose(fixture));
  const sync = openSync({ store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now });
  for (const machine of ['DESKTOP-A', 'DESKTOP-B']) {
    const file = `user/relay/chats/room/${machine}.md`;
    const incoming = packet(machine, 'root:master', file, new Date(fixture.clock.now).toISOString());
    const result = await applyPack(sync, incoming.pack);
    assert.equal(result.status, 'applied', `${machine}: ${result.code ?? result.status}`);
    assert.deepEqual(await readFile(path.join(fixture.paths.mind, file)), incoming.bytes);
  }
});

test('desktop root:master messages require their explicit publishing machine and ordinary message kind', () => {
  assert.equal(validateOwner({ packMachine: 'PUBLISHER', target: TARGET, headers: desktopHeaders }).state, 'accept');
  for (const machine of ['OTHER', undefined]) {
    assert.throws(() => validateOwner({ packMachine: 'PUBLISHER', target: TARGET, headers: { ...desktopHeaders, machine } }),
      { code: 'invalid_record_owner' });
  }
  assert.deepEqual(validateOwner({ packMachine: 'PUBLISHER', target: TARGET, headers: { ...desktopHeaders, kind: 'notice' } }),
    { state: 'pending', missing: 'actor:root:master' });
  assert.deepEqual(validateOwner({ packMachine: 'PUBLISHER', target: { ...TARGET, kind: 'project', project: 'shop' }, headers: desktopHeaders }),
    { state: 'pending', missing: 'actor:root:master' });
});

test('unrelated agent authors retain unknown, registered and foreign ownership rules', async t => {
  const fixture = await makeCoreFixture({ machine: 'RECEIVER' });
  t.after(() => dispose(fixture));
  const sync = openSync({ store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now });
  const file = 'user/relay/chats/room/agent.md';
  const incoming = packet('PUBLISHER', 'root:qa', file, new Date(fixture.clock.now).toISOString());
  const pending = await applyPack(sync, incoming.pack);
  assert.equal(pending.status, 'pending');
  assert.equal(pending.code, 'owner_unavailable');
  assert.deepEqual(pending.missing, ['actor:root:qa']);
  await assert.rejects(readFile(path.join(fixture.paths.mind, file)), { code: 'ENOENT' });
  await assert.rejects(applyPack(sync, incoming.pack, { bindings: { actors: { 'root:qa': 'OTHER' } } }), { code: 'invalid_record_owner' });
  assert.equal((await applyPack(sync, incoming.pack, { bindings: { actors: { 'root:qa': 'PUBLISHER' } } })).status, 'applied');
  assert.deepEqual(await readFile(path.join(fixture.paths.mind, file)), incoming.bytes);
});

test('spoofed root:master headers cannot bypass structured record ownership or read receipt ownership', () => {
  const cases = [
    { format: 'hivem1nd-session-result-v1', requestId: 'request', bindings: { requests: { request: { targetMachine: 'OTHER' } } } },
    { format: 'hivem1nd-approval-result-v1', approvalId: 'approval', bindings: { approvals: { approval: { machine: 'OTHER' } } } },
    { format: 'hivem1nd-approval-answer-result-v1', approvalId: 'approval', bindings: { approvals: { approval: { machine: 'OTHER' } } } },
    { format: 'hivem1nd-grant-revocation-result-v1', requestId: 'request', bindings: { revocations: { request: { machine: 'OTHER' } } } },
    { format: 'hivem1nd-session-status-v1', sessionId: 'session', bindings: { sessions: { session: { machine: 'OTHER' } } } },
    { format: 'hivem1nd-service-v1', machine: 'OTHER' },
  ];
  for (const { bindings = {}, ...record } of cases) {
    assert.throws(() => validateOwner({ packMachine: 'PUBLISHER', target: TARGET, record, headers: desktopHeaders, bindings }),
      { code: 'invalid_record_owner' }, record.format);
  }
  const missing = validateOwner({ packMachine: 'PUBLISHER', target: TARGET,
    record: { format: 'hivem1nd-session-result-v1', requestId: 'unbound' }, headers: desktopHeaders });
  assert.deepEqual(missing, { state: 'pending', missing: 'request:unbound' });
  for (const file of ['user/gui/plans/plan.json', 'user/gui/runs/run.json', 'user/relay/chats/room/read/master/OTHER/receipt.json']) {
    assert.throws(() => validateOwner({ packMachine: 'PUBLISHER', target: { kind: 'mind', path: file },
      record: { unitId: 'root:master', machine: 'OTHER' }, headers: desktopHeaders }), { code: 'invalid_record_owner' }, file);
  }
});
