import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';
import { saveRelanKey } from '../engine/relan/keys.mjs';
import { createRelayPlusAccount } from '../engine/relay-plus/account.mjs';
import { createRelayPlus } from '../engine/relay-plus/runtime.mjs';
import { hashBytes } from '../engine/service/identity.mjs';
import { stubAclRunner } from '../engine/service/security.mjs';
import { encodePack, packFileName } from '../engine/sync/pack.mjs';
import { openFolderTransport } from '../engine/sync/replicate.mjs';

async function until(predicate, message) {
  for (let i = 0; i < 200; i++) {
    if (await predicate()) return;
    await delay(5);
  }
  assert.fail(message);
}

async function fixture(t) {
  t.mock.method(Date, 'now', () => 1_800_000_000_000);
  await fs.mkdir('.tmp', { recursive: true });
  const localDirectory = await fs.mkdtemp(path.resolve('.tmp/relay-policy-'));
  let callback, runtime;
  t.mock.method(http, 'createServer', handler => {
    callback = handler;
    return Object.assign(new EventEmitter(), {
      listen: (_port, _host, done) => done(), address: () => ({ port: 44321 }), close() {}, closeAllConnections() {},
    });
  });
  t.after(async () => {
    await runtime?.close();
    await fs.rm(localDirectory, { recursive: true, force: true, maxRetries: 5 });
  });
  const objects = new Map(), requests = [], waits = [];
  const accountKey = randomBytes(32);
  const options = { localDirectory, computerId: 'writer', machine: 'QA', deviceName: 'QA', mindId: 'qa',
    baseUrl: 'https://qa.invalid', enabled: true, aclRunner: stubAclRunner(),
    origin: { machine: 'QA', store: {}, paths: { origin: path.join(localDirectory, 'origin') } },
    accountKeyStore: { readAccountKey: async () => Buffer.from(accountKey) },
    wait(ms, signal) {
      return new Promise((resolve, reject) => {
        waits.push({ ms, resolve });
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
    async fetch(url, init) {
      const route = url.pathname;
      requests.push(route);
      if (route === '/v1/oauth/token') return Response.json({ account_id: 'qa', deviceId: 'writer', expiresIn: 900,
        accessToken: 'a'.repeat(43), refreshToken: 'r'.repeat(43) });
      if (route === '/v1/oauth/revoke' || route === '/v1/usage' || route === '/v1/datasets/hivem1nd') return Response.json({});
      if (route === '/v1/me') return Response.json({ accountId: 'qa' });
      if (route === '/v1/bootstrap') return Response.json({ capabilities: { relayPlus: true } });
      if (route === '/v1/changes') {
        init.signal.throwIfAborted();
        return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }));
      }
      if (route.endsWith('/objects')) return Response.json({ objects: [...objects].map(([path, bytes]) =>
        ({ path, size: bytes.length, sha256: hashBytes(bytes) })), after: null });
      const name = route.split('/objects/')[1];
      assert.ok(name);
      if (init.method === 'PUT') { objects.set(name, Buffer.from(init.body)); return Response.json({}); }
      return objects.has(name) ? new Response(objects.get(name)) : Response.json({}, { status: 404 });
    },
  };
  const account = createRelayPlusAccount(options);
  const material = { key: randomBytes(32), keyId: randomUUID(), relanId: randomUUID() };
  const keyProvider = () => Buffer.from(material.key);
  const origin = openFolderTransport({ directory: options.origin.paths.origin, keyProvider });
  return { options, requests, waits, account,
    async callback(attempt) {
      const state = new URL(attempt.url).searchParams.get('state');
      const result = {};
      await callback({ method: 'GET', url: '/callback?' + new URLSearchParams({ state, code: 'c'.repeat(43) }) },
        { writeHead(code) { result.status = code; }, end(text) { result.text = text; } });
      return result;
    },
    async start() {
      await saveRelanKey(options, material);
      runtime = await createRelayPlus(options);
      return runtime;
    },
    async edit() {
      const encryption = { algorithm: 'aes-256-gcm', keyId: material.keyId };
      const pack = encodePack({ machine: 'QA', sequence: 1, changes: [], keyProvider, encryption });
      await origin.writePack('QA', 1, pack);
      await origin.writeHead({ format: 'hivem1nd-head-v1', machine: 'QA', sequence: 1, updatedAt: new Date().toISOString(),
        packs: [{ sequence: 1, file: packFileName(1), bytes: pack.length, hash: hashBytes(pack) }] });
    },
    published: () => [...objects.keys()].some(name => name.endsWith('/heads/1.enc')),
  };
}

for (const [label, header, ms] of [
  ['seconds', '60', 60000], ['date', new Date(1_800_000_060_000).toUTCString(), 60000],
  ['seconds above ceiling', '999999', 300000], ['date above ceiling', new Date(1_800_000_900_000).toUTCString(), 300000],
]) {
  test(`successful feed poll / ${label}`, async t => {
    const f = await fixture(t);
    const first = await f.account.beginSignIn();
    await f.callback(first);
    await first.complete;
    const send = f.options.fetch;
    let polls = 0;
    f.options.fetch = (url, settings) => {
      if (url.pathname === '/v1/changes' && ++polls === 1) {
        return Response.json({ changes: [], cursor: 'next' }, { headers: { 'Retry-After': header } });
      }
      return send(url, settings);
    };
    const runtime = await f.start();
    await until(() => f.waits.length, 'the feed did not schedule its wait');
    assert.deepEqual(f.waits.map(w => w.ms), [ms]);
    await f.edit();
    const before = f.requests.length;
    runtime.wake();
    await runtime.control({ action: 'status' });
    await assert.rejects(runtime.control({ action: 'inbox' }), { code: 'relay_retry_pending' });
    assert.equal(f.requests.length, before);
    assert.equal(f.published(), false);
    f.waits[0].resolve();
    await until(f.published, 'the edit did not publish when the feed wait elapsed');
    await until(() => polls === 2, 'polling did not resume');
  });
}

test('status already in flight stops before bootstrap when the feed is throttled', async t => {
  const f = await fixture(t);
  const first = await f.account.beginSignIn();
  await f.callback(first);
  await first.complete;
  const send = f.options.fetch;
  const entered = Promise.withResolvers(), release = Promise.withResolvers(), poll = Promise.withResolvers();
  let hold = false;
  f.options.fetch = async (url, settings) => {
    if (url.pathname === '/v1/changes') return poll.promise;
    if (hold && url.pathname === '/v1/me') { entered.resolve(); await release.promise; }
    return send(url, settings);
  };
  const runtime = await f.start();
  hold = true;
  const checking = runtime.control({ action: 'status' });
  await entered.promise;
  poll.resolve(Response.json({}, { status: 429, headers: { 'Retry-After': '60' } }));
  await until(() => f.waits.length, 'feed throttle was not scheduled');
  const before = f.requests.length;
  release.resolve();
  assert.equal((await checking).sync.state, 'offline');
  assert.deepEqual(f.requests.slice(before), ['/v1/me']);
});

test('a status throttle still gates requests when background sync is disabled', async t => {
  const f = await fixture(t);
  const first = await f.account.beginSignIn();
  await f.callback(first);
  await first.complete;
  const send = f.options.fetch;
  let now = Date.now(), reads = 0;
  f.options.now = () => now;
  f.options.enabled = false;
  f.options.fetch = (url, settings) => {
    if (url.pathname === '/v1/usage' && ++reads === 1) return Response.json({}, { status: 429, headers: { 'Retry-After': '60' } });
    return send(url, settings);
  };
  const runtime = await f.start();
  await runtime.control({ action: 'status' });
  const before = f.requests.length;
  now += 59999;
  await runtime.control({ action: 'status' });
  await assert.rejects(runtime.control({ action: 'inbox' }), { code: 'relay_retry_pending' });
  assert.equal(f.requests.length, before);
  now++;
  assert.equal((await runtime.control({ action: 'status' })).state, 'ready');
  assert.equal(reads, 2);
  assert.equal(f.waits.length, 0);
});

for (const source of ['status', 'feed']) {
  test(`126 replacement sign-in preserves the ${source} wait`, async t => {
    const f = await fixture(t);
    const first = await f.account.beginSignIn();
    await f.callback(first);
    await first.complete;
    const send = f.options.fetch;
    let now = Date.now(), throttled = false;
    f.options.now = () => now;
    f.options.fetch = (url, settings) => {
      if (throttled) return send(url, settings);
      const headers = { 'Retry-After': '60' };
      if (source === 'status' && url.pathname === '/v1/usage') {
        throttled = true;
        return Response.json({}, { status: 429, headers });
      }
      if (source === 'feed' && url.pathname === '/v1/changes') {
        throttled = true;
        return Response.json({ changes: [], cursor: 'next' }, { headers });
      }
      return send(url, settings);
    };
    const runtime = await f.start();
    if (source === 'status') await runtime.control({ action: 'status' });
    await until(() => f.waits.length, 'the server wait did not start');
    const before = f.requests.length;
    const replacement = await runtime.control({ action: 'sign-in' });
    now += 59999;
    assert.equal((await runtime.control({ action: 'status' })).signInPending, true);
    runtime.wake();
    assert.equal(f.requests.length, before, 'the active account sent requests during its wait');
    await assert.rejects(runtime.control({ action: 'inbox' }), { code: 'relay_retry_pending' });
    assert.equal((await runtime.control({ action: 'cancel-sign-in', attemptId: replacement.attemptId })).state, 'sign-in-cancelled');
    assert.equal(f.requests.length, before, 'cancelling a pending replacement sent active account requests');
    assert.equal(f.waits.at(-1).ms, 1);
    now++;
    f.waits.at(-1).resolve();
    await until(() => f.requests.slice(before).includes('/v1/changes'), 'the active account did not reconnect after its wait');
  });
}

test('an error Retry-After gates new requests while its response body is still arriving', async t => {
  const f = await fixture(t);
  const first = await f.account.beginSignIn();
  await f.callback(first);
  await first.complete;
  const send = f.options.fetch;
  const reading = Promise.withResolvers(), finish = Promise.withResolvers();
  f.options.fetch = (url, settings) => {
    if (url.pathname !== '/v1/changes') return send(url, settings);
    const reply = Response.json({}, { status: 429, headers: { 'Retry-After': '60' } });
    reply.json = () => { reading.resolve(); return finish.promise; };
    return reply;
  };
  const runtime = await f.start();
  try {
    await reading.promise;
    const before = f.requests.length;
    await runtime.control({ action: 'status' });
    assert.equal(f.requests.length, before);
    runtime.wake();
    await assert.rejects(runtime.control({ action: 'inbox' }), { code: 'relay_retry_pending' });
    assert.equal(f.requests.length, before);
  } finally { finish.resolve({}); }
});

for (const attemptId of [undefined, 'unknown-attempt']) {
  test(`cancel with ${attemptId ?? 'no id'} preserves a pending sign-in`, async t => {
    const f = await fixture(t);
    const runtime = await f.start();
    const pending = await runtime.control({ action: 'sign-in' });
    assert.equal((await runtime.control({ action: 'cancel-sign-in', attemptId })).state, 'sign-in-inactive');
    assert.equal((await runtime.control({ action: 'status' })).signInPending, true);
    assert.equal((await f.callback(pending)).status, 200);
    assert.equal(f.requests.includes('/v1/oauth/revoke'), false);
  });
}

test('cancel after its own successful callback signs the account out once', async t => {
  const f = await fixture(t);
  const runtime = await f.start();
  const pending = await runtime.control({ action: 'sign-in' });
  assert.equal((await f.callback(pending)).status, 200);
  await until(() => runtime.ready(), 'sign-in did not complete');
  const cancel = () => runtime.control({ action: 'cancel-sign-in', attemptId: pending.attemptId });
  assert.equal((await cancel()).state, 'signed-out');
  assert.equal((await runtime.control({ action: 'status' })).sync.state, 'signed-out');
  assert.equal((await cancel()).state, 'sign-in-inactive');
  assert.equal(f.requests.filter(route => route === '/v1/oauth/revoke').length, 1);
});

test('a stale cancel leaves the replacement committed by another terminal alone', async t => {
  const f = await fixture(t);
  const send = f.options.fetch;
  let second = false;
  f.options.fetch = async (url, settings) => {
    const response = await send(url, settings);
    if (second && url.pathname === '/v1/oauth/token') return Response.json({ ...await response.json(), account_id: 'second' });
    if (second && url.pathname === '/v1/me') return Response.json({ accountId: 'second' });
    return response;
  };
  const runtime = await f.start();
  const first = await runtime.control({ action: 'sign-in' });
  assert.equal((await f.callback(first)).status, 200);
  await until(() => f.requests.includes('/v1/changes'), 'first connection did not finish');
  const replacement = await runtime.control({ action: 'sign-in' });
  second = true;
  const renamed = Promise.withResolvers(), release = Promise.withResolvers();
  const rename = fs.rename;
  const mock = t.mock.method(fs, 'rename', async (from, to) => {
    await rename(from, to);
    if (path.basename(to) === 'credentials.json') { renamed.resolve(); await release.promise; }
  });
  syncBuiltinESMExports();
  try {
    const callback = f.callback(replacement);
    await renamed.promise;
    const stale = runtime.control({ action: 'cancel-sign-in', attemptId: first.attemptId });
    release.resolve();
    assert.equal((await stale).state, 'sign-in-inactive');
    assert.equal((await callback).status, 200);
    assert.equal(typeof first.attemptId, 'string');
    assert.notEqual(first.attemptId, replacement.attemptId);
    assert.equal((await runtime.control({ action: 'status' })).accountId, 'second');
    assert.equal(f.requests.includes('/v1/oauth/revoke'), false);
  } finally { release.resolve(); mock.mock.restore(); syncBuiltinESMExports(); }
});

test('a pre-commit replacement cancellation preserves ownership of the saved account', async t => {
  const f = await fixture(t);
  const runtime = await f.start();
  const first = await runtime.control({ action: 'sign-in' });
  assert.equal((await f.callback(first)).status, 200);
  const replacement = await runtime.control({ action: 'sign-in' });
  const cancel = attemptId => runtime.control({ action: 'cancel-sign-in', attemptId });
  assert.equal((await cancel(replacement.attemptId)).state, 'sign-in-cancelled');
  assert.equal(f.requests.includes('/v1/oauth/revoke'), false);
  assert.equal((await cancel(first.attemptId)).state, 'signed-out');
  assert.equal((await runtime.control({ action: 'status' })).state, 'signed-out');
});

test('the account cancel entry point accepts only the id that owns the sign-in', async t => {
  const f = await fixture(t);
  const first = await f.account.beginSignIn();
  assert.equal((await f.callback(first)).status, 200);
  await first.complete;
  assert.equal((await f.account.cancelSignIn()).state, 'sign-in-inactive');
  assert.equal((await f.account.cancelSignIn(first.attemptId)).state, 'signed-out');
  assert.equal((await f.account.status()).state, 'signed-out');
});

test('the same attempt can sign out its saved account after restart and token refresh', async t => {
  const f = await fixture(t);
  const runtime = await f.start();
  const first = await runtime.control({ action: 'sign-in' });
  assert.equal((await f.callback(first)).status, 200);
  await runtime.close();
  f.options.now = () => Date.now() + 901_000;
  const restarted = await f.start();
  assert.equal(f.requests.filter(route => route === '/v1/oauth/token').length, 2);
  const cancel = await restarted.control({ action: 'cancel-sign-in', attemptId: first.attemptId });
  assert.equal(cancel.state, 'signed-out');
  assert.equal((await restarted.control({ action: 'status' })).state, 'signed-out');
});

const cases = [
  ['network', 2000, () => { throw new TypeError('fetch failed'); }],
  ['cut body', 2000, () => new Response(new Blob([gzipSync('{}').subarray(0, -6)]).stream().pipeThrough(new DecompressionStream('gzip')))],
  ...[[60, 60000], [900, 300000]].map(([seconds, ms]) => [`503 HTTP date +${seconds}s`, ms,
    () => Response.json({}, { status: 503, headers: { 'Retry-After': new Date(Date.now() + seconds * 1000).toUTCString() } })]),
  ...[[408, null, 2000], [429, null, 2000], [429, '17', 17000], [500, null, 2000],
    [503, '60', 60000], [503, '9999999', 300000], [403, null, null]].map(([status, header, ms]) =>
    [String(status) + (header ? ' Retry-After ' + header : ''), ms, () => Response.json(status === 429 && !header ? null : { error: { code: 'fixture_failure' } },
      { status, headers: header ? { 'Retry-After': header } : {} })]),
];

for (const route of ['/v1/me', '/v1/legal/requirements', '/v1/bootstrap']) {
  for (const [cause, ms, fail] of cases) {
    test(`127 consent watcher / ${route} / ${cause}`, async t => {
      const f = await fixture(t);
      const first = await f.account.beginSignIn();
      await f.callback(first);
      await first.complete;
      const send = f.options.fetch;
      let retry = false, attempts = 0, now = Date.now();
      f.options.now = () => now;
      const waiting = Promise.withResolvers();
      const wait = f.options.wait;
      f.options.wait = (delay, signal) => {
        const sleeper = wait(delay, signal);
        waiting.resolve();
        return sleeper;
      };
      f.options.fetch = (url, settings) => {
        if (url.pathname === '/v1/usage' && !retry) {
          return Response.json({ error: { code: 'acceptance_required', fields: { policies: [{ id: 'terms' }] } } }, { status: 403 });
        }
        if (retry && url.pathname === route && ++attempts === 1) return fail();
        if (url.pathname === '/v1/legal/requirements') return Response.json({ policies: [] });
        return send(url, settings);
      };
      const runtime = await f.start();
      assert.equal((await runtime.control({ action: 'status' })).state, 'acceptance-required');
      retry = true;
      const watching = runtime.resumeAcceptance();
      await Promise.race([watching, waiting.promise]);
      if (ms === null) {
        await watching;
        assert.equal(attempts, 1);
        assert.deepEqual(f.waits, []);
        return;
      }
      assert.deepEqual(f.waits.map(wait => wait.ms), [ms]);
      assert.equal(attempts, 1);
      assert.equal(runtime.resumeAcceptance(), watching);
      const before = f.requests.length;
      now += ms - 1;
      const outcome = await runtime.control({ action: 'check-acceptance' });
      assert.equal(outcome.resumed, false);
      assert.equal(outcome.retryAfter, 1);
      assert.equal(f.requests.length, before);
      assert.equal(attempts, 1);
      now++;
      f.waits[0].resolve();
      await watching;
      assert.ok(attempts > 1, 'the watcher did not retry the failed request');
      assert.equal((await runtime.control({ action: 'check-acceptance' })).resumed, true);
    });
  }
}

test('144 recovery stops when the bootstrap cursor repeats', async t => {
  const f = await fixture(t);
  const first = await f.account.beginSignIn();
  await f.callback(first);
  await first.complete;
  const send = f.options.fetch;
  let polls = 0, recovery = false, continuations = 0, listings = 0;
  f.options.fetch = (url, settings) => {
    if (url.pathname === '/v1/changes') {
      if (++polls === 1) return Response.json({ error: { code: 'cursor_expired' } }, { status: 409 });
      if (polls === 2) {
        recovery = true;
        return Response.json({ changes: [], cursor: 'fresh' });
      }
    }
    if (recovery && url.pathname === '/v1/bootstrap') {
      if (!url.searchParams.has('after')) return Response.json({ after: 'same' });
      assert.equal(url.searchParams.get('after'), 'same');
      return Response.json({ after: ++continuations === 4 ? null : 'same' });
    }
    if (['/v1/datasets', '/v1/relay/inbox', '/v1/relay/outbox'].includes(url.pathname)) {
      listings++;
      recovery = false;
      return Response.json({ after: null });
    }
    return send(url, settings);
  };
  const runtime = await f.start();
  await until(async () => polls === 3 || (await runtime.control({ action: 'status' })).sync.code === 'invalid_response',
    'recovery did not settle');
  assert.equal(continuations, 1, 'recovery resent a bootstrap request with the same cursor');
  assert.equal(listings, 0);
  assert.equal(polls, 2);
  assert.deepEqual(f.waits, []);
});

for (const phase of ['startup', 'sync', 'feed', 'inbox', 'status']) {
  for (const [cause, ms, fail] of cases) {
    test(`${phase} / ${cause}`, async t => {
      const f = await fixture(t);
      const attempt = await f.account.beginSignIn();
      assert.equal((await f.callback(attempt)).status, 200);
      await attempt.complete;
      const send = f.options.fetch;
      const route = { startup: '/v1/me', sync: '/v1/bootstrap', feed: '/v1/changes', inbox: '/v1/relay/inbox', status: '/v1/usage' }[phase];
      let armed = phase === 'startup' || phase === 'feed', failures = 0;
      const failed = Promise.withResolvers();
      f.options.fetch = (url, init) => {
        if (armed && !failures && url.pathname === route) {
          failures++;
          failed.resolve();
          return fail();
        }
        return send(url, init);
      };
      const runtime = await f.start();
      await f.edit();
      if (!armed) {
        await until(() => f.requests.includes('/v1/changes'), 'the initial feed did not open');
        armed = true;
        if (phase === 'sync') runtime.wake();
        if (phase === 'inbox') await assert.rejects(runtime.control({ action: 'inbox' }));
        if (phase === 'status') {
          const status = await runtime.control({ action: 'status' });
          if (ms === null) assert.equal(status.state, 'forbidden');
        }
      }
      await failed.promise;
      if (ms === null) {
        if (!['status', 'inbox'].includes(phase)) {
          await until(async () => (await runtime.control({ action: 'status' })).sync.state === 'forbidden',
            'the forbidden response must settle');
        }
        assert.deepEqual(f.waits, []);
        assert.equal(f.published(), false);
        return;
      }
      await until(() => f.waits.length > 0, 'no reconnect was scheduled');
      assert.deepEqual(f.waits.map(wait => wait.ms), [ms]);
      assert.equal(f.published(), false);
      if (ms > 2000) {
        const before = f.requests.length;
        runtime.wake();
        await runtime.control({ action: 'status' });
        await assert.rejects(runtime.control({ action: 'inbox' }), { code: 'relay_retry_pending' });
        assert.equal(f.requests.length, before, 'server delay must survive wake, status and inbox');
        assert.equal(f.published(), false);
      }
      f.waits[0].resolve();
      await until(f.published, 'the pending edit did not publish after the timer');
      const pollsBeforeRecovery = ['sync', 'inbox', 'status'].includes(phase) ? 1 : 0;
      await until(() => f.requests.filter(route => route === '/v1/changes').length > pollsBeforeRecovery, 'the feed did not resume');
    });
  }
}

test('a later status failure schedules recovery with no transport or pending timer', async t => {
  const f = await fixture(t);
  const attempt = await f.account.beginSignIn();
  assert.equal((await f.callback(attempt)).status, 200);
  await attempt.complete;
  const send = f.options.fetch;
  let checks = 0;
  f.options.fetch = (url, settings) => {
    if (url.pathname === '/v1/me') {
      if (++checks === 1) return Response.json({}, { status: 403 });
      if (checks === 2) throw new TypeError('fetch failed');
    }
    return send(url, settings);
  };
  const runtime = await f.start();
  assert.deepEqual(f.waits, []);
  await f.edit();
  assert.equal((await runtime.control({ action: 'status' })).sync.state, 'offline');
  assert.deepEqual(f.waits.map(wait => wait.ms), [2000]);
  f.waits[0].resolve();
  await until(f.published, 'the status failure left the saved account offline');
});

test('cancel-sign-in waits for revocation of a committed replacement before returning', async t => {
  const f = await fixture(t);
  const first = await f.account.beginSignIn();
  assert.equal((await f.callback(first)).status, 200);
  await first.complete;
  const revoking = Promise.withResolvers(), releaseRevoke = Promise.withResolvers();
  const send = f.options.fetch;
  f.options.fetch = async (url, settings) => {
    if (url.pathname === '/v1/oauth/revoke') { revoking.resolve(); await releaseRevoke.promise; }
    return send(url, settings);
  };
  const runtime = await f.start();
  const replacement = await runtime.control({ action: 'sign-in' });
  const renamed = Promise.withResolvers(), acknowledge = Promise.withResolvers();
  const rename = fs.rename;
  const mock = t.mock.method(fs, 'rename', async (from, to) => {
    await rename(from, to);
    if (path.basename(to) === 'credentials.json') { renamed.resolve(); await acknowledge.promise; }
  });
  syncBuiltinESMExports();
  try {
    const callback = f.callback(replacement);
    await renamed.promise;
    let returned = false;
    const cancellation = runtime.control({ action: 'cancel-sign-in', attemptId: replacement.attemptId }).then(result => { returned = true; return result; });
    acknowledge.resolve();
    await revoking.promise;
    assert.equal(returned, false);
    releaseRevoke.resolve();
    assert.equal((await cancellation).state, 'signed-out');
    assert.equal((await callback).status, 400);
    const status = await runtime.control({ action: 'status' });
    assert.equal(status.state, 'signed-out');
    assert.equal(status.sync.state, 'signed-out');
    assert.equal(runtime.ready(), false);
  } finally { acknowledge.resolve(); releaseRevoke.resolve(); mock.mock.restore(); syncBuiltinESMExports(); }
});

test('129 closing the runtime during a committed callback preserves the sign-in', async t => {
  const f = await fixture(t);
  const runtime = await f.start();
  const attempt = await runtime.control({ action: 'sign-in' });
  const renamed = Promise.withResolvers(), acknowledge = Promise.withResolvers();
  const rename = fs.rename;
  const mock = t.mock.method(fs, 'rename', async (from, to) => {
    await rename(from, to);
    if (path.basename(to) === 'credentials.json') { renamed.resolve(); await acknowledge.promise; }
  });
  syncBuiltinESMExports();
  try {
    const callback = f.callback(attempt);
    await renamed.promise;
    const closing = runtime.close();
    acknowledge.resolve();
    await closing;
    assert.equal((await callback).status, 200);
    assert.equal(f.requests.includes('/v1/oauth/revoke'), false);
    const reopened = await f.start();
    assert.equal((await reopened.control({ action: 'status' })).state, 'ready');
  } finally { acknowledge.resolve(); mock.mock.restore(); syncBuiltinESMExports(); }
});

for (const boundary of ['before', 'in flight', 'after']) {
  test(`cancel ${boundary} account rename`, async t => {
    const f = await fixture(t);
    const attempt = await f.account.beginSignIn();
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const rename = fs.rename;
    let landed = false;
    const mock = t.mock.method(fs, 'rename', async (from, to) => {
      if (path.basename(to) !== 'credentials.json') return rename(from, to);
      if (boundary === 'after') { await rename(from, to); landed = true; }
      entered.resolve();
      await release.promise;
      if (boundary === 'before') throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      if (!landed) { await rename(from, to); landed = true; }
    });
    syncBuiltinESMExports();
    try {
      const callback = f.callback(attempt);
      await entered.promise;
      const cancelling = attempt.cancel();
      release.resolve();
      await cancelling;
      const reply = await callback;
      await assert.rejects(attempt.complete, { code: 'sign_in_cancelled' });
      assert.equal((await f.account.status()).state, 'signed-out');
      assert.equal(reply.status, 400);
      assert.doesNotMatch(reply.text, /connected/i);
      assert.equal(landed, boundary !== 'before');
      assert.equal(f.requests.filter(route => route === '/v1/oauth/revoke').length, Number(landed));
    } finally { release.resolve(); mock.mock.restore(); syncBuiltinESMExports(); }
  });
}
