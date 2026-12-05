import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createPlan, editPlan, readPlan, startPlan } from '../engine/service/plans.mjs';
import { chosenProtocols } from '../engine/service/adapters.mjs';
import { drainRunLaunches } from '../engine/service/runs.mjs';
import { readDetail } from '../engine/service/projection.mjs';
import { callTool } from '../engine/service/mcp.mjs';
import { makePlanFixture } from './service-plans.test.mjs';

// P19, board 7-7a and 7-7b (A:Q19, D9): the protocols the planner matched to a task are kept on the plan, each with its tick.
const SAMPLE = name => `name: ${name}\npurpose: Check ${name}.\nscope: ${name} work\ntrigger: manual\nrepeat: once\nstop: never\nreport: the table\n\n## Steps\n\n1. One.\n   Task: a.\n   Time: 1 minute.\n   Result: b.\n\n2. Two.\n   Task: c.\n   Time: 1 minute.\n   Result: d.\n`;
async function protocols(state, ...names) {
  for (const name of names) {
    const file = path.join(state.paths.mind, 'knowledge', 'design', 'protocols', `${name}.md`);
    await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, SAMPLE(name));
  }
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

test('a plan keeps the protocols of each task with their ticks, and the ticks change before Start', async t => {
  const state = await makePlanFixture(t); await protocols(state, 'accessibility', 'data');
  const task = { ...state.input.tasks[0], protocols: [{ name: 'accessibility', on: true }, { name: 'data', on: false }] };
  const plan = await createPlan(state.context, { ...state.input, tasks: [task] });
  assert.deepEqual(plan.tasks[0].protocols, [{ name: 'accessibility', on: true }, { name: 'data', on: false }]);
  assert.deepEqual((await readPlan(state.context, plan.id)).tasks[0].protocols, plan.tasks[0].protocols);
  const ticked = await editPlan(state.context, plan.id, { expectedRevision: plan.revision, tasks: [{ ...task, protocols: [{ name: 'accessibility', on: false }, { name: 'data', on: true }] }] });
  assert.deepEqual(ticked.tasks[0].protocols, [{ name: 'accessibility', on: false }, { name: 'data', on: true }]);
  // an edit that leaves the tasks alone leaves their protocols alone
  const renamed = await editPlan(state.context, plan.id, { expectedRevision: ticked.revision, title: 'Renamed' });
  assert.deepEqual(renamed.tasks[0].protocols, ticked.tasks[0].protocols);
});

test('a task with no protocol keeps an empty list (7-7b)', async t => {
  const state = await makePlanFixture(t, { task: false });
  const plan = await createPlan(state.context, { ...state.input, tasks: [{ title: 'Bare', assignment: state.input.roles.builder }],
    expectedChatRevision: (await readDetail(state.context, 'chats', state.cluster.chatId)).revision });
  assert.deepEqual(plan.tasks[0].protocols, []);
});

test('a protocol that is not in the catalogue, or a tick that is not a boolean, is refused and leaves no plan', async t => {
  const state = await makePlanFixture(t); await protocols(state, 'accessibility');
  const make = value => createPlan(state.context, { ...state.input, tasks: [{ ...state.input.tasks[0], protocols: value }] });
  await assert.rejects(make([{ name: 'nothing', on: true }]), { code: 'invalid_protocol' });
  await assert.rejects(make([{ name: 'accessibility', on: 'yes' }]), { code: 'invalid_plan' });
  await assert.rejects(make([{ name: 'accessibility' }]), { code: 'invalid_plan' });
  await assert.rejects(make([{ name: 'accessibility', on: true, why: 'x' }]), { code: 'invalid_plan' });
  await assert.rejects(make('accessibility'), { code: 'invalid_plan' });
  await assert.rejects(make([{ name: 'accessibility', on: true }, { name: 'accessibility', on: true }]), { code: 'invalid_protocol' });
});

test('the planner proposes a plan with the protocols it matched, all ticked, and an unknown one is refused', async t => {
  const state = await makePlanFixture(t, { task: false }); await protocols(state, 'accessibility', 'security');
  const session = await agentSession(state, state.units[0]);
  const proposed = await callTool(session, 'plan_propose', { clusterId: state.cluster.id, title: 'Cart', tasks: [{ title: 'Build', protocols: ['accessibility', 'security'] }, { title: 'Test' }] });
  const plan = await readPlan(state.context, proposed.planId);
  assert.deepEqual(plan.tasks.map(task => task.protocols), [[{ name: 'accessibility', on: true }, { name: 'security', on: true }], []]);
  await assert.rejects(callTool(session, 'plan_propose', { clusterId: state.cluster.id, title: 'Other', tasks: [{ title: 'x', protocols: ['nothing'] }] }), { code: 'invalid_protocol' });
  await assert.rejects(callTool(session, 'plan_propose', { clusterId: state.cluster.id, title: 'Other', tasks: [{ title: 'x', protocols: [{ name: 'accessibility' }] }] }), { code: 'invalid_plan' });
});

test('Start freezes the ticks into the approval, and only the ticked ones go to the agent that builds', async t => {
  const state = await makePlanFixture(t); await protocols(state, 'accessibility', 'data');
  const plan = await createPlan(state.context, { ...state.input, tasks: [{ ...state.input.tasks[0], protocols: [{ name: 'accessibility', on: true }, { name: 'data', on: false }] }] });
  await startPlan(state.context, plan.id, { confirmed: true, expectedRevision: plan.revision }); await drainRunLaunches(state.context);
  assert.deepEqual(JSON.parse(state.launches[0].bootstrap).plan.tasks[0].protocols, [{ name: 'accessibility', on: true }, { name: 'data', on: false }]);
  const prompt = chosenProtocols({ role: 'builder', taskId: state.taskId, approval: { plan: await readPlan(state.context, plan.id) } });
  assert.match(prompt, /Protocols the person chose for this task: accessibility\./); assert.doesNotMatch(prompt, /data/);
  assert.equal(chosenProtocols({ role: 'coordinator', taskId: state.taskId, approval: { plan } }), '');
  assert.equal(chosenProtocols({ role: 'builder', taskId: 'root:999', approval: { plan } }), '');
  assert.equal(chosenProtocols({ role: 'builder', taskId: state.taskId, approval: { plan: { tasks: [{ id: state.taskId }] } } }), '');
});

test('a plan the planner matched says so, even when nothing matched, and a person cannot set it (7-7b)', async t => {
  const state = await makePlanFixture(t, { task: false }); await protocols(state, 'accessibility');
  const session = await agentSession(state, state.units[0]);
  const none = await callTool(session, 'plan_propose', { clusterId: state.cluster.id, title: 'Matched none', tasks: [{ title: 'One', protocols: [] }] });
  assert.equal((await readPlan(state.context, none.planId)).matched, true);
  assert.deepEqual((await readPlan(state.context, none.planId)).tasks[0].protocols, []);
  const skipped = await callTool(session, 'plan_propose', { clusterId: state.cluster.id, title: 'Did not match', tasks: [{ title: 'Two' }] });
  assert.equal('matched' in await readPlan(state.context, skipped.planId), false);
  const input = { ...state.input, tasks: [{ title: 'Three', assignment: state.input.roles.builder }], matched: true,
    expectedChatRevision: (await readDetail(state.context, 'chats', state.cluster.chatId)).revision };
  await assert.rejects(createPlan(state.context, input), { code: 'invalid_plan' });
});
