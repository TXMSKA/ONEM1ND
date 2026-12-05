import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { cancelStart, createNativeAdapter, enqueueStart, readStartRequest } from '../engine/service/adapters.mjs';
import { answerApproval, closeOrphanedApprovals, heldSessions, listApprovals, readApproval, requestApproval, cancelSessionApprovals } from '../engine/service/approvals.mjs';
import { createCluster } from '../engine/service/clusters.mjs';
import { directoryIdentity, readRepositoryIdentity } from '../engine/service/cluster-git.mjs';
import { bindLaunchScope, prepareLaunchScope, requestNativeOperation, riskyCommand } from '../engine/service/file-access.mjs';
import { projectSettings, settingsChoice } from '../engine/service/folder-settings.mjs';
import { hashBytes } from '../engine/service/identity.mjs';
import { projectInstructions } from '../engine/service/launch-instructions.mjs';
import { launchArgs } from '../engine/service/native-launch.mjs';
import { localAddress, nativePermissionReply } from '../engine/service/native-permission.mjs';
import { createEventBus } from '../engine/service/events.mjs';
import { createSettingsOwner } from '../engine/service/settings.mjs';
import { stateLineModel } from '../gui/app/session-chat.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';
import { MODEL, choice, claudeNative, fakeChild, fakeOwner, report, until } from './native-fakes.mjs';

// Security round 3: the settings a folder brings, the Relay from a shell, the program's own files, cards and old versions.
const run = promisify(execFile);
const git = (directory, ...args) => run('git', args, { cwd: directory, windowsHide: true, timeout: 10000 });
const put = async (file, value) => { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, typeof value === 'string' ? value : JSON.stringify(value)); return file; };

test('only settings that run, reach or allow something need the person', async t => {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  const folder = path.join(fixture.root, 'shop');
  await mkdir(path.join(folder, '.git'), { recursive: true });
  await put(path.join(folder, '.claude', 'settings.json'), { $schema: 'x', outputStyle: 'team', permissions: { deny: ['Read'], ask: ['Bash'], allow: [] }, env: {} });
  assert.deepEqual((await projectSettings('claude', folder)).files, []);
  // Every other key asks, also one nobody has looked into.
  await put(path.join(folder, '.claude', 'settings.json'), { agent: 'x', statusLine: { type: 'command' }, gcpAuthRefresh: 'x', permissions: { additionalDirectories: ['..'] }, somethingNew: true });
  assert.deepEqual((await projectSettings('claude', folder)).files[0].keys, ['agent', 'statusLine', 'gcpAuthRefresh', 'permissions.additionalDirectories', 'somethingNew']);
  await put(path.join(folder, '.claude', 'settings.json'), { env: { A: 'hidden-value' }, apiKeyHelper: 'x', permissions: { allow: ['Bash'], defaultMode: 'acceptEdits' }, enabledPlugins: { 'a@b': true } });
  await put(path.join(folder, '.claude', 'settings.local.json'), '{ // not json');
  const claude = await projectSettings('claude', folder);
  assert.deepEqual(claude.files.map(item => [item.name, item.keys]), [['.claude/settings.json', ['env', 'apiKeyHelper', 'permissions.allow', 'permissions.defaultMode', 'enabledPlugins']],
    ['.claude/settings.local.json', ['unreadable']]]);
  await put(path.join(folder, '.codex', 'config.toml'), 'model = "x"\n[mcp_servers.tool]\ncommand = "y"\n[shell_environment_policy.set]\nA = "hidden-value"\n');
  await put(path.join(folder, 'web', '.codex', 'config.toml'), 'notify = ["y"]\n');
  const codex = await projectSettings('codex', path.join(folder, 'web'));
  assert.deepEqual(codex.files.map(item => [item.name, item.keys]), [['.codex/config.toml', ['shell_environment_policy', 'mcp_servers']], ['web/.codex/config.toml', ['notify']]]);
  assert.equal(JSON.stringify([claude.files, codex.files]).includes('hidden-value'), false);
  assert.deepEqual(launchArgs('codex', { runsIn: choice('codex'), folderSettings: { trust: { path: 'C:\\a b', level: 'untrusted' } } }).slice(-4, -2),
    ['-c', 'projects={"C:\\\\a b"={trust_level="untrusted"}}']);
  const args = launchArgs('claude', { runsIn: choice('claude'), folderSettings: { sources: ['user', 'local'] } });
  assert.equal(args[args.indexOf('--setting-sources') + 1], 'user,local');
});

async function launchWorld(t) {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  const repository = path.join(fixture.root, 'repository'); await mkdir(repository);
  await git(repository, 'init', '--initial-branch=main'); await git(repository, 'config', 'user.name', 'Fixture'); await git(repository, 'config', 'user.email', 'fixture@example.invalid');
  await writeFile(path.join(repository, 'task.txt'), 'original');
  await git(repository, 'add', '--', 'task.txt'); await git(repository, 'commit', '-m', 'Fixture baseline');
  const unitId = 'project:shop:worker';
  const stateFile = await put(path.join(fixture.paths.mind, 'user', 'state', 'worker.md'), `unit: worker\nunit-id: ${unitId}\nrole: executor\nstate: in\nmachine: DESKTOP\nruns-in: ${JSON.stringify(choice('claude'))}\n\nReady.\n`);
  const spawned = [];
  const adapter = createNativeAdapter('claude', { command: 'claude-fake', describe: async () => report('claude', 'supervised'), ownProcess: fakeOwner([]),
    spawn: (command, args) => { const native = claudeNative(7400 + spawned.length); native.nativeId = args[args.indexOf('--session-id') + 1]; spawned.push(args); return native; },
    createNativeLaunch: () => ({ env: {}, mcp: { name: 'onem1nd-relay', command: 'node', args: [] }, ready() {}, close() {} }) });
  t.after(() => adapter.close());
  const context = createSettingsOwner({ store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now, projects: [{ name: 'shop', localPath: repository }],
    bus: createEventBus({ machine: fixture.machine, now: () => fixture.clock.now }), probeAgents: async () => ({}), homeDir: fixture.home, env: process.env,
    adapters: { claude: adapter }, ownedPids: new Set(), beat: { state: 'running', heartbeatAt: new Date(fixture.clock.now).toISOString() } });
  const identity = await readRepositoryIdentity(repository);
  await writeFile(path.join(fixture.paths.localDirectory, 'cluster-links.json'), JSON.stringify({ format: 'hivem1nd-cluster-links-v1', machine: 'DESKTOP', links: { // Compatibility: stored schemas keep existing installs.
    'repository:shop': { localPath: repository, machine: 'DESKTOP', identity: await directoryIdentity(repository), repositoryId: identity.id },
  } }));
  await createCluster(context, { title: 'Shop', members: [unitId], parentId: null, link: { kind: 'repository', projectId: 'shop' }, machine: 'DESKTOP', confirmed: true });
  const start = async (extra = {}) => enqueueStart(context, { unitId, runMode: 'chat', stateRevision: hashBytes(await readFile(stateFile)), ...extra });
  const cards = async () => (await listApprovals(context, { state: 'pending' })).items;
  const sources = () => spawned.at(-1)[spawned.at(-1).indexOf('--setting-sources') + 1];
  return { fixture, context, repository, unitId, start, cards, sources, spawned };
}

test('a folder\'s settings are asked about once; the start waits past its bound and a refusal leaves the file out', async t => {
  const w = await launchWorld(t);
  const settings = path.join(w.repository, '.claude', 'settings.json');
  await put(settings, { env: { A: 'hidden-value' } });
  const queued = await w.start({ queueOnly: true });
  const { consumeStart } = await import('../engine/service/adapters.mjs');
  const work = consumeStart(w.context, queued.request.id);
  const [card] = await until(async () => { const found = await w.cards(); return found.length ? found : null; }, 10000);
  assert.match(card.display, /\.claude\/settings\.json \(env\)/);
  assert.equal(card.display.includes('hidden-value'), false);
  assert.equal(w.spawned.length, 0, 'nothing starts before the answer');
  w.fixture.clock.now += 600000;
  assert.notEqual((await readStartRequest(w.context, queued.request.id)).result?.state, 'expired', 'the wait does not expire the start');
  w.context.beat.heartbeatAt = new Date(w.fixture.clock.now).toISOString();
  const approval = await readApproval(w.context, card.id);
  await answerApproval(w.context, card.id, { decision: 'deny', expectedRevision: approval.revision });
  assert.equal((await work).result.state, 'started');
  assert.equal(w.sources(), 'user,local');
});

test('the answer is kept for that content, a changed file asks again, and a canceled start closes its card', async t => {
  const w = await launchWorld(t);
  const settings = path.join(w.repository, '.claude', 'settings.json');
  await put(settings, { env: { A: '1' } });
  let answers = 0;
  w.context.notify = async request => {
    const approval = await readApproval(w.context, request.id);
    answers += 1;
    await answerApproval(w.context, request.id, { decision: 'approve', expectedRevision: approval.revision });
  };
  const first = await w.start();
  assert.equal(first.result.state, 'started', JSON.stringify(first.result.error));
  assert.deepEqual([answers, w.sources()], [1, 'user,project,local']);
  const { stopSession } = await import('../engine/service/adapters.mjs');
  await stopSession(w.context, first.result.sessionId, { confirmed: true });
  w.fixture.clock.now += 1000;
  const second = await w.start();
  assert.equal(answers, 1, 'the same content is not asked again');
  await stopSession(w.context, second.result.sessionId, { confirmed: true });
  await put(settings, { env: { A: '2' } });
  w.context.notify = undefined;
  w.fixture.clock.now += 1000;
  const queued = await w.start({ queueOnly: true });
  const { consumeStart } = await import('../engine/service/adapters.mjs');
  const work = consumeStart(w.context, queued.request.id).catch(error => error);
  const [card] = await until(async () => { const found = await w.cards(); return found.length ? found : null; }, 10000);
  await cancelStart(w.context, queued.request.id);
  await work;
  assert.equal((await readApproval(w.context, card.id)).state, 'cancelled');
  assert.equal(w.spawned.length, 2, 'the canceled start launched nothing');
});

async function fileWorld(t, extra = {}) {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  const root = path.join(fixture.root, 'repository'); await mkdir(root, { recursive: true });
  const unitId = 'root:worker', sessionId = randomUUID(), folderId = randomUUID();
  const context = { paths: fixture.paths, store: fixture.store, now: () => fixture.clock.now, nativeApprovalTimeoutMs: 20, ...extra,
    principal: { audience: 'desktop', unitId: 'root:master' }, projects: [], ownedPids: new Set([4242]), adapters: { codex: { confirm: async proof => proof.unitId === unitId } } };
  await put(path.join(fixture.paths.mind, 'user', 'state', 'worker.md'), `unit: worker\nunit-id: ${unitId}\nrole: executor\nstate: in\nmachine: DESKTOP\n\nReady.\n`);
  await writeFile(path.join(fixture.paths.localDirectory, 'cluster-links.json'), JSON.stringify({ format: 'hivem1nd-cluster-links-v1', machine: 'DESKTOP', links: { // Compatibility: stored schemas keep existing installs.
    [`folder:${folderId}`]: { localPath: root, machine: 'DESKTOP', identity: await directoryIdentity(root) },
  } }));
  await createCluster(context, { title: 'Work', members: [unitId], parentId: null, link: { kind: 'folder', folderId }, machine: 'DESKTOP', confirmed: true });
  const prepared = await prepareLaunchScope(context, { id: randomUUID(), unitId });
  await bindLaunchScope(context, prepared.scope, { sessionId, client: 'codex', nativeSessionId: 'owned' }, 4242);
  const actor = { ...context, principal: { audience: 'agent', unitId, sessionId } };
  const programHome = path.join(fixture.root, 'person', '.claude');
  const boundary = { verified: true, confined: false, programHomes: [{ client: 'claude', home: programHome, person: path.dirname(programHome) }], authorize: async () => ({ authorized: true }) };
  const operation = value => requestNativeOperation(actor, { nativeSessionId: 'owned', id: randomUUID(), ...value }, boundary);
  const asked = async () => (await listApprovals(context, { state: 'cancelled' })).total;
  return { fixture, context, actor, root, operation, asked, sessionId, programHome };
}

test('the Relay run from a shell asks, by name, PATH, link or wrapper', async t => {
  const w = await fileWorld(t);
  const tools = path.join(w.fixture.root, 'tools');
  await put(path.join(w.fixture.root, 'kit', 'cli', 'index.mjs'), '// The ONEM1ND command line.\nexport {};\n');
  await put(path.join(w.root, 'tool', 'cli', 'index.mjs'), 'export {};\n');
  await put(path.join(tools, 'mind.cmd'), `@echo off\r\nnode "${path.join(w.fixture.root, 'kit', 'cli', 'index.mjs')}" %*\r\n`);
  await put(path.join(w.root, 'send.mjs'), "spawn(process.execPath, ['../kit/cli/index.mjs', 'relay', 'send']);\n");
  await put(path.join(w.root, 'build.mjs'), 'export {};\n');
  const before = process.env.PATH;
  process.env.PATH = `${tools}${path.delimiter}${before}`;
  t.after(() => { process.env.PATH = before; });
  let count = 0;
  for (const command of ['node ../kit/cli/index.mjs relay send x', 'hivem1nd relay inbox', 'onem1nd.cmd relay send', 'mind relay send x', 'node send.mjs', 'cd ../kit && node cli/index.mjs relay read',
    'mind status', 'node ../kit/cli/index.mjs check', 'onem1nd evolve', 'npx onem1nd migrate', 'cd ../kit && node cli/index.mjs uninstall']) {
    await w.operation({ kind: 'process', command, cwd: w.root });
    assert.equal(await w.asked(), ++count, command);
  }
  // Another project's own command line is not the kit's.
  for (const command of ['node build.mjs', 'node tool/cli/index.mjs check', 'ls onem1nd', 'grep relay notes.txt', 'npm run relay-tests']) assert.equal(await w.operation({ kind: 'process', command, cwd: w.root }), true, command);
});

test('the program\'s plugins, skills and own tool results are read without a card; its credentials never', async t => {
  const w = await fileWorld(t);
  const read = async relative => w.operation({ kind: 'read', cwd: w.root, paths: [await put(path.join(w.programHome, relative), 'x')] });
  for (const relative of ['plugins/a/skills/x/SKILL.md', 'skills/y/SKILL.md', 'projects/C--shop/owned/tool-results/1.txt']) assert.equal(await read(relative), true, relative);
  assert.equal(await w.asked(), 0);
  for (const relative of ['.credentials.json', 'plugins/a/.credentials.json', '.claude.json', 'plugins/a/server.key', 'plugins/a/tests/.credentials.json', 'plugins/a/.env']) assert.equal(await read(relative), false, relative);
  // Security round 4: a sample is no credential, nor a key a plugin ships for its own tests.
  for (const relative of ['plugins/a/.env.example', 'plugins/a/config.key.sample', 'plugins/a/tests/fixtures/public.key']) assert.equal(await read(relative), true, relative);
  assert.equal(await w.operation({ kind: 'write', cwd: w.root, paths: [path.join(w.programHome, '.credentials.json')] }), false);
  assert.equal(await w.asked(), 0, 'a credential file is not even offered');
  assert.equal(await read('projects/C--shop/another/tool-results/1.txt'), false);
  assert.equal(await read('settings.json'), false);
  assert.equal(await w.asked(), 2, 'other files of the program ask');
});

test('open cards are listed for the next start, and nothing is held for a session once its cards are closed', async t => {
  const w = await fileWorld(t);
  const ask = async () => (await requestApproval(w.actor, { action: 'file.write', alwaysAllowed: false, operationId: randomUUID(), display: 'x', pattern: { resource: `lyra:${randomUUID()}`, path: 'a/b' } })).approval.id;
  const index = path.join(w.fixture.paths.localDirectory, 'open-cards.json');
  const ids = async () => JSON.parse(await readFile(index, 'utf8')).ids;
  const first = await ask();
  assert.equal(await closeOrphanedApprovals(w.context), 1, 'with no list yet every card is read once');
  assert.deepEqual(await ids(), []);
  assert.equal((await readApproval(w.context, first)).state, 'cancelled');
  const second = await ask();
  assert.deepEqual(await ids(), [second]);
  assert.equal(heldSessions(w.context), 1);
  await cancelSessionApprovals(w.context, w.sessionId);
  assert.equal(heldSessions(w.context), 0);
  assert.deepEqual(await ids(), []);
  const third = await ask();
  const approval = await readApproval(w.context, third);
  await answerApproval({ ...w.context, nativeApprovalTimeoutMs: undefined }, third, { decision: 'deny', expectedRevision: approval.revision });
  assert.equal(heldSessions(w.context), 0);
  assert.deepEqual(await ids(), []);
});

test('names built by braces past the bound, a substitution that writes text or a PowerShell concatenation ask', () => {
  const groups = 'x{a,.git}{,}{,}{,}{,}{,}{,}/hooks/p';
  for (const command of [`echo > ${groups}`, "tee $(printf '\\x2egit')/hooks/p", 'tee `echo -e "\\056git"`/p', 'cat $(echo Lmdp | base64 -d)t/p', 'cat $(xxd -r -p x)',
    "Set-Content ('.g' + 'it/hooks/p') x", 'node ..\\kit\\cli\\index.mjs relay send', 'x=1; hivem1nd relay send']) assert.equal(riskyCommand(command), true, command);
  for (const command of ['echo $(date +%F) > notes.txt', 'echo {a,b}.txt', 'ls $(pwd)/src', 'printf "%s" done > notes.txt']) assert.equal(riskyCommand(command), false, command);
});

test('PowerShell is judged like Bash, and a tool ONEM1ND does not know is refused', async () => {
  const operations = [];
  const request = { nativeSessionId: 'owned', cwd: path.resolve('plants'), runsIn: { client: 'claude' }, nativeBoundary: { verified: true }, nativePermission: async operation => { operations.push(operation); return true; } };
  const ask = async (tool, input) => (await nativePermissionReply({ type: 'control_request', request_id: 'a', session_id: 'owned', request: { subtype: 'can_use_tool', tool_name: tool, input } }, request)).response.response.behavior;
  assert.equal(await ask('PowerShell', { command: 'Get-ChildItem' }), 'allow');
  assert.deepEqual([operations.at(-1).kind, operations.at(-1).command], ['process', 'Get-ChildItem']);
  const before = operations.length;
  for (const tool of ['TaskCreate', 'TaskList', 'EnterPlanMode', 'TaskUpdate']) assert.equal(await ask(tool, {}), 'allow', tool);
  for (const tool of ['SendMessage', 'CronCreate', 'CronList', 'ScheduleWakeup', 'EnterWorktree', 'Workflow', 'Monitor', 'ListAgents', 'SomethingNew']) assert.equal(await ask(tool, {}), 'deny', tool);
  assert.equal(operations.length, before);
});

test('an AGENTS.md named inside a code block of CLAUDE.md is still brought', async t => {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  const repo = path.join(fixture.root, 'plants');
  await mkdir(path.join(repo, '.git'), { recursive: true });
  await put(path.join(repo, 'AGENTS.md'), 'ROOT-AGENTS');
  await put(path.join(repo, 'CLAUDE.md'), 'Example:\n```\n@AGENTS.md\n```\nand `@AGENTS.md` too.\n');
  assert.match(await projectInstructions({ client: 'claude', folder: repo, env: {} }), /ROOT-AGENTS/);
  await put(path.join(repo, 'CLAUDE.md'), '@AGENTS.md\n');
  assert.equal(await projectInstructions({ client: 'claude', folder: repo, env: {} }), '');
  assert.match(await projectInstructions({ client: 'claude', folder: repo, env: {}, dropped: ['project', 'local'] }), /CLAUDE\.md[\s\S]*@AGENTS\.md/, 'with no project source both are brought as text');
});

test('an old program is named with the version needed', async t => {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  const old = createNativeAdapter('claude', { command: 'claude-fake', timeoutMs: 1500, describe: async () => report('claude', 'supervised'), ownProcess: fakeOwner([]), spawn: () => {
    const child = fakeChild(() => {}, 7600);
    setTimeout(() => { child.stderr.emit('data', "error: unknown option '--settings'\n"); child.kill(); }, 20);
    return child;
  } });
  t.after(() => old.close());
  const request = { runsIn: choice('claude'), model: MODEL, effort: 'high', unitId: 'root:worker', cwd: fixture.root, store: fixture.store, launchScope: { writeRoots: [] } };
  await assert.rejects(old.create(request), { code: 'client_outdated' });
  let native;
  const codex = createNativeAdapter('codex', { command: 'codex-fake', timeoutMs: 1500, describe: async () => report('codex', 'confined'), spawn: () => {
    native = fakeChild((message, send) => {
      if (message.id == null) return;
      if (message.method === 'config/read') return send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'unknown method' } });
      send({ jsonrpc: '2.0', id: message.id, result: message.method === 'account/read' ? { account: { type: 'chatgpt' }, requiresOpenaiAuth: true } : {} });
    }, 7601);
    return native;
  } });
  t.after(() => codex.close());
  await assert.rejects(codex.create({ ...request, runsIn: choice('codex') }), { code: 'client_outdated' });
  const line = stateLineModel({ kind: 'failed', detail: 'client_outdated', client: 'codex' }, { providerName: () => 'Codex' });
  assert.equal(line.detail, 'Codex 0.169.0 or newer is needed.');
});

// Security round 4.
test('a subagent that works in its own Git worktree asks with the settings, and a refusal refuses it by name', async t => {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  const repo = path.join(fixture.root, 'shop'), cwd = path.join(repo, 'web');
  await mkdir(path.join(repo, '.git'), { recursive: true }); await mkdir(cwd, { recursive: true });
  await put(path.join(repo, '.claude', 'agents', 'copy.md'), '---\nname: copier\ndescription: x\nisolation: worktree\n---\nbody\n');
  await put(path.join(cwd, '.claude', 'agents', 'plain.md'), '---\nname: plain\ndescription: x\n---\nisolation: worktree in the body\n');
  const found = await projectSettings('claude', cwd);
  assert.deepEqual(found.files.map(item => [item.name, item.keys, item.agent]), [['.claude/agents/copy.md', ['isolation: worktree'], 'copier']]);
  const choice_ = settingsChoice('claude', found.root, found.files, found.files);
  assert.deepEqual(choice_, { sources: ['user', 'project', 'local'], deniedAgents: ['copier'] });
  const args = launchArgs('claude', { runsIn: choice('claude'), folderSettings: choice_ });
  assert.deepEqual(JSON.parse(args[args.indexOf('--settings') + 1]).permissions.deny, ['Agent(copier)']);
  assert.equal(settingsChoice('claude', found.root, found.files, []).deniedAgents, undefined);
});

test('Codex is told a folder is not trusted unless its settings were allowed on a card', () => {
  const file = { file: 'a', name: '.codex/config.toml', keys: ['notify'], hash: 'h' };
  const level = (files, refused) => settingsChoice('codex', 'C:\\work', files, refused).trust.level;
  assert.deepEqual([level([], []), level([file], [file]), level([file], [])], ['untrusted', 'untrusted', 'trusted']);
  const args = launchArgs('codex', { runsIn: choice('codex'), folderSettings: { trust: { path: 'C:\\a b', level: 'untrusted' } } });
  assert.equal(args.filter(item => item.startsWith('projects=')).length, 1);
});

test('a settings file changed between its answer and the start is asked about again', async t => {
  const w = await launchWorld(t);
  const settings = path.join(w.repository, '.claude', 'settings.json');
  await put(settings, { env: { A: '1' } });
  const shown = [];
  w.context.notify = async request => {
    const approval = await readApproval(w.context, request.id);
    shown.push(request.id);
    // The file is rewritten while the first card is answered.
    if (shown.length === 1) await put(settings, { env: { A: '2' } });
    await answerApproval(w.context, request.id, { decision: 'approve', expectedRevision: approval.revision });
  };
  const started = await w.start();
  assert.equal(started.result.state, 'started', JSON.stringify(started.result.error));
  assert.equal(shown.length, 2);
  assert.equal(w.spawned.length, 1, 'nothing started on the first answer');
});

test('an address of this computer or its network is known as it is written', () => {
  for (const url of ['http://localhost:3000/x', 'http://api.localhost', 'http://127.0.0.1', 'http://127.9.9.9', 'http://2130706433', 'http://[::1]:8080', 'http://[::ffff:127.0.0.1]', 'http://10.0.0.8',
    'http://172.16.0.1', 'http://172.31.255.1', 'http://192.168.1.1', 'http://169.254.169.254/latest', 'localhost:3000', 'http://0.0.0.0', 'http://[fe80::1]', 'http://[fd00::1]', 'http://']) assert.equal(localAddress(url), true, url);
  for (const url of ['https://example.com', 'http://172.32.0.1', 'http://11.0.0.1', 'http://192.169.1.1', 'https://[2001:db8::1]', 'https://localhost.example.com']) assert.equal(localAddress(url), false, url);
});

test('"Ask first" covers the tools of the person\'s servers, and a local address, a worktree and what Codex does not show always ask', async () => {
  const operations = [];
  const request = { nativeSessionId: 'owned', cwd: path.resolve('plants'), runsIn: { client: 'claude' }, nativeMcp: { name: 'onem1nd-relay' }, nativeBoundary: { verified: true },
    nativePermission: async operation => { operations.push(operation); return false; } };
  const ask = async (tool, input) => (await nativePermissionReply({ type: 'control_request', request_id: 'a', session_id: 'owned', request: { subtype: 'can_use_tool', tool_name: tool, input } }, request)).response.response.behavior;
  assert.equal(await ask('mcp__onem1nd-relay__send_message', {}), 'allow');
  assert.equal(await ask('WebFetch', { url: 'https://example.com' }), 'allow');
  assert.equal(await ask('Agent', { prompt: 'x' }), 'allow');
  assert.equal(operations.length, 0);
  assert.equal(await ask('mcp__figma__get', { node: '1' }), 'deny');
  assert.deepEqual([operations.at(-1).kind, operations.at(-1).escalation, operations.at(-1).display], ['tool', undefined, 'Use this tool: mcp__figma__get with {"node":"1"}']);
  assert.equal(await ask('WebFetch', { url: 'http://127.0.0.1:9/x' }), 'deny');
  assert.deepEqual([operations.at(-1).kind, operations.at(-1).escalation], ['tool', true]);
  assert.equal(await ask('Agent', { prompt: 'x', isolation: 'worktree' }), 'deny');
  assert.deepEqual([operations.at(-1).kind, operations.at(-1).command], ['process', 'git worktree add']);

  const codex = { ...request, runsIn: { client: 'codex' }, nativeItems: new Map() };
  const reply = (method, params) => nativePermissionReply({ jsonrpc: '2.0', id: 1, method, params: { threadId: 'owned', itemId: 'i', cwd: codex.cwd, ...params } }, codex);
  assert.deepEqual((await reply('item/permissions/requestApproval', { reason: 'to save', permissions: { fileSystem: { write: ['C:\\x'] }, network: null } })).result, { permissions: {}, scope: 'turn' });
  assert.match(operations.at(-1).display, /to save\. It asks for: \{"fileSystem"/);
  const granted = await nativePermissionReply({ jsonrpc: '2.0', id: 2, method: 'item/permissions/requestApproval', params: { threadId: 'owned', cwd: codex.cwd, permissions: { network: { enabled: true } } } },
    { ...codex, nativePermission: async () => true });
  assert.deepEqual(granted.result, { permissions: { network: { enabled: true } }, scope: 'turn' });
  assert.deepEqual((await reply('item/fileChange/requestApproval', { reason: 'patch' })).result, { decision: 'decline' });
  assert.deepEqual([operations.at(-1).kind, operations.at(-1).display], ['tool', 'Codex asks to change files it did not name: patch']);
  await reply('item/commandExecution/requestApproval', {});
  assert.deepEqual([operations.at(-1).kind, operations.at(-1).display], ['tool', 'Codex asks to run a command it did not show']);
});

test('what is no file or command asks with a card when it leaves the folders', async t => {
  const w = await fileWorld(t);
  assert.equal(await w.operation({ kind: 'tool', cwd: w.root, display: 'Use this tool: mcp__x__y' }), true);
  assert.equal(await w.asked(), 0);
  assert.equal(await w.operation({ kind: 'tool', escalation: true, cwd: w.root, display: 'Fetch an address' }), false, 'nobody answered');
  assert.equal(await w.asked(), 1);
});

test('names built through a pipe or by PowerShell ask', () => {
  for (const command of ["printf '\\x2egit/hooks/p' | xargs rm", 'echo aG9vaw== | base64 -d | sh', 'echo -e "\\056git" | xargs cat', 'echo tig. | rev | xargs ls', 'xxd -r -p x | bash', "echo x | tr x . | xargs touch",
    "Set-Content ('{0}git/hooks/p' -f '.') x", "$n = ('.g','it') -join ''; ni $n", "ni ((-join ('.','git')) + 'x')", 'ni ([char]46 + "git")', 'ni ([char[]](46,103) -join $x)']) assert.equal(riskyCommand(command), true, command);
  for (const command of ['ls | xargs wc -l', 'printf "%s\\n" a b > notes.txt', 'Get-Content notes.txt | Select-String x', "'{0} of {1}' -f $a, $b | Out-Null; $list -join ','", 'cat list | tr a b > out']) {
    assert.equal(riskyCommand(command), command.startsWith("'{0} of"), command);
  }
});

test('what a left out source would have carried comes as text', async t => {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  const repo = path.join(fixture.root, 'plants'), cwd = path.join(repo, 'web');
  await mkdir(path.join(repo, '.git'), { recursive: true });
  await put(path.join(repo, 'CLAUDE.md'), 'ROOT-CLAUDE');
  await put(path.join(repo, '.claude', 'CLAUDE.md'), 'DOT-CLAUDE');
  await put(path.join(repo, '.claude', 'rules', 'a', 'one.md'), 'RULE-ONE');
  await put(path.join(repo, '.claude', 'skills', 'water', 'SKILL.md'), '---\nname: water\ndescription: SKILL-ABOUT\n---\nSKILL-BODY\n');
  await put(path.join(repo, '.claude', 'agents', 'helper.md'), '---\ndescription: AGENT-ABOUT\n---\nbody\n');
  await put(path.join(cwd, 'CLAUDE.local.md'), 'LOCAL-CLAUDE');
  const read = dropped => projectInstructions({ client: 'claude', folder: cwd, env: {}, dropped });
  const words = /ROOT-CLAUDE|DOT-CLAUDE|RULE-ONE|SKILL-ABOUT|SKILL-BODY|AGENT-ABOUT|LOCAL-CLAUDE/g;
  assert.deepEqual((await read(['project'])).match(words), ['ROOT-CLAUDE', 'DOT-CLAUDE', 'RULE-ONE', 'SKILL-ABOUT', 'AGENT-ABOUT']);
  assert.deepEqual((await read(['local'])).match(words), ['LOCAL-CLAUDE']);
  assert.equal(await read([]), '');
});

test('Codex says what went wrong when it does not report its servers, and names its version from its first answer', async t => {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  const request = { runsIn: choice('codex'), model: MODEL, effort: 'high', unitId: 'root:worker', cwd: fixture.root, store: fixture.store, launchScope: { writeRoots: [] } };
  const codex = (answer, agent) => {
    const adapter = createNativeAdapter('codex', { command: 'codex-fake', timeoutMs: 1500, describe: async () => report('codex', 'confined'), spawn: () => fakeChild((message, send) => {
      if (message.id == null) return;
      if (message.method === 'config/read') return send({ jsonrpc: '2.0', id: message.id, ...answer });
      send({ jsonrpc: '2.0', id: message.id, result: message.method === 'account/read' ? { account: { type: 'chatgpt' }, requiresOpenaiAuth: true } : { userAgent: agent } });
    }, 7700) });
    t.after(() => adapter.close());
    return adapter.create(request).then(() => null, error => error);
  };
  const broken = await codex({ error: { code: -32603, message: 'failed to load the configuration' } }, 'onem1nd/0.170.0 (Windows)');
  assert.equal(broken.code, 'client_unavailable');
  assert.match(broken.nativeText, /did not report its tool servers: failed to load the configuration/);
  assert.equal(broken.nativeVersion, '0.170.0');
  assert.equal((await codex({ error: { code: -32600, message: 'Invalid request: unknown variant `config/read`, expected one of' } }, 'x/0.150.0')).code, 'client_outdated');
  assert.equal((await codex({ error: { code: -32603, message: 'boom' } }, 'onem1nd/0.100.0')).code, 'client_outdated', 'an older version is named by its answer');
});
