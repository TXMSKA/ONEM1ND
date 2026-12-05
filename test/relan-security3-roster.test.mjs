import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { acceptRoster, createRoster, leaseRequest, legacyEntry, loadRoster, nextRoster, readLeaseRequest, saveRoster,
  signerOf, signHandoff, validateRoster } from '../engine/relan/roster.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

function identity() {
  const signer = signerOf(randomBytes(32));
  return { public: randomBytes(32).toString('base64url'), signPublic: signer.public, sign: signer.sign, signer };
}

const entry = (machine, id) => ({ machine, key: id.public, sign: id.signPublic });
const wire = value => validateRoster(JSON.parse(JSON.stringify(value)));

function network(names = ['HOST', 'STAY', 'OUT', 'LATE']) {
  const ids = Object.fromEntries(names.map(name => [name, identity()]));
  const first = createRoster({ relanId: randomUUID(), machine: 'HOST', identity: ids.HOST, legacy: false });
  return { ids, base: nextRoster(first, { members: names.map(name => entry(name, ids[name])) }, ids.HOST.signer) };
}

test('a first upgrade roster grants no admission to old keys, remembered names or copied public identities', () => {
  const host = identity(), real = identity(), stranger = identity();
  for (const attested of [[], [{ machine: 'OLD', key: null }], [{ machine: 'REAL', key: real.public }]]) {
    const roster = createRoster({ relanId: randomUUID(), machine: 'HOST', identity: host, legacy: true, attested });
    assert.deepEqual(wire(roster).members, [entry('HOST', host)]);
    for (const request of [entry('STRANGER', stranger), entry('OLD', stranger), entry('REAL', real),
      { machine: 'REAL', key: real.public, sign: stranger.signPublic }]) {
      assert.equal(legacyEntry(roster, request), false, `${request.machine} needs an approved enrollment`);
    }
  }
});

test('a member offline across thirty-two handoffs authenticates the complete persisted chain', async t => {
  const hosts = ['HOST', ...Array.from({ length: 32 }, (_, index) => `H${index + 1}`)];
  const { ids, base } = network([...hosts, 'LATE']);
  let current = base;
  const versions = [base];
  for (const name of hosts.slice(1)) {
    const from = current.host;
    current = nextRoster(current, { host: name, hostKey: ids[name].signPublic }, ids[name].signer);
    current.handoff = signHandoff(current, from, ids[from].signer);
    versions.push(current);
  }
  current = nextRoster(current, {}, ids[current.host].signer);
  assert.equal(current.chain.length, 32);
  const fixture = await makeCoreFixture({ machine: 'LATE' });
  t.after(() => dispose(fixture));
  const options = { localDirectory: fixture.paths.localDirectory, store: fixture.store };
  await saveRoster(options, current);
  const saved = await loadRoster(options, current.relanId);
  assert.equal(saved.chain.length, 32);
  for (const known of versions) assert.equal(acceptRoster(saved, known), 'adopt', `from version ${known.version}`);
  const truncated = wire({ ...saved, chain: saved.chain.slice(1) });
  assert.equal(acceptRoster(truncated, base), 'keep');
  const forged = structuredClone(saved);
  forged.chain[20].signature = ids.LATE.sign(Buffer.from('forged handoff'));
  assert.equal(acceptRoster(wire(forged), base), 'keep');
});

test('a roster too large to reload refuses before replacing its authenticated history', async t => {
  const { ids, base } = network();
  const next = nextRoster(base, { host: 'STAY', hostKey: ids.STAY.signPublic }, ids.STAY.signer);
  next.handoff = signHandoff(next, 'HOST', ids.HOST.signer);
  const current = nextRoster(next, {}, ids.STAY.signer);
  const fixture = await makeCoreFixture({ machine: 'LATE' });
  t.after(() => dispose(fixture));
  const options = { localDirectory: fixture.paths.localDirectory, store: fixture.store };
  await saveRoster(options, current);
  const oversized = { ...current, chain: Array.from({ length: 4096 }, () => current.chain[0]) };
  assert.ok(Buffer.byteLength(JSON.stringify(oversized)) > 1 << 20);
  await assert.rejects(saveRoster(options, oversized), { status: 409, code: 'roster_busy' });
  assert.deepEqual(await loadRoster(options, base.relanId), wire(current));
});

test('a live or returning host offers a takeover to its person and grants no automatic handoff', () => {
  const { ids, base } = network();
  const takeover = nextRoster(base, { host: 'STAY', hostKey: ids.STAY.signPublic,
    takeover: { from: 'HOST', base: base.version } }, ids.STAY.signer);
  for (const authority of [false, true]) assert.equal(acceptRoster(wire(takeover), base, { authority }), 'offer');
  assert.equal(takeover.handoff, null);
  const phantom = identity();
  const later = nextRoster(takeover, { members: [...takeover.members.filter(item => item.machine !== 'OUT'), entry('PHANTOM', phantom)],
    removed: [{ ...entry('OUT', ids.OUT), at: new Date().toISOString(), rotation: 1, sequence: 0 }] }, ids.STAY.signer);
  for (const authority of [false, true]) assert.equal(acceptRoster(wire(later), base, { authority }), 'offer');
  assert.equal(later.chain[0].kind, 'takeover');
  assert.equal(acceptRoster(wire(later), wire(takeover)), 'adopt', 'a person that accepted STAY follows its later versions');
  const handed = { ...takeover, handoff: signHandoff(takeover, 'HOST', ids.HOST.signer) };
  assert.equal(acceptRoster(wire(handed), base), 'adopt', 'an explicit current-host handoff remains authenticated');
});

test('a takeover that changes the replaced membership is never offered, including to the replaced host', () => {
  const { ids, base } = network();
  const rogue = identity();
  for (const members of [base.members.filter(item => item.machine !== 'OUT'), [...base.members, entry('PHANTOM', rogue)],
    base.members.map(item => item.machine === 'LATE' ? entry('LATE', rogue) : item)]) {
    const takeover = nextRoster(base, { host: 'STAY', hostKey: ids.STAY.signPublic, members,
      takeover: { from: 'HOST', base: base.version } }, ids.STAY.signer);
    for (const authority of [false, true]) {
      assert.equal(acceptRoster(wire(takeover), base, { authority }), 'keep');
      assert.equal(acceptRoster(wire(nextRoster(takeover, {}, ids.STAY.signer)), base, { authority }), 'keep');
    }
  }
});

test('a lease challenge is signed with the request identity and cannot be substituted', () => {
  const member = identity(), now = Date.now();
  const challenge = randomBytes(18).toString('base64url');
  const body = leaseRequest({ relanId: randomUUID(), machine: 'STAY', identity: member, version: 2, now, challenge });
  assert.equal(readLeaseRequest(body, { now }).challenge, challenge);
  assert.throws(() => readLeaseRequest({ ...body, challenge: randomBytes(18).toString('base64url') }, { now }), { code: 'roster_refused' });
  const { challenge: _challenge, ...missing } = body;
  assert.throws(() => readLeaseRequest(missing, { now }), { code: 'roster_refused' });
  assert.throws(() => readLeaseRequest({ ...body, challenge: 'invalid' }, { now }), { code: 'roster_refused' });
  const initial = leaseRequest({ relanId: body.relanId, machine: 'STAY', identity: member, version: 2, now });
  assert.equal(readLeaseRequest(initial, { now }).challenge, undefined, 'an initial signed ask can obtain a challenge');
});
