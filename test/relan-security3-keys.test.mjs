import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { createRelanKey, keyOf, keyringOf, keyringPayload, loadRelanKey, MAX_PREVIOUS_KEYS, mergeKeyrings, saveRelanKey } from '../engine/relan/keys.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

async function replacement(t) {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const options = { localDirectory: fixture.paths.localDirectory, store: fixture.store };
  const old = await createRelanKey(options);
  const next = { ...old, keyId: randomUUID(), key: randomBytes(32), rotation: 1,
    previous: [{ keyId: old.keyId, key: old.key, rotation: 0 }] };
  const file = path.join(options.localDirectory, 'relan-key.json');
  return { fixture, options, old, next, file };
}

function interceptRename(t, file, replace) {
  const rename = fs.rename;
  t.mock.method(fs, 'rename', async (source, target) => target === file ? replace(source, target, rename) : rename(source, target));
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
}

function scheduledDelays(t) {
  const delays = [];
  const schedule = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) => {
    delays.push(delay);
    return schedule(callback, delay, ...args);
  });
  return delays;
}

for (const code of ['EPERM', 'EBUSY']) test(`ReLAN key replacement waits through a transient ${code} lock`, async t => {
  const { options, old, next, file } = await replacement(t);
  const attempts = [];
  const delays = scheduledDelays(t);
  let firstAttempt;
  const began = new Promise(resolve => { firstAttempt = resolve; });
  interceptRename(t, file, async (source, target, rename) => {
    attempts.push(source);
    firstAttempt();
    if (attempts.length <= 2) throw Object.assign(new Error('The fixture key is locked.'), { code });
    return rename(source, target);
  });
  let settled = false;
  const saving = saveRelanKey(options, next).then(value => ({ value }), error => ({ error })).finally(() => { settled = true; });
  await began;
  assert.equal(settled, false, 'the replacement stays pending during the lock');
  assert.equal((await loadRelanKey(options)).keyId, old.keyId, 'the old key stays intact until the replacement lands');
  const outcome = await saving;
  assert.equal(outcome.error, undefined);
  assert.equal(outcome.value.keyId, next.keyId);
  assert.equal((await loadRelanKey(options)).keyId, next.keyId);
  assert.equal(attempts.length, 3);
  assert.equal(new Set(attempts).size, 1, 'retries use the same complete protected file');
  assert.deepEqual(delays, [10, 20]);
  assert.deepEqual((await fs.readdir(options.localDirectory)).filter(name => name.endsWith('.tmp')), []);
});

test('ReLAN key replacement preserves the original after a persistent lock and can be retried later', async t => {
  const { options, old, next, file } = await replacement(t);
  const denied = Object.assign(new Error('The fixture key is still locked.'), { code: 'EBUSY' });
  let attempts = 0, locked = true;
  interceptRename(t, file, async (source, target, rename) => {
    attempts += 1;
    if (locked) throw denied;
    return rename(source, target);
  });
  const delays = scheduledDelays(t);
  await assert.rejects(saveRelanKey(options, next), error => error === denied);
  assert.equal(attempts, 4, 'a permanent lock does not block the caller forever');
  assert.deepEqual(delays, [10, 20, 40]);
  assert.equal((await loadRelanKey(options)).keyId, old.keyId);
  assert.deepEqual((await fs.readdir(options.localDirectory)).filter(name => name.endsWith('.tmp')), []);
  locked = false;
  await saveRelanKey(options, next);
  assert.equal((await loadRelanKey(options)).keyId, next.keyId, 'the retained approved key can be installed after the lock clears');
});

test('ReLAN key replacement raises the filesystem error after the bounded retry', async t => {
  const { options, old, next, file } = await replacement(t);
  const denied = Object.assign(new Error('The fixture volume is full.'), { code: 'ENOSPC' });
  let attempts = 0;
  interceptRename(t, file, async () => { attempts += 1; throw denied; });
  await assert.rejects(saveRelanKey(options, next), error => error === denied);
  assert.equal(attempts, 4);
  assert.equal((await loadRelanKey(options)).keyId, old.keyId);
  assert.deepEqual((await fs.readdir(options.localDirectory)).filter(name => name.endsWith('.tmp')), []);
});

for (const [title, releaseOnRefusal] of [
  ['ReLAN key replacement survives a native Windows reader lock', true],
  ['ReLAN key replacement preserves the original when a native Windows reader stays open', false],
]) test(title, { skip: process.platform !== 'win32', timeout: 15000 }, async t => {
  const { options, next, file } = await replacement(t);
  const original = await fs.readFile(file);
  let child, ended;
  try {
    const script = `$handle = [IO.File]::Open('${file.replaceAll("'", "''")}', [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
try { [Console]::Out.WriteLine('LOCKED'); [Console]::Out.Flush(); [void][Console]::In.ReadLine() } finally { $handle.Dispose() }`;
    child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '', errors = '';
    child.stdout.on('data', bytes => { output += bytes; });
    child.stderr.on('data', bytes => { errors += bytes; });
    ended = new Promise(resolve => child.once('exit', resolve));
    await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.stdout.on('data', () => { if (output.includes('LOCKED')) resolve(); });
      child.once('exit', code => reject(new Error(`The fixture lock exited with ${code}: ${errors}`)));
    });
    const { open } = fs;
    const UV_FS_O_EXLOCK = 0x10000000;
    const refusals = [];
    let attempts = 0;
    const acquisition = t.mock.method(fs, 'open', async (target, flags, ...args) => {
      if (target !== file || flags !== UV_FS_O_EXLOCK) return open(target, flags, ...args);
      attempts++;
      try { return await open(target, flags, ...args); }
      catch (error) {
        assert.equal(child.exitCode, null);
        assert.ok(['EBUSY', 'EPERM', 'EACCES'].includes(error.code));
        refusals.push(error);
        if (releaseOnRefusal && refusals.length === 1) {
          child.stdin.end('\n');
          assert.equal(await ended, 0);
        }
        throw error;
      }
    });
    syncBuiltinESMExports();
    t.after(() => { acquisition.mock.restore(); syncBuiltinESMExports(); });
    if (releaseOnRefusal) {
      await saveRelanKey(options, next);
      assert.equal(child.exitCode, 0);
      assert.equal(refusals.length, 1);
      assert.equal(attempts, 2);
      assert.deepEqual(await loadRelanKey(options), next);
    } else {
      const delays = scheduledDelays(t);
      await assert.rejects(saveRelanKey(options, next), error => error === refusals.at(-1));
      assert.equal(child.exitCode, null);
      assert.equal(refusals.length, 4);
      assert.equal(attempts, 4);
      assert.deepEqual(delays, [10, 20, 40]);
      assert.ok((await fs.readFile(file)).equals(original));
    }
  } finally {
    if (child && !child.stdin.writableEnded) child.stdin.end('\n');
    if (child?.exitCode === null) await ended;
  }
});

function fork(base, rotation) {
  return { ...base, keyId: randomUUID(), key: randomBytes(32), rotation,
    previous: [{ keyId: base.keyId, key: base.key, rotation: 0 }] };
}

test('approved ReLAN enrollment keeps both equal-rotation branch keys after saving and reloading', async t => {
  const { options, old } = await replacement(t);
  const local = fork(old, 1), host = fork(old, 1);
  const merged = mergeKeyrings(local, host, { preferIncoming: true });
  assert.equal(merged.keyId, host.keyId);
  assert.deepEqual(merged.key, host.key);
  assert.deepEqual(merged.previous.find(item => item.keyId === local.keyId), { keyId: local.keyId, key: local.key, rotation: 0 });
  assert.equal(merged.previous.filter(item => item.keyId === old.keyId).length, 1);
  await saveRelanKey(options, merged);
  const loaded = await loadRelanKey(options);
  assert.equal(loaded.keyId, host.keyId);
  for (const ring of [old, local, host]) assert.deepEqual(keyOf(loaded, ring.keyId), ring.key);
  assert.equal(local.rotation, 1, 'keeping a branch does not mutate the old ring');
});

test('approved ReLAN host wins over a higher local rotation while every local archive key stays readable', async t => {
  const { options, old } = await replacement(t);
  const local = fork(old, 5), host = fork(old, 2);
  const archived = { keyId: randomUUID(), key: randomBytes(32), rotation: 4 };
  local.previous.push(archived);
  host.out = [{ machine: 'OUT', rotation: 2, at: '2026-11-14T00:00:00.000Z', sequence: 7 }];
  const merged = mergeKeyrings(local, host, { preferIncoming: true });
  assert.equal(merged.keyId, host.keyId);
  assert.equal(merged.rotation, 2);
  assert.deepEqual(merged.out, host.out);
  for (const item of [local, archived]) {
    assert.deepEqual(keyOf(merged, item.keyId), item.key);
    assert.equal(merged.previous.find(key => key.keyId === item.keyId).rotation, 1);
  }
  await saveRelanKey(options, merged);
  const loaded = await loadRelanKey(options);
  for (const item of [old, local, archived, host]) assert.deepEqual(keyOf(loaded, item.keyId), item.key);
});

test('approved ReLAN enrollment deduplicates archived key ids using the host ring', async t => {
  const { old } = await replacement(t);
  const local = fork(old, 5), host = fork(old, 3);
  host.previous.push({ keyId: local.keyId, key: local.key, rotation: 2 });
  const merged = mergeKeyrings(local, host, { preferIncoming: true });
  assert.equal(merged.previous.filter(item => item.keyId === local.keyId).length, 1);
  assert.equal(merged.previous.find(item => item.keyId === local.keyId).rotation, 2);
  assert.equal(merged.previous.filter(item => item.keyId === old.keyId).length, 1);
});

test('ordinary ReLAN rekey keeps the newer local ring when an older duplicate arrives', async t => {
  const { old } = await replacement(t);
  const current = fork(old, 3), older = { ...old, previous: [], rotation: 0 };
  const merged = mergeKeyrings(current, older);
  assert.equal(merged.keyId, current.keyId);
  assert.equal(merged.rotation, current.rotation);
  assert.deepEqual(merged.key, current.key);
  assert.deepEqual(merged.previous, current.previous);
});

test('approved ReLAN enrollment refuses a rotation-zero branch instead of losing its local key', async t => {
  const { old } = await replacement(t);
  const host = { ...old, keyId: randomUUID(), key: randomBytes(32), previous: [] };
  assert.throws(() => mergeKeyrings(old, host, { preferIncoming: true }), error => error.code === 'relan_key_conflict' && error.status === 409);
  assert.equal(mergeKeyrings(old, { ...old }, { preferIncoming: true }).keyId, old.keyId);
});

test('approved ReLAN enrollment keeps the local key and every full-page archive key', async t => {
  const { old } = await replacement(t);
  const host = fork(old, 2);
  host.previous = Array.from({ length: MAX_PREVIOUS_KEYS }, () => ({ keyId: randomUUID(), key: randomBytes(32), rotation: 0 }));
  // Tom, 2026-11-25: "Sin límite".
  const merged = mergeKeyrings(old, host, { preferIncoming: true });
  assert.equal(merged.previous.length, MAX_PREVIOUS_KEYS + 1);
  for (const item of [old, host, ...host.previous]) assert.deepEqual(keyOf(merged, item.keyId), item.key);
  assert.equal(host.previous.length, MAX_PREVIOUS_KEYS);
});

test('ReLAN roster genesis marker survives saving, payloads and merges and rejects invalid saved metadata', async t => {
  const { options, old, file } = await replacement(t);
  const marked = { ...old, rosterGenesis: randomBytes(12).toString('base64url') };
  assert.equal(Object.hasOwn(keyringOf(old), 'rosterGenesis'), false);
  assert.equal(Object.hasOwn(keyringPayload(old), 'rosterGenesis'), false);
  assert.equal(keyringPayload(marked).rosterGenesis, marked.rosterGenesis);
  assert.equal(keyringOf(keyringPayload(marked)).rosterGenesis, marked.rosterGenesis);
  assert.equal((await saveRelanKey(options, marked)).rosterGenesis, marked.rosterGenesis);
  assert.equal((await loadRelanKey(options)).rosterGenesis, marked.rosterGenesis);
  const local = fork(marked, 3), host = { ...fork(old, 2), rosterGenesis: randomBytes(12).toString('base64url') };
  assert.equal(mergeKeyrings(local, host).rosterGenesis, marked.rosterGenesis);
  assert.equal(mergeKeyrings(local, host, { preferIncoming: true }).rosterGenesis, host.rosterGenesis);
  for (const rosterGenesis of [null, '', '../roster', 'two words', 'a'.repeat(129), 4]) {
    assert.throws(() => keyringOf({ ...marked, rosterGenesis }), { code: 'invalid_relan_key' });
  }
  await assert.rejects(saveRelanKey(options, { ...marked, rosterGenesis: null }), { code: 'invalid_relan_key' });
  assert.equal((await loadRelanKey(options)).rosterGenesis, marked.rosterGenesis, 'an invalid save leaves the valid key file intact');
  const saved = JSON.parse(await fs.readFile(file, 'utf8'));
  await fs.writeFile(file, JSON.stringify({ ...saved, rosterGenesis: '../roster' }));
  await assert.rejects(loadRelanKey(options), { code: 'invalid_relan_key' });
});
