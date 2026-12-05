import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { request } from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { createRelan } from '../engine/relan/runtime.mjs';
import { createRelanKey, saveRelanKey } from '../engine/relan/keys.mjs';
import { createRekeyHost, openMemberIdentity, requestRekey } from '../engine/relan/rekey.mjs';
import { createRoster, leaseRequest, nextRoster, saveRoster } from '../engine/relan/roster.mjs';
import { openRelanListener } from '../engine/relan/http.mjs';
import { openOrigin } from '../engine/sync/origin.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

function http(port, route, body, key) {
  const payload = body ? Buffer.from(JSON.stringify(body)) : Buffer.alloc(0);
  const method = body ? 'POST' : 'GET', time = String(Date.now()), nonce = randomUUID();
  const headers = { 'content-type': 'application/json', 'content-length': payload.length };
  if (key) Object.assign(headers, { 'x-hivem1nd-time': time, 'x-hivem1nd-nonce': nonce,
    'x-hivem1nd-signature': createHmac('sha256', key).update([method, route, createHash('sha256').update(payload).digest('hex'), time, nonce].join('\n')).digest('hex') });
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path: route, method, agent: false, headers }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk)); res.on('error', reject);
      res.on('end', () => { const bytes = Buffer.concat(chunks); resolve({ status: res.statusCode, json: JSON.parse(bytes) }); });
    });
    req.on('error', reject); req.end(payload);
  });
}

async function fixture(t) {
  const host = await makeCoreFixture({ machine: 'HOST' }), stay = await makeCoreFixture({ machine: 'STAY' });
  const options = item => ({ localDirectory: item.paths.localDirectory, store: item.store });
  const idH = await openMemberIdentity(options(host)), idS = await openMemberIdentity(options(stay));
  const material = await createRelanKey(options(host));
  const first = createRoster({ relanId: material.relanId, machine: 'HOST', identity: idH, legacy: false });
  const roster = nextRoster(first, { members: [...first.members, { machine: 'STAY', key: idS.public, sign: idS.signPublic }] }, { public: idH.signPublic, sign: idH.sign });
  const current = { ...material, key: randomBytes(32), keyId: randomUUID(), rotation: 1,
    previous: [{ key: material.key, keyId: material.keyId, rotation: 0 }] };
  await saveRelanKey(options(host), current); await saveRoster(options(host), roster);
  const origin = openOrigin({ store: host.store, paths: { ...host.paths, origin: path.join(host.root, 'mirror') }, machine: 'HOST' });
  let runtime;
  const start = async () => {
    runtime = await createRelan({ origin, machine: 'HOST', addresses: ['127.0.0.1'], allowLoopback: true, port: 0,
      discovery: { port: 0, targets: [], broadcast: false }, autoKey: false,
      timers: { initialMs: 20, announceMs: 100, hostLossMs: 200, tickMs: 20, retryMs: 50 } });
    return runtime;
  };
  t.after(async () => { await runtime?.close(); await dispose(host); await dispose(stay); });
  await start();
  return { host, stay, idH, idS, material, current, roster, start, get runtime() { return runtime; },
    get port() { return runtime.status().listeners[0].port; } };
}

test('lease confirmation consumes a fresh answering-host challenge and cannot replay across restart', async t => {
  const f = await fixture(t);
  const make = challenge => leaseRequest({ relanId: f.material.relanId, machine: 'STAY', identity: f.idS,
    version: f.roster.version, now: Date.now(), challenge });
  const lease = body => http(f.port, '/roster/lease', body, f.current.key);
  assert.equal((await http(f.port, '/heads', null, f.current.key)).status, 503);
  const first = make();
  const issued = await lease(first); assert.equal(issued.status, 200); assert.ok(issued.json.challenge);
  assert.equal((await http(f.port, '/heads', null, f.current.key)).status, 503, 'challenge issuance is not member liveness');
  const answer = make(issued.json.challenge);
  assert.equal((await lease(answer)).status, 200);
  assert.equal((await lease(answer)).status, 401, 'answered challenge cannot be reused');
  assert.equal((await http(f.port, '/heads', null, f.current.key)).status, 200);
  await f.runtime.close(); await f.start();
  assert.equal((await lease(answer)).status, 401, 'old signed response has no challenge in this incarnation');
  assert.equal((await lease(first)).status, 200, 'old initial request can only ask a new question');
  assert.equal((await http(f.port, '/heads', null, f.current.key)).status, 503);
  const fresh = await lease(make());
  assert.equal((await lease(make(fresh.json.challenge))).status, 200);
  assert.equal((await http(f.port, '/heads', null, f.current.key)).status, 200);
});

test('a sealed rekey requires a fresh challenge and captured signed answers cannot confirm after restart', async t => {
  const f = await fixture(t);
  let captured;
  const obtained = await requestRekey({ address: '127.0.0.1', port: f.port, keyring: f.material, identity: f.idS,
    machine: 'STAY', member: 'HOST', pinned: f.idH.public, onWire: bytes => {
      try { const value = JSON.parse(bytes); if (value.proof && value.challenge) captured = value; } catch { /* Binary wire data is irrelevant. */ }
    } });
  assert.ok(obtained.key.equals(f.current.key)); assert.ok(captured);
  assert.equal((await http(f.port, '/rekey/request', captured)).status, 401);
  await f.runtime.close(); await f.start();
  assert.equal((await http(f.port, '/rekey/request', captured)).status, 401);
  assert.equal((await http(f.port, '/heads', null, f.current.key)).status, 503);
});

test('unknown and unsigned requesters and a busy admitted identity cannot consume another identity challenge', async t => {
  const f = await fixture(t);
  const extra = await makeCoreFixture({ machine: 'OTHER' }); t.after(() => dispose(extra));
  const id = await openMemberIdentity({ localDirectory: extra.paths.localDirectory, store: extra.store });
  const host = createRekeyHost({ machine: 'HOST', identity: f.idH, getKeyring: () => f.current,
    pins: { get: name => name === 'STAY' ? f.idS.public : name === 'OTHER' ? id.public : null },
    signers: { get: name => name === 'STAY' ? f.idS.signPublic : name === 'OTHER' ? id.signPublic : null } });
  const listener = await openRelanListener({ addresses: ['127.0.0.1'], allowLoopback: true, getKey: () => f.current, transport: {}, rekey: host });
  t.after(() => listener.close());
  const port = listener.listeners[0].port;
  let otherRequest;
  await requestRekey({ address: '127.0.0.1', port, keyring: f.material, identity: id, machine: 'OTHER', member: 'HOST', pinned: f.idH.public,
    onWire: bytes => { const value = JSON.parse(bytes); if (value.proof && !value.challenge) otherRequest = value; } });
  // B21e security 5: an initiation already answered is taken once, so OTHER signs a new one to reserve its challenge.
  const signedBytes = value => Buffer.from(JSON.stringify(['onem1nd-relan-rekey-v1', 'signed', Object.keys(value).sort().map(key => [key, value[key]])]));
  const proofOf = value => createHmac('sha256', f.material.key).update(JSON.stringify(['onem1nd-relan-rekey-v1', 'request', Object.keys(value).sort().map(key => [key, value[key]])])).digest('base64url');
  const { proof: _first, signature: _firstSignature, ...initial } = { ...otherRequest, nonce: randomBytes(16).toString('base64url'), time: Date.now() };
  otherRequest = { ...initial, signature: id.sign(signedBytes(initial)) };
  otherRequest.proof = proofOf(otherRequest);
  const question = await http(port, '/rekey/request', otherRequest); assert.ok(question.json.challenge);
  for (let i = 0; i < 32; i++) {
    assert.equal((await http(port, '/rekey/request', {})).status, 401, 'malformed strangers do not lock out another identity on the same address');
    await requestRekey({ address: '127.0.0.1', port, keyring: f.material, identity: f.idS, machine: 'STAY', member: 'HOST', pinned: f.idH.public });
    const unsigned = { ...otherRequest }; delete unsigned.signature;
    const { proof: _, ...fields } = unsigned;
    unsigned.proof = createHmac('sha256', f.material.key).update(JSON.stringify(['onem1nd-relan-rekey-v1', 'request', Object.keys(fields).sort().map(key => [key, fields[key]])])).digest('base64url');
    assert.equal((await http(port, '/rekey/request', unsigned)).status, 401);
  }
  const { proof: _proof, signature: _signature, ...fields } = { ...otherRequest, challenge: question.json.challenge };
  const body = { ...fields, signature: id.sign(Buffer.from(JSON.stringify(['onem1nd-relan-rekey-v1', 'signed', Object.keys(fields).sort().map(key => [key, fields[key]])]))) };
  body.proof = createHmac('sha256', f.material.key).update(JSON.stringify(['onem1nd-relan-rekey-v1', 'request', Object.keys(body).sort().map(key => [key, body[key]])])).digest('base64url');
  assert.equal((await http(port, '/rekey/request', body)).status, 200, 'OTHER keeps its own reserved challenge');
});

test('a moderate member clock step expires a challenged lease without revival', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  const keyOptions = { localDirectory: f.stay.paths.localDirectory, store: f.stay.store };
  await saveRelanKey(keyOptions, f.current); await saveRoster(keyOptions, f.roster);
  const clock = { offset: 0 };
  const origin = openOrigin({ store: f.stay.store, paths: { ...f.stay.paths, origin: path.join(f.stay.root, 'mirror') }, machine: 'STAY' });
  const member = await createRelan({ origin, machine: 'STAY', addresses: ['127.0.0.1'], allowLoopback: true, port: 0,
    now: () => Date.now() + clock.offset, discovery: { port: 0, targets: [{ address: '127.0.0.1', port: f.runtime.status().discovery[0].port }] },
    timers: { initialMs: 20, announceMs: 40, hostLossMs: 200, tickMs: 20, retryMs: 50 } });
  t.after(() => member.close());
  await f.runtime.host();
  const until = Date.now() + 5000;
  while (member.status().lease.state !== 'current' && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(member.status().lease.state, 'current');
  await f.runtime.close();
  clock.offset = 15000;
  assert.equal(member.status().lease.state, 'lapsed');
  clock.offset = 0;
  assert.equal(member.status().lease.state, 'lapsed', 'returning the wall clock does not revive the lease');
});

test('4096 refused removed-member requests cannot deny a genuine admitted member its key', { timeout: 60000 }, async t => {
  const f = await fixture(t);
  const ring = { ...f.current, out: [{ machine: 'OUT', rotation: 1, sequence: 0, at: new Date().toISOString() }] };
  const host = createRekeyHost({ machine: 'HOST', identity: f.idH, getKeyring: () => ring,
    pins: { get: name => name === 'STAY' ? f.idS.public : null }, signers: { get: name => name === 'STAY' ? f.idS.signPublic : null } });
  const listener = await openRelanListener({ addresses: ['127.0.0.1'], allowLoopback: true, getKey: () => ring, transport: {}, rekey: host });
  t.after(() => listener.close());
  const port = listener.listeners[0].port;
  for (let i = 0; i < 4096; i++) {
    const body = { version: 'onem1nd-relan-rekey-v1', network: f.material.relanId, machine: 'OUT', member: 'HOST', keyId: f.material.keyId,
      rotation: 0, identity: f.idS.public, publicKey: randomBytes(32).toString('base64url'), nonce: randomBytes(16).toString('base64url'), time: Date.now() };
    body.proof = createHmac('sha256', f.material.key).update(JSON.stringify(['onem1nd-relan-rekey-v1', 'request', Object.keys(body).sort().map(key => [key, body[key]])])).digest('base64url');
    const result = await http(port, '/rekey/request', body);
    assert.deepEqual([result.status, result.json.error], [403, 'member_put_out']);
  }
  const obtained = await requestRekey({ address: '127.0.0.1', port, keyring: f.material, identity: f.idS,
    machine: 'STAY', member: 'HOST', pinned: f.idH.public });
  assert.ok(obtained.key.equals(f.current.key), 'refused traffic consumed none of the admitted identity replay budget');
});
