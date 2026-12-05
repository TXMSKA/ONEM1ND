import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { request } from 'node:http';
import { createServer } from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { hashBytes } from '../engine/service/identity.mjs';
import { openRelanListener } from '../engine/relan/http.mjs';
import { createRelanKey, loadRelanKey, saveRelanKey } from '../engine/relan/keys.mjs';
import { createRekeyHost, openMemberIdentity, requestRekey } from '../engine/relan/rekey.mjs';
import { acceptRoster, countersign, createRoster, headAuthorized, headDigest, LEASE_MS, leaseRequest, legacyEntry, loadRoster, nextRoster, readLease,
  signerOf, signHandoff, signHead, signLease, validateRoster } from '../engine/relan/roster.mjs';
import { createRelan } from '../engine/relan/runtime.mjs';
import { openOrigin } from '../engine/sync/origin.mjs';
import { encodePack, packFileName } from '../engine/sync/pack.mjs';
import { openFolderTransport } from '../engine/sync/replicate.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

// B21e security 2: approved roster admissions, take-overs that keep the membership, the chain of hosts, the exact history of a computer
// put out, author proofs at the listener, the monotonic lease, rekey behind the lease and the bounded host. Loopback fixtures only.
const TIMERS = { initialMs: 250, announceMs: 75, hostLossMs: 1200, tickMs: 25, retryMs: 100, joinPollMs: 70, leaseMs: 1500 };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function eventually(check, message, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(25);
  }
  assert.fail(message);
}

function identity() {
  const signer = signerOf(randomBytes(32));
  return { public: randomBytes(32).toString('base64url'), signPublic: signer.public, sign: signer.sign, signer };
}
const entry = (machine, id) => ({ machine, key: id.public, sign: id.signPublic });
const putOutEntry = (machine, id, extra = {}) => ({ ...entry(machine, id), sequence: 0, rotation: 1, at: new Date().toISOString(), ...extra });

function rosters() {
  const ids = Object.fromEntries(['HOST', 'STAY', 'LAST', 'LATE', 'OUT', 'GHOST'].map(name => [name, identity()]));
  const first = createRoster({ relanId: randomUUID(), machine: 'HOST', identity: ids.HOST, legacy: false });
  const base = nextRoster(first, { members: [...first.members, ...['STAY', 'LAST', 'LATE', 'OUT'].map(name => entry(name, ids[name]))] }, ids.HOST.signer);
  return { ids, base };
}
const wire = value => validateRoster(JSON.parse(JSON.stringify(value)));

// ---- unit: the roster

test('a first roster takes no computer on its own request, including attested names and copied public keys', () => {
  const ids = { HOST: identity(), STAY: identity(), OLD: identity() };
  const attested = createRoster({ relanId: randomUUID(), machine: 'HOST', identity: ids.HOST, legacy: true,
    attested: [{ machine: 'OLD', key: null }, { machine: 'STAY', key: ids.STAY.public }] });
  const ask = (machine, id) => ({ machine, key: id.public, sign: id.signPublic });
  assert.equal(legacyEntry(attested, ask('STAY', ids.STAY)), false, 'a remembered identity still needs approval');
  assert.equal(legacyEntry(attested, ask('STAY', identity())), false);
  assert.equal(legacyEntry(attested, ask('OLD', identity())), false, 'history grants no membership');
  assert.equal(legacyEntry(attested, ask('SHADOW', identity())), false);
  assert.equal(legacyEntry(attested, { ...ask('STAY', identity()), key: ids.STAY.public }), false, 'a copied public key grants no identity binding');
  const alone = createRoster({ relanId: randomUUID(), machine: 'HOST', identity: ids.HOST, legacy: true, attested: [] });
  assert.equal(legacyEntry(alone, ask('STAY', ids.STAY)), false, 'the first computer also needs approval');
  const taken = nextRoster(alone, { members: [...alone.members, entry('STAY', ids.STAY)] }, ids.HOST.signer);
  assert.equal(legacyEntry(taken, ask('SHADOW', identity())), false);
  assert.equal(legacyEntry(nextRoster(attested, { legacy: false }, ids.HOST.signer), ask('STAY', ids.STAY)), false);
  assert.equal(validateRoster(nextRoster(attested, { legacy: false }, ids.HOST.signer)).attested, undefined, 'the attested names go when the first roster closes');
  assert.throws(() => validateRoster({ ...attested, attested: [...attested.attested, { machine: 'GHOST', key: null }] }), { code: 'invalid_relan_roster' }, 'the attested names are signed');
});

test('a take-over keeps the membership of the version it replaces, or nobody takes it', () => {
  const { ids, base } = rosters();
  const out = nextRoster(base, { members: base.members.filter(item => item.machine !== 'OUT'), removed: [putOutEntry('OUT', ids.OUT)] }, ids.HOST.signer);
  const takeover = (known, changes = {}) => wire(nextRoster(known, { host: 'STAY', hostKey: ids.STAY.signPublic, takeover: { from: 'HOST', base: known.version }, ...changes }, ids.STAY.signer));
  assert.equal(acceptRoster(takeover(out), out), 'offer');
  assert.equal(acceptRoster(takeover(out), out, { authority: true }), 'offer');
  for (const [what, changes] of [
    ['adds a computer', { members: [...out.members, entry('GHOST', ids.GHOST)] }],
    ['drops a computer', { members: out.members.filter(item => item.machine !== 'LATE') }],
    ['changes an identity', { members: out.members.map(item => item.machine === 'LATE' ? entry('LATE', ids.GHOST) : item) }],
    ['readmits a computer put out', { members: [...out.members, entry('OUT', ids.OUT)], removed: [] }],
    ['opens the first-roster admissions', { legacy: true }],
  ]) {
    for (const authority of [false, true]) assert.equal(acceptRoster(takeover(out, changes), out, { authority }), 'keep', `a take-over that ${what}`);
  }
  // An explicitly signed handoff still authenticates the host change for every member.
  const signed = countersign(takeover(out), out, ids.HOST.signer);
  assert.equal(acceptRoster(wire(signed), out), 'adopt');
  assert.equal(acceptRoster(wire({ ...signed, handoff: signHandoff(signed, 'HOST', ids.GHOST.signer) }), out), 'offer', 'a handoff signed by anyone else is not one');
});

test('a member away across several handoffs follows the chain from the host it knows, and only a chain that holds', () => {
  const { ids, base } = rosters();
  const toStay = nextRoster(base, { host: 'STAY', hostKey: ids.STAY.signPublic }, ids.STAY.signer);
  toStay.handoff = signHandoff(toStay, 'HOST', ids.HOST.signer);
  const underStay = nextRoster(toStay, { members: toStay.members.filter(item => item.machine !== 'OUT'), removed: [putOutEntry('OUT', ids.OUT)] }, ids.STAY.signer);
  const toLast = nextRoster(underStay, { host: 'LAST', hostKey: ids.LAST.signPublic }, ids.LAST.signer);
  toLast.handoff = signHandoff(toLast, 'STAY', ids.STAY.signer);
  const later = nextRoster(toLast, {}, ids.LAST.signer);
  assert.equal(acceptRoster(wire(toLast), base), 'adopt');
  assert.equal(acceptRoster(wire(later), base), 'adopt', 'two handoffs and a change under each host');
  assert.equal(acceptRoster(wire(later), underStay), 'adopt', 'from the middle of the chain too');
  const forged = structuredClone(later);
  forged.chain[forged.chain.length - 1].signature = ids.GHOST.signer.sign(Buffer.from('forged'));
  assert.equal(acceptRoster(wire(forged), base), 'keep', 'a forged link breaks the chain');
  const skipped = structuredClone(later);
  skipped.chain = skipped.chain.slice(1);
  assert.equal(acceptRoster(wire(skipped), base), 'keep', 'a chain that does not start at the known host');
  const rogue = nextRoster(underStay, { host: 'LAST', hostKey: ids.LAST.signPublic }, ids.LAST.signer);
  rogue.handoff = signHandoff(rogue, 'STAY', ids.GHOST.signer);
  assert.equal(acceptRoster(wire(rogue), base), 'keep', 'a link signed by a key that is not the host it names');
  // The handoff binds the membership it hands over: the new host cannot add a computer in the version it takes over with.
  const grown = nextRoster(base, { host: 'STAY', hostKey: ids.STAY.signPublic, members: [...base.members, entry('GHOST', ids.GHOST)] }, ids.STAY.signer);
  grown.handoff = signHandoff({ ...grown, members: base.members }, 'HOST', ids.HOST.signer);
  assert.equal(acceptRoster(wire(grown), base), 'keep');
});

test('the old host waits for its person before a later takeover version; an explicit handoff still authenticates the chain', () => {
  const { ids, base } = rosters();
  const taken = nextRoster(base, { host: 'STAY', hostKey: ids.STAY.signPublic, legacy: false, takeover: { from: 'HOST', base: base.version } }, ids.STAY.signer);
  const after = nextRoster(taken, { members: taken.members.filter(item => item.machine !== 'OUT'), removed: [putOutEntry('OUT', ids.OUT)] }, ids.STAY.signer);
  assert.equal(acceptRoster(wire(after), base, { authority: true }), 'offer');
  assert.equal(acceptRoster(wire(after), base), 'offer', 'every member waits for its person');
  assert.equal(acceptRoster(wire(countersign(wire(after), base, ids.HOST.signer)), base), 'adopt');
  // A take-over that added a computer does not rebuild from the old host's version, so nothing after it is taken.
  const grown = nextRoster(base, { host: 'STAY', hostKey: ids.STAY.signPublic, members: [...base.members, entry('GHOST', ids.GHOST)], takeover: { from: 'HOST', base: base.version } }, ids.STAY.signer);
  assert.equal(acceptRoster(wire(nextRoster(grown, {}, ids.STAY.signer)), base, { authority: true }), 'keep');
  const relabelled = structuredClone(after);
  relabelled.chain[0].legacy = true;
  assert.equal(acceptRoster(wire(relabelled), base, { authority: true }), 'keep', 'a take-over link that does not match the roster it stands for');
});

test('a computer put out has only the exact head the host held taken, at that sequence and below', () => {
  const { ids, base } = rosters();
  const pack = sequence => ({ sequence, file: packFileName(sequence), hash: createHash('sha256').update(`pack ${sequence}`).digest('hex'), bytes: 64 });
  const head = (sequence, at = '2026-11-14T12:00:00.000Z', packs = Array.from({ length: sequence }, (_, index) => pack(index + 1))) =>
    signHead({ format: 'hivem1nd-head-v1', machine: 'OUT', sequence, updatedAt: at, packs }, { relanId: base.relanId, identity: ids.OUT });
  const last = head(2);
  const out = nextRoster(base, { members: base.members.filter(item => item.machine !== 'OUT'), removed: [putOutEntry('OUT', ids.OUT, { sequence: 2, digest: headDigest(last) })] }, ids.HOST.signer);
  assert.equal(headAuthorized(last, wire(out)), true);
  assert.equal(headAuthorized({ ...last, signature: undefined }, wire(out)), true, 'the digest pins the content, signed or not');
  assert.equal(headAuthorized(head(2, '2026-11-14T12:00:00.001Z'), wire(out)), false, 'another head at the cutoff');
  assert.equal(headAuthorized(head(2, undefined, [pack(1), { ...pack(2), hash: 'b'.repeat(64) }]), wire(out)), false, 'another pack at the cutoff');
  assert.equal(headAuthorized(head(1), wire(out)), false, 'a shorter head');
  assert.equal(headAuthorized(head(3), wire(out)), false, 'a longer head');
});

test('the lease length is one setting and a host cannot grant more', () => {
  const host = identity();
  const roster = createRoster({ relanId: randomUUID(), machine: 'HOST', identity: host, legacy: false });
  const nonce = randomBytes(18).toString('base64url');
  const lease = signLease({ roster, machine: 'STAY', nonce, durationMs: LEASE_MS * 10 }, host.signer);
  assert.equal(readLease(lease, { roster, machine: 'STAY', nonce }).durationMs, LEASE_MS);
});

test('a member answers a key request only when the runtime lets it, and the host sees whether the asker signed it', async t => {
  const fixtures = [await makeCoreFixture({ machine: 'HOST' }), await makeCoreFixture({ machine: 'STAY' })];
  t.after(async () => { for (const item of fixtures) await dispose(item); });
  const options = item => ({ localDirectory: item.paths.localDirectory, store: item.store });
  const hostId = await openMemberIdentity(options(fixtures[0])), stayId = await openMemberIdentity(options(fixtures[1]));
  const old = { relanId: randomUUID(), keyId: randomUUID(), key: randomBytes(32), rotation: 0, previous: [], out: [] };
  const ring = { ...old, keyId: randomUUID(), key: randomBytes(32), rotation: 1, previous: [{ keyId: old.keyId, key: old.key, rotation: 0 }] };
  let allow = false;
  const seen = [];
  const rekey = createRekeyHost({ getKeyring: () => ring, identity: hostId, machine: 'HOST', pins: { get: name => name === 'STAY' ? stayId.public : null },
    signers: { get: name => name === 'STAY' ? stayId.signPublic : null }, authorize: (asker, { signed }) => { seen.push([asker, signed]); return allow; } });
  const listener = await openRelanListener({ addresses: ['127.0.0.1'], allowLoopback: true, getKey: () => ring, transport: {}, rekey });
  t.after(() => listener.close());
  const ask = (id = stayId) => requestRekey({ address: '127.0.0.1', port: listener.listeners[0].port, keyring: old, identity: id, machine: 'STAY', member: 'HOST', pinned: hostId.public });
  await assert.rejects(ask(), { status: 503, code: 'roster_lapsed' });
  allow = true;
  assert.ok((await ask()).key.equals(ring.key));
  assert.deepEqual(seen, [['STAY', true], ['STAY', true]]);
  // An unsigned requester is refused before it reaches the runtime authorization gate.
  await ask({ ...stayId, sign: undefined }).catch(() => {});
  assert.deepEqual(seen, [['STAY', true], ['STAY', true]]);
});

// ---- runtime

async function freePort(type = 'tcp') {
  const socket = type === 'udp' ? createSocket('udp4') : createServer();
  await new Promise(resolve => type === 'udp' ? socket.bind(0, '127.0.0.1', resolve) : socket.listen(0, '127.0.0.1', resolve));
  const found = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return found;
}

function signed({ port, route, method = 'GET', body, key, timeout = 5000 }) {
  const payload = body === undefined ? Buffer.alloc(0) : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
  const time = String(Date.now()), nonce = randomBytes(18).toString('base64url');
  const headers = { 'content-length': payload.length, 'x-hivem1nd-time': time, 'x-hivem1nd-nonce': nonce,
    'x-hivem1nd-signature': createHmac('sha256', key).update([method, route, createHash('sha256').update(payload).digest('hex'), time, nonce].join('\n')).digest('hex') };
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path: route, method, agent: false, timeout, headers }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => { const bytes = Buffer.concat(chunks); let json = null; try { json = JSON.parse(bytes); } catch { /* binary */ } resolve({ status: res.statusCode, json, bytes }); });
    });
    req.on('error', reject); req.on('timeout', () => req.destroy(new Error('timeout'))); req.end(payload);
  });
}

async function network(t, names) {
  const runtimes = [];
  const machines = {};
  t.after(async () => { await Promise.allSettled(runtimes.map(runtime => runtime.close())); for (const machine of Object.values(machines)) await dispose(machine.fixture); });
  const seed = await makeCoreFixture({ machine: 'SEED' });
  const material = await createRelanKey({ localDirectory: seed.paths.localDirectory, store: seed.store });
  await dispose(seed);
  const udp = [], tcp = [];
  for (const _ of names) { udp.push(await freePort('udp')); tcp.push(await freePort()); }
  for (const [index, name] of names.entries()) {
    const fixture = await makeCoreFixture({ machine: name });
    const keyOptions = { localDirectory: fixture.paths.localDirectory, store: fixture.store };
    await saveRelanKey(keyOptions, material);
    const origin = openOrigin({ store: fixture.store, paths: { ...fixture.paths, origin: path.join(fixture.root, 'mirror') }, machine: name });
    machines[name] = { name, fixture, origin, keyOptions, port: tcp[index], runtime: null,
      load: () => loadRelanKey(keyOptions),
      identity: () => openMemberIdentity(keyOptions),
      async start(extra = {}) {
        this.runtime = await createRelan({ origin, machine: name, addresses: ['127.0.0.1'], allowLoopback: true, port: tcp[index],
          discovery: { port: udp[index], targets: udp.filter((_, other) => other !== index).map(port => ({ address: '127.0.0.1', port })) },
          timers: TIMERS, ...extra });
        runtimes.push(this.runtime);
        return this.runtime;
      } };
  }
  return { machines, material };
}

async function formed(t, names, extras = {}) {
  const net = await network(t, names);
  const machines = names.map(name => net.machines[name]);
  const host = machines[0];
  await host.start(extras[host.name] ?? {});
  await host.runtime.host();
  for (const member of machines.slice(1)) {
    await member.start(extras[member.name] ?? {});
    await member.runtime.leave();
    await member.runtime.requestJoin({ host: `127.0.0.1:${host.port}` });
    await eventually(() => host.runtime.enrollments().some(item => item.machine === member.name), 'the join ask did not reach the host');
    const ask = host.runtime.enrollments().find(item => item.machine === member.name);
    await host.runtime.approveEnrollment({ id: ask.id, binding: ask.binding });
    await eventually(() => member.runtime.status().join?.phase === 'complete', 'the approved member did not finish joining');
  }
  await eventually(() => machines.every(machine => machine === host || machine.runtime.status().lease?.state === 'current')
    && names.every(name => host.runtime.status().roster?.members.includes(name)), 'the computers met and the host roster holds them');
  net.material = await host.load();
  return net;
}

test('the host admits approved identities only; a new name and another signing identity are refused', { timeout: 60000 }, async t => {
  const net = await formed(t, ['HOST', 'STAY']);
  const { HOST, STAY } = net.machines;
  const roster = await loadRoster(HOST.keyOptions, net.material.relanId);
  const stayIdentity = await STAY.identity();
  assert.deepEqual(roster.members.find(item => item.machine === 'STAY'), entry('STAY', stayIdentity));
  const shadow = identity();
  for (const [name, expected] of [['SHADOW', 'roster_unknown_member'], ['STAY', 'roster_refused']]) {
    const answer = await signed({ port: HOST.port, method: 'POST', route: '/roster/lease', key: net.material.key,
      body: leaseRequest({ relanId: net.material.relanId, machine: name, identity: shadow, version: 0, now: Date.now() }) });
    assert.deepEqual([answer.status, answer.json?.error], [403, expected], name);
  }
  assert.deepEqual(HOST.runtime.status().roster.members.sort(), ['HOST', 'STAY']);
});

test('lease time runs on the monotonic clock: a wall clock that jumps ends a lease and never brings it back', { timeout: 60000 }, async t => {
  const clock = { offset: 0, slow: false, origin: Date.now() };
  const wall = () => (clock.slow ? clock.origin + (Date.now() - clock.origin) / 4 : Date.now()) + clock.offset;
  const net = await formed(t, ['HOST', 'STAY'], { STAY: { now: wall } });
  const { HOST, STAY } = net.machines;
  await HOST.runtime.close();
  clock.offset = 3600000;
  assert.equal(STAY.runtime.status().lease.state, 'lapsed', 'a jump forward ends the lease at once');
  clock.offset = 0;
  assert.equal(STAY.runtime.status().lease.state, 'lapsed', 'the jump back does not revive it');
  // A wall clock that runs slow does not stretch a lease: it ends on the monotonic clock.
  await HOST.start();
  await HOST.runtime.host();
  await eventually(() => STAY.runtime.status().lease.state === 'current', 'the lease came back with the host');
  clock.origin = Date.now(); clock.slow = true;
  await sleep(200);
  await HOST.runtime.close();
  const closedAt = Date.now();
  await eventually(() => STAY.runtime.status().lease.state === 'lapsed', 'the lease outlived its length', TIMERS.leaseMs * 4);
  assert.ok(Date.now() - closedAt <= TIMERS.leaseMs + 500, 'it ended within one lease length of real time');
});

test('a member without a lease answers no key request; with its lease back it answers the members of its roster', { timeout: 90000 }, async t => {
  const net = await formed(t, ['HOST', 'STAY', 'LATE', 'OUT']);
  const { HOST, STAY, LATE } = net.machines;
  const lateIdentity = await LATE.identity(), stayIdentity = await STAY.identity();
  await LATE.runtime.close();
  await HOST.runtime.putOut('OUT');
  const fresh = await HOST.load();
  await eventually(async () => (await STAY.load()).keyId === fresh.keyId, 'STAY took the new key');
  await Promise.all([STAY.runtime.close(), HOST.runtime.close()]);
  await STAY.start();
  const ask = () => requestRekey({ address: '127.0.0.1', port: STAY.port, keyring: net.material, identity: lateIdentity, machine: 'LATE', member: 'STAY', pinned: stayIdentity.public });
  await assert.rejects(ask(), { status: 503, code: 'roster_lapsed' });
  await HOST.start();
  await HOST.runtime.host();
  await eventually(() => STAY.runtime.status().lease.state === 'current', 'STAY took its lease from the restarted host');
  assert.ok((await ask()).key.equals(fresh.key));
});

test('a restarted host serves nobody until a member of its roster reaches it; a host alone serves', { timeout: 60000 }, async t => {
  const net = await formed(t, ['HOST', 'STAY']);
  const { HOST, STAY } = net.machines;
  await Promise.all([STAY.runtime.close(), HOST.runtime.close()]);
  await HOST.start();
  await HOST.runtime.host();
  const heads = () => signed({ port: HOST.port, route: '/heads', key: net.material.key });
  assert.deepEqual([(await heads()).status, (await heads()).json?.error], [503, 'roster_lapsed']);
  await STAY.start();
  await eventually(() => STAY.runtime.status().lease.state === 'current', 'STAY reached the host');
  assert.equal((await heads()).status, 200);
  const solo = await network(t, ['SOLO']);
  await solo.machines.SOLO.start();
  await solo.machines.SOLO.runtime.host();
  assert.equal((await signed({ port: solo.machines.SOLO.port, route: '/heads', key: (await solo.machines.SOLO.load()).key })).status, 200);
});

test('the listener takes this computer\'s packs only with its signed head, and a signed head replaces an unproven upload', { timeout: 30000 }, async t => {
  const ids = { HOST: identity(), STAY: identity() };
  const roster = nextRoster(createRoster({ relanId: randomUUID(), machine: 'HOST', identity: ids.HOST, legacy: false }), { members: [entry('HOST', ids.HOST), entry('STAY', ids.STAY)] }, ids.HOST.signer);
  const fixture = await makeCoreFixture({ machine: 'HOST' });
  t.after(() => dispose(fixture));
  const key = { relanId: roster.relanId, keyId: randomUUID(), key: randomBytes(32), previous: [] };
  const directory = path.join(fixture.root, 'mirror');
  const transport = openFolderTransport({ directory, store: fixture.store, keyProvider: () => key.key });
  const listener = await openRelanListener({ addresses: ['127.0.0.1'], allowLoopback: true, getKey: () => key, keyProvider: () => key.key, transport, machine: 'HOST',
    verifyHead: head => headAuthorized(head, roster) });
  t.after(() => listener.close());
  const port = listener.listeners[0].port;
  // Every encryption draws its own nonce, so two packs of the same content are different bytes.
  const pack = machine => encodePack({ machine, sequence: 1, changes: [], objects: [], encryption: { algorithm: 'aes-256-gcm', keyId: key.keyId }, keyProvider: () => key.key });
  const headOf = (machine, bytes, author) => signHead({ format: 'hivem1nd-head-v1', machine, sequence: 1, updatedAt: new Date().toISOString(),
    packs: [{ sequence: 1, file: packFileName(1), hash: hashBytes(bytes), bytes: bytes.length }] }, { relanId: roster.relanId, identity: author });
  const own = pack('HOST');
  assert.deepEqual([(await signed({ port, method: 'PUT', route: '/packs/HOST/1', key: key.key, body: own })).status], [403], 'its own name without a proof');
  assert.equal((await signed({ port, method: 'POST', route: '/heads/pending', key: key.key, body: headOf('HOST', own, ids.STAY) })).status, 403, 'a proof its author did not sign');
  assert.equal((await signed({ port, method: 'POST', route: '/heads/pending', key: key.key, body: headOf('HOST', own, ids.HOST) })).status, 200);
  assert.equal((await signed({ port, method: 'PUT', route: '/packs/HOST/1', key: key.key, body: own })).status, 200);
  // An upload without a proof under another name is kept only until a proof for other bytes arrives.
  const orphan = pack('STAY'), legitimate = pack('STAY');
  assert.equal(orphan.equals(legitimate), false);
  assert.equal((await signed({ port, method: 'PUT', route: '/packs/STAY/1', key: key.key, body: orphan })).status, 200);
  const proof = headOf('STAY', legitimate, ids.STAY);
  assert.equal((await signed({ port, method: 'PUT', route: '/packs/STAY/1', key: key.key, body: legitimate })).status, 409, 'without a proof the first bytes stay');
  assert.equal((await signed({ port, method: 'POST', route: '/heads/pending', key: key.key, body: proof })).status, 200);
  assert.equal((await signed({ port, method: 'PUT', route: '/packs/STAY/1', key: key.key, body: legitimate })).status, 200);
  assert.equal((await signed({ port, method: 'PUT', route: '/heads', key: key.key, body: proof })).status, 200);
  assert.ok((await transport.readPack('STAY', 1)).equals(legitimate));
});
