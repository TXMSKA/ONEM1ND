import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { isUuid } from '../engine/service/identity.mjs';
import { call, until, world } from './history-fixture.mjs';

// P4: the parts of a conversation, with Start over, Restore and Undo (R2 to R6). Every answer below is read from the service.
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const zero = '0'.repeat(64);

const kinds = [
  ['direct conversation', async w => { await w.unit(); return w.directChat(); }],
  ['group conversation', async w => { await w.unit(); return w.groupChat(); }],
];

for (const [label, open] of kinds) {
  test(`${label}: a new conversation has one part and is not started`, async t => {
    const w = await world(t);
    const chat = await open(w);
    assert.equal(isUuid(chat.partId), true);
    assert.equal(chat.partCount, 1);
    assert.equal(chat.started, false);
    const parts = await w.data('GET', `/chats/${chat.id}/parts`);
    assert.deepEqual(parts, { items: [{ id: chat.partId, current: true, startedAt: parts.items[0].startedAt, endedAt: null, messageCount: 0 }] });
    assert.match(parts.items[0].startedAt, ISO);
    assert.deepEqual(Object.keys(parts.items[0]).sort(), ['current', 'endedAt', 'id', 'messageCount', 'startedAt']);
  });

  test(`${label}: R2 to R5 give the answers of the contract and keep every message in its part`, async t => {
    const w = await world(t);
    const chat = await open(w);
    const first = await w.say(chat.id, 'one');
    assert.equal((await w.chat(chat.id)).started, true, 'a message starts the conversation');
    assert.equal((await w.chat(chat.id)).partCount, 1);

    // R4: Start over closes the part and opens an empty one.
    w.fixture.clock.now += 1000;
    const over = await w.send('POST', `/chats/${chat.id}/parts`, { machine: w.machine, expectedRevision: (await w.chat(chat.id)).revision });
    assert.equal(over.status, 201, over.raw);
    assert.deepEqual(Object.keys(over.json.data).sort(), ['changeId', 'chat', 'part']);
    const { chat: started, part, changeId } = over.json.data;
    assert.equal(isUuid(changeId), true);
    assert.deepEqual([part.id === started.partId, part.current, part.endedAt, part.messageCount], [true, true, null, 0]);
    assert.notEqual(part.id, chat.partId);
    assert.equal(started.partCount, 2);
    assert.deepEqual(Object.keys(started).sort(), Object.keys(await w.chat(chat.id)).sort(), 'the chat of the answer has the shape of the chat read');
    assert.equal(started.started, true, 'the earlier part keeps the conversation started');
    assert.equal(started.lastMessage, null, 'the list shows the part the chat is in');

    // R3: without `part` the current part only; `part` names another.
    assert.deepEqual((await w.data('GET', `/chats/${chat.id}/messages`)).items, []);
    assert.deepEqual((await w.data('GET', `/chats/${chat.id}/messages?part=${chat.partId}`)).items.map(item => item.body), ['one']);
    const unknown = await w.send('GET', `/chats/${chat.id}/messages?part=${randomUUID()}`, undefined, { key: false });
    assert.deepEqual([unknown.status, unknown.json.error.code], [404, 'part_not_found']);
    assert.equal((await w.send('GET', `/chats/${chat.id}/messages?part=nope`, undefined, { key: false })).json.error.code, 'part_not_found');

    w.fixture.clock.now += 1000;
    const second = await w.say(chat.id, 'two');
    assert.deepEqual((await w.data('GET', `/chats/${chat.id}/messages`)).items.map(item => item.body), ['two']);
    assert.deepEqual((await w.data('GET', `/chats/${chat.id}/messages?part=${chat.partId}`)).items.map(item => item.body), ['one']);
    assert.equal((await w.data('GET', `/chats/${chat.id}/messages`)).items[0].partId, part.id);
    assert.notEqual(first.id, second.id);

    // R2: the current part first, then the newest.
    const listed = await w.data('GET', `/chats/${chat.id}/parts`);
    assert.deepEqual(listed.items.map(item => [item.id, item.current, item.messageCount]), [[part.id, true, 1], [chat.partId, false, 1]]);
    assert.match(listed.items[1].endedAt, ISO);
    assert.equal(listed.items[0].endedAt, null);

    // R5: Restore makes the named part current; the one that was current is an earlier part.
    w.fixture.clock.now += 1000;
    const restored = await w.send('POST', `/chats/${chat.id}/parts/${chat.partId}/restore`, { machine: w.machine, expectedRevision: (await w.chat(chat.id)).revision });
    assert.equal(restored.status, 200, restored.raw);
    assert.deepEqual(Object.keys(restored.json.data).sort(), ['changeId', 'chat', 'part']);
    assert.deepEqual([restored.json.data.part.id, restored.json.data.part.current, restored.json.data.part.endedAt, restored.json.data.part.messageCount], [chat.partId, true, null, 1]);
    assert.deepEqual([restored.json.data.chat.partId, restored.json.data.chat.partCount], [chat.partId, 2]);
    assert.deepEqual((await w.data('GET', `/chats/${chat.id}/messages`)).items.map(item => item.body), ['one']);
    assert.deepEqual((await w.data('GET', `/chats/${chat.id}/parts`)).items.map(item => [item.id, item.current]), [[chat.partId, true], [part.id, false]]);
    // A message written now belongs to the restored part.
    await w.say(chat.id, 'three');
    assert.deepEqual((await w.data('GET', `/chats/${chat.id}/messages`)).items.map(item => item.body).sort(), ['one', 'three']);
    assert.deepEqual((await w.data('GET', `/chats/${chat.id}/messages?part=${part.id}`)).items.map(item => item.body), ['two']);

    // An empty part is dropped when the chat leaves it: Start over, then Restore.
    w.fixture.clock.now += 1000;
    const empty = await w.data('POST', `/chats/${chat.id}/parts`, { machine: w.machine, expectedRevision: (await w.chat(chat.id)).revision }, 201);
    assert.equal((await w.chat(chat.id)).partCount, 3);
    w.fixture.clock.now += 1000;
    const back = await w.data('POST', `/chats/${chat.id}/parts/${part.id}/restore`, { machine: w.machine, expectedRevision: (await w.chat(chat.id)).revision });
    assert.equal(back.chat.partCount, 2, 'the empty part is not kept');
    assert.equal((await w.data('GET', `/chats/${chat.id}/parts`)).items.some(item => item.id === empty.part.id), false);
    assert.equal((await w.send('GET', `/chats/${chat.id}/messages?part=${empty.part.id}`, undefined, { key: false })).json.error.code, 'part_not_found');

    // The named part that is already current.
    const current = await w.send('POST', `/chats/${chat.id}/parts/${part.id}/restore`, { machine: w.machine, expectedRevision: (await w.chat(chat.id)).revision });
    assert.deepEqual([current.status, current.json.error.code], [422, 'invalid_body']);
  });

  test(`${label}: R4 and R5 refuse a wrong revision, another machine, a running session and the callers that are not the desktop`, async t => {
    const w = await world(t);
    const chat = await open(w);
    await w.say(chat.id, 'one');
    const other = (await w.data('POST', `/chats/${chat.id}/parts`, { machine: w.machine, expectedRevision: (await w.chat(chat.id)).revision }, 201)).part;
    const routes = async () => {
      const revision = (await w.chat(chat.id)).revision;
      return [['start over', `/chats/${chat.id}/parts`], ['restore', `/chats/${chat.id}/parts/${chat.partId}/restore`]].map(([name, target]) => ({ name, target, revision }));
    };
    for (const { name, target, revision } of await routes()) {
      const stale = await w.send('POST', target, { machine: w.machine, expectedRevision: zero });
      // The service raises currentRevision (store.mjs checkRevision); the HTTP error keeps public details only, so it does not arrive.
      assert.deepEqual([name, stale.status, stale.json.error.code], [name, 409, 'revision_conflict']);
      const away = await w.send('POST', target, { machine: 'ELSEWHERE', expectedRevision: revision });
      assert.deepEqual([name, away.status, away.json.error.code], [name, 409, 'machine_unavailable']);
      const unknownKey = await w.send('POST', target, { machine: w.machine, expectedRevision: revision, extra: 1 });
      assert.deepEqual([name, unknownKey.status, unknownKey.json.error.code], [name, 400, 'unknown_field']);
      const noKey = await w.send('POST', target, { machine: w.machine, expectedRevision: revision }, { key: false });
      assert.deepEqual([name, noKey.status, noKey.json.error.code], [name, 400, 'idempotency_required']);
      const agent = w.core.credentials.issue({ audience: 'agent', unitId: 'root:builder', capabilities: ['read'] });
      const refused = await w.send('POST', target, { machine: w.machine, expectedRevision: revision }, { as: agent.token });
      assert.deepEqual([name, refused.status, refused.json.error.code], [name, 403, 'forbidden']);
    }
    const missing = await w.send('POST', `/chats/${randomUUID()}/parts`, { machine: w.machine, expectedRevision: zero });
    assert.deepEqual([missing.status, missing.json.error.code], [404, 'chat_not_found']);
    const noPart = await w.send('POST', `/chats/${chat.id}/parts/${randomUUID()}/restore`, { machine: w.machine, expectedRevision: (await w.chat(chat.id)).revision });
    assert.deepEqual([noPart.status, noPart.json.error.code], [404, 'part_not_found']);
    const badPath = await w.send('POST', '/chats/a%2Fb/parts', { machine: w.machine, expectedRevision: zero });
    assert.deepEqual([badPath.status, badPath.json.error.code], [422, 'invalid_path']);

    // A session of a member that is inside a turn.
    const sessionId = randomUUID();
    const { writeFile, mkdir } = await import('node:fs/promises');
    const { join } = await import('node:path');
    await mkdir(join(w.mind, 'user', 'relay', 'sessions'), { recursive: true });
    const record = { kind: 'registration', registrationId: randomUUID(), sessionId, unitId: 'root:builder', machine: w.machine, client: 'codex', nativeSessionId: 'native',
      registeredAt: new Date(w.fixture.clock.now).toISOString(), activity: 'busy', activityObservedAt: new Date(w.fixture.clock.now).toISOString(), runMode: 'chat', launchKind: 'cli' };
    const file = join(w.mind, 'user', 'relay', 'sessions', `${record.registrationId}.json`);
    await writeFile(file, `${JSON.stringify(record)}\n`);
    for (const { name, target, revision } of await routes()) {
      const busy = await w.send('POST', target, { machine: w.machine, expectedRevision: revision });
      assert.deepEqual([name, busy.status, busy.json.error.code], [name, 409, 'session_running']);
    }
    assert.equal((await w.chat(chat.id)).partId, other.id, 'a refusal changes nothing');
    // Once the turn is over the same call is accepted.
    await writeFile(file, `${JSON.stringify({ ...record, activity: 'idle' })}\n`);
    const done = await w.send('POST', `/chats/${chat.id}/parts/${chat.partId}/restore`, { machine: w.machine, expectedRevision: (await w.chat(chat.id)).revision });
    assert.equal(done.status, 200, done.raw);
  });

  test(`${label}: R6 Undo brings back the state before Start over and before Restore, and a second Undo is a conflict`, async t => {
    const w = await world(t);
    const chat = await open(w);
    await w.say(chat.id, 'one');
    const before = await w.chat(chat.id);
    const over = await w.data('POST', `/chats/${chat.id}/parts`, { machine: w.machine, expectedRevision: before.revision }, 201);
    const undone = await w.send('POST', `/changes/${over.changeId}/undo`, {});
    assert.equal(undone.status, 200, undone.raw);
    assert.deepEqual(Object.keys(undone.json.data).sort(), ['changeId', 'resourceIds', 'undoOf']);
    assert.equal(undone.json.data.undoOf, over.changeId);
    const after = await w.chat(chat.id);
    assert.deepEqual([after.partId, after.partCount, after.revision], [before.partId, 1, before.revision]);
    assert.deepEqual((await w.data('GET', `/chats/${chat.id}/messages`)).items.map(item => item.body), ['one']);
    const again = await w.send('POST', `/changes/${over.changeId}/undo`, {});
    assert.deepEqual([again.status, again.json.error.code], [409, 'undo_conflict']);

    // After Restore.
    const next = await w.data('POST', `/chats/${chat.id}/parts`, { machine: w.machine, expectedRevision: (await w.chat(chat.id)).revision }, 201);
    await w.say(chat.id, 'two');
    const between = await w.chat(chat.id);
    const restored = await w.data('POST', `/chats/${chat.id}/parts/${before.partId}/restore`, { machine: w.machine, expectedRevision: between.revision });
    assert.equal((await w.chat(chat.id)).partId, before.partId);
    assert.equal((await w.send('POST', `/changes/${restored.changeId}/undo`, {})).status, 200);
    const back = await w.chat(chat.id);
    assert.deepEqual([back.partId, back.partCount, back.revision], [next.part.id, 2, between.revision]);
    assert.deepEqual((await w.data('GET', `/chats/${chat.id}/messages`)).items.map(item => item.body), ['two']);
    assert.equal((await w.send('POST', `/changes/${restored.changeId}/undo`, {})).json.error.code, 'undo_conflict');
    assert.equal((await w.send('POST', `/changes/${randomUUID()}/undo`, {})).json.error.code, 'change_not_found');
    const agent = w.core.credentials.issue({ audience: 'agent', unitId: 'root:builder', capabilities: ['read'] });
    assert.deepEqual([(await w.send('POST', `/changes/${over.changeId}/undo`, {}, { as: agent.token })).status], [403]);
  });
}

test('the events of a change of part are chat.changed and view.changed', async t => {
  const w = await world(t);
  await w.unit();
  const chat = await w.directChat();
  const mark = w.fixture.events.length;
  await w.data('POST', `/chats/${chat.id}/parts`, { machine: w.machine, expectedRevision: chat.revision }, 201);
  const names = w.fixture.events.slice(mark).map(event => [event.name, event.data?.collections ?? null]);
  assert.deepEqual(names, [['chat.changed', null], ['view.changed', ['chats']]]);
});

test('R2 and R3 are read only and refuse what is not theirs', async t => {
  const w = await world(t);
  await w.unit();
  const chat = await w.directChat();
  assert.equal((await w.send('GET', `/chats/${randomUUID()}/parts`, undefined, { key: false })).json.error.code, 'chat_not_found');
  assert.equal((await w.send('GET', `/chats/${chat.id}/parts?x=1`, undefined, { key: false })).status, 400);
  assert.equal((await w.send('GET', `/chats/${randomUUID()}/messages?part=${chat.partId}`, undefined, { key: false })).json.error.code, 'chat_not_found');
  const phone = w.core.credentials.issue({ audience: 'phone' });
  assert.equal((await call(w.port, 'GET', `/api/v1/chats/${chat.id}/parts`, { token: phone.token })).status, 403);
});

test('R4 and R5 end the idle session; the next start is fresh after Start over and carries the restored part after Restore', async t => {
  const w = await world(t, { autoStart: true });
  await w.unit();
  await w.chooseRunsIn('root:builder');
  const chat = await w.directChat();
  const live = async () => (await w.sessions('root:builder')).filter(session => session.state !== 'stopped');
  const next = async (text, count) => {
    w.fixture.clock.now += 1000;
    await w.say(chat.id, text);
    await until(async () => w.captured.length === count && (await live()).length === 1 || null, `the start for ${text}`);
    await w.settled();
    await w.turn('root:builder', w.captured.at(-1));
  };
  await next('one', 1);
  assert.deepEqual([w.captured[0].partId, w.captured[0].retainedContext], [undefined, null], 'a chat that never had a Start over starts as it always did');

  // Start over: the idle session ends, and the next message opens a session that knows nothing of the earlier part.
  const over = await w.data('POST', `/chats/${chat.id}/parts`, { machine: w.machine, expectedRevision: (await w.chat(chat.id)).revision }, 201);
  assert.equal((await live()).length, 0, 'the idle session ended');
  await next('two', 2);
  const second = w.captured[1];
  assert.deepEqual([second.partChat, second.partId, second.partContext], [chat.id, over.part.id, 'earlier']);
  assert.equal(second.retainedContext, null, 'nothing of the earlier part, and the message that opens the session reaches it as its inbox message');

  // Restore: the idle session ends, and the next start gets the restored part as context.
  const back = await w.data('POST', `/chats/${chat.id}/parts/${chat.partId}/restore`, { machine: w.machine, expectedRevision: (await w.chat(chat.id)).revision });
  assert.equal((await live()).length, 0);
  await next('three', 3);
  const third = w.captured[2];
  assert.deepEqual([third.partId, third.retainedContext.threadId], [back.part.id, null]);
  assert.deepEqual(third.retainedContext.messages.map(message => message.content), ['one'], 'what the restored part holds before the message that opens the session');
});

test('the same direct chat asked for at once is made once: one call makes it, the others find it', async t => {
  const w = await world(t);
  for (const name of ['one', 'two', 'three']) {
    await w.unit(name);
    const answers = await Promise.all([1, 2, 3, 4].map(() => w.send('POST', '/chats', { members: [`root:${name}`] })));
    assert.deepEqual(answers.map(answer => answer.status).sort(), [200, 200, 200, 201], answers.map(answer => answer.raw).join('\n'));
    assert.equal(new Set(answers.map(answer => answer.json.data.id)).size, 1);
  }
});
