import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createNativeAdapter } from '../engine/service/adapters.mjs';
import { keyProbes } from '../engine/service/api-keys.mjs';
import { readLocalChoice } from '../engine/service/local-choice.mjs';
import { validateRunsIn } from '../engine/service/runs-in.mjs';
import { connectedClients } from '../engine/service/settings.mjs';
import { everyFile, fakeSealer, fakeOllama, world } from './p11-fixture.mjs';

// P15b: one Local record shared with the installer, a Codex key that signs in by the app server's login and stays in memory, a key that is
// its own way in, and a sign-in that ends later. Programs and providers are fakes; nothing real is contacted, no real home is read.

const CLAUDE_OK = 'sk-ant-api03-FAKEok0123456789abcdefghij';
const CLAUDE_REFUSED = 'sk-ant-api03-FAKE-REFUSE-0123456789abcd';
const OPENAI_OK = 'sk-proj-FAKEok0123456789abcdefghij';
const FAKE_SERVER = fileURLToPath(new URL('./fake-codex-app-server.mjs', import.meta.url));
const sha = value => createHash('sha256').update(value).digest('hex');

const reportOf = (id, model = 'm1') => ({ id, title: id, connected: true, scopeEnforced: true, boundary: 'confined',
  models: [{ id: model, title: model, efforts: ['high'], modes: [] }], quota: { remainingPercent: null, period: null, known: false }, context: { known: false, compact: false } });
const off = id => ({ id, title: id, connected: false, models: [], quota: { known: false }, context: {} });

// ---- 4. one record for the Local choice

async function localRecord(t, record) {
  const ollama = await fakeOllama(t);
  const w = await world(t, { ...fakeSealer, vaultKeyOptions: { installed: () => false }, openTerminal: () => {},
    lyra: { discover: async () => null, find: async () => 'C:\\Lyra\\lyra.cmd' },
    ollama: { url: ollama.url, memory: async () => 32 * 1024 ** 3, graphicsMemory: async () => 8 * 1024 ** 3, find: async () => 'C:\\Ollama\\ollama.exe', probeTimeoutMs: 800 },
    startProgram: async () => false, startWaitMs: 0 });
  const file = path.join(w.fixture.paths.localDirectory, 'additionals.json');
  if (record) await writeFile(file, `${JSON.stringify({ machine: w.machine, ...record }, null, 2)}\n`);
  return { ...w, file, ollama };
}

// What setup.mjs saveAdditionals writes (status 'applied'), read in engine/setup.mjs about line 2201.
const SETUP_RECORD = { format: 'onem1nd-additionals-v1', status: 'applied', knowledge: ['writing', 'review'], ollama: true, lyra: false, share: true,
  programs: { ollama: 'found', lyra: 'not installed' } };

test('a record written by setup is read by Settings, and a change in Settings keeps every other field of it', async t => {
  const w = await localRecord(t, SETUP_RECORD);
  const read = async () => (await w.send('GET', '/settings/local')).json.data;
  // The installer left Lyra off and Ollama on.
  assert.deepEqual([(await read()).lyra, (await read()).ollama], [{ found: true, state: 'off' }, { found: true, state: 'on' }]);
  assert.deepEqual(await readLocalChoice({ store: w.fixture.store, paths: w.fixture.paths }), { lyra: false, ollama: true });
  // Ollama off in Settings: setup's other fields are as setup wrote them.
  assert.equal((await w.send('POST', '/settings/local/ollama', { machine: w.machine, on: false })).status, 200);
  const kept = JSON.parse(await readFile(w.file, 'utf8'));
  assert.deepEqual(kept, { ...SETUP_RECORD, machine: w.machine, ollama: false });
  // Lyra on in Settings turns Ollama on; the rest is still setup's.
  assert.equal((await w.send('POST', '/settings/local/lyra', { machine: w.machine, on: true })).status, 200);
  assert.deepEqual(JSON.parse(await readFile(w.file, 'utf8')), { ...SETUP_RECORD, machine: w.machine, lyra: true, ollama: true });
  // The readers the installer's answer feeds (additionals in the agents report) read the same record.
  const additionals = (await w.send('GET', '/settings/agents')).json.data.additionals;
  assert.deepEqual([additionals.lyra, additionals.ollama, additionals.share, additionals.knowledge], [true, true, true, ['writing', 'review']]);
  // No second file, and the private, two-space JSON setup writes.
  await assert.rejects(readFile(path.join(w.fixture.paths.localDirectory, 'local.json')), { code: 'ENOENT' });
  assert.match(await readFile(w.file, 'utf8'), /^\{\n {2}"[a-z]+": /);
});

test('with no record both are on, the first change makes the record, and a record that is not setup\'s is left alone', async t => {
  const w = await localRecord(t, null);
  assert.deepEqual(await readLocalChoice({ store: w.fixture.store, paths: w.fixture.paths }), { lyra: true, ollama: true });
  assert.equal((await w.send('POST', '/settings/local/ollama', { machine: w.machine, on: false })).status, 200);
  assert.deepEqual(JSON.parse(await readFile(w.file, 'utf8')), { format: 'onem1nd-additionals-v1', machine: w.machine, lyra: true, ollama: false });
  await writeFile(w.file, '{"format":"something-else"}\n');
  assert.deepEqual(await readLocalChoice({ store: w.fixture.store, paths: w.fixture.paths }), { lyra: true, ollama: true }, 'unreadable is not a choice');
  const refused = await w.send('POST', '/settings/local/ollama', { machine: w.machine, on: false });
  assert.deepEqual([refused.status, refused.json.error.code], [422, 'corrupt_resource']);
  assert.equal(await readFile(w.file, 'utf8'), '{"format":"something-else"}\n', 'the record is not overwritten');
});

// ---- 1. a Codex key signs Codex in, in memory only

async function codexRoom(t, { keySha = sha(OPENAI_OK) } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'p15b-codex-'));
  const home = path.join(root, 'codex-home'), status = path.join(root, 'status.json');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'auth.json'), '{"PRE-EXISTING":"LOGIN"}');
  const env = { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '', USERPROFILE: root, HOME: root, FAKE_STATUS: status, FAKE_HOME: home, FAKE_KEY_SHA256: keySha };
  const adapter = createNativeAdapter('codex', { command: process.execPath, args: [FAKE_SERVER, 'app-server', '--listen', 'stdio://'], live: true, env, timeoutMs: 8000 });
  t.after(() => adapter.close());
  return { root, home, status, adapter, read: async () => JSON.parse(await readFile(status, 'utf8')) };
}

test('a Codex probe on a key logs in once with the key, with the credentials store in memory, and writes no file', async t => {
  const room = await codexRoom(t);
  const report = await room.adapter.describe({ accountKey: OPENAI_OK });
  assert.equal(report.connected, true, JSON.stringify(report));
  assert.deepEqual(report.models.map(model => model.id), ['gpt-fake']);
  const seen = await room.read();
  assert.deepEqual(seen.argv.slice(0, 3), ['app-server', '-c', 'cli_auth_credentials_store="ephemeral"'], 'the store flag is on the command line');
  assert.equal(seen.ephemeral, true);
  assert.equal(seen.logins, 1, 'the login request is sent once');
  assert.equal(seen.keyMatched, true, 'with the key, as {type:apiKey}');
  assert.deepEqual(seen.requests.slice(0, 4), ['initialize', 'initialized', 'account/login/start', 'account/read'], 'before account/read');
  // The throwaway home keeps its auth.json byte for byte, and no file under the root holds the key.
  assert.equal(await readFile(path.join(room.home, 'auth.json'), 'utf8'), '{"PRE-EXISTING":"LOGIN"}');
  for (const found of await everyFile(room.root)) assert.ok(!found.bytes.includes(OPENAI_OK), `${path.basename(found.file)} holds the key`);
  // A probe with no key changes nothing: no flag, no login, signed out.
  const plain = await room.adapter.describe({});
  assert.equal(plain.connected, false);
  const none = await room.read();
  assert.deepEqual([none.ephemeral, none.logins, none.argv.includes('-c')], [false, 0, false]);
});

test('without the flag the same program would have written the key into auth.json (the control the test above relies on)', async t => {
  const room = await codexRoom(t);
  const child = spawn(process.execPath, [FAKE_SERVER, 'app-server'], { env: { ...process.env, FAKE_STATUS: room.status, FAKE_HOME: room.home, FAKE_KEY_SHA256: sha(OPENAI_OK) }, stdio: ['pipe', 'pipe', 'ignore'] });
  t.after(() => child.kill());
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'account/login/start', params: { type: 'apiKey', apiKey: OPENAI_OK } })}\n`);
  await new Promise(resolve => child.stdout.once('data', resolve));
  assert.ok((await readFile(path.join(room.home, 'auth.json'), 'utf8')).includes(OPENAI_OK));
});

test('a Codex agent started on a key logs in the same way, and a login the program refuses leaves no key in the error', async t => {
  const room = await codexRoom(t);
  const created = await room.adapter.create({ unitId: 'root:worker', cwd: room.root, accountKey: OPENAI_OK, accountHome: null });
  assert.ok(created.nativeSessionId);
  const seen = await room.read();
  assert.deepEqual([seen.ephemeral, seen.logins, seen.keyMatched, seen.threads], [true, 1, true, 1]);
  assert.deepEqual(seen.requests.slice(0, 4), ['initialize', 'initialized', 'account/login/start', 'account/read']);
  assert.ok(!JSON.stringify(created, (name, value) => typeof value === 'function' ? undefined : value).includes(OPENAI_OK), 'the result of the start does not carry the key');
  assert.equal(await readFile(path.join(room.home, 'auth.json'), 'utf8'), '{"PRE-EXISTING":"LOGIN"}');
  for (const found of await everyFile(room.root)) assert.ok(!found.bytes.includes(OPENAI_OK), `${path.basename(found.file)} holds the key`);

  // The program refuses the login (it answers with an error that repeats the key): the failure says nothing of it.
  const refusing = await codexRoom(t, { keySha: sha('another-key') });
  const failure = await refusing.adapter.create({ unitId: 'root:worker', cwd: refusing.root, accountKey: OPENAI_OK, accountHome: null }).then(() => null, error => error);
  assert.ok(failure, 'the start failed');
  assert.ok(!JSON.stringify({ message: failure.message, code: failure.code, rpcMessage: failure.rpcMessage, stack: failure.stack }).includes(OPENAI_OK), 'the error holds no key');
  for (const found of await everyFile(refusing.root)) assert.ok(!found.bytes.includes(OPENAI_OK), `${path.basename(found.file)} holds the key`);
});

// ---- 2. a saved key works on its own

async function keyWorld(t) {
  const state = { default: false, keyProbes: 0, installed: true };
  const adapter = { client: 'claude', nativeSupport: true, capabilities: {}, close: async () => {},
    describe: async context => {
      if (context?.accountKey) { state.keyProbes += 1; return state.installed ? reportOf('claude', 'key-model') : off('claude'); }
      return state.default ? reportOf('claude', 'm1') : off('claude');
    } };
  const w = await world(t, { ...fakeSealer, vaultKeyOptions: { installed: () => false }, openTerminal: () => {}, ollama: { url: 'http://127.0.0.1:1', find: async () => null },
    lyra: { discover: async () => null, find: async () => null }, adapters: { claude: adapter }, keyFetch: async () => ({ status: 200, ok: true }) });
  const add = (name, value) => w.send('POST', '/settings/keys', { machine: w.machine, name, value });
  const owner = () => w.core.runtime.settingsOwner;
  return { ...w, state, add, owner };
}

test('an accepted key is offered and starts with the subscription signed out, and its models come from one probe of the program', async t => {
  const w = await keyWorld(t);
  const key = (await w.add('Studio', CLAUDE_OK)).json.data;
  assert.deepEqual([key.provider, key.state], ['claude', 'saved']);
  // The subscription is not signed in: the client is there for its key only, offering no model of its own.
  const [claude] = await connectedClients(w.owner());
  assert.deepEqual(claude.models, []);
  assert.deepEqual(claude.accounts.map(item => [item.id, item.label, item.models.map(model => model.id)]), [[key.id, 'Studio', ['key-model']]]);
  const clients = await connectedClients(w.owner());
  assert.equal(validateRunsIn({ client: 'claude', model: 'key-model', effort: 'high', mode: null, account: key.id }, clients).account, key.id);
  assert.throws(() => validateRunsIn({ client: 'claude', model: 'm1', effort: 'high', mode: null }, clients), { code: 'unsupported_launch_choice' }, 'no default pick on a client with no default account');
  // The list of keys carries the models for the New agent card; the program was asked once for all of that.
  const listed = (await w.send('GET', '/settings/keys')).json.data.items;
  assert.deepEqual(listed.map(item => [item.id, item.models.map(model => model.id)]), [[key.id, ['key-model']]]);
  assert.equal(w.state.keyProbes, 1, 'one probe, kept');
  // ONEM1ND signed out of the default account and the program signed in again: the key is unaffected.
  await w.send('POST', '/settings/accounts/sign-out', { client: 'claude' });
  w.state.default = true;
  const [after] = await connectedClients(w.owner());
  assert.deepEqual(after.accounts.map(item => item.id), [key.id]);
  assert.deepEqual(after.models, [], 'the default account stays signed out of ONEM1ND');
  assert.equal(w.state.keyProbes, 1);
  // Replacing the key asks again, once; so does a key that is saved; removing drops the probe.
  assert.equal((await w.send('POST', `/settings/keys/${key.id}/replace`, { machine: w.machine, value: `${CLAUDE_OK}2` })).status, 200);
  await connectedClients(w.owner()); await connectedClients(w.owner());
  assert.equal(w.state.keyProbes, 2);
  assert.equal((await w.send('DELETE', `/settings/keys/${key.id}`, { machine: w.machine })).status, 200);
  assert.equal(keyProbes(w.owner()).has(key.id), false);
  assert.deepEqual((await connectedClients(w.owner())).flatMap(client => client.accounts ?? []), []);
});

test('a rejected key is never offered or probed; a key whose program is not installed is not offered', async t => {
  const w = await keyWorld(t);
  w.state.default = true;
  w.owner().keyFetch = async url => ({ status: 200, ok: true, url });
  const good = (await w.add('Good', CLAUDE_OK)).json.data;
  w.owner().keyFetch = async () => ({ status: 401, ok: false });
  const refused = (await w.add('Old', CLAUDE_REFUSED)).json.data;
  assert.equal(refused.state, 'rejected');
  const [claude] = await connectedClients(w.owner());
  assert.deepEqual(claude.accounts.map(item => item.id), [good.id]);
  assert.equal(w.state.keyProbes, 1, 'only the accepted key was probed');
  const listed = (await w.send('GET', '/settings/keys')).json.data.items;
  assert.deepEqual(listed.map(item => [item.name, item.models.length]), [['Good', 1], ['Old', 0]]);
  // The program is not on this computer: its probe finds nothing, so no key account and no models.
  w.state.installed = false; w.state.default = false;
  keyProbes(w.owner()).clear();
  assert.deepEqual(await connectedClients(w.owner()), []);
  assert.deepEqual((await w.send('GET', '/settings/keys')).json.data.items.map(item => item.models.length), [0, 0]);
});

// ---- 5. a sign-in that ends later

test('after Sign in opens the program\'s window each read looks again until the program is signed in; after ten minutes it stops', async t => {
  const terminals = [], program = { armed: false, calls: 0, signsInAt: 2 };
  const adapter = { client: 'claude', nativeSupport: true, capabilities: {}, close: async () => {},
    describe: async () => { if (!program.armed) return off('claude'); program.calls += 1; return program.calls >= program.signsInAt ? reportOf('claude') : off('claude'); } };
  const w = await world(t, { ...fakeSealer, vaultKeyOptions: { installed: () => false }, openTerminal: spec => { terminals.push(spec); },
    ollama: { url: 'http://127.0.0.1:1', find: async () => null }, lyra: { discover: async () => null, find: async () => null }, adapters: { claude: adapter } });
  const clients = async () => (await w.send('GET', '/settings/agents')).json.data.connectedClients.map(client => client.id);
  assert.deepEqual(await clients(), []);
  program.armed = true;
  const opened = await w.send('POST', '/settings/accounts/sign-in', { client: 'claude' });
  assert.equal(opened.json.data.signIn.state, 'opened');
  assert.equal(terminals.length, 1);
  // The login ends in the window later: the first read still sees signed out, the second sees it, the third builds nothing more.
  assert.deepEqual(await clients(), [], 'first read: not yet');
  assert.deepEqual(await clients(), ['claude'], 'second read: signed in');
  const calls = program.calls;
  assert.deepEqual(await clients(), ['claude']);
  assert.equal(program.calls, calls, 'the mark is gone: a read builds nothing more');
  assert.equal(w.core.runtime.settingsOwner.signInPending.size, 0);

  // A program that never signs in: the reads look until ten minutes after the window opened, then stop.
  program.signsInAt = Infinity; program.calls = 0;
  await w.send('POST', '/settings/accounts/sign-out', { client: 'claude' });
  await w.send('POST', '/settings/accounts/sign-in', { client: 'claude' });
  assert.equal(w.core.runtime.settingsOwner.signInPending.size, 1);
  program.calls = 0;
  await clients(); await clients();
  assert.ok(program.calls >= 2, 'each read builds the report again');
  w.fixture.clock.now += 10 * 60000 + 1000;
  const before = program.calls;
  await clients(); await clients();
  assert.equal(program.calls, before, 'ten minutes later the reads stop looking');
  assert.equal(w.core.runtime.settingsOwner.signInPending.size, 0);
});
