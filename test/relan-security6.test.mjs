import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { createServer } from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { openRelanListener, openRelanTransport } from '../engine/relan/http.mjs';
import { createRelanKey, loadRelanKey, saveRelanKey } from '../engine/relan/keys.mjs';
import { openMemberIdentity, requestRekey } from '../engine/relan/rekey.mjs';
import { acceptRoster, createRoster, leaseRequest, loadRoster, nextRoster, saveRoster, validateRoster } from '../engine/relan/roster.mjs';
import { createRelan } from '../engine/relan/runtime.mjs';
import { openOrigin } from '../engine/sync/origin.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

// B21e security 6: a rejected or expired host change ends only the host change; the computers its offers put out stay refused by
// name until the host's own put-out settles them. A rejection matches the offer itself, a stayer brings its offer to its host, and
// status() lists each host change for a later notice screen.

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

// A take-over signed by `proposer` that puts `removed` out, built on `base` (the held roster, or an earlier offer of the same computer),
// shown from the proposer's port and announced to `target` only.
async function offerFrom(t, net, target, proposer, base, removed) {
  const source = net.machines[proposer];
  let value = base === net.base ? nextRoster(base, { host: proposer, hostKey: source.identity.signPublic, legacy: false, takeover: { from: net.base.host, base: net.base.version } }, signer(source.identity)) : base;
  value = validateRoster(JSON.parse(JSON.stringify(nextRoster(value, { members: value.members.filter(item => !removed.includes(item.machine)),
    removed: [...value.removed, ...removed.map(name => ({ ...entry(name, net.machines[name].identity), sequence: 0, rotation: 1, at: new Date().toISOString() }))] }, signer(source.identity)))));
  assert.equal(acceptRoster(value, net.base), 'offer');
  const listener = await openRelanListener({ addresses: ['127.0.0.1'], allowLoopback: true, port: source.port, getKey: () => net.material, transport: { listHeads: async () => [] },
    getState: () => ({ machine: proposer, relanId: net.material.relanId, epoch: 1000, preferred: false, hosting: true, startedAt: Date.now() - 1000, uptimeMs: 1000,
      memberKey: source.identity.public, rosterVersion: value.version, rosterHost: proposer, rosterLegacy: false, rosterGenesis: value.genesis }),
    roster: { getRoster: () => value, handleLease: async () => { throw Object.assign(new Error('unavailable'), { status: 409, code: 'roster_not_host' }); } } });
  t.after(() => listener.close());
  const stop = announce(t, source, target, net.material);
  return { value, async end() { stop(); await listener.close(); } };
}

const secretsOf = material => ['hex', 'base64', 'base64url'].map(encoding => material.key.toString(encoding));

test('G1 and G3: a rejected host change keeps the computers it put out refused by name, across a restart, and lists who proposed it', { timeout: 40000 }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT']), { HOST, OUT } = net.machines;
  await HOST.start();
  await HOST.runtime.host();
  const out = caller(t, HOST, net.material.key);
  assert.ok((await renew(out, net.material.relanId, OUT, net.base.version)).lease, 'OUT holds a lease before the offer');
  const offer = await offerFrom(t, net, HOST, 'STAY', net.base, ['OUT']);
  await eventually(() => HOST.runtime.status().takeover?.machine === 'STAY' && HOST.runtime.status().out.some(item => item.machine === 'OUT'), 'the offer was not sighted');
  const pending = HOST.runtime.status().hostChanges;
  assert.equal(pending.length, 1);
  assert.equal(pending[0].machine, 'STAY');
  assert.equal(pending[0].state, 'pending');
  assert.deepEqual(pending[0].out, ['OUT']);
  assert.ok(Date.parse(pending[0].expiresAt) > Date.parse(pending[0].seenAt), 'the host change says when it expires');
  await HOST.runtime.rejectHost('STAY');
  for (const restarted of [false, true]) {
    if (restarted) {
      // The refusal must survive even after the proposer has gone away.
      await offer.end();
      await HOST.runtime.close();
      await HOST.start();
      await HOST.runtime.host();
      await sleep(TIMERS.hostLossMs);
    }
    const status = HOST.runtime.status();
    assert.equal(status.takeover, null, 'the rejected host change is not shown again');
    assert.equal(status.roster.host, 'HOST');
    assert.equal(status.out.some(item => item.machine === 'OUT'), false, 'only a waiting host change is shown as out');
    assert.deepEqual(status.hostChanges.map(item => [item.machine, item.state, item.out.join()]), [['STAY', 'rejected', 'OUT']]);
    for (const secret of secretsOf(net.material)) assert.equal(JSON.stringify(status.hostChanges).includes(secret), false);
    const answer = await renew(out, net.material.relanId, OUT, net.base.version);
    assert.equal(answer.lease, undefined, 'the computer the rejected offer put out gets no lease');
    await assert.rejects(requestRekey({ address: '127.0.0.1', port: HOST.port, keyring: net.material, identity: OUT.identity, machine: 'OUT', member: 'HOST',
      pinned: HOST.identity.public }), { code: 'member_put_out' });
    assert.notEqual(HOST.runtime.encryption().keyId, net.material.keyId, 'nothing new is sealed with the key OUT holds');
  }
});

test('G1: the host puts out the computers of a rejected host change at its expiry, so they stay out until a join is approved', { timeout: 40000 }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT']), { HOST, STAY } = net.machines;
  await HOST.start({ timers: { takeoverMs: 2500 } });
  await HOST.runtime.host();
  await renew(caller(t, HOST, net.material.key), net.material.relanId, STAY, net.base.version);
  const offer = await offerFrom(t, net, HOST, 'STAY', net.base, ['OUT']);
  await eventually(() => HOST.runtime.status().takeover?.machine === 'STAY', 'the offer was not sighted');
  await HOST.runtime.rejectHost('STAY');
  await offer.end();
  await eventually(async () => (await HOST.load()).keyId !== net.material.keyId && HOST.runtime.status().hostChanges.length === 0, 'the expiry did not settle the rejected host change', 15000);
  const held = await loadRoster(HOST.keyOptions, net.material.relanId);
  assert.equal(held.host, 'HOST');
  assert.equal(held.removed.some(item => item.machine === 'OUT'), true, 'the computer the rejected offer put out stays out');
  assert.equal(held.members.some(item => item.machine === 'STAY'), true, 'nobody else is put out');
});

test('G3: after a rejection, a later offer of the same computer that puts another computer out is seen', { timeout: 40000 }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT', 'LATE']), { HOST, OUT } = net.machines;
  await HOST.start();
  await HOST.runtime.host();
  const out = caller(t, HOST, net.material.key);
  await renew(out, net.material.relanId, OUT, net.base.version);
  const first = await offerFrom(t, net, HOST, 'STAY', net.base, ['LATE']);
  await eventually(() => HOST.runtime.status().takeover?.version === first.value.version, 'the first offer was not sighted');
  await HOST.runtime.rejectHost('STAY');
  await first.end();
  const later = await offerFrom(t, net, HOST, 'STAY', first.value, ['OUT']);
  await eventually(() => HOST.runtime.status().takeover?.version === later.value.version && HOST.runtime.status().out.some(item => item.machine === 'OUT'), 'the later offer was passed over');
  assert.equal((await renew(out, net.material.relanId, OUT, net.base.version)).lease, undefined, 'the computer the later offer put out gets no lease');
  assert.deepEqual(HOST.runtime.status().hostChanges.map(item => [item.machine, item.version, item.state]), [['STAY', later.value.version, 'pending']]);
  await later.end();
});

test('G1 and item 2: a stayer that lets a host change expire keeps its removals refused and brings the offer to its host', { timeout: 60000 }, async t => {
  const net = await admitted(t, ['HOST', 'STAY', 'OUT', 'LATE']), { HOST, LATE, OUT } = net.machines;
  await HOST.start();
  await HOST.runtime.host();
  const start = () => LATE.start({ timers: { leaseMs: 1500, takeoverMs: 2500 } });
  await start();
  announce(t, HOST, LATE, net.material);
  await eventually(() => LATE.runtime.status().lease?.state === 'current', 'LATE has no lease from HOST');
  // Only LATE meets the computer that proposes the host change; HOST learns of it from LATE alone.
  const offer = await offerFrom(t, net, LATE, 'STAY', net.base, ['OUT']);
  await eventually(() => LATE.runtime.status().takeover?.machine === 'STAY', 'LATE did not sight the offer');
  await eventually(() => HOST.runtime.status().takeover?.machine === 'STAY' && HOST.runtime.status().out.some(item => item.machine === 'OUT'), 'LATE did not bring the offer to its host');
  assert.equal((await renew(caller(t, HOST, net.material.key), net.material.relanId, OUT, net.base.version)).lease, undefined, 'the host refuses the computer the offer put out');
  await offer.end();
  await eventually(() => LATE.runtime.status().takeover === null && LATE.runtime.status().hostChanges[0]?.state === 'expired', 'the host change did not expire on LATE', 15000);
  for (const restarted of [false, true]) {
    if (restarted) { await LATE.runtime.close(); await start(); await sleep(TIMERS.hostLossMs); }
    const status = LATE.runtime.status();
    assert.equal(status.out.some(item => item.machine === 'OUT'), false, 'an expired host change is not shown as out');
    assert.deepEqual(status.hostChanges.map(item => [item.machine, item.state, item.out.join()]), [['STAY', 'expired', 'OUT']], 'its removals stay refused');
    assert.notEqual(LATE.runtime.encryption().keyId, net.material.keyId, 'nothing new is sealed with the key OUT holds');
  }
});
