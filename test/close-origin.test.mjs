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

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'close-origin-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const from = randomUUID();
  const keyId = randomUUID();
  const keys = new Map([[from, randomBytes(32)], [keyId, randomBytes(32)]]);
  const keyProvider = id => keys.get(id) ?? null;
  const paths = { origin: path.join(root, 'mirror'), localDirectory: path.join(root, 'local') };
  return {
    createOrigin: () => openOrigin({ store: { confineRoot: root }, paths, machine, keyProvider }),
    headFile: path.join(paths.origin, 'machines', machine, 'head.json'),
    journalFile: path.join(paths.localDirectory, 'outgoing', 'publication.json'),
    resealOptions: { from, keyId, keyProvider },
    replacementOnly: id => id === keyId ? keyProvider(id) : null,
  };
}

function editPack(sequence, raw, keyId, keyProvider) {
  const hash = hashBytes(raw);
  return encodePack({ machine, sequence, changes: [{
    format: 'hivem1nd-change-v1', id: randomUUID(), machine, at: new Date().toISOString(),
    target: { kind: 'mind', path: `user/edit-${sequence}.txt` }, operation: 'put',
    hash, size: raw.length, baseHash: null, messageId: null, transactionId: null,
  }], objects: [{ hash, raw }],
  encryption: keyId ? { algorithm: 'aes-256-gcm', keyId } : { algorithm: 'none' }, keyProvider });
}

test('163 an omitted earlier pack keeps the hold with a sparse head', async t => {
  const f = await fixture(t);
  const origin = f.createOrigin();
  const raw = Buffer.from('saved earlier edit');
  const held = editPack(1, raw, f.resealOptions.from, origin.keyProvider);
  await publishPack(origin, held);
  await publishPack(origin, editPack(2, Buffer.from('later edit')));
  const head = await readHead(origin, machine);
  await writeFile(f.headFile, JSON.stringify({ ...head, packs: head.packs.slice(1) }));
  await rm(f.journalFile);

  let releases = 0;
  const result = await resealPacks(origin, { ...f.resealOptions, commit() { releases++; } });
  const earlier = await readOriginPack(origin, machine, 1);
  assert.deepEqual(earlier, held);
  assert.deepEqual(decodePack(earlier, { keyProvider: origin.keyProvider }).objects.get(hashBytes(raw)), raw);
  assert.throws(() => decodePack(earlier, { keyProvider: f.replacementOnly }), { code: 'encryption_key_missing' });
  assert.deepEqual({ ...result, releases }, { resealed: 0, pending: true, releases: 0 });
});

test('164 a retry repairs the journal after the head was replaced', async t => {
  const f = await fixture(t);
  const origin = f.createOrigin();
  const raw = Buffer.from('edit across an interrupted reseal');
  await publishPack(origin, editPack(1, raw, f.resealOptions.from, origin.keyProvider));
  const oldJournal = await readFile(f.journalFile);
  await resealPacks(origin, f.resealOptions);
  const head = await readHead(origin, machine);
  const [entry] = head.packs;
  assert.notEqual(entry.hash, JSON.parse(oldJournal).packHash);
  await writeFile(f.journalFile, oldJournal);

  let releases = 0;
  const commit = async () => {
    const journal = JSON.parse(await readFile(f.journalFile));
    assert.equal(journal.packHash, entry.hash);
    assert.equal(journal.bytes, entry.bytes);
    releases++;
  };
  const restarted = f.createOrigin();
  const wrongTarget = { ...f.resealOptions, keyId: f.resealOptions.from, commit: assert.fail };
  assert.deepEqual(await resealPacks(restarted, wrongTarget), { resealed: 0, pending: true });
  assert.deepEqual(await readFile(f.journalFile), oldJournal);
  const first = await resealPacks(restarted, { ...f.resealOptions, commit });
  const second = await resealPacks(restarted, f.resealOptions);
  assert.deepEqual({ first, second, releases }, {
    first: { resealed: 0, pending: false }, second: { resealed: 0, pending: false }, releases: 1,
  });
  assert.deepEqual(await readHead(restarted, machine), head);
  const resealed = await readOriginPack(restarted, machine, 1);
  assert.equal(hashBytes(resealed), entry.hash);
  assert.deepEqual(decodePack(resealed, { keyProvider: f.replacementOnly }).objects.get(hashBytes(raw)), raw);
});
