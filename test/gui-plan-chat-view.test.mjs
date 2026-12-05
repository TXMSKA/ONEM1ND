import assert from 'node:assert/strict';
import test from 'node:test';
import { planChatModel, renderChatPlan, taskState, planChatText } from '../gui/app/plan-chat-view.mjs';
import { document, nodes, copy } from './add-dom-fixture.mjs';

// P19, boards 7-6a to 7-6e and 7-7a, 7-7b: the plan in the group's chat.
const assignment = unitId => ({ kind: 'unit', unitId, runsIn: { client: 'codex', model: 'm', effort: 'high', mode: null } });
const NAMES = { d: 'Designer', b: 'Builder', r: 'Reviewer' };
const nameOf = id => NAMES[id] ?? id;
const task = (n, who, state = 'todo', protocols) => ({ id: `root:00${n}`, title: ['Draw the home screen', 'Add the watering list', 'Test on a phone'][n - 1] ?? `Task ${n}`, actorId: who, assignment: assignment(who), state, ...(protocols ? { protocols } : {}) });
const plan = (tasks, extra = {}) => ({ id: 'p1', title: 'Plan the first version', approved: false, tasks, ...extra });
const model = (p, options = {}) => planChatModel({ language: 'en', plan: p, nameOf, ...options });
const buttons = card => nodes(card).filter(node => node.tagName === 'BUTTON');
const actionsOf = card => buttons(card).map(node => node.getAttribute('data-action'));
const rowOf = (card, id) => nodes(card).find(node => node.getAttribute('data-plan-task') === id);

test('a task is told by its plan state, a delivery waiting for the person and a stop of the supervision (D22, A:Q18)', () => {
  assert.equal(taskState({ state: 'todo' }), 'todo'); assert.equal(taskState({ state: 'busy' }), 'running'); assert.equal(taskState({ state: 'done' }), 'done');
  assert.equal(taskState({ state: 'stuck' }), 'stalled'); assert.equal(taskState({ state: 'failed' }), 'stalled');
  assert.equal(taskState({ state: 'busy' }, { review: true }), 'delivered'); assert.equal(taskState({ state: 'done' }, { review: true }), 'delivered');
  assert.equal(taskState({ state: 'failed' }, { review: true }), 'stalled');
});

test('7-6a, 7-6b: a draft lists "agent, to do" and offers Edit and Start; many tasks scroll', () => {
  const few = renderChatPlan(document, model(plan([task(1, 'd'), task(2, 'b')])), {});
  assert.equal(few.getAttribute('data-plan-phase'), 'draft'); assert.equal(few.getAttribute('data-plan-listed'), 'false');
  assert.match(copy(few), /^Plan\n2 tasks/); assert.match(copy(few), /Draw the home screen\nDesigner, to do/); assert.match(copy(few), /Builder, to do/);
  assert.deepEqual(actionsOf(few), ['plan-edit', 'plan-start']);
  const one = renderChatPlan(document, model(plan([task(1, 'd')])), {}); assert.match(copy(one), /1 task/);
  const rows = Array.from({ length: 12 }, (_, i) => task(i + 1, 'd'));
  const many = renderChatPlan(document, model(plan(rows)), {});
  assert.match(copy(many), /12 tasks/); assert.equal(nodes(many).filter(node => node.getAttribute('data-plan-task')).length, 12);
  assert.match(nodes(many).find(node => node.getAttribute('data-plan-rows')).className, /scrolls nx-scrollbar/);
  assert.doesNotMatch(nodes(few).find(node => node.getAttribute('data-plan-rows')).className, /scrolls/);
  // the two actions call Edit and Start
  let called = [];
  const live = renderChatPlan(document, model(plan([task(1, 'd')])), { onEdit: () => called.push('edit'), onStart: () => called.push('start') });
  for (const button of buttons(live)) button.listeners.click();
  assert.deepEqual(called, ['edit', 'start']);
});

test('7-6c: a running plan shows done, running and to do, and Stop', () => {
  const stops = [];
  const card = renderChatPlan(document, model(plan([task(1, 'd', 'done'), task(2, 'b', 'busy'), task(3, 'r')], { approved: true })), { onStop: () => stops.push('stop') });
  assert.equal(card.getAttribute('data-plan-phase'), 'running');
  assert.deepEqual(['root:001', 'root:002', 'root:003'].map(id => rowOf(card, id).getAttribute('data-task-state')), ['done', 'running', 'todo']);
  assert.match(copy(card), /Designer, done/); assert.match(copy(card), /Builder, running/); assert.match(copy(card), /Reviewer, to do/);
  assert.deepEqual(actionsOf(card), ['plan-stop']); buttons(card)[0].listeners.click(); assert.deepEqual(stops, ['stop']);
  // a running task shows the spinner, a done one the check, the others a mark that is a shape (D22)
  assert.ok(nodes(rowOf(card, 'root:002')).some(node => /nx-spin/.test(node.className ?? '')));
  assert.ok(nodes(rowOf(card, 'root:003')).some(node => /o-mark idle/.test(node.className ?? '')));
});

test('7-6d: a delivery shows "to review" with Send back and Accept on its row and no card action', () => {
  const calls = [];
  const delivered = model(plan([task(1, 'd', 'done'), task(2, 'b', 'busy'), task(3, 'r')], { approved: true }), { reviews: new Set(['root:002']) });
  const card = renderChatPlan(document, delivered, { onAccept: row => calls.push(['accept', row.id]), onSendBack: row => calls.push(['back', row.id]) });
  assert.match(copy(card), /Builder, to review/);
  assert.deepEqual(actionsOf(card), ['plan-send-back', 'plan-accept']);
  assert.match(rowOf(card, 'root:002').className, /nx-wrap/);
  assert.ok(nodes(rowOf(card, 'root:002')).some(node => /o-mark waiting/.test(node.className ?? '')));
  for (const button of buttons(card)) button.listeners.click();
  assert.deepEqual(calls, [['back', 'root:002'], ['accept', 'root:002']]);
  assert.equal(delivered.stop, false);
});

test('7-6e: a stalled task shows "stalled" with Retry on its row and no card action', () => {
  const calls = [];
  const card = renderChatPlan(document, model(plan([task(1, 'd', 'done'), task(2, 'b', 'stuck'), task(3, 'r')], { approved: true })), { onRetry: row => calls.push(row.id) });
  assert.match(copy(card), /Builder, stalled/); assert.deepEqual(actionsOf(card), ['plan-retry']);
  buttons(card)[0].listeners.click(); assert.deepEqual(calls, ['root:002']);
  // a task that failed is stalled too, with the same Retry, and the row says it failed so the control names that attempt
  const failed = renderChatPlan(document, model(plan([task(1, 'd', 'failed')], { approved: true })), { onRetry: row => calls.push(['failed', row.id, row.failed]) });
  assert.match(copy(failed), /Designer, stalled/); assert.deepEqual(actionsOf(failed), ['plan-retry']);
  buttons(failed)[0].listeners.click(); assert.deepEqual(calls.at(-1), ['failed', 'root:001', true]);
  assert.equal(model(plan([task(1, 'd', 'stuck')], { approved: true })).rows[0].failed, false);
});

test('7-7a: the protocols of each task are ticked on the card and a tick is reported', () => {
  const ticks = [];
  const p = plan([task(1, 'd', 'todo', [{ name: 'Interface', on: true }]), task(2, 'b', 'todo', [{ name: 'Data', on: true }, { name: 'Security', on: false }]), task(3, 'r', 'todo', [{ name: 'Mobile', on: true }])], { matched: true });
  const m = model(p);
  assert.deepEqual([m.listed, m.empty, m.draft], [true, false, true]);
  const card = renderChatPlan(document, m, { onTick: (row, item) => ticks.push([row.id, item.name, item.on]) });
  assert.equal(card.getAttribute('data-plan-listed'), 'true');
  const inputs = nodes(card).filter(node => node.tagName === 'INPUT');
  assert.deepEqual(inputs.map(node => [node.getAttribute('data-protocol'), node.checked]), [['Interface', true], ['Data', true], ['Security', false], ['Mobile', true]]);
  assert.ok(inputs.every(node => /o-box/.test(node.className) && node.getAttribute('type') === 'checkbox'));
  assert.match(copy(card), /Add the watering list\nBuilder\nData\nSecurity/);
  inputs[2].listeners.change(); assert.deepEqual(ticks, [['root:002', 'Security', false]]);
  assert.deepEqual(actionsOf(card), ['plan-edit', 'plan-start']); assert.equal(nodes(card).some(node => node.getAttribute('data-plan-none')), false);
  // a tick cannot change while the plan saves
  const busy = renderChatPlan(document, model(p, { busy: true }), {});
  assert.ok(nodes(busy).filter(node => node.tagName === 'INPUT').every(node => node.getAttribute('disabled') !== null));
});

test('7-7b: a plan the planner matched and nothing matched says so; a plan nobody matched keeps the rows of 7-6a', () => {
  const none = model(plan([task(1, 'd', 'todo', []), task(2, 'b', 'todo', [])], { matched: true }));
  assert.deepEqual([none.listed, none.empty], [true, true]);
  const card = renderChatPlan(document, none, {});
  assert.match(copy(card), /No protocol matches/); assert.equal(nodes(card).filter(node => node.tagName === 'INPUT').length, 0);
  assert.deepEqual(actionsOf(card), ['plan-edit', 'plan-start']);
  const plain = model(plan([task(1, 'd', 'todo', []), task(2, 'b', 'todo', [])]));
  assert.deepEqual([plain.listed, plain.empty], [false, false]);
  // a draft whose tasks carry protocols is listed even when the plan does not say it was matched
  assert.equal(model(plan([task(1, 'd', 'todo', [{ name: 'Data', on: true }])])).listed, true);
  // after Start the ticks no longer show: the plan runs with them
  assert.equal(model(plan([task(1, 'd', 'busy', [{ name: 'Data', on: true }])], { matched: true, approved: true })).listed, false);
});

test('the words are the board\'s, in English and in Spanish', () => {
  const es = renderChatPlan(document, planChatModel({ language: 'es', plan: plan([task(1, 'd', 'done'), task(2, 'b', 'busy'), task(3, 'r')], { approved: true }), nameOf }), {});
  assert.match(copy(es), /^Plan\n3 tareas/); assert.match(copy(es), /Designer, hecha/); assert.match(copy(es), /Builder, en curso/); assert.match(copy(es), /Reviewer, por hacer/); assert.deepEqual(actionsOf(es), ['plan-stop']);
  const draft = renderChatPlan(document, planChatModel({ language: 'es', plan: plan([task(1, 'd')]), nameOf }), {});
  assert.match(copy(draft), /1 tarea/); assert.match(copy(draft), /Editar/); assert.match(copy(draft), /Empezar/);
  for (const [key, words] of Object.entries({ sendBack: ['Send back', 'Devolver'], accept: ['Accept', 'Aceptar'], retry: ['Retry', 'Reintentar'], delivered: ['To review', 'Por revisar'], stalled: ['Stalled', 'Bloqueada'], none: ['No protocol matches', 'Ningún protocolo aplica'] })) {
    assert.equal(planChatText('en', key), words[0]); assert.equal(planChatText('es', key), words[1]);
  }
});

test('an edit of the plan sends the ticks of each task back, and nothing when a task has none', async () => {
  const { planTaskItem } = await import('../gui/app/plan-controller.mjs');
  const a = assignment('d');
  assert.deepEqual(planTaskItem({ id: 'root:001', title: 'A', assignment: a, protocols: [{ name: 'Data', on: false, why: 'x' }, { name: 'Mobile', on: true }] }),
    { id: 'root:001', title: 'A', assignment: a, protocols: [{ name: 'Data', on: false }, { name: 'Mobile', on: true }] });
  assert.deepEqual(planTaskItem({ id: 'root:001', title: 'A', assignment: a, protocols: [] }), { id: 'root:001', title: 'A', assignment: a });
  assert.deepEqual(planTaskItem({ key: 'new-1', title: 'B', body: 'x', assignment: a, protocols: [{ name: 'Data', on: true }] }), { title: 'B', body: 'x', assignment: a, protocols: [{ name: 'Data', on: true }] });
});
