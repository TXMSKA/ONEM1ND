import { randomBytes, randomUUID } from 'node:crypto';
import fs, { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { Server as HttpServer } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bootstrapConfig } from '../engine/service/install.mjs';
import { createChat, postChat } from '../engine/service/chats.mjs';
import { createRelanKey } from '../engine/relan/keys.mjs';
import { writeDurableFile } from '../engine/relan/durable-files.mjs';
import { createStore } from '../engine/service/store.mjs';
import { composeCore, runConfiguredService, startService, stopService } from '../engine/service/service.mjs';
import { openLedger } from '../engine/sync/limits.mjs';
import { openOrigin, readHead, readOriginPack } from '../engine/sync/origin.mjs';
import { decodePack, resolveDependencies } from '../engine/sync/pack.mjs';
import { createPulse } from '../engine/sync/pulse.mjs';
import { listStaged, openSync, stageTransaction } from '../engine/sync/store.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

async function dualTransportFixture(t) {
  const fixture = await makeCoreFixture();
  let core, handle;
  t.after(async () => {
    try { if (handle) await stopService(handle, { force: true }); else await core?.http.close(); }
    finally { await dispose(fixture); }
  });
  const { store, paths, machine } = fixture;
  const { localDirectory } = paths;
  const { relanId } = await createRelanKey({ localDirectory, store, aclRunner: store.aclRunner });
  const baseUrl = 'https://relay.invalid';
  await writeDurableFile(path.join(localDirectory, 'relay-plus', 'credentials.json'), JSON.stringify({
    baseUrl, computerId: machine, account_id: 'fixture', deviceId: 'fixture-device',
    accessToken: 'fixture-token', expiresAt: Date.now() + 600_000,
  }), { store, aclRunner: store.aclRunner, privateFile: true, directoryAcl: true });
  const requests = [];
  const relayPlus = { enabled: true, baseUrl, async fetch(url) {
    requests.push(url.pathname);
    return Response.json({ accountId: 'different-fixture' });
  } };
  return { ...fixture, requests, relanId, localDirectory, async start(options, entry = composeCore) {
    const input = { paths, store, projects: [], clients: [], deferSync: true, env: fixture.env,
      userKey: randomUUID(), guardPort: 0, aclRunner: store.aclRunner, relayPlus,
      network: { mindId: () => relanId, async rememberKey() {} }, ...options };
    if (entry === startService) handle = await entry(input);
    else core = await entry(input);
  } };
}

function observeFs(t, method, observe) {
  const original = fs[method];
  const mock = t.mock.method(fs, method, async (file, ...args) => {
    observe(file);
    return original(file, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
}

test('a local watcher refusal leaves staged work private', async t => {
  const f = await dualTransportFixture(t);
  await stageTransaction(openSync({ store: f.store, paths: f.paths, now: Date.now }), [
    { target: { kind: 'mind', path: 'user/pending.txt' }, bytes: Buffer.from('pending') },
  ]);
  const signatures = path.join(f.localDirectory, 'local-watch-signatures.json');
  const fault = Object.assign(new Error('Unreadable watcher signatures'), { code: 'EIO' });
  observeFs(t, 'open', file => { if (file === signatures) throw fault; });
  await assert.rejects(f.start({ deferSync: false, originKind: 'relan' }), e => e === fault);
  assert.deepEqual(f.requests, []);
  assert.equal(f.store.localChangesWatched, false);
});

test('explicit ReLAN refusal leaves a queued notice pending and the recipient inbox empty', async t => {
  const f = await dualTransportFixture(t);
  const unit = 'project:shop:executor-shop';
  const directory = path.join(f.paths.mind, 'user', 'state');
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, 'executor-shop.md'), `unit: executor-shop\nunit-id: ${unit}\nrole: executor\nstate: in\nmachine: DESKTOP\n`);
  const projects = [{ name: 'shop', localPath: path.join(f.root, 'shop') }];
  await mkdir(projects[0].localPath);
  const context = { paths: f.paths, store: f.store, projects, now: Date.now, chatDelivery: false,
    principal: { audience: 'desktop', unitId: 'root:master' }, ledger: openLedger({ ...f, now: Date.now }) };
  const { chat } = await createChat(context, { members: [unit] });
  const { message, notifications } = await postChat(context, chat.id, { body: 'Queued until startup succeeds.' });
  assert.deepEqual(notifications.map(n => n.state), ['pending']);
  const fault = Object.assign(new Error('Unreadable ReLAN roster'), { code: 'EIO' });
  const roster = path.join(f.localDirectory, 'relan-roster.json');
  let locked = true;
  observeFs(t, 'open', file => { if (locked && file === roster) throw fault; });
  await assert.rejects(f.start({ originKind: 'relan', projects }, startService), e => e === fault);
  const inboxCopies = async () => (await readdir(f.paths.mind, { recursive: true })).filter(name => name.includes('inbox') && name.endsWith('.md'));
  const queueFile = path.join(f.paths.mind, 'user', 'relay', 'fanout', `${message.id}.json`);
  const noticeStates = async () => JSON.parse(await readFile(queueFile)).notices.map(n => n.state);
  assert.deepEqual(await inboxCopies(), []);
  assert.deepEqual(await noticeStates(), ['pending']);
  locked = false;
  await f.start({ originKind: 'relan', projects }, startService);
  assert.equal((await inboxCopies()).length, 1);
  assert.deepEqual(await noticeStates(), ['submitted']);
});

for (const entry of [composeCore, startService]) {
  test(`${entry.name} run recovery refusal never opens HTTP`, async t => {
    const f = await dualTransportFixture(t);
    const servers = [];
    const listen = HttpServer.prototype.listen;
    t.mock.method(HttpServer.prototype, 'listen', function (...args) {
      servers.push(this);
      return listen.apply(this, args);
    });
    t.after(async () => {
      for (const server of servers) if (server.listening) await new Promise(resolve => server.close(resolve));
    });
    const runs = path.join(f.paths.mind, 'user', 'gui', 'runs');
    const fault = Object.assign(new Error('Unreadable runs'), { code: 'EIO' });
    observeFs(t, 'readdir', file => { if (file === runs) throw fault; });
    await assert.rejects(f.start({ originKind: 'relan' }, entry), e => e === fault);
    assert.equal(servers.length, 0);
    assert.deepEqual(f.requests, []);
    assert.equal(f.store.localChangesWatched, false);
  });
}

test('156: bootstrap refusal leaves HTTP closed, Relay+ idle and staged work private', async t => {
  const listeners = new Set();
  let httpBinds = 0;
  t.mock.method(net.Server.prototype, 'listen', function (...args) {
    listeners.add(this);
    if (this instanceof HttpServer) httpBinds++;
    const callback = args.at(-1);
    if (typeof callback === 'function') this.once('listening', callback);
    process.nextTick(() => this.emit('listening'));
    return this;
  });
  t.mock.method(net.Server.prototype, 'address', () => ({ port: 49152 }));
  t.mock.method(net.Server.prototype, 'close', function (callback) {
    listeners.delete(this);
    process.nextTick(() => callback?.());
    return this;
  });
  const observations = [];
  for (const entry of [composeCore, startService]) {
    const f = await dualTransportFixture(t);
    const sync = openSync({ store: f.store, paths: f.paths, now: Date.now });
    const [staged] = await stageTransaction(sync, [
      { target: { kind: 'mind', path: 'user/pending.txt' }, bytes: Buffer.from('pending') },
    ]);
    httpBinds = 0;
    await assert.rejects(f.start({ bootstrapFail: true }, entry), { code: 'bootstrap_unavailable' });
    const origin = openOrigin({ store: f.store, machine: f.machine, paths: { ...f.paths, origin: path.join(f.localDirectory, 'origin') } });
    assert.equal(await readHead(origin, f.machine), null);
    assert.ok((await listStaged(sync)).some(change => change.id === staged.id));
    assert.equal(f.store.localChangesWatched, false);
    assert.equal(listeners.size, 0);
    assert.ok(!(await readdir(f.localDirectory)).includes('bootstrap.json'));
    observations.push({ entry: entry.name, httpBinds, relayRequests: f.requests.length });
  }
  assert.deepEqual(observations, [
    { entry: 'composeCore', httpBinds: 0, relayRequests: 0 },
    { entry: 'startService', httpBinds: 0, relayRequests: 0 },
  ]);
});

test('watcher signatures and run recovery precede the first Relay+ request on successful startup', async t => {
  const f = await dualTransportFixture(t);
  const seen = new Set();
  const snapshots = [];
  observeFs(t, 'open', file => { if (file === path.join(f.localDirectory, 'local-watch-signatures.json')) seen.add('watcher'); });
  observeFs(t, 'readdir', file => { if (file === path.join(f.paths.mind, 'user', 'gui', 'runs')) seen.add('runs'); });
  await f.start({ originKind: 'relan', deferSync: false,
    relayPlus: { enabled: true, baseUrl: 'https://relay.invalid', async fetch() {
      snapshots.push([...seen].sort());
      return Response.json({ accountId: 'different-fixture' });
    } } });
  assert.deepEqual(snapshots[0], ['runs', 'watcher']);
});

test('explicit ReLAN refuses an unreadable roster before Relay+ sends any request', async t => {
  const fixture = await dualTransportFixture(t);
  const roster = path.join(fixture.localDirectory, 'relan-roster.json');
  const open = fs.open;
  const locked = Object.assign(new Error('Fixture roster is locked'), { code: 'EBUSY' });
  const fault = t.mock.method(fs, 'open', async (file, ...args) => {
    if (file === roster) throw locked;
    return open(file, ...args);
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(fixture.start({ originKind: 'relan', network: { mindId: () => 'configured-mind' } }),
      error => error === locked);
  } finally { fault.mock.restore(); syncBuiltinESMExports(); }
  assert.deepEqual(fixture.requests, []);
});

test('explicit ReLAN supplies its started identity when Relay+ is created', async t => {
  const fixture = await dualTransportFixture(t);
  const identities = [];
  await fixture.start({ originKind: 'relay-plus', relan: { enabled: true }, network: {
    mindId(id) { identities.push(id); return id; },
    async rememberKey() {},
  } });
  assert.equal(identities[0], fixture.relanId);
  assert.ok(fixture.requests.includes('/v1/me'));
});

async function approveMember(host, member, eventually) {
  const listener = host.relan.status().listeners[0];
  await member.relan.requestJoin({ host: `${listener.address}:${listener.port}` });
  await eventually(() => host.relan.status().enrollments.length === 1, 'The host did not show the join request.');
  const [pending] = host.relan.status().enrollments;
  assert.equal(pending.verification, member.relan.status().join.verification);
  await host.relan.approveEnrollment({ id: pending.id, binding: pending.binding });
  await eventually(() => member.relan.status().join?.phase === 'complete' && member.relan.status().lease?.state === 'current',
    'The approved member did not finish importing with a current lease.');
}

test('configured ReLAN services import offline member work and restart a former host into the newer epoch', async t => {
  const fixtures = [];
  const handles = [];
  const starts = [];
  let memberOnline = true;
  const eventually = async (check, message) => {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (await check()) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.fail(message);
  };
  t.after(async () => {
    await Promise.all(handles.filter(Boolean).map(handle => stopService(handle, { force: true })));
    for (const fixture of fixtures) await dispose(fixture);
  });
  let material;
  for (const machine of ['MACHINE-A', 'MACHINE-B']) {
    const fixture = await makeCoreFixture({ machine });
    fixtures.push(fixture);
    const keyOptions = { localDirectory: fixture.paths.localDirectory, store: fixture.store, aclRunner: fixture.store.aclRunner };
    if (!material) material = await createRelanKey(keyOptions);
    const config = bootstrapConfig({ mindPath: fixture.paths.mind, machine,
      stagingPath: fixture.paths.staging, origin: { kind: 'relan', path: path.join(fixture.root, 'mirror') },
      encryption: { algorithm: 'aes-256-gcm', keyId: material.keyId } });
    await writeFile(fixture.paths.configFile, JSON.stringify(config));
    const start = (store = fixture.store) => runConfiguredService({ platform: fixture.platform, mindPath: fixture.paths.mind,
      cosmicPath: fixture.paths.cosmic, hostname: machine, store, env: fixture.env,
      aclRunner: fixture.store.aclRunner, now: Date.now, userKey: randomUUID(), guardPort: 0,
      projects: [], clients: [], deferSync: false,
      relan: { autoKey: false, addresses: () => machine === 'MACHINE-B' && !memberOnline ? [] : ['127.0.0.1'], port: 0, allowLoopback: true,
        preferred: machine === 'MACHINE-A', discovery: { port: 0, targets: [] },
        timers: { initialMs: 1500, announceMs: 75, hostLossMs: 3000, tickMs: 25, retryMs: 100 } } });
    starts.push(start);
    handles.push(await start());
  }
  const [host, member] = handles.map(handle => handle.runtime);
  await member.relan.addPeer(`127.0.0.1:${host.relan.status().discovery[0].port}`);
  await host.relan.host();
  await approveMember(host, member, eventually);
  const epoch = host.relan.status().epoch;
  memberOnline = false;
  await eventually(() => member.relan.status().listeners.length === 0, 'The member did not disconnect.');
  const content = Buffer.from('The member published this probe while its network was disconnected.');
  const target = 'user/offline-member.txt';
  const changes = await stageTransaction(member.sync, [{ target: { kind: 'mind', path: target }, bytes: content }]);
  await member.pulse.changed(changes.map(change => change.id));
  assert.equal((await member.pulse.flush()).published, true);
  memberOnline = true;
  await eventually(async () => {
    try { return (await readFile(path.join(fixtures[0].paths.mind, target))).equals(content); }
    catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  }, 'The host did not import the reconnected members offline publication.');
  assert.equal(host.relan.status().hosting, true);
  assert.equal(host.relan.status().epoch, epoch);
  await stopService(handles[0], { force: true });
  handles[0] = null;
  await eventually(() => member.relan.status().hosting, 'The remaining member did not take over.');
  assert.equal(member.relan.status().epoch, epoch + 1);
  assert.equal(member.relan.status().roster.host, 'MACHINE-A', 'an election alone grants no roster authority');
  await member.relan.host();
  const takeoverEpoch = member.relan.status().epoch;
  assert.ok(takeoverEpoch > epoch);
  assert.equal(member.relan.status().roster.host, 'MACHINE-B');
  const fixture = fixtures[0];
  const restartedStore = createStore({ root: fixture.root, confineRoot: fixture.root, mindPath: fixture.paths.mind,
    localDirectory: fixture.paths.localDirectory, now: Date.now });
  restartedStore.aclRunner = fixture.store.aclRunner;
  const restartingAt = Date.now();
  handles[0] = await starts[0](restartedStore);
  assert.ok(Date.now() - restartingAt < 5000, 'The former host restart exceeded five seconds.');
  const restarted = handles[0].runtime;
  await eventually(() => restarted.relan.status().takeover?.machine === 'MACHINE-B', 'The returning host did not offer the takeover to its person.');
  assert.equal(restarted.relan.status().roster.host, 'MACHINE-A');
  await restarted.relan.acceptHost('MACHINE-B');
  await eventually(() => restarted.relan.status().host === 'MACHINE-B', 'The former host did not join the newer epoch.');
  assert.equal(restarted.relan.status().hosting, false);
  assert.equal(restarted.relan.status().epoch, takeoverEpoch);
});

test('encrypted publication waits for a key, resolves encrypted dependencies and recovers a prepared pack', async t => {
  const fixture = await makeCoreFixture();
  fixture.paths.origin = path.join(fixture.root, 'mirror');
  t.after(() => dispose(fixture));
  const key = randomBytes(32);
  const keyId = 'relan-test-key';
  const keyProvider = id => id === keyId ? key : null;
  let paired = false;
  const sync = openSync({ store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now });
  const origin = openOrigin({ ...sync, machine: fixture.machine, keyProvider });
  const ledger = openLedger({ ...sync, machine: fixture.machine });
  const pulses = [];
  const start = () => {
    const pulse = createPulse({ sync, origin, ledger, now: sync.now, setTimeout, clearTimeout,
      keyProvider, encryption: () => ({ algorithm: 'aes-256-gcm', keyId }), ready: () => paired });
    pulses.push(pulse);
    return pulse;
  };
  t.after(async () => { for (const pulse of pulses) await pulse.close().done; });
  let pulse = start();
  const content = Buffer.from('The confidential ReLAN test file has never crossed the network as plaintext.');
  const stage = async name => {
    const changes = await stageTransaction(sync, [{ target: { kind: 'mind', path: `user/${name}.txt` }, bytes: content }]);
    await pulse.changed(changes.map(change => change.id));
  };
  await stage('first');
  assert.equal((await pulse.flush()).waitingForKey, true);
  assert.equal(await readHead(origin, fixture.machine), null);
  assert.equal((await listStaged(sync)).length, 1);
  paired = true;
  await pulse.resume();
  assert.equal((await pulse.flush()).published, true);
  const first = await readOriginPack(origin, fixture.machine, 1);
  assert.equal(first.includes(content), false);
  assert.throws(() => decodePack(first), { code: 'encryption_key_missing' });
  assert.equal(decodePack(first, { keyProvider }).header.encryption.algorithm, 'aes-256-gcm');
  fixture.clock.now += 1000;
  await stage('second');
  origin.fault = 'before-head';
  assert.equal((await pulse.flush()).error, 'injected_crash');
  const prepared = await readOriginPack(origin, fixture.machine, 2);
  assert.equal(decodePack(prepared, { keyProvider }).index.dependencies.length, 1);
  await pulse.close().done;
  pulse = start();
  await pulse.resume();
  assert.equal((await pulse.flush()).published, true);
  assert.equal((await readHead(origin, fixture.machine)).sequence, 2);
  assert.deepEqual(await readOriginPack(origin, fixture.machine, 2), prepared);
  assert.equal((await listStaged(sync)).length, 0);
  const resolved = await resolveDependencies(prepared, { keyProvider,
    readHead: machine => readHead(origin, machine), readPack: (machine, sequence) => readOriginPack(origin, machine, sequence) });
  assert.equal(resolved.status, 'ready');
  assert.ok([...resolved.objects.values()].some(bytes => bytes.equals(content)));
});

test('a configured ReLAN service starts unpaired and publishes only after its local key is available', async t => {
  const fixture = await makeCoreFixture();
  let handle;
  t.after(async () => { if (handle) await stopService(handle, { force: true }); await dispose(fixture); });
  const config = bootstrapConfig({ mindPath: fixture.paths.mind, machine: fixture.machine,
    stagingPath: fixture.paths.staging, origin: { kind: 'relan', path: path.join(fixture.root, 'mirror') },
    encryption: { algorithm: 'aes-256-gcm', keyId: 'local-reLAN-key' } });
  await mkdir(fixture.paths.localDirectory, { recursive: true });
  await writeFile(fixture.paths.configFile, JSON.stringify(config));
  handle = await runConfiguredService({ platform: fixture.platform, mindPath: fixture.paths.mind,
    cosmicPath: fixture.paths.cosmic, hostname: fixture.machine, store: fixture.store, env: fixture.env,
    aclRunner: fixture.store.aclRunner, now: () => fixture.clock.now, userKey: randomUUID(), guardPort: 0,
    projects: [], clients: [], deferSync: false,
    relan: { addresses: ['127.0.0.1'], port: 0, allowLoopback: true, discovery: { port: 0, targets: [] } } });
  const runtime = handle.runtime;
  assert.equal(runtime.relan.status().paired, false);
  assert.equal(await readHead(runtime.origin, fixture.machine), null);
  await runtime.relan.showCode();
  await runtime.startSync();
  const content = Buffer.from('Private service publication through the ReLAN envelope.');
  const changes = await stageTransaction(runtime.sync, [{ target: { kind: 'mind', path: 'user/service-secret.txt' }, bytes: content }]);
  await runtime.pulse.changed(changes.map(change => change.id));
  assert.equal((await runtime.pulse.flush()).published, true);
  const head = await readHead(runtime.origin, fixture.machine);
  const bytes = await readOriginPack(runtime.origin, fixture.machine, head.sequence);
  assert.equal(bytes.includes(content), false);
  const decoded = decodePack(bytes, { keyProvider: runtime.relan.keyProvider });
  assert.equal(decoded.header.encryption.algorithm, 'aes-256-gcm');
  assert.equal(JSON.parse(await readFile(fixture.paths.configFile, 'utf8')).origin.kind, 'relan');
});

test('a committed message reaches the member over the local network before the ordinary batch window', async t => {
  const eventually = async (check, message) => {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (await check()) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail(message);
  };
  const fixtures = [];
  const handles = [];
  t.after(async () => {
    await Promise.all(handles.filter(Boolean).map(handle => stopService(handle, { force: true })));
    for (const fixture of fixtures) await dispose(fixture);
  });
  let material;
  for (const machine of ['PROMPT-A', 'PROMPT-B']) {
    const fixture = await makeCoreFixture({ machine });
    fixtures.push(fixture);
    const keyOptions = { localDirectory: fixture.paths.localDirectory, store: fixture.store, aclRunner: fixture.store.aclRunner };
    if (!material) material = await createRelanKey(keyOptions);
    const config = bootstrapConfig({ mindPath: fixture.paths.mind, machine, stagingPath: fixture.paths.staging,
      origin: { kind: 'relan', path: path.join(fixture.root, 'mirror') } });
    await writeFile(fixture.paths.configFile, JSON.stringify(config));
    handles.push(await runConfiguredService({ platform: fixture.platform, mindPath: fixture.paths.mind, cosmicPath: fixture.paths.cosmic,
      hostname: machine, store: fixture.store, env: fixture.env, aclRunner: fixture.store.aclRunner, now: Date.now,
      userKey: randomUUID(), guardPort: 0, projects: [], clients: [], deferSync: false,
      relan: { autoKey: false, addresses: () => ['127.0.0.1'], port: 0, allowLoopback: true, preferred: machine === 'PROMPT-A',
        discovery: { port: 0, targets: [] }, timers: { initialMs: 1500, announceMs: 75, hostLossMs: 3000, tickMs: 25, retryMs: 100 } } }));
  }
  const [host, member] = handles.map(handle => handle.runtime);
  assert.equal(host.relan.status().network.state, 'available');
  await member.relan.addPeer(`127.0.0.1:${host.relan.status().discovery[0].port}`);
  await host.relan.host();
  await approveMember(host, member, eventually);
  await host.startSync();
  await member.startSync();
  // Let the first pass of both services settle so the quiet window of the next change is the ordinary two seconds.
  await new Promise(resolve => setTimeout(resolve, 1200));
  const text = 'prompt message over the local network';
  const changes = await stageTransaction(host.sync, [{ target: { kind: 'mind', path: 'user/prompt-message.txt' }, bytes: Buffer.from(text) }]);
  const started = Date.now();
  await host.pulse.changed(changes.map(change => change.id), { prompt: true });
  await eventually(async () => (await readFile(path.join(fixtures[1].paths.mind, 'user', 'prompt-message.txt'), 'utf8').catch(() => null)) === text,
    'The member did not receive the message before the batch window.');
  assert.ok(Date.now() - started < 1900, `The message took ${Date.now() - started} ms.`);
});

test('a fresh service waits for the choice, joins with the permission of a member and publishes only after the import', async t => {
  const eventually = async (check, message) => {
    const deadline = Date.now() + 30000; // F3: under load a join took up to 17.5 s and the publication after it 8.5 s more
    while (Date.now() < deadline) {
      if (await check()) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.fail(message);
  };
  const fixtures = [await makeCoreFixture({ machine: 'JOIN-A' }), await makeCoreFixture({ machine: 'JOIN-B' })];
  const handles = [];
  t.after(async () => {
    await Promise.all(handles.filter(Boolean).map(handle => stopService(handle, { force: true })));
    for (const fixture of fixtures) await dispose(fixture);
  });
  const material = await createRelanKey({ localDirectory: fixtures[0].paths.localDirectory, store: fixtures[0].store, aclRunner: fixtures[0].store.aclRunner });
  for (const fixture of fixtures) {
    await writeFile(fixture.paths.configFile, JSON.stringify(bootstrapConfig({ mindPath: fixture.paths.mind, machine: fixture.machine,
      stagingPath: fixture.paths.staging, origin: { kind: 'relan', path: path.join(fixture.root, 'mirror') } })));
  }
  // The first open of a fresh installation has not chosen between creating a network and joining one.
  await writeFile(path.join(fixtures[1].paths.localDirectory, 'network.json'), JSON.stringify({ format: 'onem1nd-network-v1', entry: 'undecided' }));
  for (const fixture of fixtures) {
    handles.push(await runConfiguredService({ platform: fixture.platform, mindPath: fixture.paths.mind, cosmicPath: fixture.paths.cosmic,
      hostname: fixture.machine, store: fixture.store, env: fixture.env, aclRunner: fixture.store.aclRunner, now: Date.now,
      userKey: randomUUID(), guardPort: 0, projects: [], clients: [], deferSync: false,
      relan: { addresses: () => ['127.0.0.1'], port: 0, allowLoopback: true, preferred: fixture.machine === 'JOIN-A', discovery: { port: 0, targets: [] },
        timers: { initialMs: 200, announceMs: 50, hostLossMs: 3000, tickMs: 25, retryMs: 100, joinPollMs: 60 } } }));
  }
  const [member, joiner] = handles.map(handle => handle.runtime);
  // The joining machine reaches the member's discovery, as in the other two-service tests: without it the member stays a peer only
  // hostLossMs after the join, and replication with it stops there.
  await joiner.relan.addPeer(`127.0.0.1:${member.relan.status().discovery[0].port}`);
  await new Promise(resolve => setTimeout(resolve, 900));
  assert.equal(joiner.relan.status().paired, false, 'A fresh installation made its own network before the person chose.');
  assert.equal(joiner.relan.status().entry.choice, 'undecided');
  assert.equal(joiner.relan.status().holding, true);
  assert.equal(JSON.parse(await readFile(path.join(fixtures[1].paths.localDirectory, 'network.json'), 'utf8')).entry, 'undecided');
  // Work staged on the joining machine cannot leave it without a key.
  const ownBytes = Buffer.from('written on the joining machine');
  await writeFile(path.join(joiner.paths.mind, 'user', 'joiner-own.txt'), ownBytes);
  const own = await stageTransaction(joiner.sync, [{ target: { kind: 'mind', path: 'user/joiner-own.txt' }, bytes: ownBytes }]);
  await joiner.pulse.changed(own.map(change => change.id));
  assert.equal((await joiner.pulse.flush()).waitingForKey, true);
  // The member has history to hand over.
  const canonical = Buffer.from('the canonical history of the network');
  const staged = await stageTransaction(member.sync, [{ target: { kind: 'mind', path: 'user/canonical.txt' }, bytes: canonical }]);
  await member.pulse.changed(staged.map(change => change.id));
  assert.equal((await member.pulse.flush()).published, true);
  // A flush already under way answers for its own batch; the history is the member's once its change is no longer staged.
  const canonicalIds = new Set(staged.map(change => change.id));
  await eventually(async () => { await member.pulse.flush(); return (await listStaged(member.sync)).every(change => !canonicalIds.has(change.id)); },
    'The member did not publish its history.');
  const listener = member.relan.status().listeners[0];
  await joiner.relan.requestJoin({ host: `${listener.address}:${listener.port}` });
  await eventually(() => member.relan.status().enrollments.length === 1, 'The member did not show the request.');
  const [pending] = member.relan.status().enrollments;
  assert.equal(pending.machine, 'JOIN-B');
  assert.equal(pending.verification, joiner.relan.status().join.verification);
  assert.equal((await joiner.pulse.flush()).waitingForKey, true);
  assert.equal(await readHead(member.origin, 'JOIN-B'), null);
  assert.equal(await readHead(joiner.origin, 'JOIN-A'), null, 'History reached the joining machine before the person answered.');
  await member.relan.approveEnrollment({ id: pending.id, binding: pending.binding });
  await eventually(() => joiner.relan.status().join?.phase === 'complete', 'The join did not complete.');
  await eventually(async () => (await readFile(path.join(fixtures[1].paths.mind, 'user', 'canonical.txt')).catch(() => null))?.equals(canonical), 'The canonical history was not applied.');
  assert.equal(joiner.relan.status().publishing, true);
  assert.equal(JSON.parse(await readFile(path.join(fixtures[1].paths.localDirectory, 'network.json'), 'utf8')).mindId, material.relanId);
  // Publication starts once the history is in: the joining machine's own work now reaches the member.
  await eventually(async () => (await readFile(path.join(fixtures[0].paths.mind, 'user', 'joiner-own.txt'), 'utf8').catch(() => null)) === 'written on the joining machine',
    'The joining machine did not publish after the import.');
  const received = [];
  for (const { sequence } of (await readHead(member.origin, 'JOIN-B')).packs) {
    const bytes = await readOriginPack(member.origin, 'JOIN-B', sequence);
    const pack = decodePack(bytes, { keyProvider: member.origin.keyProvider });
    received.push(...pack.changes.filter(change => change.target.path === 'user/joiner-own.txt'));
  }
  assert.deepEqual(received.map(change => change.id), own.map(change => change.id));
});

test('the imported canonical record wins over the joining machine provisional one at the same path, and the member keeps its own', async t => {
  const eventually = async (check, message) => {
    const deadline = Date.now() + 30000; // F3: under load a join took up to 17.5 s and the publication after it 8.5 s more
    while (Date.now() < deadline) {
      if (await check()) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.fail(message);
  };
  const fixtures = [await makeCoreFixture({ machine: 'CANON-A' }), await makeCoreFixture({ machine: 'CANON-B' })];
  const handles = [];
  t.after(async () => {
    await Promise.all(handles.filter(Boolean).map(handle => stopService(handle, { force: true })));
    for (const fixture of fixtures) await dispose(fixture);
  });
  await createRelanKey({ localDirectory: fixtures[0].paths.localDirectory, store: fixtures[0].store, aclRunner: fixtures[0].store.aclRunner });
  for (const fixture of fixtures) {
    await writeFile(fixture.paths.configFile, JSON.stringify(bootstrapConfig({ mindPath: fixture.paths.mind, machine: fixture.machine,
      stagingPath: fixture.paths.staging, origin: { kind: 'relan', path: path.join(fixture.root, 'mirror') } })));
  }
  await writeFile(path.join(fixtures[1].paths.localDirectory, 'network.json'), JSON.stringify({ format: 'onem1nd-network-v1', entry: 'undecided' }));
  for (const fixture of fixtures) {
    handles.push(await runConfiguredService({ platform: fixture.platform, mindPath: fixture.paths.mind, cosmicPath: fixture.paths.cosmic,
      hostname: fixture.machine, store: fixture.store, env: fixture.env, aclRunner: fixture.store.aclRunner, now: Date.now,
      userKey: randomUUID(), guardPort: 0, projects: [], clients: [], deferSync: false,
      relan: { addresses: () => ['127.0.0.1'], port: 0, allowLoopback: true, preferred: fixture.machine === 'CANON-A', discovery: { port: 0, targets: [] },
        timers: { initialMs: 200, announceMs: 50, hostLossMs: 3000, tickMs: 25, retryMs: 100, joinPollMs: 60 } } }));
  }
  const [member, joiner] = handles.map(handle => handle.runtime);
  // As in the test above: the joining machine reaches the member's discovery.
  await joiner.relan.addPeer(`127.0.0.1:${member.relan.status().discovery[0].port}`);
  const canonical = 'overseer: the agent the owner chose on the first machine\n';
  const provisional = 'overseer: the default of the machine that is still joining\n';
  await writeFile(path.join(fixtures[0].paths.mind, 'user', 'overseer.md'), canonical);
  const staged = await stageTransaction(member.sync, [{ target: { kind: 'mind', path: 'user/overseer.md' }, bytes: Buffer.from(canonical) }]);
  await member.pulse.changed(staged.map(change => change.id));
  assert.equal((await member.pulse.flush()).published, true);
  // As in the test above: the canonical record is in the member's history once its change is no longer staged.
  const canonicalIds = new Set(staged.map(change => change.id));
  await eventually(async () => { await member.pulse.flush(); return (await listStaged(member.sync)).every(change => !canonicalIds.has(change.id)); },
    'The member did not publish its history.');
  // The joining machine wrote its own default before it joined, later than the canonical record. It is not observed: a machine that
  // has not got its network has nothing to compare its files with, so nothing of it is staged.
  await new Promise(resolve => setTimeout(resolve, 50));
  await writeFile(path.join(fixtures[1].paths.mind, 'user', 'overseer.md'), provisional);
  await new Promise(resolve => setTimeout(resolve, 600));
  assert.equal(joiner.relan.status().holding, true);
  // The only records the joining machine writes before it publishes are its own machine and settings records.
  const before = await listStaged(joiner.sync);
  assert.ok(before.every(change => change.target.path.startsWith('user/machines/CANON-B/')), JSON.stringify(before.map(change => change.target.path)));
  const listener = member.relan.status().listeners[0];
  await joiner.relan.requestJoin({ host: `${listener.address}:${listener.port}` });
  await eventually(() => member.relan.status().enrollments.length === 1, 'The member did not show the request.');
  const [pending] = member.relan.status().enrollments;
  await member.relan.approveEnrollment({ id: pending.id, binding: pending.binding });
  await eventually(() => joiner.relan.status().join?.phase === 'complete', 'The join did not complete.');
  assert.equal(joiner.relan.status().holding, false);
  await new Promise(resolve => setTimeout(resolve, 1500));
  const read = async fixture => readFile(path.join(fixture.paths.mind, 'user', 'overseer.md'), 'utf8');
  assert.equal(await read(fixtures[0]), canonical, 'The member record changed.');
  assert.equal(await read(fixtures[1]), canonical, 'The provisional record survived the import.');
  // Nothing is lost: the provisional default stays beside the canonical record as a conflict copy.
  const copies = (await readdir(path.join(fixtures[1].paths.mind, 'user'))).filter(name => name.startsWith('overseer.md.conflict-'));
  assert.equal(copies.length, 1);
  assert.equal(await readFile(path.join(fixtures[1].paths.mind, 'user', copies[0]), 'utf8'), provisional);
});
