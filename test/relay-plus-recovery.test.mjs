import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { saveRelanKey } from '../engine/relan/keys.mjs';
import { createRelayPlusAccount } from '../engine/relay-plus/account.mjs';
import { createRelayPlus } from '../engine/relay-plus/runtime.mjs';
import { hashBytes } from '../engine/service/identity.mjs';
import { stubAclRunner } from '../engine/service/security.mjs';
import { encodePack, packFileName } from '../engine/sync/pack.mjs';
import { openFolderTransport } from '../engine/sync/replicate.mjs';

async function fixture(t) {
  await fs.mkdir('.tmp', { recursive: true });
  const root = await fs.mkdtemp(path.resolve('.tmp/relay-recovery-'));
  let runtime, callback;
  t.mock.method(http, 'createServer', handler => {
    callback = handler;
    return Object.assign(new EventEmitter(), {
      listen: (_port, _host, done) => done(), address: () => ({ port: 44321 }), close() {}, closeAllConnections() {},
    });
  });
  t.after(async () => {
    await runtime?.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const objects = new Map();
  const state = { offline: false, failExchange: false, exchanges: 0 };
  const accountKey = randomBytes(32);
  const options = {
    localDirectory: path.join(root, 'local'), computerId: 'writer', machine: 'QA', deviceName: 'QA',
    mindId: 'qa', baseUrl: 'https://qa.invalid', enabled: true, aclRunner: stubAclRunner(),
    origin: { machine: 'QA', store: {}, paths: { origin: path.join(root, 'origin') } },
    accountKeyStore: { readAccountKey: async () => Buffer.from(accountKey) },
    async fetch(url, request) {
      const route = url.pathname;
      if (route === '/v1/oauth/token') {
        state.exchanges++;
        if (!state.failExchange) return Response.json({ account_id: 'qa-account', deviceId: 'qa-device',
          expiresIn: 900, accessToken: 'a'.repeat(43), refreshToken: 'r'.repeat(43) });
      }
      if (state.offline || route === '/v1/oauth/token') throw Object.assign(new Error('Offline'), { code: 'ENETDOWN' });
      if (route === '/v1/me') return Response.json({ accountId: 'qa-account' });
      if (route === '/v1/usage') return Response.json({});
      if (route === '/v1/bootstrap') return Response.json({ capabilities: { relayPlus: true } });
      if (route === '/v1/changes') {
        request.signal.throwIfAborted();
        return new Promise((_, reject) => request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true }));
      }
      if (route === '/v1/datasets/hivem1nd') return Response.json({});
      if (route.endsWith('/objects')) return Response.json({ objects: [...objects].map(([path, bytes]) =>
        ({ path, size: bytes.length, sha256: hashBytes(bytes) })), after: null });
      const name = route.split('/objects/')[1];
      assert.ok(name, 'unexpected fixture route');
      if (request.method === 'PUT') { objects.set(name, Buffer.from(request.body)); return Response.json({}); }
      if (request.method === 'DELETE') { objects.delete(name); return Response.json({}); }
      return objects.has(name) ? new Response(objects.get(name)) : Response.json({}, { status: 404 });
    },
  };
  const account = createRelayPlusAccount(options);
  async function complete(attempt) {
    const state = new URL(attempt.url).searchParams.get('state');
    let status;
    await callback({ method: 'GET', url: '/callback?' + new URLSearchParams({ state, code: 'c'.repeat(43) }) },
      { writeHead(code) { status = code; }, end() {} });
    return status;
  }
  const material = { key: randomBytes(32), keyId: randomUUID(), relanId: randomUUID() };
  const keyProvider = () => Buffer.from(material.key);
  const local = openFolderTransport({ directory: options.origin.paths.origin, keyProvider });
  const packs = [];
  return { account, options, state, complete,
    async start() {
      const attempt = await account.beginSignIn();
      assert.equal(await complete(attempt), 200);
      await attempt.complete;
      await saveRelanKey(options, material);
      runtime = await createRelayPlus(options);
      return runtime;
    },
    async edit() {
      const sequence = packs.length + 1;
      const pack = encodePack({ machine: 'QA', sequence, changes: [], keyProvider,
        encryption: { algorithm: 'aes-256-gcm', keyId: material.keyId } });
      await local.writePack('QA', sequence, pack);
      packs.push({ sequence, file: packFileName(sequence), bytes: pack.length, hash: hashBytes(pack) });
      await local.writeHead({ format: 'hivem1nd-head-v1', machine: 'QA', sequence, updatedAt: new Date().toISOString(), packs });
    },
    async published(sequence) {
      for (let i = 0; i < 200; i++) {
        if ([...objects.keys()].some(name => name.endsWith('/heads/' + sequence + '.enc'))) return;
        await delay(10);
      }
      assert.fail('The saved account did not publish head ' + sequence);
    },
  };
}

for (const trigger of ['wake', 'status', 'timer']) {
  test('Quantum returning after offline startup publishes on ' + trigger, async t => {
    const f = await fixture(t);
    f.state.offline = true;
    const waits = [];
    f.options.wait = (ms, signal) => new Promise((resolve, reject) => {
      waits.push({ ms, resolve });
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    const runtime = await f.start();
    await f.edit();
    if (trigger === 'timer') {
      for (const [index, ms] of [2000, 4000, 8000, 16000, 30000, 30000].entries()) {
        for (let i = 0; !waits[index] && i < 200; i++) await delay(5);
        assert.equal(waits[index]?.ms, ms);
        if (index === 5) f.state.offline = false;
        waits[index].resolve();
      }
    } else {
      f.state.offline = false;
      if (trigger === 'wake') runtime.wake();
      else await runtime.control({ action: 'status' });
    }
    await f.published(1);
  });
}

test('failed replacement exchange leaves the saved account publishing new edits', async t => {
  const f = await fixture(t);
  const runtime = await f.start();
  await f.edit();
  runtime.wake();
  await f.published(1);
  const replacement = await runtime.control({ action: 'sign-in' });
  f.state.failExchange = true;
  assert.equal(await f.complete(replacement), 400);
  await f.edit();
  runtime.wake();
  await f.published(2);
  assert.equal(f.state.exchanges, 2);
});

test('one busy account rename completes the same authorized sign-in', async t => {
  const f = await fixture(t);
  const attempt = await f.account.beginSignIn();
  const rename = fs.rename;
  let attempts = 0;
  const target = path.join(f.options.localDirectory, 'relay-plus', 'credentials.json');
  const mock = t.mock.method(fs, 'rename', async (from, to) => {
    if (to === target && ++attempts === 1) throw Object.assign(new Error('Busy'), { code: 'EBUSY' });
    return rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    assert.equal(await f.complete(attempt), 200);
    await attempt.complete;
    assert.equal(attempts, 2);
    assert.equal(f.state.exchanges, 1);
  } finally { mock.mock.restore(); syncBuiltinESMExports(); attempt.cancel(); }
});
