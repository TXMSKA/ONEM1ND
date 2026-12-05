// Task 146, b0: a signed-in Claude Code or Codex shows as connected, with its models, in Settings, Agents.
// The service is started as the app starts it (gui/index.mjs startGui, no adapters option) on a throwaway profile, with a
// stand-in command line that reports itself signed in only when its login marker exists in the home it was given.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { closeGuiHost, startGui } from '../gui/index.mjs';
import { createApi, request } from '../gui/app/api.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

const STAND_IN = String.raw`
const fs = require('node:fs'), path = require('node:path');
const args = process.argv.slice(2);
const log = process.env.STAND_IN_LOG;
const home = process.env.USERPROFILE || process.env.HOME;
const note = text => { if (log) fs.appendFileSync(log, text + '\n'); };
const codex = args[0] === 'app-server';
const dir = codex ? (process.env.CODEX_HOME || path.join(home, '.codex')) : (process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'));
const signedIn = fs.existsSync(path.join(dir, 'login.marker'));
if (args.includes('--version')) { console.log(codex ? 'codex-cli 0.0.1' : '2.1.0 (Claude Code)'); process.exit(0); }
note((codex ? 'codex ' : 'claude ') + (process.env.CLAUDE_CONFIG_DIR || process.env.CODEX_HOME ? 'account-home ' : 'default-home ') + (signedIn ? 'signed-in' : 'signed-out'));
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
let buffer = '';
process.stdin.on('data', chunk => {
  buffer += chunk;
  let at;
  while ((at = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, at); buffer = buffer.slice(at + 1);
    if (!line.trim()) continue;
    const message = JSON.parse(line);
    if (codex) {
      if (message.id == null) continue;
      let result = {};
      if (message.method === 'account/read') result = signedIn ? { account: { type: 'chatgpt' }, requiresOpenaiAuth: true } : { account: null, requiresOpenaiAuth: true };
      if (message.method === 'model/list') result = { data: [{ model: 'stand-in-codex', displayName: 'Stand-in Codex', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }], nextCursor: null };
      send({ jsonrpc: '2.0', id: message.id, result });
    } else if (message.type === 'control_request') {
      const request = message.request ?? {};
      let response = {};
      if (request.subtype === 'initialize') {
        response = { account: signedIn ? { email: 'person@example.test' } : {},
          models: signedIn ? [{ value: 'stand-in-claude', displayName: 'Stand-in Claude', supportsEffort: true, supportedEffortLevels: ['low', 'high'] }] : [] };
      } else if (request.subtype === 'get_usage') response = { rate_limits_available: false };
      send({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response } });
    }
  }
});
process.stdin.on('end', () => process.exit(0));
`;

async function startApp({ claude, codex, extra } = {}) {
  const fixture = await makeCoreFixture({ env: { SystemRoot: process.env.SystemRoot, PATHEXT: process.env.PATHEXT, Path: path.join(process.env.SystemRoot, 'System32') } });
  const tools = path.join(fixture.root, 'tools');
  fs.mkdirSync(tools);
  const script = path.join(tools, 'stand-in.js');
  fs.writeFileSync(script, STAND_IN);
  for (const name of ['claude', 'codex']) fs.writeFileSync(path.join(tools, `${name}.cmd`), `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`);
  const log = path.join(fixture.root, 'stand-in.log');
  fixture.env.ONEM1ND_CLAUDE = path.join(tools, 'claude.cmd');
  fixture.env.ONEM1ND_CODEX = path.join(tools, 'codex.cmd');
  fixture.env.STAND_IN_LOG = log;
  fixture.env.TEMP = path.join(fixture.root, 'temp'); fixture.env.TMP = fixture.env.TEMP; fs.mkdirSync(fixture.env.TEMP);
  const marker = (home, name) => { fs.mkdirSync(path.join(home, name), { recursive: true }); fs.writeFileSync(path.join(home, name, 'login.marker'), 'x'); };
  if (claude) marker(fixture.home, '.claude');
  if (codex) marker(fixture.home, '.codex');
  const homes = {};
  if (extra) {
    homes.signed = path.join(fixture.root, 'extra-signed'); homes.out = path.join(fixture.root, 'extra-out');
    marker(fixture.root, 'extra-signed'); fs.mkdirSync(homes.out);
    fs.writeFileSync(fixture.paths.configFile, JSON.stringify({ format: 'hivem1nd-service-config-v1', mindPath: fixture.paths.mind,
      machine: fixture.machine, origin: { kind: 'folder', path: path.join(fixture.root, 'origin') }, stagingPath: fixture.paths.staging, port: 0 }));
    fs.writeFileSync(path.join(fixture.paths.localDirectory, 'accounts.json'), `${JSON.stringify({ format: 'onem1nd-accounts-v1', confirmed: true, skipped: [],
      accounts: { claude: [{ id: 'work', label: 'Work', home: homes.signed }, { id: 'idle', label: 'Idle', home: homes.out }], codex: [] } })}\n`);
  } else {
    fs.writeFileSync(fixture.paths.configFile, JSON.stringify({ format: 'hivem1nd-service-config-v1', mindPath: fixture.paths.mind,
      machine: fixture.machine, origin: { kind: 'folder', path: path.join(fixture.root, 'origin') }, stagingPath: fixture.paths.staging, port: 0 }));
  }
  const host = await startGui({ mindPath: fixture.paths.mind, env: fixture.env, home: fixture.home, platform: fixture.platform,
    machine: fixture.machine, aclRunner: fixture.store.aclRunner, confineRoot: fixture.root });
  const parsed = new URL(host.url);
  const api = createApi({ location: { origin: parsed.origin, pathname: parsed.pathname, search: parsed.search, hash: parsed.hash },
    history: { replaceState() {} }, fetch: globalThis.fetch.bind(globalThis) });
  const stop = async () => { await host.stop().catch(() => {}); await closeGuiHost().catch(() => {}); await dispose(fixture); };
  const probes = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : []);
  return { host, api, fixture, homes, stop, probes };
}

test('the service started as the app starts it gives its settings owner every native adapter', async () => {
  const app = await startApp({ claude: true });
  try {
    assert.deepEqual(Object.keys(app.host.service.runtime.settingsOwner.adapters).sort(), ['claude', 'codex', 'cursor', 'lyra']);
  } finally { await app.stop(); }
});

test('a signed-in Claude Code and Codex read as connected, with their models, in Settings, Agents', async () => {
  const app = await startApp({ claude: true, codex: true });
  try {
    const body = (await request(app.api, 'GET', '/settings/agents')).data;
    const claude = body.connectedClients.find(item => item.id === 'claude');
    const codex = body.connectedClients.find(item => item.id === 'codex');
    assert.equal(claude?.connected, true, JSON.stringify(body.connectedClients));
    assert.deepEqual(claude.models.map(item => item.id), ['stand-in-claude']);
    assert.equal(codex?.connected, true);
    assert.deepEqual(codex.models.map(item => item.id), ['stand-in-codex']);
    assert.ok(app.probes().includes('claude default-home signed-in'), app.probes().join(' | '));
    assert.ok(app.probes().includes('codex default-home signed-in'));
    // The same answer on a later read, and after Scan (the list is built from the same owner).
    const again = (await request(app.api, 'GET', '/settings/agents')).data;
    assert.deepEqual(again.connectedClients.map(item => item.id).sort(), ['claude', 'codex']);
  } finally { await app.stop(); }
});

test('an agent that is not signed in is not listed as connected, and the probe still ran', async () => {
  const app = await startApp({ claude: false, codex: false });
  try {
    const body = (await request(app.api, 'GET', '/settings/agents')).data;
    assert.deepEqual(body.connectedClients.filter(item => ['claude', 'codex'].includes(item.id)), []);
    assert.ok(app.probes().includes('claude default-home signed-out'), app.probes().join(' | '));
    assert.ok(app.probes().includes('codex default-home signed-out'));
  } finally { await app.stop(); }
});

test('a home entered through the accounts record is probed with its own home', async () => {
  const app = await startApp({ claude: true, extra: true });
  try {
    const body = (await request(app.api, 'GET', '/settings/agents')).data;
    const claude = body.connectedClients.find(item => item.id === 'claude');
    assert.equal(claude?.connected, true);
    assert.deepEqual((claude.accounts ?? []).map(item => item.id), ['work']);
    assert.deepEqual(claude.accounts[0].models.map(item => item.id), ['stand-in-claude']);
    assert.ok(app.probes().includes('claude account-home signed-in'), app.probes().join(' | '));
    assert.ok(app.probes().includes('claude account-home signed-out'));
  } finally { await app.stop(); }
});
