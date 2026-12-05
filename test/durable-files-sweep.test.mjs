import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import syncFs from 'node:fs';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { openJoinCheckpoint, newDestinationId } from '../engine/relan/enrollment.mjs';
import { createRelanKey, loadRelanKey, removeRelanKey, saveRelanKey, readPrivateJson, writePrivateJson } from '../engine/relan/keys.mjs';
import { openKnownPeers } from '../engine/relan/peers.mjs';
import { createRelayPlusAccount } from '../engine/relay-plus/account.mjs';
import { createRelayPlus } from '../engine/relay-plus/runtime.mjs';
import { connect as connectVault, ensureRunning, installedApp, fileTokenStore } from '../engine/relay-plus/vault-client/index.js';
import { readAccountKey, removeAccountKey } from '../engine/relay-plus/cosmic-keys/index.mjs';
import { openMemberIdentity, openPins } from '../engine/relan/rekey.mjs';
import { createRoster, nextRoster, saveRoster, signerOf } from '../engine/relan/roster.mjs';
import { createRelan } from '../engine/relan/runtime.mjs';
import { canonicalJson } from '../engine/service/identity.mjs';
import { openNetworkSettings, markNetworkUndecided } from '../engine/service/network-settings.mjs';
import { recoverIncomingGroups } from '../engine/sync/apply.mjs';
import { openOrigin, publishPack, readOriginPack, resealPacks } from '../engine/sync/origin.mjs';
import { openSync } from '../engine/sync/store.mjs';
import { watchLocalChanges } from '../engine/service/local-watch.mjs';
import { decodePack, encodePack, packFileName } from '../engine/sync/pack.mjs';
import { atomicWriteFile, readTextIfPresent } from '../engine/records.mjs';
import { atomicWrite, readBytes, exclusiveRecord } from '../engine/service/store.mjs';
import { durableFileFailure, readDurableFile, removeDurableFile } from '../engine/relan/durable-files.mjs';
import { writeDurable } from '../engine/sync/origin.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

// Only generated fixtures enter the snapshots. A mismatch reports names and digests.
async function snapshot(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true, recursive: true });
  const result = {};
  for (const entry of entries.filter(entry => entry.isFile())) {
    const file = path.join(entry.parentPath, entry.name);
    result[path.relative(directory, file)] = createHash('sha256').update(await fs.readFile(file)).digest('hex');
  }
  return result;
}

const sweepRow = new AsyncLocalStorage();
async function fault(defaultFile, operation, code, persistent, run, aclRunner, startAt = 1) {
  let calls = 0;
  const file = () => sweepRow.getStore()?.file ?? defaultFile;
  const originals = {};
  const hit = () => {
    calls++;
    const row = sweepRow.getStore();
    const attempt = row ? ++row.calls : calls;
    if (attempt === startAt || attempt > startAt && persistent) throw Object.assign(new Error('injected fixture I/O failure'), { code });
  };
  const temporary = name => typeof name === 'string' && name.startsWith(file() + '.') && name.endsWith('.tmp');
  function wrap(name, replacement) {
    originals[name] = fs[name];
    fs[name] = replacement(originals[name]);
  }
  wrap('lstat', stat => (name, ...args) => {
    if (name === file() && operation === 'lookup') hit();
    return stat(name, ...args);
  });
  wrap('realpath', resolve => (name, ...args) => {
    if (operation === 'stagingLookup' && name === path.dirname(file())) hit();
    return resolve(name, ...args);
  });
  wrap('open', open => async (name, flags, ...rest) => {
    const reading = flags === 'r' || typeof flags === 'number';
    if (name === file() && reading && operation === 'open') hit();
    if (temporary(name) && !reading && operation === 'stage') hit();
    const handle = await open(name, flags, ...rest);
    const methods = name === file() && reading ? { stat: 'stat', read: 'read', readFile: 'read', close: 'close' }
      : temporary(name) ? { writeFile: 'write', sync: 'sync', close: 'stageClose' } : {};
    for (const [method, phase] of Object.entries(methods)) {
      if (phase !== operation) continue;
      const original = handle[method].bind(handle);
      handle[method] = method === 'close' ? async () => { await original(); hit(); } : (...args) => { hit(); return original(...args); };
    }
    return handle;
  });
  wrap('readFile', read => (name, ...args) => {
    if (name === file() && operation === 'read') hit();
    return read(name, ...args);
  });
  wrap('rename', rename => (from, to) => {
    if (to === file() && operation === 'rename') hit();
    return rename(from, to);
  });
  wrap('link', link => (from, to) => {
    if (to === file() && operation === 'link') hit();
    return link(from, to);
  });
  for (const method of ['rm', 'unlink']) wrap(method, remove => (name, ...args) => {
    if (name === file() && operation === 'remove' || temporary(name) && operation === 'tempRemove') hit();
    return remove(name, ...args);
  });
  const syncOriginals = {};
  const handles = new Set();
  function wrapSync(method, replacement) {
    syncOriginals[method] = syncFs[method];
    syncFs[method] = replacement(syncOriginals[method]);
  }
  wrapSync('lstatSync', stat => (name, ...args) => {
    if (!aclRunner && (name === file() && operation === 'acl' || temporary(name) && operation === 'stageAcl')) hit();
    return stat(name, ...args);
  });
  wrapSync('openSync', open => (name, ...args) => {
    if (name === file() && operation === 'openSync') hit();
    const fd = open(name, ...args);
    if (name === file()) handles.add(fd);
    return fd;
  });
  for (const [method, phase] of [['fstatSync', 'statSync'], ['readSync', 'readSync']]) {
    wrapSync(method, original => (fd, ...args) => {
      if (handles.has(fd) && operation === phase) hit();
      return original(fd, ...args);
    });
  }
  wrapSync('closeSync', close => (fd, ...args) => {
    const tracked = handles.delete(fd);
    const result = close(fd, ...args);
    if (tracked && operation === 'closeSync') hit();
    return result;
  });
  const check = aclRunner?.check;
  if (aclRunner) aclRunner.check = function (name, ...args) {
    if (name === file() && operation === 'acl' || temporary(name) && operation === 'stageAcl') hit();
    return check.call(this, name, ...args);
  };
  syncBuiltinESMExports();
  try { await run(); }
  finally {
    Object.assign(fs, originals);
    Object.assign(syncFs, syncOriginals);
    if (aclRunner) aclRunner.check = check;
    syncBuiltinESMExports();
  }
  return calls;
}

async function fixture(t) {
  const f = await makeCoreFixture({ machine: 'HOST' });
  const options = { localDirectory: f.paths.localDirectory, store: f.store };
  const origin = openOrigin({ ...options, paths: { ...f.paths, origin: path.join(f.root, 'mirror') }, machine: 'HOST' });
  let runtime;
  t.after(async () => { try { await runtime?.close(); } finally { await dispose(f); } });
  return { options, origin, now: f.clock.now, async start() {
    await runtime?.close();
    runtime = await createRelan({ origin, interfaces: [], now: () => f.clock.now });
    return runtime;
  } };
}

for (const [id, kind, operation, code] of [
  ['090', 'hold', 'acl', 'ENOENT'], ['096', 'pins', 'read', 'EBUSY'],
  ['097', 'left', 'read', 'EBUSY'], ['098', 'join', 'read', 'EBUSY'],
]) {
  test(`${id} ${kind} / ${operation} / ${code} once`, { skip: operation === 'acl' && process.platform !== 'win32' }, async t => {
    const { options, now, start } = await fixture(t);
    const { relanId } = await createRelanKey(options);
    const name = `relan-${kind}.json`, file = path.join(options.localDirectory, name);
    const nextPin = randomBytes(32).toString('base64url');
    if (kind === 'pins') await (await openPins(options)).learn('FIRST', nextPin);
    if (kind === 'left') await writePrivateJson(options, name, { format: 'hivem1nd-relan-left-v1', relanId });
    if (kind === 'join') await openJoinCheckpoint(options).write({ phase: 'complete', destination: newDestinationId(),
      network: { relanId }, target: { address: '192.168.1.2', port: 43119 }, startedAt: now });
    if (kind === 'hold') await writePrivateJson(options, name, { marker: true });
    const calls = await fault(file, operation, code, false, async () => {
      if (kind === 'hold') assert.equal((await readPrivateJson(options, name))?.marker, true);
      else if (kind === 'pins') {
        const pins = await openPins(options);
        await pins.learn('NEXT', nextPin);
        assert.deepEqual((await openPins(options)).names().sort(), ['FIRST', 'NEXT']);
      } else {
        const runtime = await start();
        if (kind === 'left') assert.equal(runtime.status().publishing, false);
        else assert.equal(runtime.status().join?.phase, 'complete');
      }
    }, options.store.aclRunner);
    assert.ok(calls >= 2);
  });
}

for (const phase of ['prepared', 'committed']) {
  test(`101 ${phase} publication / post-open ENOENT / saved edit`, async t => {
    const f = await makeCoreFixture({ machine: 'HOST' });
    t.after(() => dispose(f));
    const options = { store: f.store, localDirectory: f.paths.localDirectory };
    const material = await createRelanKey(options);
    const held = { keyId: randomUUID(), key: randomBytes(32) };
    await writePrivateJson(options, 'relan-hold.json', { format: 'onem1nd-relan-hold-v1',
      relanId: material.relanId, keyId: held.keyId, key: held.key.toString('base64url') });
    const paths = { ...f.paths, origin: path.join(f.root, 'mirror') };
    const origin = openOrigin({ store: f.store, paths, machine: 'HOST', keyProvider: id => id === held.keyId ? held.key : material.key });
    const raw = Buffer.from('a saved edit'), hash = createHash('sha256').update(raw).digest('hex');
    const change = { format: 'hivem1nd-change-v1', id: randomUUID(), machine: 'HOST', at: new Date(f.clock.now).toISOString(),
      target: { kind: 'mind', path: 'user/fixture.txt' }, operation: 'put', hash, size: raw.length, baseHash: null, messageId: null, transactionId: null };
    const pack = encodePack({ machine: 'HOST', sequence: 1, changes: [change], objects: [{ hash, raw }],
      encryption: { algorithm: 'aes-256-gcm', keyId: held.keyId }, keyProvider: origin.keyProvider });
    if (phase === 'prepared') {
      origin.fault = 'before-head';
      await assert.rejects(() => publishPack(origin, pack), { code: 'injected_crash' });
    } else await publishPack(origin, pack);
    const file = phase === 'prepared' ? path.join(paths.localDirectory, 'outgoing', 'publication.json')
      : path.join(paths.origin, 'machines', 'HOST', 'head.json');
    const hits = await fault(file, 'read', 'ENOENT', false, async () => {
      const runtime = await createRelan({ origin, interfaces: [] });
      try {
        const recovered = decodePack(await readOriginPack(origin, 'HOST', 1), { keyProvider: runtime.keyProvider });
        assert.ok(recovered.objects.get(hash)?.equals(raw), 'restart recovers the saved edit');
        const hold = await fs.stat(path.join(paths.localDirectory, 'relan-hold.json')).catch(e => { if (e.code !== 'ENOENT') throw e; });
        assert.equal(Boolean(hold), phase === 'prepared');
      } finally { await runtime.close(); }
    });
    assert.ok(hits >= 2);
  });
}

const ioCodes = ['EPERM', 'EBUSY', 'EACCES', 'ENOENT', 'EIO'];
const readOps = ['lookup', 'open', 'stat', ...(process.platform === 'win32' ? ['acl'] : []), 'read', 'close'];
const writeOps = ['stage', 'write', 'sync', 'stageClose', 'rename'];
const relanFiles = ['key', 'hold', 'roster', 'sighting', 'rejected', 'late', 'member', 'peers', 'pins', 'left', 'join'];
const fileOf = kind => `relan-${kind}.json`;

// A pending signed offer keeps the original hold in use. The already-complete join and
// remembered diagnostics exercise startup with every local ReLAN file present at once.
async function enrolled(t) {
  const f = await fixture(t);
  const { options, now } = f;
  const { relanId } = await createRelanKey(options);
  const id = await openMemberIdentity(options);
  const signer = signerOf(randomBytes(32));
  const member = machine => ({ machine, key: randomBytes(32).toString('base64url'), sign: signerOf(randomBytes(32)).public });
  const first = createRoster({ relanId, machine: 'HOST', identity: id, legacy: false });
  const peer = { ...member('PEER'), sign: signer.public }, out = member('OUT');
  const held = nextRoster(first, { members: [...first.members, peer, out] }, { public: id.signPublic, sign: id.sign });
  const taken = nextRoster(held, { host: 'PEER', hostKey: peer.sign, takeover: { from: 'HOST', base: held.version } }, signer);
  const removed = { ...out, sequence: 0, rotation: 1, at: new Date(now).toISOString() };
  const offer = nextRoster(taken, { members: taken.members.filter(m => m.machine !== 'OUT'), removed: [removed] }, signer);
  const names = [{ ...removed, base: held.version }];
  const format = 'onem1nd-relan-sighting-v3';
  const sign = fields => id.sign(Buffer.from(canonicalJson(fields)));
  await saveRoster(options, held);
  await writePrivateJson(options, fileOf('sighting'), { format, offers: [{ offer, state: 'pending', at: now, names }], heads: [], at: now,
    signature: sign([format, 'HOST', [[offer.signature, 'pending', now, names]], [], now]) });
  for (const [kind, format] of [['late', 'onem1nd-relan-late-v1'], ['rejected', 'onem1nd-relan-rejected-v2']]) {
    await writePrivateJson(options, fileOf(kind), { format, entries: [], signature: sign([format, 'HOST', []]) });
  }
  await writePrivateJson(options, fileOf('hold'), { format: 'onem1nd-relan-hold-v1', relanId, keyId: 'original-hold',
    key: randomBytes(32).toString('base64url') });
  await writePrivateJson(options, fileOf('left'), { format: 'hivem1nd-relan-left-v1', relanId: 'another-network' });
  await openJoinCheckpoint(options).write({ phase: 'complete', destination: newDestinationId(), network: { relanId },
    target: { address: '192.168.1.2', port: 43119 }, startedAt: now });
  await (await openPins(options)).learn('FIRST', peer.key);
  await writePrivateJson(options, fileOf('peers'), { format: 'hivem1nd-relan-peers-v1', peers: [] });
  return f;
}

function assertEnrolled(runtime) {
  assert.equal(runtime.encryption().keyId, 'original-hold');
  assert.equal(runtime.status().join.phase, 'complete');
  assert.deepEqual(runtime.status().hostChanges.map(change => [change.state, change.out]), [['pending', ['OUT']]]);
}

async function eachFault(t, operations, run) {
  for (const op of operations) {
    for (const code of ioCodes) {
      for (const persistent of [false, true]) {
        await t.test(`${op} / ${code} ${persistent ? 'persistent' : 'once'}`, () => run(op, code, persistent));
      }
    }
  }
}

for (const kind of relanFiles) {
  test(`ReLAN startup and next peer update / ${kind}`, async t => {
    const { start, options } = await enrolled(t);
    const dir = options.localDirectory, file = path.join(dir, fileOf(kind));
    const address = '192.168.1.77:43119';
    const control = await start();
    assertEnrolled(control);
    const before = await snapshot(dir);
    await control.addPeer(address);
    const after = await snapshot(dir);
    assert.notEqual(before[fileOf('peers')], after[fileOf('peers')]);
    await control.removePeer(address);
    await control.close();

    await eachFault(t, readOps, async (op, code, persistent) => {
      let runtime;
      const run = async () => {
        runtime = await start();
        assertEnrolled(runtime);
        await runtime.addPeer(address);
      };
      try {
        const calls = await fault(file, op, code, persistent, () => persistent ? assert.rejects(run, { code }) : run(), options.store.aclRunner);
        if (persistent) assert.equal(calls, 4);
        else assert.ok(calls >= 2);
        assert.deepEqual(await snapshot(dir), persistent ? before : after);
        if (persistent) {
          runtime = await start();
          assertEnrolled(runtime);
        } else await runtime.removePeer(address);
      } finally { await runtime?.close(); }
      assert.deepEqual(await snapshot(dir), before);
    });
  });
}

test('rejection receipt survives a failed sighting commit and governs restart', async t => {
  await eachFault(t, writeOps, async (op, code, persistent) => {
    const { start, options } = await enrolled(t);
    const dir = options.localDirectory;
    const runtime = await start();
    const before = await snapshot(dir);
    const receipt = fileOf('rejected'), sighting = fileOf('sighting');
    const calls = await fault(path.join(dir, sighting), op, code, persistent, async () => {
      const reject = () => runtime.rejectHost('PEER');
      if (persistent) await assert.rejects(reject, { code }); else await reject();
    });
    assert.equal(calls, persistent ? 4 : 2);
    const after = await snapshot(dir);
    assert.notEqual(after[receipt], before[receipt]);
    const expected = { ...before, [receipt]: after[receipt] };
    if (!persistent) {
      assert.notEqual(after[sighting], before[sighting]);
      expected[sighting] = after[sighting];
    }
    assert.deepEqual(after, expected);
    const reopened = await start();
    assert.equal(reopened.status().takeover, null);
    assert.deepEqual(reopened.status().hostChanges.map(change => [change.state, change.out]), [['rejected', ['OUT']]]);
    await reopened.close();
  });
});

async function compareTransactions(t, { directory, file, operations, reset, transact, aclRunner, rejected = code => assert.rejects(transact, { code }) }) {
  await reset();
  const before = await snapshot(directory);
  await transact();
  const after = await snapshot(directory);
  assert.notDeepEqual(before, after, 'the next write must change the control fixture');
  await eachFault(t, operations, async (op, code, persistent) => {
    await reset();
    assert.deepEqual(await snapshot(directory), before);
    const calls = await fault(file, op, code, persistent, () => persistent
      ? rejected(code, op) : transact(), aclRunner);
    if (persistent) assert.equal(calls, 4);
    else assert.ok(calls >= 2);
    assert.deepEqual(await snapshot(directory), persistent ? before : after);
  });
}

const privateWriteOps = [...writeOps, ...(process.platform === 'win32' ? ['stageAcl'] : [])];
for (const kind of relanFiles) {
  test(`ReLAN durable update / ${kind}`, async t => {
    const { options, start } = await enrolled(t);
    const directory = options.localDirectory, name = fileOf(kind), file = path.join(directory, name);
    const previous = await fs.readFile(file);
    // Change only harmless JSON whitespace in the prior version. A successful save is
    // distinguishable byte-for-byte even for an immutable identity and a signed record.
    const original = JSON.parse(previous);
    const reset = () => fs.writeFile(file, Buffer.concat([previous, Buffer.from(' ')]));
    const savedKey = kind === 'key' ? await loadRelanKey(options) : null;
    const writers = {
      key: () => saveRelanKey(options, savedKey),
      pins: async () => (await openPins(options)).learn('NEXT', original.pins.FIRST),
      peers: async () => (await openKnownPeers(options)).add({address: '192.168.1.9', port: 43119}),
      roster: () => saveRoster(options, original),
      join: () => openJoinCheckpoint(options).write(original),
    };
    const transact = async () => {
      const runtime = await start();
      try {
        assertEnrolled(runtime);
        await (writers[kind] ?? (() => writePrivateJson(options, name, original)))();
      } finally { await runtime.close(); }
    };
    await compareTransactions(t, { directory, file, reset, transact, operations: privateWriteOps, aclRunner: options.store.aclRunner });
  });
}

for (const kind of ['key', 'hold', 'roster', 'sighting', 'left', 'join']) {
  test(`ReLAN durable removal / ${kind}`, async t => {
    const { readDurableFile, removeDurableFile } = await import('../engine/relan/durable-files.mjs');
    const { options, start } = await enrolled(t);
    const directory = options.localDirectory, file = path.join(directory, fileOf(kind));
    const previous = await fs.readFile(file);
    const remove = kind === 'key' ? () => removeRelanKey(options)
      : kind === 'join' ? () => openJoinCheckpoint(options).remove() : () => removeDurableFile(file, options);
    const transact = async () => {
      const runtime = await start();
      try { assertEnrolled(runtime); await remove(); } finally { await runtime.close(); }
    };
    await compareTransactions(t, { directory, file, reset: () => fs.writeFile(file, previous), transact, operations: ['remove'] });
    await remove();
    await remove();
    assert.equal(await readDurableFile(file, options), null);
  });
}

async function relayFixture(t, kind) {
  const f = await makeCoreFixture({ machine: 'HOST' });
  t.after(() => dispose(f));
  const localDirectory = f.paths.localDirectory;
  const directory = path.join(localDirectory, 'relay-plus');
  await fs.mkdir(directory, { mode: 0o700 });
  const now = f.clock.now, baseUrl = 'https://fixture.invalid', computerId = 'writer';
  const material = { localDirectory, store: f.store };
  await createRelanKey(material);
  const credentials = path.join(directory, 'credentials.json');
  const tokens = { deviceId: 'writer', account_id: 'owner', accessToken: 'a'.repeat(43), refreshToken: 'r'.repeat(43), expiresIn: 900 };
  const mixed = kind === 'mixed-mind' || kind === 'mixed-account';
  const credentialBytes = JSON.stringify({ ...tokens, baseUrl, computerId, expiresAt: mixed || kind === 'credentials' ? now : now + 900_000 });
  const binding = createHash('sha256').update('owner:writer').digest('hex');
  const keys = path.join(directory, `keys-${binding}.json`);
  const cursor = path.join(directory, `cursor-${binding}.json`);
  const keyBytes = JSON.stringify(mixed || kind === 'keys' ? { marker: 1, pending: 'migrate' } : { marker: 1 });
  const cursorBytes = JSON.stringify('old');
  const shared = path.join(localDirectory, 'account.json');
  if (mixed) await fs.writeFile(shared, JSON.stringify({ version: 1, accounts: {} }), { mode: 0o600 });
  const accountKey = randomBytes(32);
  let advanced;
  const options = { ...material, computerId, machine: 'HOST', deviceName: 'HOST', mindId: 'fixture', baseUrl, now: () => now,
    enabled: kind === 'cursor', aclRunner: f.store.aclRunner, vault: { installed: () => false, close: async () => {} },
    origin: openOrigin({ store: f.store, paths: { ...f.paths, origin: path.join(f.root, 'mirror') }, machine: 'HOST' }),
    accountKeyStoreFile: shared,
    accountKeyStore: kind === 'mixed-account' ? undefined : { readAccountKey: async () => Buffer.from(accountKey) },
    fetch: async (url, init) => {
      switch (url.pathname) {
        case '/v1/oauth/token': return Response.json({ ...tokens, accessToken: 'b'.repeat(43) });
        case '/v1/me': return Response.json({ accountId: 'owner' });
        case '/v1/bootstrap': return Response.json({ capabilities: { relayPlus: true } });
        case '/v1/keys': return Response.json({ keys: [] });
        case '/v1/key-approvers/availability': return Response.json({ available: false });
        case '/v1/oauth/revoke':
        case '/v1/datasets/hivem1nd':
        case '/v1/usage': return Response.json({});
        case '/v1/datasets/hivem1nd/objects': return Response.json({ objects: [], after: null });
        case '/v1/changes':
          if (url.searchParams.get('after') === 'old') return Response.json({ changes: [], cursor: 'new' });
          assert.equal(url.searchParams.get('after'), 'new');
          advanced = true;
          init.signal.throwIfAborted();
          return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }));
        default: throw new Error('unexpected fixture route ' + url.pathname);
      }
    },
  };
  async function reset() {
    advanced = false;
    for (const [file, text] of [[credentials, credentialBytes], [keys, keyBytes], [cursor, cursorBytes]]) {
      await fs.writeFile(file, text, { mode: 0o600 });
    }
  }
  async function transact(expectedFeedError) {
    const runtime = await createRelayPlus(options);
    try {
      if (kind === 'cursor') {
        const deadline = Date.now() + 5000;
        for (;;) {
          if (advanced) { assert.ok(!expectedFeedError); break; }
          const status = await runtime.control({ action: 'status' });
          if (status.sync?.state === 'offline') {
            assert.equal(status.sync.code, expectedFeedError);
            break;
          }
          assert.ok(Date.now() < deadline, 'feed did not publish a cursor or report its save error');
          await new Promise(done => setTimeout(done, 5));
        }
      } else assert.equal(runtime.ready(), kind !== 'mixed-account');
    } finally { await runtime.close(); }
  }
  return { options, directory: localDirectory, file: { credentials, keys, cursor, 'mixed-mind': path.join(localDirectory, fileOf('key')), 'mixed-account': shared }[kind], reset, transact, aclRunner: f.store.aclRunner,
    account: () => createRelayPlusAccount(options) };
}

for (const kind of ['credentials', 'keys', 'cursor']) {
  test(`Relay+ startup and next write / ${kind}`, async t => {
    const f = await relayFixture(t, kind);
    await compareTransactions(t, { ...f, operations: [...readOps, ...privateWriteOps, ...(kind === 'credentials' ? ['stagingLookup'] : [])],
      rejected: (code, op) => kind === 'cursor' && !readOps.includes(op) ? f.transact(code) : assert.rejects(() => f.transact(), { code }) });
  });
}
test('Relay+ sign-out / credential removal', async t => {
  const f = await relayFixture(t, 'cursor');
  await compareTransactions(t, { ...f, file: path.join(f.directory, 'relay-plus', 'credentials.json'),
    operations: ['remove'], transact: () => f.account().signOut() });
});

async function networkFixture(t) {
  const { options } = await fixture(t);
  const file = path.join(options.localDirectory, 'network.json');
  const config = { origin: { kind: 'folder', path: path.join(options.store.root, 'mirror') } };
  return { options, file, open: () => openNetworkSettings({ ...options, config }) };
}

test('102 network record / post-open ENOENT / startup', async t => {
  const { file, open } = await networkFixture(t);
  const owner = await open();
  await owner.entry.set('join');
  await owner.rememberKey('fixture-id');
  await fault(file, 'read', 'ENOENT', false, open);
  const reopened = await open();
  assert.equal(reopened.entry.get(), 'join');
  assert.equal(reopened.mindId(), 'fixture-id');
});

test('103 network identity / denied commit / retry same identity', async t => {
  const { file, open } = await networkFixture(t);
  const owner = await open();
  await fault(file, 'rename', 'EACCES', true, () => assert.rejects(() => owner.rememberKey('fixture-id'), { code: 'EACCES' }));
  assert.equal(owner.mindId(), null);
  await owner.rememberKey('fixture-id');
  assert.equal((await open()).mindId(), 'fixture-id');
});

test('104 setup sentinel / busy lookup / existing installation', async t => {
  const { options } = await networkFixture(t);
  const file = path.join(options.localDirectory, 'relan-key.json');
  await fs.writeFile(file, '');
  await fault(file, 'lookup', 'EBUSY', false, async () => assert.equal(await markNetworkUndecided(options), false));
  await fault(file, 'lookup', 'EBUSY', true, () => assert.rejects(() => markNetworkUndecided(options), { code: 'EBUSY' }));
});

test('105 pins / stale writer / EIO and concurrent owners', async t => {
  const { options } = await fixture(t);
  const key = randomBytes(32).toString('base64url');
  const a = await openPins(options);
  await a.learn('FIRST', key);
  const b = await openPins(options);
  await a.learn('SECOND', key);
  const file = path.join(options.localDirectory, 'relan-pins.json');
  await fault(file, 'read', 'EIO', true, () => assert.rejects(() => b.learn('THIRD', key), { code: 'EIO' }));
  await Promise.all([a.learn('FOURTH', key), b.learn('THIRD', key)]);
  assert.deepEqual((await openPins(options)).names().sort(), ['FIRST', 'FOURTH', 'SECOND', 'THIRD']);
});

test('106 credentials / staging lookup EBUSY / one-use refresh', async t => {
  const f = await relayFixture(t, 'credentials');
  await f.reset();
  const send = f.options.fetch;
  let refreshes = 0;
  f.options.fetch = (url, init) => url.pathname === '/v1/oauth/token' && ++refreshes > 1
    ? Response.json({ error: { code: 'invalid_grant' } }, { status: 400 }) : send(url, init);
  const hits = await fault(f.file, 'stagingLookup', 'EBUSY', false, f.transact, undefined, 2);
  assert.ok(hits >= 3);
  await f.transact();
  assert.equal(refreshes, 1);
});

test('107 cursor / exhausted rename / wake resumes at committed cursor', async t => {
  const f = await relayFixture(t, 'cursor');
  await f.reset();
  const polls = [];
  const send = f.options.fetch;
  f.options.fetch = (url, init) => {
    if (url.pathname === '/v1/changes') polls.push(url.searchParams.get('after'));
    return send(url, init);
  };
  let runtime;
  t.after(() => runtime?.close());
  const hits = await fault(f.file, 'rename', 'EBUSY', true, async () => {
    runtime = await createRelayPlus(f.options);
    for (let i = 0; i < 200; i++) {
      if ((await runtime.control({ action: 'status' })).sync.code === 'EBUSY') return;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.fail('cursor save did not report its failure');
  });
  assert.equal(hits, 4);
  runtime.wake();
  for (let i = 0; polls.length < 3 && i < 200; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(polls, ['old', 'old', 'new']);
});

test('Cosmic shared account store / read then remove one sealed entry', { skip: process.platform !== 'win32' }, async t => {
  const { options } = await fixture(t);
  const directory = options.localDirectory, file = path.join(directory, 'account.json');
  const entry = { sealedK: 'AAAA', origin: 'fixture', createdAt: 1, updatedAt: 1, writer: 'fixture' };
  const seed = JSON.stringify({ version: 1, accounts: { KEEP: entry, DROP: entry } });
  const transact = async () => {
    assert.equal(await readAccountKey('ABSENT', { file }), null);
    assert.equal(await removeAccountKey('DROP', { file }), true);
    assert.equal(await removeAccountKey('DROP', { file }), false);
  };
  await compareTransactions(t, { directory, file, reset: () => fs.writeFile(file, seed), transact,
    operations: ['open', 'stat', 'read', 'close', ...writeOps] });
});

// Known limit: these files are read by the vendored Vault client (engine/relay-plus/vault-client/README.md: not edited, replaced
// from Vault's build), so their fault behaviour is Vault's; the rows stay to be enabled once a Vault build adopts the same rule.
for (const kind of ['install', 'install-sync', 'service', 'bootstrap', 'token']) {
  test.skip(`Vault discovery, registration and next token write / ${kind}`, async t => {
    const { options } = await fixture(t);
    const home = options.localDirectory, clients = path.join(home, 'secrets', 'clients');
    await fs.mkdir(clients, { recursive: true, mode: 0o700 });
    await fs.mkdir(path.join(home, 'run'), { mode: 0o700 });
    const files = { install: path.join(home, 'install.json'), service: path.join(home, 'run', 'service.json'),
      bootstrap: path.join(home, 'secrets', 'bootstrap.key'), token: path.join(clients, 'fixture.token') };
    const initialToken = 'v'.repeat(43), nextToken = 'w'.repeat(43);
    await fs.writeFile(files.install, JSON.stringify({ version: 1, app: process.execPath, command: '' }), { mode: 0o600 });
    if (kind !== 'install') await fs.writeFile(files.service, JSON.stringify({ version: 1, pid: 42, port: 42701,
      serviceVersion: '0.1.0', startedAt: 'fixture' }), { mode: 0o600 });
    await fs.writeFile(files.bootstrap, 'z'.repeat(43), { mode: 0o600 });

    // The native ACL helper and the API are fixture doubles. No process is spawned and no socket opens.
    const oldHelper = process.env.VAULT_HELPER, spawn = childProcess.spawn;
    const fakeHelper = path.join(home, 'fixture-helper.exe');
    process.env.VAULT_HELPER = fakeHelper;
    childProcess.spawn = (exe, [verb]) => {
      assert.equal(exe, fakeHelper);
      assert.ok(['protect-folder', 'check-file'].includes(verb));
      const child = new EventEmitter();
      child.stdout = new EventEmitter(); child.stdin = new EventEmitter();
      child.kill = () => {};
      child.stdin.end = () => queueMicrotask(() => {
        child.stdout.emit('data', Buffer.from('{"ok":true}\n'));
        child.emit('close', 0);
      });
      return child;
    };
    syncBuiltinESMExports();
    t.after(() => {
      childProcess.spawn = spawn;
      syncBuiltinESMExports();
      if (oldHelper === undefined) delete process.env.VAULT_HELPER; else process.env.VAULT_HELPER = oldHelper;
    });
    t.mock.method(globalThis, 'fetch', async (url) => {
      const route = new URL(url).pathname;
      if (route === '/v1/health') return Response.json({ ok: true, pid: 42 });
      if (route === '/v1/apps/register') return Response.json({ token: nextToken, app: { status: 'granted' } });
      throw new Error('unexpected Vault fixture request ' + route);
    });

    const file = files[kind === 'install-sync' ? 'install' : kind];
    const tokens = fileTokenStore(home, 'fixture');
    const reset = () => kind === 'bootstrap' ? fs.rm(files.token, { force: true })
      : fs.writeFile(files.token, initialToken, { mode: 0o600 });
    const transact = async () => {
      if (kind === 'install-sync') assert.equal(installedApp(home), process.execPath);
      else if (kind === 'install') {
        // An invalid command proves the record could be read without starting Vault.
        try { await ensureRunning(home); assert.fail('expected invalid installation'); }
        catch (error) { if (error.code !== 'invalid_install') throw error; }
      } else {
        const client = await connectVault({ home, app: { id: 'fixture', name: 'Fixture', kind: 'agent' }, tokens });
        await client.close();
      }
      if (kind !== 'bootstrap') await tokens.set(nextToken);
      assert.ok((await tokens.get()) === nextToken, 'the fixture token was not committed');
    };
    const plainRead = ['lookup', 'open', 'stat', 'read'];
    const operations = kind === 'install-sync' ? ['openSync', 'statSync', 'readSync'] : kind === 'token'
      ? [...readOps, ...privateWriteOps] : kind === 'bootstrap' ? readOps : plainRead;
    await compareTransactions(t, { directory: home, file, reset, transact, operations,
      rejected: code => assert.rejects(transact, error => error.code === code || error.cause?.code === code) });
  });
}

const writableStates = [...relanFiles.map(fileOf), 'credentials.json', 'keys-fixture.json', 'cursor-fixture.json', 'account.json', 'fixture.token'];
const readOnlyStates = ['install.json', 'service.json', 'bootstrap.key'];
test('only ENOENT from opening an absent target returns absence', async t => {
  const { readDurableFile, writeDurableFile } = await import('../engine/relan/durable-files.mjs');
  const { options } = await fixture(t);
  for (const name of [...writableStates, ...readOnlyStates]) {
    await t.test(name, async () => {
      const file = path.join(options.localDirectory, name);
      for (const persistent of [false, true]) {
        const hits = await fault(file, 'open', 'ENOENT', persistent, async () => {
          assert.equal(await readDurableFile(file, options), null);
        });
        assert.equal(hits, 1);
      }
      if (writableStates.includes(name)) {
        await writeDurableFile(file, Buffer.from('fixture'), options);
        assert.ok((await readDurableFile(file, options)).equals(Buffer.from('fixture')));
      }
    });
  }
});

for (const name of writableStates) {
  test(`temporary removal after cancelled commit / ${name}`, async t => {
    const { removeDurableFile, writeDurableFile } = await import('../engine/relan/durable-files.mjs');
    const { options } = await fixture(t);
    const directory = options.localDirectory, file = path.join(directory, name);
    await fs.writeFile(file, 'committed fixture', { mode: 0o600 });
    const before = await snapshot(directory);
    const stopped = new Error('commit cancelled');
    const write = () => writeDurableFile(file, Buffer.from('cancelled fixture'), {
      ...options, privateFile: true, beforeRename() { throw stopped; },
    });
    await eachFault(t, ['tempRemove'], async (op, code, persistent) => {
      const calls = await fault(file, op, code, persistent,
        () => assert.rejects(write, error => persistent ? error.code === code : error === stopped));
      assert.equal(calls, persistent ? 4 : 2);
      const after = await snapshot(directory);
      const stages = Object.keys(after).filter(key => key.startsWith(name + '.') && key.endsWith('.tmp'));
      assert.equal(stages.length, persistent ? 1 : 0);
      if (persistent) {
        // A filesystem refusing deletion on every attempt keeps that inode until it allows removal.
        const stage = stages[0];
        assert.equal(after[stage], createHash('sha256').update('cancelled fixture').digest('hex'));
        delete after[stage];
        await removeDurableFile(path.join(directory, stage), options);
      }
      assert.deepEqual(after, before);
      assert.deepEqual(await snapshot(directory), before);
    });
  });
}

for (const kind of ['mixed-mind', 'mixed-account']) {
  test(`expired credentials and pending migration / ${kind}`, { skip: kind === 'mixed-account' && process.platform !== 'win32' }, async t => {
    const f = await relayFixture(t, kind);
    const operations = kind === 'mixed-account' ? ['lookup', 'open', 'stat', 'read'] : readOps;
    await compareTransactions(t, { ...f, operations });
  });
}

test('sign-out preserves credentials if its authenticated revoke cannot read them', async t => {
  const f = await relayFixture(t, 'cursor');
  const file = path.join(f.directory, 'relay-plus', 'credentials.json');
  await f.reset();
  const before = await snapshot(f.directory);
  await f.account().signOut();
  const after = await snapshot(f.directory);
  assert.notDeepEqual(before, after);
  await eachFault(t, readOps, async (op, code, persistent) => {
    await f.reset();
    const signOut = () => f.account().signOut();
    const calls = await fault(file, op, code, persistent, () => persistent
      ? assert.rejects(signOut, { code }) : signOut(), f.aclRunner, 2);
    assert.ok(persistent ? calls === 5 : calls >= 3);
    assert.deepEqual(await snapshot(f.directory), persistent ? before : after);
  });
});

test('startup reports an unreadable hold removal after its window closes', async t => {
  const { options, origin, start } = await enrolled(t);
  await publishPack(origin, encodePack({ machine: origin.machine, sequence: 1, changes: [], objects: [] }));
  const directory = options.localDirectory, file = path.join(directory, fileOf('hold'));
  const original = await fs.readFile(file);
  await fs.unlink(path.join(directory, fileOf('sighting')));
  const transact = async () => {
    const runtime = await start();
    try {
      assert.ok(runtime.encryption().keyId !== 'original-hold');
      assert.equal(runtime.status().join.phase, 'complete');
    } finally { await runtime.close(); }
  };
  await compareTransactions(t, { directory, file, reset: () => fs.writeFile(file, original, { mode: 0o600 }),
    transact, operations: ['remove'] });
});

// Representative instances of the parameterized paths, grouped by the storage
// entry point used by their owners. Fixtures have no connection to an installed mind.
const syncRecords = [
  'outgoing/publication.json', 'machines/HOST/head.json', 'outgoing/packs/000000000001.pack', 'outgoing/issues.json',
  'quarantine/hash.json', 'received/pending/HOST/1.json', 'received/HOST/head.json', 'received/HOST/1.applied.json',
  'received/groups/id.json', 'sync-versions.json', 'grant-tombstones.json', 'sync-ledger.json',
  'outgoing/failure.json', 'received/failure.json', 'staging/objects/hash.br', 'staging/transactions/id.json',
  'staging/changes/id.json', 'staging/acked/id.json', 'staging/applied/hash.json',
  'edit.md.import-hidden', 'edit.md.conflict-replay-hash', 'edit.md.conflict-HOST-stamp',
];
const machineRecords = [
  'setup.json',
  'user/machines/HOST.md',
  'user/machines/HOST.managed.json', 'user/machines/HOST/settings.json', 'user/MIGRATIONS', 'user/VERSION',
  'user/routes.md', 'user/preferences.md',
  '.hivem1nd/config.md', 'user/gui/settings.json', 'user/gui/content.json',
  'additions/id.json',
  'user/relay/links/id.json', 'user/relay/links/attempts.json',
];
const serviceRecords = [
  'accounts.json', 'default-runs-in.json', 'settings-owner-key.json', 'client-permissions.json', 'settings-found-agents.json',
  'client-configuration.json', 'discovery-offer.json', 'device-names.json', 'network.json', 'config.json', 'registration.json',
  'app-secrets/lyra.token', 'app-bridge/project/key.json', 'local-watch-signatures.json', 'cluster-links.json',
  'cluster-migration.json', 'grant-restores/id.json', 'asks/id.json', 'asks/records/mind.jsonl', 'limit-waits/id.json',
  'stop-all.json', 'transactions/id.json', 'receipts/principal/id.json', 'change-undo/id.json', 'replace-undo/id.json',
  'unit-removals/id.json', 'additions/previews/id.json', 'additions/uploads/id.json', 'additions/repository-recovery/id-digest.json',
  'editor-requests/id.json', 'session-starts/id.json', 'contexts/session/native.json', 'contexts/session/context.json',
  'contexts/session/request.json', 'contexts/session/request.result.json', 'session-work/session/work/counter.json',
  'session-work/session/work/000000000001.json', 'sessions/session/scope.json', 'sessions/session/outside-approval.json',
  'sessions/session/git-id.json', 'sessions/session/checkout.json', 'sessions/session/lyra-context.json', 'service.json',
  ...['approval.json', 'intents/id.json', 'budget.json', 'transcripts/id/counter.json', 'transcripts/id/000000000001.json',
    'scopes/id.json', 'processes/id.json', 'inbox/actor/id.json', 'outbox/id.json', 'extensions/id.json', 'file-approvals/id.json',
    'witnesses/id.json', 'work/000000000001.json', 'evidence/id.json', 'conversations/planner.json', 'assignments/id.json',
    'replacements/id.json', 'messages/id.json', 'git/branch.json', 'git/task.json'].map(name => 'runs/id/' + name),
  ...['approvals/id/request.json', 'approvals/id/binding.json', 'approvals/id/result.json', 'approvals/id/answers/id.json',
    'approvals/id/answer-results/id.json', 'grant-revocations/HOST/id.json', 'grant-revocation-results/id.json',
    'chats/id/chat.md', 'chats/id/message.md', 'chats/id/read/reader/HOST/id.json', 'chats/id/notices/id.md',
    'fanout/id.json', 'mailbox-reads/id.json', 'archive/by-unit/unit/id.md', 'tombstones/id.json',
    'notices/id.json', 'assets/id.bin', 'sessions/id.json', 'session-status/id/state.json', 'requests/HOST/id.json',
    'request-results/id.json', 'request-cancellations/id.json', 'preloads/id.json', 'settings-requests/HOST/id.json',
    'settings-results/HOST/id.json', 'task-undo/task/id.json', 'editors/id.json', 'editors/id.assets.json', 'editors/quotas/project.json']
    .map(name => 'user/relay/' + name),
  ...['layout.json', 'canvas/cards/id.json', 'canvas/groups/id.json', 'canvas/connections/id.json',
    'resources.json', 'looks.json', 'groups/id.json', 'runs/id/run.json',
    'plans/id/plan.json', 'widget-grants.json'].map(name => 'user/gui/' + name),
  'docs/flows/boards/index.json', 'docs/flows/boards/id.json', 'docs/flows/library.json', 'docs/flows/comments/id.json', 'docs/flows/assets/id.bin',
  'document.orig.json', 'document.versions.jsonl', 'document.comments.json', 'docs/flows/history/id/revision.json',
  'docs/flows/history/id/revision.document.json', 'docs/flows/history/id/revision.comments.json',
  'user/projects/fixture/product.md', 'user/envs/fixture/state/unit.md', 'user/tasks/id.md', 'user/inbox/unit/id.md', 'roles/unit.md',
];

// A machine that never published (no journal, no pack past its head) settles: test/sync-security5.test.mjs pins it.
for (const state of ['missing with a pack past the head', 'missing with an unreadable head', 'unreadable']) test(`119 ${state} journal keeps the release callback pending`, async t => {
  const f = await makeCoreFixture();
  t.after(() => dispose(f));
  const paths = { ...f.paths, origin: path.join(f.root, 'mirror') };
  const origin = openOrigin({ store: f.store, paths, machine: f.machine });
  const file = path.join(paths.localDirectory, 'outgoing', 'publication.json');
  const check = async () => assert.deepEqual(await resealPacks(origin, {
    commit() { assert.fail('released without a settled journal'); },
  }), { resealed: 0, pending: true });
  if (state.startsWith('missing')) {
    if (state === 'missing with a pack past the head') {
      const pack = path.join(paths.origin, 'machines', f.machine, 'packs', packFileName(1));
      await fs.mkdir(path.dirname(pack), { recursive: true });
      await fs.writeFile(pack, 'a pack whose journal was lost');
      await check();
    } else {
      const head = path.join(paths.origin, 'machines', f.machine, 'head.json');
      await fs.mkdir(path.dirname(head), { recursive: true });
      await fs.writeFile(head, JSON.stringify({ format: 'hivem1nd-head-v1', machine: f.machine, sequence: 0, updatedAt: new Date().toISOString(), packs: [] }));
      assert.equal(await fault(head, 'read', 'EIO', true, check), 4);
    }
  } else {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify({ phase: 'committed' }));
    assert.equal(await fault(file, 'read', 'EIO', true, check), 4);
  }
});

test('143 incoming journal recovery preserves a malformed grant revocation list', async t => {
  const f = await makeCoreFixture();
  t.after(() => dispose(f));
  const sync = openSync({ store: f.store, paths: f.paths, projects: [] });
  const file = path.join(f.paths.localDirectory, 'grant-tombstones.json');
  const format = 'hivem1nd-grant-tombstones-v1';
  const corrupt = JSON.stringify({ format, ids: {} });
  const next = Buffer.from(JSON.stringify({ format, ids: ['revoked-grant'] }));
  const id = randomUUID();
  const directory = path.join(f.paths.localDirectory, 'received', 'groups');
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(file, corrupt);
  await fs.writeFile(path.join(directory, id + '.json'), JSON.stringify({
    id, done: 0, emitted: false, events: [],
    ops: [{ kind: 'write', file, bytes: next.toString('base64'), priorHash: createHash('sha256').update(corrupt).digest('hex') }],
  }));
  await assert.rejects(recoverIncomingGroups(sync), durableFileFailure);
  assert.equal(await fs.readFile(file, 'utf8'), corrupt);
});

test('157 incoming journal recovery leaves a nonregular grant revocation list pending', async t => {
  const f = await makeCoreFixture();
  t.after(() => dispose(f));
  const sync = openSync({ store: f.store, paths: f.paths, projects: [] });
  const file = path.join(f.paths.localDirectory, 'grant-tombstones.json');
  const id = randomUUID();
  const directory = path.join(f.paths.localDirectory, 'received', 'groups');
  const journal = path.join(directory, id + '.json');
  const bytes = Buffer.from(JSON.stringify({ format: 'hivem1nd-grant-tombstones-v1', ids: ['revoked-grant'] }));
  await fs.mkdir(file);
  await fs.writeFile(path.join(file, 'preserve'), 'original');
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(journal, JSON.stringify({
    id, done: 0, emitted: false, events: [],
    ops: [{ kind: 'write', file, bytes: bytes.toString('base64'), priorHash: null }],
  }));
  const before = await snapshot(f.paths.localDirectory);
  const writes = await fault(file, 'stage', 'EIO', true, () => assert.rejects(recoverIncomingGroups(sync), durableFileFailure));
  assert.equal(writes, 0);
  assert.deepEqual(await snapshot(f.paths.localDirectory), before);
});

test('120 exclusive creation returns its committed destination after cleanup fails', async t => {
  const f = await makeCoreFixture();
  t.after(() => dispose(f));
  const file = path.join(f.paths.localDirectory, 'receipt.json');
  let attempts = 0;
  const publish = async () => {
    attempts++;
    return exclusiveRecord(f.store, file, 'first');
  };
  const calls = await fault(file, 'tempRemove', 'EIO', true, async () => {
    assert.equal(await publish().catch(publish), file);
  });
  assert.equal(attempts, 1);
  assert.equal(calls, 4);
  assert.equal(await fs.readFile(file, 'utf8'), 'first');
  assert.equal((await fs.readdir(path.dirname(file))).filter(name => name.startsWith('receipt.json.') && name.endsWith('.tmp')).length, 1);
  await assert.rejects(() => exclusiveRecord(f.store, file, 'second'), { code: 'EEXIST' });
});

for (const attempt of [1, 4]) test(`120 exclusive publication recognizes a lost acknowledgement on attempt ${attempt}`, async t => {
  const f = await makeCoreFixture();
  t.after(() => dispose(f));
  const file = path.join(f.paths.localDirectory, 'receipt.json');
  const link = fs.link;
  let calls = 0;
  const mock = t.mock.method(fs, 'link', async (from, to) => {
    calls++;
    if (calls >= attempt) await link(from, to);
    throw Object.assign(new Error('link acknowledgement lost'), { code: 'EIO' });
  });
  syncBuiltinESMExports();
  try {
    assert.equal(await exclusiveRecord(f.store, file, 'first'), file);
  } finally { mock.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(calls, attempt);
  assert.equal(await fs.readFile(file, 'utf8'), 'first');
  await assert.rejects(() => exclusiveRecord(f.store, file, 'first'), { code: 'EEXIST' });
});

test('121 a failed deferred baseline retries and observes the next edit', async t => {
  const f = await makeCoreFixture();
  const paths = { ...f.paths, origin: path.join(f.root, 'mirror') };
  const sync = openSync({ store: f.store, paths, projects: [] });
  const runtime = { sync, paths, pulse: { async changed() {} } };
  const seen = [];
  const close = await watchLocalChanges(runtime, changes => seen.push(...changes), { deferBaseline: true });
  t.after(async () => { try { await close(); } finally { await dispose(f); } });
  const file = path.join(paths.localDirectory, 'local-watch-signatures.json');
  await fs.writeFile(file, '{}');
  assert.equal(await fault(file, 'open', 'EIO', true, () => close.baseline()), 4);
  assert.equal(runtime.lastError?.code, 'EIO');
  async function until(check) {
    const deadline = Date.now() + 5000;
    while (!await check() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
    assert.ok(await check(), 'watcher did not recover');
  }
  await until(async () => JSON.parse(await fs.readFile(file)).format === 'hivem1nd-local-signatures-v1');
  await fs.writeFile(path.join(paths.mind, 'user', 'preferences.md'), 'after recovery');
  await until(() => seen.some(change => change.target.path === 'user/preferences.md'));
  assert.equal(runtime.lastError, null);
});

test('exclusive publication preserves a competing receipt and cleans its stage', async t => {
  const f = await makeCoreFixture({ machine: 'HOST', autoRecover: false });
  t.after(() => dispose(f));
  const file = path.join(f.paths.localDirectory, 'sessions', 'fixture', 'outside-approval.json');
  await eachFault(t, ['link'], async (step, code, persistent) => {
    const create = () => exclusiveRecord(f.store, file, 'used');
    const hits = await fault(file, step, code, persistent, () => persistent ? assert.rejects(create, { code }) : create());
    assert.equal(hits, persistent ? 4 : 2);
    if (!persistent) {
      await assert.rejects(() => exclusiveRecord(f.store, file, 'changed'), { code: 'EEXIST' });
      assert.equal(await fs.readFile(file, 'utf8'), 'used');
      await fs.unlink(file);
    }
    assert.deepEqual(await snapshot(f.paths.localDirectory), {});
  });
});

test('synchronous wake policy and session-status reads retry descriptor failures', async t => {
  const { readDurableFileSync } = await import('../engine/relan/durable-files.mjs');
  const { options } = await fixture(t);
  for (const name of ['policy.json', 'session-status.json']) {
    const file = path.join(options.localDirectory, name);
    await fs.writeFile(file, '{}');
    await eachFault(t, ['openSync', 'statSync', 'readSync', 'closeSync'], async (step, code, persistent) => {
      const read = () => readDurableFileSync(file, { limit: 4096 });
      const hits = await fault(file, step, code, persistent, () => {
        if (persistent) assert.throws(read, { code });
        else assert.equal(read().toString(), '{}');
      });
      assert.ok(persistent ? hits === 4 : hits >= 2);
    });
  }
});

for (const operation of ['lookup', 'open', 'stat', 'read', 'close', ...writeOps, 'remove']) {
  test(`engine state families preserve committed bytes across each file operation / ${operation}`, t => sweepStateFamilies(t, operation));
}

async function sweepStateFamilies(t, operation) {
  const f = await makeCoreFixture({ machine: 'HOST', autoRecover: false });
  t.after(() => dispose(f));
  const directory = f.paths.localDirectory;
  const rows = [
    ...syncRecords.map(name => ({ name, read: readDurableFile, write: (file, bytes) => writeDurable(f.store, file, bytes, [directory]) })),
    ...machineRecords.map(name => ({ name, read: readTextIfPresent, write: (file, bytes) => atomicWriteFile(file, bytes, { root: directory }) })),
    ...serviceRecords.map(name => ({ name, read: file => readBytes(f.store, file), write: (file, bytes) => atomicWrite(f.store, file, bytes) })),
  ];
  const before = '{"revision":1}', after = '{"revision":2}';
  const digest = text => createHash('sha256').update(text).digest('hex');
  const beforeHash = digest(before), afterHash = digest(after);
  for (const row of rows) {
    row.file = path.join(directory, row.name);
    await fs.mkdir(path.dirname(row.file), { recursive: true });
  }
  await eachFault(t, [operation], async (step, code, persistent) => {
    const removing = step === 'remove';
    const expected = {};
    await fault(null, step, code, persistent, async () => {
      // A separate fault counter and target for each concurrent row. The global
      // filesystem bindings are installed exactly once per operation/error pair.
      for (let offset = 0; offset < rows.length; offset += 12) {
        const results = await Promise.allSettled(rows.slice(offset, offset + 12).map(async row => {
          await fs.writeFile(row.file, before);
          const counter = { file: row.file, calls: 0 };
          const update = async () => {
            assert.equal(String(await row.read(row.file)), before, row.name);
            if (removing) await removeDurableFile(row.file);
            else await row.write(row.file, after);
          };
          await sweepRow.run(counter, () => persistent ? assert.rejects(update, { code }, row.name) : update());
          assert.ok(persistent ? counter.calls === 4 : counter.calls >= 2, row.name + ' / ' + step + ' / ' + counter.calls);
          if (persistent || !removing) expected[path.relative(directory, row.file)] = persistent ? beforeHash : afterHash;
        }));
        for (const result of results) if (result.status === 'rejected') throw result.reason;
      }
    });
    assert.deepEqual(await snapshot(directory), expected);
  });
}
