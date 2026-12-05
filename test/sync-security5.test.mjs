import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { hashBytes } from '../engine/service/identity.mjs';
import { callbackOrigin, openOrigin, publishPack, readHead, readOriginPack, resealPacks } from '../engine/sync/origin.mjs';
import { decodePack, encodePack, packFileName, resolveDependencies } from '../engine/sync/pack.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

// B21e security 5: packs sealed with a key only this computer held are sealed again with the network key, dependencies follow, and a
// publication prepared before that is prepared again instead of committing a broken dependency.

const ring = () => ({ keyId: randomUUID(), key: randomBytes(32) });

async function origin(t, keys) {
  const fixture = await makeCoreFixture({ machine: 'HOST' });
  t.after(() => dispose(fixture));
  const value = openOrigin({ store: fixture.store, paths: { ...fixture.paths, origin: path.join(fixture.root, 'mirror') }, machine: 'HOST',
    keyProvider: id => keys.find(item => item.keyId === id)?.key ?? null });
  return value;
}

function change(raw, file) {
  return { format: 'hivem1nd-change-v1', id: randomUUID(), machine: 'HOST', at: new Date().toISOString(), target: { kind: 'mind', path: `user/${file}.txt` },
    operation: 'put', hash: hashBytes(raw), size: raw.length, baseHash: null, messageId: null, transactionId: null };
}

// Pack 1 carries an object; pack 2 changes another file to the same bytes, so it names pack 1 as a dependency instead of carrying it.
async function twoPacks(target, key) {
  const raw = Buffer.from(`sealed while the removal was unsettled ${randomUUID()}`);
  const first = encodePack({ machine: 'HOST', sequence: 1, changes: [change(raw, 'one')], objects: [{ hash: hashBytes(raw), raw }],
    encryption: { algorithm: 'aes-256-gcm', keyId: key.keyId }, keyProvider: () => key.key });
  await publishPack(target, first);
  const second = encodePack({ machine: 'HOST', sequence: 2, changes: [change(raw, 'two')], objects: [],
    dependencies: [{ hash: hashBytes(raw), machine: 'HOST', sequence: 1, packHash: hashBytes(first) }],
    encryption: { algorithm: 'aes-256-gcm', keyId: key.keyId }, keyProvider: () => key.key });
  await publishPack(target, second);
  return { raw, first, second };
}

const provider = (target, keys) => ({ keyProvider: id => keys.find(item => item.keyId === id)?.key ?? null,
  readHead: machine => readHead(target, machine), readPack: (machine, sequence) => readOriginPack(target, machine, sequence) });

test('119 only a settled journal releases an interrupted pack', async t => {
  const held = ring(), network = ring(), keys = [held, network];
  const target = await origin(t, keys);
  const raw = Buffer.from('a saved edit'), hash = hashBytes(raw);
  const pack = encodePack({ machine: 'HOST', sequence: 1, changes: [change(raw, 'edit')], objects: [{ hash, raw }],
    encryption: { algorithm: 'aes-256-gcm', keyId: held.keyId }, keyProvider: target.keyProvider });
  target.fault = 'before-head';
  await assert.rejects(publishPack(target, pack), { code: 'injected_crash' });
  const file = path.join(target.paths.localDirectory, 'outgoing', 'publication.json');
  const prepared = JSON.parse(await readFile(file));
  const callbacks = callbackOrigin({ sync: target });
  let releases = 0;
  const reseal = () => resealPacks(target, { from: held.keyId, keyId: network.keyId, keyProvider: target.keyProvider,
    commit() { releases++; keys.splice(keys.indexOf(held), 1); } });
  for (const contents of [JSON.stringify({ ...prepared, phase: 'unknown' }), JSON.stringify({ ...prepared, phase: 'quarantined' }),
    '{}', 'null', '{', JSON.stringify(prepared)]) {
    await writeFile(file, contents);
    assert.deepEqual(await reseal(), { resealed: 0, pending: true });
    assert.deepEqual(await resealPacks(callbacks, { commit: assert.fail }), { resealed: 0, pending: true });
    assert.equal(releases, 0);
    assert.ok(decodePack(await readOriginPack(target, 'HOST', 1), { keyProvider: target.keyProvider }).objects.get(hash).equals(raw));
  }
  await publishPack(target, pack);
  assert.deepEqual(await resealPacks(callbacks, { commit: assert.fail }), { resealed: 0, pending: false });
  assert.deepEqual(await reseal(), { resealed: 1, pending: false });
  assert.equal(releases, 1);
  assert.ok(decodePack(await readOriginPack(target, 'HOST', 1), { keyProvider: target.keyProvider }).objects.get(hash).equals(raw));
});

test('a machine that never published has nothing ahead of its head and releases its hold', async t => {
  const held = ring(), network = ring();
  const target = await origin(t, [held, network]);
  const callbacks = callbackOrigin({ sync: target });
  let releases = 0;
  assert.deepEqual(await resealPacks(callbacks, { commit: assert.fail }), { resealed: 0, pending: false });
  assert.deepEqual(await resealPacks(target, { from: held.keyId, keyId: network.keyId, keyProvider: target.keyProvider,
    commit() { releases++; } }), { resealed: 0, pending: false });
  assert.equal(releases, 1);
  const file = path.join(target.paths.localDirectory, 'outgoing', 'publication.json');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, '');
  assert.deepEqual(await resealPacks(callbacks, { commit: assert.fail }), { resealed: 0, pending: true }, 'a zero-byte journal is not an absent one');
  assert.deepEqual(await resealPacks(target, { from: held.keyId, keyId: network.keyId, keyProvider: target.keyProvider,
    commit: assert.fail }), { resealed: 0, pending: true });
  await rm(file);
  const local = path.join(target.paths.localDirectory, 'outgoing', 'packs', packFileName(1));
  await mkdir(path.dirname(local), { recursive: true });
  await writeFile(local, 'a pack whose journal was lost');
  assert.deepEqual(await resealPacks(callbacks, { commit: assert.fail }), { resealed: 0, pending: true }, 'a local pack without its journal');
});

test('146 147 a pack the head does not list keeps the hold, whatever the journal says', async t => {
  const held = ring(), network = ring();
  const target = await origin(t, [held, network]);
  const callbacks = callbackOrigin({ sync: target });
  const journal = path.join(target.paths.localDirectory, 'outgoing', 'publication.json');
  const packs = path.join(target.paths.origin, 'machines', 'HOST', 'packs');
  const reseal = () => resealPacks(target, { from: held.keyId, keyId: network.keyId, keyProvider: target.keyProvider, commit: assert.fail });
  await mkdir(packs, { recursive: true });
  await writeFile(path.join(packs, packFileName(2)), 'a pack past a gap');
  assert.deepEqual(await reseal(), { resealed: 0, pending: true }, '147 a pack past a gap without a journal');
  await rm(path.join(packs, packFileName(2)));
  await writeFile(path.join(packs, packFileName(1)), 'a pack the head does not list');
  await mkdir(path.dirname(journal), { recursive: true });
  await writeFile(journal, JSON.stringify({ phase: 'committed' }));
  assert.deepEqual(await reseal(), { resealed: 0, pending: true }, '146 a phase label alone');
  assert.deepEqual(await resealPacks(callbacks, { commit: assert.fail }), { resealed: 0, pending: true }, '146 a phase label alone, callback origin');
  await writeFile(journal, JSON.stringify({ format: 'hivem1nd-publication-v1', phase: 'committed', sequence: 1, packHash: hashBytes(Buffer.from('other')), bytes: 5 }));
  assert.deepEqual(await reseal(), { resealed: 0, pending: true }, '146 a committed journal the head does not confirm');
});

test('packs sealed with the hold key are sealed again with the network key, and their dependencies and head follow', async t => {
  const hold = ring(), network = ring();
  const target = await origin(t, [hold, network]);
  const { raw, first } = await twoPacks(target, hold);
  let committed = false;
  const result = await resealPacks(target, { from: hold.keyId, keyId: network.keyId, keyProvider: target.keyProvider, commit: async () => { committed = true; } });
  assert.equal(result.resealed, 2);
  assert.equal(committed, true);
  const head = await readHead(target, 'HOST');
  const onlyNetwork = id => id === network.keyId ? network.key : null;
  for (const entry of head.packs) {
    const bytes = await readOriginPack(target, 'HOST', entry.sequence);
    assert.equal(hashBytes(bytes), entry.hash, 'the head names the bytes now on disk');
    assert.equal(decodePack(bytes, { keyProvider: onlyNetwork }).header.encryption.keyId, network.keyId);
    assert.throws(() => decodePack(bytes, { keyProvider: id => id === hold.keyId ? hold.key : null }));
  }
  const second = await readOriginPack(target, 'HOST', 2);
  assert.notEqual(decodePack(second, { keyProvider: onlyNetwork }).dependencies[0].packHash, hashBytes(first), 'the dependency names the pack sealed again');
  assert.equal((await resolveDependencies(second, provider(target, [network]))).status, 'ready');
  assert.ok([...decodePack(await readOriginPack(target, 'HOST', 1), { keyProvider: onlyNetwork }).objects.values()].some(value => value.equals(raw)));
  assert.equal((await resealPacks(target, { from: hold.keyId, keyId: network.keyId, keyProvider: target.keyProvider })).resealed, 0, 'a second pass changes nothing');
});

test('a reseal without a recorded transition is refused by the next pass', async t => {
  const hold = ring(), network = ring();
  const target = await origin(t, [hold, network]);
  const { first, second } = await twoPacks(target, hold);
  const machineDir = path.join(target.paths.origin, 'machines', 'HOST');
  const headFile = path.join(machineDir, 'head.json');
  const head = await readFile(headFile);
  // Finding 196 requires transition proof that the unreleased 1.0.0-rc.1 writer did not record.
  const decoded = decodePack(first, { keyProvider: target.keyProvider });
  const again = encodePack({ machine: 'HOST', sequence: 1, changes: decoded.changes, objects: [...decoded.objects].map(([hash, raw]) => ({ hash, raw })),
    encryption: { algorithm: 'aes-256-gcm', keyId: network.keyId }, keyProvider: () => network.key });
  await writeFile(path.join(machineDir, 'packs', packFileName(1)), again);

  let finished = false;
  await assert.rejects(resealPacks(target, { from: hold.keyId, keyId: network.keyId, keyProvider: target.keyProvider,
    commit() { finished = true; } }), { code: 'corrupt_resource' });
  assert.deepEqual(await readFile(headFile), head);
  assert.deepEqual(await readOriginPack(target, 'HOST', 1), again);
  assert.deepEqual(await readOriginPack(target, 'HOST', 2), second);
  assert.equal(finished, false);
});

test('a publication that names an earlier pack of its machine that changed is refused as retryable', async t => {
  const hold = ring(), network = ring();
  const target = await origin(t, [hold, network]);
  const { raw, first } = await twoPacks(target, hold);
  await resealPacks(target, { from: hold.keyId, keyId: network.keyId, keyProvider: target.keyProvider });
  const stale = encodePack({ machine: 'HOST', sequence: 3, changes: [change(raw, 'three')], objects: [],
    dependencies: [{ hash: hashBytes(raw), machine: 'HOST', sequence: 1, packHash: hashBytes(first) }],
    encryption: { algorithm: 'aes-256-gcm', keyId: network.keyId }, keyProvider: () => network.key });
  await assert.rejects(publishPack(target, stale), error => error.code === 'dependency_changed' && error.retryable === true);
  assert.equal((await readHead(target, 'HOST')).sequence, 2);
  assert.equal(JSON.parse(await readFile(path.join(target.paths.localDirectory, 'outgoing', 'publication.json'), 'utf8')).phase, 'committed');
});
