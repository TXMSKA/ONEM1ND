import assert from 'node:assert/strict';
import test from 'node:test';
import { copy, document, nodes } from './add-dom-fixture.mjs';

// B21e item 6: the phone page served to a paired phone (board frames 15.17 to 15.28). Two tabs, Chats and Waiting; a conversation
// with its header and a way back; Waiting oldest first, an ask the computer answers said on its row and in the conversation; a
// banner when the connection to the computer is lost.
const view = () => import('../gui/app/phone-view.mjs');
const byAttr = (root, name, value) => nodes(root).filter(node => node.attributes?.[name] !== undefined && (value === undefined || node.attributes[name] === value));
const SECOND_PERSON = /(?<![\p{L}\p{N}_])(vos|tú|tu|tus|ti|te|contigo|podés|tenés|querés|sos|puedes|tienes|quieres|debes|eres|estás|haz|ten|pon|acá)(?![\p{L}\p{N}_])/iu;
const NOW = Date.parse('2026-11-13T18:40:00.000Z');
const ago = minutes => new Date(NOW - minutes * 60000).toISOString();
const clock = value => new Date(value).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

test('two tabs, Chats and Waiting, with the waiting count; the app bar says where the phone is and what waits', async () => {
  const { renderPhoneBar, renderPhoneTabs } = await view();
  let went = null;
  const tabs = renderPhoneTabs(document, { language: 'en', current: 'chats', waiting: 2, onNavigate: mode => { went = mode; } });
  const buttons = byAttr(tabs, 'data-phone-mode');
  assert.deepEqual(buttons.map(node => [node.attributes['data-phone-mode'], node.attributes['aria-pressed']]), [['chats', 'true'], ['waiting', 'false']]);
  assert.match(copy(tabs), /Chats[\s\S]*Pending[\s\S]*2/);
  buttons[1].listeners.click?.();
  assert.equal(went, 'waiting');
  const bar = renderPhoneBar(document, { language: 'en', title: 'Chats', waiting: 2 });
  assert.match(copy(bar), /Chats[\s\S]*2 waiting/);
  assert.equal(byAttr(renderPhoneBar(document, { language: 'en', title: 'Waiting', waiting: 0 }), 'data-action', 'phone-pill-waiting').length, 0, 'no pill on Waiting itself');
  assert.match(copy(renderPhoneTabs(document, { language: 'es', current: 'waiting', waiting: 0 })), /Chats[\s\S]*Pendientes/);
});

test('a conversation opens with its header, who answers and where, and a way back to the chats', async () => {
  const { renderPhoneHeader, phoneNote } = await view();
  let back = false;
  const header = renderPhoneHeader(document, { language: 'en', name: 'Shop developer 1', sub: 'Codex, on DESKTOP', onBack: () => { back = true; } });
  assert.match(copy(header), /Shop developer 1[\s\S]*Codex, on DESKTOP/);
  const button = byAttr(header, 'data-action', 'phone-back')[0];
  assert.equal(button.attributes['aria-label'], 'Back to the chats');
  button.listeners.click?.();
  assert.equal(back, true);
  assert.equal(copy(phoneNote(document, 'en')), 'New conversations, rooms and the map are on the computer.');
});

test('Waiting: none, some and many, oldest first; a plan, a push and a join request are answered on the computer', async () => {
  const { computerOnly, phoneWaitingRows, renderPhoneWaiting, renderComputerOnly } = await view();
  const none = renderPhoneWaiting(document, { language: 'en', rows: [] });
  assert.match(copy(none), /Nothing waits on you\.[\s\S]*Asks from agents appear here and in their conversation\./);
  const items = [
    { id: 'a', kind: 'ask', shape: 'choose', unitId: 'dev1', machine: 'DESKTOP', since: ago(4), title: 'Run a command: npm run build' },
    { id: 'p', kind: 'plan', planId: 'p1', unitId: 'lead', machine: 'DESKTOP', since: ago(9), title: 'Plan: cart work', phone: false },
    { id: 'r', kind: 'ask', shape: 'pick', unitId: 'researcher', machine: 'LAPTOP', since: ago(2), title: 'Read 4 folders' },
    { id: 'push', kind: 'approval', action: 'git.push', desktopOnly: true, unitId: 'dev2', machine: 'DESKTOP', since: ago(3), title: 'Push the branch cart-total' },
    { id: 'j', kind: 'join', unitId: 'overseer', machine: 'DESKTOP', since: ago(1), title: 'STUDIO asks to join this M1ND' },
  ];
  const names = { dev1: 'Shop developer 1', lead: 'Shop lead', researcher: 'Researcher', dev2: 'Shop developer 2', overseer: 'Overseer' };
  const rows = phoneWaitingRows(items, { language: 'en', now: NOW, nameOf: id => names[id] });
  assert.deepEqual(rows.map(row => row.id), ['p', 'a', 'push', 'r', 'j'], 'oldest first');
  assert.deepEqual(rows.map(row => row.computer), [true, false, true, false, true]);
  assert.equal(rows[3].sub, 'Researcher on LAPTOP, 2 min');
  const list = renderPhoneWaiting(document, { language: 'en', rows });
  assert.match(copy(list), /5 asks, oldest first/);
  assert.equal(byAttr(list, 'data-computer-only', 'true').length, 3, 'what the computer answers does not open here');
  assert.equal(byAttr(list, 'data-action', 'phone-open-ask').length, 2);
  assert.deepEqual([computerOnly(items[1]), computerOnly(items[3]), computerOnly(items[4]), computerOnly(items[0])], ['plan', 'push', 'join', null]);
  assert.equal(copy(renderComputerOnly(document, 'en', 'plan')), 'A plan is edited and run on the computer. It waits there, in Waiting.');
  const spanish = renderPhoneWaiting(document, { language: 'es', rows: phoneWaitingRows(items, { language: 'es', now: NOW, nameOf: id => names[id] }) });
  assert.match(copy(spanish), /5 solicitudes, la más antigua primero[\s\S]*Se responde en la computadora/);
  assert.equal(SECOND_PERSON.test(copy(spanish) + copy(renderComputerOnly(document, 'es', 'push')) + copy(renderPhoneWaiting(document, { language: 'es', rows: [] }))), false);
});

// Board frame b5-ph-list-some: a room is one row on the phone, "Room, N agents" then its status, with no agents under it and no
// chevron; its agents keep their own rows, since the phone has nothing that opens a room's members.
test('a room is one row on the phone list: its icon, "Room, N agents" then its status, no members under it, no chevron', async () => {
  const { conversationRows, renderConversationList } = await import('../gui/app/conversation-list.mjs');
  const { roomListRows } = await import('../gui/app/room-view.mjs');
  const unit = (id, name, role = 'executor') => ({ id, unit: name.replaceAll(' ', '-'), alias: null, role, scope: { kind: 'root' }, runsIn: { client: 'codex' } });
  const LEAD = unit('root:shop-lead', 'Shop lead', 'overlord'), DEV1 = unit('root:shop-developer-1', 'Shop developer 1'), DEV2 = unit('root:shop-developer-2', 'Shop developer 2');
  const UNITS = [unit('root:overseer', 'overseer', 'overseer'), LEAD, DEV1, DEV2, unit('root:researcher', 'Researcher')];
  const SHOP = { id: 'g-shop', chatId: 'c-shop', title: 'Shop team', members: [LEAD.id, DEV1.id, DEV2.id], link: { kind: 'none' }, deleted: false };
  const chats = [{ id: 'c-shop', title: 'Shop team', kind: 'group', members: [], listed: true, lastMessage: { body: 'Task 2 accepted', timestamp: '2026-11-13T18:30:00.000Z' } }];
  const rows = conversationRows({ units: UNITS, chats });
  for (const selected of [{}, { selectedChatId: 'c-shop' }, { selectedUnitId: DEV1.id }]) {
    const phone = roomListRows(rows, { clusters: [SHOP], units: UNITS, phone: true, asks: { [DEV1.id]: 1 }, ...selected });
    assert.deepEqual(phone.filter(row => row.kind === 'member'), [], 'no agents under the room on the phone');
    assert.deepEqual(phone.map(row => `${row.kind}:${row.title}`), ['unit:Overseer', 'room:Shop team', 'unit:Researcher', 'unit:Shop developer 1', 'unit:Shop developer 2', 'unit:Shop lead']);
    assert.equal(phone.find(row => row.kind === 'room').preview, 'Room, 3 agents. Task 2 accepted');
  }
  const spanish = roomListRows(conversationRows({ units: UNITS, chats, language: 'es' }), { clusters: [SHOP], units: UNITS, phone: true, language: 'es' });
  assert.equal(spanish.find(row => row.kind === 'room').preview, 'Sala, 3 agentes. Task 2 accepted');
  const quiet = roomListRows(conversationRows({ units: UNITS, chats: [{ ...chats[0], lastMessage: null }] }), { clusters: [SHOP], units: UNITS, phone: true });
  assert.equal(quiet.find(row => row.kind === 'room').preview, 'Room, 3 agents');
  const state = { query: '', scrollTop: 0, focusId: null, height: 700 };
  const panel = renderConversationList(document, { state, rows: roomListRows(rows, { clusters: [SHOP], units: UNITS, phone: true }), language: 'en', phone: true, canCreate: false, onCreate() {}, onSelect() {}, onSearch() {}, onArchive() {} });
  const room = byAttr(panel, 'data-room-row', 'g-shop')[0];
  assert.ok(room, 'the room has its row');
  assert.match(copy(room), /Shop team[\s\S]*Room, 3 agents\. Task 2 accepted/);
  assert.equal(byAttr(room, 'data-action', 'room-toggle-g-shop').length, 0, 'no chevron on the phone');
  assert.equal(room.attributes['aria-expanded'], undefined, 'nothing to open under it');
  assert.equal(byAttr(panel, 'data-room-member-row').length, 0);
});

test('without a connection to the computer a banner says since when, what still shows, and Retry', async () => {
  const { renderPhoneOffline } = await view();
  let retried = false;
  const banner = renderPhoneOffline(document, { language: 'en', host: 'DESKTOP', since: ago(2), onRetry: () => { retried = true; } });
  assert.match(copy(banner), new RegExp(`No connection to DESKTOP since ${clock(ago(2))}[\\s\\S]*What shows is from ${clock(ago(2))}\\. Answers wait and are sent when it is back\\.[\\s\\S]*Retry`));
  byAttr(banner, 'data-action', 'retry-stream')[0].listeners.click?.();
  assert.equal(retried, true);
  assert.equal(SECOND_PERSON.test(copy(renderPhoneOffline(document, { language: 'es', host: 'DESKTOP', since: ago(2) }))), false);
});

// B21e third correction, item 1: the phone signs in only through the approved pairing (board frame 15.16). The page takes no key
// from a link and offers no code to type; it has no copy left for either.
test('the phone page offers no code entry and takes no key from a link', async () => {
  const phone = await import('../gui/app/phone.mjs');
  for (const name of ['exchangeHomeFragment', 'exchangeCode', 'renderCodeEntry']) assert.equal(Object.hasOwn(phone, name), false, `phone.mjs still offers ${name}`);
  const { createApi } = await import('../gui/app/api.mjs');
  let cleared = null;
  const api = createApi({ location: { origin: 'http://10.0.0.8:4210', pathname: '/', search: '', hash: '#home=k3y' }, history: { replaceState: (_state, _title, next) => { cleared = next; } }, fetch: async () => assert.fail('nothing is exchanged') });
  assert.deepEqual([api.token, api.homeKey ?? null, cleared], [null, null, null], 'a key in the link is not taken');
  const { DICTIONARIES } = await import('../gui/app/i18n.mjs');
  for (const key of ['homeCode', 'submitCode', 'phoneCodePrompt', 'phoneScanQr', 'phoneNewCode', 'phoneCodeMismatch', 'phoneTriesLeft', 'phonePairingLocked']) assert.equal(Object.hasOwn(DICTIONARIES.en, key), false, `copy for code entry: ${key}`);
});
