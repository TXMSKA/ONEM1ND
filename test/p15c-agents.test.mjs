import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createNativeAdapter, sanitizeSessionTranscript } from '../engine/service/adapters.mjs';
import { addKey, keyForLaunch, removeKey, replaceKey } from '../engine/service/api-keys.mjs';
import { connectedClients } from '../engine/service/settings.mjs';
import { createStore } from '../engine/service/store.mjs';
import { stubAclRunner } from '../engine/service/security.mjs';
import { providerChoices } from '../gui/app/session-setup.mjs';
import { providerRows } from '../gui/app/settings-agents.mjs';
import { agentsWorld } from './agents-standin.mjs';

// P15 QA round: a key handed to a running program stays masked until every session started with it ended; signing out of the default
// account leaves the provider's other accounts; each accepted key is its own line.

async function room() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'p15c-'));
  await Promise.all([mkdir(path.join(root, 'mind')), mkdir(path.join(root, 'local'))]);
  const store = createStore({ root, mindPath: path.join(root, 'mind'), localDirectory: path.join(root, 'local'), autoRecover: false });
  store.aclRunner = stubAclRunner();
  const sealed = new Map();
  return { root, store, paths: { localDirectory: path.join(root, 'local'), machine: 'P15C' }, keyFetch: async () => ({ status: 200, ok: true }),
    keySeal: async bytes => { const text = Buffer.from(bytes).toString('utf8'); const id = Buffer.from(`k${sealed.size}`).toString('base64'); sealed.set(id, text); return id; },
    keyUnseal: async id => Buffer.from(sealed.get(id)) };
}
const KEY_A = ['sk', 'ant', 'AAAA0123456789abcdefghij'].join('-');
const KEY_B = ['sk', 'ant', 'BBBB0123456789abcdefghij'].join('-');
const masked = value => sanitizeSessionTranscript({ text: value }).text === '[redacted]';

test('a key handed to a running program stays masked after removal until every session started with it has ended', async () => {
  const context = await room();
  const key = await addKey(context, { name: 'One', value: KEY_A });
  const releases = [];
  const first = await keyForLaunch(context, 'claude', key.id, { release: give => releases.push(give) });
  const second = await keyForLaunch(context, 'claude', key.id, { release: give => releases.push(give) });
  assert.deepEqual([first, second], [KEY_A, KEY_A]);
  await removeKey(context, key.id);
  assert.equal(masked(KEY_A), true, 'removed while two sessions run: still masked');
  releases[0]();
  releases[0]();
  assert.equal(masked(KEY_A), true, 'the first session ended (twice told): the second still holds it');
  releases[1]();
  assert.equal(masked(KEY_A), false, 'the last session ended: the removed key is out of the list');
  // A key that was never handed to a program leaves the list at once.
  const idle = await addKey(context, { name: 'Two', value: KEY_B });
  assert.equal(masked(KEY_B), true);
  await removeKey(context, idle.id);
  assert.equal(masked(KEY_B), false);
});

test('a key replaced while a session runs keeps the old value masked until that session ends, and the new one is masked at once', async () => {
  const context = await room();
  const key = await addKey(context, { name: 'One', value: KEY_A });
  let release;
  await keyForLaunch(context, 'claude', key.id, { release: give => { release = give; } });
  await replaceKey(context, key.id, { value: KEY_B });
  assert.deepEqual([masked(KEY_A), masked(KEY_B)], [true, true]);
  release();
  assert.deepEqual([masked(KEY_A), masked(KEY_B)], [false, true]);
  // The same value saved again while a session still runs is not taken out when that session ends.
  const again = await addKey(context, { name: 'Three', value: KEY_A });
  let hold;
  await keyForLaunch(context, 'claude', again.id, { release: give => { hold = give; } });
  await removeKey(context, again.id);
  await addKey(context, { name: 'Four', value: KEY_A });
  hold();
  assert.equal(masked(KEY_A), true, 'saved again: still masked');
});

test('a started program holds its key\'s lease until the process closes', async () => {
  const context = await room();
  const key = await addKey(context, { name: 'One', value: KEY_A });
  let release;
  await keyForLaunch(context, 'claude', key.id, { release: give => { release = give; } });
  const hold = { release };
  const spawned = [];
  const spawn = (command, args, options) => {
    const proc = new EventEmitter(); proc.stdout = new EventEmitter(); proc.stderr = new EventEmitter(); proc.pid = 5151; proc.exitCode = null; spawned.push(proc);
    const id = args[args.indexOf('--session-id') + 1];
    proc.stdin = { write() { queueMicrotask(() => proc.stdout.emit('data', `${JSON.stringify({ type: 'system', subtype: 'init', session_id: id, model: 'm' })}\n`)); }, end() {} };
    proc.kill = () => { proc.killed = true; proc.exitCode = 0; proc.emit('exit', 0); proc.emit('close', 0); };
    return proc;
  };
  const report = { id: 'claude', title: 'claude', connected: true, scopeEnforced: true, boundary: 'confined', models: [{ id: 'm', title: 'm', efforts: ['high'], modes: [] }], quota: { remainingPercent: null, period: null, known: false } };
  const adapter = createNativeAdapter('claude', { command: 'known-client', env: { PATH: process.env.PATH ?? '' }, spawn, describe: async () => report, timeoutMs: 1000,
    enforceScope: async launch => ({ verified: true, spawn: () => spawn(launch.command, launch.args, launch.options) }) });
  const runsIn = { client: 'claude', model: 'm', effort: 'high', mode: null };
  await adapter.create({ unitId: 'root:worker', cwd: context.root, model: 'm', effort: 'high', runsIn, launchScope: { id: 'scope', writeRoots: [] }, accountKey: KEY_A, accountKeyHold: hold });
  assert.equal(hold.attached, true, 'the lease is tied to the process');
  await removeKey(context, key.id);
  assert.equal(masked(KEY_A), true, 'the program still runs');
  spawned[0].kill();
  assert.equal(masked(KEY_A), false, 'the process closed: the lease is let go');
  adapter.close();
});

test('signing out of the default account leaves the provider\'s other accounts connected, probed and offered', async () => {
  const context = await room();
  const studio = path.join(context.root, 'studio');
  const report = { id: 'codex', title: 'OpenAI', connected: true, scopeEnforced: true, models: [{ id: 'm', title: 'Model', efforts: ['high'], modes: [] }] };
  context.adapters = { codex: { describe: async input => input.accountHome === undefined || input.accountHome === null ? report : { ...report, models: [{ id: 'studio-model', title: 'S', efforts: ['high'], modes: [] }] } } };
  const file = path.join(context.paths.localDirectory, 'accounts.json');
  const record = { format: 'onem1nd-accounts-v1', confirmed: true, signedOut: [], accounts: { codex: [{ id: 'studio', label: 'Studio', home: studio }] } };
  await writeFile(file, JSON.stringify(record));
  assert.deepEqual((await connectedClients(context))[0].accounts.map(item => item.id), ['studio']);
  await writeFile(file, JSON.stringify({ ...record, signedOut: ['codex:default'] }));
  const [codex] = await connectedClients(context);
  assert.deepEqual([codex.models, codex.accounts.map(item => [item.id, item.models.map(model => model.id)])], [[], [['studio', ['studio-model']]]], 'no model of its own, Studio on its own models');
  // Studio signed out too: the client is gone.
  await writeFile(file, JSON.stringify({ ...record, signedOut: ['codex:default', 'codex:studio'] }));
  assert.deepEqual(await connectedClients(context), []);
  // Studio signed out and the default in: the default stays.
  await writeFile(file, JSON.stringify({ ...record, signedOut: ['codex:studio'] }));
  const [only] = await connectedClients(context);
  assert.deepEqual([only.models.length, only.accounts], [1, undefined]);
});

test('the lists draw it: the default row is signed out, Studio signed in, and the New agent card offers Studio only', () => {
  const world = agentsWorld({ providers: [{ id: 'claude', accounts: [{ id: 'default', label: 'Ana' }, { id: 'studio', label: 'Studio' }] }] });
  // The service's answer: no model of its own, Studio on its own.
  const client = { ...world.agents.connectedClients[0], models: [] };
  const rows = providerRows({ agents: { ...world.agents, connectedClients: [client] }, accounts: world.accounts }, 'en');
  assert.deepEqual(rows.map(row => [row.account, row.state]), [['default', 'out'], ['studio', 'in']]);
  assert.equal(rows[0].sub, 'No account');
  const list = providerChoices({ items: world.agents.items, clients: [client], language: 'en' });
  assert.deepEqual(list.map(item => [item.id, item.state]), [['claude:studio', 'ready'], ['claude', 'signed-out']], 'rows that can answer come first');
  assert.equal(list[1].canSignIn, true);
});

test('each accepted key is a line of its own: the ready one first, one without models reads Key saved and is not available', () => {
  const model = [{ id: 'm', title: 'Model', efforts: ['high'], modes: [] }];
  const keys = [{ id: 'k-empty', name: 'Empty', provider: 'claude', state: 'saved', models: [] }, { id: 'k-good', name: 'Good', provider: 'claude', state: 'saved', models: model },
    { id: 'k-old', name: 'Old', provider: 'claude', state: 'rejected', models: [] }];
  const rows = providerChoices({ items: [{ id: 'claude', found: true }], keys, language: 'en' }).filter(row => row.key);
  assert.deepEqual(rows.map(row => [row.account, row.state, row.available, row.detail]), [['k-good', 'ready', true, 'Key saved'], ['k-empty', 'saved', false, 'Key saved']]);
  assert.notEqual(rows[0].id, rows[1].id);
  assert.match(rows[0].title, /Good/);
  // One accepted key keeps the board's single line; only rejected keys read Rejected; none reads No key.
  assert.deepEqual(providerChoices({ items: [{ id: 'claude', found: true }], keys: [keys[1]], language: 'en' }).filter(row => row.key).map(row => [row.id, row.title]), [['claude:key', 'Claude API']]);
  assert.deepEqual(providerChoices({ items: [{ id: 'claude', found: true }], keys: [keys[2]], language: 'en' }).filter(row => row.key).map(row => [row.state, row.detail]), [['rejected', 'Rejected']]);
  assert.deepEqual(providerChoices({ items: [{ id: 'claude', found: true }], keys: [], language: 'en' }).filter(row => row.key).map(row => [row.state, row.detail]), [['none', 'No key']]);
});
