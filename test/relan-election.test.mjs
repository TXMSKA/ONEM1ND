import dgram, { createSocket } from 'node:dgram';
import fs from 'node:fs/promises';
import { readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hashBytes, uuidV8 } from '../engine/service/identity.mjs';
import { applyPack } from '../engine/sync/apply.mjs';
import { openOrigin } from '../engine/sync/origin.mjs';
import { encodePack, packFileName } from '../engine/sync/pack.mjs';
import { openFolderTransport } from '../engine/sync/replicate.mjs';
import { openSync } from '../engine/sync/store.mjs';
import { openDiscovery, parseDiscovery } from '../engine/relan/discovery.mjs';
import { createEnrollmentHost } from '../engine/relan/enrollment.mjs';
import { openRelanListener } from '../engine/relan/http.mjs';
import { createRelanKey, loadRelanKey, saveRelanKey } from '../engine/relan/keys.mjs';
import { pairRelan } from '../engine/relan/pairing.mjs';
import { openMemberIdentity } from '../engine/relan/rekey.mjs';
import { createRoster, memberOf, nextRoster, readLeaseRequest, signerOf, signHead, signLease } from '../engine/relan/roster.mjs';
import { createRelan } from '../engine/relan/runtime.mjs';
import { randomBytes } from 'node:crypto';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

const TIMERS = { initialMs: 800, announceMs: 75, hostLossMs: 1200, tickMs: 25, retryMs: 300 };

async function eventually(check, message, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(message);
}

async function udpPorts(count) {
  const sockets = [];
  try {
    for (let index = 0; index < count; index += 1) {
      const socket = createSocket('udp4');
      sockets.push(socket);
      await new Promise((resolve, reject) => {
        socket.once('error', reject);
        socket.bind(0, '127.0.0.1', resolve);
      });
    }
    return sockets.map((socket) => socket.address().port);
  } finally {
    await Promise.all(sockets.map((socket) => new Promise((resolve) => socket.close(resolve))));
  }
}

async function cluster(t, { names = ['MACHINE-A', 'MACHINE-B', 'MACHINE-C'], preferred = null, started = {}, clocks = {}, isolated = false, keyMaterial = null, online = null, approve = true, instances: shared = null } = {}) {
  const ports = await udpPorts(names.length);
  const fixtures = [];
  const instances = shared ?? new Map();
  const origins = new Map();
  const wire = [];
  t.after(async () => {
    await Promise.all([...instances.values()].map((runtime) => runtime.close()));
    for (const fixture of fixtures) await dispose(fixture);
  });
  const base = Date.now();
  let readyAt = null;
  let material = keyMaterial;
  for (const name of names) {
    const fixture = await makeCoreFixture({ machine: name });
    fixtures.push(fixture);
    const keyOptions = { localDirectory: fixture.paths.localDirectory, store: fixture.store, aclRunner: fixture.store.aclRunner };
    if (!material) material = await createRelanKey(keyOptions);
    else await saveRelanKey(keyOptions, material);
    const origin = openOrigin({ store: fixture.store, paths: { ...fixture.paths, origin: path.join(fixture.root, 'mirror') }, machine: name });
    origins.set(name, origin);
  }
  async function start(name) {
    const index = names.indexOf(name);
    const origin = origins.get(name);
    const runtime = await createRelan({
      origin, machine: name, addresses: online ? () => online[name] === false ? [] : ['127.0.0.1'] : ['127.0.0.1'], allowLoopback: true, port: 0,
      preferred: name === preferred, now: () => base + (readyAt === null ? 0 : Date.now() - readyAt) + (clocks[name] ?? 0), startedAt: base + (clocks[name] ?? 0) + (started[name] ?? 0),
      discovery: { port: ports[index], targets: isolated ? [] : ports.filter((_, other) => other !== index).map((port) => ({ address: '127.0.0.1', port })) },
      timers: { ...TIMERS, ...(isolated ? { initialMs: 60000 } : {}) }, onWire: (bytes) => wire.push(Buffer.from(bytes)),
    });
    instances.set(name, runtime);
    return runtime;
  }
  // Election time starts once every fixture has finished constructing its service.
  await Promise.all(names.map(start));
  readyAt = Date.now();
  let approvedMaterial = material;
  if (!isolated) {
    const connected = [...instances.values()].filter(runtime => runtime.status().listeners.length > 0);
    // The machines share a key from before rosters. The host retires that key when it makes the first roster, so a machine that had
    // not seen it host by then cannot reach it until it is approved: one host is what the election settles here; following comes
    // with approval below.
    await eventually(() => connected.filter(runtime => runtime.status().hosting).length === 1, 'The fixture did not elect one host.');
    if (!approve) return { names, fixtures, instances, origins, material, initialMaterial: material, wire, start };
    const host = connected.find(runtime => runtime.status().hosting);
    for (const member of connected.filter(runtime => runtime !== host)) await approveMember(host, member);
    const fixture = fixtures.find(item => item.machine === host.status().machine);
    approvedMaterial = await loadRelanKey({ localDirectory: fixture.paths.localDirectory, store: fixture.store });
  }
  return { names, fixtures, instances, origins, material: approvedMaterial, initialMaterial: material, wire, start };
}

async function approveMember(host, member) {
  const name = member.status().machine;
  await member.requestJoin({ host: `127.0.0.1:${host.status().listeners[0].port}`, relanId: host.status().relanId });
  await eventually(() => host.enrollments().some(item => item.machine === name), 'The host did not receive the named request.');
  const ask = host.enrollments().find(item => item.machine === name);
  await host.approveEnrollment({ id: ask.id, binding: ask.binding });
  try {
    await eventually(() => member.status().lease?.state === 'current' && member.status().join?.phase === 'complete', 'The approved member did not finish its initial import and receive its roster lease.', 12000);
  } catch (error) {
    console.log(JSON.stringify({ host: host.status(), member: member.status() }));
    throw error;
  }
}

function allFollow(group, name) {
  return [...group.instances.values()].every((runtime) => runtime.status().host === name && runtime.status().hosting === (runtime.status().machine === name));
}

test('ReLAN recovers an unreachable member publication without changing host or retaining its outage error', async (t) => {
  let disconnected = false;
  const createServer = http.createServer;
  t.mock.method(http, 'createServer', (...args) => {
    const server = createServer(...args);
    server.on('request', (request, response) => { if (disconnected) response.destroy(); });
    return server;
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const group = await cluster(t, { names: ['MACHINE-A', 'MACHINE-B'] });
  await eventually(() => allFollow(group, 'MACHINE-A'), 'The initial host was not elected.');
  const host = group.instances.get('MACHINE-A');
  const member = group.instances.get('MACHINE-B');
  const epoch = host.status().epoch;
  disconnected = true;
  await eventually(() => host.status().lastError !== null, 'The host did not observe the unreachable member.');
  const origin = group.origins.get('MACHINE-B');
  const folder = openFolderTransport({ directory: origin.paths.origin, store: origin.store, keyProvider: member.keyProvider });
  const bytes = encodePack({ machine: 'MACHINE-B', sequence: 1, changes: [], objects: [], encryption: member.encryption(), keyProvider: member.keyProvider });
  await folder.writePack('MACHINE-B', 1, bytes);
  await folder.writeHead({ format: 'hivem1nd-head-v1', machine: 'MACHINE-B', sequence: 1, updatedAt: new Date().toISOString(), // Compatibility: stored schemas and wire contracts retain their existing identifiers.
    packs: [{ sequence: 1, file: packFileName(1), hash: hashBytes(bytes), bytes: bytes.length }] });
  member.wake();
  await eventually(() => member.status().lastError !== null, 'The offline publication did not encounter the outage.');
  disconnected = false;
  const received = openFolderTransport({ directory: group.origins.get('MACHINE-A').paths.origin, keyProvider: host.keyProvider });
  await eventually(async () => (await received.listHeads()).some(head => head.machine === 'MACHINE-B'), 'The reconnected member did not deliver its offline publication.');
  await eventually(() => host.status().lastError === null, 'The host retained the recovered member outage error.');
  assert.deepEqual(await received.readPack('MACHINE-B', 1), bytes);
  assert.ok(allFollow(group, 'MACHINE-A'));
  assert.equal(host.status().epoch, epoch);
});

async function announceTo(sender, target) {
  const state = sender.status();
  const socket = createSocket('udp4');
  try {
    const bytes = Buffer.from(JSON.stringify({ format: 'hivem1nd-relan-v1', relanId: state.relanId, host: state.machine, epoch: state.epoch, port: state.listeners[0].port })); // Compatibility: stored schemas and wire contracts retain their existing identifiers.
    await new Promise((resolve, reject) => socket.send(bytes, target.status().discovery[0].port, '127.0.0.1', (error) => error ? reject(error) : resolve()));
  } finally {
    socket.close();
  }
}

function observeAnnouncements(t) {
  const received = [];
  const open = dgram.createSocket;
  t.mock.method(dgram, 'createSocket', (...args) => {
    const socket = open(...args);
    socket.on('message', bytes => {
      const packet = parseDiscovery(bytes);
      if (packet) received.push({ port: socket.address().port, packet });
    });
    return socket;
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  return (target, sender) => received.some(({ port, packet }) => port === target.status().discovery[0].port && packet.host === sender.status().machine);
}

test('ReLAN discovery accepts exactly its five clear fields and refuses wildcard bindings', async () => {
  const value = { format: 'hivem1nd-relan-v1', relanId: 'test-relan', host: 'MACHINE-A', epoch: 1, port: 43119 }; // Compatibility: stored schemas and wire contracts retain their existing identifiers.
  assert.deepEqual(parseDiscovery(Buffer.from(JSON.stringify(value))), value);
  for (const extra of [{ name: 'private mind' }, { preferred: true }, { uptime: 10 }, { key: 'secret' }]) {
    assert.equal(parseDiscovery(Buffer.from(JSON.stringify({ ...value, ...extra }))), null);
  }
  for (const invalid of [{ ...value, host: '../escape' }, { ...value, port: 0 }, { ...value, epoch: -1 }, { ...value, format: 'other' }]) {
    assert.equal(parseDiscovery(Buffer.from(JSON.stringify(invalid))), null);
  }
  await assert.rejects(openDiscovery({ addresses: ['0.0.0.0'], allowLoopback: true, port: 0 }), { code: 'invalid_relan_address' });
  await assert.rejects(openDiscovery({ addresses: ['127.0.0.1'], port: 0 }), { code: 'invalid_relan_address' });
});

test('ReLAN discovery fallback reaches two interface-bound sockets without target overrides', async (t) => {
  const [port] = await udpPorts(1);
  const received = [[], []];
  const errors = [];
  const listeners = [];
  t.after(() => Promise.all(listeners.map((listener) => listener.close())));
  for (const [index, address] of ['127.0.0.1', '127.0.0.2'].entries()) {
    listeners.push(await openDiscovery({ addresses: [address], allowLoopback: true, port,
      onMessage: (packet) => received[index].push(packet), onError: (error) => errors.push(error) }));
  }
  const packets = ['MACHINE-A', 'MACHINE-B'].map((host) => ({ format: 'hivem1nd-relan-v1', relanId: 'test-relan', host, epoch: 1, port: 43120 })); // Compatibility: stored schemas and wire contracts retain their existing identifiers.
  listeners[0].send(packets[0]);
  listeners[1].send(packets[1]);
  await eventually(() => received[0].some((packet) => packet.host === 'MACHINE-B') && received[1].some((packet) => packet.host === 'MACHINE-A'), 'The private-interface discovery fallback did not deliver.');
  for (const packets of received) for (const packet of packets) assert.deepEqual(Object.keys(packet).sort(), ['epoch', 'format', 'host', 'port', 'relanId']);
  assert.deepEqual(errors, []);
});

test('ReLAN starts without eligible interfaces and keeps its local key and mirror available', async (t) => {
  const fixture = await makeCoreFixture({ machine: 'MACHINE-A' });
  let runtime;
  t.after(async () => { await runtime?.close(); await dispose(fixture); });
  const material = await createRelanKey({ localDirectory: fixture.paths.localDirectory, store: fixture.store, aclRunner: fixture.store.aclRunner });
  const origin = openOrigin({ store: fixture.store, paths: { ...fixture.paths, origin: path.join(fixture.root, 'mirror') }, machine: fixture.machine });
  runtime = await createRelan({ origin, interfaces: () => [], discovery: { port: 0, targets: [] }, timers: TIMERS });
  assert.equal(runtime.status().paired, true);
  assert.deepEqual(runtime.status().listeners, []);
  assert.deepEqual(runtime.status().discovery, []);
  assert.deepEqual(runtime.keyProvider(material.keyId), material.key);
  const bytes = encodePack({ machine: fixture.machine, sequence: 1, changes: [], objects: [], encryption: runtime.encryption(), keyProvider: runtime.keyProvider });
  const folder = openFolderTransport({ directory: origin.paths.origin, store: fixture.store, keyProvider: runtime.keyProvider });
  await folder.writePack(fixture.machine, 1, bytes);
  await folder.writeHead({ format: 'hivem1nd-head-v1', machine: fixture.machine, sequence: 1, updatedAt: new Date().toISOString(), // Compatibility: stored schemas and wire contracts retain their existing identifiers.
    packs: [{ sequence: 1, file: packFileName(1), hash: hashBytes(bytes), bytes: bytes.length }] });
  assert.deepEqual(await folder.readPack(fixture.machine, 1), bytes);
  await runtime.host();
  assert.deepEqual(runtime.status().listeners, []);
  for (const addresses of [[], ['0.0.0.0']]) {
    await assert.rejects(createRelan({ origin, interfaces: () => [], addresses }), { code: 'invalid_relan_address' });
  }
});

test('ReLAN loopback-only bindings do not enumerate unrelated machine interfaces', async (t) => {
  t.mock.method(os, 'networkInterfaces', () => { throw new Error('Unexpected system interface enumeration.'); });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const group = await cluster(t, { preferred: 'MACHINE-C' });
  await eventually(() => allFollow(group, 'MACHINE-C'), 'The loopback election consulted the machine interfaces.');
});

test('ReLAN opens and closes network bindings as interfaces return and catches up offline publication', async (t) => {
  const online = { 'MACHINE-B': false };
  const group = await cluster(t, { names: ['MACHINE-A', 'MACHINE-B'], online });
  const a = group.instances.get('MACHINE-A');
  const b = group.instances.get('MACHINE-B');
  const fixture = group.fixtures.find((item) => item.machine === 'MACHINE-B');
  const raw = Buffer.from('An edit published while every ReLAN interface is disconnected.');
  const target = 'user/interface-offline.txt';
  await writeFile(path.join(fixture.paths.mind, target), raw);
  const hash = hashBytes(raw);
  const bytes = encodePack({ machine: fixture.machine, sequence: 1, encryption: b.encryption(), keyProvider: b.keyProvider,
    changes: [{ format: 'hivem1nd-change-v1', id: uuidV8(['interface-offline']), machine: fixture.machine, at: new Date(fixture.clock.now).toISOString(), // Compatibility: stored schemas and wire contracts retain their existing identifiers.
      target: { kind: 'mind', path: target }, operation: 'put', hash, size: raw.length, baseHash: null, messageId: null, transactionId: null }],
    objects: [{ hash, raw }] });
  const local = openFolderTransport({ directory: group.origins.get(fixture.machine).paths.origin, store: fixture.store, keyProvider: b.keyProvider });
  await local.writePack(fixture.machine, 1, bytes);
  await local.writeHead({ format: 'hivem1nd-head-v1', machine: fixture.machine, sequence: 1, updatedAt: new Date(fixture.clock.now).toISOString(), // Compatibility: stored schemas and wire contracts retain their existing identifiers.
    packs: [{ sequence: 1, file: packFileName(1), hash: hashBytes(bytes), bytes: bytes.length }] });
  assert.deepEqual(b.status().listeners, []);
  assert.deepEqual(await readFile(path.join(fixture.paths.mind, target)), raw);
  await eventually(() => a.status().hosting, 'The connected machine did not host.');
  online['MACHINE-B'] = true;
  await eventually(() => b.status().listeners.length === 1, 'The returning interface did not open.');
  await approveMember(a, b);
  const remote = openFolderTransport({ directory: group.origins.get('MACHINE-A').paths.origin, keyProvider: a.keyProvider });
  await eventually(async () => b.status().listeners.length === 1 && (await remote.listHeads()).length === 1, 'The returning interface did not open and replicate its offline publication.');
  assert.deepEqual(await remote.readPack(fixture.machine, 1), bytes);
  const receiving = group.fixtures.find((item) => item.machine === 'MACHINE-A');
  const sync = openSync({ store: receiving.store, paths: receiving.paths, now: () => receiving.clock.now });
  const provider = { keyProvider: a.keyProvider, readHead: async (machine) => (await remote.listHeads()).find((head) => head.machine === machine), readPack: remote.readPack };
  assert.equal((await applyPack(sync, bytes, { provider })).status, 'applied');
  assert.deepEqual(await readFile(path.join(receiving.paths.mind, target)), raw);
  online['MACHINE-B'] = false;
  await eventually(() => b.status().listeners.length === 0 && b.status().discovery.length === 0, 'The disappeared interface kept listening.');
  assert.deepEqual(b.keyProvider(group.material.keyId), group.material.key);
  online['MACHINE-B'] = true;
  await eventually(() => allFollow(group, 'MACHINE-A') && b.status().listeners.length === 1, 'The interface did not recover a second time.');
});

test('ReLAN election chooses preferred host before service uptime and name', async (t) => {
  const group = await cluster(t, { preferred: 'MACHINE-C', started: { 'MACHINE-A': -20000, 'MACHINE-B': -10000 } });
  await eventually(() => allFollow(group, 'MACHINE-C'), 'The preferred machine did not become the only host.');
  assert.equal(group.instances.get('MACHINE-C').status().epoch, 1);
});

test('ReLAN election and state probes continue while discovered peers wait for durable storage', async (t) => {
  let release;
  let writes = 0;
  const blocked = new Promise((resolve) => { release = resolve; });
  const open = fs.open;
  t.mock.method(fs, 'open', async (...args) => {
    const handle = await open(...args);
    if (path.basename(String(args[0])).startsWith('relan-peers.json.')) {
      const sync = handle.sync.bind(handle);
      handle.sync = async () => { writes += 1; await blocked; return sync(); };
    }
    return handle;
  });
  syncBuiltinESMExports();
  t.after(() => { release(); t.mock.restoreAll(); syncBuiltinESMExports(); });
  const group = await cluster(t, { preferred: 'MACHINE-C' });
  await eventually(() => writes > 0, 'No discovered peer reached durable storage.');
  await eventually(() => allFollow(group, 'MACHINE-C'), 'Peer persistence blocked the preferred host election.');
  await eventually(() => [...group.instances.values()].every(runtime => runtime.status().members.length === 2), 'The approved members did not finish meeting.');
  for (const runtime of group.instances.values()) {
    assert.equal(runtime.status().members.length, 2);
    assert.equal(runtime.status().epoch, 1);
    assert.deepEqual(runtime.status().peers, []);
  }
  const host = group.instances.get('MACHINE-C');
  const { code } = await host.showCode();
  const paired = await pairRelan({ ...host.status().listeners[0], code, timeoutMs: TIMERS.hostLossMs });
  assert.equal(paired.relanId, group.material.relanId);
  // B21e security: the code names the network and releases no key.
  assert.equal(paired.key.equals(group.material.key), false);
});

test('ReLAN election chooses longest service uptime before name', async (t) => {
  const group = await cluster(t, { started: { 'MACHINE-B': -20000, 'MACHINE-C': -10000 } });
  await eventually(() => allFollow(group, 'MACHINE-B'), 'The longest running service did not host.');
});

test('ReLAN service uptime ranking is independent of machine wall-clock offsets', async (t) => {
  const group = await cluster(t, { started: { 'MACHINE-B': -20000 }, clocks: { 'MACHINE-B': 30000, 'MACHINE-C': -20000 } });
  await eventually(() => allFollow(group, 'MACHINE-B'), 'Clock offsets changed the service uptime ordering.');
});

test('machines that share a key from before rosters do not elect a second host once the host retires that key', async (t) => {
  // The interleaving that blinds them: no machine reaches the host between its election and the roster that retires the shared key.
  const instances = new Map();
  const createServer = http.createServer;
  t.mock.method(http, 'createServer', (...args) => {
    const server = createServer(...args);
    server.on('request', (request, response) => {
      const owner = [...instances.values()].find(runtime => runtime.status().listeners.some(item => item.port === server.address()?.port));
      if (owner?.status().hosting && !owner.status().roster) response.destroy();
    });
    return server;
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const group = await cluster(t, { approve: false, instances });
  const host = group.instances.get('MACHINE-A');
  await eventually(() => host.status().roster?.host === 'MACHINE-A', 'The host did not make the first roster.');
  await new Promise(resolve => setTimeout(resolve, TIMERS.initialMs + TIMERS.hostLossMs * 2));
  for (const name of ['MACHINE-B', 'MACHINE-C']) {
    const runtime = group.instances.get(name);
    assert.equal(runtime.status().hosting, false, `${name} elected itself while the host it cannot reach is up`);
    assert.equal(runtime.status().roster, null, `${name} made a second roster of the same network`);
  }
  for (const name of ['MACHINE-B', 'MACHINE-C']) await approveMember(host, group.instances.get(name));
  await eventually(() => allFollow(group, 'MACHINE-A'), 'The approved machines did not follow the host.');
  for (const runtime of group.instances.values()) assert.equal(runtime.status().epoch, 1);
});

test('a member that takes the network key does not elect itself while it takes it nor in the window after', async (t) => {
  const instances = new Map();
  let blindUntil = 0;
  const createServer = http.createServer;
  t.mock.method(http, 'createServer', (...args) => {
    const server = createServer(...args);
    server.on('request', (request, response) => {
      if (Date.now() < blindUntil && request.method === 'GET' && String(request.url).split('?')[0].endsWith('/state')) response.destroy();
    });
    return server;
  });
  // Saving the received key is slow: the member holds the approved roster for a while before the key that goes with it.
  let keyFolder = null;
  const open = fs.open;
  t.mock.method(fs, 'open', async (...args) => {
    if (keyFolder && path.dirname(path.resolve(String(args[0]))) === keyFolder && path.basename(String(args[0])).startsWith('relan-key.json.')) {
      await new Promise(resolve => setTimeout(resolve, TIMERS.initialMs / 2));
    }
    return open(...args);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const group = await cluster(t, { names: ['MACHINE-A', 'MACHINE-B'], approve: false, instances });
  const host = group.instances.get('MACHINE-A');
  const member = group.instances.get('MACHINE-B');
  keyFolder = path.resolve(group.fixtures.find(item => item.machine === 'MACHINE-B').paths.localDirectory);
  // From the moment the member takes the key it has met nobody under it; for a while no state answer reaches it.
  let armed = false, hosted = null;
  const sampler = setInterval(() => {
    const state = member.status();
    if (!armed && state.join?.phase === 'key') { armed = true; blindUntil = Date.now() + TIMERS.initialMs / 2; }
    if (armed && state.hosting && hosted === null) hosted = state.join?.phase ?? 'no join';
  }, 1);
  t.after(() => clearInterval(sampler));
  await approveMember(host, member);
  await new Promise(resolve => setTimeout(resolve, TIMERS.initialMs));
  clearInterval(sampler);
  assert.equal(armed, true, 'the member did not pass through taking the key');
  assert.equal(hosted, null, `the member elected itself while taking the network key (phase ${hosted})`);
  await eventually(() => allFollow(group, 'MACHINE-A'), 'The member did not follow the host.');
  assert.equal(member.status().epoch, host.status().epoch);
});

test('ReLAN election uses name order when preference and service uptime tie', async (t) => {
  const group = await cluster(t);
  await eventually(() => allFollow(group, 'MACHINE-A'), 'The first machine by name did not host.');
});

test('ReLAN host loss elects the next candidate and needs member consent for its authority', async (t) => {
  const group = await cluster(t);
  await eventually(() => allFollow(group, 'MACHINE-A'), 'The initial host was not elected.');
  const initialEpoch = group.instances.get('MACHINE-A').status().epoch;
  await group.instances.get('MACHINE-A').close();
  group.instances.delete('MACHINE-A');
  await eventually(() => allFollow(group, 'MACHINE-B'), 'The remaining machines did not migrate to MACHINE-B.');
  assert.equal(group.instances.get('MACHINE-B').status().epoch, initialEpoch + 1);
  await group.instances.get('MACHINE-B').host();
  const member = group.instances.get('MACHINE-C');
  await eventually(() => member.status().takeover?.machine === 'MACHINE-B', 'The member did not receive the takeover for approval.');
  assert.equal(member.status().roster.host, 'MACHINE-A', 'Election alone does not replace the approved authority.');
  await member.acceptHost('MACHINE-B');
  await eventually(() => member.status().roster.host === 'MACHINE-B' && member.status().lease?.state === 'current', 'The approved takeover did not restore the member lease.');
});

// The listener-only host approves identities through enrollment and grants leases only to those approved members.
function fixtureAuthority(material, machine) {
  const { relanId } = material;
  const signer = signerOf(randomBytes(32));
  const identity = { public: randomBytes(32).toString('base64url'), signPublic: signer.public, sign: signer.sign };
  let roster = createRoster({ relanId, machine, identity, legacy: false });
  const challenges = new Map();
  const enrollment = createEnrollmentHost({ getKey: () => material, onApprove: async ({ machine: name, identity: presented }) => {
    roster = nextRoster(roster, { members: [...roster.members, { machine: name, ...presented }] }, signer);
    return { roster, admission: null };
  } });
  return {
    identity, enrollment,
    sign: head => signHead(head, { relanId, identity }),
    state: () => ({ rosterVersion: roster.version, rosterHost: machine, rosterLegacy: false }),
    handler: {
      getRoster: () => roster,
      async handleLease(input) {
        const request = readLeaseRequest(input, { now: Date.now() });
        const entry = memberOf(roster, request.machine);
        if (!entry || entry.key !== request.key || entry.sign !== request.sign) throw Object.assign(new Error('refused'), { status: 403 });
        if (!request.challenge) {
          const challenge = randomBytes(18).toString('base64url');
          challenges.set(request.machine, challenge);
          return { challenge };
        }
        if (challenges.get(request.machine) !== request.challenge) throw Object.assign(new Error('refused'), { status: 403 });
        challenges.delete(request.machine);
        return { roster, lease: signLease({ roster, machine: request.machine, nonce: request.nonce, durationMs: 60000 }, signer) };
      },
      async handleHandoff() { throw Object.assign(new Error('refused'), { status: 409 }); },
    },
  };
}

test('ReLAN follows a restarted host at the same endpoint without waiting for another publication', async (t) => {
  const group = await cluster(t, { names: ['MACHINE-B'], isolated: true });
  const member = group.instances.get('MACHINE-B');
  const now = () => member.status().startedAt + member.status().uptimeMs;
  let startedAt = now() - 10000;
  let published = false;
  const authority = fixtureAuthority(group.material, 'MACHINE-A');
  const bytes = encodePack({ machine: 'MACHINE-A', sequence: 1, changes: [], objects: [], encryption: member.encryption(), keyProvider: member.keyProvider });
  const head = authority.sign({ format: 'hivem1nd-head-v1', machine: 'MACHINE-A', sequence: 1, updatedAt: new Date().toISOString(), // Compatibility: stored schemas and wire contracts retain their existing identifiers.
    packs: [{ sequence: 1, file: packFileName(1), hash: hashBytes(bytes), bytes: bytes.length }] });
  const transport = { listHeads: async () => published ? [head] : [], readPack: async () => bytes };
  const open = (port = 0) => openRelanListener({ transport, keyProvider: member.keyProvider, getKey: () => group.material,
    addresses: ['127.0.0.1'], interfaces: [], allowLoopback: true, port, now, longPollMs: TIMERS.tickMs, roster: authority.handler, enrollment: authority.enrollment,
    getState: () => ({ machine: 'MACHINE-A', relanId: group.material.relanId, epoch: 1, hosting: true, preferred: true, startedAt, uptimeMs: now() - startedAt, ...authority.state() }) });
  let listener = await open();
  const port = listener.listeners[0].port;
  const discovery = await openDiscovery({ addresses: ['127.0.0.1'], interfaces: [], allowLoopback: true, port: 0,
    targets: [{ address: '127.0.0.1', port: member.status().discovery[0].port }] });
  const announce = () => discovery.send({ format: 'hivem1nd-relan-v1', relanId: group.material.relanId, host: 'MACHINE-A', epoch: 1, port }); // Compatibility: stored schemas and wire contracts retain their existing identifiers.
  const timer = setInterval(announce, TIMERS.announceMs);
  t.after(async () => { clearInterval(timer); await discovery.close(); await listener.close(); });
  announce();
  await member.requestJoin({ host: `127.0.0.1:${port}`, relanId: group.material.relanId });
  const ask = authority.enrollment.list().find(item => item.machine === 'MACHINE-B');
  await authority.enrollment.approve({ id: ask.id, binding: ask.binding });
  await eventually(() => member.status().host === 'MACHINE-A' && group.wire.some(chunk => chunk.equals(Buffer.from('{"revision":0}'))), 'The member did not establish its initial change feed.');
  await listener.close();
  // The host publishes while stopped; the new listener has no filesystem event to announce.
  published = true;
  startedAt = now();
  listener = await open(port);
  announce();
  const folder = openFolderTransport({ directory: group.origins.get('MACHINE-B').paths.origin, keyProvider: member.keyProvider });
  await eventually(async () => (await folder.listHeads()).some(item => item.machine === 'MACHINE-A'), 'The restarted host kept its offline publication hidden.');
  assert.deepEqual(await folder.readPack('MACHINE-A', 1), bytes);
});

test('ReLAN migration breaks equal uptime ties by name despite delayed state responses', async (t) => {
  let delayedPort, hostPort, initialHost;
  let missingHostUpdates = false;
  const createServer = http.createServer;
  t.mock.method(http, 'createServer', (...args) => {
    const server = createServer(...args);
    server.on('request', (request, response) => {
      if (request.url !== '/state') return;
      const end = response.end.bind(response);
      response.end = (...parts) => {
        if (missingHostUpdates && server.address()?.port === hostPort) {
          const state = initialHost.status();
          if (Number(request.headers['x-hivem1nd-time']) < state.startedAt + state.uptimeMs - 10000) { // Compatibility: paired machines retain their signed wire headers.
            response.destroy();
            return response;
          }
        }
        if (server.address()?.port !== delayedPort) return end(...parts);
        const timer = setTimeout(() => end(...parts), 60);
        response.once('close', () => clearTimeout(timer));
        return response;
      };
    });
    return server;
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const group = await cluster(t, { names: ['MACHINE-C', 'MACHINE-B', 'MACHINE-A'], preferred: 'MACHINE-A', clocks: { 'MACHINE-C': -20000 } });
  delayedPort = group.instances.get('MACHINE-B').status().listeners[0].port;
  initialHost = group.instances.get('MACHINE-A');
  hostPort = initialHost.status().listeners[0].port;
  await eventually(() => allFollow(group, 'MACHINE-A'), 'The initial preferred host was not elected.');
  missingHostUpdates = true;
  await eventually(() => {
    const b = group.instances.get('MACHINE-B').status().members.find(peer => peer.machine === 'MACHINE-A');
    const c = group.instances.get('MACHINE-C').status().members.find(peer => peer.machine === 'MACHINE-A');
    return b && c && b.seenAt - (c.seenAt + 20000) >= 150;
  }, 'The member did not miss the final host updates.');
  const initialEpoch = group.instances.get('MACHINE-A').status().epoch;
  await group.instances.get('MACHINE-A').close();
  group.instances.delete('MACHINE-A');
  await eventually(() => allFollow(group, 'MACHINE-B'), 'State response latency changed the migration order.');
  assert.equal(group.instances.get('MACHINE-B').status().epoch, initialEpoch + 1);
  await group.instances.get('MACHINE-B').host();
  const member = group.instances.get('MACHINE-C');
  await eventually(() => member.status().takeover?.machine === 'MACHINE-B', 'The member did not receive the selected candidate for approval.');
  await member.acceptHost('MACHINE-B');
  await eventually(() => member.status().roster.host === 'MACHINE-B' && member.status().lease?.state === 'current', 'The approved migration did not restore the member lease.');
});

test('ReLAN host handoff increments epoch and the previous host becomes a member', async (t) => {
  const group = await cluster(t);
  await eventually(() => allFollow(group, 'MACHINE-A'), 'The initial host was not elected.');
  const initialEpoch = group.instances.get('MACHINE-A').status().epoch;
  await assert.rejects(group.instances.get('MACHINE-C').host(), { code: 'host_handoff_required' });
  await group.instances.get('MACHINE-A').handoffHost('MACHINE-C');
  try {
    await eventually(() => allFollow(group, 'MACHINE-C') && [...group.instances.values()].every(runtime => runtime.status().roster?.host === 'MACHINE-C'), 'The approved handoff did not move all machines to MACHINE-C.', 20000);
  } catch (error) {
    console.log(JSON.stringify([...group.instances].map(([name, runtime]) => ({ name, ...runtime.status() }))));
    throw error;
  }
  assert.equal(group.instances.get('MACHINE-C').status().epoch, initialEpoch + 1);
  assert.equal(group.instances.get('MACHINE-A').status().hosting, false);
});

test('ReLAN higher epochs do not replace a separately approved host roster', async (t) => {
  const received = observeAnnouncements(t);
  const group = await cluster(t, { names: ['MACHINE-A', 'MACHINE-B'], isolated: true });
  const a = group.instances.get('MACHINE-A');
  const b = group.instances.get('MACHINE-B');
  await a.host();
  await b.host();
  await b.host();
  await Promise.all([announceTo(a, b), announceTo(b, a)]);
  await eventually(() => received(a, b) && received(b, a), 'The split hosts did not receive each other\'s announcements.');
  await new Promise(resolve => setTimeout(resolve, TIMERS.hostLossMs));
  assert.equal(a.status().roster.host, 'MACHINE-A');
  assert.equal(b.status().roster.host, 'MACHINE-B');
  assert.deepEqual(a.status().members, [], 'an announcement cannot authenticate the other independent host');
  assert.deepEqual(b.status().members, []);
  assert.notEqual(a.encryption().keyId, b.encryption().keyId);
  assert.equal(b.status().epoch, 2);
});

test('ReLAN name order does not replace a separately approved host roster', async (t) => {
  const received = observeAnnouncements(t);
  const group = await cluster(t, { names: ['MACHINE-A', 'MACHINE-B'], isolated: true });
  const a = group.instances.get('MACHINE-A');
  const b = group.instances.get('MACHINE-B');
  await a.host();
  await b.host();
  await Promise.all([announceTo(a, b), announceTo(b, a)]);
  await eventually(() => received(a, b) && received(b, a), 'The split hosts did not receive each other\'s announcements.');
  await new Promise(resolve => setTimeout(resolve, TIMERS.hostLossMs));
  assert.equal(a.status().roster.host, 'MACHINE-A');
  assert.equal(b.status().roster.host, 'MACHINE-B');
  assert.deepEqual(a.status().members, [], 'name order cannot authenticate the other independent host');
  assert.deepEqual(b.status().members, []);
  assert.notEqual(a.encryption().keyId, b.encryption().keyId);
  assert.equal(a.status().epoch, 1);
});

test('ReLAN keeps offline edits on two members and converges encrypted mirrors after reconnect', async (t) => {
  const group = await cluster(t);
  await eventually(() => allFollow(group, 'MACHINE-A'), 'The initial host was not elected.');
  const encryption = group.instances.get('MACHINE-A').encryption();
  const keyProvider = (keyId) => keyId === group.material.keyId ? group.material.key : null;
  await Promise.all([...group.instances.values()].map((runtime) => runtime.close()));
  group.instances.clear();
  const written = new Map();
  for (const machine of ['MACHINE-B', 'MACHINE-C']) {
    const fixture = group.fixtures.find((item) => item.machine === machine);
    const raw = Buffer.from(`This test file belongs to ${machine} and stays private on the wire.`);
    const target = `user/offline-${machine}.txt`;
    await writeFile(path.join(fixture.paths.mind, target), raw);
    const hash = hashBytes(raw);
    const bytes = encodePack({
      machine, sequence: 1, encryption, keyProvider,
      changes: [{ format: 'hivem1nd-change-v1', id: uuidV8(['offline', machine]), machine, at: new Date(fixture.clock.now).toISOString(), // Compatibility: stored schemas and wire contracts retain their existing identifiers.
        target: { kind: 'mind', path: target }, operation: 'put', hash, size: raw.length, baseHash: null, messageId: null, transactionId: null }],
      objects: [{ hash, raw }],
    });
    const folder = openFolderTransport({ directory: group.origins.get(machine).paths.origin, store: fixture.store, keyProvider });
    const identity = await openMemberIdentity({ localDirectory: fixture.paths.localDirectory, store: fixture.store });
    await folder.writePack(machine, 1, bytes);
    await folder.writeHead(signHead({ format: 'hivem1nd-head-v1', machine, sequence: 1, updatedAt: new Date(fixture.clock.now).toISOString(), // Compatibility: stored schemas and wire contracts retain their existing identifiers.
      packs: [{ sequence: 1, file: packFileName(1), hash: hashBytes(bytes), bytes: bytes.length }] }, { relanId: group.material.relanId, identity }));
    written.set(machine, { raw, target, bytes });
    assert.deepEqual(await folder.listHeads().then((heads) => heads.map((head) => head.machine)), [machine]);
  }
  await Promise.all(group.names.map(group.start));
  try {
    await eventually(async () => {
      const heads = await Promise.all(group.names.map((name) => openFolderTransport({ directory: group.origins.get(name).paths.origin, keyProvider }).listHeads()));
      return heads.every((items) => items.length === 2);
    }, 'The two offline histories did not converge.');
  } catch (error) {
    console.log(JSON.stringify([...group.instances].map(([name, runtime]) => {
      const state = runtime.status();
      return { name, host: state.host, roster: state.roster, lease: state.lease, error: state.lastError };
    })));
    throw error;
  }
  for (const fixture of group.fixtures) {
    const folder = openFolderTransport({ directory: group.origins.get(fixture.machine).paths.origin, store: fixture.store, keyProvider });
    const sync = openSync({ store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now });
    const provider = { keyProvider, readHead: async (machine) => (await folder.listHeads()).find((head) => head.machine === machine), readPack: folder.readPack };
    for (const [machine, entry] of written) {
      assert.deepEqual(await folder.readPack(machine, 1), entry.bytes);
      if (fixture.machine !== machine) assert.equal((await applyPack(sync, entry.bytes, { provider })).status, 'applied');
      assert.deepEqual(await readFile(path.join(fixture.paths.mind, entry.target)), entry.raw);
    }
  }
  assert.ok(group.wire.length > 0);
  for (const chunk of group.wire) for (const { raw, target } of written.values()) {
    assert.equal(chunk.includes(raw), false, 'The test file plaintext appeared on the wire.');
    assert.equal(chunk.includes(Buffer.from(target)), false, 'The test file path appeared on the wire.');
  }
});

test('ReLAN leave persists across restart and Host reuses the key for historical packs', async (t) => {
  const group = await cluster(t, { names: ['MACHINE-A', 'MACHINE-B'] });
  await eventually(() => allFollow(group, 'MACHINE-A'), 'The initial host was not elected.');
  const previous = group.instances.get('MACHINE-B');
  const encryption = previous.encryption();
  const origin = group.origins.get('MACHINE-B');
  const folder = openFolderTransport({ directory: origin.paths.origin, store: origin.store, keyProvider: previous.keyProvider });
  const bytes = encodePack({ machine: 'MACHINE-B', sequence: 1, changes: [], objects: [], encryption, keyProvider: previous.keyProvider });
  await folder.writePack('MACHINE-B', 1, bytes);
  await folder.writeHead({ format: 'hivem1nd-head-v1', machine: 'MACHINE-B', sequence: 1, updatedAt: new Date().toISOString(), // Compatibility: stored schemas and wire contracts retain their existing identifiers.
    packs: [{ sequence: 1, file: packFileName(1), hash: hashBytes(bytes), bytes: bytes.length }] });
  await eventually(async () => (await openFolderTransport({ directory: group.origins.get('MACHINE-A').paths.origin }).listHeads()).length === 1, 'The historical pack was not replicated.');
  await group.instances.get('MACHINE-A').handoffHost('MACHINE-B');
  await eventually(() => previous.status().roster?.host === 'MACHINE-B', 'The current host did not approve the handoff before leaving.', 20000);
  await previous.leave();
  assert.equal(previous.status().paired, false);
  assert.equal(previous.status().left, true);
  assert.deepEqual(previous.keyProvider(encryption.keyId), group.material.key);
  await previous.close();
  group.instances.delete('MACHINE-B');
  const restarted = await group.start('MACHINE-B');
  assert.equal(restarted.status().paired, false);
  assert.equal(restarted.status().left, true);
  assert.throws(() => restarted.encryption(), { code: 'encryption_key_missing' });
  await restarted.host();
  assert.deepEqual(restarted.encryption(), encryption);
  assert.equal(restarted.status().left, false);
  await eventually(() => allFollow(group, 'MACHINE-B'), 'Host did not reactivate the retained ReLAN.');
  assert.deepEqual(await folder.readPack('MACHINE-B', 1), bytes);
});

test('ReLAN join refuses replacing its local key before and after publishing immutable history', async (t) => {
  const group = await cluster(t, { names: ['MACHINE-A'], isolated: true });
  const foreign = await cluster(t, { names: ['MACHINE-X'], isolated: true });
  const changedKey = await cluster(t, { names: ['MACHINE-Y'], isolated: true,
    keyMaterial: { ...group.material, key: Buffer.from(group.material.key).fill(7) } });
  const runtime = group.instances.get('MACHINE-A');
  const host = foreign.instances.get('MACHINE-X');
  const encryption = runtime.encryption();
  const origin = group.origins.get('MACHINE-A');
  const folder = openFolderTransport({ directory: origin.paths.origin, store: origin.store, keyProvider: runtime.keyProvider });
  const { code } = await host.showCode();
  assert.deepEqual(await folder.listHeads(), []);
  await assert.rejects(runtime.join(code, host.status().listeners[0]), { code: 'relan_history_conflict' });
  assert.deepEqual(runtime.encryption(), encryption);
  const sameIdentifiers = changedKey.instances.get('MACHINE-Y');
  const otherCode = await sameIdentifiers.showCode();
  // B21e security: the code carries no key. A member of the same network only meets the machine the code reached, with its own key.
  await runtime.join(otherCode.code, sameIdentifiers.status().listeners[0]);
  assert.deepEqual(runtime.encryption(), encryption);
  const bytes = encodePack({ machine: 'MACHINE-A', sequence: 1, changes: [], objects: [], encryption, keyProvider: runtime.keyProvider });
  await folder.writePack('MACHINE-A', 1, bytes);
  await folder.writeHead({ format: 'hivem1nd-head-v1', machine: 'MACHINE-A', sequence: 1, updatedAt: new Date().toISOString(), // Compatibility: stored schemas and wire contracts retain their existing identifiers.
    packs: [{ sequence: 1, file: packFileName(1), hash: hashBytes(bytes), bytes: bytes.length }] });
  await assert.rejects(runtime.join(code, host.status().listeners[0]), { code: 'relan_history_conflict' });
  assert.deepEqual(runtime.encryption(), encryption);
  assert.deepEqual(await folder.readPack('MACHINE-A', 1), bytes);
});
