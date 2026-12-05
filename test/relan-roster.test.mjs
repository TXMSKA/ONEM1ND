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
import { openMemberIdentity } from '../engine/relan/rekey.mjs';
import { acceptRoster, createRoster, headAuthorized, headDigest, leaseRequest, loadRoster, nextRoster, signerOf, signHandoff, signHead,
  validateRoster } from '../engine/relan/roster.mjs';
import { createRelan } from '../engine/relan/runtime.mjs';
import { openOrigin } from '../engine/sync/origin.mjs';
import { encodePack, packFileName } from '../engine/sync/pack.mjs';
import { openFolderTransport, replicate } from '../engine/sync/replicate.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

// B21e security: the signed membership roster, authors signed apart from the shared key, the lease that keeps a member from serving
// once it lost the host, the take-over and the readmission. Everything runs on loopback with fixture folders.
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

async function freePort(type = 'tcp') {
  const socket = type === 'udp' ? createSocket('udp4') : createServer();
  await new Promise(resolve => type === 'udp' ? socket.bind(0, '127.0.0.1', resolve) : socket.listen(0, '127.0.0.1', resolve));
  const found = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return found;
}

// A request signed with a network key, as a member's transport signs it.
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

// Computers of one network made before rosters existed (they share a key and no roster), plus `fresh` names that hold no key.
async function network(t, names, { fresh = [], timers = {} } = {}) {
  const all = [...names, ...fresh];
  const runtimes = [];
  const machines = {};
  t.after(async () => { await Promise.allSettled(runtimes.map(runtime => runtime.close())); for (const machine of Object.values(machines)) await dispose(machine.fixture); });
  const seed = await makeCoreFixture({ machine: 'SEED' });
  const material = await createRelanKey({ localDirectory: seed.paths.localDirectory, store: seed.store });
  await dispose(seed);
  const udp = [], tcp = [];
  for (const _ of all) { udp.push(await freePort('udp')); tcp.push(await freePort()); }
  for (const [index, name] of all.entries()) {
    const fixture = await makeCoreFixture({ machine: name });
    const keyOptions = { localDirectory: fixture.paths.localDirectory, store: fixture.store };
    if (names.includes(name)) await saveRelanKey(keyOptions, material);
    const origin = openOrigin({ store: fixture.store, paths: { ...fixture.paths, origin: path.join(fixture.root, 'mirror') }, machine: name });
    machines[name] = { name, fixture, origin, keyOptions, port: tcp[index], udp: udp[index], runtime: null,
      load: () => loadRelanKey(keyOptions),
      identity: () => openMemberIdentity(keyOptions),
      async start(extra = {}) {
        this.runtime = await createRelan({ origin, machine: name, addresses: ['127.0.0.1'], allowLoopback: true, port: tcp[index],
          discovery: { port: udp[index], targets: udp.filter((_, other) => other !== index).map(port => ({ address: '127.0.0.1', port })) },
          timers: { ...TIMERS, ...timers }, ...extra });
        runtimes.push(this.runtime);
        return this.runtime;
      } };
  }
  return { machines, material };
}

async function formed(t, names, options) {
  const net = await network(t, names, options);
  const machines = names.map(name => net.machines[name]);
  const host = net.machines[names[0]];
  await host.start();
  await host.runtime.host();
  for (const member of machines.slice(1)) {
    await member.start();
    await member.runtime.leave();
    await member.runtime.requestJoin({ host: `127.0.0.1:${host.port}` });
    await eventually(() => host.runtime.enrollments().some(item => item.machine === member.name), 'the join ask did not reach the host');
    const ask = host.runtime.enrollments().find(item => item.machine === member.name);
    await host.runtime.approveEnrollment({ id: ask.id, binding: ask.binding });
    await eventually(() => member.runtime.status().join?.phase === 'complete', 'the approved member did not finish joining');
  }
  await eventually(() => machines.every(machine => machine === host || machine.runtime.status().host === host.name && machine.runtime.status().lease?.state === 'current')
    && names.every(name => host.runtime.status().roster?.members.includes(name)), 'the computers met and the host roster holds them');
  net.material = await host.load();
  return net;
}

async function writeHistory(machine, sequence, sign = head => head) {
  const keyProvider = machine.runtime.keyProvider;
  const bytes = encodePack({ machine: machine.name, sequence, changes: [], objects: [], encryption: machine.runtime.encryption(), keyProvider });
  const folder = openFolderTransport({ directory: machine.origin.paths.origin, store: machine.fixture.store, keyProvider });
  await folder.writePack(machine.name, sequence, bytes);
  const previous = (await folder.listHeads()).find(head => head.machine === machine.name);
  const head = sign({ format: 'hivem1nd-head-v1', machine: machine.name, sequence, updatedAt: new Date().toISOString(), // Compatibility: stored schemas keep their identifiers.
    packs: [...(previous?.packs ?? []), { sequence, file: packFileName(sequence), hash: hashBytes(bytes), bytes: bytes.length }] });
  await folder.writeHead(head);
  machine.runtime.wake();
  return head;
}

const headsOf = machine => openFolderTransport({ directory: machine.origin.paths.origin, store: machine.fixture.store, keyProvider: machine.runtime.keyProvider }).listHeads();

test('the roster binds each member to the identity of its approved enrollment, never to a state first seen', { timeout: 60000 }, async t => {
  const net = await formed(t, ['HOST', 'STAY']);
  const { HOST, STAY } = net.machines;
  const roster = await loadRoster(HOST.keyOptions, net.material.relanId);
  assert.ok(validateRoster(roster), 'the saved roster carries the signature of its host');
  const stayIdentity = await STAY.identity();
  const entry = roster.members.find(item => item.machine === 'STAY');
  assert.deepEqual([entry.key, entry.sign], [stayIdentity.public, stayIdentity.signPublic]);
  // A listener that answers a signed /state under the name GHOST with STAY's identity is met, and never enters the roster.
  const ghost = await openRelanListener({ addresses: ['127.0.0.1'], allowLoopback: true, getKey: () => net.material, transport: { listHeads: async () => [] },
    getState: () => ({ machine: 'GHOST', relanId: net.material.relanId, epoch: 0, hosting: false, preferred: false, startedAt: Date.now(), uptimeMs: 0, memberKey: stayIdentity.public }) });
  t.after(() => ghost.close());
  const socket = createSocket('udp4'); t.after(() => socket.close());
  const packet = Buffer.from(JSON.stringify({ format: 'hivem1nd-relan-v1', relanId: net.material.relanId, host: 'GHOST', epoch: 0, port: ghost.listeners[0].port }));
  await new Promise((resolve, reject) => socket.send(packet, HOST.udp, '127.0.0.1', error => error ? reject(error) : resolve()));
  await eventually(() => HOST.runtime.status().members.some(item => item.machine === 'GHOST'), 'the ghost state was not read');
  await sleep(300);
  assert.equal(HOST.runtime.status().roster.members.includes('GHOST'), false, 'a first-seen state adds nobody');
  // A lease request in the name of STAY signed by another identity is refused; one for an unknown name, once the first roster is closed, too.
  const other = { public: randomBytes(32).toString('base64url'), ...(() => { const signer = signerOf(randomBytes(32)); return { signPublic: signer.public, sign: signer.sign }; })() };
  const impostor = await signed({ port: HOST.port, method: 'POST', route: '/roster/lease', key: net.material.key,
    body: leaseRequest({ relanId: net.material.relanId, machine: 'STAY', identity: other, version: 0, now: Date.now() }) });
  assert.deepEqual([impostor.status, impostor.json?.error], [403, 'roster_refused']);
  await HOST.runtime.putOut('STAY');
  const fresh = await HOST.load();
  const late = await signed({ port: HOST.port, method: 'POST', route: '/roster/lease', key: fresh.key,
    body: leaseRequest({ relanId: net.material.relanId, machine: 'NEWCOMER', identity: other, version: 0, now: Date.now() }) });
  assert.deepEqual([late.status, late.json?.error], [403, 'roster_unknown_member'], 'after the first change only an approved join adds a member');
});

test('a member accepts only a roster its known host signed with a higher version, a handoff that host signed, or a take-over its person accepts', () => {
  const identity = () => { const signer = signerOf(randomBytes(32)); return { public: randomBytes(32).toString('base64url'), signPublic: signer.public, sign: signer.sign, signer }; };
  const host = identity(), member = identity(), rogue = identity();
  const relanId = randomUUID();
  const first = createRoster({ relanId, machine: 'HOST', identity: host, legacy: false });
  const known = nextRoster(first, { members: [...first.members, { machine: 'STAY', key: member.public, sign: member.signPublic }] }, host.signer);
  assert.equal(acceptRoster(known, first), 'adopt');
  assert.equal(acceptRoster(first, known), 'keep', 'an older version');
  // A roster that someone else signs as host is not taken, whatever its version.
  const forged = createRoster({ relanId, machine: 'HOST', identity: rogue, legacy: false });
  assert.throws(() => validateRoster({ ...known, signature: forged.signature }), { code: 'invalid_relan_roster' });
  const rogueHost = nextRoster({ ...known, version: 10, host: 'ROGUE', hostKey: rogue.signPublic, members: [...known.members, { machine: 'ROGUE', key: rogue.public, sign: rogue.signPublic }] },
    {}, rogue.signer);
  assert.equal(acceptRoster(rogueHost, known), 'keep');
  // A handoff signed by the host this member knows is followed.
  const handed = nextRoster(known, { host: 'STAY', hostKey: member.signPublic }, member.signer);
  assert.equal(acceptRoster(handed, known), 'keep', 'no handoff, no host change');
  assert.equal(acceptRoster({ ...handed, handoff: signHandoff(handed, 'HOST', host.signer) }, known), 'adopt');
  assert.equal(acceptRoster({ ...handed, handoff: signHandoff(handed, 'HOST', rogue.signer) }, known), 'keep');
  // A take-over waits for every person's acceptance, including the host it replaces.
  const takeover = nextRoster(known, { host: 'STAY', hostKey: member.signPublic, takeover: { from: 'HOST', base: known.version } }, member.signer);
  assert.equal(acceptRoster(takeover, known), 'offer');
  assert.equal(acceptRoster(takeover, known, { authority: true }), 'offer');
  const putOut = nextRoster(known, { members: known.members.filter(item => item.machine !== 'STAY'),
    removed: [{ machine: 'STAY', key: member.public, sign: member.signPublic, sequence: 0, rotation: 1, at: new Date().toISOString() }] }, host.signer);
  assert.throws(() => nextRoster(putOut, { host: 'STAY', hostKey: member.signPublic, takeover: { from: 'HOST', base: putOut.version } }, member.signer),
    { code: 'invalid_relan_roster' }, 'a computer put out is not a member that can take over');
  const late = nextRoster(known, { host: 'STAY', hostKey: member.signPublic, takeover: { from: 'HOST', base: known.version } }, member.signer);
  assert.equal(acceptRoster(late, putOut), 'keep', 'a take-over based on a version before the put-out is not offered');
});

test('a head is taken only when the machine it names signed it, or when it is attested history from before signatures', { timeout: 60000 }, async t => {
  const net = await formed(t, ['HOST', 'STAY']);
  const { HOST, STAY } = net.machines;
  // STAY's own head leaves signed by STAY and HOST takes it.
  await writeHistory(STAY, 1);
  await eventually(async () => (await headsOf(HOST)).some(head => head.machine === 'STAY' && typeof head.signature === 'string'), 'the signed head of STAY did not reach HOST');
  const roster = await loadRoster(HOST.keyOptions, net.material.relanId);
  const held = (await headsOf(HOST)).find(head => head.machine === 'STAY');
  assert.equal(headAuthorized(held, roster), true);
  // A head in the name of STAY signed by HOST's identity is refused at the listener of HOST, with the current key.
  const hostIdentity = await HOST.identity();
  const forged = signHead({ ...held, sequence: 2, packs: [...held.packs, { ...held.packs[0], sequence: 2, file: packFileName(2) }] }, { relanId: net.material.relanId, identity: hostIdentity });
  const refused = await signed({ port: HOST.port, method: 'PUT', route: '/heads', key: net.material.key, body: forged });
  assert.deepEqual([refused.status, refused.json?.error], [403, 'author_refused']);
  assert.equal(headAuthorized({ ...held, signature: undefined }, roster), false, 'an unsigned head of a member is not taken');
  // History from before signatures stays readable when the host attested it in its first roster.
  const legacy = { format: 'hivem1nd-head-v1', machine: 'OLD', sequence: 1, updatedAt: new Date().toISOString(), packs: [{ sequence: 1, file: packFileName(1), hash: 'a'.repeat(64), bytes: 64 }] };
  assert.equal(headAuthorized(legacy, { ...roster, checkpoints: [{ machine: 'OLD', sequence: 1, digest: headDigest(legacy) }] }), true);
  assert.equal(headAuthorized({ ...legacy, updatedAt: '2026-01-01T00:00:00.000Z' }, { ...roster, checkpoints: [{ machine: 'OLD', sequence: 1, digest: headDigest(legacy) }] }), false);
  // replicate passes over a newer head its author did not sign and keeps the one it holds.
  const fixture = await makeCoreFixture({ machine: 'READER' });
  t.after(() => dispose(fixture));
  const reader = openOrigin({ store: fixture.store, paths: { ...fixture.paths, origin: path.join(fixture.root, 'mirror') }, machine: 'READER' });
  const remote = { listHeads: async () => [forged], readPack: async () => null, writePack: async () => false, writeHead: async () => false };
  await replicate({ origin: reader, transport: remote, keyProvider: HOST.runtime.keyProvider, verifyHead: head => headAuthorized(head, roster) });
  assert.deepEqual(await openFolderTransport({ directory: reader.paths.origin, store: fixture.store }).listHeads(), []);
});

test('a member that lost the host serves nothing once its lease lapses, says the host is away, and serves again when the host returns', { timeout: 60000 }, async t => {
  const net = await formed(t, ['HOST', 'STAY']);
  const { HOST, STAY } = net.machines;
  assert.equal((await signed({ port: STAY.port, route: '/heads', key: net.material.key })).status, 200);
  await HOST.runtime.close();
  const lapsedAt = Date.now();
  await eventually(() => STAY.runtime.status().lease.state === 'lapsed', 'the lease did not lapse', TIMERS.leaseMs * 3);
  assert.ok(Date.now() - lapsedAt <= TIMERS.leaseMs + 1000, 'the lease outlived its length');
  for (const route of ['/heads', '/packs/STAY/1', '/changes?after=0']) {
    const answer = await signed({ port: STAY.port, route, key: net.material.key });
    assert.deepEqual([answer.status, answer.json?.error], [503, 'roster_lapsed'], route);
  }
  // A member restarted without its host has no lease at all: a lease is never kept across a restart.
  await STAY.runtime.close();
  // The original host returns during discovery, before the member can elect itself.
  await STAY.start({ timers: { ...TIMERS, initialMs: 60000 } });
  await sleep(300);
  assert.notEqual(STAY.runtime.status().lease.state, 'current');
  assert.equal((await signed({ port: STAY.port, route: '/heads', key: net.material.key })).status, 503);
  await HOST.start();
  await HOST.runtime.host();
  await eventually(() => STAY.runtime.status().lease.state === 'current', 'the lease did not come back with the host');
  assert.equal((await signed({ port: STAY.port, route: '/heads', key: net.material.key })).status, 200);
});

test('a computer takes over while the host is away; every member and the returning host wait for their person to accept', { timeout: 90000 }, async t => {
  const net = await formed(t, ['HOST', 'STAY', 'LATE']);
  const { HOST, STAY, LATE } = net.machines;
  const before = HOST.runtime.status().roster.version;
  await eventually(() => [STAY, LATE].every(machine => machine.runtime.status().roster?.version === before), 'the members did not hold the last roster');
  await HOST.runtime.close();
  await sleep(TIMERS.hostLossMs + 200);
  await STAY.runtime.host();
  assert.deepEqual([STAY.runtime.status().roster.host, STAY.runtime.status().roster.version, STAY.runtime.status().lease.state], ['STAY', before + 1, 'host']);
  const taken = await loadRoster(STAY.keyOptions, net.material.relanId);
  assert.deepEqual(taken.takeover, { from: 'HOST', base: before });
  assert.deepEqual(taken.members.map(item => item.machine).sort(), ['HOST', 'LATE', 'STAY'], 'the members stay as they were');
  // LATE does not follow on its own: it waits, serving nothing, until its person accepts.
  await eventually(() => LATE.runtime.status().takeover?.machine === 'STAY', 'LATE was not offered the take-over');
  await eventually(() => LATE.runtime.status().lease.state === 'lapsed', 'LATE kept serving without its host', TIMERS.leaseMs * 3);
  assert.equal(LATE.runtime.status().roster.host, 'HOST');
  await LATE.runtime.acceptHost('STAY');
  await eventually(() => LATE.runtime.status().roster.host === 'STAY' && LATE.runtime.status().lease.state === 'current', 'LATE did not follow the accepted host');
  // The returning host offers the same take-over to its person and adds no handoff signature.
  await HOST.start();
  await eventually(() => HOST.runtime.status().takeover?.machine === 'STAY', 'the returning host did not offer the take-over');
  assert.equal(HOST.runtime.status().roster.host, 'HOST');
  await HOST.runtime.acceptHost('STAY');
  await eventually(() => HOST.runtime.status().roster?.host === 'STAY', 'the old host did not accept its person\'s choice');
  const handed = await loadRoster(HOST.keyOptions, net.material.relanId);
  assert.equal(handed.handoff, null);
  await eventually(() => HOST.runtime.status().lease.state === 'current', 'the old host did not take a lease from the new host');
});

test('a readmission approved on the host clears the exclusion on every stayer, and the history the machine signs afterwards is taken', { timeout: 90000 }, async t => {
  const net = await formed(t, ['HOST', 'STAY', 'OUT']);
  const { HOST, STAY, OUT } = net.machines;
  await HOST.runtime.putOut('OUT');
  const fresh = await HOST.load();
  await eventually(async () => (await STAY.load()).keyId === fresh.keyId && STAY.runtime.status().out.some(item => item.machine === 'OUT'), 'the stayer has the new key and the exclusion');
  const versionOut = STAY.runtime.status().roster.version;
  await eventually(() => OUT.runtime.status().putOut, 'the computer put out was not told');
  await OUT.runtime.leave();
  await OUT.runtime.requestJoin({ host: `127.0.0.1:${HOST.port}` });
  await eventually(() => HOST.runtime.status().enrollments.some(item => item.machine === 'OUT'), 'the join ask did not reach the host');
  const ask = HOST.runtime.status().enrollments.find(item => item.machine === 'OUT');
  await HOST.runtime.approveEnrollment({ id: ask.id, binding: ask.binding });
  await eventually(() => STAY.runtime.status().out.length === 0 && STAY.runtime.status().roster.version > versionOut, 'the stayer kept the exclusion');
  assert.equal(STAY.runtime.status().roster.members.includes('OUT'), true);
  await eventually(() => OUT.runtime.status().join?.phase === 'complete' && OUT.runtime.status().lease.state === 'current', 'the machine let in again did not finish its import');
  await writeHistory(OUT, 1);
  await eventually(async () => (await headsOf(STAY)).some(head => head.machine === 'OUT' && head.sequence === 1), 'the stayer did not take the new signed history');
});

test('an approval on a member grants no admission; the current host approves the same joining identity', { timeout: 90000 }, async t => {
  const net = await formed(t, ['HOST', 'STAY'], { fresh: ['NEW'] });
  const { HOST, STAY, NEW } = net.machines;
  const joiner = await NEW.start({ entry: { value: 'join', get() { return this.value; }, async set(value) { this.value = value; } } });
  await joiner.requestJoin({ host: `127.0.0.1:${STAY.port}` });
  await eventually(() => STAY.runtime.status().enrollments.length === 1, 'the join ask did not reach the member');
  const ask = STAY.runtime.status().enrollments[0];
  await assert.rejects(STAY.runtime.approveEnrollment({ id: ask.id, binding: ask.binding }), { code: 'join_on_host' });
  assert.equal(HOST.runtime.status().roster.members.includes('NEW'), false);
  await joiner.cancelJoin();
  await joiner.requestJoin({ host: `127.0.0.1:${HOST.port}` });
  await eventually(() => HOST.runtime.enrollments().some(item => item.machine === 'NEW'), 'the join ask did not reach the host');
  const hostAsk = HOST.runtime.enrollments().find(item => item.machine === 'NEW');
  await HOST.runtime.approveEnrollment({ id: hostAsk.id, binding: hostAsk.binding });
  await eventually(() => HOST.runtime.status().roster.members.includes('NEW') && joiner.status().lease?.state === 'current', 'the host did not take in the admitted machine');
  const identity = await NEW.identity();
  const entry = (await loadRoster(HOST.keyOptions, net.material.relanId)).members.find(item => item.machine === 'NEW');
  assert.deepEqual([entry.key, entry.sign], [identity.public, identity.signPublic], 'bound to the identity the joining machine presented');
});

test('a member whose lease lapsed shows the host of its roster away, with the take-over waiting for its person', async () => {
  const { hostAway } = await import('../engine/service/http.mjs');
  const now = Date.parse('2026-11-14T12:00:00.000Z');
  const base = { paired: true, machine: 'LATE', hosting: false, host: 'STAY', members: [{ machine: 'STAY', seenAt: now }], roster: { version: 4, host: 'HOST', members: ['HOST', 'STAY', 'LATE'] } };
  // The hub answers, but the lease from the host of the roster lapsed: the banner names that host.
  assert.deepEqual(hostAway({}, { ...base, lease: { state: 'lapsed', until: null }, takeover: { machine: 'STAY', version: 5 } }, now),
    { self: 'LATE', host: 'HOST', away: { host: 'HOST', since: null }, takeover: { machine: 'STAY', version: 5 } });
  // Under a current lease the banner follows the hub as before.
  assert.deepEqual(hostAway({}, { ...base, lease: { state: 'current', until: null } }, now), { self: 'LATE', host: 'STAY', away: null });
});
