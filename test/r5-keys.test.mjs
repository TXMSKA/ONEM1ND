import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import { createRelanKey, keyOf, loadRelanKey } from '../engine/relan/keys.mjs';
import { openMemberIdentity } from '../engine/relan/rekey.mjs';
import { createRoster, nextRoster, saveRoster } from '../engine/relan/roster.mjs';
import { createRelan } from '../engine/relan/runtime.mjs';
import { hashBytes } from '../engine/service/identity.mjs';
import { openOrigin } from '../engine/sync/origin.mjs';
import { decodePack, encodePack, packFileName } from '../engine/sync/pack.mjs';
import { openFolderTransport } from '../engine/sync/replicate.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

test('40 consecutive put-outs preserve the encrypted packs from all 40 retired keys', async t => {
  const machine = 'HOST';
  const fixture = await makeCoreFixture({ machine });
  const options = { localDirectory: fixture.paths.localDirectory, store: fixture.store };
  let runtime;
  t.after(async () => {
    try { await runtime?.close(); } finally { await dispose(fixture); }
  });
  const initial = await createRelanKey(options);
  const identity = await openMemberIdentity(options);
  const first = createRoster({ machine, relanId: initial.relanId, identity, legacy: false });
  const members = Array.from({ length: 40 }, (_, i) => ({
    machine: 'MEMBER-' + (i + 1), key: randomBytes(32).toString('base64url'), sign: randomBytes(32).toString('base64url'),
  }));
  await saveRoster(options, nextRoster(first, { members: [...first.members, ...members] }, { public: identity.signPublic, sign: identity.sign }));
  const origin = openOrigin({ store: fixture.store, paths: { ...fixture.paths, origin: path.join(fixture.root, 'mirror') }, machine });
  runtime = await createRelan({ origin, machine, interfaces: {} });
  const folder = openFolderTransport({ directory: origin.paths.origin, store: fixture.store, keyProvider: runtime.keyProvider });
  const packs = [];
  const entries = [];
  const used = new Set();
  for (const member of members) {
    const sequence = packs.length + 1;
    const raw = Buffer.from('History before removing ' + member.machine);
    const hash = hashBytes(raw);
    const encryption = runtime.encryption();
    assert.equal(encryption.algorithm, 'aes-256-gcm');
    assert.ok(!used.has(encryption.keyId), 'each put-out rotates the key');
    used.add(encryption.keyId);
    const change = { format: 'hivem1nd-change-v1', id: randomUUID(), at: new Date().toISOString(), machine,
      target: { kind: 'mind', path: 'user/history.md' }, operation: 'put', hash, size: raw.length,
      baseHash: null, messageId: null, transactionId: null };
    const bytes = encodePack({ machine, sequence, encryption, keyProvider: runtime.keyProvider, changes: [change], objects: [{ hash, raw }] });
    await folder.writePack(machine, sequence, bytes);
    entries.push({ sequence, file: packFileName(sequence), hash: hashBytes(bytes), bytes: bytes.length });
    await folder.writeHead({ format: 'hivem1nd-head-v1', machine, sequence, updatedAt: change.at, packs: entries });
    packs.push({ sequence, hash, raw });
    await assert.doesNotReject(() => runtime.putOut(member.machine), 'put-out ' + sequence);
    assert.equal(runtime.status().rotation, sequence);
  }
  const saved = await loadRelanKey(options);
  assert.equal(saved.rotation, 40);
  assert.ok(!used.has(saved.keyId));
  for (const { sequence, hash, raw } of packs) {
    const bytes = await folder.readPack(machine, sequence);
    const pack = decodePack(bytes, { machine, keyProvider: id => keyOf(saved, id) });
    assert.deepEqual(pack.objects.get(hash), raw);
  }
});
