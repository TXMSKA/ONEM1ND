// Package G1 follow-up: a saved API key never reaches a file, the mind or a chat through what an agent sends with ONEM1ND's tools.
// Every tool call below carries a synthetic saved key; afterwards every file the test service wrote is read and none holds it.
// The files the agent names (a widget, a widget folder) are written under `agent-src`, which is the agent's own and is not read.
import './installed-program.mjs';
import './relay-local-state.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { addKey } from '../engine/service/api-keys.mjs';
import { createNativeAdapter } from '../engine/service/adapters.mjs';
import { bindLaunchScope, prepareLaunchScope } from '../engine/service/file-access.mjs';
import { directoryIdentity } from '../engine/service/cluster-git.mjs';
import { createCluster } from '../engine/service/clusters.mjs';
import { createUnit } from '../engine/service/units.mjs';
import { readDetail } from '../engine/service/projection.mjs';
import { createPlan, startPlan } from '../engine/service/plans.mjs';
import { callPlanTool, drainRunLaunches, readRun } from '../engine/service/runs.mjs';
import { closeRunProcesses, drainRunProcesses } from '../engine/service/run-processes.mjs';
import { offerProtocols, runChecked, startCheck } from '../engine/service/checks.mjs';
import { readApproval, answerApproval } from '../engine/service/approvals.mjs';
import { composeCore } from '../engine/service/service.mjs';
import { uuidV8 } from '../engine/service/identity.mjs';
import { callLocalTool, dispatch } from '../engine/service/mcp.mjs';
import { openLedger } from '../engine/sync/limits.mjs';
import { readZipEntry, readZipIndex } from '../engine/zip.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

const synthetic = () => ['sk', 'ant', randomUUID()].join('-');
const runsIn = { client: 'codex', model: 'observed', effort: 'high', mode: null };

// Saves KEY as a key of the person (a stand-in sealer: no Windows helper, no network), which puts it in the masking list.
async function saveKey(fixture, KEY) {
  const sealed = new Map();
  await addKey({ store: fixture.store, paths: fixture.paths, keyFetch: async () => ({ status: 200, ok: true }),
    keySeal: async bytes => { const id = Buffer.from(`k${sealed.size}`).toString('base64'); sealed.set(id, Buffer.from(bytes).toString('utf8')); return id; },
    keyUnseal: async id => Buffer.from(sealed.get(id)) }, { name: `Key ${randomUUID().slice(0, 8)}`, value: KEY });
}

// A file the service is still writing or moving can be busy for a moment (Windows: EBUSY, EPERM, EACCES): it is tried again briefly. A file that
// is gone between the listing and the read (ENOENT) is skipped and counted in `skipped`, not in `files`. Any other error, or a file still busy
// after the last try, fails the test: a file that could not be read is never taken as one that holds nothing.
const BUSY = new Set(['EBUSY', 'EPERM', 'EACCES']);
async function readSettled(file) {
  for (let attempt = 0; ; attempt++) {
    try { return await readFile(file); } catch (error) {
      if (error?.code === 'ENOENT') return null;
      if (!BUSY.has(error?.code) || attempt >= 40) throw error;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
}

// The listing itself can meet a folder the service just moved (ENOENT) or one that is busy: it is made again, a few times.
async function listSettled(root) {
  for (let attempt = 0; ; attempt++) {
    try { return await readdir(root, { withFileTypes: true, recursive: true }); } catch (error) {
      if (!(BUSY.has(error?.code) || error?.code === 'ENOENT') || attempt >= 40) throw error;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
}

// What the service of a plan world may still be doing in the background (its launches and its run processes) is finished before any file is read.
const settled = context => drainRunLaunches(context).then(() => drainRunProcesses(context));

// Every file under the test's root except the agent's own sources: how many were read, how many were gone before they could be read, and
// those that hold the value.
async function holders(root, value, skip = []) {
  const found = [], skipped = skip.map(item => path.resolve(item));
  let files = 0, gone = 0;
  for (const entry of await listSettled(root)) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath ?? entry.path, entry.name);
    if (skipped.some(folder => file.startsWith(folder + path.sep))) continue;
    const bytes = await readSettled(file);
    if (!bytes) { gone++; continue; }
    files++;
    if (bytes.includes(value)) found.push(path.relative(root, file));
  }
  return { files, found, skipped: gone };
}
const shown = (store, value) => JSON.stringify(store.events ?? []).includes(value);

function call(port, method, route, { token, body, headers = {} } = {}) {
  const payload = body === undefined ? null : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path: route, headers: { ...(payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}), host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, ...headers } }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, json, text }); });
    });
    req.on('error', reject);
    req.end(payload ?? undefined);
  });
}

test('a chat post of an agent program (tool server and chat route): its text, subject, link, console, sketch label and the widget file and folder it names keep no saved key', async t => {
  const fixture = await makeCoreFixture();
  const KEY = synthetic();
  await saveKey(fixture, KEY);
  const chatId = randomUUID(), sessionId = uuidV8(['session', fixture.machine, 'cursor', 'native-one', 'root:one']), registrationId = randomUUID();
  await mkdir(path.join(fixture.paths.mind, 'user', 'state'), { recursive: true });
  await writeFile(path.join(fixture.paths.mind, 'user', 'state', 'one.md'), 'unit: one\nunit-id: root:one\nstate: in\nmachine: DESKTOP\n\nReady.\n');
  await mkdir(path.join(fixture.paths.mind, 'user', 'relay', 'chats', chatId), { recursive: true });
  await writeFile(path.join(fixture.paths.mind, 'user', 'relay', 'chats', chatId, 'chat.md'),
    `id: ${chatId}\ntitle: One\nmembers: ["root:one","root:master"]\npinned: false\nlisted: true\ncreated: 2026-10-11T12:00:00.000Z\ncreated-by: root:master\nkind: direct\n`);
  await mkdir(path.join(fixture.paths.mind, 'user', 'relay', 'sessions'), { recursive: true });
  await writeFile(path.join(fixture.paths.mind, 'user', 'relay', 'sessions', `${registrationId}.json`), `${JSON.stringify({
    kind: 'registration', registrationId, instanceId: `service-${fixture.machine}`, sessionId, unit: 'one', unitId: 'root:one', scopeId: 'root',
    nativeSessionId: 'native-one', client: 'cursor', machine: fixture.machine, registeredAt: '2026-10-11T12:00:00.000Z',
    activity: 'idle', activityObservedAt: '2026-10-11T12:00:00.000Z', quota: null, quotaObservedAt: null })}\n`);
  await mkdir(path.join(fixture.paths.localDirectory, 'session-starts'), { recursive: true });
  await writeFile(path.join(fixture.paths.localDirectory, 'session-starts', `${randomUUID()}.json`), `${JSON.stringify({ sessionId, pid: 4242 })}\n`);
  // What the agent wrote in its own folder and names in its message.
  const source = path.join(fixture.root, 'agent-src'), folder = path.join(source, 'meter');
  await mkdir(folder, { recursive: true });
  const widgetFile = path.join(source, 'cart.html');
  await writeFile(widgetFile, `<!doctype html><title>Cart</title><p>key ${KEY}</p>\n`);
  await writeFile(path.join(folder, 'index.html'), `<!doctype html><title>Meter</title><script>const key = '${KEY}';</script>\n`);
  await writeFile(path.join(folder, 'manifest.json'), JSON.stringify({ format: 'onem1nd-widget-1', name: 'Meter', id: 'meter' }));
  const core = await composeCore({ store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now, projects: [], ownedPids: new Set([4242]),
    adapters: { cursor: { confirm: proof => proof.unitId === 'root:one' && proof.nativeSessionId === 'native-one' } } });
  t.after(async () => { await core.http.close(); await dispose(fixture); });
  const token = core.credentials.issue({ audience: 'agent', unitId: 'root:one', sessionId, attached: true, capabilities: ['own'] }).token;
  const send = args => call(core.http.port, 'POST', '/mcp', { token, headers: { accept: 'application/json, text/event-stream' },
    body: { jsonrpc: '2.0', id: randomUUID(), method: 'tools/call', params: { name: 'send_message', arguments: { to: `chat:${chatId}`, requestId: randomUUID(), ...args } } } });
  const results = [
    await send({ subject: `Key ${KEY}`, body: `ANTHROPIC_API_KEY=${KEY}`, attachments: [{ kind: 'link', path: `https://example.test/?key=${KEY}` },
      { kind: 'console', path: 'console', lines: [`env ${KEY}`] }, { kind: 'sketch', path: 'sketch', label: `Draw ${KEY}` }] }),
    await send({ body: 'The cart.', attachments: [{ kind: 'widget', path: widgetFile, label: 'Cart', widget: { id: 'cart', display: 'inline' } }] }),
    await send({ body: 'The meter.', attachments: [{ kind: 'widget', path: folder }] }),
  ];
  for (const sent of results) assert.equal(sent.json?.result?.isError, false, JSON.stringify(sent.json));
  // The same agent posting to the chat route with its credential, not through the tool server.
  const rest = await call(core.http.port, 'POST', `/api/v1/chats/${chatId}/messages`, { token, body: { body: `REST ${KEY}` }, headers: { 'idempotency-key': randomUUID() } });
  assert.equal(rest.status, 201, rest.text);
  if (process.env.G1B_WHERE) for (const needle of ['ANTHROPIC_API_KEY=[redacted]', 'key [redacted]', "const key = '[redacted]'", 'Draw [redacted]', 'env [redacted]']) console.log('WHERE', needle, JSON.stringify((await holders(fixture.root, needle, [source])).found));
  const bodies = fixture.store.events.filter(event => event.name === 'message.created' && event.data.chatId === chatId).map(event => event.data.message.body);
  assert.ok(bodies.includes('ANTHROPIC_API_KEY=[redacted]') && bodies.includes('REST [redacted]'), JSON.stringify(bodies));
  // The widget folder is stored packed (and compressed): its index.html is read out of the stored package.
  const assets = path.join(fixture.paths.mind, 'user', 'relay', 'assets');
  const packages = (await readdir(assets)).filter(name => name.endsWith('.m1w'));
  assert.equal(packages.length, 1, JSON.stringify(packages));
  const zip = await readFile(path.join(assets, packages[0]));
  const index = readZipIndex(zip).entries?.find(entry => entry.name === 'index.html') ?? readZipIndex(zip).find?.(entry => entry.name === 'index.html');
  const packed = (await readZipEntry(zip, index)).toString('utf8');
  assert.deepEqual({ cut: packed.includes("const key = '[redacted]'"), key: packed.includes(KEY) }, { cut: true, key: false }, packed);
  const written = await holders(fixture.root, KEY, [source]);
  assert.ok(written.files > 10, `the service wrote files (${written.files} read, ${written.skipped} gone before the read)`);
  assert.deepEqual(written.found, [], 'a file of the service holds the key');
  assert.equal(shown(fixture.store, KEY), false, 'an event shown to the app holds the key');
});

test('a board and a text an agent writes keep no saved key', async t => {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  const KEY = synthetic();
  await saveKey(fixture, KEY);
  const localPath = path.join(fixture.paths.localDirectory, 'shop');
  await mkdir(localPath, { recursive: true });
  const statePath = path.join(fixture.paths.mind, 'user/projects/shop/state/executor.md');
  await mkdir(path.dirname(statePath), { recursive: true });
  await writeFile(statePath, 'unit: executor\nunit-id: project:shop:executor\nrole: executor\nscope: project:shop\nmachine: DESKTOP\n\n');
  const context = { store: fixture.store, paths: fixture.paths, projects: [{ name: 'shop', localPath }], now: () => fixture.clock.now,
    ledger: openLedger({ store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now, machine: fixture.paths.machine }),
    credential: { audience: 'agent', unitId: 'project:shop:executor', attached: true, token: 'g1b-test' }, principal: { audience: 'agent', unitId: 'project:shop:executor' } };
  let id = 0;
  const tool = async (name, args) => {
    const response = await dispatch(context, { jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } });
    const value = JSON.parse(response.result.content[0].text);
    assert.equal(response.result.isError, false, `${name}: ${JSON.stringify(value)}`);
    return value.data;
  };
  const board = await tool('blueprint_create', { title: `Board ${KEY}`.slice(0, 80), requestId: randomUUID() });
  const screen = board.document.screens[0];
  await tool('blueprint_add_node', { resourceId: board.id, expectedRevision: board.revision, requestId: randomUUID(), screenId: screen.id, parentId: screen.root.id,
    node: { id: randomUUID(), name: `Key ${KEY}`, t: 'text', value: `The key is ${KEY}`, place: { x: 20, y: 20 }, w: 160, h: 40 } });
  const text = await tool('void_create', { title: 'Notes', requestId: randomUUID() });
  const opened = await tool('void_open', { resourceId: text.id });
  const page = opened.document.pages?.[0];
  assert.ok(page, `a new text has a page: ${JSON.stringify(opened.document)}`);
  const k = page.k, lang = Object.keys(page).find(key => key !== 'k' && /^[a-z]{2,3}$/.test(key)), current = page[lang];
  await tool('void_replace_range', { resourceId: text.id, k, lang, start: 0, end: current.length, expectedText: current, replacement: `export KEY=${KEY}`,
    expectedRevision: opened.revision, requestId: randomUUID() }).catch(error => { throw new Error(`void_replace_range on ${JSON.stringify({ k, lang, current })}: ${error.message}`); });
  assert.ok((await holders(fixture.root, 'The key is [redacted]')).found.length > 0 && (await holders(fixture.root, 'export KEY=[redacted]')).found.length > 0, 'the masked node and text were written');
  const written = await holders(fixture.root, KEY);
  assert.ok(written.files > 3, `the service wrote files (${written.files} read, ${written.skipped} gone before the read)`);
  assert.deepEqual(written.found, [], 'a file of the service holds the key');
  assert.equal(shown(fixture.store, KEY), false);
});

// A plan with one unit, as test/service-plans.test.mjs makes it (copied: importing that file would run its tests here too).
async function planWorld(t, { count = 1, task = true } = {}) {
  const fixture = await makeCoreFixture();
  const options = { fixture: true, models: ['observed', 'alternate'], transcript: [] };
  const adapter = createNativeAdapter('codex', options), create = adapter.create.bind(adapter);
  adapter.create = async input => { options.transcript = [JSON.stringify({ id: 1, result: { thread: { id: randomUUID() } } })]; return create(input); };
  const paths = { ...fixture.paths, origin: path.join(fixture.root, 'origin') };
  await mkdir(path.join(paths.origin, 'machines', fixture.machine), { recursive: true });
  await writeFile(path.join(paths.origin, 'machines', fixture.machine, 'service.json'), JSON.stringify({ state: 'running', heartbeatAt: new Date(fixture.clock.now).toISOString() }));
  const context = { paths, store: fixture.store, now: () => fixture.clock.now, principal: { audience: 'desktop', unitId: 'root:master' },
    projects: [], adapters: { codex: adapter }, ownedPids: new Set(), homeDir: fixture.home, env: fixture.env, platform: fixture.platform };
  context.ledger = openLedger({ store: fixture.store, paths, now: () => fixture.clock.now, machine: fixture.machine });
  let cluster = await createCluster(context, { title: 'Planning', parentId: null, link: { kind: 'none' }, members: [], machine: fixture.machine, confirmed: true });
  const units = [];
  for (let i = 0; i < count; i++) {
    units.push((await createUnit(context, { clusterId: cluster.id, role: 'executor', machine: fixture.machine, runsIn, useAsDefault: false, expectedRevision: cluster.revision })).unit);
    cluster = await readDetail(context, 'groups', cluster.id);
  }
  const taskId = 'root:001';
  if (task) {
    await mkdir(path.join(paths.mind, 'user', 'tasks'), { recursive: true });
    await writeFile(path.join(paths.mind, 'user', 'tasks', '001.md'), `id: ${taskId}\ntitle: Actual task\nstatus: open\nfrom-id: root:master\nto-id: ${units[0].id}\nfiles: ["result.txt"]\n\n## Request\nKeep this.\n`);
  }
  const assignment = { kind: 'unit', unitId: units[0].id, runsIn };
  const input = { clusterId: cluster.id, chatId: cluster.chatId, machine: fixture.machine, title: 'Actual plan', branch: 'actual-plan', mode: 'planning',
    tasks: task ? [{ id: taskId, title: 'Actual task', assignment }] : [], roles: { coordinator: assignment, planner: assignment, builder: assignment, reviewer: assignment },
    expectedChatRevision: (await readDetail(context, 'chats', cluster.chatId)).revision };
  t.after(async () => { await drainRunLaunches(context); await closeRunProcesses(context).catch(() => {}); await adapter.close(); await dispose(fixture); });
  return { ...fixture, paths, context, cluster, units, input };
}

test('plan_send and plan_report (the summary, its evidence, the planner conversation and the lead chat) keep no saved key', async t => {
  const state = await planWorld(t);
  const KEY = synthetic();
  await saveKey(state, KEY);
  const plan = await createPlan(state.context, state.input);
  const started = await startPlan(state.context, plan.id, { confirmed: true, expectedRevision: plan.revision });
  await drainRunLaunches(state.context);
  let run = await readRun(state.context, started.runId);
  const lead = { ...state.context, principal: { audience: 'agent', unitId: state.units[0].id, sessionId: run.attempts[0].sessionId } };
  const dispatched = await callPlanTool(lead, 'plan_dispatch', { runId: run.id, role: 'planner', taskId: null, expectedRevision: run.revision, requestId: randomUUID() });
  await drainRunLaunches(state.context);
  run = await readRun(state.context, run.id);
  const planner = run.attempts.find(attempt => attempt.id === dispatched.attemptId);
  const worker = { ...lead, principal: { ...lead.principal, sessionId: planner.sessionId } };
  await callPlanTool(lead, 'plan_send', { runId: run.id, recipientRoles: ['planner'], text: `Use ${KEY} for the call.`, requestId: randomUUID() });
  const reported = await callPlanTool(worker, 'plan_report', { runId: run.id, attemptId: planner.id, outcome: 'delivered', summary: `Done; the key was ${KEY}.`, requestId: randomUUID() });
  assert.equal(reported.accepted, true);
  // The lead's own report goes to the lead chat (appendLeadReport).
  const leadReport = await callPlanTool(lead, 'plan_report', { runId: run.id, attemptId: run.attempts[0].id, outcome: 'failed', summary: `Stopped: ${KEY} was printed.`, requestId: randomUUID() })
    .then(value => value, error => ({ refused: error.code }));
  await drainRunLaunches(state.context);
  assert.equal(leadReport.accepted, true, `the lead report reached appendLeadReport: ${JSON.stringify(leadReport)}`);
  await settled(state.context);
  // The masked words did land: in the lead chat (mind), and in the evidence and planner conversation of the run (local).
  const posted = await holders(state.root, 'Stopped: [redacted] was printed.'), summary = await holders(state.root, 'Done; the key was [redacted].'), sentText = await holders(state.root, 'Use [redacted] for the call.');
  assert.ok(posted.found.some(file => path.join(state.root, file).startsWith(state.paths.mind + path.sep)) && summary.found.length > 0 && sentText.found.length > 0, JSON.stringify({ posted: posted.found, summary: summary.found, sent: sentText.found }));
  const written = await holders(state.root, KEY);
  assert.ok(written.files > 10, `the service wrote files (${written.files} read, ${written.skipped} gone before the read)`);
  assert.deepEqual({ found: written.found, shown: shown(state.store, KEY) }, { found: [], shown: false }, `lead report: ${JSON.stringify(leadReport)}`);
  const text = JSON.stringify(await readRun(state.context, run.id));
  assert.equal(text.includes(KEY), false);
});

test('protocol_offer and protocol_report of an agent keep no saved key', async t => {
  const state = await planWorld(t, { count: 1, task: false });
  const KEY = synthetic();
  await saveKey(state, KEY);
  const file = path.join(state.paths.mind, 'knowledge', 'design', 'protocols', 'interface.md');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, 'name: interface\npurpose: Check interface.\nscope: interface work\ntrigger: manual\nrepeat: once\nstop: never\nreport: the table\n\n## Steps\n\n1. Step 1.\n   Task: a.\n   Pass: b.\n2. Step 2.\n   Task: a.\n   Pass: b.\n');
  const [builder] = state.units;
  await startCheck(state.context, builder.id);
  const agentSessionId = randomUUID(), registrationId = randomUUID(), sessions = path.join(state.paths.mind, 'user', 'relay', 'sessions');
  await mkdir(sessions, { recursive: true });
  await writeFile(path.join(sessions, `${registrationId}.json`), JSON.stringify({ kind: 'registration', registrationId, instanceId: `service-${state.machine}`, sessionId: agentSessionId,
    unit: builder.id.split(':').at(-1), unitId: builder.id, scopeId: 'root', nativeSessionId: `native-${agentSessionId}`, client: 'codex', machine: state.machine,
    registeredAt: new Date(state.clock.now).toISOString() }));
  const actor = { audience: 'agent', unitId: builder.id, sessionId: agentSessionId, client: 'codex' };
  const session = { ...state.context, principal: actor, credential: actor };
  let id = 0;
  const tool = async (name, args) => {
    const response = await dispatch(session, { jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } });
    assert.equal(response.result?.isError, false, `${name}: ${JSON.stringify(response)}`);
    return JSON.parse(response.result.content[0].text).data;
  };
  const offered = await tool('protocol_offer', { matches: [{ name: 'interface', why: `The key ${KEY} is in the page.` }] });
  await runChecked(state.context, offered.id, { names: ['interface'], expectedRevision: offered.revision });
  await tool('protocol_report', { protocol: 'interface', step: 1, steps: 2, verdict: 'fail', finding: `The page prints ${KEY}.` });
  await settled(state.context);
  assert.ok((await holders(state.root, 'The page prints [redacted].')).found.length > 0 && (await holders(state.root, 'The key [redacted] is in the page.')).found.length > 0, 'the masked finding and reason were written');
  const written = await holders(state.root, KEY);
  assert.ok(written.files > 10, `the service wrote files (${written.files} read, ${written.skipped} gone before the read)`);
  assert.deepEqual({ found: written.found, shown: shown(state.store, KEY) }, { found: [], shown: false });
  assert.ok(offerProtocols, 'the check module was read');
});

test('the local model: a message, a file it writes and the approval card the person sees keep no saved key', async t => {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  const KEY = synthetic();
  await saveKey(fixture, KEY);
  const unitId = 'root:worker', nativeSessionId = randomUUID(), executionId = randomUUID(), sessionId = randomUUID();
  const registration = { unitId, unit: 'worker', machine: 'DESKTOP', client: 'lyra', nativeSessionId, executionId, sessionId };
  const actor = { audience: 'agent', unitId, sessionId, client: 'lyra' };
  const context = { store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now, principal: actor, credential: actor,
    adapters: { lyra: { confirm: async proof => proof.unitId === unitId && proof.nativeSessionId === nativeSessionId && proof.client === 'lyra' } },
    ownedExecutions: new Set([executionId]), ownedPids: new Set(), projects: [] };
  context.ledger = openLedger({ store: fixture.store, paths: fixture.paths, now: context.now, machine: 'DESKTOP' });
  for (const name of ['worker', 'recipient']) {
    const file = path.join(fixture.paths.mind, 'user', 'state', `${name}.md`); await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, `unit: ${name}\nunit-id: root:${name}\nrole: executor\nstate: in\nmachine: DESKTOP\n${name === 'worker' ? 'runs-in: {"client":"lyra","model":"lyra-base","effort":null,"mode":"normal"}\n' : ''}`);
  }
  const directory = path.join(fixture.root, 'work'); await mkdir(directory);
  const prepared = await prepareLaunchScope(context, { id: randomUUID(), unitId, client: 'lyra' });
  await bindLaunchScope(context, { ...prepared.scope, writeRoots: [{ realPath: directory, identity: await directoryIdentity(directory), gitCommonDir: null }] }, registration, null, executionId);
  context.notify = async pending => {
    const approval = await readApproval(context, pending.id);
    await answerApproval({ ...context, principal: { audience: 'desktop', unitId: 'root:master' } }, pending.id, { decision: 'approve', expectedRevision: approval.revision });
  };
  const event = (name, input) => ({ type: 'tool_call', id: randomUUID(), name, input, permission: 'ask' });
  const sent = await callLocalTool(context, registration, event('message_send', { recipientIds: ['root:recipient'], text: `Use ${KEY}` }));
  assert.equal(sent.error, undefined, JSON.stringify(sent));
  const wrote = await callLocalTool(context, registration, event('file_write', { path: path.join(directory, 'env.txt'), text: `KEY=${KEY}\n` }));
  assert.equal(wrote.error, undefined, JSON.stringify(wrote));
  assert.equal(await readFile(path.join(directory, 'env.txt'), 'utf8'), 'KEY=[redacted]\n');
  const written = await holders(fixture.root, KEY);
  assert.deepEqual({ found: written.found, shown: shown(fixture.store, KEY) }, { found: [], shown: false });
});
