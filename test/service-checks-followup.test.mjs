import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { startCheck, readChecks, offerProtocols, runChecked, declineOffer, reportStep, stopCheck, rerunProtocol, settleRecord, SETTLE_AFTER_MS, reportLines, markSeen, checksForView, settleTurnEnd } from '../engine/service/checks.mjs';
import { releaseChangeHeld } from '../engine/service/chats.mjs';
import { liveState } from '../engine/service/sessions.mjs';
import { parseProtocol, stopsAtFail } from '../engine/service/protocols.mjs';
import { runView } from '../gui/app/checks-view.mjs';
import { readDetail, readCollection } from '../engine/service/projection.mjs';
import { openLedger } from '../engine/sync/limits.mjs';
import { makePlanFixture } from './service-plans.test.mjs';

// P19 follow-up: the verdicts in the task's Report (files.md), E:11.4 when the session ends by itself, and the row and the card (boards 9-1b, 9-2b).
const SAMPLE = (name, steps = 3) => `name: ${name}\npurpose: Check ${name}.\nscope: ${name} work\ntrigger: manual\nrepeat: once\nstop: never\nreport: the table\n\n## Steps\n\n${Array.from({ length: steps }, (_, i) => `${i + 1}. Step ${i + 1}.\n   Task: a.\n   Time: 1 minute.\n   Result: b.\n`).join('\n')}`;
async function fixture(t, { task = true, count = 2 } = {}) {
  const state = await makePlanFixture(t, { count, task });
  state.context.ledger = openLedger({ store: state.store, paths: state.paths, now: () => state.clock.now, machine: state.machine });
  for (const name of ['interface', 'data', 'mobile']) {
    const file = path.join(state.paths.mind, 'knowledge', 'design', 'protocols', `${name}.md`);
    await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, SAMPLE(name, name === 'data' ? 4 : 3));
  }
  return state;
}
async function agentSession(state, unit) {
  const sessionId = randomUUID(), registrationId = randomUUID(), directory = path.join(state.paths.mind, 'user', 'relay', 'sessions');
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, `${registrationId}.json`), JSON.stringify({ kind: 'registration', registrationId, instanceId: `service-${state.machine}`, sessionId,
    unit: unit.id.split(':').at(-1), unitId: unit.id, scopeId: 'root', nativeSessionId: `native-${sessionId}`, client: 'codex', machine: state.machine,
    registeredAt: new Date(state.clock.now).toISOString() }));
  const actor = { audience: 'agent', unitId: unit.id, sessionId, client: 'codex' };
  return { ...state.context, principal: actor, credential: actor };
}
const report = (session, protocol, step, steps, verdict, finding) => reportStep(session, { protocol, step, steps, verdict, ...(finding ? { finding } : {}) });
const taskText = state => readFile(path.join(state.paths.mind, 'user', 'tasks', '001.md'), 'utf8');
const reportOf = async state => (await taskText(state)).split('## Report')[1] ?? '';
async function run3(state, builder, { task = 'root:001', names = ['interface', 'data', 'mobile'] } = {}) {
  const session = await agentSession(state, builder);
  const check = await startCheck(state.context, builder.id, task ? { taskId: task } : {});
  const offered = await offerProtocols(session, { matches: ['interface', 'data', 'mobile'].map(name => ({ name, why: `${name} changed` })) });
  assert.equal(offered.id, check.id);
  return { session, offered, running: await runChecked(state.context, offered.id, { names }) };
}

test('the verdicts of every step go under the task Report when the check ends, and the protocols left out are recorded as declined (files.md)', async t => {
  const state = await fixture(t), [builder] = state.units;
  assert.equal((await reportOf(state)).includes('check'), false);
  const { session, running } = await run3(state, builder, { names: ['interface', 'data'] });
  await report(session, 'interface', 1, 3, 'pass'); await report(session, 'interface', 2, 3, 'not applicable'); await report(session, 'interface', 3, 3, 'pass');
  assert.equal((await reportOf(state)).includes('check'), false, 'nothing is written while a protocol still runs');
  await report(session, 'data', 1, 4, 'pass'); await report(session, 'data', 2, 4, 'fail', 'plants.json has no schema version'); await report(session, 'data', 3, 4, 'pass');
  const done = await report(session, 'data', 4, 4, 'not verifiable');
  assert.equal(done.state, 'done');
  const text = await reportOf(state), day = new Date(state.clock.now).toISOString().slice(0, 10);
  assert.match(text, new RegExp(`check ${day}: interface: pass\\. Steps: 1 pass; 2 not applicable; 3 pass\\.`));
  assert.match(text, new RegExp(`check ${day}: data: fail\\. Steps: 1 pass; 2 fail \\(plants\\.json has no schema version\\); 3 pass; 4 not verifiable\\.`));
  assert.match(text, new RegExp(`check ${day}: mobile: declined`));
  assert.match(await taskText(state), /## Request\nKeep the accepted draft\./, 'the rest of the task is untouched');
  assert.equal((await readChecks(state.context, { unitId: builder.id })).items[0].reported, true);
  assert.equal((text.match(/check /g) ?? []).length, 3);
  // a later read or a second step report does not write the lines again
  await readChecks(state.context, { unitId: builder.id });
  assert.equal(((await reportOf(state)).match(/check /g) ?? []).length, 3);
  assert.equal(running.state, 'running');
});

test('Stop writes "not finished" under the Report, Not now writes every protocol as declined, a check with no task writes nothing (E:11.4)', async t => {
  const state = await fixture(t), [builder, other] = state.units;
  const { session, offered } = await run3(state, builder, { names: ['interface', 'data'] });
  await report(session, 'interface', 1, 3, 'pass');
  const stopped = await stopCheck(state.context, offered.id);
  assert.equal(stopped.state, 'stopped');
  assert.match(await reportOf(state), /interface: not finished\. Steps: 1 pass; 2 not run; 3 not run\./);
  assert.match(await reportOf(state), /data: not finished\. Steps: 1 not run; 2 not run; 3 not run; 4 not run\./);
  // Run again starts one protocol over, and the lines of its new run are written when it ends
  await rerunProtocol(state.context, offered.id, { name: 'interface' });
  for (const step of [1, 2, 3]) await report(session, 'interface', step, 3, 'pass');
  assert.match(await reportOf(state), /interface: pass\. Steps: 1 pass; 2 pass; 3 pass\./);
  // Not now
  const second = await startCheck(state.context, other.id, { taskId: 'root:001' });
  const offer2 = await offerProtocols(await agentSession(state, other), { matches: [{ name: 'mobile', why: 'x' }] });
  assert.equal(offer2.id, second.id);
  await declineOffer(state.context, second.id);
  assert.match(await reportOf(state), /mobile: declined/);
  // no task: the check keeps its verdicts and the task file is not touched
  const before = await taskText(state), third = await startCheck(state.context, builder.id);
  await offerProtocols(session, { matches: [{ name: 'mobile', why: 'x' }] });
  await runChecked(state.context, third.id, { names: ['mobile'] });
  for (const step of [1, 2, 3]) await report(session, 'mobile', step, 3, 'pass');
  assert.equal(await taskText(state), before);
  // a task that is not there is not an error
  const ghost = await startCheck(state.context, other.id, { taskId: 'root:099' });
  await offerProtocols(await agentSession(state, other), { matches: [] });
  assert.equal((await readChecks(state.context, { unitId: other.id })).items.find(item => item.id === ghost.id).state, 'done');
});

test('reportLines names each protocol with its outcome and its steps in the words of the verdicts table', () => {
  const lines = reportLines({ offer: { matches: [{ name: 'a' }, { name: 'b' }] }, runs: [{ name: 'a', state: 'passed', steps: 2, verdicts: [{ verdict: 'pass' }, { verdict: 'pass' }] }] }, '2026-12-02');
  assert.deepEqual(lines, ['check 2026-12-02: b: declined', 'check 2026-12-02: a: pass. Steps: 1 pass; 2 pass.']);
});

test('E:11.4: a check whose session stopped, failed, hit its limit, signed out or never started ends; a session that works keeps it', () => {
  const at = '2026-12-02T09:00:00.000Z', late = Date.parse(at) + SETTLE_AFTER_MS + 1;
  const running = { state: 'running', updatedAt: at, runs: [{ name: 'a', state: 'passed' }, { name: 'b', state: 'running', step: 1, steps: 3 }, { name: 'c', state: 'waiting', step: 0, steps: 2 }] };
  for (const kind of ['stopped', 'failed', 'limit', 'signedout', 'new']) {
    const settled = settleRecord(running, { kind }, late);
    assert.deepEqual([settled.state, ...settled.runs.map(run => run.state)], ['stopped', 'passed', 'not-finished', 'not-finished'], kind);
    assert.equal(settleRecord({ state: 'analysing', updatedAt: at, runs: [] }, { kind }, late).state, 'withdrawn', kind);
  }
  for (const kind of ['working', 'ready', 'waiting', 'waiting-on']) assert.equal(settleRecord(running, { kind }, late), null, kind);
  // a check younger than the window, an offer, a finished check and a missing state are left alone
  assert.equal(settleRecord(running, { kind: 'stopped' }, Date.parse(at) + 1000), null);
  assert.equal(settleRecord({ ...running, state: 'offered' }, { kind: 'stopped' }, late), null);
  assert.equal(settleRecord({ ...running, state: 'done' }, { kind: 'stopped' }, late), null);
  assert.equal(settleRecord(running, null, late), null);
});

test('E:11.4 on the service: the check is read as over once the session of its agent is gone, and Run again and a new Check work', async t => {
  const state = await fixture(t, { count: 3 }), [builder, other, lone] = state.units;
  const { session, offered } = await run3(state, builder, { names: ['interface', 'data'] });
  await report(session, 'interface', 1, 3, 'pass'); await report(session, 'interface', 2, 3, 'pass'); await report(session, 'interface', 3, 3, 'pass');
  await report(session, 'data', 1, 4, 'pass');
  // the agent works (a registered session): nothing changes, even long after
  state.clock.now += SETTLE_AFTER_MS * 3;
  assert.equal((await readChecks(state.context, { unitId: builder.id })).items[0].state, 'running');
  // each way the session can end, read through the real state of the unit
  for (const kind of ['stopped', 'failed', 'limit']) {
    const again = await startCheck(state.context, other.id);
    await offerProtocols(await agentSession(state, other), { matches: [{ name: 'mobile', why: 'x' }] });
    await runChecked(state.context, again.id, { names: ['mobile'] });
    state.clock.now += SETTLE_AFTER_MS + 1000;
    state.context.checkLiveOf = async () => ({ kind });
    const read = (await readChecks(state.context, { unitId: other.id })).items[0];
    assert.deepEqual([read.id, read.state, read.runs[0].state], [again.id, 'stopped', 'not-finished'], kind);
    delete state.context.checkLiveOf;
    await rerunProtocol(state.context, again.id, { name: 'mobile' }); await stopCheck(state.context, again.id);
  }
  // an agent with no session at all: the real projection says `new`, and the check that analysed for nobody is withdrawn
  const nobody = await startCheck(state.context, lone.id);
  state.clock.now += SETTLE_AFTER_MS + 1000;
  assert.deepEqual((await readChecks(state.context, { unitId: lone.id })).items.filter(item => item.id === nobody.id), []);
  assert.equal((await startCheck(state.context, lone.id)).state, 'analysing');
  assert.equal(offered.state, 'offered');
});

test('9-1b: while a check analyses or runs the state of the conversation is working with phase analysing, and nothing it hides', () => {
  const unit = { id: 'a:one', runsIn: { client: 'codex' } }, open = { id: 's1', unitId: 'a:one', state: 'open', client: 'codex', activity: 'idle', registeredAt: '2026-12-02T09:00:00Z' };
  for (const state of ['analysing', 'running']) {
    const live = liveState({ unit, sessions: [open], check: { id: 'c1', state } });
    assert.deepEqual([live.kind, live.phase, live.checkId], ['working', 'analysing', 'c1']);
    const busy = liveState({ unit, sessions: [{ ...open, activity: 'busy' }], check: { id: 'c1', state } });
    assert.deepEqual([busy.kind, busy.phase], ['working', 'analysing']);
  }
  assert.equal(liveState({ unit, sessions: [open] }).kind, 'ready');
  for (const state of ['offered', 'done', 'stopped']) assert.equal(liveState({ unit, sessions: [open], check: { id: 'c1', state } }).kind, 'ready');
  // a start, a wait, a limit and a stop keep their own state
  assert.equal(liveState({ unit, sessions: [], launch: { state: 'queued', at: '2026-12-02T09:00:00Z', requestId: 'r' }, now: Date.parse('2026-12-02T09:00:10Z'), check: { id: 'c1', state: 'analysing' } }).phase, 'starting');
  assert.equal(liveState({ unit, sessions: [open], waiting: [{ unitId: 'a:one', state: 'pending', id: 'w', kind: 'question' }], check: { id: 'c1', state: 'analysing' } }).kind, 'waiting');
  assert.equal(liveState({ unit, sessions: [{ ...open, state: 'stopped', endedAt: 'x' }], check: { id: 'c1', state: 'analysing' } }).kind, 'stopped');
  assert.equal(liveState({ unit, sessions: [{ ...open, quota: { exhausted: true, resetAt: '2026-12-02T14:00:00Z' } }], check: { id: 'c1', state: 'running' } }).kind, 'limit');
});

test('9-2b: findings a check kept wait on the person with their count until they are opened, in the projection of the unit', async t => {
  const state = await fixture(t), [builder] = state.units;
  const { session, offered } = await run3(state, builder, { names: ['interface', 'data'] });
  const live = async () => (await readDetail(state.context, 'units', builder.id)).live;
  const items = async () => (await readCollection(state.context, 'waiting', { limit: 100 })).items.filter(item => item.kind === 'findings');
  assert.deepEqual([(await live()).kind, (await live()).phase], ['working', 'analysing']);
  for (const step of [1, 2, 3]) await report(session, 'interface', step, 3, 'pass');
  await report(session, 'data', 1, 4, 'fail', 'no schema version'); await report(session, 'data', 2, 4, 'pass'); await report(session, 'data', 3, 4, 'fail', 'the backup is not written'); await report(session, 'data', 4, 4, 'pass');
  const waiting = await live();
  assert.deepEqual([waiting.kind, waiting.detail, waiting.count], ['waiting', 'findings', 2]);
  const [item] = await items();
  assert.deepEqual([item.unitId, item.count, item.state, item.id], [builder.id, 2, 'pending', `findings:${offered.id}`]);
  // opened: the row and the card stop asking, the check keeps them
  assert.equal((await markSeen(state.context, offered.id)).seen, true);
  assert.equal((await live()).kind, 'ready'); assert.deepEqual(await items(), []);
  assert.equal((await readChecks(state.context, { unitId: builder.id })).items[0].runs[1].findings.length, 2);
  // a check that passed, or one that stopped with nothing found, asks for nothing
  const clean = await startCheck(state.context, builder.id); await offerProtocols(session, { matches: [{ name: 'mobile', why: 'x' }] }); await runChecked(state.context, clean.id, { names: ['mobile'] });
  for (const step of [1, 2, 3]) await report(session, 'mobile', step, 3, 'pass');
  assert.equal((await live()).kind, 'ready'); assert.deepEqual(await items(), []);
});

test('QA 2: the steps of a protocol are the catalogue\'s; the agent\'s total never shortens them and a step beyond them is refused', async t => {
  const state = await fixture(t), [builder] = state.units;
  const { session } = await run3(state, builder, { names: ['interface'] });
  // the agent says there is 1 step: the run still has the 3 of the catalogue and is not passed
  const one = await report(session, 'interface', 1, 1, 'pass');
  assert.deepEqual([one.runs[0].steps, one.runs[0].state, one.state], [3, 'running', 'running']);
  await assert.rejects(report(session, 'interface', 4, 4, 'pass'), { code: 'invalid_body' });
  await report(session, 'interface', 2, 9, 'pass');
  const last = await report(session, 'interface', 3, 2, 'not applicable');
  assert.deepEqual([last.runs[0].steps, last.runs[0].state], [3, 'passed']);
  // a step left out is not a pass: steps 1 and 3 reported, step 2 never
  const lone = await startCheck(state.context, state.units[1].id), other = await agentSession(state, state.units[1]);
  await offerProtocols(other, { matches: [{ name: 'data', why: 'x' }] }); await runChecked(state.context, lone.id, { names: ['data'] });
  for (const step of [1, 3, 4]) await report(other, 'data', step, 4, 'pass');
  const read = (await readChecks(state.context, { unitId: state.units[1].id })).items[0];
  assert.equal(read.runs[0].state, 'running'); assert.equal(read.runs[0].verdicts.filter(Boolean).length, 3);
  assert.equal(runOutcomeOf(read.runs[0]), 'not-finished');
});
const runOutcomeOf = run => (run.verdicts.filter(Boolean).length < run.steps ? 'not-finished' : 'passed');

test('QA 10: Run again writes under the Report only the protocol it reran, and each verdict once', async t => {
  const state = await fixture(t), [builder] = state.units;
  const { session, offered } = await run3(state, builder, { names: ['interface', 'data'] });
  await report(session, 'interface', 1, 3, 'pass');
  await stopCheck(state.context, offered.id);
  const lines = async () => (await reportOf(state)).split(/\r?\n/).filter(line => line.includes('check '));
  assert.equal((await lines()).length, 3); // interface and data not finished, mobile declined
  await rerunProtocol(state.context, offered.id, { name: 'interface' });
  for (const step of [1, 2, 3]) await report(session, 'interface', step, 3, 'pass');
  const all = await lines();
  assert.equal(all.length, 4);
  assert.equal(all.filter(line => line.includes('data: not finished')).length, 1);
  assert.equal(all.filter(line => line.includes('mobile: declined')).length, 1);
  assert.equal(all.filter(line => line.includes('interface:')).length, 2);
  assert.match(all.at(-1), /interface: pass\. Steps: 1 pass; 2 pass; 3 pass\./);
  // and a read or a second Run again of the other protocol does not repeat anything
  await readChecks(state.context, { unitId: builder.id });
  assert.equal((await lines()).length, 4);
  assert.equal(reportLines({ declinedWritten: true, offer: { matches: [{ name: 'm' }] }, runs: [{ name: 'a', state: 'passed', steps: 1, verdicts: [{ verdict: 'pass' }], written: true }, { name: 'b', state: 'passed', steps: 1, verdicts: [{ verdict: 'pass' }] }] }, 'd').length, 1);
});

// G3: a fail the agent says is the stop condition of its protocol settles the run at once (protocol_report, stop: true); a fail without it settles nothing, and the turn that ends with a fail
// recorded on a protocol that stops at a fail settles the run as findings; a run the person stops before any fail stays "not finished" (files.md, Verdicts).
const STOPPING = (name, stop, steps = 3) => SAMPLE(name, steps).replace('stop: never', `stop: ${stop}`);
async function stopFixture(t) {
  const state = await fixture(t), directory = path.join(state.paths.mind, 'knowledge', 'security', 'protocols');
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, 'access-control.md'), STOPPING('access-control', "any request returns another account's data, which is a P0, reported at once, and ends the protocol"));
  await writeFile(path.join(directory, 'secrets.md'), STOPPING('secrets', 'the product ships in one language, in which case the run ends after step 1'));
  return state;
}
async function runStopping(state, builder, names) {
  const session = await agentSession(state, builder);
  await startCheck(state.context, builder.id, { taskId: 'root:001' });
  const offered = await offerProtocols(session, { matches: names.map(name => ({ name, why: 'changed' })) });
  await runChecked(state.context, offered.id, { names });
  return { session, id: offered.id };
}
const stopReport = (session, protocol, step, steps, finding) => reportStep(session, { protocol, step, steps, verdict: 'fail', finding, stop: true });
const cardWords = async (state, builder, name) => {
  const run = (await readChecks(state.context, { unitId: builder.id })).items[0].runs.find(item => item.name === name);
  return { en: runView('en', run), es: runView('es', run) };
};

test('G3: a fail reported with stop settles the run at once: finding, Report, Map count and live state, in both languages of the card', async t => {
  const state = await stopFixture(t), [builder] = state.units;
  const { session, id } = await runStopping(state, builder, ['access-control']);
  const live = async () => (await readDetail(state.context, 'units', builder.id)).live;
  assert.deepEqual([(await live()).kind, (await live()).phase], ['working', 'analysing']);
  const after = await stopReport(session, 'access-control', 1, 3, 'GET /orders/2 returned account B data');
  assert.deepEqual([after.state, after.runs[0].state, after.runs[0].findings, after.runs[0].stoppedAt], ['done', 'findings', ['GET /orders/2 returned account B data'], 1]);
  // the live state settles: the findings wait on the person, not "analysing" for ever
  assert.deepEqual([(await live()).kind, (await live()).detail, (await live()).count], ['waiting', 'findings', 1]);
  assert.equal((await checksForView(state.context)).find(item => item.id === id).findings, 1);
  assert.match(await reportOf(state), /access-control: fail\. Steps: 1 fail \(GET \/orders\/2 returned account B data\); 2 not run \(the protocol stopped at step 1\); 3 not run \(the protocol stopped at step 1\)\./);
  const words = await cardWords(state, builder, 'access-control');
  assert.deepEqual([words.en.words, words.en.action, words.es.words, words.es.action], ['1 finding', 'open', '1 hallazgo', 'open']);
  // the agent that goes on reporting after the stop is told the run is over; Stop on a check that is over changes nothing
  await assert.rejects(report(session, 'access-control', 2, 3, 'pass'), { code: 'check_not_open' });
  await assert.rejects(stopCheck(state.context, id), { code: 'check_closed' });
});

test('G3: stop is only a word on a fail: a pass or a non-boolean with it is refused, and the run message tells the agent when to set it', async t => {
  const state = await stopFixture(t), [builder] = state.units;
  const { session } = await runStopping(state, builder, ['access-control']);
  await assert.rejects(reportStep(session, { protocol: 'access-control', step: 1, steps: 3, verdict: 'pass', stop: true }), { code: 'invalid_body' });
  await assert.rejects(reportStep(session, { protocol: 'access-control', step: 1, steps: 3, verdict: 'fail', stop: 'yes' }), { code: 'invalid_body' });
  assert.equal((await reportStep(session, { protocol: 'access-control', step: 1, steps: 3, verdict: 'pass', stop: false })).runs[0].state, 'running');
  const message = (await readCollection(state.context, 'messages', { mailboxId: builder.id, limit: 50 })).items.find(item => item.subject === 'Run protocols');
  assert.match(message.body, /report it with stop set to true; set stop on no other fail, and after any other fail go on with the next step/);
});

test('G3: a fail without stop settles nothing, the steps after it still run, and a turn that ends settles only a protocol that stops at a fail', async t => {
  const state = await stopFixture(t), [builder] = state.units;
  const { session, id } = await runStopping(state, builder, ['access-control', 'secrets', 'interface']);
  // a fail on step 1 that is not the stop condition: the run goes on and the next step is reported
  const first = await report(session, 'access-control', 1, 3, 'fail', 'no check line on GET /ping');
  assert.deepEqual([first.state, first.runs[0].state, first.runs[0].stoppedAt], ['running', 'running', undefined]);
  assert.equal((await report(session, 'access-control', 2, 3, 'pass')).runs[0].state, 'running');
  await report(session, 'secrets', 1, 3, 'fail', 'y'); await report(session, 'interface', 1, 3, 'fail', 'x');
  // a turn that ends: only the run of a protocol that stops at a fail, with a fail recorded, settles; N is the last failed step
  await report(session, 'access-control', 2, 3, 'fail', 'z');
  await settleTurnEnd(state.context, builder.id);
  const settled = (await readChecks(state.context, { unitId: builder.id })).items[0];
  assert.deepEqual([settled.state, settled.runs.map(run => run.state), settled.runs[0].stoppedAt], ['running', ['findings', 'running', 'running'], 2]);
  const words = await cardWords(state, builder, 'access-control');
  assert.deepEqual([words.en.words, words.es.words], ['2 findings', '2 hallazgos']);
  assert.equal((await checksForView(state.context)).find(item => item.id === id).findings, 2);
  // Stop by the person: the settled finding stays, the others that did not end are "not finished"
  const stopped = await stopCheck(state.context, id);
  assert.deepEqual(stopped.runs.map(run => run.state), ['findings', 'not-finished', 'not-finished']);
  assert.match(await reportOf(state), /access-control: fail\. Steps: 1 fail \(no check line on GET \/ping\); 2 fail \(z\); 3 not run \(the protocol stopped at step 2\)\./);
  assert.match(await reportOf(state), /interface: not finished\. Steps: 1 fail \(x\); 2 not run; 3 not run\./);
});

test('G3: the end of the turn settles through the service, a run with no fail stays as it is, a fail on a protocol that does not stop stays open, and Stop before any fail is "not finished"', async t => {
  const state = await stopFixture(t), [builder] = state.units;
  // no fail recorded at the end of the turn: nothing settles
  const calm = await runStopping(state, builder, ['access-control', 'interface']);
  await report(calm.session, 'access-control', 1, 3, 'pass'); await report(calm.session, 'interface', 1, 3, 'fail', 'x');
  await releaseChangeHeld(state.context, builder.id);
  assert.deepEqual((await readChecks(state.context, { unitId: builder.id })).items[0].runs.map(run => run.state), ['running', 'running']);
  // the end of the turn is the hook of the service: a fail on the protocol that stops there settles the check
  await report(calm.session, 'access-control', 2, 3, 'fail', 'b');
  await releaseChangeHeld(state.context, builder.id);
  const ended = (await readChecks(state.context, { unitId: builder.id })).items[0];
  assert.deepEqual([ended.runs.map(run => run.state), ended.runs[0].stoppedAt], [['findings', 'running'], 2]);
  const stopped = await stopCheck(state.context, calm.id);
  assert.deepEqual(stopped.runs.map(run => run.state), ['findings', 'not-finished']);
  // the person's Stop before any fail: not finished, no finding
  const second = await runStopping(state, builder, ['access-control']);
  const none = await stopCheck(state.context, second.id);
  assert.deepEqual([none.runs[0].state, none.runs[0].stoppedAt], ['not-finished', undefined]);
  // a fail recorded before the person's Stop on a protocol that stops at a fail is a finding, not "not finished"
  const third = await runStopping(state, builder, ['access-control']);
  await report(third.session, 'access-control', 1, 3, 'fail', 'c');
  assert.deepEqual([(await stopCheck(state.context, third.id)).runs[0].state, 'ok'], ['findings', 'ok']);
  // a fail on the last step is the ordinary outcome of the run, with no "stopped" mark
  const fourth = await runStopping(state, builder, ['access-control']);
  for (const step of [1, 2]) await report(fourth.session, 'access-control', step, 3, 'pass');
  const last = await stopReport(fourth.session, 'access-control', 3, 3, 'w');
  assert.deepEqual([last.runs[0].state, last.runs[0].stoppedAt, last.state], ['findings', undefined, 'done']);
});

test('G3: a check whose session is gone settles a stopping run with a fail as findings and any other run as "not finished"', () => {
  const run = (name, verdicts) => ({ name, state: 'running', step: verdicts.length, steps: 3, verdicts, findings: [] });
  const record = { id: 'c', unitId: 'u', state: 'running', updatedAt: '2026-12-04T09:00:00Z', runs: [run('access-control', [{ step: 1, verdict: 'pass' }, { step: 2, verdict: 'fail', note: 'a' }]), run('access-control-2', []), run('interface', [{ step: 1, verdict: 'fail' }])] };
  const now = Date.parse('2026-12-04T09:10:00Z');
  const next = settleRecord(record, { kind: 'stopped' }, now, new Set(['access-control', 'access-control-2']));
  assert.deepEqual([next.state, next.runs.map(item => item.state), next.runs[0].stoppedAt], ['stopped', ['findings', 'not-finished', 'not-finished'], 2]);
  assert.deepEqual(settleRecord(record, { kind: 'stopped' }, now).runs.map(item => item.state), ['not-finished', 'not-finished', 'not-finished']);
});

test('G3: the stop lines of the shipped protocols that end the protocol at a fail are told from the others', async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), found = [];
  for (const module of await readdir(path.join(root, 'knowledge'))) {
    const directory = path.join(root, 'knowledge', module, 'protocols');
    for (const file of await readdir(directory).catch(() => [])) {
      const protocol = parseProtocol(await readFile(path.join(directory, file)), { file });
      if (protocol && stopsAtFail(protocol)) found.push(protocol.name);
    }
  }
  for (const name of ['access-control', 'file-upload', 'outbound-requests', 'cross-site-requests']) assert.ok(found.includes(name), name);
  for (const name of ['bilingual-copy', 'claim-check', 'rewrite-boundary', 'version-floor', 'product-requirements']) assert.ok(!found.includes(name), name);
  assert.equal(stopsAtFail({ stop: 'none; every step produces its own verdict' }), false); assert.equal(stopsAtFail(undefined), false);
});
