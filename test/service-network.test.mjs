import './relay-local-state.mjs';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { Server } from 'node:net';
import path from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bootstrapConfig } from '../engine/service/install.mjs';
import { createRelanKey, loadRelanKey, saveRelanKey } from '../engine/relan/keys.mjs';
import { createChat, postChat, postMailbox } from '../engine/service/chats.mjs';
import { hashBytes } from '../engine/service/identity.mjs';
import { normalizeNetworkSettings, openNetworkSettings } from '../engine/service/network-settings.mjs';
import { runConfiguredService, startService, stopService } from '../engine/service/service.mjs';
import { openLedger } from '../engine/sync/limits.mjs';
import { readHead, readOriginPack } from '../engine/sync/origin.mjs';
import { decodePack, encodePack, packFileName } from '../engine/sync/pack.mjs';
import { listStaged, stageTransaction } from '../engine/sync/store.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

const FAST = { initialMs: 60, announceMs: 50, hostLossMs: 400, tickMs: 20, retryMs: 50, mediumMs: 100 };
const LOOPBACK_OFF = () => [];

async function eventually(check, message, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.fail(message);
}

async function writeConfig(fixture, config) {
  await mkdir(fixture.paths.localDirectory, { recursive: true });
  await writeFile(fixture.paths.configFile, JSON.stringify(bootstrapConfig({
    mindPath: fixture.paths.mind, machine: fixture.machine, stagingPath: fixture.paths.staging, ...config })));
}

function start(fixture, relan = {}, extra = {}) {
  return runConfiguredService({ platform: fixture.platform, mindPath: fixture.paths.mind, cosmicPath: fixture.paths.cosmic,
    hostname: fixture.machine, store: fixture.store, env: fixture.env, aclRunner: fixture.store.aclRunner, now: Date.now,
    userKey: randomUUID(), guardPort: 0, projects: [], clients: [], deferSync: false,
    relan: { addresses: LOOPBACK_OFF, port: 0, allowLoopback: true, discovery: { port: 0, targets: [] }, timers: FAST, ...relan }, ...extra });
}

async function stage(runtime, name, text) {
  const changes = await stageTransaction(runtime.sync, [{ target: { kind: 'mind', path: `user/${name}.txt` }, bytes: Buffer.from(text) }]);
  return changes.map(change => change.id);
}

async function listFiles(directory) {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries.filter(entry => entry.isFile()).map(entry => path.join(entry.parentPath ?? entry.path, entry.name));
}

function historyPack(machine, sequence, name, at) {
  const bytes = Buffer.from(`legacy ${name}`);
  const change = { format: 'hivem1nd-change-v1', id: randomUUID(), machine, at, target: { kind: 'mind', path: `user/${name}.txt` },
    operation: 'put', hash: hashBytes(bytes), size: bytes.length, baseHash: null, messageId: null, transactionId: null };
  return encodePack({ machine, sequence, changes: [change], objects: [{ hash: hashBytes(bytes), raw: bytes }], transactions: [] });
}

async function writeHistory(folder, machine, bytes) {
  const directory = path.join(folder, 'machines', machine);
  await mkdir(path.join(directory, 'packs'), { recursive: true });
  await writeFile(path.join(directory, 'packs', packFileName(1)), bytes);
  await writeFile(path.join(directory, 'head.json'), JSON.stringify({ format: 'hivem1nd-head-v1', machine, sequence: 1,
    updatedAt: '2026-10-10T12:00:00.000Z', packs: [{ sequence: 1, file: packFileName(1), hash: hashBytes(bytes), bytes: bytes.length }] }));
}

test('legacy folder, relan and relay-plus origins normalize to one mirror, one network identity and an optional chosen folder', () => {
  const mirror = path.resolve(path.sep, 'c', 'Cosmic', 'onem1nd-origin', 'k1');
  const chosen = path.resolve(path.sep, 'shared', 'OneDrive', 'mind');
  for (const kind of ['folder', 'onedrive', 'relan', 'relay-plus']) {
    const settings = normalizeNetworkSettings({ origin: { kind, path: chosen } });
    assert.deepEqual({ kind: settings.kind, mirror: settings.mirror, medium: settings.medium, alwaysOn: settings.alwaysOn }, { kind, mirror: chosen, medium: null, alwaysOn: true }, kind);
    assert.equal(settings.legacy, kind === 'folder' || kind === 'onedrive');
  }
  const plus = normalizeNetworkSettings({ origin: { kind: 'relay-plus', path: mirror }, relayPlus: { mindId: 'known' } });
  assert.deepEqual({ enabled: plus.relayPlus.enabled, mindId: plus.configuredMindId }, { enabled: true, mindId: 'known' });
  assert.equal(normalizeNetworkSettings({ origin: { kind: 'relan', path: mirror } }).relayPlus.enabled, false);
  const explicit = normalizeNetworkSettings({ origin: { kind: 'relan', path: mirror }, medium: { kind: 'folder', path: chosen } });
  assert.deepEqual({ mirror: explicit.mirror, medium: explicit.medium }, { mirror, medium: chosen });
  for (const medium of [mirror, path.join(mirror, 'inside'), path.dirname(mirror)]) {
    assert.equal(normalizeNetworkSettings({ origin: { kind: 'relan', path: mirror }, medium: { kind: 'folder', path: medium } }).medium, null);
  }
  assert.throws(() => normalizeNetworkSettings({ origin: { kind: 'quantum', path: mirror } }), { code: 'invalid_body' });
});

test('a legacy folder configuration keeps its mirror and history in place and continues them under the network key', async t => {
  const fixture = await makeCoreFixture();
  let handle;
  t.after(async () => { if (handle) await stopService(handle, { force: true }); await dispose(fixture); });
  const shared = path.join(fixture.root, 'shared-folder');
  const at = new Date().toISOString();
  const own = historyPack(fixture.machine, 1, 'own-before', at);
  await writeHistory(shared, fixture.machine, own);
  await writeHistory(shared, 'SCOUT', historyPack('SCOUT', 1, 'scout-before', at));
  await writeConfig(fixture, { origin: { kind: 'folder', path: shared } });
  const configBefore = await readFile(fixture.paths.configFile, 'utf8');
  handle = await start(fixture);
  const runtime = handle.runtime;
  assert.equal(runtime.paths.origin, shared);
  await eventually(async () => (await readFile(path.join(fixture.paths.mind, 'user', 'scout-before.txt'), 'utf8').catch(() => null)) === 'legacy scout-before',
    'The history of the folder did not reach the mind.');
  assert.equal(JSON.parse(await readFile(path.join(fixture.paths.localDirectory, 'network.json'), 'utf8')).legacyKind, 'folder');
  assert.equal(await readFile(fixture.paths.configFile, 'utf8'), configBefore, 'the configuration is what the person wrote');
  await eventually(() => runtime.relan.status().paired, 'The service did not make its own network key.');
  const ids = await stage(runtime, 'after-legacy', 'after legacy');
  await runtime.pulse.changed(ids);
  assert.equal((await runtime.pulse.flush()).published, true);
  const head = JSON.parse(await readFile(path.join(shared, 'machines', fixture.machine, 'head.json'), 'utf8'));
  assert.ok(head.sequence >= 2, 'the sequences continue');
  assert.equal(head.packs[0].hash, hashBytes(own), 'the first pack keeps its bytes: nothing is rekeyed or rewritten');
  let found = false;
  for (const entry of head.packs.slice(1)) {
    const pack = await readFile(path.join(shared, 'machines', fixture.machine, 'packs', packFileName(entry.sequence)));
    assert.equal(pack.includes(Buffer.from('after legacy')), false, 'the folder never receives plaintext again');
    assert.throws(() => decodePack(pack), { code: 'encryption_key_missing' });
    const decoded = decodePack(pack, { keyProvider: runtime.relan.keyProvider });
    assert.equal(decoded.header.encryption.algorithm, 'aes-256-gcm');
    if (decoded.changes.some(change => change.target.path === 'user/after-legacy.txt')) found = true;
  }
  assert.ok(found);
  assert.equal(decodePack(own).header.encryption?.algorithm ?? 'none', 'none', 'the old pack stays readable without a key');
});

test('a folder configuration that declares encryption starts only with the key it names', async t => {
  const fixture = await makeCoreFixture();
  let handle;
  t.after(async () => { if (handle) await stopService(handle, { force: true }); await dispose(fixture); });
  const origin = { kind: 'folder', path: path.join(fixture.root, 'origin') };
  await writeConfig(fixture, { origin, encryption: { algorithm: 'aes-256-gcm', keyId: 'named-key' } });
  await assert.rejects(start(fixture), { code: 'encryption_unavailable' });
  const keyOptions = { localDirectory: fixture.paths.localDirectory, store: fixture.store, aclRunner: fixture.store.aclRunner };
  const material = await saveRelanKey(keyOptions, { relanId: randomUUID(), keyId: 'named-key', key: Buffer.alloc(32, 7) });
  await writeConfig(fixture, { origin, encryption: { algorithm: 'aes-256-gcm', keyId: material.keyId } });
  handle = await start(fixture);
  assert.equal(handle.runtime.relan.status().paired, true);
  assert.equal((await loadRelanKey(keyOptions)).keyId, 'named-key', 'the saved key is never replaced');
  const ids = await stage(handle.runtime, 'folder-aes', 'confidential folder text');
  await handle.runtime.pulse.changed(ids);
  assert.equal((await handle.runtime.pulse.flush()).published, true);
  const head = await readHead(handle.runtime.origin, fixture.machine);
  const bytes = await readOriginPack(handle.runtime.origin, fixture.machine, head.sequence);
  assert.equal(bytes.includes(Buffer.from('confidential folder text')), false);
  assert.equal(decodePack(bytes, { keyProvider: handle.runtime.relan.keyProvider }).header.encryption.keyId, 'named-key');
});

test('an unavailable network is a state: the service keeps its local path and publishes once it has its own key', async t => {
  const fixture = await makeCoreFixture();
  let handle;
  t.after(async () => { if (handle) await stopService(handle, { force: true }); await dispose(fixture); });
  await writeConfig(fixture, { origin: { kind: 'relan', path: path.join(fixture.root, 'mirror') } });
  handle = await start(fixture);
  const runtime = handle.runtime;
  assert.deepEqual(runtime.relan.status().network, { state: 'unavailable', code: 'no_private_network' });
  assert.equal(runtime.relan.status().listeners.length, 0);
  await eventually(() => runtime.relan.status().paired, 'A lone machine did not make its own key.');
  assert.deepEqual(runtime.relan.status().network, { state: 'unavailable', code: 'no_private_network' });
  await runtime.startSync();
  const ids = await stage(runtime, 'lone', 'written with no network');
  const started = Date.now();
  await runtime.pulse.changed(ids, { prompt: true });
  await eventually(async () => (await readHead(runtime.origin, fixture.machine)) !== null, 'The message was not published at once.', 1500);
  assert.ok(Date.now() - started < 1500);
  const head = await readHead(runtime.origin, fixture.machine);
  const bytes = await readOriginPack(runtime.origin, fixture.machine, head.sequence);
  assert.equal(bytes.includes(Buffer.from('written with no network')), false);
  assert.equal(decodePack(bytes, { keyProvider: runtime.relan.keyProvider }).header.encryption.algorithm, 'aes-256-gcm');
});

test('a machine that left its network is not given a new key by the always-on start', async t => {
  const fixture = await makeCoreFixture();
  let handle;
  t.after(async () => { if (handle) await stopService(handle, { force: true }); await dispose(fixture); });
  await writeConfig(fixture, { origin: { kind: 'relan', path: path.join(fixture.root, 'mirror') } });
  handle = await start(fixture);
  await eventually(() => handle.runtime.relan.status().paired, 'No key was made.');
  const keyOptions = { localDirectory: fixture.paths.localDirectory, store: fixture.store, aclRunner: fixture.store.aclRunner };
  const first = await loadRelanKey(keyOptions);
  await handle.runtime.relan.leave();
  await stopService(handle, { force: true });
  handle = await start(fixture);
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(handle.runtime.relan.status().paired, false);
  assert.equal(handle.runtime.relan.status().left, true);
  assert.deepEqual(await loadRelanKey(keyOptions), first, 'no rekeying');
});

test('a legacy relay-plus configuration shares one identity with the member network and keeps a configured id', async t => {
  const fixtures = [await makeCoreFixture({ machine: 'PLUS-ONE' }), await makeCoreFixture({ machine: 'PLUS-TWO' })];
  const handles = [];
  t.after(async () => { await Promise.all(handles.map(handle => stopService(handle, { force: true }))); for (const fixture of fixtures) await dispose(fixture); });
  await writeConfig(fixtures[0], { origin: { kind: 'relay-plus', path: path.join(fixtures[0].root, 'mirror') } });
  await writeConfig(fixtures[1], { origin: { kind: 'relay-plus', path: path.join(fixtures[1].root, 'mirror') }, relayPlus: { mindId: 'configured-mind' } });
  for (const fixture of fixtures) handles.push(await start(fixture));
  for (const handle of handles) {
    assert.ok(handle.runtime.relan, 'the member network exists beside Relay+');
    assert.equal((await handle.runtime.relayPlus.control({ action: 'status' })).state, 'signed-out');
  }
  const record = async fixture => JSON.parse(await readFile(path.join(fixture.paths.localDirectory, 'network.json'), 'utf8'));
  await eventually(async () => (await record(fixtures[0]).catch(() => ({}))).mindId === handles[0].runtime.relan.status().relanId
    && handles[0].runtime.relan.status().relanId !== null, 'The network identity did not become the Relay+ id.');
  assert.equal((await record(fixtures[1])).mindId, 'configured-mind', 'an id in use keeps its encryption context');
  const keyOptions = { localDirectory: fixtures[1].paths.localDirectory, store: fixtures[1].store, aclRunner: fixtures[1].store.aclRunner };
  await eventually(() => handles[1].runtime.relan.status().paired, 'No key was made.');
  assert.equal((await record(fixtures[1])).mindId, 'configured-mind');
  assert.notEqual((await loadRelanKey(keyOptions)).relanId, 'configured-mind');
});

test('the network record resolves the Relay+ id without a user field and never changes one in use', async t => {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const config = bootstrapConfig({ mindPath: fixture.paths.mind, machine: fixture.machine, stagingPath: fixture.paths.staging,
    origin: { kind: 'relan', path: path.join(fixture.root, 'mirror') } });
  const open = () => openNetworkSettings({ config, platform: fixture.platform,
    localDirectory: fixture.paths.localDirectory, store: fixture.store });
  const first = await open();
  assert.equal(first.mindId(), null);
  assert.equal(first.mindId('network-a'), 'network-a');
  await first.rememberKey('network-a');
  await first.rememberKey('network-b');
  const second = await open();
  assert.equal(second.mindId('network-b'), 'network-a');
  assert.equal(await second.rememberKey('x'.repeat(65)), 'network-a');
});

test('two approved members keep an encrypted folder union during a network interruption within their current leases', async t => {
  const fixtures = [await makeCoreFixture({ machine: 'UNION-A' }), await makeCoreFixture({ machine: 'UNION-B' })];
  const parent = path.dirname(fixtures[0].root);
  const medium = path.join(parent, `onem1nd-medium-${randomUUID()}`);
  const handles = [];
  t.after(async () => {
    await Promise.all(handles.map(handle => stopService(handle, { force: true })));
    for (const fixture of fixtures) await dispose(fixture);
    await rm(medium, { recursive: true, force: true });
  });
  let online = true;
  for (const [index, fixture] of fixtures.entries()) {
    fixture.store.confineRoot = parent;
    const keyOptions = { localDirectory: fixture.paths.localDirectory, store: fixture.store, aclRunner: fixture.store.aclRunner };
    if (index === 0) await createRelanKey(keyOptions);
    await writeConfig(fixture, { origin: { kind: 'relan', path: path.join(fixture.root, 'mirror') }, medium: { kind: 'folder', path: medium } });
    handles.push(await start(fixture, { autoKey: false, addresses: () => online ? ['127.0.0.1'] : [] }));
  }
  const [first, second] = handles.map(handle => handle.runtime);
  await first.relan.host();
  await second.relan.addPeer(`127.0.0.1:${first.relan.status().discovery[0].port}`);
  const listener = first.relan.status().listeners[0];
  await second.relan.requestJoin({ host: `${listener.address}:${listener.port}` });
  await eventually(() => first.relan.status().enrollments.length === 1, 'The host did not show the folder member join request.');
  const [pending] = first.relan.status().enrollments;
  assert.equal(pending.verification, second.relan.status().join.verification);
  await first.relan.approveEnrollment({ id: pending.id, binding: pending.binding });
  await eventually(() => second.relan.status().join?.phase === 'complete' && second.relan.status().lease?.state === 'current',
    'The approved folder member did not obtain its current lease.');
  assert.deepEqual(first.relan.status().roster.members, ['UNION-A', 'UNION-B']);
  online = false;
  await eventually(() => first.relan.status().listeners.length === 0 && second.relan.status().listeners.length === 0,
    'The member listeners did not disconnect before the folder exchange.');
  assert.equal(second.relan.status().lease.state, 'current');
  const secret = 'union text that must stay inside the envelope';
  const ids = await stage(first, 'union-one', secret);
  await first.pulse.changed(ids);
  assert.equal((await first.pulse.flush()).published, true);
  await eventually(async () => (await readFile(path.join(fixtures[1].paths.mind, 'user', 'union-one.txt'), 'utf8').catch(() => null)) === secret,
    'The second member did not receive the first member through the folder.');
  const back = await stage(second, 'union-two', 'answer from the second member');
  await second.pulse.changed(back);
  assert.equal((await second.pulse.flush()).published, true);
  await eventually(async () => (await readFile(path.join(fixtures[0].paths.mind, 'user', 'union-two.txt'), 'utf8').catch(() => null)) === 'answer from the second member',
    'The first member did not receive the second member through the folder.');
  const files = await listFiles(medium);
  assert.ok(files.length >= 4);
  for (const file of files) {
    const bytes = await readFile(file);
    assert.equal(bytes.includes(Buffer.from(secret)), false, `${file} carries plaintext`);
    assert.equal(bytes.includes(Buffer.from('answer from the second member')), false, `${file} carries plaintext`);
  }
  assert.deepEqual(first.relan.status().medium, { state: 'ready' });
  assert.deepEqual(first.relan.status().network.state, 'unavailable');
  const pack = await readFile(path.join(medium, 'machines', 'UNION-A', 'packs', packFileName(1)));
  assert.throws(() => decodePack(pack), { code: 'encryption_key_missing' });
});

test('a message goes to the pulse as prompt and ordinary records keep their batching', async t => {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const unit = 'unit: executor-shop\nunit-id: project:shop:executor-shop\nrole: executor\nstate: in\nmachine: DESKTOP\n\nReady.\n';
  await mkdir(path.join(fixture.paths.mind, 'user', 'state'), { recursive: true });
  await writeFile(path.join(fixture.paths.mind, 'user', 'state', 'executor-shop.md'), unit);
  const calls = [];
  const pulse = { async changed(ids, options) { calls.push({ ids, options }); return { scheduled: true }; } };
  const ledger = openLedger({ store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now, machine: fixture.machine });
  const context = { store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now, ledger, pulse,
    principal: { stableId: 'desktop', audience: 'desktop', unitId: 'root:master' } };
  const chat = (await createChat(context, { members: ['project:shop:executor-shop'] })).chat;
  assert.ok(calls.length > 0 && calls.every(call => call.options === undefined), 'creating a chat is ordinary data');
  const prompts = () => calls.filter(call => call.options?.prompt === true).length;
  assert.equal(prompts(), 0);
  await postChat(context, chat.id, { body: 'hello over the network' });
  assert.equal(prompts(), 1);
  await postMailbox(context, 'project:shop:executor-shop', { body: 'direct note' });
  assert.equal(prompts(), 2);
  assert.ok(calls.some(call => call.options === undefined), 'delivery state and other records stay ordinary');
});

test('local observation and settings start before a network key and retain work for encrypted publication', async t => {
  const fixture = await makeCoreFixture();
  let handle;
  t.after(async () => { if (handle) await stopService(handle, { force: true }); await dispose(fixture); });
  await writeConfig(fixture, { origin: { kind: 'folder', path: path.join(fixture.root, 'mirror') } });
  const file = path.join(fixture.paths.mind, 'user', 'offline.txt');
  await writeFile(file, 'before startup');
  handle = await start(fixture, { autoKey: false });
  const runtime = handle.runtime;
  assert.equal(runtime.relan.status().paired, false);
  assert.equal(runtime.syncStarted, true, 'local startup must not wait for pairing');
  assert.ok(runtime.settingsOwner.lastReport, 'local settings are available before pairing');
  const staged = () => listStaged(runtime.sync);
  assert.ok((await staged()).some(change => change.target.path === 'user/offline.txt'), 'baseline is staged before pairing');
  await writeFile(file, 'changed while unpaired');
  await eventually(async () => (await staged()).some(change => change.target.path === 'user/offline.txt'
    && change.hash === hashBytes(Buffer.from('changed while unpaired'))), 'Local observation waited for pairing.');
  assert.equal((await runtime.pulse.flush()).waitingForKey, true);
  assert.equal(await readHead(runtime.origin, fixture.machine), null, 'no plaintext publication before the key');
  await runtime.relan.ensureKey();
  const publication = await runtime.pulse.flush();
  assert.equal(publication.published, true);
  const head = await readHead(runtime.origin, fixture.machine);
  const bytes = await readOriginPack(runtime.origin, fixture.machine, head.sequence);
  const pack = decodePack(bytes, { keyProvider: runtime.relan.keyProvider });
  assert.equal(pack.header.encryption.algorithm, 'aes-256-gcm');
  assert.ok(pack.changes.some(change => change.target.path === 'user/offline.txt'
    && change.hash === hashBytes(Buffer.from('changed while unpaired'))));
});

test('confined service entry points never bind LAN sockets without explicit addresses', async t => {
  let attempts = 0;
  const listen = Server.prototype.listen;
  t.mock.method(Server.prototype, 'listen', function (...args) {
    if (args[1] === '192.168.40.2') {
      attempts++;
      throw Object.assign(new Error('A confined fixture attempted a LAN bind.'), { code: 'test_lan_socket' });
    }
    return listen.apply(this, args);
  });
  for (const configured of [false, true]) {
    const fixture = await makeCoreFixture();
    let handle;
    try {
      const origin = { kind: 'folder', path: path.join(fixture.root, 'mirror') };
      await writeConfig(fixture, { origin });
      const options = { platform: fixture.platform, store: fixture.store, env: fixture.env, aclRunner: fixture.store.aclRunner,
        now: () => fixture.clock.now, clients: [], projects: [], guardPort: 0, userKey: randomUUID(), deferSync: false,
        relan: { autoKey: false, port: 0, interfaces: [{ name: 'fixture', address: '192.168.40.2', netmask: '255.255.255.0' }] } };
      handle = configured
        ? await runConfiguredService({ ...options, mindPath: fixture.paths.mind, cosmicPath: fixture.paths.cosmic, hostname: fixture.machine })
        : await startService({ ...options, paths: { ...fixture.paths, origin: origin.path }, originKind: origin.kind });
      assert.equal(attempts, 0, 'an omitted addresses option must not use private interfaces');
      assert.deepEqual(handle.runtime.relan.status().network, { state: 'unavailable', code: 'no_private_network' });
      assert.deepEqual(handle.runtime.relan.status().listeners, []);
      assert.deepEqual(handle.runtime.relan.status().discovery, []);
    } finally {
      if (handle) await stopService(handle, { force: true });
      await dispose(fixture);
    }
  }
});
