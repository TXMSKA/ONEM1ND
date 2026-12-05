import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { createNativeAdapter, enqueueStart } from '../engine/service/adapters.mjs';
import { hashBytes } from '../engine/service/identity.mjs';
import { readProjection } from '../engine/service/projection.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

// P17: the live states the board draws (4-03b starting, 4-03c answering), and what a restart cut (11-4). The service reads where a turn
// stands from the native messages; the command that runs is kept in the local folder so the recovery pass can name it.
const UNIT = 'project:shop:executor-shop';
const HANDSHAKE = [
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"onem1nd","title":"ONEM1ND","version":"3.0.0"}}}',
  '{"jsonrpc":"2.0","id":2,"method":"thread/start","params":{"cwd":"C:/work","model":"strong"}}',
  '{"jsonrpc":"2.0","id":2,"result":{"thread":{"id":"thread-1"}}}',
];
const COMMAND = '{"jsonrpc":"2.0","method":"item/started","params":{"threadId":"thread-1","item":{"id":"c1","type":"commandExecution","command":"npm test"}}}';
const COMMAND_DONE = '{"jsonrpc":"2.0","method":"item/completed","params":{"threadId":"thread-1","item":{"id":"c1","type":"commandExecution","command":"npm test","status":"completed","exitCode":0,"durationMs":900}}}';
const REPLY = '{"jsonrpc":"2.0","method":"item/started","params":{"threadId":"thread-1","item":{"id":"m1","type":"agentMessage"}}}';
const state = `unit: executor-shop\nunit-id: ${UNIT}\nrole: executor\nstate: in\nmachine: DESKTOP\nruns-in: {"client":"codex","model":"strong","effort":"medium","mode":null}\n\n`;

async function world(t, turn) {
  const fixture = await makeCoreFixture();
  const adapter = createNativeAdapter('codex', { fixture: true, models: ['strong'], efforts: ['low', 'medium', 'high'], transcript: HANDSHAKE, turn });
  const context = { store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now, beat: { state: 'running', heartbeatAt: new Date(fixture.clock.now).toISOString() },
    principal: { unitId: 'root:master', audience: 'desktop' }, adapters: { codex: adapter }, projects: [{ name: 'shop', localPath: fixture.root }], ownedPids: new Set(), closers: [adapter] };
  t.after(async () => { for (const item of context.closers) await item.close?.(); await dispose(fixture); });
  await mkdir(path.join(fixture.paths.mind, 'user', 'state'), { recursive: true });
  const file = path.join(fixture.paths.mind, 'user', 'state', 'executor-shop.md');
  await writeFile(file, state);
  return { fixture, context, file };
}
const liveOf = async context => (await readProjection(context)).units.find(unit => unit.id === UNIT)?.live;
const until = async (read, ok, what) => {
  for (let tries = 0; tries < 200; tries++) { const value = await read(); if (ok(value)) return value; await new Promise(resolve => setTimeout(resolve, 20)); }
  assert.fail(`never reached: ${what}`);
};

test('the phases of a turn are read from each protocol: the step that runs, answering, thinking, and the steps taken', async () => {
  const { turnPhases } = await import('../engine/service/turn-now.mjs');
  const codex = turnPhases();
  const run = { method: 'item/started', params: { item: { id: 'c', type: 'commandExecution', command: ['npm', 'test'] } } };
  assert.deepEqual(codex.see('s', run), { phase: 'running', command: 'npm test', step: { kind: 'run', name: 'npm test' }, steps: 1 });
  assert.equal(codex.see('s', run), null, 'the same state is not told twice');
  assert.deepEqual(codex.see('s', { method: 'item/completed', params: { item: { id: 'c', type: 'commandExecution' } } }), { phase: 'thinking', command: null, step: null, steps: 1 });
  assert.deepEqual(codex.see('s', { method: 'item/started', params: { item: { id: 'f', type: 'fileChange', changes: [{ path: 'C:\\plants\\src\\app.js' }] } } }), { phase: 'running', command: null, step: { kind: 'edit', name: 'app.js' }, steps: 2 });
  assert.deepEqual(codex.see('s', { method: 'item/completed', params: { item: { id: 'f', type: 'fileChange' } } }), { phase: 'thinking', command: null, step: null, steps: 2 });
  assert.deepEqual(codex.see('s', { method: 'item/started', params: { item: { id: 'w', type: 'webSearch' } } }).step, { kind: 'search', name: '' });
  assert.deepEqual(codex.see('s', { method: 'item/completed', params: { item: { id: 'w', type: 'webSearch' } } }).phase, 'thinking');
  assert.deepEqual(codex.see('s', { method: 'item/started', params: { item: { id: 'm', type: 'agentMessage' } } }), { phase: 'answering', command: null, step: null, steps: 3 });
  assert.deepEqual(codex.see('s', { method: 'item/completed', params: { item: { id: 'm', type: 'agentMessage', text: 'Done.' } } }), { phase: 'thinking', command: null, step: null, steps: 3 });
  assert.equal(codex.clear('s'), true);
  assert.equal(codex.current('s'), null);

  const claude = turnPhases();
  assert.deepEqual(claude.see('c', { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'Plan.' }, { type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'npm run lint' } }] } }),
    { phase: 'running', command: 'npm run lint', step: { kind: 'run', name: 'npm run lint' }, steps: 1 });
  assert.deepEqual(claude.see('c', { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'b1' }] } }), { phase: 'thinking', command: null, step: null, steps: 1 });
  assert.deepEqual(claude.see('c', { type: 'assistant', message: { content: [{ type: 'text', text: 'Fixed.' }] } }), { phase: 'answering', command: null, step: null, steps: 1 });
  // A file edit says its file and is no command (nothing is cut by a restart that a command could be repeated for).
  assert.deepEqual(claude.see('c', { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'e1', name: 'Edit', input: { file_path: 'src/a.js' } }] } }), { phase: 'running', command: null, step: { kind: 'edit', name: 'a.js' }, steps: 2 });
  assert.deepEqual(claude.see('c', { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: 'src/b.js' } }] } }).step, { kind: 'read', name: 'b.js' });
  assert.deepEqual(claude.see('c', { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'g1', name: 'Grep', input: { pattern: 'todo' } }] } }).step, { kind: 'search', name: '' });
  assert.deepEqual(claude.see('c', { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'x1', name: 'WebFetch', input: { url: 'https://example.com' } }] } }).step, { kind: 'other', name: 'WebFetch' });

  const cursor = turnPhases();
  assert.deepEqual(cursor.see('k', { method: 'session/update', params: { update: { sessionUpdate: 'tool_call', toolCallId: 't1', rawInput: { command: 'ls' } } } }), { phase: 'running', command: 'ls', step: { kind: 'run', name: 'ls' }, steps: 1 });
  assert.deepEqual(cursor.see('k', { method: 'session/update', params: { update: { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' } } }), { phase: 'thinking', command: null, step: null, steps: 1 });
  assert.deepEqual(cursor.see('k', { method: 'session/update', params: { update: { sessionUpdate: 'tool_call', toolCallId: 't2', kind: 'edit', content: [{ type: 'diff', path: 'D:\\x\\home.css' }] } } }).step, { kind: 'edit', name: 'home.css' });
  cursor.see('k', { method: 'session/update', params: { update: { sessionUpdate: 'tool_call_update', toolCallId: 't2', status: 'completed' } } });
  assert.equal(cursor.see('k', { method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { text: 'Hi' } } } }).phase, 'answering');
});

test('live state: a start in progress is starting with its request, a turn that writes its reply is answering, a restart keeps what it cut', async () => {
  const { liveState, START_WINDOW_MS } = await import('../engine/service/sessions.mjs');
  const unit = { id: UNIT };
  const queued = { requestId: 'r1', unitId: UNIT, client: 'codex', at: '2026-12-03T09:12:00.000Z', createdAt: '2026-12-03T09:12:00.000Z', state: 'queued', error: null };
  const now = Date.parse(queued.at) + 5000;
  assert.deepEqual(liveState({ unit, launch: queued, now }), { kind: 'working', phase: 'starting', at: queued.at, client: 'codex', requestId: 'r1' });
  assert.equal(liveState({ unit, launch: queued, now: Date.parse(queued.at) + START_WINDOW_MS + 1 }).kind, 'new', 'a start that took too long is not shown');
  assert.equal(liveState({ unit, launch: { ...queued, state: 'failed', error: { code: 'client_not_found' } }, now }).kind, 'failed');
  const open = { id: 's1', unitId: UNIT, client: 'codex', state: 'registered', registeredAt: '2026-12-03T09:10:00.000Z', activity: 'busy', activityAt: '2026-12-03T09:11:00.000Z' };
  assert.equal(liveState({ unit, sessions: [open], launch: queued, now }).phase, undefined, 'an open session is not starting');
  assert.deepEqual(liveState({ unit, sessions: [open], turnOf: () => ({ phase: 'answering', command: null }) }),
    { kind: 'working', at: open.activityAt, client: 'codex', sessionId: 's1', phase: 'answering' });
  assert.deepEqual(liveState({ unit, sessions: [open], turnOf: () => ({ phase: 'running', command: 'npm test' }) }).command, 'npm test');
  const stepping = liveState({ unit, sessions: [open], turnOf: () => ({ phase: 'running', command: null, step: { kind: 'edit', name: 'app.js' }, steps: 3 }) });
  assert.deepEqual([stepping.step, stepping.steps], [{ kind: 'edit', name: 'app.js' }, 3]);
  const stopped = { ...open, state: 'stopped', endedAt: '2026-12-03T09:14:00.000Z', endReason: 'service-restarted' };
  assert.deepEqual(liveState({ unit, sessions: [stopped], cut: { kind: 'command', what: 'npm test', sessionId: 's1' } }).cut, { kind: 'command', what: 'npm test' });
  assert.equal(liveState({ unit, sessions: [stopped], cut: { kind: 'command', what: 'npm test', sessionId: 'older' } }).cut, undefined, 'a cut of an older session is not this one');
});

test('the service says a start is starting, and the reply being written is answering, through the unit projection', async t => {
  const { context, file } = await world(t, [COMMAND, COMMAND_DONE, REPLY]);
  const queued = await enqueueStart(context, { unitId: UNIT, stateRevision: hashBytes(await readFile(file)), prompt: 'Work.', runMode: 'chat', queueOnly: true });
  const projection = await readProjection(context);
  assert.doesNotThrow(() => structuredClone(projection), 'the projection is cloned into the service cache: it holds plain data only');
  const starting = projection.units.find(unit => unit.id === UNIT).live;
  assert.deepEqual([starting.kind, starting.phase, starting.requestId], ['working', 'starting', queued.request.id]);
});

test('a session that writes its reply is answering, and one that runs a command says which', async t => {
  const { context, file } = await world(t, [COMMAND, COMMAND_DONE, REPLY]);
  await enqueueStart(context, { unitId: UNIT, stateRevision: hashBytes(await readFile(file)), prompt: 'Work.', runMode: 'chat' });
  const live = await until(() => liveOf(context), value => value?.kind === 'working' && value.phase === 'answering', 'answering');
  assert.equal(live.command, undefined);
});

test('a restart names the command it cut; Resume all is offered; the line and the row say it (board 11-4)', async t => {
  const { fixture, context, file } = await world(t, [COMMAND]);
  const { recoverService } = await import('../engine/service/recovery.mjs');
  const { readRunning } = await import('../engine/service/turn-now.mjs');
  const { readStopAll } = await import('../engine/service/stop-all.mjs');
  const started = await enqueueStart(context, { unitId: UNIT, stateRevision: hashBytes(await readFile(file)), prompt: 'Work.', runMode: 'chat' });
  const id = started.result.sessionId;
  const running = await until(() => liveOf(context), value => value?.phase === 'running' && value.command === 'npm test', 'running npm test');
  assert.equal(running.sessionId, id);
  assert.deepEqual([running.step, running.steps], [{ kind: 'run', name: 'npm test' }, 1], 'the step the row, the card and the folded line say');
  assert.equal((await readRunning(context))[id].command, 'npm test', 'the command is kept in the local folder');

  const next = { ...context, ownedPids: new Set(), ownedExecutions: new Set() };
  fixture.clock.now += 1000;
  const outcome = await recoverService(next);
  assert.deepEqual(outcome.stopped.map(item => [item.sessionId, item.by, item.cut]), [[id, 'restart', { kind: 'command', what: 'npm test' }]]);
  assert.deepEqual(await readRunning(next), {}, 'what ran is forgotten once the pass has read it');
  const record = await readStopAll(next);
  assert.deepEqual([record.by, record.resumedAt, record.sessions.map(item => item.cut.what)], ['restart', null, ['npm test']]);

  const live = await liveOf(next);
  assert.deepEqual([live.kind, live.cut], ['stopped', { kind: 'command', what: 'npm test' }]);
  const { stateLineModel } = await import('../gui/app/session-chat.mjs');
  const { liveRowText } = await import('../gui/app/session-copy.mjs');
  assert.deepEqual(stateLineModel(live, { providerName: () => 'OpenAI' }), { kind: 'cutoff', plain: 'Cut off by the restart during npm test', actions: [] });
  assert.equal(stateLineModel(live, { language: 'es' }).plain, 'Interrumpido por el reinicio durante npm test');
  assert.deepEqual([liveRowText(live, 'en'), liveRowText(live, 'es')], ['Cut off', 'Interrumpido']);
});

test('a restart that cut a reply or nothing keeps the stopped line with Resume', async t => {
  const { fixture, context, file } = await world(t, [REPLY]);
  const { recoverService } = await import('../engine/service/recovery.mjs');
  const started = await enqueueStart(context, { unitId: UNIT, stateRevision: hashBytes(await readFile(file)), prompt: 'Work.', runMode: 'chat' });
  await until(() => liveOf(context), value => value?.phase === 'answering', 'answering');
  fixture.clock.now += 1000;
  const outcome = await recoverService({ ...context, ownedPids: new Set(), ownedExecutions: new Set() });
  assert.deepEqual(outcome.stopped.map(item => [item.sessionId, item.cut.kind]), [[started.result.sessionId, 'reply']]);
  const { stateLineModel } = await import('../gui/app/session-chat.mjs');
  const line = stateLineModel(await liveOf(context), { providerName: () => 'OpenAI' });
  assert.deepEqual([line.kind, line.actions.map(action => action.id)], ['stopped', ['resume']]);
});

// QA B 5: what went wrong, and a stop, are never hidden by a wait, findings, a check or a step. The order is written in sessions.mjs (baseLiveState).
test('every pair of live states that can meet shows the one the written order puts first', async () => {
  const { liveState } = await import('../engine/service/sessions.mjs');
  const unit = { id: UNIT }, at = '2026-12-03T09:12:00.000Z', later = '2026-12-03T09:13:00.000Z';
  const open = (extra = {}) => ({ id: 's1', unitId: UNIT, client: 'codex', state: 'registered', registeredAt: '2026-12-03T09:10:00.000Z', activity: 'idle', ...extra });
  const ended = (extra = {}) => open({ state: 'stopped', endedAt: at, endReason: 'native-acknowledged', ...extra });
  const launch = (state, code = null) => ({ requestId: 'r1', unitId: UNIT, client: 'codex', at: later, createdAt: later, state, error: code ? { code } : null });
  // What went wrong, as each source gives it.
  const wrong = {
    'launch failed': { input: { sessions: [ended()], launch: launch('failed', 'client_not_found') }, kind: 'failed' },
    'launch signed out': { input: { sessions: [ended()], launch: launch('failed', 'native_login_unverified') }, kind: 'signedout' },
    'launch limit': { input: { sessions: [ended()], launch: launch('failed', 'usage_limit') }, kind: 'limit' },
    'turn failed': { input: { sessions: [open({ failure: { code: 'client_exited', at } })] }, kind: 'failed' },
    'turn failed, session ended': { input: { sessions: [ended({ failure: { code: 'client_exited', at } })] }, kind: 'failed' },
    'turn signed out': { input: { sessions: [open({ failure: { code: 'client_signed_out', at } })] }, kind: 'signedout' },
    'turn limit': { input: { sessions: [open({ failure: { code: 'usage_limit', at } })] }, kind: 'limit' },
    'quota reached': { input: { sessions: [open({ quota: { exhausted: true, resetAt: later } })] }, kind: 'limit' },
    'session failed': { input: { sessions: [open({ state: 'failed', endedAt: at })] }, kind: 'failed' },
  };
  const hiders = {
    'findings': { waiting: [{ unitId: UNIT, state: 'pending', id: 'findings:1', kind: 'findings', count: 2, since: at }] },
    'an approval': { waiting: [{ unitId: UNIT, state: 'pending', id: 'approval:1', kind: 'approval', since: at }] },
    'a folder wait': { writerWait: { unitId: 'project:shop:builder', folder: 'C:\plants', at } },
    'both waits': { waiting: [{ unitId: UNIT, state: 'pending', id: 'findings:1', kind: 'findings', since: at }], writerWait: { unitId: 'project:shop:builder', folder: 'C:\plants', at } },
    'a step': { turnOf: () => ({ phase: 'running', command: 'npm test', step: { kind: 'run', name: 'npm test' }, steps: 2 }) },
    'a start in progress': { launch: launch('queued') },
    'a check': { check: { id: 'k1', state: 'analysing' } },
  };
  const seen = [];
  for (const [name, source] of Object.entries(wrong)) for (const [other, extra] of Object.entries(hiders)) {
    const input = { unit, now: Date.parse(later) + 1000, ...source.input, ...extra };
    // A start in progress replaces the launch the failure came from only where it is newer; the failure stays first all the same.
    // A newer start also puts the failure of the turn before it in the past (the launch is newer than the session).
    if (extra.launch && (source.input.launch || name.startsWith('turn'))) continue;
    const live = liveState(input);
    // An approval waits on the person: it is above a stop, never above a failure, a limit or a sign-out.
    const expected = other === 'an approval' && source.kind === 'stopped' ? 'waiting' : source.kind;
    assert.equal(live.kind, expected, `${name} + ${other}`);
    seen.push(`${name} + ${other}`);
  }
  // A stop is hidden by no findings, no folder wait, no check and no step; a start in progress shows (3); an approval shows (2).
  const stopped = { sessions: [ended()] };
  for (const [other, extra] of Object.entries(hiders)) {
    const live = liveState({ unit, now: Date.parse(later) + 1000, ...stopped, ...extra });
    // A folder wait whose message is newer than the stop is what happens now (a message to an agent with no session open); an older one is past.
    const expected = other === 'an approval' ? 'waiting' : other === 'a start in progress' ? 'working' : other === 'a folder wait' || other === 'both waits' ? 'waiting-on' : 'stopped';
    assert.equal(live.kind, expected, `stopped + ${other}`);
    seen.push(`stopped + ${other}`);
  }
  assert.equal(liveState({ unit, sessions: [ended()], writerWait: { unitId: 'project:shop:builder', folder: 'C:\plants', at: '2026-12-03T09:00:00.000Z' } }).kind, 'stopped', 'a folder wait older than the stop is past');
  assert.equal(liveState({ unit, sessions: [ended()], writerWait: { unitId: 'project:shop:builder', folder: 'C:\plants', at: later } }).kind, 'waiting-on', 'a message held after the stop');
  // A start held for the agent that writes in the folder (the Start button, no session yet) is a folder wait, not a start in progress.
  const queued = { requestId: 'r1', unitId: UNIT, client: 'codex', at: later, createdAt: later, state: 'queued', error: null };
  assert.equal(liveState({ unit, launch: queued, now: Date.parse(later) + 1000, writerWait: { unitId: 'project:shop:builder', folder: 'C:\plants', at: later } }).kind, 'waiting-on');
  assert.equal(liveState({ unit, launch: queued, now: Date.parse(later) + 1000 }).phase, 'starting');
  // Findings come after a running or idle session, as before; a wait for the person shows on a conversation that never started.
  assert.equal(liveState({ unit, sessions: [open()], waiting: hiders.findings.waiting }).kind, 'waiting');
  assert.equal(liveState({ unit, sessions: [open()], writerWait: hiders['a folder wait'].writerWait }).kind, 'waiting-on');
  assert.equal(liveState({ unit, waiting: hiders.findings.waiting }).kind, 'waiting');
  assert.equal(liveState({ unit, sessions: [open({ activity: 'busy', activityAt: at })], check: { id: 'k1', state: 'running' } }).phase, 'analysing');
  assert.ok(seen.length > 60, `${seen.length} pairs`);
});
