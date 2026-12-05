import './relay-local-state.mjs';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createRoster, headAuthorized, headDigest, nextRoster, saveRoster, signHead, signerOf } from '../engine/relan/roster.mjs';
import { openMemberIdentity } from '../engine/relan/rekey.mjs';
import { hashBytes } from '../engine/service/identity.mjs';
import { stubAclRunner } from '../engine/service/security.mjs';
import { applyPack } from '../engine/sync/apply.mjs';
import { encodePack, packFileName } from '../engine/sync/pack.mjs';
import { openSync } from '../engine/sync/store.mjs';
import { openOrigin, publishPack, readHead } from '../engine/sync/origin.mjs';
import { createRelayWakePersistence } from '../engine/relay/store.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

function identity() {
  const signer = signerOf(randomBytes(32));
  return { public: randomBytes(32).toString('base64url'), signPublic: signer.public, sign: signer.sign };
}

test('an admitted machine publishes a verifiable head directly to its folder origin', async t => {
  const world = await makeCoreFixture();
  t.after(() => dispose(world));
  const privateState = { localDirectory: world.paths.localDirectory, store: world.store };
  const member = await openMemberIdentity(privateState);
  const roster = createRoster({ relanId: randomUUID(), machine: world.machine, identity: member, legacy: false });
  await saveRoster(privateState, roster);
  const paths = { ...world.paths, origin: path.join(world.root, 'origin') };
  const origin = openOrigin({ paths, store: world.store, machine: world.machine });
  for (const sequence of [1, 2]) {
    await publishPack(origin, encodePack({ machine: world.machine, sequence, changes: [] }));
    const head = await readHead(origin, world.machine);
    assert.equal(head.sequence, sequence);
    assert.equal(headAuthorized(head, roster), true);
  }
  const key = hashBytes(Buffer.from('member policy'));
  const policy = { kind: 'relay-wake-policy', version: 1, key, enabled: false, binding: { machine: world.machine } };
  const relay = await createRelayWakePersistence({ mindPath: paths.mind, hostname: world.machine,
    localDirectory: paths.localDirectory, aclRunner: world.store.aclRunner });
  await relay.write('policies', key, policy);
  assert.deepEqual(await relay.read('policies', key), policy);
  const stored = JSON.parse(await readFile(path.join(paths.mind, 'user', 'relay', 'wake', 'policies', key + '.json')));
  assert.equal(stored.kind, policy.kind);
  assert.equal(stored.relayAuthor.machine, world.machine);
});

test('origin imports the exact retained pack and refuses the next offline publication', async t => {
  const world = await makeCoreFixture();
  t.after(() => dispose(world));
  const host = identity(), owner = identity(), machine = 'WRITER';
  const signer = { public: host.signPublic, sign: host.sign };
  const first = createRoster({ relanId: randomUUID(), machine: world.machine, identity: host, legacy: false });
  const admitted = nextRoster(first, { members: [...first.members, { machine, key: owner.public, sign: owner.signPublic }] }, signer);
  const key = hashBytes(Buffer.from('historical policy'));
  const target = { kind: 'mind', path: `user/relay/wake/policies/${key}.json` };
  const oldPolicy = { kind: 'relay-wake-policy', version: 1, key, enabled: false };
  const original = JSON.stringify(oldPolicy);
  const at = new Date(world.clock.now).toISOString();
  const packets = [original, JSON.stringify({ ...oldPolicy, enabled: true })].map((content, index) => {
    const raw = Buffer.from(content), hash = hashBytes(raw);
    const change = { format: 'hivem1nd-change-v1', machine, id: randomUUID(), at, operation: 'put', target,
      hash, size: raw.length, baseHash: index ? hashBytes(Buffer.from(original)) : null, messageId: null, transactionId: null };
    return encodePack({ machine, sequence: index + 1, changes: [change], objects: [{ hash, raw }] });
  });
  const entries = packets.map((bytes, index) => ({ sequence: index + 1, file: packFileName(index + 1), bytes: bytes.length, hash: hashBytes(bytes) }));
  const heads = entries.map((_, index) => signHead({ format: 'hivem1nd-head-v1', machine, updatedAt: at, sequence: index + 1, packs: entries.slice(0, index + 1) },
    { relanId: first.relanId, identity: owner }));
  const removed = nextRoster(admitted, { members: first.members, removed: [{ ...admitted.members.find(item => item.machine === machine),
    at, rotation: 1, sequence: 1, digest: headDigest(heads[0]) }] }, signer);
  const privateState = { localDirectory: world.paths.localDirectory, aclRunner: stubAclRunner() };
  await saveRoster(privateState, admitted);
  const sync = openSync({ paths: world.paths, store: world.store, now: () => world.clock.now });
  await mkdir(path.dirname(path.join(world.paths.mind, target.path)), { recursive: true });
  const apply = index => applyPack(sync, packets[index], { provider: { readHead: async () => heads[index] } });
  assert.equal((await apply(1)).status, 'pending');
  await saveRoster(privateState, removed);
  assert.equal((await apply(0)).status, 'applied');
  assert.equal((await apply(1)).status, 'refused');
  assert.equal(await readFile(path.join(world.paths.mind, target.path), 'utf8'), original);
  const relay = await createRelayWakePersistence({ mindPath: world.paths.mind, hostname: world.machine, ...privateState });
  assert.deepEqual(await relay.read('policies', key), oldPolicy);
});
