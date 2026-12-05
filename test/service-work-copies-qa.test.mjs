import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { access, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

// P20 QA round: Remove puts aside every file of the copy that is not in the folder, a copy is taken by a start or taken away by Remove and never
// both, and a choice on a conflict never overwrites a file edited after the card. Real Git on throwaway repositories under TEMP.
const copies = () => import('../engine/service/work-copies.mjs');
const asks = () => import('../engine/service/asks.mjs');
const BUILDER = 'project:plants:builder', DESIGNER = 'project:plants:designer';
const NO_GLOBAL = process.platform === 'win32' ? 'NUL' : '/dev/null';
const git = (directory, ...args) => {
  const answer = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: directory, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: NO_GLOBAL, GIT_CONFIG_NOSYSTEM: '1' } });
  assert.equal(answer.status, 0, answer.stderr);
};
const read = async file => readFile(file, 'utf8').then(text => text.replaceAll('\r\n', '\n'), () => null);
const exists = file => access(file).then(() => true, () => false);

async function world(t) {
  const f = await makeCoreFixture();
  t.after(() => dispose(f));
  const folder = path.join(await realpath(f.root), 'plants');
  await mkdir(folder, { recursive: true });
  git(folder, 'init', '-q', '-b', 'main');
  await writeFile(path.join(folder, 'a.js'), 'start\n'); await writeFile(path.join(folder, 'b.js'), 'start\n');
  git(folder, 'add', '-A'); git(folder, 'commit', '-q', '-m', 'start');
  const base = { store: f.store, paths: f.paths, now: () => f.clock.now };
  return { f, folder, base, desktop: { ...base, principal: { audience: 'desktop', unitId: 'root:master' } } };
}

const keptFiles = async (base, id) => (await readdir(path.join(base.paths.localDirectory, 'copies', 'kept', id), { recursive: true }).catch(() => [])).filter(name => /\.js$/.test(name));

test('Remove puts aside the copy\'s version of a file both sides changed, and what it changed and never joined', async t => {
  const api = await copies(), w = await world(t);
  const builder = await api.createCopy(w.base, { unitId: BUILDER, folder: w.folder, label: 'Builder' });
  const designer = await api.createCopy(w.base, { unitId: DESIGNER, folder: w.folder, label: 'Designer' });
  await writeFile(path.join(builder.path, 'a.js'), 'builder\n'); await writeFile(path.join(designer.path, 'a.js'), 'designer\n');
  await writeFile(path.join(designer.path, 'b.js'), 'designer b\n');
  await api.joinCopy(w.base, builder.id);
  await writeFile(path.join(designer.path, 'new.js'), 'only here\n');
  await api.removeCopy(w.base, designer.id);
  assert.equal(await exists(designer.path), false);
  const kept = path.join(w.base.paths.localDirectory, 'copies', 'kept', designer.id, 'removed');
  assert.equal(await read(path.join(kept, 'a.js')), 'designer\n', 'the conflicting file is kept');
  assert.equal(await read(path.join(kept, 'b.js')), 'designer b\n');
  assert.equal(await read(path.join(kept, 'new.js')), 'only here\n');
  assert.equal(await read(path.join(w.folder, 'a.js')), 'builder\n', 'the folder is not touched');
});

test('a copy a start selected is not removed, and a copy being removed is not selected', async t => {
  const api = await copies(), w = await world(t);
  const { directoryIdentity } = await import('../engine/service/cluster-git.mjs');
  const root = { realPath: w.folder, identity: await directoryIdentity(w.folder), gitCommonDir: path.join(w.folder, '.git') };
  const prepared = { cwd: w.folder, scope: Object.freeze({ launchCwd: w.folder, writeRoots: [root] }) };
  const copy = await api.createCopy(w.base, { unitId: BUILDER, folder: w.folder, label: 'Builder' });
  const placed = await api.placeInCopy(w.base, { unitId: BUILDER }, prepared);
  assert.equal(placed.scope.copyId, copy.id);
  await assert.rejects(api.removeCopy(w.base, copy.id), { code: 'copy_in_use' });
  assert.equal(await exists(copy.path), true, 'the copy the start selected is still there');
  // The other order: the removal began first, so the copy is hidden from a start at once.
  const other = await api.createCopy(w.base, { unitId: DESIGNER, folder: w.folder, label: 'Designer' });
  let during = null;
  const hold = { ...w.base, workCopies: { git: async (command, args, options) => {
    if (args.includes('ls-files') && during === null) during = await api.placeInCopy(w.base, { unitId: DESIGNER }, prepared);
    const { spawnSync: run } = await import('node:child_process');
    const answer = run(command, args, { cwd: options.cwd, encoding: 'utf8' });
    return { code: answer.status, stdout: answer.stdout, stderr: answer.stderr };
  } } };
  await api.removeCopy(hold, other.id);
  assert.equal(during.scope.copyId, undefined, 'a launch during the removal does not get the copy');
  assert.equal(await api.activeCopyFor(w.base, DESIGNER, w.folder), null);
});

test('a choice on a conflict does not overwrite a file edited after the card; it is asked again and nothing is written', async t => {
  const api = await copies(), ask = await asks(), w = await world(t);
  const builder = await api.createCopy(w.base, { unitId: BUILDER, folder: w.folder, label: 'Builder' });
  const designer = await api.createCopy(w.base, { unitId: DESIGNER, folder: w.folder, label: 'Designer' });
  await writeFile(path.join(builder.path, 'a.js'), 'builder\n'); await writeFile(path.join(designer.path, 'a.js'), 'designer\n');
  await api.joinCopy(w.base, builder.id);
  assert.equal((await api.joinCopy(w.base, designer.id)).state, 'conflict');
  const [card] = (await ask.loadAskItems(w.base)).filter(item => item.shape === 'conflict' && item.state === 'pending');
  // Someone edits the folder's file after the card was drawn.
  await writeFile(path.join(w.folder, 'a.js'), 'edited by the person\n');
  const view = await ask.answerAsk(w.desktop, card.askId, { decision: 'keep', path: 'a.js', side: 'copy' });
  assert.equal(view.state, 'pending', 'the card asks again');
  assert.equal(await read(path.join(w.folder, 'a.js')), 'edited by the person\n', 'the edit is not overwritten');
  const [again] = (await ask.loadAskItems(w.base)).filter(item => item.askId === card.askId);
  assert.deepEqual(again.rows.map(row => [row.path, row.choice]), [['a.js', null]]);
  assert.notEqual(again.rows[0].folderHash, card.rows[0].folderHash, 'the new card is built on the new file');
  assert.deepEqual(await keptFiles(w.base, card.joinId), [], 'nothing was put aside either: nothing was decided');
  // Answered on the new card, it goes through.
  assert.equal((await ask.answerAsk(w.desktop, card.askId, { decision: 'keep', path: 'a.js', side: 'copy' })).state, 'answered');
  assert.equal(await read(path.join(w.folder, 'a.js')), 'designer\n');
  assert.equal((await keptFiles(w.base, card.joinId)).length, 1, 'the version not kept is put aside');
});
