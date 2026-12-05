import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { readdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { openRelanListener, openRelanTransport } from '../engine/relan/http.mjs';
import { createRelanKey, loadRelanKey, saveRelanKey } from '../engine/relan/keys.mjs';
import { openMemberIdentity } from '../engine/relan/rekey.mjs';
import { acceptRoster, createRoster, leaseRequest, loadRoster, memberOf, nextRoster, offerBase, saveRoster, signerOf, signHandoff, validateRoster } from '../engine/relan/roster.mjs';
import { createRelan } from '../engine/relan/runtime.mjs';
import { openOrigin } from '../engine/sync/origin.mjs';
import { decodePack } from '../engine/sync/pack.mjs';
import { openLedger } from '../engine/sync/limits.mjs';
import { createPulse } from '../engine/sync/pulse.mjs';
import { openSync, stageTransaction } from '../engine/sync/store.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

// B21e security 10 (decided 2026-11-16, QA 4j J-L1 and J-P1).
// J-L1: the host's late put-out (security 8) reads the last chain link from itself, so a network whose history already holds a link from
// the host (a handoff away and back, or an earlier take-over of it) still has the late put-out applied. An offer whose base is not a
// roster the host held as host is still refused.
// J-P1: the chain travels beside the signed body. The base of an offer is its signed take-over field, or a chain link whose own signature
// verifies from the roster the stayer held; a copy padded with an extra take-over link resolves to the genuine base, on sight and on
// restore, so the readmitted computer is released.

const TIMERS = { initialMs: 250, announceMs: 60, hostLossMs: 600, tickMs: 20, retryMs: 60, joinPollMs: 60, leaseMs: 60000 };
// The shipped lease (60 s) is renewed every quarter of it: one lease renewal.
const RENEWAL_MS = 15000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const signer = id => ({ public: id.signPublic, sign: id.sign });
const entry = (machine, id) => ({ machine, key: id.public, sign: id.signPublic });
const wire = value => validateRoster(JSON.parse(JSON.stringify(value)));
const isolated = item => ({ discovery: { port: item.udp, targets: [], broadcast: false } });
const removedNames = held => held.removed.map(item => item.machine).sort();
const changesOf = runtime => runtime.status().hostChanges.map(item => [item.machine, item.state, [...item.out].sort()]);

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

function fakeIdentity() {
  const signing = signerOf(randomBytes(32));
  return { public: randomBytes(32).toString('base64url'), signPublic: signing.public, sign: signing.sign };
}

// Machines that hold one network key and one roster in which the host approved every one of them (security 8 and 9 fixture).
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
      async start() {
        this.runtime = await createRelan({ origin, machine: name, addresses: ['127.0.0.1'], allowLoopback: true, port, ...isolated(this), timers: TIMERS });
        origin.keyProvider = this.runtime.keyProvider;
        runtimes.push(this.runtime);
        return this.runtime;
      } };
  }
  const ids = Object.fromEntries(names.map(name => [name, machines[name].identity]));
  const host = machines[names[0]];
  const first = createRoster({ relanId: material.relanId, machine: host.name, identity: host.identity, legacy: false });
  const base = wire(nextRoster(first, { members: Object.entries(ids).map(([name, id]) => entry(name, id)) }, signer(host.identity)));
  for (const item of Object.values(machines)) await saveRoster(item.keyOptions, base);
  return { machines, material, ids, base };
}

function caller(t, target, key) {
  const transport = openRelanTransport({ address: '127.0.0.1', port: target.port, key, timeoutMs: 3000 });
  t.after(() => transport.close());
  return transport;
}

async function leaseOf(t, target, key, relanId, item, version) {
  try {
    const transport = caller(t, target, key);
    const issued = await transport.requestLease(leaseRequest({ relanId, machine: item.name, identity: item.identity, version, now: Date.now() }));
    const answer = await transport.requestLease(leaseRequest({ relanId, machine: item.name, identity: item.identity, version, now: Date.now(), challenge: issued.challenge }));
    return answer.lease ? 'granted' : 'refused';
  } catch (error) { return error.code ?? String(error.status); }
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

// A take-over of `base` by `proposer`, then a version of it that puts `removed` out (the shape a host makes).
function takeover(ids, base, proposer, removed, from = base.host) {
  const identity = ids[proposer];
  const value = nextRoster(base, { host: proposer, hostKey: identity.signPublic, legacy: false, takeover: { from, base: base.version } }, signer(identity));
  return wire(nextRoster(value, { members: value.members.filter(item => !removed.includes(item.machine)),
    removed: [...base.removed, ...removed.map(name => ({ ...entry(name, ids[name]), sequence: 0, rotation: 1, at: new Date().toISOString() }))].slice(-64) }, signer(identity)));
}

// The same offer with an extra, unsigned take-over link of version 1000 placed before its path (QA 4j J2c and C3b): same signature.
function padded(ids, offer, version = 1000) {
  const copy = JSON.parse(JSON.stringify(offer));
  copy.chain = [{ kind: 'takeover', from: 'LATE', to: offer.host, toKey: ids[offer.host].signPublic, version, issuedAt: new Date().toISOString(), legacy: false,
    signature: 'x'.repeat(86) }, ...copy.chain];
  return wire(copy);
}

// The network's history: a handoff HOST -> A -> HOST, or a take-over HOST -> A then a handoff back. Every machine holds the result.
function historyOf(net, history) {
  const A = signer(net.ids.A), H = signer(net.ids.HOST);
  let r3;
  if (history === 'handoff') { r3 = nextRoster(net.base, { host: 'A', hostKey: net.ids.A.signPublic }, A); r3 = wire({ ...r3, handoff: signHandoff(r3, 'HOST', H) }); }
  else r3 = wire(nextRoster(net.base, { host: 'A', hostKey: net.ids.A.signPublic, legacy: false, takeover: { from: 'HOST', base: net.base.version } }, A));
  let r4 = nextRoster(r3, { host: 'HOST', hostKey: net.ids.HOST.signPublic }, H);
  r4 = wire({ ...r4, handoff: signHandoff(r4, 'A', A) });
  assert.equal(acceptRoster(r4, net.base), 'adopt');
  return { r3, r4 };
}

// The offer of `proposer` (any value), shown from its port and announced to `targets` only.
async function show(t, net, targets, proposer, value) {
  const source = net.machines[proposer];
  const listener = await openRelanListener({ addresses: ['127.0.0.1'], allowLoopback: true, port: source.port, getKey: () => net.material, transport: { listHeads: async () => [] },
    getState: () => ({ machine: proposer, relanId: net.material.relanId, epoch: 1000, preferred: false, hosting: true, startedAt: Date.now() - 1000, uptimeMs: 1000,
      memberKey: source.identity.public, rosterVersion: value.version, rosterHost: proposer, rosterLegacy: false, rosterGenesis: value.genesis }),
    roster: { getRoster: () => value, handleLease: async () => { throw Object.assign(new Error('unavailable'), { status: 409, code: 'roster_not_host' }); } } });
  t.after(() => listener.close());
  const stops = targets.map(target => announce(t, source, target, net.material));
  let ended = null;
  return { value, end() { for (const stop of stops) stop(); ended ??= listener.close(); return ended; } };
}

async function publish(t, item, raw) {
  const sync = openSync({ store: item.fixture.store, paths: item.fixture.paths, now: Date.now });
  const ledger = openLedger({ store: item.fixture.store, paths: item.fixture.paths, now: Date.now, machine: item.name });
  const pulse = createPulse({ sync, origin: item.origin, ledger, now: Date.now, setTimeout, clearTimeout, encryption: () => item.runtime.encryption(),
    keyProvider: id => item.runtime.keyProvider(id), ready: () => item.runtime.status().publishing === true });
  t.after(() => pulse.close());
  const changes = await stageTransaction(sync, [{ target: { kind: 'mind', path: `user/s10-${randomUUID()}.txt` }, bytes: raw }]);
  await pulse.changed(changes.map(change => change.id));
  for (let i = 0; i < 40; i++) {
    const result = await pulse.flush();
    if (result.published) return result;
    await sleep(250);
  }
  return pulse.flush();
}

function opens(bytes, ring, raw) {
  try { return [...decodePack(bytes, { keyProvider: id => id === ring.keyId ? ring.key : null }).objects.values()].some(value => value.equals(raw)); } catch { return false; }
}

async function packsOf(item, owner) {
  const dir = path.join(item.origin.paths.origin, 'machines', owner, 'packs');
  const names = (await readdir(dir).catch(() => [])).filter(name => name.endsWith('.pack'));
  return (await Promise.all(names.map(name => readFile(path.join(dir, name)).catch(() => null)))).filter(Boolean);
}

async function rejoin(item, host, relanId) {
  if (!item.runtime) await item.start();
  await item.runtime.leave();
  await item.runtime.requestJoin({ host: `127.0.0.1:${host.port}`, relanId });
  await eventually(() => host.runtime.enrollments().some(ask => ask.machine === item.name), `the join ask of ${item.name} did not reach the host`);
  const ask = host.runtime.enrollments().find(value => value.machine === item.name);
  await host.runtime.approveEnrollment({ id: ask.id, binding: ask.binding });
  await eventually(() => host.runtime.status().roster.members.includes(item.name) && item.runtime.status().join?.phase === 'complete', `${item.name} was not admitted by its approved join`, 20000);
}

async function exchanges(stayer, host, raw, message, timeoutMs = RENEWAL_MS) {
  await eventually(async () => {
    const latest = await host.load();
    return stayer.runtime.status().hostChanges.length === 0 && (await stayer.load()).keyId === latest.keyId && stayer.runtime.encryption().keyId === latest.keyId
      && (await packsOf(host, stayer.name)).some(bytes => opens(bytes, latest, raw));
  }, message, timeoutMs);
}

const sightingFile = item => path.join(item.fixture.paths.localDirectory, 'relan-sighting.json');
const savedBases = async item => JSON.parse(await readFile(sightingFile(item), 'utf8')).offers.flatMap(record => record.names.map(name => [name.machine, name.base]));

test('offerBase: a padded copy resolves to the genuine base when the held roster is given, never a higher one', () => {
  const ids = Object.fromEntries(['HOST', 'STAY', 'OUT', 'LATE', 'A'].map(name => [name, fakeIdentity()]));
  const first = createRoster({ relanId: 'r10', machine: 'HOST', identity: ids.HOST, legacy: false });
  const held = wire(nextRoster(first, { members: Object.entries(ids).map(([name, id]) => entry(name, id)) }, signer(ids.HOST)));
  const offer = takeover(ids, held, 'STAY', ['OUT']);
  assert.equal(acceptRoster(offer, held), 'offer');
  assert.equal(offerBase(offer, held), held.version, 'the genuine base, its link verified from the held roster');
  const high = padded(ids, offer);
  assert.equal(high.signature, offer.signature, 'the padded copy keeps the signature');
  assert.equal(acceptRoster(high, held), 'offer', 'and stays an offer');
  assert.equal(offerBase(high, held), held.version, 'padded high: the genuine base');
  assert.equal(offerBase(padded(ids, offer, 2), held), held.version, 'padded low: the genuine base');
  // Only junk links, or the genuine link judged against another roster: nothing verifies, no base.
  const junkOnly = wire({ ...JSON.parse(JSON.stringify(high)), chain: [high.chain[0]] });
  assert.equal(offerBase(junkOnly, held), null, 'an unsigned link alone gives no base');
  const later = wire(nextRoster(held, {}, signer(ids.HOST)));
  assert.equal(offerBase(offer, later), null, 'a roster that is not the base authenticates no link');
  assert.equal(offerBase(offer, null), null);
  // A link signed by the proposer but forged to a later base does not verify from the held roster.
  const forged = JSON.parse(JSON.stringify(offer));
  forged.chain = [...forged.chain.slice(0, -1), { ...forged.chain.at(-1), version: held.version + 5 }];
  assert.equal(offerBase(wire(forged), held), null, 'an edited link no longer verifies');
  // The signed take-over field counts as it is.
  const direct = wire(nextRoster(held, { host: 'STAY', hostKey: ids.STAY.signPublic, legacy: false, takeover: { from: 'HOST', base: held.version } }, signer(ids.STAY)));
  assert.equal(offerBase(direct, held), held.version);
  assert.equal(offerBase(direct, later), held.version, 'the signed field needs no link');
  // An older genuine take-over link besides its own (QA 4j C3a history): the base is the roster held.
  const r3 = wire(nextRoster(held, { host: 'A', hostKey: ids.A.signPublic, legacy: false, takeover: { from: 'HOST', base: held.version } }, signer(ids.A)));
  let r4 = nextRoster(r3, { host: 'HOST', hostKey: ids.HOST.signPublic }, signer(ids.HOST));
  r4 = wire({ ...r4, handoff: signHandoff(r4, 'A', signer(ids.A)) });
  const twice = takeover(ids, r4, 'STAY', ['OUT']);
  assert.deepEqual(twice.chain.filter(link => link.kind === 'takeover').map(link => link.version), [r3.version, r4.version + 1]);
  assert.equal(offerBase(twice, r4), r4.version);
  assert.equal(offerBase(padded(ids, twice), r4), r4.version);
  // Without a roster (callers that hold none): the last take-over link in chain order, so a link padded before the path is ignored.
  assert.equal(offerBase(high), held.version);
  assert.equal(offerBase({ takeover: null, chain: [{ kind: 'takeover', version: 1000 }, { kind: 'takeover', version: 6 }] }), 5);
});

for (const history of ['handoff', 'takeover']) {
  test(`J-L1 ${history} history: the host puts OUT out late, and the stayer settles`, { timeout: 180000 }, async t => {
    const net = await admitted(t, ['HOST', 'STAY', 'OUT', 'LATE', 'A']), { HOST, OUT, LATE } = net.machines;
    const { r4 } = historyOf(net, history);
    for (const item of Object.values(net.machines)) await saveRoster(item.keyOptions, r4);
    await HOST.start(); await HOST.runtime.host();
    await LATE.start(); announce(t, HOST, LATE, net.material);
    await eventually(() => LATE.runtime.status().lease?.state === 'current', 'LATE has no lease');
    const offer = await show(t, net, [LATE], 'STAY', takeover(net.ids, r4, 'STAY', ['OUT']));
    assert.equal(offer.value.chain.filter(link => link.from === 'HOST').length, 2, 'the chain holds an earlier link from HOST');
    await eventually(() => LATE.runtime.status().out.some(item => item.machine === 'OUT'), 'LATE did not sight the offer');
    await HOST.runtime.putOut('STAY');
    await offer.end();
    // Reading the roster during the put-out can block its replacement on Windows.
    await eventually(() => HOST.runtime.status().hostChanges.some(item => item.machine === 'STAY' && item.state === 'late'), 'the host did not record the late put-out', 25000);
    assert.deepEqual(changesOf(HOST.runtime), [['STAY', 'late', ['OUT']]]);
    const roster = await loadRoster(HOST.keyOptions, net.material.relanId);
    assert.ok(removedNames(roster).includes('OUT'), 'the host did not put OUT out late');
    await eventually(async () => (await HOST.load()).rotation === roster.removed.find(item => item.machine === 'OUT').rotation, 'the key of the late put-out did not land');
    const ring = await HOST.load();
    assert.equal(await leaseOf(t, HOST, ring.key, ring.relanId, OUT, roster.version), 'member_put_out');
    const raw = Buffer.from(`made on LATE after the late put-out ${randomUUID()}`);
    await eventually(() => LATE.runtime.status().roster?.version === roster.version, 'LATE did not take the late put-out', RENEWAL_MS);
    assert.equal((await publish(t, LATE, raw)).published, true);
    await exchanges(LATE, HOST, raw, 'LATE did not exchange with its host again');
    // A replay changes nothing.
    assert.equal((await caller(t, HOST, ring.key).offerRoster(offer.value))?.outcome, 'keep');
  });
}

test('J-L1 refusals: a take-over link from HOST whose base is a version another host held', { timeout: 120000 }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT', 'A']), { HOST } = net.machines;
  const { r3, r4 } = historyOf(net, 'handoff');
  for (const item of Object.values(net.machines)) await saveRoster(item.keyOptions, r4);
  await HOST.start(); await HOST.runtime.host();
  // Signed by STAY, claiming a take-over from HOST of version 3, which A held as host (HOST had handed the network to A).
  const forged = takeover(net.ids, r3, 'STAY', ['OUT'], 'HOST');
  assert.equal(forged.chain.at(-1).from, 'HOST');
  assert.equal(forged.chain.at(-1).version - 1, r3.version);
  await HOST.runtime.putOut('STAY');
  const before = await loadRoster(HOST.keyOptions, net.material.relanId);
  const ring = await HOST.load();
  assert.equal((await caller(t, HOST, ring.key).offerRoster(forged))?.outcome, 'keep', 'refused: HOST never held version 3 as host');
  const after = await loadRoster(HOST.keyOptions, net.material.relanId);
  assert.equal(after.version, before.version);
  assert.equal(memberOf(after, 'OUT')?.machine, 'OUT', 'OUT stays a member');
  assert.deepEqual(changesOf(HOST.runtime), []);
  // The genuine offer of the same history, based on a version HOST held, is applied.
  assert.equal((await caller(t, HOST, ring.key).offerRoster(takeover(net.ids, r4, 'STAY', ['OUT'])))?.outcome, 'late');
  assert.equal(removedNames(await loadRoster(HOST.keyOptions, net.material.relanId)).includes('OUT'), true);
});

test('J-P1: a stayer that sighted a padded copy keeps the genuine base, releases the readmitted OUT and exchanges again, restart included', { timeout: 240000 }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT', 'LATE', 'LATE2']), { HOST, OUT, LATE, LATE2 } = net.machines;
  await HOST.start(); await HOST.runtime.host();
  const stops = new Map();
  for (const item of [LATE, LATE2]) { await item.start(); stops.set(item.name, announce(t, HOST, item, net.material)); }
  await eventually(() => [LATE, LATE2].every(item => item.runtime.status().lease?.state === 'current'), 'the stayers have no lease');
  const genuine = takeover(net.ids, net.base, 'STAY', ['OUT']);
  const copy = padded(net.ids, genuine);
  const offer = await show(t, net, [LATE, LATE2], 'STAY', copy);
  await eventually(() => [LATE, LATE2].every(item => item.runtime.status().out.some(value => value.machine === 'OUT')), 'the stayers did not sight the offer');
  await eventually(async () => (await readFile(sightingFile(LATE2)).then(() => true, () => false)), 'LATE2 saved no sighting');
  assert.deepEqual(await savedBases(LATE2), [['OUT', net.base.version]], 'the sighting keeps the genuine base, not 999');
  const raw = Buffer.from(`made on LATE2 after its sighting ${randomUUID()}`);
  assert.equal((await publish(t, LATE2, raw)).published, true);
  stops.get('LATE2')();
  await LATE2.runtime.close();
  await HOST.runtime.putOut('STAY');
  await offer.end();
  await eventually(async () => removedNames(await loadRoster(HOST.keyOptions, net.material.relanId)).includes('OUT'), 'LATE did not bring the offer', 25000);
  const late = await loadRoster(HOST.keyOptions, net.material.relanId);
  await eventually(async () => (await HOST.load()).rotation === late.removed.find(item => item.machine === 'OUT').rotation, 'the key of the late put-out did not land');
  await rejoin(OUT, HOST, net.material.relanId);
  const readmitted = await loadRoster(HOST.keyOptions, net.material.relanId);
  assert.deepEqual(memberOf(readmitted, 'OUT').rejoined, { removed: late.version, admitted: readmitted.version });
  // LATE2 restarts away from its host on the roster of its sighting: it holds. Then it holds the readmitted roster, not yet settled:
  // its restore releases OUT from that signed roster, with the base its signed sighting kept.
  await LATE2.start();
  assert.deepEqual(changesOf(LATE2.runtime), [['STAY', 'pending', ['OUT']]], 'held on the roster of its sighting');
  await LATE2.runtime.close();
  await saveRoster(LATE2.keyOptions, readmitted);
  await LATE2.start();
  assert.deepEqual(changesOf(LATE2.runtime), [], 'released on restore');
  assert.equal(await readFile(sightingFile(LATE2)).then(() => true, () => false), false, 'the sighting ended with its last name');
  await LATE2.runtime.close();
  // Back with its host: it exchanges again within one lease renewal, and the host's history reaches it.
  announce(t, HOST, LATE2, net.material);
  await LATE2.start();
  await exchanges(LATE2, HOST, raw, 'LATE2 did not exchange with its host again within one lease renewal');
  const fromHost = Buffer.from(`made on HOST after LATE2 came back ${randomUUID()}`);
  assert.equal((await publish(t, HOST, fromHost)).published, true);
  const latest = await HOST.load();
  await eventually(async () => (await packsOf(LATE2, 'HOST')).some(bytes => opens(bytes, latest, fromHost)), 'HOST history did not reach LATE2', RENEWAL_MS);
});

test('J-P1 live: a stayer that sighted a padded copy releases the readmitted OUT when it adopts the roster', { timeout: 240000 }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT', 'LATE', 'LATE2']), { HOST, OUT, LATE, LATE2 } = net.machines;
  await HOST.start(); await HOST.runtime.host();
  for (const item of [LATE, LATE2]) { await item.start(); announce(t, HOST, item, net.material); }
  await eventually(() => [LATE, LATE2].every(item => item.runtime.status().lease?.state === 'current'), 'the stayers have no lease');
  const offer = await show(t, net, [LATE, LATE2], 'STAY', padded(net.ids, takeover(net.ids, net.base, 'STAY', ['OUT'])));
  await eventually(() => [LATE, LATE2].every(item => item.runtime.status().out.some(value => value.machine === 'OUT')), 'the stayers did not sight the offer');
  const raw = Buffer.from(`made on LATE2 after its sighting ${randomUUID()}`);
  assert.equal((await publish(t, LATE2, raw)).published, true);
  await LATE2.runtime.close();
  await HOST.runtime.putOut('STAY');
  await offer.end();
  await eventually(async () => removedNames(await loadRoster(HOST.keyOptions, net.material.relanId)).includes('OUT'), 'LATE did not bring the offer', 25000);
  const late = await loadRoster(HOST.keyOptions, net.material.relanId);
  await eventually(async () => (await HOST.load()).rotation === late.removed.find(item => item.machine === 'OUT').rotation, 'the key of the late put-out did not land');
  await rejoin(OUT, HOST, net.material.relanId);
  await LATE2.start();
  await exchanges(LATE2, HOST, raw, 'LATE2 did not release OUT and exchange with its host again within one lease renewal');
  assert.equal(LATE2.runtime.status().out.some(item => item.machine === 'OUT'), false);
});
