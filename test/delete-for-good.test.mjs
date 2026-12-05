import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { planRevision } from '../engine/service/plans.mjs';
import { until, world } from './history-fixture.mjs';

// P4, second follow-up (4): Delete for good. A conversation or a room leaves the M1ND folder, with its chats, messages, parts,
// receipts and the records that only they point to. There is no Undo, and the answer says so.
// Every file and every folder under `directory`, with the folders marked.
async function walk(directory, found = []) {
  for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
    const file = path.join(directory, entry.name);
    found.push(file);
    if (entry.isDirectory()) await walk(file, found);
  }
  return found;
}

// Everything in the M1ND folder and in this computer's local folders (the sync queue apart: the deletions in it still have to travel)
// whose name or content names one of `needles`, folders included.
async function traces(w, needles) {
  const found = [];
  for (const [root, skip] of [[w.mind, null], [w.fixture.paths.localDirectory, 'staging']]) {
    for (const file of await walk(root)) {
      const relative = path.relative(root, file);
      if (skip && (relative === skip || relative.startsWith(skip + path.sep))) continue;
      const text = await readFile(file, 'utf8').catch(() => '');
      if (needles.some(needle => file.includes(needle) || text.includes(needle))) found.push(relative);
    }
  }
  return found;
}

const refusal = async (w, method, target, body, status, code, options) => {
  const answer = await w.send(method, target, body, options);
  assert.deepEqual([answer.status, answer.json?.error?.code], [status, code], answer.raw);
};

test('a conversation is deleted for good: its chat, messages, parts, inbox, wires and place leave the M1ND, and there is no Undo', async t => {
  const w = await world(t);
  await w.unit('builder'); await w.unit('helper');
  const chat = await w.directChat('root:builder');
  await w.say(chat.id, 'one');
  await w.data('POST', `/chats/${chat.id}/parts`, { machine: w.machine, expectedRevision: (await w.chat(chat.id)).revision }, 201);
  w.fixture.clock.now += 1000;
  await w.say(chat.id, 'two');
  const room = await w.data('POST', '/groups', { title: 'Team', members: ['root:builder', 'root:helper'] }, 201);
  const card = await w.data('POST', '/canvas/cards', { kind: 'note', title: 'Plan', text: 'Review.' }, 201);
  await w.data('POST', '/canvas/connections', { kind: 'context', from: 'agent:root:builder', to: card.ref }, 201);
  const frame = await w.data('POST', '/canvas/groups', { title: 'Frame', members: [card.ref, 'agent:root:builder'] }, 201);
  assert.ok((await traces(w, [chat.id, 'root:builder'])).length > 5, 'the conversation is on disk before');

  const unit = (await w.get('/units/root:builder')).json.data;
  const target = '/units/root:builder/permanent', body = { confirmed: true, expectedRevision: unit.revision };
  await refusal(w, 'DELETE', target, { ...body, confirmed: false }, 422, 'confirmation_required');
  await refusal(w, 'DELETE', target, { confirmed: true }, 422, 'invalid_body');
  await refusal(w, 'DELETE', target, { ...body, expectedRevision: '0'.repeat(64) }, 409, 'revision_conflict');
  await refusal(w, 'DELETE', target, { ...body, machine: 'ELSEWHERE' }, 409, 'machine_unavailable');
  await refusal(w, 'DELETE', target, { ...body, extra: 1 }, 400, 'unknown_field');
  await refusal(w, 'DELETE', target, body, 400, 'idempotency_required', { key: false });
  await refusal(w, 'DELETE', target, body, 403, 'forbidden', { as: w.core.credentials.issue({ audience: 'agent', unitId: 'root:builder', capabilities: ['read'] }).token });
  await refusal(w, 'DELETE', '/units/root:ghost/permanent', body, 404, 'unit_not_found');
  await refusal(w, 'DELETE', '/units/root:master/permanent', body, 422, 'invalid_unit');
  assert.equal((await w.get('/units/root:builder')).json.data.revision, unit.revision, 'a refusal deletes nothing');

  // A session that is not stopped.
  const registration = { kind: 'registration', registrationId: randomUUID(), sessionId: randomUUID(), unitId: 'root:builder', machine: w.machine, client: 'codex', nativeSessionId: 'native',
    registeredAt: new Date(w.fixture.clock.now).toISOString(), activity: 'idle', activityObservedAt: new Date(w.fixture.clock.now).toISOString(), runMode: 'chat', launchKind: 'cli' };
  await mkdir(path.join(w.mind, 'user', 'relay', 'sessions'), { recursive: true });
  const registered = path.join(w.mind, 'user', 'relay', 'sessions', `${registration.registrationId}.json`);
  await writeFile(registered, `${JSON.stringify(registration)}\n`);
  await refusal(w, 'DELETE', target, body, 409, 'session_running');
  await writeFile(registered, `${JSON.stringify({ ...registration, activity: 'idle' })}\n`);
  const status = path.join(w.mind, 'user', 'relay', 'session-status', registration.sessionId);
  await mkdir(status, { recursive: true });
  await writeFile(path.join(status, `${randomUUID()}.json`), JSON.stringify({ format: 'hivem1nd-session-status-v1', sessionId: registration.sessionId, state: 'stopped', machine: w.machine, at: registration.registeredAt, reason: 'native-acknowledged' }));

  const mark = w.fixture.events.length;
  const done = await w.send('DELETE', target, body);
  assert.equal(done.status, 200, done.raw);
  assert.deepEqual([done.json.data.unitId, done.json.data.deleted, done.json.data.undoable], ['root:builder', true, false]);
  assert.deepEqual(done.json.data.removed.chats, [chat.id]);
  assert.ok(done.json.data.removed.files >= 8);
  const names = w.fixture.events.slice(mark).map(event => event.name);
  assert.deepEqual(['unit.changed', 'chat.changed', 'view.changed'].filter(name => !names.includes(name)), []);

  // Nothing of it is left in the M1ND folder: no file named for it, none that mentions it.
  // Nothing of the conversation itself is left. What still says "root:builder" is the record of the creation of the room and of the
  // canvas frame it was in, on this computer (their receipts and finished transactions): they belong to the room and the frame.
  assert.deepEqual(await traces(w, [chat.id, registration.sessionId]), []);
  const aboutOthers = async file => { const text = await readFile(path.join(w.fixture.paths.localDirectory, file), 'utf8').catch(() => ''); return text.includes(room.id) || text.includes(frame.id); };
  for (const file of await traces(w, ['root:builder'])) {
    assert.ok((file.startsWith('receipts' + path.sep) || file.startsWith('transactions' + path.sep)) && await aboutOthers(file), 'left: ' + file);
  }
  assert.equal((await w.send('GET', '/units/root:builder', undefined, { key: false })).status, 404);
  assert.equal((await w.send('GET', `/chats/${chat.id}`, undefined, { key: false })).status, 404);
  assert.equal((await w.send('GET', `/chats/${chat.id}/messages`, undefined, { key: false })).json?.data?.items?.length ?? 0, 0);
  assert.deepEqual((await w.data('GET', '/groups')).items.find(item => item.id === room.id).members, ['root:helper']);
  assert.deepEqual((await w.data('GET', '/canvas/connections')).items, []);
  // There is nothing to undo or restore.
  await refusal(w, 'POST', '/units/root:builder/restore', { machine: w.machine, expectedRevision: unit.revision }, 404, 'unit_not_found');
  await refusal(w, 'DELETE', target, body, 404, 'unit_not_found');
  // The other conversation is as it was.
  assert.equal((await w.get('/units/root:helper')).status, 200);
});

test('an archived conversation can be deleted for good, and a unit that leads others cannot', async t => {
  const w = await world(t);
  await w.unit('builder'); await w.unit('helper');
  const chat = await w.directChat('root:builder');
  await w.say(chat.id, 'one');
  const unit = (await w.get('/units/root:builder')).json.data;
  await w.data('DELETE', '/units/root:builder', { confirmed: true, expectedRevision: unit.revision });
  const archived = (await w.get('/units/root:builder')).json.data;
  assert.equal(archived.removed, true);
  const done = await w.data('DELETE', '/units/root:builder/permanent', { confirmed: true, expectedRevision: archived.revision });
  assert.equal(done.undoable, false);
  assert.deepEqual(await traces(w, [chat.id, 'root:builder']), []);

  const lead = (await w.get('/units/root:helper')).json.data;
  await w.unit('worker');
  const worker = (await w.get('/units/root:worker')).json.data;
  await w.data('PUT', '/units/root:worker/lead', { leadId: 'root:helper', confirmed: true, expectedRevision: worker.revision });
  await refusal(w, 'DELETE', '/units/root:helper/permanent', { confirmed: true, expectedRevision: (await w.get('/units/root:helper')).json.data.revision }, 409, 'unit_has_reports');
  void lead;
});

test('a room is deleted for good with its chat, messages and parts, and the units that worked in it lose nothing else', async t => {
  const w = await world(t);
  await w.unit('builder'); await w.unit('helper');
  const room = await w.data('POST', '/groups', { title: 'Team', members: ['root:builder', 'root:helper'] }, 201);
  const chat = await w.chat(room.chatId);
  await w.say(chat.id, 'one');
  await w.data('POST', `/chats/${chat.id}/parts`, { machine: w.machine, expectedRevision: (await w.chat(chat.id)).revision }, 201);
  w.fixture.clock.now += 1000;
  await w.say(chat.id, 'two');
  const target = `/groups/${room.id}/permanent`, body = revision => ({ confirmed: true, expectedRevision: revision });
  const revision = (await w.chat(chat.id)).revision;
  await refusal(w, 'DELETE', target, { ...body(revision), confirmed: false }, 422, 'confirmation_required');
  await refusal(w, 'DELETE', target, body('0'.repeat(64)), 409, 'revision_conflict');
  await refusal(w, 'DELETE', target, { ...body(revision), machine: 'ELSEWHERE' }, 409, 'machine_unavailable');
  await refusal(w, 'DELETE', target, { ...body(revision), extra: 1 }, 400, 'unknown_field');
  await refusal(w, 'DELETE', target, body(revision), 403, 'forbidden', { as: w.core.credentials.issue({ audience: 'agent', unitId: 'root:builder', capabilities: ['read'] }).token });
  await refusal(w, 'DELETE', `/groups/${randomUUID()}/permanent`, body(revision), 404, 'group_not_found');
  // A member inside a turn.
  const registration = { kind: 'registration', registrationId: randomUUID(), sessionId: randomUUID(), unitId: 'root:builder', machine: w.machine, client: 'codex', nativeSessionId: 'native',
    registeredAt: new Date(w.fixture.clock.now).toISOString(), activity: 'busy', activityObservedAt: new Date(w.fixture.clock.now).toISOString(), runMode: 'chat', launchKind: 'cli' };
  await mkdir(path.join(w.mind, 'user', 'relay', 'sessions'), { recursive: true });
  const registered = path.join(w.mind, 'user', 'relay', 'sessions', `${registration.registrationId}.json`);
  await writeFile(registered, `${JSON.stringify(registration)}\n`);
  await refusal(w, 'DELETE', target, body(revision), 409, 'session_running');
  await writeFile(registered, `${JSON.stringify({ ...registration, activity: 'idle' })}\n`);

  const done = await w.send('DELETE', target, body(revision));
  assert.equal(done.status, 200, done.raw);
  assert.deepEqual([done.json.data.groupId, done.json.data.deleted, done.json.data.undoable], [room.id, true, false]);
  assert.deepEqual(await traces(w, [chat.id]), []);
  assert.equal((await w.data('GET', '/groups')).items.some(item => item.id === room.id), false);
  assert.equal((await w.send('GET', `/chats/${chat.id}`, undefined, { key: false })).status, 404);
  assert.equal((await w.get('/units/root:builder')).status, 200, 'its members stay');
  await refusal(w, 'DELETE', target, body(revision), 404, 'group_not_found');
  await refusal(w, 'POST', `/groups/${room.id}/restore`, { machine: w.machine, expectedRevision: revision }, 404, 'group_not_found');
});

// What the scan below allows to stay, and why: the record or message belongs to someone else and only mentions the deleted id.
//   - the task of a plan that a client program also takes part in, and that plan and its run;
//   - another chat's message that quotes the unit, and the other unit's inbox copy of it;
//   - the receipt and the finished transaction of that other message, on this computer.
// Everything else (every record of the unit, its chats, its sessions, its requests, its solo plan and run, the receipt and journals of
// the delete itself) must be gone, files and folders.
test('a conversation that ran leaves nothing behind but what is someone else\'s, in the M1ND and on this computer', async t => {
  const w = await world(t, { autoStart: true });
  await w.unit('builder'); await w.unit('helper');
  await w.chooseRunsIn('root:builder');
  const chat = await w.directChat('root:builder');
  await w.say(chat.id, 'first');
  const session = await until(async () => (await w.sessions('root:builder')).find(item => item.state !== 'stopped'), 'the session');
  await w.settled();
  await w.turn('root:builder', w.captured[0]);
  const requestId = (await w.journals()).find(item => item.sessionId === session.id).requestId;

  // Someone else's: a room with the helper, and a message there that quotes the unit.
  const room = await w.data('POST', '/groups', { title: 'Team', members: ['root:helper'] }, 201);
  const quoted = await w.say(room.chatId, 'ask root:builder about it');

  // Tasks and plans: a plan of this unit alone (its task, its run), a plan that a client program also takes part in (its task, its run),
  // and a task of the helper.
  const task = (digits, to, extra = []) => ['id: ' + digits, 'task-id: root:' + digits, 'title: Task ' + digits, 'status: open', 'from: master', 'from-id: root:master', 'to: ' + to, 'to-id: root:' + to, 'date: 2026-10-10', ...extra, '', '## Request', 'Do it.', ''].join('\n');
  const record = (fields) => planRevision(fields);
  const unitAssignment = { kind: 'unit', unitId: 'root:builder' };
  const solo = record({ format: 'hivem1nd-plan-v1', id: randomUUID(), machine: w.machine, chatId: chat.id, clusterId: randomUUID(), tasks: [{ id: 'root:001', title: 'Task 001', assignment: unitAssignment }], roles: { planner: unitAssignment } });
  const shared = record({ format: 'hivem1nd-plan-v1', id: randomUUID(), machine: w.machine, chatId: chat.id, clusterId: randomUUID(), tasks: [{ id: 'root:002', title: 'Task 002', assignment: { kind: 'client', client: 'codex' } }], roles: { planner: unitAssignment } });
  const run = (plan, state) => record({ format: 'hivem1nd-run-v1', id: randomUUID(), planId: plan.id, clusterId: plan.clusterId, machine: w.machine, mode: 'execute', state, startedAt: '2026-10-10T12:00:00.000Z', closedAt: null, taskIndex: 0, lastCheckedAt: null, summarySlot: 0, budget: {}, attempts: [], watches: [], messages: [], alerts: [], sequence: 0 });
  const soloRun = run(solo, 'open'), sharedRun = run(shared, 'closed');
  await mkdir(path.join(w.mind, 'user', 'tasks'), { recursive: true });
  await writeFile(path.join(w.mind, 'user', 'tasks', '001-own.md'), task('001', 'builder', ['plan-id: ' + solo.id]));
  await writeFile(path.join(w.mind, 'user', 'tasks', '002-shared.md'), task('002', 'builder', ['plan-id: ' + shared.id]));
  await writeFile(path.join(w.mind, 'user', 'tasks', '003-other.md'), task('003', 'helper'));
  for (const [kind, item, file] of [['plans', solo, 'plan.json'], ['plans', shared, 'plan.json'], ['runs', soloRun, 'run.json'], ['runs', sharedRun, 'run.json']]) {
    await mkdir(path.join(w.mind, 'user', 'gui', kind, item.id), { recursive: true });
    await writeFile(path.join(w.mind, 'user', 'gui', kind, item.id, file), JSON.stringify(item));
  }
  const runLog = path.join(w.mind, 'user', 'gui', 'runs', soloRun.id, 'log');
  await mkdir(runLog, { recursive: true });
  await writeFile(path.join(runLog, '000000000001.json'), JSON.stringify({ format: 'hivem1nd-run-log-v1', runId: soloRun.id, sequence: 1, machine: w.machine }));
  for (const id of [soloRun.id, sharedRun.id]) {
    await mkdir(path.join(w.fixture.paths.localDirectory, 'runs', id), { recursive: true });
    await writeFile(path.join(w.fixture.paths.localDirectory, 'runs', id, 'budget.json'), JSON.stringify({ runId: id }));
  }
  assert.deepEqual((await w.data('GET', '/tasks?limit=50')).items.map(item => item.id).sort(), ['root:001', 'root:002', 'root:003']);
  const needles = [chat.id, 'root:builder', session.id, requestId, solo.id, soloRun.id];
  assert.ok((await traces(w, needles)).length > 25, 'a lot is on disk before');

  await w.send('POST', '/sessions/' + session.id + '/stop', { confirmed: true });
  await until(async () => (await w.sessions('root:builder')).every(item => item.state === 'stopped') || null, 'the session to stop');
  const unit = (await w.get('/units/root:builder')).json.data;
  // A run of the conversation that is still open stops the delete.
  await refusal(w, 'DELETE', '/units/root:builder/permanent', { confirmed: true, expectedRevision: unit.revision }, 409, 'session_running');
  assert.equal((await w.get('/units/root:builder')).status, 200, 'nothing was deleted');
  await writeFile(path.join(w.mind, 'user', 'gui', 'runs', soloRun.id, 'run.json'), JSON.stringify(planRevision({ ...soloRun, state: 'closed' })));

  const done = await w.send('DELETE', '/units/root:builder/permanent', { confirmed: true, expectedRevision: unit.revision });
  assert.equal(done.status, 200, done.raw);
  assert.deepEqual(done.json.data.removed.plans, [solo.id]);

  // The plan of this unit alone and its run are gone with their folders, here and on this computer; the shared ones stay.
  const gui = (kind, id) => readdir(path.join(w.mind, 'user', 'gui', kind, id)).catch(error => error.code);
  assert.deepEqual([await gui('plans', solo.id), await gui('runs', soloRun.id)], ['ENOENT', 'ENOENT']);
  assert.deepEqual([(await gui('plans', shared.id)).length, (await gui('runs', sharedRun.id)).length], [1, 1]);
  assert.equal(await readdir(path.join(w.fixture.paths.localDirectory, 'runs', soloRun.id)).catch(error => error.code), 'ENOENT');
  assert.equal((await readdir(path.join(w.fixture.paths.localDirectory, 'runs', sharedRun.id))).length, 1);
  assert.deepEqual((await w.data('GET', '/tasks?limit=50')).items.map(item => item.id).sort(), ['root:002', 'root:003']);

  // The scan: what is left names the deleted ids only because it is someone else's.
  const allowed = [
    [file => file === path.join('user', 'tasks', '002-shared.md'), 'the task of the shared plan'],
    [file => file.startsWith(path.join('user', 'gui', 'plans', shared.id)) || file.startsWith(path.join('user', 'gui', 'runs', sharedRun.id)), 'the shared plan and its run'],
    [file => file.startsWith(path.join('user', 'relay', 'chats', room.chatId)), 'a message of another chat that quotes the unit'],
    [file => file.startsWith(path.join('user', 'inbox', 'helper')), 'the inbox copy of that message of another unit'],
    [file => file.startsWith('runs' + path.sep + sharedRun.id), 'the local record of the shared run'],
  ];
  const aboutQuoted = async file => (await readFile(path.join(w.fixture.paths.localDirectory, file), 'utf8').catch(() => '')).includes(quoted.id);
  const left = await traces(w, needles), unexplained = [];
  for (const file of left) {
    if (allowed.some(([test]) => test(file))) continue;
    // A receipt or a finished transaction on this computer that is about the quoting message.
    if (!(file.startsWith('receipts' + path.sep) || file.startsWith('transactions' + path.sep)) || !(await aboutQuoted(file))) unexplained.push(file);
  }
  assert.deepEqual(unexplained, []);
  // And the allowed ones are really there: the sweep did not take what is not the conversation's.
  assert.ok(left.some(file => file.startsWith(path.join('user', 'relay', 'chats', room.chatId))));
  assert.ok(left.some(file => file.startsWith('receipts' + path.sep)), 'the receipt of the message of another chat stays');
  assert.equal((await w.get('/units/root:helper')).status, 200);
  assert.equal((await w.data('GET', `/chats/${room.chatId}/messages`)).items.some(item => item.body === 'ask root:builder about it'), true);
});

test('Delete takes the folders it emptied and refuses a folder that still holds something', async t => {
  const w = await world(t);
  await w.unit('builder');
  const chat = await w.directChat('root:builder');
  await w.say(chat.id, 'one');
  const folder = path.join(w.mind, 'user', 'relay', 'chats', chat.id);
  assert.ok((await walk(folder)).length > 1);
  const unit = (await w.get('/units/root:builder')).json.data;
  await w.data('DELETE', '/units/root:builder/permanent', { confirmed: true, expectedRevision: unit.revision });
  assert.deepEqual(await readdir(folder).catch(error => error.code), 'ENOENT', 'the folder named after the chat is gone');
  assert.equal((await readdir(path.join(w.mind, 'user', 'inbox')).catch(() => [])).includes('builder'), false);
  // The helper itself.
  const { removeDurableDirectory } = await import('../engine/relan/durable-files.mjs');
  const options = { store: w.fixture.store };
  const empty = path.join(w.fixture.root, 'plain', 'empty'), held = path.join(w.fixture.root, 'plain', 'held');
  await mkdir(empty, { recursive: true }); await mkdir(held, { recursive: true });
  await writeFile(path.join(held, 'file.txt'), 'x');
  await removeDurableDirectory(empty, options);
  assert.equal(await readdir(empty).catch(error => error.code), 'ENOENT');
  await removeDurableDirectory(empty, options);
  await assert.rejects(removeDurableDirectory(held, options), { code: 'ENOTEMPTY' });
  assert.deepEqual(await readdir(held), ['file.txt']);
  await assert.rejects(removeDurableDirectory(path.join(held, 'file.txt'), options), { code: 'ENOTDIR' });
  // A link is refused, and what it points to is not touched.
  const link = path.join(w.fixture.root, 'plain', 'link');
  await symlink(held, link, 'junction');
  await assert.rejects(removeDurableDirectory(link, options));
  assert.deepEqual(await readdir(held), ['file.txt']);
});

test('a room that is a linked project is refused', async t => {
  const w = await world(t);
  await w.unit('builder');
  const room = await w.data('POST', '/groups', { title: 'Shop', members: ['root:builder'] }, 201);
  const file = path.join(w.mind, 'user', 'gui', 'groups', `${room.id}.json`);
  const record = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(file, `${JSON.stringify({ ...record, link: { kind: 'repository', projectId: 'shop' } })}\n`);
  const revision = (await w.chat(room.chatId)).revision;
  const answer = await w.send('DELETE', `/groups/${room.id}/permanent`, { confirmed: true, expectedRevision: revision });
  assert.deepEqual([answer.status, answer.json.error.code], [422, 'invalid_body']);
  assert.equal((await w.chat(room.chatId)).id, room.chatId, 'nothing was deleted');
});

test('a plan or a run can be taken away only by the computer that made it', async t => {
  const w = await world(t);
  await w.unit('builder');
  const context = { store: w.fixture.store, paths: w.fixture.paths };
  const plan = planRevision({ format: 'hivem1nd-plan-v1', id: randomUUID(), machine: 'ELSEWHERE', chatId: randomUUID(), clusterId: randomUUID(), tasks: [{ id: 'root:001' }], roles: {} });
  await mkdir(path.join(w.mind, 'user', 'gui', 'plans', plan.id), { recursive: true });
  await writeFile(path.join(w.mind, 'user', 'gui', 'plans', plan.id, 'plan.json'), JSON.stringify(plan));
  const target = { kind: 'mind', path: `user/gui/plans/${plan.id}/plan.json` };
  const { validatePlanRunBundle } = await import('../engine/service/runs.mjs');
  await assert.rejects(validatePlanRunBundle(context, [{ target, bytes: null, deleted: true }], w.machine), { code: 'invalid_record_owner' });
  await validatePlanRunBundle(context, [{ target, bytes: null, deleted: true }], 'ELSEWHERE');
  await assert.rejects(validatePlanRunBundle(context, [{ target: { kind: 'mind', path: `user/gui/plans/${randomUUID()}/plan.json` }, bytes: null, deleted: true }], w.machine), { code: 'invalid_record_owner' });
  await assert.rejects(validatePlanRunBundle(context, [{ target: { kind: 'mind', path: 'user/gui/plans/x.json' }, bytes: null, deleted: true }], w.machine), { code: 'invalid_pack' });
});
