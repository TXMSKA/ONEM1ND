import { listDurableDirectory, durableFileFailure } from '../relan/durable-files.mjs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { CoreError, canonicalJson, isUuid, parseUnitId } from './identity.mjs';
import { readUnitState } from './state.mjs';
import { commitChange, readBytes, revisionOf, withLocalChanges } from './store.mjs';

// Rooms (B21d, board row 14). A room is a group conversation with several agent members: its cluster record holds the members and
// its chat holds the messages. The person's rule of 2026-11-12: every message reaches every member's context; only who must answer
// is woken and spends a turn. With a leader, the leader answers; a mention marks the message for the named agent, and the leader
// may pass it the word. Without a leader, a mention wakes only the named agents; with no mention the members answer in turn, not in
// parallel, each seeing the replies before it, at most one reply each, and silence is allowed. Each message of the person opens a
// round, kept beside the chat in `rounds/<messageId>.json`; the round says who answers now, who answered, who stayed silent and
// who was passed the word. The service wakes one member at a time and never the same member twice in a round.

export const ROUND_FORMAT = 'onem1nd-room-round-v1';
const ROUNDS_SHOWN = 100;
const DIGEST_MESSAGES = 20;
const DIGEST_CHARACTERS = 6000;

const header = (bytes, name) => new RegExp(`^${name}:\\s*(.*)$`, 'm').exec(bytes.toString('utf8').split(/\r?\n\r?\n/, 1)[0])?.[1]?.trim() ?? '';
const absolute = (context, relative) => path.join(context.paths.mind, ...relative.split('/'));
const stamp = context => new Date(context.now()).toISOString();
export const roundPath = (chatId, messageId) => `user/relay/chats/${chatId}/rounds/${messageId}.json`;

// The leader of a room: the lead set on its record, else the one Overlord whose own lead is outside the room, else the only member, else the coordinator of the
// latest plan of the room. A room with none has no leader and its members answer as a group.
export function roomLeader(members = [], { coordinator = null, leaderId = null } = {}) {
  if (leaderId && members.some(unit => unit.id === leaderId)) return leaderId; // the lead the person chose or the Overseer named (7-3d, 6-09a)
  const leads = members.filter(unit => unit.role === 'overlord' && !members.some(other => other.id === unit.leadId));
  if (leads.length === 1) return leads[0].id;
  if (members.length === 1) return members[0].id;
  return coordinator && members.some(unit => unit.id === coordinator) ? coordinator : null;
}

// Who answers a message, before it is sent. `members` are the room's agent ids in the room's order; `mentions` the named ones in
// the order they were named. `reach` is every member the message reaches; `order` is who is woken, one after the other.
export function answerRule({ members = [], leaderId = null, mentions = [], fromId = 'root:master' } = {}) {
  const reach = members.filter(id => id !== fromId);
  const named = [...new Set(mentions)].filter(id => reach.includes(id));
  if (leaderId && reach.includes(leaderId)) return { mode: 'leader', reach, order: [leaderId], marked: named.filter(id => id !== leaderId), mentions: named };
  if (named.length) return { mode: 'named', reach, order: named, marked: named, mentions: named };
  return { mode: 'group', reach, order: reach, marked: [], mentions: [] };
}

// The room behind a chat, or null when the chat is not a group with a cluster record.
export async function roomFor(context, chatId) {
  if (!isUuid(chatId)) return null;
  const bytes = await readBytes(context.store, absolute(context, `user/gui/groups/${chatId}.json`));
  if (!bytes) return null;
  let record;
  try { record = JSON.parse(bytes); } catch { return null; }
  if (record.deleted === true || !Array.isArray(record.members)) return null;
  const members = [];
  for (const id of record.members) {
    let parsed;
    try { parsed = parseUnitId(id); } catch { continue; }
    const state = await readUnitState(context, parsed);
    if (!state || header(state.bytes, 'removed') === 'true') continue;
    members.push({ id: parsed.id, role: header(state.bytes, 'role'), leadId: header(state.bytes, 'lead-id') || null, name: header(state.bytes, 'alias') || parsed.unit });
  }
  let coordinator = null;
  const chatBytes = await readBytes(context.store, absolute(context, `user/relay/chats/${chatId}/chat.md`));
  if (chatBytes && members.length > 1 && !members.some(unit => unit.role === 'overlord')) {
    const { readPlanRecord } = await import('./plans.mjs');
    let plans = [];
    try { plans = JSON.parse(header(chatBytes, 'plans') || '[]'); } catch { plans = []; }
    for (const id of [...plans].reverse()) {
      const plan = await readPlanRecord(context, id).then(found => found.record).catch(error => { if (durableFileFailure(error)) throw error; return null; });
      if (plan?.clusterId === chatId && plan.roles?.coordinator?.kind === 'unit') { coordinator = plan.roles.coordinator.unitId; break; }
    }
  }
  // A room as the app lists it: a group with no folder or repository behind it and two agents or more; its woken member is started.
  const listed = (record.link?.kind ?? 'none') === 'none' && members.length >= 2;
  return { chatId, title: typeof record.title === 'string' ? record.title : '', members, memberIds: members.map(unit => unit.id), leaderId: roomLeader(members, { coordinator, leaderId: typeof record.leaderId === 'string' ? record.leaderId : null }), listed };
}

// The mentions of a message of the person, checked against the room.
export function checkMentions(room, mentions) {
  if (mentions === undefined || mentions === null) return [];
  if (!room) throw new CoreError(422, 'invalid_mentions', 'Only a room message can name its agents.');
  if (!Array.isArray(mentions) || mentions.length > 64 || mentions.some(id => typeof id !== 'string')) throw new CoreError(422, 'invalid_mentions', 'Mentions must be a list of member ids.');
  const ids = mentions.map(id => { try { return parseUnitId(id).id; } catch { throw new CoreError(422, 'invalid_mentions', 'A mention is not a unit id.'); } });
  if (ids.some(id => !room.memberIds.includes(id))) throw new CoreError(422, 'invalid_mentions', 'A mention names an agent outside this room.');
  return [...new Set(ids)];
}

// The round a message of the person opens: written with the message, in the same commit.
export function openRound(context, room, message, rule) {
  const record = { format: ROUND_FORMAT, chatId: room.chatId, messageId: message.id, at: message.timestamp ?? stamp(context), mode: rule.mode, leaderId: room.leaderId,
    reach: rule.reach, mentions: rule.mentions, marked: rule.marked, order: rule.order, turn: 0, replied: [], silent: [], passed: [], done: rule.order.length === 0 };
  return { relative: roundPath(room.chatId, message.id), bytes: Buffer.from(`${canonicalJson(record)}\n`), record };
}

export const roundCurrent = round => round && !round.done ? round.order[round.turn] ?? null : null;

// What the room shows of a round: who answers now, who answered, who was passed the word, and, once a group round is over, how many
// members read it without answering.
export function projectRound(round) {
  const answered = new Set(round.replied.map(item => item.unitId));
  return { messageId: round.messageId, at: round.at, mode: round.mode, mentions: round.mentions, marked: round.marked, order: round.order, current: roundCurrent(round),
    replied: round.replied, silent: round.silent, passed: round.passed, done: round.done,
    readBy: round.done && round.mode === 'group' ? round.reach.filter(id => !answered.has(id)).length : null };
}

async function readRound(context, chatId, messageId) {
  const relative = roundPath(chatId, messageId), bytes = await readBytes(context.store, absolute(context, relative));
  if (!bytes) return null;
  const record = JSON.parse(bytes);
  if (record.format !== ROUND_FORMAT) throw new CoreError(422, 'corrupt_resource', 'The room round is not valid.');
  return { relative, bytes, record };
}

async function roundIds(context, chatId) {
  return (await listDurableDirectory(absolute(context, `user/relay/chats/${chatId}/rounds`))).filter(name => name.endsWith('.json')).map(name => name.slice(0, -5));
}

async function rounds(context, chatId) {
  const found = [];
  for (const id of await roundIds(context, chatId)) { const round = await readRound(context, chatId, id).catch(error => { if (durableFileFailure(error)) throw error; return null; }); if (round) found.push(round); }
  return found.sort((left, right) => String(left.record.at).localeCompare(String(right.record.at)) || left.record.messageId.localeCompare(right.record.messageId));
}

// GET /chats/:chatId/room: the room, its leader and its latest rounds.
export async function readRoom(context, chatId) {
  let room = await roomFor(context, chatId);
  if (!room && await import('./groups.mjs').then(module => module.adoptChatAsGroup(context, chatId)).catch(() => null)) room = await roomFor(context, chatId);
  if (!room) throw new CoreError(404, 'room_not_found', 'The chat is not a room.');
  const all = await rounds(context, chatId);
  return { chatId, title: room.title, leaderId: room.leaderId, members: room.memberIds, rounds: all.slice(-ROUNDS_SHOWN).map(item => projectRound(item.record)) };
}

// The open round of the room this agent takes part in, if any.
async function openRoundOf(context, chatId) {
  const all = await rounds(context, chatId);
  return all.reverse().find(item => !item.record.done) ?? null;
}

// An agent writing in a room during an open round: answering out of turn, or a second time, is refused. With a leader the
// round only holds the leader and whoever it passed the word to; the other members may still answer the leader.
export async function assertRoomPost(context, chatId, fromId) {
  const open = await openRoundOf(context, chatId);
  if (!open || open.record.mode === 'leader') return open;
  const round = open.record;
  if (round.replied.some(item => item.unitId === fromId) || round.silent.includes(fromId)) throw new CoreError(409, 'round_answered', 'This agent already had its turn in this round.');
  if (round.order.includes(fromId) && roundCurrent(round) !== fromId) throw new CoreError(409, 'not_your_turn', 'Another member answers before this agent.');
  return open;
}

async function saveRound(context, current, record, events = []) {
  const bytes = Buffer.from(`${canonicalJson(record)}\n`);
  await commitChange(context, { id: randomUUID(), entries: [{ resource: current.relative, recordPath: absolute(context, current.relative), beforeRevision: revisionOf(current.bytes), afterBytes: bytes }],
    events: [{ name: 'room.changed', chatId: record.chatId, data: { chatId: record.chatId, round: projectRound(record) } }, ...events], response: { status: 200, body: projectRound(record) } });
  return record;
}

// Wakes one member for a round: its inbox gets the message with what it has not read yet, and its session starts when none is open.
async function wake(context, chatId, messageId, unitId) {
  const { deliverNotifications, queueNotice } = await import('./chats.mjs');
  await queueNotice(context, { messageId, unitId, state: 'pending', resourceId: messageId });
  await deliverNotifications(context, messageId);
}

// The member whose turn it is answered or stayed silent: the round moves on and wakes the next one, or ends.
export async function advanceRound(context, chatId, messageId, { unitId, outcome, replyId = null }) {
  return withLocalChanges(context.store, async () => {
    const current = await readRound(context, chatId, messageId);
    if (!current || roundCurrent(current.record) !== unitId) return current?.record ?? null;
    const record = structuredClone(current.record);
    if (outcome === 'replied') record.replied.push({ unitId, messageId: replyId, at: stamp(context) });
    else record.silent.push(unitId);
    record.turn += 1;
    if (record.turn >= record.order.length) record.done = true;
    await saveRound(context, current, record);
    return record;
  }).then(async record => {
    const next = roundCurrent(record);
    if (next) await wake(context, chatId, messageId, next);
    return record ? projectRound(record) : null;
  });
}

// The leader passes the word to a member: a line in the room's timeline, and that member is woken in the leader's place.
export async function passWord(context, chatId, messageId, input) {
  const unitId = (() => { try { return parseUnitId(input?.unitId).id; } catch { throw new CoreError(422, 'invalid_body', 'Name the member the word goes to.'); } })();
  const leader = context.principal?.unitId;
  const room = await roomFor(context, chatId);
  if (!room) throw new CoreError(404, 'room_not_found', 'The chat is not a room.');
  if (!room.memberIds.includes(unitId) || unitId === leader) throw new CoreError(422, 'invalid_member', 'The word goes to another member of this room.');
  const record = await withLocalChanges(context.store, async () => {
    const current = await readRound(context, chatId, messageId);
    if (!current) throw new CoreError(404, 'round_not_found', 'The message opened no round.');
    const round = structuredClone(current.record);
    if (round.mode !== 'leader' || round.leaderId !== leader || roundCurrent(round) !== leader) throw new CoreError(403, 'forbidden', 'Only the leader passes the word, during its turn.');
    round.passed.push({ by: leader, to: unitId, at: stamp(context) });
    round.order = [...round.order.slice(0, round.turn + 1), unitId];
    round.turn += 1;
    return saveRound(context, current, round);
  });
  await wake(context, chatId, messageId, unitId);
  return projectRound(record);
}

// A turn of an owned session ended. A member whose turn it was in an open round answered or stayed silent; either way the round moves.
export async function roomTurnEnded(context, unitId) {
  if (!unitId) return [];
  const names = await listDurableDirectory(absolute(context, 'user/relay/chats'));
  const moved = [];
  for (const chatId of names) {
    if (!isUuid(chatId)) continue;
    for (const item of await rounds(context, chatId)) {
      if (roundCurrent(item.record) !== unitId) continue;
      const reply = await replyIn(context, chatId, item.record, unitId);
      moved.push(await advanceRound(context, chatId, item.record.messageId, reply ? { unitId, outcome: 'replied', replyId: reply.id } : { unitId, outcome: 'silent' }));
    }
  }
  return moved.filter(Boolean);
}

async function chatMessages(context, chatId) {
  const { readProjection } = await import('./projection.mjs');
  return (await readProjection(context)).messages.filter(message => message.channel === 'message' && (message.chatIds?.includes(chatId) || message.toId === `chat:${chatId}`))
    .sort((left, right) => String(left.timestamp).localeCompare(String(right.timestamp)));
}

async function replyIn(context, chatId, round, unitId) {
  return (await chatMessages(context, chatId)).find(message => message.fromId === unitId && message.id !== round.messageId && String(message.timestamp) >= String(round.at)) ?? null;
}

// A reply an agent sends through the service during its turn moves the round at once.
export async function noteRoomReply(context, chatId, fromId, replyId) {
  const open = await openRoundOf(context, chatId);
  if (!open || roundCurrent(open.record) !== fromId) return null;
  return advanceRound(context, chatId, open.record.messageId, { unitId: fromId, outcome: 'replied', replyId });
}

// What a woken member reads in its inbox: what was said in the room since its own last message, then the message it answers and
// whether it answers as the leader, as a named agent, or in turn.
export async function roomNoticeBody(context, chatId, messageId, unitId) {
  const room = await roomFor(context, chatId);
  if (!room) return null;
  const messages = await chatMessages(context, chatId);
  const target = messages.find(message => message.id === messageId);
  if (!target) return null;
  const lastOwn = messages.filter(message => message.fromId === unitId).at(-1)?.timestamp ?? '';
  const nameOf = id => id === 'root:master' ? 'The person' : room.members.find(unit => unit.id === id)?.name ?? parseUnitId(id).unit;
  const unread = messages.filter(message => message.id !== messageId && message.fromId !== unitId && String(message.timestamp) > String(lastOwn)).slice(-DIGEST_MESSAGES);
  let digest = unread.map(message => `${nameOf(message.fromId)}: ${String(message.body || message.subject || '').replace(/\s+/g, ' ').trim()}`).join('\n');
  if (digest.length > DIGEST_CHARACTERS) digest = `…${digest.slice(-DIGEST_CHARACTERS)}`;
  const round = (await readRound(context, chatId, messageId).catch(error => { if (durableFileFailure(error)) throw error; return null; }))?.record ?? null;
  const role = !round ? 'You were named in this message.'
    : round.mode === 'leader' && round.leaderId === unitId ? `You lead the room "${room.title}" and answer this message.${round.marked.length ? ` It names ${round.marked.map(nameOf).join(' and ')}: answer it yourself, or pass the word with pass_word.` : ''}`
      : round.mode === 'leader' ? 'The leader of the room passed you the word on this message: answer it once.'
        : round.mode === 'named' ? 'You were named in this message: answer it once.'
          : `The members of the room "${room.title}" answer this message in turn and you answer now, once. Saying nothing is allowed when there is nothing to add.`;
  return `${digest ? `Read in the room "${room.title}" since your last message:\n${digest}\n\n` : ''}${role}\n\n${nameOf(target.fromId)}: ${target.body ?? ''}`;
}
