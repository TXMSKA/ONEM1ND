import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { openRelanListener, openRelanTransport } from '../engine/relan/http.mjs';
import { createRelanKey, loadRelanKey, saveRelanKey } from '../engine/relan/keys.mjs';
import { openMemberIdentity } from '../engine/relan/rekey.mjs';
import * as rosters from '../engine/relan/roster.mjs';
import { createRelan } from '../engine/relan/runtime.mjs';
import { openOrigin } from '../engine/sync/origin.mjs';
import { decodePack } from '../engine/sync/pack.mjs';
import { openLedger } from '../engine/sync/limits.mjs';
import { createPulse } from '../engine/sync/pulse.mjs';
import { openSync, stageTransaction } from '../engine/sync/store.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

// B21e security 9 (decided 2026-11-16, QA 4i I-R1): a stayer that sighted an offer naming a computer, and comes back after the person on
// the host put that computer out and admitted it again by an approved join, honours that approval. It releases the name only on proof in
// the roster signed by its host: the computer was put out at a version after the offer's base, then admitted again at a later version, with
// the identity the offer names. Membership alone never releases a name (H-R1, security 8), nor a roster that no longer shows that history.

const { acceptRoster, createRoster, leaseRequest, loadRoster, memberOf, nextRoster, saveRoster, signerOf, validateRoster } = rosters;
const TIMERS = { initialMs: 250, announceMs: 60, hostLossMs: 600, tickMs: 20, retryMs: 60, joinPollMs: 60, leaseMs: 60000 };
// The shipped lease (60 s) is renewed every quarter of it: one lease renewal.
const RENEWAL_MS = 15000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const signer = id => ({ public: id.signPublic, sign: id.sign });
const entry = (machine, id) => ({ machine, key: id.public, sign: id.signPublic });
const isolated = item => ({ discovery: { port: item.udp, targets: [], broadcast: false } });
const removedNames = held => held.removed.map(item => item.machine).sort();
const memberNames = held => held.members.map(item => item.machine).sort();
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

// Machines that hold one network key and one roster in which the host approved every one of them (security 8 fixture).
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
        this.runtime = await createRelan({ origin, machine: name, addresses: ['127.0.0.1'], allowLoopback: true, port, ...isolated(this), ...extra,
          timers: { ...TIMERS, ...extra.timers } });
        origin.keyProvider = this.runtime.keyProvider;
        runtimes.push(this.runtime);
        return this.runtime;
      } };
  }
  const ids = Object.fromEntries(names.map(name => [name, machines[name].identity]));
  const host = machines[names[0]];
  const first = createRoster({ relanId: material.relanId, machine: host.name, identity: host.identity, legacy: false });
  const base = nextRoster(first, { members: Object.entries(ids).map(([name, id]) => entry(name, id)) }, signer(host.identity));
  for (const item of Object.values(machines)) await saveRoster(item.keyOptions, base);
  return { machines, material, ids, base: validateRoster(JSON.parse(JSON.stringify(base))) };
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
function takeover(net, base, proposer, removed) {
  const identity = net.ids[proposer];
  let value = nextRoster(base, { host: proposer, hostKey: identity.signPublic, legacy: false, takeover: { from: base.host, base: base.version } }, signer(identity));
  value = validateRoster(JSON.parse(JSON.stringify(nextRoster(value, { members: value.members.filter(item => !removed.includes(item.machine)),
    removed: [...base.removed, ...removed.map(name => ({ ...entry(name, net.ids[name]), sequence: 0, rotation: 1, at: new Date().toISOString() }))].slice(-64) }, signer(identity)))));
  return value;
}

// The offer of `proposer`, shown from its port and announced to `targets` only.
async function offerFrom(t, net, targets, proposer, removed) {
  const source = net.machines[proposer];
  const value = takeover(net, net.base, proposer, removed);
  assert.equal(acceptRoster(value, net.base), 'offer');
  const listener = await openRelanListener({ addresses: ['127.0.0.1'], allowLoopback: true, port: source.port, getKey: () => net.material, transport: { listHeads: async () => [] },
    getState: () => ({ machine: proposer, relanId: net.material.relanId, epoch: 1000, preferred: false, hosting: true, startedAt: Date.now() - 1000, uptimeMs: 1000,
      memberKey: source.identity.public, rosterVersion: value.version, rosterHost: proposer, rosterLegacy: false, rosterGenesis: value.genesis }),
    roster: { getRoster: () => value, handleLease: async () => { throw Object.assign(new Error('unavailable'), { status: 409, code: 'roster_not_host' }); } } });
  t.after(() => listener.close());
  const stops = targets.map(target => announce(t, source, target, net.material));
  let ended = null;
  return { value, end() { for (const stop of stops) stop(); ended ??= listener.close(); return ended; } };
}

// The publisher of the service: the runtime's encryption and key provider, published only while it says so.
async function publish(t, item, raw) {
  const sync = openSync({ store: item.fixture.store, paths: item.fixture.paths, now: Date.now });
  const ledger = openLedger({ store: item.fixture.store, paths: item.fixture.paths, now: Date.now, machine: item.name });
  const pulse = createPulse({ sync, origin: item.origin, ledger, now: Date.now, setTimeout, clearTimeout, encryption: () => item.runtime.encryption(),
    keyProvider: id => item.runtime.keyProvider(id), ready: () => item.runtime.status().publishing === true });
  t.after(() => pulse.close());
  const changes = await stageTransaction(sync, [{ target: { kind: 'mind', path: `user/s9-${randomUUID()}.txt` }, bytes: raw }]);
  await pulse.changed(changes.map(change => change.id));
  // The pulse keeps a flush that met the hold key's reseal staged and retries it; so does this.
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

async function keysOf(item) {
  const ring = await item.load();
  return ring ? [ring, ...(ring.previous ?? [])].map(value => ({ keyId: value.keyId, key: value.key })) : [];
}

async function packsOf(item, owner) {
  const dir = path.join(item.origin.paths.origin, 'machines', owner, 'packs');
  const names = (await readdir(dir).catch(() => [])).filter(name => name.endsWith('.pack'));
  return (await Promise.all(names.map(name => readFile(path.join(dir, name)).catch(() => null)))).filter(Boolean);
}

const anyOpens = (packs, keys, raw) => packs.some(bytes => keys.some(ring => opens(bytes, ring, raw)));

// A computer put out asks again to join and the person on the host approves it.
async function rejoin(item, host, relanId) {
  if (!item.runtime) await item.start();
  await item.runtime.leave();
  await item.runtime.requestJoin({ host: `127.0.0.1:${host.port}`, relanId });
  await eventually(() => host.runtime.enrollments().some(ask => ask.machine === item.name), `the join ask of ${item.name} did not reach the host`);
  const ask = host.runtime.enrollments().find(value => value.machine === item.name);
  await host.runtime.approveEnrollment({ id: ask.id, binding: ask.binding });
  await eventually(() => host.runtime.status().roster.members.includes(item.name) && item.runtime.status().join?.phase === 'complete', `${item.name} was not admitted by its approved join`, 20000);
}

// The stayer exchanges with its host again: no host change left, sealing with the host's key, what it made reaches the host under it.
async function exchanges(stayer, host, raw, message, timeoutMs) {
  await eventually(async () => {
    const latest = await host.load();
    return stayer.runtime.status().hostChanges.length === 0 && (await stayer.load()).keyId === latest.keyId && stayer.runtime.encryption().keyId === latest.keyId
      && anyOpens(await packsOf(host, stayer.name), [latest], raw);
  }, message, timeoutMs);
}

// The sighting: both stayers hold leases from HOST and sight STAY's offer naming `named`; `raw` is made on the second after it.
async function sighted(t, net, stayers, named) {
  const { HOST } = net.machines;
  await HOST.start();
  await HOST.runtime.host();
  const stops = new Map();
  for (const item of stayers) { await item.start(); stops.set(item.name, announce(t, HOST, item, net.material)); }
  await eventually(() => stayers.every(item => item.runtime.status().lease?.state === 'current'), 'the stayers have no lease');
  const offer = await offerFrom(t, net, stayers, 'STAY', named);
  await eventually(() => stayers.every(item => named.every(name => item.runtime.status().out.some(value => value.machine === name))), 'the stayers did not sight the offer');
  return { offer, stops };
}

test('I4 as a pass: the second stayer releases the readmitted name and exchanges with its host again; OUT holds the new key only through its join', { timeout: 180000 }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT', 'LATE', 'LATE2']), { HOST, OUT, LATE, LATE2 } = net.machines;
  const { offer } = await sighted(t, net, [LATE, LATE2], ['OUT']);
  const raw = Buffer.from(`made on LATE2 after its sighting ${randomUUID()}`);
  assert.equal((await publish(t, LATE2, raw)).published, true);
  await LATE2.runtime.close();
  await HOST.runtime.putOut('STAY');
  await offer.end();
  await eventually(async () => removedNames(await loadRoster(HOST.keyOptions, net.material.relanId)).includes('OUT'), 'LATE did not bring the offer', 25000);
  const late = await loadRoster(HOST.keyOptions, net.material.relanId);
  await eventually(async () => (await HOST.load()).rotation === late.removed.find(item => item.machine === 'OUT').rotation, 'the key of the late put-out did not land');
  const lateRing = await HOST.load();
  assert.equal((await keysOf(OUT)).some(ring => ring.keyId === lateRing.keyId), false, 'OUT holds no key of the late put-out before its join');
  assert.equal(await leaseOf(t, HOST, lateRing.key, lateRing.relanId, OUT, late.version), 'member_put_out');
  await rejoin(OUT, HOST, net.material.relanId);
  const readmitted = await loadRoster(HOST.keyOptions, net.material.relanId);
  assert.equal(readmitted.version, late.version + 1);
  assert.deepEqual(memberOf(readmitted, 'OUT').rejoined, { removed: late.version, admitted: readmitted.version }, 'the roster keeps the proof of the put-out and the join');
  assert.equal((await keysOf(OUT)).some(ring => ring.keyId === (lateRing.keyId)), true, 'OUT holds the key through its approved join');
  // LATE2 comes back: within one lease renewal it releases OUT and exchanges with its host again.
  const backAt = Date.now();
  await LATE2.start();
  await exchanges(LATE2, HOST, raw, 'LATE2 did not exchange with its host again within one lease renewal', RENEWAL_MS);
  const settledMs = Date.now() - backAt;
  assert.equal(LATE2.runtime.status().out.some(item => item.machine === 'OUT'), false, 'LATE2 no longer refuses the readmitted OUT');
  assert.equal(LATE2.runtime.status().roster.version, readmitted.version);
  const fromHost = Buffer.from(`made on HOST after LATE2 came back ${randomUUID()}`);
  assert.equal((await publish(t, HOST, fromHost)).published, true);
  const latest = await HOST.load();
  await eventually(async () => anyOpens(await packsOf(LATE2, 'HOST'), [latest], fromHost), 'HOST history did not reach LATE2', RENEWAL_MS);
  // The readmitted OUT, announced by its host, exchanges too: what it makes reaches the host and the stayer that released it.
  announce(t, HOST, OUT, net.material);
  const fromOut = Buffer.from(`made on OUT after its approved join ${randomUUID()}`);
  assert.equal((await publish(t, OUT, fromOut)).published, true);
  await eventually(async () => anyOpens(await packsOf(HOST, 'OUT'), [latest], fromOut) && anyOpens(await packsOf(LATE2, 'OUT'), [latest], fromOut),
    'the history of the readmitted OUT did not reach HOST and LATE2', 2 * RENEWAL_MS);
  assert.deepEqual(changesOf(HOST.runtime), [['STAY', 'late', ['OUT']]]);
  console.log(`B21ES9 I4 settled_ms=${settledMs} version=${readmitted.version} rejoined=${JSON.stringify(memberOf(readmitted, 'OUT').rejoined)}`);
});

test('restarts: the host after the rejoin, and the stayer between the rejoin and its return (restored on the readmitted roster)', { timeout: 180000 }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT', 'LATE2']), { HOST, OUT, LATE2 } = net.machines;
  const { offer, stops } = await sighted(t, net, [LATE2], ['OUT']);
  const raw = Buffer.from(`made on LATE2 after its sighting ${randomUUID()}`);
  assert.equal((await publish(t, LATE2, raw)).published, true);
  stops.get('LATE2')();
  await LATE2.runtime.close();
  await HOST.runtime.putOut('STAY');
  await offer.end();
  // What a stayer does on its lease renewal: it brings the offer, and the host puts OUT out late.
  assert.equal((await caller(t, HOST, (await HOST.load()).key).offerRoster(offer.value))?.outcome, 'late');
  const late = await loadRoster(HOST.keyOptions, net.material.relanId);
  await rejoin(OUT, HOST, net.material.relanId);
  // The host stops after the rejoin (it starts again below); LATE2 restarts meanwhile, away from its host, on the roster it held when it
  // sighted the offer: OUT is a member there with no proof, so it holds.
  await HOST.runtime.close();
  const readmitted = await loadRoster(HOST.keyOptions, net.material.relanId);
  assert.deepEqual(memberOf(readmitted, 'OUT').rejoined, { removed: late.version, admitted: late.version + 1 });
  await LATE2.start();
  assert.deepEqual(changesOf(LATE2.runtime), [['STAY', 'pending', ['OUT']]], 'held on the roster of its sighting');
  await LATE2.runtime.close();
  // LATE2 took the readmitted roster and stopped before settling: its restart releases OUT from that signed roster alone.
  await saveRoster(LATE2.keyOptions, readmitted);
  await LATE2.start();
  assert.deepEqual(changesOf(LATE2.runtime), [], 'released on restore');
  assert.equal(LATE2.runtime.status().out.some(item => item.machine === 'OUT'), false);
  await LATE2.runtime.close();
  const sightingLeft = await readFile(path.join(LATE2.fixture.paths.localDirectory, 'relan-sighting.json')).then(() => true, () => false);
  assert.equal(sightingLeft, false, 'the sighting ended with its last name');
  // The host starts again after the rejoin: the proof is read back from its roster file.
  await HOST.start();
  await HOST.runtime.host();
  assert.deepEqual(memberOf(await loadRoster(HOST.keyOptions, net.material.relanId), 'OUT').rejoined, { removed: late.version, admitted: late.version + 1 });
  // Back with its host: it exchanges again within one lease renewal.
  announce(t, HOST, LATE2, net.material);
  await LATE2.start();
  await exchanges(LATE2, HOST, raw, 'LATE2 did not exchange with its host again within one lease renewal', RENEWAL_MS);
});

// Host-signed rosters for the stayer's checks: the steps a host takes from the base the offer replaced.
function steps(net) {
  const host = signer(net.ids.HOST);
  let rotation = 0;
  const step = (value, changes) => validateRoster(JSON.parse(JSON.stringify(nextRoster(value, changes, host))));
  return {
    putOut(value, names) {
      rotation += 1;
      const entries = names.map(name => ({ ...entry(name, { public: memberOf(value, name).key, signPublic: memberOf(value, name).sign }), sequence: 0, rotation,
        at: new Date().toISOString(), version: value.version + 1 }));
      return step(value, { members: value.members.filter(item => !names.includes(item.machine)), removed: [...value.removed, ...entries] });
    },
    readmit(value, name, identity, rejoined) {
      return step(value, { members: [...value.members.filter(item => item.machine !== name), { ...entry(name, identity), ...(rejoined ? { rejoined } : {}) }],
        removed: value.removed.filter(item => item.machine !== name) });
    },
    mark(value, marks) {
      return step(value, { members: value.members.map(item => marks[item.machine] ? { ...item, rejoined: marks[item.machine] } : item) });
    },
  };
}

test('no release without the proof, and a release covers its own name only (checked on restore against host-signed rosters)', { timeout: 120000 }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT', 'OUT2', 'LATE']), { HOST, LATE } = net.machines;
  const { offer, stops } = await sighted(t, net, [LATE], ['OUT', 'OUT2']);
  stops.get('LATE')();
  await offer.end();
  await LATE.runtime.close();
  await HOST.runtime.close();
  const file = path.join(LATE.fixture.paths.localDirectory, 'relan-sighting.json');
  const saved = await readFile(file);
  const B = net.base.version;
  const s = steps(net);
  const stayOut = s.putOut(net.base, ['STAY']);
  const lateOut = s.putOut(stayOut, ['OUT']);
  const bothOut = s.putOut(stayOut, ['OUT', 'OUT2']);
  const cases = [
    // The control: both put out after the offer's base and admitted again by join, with the identities the offer names.
    ['both readmitted with proof', s.readmit(s.readmit(bothOut, 'OUT', net.ids.OUT, { removed: bothOut.version, admitted: bothOut.version + 1 }), 'OUT2', net.ids.OUT2,
      { removed: bothOut.version, admitted: bothOut.version + 2 }), []],
    ['one of two readmitted', s.readmit(lateOut, 'OUT', net.ids.OUT, { removed: lateOut.version, admitted: lateOut.version + 1 }), [['STAY', 'out', ['OUT2']]]],
    ['members never put out', stayOut, [['STAY', 'out', ['OUT', 'OUT2']]]],
    ['a removal at and before the base', s.mark(stayOut, { OUT: { removed: B, admitted: B + 1 }, OUT2: { removed: B - 1, admitted: B + 1 } }), [['STAY', 'out', ['OUT', 'OUT2']]]],
    ['another identity', s.readmit(lateOut, 'OUT', fakeIdentity(), { removed: lateOut.version, admitted: lateOut.version + 1 }), [['STAY', 'out', ['OUT', 'OUT2']]]],
    ['a proof rolled away', s.readmit(lateOut, 'OUT', net.ids.OUT, null), [['STAY', 'out', ['OUT', 'OUT2']]]],
  ];
  for (const [name, held, expected] of cases) {
    await writeFile(file, saved);
    await saveRoster(LATE.keyOptions, held);
    await LATE.start();
    assert.deepEqual(changesOf(LATE.runtime), expected, name);
    await LATE.runtime.close();
  }
  // An admit at or before the removal is no roster at all: the host's signature cannot carry it.
  for (const rejoined of [{ removed: 4, admitted: 4 }, { removed: 5, admitted: 4 }, { removed: 2, admitted: 99 }]) {
    assert.throws(() => s.mark(lateOut, { OUT2: rejoined }), /not valid/, `refused: ${JSON.stringify(rejoined)}`);
  }
});

test('the proof itself: offerBase, rejoinReleases and the roster field', () => {
  assert.equal(typeof rosters.rejoinReleases, 'function', 'rejoinReleases is exported');
  assert.equal(typeof rosters.offerBase, 'function', 'offerBase is exported');
  const host = fakeIdentity(), out = fakeIdentity(), other = fakeIdentity();
  const first = createRoster({ relanId: 'r9', machine: 'HOST', identity: host, legacy: false });
  const base = validateRoster(JSON.parse(JSON.stringify(nextRoster(first, { members: [entry('HOST', host), entry('OUT', out)] }, signer(host)))));
  const proved = validateRoster(JSON.parse(JSON.stringify(nextRoster(nextRoster(base, {}, signer(host)), { members: [entry('HOST', host), { ...entry('OUT', out), rejoined: { removed: 3, admitted: 4 } }] }, signer(host)))));
  const named = { machine: 'OUT', key: out.public, sign: out.signPublic };
  assert.deepEqual(memberOf(proved, 'OUT').rejoined, { removed: 3, admitted: 4 });
  assert.equal(rosters.rejoinReleases(proved, 'OUT', named, 2), true);
  assert.equal(rosters.rejoinReleases(proved, 'OUT', named, 3), false, 'removal at the base');
  assert.equal(rosters.rejoinReleases(proved, 'OUT', named, 4), false, 'removal before the base');
  assert.equal(rosters.rejoinReleases(proved, 'OUT', { ...named, key: other.public }, 2), false, 'another key');
  assert.equal(rosters.rejoinReleases(proved, 'OUT', { ...named, sign: other.signPublic }, 2), false, 'another signing key');
  assert.equal(rosters.rejoinReleases(proved, 'OUT', named, null), false, 'no base');
  assert.equal(rosters.rejoinReleases(base, 'OUT', named, 1), false, 'membership alone');
  assert.equal(rosters.rejoinReleases({ ...proved, members: proved.members.map(item => item.machine === 'OUT' ? { ...item, rejoined: { removed: 3, admitted: 3 } } : item) }, 'OUT', named, 2), false, 'admit at the removal');
  assert.equal(rosters.rejoinReleases({ ...proved, legacy: true }, 'OUT', named, 2), false, 'legacy roster');
  // The field is signed: a roster edited to carry it no longer validates.
  const forged = JSON.parse(JSON.stringify(base));
  forged.members = forged.members.map(item => item.machine === 'OUT' ? { ...item, rejoined: { removed: 1, admitted: 2 } } : item);
  assert.throws(() => validateRoster(forged), /not valid/);
  // A roster without the field reads as before.
  assert.equal(memberOf(base, 'OUT').rejoined, undefined);
  // The base of an offer: its own take-over, or the latest take-over link of its chain.
  assert.equal(rosters.offerBase({ takeover: { from: 'HOST', base: 5 }, chain: [] }), 5);
  assert.equal(rosters.offerBase({ takeover: null, chain: [{ kind: 'takeover', version: 4 }, { kind: 'handoff', version: 7 }, { kind: 'takeover', version: 9 }] }), 8);
  assert.equal(rosters.offerBase({ takeover: null, chain: [{ kind: 'handoff', version: 4 }] }), null);
});

test('the host writes the proof only from a removal that names its version: none when it rolled off the list or predates it', { timeout: 150000 }, async t => {
  const net = await admitted(t, ['HOST', 'OUT']), { HOST, OUT } = net.machines;
  await HOST.start();
  await HOST.runtime.host();
  await HOST.runtime.putOut('OUT');
  const out = await loadRoster(HOST.keyOptions, net.material.relanId);
  await rejoin(OUT, HOST, net.material.relanId);
  const back = await loadRoster(HOST.keyOptions, net.material.relanId);
  assert.deepEqual(memberOf(back, 'OUT').rejoined, { removed: out.version, admitted: back.version });
  const host = signer(net.ids.HOST);
  const ring = await HOST.load();
  const crafted = {
    // OUT's removal rolled off the list of removals: it is neither a member nor listed as put out.
    'rolled off the list': held => nextRoster(held, { members: held.members.filter(item => item.machine !== 'OUT') }, host),
    // A removal written before the version was recorded (security 8).
    'a removal without its version': held => nextRoster(held, { members: held.members.filter(item => item.machine !== 'OUT'),
      removed: [{ ...entry('OUT', { public: memberOf(held, 'OUT').key, signPublic: memberOf(held, 'OUT').sign }), sequence: 0, rotation: ring.rotation ?? 0, at: new Date().toISOString() }] }, host),
  };
  for (const [name, make] of Object.entries(crafted)) {
    await HOST.runtime.close();
    await saveRoster(HOST.keyOptions, make(await loadRoster(HOST.keyOptions, net.material.relanId)));
    await HOST.start();
    await HOST.runtime.host();
    await rejoin(OUT, HOST, net.material.relanId);
    const after = await loadRoster(HOST.keyOptions, net.material.relanId);
    assert.equal(memberOf(after, 'OUT').rejoined, undefined, `${name}: no proof`);
  }
});

test('I-L2 after the release: a second late put-out of OUT from an edited host file, then a plain put-out; the stayer follows its host', { timeout: 240000 }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT', 'LATE2']), { HOST, OUT, LATE2 } = net.machines;
  const { offer } = await sighted(t, net, [LATE2], ['OUT']);
  const raw = Buffer.from(`made on LATE2 after its sighting ${randomUUID()}`);
  assert.equal((await publish(t, LATE2, raw)).published, true);
  await LATE2.runtime.close();
  await HOST.runtime.putOut('STAY');
  await offer.end();
  const post = async value => (await caller(t, HOST, (await HOST.load()).key).offerRoster(value))?.outcome;
  assert.equal(await post(offer.value), 'late');
  await rejoin(OUT, HOST, net.material.relanId);
  await LATE2.start();
  await exchanges(LATE2, HOST, raw, 'LATE2 did not release OUT and exchange again', RENEWAL_MS);
  // The host's record of applied offers is edited (its signature no longer holds) and the host restarts: the same offer, replayed, puts
  // the readmitted OUT out again (QA 4i I-L2).
  await HOST.runtime.close();
  const lateFile = path.join(HOST.fixture.paths.localDirectory, 'relan-late.json');
  const record = JSON.parse(await readFile(lateFile, 'utf8'));
  await writeFile(lateFile, JSON.stringify({ ...record, entries: record.entries.map(item => ({ ...item, signatures: [] })) }));
  await HOST.start();
  await HOST.runtime.host();
  const before = await loadRoster(HOST.keyOptions, net.material.relanId);
  assert.equal(await post(offer.value), 'late', 'the replay puts OUT out a second time');
  const second = await loadRoster(HOST.keyOptions, net.material.relanId);
  assert.equal(second.version, before.version + 1);
  assert.equal(removedNames(second).includes('OUT'), true);
  const follows = async (label, version) => {
    const made = Buffer.from(`made on LATE2 after ${label} ${randomUUID()}`);
    await eventually(async () => LATE2.runtime.status().roster?.version === version && (await LATE2.load()).keyId === (await HOST.load()).keyId, `${label}: LATE2 did not follow`, RENEWAL_MS);
    assert.equal((await publish(t, LATE2, made)).published, true);
    await exchanges(LATE2, HOST, made, `${label}: LATE2 split from its host`, RENEWAL_MS);
    const latest = await HOST.load();
    assert.equal(await leaseOf(t, HOST, latest.key, latest.relanId, OUT, version), 'member_put_out', `${label}: OUT gets no lease`);
    assert.equal((await keysOf(OUT)).some(ring => ring.keyId === latest.keyId), false, `${label}: OUT holds no key of its put-out`);
    assert.equal(anyOpens(await packsOf(LATE2, 'LATE2'), await keysOf(OUT), made), false, `${label}: nothing made after it opens with a key OUT holds`);
  };
  await follows('the second late put-out', second.version);
  // OUT comes back by join again, then the person puts it out plainly.
  await rejoin(OUT, HOST, net.material.relanId);
  const again = await loadRoster(HOST.keyOptions, net.material.relanId);
  await eventually(() => LATE2.runtime.status().roster?.version === again.version, 'LATE2 did not take the second readmission', RENEWAL_MS);
  await HOST.runtime.putOut('OUT');
  await follows('the plain put-out', again.version + 1);
  assert.deepEqual(LATE2.runtime.status().hostChanges, []);
});
