import assert from 'node:assert/strict';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { canonicalJson, hashBytes, uuidV8 } from '../engine/service/identity.mjs';
import { applyPack, recoverIncomingGroups } from '../engine/sync/apply.mjs';
import { limitsFor, openLedger } from '../engine/sync/limits.mjs';
import { openOrigin, publishPack, readHead, readOriginPack } from '../engine/sync/origin.mjs';
import { decodePack, encodePack, packFileName } from '../engine/sync/pack.mjs';
import { createPulse } from '../engine/sync/pulse.mjs';
import { ackPublished, listStaged, observeLocalChange, openSync, settleAppliedMarker, targetKey } from '../engine/sync/store.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

const AT = '2026-10-10T12:00:00.000Z';
const LATER = '2026-10-10T12:00:01.000Z';
const TARGET = { kind: 'mind', path: 'user/sweep.txt' };
const HOST = 'LAPTOP';

async function setup(t) {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const open = () => openSync({ store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now });
  return { sync: open(), open, file: path.join(fixture.paths.mind, TARGET.path) };
}

function packet({ bytes = null, sequence = 1, transactionId = null, machine = HOST, at = AT } = {}) {
  const change = {
    format: 'hivem1nd-change-v1', id: uuidV8([machine, sequence, transactionId, bytes?.toString() ?? null]),
    machine, target: TARGET, at, operation: bytes === null ? 'delete' : 'put',
    hash: bytes === null ? null : hashBytes(bytes), size: bytes?.length ?? 0, baseHash: null,
    messageId: null, transactionId,
  };
  return encodePack({ machine, sequence, changes: [change],
    objects: bytes === null ? [] : [{ hash: change.hash, raw: bytes }],
    transactions: transactionId ? [{ id: transactionId, changeIds: [change.id] }] : [] });
}

test('252: recovery preserves an edit made before a journaled deletion resumes', async t => {
  const { sync, open, file } = await setup(t);
  await writeFile(file, 'original');
  sync.applyFault = { afterWrites: 1 };
  await assert.rejects(applyPack(sync, packet()), { code: 'injected_crash' });
  assert.equal(await readFile(file, 'utf8'), 'original');
  await writeFile(file, 'edited while stopped');
  assert.equal((await recoverIncomingGroups(open())).length, 1);
  assert.equal(await readFile(file, 'utf8'), 'edited while stopped');
});

test('252: recovery preserves a deletion made before a journaled replacement resumes', async t => {
  const { sync, open, file } = await setup(t);
  await writeFile(file, 'original');
  sync.applyFault = { afterWrites: 1 };
  await assert.rejects(applyPack(sync, packet({ bytes: Buffer.from('replacement') })), { code: 'injected_crash' });
  assert.equal(await readFile(file, 'utf8'), 'original');
  await unlink(file);
  assert.equal((await recoverIncomingGroups(open())).length, 1);
  await assert.rejects(readFile(file), { code: 'ENOENT' });
});

test('253: a supplied head must contain the received pack', async t => {
  const { sync } = await setup(t);
  const head = { format: 'hivem1nd-head-v1', machine: HOST, sequence: 0, updatedAt: AT, packs: [] };
  await assert.rejects(applyPack(sync, packet(), { provider: { readHead: async () => head } }), { code: 'invalid_pack' });
  await assert.rejects(readFile(path.join(sync.paths.localDirectory, 'received', HOST, 'head.json')), { code: 'ENOENT' });
});

test('253: a listed pack with a missing dependency can retry without a second receipt charge', async t => {
  const { sync, file } = await setup(t);
  const bytes = Buffer.from('shared bytes');
  const base = packet({ bytes });
  const change = decodePack(packet({ bytes, sequence: 2, at: LATER })).changes[0];
  const target = { kind: 'mind', path: 'user/dependent.txt' };
  const later = encodePack({ machine: HOST, sequence: 2, changes: [{ ...change, target }],
    dependencies: [{ hash: change.hash, machine: HOST, sequence: 1, packHash: hashBytes(base) }] });
  const head = { format: 'hivem1nd-head-v1', machine: HOST, sequence: 2, updatedAt: AT,
    packs: [base, later].map((body, index) => ({ sequence: index + 1, file: packFileName(index + 1),
      hash: hashBytes(body), bytes: body.length })) };
  const ledger = openLedger(sync);
  let dependency = null;
  const provider = { readHead: async () => head, readPack: async () => dependency };
  await applyPack(sync, base);
  assert.equal((await applyPack(sync, later, { ledger, provider })).status, 'pending');
  assert.equal((await limitsFor(ledger, 'receipt', HOST)).syncBytes.used, later.length);
  dependency = base;
  assert.equal((await applyPack(sync, later, { ledger, provider })).status, 'applied');
  assert.equal((await limitsFor(ledger, 'receipt', HOST)).syncBytes.used, later.length);
  assert.deepEqual(await readFile(path.join(path.dirname(file), 'dependent.txt')), bytes);
});

test('256: a publisher cannot reuse a finished transaction id for different operations', async t => {
  const { sync, open, file } = await setup(t);
  const transactionId = uuidV8(['reused group']);
  await applyPack(sync, packet({ transactionId, bytes: Buffer.from('first') }));
  const second = packet({ transactionId, bytes: Buffer.from('second'), sequence: 2, at: LATER });
  await assert.rejects(applyPack(open(), second), { code: 'revision_conflict' });
  assert.equal(await readFile(file, 'utf8'), 'first');
  await assert.rejects(readFile(path.join(sync.paths.localDirectory, 'received', HOST, '2.applied.json')), { code: 'ENOENT' });
});

test('256: two publishers with the same transaction id apply their own operations', async t => {
  const { sync, open, file } = await setup(t);
  const transactionId = uuidV8(['reused group']);
  await applyPack(sync, packet({ transactionId, bytes: Buffer.from('first') }));
  const second = packet({ transactionId, bytes: Buffer.from('second'), machine: 'OTHER', at: LATER });
  assert.equal((await applyPack(open(), second)).status, 'applied');
  assert.equal(await readFile(file, 'utf8'), 'second');
});

test('254: an empty archive does not acknowledge a missing staged change', async t => {
  const { sync, open } = await setup(t);
  const { change } = await observeLocalChange(sync, TARGET, { bytes: Buffer.from('published') });
  const archive = path.join(sync.paths.localDirectory, 'staging', 'acked', `${change.id}.json`);
  await mkdir(path.dirname(archive), { recursive: true });
  await writeFile(archive, '');
  await unlink(path.join(sync.paths.localDirectory, 'staging', 'changes', `${change.id}.json`));
  assert.deepEqual(await ackPublished(open(), [change.id]), { acked: [] });
});

test('254: acknowledgment preserves a staged record restored under a published id', async t => {
  const { sync, open } = await setup(t);
  const raw = Buffer.from('published');
  const { change } = await observeLocalChange(sync, TARGET, { bytes: raw });
  const packed = encodePack({ machine: sync.machine, sequence: 1, changes: [change], objects: [{ hash: change.hash, raw }] });
  const { changes } = decodePack(packed);
  const staged = path.join(sync.paths.localDirectory, 'staging', 'changes', `${change.id}.json`);
  const archive = path.join(sync.paths.localDirectory, 'staging', 'acked', `${change.id}.json`);
  const original = await readFile(staged);
  const restored = { ...change, target: { ...TARGET, path: 'user/restored.txt' } };
  await writeFile(staged, JSON.stringify(restored));
  await assert.rejects(ackPublished(open(), [change.id], changes), { code: 'revision_conflict' });
  assert.deepEqual(JSON.parse(await readFile(staged, 'utf8')), restored);
  await assert.rejects(readFile(archive), { code: 'ENOENT' });
  await writeFile(staged, original);
  assert.deepEqual(await ackPublished(open(), [change.id], changes), { acked: [change.id] });
  assert.deepEqual(await ackPublished(open(), [change.id], changes), { acked: [change.id] });
  await writeFile(archive, JSON.stringify(restored));
  assert.deepEqual(await ackPublished(open(), [change.id], changes), { acked: [] });
});

async function holdEdit(sync, file, { edit = Buffer.from('external edit'), at = LATER } = {}) {
  const bytes = Buffer.from('imported');
  await applyPack(sync, packet({ bytes }));
  await writeFile(file, edit);
  assert.equal((await observeLocalChange(sync, TARGET, { bytes: edit, at })).held, true);
  const marker = path.join(sync.paths.localDirectory, 'staging', 'applied', `${targetKey(TARGET)}.json`);
  return { bytes, edit, marker };
}

test('260: a staging failure preserves the held edit for observation to retry', async t => {
  const { sync, open, file } = await setup(t);
  const { bytes, edit, marker } = await holdEdit(sync, file);
  await writeFile(file, bytes);
  const id = uuidV8(['change', sync.machine, canonicalJson(TARGET), 'put', hashBytes(edit), LATER]);
  const blocked = path.join(sync.paths.localDirectory, 'staging', 'changes', `${id}.json`);
  const other = await observeLocalChange(sync, { kind: 'mind', path: 'user/other.txt' }, { bytes });
  await writeFile(blocked, JSON.stringify({ ...other.change, id }));
  await assert.rejects(observeLocalChange(sync, TARGET, { bytes }), { code: 'revision_conflict' });
  assert.equal(JSON.parse(await readFile(marker, 'utf8')).pendingLocal.hash, hashBytes(edit));
  await unlink(blocked);
  assert.equal((await observeLocalChange(open(), TARGET, { bytes })).change.id, id);
  await assert.rejects(readFile(marker), { code: 'ENOENT' });
  assert.equal((await listStaged(open())).filter(change => change.id === id).length, 1);
});

test('260: settlement preserves a marker when its retained bytes disagree with the digest', async t => {
  const { sync, file } = await setup(t);
  const edit = Buffer.from('external edit');
  const at = '2026-10-10T11:59:59.000Z';
  const { change } = await observeLocalChange(sync, TARGET, { bytes: edit, at });
  const { marker } = await holdEdit(sync, file, { edit, at });
  const record = JSON.parse(await readFile(marker, 'utf8'));
  record.pendingLocal.bytes = Buffer.from('different bytes').toString('base64');
  await writeFile(marker, JSON.stringify(record));
  await assert.rejects(settleAppliedMarker(sync, TARGET), { code: 'corrupt_resource' });
  assert.deepEqual(JSON.parse(await readFile(marker, 'utf8')), record);
  assert.deepEqual(await listStaged(sync), [change]);
});

for (const restart of [false, true]) {
  test(`254: ${restart ? 'publication replay' : 'publication'} leaves a restored edit staged`, async t => {
    const { sync, open } = await setup(t);
    const originPath = path.join(sync.store.confineRoot, 'origin');
    await mkdir(originPath);
    const origin = openOrigin({ ...sync, paths: { ...sync.paths, origin: originPath } });
    const ledger = openLedger(sync);
    const pulseFor = (store) => createPulse({ sync: store, origin, ledger, now: store.now,
      setTimeout: () => null, clearTimeout: () => {} });
    const { change } = await observeLocalChange(sync, TARGET, { bytes: Buffer.from('published') });
    const staged = path.join(sync.paths.localDirectory, 'staging', 'changes', `${change.id}.json`);
    const archive = path.join(sync.paths.localDirectory, 'staging', 'acked', `${change.id}.json`);
    const restored = { ...change, target: { ...TARGET, path: 'user/restored.txt' } };
    const restore = () => writeFile(staged, JSON.stringify(restored));

    const pulse = pulseFor(sync);
    await pulse.changed([change.id]);
    if (restart) {
      origin.fault = 'after-head';
      assert.equal((await pulse.flush()).error, 'injected_crash');
      await pulse.close().done;
      await restore();
      const reopenedSync = open();
      const restarted = pulseFor(reopenedSync);
      await restarted.resume();
      await assert.rejects(restarted.flush(), { code: 'revision_conflict' });
      assert.deepEqual(await listStaged(reopenedSync), [restored]);
    } else {
      origin.publishPack = async (bytes) => {
        const result = await publishPack(origin, bytes);
        await restore();
        return result;
      };
      await assert.rejects(pulse.flush(), { code: 'revision_conflict' });
      assert.deepEqual(await listStaged(sync), [restored]);
    }
    const head = await readHead(origin, sync.machine);
    assert.equal(head.sequence, 1);
    const published = await readOriginPack(origin, sync.machine, 1);
    assert.deepEqual(decodePack(published).changes, [change]);
    await assert.rejects(readFile(archive), { code: 'ENOENT' });
  });
}

test('DELETE uses the preceding put in the same transaction after a restart', async t => {
  const { sync, open, file } = await setup(t);
  const bytes = Buffer.from('draft');
  const transactionId = uuidV8(['put then delete']);
  const changes = [bytes, null].map((body, i) => ({
    ...decodePack(packet({ bytes: body, at: i ? LATER : AT })).changes[0], transactionId,
  }));
  const pack = encodePack({ machine: HOST, sequence: 1, changes, objects: [{ hash: hashBytes(bytes), raw: bytes }],
    transactions: [{ id: transactionId, changeIds: changes.map(change => change.id) }] });
  sync.applyFault = { afterWrites: 1 };
  await assert.rejects(applyPack(sync, pack), { code: 'injected_crash' });
  assert.deepEqual(await readFile(file), bytes);
  await recoverIncomingGroups(open());
  await assert.rejects(readFile(file), { code: 'ENOENT' });
  assert.equal((await applyPack(open(), pack)).status, 'applied');
});

test('REC repairs only the receipt for the committed bytes and preserves a later save', async t => {
  const { sync, open, file } = await setup(t);
  const bytes = Buffer.from('published');
  const base = packet({ bytes });
  const change = decodePack(packet({ bytes, sequence: 2, at: LATER })).changes[0];
  const pack = encodePack({ machine: HOST, sequence: 2, changes: [change],
    dependencies: [{ hash: change.hash, machine: HOST, sequence: 1, packHash: hashBytes(base) }] });
  const remote = { format: 'hivem1nd-head-v1', machine: HOST, sequence: 2, updatedAt: LATER,
    packs: [base, pack].map((body, i) => ({ sequence: i + 1, file: packFileName(i + 1), hash: hashBytes(body), bytes: body.length })) };
  await applyPack(sync, base);
  await applyPack(sync, pack, { provider: { readHead: async () => remote, readPack: async () => base } });
  const directory = path.join(sync.paths.localDirectory, 'received', HOST);
  const receipt = path.join(directory, '2.applied.json');
  const expected = await readFile(receipt);
  const head = await readFile(path.join(directory, 'head.json'));
  await unlink(receipt);
  await writeFile(file, 'local save');
  await assert.rejects(applyPack(open(), packet({ bytes: Buffer.from('other'), sequence: 2 })), { code: 'corrupt_resource' });
  await assert.rejects(readFile(receipt), { code: 'ENOENT' });
  const events = sync.store.events.length;
  const offline = { readHead() { assert.fail('A committed receipt must recover from local history.'); } };
  assert.equal((await applyPack(open(), pack, { provider: offline })).replayed, true);
  assert.deepEqual(await readFile(receipt), expected);
  assert.deepEqual(await readFile(path.join(directory, 'head.json')), head);
  assert.equal(await readFile(file, 'utf8'), 'local save');
  assert.equal(sync.store.events.length, events);
});

test('DELETE wins when another put is listed between two members of its transaction', async t => {
  const { sync, file } = await setup(t);
  const transactionId = uuidV8(['interleaved']);
  const first = Buffer.from('first'), second = Buffer.from('second');
  const changes = [first, second, null].map((bytes, i) => ({
    ...decodePack(packet({ bytes, at: new Date(Date.parse(AT) + i).toISOString() })).changes[0],
    transactionId: i === 1 ? null : transactionId,
  }));
  const pack = encodePack({ machine: HOST, sequence: 1, changes,
    objects: [first, second].map(raw => ({ raw, hash: hashBytes(raw) })),
    transactions: [{ id: transactionId, changeIds: [changes[0].id, changes[2].id] }] });
  assert.equal((await applyPack(sync, pack)).status, 'applied');
  await assert.rejects(readFile(file), { code: 'ENOENT' });
});
