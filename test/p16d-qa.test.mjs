import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readLocalChoice, writeLocalChoice } from '../engine/service/local-choice.mjs';
import { startInstall } from '../engine/service/local-install.mjs';
import { createStore } from '../engine/service/store.mjs';
import { stubAclRunner } from '../engine/service/security.mjs';
import { detectPrograms, installProgram } from '../engine/setup-programs.mjs';
import { engineWorld } from './setup-wizard-fixture.mjs';

// P16, QA round (codex-qa-a.md findings 2, 3 and 4). Nothing real is downloaded or run: a fake fetch, fake unpack and fake installer.

const sha = text => createHash('sha256').update(text).digest('hex');
async function folder(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-p16d-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

// ---- 2: a program is installed only when its own install step succeeded
function lyraOptions(root, runs) {
  const env = { LOCALAPPDATA: root, PATH: '' };
  const contents = 'fake archive bytes';
  return { env, tempRoot: root, sources: { lyra: { url: 'https://qa.invalid/archive', sums: 'https://qa.invalid/sums' } },
    fetchImpl: async url => new Response(url.pathname.endsWith('/sums') ? `${sha(contents)}  lyra-x64.zip\n` : contents),
    extract: async (_file, destination) => {
      await mkdir(path.join(destination, 'lib', 'cli', 'src'), { recursive: true });
      await writeFile(path.join(destination, 'lib', 'cli', 'src', 'main.js'), 'fake'); await writeFile(path.join(destination, 'node.exe'), 'fake');
    },
    run: async () => { runs.count += 1; return runs.codes[runs.count - 1] ?? 0; } };
}
const here = options => detectPrograms({ env: options.env, find: async () => null });

test('a failed `lyra install` leaves an unpacked folder that is not taken as installed; Retry in Settings and in the wizard run the step again', async t => {
  const root = await folder(t), runs = { count: 0, codes: [1, 1, 0] };
  const options = lyraOptions(root, runs);
  await assert.rejects(installProgram('lyra', options), error => error.kind === 'install');
  assert.equal(runs.count, 1);
  assert.equal((await here(options)).lyra, false, 'the folder is there, the install step did not finish');
  // The wizard's Retry: the leftover is replaced and the command runs again (it fails again here).
  await assert.rejects(installProgram('lyra', options), error => error.kind === 'install');
  assert.equal(runs.count, 2);
  assert.equal((await here(options)).lyra, false);
  // Settings' Retry: not found, so the whole job runs, and only now it finishes.
  let finished = 0;
  const owner = { env: options.env, programOptions: options };
  assert.equal(await startInstall(owner, 'lyra', { ollama: true, lyra: false }, async () => { finished += 1; }), true);
  assert.deepEqual([runs.count, finished], [3, 1]);
  assert.equal((await here(options)).lyra, true, 'found once its install step succeeded');
  await assert.rejects(stat(path.join(root, 'Programs', 'Lyra', '.onem1nd-install-pending')), { code: 'ENOENT' }, 'the marker is gone');
});

test('Settings: a failed `lyra install` is a failed row, never a finished one', async t => {
  const root = await folder(t), runs = { count: 0, codes: [1] };
  const options = lyraOptions(root, runs);
  const owner = { env: options.env, programOptions: options };
  let finished = 0;
  assert.equal(await startInstall(owner, 'lyra', { ollama: true, lyra: false }, async () => { finished += 1; }), false);
  assert.equal(finished, 0, 'Lyra is not turned on');
  assert.equal(owner.localInstalls.get('lyra').phase, 'failed');
});

test('a Lyra folder that is not ours (no marker) is never replaced', async t => {
  const root = await folder(t), runs = { count: 0, codes: [] };
  const options = lyraOptions(root, runs);
  await mkdir(path.join(root, 'Programs', 'Lyra'), { recursive: true });
  await writeFile(path.join(root, 'Programs', 'Lyra', 'theirs.txt'), 'kept');
  await assert.rejects(installProgram('lyra', options), error => error.kind === 'install' && /already in place/.test(error.message));
  assert.equal(await readFile(path.join(root, 'Programs', 'Lyra', 'theirs.txt'), 'utf8'), 'kept');
  assert.equal(runs.count, 0);
});

// ---- 3: ticked is not installed
async function settingsContext(t, world) {
  const root = await folder(t);
  const localDirectory = world.session.localDirectory();
  await mkdir(localDirectory, { recursive: true });
  const store = createStore({ root, mindPath: path.join(root, 'mind'), localDirectory, autoRecover: false });
  store.aclRunner = stubAclRunner();
  return { store, paths: { localDirectory, machine: 'TESTBOX' } };
}

test('setup stopped between the folder step and the programs step: Settings reads nothing as on; it reads what holds once setup has applied it', async t => {
  const world = await engineWorld(t, { sessionOptions: { serviceSetup: true, serviceDryRun: false, serviceStart: async () => ({ viewerUrl: 'http://127.0.0.1:9/gui/viewer' }),
    serviceRunner: async () => assert.fail('No login registration'), serviceQuery: async () => assert.fail('No login query') } });
  await world.session.answer({ mindPath: world.mindPath, lyra: true });
  const file = path.join(world.session.localDirectory(), 'additionals.json');
  const kept = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual([kept.status, kept.ollama, kept.lyra], ['recorded-only', true, true], 'what was ticked');
  const context = await settingsContext(t, world);
  assert.deepEqual(await readLocalChoice(context), { lyra: false, ollama: false }, 'ticked, not installed: off in Settings');
  // Settings turning one on holds from then on and keeps the installer's own fields.
  await writeLocalChoice(context, { lyra: false, ollama: true });
  const after = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual([after.status, after.knowledge.length > 0, after.share], ['applied', true, false]);
  assert.deepEqual(await readLocalChoice(context), { lyra: false, ollama: true });
});

test('an applied record is what holds: both on, or only what was installed', async t => {
  const world = await engineWorld(t);
  const context = await settingsContext(t, world);
  const file = path.join(context.paths.localDirectory, 'additionals.json');
  for (const [record, expected] of [[{ status: 'applied', lyra: true, ollama: true }, { lyra: true, ollama: true }], [{ status: 'applied', lyra: false, ollama: true }, { lyra: false, ollama: true }],
    [{ lyra: true, ollama: false }, { lyra: true, ollama: false }]]) {
    await writeFile(file, JSON.stringify({ format: 'onem1nd-additionals-v1', machine: 'TESTBOX', ...record }));
    assert.deepEqual(await readLocalChoice(context), expected);
  }
});

// ---- 4: a record that is not setup's is never written over
const BAD = {
  'a choice that is not a boolean': { format: 'onem1nd-additionals-v1', machine: 'TESTBOX', lyra: [], ollama: 'false' },
  'another computer': { format: 'onem1nd-additionals-v1', machine: 'ELSEWHERE', lyra: true, ollama: true },
  'another format': { format: 'something-else', machine: 'TESTBOX', lyra: true },
  'a machine that is not a name': { format: 'onem1nd-additionals-v1', machine: 7, lyra: true },
};

for (const [name, record] of Object.entries(BAD)) {
  test(`setup refuses a record with ${name}, in its own words, and leaves it byte for byte`, async t => {
    const world = await engineWorld(t);
    const file = path.join(world.session.localDirectory(), 'additionals.json');
    await mkdir(path.dirname(file), { recursive: true });
    const original = JSON.stringify(record);
    await writeFile(file, original);
    await assert.rejects(world.session.answer({ mindPath: world.mindPath }), error => error.name === 'SetupValidationError' && /Additionals/.test(error.message) && /left it as it is/.test(error.message));
    assert.equal(await readFile(file, 'utf8'), original);
  });
}

test('setup says so in Spanish too, and an unreadable record is left as it is', async t => {
  const world = await engineWorld(t, { sessionOptions: { language: 'es' } });
  const file = path.join(world.session.localDirectory(), 'additionals.json');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, '{ not json');
  await assert.rejects(world.session.answer({ mindPath: world.mindPath }), error => /Additionals/.test(error.message) && /lo dejó como estaba/.test(error.message));
  assert.equal(await readFile(file, 'utf8'), '{ not json');
});

test('setup replaces its own earlier record for this computer (the same format and machine, booleans)', async t => {
  const world = await engineWorld(t);
  const file = path.join(world.session.localDirectory(), 'additionals.json');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ format: 'onem1nd-additionals-v1', machine: 'testbox', status: 'applied', lyra: false, ollama: false }));
  await world.session.answer({ mindPath: world.mindPath, ollama: true });
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).status, 'recorded-only');
});

test('Settings refuses to change a record with a choice that is not a boolean, or another computer\'s, and leaves it byte for byte', async t => {
  const world = await engineWorld(t);
  const context = await settingsContext(t, world);
  const file = path.join(context.paths.localDirectory, 'additionals.json');
  for (const [name, record] of Object.entries(BAD)) {
    const original = JSON.stringify(record);
    await writeFile(file, original);
    let code = null;
    try { await writeLocalChoice(context, { lyra: false, ollama: true }); } catch (error) { code = error.code; }
    assert.ok(['corrupt_resource', 'machine_unavailable'].includes(code), `${name}: ${code}`);
    assert.equal(await readFile(file, 'utf8'), original, name);
  }
  await writeFile(file, JSON.stringify(BAD['a choice that is not a boolean']));
  await assert.rejects(writeLocalChoice(context, { lyra: true, ollama: true }), { code: 'corrupt_resource' });
});
