import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { createNativeAdapter, enqueueStart, stopSession } from '../engine/service/adapters.mjs';
import { addKey, providerOfKey } from '../engine/service/api-keys.mjs';
import { createCluster } from '../engine/service/clusters.mjs';
import { readLocalChoice } from '../engine/service/local-choice.mjs';
import { connectedClients } from '../engine/service/settings.mjs';
import { readDetail } from '../engine/service/projection.mjs';
import { createUnit } from '../engine/service/units.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';
import { fakeOllama, everyFile, fakeSealer, world } from './p11-fixture.mjs';

// P15: sign out of ONEM1ND only, Local on and off, the provider of a key and its one check, and the key in a started child's
// environment only. Every program, provider, Vault, Lyra and Ollama here is a fake on this test's own loopback or a value; nothing
// real is contacted, no real home is read and no real key is used.

const CLAUDE_OK = 'sk-ant-api03-FAKEok0123456789abcdefghij';
const CLAUDE_REFUSED = 'sk-ant-api03-FAKE-REFUSE-0123456789abcd';
const OPENAI_OK = 'sk-proj-FAKEok0123456789abcdefghij';
const OPENAI_DOWN = 'sk-proj-FAKE-DOWN-0123456789abcdefg';
const NO_PROVIDER = 'token-FAKE-0123456789abcdefghijklmn';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
async function snapshot(root) {
  return new Map((await everyFile(root)).map(({ file, bytes }) => [file, sha(bytes)]));
}
const changedFiles = (before, after) => [...new Set([...before.keys(), ...after.keys()])].filter(file => before.get(file) !== after.get(file)).sort();

const reportOf = (id, model = 'm1') => ({ id, title: id, connected: true, scopeEnforced: true, boundary: 'confined',
  models: [{ id: model, title: model, efforts: ['high'], modes: [] }], quota: { remainingPercent: null, period: null, known: false }, context: { known: false, compact: false } });

// An adapter that is a value: signed in while `state.in[id]` is true.
function stub(id, state) {
  return { client: id, nativeSupport: true, capabilities: {}, close: async () => {},
    describe: async () => state.in[id] ? reportOf(id) : { id, title: id, connected: false, models: [], quota: { known: false }, context: {} } };
}

async function providerServers(t) {
  const seen = { claude: [], codex: [] };
  const open = async name => {
    const server = createServer((req, res) => {
      const key = name === 'claude' ? String(req.headers['x-api-key'] ?? '') : String(req.headers.authorization ?? '').replace(/^Bearer /, '');
      seen[name].push({ method: req.method, url: req.url, key });
      res.writeHead(key.includes('REFUSE') ? 401 : key.includes('DOWN') ? 503 : 200, { 'content-type': 'application/json' });
      res.end('{}');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); }));
    return `http://127.0.0.1:${server.address().port}/v1/models`;
  };
  return { seen, keyFetch: fetch, keyEndpoints: { claude: await open('claude'), codex: await open('codex') } };
}

async function agents(t, extra = {}) {
  const state = { in: { claude: true, codex: true } };
  const terminals = [];
  const fixtureHome = {};
  const w = await world(t, { ...fakeSealer, vaultKeyOptions: { installed: () => false }, ollama: { url: 'http://127.0.0.1:1', find: async () => null }, lyra: { discover: async () => null, find: async () => null },
    adapters: { claude: stub('claude', state), codex: stub('codex', state) }, openTerminal: spec => { terminals.push(spec); }, homeDir: undefined, ...extra });
  const home = path.join(w.fixture.root, 'home');
  await mkdir(path.join(home, '.claude'), { recursive: true }); await mkdir(path.join(home, '.codex'), { recursive: true });
  await writeFile(path.join(home, '.claude', '.credentials.json'), '{"fake":"CLAUDE-LOGIN"}');
  await writeFile(path.join(home, '.codex', 'auth.json'), '{"fake":"CODEX-LOGIN"}');
  void fixtureHome;
  const owner = () => w.core.runtime.settingsOwner;
  const clients = async () => (await w.send('GET', '/settings/agents')).json.data.connectedClients.map(client => client.id);
  return { ...w, state, terminals, home, owner, clients };
}

test('sign out signs out of ONEM1ND only: one record of its own is written, the programs and their logins are not touched', async t => {
  const w = await agents(t);
  assert.deepEqual(await w.clients(), ['claude', 'codex']);
  const before = await snapshot(w.fixture.root);
  const out = await w.send('POST', '/settings/accounts/sign-out', { client: 'codex', accountId: 'default' });
  assert.equal(out.status, 200, out.raw);
  assert.deepEqual(out.json.data.signedOut, ['codex:default']);
  assert.equal(out.json.data.clients.codex.find(item => item.default).signedOut, true);
  assert.equal(out.json.data.clients.claude.find(item => item.default).signedOut, false);
  const after = await snapshot(w.fixture.root);
  // Nothing under the person's own homes changed; the record of ONEM1ND's own did.
  const changed = changedFiles(before, after);
  assert.deepEqual(changed.filter(file => file.startsWith(w.home)), [], 'no file of the default homes was written');
  assert.ok(changed.some(file => path.basename(file) === 'accounts.json'), 'accounts.json holds the record');
  // ONEM1ND's own folders: its local directory, the M1ND folder it keeps, and the shared origin folder where its service beat is written.
  const own = [w.fixture.paths.localDirectory, w.fixture.paths.mind, w.paths.origin];
  assert.ok(changed.every(file => own.some(folder => file.startsWith(folder))), `only ONEM1ND's own folders: ${changed.map(file => path.relative(w.fixture.root, file)).join(', ')}`);
  assert.deepEqual(JSON.parse(await readFile(path.join(w.fixture.paths.localDirectory, 'accounts.json'), 'utf8')).signedOut, ['codex:default']);
  assert.equal(await readFile(path.join(w.home, '.codex', 'auth.json'), 'utf8'), '{"fake":"CODEX-LOGIN"}');
  assert.equal(w.terminals.length, 0, 'no program was asked to sign out');
  // The next read of Settings shows it: Codex is gone from what ONEM1ND uses, Claude stays; the program itself still says signed in.
  assert.deepEqual(await w.clients(), ['claude']);
  assert.equal((await w.core.runtime.settingsOwner.adapters.codex.describe()).connected, true);
  // The same sign-out twice is the same record.
  assert.equal((await w.send('POST', '/settings/accounts/sign-out', { client: 'codex' })).json.data.signedOut.length, 1);
  // Sign in takes it back: the program still reports signed in, so no window opens.
  const back = await w.send('POST', '/settings/accounts/sign-in', { client: 'codex' });
  assert.equal(back.status, 200, back.raw);
  assert.equal(back.json.data.signIn.state, 'restored');
  assert.deepEqual(back.json.data.signedOut, []);
  assert.equal(w.terminals.length, 0);
  assert.deepEqual(await w.clients(), ['claude', 'codex']);
  // The program itself signed out meanwhile: sign in opens its own window, as before.
  w.state.in.claude = false;
  await w.send('POST', '/settings/accounts/sign-out', { client: 'claude', accountId: 'default' });
  const opened = await w.send('POST', '/settings/accounts/sign-in', { client: 'claude' });
  assert.equal(opened.json.data.signIn.state, 'opened');
  assert.equal(w.terminals.length, 1);
});

test('sign out of an account of ONEM1ND\'s own list, and its refusals', async t => {
  const w = await agents(t);
  const added = await w.send('POST', '/settings/accounts', { client: 'claude', label: 'Studio' });
  assert.equal(added.status, 200, added.raw);
  const account = added.json.data.clients.claude.find(item => item.label === 'Studio');
  const out = await w.send('POST', '/settings/accounts/sign-out', { client: 'claude', accountId: account.id });
  assert.equal(out.status, 200, out.raw);
  assert.deepEqual(out.json.data.signedOut, [`claude:${account.id}`]);
  // Removing the account takes its record away.
  const removed = await w.send('POST', '/settings/accounts/remove', { client: 'claude', accountId: account.id, confirmed: true });
  assert.deepEqual(removed.json.data.signedOut, []);
  const refuse = async (body, status, code, options) => {
    const answer = await w.send('POST', '/settings/accounts/sign-out', body, options);
    assert.deepEqual([answer.status, answer.json?.error?.code], [status, code], answer.raw);
  };
  await refuse({ client: 'claude', accountId: 'nobody' }, 404, 'account_unavailable');
  await refuse({ client: 'lyra', accountId: 'default' }, 422, 'invalid_body');
  await refuse({ client: 'cursor', accountId: 'studio' }, 422, 'invalid_body');
  await refuse({ client: 'claude', accountId: '../x' }, 422, 'invalid_body');
  await refuse({ accountId: 'default' }, 422, 'invalid_body');
  await refuse({ client: 'claude', accountId: 'default', extra: 1 }, 400, 'unknown_field');
  await refuse({ client: 'claude' }, 403, 'forbidden', { as: w.core.credentials.issue({ audience: 'agent', unitId: 'root:builder', capabilities: ['read'] }).token });
  const noKey = await w.send('POST', '/settings/accounts/sign-out', { client: 'claude' }, { key: false });
  assert.equal(noKey.status, 400);
  assert.equal(noKey.json.error.code, 'idempotency_required');
  // Cursor has one account and no list: it is signed out by its id.
  assert.deepEqual((await w.send('POST', '/settings/accounts/sign-out', { client: 'cursor', accountId: 'default' })).json.data.signedOut, ['cursor:default']);
});

test('every change of the accounts marks the report of the agents to be built again at the next read', async t => {
  const w = await agents(t);
  await w.clients();
  for (const [target, body] of [['/settings/accounts/sign-out', { client: 'codex' }], ['/settings/accounts/sign-in', { client: 'codex' }], ['/settings/accounts', { client: 'claude', label: 'Work' }]]) {
    w.owner().agentsStale = false;
    assert.equal((await w.send('POST', target, body)).status, 200);
    assert.equal(w.owner().agentsStale, true, target);
  }
  const account = (await w.send('GET', '/settings/accounts')).json.data.clients.claude.find(item => item.label === 'Work');
  w.owner().agentsStale = false;
  await w.send('POST', '/settings/accounts/remove', { client: 'claude', accountId: account.id, confirmed: true });
  assert.equal(w.owner().agentsStale, true, 'remove');
});

async function localWorld(t, { found = {}, running = {}, installed = [] } = {}) {
  const ollama = await fakeOllama(t, { installed });
  const down = { value: running.ollama === false };
  const lyra = { record: running.lyra ? { port: 1, pid: 1, home: 'x' } : null, availability: 'granted' };
  const started = [], binaries = { ollama: 'ollama' in found ? found.ollama : 'C:\\Ollama\\ollama.exe', lyra: 'lyra' in found ? found.lyra : 'C:\\Lyra\\lyra.cmd' };
  const state = { in: { claude: true, codex: true, lyra: true } };
  const w = await agents(t, {
    vaultKeyOptions: { installed: () => false },
    lyra: { discover: async () => lyra.record, find: async () => binaries.lyra },
    adapters: { claude: stub('claude', state),
      lyra: { client: 'lyra', nativeSupport: true, capabilities: {}, close: async () => {},
        describe: async () => lyra.record ? { ...reportOf('lyra', 'lyra-base'), availability: lyra.availability, models: [{ id: 'lyra-base', title: 'Lyra base', efforts: [], modes: ['fast', 'normal'] }] }
          : { id: 'lyra', title: 'Lyra', connected: false, availability: 'lyra_offline', models: [], quota: { known: false }, context: {} } } },
    ollama: { url: ollama.url, memory: async () => 32 * 1024 ** 3, graphicsMemory: async () => 8 * 1024 ** 3, find: async () => binaries.ollama,
      fetch: (url, init) => down.value ? Promise.reject(new TypeError('refused')) : fetch(url, init), probeTimeoutMs: 800 },
    startProgram: async program => { started.push(program); if (program === 'ollama') down.value = false; else lyra.record = { port: 1, pid: 1, home: 'x' }; return true; },
    startWaitMs: 500,
  });
  const turn = (program, on, body = {}) => w.send('POST', `/settings/local/${program}`, { machine: w.machine, on, ...body });
  const read = async () => (await w.send('GET', '/settings/local')).json.data;
  return { ...w, ollama, down, lyra, started, binaries, turn, read };
}

test('Ollama off: ONEM1ND stops using it and the program keeps running; the choice is kept on this computer', async t => {
  const w = await localWorld(t, { running: { ollama: true } });
  assert.deepEqual((await w.read()).ollama, { found: true, state: 'on' });
  const off = await w.turn('ollama', false);
  assert.equal(off.status, 200, off.raw);
  assert.deepEqual(off.json.data.ollama, { found: true, state: 'off' });
  assert.deepEqual((await w.read()).ollama, { found: true, state: 'off' });
  // The program is as it was: it still answers, it was asked nothing but its version, and nothing was started.
  const direct = await fetch(`${w.ollama.url}/api/version`);
  assert.equal(direct.status, 200);
  assert.deepEqual(w.ollama.requests.filter(line => !/^GET \/api\/(version|tags)/.test(line)), [], 'Ollama was asked nothing that changes it');
  assert.deepEqual(w.started, []);
  // Local models are hidden from ONEM1ND.
  const models = await w.send('GET', '/settings/local-models');
  assert.deepEqual([models.status, models.json.error.code], [409, 'ollama_off']);
  const act = await w.send('POST', '/settings/local-models/qwen2.5-7b/download', { machine: w.machine });
  assert.deepEqual([act.status, act.json.error.code], [409, 'ollama_off']);
  // In the installer's own record (additionals.json), and read again from it; no second file.
  assert.deepEqual(JSON.parse(await readFile(path.join(w.fixture.paths.localDirectory, 'additionals.json'), 'utf8')), { format: 'onem1nd-additionals-v1', machine: w.machine, lyra: true, ollama: false });
  await assert.rejects(readFile(path.join(w.fixture.paths.localDirectory, 'local.json')), { code: 'ENOENT' });
  assert.deepEqual(await readLocalChoice({ store: w.fixture.store, paths: w.fixture.paths }), { lyra: true, ollama: false });
  // On: it runs, so it is not started again.
  const on = await w.turn('ollama', true);
  assert.deepEqual(on.json.data.ollama, { found: true, state: 'on' });
  assert.deepEqual(w.started, []);
  assert.equal((await w.send('GET', '/settings/local-models')).status, 200);
});

test('Ollama on starts a program that is installed and not running, once; one that is not installed stays Not found', async t => {
  const w = await localWorld(t, { running: { ollama: false } });
  assert.deepEqual((await w.read()).ollama, { found: true, state: 'off' });
  await w.turn('ollama', false);
  const on = await w.turn('ollama', true);
  assert.deepEqual(on.json.data.ollama, { found: true, state: 'on' });
  assert.deepEqual(w.started, ['ollama']);
  // Turning it off never stops it: the fake has no stop at all, and it still answers.
  await w.turn('ollama', false);
  assert.equal((await fetch(`${w.ollama.url}/api/version`)).status, 200);
  assert.deepEqual(w.started, ['ollama']);

  const missing = await localWorld(t, { running: { ollama: false }, found: { ollama: null } });
  const answer = await missing.turn('ollama', true);
  assert.equal(answer.status, 200, answer.raw);
  assert.deepEqual(answer.json.data.ollama, { found: false, state: 'off' });
  assert.deepEqual(missing.started, [], 'a program that is not installed is not started');
});

test('Lyra off leaves the provider list and the pickers; Lyra on turns Ollama on; Ollama off does not touch Lyra', async t => {
  const w = await localWorld(t, { running: { ollama: true, lyra: true } });
  const items = async () => (await w.send('GET', '/settings/agents')).json.data;
  assert.equal((await items()).items.find(item => item.id === 'lyra').availability, 'granted');
  assert.ok((await w.clients()).includes('lyra'));
  // Ollama off, Lyra untouched: Lyra keeps using its own Ollama.
  await w.turn('ollama', false);
  assert.deepEqual((await w.read()).lyra, { found: true, state: 'on' });
  assert.deepEqual((await w.read()).ollama, { found: true, state: 'off' });
  // Lyra off.
  const off = await w.turn('lyra', false);
  assert.deepEqual(off.json.data.lyra, { found: true, state: 'off' });
  assert.equal((await items()).items.find(item => item.id === 'lyra').availability, 'lyra_off');
  assert.ok(!(await w.clients()).includes('lyra'), 'Lyra is not offered to start on');
  assert.deepEqual(await readLocalChoice({ store: w.fixture.store, paths: w.fixture.paths }), { lyra: false, ollama: false });
  assert.deepEqual(w.started, [], 'turning off stops nothing');
  // Lyra on: Ollama comes on with it, and Lyra is back in the list.
  const on = await w.turn('lyra', true);
  assert.deepEqual(on.json.data.lyra, { found: true, state: 'on' });
  assert.deepEqual(on.json.data.ollama, { found: true, state: 'on' });
  assert.deepEqual(await readLocalChoice({ store: w.fixture.store, paths: w.fixture.paths }), { lyra: true, ollama: true });
  assert.ok((await w.clients()).includes('lyra'));
  assert.equal((await items()).items.find(item => item.id === 'lyra').availability, 'granted');
});

test('Lyra on starts Lyra when it is installed and not running; the choice survives a new service on the same files', async t => {
  const w = await localWorld(t, { running: { ollama: true, lyra: false } });
  assert.deepEqual((await w.read()).lyra, { found: true, state: 'off' });
  await w.turn('lyra', false);
  const on = await w.turn('lyra', true);
  assert.deepEqual(w.started, ['lyra']);
  assert.equal(on.json.data.lyra.state, 'on');
  await w.turn('lyra', false);
  // A new service over the same files reads the same choice.
  const fresh = await readLocalChoice({ store: w.fixture.store, paths: w.fixture.paths });
  assert.deepEqual(fresh, { lyra: false, ollama: true });
  const none = await localWorld(t, { running: { ollama: true, lyra: false }, found: { lyra: null } });
  assert.deepEqual((await none.read()).lyra, { found: false, state: 'off' });
  await none.turn('lyra', true);
  assert.deepEqual(none.started, [], 'Lyra that is not installed is not started');
});

test('POST /settings/local/:program: its refusals', async t => {
  const w = await localWorld(t, { running: { ollama: true } });
  const refuse = async (target, body, status, code, options) => {
    const answer = await w.send('POST', target, body, options);
    assert.deepEqual([answer.status, answer.json?.error?.code], [status, code], answer.raw);
  };
  await refuse('/settings/local/ollama', { machine: w.machine, on: 'yes' }, 422, 'invalid_body');
  await refuse('/settings/local/ollama', { machine: w.machine }, 422, 'invalid_body');
  await refuse('/settings/local/ollama', { machine: w.machine, on: true, extra: 1 }, 400, 'unknown_field');
  await refuse('/settings/local/ollama', { machine: 'ELSEWHERE', on: true }, 409, 'machine_unavailable');
  await refuse('/settings/local/nothing', { machine: w.machine, on: true }, 404, 'program_not_found');
  await refuse('/settings/local/ollama', { machine: w.machine, on: false }, 403, 'forbidden', { as: w.core.credentials.issue({ audience: 'agent', unitId: 'root:builder', capabilities: ['read'] }).token });
  const noKey = await w.send('POST', '/settings/local/ollama', { machine: w.machine, on: false }, { key: false });
  assert.deepEqual([noKey.status, noKey.json.error.code], [400, 'idempotency_required']);
  assert.deepEqual(await readLocalChoice({ store: w.fixture.store, paths: w.fixture.paths }), { lyra: true, ollama: true }, 'a refusal changes nothing');
});

test('the provider of a key is read from its beginning', () => {
  assert.equal(providerOfKey(CLAUDE_OK), 'claude');
  assert.equal(providerOfKey(OPENAI_OK), 'codex');
  assert.equal(providerOfKey('sk-FAKElegacy0123456789'), 'codex');
  assert.equal(providerOfKey(NO_PROVIDER), null);
  assert.equal(providerOfKey('SK-ANT-upper'), null);
  assert.equal(providerOfKey(''), null);
});

test('a key is checked with one request to its own provider; a refusal is Rejected, an unreachable provider leaves it saved', async t => {
  const servers = await providerServers(t);
  const w = await agents(t, { keyFetch: servers.keyFetch, keyEndpoints: servers.keyEndpoints });
  const add = (name, value) => w.send('POST', '/settings/keys', { machine: w.machine, name, value });
  const claude = await add('Studio', CLAUDE_OK);
  assert.equal(claude.status, 201, claude.raw);
  assert.deepEqual([claude.json.data.provider, claude.json.data.state], ['claude', 'saved']);
  assert.deepEqual(servers.seen.claude.map(item => [item.method, item.key]), [['GET', CLAUDE_OK]]);
  assert.deepEqual(servers.seen.codex, [], 'the key went to its own provider only');
  const openai = await add('Personal', OPENAI_OK);
  assert.deepEqual([openai.json.data.provider, openai.json.data.state], ['codex', 'saved']);
  assert.deepEqual(servers.seen.codex.map(item => item.key), [OPENAI_OK]);
  assert.equal(servers.seen.claude.length, 1, 'the OpenAI key never went to Anthropic');
  // Refused by the provider: Rejected at once, still on the list.
  const refused = await add('Old', CLAUDE_REFUSED);
  assert.equal(refused.status, 201, refused.raw);
  assert.deepEqual([refused.json.data.provider, refused.json.data.state], ['claude', 'rejected']);
  // Not reachable (a server error): the key stays saved, with no new state.
  const down = await add('Offline', OPENAI_DOWN);
  assert.deepEqual([down.json.data.provider, down.json.data.state], ['codex', 'saved']);
  // A beginning that names neither provider: Rejected with no request at all.
  const requests = servers.seen.claude.length + servers.seen.codex.length;
  const none = await add('Mystery', NO_PROVIDER);
  assert.deepEqual([none.status, none.json.data.provider, none.json.data.state], [201, null, 'rejected']);
  assert.equal(servers.seen.claude.length + servers.seen.codex.length, requests, 'no request was made');
  assert.deepEqual((await w.send('GET', '/settings/keys')).json.data.items.map(item => [item.name, item.state]),
    [['Studio', 'saved'], ['Personal', 'saved'], ['Old', 'rejected'], ['Offline', 'saved'], ['Mystery', 'rejected']]);
  // Replace asks again: the rejected key is replaced by one the provider takes.
  const replaced = await w.send('POST', `/settings/keys/${refused.json.data.id}/replace`, { machine: w.machine, value: CLAUDE_OK.replace('ok', 'ok2') });
  assert.deepEqual([replaced.json.data.provider, replaced.json.data.state], ['claude', 'saved']);
  assert.equal(servers.seen.claude.length, 3);
  // No answer, event or file holds a value in clear.
  for (const found of await everyFile(w.fixture.root)) for (const value of [CLAUDE_OK, CLAUDE_REFUSED, OPENAI_OK, OPENAI_DOWN, NO_PROVIDER]) assert.ok(!found.bytes.includes(value), `${path.basename(found.file)} holds a key`);
});

test('a key imported from Vault is read the same way, and Vault that gives keys to Lyra only is still refused', async t => {
  const servers = await providerServers(t);
  const vault = { value: CLAUDE_REFUSED, fails: null };
  const w = await agents(t, { keyFetch: servers.keyFetch, keyEndpoints: servers.keyEndpoints,
    vaultKeys: { installed: () => true, state: () => 'ready', list: async () => { if (vault.fails) throw Object.assign(new Error('x'), { code: vault.fails }); return [{ id: 'entry-1', label: 'one' }]; }, getKey: async () => vault.value } });
  const refused = await w.send('POST', '/settings/keys/import', { machine: w.machine, name: 'Studio' });
  assert.equal(refused.status, 201, refused.raw);
  assert.deepEqual([refused.json.data.origin, refused.json.data.provider, refused.json.data.state], ['vault', 'claude', 'rejected']);
  vault.value = OPENAI_OK;
  const taken = await w.send('POST', '/settings/keys/import', { machine: w.machine, name: 'Personal' });
  assert.deepEqual([taken.json.data.provider, taken.json.data.state], ['codex', 'saved']);
  assert.deepEqual(servers.seen.codex.map(item => item.key), [OPENAI_OK]);
  vault.fails = 'forbidden';
  const forbidden = await w.send('POST', '/settings/keys/import', { machine: w.machine, name: 'Third' });
  assert.deepEqual([forbidden.status, forbidden.json.error.code], [409, 'vault_refused']);
});

test('a test with no fetch of its own never reaches a provider', async t => {
  const w = await agents(t);
  const added = await w.send('POST', '/settings/keys', { machine: w.machine, name: 'Studio', value: CLAUDE_OK });
  assert.deepEqual([added.json.data.provider, added.json.data.state], ['claude', 'saved']);
});

test('a started program gets the key in its environment variable only, and a rejected or other-provider key is not used', async t => {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  const context = { ...fakeSealer, store: fixture.store, homeDir: fixture.home, paths: { ...fixture.paths, origin: path.join(fixture.root, 'origin') }, now: () => fixture.clock.now,
    principal: { audience: 'desktop', unitId: 'root:master' }, ownedPids: new Set(), projects: [{ name: 'first', localPath: fixture.root }],
    beat: { state: 'running', heartbeatAt: new Date(fixture.clock.now).toISOString() }, keyFetch: async () => ({ status: 200, ok: true }) };
  await mkdir(path.join(context.paths.origin, 'machines', 'DESKTOP'), { recursive: true });
  await writeFile(path.join(context.paths.origin, 'machines', 'DESKTOP', 'service.json'), JSON.stringify(context.beat));
  const adapter = createNativeAdapter('codex', { fixture: true, models: ['base-model'], transcript: ['{"id":1,"result":{"thread":{"id":"owned"}}}'] });
  t.after(() => adapter.close());
  adapter.describe = async () => reportOf('codex', 'base-model');
  context.adapters = { codex: adapter };
  const key = await addKey(context, { name: 'Personal', value: OPENAI_OK });
  const wrong = await addKey(context, { name: 'Other', value: CLAUDE_OK });
  assert.equal(key.provider, 'codex');
  assert.equal(wrong.provider, 'claude');
  const [codex] = await connectedClients(context);
  assert.deepEqual(codex.accounts.map(item => [item.id, item.label]), [[key.id, 'Personal']], 'only a key of this provider, not rejected, is an account of it');
  assert.ok(!JSON.stringify(codex).includes(OPENAI_OK));
  assert.equal((await connectedClients(context, { keys: false }))[0].accounts, undefined, 'the published report carries no key');

  const cluster = await createCluster(context, { title: 'Planning', parentId: null, link: { kind: 'none' }, members: [], machine: 'DESKTOP', confirmed: true });
  const onKey = { client: 'codex', model: 'base-model', effort: 'high', mode: null, account: key.id };
  const unit = await createUnit(context, { clusterId: cluster.id, role: 'overlord', machine: 'DESKTOP', runsIn: onKey, useAsDefault: false, expectedRevision: cluster.revision });
  assert.deepEqual(unit.unit.runsIn, onKey);
  await assert.rejects(createUnit(context, { clusterId: cluster.id, role: 'overlord', machine: 'DESKTOP', runsIn: { ...onKey, account: wrong.id }, useAsDefault: false, expectedRevision: (await readDetail(context, 'groups', cluster.id)).revision }), { code: 'unsupported_launch_choice' });
  const launches = [], original = adapter.create.bind(adapter);
  adapter.create = async input => { launches.push({ home: input.accountHome, hasKey: input.accountKey === OPENAI_OK, others: Object.entries(input).filter(([name, value]) => name !== 'accountKey' && (JSON.stringify(value ?? null) ?? "").includes(OPENAI_OK)).map(([name]) => name) }); return original(input); };
  const started = await enqueueStart(context, { unitId: unit.unit.id, runMode: 'chat', stateRevision: unit.unit.revision });
  assert.deepEqual(launches, [{ home: null, hasKey: true, others: [] }], 'the key goes to the program as one value and is in no other field of the request');
  const sessionsDir = path.join(fixture.paths.mind, 'user', 'relay', 'sessions');
  const records = [];
  for (const name of await readdir(sessionsDir)) records.push(await readFile(path.join(sessionsDir, name), 'utf8'));
  assert.ok(records.some(text => text.includes(`"account":"${key.id}"`)), 'the session notes the key line by its id');
  for (const found of await everyFile(fixture.root)) assert.ok(!found.bytes.includes(OPENAI_OK) && !found.bytes.includes(CLAUDE_OK), `${path.basename(found.file)} holds a key`);
  await stopSession(context, started.result.sessionId, { confirmed: true });
});

test('a live program is started with the key in its environment variable, and a start without a key has none', async t => {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  const launches = [];
  const spawn = (command, args, options) => {
    launches.push({ env: options.env, args });
    const proc = new EventEmitter(); proc.stdout = new EventEmitter(); proc.stderr = new EventEmitter(); proc.pid = 4242; proc.exitCode = null;
    const id = args[args.indexOf('--session-id') + 1];
    proc.stdin = { write() { queueMicrotask(() => proc.stdout.emit('data', `${JSON.stringify({ type: 'system', subtype: 'init', session_id: id, model: 'm' })}\n`)); }, end() {} };
    proc.kill = () => { proc.killed = true; proc.exitCode = 0; proc.emit('exit', 0); };
    return proc;
  };
  const env = { PATH: process.env.PATH ?? '', CLAUDE_CONFIG_DIR: 'C:\\inherited' };
  const adapter = createNativeAdapter('claude', { command: 'known-client', env, spawn, describe: async () => reportOf('claude', 'm'), timeoutMs: 1000,
    enforceScope: async launch => ({ verified: true, spawn: () => spawn(launch.command, launch.args, launch.options) }) });
  t.after(() => adapter.close());
  const runsIn = { client: 'claude', model: 'm', effort: 'high', mode: null };
  const create = extra => adapter.create({ unitId: 'root:worker', cwd: fixture.root, model: 'm', effort: 'high', runsIn, launchScope: { id: 'scope', writeRoots: [] }, ...extra });
  const given = { ...runsIn, account: 'f'.repeat(8) + '-0000-4000-8000-000000000000' };
  const created = await create({ accountHome: null, accountKey: CLAUDE_OK, runsIn: given });
  await create({});
  assert.equal(launches[0].env.ANTHROPIC_API_KEY, CLAUDE_OK);
  assert.equal(Object.hasOwn(launches[0].env, 'CLAUDE_CONFIG_DIR'), false, 'a key line runs in no account home');
  assert.equal(Object.hasOwn(launches[1].env, 'ANTHROPIC_API_KEY'), false, 'a start with no key has none');
  assert.ok(!JSON.stringify(launches.map(item => item.args)).includes(CLAUDE_OK), 'the key is in no argument of the command line');
  assert.ok(!JSON.stringify(created, (name, value) => typeof value === 'function' ? undefined : value).includes(CLAUDE_OK), 'the result of the start does not carry the key');
  assert.equal(Object.hasOwn(env, 'ANTHROPIC_API_KEY'), false, 'the service\'s own environment was not changed');
});

test('an account ONEM1ND signed out of is no longer offered to start on', async t => {
  const w = await agents(t);
  assert.equal((await w.send('POST', '/settings/accounts/sign-out', { client: 'claude' })).status, 200);
  assert.deepEqual(await w.clients(), ['codex']);
  const clients = await connectedClients(w.owner());
  assert.deepEqual(clients.map(client => client.id), ['codex']);
});
