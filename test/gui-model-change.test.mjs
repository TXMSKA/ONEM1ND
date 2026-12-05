import assert from 'node:assert/strict';
import test from 'node:test';
import { element } from '../gui/app/components.mjs';
import { applyFinal } from '../gui/app/final-hooks.mjs';
import { createHistoryFixture, createPage } from './history-contract-fixture.mjs';
import '../gui/app/history-view.mjs';
import { closeModelPopover, resetModelChip } from '../gui/app/model-chip.mjs';

// Board 4-16: the model chip of a conversation that has started, its popover (Provider, Model, Effort) and the centred separator
// the next session leaves in the transcript. A change is one PATCH /units/:unitId/runs-in (R1), also while the agent works.
const settle = async () => { for (let turn = 0; turn < 40; turn++) await new Promise(resolve => setImmediate(resolve)); };

function scene({ language = 'en', started = true } = {}) {
  resetModelChip();
  const fixture = createHistoryFixture({ started }), { document } = createPage({ language });
  const api = fixture.api(), renders = { count: 0 };
  const ctx = (extra = {}) => ({ document, language, api, unit: fixture.state.unit, chat: fixture.state.chat, session: null, rerender: () => { renders.count++; }, ...extra });
  const fieldOf = () => element(document, 'label', { class: 'field composer-field' }, element(document, 'div', { class: 'composer-row' },
    element(document, 'button', { type: 'button', class: 'composer-attach' }), element(document, 'input', { class: 'composer', placeholder: 'Message Builder...' }), element(document, 'button', { type: 'button', class: 'composer-send' })));
  const all = node => [node, ...(node.children ?? []).flatMap(child => child?.children ? all(child) : [child])];
  const byAttr = (root, name, value) => all(root).filter(node => node.getAttribute?.(name) !== null && node.getAttribute?.(name) !== undefined && (value === undefined || node.getAttribute(name) === value));
  const copyOf = node => all(node).map(item => item.textValue ?? '').filter(Boolean).join('|');
  const transcriptOf = messages => element(document, 'div', { class: 'transcript' }, ...messages.map(message => element(document, 'article', { class: 'bubble' }, element(document, 'div', { 'data-message': message.id, text: message.body }))));
  // The first draw asks for the providers and their models; the chip is drawn again once they are known.
  const chipField = async (extra = {}) => { applyFinal('composer', fieldOf(), ctx(extra)); await settle(); const field = fieldOf(); applyFinal('composer', field, ctx(extra)); return field; };
  return { fixture, document, ctx, fieldOf, byAttr, all, copyOf, transcriptOf, chipField, renders };
}

test('the chip shows the model and the effort, and stays enabled while the agent works', async () => {
  const page = scene();
  page.fixture.state.running = true;
  const working = { unit: { ...page.fixture.state.unit, status: 'working' }, session: { id: 's-live', state: 'registered' } };
  const field = await page.chipField(working);
  const [chip] = page.byAttr(field, 'data-action', 'model-chip');
  assert.ok(chip, 'the chip is drawn');
  assert.equal(page.copyOf(chip), 'GPT-5 · High');
  assert.ok(!chip.disabled && chip.getAttribute('disabled') === null, 'a turn does not disable it');
  const row = page.byAttr(field, 'class', 'composer-row')[0];
  assert.deepEqual(row.children.map(node => String(node.className)), ['composer-attach', 'composer', 'hv-chip', 'composer-send'], 'it sits in the row, before Send');
  chip.fire('click');
  assert.equal(page.byAttr(page.document.body, 'data-model-popover').length, 1, 'the popover opens');
  // A change made during the turn is accepted at once; it applies after the turn.
  page.byAttr(page.document.body, 'data-model-effort', 'max')[0].fire('click');
  await settle();
  const call = page.fixture.state.calls.find(item => item.path === '/units/:unitId/runs-in');
  assert.ok(call, 'R1 was called while the agent worked');
  assert.equal(page.fixture.state.running, true);
  assert.equal(page.byAttr(page.document.body, 'data-model-popover').length, 0, 'the popover closes after the change');
  assert.ok(page.renders.count > 0, 'the shell draws again');
  const again = await page.chipField({ unit: page.fixture.state.unit });
  assert.equal(page.copyOf(page.byAttr(again, 'data-action', 'model-chip')[0]), 'GPT-5 · Max', 'the chip shows the change at once');
});

test('R1 body: the machine, the whole runsIn, useAsDefault false and the unit revision; Provider, Model and Effort each send it', async () => {
  const page = scene();
  const field = await page.chipField();
  page.byAttr(field, 'data-action', 'model-chip')[0].fire('click');
  const popover = page.byAttr(page.document.body, 'data-model-popover')[0];
  assert.deepEqual(page.byAttr(popover, 'data-model-effort').map(node => node.getAttribute('data-model-effort')), ['auto', 'low', 'medium', 'high', 'max']);
  assert.deepEqual(page.byAttr(popover, 'data-model-option').map(node => node.getAttribute('data-model-option')), ['claude', 'codex', 'gpt-5', 'gpt-5-mini']);
  page.byAttr(popover, 'data-model-option', 'gpt-5-mini')[0].fire('click');
  await settle();
  const calls = () => page.fixture.state.calls.filter(item => item.path === '/units/:unitId/runs-in');
  assert.deepEqual(calls()[0].body, { machine: 'DESKTOP', runsIn: { client: 'codex', model: 'gpt-5-mini', effort: 'high', mode: null }, useAsDefault: false, expectedRevision: 'u1' });
  assert.match(calls()[0].key, /^[0-9a-f-]{36}$/);
  const afterFirst = page.fixture.state.unit.revision;
  assert.notEqual(afterFirst, 'u1');
  // The unit answered with its new revision; the next change goes out with it.
  const second = await page.chipField({ unit: page.fixture.state.unit });
  second.children[0].children.find(node => node.getAttribute('data-action') === 'model-chip').fire('click');
  page.byAttr(page.document.body, 'data-model-effort', 'auto')[0].fire('click');
  await settle();
  assert.deepEqual(calls()[1].body, { machine: 'DESKTOP', runsIn: { client: 'codex', model: 'gpt-5-mini', effort: 'auto', mode: null }, useAsDefault: false, expectedRevision: afterFirst });
  // Provider: its first model and the effort it keeps.
  closeModelPopover();
  const third = await page.chipField({ unit: page.fixture.state.unit });
  page.byAttr(third, 'data-action', 'model-chip')[0].fire('click');
  page.byAttr(page.document.body, 'data-model-option', 'claude')[0].fire('click');
  await settle();
  assert.deepEqual(calls()[2].body.runsIn, { client: 'claude', model: 'opus-5-5', effort: 'auto', mode: null });
  assert.equal(page.fixture.state.unit.runsIn.client, 'claude');
});

test('a refused revision reads the unit again and the popover says the change was not made', async () => {
  const page = scene();
  const field = await page.chipField();
  page.fixture.state.unit = { ...page.fixture.state.unit, revision: 'u7' };
  page.byAttr(field, 'data-action', 'model-chip')[0].fire('click');
  page.byAttr(page.document.body, 'data-model-effort', 'low')[0].fire('click');
  await settle();
  assert.equal(page.fixture.ids().includes('GET /units/:unitId'), true, 'the unit is read again');
  const popover = page.byAttr(page.document.body, 'data-model-popover')[0];
  assert.ok(popover, 'the popover stays open');
  assert.equal(page.byAttr(popover, 'data-model-error')[0].textContent, 'The change was not made.');
  closeModelPopover();
  const retry = await page.chipField();
  page.byAttr(retry, 'data-action', 'model-chip')[0].fire('click');
  page.byAttr(page.document.body, 'data-model-effort', 'low')[0].fire('click');
  await settle();
  assert.equal(page.fixture.state.calls.filter(item => item.path === '/units/:unitId/runs-in').at(-1).body.expectedRevision, 'u7');
  assert.equal(page.fixture.state.unit.runsIn.effort, 'low');
});

test('the separator sits before the message that opened the new session, one per item, provider then model then effort', async () => {
  const page = scene();
  // Three changes made together, then the next person message opens the session.
  const unit = page.fixture.state.unit;
  const asked = body => page.fixture.handle('PATCH', `/units/${unit.id}/runs-in`, { headers: { 'idempotency-key': '5f0cf6d1-5a50-4f8c-b0c2-2c6b4a1a0001' }, body });
  const changed = asked({ machine: 'DESKTOP', runsIn: { client: 'claude', model: 'opus-5-5', effort: 'max', mode: null }, useAsDefault: false, expectedRevision: 'u1' });
  assert.equal(changed.status, 200);
  const session = page.fixture.state.openSession({ openedBy: 'p4-m2' });
  assert.deepEqual(session.changedFrom, { client: 'codex', model: 'gpt-5', effort: 'high' });
  await page.chipField();
  const messages = page.fixture.state.messages.p4;
  const transcript = applyFinal('transcript', page.transcriptOf(messages), page.ctx({ unit: page.fixture.state.unit, session }));
  await settle();
  const children = transcript.children;
  const separators = children.filter(node => node.getAttribute('data-change'));
  assert.deepEqual(separators.map(node => [node.getAttribute('data-change'), node.textContent]), [['provider', 'Provider changed to Claude'], ['model', 'Model changed to Opus 5.5'], ['effort', 'Effort changed to Max']]);
  assert.deepEqual(separators.map(node => node.getAttribute('role')), ['separator', 'separator', 'separator']);
  const opened = children.findIndex(node => node.children?.some(child => child.getAttribute?.('data-message') === 'p4-m2'));
  assert.deepEqual(children.map((node, index) => node.getAttribute('data-change') ? index : -1).filter(index => index >= 0), [opened - 3, opened - 2, opened - 1], 'all three are right above that message');
  assert.equal(children.findIndex(node => node.children?.some(child => child.getAttribute?.('data-message') === 'p4-m1')), 0, 'the message before it keeps its place');
  // One item that differs gives one separator; the same words in Spanish.
  const spanish = scene({ language: 'es' });
  spanish.fixture.handle('PATCH', `/units/${spanish.fixture.state.unit.id}/runs-in`, { headers: { 'idempotency-key': '5f0cf6d1-5a50-4f8c-b0c2-2c6b4a1a0002' }, body: { machine: 'DESKTOP', runsIn: { client: 'codex', model: 'gpt-5-mini', effort: 'high', mode: null }, useAsDefault: false, expectedRevision: 'u1' } });
  const next = spanish.fixture.state.openSession({ openedBy: 'p4-m2' });
  await spanish.chipField();
  const shown = applyFinal('transcript', spanish.transcriptOf(spanish.fixture.state.messages.p4), spanish.ctx({ unit: spanish.fixture.state.unit, session: next }));
  assert.deepEqual(shown.children.filter(node => node.getAttribute('data-change')).map(node => node.textContent), ['Modelo cambiado a GPT-5 mini'], 'the model name is the provider own');
});

test('no chip on a conversation that has not started, on an archived one or where there is no agent', async () => {
  const idle = scene({ started: false });
  const field = idle.fieldOf();
  assert.equal(applyFinal('composer', field, idle.ctx()), field);
  await settle();
  assert.equal(idle.byAttr(field, 'data-action', 'model-chip').length, 0, 'not started: no chip');
  assert.equal(idle.byAttr(field, 'class', 'hv-chip').length, 0);
  const page = scene();
  const archived = page.fieldOf();
  applyFinal('composer', archived, page.ctx({ chat: { ...page.fixture.state.chat, archived: true } }));
  assert.equal(page.byAttr(archived, 'data-action', 'model-chip').length, 0, 'archived: left to the one that draws it');
  const room = page.fieldOf();
  applyFinal('composer', room, page.ctx({ unit: null }));
  assert.equal(page.byAttr(room, 'data-action', 'model-chip').length, 0, 'no agent, no chip');
  const first = page.fieldOf();
  applyFinal('composer', first, page.ctx({ chat: null }));
  assert.equal(page.byAttr(first, 'data-action', 'model-chip').length, 0, 'the first-message field has none');
  // G5: a started conversation whose next session is being set up asks for its first message and draws no chip (12.8, dv-kit chipFor).
  const setup = page.fieldOf();
  applyFinal('composer', setup, page.ctx({ setup: true }));
  assert.equal(page.byAttr(setup, 'data-action', 'model-chip').length, 0, 'a session being set up: no chip');
  assert.equal(idle.fixture.ids().includes('GET /settings/agents'), false, 'nothing is read for it');
});

test('while a turn runs the field says Queue a message..., Send is Stop, Esc stops, and the chip stays (4-14b)', async () => {
  for (const language of ['en', 'es']) {
    const page = scene({ language }), stops = [];
    const api = { ...page.ctx().api, fetch: async (url, init) => { if (init.method === 'POST') stops.push(`${init.method} ${new URL(url).pathname}`); return page.fixture.reply({ status: 200, data: {} }); } };
    const running = { unit: { ...page.fixture.state.unit, status: 'working' }, session: { id: 's-live', state: 'registered' }, api };
    const field = await page.chipField(running);
    const input = page.all(field).find(node => node.className === 'composer');
    assert.equal(input.getAttribute('placeholder'), language === 'es' ? 'Encolar un mensaje...' : 'Queue a message...');
    const send = page.all(field).filter(node => String(node.className).split(/\s+/).includes('composer-send'));
    assert.equal(send.length, 1, 'one button at the end');
    assert.equal(send[0].getAttribute('data-action'), 'stop');
    assert.equal(send[0].getAttribute('aria-label'), language === 'es' ? 'Detener' : 'Stop');
    assert.equal(page.byAttr(field, 'data-action', 'model-chip').length, 1, 'the chip stays');
    send[0].fire('click');
    await settle();
    input.fire('keydown', { key: 'Escape', preventDefault() {} });
    await settle();
    input.fire('keydown', { key: 'Enter', preventDefault() {} });
    assert.deepEqual(stops, ['POST /api/v1/sessions/s-live/stop', 'POST /api/v1/sessions/s-live/stop'], 'a click and Esc stop; Enter is left to the field (it queues)');
  }
  // Nothing runs: the field is the one the shell drew.
  const idle = scene(), field = await idle.chipField({ unit: { ...idle.fixture.state.unit, status: 'idle' }, session: { id: 's1', state: 'stopped' } });
  assert.equal(idle.byAttr(field, 'data-action', 'stop').length, 0);
  assert.equal(idle.all(field).find(node => node.className === 'composer').getAttribute('placeholder'), 'Message Builder...');
});
