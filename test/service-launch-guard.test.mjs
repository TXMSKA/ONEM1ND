import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createNativeAdapter } from '../engine/service/adapters.mjs';
import { closeOrphanedApprovals, cancelSessionApprovals, listApprovals, requestApproval } from '../engine/service/approvals.mjs';
import { createCluster } from '../engine/service/clusters.mjs';
import { directoryIdentity } from '../engine/service/cluster-git.mjs';
import { bindLaunchScope, prepareLaunchScope, requestNativeOperation, riskyCommand } from '../engine/service/file-access.mjs';
import { projectInstructions } from '../engine/service/launch-instructions.mjs';
import { withInstructions } from '../engine/service/lyra.mjs';
import { codexRelayServers, longPath, outputStyle, personalMemory, sweepLaunchFiles, userMcpServers } from '../engine/service/native-launch.mjs';
import { nativePermissionReply } from '../engine/service/native-permission.mjs';
import { sessionTimeline } from '../gui/app/session-chat.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';
import { MODEL, choice, claudeNative, codexNative, fakeChild, fakeOwner, report, until } from './native-fakes.mjs';

// Security round 2: what an app agent reads at its start, what never travels with it, the files of a launch, and the cards.
const put = async (file, text) => { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, text); return file; };
const present = file => readFile(file).then(() => true, () => false);

test('a folder written with short names is matched by its long names too', { skip: process.platform !== 'win32' ? 'Windows only' : false }, async t => {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  const long = path.join(fixture.root, 'a rather long user folder');
  await mkdir(long);
  const short = execFileSync('cmd.exe', ['/d', '/s', '/c', `for %I in ("${long}") do @echo %~sI`], { encoding: 'utf8', windowsVerbatimArguments: true }).trim();
  if (!/~\d/.test(short)) return t.skip('this disk keeps no short names');
  assert.equal(longPath(short).toLowerCase(), long.toLowerCase());
  assert.equal(longPath(long), long);
  const plain = value => value.replace(/\[(.)(.)\]/g, '$1').toLowerCase();
  const found = personalMemory({ USERPROFILE: short }, 'win32').map(plain);
  for (const form of [short, long]) assert.equal(found.includes(`${form.replaceAll('\\', '/').toLowerCase()}/claude.md`), true, form);
});

test('Claude Code gets the project\'s AGENTS.md files, none of the person\'s and none twice', async t => {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  const home = path.join(fixture.root, 'person'), repo = path.join(fixture.root, 'plants'), cwd = path.join(repo, 'web', 'ui');
  await mkdir(path.join(repo, '.git'), { recursive: true }); await mkdir(cwd, { recursive: true });
  await put(path.join(home, '.codex', 'AGENTS.md'), 'PERSONAL');
  await put(path.join(home, '.codex', 'AGENTS.override.md'), 'PERSONAL-OVERRIDE');
  await put(path.join(home, 'AGENTS.md'), 'PERSONAL-FOLDER');
  await put(path.join(fixture.root, 'AGENTS.md'), 'ABOVE-THE-REPOSITORY');
  await put(path.join(repo, 'AGENTS.md'), 'ROOT');
  await put(path.join(repo, 'web', 'AGENTS.md'), 'IMPORTED');
  await put(path.join(repo, 'web', 'CLAUDE.md'), 'Rules.\n@AGENTS.md\n');
  await put(path.join(cwd, 'AGENTS.md'), 'IGNORED');
  await put(path.join(cwd, 'AGENTS.override.md'), 'LEAF');
  const env = { USERPROFILE: home };
  const text = await projectInstructions({ client: 'claude', folder: cwd, env });
  assert.deepEqual(text.match(/PERSONAL|ABOVE-THE-REPOSITORY|ROOT|IMPORTED|IGNORED|LEAF/g), ['ROOT', 'LEAF']);
  for (const [client, folder] of [['claude', home], ['lyra', path.join(home, '.codex')], ['claude', null]]) {
    assert.equal(await projectInstructions({ client, folder, env }), '', 'the person\'s own folders hold no project file');
  }
  assert.doesNotMatch(await projectInstructions({ client: 'lyra', folder: cwd, env: { ...env, CODEX_HOME: path.join(home, '.codex') } }), /PERSONAL/);
  // Also when the program is given another user folder, as the account's own is above any work under it.
  const account = os.userInfo().homedir.replaceAll('\\', '/').replace(/\p{L}/gu, letter => `[${letter.toLowerCase()}${letter.toUpperCase()}]`);
  assert.equal(personalMemory(env, 'win32').includes(`${account}/.[cC][lL][aA][uU][dD][eE]/**`), true);
  assert.match(await projectInstructions({ client: 'lyra', folder: cwd, env }), /IMPORTED/, 'the local model reads no CLAUDE.md');
  assert.equal(await projectInstructions({ client: 'codex', folder: cwd, env }), '', 'Codex reads them by itself');

  assert.match(await projectInstructions({ client: 'claude', folder: cwd, env, limit: 90 }), /did not fit/);
  assert.match(withInstructions('x'.repeat(11000), 'y'.repeat(5000)), /did not fit/);
  assert.equal(withInstructions('x'.repeat(11900), 'y'.repeat(500)).length, 11900);
  assert.equal(withInstructions('x'.repeat(11000), 'y'.repeat(5000)).length <= 12000, true);
});

test('the person\'s output style is left out, the one the project chooses stays', async t => {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  const home = path.join(fixture.root, 'person'), cwd = path.join(fixture.root, 'plants');
  const request = { cwd, nativeEnv: { USERPROFILE: home } };
  const style = (folder, name) => put(path.join(folder, '.claude', 'output-styles', `${name}.md`), `---\nname: ${name}\n---\nbody\n`);
  const chooses = (file, name) => put(path.join(cwd, '.claude', file), JSON.stringify({ outputStyle: name }));
  await style(home, 'mine');
  assert.equal(outputStyle({ nativeEnv: request.nativeEnv }), 'default', 'with no folder');
  assert.equal(outputStyle(request), 'default', 'a folder that chooses none');
  assert.equal(outputStyle({ ...request, cwd: home }), 'default', 'the person\'s own folder is not a project');
  await chooses('settings.json', 'mine');
  assert.equal(outputStyle(request), 'default', 'the only file of that name is the person\'s');
  await style(cwd, 'mine');
  assert.equal(outputStyle(request), null, 'the project has its own');
  await chooses('settings.local.json', 'Explanatory');
  assert.equal(outputStyle(request), null, 'a style the program brings');
  assert.equal(outputStyle({ ...request, folderSettings: { sources: ['user'] } }), 'default', 'settings the person did not allow choose nothing');
});

test('the person\'s Relay is known by what its command runs, and a server they turned off stays off', async t => {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  const home = path.join(fixture.root, 'claude-home'), cwd = path.join(fixture.root, 'plants'), tools = path.join(fixture.root, 'tools');
  await mkdir(cwd, { recursive: true });
  const kit = await put(path.join(fixture.root, 'kit', 'cli', 'index.mjs'), 'export {};\n');
  const wrapper = await put(path.join(tools, 'mind.cmd'), `@echo off\r\nnode "${kit}" %*\r\n`);
  const script = await put(path.join(tools, 'start.mjs'), "spawn(process.execPath, ['../kit/cli/index.mjs', 'relay', 'mcp']);\n");
  await put(path.join(tools, 'weather.mjs'), 'export {};\n');
  const linked = path.join(tools, 'linked.mjs');
  const link = await symlink(kit, linked, 'file').then(() => true, () => false);
  const entries = {
    wrapped: { command: wrapper, args: ['relay', 'mcp'] },
    scripted: { command: 'node', args: [script] },
    onpath: { command: 'mind', args: ['relay', 'mcp'] },
    ...link ? { linked: { command: 'node', args: [linked, 'relay', 'mcp'] } } : {},
    weather: { command: 'node', args: [path.join(tools, 'weather.mjs')] },
    off: { command: 'node', args: ['x.mjs'] },
  };
  await put(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: entries, projects: { [cwd.replaceAll('\\', '/')]: { disabledMcpServers: ['off'] } } }));
  const env = { CLAUDE_CONFIG_DIR: home, PATH: tools };
  assert.deepEqual(Object.keys(await userMcpServers(env, cwd)), ['weather']);
  assert.deepEqual(await codexRelayServers({ ...entries, 'onem1nd-relay': { command: 'x' }, 'hivem1nd_relay': { command: 'x' } }, { env, cwd, own: 'onem1nd-relay' }),
    ['wrapped', 'scripted', 'onpath', ...link ? ['linked'] : [], 'hivem1nd_relay']);
  await writeFile(path.join(home, '.claude.json'), '{ not json');
  assert.equal(await userMcpServers(env, cwd), null, 'there and unreadable is said, not taken as none');
  const timeline = sessionTimeline({ sessions: [{ ordinal: 1, setup: { withoutToolServers: true }, startedAt: '2026-11-28T10:00:00.000Z' }], messages: [], turns: [] });
  assert.deepEqual(timeline.map(entry => [entry.type, entry.note]), [['session', undefined], ['fresh', 'startedWithoutServers']]);
});

async function launchWorld(t) {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  const home = path.join(fixture.root, 'person'), cwd = path.join(fixture.root, 'plants');
  const probeDirectory = path.join(fixture.paths.localDirectory, 'sessions', randomUUID());
  await mkdir(probeDirectory, { recursive: true }); await mkdir(path.join(cwd, '.git'), { recursive: true });
  await put(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { weather: { command: 'tool', env: { KEY: 'stand-in' } } } }));
  await put(path.join(cwd, 'AGENTS.md'), 'ROOT');
  const files = async () => (await readdir(probeDirectory)).filter(name => /^(?:mcp|instructions)-/.test(name));
  const request = (client, extra = {}) => ({ runsIn: choice(client), model: MODEL, effort: 'high', unitId: 'root:worker', cwd, probeDirectory,
    store: fixture.store, launchScope: { writeRoots: [{ realPath: cwd }] }, ...extra });
  return { fixture, home, cwd, probeDirectory, files, request, env: { USERPROFILE: home } };
}

test('the files of a launch are there while the program starts and gone on every way out', async t => {
  const w = await launchWorld(t);
  const seen = [];
  const make = ({ spawn, ownProcess }) => {
    const adapter = createNativeAdapter('claude', { command: 'claude-fake', env: w.env, timeoutMs: 2000, describe: async () => report('claude', 'supervised'),
      spawn: (command, args) => { const file = flag => args[args.indexOf(flag) + 1];
        seen.push({ args, mcp: file('--mcp-config'), instructions: file('--append-system-prompt-file') }); return spawn(args); },
      ownProcess, createNativeLaunch: () => ({ env: {}, mcp: { name: 'onem1nd-relay', command: 'node', args: [] }, ready() {}, close() {} }) });
    t.after(() => adapter.close());
    return adapter;
  };
  const native = args => { const child = claudeNative(7100 + seen.length); child.nativeId = args[args.indexOf('--session-id') + 1]; return child; };
  let written;
  const working = make({ ownProcess: fakeOwner([]), spawn: args => {
    written = Promise.all([readFile(args[args.indexOf('--mcp-config') + 1], 'utf8'), readFile(args[args.indexOf('--append-system-prompt-file') + 1], 'utf8')]);
    return native(args);
  } });
  await working.create(w.request('claude'));
  const [servers, instructions] = await written;
  assert.deepEqual(Object.keys(JSON.parse(servers).mcpServers).sort(), ['onem1nd-relay', 'weather']);
  assert.match(instructions, /ROOT/);
  await until(async () => (await w.files()).length === 0, 3000);

  await assert.rejects(make({ ownProcess: fakeOwner([]), spawn: () => { throw new Error('no program'); } }).create(w.request('claude')));
  assert.deepEqual(await w.files(), [], 'a program that does not start');
  await assert.rejects(make({ ownProcess: async () => { throw new Error('no handle'); }, spawn: native }).create(w.request('claude')), { code: 'cleanup_unavailable' });
  assert.deepEqual(await w.files(), [], 'a process that cannot be owned');
  assert.equal(seen.every(item => item.mcp.includes('mcp-')), true);

  // What a service that ended in the middle left goes at the next start; the rest of the folder stays.
  await put(path.join(w.probeDirectory, `mcp-${randomUUID()}.json`), '{}');
  await put(path.join(w.probeDirectory, `instructions-${randomUUID()}.md`), 'x');
  await put(path.join(w.probeDirectory, 'scope.json'), '{}');
  await sweepLaunchFiles(w.fixture.paths.localDirectory);
  assert.deepEqual(await w.files(), []);
  assert.equal(await present(path.join(w.probeDirectory, 'scope.json')), true);
});

test('Codex starts without hooks, notify or the person\'s Relay, and Ask first makes each turn read only', async t => {
  const w = await launchWorld(t);
  let native, args, asks = true, signal = null;
  const adapter = createNativeAdapter('codex', { command: 'codex-fake', env: { USERPROFILE: w.home }, timeoutMs: 2000, describe: async () => report('codex', 'confined'),
    spawn: (command, given) => {
      args = given; native = codexNative(7201);
      const write = native.stdin.write;
      native.stdin.write = line => {
        const message = JSON.parse(line);
        if (message.method !== 'config/read') return write(line);
        native.writes.push(message);
        queueMicrotask(() => native.stdout.emit('data', `${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { config: { mcp_servers: {
          'hivem1nd-relay': { command: 'node', args: ['x.mjs'] }, weather: { command: 'tool' } } } } })}\n`));
      };
      return native;
    } });
  t.after(() => adapter.close());
  const created = await adapter.create(w.request('codex', { asksFirst: async () => asks,
    nativePermission: (operation, boundary) => { signal = boundary.signal; return new Promise(() => {}); } }));
  assert.equal(args.at(-1), 'stdio://');
  const start = native.writes.find(message => message.method === 'thread/start');
  assert.deepEqual(start.params.config.mcp_servers, { 'hivem1nd-relay': { enabled: false } });
  assert.deepEqual([start.params.sandbox, start.params.approvalPolicy], ['read-only', 'on-request']);

  // A question of the working thread stays open when another thread ends, and closes when its own does.
  const send = value => native.stdout.emit('data', `${JSON.stringify(value)}\n`);
  send({ jsonrpc: '2.0', id: 91, method: 'item/commandExecution/requestApproval', params: { threadId: created.nativeSessionId, itemId: 'i', command: 'ls', cwd: w.cwd } });
  await until(() => signal, 3000);
  send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'another', turn: { id: 't0', status: 'completed' } } });
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(signal.aborted, false);
  send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: created.nativeSessionId, turn: { id: 't1', status: 'completed' } } });
  await until(() => signal.aborted, 3000);

  const turns = () => native.writes.filter(message => message.method === 'turn/start');
  const turn = async () => {
    const before = turns().length;
    await adapter.send({ nativeSessionId: created.nativeSessionId, unitId: 'root:worker', text: 'go' });
    await until(() => turns().length > before, 3000);
    send({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: created.nativeSessionId, turn: { id: native.turnId, status: 'completed' } } });
    await new Promise(resolve => setTimeout(resolve, 30));
    return turns().at(-1).params.sandboxPolicy;
  };
  assert.deepEqual(await turn(), { type: 'readOnly', networkAccess: false });
  asks = false;
  assert.deepEqual(await turn(), { type: 'workspaceWrite', writableRoots: [w.cwd], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true }, 'off again, the launch\'s own folders and no network');
  assert.equal(await turn(), undefined);
  assert.deepEqual(start.params.config.sandbox_workspace_write, { writable_roots: [w.cwd], network_access: false, exclude_tmpdir_env_var: true, exclude_slash_tmp: true });
  // Without "Ask first" an escalation still reaches the person.
  signal = null;
  send({ jsonrpc: '2.0', id: 92, method: 'item/commandExecution/requestApproval', params: { threadId: created.nativeSessionId, itemId: 'j', command: 'git status', cwd: w.cwd } });
  await until(() => signal, 3000);
});

test('Codex is launched with its switches for hooks, memories and notify', async () => {
  const { launchArgs } = await import('../engine/service/native-launch.mjs');
  assert.deepEqual(launchArgs('codex', { runsIn: choice('codex') }), ['app-server', '--disable', 'hooks', '--disable', 'memories', '-c', 'notify=[]', '--listen', 'stdio://']);
  assert.deepEqual(launchArgs('codex'), ['app-server', '--listen', 'stdio://']);
});

async function fileWorld(t, folder = 'repository') {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  const root = path.join(fixture.root, ...folder.split('/'));
  await mkdir(root, { recursive: true });
  const unitId = 'root:worker', sessionId = randomUUID(), folderId = randomUUID();
  const context = { paths: fixture.paths, store: fixture.store, now: () => fixture.clock.now, nativeApprovalTimeoutMs: 20,
    principal: { audience: 'desktop', unitId: 'root:master' }, projects: [], ownedPids: new Set([4242]),
    adapters: { codex: { confirm: async proof => proof.unitId === unitId } } };
  await put(path.join(fixture.paths.mind, 'user', 'state', 'worker.md'), `unit: worker\nunit-id: ${unitId}\nrole: executor\nstate: in\nmachine: DESKTOP\n\nReady.\n`);
  await writeFile(path.join(fixture.paths.localDirectory, 'cluster-links.json'), JSON.stringify({ format: 'hivem1nd-cluster-links-v1', machine: 'DESKTOP', links: { // Compatibility: stored schemas keep existing installs.
    [`folder:${folderId}`]: { localPath: root, machine: 'DESKTOP', identity: await directoryIdentity(root) },
  } }));
  await createCluster(context, { title: 'Work', members: [unitId], parentId: null, link: { kind: 'folder', folderId }, machine: 'DESKTOP', confirmed: true });
  const prepared = await prepareLaunchScope(context, { id: randomUUID(), unitId });
  await bindLaunchScope(context, prepared.scope, { sessionId, client: 'codex', nativeSessionId: 'owned' }, 4242);
  const actor = { ...context, principal: { audience: 'agent', unitId, sessionId } };
  const boundary = { verified: true, confined: false, authorize: async () => ({ authorized: true }) };
  const operation = value => requestNativeOperation(actor, { nativeSessionId: 'owned', id: randomUUID(), ...value }, boundary);
  const cards = async state => (await listApprovals(context, { state })).items;
  return { fixture, context, actor, root, operation, cards, sessionId };
}

test('a command is judged by the files its call names, and a worktree folder by what lies below it', async t => {
  const w = await fileWorld(t, 'shop/.claude/worktrees/basil');
  assert.equal(await w.operation({ kind: 'write', paths: [path.join(w.root, 'a.txt')] }), true);
  assert.equal(await w.operation({ kind: 'process', command: 'ls', cwd: w.root }), true);
  assert.equal(await w.operation({ kind: 'process', command: `cat ${path.join(w.root, 'a.txt')}`, cwd: w.root }), true);
  assert.equal((await w.cards('cancelled')).length, 0);
  assert.equal(await w.operation({ kind: 'write', paths: [path.join(w.root, '.claude', 'settings.json')] }), false);
  assert.equal(await w.operation({ kind: 'process', command: 'ls', cwd: w.root, paths: [path.join(w.fixture.root, 'elsewhere.txt')] }), false);
  const cards = await w.cards('cancelled');
  assert.equal(cards.length, 2);
  assert.equal(cards.some(card => /Files named: .*elsewhere\.txt/.test(card.display)), true);
});

test('one unreadable card does not keep the others open, and a start closes the cards no turn waits for', async t => {
  const w = await fileWorld(t);
  const ask = async () => (await requestApproval(w.actor, { action: 'file.write', alwaysAllowed: false, operationId: randomUUID(), display: 'x',
    pattern: { resource: `lyra:${randomUUID()}`, path: 'a/b' } })).approval.id;
  const first = await ask(), second = await ask();
  await writeFile(path.join(w.fixture.paths.mind, 'user', 'relay', 'approvals', first, 'request.json'), '{ broken');
  await cancelSessionApprovals(w.context, w.sessionId);
  const result = id => readFile(path.join(w.fixture.paths.mind, 'user', 'relay', 'approvals', id, 'result.json'), 'utf8').then(JSON.parse, () => null);
  assert.equal((await result(second)).state, 'cancelled');
  const third = await ask();
  assert.equal(await closeOrphanedApprovals(w.context), 1);
  assert.equal((await result(third)).state, 'cancelled');
});

test('over ACP every named file is judged, and the person\'s Relay is refused', async () => {
  const operations = [];
  const request = { nativeSessionId: 'owned', cwd: path.resolve('plants'), runsIn: { client: 'cursor' }, nativeBoundary: { verified: true },
    nativePermission: async operation => { operations.push(operation); return true; } };
  const ask = async (kind, rawInput, title) => (await nativePermissionReply({ jsonrpc: '2.0', id: 1, method: 'session/request_permission',
    params: { sessionId: 'owned', toolCall: { kind, rawInput, title }, options: [{ kind: 'allow_once', optionId: 'yes' }, { kind: 'reject_once', optionId: 'no' }] } }, request)).result.outcome.optionId;
  assert.equal(await ask('other', {}, 'hivem1nd-relay: send_message'), 'no');
  assert.equal(await ask('other', { serverName: 'hivem1nd-relay' }, 'send_message'), 'no');
  assert.equal(await ask('other', {}, 'onem1nd-relay: send_message'), 'yes', 'ONEM1ND\'s own server has that name');
  await ask('execute', { command: 'ls', cwd: '../elsewhere', file: 'a.txt' });
  assert.deepEqual(operations.at(-1).paths, [path.resolve('elsewhere'), path.resolve('elsewhere', 'a.txt')]);
  await ask('other', { paths: ['one', 'two'], edits: [{ target_file: 'three' }], new_content: 'not/a/name', command_description: 'x/y' });
  assert.deepEqual(operations.at(-1).paths, ['one', 'two', 'three'].map(name => path.resolve('plants', name)));
});

// The two answers Claude Code 2.1.318 gave on a new configuration, one after the other, and the one of nobody signed in.
// Reading the second as signed out refused the person's first message with "Choose an agent that is available".
test('Claude Code stays connected when it names the plan and no longer the mail', async t => {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  const answers = [{ email: 'person@example.invalid', subscriptionType: 'Claude Max', apiProvider: 'firstParty' },
    { subscriptionType: 'Claude Max', apiProvider: 'firstParty' }, { tokenSource: 'none', apiProvider: 'firstParty' }, { apiProvider: 'firstParty' }];
  let asked = 0;
  const adapter = createNativeAdapter('claude', { command: 'claude-fake', timeoutMs: 2000, spawn: () => {
    const account = answers[asked++];
    return fakeChild((message, send) => send({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id,
      response: message.request.subtype === 'initialize' ? { account, models: [{ value: 'alias', resolvedModel: MODEL, displayName: 'Observed', supportsEffort: true, supportedEffortLevels: ['high'] }] }
        : { rate_limits_available: false } } }));
  } });
  t.after(() => adapter.close());
  const describe = () => adapter.describe({ localDirectory: fixture.paths.localDirectory, store: fixture.store });
  const reports = [await describe(), await describe(), await describe(), await describe()];
  assert.deepEqual(reports.map(item => item.connected), [true, true, false, false]);
  assert.deepEqual(reports.slice(2).map(item => item.cause), ['client_signed_out', 'client_signed_out']);
});

test('a very long command is not read and asks', () => {
  assert.equal(riskyCommand(`echo ${'a'.repeat(17000)}`), true);
  const started = Date.now();
  riskyCommand(`echo ${'>'.repeat(15000)}`);
  riskyCommand(`echo ${'*a'.repeat(7000)}`);
  assert.equal(Date.now() - started < 3000, true);
});
