import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer, request } from 'node:http';
import { test } from 'node:test';
import { beginEnrollment, commitmentOf, createEnrollmentHost, ENROLL_VERSION, newDestinationId, pollEnrollment } from '../engine/relan/enrollment.mjs';
import { openRelanListener } from '../engine/relan/http.mjs';

const WINDOW_MS = 600000;

async function member(t, overrides = {}) {
  const material = { key: randomBytes(32), relanId: 'qa-network', keyId: 'qa-key' };
  const clock = { now: Date.now() };
  const host = createEnrollmentHost({ getKey: () => material, now: () => clock.now, ...overrides });
  const listener = await openRelanListener({ enrollment: host, getKey: () => material,
    addresses: ['127.0.0.1'], allowLoopback: true, transport: { listHeads: async () => [], readPack: async () => null } });
  t.after(() => listener.close());
  return { material, clock, host, port: listener.listeners[0].port };
}

async function ask(member, extra = {}) {
  const machine = extra.machine ?? 'SCOUT', destination = extra.destination ?? newDestinationId();
  const begun = await beginEnrollment({ address: '127.0.0.1', port: member.port, network: member.material.relanId, machine, destination, ...extra });
  return { begun, join: { target: { address: '127.0.0.1', port: extra.port ?? member.port }, network: { relanId: begun.network }, machine, destination, request: begun.request } };
}

function forward(port, route, value) {
  const body = Buffer.from(JSON.stringify(value));
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path: route, method: 'POST', agent: false,
      headers: { 'content-type': 'application/json', 'content-length': body.length } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => resolve({ status: response.statusCode, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function proxy(t, port, mutate) {
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', async () => {
      try {
        const body = mutate(req.url, JSON.parse(Buffer.concat(chunks).toString('utf8')));
        const response = await forward(port, req.url, body);
        res.writeHead(response.status, { 'content-type': 'application/json' });
        res.end(response.body);
      } catch { res.writeHead(500); res.end('{}'); }
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return server.address().port;
}

function committed(material) {
  const jPub = randomBytes(32), nJ = randomBytes(16), destination = newDestinationId();
  return { version: ENROLL_VERSION, network: material.relanId, machine: 'SCOUT', destination, returning: false,
    commitment: commitmentOf({ jPub, nJ, machine: 'SCOUT', destination, network: material.relanId, returning: false }) };
}

// QA4a probe 2a: a relay must not change the returning claim behind an identical visible code.
test('QA4a returning tampering is rejected before a request becomes pending', async t => {
  for (const returning of [false, true]) {
    const m = await member(t);
    const port = await proxy(t, m.port, (route, body) => route === '/enroll/request' ? { ...body, returning: !returning } : body);
    await assert.rejects(ask(m, { port, returning }), { code: 'enrollment_refused' });
    assert.equal(m.host.list().length, 0);
  }
});

test('QA4a both returning values retain their transcript through approval and collection', async t => {
  for (const returning of [false, true]) {
    const m = await member(t);
    const { begun, join } = await ask(m, { returning });
    const [shown] = m.host.list();
    assert.equal(shown.returning, returning);
    assert.equal(shown.verification, begun.verification);
    assert.equal(shown.binding, begun.binding);
    await m.host.approve({ id: shown.id, binding: shown.binding });
    await assert.rejects(pollEnrollment({ ...join, returning: !returning }), { code: 'enrollment_refused' });
    const collected = await pollEnrollment(join);
    assert.equal(collected.state, 'approved');
    assert.equal(collected.material.key.equals(m.material.key), true);
  }
});

test('QA4a five pending replacements exhaust one address until its window expires', async t => {
  const m = await member(t);
  let latest;
  for (let count = 0; count < 5; count += 1) latest = await ask(m);
  assert.equal(m.host.list().length, 1);
  await assert.rejects(ask(m), { code: 'enrollment_locked', status: 429 });
  assert.equal((await pollEnrollment(latest.join)).state, 'pending', 'The admitted request can still be collected.');
  m.clock.now += WINDOW_MS - 1;
  await assert.rejects(ask(m), { code: 'enrollment_locked', status: 429 });
  m.clock.now += 1;
  assert.equal((await ask(m)).begun.network, m.material.relanId);
});

test('QA4a failed requests and a successful reveal share the address attempt budget', async t => {
  const m = await member(t);
  for (let count = 0; count < 2; count += 1) await assert.rejects(ask(m, { network: 'other-network' }), { code: 'enrollment_wrong_network' });
  const pending = await ask(m);
  for (let count = 0; count < 2; count += 1) await assert.rejects(ask(m, { network: 'other-network' }), { code: 'enrollment_wrong_network' });
  await assert.rejects(ask(m), { code: 'enrollment_locked', status: 429 });
  assert.equal((await pollEnrollment(pending.join)).state, 'pending');
  assert.equal(m.host.list().length, 1);
  assert.equal((await m.host.handleRequest(committed(m.material), '127.0.0.2')).network, m.material.relanId);
});

test('QA4a an address reserves only five attempts while key lookup is pending', async () => {
  const material = { key: randomBytes(32), relanId: 'qa-network', keyId: 'qa-key' };
  let release, lookups = 0;
  const key = new Promise(resolve => { release = resolve; });
  const host = createEnrollmentHost({ getKey: () => { lookups += 1; return key; } });
  const pending = Promise.allSettled(Array.from({ length: 6 }, () => host.handleRequest(committed(material), '127.0.0.1')));
  release(material);
  const results = await pending;
  assert.equal(lookups, 5);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 5);
  const rejected = results.filter(result => result.status === 'rejected');
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.code, 'enrollment_locked');
  assert.equal(rejected[0].reason.status, 429);
  assert.equal(host.list().length, 0);
});
