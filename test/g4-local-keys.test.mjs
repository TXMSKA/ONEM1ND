import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createVaultKeyProvider } from '../engine/relay-plus/vault.mjs';
import { installPublic, startInstall } from '../engine/service/local-install.mjs';
import { PROGRAM_SOURCES, installLockPath, installProgram } from '../engine/setup-programs.mjs';
import { runPrograms } from '../engine/setup-programs-session.mjs';
import { mount } from './agents-harness.mjs';
import { createStandIn } from './agents-standin.mjs';
import { FAKE_KEY, fakeSealer, until, world } from './p11-fixture.mjs';
import { engineWorld } from './setup-wizard-fixture.mjs';

// Package G4: Settings > Agents and Local as frames 2-1b, 2-2a..e and 2-3e draw them (QA round 2, slice A, findings 3 to 7). Nothing real
// is downloaded, installed or started: fake files for Find, a fake fetch, unpack and installer, a fake Vault, a throwaway LOCALAPPDATA.

const sha = text => createHash('sha256').update(text).digest('hex');
async function folder(t, prefix = 'onem1nd-g4-') {
  const root = await mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

// The service with Lyra and Ollama not on this computer (not on the Path, not in their folders, not running).
async function localWorld(t, extra = {}) {
  const started = [];
  const w = await world(t, { ...fakeSealer, vaultKeyOptions: { installed: () => false }, probeAgents: async () => ({}),
    ollama: { url: 'http://127.0.0.1:1', find: async () => null }, lyra: { discover: async () => null, find: async () => null },
    adapters: {}, startProgram: async program => { started.push(program); return true; }, startWaitMs: 100, ...extra });
  const read = async () => (await w.send('GET', '/settings/local')).json.data;
  const find = (client, file) => w.send('POST', '/settings/agents/find', { machine: w.machine, client, path: file });
  return { ...w, started, read, find };
}

// ---- Finding 3: Find on the Lyra and Ollama rows of Local
test('Find for Lyra and Ollama: the service takes their own command, Local reads what Find saved, and a path that is not that program is refused', async t => {
  const w = await localWorld(t);
  const bin = path.join(w.fixture.root, 'found');
  await mkdir(bin, { recursive: true });
  const file = name => path.join(bin, name);
  for (const name of ['lyra.cmd', 'ollama.exe', 'other.exe']) await writeFile(file(name), 'A stand-in file, never run.');
  assert.deepEqual([(await w.read()).lyra.found, (await w.read()).ollama.found], [false, false]);
  for (const [client, wrong] of [['lyra', 'other.exe'], ['lyra', 'ollama.exe'], ['ollama', 'lyra.cmd'], ['ollama', 'missing.exe']]) {
    const refused = await w.find(client, file(wrong));
    assert.deepEqual([refused.status, refused.json.error.code], [422, 'invalid_path'], `${client} with ${wrong}`);
  }
  assert.deepEqual([(await w.read()).lyra.found, (await w.read()).ollama.found], [false, false], 'a refused path is not kept');
  for (const [client, name] of [['lyra', 'lyra.cmd'], ['ollama', 'ollama.exe']]) {
    const accepted = await w.find(client, file(name));
    assert.equal(accepted.status, 200, accepted.raw);
  }
  const saved = JSON.parse(await readFile(path.join(w.fixture.paths.localDirectory, 'settings-found-agents.json'), 'utf8'));
  assert.deepEqual([saved.lyra, saved.ollama], [file('lyra.cmd'), file('ollama.exe')]);
  const local = await w.read();
  assert.deepEqual([local.lyra.found, local.ollama.found], [true, true], 'Local finds both where Find saw them');
  // Found is found everywhere Local asks: Turn on starts both (Lyra needs Ollama), and an install has nothing left to do.
  const on = await w.send('POST', '/settings/local/lyra', { machine: w.machine, on: true });
  assert.equal(on.status, 200, on.raw);
  assert.deepEqual(w.started, ['ollama', 'lyra']);
  // A file that is gone is not found any more.
  await rm(file('ollama.exe'));
  assert.equal((await w.read()).ollama.found, false);
});

test('Settings: Find on a Local row asks with the row\'s own words for a refused path, and reads Local again once a path is accepted', async () => {
  for (const [language, word] of [['en', 'Not found'], ['es', 'No encontrado']]) {
    const stand = createStandIn({ local: { lyra: { found: false, state: 'off' }, ollama: { found: false, state: 'off' } } });
    const screen = mount({ language, stand });
    const asked = [];
    screen.actions.onFind = agent => asked.push(agent);
    screen.draw(); await screen.settle();
    for (const program of ['lyra', 'ollama']) screen.click(screen.group('local').querySelector(`[data-action="settings-local-find-${program}"]`));
    assert.deepEqual(asked.map(agent => [agent.id, agent.local, agent.refused]), [['lyra', true, word], ['ollama', true, word]]);
    // The service accepted the path: the row is read again and drawn found.
    stand.state.local.lyra = { found: true, state: 'off' };
    const reads = stand.seen.filter(item => item.path === '/settings/local').length;
    await asked[0].onFound();
    assert.equal(stand.seen.filter(item => item.path === '/settings/local').length, reads + 1);
    const lyra = screen.rows('local').find(row => row.node.getAttribute('data-local') === 'lyra');
    assert.equal(lyra.node.getAttribute('data-local-state'), 'off', language);
  }
});

// ---- Finding 4: From Vault on a key card, against the service itself (the stand-in answers the same way: agents-standin.mjs)
function fakeVault() {
  const vault = { opened: 0 };
  vault.provider = createVaultKeyProvider({ installed: () => true, connectVault: async () => {
    vault.opened += 1;
    return { keys: { list: async () => [{ id: 'entry-1', label: 'Studio key' }], read: async () => ({ key: FAKE_KEY }) }, close: async () => {} };
  } });
  return vault;
}

async function keysOnService(t, language) {
  const vault = fakeVault();
  const w = await world(t, { ...fakeSealer, vaultKeyOptions: undefined, vaultKeys: vault.provider, ollama: { url: 'http://127.0.0.1:1' }, probeAgents: async () => ({}), adapters: {} });
  const personal = (await w.send('POST', '/settings/keys', { machine: w.machine, name: 'Personal', value: 'sk-test-TYPED9876543210fedcbaQRS-5678' })).json.data;
  const seen = [];
  // The page's requests go to the service; only GET /settings/local is answered here (Local is not what this test reads).
  const stand = { seen, call: async (method, route, body, query) => {
    seen.push({ method, path: route, body });
    if (route === '/settings/local' || route === '/settings/local-models') throw Object.assign(new Error('gone'), { status: 404, code: 'not_found' });
    const target = query && Object.keys(query).length ? `${route}?${new URLSearchParams(query)}` : route;
    const answer = await w.send(method, target, method === 'GET' ? undefined : { ...body, machine: w.machine });
    if (answer.status >= 400) throw Object.assign(new Error(answer.json.error.message), { status: answer.status, code: answer.json.error.code });
    return answer.json.data;
  } };
  return { w, vault, personal, stand, screen: mount({ language, stand, machine: w.machine, localMachine: w.machine }) };
}
const cardsOf = screen => screen.group('api-keys').querySelectorAll('.nx-card');
const vaultOf = card => card.querySelector('[data-action="settings-key-vault"]');

for (const [language, imported] of [['en', 'Imported from Vault.'], ['es', 'Importada de Vault.']]) {
  test(`${language}: From Vault on a saved key card fills that same card, as the service answers (2-2c, 2-2e)`, async t => {
    const { w, personal, stand, screen } = await keysOnService(t, language);
    screen.draw(); await screen.settle();
    const card = cardsOf(screen).find(node => node.getAttribute('data-key-card') === personal.id);
    assert.notEqual(vaultOf(card).disabled, true, 'on');
    screen.click(vaultOf(card));
    await until(async () => stand.seen.some(item => item.path === '/settings/keys/import') && screen.page.busy.size === 0, 'the import answered');
    await screen.flush();
    assert.deepEqual(stand.seen.find(item => item.path === '/settings/keys/import').body, { machine: w.machine, name: 'Personal', keyId: personal.id });
    const after = cardsOf(screen);
    assert.equal(after.length, 1, 'no second card');
    assert.equal(after[0].getAttribute('data-key-card'), personal.id);
    assert.equal(after[0].querySelector('[data-agents-error]'), null, 'no error line');
    assert.equal(after[0].getAttribute('data-key-state'), 'imported');
    assert.equal(after[0].querySelector('.nx-hint')?.textContent, imported);
    const listed = (await w.send('GET', '/settings/keys')).json.data.items;
    assert.deepEqual(listed.map(item => [item.id, item.name, item.origin, item.last4]), [[personal.id, 'Personal', 'vault', FAKE_KEY.slice(-4)]]);
  });

  test(`${language}: From Vault on the empty card is off until the name is written (2-2a), and then imports under that name`, async t => {
    const { w, stand, screen } = await keysOnService(t, language);
    screen.draw(); await screen.settle();
    screen.click(screen.group('api-keys').querySelector('[data-action="settings-key-add"]'));
    const card = () => cardsOf(screen).find(node => node.getAttribute('data-key-card').startsWith('new-'));
    assert.equal(vaultOf(card()).disabled, true, 'no name: off');
    const name = card().querySelectorAll('input').find(input => input.getAttribute('data-agents-field').startsWith('name'));
    screen.type(name, '   ');
    assert.equal(vaultOf(card()).disabled, true, 'spaces are no name');
    screen.type(name, 'Studio');
    assert.notEqual(vaultOf(card()).disabled, true, 'a name: on');
    screen.click(vaultOf(card()));
    await until(async () => stand.seen.some(item => item.path === '/settings/keys/import') && screen.page.busy.size === 0, 'the import answered');
    await screen.flush();
    assert.deepEqual(stand.seen.find(item => item.path === '/settings/keys/import').body, { machine: w.machine, name: 'Studio' });
    assert.equal(screen.group('api-keys').querySelector('[data-agents-error]'), null);
    assert.deepEqual((await w.send('GET', '/settings/keys')).json.data.items.map(item => [item.name, item.origin]).sort(), [['Personal', 'manual'], ['Studio', 'vault']]);
  });
}

// ---- Finding 5: an installer record that cannot be written starts no download
async function installWorld(t) {
  const root = await folder(t);
  const hits = [], runs = [];
  const programOptions = { env: { PATH: '', LOCALAPPDATA: path.join(root, 'localappdata') }, tempRoot: root,
    sources: { ollama: { url: 'https://g4.invalid/ollama', sums: 'https://g4.invalid/ollama-sums' }, lyra: { url: 'https://g4.invalid/lyra', sums: 'https://g4.invalid/lyra-sums' } },
    fetchImpl: async url => { hits.push(String(url)); return new Response('never used'); }, run: async file => { runs.push(file); return 0; } };
  const w = await localWorld(t, { programOptions });
  return { ...w, hits, runs, record: path.join(w.fixture.paths.localDirectory, 'additionals.json') };
}

for (const [name, contents] of [['not setup\'s', '{ not json'], ['another computer\'s', JSON.stringify({ format: 'onem1nd-additionals-v1', machine: 'ELSEWHERE', lyra: true, ollama: true })]]) {
  test(`a record that is ${name}: Local names the file, Install is refused before any download, and the record is left as it is`, async t => {
    const w = await installWorld(t);
    await mkdir(path.dirname(w.record), { recursive: true });
    await writeFile(w.record, contents);
    const local = await w.read();
    assert.deepEqual(local.record, { file: w.record });
    for (const program of ['ollama', 'lyra']) {
      const refused = await w.send('POST', `/settings/local/${program}/install`, { machine: w.machine });
      assert.deepEqual([refused.status, refused.json.error.code], [422, 'corrupt_resource'], refused.raw);
    }
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.deepEqual([w.hits, w.runs], [[], []], 'nothing was downloaded or run');
    const after = await w.read();
    assert.deepEqual([after.lyra.install, after.ollama.install], [undefined, undefined], 'no failed row, so no Retry');
    assert.equal(await readFile(w.record, 'utf8'), contents);
  });
}

test('a good record or none: no `record` in Local, and Install runs', async t => {
  const w = await installWorld(t);
  assert.equal((await w.read()).record, undefined);
  const asked = await w.send('POST', '/settings/local/ollama/install', { machine: w.machine });
  assert.equal(asked.status, 200, asked.raw);
  await until(async () => w.hits.length > 0, 'the download to start');
});

test('Settings names the file of a record that cannot be written, offers no Retry and no Install, and never says "Try again"', async () => {
  const file = 'C:\\Users\\ana\\AppData\\Local\\Cosmic\\onem1nd-service\\DESKTOP\\additionals.json';
  for (const [language, said] of [['en', `The file that keeps the Additionals choices is not valid, or belongs to another device: ${file}. Remove that file and try again.`],
    ['es', `El archivo que guarda las opciones de Additionals no es válido, o es de otro dispositivo: ${file}. Quitar ese archivo y volver a intentar.`]]) {
    const stand = createStandIn({ local: { lyra: { found: false, state: 'off', install: { phase: 'failed', kind: 'install', done: 0, total: null } }, ollama: { found: false, state: 'off' }, record: { file } } });
    const screen = mount({ language, stand });
    screen.draw(); await screen.settle();
    const group = screen.group('local');
    const lines = group.querySelectorAll('[data-agents-error]');
    assert.deepEqual(lines.map(line => line.textContent), [said]);
    assert.equal(group.querySelector('[data-action="settings-local-retry-lyra"]').disabled, true, 'Retry cannot help: off');
    assert.equal(group.querySelector('[data-action="settings-local-install-ollama"]').disabled, true, 'Install cannot help: off');
    assert.notEqual(group.querySelector('[data-action="settings-local-find-ollama"]').disabled, true, 'Find writes no record: on');
    // A turn that the record refuses reads Local again and says the same line, not "This did not work. Try again.".
    stand.state.local.ollama = { found: true, state: 'off' };
    const inner = stand.call;
    stand.call = async (method, route, body, query) => { if (method === 'POST' && route === '/settings/local/ollama') throw Object.assign(new Error('x'), { status: 422, code: 'corrupt_resource' }); return inner(method, route, body, query); };
    screen.page.actions.turn('ollama', true);
    await screen.flush();
    assert.deepEqual(screen.group('local').querySelectorAll('[data-agents-error]').map(line => line.textContent), [said]);
  }
});

test('setup names the file of a record it leaves as it is (wRecordInvalid), in English and Spanish', async t => {
  for (const language of ['en', 'es']) {
    const w = await engineWorld(t, { sessionOptions: { language } });
    const file = path.join(w.session.localDirectory(), 'additionals.json');
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, '{ not json');
    await assert.rejects(w.session.answer({ mindPath: w.mindPath }), error => error.name === 'SetupValidationError' && error.message.includes(file)
      && (language === 'en' ? /left it as it is/ : /lo dejó como estaba/).test(error.message));
  }
});

// ---- Finding 6: one install of a program at a time, the wizard's and Settings'
function lyraOptions(root, counts, held = null) {
  const env = { LOCALAPPDATA: root, PATH: '' };
  const contents = 'fake archive bytes';
  return { env, tempRoot: root, lockPollMs: 20, sources: { lyra: { url: 'https://g4.invalid/archive', sums: 'https://g4.invalid/sums' } },
    fetchImpl: async url => { counts.fetch += 1; return new Response(url.pathname.endsWith('/sums') ? `${sha(contents)}  lyra-x64.zip\n` : contents); },
    extract: async (_file, destination) => {
      counts.extract += 1;
      await mkdir(path.join(destination, 'lib', 'cli', 'src'), { recursive: true });
      await writeFile(path.join(destination, 'lib', 'cli', 'src', 'main.js'), 'fake'); await writeFile(path.join(destination, 'node.exe'), 'fake');
    },
    run: async () => { counts.run += 1; if (held) await held; return 0; } };
}
const gone = file => stat(file).then(() => false, error => error.code === 'ENOENT');
const wizardSession = options => ({ answers: { additionals: { lyra: true } }, env: options.env, programOptions: { ...options, detect: async () => ({ ollama: true, lyra: false }) } });

test('Settings installs Lyra while the wizard reaches its step: the wizard waits, says it is installing, and finds Lyra in place', async t => {
  const root = await folder(t), counts = { fetch: 0, extract: 0, run: 0 };
  let release; const held = new Promise(resolve => { release = resolve; });
  const options = lyraOptions(root, counts, held);
  const owner = { env: options.env, programOptions: options };
  let finished = 0;
  const settings = startInstall(owner, 'lyra', { ollama: true, lyra: false }, async () => { finished += 1; });
  await until(async () => counts.run === 1, 'Settings in its install step');
  assert.equal(JSON.parse(await readFile(installLockPath('lyra', options.env), 'utf8')).pid, process.pid);
  const session = wizardSession(options);
  const wizard = runPrograms(session, async () => {});
  await until(async () => session.programs?.progress?.phase === 'installing', 'the wizard saying it is installing');
  assert.equal(counts.fetch, 2, 'the wizard downloads nothing while it waits');
  release();
  assert.deepEqual([await settings, await wizard], [true, false]);
  assert.deepEqual([counts, finished, session.programs.results.lyra], [{ fetch: 2, extract: 1, run: 1 }, 1, 'installed']);
  assert.ok(await gone(installLockPath('lyra', options.env)), 'the lock is cleared');
});

test('the wizard installs Lyra while Settings is asked: the Settings row reads Installing until the wizard is done, then Lyra is on', async t => {
  const root = await folder(t), counts = { fetch: 0, extract: 0, run: 0 };
  let release; const held = new Promise(resolve => { release = resolve; });
  const options = lyraOptions(root, counts, held);
  const session = wizardSession(options);
  const wizard = runPrograms(session, async () => {});
  await until(async () => counts.run === 1, 'the wizard in its install step');
  const owner = { env: options.env, programOptions: options };
  let finished = 0;
  const settings = startInstall(owner, 'lyra', { ollama: true, lyra: false }, async () => { finished += 1; });
  await until(async () => installPublic(owner, 'lyra')?.phase === 'installing', 'Settings saying it is installing');
  release();
  assert.deepEqual([await wizard, await settings], [false, true]);
  assert.deepEqual([counts, finished, installPublic(owner, 'lyra')], [{ fetch: 2, extract: 1, run: 1 }, 1, undefined]);
});

test('a lock whose process is gone, or that was never written and is old, is cleared and the install runs', async t => {
  const dead = spawnSync(process.execPath, ['-e', '0'], { windowsHide: true }).pid;
  for (const [what, contents, old] of [['a process that is gone', JSON.stringify({ pid: dead, at: new Date().toISOString() }), false], ['an empty lock', '', true]]) {
    const root = await folder(t), counts = { fetch: 0, extract: 0, run: 0 };
    const options = lyraOptions(root, counts);
    const lock = installLockPath('lyra', options.env);
    assert.equal(lock, path.join(root, 'Programs', 'Lyra.onem1nd-install.lock'), 'next to the install folder');
    await mkdir(path.dirname(lock), { recursive: true });
    await writeFile(lock, contents);
    if (old) await utimes(lock, new Date(Date.now() - 60000), new Date(Date.now() - 60000));
    await installProgram('lyra', options);
    assert.deepEqual(counts, { fetch: 2, extract: 1, run: 1 }, what);
    assert.ok(await gone(lock), `${what}: cleared`);
  }
});

// ---- Finding 7: Lyra's archive and its checksum come from one release tag, read once
test('Lyra: the release tag is read once and the archive and its sums both come from that tag, even when a newer one appears', async t => {
  const root = await folder(t);
  const bodies = { 'v0.2.0': 'lyra archive 0.2.0', 'v0.2.1': 'lyra archive 0.2.1' };
  let latest = 'v0.2.0';
  const hits = [], unpacked = [];
  const fetchImpl = async url => {
    hits.push(url.pathname);
    if (url.pathname === '/api/latest') { const answer = JSON.stringify({ tag_name: latest }); latest = 'v0.2.1'; return new Response(answer); }
    const [, tag, name] = /^\/download\/(v[\d.]+)\/(lyra-x64\.zip|SHA256SUMS\.txt)$/.exec(url.pathname) ?? [];
    if (!tag) return new Response('', { status: 404 });
    return new Response(name === 'SHA256SUMS.txt' ? `${sha(bodies[tag])}  lyra-x64.zip\n` : bodies[tag]);
  };
  await installProgram('lyra', { env: { LOCALAPPDATA: root, PATH: '' }, tempRoot: root, fetchImpl,
    sources: { lyra: { tag: 'https://g4.invalid/api/latest', url: 'https://g4.invalid/download/{tag}/lyra-x64.zip', sums: 'https://g4.invalid/download/{tag}/SHA256SUMS.txt' } },
    extract: async (file, destination) => {
      unpacked.push(await readFile(file, 'utf8'));
      await mkdir(path.join(destination, 'lib', 'cli', 'src'), { recursive: true });
      await writeFile(path.join(destination, 'lib', 'cli', 'src', 'main.js'), 'fake'); await writeFile(path.join(destination, 'node.exe'), 'fake');
    }, run: async () => 0 });
  assert.deepEqual(hits, ['/api/latest', '/download/v0.2.0/SHA256SUMS.txt', '/download/v0.2.0/lyra-x64.zip']);
  assert.deepEqual(unpacked, [bodies['v0.2.0']]);
  // The real source reads the tag from GitHub's API and names the release by it, as Ollama's does.
  assert.equal(new URL(PROGRAM_SOURCES.lyra.tag).hostname, 'api.github.com');
  assert.equal(PROGRAM_SOURCES.lyra.tag, 'https://api.github.com/repos/TXMSKA/lyra-releases/releases/latest');
  assert.match(PROGRAM_SOURCES.lyra.url, /^https:\/\/github\.com\/TXMSKA\/lyra-releases\/releases\/download\/\{tag\}\/lyra-x64\.zip$/);
  assert.match(PROGRAM_SOURCES.lyra.sums, /^https:\/\/github\.com\/TXMSKA\/lyra-releases\/releases\/download\/\{tag\}\/SHA256SUMS\.txt$/);
});
