import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { dispose, makeCoreFixture } from './core-fixture.mjs';
import { activeCopyFor, joinForUnit, leftoverCopies, offerLeftovers, placeInCopy, readCopy, removeCopy } from '../engine/service/work-copies.mjs';
import { admitStart, claimWrite } from '../engine/service/write-queue.mjs';
import { parseUnitId, unitStatePath } from '../engine/service/identity.mjs';

// G2 (QA2-C finding 2): a copy whose folder is gone (the person deleted `<folder>\.onem1nd\designer-1`, or a cleaning tool did) is not active.
// Its agent goes through the queue like any writer of the folder, the 8-5 offer lists it as gone, and Remove clears its record without asking
// Git. Git here is a stub that counts its calls and never starts a program; every folder is under the test's temporary folder.
const BUILDER = 'root:builder', DESIGNER = 'root:designer';
const hash = value => createHash('sha256').update(value).digest('hex');

async function world(t, { copyThere = false } = {}) {
  const f = await makeCoreFixture();
  t.after(() => dispose(f));
  const folder = path.join(f.root, 'plants');
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, 'plant.txt'), 'folder work');
  const copyPath = path.join(folder, '.onem1nd', 'designer-1');
  if (copyThere) await mkdir(copyPath, { recursive: true });
  const id = randomUUID();
  const record = { format: 'onem1nd-work-copy-v1', id, unitId: DESIGNER, folder, folderKey: folder.toLowerCase(), path: copyPath, name: 'designer-1',
    slug: 'designer', branch: 'onem1nd/designer-1', baseCommit: 'fixture-base', createdAt: '2026-12-04T12:00:00.000Z', state: 'active', kept: false,
    copyBase: { 'plant.txt': hash('base') }, mainBase: { 'plant.txt': hash('base') } };
  const copies = path.join(f.paths.localDirectory, 'copies');
  await mkdir(copies, { recursive: true });
  await writeFile(path.join(copies, `${id}.json`), JSON.stringify(record));
  for (const unit of [BUILDER, DESIGNER]) {
    const state = path.join(f.paths.mind, unitStatePath(parseUnitId(unit)));
    await mkdir(path.dirname(state), { recursive: true });
    await writeFile(state, `unit-id: ${unit}\nfolders: ${JSON.stringify([folder])}\n\nFixture\n`);
  }
  const gitCalls = [];
  const context = { store: f.store, paths: f.paths, now: () => f.clock.now,
    gitSetup: { run: async file => (file === 'winget' ? { code: null, stdout: '', stderr: '', missing: true } : { code: 0, stdout: 'git version 2.55.0\n', stderr: '' }) },
    // Work-copy Git and the repository read both answer "no": nothing is a repository here, and nothing runs.
    workCopies: { git: async (command, args, options) => { gitCalls.push(args.filter(arg => !arg.startsWith('-') && !arg.includes('=')).slice(0, 2).join(' ')); return { code: 128, stdout: '', stderr: 'fatal: stub' }; } },
    gitRunner: async () => ({ code: 128, stdout: '', stderr: 'fatal: stub' }) };
  return { f, context, record, folder, gitCalls };
}

test('a copy whose folder is gone is not active: its agent waits for the folder another agent holds, and its start never lands in that folder', async t => {
  const { context, record, folder } = await world(t);
  assert.equal(await activeCopyFor(context, DESIGNER, folder), null);
  claimWrite(context, folder, BUILDER);
  const decision = await admitStart(context, DESIGNER, { cancelled: async () => true });
  assert.deepEqual(decision, { cancelled: true }, 'the start waited in the queue (and was called off here)');
  const prepared = { cwd: folder, scope: Object.freeze({ writeRoots: [{ realPath: folder }] }) };
  assert.equal(await placeInCopy(context, { unitId: DESIGNER }, prepared), prepared, 'no copy to place the launch in');
  assert.equal((await readCopy(context, record.id)).state, 'active', 'the record is only cleared by Remove');
});

test('a copy whose folder is there is still active, and its agent skips the queue', async t => {
  const { context, record, folder } = await world(t, { copyThere: true });
  assert.equal((await activeCopyFor(context, DESIGNER, folder))?.id, record.id);
  claimWrite(context, folder, BUILDER);
  assert.deepEqual(await admitStart(context, DESIGNER, { cancelled: async () => true }), { hold: false, folder, copy: true });
});

test('8-5: a copy whose folder is gone is offered as gone, and Remove clears its record without asking Git and without touching the folder', async t => {
  const { context, record, folder, gitCalls } = await world(t);
  const left = await leftoverCopies(context);
  assert.deepEqual(left.map(item => [item.id, item.gone]), [[record.id, true]]);
  const [offer, ...more] = await offerLeftovers(context);
  assert.equal(more.length, 0);
  assert.deepEqual(offer.copies.map(item => [item.id, item.gone]), [[record.id, true]]);
  // Nothing to join for a turn's end either: no Git, no failure line.
  assert.deepEqual(await joinForUnit(context, DESIGNER), []);
  const removed = await removeCopy(context, record.id);
  assert.deepEqual([removed.state, removed.folderGone], ['removed', true]);
  assert.deepEqual(gitCalls, [], 'Git is never asked');
  assert.equal((await readCopy(context, record.id)).state, 'removed');
  assert.equal(await activeCopyFor(context, DESIGNER, folder), null);
  assert.deepEqual(await leftoverCopies(context), [], 'not offered again');
  assert.equal(await readFile(path.join(folder, 'plant.txt'), 'utf8'), 'folder work', 'the folder is as it was');
});

test('Remove of a copy whose folder is there still puts its work aside first: with Git failing it refuses and keeps the copy', async t => {
  const { context, record, gitCalls } = await world(t, { copyThere: true });
  await assert.rejects(removeCopy(context, record.id), { code: 'copy_not_saved' });
  assert.ok(gitCalls.length > 0, 'the copy that is there is read through Git');
  assert.equal((await readCopy(context, record.id)).state, 'active');
});
