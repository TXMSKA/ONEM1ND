import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { hashBytes } from '../engine/service/identity.mjs';
import { openOrigin, publishPack, readHead, readOriginPack, resealPacks } from '../engine/sync/origin.mjs';
import { decodePack, encodePack } from '../engine/sync/pack.mjs';

const machine = 'HOST';

function resealOptions() {
  const from = randomUUID();
  const keyId = randomUUID();
  const keys = new Map([[from, randomBytes(32)], [keyId, randomBytes(32)]]);
  return { from, keyId, keyProvider: id => keys.get(id) ?? null };
}

async function fixture(t, keyProvider) {
  const root = await mkdtemp(path.join(tmpdir(), 'close2-origin-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = { origin: path.join(root, 'mirror'), localDirectory: path.join(root, 'local') };
  return {
    open: () => openOrigin({ store: { confineRoot: root }, paths, machine, keyProvider }),
    journalFile: path.join(paths.localDirectory, 'outgoing', 'publication.json'),
  };
}

function editPack(sequence, raw, { keyId, keyProvider, dependencies = [] } = {}) {
  const hash = hashBytes(raw);
  return encodePack({ machine, sequence, changes: [{
    format: 'hivem1nd-change-v1', id: randomUUID(), machine, at: new Date().toISOString(),
    target: { kind: 'mind', path: `user/edit-${sequence}.txt` }, operation: 'put',
    hash, size: raw.length, baseHash: null, messageId: null, transactionId: null,
  }], objects: dependencies.length ? [] : [{ hash, raw }], dependencies,
  encryption: keyId ? { algorithm: 'aes-256-gcm', keyId } : { algorithm: 'none' }, keyProvider });
}

test('183 a dependency-only reseal resumes after the head was replaced', async t => {
  const options = resealOptions();
  const f = await fixture(t, options.keyProvider);
  const origin = f.open();
  const raw = Buffer.from('shared edit');
  const first = editPack(1, raw, { keyId: options.from, keyProvider: options.keyProvider });
  await publishPack(origin, first);
  await publishPack(origin, editPack(2, raw, {
    dependencies: [{ machine, sequence: 1, hash: hashBytes(raw), packHash: hashBytes(first) }],
  }));
  const oldJournal = await readFile(f.journalFile);
  assert.deepEqual(await resealPacks(origin, options), { resealed: 2, pending: false });
  const head = await readHead(origin, machine);
  const [dependency, entry] = head.packs;
  const pack = await readOriginPack(origin, machine, 2);
  const decoded = decodePack(pack);
  assert.equal(decoded.header.encryption.algorithm, 'none');
  assert.equal(decoded.dependencies[0].packHash, dependency.hash);
  assert.notEqual(entry.hash, JSON.parse(oldJournal).packHash);
  await writeFile(f.journalFile, oldJournal);

  const restarted = f.open();
  let releases = 0;
  const recovery = await resealPacks(restarted, { ...options, async commit() {
    const journal = JSON.parse(await readFile(f.journalFile));
    assert.equal(journal.packHash, entry.hash);
    assert.equal(journal.bytes, entry.bytes);
    releases++;
  } });
  const retry = await resealPacks(restarted, options);
  assert.deepEqual({ recovery, retry, releases }, {
    recovery: { resealed: 0, pending: false }, retry: { resealed: 0, pending: false }, releases: 1,
  });
  assert.deepEqual(await readHead(restarted, machine), head);
  assert.deepEqual(await readOriginPack(restarted, machine, 2), pack);
});

test('184 a same-slot journal from a different history stays pending and intact', async t => {
  const options = resealOptions();
  const f = await fixture(t, options.keyProvider);
  const other = await fixture(t, options.keyProvider);
  const origin = f.open();
  const heldEncryption = { keyId: options.from, keyProvider: options.keyProvider };
  await publishPack(origin, editPack(1, Buffer.from('first history'), heldEncryption));
  await publishPack(other.open(), editPack(1, Buffer.from('other history'), heldEncryption));
  const unrelated = await readFile(other.journalFile);
  assert.notEqual(JSON.parse(unrelated).packHash, JSON.parse(await readFile(f.journalFile)).packHash);
  assert.deepEqual(await resealPacks(origin, options), { resealed: 1, pending: false });
  const head = await readHead(origin, machine);
  const pack = await readOriginPack(origin, machine, 1);
  await writeFile(f.journalFile, unrelated);

  const restarted = f.open();
  let releases = 0;
  const result = await resealPacks(restarted, { ...options, commit() { releases++; } });
  const journalPreserved = (await readFile(f.journalFile)).equals(unrelated);
  assert.deepEqual({ ...result, releases, journalPreserved }, {
    resealed: 0, pending: true, releases: 0, journalPreserved: true,
  });
  assert.deepEqual(await readHead(restarted, machine), head);
  assert.deepEqual(await readOriginPack(restarted, machine, 1), pack);
});
