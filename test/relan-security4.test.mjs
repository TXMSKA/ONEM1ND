import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { createServer } from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { cpaceMultiply } from '../engine/relan/cpace.mjs';
import { openRelanTransport } from '../engine/relan/http.mjs';
import { createRelanKey, loadRelanKey, saveRelanKey } from '../engine/relan/keys.mjs';
import { openMemberIdentity, REKEY_VERSION, requestRekey } from '../engine/relan/rekey.mjs';
import { createRoster, leaseRequest, loadRoster, nextRoster, saveRoster } from '../engine/relan/roster.mjs';
import { createRelan } from '../engine/relan/runtime.mjs';
import { hashBytes } from '../engine/service/identity.mjs';
import { openOrigin } from '../engine/sync/origin.mjs';
import { encodePack, packFileName } from '../engine/sync/pack.mjs';
import { openFolderTransport } from '../engine/sync/replicate.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

// B21e security 4: a put-out holds until its key is written, removals apply on sight, a replayed initiation displaces no challenge.

const TIMERS = { initialMs: 250, announceMs: 60, hostLossMs: 600, tickMs: 20, retryMs: 60, joinPollMs: 60, leaseMs: 1500 };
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
        this.runtime = await createRelan({ origin, machine: name, addresses: ['127.0.0.1'], allowLoopback: true, port, ...isolated(this), timers: TIMERS, ...extra });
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

async function writeHistory(item, sequence) {
  const folder = openFolderTransport({ directory: item.origin.paths.origin, store: item.fixture.store, keyProvider: item.runtime.keyProvider });
  const bytes = encodePack({ machine: item.name, sequence, changes: [], objects: [], encryption: item.runtime.encryption(), keyProvider: item.runtime.keyProvider });
  const previous = (await folder.listHeads()).find(head => head.machine === item.name);
  await folder.writePack(item.name, sequence, bytes);
  await folder.writeHead({ format: 'hivem1nd-head-v1', machine: item.name, sequence, updatedAt: new Date().toISOString(),
    packs: [...(previous?.packs ?? []), { sequence, file: packFileName(sequence), hash: hashBytes(bytes), bytes: bytes.length }] });
  return bytes;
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
  const send = () => udp.send(packet, target.udp, '127.0.0.1', () => {});
  send();
  const timer = setInterval(send, 75);
  t.after(() => { clearInterval(timer); udp.close(); });
}

// A Windows reader that keeps the key file open, so the rename of a new key fails with EPERM until it lets go.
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

test('a put-out whose key file is locked serves nothing, never reports success on the old key, and lands once the lock goes', { timeout: 40000, skip: process.platform !== 'win32' }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT']), { HOST, OUT } = net.machines;
  await HOST.start();
  await HOST.runtime.host();
  const old = await HOST.load();
  const stale = caller(t, HOST, old.key);
  await renew(stale, old.relanId, net.machines.STAY, net.base.version);
  const release = await lockFile(t, path.join(HOST.fixture.paths.localDirectory, 'relan-key.json'));
  await assert.rejects(HOST.runtime.putOut('OUT'), error => ['EPERM', 'EBUSY'].includes(error.code));
  assert.equal((await HOST.load()).keyId, old.keyId, 'the lock held the old key in place');
  const held = await loadRoster(HOST.keyOptions, old.relanId);
  assert.equal(held.removed.some(item => item.machine === 'OUT'), true, 'the removal is held while its key is pending');
  await assert.rejects(stale.listHeads(), error => [401, 503].includes(error.status), 'nothing is served while the old key is current');
  await assert.rejects(renew(stale, old.relanId, OUT, net.base.version), { code: 'member_put_out' });
  await assert.rejects(HOST.runtime.putOut('OUT'), error => ['EPERM', 'EBUSY'].includes(error.code), 'a retry under the lock does not report success');
  await release();
  await eventually(async () => (await HOST.load()).keyId !== old.keyId, 'the pending key was not written once the lock went');
  await assert.rejects(stale.listHeads(), { status: 401 });
  await HOST.runtime.putOut('OUT');
});

test('a removal saved before its key survives a restart pending and the restarted host writes the key before serving', { timeout: 30000 }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT']), { HOST, STAY, OUT } = net.machines;
  const removed = { ...entry('OUT', OUT.identity), sequence: 0, rotation: (net.material.rotation ?? 0) + 1, at: new Date().toISOString() };
  await saveRoster(HOST.keyOptions, nextRoster(net.base, { members: net.base.members.filter(item => item.machine !== 'OUT'), removed: [removed] }, signer(HOST.identity)));
  await HOST.start();
  await HOST.runtime.host();
  await eventually(async () => (await HOST.load()).keyId !== net.material.keyId, 'the restarted host did not write the pending key');
  const fresh = await HOST.load();
  assert.equal(fresh.rotation, removed.rotation);
  assert.equal(fresh.out.some(item => item.machine === 'OUT'), true);
  await assert.rejects(caller(t, HOST, net.material.key).listHeads(), { status: 401 });
  await assert.rejects(requestRekey({ address: '127.0.0.1', port: HOST.port, keyring: net.material, identity: OUT.identity, machine: 'OUT', member: 'HOST',
    pinned: HOST.identity.public }), { code: 'member_put_out' });
  await STAY.start();
  await STAY.runtime.addPeer(`127.0.0.1:${HOST.udp}`);
  announce(t, HOST, STAY, fresh);
  await eventually(async () => (await STAY.load()).keyId === fresh.keyId, 'the stayer did not receive the key the restarted host wrote');
});

test('an old host that authenticates a later roster putting a computer out applies it at once and keeps it across a restart', { timeout: 40000 }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT']), { HOST, STAY, OUT } = net.machines;
  await HOST.start();
  await HOST.runtime.host();
  const out = caller(t, HOST, net.material.key);
  assert.ok((await renew(out, net.material.relanId, OUT, net.base.version)).lease, 'OUT is a member of the old host before the sighting');
  await STAY.start();
  await STAY.runtime.host();
  await STAY.runtime.putOut('OUT');
  const fresh = await STAY.load();
  announce(t, STAY, HOST, fresh);
  await eventually(() => HOST.runtime.status().takeover?.machine === 'STAY', 'the old host did not authenticate the later roster');
  assert.equal(HOST.runtime.status().roster.host, 'HOST', 'the host change still waits for the person');
  assert.equal((await HOST.load()).keyId, net.material.keyId);
  for (const restarted of [false, true]) {
    if (restarted) {
      await HOST.runtime.close();
      await HOST.start();
      assert.equal(HOST.runtime.status().takeover?.machine, 'STAY', 'the authenticated offer survives the restart');
    }
    assert.equal(HOST.runtime.status().out.some(item => item.machine === 'OUT'), true, 'the removal applies before the person accepts');
    const bytes = await writeHistory(HOST, restarted ? 2 : 1);
    const answer = await renew(out, net.material.relanId, OUT, net.base.version);
    assert.equal(answer.lease, undefined, 'the removed computer gets no lease');
    assert.equal(answer.roster.removed.some(item => item.machine === 'OUT'), true, 'it is shown the roster that put it out');
    let read = null;
    try { read = await out.readPack('HOST', restarted ? 2 : 1); } catch { read = null; }
    assert.equal(read?.equals(bytes) === true, false, 'history made after the sighting never reaches the old key');
    await assert.rejects(requestRekey({ address: '127.0.0.1', port: HOST.port, keyring: net.material, identity: OUT.identity, machine: 'OUT', member: 'HOST',
      pinned: HOST.identity.public }), { code: 'member_put_out' });
    // B21e security 5: the waiting take-over blocks no action of the host; only the computer it put out cannot take the network.
    await assert.rejects(HOST.runtime.handoffHost('OUT'), { code: 'member_put_out' });
  }
  await HOST.runtime.acceptHost('STAY');
  await eventually(async () => (await HOST.load()).keyId === fresh.keyId && HOST.runtime.status().roster.host === 'STAY', 'the accepted host change did not bring the current key');
  await assert.rejects(out.listHeads(), { status: 401 });
});

const BASE = Buffer.concat([Buffer.from([9]), Buffer.alloc(31)]);
const rekeyProof = (key, body) => createHmac('sha256', key).update(JSON.stringify([REKEY_VERSION, 'request',
  Object.keys(body).filter(name => name !== 'proof').sort().map(name => [name, body[name]])])).digest('base64url');
const rekeySigned = body => Buffer.from(JSON.stringify([REKEY_VERSION, 'signed',
  Object.keys(body).filter(name => !['signature', 'proof'].includes(name)).sort().map(name => [name, body[name]])]));
function rekeyInit(old, item, member) {
  const body = { version: REKEY_VERSION, network: old.relanId, machine: item.name, member, keyId: old.keyId, rotation: old.rotation ?? 0,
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

test('a replayed lease or key initiation leaves the outstanding challenge in place and the genuine exchange succeeds', { timeout: 30000 }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT']), { HOST, STAY } = net.machines;
  await HOST.start();
  await HOST.runtime.host();
  const lease = (body, key) => post(HOST.port, '/roster/lease', body, key);
  const initLease = () => leaseRequest({ relanId: net.material.relanId, machine: 'STAY', identity: STAY.identity, version: net.base.version, now: Date.now() });
  const captured = initLease();
  const first = await lease(captured, net.material.key);
  assert.equal(first.status, 200);
  for (let round = 0; round < 3; round++) {
    const issued = await lease(initLease(), net.material.key);
    const replay = await lease(captured, net.material.key);
    assert.equal(replay.status, 200);
    assert.equal(replay.json.challenge, first.json.challenge, 'an identical initiation gets the challenge it already has');
    const answer = await lease(leaseRequest({ relanId: net.material.relanId, machine: 'STAY', identity: STAY.identity, version: net.base.version, now: Date.now(),
      challenge: issued.json.challenge }), net.material.key);
    assert.equal(answer.status, 200, `the genuine lease answer of round ${round + 1} was displaced`);
    assert.ok(answer.json.lease);
  }
  const old = await HOST.load();
  const capturedKey = rekeyInit(old, STAY, 'HOST');
  assert.equal((await post(HOST.port, '/rekey/request', capturedKey)).json?.error, 'rekey_current', 'captured before the put-out, when nothing newer existed');
  await HOST.runtime.putOut('OUT');
  for (let round = 0; round < 3; round++) {
    const genuine = rekeyInit(old, STAY, 'HOST');
    const issued = await post(HOST.port, '/rekey/request', genuine);
    const replay = await post(HOST.port, '/rekey/request', capturedKey);
    // B21e security 5: captured while nothing newer existed, its replay after the put-out takes no slot at all.
    assert.equal(replay.json?.error, 'rekey_current');
    assert.equal(replay.json?.sealed, undefined, 'an initiation alone never carries a key');
    const answer = await post(HOST.port, '/rekey/request', rekeyAnswer(genuine, issued.json.challenge, STAY, old.key));
    assert.equal(answer.status, 200, `the genuine key answer of round ${round + 1} was displaced`);
    assert.ok(answer.json.sealed);
  }
  const reused = await post(HOST.port, '/roster/lease', captured, (await HOST.load()).key);
  assert.equal(reused.json?.lease, undefined, 'a replayed initiation alone grants nothing');
});
