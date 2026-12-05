import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { hashBytes, uuidV8 } from '../engine/service/identity.mjs';
import { readSync } from '../engine/service/projection.mjs';
import { openLedger } from '../engine/sync/limits.mjs';
import { openOrigin, publishPack, readHead, readOriginPack } from '../engine/sync/origin.mjs';
import { decodePack } from '../engine/sync/pack.mjs';
import { createPulse } from '../engine/sync/pulse.mjs';
import { listStaged, observeLocalChange, openSync, removeSyncRevision, stageTransaction } from '../engine/sync/store.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

test('401: a restored transaction stays staged and reported while independent edits publish across restarts', async t => {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const now = () => fixture.clock.now;
  const open = () => openSync({ ...fixture, now });
  const originPath = path.join(fixture.root, 'origin');
  await fs.mkdir(originPath);
  const origin = openOrigin({ ...open(), paths: { ...fixture.paths, origin: originPath } });
  const start = sync => createPulse({ sync, origin, ledger: openLedger(sync), now,
    setTimeout: () => null, clearTimeout: () => {} });
  const target = name => ({ kind: 'mind', path: 'user/' + name + '.txt' });
  let sync = open();
  let pulse = start(sync);
  const { change } = await observeLocalChange(sync, target('published'), { bytes: Buffer.from('original') });
  await pulse.changed([change.id]);
  origin.fault = 'after-head';
  assert.equal((await pulse.flush()).error, 'injected_crash');
  await pulse.close().done;

  const transactionId = uuidV8(['restored transaction']);
  const [peer] = await stageTransaction(sync, [{ target: target('peer'), bytes: Buffer.from('peer') }], { transactionId });
  const restored = { ...change, target: target('restored'), transactionId };
  const row = path.join(sync.paths.localDirectory, 'staging', 'changes', change.id + '.json');
  await fs.writeFile(row, JSON.stringify(restored));
  for (const sequence of [2, 3]) {
    sync = open();
    pulse = start(sync);
    const { change: independent } = await observeLocalChange(sync, target('independent-' + sequence), { bytes: Buffer.from(String(sequence)) });
    await pulse.resume();
    assert.equal((await pulse.flush()).published, true);
    assert.equal((await readHead(origin, sync.machine)).sequence, sequence);
    const pack = decodePack(await readOriginPack(origin, sync.machine, sequence));
    assert.deepEqual(pack.changes, [independent]);
    assert.deepEqual(new Set(await listStaged(sync)), new Set([restored, peer]));
    const status = await readSync({ sync });
    assert.equal(status.state, 'error');
    assert.equal(status.error.code, 'revision_conflict');
    assert.equal(status.pendingChanges, 2);
    await pulse.close().done;
  }
});

test('401: a conflict during live acknowledgment still acknowledges the independent group in the same pack', async t => {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const sync = openSync(fixture);
  const originPath = path.join(fixture.root, 'origin');
  await fs.mkdir(originPath);
  const origin = openOrigin({ ...sync, paths: { ...sync.paths, origin: originPath } });
  const pulse = createPulse({ sync, origin, ledger: openLedger(sync), now: sync.now,
    setTimeout: () => null, clearTimeout: () => {} });
  t.after(() => pulse.close().done);
  const stage = (name, at) => observeLocalChange(sync, { kind: 'mind', path: 'user/' + name }, { bytes: Buffer.from(name), at });
  const { change: first } = await stage('first', '2026-10-10T12:00:00.000Z');
  const { change: second } = await stage('second', '2026-10-10T12:00:01.000Z');
  const restored = { ...first, target: { kind: 'mind', path: 'user/restored' } };
  origin.publishPack = async bytes => {
    const published = await publishPack(origin, bytes);
    await fs.writeFile(path.join(sync.paths.localDirectory, 'staging', 'changes', first.id + '.json'), JSON.stringify(restored));
    return published;
  };
  await pulse.changed([first.id, second.id]);
  assert.equal((await pulse.flush()).published, true);
  const pack = decodePack(await readOriginPack(origin, sync.machine, 1));
  assert.deepEqual(pack.changes, [first, second]);
  assert.deepEqual(await listStaged(sync), [restored]);
  const archived = path.join(sync.paths.localDirectory, 'staging', 'acked', second.id + '.json');
  assert.deepEqual(JSON.parse(await fs.readFile(archived)), second);
  assert.equal((await readSync({ sync })).error.code, 'revision_conflict');
});

test('407: Windows denies an outside replacement while incoming removal hashes the revision', { skip: process.platform !== 'win32' }, async t => {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const file = path.join(fixture.root, 'reviewed');
  const draft = path.join(fixture.root, 'draft');
  const bytes = Buffer.from('reviewed revision');
  const prior = hashBytes(bytes);
  await fs.writeFile(file, bytes);
  await fs.writeFile(draft, 'outside revision');
  const createHash = crypto.createHash;
  let result;
  // Observe the sharing mode at the digest itself. A readable target on an
  // older runtime is sufficient to fail the check without changing its bytes.
  crypto.createHash = function (...args) {
    const hash = createHash(...args);
    const update = hash.update;
    hash.update = function (input, ...options) {
      if (Buffer.isBuffer(input) && input.equals(bytes) && result === undefined) {
        const child = `
          const fs = require('node:fs');
          const [file, draft] = process.argv.slice(1);
          let result = 'readable';
          try { fs.readFileSync(file); } catch (error) {
            if (!['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
            try { fs.renameSync(draft, file); result = 'replaced'; }
            catch (e) { result = e.code; }
          }
          process.stdout.write(result);`;
        result = execFileSync(process.execPath, ['-e', child, file, draft], { windowsHide: true, encoding: 'utf8', timeout: 10000 });
      }
      return update.call(this, input, ...options);
    };
    return hash;
  };
  syncBuiltinESMExports();
  try {
    assert.equal(await removeSyncRevision(openSync(fixture), file, prior), true);
  } finally {
    crypto.createHash = createHash;
    syncBuiltinESMExports();
  }
  assert.ok(['EBUSY', 'EPERM', 'EACCES'].includes(result), 'outside access at hash: ' + result);
  await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  assert.equal(await fs.readFile(draft, 'utf8'), 'outside revision');
  await fs.writeFile(file, bytes);
  execFileSync(process.execPath, ['-e', "require('node:fs').renameSync(process.argv[1], process.argv[2])", draft, file],
    { windowsHide: true, timeout: 10000 });
  assert.equal(await fs.readFile(file, 'utf8'), 'outside revision');
});
