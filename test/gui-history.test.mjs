import assert from 'node:assert/strict';
import test from 'node:test';
import { element } from '../gui/app/components.mjs';
import { applyFinal } from '../gui/app/final-hooks.mjs';
import { dayLabel, resetHistory, startOver } from '../gui/app/history-view.mjs';
import { renderConversationHeader } from '../gui/app/workspace.mjs';
import { createHistoryFixture, createPage } from './history-contract-fixture.mjs';
import '../gui/app/history-view.mjs';
import '../gui/app/model-chip.mjs';

// Board 4-15: a conversation holds its own history. The History menu lists the parts (R2); an earlier part is read only (R3) with the
// Restore bar in place of the field; Restore (R5) asks nothing; Start over (R4) and Restore leave a notice with Undo (R6).
const settle = async () => { for (let turn = 0; turn < 40; turn++) await new Promise(resolve => setImmediate(resolve)); };

function scene({ language = 'en', started = true } = {}) {
  resetHistory();
  const fixture = createHistoryFixture({ started }), { document } = createPage({ language });
  const renders = { count: 0 };
  // The shell hands each hook the conversation as it holds it: the chat and the unit as the last events left them.
  const ctx = () => ({ document, language, api: apiOf, unit: fixture.state.unit, chat: fixture.state.chat, session: null, rerender: () => { renders.count++; } });
  const apiOf = fixture.api();
  const frozen = { unit: { ...fixture.state.unit }, chat: { ...fixture.state.chat } };
  const held = () => ({ ...ctx(), unit: frozen.unit, chat: frozen.chat });
  const transcriptOf = (messages = []) => element(document, 'div', { class: 'transcript' }, ...messages.map(message => element(document, 'article', { class: 'bubble', 'data-from': message.fromId },
    element(document, 'div', { 'data-message': message.id, text: message.body }))));
  const fieldOf = () => element(document, 'label', { class: 'field composer-field' }, element(document, 'div', { class: 'composer-row' },
    element(document, 'button', { type: 'button', class: 'composer-attach' }), element(document, 'input', { class: 'composer', placeholder: 'Message Builder...' }), element(document, 'button', { type: 'button', class: 'composer-send' })));
  const headerOf = ctxValue => applyFinal('header', renderConversationHeader(document, { unit: { ...ctxValue.unit, live: null }, session: null, language, waiting: false, onMore: () => {} }), ctxValue);
  const all = node => [node, ...(node.children ?? []).flatMap(child => child?.children ? all(child) : [child])];
  const byAttr = (root, name, value) => all(root).filter(node => node.getAttribute?.(name) !== null && node.getAttribute?.(name) !== undefined && (value === undefined || node.getAttribute(name) === value));
  const menus = () => document.body.children.filter(node => node.getAttribute?.('data-history-menu') === 'true');
  const copyOf = node => all(node).map(item => item.textValue ?? '').filter(Boolean).join('|');
  return { fixture, document, ctx, held, transcriptOf, fieldOf, headerOf, byAttr, all, menus, copyOf, renders };
}

test('History and More show only on a conversation that has started', () => {
  const started = scene();
  const header = started.headerOf(started.held());
  assert.deepEqual(started.byAttr(header, 'data-action').map(node => node.getAttribute('data-action')), ['history', 'agent-more'], 'History, then More, in one pair');
  assert.equal(started.byAttr(header, 'data-header-buttons').length, 1);
  const idle = scene({ started: false }), bare = idle.headerOf(idle.held());
  assert.equal(idle.byAttr(bare, 'data-action').length, 0, 'a conversation that never started shows neither');
  assert.equal(idle.byAttr(bare, 'data-header-buttons').length, 0);
});

test('the History menu rows come from R2: the current part first, then the earlier ones, newest first', async () => {
  const page = scene(), header = page.headerOf(page.held());
  page.fixture.state.parts.push({ id: 'p0', startedAt: '2026-10-01T09:00:00.000Z', endedAt: '2026-11-05T09:00:00.000Z' });
  page.fixture.state.messages.p0 = page.fixture.state.messages.p1.slice(0, 1);
  page.fixture.state.chat = { ...page.fixture.state.chat, partCount: 5 };
  page.byAttr(header, 'data-action', 'history')[0].fire('click');
  await settle();
  assert.deepEqual(page.fixture.ids(), ['GET /chats/:chatId/parts'], 'the rows are read when the button is pressed');
  const [menu] = page.menus();
  assert.ok(menu, 'the menu is open');
  const rows = page.all(menu).filter(node => String(node.className).split(/\s+/).includes('context-item'));
  assert.deepEqual(rows.map(row => page.copyOf(row)), ['Now|This conversation', `${dayLabel('en', '2026-11-28T09:00:00.000Z')}|4 messages`, `${dayLabel('en', '2026-11-12T09:00:00.000Z')}|6 messages`,
    `${dayLabel('en', '2026-11-05T09:00:00.000Z')}|6 messages`, `${dayLabel('en', '2026-10-01T09:00:00.000Z')}|1 message`]);
  assert.equal(page.all(rows[0]).some(node => node.tagName === 'SVG'), true, 'the part on screen is marked');
});

async function earlierPart(page, part = 'p3') {
  const header = page.headerOf(page.held());
  page.byAttr(header, 'data-action', 'history')[0].fire('click');
  await settle();
  const rows = page.all(page.menus()[0]).filter(node => String(node.className).split(/\s+/).includes('context-item'));
  const row = rows[1 + ['p3', 'p2', 'p1'].indexOf(part)];
  row.fire('click');
  await settle();
  return row;
}

test('an earlier part is read only, and the Restore bar replaces the field', async () => {
  const page = scene();
  await earlierPart(page, 'p3');
  assert.deepEqual(page.fixture.ids(), ['GET /chats/:chatId/parts', 'GET /chats/:chatId/messages']);
  assert.equal(page.fixture.state.calls[1].query.part, 'p3', 'the messages of that part are asked for');
  const transcript = page.transcriptOf(page.fixture.state.messages.p4), shown = applyFinal('transcript', transcript, page.held());
  assert.equal(shown, transcript);
  assert.equal(page.byAttr(shown, 'data-message').length, 0, 'the current part is not drawn');
  assert.equal(page.byAttr(shown, 'data-history-message').length, 4, 'the four messages of the part are');
  assert.deepEqual(page.byAttr(shown, 'data-history-date').map(node => node.getAttribute('data-history-date')), [dayLabel('en', page.fixture.state.messages.p3[0].timestamp)]);
  assert.match(page.copyOf(shown), /Request 1 of the third part\./);
  const field = page.fieldOf(), bar = applyFinal('composer', field, page.held());
  assert.notEqual(bar, field, 'the bar is not the field');
  assert.equal(page.all(bar).some(node => node.tagName === 'INPUT'), false, 'no message field');
  assert.equal(page.byAttr(bar, 'data-history-restore-bar')[0].getAttribute('data-history-restore-bar'), 'p3');
  assert.match(page.copyOf(bar), /This is an earlier part\.\|Restore/);
  // Nothing in the part can be answered: no composer, no way to send.
  assert.equal(page.all(bar).filter(node => String(node.className).split(/\s+/).includes('composer-send')).length, 0);
  // Choosing Now brings the conversation back.
  const header = page.headerOf(page.held());
  page.byAttr(header, 'data-action', 'history')[0].fire('click');
  await settle();
  page.all(page.menus().at(-1)).find(node => page.copyOf(node) === 'Now|This conversation' && String(node.className).includes('context-item')).fire('click');
  await settle();
  assert.equal(applyFinal('composer', page.fieldOf(), page.held()).getAttribute('data-history-restore-bar'), null, 'the field is back');
});

test('Restore calls R5 with no confirmation, then shows the notice with Undo', async () => {
  const page = scene();
  await earlierPart(page, 'p3');
  const bar = applyFinal('composer', page.fieldOf(), page.held());
  page.byAttr(bar, 'data-action', 'history-restore')[0].fire('click');
  await settle();
  const restore = page.fixture.state.calls.find(call => call.path === '/chats/:chatId/parts/:partId/restore');
  assert.ok(restore, 'one press calls the route');
  assert.equal(restore.params.partId, 'p3');
  assert.deepEqual(restore.body, { machine: 'DESKTOP', expectedRevision: 'c1' }, 'the body holds the machine and the chat revision, nothing that asks to confirm');
  assert.match(restore.key, /^[0-9a-f-]{36}$/);
  assert.equal(page.document.body.children.some(node => node.tagName === 'DIALOG' || node.getAttribute?.('role') === 'dialog'), false, 'no confirmation was shown');
  assert.equal(page.fixture.state.chat.partId, 'p3');
  // The restored part is current; the shell reads its messages by itself, so the transcript is what the shell holds without the part that was left.
  const held = { ...page.held(), chat: page.fixture.state.chat };
  const transcript = applyFinal('transcript', page.transcriptOf([...page.fixture.state.messages.p4, ...page.fixture.state.messages.p3]), held);
  assert.deepEqual(page.byAttr(transcript, 'data-message').map(node => node.getAttribute('data-message')), page.fixture.state.messages.p3.map(message => message.id), 'the part that was current is out of the transcript');
  const notice = page.byAttr(transcript, 'data-history-notice')[0];
  assert.equal(notice.getAttribute('data-history-notice'), 'restored');
  assert.match(page.copyOf(notice), /Restored\|The part that was current is in History\.\|Undo/);
});

test('Start over leaves an empty transcript and the Started over notice; Undo calls R6 with the changeId', async () => {
  const page = scene(), items = applyFinal('conversationMenu', [{ id: 'agent-rename', label: 'Rename' }, { id: 'archive', label: 'Archive' }, { id: 'agent-remove', label: 'Delete' }], page.held());
  assert.deepEqual(items.map(item => item.id), ['agent-rename', 'start-over', 'archive', 'agent-remove'], 'Start over sits before Archive');
  assert.equal(items[1].label, 'Start over');
  items[1].run();
  await settle();
  const start = page.fixture.state.calls.find(call => call.path === '/chats/:chatId/parts' && call.method === 'POST');
  assert.deepEqual(start.body, { machine: 'DESKTOP', expectedRevision: 'c1' });
  const held = { ...page.held(), chat: page.fixture.state.chat };
  const empty = element(page.document, 'div', { class: 'transcript' }, element(page.document, 'div', { 'data-empty': 'chat' }), ...page.transcriptOf(page.fixture.state.messages.p4).children);
  const transcript = applyFinal('transcript', empty, held);
  assert.equal(page.byAttr(transcript, 'data-message').length, 0, 'nothing of the earlier part is left');
  assert.equal(page.byAttr(transcript, 'data-empty').length, 0, 'the empty-chat placeholder gives way to the notice');
  const notice = page.byAttr(transcript, 'data-history-notice')[0];
  assert.equal(notice.getAttribute('data-history-notice'), 'started-over');
  assert.match(page.copyOf(notice), /Started over\|The earlier part is kept\. Open History to read it\.\|Undo/);
  const changeId = [...page.fixture.state.changes.keys()][0];
  page.byAttr(notice, 'data-action', 'history-undo')[0].fire('click');
  await settle();
  const undo = page.fixture.state.calls.find(call => call.path === '/changes/:changeId/undo');
  assert.equal(undo.params.changeId, changeId, 'Undo names the change the answer gave');
  assert.deepEqual(undo.body, {});
  assert.equal(page.fixture.state.chat.partId, 'p4', 'the earlier part is current again');
  const again = applyFinal('transcript', page.transcriptOf(page.fixture.state.messages.p4), { ...page.held(), chat: page.fixture.state.chat });
  assert.equal(page.byAttr(again, 'data-history-notice').length, 0, 'the notice is gone');
  assert.equal(page.byAttr(again, 'data-message').length, 2, 'the messages are back');
});

test('a 409 revision_conflict reads again and shows no notice; the next try goes out with the revision it read', async () => {
  const page = scene(), items = applyFinal('conversationMenu', [{ id: 'agent-remove', label: 'Delete' }], page.held());
  page.fixture.state.chat = { ...page.fixture.state.chat, revision: 'c9' };
  items[0].run();
  await settle();
  const sent = page.fixture.ids();
  assert.equal(sent[0], 'POST /chats/:chatId/parts', 'the change is asked for first');
  assert.deepEqual(sent.slice(1).sort(), ['GET /chats/:chatId', 'GET /chats/:chatId/parts'], 'then the chat and its parts are read again');
  const transcript = applyFinal('transcript', page.transcriptOf(page.fixture.state.messages.p4), page.held());
  assert.equal(page.byAttr(transcript, 'data-history-notice').length, 0, 'no notice');
  assert.equal(page.byAttr(transcript, 'data-message').length, 2, 'nothing was hidden');
  assert.equal(page.byAttr(transcript, 'data-history-error')[0].getAttribute('data-history-error'), 'partFailed');
  assert.ok(page.renders.count > 0, 'the shell draws again');
  items[0].run();
  await settle();
  const second = page.fixture.state.calls.filter(call => call.method === 'POST' && call.path === '/chats/:chatId/parts').at(-1);
  assert.equal(second.body.expectedRevision, 'c9');
  assert.equal(page.fixture.state.chat.partCount, 5);
});

test('Resume leads the More menu while the session is stopped, and starts it again (4-14g)', async () => {
  const page = scene();
  const items = applyFinal('conversationMenu', [{ id: 'agent-rename', label: 'Rename' }, { id: 'agent-remove', label: 'Delete' }], { ...page.held(), session: { id: 's1', state: 'stopped' } });
  assert.deepEqual(items.map(item => item.id), ['resume', 'agent-rename', 'start-over', 'agent-remove']);
  const calls = [];
  const api = { ...page.held().api, fetch: async (url, init) => { calls.push(`${init.method} ${new URL(url).pathname}`); return page.fixture.reply({ status: 200, data: { requestId: 'r1', state: 'starting' } }); } };
  applyFinal('conversationMenu', [], { ...page.held(), api, session: { id: 's1', state: 'failed' } })[0].run();
  await settle();
  assert.deepEqual(calls, ['POST /api/v1/units/project%3Aplants%3Abuilder/session'], 'the session of the unit is started again');
  assert.equal(applyFinal('conversationMenu', [], { ...page.held(), session: { id: 's2', state: 'registered' } }).some(item => item.id === 'resume'), false, 'not while it runs');
});

test('a refusal while the agent works says so, and an archived conversation keeps its field', async () => {
  const page = scene(), items = applyFinal('conversationMenu', [], page.held());
  page.fixture.state.running = true;
  items[0].run();
  await settle();
  const transcript = applyFinal('transcript', page.transcriptOf(page.fixture.state.messages.p4), page.held());
  assert.match(page.copyOf(transcript), /The agent is working\. Try again when it stops\./);
  assert.equal(page.byAttr(transcript, 'data-history-notice').length, 0);
  await earlierPart(page, 'p3');
  const field = page.fieldOf();
  assert.equal(applyFinal('composer', field, { ...page.held(), chat: { ...page.held().chat, archived: true } }), field, 'P2 draws an archived conversation');
  const spanish = scene({ language: 'es' });
  assert.equal(applyFinal('conversationMenu', [], spanish.held())[0].label, 'Empezar de nuevo');
});

test('the header names the folders (4-02e): the main one as a chip, the others as +N, none when the unit has none', () => {
  const page = scene();
  const drawn = unit => page.headerOf({ ...page.held(), unit });
  const one = drawn({ ...page.held().unit, folders: ['C:\plants'] });
  assert.deepEqual(page.byAttr(one, 'data-folder-main').map(node => node.getAttribute('data-folder-main')), ['C:\plants']);
  assert.equal(page.byAttr(one, 'data-folders-more').length, 0, 'one folder is one chip');
  const three = drawn({ ...page.held().unit, folders: ['C:\plants', 'C:\docs', 'C:\web'] });
  assert.match(page.copyOf(page.byAttr(three, 'data-folders')[0]), /C:\plants\|\+2/);
  assert.equal(page.byAttr(three, 'data-folders-more')[0].getAttribute('title'), 'C:\docs\nC:\web', 'the others are named in the tooltip');
  assert.equal(page.byAttr(drawn({ ...page.held().unit, folders: [] }), 'data-folders').length, 0);
  const { folders, ...withoutFolders } = page.held().unit;
  assert.ok(folders);
  assert.equal(page.byAttr(drawn(withoutFolders), 'data-folders').length, 0, 'a unit without folders shows no chip');
  const idle = scene({ started: false }), bare = idle.headerOf({ ...idle.held(), unit: { ...idle.held().unit, folders: ['C:\plants'] } });
  assert.equal(idle.byAttr(bare, 'data-folders').length, 0, 'not started: no chip');
});

test('the part that was left is the chat\'s own part id when the service names the part that became current in its answer', async () => {
  const page = scene();
  const send = page.fixture.fetch;
  // The service of this tree answers with the part that is current after the change; the contract table says the one that was left.
  page.fixture.fetch = async (url, init) => {
    const reply = await send(url, init), copy = reply.clone();
    const json = await copy.json();
    if (json.data?.part && init.method === 'POST') json.data.part = { ...json.data.part, id: json.data.chat.partId, current: true };
    return new Response(JSON.stringify(json), { status: reply.status, headers: { 'content-type': 'application/json' } });
  };
  const held = { ...page.held(), api: { ...page.held().api, fetch: page.fixture.fetch } };
  applyFinal('conversationMenu', [], held)[0].run();
  await settle();
  const reads = page.fixture.state.calls.filter(call => call.method === 'GET' && call.path === '/chats/:chatId/messages').map(call => call.query.part ?? 'current');
  assert.ok(reads.includes('p4'), 'the messages of the part that was left (p4) are read');
  assert.ok(page.fixture.state.chat.partId !== 'p4');
});

// A group chat (ctx.kind 'room'): its header has a bare More button, its menu is the room's.
function roomScene(options) {
  const page = scene(options);
  const room = element(page.document, 'header', { class: 'rm-head', 'data-room-header': 'cluster-1' }, element(page.document, 'h2', { text: 'Cart team' }),
    element(page.document, 'button', { type: 'button', class: 'icon-button agent-more', 'data-action': 'room-more' }));
  const held = { ...page.held(), unit: null, kind: 'room', chat: { ...page.held().chat, kind: 'group', members: ['root:master', 'a', 'b'] } };
  return { ...page, room, held };
}

test('History, Start over and More work in a group chat too (ctx.kind room), and the machine is read when there is no unit', async () => {
  const page = roomScene();
  const header = applyFinal('header', page.room, page.held);
  assert.deepEqual(page.byAttr(header, 'data-action').map(node => node.getAttribute('data-action')), ['history', 'room-more'], 'the pair is made around the room\'s More');
  assert.equal(page.byAttr(header, 'data-folders').length, 0, 'no folder chips on a room');
  page.byAttr(header, 'data-action', 'history')[0].fire('click');
  await settle();
  assert.ok(page.menus()[0], 'History opens for a group chat');
  const items = applyFinal('conversationMenu', [{ id: 'room-compact', label: 'One line each' }, { id: 'room-delete', label: 'Delete' }], page.held);
  // Board change (P13 follow-up 3, 7-5 and 4-15c): Start over is the agent's menu; a group's menu does not get it. The route (R4) still works for a group, and is asked for here directly.
  assert.deepEqual(items.map(item => item.id), ['room-compact', 'room-delete']);
  await startOver(page.held);
  await settle();
  const start = page.fixture.state.calls.find(call => call.method === 'POST' && call.path === '/chats/:chatId/parts');
  assert.deepEqual(start.body, { machine: 'DESKTOP', expectedRevision: 'c1' }, 'the machine comes from /view: a group has no unit');
  assert.ok(page.fixture.ids().includes('GET /view'));
  const idle = roomScene({ started: false });
  // Board change (P13, Executor's ruling, P1 follow-up question 1): a room shows More always, so a room with no message can be deleted; History waits for the first message.
  assert.deepEqual(idle.byAttr(applyFinal('header', idle.room, idle.held), 'data-action').map(node => node.getAttribute('data-action')), ['room-more'], 'a group that has not started shows More and no History');
});

test('an earlier part of a group chat has its Restore bar and nothing of the live conversation (4-15b)', async () => {
  const page = roomScene();
  const header = applyFinal('header', page.room, page.held);
  page.byAttr(header, 'data-action', 'history')[0].fire('click');
  await settle();
  page.all(page.menus()[0]).filter(node => String(node.className).includes('context-item'))[1].fire('click');
  await settle();
  const transcript = applyFinal('transcript', page.transcriptOf(page.fixture.state.messages.p4), page.held);
  assert.equal(transcript.getAttribute('data-history-part'), 'p3', 'the CSS hides the ask cards and the state line of the panel by this mark');
  const bar = applyFinal('composer', page.fieldOf(), page.held);
  assert.equal(bar.getAttribute('data-history-restore-bar'), 'p3');
  page.byAttr(bar, 'data-action', 'history-restore')[0].fire('click');
  await settle();
  assert.equal(page.fixture.state.chat.partId, 'p3');
});

test('Start over has the board\'s drawing, and a header with no live state draws no "Ready" text', async () => {
  const page = scene();
  const menu = page.document.createElement('div'), button = element(page.document, 'button', { 'data-action': 'context-start-over' }, element(page.document, 'svg', {}, element(page.document, 'path', { d: 'M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6' })));
  menu.append(button); page.document.body.append(menu);
  applyFinal('conversationMenu', [], page.held());
  await settle();
  assert.equal(page.all(button).find(node => node.tagName === 'PATH').getAttribute('d'), 'M4 12a8 8 0 1 0 2.5-5.8M4 4v5h5');
  const plain = page.headerOf(page.held());
  assert.equal(page.all(plain).some(node => node.className === 'o-state'), false);
  const waiting = renderConversationHeader(page.document, { unit: { ...page.held().unit, live: null }, session: null, language: 'en', waiting: true, onMore: () => {} });
  assert.equal(page.all(waiting).some(node => node.className === 'o-state'), true, 'a permission that waits still says so');
});
