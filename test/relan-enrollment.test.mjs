import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer, request } from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { ackEnrollment, beginEnrollment, cancelEnrollment, commitmentOf, createEnrollmentHost, newDestinationId, pollEnrollment } from '../engine/relan/enrollment.mjs';
import { openRelanListener } from '../engine/relan/http.mjs';
import { createRelanKey } from '../engine/relan/keys.mjs';
import { openFolderTransport } from '../engine/sync/replicate.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

async function memberOf(options = {}) {
  const fixture = await makeCoreFixture({ machine: 'MEMBER' });
  const material = options.noKey ? null : await createRelanKey({ localDirectory: fixture.paths.localDirectory, store: fixture.store });
  const clock = { now: Date.now() };
  const names = new Set(options.names ?? []);
  const enrollment = createEnrollmentHost({ getKey: () => material, now: () => clock.now,
    isNameTaken: async (name, returning) => name === 'MEMBER' || (names.has(name) && !returning), ...options.limits });
  const keyProvider = keyId => keyId === material?.keyId ? material.key : null;
  const folder = openFolderTransport({ directory: path.join(fixture.root, 'mirror'), store: fixture.store, keyProvider });
  const wire = [];
  const listener = await openRelanListener({ transport: folder, keyProvider, getKey: () => material, enrollment,
    addresses: ['127.0.0.1'], allowLoopback: true, longPollMs: 2000, now: () => clock.now,
    getState: () => ({ machine: 'MEMBER', epoch: 1, hosting: true }) });
  return { fixture, material, clock, enrollment, listener, wire, port: listener.listeners[0].port,
    async close() { await listener.close(); enrollment.clear(); await dispose(fixture); } };
}

async function ask(member, options = {}) {
  const machine = options.machine ?? 'SCOUT';
  const destination = options.destination ?? newDestinationId();
  const begun = await beginEnrollment({ address: '127.0.0.1', port: member.port, machine, destination, returning: options.returning ?? false,
    network: options.network === undefined ? member.material.relanId : options.network, onWire: bytes => member.wire.push(Buffer.from(bytes)) });
  const join = { target: { address: '127.0.0.1', port: member.port }, network: { relanId: begun.network }, machine, destination, returning: options.returning ?? false, request: begun.request };
  return { begun, join, destination };
}

function leaks(wire, material) {
  const needles = [material.key, ...['base64url', 'hex', 'base64'].map(encoding => Buffer.from(material.key.toString(encoding)))];
  return wire.some(bytes => needles.some(needle => bytes.includes(needle)));
}

function raw(port, route, value, method = 'POST') {
  const body = Buffer.from(typeof value === 'string' ? value : JSON.stringify(value));
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path: route, method, agent: false, headers: { 'content-type': 'application/json', 'content-length': body.length } }, response => {
      const chunks = []; response.on('data', chunk => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: response.statusCode, json, text });
      });
    });
    req.on('error', reject); req.end(body);
  });
}

async function recorder() {
  const bodies = [];
  const server = createServer((req, res) => {
    const chunks = []; req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => { bodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8'))); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { bodies, port: server.address().port, close: () => new Promise(resolve => server.close(resolve)) };
}

const validRequest = (member, overrides = {}) => {
  const destination = newDestinationId();
  const jPub = randomBytes(32), nJ = randomBytes(16);
  return { version: 'hivem1nd-relan-enroll-v1', network: member.material.relanId, machine: 'SCOUT', destination, returning: false,
    commitment: commitmentOf({ jPub, nJ, machine: 'SCOUT', destination, network: member.material.relanId }), ...overrides };
};

test('permission releases the network key only to the machine that holds the exchange key', async t => {
  const member = await memberOf();
  t.after(() => member.close());
  const { begun, join } = await ask(member);
  const [pending] = member.enrollment.list();
  assert.equal(member.enrollment.list().length, 1);
  assert.equal(pending.machine, 'SCOUT');
  assert.equal(pending.address, '127.0.0.1');
  assert.equal(pending.destination, join.destination);
  assert.match(pending.verification, /^[0-9]{6}$/);
  assert.equal(pending.verification, begun.verification);
  assert.equal(pending.binding, begun.binding);
  assert.equal((await pollEnrollment(join)).state, 'pending');
  await assert.rejects(member.enrollment.approve({ id: pending.id, binding: 'f'.repeat(32) }), { code: 'enrollment_changed' });
  await assert.rejects(member.enrollment.approve({ id: pending.id }), { code: 'enrollment_changed' });
  const before = await pollEnrollment(join);
  assert.equal(before.state, 'pending');
  assert.equal(before.material, undefined);
  assert.equal(leaks(member.wire, member.material), false, 'The key was on the wire before the person approved.');
  await member.enrollment.approve({ id: pending.id, binding: pending.binding });
  assert.equal(member.enrollment.list().length, 0);
  const approved = await pollEnrollment(join);
  assert.equal(approved.state, 'approved');
  assert.deepEqual(approved.material, member.material);
  assert.equal(leaks(member.wire, member.material), false, 'The key crossed the wire unsealed.');
  assert.equal(await ackEnrollment(join), 'done');
  assert.equal((await pollEnrollment(join)).material, undefined);
});

test('the key stays closed to anyone who cannot prove the exchange key, the destination or the peer', async t => {
  const member = await memberOf();
  const catcher = await recorder();
  t.after(async () => { await catcher.close(); await member.close(); });
  const { join } = await ask(member);
  const [pending] = member.enrollment.list();
  await member.enrollment.approve({ id: pending.id, binding: pending.binding });
  // Someone who read the request id off the network but holds no exchange key.
  const guess = await raw(member.port, '/enroll/poll', { id: pending.id, seq: Date.now() + 1, proof: randomBytes(32).toString('base64url') });
  assert.equal(guess.status, 401);
  assert.deepEqual(guess.json, { error: 'enrollment_refused' });
  assert.equal(guess.text.includes('encrypted'), false);
  // The same joiner state with another destination derives other keys, so its proof does not verify.
  await assert.rejects(pollEnrollment({ ...join, destination: newDestinationId() }), { code: 'enrollment_refused' });
  await assert.rejects(pollEnrollment({ ...join, request: { ...join.request, jPriv: randomBytes(32).toString('base64url') } }), { code: 'enrollment_refused' });
  // A valid poll from another peer address is refused; from the right one it is accepted.
  await assert.rejects(pollEnrollment({ ...join, target: { address: '127.0.0.1', port: catcher.port } }));
  const captured = catcher.bodies.at(-1);
  await assert.rejects(member.enrollment.handlePoll(captured, '10.1.2.3'), { code: 'enrollment_refused' });
  assert.equal((await member.enrollment.handlePoll(captured, '127.0.0.1')).state, 'approved');
  await assert.rejects(member.enrollment.handlePoll(captured, '127.0.0.1'), { code: 'enrollment_refused' }, 'The same poll was accepted twice.');
});

test('decline, cancellation from either side and a withdrawn approval release no key', async t => {
  const member = await memberOf();
  t.after(() => member.close());
  const declined = await ask(member);
  await member.enrollment.decline({ id: declined.join.request.id });
  const answer = await pollEnrollment(declined.join);
  assert.equal(answer.state, 'declined');
  assert.equal(answer.material, undefined);
  await assert.rejects(member.enrollment.approve({ id: declined.join.request.id, binding: declined.begun.binding }), { code: 'enrollment_not_pending' });
  const cancelled = await ask(member, { machine: 'SCOUT-B' });
  assert.equal(await cancelEnrollment(cancelled.join), 'cancelled');
  assert.equal(member.enrollment.list().length, 0);
  assert.equal((await pollEnrollment(cancelled.join)).state, 'cancelled');
  await assert.rejects(member.enrollment.approve({ id: cancelled.join.request.id, binding: cancelled.begun.binding }), { code: 'enrollment_not_pending' });
  const withdrawn = await ask(member, { machine: 'SCOUT-C' });
  await member.enrollment.approve({ id: withdrawn.join.request.id, binding: withdrawn.begun.binding });
  await member.enrollment.cancel({ id: withdrawn.join.request.id });
  const late = await pollEnrollment(withdrawn.join);
  assert.equal(late.state, 'cancelled');
  assert.equal(late.material, undefined);
  const refused = await ask(member, { machine: 'SCOUT-D' });
  await member.enrollment.cancel({ id: refused.join.request.id });
  assert.equal((await pollEnrollment(refused.join)).state, 'cancelled');
  assert.equal(leaks(member.wire, member.material), false);
});

test('a request expires before approval, an approval expires before collection and the member forgets both', async t => {
  const member = await memberOf();
  t.after(() => member.close());
  const idle = await ask(member);
  member.clock.now += 5 * 60000 + 1;
  await assert.rejects(member.enrollment.approve({ id: idle.join.request.id, binding: idle.begun.binding }), { code: 'enrollment_expired' });
  const expired = await pollEnrollment(idle.join);
  assert.equal(expired.state, 'expired');
  assert.equal(expired.material, undefined);
  member.clock.now += 61000;
  await assert.rejects(pollEnrollment(idle.join), { code: 'enrollment_unknown', status: 404 });
  const slow = await ask(member, { machine: 'SCOUT-B' });
  await member.enrollment.approve({ id: slow.join.request.id, binding: slow.begun.binding });
  member.clock.now += 120001;
  const gone = await pollEnrollment(slow.join);
  assert.equal(gone.state, 'expired');
  assert.equal(gone.material, undefined);
  assert.equal(leaks(member.wire, member.material), false);
  // A request that is never revealed does not become pending.
  const body = validRequest(member);
  const first = await raw(member.port, '/enroll/request', body);
  assert.equal(first.status, 200);
  member.clock.now += 61000;
  const late = await raw(member.port, '/enroll/reveal', { id: first.json.id, publicKey: randomBytes(32).toString('base64url'), nonce: randomBytes(16).toString('base64url') });
  assert.notEqual(late.status, 200);
  assert.equal(member.enrollment.list().length, 0);
});

test('a forged request or reveal never becomes pending and repeated forgeries lock the peer', async t => {
  const member = await memberOf();
  t.after(() => member.close());
  const extra = await raw(member.port, '/enroll/request', validRequest(member, { extra: true }));
  assert.equal(extra.status, 401);
  assert.deepEqual(extra.json, { error: 'enrollment_refused' });
  assert.equal((await raw(member.port, '/enroll/request', '{not json')).status, 401);
  // Each malformed field is a strike against its own peer.
  const shapes = [validRequest(member, { version: 'other' }), validRequest(member, { machine: 'not a valid name!' }),
    validRequest(member, { commitment: 'short' }), validRequest(member, { destination: 'x' }), validRequest(member, { returning: 'yes' }),
    validRequest(member, { network: 7 })];
  for (const [index, bad] of shapes.entries()) await assert.rejects(member.enrollment.handleRequest(bad, `10.2.0.${index}`), { code: 'enrollment_refused' }, JSON.stringify(bad));
  // A reveal that does not match its commitment is refused and ends the request.
  const honest = validRequest(member);
  const opened = await raw(member.port, '/enroll/request', honest);
  assert.equal(opened.status, 200);
  const forged = await raw(member.port, '/enroll/reveal', { id: opened.json.id, publicKey: randomBytes(32).toString('base64url'), nonce: randomBytes(16).toString('base64url') });
  assert.equal(forged.status, 401);
  assert.equal(member.enrollment.list().length, 0);
  // A committed low-order public key is refused after the exchange, not trusted.
  const destination = newDestinationId(), nJ = randomBytes(16), zero = Buffer.alloc(32);
  const low = await raw(member.port, '/enroll/request', { ...validRequest(member), destination,
    commitment: commitmentOf({ jPub: zero, nJ, machine: 'SCOUT', destination, network: member.material.relanId }) });
  assert.equal(low.status, 200);
  assert.equal((await raw(member.port, '/enroll/reveal', { id: low.json.id, publicKey: zero.toString('base64url'), nonce: nJ.toString('base64url') })).status, 401);
  assert.equal(member.enrollment.list().length, 0);
  // Five refusals lock one peer for ten minutes and no other.
  for (let count = 0; count < 5; count += 1) await assert.rejects(member.enrollment.handleRequest({ junk: count }, '10.0.0.5'), { code: 'enrollment_refused' });
  await assert.rejects(member.enrollment.handleRequest(validRequest(member), '10.0.0.5'), { code: 'enrollment_locked', status: 429 });
  assert.equal((await member.enrollment.handleRequest(validRequest(member), '10.0.0.6')).network, member.material.relanId);
  member.clock.now += 600001;
  assert.equal((await member.enrollment.handleRequest(validRequest(member), '10.0.0.5')).network, member.material.relanId);
});

test('a replayed request, reveal or poll is refused and releases nothing', async t => {
  const member = await memberOf();
  t.after(() => member.close());
  const { join, begun } = await ask(member);
  const bodies = member.wire.filter(bytes => bytes[0] === 0x7b).map(bytes => JSON.parse(bytes.toString('utf8')));
  const requestBody = bodies.find(body => body.commitment);
  const revealBody = bodies.find(body => Object.keys(body).length === 3 && body.nonce && body.publicKey && body.id);
  const again = await raw(member.port, '/enroll/request', requestBody);
  assert.equal(again.status, 409);
  assert.deepEqual(again.json, { error: 'enrollment_replayed' });
  // The captured reveal does not open the request that replaced the first.
  const replacement = await raw(member.port, '/enroll/request', validRequest(member));
  assert.equal(replacement.status, 200);
  assert.equal((await raw(member.port, '/enroll/reveal', { ...revealBody, id: replacement.json.id })).status, 401);
  assert.equal((await raw(member.port, '/enroll/reveal', revealBody)).status, 401);
  assert.equal(member.enrollment.list().length, 0);
  // A poll proof is single use.
  const second = await ask(member, { machine: 'SCOUT-B' });
  await pollEnrollment(second.join, { onWire: bytes => member.wire.push(Buffer.from(bytes)) });
  const captured = member.wire.map(bytes => bytes.toString('utf8')).filter(text => text.startsWith('{"id"')).map(text => JSON.parse(text)).filter(body => body.proof).at(-1);
  const replayed = await raw(member.port, '/enroll/poll', captured);
  assert.equal(replayed.status, 401);
  assert.equal(join.request.id === second.join.request.id, false);
  assert.notEqual(begun.verification, undefined);
  assert.equal(leaks(member.wire, member.material), false);
});

test('a request names the right network, a free machine name and fits the queue', async t => {
  const member = await memberOf({ names: ['LAPTOP'], limits: { maxLive: 2 } });
  t.after(() => member.close());
  await assert.rejects(ask(member, { network: 'another-network' }), { code: 'enrollment_wrong_network', status: 409 });
  await assert.rejects(ask(member, { machine: 'MEMBER' }), { code: 'machine_name_taken', status: 409 });
  await assert.rejects(ask(member, { machine: 'LAPTOP' }), { code: 'machine_name_taken', status: 409 });
  assert.equal((await ask(member, { machine: 'LAPTOP', returning: true })).begun.network, member.material.relanId);
  assert.equal((await ask(member, { machine: 'DESKTOP-NEW', network: null })).begun.network, member.material.relanId);
  assert.equal(member.enrollment.list().length, 1, 'One peer keeps one open request.');
  await member.enrollment.handleRequest(validRequest(member), '10.0.0.7');
  await assert.rejects(member.enrollment.handleRequest(validRequest(member), '10.0.0.8'), { code: 'enrollment_busy', status: 429 });
  const unkeyed = await memberOf({ noKey: true });
  t.after(() => unkeyed.close());
  const result = await raw(unkeyed.port, '/enroll/request', { ...validRequest(member), network: null });
  assert.equal(result.status, 403);
  assert.deepEqual(result.json, { error: 'enrollment_unavailable' });
});

test('a restarted member holds no request, so nothing can be approved or collected afterwards', async t => {
  const member = await memberOf();
  t.after(() => member.close());
  const { join, begun } = await ask(member);
  const [pending] = member.enrollment.list();
  const restarted = createEnrollmentHost({ getKey: () => member.material, now: () => member.clock.now });
  assert.deepEqual(restarted.list(), []);
  await assert.rejects(restarted.approve({ id: pending.id, binding: begun.binding }), { code: 'enrollment_unknown' });
  const catcher = await recorder();
  t.after(() => catcher.close());
  await assert.rejects(pollEnrollment({ ...join, target: { address: '127.0.0.1', port: catcher.port } }));
  await assert.rejects(restarted.handlePoll(catcher.bodies.at(-1), '127.0.0.1'), { code: 'enrollment_unknown', status: 404 });
  member.enrollment.clear();
  assert.deepEqual(member.enrollment.list(), []);
  assert.equal(leaks(member.wire, member.material), false);
});

test('a machine in the middle cannot make the verification codes agree', async t => {
  const member = await memberOf();
  const attackerKey = { relanId: member.material.relanId, keyId: 'attacker', key: randomBytes(32) };
  const attackerHost = createEnrollmentHost({ getKey: () => attackerKey });
  const attackerListener = await openRelanListener({ transport: { listHeads: async () => [] }, keyProvider: () => null, getKey: () => attackerKey, enrollment: attackerHost,
    addresses: ['127.0.0.1'], allowLoopback: true });
  t.after(async () => { await attackerListener.close(); await member.close(); });
  const destination = newDestinationId();
  // The joining machine believes it asks the member; its request reaches the attacker, who asks the real member in its place.
  const toAttacker = await beginEnrollment({ address: '127.0.0.1', port: attackerListener.listeners[0].port, machine: 'SCOUT', destination, network: member.material.relanId });
  const toMember = await beginEnrollment({ address: '127.0.0.1', port: member.port, machine: 'SCOUT', destination, network: member.material.relanId });
  const [pending] = member.enrollment.list();
  assert.equal(pending.machine, 'SCOUT');
  assert.equal(pending.verification, toMember.verification);
  assert.notEqual(pending.verification, toAttacker.verification, 'The person would see matching codes on a relayed request.');
  assert.notEqual(pending.binding, toAttacker.binding);
});

test('the global commitment cache remains bounded across distinct peers and address windows', async t => {
  const member = await memberOf({ limits: { maxLive: 2, handshakeMs: 1, retainMs: 1, ttlMs: 10000000000 } });
  t.after(() => member.close());
  let refused = null, accepted = 0;
  for (let count = 0; count < 4200 && !refused; count += 1) {
    if (count > 0 && count % 256 === 0) member.clock.now += 600001;
    const peer = `10.8.${Math.floor(count / 256)}.${count % 256}`;
    try { await member.enrollment.handleRequest(validRequest(member), peer); accepted += 1; } catch (error) { refused = error; }
    member.clock.now += 2; // Expire unrevealed requests without forgetting the commitments.
  }
  assert.equal(accepted, 4096, 'The commitment cache, rather than the address table, must be the exhausted bound.');
  assert.equal(refused?.code, 'enrollment_busy');
  assert.equal(refused.status, 429);
  assert.equal(member.enrollment.list().length, 0, 'An unrevealed request must not be shown to the person.');
  // Other peers are held back by the same bound, and time frees it.
  await assert.rejects(member.enrollment.handleRequest(validRequest(member), '10.8.0.2'), { code: 'enrollment_busy' });
  member.clock.now += 10000000002;
  assert.equal((await member.enrollment.handleRequest(validRequest(member), '10.8.0.2')).network, member.material.relanId);
});
