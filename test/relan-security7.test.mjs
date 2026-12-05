import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { openRelanListener, openRelanTransport } from '../engine/relan/http.mjs';
import { createRelanKey, loadRelanKey, saveRelanKey } from '../engine/relan/keys.mjs';
import { openMemberIdentity } from '../engine/relan/rekey.mjs';
import { acceptRoster, createRoster, leaseRequest, loadRoster, nextRoster, saveRoster, validateRoster } from '../engine/relan/roster.mjs';
import { createRelan } from '../engine/relan/runtime.mjs';
import { openOrigin } from '../engine/sync/origin.mjs';
import { decodePack, packFileName } from '../engine/sync/pack.mjs';
import { openLedger } from '../engine/sync/limits.mjs';
import { createPulse } from '../engine/sync/pulse.mjs';
import { openSync, stageTransaction } from '../engine/sync/store.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

// B21e security 7 (decided 2026-11-15): putting out the computer that proposed a host change keeps the computers its offers named
// out. The same put-out carries their names (one roster version, one new key), so the host serves at once under the new key; each
// named computer comes back only through an approved join.

const TIMERS = { initialMs: 250, announceMs: 60, hostLossMs: 600, tickMs: 20, retryMs: 60, joinPollMs: 60, leaseMs: 60000 };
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
        this.runtime = await createRelan({ origin, machine: name, addresses: ['127.0.0.1'], allowLoopback: true, port, ...isolated(this), ...extra,
          timers: { ...TIMERS, ...extra.timers } });
        origin.keyProvider = this.runtime.keyProvider;
        runtimes.push(this.runtime);
        return this.runtime;
      } };
  }
  const host = machines[names[0]];
  const first = createRoster({ relanId: material.relanId, machine: host.name, identity: host.identity, legacy: false });
  const base = nextRoster(first, { members: names.map(name => entry(name, machines[name].identity)) }, signer(host.identity));
  for (const item of Object.values(machines)) await saveRoster(item.keyOptions, base);
  return { machines, material, base: validateRoster(JSON.parse(JSON.stringify(base))) };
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

// The answer of a lease asked with this key: granted, or the code it was refused with.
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

// A take-over signed by `proposer` that puts `removed` out, shown from the proposer's port and announced to `target` only.
async function offerFrom(t, net, target, proposer, removed) {
  const source = net.machines[proposer];
  let value = nextRoster(net.base, { host: proposer, hostKey: source.identity.signPublic, legacy: false, takeover: { from: net.base.host, base: net.base.version } }, signer(source.identity));
  value = validateRoster(JSON.parse(JSON.stringify(nextRoster(value, { members: value.members.filter(item => !removed.includes(item.machine)),
    removed: removed.map(name => ({ ...entry(name, net.machines[name].identity), sequence: 0, rotation: 1, at: new Date().toISOString() })) }, signer(source.identity)))));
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
  const changes = await stageTransaction(sync, [{ target: { kind: 'mind', path: `user/s7-${randomUUID()}.txt` }, bytes: raw }]);
  await pulse.changed(changes.map(change => change.id));
  return pulse.flush();
}

function opens(bytes, ring, raw) {
  try { return [...decodePack(bytes, { keyProvider: id => id === ring.keyId ? ring.key : null }).objects.values()].some(value => value.equals(raw)); } catch { return false; }
}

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

const removedNames = held => held.removed.map(item => item.machine).sort();

test('a genuine removal made alone across a partition stays out when the person puts out the computer that made it, restart included', { timeout: 60000 }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT', 'LATE']), { HOST, STAY, OUT, LATE } = net.machines;
  await HOST.start();
  await HOST.runtime.host();
  const startLate = () => LATE.start({ timers: { leaseMs: 1500 } });
  await startLate();
  const hostSeen = announce(t, HOST, LATE, net.material);
  await eventually(() => LATE.runtime.status().lease?.state === 'current', 'LATE has no lease from HOST');
  // STAY hosts apart and really puts OUT out; only LATE meets it, and HOST learns of it from LATE.
  await STAY.start();
  await STAY.runtime.host();
  await STAY.runtime.putOut('OUT');
  const stopStay = announce(t, STAY, LATE, await STAY.load());
  await eventually(() => LATE.runtime.status().out.some(item => item.machine === 'OUT'), 'LATE did not sight the removal', 20000);
  await eventually(() => HOST.runtime.status().takeover?.machine === 'STAY' && HOST.runtime.status().out.some(item => item.machine === 'OUT'), 'HOST did not sight the removal');
  const raw = Buffer.from(`made on LATE after the removal was seen ${randomUUID()}`);
  assert.equal((await publish(t, LATE, raw)).published, true);
  stopStay();
  await HOST.runtime.putOut('STAY');
  const fresh = await HOST.load();
  const held = await loadRoster(HOST.keyOptions, net.material.relanId);
  assert.equal(held.version, net.base.version + 1, 'one roster version');
  assert.deepEqual(removedNames(held), ['OUT', 'STAY'], 'the put-out of the proposer carries the computer it put out');
  assert.equal(fresh.rotation, (net.material.rotation ?? 0) + 1, 'one new key');
  await eventually(async () => (await LATE.load()).keyId === fresh.keyId && LATE.runtime.status().roster?.version === held.version && LATE.runtime.status().hostChanges.length === 0,
    'LATE did not take the put-out', 20000);
  await eventually(() => LATE.runtime.encryption().keyId === fresh.keyId, 'the window on LATE did not close');
  const localPack = path.join(LATE.origin.paths.origin, 'machines', 'LATE', 'packs', packFileName(1));
  await eventually(async () => opens(await readFile(localPack), fresh, raw), 'LATE did not seal its window history under the new key');
  for (const restarted of [false, true]) {
    if (restarted) {
      await HOST.runtime.close(); await LATE.runtime.close();
      await HOST.start(); await HOST.runtime.host(); await startLate();
      await sleep(TIMERS.hostLossMs);
    }
    assert.deepEqual(removedNames(await loadRoster(HOST.keyOptions, net.material.relanId)), ['OUT', 'STAY']);
    for (const item of [HOST, LATE]) assert.equal(item.runtime.status().out.some(value => value.machine === 'OUT'), true, `${item.name} keeps OUT out`);
    assert.equal(await leaseOf(t, HOST, fresh.key, fresh.relanId, OUT, held.version), 'member_put_out', 'OUT gets no lease');
    for (const target of [HOST, LATE]) assert.equal((await caller(t, target, net.material.key).readPack('LATE', 1).catch(error => error)) instanceof Error, true, 'the key OUT holds reads nothing');
    assert.equal(opens(await readFile(localPack), net.material, raw), false, 'nothing made after the sighting opens with the key OUT holds');
  }
  hostSeen();
});

test('a forged offer naming every other member: its forger\'s put-out puts them out in the same version, the host serves at once, and each comes back by an approved join', { timeout: 90000 }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT', 'LATE']), { HOST, OUT, LATE } = net.machines;
  await HOST.start();
  await HOST.runtime.host();
  const offer = await offerFrom(t, net, HOST, 'STAY', ['OUT', 'LATE']);
  await eventually(() => HOST.runtime.status().takeover?.machine === 'STAY' && HOST.runtime.status().out.length === 2, 'the forged offer was not sighted');
  await HOST.runtime.putOut('STAY');
  const fresh = await HOST.load();
  const held = await loadRoster(HOST.keyOptions, net.material.relanId);
  assert.equal(held.version, net.base.version + 1, 'one roster version');
  assert.deepEqual(removedNames(held), ['LATE', 'OUT', 'STAY']);
  assert.deepEqual(held.members.map(item => item.machine), ['HOST']);
  // At once: no hold key left, the new key serves, the host change is gone.
  const status = HOST.runtime.status();
  assert.equal(status.takeover, null);
  assert.deepEqual(status.hostChanges, []);
  assert.equal(HOST.runtime.encryption().keyId, fresh.keyId, 'the host seals with the new key at once');
  assert.ok(Array.isArray(await caller(t, HOST, fresh.key).listHeads()), 'the host serves under the new key at once');
  await assert.rejects(caller(t, HOST, net.material.key).listHeads(), 'the key the victims hold is refused');
  await offer.end();
  for (const item of [OUT, LATE]) assert.equal(await leaseOf(t, HOST, fresh.key, fresh.relanId, item, held.version), 'member_put_out', `${item.name} is not let back in by itself`);
  for (const item of [OUT, LATE]) await rejoin(item, HOST, fresh.relanId);
  const after = await loadRoster(HOST.keyOptions, net.material.relanId);
  assert.deepEqual(after.members.map(item => item.machine).sort(), ['HOST', 'LATE', 'OUT']);
  assert.deepEqual(removedNames(after), ['STAY']);
});

for (const ending of ['a rejection on the host', 'an expiry on the host', 'an expiry on a stayer']) test(`putting out the proposer after ${ending} keeps the computer it named out`, { timeout: 60000 }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT', 'LATE']), { HOST, OUT, LATE } = net.machines;
  const stayer = ending === 'an expiry on a stayer';
  await HOST.start(ending === 'an expiry on the host' ? { timers: { takeoverMs: 1500 } } : {});
  await HOST.runtime.host();
  await renew(caller(t, HOST, net.material.key), net.material.relanId, LATE, net.base.version);
  const startLate = () => LATE.start({ timers: { leaseMs: 1500, takeoverMs: 2500 } });
  if (stayer) { await startLate(); announce(t, HOST, LATE, net.material); await eventually(() => LATE.runtime.status().lease?.state === 'current', 'LATE has no lease'); }
  const offer = await offerFrom(t, net, stayer ? LATE : HOST, 'STAY', ['OUT']);
  await eventually(() => HOST.runtime.status().out.some(item => item.machine === 'OUT'), 'HOST did not sight the offer');
  if (ending === 'a rejection on the host') {
    await HOST.runtime.rejectHost('STAY');
    assert.deepEqual(HOST.runtime.status().hostChanges.map(item => item.state), ['rejected']);
  } else if (ending === 'an expiry on the host') {
    await eventually(() => HOST.runtime.status().hostChanges.length === 0 && HOST.runtime.status().roster.version === net.base.version + 1, 'the host expiry did not put OUT out', 10000);
  } else {
    await offer.end();
    await eventually(() => LATE.runtime.status().hostChanges[0]?.state === 'expired', 'the host change did not expire on LATE', 15000);
  }
  await offer.end();
  const before = (await loadRoster(HOST.keyOptions, net.material.relanId)).version;
  await HOST.runtime.putOut('STAY');
  const fresh = await HOST.load();
  const held = await loadRoster(HOST.keyOptions, net.material.relanId);
  assert.equal(held.version, before + 1, 'one roster version');
  assert.deepEqual(removedNames(held), ['OUT', 'STAY'], 'the computer it named stays out');
  assert.deepEqual(HOST.runtime.status().hostChanges, []);
  if (stayer) await eventually(() => LATE.runtime.status().roster?.version === held.version && LATE.runtime.status().hostChanges.length === 0, 'LATE did not take the put-out', 20000);
  for (const restarted of [false, true]) {
    if (restarted) {
      await HOST.runtime.close(); await HOST.start(); await HOST.runtime.host();
      if (stayer) { await LATE.runtime.close(); await startLate(); }
      await sleep(TIMERS.hostLossMs);
    }
    assert.equal(await leaseOf(t, HOST, fresh.key, fresh.relanId, OUT, held.version), 'member_put_out', 'OUT gets no lease');
    assert.equal(HOST.runtime.status().out.some(item => item.machine === 'OUT'), true);
    if (stayer) assert.equal(LATE.runtime.status().out.some(item => item.machine === 'OUT'), true, 'the stayer keeps OUT out');
  }
});

// Changed by decision (2026-11-16, B21e security 8; the person: "Sí, corregir"): the host applies the proposer's put-out late to an
// offer it had not seen. Old assertion (:282-291 before): LATE kept OUT refused in state `out`, restart included, and exchanged nothing
// until the person on HOST put OUT out too. New: LATE brings the offer within one lease renewal, HOST puts OUT out late in one more
// roster version under one new key, LATE settles, restart included, and OUT gets no lease.
test('a stayer whose host put out the proposer without seeing its offer brings it, and the host puts the computers it named out late (changed by decision)', { timeout: 60000 }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT', 'LATE']), { HOST, OUT, LATE } = net.machines;
  await HOST.start();
  await HOST.runtime.host();
  // LATE renews every fifteen seconds, so HOST puts STAY out before LATE brings it the offer.
  const startLate = () => LATE.start();
  await startLate();
  announce(t, HOST, LATE, net.material);
  await eventually(() => LATE.runtime.status().lease?.state === 'current', 'LATE has no lease');
  const offer = await offerFrom(t, net, LATE, 'STAY', ['OUT']);
  await eventually(() => LATE.runtime.status().out.some(item => item.machine === 'OUT'), 'LATE did not sight the offer');
  assert.equal(HOST.runtime.status().takeover, null, 'HOST has not seen the offer');
  await HOST.runtime.putOut('STAY');
  await offer.end();
  const alone = await loadRoster(HOST.keyOptions, net.material.relanId);
  assert.deepEqual(removedNames(alone), ['STAY']);
  await eventually(async () => {
    const latest = await HOST.load();
    return (await LATE.load()).keyId === latest.keyId && LATE.runtime.status().roster?.version === alone.version + 1 && LATE.runtime.status().hostChanges.length === 0
      && LATE.runtime.encryption().keyId === latest.keyId;
  }, 'LATE did not settle after bringing the offer', 15000);
  const held = await loadRoster(HOST.keyOptions, net.material.relanId);
  const latest = await HOST.load();
  assert.deepEqual(removedNames(held), ['OUT', 'STAY'], 'the host put OUT out late');
  assert.deepEqual(HOST.runtime.status().hostChanges.map(item => [item.machine, item.state, item.out.join()]), [['STAY', 'late', 'OUT']]);
  for (const restarted of [false, true]) {
    if (restarted) { await LATE.runtime.close(); await startLate(); await sleep(TIMERS.hostLossMs); }
    const status = LATE.runtime.status();
    assert.deepEqual(status.hostChanges, [], 'nothing is left waiting on LATE');
    assert.equal(status.out.some(item => item.machine === 'OUT'), true, 'OUT stays out on LATE');
    assert.equal(LATE.runtime.encryption().keyId, latest.keyId, 'LATE seals with the key OUT never had');
  }
  assert.equal(await leaseOf(t, HOST, latest.key, latest.relanId, OUT, held.version), 'member_put_out');
});
