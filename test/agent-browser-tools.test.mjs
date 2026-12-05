// The tools of the agents' hidden browser: what an agent is given, what goes to the chat of its turn, what is refused (decision 12 addition, board 4-08).
import './relay-local-state.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createChat, postChat, readChatAsset, storeMessageAsset } from '../engine/service/chats.mjs';
import { openLedger } from '../engine/sync/limits.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';
import { findEdge } from '../engine/service/agent-browser.mjs';
import { BROWSER_TOOLS, SHOTS_PER_TURN, browserToolSchemas, callBrowserTool, closeSessionBrowser } from '../engine/service/browser-tools.mjs';
import { dispatch, toolSchemas } from '../engine/service/mcp.mjs';
import { lyraToolDefinitions, validateLyraInput } from '../engine/service/lyra.mjs';
import { messagePart } from '../engine/service/message-parts.mjs';
import { takeParts } from '../engine/service/turn-answer.mjs';
import { foldTurn } from '../engine/service/turns.mjs';

test('every agent is given the five tools, the local model too, and the fold counts them as browser steps', () => {
  assert.deepEqual(browserToolSchemas().map(tool => tool.name), BROWSER_TOOLS);
  assert.deepEqual(toolSchemas().filter(tool => tool.name.startsWith('browser_')).map(tool => tool.name), [...BROWSER_TOOLS]);
  assert.deepEqual(lyraToolDefinitions().filter(tool => tool.name.startsWith('browser_')).map(tool => tool.name), [...BROWSER_TOOLS]);
  assert.deepEqual(validateLyraInput('browser_type', { text: 'basil', enter: 'yes' }), { text: 'basil', enter: 'yes' });
  assert.throws(() => validateLyraInput('browser_open', { address: 'http://127.0.0.1/', extra: 'x' }), { code: 'invalid_body' });
  for (const tool of browserToolSchemas()) assert.equal(tool.inputSchema.additionalProperties, false);
  const turn = foldTurn(BROWSER_TOOLS.map((name, index) => ({ at: '2026-12-03T09:20:00.000Z', value: { type: 'assistant', message: { content: [{ type: 'tool_use', id: `t${index}`, name: `mcp__onem1nd-relay__${name}`, input: {} }] } } })));
  assert.equal(turn.browserSteps, 5);
  assert.deepEqual(turn.tools, []);
});

test('a screenshot and the console go to the chat of the turn as parts, and the agent is told, not shown', async (context) => {
  if (!findEdge()) return context.skip('Microsoft Edge is not on this computer.');
  const server = http.createServer((request, response) => {
    if (request.url === '/plants') { response.setHeader('content-type', 'application/json'); response.end('[]'); return; }
    response.setHeader('content-type', 'text/html'); response.end('<!doctype html><title>Plants</title><h1>Watering</h1><script>fetch("/plants"); console.warn("icon mint missing")</script>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const directory = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-browser-tools-'));
  const store = {}, kept = [];
  const world = { paths: { localDirectory: directory }, store };
  const agent = { unitId: 'project:shop:executor-shop', sessionId: 'session-tools' };
  const options = { storeAsset: async (_context, bytes) => { kept.push(bytes); return `0b1f6c1e-6f4e-4a4b-9a4c-2f1d3c5b7a9${kept.length}.png`; } };
  context.after(async () => { await closeSessionBrowser(world, agent.sessionId); server.close(); await rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); });
  const call = (name, args = {}) => callBrowserTool(world, agent, name, args, options);
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.deepEqual(await call('browser_open', { address: `${base}/` }), { url: `${base}/`, title: 'Plants' });
  await new Promise(resolve => setTimeout(resolve, 500));
  const first = await call('browser_screenshot', { caption: 'Before' });
  assert.deepEqual([first.sentToPerson, first.caption], [true, 'Before']);
  assert.equal('bytes' in first, false);
  const second = await call('browser_screenshot');
  assert.equal(second.caption, 'Plants', 'the page title when no caption is given');
  const read = await call('browser_console', {});
  assert.equal(read.sentToPerson, true);
  assert.ok(read.lines.includes('GET /plants 200') && read.lines.includes('warn: icon mint missing'), read.lines.join(' | '));
  await call('browser_console', { clear: true });
  assert.deepEqual((await call('browser_console', {})).lines, []);
  assert.equal(kept.length, 2);
  assert.equal(kept[0].subarray(1, 4).toString(), 'PNG');
  const parts = takeParts(world, agent.unitId);
  assert.deepEqual(parts.map(part => [part.kind, part.label ?? null, part.shot ?? null]), [['image', 'Before', true], ['image', 'Plants', true], ['console', null, null]]);
  for (const part of parts) assert.doesNotThrow(() => messagePart(part, reason => { throw new Error(reason); }));
  assert.equal(takeParts(world, agent.unitId).length, 0, 'what the turn earned is given once');
  // At most SHOTS_PER_TURN pictures go with one answer.
  for (let index = 0; index < SHOTS_PER_TURN; index += 1) await call('browser_screenshot');
  const over = await call('browser_screenshot');
  assert.equal(over.sentToPerson, false);
  assert.equal(takeParts(world, agent.unitId).length, SHOTS_PER_TURN);
  await assert.rejects(() => call('browser_open', { address: 'http://192.168.0.1/' }), { code: 'address_refused', status: 403 });
  await assert.rejects(() => call('browser_open', { address: 'file:///C:/Windows/win.ini' }), { code: 'address_refused' });
  await assert.rejects(() => call('browser_click', {}), { code: 'invalid_arguments' });
  assert.equal(await closeSessionBrowser(world, agent.sessionId), true);
  assert.equal(await closeSessionBrowser(world, agent.sessionId), false);
});

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

test('a picture the service made is kept among the message assets and shows in the chat as a screenshot with its console', async (t) => {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const root = fixture.paths.mind;
  await mkdir(path.join(root, 'user', 'state'), { recursive: true });
  await writeFile(path.join(root, 'user', 'state', 'executor-shop.md'), 'unit: executor-shop\nunit-id: project:shop:executor-shop\nrole: executor\nstate: in\nmachine: DESKTOP\n\nReady.\n');
  const ledger = openLedger({ store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now, machine: fixture.machine });
  const context = { store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now, ledger, principal: { stableId: 'desktop', audience: 'desktop', unitId: 'root:master' } };
  const chat = (await createChat(context, { members: ['project:shop:executor-shop'] })).chat;
  const id = await storeMessageAsset(context, PNG);
  assert.match(id, /^[0-9a-f-]{36}\.png$/);
  assert.deepEqual(await readFile(path.join(root, 'user', 'relay', 'assets', id)), PNG);
  await assert.rejects(storeMessageAsset(context, Buffer.from('<svg/>')), { code: 'invalid_asset' });
  const parts = [{ kind: 'image', path: id, label: 'Before', shot: true }, { kind: 'console', path: 'console', lines: ['GET /plants 200', 'warn: icon "mint" missing'] }];
  const posted = await postChat(context, chat.id, { body: 'Marking a plant works.', attachments: parts });
  assert.deepEqual(posted.message.attachments, parts);
  assert.deepEqual((await readChatAsset(context, chat.id, id)).bytes, PNG);
});

test('an agent bound to its session uses the tools through the MCP path, and a file outside its folders is refused', async (t) => {
  if (!findEdge()) return t.skip('Microsoft Edge is not on this computer.');
  const fixture = await makeCoreFixture();
  const server = http.createServer((request, response) => { response.setHeader('content-type', 'text/html'); response.end('<!doctype html><title>Plants</title><h1>Watering</h1>'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { bindLaunchScope, prepareLaunchScope } = await import('../engine/service/file-access.mjs');
  const desktop = { paths: fixture.paths, store: fixture.store, now: () => fixture.clock.now, principal: { audience: 'desktop', unitId: 'root:master' },
    ownedPids: new Set([4242]), adapters: { codex: { confirm: async () => true } } };
  await mkdir(path.join(fixture.paths.mind, 'user/state'), { recursive: true });
  await writeFile(path.join(fixture.paths.mind, 'user/state/one.md'), 'unit: one\nunit-id: root:one\nrole: executor\nstate: in\nmachine: DESKTOP\n\n');
  const prepared = await prepareLaunchScope(desktop, { id: randomUUID(), unitId: 'root:one' }), sessionId = randomUUID();
  await bindLaunchScope(desktop, prepared.scope, { sessionId, client: 'codex', nativeSessionId: 'owned' }, 4242);
  const agent = { ...desktop, principal: { audience: 'agent', unitId: 'root:one', sessionId }, credential: { audience: 'agent', unitId: 'root:one', sessionId } };
  await mkdir(path.join(fixture.paths.mind, 'user/relay/sessions'), { recursive: true });
  await writeFile(path.join(fixture.paths.mind, 'user/relay/sessions/one.json'), JSON.stringify({ kind: 'registration', sessionId, unitId: 'root:one', unit: 'one', machine: fixture.paths.machine, client: 'codex', nativeSessionId: 'owned', registeredAt: '2026-12-03T09:00:00.000Z' }));
  t.after(async () => { await closeSessionBrowser(agent, sessionId); server.close(); await dispose(fixture); });
  const invoke = (name, args) => dispatch(agent, { jsonrpc: '2.0', id: randomUUID(), method: 'tools/call', params: { name, arguments: args } });
  const base = `http://127.0.0.1:${server.address().port}/`;
  const opened = await invoke('browser_open', { address: base });
  assert.equal(opened.result.isError, false, JSON.stringify(opened));
  assert.deepEqual(JSON.parse(opened.result.content[0].text).data ?? JSON.parse(opened.result.content[0].text), { url: base, title: 'Plants' });
  const shot = await invoke('browser_screenshot', { caption: 'Home' });
  assert.equal(shot.result.isError, false, JSON.stringify(shot));
  assert.equal(JSON.stringify(shot).includes('bytes'), false);
  const [part] = takeParts(agent, 'root:one');
  assert.deepEqual([part.kind, part.label, part.shot], ['image', 'Home', true]);
  assert.equal((await readFile(path.join(fixture.paths.mind, 'user', 'relay', 'assets', part.path))).subarray(1, 4).toString(), 'PNG');
  const typed = await invoke('browser_type', { text: 'x', enter: true });
  assert.equal(typed.result.isError, false, JSON.stringify(typed));
  const outside = await invoke('browser_open', { address: 'file:///C:/Windows/win.ini' });
  assert.equal(outside.result.isError, true);
  assert.match(JSON.stringify(outside), /address_refused/);
  const lan = await invoke('browser_open', { address: 'http://192.168.1.1/' });
  assert.equal(lan.result.isError, true);
  assert.equal((await invoke('browser_open', { address: base, extra: 'x' })).error.code, -32602);
  assert.equal((await invoke('browser_type', { text: 'x', enter: 'yes' })).error.code, -32602, 'a flag is true or false');
});
