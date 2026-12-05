import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { createServer } from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { beginEnrollment, newDestinationId } from '../engine/relan/enrollment.mjs';
import { openRelanListener, openRelanTransport } from '../engine/relan/http.mjs';
import { createRelanKey, loadRelanKey, saveRelanKey } from '../engine/relan/keys.mjs';
import { createRekeyHost, openMemberIdentity, requestRekey } from '../engine/relan/rekey.mjs';
import { createRoster, headDigest, leaseRequest, loadRoster, nextRoster, saveRoster, signerOf, signHandoff } from '../engine/relan/roster.mjs';
import { createRelan } from '../engine/relan/runtime.mjs';
import { hashBytes } from '../engine/service/identity.mjs';
import { openOrigin } from '../engine/sync/origin.mjs';
import { decodePack, encodePack, packFileName } from '../engine/sync/pack.mjs';
import { openFolderTransport } from '../engine/sync/replicate.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

const TIMERS = { initialMs: 250, announceMs: 60, hostLossMs: 600, tickMs: 20, retryMs: 60, joinPollMs: 60, leaseMs: 1000 };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const signer = id => ({ public: id.signPublic, sign: id.sign });
const entry = (machine, id) => ({ machine, key: id.public, sign: id.signPublic });
const isolated = item => ({ discovery: { port: item.udp, targets: [], broadcast: false } });

async function eventually(check, message, timeoutMs = 10000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) { if (await check()) return; await sleep(25); }
  assert.fail(message);
}

async function freePort(type = 'tcp') {
  const socket = type === 'udp' ? createSocket('udp4') : createServer();
  await new Promise(resolve => type === 'udp' ? socket.bind(0, '127.0.0.1', resolve) : socket.listen(0, '127.0.0.1', resolve));
  const found = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return found;
}

async function network(t, names = ['HOST', 'STAY']) {
  const machines = {}, runtimes = [];
  t.after(async () => {
    await Promise.allSettled(runtimes.map(runtime => runtime.close()));
    for (const item of Object.values(machines)) await dispose(item.fixture);
  });
  const udp = [], ports = [];
  for (const _ of names) { udp.push(await freePort('udp')); ports.push(await freePort()); }
  let material;
  for (const [index, name] of names.entries()) {
    const fixture = await makeCoreFixture({ machine: name });
    const keyOptions = { localDirectory: fixture.paths.localDirectory, store: fixture.store };
    material ??= await createRelanKey(keyOptions);
    await saveRelanKey(keyOptions, material);
    const identity = await openMemberIdentity(keyOptions);
    const origin = openOrigin({ store: fixture.store, paths: { ...fixture.paths, origin: path.join(fixture.root, 'mirror') }, machine: name });
    machines[name] = { name, fixture, origin, keyOptions, identity, port: ports[index], udp: udp[index], runtime: null,
      load: () => loadRelanKey(keyOptions),
      async start(extra = {}) {
        this.runtime = await createRelan({ origin, machine: name, addresses: ['127.0.0.1'], allowLoopback: true, port: ports[index],
          discovery: { port: udp[index], targets: udp.filter((_, other) => other !== index).map(port => ({ address: '127.0.0.1', port })) },
          timers: TIMERS, ...extra });
        runtimes.push(this.runtime);
        return this.runtime;
      } };
  }
  return { machines, material };
}

async function admitted(t, names = ['HOST', 'STAY']) {
  const net = await network(t, names);
  const host = net.machines.HOST;
  const first = createRoster({ relanId: net.material.relanId, machine: 'HOST', identity: host.identity, legacy: false });
  const base = nextRoster(first, { members: names.map(name => entry(name, net.machines[name].identity)) }, signer(host.identity));
  for (const item of Object.values(net.machines)) await saveRoster(item.keyOptions, base);
  return { ...net, base };
}

async function writeHistory(item) {
  const bytes = encodePack({ machine: item.name, sequence: 1, changes: [], objects: [], encryption: item.runtime.encryption(), keyProvider: item.runtime.keyProvider });
  const folder = openFolderTransport({ directory: item.origin.paths.origin, store: item.fixture.store, keyProvider: item.runtime.keyProvider });
  await folder.writePack(item.name, 1, bytes);
  await folder.writeHead({ format: 'hivem1nd-head-v1', machine: item.name, sequence: 1, updatedAt: new Date().toISOString(),
    packs: [{ sequence: 1, file: packFileName(1), hash: hashBytes(bytes), bytes: bytes.length }] });
  item.runtime.wake();
  return bytes;
}

function announce(t, source, target, material) {
  const udp = createSocket('udp4');
  const packet = Buffer.from(JSON.stringify({ format: 'hivem1nd-relan-v1', relanId: material.relanId, host: source.name, epoch: 1000, port: source.port }));
  const send = () => udp.send(packet, target.udp, '127.0.0.1', () => {});
  send();
  const timer = setInterval(send, 75);
  t.after(() => { clearInterval(timer); udp.close(); });
}

function newerKey(material, out = []) {
  return { ...material, keyId: randomUUID(), key: randomBytes(32), rotation: 1,
    previous: [{ keyId: material.keyId, key: material.key, rotation: material.rotation ?? 0 }], out };
}

async function keyAnswer(t, net, source, ring, roster) {
  let sealed = 0;
  const rekey = createRekeyHost({ getKeyring: () => ring, identity: source.identity, machine: source.name,
    pins: { get: name => net.base.members.find(item => item.machine === name)?.key ?? null },
    signers: { get: name => net.base.members.find(item => item.machine === name)?.sign ?? null },
    authorize: () => true, getRoster: () => roster });
  const listener = await openRelanListener({ addresses: ['127.0.0.1'], allowLoopback: true, port: source.port,
    getKey: () => ring, transport: { listHeads: async () => [] }, rekey: { async handleRequest(input) {
      const answer = await rekey.handleRequest(input);
      if (answer.sealed) sealed++;
      return answer;
    } } });
  t.after(() => listener.close());
  return () => sealed;
}

for (const kind of ['untrusted signer', 'unaccepted takeover']) {
  test(`a sealed newer key with an ${kind} roster is refused before installation`, { timeout: 30000 }, async t => {
    const net = await admitted(t), { HOST, STAY } = net.machines;
    let offered;
    if (kind === 'unaccepted takeover') {
      offered = nextRoster(net.base, { host: 'STAY', hostKey: STAY.identity.signPublic,
        takeover: { from: 'HOST', base: net.base.version } }, signer(STAY.identity));
    } else {
      const signing = signerOf(randomBytes(32));
      const stranger = { public: randomBytes(32).toString('base64url'), signPublic: signing.public };
      offered = nextRoster(net.base, { host: 'STRANGER', hostKey: stranger.signPublic,
        members: [...net.base.members, entry('STRANGER', stranger)] }, signing);
    }
    const fresh = newerKey(net.material);
    const sent = await keyAnswer(t, net, STAY, fresh, offered);
    await HOST.start(isolated(HOST));
    await HOST.runtime.host();
    announce(t, STAY, HOST, fresh);
    await eventually(() => sent() > 0, 'the admitted peer did not send its sealed newer key and carried roster');
    await sleep(250);
    assert.equal((await HOST.load()).keyId, net.material.keyId);
    assert.equal(HOST.runtime.keyProvider(fresh.keyId), null);
    assert.equal(HOST.runtime.status().roster.host, 'HOST');
    assert.equal((await loadRoster(HOST.keyOptions, net.material.relanId)).version, net.base.version);
    if (kind === 'unaccepted takeover') assert.equal(HOST.runtime.status().takeover?.machine, 'STAY');
  });
}

test('an old-key machine requests the normal approval before it enters the upgraded host roster', { timeout: 30000 }, async t => {
  const net = await network(t, ['HOST', 'LEGACY']), { HOST, LEGACY } = net.machines;
  await HOST.start(isolated(HOST));
  await HOST.runtime.host();
  assert.deepEqual(HOST.runtime.status().roster.members, ['HOST']);
  const fresh = await HOST.load();
  assert.notEqual(fresh.keyId, net.material.keyId);
  assert.ok(!fresh.key.equals(net.material.key));
  assert.ok(fresh.previous.find(item => item.keyId === net.material.keyId)?.key.equals(net.material.key));
  const transport = openRelanTransport({ address: '127.0.0.1', port: HOST.port, key: fresh.key });
  const stale = openRelanTransport({ address: '127.0.0.1', port: HOST.port, key: net.material.key });
  t.after(() => { transport.close(); stale.close(); });
  await assert.rejects(stale.listHeads(), { status: 401, code: 'unauthorized' });
  await assert.rejects(transport.requestLease(leaseRequest({ relanId: net.material.relanId, machine: 'LEGACY',
    identity: LEGACY.identity, version: 0, now: Date.now() })), { code: 'roster_unknown_member' });
  assert.deepEqual(HOST.runtime.status().roster.members, ['HOST']);
  await LEGACY.start(isolated(LEGACY));
  await LEGACY.runtime.host();
  assert.deepEqual(LEGACY.runtime.status().roster.members, ['LEGACY'], 'independent first rosters contain only their own hosts');
  const independent = await LEGACY.load();
  await LEGACY.runtime.requestJoin({ host: `127.0.0.1:${HOST.port}` });
  await eventually(() => HOST.runtime.enrollments().some(item => item.machine === 'LEGACY'), 'the upgrade approval ask was not filed');
  assert.deepEqual(HOST.runtime.status().roster.members, ['HOST']);
  assert.equal(LEGACY.runtime.status().publishing, false, 'an upgrade waiting for approval publishes nothing');
  const ask = HOST.runtime.enrollments().find(item => item.machine === 'LEGACY');
  await HOST.runtime.approveEnrollment({ id: ask.id, binding: ask.binding });
  await eventually(() => LEGACY.runtime.status().join?.phase === 'complete' && LEGACY.runtime.status().lease?.state === 'current', 'the approved upgrade did not complete');
  const member = (await loadRoster(HOST.keyOptions, net.material.relanId)).members.find(item => item.machine === 'LEGACY');
  assert.deepEqual(member, entry('LEGACY', LEGACY.identity));
  assert.equal((await LEGACY.load()).keyId, fresh.keyId);
  assert.ok(LEGACY.runtime.keyProvider(independent.keyId)?.equals(independent.key), 'same-network approval retains the independent first-host key');
});

test('an independent first host retains divergent history when an upgrade needs a fresh destination', { timeout: 15000 }, async t => {
  const net = await network(t, ['HOST', 'LEGACY']), { HOST, LEGACY } = net.machines;
  await HOST.start(isolated(HOST));
  await HOST.runtime.host();
  await LEGACY.start(isolated(LEGACY));
  await LEGACY.runtime.host();
  const independent = await LEGACY.load();
  const roster = await loadRoster(LEGACY.keyOptions, net.material.relanId);
  const bytes = await writeHistory(LEGACY);
  await assert.rejects(LEGACY.runtime.requestJoin({ host: `127.0.0.1:${HOST.port}` }), { status: 409, code: 'destination_not_empty' });
  assert.equal(HOST.runtime.enrollments().length, 0);
  assert.equal(LEGACY.runtime.status().join, null);
  assert.equal((await LEGACY.load()).keyId, independent.keyId);
  assert.deepEqual(await loadRoster(LEGACY.keyOptions, net.material.relanId), roster);
  const local = openFolderTransport({ directory: LEGACY.origin.paths.origin, store: LEGACY.fixture.store, keyProvider: LEGACY.runtime.keyProvider });
  assert.equal((await local.listHeads()).some(head => head.machine === 'LEGACY' && head.sequence === 1), true);
  assert.ok((await local.readPack('LEGACY', 1)).equals(bytes));
  assert.equal(decodePack(bytes, { keyProvider: LEGACY.runtime.keyProvider }).header.machine, 'LEGACY');
});

test('a first legacy roster retires the old reader key before new history and keeps it retired after restart', { timeout: 30000 }, async t => {
  const net = await network(t, ['HOST', 'LEGACY']), { HOST, LEGACY } = net.machines;
  await HOST.start(isolated(HOST));
  await HOST.runtime.host();
  const fresh = await HOST.load();
  assert.notEqual(fresh.keyId, net.material.keyId);
  assert.equal(fresh.rotation, (net.material.rotation ?? 0) + 1);
  assert.ok(fresh.previous.find(item => item.keyId === net.material.keyId)?.key.equals(net.material.key));
  const bytes = await writeHistory(HOST);
  const stale = openRelanTransport({ address: '127.0.0.1', port: HOST.port, key: net.material.key });
  const current = openRelanTransport({ address: '127.0.0.1', port: HOST.port, key: fresh.key });
  t.after(() => { stale.close(); current.close(); });
  assert.ok((await current.readPack('HOST', 1)).equals(bytes), 'the first host serves its committed new history');
  for (const restarted of [false, true]) {
    if (restarted) {
      await HOST.runtime.close();
      await HOST.start(isolated(HOST));
      await HOST.runtime.host();
      assert.equal((await HOST.load()).keyId, fresh.keyId, 'the first roster does not rotate again after restart');
    }
    await assert.rejects(stale.listHeads(), { status: 401, code: 'unauthorized' });
    await assert.rejects(stale.readPack('HOST', 1), { status: 401, code: 'unauthorized' });
    assert.deepEqual(HOST.runtime.status().roster.members, ['HOST']);
  }
  await LEGACY.start({ ...isolated(LEGACY), timers: { ...TIMERS, initialMs: 5000 } });
  const inherited = await writeHistory(LEGACY);
  assert.equal(await loadRoster(LEGACY.keyOptions, net.material.relanId), null, 'inherited common-key history precedes the first local roster');
  await LEGACY.runtime.requestJoin({ host: `127.0.0.1:${HOST.port}` });
  await eventually(() => HOST.runtime.enrollments().some(item => item.machine === 'LEGACY'), 'the old-key machine did not file its approval ask');
  const ask = HOST.runtime.enrollments().find(item => item.machine === 'LEGACY');
  await HOST.runtime.approveEnrollment({ id: ask.id, binding: ask.binding });
  await eventually(() => LEGACY.runtime.status().join?.phase === 'complete' && LEGACY.runtime.status().lease?.state === 'current', 'the approved machine did not obtain the fresh key and import history');
  assert.equal((await LEGACY.load()).keyId, fresh.keyId);
  assert.ok(LEGACY.runtime.keyProvider(fresh.keyId).equals(fresh.key));
  const imported = await openFolderTransport({ directory: LEGACY.origin.paths.origin, store: LEGACY.fixture.store, keyProvider: LEGACY.runtime.keyProvider }).readPack('HOST', 1);
  assert.ok(imported.equals(bytes));
  assert.equal(decodePack(inherited, { keyProvider: LEGACY.runtime.keyProvider }).header.machine, 'LEGACY', 'inherited common-key history remains readable after approval');
  await assert.rejects(stale.readPack('HOST', 1), { status: 401, code: 'unauthorized' });
});

test('a saved legacy roster retires its old reader key and unapproved identities before serving again', { timeout: 30000 }, async t => {
  const net = await network(t, ['HOST', 'UNAPPROVED']), { HOST, UNAPPROVED } = net.machines;
  await HOST.start({ ...isolated(HOST), timers: { ...TIMERS, initialMs: 5000 } });
  const oldHistory = await writeHistory(HOST);
  const folder = openFolderTransport({ directory: HOST.origin.paths.origin, store: HOST.fixture.store, keyProvider: HOST.runtime.keyProvider });
  const oldHead = (await folder.listHeads()).find(head => head.machine === 'HOST');
  await HOST.runtime.close();
  const first = createRoster({ relanId: net.material.relanId, machine: 'HOST', identity: HOST.identity, legacy: true,
    checkpoints: [{ machine: 'HOST', sequence: 1, digest: headDigest(oldHead) }],
    attested: [{ machine: 'UNAPPROVED', key: UNAPPROVED.identity.public }] });
  const oldRoster = nextRoster(first, { members: [entry('HOST', HOST.identity), entry('UNAPPROVED', UNAPPROVED.identity)] }, signer(HOST.identity));
  await saveRoster(HOST.keyOptions, oldRoster);
  assert.equal((await HOST.load()).rosterGenesis, undefined);
  await HOST.start(isolated(HOST));
  await HOST.runtime.host();
  const fresh = await HOST.load();
  assert.notEqual(fresh.keyId, net.material.keyId);
  assert.equal(fresh.rotation, (net.material.rotation ?? 0) + 1);
  assert.equal(fresh.rosterGenesis, oldRoster.genesis);
  assert.ok(fresh.previous.find(item => item.keyId === net.material.keyId)?.key.equals(net.material.key));
  const stale = openRelanTransport({ address: '127.0.0.1', port: HOST.port, key: net.material.key });
  t.after(() => stale.close());
  for (const restart of ['initial', 'normal restart', 'key saved before roster']) {
    if (restart !== 'initial') {
      await HOST.runtime.close();
      if (restart === 'key saved before roster') await saveRoster(HOST.keyOptions, oldRoster);
      await HOST.start(isolated(HOST));
      await HOST.runtime.host();
    }
    const held = await loadRoster(HOST.keyOptions, net.material.relanId);
    assert.deepEqual(held.members, [entry('HOST', HOST.identity)]);
    assert.equal(held.legacy, false);
    assert.equal(held.genesis, oldRoster.genesis);
    assert.deepEqual(held.checkpoints, oldRoster.checkpoints);
    assert.equal((await HOST.load()).keyId, fresh.keyId, `${restart} must not repeat a completed bootstrap rotation`);
    await assert.rejects(stale.listHeads(), { status: 401, code: 'unauthorized' });
    await assert.rejects(stale.readPack('HOST', 1), { status: 401, code: 'unauthorized' });
    await assert.rejects(requestRekey({ address: '127.0.0.1', port: HOST.port, keyring: net.material, identity: UNAPPROVED.identity,
      machine: 'UNAPPROVED', member: 'HOST', pinned: HOST.identity.public }), { status: 403, code: 'rekey_unknown_member' });
    assert.equal(decodePack(oldHistory, { keyProvider: HOST.runtime.keyProvider }).header.machine, 'HOST');
  }
});

test('an enrollment proves possession of both private identity keys before any approval is available', { timeout: 30000 }, async t => {
  const net = await network(t, ['HOST', 'REAL', 'ATTACKER']), { HOST, REAL, ATTACKER } = net.machines;
  await HOST.start(isolated(HOST));
  await HOST.runtime.host();
  const target = { address: '127.0.0.1', port: HOST.port, network: net.material.relanId };
  for (const [identity, identityKey] of [
    [{ key: REAL.identity.public, sign: ATTACKER.identity.signPublic }, ATTACKER.identity],
    [{ key: REAL.identity.public, sign: REAL.identity.signPublic }, { agree: REAL.identity.agree, sign: ATTACKER.identity.sign }],
  ]) {
    await assert.rejects(beginEnrollment({ ...target, machine: 'REAL', destination: newDestinationId(), identity, identityKey }), { code: 'enrollment_refused' });
    assert.equal(HOST.runtime.enrollments().some(item => item.machine === 'REAL'), false);
    assert.deepEqual(HOST.runtime.status().roster.members, ['HOST']);
  }
  const begun = await beginEnrollment({ ...target, machine: 'REAL', destination: newDestinationId(),
    identity: { key: REAL.identity.public, sign: REAL.identity.signPublic }, identityKey: REAL.identity });
  assert.equal(HOST.runtime.enrollments().some(item => item.id === begun.request.id), true, 'the real private identity reaches approval');
});

test('a running host offers a takeover without adopting or countersigning it', { timeout: 30000 }, async t => {
  const net = await admitted(t), { HOST, STAY } = net.machines;
  const takeover = nextRoster(net.base, { host: 'STAY', hostKey: STAY.identity.signPublic,
    takeover: { from: 'HOST', base: net.base.version } }, signer(STAY.identity));
  let reads = 0;
  const listener = await openRelanListener({ addresses: ['127.0.0.1'], allowLoopback: true, port: STAY.port,
    getKey: () => net.material, transport: { listHeads: async () => [] },
    getState: () => ({ machine: 'STAY', relanId: net.material.relanId, epoch: 1000, hosting: true, preferred: false,
      startedAt: Date.now() - 1000, uptimeMs: 1000, memberKey: STAY.identity.public, rosterVersion: takeover.version,
      rosterHost: 'STAY', rosterLegacy: false, rosterGenesis: takeover.genesis }),
    roster: { getRoster: () => { reads++; return takeover; } } });
  t.after(() => listener.close());
  await HOST.start(isolated(HOST));
  await HOST.runtime.host();
  announce(t, STAY, HOST, net.material);
  await eventually(() => reads > 0 && HOST.runtime.status().takeover?.machine === 'STAY', 'the takeover did not reach the running host');
  await sleep(250);
  const held = await loadRoster(HOST.keyOptions, net.material.relanId);
  assert.equal(held.host, 'HOST');
  assert.equal(held.version, net.base.version);
  assert.equal(held.handoff, null);
});

test('a live member cannot take authority; the current host can explicitly hand it over', { timeout: 30000 }, async t => {
  const net = await admitted(t), { HOST, STAY } = net.machines;
  await HOST.start();
  await HOST.runtime.host();
  await STAY.start();
  await eventually(() => STAY.runtime.status().lease?.state === 'current', 'the admitted member did not reach its host');
  await assert.rejects(STAY.runtime.host(), { code: 'host_handoff_required' });
  assert.equal(HOST.runtime.status().roster.host, 'HOST');
  await HOST.runtime.handoffHost('STAY');
  await eventually(() => [HOST, STAY].every(item => item.runtime.status().roster.host === 'STAY')
    && HOST.runtime.status().lease.state === 'current', 'the current-host handoff did not authenticate on both machines');
  const handed = await loadRoster(STAY.keyOptions, net.material.relanId);
  assert.equal(handed.handoff.from, 'HOST');
  assert.equal(handed.handoff.to, 'STAY');
});

test('the returning old host follows a takeover only after its own person accepts', { timeout: 30000 }, async t => {
  const net = await admitted(t), { HOST, STAY } = net.machines;
  await HOST.start();
  await HOST.runtime.host();
  await STAY.start();
  await eventually(() => STAY.runtime.status().lease?.state === 'current', 'the member did not get its initial lease');
  await HOST.runtime.close();
  await sleep(TIMERS.hostLossMs + 150);
  await STAY.runtime.host();
  await HOST.start();
  await eventually(() => HOST.runtime.status().takeover?.machine === 'STAY', 'the returning host did not wait for acceptance');
  assert.equal(HOST.runtime.status().roster.host, 'HOST');
  await HOST.runtime.acceptHost('STAY');
  await eventually(() => HOST.runtime.status().roster.host === 'STAY' && HOST.runtime.status().lease.state === 'current', 'the explicitly accepted host did not issue a lease');
  assert.equal((await loadRoster(HOST.keyOptions, net.material.relanId)).handoff, null);
});

test('a host offline across twenty handoffs takes the removal roster before installing its current key', { timeout: 30000 }, async t => {
  const middle = Array.from({ length: 19 }, (_, index) => `H${index + 1}`);
  const net = await admitted(t, ['HOST', ...middle, 'LAST', 'OUT']), { HOST, LAST, OUT } = net.machines;
  let current = net.base;
  for (const name of [...middle, 'LAST']) {
    const previous = net.machines[current.host];
    current = nextRoster(current, { host: name, hostKey: net.machines[name].identity.signPublic }, signer(net.machines[name].identity));
    current.handoff = signHandoff(current, previous.name, signer(previous.identity));
  }
  const removed = { ...entry('OUT', OUT.identity), sequence: 0, rotation: 1, at: new Date().toISOString() };
  current = nextRoster(current, { members: current.members.filter(item => item.machine !== 'OUT'), removed: [removed] }, signer(LAST.identity));
  const fresh = newerKey(net.material, [{ machine: 'OUT', sequence: 0, rotation: 1, at: removed.at }]);
  const sent = await keyAnswer(t, net, LAST, fresh, current);
  await HOST.start(isolated(HOST));
  await HOST.runtime.host();
  announce(t, LAST, HOST, fresh);
  await eventually(async () => sent() > 0 && (await HOST.load()).keyId === fresh.keyId, 'the long authenticated handoff chain did not recover its current key');
  const held = await loadRoster(HOST.keyOptions, net.material.relanId);
  assert.equal(held.chain.length, 20);
  assert.equal(held.host, 'LAST');
  assert.equal(held.removed.some(item => item.machine === 'OUT'), true);
  assert.equal(held.members.some(item => item.machine === 'OUT'), false);
  await assert.rejects(requestRekey({ address: '127.0.0.1', port: HOST.port, keyring: net.material, identity: OUT.identity,
    machine: 'OUT', member: 'HOST', pinned: HOST.identity.public }), { code: 'member_put_out' });
});

test('a member offline before a new host joined authenticates that previously unknown host after rotation', { timeout: 30000 }, async t => {
  const net = await network(t, ['HOST', 'LATE', 'OUT', 'NEW']), { HOST, LATE, OUT, NEW } = net.machines;
  const first = createRoster({ relanId: net.material.relanId, machine: 'HOST', identity: HOST.identity, legacy: false });
  const base = nextRoster(first, { members: ['HOST', 'LATE', 'OUT'].map(name => entry(name, net.machines[name].identity)) }, signer(HOST.identity));
  for (const item of [HOST, LATE, OUT]) await saveRoster(item.keyOptions, base);
  assert.equal(base.members.some(item => item.machine === 'NEW'), false);
  await HOST.start(isolated(HOST));
  await HOST.runtime.host();
  await NEW.start(isolated(NEW));
  await NEW.runtime.requestJoin({ host: `127.0.0.1:${HOST.port}` });
  await eventually(() => HOST.runtime.enrollments().some(item => item.machine === 'NEW'), 'the new host candidate did not request approval');
  const ask = HOST.runtime.enrollments().find(item => item.machine === 'NEW');
  await HOST.runtime.approveEnrollment({ id: ask.id, binding: ask.binding });
  await eventually(() => NEW.runtime.status().join?.phase === 'complete' && NEW.runtime.status().lease?.state === 'current', 'the approved new member did not finish joining');
  announce(t, NEW, HOST, net.material);
  await HOST.runtime.handoffHost('NEW');
  await eventually(() => [HOST, NEW].every(item => item.runtime.status().roster.host === 'NEW')
    && HOST.runtime.status().lease.state === 'current', 'the current host did not complete its explicit handoff');
  await NEW.runtime.putOut('OUT');
  const fresh = await NEW.load();
  const current = await loadRoster(NEW.keyOptions, net.material.relanId);
  assert.notEqual(fresh.keyId, net.material.keyId);
  assert.equal(current.removed.some(item => item.machine === 'OUT'), true);
  await HOST.runtime.close();
  await LATE.start(isolated(LATE));
  assert.equal((await loadRoster(LATE.keyOptions, net.material.relanId)).members.some(item => item.machine === 'NEW'), false);
  announce(t, NEW, LATE, fresh);
  await eventually(async () => (await LATE.load()).keyId === fresh.keyId && LATE.runtime.status().roster.host === 'NEW'
    && LATE.runtime.status().lease.state === 'current', 'the offline member could not bootstrap the approved new host from the signed handoff chain');
  const recovered = await loadRoster(LATE.keyOptions, net.material.relanId);
  assert.deepEqual(recovered.members.find(item => item.machine === 'NEW'), entry('NEW', NEW.identity));
  assert.equal(recovered.removed.some(item => item.machine === 'OUT'), true);
  assert.equal(recovered.handoff?.from === 'HOST' || recovered.chain.some(item => item.kind === 'handoff' && item.from === 'HOST' && item.to === 'NEW'), true);
  await assert.rejects(requestRekey({ address: '127.0.0.1', port: NEW.port, keyring: net.material, identity: OUT.identity,
    machine: 'OUT', member: 'NEW', pinned: NEW.identity.public }), { code: 'member_put_out' });
});

test('an unknown rekey responder cannot introduce its own exchange identity with a self-signed roster', { timeout: 15000 }, async t => {
  const net = await network(t, ['HOST', 'LATE', 'STRANGER']), { HOST, LATE, STRANGER } = net.machines;
  const first = createRoster({ relanId: net.material.relanId, machine: 'HOST', identity: HOST.identity, legacy: false });
  const base = nextRoster(first, { members: [entry('HOST', HOST.identity), entry('LATE', LATE.identity)] }, signer(HOST.identity));
  await saveRoster(LATE.keyOptions, base);
  const untrusted = nextRoster(base, { host: 'STRANGER', hostKey: STRANGER.identity.signPublic,
    members: [...base.members, entry('STRANGER', STRANGER.identity)] }, signer(STRANGER.identity));
  const fresh = newerKey(net.material);
  const sealed = await keyAnswer(t, { ...net, base }, STRANGER, fresh, untrusted);
  let challenges = 0;
  await LATE.start({ ...isolated(LATE), onWire: bytes => {
    try {
      const value = JSON.parse(bytes.toString());
      if (value.challenge && value.roster?.host === 'STRANGER') challenges++;
    } catch { /* Non-JSON transport bytes carry no roster challenge. */ }
  } });
  announce(t, STRANGER, LATE, fresh);
  await eventually(() => challenges > 0, 'the unknown responder did not present its unauthenticated roster');
  await sleep(150);
  assert.equal(sealed(), 0, 'an unauthenticated exchange identity never reaches key release');
  assert.equal((await LATE.load()).keyId, net.material.keyId);
  assert.equal(LATE.runtime.keyProvider(fresh.keyId), null);
  assert.equal(LATE.runtime.status().roster.host, 'HOST');
  assert.equal(LATE.runtime.status().takeover, null);
});
