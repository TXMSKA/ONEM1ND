import assert from 'node:assert/strict';
import test from 'node:test';
import { checkModel, checkState, checkText, renderCheck, renderCheckStop, resetChecks, runView } from '../gui/app/checks-view.mjs';
import { applyFinal } from '../gui/app/final-hooks.mjs';
import { document, nodes, copy } from './add-dom-fixture.mjs';

// P19, boards 9-1a to 9-1f, 9-2a, 9-2b: Check on a conversation.
const UNIT = { id: 'project:shop:executor-shop', role: 'executor', alias: 'Builder', machine: 'DESKTOP' };
const run = (name, state, step, steps, findings = []) => ({ name, state, step, steps, verdicts: [], findings });
const check = (state, extra = {}) => ({ id: 'c1', unitId: UNIT.id, taskId: null, state, revision: 'r'.repeat(64), offer: null, runs: [], ...extra });
const offer = names => ({ at: 'x', matches: names.map(name => ({ name, why: `${name} changed`, on: true })) });
const actionsOf = card => nodes(card).filter(node => node.tagName === 'BUTTON').map(node => node.getAttribute('data-action'));
const draw = (c, options = {}, actions = {}) => renderCheck(document, checkModel({ language: 'en', check: c, unit: UNIT, ...options }), actions);

test('9-1b: while the agent analyses the line has a spinner, the words and Stop', () => {
  const stops = [];
  const line = draw(check('analysing'), {}, { onStop: () => stops.push(1) });
  assert.equal(line.getAttribute('data-check-state'), 'analysing'); assert.match(copy(line), /Analysing the change/); assert.deepEqual(actionsOf(line), ['check-stop']);
  nodes(line).find(node => node.tagName === 'BUTTON').listeners.click(); assert.deepEqual(stops, [1]);
  assert.match(copy(renderCheck(document, checkModel({ language: 'es', check: check('analysing'), unit: UNIT }), {})), /Analizando el cambio/);
});

test('9-1c, 9-1d: the offer says how many match, ticks each with its reason, and offers Not now and Run', () => {
  const one = draw(check('offered', { offer: offer(['Interface']) }));
  assert.match(copy(one), /1 protocol matches/);
  const calls = [];
  const three = draw(check('offered', { offer: offer(['Interface', 'Data', 'Mobile']) }), {}, { onTick: match => calls.push(['tick', match.name]), onDecline: () => calls.push(['decline']), onRun: () => calls.push(['run']) });
  assert.match(copy(three), /3 protocols match/); assert.match(copy(three), /Interface\nInterface changed/);
  const inputs = nodes(three).filter(node => node.tagName === 'INPUT');
  assert.deepEqual(inputs.map(node => [node.getAttribute('data-protocol'), node.checked]), [['Interface', true], ['Data', true], ['Mobile', true]]);
  inputs[1].listeners.change();
  assert.deepEqual(actionsOf(three), ['check-decline', 'check-run']);
  for (const button of nodes(three).filter(node => node.tagName === 'BUTTON')) button.listeners.click();
  assert.deepEqual(calls, [['tick', 'Data'], ['decline'], ['run']]);
  // a tick the person took off stays off in the model, and with none ticked Run is off
  const some = checkModel({ language: 'en', check: check('offered', { offer: offer(['Interface', 'Data']) }), unit: UNIT, ticked: new Set(['Data']) });
  assert.deepEqual(some.matches.map(match => [match.name, match.on]), [['Interface', false], ['Data', true]]);
  const noneTicked = renderCheck(document, checkModel({ language: 'en', check: check('offered', { offer: offer(['Interface']) }), unit: UNIT, ticked: new Set() }), {});
  assert.notEqual(nodes(noneTicked).find(node => node.getAttribute('data-action') === 'check-run').getAttribute('disabled'), null);
  assert.match(copy(renderCheck(document, checkModel({ language: 'es', check: check('offered', { offer: offer(['Interface', 'Data']) }), unit: UNIT }), {})), /2 protocolos aplican/);
});

test('9-1e: twelve matches scroll', () => {
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'];
  const card = draw(check('offered', { offer: offer(names) }));
  assert.match(copy(card), /12 protocols match/); assert.match(nodes(card).find(node => node.getAttribute('data-check-matches')).className, /scrolls nx-scrollbar/);
  const eight = draw(check('offered', { offer: offer(names.slice(0, 8)) }));
  assert.doesNotMatch(nodes(eight).find(node => node.getAttribute('data-check-matches')).className, /scrolls/);
});

test('9-1f: when none matches the card says so, has no action, and the check is over', () => {
  const card = draw(check('done', { offer: offer([]) }));
  assert.equal(card.getAttribute('data-check-state'), 'none'); assert.match(copy(card), /No protocol matches this change/); assert.deepEqual(actionsOf(card), []);
  assert.match(copy(renderCheck(document, checkModel({ language: 'es', check: check('done', { offer: offer([]) }), unit: UNIT }), {})), /Ningún protocolo aplica a este cambio/);
});

test('9-2a: a row for each protocol: passed, the step under way with its bar, waiting; Stop sits under the card', () => {
  const c = check('running', { taskId: 'root:001', offer: offer(['Interface', 'Data', 'Mobile']), runs: [run('Interface', 'passed', 3, 3), run('Data', 'running', 1, 4), run('Mobile', 'waiting', 0, 3)] });
  const model = checkModel({ language: 'en', check: c, unit: UNIT, taskTitle: 'Add the watering list' });
  const card = renderCheck(document, model, {});
  assert.match(copy(card), /^Add the watering list\nInterface\nPassed\nData\nStep 2 of 4\nMobile\nWaiting/);
  const rows = ['Interface', 'Data', 'Mobile'].map(name => nodes(card).find(node => node.getAttribute('data-protocol-run') === name));
  assert.deepEqual(rows.map(row => row.getAttribute('data-run-state')), ['passed', 'running', 'waiting']);
  assert.ok(nodes(rows[1]).some(node => /nx-spin/.test(node.className ?? ''))); assert.ok(nodes(rows[2]).some(node => /o-mark idle/.test(node.className ?? '')));
  const bar = nodes(rows[1]).find(node => node.getAttribute('role') === 'progressbar'); assert.equal(bar.getAttribute('aria-valuenow'), '45');
  assert.deepEqual(actionsOf(card), []);
  const stops = [], stop = renderCheckStop(document, model, { onStop: () => stops.push(1) });
  assert.deepEqual(actionsOf(stop), ['check-stop']); nodes(stop).find(node => node.tagName === 'BUTTON').listeners.click(); assert.deepEqual(stops, [1]);
  assert.equal(renderCheckStop(document, { ...model, running: false }, {}), null);
  // without a task the results are headed by the word Check
  assert.match(copy(draw(c)), /^Check\n/);
});

test('9-2b: verdicts kept: passed, findings with Open, not finished with Run again', () => {
  const calls = [];
  const c = check('done', { taskId: 'root:001', offer: offer(['Interface', 'Data', 'Mobile']), runs: [run('Interface', 'passed', 3, 3), run('Data', 'findings', 4, 4, ['no schema version', 'backup not written']), run('Mobile', 'not-finished', 1, 3)] });
  const card = draw(c, { taskTitle: 'Add the watering list' }, { onOpen: r => calls.push(['open', r.name]), onRerun: r => calls.push(['rerun', r.name]) });
  assert.match(copy(card), /2 findings/); assert.match(copy(card), /Not finished/); assert.deepEqual(actionsOf(card), ['check-open', 'check-rerun']);
  for (const button of nodes(card).filter(node => node.tagName === 'BUTTON')) button.listeners.click();
  assert.deepEqual(calls, [['open', 'Data'], ['rerun', 'Mobile']]);
  // Open shows what the agent observed under the row, and shows nothing more until it is opened
  assert.equal(nodes(card).some(node => node.getAttribute('data-check-findings')), false);
  const opened = draw(c, { taskTitle: 'Add the watering list', opened: new Set(['c1:Data']) });
  assert.match(copy(opened), /no schema version\nbackup not written/);
  assert.match(copy(draw(check('done', { offer: offer(['Data']), runs: [run('Data', 'findings', 1, 1, ['one'])] }))), /1 finding/);
  const es = renderCheck(document, checkModel({ language: 'es', check: c, unit: UNIT }), {});
  assert.match(copy(es), /Superada/); assert.match(copy(es), /2 hallazgos/); assert.match(copy(es), /Sin terminar/); assert.match(copy(es), /Abrir/); assert.match(copy(es), /Repetir/);
});

test('the words of a run in both languages', () => {
  assert.deepEqual(runView('en', run('a', 'waiting', 0, 3)), { mark: 'idle', words: 'Waiting' });
  assert.equal(runView('es', run('a', 'running', 1, 4)).words, 'Paso 2 de 4'); assert.equal(runView('en', run('a', 'running', 4, 4)).words, 'Step 4 of 4');
  assert.equal(checkText('es', 'check'), 'Revisar');
});

test('the Check button sits before History and is off while the agent works, on while an offer waits; nothing for a group or the Overseer', () => {
  resetChecks();
  const header = () => { const inserted = [], wrap = { name: 'wrap' }; return { inserted, querySelector: sel => sel === '.o-hbtns' ? wrap : null, insertBefore: (node, ref) => inserted.push([node, ref === wrap]) }; };
  const ctx = extra => ({ document, language: 'en', unit: UNIT, chat: { id: 'chat1', started: true }, rerender() {}, ...extra });
  const drawn = extra => { const node = header(); applyFinal('header', node, ctx(extra)); return node.inserted; };
  const first = drawn({});
  assert.equal(first.length, 1); assert.equal(first[0][1], true); assert.equal(first[0][0].getAttribute('data-action'), 'check'); assert.equal(first[0][0].getAttribute('disabled'), null);
  for (const state of ['analysing', 'running']) { checkState(UNIT.id).items = [check(state)]; assert.equal(drawn({})[0][0].getAttribute('disabled'), ''); }
  checkState(UNIT.id).items = [check('offered', { offer: offer(['Data']) })]; assert.equal(drawn({})[0][0].getAttribute('disabled'), null);
  checkState(UNIT.id).items = [check('done')]; assert.equal(drawn({})[0][0].getAttribute('disabled'), null);
  assert.deepEqual(drawn({ kind: 'room' }), []); assert.deepEqual(drawn({ unit: { ...UNIT, role: 'overseer' } }), []); assert.deepEqual(drawn({ chat: { id: 'c', started: false } }), []); assert.deepEqual(drawn({ unit: null }), []);
  resetChecks();
});

test('the transcript ends with the check of the conversation: the line, the offer, the results and Stop', () => {
  resetChecks();
  const draws = extra => { const added = [], node = { append: (...parts) => added.push(...parts) }; applyFinal('transcript', node, { document, language: 'en', unit: UNIT, chat: { id: 'chat1' }, rerender() {}, ...extra }); return added; };
  assert.deepEqual(draws({}), []);
  const state = checkState(UNIT.id);
  state.items = [check('analysing')]; assert.equal(draws({})[0].getAttribute('data-check-state'), 'analysing');
  state.items = [check('offered', { offer: offer(['Data']) })]; assert.equal(draws({})[0].getAttribute('data-check-state'), 'offered');
  state.items = [check('running', { taskId: 'root:001', runs: [run('Data', 'running', 1, 4)] })]; state.tasks.set('root:001', 'Add the watering list');
  const added = draws({}); assert.equal(added.length, 2); assert.match(copy(added[0]), /Add the watering list/); assert.deepEqual(actionsOf(added[1]), ['check-stop']);
  assert.deepEqual(draws({ unit: { ...UNIT, role: 'overseer' } }), []); assert.deepEqual(draws({ chat: null }), []);
  resetChecks();
});

test('9-1b, 9-2b: the row and the card say "Analysing" while a check runs and how many findings it kept, in both languages', async () => {
  const { liveRowText } = await import('../gui/app/session-copy.mjs');
  assert.equal(liveRowText({ kind: 'working', phase: 'analysing' }, 'en'), 'Analysing'); assert.equal(liveRowText({ kind: 'working', phase: 'analysing' }, 'es'), 'Analizando');
  assert.equal(liveRowText({ kind: 'waiting', detail: 'findings', count: 2 }, 'en'), '2 findings'); assert.equal(liveRowText({ kind: 'waiting', detail: 'findings', count: 2 }, 'es'), '2 hallazgos');
  assert.equal(liveRowText({ kind: 'waiting', detail: 'findings', count: 1 }, 'en'), '1 finding'); assert.equal(liveRowText({ kind: 'waiting', detail: 'findings', count: 1 }, 'es'), '1 hallazgo');
  // the other kinds keep their words: a question that waits keeps the row's own preview, a working turn with no phase too
  assert.equal(liveRowText({ kind: 'waiting', detail: 'question' }, 'en'), null); assert.equal(liveRowText({ kind: 'waiting', detail: 'findings', count: 0 }, 'en'), null);
  assert.equal(liveRowText({ kind: 'working', phase: 'starting' }, 'en'), 'Starting'); assert.equal(liveRowText({ kind: 'working' }, 'en'), null);
});

// G3: a run that its stop line ended at a fail is a finding with Open, in both languages, never "Not finished" with Run again; the steps after it are not shown as a wait.
test('a protocol stopped at its fail reads as a finding with Open, not as Not finished (9-2b), in both languages', () => {
  const stopped = { ...run('Access control', 'findings', 1, 3, ['GET /orders/2 returned account B data']), stoppedAt: 1 };
  const c = check('done', { taskId: 'root:001', offer: offer(['Access control']), runs: [stopped] });
  for (const [language, words, open] of [['en', '1 finding', 'Open'], ['es', '1 hallazgo', 'Abrir']]) {
    const card = renderCheck(document, checkModel({ language, check: c, unit: UNIT }), {});
    assert.match(copy(card), new RegExp(words)); assert.match(copy(card), new RegExp(open));
    assert.doesNotMatch(copy(card), /Not finished|Sin terminar|Waiting|En espera/); assert.deepEqual(actionsOf(card), ['check-open']);
  }
  assert.deepEqual(runView('es', stopped), { mark: 'alert', words: '1 hallazgo', action: 'open' });
});
