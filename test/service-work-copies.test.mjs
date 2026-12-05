import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { access, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

// P20, frames 8-3, 8-4a, 8-4b, 8-5 and E:9.3: an agent's copy of its folder, the join of the copy at Accept, the conflict ask with a
// choice per file, and the copies a crash left. Everything runs on throwaway repositories under the test's own temporary folder; the
// only Git is the one on the machine, reading and writing those folders.
const copies = async () => ({ ...await import('../engine/service/work-copies.mjs'), ...await import('../engine/service/git-setup.mjs') });
const asks = () => import('../engine/service/asks.mjs');
const BUILDER = 'project:plants:builder', DESIGNER = 'project:plants:designer';

const NO_GLOBAL = process.platform === 'win32' ? 'NUL' : '/dev/null';
function git(directory, ...args) {
  const answer = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: directory, encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: NO_GLOBAL, GIT_CONFIG_NOSYSTEM: '1' } });
  assert.equal(answer.status, 0, `git ${args.join(' ')}: ${answer.stderr}`);
  return answer.stdout;
}
const put = async (root, relative, text) => { const file = path.join(root, ...relative.split('/')); await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, text); };
// A computer that converts line endings gives the copy the same endings as the folder, so what is compared is the words.
const read = async (root, relative) => readFile(path.join(root, ...relative.split('/')), 'utf8').then(text => text.replaceAll('\r\n', '\n'), () => null);
const exists = async file => access(file).then(() => true, () => false);

async function world(t, { files = {} } = {}) {
  const f = await makeCoreFixture();
  t.after(() => dispose(f));
  const folder = path.join(await realpath(f.root), 'plants');
  await mkdir(folder, { recursive: true });
  git(folder, 'init', '-q', '-b', 'main');
  const all = { 'src/app.js': 'const list = [];\n', 'src/home.css': 'body { color: green; }\n', 'README.md': '# Plants\n', 'plants.json': '[]\n', ...files };
  for (const [relative, text] of Object.entries(all)) await put(folder, relative, text);
  git(folder, 'add', '-A'); git(folder, 'commit', '-q', '-m', 'start');
  const base = { store: f.store, paths: f.paths, now: () => f.clock.now };
  return { f, folder, base, desktop: { ...base, principal: { audience: 'desktop', unitId: 'root:master' } } };
}

test('a copy is a Git worktree under <folder>\\.onem1nd\\<agent>-<n>, kept out of the folder\'s own status', async t => {
  const api = await copies(), w = await world(t);
  const builder = await api.createCopy(w.base, { unitId: BUILDER, folder: w.folder, label: 'Builder' });
  assert.equal(builder.name, 'builder-1');
  assert.equal(path.relative(w.folder, builder.path).replaceAll('\\', '/'), '.onem1nd/builder-1');
  assert.equal(await read(builder.path, 'src/app.js'), 'const list = [];\n');
  const designer = await api.createCopy(w.base, { unitId: DESIGNER, folder: w.folder, label: 'Designer' });
  assert.equal(designer.name, 'designer-1');
  assert.equal(git(w.folder, 'status', '--porcelain').trim(), '', 'the copies do not show as changes of the folder');
  assert.equal(git(w.folder, 'worktree', 'list', '--porcelain').split('worktree ').length - 1, 3);
  assert.equal((await api.activeCopyFor(w.base, BUILDER, w.folder)).id, builder.id);
  assert.equal(await api.activeCopyFor(w.base, BUILDER, path.join(w.folder, 'src')), null);
});

test('E:9.3: a copy that cannot be made says why, and the fallback is one writer: uncommitted changes, no repository, no Git', async t => {
  const api = await copies(), w = await world(t);
  await put(w.folder, 'src/app.js', 'const list = [1];\n');
  await assert.rejects(api.createCopy(w.base, { unitId: BUILDER, folder: w.folder }), { code: 'copy_unavailable', message: 'uncommitted' });
  git(w.folder, 'checkout', '--', 'src/app.js');
  const plain = path.join(path.dirname(w.folder), 'notes');
  await put(plain, 'a.md', 'x');
  await assert.rejects(api.createCopy(w.base, { unitId: BUILDER, folder: plain }), { code: 'copy_unavailable', message: 'not_repository' });
  const none = { ...w.base, gitSetup: { run: async () => ({ code: null, stdout: '', stderr: '', missing: true }) } };
  assert.equal((await api.detectGit(none, { fresh: true })).installed, false);
  assert.equal(await api.copyBlocker(none, w.folder), 'git_missing');
  assert.equal((await api.detectGit(w.base, { fresh: true })).installed, true, 'the computer has its own Git, and answers once the fake is not asked');
  git(w.folder, 'config', 'filter.lfs.smudge', 'cat');
  assert.equal(await api.copyBlocker(w.base, w.folder), 'filters', 'a repository with a filter of its own would run a program while a copy is written');
  git(w.folder, 'config', '--unset', 'filter.lfs.smudge');
  assert.equal(await api.copyBlocker(w.base, w.folder), null);
  assert.deepEqual(await api.listCopies(w.base), [], 'a refusal made nothing');
});

test('8-3: a clean join carries what the copy changed into the folder and leaves one line, "Joined N files"', async t => {
  const api = await copies(), w = await world(t);
  const copy = await api.createCopy(w.base, { unitId: BUILDER, folder: w.folder, label: 'Builder' });
  await put(copy.path, 'src/app.js', 'const list = ["basil"];\n');
  await put(copy.path, 'src/watering.js', 'export const water = () => 1;\n');
  await rm(path.join(copy.path, 'README.md'));
  const joined = await api.joinCopy(w.base, copy.id);
  assert.equal(joined.state, 'joined'); assert.equal(joined.files, 3);
  assert.equal(await read(w.folder, 'src/app.js'), 'const list = ["basil"];\n');
  assert.equal(await read(w.folder, 'src/watering.js'), 'export const water = () => 1;\n');
  assert.equal(await read(w.folder, 'README.md'), null, 'a file the agent deleted is deleted');
  const lines = (await api.readCopiesOf(w.base, BUILDER)).joins;
  assert.deepEqual(lines.map(item => [item.state, item.files]), [['joined', 3]]);
  // Joined again with nothing new: nothing goes across and no second line appears.
  assert.equal((await api.joinCopy(w.base, copy.id)).files, 0);
  assert.equal((await api.readCopiesOf(w.base, BUILDER)).joins.length, 1);
  assert.equal(await read(copy.path, 'src/app.js'), 'const list = ["basil"];\n', 'the copy goes on from where the folder is');
});

test('a join also brings what the other agent joined into the copy, for the files this copy did not touch', async t => {
  const api = await copies(), w = await world(t);
  const builder = await api.createCopy(w.base, { unitId: BUILDER, folder: w.folder, label: 'Builder' });
  const designer = await api.createCopy(w.base, { unitId: DESIGNER, folder: w.folder, label: 'Designer' });
  await put(builder.path, 'src/watering.js', 'export const water = () => 1;\n');
  await api.joinCopy(w.base, builder.id);
  assert.equal(await read(designer.path, 'src/watering.js'), null, 'the designer\'s copy does not hear of it before it joins');
  await put(designer.path, 'src/home.css', 'body { color: sand; }\n');
  const joined = await api.joinCopy(w.base, designer.id);
  assert.equal(joined.state, 'joined'); assert.equal(joined.files, 1);
  assert.equal(await read(designer.path, 'src/watering.js'), 'export const water = () => 1;\n');
  assert.equal(await read(w.folder, 'src/home.css'), 'body { color: sand; }\n');
});

test('8-4a: a file both changed, with different content, is not joined and nothing is written; the person decides per file', async t => {
  const api = await copies(), ask = await asks(), w = await world(t);
  const builder = await api.createCopy(w.base, { unitId: BUILDER, folder: w.folder, label: 'Builder' });
  const designer = await api.createCopy(w.base, { unitId: DESIGNER, folder: w.folder, label: 'Designer' });
  await put(builder.path, 'src/app.js', 'const list = ["builder"];\n');
  await put(designer.path, 'src/app.js', 'const list = ["designer"];\n');
  await put(designer.path, 'src/home.css', 'body { color: sand; }\n');
  assert.equal((await api.joinCopy(w.base, builder.id)).state, 'joined');
  const second = await api.joinCopy(w.base, designer.id);
  assert.equal(second.state, 'conflict'); assert.deepEqual(second.conflicts, ['src/app.js']);
  assert.equal(await read(w.folder, 'src/home.css'), 'body { color: green; }\n', 'Not joined: not even the file nobody else touched');
  assert.equal(await read(w.folder, 'src/app.js'), 'const list = ["builder"];\n');
  // The ask is in the designer's chat with one row, the file, and who changed it in the folder.
  const [card] = (await ask.loadAskItems(w.base)).filter(item => item.shape === 'conflict');
  assert.equal(card.unitId, DESIGNER); assert.equal(card.source, 'copy'); assert.equal(card.state, 'pending');
  assert.deepEqual(card.rows.map(row => [row.path, row.folderBy, row.choice]), [['src/app.js', BUILDER, null]]);
  assert.equal((await api.readCopiesOf(w.base, DESIGNER)).joins.at(-1).state, 'conflict');
  // Keep the designer's version of the file.
  const done = await ask.answerAsk(w.desktop, card.askId, { decision: 'keep', path: 'src/app.js', side: 'copy' });
  assert.equal(done.state, 'answered');
  assert.equal(await read(w.folder, 'src/app.js'), 'const list = ["designer"];\n');
  assert.equal(await read(w.folder, 'src/home.css'), 'body { color: sand; }\n', 'now the rest goes across too');
  const kept = path.join(w.base.paths.localDirectory, 'copies', 'kept');
  const keptFiles = (await readdir(kept, { recursive: true })).filter(name => name.endsWith('app.js'));
  assert.equal(keptFiles.length, 1, 'the version that was not kept is put aside, not dropped');
  assert.equal(await read(kept, keptFiles[0]), 'const list = ["builder"];\n');
  assert.deepEqual((await api.readCopiesOf(w.base, DESIGNER)).joins.at(-1).state, 'joined');
});

test('8-4a: keeping the folder\'s side leaves the folder as it is and puts the copy\'s version aside; the copy then agrees with the folder', async t => {
  const api = await copies(), ask = await asks(), w = await world(t);
  const builder = await api.createCopy(w.base, { unitId: BUILDER, folder: w.folder, label: 'Builder' });
  const designer = await api.createCopy(w.base, { unitId: DESIGNER, folder: w.folder, label: 'Designer' });
  await put(builder.path, 'src/app.js', 'const list = ["builder"];\n');
  await put(designer.path, 'src/app.js', 'const list = ["designer"];\n');
  await api.joinCopy(w.base, builder.id);
  await api.joinCopy(w.base, designer.id);
  const [card] = (await ask.loadAskItems(w.base)).filter(item => item.shape === 'conflict' && item.state === 'pending');
  await ask.answerAsk(w.desktop, card.askId, { decision: 'keep', path: 'src/app.js', side: 'folder' });
  assert.equal(await read(w.folder, 'src/app.js'), 'const list = ["builder"];\n');
  assert.equal(await read(designer.path, 'src/app.js'), 'const list = ["builder"];\n');
  const keptFiles = (await readdir(path.join(w.base.paths.localDirectory, 'copies', 'kept'), { recursive: true })).filter(name => name.endsWith('app.js'));
  assert.equal(keptFiles.length, 1);
});

test('8-4b: twelve files in conflict are twelve rows, each answered on its own; the join waits for the last', async t => {
  const api = await copies(), ask = await asks();
  const names = Array.from({ length: 12 }, (_, index) => `src/file-${String(index).padStart(2, '0')}.js`);
  const w = await world(t, { files: Object.fromEntries(names.map(name => [name, 'start\n'])) });
  const builder = await api.createCopy(w.base, { unitId: BUILDER, folder: w.folder, label: 'Builder' });
  const designer = await api.createCopy(w.base, { unitId: DESIGNER, folder: w.folder, label: 'Designer' });
  for (const name of names) { await put(builder.path, name, 'builder\n'); await put(designer.path, name, 'designer\n'); }
  await api.joinCopy(w.base, builder.id);
  assert.equal((await api.joinCopy(w.base, designer.id)).conflicts.length, 12);
  const [card] = (await ask.loadAskItems(w.base)).filter(item => item.shape === 'conflict' && item.state === 'pending');
  assert.equal(card.rows.length, 12);
  for (const [index, name] of names.entries()) {
    const view = await ask.answerAsk(w.desktop, card.askId, { decision: 'keep', path: name, side: index % 2 ? 'folder' : 'copy' });
    assert.equal(view.state, index === 11 ? 'answered' : 'pending', `after row ${index + 1}`);
  }
  assert.deepEqual(await Promise.all(names.slice(0, 4).map(name => read(w.folder, name))), ['designer\n', 'builder\n', 'designer\n', 'builder\n']);
  await assert.rejects(ask.answerAsk(w.desktop, card.askId, { decision: 'keep', path: names[0], side: 'copy' }), { code: 'ask_answered' });
});

test('the same change on both sides is not a conflict, and a file changed by only one side goes across in either direction', async t => {
  const api = await copies(), w = await world(t);
  const builder = await api.createCopy(w.base, { unitId: BUILDER, folder: w.folder, label: 'Builder' });
  const designer = await api.createCopy(w.base, { unitId: DESIGNER, folder: w.folder, label: 'Designer' });
  await put(builder.path, 'plants.json', '["mint"]\n'); await put(designer.path, 'plants.json', '["mint"]\n');
  await api.joinCopy(w.base, builder.id);
  const joined = await api.joinCopy(w.base, designer.id);
  assert.equal(joined.state, 'joined'); assert.equal(joined.files, 0);
});

test('Ask lead names the file to the lead; a group with none says so, and the card keeps waiting', async t => {
  const api = await copies(), ask = await asks(), w = await world(t);
  const builder = await api.createCopy(w.base, { unitId: BUILDER, folder: w.folder, label: 'Builder' });
  const designer = await api.createCopy(w.base, { unitId: DESIGNER, folder: w.folder, label: 'Designer' });
  await put(builder.path, 'src/app.js', 'b\n'); await put(designer.path, 'src/app.js', 'd\n');
  await api.joinCopy(w.base, builder.id); await api.joinCopy(w.base, designer.id);
  const [card] = (await ask.loadAskItems(w.base)).filter(item => item.shape === 'conflict' && item.state === 'pending');
  await assert.rejects(ask.answerAsk(w.desktop, card.askId, { decision: 'keep', path: 'src/app.js', side: 'lead' }), { code: 'no_lead' });
  assert.equal((await ask.loadAskItems(w.base)).find(item => item.askId === card.askId).state, 'pending');
});

test('a join never writes outside its folder: the copy\'s own path and the files above it are left alone', async t => {
  const api = await copies(), w = await world(t);
  const outside = path.join(path.dirname(w.folder), 'sentinel.txt');
  await writeFile(outside, 'untouched');
  const copy = await api.createCopy(w.base, { unitId: BUILDER, folder: w.folder, label: 'Builder' });
  await put(copy.path, 'src/new.js', '1\n');
  await api.joinCopy(w.base, copy.id);
  assert.equal(await readFile(outside, 'utf8'), 'untouched');
  assert.equal(await exists(path.join(w.folder, '.onem1nd', 'builder-1', 'src', 'new.js')), true, 'the copy stays where it was made');
  assert.equal(await exists(path.join(w.folder, '.onem1nd', '.onem1nd')), false);
  assert.equal(git(w.folder, 'status', '--porcelain').split('\n').filter(Boolean).every(line => !line.includes('.onem1nd')), true);
});

test('placeInCopy moves a launch into the agent\'s copy, and into nothing else', async t => {
  const api = await copies(), w = await world(t);
  const { directoryIdentity } = await import('../engine/service/cluster-git.mjs');
  const root = { realPath: w.folder, identity: await directoryIdentity(w.folder), gitCommonDir: path.join(w.folder, '.git') };
  const prepared = { cwd: w.folder, scope: Object.freeze({ launchCwd: w.folder, writeRoots: [root] }) };
  assert.equal(await api.placeInCopy(w.base, { unitId: BUILDER }, prepared), prepared, 'no copy, no change');
  const copy = await api.createCopy(w.base, { unitId: BUILDER, folder: w.folder, label: 'Builder' });
  const placed = await api.placeInCopy(w.base, { unitId: BUILDER }, prepared);
  assert.equal(placed.cwd, copy.path); assert.equal(placed.scope.copyId, copy.id); assert.equal(placed.scope.copyOf, w.folder);
  assert.deepEqual(placed.scope.writeRoots.map(item => item.realPath), [copy.path]);
  assert.equal(await api.placeInCopy(w.base, { unitId: DESIGNER }, prepared), prepared, 'another agent keeps the folder');
});

test('8-5: copies a crash left are listed once in one offer; Remove takes them away, Keep leaves them and is not asked again', async t => {
  const api = await copies(), ask = await asks(), w = await world(t);
  const builder = await api.createCopy(w.base, { unitId: BUILDER, folder: w.folder, label: 'Builder' });
  const designer = await api.createCopy(w.base, { unitId: DESIGNER, folder: w.folder, label: 'Designer' });
  await put(builder.path, 'src/unjoined.js', 'work in progress\n');
  // A clean close leaves no marker, so nothing was left behind; a run that ended without one did.
  await api.markRunning(w.base);
  await api.markCleanClose(w.base);
  assert.equal(await api.crashedBefore(w.base), false);
  await api.markRunning(w.base);
  assert.equal(await api.crashedBefore(w.base), true);
  const [offer, ...more] = await api.offerLeftovers(w.base);
  assert.equal(more.length, 0, 'one card for the folder');
  assert.deepEqual(offer.copies.map(item => item.name).sort(), ['builder-1', 'designer-1']);
  assert.deepEqual([offer.shape, offer.offer, offer.state], ['offer', 'copies', 'pending']);
  assert.equal((await api.offerLeftovers(w.base)).length, 1);
  assert.equal((await ask.loadAskItems(w.base)).filter(item => item.offer === 'copies').length, 1, 'the same crash makes the same card');
  const removed = await ask.answerAsk(w.desktop, offer.id, { decision: 'remove' });
  assert.equal(removed.state, 'answered');
  assert.equal(await exists(builder.path), false); assert.equal(await exists(designer.path), false);
  assert.equal(git(w.folder, 'worktree', 'list', '--porcelain').split('worktree ').length - 1, 1);
  assert.equal(git(w.folder, 'branch', '--list', 'onem1nd/*').trim(), '', 'the branches of the copies went too');
  assert.equal(await exists(w.folder), true);
  const keptRemoved = (await readdir(path.join(w.base.paths.localDirectory, 'copies', 'kept'), { recursive: true })).filter(name => name.endsWith('unjoined.js'));
  assert.equal(keptRemoved.length, 1, 'what the agent had not joined is put aside before its copy goes');
  assert.deepEqual((await api.listCopies(w.base)).map(item => item.state), ['removed', 'removed']);
});

test('8-5: Keep leaves the copies and they are not offered again; a copy in use is never offered', async t => {
  const api = await copies(), ask = await asks(), w = await world(t);
  const builder = await api.createCopy(w.base, { unitId: BUILDER, folder: w.folder, label: 'Builder' });
  await api.createCopy(w.base, { unitId: DESIGNER, folder: w.folder, label: 'Designer' });
  assert.deepEqual((await api.leftoverCopies(w.base, { live: [builder.id] })).map(item => item.name), ['designer-1']);
  const [offer] = await api.offerLeftovers(w.base);
  assert.equal((await ask.answerAsk(w.desktop, offer.id, { decision: 'keep' })).state, 'answered');
  assert.equal(await exists(builder.path), true);
  assert.deepEqual(await api.leftoverCopies(w.base), []);
  assert.deepEqual(await api.offerLeftovers(w.base), []);
  await assert.rejects(ask.answerAsk(w.desktop, offer.id, { decision: 'remove' }), { code: 'ask_answered' });
});

test('a session scope in a copy stands for its linked folder only for a path under <folder>\.onem1nd, never the folder or another place', async () => {
  const api = await copies();
  const folder = path.resolve('C:/plants'), scope = { copyId: 'c1', copyOf: folder };
  assert.equal(api.isCopyRoot(scope, folder, { realPath: path.join(folder, '.onem1nd', 'builder-1') }), true);
  assert.equal(api.isCopyRoot(scope, folder, { realPath: path.join(folder, '.onem1nd') }), false, 'the home of the copies is not a copy');
  assert.equal(api.isCopyRoot(scope, folder, { realPath: folder }), false);
  assert.equal(api.isCopyRoot(scope, folder, { realPath: path.resolve('C:/plants-2/.onem1nd/builder-1') }), false, 'another folder with a similar name');
  assert.equal(api.isCopyRoot(scope, folder, { realPath: path.resolve('C:/elsewhere') }), false);
  assert.equal(api.isCopyRoot({ copyId: 'c1', copyOf: path.resolve('C:/other') }, folder, { realPath: path.join(folder, '.onem1nd', 'builder-1') }), false, 'the copy of another folder');
  assert.equal(api.isCopyRoot({}, folder, { realPath: path.join(folder, '.onem1nd', 'builder-1') }), false, 'a session that is not in a copy');
});

test('a conflict that still waits is one card: the next join of the same copy does not ask again', async t => {
  const api = await copies(), ask = await asks(), w = await world(t);
  const builder = await api.createCopy(w.base, { unitId: BUILDER, folder: w.folder, label: 'Builder' });
  const designer = await api.createCopy(w.base, { unitId: DESIGNER, folder: w.folder, label: 'Designer' });
  await put(builder.path, 'src/app.js', 'b\n'); await put(designer.path, 'src/app.js', 'd\n');
  await api.joinCopy(w.base, builder.id);
  const first = await api.joinCopy(w.base, designer.id), second = await api.joinCopy(w.base, designer.id);
  assert.equal(first.state, 'conflict'); assert.equal(second.state, 'conflict');
  assert.equal(second.askId, first.askId);
  assert.equal((await ask.loadAskItems(w.base)).filter(item => item.shape === 'conflict' && item.state === 'pending').length, 1);
});
