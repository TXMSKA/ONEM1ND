import './relay-local-state.mjs';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openMemberIdentity } from '../engine/relan/rekey.mjs';
import { createRoster, headAuthorized, headDigest, nextRoster, readmissionHistoryBytes, saveRoster, signHead, signerOf } from '../engine/relan/roster.mjs';
import { acceptedPolicy, hasMemberIdentity, recordPaths, sealRecord } from '../engine/relay/record-auth.mjs';
import { createRelay } from '../engine/relay/store.mjs';
import { servicePaths } from '../engine/service/paths.mjs';
import { openRelayOperations, serviceMind } from '../engine/service/client.mjs';
import { adoptWake } from '../engine/service/service.mjs';
import { canonicalJson, hashBytes } from '../engine/service/identity.mjs';
import { applyPack } from '../engine/sync/apply.mjs';
import { adoptLegacyHead, openOrigin, publishPack, readHead } from '../engine/sync/origin.mjs';
import { encodePack, packFileName } from '../engine/sync/pack.mjs';
import { openSync } from '../engine/sync/store.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';
import { makeRelayMind } from './relay-test-fixture.mjs';

test('a Windows worker with a minimal environment finds the standard machine record directory', { skip: process.platform !== 'win32' }, t => {
  const home = path.resolve(os.tmpdir(), 'worker-profile');
  t.mock.method(os, 'homedir', () => home);
  const previous = process.env.LOCALAPPDATA;
  delete process.env.LOCALAPPDATA;
  t.after(() => { if (previous !== undefined) process.env.LOCALAPPDATA = previous; });
  const mind = path.join(home, 'mind');
  const expected = servicePaths({ mindPath: mind, machine: 'WORKER', platform: 'win32', home,
    env: { LOCALAPPDATA: path.join(home, 'AppData', 'Local') } });
  assert.equal(recordPaths(mind, 'WORKER').localDirectory, expected.localDirectory);
});

test('410 a persisted removal sighting fences folder policies and accepts only its exact origin head', async t => {
  const receiver = await makeCoreFixture({ machine: 'HOST' });
  const writer = await makeCoreFixture({ machine: 'WRITER' });
  t.after(async () => { await dispose(receiver); await dispose(writer); });
  const local = f => ({ localDirectory: f.paths.localDirectory, store: f.store });
  const host = await openMemberIdentity(local(receiver));
  const author = await openMemberIdentity(local(writer));
  const signer = id => ({ public: id.signPublic, sign: id.sign });
  const proposer = signerOf(randomBytes(32));
  const original = createRoster({ relanId: randomUUID(), machine: receiver.machine, identity: host, legacy: false });
  const member = { machine: writer.machine, key: author.public, sign: author.signPublic };
  const held = nextRoster(original, { members: [...original.members, member,
    { machine: 'PEER', key: randomBytes(32).toString('base64url'), sign: proposer.public }] }, signer(host));
  await saveRoster(local(receiver), held);
  await saveRoster(local(writer), held);
  const at = new Date().toISOString();
  const key = hashBytes(Buffer.from('policy'));
  const policy = { kind: 'relay-wake-policy', key, version: 1, enabled: false };
  const wire = await sealRecord(writer.paths, 'policies', key, policy, writer.store.aclRunner);
  assert.deepEqual(acceptedPolicy(receiver.paths, key, wire), policy);
  const pack = encodePack({ machine: writer.machine, sequence: 1, changes: [] });
  const head = signHead({ format: 'hivem1nd-head-v1', machine: writer.machine, sequence: 1, updatedAt: at,
    packs: [{ file: packFileName(1), sequence: 1, bytes: pack.length, hash: hashBytes(pack) }] }, { relanId: held.relanId, identity: author });
  const taken = nextRoster(held, { host: 'PEER', hostKey: proposer.public, takeover: { from: receiver.machine, base: held.version } }, proposer);
  const removed = { ...member, sequence: 1, digest: headDigest(head), rotation: 1, at };
  const offer = nextRoster(taken, { members: taken.members.filter(item => item.machine !== writer.machine), removed: [removed] }, proposer);
  const names = [{ ...removed, base: held.version }];
  const timestamp = Date.now();
  const heads = [[writer.machine, 1]];
  const format = 'onem1nd-relan-sighting-v3';
  const saved = { format, offer, offers: [{ offer, state: 'rejected', at: timestamp, names }], at: timestamp, heads };
  const signature = host.sign(Buffer.from(canonicalJson([format, receiver.machine, [[offer.signature, 'rejected', timestamp, names]], heads, timestamp])));
  await writeFile(path.join(receiver.paths.localDirectory, 'relan-sighting.json'), JSON.stringify({ ...saved, signature }));
  assert.equal(acceptedPolicy(receiver.paths, key, wire), null);
  const sync = openSync({ paths: receiver.paths, store: receiver.store });
  const read = remote => applyPack(sync, pack, { provider: { readHead: async () => remote } });
  const later = signHead({ ...head, updatedAt: new Date(Date.parse(at) + 1000).toISOString() }, { relanId: held.relanId, identity: author });
  assert.equal((await read(later)).status, 'refused');
  assert.equal((await read(head)).status, 'applied');
  await writeFile(path.join(receiver.paths.localDirectory, 'relan-sighting.json'), JSON.stringify({ offer }));
  assert.equal(acceptedPolicy(receiver.paths, key, wire), null);
});

test('410 an offline Relay signs its first policy and keeps the raw bytes and offline route until migration', async t => {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const mindPath = await makeRelayMind(fixture.root);
  const options = { mindPath, hostname: fixture.machine, client: 'codex', env: fixture.env, home: fixture.home,
    platform: process.platform, cosmicPath: fixture.paths.cosmic, aclRunner: fixture.store.aclRunner };
  const paths = servicePaths({ ...options, machine: fixture.machine });
  const key = hashBytes(Buffer.from('offline consent'));
  const policy = { kind: 'relay-wake-policy', version: 1, key, enabled: false };
  const relay = await openRelayOperations(options);
  assert.equal(hasMemberIdentity(paths), false);
  await relay.wakePersistence.write('policies', key, policy);
  assert.equal(hasMemberIdentity(paths), true);
  const raw = await readFile(path.join(mindPath, 'user', 'relay', 'wake', 'policies', key + '.json'), 'utf8');
  assert.equal(raw, JSON.stringify(policy) + '\n');
  assert.equal(await serviceMind(options), false);
  const reopened = await openRelayOperations(options);
  assert.deepEqual(await reopened.wakePersistence.read('policies', key), policy);
  const identity = await openMemberIdentity({ localDirectory: paths.localDirectory, aclRunner: options.aclRunner });
  const roster = createRoster({ machine: paths.machine, identity, relanId: randomUUID(), legacy: false });
  // A recipient with only the shared folder and its private roster has no writer receipt.
  const viewer = { ...paths, localDirectory: fixture.paths.localDirectory };
  await saveRoster({ localDirectory: viewer.localDirectory, store: fixture.store }, roster);
  assert.deepEqual(acceptedPolicy(viewer, key, JSON.parse(raw)), policy);
  assert.equal(acceptedPolicy(viewer, key, { ...policy, enabled: true }), null);
  const replacement = { ...policy, generation: randomUUID() };
  await reopened.wakePersistence.write('policies', key, replacement);
  assert.deepEqual(acceptedPolicy(viewer, key, policy), policy);
  assert.deepEqual(acceptedPolicy(viewer, key, replacement), replacement);
  await writeFile(paths.configFile, '{partial');
  assert.equal(await serviceMind(options), true);
});

test('the native wake controller verifies its signer with the same ACL provider as registration', { skip: process.platform !== 'win32' }, async t => {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const { store, machine } = fixture;
  const paths = { ...fixture.paths, mind: await makeRelayMind(fixture.root) };
  const context = { paths, store, now: Date.now };
  const identity = await openMemberIdentity({ localDirectory: paths.localDirectory, store });
  await saveRoster({ localDirectory: paths.localDirectory, store }, createRoster({ machine, relanId: randomUUID(), identity, legacy: false }));
  const relay = await createRelay({ mindPath: paths.mind, localDirectory: paths.localDirectory, aclRunner: store.aclRunner, hostname: machine, client: 'codex' });
  await relay.register({ unit: 'overseer', nativeSessionId: 'owned' });
  const { controller } = await adoptWake(context, {});
  t.after(() => controller.close());
  store.aclRunner.calls.length = 0;
  await controller.wake.enable({ machine, unit: 'overseer', client: 'codex', nativeSessionId: 'owned' });
  assert.ok(store.aclRunner.calls.some(call => call.op === 'check' && path.basename(call.target) === 'relan-member.json'));
});

test('410 a legacy first commit still proves its prefix after an independent second publication and restart', async t => {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const { paths, store, machine } = fixture;
  const open = () => openOrigin({ paths: { ...paths, origin: path.join(fixture.root, 'origin') }, store, machine });
  const origin = open();
  await publishPack(origin, encodePack({ machine, sequence: 1, changes: [] }));
  const file = path.join(paths.localDirectory, 'outgoing', 'publication.json');
  const legacy = JSON.parse(await readFile(file));
  delete legacy.headDigest;
  await writeFile(file, JSON.stringify(legacy));
  const second = encodePack({ machine, sequence: 2, changes: [] });
  origin.fault = 'before-head';
  await assert.rejects(publishPack(origin, second), { code: 'injected_crash' });
  await publishPack(open(), second);
  const identity = await openMemberIdentity({ localDirectory: paths.localDirectory, store });
  const roster = createRoster({ machine, relanId: randomUUID(), identity, legacy: false });
  await saveRoster({ localDirectory: paths.localDirectory, store }, roster);
  const historyProof = identity.sign(readmissionHistoryBytes(roster, machine, null));
  await adoptLegacyHead(open(), roster, identity, { historyProof });
  assert.equal(headAuthorized(await readHead(origin, machine), roster), true);
});
