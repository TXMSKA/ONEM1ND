import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { hashBytes } from '../engine/service/identity.mjs';
import { openOrigin } from '../engine/sync/origin.mjs';
import { decodePack, encodePack, packFileName } from '../engine/sync/pack.mjs';
import { openFolderTransport, replicate } from '../engine/sync/replicate.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

const AT = '2026-10-10T12:00:00.000Z';
const emptyHead = machine => ({ format: 'hivem1nd-head-v1', machine, sequence: 0, updatedAt: AT, packs: [] });
const headed = (machine, packs) => ({ ...emptyHead(machine), sequence: packs.length,
  packs: packs.map((bytes, index) => ({ sequence: index + 1, file: packFileName(index + 1), hash: hashBytes(bytes), bytes: bytes.length })) });

async function medium(t) {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const key = randomBytes(32);
  const encryption = { algorithm: 'aes-256-gcm', keyId: 'network-key' };
  const keyProvider = id => id === encryption.keyId ? key : null;
  const directory = path.join(fixture.root, 'medium');
  const transport = openFolderTransport({ directory, store: fixture.store, encryption, keyProvider });
  const mirror = name => openOrigin({ store: fixture.store, machine: name, paths: { ...fixture.paths, origin: path.join(fixture.root, name) } });
  return { fixture, directory, transport, encryption, keyProvider, mirror };
}

test('a paired medium rejects a forged plaintext empty head before changing a mirror', async t => {
  const m = await medium(t);
  const local = m.mirror('RECEIVER');
  const untrusted = openFolderTransport({ directory: m.directory, store: m.fixture.store });
  await untrusted.writeHead(emptyHead('FORGED'));
  await assert.rejects(replicate({ origin: local, transport: m.transport, keyProvider: m.keyProvider }), { code: 'unauthenticated_medium' });
  assert.deepEqual(await openFolderTransport({ directory: local.paths.origin, store: m.fixture.store }).listHeads(), []);
});

test('the medium authenticates ciphertext, network key, resource kind, owner and sequence', async t => {
  const m = await medium(t);
  const original = encodePack({ machine: 'MEMBER', sequence: 1, changes: [] });
  await m.transport.writePack('MEMBER', 1, original);
  await m.transport.writeHead(headed('MEMBER', [original]));
  const file = path.join(m.directory, 'machines', 'MEMBER', 'packs', packFileName(1));
  const headFile = path.join(m.directory, 'machines', 'MEMBER', 'head.json');
  const sealed = await readFile(file);
  const head = await readFile(headFile);
  const wrongKey = openFolderTransport({ directory: m.directory, store: m.fixture.store, encryption: m.encryption, keyProvider: () => randomBytes(32) });
  await assert.rejects(wrongKey.readPack('MEMBER', 1), { code: 'unauthenticated_medium' });
  const wrongNetwork = openFolderTransport({ directory: m.directory, store: m.fixture.store,
    encryption: { ...m.encryption, keyId: 'another-network' }, keyProvider: () => m.keyProvider(m.encryption.keyId) });
  await assert.rejects(wrongNetwork.readPack('MEMBER', 1), { code: 'unauthenticated_medium' });
  const changed = Buffer.from(sealed);
  changed[changed.length - 1] ^= 1;
  await writeFile(file, changed);
  await assert.rejects(m.transport.readPack('MEMBER', 1), { code: 'unauthenticated_medium' });
  await writeFile(file, head);
  await assert.rejects(m.transport.readPack('MEMBER', 1), { code: 'unauthenticated_medium' });
  await writeFile(file, original);
  await assert.rejects(m.transport.readPack('MEMBER', 1), { code: 'unencrypted_pack' });
  await writeFile(file, sealed);
  const second = path.join(m.directory, 'machines', 'MEMBER', 'packs', packFileName(2));
  await writeFile(second, sealed);
  await assert.rejects(m.transport.readPack('MEMBER', 2), { code: 'unauthenticated_medium' });
  const other = path.join(m.directory, 'machines', 'OTHER', 'packs');
  await mkdir(other, { recursive: true });
  await writeFile(path.join(other, packFileName(1)), sealed);
  await assert.rejects(m.transport.readPack('OTHER', 1), { code: 'unauthenticated_medium' });
  await writeFile(headFile, sealed);
  await assert.rejects(m.transport.listHeads(), { code: 'unauthenticated_medium' });
});

test('legacy and encrypted packs cross the medium with stable local hashes and idempotent retries', async t => {
  const m = await medium(t);
  const source = m.mirror('MEMBER');
  const local = openFolderTransport({ directory: source.paths.origin, store: m.fixture.store, keyProvider: m.keyProvider });
  const legacy = encodePack({ machine: 'MEMBER', sequence: 1, changes: [] });
  const encrypted = encodePack({ machine: 'MEMBER', sequence: 2, changes: [], encryption: m.encryption, keyProvider: m.keyProvider });
  await local.writePack('MEMBER', 1, legacy);
  await local.writePack('MEMBER', 2, encrypted);
  await local.writeHead(headed('MEMBER', [legacy, encrypted]));
  assert.equal((await replicate({ origin: source, transport: m.transport, keyProvider: m.keyProvider })).pushed, 2);
  const receiver = m.mirror('RECEIVER');
  assert.equal((await replicate({ origin: receiver, transport: m.transport, keyProvider: m.keyProvider })).pulled, 2);
  const received = openFolderTransport({ directory: receiver.paths.origin, store: m.fixture.store, keyProvider: m.keyProvider });
  assert.deepEqual(await received.readPack('MEMBER', 1), legacy);
  assert.deepEqual(await received.readPack('MEMBER', 2), encrypted);
  assert.deepEqual(await received.listHeads(), await local.listHeads());
  assert.equal(await m.transport.writePack('MEMBER', 1, legacy), false);
  assert.equal(await m.transport.writeHead(headed('MEMBER', [legacy, encrypted])), false);
  assert.deepEqual(await replicate({ origin: receiver, transport: m.transport, keyProvider: m.keyProvider }), { pushed: 0, pulled: 0, headsPushed: 0, headsPulled: 0 });
  assert.throws(() => decodePack(encrypted), { code: 'encryption_key_missing' });
});
