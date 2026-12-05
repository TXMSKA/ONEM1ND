import assert from 'node:assert/strict';
import test from 'node:test';
import { createApi } from '../gui/app/api.mjs';
import { element } from '../gui/app/components.mjs';
import { applyFinal } from '../gui/app/final-hooks.mjs';
import { dayLabel, resetHistory } from '../gui/app/history-view.mjs';
import { resetModelChip } from '../gui/app/model-chip.mjs';
import { renderConversationHeader } from '../gui/app/workspace.mjs';
import { createHistoryFixture, createPage } from './history-contract-fixture.mjs';
import { until, wait, world } from './history-fixture.mjs';
import '../gui/app/history-view.mjs';
import '../gui/app/model-chip.mjs';

// The conversation, wired to the real service (package P8). The GUI of P3 was built and tested against `history-contract-fixture.mjs`;
// here the same calls (R1 to R6) go to the service on a throwaway home, and
//   1. their answers are compared with the fixture's: the keys and the kind of each value, and the refusals;
//   2. the hooks draw the History menu, the separator and the notices from the real answers.
// The agent is the fixture adapter of history-fixture.mjs; no installed program starts and no account is read.
const strong = { client: 'codex', model: 'strong', effort: 'high', mode: null };
const weak = { client: 'codex', model: 'weak', effort: 'low', mode: null };
const live = items => items.filter(session => session.state !== 'stopped');
const settle = async () => { for (let turn = 0; turn < 40; turn++) await new Promise(resolve => setImmediate(resolve)); };

// What an answer is made of: each key with the kind of its value. A string is `iso` when it is a time, else `string`.
function shapeOf(value) {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return value.length ? [shapeOf(value[0])] : ['empty'];
  if (typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, shapeOf(value[key])]));
  if (typeof value === 'string') return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ? 'iso' : 'string';
  return typeof value;
}

// Every key the fixture has, the real answer has too, with the same kind of value (a null on either side says nothing about the kind).
// The keys only the real answer has go to `extras`, the ones only the fixture has to `missing`: the GUI must read neither kind.
function agree(real, fixture, where, extras = [], missing = []) {
  const kind = value => Array.isArray(value) ? 'array' : value === 'null' ? 'null' : typeof value === 'object' ? 'object' : value;
  if (kind(real) === 'null' || kind(fixture) === 'null') return;
  assert.equal(kind(real), kind(fixture), `${where}: kind`);
  if (Array.isArray(fixture)) { if (real[0] !== 'empty' && fixture[0] !== 'empty') agree(real[0], fixture[0], `${where}[]`, extras, missing); return; }
  if (typeof fixture !== 'object') { assert.equal(real, fixture, where); return; }
  for (const key of Object.keys(fixture)) {
    if (!(key in real)) { missing.push(`${where}.${key}`); continue; }
    agree(real[key], fixture[key], `${where}.${key}`, extras, missing);
  }
  for (const key of Object.keys(real)) if (!(key in fixture)) extras.push(`${where}.${key}`);
}

const realOf = answer => answer.status >= 400 ? { status: answer.status, body: answer.json.error } : { status: answer.status, body: answer.json.data };
const fixtureOf = answer => answer.error ? { status: answer.status, body: answer.error } : { status: answer.status, body: answer.data };

// Keys the fixture of P3 gives and the service does not (found by this test). None is read by the hooks (`grep currentRevision`,
// `chatId` of a message and `.chat` of an Undo answer in history-view.mjs and model-chip.mjs finds no read):
//   - a message of R3 has no `chatId` on the service;
//   - the answer of R6 is { changeId, undoOf, resourceIds }, the fixture's holds `chat` as well;
//   - the details of a refusal are `{}` on the service (its HTTP error keeps only the public keys), the fixture's hold `currentRevision`
//     (409) and `field` (400); after a 409 the hooks read the chat and the parts again.
const KNOWN_MISSING = ['R1 revision_conflict.details.currentRevision', 'R3 with part.items[].chatId', 'R3.items[].chatId', 'R6.chat',
  'revision_conflict.details.currentRevision', 'unknown_field.details.field'];

async function opened(t) {
  const w = await world(t, { autoStart: true });
  await w.unit();
  await w.chooseRunsIn('root:builder', strong);
  const chat = await w.directChat();
  await w.say(chat.id, 'first');
  await until(async () => live(await w.sessions('root:builder'))[0], 'the first session');
  await w.settled();
  // The turn of the first message ends: the agent is idle, so a change can take effect and a part can be left.
  await w.turn('root:builder', w.captured[0]);
  return { w, chat };
}

// The app's api object on the real service: the token travels in the fragment, as it does for the window.
function apiOn(w) {
  return createApi({ location: { origin: `http://127.0.0.1:${w.port}`, pathname: '/', search: '', hash: `#session=${w.token}` }, history: { replaceState() {} }, fetch: globalThis.fetch });
}

// A page for the hooks, holding the conversation as the service has it now.
function stage(w, chatId, { language = 'en' } = {}) {
  resetHistory(); resetModelChip();
  const { document } = createPage({ language });
  const api = apiOn(w);
  const renders = { count: 0 };
  const read = async path => (await w.get(path)).json.data;
  const ctxNow = async () => {
    const unit = await read('/units/root:builder'), chat = await read(`/chats/${chatId}`);
    const session = (await w.sessions('root:builder')).findLast(item => item.state !== 'stopped') ?? null;
    return { document, language, api, unit, chat, session, rerender: () => { renders.count++; }, toast() {} };
  };
  const all = node => [node, ...(node.children ?? []).flatMap(child => child?.children ? all(child) : [child])];
  const byAttr = (root, name, value) => all(root).filter(node => node.getAttribute?.(name) !== null && node.getAttribute?.(name) !== undefined && (value === undefined || node.getAttribute(name) === value));
  const menus = () => document.body.children.filter(node => node.getAttribute?.('data-history-menu') === 'true');
  const copyOf = node => all(node).map(item => item.textValue ?? '').filter(Boolean).join('|');
  const transcriptOf = async () => {
    const items = (await read(`/chats/${chatId}/messages`)).items.filter(item => item.fromId !== undefined).sort((left, right) => String(left.timestamp).localeCompare(String(right.timestamp)));
    return element(document, 'div', { class: 'transcript' }, ...items.map(message => element(document, 'article', { class: 'bubble', 'data-from': message.fromId },
      element(document, 'div', { 'data-message': message.id, text: message.body }))));
  };
  const headerOf = ctx => applyFinal('header', renderConversationHeader(document, { unit: { ...ctx.unit, live: null }, session: null, language, waiting: false, onMore: () => {} }), ctx);
  return { document, api, ctxNow, all, byAttr, menus, copyOf, transcriptOf, headerOf, renders };
}

test('R1 to R6 on the service give the fixture\'s shapes, and its refusals', { timeout: 300000 }, async t => {
  const { w, chat } = await opened(t);
  const fixture = createHistoryFixture();
  const idKey = () => ({ 'idempotency-key': crypto.randomUUID() });
  const extras = [], missing = [];
  const compare = (name, real, fixed) => {
    assert.equal(real.status, fixed.status, `${name}: status ${real.status} / ${fixed.status}`);
    agree(shapeOf(real.body), shapeOf(fixed.body), name, extras, missing);
  };

  // R2 and R3 (two parts so the list has an earlier one).
  const parts = await w.send('GET', `/chats/${chat.id}/parts`, undefined, { key: false });
  compare('R2', realOf(parts), fixtureOf(fixture.handle('GET', `/chats/chat-builder/parts`)));
  compare('R3', realOf(await w.send('GET', `/chats/${chat.id}/messages`, undefined, { key: false })), fixtureOf(fixture.handle('GET', '/chats/chat-builder/messages')));
  compare('R3 with part', realOf(await w.send('GET', `/chats/${chat.id}/messages?part=${parts.json.data.items[0].id}`, undefined, { key: false })),
    fixtureOf(fixture.handle('GET', '/chats/chat-builder/messages', { query: { part: 'p3' } })));
  compare('R3 part_not_found', realOf(await w.send('GET', `/chats/${chat.id}/messages?part=nope`, undefined, { key: false })), fixtureOf(fixture.handle('GET', '/chats/chat-builder/messages', { query: { part: 'nope' } })));

  // R4, R5, R6.
  const revision = async () => (await w.get(`/chats/${chat.id}`)).json.data.revision;
  w.fixture.clock.now += 1000;
  const real4 = await w.send('POST', `/chats/${chat.id}/parts`, { machine: w.machine, expectedRevision: await revision() });
  const fixed4 = fixture.handle('POST', '/chats/chat-builder/parts', { headers: idKey(), body: { machine: 'DESKTOP', expectedRevision: fixture.state.chat.revision } });
  compare('R4', realOf(real4), fixtureOf(fixed4));
  // The two differ where the table says one thing and the service another: the part the answer names.
  const difference = { real4: real4.json.data.part, fixed4: fixed4.data.part };
  assert.equal(difference.real4.current, true, 'the service names the part that became current');
  assert.equal(difference.fixed4.current, false, 'the fixture names the part that was left');

  w.fixture.clock.now += 1000;
  const startedPart = real4.json.data.part.id, first = parts.json.data.items[0].id;
  const real5 = await w.send('POST', `/chats/${chat.id}/parts/${first}/restore`, { machine: w.machine, expectedRevision: await revision() });
  const fixed5 = fixture.handle('POST', '/chats/chat-builder/parts/p3/restore', { headers: idKey(), body: { machine: 'DESKTOP', expectedRevision: fixture.state.chat.revision } });
  compare('R5', realOf(real5), fixtureOf(fixed5));
  assert.equal(real5.json.data.part.id, first, 'the service names the part that is current after Restore');
  assert.equal(fixed5.data.part.current, false, 'the fixture names the part that was left');
  assert.notEqual(startedPart, first);

  const real6 = await w.send('POST', `/changes/${real5.json.data.changeId}/undo`, {});
  const fixed6 = fixture.handle('POST', `/changes/${fixed5.data.changeId}/undo`, { headers: idKey(), body: {} });
  compare('R6', realOf(real6), fixtureOf(fixed6));
  compare('R6 undo_conflict', realOf(await w.send('POST', `/changes/${real5.json.data.changeId}/undo`, {})), fixtureOf(fixture.handle('POST', `/changes/${fixed5.data.changeId}/undo`, { headers: idKey(), body: {} })));

  // The refusals every write has.
  compare('revision_conflict', realOf(await w.send('POST', `/chats/${chat.id}/parts`, { machine: w.machine, expectedRevision: '0'.repeat(64) })),
    fixtureOf(fixture.handle('POST', '/chats/chat-builder/parts', { headers: idKey(), body: { machine: 'DESKTOP', expectedRevision: 'stale' } })));
  compare('machine_unavailable', realOf(await w.send('POST', `/chats/${chat.id}/parts`, { machine: 'ELSEWHERE', expectedRevision: await revision() })),
    fixtureOf(fixture.handle('POST', '/chats/chat-builder/parts', { headers: idKey(), body: { machine: 'ELSEWHERE', expectedRevision: fixture.state.chat.revision } })));
  compare('unknown_field', realOf(await w.send('POST', `/chats/${chat.id}/parts`, { machine: w.machine, expectedRevision: await revision(), more: 1 })),
    fixtureOf(fixture.handle('POST', '/chats/chat-builder/parts', { headers: idKey(), body: { machine: 'DESKTOP', expectedRevision: fixture.state.chat.revision, more: 1 } })));
  compare('idempotency_required', realOf(await w.send('POST', `/chats/${chat.id}/parts`, { machine: w.machine, expectedRevision: await revision() }, { key: false })),
    fixtureOf(fixture.handle('POST', '/chats/chat-builder/parts', { body: { machine: 'DESKTOP', expectedRevision: fixture.state.chat.revision } })));
  // The service's refusals carry the same codes; the fixture adds `details.currentRevision`, which the service does not send (the GUI reads again instead).
  const stale = await w.send('POST', `/chats/${chat.id}/parts`, { machine: w.machine, expectedRevision: '0'.repeat(64) });
  assert.deepEqual([stale.status, stale.json.error.code], [409, 'revision_conflict']);
  assert.equal(stale.json.error.details?.currentRevision, undefined, 'the service gives no currentRevision');
  assert.equal(fixture.handle('POST', '/chats/chat-builder/parts', { headers: idKey(), body: { machine: 'DESKTOP', expectedRevision: 'stale' } }).error.details.currentRevision !== undefined, true);

  // R1: the unit with its new choice. The fixture's unit holds the fields the GUI reads.
  const unit = (await w.get('/units/root:builder')).json.data;
  const real1 = await w.send('PATCH', '/units/root:builder/runs-in', { machine: w.machine, runsIn: weak, useAsDefault: false, expectedRevision: unit.revision });
  const fixed1 = fixture.handle('PATCH', '/units/project:plants:builder/runs-in', { headers: idKey(), body: { machine: 'DESKTOP', runsIn: weak, useAsDefault: false, expectedRevision: fixture.state.unit.revision } });
  compare('R1', realOf(real1), fixtureOf(fixed1));
  compare('R1 revision_conflict', realOf(await w.send('PATCH', '/units/root:builder/runs-in', { machine: w.machine, runsIn: weak, useAsDefault: false, expectedRevision: '0'.repeat(64) })),
    fixtureOf(fixture.handle('PATCH', '/units/project:plants:builder/runs-in', { headers: idKey(), body: { machine: 'DESKTOP', runsIn: weak, useAsDefault: false, expectedRevision: 'stale' } })));
  // What the service says beyond the fixture is not read by the GUI; it is kept here so a change in it shows.
  assert.ok(extras.length > 0, 'the service answers with more than the fixture');
  t.diagnostic(`keys only the fixture has: ${[...new Set(missing)].join(', ')}`);
  assert.deepEqual([...new Set(missing)].sort(), KNOWN_MISSING, 'the fixture gives keys the service does not: the GUI must not read them');
  t.diagnostic(`keys only the service has: ${[...new Set(extras)].join(', ')}`);
});

test('the hooks draw the separator, the History menu and the notices from the answers of the service', { timeout: 300000 }, async t => {
  const { w, chat } = await opened(t);
  const first = live(await w.sessions('root:builder'))[0];

  // R1, then the next message: a new session that names what changed and the message that opened it.
  await w.chooseRunsIn('root:builder', weak);
  w.fixture.clock.now += 1000;
  const sent = await w.data('POST', `/chats/${chat.id}/messages`, { body: 'next' }, 201);
  const second = await until(async () => live(await w.sessions('root:builder')).find(item => item.id !== first.id), 'the second session');
  assert.equal(second.openedBy, sent.message.id);
  assert.deepEqual(second.changedFrom, { client: 'codex', model: 'strong', effort: 'high' });
  await until(async () => (await w.data('GET', `/chats/${chat.id}/messages`)).items.find(item => item.body === 'next')?.delivery.state === 'delivered' || null, 'the message delivered');
  await w.idle('root:builder');

  const page = stage(w, chat.id);
  // The separator: one line for each thing that changed, in the order provider, model, effort, directly above the message that opened the session.
  let ctx = await page.ctxNow();
  assert.equal(ctx.chat.started, true);
  let transcript = await page.transcriptOf();
  applyFinal('transcript', transcript, ctx);
  await until(async () => { ctx = await page.ctxNow(); transcript = await page.transcriptOf(); applyFinal('transcript', transcript, ctx); return page.byAttr(transcript, 'data-change').length === 2 || null; }, 'the separators');
  const seps = page.byAttr(transcript, 'data-change');
  assert.deepEqual(seps.map(node => node.getAttribute('data-change')), ['model', 'effort']);
  assert.deepEqual(seps.map(node => node.getAttribute('data-session')), [second.id, second.id]);
  assert.match(page.copyOf(seps[0]), /^Model changed to /);
  assert.match(page.copyOf(seps[1]), /^Effort changed to /);
  const order = transcript.children.map(node => node.getAttribute?.('data-change') ?? node.children?.[0]?.getAttribute?.('data-message') ?? '');
  const at = order.indexOf(sent.message.id);
  assert.deepEqual(order.slice(at - 2, at + 1), ['model', 'effort', sent.message.id], 'the lines stand right above the message that opened the session');

  // Start over from the conversation menu: R4 on the service, then the notice with Undo, drawn from what R4 answered.
  const items = applyFinal('conversationMenu', [{ id: 'rename', label: 'Rename', run() {} }, { id: 'agent-remove', label: 'Delete', run() {} }], ctx);
  const startOver = items.find(item => item.id === 'start-over');
  assert.ok(startOver, 'Start over is in the menu of a started conversation');
  assert.deepEqual(items.map(item => item.id), ['rename', 'start-over', 'agent-remove'], 'before the removal');
  w.fixture.clock.now += 1000;
  startOver.run();
  await until(async () => (await w.chat(chat.id)).partCount === 2 || null, 'Start over reached the service');
  await settle();
  ctx = await page.ctxNow();
  assert.equal(ctx.chat.partCount, 2);
  const shown = applyFinal('transcript', await page.transcriptOf(), ctx);
  const notice = page.byAttr(shown, 'data-history-notice')[0];
  assert.ok(notice, 'the notice is drawn');
  assert.equal(notice.getAttribute('data-history-notice'), 'started-over');
  assert.match(page.copyOf(notice), /Undo/);
  assert.equal(page.byAttr(shown, 'data-message').length, 0, 'the part that was left is not drawn');

  // The History menu: its rows are R2's, the current part first.
  const header = page.headerOf(ctx);
  page.byAttr(header, 'data-action', 'history')[0].fire('click');
  await until(() => page.menus()[0] || null, 'the History menu');
  const rows = page.all(page.menus()[0]).filter(node => String(node.className).split(/\s+/).includes('context-item'));
  const listed = (await w.data('GET', `/chats/${chat.id}/parts`)).items;
  assert.equal(rows.length, listed.length);
  assert.equal(page.copyOf(rows[0]), 'Now|This conversation');
  const earlier = listed.find(item => !item.current);
  assert.equal(page.copyOf(rows[1]), `${dayLabel('en', earlier.startedAt)}|${earlier.messageCount} messages`);
  assert.equal(page.all(rows[0]).some(node => node.tagName === 'SVG'), true, 'the part on screen is marked');

  // Undo on the notice: R6 on the service puts the conversation back in the part it left.
  const undo = page.byAttr(notice, 'data-action').find(node => /undo/i.test(node.getAttribute('data-action')));
  assert.ok(undo, 'the notice has Undo');
  undo.fire('click');
  await until(async () => (await w.chat(chat.id)).partCount === 1 || null, 'Undo reached the service');
  assert.equal((await w.chat(chat.id)).partId, earlier.id, 'the part that was left is current again');
  await wait(50);
});
