import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { hashBytes } from '../engine/service/identity.mjs';
import { openOrigin } from '../engine/sync/origin.mjs';
import { encodePack, packFileName } from '../engine/sync/pack.mjs';
import { openFolderTransport } from '../engine/sync/replicate.mjs';
import { createRelanKey, loadRelanKey, saveRelanKey } from '../engine/relan/keys.mjs';
import { createRelan } from '../engine/relan/runtime.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

const TIMERS = { initialMs: 300, announceMs: 60, hostLossMs: 1500, tickMs: 25, retryMs: 100, joinPollMs: 60 };

async function eventually(check, message, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.fail(message);
}

async function freePorts(count, type) {
  const found = [];
  for (let index = 0; index < count; index += 1) {
    if (type === 'udp') {
      const socket = createSocket('udp4');
      await new Promise(resolve => socket.bind(0, '127.0.0.1', resolve));
      found.push(socket.address().port);
      await new Promise(resolve => socket.close(resolve));
    } else {
      const server = createServer();
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      found.push(server.address().port);
      await new Promise(resolve => server.close(resolve));
    }
  }
  return found;
}

// A machine keeps its folders across restarts; each start is a new service process over the same folders.
async function machineOf(t, name, { discovery, peer = null, port = 0, key = null, runtimes }) {
  const fixture = await makeCoreFixture({ machine: name });
  const keyOptions = { localDirectory: fixture.paths.localDirectory, store: fixture.store, aclRunner: fixture.store.aclRunner };
  if (key) await saveRelanKey(keyOptions, key);
  const origin = openOrigin({ store: fixture.store, paths: { ...fixture.paths, origin: path.join(fixture.root, 'mirror') }, machine: name });
  t.after(() => dispose(fixture));
  return { name, fixture, origin, keyOptions, load: () => loadRelanKey(keyOptions),
    checkpoint: async () => JSON.parse(await readFile(path.join(fixture.paths.localDirectory, 'relan-join.json'), 'utf8')).phase ?? null,
    checkpointText: () => readFile(path.join(fixture.paths.localDirectory, 'relan-join.json'), 'utf8').catch(() => null),
    async start(extra = {}) {
      const runtime = await createRelan({ origin, machine: name, addresses: ['127.0.0.1'], allowLoopback: true, port, now: Date.now,
        discovery: { port: discovery, targets: peer ? [{ address: '127.0.0.1', port: peer }] : [] }, timers: TIMERS, ...extra });
      runtimes.push(runtime);
      return runtime;
    } };
}

async function network(t, { member = {}, joiner = {}, withKey = true, discoverable = true } = {}) {
  const runtimes = [];
  t.after(async () => { await Promise.all(runtimes.map(runtime => runtime.close())); });
  const [memberDiscovery, joinerDiscovery] = await freePorts(2, 'udp');
  const [memberPort] = await freePorts(1, 'tcp');
  const probe = await makeCoreFixture({ machine: 'KEYMAKER' });
  const material = withKey ? await createRelanKey({ localDirectory: probe.paths.localDirectory, store: probe.store }) : null;
  await dispose(probe);
  const first = await machineOf(t, member.name ?? 'MEMBER', { discovery: memberDiscovery, peer: discoverable ? joinerDiscovery : null, port: memberPort, key: material, runtimes });
  const second = await machineOf(t, joiner.name ?? 'SCOUT', { discovery: joinerDiscovery, peer: discoverable ? memberDiscovery : null, runtimes });
  return { member: first, joiner: second, material, memberPort, runtimes };
}

async function publishHistory(machine, runtime, text = 'canonical') {
  const bytes = encodePack({ machine: machine.name, sequence: 1, changes: [], objects: [], encryption: runtime.encryption(), keyProvider: runtime.keyProvider });
  const folder = openFolderTransport({ directory: machine.origin.paths.origin, store: machine.fixture.store, keyProvider: runtime.keyProvider });
  await folder.writePack(machine.name, 1, bytes);
  await folder.writeHead({ format: 'hivem1nd-head-v1', machine: machine.name, sequence: 1, updatedAt: new Date().toISOString(), // Compatibility: stored schemas and wire contracts retain their existing identifiers.
    packs: [{ sequence: 1, file: packFileName(1), hash: hashBytes(bytes), bytes: bytes.length }] });
  return { bytes, text };
}

const heads = (machine, runtime) => openFolderTransport({ directory: machine.origin.paths.origin, store: machine.fixture.store, keyProvider: runtime.keyProvider }).listHeads();

test('a fresh machine asks, waits and joins when the member approves: key, then history, then publication', async t => {
  const group = await network(t);
  const member = await group.member.start();
  const { bytes } = await publishHistory(group.member, member);
  const joiner = await group.joiner.start();
  assert.equal(joiner.status().paired, false);
  assert.equal(joiner.status().publishing, false);
  await eventually(() => joiner.status().entry.joinable.some(item => item.machine === 'MEMBER'), 'The member was not heard.');
  assert.equal(joiner.status().entry.joinable[0].relanId, group.material.relanId);
  await joiner.requestJoin();
  assert.equal(joiner.status().join.phase, 'waiting');
  assert.equal(joiner.status().join.network.relanId, group.material.relanId);
  assert.equal(joiner.status().join.target.machine, 'MEMBER');
  await eventually(() => member.status().enrollments.length === 1, 'The member did not show the request.');
  const [pending] = member.status().enrollments;
  assert.equal(pending.machine, 'SCOUT');
  assert.equal(pending.verification, joiner.status().join.verification);
  // Until the person answers the joining machine holds no key and no history.
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(await group.joiner.load(), null);
  assert.equal(joiner.status().paired, false);
  assert.deepEqual(await heads(group.joiner, member), []);
  assert.equal(await group.joiner.checkpoint(), 'waiting');
  await member.approveEnrollment({ id: pending.id, binding: pending.binding });
  await eventually(() => joiner.status().join?.phase === 'complete', 'The join did not complete.');
  assert.deepEqual(await group.joiner.load(), await group.member.load());
  assert.equal(joiner.status().paired, true);
  assert.equal(joiner.status().publishing, true);
  assert.equal(joiner.status().relanId, group.material.relanId);
  assert.deepEqual((await heads(group.joiner, joiner)).map(head => head.machine), ['MEMBER']);
  assert.deepEqual(await openFolderTransport({ directory: group.joiner.origin.paths.origin, store: group.joiner.fixture.store, keyProvider: joiner.keyProvider }).readPack('MEMBER', 1), bytes);
  assert.equal(member.status().enrollments.length, 0);
  const saved = await group.joiner.checkpointText();
  assert.equal(JSON.parse(saved).phase, 'complete');
  assert.equal(JSON.parse(saved).network.relanId, group.material.relanId);
  assert.equal(saved.includes('jPriv'), false, 'The exchange key stayed in the finished checkpoint.');
});

test('publication waits for the imported history, then starts', async t => {
  const group = await network(t);
  const member = await group.member.start();
  await publishHistory(group.member, member);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let reconciled = 0;
  const joiner = await group.joiner.start({ onReplicated: async () => { reconciled += 1; await gate; } });
  await joiner.requestJoin({ host: `127.0.0.1:${group.memberPort}` });
  await eventually(() => member.status().enrollments.length === 1, 'The member did not show the request.');
  const [pending] = member.status().enrollments;
  await member.approveEnrollment({ id: pending.id, binding: pending.binding });
  await eventually(() => reconciled > 0, 'The history was not imported.');
  assert.equal(joiner.status().paired, true);
  assert.equal(joiner.status().join.phase, 'importing');
  assert.equal(joiner.status().publishing, false, 'Publication started before the import finished.');
  release();
  await eventually(() => joiner.status().join?.phase === 'complete', 'The join did not complete.');
  assert.equal(joiner.status().publishing, true);
});

test('a restarted joining machine resumes its waiting request from the join checkpoint', async t => {
  const group = await network(t);
  const member = await group.member.start();
  const first = await group.joiner.start();
  await first.requestJoin({ host: `127.0.0.1:${group.memberPort}` });
  const verification = first.status().join.verification;
  await eventually(() => member.status().enrollments.length === 1, 'The member did not show the request.');
  await first.close();
  const resumed = await group.joiner.start();
  assert.equal(resumed.status().join.phase, 'waiting');
  assert.equal(resumed.status().join.verification, verification);
  assert.equal(resumed.status().publishing, false);
  const [pending] = member.status().enrollments;
  assert.equal(pending.verification, verification);
  await member.approveEnrollment({ id: pending.id, binding: pending.binding });
  await eventually(() => resumed.status().join?.phase === 'complete', 'The resumed join did not complete.');
  assert.deepEqual(await group.joiner.load(), await group.member.load());
});

test('a restarted member forgets the request, so the joining machine ends without a key', async t => {
  const group = await network(t);
  const member = await group.member.start();
  const joiner = await group.joiner.start();
  await joiner.requestJoin({ host: `127.0.0.1:${group.memberPort}` });
  await eventually(() => member.status().enrollments.length === 1, 'The member did not show the request.');
  await member.close();
  const restarted = await group.member.start();
  assert.deepEqual(restarted.status().enrollments, []);
  await eventually(() => joiner.status().join?.phase === 'expired', 'The joining machine kept waiting for a request the member forgot.');
  assert.equal(await group.joiner.load(), null);
  assert.equal(joiner.status().paired, false);
  assert.equal(joiner.status().join.error.code, 'enrollment_unknown');
  assert.equal(restarted.status().enrollments.length, 0);
});

test('decline and cancellation end the join without a key and keep the machine as it was', async t => {
  const group = await network(t);
  const member = await group.member.start();
  const joiner = await group.joiner.start();
  await joiner.requestJoin({ host: `127.0.0.1:${group.memberPort}` });
  await eventually(() => member.status().enrollments.length === 1, 'The member did not show the request.');
  await member.declineEnrollment({ id: member.status().enrollments[0].id });
  await eventually(() => joiner.status().join?.phase === 'declined', 'The decline did not reach the joining machine.');
  assert.equal(await group.joiner.load(), null);
  assert.equal(joiner.status().paired, false);
  assert.equal((await group.joiner.checkpointText()).includes('jPriv'), false, 'A declined request kept its exchange key.');
  // The person asks again and then cancels from the joining machine.
  await joiner.requestJoin({ host: `127.0.0.1:${group.memberPort}` });
  assert.equal(joiner.status().join.phase, 'waiting');
  await eventually(() => member.status().enrollments.length === 1, 'The member did not show the second request.');
  await joiner.cancelJoin();
  assert.equal(joiner.status().join, null);
  assert.equal(await group.joiner.checkpointText(), null);
  await eventually(() => member.status().enrollments.length === 0, 'The cancellation did not reach the member.');
  assert.equal(await group.joiner.load(), null);
  assert.deepEqual(await heads(group.joiner, member), []);
  // The member can also take a request back.
  await joiner.requestJoin({ host: `127.0.0.1:${group.memberPort}` });
  await eventually(() => member.status().enrollments.length === 1, 'The member did not show the third request.');
  await member.cancelEnrollment({ id: member.status().enrollments[0].id });
  await eventually(() => joiner.status().join?.phase === 'cancelled', 'The member cancellation did not reach the joining machine.');
  assert.equal(await group.joiner.load(), null);
});

test('an empty destination is required, and history of another network needs a fresh one', async t => {
  const group = await network(t);
  const member = await group.member.start();
  const joiner = await group.joiner.start();
  // History that is not the network's: a head of another machine under a key this network never had.
  const foreignKey = randomBytes(32);
  const folder = openFolderTransport({ directory: group.joiner.origin.paths.origin, store: group.joiner.fixture.store, keyProvider: id => id === 'foreign' ? foreignKey : null });
  const bytes = encodePack({ machine: 'OTHER', sequence: 1, changes: [], objects: [], encryption: { algorithm: 'aes-256-gcm', keyId: 'foreign' }, keyProvider: () => foreignKey });
  await folder.writePack('OTHER', 1, bytes);
  await folder.writeHead({ format: 'hivem1nd-head-v1', machine: 'OTHER', sequence: 1, updatedAt: new Date().toISOString(), // Compatibility: stored schemas and wire contracts retain their existing identifiers.
    packs: [{ sequence: 1, file: packFileName(1), hash: hashBytes(bytes), bytes: bytes.length }] });
  await assert.rejects(joiner.requestJoin({ host: `127.0.0.1:${group.memberPort}` }), { code: 'destination_not_empty', status: 409 });
  assert.equal(joiner.status().join, null);
  assert.equal(await group.joiner.checkpointText(), null);
  assert.deepEqual(member.status().enrollments, []);
  assert.equal(await group.joiner.load(), null);
});

test('a machine that belongs to another network cannot ask to join this one', async t => {
  const group = await network(t);
  const member = await group.member.start();
  await createRelanKey({ localDirectory: group.joiner.fixture.paths.localDirectory, store: group.joiner.fixture.store });
  const left = await group.joiner.start();
  await left.host();
  const other = await group.joiner.load();
  await assert.rejects(left.requestJoin({ host: `127.0.0.1:${group.memberPort}` }), { code: 'relan_history_conflict', status: 409 });
  await left.leave();
  await left.close();
  const joiner = await group.joiner.start();
  assert.equal(joiner.status().left, true);
  await assert.rejects(joiner.requestJoin({ host: `127.0.0.1:${group.memberPort}` }), { code: 'relan_history_conflict', status: 409 });
  assert.deepEqual(member.status().enrollments, []);
  assert.deepEqual(await group.joiner.load(), other);
});

test('an unapproved holder that left the same legacy network asks again and waits for approval', async t => {
  const group = await network(t, { withKey: true });
  const member = await group.member.start();
  await saveRelanKey(group.joiner.keyOptions, group.material);
  const first = await group.joiner.start();
  await first.leave();
  await first.close();
  const joiner = await group.joiner.start();
  assert.equal(joiner.status().left, true);
  await member.host();
  assert.deepEqual(member.status().roster.members, ['MEMBER'], 'the old shared key never admitted this machine');
  await joiner.requestJoin({ host: `127.0.0.1:${group.memberPort}` });
  await eventually(() => member.status().enrollments.length === 1, 'The member did not show the request.');
  assert.equal(member.status().enrollments[0].returning, true);
  assert.equal(joiner.status().left, true, 'the retained key alone does not rejoin the network');
  const [pending] = member.status().enrollments;
  await member.approveEnrollment({ id: pending.id, binding: pending.binding });
  await eventually(() => joiner.status().join?.phase === 'complete', 'The returning machine did not rejoin.');
  assert.equal(joiner.status().left, false);
});

test('a machine name already in the network is refused before anything is asked of the person', async t => {
  const group = await network(t, { joiner: { name: 'MEMBER' } });
  const member = await group.member.start();
  const joiner = await group.joiner.start();
  await assert.rejects(joiner.requestJoin({ host: `127.0.0.1:${group.memberPort}` }), { code: 'machine_name_taken', status: 409 });
  assert.equal(joiner.status().join, null);
  assert.equal(await group.joiner.checkpointText(), null);
  assert.deepEqual(member.status().enrollments, []);
});

test('the automatic key is held while a join is pending and until the person has chosen to create a network', async t => {
  // Before the choice: a lone machine waits for the person, however long it has been alone.
  let choice = 'undecided';
  const entry = { get: () => choice, set: async value => { choice = value; } };
  const alone = await network(t, { withKey: false });
  const waiting = await alone.joiner.start({ entry });
  await new Promise(resolve => setTimeout(resolve, TIMERS.initialMs * 4));
  assert.equal(waiting.status().paired, false);
  assert.equal(await alone.joiner.load(), null);
  assert.equal(waiting.status().entry.choice, 'undecided');
  assert.equal((await waiting.chooseEntry('create')).choice, 'create');
  assert.equal(waiting.status().paired, true);
  assert.equal(choice, 'create');
  assert.notEqual(await alone.joiner.load(), null);
  // While a join is pending: a request to a member that is not heard does not let the machine make its own network.
  const group = await network(t, { discoverable: false });
  const member = await group.member.start();
  const joiner = await group.joiner.start();
  await joiner.requestJoin({ host: `127.0.0.1:${group.memberPort}` });
  await new Promise(resolve => setTimeout(resolve, TIMERS.initialMs * 4));
  assert.equal(joiner.status().paired, false);
  assert.equal(await group.joiner.load(), null);
  await assert.rejects(joiner.showCode(), { code: 'join_pending' });
  await assert.rejects(joiner.host(), { code: 'join_pending' });
  assert.equal(member.status().enrollments.length, 1);
});

// B21e security: the code is a check of the member reached, never a key. A code join ends in a join ask the person approves.
test('the code pairing stays available beside the permission flow and releases the key only through an approved join ask', async t => {
  const group = await network(t);
  const member = await group.member.start();
  const joiner = await group.joiner.start();
  const grant = await member.showCode();
  assert.match(grant.code, /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/);
  await joiner.join(grant.code, { host: `127.0.0.1:${group.memberPort}` });
  assert.equal(joiner.status().paired, false, 'the code alone releases no key');
  assert.equal(joiner.status().join.phase, 'waiting');
  assert.equal(await group.joiner.load(), null);
  await eventually(() => member.status().enrollments.length === 1, 'the code join did not become a join ask');
  const ask = member.status().enrollments[0];
  assert.equal(ask.machine, 'SCOUT');
  assert.equal(ask.verification, joiner.status().join.verification);
  await member.approveEnrollment({ id: ask.id, binding: ask.binding });
  await eventually(() => joiner.status().paired, 'the approved join did not release the key');
  assert.deepEqual(await group.joiner.load(), await group.member.load());
});

test('an installation from scratch records that the person has not chosen yet, and the record is never rewritten over a choice', async t => {
  const { markNetworkUndecided, openNetworkSettings } = await import('../engine/service/network-settings.mjs');
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const directory = fixture.paths.localDirectory;
  const read = async () => JSON.parse(await readFile(path.join(directory, 'network.json'), 'utf8'));
  assert.equal(await markNetworkUndecided({ localDirectory: directory }), true);
  assert.deepEqual(await read(), { format: 'onem1nd-network-v1', entry: 'undecided' });
  assert.equal(await markNetworkUndecided({ localDirectory: directory }), false);
  const config = { origin: { kind: 'folder', path: path.join(fixture.root, 'mirror') } };
  const settings = await openNetworkSettings({ config, localDirectory: directory, store: fixture.store });
  assert.equal(settings.entry.get(), 'undecided');
  await settings.entry.set('create');
  assert.equal(await markNetworkUndecided({ localDirectory: directory }), false);
  assert.equal((await read()).entry, 'create');
  await assert.rejects(settings.entry.set('whatever'), { code: 'invalid_body' });
  // A machine that already holds a key, or a record written before the choice existed, keeps the automatic key.
  const keyed = await makeCoreFixture();
  t.after(() => dispose(keyed));
  await createRelanKey({ localDirectory: keyed.paths.localDirectory, store: keyed.store });
  assert.equal(await markNetworkUndecided({ localDirectory: keyed.paths.localDirectory }), false);
  const legacy = await openNetworkSettings({ config, localDirectory: keyed.paths.localDirectory, store: keyed.store });
  assert.equal(legacy.entry.get(), 'auto');
});

test('the setup of a fresh machine leaves the network undecided before the service starts', async t => {
  const { createSetupSession } = await import('../engine/setup.mjs');
  const { stubAclRunner } = await import('../engine/service/security.mjs');
  const { mkdir, mkdtemp, readdir, rm } = await import('node:fs/promises');
  const os = await import('node:os');
  const root = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-undecided-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const mindPath = path.join(root, 'mind'), homeDir = path.join(root, 'home');
  await mkdir(homeDir, { recursive: true });
  const options = { kitPath: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), mindPath, homeDir,
    cosmicPath: path.join(root, 'Cosmic'), hostname: 'TESTBOX', env: {}, language: 'en', aclRunner: stubAclRunner(), serviceSetup: true, serviceDryRun: false,
    serviceProtect: false, serviceRunner: async () => assert.fail('No logon registration'), serviceQuery: async () => assert.fail('No logon query'),
    serviceStart: async () => ({ viewerUrl: 'http://127.0.0.1:9/gui/viewer' }) };
  const session = await createSetupSession(options);
  await session.answer({});
  await session.answer({ mindPath });
  await session.answer({ confirm: true });
  assert.equal((await session.install()).completed, true);
  const found = (await readdir(path.join(root, 'Cosmic'), { recursive: true })).filter(name => path.basename(name) === 'network.json');
  assert.equal(found.length, 1);
  assert.deepEqual(JSON.parse(await readFile(path.join(root, 'Cosmic', found[0]), 'utf8')), { format: 'onem1nd-network-v1', entry: 'undecided' });
});
