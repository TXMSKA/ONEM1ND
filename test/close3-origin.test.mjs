import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { hashBytes } from '../engine/service/identity.mjs';
import { openLedger } from '../engine/sync/limits.mjs';
import { openOrigin, publishPack, readHead, readOriginPack, resealPacks } from '../engine/sync/origin.mjs';
import { encodePack, packFileName } from '../engine/sync/pack.mjs';
import { createPulse } from '../engine/sync/pulse.mjs';
import { listStaged, observeLocalChange, openSync } from '../engine/sync/store.mjs';
import { createConsumer, createOrigin, fixtureClock, fixtureCodec, makeGroup, readJson } from '../fixtures/sync-consumer.mjs';
import { createSyncCoordinator } from '../engine/sync/index.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

const machine = 'HOST';

async function temporary(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'close3-origin-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function folder(root, keyProvider) {
  const paths = { origin: path.join(root, 'mirror'), localDirectory: path.join(root, 'local') };
  const machineDir = path.join(paths.origin, 'machines', machine);
  return {
    open: () => openOrigin({ store: { confineRoot: root }, paths, machine, keyProvider }),
    head: path.join(machineDir, 'head.json'),
    journal: path.join(paths.localDirectory, 'outgoing', 'publication.json'),
    pack: sequence => path.join(machineDir, 'packs', packFileName(sequence)),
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

async function interruptWrite(file, run) {
  const rename = fs.promises.rename;
  let stopped = false;
  fs.promises.rename = async (source, destination) => {
    if (destination === file) {
      stopped = true;
      throw Object.assign(new Error('Interrupted durable replacement.'), { code: 'EIO' });
    }
    return rename(source, destination);
  };
  syncBuiltinESMExports();
  try {
    await run();
    assert.equal(stopped, true, 'the durable writer reached the interrupted replacement');
  } finally {
    fs.promises.rename = rename;
    syncBuiltinESMExports();
  }
}

test('196 an unrelated same-slot pack cannot replace an interrupted reseal', async t => {
  const root = await temporary(t);
  const from = randomUUID();
  const keyId = randomUUID();
  const keys = new Map([[from, randomBytes(32)], [keyId, randomBytes(32)]]);
  const keyProvider = id => keys.get(id) ?? null;
  const options = { from, keyId, keyProvider };
  const main = folder(path.join(root, 'main'), keyProvider);
  const other = folder(path.join(root, 'other'), keyProvider);
  const raw = Buffer.from('original history');
  const first = editPack(1, raw, { keyId: from, keyProvider });
  await publishPack(main.open(), first);
  await publishPack(main.open(), editPack(2, raw, {
    dependencies: [{ machine, sequence: 1, hash: hashBytes(raw), packHash: hashBytes(first) }],
  }));
  const oldHead = await readFile(main.head);
  const oldJournal = await readFile(main.journal);
  await interruptWrite(main.head, async () => {
    await assert.rejects(resealPacks(main.open(), options), { code: 'EIO' });
  });
  const replacement = await readFile(main.pack(2));
  assert.notEqual(hashBytes(replacement), JSON.parse(oldJournal).packHash);

  await publishPack(other.open(), editPack(1, Buffer.from('other first edit'), { keyId, keyProvider }));
  const unrelated = editPack(2, Buffer.from('other second edit'), { keyId, keyProvider });
  await publishPack(other.open(), unrelated);
  await writeFile(main.pack(2), await readOriginPack(other.open(), machine, 2));
  let commits = 0;
  const commit = () => { commits++; };
  await assert.rejects(resealPacks(main.open(), { ...options, commit }), { code: 'corrupt_resource' });
  assert.equal(commits, 0);
  assert.deepEqual(await readFile(main.head), oldHead);
  assert.deepEqual(await readFile(main.journal), oldJournal);
  assert.deepEqual(await readFile(main.pack(2)), unrelated);

  await writeFile(main.pack(2), replacement);
  assert.deepEqual(await resealPacks(main.open(), { ...options, commit }), { resealed: 2, pending: false });
  assert.deepEqual(await resealPacks(main.open(), options), { resealed: 0, pending: false });
  assert.equal(commits, 1);
  assert.equal((await readHead(main.open(), machine)).packs[1].hash, hashBytes(replacement));
  assert.equal((await readJson(main.journal)).packHash, hashBytes(replacement));
});

test('250 a publication replay and its staging acknowledgment require a committed pack', async t => {
  const root = await temporary(t);
  const direct = folder(root);
  const packet = encodePack({ machine, sequence: 1, changes: [] });
  assert.equal((await publishPack(direct.open(), packet)).replayed, false);
  assert.equal((await publishPack(direct.open(), packet)).replayed, true);
  const directJournal = await readFile(direct.journal);
  const directHead = await readFile(direct.head);
  await unlink(direct.head);
  await unlink(direct.pack(1));
  const missingReplay = await publishPack(direct.open(), packet).catch(error => error.code);
  assert.deepEqual(await readFile(direct.journal), directJournal);

  await writeFile(direct.head, directHead);
  await writeFile(direct.pack(1), packet);
  const unknown = Buffer.from(JSON.stringify({ ...JSON.parse(directJournal), phase: 'unknown' }));
  await writeFile(direct.journal, unknown);
  const newer = encodePack({ machine, sequence: 2, changes: [] });
  const unknownPublish = await publishPack(direct.open(), newer).catch(error => error.code);

  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const sync = openSync({ store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now });
  const open = () => openOrigin({ ...sync, paths: { ...sync.paths, origin: path.join(fixture.store.confineRoot, 'origin') } });
  const pulseFor = origin => createPulse({ sync, origin, ledger: openLedger(sync), now: sync.now,
    setTimeout: () => null, clearTimeout: () => {} });
  const { change } = await observeLocalChange(sync, { kind: 'mind', path: 'user/replay.txt' }, { bytes: Buffer.from('queued edit') });
  const initial = open();
  initial.fault = 'after-head';
  const pulse = pulseFor(initial);
  await pulse.changed([change.id]);
  assert.equal((await pulse.flush()).error, 'injected_crash');
  await pulse.close().done;
  const ownHead = path.join(initial.paths.origin, 'machines', initial.machine, 'head.json');
  const ownJournal = path.join(sync.paths.localDirectory, 'outgoing', 'publication.json');
  const committed = await readFile(ownJournal);
  const savedHead = await readFile(ownHead);
  await unlink(ownHead);
  const stalePulse = pulseFor(open());
  const stale = await stalePulse.flush().catch(error => error.code);
  await stalePulse.close().done;
  const stagedAfterStale = (await listStaged(sync)).map(item => item.id);

  // Restore the staged record and last committed head before trying an unknown phase.
  const stagedFile = path.join(sync.paths.localDirectory, 'staging', 'changes', `${change.id}.json`);
  await rm(path.join(sync.paths.localDirectory, 'staging', 'acked', `${change.id}.json`), { force: true });
  await writeFile(stagedFile, JSON.stringify(change));
  await writeFile(ownHead, savedHead);
  await writeFile(ownJournal, JSON.stringify({ ...JSON.parse(committed), phase: 'unknown' }));
  const unknownPulse = pulseFor(open());
  const unknownAcknowledgment = await unknownPulse.flush().catch(error => error.code);
  await unknownPulse.close().done;
  const stagedAfterUnknown = (await listStaged(sync)).map(item => item.id);

  assert.deepEqual({ missingReplay, unknownPublish, stale, unknownAcknowledgment, stagedAfterStale, stagedAfterUnknown }, {
    missingReplay: 'corrupt_resource', unknownPublish: 'corrupt_resource', stale: 'corrupt_resource',
    unknownAcknowledgment: 'corrupt_resource', stagedAfterStale: [change.id], stagedAfterUnknown: [change.id],
  });
  assert.deepEqual(await readFile(direct.journal), unknown);
  assert.equal((await readHead(direct.open(), machine)).sequence, 1);
  await writeFile(ownJournal, committed);
  const recovered = pulseFor(open());
  assert.deepEqual((await recovered.flush()).ids, [change.id]);
  assert.deepEqual(await listStaged(sync), []);
  await recovered.close().done;
});

test('257 a restored unrelated receipt cannot advance an interrupted checkpoint', async t => {
  const root = await temporary(t);
  const origin = createOrigin(root);
  const writer = await createConsumer(root, 'WRITER');
  const receiver = await createConsumer(root, 'RECEIVER');
  const open = async consumer => {
    const coordinator = await createSyncCoordinator({ store: consumer.store, domain: consumer.domain,
      codec: fixtureCodec, origin: origin.adapter(), clock: fixtureClock() });
    t.after(() => coordinator.close());
    return coordinator;
  };
  const publish = await open(writer);
  const first = await writer.commit(makeGroup([{ target: { collection: 'consumer-table', row: 'first' } }]));
  assert.equal((await publish.flush()).published, true);
  await writer.commit(makeGroup([{ target: { collection: 'consumer-table', row: 'second' } }]));
  assert.equal((await publish.flush()).published, true);
  const receivedFromWriter = consumer => path.join(consumer.store.localDirectory, 'sync-v1',
    hashBytes(Buffer.from(consumer.store.namespace)), consumer.store.machine, 'received', writer.store.machine);
  const received = receivedFromWriter(receiver);
  const marker = path.join(received, '1.applied.json');
  const initial = await open(receiver);
  await interruptWrite(marker, async () => {
    await assert.rejects(initial.resume(), { code: 'sync_failed' });
  });
  await initial.close();
  assert.equal((await readJson(path.join(received, 'head.json'))).sequence, 1);
  assert.equal(await readJson(marker), null);
  assert.deepEqual((await receiver.state()).applied.map(item => item.transactionId), [first.transactionId]);

  const backup = await createConsumer(root, 'BACKUP');
  await (await open(backup)).resume();
  const backupMarker = path.join(receivedFromWriter(backup), '2.applied.json');
  await writeFile(marker, await readFile(backupMarker));
  const restarted = await open(receiver);
  const status = await restarted.resume();
  assert.deepEqual({
    sequence: (await readJson(path.join(received, 'head.json'))).sequence,
    applied: (await receiver.state()).applied.length,
    error: status.lastError?.code,
  }, { sequence: 1, applied: 1, error: 'corrupt_resource' });

  await unlink(marker);
  await restarted.resume();
  assert.equal((await receiver.state()).applied.length, 2);
  assert.equal(receiver.control.applyCalls, 2);
  assert.equal((await readJson(marker)).sequence, 1);
  assert.equal((await readJson(path.join(received, 'head.json'))).sequence, 2);

  const checkpoint = await readFile(marker);
  await unlink(marker);
  assert.equal((await restarted.resume()).quarantined, 1);
  await writeFile(marker, checkpoint);
  const recovered = await restarted.resume();
  assert.equal(recovered.quarantined, 0);
  assert.deepEqual(recovered.incomingPending, []);
  assert.equal(receiver.control.applyCalls, 2);
});
