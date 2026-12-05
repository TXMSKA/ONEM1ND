import assert from 'node:assert/strict';
import { test } from 'node:test';
import { until, wait, world } from './history-fixture.mjs';

// P4, R1: a stored change of provider, model or effort takes effect on the next message and leaves a record the transcript can
// show. The agent is the fixture adapter of history-fixture.mjs; no installed program starts. A turn is driven the way the program's
// stream drives it: `workTranscript` of the start request receives turn/started and turn/completed.
const strong = { client: 'codex', model: 'strong', effort: 'high', mode: null };
const weak = { client: 'codex', model: 'weak', effort: 'low', mode: null };
const live = items => items.filter(session => session.state !== 'stopped');
const turn = (request, method) => request.workTranscript({ method, params: { threadId: 'thread-1' } });

async function opened(t) {
  const w = await world(t, { autoStart: true });
  await w.unit();
  await w.chooseRunsIn('root:builder', strong);
  const chat = await w.directChat();
  await w.say(chat.id, 'first');
  const session = await until(async () => live(await w.sessions('root:builder'))[0], 'the first session');
  await w.settled();
  return { w, chat, session };
}

const busy = async (w, request) => {
  await turn(request, 'turn/started');
  await until(async () => live(await w.sessions('root:builder')).every(session => session.activity === 'busy') || null, 'the turn to open');
};

test('R1 is accepted during a turn, the turn ends on the old setup, and a message sent after the change waits for the turn', async t => {
  const { w, chat, session } = await opened(t);
  assert.deepEqual([session.setup.provider, session.setup.model, session.setup.effort], ['codex', 'strong', 'high']);
  assert.equal(session.changedFrom, undefined);
  assert.equal(session.openedBy, undefined);
  assert.equal(w.captured.length, 1);

  // A turn is running when the person changes the choice.
  await busy(w, w.captured[0]);
  const before = (await w.get('/units/root:builder')).json.data;
  const changed = await w.send('PATCH', '/units/root:builder/runs-in', { machine: w.machine, runsIn: weak, useAsDefault: false, expectedRevision: before.revision });
  assert.equal(changed.status, 200, changed.raw);
  assert.deepEqual(changed.json.data.runsIn, weak, 'the choice is stored at once');
  const during = live(await w.sessions('root:builder'));
  assert.deepEqual([during.length, during[0].id, during[0].setup.model, during[0].setup.effort], [1, session.id, 'strong', 'high']);

  // The person writes "next" and "then" while the turn runs: the running session gets neither.
  w.fixture.clock.now += 1000;
  const next = await w.data('POST', `/chats/${chat.id}/messages`, { body: 'next' }, 201);
  assert.deepEqual(next.notifications, [{ unitId: 'root:builder', state: 'pending' }], 'held, not given to the running session');
  w.fixture.clock.now += 1000;
  const then = await w.data('POST', `/chats/${chat.id}/messages`, { body: 'then' }, 201);
  assert.deepEqual(then.notifications, [{ unitId: 'root:builder', state: 'pending' }]);
  await wait(400);
  assert.deepEqual([w.captured.length, live(await w.sessions('root:builder')).map(item => item.id)], [1, [session.id]]);
  const inbox = (await w.inbox('root:builder')).map(item => item.body);
  assert.equal(inbox.some(body => body.startsWith('next') || body.startsWith('then')), false, 'nothing of them is in the agent\'s inbox');

  // The turn ends: the session is swapped and "next" opens the new one; "then" follows it.
  w.fixture.clock.now += 1000;
  await turn(w.captured[0], 'turn/completed');
  const second = await until(async () => live(await w.sessions('root:builder')).find(item => item.id !== session.id), 'the second session');
  assert.deepEqual([second.setup.provider, second.setup.model, second.setup.effort], ['codex', 'weak', 'low']);
  assert.deepEqual(second.changedFrom, { client: 'codex', model: 'strong', effort: 'high' });
  assert.equal(second.openedBy, next.message.id, 'the first held message opened it');
  const earlier = (await w.sessions('root:builder')).find(item => item.id === session.id);
  assert.deepEqual([earlier.state, earlier.setup.model, earlier.changedFrom, earlier.openedBy], ['stopped', 'strong', undefined, undefined], 'the old session ended with the setup it had');
  assert.equal(w.captured.length, 2, 'one new session, not one for each message');

  // The kept context is what came before the message that opens the session; that message reaches the agent as its inbox message.
  const request = w.captured[1];
  assert.deepEqual(request.retainedContext.messages, [{ role: 'user', content: 'first' }]);
  assert.equal(request.retainedContext.threadId, null, 'the earlier native conversation is not continued');
  assert.deepEqual([request.runsIn.model, request.runsIn.effort, request.openedBy, request.changedFrom.model, request.partContext], ['weak', 'low', next.message.id, 'strong', 'transcript']);
  await until(async () => (await w.inbox('root:builder')).filter(item => /^(next|then)/.test(item.body)).length === 2 || null, 'both held messages in the inbox of the new session');
  const delivered = (await w.data('GET', `/chats/${chat.id}/messages`)).items.filter(item => ['next', 'then'].includes(item.body));
  assert.deepEqual(delivered.map(item => item.delivery.state), ['delivered', 'delivered']);

  // The next message finds the choice in place and goes to the new session.
  w.fixture.clock.now += 1000;
  const later = await w.data('POST', `/chats/${chat.id}/messages`, { body: 'later' }, 201);
  assert.deepEqual(later.notifications, [{ unitId: 'root:builder', state: 'submitted' }]);
  await wait(400);
  assert.deepEqual([w.captured.length, live(await w.sessions('root:builder')).map(item => item.id)], [2, [second.id]]);
});

test('a message sent during a turn with no change pending goes to the running session as before', async t => {
  const { w, chat, session } = await opened(t);
  await busy(w, w.captured[0]);
  w.fixture.clock.now += 1000;
  const sent = await w.data('POST', `/chats/${chat.id}/messages`, { body: 'during' }, 201);
  assert.deepEqual(sent.notifications, [{ unitId: 'root:builder', state: 'submitted' }]);
  await wait(400);
  assert.deepEqual([w.captured.length, live(await w.sessions('root:builder')).map(item => item.id)], [1, [session.id]]);
});

test('a change made while the session is idle takes effect at the next message at once', async t => {
  const { w, chat, session } = await opened(t);
  await w.turn('root:builder', w.captured[0]);
  await w.chooseRunsIn('root:builder', weak);
  w.fixture.clock.now += 1000;
  const sent = await w.data('POST', `/chats/${chat.id}/messages`, { body: 'next' }, 201);
  // The session on the old choice ends first, outside the lock of the write, so the message is held a moment and then delivered.
  assert.deepEqual(sent.notifications, [{ unitId: 'root:builder', state: 'pending' }]);
  const second = await until(async () => live(await w.sessions('root:builder')).find(item => item.id !== session.id), 'the second session');
  assert.equal(second.openedBy, sent.message.id);
  await until(async () => (await w.data('GET', `/chats/${chat.id}/messages`)).items.find(item => item.body === 'next')?.delivery.state === 'delivered' || null, 'the message delivered');
  assert.deepEqual(w.captured[1].retainedContext.messages, [{ role: 'user', content: 'first' }]);
});

test('a message that finds the choice unchanged keeps the session it has', async t => {
  const { w, chat, session } = await opened(t);
  w.fixture.clock.now += 1000;
  await w.say(chat.id, 'second');
  await wait(400);
  assert.deepEqual([w.captured.length, live(await w.sessions('root:builder')).map(item => item.id)], [1, [session.id]]);
});

test('R1 refuses a stale revision, another machine and a caller that is not the desktop, and changes nothing', async t => {
  const w = await world(t);
  await w.unit();
  await w.chooseRunsIn('root:builder', strong);
  const unit = (await w.get('/units/root:builder')).json.data;
  const body = { machine: w.machine, runsIn: weak, useAsDefault: false, expectedRevision: unit.revision };
  const stale = await w.send('PATCH', '/units/root:builder/runs-in', { ...body, expectedRevision: '0'.repeat(64) });
  assert.deepEqual([stale.status, stale.json.error.code], [409, 'revision_conflict']);
  const away = await w.send('PATCH', '/units/root:builder/runs-in', { ...body, machine: 'ELSEWHERE' });
  assert.deepEqual([away.status, away.json.error.code], [409, 'machine_unavailable']);
  const agent = w.core.credentials.issue({ audience: 'agent', unitId: 'root:builder', capabilities: ['read'] });
  assert.equal((await w.send('PATCH', '/units/root:builder/runs-in', body, { as: agent.token })).status, 403);
  const after = (await w.get('/units/root:builder')).json.data;
  assert.deepEqual([after.revision, after.runsIn], [unit.revision, strong], 'a refusal stores nothing');
  assert.equal((await w.send('PATCH', '/units/root:builder/runs-in', body)).status, 200);
});
