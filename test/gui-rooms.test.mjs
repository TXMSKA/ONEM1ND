import assert from 'node:assert/strict';
import test from 'node:test';
import { copy, document, nodes } from './add-dom-fixture.mjs';

// B21d: rooms and who answers in them (board row 14). A room is a row of the conversation list with its agents under it; its message
// box says who answers before sending; typing @ lists the members not named yet, by the collision rule; the timeline shows a passed
// word and "Read by N" once under a group's round; the Members tab lists who reads; the Work tab holds no plan, a draft, a run, many.
const view = () => import('../gui/app/room-view.mjs');
const list = () => import('../gui/app/conversation-list.mjs');
const byAttr = (root, name, value) => nodes(root).filter(node => node.attributes?.[name] !== undefined && (value === undefined || node.attributes[name] === value));
const SECOND_PERSON = /(?<![\p{L}\p{N}_])(vos|tú|tu|tus|ti|te|contigo|podés|tenés|querés|sos|puedes|tienes|quieres|debes|eres|estás|haz|ten|pon|acá)(?![\p{L}\p{N}_])/iu;

const unit = (id, alias, role = 'executor', extra = {}) => ({ id, unit: id.split(':')[1], alias, role, scope: { kind: 'root' }, runsIn: { client: 'codex' }, ...extra });
const LEAD = unit('root:shop-lead', null, 'overlord', { unit: 'Shop-lead', runsIn: { client: 'claude' } });
const DEV1 = unit('root:shop-developer-1', null, 'executor', { unit: 'Shop-developer-1', leadId: 'root:shop-lead' });
const DEV2 = unit('root:shop-developer-2', null, 'executor', { unit: 'Shop-developer-2', leadId: 'root:shop-lead' });
const API = unit('root:api', null, 'executor', { unit: 'API-developer' }), WEB = unit('root:web', null, 'executor', { unit: 'Web-developer' });
const QA = unit('root:qa', null, 'qa', { unit: 'QA', runsIn: { client: 'claude' } }), AUDITOR = unit('root:sec', null, 'security-consultant', { unit: 'Auditor' });
const QA_ONLY = unit('root:qa-only', null, 'qa', { unit: 'Reviewer' });
const UNITS = [LEAD, DEV1, DEV2, API, WEB, QA, AUDITOR, QA_ONLY, unit('root:overseer', null, 'overseer', { unit: 'overseer' })];
const SHOP = { id: 'g-shop', chatId: 'c-shop', title: 'Shop team', members: [LEAD.id, DEV1.id, DEV2.id], link: { kind: 'none' }, deleted: false };
const REVIEW = { id: 'g-review', chatId: 'c-review', title: 'Checkout review', members: [API.id, WEB.id, QA.id, AUDITOR.id], link: { kind: 'none' }, deleted: false };
const REPO = { id: 'g-repo', chatId: 'c-repo', title: 'shop', members: [DEV1.id, DEV2.id], link: { kind: 'repository', projectId: 'shop' }, deleted: false };
const chat = (id, title, minute) => ({ id, title, kind: 'group', members: [], listed: true, lastMessage: { body: `Last in ${title}`, timestamp: `2026-11-12T09:${String(minute).padStart(2, '0')}:00.000Z` } });

test('a room is a row with its agents under it; its agents are not rows of their own; a folder or repository group is not a room', async () => {
  const { conversationRows, renderConversationList } = await list();
  const { isRoom, roomListRows, roomSummary } = await view();
  assert.equal(isRoom(SHOP, UNITS), true);
  assert.equal(isRoom(REPO, UNITS), false, 'a repository group keeps its own panel');
  assert.equal(isRoom({ ...SHOP, members: [LEAD.id] }, UNITS), false, 'one agent is not a room');
  assert.equal(roomSummary('en', SHOP, UNITS), 'Group chat, 3 agents, Shop lead leads');
  assert.equal(roomSummary('en', REVIEW, UNITS), 'Group chat, 4 agents, no lead');
  assert.equal(roomSummary('es', SHOP, UNITS), 'Chat grupal, 3 agentes, lidera Shop lead');
  const rows = conversationRows({ units: UNITS, chats: [chat('c-shop', 'Shop team', 40), chat('c-review', 'Checkout review', 30)] });
  const roomed = roomListRows(rows, { clusters: [SHOP, REVIEW], units: UNITS, selectedChatId: 'c-shop', live: item => item.id === LEAD.id ? { kind: 'working' } : null, asks: { [DEV1.id]: 1 } });
  assert.deepEqual(roomed.map(row => `${row.kind}:${row.title}`), ['unit:Overseer', 'room:Shop team', 'member:Shop lead', 'member:Shop developer 1', 'member:Shop developer 2', 'room:Checkout review', 'unit:Reviewer']);
  assert.equal(roomed.find(row => row.title === 'Checkout review').preview, '4 agents', 'a closed room says how many agents it holds');
  // Opening an agent of a room opens its room in the list; an agent in two rooms is under both.
  const twice = roomListRows(rows, { clusters: [SHOP, { ...REVIEW, members: [...REVIEW.members, DEV1.id] }], units: UNITS, selectedUnitId: DEV1.id });
  assert.equal(twice.filter(row => row.kind === 'member' && row.unit.id === DEV1.id).length, 2);
  const state = { query: '', scrollTop: 0, focusId: null, height: 600 };
  const panel = renderConversationList(document, { state, rows: roomed, language: 'en', selectedUnitId: null, selectedChatId: 'c-shop', canCreate: true, onCreate() {}, onSelect() {}, onSearch() {}, onArchive() {} });
  const room = byAttr(panel, 'data-room-row', 'g-shop')[0];
  assert.equal(room.attributes['aria-expanded'], 'true'); assert.equal(room.attributes['aria-selected'], 'true'); assert.equal(room.attributes['data-room-members'], '3');
  assert.deepEqual(byAttr(panel, 'data-room-member-row').map(node => node.attributes['data-room-member-row']), [LEAD.id, DEV1.id, DEV2.id]);
  assert.equal(byAttr(panel, 'data-live-mark', 'working').length, 1, 'the working leader shows its mark under the room');
  assert.equal(byAttr(byAttr(panel, 'data-room-member-row', DEV1.id)[0], 'data-ask-badge', '1').length, 1, 'what waits on the person shows on the agent');
});

test('the message box says who will answer: the leader, the group with its size, or the named agents', async () => {
  const { answerLine, mentionsIn, renderAnswerLine } = await view();
  const shop = [LEAD, DEV1, DEV2], review = [API, WEB, QA, AUDITOR];
  assert.deepEqual(answerLine('en', { members: shop, leader: LEAD }), { label: 'Answers:', value: 'the leader', mode: 'leader' });
  assert.equal(answerLine('en', { members: shop, leader: LEAD, mentions: [DEV2.id] }).value, 'the leader', 'with a leader a name only marks the message');
  assert.deepEqual(answerLine('en', { members: review }), { label: 'Answers:', value: 'the group, 4', mode: 'group' });
  assert.equal(answerLine('en', { members: review, mentions: mentionsIn('@API developer @Auditor Can it ship on Friday?', review) }).value, 'API developer and Auditor');
  assert.equal(answerLine('en', { members: review, mentions: [API.id] }).value, 'API developer');
  assert.equal(answerLine('en', { members: review, mentions: [API.id, QA.id, AUDITOR.id] }).value, 'API developer, QA and Auditor');
  assert.deepEqual(answerLine('es', { members: review, mentions: [API.id, AUDITOR.id] }), { label: 'Responden:', value: 'API developer y Auditor', mode: 'named' });
  assert.equal(answerLine('es', { members: shop, leader: LEAD }).value, 'el líder');
  assert.equal(answerLine('es', { members: review }).value, 'el grupo, 4');
  assert.deepEqual(mentionsIn('@Shop developer 2 and @Shop developer 1', shop), [DEV2.id, DEV1.id], 'the longest name wins and the order is kept');
  assert.match(copy(renderAnswerLine(document, answerLine('en', { members: review }))), /Answers:\n?\s*\n?the group, 4/);
});

test('typing @ lists the members not named yet; picking one names it; the list follows the collision rule', async () => {
  const { insertMention, mentionChoices, mentionQuery, mentionsIn, placeMentionPicker, renderMentionPicker } = await view();
  const review = [API, WEB, QA, AUDITOR];
  const value = '@API developer @';
  assert.deepEqual(mentionQuery(value), { start: 15, query: '' });
  assert.equal(mentionQuery('mail@example'), null, 'an @ inside a word is not a mention');
  assert.deepEqual(mentionChoices(review, mentionsIn(value, review), '').map(item => item.id), [WEB.id, QA.id, AUDITOR.id]);
  assert.deepEqual(mentionChoices(review, [], 'au').map(item => item.id), [AUDITOR.id]);
  assert.deepEqual(insertMention(value, value.length, AUDITOR), { value: '@API developer @Auditor ', caret: 24 });
  const picker = renderMentionPicker(document, { language: 'en', items: [WEB, QA, AUDITOR], active: 0, onPick() {} });
  assert.equal(picker.attributes['data-mention-picker'], '3');
  assert.match(copy(picker), /An agent named answers\. The others read the message\./);
  assert.match(copy(renderMentionPicker(document, { language: 'es', items: [WEB], active: 0, onPick() {} })), /Responde el agente nombrado\. Los demás leen el mensaje\./);
  // The message box sits at the bottom: the list opens upward, as wide as the box, capped to the room above, the marked item in view.
  const rect = (top, height, left = 274, width = 392) => ({ top, bottom: top + height, left, right: left + width, width, height });
  const make = ({ boxTop, natural }) => {
    const style = {}, scrollStyle = {}, classes = new Set();
    const chosen = { offsetTop: 700, offsetHeight: 46 };
    const scroll = { style: scrollStyle, scrollTop: 0, scrollHeight: natural, get clientHeight() { return parseFloat(scrollStyle.maxHeight) || natural - 36; }, querySelector: () => chosen, getBoundingClientRect: () => ({ height: natural - 36 }) };
    const pick = { style, classList: { toggle: (name, on) => on ? classes.add(name) : classes.delete(name) }, querySelector: () => scroll,
      getBoundingClientRect: () => ({ height: parseFloat(scrollStyle.maxHeight) ? parseFloat(scrollStyle.maxHeight) + 36 : natural }) };
    const field = { getBoundingClientRect: () => rect(boxTop, 80) };
    const panel = { ownerDocument: { defaultView: { innerHeight: 900 } }, querySelector: selector => selector === '.rm-pick' ? pick : selector === '.composer-field' ? field : selector === '.transcript' ? { getBoundingClientRect: () => rect(146, 620) } : null };
    return { panel, style, scroll, scrollStyle, classes };
  };
  const low = make({ boxTop: 777, natural: 184 });
  assert.deepEqual(placeMentionPicker(low.panel), { up: true, room: 777 - 6 - 154 });
  assert.equal(low.style.bottom, `${900 - 771}px`); assert.equal(low.style.width, '240px'); assert.equal(low.classes.has('up'), true);
  const long = make({ boxTop: 777, natural: 900 });
  const placed = placeMentionPicker(long.panel);
  assert.ok(parseFloat(long.scrollStyle.maxHeight) <= placed.room, 'its height is capped');
  assert.ok(long.scroll.scrollTop > 0, 'the marked member is scrolled into view');
  const high = make({ boxTop: 200, natural: 184 });
  assert.equal(placeMentionPicker(high.panel).up, false, 'with room under the box it opens down');
});

test('the timeline: bubbles keep their sender, an agent writing to another says to whom, a passed word and Read by N are lines', async () => {
  const { addressedTo, messageSegments, renderPassLine, renderReadBy } = await view();
  const shop = [LEAD, DEV1, DEV2];
  assert.deepEqual(addressedTo('@Shop developer 1 Task 1: the cart total in euros.', shop), { to: DEV1.id, body: 'Task 1: the cart total in euros.' });
  assert.deepEqual(addressedTo('Nothing blocks the plan.', shop), { to: null, body: 'Nothing blocks the plan.' });
  assert.deepEqual(messageSegments('@Shop developer 2 Is the free shipping rule ready?', shop), [{ mention: DEV2.id, text: '@Shop developer 2' }, { text: ' Is the free shipping rule ready?' }]);
  const pass = renderPassLine(document, { language: 'en', lead: 'Shop lead', to: 'Shop developer 2', at: '2026-11-12T10:06:00.000Z' });
  assert.match(copy(pass), /Shop lead[\s\S]*passed the word to[\s\S]*Shop developer 2/);
  assert.match(copy(renderPassLine(document, { language: 'es', lead: 'Shop lead', to: 'Shop developer 2', at: '2026-11-12T10:06:00.000Z' })), /dio la palabra a/);
  assert.equal(copy(renderReadBy(document, { language: 'en', count: 2 })), 'Read by 2');
  assert.equal(copy(renderReadBy(document, { language: 'es', count: 3 })), 'Leído por 3');
});

test('the members tab lists who reads, with the leader marked and each state; Add an agent', async () => {
  const { renderRoomHeader, renderRoomMembers } = await view();
  const header = renderRoomHeader(document, { language: 'en', cluster: REVIEW, units: UNITS, onMore() {} });
  assert.match(copy(header), /Checkout review/); assert.match(copy(header), /Group chat, 4 agents, no lead/);
  assert.equal(byAttr(header, 'data-room-faces', '4').length, 1); assert.match(copy(header), /\+1/);
  const members = renderRoomMembers(document, { language: 'en', cluster: SHOP, units: UNITS, id: 'g-shop', live: item => item.id === DEV1.id ? { kind: 'working' } : null, waiting: item => item.id === DEV2.id });
  assert.match(copy(members), /^3 agents$/m); assert.equal(byAttr(members, 'title', '3 agents, each reading what is said here.').length, 1, 'the longer sentence is the title of the count');
  assert.deepEqual(byAttr(members, 'data-room-member').map(node => node.attributes['data-member-state']), ['ready', 'working', 'waitingOnYou']);
  assert.equal(byAttr(members, 'data-lead-tag').length, 1);
  assert.equal(byAttr(members, 'data-action', 'room-add-agent').length, 1);
  const spanish = renderRoomMembers(document, { language: 'es', cluster: SHOP, units: UNITS, id: 'g-shop' });
  assert.match(copy(spanish), /^3 agentes$/m); assert.equal(byAttr(spanish, 'title', '3 agentes, cada uno lee lo que se dice aquí.').length, 1); assert.match(copy(spanish), /Agregar agente/);
});

test('the work tab: no plan yet, a draft to edit and run, a running plan with its review on top, many tasks with the done ones folded', async () => {
  const { renderRoomWork, roomWorkPhase } = await view();
  const none = renderRoomWork(document, { id: 'g-shop', language: 'en', lead: 'Shop lead' });
  assert.equal(none.attributes['data-room-work'], 'none');
  assert.match(copy(none), /No plan in this room yet\.\nWhen Shop lead is asked for a plan in Chat, its draft appears here to edit and run\./);
  const tasks = ['Cart total in euros', 'Rounding per line', 'Free shipping rule', 'Cart page copy', 'Tests for the cart'].map((title, index) => ({ n: index + 1, title, agent: index % 2 ? 'Shop developer 2' : 'Shop developer 1', state: 'pending' }));
  const draft = renderRoomWork(document, { id: 'g-shop', language: 'en', draft: { id: 'p1', who: 'Shop lead', machine: 'DESKTOP', at: '2026-11-12T09:22:00.000Z', title: 'cart work', tasks, agents: 2, leadIcon: true } });
  assert.equal(roomWorkPhase({ draft: {} }), 'draft');
  assert.match(copy(draft), /Draft, waiting on you/); assert.match(copy(draft), /Plan: cart work/);
  assert.match(copy(draft), /5 tasks for 2 agents\. Tasks can be changed, added or removed before it runs\./);
  assert.deepEqual(byAttr(draft, 'data-action').map(node => node.attributes['data-action']), ['room-draft-send-back', 'room-draft-edit-run']);
  assert.equal(byAttr(draft, 'data-ask-shape', 'plan').length, 1, 'the draft is the plan ask of B21a');
  const running = { id: 'r1', title: 'cart work', since: '2026-11-12T09:25:00.000Z', tasks: tasks.map((task, index) => ({ ...task, state: ['done', 'review', 'busy', 'pending', 'pending'][index], after: index === 3 ? 3 : index === 4 ? 2 : null, doneAt: '2026-11-12T09:42:00.000Z' })) };
  const run = renderRoomWork(document, { id: 'g-shop', language: 'en', running, review: { taskId: 't2', n: 2, title: 'rounding per line', who: 'Shop developer 1', machine: 'DESKTOP', at: '2026-11-12T10:11:00.000Z', report: 'src/cart/round.js +12 -3\n18 cart tests passed' } });
  assert.match(copy(run), /1 of 5 tasks done/); assert.match(copy(run), /20%/); assert.match(copy(run), /Stop/);
  assert.match(copy(run), /Review task 2: rounding per line/);
  assert.deepEqual(byAttr(run, 'data-room-task').map(node => node.attributes['data-task-state']), ['done', 'review', 'busy', 'pending', 'pending']);
  assert.match(copy(run), /After task 3/); assert.match(copy(run), /Waiting on you/);
  const many = Array.from({ length: 12 }, (_, index) => ({ n: index + 1, title: `Task ${index + 1}`, agent: 'API developer', state: index < 5 ? 'done' : index < 8 ? 'busy' : 'pending' }));
  const folded = renderRoomWork(document, { id: 'g-r', language: 'en', running: { id: 'r2', title: 'release 1.0', since: '2026-11-12T10:36:00.000Z', tasks: many } });
  assert.equal(byAttr(folded, 'data-room-done', '5').length, 1, 'the five done tasks fold into one row');
  assert.equal(byAttr(folded, 'data-room-tasks', '7').length, 1);
  assert.match(copy(folded), /Running and next/); assert.match(copy(folded), /42%/);
  const spanish = renderRoomWork(document, { id: 'g-r', language: 'es', running: { id: 'r2', title: 'release 1.0', since: '2026-11-12T10:36:00.000Z', tasks: many } });
  assert.match(copy(spanish), /5 de 12 tareas hechas/); assert.match(copy(spanish), /En ejecución y siguientes/);
});

test('every room text is plain and impersonal in Spanish, and English beside it', async () => {
  const { ROOM_COPY } = await view();
  for (const [key, [english, spanish]] of Object.entries(ROOM_COPY)) {
    assert.ok(english && spanish, key);
    assert.equal(SECOND_PERSON.test(spanish), false, `${key}: ${spanish}`);
    assert.doesNotMatch(english, /Marcos/); assert.doesNotMatch(spanish, /Marcos/);
  }
});

// ---- B21d correction: the room on the canvas, an agent in two rooms, the ask in a room's chat ------------------------------
const rooms = () => import('../gui/app/canvas-rooms.mjs');
// A card of the free canvas as the canvas model gives it: its place, its size and the box it is drawn in (near, or a far circle).
const card = (unitItem, x, y, far = false) => ({ id: unitItem.id, ref: `agent:${unitItem.id}`, kind: 'agent', x, y, width: 196, height: 88,
  box: far ? { x: x + 66, y: y + 12, w: 64, h: 64, round: true } : { x, y, w: 196, h: 88 } });
const inside = (box, frame) => box.x >= frame.x && box.y >= frame.y && box.x + box.w <= frame.x + frame.w && box.y + box.h <= frame.y + frame.h;

test('each room is one outline holding its member cards, named with its count, solid when selected, also around far cards', async () => {
  const { canvasRooms } = await rooms();
  const place = far => [card(LEAD, 40, 40, far), card(DEV1, 284, 40, far), card(DEV2, 40, 190, far), card(API, 40, 500, far), card(WEB, 284, 500, far), card(QA, 40, 650, far), card(AUDITOR, 284, 650, far), card(QA_ONLY, 700, 40, far)];
  const near = canvasRooms(place(false), [SHOP, REVIEW, REPO], UNITS, { selectedId: SHOP.id, language: 'en' });
  assert.deepEqual(near.outlines.map(item => [item.id, item.title, item.caption, item.selected]), [[SHOP.id, 'Shop team', '3 agents', true], [REVIEW.id, 'Checkout review', '4 agents', false]], 'a repository group draws no room');
  for (const outline of near.outlines) {
    const held = place(false).filter(item => outline.members.includes(item.id));
    assert.equal(held.length, outline.id === SHOP.id ? 3 : 4);
    for (const item of held) assert.ok(inside(item.box, outline.bounds), `${item.id} inside ${outline.title}`);
    assert.ok(!inside(place(false).at(-1).box, outline.bounds), 'an agent of no room stays outside');
  }
  assert.equal(canvasRooms(place(false), [SHOP, REVIEW], UNITS, { language: 'es' }).outlines[0].caption, '3 agentes');
  // Zoomed out the outline stays with the compact cards and the names under them, and draws closer than around whole cards.
  const far = canvasRooms(place(true), [SHOP, REVIEW], UNITS, { selectedId: REVIEW.id, far: true, zoom: 0.64 });
  assert.deepEqual(far.outlines.map(item => item.selected), [false, true]);
  for (const outline of far.outlines) for (const item of place(true).filter(entry => outline.members.includes(entry.id))) {
    assert.ok(inside({ ...item.box, h: item.box.h + 22 / 0.64 }, outline.bounds), `${item.id} and its name inside ${outline.title}`);
  }
  assert.ok(far.outlines[0].bounds.h < near.outlines[0].bounds.h);
});

test('an agent in two rooms keeps its card in one outline; the other holds a linked dashed copy; its message says where it read it', async () => {
  const { canvasRooms } = await rooms();
  const { alsoReadIn, renderAlsoRead } = await view();
  const both = { ...REVIEW, members: [...REVIEW.members, DEV1.id] };
  const cards = [card(LEAD, 40, 40), card(DEV1, 284, 40), card(DEV2, 40, 190), card(API, 40, 500), card(WEB, 284, 500), card(QA, 40, 650), card(AUDITOR, 284, 650)];
  const result = canvasRooms(cards, [SHOP, both], UNITS, { selectedId: both.id, language: 'en' });
  const [shop, review] = result.outlines;
  assert.ok(shop.members.includes(DEV1.id), 'the card stays in the room it stands in');
  assert.ok(!review.members.includes(DEV1.id));
  assert.equal(review.caption, '5 agents', 'the copy counts as a member');
  assert.equal(result.copies.length, 1);
  const [linked] = result.copies;
  assert.deepEqual([linked.unitId, linked.roomId, linked.title, linked.note], [DEV1.id, both.id, 'Shop developer 1', 'Also in Shop team']);
  assert.ok(inside(linked.box, review.bounds), 'the copy sits inside the other outline');
  assert.ok(!inside(linked.box, shop.bounds));
  for (const item of cards.filter(entry => review.members.includes(entry.id))) assert.ok(!(linked.box.x < item.box.x + item.box.w && item.box.x < linked.box.x + linked.box.w && linked.box.y < item.box.y + item.box.h && item.box.y < linked.box.y + linked.box.h), 'the copy covers no card');
  // The tie joins the copy to its card.
  const real = cards.find(item => item.id === DEV1.id).box;
  const touches = (point, box) => point.x >= box.x - 1 && point.x <= box.x + box.w + 1 && point.y >= box.y - 1 && point.y <= box.y + box.h + 1;
  assert.ok(touches(linked.tie.from, linked.box) && touches(linked.tie.to, real), JSON.stringify(linked.tie));
  assert.equal(canvasRooms(cards, [SHOP, both], UNITS, { language: 'es' }).copies[0].note, 'También en Shop team');
  // A free place right of the room's lowest row takes the copy: the room keeps its size, near and zoomed out, its name and note held.
  const gap = cards.filter(item => item.id !== AUDITOR.id);
  for (const far of [false, true]) {
    const placed = gap.map(item => card(UNITS.find(unitItem => unitItem.id === item.id), item.x, item.y, far));
    const alone = canvasRooms(placed, [SHOP, REVIEW], UNITS, { far, zoom: 0.64 }).outlines[1].bounds;
    const withCopy = canvasRooms(placed, [SHOP, both], UNITS, { far, zoom: 0.64 });
    // Zoomed out only the copy's second line, "Also in", may reach under the row's names.
    const { h, ...side } = withCopy.outlines[1].bounds, { h: aloneH, ...aloneSide } = alone;
    assert.deepEqual(side, aloneSide, `${far ? 'far' : 'near'}: the copy fills the free place`);
    assert.ok(h <= aloneH + (far ? 16 / 0.64 : 0) + 0.001, `${far ? 'far' : 'near'}: the room grows by the note line at most (${h} against ${aloneH})`);
    const [spare] = withCopy.copies;
    assert.ok(inside({ ...spare.box, h: spare.box.h + (far ? 38 / 0.64 : 0) }, withCopy.outlines[1].bounds), 'the copy and its two lines inside the room');
    // The tie reaches the card above it under the card's name, not across it.
    const above = placed.find(item => item.id === DEV1.id).box;
    if (far) assert.ok(spare.tie.to.y >= above.y + above.h + 22 / 0.64 - 0.001, `the tie ends under the name: ${JSON.stringify(spare.tie)}`);
    for (const item of placed.filter(entry => withCopy.outlines[1].members.includes(entry.id))) assert.ok(!(spare.box.x < item.box.x + item.box.w && item.box.x < spare.box.x + spare.box.w && spare.box.y < item.box.y + item.box.h && item.box.y < spare.box.y + spare.box.h), 'the copy covers no card');
  }
  // In the room's chat, a message of that agent that names the other room says it read it there.
  assert.equal(alsoReadIn({ fromId: DEV1.id, body: '@API developer Shop team moved the free shipping rule to 50 euros.' }, both, [SHOP, both], UNITS)?.id, SHOP.id);
  assert.equal(alsoReadIn({ fromId: DEV1.id, body: 'The cart total is ready.' }, both, [SHOP, both], UNITS), null, 'a message that names no other room says nothing more');
  assert.equal(alsoReadIn({ fromId: API.id, body: 'Shop team is done.' }, both, [SHOP, both], UNITS), null, 'an agent of this room only');
  assert.equal(alsoReadIn({ fromId: DEV1.id, body: 'shop team asked for it.' }, both, [SHOP, both, REPO], UNITS)?.id, SHOP.id, 'the name is found whatever its case; a repository group is no room');
  const line = renderAlsoRead(document, { language: 'en', name: 'Shop developer 1', room: 'Shop team', id: SHOP.id });
  assert.equal(line.attributes['data-room-also'], SHOP.id);
  assert.ok(copy(line).includes('Shop developer 1 read this in Shop team, where it is also a member.'), copy(line));
  assert.ok(copy(renderAlsoRead(document, { language: 'es', name: 'Shop developer 1', room: 'Shop team', id: SHOP.id })).includes('Shop developer 1 leyó esto en Shop team, donde también es miembro.'));
});

test('a room chat shows the asks of its members, oldest first, as a direct chat shows its agent\'s asks', async () => {
  const { roomAsks } = await view();
  const ask = (id, unitId, minute, extra = {}) => ({ id: `ask:${id}`, askId: id, kind: 'ask', shape: 'type', state: 'pending', unitId, since: `2026-11-12T09:${minute}:00.000Z`, ...extra });
  const items = [ask('b', DEV2.id, 52), ask('a', LEAD.id, 41), ask('c', API.id, 30), { id: 'approval:x', kind: 'approval', unitId: DEV1.id, since: '2026-11-12T09:10:00.000Z' }, ask('d', DEV1.id, 20, { state: 'done' })];
  assert.deepEqual(roomAsks(items, SHOP, UNITS).map(item => item.askId), ['a', 'b'], 'only pending asks of the members, oldest first');
  assert.deepEqual(roomAsks(items, REVIEW, UNITS).map(item => item.askId), ['c']);
  assert.deepEqual(roomAsks([], SHOP, UNITS), []);
});
