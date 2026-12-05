import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { hashBytes, uuidV8 } from '../engine/service/identity.mjs';
import { openOrigin } from '../engine/sync/origin.mjs';
import { encodePack, packFileName } from '../engine/sync/pack.mjs';
import { openFolderTransport, replicate } from '../engine/sync/replicate.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

// B21e security 2: a pack that no head commits yet (an orphan an upload without an author proof left) never stops a publication its
// author signed; without a proof the first bytes stay, as before.
const AT = '2026-11-14T12:00:00.000Z';
const SIGNED = 'A'.repeat(86);
const signHead = head => ({ ...head, signature: SIGNED });
const verifyHead = head => head.signature === SIGNED;

const mirror = (fixture, machine) => openOrigin({ store: fixture.store, paths: { ...fixture.paths, origin: path.join(fixture.root, machine) }, machine });
const folder = (origin, extra = {}) => openFolderTransport({ directory: origin.paths.origin, store: origin.store, ...extra });

function packed(machine, sequence, text) {
  const raw = Buffer.from(text), hash = hashBytes(raw);
  return encodePack({ machine, sequence, objects: [{ hash, raw }], changes: [{ format: 'hivem1nd-change-v1', id: uuidV8(['orphans', machine, sequence, hash]), machine, at: AT,
    target: { kind: 'mind', path: `user/${machine.toLowerCase()}.md` }, operation: 'put', hash, size: raw.length, baseHash: null, messageId: null, transactionId: null }] });
}
const headed = (machine, packs) => ({ format: 'hivem1nd-head-v1', machine, sequence: packs.length, updatedAt: AT,
  packs: packs.map((bytes, index) => ({ sequence: index + 1, file: packFileName(index + 1), hash: hashBytes(bytes), bytes: bytes.length })) });

test('a folder replaces bytes no head commits only for the head that commits the new ones, and never a committed pack', async () => {
  const fixture = await makeCoreFixture();
  try {
    const origin = mirror(fixture, 'MEDIUM');
    const orphan = packed('SCOUT', 1, 'orphan'), legitimate = packed('SCOUT', 1, 'legitimate');
    await folder(origin).writePack('SCOUT', 1, orphan);
    await assert.rejects(folder(origin).writePack('SCOUT', 1, legitimate), { code: 'revision_conflict' }, 'without a proof the first bytes stay');
    await assert.rejects(folder(origin).writePack('SCOUT', 1, legitimate, { proof: headed('SCOUT', [orphan]) }), { code: 'revision_conflict' }, 'a proof of other bytes');
    await assert.rejects(folder(origin, { verifyHead }).writePack('SCOUT', 1, legitimate, { proof: headed('SCOUT', [legitimate]) }), { code: 'revision_conflict' },
      'a proof its author did not sign, where heads are verified');
    await assert.rejects(folder(origin).writePack('SCOUT', 2, packed('SCOUT', 2, 'next'), { requireProof: true }), { code: 'author_refused' });
    assert.equal(await folder(origin, { verifyHead }).writePack('SCOUT', 1, legitimate, { proof: signHead(headed('SCOUT', [legitimate])) }), true);
    assert.deepEqual(await folder(origin).readPack('SCOUT', 1), legitimate);
    await folder(origin).writeHead(headed('SCOUT', [legitimate]));
    await assert.rejects(folder(origin).writePack('SCOUT', 1, orphan, { proof: headed('SCOUT', [orphan]) }), { code: 'corrupt_resource' }, 'a committed pack is never replaced');
  } finally {
    await dispose(fixture);
  }
});

test('a signed publication goes through an orphan left in its place on the medium, and a pulled signed head through one in the mirror', async () => {
  const fixture = await makeCoreFixture();
  try {
    const local = mirror(fixture, 'DESKTOP'), medium = mirror(fixture, 'MEDIUM');
    const own = packed('DESKTOP', 1, 'own history');
    await folder(local).writePack('DESKTOP', 1, own);
    await folder(local).writeHead(headed('DESKTOP', [own]));
    await folder(medium).writePack('DESKTOP', 1, packed('DESKTOP', 1, 'planted'));
    await assert.rejects(replicate({ origin: local, transport: folder(medium) }), { code: 'revision_conflict' }, 'unverified replication keeps refusing a collision');
    assert.deepEqual(await replicate({ origin: local, transport: folder(medium, { verifyHead }), verifyHead, signHead }), { pushed: 1, pulled: 0, headsPushed: 1, headsPulled: 0 });
    assert.deepEqual(await folder(medium).readPack('DESKTOP', 1), own);
    assert.equal((await folder(medium).listHeads())[0].signature, SIGNED);
    // Another author's signed head arrives where an orphan sits in this mirror under its name.
    const scout = packed('SCOUT', 1, 'scout history');
    await folder(medium).writePack('SCOUT', 1, scout);
    await folder(medium).writeHead(signHead(headed('SCOUT', [scout])));
    await folder(local).writePack('SCOUT', 1, packed('SCOUT', 1, 'planted in the mirror'));
    const pulled = await replicate({ origin: local, transport: folder(medium, { verifyHead }), verifyHead, signHead });
    assert.deepEqual([pulled.pulled, pulled.headsPulled], [1, 1]);
    assert.deepEqual(await folder(local).readPack('SCOUT', 1), scout);
    // A head its author did not sign is passed over and the orphan stays where it is.
    const other = packed('OTHER', 1, 'unsigned');
    await folder(medium).writePack('OTHER', 1, other);
    await folder(medium).writeHead(headed('OTHER', [other]));
    const planted = packed('OTHER', 1, 'planted again');
    await folder(local).writePack('OTHER', 1, planted);
    await replicate({ origin: local, transport: folder(medium, { verifyHead }), verifyHead, signHead });
    assert.deepEqual(await folder(local).readPack('OTHER', 1), planted);
  } finally {
    await dispose(fixture);
  }
});
