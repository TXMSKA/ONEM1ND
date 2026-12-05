import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { readdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { openOrigin } from '../engine/sync/origin.mjs';
import { encodePack } from '../engine/sync/pack.mjs';
import { createRelanKey, loadRelanKey, saveRelanKey } from '../engine/relan/keys.mjs';
import { openRelanTransport } from '../engine/relan/http.mjs';
import { createRelan } from '../engine/relan/runtime.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

// B21e correction, item 1: putting a computer out of the network. The host makes a new network key and hands it, sealed, only to
// the computers that stay; the computer put out keeps the old key, which no member accepts any more. Everything runs on loopback.
const TIMERS = { initialMs: 300, announceMs: 60, hostLossMs: 1500, tickMs: 25, retryMs: 100, joinPollMs: 60 };

async function eventually(check, message, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 25));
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

const NAMES = ['HOST', 'STAY', 'OUT', 'LATE'];

// Four computers of one network on loopback, each with its own folders, discovery port and listener port.
async function network(t) {
  const runtimes = [];
  t.after(async () => { await Promise.all(runtimes.map(runtime => runtime.close())); });
  const discovery = await freePorts(NAMES.length, 'udp');
  const ports = await freePorts(NAMES.length, 'tcp');
  const probe = await makeCoreFixture({ machine: 'KEYMAKER' });
  const material = await createRelanKey({ localDirectory: probe.paths.localDirectory, store: probe.store });
  await dispose(probe);
  const wire = [];
  const statuses = [];
  const machines = {};
  for (const [index, name] of NAMES.entries()) {
    const fixture = await makeCoreFixture({ machine: name });
    t.after(() => dispose(fixture));
    const keyOptions = { localDirectory: fixture.paths.localDirectory, store: fixture.store, aclRunner: fixture.store.aclRunner };
    await saveRelanKey(keyOptions, material);
    const origin = openOrigin({ store: fixture.store, paths: { ...fixture.paths, origin: path.join(fixture.root, 'mirror') }, machine: name });
    machines[name] = {
      name, fixture, origin, keyOptions, port: ports[index], runtime: null,
      load: () => loadRelanKey(keyOptions),
      async start() {
        const runtime = await createRelan({ origin, machine: name, addresses: ['127.0.0.1'], allowLoopback: true, port: ports[index], now: Date.now,
          discovery: { port: discovery[index], targets: discovery.filter((_, other) => other !== index).map(port => ({ address: '127.0.0.1', port })) },
          timers: TIMERS, onWire: bytes => wire.push(Buffer.from(bytes)), onStatus: value => statuses.push(JSON.stringify(value)) });
        runtimes.push(runtime);
        this.runtime = runtime;
        return runtime;
      },
    };
  }
  return { machines, material, wire, statuses };
}

const sees = (runtime, names) => names.every(name => runtime.status().members.some(member => member.machine === name));

async function formed(t) {
  const net = await network(t);
  const { HOST, STAY, OUT, LATE } = net.machines;
  for (const machine of [HOST, STAY, OUT, LATE]) await machine.start();
  await HOST.runtime.host();
  for (const member of [STAY, OUT, LATE]) {
    await member.runtime.requestJoin({ host: `127.0.0.1:${HOST.port}`, relanId: net.material.relanId });
    await eventually(() => HOST.runtime.enrollments().some(item => item.machine === member.name), 'the host receives the named join request');
    const ask = HOST.runtime.enrollments().find(item => item.machine === member.name);
    await HOST.runtime.approveEnrollment({ id: ask.id, binding: ask.binding });
    await eventually(() => member.runtime.status().lease?.state === 'current' && member.runtime.status().join?.phase === 'complete', 'the approved member finishes importing and receives its roster lease');
  }
  await eventually(() => sees(HOST.runtime, ['STAY', 'OUT', 'LATE']) && [STAY, OUT, LATE].every(machine => machine.runtime.status().host === 'HOST' && sees(machine.runtime, ['HOST'])
    && machine.runtime.status().lease?.state === 'current') && ['HOST', 'STAY', 'OUT', 'LATE'].every(name => HOST.runtime.status().roster?.members.includes(name)),
  'the four computers met, HOST hosts and its roster holds them');
  return net;
}

function secretsIn(buffers, key) {
  const forms = [key, Buffer.from(key.toString('base64url')), Buffer.from(key.toString('base64')), Buffer.from(key.toString('hex'))];
  return buffers.some(buffer => forms.some(form => buffer.includes(form)));
}

test('putting a computer out changes the key and hands it sealed only to the computers that stay', { timeout: 90000 }, async t => {
  const net = await formed(t);
  const { HOST, STAY, OUT, LATE } = net.machines;
  const old = await HOST.load();
  // LATE is off while the key changes.
  await LATE.runtime.close();
  const before = net.wire.length;
  const result = await HOST.runtime.putOut('OUT');
  assert.equal(result.rotation, old.rotation + 1);
  const fresh = await HOST.load();
  assert.notEqual(fresh.keyId, old.keyId, 'the key changes');
  assert.equal(fresh.relanId, old.relanId, 'the network stays the same network');
  assert.equal(fresh.key.equals(old.key), false);
  assert.deepEqual(HOST.runtime.status().out.map(item => item.machine), ['OUT']);
  await eventually(async () => (await STAY.load()).keyId === fresh.keyId, 'the computer that stays receives the new key');
  assert.equal((await STAY.load()).key.equals(fresh.key), true);
  assert.deepEqual(STAY.runtime.status().out.map(item => item.machine), ['OUT'], 'the stayer knows who was put out');
  // The key never crossed the wire in clear, in any form.
  assert.equal(secretsIn(net.wire.slice(before), fresh.key), false, 'the new key is never on the wire in clear');
  // The computer put out keeps the old key and is told it is out.
  await eventually(() => OUT.runtime.status().lastError?.code === 'member_put_out', 'the computer put out is refused the new key');
  assert.equal((await OUT.load()).keyId, old.keyId, 'the computer put out never receives the new key');
  // An offline stayer catches up when it returns, through the same sealed exchange.
  await LATE.start();
  await eventually(async () => (await LATE.load()).keyId === fresh.keyId, 'the offline stayer catches up');
  assert.equal((await OUT.load()).keyId, old.keyId);
  // History written with the old key stays readable to the members; a pack written after the change uses the new key.
  assert.equal(HOST.runtime.keyProvider(old.keyId)?.equals(old.key), true, 'old history stays readable');
  assert.equal(HOST.runtime.encryption().keyId, fresh.keyId);
});

test('the computer put out is refused on read, push and rejoin, unless the person lets it in again', { timeout: 90000 }, async t => {
  const net = await formed(t);
  const { HOST, STAY, OUT } = net.machines;
  const old = await HOST.load();
  await HOST.runtime.putOut('OUT');
  const fresh = await HOST.load();
  await eventually(async () => (await STAY.load()).keyId === fresh.keyId, 'the stayer has the new key');
  // Read and push with the old key: every member refuses.
  for (const member of [HOST, STAY]) {
    const transport = openRelanTransport({ address: '127.0.0.1', port: member.port, key: old.key, timeoutMs: 3000 });
    await assert.rejects(transport.listHeads(), { code: 'unauthorized' }, `${member.name} refuses to list heads`);
    await assert.rejects(transport.getState(), { code: 'unauthorized' });
    const pack = encodePack({ machine: 'OUT', sequence: 1, changes: [], objects: [], encryption: { algorithm: 'aes-256-gcm', keyId: old.keyId }, keyProvider: () => old.key });
    await assert.rejects(transport.writePack('OUT', 1, pack), { code: 'unauthorized' }, `${member.name} refuses a push`);
    transport.close();
  }
  // A member that holds the new key still refuses new history in the name of the computer put out.
  const member = openRelanTransport({ address: '127.0.0.1', port: HOST.port, key: fresh.key, timeoutMs: 3000 });
  const forged = encodePack({ machine: 'OUT', sequence: 1, changes: [], objects: [], encryption: { algorithm: 'aes-256-gcm', keyId: fresh.keyId }, keyProvider: () => fresh.key });
  await assert.rejects(member.writePack('OUT', 1, forged), error => error.status === 403);
  member.close();
  // Rejoining on its own is refused: the sealed exchange answers that it was put out.
  await eventually(() => OUT.runtime.status().lastError?.code === 'member_put_out', 'the rejoin through the key exchange is refused');
  // A new join ask waits for the person and releases nothing before the approval.
  await OUT.runtime.leave();
  await OUT.runtime.requestJoin({ host: `127.0.0.1:${HOST.port}` });
  await eventually(() => HOST.runtime.status().enrollments.some(item => item.machine === 'OUT' && item.returning), 'the join ask reaches the host');
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal((await OUT.load()).keyId, old.keyId, 'nothing is released before the person answers');
  const ask = HOST.runtime.status().enrollments.find(item => item.machine === 'OUT');
  await HOST.runtime.approveEnrollment({ id: ask.id, binding: ask.binding });
  await eventually(async () => (await OUT.load()).keyId === fresh.keyId, 'the person let it in again');
  assert.deepEqual(HOST.runtime.status().out, [], 'it is no longer out');
  assert.equal(OUT.runtime.keyProvider(old.keyId)?.equals(old.key), true, 'it reads the history from before the change');
});

test('the host cannot put itself out, and only the host puts a computer out', { timeout: 60000 }, async t => {
  const net = await formed(t);
  const { HOST, STAY } = net.machines;
  const old = await HOST.load();
  await assert.rejects(HOST.runtime.putOut('HOST'), { status: 409, code: 'put_out_host' });
  await assert.rejects(STAY.runtime.putOut('HOST'), { status: 409, code: 'put_out_host' });
  await assert.rejects(STAY.runtime.putOut('OUT'), { status: 409, code: 'put_out_not_host' });
  await assert.rejects(HOST.runtime.putOut('NOBODY'), { status: 404, code: 'member_unknown' });
  assert.equal((await HOST.load()).keyId, old.keyId, 'a refusal changes nothing');
});

test('nothing secret is written to logs or events while a computer is put out', { timeout: 90000 }, async t => {
  const net = await formed(t);
  const { HOST, STAY, OUT } = net.machines;
  const old = await HOST.load();
  await HOST.runtime.putOut('OUT');
  const fresh = await HOST.load();
  await eventually(async () => (await STAY.load()).keyId === fresh.keyId, 'the stayer has the new key');
  await eventually(() => OUT.runtime.status().lastError?.code === 'member_put_out', 'the computer put out is told');
  const told = [...net.statuses, ...Object.values(net.machines).map(machine => JSON.stringify(machine.runtime.status()))].map(text => Buffer.from(text));
  for (const key of [fresh.key, old.key, net.material.key]) assert.equal(secretsIn(told, key), false, 'no key in a status or event');
  // Only the key file holds the key; every other file of the local folder is free of it.
  for (const machine of [HOST, STAY]) {
    const files = (await readdir(machine.fixture.paths.localDirectory)).filter(name => name !== 'relan-key.json' && name !== 'relan-member.json');
    const bytes = await Promise.all(files.map(name => readFile(path.join(machine.fixture.paths.localDirectory, name)).catch(() => Buffer.alloc(0))));
    assert.equal(secretsIn(bytes, fresh.key), false, `${machine.name}: no key outside the key file`);
  }
});

test('history sealed in the chosen folder before the key change stays readable, and nothing new of the computer put out is taken', { timeout: 60000 }, async t => {
  const { openFolderTransport, replicate } = await import('../engine/sync/replicate.mjs');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { randomBytes, randomUUID } = await import('node:crypto');
  const { hashBytes } = await import('../engine/service/identity.mjs');
  const { packFileName } = await import('../engine/sync/pack.mjs');
  const medium = await mkdtemp(path.join(tmpdir(), 'b21ec-medium-'));
  t.after(() => rm(medium, { recursive: true, force: true }));
  const old = { keyId: randomUUID(), key: randomBytes(32) }, fresh = { keyId: randomUUID(), key: randomBytes(32) };
  const keys = id => id === old.keyId ? old.key : id === fresh.keyId ? fresh.key : null;
  const before = openFolderTransport({ directory: medium, encryption: { algorithm: 'aes-256-gcm', keyId: old.keyId }, keyProvider: id => id === old.keyId ? old.key : null });
  const write = async (transport, machine, sequences, key, sign = head => head) => {
    const packs = [];
    for (const sequence of sequences) {
      const bytes = encodePack({ machine, sequence, changes: [], objects: [], encryption: { algorithm: 'aes-256-gcm', keyId: key.keyId }, keyProvider: () => key.key });
      await transport.writePack(machine, sequence, bytes);
      packs.push({ sequence, file: packFileName(sequence), hash: hashBytes(bytes), bytes: bytes.length });
    }
    await transport.writeHead(sign({ format: 'hivem1nd-head-v1', machine, sequence: sequences.at(-1), updatedAt: new Date().toISOString(), packs })); // Compatibility: stored schemas keep their identifiers.
  };
  // B21e security: what the authors wrote is signed by them; the computer put out still holds the old key, so a head sealed with it is
  // taken only when its author's signature holds. STAY and OUT signed their heads before the change.
  const { signerOf, signHead, headAuthorized } = await import('../engine/relan/roster.mjs');
  const author = name => { const signer = signerOf(randomBytes(32)); return { name, sign: signer.public, key: randomBytes(32).toString('base64url'), identity: { sign: signer.sign } }; };
  const stay = author('STAY'), out = author('OUT');
  const relanId = randomUUID();
  const roster = { relanId, members: [{ machine: 'STAY', key: stay.key, sign: stay.sign }], removed: [{ machine: 'OUT', key: out.key, sign: out.sign, sequence: 1, rotation: 1, at: new Date().toISOString() }], checkpoints: [] };
  const verifyHead = head => headAuthorized(head, roster);
  const signed = (who, head) => signHead(head, { relanId, identity: who.identity });
  await write(before, 'STAY', [1], old, head => signed(stay, head));
  await write(before, 'OUT', [1, 2], old, head => signed(out, head));
  // After the change the folder is read with the new key and the keys before it; what is written is sealed with the new key.
  const unverified = openFolderTransport({ directory: medium, encryption: { algorithm: 'aes-256-gcm', keyId: fresh.keyId, previous: [old.keyId] }, keyProvider: keys });
  assert.deepEqual(await unverified.listHeads(), [], 'a head sealed with the old key is not taken on the old key alone');
  const after = openFolderTransport({ directory: medium, encryption: { algorithm: 'aes-256-gcm', keyId: fresh.keyId, previous: [old.keyId] }, keyProvider: keys, verifyHead });
  assert.deepEqual((await after.listHeads()).map(head => head.machine), ['STAY'], 'the old-key head its author signed is read; OUT past its last held sequence is not');
  assert.ok(await after.readPack('STAY', 1), 'a pack written with the old key is read');
  await write(after, 'HOST', [1], fresh);
  const onlyOld = openFolderTransport({ directory: medium, encryption: { algorithm: 'aes-256-gcm', keyId: old.keyId }, keyProvider: id => id === old.keyId ? old.key : null });
  await assert.rejects(onlyOld.listHeads(), { code: 'unauthenticated_medium' }, 'the old key alone does not open what is sealed with the new one');
  // A member takes the history of the folder its authors signed, except the history of OUT past the sequence its network held when OUT was put out.
  const fixture = await makeCoreFixture({ machine: 'HOST' });
  t.after(() => dispose(fixture));
  const origin = openOrigin({ store: fixture.store, paths: { ...fixture.paths, origin: path.join(fixture.root, 'mirror') }, machine: 'HOST' });
  await replicate({ origin, transport: after, keyProvider: keys, verifyHead, admits: (machine, sequence) => machine !== 'OUT' || sequence <= 1 });
  const local = openFolderTransport({ directory: origin.paths.origin, store: fixture.store, keyProvider: keys });
  assert.deepEqual((await local.listHeads()).map(head => head.machine).sort(), ['STAY'], 'OUT past its last held sequence is not taken');
  // An old-key head in the name of STAY that STAY did not sign (what the computer put out can still seal) is not taken.
  const forged = await mkdtemp(path.join(tmpdir(), 'b21es-forged-'));
  t.after(() => rm(forged, { recursive: true, force: true }));
  await write(openFolderTransport({ directory: forged, encryption: { algorithm: 'aes-256-gcm', keyId: old.keyId }, keyProvider: id => id === old.keyId ? old.key : null }), 'STAY', [1, 2], old,
    head => signed(out, head));
  const reader = openFolderTransport({ directory: forged, encryption: { algorithm: 'aes-256-gcm', keyId: fresh.keyId, previous: [old.keyId] }, keyProvider: keys, verifyHead });
  assert.deepEqual(await reader.listHeads(), [], 'a head signed by another computer than the one it names is not taken');
});
