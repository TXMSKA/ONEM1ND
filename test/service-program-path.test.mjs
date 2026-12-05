import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { programOnPath, requireProgram } from '../engine/program-path.mjs';

// G2 (QA2-C finding 3): a `git.exe` in the person's folder never runs in place of Git. ONEM1ND starts Git, and finds the agent programs, by an
// absolute path from PATH only: an empty or relative PATH entry (the working folder) is skipped. Folders are under the test's temporary folder; the
// only real program started is the Git on PATH, read-only (`git version`, `git ls-files`), and only when the machine has one.
const windows = process.platform === 'win32';
const exe = name => (windows ? `${name}.exe` : name);
const temp = prefix => mkdtemp(path.join(os.tmpdir(), prefix));
const put = (file, text = 'not a program\n') => writeFile(file, text, { mode: 0o755 });
const joinPath = (...entries) => entries.join(windows ? ';' : ':');

test('a bare name is found on PATH only: empty, relative and drive-less entries are skipped, and none found is null', async () => {
  const good = await temp('g2-path-'), planted = await temp('g2-planted-');
  await put(path.join(good, exe('g2tool'))); await put(path.join(planted, exe('g2tool')));
  const cwd = process.cwd();
  try {
    process.chdir(planted);
    const relative = path.relative(planted, planted) || '.';
    assert.equal(programOnPath('g2tool', { PATH: joinPath('', relative, '.', ...(windows ? ['\\g2-nowhere'] : []), good) }), path.join(good, exe('g2tool')));
    assert.equal(programOnPath('g2tool', { PATH: joinPath('', '.', relative) }), null, 'the working folder is never searched');
    assert.throws(() => requireProgram('g2tool', { PATH: '.' }), { code: 'ENOENT' });
    assert.equal(programOnPath('sub\\g2tool', { PATH: good }), null, 'a name with a folder in it is not resolved');
  } finally { process.chdir(cwd); }
});

test('the PATH key is found whatever its case, a quoted entry counts, and on Windows .com comes before .exe as libuv has it', { skip: !windows && 'Windows only' }, async () => {
  const one = await temp('g2-path-'), two = await temp('g2-path-');
  await put(path.join(one, 'g2both.exe')); await put(path.join(two, 'g2both.com')); await put(path.join(two, 'g2both.exe'));
  assert.equal(programOnPath('g2both', { Path: `"${two}";${one}` }), path.join(two, 'g2both.com'));
  assert.equal(programOnPath('g2both.exe', { pAtH: `${two};${one}` }), path.join(two, 'g2both.exe'), 'a name with its extension is taken as it is');
  assert.equal(programOnPath(path.join(one, 'g2both.exe')), path.join(one, 'g2both.exe'), 'an absolute path stays');
});

test('ONEM1ND\'s Git in a folder that holds a git.exe is the Git on PATH: cluster-git reads, detection, and work-copy Git', { skip: !programOnPath('git') && 'no Git on this machine' }, async () => {
  const planted = await temp('g2-planted-git-');
  // Not a program at all: started in place of Git it could only fail.
  await put(path.join(planted, exe('git')));
  const saved = process.env.NoDefaultCurrentDirectoryInExePath;
  delete process.env.NoDefaultCurrentDirectoryInExePath;
  try {
    // A child environment with no PATH (a settings owner's sparse one) finds Git on ONEM1ND's own PATH, as libuv does.
    assert.equal(programOnPath('git', { SystemRoot: process.env.SystemRoot ?? '' }), programOnPath('git'));
    const { gitRead } = await import('../engine/service/cluster-git.mjs');
    assert.match(await gitRead(planted, ['version']), /^git version \d/);
    const { detectGit } = await import('../engine/service/git-setup.mjs');
    const found = await detectGit({ store: {}, paths: {} }, { fresh: true });
    assert.equal(found.installed, true);
    assert.ok(path.isAbsolute(found.command) && path.dirname(found.command).toLowerCase() !== planted.toLowerCase(), `an absolute Git from PATH: ${found.command}`);
    const { snapshot } = await import('../engine/service/work-copies.mjs');
    // A folder that is no repository answers "not a git repository" from Git; one inside a repository is listed. The planted file never answers.
    const outcome = await snapshot({ store: {}, paths: {} }, planted).then(() => 'listed', error => error.message);
    assert.ok(outcome === 'listed' || /not a git repository/i.test(outcome), outcome);
  } finally { if (saved !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = saved; }
});

test('no file of the engine starts Git by its bare name', async () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'engine');
  const files = (await readdir(root, { recursive: true })).filter(name => /\.(mjs|js)$/.test(name) && !/node_modules/.test(name));
  const bare = /\b(?:execFile|execFileSync|execFileAsync|spawn|spawnSync)\(\s*['"]git(?:\.exe)?['"]/;
  const found = [];
  for (const name of files) if (bare.test(await readFile(path.join(root, name), 'utf8'))) found.push(name);
  assert.deepEqual(found, []);
});
