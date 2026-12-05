import { listDurableDirectory, durableFileFailure, readDurableFile, readRequiredDurableFile } from '../relan/durable-files.mjs';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { CoreError, ROLES, canonicalJson, hashBytes, inboxDirectory, parseUnitId, uuidV8 } from './identity.mjs';
import { publishDomainEvents } from './events.mjs';
import { customRoleText, readUnitState, stateCustomRole, stateRunsIn } from './state.mjs';
import { choiceAccount } from './runs-in.mjs';
import { admitMessage } from '../sync/limits.mjs';
import { commitTransaction, readBytes, revisionOf, withLocalChanges, withLocks, withoutLocalChanges } from './store.mjs';
import { noteSync, openSync, removeSyncRevision, stageTransaction } from '../sync/store.mjs';
import { fileURLToPath } from 'node:url';
import { ASSET_MAX_BYTES, ASSET_NAME, ASSET_TYPES, MESSAGE_ASSETS, WIDGET_NAME, messagePart } from './message-parts.mjs';
import { WIDGET_PACKAGE_EXT, WidgetPackageError, checkPackage, contentTypeOf, cspFor, widgetFileBytes } from './widget-package.mjs';
import { grantAnswer } from './widget-grants.mjs';
import { ZipError, readZipEntry, readZipSpan, zipCrc } from '../zip.mjs';
import { canvasContext, workContext } from './canvas-connections.mjs';
import { readRoleSource } from './role-templates.mjs';
import { noteChatTurn, peekParts, takeParts } from './turn-answer.mjs';
import { partsOfBytes } from './parts.mjs';
import { answerRule, assertRoomPost, checkMentions, noteRoomReply, openRound, roomFor, roomNoticeBody } from './rooms.mjs';

const RECORD_MAX = 1000000;
const MEMBER_MAX = 256;

export async function createChat(context, input) {
  const selected = uniqueIds(input?.members ?? []);
  if (selected.length < 1 || selected.length > MEMBER_MAX) throw new CoreError(422, 'invalid_members', 'A chat needs from 1 to 256 units.');
  const members = [...new Set(['root:master', ...selected])].sort();
  if (members.length > MEMBER_MAX) throw new CoreError(422, 'invalid_members', 'A chat can include at most 256 members.');
  for (const id of selected) {
    if (!(await unitExists(context, id))) throw new CoreError(422, 'invalid_members', 'A chat member does not exist.');
  }
  const direct = selected.length === 1;
  const id = direct ? directChatId(selected[0]) : randomUUID();
  // Two calls for the same direct chat (the interface opens it as the person does) are one after the other: the first makes the chat, the
  // second finds it. Without this the second read the chat as absent and its write met the first's.
  return withLocks(context.store, [`chat-create:${id}`], async () => {
  const existing = await readBytes(context.store, chatPath(context, id));
  if (existing) {
    const current = parseChat(existing, id);
    if (direct && current.listed === false) {
      const next = replaceLine(existing, 'listed', 'true');
      let chat;
      await commitOne(context, `user/relay/chats/${id}/chat.md`, hashBytes(existing), next, async () => {
        chat = await storedChat(context, id);
        return [{ name: 'chat.changed', data: { chat } }];
      });
      return { status: 200, chat, created: false };
    }
    return { status: 200, chat: await storedChat(context, id), created: false };
  }
  const title = input.title !== undefined ? chatTitle(input.title) : (direct ? parseUnitId(selected[0]).unit : members.filter((item) => item !== 'root:master').join(', ').slice(0, 240));
  const bytes = direct ? directChatBytes(context, selected[0], title)
    : Buffer.from(`id: ${id}\ntitle: ${title}\nmembers: ${canonicalJson(members)}\npinned: false\nlisted: true\ncreated: ${stamp(context)}\ncreated-by: ${author(context)}\nkind: group\n\n`);
  let chat;
  await commitOne(context, `user/relay/chats/${id}/chat.md`, null, bytes, async () => {
    chat = await storedChat(context, id);
    return [
      { name: 'chat.changed', data: { chat } },
      { name: 'view.changed', data: { revision: hashBytes(bytes), collections: ['chats'] } },
    ];
  });
  // Two agents or more make a group, with the lead they would have by their roles, else the first one picked (Q17); one agent stays a chat.
  if (!direct) {
    const { adoptChatAsGroup, derivedLead } = await import('./groups.mjs');
    const lead = (await derivedLead(context, selected)) ?? selected[0];
    if (await adoptChatAsGroup(context, id, { leaderId: lead }).catch(error => { if (durableFileFailure(error)) throw error; return null; })) chat = await storedChat(context, id);
  }
  return { status: 201, chat, created: true };
  });
}

// The Overseer's conversation says which client was refused (6-09b) until the person writes again; '' clears it. It is the conversation's own record.
export async function setChatRefusal(context, chatId, client) {
  const relative = `user/relay/chats/${chatId}/chat.md`;
  const current = await readBytes(context.store, absolute(context, relative));
  if (!current || (parseChat(current, chatId).refusal ?? '') === client) return null;
  const next = replaceLine(current, 'refusal', client);
  let chat = null;
  await commitOne(context, relative, hashBytes(current), next, async () => {
    chat = await storedChat(context, chatId);
    return [{ name: 'chat.changed', data: { chat } }, { name: 'view.changed', data: { revision: hashBytes(next), collections: ['chats'] } }];
  });
  return chat;
}

// A chat of agents has the record of a group (D9): it takes one the first time it is opened, written to or changed.
async function adoptQuietly(context, chatId) {
  try { await import('./groups.mjs').then(module => module.adoptChatAsGroup(context, chatId)); } catch (error) { if (durableFileFailure(error)) throw error; }
}

export function directChatId(unitId) {
  return uuidV8(['direct-chat', [...new Set(['root:master', parseUnitId(unitId).id])].sort()]);
}

function directChatBytes(context, unitId, title) {
  const members = [...new Set(['root:master', unitId])].sort();
  return Buffer.from(`id: ${directChatId(unitId)}\ntitle: ${title}\nmembers: ${canonicalJson(members)}\npinned: false\nlisted: true\ncreated: ${stamp(context)}\ncreated-by: ${author(context)}\nkind: direct\n\n`);
}

export async function prepareDirectChat(context, unitId, title) {
  const id = directChatId(unitId), relative = `user/relay/chats/${id}/chat.md`;
  if (unitId === 'root:master' || typeof title !== 'string' || !title.trim() || title.length > 240 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(title)) {
    throw new CoreError(422, 'invalid_body', 'A direct conversation needs an agent and a single-line title.');
  }
  const recordPath = absolute(context, relative), current = await readBytes(context.store, recordPath);
  if (current) {
    const chat = projectChatBytes(current, id);
    if (chat.kind !== 'direct' || canonicalJson(chat.members) !== canonicalJson(['root:master', unitId].sort()) || chat.archived) {
      throw new CoreError(409, 'chat_changed', 'The direct conversation metadata does not match the agent.');
    }
    const next = chat.listed === false ? editChatMetadata(current, { listed: true }) : current;
    return { chat: projectChatBytes(next, id), entries: next.equals(current) ? [] : [{ resource: relative, recordPath, beforeRevision: revisionOf(current), afterBytes: next }] };
  }
  const bytes = directChatBytes(context, unitId, title);
  return { chat: projectChatBytes(bytes, id), entries: [{ resource: relative, recordPath, beforeRevision: null, afterBytes: bytes }] };
}

// The name of a chat: one line of from 1 to 80 characters.
export function chatTitle(value) {
  const title = typeof value === 'string' ? value.trim() : '';
  if (!title || [...title].length > 80 || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(title)) throw new CoreError(422, 'invalid_body', 'A chat name is one line of from 1 to 80 characters.');
  return title;
}

export async function patchChat(context, chatId, input) {
  await adoptQuietly(context, chatId);
  if (await readBytes(context.store, absolute(context, `user/gui/groups/${chatId}.json`))) {
    const { patchGroupChat } = await import('./groups.mjs');
    return patchGroupChat(context, chatId, input);
  }
  const hasPinned = Object.prototype.hasOwnProperty.call(input ?? {}, 'pinned');
  const hasListed = Object.prototype.hasOwnProperty.call(input ?? {}, 'listed');
  const hasTitle = Object.prototype.hasOwnProperty.call(input ?? {}, 'title');
  if (!hasPinned && !hasListed && !hasTitle) throw new CoreError(422, 'invalid_body', 'A chat patch needs pinned, listed or title.');
  const relative = `user/relay/chats/${chatId}/chat.md`;
  const current = await readBytes(context.store, absolute(context, relative));
  if (!current) throw new CoreError(404, 'chat_not_found', 'The chat does not exist.');
  let next = current;
  if (hasPinned && typeof input.pinned !== 'boolean') throw new CoreError(422, 'invalid_body', 'Pinned must be a boolean.');
  if (hasListed && typeof input.listed !== 'boolean') throw new CoreError(422, 'invalid_body', 'Listed must be a boolean.');
  const title = hasTitle ? chatTitle(input.title) : null;
  // Only a group chat is named; a direct chat is named after its agent.
  if (hasTitle && parseChat(current, chatId).kind !== 'group') throw new CoreError(422, 'invalid_body', 'Only a group chat is named.');
  if (hasPinned) next = replaceLine(next, 'pinned', input.pinned ? 'true' : 'false');
  if (hasListed) next = replaceLine(next, 'listed', input.listed ? 'true' : 'false');
  if (hasTitle) next = replaceLine(next, 'title', title);
  let chat;
  await commitOne(context, relative, input.expectedRevision, next, async () => {
    chat = await storedChat(context, chatId);
    return [{ name: 'chat.changed', data: { chat } }];
  });
  return { chat };
}

export async function postChat(context, chatId, input) {
  await import('./runs.mjs').then(module => module.assertOrdinaryRunSend(context));
  const chat = await loadChat(context, chatId);
  const fromId = author(context);
  if (!chat.members.includes(fromId) && context.principal?.audience !== 'desktop') {
    throw new CoreError(403, 'not_chat_member', 'The author is not a member of this chat.');
  }
  if (chat.kind === 'group') await adoptQuietly(context, chatId);
  // A room (B21d): the message reaches every member and wakes only who answers it: the leader, the named agents, or the first
  // member of the group in turn. An agent writing in a room wakes only the members it names.
  const room = chat.kind === 'group' ? await roomFor(context, chatId) : null;
  const mentions = checkMentions(room, input?.mentions);
  let recipients, woken, rule = null;
  if (room && fromId === 'root:master') {
    rule = answerRule({ members: room.memberIds, leaderId: room.leaderId, mentions, fromId });
    recipients = rule.reach; woken = rule.order.slice(0, 1);
  } else if (room) {
    await assertRoomPost(context, chatId, fromId);
    recipients = chat.members.filter((id) => id !== fromId); woken = mentions.filter((id) => id !== fromId);
  } else {
    recipients = await chatRecipients(context, chat, fromId); woken = recipients;
  }
  const message = await buildMessage(context, input, {
    toId: `chat:${chatId}`,
    threadId: chatId,
    destination: 'chat',
    legacyTo: 'chat',
    place: (id) => `user/relay/chats/${chatId}/${id}.md`,
    recipients,
    partId: await currentPartOf(context, chatId),
  });
  if (input?.replyTo) {
    const reply = (await chatRecords(context, chatId)).find((item) => item.id === input.replyTo);
    if (!reply) throw new CoreError(422, 'invalid_reply', 'The reply target is not in this chat.');
  }
  const notices = fanoutFor(message, woken, fromId);
  const round = rule ? openRound(context, room, { id: message.id, timestamp: message.projected.timestamp }, rule) : null;
  const relative = `user/relay/chats/${chatId}/${message.id}.md`;
  const fanout = `user/relay/fanout/${message.id}.json`;
  const fanoutBytes = Buffer.from(`${canonicalJson({ format: 'hivem1nd-fanout-v1', messageId: message.id, notices })}\n`); // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  await charge(context, message.id, message.bytes);
  context.receiptBody = { message: message.projected, notifications: notices.map(({ unitId, state }) => ({ unitId, state })) };
  context.receiptStatus = 201;
  await commitMany(context, [
    { relative, before: null, bytes: message.bytes },
    { relative: fanout, before: null, bytes: fanoutBytes },
    ...(round ? [{ relative: round.relative, before: null, bytes: round.bytes }] : []),
  ], async () => [
    { name: 'message.created', data: { chatId, mailboxId: null, message: message.projected } },
    ...(round ? [{ name: 'room.changed', chatId, data: { chatId } }] : []),
    ...notices.map((notice) => ({ name: 'notification.changed', data: { noticeKey: notice.key, unitId: notice.unitId, resourceId: message.id, state: 'pending', error: null } })),
    { name: 'chat.changed', data: { chat: await storedChat(context, chatId) } },
  ], { prompt: true });
  if (message.earned) takeParts(context, fromId, chatId); // posted: the turn's parts went with it
  const delivered = await deliverNotifications(context, message.id);
  // The person writing to the Overseer again starts its next turn: what it refused is no longer the state of its row.
  if (fromId === 'root:master' && chat.refusal) await setChatRefusal(context, chatId, '');
  if (room && fromId !== 'root:master') await noteRoomReply(context, chatId, fromId, message.id);
  const mine = delivered.filter((notice) => notice.key?.startsWith(`${message.id}:`));
  const { readDetail } = await import('./projection.mjs');
  // `status` says what the HTTP layer answers (it builds its own body from `message` and `notifications`), as createChat's result does.
  return { status: 201, message: await readDetail(context, 'messages', message.id, { chatId }), notifications: mine.map((notice) => ({ unitId: notice.unitId, state: notice.state, error: notice.error ?? null })) };
}

// What the agent wrote in its turn, posted in the chat as its message (D1). It wakes nobody: it is an answer.
// The parts of a turn join a message an agent's own tool wrote as a file in a chat: its header says what it carries.
export function withTurnParts(context, chatId, bytes) {
  const text = bytes.toString('utf8'), end = text.search(/\r?\n\r?\n/), head = end < 0 ? text : text.slice(0, end);
  const from = /^from-id:[ \t]*(\S+)/m.exec(head)?.[1];
  const earned = from && from !== 'root:master' ? peekParts(context, from, chatId) : [];
  if (!earned.length) return { bytes, spend() {} };
  let held = [];
  try { held = JSON.parse(/^attachments:[ \t]*(.*)$/m.exec(head)?.[1] || '[]'); } catch { held = []; }
  const merged = [...(Array.isArray(held) ? held : []), ...earned.map(part => messagePart(part, reason => { throw new CoreError(422, 'invalid_body', reason); }))];
  // The parts are spent when the message is committed, not when it is read: a refused write leaves them for the next one.
  return { bytes: replaceLine(bytes, 'attachments', canonicalJson(merged)), spend: () => { takeParts(context, from, chatId); } };
}

export async function postAgentAnswer(context, { chatId, unitId, body, parts = [] }) {
  const agent = { ...context, receipt: null, principal: { audience: 'agent', unitId } };
  const chat = await loadChat(agent, chatId);
  if (!chat.members.includes(unitId)) return null;
  const message = await buildMessage(agent, { body, ...(parts.length ? { attachments: parts } : {}) }, {
    toId: `chat:${chatId}`, threadId: chatId, destination: 'chat', legacyTo: 'chat',
    place: (id) => `user/relay/chats/${chatId}/${id}.md`, recipients: chat.members.filter((id) => id !== unitId),
    units: [authorUnit(unitId)], partId: await currentPartOf(agent, chatId),
  });
  await charge(agent, message.id, message.bytes);
  await commitMany(agent, [{ relative: message.relative, before: null, bytes: message.bytes }],
    async () => chatMessageEvents(agent, chatId, message.projected), { prompt: true });
  if (message.earned) takeParts(agent, unitId, chatId);
  await noteRoomReply(agent, chatId, unitId, message.id);
  return message.projected;
}

// A chat message that another writer of this service put in the chat (the agent's send_message). The file watcher does not
// report what the service wrote itself, so whoever writes announces it.
export async function announceChatMessage(context, chatId, relative, bytes) {
  const { projectMessageBytes } = await import('./projection.mjs');
  const from = /^from-id:[ \t]*(\S+)/m.exec(bytes.toString('utf8').split(/\r?\n\r?\n/, 1)[0])?.[1];
  const message = projectMessageBytes(bytes, relative, { units: from && from !== 'root:master' ? [authorUnit(from)] : [] });
  if (!message) return null;
  // An agent that names an address on this computer may have started the page: the stop of its session reads what its processes serve (board 10-2).
  if (from && from !== 'root:master') await import('./served-ports.mjs').then(module => module.noteLoopbackMention(context, from, message.body));
  publishDomainEvents(context, await chatMessageEvents(context, chatId, message));
  return message;
}

// The author as the projection names an agent: without it a published message would have no author.
function authorUnit(unitId) {
  return { id: unitId, unit: parseUnitId(unitId).unit, malformed: false };
}

async function chatMessageEvents(context, chatId, message) {
  return [
    { name: 'message.created', chatId, data: { chatId, mailboxId: null, message } },
    { name: 'chat.changed', chatId, data: { chat: await storedChat(context, chatId) } },
  ];
}

export async function postMailbox(context, unitId, input) {
  await import('./runs.mjs').then(module => module.assertOrdinaryRunSend(context));
  const recipient = parseUnitId(unitId);
  if (!(await unitExists(context, unitId))) throw new CoreError(422, 'unknown_unit', 'The recipient does not exist.');
  if (input?.replyTo) {
    const reply = (await findInbox(context, recipient, [input.replyTo])).get(input.replyTo);
    if (!reply) throw new CoreError(422, 'invalid_reply', 'The reply target is not in this mailbox.');
  }
  const message = await buildMessage(context, input, {
    toId: unitId,
    threadId: input?.replyTo ?? null,
    destination: 'mailbox',
    legacyTo: recipient.unit,
    units: [{ id: unitId, unit: recipient.unit, malformed: false }],
    recipients: [unitId],
    place: (id) => `${inboxDirectory(recipient)}/${fileStamp(context)}-${context.paths.machine}-${id}.md`,
  });
  const file = message.relative;
  await charge(context, message.id, message.bytes);
  if (context.receipt) {
    context.receiptStatus = 201;
    context.receiptBody = message.projected;
  }
  const notices = fanoutFor(message, [unitId], author(context));
  await commitMany(context, [
    { relative: file, before: null, bytes: message.bytes },
    { relative: `user/relay/fanout/${message.id}.json`, before: null, bytes: Buffer.from(`${canonicalJson({ format: 'hivem1nd-fanout-v1', messageId: message.id, notices })}\n`) }, // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  ], [
    { name: 'message.created', data: { chatId: null, mailboxId: unitId, message: message.projected } },
  ], { prompt: true });
  if (notices.length) await deliverNotifications(context, message.id);
  const { readDetail } = await import('./projection.mjs');
  return { message: await readDetail(context, 'messages', message.id, { mailboxId: unitId }) };
}

export async function readChat(context, chatId, input) {
  const chat = await loadChat(context, chatId);
  const reader = author(context);
  if (!chat.members.includes(reader) && context.principal?.audience !== 'desktop') {
    throw new CoreError(403, 'not_chat_member', 'The reader is not a member of this chat.');
  }
  const ids = requireIds(input?.messageIds);
  const { planBindingForSession, callPlanTool } = await import('./runs.mjs');
  const binding = await planBindingForSession(context, context.principal?.sessionId);
  if (binding) {
    await callPlanTool(context, 'plan_read', { runId: binding.runId, messageIds: ids, requestId: context.receipt?.requestId ?? randomUUID() });
    return { chatId, readIds: ids, unread: await unreadChat(context, chatId, reader) };
  }
  const { detailReader, readProjection } = await import('./projection.mjs');
  // One projection serves the lookup of every id and the unread count.
  const view = await readProjection(context);
  const detail = detailReader(context, view);
  for (const id of ids) {
    const message = detail('messages', id, { chatId });
    if (message.channel !== 'message') {
      throw new CoreError(404, 'message_not_found', 'A message in the receipt does not exist.');
    }
  }
  const receiptId = randomUUID();
  const record = { format: 'hivem1nd-chat-read-v1', chatId, unitId: reader, machine: context.paths.machine, messageIds: ids, at: stamp(context) }; // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  const relative = `user/relay/chats/${chatId}/read/${Buffer.from(reader).toString('base64url')}/${context.paths.machine}/${receiptId}.json`;
  let deliveries;
  const unread = await unreadChat(context, chatId, reader, ids, view);
  await commitOne(context, relative, null, Buffer.from(`${canonicalJson(record)}\n`), async () => {
    const messages = new Map();
    for (const message of (await readProjection(context)).messages) if (!messages.has(message.id)) messages.set(message.id, message);
    deliveries = ids.map((messageId) => ({ messageId, delivery: messages.get(messageId).delivery }));
    return [{ name: 'message.read', data: { chatId, mailboxId: null, readerId: reader, messageIds: ids, unread, deliveries } }];
  });
  return { chatId, readIds: ids, unread, deliveries };
}

async function chatRecipients(context, chat, fromId) {
  const bytes = await readBytes(context.store, absolute(context, `user/gui/groups/${chat.id}.json`));
  if (!bytes || fromId !== 'root:master') return chat.members.filter(id => id !== fromId);
  const cluster = JSON.parse(bytes);
  if (cluster.deleted === true) return chat.members.filter(id => id !== fromId); // an archived group is a plain chat again
  const units = [];
  for (const id of cluster.members ?? []) {
    const state = await readUnitState(context, parseUnitId(id));
    if (state) units.push({ id, headers: headerMap(state.bytes) });
  }
  const leads = units.filter(unit => unit.headers.get('role') === 'overlord' && !units.some(other => other.id === unit.headers.get('lead-id')));
  let lead = units.find(unit => unit.id === cluster.leaderId) ?? (leads.length === 1 ? leads[0] : units.length === 1 ? units[0] : null); // the lead named on the record first (7-3d)
  if (!lead) {
    const { readPlanRecord } = await import('./plans.mjs');
    const metadata = await readBytes(context.store, chatPath(context, chat.id));
    for (const id of JSON.parse(headerMap(metadata).get('plans') || '[]').reverse()) {
      const plan = (await readPlanRecord(context, id)).record;
      if (plan.clusterId === cluster.id && plan.roles.coordinator.kind === 'unit') {
        lead = units.find(unit => unit.id === plan.roles.coordinator.unitId); if (lead) break;
      }
    }
  }
  if (!lead) throw new CoreError(409, 'plan_lead_required', 'Choose who plans before dispatching this message.');
  return [lead.id];
}

export async function readMailbox(context, unitId, input) {
  const parsed = parseUnitId(unitId);
  if (context.principal?.audience === 'agent' && author(context) !== parsed.id) throw new CoreError(403, 'forbidden', 'An agent reads only its own mailbox.');
  if (context.principal?.audience === 'phone' && parsed.id !== 'root:master') throw new CoreError(403, 'forbidden', 'Phone reads only the master mailbox.');
  const ids = requireIds(input?.messageIds);
  const matches = await findInbox(context, parsed, ids);
  const found = ids.map((id) => {
    const match = matches.get(id);
    if (!match) throw new CoreError(404, 'message_not_found', 'A mailbox message does not exist.');
    return match;
  });
  const alreadyReadIds = [];
  const moving = [];
  for (const item of found) {
    const archive = archivePath(context, parsed.id, item.name);
    const current = await readBytes(context.store, absolute(context, archive));
    if (current && !current.equals(item.bytes)) throw new CoreError(409, 'archive_collision', 'The archived message does not match the inbox copy.');
    if (current && current.equals(item.bytes)) alreadyReadIds.push(item.id);
    else moving.push(item);
  }
  if (moving.length === 0) return { unitId: parsed.id, readIds: [], alreadyReadIds };
  const batchId = randomUUID();
  const entries = moving.map((item) => ({
    relative: archivePath(context, parsed.id, item.name),
    before: null,
    bytes: item.bytes,
  }));
  const journal = {
    format: 'hivem1nd-mailbox-read-v1', // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    id: batchId,
    unitId: parsed.id,
    machine: context.paths.machine,
    sources: moving.map((item) => item.relative),
    archives: entries.map((item) => item.relative),
    revisions: moving.map((item) => revisionOf(item.bytes)),
  };
  entries.push({ relative: `user/relay/mailbox-reads/${batchId}.json`, before: null, bytes: Buffer.from(`${canonicalJson(journal)}\n`) });
  const receipt = { format: 'hivem1nd-mailbox-receipt-v1', unitId: author(context), mailboxId: parsed.id, messageIds: moving.map((item) => item.id), at: stamp(context) }; // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  entries.push({ relative: `user/relay/archive/by-unit/${Buffer.from(parsed.id).toString('base64url')}/read/${batchId}.json`, before: null, bytes: Buffer.from(`${canonicalJson(receipt)}\n`) });
  for (const item of moving) {
    entries.push({
      relative: `user/relay/tombstones/${item.id}.json`,
      before: null,
      bytes: Buffer.from(`${canonicalJson({ format: 'hivem1nd-tombstone-v1', id: item.id, unitId: parsed.id, machine: context.paths.machine, source: item.relative })}\n`), // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    });
  }
  const unread = Math.max(0, (await inboxCount(context, parsed)) - moving.length);
  await commitMany(context, entries, [
    { name: 'message.read', data: { chatId: null, mailboxId: parsed.id, readerId: author(context), messageIds: moving.map((item) => item.id), unread } },
  ]);
  await removeSources(context, journal);
  return { unitId: parsed.id, readIds: moving.map((item) => item.id), alreadyReadIds };
}

export async function queueNotice(context, notice) {
  const key = `${notice.messageId}:${notice.unitId}`;
  const relative = `user/relay/fanout/${notice.messageId}.json`;
  const current = await readBytes(context.store, absolute(context, relative));
  const parsed = current ? JSON.parse(current.toString('utf8')) : { format: 'hivem1nd-fanout-v1', messageId: notice.messageId, notices: [] }; // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  const existing = parsed.notices.find((item) => item.key === key);
  if (existing) return existing;
  parsed.notices.push({ key, unitId: notice.unitId, state: notice.state ?? 'pending', resourceId: notice.resourceId ?? notice.messageId,
    ...(notice.submittedAt ? { submittedAt: notice.submittedAt } : {}) });
  await commitOne(context, relative, current ? revisionOf(current) : null, Buffer.from(`${canonicalJson(parsed)}\n`), [
    { name: 'notification.changed', data: { noticeKey: key, unitId: notice.unitId, resourceId: notice.resourceId ?? notice.messageId, state: notice.state ?? 'pending', error: null } },
  ]);
  return parsed.notices.at(-1);
}

export async function recoverNotifications(context) {
  const directory = path.join(context.paths.mind, 'user', 'relay', 'fanout');
  const names = await listDurableDirectory(directory);
  const pending = [];
  for (const name of names) {
    const bytes = await readBytes(context.store, path.join(directory, name));
    if (!bytes) continue;
    const parsed = JSON.parse(bytes.toString('utf8'));
    for (const notice of parsed.notices ?? []) {
      if (notice.state === 'pending') pending.push(notice);
    }
  }
  return pending;
}

export async function deliverNotifications(context, messageId = null) {
  return withLocalChanges(context.store, () => deliverNotificationsLocked(context, messageId));
}

async function deliverNotificationsLocked(context, messageId) {
  const directory = path.join(context.paths.mind, 'user', 'relay', 'fanout');
  let names = [];
  if (typeof messageId === 'string' && /^[\w.-]+$/.test(messageId)) names = [`${messageId}.json`];
  else {
    names = await listDurableDirectory(directory);
  }
  const results = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    if (messageId && name !== `${messageId}.json`) continue;
    const relative = `user/relay/fanout/${name}`;
    const bytes = await readBytes(context.store, absolute(context, relative));
    if (!bytes) continue;
    const parsed = JSON.parse(bytes.toString('utf8'));
    let changed = false;
    for (const notice of parsed.notices ?? []) {
      const priorBytes = await readBytes(context.store, absolute(context, noticePath(notice)));
      const prior = priorBytes ? JSON.parse(priorBytes.toString('utf8')) : null;
      if (prior?.key === notice.key && ['submitted', 'ambiguous'].includes(prior.state) && prior.state !== notice.state) {
        Object.assign(notice, { state: prior.state, error: prior.error ?? null, submittedAt: prior.submittedAt ?? null });
        changed = true;
      }
      if (notice.state === 'submitted' || notice.state === 'ambiguous') {
        results.push(notice);
        continue;
      }
      // A wait the person called off (board 4-03h): the message stays stored.
      if (prior?.key === notice.key && prior.state === 'pending' && prior.error === 'wait_called_off') { results.push({ ...notice, state: 'pending', error: 'wait_called_off' }); continue; }
      if (typeof context.wake?.notify === 'function') await rememberNotice(context, { ...notice, state: 'ambiguous', error: 'submission_unconfirmed' });
      const outcome = await attemptNotice(context, notice);
      if (outcome.state !== notice.state || outcome.error !== (notice.error ?? null)) {
        notice.state = outcome.state;
        notice.error = outcome.error;
        if (outcome.state === 'submitted') notice.submittedAt = stamp(context);
        changed = true;
      }
      await rememberNotice(context, notice);
      results.push({ ...notice });
    }
    if (changed) {
      await commitOne(context, relative, revisionOf(bytes), Buffer.from(`${canonicalJson(parsed)}\n`), async () => {
        const { readDetail } = await import('./projection.mjs');
        const message = await readDetail(context, 'messages', parsed.messageId).catch((error) => {
          if (error.code !== 'resource_not_found' && error.code !== 'message_not_found') throw error;
          return null;
        });
        const chatId = message?.toId?.startsWith('chat:') ? message.toId.slice(5) : null;
        return [{ name: 'notification.changed', data: { messageId: parsed.messageId, state: 'updated', ...(message ? { chatId, message } : {}) } }];
      });
    }
  }
  return results;
}

async function attemptNotice(context, notice) {
  if (typeof context.wake?.notify !== 'function') return builtInNotice(context, notice);
  try {
    const outcome = await context.wake.notify(notice);
    if (outcome?.state === 'submitted' || outcome?.state === 'ambiguous' || outcome?.state === 'failed' || outcome?.state === 'pending') {
      return { state: outcome.state, error: outcome.error ?? null };
    }
    return { state: 'ambiguous', error: 'delivery_failed' };
  } catch (error) {
    if (durableFileFailure(error)) throw error;
    return { state: 'ambiguous', error: error?.code || 'delivery_failed' };
  }
}

// With no wake transport composed, the service delivers a chat message itself: it writes it into the agent's inbox, where
// list_inbox, read_inbox and the wake of a running session find it, and it starts the agent's session when the agent has a
// Runs in choice and no session open, so a message is what starts it.
async function builtInNotice(context, notice) {
  if (context.chatDelivery === false || !context.paths?.mind || notice.unitId === 'root:master') return { state: 'pending', error: 'transport_unavailable' };
  try {
    const { readDetail } = await import('./projection.mjs');
    const message = await readDetail(context, 'messages', notice.resourceId);
    const chatId = message?.toId?.startsWith('chat:') ? message.toId.slice(5) : null;
    if (!chatId) return { state: 'pending', error: 'transport_unavailable' };
    const chat = await loadChat(context, chatId);
    // A room member reads what was said since its last message with the one it answers (B21d).
    const room = chat.kind === 'group' ? await roomFor(context, chatId).catch(error => { if (durableFileFailure(error)) throw error; return null; }) : null;
    const roomBody = room ? await roomNoticeBody(context, chatId, message.id, notice.unitId).catch(error => { if (durableFileFailure(error)) throw error; return null; }) : null;
    const starts = (chat.kind === 'direct' || room?.listed && roomBody !== null) && context.chatAutoStart !== false;
    // A stored change of Runs in or folders that the live session does not have yet (R1, R7): the message is held, so the running
    // session gets nothing new. While its turn runs, the end of the turn releases it; when it is idle, the session ends first (outside
    // this lock, which the end of a program may need) and the first message then opens the next session.
    if (starts) {
      const plan = await planChange(context, notice.unitId, message.id);
      if (plan) {
        holdForChange(context, notice.unitId, message.id, plan.change ? plan : null);
        return { state: 'pending', error: 'held_for_change' };
      }
      // Where another agent writes in the agent's folder, the message waits its turn, or the agent works in a copy of its own (D15, E:9.1).
      const queue = await import('./write-queue.mjs');
      const turn = await queue.admit(context, notice.unitId, message.id);
      if (turn.hold) {
        queue.scheduleLook(context, entry => redeliverWaiting(context, entry));
        return { state: 'pending', error: 'waiting_for_writer' };
      }
    }
    const { queueChatNotice } = await import('../relay/store.mjs');
    const outcome = await queueChatNotice(context, {
      recipientId: notice.unitId, chatId, chatTitle: chat.title, messageId: message.id,
      fromUnit: message.fromId ? parseUnitId(message.fromId).unit : 'unknown', subject: message.subject ?? '', body: roomBody ?? message.body ?? '',
      attachments: message.attachments ?? [], priority: message.priority, at: message.timestamp ?? stamp(context),
    });
    // The turn this message opens answers in its chat (D1).
    noteChatTurn(context, notice.unitId, chatId, message.body ?? null);
    // A person's direct chat with an agent starts the agent, and a room of two agents or more starts the member woken to answer (B21d); a one-agent group or a plan's chat is
    // served by the sessions already open. Starting the session runs behind the answer, so sending never waits for an agent to start.
    if (starts) setTimeout(() => {
      withoutLocalChanges(() => startOnMessage({ ...context, receipt: null }, notice.unitId, { chatId, messageId: message.id }))
        .catch((error) => { process.stderr.write(`ONEM1ND: ${notice.unitId} did not start on its message: ${error?.code ?? 'error'} ${error?.message ?? ''}\n`); });
    }, 0).unref?.();
    return { state: outcome?.state ?? 'submitted', error: null };
  } catch (error) {
    if (durableFileFailure(error)) throw error;
    return { state: 'ambiguous', error: error?.code || 'delivery_failed' };
  }
}

// One start at a time per agent: several messages in a row start one session, not one each.
const startingUnits = new Map();
const START_WINDOW_MS = 120000;

// Whether a stored choice of Runs in is the one a session started with. A session recorded without its setup cannot be compared,
// so it counts as the same.
function sameChoice(choice, setup) {
  if (!setup || typeof setup !== 'object') return true;
  if (setup.provider !== choice.client || (setup.account ?? null) !== choiceAccount(choice) || setup.model !== choice.model || (setup.mode ?? null) !== (choice.mode ?? null)) return false;
  if (choice.effort === 'auto') return setup.effortMode === 'auto';
  return setup.effortMode !== 'auto' && (setup.effort ?? null) === (choice.effort ?? null);
}

// The folders a session started with, against the ones the conversation names now. A session recorded without its setup has none to
// compare, and a conversation that never named folders keeps the place its repository gives it.
function sameFolders(folders, setup) {
  const started = setup?.worksIn?.folders ?? [];
  return !setup || folders.length === started.length && folders.every((folder, index) => folder === started[index]);
}

// A command-line session is a child of this service, so one registered before the service started ended with the previous service
// and does not count as open.
const liveSession = (session, unitId) => session.unitId === unitId && session.state !== 'stopped'
  && !(session.launchKind === 'cli' && Date.parse(session.registeredAt ?? '') < performance.timeOrigin);

// What a message that is about to start or reach the unit's agent meets: nothing to change (null); a change that waits for the turn
// that is running ({ hold }); or the sessions to end first, with the record of the change the next session carries ({ change, open }).
async function planChange(context, unitId, messageId) {
  if (swapFailed.delete(unitId)) return null;
  const state = (await readUnitState(context, parseUnitId(unitId)))?.bytes;
  if (!state) return null;
  const header = state.toString('utf8').split(/\r?\n\r?\n/, 1)[0];
  const stored = stateRunsIn(state);
  if (!stored || /^removed:\s*true\s*$/m.test(header)) return null;
  const { readCollection } = await import('./projection.mjs');
  const open = ((await readCollection(context, 'sessions', { unitId }))?.items ?? []).filter((session) => liveSession(session, unitId));
  if (!open.length) return null;
  const { foldersOf } = await import('./adapters.mjs');
  const folders = foldersOf(header.match(/^folders:\s*(.+)$/m)?.[1]);
  const differing = open.filter((session) => !sameChoice(stored, session.setup) || !sameFolders(folders, session.setup));
  if (!differing.length) return null;
  if (open.some((session) => session.activity === 'busy')) return { hold: true };
  const old = differing[0].setup;
  return { open, change: { changedFrom: { client: old.provider ?? null, model: old.model ?? null, effort: old.effort ?? null }, openedBy: messageId } };
}

// The messages held for a change while a turn runs, in the order they came, and the change a swap leaves for the start that follows.
const heldForChange = new Map();
const swapNotes = new Map();
const holdTimers = new Set();
const HOLD_RETRY_MS = 30000;

const swapping = new Set();
const swapFailed = new Set();

function holdForChange(context, unitId, messageId, swap = null) {
  const ids = heldForChange.get(unitId) ?? [];
  if (!ids.includes(messageId)) ids.push(messageId);
  heldForChange.set(unitId, ids);
  if (swap && !swapping.has(unitId)) {
    swapping.add(unitId);
    setTimeout(() => {
      withoutLocalChanges(() => endForChange(context, unitId, swap)).catch(() => {});
    }, 0).unref?.();
  }
  // The end of the turn releases them; this look is for a turn whose end was never seen (a session that went quiet).
  if (holdTimers.has(unitId)) return;
  holdTimers.add(unitId);
  setTimeout(() => { holdTimers.delete(unitId); releaseChangeHeld(context, unitId).catch(() => {}); }, context.heldRetryMs ?? HOLD_RETRY_MS).unref?.();
}

// The idle sessions of the unit end, the change is left for the start that follows, and the held messages go on.
async function endForChange(context, unitId, plan) {
  try {
    const { stopSession } = await import('./adapters.mjs');
    // The record comes first: ending a session lets the held messages go on, and the start they bring takes it.
    swapNotes.set(unitId, plan.change);
    for (const session of plan.open) {
      // The end of a turn writes the conversation the program keeps; a stop that meets that write once tries again.
      for (let attempt = 0; ; attempt += 1) {
        try { await stopSession({ ...context, receipt: null }, session.id, { confirmed: true }); break; }
        catch (error) { if (error?.code !== 'revision_conflict' || attempt >= 4) throw error; await new Promise((resolve) => setTimeout(resolve, 200)); }
      }
    }
  } catch (error) {
    // A session that cannot be ended from here keeps answering: the messages are delivered to it, as before the change.
    swapNotes.delete(unitId);
    swapFailed.add(unitId);
    process.stderr.write(`ONEM1ND: the session of ${unitId} was not ended for its new choice: ${error?.code ?? 'error'}\n`);
  } finally {
    swapping.delete(unitId);
    await releaseChangeHeld(context, unitId);
  }
}

// The turn ended or the session stopped: the held messages are delivered again, first one first. The first finds the session idle
// and opens the next one; the others find that one and go to it.
export async function releaseChangeHeld(context, unitId) {
  await endWriterTurn(context, unitId);
  const ids = heldForChange.get(unitId);
  if (!ids?.length) return;
  heldForChange.delete(unitId);
  for (const id of ids) {
    await deliverNotifications({ ...context, receipt: null }, id)
      .catch((error) => { process.stderr.write(`ONEM1ND: a held message for ${unitId} was not delivered: ${error?.code ?? 'error'}\n`); });
  }
}

// The messages a write wait gave back are delivered again, in the order they came.
async function redeliverWaiting(context, entry) {
  for (const id of entry.messageIds) {
    await deliverNotifications({ ...context, receipt: null }, id)
      .catch((error) => { process.stderr.write(`ONEM1ND: a message waiting for a writer, for ${entry.unitId}, was not delivered: ${error?.code ?? 'error'}
`); });
  }
}

// The turn of an agent ended, or its session stopped: its copy is joined (a chat without a delivery, A:Q18), the folder it wrote in is
// free, and the agents that waited for it go on. Nothing here may break the end of a turn.
async function endWriterTurn(context, unitId) {
  try {
    await import('./work-copies.mjs').then(module => module.joinForUnit({ ...context, receipt: null }, unitId));
    const released = await import('./write-queue.mjs').then(module => module.endWrite(context, unitId));
    for (const entry of released) await redeliverWaiting(context, entry);
  } catch (error) { process.stderr.write(`ONEM1ND: the end of the turn of ${unitId} did not free its folder: ${error?.code ?? 'error'}
`); }
  // A protocol check of the unit that stops at a fail and has one recorded settles as findings with the turn (checks.mjs, settleTurnEnd).
  await import('./checks.mjs').then(module => module.settleTurnEnd({ ...context, receipt: null }, unitId)).catch(() => {});
}

// Git was installed: every agent that waited is decided again, and may now work in a copy of its own.
export async function resumeWaiting(context) {
  for (const entry of await import('./write-queue.mjs').then(module => module.drainWaits(context))) await redeliverWaiting(context, entry);
}

// "Stop waiting" (8-1): the held messages go on although the other agent still writes.
export async function stopWriterWait(context, unitId) {
  const ids = await import('./write-queue.mjs').then(module => module.stopWaiting(context, unitId));
  await redeliverWaiting(context, { unitId, messageIds: ids });
  return { stopped: ids.length };
}

// "Stop" in the field while the agent waits (board 4-03h): the wait is called off and its held messages stay as they are, sent and not delivered. Their notices
// say so (`wait_called_off`), so no later delivery pass, not even the one at the next start of the service, hands them to the agent.
export async function callOffWriterWait(context, unitId) {
  const ids = await import('./write-queue.mjs').then(module => module.callOffWait(context, unitId));
  await withLocalChanges(context.store, async () => {
    for (const id of ids) {
      const bytes = await readBytes(context.store, absolute(context, `user/relay/fanout/${id}.json`)).catch(() => null);
      const notices = bytes ? JSON.parse(bytes.toString('utf8')).notices ?? [] : [];
      for (const notice of notices.filter(item => item.unitId === unitId && item.state !== 'submitted')) await rememberNotice(context, { ...notice, state: 'pending', error: 'wait_called_off' });
    }
  });
  return { calledOff: ids.length };
}

// The person's Stop on the session of an agent that waits for another agent's folder (4-03h, decided by the Executor): the session ends and the
// wait is called off too, so the agent does not start when the folder frees; the held messages stay stored. Called before the session stops.
export async function callOffWaitOfSession(context, sessionId) {
  const { readSessions } = await import('./projection.mjs');
  const unitId = (await readSessions(context)).find(session => session.id === sessionId)?.unitId ?? null;
  return unitId ? callOffWriterWait(context, unitId) : { calledOff: 0 };
}

async function startOnMessage(context, unitId, { chatId = null, messageId = null } = {}) {
  const unit = parseUnitId(unitId);
  const state = (await readUnitState(context, unit))?.bytes;
  if (!state) return;
  const header = state.toString('utf8').split(/\r?\n\r?\n/, 1)[0];
  if (!/^runs-in:/m.test(header) || /^removed:\s*true\s*$/m.test(header)) return;
  const now = typeof context.now === 'function' ? context.now() : Date.now();
  if (now - (startingUnits.get(unitId) ?? -Infinity) < START_WINDOW_MS) return;
  const { readCollection } = await import('./projection.mjs');
  const sessions = (await readCollection(context, 'sessions', { unitId }))?.items ?? [];
  if (sessions.some((session) => liveSession(session, unitId))) return;
  // The change a swap recorded: the new session says what it replaced and which message opened it.
  const change = swapNotes.get(unitId) ?? null;
  swapNotes.delete(unitId);
  startingUnits.set(unitId, now);
  let elsewhere = false;
  try {
    const { consumeStart, enqueueStart, projectSessionRequest } = await import('./adapters.mjs');
    const queued = await enqueueStart({ ...context, receipt: null }, { unitId, stateRevision: hashBytes(state), runMode: 'chat', queueOnly: true,
      // What the session is given of the part leaves out the message that opens it: that one reaches the agent as its inbox message.
      ...(chatId ? { chatId } : {}), ...(messageId ? { before: messageId } : {}), ...(change ? { ...change, partContext: 'transcript' } : {}) });
    // A queued request on this machine is launched here, as the start route does; another machine launches its own.
    elsewhere = queued.request.targetMachine !== context.paths.machine;
    if (elsewhere) return;
    // A start that fails says so in the conversation: its result is announced like one that started.
    const outcome = await consumeStart(context, queued.request.id).catch(async (error) => {
      const { readStartRequest } = await import('./adapters.mjs');
      context.bus?.emit({ name: 'session.request.changed', unitId, data: projectSessionRequest(await readStartRequest(context, queued.request.id, { readOnly: true })) });
      throw error;
    });
    context.bus?.emit({ name: 'session.request.changed', unitId, data: projectSessionRequest(outcome) });
  } finally {
    // The mark covers a start in progress. Once it has failed, the next message tries again; once it has succeeded, the
    // registered session is what stops a second one. A start left to another machine keeps its mark for the window.
    if (!elsewhere) startingUnits.delete(unitId);
  }
}

async function rememberNotice(context, notice) {
  const relative = noticePath(notice);
  const current = await readBytes(context.store, absolute(context, relative));
  const record = {
    ...(current ? JSON.parse(current.toString('utf8')) : {}),
    format: 'hivem1nd-notice-v1', // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    key: notice.key,
    messageId: notice.resourceId ?? notice.key.split(':')[0],
    recipientId: notice.unitId,
    state: notice.state,
    error: notice.error ?? null,
    submittedAt: notice.submittedAt ?? null,
  };
  const bytes = Buffer.from(`${canonicalJson(record)}\n`);
  if (current?.equals(bytes)) return;
  await commitOne(context, relative, revisionOf(current), bytes, [
    { name: 'notification.changed', unitId: notice.unitId, data: { noticeKey: notice.key, unitId: notice.unitId, state: notice.state, error: notice.error ?? null } },
  ]);
}

function noticePath(notice) {
  return `user/relay/notices/${Buffer.from(notice.key).toString('base64url')}.json`;
}

export async function recoverMailboxReads(context) {
  const directory = path.join(context.paths.mind, 'user', 'relay', 'mailbox-reads');
  const names = await listDurableDirectory(directory);
  const done = [];
  for (const name of names) {
    const bytes = await readBytes(context.store, path.join(directory, name));
    if (!bytes) continue;
    const journal = JSON.parse(bytes.toString('utf8'));
    await removeSources(context, journal);
    done.push(journal.id);
  }
  return done;
}

async function buildMessage(context, input, target) {
  const body = textField(input, 'body');
  const subject = headerField(input, 'subject', 240);
  if (context.principal?.audience === 'agent') await import('./served-ports.mjs').then(module => module.noteLoopbackMention(context, author(context), body));
  if (input?.replyTo != null && (typeof input.replyTo !== 'string' || /[\u0000-\u001f]/.test(input.replyTo))) {
    throw new CoreError(422, 'invalid_reply', 'The reply target is not a message id.');
  }
  // What the turn of this agent earned for this chat goes with its first message there.
  const earned = target.destination === 'chat' && context.principal?.audience === 'agent' ? peekParts(context, author(context), target.threadId) : [];
  let attachments = attachmentList([...(Array.isArray(input?.attachments) ? input.attachments : []), ...earned]);
  // A board an agent answers with comes with the picture of its screen before its card (decision 21, board 4-07c).
  if (target.destination === 'chat' && context.principal?.audience === 'agent') attachments = attachmentList(await withBoardPictures(context, attachments));
  if (!body && !subject && attachments.length === 0) throw new CoreError(422, 'invalid_body', 'A message needs a body, subject, or attachment.');
  await requireAssets(context, attachments);
  const priority = enumField(input, 'priority', ['normal', 'urgent'], 'normal');
  const replyRequested = booleanField(input, 'replyRequested', false);
  const id = randomUUID();
  const fromId = author(context);
  const lines = [
    `id: ${id}`,
    `from: ${parseUnitId(fromId).unit}`,
    `from-id: ${fromId}`,
    `to: ${target.destination === 'chat' ? target.toId : (target.legacyTo ?? target.toId)}`,
    `to-id: ${target.toId}`,
    `machine: ${context.paths.machine}`,
    `timestamp: ${stamp(context)}`,
    `priority: ${priority}`,
    `subject: ${subject}`,
    `thread-id: ${target.threadId ?? id}`,
    `reply-to: ${input?.replyTo ?? ''}`,
    `reply-requested: ${replyRequested ? 'true' : 'false'}`,
    `attachments: ${canonicalJson(attachments)}`,
    'kind: message',
    `recipient-ids: ${canonicalJson(target.recipients ?? [target.toId])}`,
    ...(target.partId ? [`part-id: ${target.partId}`] : []),
    ...(context.receipt ? [`operation-id: ${context.receipt.key}`] : []),
  ];
  const bytes = Buffer.from(`${lines.join('\n')}\n\n${body}`);
  if (bytes.length > RECORD_MAX) throw new CoreError(413, 'message_too_large', 'The message exceeds 1000000 bytes.');
  const relative = target.place(id);
  const { projectMessageBytes } = await import('./projection.mjs');
  const projected = projectMessageBytes(bytes, relative, { units: target.units ?? [] });
  if (!projected) throw new CoreError(500, 'corrupt_resource', 'The message could not be projected.');
  return { id, bytes, relative, projected, earned: earned.length > 0 };
}

// The part a new message of the chat belongs to, written into it once the chat has parts. A chat that never had a Start over
// has one implicit part and its messages carry nothing.
async function currentPartOf(context, chatId) {
  const bytes = await readBytes(context.store, chatPath(context, chatId));
  const parts = bytes ? partsOfBytes(bytes, chatId) : null;
  return parts?.stored ? parts.current : null;
}

function textField(input, name) {
  if (input == null || !Object.hasOwn(input, name) || input[name] == null) return '';
  if (typeof input[name] !== 'string') throw new CoreError(422, 'invalid_body', `The ${name} must be text.`);
  return input[name];
}

function headerField(input, name, max) {
  const value = textField(input, name);
  if (value.length > max) throw new CoreError(422, 'invalid_body', `The ${name} must be at most ${max} characters.`);
  if (/[\u0000-\u001f]/.test(value)) throw new CoreError(422, 'invalid_body', `The ${name} cannot contain a control character.`);
  return value;
}

function enumField(input, name, allowed, fallback) {
  if (input == null || !Object.hasOwn(input, name) || input[name] == null) return fallback;
  if (!allowed.includes(input[name])) throw new CoreError(422, 'invalid_body', `The ${name} is not one of the allowed values.`);
  return input[name];
}

function booleanField(input, name, fallback) {
  if (input == null || !Object.hasOwn(input, name) || input[name] == null) return fallback;
  if (typeof input[name] !== 'boolean') throw new CoreError(422, 'invalid_body', `The ${name} must be a boolean.`);
  return input[name];
}

function attachmentList(value) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 64) throw new CoreError(422, 'invalid_body', 'A message can include at most 64 attachments.');
  return value.map((item) => messagePart(item, (reason) => { throw new CoreError(422, 'invalid_body', reason); }));
}

// A picture is sent after its upload, so every image part names an asset that is already stored; a widget part, a widget file
// part and a widget answer name a widget file that is already stored.
async function requireAssets(context, attachments) {
  for (const part of attachments) {
    if (part.kind !== 'image' && part.kind !== 'widget' && part.kind !== 'widget-file' && part.kind !== 'widget-answer') continue;
    const bytes = await readBytes(context.store, absolute(context, `${MESSAGE_ASSETS}/${part.path}`));
    if (!bytes) {
      throw new CoreError(422, 'unknown_asset', part.kind === 'image' ? 'An image of the message was not uploaded.' : 'A widget of the message is not stored.');
    }
    // The hash and the permissions of a package part are what its stored file and manifest say, never what the part claims.
    if ((part.kind === 'widget' || part.kind === 'widget-file') && part.package === true) {
      const info = await packageInfo(context, part.path);
      if (info.hash !== part.hash || canonicalJson(info.manifest.permissions) !== canonicalJson(part.permissions)) {
        throw new CoreError(422, 'invalid_body', 'A widget package part must carry the hash and permissions of the stored package.');
      }
    }
    // The size of a widget file part is the length of the file the export route answers for it.
    if (part.kind === 'widget-file' && widgetFileBytes(part.path, bytes, part.label, part.widget).length !== part.size) {
      throw new CoreError(422, 'invalid_body', 'A widget-file part must carry the size of the file it gives.');
    }
  }
}

export async function postChatAsset(context, chatId, input) {
  const chat = await loadChat(context, chatId);
  if (!chat.members.includes(author(context)) && context.principal?.audience !== 'desktop') {
    throw new CoreError(403, 'not_chat_member', 'The author is not a member of this chat.');
  }
  const contentType = input?.contentType;
  if (!ASSET_TYPES.includes(contentType)) throw new CoreError(422, 'invalid_asset', 'The image type is not supported.');
  const encoded = input?.bytesBase64;
  if (typeof encoded === 'string' && encoded.length > 16_000_000) throw new CoreError(413, 'asset_too_large', 'The image is too large.');
  const { strictBase64, verifiedImage } = await import('./editors.mjs');
  if (typeof encoded !== 'string' || !strictBase64(encoded)) throw new CoreError(422, 'invalid_asset', 'The image is not strict base64.');
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.toString('base64') !== encoded) throw new CoreError(422, 'invalid_asset', 'The image is not strict base64.');
  if (bytes.length > ASSET_MAX_BYTES) throw new CoreError(413, 'asset_too_large', 'The image is too large.');
  const image = verifiedImage(bytes);
  if (!image || image.type !== contentType) throw new CoreError(422, 'invalid_asset', 'The image is not a verified image.');
  const id = `${randomUUID()}.${image.ext}`;
  const asset = { id, contentType: image.type, bytes: bytes.length, width: image.width, height: image.height, url: `/api/v1/chats/${chatId}/assets/${id}` };
  context.receiptBody = asset;
  context.receiptStatus = 201;
  await commitOne(context, `${MESSAGE_ASSETS}/${id}`, null, bytes, []);
  return asset;
}

// A picture is read through a chat whose messages show it: whoever can read the chat sees its pictures, and only those.
export async function readChatAsset(context, chatId, assetId) {
  if (typeof assetId !== 'string' || !ASSET_NAME.test(assetId)) throw new CoreError(404, 'not_found', 'The image does not exist.');
  await loadChat(context, chatId);
  const { readProjection } = await import('./projection.mjs');
  const shown = (await readProjection(context)).messages.some((message) => (message.chatIds?.includes(chatId) || message.path?.includes(`/chats/${chatId}/`))
    && (message.attachments ?? []).some((part) => part?.kind === 'image' && part.path === assetId));
  if (!shown) throw new CoreError(404, 'not_found', 'The image is not in this chat.');
  const bytes = await readBytes(context.store, absolute(context, `${MESSAGE_ASSETS}/${assetId}`));
  if (!bytes) throw new CoreError(404, 'not_found', 'The image does not exist.');
  const { verifiedImage } = await import('./editors.mjs');
  const image = verifiedImage(bytes);
  if (!image || !assetId.endsWith(`.${image.ext}`)) throw new CoreError(422, 'invalid_asset', 'The image is not a verified image.');
  return { bytes, type: image.type, revision: hashBytes(bytes) };
}

const FRAME_TOKEN_MS = 60_000;
const PACKAGE_TOKEN_MS = 8 * 60 * 60_000;
const FRAME_TOKEN_MAX = 200;
const INFLATED_MAX = 64_000_000;
const PACKAGE_INFO_MAX = 32;
// Every live frame address, of every kind, the one used longest ago first: a used address moves to the end of the map.
const frameTokens = new Map();
export const WIDGET_CSP = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";

function clockOf(context) {
  return typeof context.now === 'function' ? context.now() : Date.now();
}

function touchToken(token, frame) {
  frameTokens.delete(token);
  frameTokens.set(token, frame);
}

// What a frame may reach is its list of granted sites. An address answers only while that list is the one the stored record gives
// now (`currentGranted`, read on every request), so no document already served goes on answering its files under an old policy,
// whatever order two writes finish in, and an address whose list is the stored one again answers again. `endWidgetFrames` is told
// of every stored or removed grant: `accessEpoch` lets a mint that was reading the grants at the time notice that they changed
// under it. It returns how many live addresses of the package no longer match `network`, the sites of the new record.
let accessEpoch = 0;

const sameGranted = (left, right) => left.length === right.length && left.every((site) => right.includes(site));

async function currentGranted(context, frame) {
  const declared = frame.package.manifest.permissions.network;
  return (await grantAnswer(context, frame.package.hash)).granted.filter((site) => declared.includes(site));
}

export function endWidgetFrames(hash, network = []) {
  accessEpoch += 1;
  let ended = 0;
  for (const frame of frameTokens.values()) {
    if (frame.package?.hash !== hash) continue;
    const declared = frame.package.manifest.permissions.network;
    if (!sameGranted(frame.granted, network.filter((site) => declared.includes(site)))) ended += 1;
  }
  return ended;
}

// Makes room for one more address: expired ones go, then the one used longest ago while 200 are live.
function makeRoom(now) {
  for (const [token, frame] of frameTokens) if (frame.expires <= now) frameTokens.delete(token);
  while (frameTokens.size >= FRAME_TOKEN_MAX) frameTokens.delete(frameTokens.keys().next().value);
}

// A package is read whole once, to hash and check it; after that its index is kept (the file never changes under its name).
const packageInfos = new Map();

export async function packageInfo(context, assetId) {
  const cached = packageInfos.get(assetId);
  if (cached) {
    packageInfos.delete(assetId);
    packageInfos.set(assetId, cached);
    return cached;
  }
  const bytes = await readBytes(context.store, absolute(context, `${MESSAGE_ASSETS}/${assetId}`));
  if (!bytes) throw new CoreError(404, 'not_found', 'The widget does not exist.');
  let checked;
  try {
    // A stored package was proven entry by entry when it was accepted; here it is checked again against its hash and manifest.
    checked = await checkPackage(bytes, { stored: true });
  } catch (error) {
    if (error instanceof WidgetPackageError) throw new CoreError(422, 'invalid_asset', error.message);
    throw error;
  }
  const info = { hash: checked.hash, manifest: checked.manifest, files: new Map(checked.index.map((entry) => [entry.name, entry])) };
  packageInfos.set(assetId, info);
  while (packageInfos.size > PACKAGE_INFO_MAX) packageInfos.delete(packageInfos.keys().next().value);
  return info;
}

// Deflated entries are inflated whole and kept, the least recently used dropped first, so that the service holds at most
// INFLATED_MAX bytes of them. A stored entry is never kept: it is read from the file by offset and length. An entry being
// inflated has one read in flight, which every request for it waits for.
const inflated = new Map();
const inflating = new Map();
let inflatedBytes = 0;

function holdInflated(key, bytes) {
  const previous = inflated.get(key);
  if (previous) {
    inflated.delete(key);
    inflatedBytes -= previous.length;
  }
  inflated.set(key, bytes);
  inflatedBytes += bytes.length;
  while (inflatedBytes > INFLATED_MAX && inflated.size > 0) {
    const [oldest, value] = inflated.entries().next().value;
    inflated.delete(oldest);
    inflatedBytes -= value.length;
  }
}

// What the service holds in memory for widget frames: live addresses and inflated bytes (for tests and diagnostics).
export function widgetFrameMemory() {
  return { tokens: frameTokens.size, inflatedBytes, inflatedEntries: inflated.size, packages: packageInfos.size };
}

async function withAsset(context, assetId, work) {
  const bytes = await readDurableFile(absolute(context, MESSAGE_ASSETS + '/' + assetId), { read: work });
  if (bytes === null) throw new CoreError(404, 'not_found', 'The widget does not exist.');
  return bytes;
}

// The bytes of one file of a package, or of the span `range` ({ start, end }) of it.
async function packageBytes(context, frame, entry, range, { keep = true } = {}) {
  try {
    if (entry.method === 0) {
      const start = range?.start ?? 0;
      const length = range ? range.end - range.start + 1 : entry.size;
      const bytes = await withAsset(context, frame.assetId, (handle) => readZipSpan(handle, entry, start, length));
      if (!range && zipCrc(bytes) !== entry.crc) throw new ZipError('zip_crc', 'An entry does not match its checksum.');
      return bytes;
    }
    if (entry.size > INFLATED_MAX) throw new CoreError(413, 'asset_too_large', 'The file is too large to be served from a package.');
    const key = `${frame.assetId}\u0000${entry.name}`;
    let whole = inflated.get(key);
    if (whole) {
      inflated.delete(key);
      inflated.set(key, whole);
    } else {
      let pending = inflating.get(key);
      if (!pending) {
        pending = withAsset(context, frame.assetId, (handle) => readZipEntry(handle, entry));
        inflating.set(key, pending);
        const done = () => { if (inflating.get(key) === pending) inflating.delete(key); };
        pending.then(done, done);
      }
      whole = await pending;
      if (keep && !inflated.has(key)) holdInflated(key, whole);
    }
    return range ? whole.subarray(range.start, range.end + 1) : whole;
  } catch (error) {
    if (error instanceof ZipError) throw new CoreError(422, 'invalid_asset', 'The widget package is damaged.');
    throw error;
  }
}

// One byte range of `size` bytes: null for the whole file (no usable header, or several ranges), { start, end } for a range,
// { unsatisfiable: true } when it cannot be met.
function byteRange(value, size) {
  if (typeof value !== 'string') return null;
  const unit = /^\s*bytes\s*=(.*)$/i.exec(value);
  if (!unit || unit[1].includes(',')) return null;
  const spec = /^\s*([0-9]*)\s*-\s*([0-9]*)\s*$/.exec(unit[1]);
  if (!spec || (spec[1] === '' && spec[2] === '')) return null;
  if (spec[1] === '') {
    const last = Number(spec[2]);
    if (last === 0 || size === 0) return { unsatisfiable: true };
    return { start: Math.max(0, size - last), end: size - 1 };
  }
  const start = Number(spec[1]);
  if (spec[2] !== '' && Number(spec[2]) < start) return null;
  if (start >= size) return { unsatisfiable: true };
  return { start, end: spec[2] === '' ? size - 1 : Math.min(Number(spec[2]), size - 1) };
}

// A widget runs in a frame whose address is good once, for a minute, and is kept only in memory. The widget must be a widget
// part of a message shown in the chat, so a chat reader gets the frames of that chat's widgets and no others. The address
// of a package is good for 8 hours after its last use, because its files are fetched while the widget runs.
export async function mintWidgetFrame(context, chatId, assetId) {
  if (typeof assetId !== 'string' || !WIDGET_NAME.test(assetId)) throw new CoreError(404, 'not_found', 'The widget does not exist.');
  await loadChat(context, chatId);
  const { readProjection } = await import('./projection.mjs');
  const shown = (await readProjection(context)).messages.some((message) => (message.chatIds?.includes(chatId) || message.path?.includes(`/chats/${chatId}/`))
    && (message.attachments ?? []).some((part) => part?.kind === 'widget' && part.path === assetId));
  if (!shown) throw new CoreError(404, 'not_found', 'The widget is not in this chat.');
  if (assetId.endsWith(WIDGET_PACKAGE_EXT)) {
    const info = await packageInfo(context, assetId);
    const { network: declared, ...rest } = info.manifest.permissions;
    let answer;
    for (;;) {
      const epoch = accessEpoch;
      answer = await grantAnswer(context, info.hash);
      if (epoch === accessEpoch) break;
    }
    const granted = answer.granted.filter((site) => declared.includes(site));
    const now = clockOf(context);
    makeRoom(now);
    const token = randomBytes(32).toString('hex');
    frameTokens.set(token, { assetId, chatId, package: info, granted, documentServed: false, expires: now + PACKAGE_TOKEN_MS });
    return { url: `/widget-frame/${token}/index.html`, package: true, hash: info.hash, permissions: { network: declared, ...rest }, granted, decided: answer.decided };
  }
  if (!(await readBytes(context.store, absolute(context, `${MESSAGE_ASSETS}/${assetId}`)))) throw new CoreError(404, 'not_found', 'The widget does not exist.');
  const now = clockOf(context);
  makeRoom(now);
  const token = randomBytes(32).toString('hex');
  frameTokens.set(token, { assetId, chatId, expires: now + FRAME_TOKEN_MS });
  return { url: `/widget-frame/${token}` };
}

// The widget document: a doctype, the kit, then the widget's own text untouched.
async function inlineKit(context, widget) {
  const kit = path.join(context.kitPath ?? fileURLToPath(new URL('../../', import.meta.url)), 'features', 'widgets');
  const read = (name) => readFile(path.join(kit, name), 'utf8').catch(() => { throw new CoreError(503, 'service_unavailable', 'The widget kit is not installed.'); });
  const css = (await read('widget.css')).replace(/<\/style/gi, '<\\/style');
  const script = (await read('widget.js')).replace(/<\/script/gi, '<\\/script');
  const inlined = `<style>${css}</style><script>${script}</script>`;
  // The document is always a doctype, the kit, then the authored text as it is (a leading byte order mark removed). Nothing in the
  // authored text is searched for, so the kit is before every byte the author wrote and runs before any script of the widget. The
  // parser ignores a second doctype and merges the attributes of an authored <html> into the one it made.
  return `<!doctype html><meta charset="utf-8">${inlined}${widget.replace(/^\uFEFF/, '')}`;
}

function decodeDocument(bytes) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw new CoreError(422, 'invalid_asset', 'The widget is not valid UTF-8 text.'); }
}

// A file of a running package, or its document. `name` is the file's name inside the package, `range` the Range header,
// `origin` the origin the service trusts for the request. With `keep` (a HEAD request) nothing is spent and no body is read.
async function servePackage(context, token, frame, { keep, name, range, origin }) {
  const now = clockOf(context);
  if (frame.expires <= now) {
    frameTokens.delete(token);
    throw new CoreError(404, 'not_found', 'The widget frame does not exist.');
  }
  const entry = typeof name === 'string' ? frame.package.files.get(name) : null;
  if (!entry) throw new CoreError(404, 'not_found', 'The file is not in the package.');
  if (!sameGranted(frame.granted, await currentGranted(context, frame)) || !frameTokens.has(token)) {
    throw new CoreError(404, 'not_found', 'The widget frame does not exist.');
  }
  frame.expires = now + PACKAGE_TOKEN_MS;
  touchToken(token, frame);
  const common = {
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'content-security-policy': cspFor({ prefix: `${origin}/widget-frame/${token}/`, network: frame.granted }),
  };
  if (name === 'index.html') {
    if (frame.documentServed) throw new CoreError(404, 'not_found', 'The widget document was served already.');
    if (!keep) frame.documentServed = true;
    try {
      const html = await inlineKit(context, decodeDocument(await packageBytes(context, frame, entry, null, { keep: false })));
      return { status: 200, bytes: Buffer.from(html, 'utf8'), headers: { 'content-type': 'text/html; charset=utf-8', ...common } };
    } catch (error) {
      frame.documentServed = false;
      throw error;
    }
  }
  const selected = byteRange(range, entry.size);
  const headers = { 'content-type': contentTypeOf(name), 'accept-ranges': 'bytes', 'access-control-allow-origin': '*', ...common };
  if (selected?.unsatisfiable) return { status: 416, bytes: Buffer.alloc(0), headers: { ...headers, 'content-range': `bytes */${entry.size}`, 'content-length': '0' } };
  const length = selected ? selected.end - selected.start + 1 : entry.size;
  headers['content-length'] = String(length);
  if (selected) headers['content-range'] = `bytes ${selected.start}-${selected.end}/${entry.size}`;
  return { status: selected ? 206 : 200, bytes: keep ? null : await packageBytes(context, frame, entry, selected), headers };
}

// The widget document for a frame address, which it spends: the kit first in the head, the widget's own markup untouched.
// With `keep` (a HEAD request) the same answer is given and the address stays good for the GET that follows. For a package
// the address answers every file of the package, by `name`, until it ends.
export async function serveWidgetFrame(context, token, { keep = false, name = null, range = null, origin = '' } = {}) {
  const frame = typeof token === 'string' && /^[0-9a-f]{64}$/.test(token) ? frameTokens.get(token) : null;
  if (!frame) throw new CoreError(404, 'not_found', 'The widget frame does not exist.');
  if (frame.package) return servePackage(context, token, frame, { keep, name, range, origin });
  if (name !== null) throw new CoreError(404, 'not_found', 'The widget frame does not exist.');
  if (!keep) frameTokens.delete(token);
  if (frame.expires <= clockOf(context)) {
    frameTokens.delete(token);
    throw new CoreError(404, 'not_found', 'The widget frame does not exist.');
  }
  const bytes = await readBytes(context.store, absolute(context, `${MESSAGE_ASSETS}/${frame.assetId}`));
  if (!bytes) throw new CoreError(404, 'not_found', 'The widget does not exist.');
  const html = await inlineKit(context, decodeDocument(bytes));
  return {
    status: 200,
    bytes: Buffer.from(html, 'utf8'),
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'content-security-policy': WIDGET_CSP,
    },
  };
}

// The package of a widget shown in a chat, for the person to keep: a package asset gives its own bytes, a simple widget is
// packed on the spot with a manifest made from its label and options and no permissions.
export async function exportWidgetPackage(context, chatId, assetId) {
  if (typeof assetId !== 'string' || !WIDGET_NAME.test(assetId)) throw new CoreError(404, 'not_found', 'The widget does not exist.');
  await loadChat(context, chatId);
  const { readProjection } = await import('./projection.mjs');
  let shown = null;
  for (const message of (await readProjection(context)).messages) {
    if (!(message.chatIds?.includes(chatId) || message.path?.includes(`/chats/${chatId}/`))) continue;
    shown = (message.attachments ?? []).find((part) => (part?.kind === 'widget' || part?.kind === 'widget-file') && part.path === assetId) ?? shown;
  }
  if (!shown) throw new CoreError(404, 'not_found', 'The widget is not in this chat.');
  const bytes = await readBytes(context.store, absolute(context, `${MESSAGE_ASSETS}/${assetId}`));
  if (!bytes) throw new CoreError(404, 'not_found', 'The widget does not exist.');
  const name = `${String(shown.label ?? '').replace(/[^A-Za-z0-9 _-]/g, '').trim() || 'widget'}${WIDGET_PACKAGE_EXT}`;
  try {
    return { bytes: widgetFileBytes(assetId, bytes, shown.label, shown.widget), name };
  } catch (error) {
    if (error instanceof ZipError) throw new CoreError(422, 'invalid_asset', error.message);
    throw error;
  }
}

function fanoutFor(message, members, fromId) {
  return members.filter((id) => id !== fromId).map((unitId) => ({
    key: `${message.id}:${unitId}`,
    unitId,
    state: 'pending',
    resourceId: message.id,
  }));
}

async function charge(context, id, bytes) {
  if (!context.ledger) throw new CoreError(503, 'service_unavailable', 'Message admission is not composed.');
  await admitMessage(context.ledger, { id, record: bytes });
}

async function commitOne(context, relative, before, bytes, events) {
  await commitMany(context, [{ relative, before, bytes }], events);
}

async function commitMany(context, entries, events, options = {}) {
  return withLocalChanges(context.store, () => commitManyLocked(context, entries, events, options));
}

// A message goes out as soon as it is committed (`prompt`); everything else keeps the pulse's own batching.
async function commitManyLocked(context, entries, events, { prompt = false } = {}) {
  const receipt = context.receipt && context.receiptBody !== undefined ? context.receipt : null;
  const id = randomUUID();
  await commitTransaction(context.store, {
    id,
    entries: entries.map((entry) => ({
      resource: entry.relative,
      recordPath: absolute(context, entry.relative),
      beforeRevision: entry.before,
      afterBytes: entry.bytes,
    })),
    events: [],
    ...(receipt ? { receipt, response: { status: context.receiptStatus ?? 201, body: context.receiptBody } } : {}),
  });
  context.receiptBody = undefined;
  context.receiptStatus = undefined;
  const sync = context.sync ?? openSync({ store: context.store, paths: context.paths, now: () => context.now() });
  const changes = await stageTransaction(sync, entries.map((entry) => ({
    target: { kind: 'mind', path: entry.relative },
    bytes: entry.bytes,
    id: uuidV8(['chat-change', id, entry.relative, hashBytes(entry.bytes)]),
  })), { transactionId: id });
  noteSync(context, changes.length ? 'pending' : 'local');
  if (context.pulse) {
    const ids = changes.map((change) => change.id);
    const result = await (prompt ? context.pulse.changed(ids, { prompt: true }) : context.pulse.changed(ids));
    if (result?.published === true) noteSync(context, 'published');
  }
  const ready = typeof events === 'function' ? await events() : events;
  publishDomainEvents(context, ready);
}

async function storedChat(context, id) {
  const { projectChat } = await import('./projection.mjs');
  return projectChat(context, id);
}

export async function loadChat(context, chatId) {
  const bytes = await readBytes(context.store, chatPath(context, chatId));
  if (!bytes) throw new CoreError(404, 'chat_not_found', 'The chat does not exist.');
  return parseChat(bytes, chatId);
}

function parseChat(bytes, id) {
  const headers = headerMap(bytes);
  const parts = partsOfBytes(bytes, id);
  return {
    id: headers.get('id') || id,
    title: headers.get('title') || '',
    kind: headers.get('kind') === 'group' ? 'group' : 'direct',
    members: JSON.parse(headers.get('members') || '[]'),
    ...(headers.get('refusal') ? { refusal: headers.get('refusal') } : {}), // the client the Overseer could not use, until the person's next message (6-09b)
    pinned: headers.get('pinned') === 'true',
    listed: headers.get('listed') !== 'false',
    archived: headers.get('archived') === 'true',
    createdAt: headers.get('created') || null,
    revision: hashBytes(bytes),
    partId: parts.current,
    partCount: parts.list.length,
  };
}

async function unreadChat(context, chatId, reader, extra = [], view = null) {
  const directory = path.join(context.paths.mind, 'user', 'relay', 'chats', chatId);
  const read = new Set(extra);
  const receiptRoot = path.join(directory, 'read', Buffer.from(reader).toString('base64url'));
  await collectReceipts(receiptRoot, read);
  const { readProjection } = await import('./projection.mjs');
  const messages = (view ?? await readProjection(context)).messages;
  const ids = new Set(messages.filter(message => message.channel === 'message' && message.chatIds?.includes(chatId) && message.fromId !== reader && !read.has(message.id)).map(message => message.id));
  return ids.size;
}

async function chatRecords(context, chatId) {
  const records = [];
  for (const suffix of ['', '/notices']) {
    const relativeDir = `user/relay/chats/${chatId}${suffix}`;
    const names = await listDurableDirectory(absolute(context, relativeDir));
    for (const name of names) {
      if (!name.endsWith('.md') || name === 'chat.md' || name.includes('.conflict-')) continue;
      const relative = `${relativeDir}/${name}`;
      const bytes = await readBytes(context.store, absolute(context, relative));
      if (!bytes || bytes.length > RECORD_MAX) continue;
      const id = headerMap(bytes).get('id');
      if (id) records.push({ id, relative, bytes });
    }
  }
  return records;
}

async function collectReceipts(directory, read) {
  const entries = await listDurableDirectory(directory, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) await collectReceipts(full, read);
    else if (entry.name.endsWith('.json')) {
      const parsed = JSON.parse(await readRequiredDurableFile(full, 'utf8'));
      for (const id of parsed.messageIds ?? []) read.add(id);
    }
  }
}

async function inboxCount(context, parsed) {
  const relativeDir = inboxDirectory(parsed);
  const directory = path.join(context.paths.mind, ...relativeDir.split('/'));
  const names = await listDurableDirectory(directory);
  return names.filter((name) => name.endsWith('.md')).length;
}

// Headers identify messages. Service filenames also carry the UUID, so unrelated messages can be scanned last.
async function findInbox(context, parsed, ids) {
  const wanted = new Set(ids);
  const found = new Map();
  const dirs = new Set([inboxDirectory(parsed), `user/inbox/${parsed.unit}`]);
  for (const relativeDir of dirs) {
    const directory = path.join(context.paths.mind, ...relativeDir.split('/'));
    const candidates = [], remaining = [];
    for (const name of await listDurableDirectory(directory)) {
      if (!name.endsWith('.md')) continue;
      const fileId = name.match(/-([a-f0-9-]{36})\.md$/i)?.[1];
      if (!fileId || wanted.has(fileId)) candidates.push(name);
      else remaining.push(name);
    }
    for (const name of candidates.concat(remaining)) {
      const relative = `${relativeDir}/${name}`;
      const bytes = await readBytes(context.store, absolute(context, relative));
      if (!bytes) continue;
      const id = headerMap(bytes).get('id');
      if (!wanted.has(id) || found.has(id)) continue;
      found.set(id, { id, name, relative, bytes });
      if (found.size === wanted.size) return found;
    }
  }
  return found;
}

function removeSources(context, journal) {
  return withLocalChanges(context.store, async () => {
    const unit = parseUnitId(journal.unitId);
    const inboxes = [inboxDirectory(unit), `user/inbox/${unit.unit}`];
    for (const [index, relative] of journal.sources.entries()) {
      const archive = archivePath(context, unit.id, path.posix.basename(relative));
      if (!inboxes.includes(path.posix.dirname(relative)) || relative.includes('\\') || journal.archives?.[index] !== archive) {
        throw new CoreError(409, 'archive_collision', 'The journal does not identify the archived inbox message.');
      }
      const archived = await readBytes(context.store, absolute(context, archive));
      const revision = revisionOf(archived);
      const source = absolute(context, relative);
      // Older journals pair the source with its archive but do not record the original hash.
      if (!archived || (journal.revisions !== undefined && journal.revisions[index] !== revision)) {
        if (await readBytes(context.store, source) === null) continue;
        throw new CoreError(409, 'archive_collision', 'The archived message has changed or is missing.');
      }
      if (!await removeSyncRevision(context, source, revision)) {
        throw new CoreError(409, 'archive_collision', 'The archived message does not match the inbox revision.');
      }
    }
  });
}

async function unitExists(context, id) {
  if (id === 'root:master') return true;
  const parsed = parseUnitId(id);
  return Boolean(await readUnitState(context, parsed));
}

function author(context) {
  return context.principal?.unitId ?? 'root:master';
}

function uniqueIds(values) {
  if (!Array.isArray(values) || new Set(values).size !== values.length) throw new CoreError(422, 'invalid_members', 'Chat members must be unique.');
  return values.map((id) => parseUnitId(id).id);
}

function requireIds(values) {
  if (!Array.isArray(values) || values.length < 1 || values.length > 200) throw new CoreError(422, 'invalid_body', 'A read needs from 1 to 200 message ids.');
  return values;
}

function archivePath(context, unitId, name) {
  return `user/relay/archive/by-unit/${Buffer.from(unitId).toString('base64url')}/${name}`;
}

function chatPath(context, id) {
  return absolute(context, `user/relay/chats/${id}/chat.md`);
}

function absolute(context, relative) {
  return path.join(context.paths.mind, ...relative.split('/'));
}

function stamp(context) {
  return new Date(context.now()).toISOString();
}

function fileStamp(context) {
  return stamp(context).replace(/[-:]/g, '').replace('.000Z', '').replace('T', '-');
}

function replaceLine(bytes, name, value) {
  const text = bytes.toString('utf8');
  const pattern = new RegExp(`^${name}:.*$`, 'm');
  const next = pattern.test(text) ? text.replace(pattern, () => `${name}: ${value}`) : `${name}: ${value}\n${text}`;
  return Buffer.from(next);
}

export function groupChatBytes(context, { id, title, members, createdAt }) {
  return Buffer.from(`id: ${id}\ntitle: ${title}\nmembers: ${canonicalJson(['root:master', ...members].sort())}\npinned: false\nlisted: true\narchived: false\ncreated: ${createdAt}\ncreated-by: ${author(context)}\nkind: group\n\n`);
}

export function editChatMetadata(bytes, changes) {
  for (const [name, value] of Object.entries(changes)) bytes = replaceLine(bytes, name, name === 'members' ? canonicalJson(value) : String(value));
  return bytes;
}

export function projectChatBytes(bytes, id, previous = {}) {
  return { lastMessage: previous.lastMessage ?? null, unread: previous.unread ?? 0, ...parseChat(bytes, id), started: previous.started ?? false, plans: previous.plans ?? [], runs: previous.runs ?? [] };
}

function headerMap(bytes) {
  const text = bytes.toString('utf8');
  const end = text.search(/\r?\n\r?\n/);
  const headers = new Map();
  for (const line of text.slice(0, end < 0 ? text.length : end).split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    headers.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
  }
  return headers;
}

export async function ensureChatDir(context, id) {
  await mkdir(path.dirname(chatPath(context, id)), { recursive: true });
}

// Bootstrap is private model input; it is never an authored message or a read receipt.
const BOOTSTRAP_MAX = 24000;

// The local model has no Git or editor tools and is always a session the service started, so it gets the rules without the
// sections about them; its input budget is a third of the others'.
const LOCAL_SKIPPED_RULES = new Set(['Locate', 'Exit and Git', 'Blueprint and Void']);

function localRules(text) {
  return text.split(/(?=^## )/m).filter((part) => !LOCAL_SKIPPED_RULES.has(/^## (.+)$/m.exec(part)?.[1]?.trim())).join('');
}

export async function contextBootstrap(context, unitId, { client = null } = {}) {
  const state = await readUnitState(context, parseUnitId(unitId));
  if (!state) throw new CoreError(404, 'unit_not_found', 'The unit does not exist.');
  const role = headerMap(state.bytes).get('role');
  const custom = role === 'custom' ? stateCustomRole(state.bytes) : null;
  const read = async (relative) => {
    const bytes = await readBytes(context.store, absolute(context, relative));
    return { resource: relative, revision: revisionOf(bytes), text: bytes?.toString('utf8') ?? '' };
  };
  const rules = await read('rules.md');
  if (client === 'lyra' && rules.text) {
    rules.text = localRules(rules.text);
    rules.revision = revisionOf(Buffer.from(rules.text));
  }
  const records = [rules];
  // A custom role is the text the person wrote into the agent; a role that is not a known one names no file.
  if (custom) {
    const text = customRoleText(custom);
    records.push({ resource: 'role', revision: revisionOf(Buffer.from(text)), text });
  } else {
    const source = ROLES.includes(role) ? await readRoleSource(context, role) : null;
    records.push(source ? { resource: source.resource, revision: source.revision, text: source.text }
      : { resource: `roles/${role}.md`, revision: revisionOf(null), text: '' });
  }
  records.push(await read(state.relative));
  const scope = parseUnitId(unitId).scope;
  const workspace = await workContext(context, unitId), canvas = await canvasContext(context, unitId);
  const resources = ['inbox', 'tasks', 'content', 'connections', 'notes'];
  // A custom role brings no instructions of its own, so the brief of its project comes with it while it fits the budget.
  if (custom && (workspace.repositoryId || scope.kind === 'project')) {
    const brief = await read(`user/projects/${workspace.repositoryId ?? scope.name}/brief.md`);
    if (brief.text && canonicalJson({ unitId, role, resources, workspace, canvas, records: [...records, brief] }).length <= BOOTSTRAP_MAX) records.push(brief);
  }
  const result = canonicalJson({ unitId, role, resources, workspace, canvas, records });
  // The kit's longest role, Genesis, needs about 16,400 characters with the rules and a state file; Lyra keeps its own smaller bound.
  if (result.length > BOOTSTRAP_MAX) throw new CoreError(409, 'context_unavailable', 'The current M1ND bootstrap exceeds the supported input budget.');
  return result;
}

export async function contextHistory(context, unitId) {
  const root = absolute(context, 'user/relay/chats');
  const names = await listDurableDirectory(root);
  const history = []; let size = 0;
  for (const id of names) {
    const bytes = await readBytes(context.store, chatPath(context, id));
    if (!bytes || !parseChat(bytes, id).members.includes(unitId)) continue;
    for (const record of [{ relative: `user/relay/chats/${id}/chat.md`, bytes }, ...await chatRecords(context, id)]) {
      size += record.bytes.length;
      if (size > 16000000) throw new CoreError(409, 'context_unavailable', 'The chat checkpoint exceeds its supported bound.');
      history.push({ path: record.relative, revision: revisionOf(record.bytes), bytes: record.bytes.toString('base64') });
    }
  }
  return history;
}

export async function authoredPlanEntry(context, plan, { id, authorId, recipients, text }) {
  const relative = `user/relay/chats/${plan.chatId}/${id}.md`, recordPath = absolute(context, relative);
  if (await readBytes(context.store, recordPath)) return null;
  const body = text.replace(/\b(?:Bearer|Bootstrap)\s+[^\s]+/gi, '[redacted]')
    .replace(/((?:token|password|secret|api[_-]?key)\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,}\n]+)/gi, '$1[redacted]');
  const bytes = Buffer.from(`id: ${id}\nfrom: ${authorId}\nfrom-id: ${authorId}\nto-id: chat:${plan.chatId}\nmachine: ${plan.machine}\ntimestamp: ${stamp(context)}\nsubject: ${plan.title}\nthread-id: ${plan.chatId}\nkind: message\nplan-id: ${plan.id}\nrecipient-ids: ${canonicalJson(recipients)}\n\n${body}`);
  if (bytes.length > RECORD_MAX) throw new CoreError(413, 'message_too_large', 'The authored plan message exceeds its bound.');
  return { resource: relative, recordPath, beforeRevision: null, afterBytes: bytes };
}

// A picture the service itself made for a message (a screenshot of the agents' browser, the picture of a board): kept among the message
// assets and named as a part names it. The picture is checked as any image of a message is.
export async function storeMessageAsset(context, bytes) {
  const { verifiedImage } = await import('./editors.mjs');
  const image = verifiedImage(bytes);
  if (!image || !ASSET_TYPES.includes(image.type)) throw new CoreError(422, 'invalid_asset', 'The image is not a verified image.');
  if (bytes.length > ASSET_MAX_BYTES) throw new CoreError(413, 'asset_too_large', 'The image is too large.');
  const id = `${randomUUID()}.${image.ext}`;
  await commitOne({ ...context, receipt: null }, `${MESSAGE_ASSETS}/${id}`, null, bytes, []);
  return id;
}

// ---- the picture of a board in an agent's answer (decision 21, board 4-07c)
const BOARD_PART_KINDS = ['board', 'sketch-board'];
const BOARD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// The id of a stored picture of the first screen of a board the agent may read, or null: a board that is gone, that the agent is not attached to,
// with no screen, or no Edge to draw it with, has no picture and the card stands alone.
async function pictureOfBoardPart(context, boardId, cancelled = () => false) {
  try {
    const { readEditor, readAsset } = await import('./editors.mjs');
    const { pictureOfBoard } = await import('./board-picture.mjs');
    const editor = await readEditor(context, boardId);
    if (!editor?.document) return null;
    const sessionId = context.credential?.sessionId ?? context.principal?.sessionId;
    const browser = (sessionId && context.store?.agentBrowsers?.get(sessionId)?.browser) || null;
    const bytes = await pictureOfBoard(editor.document, { readAsset: async name => (await readAsset(context, boardId, name)).bytes, browser, directory: path.join(context.paths.localDirectory, 'browser') });
    // An answer that stopped waiting for the picture does not keep it: nothing is stored for a message that went without.
    return bytes && !cancelled() ? await storeMessageAsset(context, bytes) : null;
  } catch { return null; }
}

// The picture of a board part within `ms`: past that, null (the answer goes without it) and the drawing is let go.
async function pictureWithin(context, boardId, ms) {
  let stopped = false, timer;
  const late = new Promise(resolve => { timer = setTimeout(() => { stopped = true; resolve(null); }, ms); timer.unref?.(); });
  try { return await Promise.race([pictureOfBoardPart(context, boardId, () => stopped), late]); } finally { clearTimeout(timer); }
}

// The parts of an agent's message with an image of the board's screen put before each board card (at most three a message; a card that already
// follows an image of the agent's own gets none).
export const BOARD_PICTURE_MS = 4500;
const MESSAGE_PARTS_MAX = 64;

// The pictures are optional: they take at most BOARD_PICTURE_MS for the whole message, and none is added where it would take the message past
// the 64 parts a message may carry, so an answer that was valid without them is valid and prompt with them.
export async function withBoardPictures(context, parts, { ms = BOARD_PICTURE_MS, max = MESSAGE_PARTS_MAX } = {}) {
  const list = Array.isArray(parts) ? parts : [];
  if (!list.some(part => BOARD_PART_KINDS.includes(part?.kind))) return list;
  const out = [], until = Date.now() + ms;
  let drawn = 0;
  for (const [index, part] of list.entries()) {
    const room = out.length + (list.length - index) + 1 <= max, left = until - Date.now();
    if (BOARD_PART_KINDS.includes(part?.kind) && BOARD_ID.test(part.path) && drawn < 3 && room && left > 0 && out.at(-1)?.kind !== 'image') {
      const picture = await pictureWithin(context, part.path, left);
      if (picture) { out.push({ kind: 'image', path: picture, ...(part.label ? { label: part.label } : {}) }); drawn += 1; }
    }
    out.push(part);
  }
  return drawn ? out : list;
}

// The same for the message an agent's own tool wrote as a file in a chat: its header says what it carries.
export async function withBoardPicturesInFile(context, bytes, options = {}) {
  const text = bytes.toString('utf8'), end = text.search(/\r?\n\r?\n/), head = end < 0 ? text : text.slice(0, end);
  const from = /^from-id:[ \t]*(\S+)/m.exec(head)?.[1];
  if (!from || from === 'root:master') return bytes;
  let held = [];
  try { held = JSON.parse(/^attachments:[ \t]*(.*)$/m.exec(head)?.[1] || '[]'); } catch { return bytes; }
  const merged = await withBoardPictures({ ...context, principal: { audience: 'agent', unitId: from, ...(context.credential?.sessionId ? { sessionId: context.credential.sessionId } : {}) } }, held, options);
  return merged === held ? bytes : replaceLine(bytes, 'attachments', canonicalJson(merged.map(part => typeof part === 'string' ? part : messagePart(part, reason => { throw new CoreError(422, 'invalid_body', reason); }))));
}
