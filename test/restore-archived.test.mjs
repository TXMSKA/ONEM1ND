import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { world } from './history-fixture.mjs';

// P4 follow-up: an archived unit or room is brought back by a route (the Undo window is ten seconds). The archive keeps what the
// restore needs, and the restore puts it back where it still makes sense, naming what it skipped.
test('R8 puts back the rooms, the canvas group and the wires the archive took, and names what it skipped', async t => {
  const w = await world(t);
  await w.unit('builder'); await w.unit('helper');
  const room = await w.data('POST', '/groups', { title: 'Team', members: ['root:builder', 'root:helper'] }, 201);
  const gone = await w.data('POST', '/groups', { title: 'Short lived', members: ['root:builder', 'root:helper'] }, 201);
  const card = await w.data('POST', '/canvas/cards', { kind: 'note', title: 'Plan', text: 'Review.' }, 201);
  const other = await w.data('POST', '/canvas/cards', { kind: 'note', title: 'Other', text: 'Later.' }, 201);
  const wire = await w.data('POST', '/canvas/connections', { kind: 'context', from: 'agent:root:builder', to: card.ref }, 201);
  const lost = await w.data('POST', '/canvas/connections', { kind: 'context', from: 'agent:root:builder', to: other.ref }, 201);
  const frame = await w.data('POST', '/canvas/groups', { title: 'Frame', members: [card.ref, 'agent:root:builder'] }, 201);
  const wires = async () => (await w.data('GET', '/canvas/connections')).items.map(item => item.id).sort();
  const members = async id => (await w.data('GET', '/groups')).items.find(item => item.id === id)?.members;
  assert.deepEqual(await wires(), [wire.id, lost.id].sort());

  const unit = (await w.get('/units/root:builder')).json.data;
  await w.data('DELETE', '/units/root:builder', { confirmed: true, expectedRevision: unit.revision });
  assert.deepEqual(await members(room.id), ['root:helper']);
  assert.deepEqual(await wires(), []);
  // What happens to the others while it is archived: a room is removed, a card is deleted.
  const goneNow = (await w.data('GET', '/groups')).items.find(item => item.id === gone.id);
  await w.data('DELETE', `/groups/${gone.id}`, { confirmed: true, expectedRevision: goneNow.revision });
  const cardNow = (await w.data('GET', '/canvas/cards')).items.find(item => item.id === other.id);
  const layout = (await w.get('/layout')).json.data;
  await w.data('DELETE', `/canvas/cards/${other.id}`, { expectedRevision: cardNow.revision, expectedLayoutRevision: layout.revision });

  const archived = (await w.get('/units/root:builder')).json.data;
  const back = await w.data('POST', '/units/root:builder/restore', { machine: w.machine, expectedRevision: archived.revision });
  assert.equal(back.removed, false);
  assert.deepEqual(back.restored.rooms, [room.id]);
  assert.deepEqual(back.restored.connections, [wire.id]);
  assert.deepEqual(back.restored.canvasGroups, [frame.id]);
  const byId = (left, right) => left.id.localeCompare(right.id);
  assert.deepEqual(back.restored.skipped.sort(byId), [{ kind: 'room', id: gone.id, reason: 'removed' }, { kind: 'connection', id: lost.id, reason: 'endpoint_gone' }].sort(byId));
  assert.deepEqual(await members(room.id), ['root:builder', 'root:helper']);
  assert.equal((await w.chat(room.chatId)).members.includes('root:builder'), true, 'the chat of the room has it again');
  assert.deepEqual(await wires(), [wire.id]);
  assert.equal((await w.data('GET', '/canvas/groups')).items.find(item => item.id === frame.id).members.includes('agent:root:builder'), true);
  // It is back: a second restore is refused.
  assert.equal((await w.send('POST', '/units/root:builder/restore', { machine: w.machine, expectedRevision: back.revision })).json.error.code, 'invalid_body');
});

test('a room archived with DELETE /groups comes back with its chat, its parts and its members, by route', async t => {
  const w = await world(t);
  await w.unit('builder'); await w.unit('helper');
  const room = await w.data('POST', '/groups', { title: 'Team', members: ['root:builder', 'root:helper'] }, 201);
  const chat = await w.chat(room.chatId);
  await w.say(chat.id, 'one');
  const over = await w.data('POST', `/chats/${chat.id}/parts`, { machine: w.machine, expectedRevision: (await w.chat(chat.id)).revision }, 201);
  await w.say(chat.id, 'two');
  const parts = (await w.data('GET', `/chats/${chat.id}/parts`)).items;
  const listed = (await w.data('GET', '/groups')).items.find(item => item.id === room.id);
  await w.data('DELETE', `/groups/${room.id}`, { confirmed: true, expectedRevision: listed.revision });
  const archived = await w.chat(chat.id);
  assert.deepEqual([archived.archived, archived.listed], [true, false]);
  assert.equal((await w.data('GET', '/groups')).items.some(item => item.id === room.id), false);

  const body = revision => ({ machine: w.machine, expectedRevision: revision });
  const refused = async (value, status, code, as, key = true) => {
    const answer = await w.send('POST', `/groups/${room.id}/restore`, value, { as: as ?? w.token, key });
    assert.deepEqual([answer.status, answer.json.error.code], [status, code]);
  };
  await refused(body('0'.repeat(64)), 409, 'revision_conflict');
  await refused({ ...body(archived.revision), machine: 'ELSEWHERE' }, 409, 'machine_unavailable');
  await refused({ ...body(archived.revision), extra: 1 }, 400, 'unknown_field');
  await refused(body(archived.revision), 403, 'forbidden', w.core.credentials.issue({ audience: 'agent', unitId: 'root:builder', capabilities: ['read'] }).token);
  await refused(body(archived.revision), 400, 'idempotency_required', null, false);
  assert.equal((await w.send('POST', `/groups/${randomUUID()}/restore`, body(archived.revision))).json.error.code, 'group_not_found');
  assert.equal((await w.send('POST', '/groups/a%2Fb/restore', body(archived.revision))).json.error.code, 'invalid_path');

  const mark = w.fixture.events.length;
  const restored = await w.send('POST', `/groups/${room.id}/restore`, body(archived.revision));
  assert.equal(restored.status, 200, restored.raw);
  assert.deepEqual([restored.json.data.id, restored.json.data.deleted, restored.json.data.members], [room.id, false, ['root:builder', 'root:helper']]);
  assert.deepEqual(restored.json.data.restored, { members: ['root:builder', 'root:helper'], assigned: [], skipped: [] });
  assert.deepEqual(w.fixture.events.slice(mark).map(event => event.name), ['cluster.changed', 'group.changed', 'chat.changed', 'view.changed']);
  assert.equal((await w.data('GET', '/groups')).items.some(item => item.id === room.id), true);
  const back = await w.chat(chat.id);
  assert.deepEqual([back.archived, back.listed, back.partId, back.partCount], [false, true, over.part.id, 2]);
  assert.deepEqual((await w.data('GET', `/chats/${chat.id}/parts`)).items, parts);
  assert.deepEqual((await w.data('GET', `/chats/${chat.id}/messages`)).items.map(item => item.body), ['two']);
  // Not archived any more: refused.
  await refused(body(back.revision), 422, 'invalid_body');
});

test('a room restored keeps out the members archived since', async t => {
  const w = await world(t);
  await w.unit('builder'); await w.unit('helper');
  const room = await w.data('POST', '/groups', { title: 'Team', members: ['root:builder', 'root:helper'] }, 201);
  const listed = (await w.data('GET', '/groups')).items.find(item => item.id === room.id);
  await w.data('DELETE', `/groups/${room.id}`, { confirmed: true, expectedRevision: listed.revision });
  const helper = (await w.get('/units/root:helper')).json.data;
  await w.data('DELETE', '/units/root:helper', { confirmed: true, expectedRevision: helper.revision });
  const chat = await w.chat(room.chatId);
  const restored = await w.data('POST', `/groups/${room.id}/restore`, { machine: w.machine, expectedRevision: chat.revision });
  assert.deepEqual(restored.members, ['root:builder']);
  assert.deepEqual(restored.restored.skipped, [{ kind: 'member', id: 'root:helper', reason: 'archived' }]);
  assert.deepEqual((await w.chat(room.chatId)).members, ['root:builder', 'root:master']);
});
