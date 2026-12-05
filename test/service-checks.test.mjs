import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { startCheck, readChecks, readCheck, offerProtocols, runChecked, declineOffer, reportStep, stopCheck, rerunProtocol, runOutcome, callProtocolTool } from '../engine/service/checks.mjs';
import { readCollection } from '../engine/service/projection.mjs';
import { createHttpServer } from '../engine/service/http.mjs';
import { createCredentialStore } from '../engine/service/security.mjs';
import { request } from '../engine/service/client.mjs';
import { dispatch, toolSchemas } from '../engine/service/mcp.mjs';
import { openLedger } from '../engine/sync/limits.mjs';
import { makePlanFixture } from './service-plans.test.mjs';

// P19, boards 9-1 and 9-2 (D9, A:Q19, A:Q20, E:11.4): Check asks the agent which protocols match, the person ticks, the agent runs and reports each step.
const SAMPLE = (name, steps = 3) => `name: ${name}\npurpose: Check ${name}.\nscope: ${name} work\ntrigger: manual\nrepeat: once\nstop: never\nreport: the table\n\n## Steps\n\n${Array.from({ length: steps }, (_, i) => `${i + 1}. Step ${i + 1}.\n   Task: a.\n   Time: 1 minute.\n   Result: b.\n`).join('\n')}`;
async function fixture(t, ...names) {
  const state = await makePlanFixture(t, { count: 2, task: false });
  state.context.ledger = openLedger({ store: state.store, paths: state.paths, now: () => state.clock.now, machine: state.machine }); // the message admission a composed service has
  for (const name of names) {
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
const inbox = async (state, unit) => (await readCollection(state.context, 'messages', { mailboxId: unit.id, limit: 50 })).items.filter(message => message.toId === unit.id);
const report = (session, protocol, step, steps, verdict, finding) => reportStep(session, { protocol, step, steps, verdict, ...(finding ? { finding } : {}) });

test('Check opens one record, asks the agent in its inbox and refuses a second open check', async t => {
  const state = await fixture(t, 'interface'), [builder, other] = state.units;
  const check = await startCheck(state.context, builder.id);
  assert.deepEqual([check.state, check.unitId, check.offer, check.runs, check.taskId], ['analysing', builder.id, null, [], null]);
  const messages = await inbox(state, builder);
  assert.equal(messages.length, 1); assert.equal(messages[0].subject, 'Check'); assert.match(messages[0].body, /protocol_list/); assert.match(messages[0].body, /protocol_offer/);
  assert.match(messages[0].body, /Never offer every protocol/);
  await assert.rejects(startCheck(state.context, builder.id), { code: 'check_open' });
  assert.equal((await startCheck(state.context, other.id)).state, 'analysing');
  await assert.rejects(startCheck(state.context, 'project:nobody:executor'), { code: 'unit_not_found' });
  assert.deepEqual((await readChecks(state.context, { unitId: builder.id })).items.map(item => item.id), [check.id]);
  assert.equal((await readCheck(state.context, check.id)).revision, check.revision);
  // only the desktop asks, reads and answers
  const agent = await agentSession(state, builder);
  await assert.rejects(startCheck(agent, builder.id), { code: 'forbidden' });
  await assert.rejects(readChecks(agent, {}), { code: 'forbidden' });
  await assert.rejects(runChecked(agent, check.id, { names: ['interface'] }), { code: 'forbidden' });
});

test('the agent offers the protocols that match with a reason each; an unknown name, a second answer and another agent are refused', async t => {
  const state = await fixture(t, 'interface', 'data', 'security'), [builder, other] = state.units;
  const check = await startCheck(state.context, builder.id), session = await agentSession(state, builder);
  await assert.rejects(offerProtocols(await agentSession(state, other), { matches: [] }), { code: 'check_not_open' });
  await assert.rejects(offerProtocols(session, { matches: [{ name: 'nothing', why: 'x' }] }), { code: 'invalid_protocol' });
  await assert.rejects(offerProtocols(session, { matches: [{ name: 'interface', why: 'x'.repeat(241) }] }), { code: 'invalid_body' });
  const offered = await offerProtocols(session, { matches: [{ name: 'interface', why: 'The home screen changed' }, { name: 'data', why: 'plants.json changed' }, { name: 'security' }] });
  assert.equal(offered.id, check.id); assert.equal(offered.state, 'offered');
  assert.deepEqual(offered.offer.matches.map(match => [match.name, match.why, match.on, match.steps]), [['interface', 'The home screen changed', true, 3], ['data', 'plants.json changed', true, 4], ['security', '', true, 3]]);
  await assert.rejects(offerProtocols(session, { matches: [] }), { code: 'check_not_open' });
  // nothing runs without the person: no run row, and no second message
  assert.deepEqual(offered.runs, []); assert.equal((await inbox(state, builder)).length, 1);
});

test('none matches: the offer is an empty list, the check ends and Check can be pressed again (9-1f, E:11.2)', async t => {
  const state = await fixture(t, 'interface'), [builder] = state.units;
  await startCheck(state.context, builder.id);
  const none = await offerProtocols(await agentSession(state, builder), { matches: [] });
  assert.deepEqual([none.state, none.offer.matches, none.runs], ['done', [], []]);
  await assert.rejects(runChecked(state.context, none.id, { names: ['interface'] }), { code: 'check_not_offered' });
  // the card stays in the list as the record that nothing matched
  assert.deepEqual((await readChecks(state.context, { unitId: builder.id })).items.map(item => item.state), ['done']);
  assert.equal((await startCheck(state.context, builder.id)).state, 'analysing');
  // Not now turns down an offer that has protocols and leaves no card
  const second = await startCheck(state.context, state.units[1].id);
  const offered = await offerProtocols(await agentSession(state, state.units[1]), { matches: [{ name: 'interface', why: 'x' }] });
  assert.equal(offered.id, second.id);
  assert.equal((await declineOffer(state.context, offered.id)).state, 'declined');
  assert.deepEqual((await readChecks(state.context, { unitId: state.units[1].id })).items, []);
  assert.equal((await startCheck(state.context, state.units[1].id)).state, 'analysing');
});

test('Run runs only the ticked protocols, tells the agent which, and the report of each step moves its row (9-2a)', async t => {
  const state = await fixture(t, 'interface', 'data', 'mobile'), [builder] = state.units;
  await startCheck(state.context, builder.id); const session = await agentSession(state, builder);
  const offered = await offerProtocols(session, { matches: ['interface', 'data', 'mobile'].map(name => ({ name, why: `${name} changed` })) });
  await assert.rejects(runChecked(state.context, offered.id, { names: ['security'] }), { code: 'invalid_protocol' });
  await assert.rejects(runChecked(state.context, offered.id, { names: ['interface', 'interface'] }), { code: 'invalid_protocol' });
  assert.equal((await inbox(state, builder)).length, 1);
  const running = await runChecked(state.context, offered.id, { names: ['interface', 'data'], expectedRevision: offered.revision });
  assert.equal(running.state, 'running');
  assert.deepEqual(running.runs.map(run => [run.name, run.state, run.step, run.steps]), [['interface', 'waiting', 0, 3], ['data', 'waiting', 0, 4]]);
  assert.deepEqual(running.offer.matches.map(match => [match.name, match.on]), [['interface', true], ['data', true], ['mobile', false]]);
  const messages = await inbox(state, builder);
  const run = messages.find(message => message.subject === 'Run protocols');
  assert.equal(messages.length, 2); assert.match(run.body, /interface, data/); assert.doesNotMatch(run.body, /mobile/);
  await assert.rejects(runChecked(state.context, offered.id, { names: ['interface'] }), { code: 'check_not_offered' });
  // interface: three passes
  let check = await report(session, 'interface', 1, 3, 'pass');
  assert.deepEqual(check.runs[0].state, 'running'); assert.equal(check.runs[0].step, 1);
  await report(session, 'interface', 2, 3, 'not applicable');
  check = await report(session, 'interface', 3, 3, 'pass');
  assert.deepEqual(check.runs.map(run => run.state), ['passed', 'waiting']); assert.equal(check.state, 'running');
  // data: step 2 of 4, then a fail with its finding, then the rest
  check = await report(session, 'data', 1, 4, 'pass'); check = await report(session, 'data', 2, 4, 'fail', 'plants.json has no schema version');
  assert.deepEqual([check.runs[1].state, check.runs[1].step, check.runs[1].steps, check.runs[1].findings], ['running', 2, 4, ['plants.json has no schema version']]);
  await report(session, 'data', 3, 4, 'pass'); check = await report(session, 'data', 4, 4, 'fail', 'the backup is not written');
  assert.deepEqual([check.runs[1].state, check.runs[1].findings.length, check.state], ['findings', 2, 'done']);
  // a report for a protocol that is not running, or a bad verdict, is refused
  await assert.rejects(report(session, 'mobile', 1, 3, 'pass'), { code: 'check_not_open' });
  await assert.rejects(reportStep(session, { protocol: 'data', step: 1, steps: 4, verdict: 'passed' }), { code: 'invalid_body' });
  assert.equal((await readCheck(state.context, offered.id)).runs[0].state, 'passed');
});

test('a step not run or not verifiable never makes a pass, and Stop leaves the rest "not finished", which Run again starts over (E:11.4, 9-2b)', async t => {
  const state = await fixture(t, 'interface', 'data', 'mobile'), [builder] = state.units;
  await startCheck(state.context, builder.id); const session = await agentSession(state, builder);
  const offered = await offerProtocols(session, { matches: ['interface', 'data', 'mobile'].map(name => ({ name })) });
  await runChecked(state.context, offered.id, { names: ['interface', 'data', 'mobile'] });
  await report(session, 'interface', 1, 3, 'pass'); await report(session, 'interface', 2, 3, 'pass'); await report(session, 'interface', 3, 3, 'pass');
  await report(session, 'data', 1, 4, 'pass'); await report(session, 'data', 2, 4, 'pass');
  assert.equal(runOutcome({ steps: 2, verdicts: [{ verdict: 'pass' }, { verdict: 'not verifiable' }] }), 'not-finished');
  assert.equal(runOutcome({ steps: 2, verdicts: [{ verdict: 'pass' }, { verdict: 'not run' }] }), 'not-finished');
  assert.equal(runOutcome({ steps: 2, verdicts: [{ verdict: 'pass' }] }), 'not-finished');
  assert.equal(runOutcome({ steps: 2, verdicts: [{ verdict: 'pass' }, { verdict: 'not applicable' }] }), 'passed');
  assert.equal(runOutcome({ steps: 2, verdicts: [{ verdict: 'not run' }, { verdict: 'fail' }] }), 'findings');
  const stopped = await stopCheck(state.context, offered.id);
  assert.deepEqual([stopped.state, ...stopped.runs.map(run => run.state)], ['stopped', 'passed', 'not-finished', 'not-finished']);
  await assert.rejects(stopCheck(state.context, offered.id), { code: 'check_closed' });
  // what the agent reports after Stop is not accepted
  await assert.rejects(report(session, 'data', 3, 4, 'pass'), { code: 'check_not_open' });
  await assert.rejects(rerunProtocol(state.context, offered.id, { name: 'interface' }), { code: 'check_closed' });
  const again = await rerunProtocol(state.context, offered.id, { name: 'data' });
  assert.deepEqual([again.state, ...again.runs.map(run => [run.name, run.state, run.step])], ['running', ['interface', 'passed', 3], ['data', 'waiting', 0], ['mobile', 'not-finished', 3 * 0]]);
  const messages = await inbox(state, builder);
  assert.equal(messages.length, 3); assert.ok(messages.some(message => message.subject === 'Run protocols' && /: data\. Run them/.test(message.body)));
  // a second open check is refused while one runs again, and the verdicts of the other protocols are kept
  await assert.rejects(startCheck(state.context, builder.id), { code: 'check_open' });
  const done = await report(session, 'data', 1, 4, 'pass');
  assert.equal(done.runs[1].verdicts.length, 1);
});

test('Stop before the offer withdraws the check and Check can be pressed again (9-1b)', async t => {
  const state = await fixture(t, 'interface'), [builder] = state.units;
  const check = await startCheck(state.context, builder.id);
  assert.equal((await stopCheck(state.context, check.id)).state, 'withdrawn');
  assert.deepEqual((await readChecks(state.context, { unitId: builder.id })).items, []);
  await assert.rejects(offerProtocols(await agentSession(state, builder), { matches: [] }), { code: 'check_not_open' });
  assert.equal((await startCheck(state.context, builder.id)).state, 'analysing');
});

test('a check keeps the task it was started for, and the checks of a task are read by it', async t => {
  const state = await fixture(t, 'interface'), [builder, other] = state.units;
  const check = await startCheck(state.context, builder.id, { taskId: 'root:001' });
  await startCheck(state.context, other.id);
  assert.equal(check.taskId, 'root:001');
  assert.deepEqual((await readChecks(state.context, { taskId: 'root:001' })).items.map(item => item.id), [check.id]);
});

test('the protocol tools are listed with strict schemas, and protocol_list gives the index or one protocol in full', async t => {
  const state = await fixture(t, 'interface'), [builder] = state.units, session = await agentSession(state, builder);
  const schemas = Object.fromEntries(toolSchemas().filter(tool => tool.name.startsWith('protocol_')).map(tool => [tool.name, tool]));
  assert.deepEqual(Object.keys(schemas).sort(), ['protocol_list', 'protocol_offer', 'protocol_report']);
  for (const tool of Object.values(schemas)) assert.equal(tool.inputSchema.additionalProperties, false);
  assert.deepEqual(schemas.protocol_report.inputSchema.required, ['protocol', 'step', 'steps', 'verdict']);
  assert.deepEqual(schemas.protocol_report.inputSchema.properties.verdict.enum, ['pass', 'fail', 'not applicable', 'not run', 'not verifiable']);
  assert.deepEqual(schemas.protocol_report.inputSchema.properties.stop, { type: 'boolean' }); assert.ok(!schemas.protocol_report.inputSchema.required.includes('stop'));
  assert.match(schemas.protocol_report.description, /Set stop to true only on a fail/);
  const index = await callProtocolTool(session, 'protocol_list', {});
  assert.deepEqual(index.protocols.map(item => [item.name, item.module, item.steps]), [['interface', 'design', 3]]);
  assert.ok(!('text' in index.protocols[0]));
  const one = await callProtocolTool(session, 'protocol_list', { name: 'interface' });
  assert.match(one.text, /## Steps/); assert.equal(one.protocol.name, 'interface');
  await assert.rejects(callProtocolTool(session, 'protocol_list', { name: 'nothing' }), { code: 'protocol_not_found' });
  await assert.rejects(callProtocolTool(state.context, 'protocol_list', {}), { code: 'forbidden' });
  const message = (id, name, args) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
  assert.equal((await dispatch(session, message(1, 'protocol_offer', { matches: [], extra: true }))).error.code, -32602);
  assert.equal((await dispatch(session, message(2, 'protocol_report', { protocol: 'interface', step: 1, steps: 3, verdict: 'maybe' }))).error.code, -32602);
});

test('the routes: the desktop asks, reads, answers and stops; a phone and an agent do not', async t => {
  const state = await fixture(t, 'interface', 'data'), [builder] = state.units, credentials = createCredentialStore({ now: state.context.now });
  const http = await createHttpServer({ ...state.context, credentials }); t.after(() => http.close());
  const call = (token, url, body, method = 'POST') => request({ origin: new URL(`http://127.0.0.1:${http.port}`), token }, { path: `/api/v1${url}`, method, body, headers: { 'idempotency-key': randomUUID() }, timeoutMs: 30000 });
  const desktop = credentials.issue({ audience: 'desktop' }).token, phone = credentials.issue({ audience: 'phone' }).token;
  const session = await agentSession(state, builder), agent = credentials.issue({ audience: 'agent', unitId: builder.id, sessionId: session.principal.sessionId }).token;
  assert.deepEqual((await call(desktop, '/protocols', undefined, 'GET')).json.data.protocols.map(item => item.name), ['data', 'interface']);
  for (const token of [phone, agent]) {
    assert.equal((await call(token, `/units/${encodeURIComponent(builder.id)}/check`, {})).status, 403);
    assert.equal((await call(token, '/checks', undefined, 'GET')).status === 200, false);
  }
  const started = await call(desktop, `/units/${encodeURIComponent(builder.id)}/check`, {});
  assert.equal(started.status, 201); assert.equal(started.json.data.state, 'analysing');
  assert.equal((await call(desktop, `/units/${encodeURIComponent(builder.id)}/check`, {})).status, 409);
  assert.equal((await call(desktop, `/units/${encodeURIComponent(builder.id)}/check`, { extra: 1 })).status, 400);
  const offered = await offerProtocols(session, { matches: [{ name: 'interface', why: 'x' }, { name: 'data', why: 'y' }] });
  assert.equal((await call(desktop, `/checks?unitId=${encodeURIComponent(builder.id)}`, undefined, 'GET')).json.data.items[0].offer.matches.length, 2);
  const ran = await call(desktop, `/checks/${offered.id}/run`, { names: ['data'], expectedRevision: offered.revision });
  assert.equal(ran.status, 200); assert.deepEqual(ran.json.data.runs.map(run => run.name), ['data']);
  const stopped = await call(desktop, `/checks/${offered.id}/stop`, {});
  assert.equal(stopped.json.data.state, 'stopped');
  assert.equal((await call(desktop, `/checks/${offered.id}/rerun`, { name: 'data' })).json.data.state, 'running');
  assert.equal((await call(phone, `/checks/${offered.id}/stop`, {})).status, 403);
});

test('Check again replaces an offer nobody answered, and is refused while the agent analyses or runs (9-1c to 9-1f keep Check on)', async t => {
  const state = await fixture(t, 'interface'), [builder] = state.units, session = await agentSession(state, builder);
  const first = await startCheck(state.context, builder.id);
  await assert.rejects(startCheck(state.context, builder.id), { code: 'check_open' });
  const offered = await offerProtocols(session, { matches: [{ name: 'interface', why: 'x' }] });
  const second = await startCheck(state.context, builder.id);
  assert.notEqual(second.id, first.id); assert.equal(second.state, 'analysing');
  assert.deepEqual((await readChecks(state.context, { unitId: builder.id })).items.map(item => item.id), [second.id]);
  await assert.rejects(runChecked(state.context, offered.id, { names: ['interface'] }), { code: 'check_not_offered' });
  const again = await offerProtocols(session, { matches: [{ name: 'interface', why: 'y' }] });
  assert.equal(again.id, second.id);
  await runChecked(state.context, again.id, { names: ['interface'] });
  await assert.rejects(startCheck(state.context, builder.id), { code: 'check_open' });
});
