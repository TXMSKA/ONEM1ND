import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { readFile as readOnce, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { cpaceMultiply } from '../engine/relan/cpace.mjs';
import { openRelanListener, openRelanTransport } from '../engine/relan/http.mjs';
import { createRelanKey, loadRelanKey, saveRelanKey } from '../engine/relan/keys.mjs';
import { openMemberIdentity, REKEY_VERSION } from '../engine/relan/rekey.mjs';
import { acceptRoster, createRoster, leaseRequest, loadRoster, nextRoster, saveRoster, signHead, validateRoster } from '../engine/relan/roster.mjs';
import { createRelan } from '../engine/relan/runtime.mjs';
import { composeCore } from '../engine/service/service.mjs';
import { hashBytes } from '../engine/service/identity.mjs';
import { openOrigin, withOriginWrite } from '../engine/sync/origin.mjs';
import { decodePack, encodePack, packFileName } from '../engine/sync/pack.mjs';
import { openLedger } from '../engine/sync/limits.mjs';
import { createPulse } from '../engine/sync/pulse.mjs';
import { openFolderTransport } from '../engine/sync/replicate.mjs';
import { openSync, stageTransaction } from '../engine/sync/store.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

// B21e security 5: nothing new under an old key, answers bound when they are sent, no freeze by one member, replays never evict a
// challenge, and a saved sighting that was edited is refused.

const TIMERS = { initialMs: 250, announceMs: 60, hostLossMs: 600, tickMs: 20, retryMs: 60, joinPollMs: 60, leaseMs: 1500 };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// The service replaces a pack by renaming; on Windows a read that meets the rename gets EBUSY or EPERM for a moment, so it is read again.
// Any other error (a file that is not there) is the caller's.
async function readFile(file, ...options) {
  for (let attempt = 0; ; attempt += 1) {
    try { return await readOnce(file, ...options); }
    catch (error) {
      if (!['EBUSY', 'EPERM'].includes(error.code) || attempt >= 100) throw error;
      await sleep(20);
    }
  }
}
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

// Machines that hold one network key and one roster in which the host approved every one of them.
async function admitted(t, names) {
  const machines = {}, runtimes = [];
  t.after(async () => {
    await Promise.allSettled(runtimes.map(runtime => runtime.close()));
    for (const item of Object.values(machines)) await dispose(item.fixture);
  });
  let material;
  for (const name of names) {
    const fixture = await makeCoreFixture({ machine: name });
    const keyOptions = { localDirectory: fixture.paths.localDirectory, store: fixture.store };
    material ??= await createRelanKey(keyOptions);
    await saveRelanKey(keyOptions, material);
    const identity = await openMemberIdentity(keyOptions);
    const origin = openOrigin({ store: fixture.store, paths: { ...fixture.paths, origin: path.join(fixture.root, 'mirror') }, machine: name });
    const port = await freePort(), udp = await freePort('udp');
    machines[name] = { name, fixture, origin, keyOptions, identity, port, udp, runtime: null, load: () => loadRelanKey(keyOptions),
      async start(extra = {}) {
        this.runtime = await createRelan({ origin, machine: name, addresses: ['127.0.0.1'], allowLoopback: true, port, ...isolated(this), timers: TIMERS, ...extra,
          ...(extra.timers ? { timers: { ...TIMERS, ...extra.timers } } : {}) });
        origin.keyProvider = this.runtime.keyProvider;
        runtimes.push(this.runtime);
        return this.runtime;
      } };
  }
  const host = machines[names[0]];
  const first = createRoster({ relanId: material.relanId, machine: host.name, identity: host.identity, legacy: false });
  const base = nextRoster(first, { members: names.map(name => entry(name, machines[name].identity)) }, signer(host.identity));
  for (const item of Object.values(machines)) await saveRoster(item.keyOptions, base);
  return { machines, material, base };
}

function caller(t, target, key) {
  const transport = openRelanTransport({ address: '127.0.0.1', port: target.port, key, timeoutMs: 3000 });
  t.after(() => transport.close());
  return transport;
}

async function renew(transport, relanId, item, version) {
  const issued = await transport.requestLease(leaseRequest({ relanId, machine: item.name, identity: item.identity, version, now: Date.now() }));
  return transport.requestLease(leaseRequest({ relanId, machine: item.name, identity: item.identity, version, now: Date.now(), challenge: issued.challenge }));
}

function announce(t, source, target, material) {
  const udp = createSocket('udp4');
  const packet = Buffer.from(JSON.stringify({ format: 'hivem1nd-relan-v1', relanId: material.relanId, host: source.name, epoch: 1000, port: source.port }));
  let stopped = false;
  const send = () => { if (!stopped) udp.send(packet, target.udp, '127.0.0.1', () => {}); };
  send();
  const timer = setInterval(send, 75);
  const stop = () => { if (stopped) return; stopped = true; clearInterval(timer); udp.close(); };
  t.after(stop);
  return stop;
}

// One admitted member signs a take-over of the live host and a version that puts `removed` out, and shows them from its port.
async function forgeTakeover(t, net, target, proposer = 'STAY', removed = ['OUT']) {
  const source = net.machines[proposer];
  let offered = nextRoster(net.base, { host: proposer, hostKey: source.identity.signPublic, legacy: false, takeover: { from: net.base.host, base: net.base.version } }, signer(source.identity));
  offered = validateRoster(JSON.parse(JSON.stringify(nextRoster(offered, { members: offered.members.filter(item => !removed.includes(item.machine)),
    removed: removed.map(name => ({ ...entry(name, net.machines[name].identity), sequence: 0, rotation: 1, at: new Date().toISOString() })) }, signer(source.identity)))));
  assert.equal(acceptRoster(offered, net.base), 'offer');
  const listener = await openRelanListener({ addresses: ['127.0.0.1'], allowLoopback: true, port: source.port, getKey: () => net.material, transport: { listHeads: async () => [] },
    getState: () => ({ machine: proposer, relanId: net.material.relanId, epoch: 1000, preferred: false, hosting: true, startedAt: Date.now() - 1000, uptimeMs: 1000,
      memberKey: source.identity.public, rosterVersion: offered.version, rosterHost: proposer, rosterLegacy: false, rosterGenesis: offered.genesis }),
    roster: { getRoster: () => offered, handleLease: async () => { throw Object.assign(new Error('unavailable'), { status: 409, code: 'roster_not_host' }); } } });
  t.after(() => listener.close());
  const stop = announce(t, source, target, net.material);
  await eventually(() => target.runtime.status().takeover?.version === offered.version && target.runtime.status().out.some(item => item.machine === removed[0]),
    'the forged removal was not sighted');
  return { offered, listener, stop };
}

async function writeHistory(item, sequence, key, raw = Buffer.from(`history ${item.name}/${sequence} ${randomUUID()}`)) {
  const folder = openFolderTransport({ directory: item.origin.paths.origin, store: item.fixture.store, keyProvider: id => id === key.keyId ? key.key : item.runtime?.keyProvider(id) });
  const hash = hashBytes(raw);
  const bytes = encodePack({ machine: item.name, sequence, changes: [{ format: 'hivem1nd-change-v1', id: randomUUID(), machine: item.name, at: new Date().toISOString(),
    target: { kind: 'mind', path: `user/s5-${sequence}.txt` }, operation: 'put', hash, size: raw.length, baseHash: null, messageId: null, transactionId: null }],
  objects: [{ hash, raw }], encryption: { algorithm: 'aes-256-gcm', keyId: key.keyId }, keyProvider: () => key.key });
  const previous = (await folder.listHeads()).find(head => head.machine === item.name);
  const head = signHead({ format: 'hivem1nd-head-v1', machine: item.name, sequence, updatedAt: new Date().toISOString(),
    packs: [...(previous?.packs ?? []), { sequence, file: packFileName(sequence), hash: hashBytes(bytes), bytes: bytes.length }] }, { relanId: key.relanId, identity: item.identity });
  await folder.writePack(item.name, sequence, bytes);
  await folder.writeHead(head);
  return bytes;
}

// The publisher of the service (service.mjs): the runtime's encryption and key provider, published only while it says so.
async function publish(t, item, raw) {
  const sync = openSync({ store: item.fixture.store, paths: item.fixture.paths, now: Date.now });
  const ledger = openLedger({ store: item.fixture.store, paths: item.fixture.paths, now: Date.now, machine: item.name });
  const pulse = createPulse({ sync, origin: item.origin, ledger, now: Date.now, setTimeout, clearTimeout, encryption: () => item.runtime.encryption(),
    keyProvider: id => item.runtime.keyProvider(id), ready: () => item.runtime.status().publishing === true });
  t.after(() => pulse.close());
  const changes = await stageTransaction(sync, [{ target: { kind: 'mind', path: `user/s5-${randomUUID()}.txt` }, bytes: raw }]);
  await pulse.changed(changes.map(change => change.id));
  return pulse.flush();
}

function opens(bytes, ring, raw) {
  try { return [...decodePack(bytes, { keyProvider: id => id === ring.keyId ? ring.key : null }).objects.values()].some(value => value.equals(raw)); } catch { return false; }
}

async function lockFile(t, file) {
  const script = `$h = [IO.File]::Open('${file.replaceAll("'", "''")}', 'Open', 'Read', 'Read'); [Console]::Out.WriteLine('LOCKED'); [Console]::Out.Flush(); [void][Console]::In.ReadLine(); $h.Dispose()`;
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', bytes => { output += bytes; });
  const ended = new Promise(resolve => child.once('exit', resolve));
  const release = async () => { if (!child.stdin.writableEnded) child.stdin.end('\n'); if (child.exitCode === null) await ended; };
  t.after(release);
  await eventually(() => output.includes('LOCKED') || child.exitCode !== null, 'the lock helper did not start');
  assert.ok(output.includes('LOCKED'), 'the lock helper could not open the key file');
  return release;
}

test('F1: work published while a put-out waits for its key is sealed with a key the computer put out never had, and leaves under the new key', { timeout: 40000, skip: process.platform !== 'win32' }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT']), { HOST, STAY } = net.machines;
  const medium = path.join(HOST.fixture.root, 'shared');
  await HOST.start({ medium, timers: { mediumMs: 100, leaseMs: 60000 } });
  await HOST.runtime.host();
  await renew(caller(t, HOST, net.material.key), net.material.relanId, STAY, net.base.version);
  const release = await lockFile(t, path.join(HOST.fixture.paths.localDirectory, 'relan-key.json'));
  await assert.rejects(HOST.runtime.putOut('OUT'), error => ['EPERM', 'EBUSY'].includes(error.code));
  assert.notEqual(HOST.runtime.encryption().keyId, net.material.keyId, 'nothing new is sealed with the old key while the put-out is pending');
  const raw = Buffer.from(`made while the put-out was pending ${randomUUID()}`);
  assert.equal((await publish(t, HOST, raw)).published, true, 'local work is kept, sealed with the hold key');
  const local = await readFile(path.join(HOST.origin.paths.origin, 'machines', 'HOST', 'packs', packFileName(1)));
  assert.equal(opens(local, net.material, raw), false, 'the old key does not open what the window published');
  await release();
  await eventually(async () => (await HOST.load()).keyId !== net.material.keyId, 'the pending key did not land', 15000);
  const fresh = await HOST.load();
  await eventually(async () => opens(await readFile(path.join(HOST.origin.paths.origin, 'machines', 'HOST', 'packs', packFileName(1))), fresh, raw),
    'the window pack was not sealed again under the new key');
  await renew(caller(t, HOST, fresh.key), fresh.relanId, STAY, (await loadRoster(HOST.keyOptions, fresh.relanId)).version).catch(() => null);
  const exported = path.join(medium, 'machines', 'HOST', 'packs', packFileName(1));
  await eventually(async () => Boolean(await readFile(exported).catch(() => null)), 'the folder export did not resume under the new key', 15000);
  const bytes = await readFile(exported);
  assert.equal(opens(bytes, net.material, raw), false, 'the folder never carries the window pack under the old key');
  assert.equal(opens(bytes, fresh, raw), true, 'the stayers read it with the new key');
});

// B21e hang: the hold key is written before the roster that opens its window lands. A tick that ran in that gap saw a closed window,
// sealed the key away, and the window opened without one: publication failed and a teardown that disposed the fixture before
// unlocking the key file waited forever. A 1 ms tick makes the gap all but certain to be hit.
test('F1: a tick between the hold key and the roster that opens its window does not drop the hold key', { timeout: 40000, skip: process.platform !== 'win32' }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT']), { HOST, STAY } = net.machines;
  await HOST.start({ timers: { tickMs: 1, leaseMs: 60000 } });
  await HOST.runtime.host();
  await renew(caller(t, HOST, net.material.key), net.material.relanId, STAY, net.base.version);
  const release = await lockFile(t, path.join(HOST.fixture.paths.localDirectory, 'relan-key.json'));
  try {
    await assert.rejects(HOST.runtime.putOut('OUT'), error => ['EPERM', 'EBUSY'].includes(error.code));
    await sleep(100);
    let sealed = null;
    assert.doesNotThrow(() => { sealed = HOST.runtime.encryption(); }, 'the window has its hold key');
    assert.notEqual(sealed.keyId, net.material.keyId);
    const raw = Buffer.from(`made in the window ${randomUUID()}`);
    assert.equal((await publish(t, HOST, raw)).published, true, 'local work is kept, sealed with the hold key');
  } finally {
    await release();
  }
  await eventually(async () => (await HOST.load()).keyId !== net.material.keyId, 'the pending key did not land', 15000);
});

test('F1: work published after a removal sighting is sealed with the hold key and sealed again with the key of the accepted host', { timeout: 40000 }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT']), { HOST, STAY, OUT } = net.machines;
  const medium = path.join(HOST.fixture.root, 'shared');
  await HOST.start({ medium, timers: { mediumMs: 100, leaseMs: 60000 } });
  await HOST.runtime.host();
  await renew(caller(t, HOST, net.material.key), net.material.relanId, OUT, net.base.version);
  await STAY.start({ timers: { leaseMs: 60000 } });
  await STAY.runtime.host();
  await STAY.runtime.putOut('OUT');
  const fresh = await STAY.load();
  announce(t, STAY, HOST, fresh);
  await eventually(() => HOST.runtime.status().takeover?.machine === 'STAY' && HOST.runtime.status().out.some(item => item.machine === 'OUT'), 'the removal was not sighted');
  assert.notEqual(HOST.runtime.encryption().keyId, net.material.keyId);
  const raw = Buffer.from(`made after the sighting ${randomUUID()}`);
  assert.equal((await publish(t, HOST, raw)).published, true);
  const exported = path.join(medium, 'machines', 'HOST', 'packs', packFileName(1));
  assert.equal(await readFile(exported).catch(() => null), null, 'nothing new is exported while the sighting is unsettled');
  await HOST.runtime.acceptHost('STAY');
  await eventually(async () => (await HOST.load()).keyId === fresh.keyId && HOST.runtime.status().lease?.state === 'current', 'the accepted host did not bring its key', 20000);
  HOST.runtime.wake();
  await eventually(async () => Boolean(await readFile(exported).catch(() => null)), 'the folder export did not resume', 15000);
  const bytes = await readFile(exported);
  assert.equal(opens(bytes, net.material, raw), false);
  assert.equal(opens(bytes, fresh, raw), true);
});

test('F2: a read admitted before a sighting is answered with the bound of the moment it answers', { timeout: 30000 }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT']), { HOST, STAY } = net.machines;
  await HOST.start({ timers: { leaseMs: 60000 } });
  await HOST.runtime.host();
  const reader = caller(t, HOST, net.material.key);
  await renew(reader, net.material.relanId, STAY, net.base.version);
  const first = await writeHistory(HOST, 1, net.material);
  // The second pack is written under the writer lock the waiting read is queued behind, once the removal was sighted.
  const raw = Buffer.from(`created after the sighting ${randomUUID()}`), hash = hashBytes(raw);
  const second = encodePack({ machine: 'HOST', sequence: 2, changes: [{ format: 'hivem1nd-change-v1', id: randomUUID(), machine: 'HOST', at: new Date().toISOString(),
    target: { kind: 'mind', path: 'user/s5-inflight.txt' }, operation: 'put', hash, size: raw.length, baseHash: null, messageId: null, transactionId: null }],
  objects: [{ hash, raw }], encryption: { algorithm: 'aes-256-gcm', keyId: net.material.keyId }, keyProvider: () => net.material.key });
  const head = signHead({ format: 'hivem1nd-head-v1', machine: 'HOST', sequence: 2, updatedAt: new Date().toISOString(),
    packs: [{ sequence: 1, file: packFileName(1), hash: hashBytes(first), bytes: first.length }, { sequence: 2, file: packFileName(2), hash: hashBytes(second), bytes: second.length }] },
  { relanId: net.material.relanId, identity: HOST.identity });
  const own = path.join(HOST.origin.paths.origin, 'machines', 'HOST');
  let release, acquired;
  const ready = new Promise(resolve => { acquired = resolve; }), gate = new Promise(resolve => { release = resolve; });
  const writing = withOriginWrite(HOST.origin.paths.origin, 'HOST', async () => {
    acquired(); await gate;
    await writeFile(path.join(own, 'packs', packFileName(2)), second);
    await writeFile(path.join(own, 'head.json'), JSON.stringify(head));
  });
  t.after(() => { release(); return writing; });
  await ready;
  const waiting = reader.readPack('HOST', 2).catch(error => error);
  await sleep(200);
  await STAY.start({ timers: { leaseMs: 60000 } });
  await STAY.runtime.host();
  await STAY.runtime.putOut('OUT');
  announce(t, STAY, HOST, await STAY.load());
  await eventually(() => HOST.runtime.status().out.some(item => item.machine === 'OUT'), 'the removal was not sighted');
  release();
  await writing;
  const answer = await waiting;
  assert.equal(answer === null || answer instanceof Error, true, 'the waiting read returned history made after the sighting');
  assert.equal(await reader.readPack('HOST', 2), null);
});

test('F3: a forged take-over of a live host blocks nothing; the host puts the forger out, hands off, and keeps hosting', { timeout: 45000 }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT']), { HOST } = net.machines;
  await HOST.start();
  await HOST.runtime.host();
  await renew(caller(t, HOST, net.material.key), net.material.relanId, net.machines.OUT, net.base.version);
  await forgeTakeover(t, net, HOST);
  await sleep(TIMERS.hostLossMs);
  assert.equal(HOST.runtime.status().host, 'HOST', 'the live host does not yield to the computer that claims to have taken it over');
  assert.equal(HOST.runtime.status().roster.host, 'HOST');
  await HOST.runtime.putOut('STAY');
  assert.equal(HOST.runtime.status().takeover, null, 'putting out the forger ends its offer');
  // CHANGED BY DECISION (2026-11-15, brief-b21e-security7.md): "when the person puts out the computer that proposed a host change, the
  // computers its offers named stay out ... Each named computer comes back only through an approved join." Old assertion: OUT was no
  // longer out after the forger's put-out. New: OUT holds no lease, the key it holds reads nothing, and an approved join admits it.
  const fresh = await HOST.load();
  assert.equal(HOST.runtime.status().out.some(item => item.machine === 'OUT'), true, 'the computer the forger named stays out');
  await assert.rejects(renew(caller(t, HOST, fresh.key), fresh.relanId, net.machines.OUT, HOST.runtime.status().roster.version), { code: 'member_put_out' });
  await assert.rejects(caller(t, HOST, net.material.key).listHeads(), 'the key OUT holds reads nothing');
  const { OUT } = net.machines;
  await OUT.start();
  await OUT.runtime.leave();
  await OUT.runtime.requestJoin({ host: `127.0.0.1:${HOST.port}`, relanId: fresh.relanId });
  await eventually(() => HOST.runtime.enrollments().some(item => item.machine === 'OUT'), 'the join ask of OUT did not reach the host');
  const ask = HOST.runtime.enrollments().find(item => item.machine === 'OUT');
  await HOST.runtime.approveEnrollment({ id: ask.id, binding: ask.binding });
  await eventually(() => HOST.runtime.status().roster.members.includes('OUT') && OUT.runtime.status().join?.phase === 'complete', 'the approved join did not admit OUT', 20000);
  await HOST.runtime.handoffHost('OUT');
});

test('F3: reject-host drops the sighting, keeps the host and survives a restart while the forger still shows its offer', { timeout: 30000 }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT']), { HOST } = net.machines;
  const fixture = await makeCoreFixture({ machine: 'SERVICE' });
  const core = await composeCore({ store: fixture.store, paths: fixture.paths, projects: [], interfaces: () => [] });
  t.after(async () => { await core.http.close(); await dispose(fixture); });
  await HOST.start();
  await HOST.runtime.host();
  core.runtime.relan = HOST.runtime;
  await forgeTakeover(t, net, HOST);
  const token = core.credentials.issue({ audience: 'desktop' }).token;
  const answer = await fetch(`http://127.0.0.1:${core.http.port}/api/v1/relan`, { method: 'POST', body: JSON.stringify({ action: 'reject-host', machine: 'STAY' }),
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', origin: `http://127.0.0.1:${core.http.port}`, 'idempotency-key': randomUUID() } });
  assert.equal(answer.status, 200, await answer.clone().text());
  assert.equal(HOST.runtime.status().takeover, null, 'the service action rejected the host change');
  assert.equal(HOST.runtime.status().roster.host, 'HOST');
  assert.equal(HOST.runtime.status().out.some(item => item.machine === 'OUT'), false);
  await sleep(TIMERS.hostLossMs);
  assert.equal(HOST.runtime.status().takeover, null, 'a rejected host change is not seen again');
  await HOST.runtime.close();
  await HOST.start();
  await HOST.runtime.host();
  await sleep(TIMERS.hostLossMs);
  assert.equal(HOST.runtime.status().takeover, null, 'the rejection survives a restart');
  assert.equal(HOST.runtime.status().out.some(item => item.machine === 'OUT'), false);
  await HOST.runtime.putOut('STAY');
});

test('F3: an unsettled take-over expires on the host as the host\'s own put-out of the computers it named', { timeout: 30000 }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT']), { HOST } = net.machines;
  await HOST.start({ timers: { takeoverMs: 1500 } });
  await HOST.runtime.host();
  await renew(caller(t, HOST, net.material.key), net.material.relanId, net.machines.STAY, net.base.version);
  await forgeTakeover(t, net, HOST);
  await eventually(() => HOST.runtime.status().takeover === null && HOST.runtime.status().roster.version > net.base.version, 'the take-over did not expire', 8000);
  const held = await loadRoster(HOST.keyOptions, net.material.relanId);
  assert.equal(held.host, 'HOST');
  assert.equal(held.removed.some(item => item.machine === 'OUT'), true, 'the computer it named stays out');
  assert.equal(held.members.some(item => item.machine === 'STAY'), true, 'nobody else is put out');
  await eventually(async () => (await HOST.load()).keyId !== net.material.keyId, 'the expiry did not rotate the key');
});

const BASE = Buffer.concat([Buffer.from([9]), Buffer.alloc(31)]);
const rekeyProof = (key, body) => createHmac('sha256', key).update(JSON.stringify([REKEY_VERSION, 'request',
  Object.keys(body).filter(name => name !== 'proof').sort().map(name => [name, body[name]])])).digest('base64url');
const rekeySigned = body => Buffer.from(JSON.stringify([REKEY_VERSION, 'signed',
  Object.keys(body).filter(name => !['signature', 'proof'].includes(name)).sort().map(name => [name, body[name]])]));
function rekeyInit(old, item) {
  const body = { version: REKEY_VERSION, network: old.relanId, machine: item.name, member: 'HOST', keyId: old.keyId, rotation: old.rotation ?? 0,
    identity: item.identity.public, publicKey: cpaceMultiply(randomBytes(32), BASE).toString('base64url'), nonce: randomBytes(16).toString('base64url'), time: Date.now() };
  body.signature = item.identity.sign(rekeySigned(body));
  body.proof = rekeyProof(old.key, body);
  return body;
}
function rekeyAnswer(init, challenge, item, key) {
  const body = { ...init, challenge };
  body.signature = item.identity.sign(rekeySigned(body));
  body.proof = rekeyProof(key, body);
  return body;
}
async function post(port, route, value, key = null) {
  const body = Buffer.from(JSON.stringify(value));
  const time = String(Date.now()), nonce = randomBytes(18).toString('base64url');
  const headers = { 'content-type': 'application/json', 'content-length': body.length };
  if (key) Object.assign(headers, { 'x-hivem1nd-time': time, 'x-hivem1nd-nonce': nonce,
    'x-hivem1nd-signature': createHmac('sha256', key).update(['POST', route, createHash('sha256').update(body).digest('hex'), time, nonce].join('\n')).digest('hex') });
  const response = await fetch(`http://127.0.0.1:${port}${route}`, { method: 'POST', headers, body });
  return { status: response.status, json: await response.json().catch(() => null) };
}

test('F4: eight captured lease or key initiations replayed never evict a genuine outstanding challenge', { timeout: 30000 }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT']), { HOST, STAY } = net.machines;
  await HOST.start();
  await HOST.runtime.host();
  const lease = body => post(HOST.port, '/roster/lease', body, net.material.key);
  const init = () => leaseRequest({ relanId: net.material.relanId, machine: 'STAY', identity: STAY.identity, version: net.base.version, now: Date.now() });
  const captured = [];
  for (let i = 0; i < 8; i++) { const body = init(); assert.equal((await lease(body)).status, 200); captured.push(body); }
  for (let round = 0; round < 3; round++) {
    const issued = await lease(init());
    for (const body of captured) assert.equal((await lease(body)).status, 200);
    const answer = await lease(leaseRequest({ relanId: net.material.relanId, machine: 'STAY', identity: STAY.identity, version: net.base.version, now: Date.now(), challenge: issued.json.challenge }));
    assert.equal(answer.status, 200, `the genuine lease answer of round ${round + 1} was evicted`);
  }
  const old = await HOST.load();
  // Captured while nothing newer existed (refused then), and captured after the put-out (each given its challenge).
  const keys = [];
  for (let i = 0; i < 8; i++) { const body = rekeyInit(old, STAY); assert.equal((await post(HOST.port, '/rekey/request', body)).json?.error, 'rekey_current'); keys.push(body); }
  await HOST.runtime.putOut('OUT');
  for (let i = 0; i < 8; i++) { const body = rekeyInit(old, STAY); assert.equal((await post(HOST.port, '/rekey/request', body)).status, 200); keys.push(body); }
  for (let round = 0; round < 3; round++) {
    const genuine = rekeyInit(old, STAY), issued = await post(HOST.port, '/rekey/request', genuine);
    for (const body of keys) { const replay = await post(HOST.port, '/rekey/request', body); assert.equal(replay.json?.sealed, undefined); }
    const answer = await post(HOST.port, '/rekey/request', rekeyAnswer(genuine, issued.json.challenge, STAY, old.key));
    assert.equal(answer.status, 200, `the genuine key answer of round ${round + 1} was evicted`);
    assert.ok(answer.json.sealed);
  }
});

test('F5: a sighting file whose frozen heads were edited, or that is unsigned, is refused and serves nothing past the removal', { timeout: 30000 }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT']), { HOST, STAY } = net.machines;
  await HOST.start({ timers: { leaseMs: 60000 } });
  await HOST.runtime.host();
  const reader = caller(t, HOST, net.material.key);
  await renew(reader, net.material.relanId, STAY, net.base.version);
  const first = await writeHistory(HOST, 1, net.material);
  const attack = await forgeTakeover(t, net, HOST);
  assert.ok((await reader.readPack('HOST', 1)).equals(first), 'history from before the sighting stays readable');
  attack.stop();
  await attack.listener.close();
  const file = path.join(HOST.fixture.paths.localDirectory, 'relan-sighting.json');
  for (const edit of [saved => ({ ...saved, heads: [['HOST', 999]] }), saved => { const { signature: _signature, ...rest } = saved; return rest; }]) {
    await HOST.runtime.close();
    await writeFile(file, JSON.stringify(edit(JSON.parse(await readFile(file, 'utf8')))));
    await HOST.start({ timers: { leaseMs: 60000 } });
    await HOST.runtime.host();
    assert.equal(HOST.runtime.status().out.some(item => item.machine === 'OUT'), true, 'the authenticated removal still applies');
    await renew(reader, net.material.relanId, STAY, net.base.version);
    assert.equal(await reader.readPack('HOST', 1), null, 'nothing is served past the removal once the file was edited');
    const rewritten = JSON.parse(await readFile(file, 'utf8'));
    assert.deepEqual(rewritten.heads, [], 'the refused bounds are replaced by the empty bound, signed again');
    assert.equal(typeof rewritten.signature, 'string');
  }
});
