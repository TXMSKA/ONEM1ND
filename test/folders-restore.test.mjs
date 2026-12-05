import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { until, world } from './history-fixture.mjs';

// P4, R7 and R8: the folders of a conversation, and bringing an archived conversation back to the chat list.
const strong = { client: 'codex', model: 'strong', effort: 'high', mode: null };
const live = items => items.filter(session => session.state !== 'stopped');
const folderPair = async w => {
  const first = path.join(w.fixture.root, 'plants'), second = path.join(w.fixture.root, 'notes');
  await mkdir(first, { recursive: true }); await mkdir(second, { recursive: true });
  return [await realpath(first), await realpath(second)];
};

test('R7: a conversation is created with folders, and a bad list is refused', async t => {
  const w = await world(t);
  const [first, second] = await folderPair(w);
  const post = body => w.send('POST', '/conversations', body);
  assert.equal((await post({ templateId: 'overseer', agentChoice: strong })).status, 201);
  const refused = async (folders, what) => {
    const answer = await post({ templateId: 'helper', agentChoice: strong, folders });
    assert.deepEqual([what, answer.status, answer.json.error.code], [what, 422, 'invalid_body']);
  };
  await refused([], 'an empty list');
  await refused('C:\\plants', 'not a list');
  await refused(['plants'], 'a relative path');
  await refused([path.join(w.fixture.root, 'absent')], 'a path that does not exist');
  await refused([first, first], 'a folder named twice');
  const created = await post({ templateId: 'helper', agentChoice: strong, folders: [first, second] });
  assert.equal(created.status, 201, created.raw);
  assert.deepEqual(created.json.data.folders, [first, second]);
  const unit = (await w.get(`/units/${created.json.data.unitId}`)).json.data;
  assert.deepEqual(unit.folders, [first, second], 'the first is the working folder');
  // A conversation made without folders has none, and reads as it did.
  const plain = await post({ templateId: 'helper', agentChoice: strong });
  assert.equal(plain.json.data.folders, undefined);
  assert.deepEqual((await w.get(`/units/${plain.json.data.unitId}`)).json.data.folders, []);
});

test('R7: PATCH folders stores the list, and refuses a stale revision, another machine, a bad list and a caller that is not the desktop', async t => {
  const w = await world(t);
  await w.unit();
  const [first, second] = await folderPair(w);
  const unit = (await w.get('/units/root:builder')).json.data;
  assert.deepEqual(unit.folders, []);
  const body = { folders: [first, second], machine: w.machine, expectedRevision: unit.revision };
  const patch = (value, as) => w.send('PATCH', '/units/root:builder/folders', value, as ? { as } : {});
  const stale = await patch({ ...body, expectedRevision: '0'.repeat(64) });
  assert.deepEqual([stale.status, stale.json.error.code], [409, 'revision_conflict']);
  const away = await patch({ ...body, machine: 'ELSEWHERE' });
  assert.deepEqual([away.status, away.json.error.code], [409, 'machine_unavailable']);
  for (const folders of [[], ['plants'], [path.join(w.fixture.root, 'absent')], 'x', [first, first]]) {
    const bad = await patch({ ...body, folders });
    assert.deepEqual([bad.status, bad.json.error.code], [422, 'invalid_body']);
  }
  assert.equal((await patch({ ...body, extra: 1 })).json.error.code, 'unknown_field');
  assert.equal((await w.send('PATCH', '/units/root:ghost/folders', body)).json.error.code, 'unit_not_found');
  const agent = w.core.credentials.issue({ audience: 'agent', unitId: 'root:builder', capabilities: ['read'] });
  assert.equal((await patch(body, agent.token)).status, 403);
  assert.deepEqual((await w.get('/units/root:builder')).json.data.folders, [], 'a refusal stores nothing');
  const done = await patch(body);
  assert.equal(done.status, 200, done.raw);
  assert.deepEqual(done.json.data.folders, [first, second]);
  assert.equal(done.json.data.id, 'root:builder');
  assert.notEqual(done.json.data.revision, unit.revision);
});

test('R7: the start request names every folder, the session works in the first, and a change reaches the next message', async t => {
  const w = await world(t, { autoStart: true });
  const [first, second] = await folderPair(w);
  await w.unit();
  await w.chooseRunsIn('root:builder', strong);
  const folders = async list => w.data('PATCH', '/units/root:builder/folders', { folders: list, machine: w.machine, expectedRevision: (await w.get('/units/root:builder')).json.data.revision });
  await folders([first, second]);
  const chat = await w.directChat();
  await w.say(chat.id, 'first');
  const opened = await until(async () => live(await w.sessions('root:builder'))[0], 'the first session');
  await w.settled();
  const request = w.captured[0];
  assert.deepEqual(request.folders, [first, second]);
  assert.equal(path.resolve(request.cwd).toLowerCase(), first.toLowerCase(), 'it works in the first folder');
  assert.deepEqual(request.launchScope.writeRoots.map(root => root.realPath.toLowerCase()), [first, second].map(folder => folder.toLowerCase()), 'it may write the others');
  assert.deepEqual(opened.setup.worksIn.folders, [first, second]);

  // A folder changed while the session is open reaches the next message, as a change of model does.
  await w.turn('root:builder', w.captured[0]);
  await folders([second]);
  w.fixture.clock.now += 1000;
  const next = await w.say(chat.id, 'second');
  const reopened = await until(async () => live(await w.sessions('root:builder')).find(session => session.id !== opened.id), 'the second session');
  assert.deepEqual(reopened.setup.worksIn.folders, [second]);
  assert.equal(reopened.openedBy, next.id);
  assert.deepEqual(w.captured[1].folders, [second]);
});

test('R8: a conversation that was archived comes back to the chat list with its chat and parts as they were', async t => {
  const w = await world(t);
  await w.unit();
  const chat = await w.directChat();
  await w.say(chat.id, 'one');
  const over = await w.data('POST', `/chats/${chat.id}/parts`, { machine: w.machine, expectedRevision: (await w.chat(chat.id)).revision }, 201);
  await w.say(chat.id, 'two');
  const parts = (await w.data('GET', `/chats/${chat.id}/parts`)).items;
  const unit = (await w.get('/units/root:builder')).json.data;

  // Not archived: refused.
  const body = revision => ({ machine: w.machine, expectedRevision: revision });
  const notArchived = await w.send('POST', '/units/root:builder/restore', body(unit.revision));
  assert.deepEqual([notArchived.status, notArchived.json.error.code], [422, 'invalid_body']);
  assert.equal((await w.send('POST', '/units/root:ghost/restore', body(unit.revision))).json.error.code, 'unit_not_found');

  const removed = await w.data('DELETE', '/units/root:builder', { confirmed: true, expectedRevision: unit.revision });
  assert.equal(typeof removed.changeId, 'string');
  const archived = (await w.get('/units/root:builder')).json.data;
  assert.equal(archived.removed, true);
  assert.equal((await w.chat(chat.id)).archived, true);

  const stale = await w.send('POST', '/units/root:builder/restore', body('0'.repeat(64)));
  assert.deepEqual([stale.status, stale.json.error.code], [409, 'revision_conflict']);
  const away = await w.send('POST', '/units/root:builder/restore', { ...body(archived.revision), machine: 'ELSEWHERE' });
  assert.deepEqual([away.status, away.json.error.code], [409, 'machine_unavailable']);
  assert.equal((await w.send('POST', '/units/root:builder/restore', { ...body(archived.revision), extra: 1 })).json.error.code, 'unknown_field');
  const agent = w.core.credentials.issue({ audience: 'agent', unitId: 'root:builder', capabilities: ['read'] });
  assert.equal((await w.send('POST', '/units/root:builder/restore', body(archived.revision), { as: agent.token })).status, 403);
  assert.equal((await w.get('/units/root:builder')).json.data.removed, true, 'a refusal restores nothing');

  const mark = w.fixture.events.length;
  const restored = await w.send('POST', '/units/root:builder/restore', body(archived.revision));
  assert.equal(restored.status, 200, restored.raw);
  assert.equal(restored.json.data.id, 'root:builder');
  assert.equal(restored.json.data.removed, false);
  assert.deepEqual(w.fixture.events.slice(mark).map(event => event.name), ['unit.changed', 'chat.changed', 'view.changed']);
  const back = await w.chat(chat.id);
  assert.deepEqual([back.archived, back.listed, back.partId, back.partCount, back.started], [false, true, over.part.id, 2, true]);
  assert.deepEqual((await w.data('GET', `/chats/${chat.id}/parts`)).items, parts);
  assert.deepEqual((await w.data('GET', `/chats/${chat.id}/messages`)).items.map(item => item.body), ['two']);
  assert.equal((await w.data('GET', '/chats')).items.some(item => item.id === chat.id), true, 'it is in the chat list again');
  // Restoring twice: it is no longer archived.
  const again = await w.send('POST', '/units/root:builder/restore', body(restored.json.data.revision));
  assert.deepEqual([again.status, again.json.error.code], [422, 'invalid_body']);
  void randomUUID;
});
