import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createGroup } from '../engine/service/groups.mjs';
import { createChat, postChat } from '../engine/service/chats.mjs';
import { createEventBus } from '../engine/service/events.mjs';
import { openLedger } from '../engine/sync/limits.mjs';
import { openSync } from '../engine/sync/store.mjs';
import { advanceClock, dispose, makeCoreFixture } from './core-fixture.mjs';

// B21d: rooms and who answers in them, from the service (board row 14, the person's rule of 2026-11-12). Every message reaches every
// member; only who must answer is woken: the leader, or the named agents, or the members of a group one after the other, each seeing
// the replies before it, at most one reply each, silence allowed and counted once as "Read by N". The leader may pass the word.
const rooms = () => import('../engine/service/rooms.mjs');
const LEAD = 'root:shop-lead', DEV1 = 'root:shop-dev-1', DEV2 = 'root:shop-dev-2';
const API = 'root:api-dev', WEB = 'root:web-dev', QA = 'root:qa', AUDITOR = 'root:auditor';
const UNITS = [[LEAD, 'overlord', 'root:overseer', 'Shop lead'], [DEV1, 'executor', LEAD, 'Shop developer 1'], [DEV2, 'executor', LEAD, 'Shop developer 2'],
  [API, 'executor', 'root:overseer', 'API developer'], [WEB, 'executor', 'root:overseer', 'Web developer'], [QA, 'qa', 'root:overseer', 'QA'], [AUDITOR, 'security-consultant', 'root:overseer', 'Auditor']];

async function world(t) {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  for (const [id, role, lead, alias] of UNITS) {
    const unit = id.split(':')[1], file = path.join(fixture.paths.mind, 'user', 'state', `${unit}.md`);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, `unit: ${unit}\nunit-id: ${id}\nrole: ${role}\nstate: in\nlead-id: ${lead}\nalias: ${alias}\n\nReady.\n`);
  }
  const context = { store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now, projects: [], chatAutoStart: false,
    principal: { audience: 'desktop', unitId: 'root:master', capabilities: ['read', 'chat.manage', 'chat.post'] },
    bus: createEventBus({ mind: fixture.paths.mind, now: () => fixture.clock.now }),
    sync: openSync({ store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now }),
    ledger: openLedger({ store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now, machine: fixture.machine }) };
  const shop = await createGroup(context, { title: 'Shop team', members: [LEAD, DEV1, DEV2] });
  const review = await createGroup(context, { title: 'Checkout review', members: [API, WEB, QA, AUDITOR] });
  return { fixture, context, shop: shop.id, review: review.id };
}

const agent = (context, unitId) => ({ ...context, principal: { audience: 'agent', unitId, sessionId: null, capabilities: ['read', 'chat.post'] } });
const say = (context, chatId, body, extra = {}) => postChat(context, chatId, { body, ...extra });
const woken = sent => sent.notifications.map(item => item.unitId).sort();
// The inbox copies a member was given: one per message it was woken for, never one for a message it only reads.
async function inbox(context, unitId) {
  const directory = path.join(context.paths.mind, 'user', 'inbox', unitId.split(':')[1]);
  const names = await readdir(directory).catch(() => []);
  return Promise.all(names.filter(name => name.endsWith('.md')).sort().map(name => readFile(path.join(directory, name), 'utf8')));
}
const tick = (fixture, seconds = 60) => advanceClock(fixture, seconds * 1000);

test('the answer rule: the leader answers; named agents answer without a leader; otherwise the group in turn', async () => {
  const { answerRule, roomLeader } = await rooms();
  const members = [API, WEB, QA, AUDITOR];
  assert.deepEqual(answerRule({ members: [LEAD, DEV1, DEV2], leaderId: LEAD }), { mode: 'leader', reach: [LEAD, DEV1, DEV2], order: [LEAD], marked: [], mentions: [] });
  assert.deepEqual(answerRule({ members: [LEAD, DEV1, DEV2], leaderId: LEAD, mentions: [DEV2] }).marked, [DEV2], 'a mention only marks the message for the named agent');
  assert.deepEqual(answerRule({ members: [LEAD, DEV1, DEV2], leaderId: LEAD, mentions: [DEV2] }).order, [LEAD], 'with a leader the named agent is not woken on its own');
  assert.deepEqual(answerRule({ members, mentions: [AUDITOR, API] }), { mode: 'named', reach: members, order: [AUDITOR, API], marked: [AUDITOR, API], mentions: [AUDITOR, API] });
  assert.deepEqual(answerRule({ members }), { mode: 'group', reach: members, order: members, marked: [], mentions: [] });
  assert.deepEqual(answerRule({ members, mentions: ['root:outside'] }).mode, 'group', 'a name outside the room names nobody');
  const unit = (id, role, leadId) => ({ id, role, leadId });
  assert.equal(roomLeader([unit(LEAD, 'overlord', 'root:overseer'), unit(DEV1, 'executor', LEAD)]), LEAD);
  assert.equal(roomLeader([unit(API, 'executor', 'root:overseer'), unit(WEB, 'executor', 'root:overseer')]), null);
  assert.equal(roomLeader([unit(API, 'executor', 'root:overseer'), unit(WEB, 'executor', 'root:overseer')], { coordinator: WEB }), WEB);
});

test('with a leader and no mention only the leader is woken; the message reaches every member', async t => {
  const { context, shop } = await world(t);
  const sent = await say(context, shop, 'Is anything blocking the cart work?');
  assert.deepEqual(woken(sent), [LEAD]);
  assert.deepEqual([...sent.message.recipientIds].sort(), [LEAD, DEV1, DEV2].sort(), 'every member reads it');
  assert.equal((await inbox(context, LEAD)).length, 1);
  assert.equal((await inbox(context, DEV1)).length, 0, 'a member who does not answer is not woken');
  const room = await (await rooms()).readRoom(context, shop);
  assert.equal(room.leaderId, LEAD);
  assert.deepEqual(room.rounds.map(round => [round.mode, round.current, round.readBy]), [['leader', LEAD, null]]);
});

test('a mention with a leader marks the message; the leader passes the word and the named agent answers', async t => {
  const { fixture, context, shop } = await world(t);
  const { passWord, readRoom } = await rooms();
  const sent = await say(context, shop, '@Shop developer 2 Is the free shipping rule ready to start?', { mentions: [DEV2] });
  assert.deepEqual(woken(sent), [LEAD], 'the named agent does not answer on its own');
  assert.equal((await inbox(context, DEV2)).length, 0);
  assert.match((await inbox(context, LEAD))[0], /It names Shop developer 2: answer it yourself, or pass the word with pass_word/);
  await assert.rejects(passWord(agent(context, DEV2), shop, sent.message.id, { unitId: DEV2 }), { code: 'invalid_member' });
  await assert.rejects(passWord(agent(context, DEV1), shop, sent.message.id, { unitId: DEV2 }), { code: 'forbidden' });
  await assert.rejects(passWord(context, shop, sent.message.id, { unitId: DEV2 }), { code: 'forbidden' }, 'the person does not pass the word');
  tick(fixture);
  const passed = await passWord(agent(context, LEAD), shop, sent.message.id, { unitId: DEV2 });
  assert.deepEqual(passed.passed.map(item => [item.by, item.to]), [[LEAD, DEV2]]);
  assert.equal(passed.current, DEV2);
  assert.match((await inbox(context, DEV2))[0], /passed you the word/);
  await postChat(agent(context, DEV2), shop, { body: 'Yes. Task 1 is accepted, so task 3 can start now.' });
  const round = (await readRoom(context, shop)).rounds[0];
  assert.deepEqual([round.done, round.replied.map(item => item.unitId)], [true, [DEV2]]);
  await assert.rejects(passWord(agent(context, LEAD), shop, sent.message.id, { unitId: DEV1 }), { code: 'forbidden' }, 'a closed round takes no pass');
});

test('without a leader the members answer in turn, each seeing the replies before it, once each; silence counts as read', async t => {
  const { fixture, context, review } = await world(t);
  const { readRoom, roomTurnEnded } = await rooms();
  const sent = await say(context, review, 'Is the new payment step ready to ship?');
  // The turn follows the room's order, the order its members are listed in.
  assert.deepEqual((await readRoom(context, review)).rounds[0].order, [API, AUDITOR, QA, WEB]);
  assert.deepEqual(woken(sent), [API], 'one member at a time, not in parallel');
  for (const other of [WEB, QA, AUDITOR]) assert.equal((await inbox(context, other)).length, 0, other);
  await assert.rejects(postChat(agent(context, WEB), review, { body: 'Ready on the web side.' }), { code: 'not_your_turn' });
  tick(fixture);
  await postChat(agent(context, API), review, { body: 'The API side is ready. The 42 payment tests pass.' });
  await assert.rejects(postChat(agent(context, API), review, { body: 'One more thing.' }), { code: 'round_answered' }, 'at most one reply each');
  const auditor = await inbox(context, AUDITOR);
  assert.equal(auditor.length, 1);
  assert.match(auditor[0], /API developer: The API side is ready\. The 42 payment tests pass\./, 'the next member reads the reply before it');
  assert.match(auditor[0], /answer this message in turn and you answer now, once\. Saying nothing is allowed/);
  tick(fixture);
  await roomTurnEnded(context, AUDITOR);
  assert.equal((await inbox(context, QA)).length, 1, 'a silent turn passes to the next member');
  tick(fixture);
  await postChat(agent(context, QA), review, { body: 'The API tests pass, as API developer says. Two checkout tests still fail on Safari.' });
  assert.match((await inbox(context, WEB))[0], /QA: The API tests pass, as API developer says/);
  tick(fixture);
  await roomTurnEnded(context, WEB);
  const round = (await readRoom(context, review)).rounds[0];
  assert.deepEqual({ mode: round.mode, done: round.done, replied: round.replied.map(item => item.unitId), silent: round.silent, readBy: round.readBy },
    { mode: 'group', done: true, replied: [API, QA], silent: [AUDITOR, WEB], readBy: 2 });
  for (const member of [API, AUDITOR, QA, WEB]) assert.equal((await inbox(context, member)).length, 1, `${member} is woken once in a round`);
});

test('without a leader a mention wakes only the named agents, one after the other', async t => {
  const { fixture, context, review } = await world(t);
  const { readRoom, roomTurnEnded } = await rooms();
  const sent = await say(context, review, '@API developer @Auditor Can it ship on Friday?', { mentions: [API, AUDITOR] });
  assert.deepEqual(woken(sent), [API]);
  tick(fixture);
  await postChat(agent(context, API), review, { body: 'The API side can.' });
  assert.equal((await inbox(context, AUDITOR)).length, 1);
  for (const other of [WEB, QA]) assert.equal((await inbox(context, other)).length, 0, `${other} only reads it`);
  tick(fixture);
  await roomTurnEnded(context, AUDITOR);
  const round = (await readRoom(context, review)).rounds[0];
  assert.deepEqual([round.mode, round.order, round.done, round.readBy], ['named', [API, AUDITOR], true, null]);
});

test('mentions name members of the room only, and only in a room', async t => {
  const { context, review, shop } = await world(t);
  await assert.rejects(postChat(context, review, { body: 'Hi', mentions: [LEAD] }), { code: 'invalid_mentions' });
  await assert.rejects(postChat(context, review, { body: 'Hi', mentions: 'root:api-dev' }), { code: 'invalid_mentions' });
  const direct = await createChat(context, { members: [API] });
  await assert.rejects(postChat(context, direct.chat.id, { body: 'Hi', mentions: [API] }), { code: 'invalid_mentions' });
  // An agent writing to the room wakes only the agent it names.
  const sent = await postChat(agent(context, LEAD), shop, { body: '@Shop developer 2 Is task 3 blocked by anything besides task 1?', mentions: [DEV2] });
  assert.deepEqual(woken(sent), [DEV2]);
});
