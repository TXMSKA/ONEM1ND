import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { createNativeAdapter, enqueueStart, readSessionActivity, stopSession } from '../engine/service/adapters.mjs';
import { readDetail, readProjection, readSessions } from '../engine/service/projection.mjs';
import { hashBytes } from '../engine/service/identity.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

// B21b: sessions in a conversation, from the service. Each session keeps the setup it started with; Auto effort takes the level the
// task giver set and Manual keeps its own; each turn folds into its process with the effort it ran with; the conversation shows one
// state with its action; the Overseer's instructions stay fixed; Sign in opens the provider's own window; a plan draft waits on the person.
const sessions = () => import('../engine/service/sessions.mjs');
const turns = () => import('../engine/service/turns.mjs');
const UNIT = 'project:shop:executor-shop';
const HANDSHAKE = [
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"onem1nd","title":"ONEM1ND","version":"3.0.0"}}}',
  '{"jsonrpc":"2.0","id":2,"method":"thread/start","params":{"cwd":"C:/work","model":"strong"}}',
  '{"jsonrpc":"2.0","id":2,"result":{"thread":{"id":"thread-1"}}}',
];
const TURN = [
  '{"jsonrpc":"2.0","method":"item/started","params":{"threadId":"thread-1","item":{"id":"c1","type":"commandExecution","command":"npm test -- cart"}}}',
  '{"jsonrpc":"2.0","method":"item/completed","params":{"threadId":"thread-1","item":{"id":"c1","type":"commandExecution","command":"npm test -- cart","status":"completed","exitCode":0,"durationMs":1200}}}',
  '{"jsonrpc":"2.0","method":"item/completed","params":{"threadId":"thread-1","item":{"id":"f1","type":"fileChange","changes":[{"path":"src/cart/total.js","kind":"update","diff":"--- a/src/cart/total.js\\n+++ b/src/cart/total.js\\n+one\\n+two\\n-old"}]}}}',
  '{"jsonrpc":"2.0","method":"turn/completed","params":{"threadId":"thread-1","turn":{"id":"t1","status":"completed"}}}',
];
const state = (effort, role = 'executor', extra = '') => `unit: ${role === 'overseer' ? 'overseer' : 'executor-shop'}\nunit-id: ${role === 'overseer' ? 'root:overseer' : UNIT}\nrole: ${role}\nstate: in\nmachine: DESKTOP\nruns-in: {"client":"codex","model":"strong","effort":"${effort}","mode":null}\n${extra}\nReady.\n`;

async function world(t, { effort = 'auto' } = {}) {
  const fixture = await makeCoreFixture();
  const adapter = createNativeAdapter('codex', { fixture: true, models: ['strong'], efforts: ['low', 'medium', 'high'], transcript: HANDSHAKE, turn: TURN });
  const context = { store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now, beat: { state: 'running', heartbeatAt: new Date(fixture.clock.now).toISOString() },
    principal: { unitId: 'root:master', audience: 'desktop' }, adapters: { codex: adapter }, projects: [{ name: 'shop', localPath: fixture.root }], ownedPids: new Set(), closers: [adapter] };
  t.after(async () => { for (const item of context.closers) await item.close?.(); await dispose(fixture); });
  await mkdir(path.join(fixture.paths.mind, 'user', 'state'), { recursive: true });
  const file = path.join(fixture.paths.mind, 'user', 'state', 'executor-shop.md');
  await writeFile(file, state(effort));
  return { fixture, context, file };
}
// Each launch talks to its own native thread, as a real client gives a new thread to each session.
let threads = 0;
const start = async (context, file, extra = {}) => {
  const thread = `thread-${++threads}`;
  context.adapters.codex = createNativeAdapter('codex', { fixture: true, models: ['strong'], efforts: ['low', 'medium', 'high'],
    transcript: HANDSHAKE.map(line => line.replace('thread-1', thread)), turn: TURN.map(line => line.replaceAll('thread-1', thread)) });
  context.closers?.push(context.adapters.codex);
  return enqueueStart(context, { unitId: UNIT, stateRevision: hashBytes(await readFile(file)), prompt: 'Work.', runMode: 'chat', ...extra });
};
async function task(fixture, number, effort) {
  const directory = path.join(fixture.paths.mind, 'user', 'projects', 'shop', 'tasks');
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, `${number}.md`), `id: project:shop:${number}\nstatus: open\ntitle: Cart total\nto-id: ${UNIT}\nfrom-id: project:shop:overlord-shop\n${effort ? `effort: ${effort}\n` : ''}\n## Request\nCompute the cart total.\n`);
  return `project:shop:${number}`;
}
async function turnsOf(context, sessionId) {
  for (let tries = 0; tries < 100; tries++) {
    const page = await readSessionActivity(context, sessionId, 'turns').catch(() => ({ items: [] }));
    if (page.items.length) return page.items;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  return [];
}

test('Auto takes the level the task giver set, the everyday level without one; Manual keeps its own for every task', async t => {
  const { fixture, context, file } = await world(t);
  const given = await start(context, file, { runMode: 'task', prompt: null, taskId: await task(fixture, '004', 'high') });
  assert.deepEqual([given.request.effort, given.request.effortMode, given.request.runsIn.effort], ['high', 'auto', 'high']);
  const session = await readDetail(context, 'sessions', given.result.sessionId);
  assert.deepEqual([session.setup.provider, session.setup.model, session.setup.effort, session.setup.effortMode, session.setup.preset], ['codex', 'strong', 'high', 'auto', 'executor']);
  assert.deepEqual(session.setup.worksIn, { clusterId: null, project: 'shop' });
  await stopSession(context, session.id, { confirmed: true });
  const plain = await start(context, file);
  assert.deepEqual([plain.request.effort, plain.request.effortMode], ['medium', 'auto']);
  await stopSession(context, plain.result.sessionId, { confirmed: true });
  await writeFile(file, state('low'));
  const manual = await start(context, file, { runMode: 'task', prompt: null, taskId: await task(fixture, '005', 'high') });
  assert.deepEqual([manual.request.effort, manual.request.effortMode], ['low', 'manual']);
  // A stored Auto is a valid choice where the provider takes an effort; Local takes none.
  const { validateRunsIn } = await import('../engine/service/runs-in.mjs');
  const clients = [{ id: 'codex', connected: true, models: [{ id: 'strong', efforts: ['low', 'high'], modes: [] }] }, { id: 'lyra', connected: true, models: [{ id: 'lyra-base', efforts: [], modes: ['normal'] }] }];
  assert.equal(validateRunsIn({ client: 'codex', model: 'strong', effort: 'auto', mode: null }, clients).effort, 'auto');
  assert.throws(() => validateRunsIn({ client: 'lyra', model: 'lyra-base', effort: 'auto', mode: 'normal' }, clients), { code: 'unsupported_launch_choice' });
  const { autoEffort, launchEffort } = await sessions();
  assert.equal(autoEffort(['low', 'high', 'max']), 'high'); assert.equal(autoEffort(['low', 'medium'], 'max'), 'medium');
  assert.deepEqual(launchEffort({ client: 'claude', effort: 'max' }, { efforts: ['low', 'max'] }, 'low'), { effort: 'max', effortMode: 'manual' });
});

test('each turn folds into its process with the effort it ran with: time, tools with times, files with lines', async t => {
  const { context, file } = await world(t);
  const started = await start(context, file);
  const items = await turnsOf(context, started.result.sessionId);
  assert.equal(items.length, 1);
  const turn = items[0].turn;
  assert.deepEqual([turn.effort, turn.effortMode], ['medium', 'auto']);
  assert.deepEqual(turn.tools, [{ command: 'npm test -- cart', ms: 1200, ok: true }]);
  assert.deepEqual(turn.files, [{ path: 'src/cart/total.js', added: 2, removed: 1 }]);
  const { foldTurn } = await turns();
  const claude = foldTurn([
    { at: '2026-11-12T09:00:00.000Z', value: { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'Round each line.' }, { type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'npm run lint' } },
      { type: 'tool_use', id: 'e1', name: 'Edit', input: { file_path: 'src/a.js', old_string: 'a\nb', new_string: 'c' } }] } } },
    { at: '2026-11-12T09:00:04.000Z', value: { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'b1', is_error: true }] } } },
    { at: '2026-11-12T09:00:09.000Z', value: { type: 'result', duration_ms: 9000 } },
  ], { effort: 'high', effortMode: 'manual' });
  assert.deepEqual([claude.ms, claude.thought, claude.tools, claude.files, claude.effort], [9000, 'Round each line.', [{ command: 'npm run lint', ms: 4000, ok: false }], [{ path: 'src/a.js', added: 1, removed: 2 }], 'high']);
});

test('two sessions in one chat: changing who answers starts the next one, the first keeps its setup and how it ended', async t => {
  const { context, file } = await world(t);
  const first = await start(context, file);
  await stopSession(context, first.result.sessionId, { confirmed: true });
  await writeFile(file, state('high'));
  const second = await start(context, file);
  const { conversationSessions } = await sessions();
  const listed = conversationSessions(await readSessions(context), UNIT);
  assert.deepEqual(listed.map(session => [session.ordinal, session.id, session.setup.effort, session.setup.effortMode, session.state === 'stopped']),
    [[1, first.result.sessionId, 'medium', 'auto', true], [2, second.result.sessionId, 'high', 'manual', false]]);
  assert.ok(listed[0].endedAt); assert.equal(listed[0].endReason, 'native-acknowledged');
  const view = await readProjection(context);
  const unit = view.units.find(item => item.id === UNIT);
  assert.deepEqual([unit.live.kind, unit.sessionCount], ['ready', 2]);
});

test('the conversation shows one state with its action: working, waiting, stopped, failed, signed out, usage limit, ready, new', async () => {
  const { latestLaunches, liveState } = await sessions();
  const unit = { id: UNIT, runsIn: { client: 'codex' } };
  const run = extra => ({ id: 's1', unitId: UNIT, client: 'codex', registeredAt: '2026-11-12T09:02:00.000Z', state: 'registered', ...extra });
  assert.equal(liveState({ unit }).kind, 'new');
  assert.equal(liveState({ unit, sessions: [run({ activity: 'busy' })] }).kind, 'working');
  assert.equal(liveState({ unit, sessions: [run()] }).kind, 'ready');
  assert.deepEqual(liveState({ unit, sessions: [run()], waiting: [{ id: 'approval:a', unitId: UNIT, since: '2026-11-12T09:12:00.000Z', state: 'pending', kind: 'approval' }] }).kind, 'waiting');
  const stopped = liveState({ unit, sessions: [run({ state: 'stopped', endedAt: '2026-11-12T09:41:00.000Z', endReason: 'native-acknowledged' })] });
  assert.deepEqual([stopped.kind, stopped.at, stopped.detail], ['stopped', '2026-11-12T09:41:00.000Z', 'native-acknowledged']);
  const launch = (code, at = '2026-11-12T10:02:00.000Z') => ({ requestId: 'r', unitId: UNIT, client: 'codex', at, state: 'failed', error: { code } });
  assert.equal(liveState({ unit, sessions: [run({ state: 'stopped' })], launch: launch('native_login_unverified') }).kind, 'signedout');
  assert.equal(liveState({ unit, sessions: [run({ state: 'stopped' })], launch: launch('client_unavailable') }).kind, 'failed');
  assert.equal(liveState({ unit, sessions: [run()], launch: launch('client_unavailable', '2026-11-12T08:00:00.000Z') }).kind, 'ready', 'an older failure is past');
  const limit = liveState({ unit, sessions: [run({ quota: { exhausted: true, resetAt: '2026-11-12T20:30:00.000Z' } })] });
  assert.deepEqual([limit.kind, limit.resetAt], ['limit', '2026-11-12T20:30:00.000Z']);
  const launches = latestLaunches([{ id: 'a', unitId: UNIT, createdAt: '2026-11-12T09:00:00.000Z' }, { id: 'b', unitId: UNIT, createdAt: '2026-11-12T10:00:00.000Z' }],
    [{ requestId: 'b', state: 'failed', at: '2026-11-12T10:00:01.000Z', error: { code: 'native_login_unverified' } }, { requestId: 'a', state: 'started', at: '2026-11-12T09:00:01.000Z' }]);
  assert.deepEqual([launches.get(UNIT).requestId, launches.get(UNIT).state], ['b', 'failed']);
});

test('the Overseer keeps its fixed instructions; an agent\'s instructions travel with who answers to its next session', async t => {
  const { fixture, context, file } = await world(t);
  const { setUnitRunsIn } = await import('../engine/service/units.mjs');
  const overseer = path.join(fixture.paths.mind, 'user', 'state', 'overseer.md');
  await writeFile(overseer, state('auto', 'overseer'));
  await assert.rejects(setUnitRunsIn(context, 'root:overseer', { machine: context.paths.machine, runsIn: { client: 'codex', model: 'strong', effort: 'high', mode: null }, expectedRevision: hashBytes(await readFile(overseer)), instructions: 'Do less.' }), { code: 'invalid_body' });
  await setUnitRunsIn(context, UNIT, { machine: context.paths.machine, runsIn: { client: 'codex', model: 'strong', effort: 'auto', mode: null }, expectedRevision: hashBytes(await readFile(file)), instructions: 'Only the cart folder.' });
  assert.match(await readFile(file, 'utf8'), /^instructions: "Only the cart folder\."$/m);
  const unit = (await readProjection(context)).units.find(item => item.id === UNIT);
  assert.equal(unit.instructions, 'Only the cart folder.');
  const started = await start(context, file);
  assert.equal((await readDetail(context, 'sessions', started.result.sessionId)).setup.instructions, 'Only the cart folder.');
});

test('Sign in opens the provider\'s own sign-in window and reads nothing of it', async t => {
  const { fixture, context } = await world(t);
  const { signInProvider } = await import('../engine/service/accounts.mjs');
  const opened = [];
  const owner = { ...context, homeDir: fixture.root, openTerminal: async request => { opened.push(request); } };
  assert.deepEqual(await signInProvider(owner, { client: 'codex' }), { client: 'codex', state: 'opened' });
  await signInProvider(owner, { client: 'cursor' });
  assert.deepEqual(opened.map(item => [item.client, item.command, item.variable]), [['codex', 'codex login', 'CODEX_HOME'], ['cursor', 'cursor-agent login', 'ONEM1ND_SIGN_IN']]);
  assert.equal(opened[0].home, path.join(fixture.root, '.codex'));
  await assert.rejects(signInProvider(owner, { client: 'copilot' }), { code: 'invalid_body' });
  await assert.rejects(signInProvider(context, { client: 'codex' }), { code: 'terminal_unavailable' });
});

test('a plan draft waits on the person and counts in the bar, on the lead\'s conversation', async t => {
  const { fixture, context } = await world(t);
  const { planBytes, planRevision } = await import('../engine/service/plans.mjs');
  const id = '6f1d2c3b-4a5e-4f60-8a71-9b8c7d6e5f40';
  const record = planRevision({ format: 'hivem1nd-plan-v1', id, clusterId: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d', chatId: 'chat-shop', machine: 'DESKTOP', title: 'Cart work', branch: 'cart-work', mode: 'planning', // Compatibility: persisted format identifier.
    tasks: [], roles: { coordinator: { kind: 'unit', unitId: UNIT } }, approved: false });
  const file = path.join(fixture.paths.mind, 'user', 'gui', 'plans', id, 'plan.json');
  await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, planBytes(record));
  const view = await readProjection(context);
  const draft = view.waiting.find(item => item.kind === 'plan-draft');
  assert.deepEqual([draft?.unitId, draft?.planId, draft?.title], [UNIT, id, 'Cart work']);
  assert.ok(view.counts.waiting >= 1);
  assert.equal(view.units.find(item => item.id === UNIT).live.kind, 'waiting');
});

// N1: one message, one start. The mark covers the start in progress and is gone once it has failed or succeeded.
test('a message starts one session; a failed start leaves no mark, so the next message tries again', async t => {
  const { fixture, context } = await world(t);
  const { createChat, deliverNotifications, postChat } = await import('../engine/service/chats.mjs');
  const { openLedger } = await import('../engine/sync/limits.mjs');
  // A session counts as open only when this process registered it, so the clock of this test is the real one.
  fixture.clock.now = Date.now();
  context.beat = { state: 'running', heartbeatAt: new Date(fixture.clock.now).toISOString() };
  context.ledger = openLedger({ store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now, machine: fixture.machine });
  const requests = async () => (await readdir(path.join(fixture.paths.mind, 'user', 'relay', 'requests', 'DESKTOP')).catch(() => [])).length;
  const open = async () => (await readSessions(context)).filter(session => session.unitId === UNIT && session.state !== 'stopped');
  const until = async (check, what) => {
    for (let tries = 0; tries < 1500; tries++) {
      if (await check()) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.fail(`Timed out waiting for ${what}`);
  };
  const use = transcript => { context.adapters.codex = createNativeAdapter('codex', { fixture: true, models: ['strong'], efforts: ['low', 'medium', 'high'], transcript, turn: TURN }); context.closers.push(context.adapters.codex); };
  const answering = thread => HANDSHAKE.map(line => line.replace('thread-1', thread));
  const errors = [];
  t.mock.method(process.stderr, 'write', text => { errors.push(String(text)); return true; });
  const { chat } = await createChat(context, { members: [UNIT] });
  const send = async body => { const message = await postChat(context, chat.id, { body }); await deliverNotifications(context, message.id); };

  // The client does not answer: the start of this message fails.
  use([]);
  await send('First.');
  await until(() => errors.some(line => line.includes('did not start on its message')), 'the failed start');
  assert.equal(await requests(), 1);

  // The same minute, the client answers: the next message starts it.
  use(answering('thread-n1'));
  await send('Second.');
  await until(async () => (await open()).length === 1 && !context.store.sessionLaunches?.size, 'the session of the second message');
  assert.equal(await requests(), 2);

  // A third one finds the open session.
  await send('Third.');
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.deepEqual([await requests(), (await open()).length], [2, 1]);

  // Once that session stops, a message starts the next one, without waiting out any window.
  await stopSession(context, (await open())[0].id, { confirmed: true });
  use(answering('thread-n2'));
  await send('Fourth.');
  await until(async () => (await open()).length === 1 && !context.store.sessionLaunches?.size, 'the session after the stop');
  assert.equal(await requests(), 3);
});

// N7: the pass the service makes as it starts again. The programs of the run before ended with it.
const restarted = context => ({ ...context, ownedPids: new Set(), ownedExecutions: new Set() });
const journalsOf = async fixture => {
  const folder = path.join(fixture.paths.localDirectory, 'session-starts');
  return Promise.all((await readdir(folder)).filter(name => name.endsWith('.json')).map(async name => JSON.parse(await readFile(path.join(folder, name), 'utf8'))));
};

test('after a restart a session with no program is stopped, offered by Resume all, and its agent can start again', async t => {
  const { fixture, context, file } = await world(t);
  const { recoverService } = await import('../engine/service/recovery.mjs');
  const { readStopAll, resumeAllSessions } = await import('../engine/service/stop-all.mjs');
  const { liveState } = await sessions();
  // The turn is still under way when the service goes.
  const adapter = () => createNativeAdapter('codex', { fixture: true, models: ['strong'], efforts: ['medium'], transcript: HANDSHAKE, turn: TURN.slice(0, 1) });
  context.adapters.codex = adapter();
  context.closers.push(context.adapters.codex);
  const started = await enqueueStart(context, { unitId: UNIT, stateRevision: hashBytes(await readFile(file)), prompt: 'Work.', runMode: 'chat' });
  const id = started.result.sessionId;
  for (let tries = 0; tries < 200 && (await readSessions(context)).find(item => item.id === id)?.activity !== 'busy'; tries++) await new Promise(resolve => setTimeout(resolve, 20));
  // The service that owns the program leaves its session alone.
  assert.deepEqual((await recoverService(context)).stopped, []);
  assert.deepEqual((await journalsOf(fixture)).map(journal => journal.phase), ['registered']);

  const next = restarted(context);
  fixture.clock.now += 1000;
  const outcome = await recoverService(next);
  assert.deepEqual(outcome.stopped.map(item => [item.sessionId, item.unitId, item.cut.kind]), [[id, UNIT, 'reply']]);
  const session = (await readSessions(next)).find(item => item.id === id);
  assert.deepEqual([session.state, session.endReason], ['stopped', 'service-restarted']);
  assert.equal(liveState({ unit: { id: UNIT }, sessions: await readSessions(next) }).kind, 'stopped');
  assert.deepEqual((await journalsOf(fixture)).map(journal => journal.phase), ['stopped']);
  const record = await readStopAll(next);
  assert.deepEqual([record.by, record.resumedAt, record.sessions.map(item => [item.sessionId, item.state, item.cut.kind])], ['restart', null, [[id, 'stopped', 'reply']]]);

  // A second pass finds nothing and leaves the offer as it is.
  fixture.clock.now += 1000;
  assert.deepEqual((await recoverService(restarted(context))).stopped, []);
  assert.equal((await readStopAll(next)).stoppedAt, record.stoppedAt);

  const asked = [];
  await resumeAllSessions(next, {}, { start: async request => { asked.push(request.unitId); } });
  assert.deepEqual(asked, [UNIT]);
  context.beat = { state: 'running', heartbeatAt: new Date(fixture.clock.now).toISOString() };
  const again = await start(context, file);
  assert.equal(again.result.state, 'started');
});

test('after a restart a start never tried fails and says why, and nothing is launched', async t => {
  const { fixture, context, file } = await world(t);
  const { recoverService } = await import('../engine/service/recovery.mjs');
  const { latestLaunches, liveState } = await sessions();
  let created = 0;
  const create = context.adapters.codex.create;
  context.adapters.codex.create = (...args) => { created += 1; return create(...args); };
  const queued = await enqueueStart(context, { unitId: UNIT, stateRevision: hashBytes(await readFile(file)), prompt: 'Work.', runMode: 'chat', queueOnly: true });
  await recoverService(restarted(context));
  const { readStartRequest } = await import('../engine/service/adapters.mjs');
  const read = await readStartRequest(context, queued.request.id, { readOnly: true });
  assert.deepEqual([read.result.state, read.result.error.code, created], ['failed', 'service_restarted', 0]);
  const launch = latestLaunches([queued.request], [read.result]).get(UNIT);
  assert.deepEqual([liveState({ unit: { id: UNIT }, launch }).kind, liveState({ unit: { id: UNIT }, launch }).detail], ['failed', 'service_restarted']);
  const { stateLineModel } = await import('../gui/app/session-chat.mjs');
  assert.equal(stateLineModel(liveState({ unit: { id: UNIT }, launch }), { providerName: () => 'Codex' }).detail, 'ONEM1ND closed before Codex started.');
});

test('after a restart a start that was cut in the middle fails and no longer holds its agent', async t => {
  const { fixture, context, file } = await world(t);
  const { recoverService } = await import('../engine/service/recovery.mjs');
  context.launchFault = 'gap';
  await assert.rejects(() => start(context, file), { code: 'injected_crash' });
  context.launchFault = null;
  await assert.rejects(() => start(context, file), { code: 'unit_in_use' });
  await recoverService(restarted(context));
  assert.ok((await journalsOf(fixture)).every(journal => journal.phase === 'failed'));
  assert.equal((await start(context, file)).result.state, 'started');
});

// N8: a turn with no output for a set time says so, with Stop and Keep waiting.
test('a quiet turn shows since when, with Stop and Keep waiting, until it is heard again or ends', async t => {
  const { fixture, context, file } = await world(t);
  const watch = await import('../engine/service/watchdog.mjs');
  const { liveState } = await sessions();
  const { stateLineModel } = await import('../gui/app/session-chat.mjs');
  context.adapters.codex = createNativeAdapter('codex', { fixture: true, models: ['strong'], efforts: ['medium'], transcript: HANDSHAKE, turn: TURN.slice(0, 1) });
  context.closers.push(context.adapters.codex);
  const started = await enqueueStart(context, { unitId: UNIT, stateRevision: hashBytes(await readFile(file)), prompt: 'Work.', runMode: 'chat' });
  const id = started.result.sessionId;
  for (let tries = 0; tries < 200 && !context.store.turnWatch?.has(id); tries++) await new Promise(resolve => setTimeout(resolve, 20));
  const since = new Date(fixture.clock.now).toISOString();
  const live = async () => liveState({ unit: { id: UNIT }, sessions: await readSessions(context) });

  fixture.clock.now += watch.QUIET_AFTER_MS - 1;
  assert.deepEqual(await watch.lookForQuietTurns(context), []);
  fixture.clock.now += 1;
  assert.deepEqual(await watch.lookForQuietTurns(context), [id]);
  const quiet = await live();
  assert.deepEqual([quiet.kind, quiet.quiet, quiet.at], ['working', true, since]);
  const line = stateLineModel(quiet, { providerName: () => 'Codex', now: fixture.clock.now });
  assert.deepEqual([line.kind, line.title, line.actions.map(action => action.label)], ['quiet', 'No output for 5 min', ['Keep waiting']]);
  assert.deepEqual(await watch.lookForQuietTurns(context), [], 'said once');

  assert.deepEqual(await watch.keepWaiting(context, id), { sessionId: id, waiting: true });
  assert.equal((await live()).quiet, undefined);
  fixture.clock.now += watch.QUIET_AFTER_MS;
  assert.deepEqual(await watch.lookForQuietTurns(context), [id], 'and says it again after another wait');
  await watch.turnHeard(context, id);
  assert.equal((await live()).quiet, undefined, 'output ends the quiet');
  watch.turnOver(context, id);
  fixture.clock.now += watch.QUIET_AFTER_MS;
  assert.deepEqual(await watch.lookForQuietTurns(context), []);
  await assert.rejects(watch.keepWaiting(context, id), { code: 'turn_not_open' });
});

test('what a program says outside a turn does not open one to watch', async t => {
  const { context } = await world(t);
  const watch = await import('../engine/service/watchdog.mjs');
  await watch.turnHeard(context, 'session-1');
  assert.equal(context.store.turnWatch?.size ?? 0, 0);
  watch.turnAwaited(context, 'session-1');
  assert.equal(context.store.turnWatch.size, 1);
});
