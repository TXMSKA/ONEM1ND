import './relay-local-state.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createConversation } from '../engine/service/conversations.mjs';
import { dispatch } from '../engine/service/mcp.mjs';
import { readProjection } from '../engine/service/projection.mjs';
import { bindLaunchScope, prepareLaunchScope } from '../engine/service/file-access.mjs';
import { bindLocalTools } from '../engine/service/bridge.mjs';
import { answerApproval, readApproval } from '../engine/service/approvals.mjs';
import { createCluster } from '../engine/service/clusters.mjs';
import { createCanvasCard } from '../engine/service/canvas.mjs';
import { directoryIdentity, readRepositoryIdentity } from '../engine/service/cluster-git.mjs';
import { uuidV8 } from '../engine/service/identity.mjs';
import { recoverTransactions } from '../engine/service/store.mjs';
import { openLedger } from '../engine/sync/limits.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

const CHOICE = { client: 'codex', model: 'fixture-model', effort: 'high', mode: null };
async function world(t, { local = false } = {}) {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  const paths = { ...fixture.paths, origin: path.join(fixture.root, 'origin') };
  await mkdir(path.join(paths.origin, 'machines', fixture.machine), { recursive: true });
  await writeFile(path.join(paths.origin, 'machines', fixture.machine, 'service.json'), JSON.stringify({ state: 'running', heartbeatAt: new Date(fixture.clock.now).toISOString() }));
  let launches = 0, live = true;
  const adapter = { confirm: async () => live, describe: async () => ({ id: 'codex', connected: true, scopeEnforced: true,
    models: [{ id: CHOICE.model, title: 'Fixture model', efforts: ['high'], modes: [] }] }), create: async () => { launches++; throw new Error('No launch is authorized.'); } };
  const desktop = { store: fixture.store, paths, now: () => fixture.clock.now, projects: [], principal: { audience: 'desktop', unitId: 'root:master' },
    adapters: { codex: adapter, ...(local ? { lyra: { confirm: async () => live } } : {}) }, ownedPids: new Set([4242]), ownedExecutions: new Set() };
  desktop.ledger = openLedger({ store: fixture.store, paths, now: desktop.now, machine: fixture.machine });
  const overseer = await createConversation(desktop, { templateId: 'overseer', agentChoice: CHOICE, requestId: randomUUID() });
  const client = local ? 'lyra' : 'codex', nativeSessionId = 'fixture-overseer';
  const sessionId = uuidV8(['session', fixture.machine, client, nativeSessionId, overseer.unitId]), executionId = randomUUID();
  const registration = { kind: 'registration', registrationId: randomUUID(), instanceId: 'fixture-service', unit: 'overseer', unitId: overseer.unitId,
    scopeId: 'root', sessionId, nativeSessionId, client, machine: fixture.machine, registeredAt: new Date(fixture.clock.now).toISOString(), launchKind: 'cli', runMode: 'chat', taskId: null };
  const registrationFile = path.join(paths.mind, 'user/relay/sessions', `${registration.registrationId}.json`);
  await mkdir(path.dirname(registrationFile), { recursive: true }); await writeFile(registrationFile, JSON.stringify(registration));
  const journalFile = path.join(paths.localDirectory, 'session-starts', `${randomUUID()}.json`);
  await mkdir(path.dirname(journalFile), { recursive: true });
  await writeFile(journalFile, JSON.stringify({ sessionId, pid: local ? null : 4242, client, executionId }));
  if (local) desktop.ownedExecutions.add(executionId);
  const prepared = await prepareLaunchScope(desktop, { id: randomUUID(), unitId: overseer.unitId, client });
  await bindLaunchScope(desktop, prepared.scope, registration, local ? null : 4242, local ? executionId : undefined);
  const actor = { audience: 'agent', unitId: overseer.unitId, sessionId, client };
  const context = { ...desktop, principal: actor, credential: { ...actor, attached: true, token: 'fixture-agent' } };
  const invoke = async (name, args, as = context) => {
    const rpc = await dispatch(as, { jsonrpc: '2.0', id: randomUUID(), method: 'tools/call', params: { name, arguments: args } });
    return { rpc, failed: rpc.error || rpc.result.isError, ...JSON.parse(rpc.result?.content?.[0]?.text ?? '{}') };
  };
  return { fixture, desktop, context, registration, registrationFile, overseer, invoke, launches: () => launches, revoke: () => { live = false; } };
}
const conversation = extra => ({ templateId: "helper", requestId: randomUUID(), ...extra });

const leaderOf = async (state, roomId) => { const { roomFor } = await import('../engine/service/rooms.mjs'); return (await roomFor(state.desktop, roomId))?.leaderId ?? null; };
const team = extra => ({ title: 'Plant screens', requestId: randomUUID(), members: [{ templateId: 'ux-designer', name: 'Designer' }, { templateId: 'helper', name: 'Builder', client: 'codex' }, { templateId: 'code-reviewer', name: 'Reviewer' }], ...extra });

test('one team_create makes the agents and the group chat with the lead the Overseer named, once', async t => {
  const state = await world(t);
  const input = team({ leader: 1 });
  const made = await state.invoke('team_create', input);
  assert.equal(made.failed, false, JSON.stringify(made));
  assert.equal(made.data.members.length, 3); assert.equal(made.data.status, 'created');
  assert.equal(made.data.leaderId, made.data.members[1].unitId);
  const view = await readProjection(state.desktop);
  assert.equal(view.units.filter(unit => unit.role !== 'overseer').length, 3);
  const room = view.groups.find(group => group.id === made.data.roomId);
  assert.ok(room, 'the group exists'); assert.equal(room.title, 'Plant screens'); assert.equal(room.leaderId, made.data.leaderId);
  assert.deepEqual([...room.members].sort(), made.data.members.map(member => member.unitId).sort());
  assert.equal(await leaderOf(state, made.data.roomId), made.data.leaderId);
  assert.ok(view.chats.some(chat => chat.id === made.data.roomId && chat.kind === 'group'));
  // The same request again is the same team: nothing is made twice.
  const again = await state.invoke('team_create', input);
  assert.equal(again.failed, false, JSON.stringify(again));
  assert.equal(again.data.roomId, made.data.roomId);
  assert.equal((await readProjection(state.desktop)).units.filter(unit => unit.role !== 'overseer').length, 3);
  const { takeParts } = await import('../engine/service/turn-answer.mjs');
  const parts = takeParts(state.context, state.overseer.unitId);
  assert.ok(parts.some(part => part.kind === 'team' && part.path === made.data.roomId && part.label === 'Plant screens'), JSON.stringify(parts));
  assert.equal(state.launches(), 0);
});

test('a client that is not connected refuses the whole team and names what is connected (E:6.1)', async t => {
  const state = await world(t);
  const before = (await readProjection(state.desktop)).units.length;
  const refused = await state.invoke('team_create', team({ members: [{ templateId: 'ux-designer', client: 'codex' }, { templateId: 'helper', client: 'cursor' }] }));
  assert.equal(refused.failed, true);
  assert.equal(refused.error.code, 'provider_not_connected');
  assert.equal(refused.error.message, 'Cursor is not connected on this computer. Connected: OpenAI.');
  const view = await readProjection(state.desktop);
  assert.equal(view.units.length, before, 'no agent was made');
  assert.equal(view.groups.length, 0, 'no group was made');
  const { takeParts } = await import('../engine/service/turn-answer.mjs');
  assert.deepEqual(takeParts(state.context, state.overseer.unitId), [{ kind: 'use-client', path: 'codex', label: 'cursor' }, { kind: 'open-settings', path: 'agents', label: 'cursor' }]);
});

test('team_create refuses a lone member, an unknown client and a leader outside the list', async t => {
  const state = await world(t);
  for (const extra of [{ members: [{ templateId: 'helper' }] }, { members: [{ templateId: 'helper' }, { templateId: 'qa', client: 'gemini' }] }, { leader: 5 }]) {
    const refused = await state.invoke('team_create', team(extra));
    assert.ok(refused.failed); assert.equal(refused.rpc.error?.data?.code ?? refused.error?.code, 'invalid_body');
  }
});

test('the person changes the lead of a group and a member taken out takes the lead with it (7-3d)', async t => {
  const state = await world(t);
  const made = (await state.invoke('team_create', team())).data;
  const { patchGroup } = await import('../engine/service/groups.mjs');
  const [first, second, third] = made.members.map(member => member.unitId);
  let group = (await readProjection(state.desktop)).groups.find(item => item.id === made.roomId);
  assert.equal(group.leaderId, first);
  group = await patchGroup(state.desktop, made.roomId, { leaderId: second, expectedRevision: group.revision });
  assert.equal(group.leaderId, second); assert.equal(await leaderOf(state, made.roomId), second);
  await assert.rejects(() => patchGroup(state.desktop, made.roomId, { leaderId: 'agent:nobody', expectedRevision: group.revision }), error => error.code === 'invalid_leader');
  group = await patchGroup(state.desktop, made.roomId, { members: group.members.filter(id => id !== second), expectedRevision: group.revision });
  assert.equal(group.leaderId, undefined); assert.deepEqual([...group.members].sort(), [first, third].sort());
  group = await patchGroup(state.desktop, made.roomId, { leaderId: null, expectedRevision: group.revision });
  assert.equal(group.leaderId, undefined);
});

const overseerChat = async state => (await readProjection(state.desktop)).chats.find(item => item.kind === 'direct' && item.members?.includes(state.overseer.unitId));

test('the parts a turn earned go with the first message it posts in that chat: the words of the turn, or the agent\'s own send tool', async t => {
  const { postAgentAnswer } = await import('../engine/service/chats.mjs');
  const { takeParts, noteChatTurn, notePart } = await import('../engine/service/turn-answer.mjs');
  // The words of the turn.
  const state = await world(t);
  const made = (await state.invoke('team_create', team())).data, chat = await overseerChat(state);
  assert.ok(chat, 'the Overseer has its chat');
  const answer = await postAgentAnswer(state.desktop, { chatId: chat.id, unitId: state.overseer.unitId, body: 'Done.' });
  assert.deepEqual(answer.attachments, [{ path: made.roomId, kind: 'team', label: 'Plant screens' }]);
  assert.deepEqual(takeParts(state.context, state.overseer.unitId), [], 'they were given once');
  // The agent's own tool: the message it writes carries them, and a second message carries nothing more.
  const other = await world(t), made2 = (await other.invoke('team_create', team())).data, chat2 = await overseerChat(other);
  const sent = await other.invoke('send_message', { to: `chat:${chat2.id}`, body: 'Done, the team is made.', requestId: randomUUID() });
  assert.equal(sent.failed, false, JSON.stringify(sent));
  const second = await other.invoke('send_message', { to: `chat:${chat2.id}`, body: 'One more thing.', requestId: randomUUID() });
  assert.equal(second.failed, false, JSON.stringify(second));
  const messages = (await readProjection(other.desktop)).messages.filter(message => message.fromId === other.overseer.unitId && message.toId === `chat:${chat2.id}`);
  const byBody = new Map(messages.map(message => [message.body, message.attachments]));
  assert.deepEqual(byBody.get('Done, the team is made.'), [{ path: made2.roomId, kind: 'team', label: 'Plant screens' }]);
  assert.deepEqual(byBody.get('One more thing.') ?? [], []);
  // What the chat of the turn was owed is not given to a message in another chat.
  const third = await world(t), unit = third.overseer.unitId, mine = await overseerChat(third);
  noteChatTurn(third.context, unit, mine.id, 'Make a team');
  notePart(third.context, unit, { kind: 'team', path: randomUUID(), label: 'Plant screens' });
  assert.deepEqual(takeParts(third.context, unit, 'some-other-chat'), []);
  assert.equal(takeParts(third.context, unit, mine.id).length, 1);
});

test('a refusal is kept with the Overseer\'s conversation until the person writes again (6-09b)', async t => {
  const state = await world(t);
  const refused = await state.invoke('team_create', team({ members: [{ templateId: 'ux-designer', client: 'codex' }, { templateId: 'helper', client: 'cursor' }] }));
  assert.equal(refused.error.code, 'provider_not_connected');
  const chat = await overseerChat(state);
  assert.equal(chat.refusal, 'cursor');
  const { postChat } = await import('../engine/service/chats.mjs');
  await postChat(state.desktop, chat.id, { body: 'Use OpenAI instead of Cursor.' });
  assert.equal((await overseerChat(state)).refusal, undefined);
});

test('two agents or more make a group with its record, and a chat made before has one the first time it is opened, written to or changed (D9)', async t => {
  const state = await world(t);
  const { createChat, patchChat, postChat } = await import('../engine/service/chats.mjs');
  const { roomFor, readRoom } = await import('../engine/service/rooms.mjs');
  const units = (await state.invoke('team_create', team())).data.members.map(member => member.unitId);
  const groupsOf = async () => (await readProjection(state.desktop)).groups;
  const before = (await groupsOf()).length;
  // One agent stays a chat.
  const direct = await createChat(state.desktop, { members: [units[0]] });
  assert.equal(direct.chat.kind, 'direct'); assert.equal((await groupsOf()).length, before);
  // Two agents: the chat and its group, the lead the first one picked (none of these is an Overlord).
  const made = await createChat(state.desktop, { members: [units[1], units[2]], title: 'Release' });
  const group = (await groupsOf()).find(item => item.id === made.chat.id);
  assert.ok(group, 'the group exists'); assert.equal(group.title, 'Release'); assert.deepEqual([...group.members].sort(), [units[1], units[2]].sort());
  assert.equal(group.leaderId, units[1]);
  assert.equal((await roomFor(state.desktop, made.chat.id)).leaderId, units[1]);
  // A chat made before today has no record; each of the three ways gives it one, with the derived lead (none here).
  const old = async () => {
    const created = await createChat(state.desktop, { members: [units[0], units[2]] });
    await rm(path.join(state.desktop.paths.mind, 'user/gui/groups', `${created.chat.id}.json`));
    assert.equal((await groupsOf()).some(item => item.id === created.chat.id), false);
    return created.chat;
  };
  const opened = await old(); await readRoom(state.desktop, opened.id);
  assert.ok((await groupsOf()).find(item => item.id === opened.id), 'opened');
  const written = await old(); await postChat(state.desktop, written.id, { body: 'Hello both' });
  assert.ok((await groupsOf()).find(item => item.id === written.id), 'written to');
  const changed = await old(); await patchChat(state.desktop, changed.id, { title: 'Renamed', expectedRevision: changed.revision });
  const adopted = (await groupsOf()).find(item => item.id === changed.id);
  assert.ok(adopted, 'changed'); assert.equal(adopted.title, 'Renamed'); assert.equal(adopted.leaderId, undefined, 'the derived lead is not written down');
});

test('the Overseer of a local model is given team_create, and makes a team through its own tools', async t => {
  const state = await world(t, { local: true });
  state.context.notify = async pending => {
    const approval = await readApproval(state.context, pending.id);
    await answerApproval(state.desktop, pending.id, { decision: 'approve', expectedRevision: approval.revision });
  };
  const local = await bindLocalTools(state.context, state.registration);
  assert.ok(local.names.includes('team_create'), local.names.join(','));
  const input = { title: 'Local team', requestId: randomUUID(), members: [{ templateId: 'ux-designer', name: 'Designer' }, { templateId: 'helper', name: 'Builder' }, { templateId: 'qa', name: 'Reviewer' }], leader: 2 };
  const made = await local.call({ id: randomUUID(), name: 'team_create', permission: 'ask', input });
  assert.equal(made.error, undefined, JSON.stringify(made));
  const result = JSON.parse(made.output);
  assert.equal(result.members.length, 3); assert.equal(result.leaderId, result.members[2].unitId);
  const view = await readProjection(state.desktop);
  assert.equal(view.units.filter(unit => unit.role !== 'overseer').length, 3, 'one agent for each member, none twice');
  assert.equal(view.groups.find(group => group.id === result.roomId).leaderId, result.leaderId);
});

test('a request that cannot be made whole makes nothing: every member is checked before the first agent (D5)', async t => {
  const state = await world(t);
  const before = await readProjection(state.desktop);
  for (const members of [
    [{ templateId: 'helper' }, { templateId: 'missing-template' }],
    [{ templateId: 'helper' }, { templateId: 'overseer' }],
    [{ templateId: 'ux-designer' }, { templateId: 'helper', client: 'lyra' }],
  ]) {
    const refused = await state.invoke('team_create', team({ members }));
    assert.ok(refused.failed, JSON.stringify(refused));
    const view = await readProjection(state.desktop);
    assert.equal(view.units.length, before.units.length, `no agent for ${JSON.stringify(members)}`);
    assert.equal(view.groups.length, before.groups.length, 'no group');
  }
});

test('a group a member taken out leaves with one agent has ended as a room; a group of one made on its own has not (P18d)', async t => {
  const state = await world(t);
  const { patchGroup, createGroup } = await import('../engine/service/groups.mjs');
  const units = (await state.invoke('team_create', team())).data.members.map(member => member.unitId);
  const groupOf = async id => (await readProjection(state.desktop)).groups.find(item => item.id === id);
  const made = await createGroup(state.desktop, { title: 'Pair', members: [units[0], units[1]] });
  assert.equal((await groupOf(made.id)).endedRoom, undefined);
  let group = await patchGroup(state.desktop, made.id, { members: [units[0]], expectedRevision: made.revision });
  assert.equal(group.endedRoom, true); assert.deepEqual(group.members, [units[0]]);
  group = await patchGroup(state.desktop, made.id, { members: [units[0], units[1]], expectedRevision: group.revision });
  assert.equal(group.endedRoom, undefined, 'two agents again: a room');
  const alone = await createGroup(state.desktop, { title: 'Alone', members: [units[2]] });
  assert.equal((await groupOf(alone.id)).endedRoom, undefined, 'made as a group of one: no mark');
  const renamed = await patchGroup(state.desktop, alone.id, { title: 'Still alone', expectedRevision: alone.revision });
  assert.equal(renamed.endedRoom, undefined);
});
