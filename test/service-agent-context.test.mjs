import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createNativeAdapter, enqueueStart, readStartRequest, stopSession } from '../engine/service/adapters.mjs';
import { contextBootstrap } from '../engine/service/chats.mjs';
import { compactContext, readContext } from '../engine/service/context.mjs';
import { hashBytes } from '../engine/service/identity.mjs';
import { openLyraAdapter } from '../engine/service/lyra.mjs';
import { openLedger } from '../engine/sync/limits.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';
import { cursorNative, fakeOwner, MODEL, report } from './native-fakes.mjs';
import { startInstalled } from './installed-program.mjs';

// Decision 29: an agent ONEM1ND opens gets the M1ND from ONEM1ND (its unit, rules, role and state) when it starts, when it
// goes on with an earlier conversation and when its context is replaced. Claude Code and Codex are the installed programs
// against a stand-in model on this computer: no account, nothing sent outside. Lyra and Cursor are stand-ins.
const UNIT = 'project:shop:executor-shop';
const CLAUDE = process.env.APPDATA ? path.join(process.env.APPDATA, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe') : '';
const CODEX = process.env.APPDATA ? path.join(process.env.APPDATA, 'npm', 'node_modules', '@openai', 'codex', 'node_modules', '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe') : '';
const CURRENT = 'This is your current ONEM1ND context';
const marks = text => [...new Set(String(text).match(/MARK-[A-Z]+/g) ?? [])].map(mark => mark.slice(5)).sort();
const all = state => ['ROLE', 'RULES', state];

// Owns a real program: stopping it waits until it has ended.
const owner = async child => {
  let ended = child.exitCode !== null;
  const gone = new Promise(resolve => ended ? resolve() : child.once('exit', () => { ended = true; resolve(); }));
  const identity = `real:${child.pid}`;
  return { identity, verify: async () => !ended, onExit: listener => { child.once('exit', listener); return () => child.off('exit', listener); },
    stop: async () => { child.kill(); await gone; return { acknowledged: true }; }, cleanup: async () => ({ closed: ended, identity }), stopStep: async () => ({ acknowledged: false }) };
};

async function until(check, limit = 30000) {
  const end = Date.now() + limit;
  while (Date.now() < end) { const value = await check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error('The condition did not become true in time.');
}

// A M1ND whose rules, role and state each carry a mark; the state's mark changes between starts.
async function mind(t, root = null) {
  const fixture = await makeCoreFixture();
  const closers = [];
  t.after(async () => { for (const close of closers.reverse()) await close(); await dispose(fixture); });
  const context = { ...fixture, now: () => fixture.clock.now };
  const put = async (relative, text) => { const file = path.join(fixture.paths.mind, relative); await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, text); };
  await put('rules.md', 'MARK-RULES\n');
  await put('roles/executor.md', 'MARK-ROLE\n');
  const state = (mark, extra = '') => put('user/projects/shop/state/executor-shop.md', `unit: executor-shop\nunit-id: ${UNIT}\nrole: executor\n${extra}state: in\nmachine: DESKTOP\n\n${mark}\n`);
  await state('MARK-STATEONE');
  const repo = root ?? path.join(fixture.root, 'repo');
  await mkdir(path.join(repo, '.git'), { recursive: true });
  return { fixture, context, closers, repo, state, bootstrap: client => contextBootstrap(context, UNIT, { client }) };
}

// The stand-in model: every request is kept, and answered with one short message.
async function standIn(t, events) {
  const requests = [];
  const server = http.createServer((request, response) => {
    let text = '';
    request.on('data', chunk => { text += chunk; });
    request.on('end', () => {
      if (!/\/v1\/messages(?!\/count_tokens)|responses/.test(request.url)) { response.writeHead(200, { 'content-type': 'application/json' }); return response.end('{"input_tokens":1}'); }
      requests.push(text);
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const event of events(JSON.parse(text), requests.length)) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      response.end();
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { requests, origin: `http://127.0.0.1:${server.address().port}` };
}

test('Claude Code has the M1ND context at the start, after it compacts and when it goes on with the conversation', { skip: !CLAUDE || !existsSync(CLAUDE) ? 'Claude Code is not installed here' : false, timeout: 180000 }, async t => {
  // The program holds its folders until it has ended, so they have their own place.
  const root = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-context-'));
  const world = await mind(t, path.join(root, 'repo'));
  // The programs end first: the closers run from the last to the first.
  world.closers.push(() => rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  const model = await standIn(t, (body, count) => [
    { type: 'message_start', message: { id: `msg_${count}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '<summary>short</summary>' } },
    { type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } }, { type: 'message_stop' },
  ]);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(ANTHROPIC|CLAUDE|CODEX|CURSOR|OPENAI)/i.test(key)));
  Object.assign(env, { USERPROFILE: root, HOME: root, CLAUDE_CONFIG_DIR: path.join(root, 'home'), ANTHROPIC_BASE_URL: model.origin, ANTHROPIC_API_KEY: 'sk-ant-local-stand-in', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });
  await mkdir(env.CLAUDE_CONFIG_DIR, { recursive: true });
  const name = 'claude-haiku-4-5-20251001';
  const open = async (retainedContext) => {
    const results = [];
    const adapter = createNativeAdapter('claude', { command: CLAUDE, env, timeoutMs: 60000, ownProcess: owner, spawn: (command, args, options) => startInstalled('claude', root, command, args, options),
      describe: async () => ({ ...report('claude', 'supervised'), models: [{ id: name, title: name, efforts: ['low'], modes: [] }] }) });
    world.closers.push(() => adapter.close());
    // The files of a launch are written inside the store's own folders.
    const probe = path.join(world.fixture.root, `scope-${randomUUID()}`);
    await mkdir(probe, { recursive: true });
    const created = await adapter.create({ unitId: UNIT, cwd: world.repo, probeDirectory: probe, store: world.fixture.store, model: name, effort: 'low', runMode: 'chat', accountHome: env.CLAUDE_CONFIG_DIR,
      runsIn: { client: 'claude', model: name, effort: 'low', mode: null }, bootstrap: await world.bootstrap('claude'), retainedContext,
      workTranscript: value => { if (value.type === 'result') results.push(value); } });
    const turn = async text => {
      // The first turn is the one the start opened.
      const wanted = text === null ? 1 : results.length + 1;
      if (text !== null) await adapter.send({ nativeSessionId: created.nativeSessionId, text });
      await until(() => results.length >= wanted);
      return JSON.parse(model.requests.at(-1));
    };
    return { adapter, created, turn };
  };

  const first = await open(null);
  const started = await first.turn(null);
  assert.deepEqual(marks(JSON.stringify(started.system)), all('STATEONE'), 'in the system prompt');
  assert.match(JSON.stringify(started.system), /executor-shop/);
  assert.deepEqual(marks(JSON.stringify(started.messages)), [], 'and not a second time');
  await first.turn('/compact');
  const compacted = await first.turn('go on');
  assert.deepEqual(marks(JSON.stringify(compacted)), all('STATEONE'), 'still there after compacting');

  await world.state('MARK-STATETWO');
  const resumed = await open({ threadId: first.created.nativeSessionId, messages: [] });
  assert.equal(resumed.created.resumed, 'native');
  const again = await resumed.turn(null);
  const said = JSON.stringify(again.messages.at(-1));
  assert.ok(said.includes(CURRENT));
  assert.deepEqual(marks(said), all('STATETWO'), 'said again in the reopened conversation');
  await resumed.turn('/compact');
  const later = await resumed.turn('go on');
  assert.deepEqual(marks(JSON.stringify(later)), all('STATETWO'), 'and only the new one once it compacts');
});

test('Codex has the M1ND context at the start, when it goes on with the conversation and in a replaced thread', { skip: !CODEX || !existsSync(CODEX) ? 'Codex is not installed here' : false, timeout: 180000 }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-context-'));
  const world = await mind(t, path.join(root, 'repo'));
  // The programs end first: the closers run from the last to the first.
  world.closers.push(() => rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  const model = await standIn(t, (body, count) => {
    const item = { type: 'message', id: `msg_${count}`, role: 'assistant', content: [{ type: 'output_text', text: 'done' }] };
    return [{ type: 'response.created', response: { id: `resp_${count}` } }, { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { id: `resp_${count}`, output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } }];
  });
  const home = path.join(root, '.codex');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'config.toml'), `model_provider = "stand"\n[model_providers.stand]\nname = "stand"\nbase_url = "${model.origin}/v1"\nwire_api = "responses"\nenv_key = "STAND_KEY"\n`);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(ANTHROPIC|CLAUDE|CODEX|CURSOR|OPENAI)/i.test(key)));
  Object.assign(env, { CODEX_HOME: home, USERPROFILE: root, HOME: root, STAND_KEY: 'local-stand-in' });
  const name = 'gpt-5.1-codex';
  const open = async (retainedContext) => {
    const ended = [];
    const adapter = createNativeAdapter('codex', { command: CODEX, env, timeoutMs: 60000, ownProcess: owner, spawn: (command, args, options) => startInstalled('codex', root, command, args, options),
      describe: async () => ({ id: 'codex', title: 'Codex', connected: true, scopeEnforced: true, boundary: 'confined', models: [{ id: name, title: name, efforts: ['low'], modes: [] }] }) });
    world.closers.push(() => adapter.close());
    // The files of a launch are written inside the store's own folders.
    const probe = path.join(world.fixture.root, `scope-${randomUUID()}`);
    await mkdir(probe, { recursive: true });
    const created = await adapter.create({ unitId: UNIT, cwd: world.repo, probeDirectory: probe, store: world.fixture.store, model: name, effort: 'low', runMode: 'chat', accountHome: home,
      runsIn: { client: 'codex', model: name, effort: 'low', mode: null }, bootstrap: await world.bootstrap('codex'), retainedContext,
      launchScope: { writeRoots: [], readRoots: [] }, workTranscript: value => { if (value.method === 'turn/completed') ended.push(value); } });
    const proof = { nativeSessionId: created.nativeSessionId, unitId: UNIT };
    const turn = async text => {
      const before = ended.length;
      assert.deepEqual(await adapter.send({ ...proof, text }), { submitted: true });
      await until(() => ended.length > before);
      return model.requests.at(-1);
    };
    return { adapter, created, proof, turn };
  };

  const first = await open(null);
  const started = await first.turn('go');
  assert.deepEqual(marks(started), all('STATEONE'));
  assert.match(started, /executor-shop/);

  await world.state('MARK-STATETWO');
  const resumed = await open({ threadId: first.created.nativeSessionId, messages: [] });
  assert.equal(resumed.created.resumed, 'native');
  const again = await resumed.turn('go');
  assert.ok(again.includes(CURRENT));
  assert.ok(marks(again).includes('STATETWO'), 'the context of this start is in the reopened thread');

  await world.state('MARK-STATETHREE');
  const requestId = randomUUID();
  const replacement = await resumed.adapter.prepareContext({ ...resumed.proof, requestId, summary: null, bootstrap: await world.bootstrap('codex') });
  assert.equal(await resumed.adapter.commitContext({ ...resumed.proof, requestId, replacement }), true);
  assert.deepEqual(marks(await resumed.turn('go')), all('STATETHREE'), 'a replaced thread has the context read then');
});

test('Cursor has the M1ND context in every prompt, after a start, a reopening and a replacement', async t => {
  const world = await mind(t);
  let native;
  const open = async retainedContext => {
    const adapter = createNativeAdapter('cursor', { command: 'cursor-fake', describe: async () => report('cursor', 'supervised'), ownProcess: fakeOwner([]),
      spawn: () => (native = cursorNative(7100)), timeoutMs: 5000 });
    world.closers.push(() => adapter.close());
    const created = await adapter.create({ unitId: UNIT, cwd: world.repo, model: MODEL, effort: 'high', runsIn: { client: 'cursor', model: MODEL, effort: 'high', mode: null },
      bootstrap: await world.bootstrap('cursor'), retainedContext });
    const proof = { nativeSessionId: created.nativeSessionId, unitId: UNIT };
    const turn = async text => {
      const sent = adapter.send({ ...proof, text });
      const prompt = await until(() => native.writes.filter(message => message.method === 'session/prompt' && message.params.prompt[0].text.endsWith(text)).at(-1));
      native.finishPrompt('end_turn');
      await sent;
      return prompt.params.prompt[0].text;
    };
    return { adapter, created, proof, turn };
  };

  const first = await open(null);
  assert.deepEqual(marks(await first.turn('one')), all('STATEONE'));
  assert.deepEqual(marks(await first.turn('two')), all('STATEONE'), 'in the second prompt too');
  assert.match(await first.turn('three'), /executor-shop/);

  await world.state('MARK-STATETWO');
  const resumed = await open({ messages: [{ role: 'user', content: 'remember basil' }] });
  assert.equal(resumed.created.resumed, 'kept');
  const again = await resumed.turn('four');
  assert.deepEqual(marks(again), all('STATETWO'));
  assert.match(again, /remember basil/);

  await world.state('MARK-STATETHREE');
  const requestId = randomUUID();
  // The replacement is a new conversation of Cursor: the stand-in gives it a session of its own.
  const replacement = await resumed.adapter.prepareContext({ ...resumed.proof, requestId, summary: null, bootstrap: await world.bootstrap('cursor') });
  assert.equal(await resumed.adapter.commitContext({ ...resumed.proof, requestId, replacement }), true);
  assert.deepEqual(marks(await resumed.turn('five')), all('STATETHREE'));
});

test('Lyra has the M1ND context with every turn, after a start, a new start with its kept conversation and a replacement', async t => {
  const world = await mind(t);
  const { fixture } = world;
  const context = { ...fixture, now: () => fixture.clock.now, ownedPids: new Set(), ownedExecutions: new Set(), principal: { audience: 'desktop', unitId: 'root:master' }, adapters: {},
    beat: { state: 'running', heartbeatAt: new Date(fixture.clock.now).toISOString() }, projects: [{ name: 'shop', localPath: world.repo }] };
  context.paths = { ...context.paths, origin: path.join(fixture.root, 'origin') };
  context.store.ownedExecutions = context.ownedExecutions;
  context.ledger = openLedger({ store: fixture.store, paths: fixture.paths, now: context.now, machine: fixture.machine });
  const runsIn = 'runs-in: {"client":"lyra","model":"lyra-base","effort":null,"mode":"normal"}\nfresh: false\n';
  await world.state('MARK-STATEONE', runsIn);
  const calls = [];
  const adapter = openLyraAdapter({ store: fixture.store, deadlineMs: 5000,
    discover: async () => ({ home: `fixture-${randomUUID()}`, port: 8123, pid: 7777, startedAt: '2026-10-14T00:00:00Z' }),
    tokens: { get: async () => 'a'.repeat(43) }, fetch: async (url, init) => {
      const route = new URL(url).pathname, body = init.body ? JSON.parse(init.body) : null;
      if (route === '/v1/apps/current') return Response.json({ id: 'hivem1nd', kind: 'app', status: 'granted', scopes: ['chat', 'models', 'tools'] }); // Compatibility: Lyra app grants retain their registered identity.
      if (route === '/v1/models') return Response.json({ ollama: { running: true }, installed: [{ name: 'lyra-base' }], modes: { fast: { model: 'lyra-base' }, normal: { model: 'lyra-base' }, thinking: { model: 'lyra-thinking' } } });
      if (route === '/v1/tools') return Response.json(body.tools);
      if (route !== '/v1/chat') throw new Error('An unsupported Lyra endpoint was used.');
      calls.push(body);
      const events = [{ type: 'start', mode: 'normal', model: 'lyra-base', provider: 'local', fellBack: false }, { type: 'text', text: 'Ready.' }, { type: 'done' }];
      return new Response(events.map(event => JSON.stringify(event)).join('\n') + '\n', { headers: { 'content-type': 'application/x-ndjson' } });
    } });
  context.adapters.lyra = adapter;
  world.closers.push(() => adapter.close());
  const file = path.join(fixture.paths.mind, 'user', 'projects', 'shop', 'state', 'executor-shop.md');
  const start = async () => {
    const before = calls.length;
    const launched = await enqueueStart(context, { unitId: UNIT, runMode: 'chat', prompt: 'Read current rules.', stateRevision: hashBytes(await readFile(file)) });
    let result;
    await until(async () => { result = await readStartRequest(context, launched.request.id, { readOnly: true }); return result.result?.state === 'started'; });
    const proof = { nativeSessionId: result.current.nativeSessionId };
    await until(async () => calls.length > before && (await adapter.observe(proof)).activity === 'idle');
    return { sessionId: result.result.sessionId, proof };
  };
  const turn = async (proof, text) => {
    const before = calls.length;
    assert.equal((await adapter.send({ ...proof, unitId: UNIT, text })).submitted, true);
    await until(async () => calls.length > before && (await adapter.observe(proof)).activity === 'idle');
    return calls.at(-1);
  };

  const first = await start();
  assert.deepEqual(marks(calls.at(-1).context), all('STATEONE'));
  assert.match(calls.at(-1).context, /executor-shop/);
  assert.deepEqual(marks((await turn(first.proof, 'go on')).context), all('STATEONE'));
  await stopSession(context, first.sessionId, { confirmed: true });

  fixture.clock.now += 1000;
  await world.state('MARK-STATETWO', runsIn);
  const second = await start();
  assert.deepEqual(marks(calls.at(-1).context), all('STATETWO'));
  assert.ok(calls.at(-1).messages.some(message => message.content === 'go on'), 'with the earlier conversation');

  await world.state('MARK-STATETHREE', runsIn);
  const initial = await readContext(context, second.sessionId);
  await compactContext(context, second.sessionId, { expectedRevision: initial.revision });
  await context.store.contextJobs?.get(second.sessionId);
  assert.equal((await readContext(context, second.sessionId)).operation.state, 'applied');
  assert.deepEqual(marks((await turn(second.proof, 'after the replacement')).context), all('STATETHREE'));
});

// Decision 28: a personal instruction file stays out. Claude Code also reads the AGENTS.md of every folder above its own, and
// an agent's private folder lies inside the user folder, so the one there is excluded by name.
test('Claude Code is not given the AGENTS.md of the user folder', { skip: !CLAUDE || !existsSync(CLAUDE) ? 'Claude Code is not installed here' : false, timeout: 180000 }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-context-'));
  const world = await mind(t, path.join(root, 'repo'));
  world.closers.push(() => rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  await writeFile(path.join(root, 'AGENTS.md'), 'MARK-PERSONAL\n');
  await writeFile(path.join(world.repo, 'AGENTS.md'), 'MARK-PROJECT\n');
  const work = path.join(root, 'work', 'session');
  await mkdir(work, { recursive: true });
  const model = await standIn(t, (body, count) => [
    { type: 'message_start', message: { id: `msg_${count}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
    { type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } }, { type: 'message_stop' },
  ]);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(ANTHROPIC|CLAUDE|CODEX|CURSOR|OPENAI)/i.test(key)));
  Object.assign(env, { USERPROFILE: root, HOME: root, CLAUDE_CONFIG_DIR: path.join(root, 'home'), ANTHROPIC_BASE_URL: model.origin, ANTHROPIC_API_KEY: 'sk-ant-local-stand-in', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });
  await mkdir(env.CLAUDE_CONFIG_DIR, { recursive: true });
  const name = 'claude-haiku-4-5-20251001';
  for (const cwd of [work, world.repo]) {
    const results = [];
    const adapter = createNativeAdapter('claude', { command: CLAUDE, env, timeoutMs: 60000, ownProcess: owner, spawn: (command, args, options) => startInstalled('claude', root, command, args, options),
      describe: async () => ({ ...report('claude', 'supervised'), models: [{ id: name, title: name, efforts: ['low'], modes: [] }] }) });
    world.closers.push(() => adapter.close());
    const probe = path.join(world.fixture.root, `scope-${randomUUID()}`);
    await mkdir(probe, { recursive: true });
    await adapter.create({ unitId: UNIT, cwd, probeDirectory: probe, store: world.fixture.store, model: name, effort: 'low', runMode: 'chat', accountHome: env.CLAUDE_CONFIG_DIR,
      runsIn: { client: 'claude', model: name, effort: 'low', mode: null }, bootstrap: await world.bootstrap('claude'), workTranscript: value => { if (value.type === 'result') results.push(value); } });
    await until(() => results.length >= 1);
    const seen = JSON.stringify(JSON.parse(model.requests.at(-1)));
    // Nothing of an AGENTS.md above the folder reaches the program, whether from the user folder of the run or of the account.
    assert.equal(seen.includes('MARK-PERSONAL'), false, `the user folder's file reached an agent working in ${path.basename(cwd)}`);
    assert.equal(/Contents of [^"]*Users(\\\\|\/)[^\\\/"]+(\\\\|\/)AGENTS\.md/.test(seen), false, 'the account folder\'s file reached it');
    assert.equal(seen.includes('MARK-PROJECT'), cwd === world.repo, 'the project\'s own stays');
  }
});
