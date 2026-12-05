import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { OLLAMA_ARGUMENTS, PROGRAM_SOURCES, detectPrograms, expectedSum, extractZip, installProgram } from '../engine/setup-programs.mjs';
import { connectWizard, engineWorld, fire, submit } from './setup-wizard-fixture.mjs';

// Lyra and Ollama in the installer (boards 1-4g and 1-4h). Every test uses a fake download server on the loopback address and a fake
// installer that only records that it was asked to run: nothing is downloaded from, or run for, a real source.

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const OLLAMA_BODY = Buffer.alloc(5_000_000, 7), LYRA_BODY = Buffer.alloc(2_000_000, 9);

// The fake server: /ollama/* and /lyra/*. `mode` per program: 'good', 'bad-sum' (a checksum that does not match), 'missing-sum', 'down'
// (500), 'redirect-plain' (a redirect to a plain-http address that is not the loopback), 'short' (fewer bytes than announced).
// `hold` pauses the body of a download after its first half until `release()` is called.
async function fakeServer(context) {
  const state = { mode: { ollama: 'good', lyra: 'good' }, hits: [], hold: null, release: null };
  const bodies = { ollama: ['OllamaSetup.exe', OLLAMA_BODY], lyra: ['lyra-x64.zip', LYRA_BODY] };
  const server = http.createServer(async (request, response) => {
    const [, program, name] = /^\/(ollama|lyra)\/(.+)$/.exec(request.url) ?? [];
    state.hits.push(request.url);
    if (!program) { response.writeHead(404).end(); return; }
    const [file, body] = bodies[program], mode = state.mode[program];
    if (mode === 'down') { response.writeHead(500).end('down'); return; }
    if (mode === 'redirect-plain') { response.writeHead(302, { Location: 'http://example.invalid/file' }).end(); return; }
    if (name === 'sums') {
      if (mode === 'missing-sum') { response.writeHead(200).end(`${'a'.repeat(64)}  ./other.bin\n`); return; }
      const sum = mode === 'bad-sum' ? '0'.repeat(64) : sha(body);
      // Ollama's file reads "<sha>  ./OllamaSetup.exe"; Lyra's reads "<sha> *lyra-x64.zip" or "<sha>  lyra-x64.zip".
      response.writeHead(200).end(program === 'ollama' ? `${sum}  ./${file}\n` : `${sum}  ${file}\n`);
      return;
    }
    if (name === 'file') {
      if (mode === 'redirect-sums') { response.writeHead(302, { Location: `/${program}/file2` }).end(); return; }
      response.writeHead(200, { 'Content-Length': mode === 'short' ? body.length + 10 : body.length });
      const half = Math.floor(body.length / 2);
      response.write(body.subarray(0, half));
      if (state.hold === program) await new Promise(resolve => { state.release = resolve; });
      response.end(body.subarray(half));
      return;
    }
    if (name === 'file2') { response.writeHead(200, { 'Content-Length': body.length }).end(body); return; }
    response.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  context.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); }));
  const origin = `http://127.0.0.1:${server.address().port}`;
  state.sources = { ollama: { url: `${origin}/ollama/file`, sums: `${origin}/ollama/sums` }, lyra: { url: `${origin}/lyra/file`, sums: `${origin}/lyra/sums` } };
  return state;
}

// The session, with the fake installers: `runs` records what was asked to run and what the file looked like at that moment.
async function programsWorld(context, { language = 'en', here = {}, fail = {}, server } = {}) {
  const runs = [];
  const world = await engineWorld(context, { sessionOptions: { language, serviceSetup: true, serviceDryRun: false,
    serviceStart: async () => ({ viewerUrl: 'http://127.0.0.1:9/gui/viewer' }), serviceRunner: async () => assert.fail('No login registration'), serviceQuery: async () => assert.fail('No login query') } });
  const localAppData = path.join(world.root, 'localappdata'), tempRoot = path.join(world.root, 'downloads');
  await mkdir(tempRoot, { recursive: true });
  world.session.env = { ...world.session.env, PATH: '', LOCALAPPDATA: localAppData };
  world.session.programOptions = {
    detect: async () => ({ ollama: here.ollama === true, lyra: here.lyra === true }), sources: server.sources, tempRoot, idleMs: 5000,
    // Writes the files an unpacked Lyra has, so the install can go on to the run.
    extract: async (file, destination) => { runs.push({ extract: path.basename(file), size: (await stat(file)).size }); await mkdir(path.join(destination, 'lib', 'cli', 'src'), { recursive: true });
      await writeFile(path.join(destination, 'node.exe'), 'fake'); await writeFile(path.join(destination, 'lib', 'cli', 'src', 'main.js'), '//'); },
    run: async (file, args) => {
      const entry = { file: path.basename(file), args };
      if (/Setup\.exe$/i.test(file)) entry.sha = sha(await readFile(file));
      runs.push(entry);
      const program = /Setup\.exe$/i.test(file) ? 'ollama' : 'lyra';
      return fail[program] ? 1 : 0;
    },
  };
  return { ...world, runs, localAppData, tempRoot, server };
}
const record = world => readFile(path.join(world.session.localDirectory(), 'additionals.json'), 'utf8').then(JSON.parse);
const begin = async (world, choice) => { await world.session.answer({ mindPath: world.mindPath, ...choice }); await world.session.answer({ confirm: true }); };
const rows = step => step.progress.map(row => `${row.id}:${row.state}`);
const waitFor = async (check, ms = 5000) => { for (let waited = 0; waited < ms; waited += 20) { const value = await check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 20)); } assert.fail('timed out'); };

test('nothing ticked: no step, nothing downloaded, the record says nothing was chosen', async context => {
  const server = await fakeServer(context), world = await programsWorld(context, { server });
  await begin(world, { lyra: false, ollama: false });
  assert.deepEqual(rows(await world.session.getStep()), ['folder:todo', 'registration:todo', 'start:todo', 'open:todo']);
  assert.equal((await world.session.install()).completed, true);
  assert.deepEqual(server.hits, []);
  assert.deepEqual(world.runs, []);
  const kept = await record(world);
  assert.deepEqual([kept.status, kept.ollama, kept.lyra, kept.programs], ['applied', false, false, { ollama: 'not-chosen', lyra: 'not-chosen' }]);
  assert.deepEqual(rows(await world.session.getStep()), ['folder:done', 'registration:done', 'start:done', 'open:done']);
});

test('already on this computer: no step, no download, no installer, the record says both are on', async context => {
  const server = await fakeServer(context), world = await programsWorld(context, { server, here: { ollama: true, lyra: true } });
  await begin(world, { lyra: true });
  assert.equal((await world.session.getStep()).progress.some(row => row.id === 'programs'), false);
  assert.equal((await world.session.install()).completed, true);
  assert.deepEqual(server.hits, []);
  assert.deepEqual(world.runs, []);
  const kept = await record(world);
  assert.deepEqual([kept.ollama, kept.lyra, kept.programs], [true, true, { ollama: 'present', lyra: 'present' }]);
});

test('Ollama alone: the step is named for Ollama, shows the download in whole megabytes, runs the silent installer on the checked file, and turns Ollama on', async context => {
  const server = await fakeServer(context), world = await programsWorld(context, { server });
  server.hold = 'ollama';
  await begin(world, { ollama: true });
  const planned = await world.session.getStep();
  assert.deepEqual(rows(planned), ['folder:todo', 'registration:todo', 'start:todo', 'programs:todo', 'open:todo']);
  assert.equal(planned.progress[3].label, 'Installing Ollama');
  const installing = world.session.install();
  const midway = await waitFor(async () => { const step = await world.session.getStep(); return step.progress[3].sync?.done >= 2_500_000 ? step : null; });
  assert.deepEqual(rows(midway), ['folder:done', 'registration:done', 'start:done', 'programs:busy', 'open:todo']);
  assert.equal(midway.progress[3].sync.detail, 'Downloading Ollama: 2 of 5 MB.');
  assert.equal(midway.progress[3].sync.total, 5_000_000);
  assert.equal(world.runs.length, 0, 'nothing runs before the whole file has arrived');
  server.release();
  assert.equal((await installing).completed, true);
  assert.deepEqual(world.runs, [{ file: 'OllamaSetup.exe', args: [...OLLAMA_ARGUMENTS], sha: sha(OLLAMA_BODY) }]);
  assert.deepEqual(OLLAMA_ARGUMENTS, ['/VERYSILENT', '/NORESTART', '/SUPPRESSMSGBOXES']);
  assert.deepEqual(await readdir(world.tempRoot), [], 'the download is removed after the run');
  const kept = await record(world);
  assert.deepEqual([kept.status, kept.ollama, kept.lyra, kept.programs], ['applied', true, false, { ollama: 'installed', lyra: 'not-chosen' }]);
  assert.deepEqual(rows(await world.session.getStep()), ['folder:done', 'registration:done', 'start:done', 'programs:done', 'open:done']);
});

test('Lyra with Ollama already here: the step is named for Lyra, the console zip is unpacked and `lyra install` runs; both are on', async context => {
  const server = await fakeServer(context), world = await programsWorld(context, { server, here: { ollama: true } });
  await begin(world, { lyra: true });
  assert.equal((await world.session.getStep()).progress[3].label, 'Installing Lyra');
  assert.equal((await world.session.install()).completed, true);
  assert.deepEqual(server.hits.filter(hit => !hit.startsWith('/lyra/')), [], 'Ollama is not downloaded');
  assert.deepEqual(world.runs.map(run => run.extract ?? run.file), ['lyra-x64.zip', 'node.exe']);
  assert.equal(world.runs[0].size, LYRA_BODY.length);
  const folder = path.join(world.localAppData, 'Programs', 'Lyra');
  assert.deepEqual(world.runs[1].args, [path.join(folder, 'lib', 'cli', 'src', 'main.js'), 'install']);
  await access(path.join(folder, 'node.exe'));
  const kept = await record(world);
  assert.deepEqual([kept.ollama, kept.lyra, kept.programs], [true, true, { ollama: 'present', lyra: 'installed' }]);
});

test('Lyra and Ollama, neither here: one step for both, Ollama first, each with its own sentence, both on', async context => {
  const server = await fakeServer(context), world = await programsWorld(context, { server });
  server.hold = 'lyra';
  await begin(world, { lyra: true });
  assert.equal((await world.session.getStep()).progress[3].label, 'Installing Lyra and Ollama');
  const installing = world.session.install();
  const midway = await waitFor(async () => { const step = await world.session.getStep(); return step.progress[3].sync?.detail?.startsWith('Downloading Lyra') && step.progress[3].sync.done >= 1_000_000 ? step : null; });
  assert.equal(midway.progress[3].sync.detail, 'Downloading Lyra: 1 of 2 MB.');
  assert.deepEqual(world.runs.map(run => run.file ?? run.extract), ['OllamaSetup.exe'], 'Ollama was installed before Lyra was fetched');
  server.release();
  assert.equal((await installing).completed, true);
  assert.deepEqual(world.runs.map(run => run.file ?? run.extract), ['OllamaSetup.exe', 'lyra-x64.zip', 'node.exe']);
  const kept = await record(world);
  assert.deepEqual([kept.ollama, kept.lyra, kept.programs], [true, true, { ollama: 'installed', lyra: 'installed' }]);
});

test('while the downloaded installer runs the bar is full and the sentence says Installing (English and Spanish)', async context => {
  for (const [language, words] of [['en', 'Installing Ollama.'], ['es', 'Instalando Ollama.']]) {
    const server = await fakeServer(context), world = await programsWorld(context, { server, language });
    let step = null;
    world.session.programOptions.run = async () => { step = await world.session.getStep(); return 0; };
    await begin(world, { ollama: true });
    await world.session.install();
    assert.equal(step.progress[3].sync.detail, words);
    assert.deepEqual([step.progress[3].sync.done, step.progress[3].sync.total, step.progress[3].state], [1, 1, 'busy']);
  }
});

test('a file that does not match its published checksum is refused: nothing runs, the step fails, ONEM1ND stays installed', async context => {
  const server = await fakeServer(context), world = await programsWorld(context, { server });
  server.mode.ollama = 'bad-sum';
  await begin(world, { ollama: true });
  const result = await world.session.install();
  assert.notEqual(result.completed, true);
  assert.deepEqual(world.runs, []);
  const step = await world.session.getStep();
  assert.deepEqual(rows(step), ['folder:done', 'registration:done', 'start:done', 'programs:fail', 'open:todo']);
  assert.deepEqual(step.failure.card, { title: 'Ollama could not be downloaded.', detail: 'ONEM1ND is installed. Ollama can be turned on later in Settings.' });
  assert.deepEqual(step.programs, { failed: true, program: 'ollama', kind: 'download', message: 'OllamaSetup.exe does not match its published checksum.', continue: 'Continue' });
  assert.equal(step.action, 'Retry');
  assert.equal(world.session.checkpoint.error, null, 'the install itself did not fail');
  assert.deepEqual(await readdir(world.tempRoot), [], 'the refused file is removed');
  const kept = await record(world);
  assert.deepEqual([kept.status, kept.ollama, kept.lyra, kept.programs], ['applied', false, false, { ollama: 'download-failed', lyra: 'not-chosen' }]);
});

test('a checksum file with no line for the file, a short download and a server error each stop before anything runs', async context => {
  for (const mode of ['missing-sum', 'short', 'down']) {
    const server = await fakeServer(context), world = await programsWorld(context, { server, here: { ollama: true } });
    server.mode.lyra = mode;
    await begin(world, { lyra: true });
    await world.session.install();
    assert.deepEqual(world.runs, [], mode);
    assert.equal((await world.session.getStep()).programs.kind, 'download', mode);
  }
});

test('a download failed, then Retry tries that program again and the install finishes', async context => {
  const server = await fakeServer(context), world = await programsWorld(context, { server });
  server.mode.ollama = 'down';
  await begin(world, { ollama: true });
  assert.notEqual((await world.session.install()).completed, true);
  assert.equal((await world.session.getStep()).programs.failed, true);
  const hitsBefore = server.hits.length;
  server.mode.ollama = 'good';
  await world.session.answer({ confirm: true });
  assert.equal((await world.session.install()).completed, true);
  assert.ok(server.hits.length > hitsBefore, 'the program was fetched again');
  const step = await world.session.getStep();
  assert.equal(step.programs, undefined);
  assert.deepEqual(rows(step), ['folder:done', 'registration:done', 'start:done', 'programs:done', 'open:done']);
  const kept = await record(world);
  assert.deepEqual([kept.ollama, kept.programs.ollama], [true, 'installed']);
  assert.equal(world.session.currentStep, 8);
});

test('the installer failed: "could not be installed", Retry runs it again, and nothing else of the install is repeated', async context => {
  const server = await fakeServer(context), world = await programsWorld(context, { server });
  let starts = 0;
  world.session.serviceStart = async () => { starts += 1; return { viewerUrl: 'http://127.0.0.1:9/gui/viewer' }; };
  await begin(world, { ollama: true });
  const first = new Map([['ollama', 1]]);
  world.session.programOptions.run = async () => { world.runs.push('run'); return first.get('ollama') ? first.get('ollama') : 0; };
  await world.session.install();
  const step = await world.session.getStep();
  assert.deepEqual(step.failure.card, { title: 'Ollama could not be installed.', detail: 'ONEM1ND is installed. Ollama can be turned on later in Settings.' });
  assert.equal(step.programs.kind, 'install');
  assert.equal((await record(world)).programs.ollama, 'install-failed');
  first.clear();
  const startsBefore = starts;
  await world.session.answer({ confirm: true });
  assert.equal((await world.session.install()).completed, true);
  assert.equal(starts, startsBefore, 'the service was not started again');
  assert.equal(world.runs.filter(run => run === 'run').length, 2);
});

test('Continue after a failure goes on to the Map without the program; the record says it is off (Lyra and Ollama ticked, Ollama fails)', async context => {
  const server = await fakeServer(context), world = await programsWorld(context, { server, fail: { ollama: true } });
  await begin(world, { lyra: true });
  assert.notEqual((await world.session.install()).completed, true);
  const step = await world.session.getStep();
  assert.equal(step.failure.card.title, 'Ollama could not be installed.');
  assert.deepEqual(server.hits.filter(hit => hit.startsWith('/lyra/')), [], 'Lyra is not fetched while Ollama is missing');
  const { skipPrograms } = await import('../engine/setup-programs-session.mjs');
  assert.equal(skipPrograms(world.session), true);
  await world.session.answer({ confirm: true });
  assert.equal((await world.session.install()).completed, true);
  assert.equal(world.session.currentStep, 8);
  const kept = await record(world);
  assert.deepEqual([kept.status, kept.ollama, kept.lyra, kept.programs], ['applied', false, false, { ollama: 'install-failed', lyra: 'skipped' }]);
});

test('Lyra fails after Ollama was installed: Ollama stays on, Lyra is off', async context => {
  const server = await fakeServer(context), world = await programsWorld(context, { server, fail: { lyra: true } });
  await begin(world, { lyra: true });
  await world.session.install();
  const step = await world.session.getStep();
  assert.equal(step.failure.card.title, 'Lyra could not be installed.');
  const { skipPrograms } = await import('../engine/setup-programs-session.mjs');
  skipPrograms(world.session);
  await world.session.answer({ confirm: true });
  assert.equal((await world.session.install()).completed, true);
  const kept = await record(world);
  assert.deepEqual([kept.ollama, kept.lyra, kept.programs], [true, false, { ollama: 'installed', lyra: 'install-failed' }]);
});

test('Lyra already here and Ollama not installable: Lyra is not turned on without Ollama', async context => {
  const server = await fakeServer(context), world = await programsWorld(context, { server, here: { lyra: true }, fail: { ollama: true } });
  await begin(world, { lyra: true });
  await world.session.install();
  const { skipPrograms } = await import('../engine/setup-programs-session.mjs');
  skipPrograms(world.session);
  await world.session.answer({ confirm: true });
  await world.session.install();
  const kept = await record(world);
  assert.deepEqual([kept.ollama, kept.lyra, kept.programs], [false, false, { ollama: 'install-failed', lyra: 'skipped' }]);
});

test('a process run by the test runner with no stand-ins downloads nothing', async context => {
  const server = await fakeServer(context), world = await programsWorld(context, { server });
  world.session.programOptions = null;
  await begin(world, { lyra: true });
  assert.equal((await world.session.install()).completed, true);
  assert.deepEqual(server.hits, []);
  assert.equal((await world.session.getStep()).progress.some(row => row.id === 'programs'), false);
});

test('only HTTPS is used: a plain-http address, or a redirect to one, is refused (the loopback is open only to a test that names its own sources)', async context => {
  const server = await fakeServer(context);
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-p16-'));
  context.after(() => rm(tempRoot, { recursive: true, force: true }));
  const run = async () => assert.fail('nothing runs');
  // A throwaway LOCALAPPDATA and an empty Path: the install lock and the "already installed" check never look at the real Programs folder.
  const env = { LOCALAPPDATA: path.join(tempRoot, 'localappdata'), PATH: '' };
  await assert.rejects(installProgram('ollama', { env, tempRoot, run, sources: { ollama: { url: 'http://example.invalid/OllamaSetup.exe', sums: 'http://example.invalid/sums' } } }), error => error.kind === 'download' && /HTTPS/.test(error.message));
  server.mode.ollama = 'redirect-plain';
  await assert.rejects(installProgram('ollama', { env, tempRoot, run, sources: { ollama: server.sources.ollama } }), error => error.kind === 'download' && /HTTPS/.test(error.message));
  // The real sources are all https.
  for (const source of Object.values(PROGRAM_SOURCES)) for (const address of [source.url, source.sums]) assert.equal(new URL(address).protocol, 'https:');
  assert.deepEqual(Object.values(PROGRAM_SOURCES).map(source => new URL(source.url).hostname), ['github.com', 'github.com']);
});

test('Ollama: the release tag is read once and the installer and its sums both come from that tag, even when a newer version appears', async context => {
  const bodies = { 'v1.0.0': Buffer.alloc(300_000, 1), 'v1.0.1': Buffer.alloc(300_000, 2) };
  const hits = [];
  let latest = 'v1.0.0';
  const server = http.createServer((request, response) => {
    hits.push(request.url);
    if (request.url === '/api/latest') { const answer = JSON.stringify({ tag_name: latest }); latest = 'v1.0.1'; response.writeHead(200).end(answer); return; }
    const [, tag, name] = /^\/download\/(v[\d.]+)\/(OllamaSetup\.exe|sha256sum\.txt)$/.exec(request.url) ?? [];
    if (!tag) { response.writeHead(404).end(); return; }
    response.writeHead(200).end(name === 'sha256sum.txt' ? `${sha(bodies[tag])}  ./OllamaSetup.exe\n` : bodies[tag]);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  context.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); }));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-p16b-'));
  context.after(() => rm(tempRoot, { recursive: true, force: true }));
  const ran = [];
  // A throwaway LOCALAPPDATA and an empty Path: the install lock and the "already installed" check never look at the real Programs folder.
  const env = { LOCALAPPDATA: path.join(tempRoot, 'localappdata'), PATH: '' };
  await installProgram('ollama', { env, tempRoot, sources: { ollama: { tag: `${origin}/api/latest`, url: `${origin}/download/{tag}/OllamaSetup.exe`, sums: `${origin}/download/{tag}/sha256sum.txt` } },
    run: async (file, args) => { ran.push({ sha: sha(await readFile(file)), args }); return 0; } });
  assert.deepEqual(hits, ['/api/latest', '/download/v1.0.0/sha256sum.txt', '/download/v1.0.0/OllamaSetup.exe']);
  assert.deepEqual(ran, [{ sha: sha(bodies['v1.0.0']), args: [...OLLAMA_ARGUMENTS] }], 'the file of the tag that was read, which passed its own sums');
  // A tag that does not look like a version is never put into an address.
  const bad = http.createServer((request, response) => response.writeHead(200).end(JSON.stringify({ tag_name: '../../x' })));
  await new Promise(resolve => bad.listen(0, '127.0.0.1', resolve));
  context.after(() => new Promise(resolve => { bad.close(resolve); bad.closeAllConnections?.(); }));
  await assert.rejects(installProgram('ollama', { env, tempRoot, run: async () => assert.fail('nothing runs'), sources: { ollama: { tag: `http://127.0.0.1:${bad.address().port}/`, url: 'http://127.0.0.1:1/{tag}/f', sums: 'http://127.0.0.1:1/{tag}/s' } } }),
    error => error.kind === 'download' && /version tag/.test(error.message));
  // The real source names the GitHub release by tag, not by "latest".
  assert.match(PROGRAM_SOURCES.ollama.url, /\/releases\/download\/\{tag\}\/OllamaSetup\.exe$/);
  assert.match(PROGRAM_SOURCES.ollama.sums, /\/releases\/download\/\{tag\}\/sha256sum\.txt$/);
  assert.equal(new URL(PROGRAM_SOURCES.ollama.tag).hostname, 'api.github.com');
});

test('the checksum line is read from the formats Ollama and Lyra publish', () => {
  const a = 'a'.repeat(64), b = 'B'.repeat(64);
  assert.equal(expectedSum(`${a}  ./OllamaSetup.exe\n${b}  ./install.ps1\n`, 'OllamaSetup.exe'), a);
  assert.equal(expectedSum(`${b} *lyra-x64.zip\r\n`, 'lyra-x64.zip'), b.toLowerCase());
  assert.equal(expectedSum(`${a}  ./OllamaSetup.exe.sig\n`, 'OllamaSetup.exe'), null);
  assert.equal(expectedSum('not a sum', 'x'), null);
});

test('detection finds a program on the Path or in the folder its own installer uses', async () => {
  const none = await detectPrograms({ env: {}, find: async () => null });
  assert.deepEqual(none, { ollama: false, lyra: false });
  const onPath = await detectPrograms({ env: {}, find: async name => name === 'lyra' ? 'C:\\x\\lyra.cmd' : null });
  assert.deepEqual(onPath, { ollama: false, lyra: true });
});

test('tar.exe unpacks a zip into the folder it is given (a tiny zip made in TEMP; nothing is run)', { skip: process.platform !== 'win32' }, async context => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-p16-zip-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'source'), tar = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
  await mkdir(path.join(source, 'lib'), { recursive: true });
  await writeFile(path.join(source, 'node.exe'), 'marker'); await writeFile(path.join(source, 'lib', 'main.js'), '//');
  await promisify(execFile)(tar, ['-a', '-c', '-f', path.join(root, 'x.zip'), '-C', source, 'node.exe', 'lib']);
  await extractZip(path.join(root, 'x.zip'), path.join(root, 'out'));
  assert.equal(await readFile(path.join(root, 'out', 'node.exe'), 'utf8'), 'marker');
  assert.equal(await readFile(path.join(root, 'out', 'lib', 'main.js'), 'utf8'), '//');
});

// The page: after a failure the left button is Continue and the right is Retry; Continue asks the server to go on without the program.
for (const language of ['en', 'es']) {
  const words = language === 'en'
    ? { title: 'Ollama could not be downloaded.', detail: 'ONEM1ND is installed. Ollama can be turned on later in Settings.', continue: 'Continue', retry: 'Retry', row: 'Installing Ollama', rows: ['Folder created and protected', 'Service registered for this user', 'Starting the service', 'Installing Ollama', 'Opening the Map'] }
    : { title: 'No se pudo descargar Ollama.', detail: 'ONEM1ND está instalado. Ollama se puede encender después en Ajustes.', continue: 'Continuar', retry: 'Reintentar', row: 'Instalando Ollama', rows: ['Carpeta creada y protegida', 'Servicio registrado para este usuario', 'Iniciando el servicio', 'Instalando Ollama', 'Abriendo el Mapa'] };
  test(`1-4h the page after a failed download (${language}): five rows, the card, Continue and Retry; Continue goes on without the program`, async context => {
    const server = await fakeServer(context), world = await programsWorld(context, { server, language });
    server.mode.ollama = 'bad-sum';
    await begin(world, { ollama: true });
    await world.session.install();
    const opened = [];
    const wizard = await connectWizard(context, world, { openCompletedViewer: async url => { opened.push(url); } });
    const { document } = wizard;
    const list = document.getElementById('fields').children[0].children;
    assert.deepEqual(list.map(item => item.textContent.replace(/\d+ s$/, '')), words.rows);
    assert.deepEqual(list.map(item => item.className.replace('progress-row ', '')), ['done', 'done', 'done', 'fail', 'todo']);
    assert.equal(document.querySelector('.setup-failure strong').textContent, words.title);
    assert.equal(document.querySelector('.setup-failure p').textContent, words.detail);
    assert.equal(document.getElementById('back-button').hidden, false);
    assert.equal(document.getElementById('back-button').textContent, words.continue);
    assert.equal(document.getElementById('continue-button').textContent, words.retry);
    assert.equal(document.getElementById('continue-button').hidden, false);
    assert.equal(document.getElementById('step-card').dataset.programs, 'failed');
    await fire(document.getElementById('back-button'), 'click');
    for (let waited = 0; !opened.length && waited < 40; waited += 1) await new Promise(resolve => setTimeout(resolve, 100));
    const install = wizard.calls.find(call => call.route === 'install');
    assert.deepEqual(install.body, { confirm: true, conflicts: {}, skipPrograms: true });
    assert.equal(world.session.currentStep, 8);
    assert.deepEqual(opened, ['http://127.0.0.1:9/gui/viewer'], 'the app opens');
    assert.equal((await record(world)).ollama, false);
  });

  test(`1-4h Retry on the page asks for the install again and the program installs (${language})`, async context => {
    const server = await fakeServer(context), world = await programsWorld(context, { server, language });
    server.mode.ollama = 'down';
    await begin(world, { ollama: true });
    await world.session.install();
    const wizard = await connectWizard(context, world);
    server.mode.ollama = 'good';
    await submit(wizard.document);
    await waitFor(() => world.session.currentStep === 8);
    assert.equal(wizard.calls.find(call => call.route === 'install').body.skipPrograms, undefined);
    assert.equal((await record(world)).ollama, true);
  });
}
