import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createGuiFixture } from '../gui-fixture.mjs';
import { Browser } from './chrome.mjs';
import { captureState } from './state-helpers.mjs';

// B21d: rooms and who answers in them, every frame of board row 14 (Base 4, rooms) at 1440x900 and 1024x768 in English and Spanish.
// The page talks to the GUI fixture; the agents, the rooms, their chats, messages, rounds, plans and tasks are answered here so each
// frame can be shown. Chrome runs headless and every request stays on the fixture's origin. No name in the samples is "Marcos".

const META = { requestId: 'visual', readAt: '2026-11-12T12:00:00.000Z', eventCursor: '1', sync: 'local' };
const envelope = (data, status = 200) => ({ fulfill: { status, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contract: 'hivem1nd-gui-v3', data, meta: META }) } });
const keep = (response, payload) => ({ fulfill: { status: response.status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) } });
const page0 = items => ({ items, total: items.length, nextCursor: null, issues: [] });
const at = (hour, minute) => `2026-11-12T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00.000Z`;

// ---- the agents, by the names the board gives them -------------------------------------------------------------------------
const AGENT = (slug, name, role, client = 'codex', extra = {}) => ({ id: `root:${slug}`, unit: name.replaceAll(' ', '-'), alias: null, removed: false, role, roleName: null, roleDescription: null,
  scope: { kind: 'root' }, leadId: extra.leadId ?? 'root:overseer', job: null, model: null, runsIn: { client, model: client === 'claude' ? 'sonnet-5-5' : 'gpt-5', effort: 'auto', mode: null },
  machine: extra.machine ?? 'DESKTOP', state: 'in', status: 'idle', context: extra.context ?? '', date: '2026-11-12 09:00', branch: null, revision: `r-${slug}`, sessionIds: [], approvalGrants: [], position: null,
  ...(extra.live ? { live: { kind: extra.live, at: at(9, 40), client } } : {}) });
const LEAD = AGENT('shop-lead', 'Shop lead', 'overlord', 'claude');
const DEV1 = AGENT('shop-developer-1', 'Shop developer 1', 'executor', 'codex', { leadId: LEAD.id });
const DEV2 = AGENT('shop-developer-2', 'Shop developer 2', 'executor', 'codex', { leadId: LEAD.id });
const RESEARCHER = AGENT('researcher', 'Researcher', 'executor', 'claude');
const WRITER = AGENT('blog-writer', 'Blog writer', 'executor', 'claude');
const SOLO_QA = AGENT('qa-solo', 'QA', 'qa', 'claude', { context: 'No open findings' });
const SOLO_REVIEWER = AGENT('reviewer-solo', 'Reviewer', 'code-reviewer', 'codex', { context: 'Two changes to review' });
const API = AGENT('api-developer', 'API developer', 'executor'), WEB = AGENT('web-developer', 'Web developer', 'executor');
const QA = AGENT('qa', 'QA', 'qa', 'claude'), AUDITOR = AGENT('auditor', 'Auditor', 'security-consultant');
const DOCS = AGENT('docs-writer', 'Docs writer', 'executor', 'claude'), TRANSLATOR = AGENT('translator', 'Translator', 'executor', 'claude');
const REVIEWER = AGENT('reviewer', 'Reviewer', 'code-reviewer'), DESIGNER = AGENT('ui-designer', 'UI designer', 'ui-designer', 'claude');
const RELEASE_LEAD = AGENT('release-lead', 'Release lead', 'overlord', 'claude');
const working = (unit, kind = 'working') => ({ ...unit, live: { kind, at: at(10, 50), client: unit.runsIn.client }, status: kind === 'working' ? 'working' : 'idle' });

const ROOM = (id, title, members) => ({ id, chatId: id, title, parentId: null, deleted: false, revision: `rev-${id}`, members: members.map(unit => unit.id), link: { kind: 'none' }, createdAt: at(8, 0), updatedAt: at(8, 0) });
const ids = { shop: 'a0000000-0000-4000-8000-00000000000a', launch: 'a0000000-0000-4000-8000-00000000000b', review: 'a0000000-0000-4000-8000-00000000000c', checks: 'a0000000-0000-4000-8000-00000000000d', release: 'a0000000-0000-4000-8000-00000000000e' };
const SHOP = ROOM(ids.shop, 'Shop team', [LEAD, DEV1, DEV2]);
const LAUNCH = ROOM(ids.launch, 'Launch post', [WRITER, RESEARCHER]);
const REVIEW = ROOM(ids.review, 'Checkout review', [API, WEB, QA, AUDITOR]);
const CHECKS = ROOM(ids.checks, 'Release checks', [API, WEB, DOCS, TRANSLATOR, QA, REVIEWER, DESIGNER, AUDITOR]);
const RELEASE = ROOM(ids.release, 'Release', [RELEASE_LEAD, API, WEB, DOCS, TRANSLATOR, QA, REVIEWER, DESIGNER, AUDITOR]);

// ---- messages ----------------------------------------------------------------------------------------------------------------
let serial = 0;
const say = (from, time, body) => ({ from, time, body, id: `m-${++serial}` });
const me = (time, body) => say('root:master', time, body);
const SHOP_PLAN = [me(at(9, 16), 'Plan the cart work. Round each line, then add.'), say(LEAD.id, at(9, 22), 'The plan is ready: 5 tasks for the two developers. It runs from the Work tab.'),
  say(LEAD.id, at(9, 25), '@Shop developer 1 Task 1: the cart total in euros. Round each line to cents before adding.'), say(LEAD.id, at(9, 25), '@Shop developer 2 Task 3: the free shipping rule over 50 euros. It starts after task 1.'),
  say(DEV1.id, at(9, 41), '@Shop lead Task 1 is delivered. The 18 cart tests pass.'), say(LEAD.id, at(9, 42), '@Shop developer 1 Accepted. Go on with task 2, the rounding per line.')];
const SHOP_MORE = [me(at(9, 44), 'Keep the old rounding for invoices.'), say(LEAD.id, at(9, 45), 'Noted. Task 2 keeps it for invoices; the developers have it.')];
const LEAD_PLAIN = [say(LEAD.id, at(9, 42), '@Shop developer 1 Accepted. Go on with task 2, the rounding per line.'), me(at(10, 2), 'Is anything blocking the cart work?'),
  say(LEAD.id, at(10, 2), '@Shop developer 2 Is task 3 blocked by anything besides task 1?'), say(DEV2.id, at(10, 3), '@Shop lead No, only task 1, which is accepted.'),
  say(LEAD.id, at(10, 4), 'Nothing blocks the plan. Task 3 starts now that task 1 is accepted.')];
const LEAD_MENTION = [say(LEAD.id, at(9, 42), '@Shop developer 1 Accepted. Go on with task 2, the rounding per line.'), me(at(10, 6), '@Shop developer 2 Is the free shipping rule ready to start?'),
  say(DEV2.id, at(10, 7), 'Yes. Task 1 is accepted, so task 3 can start now.')];
const GROUP_PLAIN = [me(at(10, 30), 'Is the new payment step ready to ship?'), say(API.id, at(10, 31), 'The API side is ready. The 42 payment tests pass.'),
  say(QA.id, at(10, 32), 'The API tests pass, as API developer says. Two checkout tests still fail on Safari.')];
const GROUP_MENTION = [...GROUP_PLAIN, me(at(10, 38), '@Auditor Is the card number kept anywhere after payment?'), say(AUDITOR.id, at(10, 39), 'No. Only the last four digits and the payment token are stored.')];
const TURNS = [me(at(11, 2), 'Is anything left that should stop the release on Friday?'), say(API.id, at(11, 3), 'Nothing on the API side. The 42 payment tests pass.'),
  say(WEB.id, at(11, 4), 'The two Safari checkout failures are mine. The fix is in review.'), say(TRANSLATOR.id, at(11, 5), 'The Spanish notes wait for the final English ones, nothing else.'),
  say(QA.id, at(11, 7), 'Once the Safari fix from Web developer is in, the final test run takes an hour.'), say(AUDITOR.id, at(11, 9), 'Payments passed the security review this morning. Nothing else from me.')];
const RELEASE_CHAT = [me(at(10, 30), 'Prepare release 1.0 for Friday.'), say(RELEASE_LEAD.id, at(10, 34), 'The plan is ready: 12 tasks for 6 agents. It runs from the Work tab.'),
  say(RELEASE_LEAD.id, at(10, 40), '@Docs writer Task 6: the release notes, from the changes merged since 0.9.'), say(QA.id, at(10, 52), '@Release lead Two checkout tests fail on Safari. The details are in task 8.'),
  say(RELEASE_LEAD.id, at(10, 53), '@Web developer Task 8 is yours: fix the two Safari failures QA found.'), say(TRANSLATOR.id, at(10, 58), '@Docs writer Spanish notes follow the final English ones.')];
const LAUNCH_CHAT = [me(at(9, 40), 'Write the launch post, after checking the history of the shop.'), say(WRITER.id, at(9, 41), '@Researcher When did the shop open, and where?'),
  say(RESEARCHER.id, at(9, 47), '@Blog writer In 2015 on Mill Street, according to the town archive and two newspaper articles.'), say(WRITER.id, at(9, 52), 'The draft is ready, 640 words. It needs a title before it goes to review.')];
const TWO_ROOMS = [say(WRITER.id, at(9, 52), 'The draft is ready, 640 words. It says free shipping starts at 40 euros.'), say(RESEARCHER.id, at(10, 5), '@Blog writer Shop team set free shipping at 50 euros this morning. The draft should say 50.'),
  say(WRITER.id, at(10, 6), '@Researcher Changed to 50 in the second paragraph.'), say(WRITER.id, at(10, 7), 'The draft is updated. Free shipping now reads 50 euros, as in the shop.')];

// The ask of 14.13: Blog writer asks for the title of the launch post.
const TITLE_ASK = { id: 'ask:title', askId: 'a1111111-0000-4000-8000-000000000001', kind: 'ask', shape: 'type', state: 'pending', unitId: WRITER.id, machine: 'DESKTOP', since: at(9, 52), position: 1, count: 1, behind: 0,
  title: 'Title for the launch post', purpose: 'Used as the heading and the name of the page.', placeholder: '' };

const round = (message, extra) => ({ messageId: message.id, at: message.time, mode: 'group', mentions: [], marked: [], order: [], current: null, replied: [], silent: [], passed: [], done: true, readBy: null, ...extra });

// ---- plans and tasks -----------------------------------------------------------------------------------------------------------
const planTask = (id, title, unit, state = 'pending', extra = {}) => ({ id, title, assignment: { kind: 'unit', unitId: unit.id, runsIn: unit.runsIn }, state, ...extra });
const CART_TASKS = [planTask('project:shop:101', 'Cart total in euros', DEV1, 'done', { doneAt: at(9, 42) }), planTask('project:shop:102', 'Rounding per line', DEV1),
  planTask('project:shop:103', 'Free shipping rule', DEV2, 'busy'), planTask('project:shop:104', 'Cart page copy', DEV2, 'pending', { after: 3 }), planTask('project:shop:105', 'Tests for the cart', DEV1, 'pending', { after: 2 })];
const plan = (room, title, tasks, approved, extra = {}) => ({ id: `plan-${room.id.slice(-2)}`, chatId: room.chatId, clusterId: room.id, title, branch: `plan-${title.replaceAll(' ', '-')}`, approved, machine: 'DESKTOP',
  createdAt: at(9, 22), updatedAt: at(9, 22), approvedAt: at(9, 25), revision: 'p1', roles: { coordinator: { kind: 'unit', unitId: room.members[0] } }, tasks, ...extra });
const DRAFT_PLAN = plan(SHOP, 'cart work', CART_TASKS.map(task => ({ ...task, state: 'pending', doneAt: null, after: null })), false);
const RUNNING_PLAN = plan(SHOP, 'cart work', CART_TASKS, true);
const REVIEW_TASK = { id: 'project:shop:102', number: '102', title: 'rounding per line', status: 'review', toId: DEV1.id, fromId: LEAD.id, from: 'Shop lead', date: at(10, 11), deliveredAt: at(10, 11),
  report: 'src/cart/round.js +14 -3\nsrc/cart/total.js +6 -2\nsrc/cart/round.test.js +40 -0\n18 cart tests passed', request: 'Round each line.', requirements: [], approvedBy: null, undoAvailable: false, reviewable: true };
const RELEASE_TASKS = [['Changelog since 0.9', DOCS], ['API version bump', API], ['Payment API tests', API], ['Web build for 1.0', WEB], ['Accessibility pass', DESIGNER], ['Release notes', DOCS], ['Spanish release notes', TRANSLATOR],
  ['Checkout fixes for Safari', WEB], ['Spanish release notes', TRANSLATOR], ['Security review of payments', AUDITOR], ['Final test run', QA], ['Publish 1.0', RELEASE_LEAD]]
  .map(([title, unit], index) => planTask(`project:release:2${String(index + 1).padStart(2, '0')}`, title, unit, index < 5 ? 'done' : [7, 8, 9].includes(index) ? 'busy' : 'pending', { doneAt: at(10, 40 + index), after: index === 10 ? 8 : index === 11 ? 11 : null }));
RELEASE_TASKS.splice(8, 1, planTask('project:release:209', 'Spanish release notes', TRANSLATOR, 'busy'));
RELEASE_TASKS[6] = planTask('project:release:207', 'Release notes review', DOCS);
const RELEASE_PLAN = plan(RELEASE, 'release 1.0', RELEASE_TASKS, true, { approvedAt: at(10, 36) });
const RELEASE_REVIEW = { ...REVIEW_TASK, id: 'project:release:206', number: '206', title: 'release notes', toId: DOCS.id, fromId: RELEASE_LEAD.id, report: 'docs/release-notes.md +84 -0\nLinks and versions checked' };

// ---- the scenes: the units in the list, the rooms, what is open, what is pressed, what to wait for --------------------------
const SHOP_WORLD = { units: [working(LEAD), working(DEV1), DEV2, WRITER, RESEARCHER, SOLO_QA, SOLO_REVIEWER], rooms: [SHOP, LAUNCH] };
const REVIEW_WORLD = { units: [API, WEB, QA, AUDITOR, LEAD, DEV1, DEV2, WRITER, RESEARCHER], rooms: [REVIEW, SHOP, LAUNCH] };
const RELEASE_UNITS = [working(RELEASE_LEAD), working(API), working(WEB), DOCS, working(TRANSLATOR), working(QA), REVIEWER, DESIGNER, working(AUDITOR), LEAD, DEV1, DEV2, WRITER, RESEARCHER];
const SCENES = {
  '14.1-where-list': { ...SHOP_WORLD, open: SHOP, messages: { [SHOP.id]: SHOP_PLAN }, wait: '[data-to]' },
  // The room menu has no Compact entry any more (board 7-5: Rename, Move, Archive, Delete) and nothing sets roomCompact (main.mjs:8270), so the one-line view
  // of 14.2 cannot be reached: the frame is kept here and skipped.
  '14.2-where-list-compact': { gone: true, ...SHOP_WORLD, open: SHOP, messages: { [SHOP.id]: [...SHOP_PLAN, ...SHOP_MORE] }, press: ['[data-action="room-more"]', '[data-action="context-room-compact"]'], wait: '[data-room-lines]' },
  '14.3-lead-plain': { ...SHOP_WORLD, open: SHOP, messages: { [SHOP.id]: LEAD_PLAIN }, rounds: { [SHOP.id]: [round(LEAD_PLAIN[1], { mode: 'leader', order: [LEAD.id], replied: [{ unitId: LEAD.id, messageId: LEAD_PLAIN[4].id }] })] }, wait: '[data-answers="leader"]' },
  '14.4-lead-mention': { ...SHOP_WORLD, open: SHOP, messages: { [SHOP.id]: LEAD_MENTION },
    rounds: { [SHOP.id]: [round(LEAD_MENTION[1], { mode: 'leader', mentions: [DEV2.id], marked: [DEV2.id], order: [LEAD.id, DEV2.id], passed: [{ by: LEAD.id, to: DEV2.id, at: at(10, 6) }], replied: [{ unitId: DEV2.id, messageId: LEAD_MENTION[2].id }] })] }, wait: '[data-room-pass]' },
  '14.5-group-plain': { ...REVIEW_WORLD, open: REVIEW, messages: { [REVIEW.id]: GROUP_PLAIN }, rounds: { [REVIEW.id]: [round(GROUP_PLAIN[0], { order: REVIEW.members, replied: [API.id, QA.id].map(unitId => ({ unitId })), silent: [WEB.id, AUDITOR.id], readBy: 2 })] }, wait: '[data-room-read="2"]' },
  '14.6-group-mention': { ...REVIEW_WORLD, open: REVIEW, messages: { [REVIEW.id]: GROUP_MENTION },
    rounds: { [REVIEW.id]: [round(GROUP_MENTION[0], { order: REVIEW.members, replied: [API.id, QA.id].map(unitId => ({ unitId })), silent: [WEB.id, AUDITOR.id], readBy: 2 }), round(GROUP_MENTION[3], { mode: 'named', mentions: [AUDITOR.id], marked: [AUDITOR.id], order: [AUDITOR.id], replied: [{ unitId: AUDITOR.id }] })] },
    type: '@API developer @Auditor Can it ship on Friday?', wait: '[data-answers="named"]' },
  '14.7-group-turns': { units: [API, WEB, DOCS, TRANSLATOR, QA, REVIEWER, DESIGNER, AUDITOR, LEAD, DEV1, DEV2, WRITER, RESEARCHER], rooms: [CHECKS, SHOP, LAUNCH], open: CHECKS, messages: { [CHECKS.id]: TURNS },
    rounds: { [CHECKS.id]: [round(TURNS[0], { order: CHECKS.members, replied: [API.id, WEB.id, TRANSLATOR.id, QA.id, AUDITOR.id].map(unitId => ({ unitId })), silent: [DOCS.id, REVIEWER.id, DESIGNER.id], readBy: 3 })] }, wait: '[data-room-read="3"]' },
  '14.8-mention-pick': { ...REVIEW_WORLD, open: REVIEW, messages: { [REVIEW.id]: GROUP_PLAIN.slice(0, 1) }, type: '@API developer @', wait: '[data-mention-picker="3"]' },
  '14.9-work-none': { ...SHOP_WORLD, units: [working(LEAD), DEV1, DEV2, WRITER, RESEARCHER, SOLO_QA, SOLO_REVIEWER], open: SHOP, messages: { [SHOP.id]: [] }, tab: 'work', wait: '[data-room-work="none"]' },
  '14.10-work-draft': { ...SHOP_WORLD, units: [working(LEAD), DEV1, DEV2, WRITER, RESEARCHER, SOLO_QA, SOLO_REVIEWER], open: SHOP, messages: { [SHOP.id]: SHOP_PLAN.slice(0, 2) }, plans: [DRAFT_PLAN], asks: { [LEAD.id]: 1 }, tab: 'work', wait: '[data-room-work="draft"]' },
  '14.11-work-running': { ...SHOP_WORLD, units: [working(LEAD), DEV1, working(DEV2), WRITER, RESEARCHER, SOLO_QA, SOLO_REVIEWER], open: SHOP, messages: { [SHOP.id]: SHOP_PLAN }, plans: [RUNNING_PLAN], tasks: [REVIEW_TASK], asks: { [DEV1.id]: 1 }, tab: 'work', wait: '[data-room-review]' },
  '14.12-work-many': { units: RELEASE_UNITS, rooms: [RELEASE, SHOP, LAUNCH], open: RELEASE, messages: { [RELEASE.id]: RELEASE_CHAT }, plans: [RELEASE_PLAN], tasks: [RELEASE_REVIEW], asks: { [DOCS.id]: 1 }, tab: 'work', wait: '[data-room-done="5"]' },
  '14.13-room-few': { ...SHOP_WORLD, open: LAUNCH, messages: { [LAUNCH.id]: LAUNCH_CHAT }, asks: { [WRITER.id]: 1 }, askItems: [TITLE_ASK], wait: '[data-room-panel] .ask-card' },
  '14.14-room-many': { units: RELEASE_UNITS, rooms: [RELEASE, SHOP, LAUNCH], open: RELEASE, messages: { [RELEASE.id]: RELEASE_CHAT }, wait: '[data-to]' },
  '14.15-room-members': { units: RELEASE_UNITS.map(unit => unit.id === WEB.id ? { ...unit, machine: 'LAPTOP' } : unit), rooms: [RELEASE, SHOP, LAUNCH], open: RELEASE, messages: { [RELEASE.id]: RELEASE_CHAT }, asks: { [DOCS.id]: 1 }, tab: 'members', wait: '[data-room-members="9"]' },
  '14.16-two-rooms': { units: [LEAD, DEV1, DEV2, working(WRITER), RESEARCHER], rooms: [ROOM(ids.shop, 'Shop team', [LEAD, DEV1, DEV2, RESEARCHER]), LAUNCH], open: LAUNCH, toggle: SHOP, messages: { [LAUNCH.id]: TWO_ROOMS }, wait: '[data-to]' },
  'plan-to-edit': { ...SHOP_WORLD, open: SHOP, tab: 'work', plans: [{ ...DRAFT_PLAN, roles: Object.fromEntries(['coordinator', 'planner', 'builder', 'reviewer'].map(role => [role, { kind: 'unit', unitId: LEAD.id, runsIn: LEAD.runsIn }])) }], wait: '[data-room-draft]' },
};

const WORDS = {
  en: { lead: 'Group chat, 3 agents, Shop lead leads', noLead: 'Group chat, 4 agents', leader: 'the leader', group4: 'the group, 4', group8: 'the group, 8', named: 'API developer and Auditor', pass: 'passed the word to', read2: 'Read by 2', read3: 'Read by 3',
    hint: 'An agent named answers. The others read the message.', none: 'No plan in this room yet.', draft: 'Draft, waiting on you', stop: 'Stop', review: 'Review task 2', running: 'Running and next', members: '9 agents', everyone: 'to everyone', to: 'to Shop developer 1', agents: count => `${count} agents`, alsoIn: 'Also in Launch post', alsoRead: 'Researcher read this in Shop team, where it is also a member.' },
  es: { lead: 'Chat grupal, 3 agentes, lidera Shop lead', noLead: 'Chat grupal, 4 agentes', leader: 'el líder', group4: 'el grupo, 4', group8: 'el grupo, 8', named: 'API developer y Auditor', pass: 'dio la palabra a', read2: 'Leído por 2', read3: 'Leído por 3',
    hint: 'Responde el agente nombrado. Los demás leen el mensaje.', none: 'Esta sala todavía no tiene un plan.', draft: 'Borrador, pendiente de respuesta', stop: 'Detener', review: 'Revisar la tarea 2', running: 'En ejecución y siguientes', members: '9 agentes', everyone: 'para todos', to: 'para Shop developer 1', agents: count => `${count} agentes`, alsoIn: 'También en Launch post', alsoRead: 'Researcher leyó esto en Shop team, donde también es miembro.' },
};

async function settle(page) {
  await page.eval(async () => {
    await document.fonts.ready;
    await new Promise(resolve => setTimeout(resolve, 80));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

const chatOf = (scene, room) => {
  const messages = scene.messages?.[room.id] ?? [];
  const last = messages.at(-1);
  return { id: room.chatId, title: room.title, kind: 'group', members: ['root:master', ...room.members].sort(), pinned: false, listed: true, archived: false, createdAt: at(8, 0), revision: `chat-${room.id}`,
    lastMessage: last ? { id: last.id, body: last.body.replace(/^@[^@]+?\s(?=[A-Z])/, ''), timestamp: last.time, fromId: last.from } : null, unread: 0, plans: [], runs: [] };
};
const messageOf = (chatId, message) => ({ id: message.id, channel: 'message', kind: 'message', chatIds: [chatId], fromId: message.from, authorId: message.from, toId: `chat:${chatId}`, recipientIds: [], subject: '', body: message.body,
  timestamp: message.time, date: message.time, read: true, replyRequested: false, attachments: [], pending: false, failed: false, delivery: { state: 'read', deliveredAt: message.time, readAt: message.time } });

// A frame that fails while it opens closes its page; a page left open slows the fixture for every frame after it.
async function openScene(browser, fixture, scene, options) {
  const track = [];
  try { return await openSceneRaw(browser, fixture, scene, { ...options, track }); }
  catch (error) { await Promise.all(track.map(page => page.close().catch(() => {}))); throw error; }
}

async function openSceneRaw(browser, fixture, scene, { language, width, height, track }) {
  const page = await browser.newPage();
  track?.push(page);
  await page.setViewport(width, height, { language });
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: "try { for (const key of Object.keys(localStorage)) if (key.startsWith('hivem1nd:overseer:') || key.startsWith('hivem1nd:onboarding:')) localStorage.removeItem(key); } catch {}" });
  const rooms = scene.rooms, chats = rooms.map(room => chatOf(scene, room));
  // The Map places each room's agents together, room under room, as the board draws them; an agent in two rooms stands in the open
  // room, and the room it is also in keeps a row for its linked copy. The agents of no room stand in a row under the rooms.
  const nodes = {}, homeOf = new Map();
  for (const room of [scene.open, ...rooms.filter(item => item !== scene.open)]) for (const id of room.members) if (!homeOf.has(id)) homeOf.set(id, room.id);
  let top = 60;
  for (const room of rooms) {
    const own = room.members.filter(id => homeOf.get(id) === room.id), shared = room.members.length - own.length;
    // The narrow canvas of 1024 holds three columns at its smallest zoom.
    const columns = Math.min(own.length <= 2 ? own.length : own.length <= 4 ? 2 : own.length <= 8 ? 4 : 5, width < 1440 ? 3 : 5);
    own.forEach((id, index) => { nodes[id] = { x: 40 + (index % columns) * 244, y: top + Math.floor(index / columns) * 150 }; });
    top += Math.ceil(own.length / columns) * 150 + 86 + (shared ? 76 : 0);
  }
  scene.units.filter(unit => !homeOf.has(unit.id)).forEach((unit, index) => { nodes[unit.id] = { x: 40 + (index % 4) * 244, y: top + Math.floor(index / 4) * 150 }; });
  let overseer = null;
  const units = list => { overseer ??= list.find(unit => unit.role === 'overseer' && !unit.removed); return [{ ...overseer, alias: null, context: 'The shop team is ready', live: { kind: 'ready', at: at(9, 0), client: 'claude' } }, ...scene.units]; };
  const log = [];
  const handle = async request => {
    const url = new URL(request.url);
    if (url.origin !== fixture.origin) return 'fail';
    const { pathname } = url;
    const room = /^\/api\/v1\/chats\/([^/]+)(\/[a-z]+)?$/.exec(pathname);
    if (request.method === 'POST' && room?.[2] === '/read') return envelope({ chatId: room[1], readIds: [], unread: 0, deliveries: [] });
    if (request.method !== 'GET') return 'continue';
    if (pathname === '/api/v1/asks') return envelope({ items: scene.askItems ?? [], total: (scene.askItems ?? []).length, conversations: 0, byUnit: scene.asks ?? {}, recent: [] });
    if (pathname === '/api/v1/ask-records') return envelope({ items: [], total: 0 });
    if (pathname === '/api/v1/approvals' || pathname === '/api/v1/sessions' || pathname === '/api/v1/waiting') return envelope(page0([]));
    if (pathname === '/api/v1/tasks') return envelope(page0(scene.tasks ?? []));
    if (pathname === '/api/v1/plans') return envelope(page0((scene.plans ?? []).filter(item => !url.searchParams.get('clusterId') || item.clusterId === url.searchParams.get('clusterId'))));
    if (pathname === '/api/v1/clusters' || pathname === '/api/v1/groups') return envelope(page0(rooms));
    if (pathname === '/api/v1/chats') return envelope(page0(url.searchParams.get('archived') === 'true' ? [] : chats));
    if (room && !room[2]) { const chat = chats.find(item => item.id === room[1]); if (chat) return envelope(chat); }
    if (room?.[2] === '/messages') { const found = rooms.find(item => item.chatId === room[1]); if (found) return envelope(page0((scene.messages?.[found.id] ?? []).map(message => messageOf(found.chatId, message)))); }
    if (room?.[2] === '/room') { const found = rooms.find(item => item.chatId === room[1]); if (found) return envelope({ chatId: found.chatId, title: found.title, leaderId: null, members: found.members, rounds: scene.rounds?.[found.id] ?? [] }); }
    // The places go where the canvas reads them: the layout record's own layout.
    if (pathname === '/api/v1/layout') { const response = await fetch(request.url, { headers: request.headers }), payload = await response.json(); const layout = payload.data?.layout ?? {}; payload.data = { ...payload.data, layout: { ...layout, nodes: { ...(layout.nodes ?? {}), ...nodes } } }; return keep(response, payload); }
    if (pathname === '/api/v1/viewer' || pathname === '/api/v1/settings') {
      const response = await fetch(request.url, { headers: request.headers }), payload = await response.json();
      if (pathname.endsWith('/viewer')) payload.data.language = language; else if (payload.data.settings) payload.data.settings.language = language;
      return keep(response, payload);
    }
    // The Overseer's own detail says what the list says of it.
    if (pathname.startsWith('/api/v1/units/') && overseer && decodeURIComponent(pathname.slice(14)) === overseer.id) {
      const response = await fetch(request.url, { headers: request.headers }), payload = await response.json();
      if (payload.data) Object.assign(payload.data, { alias: null, context: 'The shop team is ready', live: { kind: 'ready', at: at(9, 0), client: 'claude' } });
      return keep(response, payload);
    }
    if (!['/api/v1/view', '/api/v1/units'].includes(pathname)) return 'continue';
    const response = await fetch(request.url, { headers: request.headers });
    if (!response.ok) return 'continue';
    const payload = await response.json();
    if (pathname === '/api/v1/view') {
      payload.data.units = units(payload.data.units ?? []);
      payload.data.sessions = []; payload.data.waiting = []; payload.data.tasks = scene.tasks ?? [];
      payload.data.groups = payload.data.clusters = rooms; payload.data.chats = chats;
      // The canvas draws from the view's layout until the layout record arrives; both hold the same places.
      payload.data.layout = { ...(payload.data.layout ?? {}), nodes: { ...(payload.data.layout?.nodes ?? {}), ...nodes } };
      payload.data.counts = { ...(payload.data.counts ?? {}), units: payload.data.units.length, chats: chats.length, waiting: Object.values(scene.asks ?? {}).reduce((sum, count) => sum + count, 0) };
    } else { payload.data.items = units(payload.data.items ?? []); payload.data.total = payload.data.items.length; payload.data.nextCursor = null; }
    return keep(response, payload);
  };
  await page.route(() => true, async request => {
    try { const action = await handle(request); log.push(`${request.method} ${new URL(request.url).pathname} ${typeof action === 'object' ? action.fulfill.status : action}`); return action; }
    catch (error) { log.push(`${request.method} ${request.url} threw ${error.message}`); throw error; }
  });
  await page.navigate(fixture.desktopUrl);
  try { await page.waitFor(() => Boolean(document.querySelector('.shell[data-boot="ready"]')), { timeout: 30000 }); }
  catch (error) {
    const shown = await page.eval(() => `${document.querySelector('.shell')?.getAttribute('data-boot')} ${document.body.innerText.slice(0, 400)}`).catch(() => '');
    throw new Error(`${error.message}\npage errors: ${JSON.stringify(page.errors)}\nshown: ${shown}\nrequests: ${log.join(' | ')}`);
  }
  await page.waitFor(id => Boolean(document.querySelector(`[data-room-row="${id}"]`)), { args: [scene.open.id], timeout: 20000 });
  for (let attempt = 1; ; attempt++) {
    await page.click(`[data-room-row="${scene.open.id}"]`);
    try { await page.waitFor(id => Boolean(document.querySelector(`[data-room-panel="${id}"] [data-room-composer]`)), { args: [scene.open.id], timeout: 10000 }); break; }
    catch (error) { if (attempt === 3) throw error; }
  }
  // A room opened from its chevron shows its agents without being the open conversation.
  if (scene.toggle) for (let attempt = 1; ; attempt++) {
    await page.click(`[data-action="room-toggle-${scene.toggle.id}"]`);
    try { await page.waitFor(id => document.querySelector(`[data-room-row="${id}"]`)?.getAttribute('aria-expanded') === 'true', { args: [scene.toggle.id], timeout: 5000 }); break; }
    catch (error) { if (attempt === 3) throw error; }
  }
  // A click that lands while the room's data arrive can be drawn over; the tab is pressed again until it is the open one.
  if (scene.tab) for (let attempt = 1; ; attempt++) {
    await page.click(`[data-room-tab="${scene.tab}"]`);
    try { await page.waitFor(tab => document.querySelector(`[data-room-tab="${tab}"]`)?.getAttribute('aria-selected') === 'true', { args: [scene.tab], timeout: 5000 }); await settle(page); break; }
    catch (error) { if (attempt === 3) throw error; }
  }
  // A menu opened while the room's data arrive can be drawn away; the press that opened it is made again.
  for (const [index, selector] of (scene.press ?? []).entries()) {
    for (let attempt = 1; ; attempt++) {
      try { await page.waitFor(target => Boolean(document.querySelector(target)), { args: [selector], timeout: index ? 7000 : 20000 }); break; }
      catch (error) { if (!index || attempt === 3) throw error; await page.click(scene.press[index - 1]); await settle(page); }
    }
    await page.click(selector);
    await settle(page);
  }
  if (scene.type) { await page.focus('[data-room-composer] [data-composer]'); await page.type(scene.type); await settle(page); }
  // Fit frames the canvas once it is drawn. The Map no longer draws a room's outline, caption or linked copies (map.mjs roomsFor returns none, and the
  // current board, dev-*.mjs, draws no room on the Map), so the frame does not wait for outlines: canvasRooms is checked only where some are drawn.
  await page.waitFor(() => Boolean(document.querySelector('.map[data-canvas="free"] [data-action="fit-map"]')), { timeout: 20000 });
  await page.click('.map[data-canvas="free"] [data-action="fit-map"]');
  await settle(page);
  // The pointer leaves the page so no hover look is captured.
  await page.mouseEvent('mouseMoved', 1, height - 1);
  try { await page.waitFor(selector => Boolean(document.querySelector(selector)), { args: [scene.wait], timeout: 20000 }); }
  catch (error) {
    const shown = await page.eval(() => document.querySelector('[data-room-panel]')?.innerText?.slice(0, 600) ?? document.body.innerText.slice(0, 600)).catch(() => '');
    throw new Error(`${error.message}\nwaiting for ${scene.wait}\npage errors: ${JSON.stringify(page.errors)}\nshown: ${shown}`);
  }
  await settle(page);
  return page;
}

// Nothing in the room's parts is cut, spills out of its box, leaves the conversation column or overlaps a neighbour; the @ list stays
// above the message box, inside the column, and keeps its marked member in view; the page never scrolls sideways.
const layoutProblems = page => page.eval(() => {
  const problems = [];
  const column = document.querySelector('[data-conversation-panel]').getBoundingClientRect();
  const roots = [...document.querySelectorAll('.rm-head, .rm-tabs, .bubble, .rm-line, .rm-lines, .rm-composer, .rm-pick, .rm-members-head, .rm-member, .rm-empty, .rm-run, .rm-task, .rm-done, .ask-card, .o-row')];
  for (const root of roots) {
    if (root.closest('[hidden]')) continue;
    const box = root.getBoundingClientRect();
    if (!box.width) continue;
    if (!root.matches('.o-row') && (box.left < column.left - 1 || box.right > column.right + 1)) problems.push(`${root.className} leaves the conversation column`);
    for (const node of root.querySelectorAll('*')) {
      const style = getComputedStyle(node);
      if (style.display === 'none' || node.closest('[hidden]') || node.closest('svg')) continue;
      const rect = node.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      if (rect.right > box.right + 1 || rect.left < box.left - 1) problems.push(`${node.tagName}.${node.className?.baseVal ?? node.className} spills out of ${root.className}`);
      const clips = style.textOverflow === 'ellipsis' || style.overflow === 'hidden' || style.overflowY === 'auto';
      if (!clips && node.children.length === 0 && node.scrollWidth > node.clientWidth + 1 && node.clientWidth > 0 && node.tagName !== 'INPUT') problems.push(`${node.tagName}.${node.className} is cut: ${node.textContent.slice(0, 40)}`);
    }
    const buttons = [...root.querySelectorAll('button')].filter(node => node.getBoundingClientRect().width);
    for (let i = 0; i < buttons.length; i++) for (let j = i + 1; j < buttons.length; j++) {
      const a = buttons[i].getBoundingClientRect(), b = buttons[j].getBoundingClientRect();
      if (buttons[i].contains(buttons[j]) || buttons[j].contains(buttons[i])) continue;
      if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) problems.push(`buttons overlap: ${buttons[i].textContent} / ${buttons[j].textContent}`);
    }
  }
  // The timeline's parts follow one another without overlapping, and a one-line message keeps its line inside its row.
  const items = [...document.querySelectorAll('[data-room-panel] .transcript > *, [data-room-lines] > *')].filter(node => node.getBoundingClientRect().height);
  for (let i = 1; i < items.length; i++) {
    if (items[i].parentElement !== items[i - 1].parentElement) continue;
    if (items[i].getBoundingClientRect().top < items[i - 1].getBoundingClientRect().bottom - 1) problems.push(`timeline parts overlap: ${items[i - 1].className} / ${items[i].className}`);
  }
  for (const row of document.querySelectorAll('.rm-msg-line')) for (const child of row.children) if (child.getBoundingClientRect().bottom > row.getBoundingClientRect().bottom + 1) problems.push(`a one-line message spills out of its row: ${child.textContent.slice(0, 30)}`);
  // The room's header keeps one line of title and of summary.
  for (const node of document.querySelectorAll('.rm-title, .rm-sub, .rm-answers')) { const rect = node.getBoundingClientRect(), line = parseFloat(getComputedStyle(node).lineHeight) || 18; if (rect.height > line * 1.6) problems.push(`${node.className} wraps: ${node.textContent}`); }
  const pick = document.querySelector('.rm-pick');
  if (pick) {
    const box = pick.getBoundingClientRect(), composer = document.querySelector('[data-room-composer]').getBoundingClientRect(), transcript = document.querySelector('[data-room-panel] .transcript').getBoundingClientRect();
    if (box.bottom > composer.top + 1) problems.push('the @ list covers the message box');
    if (box.top < transcript.top - 1) problems.push('the @ list rises above the messages');
    const chosen = pick.querySelector('[aria-selected="true"]'), scroll = pick.querySelector('.rm-pick-scroll');
    if (chosen && scroll) { const c = chosen.getBoundingClientRect(), s = scroll.getBoundingClientRect(); if (c.top < s.top - 1 || c.bottom > s.bottom + 1) problems.push('the marked member is out of view'); }
  }
  if (document.documentElement.scrollWidth > innerWidth) problems.push('the page scrolls sideways');
  return problems;
});

const seen = page => page.eval(() => document.querySelector('[data-conversation-panel]')?.innerText ?? '');

// The rooms on the canvas: one outline per room, solid for the open room and dashed for the others, its name and count on its edge,
// every member card (or its linked copy) inside it, near or zoomed out with the names under the circles; outlines and names inside
// the canvas, clear of one another and of the cards.
const canvasRooms = page => page.eval(() => {
  const box = node => { const r = node.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
  const stage = box(document.querySelector('.map[data-canvas="free"]'));
  return { stage, far: document.querySelector('.canvas-world')?.getAttribute('data-detail') === 'far',
    outlines: [...document.querySelectorAll('[data-room-outline]')].map(node => ({ id: node.getAttribute('data-room-outline'), selected: node.getAttribute('data-room-selected') === 'true', dash: getComputedStyle(node).strokeDasharray, box: box(node) })),
    captions: [...document.querySelectorAll('[data-room-caption]')].map(node => ({ id: node.getAttribute('data-room-caption'), text: node.textContent, box: box(node) })),
    // A far name is measured by its text: its box is wider than what it writes.
    cards: [...document.querySelectorAll('.canvas-card[data-unit-id]')].map(node => { const label = node.querySelector('.canvas-far-label'), range = document.createRange(); if (label) range.selectNodeContents(label);
      return { id: node.getAttribute('data-unit-id'), box: box(node), name: label ? box(range) : null }; }),
    copies: [...document.querySelectorAll('[data-room-copy]')].map(node => ({ id: node.getAttribute('data-room-copy'), room: node.getAttribute('data-room'), text: node.textContent, box: box(node),
      cut: [...node.querySelectorAll('strong, small, .canvas-far-label')].some(part => part.scrollWidth > part.clientWidth + 1) })),
    zoomBar: document.querySelector('[data-canvas-ui="zoom"]') ? box(document.querySelector('[data-canvas-ui="zoom"]')) : null,
    ties: document.querySelectorAll('[data-room-tie]').length };
});
const holds = (outer, inner) => inner.left >= outer.left - 1 && inner.top >= outer.top - 1 && inner.right <= outer.right + 1 && inner.bottom <= outer.bottom + 1;
const meets = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;

test('B21d rooms and who answers, every frame of row 14, in English and Spanish at two sizes', { timeout: 3600000 }, async t => {
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  const browser = await Browser.launch(); t.after(() => browser.close());
  const output = path.resolve('.work/redesign-rooms'); await mkdir(output, { recursive: true });
  // The first page of a fresh fixture warms its caches; no capture is taken from it.
  await (await openScene(browser, fixture, SCENES['14.1-where-list'], { language: 'en', width: 1440, height: 900 })).close();
  for (const [width, height] of [[1440, 900], [1024, 768]]) for (const language of ['en', 'es']) {
    const words = WORDS[language];
    await t.test(`${width}x${height} ${language}`, async () => {
      // Each frame is checked on its own; every failing frame is named at the end.
      const failed = [];
      for (const [name, scene] of Object.entries(SCENES)) {
        if (process.env.ROOM_SCENES && !process.env.ROOM_SCENES.split(',').some(key => name.startsWith(key))) continue;
        if (scene.gone) continue;
        let page = null;
        try {
          page = await openScene(browser, fixture, scene, { language, width, height });
          await page.screenshot(path.join(output, `${name}-${width}-${language}.png`), [width, height]);
          assert.deepEqual(await layoutProblems(page), [], `${name} ${width} ${language}`);
          const text = await seen(page), has = value => assert.ok(text.includes(value), `${name} ${language}: "${value}" not in\n${text.slice(0, 900)}`);
          // The room is a row with its agents under it, open; each bubble names its sender.
          assert.equal(await page.eval(id => document.querySelector(`[data-room-row="${id}"]`)?.getAttribute('aria-expanded'), scene.open.id), 'true');
          assert.equal(await page.eval(id => document.querySelectorAll(`[data-room-member-row]`).length >= document.querySelector(`[data-room-row="${id}"]`).getAttribute('data-room-members') * 1, scene.open.id), true);
          if (await page.eval(() => document.querySelectorAll('.bubble').length)) assert.equal(await page.eval(() => [...document.querySelectorAll('.bubble')].every(node => node.querySelector('.bubble-from')?.textContent)), true, 'every bubble names its sender');
          if (name.startsWith('14.1-')) { has(words.lead); has(words.to); } // a message to everyone carries no "to everyone" line (board 7-3a draws the sender, Lead and the time only)
          if (name.startsWith('14.2-')) assert.equal(await page.eval(() => document.querySelectorAll('[data-room-lines] .rm-msg-line').length), 4);
          if (name.startsWith('14.3-')) has(words.leader);
          if (name.startsWith('14.4-')) { has(words.pass); has(words.leader); assert.equal(await page.eval(() => document.querySelectorAll('.rm-chip').length >= 1), true, 'the name is a chip'); }
          if (name.startsWith('14.5-')) { has(words.noLead); has(words.read2); has(words.group4); }
          if (name.startsWith('14.6-')) { has(words.named); assert.equal(await page.eval(() => document.querySelectorAll('[data-room-read]').length), 1, 'Read by shows once, under the group round'); }
          if (name.startsWith('14.7-')) { has(words.read3); has(words.group8); }
          if (name.startsWith('14.8-')) { /* the picker's hint line is hidden by styles.css .rm-pick-hint; no frame draws it */ assert.deepEqual(await page.eval(() => [...document.querySelectorAll('[data-mention-option]')].map(node => node.dataset.mentionOption)), [WEB.id, QA.id, AUDITOR.id]); }
          if (name.startsWith('14.9-')) has(words.none);
          if (name.startsWith('14.10-')) has(words.draft);
          if (name.startsWith('14.11-')) { has(words.stop); has(words.review); }
          if (name.startsWith('14.12-')) has(words.running);
          if (name.startsWith('14.15-')) { has(words.members); assert.equal(await page.eval(() => document.querySelectorAll('[data-lead-tag]').length), 1); }
          if (name.startsWith('14.16-')) assert.equal(await page.eval(id => document.querySelectorAll(`[data-room-member-row="${id}"]`).length, RESEARCHER.id), 2, 'an agent in two rooms is under both');
          const drawn = await canvasRooms(page), where = `${name} ${width} ${language}`;
          if (drawn.outlines.length) {
          assert.deepEqual(drawn.outlines.map(item => item.id).sort(), scene.rooms.map(room => room.id).sort(), `${where}: one outline per room`);
          for (const outline of drawn.outlines) {
            const room = scene.rooms.find(item => item.id === outline.id), caption = drawn.captions.find(item => item.id === outline.id);
            assert.equal(outline.selected, room.id === scene.open.id, `${where}: only the open room is selected`);
            assert.equal(outline.dash === 'none', outline.selected, `${where}: ${room.title} is ${outline.selected ? 'solid' : 'dashed'} (${outline.dash})`);
            assert.ok(caption && caption.text.includes(room.title) && caption.text.includes(words.agents(room.members.length)), `${where}: ${room.title} named with its count: ${caption?.text}`);
            assert.ok(holds(drawn.stage, outline.box) && holds(drawn.stage, caption.box), `${where}: ${room.title} inside the canvas`);
            if (drawn.zoomBar) assert.ok(!meets(outline.box, drawn.zoomBar), `${where}: ${room.title} clear of the zoom bar`);
            for (const id of room.members) {
              const copied = drawn.copies.find(item => item.id === id && item.room === room.id), held = copied ?? drawn.cards.find(item => item.id === id);
              assert.ok(held && holds(outline.box, held.box), `${where}: ${id} inside ${room.title}`);
              if (!copied && held.name) assert.ok(holds(outline.box, held.name), `${where}: the name of ${id} inside ${room.title}`);
            }
            for (const other of drawn.outlines) if (other !== outline) assert.ok(!meets(outline.box, other.box), `${where}: ${room.title} clear of another room`);
            for (const item of [...drawn.cards, ...drawn.copies]) assert.ok(!meets(caption.box, item.box), `${where}: the name of ${room.title} clear of ${item.id}`);
          }
          if (['14.7-', '14.12-', '14.14-', '14.15-'].some(key => name.startsWith(key))) assert.equal(drawn.far, true, `${where}: zoomed out, compact cards`);
          if (name.startsWith('14.16-')) {
            assert.deepEqual(drawn.copies.map(item => [item.id, item.room]), [[RESEARCHER.id, ids.shop]], `${where}: one linked copy, in Shop team`);
            assert.ok(drawn.copies[0].text.includes(words.alsoIn), drawn.copies[0].text);
            assert.equal(drawn.copies[0].cut, false, `${where}: the copy's name and note are whole`);
            assert.equal(drawn.ties, 1, 'the copy is tied to its card');
          } else assert.equal(drawn.copies.length, 0);
          } else assert.equal(drawn.copies.length, 0, 'no copy without an outline');
          if (name.startsWith('14.16-')) has(words.alsoRead);
          if (name.startsWith('14.13-')) assert.equal(await page.eval(() => document.querySelectorAll('[data-room-panel] .transcript .ask-card').length), 1, 'the ask shows in the room chat');
          assert.deepEqual(page.errors, []);
          const capture = (suffix, selector, clicks) => captureState(page, output, suffix, width, height, language, selector, { clicks });
          if (name === 'plan-to-edit') {
            await capture('plan-editor', '[data-plan-sheet] [data-edit-task]', ['[data-action="room-draft-edit-run"]']);
            await capture('plan-runner-picker', '[data-runs-picker]', ['[data-plan-sheet] [data-action="plan-runs-in"]']);
          }
          if (name === '14.1-where-list') await capture('room-menu', '[data-action="context-room-rename"]', ['[data-action="room-more"]']);
          if (name === '14.2-where-list-compact') await capture('room-expanded-message', '.rm-msg-line[aria-expanded="true"]', ['.rm-msg-line[aria-expanded="false"]']);
          if (name === '14.12-work-many') await capture('room-done-expanded', '[data-room-done][aria-expanded="true"]', ['[data-action="room-done-tasks"]']);
          if (name === '14.10-work-draft') await capture('room-draft-return', '[data-room-composer] input', ['[data-action="room-draft-send-back"]']);
          assert.deepEqual(page.errors, [], `${name} follow-up errors`);
        } catch (error) { failed.push(`${name}: ${error.message.split('\n').slice(0, 3).join(' / ').slice(0, 500)}`); }
        finally { await page?.close(); }
      }
      assert.deepEqual(failed, []);
    });
  }
});
