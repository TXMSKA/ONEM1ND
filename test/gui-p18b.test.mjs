import assert from 'node:assert/strict';
import test from 'node:test';
import { conversationRows, renderConversationList } from '../gui/app/conversation-list.mjs';
import { copy, document, nodes } from './add-dom-fixture.mjs';

// Package P18, follow-up: the member rows as the board draws them (7-3d, 7-4a to 7-4e: no state words at the end of the row, the state in the second line
// after the provider, the x on every row of a group, two included, 7-4a), the Overseer's row after a refusal (6-09b), and the picker's rows (7-3b).
const view = () => import('../gui/app/room-view.mjs');
const byAttr = (root, name, value) => nodes(root).filter(node => node.attributes?.[name] !== undefined && (value === undefined || node.attributes[name] === value));
const byClass = (root, name) => nodes(root).filter(node => String(node.className ?? '').split(/\s+/).includes(name));
const unit = (id, alias, role, client) => ({ id, unit: id.split(':')[1], alias, role, scope: { kind: 'root' }, runsIn: { client } });
const D = unit('root:designer', 'Designer', 'overlord', 'claude'), B = unit('root:builder', 'Builder', 'executor', 'codex'), R = unit('root:reviewer', 'Reviewer', 'executor', 'cursor');
const UNITS = [D, B, R];
const group = (members, extra = {}) => ({ id: 'g1', chatId: 'g1', title: 'Plant screens', members: members.map(unit => unit.id), link: { kind: 'none' }, deleted: false, ...extra });

test('a member row has no state words at its end: the state is in the second line after the provider, and a ready agent says only its provider', async () => {
  const { renderRoomMembers, memberLine } = await view();
  const states = { [B.id]: { kind: 'waiting' }, [R.id]: null };
  for (const [language, waiting] of [['en', 'Waiting on you'], ['es', 'Pendiente de respuesta']]) {
    const members = renderRoomMembers(document, { language, cluster: group(UNITS), units: UNITS, id: 'g1', live: item => states[item.id] ?? null });
    assert.equal(byClass(members, 'rm-state').length, 0);
    const lines = byClass(members, 'rm-member-s').map(node => copy(node));
    assert.deepEqual(lines, ['Claude', `OpenAI, ${waiting}`, 'Cursor']);
  }
  assert.equal(memberLine('en', B, null, ['Release', 'Store page'], 'waitingOnYou'), 'OpenAI, Waiting on you, also in Release, Store page');
  assert.equal(memberLine('en', B, null, ['Release'], 'ready'), 'OpenAI, also in Release');
  assert.equal(memberLine('en', B), 'OpenAI', 'the old call keeps its words');
});

test('the x is on every row of a group, a group of two included (7-4a)', async () => {
  const { renderRoomMembers } = await view();
  const handlers = { onChangeLead() {}, onRemove() {} };
  const two = renderRoomMembers(document, { language: 'en', cluster: group([D, B]), units: UNITS, id: 'g1', ...handlers });
  assert.equal(byAttr(two, 'data-room-member').length, 2);
  assert.equal(byAttr(two, 'data-action', 'room-remove-member').length, 2);
  assert.equal(byAttr(two, 'data-action', 'room-change-lead').length, 1, 'Change lead stays');
  const three = renderRoomMembers(document, { language: 'en', cluster: group(UNITS), units: UNITS, id: 'g1', ...handlers });
  assert.equal(byAttr(three, 'data-action', 'room-remove-member').length, 3);
  const none = renderRoomMembers(document, { language: 'en', cluster: group([D, B]), units: UNITS, id: 'g1', onRemove() {} });
  assert.equal(byClass(none, 'rm-member-end').length, 2, 'the x alone is the end of a row');
  const read = renderRoomMembers(document, { language: 'en', cluster: group([D, B]), units: UNITS, id: 'g1' });
  assert.equal(byClass(read, 'rm-member-end').length, 0, 'no end at all when nothing is offered');
});

test('the Overseer\'s row says which client was refused in place of its state words, until the chat no longer says so (6-09b)', () => {
  const overseer = { id: 'root:overseer', unit: 'overseer', role: 'overseer', scope: { kind: 'root' }, runsIn: { client: 'claude' } };
  const chat = extra => ({ id: 'c-ov', kind: 'direct', members: ['root:master', overseer.id], listed: true, lastMessage: { body: 'Done, the rest waits.', timestamp: '2026-12-02T09:01:00.000Z' }, ...extra });
  for (const [language, words] of [['en', 'Cursor not connected'], ['es', 'Cursor sin conectar']]) {
    const draw = extra => {
      const rows = conversationRows({ units: [overseer], chats: [chat(extra)], language });
      const panel = renderConversationList(document, { state: { query: '', scrollTop: 0, focusId: null, height: 600 }, rows, language, selectedUnitId: null, selectedChatId: null, canCreate: true, onCreate() {}, onSelect() {}, onSearch() {} });
      return copy(byClass(panel, 'o-rp')[0]);
    };
    assert.equal(draw({ refusal: 'cursor' }), words);
    assert.equal(draw({}), 'Done, the rest waits.', 'without the mark the row says what it said');
  }
});

test('the person\'s own message in a group chat has no "to everyone" under it, and the picker\'s names do not wrap (7-3a, 7-3c, 7-3b)', async () => {
  const { renderMentionPicker } = await view();
  const picker = renderMentionPicker(document, { language: 'en', items: UNITS, active: 0, onPick() {}, leadId: D.id });
  assert.equal(byAttr(picker, 'data-lead-tag').length, 1);
  assert.equal(byAttr(picker, 'data-mention-option').length, 3);
  const css = await import('node:fs').then(fs => fs.readFileSync(new URL('../gui/app/styles.css', import.meta.url), 'utf8'));
  assert.match(css, /\.rm-pick-t b \{[^}]*white-space: nowrap/);
  const main = await import('node:fs').then(fs => fs.readFileSync(new URL('../gui/app/main.mjs', import.meta.url), 'utf8'));
  assert.doesNotMatch(main, /own \? roomText\(app\.language, 'toEveryone'\)/);
});
