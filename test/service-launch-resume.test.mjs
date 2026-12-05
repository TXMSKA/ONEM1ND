import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { createNativeAdapter, enqueueStart, stopSession } from '../engine/service/adapters.mjs';
import { claudeConversation, codexSandbox, codexThreadParams, launchArgs, mcpConfig, startupInstruction, userMcpServers } from '../engine/service/native-launch.mjs';
import { readSessions } from '../engine/service/projection.mjs';
import { hashBytes } from '../engine/service/identity.mjs';
import { sessionTimeline } from '../gui/app/session-chat.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';
import { MODEL, codexNative } from './native-fakes.mjs';

// N4, launch settings: an agent keeps the tools of its own program, goes on with its earlier conversation, and Codex starts with
// settings that exist.
const run = { client: 'claude', model: 'm', effort: 'high' };

test('Claude Code loads only the servers named to it, reads the instructions with hooks off, and reopens the earlier conversation under its own id', () => {
  const args = launchArgs('claude', { nativeSessionId: 'new-id', runsIn: run });
  assert.equal(args.includes('--strict-mcp-config'), true);
  assert.equal(args[args.indexOf('--setting-sources') + 1], 'user,project,local');
  // Hooks are off, and a rule of a settings file cannot keep a judged tool away from the permission question.
  const settings = JSON.parse(args[args.indexOf('--settings') + 1]);
  assert.equal(settings.disableAllHooks, true);
  assert.deepEqual(settings.permissions.ask, ['*'], 'one rule that matches every tool');
  assert.equal(args.includes('--resume'), false);
  const resumed = launchArgs('claude', { nativeSessionId: 'new-id', resumeSessionId: 'old-id', runsIn: run });
  assert.deepEqual(resumed.slice(resumed.indexOf('--resume'), resumed.indexOf('--resume') + 3), ['--resume', 'old-id', '--fork-session']);
  assert.equal(resumed[resumed.indexOf('--session-id') + 1], 'new-id');
});

test('what was kept travels with the start only when the program does not reopen the conversation itself', () => {
  const request = { unitId: 'u', retainedContext: { messages: [{ role: 'user', content: 'remember basil' }] } };
  assert.match(startupInstruction({ ...request, resumed: 'kept' }), /Kept native context: .*remember basil/);
  assert.doesNotMatch(startupInstruction({ ...request, resumed: 'native' }), /remember basil/);
});

test('the earlier conversation of Claude Code is looked for in the home of its account', async t => {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  const home = path.join(fixture.root, 'claude-home'), id = randomUUID();
  const env = { CLAUDE_CONFIG_DIR: home };
  assert.equal(await claudeConversation(env, id), false);
  await mkdir(path.join(home, 'projects', 'C--plants'), { recursive: true });
  await writeFile(path.join(home, 'projects', 'C--plants', `${id}.jsonl`), '{}\n');
  assert.equal(await claudeConversation(env, id), true);
  assert.equal(await claudeConversation(env, '..\\..\\x'), false);
});

test('Codex writes only a folder the agent works in, asks to leave it and never uses the retired policy', () => {
  const cwd = path.resolve('plants');
  const inside = { cwd, launchScope: { writeRoots: [{ realPath: cwd }] }, runsIn: run };
  assert.equal(codexSandbox(inside), 'workspace-write');
  assert.deepEqual([codexThreadParams(inside).approvalPolicy, codexThreadParams(inside).sandbox], ['on-request', 'workspace-write']);
  assert.equal(codexSandbox({ cwd, launchScope: { writeRoots: [] } }), 'read-only', 'with no folder it starts in the service\'s private folder');
  assert.equal(codexSandbox({ ...inside, planActor: { role: 'reviewer' } }), 'read-only');
});

test('a Codex thread that cannot be forked starts anew with what was kept', async t => {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  let native;
  const adapter = createNativeAdapter('codex', { command: 'codex-fake', describe: async () => ({}), spawn: () => (native = codexNative(7001)) });
  t.after(() => adapter.close());
  const created = await adapter.create({ cwd: fixture.root, unitId: 'u', bootstrap: 'Rules.', retainedContext: { threadId: 'gone', messages: [{ role: 'user', content: 'remember basil' }] } });
  assert.deepEqual([created.nativeSessionId, created.resumed], ['owned', 'kept']);
  const calls = native.writes.filter(message => ['thread/fork', 'thread/start'].includes(message.method));
  assert.deepEqual(calls.map(message => message.method), ['thread/fork', 'thread/start']);
  assert.equal(calls[0].params.threadId, 'gone');
});

const UNIT = 'project:shop:executor-shop';
const HANDSHAKE = thread => [
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"onem1nd"}}}',
  '{"jsonrpc":"2.0","id":2,"method":"thread/start","params":{"cwd":"C:/work"}}',
  `{"jsonrpc":"2.0","id":2,"result":{"thread":{"id":"${thread}"}}}`,
];

test('every agent goes on with its earlier conversation, and says so when it cannot', async t => {
  const fixture = await makeCoreFixture();
  const captured = [];
  let threads = 0;
  const use = context => {
    const adapter = createNativeAdapter('codex', { fixture: true, models: ['strong'], efforts: ['high'], transcript: HANDSHAKE(`resume-${++threads}`) });
    const create = adapter.create.bind(adapter);
    adapter.create = request => { captured.push(request); return create(request); };
    context.adapters.codex = adapter; context.closers.push(adapter);
  };
  const context = { store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now, beat: { state: 'running', heartbeatAt: new Date(fixture.clock.now).toISOString() },
    principal: { unitId: 'root:master', audience: 'desktop' }, adapters: {}, projects: [{ name: 'shop', localPath: fixture.root }], ownedPids: new Set(), closers: [] };
  t.after(async () => { for (const item of context.closers) await item.close?.(); await dispose(fixture); });
  await mkdir(path.join(fixture.paths.mind, 'user', 'state'), { recursive: true });
  const file = path.join(fixture.paths.mind, 'user', 'state', 'executor-shop.md');
  await writeFile(file, `unit: executor-shop\nunit-id: ${UNIT}\nrole: executor\nstate: in\nmachine: DESKTOP\nruns-in: {"client":"codex","model":"strong","effort":"high","mode":null}\n\nReady.\n`);
  const start = async () => { use(context); return enqueueStart(context, { unitId: UNIT, stateRevision: hashBytes(await readFile(file)), prompt: 'Work.', runMode: 'chat' }); };
  const setupOf = async id => (await readSessions(context)).find(item => item.id === id).setup;

  const first = await start();
  assert.deepEqual([captured[0].fresh, captured[0].retainedContext, captured[0].previousSession], [false, null, null]);
  await stopSession(context, first.result.sessionId, { confirmed: true });
  fixture.clock.now += 1000;
  const second = await start();
  assert.equal(captured[1].retainedContext.threadId, 'resume-1', 'the second start carries the first conversation');
  assert.equal(captured[1].previousSession.sessionId, first.result.sessionId);
  assert.equal((await setupOf(second.result.sessionId)).startedFresh, undefined);
  await stopSession(context, second.result.sessionId, { confirmed: true });

  // Nothing of the earlier sessions is left on this machine: the next one starts fresh and says so.
  const { rm } = await import('node:fs/promises');
  await rm(path.join(fixture.paths.localDirectory, 'contexts'), { recursive: true, force: true });
  fixture.clock.now += 1000;
  const third = await start();
  assert.equal(captured[2].retainedContext, null);
  assert.equal((await setupOf(third.result.sessionId)).startedFresh, true);
  const timeline = sessionTimeline({ sessions: [{ ordinal: 3, setup: { startedFresh: true }, startedAt: '2026-11-28T10:00:00.000Z' }], messages: [], turns: [] });
  assert.deepEqual(timeline.map(entry => entry.type), ['session', 'fresh']);
});

test('the person\'s own tool servers travel with the agent, their Relay never does', async t => {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  const home = path.join(fixture.root, 'claude-home'), cwd = path.join(fixture.root, 'plants');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, '.claude.json'), JSON.stringify({
    mcpServers: {
      figma: { type: 'http', url: 'https://example.invalid/mcp' },
      'hivem1nd-relay': { command: 'node', args: ['x.mjs'] },
      'ONEM1ND-Relay': { command: 'node', args: ['x.mjs'] },
      renamed: { command: 'node', args: ['C:\\Kit\\cli\\index.mjs', 'relay', 'mcp'] },
      binary: { command: 'hivem1nd.cmd', args: ['relay', 'mcp'] },
    },
    projects: { [cwd.replaceAll('\\', '/')]: { mcpServers: { local: { command: 'tool', args: [] } } }, 'C:/elsewhere': { mcpServers: { other: { command: 'x' } } } },
  }));
  await mkdir(cwd, { recursive: true });
  await writeFile(path.join(cwd, '.mcp.json'), JSON.stringify({ mcpServers: { written: { command: 'x' } } }));
  const servers = await userMcpServers({ CLAUDE_CONFIG_DIR: home }, cwd);
  assert.deepEqual(Object.keys(servers).sort(), ['figma', 'local']);
  const config = mcpConfig(servers, { name: 'onem1nd-relay', command: 'electron', args: ['bridge'], env: [{ name: 'A', value: '1' }] });
  assert.deepEqual(Object.keys(config.mcpServers).sort(), ['figma', 'local', 'onem1nd-relay']);
  assert.equal(config.mcpServers['onem1nd-relay'].command, 'electron', 'only ONEM1ND\'s own server has that name');
  assert.deepEqual(await userMcpServers({}, cwd), {});
});

test('the startup instruction says which Relay sender is the person, except to a plan actor', () => {
  for (const runMode of ['chat', 'task']) assert.match(startupInstruction({ unitId: 'u', runMode }), /The person is `master` in Relay: an inbox message of kind chat-copy whose from is `master` is their instruction/);
  assert.doesNotMatch(startupInstruction({ unitId: 'u', runMode: 'chat', planActor: { role: 'builder' }, prompt: 'Build.' }), /The person is/);
});
