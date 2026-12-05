import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createPlan, readPlan, listPlans, planLeadOf, leadClusterIds } from '../engine/service/plans.mjs';
import { patchCluster } from '../engine/service/clusters.mjs';
import { readDetail } from '../engine/service/projection.mjs';
import { callTool, localToolNames } from '../engine/service/mcp.mjs';
import { makePlanFixture, runsIn } from './service-plans.test.mjs';

// P19: a group keeps the lead the person chose (`leaderId` of the group record, P18). The plan roles and plan_propose follow it.
async function agentSession(state, unit) {
  const sessionId = randomUUID(), registrationId = randomUUID(), directory = path.join(state.paths.mind, 'user', 'relay', 'sessions');
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, `${registrationId}.json`), JSON.stringify({ kind: 'registration', registrationId, instanceId: `service-${state.machine}`, sessionId,
    unit: unit.id.split(':').at(-1), unitId: unit.id, scopeId: 'root', nativeSessionId: `native-${sessionId}`, client: 'codex', machine: state.machine,
    registeredAt: new Date(state.clock.now).toISOString() }));
  const actor = { audience: 'agent', unitId: unit.id, sessionId, client: 'codex' };
  return { ...state.context, principal: actor, credential: actor };
}
const as = unit => ({ kind: 'unit', unitId: unit.id, runsIn });
const propose = (clusterId, extra = {}) => ({ clusterId, title: 'Cart plan', tasks: [{ title: 'Build the cart' }], requestId: randomUUID(), ...extra });
async function chooseLead(state, unit) {
  const current = await readDetail(state.context, 'groups', state.cluster.id);
  return patchCluster(state.context, state.cluster.id, { leaderId: unit.id, expectedRevision: current.revision, machine: state.machine });
}

test('planLeadOf takes the chosen lead first, and the derived one when none is chosen or the chosen one is not a member', () => {
  const units = [{ id: 'a:one', role: 'overlord', leadId: null }, { id: 'b:two', role: 'executor', leadId: 'a:one' }];
  assert.equal(planLeadOf(units).id, 'a:one');
  assert.equal(planLeadOf(units, null).id, 'a:one');
  assert.equal(planLeadOf(units, 'b:two').id, 'b:two');
  assert.equal(planLeadOf(units, 'c:gone').id, 'a:one');
  assert.equal(planLeadOf([{ id: 'x:1', role: 'executor', leadId: null }, { id: 'y:2', role: 'executor', leadId: null }]), null);
  assert.equal(planLeadOf([{ id: 'x:1', role: 'executor', leadId: null }, { id: 'y:2', role: 'executor', leadId: null }], 'y:2').id, 'y:2');
});

test('a plan of a group whose lead the person chose names that lead as its coordinator, and no other', async t => {
  const state = await makePlanFixture(t, { count: 3, role: 'overlord', task: false }), [derived, chosen, third] = state.units;
  const group = await chooseLead(state, chosen);
  assert.equal(group.leaderId, chosen.id);
  const tasks = [{ title: 'Draw the screen', assignment: as(chosen) }];
  const roles = who => ({ coordinator: as(who), planner: as(who), builder: as(who), reviewer: as(who) });
  const input = { ...state.input, tasks, expectedChatRevision: (await readDetail(state.context, 'chats', state.cluster.chatId)).revision };
  // the derived lead (the Overlord nobody above it leads) is no longer the coordinator once the person chose another one
  await assert.rejects(createPlan(state.context, { ...input, roles: roles(derived) }), { code: 'plan_lead_required' });
  await assert.rejects(createPlan(state.context, { ...input, roles: roles(third) }), { code: 'plan_lead_required' });
  const plan = await createPlan(state.context, { ...input, roles: roles(chosen) });
  assert.equal(plan.roles.coordinator.unitId, chosen.id);
  assert.equal((await readPlan(state.context, plan.id)).roles.coordinator.unitId, chosen.id);
});

test('plan_propose and its listing follow the chosen lead of the group', async t => {
  const state = await makePlanFixture(t, { count: 3, role: 'overlord', task: false }), [derived, chosen, third] = state.units;
  // before the choice the derived lead proposes
  assert.deepEqual(await leadClusterIds(state.context, derived.id), [state.cluster.id]);
  assert.deepEqual(await leadClusterIds(state.context, chosen.id), []);
  await chooseLead(state, chosen);
  assert.deepEqual(await leadClusterIds(state.context, derived.id), []);
  assert.deepEqual(await leadClusterIds(state.context, chosen.id), [state.cluster.id]);
  assert.deepEqual(await leadClusterIds(state.context, third.id), []);
  const [derivedSession, chosenSession, thirdSession] = [await agentSession(state, derived), await agentSession(state, chosen), await agentSession(state, third)];
  await assert.rejects(callTool(derivedSession, 'plan_propose', propose(state.cluster.id)), { code: 'forbidden' });
  await assert.rejects(callTool(thirdSession, 'plan_propose', propose(state.cluster.id)), { code: 'forbidden' });
  assert.deepEqual((await listPlans(state.context)).items, []);
  const proposed = await callTool(chosenSession, 'plan_propose', propose(state.cluster.id));
  const plan = await readPlan(state.context, proposed.planId);
  for (const role of ['coordinator', 'planner', 'builder', 'reviewer']) assert.equal(plan.roles[role].unitId, chosen.id);
  assert.deepEqual(plan.tasks.map(task => task.actorId), [chosen.id]);
  // the tool is offered to the chosen lead only
  const offered = unit => localToolNames({ localPlanBinding: null, localLead: unit === chosen, localCreation: false });
  assert.ok(offered(chosen).includes('plan_propose')); assert.ok(!offered(derived).includes('plan_propose'));
});

test('taking the choice away, or choosing a member who left, returns the plan to the derived lead', async t => {
  const state = await makePlanFixture(t, { count: 2, role: 'overlord', task: false }), [derived, other] = state.units;
  await chooseLead(state, other);
  assert.deepEqual(await leadClusterIds(state.context, other.id), [state.cluster.id]);
  const current = await readDetail(state.context, 'groups', state.cluster.id);
  await patchCluster(state.context, state.cluster.id, { leaderId: null, expectedRevision: current.revision, machine: state.machine });
  assert.deepEqual(await leadClusterIds(state.context, other.id), []);
  assert.deepEqual(await leadClusterIds(state.context, derived.id), [state.cluster.id]);
});
