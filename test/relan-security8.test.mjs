import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { readdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { openRelanListener, openRelanTransport } from '../engine/relan/http.mjs';
import { createRelanKey, loadRelanKey, saveRelanKey } from '../engine/relan/keys.mjs';
import { openMemberIdentity } from '../engine/relan/rekey.mjs';
import { acceptRoster, createRoster, leaseRequest, loadRoster, nextRoster, saveRoster, signerOf, validateRoster } from '../engine/relan/roster.mjs';
import { createRelan } from '../engine/relan/runtime.mjs';
import { openOrigin } from '../engine/sync/origin.mjs';
import { decodePack } from '../engine/sync/pack.mjs';
import { openLedger } from '../engine/sync/limits.mjs';
import { createPulse } from '../engine/sync/pulse.mjs';
import { openSync, stageTransaction } from '../engine/sync/store.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

// B21e security 8 (decided 2026-11-16): a stayer sighted a host change its host never saw, and the person on the host put the proposer
// out alone (QA 4h H-R1). The stayer keeps bringing the offer; the host checks it on its own and puts the computers it named out late,
// in one roster version under one new key. Nobody is readmitted: each named computer comes back only by an approved join.

const TIMERS = { initialMs: 250, announceMs: 60, hostLossMs: 600, tickMs: 20, retryMs: 60, joinPollMs: 60, leaseMs: 60000 };
// The shipped lease (60 s) is renewed every quarter of it: one lease renewal.
const RENEWAL_MS = 15000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const signer = id => ({ public: id.signPublic, sign: id.sign });
const entry = (machine, id) => ({ machine, key: id.public, sign: id.signPublic });
const isolated = item => ({ discovery: { port: item.udp, targets: [], broadcast: false } });
const removedNames = held => held.removed.map(item => item.machine).sort();
const memberNames = held => held.members.map(item => item.machine).sort();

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

// A computer listed in the roster that never runs.
function fakeIdentity() {
  const signing = signerOf(randomBytes(32));
  return { public: randomBytes(32).toString('base64url'), signPublic: signing.public, sign: signing.sign };
}

// Machines that hold one network key and one roster in which the host approved every one of them; `extras` are listed only.
async function admitted(t, names, extras = []) {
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
  for (const name of extras) ids[name] = fakeIdentity();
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

async function renew(transport, relanId, item, version) {
  const issued = await transport.requestLease(leaseRequest({ relanId, machine: item.name, identity: item.identity, version, now: Date.now() }));
  return transport.requestLease(leaseRequest({ relanId, machine: item.name, identity: item.identity, version, now: Date.now(), challenge: issued.challenge }));
}

// The answer of a lease asked with this key: granted, refused, or the code it was refused with.
async function leaseOf(t, target, key, relanId, item, version) {
  try { return (await renew(caller(t, target, key), relanId, item, version)).lease ? 'granted' : 'refused'; } catch (error) { return error.code ?? String(error.status); }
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

// A take-over of `base` signed by `identity` for `proposer`, then a version of it that puts `removed` out (the shape a host makes).
function takeover(net, base, proposer, removed, identity = net.ids[proposer], members = base.members) {
  let value = nextRoster({ ...base, members }, { host: proposer, hostKey: identity.signPublic, legacy: false, takeover: { from: base.host, base: base.version } }, signer(identity));
  value = validateRoster(JSON.parse(JSON.stringify(nextRoster(value, { members: value.members.filter(item => !removed.includes(item.machine)),
    removed: [...base.removed, ...removed.map(name => ({ ...entry(name, net.ids[name]), sequence: 0, rotation: 1, at: new Date().toISOString() }))].slice(-64) }, signer(identity)))));
  return value;
}

// The offer of `proposer`, shown from its port and announced to `target` only.
async function offerFrom(t, net, target, proposer, removed) {
  const source = net.machines[proposer];
  const value = takeover(net, net.base, proposer, removed);
  assert.equal(acceptRoster(value, net.base), 'offer');
  const listener = await openRelanListener({ addresses: ['127.0.0.1'], allowLoopback: true, port: source.port, getKey: () => net.material, transport: { listHeads: async () => [] },
    getState: () => ({ machine: proposer, relanId: net.material.relanId, epoch: 1000, preferred: false, hosting: true, startedAt: Date.now() - 1000, uptimeMs: 1000,
      memberKey: source.identity.public, rosterVersion: value.version, rosterHost: proposer, rosterLegacy: false, rosterGenesis: value.genesis }),
    roster: { getRoster: () => value, handleLease: async () => { throw Object.assign(new Error('unavailable'), { status: 409, code: 'roster_not_host' }); } } });
  t.after(() => listener.close());
  const stop = announce(t, source, target, net.material);
  let ended = null;
  return { value, end() { stop(); ended ??= listener.close(); return ended; } };
}

// The publisher of the service (service.mjs): the runtime's encryption and key provider, published only while it says so.
async function publish(t, item, raw) {
  const sync = openSync({ store: item.fixture.store, paths: item.fixture.paths, now: Date.now });
  const ledger = openLedger({ store: item.fixture.store, paths: item.fixture.paths, now: Date.now, machine: item.name });
  const pulse = createPulse({ sync, origin: item.origin, ledger, now: Date.now, setTimeout, clearTimeout, encryption: () => item.runtime.encryption(),
    keyProvider: id => item.runtime.keyProvider(id), ready: () => item.runtime.status().publishing === true });
  t.after(() => pulse.close());
  const changes = await stageTransaction(sync, [{ target: { kind: 'mind', path: `user/s8-${randomUUID()}.txt` }, bytes: raw }]);
  await pulse.changed(changes.map(change => change.id));
  return pulse.flush();
}

function opens(bytes, ring, raw) {
  try { return [...decodePack(bytes, { keyProvider: id => id === ring.keyId ? ring.key : null }).objects.values()].some(value => value.equals(raw)); } catch { return false; }
}

// Every key a machine holds on disk, the current one and the ones before it.
async function keysOf(item) {
  const ring = await item.load();
  return ring ? [ring, ...(ring.previous ?? [])].map(value => ({ keyId: value.keyId, key: value.key })) : [];
}

// Every pack of `owner` in `item`'s mirror, as bytes.
async function packsOf(item, owner) {
  const dir = path.join(item.origin.paths.origin, 'machines', owner, 'packs');
  const names = await readdir(dir).catch(() => []);
  return Promise.all(names.map(name => readFile(path.join(dir, name))));
}

// Whether any pack of `owner` that `item` holds, or any of `packs`, opens to `raw` with one of `keys`.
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

// Holds a file open without sharing writes, so the runtime cannot replace it (Windows).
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

// The secret values of these rings, in the encodings a file or a status could carry.
const secretsOf = rings => rings.flatMap(ring => ['hex', 'base64', 'base64url'].map(encoding => ring.key.toString(encoding)));

// What every case below checks once the host put the named computers out late: they hold no lease, none of the keys made since,
// and nothing the stayer made after its sighting opens with any key they hold or reached their mirror.
async function staysOut(t, net, host, named, raw, stayer) {
  const latest = await host.load();
  const version = (await loadRoster(host.keyOptions, net.material.relanId)).version;
  for (const item of named) {
    assert.equal(await leaseOf(t, host, latest.key, latest.relanId, item, version), 'member_put_out', `${item.name} gets no lease`);
    const held = await keysOf(item);
    assert.equal(held.some(ring => ring.keyId === latest.keyId), false, `${item.name} holds no key made by the late put-out`);
    assert.equal(anyOpens(await packsOf(stayer, stayer.name), held, raw), false, `nothing ${stayer.name} made after its sighting opens with a key ${item.name} holds`);
    assert.equal(anyOpens(await packsOf(item, stayer.name), [...held, latest], raw), false, `nothing ${stayer.name} made after its sighting reached ${item.name}`);
  }
}

test('R1: the host puts out late the computers an offer named when a stayer brings it after the person put its proposer out alone', { timeout: 120000 }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT', 'LATE']), { HOST, OUT, LATE } = net.machines;
  await HOST.start();
  await HOST.runtime.host();
  // LATE renews on the shipped lease (every fifteen seconds); OUT keeps a lease of its own the whole time.
  await LATE.start();
  await OUT.start({ timers: { leaseMs: 4000 } });
  announce(t, HOST, LATE, net.material); announce(t, HOST, OUT, net.material);
  await eventually(() => LATE.runtime.status().lease?.state === 'current' && OUT.runtime.status().lease?.state === 'current', 'members have no lease');
  const offer = await offerFrom(t, net, LATE, 'STAY', ['OUT']);
  await eventually(() => LATE.runtime.status().out.some(item => item.machine === 'OUT'), 'LATE did not sight the offer');
  assert.equal(HOST.runtime.status().takeover, null, 'HOST has not seen the offer');
  const raw = Buffer.from(`made on LATE after its sighting ${randomUUID()}`);
  assert.equal((await publish(t, LATE, raw)).published, true);
  await HOST.runtime.putOut('STAY');
  await offer.end();
  const putAt = Date.now();
  const alone = await loadRoster(HOST.keyOptions, net.material.relanId);
  assert.deepEqual(removedNames(alone), ['STAY'], 'the person put the proposer out alone');
  // Within one lease renewal LATE brings the offer, the host puts OUT out late, and LATE exchanges with the host again.
  await eventually(async () => {
    const latest = await HOST.load();
    return (await LATE.load()).keyId === latest.keyId && LATE.runtime.status().hostChanges.length === 0 && LATE.runtime.encryption().keyId === latest.keyId
      && anyOpens(await packsOf(HOST, 'LATE'), [latest], raw);
  }, 'LATE did not exchange with its host again within one lease renewal', RENEWAL_MS);
  const settledMs = Date.now() - putAt;
  const held = await loadRoster(HOST.keyOptions, net.material.relanId);
  const latest = await HOST.load();
  assert.equal(held.version, alone.version + 1, 'one roster version');
  assert.deepEqual(removedNames(held), ['OUT', 'STAY']);
  assert.equal(latest.rotation, (await loadRoster(LATE.keyOptions, net.material.relanId)).removed.find(item => item.machine === 'OUT').rotation, 'one new key');
  const shown = HOST.runtime.status().hostChanges;
  assert.deepEqual(shown.map(item => [item.machine, item.state, item.out.join(), item.expiresAt]), [['STAY', 'late', 'OUT', null]], 'the host shows the late offer');
  assert.ok(Number.isFinite(Date.parse(shown[0].appliedAt)), 'with when it was applied');
  for (const secret of secretsOf(await keysOf(HOST))) assert.equal(JSON.stringify(shown).includes(secret), false, 'no secret value in hostChanges');
  await eventually(() => OUT.runtime.status().putOut === true || OUT.runtime.status().lease?.state !== 'current', 'OUT kept its lease', 10000);
  await staysOut(t, net, HOST, [OUT], raw, LATE);
  console.log(`B21ES8 R1 settled_ms=${settledMs} version=${held.version} removed=${removedNames(held)}`);
  await rejoin(OUT, HOST, latest.relanId);
  assert.deepEqual(memberNames(await loadRoster(HOST.keyOptions, net.material.relanId)), ['HOST', 'LATE', 'OUT']);
});

test('a late offer with a bad signature, signed by another key, by a computer never a member, or made after its proposer\'s put-out is refused', { timeout: 60000 }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT', 'LATE']), { HOST } = net.machines;
  await HOST.start();
  await HOST.runtime.host();
  const genuine = takeover(net, net.base, 'STAY', ['OUT']);
  await HOST.runtime.putOut('STAY');
  const before = await loadRoster(HOST.keyOptions, net.material.relanId);
  const ring = await HOST.load();
  const forger = fakeIdentity(), ghost = fakeIdentity();
  net.ids.GHOST = ghost;
  const cases = {
    'a bad signature': { ...JSON.parse(JSON.stringify(genuine)), signature: `${genuine.signature[0] === 'A' ? 'B' : 'A'}${genuine.signature.slice(1)}` },
    'another key': takeover(net, net.base, 'STAY', ['OUT'], forger, net.base.members.map(item => item.machine === 'STAY' ? entry('STAY', forger) : item)),
    'never a member': takeover(net, net.base, 'GHOST', ['OUT'], ghost, [...net.base.members, entry('GHOST', ghost)]),
    // On the version that put STAY out, with STAY written back in as a member: a take-over from that version or after it.
    'made after its put-out': takeover(net, { ...before, removed: before.removed.filter(item => item.machine !== 'STAY') }, 'STAY', ['OUT'], net.ids.STAY,
      [...before.members, entry('STAY', net.ids.STAY)]),
  };
  const transport = caller(t, HOST, ring.key);
  for (const [name, value] of Object.entries(cases)) {
    const answer = await transport.offerRoster(value);
    assert.notEqual(answer?.outcome, 'late', `${name}: refused`);
    const now = await loadRoster(HOST.keyOptions, net.material.relanId);
    assert.equal(now.version, before.version, `${name}: no new roster version`);
    assert.deepEqual(memberNames(now), ['HOST', 'LATE', 'OUT'], `${name}: nobody put out`);
    assert.equal((await HOST.load()).keyId, ring.keyId, `${name}: no new key`);
    assert.deepEqual(HOST.runtime.status().hostChanges, [], `${name}: nothing shown`);
  }
  // The genuine offer, through the same route, is taken: the refusals above come from the checks, not from the fixture.
  assert.equal((await transport.offerRoster(genuine))?.outcome, 'late');
  assert.deepEqual(removedNames(await loadRoster(HOST.keyOptions, net.material.relanId)), ['OUT', 'STAY']);
});

test('an applied late offer replayed after the computer it named came back by approved join puts nobody out, a restart of the host included', { timeout: 90000 }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT', 'LATE'], ['EXTRA']), { HOST, OUT } = net.machines;
  await HOST.start();
  await HOST.runtime.host();
  const first = takeover(net, net.base, 'STAY', ['OUT']);
  const second = takeover(net, net.base, 'STAY', ['EXTRA']);
  await HOST.runtime.putOut('STAY');
  const post = async value => (await caller(t, HOST, (await HOST.load()).key).offerRoster(value))?.outcome;
  assert.equal(await post(first), 'late');
  assert.equal(await post(second), 'late');
  assert.notEqual(await post(first), 'late', 'the same offer again puts nobody out');
  const applied = await loadRoster(HOST.keyOptions, net.material.relanId);
  assert.deepEqual(removedNames(applied), ['EXTRA', 'OUT', 'STAY']);
  // Many late offers of one proposer leave one record.
  const shown = () => HOST.runtime.status().hostChanges.map(item => [item.machine, item.state, [...item.out].sort().join()]);
  assert.deepEqual(shown(), [['STAY', 'late', 'EXTRA,OUT']]);
  // A restart of the host after the late put-out: the record and the put-out stay.
  await HOST.runtime.close();
  await HOST.start();
  await HOST.runtime.host();
  assert.deepEqual(shown(), [['STAY', 'late', 'EXTRA,OUT']], 'the late offer is still shown after a restart');
  const identityBefore = applied.removed.find(item => item.machine === 'OUT').sign;
  await rejoin(OUT, HOST, net.material.relanId);
  const back = await loadRoster(HOST.keyOptions, net.material.relanId);
  assert.equal(back.members.find(item => item.machine === 'OUT').sign, identityBefore, 'OUT came back with the identity the offer names');
  const ring = await HOST.load();
  for (const value of [first, second]) assert.notEqual(await post(value), 'late', 'a replay puts nobody out');
  const after = await loadRoster(HOST.keyOptions, net.material.relanId);
  assert.equal(after.version, back.version, 'no new roster version');
  assert.equal(after.members.some(item => item.machine === 'OUT'), true, 'OUT stays a member');
  assert.equal((await HOST.load()).keyId, ring.keyId, 'no new key');
  // The record that refused the replay is the one kept on disk, signed with the host's identity.
  const file = JSON.parse(await readFile(path.join(HOST.fixture.paths.localDirectory, 'relan-late.json'), 'utf8'));
  assert.equal(typeof file.signature, 'string');
});

test('a restart of the host after the proposer\'s put-out and before the stayer brings the offer, and one while the late put-out waits for its key', { timeout: 120000 }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT', 'LATE']), { HOST, OUT, LATE } = net.machines;
  await HOST.start();
  await HOST.runtime.host();
  await LATE.start();
  announce(t, HOST, LATE, net.material);
  await eventually(() => LATE.runtime.status().lease?.state === 'current', 'LATE has no lease');
  const offer = await offerFrom(t, net, LATE, 'STAY', ['OUT']);
  await eventually(() => LATE.runtime.status().out.some(item => item.machine === 'OUT'), 'LATE did not sight the offer');
  await offer.end();
  const raw = Buffer.from(`made on LATE after its sighting ${randomUUID()}`);
  assert.equal((await publish(t, LATE, raw)).published, true);
  // LATE is away while the person puts STAY out alone and HOST restarts; on Windows the key file is locked as well, so the late put-out
  // that LATE's offer brings waits for its key across a second restart of HOST.
  await LATE.runtime.close();
  await HOST.runtime.putOut('STAY');
  const alone = await loadRoster(HOST.keyOptions, net.material.relanId);
  await HOST.runtime.close();
  await HOST.start();
  await HOST.runtime.host();
  const locking = process.platform === 'win32';
  const release = locking ? await lockFile(t, path.join(HOST.fixture.paths.localDirectory, 'relan-key.json')) : null;
  const keyBefore = (await HOST.load()).keyId;
  // The lock is released before anything else can fail, so the teardown never removes a fixture whose key file is still held.
  try {
    await LATE.start();
    await eventually(async () => removedNames(await loadRoster(HOST.keyOptions, net.material.relanId)).includes('OUT'), 'LATE did not bring the offer to the restarted host', RENEWAL_MS + 5000);
    const held = await loadRoster(HOST.keyOptions, net.material.relanId);
    assert.equal(held.version, alone.version + 1, 'one roster version');
    if (locking) {
      assert.equal((await HOST.load()).keyId, keyBefore, 'the key file is locked: the late put-out waits for its key');
      assert.notEqual(HOST.runtime.encryption().keyId, keyBefore, 'nothing new on the host is sealed with the key OUT holds meanwhile');
      await HOST.runtime.close();
    }
  } finally {
    await release?.();
  }
  if (locking) {
    await HOST.start();
    await HOST.runtime.host();
  }
  await eventually(async () => (await HOST.load()).keyId !== keyBefore, 'the key of the late put-out did not land', 15000);
  await eventually(async () => {
    const latest = await HOST.load();
    return (await LATE.load()).keyId === latest.keyId && LATE.runtime.status().hostChanges.length === 0 && anyOpens(await packsOf(HOST, 'LATE'), [latest], raw);
  }, 'LATE did not exchange with its host again', 20000);
  assert.deepEqual(removedNames(await loadRoster(HOST.keyOptions, net.material.relanId)), ['OUT', 'STAY']);
  assert.deepEqual(HOST.runtime.status().hostChanges.map(item => [item.machine, item.state, item.out.join()]), [['STAY', 'late', 'OUT']]);
  await staysOut(t, net, HOST, [OUT], raw, LATE);
});

test('a lagging stayer: an offer of a computer already put out, shown to a stayer that still holds the roster where it is a member', { timeout: 120000 }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT', 'LATE']), { HOST, OUT, LATE } = net.machines;
  await HOST.start();
  await HOST.runtime.host();
  await OUT.start({ timers: { leaseMs: 4000 } });
  announce(t, HOST, OUT, net.material);
  await eventually(() => OUT.runtime.status().lease?.state === 'current', 'OUT has no lease');
  // The person puts STAY out while LATE is away; OUT, still a member, takes that key.
  await HOST.runtime.putOut('STAY');
  const first = await HOST.load();
  await eventually(async () => (await OUT.load()).keyId === first.keyId, 'OUT did not take the key of the put-out of STAY', 15000);
  // LATE comes back holding the roster before it, where STAY is a member, and STAY shows it an offer naming OUT.
  await LATE.start();
  const offer = await offerFrom(t, net, LATE, 'STAY', ['OUT']);
  await eventually(() => LATE.runtime.status().out.some(item => item.machine === 'OUT'), 'LATE did not sight the offer');
  assert.equal(LATE.runtime.status().roster.version, net.base.version, 'LATE still holds the roster where STAY is a member');
  await offer.end();
  const raw = Buffer.from(`made on LATE after its sighting ${randomUUID()}`);
  assert.equal((await publish(t, LATE, raw)).published, true);
  announce(t, HOST, LATE, net.material);
  await eventually(async () => {
    const latest = await HOST.load();
    return latest.keyId !== first.keyId && (await LATE.load()).keyId === latest.keyId && LATE.runtime.status().hostChanges.length === 0
      && anyOpens(await packsOf(HOST, 'LATE'), [latest], raw);
  }, 'the names of the offer did not go out on HOST', 30000);
  const held = await loadRoster(HOST.keyOptions, net.material.relanId);
  assert.deepEqual(removedNames(held), ['OUT', 'STAY']);
  assert.deepEqual(memberNames(held), ['HOST', 'LATE']);
  await staysOut(t, net, HOST, [OUT], raw, LATE);
  const stay = net.machines.STAY;
  assert.equal((await keysOf(stay)).some(ring => ring.keyId === first.keyId), false, 'STAY holds no key made after its put-out');
});

test('a proposer rolled past the list of removals: its late offer changes nothing on the host', { timeout: 150000 }, async t => {
  const extras = Array.from({ length: 64 }, (_, index) => `X${String(index).padStart(2, '0')}`);
  const net = await admitted(t, ['HOST', 'STAY', 'OUT', 'LATE'], extras), { HOST, OUT, LATE } = net.machines;
  await HOST.start();
  await HOST.runtime.host();
  const startLate = () => LATE.start({ timers: { leaseMs: 1500 } });
  await startLate();
  announce(t, HOST, LATE, net.material);
  await eventually(() => LATE.runtime.status().lease?.state === 'current', 'LATE has no lease');
  const offer = await offerFrom(t, net, LATE, 'STAY', ['OUT']);
  await eventually(() => LATE.runtime.status().out.some(item => item.machine === 'OUT'), 'LATE did not sight the offer');
  await offer.end();
  await LATE.runtime.close();
  await HOST.runtime.putOut('STAY');
  // A second proposer, X00, shows the host an offer naming the 63 other extras; its put-out carries them, 64 removals in one version
  // (B21e security 7), which rolls STAY off the list, as in QA 4h F2. LATE is then two keys behind, not 65.
  const third = await loadRoster(HOST.keyOptions, net.material.relanId);
  const flood = takeover(net, third, 'X00', extras.slice(1));
  assert.equal((await caller(t, HOST, (await HOST.load()).key).offerRoster(flood))?.outcome, 'offer');
  await HOST.runtime.putOut('X00');
  const before = await loadRoster(HOST.keyOptions, net.material.relanId);
  assert.equal(before.removed.some(item => item.machine === 'STAY'), false, 'STAY rolled past the 64 removals');
  const ring = await HOST.load();
  await startLate();
  await eventually(() => LATE.runtime.status().roster?.version === before.version, 'LATE did not take the latest roster', 20000);
  // LATE renews every 375 ms here and brings the offer each time; the host refuses it.
  await sleep(3000);
  const after = await loadRoster(HOST.keyOptions, net.material.relanId);
  assert.equal(after.version, before.version, 'no new roster version');
  assert.equal(after.members.some(item => item.machine === 'OUT'), true, 'OUT stays a member on the host');
  assert.equal((await HOST.load()).keyId, ring.keyId, 'no new key');
  assert.deepEqual(HOST.runtime.status().hostChanges, [], 'nothing shown on the host');
  assert.equal(LATE.runtime.status().out.some(item => item.machine === 'OUT'), true, 'the stayer keeps holding OUT refused');
  assert.notEqual(await leaseOf(t, HOST, ring.key, ring.relanId, OUT, after.version), 'member_put_out');
});
