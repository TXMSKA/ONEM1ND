import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { fakeSealer, until, world } from './p11-fixture.mjs';

// Install from Settings > Local (P16 follow-up, Tom 2026-12-03). Every download comes from a fake server on this test's own loopback
// address and every installer is a function that records the call and flips a flag: nothing real is downloaded or run, and the
// profile (LOCALAPPDATA) is a throwaway folder.

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const BODIES = { ollama: Buffer.alloc(4_000_000, 7), lyra: Buffer.alloc(2_000_000, 9) };

// /ollama/{file,sums} and /lyra/{file,sums}. mode: 'good', 'bad-sum' or 'down'. `hold` stops a download halfway until `release()`.
async function fakeServer(t) {
  const state = { mode: { ollama: 'good', lyra: 'good' }, hits: [], hold: null, release: null };
  const server = http.createServer(async (request, response) => {
    const [, program, name] = /^\/(ollama|lyra)\/(file|sums)$/.exec(request.url) ?? [];
    state.hits.push(request.url);
    if (!program) { response.writeHead(404).end(); return; }
    const body = BODIES[program], mode = state.mode[program];
    if (mode === 'down') { response.writeHead(500).end(); return; }
    if (name === 'sums') { response.writeHead(200).end(`${mode === 'bad-sum' ? '0'.repeat(64) : sha(body)}  ${program === 'ollama' ? './OllamaSetup.exe' : 'lyra-x64.zip'}\n`); return; }
    response.writeHead(200, { 'Content-Length': body.length });
    response.write(body.subarray(0, body.length / 2));
    if (state.hold === program) await new Promise(resolve => { state.release = resolve; });
    response.end(body.subarray(body.length / 2));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); }));
  const origin = `http://127.0.0.1:${server.address().port}`;
  state.sources = { ollama: { url: `${origin}/ollama/file`, sums: `${origin}/ollama/sums` }, lyra: { url: `${origin}/lyra/file`, sums: `${origin}/lyra/sums` } };
  return state;
}

// The service with Lyra and Ollama not on this computer. The fake installers flip `here` the way a real install makes the program found.
async function installWorld(t, { fail = {}, here = {}, programs = true } = {}) {
  const server = await fakeServer(t);
  const here_ = { ollama: here.ollama === true, lyra: here.lyra === true };
  const runs = [], started = [];
  const root = await (await import('node:fs/promises')).mkdtemp(path.join((await import('node:os')).tmpdir(), 'onem1nd-p16b-'));
  t.after(async () => (await import('node:fs/promises')).rm(root, { recursive: true, force: true }));
  const tempRoot = path.join(root, 'downloads');
  await mkdir(tempRoot, { recursive: true });
  const programOptions = { env: { PATH: '', LOCALAPPDATA: path.join(root, 'localappdata') }, sources: server.sources, tempRoot, idleMs: 5000,
    extract: async (file, destination) => { runs.push('extract'); await mkdir(path.join(destination, 'lib', 'cli', 'src'), { recursive: true });
      await writeFile(path.join(destination, 'node.exe'), 'fake'); await writeFile(path.join(destination, 'lib', 'cli', 'src', 'main.js'), '//'); },
    run: async file => { const program = /Setup\.exe$/i.test(file) ? 'ollama' : 'lyra'; runs.push(program); if (fail[program]) return 1; here_[program] = true; return 0; } };
  const w = await world(t, { ...fakeSealer, vaultKeyOptions: { installed: () => false },
    ollama: { url: 'http://127.0.0.1:1', find: async () => here_.ollama ? 'C:\\Ollama\\ollama.exe' : null }, lyra: { discover: async () => null, find: async () => here_.lyra ? 'C:\\Lyra\\lyra.cmd' : null },
    adapters: {}, startProgram: async program => { started.push(program); return true; }, startWaitMs: 100, ...(programs ? { programOptions } : {}) });
  const read = async () => (await w.send('GET', '/settings/local')).json.data;
  const install = (program, body = { machine: w.machine }) => w.send('POST', `/settings/local/${program}/install`, body);
  const settled = what => until(async () => { const data = await read(); return !data.lyra.install && !data.ollama.install ? data : null; }, what, { timeout: 20000 });
  const record = () => readFile(path.join(w.fixture.paths.localDirectory, 'additionals.json'), 'utf8').then(JSON.parse, () => null);
  return { ...w, server, runs, started, here: here_, read, install, settled, record, tempRoot, root };
}

test('Ollama not found: Install runs the download, the panel carries its progress, and after it the program is found, on in the record, and started', async t => {
  const w = await installWorld(t);
  assert.deepEqual((await w.read()).ollama, { found: false, state: 'off' });
  w.server.hold = 'ollama';
  const asked = await w.install('ollama');
  assert.equal(asked.status, 200, asked.raw);
  assert.equal(asked.json.data.ollama.install.phase, 'downloading', 'the route answers at once, with the job started');
  const midway = await until(async () => { const data = await w.read(); return data.ollama.install?.done >= 2_000_000 ? data : null; }, 'the download halfway');
  assert.deepEqual(midway.ollama.install, { phase: 'downloading', done: 2_000_000, total: 4_000_000 });
  assert.equal(w.runs.length, 0, 'nothing runs before the whole file is checked');
  assert.equal(await w.record(), null, 'the record is not written while it runs');
  w.server.release();
  const done = await w.settled('the install to end');
  assert.deepEqual(done.ollama, { found: true, state: 'off' }, 'found now; the stand-in Ollama does not answer');
  assert.deepEqual(w.runs, ['ollama']);
  assert.deepEqual(w.started, ['ollama']);
  const kept = await w.record();
  assert.equal(kept.ollama, true);
  assert.deepEqual(await readdir(w.tempRoot), [], 'the downloaded file is removed');
});

test('Lyra not found, Ollama missing too: Ollama installs first, Lyra waits, then Lyra; both on and both started', async t => {
  const w = await installWorld(t);
  w.server.hold = 'ollama';
  await w.install('lyra');
  const midway = await until(async () => { const data = await w.read(); return data.ollama.install?.done >= 2_000_000 ? data : null; }, 'Ollama halfway');
  assert.equal(midway.lyra.install.phase, 'waiting');
  assert.deepEqual([w.server.hits.some(hit => hit.startsWith('/lyra/'))], [false], 'Lyra is not fetched while Ollama installs');
  w.server.release();
  const done = await w.settled('both installed');
  assert.deepEqual([done.lyra.found, done.ollama.found], [true, true]);
  assert.deepEqual(w.runs, ['ollama', 'extract', 'lyra']);
  assert.deepEqual(w.started, ['ollama', 'lyra']);
  const kept = await w.record();
  assert.deepEqual([kept.ollama, kept.lyra], [true, true]);
});

test('Lyra with Ollama already here installs only Lyra', async t => {
  const w = await installWorld(t, { here: { ollama: true } });
  await w.install('lyra');
  await w.settled('Lyra installed');
  assert.deepEqual(w.server.hits.filter(hit => hit.startsWith('/ollama/')), []);
  assert.deepEqual(w.runs, ['extract', 'lyra']);
});

test('asking again while it runs changes nothing; another program is refused until it ends', async t => {
  const w = await installWorld(t);
  w.server.hold = 'ollama';
  await w.install('ollama');
  await until(async () => (await w.read()).ollama.install?.done >= 2_000_000 ? true : null, 'halfway');
  const again = await w.install('ollama');
  assert.equal(again.status, 200);
  assert.equal(again.json.data.ollama.install.phase, 'downloading');
  const other = await w.install('lyra');
  assert.deepEqual([other.status, other.json.error.code], [409, 'install_running'], 'one install at a time; the page keeps the other Install off');
  w.server.release();
  await w.settled('the first install to end');
  assert.equal(w.server.hits.filter(hit => hit === '/ollama/file').length, 1, 'one download');
});

test('a checksum that does not match: nothing runs, the row fails as a download, the record is as it was; Retry then installs', async t => {
  const w = await installWorld(t);
  w.server.mode.ollama = 'bad-sum';
  await w.install('ollama');
  const failed = await until(async () => { const data = await w.read(); return data.ollama.install?.phase === 'failed' ? data : null; }, 'the failure');
  assert.deepEqual(failed.ollama.install, { phase: 'failed', done: 0, total: null, kind: 'download' });
  assert.equal(failed.ollama.found, false);
  assert.deepEqual(w.runs, []);
  assert.equal(await w.record(), null, 'the record is unchanged');
  assert.deepEqual(await readdir(w.tempRoot), []);
  w.server.mode.ollama = 'good';
  const retry = await w.install('ollama');
  assert.equal(retry.status, 200);
  const done = await w.settled('the retry');
  assert.equal(done.ollama.found, true);
  assert.equal((await w.record()).ollama, true);
});

test('a good file whose installer fails reads Install failed (kind install); the program stays off in the record', async t => {
  const w = await installWorld(t, { fail: { ollama: true } });
  await w.install('ollama');
  const failed = await until(async () => { const data = await w.read(); return data.ollama.install?.phase === 'failed' ? data : null; }, 'the failure');
  assert.equal(failed.ollama.install.kind, 'install');
  assert.equal(await w.record(), null);
});

test('Lyra needs Ollama: a failed Ollama stops there, both rows show the failure and Lyra is not fetched', async t => {
  const w = await installWorld(t);
  w.server.mode.ollama = 'down';
  await w.install('lyra');
  const failed = await until(async () => { const data = await w.read(); return data.lyra.install?.phase === 'failed' ? data : null; }, 'the failure');
  assert.deepEqual([failed.ollama.install.phase, failed.lyra.install.phase, failed.lyra.install.kind], ['failed', 'failed', 'download']);
  assert.deepEqual(w.server.hits.filter(hit => hit.startsWith('/lyra/')), []);
  assert.equal(await w.record(), null);
});

test('a program already here is only turned on: no download, the record says on', async t => {
  const w = await installWorld(t, { here: { ollama: true } });
  const off = await w.send('POST', '/settings/local/ollama', { machine: w.machine, on: false });
  assert.equal(off.status, 200);
  await w.install('ollama');
  await w.settled('turned on');
  assert.deepEqual(w.server.hits, []);
  assert.equal((await w.record()).ollama, true);
});

test('what the record keeps besides the two choices stays (the installer\'s own fields)', async t => {
  const w = await installWorld(t);
  const file = path.join(w.fixture.paths.localDirectory, 'additionals.json');
  await mkdir(path.dirname(file), { recursive: true });
  const before = { format: 'onem1nd-additionals-v1', machine: w.machine, status: 'applied', knowledge: ['security'], ollama: false, lyra: false, share: true, programs: { ollama: 'download-failed', lyra: 'skipped' } };
  await writeFile(file, `${JSON.stringify(before, null, 2)}\n`);
  await w.install('ollama');
  await w.settled('installed');
  assert.deepEqual(await w.record(), { ...before, ollama: true });
});

test('the refusals: only the desktop, a body with its fields, this computer, a known program', async t => {
  const w = await installWorld(t);
  const refuse = async (program, body, status, code, options) => { const answer = await w.send('POST', `/settings/local/${program}/install`, body, options); assert.deepEqual([answer.status, answer.json.error?.code], [status, code], answer.raw); };
  await refuse('ollama', { machine: w.machine, extra: 1 }, 400, 'unknown_field');
  await refuse('ollama', {}, 422, 'invalid_body');
  await refuse('ollama', { machine: 'ELSEWHERE' }, 409, 'machine_unavailable');
  await refuse('nothing', { machine: w.machine }, 404, 'program_not_found');
  const noKey = await w.send('POST', '/settings/local/ollama/install', { machine: w.machine }, { key: false });
  assert.notEqual(noKey.status, 200);
  assert.deepEqual(w.server.hits, []);
});

test('under the test runner with no stand-ins nothing is downloaded and the row fails', async t => {
  const w = await installWorld(t, { programs: false });
  await w.install('ollama');
  const failed = await until(async () => { const data = await w.read(); return data.ollama.install?.phase === 'failed' ? data : null; }, 'the failure');
  assert.equal(failed.ollama.install.kind, 'download');
  assert.deepEqual(w.server.hits, []);
});
