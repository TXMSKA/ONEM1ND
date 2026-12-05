import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readdir, stat } from 'node:fs/promises';
import { request } from 'node:http';
import path from 'node:path';
import { hashBytes } from '../engine/service/identity.mjs';
import { openRelanListener, openRelanTransport } from '../engine/relan/http.mjs';
import { encodePack, packFileName } from '../engine/sync/pack.mjs';
import { openFolderTransport } from '../engine/sync/replicate.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

const AT = '2026-11-14T12:00:00.000Z';
const signed = head => ({ ...head, signature: 'A'.repeat(86) });
const verifyHead = head => head.signature === 'A'.repeat(86);
const headOf = (machine, packs) => ({ format: 'hivem1nd-head-v1', machine, sequence: packs.length, updatedAt: AT,
  packs: packs.map((bytes, index) => ({ sequence: index + 1, file: packFileName(index + 1), bytes: bytes.length, hash: hashBytes(bytes) })) });
const packed = (machine, key, sequence = 1) => encodePack({ machine, sequence, changes: [], objects: [],
  encryption: { algorithm: 'aes-256-gcm', keyId: key.keyId }, keyProvider: () => key.key });

async function setup(t, options = {}) {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const key = { keyId: randomUUID(), key: randomBytes(32) };
  const directory = path.join(fixture.root, 'uploads');
  const members = new Set(['HOST', 'STAY', 'OTHER']);
  const folder = extra => openFolderTransport({ directory, store: fixture.store, keyProvider: () => key.key,
    isMember: name => members.has(name), verifyHead, ...options, ...extra });
  return { fixture, key, directory, members, folder };
}

test('uploads reject unknown names before storing their bytes over HTTP and the folder', async t => {
  const h = await setup(t), folder = h.folder();
  const listener = await openRelanListener({ addresses: ['127.0.0.1'], allowLoopback: true, machine: 'HOST', transport: folder,
    getKey: () => h.key, keyProvider: () => h.key.key, isMember: name => h.members.has(name), verifyHead });
  t.after(() => listener.close());
  const remote = openRelanTransport({ address: '127.0.0.1', port: listener.listeners[0].port, key: h.key.key });
  t.after(() => remote.close());
  const stranger = packed('STRANGER', h.key);
  await assert.rejects(remote.writePack('STRANGER', 1, stranger), { code: 'roster_unknown_member' });
  await assert.rejects(folder.writePack('STRANGER', 1, stranger), { code: 'roster_unknown_member' });
  assert.deepEqual(await readdir(path.join(h.directory, 'machines')), []);
  assert.deepEqual(await remote.writePack('STAY', 1, packed('STAY', h.key)), { changed: true });
});

test('concurrent admitted uploads share one total limit across transport instances and restart', async t => {
  const h = await setup(t), firstBytes = packed('STAY', h.key), otherBytes = packed('OTHER', h.key);
  const uploadLimitBytes = Math.max(firstBytes.length, otherBytes.length);
  const first = h.folder({ uploadLimitBytes }), second = h.folder({ uploadLimitBytes });
  const writes = await Promise.allSettled([first.writePack('STAY', 1, firstBytes), second.writePack('OTHER', 1, otherBytes)]);
  assert.equal(writes.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(writes.find(item => item.status === 'rejected').reason.code, 'upload_limit');
  const restarted = h.folder({ uploadLimitBytes });
  await assert.rejects(restarted.writePack('OTHER', 2, packed('OTHER', h.key, 2)), { code: 'upload_limit' });
  const usage = await restarted.reclaimUploads();
  assert.ok(usage.bytes <= uploadLimitBytes);
  assert.equal(usage.count, 1);
});

test('expired uploads are reclaimed after restart while committed history remains', async t => {
  let at = Date.now();
  const h = await setup(t, { now: () => at, uploadTtlMs: 60000 });
  const folder = h.folder(), committed = packed('STAY', h.key), orphan = packed('OTHER', h.key);
  await folder.writePack('STAY', 1, committed);
  await folder.writeHead(headOf('STAY', [committed]));
  await folder.writePack('OTHER', 1, orphan);
  at = (await stat(path.join(h.directory, 'machines', 'OTHER', 'packs', packFileName(1)))).mtimeMs + 60001;
  const restarted = h.folder();
  assert.equal(await restarted.readPack('OTHER', 1), null);
  assert.deepEqual(await restarted.readPack('STAY', 1), committed);
  assert.equal((await restarted.listHeads())[0].machine, 'STAY');
  assert.deepEqual(await readdir(path.join(h.directory, 'machines', 'OTHER', 'packs')), []);
});

test('a signed publication replaces orphan bytes and completes even while the unproven quota is full', async t => {
  const h = await setup(t), orphan = packed('STAY', h.key), legitimate = packed('STAY', h.key), other = packed('OTHER', h.key);
  const folder = h.folder({ uploadLimitBytes: orphan.length + other.length });
  await folder.writePack('STAY', 1, orphan);
  await folder.writePack('OTHER', 1, other);
  await assert.rejects(folder.writePack('STAY', 1, legitimate), { code: 'revision_conflict' });
  const proof = signed(headOf('STAY', [legitimate]));
  assert.equal(await folder.writePack('STAY', 1, legitimate, { proof }), true);
  assert.equal(await folder.writeHead(proof), true);
  assert.deepEqual(await folder.readPack('STAY', 1), legitimate);
  assert.equal((await folder.listHeads())[0].signature, proof.signature);
});

test('removal reclaims pending bytes but the exact retained author proof can restore committed history', async t => {
  const h = await setup(t), folder = h.folder(), bytes = packed('STAY', h.key), proof = signed(headOf('STAY', [bytes]));
  await folder.writePack('STAY', 1, bytes);
  h.members.delete('STAY');
  assert.equal(await folder.readPack('STAY', 1), null);
  await assert.rejects(folder.writePack('STAY', 1, bytes), { code: 'roster_unknown_member' });
  assert.equal(await folder.writePack('STAY', 1, bytes, { proof }), true);
  assert.equal(await folder.writeHead(proof), true);
  assert.deepEqual(await folder.readPack('STAY', 1), bytes);
});

function getHistory(port, route, key) {
  const time = String(Date.now()), nonce = randomBytes(18).toString('base64url');
  const signature = createHmac('sha256', key).update(['GET', route, hashBytes(Buffer.alloc(0)), time, nonce].join('\n')).digest('hex');
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path: route, method: 'GET', agent: false, timeout: 3000,
      headers: { 'x-hivem1nd-time': time, 'x-hivem1nd-nonce': nonce, 'x-hivem1nd-signature': signature } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => resolve({ status: response.statusCode, body: Buffer.concat(chunks), headers: response.headers }));
    });
    req.on('timeout', () => req.destroy(new Error('The fixture history request timed out.')));
    req.on('error', reject); req.end();
  });
}

for (const route of ['/heads', '/packs/HOST/1']) {
  for (const change of ['key rotation', 'lease expiry']) {
    test(`a delayed ${route} response releases no history after ${change}`, { timeout: 10000 }, async t => {
      const key = { keyId: randomUUID(), key: randomBytes(32) }, bytes = packed('HOST', key);
      const heads = [signed(headOf('HOST', [bytes]))];
      let active = key, serving = true, paused = false, release, entered;
      const gate = new Promise(resolve => { release = resolve; });
      const began = new Promise(resolve => { entered = resolve; });
      const read = async value => { if (paused) { entered(); await gate; } return value; };
      const listener = await openRelanListener({ addresses: ['127.0.0.1'], allowLoopback: true,
        getKey: () => active, keyProvider: () => key.key, serving: () => serving,
        transport: { listHeads: () => read(heads), readPack: () => read(bytes) } });
      t.after(async () => { release(); await listener.close(); });
      const port = listener.listeners[0].port;
      const control = await getHistory(port, route, key.key);
      assert.equal(control.status, 200);
      assert.deepEqual(control.body, route === '/heads' ? Buffer.from(JSON.stringify(heads)) : bytes);
      paused = true;
      const pending = getHistory(port, route, key.key);
      await began;
      if (change === 'key rotation') active = { keyId: randomUUID(), key: randomBytes(32) };
      else serving = false;
      release();
      const refused = await pending;
      assert.equal(refused.status, 401);
      assert.deepEqual(JSON.parse(refused.body), { error: 'unauthorized' });
      assert.equal(refused.headers['x-hivem1nd-signature'], undefined, 'the stale key authenticates no history answer');
    });
  }
}
